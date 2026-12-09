"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("pg");
const { latestRecordedSalesStateSql } = require("../src/utils/pendingAcceptedAppointmentFollowUp");
const { getActiveLeadForContact } = require("../src/db/pipelineRepo");
const { persistSalesFollowUpIntent } = require("../src/utils/neutroAiReplyAuthority");

test("sales state SQL includes the complete bounded numeric ID pattern", () => {
  const sql = latestRecordedSalesStateSql("l.id", "l.contact_id");
  assert.ok(sql.includes("a.metadata->>'inboundMessageId' ~ '^[1-9][0-9]{0,17}$'"));
  assert.ok(sql.includes("THEN (a.metadata->>'inboundMessageId')::bigint END"));
});

const connectionString = process.env.TEST_DATABASE_URL;
test("real PostgreSQL: active lead lookup and conditional sales reopen preserve appointment context", {
  skip: !connectionString,
}, async () => {
  const db = new Client({ connectionString });
  await db.connect();
  try {
    // Session-local fixtures in the CI test database; no production connection.
    await db.query([
      "CREATE TEMP TABLE pipeline_stages(id INT PRIMARY KEY, name TEXT, stage_type TEXT, system_key TEXT);",
      "CREATE TEMP TABLE leads(id INT PRIMARY KEY, contact_id INT, stage_id INT, is_closed BOOLEAN, appointment_status TEXT, appointment_at TIMESTAMPTZ, created_at TIMESTAMPTZ);",
      "CREATE TEMP TABLE messages(id BIGINT PRIMARY KEY, contact_id INT, role TEXT, content TEXT, whatsapp_customer_mutation TEXT, is_forwarded BOOLEAN, created_at TIMESTAMPTZ DEFAULT NOW());",
      "CREATE TEMP TABLE lead_activities(id SERIAL PRIMARY KEY, lead_id INT, activity_type TEXT, description TEXT, actor TEXT, metadata JSONB);",
      "INSERT INTO pipeline_stages VALUES(1,'New','open','new');",
      "INSERT INTO leads VALUES(10,101,1,false,'set','2026-12-24T05:30:00Z',NOW()-INTERVAL '1 day'),(11,102,1,false,'none',NULL,NOW()-INTERVAL '1 day'),(12,101,1,true,'none',NULL,NOW());",
      "INSERT INTO messages(id,contact_id,role,content,whatsapp_customer_mutation,is_forwarded) VALUES(100,101,'user','Not a customer',NULL,false),(101,101,'user','Forwarded',NULL,true),(102,101,'user','Edited','edited',false),(103,102,'user','Other contact',NULL,false),(104,101,'assistant','Staff message',NULL,false),(105,101,'user','How much?',NULL,false),(106,102,'user','How much?',NULL,false);",
    ].join("\n"));

    const record = (sourceId, state, leadId = 10) => db.query(
      "INSERT INTO lead_activities(lead_id,metadata) VALUES($1,jsonb_build_object('outcome','customer_sales_followup_state','inboundMessageId',$2::text,'state',$3::text))",
      [leadId, sourceId, state]
    );
    await record("100", "non_customer");
    for (const invalid of ["105junk", "105.0", "0", "0105", "-105", "", "999999999999999999999999999"]) {
      await record(invalid, "declined");
    }
    for (const invalidSource of ["101", "102", "103", "104"]) {
      await record(invalidSource, "declined");
    }

    const lookup = (id) => getActiveLeadForContact(id, db, { includeSalesState: true });
    let lead = await lookup(101);
    assert.equal(lead.id, 10, "closed lead must not replace the active one");
    assert.equal(lead.appointment_status, "set");
    assert.equal(lead.appointment_at.toISOString(), "2026-12-24T05:30:00.000Z");
    assert.equal(lead.sales_followup_state, "non_customer", "ignore invalid IDs, forwarded/edited messages and other contacts");
    assert.equal((await lookup(102)).sales_followup_state, null);
    assert.equal(await lookup(999), null);
    assert.equal((await getActiveLeadForContact(101, db)).appointment_status, "set");

    // Exercise the real conditional INSERT that embeds the same SQL helper.
    const database = { connect: async () => ({ query: db.query.bind(db), release() {} }) };
    const reopen = (contactId, inboundId) => persistSalesFollowUpIntent({
      database, contactId, inboundId, customerText: "How much?",
      intent: "reopened", onlyNonCustomer: true,
    });
    assert.equal(await reopen(102, 106), false, "cannot reopen without a recorded non-customer state");
    assert.equal(await reopen(101, 105), true);
    assert.equal(await reopen(101, 105), false, "idempotent on replay");
    lead = await lookup(101);
    assert.equal(lead.sales_followup_state, "reopened");
    assert.equal(lead.appointment_status, "set");
    assert.equal(lead.appointment_at.toISOString(), "2026-12-24T05:30:00.000Z");
    assert.equal((await lookup(102)).sales_followup_state, null);
  } finally {
    await db.end();
  }
});
