const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { pool } = require("../src/db/db");
const { CONVERSATION_LOCK_NAMESPACE } = require("../src/db/conversationLock");
const followUpRepo = require("../src/db/followUpRepo");

test("AI generation lease advances ordinary skips but honors terminal decisions", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "src/db/followUpAiLeaseRepo.js"),
    "utf8"
  );

  assert.match(source, /follow_up_ai_decisions decision/);
  assert.match(source, /decision\.trigger_message_id = anchor\.id/);
  assert.match(source, /terminalFollowUpDecisionSql\("decision"\)/);
  assert.match(source, /continuableFollowUpSkipSql\("d"\)/);
  assert.match(source, /decision\.follow_up_step = \$3 - 1/);
});

test("automated follow-up inserts take the conversation scoring lock and re-check staff attention", async (t) => {
  const originalQuery = pool.query;
  t.after(() => {
    pool.query = originalQuery;
  });

  pool.query = async (sql, params) => {
    assert.match(sql, new RegExp(`pg_advisory_xact_lock\\(${CONVERSATION_LOCK_NAMESPACE}`));
    assert.match(sql, /FROM messages inbound, conversation_lock/);
    assert.match(sql, /FROM messages outbound, latest_inbound/);
    assert.match(sql, /c\.needs_attention = false/);
    assert.deepEqual(params, [
      7,
      55,
      "Still interested?",
      "",
      1,
      null,
      120,
      "all",
      "2026-08-28T00:00:00.000Z",
      0,
      "fixed",
      "after_reply",
      120,
      null,
      null,
    ]);
    assert.match(sql, /automated_follow_up_step/);
    assert.match(sql, /automated_follow_up_target_service/);
    assert.match(sql, /automated_follow_up_targeting_recorded/);
    assert.match(sql, /automated_follow_up_message_mode/);
    assert.match(sql, /latest_lead\.is_closed = false/);
    assert.match(sql, /appointment_set.*visited/);
    assert.match(sql, /appointment_status.*set.*visited/);
    assert.match(sql, /appointment_status.*reschedule.*cancelled/);
    assert.match(sql, /COALESCE\(progress\.max_step, 0\) \+ 1 = \$5/);
    return { rows: [] };
  };

  const saved = await followUpRepo.saveIfStillEligible({
    contactId: 7,
    triggerMessageId: 55,
    content: "Still interested?",
    mediaUrl: "",
    delayMinutes: 120,
    triggerMode: "all",
    activatedAt: "2026-08-28T00:00:00.000Z",
  });

  assert.equal(saved, null);
});

test("later follow-up claims preserve spacing from the actual previous send", async (t) => {
  const originalQuery = pool.query;
  t.after(() => {
    pool.query = originalQuery;
  });

  pool.query = async (sql, params) => {
    assert.match(sql, /previous_follow_up AS/);
    assert.match(sql, /automated_follow_up_step = \$5 - 1/);
    assert.match(
      sql,
      /previous_follow_up\.created_at \+ \(\(\$7::integer - \$10::integer\) \* interval '1 minute'\)/
    );
    assert.match(sql, /GREATEST\(/);
    assert.deepEqual(params, [
      7,
      55,
      "Second follow-up",
      "",
      2,
      null,
      480,
      "all",
      "2026-08-28T00:00:00.000Z",
      120,
      "fixed",
      "after_reply",
      120,
      null,
      null,
    ]);
    return { rows: [] };
  };

  await followUpRepo.saveIfStillEligible({
    contactId: 7,
    triggerMessageId: 55,
    content: "Second follow-up",
    mediaUrl: "",
    stepIndex: 2,
    delayMinutes: 480,
    previousDelayMinutes: 120,
    triggerMode: "all",
    activatedAt: "2026-08-28T00:00:00.000Z",
  });
});

test("automated follow-up discovery excludes conversations already waiting for staff", async (t) => {
  const originalQuery = pool.query;
  t.after(() => {
    pool.query = originalQuery;
  });

  pool.query = async (sql, params) => {
    assert.match(sql, /JOIN contacts c ON c\.id = recent\.contact_id/);
    assert.match(sql, /c\.needs_attention = false/);
    assert.match(sql, /previous_outbound/);
    assert.match(sql, /recent_inbound\.id <= latest_inbound\.id/);
    assert.match(sql, /recent_inbound\.id > previous_outbound\.id/);
    assert.match(sql, /service_inbound\.id <= latest_inbound\.id/);
    assert.match(
      sql,
      /service_inbound\.created_at >=\s*latest_inbound\.created_at - interval '24 hours'/
    );
    assert.match(sql, /AS recent_service_messages/);
    assert.match(sql, /latest_lead\.is_closed = false/);
    assert.match(sql, /appointment_set.*visited/);
    assert.match(sql, /appointment_status.*set.*visited/);
    assert.match(sql, /appointment_status.*reschedule.*cancelled/);
    assert.match(sql, /previous_follow_up_created_at/);
    assert.match(sql, /next_follow_up_step - 1/);
    assert.match(sql, /GREATEST\(/);
    assert.deepEqual(params, [
      [120],
      "all",
      "2026-08-28T00:00:00.000Z",
      25,
      ["after_reply"],
      [120],
      process.env.WHATSAPP_PHONE_NUMBER_ID || "",
      process.env.WHATSAPP_WABA_ID || "",
    ]);
    return { rows: [] };
  };

  const candidates = await followUpRepo.findCandidates({
    delayMinutes: 120,
    triggerMode: "all",
    activatedAt: "2026-08-28T00:00:00.000Z",
    limit: 25,
  });

  assert.deepEqual(candidates, []);
});


test("follow-up discovery preselects only recently inbound contacts before expensive joins", async (t) => {
  const originalQuery = pool.query;
  t.after(() => { pool.query = originalQuery; });
  const calls = [];
  pool.query = async (sql, params) => {
    calls.push({ sql, params });
    assert.match(sql, /WITH recent_inbound_contacts AS MATERIALIZED/);
    assert.match(sql, /SELECT DISTINCT recent\.contact_id\s+FROM messages recent/);
    assert.match(sql, /recent\.role = 'user'/);
    assert.match(sql, /recent\.created_at > now\(\) - interval '23 hours 50 minutes'/);
    assert.match(sql, /FROM recent_inbound_contacts recent\s+JOIN contacts c ON c\.id = recent\.contact_id/);
    // Keep the original last-inbound, primary-sender, consent, and claim guards.
    assert.match(sql, /latest_inbound\.created_at > now\(\) - interval '23 hours 50 minutes'/);
    assert.match(sql, /primary_sender\.meta_phone_number_id/);
    assert.match(sql, /primary_sender\.meta_account_id/);
    assert.match(sql, /whatsapp_marketing_opt_out_at IS NULL/);
    return { rows: [{ due_at: null }] };
  };
  await followUpRepo.findCandidates({
    delayMinutes: [120], triggerMode: "all",
    activatedAt: "2026-10-01T00:00:00.000Z",
  });
  await followUpRepo.getNextCandidateDueAt({
    delayMinutes: [120], triggerMode: "all",
    activatedAt: "2026-10-01T00:00:00.000Z",
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].params.length, 8);
  assert.equal(calls[1].params.length, 7);
});

test("pre-expiry timing uses the shared deadline and current customer inbound", async (t) => {
  const originalQuery = pool.query;
  t.after(() => { pool.query = originalQuery; });
  pool.query = async (sql, params) => {
    assert.ok(sql.includes("latest_inbound_created_at"));
    assert.ok(sql.includes("AT TIME ZONE"));
    assert.ok(sql.includes("interval '120 minutes'"));
    assert.ok(sql.includes("($5::text[])[next_follow_up_step] = 'before_window_expiry'"));
    assert.deepEqual(params, [
      [1320], "all", "2026-10-07T00:00:00.000Z", 25,
      ["before_window_expiry"], [120],
      process.env.WHATSAPP_PHONE_NUMBER_ID || "",
      process.env.WHATSAPP_WABA_ID || "",
    ]);
    return { rows: [] };
  };
  await followUpRepo.findCandidates({
    delayMinutes: [1320], timingModes: ["before_window_expiry"],
    beforeWindowExpiryMinutes: [120], triggerMode: "all",
    activatedAt: "2026-10-07T00:00:00.000Z", limit: 25,
  });
});

test("pre-expiry nonfinal steps preserve the configured previous-send gap", async (t) => {
  const originalQuery = pool.query;
  t.after(() => { pool.query = originalQuery; });
  pool.query = async (sql) => {
    assert.ok(sql.includes("previous_follow_up_created_at"));
    assert.ok(sql.includes("next_follow_up_step - 1"));
    assert.ok(sql.includes("interval '120 minutes'"));
    assert.ok(sql.includes("($5::text[])[next_follow_up_step] = 'before_window_expiry'"));
    return { rows: [] };
  };
  await followUpRepo.findCandidates({
    delayMinutes: [720, 1080], timingModes: ["after_reply", "before_window_expiry"],
    beforeWindowExpiryMinutes: [120, 360], triggerMode: "all",
    activatedAt: "2026-10-07T00:00:00.000Z", limit: 25,
  });
});

test("next follow-up due calculation excludes booked visited and closed latest leads", async (t) => {
  const originalQuery = pool.query;
  t.after(() => {
    pool.query = originalQuery;
  });

  let capturedSql = "";
  pool.query = async (sql) => {
    capturedSql = sql;
    return { rows: [{ due_at: null }] };
  };

  await followUpRepo.getNextCandidateDueAt({
    delayMinutes: [120, 480],
    triggerMode: "all",
    activatedAt: "2026-08-28T00:00:00.000Z",
  });

  assert.match(capturedSql, /latest_lead\.is_closed = false/);
  assert.match(capturedSql, /COALESCE\(latest_lead\.stage_type, 'open'\) = 'open'/);
  assert.match(capturedSql, /appointment_set.*visited/);
  assert.match(capturedSql, /appointment_status.*set.*visited/);
  assert.match(capturedSql, /appointment_status.*reschedule.*cancelled/);
  assert.match(capturedSql, /previous_follow_up_created_at/);
  assert.match(capturedSql, /next_follow_up_step - 1/);
  assert.match(capturedSql, /GREATEST\(/);
});


test("primary final claim binds current customer inbound before checking staff and cancellation",async(t)=>{
 const original=pool.query;
 t.after(()=>{pool.query=original;});
 pool.query=async(sql,params)=>{
  assert.match(sql,/JOIN LATERAL \(\s*SELECT inbound\.id,inbound\.content,inbound\.created_at/);
  assert.match(sql,/\) latest_inbound ON true/);
   assert.match(sql,/latest_inbound ON true/);
  assert.match(sql,/cancellation_review\.status='pending'/);
  assert.deepEqual(params,[137,233]);
  return {rows:[{eligible:false}]};
 };
 assert.equal(await followUpRepo.isClaimStillEligible({messageId:233,contactId:137}),false);
});

test("final claim eligibility rechecks newer messages and lead completion under the conversation lock", async (t) => {
  const originalQuery = pool.query;
  t.after(() => {
    pool.query = originalQuery;
  });

  pool.query = async (sql, params) => {
    assert.match(
      sql,
      new RegExp(`pg_advisory_xact_lock\\(${CONVERSATION_LOCK_NAMESPACE}`)
    );
    assert.match(sql, /m\.automated_follow_up_for_message_id IS NOT NULL/);
    assert.match(sql, /JOIN messages anchor/);
    assert.match(sql, /follow_up_ai_decisions decision/);
    assert.match(sql, /decision\.trigger_message_id = anchor\.id/);
    assert.match(sql, /newer\.role = 'user'/);
    assert.match(sql, /newer\.is_automated_follow_up = false/);
    assert.match(sql, /latest_lead\.is_closed = false/);
    assert.match(sql, /appointment_set.*visited/);
    assert.deepEqual(params, [22, 120]);
    return { rows: [{ eligible: true }] };
  };

  const eligible = await followUpRepo.isClaimStillEligible({
    contactId: 22,
    messageId: 120,
  });

  assert.equal(eligible, true);
});

test("discarding an unsent final claim only removes a still-unaccepted automated follow-up", async (t) => {
  const originalQuery = pool.query;
  t.after(() => {
    pool.query = originalQuery;
  });

  pool.query = async (sql, params) => {
    assert.match(
      sql,
      new RegExp(`pg_advisory_xact_lock\\(${CONVERSATION_LOCK_NAMESPACE}`)
    );
    assert.match(sql, /DELETE FROM messages/);
    assert.match(sql, /is_automated_follow_up = true/);
    assert.match(sql, /automated_follow_up_for_message_id IS NOT NULL/);
    assert.match(sql, /delivery_status IS NULL/);
    assert.match(sql, /whatsapp_message_id IS NULL/);
    assert.deepEqual(params, [22, 120]);
    return {
      rows: [
        {
          id: 120,
          contact_id: 22,
          delivery_status: null,
          whatsapp_message_id: null,
        },
      ],
    };
  };

  const discarded = await followUpRepo.discardUnsentClaim({
    contactId: 22,
    messageId: 120,
  });

  assert.equal(discarded.id, 120);
  assert.equal(discarded.contact_id, 22);
});


test("social follow-up video companion persists a durable MP4 attachment", async (t) => {
  const originalQuery = pool.query;
  t.after(() => {
    pool.query = originalQuery;
  });

  pool.query = async (sql, params) => {
    assert.match(sql, /media_key/);
    assert.match(sql, /media_mime_type/);
    assert.match(sql, /is_automated_follow_up/);
    assert.match(sql, /automated_follow_up_parent_message_id/);
    assert.match(sql, /parent\.automated_follow_up_for_message_id IS NOT NULL/);
    assert.deepEqual(params, [
      23,
      129,
      "clients/neutro/messages/23/service-video.mp4",
      "video/mp4",
    ]);
    return {
      rows: [{
        id: 131,
        contact_id: 23,
        has_media_attachment: true,
        media_mime_type: "video/mp4",
      }],
    };
  };

  const saved = await followUpRepo.saveSocialVideoCompanion({
    contactId: 23,
    parentMessageId: 129,
    mediaKey: "clients/neutro/messages/23/service-video.mp4",
    mediaMimeType: "video/mp4",
  });

  assert.equal(saved.id, 131);
  assert.equal(saved.has_media_attachment, true);
});

test("discarding an unsent social follow-up image only removes an unaccepted companion", async (t) => {
  const originalQuery = pool.query;
  t.after(() => {
    pool.query = originalQuery;
  });

  pool.query = async (sql, params) => {
    assert.match(
      sql,
      new RegExp(`pg_advisory_xact_lock\\(${CONVERSATION_LOCK_NAMESPACE}`)
    );
    assert.match(sql, /DELETE FROM messages/);
    assert.match(sql, /automated_follow_up_for_message_id IS NULL/);
    assert.match(sql, /content = ''/);
    assert.match(sql, /media_url IS NOT NULL/);
    assert.match(sql, /delivery_status IS NULL/);
    assert.match(sql, /whatsapp_message_id IS NULL/);
    assert.deepEqual(params, [23, 130]);
    return {
      rows: [
        {
          id: 130,
          contact_id: 23,
          delivery_status: null,
          whatsapp_message_id: null,
        },
      ],
    };
  };

  const discarded = await followUpRepo.discardUnsentSocialImageCompanion({
    contactId: 23,
    messageId: 130,
  });

  assert.equal(discarded.id, 130);
  assert.equal(discarded.contact_id, 23);
});

test("real follow-up repository permits OGG WhatsApp and MP3 social voice notes, not arbitrary audio", async (t) => {
  const previousQuery = pool.query;
  t.after(() => { pool.query = previousQuery; });
  const statements = [];
  pool.query = async (sql, params) => {
    statements.push({ sql, params });
    return { rows: [] };
  };
  const base = {
    contactId: 7,
    triggerMessageId: 55,
    content: "🎤 [Automated voice note, en; transcript] Hello there",
    mediaUrl: null,
    mediaKey: "clients/neutro/messages/follow-up-config/voice.ogg",
    mediaMimeType: "audio/ogg",
    delayMinutes: 120,
    triggerMode: "all",
    activatedAt: "2026-08-28T00:00:00.000Z",
  };
  const claimed = await followUpRepo.saveIfStillEligible(base);
  assert.equal(claimed, null);
  assert.equal(statements.length, 1);
  assert.match(statements[0].sql, /INSERT INTO messages/);
  assert.equal(statements[0].params[13], base.mediaKey);
  assert.equal(statements[0].params[14], "audio/ogg");

  await followUpRepo.saveIfStillEligible({
    ...base,
    mediaKey: "clients/neutro/messages/follow-up-config/voice-preview.mp3",
    mediaMimeType: "audio/mpeg",
  });
  assert.equal(statements.length, 2);
  assert.equal(statements[1].params[14], "audio/mpeg");
  await assert.rejects(
    followUpRepo.saveIfStillEligible({ ...base, mediaMimeType: "image/jpeg" }),
    /Invalid automated follow-up step or delay/
  );
  assert.equal(statements.length, 2, "unsupported attachments must never reach SQL");
});


test("confirmed-undelivered social audio can atomically become one text fallback", async (t) => {
  const previousQuery = pool.query;
  t.after(() => { pool.query = previousQuery; });
  const paramsSeen = [];
  pool.query = async (sql, params) => {
    assert.match(sql, /pg_advisory_xact_lock/);
    assert.match(sql, /m\.media_mime_type = 'audio\/mpeg'/);
    assert.match(sql, /m\.delivery_status IS NULL/);
    assert.match(sql, /m\.whatsapp_message_id IS NULL/);
    assert.match(sql, /social_provider_message_ids/);
    assert.match(sql, /media_key = NULL, media_mime_type = NULL/);
    assert.match(sql, /c\.channel IN \('facebook', 'instagram'\)/);
    paramsSeen.push(params);
    return { rows: [{ id: 802, contact_id: 801, content: params[2],
      media_mime_type: null, has_media_attachment: false }] };
  };
  const updated = await followUpRepo.replaceUnsentSocialVoiceWithText({
    contactId: 801, messageId: 802, content: "Checking in",
    messageMode: "fixed",
  });
  assert.equal(updated.content, "Checking in");
  assert.deepEqual(paramsSeen, [[801, 802, "Checking in", "fixed"]]);
  await assert.rejects(() => followUpRepo.replaceUnsentSocialVoiceWithText({
    contactId: 801, messageId: 802, content: "", messageMode: "fixed",
  }), /Invalid social voice text fallback/);
  assert.equal(paramsSeen.length, 1);
});

test("scoped recovery deadlines read only affected contacts; global recovery is unchanged", async t => {
  const calls = [];
  t.mock.method(pool, "query", async (sql, args) => {
    calls.push({ sql, args });
    return { rows: [{ due_at: "2030-01-01T00:00:00Z" }] };
  });
  assert.equal(await followUpRepo.getNextStaleClaimDueAt({
    olderThanMinutes: 10, contactIds: [22, 21, 22],
  }), "2030-01-01T00:00:00Z");
  assert.match(calls[0].sql, /contact_id = ANY\(\$2::int\[\]\)/);
  assert.deepEqual(calls[0].args, [10, [22, 21]]);
  await followUpRepo.getNextStaleClaimDueAt({ olderThanMinutes: 10 });
  assert.doesNotMatch(calls[1].sql, /contact_id = ANY/);
  assert.deepEqual(calls[1].args, [10]);
  await assert.rejects(followUpRepo.getNextStaleClaimDueAt({
    olderThanMinutes: 10, contactIds: ["invalid"],
  }), /positive integer IDs/);
  assert.equal(calls.length, 2);
});
