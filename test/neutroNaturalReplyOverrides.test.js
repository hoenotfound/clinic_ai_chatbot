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
  for(const [extra,expected] of [[{},true],[{approvedPricingDecision:{type:"price"}},false],[{repeatVisitPriceReply:{mode:"before_promo"}},false],[{isContextualResultOutcomeQuestion:()=>true},false],[{bookingReady:true},false]]){
   const ctx={...require("../src/utils/neutroAiReplyAuthority"),improveRepeatedPriceClarification,console:{warn(){}},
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
});
