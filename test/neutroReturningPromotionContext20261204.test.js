"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {isGenericCurrentPromotionQuestion,resolveReturningCurrentOfferDecision}=require("../src/utils/currentOfferEnquiry");
const {resolveApprovedPricingAssessment}=require("../src/utils/approvedPricingDecision");
const {ensureVerifiedPriceReply}=require("../src/utils/verifiedPriceReply");
const {finalizePricingMediaAuthority}=require("../src/utils/finalPricingMediaAuthority");
const {resolvePricePromotionForReply}=require("../src/utils/pricePromotionTrigger");
const {isCurrentOfferEnquiry}=require("../src/utils/currentOfferEnquiry");
const now=Date.now();
const services=[{name:"骨盆调理"},{name:"脉冲波调理"}];
const serviceAliases=[{alias:"pelvic care",officialService:"骨盆调理"},{alias:"pulse wave",officialService:"脉冲波调理"}];
const promotions=[{name:"Pelvic promo",linkedService:"骨盆调理",sendOnPriceQuery:true,validFrom:"2000-01-01",validUntil:"2999-12-31",packages:[
 {name:"Package A",imageUrl:"https://example.com/pelvic-a.jpg",pricing:{currency:"MYR",offer:388},caption:"Promo price RM388"},
 {name:"Package B",imageUrl:"https://example.com/pelvic-b.jpg",pricing:{currency:"MYR",offer:268},caption:"Promo price RM268"}]}];
const base=[
 ["user","Hi～我对 Neutro Sense TCM 骨盆调理有兴趣，可以跟进我，有优惠也发我看看 😊"],
 ["assistant","Hi～欢迎来到 Neutro Sense TCM 😊 想了解骨盆调理对吗～"],
 ["assistant","这个是我们顾客护理后的 Before & After 😊"],
 ["assistant","再给你看一个顾客护理后的 Before & After 😊"],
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
 const conversationHistory=[...prior,["user",text]].map(([role,content],i,a)=>({role,content,pricingCreatedAtMs:i<7?now-6*86400000+i*1000:now-(a.length-i)*1000,pricingDeliveredBotMessage:role==="assistant"}));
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

test("verified price text authorizes both configured graphics, with existing delivery gates",async()=>{
 const text="Let me know more about this promo";
 const opts=input(text),candidate=resolveReturningCurrentOfferDecision(opts);
 const decision=resolveApprovedPricingAssessment({...opts,mode:"enabled",aiDecision:candidate}).decision;
 assert.ok(decision);
 const reply=ensureVerifiedPriceReply({...opts,treatment:decision.treatment,pricingDecision:decision,priceRequested:true,reply:"Which day would be convenient?",language:"en",preserveNaturalReply:true,aiFirstReplyAuthority:true}).reply;
 const plan=finalizePricingMediaAuthority({...opts,authorityRequired:true,approvedDecision:decision,reply,naturalReplyAuthority:true});
 assert.equal(plan.quoteStatus,"quoted");assert.equal(plan.reason,null);
 const mediaOpts={...opts,now:new Date(now),priceQuery:true,aiPricingEnabled:true,pricingDecision:plan.decision,treatment:decision.treatment,textSendSucceeded:true,contactId:1761,language:"en",wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>false};
 const media=await resolvePricePromotionForReply(mediaOpts);
 assert.deepEqual(media?.packages.map(p=>p.name),["Package A","Package B"]);
 assert.equal(await resolvePricePromotionForReply({...mediaOpts,textSendSucceeded:false}),null);
 assert.equal(await resolvePricePromotionForReply({...mediaOpts,needsAttention:true}),null);
 assert.equal(await resolvePricePromotionForReply({...mediaOpts,hasUnconfirmedMediaDelivery:async()=>true}),null);
});
test("unanswered callbacks stay scoped to an unanswered explicit promotion request",()=>{
 const history=[...base,["user","Let me know more about this promo"],["assistant","Which day would be convenient for you to visit?"],["user","Let me know more about this promo first pls"],["assistant","I can help explain this treatment 😊"],["user","Pls explain"],["assistant","😊"]];
 for(const text of ["I’m waiting for your explanation","你还没回答我的问题","Belum jawab soalan saya","U are repeating yourself","And the question I asked u didn’t answer","Anything , i wanted to know what is your promotion that u offer"]){
  assert.equal(resolveReturningCurrentOfferDecision(input(text,history))?.treatment,"骨盆调理",text);
 }
 for(const text of ["Pls explain","你还没回答我的问题","Belum jawab soalan saya"]){
  assert.equal(resolveReturningCurrentOfferDecision(input(text)),null,text);
  assert.equal(resolveReturningCurrentOfferDecision(input(text,[...base,["user","Let me know more about this promo"],["assistant","Package A RM388 and Package B RM268"] ])),null,text);
  assert.equal(resolveReturningCurrentOfferDecision(input(text,[...history,["user","Where are u located ?"],["assistant","Petaling Jaya"]])),null,text);
 }
});
test("current promotional detail requests work across languages, but comments do not authorize offers",()=>{
 for(const text of ["可以了解更多优惠吗？","先告诉我优惠详情","Boleh tahu lebih lanjut tentang promosi ni?","Nak tahu detail promo dulu"]){
  assert.equal(resolveReturningCurrentOfferDecision(input(text))?.treatment,"骨盆调理",text);
 }
 for(const text of ["I will tell my friend about your promo","I will share your promo with my friend","I can explain the promo to my friend"]){
  assert.equal(resolveReturningCurrentOfferDecision(input(text)),null,text);
 }
 assert.equal(isCurrentOfferEnquiry("I will tell my friend about your promo"),false);
 assert.equal(isCurrentOfferEnquiry("I will share your promo with my friend"),false);
});
