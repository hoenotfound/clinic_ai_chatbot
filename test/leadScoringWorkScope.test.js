const test = require("node:test");
const assert = require("node:assert/strict");
const { createLeadScoringWorkScope, createLeadScoringBatchRun, createInactivityWakeScheduler } = require("../src/utils/leadScoringWorkScope");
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

function scoringHarness(count, {sameContact = false, cooldown = false, providerFailure = false} = {}) {
  const scope = createLeadScoringWorkScope();
  const selections = [], completed = [], retries = [], queued = [];
  const rows = Array.from({length: count}, (_, i) => ({
    lead_id: i + 1, contact_id: sameContact ? 42 : i + 1,
    through_message_id: i + 1, trigger_type: "inactivity",
  }));
  const remaining = new Set(rows.map(row => row.lead_id));
  let eligible = true, wakeCount = 0;
  const runner = createLeadScoringRunner({
    settingsGetter: () => ({ activatedAt: "2026-11-01T00:00:00Z", inactivityMinutes: 10 }),
    repository: {
      findCandidates: async ({contactIds, limit}) => {
        selections.push(contactIds);
        return eligible ? rows.filter(row => remaining.has(row.lead_id) &&
          (contactIds === undefined || contactIds.includes(row.contact_id))).slice(0, limit) : [];
      },
      claimCandidate: async row => ({id: row.lead_id}),
      getTranscript: async () => [{id: 1, role: "user", content: "Hello"}],
      completeScore: async ({leadId}) => {
        remaining.delete(leadId); completed.push(leadId); return {status: "completed"};
      },
      markScoreFailed: async () => ({terminal: false}),
    },
    scoreConversation: async () => {
      if (providerFailure) throw Object.assign(Error("provider unavailable"), {stopLeadScoringSweep: true});
      return {temperature: "warm", summary: {}};
    },
    getModelRetryAt: () => cooldown ? new Date(60_000).toISOString() : null,
    clock: () => 0,
    queueConversationSummary: async ({leadId}) => queued.push(leadId),
    flushConversationSummaries: async () => ({}),
    scheduleWake: delay => retries.push(delay),
  });
  const batch = createLeadScoringBatchRun({scope, run: runner, wake: () => {wakeCount++;}});
  return {
    scope, selections, completed, remaining, retries, queued, batch,
    setEligible(value) {eligible = value;},
    wakeCount: () => wakeCount,
    async drain() {
      let runs = 0;
      while (scope.hasPending()) {
        assert.ok(++runs < 20, "continuations must stop once work drains or a provider pauses");
        const previous = wakeCount;
        await batch();
        if (scope.hasPending()) assert.ok(wakeCount > previous, "remaining work needs an actual wake");
      }
    },
  };
}

test("all twelve simultaneous inactivity deadlines produce scores and summaries without global scans", async () => {
  const h = scoringHarness(12), fake = clock();
  h.scope.take(); // startup already completed
  const scheduler = createInactivityWakeScheduler({...fake, wake: ids => ids.forEach(id => h.scope.noteContact(id))});
  h.setEligible(false);
  for (let id = 1; id <= 12; id++) {
    h.scope.noteContact(id);
    scheduler.schedule(10_000, id);
  }
  await h.drain(); // immediate message checks find nothing due yet
  h.selections.length = 0;
  h.setEligible(true);
  fake.advance(10_000);
  await h.drain();
  assert.deepEqual(h.completed, Array.from({length: 12}, (_, i) => i + 1));
  assert.deepEqual(h.queued, h.completed);
  assert.deepEqual(h.selections, [[1,2,3,4,5], [6,7,8,9,10], [11,12]]);
  assert.equal(h.remaining.size, 0);
  assert.equal(fake.timers.size, 0);
  assert.deepEqual(h.retries, []);
});

test("staggered inactivity deadlines select only the due contact", async () => {
  const h = scoringHarness(3), fake = clock();
  h.scope.take();
  const scheduler = createInactivityWakeScheduler({...fake, wake: ids => ids.forEach(id => h.scope.noteContact(id))});
  scheduler.schedule(10_000, 1);
  fake.advance(1000); scheduler.schedule(10_000, 2);
  fake.advance(1000); scheduler.schedule(10_000, 3);
  fake.advance(8000); await h.drain();
  fake.advance(1000); await h.drain();
  fake.advance(1000); await h.drain();
  assert.deepEqual(h.selections, [[1], [2], [3]]);
  assert.deepEqual(h.completed, [1,2,3]);
});

test("startup recovery drains a backlog and scoped legacy journeys retain their contact scope", async () => {
  const global = scoringHarness(12);
  await global.drain();
  assert.equal(global.remaining.size, 0);
  assert.deepEqual(global.selections, [undefined, undefined, undefined]);
  const scoped = scoringHarness(12, {sameContact: true});
  scoped.scope.take(); scoped.scope.noteContact(42);
  await scoped.drain();
  assert.equal(scoped.remaining.size, 0);
  assert.deepEqual(scoped.selections, [[42], [42], [42]]);
});

test("a full five-row batch does not schedule an unnecessary continuation", async () => {
  const h = scoringHarness(5);
  await h.drain();
  assert.equal(h.completed.length, 5);
  assert.equal(h.selections.length, 1);
  assert.equal(h.wakeCount(), 0);
});

test("model cooldown and provider failure retain delayed retries instead of immediate continuation loops", async () => {
  for (const options of [{cooldown: true}, {providerFailure: true}]) {
    const h = scoringHarness(6, options);
    await h.drain();
    assert.equal(h.completed.length, 0);
    assert.equal(h.selections.length, 1);
    assert.equal(h.wakeCount(), 0);
    assert.ok(h.retries.length > 0);
    assert.ok(h.retries.every(delay => delay >= 60_000));
  }
});

test("an inactivity deadline arriving during a batch survives its completion", async () => {
  const scope = createLeadScoringWorkScope(), fake = clock(), selections = [];
  scope.take(); scope.noteContact(1);
  const scheduler = createInactivityWakeScheduler({...fake, wake: ids => ids.forEach(id => scope.noteContact(id))});
  scheduler.schedule(100, 2);
  let release, wakeCount = 0;
  const batch = createLeadScoringBatchRun({scope,
    run: async ({contactIds}) => {
      selections.push(contactIds);
      if (contactIds.includes(1)) await new Promise(resolve => {release = resolve;});
      return {hasMore: false};
    }, wake: () => {wakeCount++;},
  });
  const running = batch();
  fake.advance(100);
  release(); await running;
  assert.equal(wakeCount, 1);
  await batch();
  assert.deepEqual(selections, [[1], [2]]);
  assert.equal(scope.hasPending(), false);
});

test("a global recovery deadline cannot swallow contacts due at the same time", async () => {
  const h = scoringHarness(6), fake = clock();
  h.scope.take();
  const scheduler = createInactivityWakeScheduler({...fake, wake: ids => ids.forEach(id => h.scope.noteContact(id))});
  scheduler.schedule(100); // startup/config recovery
  for (let id = 1; id <= 6; id++) scheduler.schedule(100, id);
  fake.advance(100);
  await h.drain();
  assert.equal(h.remaining.size, 0);
  assert.deepEqual(h.completed, [1,2,3,4,5,6]);
});

test("Neutro routine scoring batching is bounded and can be disabled independently",()=>{
 const {routineLeadScoringDelay}=require("../src/services/leadScoringService");
 assert.equal(routineLeadScoringDelay({}),0);
 const enabled={NEUTRO_IDLE_MAINTENANCE_ALIGN_ENABLED:"true"};
 assert.equal(routineLeadScoringDelay(enabled),300000);
 assert.equal(routineLeadScoringDelay({...enabled,NEUTRO_ROUTINE_SCORING_BATCH_MS:"0"}),0);
 assert.equal(routineLeadScoringDelay({...enabled,NEUTRO_ROUTINE_SCORING_BATCH_MS:"15000"}),15000);
 for(const value of ["-1","999999","invalid","Infinity"])
  assert.equal(routineLeadScoringDelay({...enabled,NEUTRO_ROUTINE_SCORING_BATCH_MS:value}),300000);
});

test("five-minute scoring collects later conversations without moving its deadline and urgent inactivity wins",async()=>{
 const {createAdaptiveWorkerTimer}=require("../src/utils/adaptiveWorkerTimer");
 const {routineLeadScoringDelay}=require("../src/services/leadScoringService");
 let time=0;
 const timers=new Map(),runs=[];
 const fake={now:()=>time,setTimeoutImpl(fn,ms){const h={unref(){}};timers.set(h,{fn,at:time+ms});return h;},
  clearTimeoutImpl(h){timers.delete(h);}};
 async function advance(ms){const end=time+ms;for(;;){
  const entry=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
  if(!entry || entry[1].at>end){time=end;return;}
  time=entry[1].at;timers.delete(entry[0]);await entry[1].fn();
 }}
 const scope=createLeadScoringWorkScope();scope.take();
 let worker;
 worker=createAdaptiveWorkerTimer({...fake,run:createLeadScoringBatchRun({scope,
  run:async({contactIds})=>{runs.push({time,contactIds});return{};},wake:()=>worker.wake(0)})});
 const delay=routineLeadScoringDelay({NEUTRO_IDLE_MAINTENANCE_ALIGN_ENABLED:"true"});
 scope.noteContact(1);worker.start(delay);
 await advance(60000);scope.noteContact(2);worker.wake(delay);
 await advance(60000);scope.noteContact(3);worker.wake(delay);
 assert.equal(worker.state().dueAt,300000,"later turns cannot postpone the first batch");
 await advance(180000);
 assert.deepEqual(runs,[{time:300000,contactIds:[1,2,3]}]);
 scope.noteContact(4);worker.wake(delay);
 const inactivity=createInactivityWakeScheduler({...fake,wake:ids=>{
  ids.forEach(id=>scope.noteContact(id));worker.wake(0);
 }});
 inactivity.schedule(60000,5);
 await advance(60000);
 assert.deepEqual(runs.at(-1),{time:360000,contactIds:[4,5]},"inactivity deadline bypasses the routine wait");
 worker.stop();inactivity.clear();
});

test("quiet routine scoring preserves queued contacts for the existing inactivity wake without reading the database",async()=>{
 const {shouldDeferRoutineScoring}=require("../src/services/leadScoringService");
 const env={NEUTRO_IDLE_MAINTENANCE_ALIGN_ENABLED:"true"};
 const nowMs=Date.parse("2026-12-05T00:05:00Z");
 const input={env,nowMs,hasInactivityWake:true,
  snapshot:{observedSinceProcessStart:true,lastAcquireAt:"2026-12-05T00:00:00Z"}};
 const scope=createLeadScoringWorkScope();scope.take();scope.noteContact(1);scope.noteContact(2);
 const selections=[];
 const run=createLeadScoringBatchRun({scope,
  run:async({contactIds})=>{selections.push(contactIds);return{};},wake:()=>assert.fail("no reschedule loop"),
  shouldDefer:context=>shouldDeferRoutineScoring({...input,...context}),
 });
 assert.deepEqual(await run({trigger:"routine"}),{deferred:true});
 assert.deepEqual(selections,[],"quiet routine timer performs no database work");
 assert.equal(scope.hasPending(),true,"no contact can be lost when deferring");
 await run({trigger:"wake"});
 assert.deepEqual(selections,[[1,2]],"inactivity wakes drain the retained work");
 assert.equal(scope.hasPending(),false);
 for(const trigger of ["startup","wake","error_retry","scheduled",undefined])
  assert.equal(shouldDeferRoutineScoring({...input,trigger}),false);
 assert.equal(shouldDeferRoutineScoring({...input,trigger:"routine",hasInactivityWake:false}),false);
 assert.equal(shouldDeferRoutineScoring({...input,trigger:"routine",snapshot:{...input.snapshot,lastAcquireAt:"2026-12-05T00:04:30Z"}}),false);
 assert.equal(shouldDeferRoutineScoring({...input,trigger:"routine",env:{}}),false);
 assert.equal(shouldDeferRoutineScoring({...input,trigger:"routine",env:{...env,NEUTRO_ROUTINE_SCORING_BATCH_MS:"0"}}),false);
 assert.equal(shouldDeferRoutineScoring({...input,trigger:"routine",snapshot:{}}),false);
});
