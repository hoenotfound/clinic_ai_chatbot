"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {Client}=require("pg");
const {runMigrations}=require("../src/db/migrationRunner");
const {normalizeTemplate,templateSignature}=require("../src/services/whatsappTemplateService");
for(const [key,value] of Object.entries({
 WHATSAPP_SECONDARY_LEGACY_STAFF_MODE_ENABLED:"true",
 WHATSAPP_SECONDARY_LEGACY_STAFF_ACTIVATED_AT:"2026-11-12T03:28:30.879Z",
 WHATSAPP_SECONDARY_131060_RECOVERY_ENABLED:"true",
 WHATSAPP_SECONDARY_131060_RECOVERY_ACTIVATED_AT:"2026-11-12T03:28:30.879Z",
}))process.env[key]=value;
const general=require("../src/services/neutroSecondaryGeneralMarketingSql");
const {APPROVED,pinned}=require("../src/services/neutroSecondaryGeneralMarketingTemplates");
const marketing=require("../src/services/whatsappSecondaryMarketingFollowUpService");
const secondaryPolicy=require("../src/services/whatsappSecondaryPolicyService");

test("exactly 12 separately approved static marketing templates are pinned",()=>{
 assert.equal(Object.keys(APPROVED).length,4);
 for(const slot of [48,66,96,144])for(const lang of ["zh_CN","en_US","ms"]){
  const expected=pinned(slot,lang);
  assert.ok(expected && expected.signature && expected.id);
  assert.ok(expected.body.length>45 && expected.body.length<1024);
  assert.doesNotMatch(expected.body,/STOP PROMOTIONS|停止优惠|停止優惠|Balas STOP/i);
  const equivalent=normalizeTemplate({id:expected.id,name:expected.name,
    language:expected.language,status:"APPROVED",category:"MARKETING",
    components:[{type:"BODY",text:expected.body}]});
  assert.equal(expected.signature,templateSignature(equivalent));
  assert.equal(equivalent.sendable,true);
 }
 assert.equal(pinned(72,"zh_CN"),null);
 assert.equal(pinned(48,"fr"),null);
});

test("generic marketing requires separately enabled switch and explicit billing acknowledgement",()=>{
 const activation="2026-11-12T07:00:00.000Z";
 const base={WHATSAPP_SECONDARY_GENERAL_SIX_DAY_ACTIVATED_AT:activation,
  WHATSAPP_SECONDARY_GENERAL_SIX_DAY_ENABLED:"true",
  WHATSAPP_SECONDARY_GENERAL_SIX_DAY_BILLING_APPROVED:"true",
  WHATSAPP_SECONDARY_AUTOMATION_AUDIENCE:"all_contacts",
  WHATSAPP_SECONDARY_ALL_AI_REPLY_ACTIVATED_AT:activation,
  WHATSAPP_SECONDARY_ALL_AUTOMATION_ACTIVATED_AT:activation,
 };
 assert.equal(general.activation(base),activation);
 assert.equal(general.enabled({...base,WHATSAPP_SECONDARY_GENERAL_SIX_DAY_ENABLED:"false"}),false);
 assert.equal(general.enabled({...base,WHATSAPP_SECONDARY_GENERAL_SIX_DAY_BILLING_APPROVED:"false"}),false);
 assert.equal(general.activation({...base,WHATSAPP_SECONDARY_GENERAL_SIX_DAY_ACTIVATED_AT:"yesterday"}),null);
 assert.match(general.CANDIDATES_SQL,/e\.consent_scope='general_clinic_followups_and_related_offers'/);
 assert.match(general.CANDIDATES_SQL,/accepted_menu\.accepted=TRUE/);
 assert.match(general.CANDIDATES_SQL,/recovery\.delivery_status IN/);
 assert.match(general.CANDIDATES_SQL,/e\.consented_at>=\$9::timestamptz/);
 assert.match(general.CANDIDATES_SQL,/c\.takeover_by IS NULL/);
 assert.match(general.CANDIDATES_SQL,/whatsapp_marketing_opt_out_at IS NULL/);
 assert.match(general.CANDIDATES_SQL,/whatsapp_sender_marketing_followup_attempts attempted/);
 assert.match(general.RECHECK_SQL,/attempted\.status='claimed'/);
 assert.match(secondaryPolicy.SECONDARY_GENERIC_MARKETING_CONSENT_SQL,/e\.consent_scope='general_clinic_followups_and_related_offers'/);
 assert.doesNotMatch(marketing.CANDIDATES_SQL,/general_campaign/);
});

const cs=process.env.TEST_DATABASE_URL;
test("general 48h/66h/Day4/Day6 candidate, recheck and scheduler SQL compile against migrated PostgreSQL",{
 skip:!cs,
},async()=>{
 // Evaluate synthetic lifecycle times at 20:00 MYT. Tests must not fail
 // simply because GitHub CI happens to execute during Malaysia quiet hours.
 const wallNow=new Date();
 const malaysia=new Date(wallNow.getTime()+8*3600000);
 malaysia.setUTCHours(20,0,0,0);
 let fixtureNow=new Date(malaysia.getTime()-8*3600000);
 if(fixtureNow>wallNow)fixtureNow=new Date(fixtureNow.getTime()-86400000);
 const db=new Client({connectionString:cs});
 const schema="neutro_generic_six_day_"+process.pid+"_"+Date.now();
 await db.connect();
 try{
  await db.query("CREATE SCHEMA "+schema);
  await db.query("SET search_path TO "+schema);
  const migrations={async connect(){const c=new Client({connectionString:cs});await c.connect();
   await c.query("SET search_path TO "+schema);
   return {query:(...args)=>c.query(...args),release:()=>c.end()};
  }};
  await runMigrations(migrations,{quiet:true});
  try{
   await db.query("PREPARE generic_candidates(text,text,text,timestamptz,integer,timestamptz,text,timestamptz,timestamptz) AS "+general.CANDIDATES_SQL);
  }catch(err){
   const pos=Number(err.position)||0;
   console.error("Generic SQL compile failure at",pos,JSON.stringify(general.CANDIDATES_SQL.slice(Math.max(0,pos-300),pos+250)));
   throw err;
  }
  await db.query("PREPARE generic_recheck(text,text,text,timestamptz,integer,timestamptz,text,timestamptz,timestamptz) AS "+general.RECHECK_SQL);
  await db.query("PREPARE generic_due(text,text,text,timestamptz,timestamptz,text,timestamptz,timestamptz) AS "+general.POTENTIAL_DUE_SQL);
  await db.query("PREPARE generic_consent(integer,integer,timestamptz) AS "+secondaryPolicy.SECONDARY_GENERIC_MARKETING_CONSENT_SQL);
  const args="'neutro_secondary','123','456',NOW(),5,NOW(),'all_contacts',NOW(),NOW()";
  assert.deepEqual((await db.query("EXECUTE generic_candidates("+args+")")).rows,[]);
  assert.deepEqual((await db.query("EXECUTE generic_recheck("+args+")")).rows,[]);
  const hint=(await db.query("EXECUTE generic_due('neutro_secondary','123','456',NOW(),NOW(),'all_contacts',NOW(),NOW())")).rows[0];
  assert.equal(hint.next_due_at,null);
  assert.equal(hint.has_overdue,false);
  // A full sender-bound, consented Meta-ad journey must actually produce
  // a generic template candidate. Compilation-only tests cannot detect an
  // accidentally unsatisfiable marketing rule.
  const sender=(await db.query(
    "INSERT INTO whatsapp_sender_accounts(sender_key,meta_phone_number_id,meta_account_id,display_name,state) "+
    "VALUES('neutro_secondary','100000000011111','200000000011111','Test secondary','active') RETURNING id"
  )).rows[0].id;
  const contact=(await db.query(
    "INSERT INTO contacts(channel,whatsapp_number,whatsapp_sender_id) "+
    "VALUES('whatsapp','60125111999',$1) RETURNING id",[sender])).rows[0].id;
  const conversation=(await db.query(
    "INSERT INTO whatsapp_sender_conversations(sender_id,customer_wa_id,contact_id,state) "+
    "VALUES($1,'60125111999',$2,'bound') RETURNING id",
    [sender,contact])).rows[0].id;
  const ad=(await db.query(
    "INSERT INTO messages(contact_id,role,content,whatsapp_message_id,created_at,source_created_at) "+
    "VALUES($1,'user','Hi, I am interested in Neutro Sense','wamid.generic-ad',"+
    "$2::timestamptz-INTERVAL '49 hours',$2::timestamptz-INTERVAL '49 hours') RETURNING id",
    [contact,fixtureNow])).rows[0].id;
  await db.query("INSERT INTO whatsapp_sender_message_context(message_id,conversation_id) VALUES($1,$2)",
    [ad,conversation]);
  await db.query(
    "INSERT INTO whatsapp_free_entry_referrals(origin_message_id,contact_id,meta_ad_id,source_type) VALUES($1,$2,'test-ad-901','ad')",
    [ad,contact]);
  const lead=(await db.query(
    "INSERT INTO leads(contact_id,marketing_consent) VALUES($1,'opted_in') RETURNING id",
    [contact])).rows[0].id;
  const affirmation="I agree to receive WhatsApp follow-ups and related offers about TCM care from Neutro Sense TCM";
  const consent=(await db.query(
    "INSERT INTO messages(contact_id,role,content,whatsapp_message_id,created_at,source_created_at) "+
    "VALUES($1,'user',$2,'wamid.generic-consent',"+
    "$3::timestamptz-INTERVAL '28 hours',$3::timestamptz-INTERVAL '28 hours') "+
    "RETURNING id,source_created_at",
    [contact,affirmation,fixtureNow])).rows[0];
  await db.query("INSERT INTO whatsapp_sender_message_context(message_id,conversation_id) VALUES($1,$2)",
    [consent.id,conversation]);
  await db.query(
    "UPDATE contacts SET whatsapp_opt_in_at=$2,whatsapp_opt_in_source='explicit_customer_message' WHERE id=$1",
    [contact,consent.source_created_at]);
  await db.query(
    "INSERT INTO whatsapp_marketing_consent_events"+
    "(contact_id,lead_id,source,message_id,provider_message_id,message_text,business_name,"+
    "consent_scope,consent_category,consented_at,consent_method,consent_service) "+
    "VALUES($1,$2,'explicit_customer_message',$3,'wamid.generic-consent',$4,'Neutro Sense TCM Centre',"+
    "'general_clinic_followups_and_related_offers','MARKETING',$5,'customer_whatsapp_text','neutro_general_tcm_care')",
    [contact,lead,consent.id,affirmation,consent.source_created_at]);
  await db.query(
    "INSERT INTO whatsapp_sender_marketing_followup_rules"+
    "(sender_id,slot_hours,enabled,template_name,language_code,template_signature,operator_billing_approved) "+
    "VALUES($1,48,TRUE,'old_treatment_template','en_US',$2,TRUE)",
    [sender,"a".repeat(64)]);
  const activation=new Date(fixtureNow.getTime()-6*86400000).toISOString();
  const p=["neutro_secondary","100000000011111","200000000011111",
    fixtureNow,5,activation,"ads_only",activation,activation];

  // Compare against the exact pre-optimisation SQL (only the redundant
  // early seed restriction is removed), including future due hints.
  function legacy(sql){
   const old=sql.replace(/\n     AND EXISTS \(\n       SELECT 1 FROM contacts seed_contact[\s\S]*?\n     \)/,"");
   assert.notEqual(old,sql,"legacy general seed marker must match");
   return old;
  }
  const hintArgs=[...p.slice(0,4),...p.slice(5)];
  async function parity(){
   for(const [sql,args] of [[general.CANDIDATES_SQL,p],[general.RECHECK_SQL,p],[general.POTENTIAL_DUE_SQL,hintArgs]]){
    assert.deepEqual((await db.query(sql,args)).rows,(await db.query(legacy(sql),args)).rows);
   }
   const all=(await db.query(general.RECHECK_SQL,p)).rows;
   assert.deepEqual((await db.query(general.SCOPED_RECHECK_SQL,[...p,contact])).rows,
    all.filter(row=>Number(row.contact_id)===Number(contact)));
   assert.deepEqual((await db.query(general.SCOPED_RECHECK_SQL,[...p,0])).rows,[]);
  }
  await parity();
  // Delayed provider source timestamp, not local message storage time,
  // remains the consent proof. An actual provider timestamp mismatch must
  // never be treated as a current verified opt-in.
  await db.query("UPDATE messages SET source_created_at=source_created_at-interval '2 hours' WHERE id=$1",[consent.id]);
  await db.query("UPDATE contacts SET whatsapp_opt_in_at=whatsapp_opt_in_at-interval '2 hours' WHERE id=$1",[contact]);
  await db.query("UPDATE whatsapp_marketing_consent_events SET consented_at=consented_at-interval '2 hours' WHERE message_id=$1",[consent.id]);
  await parity();
  assert.equal((await db.query(general.CANDIDATES_SQL,p)).rows.length,1);
  await db.query("UPDATE messages SET source_created_at=source_created_at+interval '1 second' WHERE id=$1",[consent.id]);
  await parity();
  assert.equal((await db.query(general.CANDIDATES_SQL,p)).rows.length,0);
  await db.query("UPDATE messages SET source_created_at=$2 WHERE id=$1",[consent.id,consent.source_created_at]);
  await db.query("UPDATE contacts SET whatsapp_opt_in_at=$2 WHERE id=$1",[contact,consent.source_created_at]);
  await db.query("UPDATE whatsapp_marketing_consent_events SET consented_at=$2 WHERE message_id=$1",[consent.id,consent.source_created_at]);
  // Historical consents in staff-owned conversations exercise the old
  // broad seed. All rows are synthetic, in this disposable CI schema.
  await db.query(`INSERT INTO contacts(channel,whatsapp_number,whatsapp_sender_id,mode,whatsapp_opt_in_at,whatsapp_opt_in_source)
    SELECT 'whatsapp','60199'||lpad(i::text,6,'0'),$1,'human',$2,'explicit_customer_message'
    FROM generate_series(1,500) i`,[sender,consent.source_created_at]);
  await db.query(`INSERT INTO leads(contact_id,marketing_consent)
    SELECT id,'opted_in' FROM contacts WHERE whatsapp_number LIKE '60199%'`);
  await db.query(`INSERT INTO messages(contact_id,role,content,whatsapp_message_id,created_at,source_created_at)
    SELECT id,'user','Fixture consent','wamid.fixture.generic.'||id,$1,$1
    FROM contacts WHERE whatsapp_number LIKE '60199%'`,[consent.source_created_at]);
  await db.query(`INSERT INTO whatsapp_marketing_consent_events
    (contact_id,lead_id,source,message_id,provider_message_id,message_text,business_name,
     consent_scope,consent_category,consented_at,consent_method,consent_service)
    SELECT c.id,l.id,'explicit_customer_message',m.id,m.whatsapp_message_id,m.content,'Fixture clinic',
     'general_clinic_followups_and_related_offers','MARKETING',m.source_created_at,'customer_whatsapp_text','neutro_general_tcm_care'
    FROM contacts c JOIN leads l ON l.contact_id=c.id JOIN messages m ON m.contact_id=c.id
    WHERE c.whatsapp_number LIKE '60199%'`);
  await db.query(`INSERT INTO whatsapp_sender_conversations(sender_id,customer_wa_id,contact_id,state)
    SELECT $1,whatsapp_number,id,'bound' FROM contacts WHERE whatsapp_number LIKE '60199%'`,[sender]);
  await db.query(`INSERT INTO whatsapp_sender_message_context(message_id,conversation_id)
    SELECT m.id,sc.id FROM messages m JOIN whatsapp_sender_conversations sc ON sc.contact_id=m.contact_id
    JOIN contacts c ON c.id=m.contact_id WHERE c.whatsapp_number LIKE '60199%'`);
  for(const table of ["contacts","leads","messages","whatsapp_marketing_consent_events"])await db.query("ANALYZE "+table);
  await parity();
  for(const [label,sql,args] of [["general legacy",legacy(general.POTENTIAL_DUE_SQL),hintArgs],
    ["general optimised",general.POTENTIAL_DUE_SQL,hintArgs]]){
    const plan=(await db.query("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) "+sql,args)).rows[0]["QUERY PLAN"][0];
    console.log("marketing synthetic benchmark",label,JSON.stringify({ms:plan["Execution Time"],
      blocks:plan.Plan["Shared Hit Blocks"]+plan.Plan["Shared Read Blocks"]}));
  }
  const bareWhere=general.CANDIDATES_SQL.indexOf("\n WHERE rule.enabled=TRUE");
  const order=general.CANDIDATES_SQL.lastIndexOf("\n ORDER BY inbound.created_at");
  assert.ok(bareWhere>0&&order>bareWhere);
  const candidateFrom=general.CANDIDATES_SQL.slice(0,bareWhere);
  const withoutSafeguards=candidateFrom+
    "\n WHERE rule.enabled=TRUE AND rule.operator_billing_approved=TRUE"+
    " AND rule.slot_hours IN(48,66,96,144)"+
    " AND $6::timestamptz IS NOT NULL AND $7::text IS NOT NULL AND $8::timestamptz IS NOT NULL"+
    general.CANDIDATES_SQL.slice(order);
  const joined=(await db.query(withoutSafeguards,p)).rows;
  if(joined.length===0){
    const fromNoConsent=candidateFrom.replace(/\n JOIN LATERAL \(\n   SELECT e\.id,e\.consented_at,[\s\S]*?\n \) general_consent ON TRUE/,"");
    console.error("No matched generic campaign from core consent join",{
      hasConsentNode:fromNoConsent!==candidateFrom});
  }
  assert.ok(joined.length>0,"signed ad and valid consent must survive core sender, lead and opt-in joins");
  const eligible=(await db.query(general.CANDIDATES_SQL,p)).rows;
  if(!eligible.length){
    const parts=["   AND @@AUDIENCE@@","   AND @@REVIEWED@@",
      "   AND @@APPOINTMENT@@","   AND @@CANCELLATION@@",
      "   AND NOT @@TEMPORARY_STAFF@@","   AND NOT @@RECENT_STAFF@@",
      "   AND NOT @@PENDING_STAFF@@","   AND @@ATTENTION@@"];
    const full=general.CANDIDATES_SQL.slice(bareWhere,order);
    const conditions=full.split("\n   AND ").map(x=>x.trim());
    console.error("Generic joined but no candidate",{
      rows:joined.map(x=>({inbound:x.inbound_id,consent:x.consent_id,
        locale:x.language_code,slot:x.slot_hours})),
      predicateCount:conditions.length});
    for(const token of [
      "   AND c.mode='ai'",
      "   AND c.whatsapp_opt_in_at IS NOT NULL",
      "   AND lead.marketing_consent='opted_in'",
      "   AND $4::timestamptz<inbound.created_at+INTERVAL '167 hours'",
      "   AND inbound.created_at+rule.slot_hours*INTERVAL '1 hour'<=$4::timestamptz",
      "   AND inbound.created_at+rule.slot_hours*INTERVAL '1 hour'> $4::timestamptz-INTERVAL '8 hours'",
    ]){
      const test=general.CANDIDATES_SQL.replace(token," AND FALSE");
      if(test===general.CANDIDATES_SQL)console.error("missing token",token);
    }
  }
  // Active customers must not receive a paid reminder moments after asking
  // a new question. The same selector is used for final send rechecks.
  const active=(await db.query(
    "INSERT INTO messages(contact_id,role,content,whatsapp_message_id,created_at,source_created_at) "+
    "VALUES($1,'user','Can I ask about the assessment?','wamid.generic-active',"+
    "$2::timestamptz-INTERVAL '2 minutes',$2::timestamptz-INTERVAL '2 minutes') RETURNING id",
    [contact,fixtureNow])).rows[0].id;
  await db.query("INSERT INTO whatsapp_sender_message_context(message_id,conversation_id) VALUES($1,$2)",
    [active,conversation]);
  assert.equal((await db.query(general.CANDIDATES_SQL,p)).rows.length,0,
    "a newly active customer holds the 48h generic template");
  // Unlike the previous fixed eight-hour cutoff, a fresh customer reply
  // shifts the due time rather than silently losing the whole sequence.
  const nextDay=[...p];
  nextDay[3]=new Date(fixtureNow.getTime()+25*3600000);
  const resumed=(await db.query(general.CANDIDATES_SQL,nextDay)).rows;
  assert.equal(resumed.length,1,
    "a postponed 48h stage becomes eligible after 24 hours of inactivity");
  assert.equal(resumed[0].slot_hours,48);
  await db.query("DELETE FROM whatsapp_sender_message_context WHERE message_id=$1",[active]);
  await db.query("DELETE FROM messages WHERE id=$1",[active]);
  assert.equal(eligible.length,1,"signed Meta ad + fresh generic consent selects exactly one template");
  assert.equal(eligible[0].template_name,"ns_general_48h_optin_v1");
  assert.equal(eligible[0].language_code,"en_US");
  assert.equal(Number(eligible[0].inbound_id),Number(ad));
  assert.equal((await db.query(general.RECHECK_SQL,p)).rows.length,0,
    "a template without an atomic one-shot claim cannot send");
  const attempt=(await db.query(
    "INSERT INTO whatsapp_sender_marketing_followup_attempts"+
    "(sender_id,contact_id,anchor_message_id,slot_hours,status) "+
    "VALUES($1,$2,$3,48,'claimed') RETURNING id",
    [sender,contact,ad])).rows[0].id;
  assert.equal((await db.query(general.RECHECK_SQL,p)).rows.length,1,
    "claimed generic marketing follow-up survives independent final consent check");
  await parity();
  // A reply arriving between the one-shot claim and the provider call must
  // also cancel the template during the final sender-bound recheck.
  const justReplied=(await db.query(
    "INSERT INTO messages(contact_id,role,content,whatsapp_message_id,created_at,source_created_at) "+
    "VALUES($1,'user','One more question','wamid.generic-recheck-activity',"+
    "$2::timestamptz-INTERVAL '1 minute',$2::timestamptz-INTERVAL '1 minute') RETURNING id",
    [contact,fixtureNow])).rows[0].id;
  await db.query("INSERT INTO whatsapp_sender_message_context(message_id,conversation_id) VALUES($1,$2)",
    [justReplied,conversation]);
  assert.equal((await db.query(general.RECHECK_SQL,p)).rows.length,0,
    "new customer question prevents send after the claim");
  await parity();
  await db.query("DELETE FROM whatsapp_sender_message_context WHERE message_id=$1",[justReplied]);
  await db.query("DELETE FROM messages WHERE id=$1",[justReplied]);
  assert.equal((await db.query(general.RECHECK_SQL,p)).rows.length,1,
    "normal eligibility returns after the active-message fixture is removed");
  await db.query("UPDATE contacts SET whatsapp_marketing_opt_out_at=NOW() WHERE id=$1",[contact]);
  assert.equal((await db.query(general.RECHECK_SQL,p)).rows.length,0,
    "fresh marketing opt-out cancels the claimed generic send");
  await parity();
  await db.query("UPDATE contacts SET whatsapp_marketing_opt_out_at=NULL WHERE id=$1",[contact]);
  await db.query("UPDATE contacts SET mode='human' WHERE id=$1",[contact]);
  assert.equal((await db.query(general.RECHECK_SQL,p)).rows.length,0,
    "manual Staff mode cancels the generic send");
  await parity();
  await db.query("DELETE FROM whatsapp_sender_marketing_followup_attempts WHERE id=$1",[attempt]);
  // A service stop must suppress general marketing as well as treatment
  // marketing; a proven step-only skip must not.
  const generalStop=(await db.query(`INSERT INTO whatsapp_sender_followup_attempts
    (sender_id,contact_id,anchor_message_id,slot_hours,status,error_code,claimed_at,completed_at)
    VALUES($1,$2,$3,20,'blocked','secondary_contextual_ai_stop_sequence',$4::timestamptz-interval '2 hours',$4::timestamptz-interval '2 hours') RETURNING id`,
    [sender,contact,consent.id,fixtureNow])).rows[0].id;
  await db.query("UPDATE contacts SET mode='ai' WHERE id=$1",[contact]);
  assert.deepEqual((await db.query(general.CANDIDATES_SQL,p)).rows,[]);
  assert.equal((await db.query(general.POTENTIAL_DUE_SQL,hintArgs)).rows[0].has_overdue,false);
  await db.query("UPDATE whatsapp_sender_followup_attempts SET error_code='secondary_contextual_ai_skip' WHERE id=$1",[generalStop]);
  assert.equal((await db.query(general.CANDIDATES_SQL,p)).rows.length,1);
  await db.query("DELETE FROM whatsapp_sender_followup_attempts WHERE id=$1",[generalStop]);
  // Reuse the same verified sender-bound journey as treatment marketing.
  // The consent and due anchors are deliberately different for ordinary
  // and extended stages. Test the *full* selectors, not just SQL fragments.
  await db.query("UPDATE contacts SET mode='ai',created_at=$2::timestamptz-interval '49 hours' WHERE id=$1",[contact,fixtureNow]);
  await db.query("UPDATE leads SET treatment_interest='3D 小颜术' WHERE id=$1",[lead]);
  await db.query("UPDATE whatsapp_marketing_consent_events SET consent_scope='treatment_followups_and_related_offers',consent_service='3D 小颜术' WHERE message_id=$1",[consent.id]);
  const reply=(await db.query(`INSERT INTO messages(contact_id,role,content,whatsapp_message_id,created_at,delivery_status)
    VALUES($1,'assistant','Facial care information','wamid.fixture.marketing-reply',$2::timestamptz-interval '48 hours 30 minutes','delivered')
    RETURNING id`,[contact,fixtureNow])).rows[0].id;
  await db.query("INSERT INTO whatsapp_sender_message_context(message_id,conversation_id) VALUES($1,$2)",[reply,conversation]);
  // Existing receipt constraints require a real synthetic reservation.
  const reservation="00000000-0000-4000-8000-000000000001";
  await db.query(`INSERT INTO whatsapp_sender_billing_attempts(reservation_id,sender_id,contact_id,message_id,state,billable_authorized)
    VALUES($1,$2,$3,$4,'rejected',FALSE)`,[reservation,sender,contact,reply]);
  await db.query(`INSERT INTO whatsapp_sender_status_receipts
    (fingerprint,sender_id,reservation_id,wamid,wamid_hash,delivery_status,pricing_type,pricing_billable,
      meta_phone_number_id,meta_account_id,matched)
    VALUES($1,$2,$3,'wamid.fixture.marketing-reply',$4,'delivered','free_entry_point',FALSE,
      '100000000011111','200000000011111',TRUE)`,["b".repeat(64),sender,reservation,"c".repeat(64)]);
  await db.query(`INSERT INTO whatsapp_sender_marketing_followup_rules
    (sender_id,slot_hours,enabled,template_name,language_code,template_signature,operator_billing_approved,updated_at)
    VALUES($1,96,TRUE,'fixture_day4','en_US',$2,TRUE,$3),
          ($1,144,TRUE,'fixture_day6','en_US',$2,TRUE,$3)`,[sender,"a".repeat(64),activation]);
  function oldTreatment(sql){
   const old=sql.replace(/\n        -- Exclude contacts that cannot meet[\s\S]*?\n        \)/,"");
   assert.notEqual(old,sql,"legacy treatment seed marker must match");
   return old;
  }
  const ordinaryArgs=p.slice(0,8);
  // The exact production failure: CRM treatment NULL but verified selection
  // and signed treatment consent are present.
  await db.query("UPDATE leads SET treatment_interest=NULL WHERE id=$1",[lead]);
  await db.query(`INSERT INTO whatsapp_sender_followup_treatment_state
    (sender_id,contact_id,source_message_id,status,treatment_name)
    VALUES($1,$2,$3,'selected','3D 小颜术')`,[sender,contact,consent.id]);
  const consentArgs=[contact,conversation,consent.source_created_at,"3D 小颜术"];
  const verify=async(args=consentArgs)=>(await db.query(secondaryPolicy.SECONDARY_AUTOMATED_MARKETING_CONSENT_SQL,args)).rows[0]?.verified;
  assert.equal(await verify(),true);
  assert.equal(await verify([...consentArgs.slice(0,3),"骨盆调理"]),false);
  await db.query("UPDATE whatsapp_marketing_consent_events SET provider_message_id='wamid.wrong' WHERE message_id=$1",[consent.id]);
  assert.equal(await verify(),false);
  assert.deepEqual((await db.query(marketing.CANDIDATES_SQL,ordinaryArgs)).rows,[]);
  await db.query("UPDATE whatsapp_marketing_consent_events SET provider_message_id='wamid.generic-consent' WHERE message_id=$1",[consent.id]);
  assert.equal(await verify(),true);
  async function compareTreatment({candidateSql,recheckSql,scopedSql,dueSql,args,anchor,slot,label}){
   const hArgs=[...args.slice(0,4),...args.slice(5)];
   const rows=(await db.query(candidateSql,args)).rows;
   assert.deepEqual(rows,(await db.query(oldTreatment(candidateSql),args)).rows);
   assert.ok(rows.some(x=>Number(x.contact_id)===Number(contact)&&Number(x.slot_hours)===slot),label+" eligible journey must survive");
   const hint=(await db.query(dueSql,hArgs)).rows;
   assert.deepEqual(hint,(await db.query(oldTreatment(dueSql),hArgs)).rows);
   assert.equal(hint[0].has_overdue,true);
   for(const [variant,sql] of [["legacy",oldTreatment(dueSql)],["optimised",dueSql]]){
    const plan=(await db.query("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) "+sql,hArgs)).rows[0]["QUERY PLAN"][0];
    console.log("marketing synthetic benchmark",label,variant,JSON.stringify({ms:plan["Execution Time"],
      blocks:plan.Plan["Shared Hit Blocks"]+plan.Plan["Shared Read Blocks"]}));
   }
   const claim=(await db.query(`INSERT INTO whatsapp_sender_marketing_followup_attempts
     (sender_id,contact_id,anchor_message_id,slot_hours,status,claimed_at)
     VALUES($1,$2,$3,$4,'claimed',$5) RETURNING id`,[sender,contact,anchor,slot,args[3]])).rows[0].id;
   const fresh=(await db.query(recheckSql,args)).rows;
   assert.deepEqual(fresh,(await db.query(oldTreatment(recheckSql),args)).rows);
   assert.ok(fresh.some(x=>Number(x.contact_id)===Number(contact)&&Number(x.slot_hours)===slot));
   assert.deepEqual((await db.query(scopedSql,[...args,contact])).rows,
     fresh.filter(x=>Number(x.contact_id)===Number(contact)));
   assert.deepEqual((await db.query(scopedSql,[...args,0])).rows,[]);
   await db.query("UPDATE contacts SET whatsapp_marketing_opt_out_at=now() WHERE id=$1",[contact]);
   assert.deepEqual((await db.query(scopedSql,[...args,contact])).rows,[]);
   await db.query("UPDATE contacts SET whatsapp_marketing_opt_out_at=NULL WHERE id=$1",[contact]);
   // A terminal service decision between discovery and final send cancels
   // every form of marketing recheck, without treating a skip as a stop.
   const stop=(await db.query(`INSERT INTO whatsapp_sender_followup_attempts
     (sender_id,contact_id,anchor_message_id,slot_hours,status,error_code,claimed_at,completed_at)
     VALUES($1,$2,$3,20,'blocked','secondary_contextual_ai_stop_sequence',$4::timestamptz-interval '1 hour',$4::timestamptz-interval '1 hour') RETURNING id`,
     [sender,contact,consent.id,args[3]])).rows[0].id;
   assert.deepEqual((await db.query(recheckSql,args)).rows,[]);
   assert.deepEqual((await db.query(scopedSql,[...args,contact])).rows,[]);
   await db.query("UPDATE whatsapp_sender_followup_attempts SET error_code='secondary_contextual_ai_skip' WHERE id=$1",[stop]);
   assert.ok((await db.query(scopedSql,[...args,contact])).rows.length);
   await db.query("DELETE FROM whatsapp_sender_followup_attempts WHERE id=$1",[stop]);
   await db.query("DELETE FROM whatsapp_sender_marketing_followup_attempts WHERE id=$1",[claim]);
  }
  // Old validation failures had no saved message or provider identifier.
  // Reclaim only once within the original eligible slot, atomically.
  const oldBlocked=(await db.query(`INSERT INTO whatsapp_sender_marketing_followup_attempts
    (sender_id,contact_id,anchor_message_id,slot_hours,status,error_code,claimed_at,completed_at)
    VALUES($1,$2,$3,48,'blocked','secondary_marketing_template_or_consent_unverified',
      $4::timestamptz-interval '5 minutes',$4::timestamptz-interval '5 minutes') RETURNING id`,
    [sender,contact,consent.id,fixtureNow])).rows[0].id;
  assert.equal((await db.query(marketing.CANDIDATES_SQL,ordinaryArgs)).rows.length,1);
  const {marketingRecoveryReclaimClause}=require("../src/services/whatsappSecondaryPreSendDeferral");
  const claimSql=`INSERT INTO whatsapp_sender_marketing_followup_attempts
    (sender_id,contact_id,anchor_message_id,slot_hours) VALUES($1,$2,$3,48)
    ${marketingRecoveryReclaimClause()}`;
  assert.equal(Number((await db.query(claimSql,[sender,contact,consent.id])).rows[0].id),Number(oldBlocked));
  assert.equal((await db.query(claimSql,[sender,contact,consent.id])).rows.length,0);
  await db.query("UPDATE whatsapp_sender_marketing_followup_attempts SET status='blocked',error_code='secondary_marketing_template_or_consent_unverified',completed_at=NOW() WHERE id=$1",[oldBlocked]);
  assert.equal((await db.query(claimSql,[sender,contact,consent.id])).rows.length,0,"no repeated recovery of same blocked slot");
  assert.equal((await db.query(marketing.CANDIDATES_SQL,ordinaryArgs)).rows.length,0);
  await db.query("UPDATE whatsapp_sender_marketing_followup_attempts SET status='unknown',defer_count=0 WHERE id=$1",[oldBlocked]);
  assert.equal((await db.query(claimSql,[sender,contact,consent.id])).rows.length,0,"unknown provider outcome is never reclaimed");
  await db.query("DELETE FROM whatsapp_sender_marketing_followup_attempts WHERE id=$1",[oldBlocked]);
  await compareTreatment({candidateSql:marketing.CANDIDATES_SQL,recheckSql:marketing.RECHECK_SQL,
    scopedSql:marketing.SCOPED_RECHECK_SQL,dueSql:marketing.POTENTIAL_DUE_SQL,args:ordinaryArgs,anchor:consent.id,slot:48,label:"48h"});
  for(const slot of [96,144]){
   const args=[...ordinaryArgs];
   args[3]=new Date(fixtureNow.getTime()+(slot-48)*3600000);
   await compareTreatment({candidateSql:marketing.EXTENDED_CANDIDATES_SQL,recheckSql:marketing.EXTENDED_RECHECK_SQL,
    scopedSql:marketing.SCOPED_EXTENDED_RECHECK_SQL,dueSql:marketing.EXTENDED_POTENTIAL_DUE_SQL,args,anchor:ad,slot,label:slot+"h"});
  }
  // Rebuild the real SQL with Neutro's delivery-only mode enabled.
  const modulePath=require.resolve("../src/services/whatsappSecondaryMarketingFollowUpService");
  const oldSender=process.env.WHATSAPP_SECONDARY_SENDER_KEY;
  const oldMode=process.env.WHATSAPP_SECONDARY_DELIVERY_ONLY;
  const oldModule=require.cache[modulePath];
  let direct;
  try{
   process.env.WHATSAPP_SECONDARY_SENDER_KEY="neutro_secondary";
   process.env.WHATSAPP_SECONDARY_DELIVERY_ONLY="true";
   delete require.cache[modulePath];
   direct=require(modulePath);
  }finally{
   require.cache[modulePath]=oldModule;
   if(oldSender===undefined)delete process.env.WHATSAPP_SECONDARY_SENDER_KEY;
   else process.env.WHATSAPP_SECONDARY_SENDER_KEY=oldSender;
   if(oldMode===undefined)delete process.env.WHATSAPP_SECONDARY_DELIVERY_ONLY;
   else process.env.WHATSAPP_SECONDARY_DELIVERY_ONLY=oldMode;
  }
  // This is the receipt shape persisted by PR #767. Signed matched delivery
  // still proves the original ad reply, without claiming it was free.
  await db.query("UPDATE whatsapp_sender_status_receipts SET pricing_type=NULL,pricing_billable=NULL WHERE fingerprint=$1",["b".repeat(64)]);
  for(const slot of [96,144]){
   const args=[...ordinaryArgs];
   args[3]=new Date(fixtureNow.getTime()+(slot-48)*3600000);
   assert.equal((await db.query(marketing.EXTENDED_CANDIDATES_SQL,args)).rows.length,0,
    "legacy mode still requires verified free-entry pricing");
   await compareTreatment({candidateSql:direct.EXTENDED_CANDIDATES_SQL,recheckSql:direct.EXTENDED_RECHECK_SQL,
    scopedSql:direct.SCOPED_EXTENDED_RECHECK_SQL,dueSql:direct.EXTENDED_POTENTIAL_DUE_SQL,args,anchor:ad,slot,label:"delivery-only "+slot+"h"});
   for(const [set,reason] of [["matched=FALSE,reservation_id=NULL,wamid=NULL","unmatched"],["delivery_status='failed'","failed"],["pricing_type='regular',pricing_billable=TRUE","explicit historical pricing conflict"]]){
    await db.query("UPDATE whatsapp_sender_status_receipts SET "+set+" WHERE fingerprint=$1",["b".repeat(64)]);
    assert.equal((await db.query(direct.EXTENDED_CANDIDATES_SQL,args)).rows.length,0,reason+" cannot authorize a reminder");
    await db.query("UPDATE whatsapp_sender_status_receipts SET matched=TRUE,reservation_id=$2,wamid='wamid.fixture.marketing-reply',delivery_status='delivered',pricing_type=NULL,pricing_billable=NULL WHERE fingerprint=$1",["b".repeat(64),reservation]);
   }
  }
  await db.query("DEALLOCATE ALL");
 }finally{
  await db.query("SET search_path TO public").catch(()=>{});
  await db.query("DROP SCHEMA IF EXISTS "+schema+" CASCADE").catch(()=>{});
  await db.end();
 }
});
