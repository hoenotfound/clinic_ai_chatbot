"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const config = require("../src/config/clinicConfig");
const {
  adaptNeutroAppointmentInvitation, customerTiming,
} = require("../src/utils/appointmentInviteContinuity");
const {
  ensureFirstAssessmentInvitation,
} = require("../src/utils/initialOfferReplyGuard");
const {
  isSchedulingNudge, repeatsSchedulingNudge, followUpCopyViolation,
} = require("../src/services/followUpAiService");
const {
  buildSystemPrompt, buildFollowUpPrompt,
} = require("../src/utils/systemPrompt");

const neutro = { businessName: "Neutro Sense TCM Centre", businessType: "tcm_clinic" };
const replyZh = "我们可以安排中医师1对1评估与咨询，让你更了解自己的身体状况 ❤️\n你下星期哪一天比较方便来呢？我帮你向门店确认时间～";
const replyEn = "If you're still considering pelvic care, our TCM practitioner can assess your concerns through a 1-on-1 assessment to suggest suitable care 😊\nWhich day next week suits you? I'll check with the clinic.";
const replyMs = "Kami boleh aturkan penilaian 1-ke-1 supaya pengamal TCM faham keadaan badan anda 😊\nHari apa minggu depan yang sesuai? Saya semak dengan pusat.";

test("long English and Malay booking questions are still repeatable scheduling nudges", () => {
  const longEnglish = "We can arrange a 1-on-1 assessment to better understand your body and posture concerns before discussing suitable care with the TCM practitioner, so that you can understand what the assessment is for and choose the right next step for you 😊\nWhich day next week suits you? I'll check with the clinic.";
  assert.ok(longEnglish.length > 240);
  assert.equal(isSchedulingNudge(longEnglish), true);
  assert.equal(isSchedulingNudge(replyMs), true);
  assert.equal(isSchedulingNudge(replyZh), true);
  const older = [{ role: "user", content: "I'm interested in pelvic assessment" },
    { role: "assistant", content: "Which day next week would suit you to visit? I can check a slot." }];
  assert.equal(repeatsSchedulingNudge(longEnglish, older.slice(1).map(x => x.content)), true);
  assert.equal(followUpCopyViolation(longEnglish, older), "repeated_scheduling_nudge");
  assert.equal(followUpCopyViolation(longEnglish,
    [...older, { role: "user", content: "Next Wednesday is good, what time can I come?" }]), null);
  assert.equal(isSchedulingNudge("The treatment can take up to two hours, and the practitioner will review your concerns first."), false);
});

test("Neutro 20-hour Chinese invitation asks only for missing time when day already supplied", () => {
  const result = adaptNeutroAppointmentInvitation({
    message: replyZh, customerTexts: ["我想问骨盆调理", "下星期三有空"],
    language: "zh", businessConfig: neutro,
  });
  assert.match(result, /体况|身体状况/u);
  assert.match(result, /你提到的那一天，大概几点比较方便/u);
  assert.doesNotMatch(result, /下星期哪一天/u);
  assert.equal((result.match(/？/gu) || []).length, 1);
  assert.doesNotMatch(result, /已经预约|已确认预约/u);
});

test("customer day and time become a slot check, not another appointment question", () => {
  for (const [message, customerTexts, language, datePattern] of [
    [replyZh, ["下星期五下午3点可以来"], "zh", /确认是否有预约名额/u],
    [replyEn, ["Next Wednesday 3pm works for me"], "en", /check the day and time you mentioned/iu],
    [replyMs, ["Saya boleh datang hari Rabu pukul 3pm"], "ms", /semak hari dan masa/iu],
  ]) {
    const reply = adaptNeutroAppointmentInvitation({
      message, customerTexts, language, businessConfig: neutro,
    });
    assert.match(reply, datePattern);
    assert.doesNotMatch(reply, /Which day next week|Hari apa minggu depan|下星期哪一天/iu);
    assert.doesNotMatch(reply, /appointment is booked|已预约成功|confirmed your booking/iu);
  }
});

test("a week-only preference keeps one question about which day, and no made-up date", () => {
  const en = adaptNeutroAppointmentInvitation({
    message: replyEn, customerTexts: ["Next week works for me"],
    language: "en", businessConfig: neutro,
  });
  assert.match(en, /Which day in the week you mentioned/u);
  const ms = adaptNeutroAppointmentInvitation({
    message: replyMs, customerTexts: ["minggu depan boleh"],
    language: "ms", businessConfig: neutro,
  });
  assert.match(ms, /Dalam minggu yang anda sebut/u);
  assert.deepEqual(customerTiming(["星期三"]), {day:true,week:false,generalDay:false,time:false});
  assert.deepEqual(customerTiming(["周末"]), {day:false,week:false,generalDay:true,time:false});
});

test("newer customer preference takes priority and reminders never change unrelated content", () => {
  const changed = adaptNeutroAppointmentInvitation({
    message: replyZh, customerTexts: ["星期三", "我星期五有空"],
    language: "zh", businessConfig: neutro,
  });
  assert.match(changed, /你提到的那一天/u);
  const otherClinic = { businessName: "Beleco Clinic", businessType: "aesthetic_clinic" };
  assert.equal(adaptNeutroAppointmentInvitation({
    message: replyEn, customerTexts: ["Next Wednesday"],
    language: "en", businessConfig: otherClinic,
  }), replyEn);
  const price = "Pelvic Package A RM388 and Package B RM268. Which price do you want to know?";
  assert.equal(adaptNeutroAppointmentInvitation({
    message: price, customerTexts: ["Next Wednesday"],
    language: "en", businessConfig: neutro,
  }), price);
  assert.equal(adaptNeutroAppointmentInvitation({
    message: replyZh, customerTexts: ["请问这星期你们营业吗？"],
    language: "zh", businessConfig: neutro,
  }), replyZh);
});

test("existing Neutro 1-to-1 invitation gains benefit before booking question, without repeated question", () => {
  const previous = { businessName: config.businessName, businessType: config.businessType,
    clinicName: config.clinicName };
  try {
    Object.assign(config, neutro);
    const oldReply = "骨盆调理主要看你的体态。\n可以先安排1对1体态评估，你比较方便平日还是周末呢？";
    const revised = ensureFirstAssessmentInvitation({
      isFirstMessage: true, customerText: "我想了解骨盆调理",
      reply: oldReply, language: "zh", treatment: "骨盆调理",
      services: [{name:"骨盆调理"}],
    });
    assert.equal(revised.appended, true);
    assert.match(revised.reply, /中医师会先了解你的体态和身体困扰/u);
    assert.ok(revised.reply.indexOf("中医师会先了解") < revised.reply.indexOf("你比较方便"));
    assert.match(revised.reply, /RM100.*优惠券/u);
    assert.equal((revised.reply.match(/？/gu) || []).length, 1);
    assert.doesNotMatch(revised.reply, /AI 身体检测|已确认预约/u);

    const rich = ensureFirstAssessmentInvitation({
      isFirstMessage: true, customerText: "我想了解3D 小颜术",
      reply: "我们可安排中医师1对1脸部评估，先了解你的脸型困扰，再决定适合什么护理。你哪一天方便呢？",
      language: "zh", treatment: "3D 小颜术", services:[{name:"3D 小颜术"}],
    });
    assert.equal(rich.appended, false, "already useful answer should not be doubled");
    assert.doesNotMatch(rich.reply, /体态评估|免费骨盆/u);

    const price = ensureFirstAssessmentInvitation({
      isFirstMessage: true, customerText: "骨盆调理多少钱？",
      reply: "Package A RM388", language: "zh", treatment: "骨盆调理",
      services:[{name:"骨盆调理"}],
    });
    assert.equal(price.appended, false);
    assert.equal(price.reply, "Package A RM388");
  } finally {
    Object.assign(config, previous);
  }
});

test("real Neutro prompt includes value-first rules and preserves pricing and confirmed-slot boundaries", () => {
  const previous = { businessName: config.businessName, businessType: config.businessType,
    clinicName: config.clinicName, messagingStyle: config.messagingStyle };
  try {
    Object.assign(config, neutro);
    config.messagingStyle = [
      "APPOINTMENT VALUE-FIRST (NEUTRO)",
      "Explain 1对1体态评估 + 入门体验 before asking for a suitable day; do not promise free AI 身体检测.",
    ].join("\n");
    const systemPrompt = buildSystemPrompt({channel:"whatsapp"});
    const followupPrompt = buildFollowUpPrompt({followUpContext:{stepNumber:3}});
    assert.match(systemPrompt, /APPOINTMENT VALUE-FIRST/u);
    assert.match(systemPrompt, /Resolve the customer's CURRENT concrete question BEFORE proposing a booking/u);
    assert.match(systemPrompt, /AI 身体检测/u);
    assert.match(systemPrompt, /Do NOT claim an appointment is booked before staff or system confirmation/u);
    assert.match(followupPrompt, /APPOINTMENT VALUE-FIRST/u);
    assert.match(followupPrompt, /Do not repeat an earlier automated follow-up/u);
  } finally {
    Object.assign(config, previous);
  }
});

test("both sender paths perform date-continuity rewrite after AI/fallback selection, not on media or price", () => {
  const primary = fs.readFileSync(path.join(__dirname, "../src/services/followUpService.js"), "utf8");
  const secondary = fs.readFileSync(path.join(__dirname, "../src/services/whatsappSecondaryFollowUpService.js"), "utf8");
  assert.match(primary, /if \(stepIndex === 3\)[\s\S]*?adaptNeutroAppointmentInvitation\(/u);
  assert.match(secondary, /if\(slot===20&&!campaignReminder&&[\s\S]*?adaptNeutroAppointmentInvitation\(/u);
  assert.match(primary, /enforceAssessmentFirstFollowUpCopy/u);
  assert.match(secondary, /if\(!await preSendCheck\(\)\)/u);
  assert.match(primary, /recent_inbound_messages \|\| \[\]\)\]\.reverse\(\)/u);
  assert.match(secondary, /customer_texts\|\|\[\]\)\]\.reverse\(\)/u);
});

test("single-line natural explanation survives a separate booking question", () => {
  const message = "Our practitioner will first understand your concerns through a 1-on-1 assessment. Which day next week suits you? I'll check with the clinic.";
  const revised = adaptNeutroAppointmentInvitation({message, customerTexts:["Next Wednesday"], language:"en",businessConfig:neutro});
  assert.match(revised,/Our practitioner will first understand your concerns through a 1-on-1 assessment\./u);
  assert.match(revised,/What time on the day you mentioned/u);
  const inseparable = "We can arrange an assessment, which day suits you?";
  assert.equal(adaptNeutroAppointmentInvitation({message:inseparable,customerTexts:["Next Wednesday"],language:"en",businessConfig:neutro}),inseparable);
});


test("withdrawals stop older appointment continuity in all customer languages",()=>{
 for(const [message,language,customerTexts] of [
  [replyZh,"zh",["星期三","星期三不方便"]],
  [replyZh,"zh",["星期三","没空"]],
  [replyEn,"en",["Next Wednesday","Next Wednesday doesn't work"]],
  [replyMs,"ms",["Rabu","Rabu tak boleh"]],
 ]){
  assert.equal(customerTiming(customerTexts),null);
  assert.equal(adaptNeutroAppointmentInvitation({message,language,customerTexts,businessConfig:neutro}),message);
 }
 assert.deepEqual(customerTiming(["星期三不方便","星期六"]),{day:true,week:false,generalDay:false,time:false});
});

test("separate explicit clocks join the current date, not an earlier withdrawn date",()=>{
 for(const [message,language,customerTexts,expected] of [
  [replyZh,"zh",["星期六","下午3点"],/确认是否有预约名额/u],
  [replyEn,"en",["Saturday","10:30"],/check the day and time/iu],
  [replyMs,"ms",["Sabtu","pukul 3pm"],/semak hari dan masa/iu],
 ]){
  assert.deepEqual(customerTiming(customerTexts),{day:true,week:false,generalDay:false,time:true});
  assert.match(adaptNeutroAppointmentInvitation({message,language,customerTexts,businessConfig:neutro}),expected);
 }
 assert.equal(customerTiming(["星期六","星期六不方便","下午3点"]),null);
 assert.equal(customerTiming(["星期六","1030"]),null);
 assert.equal(customerTiming(["星期六","1260"]),null);
});

test("compact clock uses only an independently delivered scheduling question in existing history",()=>{
 const history=[
  {role:"user",content:"星期六",created_at:"2026-12-03T01:00:00Z"},
  {role:"assistant",content:"请问当天几点方便预约呢？",created_at:"2026-12-03T01:01:00Z",delivery_status:"sent"},
  {role:"user",content:"1030",created_at:"2026-12-03T01:02:00Z"},
 ];
 const args={message:replyZh,language:"zh",customerTexts:["1030"],businessConfig:neutro};
 assert.match(adaptNeutroAppointmentInvitation({...args,conversation:history}),/确认是否有预约名额/u);
 for(const changed of [
  {...history[1],delivery_status:"failed"},
  {...history[1],delivery_status:"unknown"},
  {...history[1],content:"你的预算价格是多少？"},
  {...history[1],is_automated_follow_up:true},
 ]){
  assert.equal(adaptNeutroAppointmentInvitation({...args,conversation:[history[0],changed,history[2]]}),replyZh);
 }
 const priorDay={...history[0],created_at:"2026-12-01T01:00:00Z"};
 assert.equal(adaptNeutroAppointmentInvitation({...args,conversation:[priorDay,history[1],history[2]]}),replyZh);
 const natural="我们可以安排1对1评估。\n请问几点比较方便？";
 assert.match(adaptNeutroAppointmentInvitation({...args,message:natural,preserveNaturalReply:true,conversation:history}),/确认是否有预约名额/u);
 const already="我们可以安排1对1评估。\n我先向门店核对您选的时间。";
 assert.equal(adaptNeutroAppointmentInvitation({...args,message:already,preserveNaturalReply:true,conversation:history}),already);
});

test("secondary sender applies shared timing only to non-campaign copy before final sender check",async()=>{
 const vm=require("node:vm");
 const source=fs.readFileSync(path.join(__dirname,"../src/services/whatsappSecondaryFollowUpService.js"),"utf8");
 const start=source.indexOf("      if(slot===20&&!campaignReminder&&");
 const end=source.indexOf("      // Keep service-window reminders",start);
 assert.ok(start>=0&&end>start);
 const run=async(customer_texts,campaignReminder=null,appointmentConversation=[],first_reply_text=null,aiMode="neutral_20h_fallback")=>{
  let failure=null;
  const message=await vm.runInNewContext(
   "(async function(){let outboundText=message;for(let i=0;i<1;i++){"+source.slice(start,end)+";return outboundText;}return null;})()",
   {message:replyZh,slot:20,campaignReminder,candidate:{customer_texts,first_reply_text},replyLanguage:"zh",clinicConfig:neutro,
    aiMode,appointmentConversation,adaptNeutroAppointmentInvitation,resolveAiReplyAuthorityMode:()=>"enabled",
    followUpCopyViolation,fail:async(code)=>{failure=code;}});
  return {message,failure};
 };
 assert.equal((await run(["下午3点","星期六"],null,[],null,"ai_personalized")).message,replyZh);
 const complete=await run(["下午3点","星期六"]);
 assert.match(complete.message,/确认是否有预约名额/u);
 assert.equal((await run(["星期三不方便","星期三"])).message,replyZh);
 assert.equal((await run(["下午3点","星期六"],{message:replyZh})).message,replyZh);
 const recent=[{role:"user",content:"下午3点"},{role:"assistant",content:complete.message,delivery_status:"sent"}];
 const duplicate=await run(["下午3点","星期六"],null,recent);
 assert.equal(duplicate.message,null);
 assert.equal(duplicate.failure,"repeated_unanswered_message");
 const fixedDuplicate=await run(["下午3点","星期六"],null,[],complete.message);
 assert.equal(fixedDuplicate.failure,"repeated_unanswered_message");
 assert.match((await run(["下午3点","星期六"],null,[...recent,{role:"user",content:"下午3点"}])).message,/确认是否有预约名额/u);
 assert.match(source.slice(end,end+350),/if\(!await preSendCheck\(\)\)/u);
});

test("natural appointment questions and opening-hours checks use timestamped customer evidence",()=>{
 const hours={weekly:{monday:null,tuesday:{open:"10:00",close:"20:00"},wednesday:{open:"10:00",close:"20:00"},
   thursday:{open:"10:00",close:"20:00"},friday:{open:"10:00",close:"20:00"},
   saturday:{open:"10:00",close:"18:00"},sunday:{open:"10:00",close:"18:00"}}};
 const businessConfig={...neutro,hours};
 const now=new Date("2026-12-03T01:00:00Z");
 const args={message:replyZh,businessConfig,now,receivedAt:now,preserveNaturalReply:true};
 for(const [language,message,customerTexts,expected] of [
   ["zh",replyZh,["星期六","请问下午3点可以吗？"],/确认是否有预约名额/u],
   ["en",replyEn,["Saturday","Can I visit at 3pm?"],/check the day and time/iu],
   ["ms",replyMs,["Sabtu","Boleh datang pukul 3pm?"],/semak hari dan masa/iu],
   ["zh",replyZh,["星期六","晚上9点"],/不在营业时段内/u],
   ["en",replyEn,["Monday","10am"],/closed on monday/iu],
   ["ms",replyMs,["Sabtu","9pm"],/di luar waktu operasi/iu],
 ]){
   const result=adaptNeutroAppointmentInvitation({...args,language,message,customerTexts});
   assert.match(result,expected);
   assert.doesNotMatch(result,/已确认预约|appointment is booked/u);
 }
 // Use the date when the customer actually said "tomorrow", not a new
 // tomorrow calculated 20 hours later when the reminder is processed.
 const past=adaptNeutroAppointmentInvitation({...args,customerTexts:["明天","下午3点"],
   customerTimes:["2026-12-01T01:00:00Z","2026-12-01T01:01:00Z"]});
 assert.match(past,/时间已经过了/u);
 const changed=adaptNeutroAppointmentInvitation({...args,customerTexts:["星期六","晚上9点","下午3点"]});
 assert.match(changed,/确认是否有预约名额/u);
 const latestInvalid=adaptNeutroAppointmentInvitation({...args,customerTexts:["星期六下午3点","晚上9点"]});
 assert.match(latestInvalid,/不在营业时段内/u);
 const natural="我们可以安排1对1评估。\n请问几点比较方便？";
 assert.equal(adaptNeutroAppointmentInvitation({...args,message:natural,customerTexts:["星期六"]}),natural);
});


test("substantive topic changes terminate old appointment continuity without losing new timing",()=>{
 const now=new Date("2026-12-03T01:00:00Z");
 for(const [message,language,customerTexts] of [
  [replyZh,"zh",["星期六","晚上9点","我想了解3D"]],
  [replyZh,"zh",["星期六","多少钱"]],
  [replyZh,"zh",["星期六","我想了解3D","下午4点"]],
  [replyEn,"en",["Saturday","9pm","How much is 3D?"]],
  [replyEn,"en",["Saturday","What is the price?","3pm"]],
  [replyMs,"ms",["Sabtu","Berapa harga?","3pm"]],
 ]){
  assert.equal(customerTiming(customerTexts,{now}),null);
  assert.equal(adaptNeutroAppointmentInvitation({message,language,customerTexts,businessConfig:neutro,now}),message);
 }
 for(const customerTexts of [
  ["我想了解3D","星期六","下午3点"],
  ["Saturday","Thank you","3pm"],
  ["星期六","下午3点","好的"],
 ]){
  assert.deepEqual(customerTiming(customerTexts,{now}),{day:true,week:false,generalDay:false,time:true});
 }
 const conversation=[
  {role:"user",content:"星期六",created_at:"2026-12-03T00:00:00Z"},
  {role:"assistant",content:"请问当天几点方便预约呢？",created_at:"2026-12-03T00:01:00Z",delivery_status:"sent"},
  {role:"user",content:"晚上9点",created_at:"2026-12-03T00:02:00Z"},
  {role:"user",content:"我想了解3D",created_at:"2026-12-03T00:03:00Z"},
 ];
 assert.equal(adaptNeutroAppointmentInvitation({message:replyZh,customerTexts:["我想了解3D"],conversation,businessConfig:neutro,now}),replyZh);
});
