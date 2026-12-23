const test = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("pg");

if (process.env.TEST_DATABASE_URL && !process.env.DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}

const { pool } = require("../src/db/db");
const contacts = require("../src/db/contactsRepo");
const followUps = require("../src/db/followUpRepo");
const { followUpAttentionAllowedSql } = require("../src/utils/aiReviewPolicy");

test("Postgres resumes an answered staff-handoff cycle without bypassing review or reply windows", {
  skip: !process.env.TEST_DATABASE_URL,
}, async (t) => {
  const client = new Client({ connectionString: process.env.TEST_DATABASE_URL, ssl: false });
  const schema = `handoff_followup_${process.pid}_${Date.now()}`;
  const oldQuery = pool.query;
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    await client.query(`
      CREATE TABLE contacts (
        id integer PRIMARY KEY, channel text NOT NULL, whatsapp_number text,
        whatsapp_sender_id integer,
        whatsapp_opt_out_at timestamptz, whatsapp_marketing_opt_out_at timestamptz,
        social_opt_out_at timestamptz, social_marketing_opt_out_at timestamptz,
        channel_user_id text, mode text NOT NULL DEFAULT 'ai',
        takeover_by text, takeover_at timestamptz,
        needs_attention boolean NOT NULL DEFAULT false, attention_reason text,
        delivery_attention_dismissed_at timestamptz,
        delivery_attention_message_id integer,
        is_unread boolean DEFAULT false, updated_at timestamptz DEFAULT now()
      );
      CREATE TABLE whatsapp_sender_accounts (
        id integer PRIMARY KEY, meta_phone_number_id text, meta_account_id text
      );
      CREATE TABLE messages (
        id integer PRIMARY KEY, contact_id integer NOT NULL REFERENCES contacts(id),
        role text NOT NULL, content text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(), sent_by_username text,
        delivery_status text, whatsapp_message_id text,
        is_automated_follow_up boolean NOT NULL DEFAULT false,
        automated_follow_up_for_message_id integer, automated_follow_up_step integer,
        automated_follow_up_parent_message_id integer,
        whatsapp_template jsonb, pricing_reminder_anchor_id integer,
        media_key text,media_url text,media_base64 text,media_mime_type text
      );
      CREATE TABLE scheduled_messages(message_id integer);
      CREATE TABLE ai_review_items (
        id bigserial PRIMARY KEY, contact_id integer, inbound_message_id integer,
        summary text, category text, status text, created_at timestamptz DEFAULT now(),
        resolved_at timestamptz
      );
      CREATE TABLE pipeline_stages (
        id integer PRIMARY KEY, stage_type text, system_key text
      );
      CREATE TABLE leads (
        id integer PRIMARY KEY, contact_id integer NOT NULL REFERENCES contacts(id),
        stage_id integer, treatment_interest text, is_closed boolean DEFAULT false,
        appointment_status text, created_at timestamptz DEFAULT now()
      );
      -- The production follow-up selector reads the current lead's
      -- authenticated creative; no ad data is required for these staff/spacing
      -- fixtures, but the relation must exist in the isolated test schema.
      CREATE TABLE lead_attributions (
        id BIGSERIAL PRIMARY KEY,
        lead_id INTEGER,
        source TEXT,
        headline TEXT,
        body TEXT,
        attributed_at TIMESTAMPTZ DEFAULT now()
      );
      CREATE TABLE outbound_message_evidence (
        message_id integer PRIMARY KEY, contact_id integer, channel text, origin text,
        accepted boolean NOT NULL
      );
      CREATE TABLE follow_up_ai_decisions (
        id bigserial PRIMARY KEY, contact_id integer,
        trigger_message_id integer, follow_up_step integer, action text,
        reason text, topic text, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE whatsapp_follow_up_policy_holds (
        contact_id INTEGER NOT NULL,
        trigger_message_id INTEGER NOT NULL,
        follow_up_step INTEGER NOT NULL,
        reason TEXT NOT NULL,
        retry_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY(contact_id,trigger_message_id,follow_up_step)
      );
      INSERT INTO contacts (
        id, channel, whatsapp_number, mode, takeover_by, takeover_at,
        needs_attention, attention_reason
      ) VALUES (
        330, 'whatsapp', '60122253333', 'human', 'staff',
        now() - interval '3 hours 5 minutes',
        true, 'AI handed off this conversation.'
      );
      INSERT INTO messages (id,contact_id,role,content,created_at,sent_by_username,delivery_status)
      VALUES
        (1100,330,'user','Can I arrange a visit?',now() - interval '5 hours',NULL,NULL),
        (1101,330,'assistant','Let me check',now() - interval '4 hours',NULL,'read'),
        (1102,330,'assistant','You can arrange a trial appointment',
          now() - interval '3 hours','staff','read');
      UPDATE messages SET whatsapp_message_id='wamid.staff.1102' WHERE id=1102;
      INSERT INTO follow_up_ai_decisions
        (contact_id, trigger_message_id, follow_up_step, action, reason)
      VALUES (330,1101,1,'skip','Cancelled because clinic staff took over');
    `);
    // Exercise the actual additive production migration in this isolated schema.
    await client.query(require("node:fs").readFileSync(require("node:path").join(__dirname,"../src/db/migrations/140_customer_reply_language_preference.sql"),"utf8"));
    // Keep isolated Postgres fixtures aligned with the booking follow-up hold.
    // Real production schema already defines both tables.
    await client.query(`
      CREATE TABLE IF NOT EXISTS leads (
        id INTEGER PRIMARY KEY, contact_id INTEGER,
        created_at TIMESTAMPTZ DEFAULT now(), appointment_status TEXT
      );
      CREATE TABLE IF NOT EXISTS lead_activities (
        id BIGSERIAL PRIMARY KEY, lead_id INTEGER, metadata JSONB
      );
    `);

    pool.query = client.query.bind(client);

    const settings = {
      delayMinutes: [120, 360, 1200],
      triggerMode: "all",
      activatedAt: new Date(Date.now() - 48 * 3600000).toISOString(),
      limit: 25,
    };
    const candidateIds = async () =>
      (await followUps.findCandidates(settings)).map((row) => row.trigger_message_id);
    assert.deepEqual(await candidateIds(), [],
      "an actual staff-owned chat must not generate follow-ups");

    const restored = await contacts.returnToAi(330);
    assert.equal(restored.mode, "ai");
    assert.equal(restored.needs_attention, false);
    assert.deepEqual(await candidateIds(), [1102],
      "FU1 should qualify from the confirmed staff response, not the cancelled AI anchor");

    // A verified primary sender must remain eligible, whereas an explicitly
    // secondary-tagged contact must never be selected by the legacy worker.
    // Test the actual SQL query rather than just its generated text.
    const previousPrimaryPhone = process.env.WHATSAPP_PHONE_NUMBER_ID;
    const previousPrimaryWaba = process.env.WHATSAPP_WABA_ID;
    try {
      process.env.WHATSAPP_PHONE_NUMBER_ID = "test-primary-phone";
      process.env.WHATSAPP_WABA_ID = "test-primary-waba";
      await client.query(`INSERT INTO whatsapp_sender_accounts
        (id, meta_phone_number_id, meta_account_id) VALUES
        (1, 'test-primary-phone', 'test-primary-waba'),
        (2, 'test-secondary-phone', 'test-secondary-waba')`);
      await client.query("UPDATE contacts SET whatsapp_sender_id=1 WHERE id=330");
      assert.deepEqual(await candidateIds(), [1102],
        "verified primary sender must retain normal follow-up eligibility");
      await client.query("UPDATE contacts SET whatsapp_sender_id=2 WHERE id=330");
      assert.deepEqual(await candidateIds(), [],
        "secondary sender must be excluded from the legacy follow-up scheduler");
    } finally {
      await client.query("UPDATE contacts SET whatsapp_sender_id=NULL WHERE id=330");
      if (previousPrimaryPhone === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID;
      else process.env.WHATSAPP_PHONE_NUMBER_ID = previousPrimaryPhone;
      if (previousPrimaryWaba === undefined) delete process.env.WHATSAPP_WABA_ID;
      else process.env.WHATSAPP_WABA_ID = previousPrimaryWaba;
    }

    // A previously accepted primary follow-up anchor cannot override an
    // explicit marketing-only or global STOP, even if it remains within 24h.
    await client.query("UPDATE contacts SET whatsapp_marketing_opt_out_at=now() WHERE id=330");
    assert.deepEqual(await candidateIds(), [],
      "marketing-only opt-out must exclude otherwise eligible primary follow-ups");
    await client.query(`UPDATE contacts SET whatsapp_marketing_opt_out_at=NULL,
      whatsapp_opt_out_at=now() WHERE id=330`);
    assert.deepEqual(await candidateIds(), [],
      "global opt-out must exclude otherwise eligible primary follow-ups");
    await client.query("UPDATE contacts SET whatsapp_opt_out_at=NULL WHERE id=330");
    assert.deepEqual(await candidateIds(), [1102],
      "restoring consent in isolated test fixture restores normal primary candidate selection");

    // Provider acceptance is the actual send boundary. An unknown outcome or
    // unsubmitted staff draft cannot trigger the worker, even when Attention
    // has been cleared and FU1 is already due.
    await client.query("UPDATE messages SET delivery_status='unknown' WHERE id=1102");
    assert.deepEqual(await candidateIds(), [],
      "unknown staff delivery must not authorize a follow-up");
    await client.query("UPDATE messages SET delivery_status='pending' WHERE id=1102");
    assert.deepEqual(await candidateIds(), [1102],
      "a provider-accepted pending send is a valid follow-up anchor");
    await client.query("UPDATE messages SET whatsapp_message_id=NULL WHERE id=1102");
    assert.deepEqual(await candidateIds(), [],
      "a pending draft with no provider ID is not accepted");
    await client.query("UPDATE messages SET whatsapp_message_id='wamid.staff.1102',delivery_status='read' WHERE id=1102");
    assert.deepEqual(await candidateIds(), [1102]);

    // Simulate a legacy AI-owned contact with an unresolved handoff flag.
    // Without a reliable original handoff boundary it must fail closed until
    // staff explicitly reviews and dismisses the attention warning.
    await client.query(`UPDATE contacts SET needs_attention=true,
      attention_reason='AI handed off this conversation.' WHERE id=330`);
    assert.deepEqual(await candidateIds(), [],
      "AI mode alone is not permission to ignore unresolved attention");
    const dismissed = await contacts.dismissAttentionAndReviews(330);
    assert.equal(dismissed.needs_attention, false);
    assert.deepEqual(await candidateIds(), [1102]);

    // Pending clinical reviews must stop the sequence independently of the
    // single contact-level attention flag, including after it gets cleared.
    await client.query(`INSERT INTO ai_review_items
      (contact_id,inbound_message_id,summary,category,status)
      VALUES (330,1100,'Need a treatment suitability review','clinical','pending')`);
    await client.query(`UPDATE contacts SET needs_attention=false,
      attention_reason=NULL WHERE id=330`);
    assert.deepEqual(await candidateIds(), []);
    const decision = await client.query(`SELECT ${followUpAttentionAllowedSql("c")}
      AS allowed FROM contacts c WHERE id=330`);
    assert.equal(decision.rows[0].allowed,false);
    await client.query(`UPDATE ai_review_items SET status='resolved' WHERE contact_id=330`);
    assert.deepEqual(await candidateIds(), [1102]);

    // A full 24-hour expiry still blocks normal free-form follow-ups. Any
    // extended template follows its separate consent and billing checks.
    await client.query(`UPDATE messages SET created_at=now() - interval '25 hours'
      WHERE id=1100`);
    assert.deepEqual(await candidateIds(), []);

    await t.test("enabled primary discovery preserves eligible contacts and exact deadlines on PostgreSQL", async () => {
      // Run the actual PR selectors against the isolated CI database schema.
      // Use the real sender/conversation constraints, not a mocked query result.
      const fs = require("node:fs");
      const path = require("node:path");
      await client.query("ALTER TABLE whatsapp_sender_accounts ADD COLUMN state TEXT NOT NULL DEFAULT 'active'");
      for (const migration of [
        "081_whatsapp_sender_conversation_identity.sql",
        "083_whatsapp_sender_binding_integrity.sql",
      ]) {
        await client.query(fs.readFileSync(path.join(__dirname, "../src/db/migrations", migration), "utf8"));
      }

      const flags = {
        NEUTRO_IDLE_MAINTENANCE_ALIGN_ENABLED: "true",
        WHATSAPP_MULTI_NUMBER_READ_ENABLED: "true",
        WHATSAPP_PHONE_NUMBER_ID: "1001",
        WHATSAPP_WABA_ID: "1002",
        WHATSAPP_SECONDARY_PHONE_NUMBER_ID: "2001",
        WHATSAPP_SECONDARY_WABA_ID: "2002",
      };
      const originalFlags = Object.fromEntries(Object.keys(flags).map(name => [name, process.env[name]]));
      Object.assign(process.env, flags);
      try {
        assert.equal(followUps.primaryDiscoveryScopeEnabled(), true);
        await client.query(`
          INSERT INTO whatsapp_sender_accounts (id, meta_phone_number_id, meta_account_id)
          VALUES (101,'1001','1002'), (102,'2001','2002'), (103,'3001','3002')
        `);
        const now = Date.now();
        const fixtures = [
          // id, channel, sender, minutes since accepted outbound, opted out
          [341, "whatsapp", 101, 300, false], // verified primary, due
          [342, "whatsapp", 102, 540, false], // bound secondary, due only in its own worker
          [343, "whatsapp", null, 240, false], // unbound legacy primary, due
          [344, "facebook", null, 180, false], // Messenger, due
          [345, "instagram", null, 30, false], // Instagram, future deadline
          [346, "whatsapp", 102, 480, false], // secondary identity without a bound conversation
          [347, "whatsapp", 103, 420, false], // unknown sender, bound
          [348, "whatsapp", 101, 600, true], // opted-out primary
          [349, "instagram", null, 600, true], // opted-out social
          [350, "whatsapp", 101, 45, false], // primary, future deadline
        ];
        const expectedDeadlines = new Map();
        for (const [id, channel, sender, age, optedOut] of fixtures) {
          const number = channel === "whatsapp" ? `60123450${id}` : null;
          const outboundAt = new Date(now - age * 60_000);
          const inboundAt = new Date(outboundAt.getTime() - 10 * 60_000);
          await client.query(`
            INSERT INTO contacts
              (id, channel, whatsapp_number, whatsapp_sender_id, channel_user_id,
               whatsapp_opt_out_at, social_opt_out_at)
            VALUES ($1,$2,$3,$4,$5,$6,$7)
          `, [id, channel, number, sender, number ? null : `social-${id}`,
            optedOut && number ? outboundAt : null, optedOut && !number ? outboundAt : null]);
          await client.query(`
            INSERT INTO messages
              (id, contact_id, role, content, created_at, whatsapp_message_id, delivery_status)
            VALUES ($1,$2,'user','I am interested in this treatment',$3,$4,NULL),
                   ($5,$2,'assistant','We can explain the treatment in more detail',$6,$7,'read')
          `, [id * 10, id, inboundAt, `test-inbound-${id}`, id * 10 + 1, outboundAt,
            `test-outbound-${id}`]);
          expectedDeadlines.set(id, new Date(outboundAt.getTime() + 120 * 60_000).toISOString());
          if ([341,342,347,348,350].includes(id)) {
            await client.query(`
              INSERT INTO whatsapp_sender_conversations
                (sender_id,customer_wa_id,contact_id,state)
              VALUES ($1,$2,$3,'bound')
            `, [sender,number,id]);
          }
        }

        const ids = fixtures.map(([id]) => id);
        const requested = [...ids, 999]; // nonexistent contact must not be discarded as proof
        const retained = requested.filter(id => id !== 342);
        assert.deepEqual(await followUps.getOrdinaryFollowUpContactScope(requested), retained);
        assert.deepEqual(await followUps.getOrdinaryFollowUpContactScope([342]), [],
          "only a positively bound active secondary contact can skip both ordinary reads");
        assert.deepEqual(await followUps.getOrdinaryFollowUpContactScope([346,347,999]), [346,347,999],
          "unbound, unknown-sender and missing contacts must use the original discovery scope");
        await client.query("UPDATE whatsapp_sender_accounts SET state='disabled' WHERE id=102");
        assert.deepEqual(await followUps.getOrdinaryFollowUpContactScope([342]), [342],
          "an inactive sender cannot prove a secondary-only skip");
        await client.query("UPDATE whatsapp_sender_accounts SET state='active' WHERE id=102");

        const options = { ...settings, delayMinutes: [120] };
        const selected = async contactIds =>
          (await followUps.findCandidates({ ...options, contactIds })).map(row => row.contact_id);
        const deadline = async contactIds => {
          const value = await followUps.getNextCandidateDueAt({ ...options, contactIds });
          return value === null ? null : new Date(value).toISOString();
        };
        const expected = [341,343,344]; // IG/primary future replies not due yet
        const excluded = [342,346,347,348,349,999];

        // Prove the existing results first, with the extra optimization off.
        process.env.NEUTRO_IDLE_MAINTENANCE_ALIGN_ENABLED = "false";
        assert.equal(followUps.primaryDiscoveryScopeEnabled(), false);
        assert.deepEqual(await followUps.getOrdinaryFollowUpContactScope(requested), requested);
        assert.deepEqual(await selected(undefined), expected);
        assert.deepEqual(await selected(requested), expected);
        assert.equal(await deadline(undefined), expectedDeadlines.get(341));
        assert.equal(await deadline([345,350]), expectedDeadlines.get(350));

        // Enable early seed eligibility and compare the actual global and
        // narrowed queries to the same known deadlines and recipient set.
        process.env.NEUTRO_IDLE_MAINTENANCE_ALIGN_ENABLED = "true";
        assert.equal(followUps.primaryDiscoveryScopeEnabled(), true);
        assert.deepEqual(await selected(undefined), expected);
        assert.deepEqual(await selected(requested), expected);
        assert.deepEqual(await selected(retained), expected);
        assert.deepEqual(await selected(excluded), []);
        assert.equal(await deadline(undefined), expectedDeadlines.get(341));
        assert.equal(await deadline(requested), expectedDeadlines.get(341));
        assert.equal(await deadline(retained), expectedDeadlines.get(341));
        assert.equal(await deadline([345,350]), expectedDeadlines.get(350));
        assert.equal(await deadline(excluded), null);
        for (const id of [341,343,344,345,350]) {
          assert.equal(await deadline([id]), expectedDeadlines.get(id), `deadline preserved for contact ${id}`);
        }
      } finally {
        for (const [name, value] of Object.entries(originalFlags)) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
    });
  } finally {
    pool.query = oldQuery;
    await client.query("SET search_path TO public").catch(() => {});
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
    await client.end();
  }
});
