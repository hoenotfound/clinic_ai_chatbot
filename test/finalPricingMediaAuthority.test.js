"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {approvedPackagePricesCurrent,finalApprovedQuoteStatus,finalizePricingMediaAuthority}=require("../src/utils/finalPricingMediaAuthority");
const {resolvePricePromotionForReply}=require("../src/utils/pricePromotionTrigger");
const {ensureVerifiedPriceReply}=require("../src/utils/verifiedPriceReply");
const packages=[
 {name:"Package A",imageUrl:"https://example.test/a.jpg",caption:"Package A RM388",pricing:{currency:"MYR",offer:388}},
 {name:"Package B",imageUrl:"https://example.test/b.jpg",caption:"Package B RM268",pricing:{currency:"MYR",offer:268}}
];
const promotions=[{name:"Pelvic",linkedService:"骨盆调理",sendOnPriceQuery:true,validFrom:"2000-01-01",validUntil:"2099-12-31",packages}];
const decision={type:"price",treatment:"骨盆调理",source:"current_customer",
 prices:[{name:"Package A",price:"RM388"},{name:"Package B",price:"RM268"}]};
const reply="骨盆调理目前的配套价格是：\nPackage A：RM388\nPackage B：RM268";
const common={authorityRequired:true,approvedDecision:decision,reply,promotions,naturalReplyAuthority:true};
const changed=promotions.map(p=>({...p,packages:p.packages.map((v,i)=>i===0?{...v,caption:"Package A RM399",pricing:{currency:"MYR",offer:399}}:v)}));
test("same exact approved packages and payable amounts drive the final plan for all ordinary sources",()=>{
 for(const source of ["current_customer","recent_customer","meta_ad","numbered_price_menu","model_led_customer_context","customer_engaged_single_offer"]){
   const approvedDecision={...decision,source};
   const plan=finalizePricingMediaAuthority({...common,approvedDecision});
   assert.equal(plan.reason,null,source);
   assert.equal(plan.decision,approvedDecision);
   assert.equal(plan.solicitedPricing,true);
   assert.ok(Object.isFrozen(plan));
   assert.equal(finalizePricingMediaAuthority({...common,approvedDecision,promotions:changed}).reason,"approved_package_price_changed");
 }
});
test("missing, wrong, swapped and negated prices do not authorize mismatched media",()=>{
 for(const bad of [
   "Package A RM268，Package B RM388",
   "Package A RM388 voucher\nPackage B RM268",
   "Package A RM388\nPackage B RM268\nRM999",
   "Package A RM388\nPackage B is not RM268",
   "Package A RM388",
 ])assert.equal(finalizePricingMediaAuthority({...common,reply:bad}).reason,"approved_text_quote_changed",bad);
 assert.equal(finalApprovedQuoteStatus("Package A RM388, Package B RM268",decision),"quoted");
 assert.equal(finalizePricingMediaAuthority({...common,reply:"目前有两个护理配套哦 😊"}).reason,null);
 assert.equal(finalizePricingMediaAuthority({...common,reply:"目前有两个护理配套哦 😊",naturalReplyAuthority:false}).reason,"approved_text_quote_changed");
 assert.equal(finalizePricingMediaAuthority({...common,approvedDecision:null}).reason,"no_approved_pricing_decision");
});
test("clinical, confirmed price, comparison and subsequent-session paths stay distinct",()=>{
 assert.equal(finalizePricingMediaAuthority({...common,approvedDecision:{...decision,clinicalHistory:true}}).reason,"clinical_history_price_text_only");
 assert.equal(finalizePricingMediaAuthority({...common,approvedDecision:{...decision,source:"confirmed_prior_quote"}}).reason,"price_confirmation_no_new_graphic");
 assert.equal(finalizePricingMediaAuthority({...common,twoTreatmentQuote:{source:"verified_two_separate_treatments"}}).reason,"two_treatments_text_only");
 assert.equal(finalizePricingMediaAuthority({...common,repeatVisitPriceReply:{mode:"staff_handoff"}}).reason,"subsequent_session_text_only");
 const trial=finalizePricingMediaAuthority({...common,repeatVisitPriceReply:{mode:"before_promo",treatment:"9D 逆龄抗衰"}});
 assert.equal(trial.verifiedSubsequentTrialService,"9D 逆龄抗衰");
 assert.equal(trial.decision,null);
 assert.equal(trial.solicitedPricing,false);
 assert.equal(finalizePricingMediaAuthority({...common,textOnlyReason:"clinical_review"}).reason,"clinical_review");
});
test("selector rejects a changed amount even when exact package names still match",async()=>{
 const base={priceQuery:true,pricingDecision:decision,aiPricingEnabled:true,treatment:decision.treatment,
   customerText:"骨盆调理多少钱？",conversationHistory:[],promotions:changed,
   services:[{name:decision.treatment}],serviceAliases:[],resultMedia:[],textSendSucceeded:true,
   contactId:1,wasPromoRecentlySent:async()=>assert.fail("invalid price must not reach duplicate lookup"),
   hasUnconfirmedMediaDelivery:async()=>assert.fail("invalid price must not reach media lookup")};
 let reason;
 assert.equal(await resolvePricePromotionForReply({...base,onSkip:r=>reason=r}),null);
 assert.equal(reason,"approved_package_price_changed");
 assert.equal(approvedPackagePricesCurrent(decision,promotions),true);
});
test("a safe ordinary verified single offer keeps the model wording",()=>{
 const source="current_customer",treatment="脉冲波调理";
 const configured=[{name:"Pulse",linkedService:treatment,sendOnPriceQuery:true,validFrom:"2000-01-01",validUntil:"2099-12-31",
 imageUrl:"https://example.test/pulse.jpg",caption:"优惠价 RM388",pricing:{currency:"MYR",offer:388}}];
 const original="你好，目前脉冲波调理的优惠价是RM388哦 😊";
 const result=ensureVerifiedPriceReply({customerText:"脉冲波调理多少钱？",reply:original,treatment,
 pricingDecision:{source,type:"price",treatment,prices:[{name:"Main offer",price:"RM388",afterVoucher:false}]},
 priceRequested:true,preserveNaturalReply:true,aiFirstReplyAuthority:true,promotions:configured,services:[{name:treatment}]});
 assert.equal(result.reply,original);
 assert.equal(result.restored,false);
});
