"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {Client}=require("pg");
const {loadMigrations,runMigrations}=require("../src/db/migrationRunner");
const cs=process.env.TEST_DATABASE_URL;
test("migration 095 sender AI image queue enforces business identity and privacy-safe erasure",
 {skip:!cs},async()=>{
 const db=new Client({connectionString:cs});
 const schema="ariel_media_"+process.pid+"_"+Date.now();
 await db.connect();
 try{
  await db.query("CREATE SCHEMA "+schema);
  await db.query("SET search_path TO "+schema);
  const pool={async connect(){
   const c=new Client({connectionString:cs});await c.connect();
   await c.query("SET search_path TO "+schema);
   return{query:(...a)=>c.query(...a),release:()=>c.end()};
  }};
  assert.ok(loadMigrations().at(-1).version>=118);
  await runMigrations(pool,{quiet:true});
  const sender=(await db.query(
   "INSERT INTO whatsapp_sender_accounts(sender_key,meta_phone_number_id,meta_account_id,display_name,state) "+
   "VALUES('neutro_secondary','100000000000002','200000000000002','Ariel','active') RETURNING id"
  )).rows[0].id;
  const contact=(await db.query(
   "INSERT INTO contacts(whatsapp_number,whatsapp_sender_id) VALUES('60125554444',$1) RETURNING id",
   [sender])).rows[0].id;
  const conversation=(await db.query(
   "INSERT INTO whatsapp_sender_conversations(sender_id,customer_wa_id,contact_id,state) "+
   "VALUES($1,'60125554444',$2,'bound') RETURNING id",[sender,contact])).rows[0].id;
  const inbound=(await db.query(
   "INSERT INTO messages(contact_id,role,content,whatsapp_message_id) "+
   "VALUES($1,'user','Can I see 9D BA?','wamid.qa-inbound') RETURNING id",
   [contact])).rows[0].id;
  await db.query(
   "INSERT INTO whatsapp_sender_message_context(message_id,conversation_id) VALUES($1,$2)",
   [inbound,conversation]);
  await assert.rejects(db.query(
   `INSERT INTO whatsapp_sender_ai_media_jobs
      (sender_id,contact_id,inbound_message_id,sequence_no,media_kind,image_url,expires_at)
    VALUES($1+999,$2,$3,0,'result','https://example.com/result.jpg',NOW()+INTERVAL '1 hour')`,
   [sender,contact,inbound]
  ),/foreign key constraint/);
  await db.query(
   `INSERT INTO whatsapp_sender_ai_media_jobs
      (sender_id,contact_id,inbound_message_id,sequence_no,media_kind,image_url,expires_at)
    VALUES($1,$2,$3,0,'result','https://example.com/result.jpg',NOW()+INTERVAL '1 hour')`,
   [sender,contact,inbound]);
  assert.equal((await db.query(
   "SELECT COUNT(*)::int AS n FROM whatsapp_sender_ai_media_jobs"
  )).rows[0].n,1);
  // CI-only isolated PostgreSQL coverage of the combined guard and its
  // correlated sender-policy projection. This never uses production credentials.
  const media=require('../src/services/whatsappSecondaryAiMediaQueue');
  const policy=require('../src/services/whatsappSecondaryPolicyService');
  // Validate the scheduler's actual SQL against isolated CI PostgreSQL. A
  // preparation hold supersedes the older retry, but an ordinary due job
  // must not conceal a different job's future effective retry or expiry.
  const deadlineArgs=['neutro_secondary','100000000000002','200000000000002'];
  const future=(await db.query(`UPDATE whatsapp_sender_ai_media_jobs
   SET next_attempt_at=NOW()-INTERVAL '1 minute',
       preparation_retry_not_before=NOW()+INTERVAL '8 minutes',
       expires_at=NOW()+INTERVAL '30 minutes',media_kind='promotion',solicited_pricing=TRUE
   WHERE contact_id=$1 RETURNING id,preparation_retry_not_before,expires_at`,[contact])).rows[0];
  const timestamp=value=>new Date(value).getTime();
  let deadline=(await db.query(media.RECOVERY_DEADLINE_SQL,deadlineArgs)).rows[0];
  assert.equal(timestamp(deadline.next_pending_at),timestamp(future.preparation_retry_not_before));
  assert.equal(timestamp(deadline.next_solicited_at),timestamp(future.preparation_retry_not_before));
  assert.equal(timestamp(deadline.next_future_pending_at),timestamp(future.preparation_retry_not_before));
  assert.equal(timestamp(deadline.next_priority_pending_at),timestamp(future.preparation_retry_not_before));
  assert.equal(timestamp(deadline.next_pending_expiry_at),timestamp(future.expires_at));
  const ordinary=(await db.query(`INSERT INTO whatsapp_sender_ai_media_jobs
    (sender_id,contact_id,inbound_message_id,sequence_no,media_kind,image_url,next_attempt_at,expires_at)
    VALUES($1,$2,$3,1,'promotion','https://example.com/ordinary.jpg',NOW()-INTERVAL '2 minutes',NOW()+INTERVAL '4 minutes')
    RETURNING id,next_attempt_at,expires_at`,[sender,contact,inbound])).rows[0];
  deadline=(await db.query(media.RECOVERY_DEADLINE_SQL,deadlineArgs)).rows[0];
  assert.equal(timestamp(deadline.next_pending_at),timestamp(ordinary.next_attempt_at));
  assert.equal(timestamp(deadline.next_future_pending_at),timestamp(future.preparation_retry_not_before));
  assert.equal(timestamp(deadline.next_pending_expiry_at),timestamp(ordinary.expires_at));
  assert.equal(timestamp(deadline.next_priority_pending_at),timestamp(future.preparation_retry_not_before),
   'an overdue unsolicited promotion does not block its own backoff');
  const inboundCreated=(await db.query('SELECT created_at FROM messages WHERE id=$1',[inbound])).rows[0].created_at;
  const oldInbound=(await db.query("UPDATE messages SET created_at=NOW()-INTERVAL '3 hours' WHERE id=$1 RETURNING created_at",[inbound])).rows[0].created_at;
  await db.query("UPDATE whatsapp_sender_ai_media_jobs SET media_kind='result',created_at=$2 WHERE id=$1",[ordinary.id,oldInbound]);
  deadline=(await db.query(media.RECOVERY_DEADLINE_SQL,deadlineArgs)).rows[0];
  assert.equal(deadline.has_direct_result_pending,false,'the recent-result quiet-hours exception has elapsed');
  assert.equal(timestamp(deadline.next_priority_pending_at),timestamp(ordinary.next_attempt_at),
   'all result media preserves daytime recovery regardless of quiet-hours exception');
  await db.query('DELETE FROM whatsapp_sender_ai_media_jobs WHERE id=$1',[ordinary.id]);
  await db.query('UPDATE messages SET created_at=$2 WHERE id=$1',[inbound,inboundCreated]);
  await db.query(`UPDATE whatsapp_sender_ai_media_jobs SET preparation_retry_not_before=NULL,
   next_attempt_at=NOW(),expires_at=NOW()+INTERVAL '1 hour' WHERE id=$1`,[future.id]);

  await db.query('EXPLAIN '+media.stillValidSql({},'TRUE',true),[
   1,'neutro_secondary','100000000000002','200000000000002',new Date(0),'ads_only',new Date(0),
  ]);
  const combined=(await db.query(`SELECT
   (SELECT row_to_json(policy_snapshot) FROM
     (SELECT ${policy.SECONDARY_POLICY_SNAPSHOT_COLUMNS}) policy_snapshot) AS snapshot
   FROM contacts c
   JOIN whatsapp_sender_conversations sc ON sc.contact_id=c.id AND sc.sender_id=c.whatsapp_sender_id
   JOIN whatsapp_sender_accounts sa ON sa.id=sc.sender_id
   WHERE c.id=$1`,[contact])).rows[0].snapshot;
  const standalone=(await db.query(policy.SECONDARY_POLICY_SNAPSHOT_SQL,[
   contact,'60125554444','neutro_secondary','100000000000002','200000000000002',
  ])).rows[0];
  assert.equal(combined.sender_key,standalone.sender_key);
  assert.equal(String(combined.sender_conversation_id),String(standalone.sender_conversation_id));
  assert.equal(new Date(combined.latest_inbound_at).getTime(),new Date(standalone.latest_inbound_at).getTime());
  // Exercise the actual worker guard with an eligible fresh, solicited promotion.
  await db.query("UPDATE contacts SET mode='ai',needs_attention=FALSE,channel='whatsapp' WHERE id=$1",[contact]);
  await db.query("UPDATE messages SET source_created_at=NOW() WHERE id=$1",[inbound]);
  const job=(await db.query("UPDATE whatsapp_sender_ai_media_jobs SET state='claimed',media_kind='promotion',solicited_pricing=TRUE WHERE contact_id=$1 RETURNING id",[contact])).rows[0];
  const args=[job.id,'neutro_secondary','100000000000002','200000000000002',new Date(0),'all_contacts',new Date(0)];
  const guardSql=media.stillValidSql({},'TRUE',true);
  const eligible=(await db.query(guardSql,args)).rows;
  assert.equal(eligible.length,1);
  assert.equal(eligible[0].allowed,true);
  assert.equal(String(eligible[0].secondary_policy_snapshot.whatsapp_sender_id),String(sender));
  assert.equal(String(eligible[0].secondary_policy_snapshot.sender_conversation_id),String(conversation));
  const env={WHATSAPP_MULTI_NUMBER_READ_ENABLED:'true',WHATSAPP_SENDER_SCOPED_INGRESS_ENABLED:'true',
   WHATSAPP_SECONDARY_INBOX_ONLY_ENABLED:'true',WHATSAPP_SECONDARY_POLICY_EVALUATION_ENABLED:'true',
   WHATSAPP_PHONE_NUMBER_ID:'100000000000001',WHATSAPP_WABA_ID:'200000000000001',
   WHATSAPP_SECONDARY_SENDER_KEY:'neutro_secondary',WHATSAPP_SECONDARY_PHONE_NUMBER_ID:'100000000000002',
   WHATSAPP_SECONDARY_WABA_ID:'200000000000002'};
  const preview=policy.previewSecondaryFreeformPolicyFromSnapshot(eligible[0],{snapshot:eligible[0].secondary_policy_snapshot,env});
  assert.equal(preview.policyAllowed,true);
  assert.deepEqual(preview,await policy.previewSecondaryFreeformPolicy(eligible[0],{database:db,env}));
  await db.query("UPDATE contacts SET whatsapp_opt_out_at=NOW() WHERE id=$1",[contact]);
  assert.equal((await db.query(guardSql,args)).rows.length,0);
  await db.query("DELETE FROM messages WHERE id=$1",[inbound]);
  assert.equal((await db.query(
   "SELECT COUNT(*)::int AS n FROM whatsapp_sender_ai_media_jobs"
  )).rows[0].n,0);
 }finally{
  await db.query("SET search_path TO public").catch(()=>{});
  await db.query("DROP SCHEMA IF EXISTS "+schema+" CASCADE").catch(()=>{});
  await db.end();
 }
});
