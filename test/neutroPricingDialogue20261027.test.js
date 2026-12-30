"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { resolveShadowPriceException, recentVerifiedPricingSession } =
  require("../src/utils/shadowPriceException");
const { resolveApprovedPricingAssessment } = require("../src/utils/approvedPricingDecision");
const { ensureVerifiedPriceReply } = require("../src/utils/verifiedPriceReply");
const { resolveRecentPriceSelection, resolveEstablishedTreatmentPrice,
  resolveTwoTreatmentPriceReply, canRecoverTwoPriceInformationReview } =
  require("../src/utils/priceConversationRecovery");
const { serviceCandidates, findServicesInText } = require("../src/utils/conversationPromptContext");

const now = Date.now();
const turn = (role, content, secondsBefore = 0, staff = false) => ({
  role, content, pricingCreatedAtMs:now - secondsBefore * 1000,
  pricingStaffAuthored:staff,
});
const services = [
  {name:"骨盆调理"}, {name:"3D 小颜术"}, {name:"9D 逆龄抗衰"},
  {name:"3D + 9D 组合"}, {name:"1对1体态评估"},
];
const serviceAliases = [
  {alias:"骨盆",officialService:"骨盆调理"},
  {alias:"盆骨调整",officialService:"骨盆调理"},
  {alias:"3D小颜术",officialService:"3D 小颜术"},
  {alias:"3D",officialService:"3D 小颜术"},
  {alias:"9D",officialService:"9D 逆龄抗衰"},
  // These real Neutro Sense aliases are essential: generic normalization
  // makes the bare "3D、9D" list overlap the COMBINATION service.
  {alias:"3D+9D",officialService:"3D + 9D 组合"},
  {alias:"9D+3D",officialService:"3D + 9D 组合"},
  {alias:"3D + 9D",officialService:"3D + 9D 组合"},
  {alias:"9D + 3D",officialService:"3D + 9D 组合"},
  {alias:"3D9D组合",officialService:"3D + 9D 组合"},
  {alias:"9D3D组合",officialService:"3D + 9D 组合"},
  {alias:"3D 9D 组合",officialService:"3D + 9D 组合"},
  {alias:"9D 3D 组合",officialService:"3D + 9D 组合"},
];
const promotions = [
  {name:"3D 小颜术 First Trial",linkedService:"3D 小颜术",
    sendOnPriceQuery:true,validFrom:"2000-01-01",validUntil:"2999-12-31",
    imageUrl:"https://example.test/3d.jpg",
    pricing:{currency:"MYR",offer:488,normal:888},
    caption:"3D 小颜术 First Trial，原价 RM888，优惠 RM488"},
  {name:"9D 逆龄抗衰 First Trial",linkedService:"9D 逆龄抗衰",
    sendOnPriceQuery:true,validFrom:"2000-01-01",validUntil:"2999-12-31",
    imageUrl:"https://example.test/9d.jpg",
    pricing:{currency:"MYR",offer:488,normal:1288},
    caption:"9D 逆龄抗衰 First Trial，原价 RM1288，优惠 RM488"},
  {name:"骨盆调理套餐",linkedService:"骨盆调理",
    sendOnPriceQuery:true,validFrom:"2000-01-01",validUntil:"2999-12-31",
    packages:[
      {name:"Package A",title:"尊享护理配套",imageUrl:"https://example.test/pelvic-a.jpg",
        caption:"原价 RM488，优惠后仅需 RM388"},
      {name:"Package B",title:"女性护理配套",imageUrl:"https://example.test/pelvic-b.jpg",
        caption:"原价 RM388，现在只需 RM288"},
    ]},
  {name:"9D + 3D 组合限时优惠",linkedService:"3D + 9D 组合",
    sendOnPriceQuery:true,validFrom:"2000-01-01",validUntil:"2999-12-31",
    imageUrl:"https://example.test/combo.jpg",caption:"组合配套可到店了解"},
];

const shadow = (history, text) => resolveShadowPriceException({
  customerText:text,conversationHistory:history,services,serviceAliases,
  promotions,now,complimentaryAssessmentExperienceEnabled:true,
});
const dual = (history,text) => resolveTwoTreatmentPriceReply({
  customerText:text,
  session:recentVerifiedPricingSession(history,text,now),
  services,serviceAliases,promotions,language:"zh",now,
});

test("contact 811: a customer selecting 3D after 'what options?' keeps the earlier fee request", () => {
  const history = [
    turn("user","Hi～想了解 Neutro Sense TCM 3D 小颜术，可以跟进我",400),
    turn("assistant","你对 3D 小颜术有兴趣对吗？",390),
    turn("user","请问收费如何呢？",250),
    turn("assistant","请问你想了解哪一项疗程的价格呢？",245),
    turn("user","有什么选项呢？",200),
    turn("assistant","单做 3D 小颜术，或者搭配 9D 逆龄抗衰组合。你想了解哪一个？",190),
    turn("user","3D",180),
  ];
  const result=shadow(history,"3D");
  assert.equal(result?.treatment,"3D 小颜术");
  assert.equal(result?.source,"customer_price_selection");
  assert.deepEqual(result?.prices.map(p=>p.price),["RM488"]);
  const approval=resolveApprovedPricingAssessment({
    mode:"shadow",shadowException:result,customerText:"3D",
    conversationHistory:history,services,serviceAliases,
    flagged:false,bookingReady:false,now,
  });
  assert.equal(approval.reason,"approved");
  const quoted=ensureVerifiedPriceReply({
    customerText:"3D",reply:"我们可以先评估哦",
    treatment:result.treatment,clarifiedPriceService:result.treatment,
    verifiedShadowPriceService:result.treatment,pricingDecision:result,
    priceOnlyResponse:true,conversationHistory:history,
    services,serviceAliases,promotions,language:"zh",
  });
  assert.match(quoted.reply,/RM488/u);
});

test("contact 686: '调整大小脸' after treatment-fee clarification is 3D, not a model guess", () => {
  const history = [
    turn("user","Hi～想了解 3D 小颜术",1200),
    turn("assistant","我们的 3D 小颜术会改善脸型轮廓视觉",1190),
    turn("user","大小脸视觉",300),
    turn("assistant","3D 小颜术主要是徒手放松面部肌肉",295),
    turn("user","想询问价格 谢谢",240),
    turn("assistant","请问你想了解哪一项疗程的价格呢？",230),
    turn("user","调整大小脸",200),
  ];
  const decision=shadow(history,"调整大小脸");
  assert.equal(decision?.treatment,"3D 小颜术");
  assert.equal(decision?.source,"customer_price_selection");
  assert.deepEqual(decision?.prices.map(p=>p.price),["RM488"]);
});

test("contacts 686, 811, 815: a short price follow-up keeps a recent customer-established service", () => {
  const examples = [
    [
      turn("user","大小脸视觉",340),
      turn("assistant","我们的 3D 小颜术是徒手护理",330),
      turn("user","感觉这一年吧",220),
      turn("assistant","可以先看看脸部状态",210),
      turn("user","有first trial 的价钱吗？",200),
    ],
    [
      turn("user","想了解 3D 小颜术",540),
      turn("assistant","3D 小颜术主要是脸部轮廓",535),
      turn("user","Weekend",420),
      turn("assistant","这个周末可以咨询中医师",410),
      turn("user","一次疗程多少钱",400),
    ],
    [
      turn("user","3D 小颜术",300),
      turn("assistant","我们有 3D 小颜术的护理",290),
      turn("user","第一评估是免费？",100),
      turn("assistant","体态评估免费，3D 小颜术 First Trial 单独收费",90),
      turn("user","多少钱",70),
    ],
  ];
  for (const history of examples) {
    const text=history.at(-1).content;
    const result=shadow(history,text);
    assert.equal(result?.treatment,"3D 小颜术",text);
    assert.deepEqual(result?.prices.map(x=>x.price),["RM488"]);
  }
});

test("contact 788: explicit pelvic fee enquiry still selects pelvic packages", () => {
  const history = [
    turn("user","我对骨盆调理有兴趣",220),
    turn("assistant","骨盆调理是一种体态护理",215),
    turn("assistant","骨盆 Before & After",210),
    turn("user","想知道价格",200),
  ];
  const selected=shadow(history,"想知道价格");
  assert.equal(selected?.treatment,"骨盆调理");
  assert.deepEqual(selected?.prices.map(x=>x.price),["RM388","RM288"]);
});

test("contact 774: '这两个价钱多少' means separate 3D and 9D offers, not their combo", () => {
  const history=[
    turn("user","想了解 3D 小颜术",420),
    turn("assistant","3D 小颜术",410),
    turn("user","价钱有分别？",300),
    turn("assistant","请问你想了解哪一项疗程的价格呢？",290),
    turn("user","不知道",260),
    turn("assistant","我们有 3D 小颜术 和 9D 逆龄抗衰 两款护理",250),
    turn("user","这两个价钱多少",200),
  ];
  const answer=dual(history,"这两个价钱多少");
  assert.deepEqual(answer?.prices.map(x=>x.treatment),
    ["3D 小颜术","9D 逆龄抗衰"]);
  assert.deepEqual(answer?.prices.map(x=>x.amount),["RM488","RM488"]);
  assert.match(answer.reply,/不是组合配套/u);
  const next=[
    ...history,turn("assistant","请问你想了解哪一项疗程的价格呢？",190),
    turn("user","两个",180),
  ];
  assert.deepEqual(dual(next,"两个")?.prices.map(x=>x.treatment),
    ["3D 小颜术","9D 逆龄抗衰"]);
});

test("contact 841: bot named both services then customer requests both prices", () => {
  const history=[
    turn("user","多少钱？",240),
    turn("assistant","你想了解 3D 小颜术 还是 9D 逆龄抗衰的价钱？",230),
    turn("user","两頁价錢都给呗",180),
  ];
  const quote=dual(history,"两頁价錢都给呗");
  assert.equal(quote?.prices.length,2);
  assert.match(quote?.reply || "",/3D 小颜术.*RM488/su);
  assert.match(quote?.reply || "",/9D 逆龄抗衰.*RM488/su);
});

test("two-price recovery rejects marketing consent, staff, stale sessions, free fees and combo pricing", () => {
  const base=[
    turn("user","想了解 3D 小颜术",400),
    turn("assistant","我们有 3D 小颜术 和 9D 逆龄抗衰 两款护理",390),
    turn("user","这两个价钱多少",380),
  ];
  assert.equal(dual(base.slice(0,2).concat(turn("user","可以跟进我有优惠就发",380)),
    "可以跟进我有优惠就发"),null);
  assert.equal(dual(base.slice(0,2).concat(turn("user","3D+9D组合多少钱",380)),
    "3D+9D组合多少钱"),null);
  assert.equal(dual(base.slice(0,2).concat(turn("user","全部疗程价目表",380)),
    "全部疗程价目表"),null);
  assert.equal(dual(base.slice(0,2).concat(turn("user","评估这两个多少钱",380)),
    "评估这两个多少钱"),null);
  assert.equal(dual([base[0], turn("assistant","3D 和 9D 两项",390,true),base[2]],
    "这两个价钱多少"),null);
  assert.equal(dual([
    turn("user","想了解 3D 小颜术",15000),
    turn("assistant","我们有 3D 小颜术 和 9D 逆龄抗衰",14990),
    turn("user","这两个价钱多少",380),
  ],"这两个价钱多少"),null);
  assert.equal(dual(base.slice(0,2).concat(turn("user","我有糖尿病，这两个多少钱",380)),
    "我有糖尿病，这两个多少钱"),null);
  assert.equal(resolveTwoTreatmentPriceReply({
    customerText:"这两个价钱多少",
    session:recentVerifiedPricingSession(base,"这两个价钱多少",now),
    services,serviceAliases,promotions:promotions.filter(p=>p.linkedService!=="9D 逆龄抗衰"),
    now,
  }),null);
});

test("pricing dialogue is never carried past verified human staff intervention", () => {
  const history=[
    turn("user","想了解 3D 小颜术",500),
    turn("assistant","可以介绍 3D 小颜术",490),
    turn("assistant","[Verified STAFF message] 我们帮你报价",400,true),
    turn("user","多少钱",200),
  ];
  assert.equal(shadow(history,"多少钱"),null);
});


test("numbers describing sessions, durations or price amounts are never two treatments", () => {
  const first = [
    turn("user","想了解 3D 小颜术",210),
    turn("assistant","我们有 3D 小颜术 和 9D 逆龄抗衰 两款护理",200),
  ];
  for (const current of [
    "做2小时多少钱？", "两次疗程多少钱？",
    "2小时第一次护理多少钱", "两周做一次多少钱",
    "2次是RM488吗？", "2小时的话有什么价格",
    "两个小时是多少钱", "2个人的护理多少钱", "两个星期要多少钱",
  ]) {
    assert.equal(dual([...first,turn("user",current,100)],current),null,current);
  }
});

test("an intervening pelvic selection supersedes a previously shown facial two-service menu", () => {
  const history = [
    turn("user","我想了解 3D",220),
    turn("assistant","我们有 3D 小颜术 和 9D 逆龄抗衰",215),
    turn("user","我想了解骨盆调理",200),
    turn("assistant","骨盆调理主要针对体态",195),
    turn("user","这两个价钱多少",190),
  ];
  assert.equal(dual(history,"这两个价钱多少"),null);
  // Even if the later bot only said "好的", the customer's own switch
  // must invalidate the old pair.
  assert.equal(dual([
    history[0],history[1],history[2],
    turn("assistant","好的～",195), history[4],
  ],"这两个价钱多少"),null);
});

test("an assistant offering individual 3D/9D and an optional combo still supports separate prices", () => {
  for (const menu of [
    "单做 3D 小颜术、9D 逆龄抗衰，也有 3D+9D组合。",
    "可以选择 3D 小颜术，或者 9D 逆龄抗衰，另外也有组合配套",
    "3D 小颜术、9D 逆龄抗衰都是独立护理；也有3D+9D组合",
  ]) {
    const history = [
      turn("user","哪两项的价钱？",240),
      turn("assistant",menu,230),
      turn("user","这两个价钱多少",220),
    ];
    const quote = dual(history,"这两个价钱多少");
    assert.deepEqual(quote?.prices.map(x => x.treatment),
      ["3D 小颜术","9D 逆龄抗衰"],menu);
    assert.ok(quote?.prices.every(x => x.label === "first_trial"),menu);
    assert.match(quote.reply,/3D 小颜术（First Trial 体验价）：RM488/u);
    assert.match(quote.reply,/9D 逆龄抗衰（First Trial 体验价）：RM488/u);
    assert.match(quote.reply,/不是组合配套/u);
  }
});

test("a combo-only pitch is not evidence of two separately quoted services", () => {
  const base = [
    turn("user","我想了解价钱",210),
    turn("assistant","现在有 3D+9D组合限时优惠",200),
    turn("user","这两个价钱多少",190),
  ];
  assert.equal(dual(base,"这两个价钱多少"),null);
  assert.equal(dual([
    base[0],turn("assistant","有 3D 小颜术、9D 逆龄抗衰、骨盆调理",200),base[2],
  ],"这两个价钱多少"),null,"more than two presented treatments is ambiguous");
});

test("two individually named treatments can be quoted without borrowing an assistant menu", () => {
  const history = [
    turn("user","你好",220),
    turn("assistant","你好，请问想了解什么？",215),
    turn("user","3D和9D多少钱？",200),
  ];
  const result=dual(history,"3D和9D多少钱？");
  assert.equal(result?.prices.length,2);
  assert.deepEqual(result?.prices.map(x=>x.label),["first_trial","first_trial"]);
});

test("unknown labels remain current offers, never an invented First Trial", () => {
  const history=[
    turn("user","你们有哪些价钱？",220),
    turn("assistant","我们有 3D 小颜术、9D 逆龄抗衰",215),
    turn("user","这两个价钱多少",200),
  ];
  const generic = promotions.map(p => p.linkedService !== "9D 逆龄抗衰" ? p : ({
    ...p,name:"9D 优惠",caption:"优惠价 RM488",
  }));
  const answer=resolveTwoTreatmentPriceReply({
    customerText:"这两个价钱多少",
    session:recentVerifiedPricingSession(history,"这两个价钱多少",now),
    services,serviceAliases,promotions:generic,language:"zh",now,
  });
  assert.equal(answer?.prices[1].label,"current_offer");
  assert.match(answer.reply,/9D 逆龄抗衰（当前优惠价）：RM488/u);
  assert.doesNotMatch(answer.reply,/9D 逆龄抗衰（First Trial/u);
});

test("two-treatment decisions are audited as approved text-only and never select images", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const source=fs.readFileSync(path.join(__dirname,"../src/server.js"),"utf8");
  assert.match(source,/approved: selected\?selectedKnownPrice:Boolean\(approvedPricingDecision \|\| twoTreatmentQuote \|\|/u);
  assert.match(source,/selectedKind==="two_treatments"\?"two_treatments_verified_text_only"/u);
  assert.match(source,/selectedDecision\?\.source/u);
  const {selectReactivePricingAuthority}=require("../src/utils/reactivePricingAuthority");
  const {finalizePricingMediaAuthority}=require("../src/utils/finalPricingMediaAuthority");
  const twoTreatmentQuote={source:"verified_two_separate_treatments",prices:[]};
  const authority=selectReactivePricingAuthority({twoTreatmentQuote,approvedDecision:{type:"price",prices:[{name:"Main offer",price:"RM488"}]}});
  assert.equal(authority.kind,"two_treatments");
  assert.equal(finalizePricingMediaAuthority({replyAuthority:authority,authorityRequired:true,twoTreatmentQuote}).reason,"two_treatments_text_only");
  assert.ok(source.includes('verifiedSubsequentTrialService: finalPricingPlan.verifiedSubsequentTrialService'));
  assert.ok(source.includes('const promoBundle = finalPricingPlan.reason ? null'));
  assert.match(source,/replyStatus: replyStatusOverride \|\| \(sendOutcome\.sendResult\.cancelled \? "cancelled_before_send"\s*:\s*!sendOutcome\.sendResult\.success \? "text_not_accepted"/u);
  assert.match(source,/selectedKind==="two_treatments"\?"verified_two_treatment_prices_quoted"/u);
  assert.match(source,/if \(sendOutcome\.sendResult\.cancelled\) \{\s*if\(latePriceFactsChanged\)\{\s*await holdChangedPrice\(\);\s*return \{wasFirstMessage,keywordReason\};\s*\}\s*recordPricingStage\(null,"cancelled_before_send"\);/u);
});


test("20-message truncated history beginning with an assistant preserves a fresh customer-confirmed price", () => {
  const tail = [
    turn("user","想了解 3D 小颜术",200),
    turn("assistant","我们的 3D 小颜术是徒手面部护理",190),
    turn("user","请问一次多少钱",180),
  ];
  const orphan = Array.from({length:17},(_,i)=>
    turn("assistant","[Automated explanation] 好的",2400-(i*100))
  );
  const history=[...orphan,...tail]; // same 20-message limit as the Inbox AI snapshot
  assert.equal(history.length,20);
  const session=recentVerifiedPricingSession(history,"请问一次多少钱",now);
  assert.equal(session?.[0]?.content,"想了解 3D 小颜术");
  assert.equal(shadow(history,"请问一次多少钱")?.treatment,"3D 小颜术");
  const unsafe=[...orphan];
  unsafe[3]=turn("assistant","[Verified STAFF message] 请稍等",2100,true);
  assert.equal(recentVerifiedPricingSession([...unsafe,...tail],"请问一次多少钱",now),null);
  const untrusted=history.map(x=>({...x}));
  delete untrusted[0].pricingCreatedAtMs;
  assert.equal(recentVerifiedPricingSession(untrusted,"请问一次多少钱",now)?.[0].role,"user",
    "a missing boundary timestamp must not authorize old orphan assistant content");
  delete untrusted[18].pricingCreatedAtMs;
  assert.equal(shadow(untrusted,"请问一次多少钱"),null,
    "missing timestamps inside the customer-led exchange never recover its earlier treatment");
});

test("three-turn fee clarification accepts a bot-grounded facial concern, not a generic alias guess", () => {
  const question=turn("user","请问价格是多少",130);
  const mapped=turn("assistant",
    "你想了解哪项护理的价格？3D 小颜术可以改善大小脸，9D 逆龄抗衰主要是紧致。",120);
  const selected=turn("user","调整大小脸",110);
  const history=[question,mapped,selected];
  assert.equal(shadow(history,"调整大小脸")?.treatment,"3D 小颜术");
  assert.equal(shadow(history,"调整大小脸")?.source,"customer_price_selection");
  assert.equal(shadow([
    question,turn("assistant","我们有 3D 小颜术 和 9D 逆龄抗衰，哪项价钱？",120),selected,
  ],"调整大小脸"),null,
  "the bot must actually associate the concern with one specific treatment");
  assert.equal(shadow([
    question,turn("assistant","9D 逆龄抗衰可以改善大小脸，3D 小颜术也有",120),selected,
  ],"调整大小脸"),null,"no contradictory or model-inferred concern mapping");
  const named=shadow([
    question,turn("assistant","请问你想了解哪一项疗程的价格呢？",120),
    turn("user","3D",110),
  ],"3D");
  assert.equal(named?.treatment,"3D 小颜术","live Neutro has exact 3D alias");
});

test("two-item answer directly resolves an immediate priced two-treatment menu", () => {
  for (const content of ["两个","两项","both","两个都想了解"]) {
    const history=[
      turn("user","想了解护理",160),
      turn("assistant","你想了解 3D 小颜术 还是 9D 逆龄抗衰的价钱？",150),
      turn("user",content,140),
    ];
    const result=dual(history,content);
    assert.deepEqual(result?.prices.map(x=>x.treatment),
      ["3D 小颜术","9D 逆龄抗衰"],content);
    assert.deepEqual(result?.prices.map(x=>x.amount),["RM488","RM488"]);
  }
});

test("two-item answer does not turn two packages, concerns or sessions into two treatment prices", () => {
  const prefixes=[
    "3D 小颜术 Package A 和 Package B，你想了解哪个配套的价钱？",
    "3D 小颜术与 9D 逆龄抗衰有两种问题，你更在意哪种呢？",
    "我们的 3D 小颜术 和 9D 逆龄抗衰每个项目各有两个配套，请问想了解哪个配套价钱？",
    "3D 小颜术每次40分钟，可以做两次，请问想做几次？",
  ];
  for(const content of prefixes){
    const history=[turn("user","想了解",220),turn("assistant",content,210),
      turn("user","两个",200)];
    assert.equal(dual(history,"两个"),null,content);
  }
});

test("explicit separate prices with a negated combo are independently verified", () => {
  const msgs=[
    "3D 和 9D 分开多少钱？不要组合",
    "3D 和 9D 各自价钱多少？不是组合配套",
    "3D 和 9D 分别多少钱？不需要组合",
  ];
  for(const current of msgs){
    const history=[turn("user","你好",180),
      turn("assistant","你好，想了解什么护理呢？",170),
      turn("user",current,160)];
    const result=dual(history,current);
    assert.deepEqual(result?.prices.map(x=>x.treatment),
      ["3D 小颜术","9D 逆龄抗衰"],current);
    assert.match(result?.reply||"",/不是组合配套/u);
  }
  for(const current of ["3D+9D组合多少钱","不要3D，9D多少钱",
    "我不要3D也不要9D，多少钱","3D和9D的组合多少钱"]){
    const history=[turn("user","你好",180),
      turn("assistant","我们有 3D 小颜术和 9D 逆龄抗衰",170),
      turn("user",current,160)];
    assert.equal(dual(history,current),null,current);
  }
});

test("information-review recovery requires a verified dual quote and fresh no-clinical-review evidence", () => {
  const history=[
    turn("user","想了解",200),
    turn("assistant","你想了解 3D 小颜术 还是 9D 逆龄抗衰的价钱？",195),
    turn("user","两个",190),
  ];
  const quote=dual(history,"两个");
  assert.ok(quote?.prices?.length===2);
  const base={quote,flagged:true,reviewRequired:true,reviewType:"information"};
  assert.equal(canRecoverTwoPriceInformationReview({...base,pendingClinicalReview:false}),true);
  assert.equal(canRecoverTwoPriceInformationReview({...base,pendingClinicalReview:null}),false);
  assert.equal(canRecoverTwoPriceInformationReview({...base,pendingClinicalReview:true}),false);
  assert.equal(canRecoverTwoPriceInformationReview({...base,reviewType:"clinical",pendingClinicalReview:false}),false);
  assert.equal(canRecoverTwoPriceInformationReview({...base,reviewRequired:false,pendingClinicalReview:false}),false);
  assert.equal(canRecoverTwoPriceInformationReview({...base,flagged:false,pendingClinicalReview:false}),false);
  assert.equal(canRecoverTwoPriceInformationReview({...base,quote:null,pendingClinicalReview:false}),false);
});

test("outbound two-treatment quote is guarded before the model information handoff and stays text-only", () => {
  const fs=require("node:fs"),path=require("node:path");
  const source=fs.readFileSync(path.join(__dirname,"../src/server.js"),"utf8");
  const quotePosition=source.indexOf('let twoTreatmentQuote = ["shadow","enabled"].includes(aiPricingMode)');
  const approvalPosition=source.indexOf("const legacyPricingApproval = resolveApprovedPricingAssessment");
  const recoverPosition=source.indexOf("canRecoverTwoPriceInformationReview({");
  const sendPosition=source.indexOf("const sendOutcome = await sendTrackedText(");
  assert.ok(quotePosition>0 && quotePosition<approvalPosition);
  assert.ok(recoverPosition>quotePosition && recoverPosition<approvalPosition);
  assert.ok(sendPosition>approvalPosition);
  assert.match(source,/getTcmReviewEvidence\(\s*contact\.id, savedInbound\.id\s*\)/u);
  assert.match(source,/if \(twoTreatmentQuote\) \{\s*\/\/ A verified multi-treatment request/u);
  assert.ok(source.includes('verifiedSubsequentTrialService: finalPricingPlan.verifiedSubsequentTrialService'));
  assert.ok(source.includes('const promoBundle = finalPricingPlan.reason ? null'));
  assert.match(source,/mediaReason: promoBundle \? null : pricingMediaSkipReason/u);
});


test("a first inbound message that names two treatments and asks separate prices needs no prior menu", () => {
  for(const current of [
    "3D 和 9D 分开多少钱？不要组合",
    "3D and 9D separately, not the combo, how much?",
    "3D dan 9D berapa harga? bukan pakej",
  ]){
    const history=[turn("user",current,50)];
    const result=dual(history,current);
    assert.deepEqual(result?.prices.map(x=>x.treatment),
      ["3D 小颜术","9D 逆龄抗衰"],current);
    assert.deepEqual(result?.prices.map(x=>x.amount),["RM488","RM488"]);
  }
  for(const current of ["这两个多少钱","两个","3D+9D组合多少钱","做两次多少钱"]){
    const history=[turn("user",current,50)];
    assert.equal(dual(history,current),null,current);
  }
});

test("no-combo negation cannot hide safety or treatment rejection", () => {
  const candidates=[
    "3D 和 9D 我都不要，别发价钱",
    "3D 和 9D 都不要组合，也不用发我优惠",
    "3D+9D组合就是我要的，多少钱？",
    "我要combo 3D 和 9D，多少钱",
  ];
  for(const current of candidates){
    assert.equal(dual([turn("user",current,60)],current),null,current);
  }
});


test("distinct 3D and 9D price requests accept punctuation and spoken Chinese, not combo intent", () => {
  for (const current of [
    "3D、9D分别多少钱？",
    "3D跟9D分别多少钱？",
    "3D/9D各自价钱多少？",
    "3D 9D分别多少钱？",
    "9D与3D各自多少钱？",
    "3D & 9D 各自多少钱",
  ]) {
    const history = [turn("user", current, 45)];
    const quote = dual(history, current);
    assert.deepEqual(quote?.prices.map(x => x.treatment),
      ["3D 小颜术","9D 逆龄抗衰"],current);
    assert.deepEqual(quote?.prices.map(x => x.amount),["RM488","RM488"],current);
  }
  for (const current of [
    "3D & 9D多少钱？", "3D+9D组合多少钱？",
    "3D/9D组合配套多少钱？", "3D 和 9D组合优惠多少钱",
  ]) {
    assert.equal(dual([turn("user",current,45)],current),null,current);
  }
});

test("both after a two-package question never means two separate treatments", () => {
  const examples = [
    "3D 小颜术和 9D 逆龄抗衰都有两种配套，你想了解哪个价钱？",
    "3D 小颜术和 9D 逆龄抗衰有两套方案，你想知道哪个价格？",
    "3D 小颜术和 9D 逆龄抗衰各有 2 个套餐，你想了解哪种价钱？",
    "3D 小颜术和 9D 逆龄抗衰 have two packages each. Which package price?",
    "3D 小颜术和 9D 逆龄抗衰，哪一个配套的价格你想了解？",
  ];
  for (const menu of examples) {
    const history=[turn("user","我想了解价钱",200),
      turn("assistant",menu,190),turn("user","两个",180)];
    assert.equal(dual(history,"两个"),null,menu);
    const priced=[history[0],history[1],turn("user","这两个多少钱",180)];
    assert.equal(dual(priced,"这两个多少钱"),null,menu);
  }
});

test("a stale 3D concern must not override a newer 9D selection", () => {
  const history=[
    turn("user","请问价钱多少",650),
    turn("assistant","3D 小颜术可以改善大小脸。你想了解哪项护理价钱？",640),
    turn("user","9D",590),
    turn("assistant","好的～9D 逆龄抗衰主要是紧致提升。你想了解哪一项疗程价格？",580),
    turn("user","调整大小脸",570),
  ];
  assert.equal(shadow(history,"调整大小脸"),null);
  assert.equal(resolveRecentPriceSelection({
    customerText:"调整大小脸",
    session:recentVerifiedPricingSession(history,"调整大小脸",now),
    services,serviceAliases,now,
  }),null);
  const directSwitch = [...history.slice(0,-1),
    turn("user","3D",570)];
  assert.equal(shadow(directSwitch,"3D")?.treatment,"3D 小颜术",
    "an explicit NEW 3D choice must still be honored");
});

test("the last price menu must be active and immediately relevant", () => {
  const shared = [
    turn("user","你们有什么护理？",480),
    turn("assistant","我们有 3D 小颜术、9D 逆龄抗衰 两种护理",470),
  ];
  const offTopicPairs=[
    [turn("user","营业时间是几点？",450),turn("assistant","我们营业时间是10am-8pm",440)],
    [turn("user","周末有开吗？",450),turn("assistant","周末营业哦",440)],
    [turn("user","在哪里呢？",450),turn("assistant","我们在PJ哦",440)],
    [turn("user","可以预约星期三吗？",450),turn("assistant","可以帮你安排周三",440)],
    [turn("user","可以先看看介绍吗？",450),turn("assistant","护理师可以先讲解流程",440)],
  ];
  for (const pair of offTopicPairs) {
    const current="这两个价钱多少";
    assert.equal(dual([...shared,...pair,turn("user",current,400)],current),
      null,pair[0].content);
  }
  const recentPrice=[...shared,turn("user","这两个价钱多少",450),
    turn("assistant","请问你想了解哪一项疗程的价格呢？",440),
    turn("user","两个",400)];
  assert.equal(dual(recentPrice,"两个")?.prices.length,2,
    "the one-step immediate pricing clarification is retained");
});

test("the October 31 promotion cutoff is clinic-local and stale prices fail closed", () => {
  const { getActivePromotions } = require("../src/utils/activePromotion");
  const timeLimited=promotions.filter(p=>
    p.linkedService === "3D 小颜术" || p.linkedService === "9D 逆龄抗衰"
  ).map(p=>({...p, validFrom:"2026-10-01", validUntil:"2026-10-31"}));
  assert.equal(getActivePromotions(timeLimited,
    new Date("2026-10-31T15:59:59.000Z")).length,2,
    "23:59:59 October 31 Malaysia is still valid");
  assert.equal(getActivePromotions(timeLimited,
    new Date("2026-10-31T16:00:00.000Z")).length,0,
    "00:00 November 1 Malaysia must expire both promotions");
  const expired = timeLimited.map(p=>({...p,validUntil:"2001-01-01"}));
  const customer="3D、9D分别多少钱？";
  const reply=resolveTwoTreatmentPriceReply({
    customerText:customer,session:[turn("user",customer,15)],
    services,serviceAliases,promotions:expired,language:"zh",now,
  });
  assert.equal(reply,null,"an expired promotion must never be sent as a current price");
});


test("production combo aliases cannot swallow an explicit request for two separate treatment prices", () => {
  const candidates=serviceCandidates(services,serviceAliases);
  for(const raw of ["3D、9D分别多少钱？", "3D/9D各自价钱多少？",
    "3D & 9D 各自多少钱", "3D 9D分别多少钱？"]) {
    assert.deepEqual(findServicesInText(raw,candidates),["3D + 9D 组合"],
      "exercise the REAL configured combo-alias collision: "+raw);
    const history=[turn("user",raw,80)];
    const quote=dual(history,raw);
    assert.deepEqual(quote?.prices.map(x=>x.treatment),
      ["3D 小颜术","9D 逆龄抗衰"],raw);
    assert.deepEqual(quote?.prices.map(x=>x.amount),["RM488","RM488"],raw);
    assert.match(quote?.reply||"",/不是组合配套/u);
  }
  for(const raw of ["3D+9D组合多少钱？","3D/9D组合配套多少钱？",
    "3D & 9D多少钱？","3D 9D 组合多少钱",
    "3D+9D分别多少钱？"]) {
    assert.equal(dual([turn("user",raw,80)],raw),null,
      "positive and ambiguous combo terms must not turn into individual prices: "+raw);
  }
});

test("established price is never inferred from a 3D suggestion after customer's newer 9D choice", () => {
  const selected=[
    turn("user","9D",530),
    turn("assistant","9D 逆龄抗衰的护理针对紧致提升",525),
    turn("user","调整大小脸",420),
    turn("assistant","3D 小颜术适合处理大小脸，可以了解看看",410),
    turn("user","多少钱？",400),
  ];
  const contextual=recentVerifiedPricingSession(selected,"多少钱？",now);
  assert.equal(resolveEstablishedTreatmentPrice({
    customerText:"多少钱？",session:contextual,services,serviceAliases,now,
  }),null,"a model mentioning 3D cannot supersede the user's latest explicit 9D");
  assert.notEqual(shadow(selected,"多少钱？")?.treatment,"3D 小颜术",
    "no other Shadow recovery may return the unauthorized 3D price");
  const recognized=[
    turn("user","3D",530),
    turn("assistant","3D 小颜术的护理主要是面部轮廓",525),
    turn("user","调整大小脸",420),
    turn("assistant","3D 小颜术针对大小脸问题做面部调理",410),
    turn("user","多少钱？",400),
  ];
  assert.equal(resolveEstablishedTreatmentPrice({
    customerText:"多少钱？",
    session:recentVerifiedPricingSession(recognized,"多少钱？",now),
    services,serviceAliases,now,
  })?.name,"3D 小颜术","a consistent customer-selected 3D treatment still quotes");
});

test("separately verified two prices remain text-only when production combo aliases are loaded", () => {
  const current="3D、9D分别多少钱？";
  const source=require("node:fs").readFileSync(require("node:path")
    .join(__dirname,"../src/server.js"),"utf8");
  assert.match(source,/reply = twoTreatmentQuote\.reply;/u);
  assert.ok(source.includes('verifiedSubsequentTrialService: finalPricingPlan.verifiedSubsequentTrialService'));
  assert.ok(source.includes('const promoBundle = finalPricingPlan.reason ? null'));
  const quote=dual([turn("user",current,75)],current);
  assert.equal(quote?.source,"verified_two_separate_treatments");
  assert.deepEqual(quote?.prices.map(x=>x.label),["first_trial","first_trial"]);
});


test("joint 3D/9D price enquiries never receive two separate First Trial amounts", () => {
  const joined = [
    "3D 和 9D 一起做多少钱？",
    "3D和9D加起来一共多少钱？",
    "3D 跟 9D 同时做的价格多少？",
    "3D 和 9D 合起来总共多少钱？",
    "3D 跟 9D 打包价多少钱？",
    "3D and 9D together how much?",
    "3D and 9D total price?",
    "What is the combined cost for 3D and 9D?",
    "3D dan 9D buat sekali berapa harga?",
    "3D dan 9D jumlah harga berapa?",
    "3D dan 9D buat serentak berapa harga?",
    "3D 和 9D 分别多少钱？如果一起做呢？",
    "3D and 9D separately how much, and together?",
  ];
  for (const current of joined) {
    assert.equal(dual([turn("user",current,60)],current),null,
      "an unpriced combo cannot inherit RM488 individual quotes: "+current);
  }
});

test("an active two-service menu cannot turn a joint-price request into two prices", () => {
  const first = [
    turn("user","你们有哪两种脸部疗程？",260),
    turn("assistant","3D 小颜术和9D 逆龄抗衰都有各自配套",250),
  ];
  for (const current of [
    "这两个一起做多少钱？",
    "这两项加起来一共多少钱？",
    "both together how much?",
    "这两个分别多少钱，一起做有优惠吗？",
  ]) {
    assert.equal(dual([...first,turn("user",current,240)],current),null,current);
  }
  const joint = "这两个一起做多少钱？";
  const followUp = [
    ...first,
    turn("user",joint,220),
    turn("assistant","请问你想了解哪一项疗程的价格呢？",210),
    turn("user","两个",200),
  ];
  assert.equal(dual(followUp,"两个"),null,
    "an older joint-price request must not turn into a two-price continuation");
});

test("explicit individual-price questions still recover with production combo aliases", () => {
  const individual = [
    "3D 和 9D 分开多少钱？",
    "3D、9D分别多少钱？",
    "3D/9D各自价钱多少？",
    "3D & 9D 各自多少钱",
    "3D and 9D separately how much?",
    "3D 和 9D 分别多少钱？不要组合",
    "3D 和 9D 分别多少钱，一起发给我",
  ];
  for (const current of individual) {
    const quote=dual([turn("user",current,60)],current);
    assert.deepEqual(quote?.prices.map(x=>x.treatment),
      ["3D 小颜术","9D 逆龄抗衰"],current);
    assert.deepEqual(quote?.prices.map(x=>x.amount),["RM488","RM488"],current);
  }
});


test("bundle package wording must not quote independent First Trial prices", () => {
  const packages = [
    "3D和9D打包多少钱？",
    "3D 跟 9D 打包做多少钱？",
    "3D和9D套餐价格多少？",
    "3D 跟 9D 配套是多少钱？",
    "3D 和 9D 一套多少钱？打包价呢？",
    "3D dan 9D sekali berapa harga?",
    "3D dan 9D pakej berapa harga?",
    "3D dan 9D harga pakej?",
    "3D and 9D package price?",
    "3D and 9D one package how much?",
    "3D、9D分别多少钱，打包做又是多少钱？",
    "3D 和 9D 两项单独多少钱，套餐是多少钱？",
  ];
  for (const current of packages) {
    const history=[turn("user",current,60)];
    assert.equal(dual(history,current),null,current);
    const result=shadow(history,current);
    assert.equal(result,null,"Shadow must not turn an unpriced bundle into a single-treatment quote: "+current);
  }
});

test("a recent joint package request cannot be reused as two-price clarification", () => {
  const menu=[
    turn("user","有哪两种面部护理？",280),
    turn("assistant","3D 小颜术和9D 逆龄抗衰是不同的护理",270),
  ];
  for (const asked of [
    "3D和9D打包多少钱？",
    "3D dan 9D pakej berapa harga?",
    "3D dan 9D sekali berapa harga?",
  ]) {
    const history=[
      ...menu,
      turn("user",asked,220),
      turn("assistant","请问你想了解哪项疗程的价格？",210),
      turn("user","两个",200),
    ];
    assert.equal(dual(history,"两个"),null,
      "one-step clarification must not convert combo request into two separate offers: "+asked);
  }
});

test("bundle message-delivery wording and explicit separate package options remain independent", () => {
  const individual=[
    "3D和9D分别多少钱？打包发给我",
    "3D 和 9D 分开多少钱？打包发一下",
    "3D跟9D各自多少钱？打包send我",
    "3D和9D两项配套分别多少钱？",
    "3D dan 9D harga asing-asing berapa? bukan pakej",
    "3D and 9D separately how much? not the combo",
  ];
  for (const current of individual) {
    const quoted=dual([turn("user",current,60)],current);
    assert.deepEqual(quoted?.prices.map(x=>x.treatment),
      ["3D 小颜术","9D 逆龄抗衰"],current);
    assert.deepEqual(quoted?.prices.map(x=>x.amount),["RM488","RM488"],current);
  }
});
