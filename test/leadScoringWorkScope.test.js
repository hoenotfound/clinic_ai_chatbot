const test = require("node:test");
const assert = require("node:assert/strict");
const { createLeadScoringWorkScope, createInactivityWakeScheduler } = require("../src/utils/leadScoringWorkScope");
const { createLeadScoringRunner } = require("../src/services/leadScoringService");

function clock() {
  let time = 0, id = 0;
  const timers = new Map();
  return {
    now: () => time,
    setTimeoutImpl(fn, ms) { const handle = ++id; timers.set(handle, { fn, at: time + ms }); return handle; },
    clearTimeoutImpl(handle) { timers.delete(handle); },
    advance(ms) {
      time += ms;
      for (;;) {
        const entry = [...timers].find(([,timer]) => timer.at <= time);
        if (!entry) break;
        timers.delete(entry[0]); entry[1].fn();
      }
    },
    timers,
  };
}

test("startup/recovery scans stay global and message bursts drain in bounded contact batches", () => {
  const scope = createLeadScoringWorkScope();
  assert.equal(scope.take(), undefined);
  for (let id = 1; id <= 12; id++) { scope.noteContact(id); scope.noteContact(String(id)); }
  assert.deepEqual(scope.take(), [1,2,3,4,5]);
  scope.noteContact(13); // arrives while the previous run is awaiting its query
  assert.deepEqual(scope.take(), [6,7,8,9,10]);
  assert.deepEqual(scope.take(), [11,12,13]);
  assert.equal(scope.hasPending(), false);
  scope.noteContact(22);
  scope.requestFull(); // pinned retry, config change or crash recovery
  assert.equal(scope.take(), undefined);
  scope.noteContact(23);
  scope.noteContact(undefined); // old/unscoped publishers must remain compatible
  assert.equal(scope.take(), undefined);
  assert.deepEqual(scope.take(), [22,23], "global batch limits must not swallow specific contact wakes");
});

test("activity for another contact never postpones an earlier inactivity deadline", () => {
  const fake = clock(), wakes = [];
  const scheduler = createInactivityWakeScheduler({...fake, wake: () => wakes.push(fake.now())});
  scheduler.schedule(10_000, 1);
  fake.advance(1000); scheduler.schedule(10_000, 2);
  fake.advance(8000); scheduler.schedule(10_000, 3);
  assert.equal(fake.timers.size, 1);
  fake.advance(1000); assert.deepEqual(wakes, [10_000]);
  fake.advance(1000); assert.deepEqual(wakes, [10_000, 11_000]);
  fake.advance(8000); assert.deepEqual(wakes, [10_000, 11_000, 19_000]);
  assert.equal(fake.timers.size, 0);
});

test("new activity resets only that contact and stopping cancels all pending deadlines", () => {
  const fake = clock(), wakes = [];
  const scheduler = createInactivityWakeScheduler({...fake, wake: () => wakes.push(fake.now())});
  scheduler.schedule(10_000, 1);
  fake.advance(5000); scheduler.schedule(10_000, 1);
  fake.advance(5000); assert.deepEqual(wakes, [], "an obsolete timer must not read the DB");
  fake.advance(5000); assert.deepEqual(wakes, [15_000]);
  scheduler.schedule(10_000, 2);
  scheduler.clear(); fake.advance(10_000);
  assert.deepEqual(wakes, [15_000]);
  assert.equal(fake.timers.size, 0);
});

test("scoped scoring keeps terminal recovery and summary flushing global", async () => {
  const calls = [];
  const run = createLeadScoringRunner({
    settingsGetter: () => ({ activatedAt: "2026-11-01T00:00:00Z", inactivityMinutes: 10 }),
    repository: {
      findCandidates: async (options) => { calls.push(["candidates", options.contactIds]); return []; },
      findTerminalFailuresNeedingAlert: async () => { calls.push(["terminal"]); return []; },
    },
    recoverStaleTerminalFailures: async () => calls.push(["stale"]),
    flushConversationSummaries: async () => { calls.push(["flush"]); return {}; },
  });
  await run({ contactIds: [12, 13] });
  assert.deepEqual(calls, [["candidates", [12,13]], ["stale"], ["terminal"], ["flush"]]);
  calls.length = 0;
  await run();
  assert.deepEqual(calls[0], ["candidates", undefined]);
});

test("failed scoped selection requests a durable retry instead of dropping the contact", async () => {
  const retries = [];
  const run = createLeadScoringRunner({
    settingsGetter: () => ({ activatedAt: "2026-11-01T00:00:00Z" }),
    repository: { findCandidates: async () => { throw Error("temporary failure"); } },
    scheduleWake: delay => retries.push(delay),
  });
  await run({ contactIds: [12] });
  assert.deepEqual(retries, [60_000]);
});
