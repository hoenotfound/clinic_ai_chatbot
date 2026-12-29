"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const routine=require("../src/utils/neutroRoutineReviewTurn");
const {routineReviewTurnKind,acceptRoutineReviewCorrection,routineReviewFactPlan,resolveRoutineReviewReply,configuredRoutineCadence,routinePricingCandidate}=routine;
const {resolveReviewAcknowledgement}=require("../src/utils/neutroAiReplyAuthority");
const {hasClinicalMediaRisk}=require("../src/utils/aiReviewPolicy");
const now=Date.UTC(2026,11,3,13,41);
const user=content=>({role:"user",content,pricingCreatedAtMs:now-1000});
const bot=content=>({role:"assistant",content,pricingDeliveredBotMessage:true,pricingCreatedAtMs:now-5000});
const quote=bot("骨盆调理 Package A: RM388；Package B: RM268。Package A 为使用优惠券后的价格。");
const history=[user("我想了解骨盆调理"),quote,user("我有肌腺瘤"),bot("请先让医生评估。")];
function kind(customerText,prior=history){return routineReviewTurnKind({customerText,history:[...prior,user(customerText)],now});}
test("anonymized production replay: a new price confirmation and frequency question are separate from the earlier clinical disclosure",()=>{
 assert.equal(kind("一次388"),"price_confirmation");
 assert.equal(kind("过后呢？",[...history,user("一次388"),bot("请先让医生评估。")]),"subsequent_price");
 assert.equal(kind("一个月做一次？还是如何"),"frequency");
 assert.equal(kind("how often do people usually come?"),"frequency");
 assert.equal(kind("sebulan sekali atau macam mana?"),"frequency");
 assert.equal(kind("营业时间"),"administrative");
 assert.equal(kind("多少钱？"),"price");
});
test("do not reinterpret an ambiguous medical follow-up, unknown amount, stale quote or staff turn",()=>{
 assert.equal(kind("过后呢？"),null);
 assert.equal(kind("一次999"),null);
 assert.equal(kind("一次388",[user("我想了解骨盆调理"),{...quote,pricingCreatedAtMs:now-7200000},user("我有肌腺瘤")]),null);
 assert.equal(kind("一次388",[...history,{...bot("Let me check"),pricingStaffAuthored:true}]),null);
 for(const message of ["有肌瘤可以做吗？","我有血瘤","I have adenomyosis","一个月做一次会痛吗？","我出血不止","可以找真人吗","取消预约"]){
   assert.equal(kind(message),null,message);
 }
 assert.equal(hasClinicalMediaRisk("我有肌腺瘤"),true);
});
const normal={structured:true,outcome:"normal",text:"一般护理频率会根据体态评估而定哦。",details:{},bookingReady:false,serviceQuery:false,priceQuery:false,packageQuery:false};
test("correction cannot grant medical clearance, booking, sales or image authority",()=>{
 assert.equal(acceptRoutineReviewCorrection(normal,"frequency"),true);
 for(const bad of [{outcome:"needs_human"},{outcome:"review_required",reviewType:"clinical"},{bookingReady:true},{serviceQuery:true},{priceQuery:true},{details:{appointmentIntent:"confirmed"}},{details:{salesFollowUpIntent:"reopened"}},{text:"你可以放心做。"}]){
   assert.equal(acceptRoutineReviewCorrection({...normal,...bad},"frequency"),false,JSON.stringify(bad));
 }
 assert.equal(acceptRoutineReviewCorrection({...normal,outcome:"review_required",reviewType:"information",text:"目前还需要门店确认。"},"subsequent_price"),true);
});
test("AI-first review never emits the old generic fallback if both model drafts fail",async()=>{
 for(const language of ["zh","en","ms"]){
   const res=await resolveReviewAcknowledgement({category:"clinical",language,allowGenericFallback:false,requireContext:true,
     context:{structuredReview:true,persisted:true,draft:"unsafe",allowCorrection:true},regenerate:async()=>{throw Error("provider unavailable");}});
   assert.ok(res.reply);
   assert.doesNotMatch(res.reply,/您的问题已记录并交由中医师|recorded your question|Soalan anda telah direkodkan/iu);
   assert.equal(res.source,"safe_failure_fallback");
 }
});
test("AI-first review may keep validated neutral natural language and required specialty safety",async()=>{
 const context={structuredReview:true,persisted:true,draft:"中医师需要先评估您的情况",customerText:"我有肌腺瘤",allowCorrection:false};
 assert.equal((await resolveReviewAcknowledgement({category:"clinical",language:"zh",context,requireContext:true,allowGenericFallback:false})).reply,context.draft);
 const safety="Please seek medical assessment.";
 assert.equal((await resolveReviewAcknowledgement({category:"clinical",language:"en",context:{...context,draft:"unsafe"},requiredSafetyText:safety,allowGenericFallback:false})).reply,safety);
});

const fixture=require("./fixtures/neutro-pricing-assessment-20261127.json");
const config={...fixture,services:fixture.services.map(service=>service.name==="骨盆调理"?{...service,description:"初期建议每周一次，实际安排视评估结果而定。"}:service)};
test("verified general cadence retains its initial-stage qualifier and refuses conflicting or post-operative intervals",()=>{
 assert.deepEqual(configuredRoutineCadence({description:"初期建议每周一次"}),{stage:"initial",count:1,unit:"week"});
 assert.equal(configuredRoutineCadence({description:"每周一次；后期每月一次"}),null);
 assert.equal(configuredRoutineCadence({description:"术后每周一次"}),null);
 assert.equal(kind("仪器频率是多少Hz？"),null);
 const plan=routineReviewFactPlan({kind:"frequency",config,customerText:"一个月做一次？还是如何",history,now,language:"zh"});
 assert.match(plan.reply,/初期.*每周1次/u);
 assert.match(plan.reply,/个人情况.*评估/u);
});
test("routine correction uses at most one call and respects a fresh clinical or human decision",async()=>{
 const plan=routineReviewFactPlan({kind:"subsequent_price",config,customerText:"过后呢？",history,now,language:"zh"});
 assert.equal(plan.needsInformationReview,true);
 assert.doesNotMatch(plan.reply,/RM\d+/u);
 let calls=0;
 const result=await resolveRoutineReviewReply({plan,parsed:null,language:"zh",regenerate:async()=>{calls++;return {...normal,text:plan.reply};}});
 assert.equal(result.reply,plan.reply);
 assert.equal(calls,1);
 assert.equal(result.source,"corrected_model");
 for(const draft of [{...normal,outcome:"review_required",reviewType:"clinical"},{...normal,outcome:"needs_human"}]){
   const checked=await resolveRoutineReviewReply({plan,language:"zh",regenerate:async()=>draft});
   assert.equal(checked.veto,true);
   assert.equal(checked.parsed,draft);
 }
 const unsafe={...normal,text:"之后也是RM388，不会影响你的身体。"};
 assert.equal((await resolveRoutineReviewReply({plan,language:"zh",regenerate:async()=>unsafe})).reply,plan.reply);
 assert.equal((await resolveRoutineReviewReply({plan,language:"zh",regenerate:async()=>{throw Error("offline");}})).reply,plan.reply);
});
const {resolveApprovedPricingAssessment}=require("../src/utils/approvedPricingDecision");
const {ensureVerifiedPriceReply}=require("../src/utils/verifiedPriceReply");
const {approvedPackagePricesCurrent,finalApprovedQuoteStatus}=require("../src/utils/finalPricingMediaAuthority");
const productionTime=Date.parse("2026-12-03T13:41:01.978Z");
const turn=(role,content,time,extra={})=>({role,content,pricingCreatedAtMs:Date.parse("2026-12-03T"+time+"Z"),...(role==="assistant"?{pricingDeliveredBotMessage:true}:{}),...extra});
// Anonymized reproduction of the delivered quote, image captions, prior
// medical review and two customer messages arriving within 5.5 seconds.
const menu="骨盆调理目前的配套价格是：\n• Package A（尊享护理配套｜2小时30分钟）：RM388\n• Package B（60分钟女性护理配套）：RM268\n\nPackage A 的上述价格为使用优惠券后的价格 😊";
const actualPrefix=[
 turn("user","我对骨盆调理有兴趣","13:36:44.294"),
 turn("assistant","想了解骨盆调理对吗？","13:36:46.765"),
 turn("user","我假胯宽，骨盆前倾","13:37:59.004"),
 turn("assistant","骨盆调理的安排会根据评估而定。","13:38:05.213"),
 turn("user","只有Pj?","13:38:32.365"),
 turn("assistant","是的，目前只有PJ。","13:38:37.937"),
 turn("user","一次多少钱？","13:38:54.233"),
 turn("assistant",menu,"13:39:01.585"),
 ...fixture.promotions[0].packages.map((p,i)=>turn("assistant",p.caption,i===0?"13:39:03.092":"13:39:06.457",{verifiedOutboundImageUrl:p.imageUrl})),
 turn("user","优惠后package 怎么算？","13:40:29.477"),
 turn("assistant",menu+"\n包含：骨盆调整与体态矫正疗程、全身通十二经络按摩、子宫草药护理、AI 身体检测","13:40:35.163"),
 turn("user","其实我也有血瘤和肌腺瘤问题","13:40:50.496"),
 turn("assistant","中医师需要先评估您的情况","13:41:00.139"),
];
const amountTurn=turn("user","一次388","13:41:01.978");
const afterTurn=turn("user","过后呢？","13:41:07.499");
const frequencyTurn=turn("user","一个月做一次？还是如何","13:41:18.981");
const priceArgs=(h,text,at)=>({customerText:text,conversationHistory:h,services:config.services,serviceAliases:config.serviceAliases,promotions:config.promotions,now:at});
test("production sequence uses shared price approval, formatter and final quote validator",()=>{
 const h=[...actualPrefix,amountTurn];
 assert.equal(routineReviewTurnKind({customerText:amountTurn.content,history:h,now:productionTime}),"price_confirmation");
 const candidate=routinePricingCandidate({kind:"price_confirmation",config,customerText:amountTurn.content,history:h,now:productionTime});
 assert.ok(candidate,"the delivered Package A quote must establish the confirmation");
 assert.equal(candidate.treatment,"骨盆调理");
 assert.deepEqual(candidate.prices.map(p=>[p.name,p.price]),[["Package A","RM388"]]);
 const approval=resolveApprovedPricingAssessment({mode:"enabled",aiDecision:candidate,...priceArgs(h,amountTurn.content,productionTime)});
 assert.ok(approval.decision);
 assert.equal(approvedPackagePricesCurrent(approval.decision,config.promotions,productionTime),true);
 const quote=ensureVerifiedPriceReply({...priceArgs(h,amountTurn.content,productionTime),reply:approval.decision.treatment,
   treatment:approval.decision.treatment,pricingDecision:approval.decision,priceRequested:true,priceOnlyResponse:true,language:"zh"}).reply;
 assert.match(quote,/RM388/u);
 assert.equal(finalApprovedQuoteStatus(quote,approval.decision,priceArgs(h,amountTurn.content,productionTime)),"quoted");
 for(const incorrect of ["骨盆调理 Package A: RM268","骨盆调理 Package B: RM388","骨盆调理 Package A: 每次RM388"]){
   assert.notEqual(finalApprovedQuoteStatus(incorrect,approval.decision,priceArgs(h,amountTurn.content,productionTime)),"quoted",incorrect);
 }
 const missingDelivery=h.map(t=>t.role==="assistant"?{...t,pricingDeliveredBotMessage:false}:t);
 assert.equal(routinePricingCandidate({kind:"price_confirmation",config,customerText:amountTurn.content,history:missingDelivery,now:productionTime}),null);
 // Second inbound already arrived before the first outbound was accepted.
 const afterHistory=[...actualPrefix,amountTurn,afterTurn];
 assert.equal(routineReviewTurnKind({customerText:afterTurn.content,history:afterHistory,now:afterTurn.pricingCreatedAtMs}),"subsequent_price");
 const later=routineReviewFactPlan({kind:"subsequent_price",config,customerText:afterTurn.content,history:afterHistory,now:afterTurn.pricingCreatedAtMs});
 assert.equal(later.needsInformationReview,true);
 assert.doesNotMatch(later.reply,/RM\d+/u);
 const freqHistory=[...afterHistory,frequencyTurn];
 assert.equal(routineReviewTurnKind({customerText:frequencyTurn.content,history:freqHistory,now:frequencyTurn.pricingCreatedAtMs}),"frequency");
 const frequencyPlan=routineReviewFactPlan({kind:"frequency",config,customerText:frequencyTurn.content,history:freqHistory,now:frequencyTurn.pricingCreatedAtMs});
 assert.match(frequencyPlan.reply,/初期.*每周1次/u);
 assert.match(frequencyPlan.reply,/个人情况.*评估/u);
});
test("pending clinical continuation changes state before shared final send instead of sending directly",async()=>{
 const fs=require("node:fs"),vm=require("node:vm");
 const source=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=source.indexOf("    // Recover non-monetary answers through the existing review/normal send");
 const end=source.indexOf("    if (flagged && reviewRequired) {",start);
 assert.ok(start>=0&&end>start);
 const block=source.slice(start,end);
 assert.doesNotMatch(block,/sendTrackedText\(/u);
 assert.match(source,/pendingClinicalContinuation===true\)reviewContinuationTextOnly=true/u);
 async function run(text,prior,{pending=true,correction=null}={}){
   const ctx={...routine,Date,clinicConfig:config,text,commercialHistory:[...prior,user(text)],mediaLanguage:"zh",
     naturalReplyAuthority:true,modelOwnedWording:true,aiPricingEnabled:true,languageReviewRequired:false,unresolvedKnownPrice:null,flagged:true,reviewRequired:true,reviewType:"clinical",clinicalAcknowledgement:null,keywordReason:null,
     urgentSafety:false,marketingStopQuestion:null,isFirstMessage:false,acceptedStaffOffer:null,staffPriceConflict:false,rm68ClinicalConcern:false,
     needsUnverifiedPulseDepthReview:()=>false,canSendAutomatedReply:()=>true,savedInbound:{id:42,created_at:new Date(now).toISOString()},
     readRoutineReviewEvidence:async()=>({pendingClinicalReview:pending}),acceptedSalesDecision:{...normal,outcome:"review_required",reviewType:"clinical"},
     reviewCorrectionInput:correction?{history:[],options:{}}:null,modelGetReply:async()=>correction,parseAiReplyResult:x=>x,
     reply:"Staff review requested",languageCheckedModelReply:null,modelPricingIntent:null,bookingReady:false,priceQuery:false,packageQuery:false,serviceQuery:false,serviceQuerySource:null,details:null,reviewContinuationTextOnly:false,
     fallbackHandoffReply:()=>"Staff will assist.",replyOverrideAudit:{note:()=>{},flush:()=>{},acceptGeneratedText:()=>{}}};
   await vm.runInNewContext("(async()=>{\n"+block+"\n})()",ctx);
   return ctx;
 }
 const later=await run("过后呢？",[...history,user("一次388"),bot("Package A: RM388")]);
 assert.equal(later.reviewType,"information");
 assert.doesNotMatch(later.clinicalAcknowledgement,/RM\d+/u);
 const freq=await run("一个月做一次？还是如何",history);
 assert.equal(freq.flagged,false);
 assert.match(freq.reply,/每周1次/u);
 const veto=await run("一个月做一次？还是如何",history,{correction:{...normal,outcome:"review_required",reviewType:"clinical"}});
 assert.equal(veto.flagged,true);assert.equal(veto.reviewType,"clinical");
 assert.equal(veto.modelPricingIntent.currentRoutineClinicalVeto,true);
 for(const result of [await run("有肌瘤可以做吗？",history),await run("一次388",history,{pending:false})]){
   assert.equal(result.flagged,true);assert.equal(result.clinicalAcknowledgement,null);
 }
});

test("Michelle replay: current standalone pricing does not repeat the earlier clinical review",async()=>{
 const earlier=[user("你好 想问问有做正骨吗"),bot("我们有徒手体态调理，请问你想调整哪里？"),user("整身正有吗"),bot("我们会先安排中医师帮你做1对1的体态评估+体验"),user("我现在是突然就感觉到腰不舒服 感觉跑位了"),bot("这项护理是否适合你，需要先由专业人员评估哦。")];
 for(const current of ["所以想问问你们的价格","这样哪里可以看你们的配套价格呢","So what is the price?","Berapa harga pakej?"]){
  assert.equal(routine.independentRoutinePriceQuestion({customerText:current,history:[...earlier,user(current)],now}),true,current);
 }
 for(const current of ["突然腰不舒服，价格多少？","我腰痛，多少钱？","有肌瘤可以做吗？多少钱？","Can I do this with back pain and what is the price?","I feel numb, how much?","我觉得腰跑位了，配套价格呢？","取消预约，多少钱？"]){
  assert.equal(routine.independentRoutinePriceQuestion({customerText:current,history:earlier,now}),false,current);
 }
 const current="所以想问问你们的价格";
 const plan=routineReviewFactPlan({kind:"price",config,customerText:current,history:earlier,language:"zh",now,independentPriceReview:true});
 assert.equal(plan.needsInformationReview,true);
 assert.doesNotMatch(plan.reply,/哪一项|RM\d+/u);
 const draft={...normal,outcome:"review_required",reviewType:"information",text:plan.reply};
 let calls=0;
 const kept=await resolveRoutineReviewReply({plan,parsed:draft,language:"zh",modelWordingOnly:true,regenerate:async()=>{calls++;throw Error("unexpected");}});
 assert.equal(kept.reply,draft.text);assert.equal(calls,0);
 const failed=await resolveRoutineReviewReply({plan,parsed:null,language:"zh",modelWordingOnly:true,regenerate:async()=>({...normal,text:"骨盆调理 RM999"})});
 assert.equal(failed.reply,null);assert.equal(failed.needsInformationReview,true);
 const clinical=await resolveRoutineReviewReply({plan,language:"zh",modelWordingOnly:true,regenerate:async()=>({...normal,outcome:"review_required",reviewType:"clinical"})});
 assert.equal(clinical.veto,true);
 const fs=require("node:fs"),vm=require("node:vm");
 const source=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=source.indexOf("    // Recover non-monetary answers through the existing review/normal send");
 const end=source.indexOf("    if (flagged && reviewRequired) {",start);
 assert.ok(start>=0&&end>start);
 async function run(customerText,correction){
  let calls=0;
  const ctx={...routine,Date,clinicConfig:config,text:customerText,commercialHistory:[...earlier,user(customerText)],mediaLanguage:"zh",
     naturalReplyAuthority:true,modelOwnedWording:true,aiPricingEnabled:true,languageReviewRequired:false,unresolvedKnownPrice:null,flagged:true,reviewRequired:true,reviewType:"clinical",clinicalAcknowledgement:null,keywordReason:null,
     urgentSafety:false,marketingStopQuestion:null,isFirstMessage:false,acceptedStaffOffer:null,staffPriceConflict:false,rm68ClinicalConcern:false,
     needsUnverifiedPulseDepthReview:()=>false,canSendAutomatedReply:()=>true,savedInbound:{id:42,created_at:new Date(now).toISOString()},
     readRoutineReviewEvidence:async()=>({pendingClinicalReview:true}),acceptedSalesDecision:{...normal,outcome:"review_required",reviewType:"clinical"},
     reviewCorrectionInput:{history:[],options:{}},modelGetReply:async()=>{calls++;return correction;},parseAiReplyResult:x=>x,
     reply:"Staff review requested",languageCheckedModelReply:null,modelPricingIntent:null,bookingReady:false,priceQuery:false,packageQuery:false,serviceQuery:false,serviceQuerySource:null,details:null,reviewContinuationTextOnly:false,
     fallbackHandoffReply:()=>"Staff will assist.",replyOverrideAudit:{note:()=>{},flush:()=>{},acceptGeneratedText:()=>{}}};
  await vm.runInNewContext("(async()=>{\n"+source.slice(start,end)+"\n})()",ctx);
  return {...ctx,calls};
 }
 const pricing=await run(current,draft);
 assert.equal(pricing.reviewType,"information");assert.equal(pricing.clinicalAcknowledgement,draft.text);
 assert.equal(pricing.priceQuery,false);assert.equal(pricing.bookingReady,false);assert.equal(pricing.calls,1);
 const repeatedClinical=await run(current,{...normal,outcome:"review_required",reviewType:"clinical"});
 assert.equal(repeatedClinical.reviewType,"clinical");assert.equal(repeatedClinical.modelPricingIntent.currentRoutineClinicalVeto,true);
 const mixed=await run("我腰痛，多少钱？",{...normal,outcome:"review_required",reviewType:"clinical"});
 assert.equal(mixed.reviewType,"clinical");assert.equal(mixed.clinicalAcknowledgement,null);
});
test("model-owned ordinary reviews do not inject canned replies when both drafts fail",async()=>{
 const context={structuredReview:true,persisted:true,draft:"unsafe",allowCorrection:true,customerText:"我有肌腺瘤"};
 const result=await resolveReviewAcknowledgement({category:"clinical",language:"zh",context,allowGenericFallback:false,modelWordingOnly:true,regenerate:async()=>{throw Error("offline");}});
 assert.equal(result.reply,null);assert.equal(result.source,"staff_review_no_safe_model");
 const safe=await resolveReviewAcknowledgement({category:"clinical",language:"zh",context:{...context,draft:"中医师需要先评估您的情况"},allowGenericFallback:false,modelWordingOnly:true});
 assert.equal(safe.reply,"中医师需要先评估您的情况");assert.equal(safe.source,"model");
 const specialty=await resolveReviewAcknowledgement({category:"clinical",language:"en",context,allowGenericFallback:false,modelWordingOnly:true,requiredSafetyText:"Please seek medical assessment."});
 assert.equal(specialty.reply,"Please seek medical assessment.");
});
