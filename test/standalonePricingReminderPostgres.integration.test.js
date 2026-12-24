"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {Client}=require("pg");
const {runMigrations}=require("../src/db/migrationRunner");
const repo=require("../src/db/standalonePricingReminderRepo");

const cs=process.env.TEST_DATABASE_URL;
test("standalone pricing uses migrated sender receipts, safe retry and captionless duplicate checks",{
  skip:!cs,
},async()=>{
 const db=new Client({connectionString:cs});
 const schema="standalone_pricing_"+process.pid+"_"+Date.now();
 await db.connect();
 try{
  await db.query("CREATE SCHEMA "+schema);
  await db.query("SET search_path TO "+schema);
  const migrator={async connect(){
    const conn=new Client({connectionString:cs});
    await conn.connect();
    await conn.query("SET search_path TO "+schema);
    return {query:(...args)=>conn.query(...args),release:()=>conn.end()};
  }};
  await runMigrations(migrator,{quiet:true});
  await db.query("EXPLAIN "+repo.ELIGIBLE_SQL,[["neutro_secondary"],new Date(Date.now()-23*3600000).toISOString()]);
  const sender=(await db.query(
    "INSERT INTO whatsapp_sender_accounts(sender_key,meta_phone_number_id,meta_account_id,display_name,state) "+
    "VALUES('neutro_secondary','100000000070700','200000000070700','Secondary test','active') RETURNING id"
  )).rows[0].id;
  const contact=(await db.query(
    "INSERT INTO contacts(channel,whatsapp_number,whatsapp_sender_id) "+
    "VALUES('whatsapp','60125117007',$1) RETURNING id",[sender])).rows[0].id;
  const conversation=(await db.query(
    "INSERT INTO whatsapp_sender_conversations(sender_id,contact_id,customer_wa_id,state) "+
    "VALUES($1,$2,'60125117007','bound') RETURNING id",[sender,contact])).rows[0].id;
  const inbound=(await db.query(
    "INSERT INTO messages(contact_id,role,content,created_at,source_created_at,whatsapp_message_id) "+
    "VALUES($1,'user','骨盆调理',NOW()-INTERVAL '22 hours',NOW()-INTERVAL '22 hours','wamid.synthetic.inbound') RETURNING id",
    [contact])).rows[0].id;
  const reply=(await db.query(
    "INSERT INTO messages(contact_id,role,content,created_at,delivery_status,whatsapp_message_id) "+
    "VALUES($1,'assistant','Welcome! Assessment first.',NOW()-INTERVAL '21 hours 59 minutes','delivered','wamid.synthetic.reply') RETURNING id",
    [contact])).rows[0].id;
  for(const msg of [inbound,reply])await db.query(
    "INSERT INTO whatsapp_sender_message_context(message_id,conversation_id) VALUES($1,$2)",
    [msg,conversation]);
  const activatedAt=new Date(Date.now()-23*3600000).toISOString();
  const opts={senderKeys:["neutro_secondary"],activatedAt,quietHours:{enabled:false,start:"00:00",end:"07:00"}};
  const scopedInitial=await repo.listCandidates({...opts,contactIds:[contact]},db);
  assert.equal(scopedInitial.length,1);
  const timingFields=["contact_id","inbound_id","source_at","last_automation_at",
    "last_automation_slot_hours","next_preflight_retry_at"];
  const timingProjection=row=>Object.fromEntries(timingFields.map(key=>[key,row[key]]));
  assert.deepEqual(await repo.listCandidateTimingHints({...opts,contactIds:[contact]},db),
    scopedInitial.map(timingProjection),"timing-only query preserves scoped eligibility and timestamps");
  assert.deepEqual(await repo.listCandidateTimingHints(opts,db),
    (await repo.listCandidates(opts,db)).map(timingProjection),"global timing query preserves eligibility");
  assert.deepEqual(await repo.listCandidateTimingHints({...opts,contactIds:[]},db),[]);
  // Conditional discovery returns the same full row when the bound can
  // require a send, and omits costly history for a provably future row.
  const source= new Date(scopedInitial[0].source_at);
  const at=new Date();
  const dueBounds={sourceAtOrBefore:at.toISOString(),automationAtOrBefore:at.toISOString(),
    retryAtOrBefore:at.toISOString(),reservePriority:false};
  const fullDiscovery=await repo.listDiscoveryCandidates({...opts,contactIds:[contact],bounds:dueBounds},db);
  assert.equal(fullDiscovery.length,1);
  const {details_loaded,...detail}=fullDiscovery[0];
  assert.equal(details_loaded,true);
  assert.deepEqual(detail,scopedInitial[0]);
  const futureBounds={...dueBounds,sourceAtOrBefore:new Date(source.getTime()-60000).toISOString()};
  const futureDiscovery=await repo.listDiscoveryCandidates({...opts,bounds:futureBounds},db);
  assert.equal(futureDiscovery.length,1);
  assert.equal(futureDiscovery[0].details_loaded,false);
  assert.equal(futureDiscovery[0].recent_customer_messages,null);
  assert.equal(futureDiscovery[0].sent_media,null);
  assert.equal(futureDiscovery[0].recent_verified_treatment_consent,null);
  assert.deepEqual(timingProjection(futureDiscovery[0]),timingProjection(scopedInitial[0]));
  assert.deepEqual(await repo.listDiscoveryCandidates({...opts,contactIds:[],bounds:dueBounds},db),[]);
  // Already-audited expiry is terminal only while the SAME anchor remains
  // outside the absolute 23h30 safety window. An in-window skip is not terminal.
  await db.query("UPDATE messages SET source_created_at=NOW()-INTERVAL '23 hours 35 minutes' WHERE id=$1",[inbound]);
  const beforeExpiryAudit=await repo.listCandidates({...opts,contactIds:[contact]},db);
  assert.equal(beforeExpiryAudit.length,1,"first expiry still discovered");
  await repo.recordDecision(beforeExpiryAudit[0],"expired_before_dispatch",db);
  assert.deepEqual(await repo.listCandidates({...opts,contactIds:[contact]},db),[]);
  assert.deepEqual(await repo.listDiscoveryCandidates({...opts,contactIds:[contact],bounds:dueBounds},db),[]);
  await db.query("UPDATE messages SET source_created_at=$2 WHERE id=$1",[inbound,source]);
  const corrected=(await repo.listCandidates({...opts,contactIds:[contact]},db))[0];
  assert.ok(corrected,"a corrected source timestamp within the window can be reconsidered");
  await repo.recordDecision(corrected,"skipped:ambiguous_or_missing_customer_treatment",db);
  const reconsidered=(await repo.listDiscoveryCandidates({...opts,contactIds:[contact],bounds:dueBounds},db))[0];
  assert.ok(reconsidered,"a prior skipped reason does not suppress a current in-window offer");
  assert.deepEqual(reconsidered.recorded_pricing_skips,["standalone:skipped:ambiguous_or_missing_customer_treatment"]);
  await db.query("DELETE FROM standalone_pricing_reminder_decisions WHERE contact_id=$1 AND inbound_message_id=$2",[contact,inbound]);
  const legacyScopedSql=repo.buildEligibleSql([contact])
    .replace("AND m.contact_id = ANY($3::int[])","");
  assert.doesNotMatch(legacyScopedSql,/m\.contact_id = ANY\(\$3::int\[\]\)/);
  const legacyInitial=await db.query(legacyScopedSql,[opts.senderKeys,opts.activatedAt,[contact]]);
  assert.deepEqual(scopedInitial,legacyInitial.rows,"seeded and previous scoped queries return identical rows");
  // An ineligible newest inbound must not resurrect an older qualifying one.
  // Scope applies only to contact ID, never message content or eligibility.
  const forwarded=(await db.query(
    "INSERT INTO messages(contact_id,role,content,created_at,source_created_at,whatsapp_message_id,is_forwarded) "+
    "VALUES($1,'user','骨盆调理',NOW()-INTERVAL '21 hours',NOW()-INTERVAL '21 hours','wamid.synthetic.forwarded',true) RETURNING id",
    [contact])).rows[0].id;
  assert.deepEqual(await repo.listCandidates({...opts,contactIds:[contact]},db),[]);
  assert.deepEqual(await repo.listCandidateTimingHints({...opts,contactIds:[contact]},db),[],
    "forwarded latest inbound blocks the timing probe too");
  assert.deepEqual((await db.query(legacyScopedSql,[opts.senderKeys,opts.activatedAt,[contact]])).rows,[]);
  await db.query("DELETE FROM messages WHERE id=$1",[forwarded]);
  assert.equal((await repo.listCandidates({...opts,contactIds:[]},db)).length,0);
  assert.equal((await repo.listCandidates({...opts,contactIds:[2147483647]},db)).length,0);

  assert.equal((await repo.listCandidates(opts,db)).length,1,
    "a genuine in-window enquiry and accepted business reply needs no extra marketing opt-in");
  await db.query(
    "UPDATE contacts SET whatsapp_marketing_opt_out_at=NOW() WHERE id=$1",[contact]);
  assert.equal((await repo.listCandidates(opts,db)).length,0,
    "a recorded marketing opt-out always blocks automated pricing");
  assert.deepEqual(await repo.listCandidateTimingHints(opts,db),[],
    "timing discovery cannot make opted-out contacts eligible");
  await db.query(
    "UPDATE contacts SET whatsapp_marketing_opt_out_at=NULL WHERE id=$1",[contact]);
  const lead=(await db.query(
    "INSERT INTO leads(contact_id,treatment_interest,marketing_consent) "+
    "VALUES($1,'骨盆调理','opted_in') RETURNING id",[contact])).rows[0].id;
  await db.query(
    "UPDATE leads SET marketing_consent='opted_out' WHERE id=$1",[lead]);
  assert.equal((await repo.listCandidates(opts,db)).length,0,
    "a lead-specific opt-out blocks even without contact-level opt-out");
  await db.query(
    "UPDATE leads SET marketing_consent='opted_in' WHERE id=$1",[lead]);
  const consent=(await db.query(
    "INSERT INTO whatsapp_marketing_consent_events"+
    "(contact_id,lead_id,source,message_id,provider_message_id,message_text,"+
    "business_name,consent_scope,consent_service,consent_category,consented_at,consent_method) "+
    "SELECT $1,$2,'ctwa_explicit_customer_message',$3,m.whatsapp_message_id,m.content,"+
    "'Neutro Sense TCM Centre','treatment_followups_and_related_offers',"+
    "'9D 逆龄抗衰','MARKETING',m.source_created_at,'customer_whatsapp_text' "+
    "FROM messages m WHERE m.id=$3 RETURNING id",
    [contact,lead,inbound])).rows[0].id;
  assert.equal((await repo.listCandidates(opts,db)).length,1,
    "unrelated consent records do not block a genuine current inquiry");
  await db.query("UPDATE whatsapp_marketing_consent_events SET consent_service='骨盆调理' WHERE id=$1",[consent]);
  let rows=await repo.listCandidates(opts,db);
  assert.equal(rows.length,1);
  assert.equal(rows[0].recent_verified_treatment_consent,true,
    "a recent consent event tied to the lead and exact sender supports a vague reply");
  assert.equal(rows[0].ad_name,null,"no ad should be inferred from CRM only");
  await db.query(
    "INSERT INTO whatsapp_free_entry_referrals"+
    "(origin_message_id,contact_id,meta_ad_id,ad_name,treatment_interest,source_type) "+
    "VALUES($1,$2,'synthetic.neutro.pelvic','骨盆体验','骨盆调理','ad')",
    [inbound,contact]);
  rows=await repo.listCandidates(opts,db);
  assert.equal(rows.length,1);
  const c=rows[0];
  assert.equal(Number(c.contact_id),Number(contact));
  assert.equal(c.ad_name,"骨盆体验");
  assert.equal(c.ad_treatment_interest,"骨盆调理",
    "recent sender-bound ad proof supplies the safe fallback treatment");
  const referrals=require("../src/db/whatsappFreeEntryReferralsRepo");
  const {resolveRecentPricingTreatment}=require("../src/services/standalonePricingReminderService");
  const cfg={businessName:"Neutro Sense TCM Centre",services:[{name:"骨盆调理"},{name:"3D 小颜术"}],
    serviceAliases:[{alias:"骨盆",officialService:"骨盆调理"},{alias:"小颜术",officialService:"3D 小颜术"}]};
  await db.query("UPDATE whatsapp_free_entry_referrals SET meta_ad_id='300',ad_name='Generic headline',treatment_interest=NULL WHERE origin_message_id=$1",[inbound]);
  await db.query("UPDATE messages SET content='地址' WHERE id=$1",[inbound]);
  const identity={originMessageId:inbound,contactId:contact,adId:"300"};
  assert.equal(await referrals.fillMissingReferralTreatment({...identity,treatment:"3D 小颜术",source:"cache"},db),true);
  const attr={source:"meta_ads",channel:"whatsapp",lead_id:lead,first_message_id:inbound,meta_ad_id:"300"};
  await db.query("BEGIN");
  assert.equal(await referrals.syncEnrichedReferralTreatment(attr,{adId:"300",adName:"骨盆 1"},db,cfg),true);
  await db.query("COMMIT");
  let enriched=(await repo.listCandidates(opts,db))[0];
  assert.equal(enriched.ad_treatment_source,"enriched");
  assert.equal(enriched.ad_treatment_interest,"骨盆调理");
  assert.equal(resolveRecentPricingTreatment(enriched,["地址"],cfg).service,"骨盆调理");
  assert.equal(resolveRecentPricingTreatment(enriched,["想了解小颜术"],cfg).service,"3d 小颜术");
  assert.equal(resolveRecentPricingTreatment(enriched,["骨盆还是小颜术"],cfg).service,null);
  // Reproduce a recognized but misleading original headline with real SQL.
  await db.query("UPDATE whatsapp_free_entry_referrals SET ad_name='小颜术 5',treatment_interest='3D 小颜术',treatment_source='headline' WHERE origin_message_id=$1",[inbound]);
  await db.query("BEGIN");
  assert.equal(await referrals.syncEnrichedReferralTreatment(attr,{adId:"300",adName:"骨盆 1"},db,cfg),true);
  await db.query("COMMIT");
  enriched=(await repo.listCandidates(opts,db))[0];
  assert.equal(enriched.ad_name,"小颜术 5");
  assert.equal(enriched.ad_treatment_source,"enriched");
  assert.equal(resolveRecentPricingTreatment(enriched,["地址"],cfg).service,"骨盆调理");
  assert.equal(resolveRecentPricingTreatment(enriched,["想了解小颜术"],cfg).service,"3d 小颜术");
  await db.query("UPDATE leads SET appointment_status='set' WHERE id=$1",[lead]);
  assert.deepEqual(await repo.listCandidates(opts,db),[],"verified ad cannot bypass recorded appointment");
  await db.query("UPDATE leads SET appointment_status='none' WHERE id=$1",[lead]);
  await db.query("UPDATE whatsapp_free_entry_referrals SET treatment_source='cache' WHERE origin_message_id=$1",[inbound]);
  await db.query("BEGIN");
  assert.equal(await referrals.syncEnrichedReferralTreatment(attr,{adId:"300",adName:"骨盆 小颜术"},db,cfg),true);
  await db.query("COMMIT");
  enriched=(await repo.listCandidates(opts,db))[0];
  assert.equal(enriched.ad_treatment_source,"conflict");
  assert.equal(enriched.ad_treatment_interest,null);
  assert.equal(resolveRecentPricingTreatment(enriched,["地址"],cfg).service,null);
  assert.equal(resolveRecentPricingTreatment(enriched,["想了解小颜术"],cfg).service,"3d 小颜术");
  await db.query("UPDATE messages SET content='骨盆调理' WHERE id=$1",[inbound]);
  await db.query("UPDATE whatsapp_free_entry_referrals SET meta_ad_id='synthetic.neutro.pelvic',ad_name='骨盆体验',treatment_interest='骨盆调理',treatment_source=NULL WHERE origin_message_id=$1",[inbound]);
  const a={caption:"Package A RM388",imageUrl:"/promo-images/40",
    packageName:"Package A",serviceName:"骨盆调理",identities:["/promo-images/40"]};
  const b={caption:"Package B RM288",imageUrl:"/promo-images/41",
    packageName:"Package B",serviceName:"骨盆调理",identities:["/promo-images/41"]};
  const first=await repo.claim(c,a,db);
  assert.ok(first?.id,"one-shot A claim must be persisted");
  assert.equal(await repo.stillEligible(c,first.id,opts,{...a,serviceName:"9D 逆龄抗衰"},db),false,
    "the final send check must match the exactly claimed treatment");
  assert.equal(await repo.stillEligible(c,first.id,opts,a,db),true);
  await db.query("UPDATE whatsapp_free_entry_referrals SET treatment_interest='3D 小颜术',treatment_source='enriched' WHERE origin_message_id=$1",[inbound]);
  assert.equal(await repo.stillEligible(c,first.id,opts,a,db),false,"changed referral evidence invalidates the claimed pricing graphic");
  await db.query("UPDATE whatsapp_free_entry_referrals SET treatment_interest='骨盆调理',treatment_source=NULL WHERE origin_message_id=$1",[inbound]);
  await db.query("UPDATE leads SET treatment_interest='9D 逆龄抗衰' WHERE id=$1",[lead]);
  assert.equal(await repo.stillEligible(c,first.id,opts,a,db),false,
    "staff changing treatment after candidate scan invalidates an old pricing graphic");
  await db.query("UPDATE leads SET treatment_interest='骨盆调理' WHERE id=$1",[lead]);
  await db.query("UPDATE messages SET content='9D 逆龄抗衰' WHERE id=$1",[inbound]);
  assert.equal(await repo.stillEligible(c,first.id,opts,a,db),false,
    "an edited customer message invalidates the previously selected offer");
  await db.query("UPDATE messages SET content='骨盆调理' WHERE id=$1",[inbound]);
  assert.equal(await repo.stillEligible(c,first.id,opts,a,db),true,
    "the original verified treatment remains sendable once its evidence is restored");
  const recentFollowup=(await db.query(
    "INSERT INTO messages(contact_id,role,content,created_at,delivery_status,whatsapp_message_id,is_automated_follow_up) "+
    "VALUES($1,'assistant','Follow-up',NOW()-INTERVAL '5 minutes','delivered','wamid.synthetic.followup',TRUE) RETURNING id",[contact])).rows[0].id;
  const timing=await repo.stillEligible(c,first.id,{...opts,returnDetails:true},a,db);
  assert.equal(timing.allowed,false,"fresh follow-up after scan must delay the send");
  assert.equal(timing.reason,"pricing_timing_wait");
  assert.ok(Date.parse(timing.nextAt)>Date.now()+39*60000);
  const spacing=await repo.deferUnsent(c,first,timing.reason,db,{nextAt:timing.nextAt});
  assert.equal(Number(spacing.retry.attempts),0,"timing delay does not consume retries");
  assert.equal(spacing.row.delivery_status,"queued");
  assert.equal(await repo.resumeDeferred(c,a,db),null);
  assert.deepEqual(await repo.cancelExpiredTiming([2147483647],null,db),[]);
  assert.deepEqual(await repo.cancelExpiredTiming([contact],null,db),[],
    "still-eligible queued claim remains available");
  // Exercise each durable invalidation and restore the fixture between cases.
  for(const [invalidate,restore] of [
    ["UPDATE contacts SET whatsapp_marketing_opt_out_at=NOW() WHERE id=$1","UPDATE contacts SET whatsapp_marketing_opt_out_at=NULL WHERE id=$1"],
    ["UPDATE contacts SET mode='human' WHERE id=$1","UPDATE contacts SET mode='ai' WHERE id=$1"],
    ["UPDATE leads SET appointment_status='set' WHERE contact_id=$1","UPDATE leads SET appointment_status='none' WHERE contact_id=$1"],
  ]){
    await db.query(invalidate,[contact]);
    const cancelled=await repo.cancelExpiredTiming([contact],null,db);
    assert.equal(cancelled.length,1);
    assert.equal(cancelled[0].id,first.id);
    assert.equal(cancelled[0].delivery_status,"cancelled");
    assert.equal(await repo.resumeDeferred(c,a,db),null);
    await db.query(restore,[contact]);
    // Test-only fixture restoration; production never resets a cancelled claim.
    await db.query("UPDATE messages SET delivery_status='queued',delivery_error='Pricing reminder deferred until eligible send time.' WHERE id=$1",[first.id]);
  }
  const newer=(await db.query("INSERT INTO messages(contact_id,role,content,whatsapp_message_id) VALUES($1,'user','Thanks','wamid.synthetic.newer') RETURNING id",[contact])).rows[0].id;
  assert.equal((await repo.cancelExpiredTiming([contact],null,db))[0].id,first.id);
  await db.query("DELETE FROM messages WHERE id=$1",[newer]);
  await db.query("UPDATE messages SET delivery_status='queued',delivery_error='Pricing reminder deferred until eligible send time.' WHERE id=$1",[first.id]);
  await db.query("DELETE FROM messages WHERE id=$1",[recentFollowup]);
  await db.query("UPDATE pricing_reminder_preflight_retries SET retry_after=NOW()-INTERVAL '1 second' WHERE anchor_id=$1",[inbound]);
  assert.equal((await repo.resumeDeferred(c,a,db)).id,first.id);
  assert.equal(await repo.stillEligible(c,first.id,opts,a,db),true);
  const deferred=await repo.deferUnsent(c,first,"secondary_billing_previous_send_unresolved",db);
  assert.equal(deferred.row.id,first.id);
  assert.equal(Number(deferred.retry.attempts),1);
  assert.equal(await repo.resumeDeferred(c,a,db),null,"do not retry before recorded backoff");
  await db.query("UPDATE pricing_reminder_preflight_retries SET retry_after=NOW()-INTERVAL '1 second' WHERE anchor_id=$1",[inbound]);
  const resumed=await repo.resumeDeferred(c,a,db);
  assert.equal(resumed.id,first.id,"reuse existing unsent claim without duplicate");
  assert.equal(await repo.claim(c,a,db),null);
  await db.query(
    "UPDATE messages SET whatsapp_message_id='wamid.synthetic.A',whatsapp_accepted_at=NOW(),delivery_status='pending' WHERE id=$1",
    [first.id]);
  assert.equal(await repo.claimAdditional(c,b,db),null,"no secondary B without signed A receipt");
  await db.query("INSERT INTO whatsapp_sender_billing_gates(sender_id,owner_contact_id,state) VALUES($1,$2,'idle')",
    [sender,contact]);
  assert.equal(await repo.claimAdditional(c,b,db),null,"idle gate alone is not delivery evidence");
  const reservation="11111111-1111-4111-8111-111111111107";
  await db.query(
    "INSERT INTO whatsapp_sender_billing_attempts(reservation_id,sender_id,contact_id,message_id,state,wamid,recipient_address) "+
    "VALUES($1,$2,$3,$4,'reconciled','wamid.synthetic.A','60125117007')",
    [reservation,sender,contact,first.id]);
  await db.query(
    "INSERT INTO whatsapp_sender_status_receipts"+
    "(fingerprint,sender_id,reservation_id,wamid,wamid_hash,delivery_status,meta_phone_number_id,meta_account_id,matched) "+
    "VALUES($1,$2,$3,'wamid.synthetic.A',$4,'delivered','100000000070700','200000000070700',TRUE)",
    ["a".repeat(64),sender,reservation,"b".repeat(64)]);
  const second=await repo.claimAdditional(c,b,db);
  assert.ok(second?.id,"verified signed receipt allows exactly one Package B");
  assert.equal(await repo.stillEligible(c,second.id,opts,b,db),true);
  assert.equal(await repo.claimAdditional(c,b,db),null,"no duplicate Package B claim");
  // An image sent from the Business App may have no caption and an alternate
  // absolute URL but is the same canonical configured graphic identity.
  await db.query(
    "INSERT INTO messages(contact_id,role,content,media_url,whatsapp_message_id,delivery_status) "+
    "VALUES($1,'assistant','','https://example.test/promo-images/41?token=opaque','wamid.staff.image','delivered')",
    [contact]);
  assert.equal(await repo.stillEligible(c,second.id,opts,b,db),false,
    "captionless existing image must prevent a duplicate");
  await db.query(
    "INSERT INTO messages(contact_id,role,content,media_key,media_mime_type,"+
    "sent_by_username,whatsapp_message_id,delivery_status) "+
    "VALUES($1,'assistant','','messages/price-graphic-renamed.jpg','image/jpeg',"+
    "'WhatsApp Business App','wamid.staff.manual.image','delivered')",[contact]);
  const staffImages=await repo.listRecentStaffImages(c,db);
  assert.equal(staffImages.length,1,"manual image must be checked even with a new R2 key");
  assert.equal(staffImages[0].sent_by_username,"WhatsApp Business App");
  assert.equal(Object.hasOwn(staffImages[0],"media_key"),false,"do not expose R2 keys to review query");
  assert.equal(await repo.recordDecision(c,"staff_review:Package B",db),true);
  assert.equal(await repo.recordDecision(c,"staff_review:Package B",db),false,
    "repeat review must not emit another staff alert");
  const audit=(await db.query("SELECT reason FROM standalone_pricing_reminder_decisions WHERE contact_id=$1",[contact])).rows;
  assert.deepEqual(audit.map(x=>x.reason),["standalone:staff_review:Package B"]);
  await db.query(
    "UPDATE whatsapp_sender_billing_attempts SET state='unknown' WHERE reservation_id=$1",
    [reservation]);
  await db.query(
    "UPDATE whatsapp_sender_billing_gates SET state='unknown',"+
    "reservation_id=$2,contact_id=$3,message_id=$4,wamid='wamid.synthetic.A' "+
    "WHERE sender_id=$1 AND owner_contact_id=$3",
    [sender,reservation,contact,first.id]);
  let unknown=await repo.listUnresolvedSecondaryBillingHolds(db);
  assert.equal(unknown.length,1,"unresolved sender billing must reach Inbox review");
  assert.equal(Number(unknown[0].message_id),Number(first.id));
  assert.equal(unknown[0].signed_failed,false);
  await db.query(
    "INSERT INTO whatsapp_sender_status_receipts "+
    "(fingerprint,sender_id,reservation_id,wamid,wamid_hash,delivery_status,meta_phone_number_id,meta_account_id,matched) "+
    "VALUES($1,$2,$3,'wamid.synthetic.A',$4,'failed','100000000070700','200000000070700',TRUE)",
    ["c".repeat(64),sender,reservation,"b".repeat(64)]);
  unknown=await repo.listUnresolvedSecondaryBillingHolds(db);
  assert.equal(unknown[0].signed_failed,true,"signed Meta failures must be surfaced, never reset");
  await db.query("UPDATE contacts SET needs_attention=TRUE WHERE id=$1",[contact]);
  assert.equal((await repo.listUnresolvedSecondaryBillingHolds(db)).length,0,
    "existing higher-priority staff attention is never overwritten");
  // A proven pre-provider cancellation never attaches a contact-wide hold.
  await db.query("UPDATE contacts SET needs_attention=FALSE WHERE id=$1",[contact]);
  for(let attempt=1;attempt<=3;attempt++){
    const deferred=await repo.deferUnsent(c,second,"pricing_live_eligibility_changed",db);
    assert.equal(Number(deferred.retry.attempts),attempt);
    assert.equal(deferred.row.delivery_status,attempt===3?"cancelled":"queued");
    assert.equal(await repo.deferUnsent(c,second,"duplicate_worker",db),null,
      "an already queued or cancelled row cannot increment the retry count");
    if(attempt<3){
      await db.query("UPDATE pricing_reminder_preflight_retries SET retry_after=NOW()-INTERVAL '1 second' WHERE anchor_id=$1 AND package_key='Package B'",[inbound]);
      const resumed=await repo.resumeDeferred(c,{...b,sendCaption:"Package B RM288. Visit PJ when convenient."},db);
      assert.equal(resumed.id,second.id);
      assert.equal(resumed.content,"Package B RM288. Visit PJ when convenient.");
    }
  }
  assert.equal(await repo.resumeDeferred(c,b,db),null,"terminal exhausted claims cannot be replayed");
  const terminal=(await db.query("SELECT delivery_status,delivery_error,whatsapp_message_id FROM messages WHERE id=$1",[second.id])).rows[0];
  assert.equal(terminal.delivery_status,"cancelled");
  assert.match(terminal.delivery_error,/retries exhausted/);
  assert.equal(terminal.whatsapp_message_id,null);
  assert.equal((await db.query("SELECT needs_attention FROM contacts WHERE id=$1",[contact])).rows[0].needs_attention,false);
  assert.equal(await repo.deferUnsent(c,first,"bad_retry",db),null,
    "an accepted provider message can never become queued again");
  // Reproduce the false distance decline that can be observed only after
  // stored clinic configuration loads. Keep the exact provider source and
  // prove the repair does not grant consent or erase an actual refusal.
  const clinicConfig=require("../src/config/clinicConfig");
  const savedConfig={businessType:clinicConfig.businessType,businessName:clinicConfig.businessName,
    aiPricingIntentMode:clinicConfig.aiPricingIntentMode};
  const repair=require("node:fs").readFileSync(require("node:path").join(__dirname,
    "../src/db/migrations/143_neutro_location_and_pricing_status_repair.sql"),"utf8");
  async function customerDecision(text,state){
    const source=(await db.query("INSERT INTO messages(contact_id,role,content,source_created_at,whatsapp_message_id) VALUES($1,'user',$2,NOW(),$3) RETURNING id",
      [contact,text,"wamid.synthetic.location."+Math.random()])).rows[0].id;
    await db.query("INSERT INTO whatsapp_sender_message_context(message_id,conversation_id) VALUES($1,$2)",[source,conversation]);
    await db.query("INSERT INTO lead_activities(lead_id,activity_type,description,actor,metadata) VALUES($1,'updated','Test intent','Automation',jsonb_build_object('outcome','customer_sales_followup_state','inboundMessageId',$2::integer,'state',$3::text))",[lead,source,state]);
    return source;
  }
  try{
    Object.assign(clinicConfig,{businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled"});
    const guard=require("../src/utils/pendingAcceptedAppointmentFollowUp");
    const allowed=async()=> (await db.query("SELECT ("+guard.pendingAcceptedAppointmentAllowedSql("c")+") AS allowed FROM contacts c WHERE c.id=$1",[contact])).rows[0].allowed;
    assert.equal(await allowed(),true);
    const wrong=await customerDecision("我stay ipoh","declined");
    assert.equal(await allowed(),false,"reproduce erroneous final pricing hold");
    assert.match(repo.buildEligibleSql(),/customer_sales_followup_state/,"discovery now also uses live config");
    await db.query(repair);
    assert.equal(await allowed(),true,"distance-only repair restores eligibility");
    const archived=(await db.query("SELECT metadata FROM lead_activities WHERE metadata->>'inboundMessageId'=$1",[String(wrong)])).rows[0].metadata;
    assert.equal(archived.outcome,"customer_sales_followup_location_corrected");
    assert.equal(archived.previousState,"declined");
    async function callback(){
      const source=await customerDecision("Can ask me tomorrow","deferred");
      await db.query("UPDATE messages SET created_at=NOW()-INTERVAL '1 day' WHERE id=$1",[source]);
      await db.query("UPDATE lead_activities SET metadata=metadata||jsonb_build_object('requestedCallbackDate',to_char(NOW() AT TIME ZONE 'Asia/Kuala_Lumpur','YYYY-MM-DD')) WHERE metadata->>'inboundMessageId'=$1",[String(source)]);
      return source;
    }
    async function staffCallback(status,source){
      return (await db.query("INSERT INTO messages(contact_id,role,content,created_at,whatsapp_message_id,sent_by_username,delivery_status) VALUES($1,'assistant','Have you checked your calendar?',NOW(),$2,'admin',$3) RETURNING id",
        [contact,"wamid.synthetic.callback."+source+"."+status,status])).rows[0].id;
    }
    const requested=await callback();
    assert.equal(await allowed(),false,"dismissing attention alone cannot complete a callback");
    await staffCallback("failed",requested);
    assert.equal(await allowed(),false,"failed staff draft cannot complete a callback");
    await staffCallback("delivered",requested);
    await db.query("UPDATE contacts SET needs_attention=true WHERE id=$1",[contact]);
    assert.equal(await allowed(),false,"staff must resolve Inbox attention");
    await db.query("UPDATE contacts SET needs_attention=false WHERE id=$1",[contact]);
    assert.equal(await allowed(),true,"verified staff reply on requested date plus dismissal releases temporary hold");
    const refusal=await customerDecision("我不要了","declined");
    const secondCallback=await callback();
    await staffCallback("delivered",secondCallback);
    assert.equal(await allowed(),false,"completed callback must not erase earlier genuine refusal");
    const wrongAgain=await customerDecision("我在penang的","deferred");
    await db.query("INSERT INTO whatsapp_sender_followup_treatment_state(sender_id,contact_id,source_message_id,status) VALUES($1,$2,$3,'deferred')",[sender,contact,wrongAgain]);
    await db.query(repair);
    assert.equal(await allowed(),false,"an earlier genuine refusal survives location repair");
    assert.equal((await db.query("SELECT metadata->>'outcome' AS outcome FROM lead_activities WHERE metadata->>'inboundMessageId'=$1",[String(refusal)])).rows[0].outcome,"customer_sales_followup_state");
    assert.equal((await db.query("SELECT count(*)::int AS count FROM whatsapp_sender_followup_treatment_state WHERE contact_id=$1",[contact])).rows[0].count,0);
    assert.equal((await db.query("SELECT marketing_consent FROM leads WHERE id=$1",[lead])).rows[0].marketing_consent,"opted_in");
    await db.query(repair); // repair is idempotent
    assert.equal(await allowed(),false);
  }finally{Object.assign(clinicConfig,savedConfig);}


 }finally{
  await db.query("SET search_path TO public").catch(()=>{});
  await db.query("DROP SCHEMA IF EXISTS "+schema+" CASCADE").catch(()=>{});
  await db.end();
 }
});
