const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");
const {
  createStaffAppointmentAcceptanceService,
} = require("../src/services/staffAppointmentAcceptanceService");

const databaseUrl = process.env.TEST_DATABASE_URL;

test("Postgres accepts only the latest recent verified staff offer, preserves confirmed bookings and queues one alert", {
  skip: !databaseUrl,
}, async () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  const client = await pool.connect();
  const schema = "staff_accept_" + process.pid + "_" + Date.now();
  let created = false;
  const alerts = [];
  try {
    await client.query("CREATE SCHEMA " + schema);
    created = true;
    await client.query("SET search_path TO " + schema);
    await client.query([
      "CREATE TABLE contacts (id INT PRIMARY KEY, mode TEXT, needs_attention BOOLEAN DEFAULT false, attention_reason TEXT, updated_at TIMESTAMPTZ DEFAULT now());",
      "CREATE TABLE messages (id INT PRIMARY KEY, contact_id INT, role TEXT, content TEXT, sent_by_username TEXT, is_automated_follow_up BOOLEAN DEFAULT false, delivery_status TEXT, whatsapp_message_id TEXT, created_at TIMESTAMPTZ DEFAULT now());",
      "CREATE TABLE leads (id INT PRIMARY KEY, contact_id INT, appointment_status TEXT, appointment_at TIMESTAMPTZ, stage_id INT, is_closed BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT now());",
      "CREATE TABLE lead_activities (id SERIAL PRIMARY KEY, lead_id INT, activity_type TEXT, description TEXT, actor TEXT, metadata JSONB, created_at TIMESTAMPTZ DEFAULT now());",
      "CREATE TABLE ai_review_items (contact_id INT, status TEXT, category TEXT);",
      "INSERT INTO contacts (id, mode) VALUES (372, 'ai');",
      "INSERT INTO leads (id, contact_id, appointment_status, appointment_at, stage_id) VALUES (116, 372, 'set', '2026-10-17T07:30:00Z', 3);",
      "INSERT INTO messages (id, contact_id, role, content, sent_by_username, whatsapp_message_id, delivery_status) VALUES (1475, 372, 'assistant', 'Hi 你好，星期六，4点的时间你方便吗？', 'clinic-staff', 'wamid.1475', 'delivered');",
      "INSERT INTO messages (id, contact_id, role, content) VALUES (1476, 372, 'user', 'Ok');",
    ].join("\n"));

    const service = createStaffAppointmentAcceptanceService({
      database: { connect: async () => ({ query: client.query.bind(client), release() {} }) },
      lockContactAlertQueue: async () => {},
      sendBookingReadyAlert: async (input) => { alerts.push(input); return { status: "queued" }; },
      wakeAlertQueue: () => {},
      sendWebPush: () => {},
      publish: () => {},
    });
    const accepted = await service(372, 1476, "Ok");
    assert.equal(accepted.leadId, 116);
    const lead = (await client.query("SELECT appointment_status, appointment_at FROM leads WHERE id=116")).rows[0];
    assert.equal(lead.appointment_status, "set");
    assert.equal(new Date(lead.appointment_at).toISOString(), "2026-10-17T07:30:00.000Z");
    assert.equal(alerts.length, 1);
    const contact = (await client.query("SELECT needs_attention, attention_reason FROM contacts WHERE id=372")).rows[0];
    assert.equal(contact.needs_attention, true);
    assert.match(contact.attention_reason, /Booking ready:/);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM lead_activities")).rows[0].n, 1);
    assert.equal(await service(372, 1476, "Ok"), null);
    assert.equal(alerts.length, 1);

    // A later customer acknowledgement must not accept that older staff offer.
    await client.query("INSERT INTO messages (id, contact_id, role, content) VALUES (1477, 372, 'user', 'Thanks'), (1478, 372, 'user', 'Ok')");
    assert.equal(await service(372, 1478, "Ok"), null);
    assert.equal(alerts.length, 1);
    // An intervening unrelated assistant answer also blocks stale inference.
    await client.query("INSERT INTO messages (id, contact_id, role, content) VALUES (1479, 372, 'assistant', 'You are welcome'), (1480, 372, 'user', 'Ok')");
    assert.equal(await service(372, 1480, "Ok"), null);

    // The actual strict Neutro query must recover the two-message alternative
    // only when all three messages belong to the same currently bound sender.
    await client.query(`
      ALTER TABLE contacts ADD COLUMN whatsapp_sender_id INT;
      ALTER TABLE messages ADD COLUMN whatsapp_customer_mutation TEXT,
        ADD COLUMN is_forwarded BOOLEAN DEFAULT FALSE,
        ADD COLUMN media_mime_type TEXT, ADD COLUMN media_url TEXT;
      CREATE TABLE whatsapp_sender_message_context(message_id INT PRIMARY KEY,conversation_id INT);
      CREATE TABLE whatsapp_sender_conversations(id INT PRIMARY KEY,contact_id INT,sender_id INT,state TEXT);
      CREATE TABLE whatsapp_sender_coexistence_history_messages(sender_id INT,message_id INT);
    `);
    const strictAlerts=[];
    const strictService=createStaffAppointmentAcceptanceService({
      database:{connect:async()=>({query:client.query.bind(client),release(){}})},
      lockContactAlertQueue:async()=>{},
      sendBookingReadyAlert:async input=>{strictAlerts.push(input);return {status:"queued"};},
      wakeAlertQueue(){},sendWebPush(){},publish(){},
      config:{businessType:"tcm_clinic",businessName:"Neutro Sense TCM Centre",
        hours:{weekly:{sunday:{open:"10:00",close:"18:00"}}}},
      now:()=>new Date("2026-11-29T07:32:00Z"),
    });
    for(const [i,kind] of ["same","other_sender","imported","same_rejected_time"].entries()){
      const contactId=373+i, leadId=117+i, first=1500+i*10, conv=100+i*2;
      await client.query("INSERT INTO contacts(id,mode,whatsapp_sender_id) VALUES($1,'ai',9)",[contactId]);
      await client.query("INSERT INTO leads(id,contact_id,appointment_status,appointment_at,stage_id) VALUES($1,$2,'set','2026-11-29T03:32:00Z',3)",[leadId,contactId]);
      await client.query("INSERT INTO whatsapp_sender_conversations VALUES($1,$2,9,'bound'),($3,$2,10,'bound')",[conv,contactId,conv+1]);
      await client.query(`INSERT INTO messages(id,contact_id,role,content,sent_by_username,whatsapp_message_id,delivery_status,created_at) VALUES
        ($1,$4,'assistant','Dear can u make it Dec 20 at 12pm?','WhatsApp Business App','wamid.offer','delivered','2026-11-29T07:25:00Z'),
        ($2,$4,'assistant',$5,'WhatsApp Business App','wamid.rejection','delivered','2026-11-29T07:25:01Z'),
        ($3,$4,'user','Can',NULL,'wamid.acceptance',NULL,'2026-11-29T07:32:00Z')`,
        [first,first+1,first+2,contactId,kind==="same_rejected_time"?"12pm not available ya":"130pm not available ya"]);
      await client.query("INSERT INTO whatsapp_sender_message_context VALUES($1,$4),($2,$5),($3,$5)",
        [first,first+1,first+2,kind==="other_sender"?conv+1:conv,conv]);
      if(kind==="imported")await client.query("INSERT INTO whatsapp_sender_coexistence_history_messages VALUES(9,$1)",[first]);
      const outcome=await strictService(contactId,first+2,"Can");
      const activities=(await client.query("SELECT metadata FROM lead_activities WHERE lead_id=$1",[leadId])).rows;
      if(kind==="same"){
        assert.equal(outcome?.leadId,leadId);
        assert.equal(activities.length,1);
        assert.equal(activities[0].metadata.staffMessageId,first);
        assert.equal(strictAlerts.length,1);
        assert.equal(await strictService(contactId,first+2,"Can"),null);
      }else{
        assert.equal(outcome,null,kind);
        assert.equal(activities.length,0,kind);
      }
      const current=(await client.query("SELECT appointment_status,appointment_at FROM leads WHERE id=$1",[leadId])).rows[0];
      assert.equal(current.appointment_status,"set");
      assert.equal(current.appointment_at.toISOString(),"2026-11-29T03:32:00.000Z");
    }
    assert.equal(strictAlerts.length,1);

    // Replay the compact staff offer that caused sales reminders in production,
    // using the real acceptance transaction and shared SQL send guard.
    await client.query("CREATE TABLE outbound_message_evidence(message_id INT,origin TEXT)");
    await client.query("INSERT INTO contacts(id,mode,whatsapp_sender_id) VALUES(390,'ai',9)");
    await client.query("INSERT INTO leads(id,contact_id,appointment_status,stage_id) VALUES(140,390,'none',2)");
    await client.query("INSERT INTO whatsapp_sender_conversations VALUES(190,390,9,'bound')");
    const staffText="Hi dear\n这个星期天\n1130am 可以吗？☺️";
    await client.query("INSERT INTO messages(id,contact_id,role,content,sent_by_username,whatsapp_message_id,delivery_status,created_at) VALUES(1800,390,'assistant',$1,'WhatsApp Business App','wamid.compactstaff',NULL,'2026-12-08T02:07:49.591Z'),(1801,390,'user','可以',NULL,'wamid.compactacceptance',NULL,'2026-12-08T02:22:32.894Z')",[staffText]);
    await client.query("INSERT INTO whatsapp_sender_message_context VALUES(1800,190),(1801,190)");
    const config=require("../src/config/clinicConfig");
    const {pendingAcceptedAppointmentAllowedSql}=require("../src/utils/pendingAcceptedAppointmentFollowUp");
    const original={businessType:config.businessType,businessName:config.businessName,aiPricingIntentMode:config.aiPricingIntentMode};
    const compactAlerts=[];
    const compactService=createStaffAppointmentAcceptanceService({
      database:{connect:async()=>({query:client.query.bind(client),release(){}})},
      lockContactAlertQueue:async()=>{},
      sendBookingReadyAlert:async input=>{compactAlerts.push(input);return {status:"queued"};},
      wakeAlertQueue(){},sendWebPush(){},publish(){},
      config:{businessType:"tcm_clinic",businessName:"Neutro Sense TCM Centre",hours:{weekly:{sunday:{open:"10:00",close:"18:00"}}}},
      now:()=>new Date("2026-12-08T02:22:32.894Z"),
    });
    try{
      Object.assign(config,{businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled"});
      const guard="SELECT "+pendingAcceptedAppointmentAllowedSql("c")+" AS eligible FROM contacts c WHERE c.id=390";
      assert.equal((await client.query(guard)).rows[0].eligible,true);
      assert.equal((await compactService(390,1801,"可以"))?.leadId,140);
      const activities=(await client.query("SELECT metadata FROM lead_activities WHERE lead_id=140")).rows;
      assert.equal(activities.length,1);
      assert.equal(activities[0].metadata.outcome,"staff_time_accepted");
      assert.equal(activities[0].metadata.staffMessageId,1800);
      assert.equal((await client.query(guard)).rows[0].eligible,false);
      assert.equal(await compactService(390,1801,"可以"),null);
      assert.equal(compactAlerts.length,1);
      const current=(await client.query("SELECT appointment_status,appointment_at FROM leads WHERE id=140")).rows[0];
      assert.equal(current.appointment_status,"none");
      assert.equal(current.appointment_at,null);
      await client.query("INSERT INTO lead_activities(lead_id,activity_type,description,actor,metadata) VALUES(140,'updated','Reviewed','Staff',$1::jsonb)",[JSON.stringify({outcome:"booking_hold_resolved"})]);
      assert.equal((await client.query(guard)).rows[0].eligible,true);
    }finally{Object.assign(config,original);}

  } finally {
    try {
      if (created) {
        await client.query("SET search_path TO public");
        await client.query("DROP SCHEMA " + schema + " CASCADE");
      }
    } finally {
      client.release();
      await pool.end();
    }
  }
});
