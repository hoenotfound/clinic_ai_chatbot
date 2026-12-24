"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const repo = require("../src/db/followUpRepo");
const { pool } = require("../src/db/db");
const clinicConfig = require("../src/config/clinicConfig");
const { runAutomatedFollowUps } = require("../src/services/followUpService");
const pricing = require("../src/services/pricingReminderService");
const standalone = require("../src/services/standalonePricingReminderService");
const consent = require("../src/services/whatsappConsentPromptService");
const { snapshotPrimaryDiscovery } = require("../src/utils/refreshWakeDiagnostics");

// Synthetic IDs only. All database access is injected or stubbed.
const ENV = {
  NEUTRO_IDLE_MAINTENANCE_ALIGN_ENABLED: "true",
  WHATSAPP_MULTI_NUMBER_READ_ENABLED: "true",
  WHATSAPP_PHONE_NUMBER_ID: "1001",
  WHATSAPP_WABA_ID: "1002",
  WHATSAPP_SECONDARY_PHONE_NUMBER_ID: "2001",
  WHATSAPP_SECONDARY_WABA_ID: "2002",
};

function stub(t, object, key, replacement) {
  const old = object[key];
  object[key] = replacement;
  t.after(() => { object[key] = old; });
}

test("sender proof excludes only explicitly bound secondary rows and never caches ownership", async () => {
  let rows = [{ contact_id: 22 }], calls = 0;
  const database = { query: async (sql, params) => {
    calls++;
    assert.match(sql, /c\.id = ANY\(\$1::int\[\]\)/);
    assert.match(sql, /secondary_sender\.id=c\.whatsapp_sender_id/);
    assert.match(sql, /sc\.contact_id=c\.id/);
    assert.match(sql, /sc\.sender_id=secondary_sender\.id AND sc\.state='bound'/);
    assert.match(sql, /secondary_sender\.meta_phone_number_id=\$2::text/);
    assert.match(sql, /secondary_sender\.meta_account_id=\$3::text/);
    assert.match(sql, /AND NOT \(c\.channel <> 'whatsapp' OR c\.whatsapp_sender_id IS NULL OR EXISTS/);
    assert.match(sql, /primary_sender\.meta_phone_number_id=\$4::text/);
    assert.match(sql, /primary_sender\.meta_account_id=\$5::text/);
    assert.deepEqual(params, [[21,22,23,24], "2001", "2002", "1001", "1002"]);
    return { rows };
  }};
  assert.deepEqual(await repo.getOrdinaryFollowUpContactScope([21,22,23,24], { env: ENV, database }), [21,23,24]);
  rows = []; // Missing/unbound/primary/social rows stay eligible for discovery.
  assert.deepEqual(await repo.getOrdinaryFollowUpContactScope([21,22,23,24], { env: ENV, database }), [21,22,23,24]);
  assert.equal(calls, 2);
});

test("no sender probe on startup, empty scope, single-number or ambiguous configuration", async () => {
  const database = { query: async () => assert.fail("unexpected database probe") };
  assert.equal(await repo.getOrdinaryFollowUpContactScope(undefined, { env: ENV, database }), undefined);
  assert.deepEqual(await repo.getOrdinaryFollowUpContactScope([], { env: ENV, database }), []);
  for (const env of [ {}, {...ENV, NEUTRO_IDLE_MAINTENANCE_ALIGN_ENABLED: "false"},
    {...ENV, WHATSAPP_MULTI_NUMBER_READ_ENABLED: "false"},
    {...ENV, WHATSAPP_SECONDARY_WABA_ID: ""},
    {...ENV, WHATSAPP_SECONDARY_PHONE_NUMBER_ID: ENV.WHATSAPP_PHONE_NUMBER_ID} ]) {
    assert.deepEqual(await repo.getOrdinaryFollowUpContactScope([21], { env, database }), [21]);
  }
});

test("unexpected or invalid proof cannot silently exclude a contact", async () => {
  for (const reply of [{}, { rows: [{ contact_id: 99 }] }, { rows: [{ contact_id: true }] }, { rows: [{ contact_id: null }] }]) {
    await assert.rejects(repo.getOrdinaryFollowUpContactScope([1], {
      env: ENV, database: { query: async () => reply },
    }), /proof (?:invalid|unavailable)/);
  }
  await assert.rejects(repo.getOrdinaryFollowUpContactScope([1], {
    env: ENV, database: { query: async () => { throw Error("unavailable"); } },
  }), /unavailable/);
});

test("global and scoped SQL restrict the inbound seed by the very same sender rule", async t => {
  for (const [key, value] of Object.entries(ENV)) {
    const old = process.env[key]; process.env[key] = value;
    t.after(() => old === undefined ? delete process.env[key] : process.env[key] = old);
  }
  const seen = [];
  stub(t, pool, "query", async (sql, params) => { seen.push({ sql, params }); return { rows: [] }; });
  const inputs = { delayMinutes: [120], triggerMode: "all", activatedAt: "2026-12-01T00:00:00Z" };
  for (const contactIds of [undefined, [21,22]]) {
    await repo.findCandidates({ ...inputs, contactIds });
    await repo.getNextCandidateDueAt({ ...inputs, contactIds });
  }
  for (const [index, {sql, params}] of seen.entries()) {
    const seed = sql.slice(0, sql.indexOf("), conversation_state AS"));
    const phoneParam = index % 2 === 0 ? 7 : 6;
    assert.match(seed, /ordinary_seed\.id=recent\.contact_id/);
    assert.match(seed, /ordinary_seed\.channel IN \('whatsapp', 'facebook', 'instagram'\)/);
    assert.match(seed, /ordinary_seed\.whatsapp_sender_id IS NULL/);
    assert.ok(seed.includes(`primary_sender.meta_phone_number_id=$${phoneParam}::text`));
    assert.ok(seed.includes(`primary_sender.meta_account_id=$${phoneParam + 1}::text`));
    assert.ok(sql.slice(seed.length).includes(repo.primaryFollowUpSenderSql(`$${phoneParam}`, `$${phoneParam + 1}`)));
    assert.equal(params[phoneParam - 1], ENV.WHATSAPP_PHONE_NUMBER_ID);
    assert.equal(params[phoneParam], ENV.WHATSAPP_WABA_ID);
    if (index >= 2) assert.deepEqual(params.at(-1), [21,22]);
  }
});

function workerFixture(t, proof) {
  stub(t, clinicConfig, "automatedFollowUp", {
    enabled: true, delayMinutes: 120, triggerMode: "all", message: "Checking in",
    translations: { en: "Checking in", ms: "Checking in", zh: "Checking in" },
    imageUrl: "", quietHours: { enabled: false, start: "00:00", end: "07:00" },
    activatedAt: "2026-08-27T00:00:00Z",
  });
  const calls = [];
  const capture = (key, value) => { calls.push([key, value]); };
  const next = {
    ordinary: "2030-01-01T01:00:00.000Z", pricing: "2030-01-01T03:00:00.000Z",
    standalone: "2030-01-01T02:00:00.000Z", consent: "2030-01-01T04:00:00.000Z",
    recovery: "2030-01-01T00:00:00.000Z",
  };
  stub(t, repo, "primaryDiscoveryScopeEnabled", () => true);
  stub(t, repo, "getOrdinaryFollowUpContactScope", async ids => { capture("proof", ids); return proof(ids); });
  stub(t, repo, "findCandidates", async options => { capture("ordinary", options.contactIds); return []; });
  stub(t, repo, "getNextCandidateDueAt", async options => { capture("ordinary_due", options.contactIds); return next.ordinary; });
  stub(t, repo, "markStaleClaimsUnconfirmed", async () => { capture("global_recovery"); return []; });
  stub(t, repo, "getNextStaleClaimDueAt", async options => { capture("recovery_due", options.contactIds); return next.recovery; });
  stub(t, pricing, "runPricingReminders", async (_,__,scope) => { capture("pricing", scope.contactIds); return next.pricing; });
  let priority;
  stub(t, standalone, "runOnce", async (_,scope) => { capture("standalone", scope.contactIds); priority = scope.pricingPriorityContacts; return next.standalone; });
  stub(t, consent, "runFinalConsentPrompts", async (_,__,scope) => {
    assert.equal(scope.pricingPriorityContacts, priority);
    capture("consent", scope.contactIds); return next.consent;
  });
  return { calls, next, getPriority:()=>priority };
}

test("secondary-only wake skips both ordinary reads but preserves all independent deadlines", async t => {
  const { calls, next, getPriority } = workerFixture(t, () => []);
  const ids = [22,25];
  const result = await runAutomatedFollowUps({contactIds: ids});
  assert.deepEqual(calls, [["proof", ids], ["pricing", ids], ["standalone", ids], ["consent", ids], ["recovery_due", ids]]);
  assert.equal(result.nextDueAt, next.standalone);
  assert.equal(result.nextRecoveryAt, next.recovery);
  assert.equal(result.candidateCount, 0);
  assert.equal(getPriority(),undefined,"disabled consent cannot request near-due pricing hydration");
  assert.ok(snapshotPrimaryDiscovery().counters.some(x => x.key === "primary_discovery|secondary_only_skipped"));
});

test("enabled and activated final consent retains a shared price priority set", async t => {
  const {getPriority}=workerFixture(t,()=>[]);
  clinicConfig.automatedFollowUp={
    ...clinicConfig.automatedFollowUp,
    additionalSteps:[
      {delayMinutes:360,message:"Second"},
      {delayMinutes:1200,message:"Third"},
    ],
    consentRequest:{enabled:true,activatedAt:"2026-08-27T00:00:00Z"},
  };
  await runAutomatedFollowUps({contactIds:[22]});
  assert.ok(getPriority() instanceof Set);
});

test("mixed scope preserves primary/social ordinary discovery and passes the original scope to other lanes", async t => {
  const { calls, next } = workerFixture(t, () => [21,23]);
  const ids = [21,22,23];
  const result = await runAutomatedFollowUps({contactIds: ids});
  assert.deepEqual(calls, [["proof", ids], ["ordinary", [21,23]], ["pricing", ids],
    ["standalone", ids], ["consent", ids], ["ordinary_due", [21,23]], ["recovery_due", ids]]);
  assert.equal(result.nextDueAt, next.ordinary);
});

test("failed proof falls back to the original scope and preserves ordinary scheduling", async t => {
  const { calls, next } = workerFixture(t, () => { throw Error("read failed"); });
  const ids = [21,22];
  const result = await runAutomatedFollowUps({contactIds: ids});
  assert.deepEqual(calls, [["proof", ids], ["ordinary", ids], ["pricing", ids],
    ["standalone", ids], ["consent", ids], ["ordinary_due", ids], ["recovery_due", ids]]);
  assert.equal(result.nextDueAt, next.ordinary);
});

test("scheduled/global sweep and interrupted claim recovery never depend on sender proof", async t => {
  const { calls, next } = workerFixture(t, () => assert.fail("global sweep cannot be narrowed"));
  const result = await runAutomatedFollowUps();
  assert.deepEqual(calls.map(x => x[0]), ["global_recovery", "ordinary", "pricing", "standalone", "consent", "ordinary_due", "recovery_due"]);
  assert.ok(calls.every(x => x[1] === undefined));
  assert.equal(result.nextDueAt, next.ordinary);
  assert.equal(result.nextRecoveryAt, next.recovery);
});
