"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {approvedPackageTermsSnapshot,approvedPackagePricesCurrent,finalApprovedQuoteStatus,finalizePricingMediaAuthority}=require("../src/utils/finalPricingMediaAuthority");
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
 assert.equal(finalizePricingMediaAuthority({...common,reply:"目前有两个护理配套哦 😊",verifiedUnquotedReply:"目前有两个护理配套哦 😊"}).reason,null);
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

test("repeated package names in voucher explanations do not block valid graphics",()=>{
 const discounted=[{...promotions[0],packages:[
  {...packages[0],caption:"RM100 优惠券 原价 RM488 优惠后 RM388",pricing:{currency:"MYR",normal:488,offer:388}},
  {...packages[1],caption:"RM100 优惠券 原价 RM368 优惠后 RM268",pricing:{currency:"MYR",normal:368,offer:268}}
 ]}];
 const approvedDecision={...decision,prices:decision.prices.map(p=>({...p,afterVoucher:true}))};
 const quote="Package A：RM388\nPackage B：RM268\n\nPackage A, Package B 的上述价格为使用优惠券后的价格";
 const input={...common,promotions:discounted,approvedDecision,reply:quote};
 assert.equal(finalizePricingMediaAuthority(input).reason,null);
 for(const wrong of ["Package A RM388\nPackage B RM268\nPackage A original price RM999",
  "Package A RM388\nPackage B RM268\nPackage A voucher RM200",
  "Package A RM268\nPackage B RM388"]){
   assert.equal(finalizePricingMediaAuthority({...input,reply:wrong}).reason,"approved_text_quote_changed",wrong);
 }
 // Neither an original-price label nor a voucher amount alone establishes
 // that the quoted payable price requires that voucher.
 for(const incomplete of [
   "Package A original price RM488; Package A voucher RM100; Package A RM388\nPackage B RM268",
   "Package A RM388\nPackage B RM268",
   "Package A RM388\nPackage B RM268\nPackage A 的上述价格为使用优惠券后的价格",
   "Package A RM388\nPackage B RM268\nPackage A, Package B 的上述价格为使用优惠券后的价格以外无需付款",
   "Package A RM388\nPackage B RM268\nThe listed price for Package A is after applying the voucher"
 ])assert.equal(finalizePricingMediaAuthority({...input,reply:incomplete}).reason,"approved_text_quote_changed",incomplete);
 for(const complete of [
   "Package A：使用RM100优惠券后是RM388。\nPackage B：使用RM100优惠券后是RM268。",
   "Package A RM388 after applying the voucher\nPackage B RM268 after applying the voucher",
   "Package A RM388 selepas baucar\nPackage B RM268 selepas baucar",
   "Package A RM388\nPackage B RM268\nThe listed price for Package A, Package B is after applying the voucher",
   "Package A RM388\nPackage B RM268\nHarga Package A, Package B adalah selepas baucar",
   "Package A RM388\nPackage B RM268\nPackage A 的上述价格为使用优惠券后的价格\nPackage B 的上述价格为使用优惠券后的价格"
 ])assert.equal(finalizePricingMediaAuthority({...input,reply:complete}).reason,null,complete);
 const one={...approvedDecision,prices:[approvedDecision.prices[1]]};
 assert.equal(finalizePricingMediaAuthority({...input,approvedDecision:one,reply:"Package B RM268"}).reason,"approved_text_quote_changed");
 assert.equal(finalizePricingMediaAuthority({...input,approvedDecision:one,reply:"Package B RM268\nPackage B 的上述价格为使用优惠券后的价格"}).reason,null);
});
test("neutral wording cannot gain media permission after an unrelated rewrite",()=>{
 assert.equal(finalizePricingMediaAuthority({...common,reply:"Of course, we have two care packages.",verifiedUnquotedReply:"Let me explain the prices."}).reason,"approved_text_quote_changed");
 assert.equal(finalizePricingMediaAuthority({...common,reply:"Of course, we have two care packages.",verifiedUnquotedReply:"Of course, we have two care packages."}).reason,null);
});
test("single selected package and treatment identities cannot be swapped",()=>{
 const one={...decision,prices:[decision.prices[0]]};
 const services=[{name:"骨盆调理"},{name:"脉冲波调理"}];
 const opts={promotions,services,serviceAliases:[]};
 assert.equal(finalApprovedQuoteStatus("骨盆调理 Package A RM388",one,opts),"quoted");
 assert.equal(finalApprovedQuoteStatus("脉冲波调理 Package A RM388",one,opts),"unverified");
 assert.equal(finalApprovedQuoteStatus("骨盆调理 Package B RM388",one,opts),"unverified");
 assert.equal(finalApprovedQuoteStatus("Package A RM388 per session",one,opts),"unverified");
});

test("same payable amount does not conceal changed voucher or session terms",()=>{
 const p=[{...promotions[0],packages:[{...packages[0],caption:"Original price RM488. RM100 voucher. After voucher RM388",pricing:{currency:"MYR",normal:488,offer:388,sessionsIncluded:1}},packages[1]]}];
 const approved={...decision,prices:[{...decision.prices[0],afterVoucher:true,sessionsIncluded:1}]};
 approved.packageTermsSnapshot=approvedPackageTermsSnapshot(approved,p);
 assert.ok(approved.packageTermsSnapshot);
 assert.equal(approvedPackagePricesCurrent(approved,p),true);
 const altered=p.map(c=>({...c,packages:c.packages.map(q=>q.name==="Package A"?{...q,caption:"Original price RM588. RM200 voucher. After voucher RM388",pricing:{...q.pricing,normal:588}}:q)}));
 assert.equal(approvedPackagePricesCurrent(approved,altered),false);
});
test("shared facial campaign keeps one payable offer and rejects individual misquotes",()=>{
 const services=["3D 小颜术","9D 逆龄抗衰","3D + 9D 组合"].map(name=>({name}));
 const offers=services.map(({name})=>({name:"Facial offer",linkedService:name,sharedOfferKey:"combined",
 sendOnPriceQuery:true,imageUrl:"https://example.test/shared.jpg",caption:"优惠价 RM488",pricing:{currency:"MYR",offer:488,normal:1688}}));
 const d={type:"price",source:"current_customer",treatment:services[0].name,sharedOfferKey:"combined",prices:[{name:"Main offer",price:"RM488",afterVoucher:false}]};
 const input={authorityRequired:true,approvedDecision:d,promotions:offers,services,naturalReplyAuthority:true};
 assert.equal(finalizePricingMediaAuthority({...input,reply:"目前 3D + 9D 组合优惠价是 RM488，包含两项护理哦 😊"}).reason,null);
 assert.equal(finalizePricingMediaAuthority({...input,reply:"3D 小颜术优惠价 RM488"}).reason,"approved_text_quote_changed");
 assert.equal(finalizePricingMediaAuthority({...input,promotions:offers.map(p=>({...p,sharedOfferKey:undefined})),reply:"3D + 9D 组合 RM488"}).reason,"approved_package_price_changed");
});
test("actual final text boundary keeps valid voucher reply and repairs invalid commercial claims before sending",()=>{
 const fs=require("node:fs"),vm=require("node:vm");
 const source=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=source.indexOf("    let validatedOrdinaryQuote=null;");
 const end=source.indexOf("    // Check the text after all transformations.",start);
 assert.ok(start>0&&end>start&&end<source.indexOf("    const sendOutcome = await sendTrackedText(",end));
 const discount=[{...promotions[0],packages:[
  {...packages[0],caption:"RM100 优惠券 原价 RM488 优惠后 RM388",pricing:{currency:"MYR",normal:488,offer:388}},
  {...packages[1],caption:"RM100 优惠券 原价 RM368 优惠后 RM268",pricing:{currency:"MYR",normal:368,offer:268}}
 ]}];
 const approved={...decision,prices:decision.prices.map(p=>({...p,afterVoucher:true}))};
 const correct="骨盆调理目前的配套价格是：\nPackage A：RM388\nPackage B：RM268\n\nPackage A, Package B 的上述价格为使用优惠券后的价格";
 for(const sender of [1,2])for(const naturalReplyAuthority of [true,false])for(const draft of [correct,"骨盆调理 Package A RM268，Package B RM388","脉冲波调理 Package A RM388\nPackage B RM268"]){
  const ctx={reply:draft,approvedPricingDecision:approved,pricingAuthorityRequired:true,naturalReplyAuthority,flagged:false,bookingReady:false,urgentSafety:false,keywordReason:null,marketingStopQuestion:false,
   isActiveSafetyConcern:()=>false,hasClinicalMediaRisk:()=>false,isExplicitStaffRequest:()=>false,
   staffPriceConflict:false,rejectedModelPricing:false,unresolvedAssessmentPrice:false,reviewContinuationTextOnly:false,rm68CampaignContinuationTextOnly:false,fixedAdFirstReply:null,repeatVisitPriceReply:null,pelvicPackageComparison:null,twoTreatmentQuote:null,comboOfferDecision:null,
   clinicConfig:{promotions:discount,services:[{name:"骨盆调理"},{name:"脉冲波调理"}],serviceAliases:[],resultMedia:[]},text:"骨盆调理多少钱？",mediaLanguage:"zh",commercialHistory:[],verifiedPricingNonPriceGuidance:"",priceQuery:true,packageQuery:false,serviceQuery:false,serviceQuerySource:null,contact:{whatsapp_sender_id:sender},
   approvedPackagePricesCurrent,finalApprovedQuoteStatus,ensureVerifiedPriceReply,appendRequestedBusinessFacts:({reply,preserveVerifiedSchedule})=>{assert.equal(preserveVerifiedSchedule,naturalReplyAuthority);return reply;},replyOverrideAudit:{change(){}}};
  vm.runInNewContext(source.slice(start,end),ctx);
  if(draft===correct)assert.equal(ctx.reply,correct);
  else{assert.match(ctx.reply,/Package A[^\n]*RM388/);assert.match(ctx.reply,/Package B[^\n]*RM268/);}
  assert.equal(ctx.reviewContinuationTextOnly,false);
 }
});
