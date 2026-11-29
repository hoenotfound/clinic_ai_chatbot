const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createLeadScoringRunner,
  delayUntilTelegramRetry,
  trimTranscript,
} = require("../src/services/leadScoringService");

const settings = {
  inactivityMinutes: 10,
  maxConversationMinutes: 60,
  maxMessages: 40,
  activatedAt: "2026-08-28T00:00:00.000Z",
};

function candidate(overrides = {}) {
  return {
    lead_id: 7,
    contact_id: 12,
    started_message_id: 33,
    journey_started_at: "2026-08-28T00:05:00.000Z",
    through_message_id: 44,
    trigger_type: "inactivity",
    temperature: "warm",
    ...overrides,
  };
}

function scoredLead() {
  return {
    temperature: "hot",
    confidence: "high",
    reason: "The customer asked for a booking tomorrow.",
    evidenceMessageIds: [44],
    summary: {
      treatmentInterest: "HIFU",
      preferredBranch: "Puchong",
      preferredAppointment: "tomorrow",
      mainConcern: "Jawline lifting",
      chatSummary: "Customer asked about HIFU and requested a booking tomorrow.",
      nextAction: "Confirm an available appointment time.",
    },
    provider: "gemini",
    model: "test-model",
    promptVersion: "test-v2",
  };
}

function completedRepository(lead, calls = []) {
  return {
    findCandidates: async (input) => {
      calls.push(["find", input]);
      return [lead];
    },
    claimCandidate: async (input) => {
      calls.push(["claim", input]);
      return { id: 91 };
    },
    getTranscript: async (...args) => {
      calls.push(["transcript", args]);
      return [
        { id: 43, role: "assistant", content: "Would tomorrow suit you?" },
        { id: 44, role: "user", content: "Yes, please book me." },
      ];
    },
    completeScore: async (input) => {
      calls.push(["complete", input]);
      return { status: "completed" };
    },
    markScoreCancelled: async () => assert.fail("score should not be cancelled"),
    markScoreFailed: async () => assert.fail("score should not fail"),
  };
}

test("does not query leads while AI scoring is disabled", async () => {
  let queries = 0;
  let flushes = 0;
  const run = createLeadScoringRunner({
    settingsGetter: () => null,
    repository: {
      findCandidates: async () => {
        queries += 1;
        return [];
      },
    },
    flushConversationSummaries: async () => {
      flushes += 1;
    },
  });

  await run();
  assert.equal(queries, 0);
  assert.equal(flushes, 0);
});

test("completed score queues its exact snapshot and then runs the inactivity flush", async () => {
  const calls = [];
  let queued = null;
  let flushed = null;
  const score = scoredLead();
  const lead = candidate();
  const run = createLeadScoringRunner({
    settingsGetter: () => settings,
    repository: completedRepository(lead, calls),
    scoreConversation: async ({ messages, lead: scoringLead }) => {
      assert.equal(messages.length, 2);
      assert.equal(scoringLead.lead_id, 7);
      return score;
    },
    queueConversationSummary: async (input) => {
      queued = input;
      return { status: "queued" };
    },
    flushConversationSummaries: async (input) => {
      flushed = input;
      return { status: "completed", sent: 1 };
    },
  });

  await run();

  assert.equal(calls[0][0], "find");
  assert.equal(calls[0][1].limit, 6, "look ahead one row while processing at most five");
  assert.deepEqual(calls[2][1], [
    12,
    33,
    "2026-08-28T00:05:00.000Z",
    44,
    80,
  ]);
  assert.deepEqual(queued, {
    leadId: 7,
    throughMessageId: 44,
    score,
  });
  assert.deepEqual(flushed, { inactivityMinutes: 10 });
});

test("time and message ceiling scores are queued so they can wait for later inactivity", async () => {
  for (const triggerType of ["time_ceiling", "message_ceiling"]) {
    let queued = null;
    let flushes = 0;
    const lead = candidate({ trigger_type: triggerType });
    const run = createLeadScoringRunner({
      settingsGetter: () => settings,
      repository: completedRepository(lead),
      scoreConversation: async () => scoredLead(),
      queueConversationSummary: async (input) => {
        queued = input;
      },
      flushConversationSummaries: async () => {
        flushes += 1;
      },
    });

    await run();
    assert.equal(queued.leadId, 7);
    assert.equal(queued.throughMessageId, 44);
    assert.equal(flushes, 1);
  }
});

test("superseded scoring result is not queued but pending summaries still get flushed", async () => {
  let queueCalls = 0;
  let flushCalls = 0;
  const run = createLeadScoringRunner({
    settingsGetter: () => settings,
    repository: {
      findCandidates: async () => [candidate()],
      claimCandidate: async () => ({ id: 95 }),
      getTranscript: async () => [{ id: 44, role: "user", content: "Book me" }],
      completeScore: async () => ({ status: "superseded" }),
      markScoreCancelled: async () => assert.fail("score should not be cancelled"),
      markScoreFailed: async () => assert.fail("score should not fail"),
    },
    scoreConversation: async () => scoredLead(),
    queueConversationSummary: async () => {
      queueCalls += 1;
    },
    flushConversationSummaries: async () => {
      flushCalls += 1;
    },
  });

  await run();
  assert.equal(queueCalls, 0);
  assert.equal(flushCalls, 1);
});

test("Telegram queue and flush failures do not convert a completed score into a failed score", async (t) => {
  const originalError = console.error;
  t.after(() => {
    console.error = originalError;
  });
  console.error = () => {};

  let failedScoreCalls = 0;
  const run = createLeadScoringRunner({
    settingsGetter: () => settings,
    repository: {
      ...completedRepository(candidate()),
      markScoreFailed: async () => {
        failedScoreCalls += 1;
      },
    },
    scoreConversation: async () => scoredLead(),
    queueConversationSummary: async () => {
      throw new Error("queue unavailable");
    },
    flushConversationSummaries: async () => {
      throw new Error("Telegram unavailable");
    },
  });

  await run();
  assert.equal(failedScoreCalls, 0);
});

test("cancels a completed AI call when staff pauses the tool", async () => {
  let liveSettings = settings;
  let cancelledId = null;
  let completed = false;
  let flushed = false;
  const run = createLeadScoringRunner({
    settingsGetter: () => liveSettings,
    repository: {
      findCandidates: async () => [candidate()],
      claimCandidate: async () => ({ id: 92 }),
      getTranscript: async () => [{ id: 44, role: "user", content: "Book me" }],
      markScoreCancelled: async (id) => {
        cancelledId = id;
      },
      markScoreFailed: async () => assert.fail("score should not fail"),
      completeScore: async () => {
        completed = true;
      },
    },
    scoreConversation: async () => {
      liveSettings = null;
      return scoredLead();
    },
    flushConversationSummaries: async () => {
      flushed = true;
    },
  });

  await run();
  assert.equal(cancelledId, 92);
  assert.equal(completed, false);
  assert.equal(flushed, false);
});

test("records a failed scoring attempt without stopping the sweep", async (t) => {
  const originalError = console.error;
  t.after(() => {
    console.error = originalError;
  });
  console.error = () => {};
  let failure = null;
  let flushed = false;
  const run = createLeadScoringRunner({
    settingsGetter: () => settings,
    repository: {
      findCandidates: async () => [candidate()],
      claimCandidate: async () => ({ id: 93 }),
      getTranscript: async () => [{ id: 44, role: "user", content: "Hello" }],
      markScoreFailed: async (id, error) => {
        failure = { id, error };
      },
    },
    scoreConversation: async () => {
      throw new Error("provider unavailable");
    },
    flushConversationSummaries: async () => {
      flushed = true;
    },
  });

  await run();
  assert.equal(failure.id, 93);
  assert.match(failure.error.message, /provider unavailable/);
  assert.equal(flushed, true);
});

test("provider-wide AI outage stops the rest of the scoring batch", async (t) => {
  const originalError = console.error;
  t.after(() => {
    console.error = originalError;
  });
  console.error = () => {};

  const first = candidate({ lead_id: 7, contact_id: 12, through_message_id: 44 });
  const second = candidate({ lead_id: 8, contact_id: 13, through_message_id: 45 });
  const claimed = [];
  const failed = [];
  let scoreCalls = 0;
  let flushCalls = 0;

  const run = createLeadScoringRunner({
    settingsGetter: () => settings,
    repository: {
      findCandidates: async () => [first, second],
      claimCandidate: async (item) => {
        claimed.push(item.lead_id);
        return { id: 90 + item.lead_id };
      },
      getTranscript: async (_contactId, _startedId, _journey, throughMessageId) => [
        { id: throughMessageId, role: "user", content: "Hello" },
      ],
      markScoreFailed: async (id, error) => {
        failed.push({ id, error });
        return { id, attempts: 1, terminal: false };
      },
    },
    scoreConversation: async () => {
      scoreCalls += 1;
      const error = new Error("Gemini model is unavailable");
      error.code = "GEMINI_MODEL_UNAVAILABLE";
      error.stopLeadScoringSweep = true;
      throw error;
    },
    flushConversationSummaries: async () => {
      flushCalls += 1;
    },
  });

  await run();

  assert.deepEqual(claimed, [7]);
  assert.equal(scoreCalls, 1);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].error.stopLeadScoringSweep, true);
  assert.equal(flushCalls, 1);
});

test("terminal AI scoring failure queues a manual-review Telegram fallback without an AI summary", async (t) => {
  const originalError = console.error;
  t.after(() => {
    console.error = originalError;
  });
  console.error = () => {};

  let queued = null;
  let flushed = null;
  const run = createLeadScoringRunner({
    settingsGetter: () => settings,
    repository: {
      findCandidates: async () => [candidate()],
      claimCandidate: async () => ({ id: 96, attempts: 3 }),
      getTranscript: async () => [{ id: 44, role: "user", content: "Can I book tomorrow?" }],
      markScoreFailed: async () => ({
        id: 96,
        lead_id: 7,
        through_message_id: 44,
        attempts: 3,
        terminal: true,
      }),
      findTerminalFailuresNeedingAlert: async () => [],
    },
    scoreConversation: async () => {
      throw new Error("Gemini unavailable");
    },
    queueConversationSummary: async (input) => {
      queued = input;
      return { status: "queued", alertId: 41 };
    },
    flushConversationSummaries: async (input) => {
      flushed = input;
      return { status: "completed", sent: 1 };
    },
  });

  await run();

  assert.equal(queued.leadId, 7);
  assert.equal(queued.throughMessageId, 44);
  assert.equal(queued.score.alertType, "ai_scoring_failed");
  assert.equal(queued.score.summaryUnavailable, true);
  assert.equal(queued.score.attempts, 3);
  assert.deepEqual(queued.score.summary, {});
  assert.deepEqual(flushed, { inactivityMinutes: 10 });
});

test("recovery sweep queues a fallback if the process died after the terminal score failure", async () => {
  const queued = [];
  const run = createLeadScoringRunner({
    settingsGetter: () => settings,
    repository: {
      findCandidates: async () => [],
      findTerminalFailuresNeedingAlert: async ({ limit }) => {
        assert.equal(limit, 5);
        return [
          {
            id: 97,
            lead_id: 8,
            through_message_id: 55,
            attempts: 3,
            error_text: "provider unavailable",
          },
        ];
      },
    },
    queueConversationSummary: async (input) => {
      queued.push(input);
      return { status: "queued", alertId: 42 };
    },
    flushConversationSummaries: async () => ({ status: "completed", sent: 1 }),
  });

  await run();

  assert.equal(queued.length, 1);
  assert.equal(queued[0].leadId, 8);
  assert.equal(queued[0].throughMessageId, 55);
  assert.equal(queued[0].score.summaryUnavailable, true);
  assert.equal(queued[0].score.attempts, 3);
});

test("Telegram retry backoff schedules the lead-scoring worker without rerunning AI", async () => {
  const wakes = [];
  const run = createLeadScoringRunner({
    settingsGetter: () => settings,
    repository: {
      findCandidates: async () => [],
    },
    flushConversationSummaries: async () => ({
      status: "completed",
      sent: 0,
      nextRetryAt: "2026-10-07T00:01:00.000Z",
    }),
    scheduleWake: (delayMs) => wakes.push(delayMs),
    clock: () => Date.parse("2026-10-07T00:00:00.000Z"),
  });

  await run();
  assert.deepEqual(wakes, [60_000]);
  assert.equal(
    delayUntilTelegramRetry(
      "2026-10-07T00:05:00.000Z",
      Date.parse("2026-10-07T00:00:00.000Z")
    ),
    300_000
  );
  assert.equal(delayUntilTelegramRetry("not-a-date", 0), null);
});

test("long transcripts keep the newest complete messages", () => {
  const messages = [
    { id: 1, content: "a".repeat(20_000) },
    { id: 2, content: "b".repeat(20_000) },
    { id: 3, content: "latest" },
  ];
  assert.deepEqual(trimTranscript(messages).map((message) => message.id), [2, 3]);
});

test("model cooldown defers lead scoring BEFORE durable claim and does not consume an attempt", async () => {
  const wakes = [];
  const events = [];
  const clock = () => 100_000;
  const run = createLeadScoringRunner({
    settingsGetter: () => settings,
    repository: {
      findCandidates: async () => [candidate()],
      claimCandidate: async () => {
        events.push("claim");
        throw new Error("a cooling model must never consume a durable attempt");
      },
    },
    getModelRetryAt: () => new Date(clock() + 300_000).toISOString(),
    scheduleWake: (delayMs) => wakes.push(delayMs),
    clock,
    flushConversationSummaries: async () => {
      events.push("flush");
      return { status: "completed", sent: 0 };
    },
  });
  await run();
  assert.deepEqual(events, ["flush"]);
  assert.deepEqual(wakes, [300_250]);
});

test("model cooldown after a provider error schedules past both durable and model backoffs", async () => {
  const wakes = [];
  const now = 100_000;
  const cooldown = now + 300_000;
  const run = createLeadScoringRunner({
    settingsGetter: () => settings,
    repository: {
      findCandidates: async () => [candidate()],
      claimCandidate: async () => ({ id: 99 }),
      getTranscript: async () => [{ id: 44, role: "user", content: "Price?" }],
      markScoreFailed: async () => ({ id: 99, lead_id: 7, attempts: 1, terminal: false }),
    },
    scoreConversation: async () => {
      const error = new Error("temporarily unavailable");
      error.stopLeadScoringSweep = true;
      error.nextRetryAt = new Date(cooldown);
      throw error;
    },
    getModelRetryAt: () => null,
    scheduleWake: (delayMs) => wakes.push(delayMs),
    clock: () => now,
    flushConversationSummaries: async () => ({ status: "completed", sent: 0 }),
  });
  await run();
  assert.deepEqual(wakes, [300_250]);
});

test("repeated Gemini 429 outages defer scoring without consuming attempts or creating terminal alerts", async () => {
  const now = 100_000;
  const retries = [];
  const saved = [];
  const run = createLeadScoringRunner({
    settingsGetter: () => settings,
    repository: {
      findCandidates: async () => [candidate()],
      claimCandidate: async () => ({ id: 201, attempts: 1 }),
      getTranscript: async () => [{ id: 44, role: "user", content: "Price?" }],
      markScoreDeferred: async (id, err) => {
        saved.push({ id, code: err.code });
        return { id, lead_id: 7, attempts: 0, terminal: false, deferred: true };
      },
      markScoreFailed: async () => assert.fail("temporary provider outage must not spend an attempt"),
    },
    scoreConversation: async () => {
      const err = new Error("All API keys are rate limited (429).");
      err.code = "ALL_GEMINI_KEYS_FAILED";
      err.stopLeadScoringSweep = true;
      err.deferLeadScoringRetry = true;
      err.nextRetryAt = new Date(now + 300_000);
      throw err;
    },
    getModelRetryAt: () => null,
    scheduleWake: (ms) => retries.push(ms),
    clock: () => now,
    queueConversationSummary: async () => assert.fail("no terminal Telegram summary"),
    flushConversationSummaries: async () => ({ status: "completed", sent: 0 }),
  });
  await run();
  await run();
  assert.deepEqual(saved, [
    { id: 201, code: "ALL_GEMINI_KEYS_FAILED" },
    { id: 201, code: "ALL_GEMINI_KEYS_FAILED" },
  ]);
  assert.deepEqual(retries, [300_250, 300_250]);
});
