const test = require("node:test");
const assert = require("node:assert/strict");
const config = require("../src/config/clinicConfig");
const { buildFollowUpPrompt } = require("../src/utils/systemPrompt");

test("AI follow-up prompt keeps the decision contract while using compact business context", () => {
  const prompt = buildFollowUpPrompt({
    channel: "whatsapp",
    followUpContext: {
      stepNumber: 2,
      treatmentInterest: "3D 小颜术",
      stageName: "Warm",
      instruction: "Keep it low pressure.",
      previousFollowUps: ["Earlier follow-up"],
    },
  });

  assert.match(prompt, /CURRENT FOLLOW-UP BUSINESS CONTEXT:/);
  assert.match(prompt, /FOLLOW-UP STEP:/);
  assert.match(prompt, /Step: 2/);
  assert.match(prompt, /Before & After photos.*NOT by themselves.*redundant/);
  assert.match(prompt, /Do not skip just because several initial messages/);
  assert.match(prompt, /Current relevant promotion:/);
  assert.match(prompt, /PROMOTION AUTHORITY:/);
  assert.match(prompt, /send \| skip \| stop_sequence \| human_review/);
  assert.match(prompt, /Use "stop_sequence" when the customer explicitly declined/);
  assert.match(prompt, /Never return "skip" for explicit stop conditions/);
  assert.match(prompt, /Keep it low pressure\./);
  assert.match(prompt, /Earlier follow-up/);
  assert.match(prompt, /Messages labeled STAFF were manually sent/i);
  assert.match(
    prompt,
    /unconfigured STAFF promotion alone is not a reason for human review/i
  );
  assert.match(
    prompt,
    /customer asks to confirm that offer's current validity or missing terms.*human_review/is
  );
  assert.doesNotMatch(prompt, /Current FAQs:/);
  assert.doesNotMatch(prompt, /CURRENT SOP \/ SALES GUIDANCE:/);
});

test("AI follow-up prompt includes only the relevant service and matching promotion details", () => {
  const original = {
    services: config.services,
    serviceAliases: config.serviceAliases,
    promotions: config.promotions,
    faqs: config.faqs,
    sop: config.sop,
    closingPlaybook: config.closingPlaybook,
  };

  try {
    config.services = [
      {
        name: "Pelvic Care",
        description: "PELVIC_ONLY_DETAILS",
        priceRange: "RM388",
        duration: "60 minutes",
      },
      {
        name: "Face Lift",
        description: "UNRELATED_FACE_DETAILS",
        priceRange: "RM999",
        duration: "90 minutes",
      },
    ];
    config.serviceAliases = [
      { alias: "骨盆调理", officialService: "Pelvic Care" },
      { alias: "小颜", officialService: "Face Lift" },
    ];
    config.promotions = [
      {
        name: "Pelvic Promo",
        linkedService: "Pelvic Care",
        caption: "PELVIC_PROMO_DETAILS",
        packages: [{ name: "Package A", caption: "PELVIC_PACKAGE_DETAILS" }],
      },
      {
        name: "Face Promo",
        linkedService: "Face Lift",
        caption: "UNRELATED_FACE_PROMO",
      },
    ];
    config.faqs = [{ q: "FAQ_SENTINEL", a: "FAQ_BULK_SHOULD_NOT_APPEAR" }];
    config.sop = [
      "Pelvic Care:",
      "RELEVANT_PELVIC_SOP_GUIDANCE",
      "",
      "Face Lift:",
      "UNRELATED_FACE_SOP_GUIDANCE",
    ].join("\n");
    config.closingPlaybook = [
      "Pelvic Care:",
      "RELEVANT_PELVIC_CLOSING_GUIDANCE",
      "",
      "Face Lift:",
      "UNRELATED_FACE_CLOSING_GUIDANCE",
    ].join("\n");

    const prompt = buildFollowUpPrompt({
      channel: "whatsapp",
      followUpContext: {
        stepNumber: 1,
        treatmentInterest: "骨盆调理",
      },
    });

    assert.match(prompt, /PELVIC_ONLY_DETAILS/);
    assert.match(prompt, /骨盆调理.*Pelvic Care/);
    assert.match(prompt, /PELVIC_PROMO_DETAILS/);
    assert.match(prompt, /PELVIC_PACKAGE_DETAILS/);
    assert.doesNotMatch(prompt, /UNRELATED_FACE_DETAILS/);
    assert.doesNotMatch(prompt, /UNRELATED_FACE_PROMO/);
    assert.doesNotMatch(prompt, /FAQ_SENTINEL/);
    assert.match(prompt, /RELEVANT_PELVIC_SOP_GUIDANCE/);
    assert.match(prompt, /RELEVANT_PELVIC_CLOSING_GUIDANCE/);
    assert.doesNotMatch(prompt, /UNRELATED_FACE_SOP_GUIDANCE/);
    assert.doesNotMatch(prompt, /UNRELATED_FACE_CLOSING_GUIDANCE/);
  } finally {
    Object.assign(config, original);
  }
});

test("follow-up prompt preserves two recently discussed services without choosing a promotion", () => {
  const original = {
    services: config.services,
    serviceAliases: config.serviceAliases,
    promotions: config.promotions,
    sop: config.sop,
    closingPlaybook: config.closingPlaybook,
  };

  try {
    config.services = [
      {
        name: "3D 小颜术",
        description: "3D focuses on face shape and contour.",
        priceRange: "RM488",
        duration: "90 minutes",
      },
      {
        name: "9D 逆龄抗衰",
        description: "9D focuses on laxity and ageing concerns.",
        priceRange: "RM588",
        duration: "90 minutes",
      },
      {
        name: "骨盆调理",
        description: "UNRELATED_PELVIC_DETAILS",
        priceRange: "RM388",
        duration: "60 minutes",
      },
    ];
    config.serviceAliases = [
      { alias: "3D", officialService: "3D 小颜术" },
      { alias: "9D", officialService: "9D 逆龄抗衰" },
    ];
    config.promotions = [
      { name: "3D Promo", linkedService: "3D 小颜术", caption: "SHOULD_NOT_PICK_3D_PROMO" },
      { name: "9D Promo", linkedService: "9D 逆龄抗衰", caption: "SHOULD_NOT_PICK_9D_PROMO" },
    ];
    config.sop = [
      "3D 小颜术:",
      "3D_RELEVANT_GUIDANCE",
      "",
      "9D 逆龄抗衰:",
      "9D_RELEVANT_GUIDANCE",
    ].join("\n");
    config.closingPlaybook = "Keep comparisons low pressure and ask what the customer wants to improve first.";

    const prompt = buildFollowUpPrompt({
      channel: "whatsapp",
      followUpContext: {
        recentServiceNames: ["3D 小颜术", "9D 逆龄抗衰"],
      },
    });

    assert.match(prompt, /3D focuses on face shape and contour/);
    assert.match(prompt, /9D focuses on laxity and ageing concerns/);
    assert.match(prompt, /3D_RELEVANT_GUIDANCE/);
    assert.match(prompt, /9D_RELEVANT_GUIDANCE/);
    assert.doesNotMatch(prompt, /UNRELATED_PELVIC_DETAILS/);
    assert.match(prompt, /Multiple services are being compared/);
    assert.doesNotMatch(prompt, /SHOULD_NOT_PICK_3D_PROMO/);
    assert.doesNotMatch(prompt, /SHOULD_NOT_PICK_9D_PROMO/);
  } finally {
    Object.assign(config, original);
  }
});

test("compact sales guidance keeps a relevant service section even inside one long SOP block", () => {
  const original = {
    services: config.services,
    serviceAliases: config.serviceAliases,
    sop: config.sop,
    closingPlaybook: config.closingPlaybook,
  };

  try {
    config.services = [{
      name: "Pelvic Care",
      description: "Pelvic service",
      priceRange: "RM388",
      duration: "60 minutes",
    }];
    config.serviceAliases = [{ alias: "骨盆调理", officialService: "Pelvic Care" }];
    config.sop = `${"UNRELATED_PREFIX ".repeat(180)} Pelvic Care RELEVANT_LATE_SOP_GUIDANCE keep the 1-to-1 assessment wording.`;
    config.closingPlaybook = "General low-pressure sales flow.";

    const prompt = buildFollowUpPrompt({
      channel: "whatsapp",
      followUpContext: {
        treatmentInterest: "骨盆调理",
      },
    });

    assert.match(prompt, /RELEVANT_LATE_SOP_GUIDANCE/);
    assert.match(prompt, /1-to-1 assessment wording/);
  } finally {
    Object.assign(config, original);
  }
});

test("follow-up prompt only includes branch and hours detail when scheduling is relevant", () => {
  const original = {
    branches: config.branches,
    hours: config.hours,
  };

  try {
    config.branches = [
      { name: "PJ", address: "SCHEDULING_ADDRESS_SENTINEL" },
    ];
    config.hours = {
      general: "SCHEDULING_HOURS_SENTINEL",
      closed: "Monday closed",
    };

    const compact = buildFollowUpPrompt({
      channel: "whatsapp",
      followUpContext: {
        treatmentInterest: "Unknown service",
        includeSchedulingContext: false,
      },
    });
    assert.doesNotMatch(compact, /SCHEDULING_ADDRESS_SENTINEL/);
    assert.doesNotMatch(compact, /SCHEDULING_HOURS_SENTINEL/);

    const scheduling = buildFollowUpPrompt({
      channel: "whatsapp",
      followUpContext: {
        treatmentInterest: "Unknown service",
        includeSchedulingContext: true,
      },
    });
    assert.match(scheduling, /SCHEDULING_ADDRESS_SENTINEL/);
    assert.match(scheduling, /SCHEDULING_HOURS_SENTINEL/);
  } finally {
    Object.assign(config, original);
  }
});


test("follow-up conversion prompt carries customer context and moves booking forward", () => {
  const prompt = buildFollowUpPrompt({
    channel: "whatsapp",
    followUpContext: {
      stepNumber: 3,
      treatmentInterest: "骨盆调理",
      stageName: "Interested",
      instruction: "Ask for an actionable date or time, without pressure.",
    },
  });
  assert.match(prompt, /do NOT ask which service they want again/);
  assert.match(prompt, /pricing, number of sessions, recovery, process, location, or how to book/);
  assert.match(prompt, /an unsolicited follow-up must NEVER quote a price when assessment-first is enabled/);
  assert.match(prompt, /Ask at most one easy question/);
  assert.match(prompt, /If the customer already answered 'weekday', 'weekend'/);
  assert.match(prompt, /advance to the missing date or time/);
  assert.match(prompt, /never promise a confirmed slot/);
  assert.match(prompt, /paid First Trial or full treatment/);
  assert.match(prompt, /a customer living far from PJ, politely thanking us, or being unavailable now is not by itself a request to stop/);
  assert.match(prompt, /Ask for an actionable date or time, without pressure/);
});

test("follow-up uses recent customer service context rather than hiding it behind a stale CRM service", () => {
  const original = { services:config.services, serviceAliases:config.serviceAliases,
    promotions:config.promotions, automatedFollowUp:config.automatedFollowUp };
  try {
    config.services = [
      {name:"Pelvic Care",description:"PELVIC_CURRENT_FACT",priceRange:"PELVIC_PRICE_SENTINEL",duration:"60 minutes"},
      {name:"Face Lift",description:"FACE_CURRENT_FACT",priceRange:"FACE_PRICE_SENTINEL",duration:"90 minutes"},
      {name:"Unrelated Care",description:"UNRELATED_FACT",priceRange:"OTHER_PRICE_SENTINEL"},
    ];
    config.serviceAliases = [];
    config.promotions = [
      {name:"PELVIC_OFFER_SENTINEL",linkedService:"Pelvic Care",caption:"RM388"},
      {name:"FACE_OFFER_SENTINEL",linkedService:"Face Lift",caption:"RM488"},
    ];
    config.automatedFollowUp = {assessmentFirstPricingEnabled:true};
    const prompt = buildFollowUpPrompt({followUpContext:{
      treatmentInterest:"Pelvic Care", recentServiceNames:["Face Lift"], stepNumber:2,
    }});
    assert.match(prompt,/PELVIC_CURRENT_FACT/u);
    assert.match(prompt,/FACE_CURRENT_FACT/u);
    assert.ok(prompt.indexOf("FACE_CURRENT_FACT") < prompt.indexOf("PELVIC_CURRENT_FACT"));
    assert.doesNotMatch(prompt,/UNRELATED_FACT|PELVIC_PRICE_SENTINEL|FACE_PRICE_SENTINEL|OTHER_PRICE_SENTINEL/u);
    assert.doesNotMatch(prompt,/PELVIC_OFFER_SENTINEL|FACE_OFFER_SENTINEL/u);
    assert.match(prompt,/Recent customer and authenticated staff conversation takes priority/u);
    const same = buildFollowUpPrompt({followUpContext:{
      treatmentInterest:"Pelvic Care", recentServiceNames:["Pelvic Care"], stepNumber:1,
    }});
    assert.match(same,/PELVIC_CURRENT_FACT/u);
    assert.doesNotMatch(same,/FACE_CURRENT_FACT|PELVIC_PRICE_SENTINEL/u);
    config.automatedFollowUp = {assessmentFirstPricingEnabled:false};
    const nonAssessment = buildFollowUpPrompt({followUpContext:{treatmentInterest:"Pelvic Care"}});
    assert.match(nonAssessment,/PELVIC_PRICE_SENTINEL/u);
  } finally {
    Object.assign(config,original);
  }
});

test("verified staff treatment and media remain in prompt despite two old topics and long instruction", () => {
  const old = {services:config.services,serviceAliases:config.serviceAliases,promotions:config.promotions};
  try {
    config.services = [
      {name:"Pelvic Care",description:"VERIFIED_PELVIC"},
      {name:"Face Lift",description:"RECENT_FACE"},
      {name:"Other Care",description:"STALE_OTHER"},
    ];
    config.serviceAliases = [];
    config.promotions = [];
    const prompt=buildFollowUpPrompt({followUpContext:{
      treatmentInterest:"Other Care",recentServiceNames:["Face Lift","Other Care"],
      verifiedTreatment:"Pelvic Care",staffDiscussedTreatment:true,
      mediaTreatment:"Pelvic Care",mediaAttached:true,instruction:"X".repeat(1200),
    }});
    assert.match(prompt,/VERIFIED_PELVIC/u);
    assert.match(prompt,/RECENT_FACE/u);
    assert.doesNotMatch(prompt,/STALE_OTHER/u);
    assert.match(prompt,/Verified current discussion: Pelvic Care \(staff recommended it/u);
    assert.match(prompt,/Configured attachment treatment: Pelvic Care/u);
    const reset=buildFollowUpPrompt({followUpContext:{
      treatmentInterest:"Other Care",recentServiceNames:["Face Lift","Other Care"],
      verifiedTreatment:"Pelvic Care",restrictTreatmentContext:true,instruction:"X".repeat(1200),
    }});
    assert.match(reset,/Earlier conversation is available only for clinical safety/u);
    assert.match(reset,/VERIFIED_PELVIC/u);
    assert.doesNotMatch(reset,/RECENT_FACE|STALE_OTHER/u);
  } finally {Object.assign(config,old);}
});
