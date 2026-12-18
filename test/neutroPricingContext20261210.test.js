"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {resolveEngagedSingleServiceContext,resolveEngagedSingleServicePrice,isolatedVerifiedAmountQuestion,resolveModelLedPricingDecision,shouldApplyModelLedPricing}=require("../src/utils/aiPricingIntentDecision");
const {resolveApprovedPricingAssessment}=require("../src/utils/approvedPricingDecision");
const {ensureVerifiedPriceReply,verifiedPendingPriceAcknowledgment}=require("../src/utils/verifiedPriceReply");
const {finalizePricingMediaAuthority,approvedPackagePricesCurrent,finalApprovedQuoteStatus}=require("../src/utils/finalPricingMediaAuthority");
const {serviceCandidates}=require("../src/utils/conversationPromptContext");
const {assistantIntroducesCompetingPaidService,isVerifiedRoutineAssessmentStep}=require("../src/utils/priceFollowUpContext");

const now=Date.parse("2026-12-10T00:36:21.250Z");
const pulse="脉冲波调理", assessment="1对1体态评估", postpartum="产后调理", facial="3D 小颜术";
const services=[pulse,assessment,postpartum,facial,"骨盆调理"].map(name=>({name}));
const serviceAliases=[
 {alias:"脉冲波",officialService:pulse},
 {alias:"产后",officialService:postpartum},
 {alias:"身体评估",officialService:assessment},
 {alias:"体态评估",officialService:assessment},
 {alias:"1对1评估",officialService:assessment},
 {alias:"3D",officialService:facial},
];
const promotions=[{name:pulse+" First Trial",linkedService:pulse,sendOnPriceQuery:true,
 validFrom:"2026-01-01",validUntil:"2027-12-31",imageUrl:"https://example.test/pulse-price",
 caption:"First Trial RM388",pricing:{currency:"MYR",offer:388,normal:688}}];
const entries=[
 ["user","📎 [Customer sent a WhatsApp message that could not be displayed]"],
 ["assistant","Hi～欢迎来到 Neutro Sense 😊\n\n想了解哪方面的护理呢？\n\n可以点下面的选项，或直接告诉我们想了解的护理～"],
 ["assistant","我们也有提供以下护理哦 🥰\n\n可以点下面的选项，或直接告诉我们想了解的护理～"],
 ["user",pulse],
 ["assistant","脉冲波调理结合了中医调理理念和现代仪器辅助，属于全身性的护理，中医师也会针对你比较在意的部位做加强～常见像是局部线条管理（肚子、腰臀、腿）、产后调理，或是肌肉紧绷疲劳放松都可以了解 😊\n\n亲爱的，你目前主要是在意肚子、腰臀线条，还是肌肉紧绷或产后调理呢？"],
 ["assistant","这是 Neutro Sense 脉冲波调理顾客的 Before & After 参考图 😊\n这是个别护理案例，实际变化因人而异，无法保证每个人都有相同效果。",{verifiedOutboundImageUrl:"https://example.test/result-1"}],
 ["assistant","再分享一组 Neutro Sense 脉冲波调理的顾客 Before & After 参考图 😊\n图片仅供个别案例参考，是否适合调理及实际变化需由中医师评估。",{verifiedOutboundImageUrl:"https://example.test/result-2"}],
 ["user","肚子"],
 ["assistant","明白的 😊 针对肚子这部分，中医师会在全身护理的基础上，帮你针对腹部线条做重点加强～\n\n你可以先让中医师为你做1对1的身体评估，了解一下你的腹部状态再看看怎么调理。你通常平日还是周末过来比较方便呢？"],
 ["user","价格是？"],
];
const history=(rows=entries)=>rows.map(([role,content,extra],i)=>({role,content,
 pricingCreatedAtMs:now-(rows.length-1-i)*1000,
 ...(role==="assistant"?{pricingDeliveredBotMessage:true}:{}),...extra}));
function options(rows=entries,extra={}){
 return {now,services,serviceAliases,promotions,complimentaryAssessmentExperienceEnabled:true,
 customerText:rows.at(-1)[1],conversationHistory:history(rows),...extra};
}
test("Dec 10 production replay: customer-selected Pulse Wave survives result images, concern reply and routine assessment",()=>{
 const input=options();
 const candidates=serviceCandidates(services,serviceAliases);
 assert.equal(isolatedVerifiedAmountQuestion(input.customerText),true);
 assert.equal(assistantIntroducesCompetingPaidService(input.conversationHistory[4],pulse,candidates),false);
 assert.equal(isVerifiedRoutineAssessmentStep(input.conversationHistory[8],candidates),true);
 const decision=resolveEngagedSingleServicePrice(input);
 assert.equal(decision?.treatment,pulse);
 assert.deepEqual(decision.prices.map(p=>p.price),["RM388"]);
 const approval=resolveApprovedPricingAssessment({...input,mode:"enabled",aiDecision:decision});
 assert.equal(approval.reason,"approved");
 // The protected, verified customer-context decision must not be displaced
 // by an incomplete or wrong model interpretation on the same turn.
 for(const modelTreatment of [null,facial,pulse]){
  const model=resolveModelLedPricingDecision({...input,modelIntent:{structured:true,outcome:"normal",priceQuery:true,packageQuery:false,treatment:modelTreatment}});
  const semantic=resolveApprovedPricingAssessment({...input,mode:"enabled",aiDecision:model});
  assert.equal(shouldApplyModelLedPricing({mode:"enabled",legacyCandidate:decision,legacyApproval:approval,semanticApproval:semantic,hasSpecialDecision:true}),false);
 }
 const reply=ensureVerifiedPriceReply({...input,reply:"脉冲波调理首次体验优惠价是 RM388 哦 😊",
  treatment:pulse,pricingDecision:approval.decision,priceRequested:true,priceOnlyResponse:true,
  preserveNaturalReply:true,aiFirstReplyAuthority:true,language:"zh"});
 assert.equal(reply.reply,"脉冲波调理首次体验优惠价是 RM388 哦 😊");
 assert.equal(reply.restored,false);
 assert.match(reply.reply,/RM388/u);
 assert.doesNotMatch(reply.reply,/哪项疗程|哪项护理/u);
 const media=finalizePricingMediaAuthority({...input,authorityRequired:true,approvedDecision:approval.decision,reply:reply.reply,naturalReplyAuthority:true});
 assert.equal(media.decision?.treatment,pulse);
 assert.equal(media.solicitedPricing,true);
});
test("Context repair cannot turn unknown photos, actual competing offers, refusals or clinical queries into pricing authority",()=>{
 const modify=(index,entry)=>entries.map((row,i)=>i===index?entry:row);
 const cases=[
  modify(6,["assistant","参考图",{verifiedOutboundImageUrl:"https://example.test/unknown"}]),
  modify(6,["assistant","3D 小颜术 Before & After",{verifiedOutboundImageUrl:"https://example.test/other"}]),
  modify(6,["assistant",entries[6][1],{...entries[6][2],pricingDeliveredBotMessage:false}]),
  modify(4,["assistant",entries[4][1]+"\n另外也可以选择产后调理。"]),
  modify(4,["assistant",entries[4][1].replace("肌肉紧绷或产后调理呢","肌肉紧绷或想做产后调理呢")]),
  modify(8,["assistant","你可以单独预约免费的1对1身体评估+体验，正式疗程另外收费。"]),
  modify(8,["assistant","也可以做3D 小颜术。"]),
  modify(8,["assistant","[Verified STAFF message] 价格还需要确认",{pricingStaffAuthored:true}]),
  modify(9,["user","没有价格明细，都是不需要了，谢谢🙏"]),
  modify(9,["user","我有子宫肌瘤，可以做吗？"]),
  modify(9,["user","多久？"]),
  modify(9,["user","评估收费吗？"]),
 ];
 for(const rows of cases){
  const input=options(rows);
  assert.equal(resolveEngagedSingleServicePrice(input),null,JSON.stringify(rows.at(-1)));
 }
 assert.equal(resolveEngagedSingleServicePrice(options(entries,{promotions:[]})),null);
 const input=options();
 const decision=resolveEngagedSingleServicePrice(input);
 for(const guard of [{flagged:true},{bookingReady:true},{keywordReason:"staff"},{marketingStopQuestion:true}]){
  assert.equal(resolveApprovedPricingAssessment({...input,mode:"enabled",aiDecision:decision,...guard}).decision,null);
 }
});

test("A known treatment without a verified offer remains a known topic, never a pricing or media authorization",()=>{
 const input=options(entries,{promotions:[]});
 assert.equal(resolveEngagedSingleServiceContext(input)?.treatment,pulse);
 assert.equal(resolveEngagedSingleServicePrice(input),null);
 const args={...input,treatment:null,pricingDecision:null,priceRequested:true,
  allowContinuedPriceContext:true,preserveNaturalReply:true,aiFirstReplyAuthority:true,language:"zh"};
 const natural="脉冲波调理的价格我帮你跟门店确认一下哦 😊";
 const reply=ensureVerifiedPriceReply({...args,reply:natural});
 assert.equal(reply.reply,natural);
 assert.equal(reply.restored,false);
 assert.equal(reply.unresolvedPriceTreatment,pulse);
 for(const bad of ["请问你想了解哪项疗程的价格呢？","脉冲波调理是 RM999","你想先安排过来体验看看吗？","脉冲波调理的价格门店已经确认了哦","脉冲波调理的价格我帮你跟门店确认一下哦。你已经预约成功了。"]){
  const out=ensureVerifiedPriceReply({...args,reply:bad});
  assert.match(out.reply,/脉冲波调理/);
  assert.match(out.reply,/确认/);
  assert.doesNotMatch(out.reply,/RM999|哪项疗程/);
 }
 const media=finalizePricingMediaAuthority({authorityRequired:true,approvedDecision:null,reply:reply.reply,promotions:[],now});
 assert.equal(media.decision,null);
 const ambiguous=entries.map((row,i)=>i===8?["assistant","你可以单独预约免费的1对1身体评估+体验，正式疗程另外收费。"]:row);
 assert.equal(resolveEngagedSingleServiceContext(options(ambiguous,{promotions:[]})),null);
});

test("Actual server unresolved-price review persists before acknowledgment and rechecks ownership",async()=>{
 const fs=require("node:fs"),vm=require("node:vm");
 const source=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=source.indexOf("    const knownPriceReview=Boolean(");
 const end=source.indexOf("    } else if (flagged) {",start);
 assert.ok(start>0&&end>start);
 const body=source.slice(start,end)+"\n} return {flagged,reviewRequired,priceQuery,packageQuery,serviceQuery};";
 const input=options(entries,{promotions:[]});
 const priced=ensureVerifiedPriceReply({...input,treatment:null,pricingDecision:null,priceRequested:true,
  allowContinuedPriceContext:true,preserveNaturalReply:true,aiFirstReplyAuthority:true,language:"zh",
  reply:"脉冲波调理的价格我帮你跟门店确认一下哦 😊"});
 assert.equal(priced.unresolvedPriceTreatment,pulse);
 async function run(overrides={},recorded={ai_review_id:7},owner={id:1}){
  const calls=[];
  const authority=require("../src/utils/neutroAiReplyAuthority");
  const audit=authority.createReplyOverrideAudit(()=>{});
  audit.modelText(priced.reply);
  const ctx={aiPricingEnabled:true,hasExplicitPriceRequest:require("../src/utils/customerEnquiryEvidence").hasExplicitPriceRequest,
   pricingStages:[],recordPricingStage(...args){ctx.pricingStages.push(args);},
   unresolvedKnownPrice:{treatment:pulse,reply:priced.reply},reply:priced.reply,text:input.customerText,
   flagged:false,bookingReady:false,urgentSafety:false,keywordReason:null,marketingStopQuestion:false,
   isActiveSafetyConcern:()=>false,isExplicitStaffRequest:()=>false,hasClinicalMediaRisk:()=>false,
   approvedPricingDecision:null,staffPriceConflict:false,unresolvedAssessmentPrice:false,fixedAdFirstReply:null,
   twoTreatmentQuote:null,comboOfferDecision:null,repeatVisitPriceReply:null,pelvicPackageComparison:null,regularPriceReply:null,
   reviewRequired:false,reviewType:null,clinicalAcknowledgement:null,modelPricingIntent:null,reviewContinuationTextOnly:false,
   priceQuery:true,packageQuery:true,serviceQuery:true,serviceQuerySource:"model",naturalReplyAuthority:true,modelOwnedWording:true,
   isNeutroAttentionScope:require("../src/utils/neutroAttentionPolicy").isNeutroAttentionScope,process:{env:{}},
   languageReviewRequired:false,mediaLanguage:"zh",contact:{id:1},savedInbound:{id:2},
   verifiedPendingPriceAcknowledgment,categorizeAiReview:()=>"information",contactsRepo:{setAiReviewAttention:async(...args)=>{calls.push(["review",...args]);return recorded;}},
   clearReplyLanguageMismatch:()=>false,replyOverrideAudit:audit,originalModelReply:priced.reply,languageCheckedModelReply:priced.reply,
   modelOwnedOutgoingDecision:authority.modelOwnedOutgoingDecision,clinicConfig:{businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled",aiReplyAuthorityMode:"enabled"},
   wasFirstMessage:false,channel:"whatsapp",from:"test",getAiOwnedContact:async()=>{calls.push(["owner"]);return owner;},
   canSendAutomatedReply:()=>true,deferPendingCheck(){},responseAttempted:false,
   sendTrackedText:async(...args)=>{calls.push(["send",args[1]]);},processingJobId:null,
   preserveBlockedRecovery(){},reviewCorrectionInput:null,
   acceptRoutineReviewCorrection:require("../src/utils/neutroRoutineReviewTurn").acceptRoutineReviewCorrection,
   parseAiReplyResult:x=>x,
   incoming:{text:input.customerText},isDefiniteAppointmentCancellation:()=>false,
   require:path=>require(path.replace("./utils/","../src/utils/")),...overrides};
  if(overrides.modelAuthored===true){audit.modelText(ctx.reply);ctx.languageCheckedModelReply=ctx.reply;}
  if(overrides.correction){
    ctx.reviewCorrectionInput={history:input.conversationHistory,options:{}};
    ctx.modelGetReply=audit.wrapModel(async(history,options)=>{
      calls.push(["correction",options.replyCorrectionContext]);
      assert.equal(options.replyCorrectionContext.routine.treatment,pulse);
      assert.equal(options.replyCorrectionContext.routine.priceStatus,"unknown");
      return overrides.correction;
    },x=>x,{maxCalls:2});
  }
  const result=await vm.runInNewContext("(async()=>{"+body+"})()",ctx);
  return {calls,result,ctx};
 }
 const normal=await run();
 assert.deepEqual(normal.calls.map(c=>c[0]),["review","owner","send"]);
 assert.match(normal.calls[0][3],/脉冲波调理/);
 assert.equal(normal.calls[0][4],"information");
 assert.equal(normal.calls[0][5].unansweredOnly,true);
 assert.equal(normal.calls[2][1],priced.reply);
 assert.equal(normal.ctx.priceQuery,false);
 assert.equal(normal.ctx.packageQuery,false);
 assert.equal(normal.ctx.serviceQuery,false);
 assert.deepEqual((await run({},null)).calls.map(c=>c[0]),["review"]);
 assert.deepEqual((await run({}, {ai_review_id:7},null)).calls.map(c=>c[0]),["review","owner"]);
 assert.deepEqual((await run({marketingStopQuestion:true})).calls,[]);
 assert.deepEqual((await run({approvedPricingDecision:{treatment:pulse}})).calls,[]);
 const changed=await run({reply:"A later unrelated formatter output"});
 assert.deepEqual(changed.calls.map(c=>c[0]),["review","owner","send"]);
 assert.equal(changed.calls[2][1],priced.reply);
 const unsafe=await run({reply:"脉冲波调理的价格已经确认了，RM999"});
 assert.equal(unsafe.calls[2][1],priced.reply);
 const safe=await run({reply:"脉冲波调理的最新价格需要由门店帮你确认哦 😊",modelAuthored:true});
 assert.equal(safe.calls[2][1],"脉冲波调理的最新价格需要由门店帮你确认哦 😊");
 const corrected=await run({languageCheckedModelReply:"请问您要查询哪个疗程？",correction:{
   structured:true,outcome:"review_required",reviewType:"information",text:priced.reply}});
 assert.deepEqual(corrected.calls.map(c=>c[0]),["review","correction","owner","send"]);
 assert.equal(corrected.calls[3][1],priced.reply);
 const invalid=await run({languageCheckedModelReply:"请问您要查询哪个疗程？",correction:{
   structured:true,outcome:"normal",text:"脉冲波调理 RM999"}});
 assert.deepEqual(invalid.calls.map(c=>c[0]),["review","correction"]);
 assert.deepEqual(invalid.ctx.pricingStages,[[null,"staff_review_information","held_before_send"]]);
});

test("Pending-price wording accepts natural English and Malay without accepting completed confirmation or other facts",()=>{
 for(const [language,good,bad] of [
  ["en","I'll check the current price for Pulse Wave treatment with the clinic.","The price for Pulse Wave treatment has already been confirmed."],
  ["ms","Saya akan semak harga rawatan Pulse Wave dengan pihak pusat.","Harga rawatan Pulse Wave sudah disahkan."],
 ]){
  assert.equal(verifiedPendingPriceAcknowledgment(good,pulse,language),true,good);
  assert.equal(verifiedPendingPriceAcknowledgment(bad,pulse,language),false,bad);
  assert.equal(verifiedPendingPriceAcknowledgment(good+" Your booking is confirmed.",pulse,language),false);
 }
});

test("Actual server engaged pricing retains valid text and supplies verified facts without a separate correction call",async()=>{
 const fs=require("node:fs"),vm=require("node:vm");
 const source=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=source.indexOf("      let priced = ensureVerifiedPriceReply(priceReplyInput);");
 const end=source.indexOf("      // If there is no approved commercial decision",start);
 assert.ok(start>0&&end>start);
 const body=source.slice(start,end)+"\nreturn {priced,verifiedEngagedPricingReply};";
 const input=options();
 const decision=resolveApprovedPricingAssessment({...input,mode:"enabled",aiDecision:resolveEngagedSingleServicePrice(input)}).decision;
 assert.equal(decision?.treatment,pulse);
 const good="脉冲波调理首次体验优惠价是 RM388 哦 😊";
 for(const draft of [good,"请问你想了解哪项护理？","脉冲波调理 RM999","脉冲波调理 RM388，预约成功了"]){
   const priceReplyInput={...input,treatment:pulse,pricingDecision:decision,priceRequested:true,
    priceOnlyResponse:true,preserveNaturalReply:true,aiFirstReplyAuthority:true,language:"zh",reply:draft};
   const ctx={priceReplyInput,ensureVerifiedPriceReply,unresolvedKnownPrice:null,verifiedEngagedPricingReply:null,
    naturalReplyAuthority:true,approvedPricingDecision:decision,clinicConfig:input,finalApprovedQuoteStatus,
    Date:{now:()=>now}};
   const result=await vm.runInNewContext("(async()=>{"+body+"})()",ctx);
   assert.equal(finalApprovedQuoteStatus(result.priced.reply,decision,input),"quoted");
   if(draft===good){assert.equal(result.priced.reply,good);assert.equal(result.verifiedEngagedPricingReply,good);}
   else{assert.notEqual(result.priced.reply,draft);assert.equal(result.verifiedEngagedPricingReply,null);}
 }
 assert.doesNotMatch(body,/personalizeVerifiedCopy|modelGetReply/);
});
