const test = require("node:test");
const assert = require("node:assert/strict");

const {
  DEFAULT_RESULT_MEDIA_DUPLICATE_HOURS,
  isEarlyContextualAdEnquiry,
  normalizeResultMediaTriggerMode,
  rotateAfter,
  resolveResultMediaForReply,
} = require("../src/utils/resultMediaTrigger");

const resultMedia = [
  {
    service: "3D 小颜术",
    enabled: true,
    sendAfterPrice: true,
    autoSendCount: 1,
    items: [
      {
        imageUrl: "https://example.test/3d-1.jpg",
        caption: "3D example 1",
      },
      {
        imageUrl: "https://example.test/3d-2.jpg",
        caption: "3D example 2",
      },
    ],
  },
];

function base(overrides = {}) {
  return {
    priceQuery: true,
    packageQuery: false,
    customerText: "How much for 3D 小颜术?",
    treatment: "3D 小颜术",
    flagged: false,
    bookingReady: false,
    keywordReason: null,
    needsAttention: false,
    textSendSucceeded: true,
    resultMedia,
    contactId: 42,
    wasMediaRecentlySent: async () => false,
    hasUnconfirmedMediaDelivery: async () => false,
    getMostRecentlySentMediaUrl: async () => null,
    ...overrides,
  };
}

test("price enquiry resolves one approved service-level result example", async () => {
  const recentCalls = [];
  const historyCalls = [];
  const selected = await resolveResultMediaForReply(base({
    wasMediaRecentlySent: async (...args) => {
      recentCalls.push(args);
      return false;
    },
    hasUnconfirmedMediaDelivery: async () => false,
    getMostRecentlySentMediaUrl: async (...args) => {
      historyCalls.push(args);
      return null;
    },
  }));

  assert.equal(selected.service, "3D 小颜术");
  assert.deepEqual(selected.items, [resultMedia[0].items[0]]);
  assert.deepEqual(recentCalls, [
    [42, "https://example.test/3d-1.jpg", DEFAULT_RESULT_MEDIA_DUPLICATE_HOURS],
    [42, "https://example.test/3d-2.jpg", DEFAULT_RESULT_MEDIA_DUPLICATE_HOURS],
  ]);
  assert.deepEqual(historyCalls, [[
    42,
    [
      "https://example.test/3d-1.jpg",
      "https://example.test/3d-2.jpg",
    ],
  ]]);
});

test("after the cooldown expires, automatic result media rotates after the last accepted example", async () => {
  const selected = await resolveResultMediaForReply(base({
    hasUnconfirmedMediaDelivery: async () => false,
    getMostRecentlySentMediaUrl: async () => "https://example.test/3d-1.jpg",
  }));

  assert.deepEqual(selected.items, [resultMedia[0].items[1]]);
});

test("rotation wraps and preserves configured multi-example send order", async () => {
  const third = {
    imageUrl: "https://example.test/3d-3.jpg",
    caption: "3D example 3",
  };
  const selected = await resolveResultMediaForReply(base({
    resultMedia: [{
      ...resultMedia[0],
      autoSendCount: 2,
      items: [...resultMedia[0].items, third],
    }],
    hasUnconfirmedMediaDelivery: async () => false,
    getMostRecentlySentMediaUrl: async () => third.imageUrl,
  }));

  assert.deepEqual(selected.items, [
    resultMedia[0].items[0],
    resultMedia[0].items[1],
  ]);
});

test("package-only enquiry does not trigger result media without a price question", async () => {
  const selected = await resolveResultMediaForReply(base({
    priceQuery: false,
    packageQuery: true,
  }));

  assert.equal(selected, null);
});

test("any recently accepted configured result image suppresses the whole automatic set", async () => {
  const checked = [];
  const selected = await resolveResultMediaForReply(base({
    wasMediaRecentlySent: async (contactId, imageUrl, hours) => {
      checked.push([contactId, imageUrl, hours]);
      return imageUrl.endsWith("3d-1.jpg");
    },
  }));

  assert.equal(selected, null);
  assert.deepEqual(checked, [
    [42, "https://example.test/3d-1.jpg", 168],
  ]);
});

test("autoSendCount is capped at two and never exceeds configured items", async () => {
  const selected = await resolveResultMediaForReply(base({
    resultMedia: [{
      ...resultMedia[0],
      autoSendCount: 9,
    }],
  }));

  assert.equal(selected.items.length, 2);
});

test("disabled, non-price, unsafe and failed reply states suppress result media", async () => {
  const cases = [
    { priceQuery: false, packageQuery: false },
    { flagged: true },
    { bookingReady: true },
    { keywordReason: "urgent" },
    { needsAttention: true },
    { textSendSucceeded: false },
    { treatment: null },
    {
      resultMedia: [{
        ...resultMedia[0],
        enabled: false,
      }],
    },
    {
      resultMedia: [{
        ...resultMedia[0],
        sendAfterPrice: false,
      }],
    },
  ];

  for (const change of cases) {
    assert.equal(
      await resolveResultMediaForReply(base(change)),
      null,
      JSON.stringify(change)
    );
  }
});

test("ambiguous duplicate service sets fail closed", async () => {
  const selected = await resolveResultMediaForReply(base({
    resultMedia: [
      resultMedia[0],
      {
        ...resultMedia[0],
        items: [{
          imageUrl: "https://example.test/other.jpg",
          caption: "Other",
        }],
      },
    ],
  }));

  assert.equal(selected, null);
});


test("rotation treats the legacy public path and private preview path as the same stored image", () => {
  const items = [
    {
      imageUrl: "/api/config/result-media/image/41",
      caption: "one",
    },
    {
      imageUrl: "/api/config/result-media/image/42",
      caption: "two",
    },
  ];

  assert.deepEqual(
    rotateAfter(items, "https://legacy.example/promo-images/41"),
    [items[1], items[0]]
  );
});


test("legacy result media config normalizes to price-only without changing existing clients", () => {
  assert.equal(normalizeResultMediaTriggerMode({ sendAfterPrice: true }), "price_only");
  assert.equal(normalizeResultMediaTriggerMode({ sendAfterPrice: false }), "off");
  assert.equal(
    normalizeResultMediaTriggerMode({ triggerMode: "service_enquiry", sendAfterPrice: true }),
    "service_enquiry"
  );
});

test("service-enquiry mode sends for a direct customer service enquiry", async () => {
  const selected = await resolveResultMediaForReply(base({
    priceQuery: false,
    serviceQuery: true,
    serviceQuerySource: "customer_message",
    resultMedia: [{
      ...resultMedia[0],
      triggerMode: "service_enquiry",
      sendAfterPrice: undefined,
    }],
  }));

  assert.equal(selected.service, "3D 小颜术");
  assert.equal(selected.triggerMode, "service_enquiry");
  assert.equal(selected.serviceQuerySource, "customer_message");
  assert.deepEqual(selected.items, [resultMedia[0].items[0]]);
});


test("service-enquiry mode accepts verified ad and conversation intent", async () => {
  for (const source of ["meta_ad", "conversation"]) {
    const selected = await resolveResultMediaForReply(base({
      priceQuery: false,
      serviceQuery: true,
      serviceQuerySource: source,
      metaAdCreativeService: source === "meta_ad" ? "3D 小颜术" : null,
      resultMedia: [{
        ...resultMedia[0],
        triggerMode: "service_enquiry",
        sendAfterPrice: undefined,
      }],
    }));
    assert.equal(selected?.serviceQuerySource, source);
  }
});

test("service-enquiry mode fails closed for an invalid serviceQuery source", async () => {
  const selected = await resolveResultMediaForReply(base({
    priceQuery: false,
    serviceQuery: true,
    serviceQuerySource: "invalid_source",
    resultMedia: [{
      ...resultMedia[0],
      triggerMode: "service_enquiry",
      sendAfterPrice: undefined,
    }],
  }));
  assert.equal(selected, null);
});

test("service-enquiry mode requires trusted one-service intent even for price or package enquiries", async () => {
  const configured = [{
    ...resultMedia[0],
    triggerMode: "service_enquiry",
    sendAfterPrice: undefined,
  }];

  assert.equal(await resolveResultMediaForReply(base({
    serviceQuery: false,
    serviceQuerySource: null,
    priceQuery: true,
    resultMedia: configured,
  })), null);

  assert.ok(await resolveResultMediaForReply(base({
    serviceQuery: true,
    serviceQuerySource: "customer_message",
    priceQuery: true,
    resultMedia: configured,
  })));

  assert.ok(await resolveResultMediaForReply(base({
    serviceQuery: true,
    serviceQuerySource: "conversation",
    priceQuery: false,
    packageQuery: true,
    resultMedia: configured,
  })));
});

test("off trigger mode never auto-sends result media", async () => {
  const selected = await resolveResultMediaForReply(base({
    serviceQuery: true,
    serviceQuerySource: "customer_message",
    resultMedia: [{
      ...resultMedia[0],
      triggerMode: "off",
      sendAfterPrice: undefined,
    }],
  }));
  assert.equal(selected, null);
});


test("meta_ad service intent is rejected when backend did not load usable creative copy", async () => {
  const selected = await resolveResultMediaForReply(base({
    serviceQuery: true,
    serviceQuerySource: "meta_ad",
    metaAdCreativeService: null,
    priceQuery: false,
    resultMedia: [{
      ...resultMedia[0],
      triggerMode: "service_enquiry",
      sendAfterPrice: undefined,
    }],
  }));

  assert.equal(selected, null);
});

test("legacy price-only mode does not depend on the new serviceQuery metadata", async () => {
  const selected = await resolveResultMediaForReply(base({
    serviceQuery: false,
    serviceQuerySource: null,
    priceQuery: true,
    resultMedia,
  }));

  assert.equal(selected?.triggerMode, "price_only");
  assert.equal(selected?.serviceQuerySource, null);
});


test("meta_ad result media is rejected when creative resolves to a different service", async () => {
  const configured = [{
    ...resultMedia[0],
    triggerMode: "service_enquiry",
    sendAfterPrice: undefined,
  }];

  assert.equal(
    await resolveResultMediaForReply(base({
      serviceQuery: true,
      serviceQuerySource: "meta_ad",
      metaAdCreativeService: "骨盆调理",
      priceQuery: false,
      resultMedia: configured,
    })),
    null
  );

  // The same trust boundary applies to legacy price-only sets.
  assert.equal(
    await resolveResultMediaForReply(base({
      serviceQuery: true,
      serviceQuerySource: "meta_ad",
      metaAdCreativeService: "骨盆调理",
      priceQuery: true,
      resultMedia,
    })),
    null
  );
});

test("Before and After uses the configured language version while cooldown covers every image variant", async () => {
  const localized = [{
    ...resultMedia[0],
    items: [{
      imageUrl: "https://example.test/default-result.jpg",
      caption: "Default result caption",
      mediaTranslations: {
        zh: {
          imageUrl: "https://example.test/zh-result.jpg",
          caption: "中文效果参考",
        },
        ms: {
          caption: "Contoh hasil BM",
        },
      },
    }],
  }];

  const checked = [];
  const zh = await resolveResultMediaForReply(base({
    resultMedia: localized,
    language: "zh",
    wasMediaRecentlySent: async (_contactId, imageUrl) => {
      checked.push(imageUrl);
      return false;
    },
  }));
  assert.equal(zh.items[0].imageUrl, "https://example.test/zh-result.jpg");
  assert.equal(zh.items[0].caption, "中文效果参考");
  assert.deepEqual(checked, [
    "https://example.test/default-result.jpg",
    "https://example.test/zh-result.jpg",
  ]);

  const ms = await resolveResultMediaForReply(base({
    resultMedia: localized,
    language: "ms",
  }));
  assert.equal(ms.items[0].imageUrl, "https://example.test/default-result.jpg");
  assert.equal(ms.items[0].caption, "Contoh hasil BM");

  const blocked = await resolveResultMediaForReply(base({
    resultMedia: localized,
    language: "en",
    wasMediaRecentlySent: async (_contactId, imageUrl) =>
      imageUrl === "https://example.test/zh-result.jpg",
  }));
  assert.equal(blocked, null);
});

test("result rotation recognizes a language-specific image as the same configured example", () => {
  const items = [
    {
      imageUrl: "https://example.test/default-1.jpg",
      caption: "one",
      mediaTranslations: {
        zh: { imageUrl: "https://example.test/zh-1.jpg" },
      },
    },
    {
      imageUrl: "https://example.test/default-2.jpg",
      caption: "two",
    },
  ];
  assert.deepEqual(
    rotateAfter(items, "https://example.test/zh-1.jpg"),
    [items[1], items[0]]
  );
});

test("Agnes-style first Click-to-WhatsApp enquiry sends configured 3D proof with verified creative even without model flags", async () => {
  const sent = await resolveResultMediaForReply(base({
    customerText: "Hello! Can I get more info on this?",
    serviceQuery: false,
    serviceQuerySource: null,
    treatment: null,
    priceQuery: false,
    priorCustomerTexts: [],
    metaAdCreativeService: "3D 小颜术",
    resultMedia: [{ ...resultMedia[0], triggerMode: "service_enquiry" }],
  }));
  assert.equal(sent?.service, "3D 小颜术");
  assert.equal(sent?.serviceQuerySource, "meta_ad");
  assert.deepEqual(sent?.items, [resultMedia[0].items[0]]);
});

test("generic enquiries fail closed without a single matching, verified Meta creative", async () => {
  const skipped = [];
  const changes = [
    { metaAdCreativeService: null, treatment: "3D 小颜术" },
    { metaAdCreativeService: "骨盆调理", treatment: "3D 小颜术" },
    { metaAdCreativeService: null, treatment: null },
    { priorCustomerTexts: null, metaAdCreativeService: "3D 小颜术" },
    { resultMedia: [{ ...resultMedia[0], triggerMode: "price_only" }] },
    { resultMedia: [{ ...resultMedia[0], enabled: false }] },
    { flagged: true },
    { needsAttention: true },
    { textSendSucceeded: false },
  ];
  for (const change of changes) {
    const decision = await resolveResultMediaForReply(base({
      customerText: "Hello! Can I get more info on this?",
      serviceQuery: false,
      serviceQuerySource: null,
      priceQuery: false,
      priorCustomerTexts: [],
      metaAdCreativeService: "3D 小颜术",
      resultMedia: [{ ...resultMedia[0], triggerMode: "service_enquiry" }],
      onSkip: (reason) => skipped.push(reason),
      ...change,
    }));
    assert.equal(decision, null, JSON.stringify(change));
  }
  assert.ok(skipped.includes("meta_creative_not_verified_or_conflicts_with_ai"));
  assert.ok(skipped.includes("unsafe_or_unsent_ai_reply"));
});

test("verified contextual ad enquiry respects existing duplicate protection and image language", async () => {
  let checked = 0;
  const decision = await resolveResultMediaForReply(base({
    customerText: "Hello! Can I get more info on this?",
    priorCustomerTexts: [],
    serviceQuery: false,
    treatment: "3D 小颜术",
    priceQuery: false,
    metaAdCreativeService: "3D 小颜术",
    resultMedia: [{ ...resultMedia[0], triggerMode: "service_enquiry" }],
    wasMediaRecentlySent: async () => { checked += 1; return true; },
  }));
  assert.equal(decision, null);
  assert.equal(checked, 1);
});

test("early contextual enquiry after greeting or language choice uses verified Meta proof", async () => {
  for (const priorCustomerTexts of [["Hi"], ["你好"], ["English please"], ["Hi", "English"]]) {
    const selected = await resolveResultMediaForReply(base({
      priorCustomerTexts,
      customerText: "Hello! Can I get more info on this?",
      serviceQuery: false,
      serviceQuerySource: null,
      treatment: null,
      priceQuery: false,
      metaAdCreativeService: "3D 小颜术",
      resultMedia: [{ ...resultMedia[0], triggerMode: "service_enquiry" }],
    }));
    assert.equal(selected?.service, "3D 小颜术", priorCustomerTexts.join(","));
    assert.equal(selected?.serviceQuerySource, "meta_ad");
  }
});

test("contextual Meta fallback is bounded to early nonsubstantive customer turns", async () => {
  for (const priorCustomerTexts of [
    ["How much?"],
    ["Tell me more about 骨盆"],
    ["Hi", "I want 9D"],
    ["Hi", "Thanks", "Hi"],
    ["I'm not interested"],
  ]) {
    const checked = [];
    const result = await resolveResultMediaForReply(base({
      priorCustomerTexts,
      customerText: "Hello! Can I get more info on this?",
      serviceQuery: false,
      serviceQuerySource: null,
      treatment: null,
      priceQuery: false,
      metaAdCreativeService: "3D 小颜术",
      resultMedia: [{ ...resultMedia[0], triggerMode: "service_enquiry" }],
      wasMediaRecentlySent: async () => { checked.push(true); return false; },
    }));
    assert.equal(result, null, JSON.stringify(priorCustomerTexts));
    assert.equal(checked.length, 0, "no media history or provider calls for unrelated conversations");
  }
  assert.equal(isEarlyContextualAdEnquiry({ customerText: "Hi", priorCustomerTexts: ["Hi"] }), false);
  assert.equal(isEarlyContextualAdEnquiry({ customerText: "Can I get more info on this?", priorCustomerTexts: ["Hi"] }), true);
});

test("second-turn contextual enquiry preserves safety, verified-service matching, and duplicate cooldown", async () => {
  const common = {
    priorCustomerTexts: ["Hi"],
    customerText: "Can I get more info on this?",
    serviceQuery: false,
    serviceQuerySource: null,
    priceQuery: false,
    metaAdCreativeService: "3D 小颜术",
    treatment: "3D 小颜术",
    resultMedia: [{ ...resultMedia[0], triggerMode: "service_enquiry" }],
  };
  const mismatch = await resolveResultMediaForReply(base({
    ...common,
    treatment: "骨盆调理",
  }));
  assert.equal(mismatch, null);
  const unsafe = await resolveResultMediaForReply(base({ ...common, needsAttention: true }));
  assert.equal(unsafe, null);
  const duplicate = await resolveResultMediaForReply(base({
    ...common,
    wasMediaRecentlySent: async () => true,
  }));
  assert.equal(duplicate, null);
  const noCreative = await resolveResultMediaForReply(base({
    ...common,
    metaAdCreativeService: null,
  }));
  assert.equal(noCreative, null);
});


test("generic ad wording fails closed without DB-verified prior history, even if the AI says first message", async () => {
  for (const customerText of ["Hello! Can I get more info on this?", "I'm interested", "Tell me more"]) {
    const checked = [];
    const result = await resolveResultMediaForReply(base({
      isFirstMessage: true, // historical/AI guesses must no longer bypass the DB check
      priorCustomerTexts: null,
      customerText,
      serviceQuery: true,
      serviceQuerySource: "meta_ad",
      priceQuery: false,
      metaAdCreativeService: "3D 小颜术",
      resultMedia: [{ ...resultMedia[0], triggerMode: "service_enquiry" }],
      wasMediaRecentlySent: async () => { checked.push(true); return false; },
    }));
    assert.equal(result, null, customerText);
    assert.equal(checked.length, 0);
  }
});

test("established conversations cannot revive old creative when the AI snapshot only shows greetings", async () => {
  // The DB's first-three sentinel rejects long conversations, including those
  // whose last-20-message AI view contains only recent Hi/English customer texts.
  for (const priorCustomerTexts of [
    ["Hi", "English", "Hello"],
    ["Hi", "I wanted 9D", "Hello"],
    ["Hi", "English", "Hi", "Hi"],
  ]) {
    let checked = false;
    const result = await resolveResultMediaForReply(base({
      priorCustomerTexts,
      customerText: "Tell me more",
      serviceQuery: true,
      serviceQuerySource: "meta_ad",
      treatment: "3D 小颜术",
      priceQuery: false,
      metaAdCreativeService: "3D 小颜术",
      resultMedia: [{ ...resultMedia[0], triggerMode: "service_enquiry" }],
      wasMediaRecentlySent: async () => { checked = true; return false; },
    }));
    assert.equal(result, null, JSON.stringify(priorCustomerTexts));
    assert.equal(checked, false);
  }
  assert.equal(isEarlyContextualAdEnquiry({ customerText: "Tell me more", priorCustomerTexts: null }), false);
  assert.equal(isEarlyContextualAdEnquiry({ customerText: "Tell me more", priorCustomerTexts: [] }), true);
  assert.equal(isEarlyContextualAdEnquiry({ customerText: "Tell me more", priorCustomerTexts: ["Hi","English"] }), true);
  assert.equal(isEarlyContextualAdEnquiry({ customerText: "Tell me more", priorCustomerTexts: ["Hi","English","Hi"] }), false);
});


test("non-ad service interest in an established conversation keeps the existing confirmed-treatment path", async () => {
  const sent = await resolveResultMediaForReply(base({
    customerText: "I'm interested",
    priorCustomerTexts: null,
    serviceQuery: true,
    serviceQuerySource: "conversation",
    priceQuery: false,
    treatment: "3D 小颜术",
    metaAdCreativeService: null,
    resultMedia: [{ ...resultMedia[0], triggerMode: "service_enquiry" }],
  }));
  assert.equal(sent?.service, "3D 小颜术");
  assert.equal(sent?.serviceQuerySource, "conversation");
  const rejected = await resolveResultMediaForReply(base({
    customerText: "Hello! Can I get more info on this?",
    priorCustomerTexts: null,
    serviceQuery: true,
    serviceQuerySource: "conversation",
    priceQuery: false,
    treatment: "3D 小颜术",
    resultMedia: [{ ...resultMedia[0], triggerMode: "service_enquiry" }],
  }));
  assert.equal(rejected, null, "vague CTWA text does not independently establish service interest");
});


test("Linkie's 3D price then outcome follow-up sends one verified Before & After, never on price-only", async () => {
  const cfg = [{
    ...resultMedia[0], triggerMode: "service_enquiry", sendAfterPrice: undefined,
    autoSendCount: 1,
  }];
  const rows = [
    { role: "assistant", content: "3D graphic", media_url: "/promo-images/32" },
    { role: "assistant", content: "3D 小颜术：RM488" },
    { role: "user", content: "3D多少钱？" },
  ];
  const context = {
    resultMedia: cfg,
    serviceAliases: [{ alias: "3D", officialService: "3D 小颜术" }],
    customerText: "会好看的吗？",
    priorResultContextRows: rows,
    priceQuery: false, serviceQuery: false, serviceQuerySource: null,
    treatment: null,
  };
  const proof = await resolveResultMediaForReply(base(context));
  assert.equal(proof?.service, "3D 小颜术");
  assert.equal(proof?.serviceQuerySource, "verified_customer_followup");
  assert.equal(proof?.items.length, 1);
  assert.equal(proof.items[0].imageUrl, "https://example.test/3d-1.jpg");

  // The earlier price-only message still prioritizes the 3D promotion.
  const { planResultMediaPacing } = require("../src/utils/resultMediaPacing");
  assert.equal(planResultMediaPacing({
    customerText: "3D多少钱？", promotionCount: 1,
    items: [resultMedia[0].items[0]],
  }).items.length, 0);
  assert.equal(planResultMediaPacing({
    customerText: "会好看的吗？", promotionCount: 0,
    items: proof.items,
  }).items.length, 1);

  // Generic anatomy, thanks, and booking chat never unlock proof.
  for (const message of ["下巴", "OK", "谢谢", "你的地址？", "可以预约吗？", "3D还有优惠吗？"]) {
    const selected = await resolveResultMediaForReply(base({
      ...context, customerText: message,
    }));
    assert.equal(selected, null, "no unsolicited proof for: " + message);
  }
});

test("new conversation results trigger works for 3D, 9D, and pelvic, keeping original modes", async () => {
  const sets = [
    { service: "3D 小颜术", term: "3D", image: "3d" },
    { service: "9D 逆龄抗衰", term: "9D", image: "9d" },
    { service: "骨盆调理", term: "骨盆调理", image: "pelvic" },
  ].map(x => ({
    service: x.service, enabled: true, triggerMode: "service_enquiry",
    autoSendCount: 1,
    items: [{ imageUrl: "https://example.test/" + x.image + ".jpg",
      caption: "Approved visual example" }],
  }));
  for (const [service, name] of [
    ["3D 小颜术", "3D"],
    ["9D 逆龄抗衰", "9D"],
    ["骨盆调理", "骨盆调理"],
  ]) {
    for (const question of ["会好看的吗？", "效果明显吗？", "可以给我看看before after吗？"]) {
      const selected = await resolveResultMediaForReply(base({
        customerText: question,
        priceQuery: false, serviceQuery: false, serviceQuerySource: null,
        treatment: null, resultMedia: sets,
        serviceAliases: [
          { alias: "3D", officialService: "3D 小颜术" },
          { alias: "9D", officialService: "9D 逆龄抗衰" },
        ],
        priorResultContextRows: [
          { role: "assistant", content: "Which area concerns you?" },
          { role: "user", content: name + "想了解" },
        ],
      }));
      assert.equal(selected?.service, service, service + " - " + question);
      assert.equal(selected?.items.length, 1);
    }
  }
  const original = await resolveResultMediaForReply(base({
    resultMedia: sets, customerText: "我想了解3D小颜术",
    serviceQuery: true, serviceQuerySource: "customer_message",
    priceQuery: false,
  }));
  assert.equal(original?.service, "3D 小颜术",
    "new contextual path does not replace existing direct service enquiry");
});

test("contextual results require fresh, unambiguous customer evidence and respect staff takeover", async () => {
  const configured = [{
    ...resultMedia[0], triggerMode: "service_enquiry", sendAfterPrice: undefined,
  }, {
    service: "9D 逆龄抗衰", triggerMode: "service_enquiry", enabled: true,
    autoSendCount: 1, items: [{ imageUrl: "https://example.test/9d.jpg", caption: "9D" }],
  }];
  const customer3d = { role: "user", content: "我想了解3D小颜术" };
  const customer9d = { role: "user", content: "我想了解9D逆龄抗衰" };
  const allowed = {
    priceQuery: false, serviceQuery: false, treatment: null,
    serviceQuerySource: null, customerText: "会好看的吗？",
    resultMedia: configured,
    priorResultContextRows: [{ role: "assistant", content: "Here are details." }, customer3d],
  };
  const negative = [
    null, [],
    [{ role: "assistant", content: "3D is good." }],
    [{ role: "assistant", content: "Model says 3D." }, { role: "user", content: "hi" }],
    [{ role: "assistant", content: "Hello", sent_by_username: "staff" }, customer3d],
    [{ role: "assistant", content: "[Verified STAFF message] Hello" }, customer3d],
    [{ role: "user", content: "不想了" }, customer3d],
    [{ role: "user", content: "我想了解3D和9D" }],
    [{ role: "user", content: "请问营业时间？" }, customer3d],
    [{ role: "user", content: "好的" }, customer3d],
    [{ role: "user", content: "下巴" }, { role: "user", content: "好的" }, customer3d],
    [{ role: "user", content: "9D和3D有什么区别？" }, customer3d],
    [{ role: "user", content: "3D小颜术", media_mime_type: "image/jpeg" }],
  ];
  for (const rows of negative) {
    const selected = await resolveResultMediaForReply(base({
      ...allowed, priorResultContextRows: rows,
    }));
    assert.equal(selected, null, JSON.stringify(rows));
  }
  // The closest distinct named treatment wins, never a stale CRM guess.
  const switched = await resolveResultMediaForReply(base({
    ...allowed, treatment: "3D 小颜术",
    priorResultContextRows: [customer9d, customer3d],
  }));
  assert.equal(switched?.service, "9D 逆龄抗衰");

  const throughOneConcern = await resolveResultMediaForReply(base({
    ...allowed, priorResultContextRows: [
      { role: "user", content: "下巴" },
      { role: "assistant", content: "3D?" },
      customer3d,
    ],
  }));
  assert.equal(throughOneConcern?.service, "3D 小颜术");
});

test("contextual Before & After retains clinical, delivery and 7-day duplicate safeguards", async () => {
  const context = {
    customerText: "会好看的吗？",
    priceQuery: false, serviceQuery: false, treatment: null,
    resultMedia: [{ ...resultMedia[0], triggerMode: "service_enquiry" }],
    priorResultContextRows: [{ role: "user", content: "3D 小颜术" }],
  };
  for (const blocks of [
    { flagged: true }, { bookingReady: true }, { keywordReason: "medical" },
    { needsAttention: true }, { textSendSucceeded: false },
    { hasUnconfirmedMediaDelivery: async () => true },
    { wasMediaRecentlySent: async () => true },
  ]) {
    assert.equal(await resolveResultMediaForReply(base({
      ...context, ...blocks,
    })), null, Object.keys(blocks).join(","));
  }
  assert.equal(await resolveResultMediaForReply(base({
    ...context, customerText: "我产后两周还流血，会好看吗？",
  })), null);
  assert.equal(await resolveResultMediaForReply(base({
    ...context, resultMedia: [{ ...resultMedia[0], triggerMode: "price_only" }],
  })), null, "a price-only image config must not inherit new service-enquiry behavior");
});

test("bounded Neon result context query uses message boundary, contact ID and two-hour limit", async () => {
  const messagesRepo = require("../src/db/messagesRepo");
  const rows = [{ role: "user", content: "3D 小颜术" }];
  const result = await messagesRepo.getRecentResultProofContext(
    12, 1638, async (sql, params) => {
      assert.match(sql, /created_at - INTERVAL '2 hours'/);
      assert.match(sql, /id < \$2/);
      assert.match(sql, /contact_id = \$1/);
      assert.match(sql, /LIMIT 12/);
      assert.deepEqual(params, [12, 1638]);
      return { rows };
    }
  );
  assert.deepEqual(result, rows);
  await assert.rejects(
    () => messagesRepo.getRecentResultProofContext(12, -1),
    /Valid contact/
  );
});

test("conversation fallback is strictly after original Before & After skip, never parallel", async () => {
  const enabled = [{ ...resultMedia[0], triggerMode: "service_enquiry" }];
  const verified = [{ role: "assistant", content: "We discussed 3D." },
    { role: "user", content: "我想了解3D小颜术" }];
  const baseArgs = {
    resultMedia: enabled,
    customerText: "会好看的吗？",
    priceQuery: false,
    serviceQuery: false,
    serviceQuerySource: null,
    treatment: "3D 小颜术",
  };

  let queried = 0;
  let skipCalls = [];
  const fallback = await resolveResultMediaForReply(base({
    ...baseArgs,
    onSkip: (reason) => skipCalls.push(reason),
    loadPriorResultContext: async () => { queried++; return verified; },
  }));
  assert.equal(fallback?.serviceQuerySource, "verified_customer_followup");
  assert.equal(queried, 1, "lookup only after original no_customer_service_enquiry skip");
  assert.deepEqual(skipCalls, [], "intermediate original skip must not be audited when fallback sends");

  queried = 0;
  const normal = await resolveResultMediaForReply(base({
    ...baseArgs,
    customerText: "我想了解3D小颜术",
    serviceQuery: true,
    serviceQuerySource: "customer_message",
    loadPriorResultContext: async () => { queried++; throw Error("Never query for original trigger"); },
  }));
  assert.equal(normal?.serviceQuerySource, "customer_message");
  assert.equal(queried, 0, "original service enquiry takes absolute precedence");

  queried = 0;
  const ad = await resolveResultMediaForReply(base({
    ...baseArgs, treatment: null,
    customerText: "Hello! Can I get more info on this?",
    serviceQuery: false, serviceQuerySource: null,
    priorCustomerTexts: [], metaAdCreativeService: "3D 小颜术",
    loadPriorResultContext: async () => { queried++; return verified; },
  }));
  assert.equal(ad?.serviceQuerySource, "meta_ad");
  assert.equal(queried, 0, "original verified CTWA trigger also takes precedence");

  queried = 0;
  const noContext = [];
  const originalSkip = await resolveResultMediaForReply(base({
    ...baseArgs,
    onSkip: (reason) => noContext.push(reason),
    loadPriorResultContext: async () => { queried++; return []; },
  }));
  assert.equal(originalSkip, null);
  assert.equal(queried, 1);
  assert.deepEqual(noContext, ["no_customer_service_enquiry"],
    "missing evidence retains the exact old skip decision");

  // An explicit result question naming a service is never reinterpreted by
  // stale chat history if the original named-service intent has been skipped.
  queried = 0;
  await resolveResultMediaForReply(base({
    ...baseArgs,
    customerText: "3D 小颜术效果好吗？",
    serviceQuery: false, serviceQuerySource: null,
    loadPriorResultContext: async () => { queried++; return verified; },
  }));
  assert.equal(queried, 0, "a named current-turn service is owned by the original triggers");
});

test("fallback does not run after safety, price priority, opt-outs, duplicates or unavailable delivery", async () => {
  const enabled = [{ ...resultMedia[0], triggerMode: "service_enquiry" }];
  const rows = [{ role: "user", content: "3D 小颜术" }];
  const baseline = {
    customerText: "会好看的吗？", treatment: "3D 小颜术",
    serviceQuery: false, serviceQuerySource: null,
    priceQuery: false, resultMedia: enabled,
  };
  for (const overrides of [
    { flagged: true },
    { bookingReady: true },
    { keywordReason: "urgent" },
    { needsAttention: true },
    { textSendSucceeded: false },
    { customerText: "3D多少钱？" },
    { customerText: "不要再发信息给我，会好看吗？" },
    { resultMedia: [{ ...enabled[0], enabled: false }] },
    { resultMedia: [{ ...enabled[0], triggerMode: "off" }] },
    { resultMedia: [{ ...enabled[0], triggerMode: "price_only" }] },
  ]) {
    let loads = 0;
    const selected = await resolveResultMediaForReply(base({
      ...baseline, ...overrides,
      loadPriorResultContext: async () => { loads++; return rows; },
    }));
    assert.equal(selected, null, JSON.stringify(overrides));
    assert.equal(loads, 0, "never query fallback on a guarded/price-only/off path");
  }

  for (const guard of [
    { wasMediaRecentlySent: async () => true },
    { hasUnconfirmedMediaDelivery: async () => true },
    { getMostRecentlySentMediaUrl: null },
  ]) {
    let loads = 0;
    const selected = await resolveResultMediaForReply(base({
      ...baseline, ...guard,
      loadPriorResultContext: async () => { loads++; return rows; },
    }));
    assert.equal(selected, null);
    assert.equal(loads, 1,
      "the original skip is recovered once; existing media-history safety must reject the send");
  }
});

test("context fallback does not use the DB when old trigger already passed its duplicate gate", async () => {
  // A direct service enquiry is accepted by the original trigger, even if
  // the duplicate gate later skips it. The new fallback must not retry it.
  let reads = 0;
  const reasons = [];
  const selected = await resolveResultMediaForReply(base({
    customerText: "我想了解3D小颜术", priceQuery: false,
    resultMedia: [{ ...resultMedia[0], triggerMode: "service_enquiry" }],
    serviceQuery: true, serviceQuerySource: "customer_message",
    wasMediaRecentlySent: async () => true,
    onSkip: (reason) => reasons.push(reason),
    loadPriorResultContext: async () => { reads++; return [{role:"user",content:"9D逆龄抗衰"}]; },
  }));
  assert.equal(selected, null);
  assert.equal(reads, 0);
  assert.deepEqual(reasons, ["result_media_recently_sent"]);
});


test("explicit result photo request survives future promotional consent without current pricing flags",async()=>{
 const selected=await resolveResultMediaForReply(base({
   customerText:"3D 小颜术可以看效果图吗？以后有优惠发我看看",
   priceQuery:false,packageQuery:false,serviceQuery:false,treatment:null,
   resultMedia:[{...resultMedia[0],triggerMode:"service_enquiry",sendAfterPrice:undefined}],
 }));
 assert.equal(selected?.service,"3D 小颜术");
 assert.equal(selected?.items.length,1);
});
