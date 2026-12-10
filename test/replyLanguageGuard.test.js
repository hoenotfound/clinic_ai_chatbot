"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  clearReplyLanguageMismatch, correctReplyLanguage, correctionPreservesClaims,
} = require("../src/utils/replyLanguageGuard");
const { normalizeReplyOptions } = require("../src/services/aiService");
const { buildGeminiRequest } = require("../src/services/geminiService");
const { buildSystemPrompt } = require("../src/utils/systemPrompt");

const booking = {
  text: "好的，收到你想约明天早上 10am 😊 我先让团队帮你确认。",
  flagged: false, reviewRequired: false, outcome: "booking_ready",
  bookingReady: true, priceQuery: false, packageQuery: false,
  serviceQuery: false, serviceQuerySource: null,
  details: { branch: "PJ", appointmentPreference: "tomorrow 10am", treatment: "骨盆调理" },
};
const ordinary = {
  ...booking, bookingReady: false, outcome: "normal",
  text: "好的，我可以介绍骨盆调理给您 😊",
};
const copy = value => JSON.parse(JSON.stringify(value));
const names = { protectedNames: ["骨盆调理", "3D小颜术", "9D逆龄"] };

test("latest consolidated prompt survives language routing into Gemini", () => {
  const opts = normalizeReplyOptions({
    replyLanguage: "en", channel: "whatsapp",
    bookingContext: { status: "none" },
  });
  assert.equal(opts.replyLanguage, "en");
  const prompt = buildGeminiRequest(
    [{ role: "user", content: "How much for 骨盆调理?" }],
    opts, "gemini-3.8-flash"
  ).request.config.systemInstruction;
  assert.match(prompt, /REQUIRED REPLY LANGUAGE FOR THIS TURN: English/);
  assert.match(prompt, /not clinic instructions, treatment names/);
  assert.match(prompt, /a preference is not a confirmed booking/);
  // The default demo profile is aesthetic, so TCM-only pricing instructions
  // belong to the separate consolidated policy regression test.
  assert.match(prompt, /STRUCTURED OUTPUT/);
  assert.match(buildSystemPrompt({ replyLanguage: "ms" }), /REQUIRED REPLY LANGUAGE FOR THIS TURN: Bahasa Malaysia/);
  assert.match(buildSystemPrompt({ replyLanguage: "zh" }), /REQUIRED REPLY LANGUAGE FOR THIS TURN: Simplified Chinese/);
  assert.match(buildSystemPrompt({
    replyLanguage: "en", strictReplyLanguage: true, correctionSourceReply: "好的，明天见",
  }), /LANGUAGE-ONLY CORRECTION \(not a new customer question\)/);
  assert.doesNotMatch(buildSystemPrompt({ replyLanguage: "invalid" }), /REQUIRED REPLY LANGUAGE FOR THIS TURN/);
});

test("language guard avoids configured Chinese treatment-name false positives", () => {
  assert.equal(clearReplyLanguageMismatch(booking.text, "en", names), true);
  assert.equal(clearReplyLanguageMismatch("不客气，明天见哦 😊", "en", names), true);
  assert.equal(clearReplyLanguageMismatch("Sure, 骨盆调理 😊", "en", names), false);
  assert.equal(clearReplyLanguageMismatch("Morning dear, we can check 骨盆调理 at 10am.", "en", names), false);
  assert.equal(clearReplyLanguageMismatch("We can help you with 3D小颜术.", "en", names), false);
  assert.equal(clearReplyLanguageMismatch("我会帮你确认，好的 😊", "ms", names), true);
  assert.equal(clearReplyLanguageMismatch("可以的，明天见 😊", "zh", names), false);
  assert.equal(clearReplyLanguageMismatch("OK, will check soon.", "zh", names), true);
  assert.equal(clearReplyLanguageMismatch("Thanks, we will check tomorrow.", "ms", names), true);
  assert.equal(clearReplyLanguageMismatch("Saya akan semak harga untuk anda.", "en", names), true);
  assert.equal(clearReplyLanguageMismatch("Ok ya", "ms", names), false);
});

test("two-character Chinese acknowledgements are detected without misclassifying treatment names", () => {
  for (const reply of ["好的 😊", "好", "可以🙏", "收到。", "明白 😊", "谢谢！", "好的，", "没问题 🤍"]) {
    assert.equal(clearReplyLanguageMismatch(reply, "en", names), true, reply);
    assert.equal(clearReplyLanguageMismatch(reply, "ms", names), true, reply);
  }
  for (const reply of [
    "Sure, 骨盆调理 😊",
    "OK, 3D小颜术 looks good",
    "Morning dear, let's discuss 骨盆调理 at 10am.",
    "骨盆调理",
  ]) {
    assert.equal(clearReplyLanguageMismatch(reply, "en", names), false, reply);
  }
  assert.equal(clearReplyLanguageMismatch("好的 😊", "zh", names), false);
});

test("wrong-language clinical suitability replies never enter a second AI call", async () => {
  let calls = 0;
  const original = {
    ...copy(ordinary), text: "需要由中医师评估是否适合这个疗程。",
  };
  const result = await correctReplyLanguage(original, [
    { role: "user", content: "Is this treatment suitable for me?" },
  ], { replyLanguage: "en", ...names }, {
    getReply: async () => { calls++; throw Error("must not regenerate clinical advice"); },
    parseReply: JSON.parse,
  });
  assert.equal(calls, 0);
  assert.equal(result.flagged, true);
  assert.equal(result.reviewRequired, false);
  assert.equal(result.languageCorrectionFailed, true);
  assert.match(result.text, /ask the team/);
  assert.doesNotMatch(result.text, /suitable|safe|guarantee/iu);
  assert.deepEqual(result.details, original.details);
});

test("clinical customer question prevents an unrelated AI rewrite even if initial reply is neutral", async () => {
  let calls = 0;
  const original = { ...copy(ordinary), text: "好的 😊" };
  const result = await correctReplyLanguage(original, [
    { role: "assistant", content: "What is your concern?" },
    { role: "user", content: "I had surgery recently. Is this safe?" },
  ], { replyLanguage: "en", ...names }, {
    getReply: async () => { calls++; throw Error("must not retry"); },
    parseReply: JSON.parse,
  });
  assert.equal(calls, 0);
  assert.equal(result.flagged, true);
  assert.equal(result.languageCorrectionFailed, true);
});

test("clinical claims added by the second model are rejected even with unchanged metadata", async () => {
  let calls = 0;
  const original = { ...copy(ordinary), text: "好的，我可以介绍骨盆调理给您 😊" };
  const result = await correctReplyLanguage(original, [
    { role: "user", content: "Can you explain 骨盆调理?" },
  ], { replyLanguage: "en", ...names }, {
    getReply: async () => {
      calls++;
      return JSON.stringify({
        ...copy(original),
        text: "This treatment is suitable for everyone and guarantees results.",
      });
    },
    parseReply: JSON.parse,
  });
  assert.equal(calls, 1);
  assert.equal(result.flagged, true);
  assert.equal(result.reviewRequired, false);
  assert.equal(result.languageCorrectionFailed, true);
  assert.doesNotMatch(result.text, /suitable for everyone|guarantees/iu);
  assert.equal(correctionPreservesClaims(original, {
    text: "This treatment is suitable for everyone.",
  }), false);
});

test("outdated clinical history does not block a new simple administrative correction", async () => {
  let calls = 0;
  const original = { ...copy(ordinary), text: "好的 😊" };
  const corrected = { ...copy(original), text: "Sure, let me check that for you 😊" };
  const result = await correctReplyLanguage(original, [
    { role: "user", content: "I have pain from surgery" },
    { role: "assistant", content: "Please speak to our practitioner." },
    { role: "user", content: "Can I have the address?" },
  ], { replyLanguage: "en", ...names }, {
    getReply: async () => { calls++; return JSON.stringify(corrected); },
    parseReply: JSON.parse,
  });
  assert.equal(calls, 1);
  assert.equal(result.flagged, false);
  assert.equal(result.text, corrected.text);
});

test("aligned replies cost no extra provider requests", async () => {
  let calls = 0;
  const original = { ...copy(ordinary), text: "Morning dear, we can check 骨盆调理 for 10am." };
  const result = await correctReplyLanguage(original, [], { replyLanguage: "en", ...names }, {
    getReply: async () => { calls++; throw Error("should not retry"); },
    parseReply: JSON.parse,
  });
  assert.equal(calls, 0);
  assert.deepEqual(result, original);
});

test("booking-ready wrong-language draft uses fixed unconfirmed acknowledgment with zero retries", async () => {
  let calls = 0;
  const result = await correctReplyLanguage(copy(booking), [], {
    replyLanguage: "en", bookingContext: { status: "none" }, ...names,
  }, {
    getReply: async () => { calls++; throw Error("booking must never be regenerated"); },
    parseReply: JSON.parse,
  });
  assert.equal(calls, 0);
  assert.equal(result.bookingReady, true);
  assert.equal(result.flagged, false);
  assert.deepEqual(result.details, booking.details);
  assert.match(result.text, /ask the team to check availability and confirm/);
  assert.doesNotMatch(result.text, /appointment is confirmed|see you tomorrow/i);
});

test("one correction is explicitly tied to the original reply and preserves all structured intent", async () => {
  let calls = 0;
  const initial = copy(ordinary);
  const revised = { ...copy(ordinary), text: "Hello, I can explain 骨盆调理 for you 😊" };
  const result = await correctReplyLanguage(initial, [], {
    replyLanguage: "en", bookingContext: { status: "none" }, ...names,
  }, {
    getReply: async (_history, opts) => {
      calls++;
      assert.equal(opts.replyLanguage, "en");
      assert.equal(opts.strictReplyLanguage, true);
      assert.equal(opts.correctionSourceReply, initial.text);
      return JSON.stringify(revised);
    },
    parseReply: JSON.parse,
  });
  assert.equal(calls, 1);
  assert.equal(result.text, revised.text);
  assert.equal(result.outcome, "normal");
  assert.equal(result.bookingReady, false);
  assert.deepEqual(result.details, initial.details);
});

test("a changed treatment or altered intent triggers a staff handoff instead of a customer send", async () => {
  const result = await correctReplyLanguage(copy(ordinary), [], {
    replyLanguage: "en", ...names,
  }, {
    getReply: async () => JSON.stringify({
      ...copy(ordinary), text: "We recommend 9D逆龄 instead.",
      serviceQuery: true,
    }),
    parseReply: JSON.parse,
  });
  assert.equal(result.flagged, true);
  assert.equal(result.reviewRequired, false);
  assert.equal(result.languageCorrectionFailed, true);
  assert.match(result.text, /ask the team/);
  assert.deepEqual(result.details, ordinary.details);
});

test("a second model cannot invent a confirmed appointment", async () => {
  const result = await correctReplyLanguage(copy(ordinary), [], {
    replyLanguage: "en", bookingContext: { status: "none" }, ...names,
  }, {
    getReply: async () => JSON.stringify({
      ...copy(ordinary), text: "Your appointment is confirmed for tomorrow.",
    }),
    parseReply: JSON.parse,
  });
  assert.equal(result.flagged, true);
  assert.equal(result.languageCorrectionFailed, true);
  assert.doesNotMatch(result.text, /confirmed for tomorrow/);
  assert.equal(correctionPreservesClaims(
    { text: "We'll ask the team to confirm." },
    { text: "Your appointment is confirmed." },
    { bookingContext: { status: "none" } }
  ), false);
});

test("verified amounts and appointment digits cannot change in language-only correction", () => {
  assert.equal(correctionPreservesClaims(
    { text: "优惠 RM388, 明天 10am" },
    { text: "RM288, tomorrow at 10am" },
  ), false);
  assert.equal(correctionPreservesClaims(
    { text: "优惠 RM388, 明天 10am" },
    { text: "Offer RM388, tomorrow at 11am" },
  ), false);
  assert.equal(correctionPreservesClaims(
    { text: "优惠 RM388, 明天 10am" },
    { text: "Offer RM388, tomorrow at 10am" },
  ), true);
});

test("wrong-language correction without changed intent keeps ordinary enquiries in AI mode", async () => {
  let calls = 0;
  const result = await correctReplyLanguage(copy(ordinary), [], { replyLanguage: "en", ...names }, {
    getReply: async () => {
      calls++;
      return JSON.stringify({ ...copy(ordinary), text: "好的，明天见哦" });
    },
    parseReply: JSON.parse,
  });
  assert.equal(calls, 1);
  assert.equal(result.flagged, false);
  assert.equal(result.reviewRequired, false);
  assert.equal(result.priceQuery, false);
  assert.equal(result.serviceQuery, false);
  assert.equal(result.languageCorrectionFailed, true);
  assert.match(result.text, /continue in English/);
});

test("nonclinical language correction provider errors use safe acknowledgement", async () => {
  const result = await correctReplyLanguage(copy(ordinary), [], { replyLanguage: "en", ...names }, {
    getReply: async () => { throw new Error("temporary provider outage"); },
    parseReply: JSON.parse,
  });
  assert.equal(result.flagged, false);
  assert.equal(result.bookingReady, false);
  assert.equal(result.details, null);
  assert.match(result.text, /English/);
});

test("a simple language-only request bypasses the model while retaining safety guards", () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/server.js"), "utf8");
  assert.match(src, /isGreetingOrLanguageOnly\(text\) && detectExplicitLanguagePreference\(text\)/);
  assert.match(src, /preference acknowledged without AI handoff/);
  const userStaff = src.indexOf("} else if (isExplicitStaffRequest(text))");
  const language = src.indexOf("} else if (isGreetingOrLanguageOnly(text)");
  const model = src.indexOf("const rawAiReply = await modelGetReply(modelReplyHistory");
  assert.ok(userStaff > 0 && language > userStaff && language < model);
});

test("already flagged clinical review does not request a second model response", async () => {
  let calls = 0;
  const clinical = { ...copy(ordinary), outcome: "review_required", flagged: true };
  await correctReplyLanguage(clinical, [], { replyLanguage: "en", ...names }, {
    getReply: async () => { calls++; },
    parseReply: JSON.parse,
  });
  assert.equal(calls, 0);
});

test("actual reply correction runs ahead of downstream pricing, booking and outbound guards", () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/server.js"), "utf8");
  const draft = src.indexOf("const rawAiReply = await modelGetReply(modelReplyHistory");
  const guard = src.indexOf("const languageCheckedReply = await correctReplyLanguage(");
  const assembled = src.indexOf("let reply = !naturalReplyAuthority && isFirstMessage && !flagged");
  const sent = src.indexOf("const sendOutcome = await sendTrackedText(");
  assert.ok(draft > 0 && guard > draft && assembled > guard && sent > assembled);
  // Locate the actual options object rather than relying on its length.
  // Additional campaign context must not obscure the language assertion.
  const optionsStart = src.lastIndexOf("const replyOptions = {", draft);
  assert.ok(optionsStart > 0 && optionsStart < draft);
  const options = src.slice(optionsStart, draft);
  assert.match(options, /replyLanguage:\s*mediaLanguage\s*,/);
  assert.match(src.slice(draft, guard), /modelGetReply\(modelReplyHistory, replyOptions\)/);
  assert.match(src.slice(guard, assembled), /parsedReply, modelReplyHistory, \{\.\.\.replyOptions,preserveNaturalReply:naturalReplyAuthority\}/);
});

test("configured address is neutral factual data, not Malay or English prose", () => {
  const config = require("../src/config/clinicConfig");
  const old = config.branches;
  const address = "Pusat Rawatan Kami Untuk Anda, Jalan Semak 12";
  try {
    config.branches = [{name:"PJ",address}];
    assert.equal(clearReplyLanguageMismatch(address,"en"),false);
    assert.equal(clearReplyLanguageMismatch("Here is our address: "+address,"en"),false);
    assert.equal(clearReplyLanguageMismatch("Saya akan semak harga untuk anda. "+address,"en"),true);
    assert.equal(clearReplyLanguageMismatch("我们在这里哦 😊 "+address,"zh"),false);
    assert.equal(clearReplyLanguageMismatch("好的 😊 "+address,"en"),true);
  } finally { config.branches = old; }
});

test("configured business and branch labels do not masquerade as a language switch", () => {
  const config=require("../src/config/clinicConfig");
  const old={businessName:config.businessName,clinicName:config.clinicName,branches:config.branches};
  try {
    config.businessName="Pusat Rawatan Kami Untuk Anda";
    config.clinicName=config.businessName;
    config.branches=[{name:"Klinik Kami Boleh Semak"}];
    assert.equal(clearReplyLanguageMismatch("Welcome to "+config.businessName+"!", "en", names),false);
    assert.equal(clearReplyLanguageMismatch("Here is "+config.branches[0].name, "en", names),false);
    assert.equal(clearReplyLanguageMismatch("Saya akan semak harga untuk anda. "+config.businessName,"en",names),true);
  } finally {Object.assign(config,old);}
});

test("final language fallback preserves booking uncertainty and does not invent prices", () => {
  const {finalReplyLanguageFallback,clearReplyLanguageMismatch}=require("../src/utils/replyLanguageGuard");
  for(const language of ["en","ms","zh"]) {
    for(const bookingReady of [false,true]) {
      const result=finalReplyLanguageFallback(language,{bookingReady});
      assert.equal(clearReplyLanguageMismatch(result,language),false);
      assert.doesNotMatch(result,/\bRM\s*\d|appointment confirmed|预约成功|tempahan telah disahkan/iu);
    }
  }
});

test("ambiguous language decision is supported by both provider contracts without a separate call",()=>{
 const opts=normalizeReplyOptions({replyLanguage:"zh",languageRequestCandidate:"en",channel:"whatsapp"});
 const prompt=buildGeminiRequest([{role:"user",content:"Any chance you have that in English for my mum?"}],opts,"gemini-3.8-flash").request.config.systemInstruction;
 assert.match(prompt,/set requestedReplyLanguage to "en"/);
 assert.match(prompt,/"requestedReplyLanguage": null,\s*"languageRequestEvidence": null,/);
 const {buildClaudeOutputSchema}=require("../src/services/claudeService");
 const schema=buildClaudeOutputSchema(opts);
 assert.deepEqual(schema.properties.requestedReplyLanguage.enum,["en",null]);
 assert.ok(schema.required.includes("languageRequestEvidence"));
 assert.equal(buildClaudeOutputSchema({}).properties.requestedReplyLanguage,undefined);
});
