"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {selectConfiguredIntroduction}=require("../src/utils/localizedIntroGuard");
const {improveRepeatedPriceClarification}=require("../src/utils/repeatedPriceClarification");
const {selectVerifiedRoutineReply,recoverVerifiedRoutineLanguageReply}=require("../src/utils/neutroAiReplyAuthority");
const {firstReply,PREFILL,campaignContextReply,campaignContinuationPolicy,selectCampaignReply}=require("../src/utils/neutroBreastRm68Campaign");
const config={businessName:"Neutro Sense TCM Centre",businessType:"tcm_clinic",aiPricingIntentMode:"enabled",aiReplyAuthorityMode:"observe",branches:[{name:"Petaling Jaya",address:"C-12-6, Dataran 3 Two Business Centre, Petaling Jaya"}],hours:{weekly:{monday:null,tuesday:{open:"10:00",close:"20:00"},wednesday:{open:"10:00",close:"20:00"},thursday:{open:"10:00",close:"20:00"},friday:{open:"10:00",close:"20:00"},saturday:{open:"10:00",close:"18:00"},sunday:{open:"10:00",close:"18:00"}}}};
test("configured welcome is preserved once, without silently dropping contractual introductions",()=>{
 const intro="Hi 你好 👋 欢迎来到 Neutro Sense TCM～";
 const args={configuredIntro:intro,businessName:config.businessName,preserveNaturalReply:true};
 for(const reply of ["您好，欢迎来到 Neutro Sense TCM 😊\n请问您想了解什么护理呢？","Hello, welcome to Neutro Sense TCM Centre!","Hai, selamat datang ke Neutro Sense TCM."]){
  assert.equal(selectConfiguredIntroduction({...args,reply}),reply);
 }
 for(const reply of ["你好 😊","Welcome to another clinic.","We offer treatments at Neutro Sense TCM."]){
  assert.equal(selectConfiguredIntroduction({...args,reply}),intro+"\n\n"+reply);
 }
 const contractual=intro+"\nFirst Trial RM488";
 assert.equal(selectConfiguredIntroduction({...args,configuredIntro:contractual,reply:"Welcome to Neutro Sense TCM!"}),contractual+"\n\nWelcome to Neutro Sense TCM!");
 assert.equal(selectConfiguredIntroduction({...args,configuredIntro:contractual,reply:contractual+"\nHow can I help?"}),contractual+"\nHow can I help?");
 assert.equal(selectConfiguredIntroduction({...args,preserveNaturalReply:false,reply:"Welcome to Neutro Sense TCM!"}),intro+"\n\nWelcome to Neutro Sense TCM!");
});
test("routine language recovery returns only current verified standalone business facts",()=>{
 const args={config,customerText:"Where are you located?",language:"en"};
 const answer=recoverVerifiedRoutineLanguageReply(args);
 assert.equal(answer?.kind,"verified_location");
 assert.ok(answer.reply.includes(config.branches[0].address));
 assert.doesNotMatch(answer.reply,/appointment|which day/i);
 assert.equal(recoverVerifiedRoutineLanguageReply({...args,customerText:"营业时间？",language:"en"})?.kind,"verified_hours");
 assert.match(recoverVerifiedRoutineLanguageReply({...args,customerText:"营业时间？",language:"en"}).reply,/Monday: Closed/);
 for(const customerText of ["How much and location?","Can I book Tuesday?","Where does it hurt?","治疗多少钱？"]){
  assert.equal(recoverVerifiedRoutineLanguageReply({...args,customerText}),null);
 }
 for(const extra of [{flagged:true},{bookingReady:true},{urgentSafety:true},{keywordReason:"safety"},{marketingStopQuestion:"stop"},{fixedAdFirstReply:{reply:"Campaign"}},{config:{...config,aiReplyAuthorityMode:"legacy"}}]){
  assert.equal(recoverVerifiedRoutineLanguageReply({...args,...extra}),null);
 }
});
test("routine recovery preserves equivalent monetary formatting but rejects changed facts",()=>{
 const answer={kind:"explicit_verified_price",reply:"Current verified price: RM388."};
 const args={config,answer,language:"en"};
 assert.equal(selectVerifiedRoutineReply({...args,draft:"Current verified price: MYR 388.00."}),"Current verified price: MYR 388.00.");
 for(const draft of ["Current verified price: RM399.","Current verified price: RM388.\nGuaranteed results.","Current verified price: RM388.\nYour appointment is confirmed."]){
  assert.equal(selectVerifiedRoutineReply({...args,draft}),answer.reply);
 }
});
test("verified recent pricing selection prevents another identical clarification, without authorizing a quote",()=>{
 const now=Date.now(),generic="请问你想了解哪一项疗程的价格呢？我可以帮你确认 😊";
 const services=[{name:"骨盆调理"},{name:"脉冲波调理"}];
 const turn=(role,content,ms)=>({role,content,pricingCreatedAtMs:now-ms,...(role==="assistant"?{pricingDeliveredBotMessage:true}:{})});
 const history=[turn("user","多少钱？",30000),turn("assistant",generic,20000),turn("user","骨盆调理",1000)];
 const args={customerText:"骨盆调理",reply:generic,conversationHistory:history,services,serviceAliases:[],language:"zh",allowFirstContext:true,verifiedContextOnly:true,now};
 const result=improveRepeatedPriceClarification(args);
 assert.equal(result.changed,true);
 assert.match(result.reply,/骨盆调理/);
 assert.doesNotMatch(result.reply,/RM\d+/);
 assert.equal(improveRepeatedPriceClarification({...args,reply:"好的呀 😊"}).changed,false);
 assert.equal(improveRepeatedPriceClarification({...args,conversationHistory:history.map(t=>({...t,pricingCreatedAtMs:t.pricingCreatedAtMs-25*60*60*1000}))}).changed,false);
 assert.equal(improveRepeatedPriceClarification({...args,conversationHistory:history.map(t=>t.role==="assistant"?{...t,pricingDeliveredBotMessage:false}:t)}).changed,false);
 assert.equal(improveRepeatedPriceClarification({...args,conversationHistory:history.map(t=>t.role==="assistant"?{...t,pricingStaffAuthored:true}:t)}).changed,false);
});
test("RM68 date fallback retains verified dates and availability caveat but does not force an invitation",()=>{
 const now=Date.parse("2026-11-15T01:00:00Z"),customerText="活动哪天？";
 const history=[{role:"user",content:PREFILL},{role:"assistant",content:firstReply(now)},{role:"user",content:customerText}];
 const args={history,customerText,now,language:"zh"};
 const legacy=campaignContextReply(args);
 const natural=campaignContextReply({...args,preserveNaturalReply:true});
 assert.match(legacy,/方便/);
 assert.match(natural,/12月5日/);
 assert.match(natural,/(?:12月)?6日/);
 assert.match(natural,/名额需要由门店确认/);
 assert.doesNotMatch(natural,/方便|RM68/);
 const guarded=campaignContinuationPolicy({...args,preserveNaturalReply:true,reply:"每天都有名额，RM68"});
 assert.equal(guarded.reply,natural);
 assert.equal(guarded.textOnly,true);
 assert.equal(guarded.blocksBooking,true);
 assert.match(firstReply(now),/方便/,"exact opening remains unchanged");
});
test("ordinary-date and expired campaign wording only preserves fact-equivalent text",()=>{
 const now=Date.parse("2026-11-15T01:00:00Z"),customerText="Can I come today?";
 const history=[{role:"user",content:PREFILL},{role:"assistant",content:firstReply(now)},{role:"user",content:customerText}];
 const args={history,customerText,now,language:"en",preserveNaturalReply:true};
 const fallback=campaignContextReply(args);
 assert.ok(fallback);
 const draft=fallback.replace(/😊/gu,"").trim();
 assert.equal(selectCampaignReply({...args,fallback,reply:draft}),draft);
 assert.equal(selectCampaignReply({...args,fallback,reply:"RM68 is available today. Your appointment is confirmed."}),fallback);
});

test("whole-turn pricing clarifications accept natural variants, not useful mixed answers",()=>{
 const {isPriceClarification}=require("../src/utils/repeatedPriceClarification");
 for(const draft of ["请问您想了解哪个护理配套的收费呢？","请问你想了解哪一项疗程的价格呢？我可以帮你确认 😊",
  "Which treatment would you like the price for?","Which service's price would you like to know?","Harga untuk rawatan yang mana ya?"]){
  assert.equal(isPriceClarification(draft,true),true,draft);
 }
 for(const draft of ["Package A or B?","Which treatment? RM388","请问您想了解哪个护理配套的收费呢？我们在PJ。",
  "Which treatment's price? Your appointment is confirmed.","Harga untuk rawatan yang mana ya? RM388"]){
  assert.equal(isPriceClarification(draft,true),false,draft);
 }
});
test("conditional routine answers do not accept added confirmations",()=>{
 const answer={kind:"verified_rm68_campaign",reply:"The centre needs to confirm availability."};
 const args={config,answer,language:"en"};
 for(const draft of ["Yes.\n"+answer.reply,"Of course! "+answer.reply,"Sure! "+answer.reply,"✅ "+answer.reply,
  "Hello!\nYes.\n"+answer.reply,answer.reply+" 👍", "❌ "+answer.reply]){
  assert.equal(selectVerifiedRoutineReply({...args,draft}),answer.reply,draft);
 }
 const draft="Hello!\n"+answer.reply+"\nThanks!";
 assert.equal(selectVerifiedRoutineReply({...args,draft}),draft);
});
test("language recovery preserves configured mixed enquiry facts and records unresolved price separately",()=>{
 const args={config,customerText:"How much and location?",language:"en",allowMixedPrice:true};
 const answer=recoverVerifiedRoutineLanguageReply(args);
 assert.equal(answer?.kind,"verified_mixed_price_location");
 assert.ok(answer.reply.includes(config.branches[0].address));
 assert.equal(answer.needsReview,true);
 assert.doesNotMatch(answer.reply,/RM\s*\d+/u);
 assert.equal(recoverVerifiedRoutineLanguageReply({...args,allowMixedPrice:false}),null);
 assert.equal(recoverVerifiedRoutineLanguageReply({...args,approvedPricingDecision:{clinicalHistory:true}}),null);
 const fixture=require("./fixtures/neutro-pricing-assessment-20261127.json");
 const configured={...config,services:fixture.services,serviceAliases:fixture.serviceAliases,promotions:fixture.promotions};
 const current=require("../src/utils/verifiedPriceReply").verifiedPricesForService("骨盆调理",configured.promotions,"",[],{allowTextOnlyOffers:true});
 assert.ok(current?.length);
 const verified=recoverVerifiedRoutineLanguageReply({...args,config:configured,customerText:"How much is pelvic correction and location?",
  approvedPricingDecision:{type:"price",treatment:"骨盆调理",prices:current}});
 assert.ok(verified?.reply.includes(config.branches[0].address));
 // A formatter that cannot independently prove its quote remains a partial
 // answer; it may not expose an unverified amount.
 if(!verified.needsReview){
   assert.equal(require("../src/utils/finalPricingMediaAuthority").finalApprovedQuoteStatus(
     verified.reply,{type:"price",treatment:"骨盆调理",prices:current},
     {promotions:configured.promotions,services:configured.services,serviceAliases:configured.serviceAliases}),"quoted");
 }else assert.doesNotMatch(verified.reply,/RM\s*\d+/u);
});
test("real repeated-price boundary runs after special price selection and disables only stale media",()=>{
 const fs=require("node:fs"),vm=require("node:vm");
 const server=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=server.indexOf("    // If a verified amount still cannot be quoted,");
 const end=server.indexOf("    // A marketing STOP must not become a price/promotion reply",start);
 assert.ok(start>server.indexOf("let repeatVisitPriceReply =")&&end>start);
 const now=Date.now(),generic="请问您想了解哪个护理配套的收费呢？";
 const history=[{role:"user",content:"多少钱？",pricingCreatedAtMs:now-30000},{role:"assistant",content:"请问你想了解哪一项疗程的价格呢？我可以帮你确认 😊",pricingCreatedAtMs:now-20000,pricingDeliveredBotMessage:true},{role:"user",content:"骨盆调理",pricingCreatedAtMs:now-1000}];
 for(const sender of ["primary","secondary"]){
  for(const [extra,legacyExpected] of [[{},true],[{approvedPricingDecision:{type:"price"}},false],[{repeatVisitPriceReply:{mode:"before_promo"}},false],[{isContextualResultOutcomeQuestion:()=>true},false],[{hasIndependentResultRequest:()=>true},false],[{bookingReady:true},false]]){
   for(const naturalReplyAuthority of [false,true]){
   const expected=!naturalReplyAuthority&&legacyExpected;
   const ctx={...require("../src/utils/neutroAiReplyAuthority"),improveRepeatedPriceClarification,console:{warn(){}},naturalReplyAuthority,
    replyOverrideAudit:{change(){}},clinicConfig:{...config,services:[{name:"骨盆调理"}],serviceAliases:[]},
    contact:{whatsapp_sender_key:sender},commercialHistory:history,text:"骨盆调理",reply:generic,mediaLanguage:"zh",
    flagged:false,marketingStopQuestion:null,twoTreatmentQuote:null,repeatVisitPriceReply:null,pelvicPackageComparison:null,
    approvedPricingDecision:null,bookingReady:false,urgentSafety:false,keywordReason:null,fixedAdFirstReply:null,
    staffPriceConflict:false,rejectedModelPricing:false,comboOfferDecision:null,isContextualResultOutcomeQuestion:()=>false,hasIndependentResultRequest:()=>false,
    isActiveSafetyConcern:()=>false,hasClinicalMediaRisk:()=>false,isExplicitStaffRequest:()=>false,
    priceQuery:true,packageQuery:true,serviceQuery:true,serviceQuerySource:"model",reviewContinuationTextOnly:false,...extra};
   vm.runInNewContext(server.slice(start,end),ctx);
   assert.equal(ctx.reviewContinuationTextOnly,expected);
   assert.equal(ctx.priceQuery,!expected);
   assert.equal(ctx.packageQuery,!expected);
   assert.equal(ctx.serviceQuery,!expected);
   assert.equal(ctx.reply===generic,!expected);
   }
  }
 }
});

test("named price plus location is recognized without treating symptom position as an address",()=>{
 const {isBusinessLocationQuestion}=require("../src/utils/verifiedPricingBusinessFacts");
 for(const q of ["How much is pelvic correction and location?","Price for pulse wave and location?","Berapa harga rawatan pelvis dan lokasi?","骨盆调理多少钱，还有地址？"]){
  assert.equal(isBusinessLocationQuestion(q),true,q);
 }
 for(const q of ["How much is the pain and location?","How much is pelvic correction? Where is my pain located?","Where is the swelling located?"]){
  assert.equal(isBusinessLocationQuestion(q),false,q);
 }
});
test("explicit result photos remain eligible for existing checks even alongside pricing",()=>{
 const {isContextualResultOutcomeQuestion,hasIndependentResultRequest}=require("../src/utils/resultMediaTrigger");
 for(const q of ["How much for pelvic correction? Can I see before and after photos?","骨盆调理多少钱？可以看效果图吗？","Berapa harga? Boleh tengok gambar hasil?"]){
  assert.equal(hasIndependentResultRequest(q),true,q);
  assert.equal(isContextualResultOutcomeQuestion(q),false,q);
 }
 for(const q of ["How much for pelvic correction?","How much? Don't send before and after photos.","多少钱？不要发效果图"]){
  assert.equal(hasIndependentResultRequest(q),false,q);
 }
});
test("the same price question grammar recognizes an earlier multilingual clarification",()=>{
 const {resolveClarifiedPriceService}=require("../src/utils/priceClarificationContext");
 const services=[{name:"骨盆调理"}];
 for(const question of ["请问您想了解哪款护理配套的收费呢？","Which service's price would you like to know?","Kos untuk rawatan yang mana ya?"]){
  const history=[{role:"user",content:"多少钱？"},{role:"assistant",content:question,pricingDeliveredBotMessage:true},{role:"user",content:"骨盆调理"}];
  assert.equal(resolveClarifiedPriceService({customerText:"骨盆调理",conversationHistory:history,services}),"骨盆调理",question);
 }
});
test("hours validation retains greetings, not a new affirmative claim or arbitrary symbols",()=>{
 const {confirmedBusinessHoursAnswer,verifyBusinessHoursDraft}=require("../src/utils/verifiedPricingBusinessFacts");
 const facts=confirmedBusinessHoursAnswer({customerText:"Opening hours?",hours:config.hours,language:"en"});
 for(const draft of ["Yes! "+facts.reply,"Of course! "+facts.reply,"✅ "+facts.reply,"❌ "+facts.reply,facts.reply+" 👍"]){
  assert.equal(verifyBusinessHoursDraft(draft,facts,{allowNeutralCourtesy:true}),false,draft);
 }
 assert.equal(verifyBusinessHoursDraft("Hello! "+facts.reply+" Thanks!",facts,{allowNeutralCourtesy:true}),true);
});
test("actual final language boundary retains only independently verified existing promotional permission",async()=>{
 const fs=require("node:fs"),vm=require("node:vm");
 const server=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=server.indexOf("    // Check the text after all transformations.");
 const end=server.indexOf("    if(!flagged&&!reviewRequired&&!bookingReady&&!urgentSafety&&!keywordReason&&!marketingStopQuestion){",start);
 assert.ok(start>0&&end>start);
 const promotions=[{name:"Pulse Wave",linkedService:"脉冲波调理",sendOnPriceQuery:true,validFrom:"2000-01-01",validUntil:"2999-12-31",
   imageUrl:"https://example.test/pulse.jpg",caption:"Offer price RM388",pricing:{currency:"MYR",offer:388}}];
 const configured={...config,promotions,services:[{name:"脉冲波调理"}],serviceAliases:[{officialService:"脉冲波调理",alias:"pulse wave"}]};
 const {verifiedPricesForService}=require("../src/utils/verifiedPriceReply");
 const finalAuthority=require("../src/utils/finalPricingMediaAuthority");
 const decision={type:"price",treatment:"脉冲波调理",source:"current_customer",prices:verifiedPricesForService("脉冲波调理",promotions)};
 assert.ok(decision.prices?.length);
 for(const sender of ["primary","secondary"]){
  for(const [priorTextOnly,approved,expected] of [[false,decision,true],[true,decision,false],[false,null,false]]){
   const reviews=[];
   const ctx={...require("../src/utils/neutroAiReplyAuthority"),...require("../src/utils/replyLanguageGuard"),...finalAuthority,
    isNeutroAttentionScope:require("../src/utils/neutroAttentionPolicy").isNeutroAttentionScope,process:{env:{}},isActiveSafetyConcern:()=>false,isExplicitStaffRequest:()=>false,
    clinicConfig:configured,customerText:"How much is pulse wave and location?",text:"How much is pulse wave and location?",mediaLanguage:"en",
    reply:"脉冲波护理优惠价是三百八十八令吉，我们的地址需要确认。",
    flagged:false,bookingReady:false,urgentSafety:false,keywordReason:null,marketingStopQuestion:null,fixedAdFirstReply:null,
    staffPriceConflict:false,rejectedModelPricing:false,unresolvedAssessmentPrice:false,repeatVisitPriceReply:null,pelvicPackageComparison:null,twoTreatmentQuote:null,comboOfferDecision:null,
    rm68CampaignContinuationTextOnly:false,reviewRequired:false,reviewContinuationTextOnly:priorTextOnly,
    pricingAuthorityRequired:true,approvedPricingDecision:approved,commercialHistory:[],
    contact:{id:1,whatsapp_sender_key:sender},savedInbound:{id:2},contactsRepo:{setAiReviewAttention:async(...args)=>reviews.push(args)},
    priceQuery:true,packageQuery:false,serviceQuery:true,serviceQuerySource:"model",replyOverrideAudit:{change(){}},console};
   await vm.runInNewContext("(async()=>{\n"+server.slice(start,end)+"\n})()",ctx);
   assert.ok(ctx.reply.includes(config.branches[0].address),ctx.reply);
   assert.equal(ctx.priceQuery,expected);
   assert.equal(ctx.reviewContinuationTextOnly,!expected);
   assert.equal(ctx.serviceQuery,false);
   assert.equal(reviews.length,approved?0:1);
   if(expected)assert.equal(finalAuthority.finalizePricingMediaAuthority({authorityRequired:true,approvedDecision:approved,reply:ctx.reply,
    promotions,services:configured.services,serviceAliases:configured.serviceAliases}).reason,null);
  }
 }
});


test("correct opening-hour clock and range notation survives the AI-owned routine reply boundary",()=>{
 const {confirmedBusinessHoursAnswer,verifyBusinessHoursDraft}=require("../src/utils/verifiedPricingBusinessFacts");
 const cases=[
  ["en","Opening hours?","Opening hours:\nMonday: Closed\nTuesday to Friday: 10 am – 8 pm\nSaturday to Sunday: 10:00 AM to 6:00 PM"],
  ["ms","Waktu operasi?","Waktu operasi:\nIsnin: Tutup\nSelasa hingga Jumaat: 10 am hingga 8 pm\nSabtu hingga Ahad: 10am – 6pm"],
  ["zh","营业时间？","营业时间：\n星期一：休息\n星期二到星期五：10am – 8pm\n星期六至星期日：10am – 6pm"],
 ];
 for(const [language,customerText,draft] of cases){
  const answer=confirmedBusinessHoursAnswer({customerText,hours:config.hours,language});
  assert.ok(answer);
  assert.equal(verifyBusinessHoursDraft(draft,answer,{allowNeutralCourtesy:true}),true,draft);
  assert.equal(selectVerifiedRoutineReply({config,answer,draft,language}),draft);
  assert.equal(selectVerifiedRoutineReply({config:{...config,aiReplyAuthorityMode:"legacy"},answer,draft,language}),answer.reply);
  for(const invalid of [
    draft.replace(/8\s*pm/iu,"9pm"),
    draft.replace(/10\s*am/iu,"10pm"),
    draft.replace(/10\s*am/iu,"13am"),
    draft.replace(/10\s*am/iu,"10:60am"),
    draft.split("\n").slice(0,-1).join("\n"),
    draft+"\nRM100",
    draft+"\nYour booking is confirmed.",
    "❌ "+draft,
  ]){
   assert.notEqual(invalid,draft);
   assert.equal(verifyBusinessHoursDraft(invalid,answer,{allowNeutralCourtesy:true}),false,invalid);
   assert.equal(selectVerifiedRoutineReply({config,answer,draft:invalid,language}),answer.reply);
  }
 }
});
test("midnight, noon and nonzero minutes are normalized without accepting incorrect times",()=>{
 const {confirmedBusinessHoursAnswer,verifyBusinessHoursDraft}=require("../src/utils/verifiedPricingBusinessFacts");
 const answer=confirmedBusinessHoursAnswer({customerText:"Opening hours?",language:"en",hours:{weekly:{...config.hours.weekly,monday:{open:"00:00",close:"12:30"}}}});
 const draft=answer.reply.replace("00:00-12:30","12am to 12:30pm");
 assert.equal(verifyBusinessHoursDraft(draft,answer,{allowNeutralCourtesy:true}),true);
 assert.equal(verifyBusinessHoursDraft(draft.replace("12:30pm","12:30am"),answer,{allowNeutralCourtesy:true}),false);
});


test("visit planning and pending cancellation retain independently equivalent wording, not completed operations",()=>{
 const {safeVisitTimingReply}=require("../src/utils/plainVisitSchedulingReply");
 const {cancellationReviewAcknowledgement}=require("../src/utils/appointmentCancellationSafety");
 for(const [kind,make] of [["verified_visit_timing",safeVisitTimingReply],["verified_cancellation_pending",cancellationReviewAcknowledgement]]){
  const answer={kind,reply:make("en")};
  const args={config,answer,language:"en"};
  const draft="Hello! "+answer.reply+" Thanks!";
  assert.equal(selectVerifiedRoutineReply({...args,draft}),draft);
  for(const bad of ["Your appointment is cancelled.","Your appointment is confirmed.",draft+" RM388",draft+" ✅",draft+" You can come on Monday.",draft+" No need to check with the clinic."]){
   assert.equal(selectVerifiedRoutineReply({...args,draft:bad}),answer.reply);
  }
  assert.equal(selectVerifiedRoutineReply({...args,config:{...config,aiReplyAuthorityMode:"legacy"},draft}),answer.reply);
 }
 const fs=require("node:fs");
 const source=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 assert.match(source,/change\("safeVisitTimingReply",aiReply,selectVerifiedRoutineReply\(/u);
 assert.match(source,/change\("cancellationReviewAcknowledgement",aiReply,selectVerifiedRoutineReply\(/u);
 assert.match(source,/checked\.repairedPreference\|\|checked\.recoveredPreference/u);
});
