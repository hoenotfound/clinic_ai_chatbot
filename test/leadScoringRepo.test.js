const test = require("node:test");
const assert = require("node:assert/strict");

const { pool } = require("../src/db/db");
const { CONVERSATION_LOCK_NAMESPACE } = require("../src/db/conversationLock");
const realtimeEvents = require("../src/utils/realtimeEvents");
const leadScoringRepo = require("../src/db/leadScoringRepo");

test("candidate query applies activation, three limits, and completed-pass boundary", async (t) => {
  const originalQuery = pool.query;
  t.after(() => {
    pool.query = originalQuery;
  });
  let captured = null;
  pool.query = async (sql, params) => {
    captured = { sql, params };
    return { rows: [] };
  };

  await leadScoringRepo.findCandidates({
    inactivityMinutes: 10,
    maxConversationMinutes: 60,
    maxMessages: 40,
    activatedAt: "2026-08-28T00:00:00.000Z",
    limit: 5,
  });

  assert.match(captured.sql, /s\.status = 'completed'/);
  assert.match(captured.sql, /m\.created_at >= \$4::timestamptz/);
  // Importing old WhatsApp chats must never kick off scoring at startup.
  assert.match(captured.sql, /segment\.customer_message_count > 0/);
  assert.match(captured.sql, /NOT EXISTS \(\s*SELECT 1 FROM whatsapp_sender_coexistence_history_messages archival\s+WHERE archival\.message_id = m\.id/);
  assert.match(captured.sql, /l\.created_at AS journey_started_at/);
  assert.match(captured.sql, /l\.started_message_id IS NOT NULL AND m\.id >= l\.started_message_id/);
  assert.match(captured.sql, /l\.started_message_id IS NULL AND m\.created_at >= l\.created_at/);
  assert.match(captured.sql, /segment\.message_count >= \$3/);
  assert.match(captured.sql, /segment\.started_at <= now\(\) - \(\$2::integer/);
  assert.match(captured.sql, /latest\.created_at <= now\(\) - \(\$1::integer/);
  assert.match(captured.sql, /existing\.attempts >= 3/);
  assert.deepEqual(captured.params, [10, 60, 40, "2026-08-28T00:00:00.000Z", 5,
    process.env.WHATSAPP_SECONDARY_SENDER_KEY || "neutro_secondary", null]);
  assert.match(captured.sql, /whatsapp_free_entry_referrals ads_ref/);
  assert.match(captured.sql, /ads_sender.sender_key IS DISTINCT FROM \$6/);
});

test("message activity scopes candidate selection without changing eligibility gates", async (t) => {
  const original = pool.query;
  t.after(() => { pool.query = original; });
  const calls = [];
  pool.query = async (sql, params) => { calls.push({sql, params}); return {rows: []}; };
  const settings = { inactivityMinutes: 10, maxConversationMinutes: 60,
    maxMessages: 40, activatedAt: "2026-08-28T00:00:00Z" };
  await leadScoringRepo.findCandidates({...settings, contactIds: [14, 22]});
  assert.match(calls[0].sql, /AND l\.contact_id = ANY\(\$8::integer\[\]\)/);
  assert.deepEqual(calls[0].params[7], [14, 22]);
  assert.equal(calls[0].params.length, 8);
  assert.match(calls[0].sql, /segment\.customer_message_count > 0/);
  assert.match(calls[0].sql, /existing\.attempts >= 3/);
  assert.match(calls[0].sql, /ads_sender.sender_key IS DISTINCT FROM \$6/);
  assert.deepEqual(await leadScoringRepo.findCandidates({...settings, contactIds: []}), []);
  await assert.rejects(leadScoringRepo.findCandidates({...settings, contactIds: ["14"]}), /integer IDs/);
  assert.equal(calls.length, 1, "empty/invalid scopes must not become global scans");
});

test("transcript is limited to the current lead journey", async (t) => {
  const originalQuery = pool.query;
  t.after(() => {
    pool.query = originalQuery;
  });
  let captured = null;
  pool.query = async (sql, params) => {
    captured = { sql, params };
    return {
      rows: [
        { id: 55, role: "user", content: "Newest" },
        { id: 42, role: "assistant", content: "Journey start" },
      ],
    };
  };

  const journeyStartedAt = "2026-08-28T01:00:00.000Z";
  const transcript = await leadScoringRepo.getTranscript(
    14,
    42,
    journeyStartedAt,
    55,
    80
  );

  assert.match(captured.sql, /\$2::integer IS NOT NULL AND id >= \$2/);
  assert.match(captured.sql, /\$2::integer IS NULL AND created_at >= \$3::timestamptz/);
  assert.match(captured.sql, /id <= \$4/);
  assert.deepEqual(captured.params, [14, 42, journeyStartedAt, 55, 80]);
  assert.deepEqual(transcript.map((message) => message.id), [42, 55]);
});

test("claim is atomic, idempotent, and checks the latest message again", async (t) => {
  const originalQuery = pool.query;
  t.after(() => {
    pool.query = originalQuery;
  });
  let captured = null;
  pool.query = async (sql, params) => {
    captured = { sql, params };
    return { rows: [{ id: 101, attempts: 1 }] };
  };

  const claim = await leadScoringRepo.claimCandidate({
    lead_id: 8,
    contact_id: 14,
    through_message_id: 55,
    trigger_type: "message_ceiling",
  });

  assert.equal(claim.id, 101);
  assert.match(captured.sql, /ON CONFLICT \(lead_id, through_message_id\) DO UPDATE/);
  assert.match(captured.sql, /ORDER BY m\.id DESC LIMIT 1/);
  assert.match(captured.sql, /lead_temperature_scores\.attempts \+ 1/);
  assert.deepEqual(captured.params, [8, 55, "message_ceiling", 14]);
});

test("a new message supersedes an in-flight result without changing the lead", async (t) => {
  const originalConnect = pool.connect;
  const originalPublish = realtimeEvents.publish;
  t.after(() => {
    pool.connect = originalConnect;
    realtimeEvents.publish = originalPublish;
  });
  const queries = [];
  pool.connect = async () => ({
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (/FROM lead_temperature_scores s/.test(sql)) {
        return { rows: [{ id: 110, status: "processing", contact_id: 14 }] };
      }
      if (/SELECT l\.\*/.test(sql)) {
        return { rows: [{ id: 8, latest_message_id: 56, is_closed: false }] };
      }
      return { rows: [] };
    },
    release: () => {},
  });
  realtimeEvents.publish = () => assert.fail("superseded scores should not publish");

  const result = await leadScoringRepo.completeScore({
    scoreId: 110,
    leadId: 8,
    throughMessageId: 55,
    triggerType: "inactivity",
    score: {
      temperature: "hot",
      confidence: "high",
      reason: "Booking request",
      evidenceMessageIds: [55],
      provider: "gemini",
      model: "test",
      promptVersion: "v1",
    },
  });

  assert.equal(result.status, "superseded");
  const scoreUpdate = queries.find(({ sql }) => /SET status = 'superseded'/.test(sql));
  assert.ok(scoreUpdate);
  assert.match(scoreUpdate.sql, /evidence_message_ids = \$5::jsonb/);
  assert.equal(scoreUpdate.params[4], "[55]");
  assert.equal(queries.some(({ sql }) => /UPDATE leads/.test(sql)), false);
  assert.equal(queries.some(({ sql }) => /INSERT INTO lead_activities/.test(sql)), false);
});

test("a high-confidence score updates only an unlocked lead and writes an audit activity", async (t) => {
  const originalConnect = pool.connect;
  const originalPublish = realtimeEvents.publish;
  t.after(() => {
    pool.connect = originalConnect;
    realtimeEvents.publish = originalPublish;
  });
  const queries = [];
  pool.connect = async () => ({
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (/FROM lead_temperature_scores s/.test(sql)) {
        return { rows: [{ id: 111, status: "processing", contact_id: 14 }] };
      }
      if (/SELECT l\.\*/.test(sql)) {
        return { rows: [{ id: 8, latest_message_id: 55, is_closed: false, temperature: "warm", temperature_locked: false }] };
      }
      if (/UPDATE leads/.test(sql)) {
        return { rows: [{ id: 8, temperature: "hot", temperature_source: "ai" }] };
      }
      return { rows: [] };
    },
    release: () => {},
  });
  const published = [];
  realtimeEvents.publish = (event, payload) => published.push({ event, payload });

  const result = await leadScoringRepo.completeScore({
    scoreId: 111,
    leadId: 8,
    throughMessageId: 55,
    triggerType: "time_ceiling",
    score: {
      temperature: "hot",
      confidence: "high",
      reason: "The customer accepted tomorrow.",
      evidenceMessageIds: [55],
      provider: "gemini",
      model: "test",
      promptVersion: "v1",
    },
  });

  assert.equal(result.applied, true);
  const lockIndex = queries.findIndex(({ sql }) => /pg_advisory_xact_lock/.test(sql));
  const leadReadIndex = queries.findIndex(({ sql }) => /SELECT l\.\*/.test(sql));
  assert.ok(lockIndex > -1 && lockIndex < leadReadIndex);
  assert.deepEqual(queries[lockIndex].params, [CONVERSATION_LOCK_NAMESPACE, 14]);
  const update = queries.find(({ sql }) => /UPDATE leads/.test(sql));
  assert.match(update.sql, /temperature_locked = false/);
  assert.match(update.sql, /temperature_source = 'ai'/);
  assert.match(update.sql,/whatsapp_sender_followup_treatment_state verified/);
  assert.match(update.sql,/sender.sender_key='neutro_secondary'/);
  assert.match(update.sql,/verified.status='selected'/);
  assert.match(update.sql,/THEN leads.treatment_interest ELSE COALESCE\(\$4, leads.treatment_interest\) END/);

  assert.doesNotMatch(update.sql, /stage_id/);
  const scoreUpdate = queries.find(({ sql }) => /SET status = 'completed'/.test(sql));
  assert.ok(scoreUpdate);
  assert.match(scoreUpdate.sql, /evidence_message_ids = \$5::jsonb/);
  assert.equal(scoreUpdate.params[4], "[55]");
  const activity = queries.find(({ sql }) => /INSERT INTO lead_activities/.test(sql));
  assert.match(activity.sql, /'AI scoring'/);
  assert.equal(activity.params[2].applied, true);
  assert.deepEqual(published, [{ event: "pipeline_changed", payload: { leadId: 8, reason: "lead_scored" } }]);
});

test("secondary verified-treatment protection also applies to ordinary AI-scoring summaries",()=>{
 const fs=require("node:fs");
 const path=require("node:path");
 const source=fs.readFileSync(path.join(__dirname,"../src/db/leadScoringRepo.js"),"utf8");
 // Two branches update lead scoring, depending on whether the temperature
 // is changed. Both must protect customer-selected secondary treatments.
 assert.match(source,/THEN leads.treatment_interest ELSE COALESCE\(\$4, leads.treatment_interest\) END/);
 assert.match(source,/THEN leads.treatment_interest ELSE COALESCE\(\$3, leads.treatment_interest\) END/);
 assert.match(source,/scoped.whatsapp_sender_id=sender.id/);
 assert.match(source,/verified.contact_id=leads.contact_id/);
});

test("marking a score failed reports when the third attempt is terminal", async (t) => {
  const originalQuery = pool.query;
  t.after(() => {
    pool.query = originalQuery;
  });
  let captured = null;
  pool.query = async (sql, params) => {
    captured = { sql, params };
    return {
      rows: [{ id: 120, lead_id: 8, through_message_id: 55, attempts: 3 }],
    };
  };

  const failure = await leadScoringRepo.markScoreFailed(120, new Error("provider unavailable"));

  assert.match(captured.sql, /RETURNING id, lead_id, through_message_id, attempts/);
  assert.deepEqual(captured.params, [120, "provider unavailable"]);
  assert.equal(failure.terminal, true);
  assert.equal(failure.attempts, 3);
});

test("terminal failure recovery only selects current open unanswered snapshots with no Telegram row", async (t) => {
  const originalQuery = pool.query;
  t.after(() => {
    pool.query = originalQuery;
  });
  let captured = null;
  pool.query = async (sql, params) => {
    captured = { sql, params };
    return {
      rows: [{ lead_id: 8, through_message_id: 55, attempts: 3 }],
    };
  };

  const failures = await leadScoringRepo.findTerminalFailuresNeedingAlert({ limit: 5 });

  assert.equal(failures.length, 1);
  assert.match(captured.sql, /failed\.status = 'failed'/);
  assert.match(captured.sql, /failed\.attempts >= 3/);
  assert.match(captured.sql, /l\.is_closed = false/);
  assert.match(captured.sql, /FROM telegram_summary_alerts alert/);
  assert.match(captured.sql, /archival\.message_id = failed\.through_message_id/);
  assert.match(captured.sql, /newer_customer\.role = 'user'/);
  assert.match(captured.sql, /newer_score\.through_message_id > failed\.through_message_id/);
  assert.deepEqual(captured.params, [5, null]);
  assert.match(captured.sql, /recovery_sender.sender_key IS DISTINCT FROM 'neutro_secondary'/);
  assert.match(captured.sql, /ads_first.source_created_at/);
});
