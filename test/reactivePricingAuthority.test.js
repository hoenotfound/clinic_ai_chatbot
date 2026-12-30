"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const R=require("../src/utils/reactivePricingAuthority");
const A=require("../src/utils/aiPricingIntentDecision");
const {resolveApprovedPricingAssessment}=require("../src/utils/approvedPricingDecision");
const {resolveNeutroComboOfferReply,resolveNeutroComboMediaPricingDecision}=require("../src/utils/neutroComboOfferReply");
const {hasAdditionalPriceFallbackQuestion}=require("../src/utils/verifiedPriceReply");
const {finalizePricingMediaAuthority}=require("../src/utils/finalPricingMediaAuthority");
const {services,serviceAliases}=require("./fixtures/neutroPricingIncidents20261212");
const now=Date.now(),pelvic="骨盆调理",pulse="脉冲波调理",combo="3D + 9D 组合";
const promotions=[{name:"Pulse Wave",linkedService:pulse,sendOnPriceQuery:true,imageUrl:"https://example.test/pulse",
  caption:"【脉冲能量波】首次体验只需 RM388",pricing:{currency:"MYR",offer:388,normal:688}},
  {name:"Pelvic",linkedService:pelvic,sendOnPriceQuery:true,packages:[388,268].map((offer,i)=>({
    name:i?"Package B":"Package A",title:i?"90分钟护理配套":"2小时30分钟护理配套",
    caption:"RM100 优惠券\n原价 RM"+(offer+100)+"\n优惠后仅需 RM"+offer,
    imageUrl:"https://example.test/pelvic-"+i,pricing:{currency:"MYR",offer,normal:offer+100}}))},
  ...["3D 小颜术","9D 逆龄抗衰",combo].map(linkedService=>({name:"Facial",linkedService,sendOnPriceQuery:true,
    sharedOfferKey:"shared",imageUrl:"https://example.test/shared",caption:"3D + 9D BUY 1 FREE 1 RM488\n⏰ 两项护理总时长约2小时30分钟",
    pricing:{currency:"MYR",offer:488,normal:1688}}))];
const bot=content=>({role:"assistant",content,pricingDeliveredBotMessage:true});
const staff=content=>({role:"assistant",content,pricingStaffAuthored:true,pricingVerifiedStaffText:true});
const input=(...rows)=>({services,serviceAliases,now,promotions,language:"zh",customerText:rows.at(-1),
  conversationHistory:rows.map((r,i)=>({...typeof r==="string"?{role:"user",content:r}:r,pricingCreatedAtMs:now-(rows.length-i)*1000}))});
const approve=(a,d)=>resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:d}).decision;
const reply=(a,authority)=>R.verifiedProtectedPricingReply({...a,authority,additionalQuestion:hasAdditionalPriceFallbackQuestion(a.customerText)});
const expired=promotions.map(p=>({...p,validUntil:"2000-01-01"}));
const qCombo="如果选择购买这3D+9D配套，所有消费只需RM488？然后两项护理同一时间做吗";
const qCourse="如果疗程的话是怎么算？";
const pulseOpening="Hi～我对 Neutro Sense TCM 黄金脉冲技术有兴趣，可以跟进我，有优惠也发我看看 😊";
const pelvicOpening="Hi～我对 Neutro Sense TCM 骨盆调理有兴趣，可以跟进我，有优惠也发我看看 😊";
test("verified combination quote is a complete independent answer even if ordinary pricing has no candidate",()=>{
  const a=input("我想了解3D + 9D组合",qCombo);
  const d=resolveNeutroComboOfferReply({...a,session:a.conversationHistory});
  assert.equal(d?.price,"RM488");assert.equal(d.durationMinutes,150);
  const authority=R.selectReactivePricingAuthority({comboOfferDecision:d,
    approvedDecision:{treatment:pelvic,prices:[{name:"Main offer",price:"RM268"}]}});
  assert.equal(authority.kind,"combo");
  const text=reply(a,authority);
  assert.match(text,/RM488[\s\S]*2小时30分钟[\s\S]*安排方式还需要门店确认/u);
  assert.equal(R.protectedPricingDraftMatches({...a,authority,canonical:text,draft:"目前 3D + 9D 组合优惠价是 RM488，包含两项护理哦 😊\n两项护理总时长约2小时30分钟。"}),false);
  assert.equal(reply({...a,promotions:expired},authority),null);
  const extra=input("我想了解3D + 9D组合",qCombo+"？还可以在哪里停车？");
  assert.equal(reply(extra,authority),null);
  assert.equal(R.isComboTimingOnlyRemainder("3D+9D多少钱，还有包含什么？然后两项护理同一时间做吗"),false);
  const media=resolveNeutroComboMediaPricingDecision({...a,comboOfferDecision:d,session:a.conversationHistory,reply:text});
  const plan=finalizePricingMediaAuthority({...a,authorityRequired:true,replyAuthority:authority,comboOfferDecision:d,comboMediaDecision:media,reply:text});
  assert.equal(plan.decision?.treatment,combo);
});
test("recent independent general price after a prior symptom statement is factual and text-only",()=>{
  const a=input(pelvicOpening,bot("骨盆调理是我们主要的体态护理项目。"),"最近走路时脚有点肿和疼","价钱");
  const d=approve(a,A.resolveEngagedSingleServicePrice(a));
  assert.equal(d?.clinicalHistory,true);
  const authority=R.selectReactivePricingAuthority({approvedDecision:d});
  const text=reply(a,authority);
  assert.match(text,/RM388[\s\S]*RM268[\s\S]*是否适合进行护理仍需由中医师评估/u);
  const plan=finalizePricingMediaAuthority({...a,authorityRequired:true,approvedDecision:d,replyAuthority:authority,reply:text,textOnlyReason:"review_continuation_text_only"});
  assert.equal(plan.decision,null);assert.equal(plan.quoteStatus,"quoted");
  assert.equal(reply({...a,promotions:expired},authority),null);
  for(const mixed of ["价钱？我这个情况可以做吗？","价钱？我想跟医生说","价钱，明天预约"]){
    const x=input(pelvicOpening,bot("骨盆调理是我们主要的体态护理项目。"),"腿部疼痛",mixed);
    assert.equal(reply(x,authority),null,mixed);
  }
  assert.equal(A.resolveEngagedSingleServicePrice(input(pelvicOpening,bot("骨盆调理是我们主要的体态护理项目。"),staff("Let our clinic check the price."),"腿部疼痛","价钱")),null);
  assert.equal(A.resolveEngagedSingleServicePrice(input(pelvicOpening,bot("骨盆调理是我们主要的体态护理项目。"),"胸痛呼吸困难","价钱")),null);
});
test("two adjacent customer messages supersede an old unrelated delivered quote but never invent the course rate",()=>{
  const a=input(pelvicOpening,staff("骨盆调理 Package B RM268"),pulseOpening,qCourse);
  const d=R.resolveAdjacentCoursePrice(a);
  assert.equal(d?.treatment,pulse);
  const model=A.resolveAiPricingDecision({...a,priceQuery:true,treatment:pelvic,allowAdjacentCoursePrice:true});
  assert.equal(model?.source,"customer_adjacent_course_price");
  const approved=approve(a,model);
  assert.equal(approved?.treatment,pulse);
  assert.equal(approve(a,{...d,treatment:pelvic}),null);
  const authority=R.selectReactivePricingAuthority({approvedDecision:approved});
  const text=reply(a,authority);
  assert.match(text,/首次体验价是 RM388[\s\S]*完整疗程或后续配套的收费需由门店确认/u);
  assert.doesNotMatch(text,/RM268|RM688/u);
  assert.equal(finalizePricingMediaAuthority({...a,authorityRequired:true,approvedDecision:approved,replyAuthority:authority,reply:text,textOnlyReason:"course_price_text_only"}).decision,null);
  for(const bad of [input("我想了解3D和脉冲波调理",qCourse),input(pulseOpening,staff("您好"),qCourse),
    input("我不想做黄金脉冲技术",qCourse),input(pulseOpening,"疗程要做几次？"),input(pulseOpening,"多少钱？另外有副作用吗？")]){
    assert.equal(R.resolveAdjacentCoursePrice(bad),null,JSON.stringify(bad.conversationHistory.map(t=>t.content)));
  }
  const old={...a,conversationHistory:a.conversationHistory.map((t,i)=>i===2?{...t,pricingCreatedAtMs:now-600000}:t)};
  assert.equal(R.resolveAdjacentCoursePrice(old),null);
  assert.equal(R.resolveAdjacentCoursePrice({...a,promotions:expired}),null);
});
test("one selected contract preserves text-only special precedence and does not leak unrelated artwork",()=>{
  const ordinary={treatment:pulse,type:"price",prices:[{name:"Main offer",price:"RM388"}]};
  const two={source:"verified_two_separate_treatments",prices:[]};
  const pelvicComparison={treatment:pelvic,reply:"comparison"};
  const repeat={treatment:pulse,mode:"regular_quote",reply:"regular"};
  const quote={treatment:combo,mode:"direct",reply:"combo"};
  const select=R.selectReactivePricingAuthority;
  assert.equal(select({approvedDecision:ordinary,twoTreatmentQuote:two}).kind,"two_treatments");
  assert.equal(select({approvedDecision:ordinary,twoTreatmentQuote:two,comboOfferDecision:quote}).kind,"combo");
  const authority=select({approvedDecision:ordinary,comboOfferDecision:quote,pelvicPackageComparison:pelvicComparison});
  assert.equal(authority.kind,"pelvic");
  assert.equal(select({approvedDecision:ordinary,pelvicPackageComparison:pelvicComparison,repeatVisitPriceReply:repeat}).kind,"subsequent");
  const plan=finalizePricingMediaAuthority({replyAuthority:authority,authorityRequired:true,
    approvedDecision:ordinary,comboOfferDecision:quote,comboMediaDecision:{treatment:combo}});
  assert.equal(plan.reason,"package_comparison_text_only");assert.equal(plan.decision,null);
});

test("a delayed worker uses the persisted customer arrival time, while offer validity uses the current clock",()=>{
  const a=input(pelvicOpening,staff("骨盆调理 Package B RM268"),pulseOpening,qCourse);
  const delayed={...a,now:now+6*60*1000,inboundAt:new Date(a.conversationHistory.at(-1).pricingCreatedAtMs).toISOString()};
  const detected=A.resolveAiPricingDecision({...delayed,priceQuery:true,allowAdjacentCoursePrice:true});
  const approved=approve(delayed,detected);
  assert.equal(approved?.source,"customer_adjacent_course_price");
  const authority=R.selectReactivePricingAuthority({approvedDecision:approved});
  assert.match(reply(delayed,authority),/RM388[\s\S]*完整疗程/u);
  assert.equal(R.resolveAdjacentCoursePrice({...delayed,inboundAt:null}),null);
  assert.equal(R.resolveAdjacentCoursePrice({...delayed,inboundAt:"invalid"}),null);
  assert.equal(R.resolveAdjacentCoursePrice({...delayed,inboundAt:new Date(delayed.now).toISOString()}),null);
  assert.equal(R.resolveAdjacentCoursePrice({...delayed,promotions:expired}),null);
  assert.equal(reply({...delayed,promotions:expired},authority),null);
  assert.equal(R.resolveAdjacentCoursePrice({...delayed,conversationHistory:[...a.conversationHistory,
    {role:"user",content:"我想了解9D",pricingCreatedAtMs:now}]}),null);
});

test("special pricing validity is independent of fallback eligibility and checks live terms",()=>{
  const a=input("我想了解3D + 9D组合",qCombo);
  const d=resolveNeutroComboOfferReply({...a,session:a.conversationHistory});
  const authority=R.selectReactivePricingAuthority({comboOfferDecision:d});
  assert.equal(R.selectedSpecialPriceCurrent({...a,authority,additionalQuestion:true}),true);
  assert.equal(R.selectedSpecialPriceCurrent({...a,authority,promotions:expired}),false);
  for(const change of [
    p=>({...p,caption:p.caption.replace("2小时30分钟","3小时")}),
    p=>({...p,pricing:{...p.pricing,offer:499},caption:p.caption.replace("RM488","RM499")}),
  ]){
    assert.equal(R.selectedSpecialPriceCurrent({...a,authority,
      promotions:promotions.map(p=>p.sharedOfferKey?change(p):p)}),false);
  }
});

test("only a bounded duration or scheduling question may accompany the combo price fallback",()=>{
  for(const [language,customerText] of [
    ["zh","3D+9D多少钱？做多久？"],
    ["zh","3D+9D多少钱？两项护理一起做吗？"],
    ["en","How much for the 3D + 9D combo? How long does it take?"],
    ["en","What is the price for the 3D + 9D combo? Are both treatments performed at the same time?"],
    ["ms","Berapa harga pakej 3D + 9D? Berapa lama rawatan?"],
    ["ms","Berapa harga pakej 3D + 9D? Adakah kedua-dua rawatan dilakukan serentak?"],
  ]){
    const a={...input(customerText),language};
    const d=resolveNeutroComboOfferReply({...a,session:a.conversationHistory});
    assert.ok(d,customerText);
    const authority=R.selectReactivePricingAuthority({comboOfferDecision:d});
    assert.equal(R.isComboTimingOnlyRemainder(customerText),true,customerText);
    assert.match(reply(a,authority),/RM488/u,customerText);
    assert.equal(d.durationMinutes,150);
    if(require("../src/utils/verifiedPriceReply").asksComboScheduling(customerText)){
      assert.equal(d.timingConfirmationRequired,true);
      assert.equal(R.specialPricingDraftMatches({...a,authority,draft:d.reply.split("\n\n").slice(0,-1).join("\n\n")}),false);
    }
    assert.equal(R.isComboTimingOnlyRemainder(customerText+"? Where can I park?"),false);
  }
  for(const text of ["3D+9D多少钱？多久见效？","3D+9D多少钱？可以做吗？","How much for 3D + 9D? How long is recovery?",
    "Berapa harga pakej 3D + 9D? Berapa lama pemulihan?","3D+9D多少钱？做多久，还有什么项目？"]){
    assert.equal(R.isComboTimingOnlyRemainder(text),false,text);
  }
});

test("selected special quote must answer every independently verified business and timing question",()=>{
  const hours={weekly:{monday:null,tuesday:{open:"10:00",close:"20:00"},wednesday:{open:"10:00",close:"20:00"},
    thursday:{open:"10:00",close:"20:00"},friday:{open:"10:00",close:"20:00"},
    saturday:{open:"10:00",close:"18:00"},sunday:{open:"10:00",close:"18:00"}}};
  const a={...input("3D+9D多少钱？需要多久？两项护理一起做吗？营业时间？地址？"),hours,
    branches:[{name:"Fixture Clinic",address:"1 Test Road, Petaling Jaya"}]};
  const decision=resolveNeutroComboOfferReply({...a,session:a.conversationHistory});
  assert.ok(decision);
  const authority=R.selectReactivePricingAuthority({comboOfferDecision:decision});
  const canonical=reply(a,authority);
  assert.match(canonical,/RM488[\s\S]*2小时30分钟[\s\S]*安排方式还需要门店确认[\s\S]*1 Test Road[\s\S]*10:00-20:00/u);
  const matches=draft=>R.protectedPricingDraftMatches({...a,authority,canonical,draft});
  assert.equal(matches(canonical),true);
  // Audit uses the same fact matcher even when the accepted composite is
  // not identical to the standalone special-price reference.
  assert.equal(R.specialPricingDraftMatches({...a,authority,draft:canonical}),true);
  assert.equal(matches(decision.reply),false);
  assert.equal(matches(canonical.replace("RM488","RM499")),false);
  assert.equal(matches(canonical.replace("10:00-20:00","09:00-20:00")),false);
  assert.equal(matches(canonical.replace("1 Test Road","2 Test Road")),false);
  assert.equal(matches(canonical.replace(/[^\n]*安排方式[^\n]*/u,"")),false);
  assert.equal(reply({...a,hours:null},authority),null);
  assert.equal(reply({...a,branches:[]},authority),null);
  assert.equal(reply({...a,promotions:expired},authority),null);
  for(const q of [
    "3D+9D多少钱？营业时间？哪里可以停车？",
    "How much for 3D + 9D? Opening hours? Can I book tomorrow?",
    "3D+9D多少钱？营业时间？腿痛能做吗？",
    "3D+9D多少钱？营业时间？押金多少？",
    "3D+9D多少钱？营业时间？我不想做"
  ]){
    assert.equal(R.splitSelectedSpecialQuestions(q,{allowTiming:true}),null,q);
    assert.equal(reply({...a,...input(q)},authority),null,q);
  }
});

test("contextual combo uses the saved customer arrival for continuity, not promotion validity",()=>{
  const {resolveContextualNeutroComboQuestion}=require("../src/utils/neutroComboOfferReply");
  const question="两个一起做多少钱？需要多久？";
  const a=input("我想了解脸部护理",bot("我们有3D小颜术和9D逆龄抗衰"),bot("9D逆龄抗衰是仪器类护理"),question);
  const received=a.conversationHistory.at(-1).pricingCreatedAtMs;
  const request={...a,history:a.conversationHistory,inboundAt:new Date(received).toISOString()};
  const original=resolveContextualNeutroComboQuestion(request);
  assert.ok(original);
  const authority=R.selectReactivePricingAuthority({comboOfferDecision:original});
  const later=now+6*60*1000;
  assert.equal(resolveContextualNeutroComboQuestion({...request,inboundAt:null,now:later}),null);
  assert.deepEqual(resolveContextualNeutroComboQuestion({...request,now:later}),original);
  assert.equal(R.selectedPricingFactsCurrent({...a,inboundAt:request.inboundAt,authority,now:later}),true);
  assert.equal(R.selectedPricingFactsCurrent({...a,inboundAt:request.inboundAt,authority,now:later,promotions:expired}),false);
  assert.equal(R.selectedPricingFactsCurrent({...a,inboundAt:new Date(received-120000).toISOString(),authority,now:later}),false);
  assert.equal(R.selectedPricingFactsCurrent({...a,inboundAt:request.inboundAt,authority,now:later,
    conversationHistory:[...a.conversationHistory,bot("另一个话题")] }),false);
});
