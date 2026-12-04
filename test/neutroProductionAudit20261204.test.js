"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {resolvePreviouslyQuotedSessionPrice,resolveShadowPriceException}=require("../src/utils/shadowPriceException");
const {resolveApprovedPricingAssessment}=require("../src/utils/approvedPricingDecision");
const {ensureVerifiedPriceReply,verifiedSharedFacialOffer,sharedFacialOfferReply,nonPriceExplanation}=require("../src/utils/verifiedPriceReply");
const {resolveReviewAcknowledgement,selectReviewDraft}=require("../src/utils/neutroAiReplyAuthority");
const now=Date.now();
const services=["3D 小颜术","9D 逆龄抗衰","3D + 9D 组合"].map(name=>({name}));
const promotions=services.map(({name})=>({name:"Combined offer",linkedService:name,sharedOfferKey:"combined",sendOnPriceQuery:true,validFrom:"2000-01-01",validUntil:"2999-12-31",imageUrl:"https://example.com/combined.jpg",caption:"Promotional price RM488",pricing:{currency:"MYR",offer:488}}));
function fixture(text="488 for 2 times?"){
 const offer=verifiedSharedFacialOffer(promotions,now);
 assert.ok(offer);
 const conversationHistory=[
 {role:"user",content:"想了解 3D 小颜术"},
 {role:"assistant",content:"想了解3D小颜术对吗？"},
 {role:"user",content:"Which location u got"},
 {role:"assistant",content:"Petaling Jaya"},
 {role:"user",content:"How much it cost for a treatment"},
 {role:"assistant",content:sharedFacialOfferReply(offer,"en")},
 {role:"assistant",content:"Combined offer RM488",verifiedOutboundImageUrl:offer.imageUrl},
 {role:"user",content:text}
 ].map((t,i)=>({...t,pricingCreatedAtMs:now-(8-i)*1000,pricingDeliveredBotMessage:t.role==="assistant"}));
 return {customerText:text,conversationHistory,services,serviceAliases:[],promotions,now};
}
test("ordinary customer asks whether previously delivered combined quote covers two treatments",()=>{
 const opts=fixture(), candidate=resolveShadowPriceException(opts);
 assert.equal(candidate?.source,"confirmed_prior_quote");
 assert.equal(candidate.sharedConfirmation,true);
 const approval=resolveApprovedPricingAssessment({...opts,mode:"enabled",aiDecision:candidate});
 assert.equal(approval.reason,"approved");
 const result=ensureVerifiedPriceReply({...opts,treatment:candidate.treatment,pricingDecision:approval.decision,priceRequested:true,reply:"Are you looking more at face contour or skin firming?",language:"en",preserveNaturalReply:true,aiFirstReplyAuthority:true});
 assert.match(result.reply,/RM488 for both treatments together/);
 assert.doesNotMatch(result.reply,/face contour or skin firming|two visits|two sessions/i);
});
test("shared confirmation refuses unsupported amount, absent delivery, staff, changed offer, or new topic",()=>{
 for(const q of ["588 for 2 times?","488 for 2 times? Is it safe during pregnancy?","488 for 2 times? Send me photos"]){
  assert.equal(resolvePreviouslyQuotedSessionPrice(fixture(q)),null);
 }
 for(const change of [
  o=>{o.conversationHistory[5].pricingDeliveredBotMessage=false;},
  o=>{o.conversationHistory[5].pricingStaffAuthored=true;},
  o=>{o.conversationHistory[0].pricingCreatedAtMs=now-25*3600000;},
  o=>{o.conversationHistory[4].content="Can I park there?";},
  o=>{o.promotions=o.promotions.map(p=>({...p,validUntil:"2000-01-02"}));},
  o=>{o.conversationHistory[5].content="The price of 3D alone is RM488";},
 ]){
  const o=fixture();change(o);assert.equal(resolvePreviouslyQuotedSessionPrice(o),null);
 }
 const o=fixture(),candidate=resolvePreviouslyQuotedSessionPrice(o);
 o.conversationHistory[5].pricingDeliveredBotMessage=false;
 assert.equal(resolveApprovedPricingAssessment({...o,mode:"enabled",aiDecision:candidate}).decision,null);
});
test("an empty package heading cannot be appended as an explanation",()=>{
 assert.equal(nonPriceExplanation("亲爱的，我们目前的骨盆调理套餐有：",{strictClaims:true}),"");
 for(const heading of ["Our current packages are:","亲爱的，我们目前的骨盆调理套餐有：","Pakej kami seperti berikut:"]){
  assert.equal(nonPriceExplanation(heading+"\nPrice RM999",{strictClaims:true}),"");
  const complete=heading+"\nThe treatment includes posture assessment.";
  assert.equal(nonPriceExplanation(complete,{strictClaims:true}),complete);
 }
 for(const heading of ["Package A 包含：","Package A（尊享护理配套｜全程约2小时30分钟）包含：","Package A (2 hours 30 minutes) includes:","Pakej A termasuk:"]){
  const items="✅骨盆调整与体态矫正疗程\n✅全身通十二经络按摩\n✅子宫草药护理\n✅AI 身体检测";
  const complete=heading+"\n"+items;
  assert.equal(nonPriceExplanation(complete+"\nPrice RM999",{strictClaims:true}),complete);
 }
 assert.equal(nonPriceExplanation("Our current packages are:",{strictClaims:false}),"Our current packages are:");
});
test("preserve a model's pending reschedule acknowledgement only for the exact requested time",async()=>{
 const customerText="Hi , can I postpone to 2pm?";
 const context={structuredReview:true,persisted:true,requireContext:true,customerText};
 const draft="Thanks for letting us know. I'll check with our team if we can move your appointment to 2pm.";
 assert.equal(selectReviewDraft("information","en",{...context,draft}),draft);
 for(const bad of ["Your appointment is confirmed at 2pm.","I'll check with our team if we can move your appointment to 4pm.","I'll check with our team if we can move your appointment to 2pm. See you then!"]){
  assert.equal(selectReviewDraft("information","en",{...context,draft:bad}),null);
 }
 assert.equal(selectReviewDraft("clinical","en",{...context,draft}),null);
 assert.equal(selectReviewDraft("information","en",{...context,persisted:false,draft}),null);
 const corrected=await resolveReviewAcknowledgement({category:"information",language:"en",context:{...context,draft,allowCorrection:true},requireContext:true,allowGenericFallback:false});
 assert.equal(corrected.source,"model");
 assert.equal(corrected.reply,draft);
});
