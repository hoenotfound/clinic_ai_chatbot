"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {isGenericCurrentPromotionQuestion,resolveReturningCurrentOfferDecision}=require("../src/utils/currentOfferEnquiry");
const {resolveApprovedPricingAssessment}=require("../src/utils/approvedPricingDecision");
const {ensureVerifiedPriceReply}=require("../src/utils/verifiedPriceReply");
const now=Date.now();
const services=[{name:"骨盆调理"},{name:"脉冲波调理"}];
const serviceAliases=[{alias:"pelvic care",officialService:"骨盆调理"},{alias:"pulse wave",officialService:"脉冲波调理"}];
const promotions=[{name:"Pelvic promo",linkedService:"骨盆调理",sendOnPriceQuery:true,validFrom:"2000-01-01",validUntil:"2999-12-31",packages:[
 {name:"Package A",pricing:{currency:"MYR",offer:388},caption:"Promo price RM388"},
 {name:"Package B",pricing:{currency:"MYR",offer:268},caption:"Promo price RM268"}]}];
const base=[
 ["user","Hi～我对 Neutro Sense TCM 骨盆调理有兴趣，可以跟进我，有优惠也发我看看 😊"],
 ["assistant","想了解骨盆调理对吗～"],
 ["user","English Info pls"],
 ["assistant","Our pelvic care (骨盆调理) is a manual posture and body treatment."],
 ["user","Thank you for your message. We’re unavailable right now, but rest assured, we will respond as soon as possible! 💕"],
 ["assistant","If you'd like to revisit the treatment you enquired about, you're welcome to reply anytime."],
 ["user","Where are u located ?"],
 ["assistant","We are located in Petaling Jaya."],
 ["user","Is shop lot on the ground floor or ?"],
 ["user","Office building ?"],
 ["assistant","We are located inside the business centre building."],
];
function input(text, prior=base, extra={}){
 const conversationHistory=[...prior,["user",text]].map(([role,content],i,a)=>({role,content,pricingCreatedAtMs:i<5?now-6*86400000+i*1000:now-(a.length-i)*1000,pricingDeliveredBotMessage:role==="assistant"}));
 return {customerText:text,conversationHistory,services,serviceAliases,promotions,allowOfferEnquiries:true,now,...extra};
}
test("returning customer's location and language questions do not erase an explicitly selected treatment",()=>{
 for(const text of ["Ya if the promo is still available","Let me know more about this promo","Let me know more about this promo first pls","Tell me more about the offer please"]){
  assert.equal(isGenericCurrentPromotionQuestion(text),true,text);
  const opts=input(text), decision=resolveReturningCurrentOfferDecision(opts);
  assert.equal(decision?.treatment,"骨盆调理",text);
  assert.deepEqual(decision.prices.map(p=>p.price),["RM388","RM268"]);
  const approval=resolveApprovedPricingAssessment({...opts,mode:"enabled",aiDecision:decision});
  assert.equal(approval.reason,"approved",text);
  const reply=ensureVerifiedPriceReply({...opts,treatment:decision.treatment,pricingDecision:approval.decision,priceRequested:true,reply:"Which day would be convenient for you to visit?",language:"en",preserveNaturalReply:true,aiFirstReplyAuthority:true});
  assert.match(reply.reply,/RM388/u);assert.match(reply.reply,/RM268/u);
 }
});
test("a repeated current promotion request keeps the original verified selection",()=>{
 const text="Let me know more about this promo first pls";
 const opts=input(text,[...base,["user","Ya if the promo is still available"],["assistant","Yes, the promo is available."],["user","Let me know more about this promo"],["assistant","Which day would be convenient for you to visit?"]]);
 assert.equal(resolveReturningCurrentOfferDecision(opts)?.treatment,"骨盆调理");
});
test("unknown topics, fees, refusals, staff boundaries and expired campaigns remain blocked",()=>{
 const text="Let me know more about this promo";
 for(const prior of ["massage promo","What is the parking fee?","not interested","I don't want the promo","what about another treatment?"]){
  assert.equal(resolveReturningCurrentOfferDecision(input(text,[...base,["user",prior]])),null,prior);
 }
 const opts=input(text);opts.conversationHistory[3].pricingStaffAuthored=true;
 assert.equal(resolveReturningCurrentOfferDecision(opts),null);
 assert.equal(resolveReturningCurrentOfferDecision(input(text,base,{promotions:[{...promotions[0],validUntil:"2000-01-02"}]})),null);
 assert.equal(resolveReturningCurrentOfferDecision(input("Office building ?")),null);
 assert.equal(resolveReturningCurrentOfferDecision(input("Tell me more about this massage promo")),null);
});
