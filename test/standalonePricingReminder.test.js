"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const repo=require("../src/db/standalonePricingReminderRepo");
const feature=require("../src/services/standalonePricingReminderService");
const activate="2026-11-12T12:00:00.000Z";
const base={
 businessName:"Neutro Sense TCM Centre",
 automatedFollowUp:{enabled:true,assessmentFirstPricingEnabled:true,
   quietHours:{enabled:true,start:"00:00",end:"07:00"}}
};
function flags(extra={}){
 return {NEUTRO_STANDALONE_PRICING_REMINDER_ENABLED:"true",
 NEUTRO_STANDALONE_PRICING_REMINDER_ACTIVATED_AT:activate,
 NEUTRO_STANDALONE_PRICING_PRIMARY_ENABLED:"true",
 NEUTRO_STANDALONE_PRICING_SECONDARY_ENABLED:"true",...extra};
}
test("pricing is enabled for customer-initiated in-window enquiries, Neutro-only and sender-scoped",()=>{
 assert.equal(feature.settings({},base),null);
 assert.equal(feature.settings(flags({NEUTRO_STANDALONE_PRICING_REMINDER_ENABLED:"false"}),base),null);
 assert.equal(feature.settings(flags(),{...base,businessName:"Other Clinic"}),null);
 assert.deepEqual(feature.settings(flags(),{...base,automatedFollowUp:{...base.automatedFollowUp,pricingReminder:{enabled:true}}}),feature.settings(flags(),base));
 const active=feature.settings(flags(),base);
 assert.deepEqual(active.senderKeys,["neutro","neutro_secondary"]);
 assert.equal(active.requirePricingInterest,false);
 assert.equal(base.automatedFollowUp.assessmentFirstPricingEnabled,true);
 assert.equal(feature.settings(flags({NEUTRO_STANDALONE_PRICING_SECONDARY_ENABLED:"false"}),base).senderKeys.length,1);
 assert.equal(feature.settings(flags({NEUTRO_STANDALONE_PRICING_PRIMARY_ENABLED:"false"}),base).senderKeys[0],"neutro_secondary");
 assert.equal(feature.settings(flags({NEUTRO_STANDALONE_PRICING_PRIMARY_ENABLED:"false",NEUTRO_STANDALONE_PRICING_SECONDARY_ENABLED:"false"}),base),null);
});
test("independent due time is 22 hours after customer and before 24-hour expiry",()=>{
 const source="2026-11-12T02:00:00.000Z"; // 10am MYT
 const candidate={source_at:source};
 assert.equal(feature.dueAt(candidate).toISOString(),"2026-11-13T00:00:00.000Z");
 assert.equal(feature.beforeEnd(candidate,new Date("2026-11-13T01:29:59Z")),true);
 assert.equal(feature.beforeEnd(candidate,new Date("2026-11-13T01:30:00Z")),false);
});
test("pricing waits 45 minutes after any accepted consent or service message",()=>{
 const c={source_at:"2026-11-12T02:00:00.000Z",
   last_automation_at:"2026-11-13T00:10:00.000Z"};
 assert.equal(feature.dueAt(c).toISOString(),"2026-11-13T00:55:00.000Z");
});
test("quiet-hour pricing uses the previous evening when reopening is too late",()=>{
 const candidate={source_at:"2026-11-11T22:00:00.000Z"}; // 06:00 MYT
 assert.equal(feature.dueAt(candidate).toISOString(),"2026-11-12T15:20:00.000Z");
});
test("when at least 20 hours have elapsed, earlier evening is allowed",()=>{
 const candidate={source_at:"2026-11-11T18:00:00.000Z"}; // 02:00 MYT
 assert.equal(feature.dueAt(candidate).toISOString(),"2026-11-12T15:20:00.000Z"); // 23:20 MYT
});
test("07:00 MYT serves early-morning pricing within the safe 24-hour window",()=>{
 // Realistic 14 Nov Neutro inquiry at 08:26:56 MYT. The 22-hour
 // target is 06:26 the following day; the next 07:00 is still safe.
 const c={source_at:"2026-11-14T00:26:56.000Z"};
 assert.equal(feature.dueAt(c).toISOString(),"2026-11-14T23:00:00.000Z");
 assert.equal(feature.beforeEnd(c,new Date("2026-11-14T23:00:00.000Z")),true);
});
test("07:00 cannot extend the WhatsApp window; use the prior evening",()=>{
 for(const source_at of ["2026-11-13T23:30:00.000Z","2026-11-13T22:00:00.000Z"]){
   const candidate={source_at};
   const due=feature.dueAt(candidate);
   assert.equal(due.toISOString(),"2026-11-14T15:20:00.000Z");
   assert.equal(feature.beforeEnd(candidate,due),true);
 }
 assert.equal(feature.dueAt({source_at:"2026-11-13T22:00:00.000Z",
   last_automation_at:"2026-11-14T15:20:00.000Z"}),null);
});
test("quiet-hour boundary and automation gap never schedule past cutoff",()=>{
 // 08:26 MYT allows 07:00 next morning, but a message sent at
 // 06:30 means its required 45m gap would move pricing to 07:15,
 // still inside the safe service window.
 const c={source_at:"2026-11-14T00:26:56.000Z",
   last_automation_at:"2026-11-14T22:30:00.000Z"};
 assert.equal(feature.dueAt(c).toISOString(),"2026-11-14T23:15:00.000Z");
 // A gap that crosses the 23h30 safety cutoff must skip.
 assert.equal(feature.dueAt({...c,
   last_automation_at:"2026-11-14T23:35:00.000Z"}),null);
});
test("07:00 20h follow-up cannot erase the 07:43 pelvic pricing window",()=>{
 // Actual 17 Nov 07:43 MYT customer and 18 Nov 07:00 MYT accepted nudge.
 const c={source_at:"2026-11-16T23:43:02.000Z",
   last_automation_at:"2026-11-17T23:00:07.000Z",
   last_automation_slot_hours:"20"};
 assert.equal(feature.dueAt(c).toISOString(),"2026-11-17T23:05:07.000Z");
 assert.equal(feature.beforeEnd(c,new Date("2026-11-17T23:05:07.000Z")),true);
 assert.equal(feature.beforeEnd(c,new Date("2026-11-17T23:13:02.000Z")),false);
});
test("shorter urgent gap is forbidden for other slots and too-late 20h sends",()=>{
 const c={source_at:"2026-11-16T23:43:02.000Z",
   last_automation_at:"2026-11-17T23:00:07.000Z"};
 for(const slot of [null,"6","48"]){
   assert.equal(feature.dueAt({...c,last_automation_slot_hours:slot}),null);
 }
 assert.equal(feature.dueAt({...c,last_automation_slot_hours:"20",
   last_automation_at:"2026-11-17T23:12:00.000Z"}),null);
 assert.equal(feature.dueAt({...c,last_automation_slot_hours:"20",
   last_automation_at:"2026-11-17T22:58:00.000Z"}),null);
 assert.match(repo.ELIGIBLE_SQL,/last_automation_slot_hours/);
});
test("disabled quiet hours keep the 22h due time",()=>{
 const candidate={source_at:"2026-11-11T22:00:00.000Z"};
 assert.equal(feature.dueAt(candidate,{enabled:false,start:"00:00",end:"07:00"}).toISOString(),
   "2026-11-12T20:00:00.000Z");
});
test("clinical questions and generic messages cannot trigger a price offer",()=>{
 const opts={requirePricingInterest:false,sendBothPelvicPackages:true};
 assert.deepEqual(feature.select({recent_customer_messages:["Hello"]},opts).offers,[]);
 const clinical=feature.select({recent_customer_messages:["I just had surgery. Can I do 3D?"]},opts);
 assert.deepEqual(clinical.offers,[]);
 assert.equal(feature.select({recent_customer_messages:["骨盆调理","不要了"]},opts).reason,
   "customer_declined");
});

test("vague follow-up uses only verified recent same-sender evidence, not old CRM guesses",()=>{
 const config={services:[
  {name:"骨盆调理"},{name:"3D 小颜术"},{name:"9D 逆龄抗衰"},
 ],serviceAliases:[
  {officialService:"骨盆调理",alias:"骨盆"},
  {officialService:"3D 小颜术",alias:"3D"},
  {officialService:"9D 逆龄抗衰",alias:"9D"},
 ]};
 const choose=(data,texts=["想了解更多"]) =>
   feature.resolveRecentPricingTreatment(data,texts,config);
 const lead={treatment_interest:"骨盆调理"};
 assert.equal(choose(lead).service,null,
   "historical CRM treatment alone is never permission for a new price");
 assert.equal(choose({...lead,recent_verified_treatment_consent:true}).service,"骨盆调理");
 assert.equal(choose({...lead,ad_treatment_interest:"骨盆调理"}).service,"骨盆调理",
   "SQL supplies only current sender-bound, recent provider-authenticated referrals");
 assert.equal(choose({...lead,ad_name:"骨盆调理体验"}).service,"骨盆调理");
 assert.equal(choose({...lead,ad_treatment_interest:"9D 逆龄抗衰"}).service,"9d 逆龄抗衰",
   "the latest verified ad can override a stale CRM treatment");
 assert.equal(choose({...lead,ad_name:"骨盆调理",ad_treatment_interest:"9D 逆龄抗衰"}).service,null);
 assert.equal(choose({...lead,recent_verified_treatment_consent:true},
   ["3D or 9D?"]).service,null,"comparison is not a treatment choice");
 assert.equal(choose({...lead,recent_verified_treatment_consent:true},
   ["3D"]).service,"3d 小颜术","latest stated interest overrides stale CRM interest");
 assert.equal(choose({...lead,recent_verified_treatment_consent:true},
   ["骨盆调理"]).service,"骨盆调理");
 const ambiguous=feature.select({...lead,recent_customer_messages:["你好"]},
   {requirePricingInterest:false,sendBothPelvicPackages:true});
 assert.deepEqual(ambiguous.offers,[],"no ad or consent proof means no promotion");
});

test("query is independent of third follow-up, sender-bound and uses fresh inbound evidence",()=>{
 const sql=repo.ELIGIBLE_SQL;
 // Reading the third-step marker to calculate spacing is allowed. It must
 // not become a prerequisite for standalone candidate discovery.
 const timingProjection=/CASE WHEN busy\.automated_follow_up_step\s*=\s*3 THEN '20' END/i;
 assert.match(sql,timingProjection);
 assert.doesNotMatch(sql.replace(timingProjection,"NULL"),/automated_follow_up_step\s*=\s*3/i);
 assert.match(sql,/sa\.sender_key=ANY\(\$1::text\[\]\)/);
 assert.match(sql,/inbound\.whatsapp_message_id LIKE 'wamid\.%'/);
 assert.match(sql,/inbound\.source_created_at IS NOT NULL/);
 assert.match(sql,/whatsapp_sender_message_context/);
 assert.match(sql,/whatsapp_sender_coexistence_history_messages/);
 assert.match(sql,/c\.takeover_by IS NULL/);
 assert.match(sql,/pricing_reminder_anchor_id=inbound\.id/);
 assert.match(sql,/has_accepted_package_a/);
 assert.match(sql,/next_preflight_retry_at/);
 assert.match(sql,/whatsapp_sender_billing_attempts/);
 assert.match(sql,/pricing_reminder_preflight_retries/);
 assert.match(sql,/quote\.content.*RM\[/s);
 assert.match(sql,/whatsapp_marketing_opt_out_at IS NULL/);
 assert.match(sql,/whatsapp_marketing_consent_events/);
 assert.match(sql,/consent_scope='treatment_followups_and_related_offers'/);
 assert.doesNotMatch(sql,/consent_lead.marketing_consent='opted_in'/);
 assert.match(sql,/COALESCE\(lead.marketing_consent,'unknown'\) <> 'opted_out'/);
 assert.doesNotMatch(sql,/VERIFIED_PRICING_CONSENT_SQL/);
 assert.match(sql,/proof_sender.sender_id=sa.id/);
 assert.match(sql,/proof.whatsapp_message_id=permission.provider_message_id/);
 assert.match(sql,/lead.treatment_interest/);
 assert.match(repo.stillEligible.toString(),/offer\?\.serviceName\|\|""/);
 assert.match(repo.stillEligible.toString(),/outbound\.automated_follow_up_target_service/);
 assert.match(sql,/lead\.id AS lead_id/);
 assert.match(repo.stillEligible.toString(),/candidate\.lead_id\?\?null/);
 assert.match(repo.stillEligible.toString(),/candidate\.treatment_interest\?\?null/);
 assert.match(repo.stillEligible.toString(),/JSON\.stringify\(candidate\.recent_customer_messages\|\|\[\]\)/);
 assert.match(sql,/appointment_set/);
});

test("customer-initiated follow-up does not require recorded marketing consent",()=>{
 const src=repo.ELIGIBLE_SQL;
 assert.match(src,/inbound\.whatsapp_message_id LIKE 'wamid\.%'/);
 assert.match(src,/inbound\.source_at > NOW\(\)-INTERVAL '23 hours 45 minutes'/);
 assert.match(src,/c\.whatsapp_opt_out_at IS NULL AND c\.whatsapp_marketing_opt_out_at IS NULL/);
 assert.doesNotMatch(src,/AND \$\{VERIFIED_PRICING_CONSENT_SQL\}/);
 assert.match(repo.stillEligible.toString(),/opted_out_lead/);
 assert.match(src,/FROM messages reply/);
 assert.match(src,/e.origin='system_fallback'/);
});

test("Package B is gated behind a verified A, and prevents resending uncertain results",()=>{
 const dbFunctions=[repo.claimAdditional.toString(),repo.stillEligible.toString(),repo.deferUnsent.toString(),
   repo.resumeDeferred.toString()].join("\n");
 assert.match(dbFunctions,/previous\.pricing_reminder_package_key='Package A'/);
 assert.doesNotMatch(dbFunctions,/gate\.state='idle'/);
 assert.match(dbFunctions,/media\.delivery_status IS DISTINCT FROM 'cancelled'/);
 assert.match(dbFunctions,/attempt\.state<>'rejected'/);
 assert.match(dbFunctions,/retry\.attempts<3/);
 assert.match(dbFunctions,/pricing_reminder_anchor_id/);
});
test("standalone sender checks keep existing stages and never enable messenger",()=>{
 const src=require("node:fs").readFileSync(require("node:path").join(__dirname,
  "../src/services/standalonePricingReminderService.js"),"utf8");
 assert.match(src,/const MAX_SENDS_PER_WAKE=2/);
 assert.match(src,/contact\.channel!=="whatsapp"/);
 assert.match(src,/origin:"ai_media"/);
 assert.match(src,/purpose:"marketing"/);
 assert.match(src,/await repo\.resumeDeferred/);
 assert.match(src,/await repo\.claimAdditional/);
 assert.match(src,/repo\.recordDecision/);
 assert.match(src,/reviewUnknownSecondaryBillingHoldsOnce/);
 assert.match(src,/contactsRepo\.setDeliveryAttention/);
 assert.match(src,/do not retry/);
 assert.match(repo.listUnresolvedSecondaryBillingHolds.toString(),/g\.state='unknown'/);
 assert.match(repo.listUnresolvedSecondaryBillingHolds.toString(),/c\.needs_attention IS DISTINCT FROM TRUE/);
});

test("new secondary billing holds are periodically discovered without repeated alerts",()=>{
 const src=require("node:fs").readFileSync(require("node:path").join(__dirname,
  "../src/services/standalonePricingReminderService.js"),"utf8");
 assert.match(src,/UNKNOWN_HOLD_REVIEW_INTERVAL_MS=5\*60\*1000/);
 assert.match(src,/unknownHoldReviewInFlight/);
 assert.match(src,/lastUnknownHoldReviewMs=nowMs/);
 const scanner=repo.listUnresolvedSecondaryBillingHolds.toString();
 assert.match(scanner,/delivery_attention_message_id IS DISTINCT FROM g\.message_id/);
 assert.match(scanner,/c\.attention_reason LIKE 'Delivery failed:%'/);
 assert.match(scanner,/c\.attention_reason LIKE 'Delivery unconfirmed:%'/);
 assert.match(scanner,/attempt\.state='unknown'/);
});

test("pricing reminders route Neutro full promo URLs through the secondary upload path",()=>{
 const helper=require("../src/services/whatsappSecondaryClinicImage");
 const url="https://da-chatbot-neutro-sense-tcm.onrender.com/promo-images/30";
 assert.deepEqual(helper.storedClinicImageRef(url),{id:30,purpose:"public_config"});
 const src=require("node:fs").readFileSync(require("node:path").join(__dirname,
  "../src/services/standalonePricingReminderService.js"),"utf8");
 assert.match(src,/if\(clinicImage\.storedClinicImageRef\(offer\.imageUrl\)\)/);
 assert.match(src,/transport\.uploadMedia\(/);
 assert.match(src,/transport\.sendMediaById\("image",uploaded\.mediaId/);
});

test("final eligibility shares the scheduler's quiet-hours collision rule for both December contacts",async()=>{
 const quietHours={enabled:true,start:"00:00",end:"07:00"};
 const options={senderKeys:["neutro_secondary"],activatedAt:activate,quietHours,returnDetails:true};
 for(const source_at of ["2026-12-09T23:50:21Z","2026-12-10T00:13:52Z"]){
   const fresh={allowed:true,source_at,last_automation_at:"2026-12-10T23:00:08Z",last_automation_slot_hours:"20",
     checked_at:"2026-12-10T23:05:08Z"};
   const db={query:async()=>({rows:[fresh]})};
   const candidate={contact_id:1,inbound_id:2,whatsapp_sender_id:3};
   assert.equal(feature.dueAt(fresh,quietHours).toISOString(),"2026-12-10T23:05:08.000Z");
   assert.equal((await repo.stillEligible(candidate,4,options,{},db)).allowed,true);
   fresh.checked_at="2026-12-10T23:04:59Z";
   const wait=await repo.stillEligible(candidate,4,options,{},db);
   assert.equal(wait.reason,"pricing_timing_wait");
   assert.equal(wait.nextAt,"2026-12-10T23:05:08.000Z");
   fresh.checked_at="2026-12-10T23:05:08Z";
   fresh.last_automation_slot_hours=null;
   const skip=await repo.stillEligible(candidate,4,options,{},db);
   assert.equal(skip.reason,"pricing_timing_no_safe_window");
   assert.equal(skip.nextAt,null);
   fresh.allowed=false;
   assert.equal((await repo.stillEligible(candidate,4,options,{},db)).reason,"pricing_live_eligibility_changed");
 }
});


test("Dec 10-14 missed morning windows have a safe prior-evening reminder",()=>{
 for(const source_at of ["2026-12-09T21:26:00Z","2026-12-09T23:07:00Z","2026-12-10T23:15:00Z","2026-12-12T22:12:00Z","2026-12-13T22:13:00Z"]){
   const c={source_at};
   const due=feature.dueAt(c);
   assert.ok(due);
   assert.equal(due.getUTCHours(),15);
   assert.equal(due.getUTCMinutes(),20);
   assert.equal(feature.beforeEnd(c,due),true);
 }
});
test("pricing uses appointment-only staff holds at scan and final eligibility",()=>{
 const {temporaryStaffConversationSql}=require("../src/utils/temporaryStaffConversation");
 const bookingOnly=temporaryStaffConversationSql("c","inbound",{appointmentOnly:true});
 assert.ok(repo.ELIGIBLE_SQL.includes(bookingOnly));
 assert.ok(repo.stillEligible.toString().includes('temporaryStaffConversationSql("c","inbound",{appointmentOnly:true})'));
});


test("late final follow-up cannot consume the previous evening price slot",()=>{
 const c={source_at:"2026-12-13T22:00:00Z",last_automation_at:"2026-12-14T15:30:00Z",last_automation_slot_hours:"20"};
 assert.equal(feature.dueAt(c).toISOString(),"2026-12-14T15:35:00.000Z");
 assert.equal(feature.dueAt({...c,last_automation_slot_hours:"6"}),null);
 assert.equal(feature.dueAt({...c,last_automation_at:"2026-12-14T15:58:00Z"}),null);
});
test("verified current selection is usable but ambiguous or stale CRM is not",()=>{
 const cfg={services:[{name:"骨盆调理"},{name:"3D 小颜术"}],serviceAliases:[]};
 const choose=(candidate,texts=["想了解更多"])=>feature.resolveRecentPricingTreatment(candidate,texts,cfg);
 assert.equal(choose({verified_treatment_status:"selected",verified_treatment_name:"骨盆调理"}).service,"骨盆调理");
 assert.equal(choose({verified_treatment_status:"ambiguous",ad_treatment_interest:"骨盆调理"}).service,null);
 assert.equal(choose({treatment_interest:"骨盆调理"}).service,null);
 assert.equal(choose({verified_treatment_status:"selected",verified_treatment_name:"骨盆调理"},["3D 小颜术"]).service,"3d 小颜术");
 assert.match(repo.ELIGIBLE_SQL,/choice\.whatsapp_customer_mutation IS NULL/);
 assert.match(repo.stillEligible.toString(),/verified_choice\.source_message_id IS NOT DISTINCT FROM/);
});
