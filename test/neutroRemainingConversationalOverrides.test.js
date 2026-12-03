"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {personalizeNeutralReply,eligibleNeutralDraft}=require("../src/utils/neutralConversationalReply");
const {isOptionalNeutroWelcome,selectConfiguredIntroduction}=require("../src/utils/localizedIntroGuard");
const {adaptNeutroAppointmentInvitation}=require("../src/utils/appointmentInviteContinuity");
const config={businessType:"tcm_clinic",businessName:"Neutro Sense TCM Centre",aiPricingIntentMode:"enabled",aiReplyAuthorityMode:"enabled"};
const base={structured:true,outcome:"normal",details:{}};
test("identity-only welcome is optional, factual intros and legacy clients remain protected",()=>{
 const intro="您好，欢迎来到 Neutro Sense TCM Centre 😊";
 const reply="请问您想了解什么护理呢？";
 assert.equal(isOptionalNeutroWelcome(intro,config.businessName),true);
 const args={configuredIntro:intro,reply,businessName:config.businessName};
 assert.equal(selectConfiguredIntroduction({...args,allowOmitSimpleWelcome:true}),reply);
 assert.equal(selectConfiguredIntroduction(args),intro+"\n\n"+reply);
 for(const extra of ["\nRM100 voucher","\n免费按摩","\n0123456789","\nOpen Tuesday to Sunday"]){
   assert.equal(isOptionalNeutroWelcome(intro+extra,config.businessName),false);
   assert.equal(selectConfiguredIntroduction({...args,configuredIntro:intro+extra,allowOmitSimpleWelcome:true}),intro+extra+"\n\n"+reply);
 }
 assert.equal(isOptionalNeutroWelcome("Welcome to Another Clinic","Another Clinic"),false);
});
test("neutral model wording is preferred without requiring exact scripted sentences",async()=>{
 for(const [kind,customerText,language,reply] of [
   ["language_preference","English please","en","Sure, I can reply in English. How can I help you?"],
   ["recovery_other","其他","zh","明白了 😊 请问您想了解什么护理呢？"],
   ["greeting","Hai","ms","Hai! Apa yang boleh saya bantu?"],
 ]){
   let calls=0;
   const result=await personalizeNeutralReply({config,kind,customerText,language,history:[{role:"user",content:customerText}],
     fallback:"fallback",parseReply:JSON.parse,getReply:async(messages,options)=>{
       calls++;assert.deepEqual(messages,[{role:"user",content:customerText}]);
       assert.equal(options.neutralReplyKind,kind);
       assert.equal(options.replyLanguage,language);
       return JSON.stringify({...base,text:reply});
     }});
   assert.equal(calls,1);assert.equal(result.source,"model",reply);assert.equal(result.reply,reply);
 }
});
test("neutral wording cannot grant actions or introduce unsupported pricing and safety claims",async()=>{
 const good={...base,text:"Sure, how can I help you?"};
 assert.equal(eligibleNeutralDraft(good,"en","English please"),true);
 for(const candidate of [
   {...good,priceQuery:true},{...good,serviceQuery:true},{...good,bookingReady:true},{...good,flagged:true},
   {...good,details:{treatment:"pelvic"}},{...good,details:{appointmentPreference:"Monday"}},
   {...good,text:"Your booking is confirmed."},{...good,text:"Our treatment is safe for you."},
   {...good,text:"Only RM388."},{...good,text:"We guarantee results."},
   {...good,text:"你好，请问有什么可以帮您？"},
   ...["Our treatment works for everyone.","We fix uneven posture permanently.","You can stop taking your tablets.","I have transferred your request to our team.","We are open every day.","I don't speak English.","Please leave us alone.","We are a certified clinic.","Sure. Your request has been escalated.","Sure, you should take herbs."].map(text=>({...good,text})),
 ])assert.equal(eligibleNeutralDraft(candidate,"en","English please"),false,JSON.stringify(candidate));
 let calls=0;
 const args={config,kind:"language_preference",customerText:"English",language:"en",fallback:"fallback",parseReply:JSON.parse,
   getReply:async()=>{calls++;throw Error("provider unavailable")}};
 assert.equal((await personalizeNeutralReply(args)).reply,"fallback");
 assert.equal(calls,1);
 assert.equal((await personalizeNeutralReply({...args,priorClinicalContext:["pending clinical concern"]})).reply,"fallback");
 assert.equal((await personalizeNeutralReply({...args,config:{...config,aiPricingIntentMode:"off"}})).reply,"fallback");
 assert.equal((await personalizeNeutralReply({...args,config:{...config,aiReplyAuthorityMode:"legacy"}})).reply,"fallback");
 assert.equal(calls,1);
 assert.equal(eligibleNeutralDraft(good,"en","English please","language_preference"),false);
 assert.equal(eligibleNeutralDraft({...good,text:"Sure, I can reply in English."},"en","English please","language_preference"),true);
 assert.equal(eligibleNeutralDraft({...good,text:"Hi."},"en","Other","recovery_other"),false);
 assert.equal(eligibleNeutralDraft({...good,text:"Hi, how can I help you?"},"en","Other","recovery_other"),true);
});
test("already correct AI appointment follow-up survives; incorrect known-day questions still repaired",()=>{
 const copy="Kami boleh aturkan penilaian.\nPukul berapa yang sesuai?";
 const args={message:copy,customerTexts:["Rabu boleh datang"],language:"ms",businessConfig:config};
 assert.equal(adaptNeutroAppointmentInvitation({...args,preserveNaturalReply:true}),copy);
 const old="Kami boleh aturkan penilaian.\nHari apa minggu depan yang sesuai?";
 assert.notEqual(adaptNeutroAppointmentInvitation({...args,message:old,preserveNaturalReply:true}),old);
 assert.notEqual(adaptNeutroAppointmentInvitation({...args,customerTexts:["Rabu 3pm boleh datang"],preserveNaturalReply:true}),copy);
});
test("server keeps neutral recovery action resets, follow-up guards and approved campaign copy",()=>{
 const src=fs.readFileSync(path.join(__dirname,"../src/server.js"),"utf8");
 assert.match(src,/kind:"recovery_other"/);
 assert.match(src,/kind:"language_preference"/);
 assert.match(src,/kind:"greeting"/);
 assert.match(src,/recoveryOther\?["]recoveryOtherFinal["][\s\S]*?reviewContinuationTextOnly=true;[\s\S]*?priceQuery=false;packageQuery=false;serviceQuery=false;serviceQuerySource=null;/);
 assert.match(src,/fixedAdFirstReply\?\.campaignKey/);
});

test("neutral generation has its own bounded provider budget and rollback is separate from pricing",()=>{
 const service=fs.readFileSync(path.join(__dirname,"../src/services/aiService.js"),"utf8");
 assert.match(service,/options\.neutralReplyKind[\s\S]*?Math\.min\(normalPolicy\.globalBudgetMs,8000\)/);
 const source=fs.readFileSync(path.join(__dirname,"../src/server.js"),"utf8");
 assert.match(source,/resolveAiReplyAuthorityMode\(clinicConfig\)!=="legacy" \? await personalizeNeutralReply/);
});
