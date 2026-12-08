const test = require("node:test");
const assert = require("node:assert/strict");
const aiService = require("../src/services/aiService");
const config = require("../src/config/clinicConfig");
const {
  generatePersonalizedFollowUp,
  isSubstantiallySimilar,
  repeatsSchedulingNudge,
  isSchedulingNudge,
  unansweredAssistantMessages,
  followUpCopyViolation,
  hasUnsafeClinicalFollowUpClaim,
  needsSchedulingContext,
  previousFollowUps,
  recentConfiguredServiceNames,
  scopePackageSelectionConversation,
  selectPromotionPackageForFollowUp,
  shouldSuppressStaffPromotionHumanReview,
  similarity,
  trimConversation,
} = require("../src/services/followUpAiService");

const originalGetReplyWithEnv = aiService.getReplyWithEnv;

test.afterEach(() => {
  aiService.getReplyWithEnv = originalGetReplyWithEnv;
});

test("follow-up context keeps the newest bounded conversation in chronological order", () => {
  const input = Array.from({ length: 25 }, (_, index) => ({
    role: index % 2 ? "assistant" : "user",
    content: `message-${index}`,
  }));
  const trimmed = trimConversation(input, { maxMessages: 5, maxChars: 500 });
  assert.deepEqual(trimmed.map((item) => item.content), [
    "message-20",
    "message-21",
    "message-22",
    "message-23",
    "message-24",
  ]);
});


test("default follow-up context is compact and preserves an explicit anchor", () => {
  const input = Array.from({ length: 18 }, (_, index) => ({
    id: index + 1,
    role: index % 2 ? "assistant" : "user",
    content: `message-${index}-${"x".repeat(700)}`,
  }));
  const trimmed = trimConversation(input, { preserveMessageIds: [2] });

  assert.ok(trimmed.length <= 10);
  assert.ok(trimmed.reduce((total, item) => total + item.content.length, 0) <= 6_000);
  assert.ok(trimmed.some((item) => item.id === 2), "follow-up anchor should be preserved");
  assert.ok(trimmed.some((item) => item.id === 17), "latest customer message should be preserved");
  assert.ok(trimmed.some((item) => item.id === 15), "previous customer turn should be preserved");
});

test("booking, branch and timing language enables scheduling context", () => {
  assert.equal(
    needsSchedulingContext([{ role: "user", content: "Saturday 3pm can book吗？" }]),
    true
  );
  assert.equal(
    needsSchedulingContext([{ role: "user", content: "我主要想改善小腹凸" }]),
    false
  );
  assert.equal(
    needsSchedulingContext([], { branchName: "PJ" }),
    true
  );
  assert.equal(
    needsSchedulingContext([], { appointmentStatus: "none" }),
    false
  );
  assert.equal(
    needsSchedulingContext([], { appointmentStatus: "reschedule" }),
    true
  );
});

test("recent service hints preserve a two-service comparison when CRM interest is unset", () => {
  const original = {
    services: config.services,
    serviceAliases: config.serviceAliases,
  };

  try {
    config.services = [
      { name: "3D 小颜术" },
      { name: "9D 逆龄抗衰" },
      { name: "骨盆调理" },
    ];
    config.serviceAliases = [
      { alias: "3D", officialService: "3D 小颜术" },
      { alias: "9D", officialService: "9D 逆龄抗衰" },
      { alias: "A", officialService: "骨盆调理" },
    ];

    const names = recentConfiguredServiceNames([
      { role: "assistant", content: "我们也有骨盆调理。" },
      { role: "user", content: "3D跟9D有什么不同？" },
      { role: "assistant", content: "主要看你比较在意脸型还是松弛。" },
    ]);

    assert.deepEqual(names, ["3D 小颜术", "9D 逆龄抗衰"]);
    assert.deepEqual(
      recentConfiguredServiceNames([{ role: "user", content: "I have a question" }]),
      [],
      "single-letter alias A must not match ordinary English text"
    );
  } finally {
    Object.assign(config, original);
  }
});

test("similarity catches near-duplicate Chinese follow-ups", () => {
  const first = "嗨～想跟进一下你刚才问的大小脸问题 😊";
  const second = "嗨 想再跟进一下你刚才问的大小脸问题";
  assert.ok(similarity(first, second) >= 0.72);
  assert.equal(isSubstantiallySimilar(second, [first]), true);
});

test("different useful follow-up angles are not treated as duplicates", () => {
  assert.equal(
    isSubstantiallySimilar(
      "如果你主要在意正面左右不对称，中医师可以先帮你做1对1评估+体验。",
      ["刚才有发你3D小颜术的体验价，有价格方面的问题都可以问我。"]
    ),
    false
  );
});


test("previous automated follow-ups are scoped to the current conversation anchor", () => {
  const messages = [
    {
      role: "assistant",
      content: "Old sequence follow-up",
      is_automated_follow_up: true,
      automated_follow_up_for_message_id: 10,
    },
    {
      role: "assistant",
      content: "Current sequence follow-up",
      is_automated_follow_up: true,
      automated_follow_up_for_message_id: 20,
    },
  ];

  assert.deepEqual(previousFollowUps(messages, 20), ["Current sequence follow-up"]);
});


test("later AI follow-ups also reject repetition of the original normal reply", async () => {
  let calls = 0;
  aiService.getReplyWithEnv = async () => {
    calls += 1;
    return JSON.stringify(
      calls === 1
        ? {
            action: "send",
            message: "If you want, I can help you arrange the assessment.",
            reason: "Continue the conversation.",
            topic: "Consultation",
          }
        : {
            action: "send",
            message: "Would you like me to explain what happens during the assessment first?",
            reason: "Use a different useful angle.",
            topic: "Consultation",
          }
    );
  };

  const result = await generatePersonalizedFollowUp({
    conversation: [
      { id: 19, role: "user", content: "I am still considering." },
      {
        id: 20,
        role: "assistant",
        content: "If you want, I can help you arrange the assessment.",
        is_automated_follow_up: false,
      },
      {
        id: 21,
        role: "assistant",
        content: "No rush, you can ask me anything about the treatment.",
        is_automated_follow_up: true,
        automated_follow_up_for_message_id: 20,
      },
    ],
    triggerMessageId: 20,
    stepNumber: 2,
    channel: "whatsapp",
  });

  assert.equal(calls, 2);
  assert.equal(
    result.message,
    "Would you like me to explain what happens during the assessment first?"
  );
});

test("deterministic guard suppresses only promotion-config-only review after a staff promo", () => {
  const conversation = [
    { id: 30, role: "user", content: "骨盆调理多少钱？" },
    {
      id: 31,
      role: "assistant",
      content: "本月限时优惠 - 骨盆护理 🔥 RM100 优惠券限时领取（只限100位）",
      sent_by_username: "admin",
      is_automated_follow_up: false,
    },
  ];

  assert.equal(
    shouldSuppressStaffPromotionHumanReview({
      conversation,
      triggerMessageId: 31,
      decision: {
        action: "human_review",
        reason:
          "Staff sent an unconfigured promotional voucher (RM100 优惠券) not found in active promotions, requiring staff review.",
      },
    }),
    true
  );

  assert.equal(
    shouldSuppressStaffPromotionHumanReview({
      conversation,
      triggerMessageId: 31,
      decision: {
        action: "human_review",
        reason:
          "Customer asked whether the RM100 voucher is still valid, but it is not configured in active promotions.",
      },
    }),
    false
  );

  assert.equal(
    shouldSuppressStaffPromotionHumanReview({
      conversation,
      triggerMessageId: 31,
      decision: {
        action: "human_review",
        reason:
          "Customer mentioned pregnancy and treatment suitability requires medical review.",
      },
    }),
    false
  );

  assert.equal(
    shouldSuppressStaffPromotionHumanReview({
      conversation: [
        { id: 30, role: "user", content: "骨盆调理多少钱？" },
        {
          id: 31,
          role: "assistant",
          content: "RM100 优惠券限时领取",
          sent_by_username: null,
          is_automated_follow_up: false,
        },
      ],
      triggerMessageId: 31,
      decision: {
        action: "human_review",
        reason:
          "Unconfigured voucher is not found in active promotions.",
      },
    }),
    false
  );
});

test("manual staff promotion messages are labeled STAFF in AI follow-up context", async () => {
  let received = null;
  aiService.getReplyWithEnv = async (messages, options) => {
    received = { messages, options };
    return JSON.stringify({
      action: "send",
      message: "想问下你刚刚有看到我们发给你的优惠吗？",
      reason: "Continue neutrally from the staff-sent offer.",
      topic: "Pelvic Care",
    });
  };

  const result = await generatePersonalizedFollowUp({
    conversation: [
      { id: 30, role: "user", content: "骨盆调理多少钱？" },
      {
        id: 31,
        role: "assistant",
        content: "本月限时优惠 - 骨盆护理 🔥 RM100 优惠券限时领取（只限100位）",
        sent_by_username: "admin",
        is_automated_follow_up: false,
      },
    ],
    triggerMessageId: 31,
    stepNumber: 1,
    channel: "whatsapp",
  });

  assert.equal(result.action, "send");
  assert.match(
    received.messages[0].content,
    /STAFF: 本月限时优惠 - 骨盆护理 🔥 RM100 优惠券限时领取（只限100位）/
  );
  assert.equal(received.options.surface, "follow_up");
});

test("promotion package selector skips AI when the latest customer message explicitly names one package", async () => {
  let calls = 0;
  aiService.getReplyWithEnv = async () => {
    calls += 1;
    throw new Error("AI should not be called for an explicit package choice");
  };

  const selected = await selectPromotionPackageForFollowUp({
    conversation: [
      { role: "user", content: "骨盆配套有什么选择？" },
      { role: "assistant", content: "We have Package A and Package B." },
      { role: "user", content: "Package A" },
    ],
    serviceName: "Pelvic Care",
    packages: [
      { name: "Package A", title: "Premium package", aliases: ["A配套"], caption: "A" },
      { name: "Package B", title: "Women's package", aliases: ["B配套"], caption: "B" },
    ],
    channel: "whatsapp",
  });

  assert.equal(selected, "Package A");
  assert.equal(calls, 0);
});

test("promotion package selector does not shortcut a negated package mention", async () => {
  let calls = 0;
  aiService.getReplyWithEnv = async () => {
    calls += 1;
    return JSON.stringify({
      action: "skip",
      message: "",
      reason: "Customer rejected that package.",
      topic: "",
    });
  };

  const selected = await selectPromotionPackageForFollowUp({
    conversation: [{ role: "user", content: "I don't want Package A" }],
    serviceName: "Pelvic Care",
    packages: [
      { name: "Package A", aliases: ["A配套"], caption: "A" },
      { name: "Package B", aliases: ["B配套"], caption: "B" },
    ],
  });

  assert.equal(selected, null);
  assert.equal(calls, 1);
});

test("promotion package selector keeps ambiguous multi-package messages on the AI path", async () => {
  let calls = 0;
  aiService.getReplyWithEnv = async () => {
    calls += 1;
    return JSON.stringify({
      action: "skip",
      message: "",
      reason: "Customer is comparing more than one package.",
      topic: "",
    });
  };

  const selected = await selectPromotionPackageForFollowUp({
    conversation: [{ role: "user", content: "Can you compare Package A and Package B?" }],
    serviceName: "Pelvic Care",
    packages: [
      { name: "Package A", caption: "A" },
      { name: "Package B", caption: "B" },
    ],
  });

  assert.equal(selected, null);
  assert.equal(calls, 1);
});

test("promotion package selector uses customer messages only and returns an exact configured package key", async () => {
  let received = null;
  aiService.getReplyWithEnv = async (messages, options) => {
    received = { messages, options };
    return JSON.stringify({
      action: "send",
      message: "Package A",
      reason: "Customer specifically wants the meridian massage inclusion.",
      topic: "Package A",
    });
  };

  const selected = await selectPromotionPackageForFollowUp({
    conversation: [
      { role: "user", content: "我比较想要有经络按摩的配套" },
      { role: "assistant", content: "Package B is the last package I mentioned." },
    ],
    serviceName: "Pelvic Care",
    packages: [
      {
        name: "Package A",
        title: "Premium package",
        aliases: ["A配套"],
        caption: "Includes 经络穴位按摩",
        followUpMessage: "SECRET RM388",
      },
      {
        name: "Package B",
        title: "Women's package",
        aliases: ["B配套"],
        caption: "Includes 子宫护理",
        followUpMessage: "SECRET RM288",
      },
    ],
    channel: "whatsapp",
  });

  assert.equal(selected, "Package A");
  assert.match(received.messages[0].content, /我比较想要有经络按摩的配套/);
  assert.doesNotMatch(received.messages[0].content, /Package B is the last package/);
  assert.equal(received.options.surface, "follow_up");
  assert.equal(
    Object.prototype.hasOwnProperty.call(
      received.options.followUpContext.packageSelection.packages[0],
      "followUpMessage"
    ),
    false
  );
});

test("promotion package selector fails closed when the model does not return one exact canonical package", async () => {
  aiService.getReplyWithEnv = async () =>
    JSON.stringify({
      action: "send",
      message: "A配套",
      reason: "Alias instead of canonical package name.",
      topic: "A配套",
    });

  const selected = await selectPromotionPackageForFollowUp({
    conversation: [{ role: "user", content: "骨盆配套多少钱？" }],
    serviceName: "Pelvic Care",
    packages: [
      { name: "Package A", aliases: ["A配套"], caption: "A" },
      { name: "Package B", aliases: ["B配套"], caption: "B" },
    ],
  });

  assert.equal(selected, null);
});

test("promotion package selector skips AI entirely without customer evidence", async () => {
  let calls = 0;
  aiService.getReplyWithEnv = async () => {
    calls += 1;
    return "";
  };

  const selected = await selectPromotionPackageForFollowUp({
    conversation: [{ role: "assistant", content: "Package A and Package B" }],
    serviceName: "Pelvic Care",
    packages: [
      { name: "Package A", caption: "A" },
      { name: "Package B", caption: "B" },
    ],
  });

  assert.equal(selected, null);
  assert.equal(calls, 0);
});


test("package selection context excludes old follow-up cycles and messages outside the recent session", () => {
  const messages = [
    {
      id: 1,
      role: "user",
      content: "以前我比较想要 Package A",
      created_at: "2026-10-01T02:00:00.000Z",
    },
    {
      id: 2,
      role: "assistant",
      content: "Old automated follow-up",
      is_automated_follow_up: true,
      created_at: "2026-10-01T04:00:00.000Z",
    },
    {
      id: 3,
      role: "user",
      content: "骨盆调理多少钱？",
      created_at: "2026-10-05T02:00:00.000Z",
    },
    {
      id: 4,
      role: "assistant",
      content: "Package A / Package B",
      created_at: "2026-10-05T02:01:00.000Z",
    },
  ];

  const scoped = scopePackageSelectionConversation(messages, 4);
  assert.deepEqual(scoped.map((message) => message.id), [3, 4]);
});

test("single Neutro branch regenerates invented branch choice and retains useful invitation", async (t) => {
  const previous = config.branches;
  config.branches = [{ name:"Petaling Jaya" }];
  t.after(() => { config.branches = previous; });
  const drafts = [
    { action:"send", message:"你想去我们哪一间分行？", reason:"Invite",topic:"Body care" },
    { action:"send", message:"我们只有 PJ 一家店 😊 你星期六方便来做体态评估吗？", reason:"Invite",topic:"Body care" },
  ];
  let calls = 0;
  let secondInstruction = "";
  aiService.getReplyWithEnv = async (_, options) => {
    if(calls===1) secondInstruction=options.followUpContext.avoidMessage;
    return JSON.stringify(drafts[calls++]);
  };
  const result=await generatePersonalizedFollowUp({
    conversation:[{id:11,role:"user",content:"想了解骨盆调理"}],
    triggerMessageId:11,stepNumber:3,treatmentInterest:"骨盆调理",
    channel:"whatsapp",
  });
  assert.equal(calls,2);
  assert.match(secondInstruction,/only one branch/);
  assert.equal(result.action,"send");
  assert.match(result.message,/PJ 一家店/);
});

test("single branch skips after two invalid Malay branch-choice drafts, without sending", async(t)=>{
  const previous = config.branches;
  config.branches = [{ name:"Petaling Jaya" }];
  t.after(() => { config.branches = previous; });
  let calls=0;
  aiService.getReplyWithEnv = async () => {
    calls+=1;
    return JSON.stringify({action:"send",message:"Cawangan mana yang sesuai untuk awak?",
      topic:"Assessment",reason:"Ask location"});
  };
  const result=await generatePersonalizedFollowUp({
    conversation:[{id:11,role:"user",content:"Boleh tahu rawatan pelvis?"}],
    triggerMessageId:11,stepNumber:3,
  });
  assert.equal(calls,2);
  assert.equal(result.action,"skip");
  assert.equal(result.reason,"single_branch_invalid_location_choice");
});

test("single branch allows a normal English address question without regeneration",async(t)=>{
  const previous=config.branches;
  config.branches=[{name:"Petaling Jaya"}];
  t.after(()=>{config.branches=previous;});
  let calls=0;
  aiService.getReplyWithEnv=async()=>{
    calls+=1;
    return JSON.stringify({action:"send",message:"Would Saturday at our PJ clinic suit you?",
      reason:"Offer an assessment",topic:"Pelvic care"});
  };
  const result=await generatePersonalizedFollowUp({
    conversation:[{id:11,role:"user",content:"Where is your clinic?"}],
    triggerMessageId:11,stepNumber:3,
  });
  assert.equal(result.action,"send");
  assert.equal(calls,1);
});


test("repeat availability question after unanswered follow-up is regenerated or skipped", async () => {
  const previousQuestion = "如果你想来做脸部评估，这几天平日还是周末比较方便？";
  const repeated = "Hi～这周哪一天方便过来 PJ 看看呢？";
  assert.equal(repeatsSchedulingNudge(repeated, [previousQuestion]), true);
  assert.equal(repeatsSchedulingNudge("护理后有任何疑问都可以问我 😊", [previousQuestion]), false);
  assert.equal(repeatsSchedulingNudge(repeated, ["这是3D的护理过程说明"]), false);

  let calls = 0;
  aiService.getReplyWithEnv = async () => {
    calls++;
    return JSON.stringify({ action: "send", message: repeated, topic: "3D 小颜术" });
  };
  const convo = [
    { id: 11, role: "user", content: "Hi～想了解 3D 小颜术" },
    { id: 12, role: "assistant", content: previousQuestion,
      is_automated_follow_up: true, automated_follow_up_for_message_id: 11 },
  ];
  const skipped = await generatePersonalizedFollowUp({
    conversation: convo, triggerMessageId: 11, stepNumber: 3,
  });
  assert.equal(calls, 2);
  assert.equal(skipped.action, "skip");
  assert.equal(skipped.reason, "repeated_scheduling_nudge");

  calls = 0;
  aiService.getReplyWithEnv = async () => {
    calls++;
    return JSON.stringify({ action: "send",
      message: calls === 1 ? repeated :
        "3D 是徒手护理，主要从面部肌肉放松入手。对护理过程有疑问随时可以问哦 😊",
      topic: "3D 小颜术" });
  };
  const useful = await generatePersonalizedFollowUp({
    conversation: convo, triggerMessageId: 11, stepNumber: 3,
  });
  assert.equal(useful.action, "send");
  assert.equal(calls, 2);
});

test("follow-up clinical guarantees are rejected, cautious explanation is allowed", async () => {
  const unsafe = "做完基本上是没有恢复期的，做完就可以直接正常上班或出门了哦";
  const cautious = "每个人的反应不同，不能保证没有恢复期。";
  assert.equal(hasUnsafeClinicalFollowUpClaim(unsafe), true);
  assert.equal(hasUnsafeClinicalFollowUpClaim(cautious), false);
  assert.equal(hasUnsafeClinicalFollowUpClaim("We cannot guarantee no downtime."), false);
  assert.equal(hasUnsafeClinicalFollowUpClaim("There is no downtime for everyone."), true);
  assert.equal(followUpCopyViolation(unsafe, []), "unsafe_clinical_promise");
  let calls = 0;
  aiService.getReplyWithEnv = async () => JSON.stringify({
    action:"send", topic:"3D", message: ++calls === 1 ? unsafe : cautious,
  });
  const args = {conversation:[{id:99,role:"user",content:"想了解3D"}],
    triggerMessageId:99,stepNumber:1};
  const result = await generatePersonalizedFollowUp(args);
  assert.equal(calls,2);
  assert.equal(result.action,"send");
  assert.equal(result.message,cautious);
  aiService.getReplyWithEnv = async () =>
    JSON.stringify({action:"send",topic:"3D",message:unsafe});
  const blocked = await generatePersonalizedFollowUp(args);
  assert.equal(blocked.action,"skip");
  assert.equal(blocked.reason,"unsafe_clinical_promise");
});

test("fixed and automated reminders respect the latest unanswered turn", () => {
  const original = "这几天平日还是周末比较方便？";
  const repeated = "这周哪一天方便过来 PJ 看看呢？";
  const conversation = [
    {id:1,role:"user",content:"想了解3D"},
    {id:2,role:"assistant",content:original,is_automated_follow_up:false},
    {id:3,role:"assistant",content:"现在可以先安排评估",
      is_automated_follow_up:true,automated_follow_up_for_message_id:1},
  ];
  assert.equal(unansweredAssistantMessages(conversation).length,2);
  assert.equal(followUpCopyViolation(repeated,conversation),"repeated_scheduling_nudge");
  assert.equal(followUpCopyViolation(repeated,[...conversation,
    {id:4,role:"user",content:"周末可以"}]),null);
});


test("Malaysian Chinese scheduling nudges are recognised without question marks", () => {
  const requests = [
    "你平日还是周末比较方便呢",
    "你哪一天比较方便过来呀",
    "你平时比较方便 weekdays 还是 weekend 呢～",
    "这周哪一天方便过来 PJ 看看呢？",
    "Can you visit next week?",
    "Would you be available this weekend",
  ];
  for (const text of requests) {
    assert.equal(isSchedulingNudge(text), true, text);
    assert.equal(repeatsSchedulingNudge(text,
      ["你平日还是周末比较方便呢"]), true, text);
  }
  const informational = [
    "平日的护理项目可以到店询问",
    "平日如何保养呢",
    "你可以选择周末的护理时间",
    "我们的营业时间包括周末",
    "护理结束后您可以随时提问 😊",
  ];
  for (const text of informational) {
    assert.equal(isSchedulingNudge(text), false, text);
  }
  assert.equal(repeatsSchedulingNudge(
    "你哪一天比较方便过来呀", ["平日如何保养呢"]), false);
  const conversation = [
    {role:"user",content:"想了解 3D 小颜术"},
    {role:"assistant",content:"你平日还是周末比较方便呢"},
  ];
  assert.equal(followUpCopyViolation("你哪一天比较方便过来呀",
    conversation),"repeated_scheduling_nudge");
});

test("unsupported simple Chinese guarantees are blocked but cautious negatives are allowed", () => {
  for (const message of [
    "没有恢复期哦",
    "做完没有恢复期",
    "不会有副作用",
    "完全没有风险",
    "一般无需休息，可照常工作",
    "护理后直接上班",
    "No side effects",
  ]) assert.equal(hasUnsafeClinicalFollowUpClaim(message),true,message);
  for (const message of [
    "不能保证没有恢复期",
    "不能保证完全没有恢复期",
    "并不是没有恢复期，具体感受因人而异",
    "We cannot guarantee no downtime.",
    "护理后可能会有不适，因人而异",
  ]) assert.equal(hasUnsafeClinicalFollowUpClaim(message),false,message);
  assert.equal(followUpCopyViolation("做完没有恢复期",
    []),"unsafe_clinical_promise");
});


test("clinical-safety guard distinguishes recovery questions from absolute promises", () => {
  for (const question of [
    "你想知道有没有恢复期吗？",
    "会不会有副作用呢？",
    "没有恢复期吗？",
    "請問是否有修復期？",
    "有没有副作用？",
  ]) assert.equal(hasUnsafeClinicalFollowUpClaim(question), false, question);
  for (const promise of [
    "做完没有恢复期哦",
    "不会有副作用哦",
    "你想知道有没有恢复期吗？做完没有恢复期哦",
    "不能保证没有恢复期，但做完不会有副作用哦",
  ]) assert.equal(hasUnsafeClinicalFollowUpClaim(promise), true, promise);
});

test("AI follow-up attachment authorization accepts matching topic and rejects incompatible or unknown topic", () => {
  const {configuredVideoTreatment,validateFollowUpMediaDecision}=require("../src/services/followUpAiService");
  const cfg={services:[{name:"Pelvic Care"},{name:"Face Lift"}],serviceAliases:[{alias:"3D",officialService:"Face Lift"}],
    automatedFollowUp:{serviceOverrides:[{serviceName:"Pelvic Care",videoKey:"pelvic.mp4"}],
      additionalSteps:[{serviceOverrides:[{serviceName:"Face Lift",videoKey:"face.mp4"}]}]}};
  assert.equal(configuredVideoTreatment("pelvic.mp4",cfg),"Pelvic Care");
  assert.equal(configuredVideoTreatment("face.mp4",cfg),"Face Lift");
  assert.equal(configuredVideoTreatment("face.mp4",cfg,"Pelvic Care"),"");
  assert.equal(configuredVideoTreatment("unknown.mp4",cfg),null);
  cfg.automatedFollowUp.additionalSteps[0].serviceOverrides.push({serviceName:"Face Lift",videoKey:"pelvic.mp4"});
  assert.equal(configuredVideoTreatment("pelvic.mp4",cfg,"Pelvic Care"),"Pelvic Care");
  assert.equal(configuredVideoTreatment("pelvic.mp4",cfg,"3D"),"Face Lift");
  assert.equal(configuredVideoTreatment("pelvic.mp4",cfg), "");
  assert.equal(validateFollowUpMediaDecision({action:"send",topic:"Pelvic Care",message:"Hello"},"",cfg).action,"skip");
  const valid={action:"send",topic:"Pelvic Care",message:"Would you like to learn more?"};
  assert.equal(validateFollowUpMediaDecision(valid,"Pelvic Care",cfg),valid);
  for (const changed of [{topic:"Face Lift"},{topic:""},{message:"3D may interest you."}]) {
    const result=validateFollowUpMediaDecision({...valid,...changed},"Pelvic Care",cfg);
    assert.equal(result.action,"skip");
    assert.equal(result.reason,"followup_media_topic_mismatch");
  }
  assert.equal(validateFollowUpMediaDecision(valid,null,cfg),valid);
  const stop={action:"stop_sequence",reason:"customer deferred"};
  assert.equal(validateFollowUpMediaDecision(stop,"Pelvic Care",cfg),stop);
});

test("repeated non-scheduling AI follow-up returns skip instead of triggering fixed-copy fallback",async()=>{
 const message="Our treatment focuses on relaxing the facial muscles.";
 let calls=0;
 const previous=aiService.getReplyWithEnv;
 try {
  aiService.getReplyWithEnv=async()=>{
   calls++;
   return JSON.stringify({action:"send",message,topic:"3D"});
  };
  const decision=await generatePersonalizedFollowUp({
   conversation:[
    {id:101,role:"user",content:"Tell me about 3D."},
    {id:102,role:"assistant",content:message,is_automated_follow_up:true,automated_follow_up_for_message_id:101},
   ],triggerMessageId:101,stepNumber:2,
  });
  assert.equal(calls,2);
  assert.equal(decision.action,"skip");
  assert.equal(decision.reason,"repeated_unanswered_message");
  assert.equal(decision.message,"");
 } finally {aiService.getReplyWithEnv=previous;}
});

test("early follow-up videos can still use a fresh relevant caption after a repetitive draft",async()=>{
 const previous=aiService.getReplyWithEnv;
 try {
  for(const stepNumber of [1,2]){
   let calls=0;
   const repeated="Our treatment focuses on relaxing the facial muscles.";
   const fresh=stepNumber===1
     ?"This video shows how the practitioner performs the manual facial technique."
     :"This video shares a customer's individual experience of the facial care session.";
   aiService.getReplyWithEnv=async()=>{
    calls++;
    return JSON.stringify({action:"send",message:calls===1?repeated:fresh,topic:"3D 小颜术"});
   };
   const decision=await generatePersonalizedFollowUp({
    conversation:[
     {id:201,role:"user",content:"Tell me about 3D facial care."},
     {id:202,role:"assistant",content:repeated,is_automated_follow_up:stepNumber===2,automated_follow_up_for_message_id:201},
    ],triggerMessageId:201,stepNumber,mediaAttached:true,mediaTreatment:"3D 小颜术",
   });
   assert.equal(calls,2);
   assert.equal(decision.action,"send");
   assert.equal(decision.message,fresh);
   assert.equal(decision.topic,"3D 小颜术");
  }
 } finally {aiService.getReplyWithEnv=previous;}
});
