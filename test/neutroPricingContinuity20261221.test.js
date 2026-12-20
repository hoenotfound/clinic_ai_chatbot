"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {services,serviceAliases}=require("./fixtures/neutroPricingIncidents20261212");
const {resolveEngagedSingleServicePrice,hasCustomerRequestedPriceReply}=require("../src/utils/aiPricingIntentDecision");
const {verifiedRoutineAssessmentPriceService,unresolvedIntroAssessmentPriceReference}=require("../src/utils/complimentaryAssessmentExperience");
const {resolveApprovedPricingAssessment}=require("../src/utils/approvedPricingDecision");
const {planInformationPriceRecovery}=require("../src/utils/informationPriceReviewRecovery");
const now=Date.parse("2026-12-20T13:00:00Z");
const pelvic="骨盆调理", facial="3D 小颜术", lift="9D 逆龄抗衰", combo="3D + 9D 组合";
const promotions=[
 {name:"Pelvic",linkedService:pelvic,sendOnPriceQuery:true,validUntil:"2099-12-31",packages:[
  {name:"Package A",imageUrl:"https://example.test/a",caption:"RM388",pricing:{currency:"MYR",offer:388,normal:488}},
  {name:"Package B",imageUrl:"https://example.test/b",caption:"RM268",pricing:{currency:"MYR",offer:268,normal:368}}]},
 ...[facial,lift,combo].map(linkedService=>({name:"Shared Facial",linkedService,sharedOfferKey:"xmas",sendOnPriceQuery:true,validUntil:"2099-12-31",imageUrl:"https://example.test/facial",caption:"3D + 9D BUY 1 FREE 1 RM488",pricing:{currency:"MYR",offer:488,normal:888}})),
];
const base=[
 ["user","Hi～我对 Neutro Sense TCM 骨盆调理有兴趣，可以跟进我，有优惠也发我看看 😊"],
 ["assistant","我们的骨盆调理主要针对骨盆和体态。你目前主要在意小腹、腰臀还是产后体态改变呢？"],
 ["assistant","骨盆调理顾客 Before & After 参考图",{verifiedOutboundImageUrl:"https://example.test/result"}],
];
const staff=["assistant","[Verified STAFF message] 明白哦 😊 想了解一下，您的腰酸背痛是长期都有的，还是最近才开始呢？平时会经常久坐或久站吗？我们可以先了解您的情况，再评估骨盆调理是否适合您～",{pricingStaffAuthored:true,pricingVerifiedStaffText:true,pricingDeliveredBotMessage:false}];
const back=[...base,["user","我的腰会腰酸背痛"],staff,["user","偶尔罢了"],["user","不是时常"],["assistant","偶尔腰酸的话，很多时候跟平时的坐姿、站姿或腰臀受力不平衡有关哦～\n\n中医师会先帮你做一个1对1的体态评估+体验，了解你的骨盆和整体受力情况，再看怎样调理比较适合 ❤️ 你接下来哪一天比较方便过来 PJ 呢？我帮你看看时间～"],["user","什么价格"]];
const postpartum=[...base,["user","产后一年多"],["assistant","产后一年多是可以调理骨盆和体态的哦 😊\n\n中医师会先帮你做一个1对1的体态评估+体验，帮你了解目前的骨盆和整体体态情况，再看适合怎样针对性调理 ❤️\n\n你接下来哪一天比较方便过来 PJ 这边呢？我帮你看看时间～"],["user","请问费用是多少"]];
const shared=[["user","Hi 我想了解3D小颜术"],["assistant","3D 小颜术可了解脸部轮廓。你比较在意哪里呢？"],["assistant","3D小颜术 Before & After 参考图",{verifiedOutboundImageUrl:"https://example.test/face"}],["user","下垂有帮助吗"],["assistant","如果主要是下垂，9D逆龄抗衰可以了解紧致方向，3D小颜术偏向脸部轮廓。你比较在意松弛下垂还是轮廓不明显呢？"],["user","下垂"],["assistant","明白～可以先了解9D逆龄抗衰，中医师会先评估你的脸部状态。你比较方便平日还是周末呢？"],["user","什么价位"]];
const history=rows=>rows.map(([role,content,extra],i)=>({role,content,pricingCreatedAtMs:now-(rows.length-1-i)*1000,...(role==="assistant"?{pricingDeliveredBotMessage:true}:{}),...extra}));
const input=rows=>({now,services,serviceAliases,promotions,resultMedia:[{enabled:true,service:pelvic,relatedServices:["产后调理"]}],customerText:rows.at(-1)[1],conversationHistory:history(rows),complimentaryAssessmentExperienceEnabled:true});
for(const [label,rows] of [["same-service staff and consecutive answers",back],["postpartum timing, not a treatment switch",postpartum]]) {
 test(label,()=>{
  const a=input(rows);
  assert.equal(verifiedRoutineAssessmentPriceService({...a,enabled:true}),pelvic);
  assert.equal(unresolvedIntroAssessmentPriceReference({...a,enabled:true}),false);
  const quote=resolveEngagedSingleServicePrice(a);
  assert.deepEqual(quote?.prices.map(p=>p.price),["RM388","RM268"]);
  assert.equal(resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:quote}).reason,"approved");
  const review=planInformationPriceRecovery({...a,flagged:true,reviewRequired:true,reviewType:"information",enabled:true,pendingClinicalReview:false,modelIntent:{structured:true,outcome:"review_required",reviewType:"information",priceQuery:false}});
  assert.equal(review?.treatment,pelvic);
 });
}
test("same verified shared facial offer remains available after an engaged recommendation",()=>{
 const a=input(shared);
 const quote=resolveEngagedSingleServicePrice(a);
 assert.equal(quote?.treatment,facial);
 assert.deepEqual(quote.prices.map(p=>p.price),["RM488"]);
 assert.equal(resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:quote}).reason,"approved");
 assert.equal(resolveEngagedSingleServicePrice({...a,promotions:promotions.filter(p=>p.linkedService!==combo)}),null);
 assert.equal(resolveEngagedSingleServicePrice({...a,promotions:promotions.map(p=>p.linkedService===lift?{...p,pricing:{currency:"MYR",offer:688,normal:888}}:p)}),null);
 const unknown=shared.map((r,i)=>i===4?[r[0],r[1],{pricingDeliveredBotMessage:false}]:r);
 assert.equal(resolveEngagedSingleServicePrice(input(unknown)),null);
});
test("colloquial amount requests are recognised without making comments monetary requests",()=>{
 assert.equal(hasCustomerRequestedPriceReply({customerText:"Whats the price like"}),true);
 assert.equal(hasCustomerRequestedPriceReply({customerText:"The price looks high"}),false);
});
test("no scope recovery for separate assessment or a new service or clinical concern",()=>{
 for(const rows of [
  [...back.slice(0,-2),["assistant","你可以单独预约免费的1对1体态评估+体验。"],back.at(-1)],
  [...back.slice(0,-2),["user","我要做产后调理"],back.at(-2),back.at(-1)],
  [...postpartum.slice(0,-3),["user","产后一个星期"],...postpartum.slice(-2)],
  [...back.slice(0,4),["assistant","[Verified STAFF message] 骨盆调理 RM999",{pricingStaffAuthored:true,pricingVerifiedStaffText:true}],...back.slice(5)],
 ]) assert.equal(resolveEngagedSingleServicePrice(input(rows)),null);
});
