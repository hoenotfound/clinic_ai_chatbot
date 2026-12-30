"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {resolveDeliveredResultPrice,shouldApplyModelLedPricing,shouldBlockRejectedModelPricing,hasCustomerRequestedPriceReply}=require("../src/utils/aiPricingIntentDecision");
const {resolveApprovedPricingAssessment}=require("../src/utils/approvedPricingDecision");
const {ensureVerifiedPriceReply}=require("../src/utils/verifiedPriceReply");
const {finalizePricingMediaAuthority}=require("../src/utils/finalPricingMediaAuthority");
const {resolvePricePromotionForReply}=require("../src/utils/pricePromotionTrigger");
const now=Date.now();
const names=["3D 小颜术","9D 逆龄抗衰","3D + 9D 组合"];
const services=names.map(name=>({name,priceRange:"RM488"}));
const serviceAliases=[{alias:"3D",officialService:names[0]},{alias:"9D",officialService:names[1]}];
const image1="/api/config/result-media/image/55",image2="/api/config/result-media/image/60";
const resultMedia=[{enabled:true,service:names[1],items:[{imageUrl:image1},{imageUrl:image2}]}];
const promotion=(name,price)=>({name:"First Trial",linkedService:name,sendOnPriceQuery:true,
 validFrom:"2000-01-01",validUntil:"2999-12-31",imageUrl:"https://example.test/promo-"+price,caption:"First Trial RM"+price,pricing:{currency:"MYR",offer:price}});
const turn=(role,content,seconds,extra={})=>({role,content,pricingCreatedAtMs:now-seconds*1000,...extra});
const bot=(content,seconds,extra={})=>turn("assistant",content,seconds,{pricingDeliveredBotMessage:true,...extra});
function fixture(){
 const customerText="多少钱";
 return {now,services,serviceAliases,resultMedia,customerText,promotions:[promotion(names[0],388),promotion(names[1],488)],
  conversationHistory:[
   turn("user","Hi～想了解 Neutro Sense TCM 3D 小颜术，可以 WhatsApp 跟进我和发相关优惠～",48),
   turn("user","Hi～想了解 Neutro Sense TCM 9D 护理，有后续配套和优惠可以 WhatsApp 发我 😊",42),
   bot("Hi～欢迎回来 😊 3D小颜术是徒手做的脸型和轮廓护理，不打针哦～",40),
   bot("Hi～欢迎回来 😊 看到你对 3D 小颜术和 9D 逆龄抗衰都想了解呢！想改善脸型轮廓还是紧致度？",33),
   bot("这个是我们顾客完成【9D逆龄抗衰】后的 Before & After ❣️",31,{verifiedOutboundImageUrl:image1}),
   bot("再给你看一个顾客【9D 逆龄抗衰】护理后的 Before & After 😊",27,{verifiedOutboundImageUrl:image2}),
   turn("user",customerText,0)
 ]};
}
test("customer-selected 9D plus delivered result photos recovers a price independently of model flags",async()=>{
 const a=fixture(),d=resolveDeliveredResultPrice(a);
 assert.equal(d?.treatment,names[1]);assert.equal(d?.prices[0].price,"RM488");
 const approved=resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:d});
 assert.equal(approved.reason,"approved");
 const modelIntent={structured:true,outcome:"normal",priceQuery:true,treatment:names[0]};
 assert.equal(shouldApplyModelLedPricing({mode:"enabled",legacyApproval:approved,semanticApproval:{decision:{treatment:names[0]}},hasSpecialDecision:true}),false);
 assert.equal(shouldBlockRejectedModelPricing({mode:"enabled",legacyApproval:approved,modelIntent,hasSpecialDecision:true}),false);
 const reply=ensureVerifiedPriceReply({...a,reply:"请问你想了解哪项疗程的价格呢？我帮你确认 😊",
  treatment:d.treatment,clarifiedPriceService:d.treatment,pricingDecision:approved.decision,priceRequested:true,priceOnlyResponse:true,language:"zh"}).reply;
 assert.match(reply,/RM488/);assert.doesNotMatch(reply,/RM388/);
 const plan=finalizePricingMediaAuthority({...a,authorityRequired:true,approvedDecision:approved.decision,reply});
 assert.equal(plan.reason,null);
 const media=await resolvePricePromotionForReply({...a,now:new Date(now),priceQuery:true,
  aiPricingEnabled:true,pricingDecision:plan.decision,treatment:d.treatment,verifiedServiceFromText:d.treatment,
  textSendSucceeded:true,contactId:1,wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>false});
 assert.equal(media?.packages?.length,1);
});
test("a shared active facial offer quotes both treatments, not the individual price",()=>{
 const a=fixture();
 a.promotions=names.map(name=>({...promotion(name,488),sharedOfferKey:"shared-facial",imageUrl:"https://example.test/shared",caption:"3D + 9D RM488"}));
 const d=resolveDeliveredResultPrice(a);
 const approved=resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:d});
 assert.equal(approved.reason,"approved");
 const reply=ensureVerifiedPriceReply({...a,reply:"9D RM488",treatment:d.treatment,clarifiedPriceService:d.treatment,
  pricingDecision:approved.decision,priceRequested:true,priceOnlyResponse:true,language:"zh"}).reply;
 assert.match(reply,/3D \+ 9D/);assert.match(reply,/RM488/);
 assert.equal(finalizePricingMediaAuthority({...a,authorityRequired:true,approvedDecision:approved.decision,reply}).reason,null);
});
test("no unsolicited quote, competing photo, staff message, stale evidence, unknown service or expired price",()=>{
 for(const kind of ["duration","unverified","unknownImage","competingImage","staff","stale","wrongChoice","clinical","expired","ambiguousOwner","topicSwitch"]){
  const a=fixture(),h=a.conversationHistory;
  if(kind==="duration")h.at(-1).content=a.customerText="多久";
  if(kind==="unverified")h.at(-2).pricingDeliveredBotMessage=false;
  if(kind==="unknownImage")h.at(-2).verifiedOutboundImageUrl="unknown";
  if(kind==="competingImage"){h[4].verifiedOutboundImageUrl="other";a.resultMedia=[...a.resultMedia,{enabled:true,service:names[0],items:[{imageUrl:"other"}]}];}
  if(kind==="staff")h[3].pricingStaffAuthored=true;
  if(kind==="stale")h[1].pricingCreatedAtMs=now-25*3600000;
  if(kind==="wrongChoice")h[1].content="想了解3D 小颜术";
  if(kind==="clinical")h[0].content="我怀孕了可以做吗";
  if(kind==="expired")a.promotions=[];
  if(kind==="ambiguousOwner")a.resultMedia=[...a.resultMedia,{enabled:true,service:names[0],items:[{imageUrl:image2}]}];
  if(kind==="topicSwitch")h.splice(-1,0,turn("user","想了解骨盆调理",1));
  assert.equal(resolveDeliveredResultPrice(a),null,kind);
 }
 const a=fixture(),d=resolveDeliveredResultPrice(a);
 assert.equal(resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:d,flagged:true}).decision,null);
 assert.equal(resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:d,marketingStopQuestion:true}).decision,null);
 assert.equal(resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:{...d,prices:[{name:d.prices[0].name,price:"RM999"}]}}).decision,null);
});

test("contextual amounts and prompted concern answers carry the exact customer choice",()=>{
 for(const q of ["这个多少钱","了解下你们收费如何","How much is this?","Berapa harga?","brp"]){
  const a=fixture(),h=a.conversationHistory;
  h.at(-1).content=a.customerText=q;
  h.splice(4,0,turn("user","脸颊松弛",32));
  h[3].content="你主要想改善什么呢？";
  assert.equal(resolveDeliveredResultPrice(a)?.treatment,names[1],q);
 }
 for(const q of ["How much time?","berapa kali","多少钱押金","不要报价","全部疗程多少钱"]){
  const a=fixture();a.conversationHistory.at(-1).content=a.customerText=q;
  assert.equal(resolveDeliveredResultPrice(a),null,q);
 }
});
test("actual server result recovery corrects model-only flags and preserves genuine review",async()=>{
 const vm=require("node:vm"),fs=require("node:fs");
 const source=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=source.indexOf("    const deliveredResultInformationReview =");
 const end=source.indexOf('    const pricingDecision = ["shadow", "enabled"]',start);
 assert.ok(start>0&&end>start);
 const fragment=source.slice(start,end)+"\nreturn {deliveredResultPriceCandidate,flagged,bookingReady,priceQuery,modelPricingStage};";
 async function run(extra={}){
  const a=fixture(),context={text:a.customerText,commercialHistory:a.conversationHistory,clinicConfig:a,
   aiPricingEnabled:true,currentPromotionEnquiry:false,returningPricingHistory:null,flagged:true,reviewRequired:true,reviewType:"information",bookingReady:false,
   languageReviewRequired:false,clinicalAcknowledgement:null,urgentSafety:false,keywordReason:null,
   marketingStopQuestion:false,fixedAdFirstReply:null,verifiedFirstReadableAd:false,twoTreatmentQuote:null,
   numberedPricingSelection:null,scopedPackagePrice:null,modelPricingStage:null,acceptedStaffOffer:null,
   serviceQuery:false,serviceQuerySource:null,priceQuery:false,packageQuery:true,details:{},
   isActiveSafetyConcern:()=>false,hasClinicalMediaRisk:()=>false,isExplicitStaffRequest:()=>false,
   resolveDeliveredResultPrice,resolveApprovedPricingAssessment,hasConflictingStaffPrice:()=>false,readRoutineReviewEvidence:async()=>({pendingClinicalReview:false}),
   replyOverrideAudit:{note(){}},...extra};
  return vm.runInNewContext("(async()=>{"+fragment+"})()",context);
 }
 const recovered=await run();assert.equal(recovered.deliveredResultPriceCandidate?.treatment,names[1]);assert.equal(recovered.flagged,false);
 const extended=fixture().conversationHistory;
 extended.splice(2,0,...Array.from({length:16},()=>bot("9D 护理介绍",1)));
 extended.forEach((t,i)=>t.pricingCreatedAtMs=now-(extended.length-1-i)*1000);
 const long=await run({commercialHistory:extended.slice(-18),returningPricingHistory:extended});
 assert.equal(long.deliveredResultPriceCandidate?.treatment,names[1]);assert.equal(long.flagged,false);
 const booking=await run({flagged:false,reviewRequired:false,bookingReady:true});assert.equal(booking.bookingReady,false);
 const stage=await run({flagged:false,reviewRequired:false,modelPricingStage:"subsequent_session"});
 assert.equal(stage.deliveredResultPriceCandidate?.treatment,names[1]);assert.equal(stage.modelPricingStage,null);
 const pending=await run({flagged:false,reviewRequired:false,modelPricingStage:"subsequent_session",readRoutineReviewEvidence:async()=>({pendingClinicalReview:true})});
 assert.equal(pending.deliveredResultPriceCandidate,null);assert.equal(pending.modelPricingStage,"subsequent_session");
 for(const extra of [{reviewType:"clinical"},{urgentSafety:true},{acceptedStaffOffer:{}},{readRoutineReviewEvidence:async()=>({pendingClinicalReview:true})}]){
  assert.equal((await run(extra)).deliveredResultPriceCandidate,null);
 }
});

test("ambiguous Malay shorthand needs independently approved commercial context",()=>{
 for(const q of ["berapa","brapa","brp","berapa ya","berapa eh"]){
  assert.equal(hasCustomerRequestedPriceReply({customerText:q}),false,q);
 }
 const a=fixture();a.conversationHistory.at(-1).content=a.customerText="brp";
 const d=resolveDeliveredResultPrice(a);
 const approved=resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:d});
 assert.equal(approved.reason,"approved");
 assert.equal(hasCustomerRequestedPriceReply({customerText:"brp",pricingDecision:approved.decision}),true);
 for(const q of ["Berapa harga?","多少钱","这个多少钱","了解下你们收费如何"]){
  assert.equal(hasCustomerRequestedPriceReply({customerText:q}),true,q);
 }
});
test("genuine subsequent-session evidence cannot be overwritten by result-image recovery",()=>{
 for(const q of ["第二次多少钱","9D 正常价多少钱","9D 之后每次多少钱","How much is the next session?","Berapa harga sesi kedua?"]){
  const a=fixture();a.conversationHistory[1].content=q;
  assert.equal(resolveDeliveredResultPrice(a),null,q);
 }
 const a=fixture();
 a.conversationHistory.splice(1,0,turn("user","9D 第二次多少钱",45));
 assert.equal(resolveDeliveredResultPrice(a),null);
 const b=fixture();
 b.conversationHistory.at(-1).content=b.customerText="下次多少钱";
 assert.equal(resolveDeliveredResultPrice(b),null);
});
test("actual cancelled send branch records once and never enters optional media",async()=>{
 const vm=require("node:vm"),fs=require("node:fs");
 const source=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=source.indexOf("    if (sendOutcome.sendResult.cancelled) {\n      if(latePriceFactsChanged)");
 const end=source.indexOf("    // If this turn recovered",start);
 const auditStart=source.indexOf("    var pricingStageRecorded;");
 const auditEnd=source.indexOf("    // No optional promotional",auditStart);
 assert.ok(start>0&&end>start&&auditStart>0&&auditEnd>auditStart);
 const writes=[],a=fixture(),d=resolveDeliveredResultPrice(a);
 const approval=resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:d});
 const ctx={latePriceFactsChanged:false,sendOutcome:{sendResult:{cancelled:true,success:false}},channel:"whatsapp",from:"test",
  wasFirstMessage:false,keywordReason:null,hasCustomerRequestedPriceReply,text:a.customerText,clinicConfig:{aiPricingOfferEnquiriesEnabled:true},
  staleModelPricing:false,priceQuery:true,packageQuery:false,pricingDecision:d,approvedPricingDecision:approval.decision,
  twoTreatmentQuote:null,comboOfferDecision:null,shadowPriceException:null,scopedPackagePrice:null,numberedPricingSelection:null,
  finalPricingPlan:{quoteStatus:"quoted"},pricingDecisionAuditRepo:{recordDecision:async x=>writes.push(x)},
  contact:{id:1},savedInbound:{id:2},aiReplyCancellation:{inboundMessageCanSend:()=>true},aiPricingMode:"enabled",pricingApproval:approval,reply:"RM488",console:{log(){},warn(){}}};
 await vm.runInNewContext("(async()=>{\n"+source.slice(start,end)+"\nthrow Error('cancelled branch did not return');\n"+source.slice(auditStart,auditEnd)+"\n})()",ctx);
 assert.equal(writes.length,1);assert.equal(writes[0].replyStatus,"cancelled_before_send");
 assert.equal(writes[0].mediaStatus,"skipped");assert.equal(writes[0].mediaReason,"cancelled_before_send");
 const lateWrites=[];
 await vm.runInNewContext("(async()=>{\n"+source.slice(start,end)+"\nthrow Error('late price cancellation did not return');\n})()",
   {...ctx,latePriceFactsChanged:true,holdChangedPrice:async()=>lateWrites.push("held")});
 assert.deepEqual(lateWrites,["held"]);
 assert.equal(writes.length,1,"late price cancellation cannot record ordinary cancellation or enter media");
});

test("delivered photo price context survives a neutral closing and longer verified discussion",()=>{
 for(const wording of ["有任何问题都可以随时问我哦 😊","Feel free to ask me.","Jika ada soalan, boleh tanya saya."]){
   const a=fixture();const h=a.conversationHistory;
   h.splice(2,0,...Array.from({length:14},(_,i)=>bot("9D 护理介绍",41-i/100)));
   // Keep all actual timestamps monotonic; the original choice stays recent.
   h.forEach((t,i)=>t.pricingCreatedAtMs=now-(h.length-1-i)*1000);
   h.splice(-1,0,bot(wording,0.5));
   const d=resolveDeliveredResultPrice(a);
   assert.equal(d?.treatment,names[1],wording);
   assert.equal(resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:d}).reason,"approved");
 }
 for(const wording of ["Would you prefer 3D?","RM388","Where are you located?"]){
   const a=fixture();a.conversationHistory.splice(-1,0,bot(wording,1));
   assert.equal(resolveDeliveredResultPrice(a),null,wording);
 }
});


test("final wording hold records verified pricing before the send plan exists",async()=>{
 const vm=require("node:vm"),fs=require("node:fs");
 const source=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=source.indexOf("    var pricingStageRecorded;");
 const end=source.indexOf("    // No optional promotional",start);
 assert.ok(start>0&&end>start);
 assert.match(source,/recordPricingStage\(null,"final_non_model_wording_held","held_before_send"\)/);
 const writes=[],a=fixture(),d=resolveDeliveredResultPrice(a);
 const approval=resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:d});
 assert.ok(approval.decision);
 const ctx={hasCustomerRequestedPriceReply,text:a.customerText,clinicConfig:{aiPricingOfferEnquiriesEnabled:true},
  staleModelPricing:false,priceQuery:true,packageQuery:false,pricingDecision:d,approvedPricingDecision:approval.decision,
  twoTreatmentQuote:null,comboOfferDecision:null,shadowPriceException:null,scopedPackagePrice:null,numberedPricingSelection:null,
  pricingDecisionAuditRepo:{recordDecision:async x=>writes.push(x)},contact:{id:1},savedInbound:{id:2},
  aiPricingMode:"enabled",pricingApproval:approval,console:{warn(){}}};
 // The real server has lexical sendOutcome and finalPricingPlan declarations
 // below the hold. Explicitly exercise the temporal dead zone and idempotency.
 await vm.runInNewContext("(async()=>{\n"+source.slice(start,end)+
  '\nrecordPricingStage(null,"final_non_model_wording_held","held_before_send");'+
  '\nrecordPricingStage(null,"final_non_model_wording_held","held_before_send");'+
  '\nconst finalPricingPlan=null,sendOutcome=null;\n})()',ctx);
 assert.equal(writes.length,1);assert.equal(writes[0].approved,true);
 assert.equal(writes[0].treatment,approval.decision.treatment);
 assert.equal(writes[0].replyStatus,"held_before_send");
 assert.equal(writes[0].mediaStatus,"skipped");
 assert.equal(writes[0].mediaReason,"final_non_model_wording_held");
 assert.equal(writes[0].mediaPackagesSelected,0);
});

test("a mistaken model clinical acknowledgement cannot block a verified hours and price question",async()=>{
 const source=require("node:fs").readFileSync(require.resolve("../src/server"),"utf8");
 const start=source.indexOf('    const businessPriceReviewFacts=require("./utils/verifiedPricingBusinessFacts");');
 const end=source.indexOf("    // This explicit clinic opt-in",start);
 assert.ok(start>0&&end>start);
 const a=fixture(),policy=require("../src/utils/aiReviewPolicy");
 a.customerText=a.conversationHistory.at(-1).content="Operation hours, price ?";
 const execute=overrides=>require("node:vm").runInNewContext("(async()=>{"+source.slice(start,end)+";return {reviewType,clinicalAcknowledgement};})()",{
  require:require("node:module").createRequire(require.resolve("../src/server")),aiPricingEnabled:true,flagged:true,reviewRequired:true,reviewType:"clinical",
  modelPricingIntent:{structured:true,outcome:"review_required",reviewType:"clinical"},languageReviewRequired:false,
  clinicalAcknowledgement:"The practitioner can check with you.",acceptedStaffOffer:null,contact:{mode:"ai",needs_attention:false},
  keywordReason:null,urgentSafety:false,marketingStopQuestion:false,bookingReady:false,isActiveSafetyConcern:()=>false,
  isExplicitStaffRequest:()=>false,hasClinicalMediaRisk:policy.hasClinicalMediaRisk,categorizeAiReview:policy.categorizeAiReview,
  rm68ClinicalConcern:false,needsUnverifiedPulseDepthReview:()=>false,clinicConfig:{...a,businessType:"tcm_clinic",businessName:"Neutro Sense"},
  commercialHistory:a.conversationHistory,text:a.customerText,canSendAutomatedReply:()=>true,
  readRoutineReviewEvidence:async()=>({pendingClinicalReview:false}),replyOverrideAudit:{note(){}},
  resolveDeliveredResultPrice,resolveApprovedPricingAssessment,hasConflictingStaffPrice:require("../src/utils/aiPricingIntentDecision").hasConflictingStaffPrice,...overrides});
 const output=await execute({});
 assert.equal(output.reviewType,"information");assert.equal(output.clinicalAcknowledgement,null);
 for(const overrides of [{readRoutineReviewEvidence:async()=>({pendingClinicalReview:true})},
   {contact:{mode:"human"}},{canSendAutomatedReply:()=>false},
   {commercialHistory:a.conversationHistory.filter(t=>!t.verifiedOutboundImageUrl)},
   {commercialHistory:[turn("user","我怀孕了可以做吗",70),...a.conversationHistory]},
   {text:"I had an operation yesterday, price?"}]){
    const held=await execute(overrides);
    assert.equal(held.reviewType,"clinical");
    assert.ok(held.clinicalAcknowledgement);
 }
});
