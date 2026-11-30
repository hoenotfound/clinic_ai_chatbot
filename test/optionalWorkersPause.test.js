const test = require('node:test');
const assert = require('node:assert/strict');
const { optionalWorkersPausedUntil, optionalWorkersPauseDelay } = require('../src/utils/optionalWorkersPause');
const { createLeadScoringRunner } = require('../src/services/leadScoringService');
const { createLeadScoringWorkScope, createLeadScoringBatchRun } = require('../src/utils/leadScoringWorkScope');
const { createAdaptiveWorkerTimer } = require('../src/utils/adaptiveWorkerTimer');
const { createMetaAdsInsightsSyncService } = require('../src/services/metaAdsInsightsSyncService');
const cutoff = Date.parse('2026-12-01T00:00:00Z');
const env = { OPTIONAL_WORKERS_PAUSED_UNTIL: '2026-12-01T00:00:00Z' };
function fakeClock() {
  let time = cutoff - 1000, id = 0;
  const timers = new Map();
  return {
    now: () => time,
    setTimeoutImpl(fn, delay) { const handle = ++id; timers.set(handle, { fn, at: time + delay }); return handle; },
    clearTimeoutImpl(handle) { timers.delete(handle); },
    async advance(ms) {
      time += ms;
      for (let count = 0; ; count++) {
        assert.ok(count < 30, 'paused worker must not spin');
        const entry = [...timers].find(([, timer]) => timer.at <= time);
        if (!entry) return;
        timers.delete(entry[0]); await entry[1].fn();
      }
    },
    timers,
  };
}
test('pause requires a future timestamp with timezone and expires exactly at reset', () => {
  assert.equal(optionalWorkersPausedUntil(env, cutoff - 1), cutoff);
  for (const value of ['', 'false', 'invalid', '2026-12-01T00:00:00']) {
    assert.equal(optionalWorkersPausedUntil({ OPTIONAL_WORKERS_PAUSED_UNTIL: value }, cutoff - 1), null);
  }
  assert.equal(optionalWorkersPausedUntil({}, cutoff - 1), null);
  assert.equal(optionalWorkersPausedUntil(env, cutoff), null);
  assert.equal(optionalWorkersPauseDelay({pausedUntil: cutoff}, cutoff - 1000), 1000);
  assert.equal(optionalWorkersPauseDelay({pausedUntil: cutoff}, 0), 2147483647);
});
test('scoring and summaries touch nothing while paused, preserve catch-up, and resume without an event', async () => {
  const fake = fakeClock(), calls = [], scope = createLeadScoringWorkScope();
  const runner = createLeadScoringRunner({ env, clock: fake.now,
    ensureAnalysisActivation: async () => calls.push('activation'),
    settingsGetter: () => ({activatedAt: '2026-11-01', inactivityMinutes: 10}),
    repository: { findCandidates: async ({contactIds}) => { calls.push(['find', contactIds]); return []; } },
    recoverStaleTerminalFailures: async () => calls.push('recovery'),
    flushConversationSummaries: async () => { calls.push('summaries'); return {}; },
  });
  const timer = createAdaptiveWorkerTimer({ ...fake,
    run: createLeadScoringBatchRun({scope, run: runner, wake: () => timer.wake(0)}),
    delayForResult: result => optionalWorkersPauseDelay(result, fake.now()),
  });
  timer.start(); await fake.advance(0);
  assert.deepEqual(calls, []); assert.equal(timer.state().dueAt, cutoff);
  scope.noteContact(77); timer.wake(0); await fake.advance(0);
  assert.deepEqual(calls, []); assert.equal(timer.state().dueAt, cutoff);
  await fake.advance(1000);
  assert.deepEqual(calls.slice(0, 4), ['activation', ['find', undefined], 'recovery', 'summaries']);
  assert.ok(calls.some(call => Array.isArray(call) && call[1]?.includes(77)));
  timer.stop();
  assert.equal(fake.timers.size, 0);
});
test('ad reporting blocks direct syncs and resumes on its expiry timer with normal cadence', async () => {
  const fake = fakeClock(), leases = [], logs = [];
  const service = createMetaAdsInsightsSyncService({ env, now: fake.now,
    setTimeoutFn: fake.setTimeoutImpl, clearTimeoutFn: fake.clearTimeoutImpl,
    tokenGetter: () => 'mock-token', accountIdsGetter: () => ['123'],
    insightsRepo: { tryAcquireSyncLease: async id => { leases.push(id); return false; } },
    insightsApi: { fetchAdInsights: () => assert.fail('no API expected for locked lease') },
    logger: { log: text => logs.push(text) },
  });
  assert.equal((await service.runOnce()).status, 'paused');
  assert.equal((await service.syncAccount('123')).status, 'paused');
  const worker = service.start();
  assert.deepEqual(leases, []);
  assert.equal([...fake.timers.values()][0].at, cutoff);
  assert.ok(logs.some(text => text.includes('paused until 2026-12-01T00:00:00.000Z')));
  await fake.advance(999); assert.deepEqual(leases, []);
  await fake.advance(1); assert.deepEqual(leases, ['123']);
  assert.ok([...fake.timers.values()][0].at > cutoff);
  worker.stop(); assert.equal(fake.timers.size, 0);
  service.start(); await fake.advance(0);
  assert.deepEqual(leases, ['123', '123'], 'expired switch remains inert after restart');
  service.stop();
});
