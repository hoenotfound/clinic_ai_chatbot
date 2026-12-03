const test = require('node:test');
const assert = require('node:assert/strict');
const {temporarySavingsUntil, idleMediaRecoveryDelay} = require('../src/utils/neonTemporarySavings');
const {createSecondaryDueScheduler} = require('../src/utils/secondaryDueTimeScheduler');
const {createAdaptiveWorkerTimer} = require('../src/utils/adaptiveWorkerTimer');
const primary = require('../src/services/whatsappFreeEntryFollowUpService');
const marketing = require('../src/services/whatsappSecondaryMarketingFollowUpService');
const media = require('../src/services/whatsappSecondaryAiMediaQueue');
const results = require('../src/services/whatsappResultMediaQueue');
const until = Date.parse('2026-12-01T00:00:00Z');
const env = {NEON_TEMPORARY_SAVINGS_UNTIL: new Date(until).toISOString()};
const hour = 3600000;
const blocked = () => assert.fail('paused path must not query or send');
test('independent idle interval keeps media savings without pausing promotions', async () => {
  const resumedEnv = {NEON_MEDIA_IDLE_CHECK_MS: String(6 * hour)};
  const now = until + hour;
  assert.equal(temporarySavingsUntil(resumedEnv, now), null);
  assert.equal(media.nextMediaRecoveryDelay({has_claimed:false,has_pending:false}, now, resumedEnv), 6*hour);
  assert.equal(media.nextMediaRecoveryDelay({has_claimed:true,has_pending:false}, now, resumedEnv), 60000);
  assert.equal(media.nextMediaRecoveryDelay({has_claimed:false,has_pending:true,next_pending_at:new Date(now+120000).toISOString()}, now, resumedEnv), 120000);
  assert.equal(await results.nextDelay({query:async()=>({rows:[{due_at:null}]})},{env:resumedEnv,now:()=>now}),6*hour);
  assert.equal(await results.nextDelay({query:async()=>({rows:[{due_at:new Date(now+1500)}]})},{env:resumedEnv,now:()=>now}),1500);
  for (const value of ['', 'bad', '-1', 'Infinity']) {
    assert.equal(idleMediaRecoveryDelay(hour,{NEON_MEDIA_IDLE_CHECK_MS:value},now),hour);
  }
  assert.equal(idleMediaRecoveryDelay(hour,{NEON_MEDIA_IDLE_CHECK_MS:'1'},now),hour);
  assert.equal(idleMediaRecoveryDelay(hour,{NEON_MEDIA_IDLE_CHECK_MS:String(100*hour)},now),24*hour);
});
function fakeClock(time = until - hour) {
  let id = 0;
  const timers = new Map();
  return {
    now: () => time,
    setTimeoutImpl(fn, delay) {const handle = ++id; timers.set(handle, {fn, at: time + delay}); return handle;},
    clearTimeoutImpl(handle) {timers.delete(handle);},
    async advance(ms) {
      time += ms;
      for (let n = 0;; n++) {
        assert.ok(n < 20, 'no busy loop');
        const row = [...timers].find(([,v]) => v.at <= time);
        if (!row) break;
        timers.delete(row[0]); await row[1].fn();
      }
    }, timers,
  };
}
test('temporary savings is independent of scoring pause and expires exactly at reset', () => {
  assert.equal(temporarySavingsUntil(env, until - 1), until);
  assert.equal(temporarySavingsUntil(env, until), null);
  assert.equal(temporarySavingsUntil({OPTIONAL_WORKERS_PAUSED_UNTIL: env.NEON_TEMPORARY_SAVINGS_UNTIL}, until - 1), null);
  assert.equal(idleMediaRecoveryDelay(hour, env, until - 10 * hour), 10 * hour);
  assert.equal(idleMediaRecoveryDelay(hour, env, until), hour);
});
test('both direct post-24h promo runners stop before configuration, database or provider access', async () => {
  const now = new Date(until - hour);
  assert.equal((await primary.run({env, now})).pausedUntil, until);
  assert.equal((await marketing.runOnce({env, now, database:{query:blocked}, getConfig:blocked, send:blocked})).pausedUntil, until);
});
test('primary promo scheduling does no reads while paused and uses fresh settings after expiry', async () => {
  assert.equal(await primary.runAndSchedule({env, clock:() => until - hour,
    sweep:blocked, readSettings:blocked, readHint:blocked}), hour);
  const calls = [];
  await primary.runAndSchedule({env, clock:() => until,
    sweep:async () => {calls.push('sweep'); return {};},
    readSettings:() => {calls.push('settings'); return null;}, readHint:blocked});
  assert.deepEqual(calls, ['sweep','settings']);
});
test('secondary marketing resumes at reset without events; ordinary service lane is not paused', async () => {
  const fake = fakeClock(), calls = [], listeners = {};
  const options = {
    env, now:fake.now, database:{query:blocked},
    events:{subscribe:(name, fn) => {listeners[name] = fn; return () => {}; }},
    run:async () => {calls.push('run'); return {attempted:0};},
    readNextDue:async () => {calls.push('hint'); return {next_due_at:null, has_overdue:false};},
    createTimer:options => createAdaptiveWorkerTimer({...options, ...fake}),
  };
  const scheduler = createSecondaryDueScheduler({...options, preflightDueHint:true,
    label:'Secondary WhatsApp marketing followup scheduler', pauseUntil:temporarySavingsUntil});
  scheduler.start(); await fake.advance(0);
  assert.deepEqual(calls, []); assert.equal(scheduler.state().dueAt, until);
  scheduler.wake(0); await fake.advance(0);
  assert.deepEqual(calls, []); assert.equal(scheduler.state().dueAt, until);
  await fake.advance(hour);
  assert.deepEqual(calls, ['hint']); scheduler.stop();
  const service = createSecondaryDueScheduler({...options, label:'Secondary WhatsApp service followup scheduler'});
  service.start(); await fake.advance(0);
  assert.deepEqual(calls, ['hint','run','hint']); service.stop();
});
test('media postpones only empty-queue safety checks, keeping pending deadlines and claimed recovery', async () => {
  const now = until - 12 * hour;
  const empty = {has_claimed:false, has_pending:false};
  assert.equal(media.nextMediaRecoveryDelay(empty, now, env), 12 * hour);
  assert.equal(media.nextMediaRecoveryDelay({...empty, has_claimed:true}, now, env), 60000);
  const pending = {...empty, has_pending:true, next_pending_at:new Date(now+120000).toISOString()};
  assert.equal(media.nextMediaRecoveryDelay(pending, now, env), 120000);
  assert.equal(media.nextMediaRecoveryDelay(empty, until, env), hour);
  assert.throws(() => media.nextMediaRecoveryDelay({}, now, env), /unavailable/);
  const noJobs = {query:async () => ({rows:[{due_at:null}]})};
  const dueJob = {query:async () => ({rows:[{due_at:new Date(now+1500)}]})};
  assert.equal(await results.nextDelay(noJobs,{env,now:() => now}), 12*hour);
  assert.equal(await results.nextDelay(dueJob,{env,now:() => now}), 1500);
  assert.equal(await results.nextDelay(noJobs,{env,now:() => until}), hour);
});
test('secondary media sleeps while empty, handles explicit wakes, and restores hourly checks at reset', async t => {
  const fake = fakeClock(until - 2 * hour);
  const enabledEnv = {...env,
    WHATSAPP_PRIMARY_SENDER_KEY:'neutro', WHATSAPP_SECONDARY_SENDER_KEY:'ariel',
    WHATSAPP_PAID_SECONDARY_AUTOMATION_MODE_ENABLED:'true',
    WHATSAPP_SECONDARY_AUTOMATION_AUDIENCE:'ads_only',
    WHATSAPP_SECONDARY_ADS_ONLY_ACTIVATED_AT:'2026-10-30T03:00:00Z',
    WHATSAPP_SECONDARY_CLINIC_CONTENT_SOURCE:'primary',
    WHATSAPP_SECONDARY_SHARED_CLINIC_CONTENT_APPROVED:'true',
    WHATSAPP_SECONDARY_AI_SEND_ENABLED:'true', WHATSAPP_SECONDARY_AI_MEDIA_ENABLED:'true',
    WHATSAPP_SECONDARY_SERVICE_CHARGES_ACKNOWLEDGED:'true',
    WHATSAPP_SECONDARY_AUTO_RECONCILE_ENABLED:'true', WHATSAPP_SECONDARY_RECEIPT_INGRESS_ENABLED:'true',
    WHATSAPP_SECONDARY_BILLING_RESERVATIONS_ENABLED:'true', WHATSAPP_SECONDARY_OUTBOUND_TRANSPORT_ENABLED:'true',
    WHATSAPP_SECONDARY_PHONE_NUMBER_ID:'100000000000002', WHATSAPP_SECONDARY_WABA_ID:'200000000000002',
  };
  const empty = {has_claimed:false, has_pending:false, has_pending_jobs:false};
  let state = {...empty}, runs = 0;
  const reads = [], diagnostics = [];
  const logger = {info: (_label, payload) => diagnostics.push(JSON.parse(payload))};
  const database = {query:async sql => {reads.push(sql); return {rows:sql === media.RECOVERY_DEADLINE_SQL ? [{...state}] : [], rowCount:0};}};
  assert.equal(media.start({...fake, env:enabledEnv, database, logger, run:async ({onReadyJobs}) => {
    runs++; onReadyJobs(0); state = {...empty};
  }}), true);
  t.after(() => media.stop());
  await fake.advance(0);
  assert.deepEqual(reads, [media.RECOVERY_DEADLINE_SQL], 'historical audit waits too');
  assert.equal([...fake.timers.values()][0].at, until);
  await fake.advance(hour); assert.equal(reads.length, 1);
  state = {...empty, has_pending:true, has_pending_jobs:true, next_pending_at:new Date(fake.now()).toISOString()};
  assert.equal(media.wake('enqueue'), true); await fake.advance(0);
  assert.equal(runs, 1, 'new queued work is processed during savings mode');
  assert.equal([...fake.timers.values()][0].at, until);
  await fake.advance(hour);
  assert.ok(reads.length > 3, 'reset performs a fresh scan and deferred historical audit');
  assert.equal([...fake.timers.values()][0].at, until + hour);
  assert.deepEqual(diagnostics.map(entry => [entry.trigger, entry.pendingDeadlineDue, entry.readyJobs]),
    [['startup',false,0],['enqueue',true,0],['scheduled',false,0]]);
});
