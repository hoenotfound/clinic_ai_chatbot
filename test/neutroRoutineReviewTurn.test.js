"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {routineReviewTurnKind,acceptRoutineReviewCorrection}=require("../src/utils/neutroRoutineReviewTurn");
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
   assert.equal(res.reply,null);
   assert.equal(res.source,"staff_review_only");
 }
});
test("AI-first review may keep validated neutral natural language and required specialty safety",async()=>{
 const context={structuredReview:true,persisted:true,draft:"中医师需要先评估您的情况",customerText:"我有肌腺瘤",allowCorrection:false};
 assert.equal((await resolveReviewAcknowledgement({category:"clinical",language:"zh",context,requireContext:true,allowGenericFallback:false})).reply,context.draft);
 const safety="Please seek medical assessment.";
 assert.equal((await resolveReviewAcknowledgement({category:"clinical",language:"en",context:{...context,draft:"unsafe"},requiredSafetyText:safety,allowGenericFallback:false})).reply,safety);
});
