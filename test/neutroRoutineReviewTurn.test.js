"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const routine=require("../src/utils/neutroRoutineReviewTurn");
const {routineReviewTurnKind,acceptRoutineReviewCorrection,routineReviewFactPlan,resolveRoutineReviewReply,configuredRoutineCadence}=routine;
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
test("routine model rephrasing must be independently supported; unknown subsequent rates never become trial prices",async()=>{
 const plan=routineReviewFactPlan({kind:"subsequent_price",config,customerText:"过后呢？",history,now,language:"zh"});
 assert.equal(plan.needsInformationReview,true);
 assert.doesNotMatch(plan.reply,/RM\d+/u);
 const draft={...normal,text:"首次体验优惠和后续价格是分开的，之后的收费需要跟门店确认一下哦。"};
 let calls=[];
 const result=await resolveRoutineReviewReply({plan,parsed:null,language:"zh",regenerate:async(p,candidate)=>{calls.push(candidate);return draft;}});
 assert.equal(result.reply,draft.text);
 assert.equal(result.source,"independently_checked_model");
 assert.deepEqual(calls,[undefined,draft.text]);
 const unsafe={...draft,text:"之后也是RM388，不会影响你的身体。"};
 assert.equal((await resolveRoutineReviewReply({plan,language:"zh",regenerate:async()=>unsafe})).reply,plan.reply);
 assert.equal((await resolveRoutineReviewReply({plan,language:"zh",regenerate:async()=>{throw Error("offline");}})).reply,plan.reply);
});
test("actual guarded routine send boundary answers production follow-ups without duplicate clinical reviews or media",async()=>{
 const fs=require("node:fs"),vm=require("node:vm");
 const source=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=source.indexOf("    // Resolve a new, independently identifiable routine enquiry at the text");
 const end=source.indexOf("    if (flagged && reviewRequired) {",start);
 assert.ok(start>=0&&end>start);
 const block=source.slice(start,end);
 async function run(text,prior,{owned=true,pending=true,regenerateFails=false}={}){
   const sends=[],reviews=[],audits=[];
   const ctx={...routine,Date,clinicConfig:config,text,commercialHistory:[...prior,user(text)],mediaLanguage:"zh",
     naturalReplyAuthority:true,flagged:true,reviewRequired:true,clinicalAcknowledgement:null,keywordReason:null,
     urgentSafety:false,marketingStopQuestion:null,isFirstMessage:false,acceptedStaffOffer:null,staffPriceConflict:false,rm68ClinicalConcern:false,
     needsUnverifiedPulseDepthReview:()=>false,canSendAutomatedReply:()=>true,savedInbound:{id:42,created_at:new Date(now).toISOString()},
     readRoutineReviewEvidence:async()=>({pendingClinicalReview:pending}),acceptedSalesDecision:{...normal,outcome:"review_required",reviewType:"clinical"},
     reviewCorrectionInput:regenerateFails?{history:[],options:{}}:null,ai:{getReply:async()=>{throw Error("offline");}},parseAiReplyResult:x=>x,
     contact:{id:7},channel:"whatsapp",from:"test",getAiOwnedContact:async()=>owned?{id:7}:null,
     contactsRepo:{setAiReviewAttention:async(...args)=>reviews.push(args)},
     replyOverrideAudit:{note:x=>audits.push(x),flush:()=>{}},originalModelReply:"Staff review requested",
     processingJobId:1,deferPendingCheck:()=>{},replyBatchPrefixJobIds:[1],preserveBlockedRecovery:()=>{},
     sendTrackedText:async(owner,reply,origin,options)=>{assert.equal(origin,"ai_reply");assert.equal(options.reviewReplyToInboundMessageId,42);sends.push(reply);},
     wasFirstMessage:false,responseAttempted:false};
   await vm.runInNewContext("(async()=>{\n"+block+"\n})()",ctx);
   return {sends,reviews,audits,attempted:ctx.responseAttempted};
 }
 const amount=await run("一次388",history);
 assert.equal(amount.sends.length,1);
 assert.match(amount.sends[0],/RM388/u);
 assert.doesNotMatch(amount.sends[0],/每次RM388/u);
 assert.equal(amount.reviews.length,0);
 const later=await run("过后呢？",[...history,user("一次388"),bot("Package A: RM388")],{regenerateFails:true});
 assert.equal(later.sends.length,1);
 assert.doesNotMatch(later.sends[0],/RM\d+/u);
 assert.equal(later.reviews.length,1);
 assert.equal(later.reviews[0][3],"information");
 const freq=await run("一个月做一次？还是如何",history);
 assert.equal(freq.sends.length,1);
 assert.match(freq.sends[0],/每周1次/u);
 assert.equal(freq.reviews.length,0);
 for(const result of [await run("有肌瘤可以做吗？",history),await run("一次388",history,{owned:false}),await run("一次388",history,{pending:false})]){
   assert.equal(result.sends.length,0);
   assert.equal(result.reviews.length,0);
 }
});
