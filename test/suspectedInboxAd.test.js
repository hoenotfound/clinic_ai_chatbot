"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { resolveSuspectedInboxAd, getInboxAdOpenings, supportsSuspectedInboxAd, validInboxAdOpenings } = require("../src/utils/suspectedInboxAd");
const config = { businessName: "Neutro Sense TCM Centre" };
const context = { source: "whatsapp_unattributed", attribution_channel: "whatsapp" };
const examples = [
  ["骨盆调理", "Hi～我对 Neutro Sense TCM 骨盆调理有兴趣，可以跟进我，有优惠也发我看看 😊"],
  ["脉冲波调理", "Hi～我对 Neutro Sense TCM 黄金脉冲技术有兴趣，可以跟进我，有优惠也发我看看 😊"],
  ["脉冲波调理", "你好！想了解你们家的【黄金脉冲技术】"],
  ["3D 小颜术", "Hi～想了解 Neutro Sense TCM 3D 小颜术，可以 WhatsApp 跟进我和发相关优惠～"],
  ["9D 逆龄抗衰", "Hi～想了解 Neutro Sense TCM 9D 护理，有后续配套和优惠可以 WhatsApp 发我 😊"],
  ["胸部专业检查 RM68", "Hi～我对 Neutro Sense TCM【胸部专业检查 RM68体验优惠】有兴趣，请问还有名额吗？可以跟进我，有优惠也发我看看 😊"],
  ["胸部专业检查 RM68", "你好！我想了解【胸部专业检查 RM68体验优惠】，请问还有名额吗？"],
];

test("all seven distinctive default campaign opening variants produce display-only hints", () => {
  for (const [label, opening] of examples) {
    assert.deepEqual(resolveSuspectedInboxAd({ ...context, inbox_opening_text: opening }, config),
      { label, evidence: "matched_campaign_opening" });
    assert.equal(resolveSuspectedInboxAd({ ...context, inbox_opening_text: opening + "\n请问多少钱？" }, config), null);
  }
});

test("ordinary enquiries, empty text, and other clinics are not marked as suspected ads", () => {
  for (const text of ["Hi", "Pm", "想了解骨盆调理", "黄金脉冲技术多少钱", "I am interested in 3D", "9D 护理", "你好！我想了解你们骨盆的疗程", "我想了解【3D小颜术】疗程！", "", null])
    assert.equal(resolveSuspectedInboxAd({ ...context, inbox_opening_text: text }, config), null);
  assert.equal(resolveSuspectedInboxAd({ ...context, inbox_opening_text: examples[1][1] }, { businessName: "Other clinic" }), null);
});

test("verified attribution and click evidence take precedence over the hint", () => {
  const candidate = { ...context, inbox_opening_text: examples[0][1] };
  for (const override of [
    { source: "meta_ads" }, { source: "meta_post" }, { source: null },
    { attribution_channel: "facebook" }, { meta_ad_id: "1" },
    { latest_meta_ad_id: "2" }, { ctwa_clid: "click" }, { inbox_has_verified_referral: true }
  ]) assert.equal(resolveSuspectedInboxAd({ ...candidate, ...override }, config), null);
});

test("the existing Inbox endpoint and banner carry the hint separately from verified attribution", () => {
  const route = fs.readFileSync(path.join(__dirname, "../src/routes/conversations.js"), "utf8");
  const inbox = fs.readFileSync(path.join(__dirname, "../portal-frontend/src/pages/Inbox.jsx"), "utf8");
  assert.match(route, /includeInboxOpening: supportsSuspectedInboxAd\(clinicConfig\)/);
  assert.match(route, /suspectedAd: resolveSuspectedInboxAd\(context, clinicConfig\)/);
  const start = inbox.indexOf("function AcquisitionContextBar(");
  const end = inbox.indexOf("function ThreadLoadingSkeleton(", start);
  const bar = inbox.slice(start, end);
  assert.match(bar, /context\?\.latestAd \|\| context\?\.attribution/);
  assert.match(bar, /if \(!attribution \|\| attribution\.source !== "meta_ads"\)/);
  assert.match(bar, /Suspected Meta Ad/);
  assert.match(bar, /Unverified · exact ad unavailable/);
  assert.match(bar, /Latest Meta Ad/);
});

test("configured openings replace defaults, support future campaigns and allow deliberate disabling", () => {
  const opening = "Hi, I would like the Christmas 3D + 9D campaign.";
  const candidate = { ...context, inbox_opening_text: opening };
  const custom = { ...config, inboxAdOpenings: [{ label: "3D + 9D", opening }] };
  assert.equal(getInboxAdOpenings(config).length, 7);
  assert.equal(supportsSuspectedInboxAd(config), true);
  assert.equal(resolveSuspectedInboxAd(candidate, config), null);
  assert.deepEqual(resolveSuspectedInboxAd(candidate, custom), { label: "3D + 9D", evidence: "matched_campaign_opening" });
  assert.equal(resolveSuspectedInboxAd({ ...context, inbox_opening_text: examples[0][1] }, custom), null);
  const off = { ...config, inboxAdOpenings: [] };
  assert.equal(supportsSuspectedInboxAd(off), false);
  assert.equal(resolveSuspectedInboxAd({ ...context, inbox_opening_text: examples[0][1] }, off), null);
  const other = { businessName: "Other business" };
  assert.equal(supportsSuspectedInboxAd(other), false);
  assert.deepEqual(resolveSuspectedInboxAd(candidate, { ...other, inboxAdOpenings: custom.inboxAdOpenings }),
    { label: "3D + 9D", evidence: "matched_campaign_opening" });
  const generic = "你好！我想了解你们骨盆的疗程";
  assert.equal(resolveSuspectedInboxAd({ ...context, inbox_opening_text: generic },
    { ...config, inboxAdOpenings: [{ label: "Pelvic", opening: generic }] }).label, "Pelvic");
});

test("opening config validates bounds, missing fields and normalized duplicates", () => {
  const one = { label: "New ad", opening: "Hello campaign" };
  assert.equal(validInboxAdOpenings([]), true);
  assert.equal(validInboxAdOpenings([one]), true);
  for (const value of [null, {}, [null], [{...one,label:" "}], [{...one,opening:" "}],
    [{...one,label:"x".repeat(101)}], [{...one,opening:"x".repeat(501)}],
    [{...one,meta_ad_id:"1"}], [one,{...one,opening:"  Ｈello   campaign "}],
    Array.from({length:51},(_,i)=>({...one,opening:"Campaign "+i}))]) {
    assert.equal(validInboxAdOpenings(value), false);
    assert.equal(supportsSuspectedInboxAd({...config,inboxAdOpenings:value}), false);
  }
});

test("Settings exposes and saves only the configured Inbox campaign openings", () => {
  const configRoute = fs.readFileSync(path.join(__dirname, "../src/routes/config.js"), "utf8");
  const configRepo = fs.readFileSync(path.join(__dirname, "../src/db/configRepo.js"), "utf8");
  const settings = fs.readFileSync(path.join(__dirname, "../portal-frontend/src/pages/Settings.jsx"), "utf8");
  assert.match(configRoute, /inboxAdOpenings: validInboxAdOpenings/);
  assert.match(configRoute, /inboxAdOpenings: getInboxAdOpenings\(normalizedConfig\)/);
  assert.match(configRepo, /"inboxAdOpenings"/);
  assert.match(settings, /api\.updateConfig\(\{ inboxAdOpenings: cleaned \}\)/);
  assert.match(settings, /<InboxAdOpeningsSection/);
});
