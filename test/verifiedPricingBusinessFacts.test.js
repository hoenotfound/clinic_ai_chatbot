"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { appendRequestedBusinessFacts, correctUnsupportedBranchReply } =
  require("../src/utils/verifiedPricingBusinessFacts");
const { ensureVerifiedPriceReply } = require("../src/utils/verifiedPriceReply");

const configured = {
  branches: [{
    name: "Petaling Jaya (PJ)",
    address: "C-12-6, Dataran 3 Two Business Centre, Jalan 19, Section 19/1, 46300 Petaling Jaya, Selangor",
  }],
  hours: {
    general: "Tuesday–Friday 10am–8pm; Saturday–Sunday 10am–6pm",
    closed: "Monday closed",
  },
};
const verifiedDecision = {
  type: "price", treatment: "3D 小颜术", source: "recent_customer",
  prices: [{ name: "Main offer", price: "RM488" }],
};

function formattedPriceReply(question, language = "zh", draft = "我们在 PJ 哦。") {
  // The former bug: the model could include a location, but the verified
  // price replacement reduced the entire reply to only a canonical RM quote.
  return ensureVerifiedPriceReply({
    customerText: question,
    reply: draft,
    treatment: "3D 小颜术",
    pricingDecision: verifiedDecision,
    priceOnlyResponse: true,
    language,
    services: [{ name: "3D 小颜术" }],
    serviceAliases: [{ alias: "3D", officialService: "3D 小颜术" }],
    promotions: [{
      name: "3D First Trial", linkedService: "3D 小颜术",
      sendOnPriceQuery: true,
      imageUrl: "https://example.test/3d.jpg",
      caption: "3D First Trial 现在只需 RM488",
      pricing: {currency: "MYR", offer: 488, normal: 888},
    }],
    conversationHistory: [
      { role: "user", content: "Hi～想了解 Neutro Sense TCM 3D 小颜术" },
      { role: "assistant", content: "护理时间大约1小时30分钟。" },
      { role: "user", content: question },
    ],
    resultMedia: [],
  });
}

test("production #569 compound location + price preserves verified RM488 and full PJ address",()=>{
  const question = "请问地点在哪里？价钱多少？";
  const priced = formattedPriceReply(question);
  assert.match(priced.reply, /RM488/u);
  assert.doesNotMatch(priced.reply, /C-12-6/u, "price formatter formerly removed location");
  const result = appendRequestedBusinessFacts({
    customerText: question, reply: priced.reply, ...configured, language:"zh",
  });
  assert.match(result, /RM488/u);
  assert.match(result, /Petaling Jaya \(PJ\)/u);
  assert.match(result, /C-12-6, Dataran 3 Two Business Centre/u);
  assert.match(result, /46300 Petaling Jaya, Selangor/u);
  assert.doesNotMatch(result, /RM388|RM288/u);
});

test("English and Malay compound enquiries retain localized configured address",()=>{
  for(const [question,language,expected] of [
    ["Where is your clinic? How much is the 3D price?","en",/Address: C-12-6/u],
    ["Alamat kat mana? Berapa harga 3D?","ms",/Alamat: C-12-6/u],
  ]) {
    const priced = formattedPriceReply(question, language, "Here are the details 😊");
    const result = appendRequestedBusinessFacts({
      customerText: question,reply:priced.reply,language,...configured,
    });
    assert.match(result,/RM488/u);
    assert.match(result,expected);
    assert.equal(result.split("C-12-6").length - 1,1);
  }
});

test("current opening-hours question may accompany pricing but never invent hours",()=>{
  const question="3D价钱多少？营业时间是什么？";
  const result=appendRequestedBusinessFacts({
    customerText:question,reply:"3D 小颜术：RM488",
    ...configured,language:"zh",
  });
  assert.match(result,/RM488/u);
  assert.match(result,/Tuesday–Friday 10am–8pm/u);
  assert.match(result,/Monday closed/u);
  assert.doesNotMatch(result,/C-12-6/u,"hours-only does not append unsolicited location");
  const missing=appendRequestedBusinessFacts({
    customerText:question,reply:"RM488",branches:configured.branches,
    hours:{},language:"zh",
  });
  assert.equal(missing,"RM488");
});

test("does not append unsolicited, stale, duplicated, or unconfigured address",()=>{
  const priced="3D 小颜术：RM488";
  assert.equal(appendRequestedBusinessFacts({
    customerText:"价钱多少？",reply:priced,...configured,language:"zh",
  }),priced);
  assert.equal(appendRequestedBusinessFacts({
    customerText:"请问地点在哪里？价钱多少？",reply:priced,
    branches:[],hours:{},language:"zh",
  }),priced);
  const existing=priced+"\n地址："+configured.branches[0].address;
  assert.equal(appendRequestedBusinessFacts({
    customerText:"地点在哪里？价钱多少？",
    reply:existing,...configured,language:"zh",
  }),existing);
});

test("multibranch settings clarify rather than choosing the wrong branch",()=>{
  const branches=[
    ...configured.branches,
    { name:"Subang Jaya",address:"Configured Other Branch, Subang Jaya" },
  ];
  const unclear=appendRequestedBusinessFacts({
    customerText:"请问地点在哪里？价钱多少？",
    reply:"RM488",branches,language:"zh",
  });
  assert.match(unclear,/多个分行/u);
  assert.doesNotMatch(unclear,/C-12-6|Configured Other Branch/u);

  const selected=appendRequestedBusinessFacts({
    customerText:"3D 价钱多少？Petaling Jaya (PJ) 分行在哪里？",
    reply:"RM488",branches,language:"zh",
  });
  assert.match(selected,/C-12-6/u);
  assert.doesNotMatch(selected,/Configured Other Branch/u);
});

test("server only restores configured facts after an independently approved, quoted price",()=>{
  const server=fs.readFileSync(path.join(__dirname,"../src/server.js"),"utf8");
  assert.match(server,/const approvedPriceQuoted = Boolean\(approvedPricingDecision &&\s*\(priced\.restored \|\| \(naturalReplyAuthority && priced\.verifiedQuote === true\)\)/u);
  assert.match(server,/containsApprovedPriceAmount\(reply,approvedPricingDecision\)/u);
  assert.match(server,/reply = appendRequestedBusinessFacts\(/u);
  assert.match(server,/branches: clinicConfig\.branches, hours: clinicConfig\.hours/u);
  assert.ok(server.indexOf("reply = appendRequestedBusinessFacts(") >
    server.indexOf("const priced = ensureVerifiedPriceReply("));
});

test("location wording is not inferred from anatomical position",()=>{
  const cases=[
    "脸的位置不对称，3D小颜术多少钱？",
    "小腹的位置凸，骨盆调理价钱多少？",
    "Where is the pain located? What is the price?",
    "The location of my jawline is unclear. What is the price?",
    "Sakit kat mana? Berapa harga rawatan?",
  ];
  for(const customerText of cases){
    const priced="3D 小颜术 RM488";
    assert.equal(appendRequestedBusinessFacts({
      customerText,reply:priced,...configured,language:"zh",
    }),priced,customerText);
  }
});

test("location intent retains correct business address in three languages",()=>{
  for(const [customerText,language] of [
    ["请问地点在哪里？价钱多少？","zh"],
    ["你们在哪里？3D小颜术多少钱？","zh"],
    ["你們的位置在哪裡？价钱多少？","zh"],
    ["Where is your clinic located? How much for 3D?","en"],
    ["Where are you located? What is the price?","en"],
    ["Klinik kat mana? Berapa harga 3D?","ms"],
  ]) {
    const priced=appendRequestedBusinessFacts({
      customerText,reply:"3D 小颜术 RM488",...configured,language,
    });
    assert.match(priced,/C-12-6, Dataran 3 Two Business Centre/u,customerText);
  }
});


test("production contact #8943 package comparison must not inject unsolicited PJ address", () => {
  const question = "RM388和RM288的配套有什么分别？";
  const complete = "这两个骨盆调理配套的区别是：\n\n" +
    "Package A (RM388 | 尊享护理配套｜2小时30分钟):\n" +
    "• 骨盆调整与体态矫正疗程\n• 经络穴位按摩\n• 子宫草药护理\n• AI 身体检测\n\n" +
    "Package B (RM288 | 1小时30分钟女性护理配套):\n" +
    "• 骨盆调整与体态矫正疗程\n• 子宫护理\n• 艾灸桶护理｜排湿・驱寒\n\n" +
    "两个配套都有骨盆与体态调整，主要区别是护理时长和包含的项目。" +
    "优惠券使用条件请向门店确认；适合哪一种，可以先让中医师评估后再决定哦 😊";
  const result = correctUnsupportedBranchReply({
    customerText: question, reply: complete, ...configured, language: "zh",
  });
  assert.equal(result.changed, false,
    "哪一种 refers to package selection, not 哪一家分行");
  assert.equal(result.reply, complete);
  assert.match(result.reply, /RM388[\s\S]*RM288/u);
  assert.doesNotMatch(result.reply, /C-12-6|我们目前确认的门店在/u);
  assert.equal(appendRequestedBusinessFacts({
    customerText: question, reply: result.reply,
    ...configured, language: "zh",
  }), complete, "explicit business-location request is still required");
});

test("branch correction distinguishes package choices from actual location choices", () => {
  for (const reply of [
    "优惠券使用条件请向门店确认；适合哪一种，可以先让中医师评估后再决定哦 😊",
    "这些配套请向门店确认，哪一种更适合你？",
    "请向门店确认；你想了解哪一类护理？",
    "套餐 A 和 B 的不同可以向门店确认，再看哪一种合适。",
  ]) {
    const fixed = correctUnsupportedBranchReply({
      customerText: "RM388和RM288的配套有什么分别？",
      reply, ...configured, language: "zh",
    });
    assert.equal(fixed.changed, false, reply);
    assert.equal(fixed.reply, reply);
  }
  for (const reply of [
    "我们有多个分行，请问你想去哪一家分行？",
    "你想去哪一个门店？",
    "请选择哪个分店比较方便。",
    "请问你靠近哪家分行？",
  ]) {
    const fixed = correctUnsupportedBranchReply({
      customerText: "你们诊所在哪里？",
      reply, ...configured, language: "zh",
    });
    assert.equal(fixed.changed, true, reply);
    assert.match(fixed.reply, /C-12-6.*Dataran 3 Two/u, reply);
    assert.doesNotMatch(fixed.reply, /多个分行|哪一家分行|哪一个门店|哪个分店|哪家分行/u, reply);
  }
});

test("production mixed shorthand retains the configured address without duplicating it",()=>{
 const input={customerText:"How much n location",reply:"The First Trial promotional price is RM388 😊",...configured,language:"en"};
 const result=appendRequestedBusinessFacts(input);
 assert.match(result,/RM388/u);
 assert.match(result,/Address: C-12-6/u);
 assert.equal(appendRequestedBusinessFacts({...input,reply:result}),result);
 assert.equal(appendRequestedBusinessFacts({...input,customerText:"How much for pain at this location?"}),input.reply);
});

test("compound duration uses exact configured service duration and rejects package ambiguity",()=>{
 const {configuredDurationAnswer}=require("../src/utils/verifiedPriceReply");
 const service={name:"3D",duration:"约1小时30分钟"};
 assert.match(configuredDurationAnswer("How much and how long?",service,"en",[{name:"Main offer"}]),/1 hour 30 minutes/);
 assert.equal(configuredDurationAnswer("How much and how long?",service,"en",[{name:"Package A"}]),"");
 assert.equal(configuredDurationAnswer("How long until results?",service,"en",[]),"");
 assert.equal(configuredDurationAnswer("How much and how long?",{duration:"约2小时15分钟（仅首次体验）"},"en",[]),"");
});


test("AI-led mixed replies reuse verified full weekly schedule rather than append duplicate copy",()=>{
 const {confirmedBusinessHoursAnswer}=require("../src/utils/verifiedPricingBusinessFacts");
 const hours={...configured.hours,weekly:{monday:null,tuesday:{open:"10:00",close:"20:00"},wednesday:{open:"10:00",close:"20:00"},thursday:{open:"10:00",close:"20:00"},friday:{open:"10:00",close:"20:00"},saturday:{open:"10:00",close:"18:00"},sunday:{open:"10:00",close:"18:00"}}};
 for(const [language,customerText] of [["en","How much and opening hours?"],["zh","价钱多少？营业时间？"],["ms","Berapa harga dan waktu operasi?"]]){
  const facts=confirmedBusinessHoursAnswer({customerText:"Opening hours?",hours,language});
  const schedule=facts.reply.replaceAll("10:00","10am").replaceAll("20:00","8pm").replaceAll("18:00","6pm");
  const reply="3D RM488\n\n"+schedule;
  const args={...configured,hours,language,customerText,reply,preserveVerifiedSchedule:true};
  assert.equal(appendRequestedBusinessFacts(args),reply);
  assert.notEqual(appendRequestedBusinessFacts({...args,preserveVerifiedSchedule:false}),reply);
  const contradiction=language==="zh"?"星期一也营业。":language==="ms"?"Kami juga buka pada Isnin.":"We are also open on Monday.";
  for(const bad of [schedule.replace("8pm","9pm"),schedule.split("\n").slice(0,-1).join("\n"),schedule+"\n"+contradiction,schedule+"\n\n"+contradiction,schedule+"\n\n"+schedule]){
   const original="3D RM488\n\n"+bad;
   const corrected=appendRequestedBusinessFacts({...args,reply:original});
   assert.equal(corrected,"3D RM488\n\n"+facts.reply);
   assert.equal(appendRequestedBusinessFacts({...args,reply:corrected}),corrected);
  }
  const serviceInfo=language==="zh"?"护理需约90分钟。":language==="ms"?"Rawatan mengambil masa 90 minit.":"Treatment takes about 90 minutes.";
  const mixed="3D RM488\n"+serviceInfo+"\n"+schedule.replace("8pm","9pm")+"\n"+configured.branches[0].address;
  const corrected=appendRequestedBusinessFacts({...args,reply:mixed});
  assert.ok(corrected.includes("3D RM488"));
  assert.ok(corrected.includes(serviceInfo));
  assert.ok(corrected.includes(configured.branches[0].address));
  assert.doesNotMatch(corrected,/9pm/u);
  assert.equal(corrected.split(facts.reply).length-1,1);
  assert.equal(appendRequestedBusinessFacts({...args,reply:corrected}),corrected);
  const stale={...hours,general:"Tuesday–Friday 10am–9pm; Saturday–Sunday 10am–6pm",closed:"Monday closed"};
  const staleDisplay="3D RM488\n\n"+stale.general+"；"+stale.closed;
  assert.equal(appendRequestedBusinessFacts({...args,hours:stale,reply:staleDisplay}),"3D RM488\n\n"+facts.reply);
  assert.equal(appendRequestedBusinessFacts({...args,customerText:"3D多少钱？"}),reply);
 }
});

test("mixed enquiry keeps qualified first trial duration and checks exact service video across configured steps",()=>{
 const {verifiedPriceMediaProcessContext,configuredDurationAnswer}=require("../src/utils/verifiedPriceReply");
 const treatment="脉冲波调理",service={name:treatment,duration:"约2小时15分钟（仅当前首次体验整套预约，包含赠送的艾灸桶护理；非单独脉冲波疗程时长）"};
 const decision={treatment,prices:[{name:"Main offer",price:"RM388"}]};
 const input={decision,services:[service],customerText:"有视频吗，我想了解过程是怎样的，需要多久。 费用是多少"};
 assert.match(configuredDurationAnswer("How long?",service,"en",decision.prices),/2 hours 15 minutes.*first-trial|first-trial.*2 hours 15 minutes/u);
 assert.match(configuredDurationAnswer("Berapa lama?",service,"ms",decision.prices),/2 jam 15 minit/u);
 assert.match(verifiedPriceMediaProcessContext(input).answer,/无法确认是否有可提供/u);
 const config={serviceOverrides:[{serviceName:"Other",videoKey:"other.mp4"}],additionalSteps:[{serviceOverrides:[{serviceName:treatment,videoKey:"pulse.mp4"}]}]};
 const answer=verifiedPriceMediaProcessContext({...input,automatedFollowUp:config}).answer;
 assert.match(answer,/有相关护理视频/u);
 assert.doesNotMatch(answer,/已经发|马上发/u);
 assert.equal(verifiedPriceMediaProcessContext({...input,customerText:input.customerText+"，保证有效吗？"}),null);
 assert.match(verifiedPriceMediaProcessContext({...input,customerText:"Do you have a video and how long does it take and how much?",language:"en",automatedFollowUp:config}).answer,/2 hours 15 minutes/u);
 assert.match(verifiedPriceMediaProcessContext({...input,customerText:"Ada video dan berapa lama dan berapa harga?",language:"ms",automatedFollowUp:config}).answer,/2 jam 15 minit/u);
});

test("Dec 17 production mixed questions retain independent clinic address and opening hours",()=>{
 const facts=require("../src/utils/verifiedPricingBusinessFacts");
 const question="可以先了解收费吗？还有地点在哪里？";
 const parts=facts.splitPriceLocationQuestion(question);
 assert.ok(parts,question);
 assert.match(parts.priceText,/收费/u);
 assert.match(parts.locationText,/地点在哪里/u);
 const loc=facts.confirmedSingleBranchLocationAnswer({customerText:parts.locationText,branches:configured.branches,omitInvitation:true});
 assert.match(loc.reply,/C-12-6, Dataran 3 Two/u);
 assert.equal(facts.splitPriceLocationQuestion("收费多少？还有疼痛部位在哪里？"),null);
 assert.equal(facts.splitPriceLocationQuestion("收费多少？还有治疗在哪里进行？"),null);
 const hours={weekly:{monday:null,tuesday:{open:"10:00",close:"20:00"},wednesday:{open:"10:00",close:"20:00"},thursday:{open:"10:00",close:"20:00"},friday:{open:"10:00",close:"20:00"},saturday:{open:"10:00",close:"18:00"},sunday:{open:"10:00",close:"18:00"}}};
 const review=facts.independentReviewBusinessFacts({customerText:"你们开到几点， 这是first trial price, then after , package price 是怎样呢",branches:configured.branches,hours});
 assert.match(review.reply,/20:00/u);
 assert.match(review.reply,/18:00/u);
 assert.doesNotMatch(review.reply,/RM|配套/u);
 assert.equal(facts.independentReviewBusinessFacts({customerText:"治疗的疼痛部位在哪里？",branches:configured.branches,hours}).reply,"");
});
test("aftercare without an exact clinic instruction is acknowledged without invented restrictions",()=>{
 const {aftercareReviewPlan,isRoutineAftercareQuestion}=require("../src/utils/verifiedAftercare");
 const customerText="做完了， 需要注意什么吗";
 const plan=aftercareReviewPlan({customerText,faqs:[],language:"zh"});
 assert.match(plan.reply,/中医师确认/u);
 assert.doesNotMatch(plan.reply,/温水|冰水|生冷|油腻/u);
 assert.equal(aftercareReviewPlan({customerText,faqs:[{q:customerText,a:"经审核的注意事项"}]}),null);
 assert.equal(isRoutineAftercareQuestion("做完了，肚子很痛"),false);
 assert.equal(isRoutineAftercareQuestion("多少钱？做完了，需要注意什么吗"),false);
 assert.match(aftercareReviewPlan({customerText:"What should I avoid after treatment?",language:"en"}).reply,/practitioner/u);
 assert.match(aftercareReviewPlan({customerText:"Apa yang perlu dijaga selepas rawatan?",language:"ms"}).reply,/Pengamal/u);
});

test("independent review facts supplement a validated acknowledgement without replacing useful wording",()=>{
 const {independentReviewBusinessFacts,composeIndependentReviewReply}=require("../src/utils/verifiedPricingBusinessFacts");
 const hours={weekly:{monday:null,tuesday:{open:"10:00",close:"20:00"},wednesday:{open:"10:00",close:"20:00"},thursday:{open:"10:00",close:"20:00"},friday:{open:"10:00",close:"20:00"},saturday:{open:"10:00",close:"18:00"},sunday:{open:"10:00",close:"18:00"}}};
 const facts=independentReviewBusinessFacts({customerText:"你们开到几点，后续配套价格是多少？",hours,branches:configured.branches});
 const candidate="明白哦，后续配套的价格需要门店进一步确认。";
 const fallback="后续配套价格还需要确认。";
 const reply=composeIndependentReviewReply({candidate,facts,fallback});
 assert.ok(reply.startsWith(candidate));
 assert.match(reply,/20:00/u);
 assert.equal(composeIndependentReviewReply({candidate:reply,facts,fallback}),reply);
 const wrong=composeIndependentReviewReply({candidate:"后续价格需要确认。营业时间是晚上9点。",facts,fallback});
 assert.doesNotMatch(wrong,/晚上9点/u);
 assert.match(wrong,/20:00/u);
});
test("compound and natural aftercare requests require confirmation; symptoms retain existing safety routes",()=>{
 const {aftercareReviewPlan,hasAftercareEnquiry}=require("../src/utils/verifiedAftercare");
 for(const [customerText,language] of [["做完需要戒口吗？多少钱？","zh"],["做完可以运动和喝咖啡吗？","zh"],["Anything I shouldn't do after the treatment?","en"],["Boleh minum kopi selepas rawatan?","ms"]]){
  assert.equal(hasAftercareEnquiry(customerText),true,customerText);
  assert.ok(aftercareReviewPlan({customerText,language})?.reply,customerText);
 }
 for(const customerText of ["做完了，肚子很痛","疗程多少钱","我明天可以吗？"]){
  assert.equal(hasAftercareEnquiry(customerText),false,customerText);
 }
});

test("Dec 29 operational hours and multilingual mixed price requests stay administrative",()=>{
  const b=require("../src/utils/verifiedPricingBusinessFacts");
  const policy=require("../src/utils/aiReviewPolicy");
  const price=require("../src/utils/aiPricingIntentDecision");
  const evidence=require("../src/utils/customerEnquiryEvidence");
  const question="Operation hours, price ?";
  assert.equal(policy.hasClinicalMediaRisk(question),false);
  assert.equal(policy.categorizeAiReview(question,"clinical",{trustStructuredInformation:true}),"information");
  const split=b.splitPriceHoursQuestion(question);
  assert.equal(split.priceText,"price");
  assert.match(b.confirmedBusinessHoursAnswer({customerText:split.hoursText,hours:{weekly:{monday:null,tuesday:{open:"10:00",close:"20:00"},wednesday:{open:"10:00",close:"20:00"},thursday:{open:"10:00",close:"20:00"},friday:{open:"10:00",close:"20:00"},saturday:{open:"10:00",close:"18:00"},sunday:{open:"10:00",close:"18:00"}}},language:"en"}).reply,/Tuesday/u);
  for(const q of ["I had an operation yesterday, price?","Operation hours, I have a fibroid","I had surgery, operation hours and price?"]){
    assert.equal(policy.hasClinicalMediaRisk(q),true,q);
    assert.equal(policy.categorizeAiReview(q,"clinical",{trustStructuredInformation:true}),"clinical",q);
  }
  for(const q of ["请问你们在哪里的？ 收费？","地址i價錢","Where is your location ?\nHow much per section ?"]){
    assert.ok(b.splitPriceLocationQuestion(q),q);
    assert.equal(price.hasCurrentPriceAmountRequest(q),true,q);
  }
  for(const q of ["收费是怎样的？","pls share... 1 session around how much ya","可以先了解价格？"]){
    assert.equal(price.hasCurrentPriceAmountRequest(q),true,q);
  }
  assert.equal(evidence.hasExplicitPackageOptionsRequest("Is there any package ?"),true);
  assert.equal(b.splitPriceLocationQuestion("Where is your location? How much deposit?"),null);
  assert.equal(b.splitPriceLocationQuestion("Where is your location? How much? Can I book?"),null);
});

test("Dec 29 unknown numbered offer asks for clarification rather than inventing a price",()=>{
  const b=require("../src/utils/verifiedPricingBusinessFacts");
  const {routineTextRecoveryContract}=require("../src/utils/neutroAiReplyAuthority");
  const customerText="地址在哪裡？7+1什麼價格？";
  assert.equal(b.splitPriceLocationQuestion(customerText),null);
  const split=b.splitUnverifiedOfferLocationQuestion(customerText);
  assert.ok(split);
  const locationFacts=b.confirmedSingleBranchLocationAnswer({customerText:split.locationText,branches:configured.branches,language:"zh",omitInvitation:true});
  const args={customerText,history:[{role:"user",content:customerText}],locationFacts,language:"zh",allowPriceClarification:true};
  const contract=routineTextRecoveryContract(args);
  assert.equal(contract.kind,"price_clarification");
  assert.match(contract.fallback,/Dataran 3 Two/);
  assert.match(contract.fallback,/配套/);
  assert.doesNotMatch(contract.fallback,/RM\s*\d/);
  assert.equal(contract.validate(contract.fallback+" RM999"),false);
  assert.equal(routineTextRecoveryContract({...args,allowPriceClarification:false}),null);
  assert.equal(b.splitUnverifiedOfferLocationQuestion(customerText+" 我怀孕了"),null);
});

test("Dec 29 review: one parser retains every bounded admin plus price obligation",()=>{
  const business=require("../src/utils/verifiedPricingBusinessFacts");
  const policy=require("../src/utils/aiReviewPolicy");
  const pricing=require("../src/utils/aiPricingIntentDecision");
  const quote=require("../src/utils/verifiedPriceReply");
  for(const customerText of ["Operation hours, price ?","Operation hours and how much per session?",
    "Opening hours, price, location?","Working hours, price?","营业时间？价钱？地址？","Waktu operasi, berapa harga, alamat?"]){
    const parsed=business.splitPriceBusinessQuestion(customerText);
    assert.ok(parsed?.priceText&&parsed.hoursText,customerText);
    assert.equal(pricing.hasCurrentPriceAmountRequest(customerText),true,customerText);
    assert.equal(quote.hasAdditionalPriceFallbackQuestion(customerText),true,customerText);
    assert.equal(policy.categorizeAiReview(customerText,"clinical"),"information",customerText);
  }
  for(const customerText of ["Operation hours please?","Your operation hours?","Working hours?"]){
    assert.equal(policy.hasClinicalMediaRisk(customerText),false,customerText);
    assert.equal(policy.categorizeAiReview(customerText,"clinical"),"information",customerText);
  }
  for(const q of ["I had an operation yesterday, price?","Opening hours, price, can I book?",
    "Operation hours, price, I have a fibroid","Opening hours, how much deposit?","Opening hours, price, parking?"]){
    assert.equal(business.splitPriceBusinessQuestion(q),null,q);
  }
});

test("Dec 29 review: refusals and additional non-price questions never authorize sales clarification",()=>{
  const evidence=require("../src/utils/customerEnquiryEvidence");
  const pricing=require("../src/utils/aiPricingIntentDecision");
  const offer=require("../src/utils/currentOfferEnquiry");
  const {routineTextRecoveryContract}=require("../src/utils/neutroAiReplyAuthority");
  for(const customerText of ["Don't show me any promotions","No need to show me any offers","Any promo? I am not interested",
    "不要发优惠","Tidak mahu promosi"]){
    assert.equal(evidence.hasDeclinedCommercialEnquiry(customerText),true,customerText);
    assert.equal(evidence.hasExplicitPackageOptionsRequest(customerText),false,customerText);
    assert.equal(offer.isCurrentOfferEnquiry(customerText),false,customerText);
    assert.equal(evidence.hasCustomerPriceEnquiry(customerText),false,customerText);
    assert.equal(pricing.hasCustomerRequestedPriceReply({customerText,allowOfferEnquiries:true,pricingDecision:{type:"package_options",prices:[{price:"RM388"}]}}),false,customerText);
    assert.equal(routineTextRecoveryContract({customerText,history:[{role:"user",content:customerText}],allowPriceClarification:true}),null,customerText);
  }
  for(const customerText of ["Any promotions? Do you have parking?","Are there any packages? How long does it take?"]){
    assert.equal(routineTextRecoveryContract({customerText,history:[{role:"user",content:customerText}],allowPriceClarification:true}),null,customerText);
  }
  const customerText="Is there any package ?";
  assert.equal(evidence.hasExplicitPackageOptionsRequest(customerText),true);
  assert.equal(routineTextRecoveryContract({customerText,history:[{role:"user",content:customerText}],allowPriceClarification:true}).kind,"price_clarification");
});

test("Dec 29 review: original raw clinical model flag is reclassified BEFORE price recovery",async()=>{
  const vm=require("node:vm"),path=require("node:path");
  const src=fs.readFileSync(path.join(__dirname,"../src/server.js"),"utf8");
  const start=src.indexOf('    const businessPriceReviewFacts=require("./utils/verifiedPricingBusinessFacts");');
  const end=src.indexOf("    // This explicit clinic opt-in",start);
  assert.ok(start>0&&end>start);
  const nextStart=src.indexOf("    const deliveredResultInformationReview =",end);
  const nextEnd=src.indexOf("    let deliveredResultPriceCandidate=",nextStart);
  assert.ok(nextStart>0&&nextEnd>nextStart);
  const policy=require("../src/utils/aiReviewPolicy");
  const run=async(overrides={})=>{
    const ctx={require:require("node:module").createRequire(path.join(__dirname,"../src/server.js")),
      aiPricingEnabled:true,flagged:true,reviewRequired:true,reviewType:"clinical",
      modelPricingIntent:{structured:true,outcome:"review_required",reviewType:"clinical"},
      languageReviewRequired:false,clinicalAcknowledgement:null,acceptedStaffOffer:null,
      contact:{mode:"ai",needs_attention:false},keywordReason:null,urgentSafety:false,
      marketingStopQuestion:false,bookingReady:false,isActiveSafetyConcern:()=>false,
      isExplicitStaffRequest:()=>false,hasClinicalMediaRisk:policy.hasClinicalMediaRisk,
      categorizeAiReview:policy.categorizeAiReview,rm68ClinicalConcern:false,needsUnverifiedPulseDepthReview:()=>false,
      clinicConfig:{businessType:"tcm_clinic",businessName:"Neutro Sense",automatedFollowUp:{}},
      text:"Operation hours, price ?",canSendAutomatedReply:()=>true,
      readRoutineReviewEvidence:async()=>({pendingClinicalReview:false}),replyOverrideAudit:{note(){}},
      commercialHistory:[],fixedAdFirstReply:null,verifiedFirstReadableAd:false,
      twoTreatmentQuote:null,numberedPricingSelection:null,scopedPackagePrice:null,...overrides};
    return vm.runInNewContext("(async()=>{"+src.slice(start,end)+src.slice(nextStart,nextEnd)+";return {reviewType,modelType:modelPricingIntent.reviewType,deliveredResultEligible};})()",ctx);
  };
  for(const text of ["Operation hours, price ?","Operation hours and how much per session?","Opening hours, price, location?"]){
    const result=await run({text});
    assert.equal(result.reviewType,"information",text);
    assert.equal(result.modelType,"information",text);
    assert.equal(result.deliveredResultEligible,true,text);
  }
  for(const overrides of [{readRoutineReviewEvidence:async()=>({pendingClinicalReview:true})},
    {readRoutineReviewEvidence:async()=>null},{contact:{mode:"human",needs_attention:false}},
    {canSendAutomatedReply:()=>false},{text:"I had an operation yesterday, price?"},{text:"Operation hours, price, I have a fibroid"}]){
    const result=await run(overrides);
    assert.equal(result.reviewType,"clinical",JSON.stringify(overrides));
    assert.equal(result.deliveredResultEligible,false,JSON.stringify(overrides));
  }
});

test("Dec 29 review: late mixed enquiry recovers verified facts without inventing a rate",async()=>{
  const vm=require("node:vm"),b=require("../src/utils/verifiedPricingBusinessFacts"),policy=require("../src/utils/aiReviewPolicy");
  const src=fs.readFileSync(path.join(__dirname,"../src/server.js"),"utf8");
  const start=src.indexOf("    // A bounded mixed enquiry with no verified quote");
  const end=src.indexOf("    // Only a still-unresolved",start);
  assert.ok(start>0&&end>start);
  const hours={weekly:{monday:null,tuesday:{open:"10:00",close:"20:00"},wednesday:{open:"10:00",close:"20:00"},thursday:{open:"10:00",close:"20:00"},friday:{open:"10:00",close:"20:00"},saturday:{open:"10:00",close:"18:00"},sunday:{open:"10:00",close:"18:00"}}};
  const run=async(overrides={})=>{
    const ctx={
      require:require("node:module").createRequire(path.join(__dirname,"../src/server.js")),
      naturalReplyAuthority:true,aiPricingEnabled:true,flagged:true,reviewRequired:true,reviewType:"information",
      languageReviewRequired:false,clinicalAcknowledgement:null,approvedPricingDecision:null,staffPriceConflict:false,
      unresolvedAssessmentPrice:null,unresolvedKnownPrice:null,fixedAdFirstReply:null,twoTreatmentQuote:null,comboOfferDecision:null,
      repeatVisitPriceReply:null,pelvicPackageComparison:null,regularPriceReply:null,bookingReady:false,acceptedStaffOffer:null,
      keywordReason:null,urgentSafety:false,marketingStopQuestion:false,rm68ClinicalConcern:false,
      isActiveSafetyConcern:()=>false,hasClinicalMediaRisk:policy.hasClinicalMediaRisk,isExplicitStaffRequest:()=>false,
      needsUnverifiedPulseDepthReview:()=>false,contact:{mode:"ai",needs_attention:false},
      clinicConfig:{...configured,hours,businessType:"tcm_clinic",businessName:"Neutro Sense"},
      canSendAutomatedReply:()=>true,commercialHistory:[],mediaLanguage:"en",
      businessPriceReviewFacts:b,confirmedBusinessHoursAnswer:b.confirmedBusinessHoursAnswer,
      confirmedSingleBranchLocationAnswer:b.confirmedSingleBranchLocationAnswer,
      readRoutineReviewEvidence:async()=>({pendingClinicalReview:false}),
      replyOverrideAudit:{change(_reason,_old,value){return value},note(){}},reply:null,
      priceQuery:true,packageQuery:false,serviceQuery:false,serviceQuerySource:null,details:null,
      modelPricingIntent:{structured:true,outcome:"review_required",reviewType:"information"},modelPricingStage:null,
      text:"Operation hours and how much per session?",...overrides};
    return vm.runInNewContext("(async()=>{"+src.slice(start,end)+";return {flagged,reviewRequired,reviewType,reply,priceQuery};})()",ctx);
  };
  for(const text of ["Operation hours and how much per session?","Operation hours please?","Opening hours, price, location?"]){
    const result=await run({text});
    assert.equal(result.flagged,false,text);
    assert.equal(result.reviewRequired,false,text);
    assert.match(result.reply,/Tuesday/u,text);
    assert.doesNotMatch(result.reply,/RM\s*\d/u,text);
    if(text.includes("location"))assert.match(result.reply,/Dataran 3 Two/u,text);
    if(text.includes("per session"))assert.match(result.reply,/first trial|subsequent|later session/i,text);
  }
  for(const overrides of [{readRoutineReviewEvidence:async()=>({pendingClinicalReview:true})},
    {readRoutineReviewEvidence:async()=>null},{contact:{mode:"human",needs_attention:false}},
    {approvedPricingDecision:{type:"price"}},{commercialHistory:[{role:"user",content:"I had an operation yesterday"}]},
    {text:"Operation hours, price, I have a fibroid"}]){
    const result=await run(overrides);
    assert.equal(result.flagged,true);
    assert.equal(result.reply,null);
  }
});

test("approved named treatment uses the same business facts without new intent authority",()=>{
 const business=require("../src/utils/verifiedPricingBusinessFacts");
 const appointment=require("../src/utils/appointmentHoursGuard");
 const {services,serviceAliases}=require("./fixtures/neutroPricingIncidents20261212");
 const scope={approvedTreatment:"骨盆调理",services,serviceAliases};
 for(const q of ["骨盆调理多少钱？营业时间是几点？","骨盆调理的价格是多少？营业时间是几点？",
   "How much is Pelvic Care? What are your opening hours?","Price of Pelvic Care? Opening hours?",
   "Berapa harga Pelvic Care? Waktu operasi?","骨盆调理多少钱？营业时间是几点？地址？",
   "请问，骨盆调理多少钱呀？营业时间是几点到几点？谢谢","Hi, Pelvic Care how much ya? Opening hours? Thanks",
   "How much is Pelvic Care? Opening hours? Friday"]){
   assert.equal(business.splitPriceBusinessQuestion(q),null,q);
   assert.ok(business.splitPriceBusinessQuestion(q,scope)?.hoursText,q);
   assert.equal(appointment.schedulingEvidence(q,"2026-12-30"),false,q);
 }
 for(const q of ["3D多少钱？营业时间是几点？","骨盆调理第二次多少钱？营业时间是几点？",
   "骨盆调理多少钱可以治好吗？营业时间是几点？","骨盆调理多少钱安全吗？营业时间是几点？",
   "骨盆调理多少钱？营业时间是几点？我想预约","骨盆调理多少钱？营业时间是几点？怎么样做？",
   "How much is Pelvic Care? opening hours? I had surgery yesterday",
   "How much is Pelvic Care deposit? Opening hours?"]){
   assert.equal(business.splitPriceBusinessQuestion(q,scope),null,q);
 }
 for(const q of ["营业时间是几点？明天几点可以预约？","骨盆调理多少钱？营业时间是几点？我想预约",
   "What are your opening hours? Can I book tomorrow?","Waktu operasi? Nak buat temujanji esok?"]){
   assert.equal(appointment.schedulingEvidence(q,"2026-12-30"),true,q);
 }
 assert.equal(appointment.schedulingEvidence("营业时间是几点？","2026-12-30"),false);
 assert.equal(appointment.schedulingEvidence("几点可以预约？","2026-12-30"),true);
});

test("day-qualified hours never manufacture appointment evidence",()=>{
 const b=require("../src/utils/verifiedPricingBusinessFacts"),a=require("../src/utils/appointmentHoursGuard");
 const hours={weekly:{monday:null,tuesday:{open:"10:00",close:"20:00"},wednesday:{open:"10:00",close:"20:00"},thursday:{open:"10:00",close:"20:00"},friday:{open:"10:00",close:"20:00"},saturday:{open:"10:00",close:"18:00"},sunday:{open:"10:00",close:"18:00"}}};
 const context=customerText=>a.buildAppointmentTurnContext({customerText,hours,receivedAt:"2026-12-30T02:30:00Z"});
 for(const q of ["Opening hours? Friday","Opening hours? Monday","Business hours? tomorrow","Waktu operasi? Jumaat","营业时间是几点？星期五","Open on Sunday?","星期天营业吗？","Opening hours? Friday at 3pm"]){
   assert.equal(a.appointmentTurnFacts(context(q)),null,q);
   if(q!=="Opening hours? Friday at 3pm")assert.ok(b.confirmedBusinessHoursAnswer({customerText:q,hours}),q);
 }
 for(const q of ["Opening hours? Can I book Friday?","营业时间是几点？明天几点可以预约？","Waktu operasi? Nak buat temujanji esok?","Friday"]){
   assert.equal(a.schedulingEvidence(q,"2026-12-30"),true,q);
   assert.ok(a.appointmentTurnFacts(context(q)),q);
 }
});

test("natural weekly schedule wording verifies the actual configured day/time map",()=>{
 const b=require("../src/utils/verifiedPricingBusinessFacts");
 const hours={weekly:{monday:null,tuesday:{open:"10:00",close:"20:00"},wednesday:{open:"10:00",close:"20:00"},thursday:{open:"10:00",close:"20:00"},friday:{open:"10:00",close:"20:00"},saturday:{open:"10:00",close:"18:00"},sunday:{open:"10:00",close:"18:00"}}};
 const drafts=[
  ["en","We’re open Tuesday to Friday from 10am to 8pm, and Saturday and Sunday from 10am to 6pm. We're closed on Mondays.","8pm","9pm"],
  ["zh","我们星期二到星期五早上10点到晚上8点，星期六和日早上10点到下午6点，星期一休息哦😊","晚上8点","晚上9点"],
  ["ms","Kami buka Selasa hingga Jumaat dari 10am hingga 8pm, Sabtu dan Ahad dari 10am hingga 6pm. Isnin tutup.","8pm","9pm"]
 ];
 for(const [language,draft,clock,wrong] of drafts){
  const facts=b.confirmedBusinessHoursAnswer({customerText:"Opening hours?",hours,language});
  const valid=value=>b.verifyBusinessHoursDraft(value,facts,{allowNeutralCourtesy:true});
  assert.equal(valid(draft),true,language);
  assert.equal(valid(draft.replace(clock,wrong)),false);
  for(const extra of [" RM100"," except public holidays"," Sunday: Closed"," guaranteed availability"," 星期一也营业"," Isnin buka"]){
    assert.equal(valid(draft+extra),false,extra);
  }
  assert.equal(valid(draft+draft),false);
 }
 const facts=b.confirmedBusinessHoursAnswer({customerText:"Opening hours?",hours,language:"en"});
 const valid=value=>b.verifyBusinessHoursDraft(value,facts,{allowNeutralCourtesy:true});
 assert.equal(valid("Closed on Monday. Open Saturday to Sunday 10am to 6pm. Open Tuesday to Friday 10am to 8pm."),true);
 for(const bad of ["Open Tuesday to Friday 10am to 8pm. Open Saturday 10am to 6pm. Closed Monday.",
   "Open Tuesday to Friday 10am to 8pm. Open Saturday to Sunday 10am to 6pm. Monday: Closed. Friday: Closed.",
   "Open Tuesday to Friday 10am to 8pm. Open Saturday to Sunday 10am to 6pm. Monday: Closed except holidays.",
   "Open Tuesday to Friday 10am to 8pm. Open Saturday to Sunday 10am to 6pm. Monday: Closed. Book now."]){
  assert.equal(valid(bad),false,bad);
 }
});
