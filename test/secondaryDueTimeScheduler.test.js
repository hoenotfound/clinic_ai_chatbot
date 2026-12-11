"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {
  IDLE_RECHECK_MS,ERROR_RETRY_MS,DELIVERY_RECEIPT_WAKE_DELAY_MS,ROUTINE_MESSAGE_WAKE_BATCH_MS,
  nextAllowedClinicTime,nextSecondaryDueDelay,
  quietHoursNextOpenHint,hasSecondaryClinicQuietHoursGuard,
  createSecondaryDueScheduler,measureSecondaryWorkerRun,
  secondaryEventRequiresWake,
}=require("../src/utils/secondaryDueTimeScheduler");
const {createAdaptiveWorkerTimer}=require("../src/utils/adaptiveWorkerTimer");
const {takeWorkerActivity}=require("../src/utils/workerActivityMetrics");
const service=require("../src/services/whatsappSecondaryFollowUpService");
const marketing=require("../src/services/whatsappSecondaryMarketingFollowUpService");

const HOUR=60*60*1000;
const time=value=>Date.parse(value);

test("sender due hints keep all consent, ad, history and one-shot gates",()=>{
 for(const sql of [service.POTENTIAL_DUE_SQL,marketing.POTENTIAL_DUE_SQL]){
  assert.match(sql,/FROM whatsapp_sender_.*followup_rules rule/);
  assert.match(sql,/whatsapp_free_entry_referrals ads_ref/);
  assert.match(sql,/whatsapp_sender_coexistence_history_messages/);
  assert.match(sql,/whatsapp_opt_out_at IS NULL/);
  assert.match(sql,/marketing_consent='opted_in'/);
  assert.match(sql,/NOT EXISTS \(/);
  assert.match(sql,/INTERVAL '8 hours'/);
  assert.match(sql,/next_due_at/);
  assert.match(sql,/has_overdue/);
  assert.doesNotMatch(sql,/LIMIT \$5/);
  assert.doesNotMatch(sql,/\$9\b/);
  if(sql===service.POTENTIAL_DUE_SQL)assert.match(sql,/\$8::timestamptz/);
  else assert.doesNotMatch(sql,/\$8\b/);
  assert.match(sql,/\$6::text/);
  assert.match(sql,/\$7::timestamptz/);
  assert.match(sql,/\$5::timestamptz/);
 }
 assert.match(service.POTENTIAL_DUE_SQL,/role='assistant'/);
 assert.match(marketing.POTENTIAL_DUE_SQL,/operator_billing_approved=TRUE/);
 for(const sql of [marketing.CANDIDATES_SQL,marketing.RECHECK_SQL,
   marketing.POTENTIAL_DUE_SQL,marketing.EXTENDED_CANDIDATES_SQL]){
   assert.match(sql,/recent_seed AS MATERIALIZED/);
   assert.match(sql,/verified_seed AS MATERIALIZED/);
   assert.match(sql,/recent_contact\.legacy_ads_eligible/);
 }
 assert.match(marketing.POTENTIAL_DUE_SQL,/consent\.consent_scope='treatment_followups_and_related_offers'/);
 assert.match(marketing.POTENTIAL_DUE_SQL,/NOT EXISTS \(\s*SELECT 1 FROM whatsapp_sender_marketing_followup_attempts/);
 assert.match(service.CANDIDATES_SQL,/BETWEEN 7 AND 23/);
 assert.match(marketing.CANDIDATES_SQL,/BETWEEN 7 AND 23/);
});

test("service candidate and hint only scan recent inbound contacts before the original safety checks",()=>{
 for(const sql of [service.CANDIDATES_SQL,service.POTENTIAL_DUE_SQL]){
  assert.match(sql,/SELECT DISTINCT recent\.contact_id/);
  assert.match(sql,/FROM messages recent[\s\S]*?recent\.created_at > \$4::timestamptz - INTERVAL '24 hours'/);
  assert.match(sql,/recent\.role='user'/);
  assert.match(sql,/recent\.whatsapp_message_id IS NOT NULL/);
  assert.match(sql,/sc\.contact_id=recent_contact\.contact_id/);
  assert.match(sql,/ORDER BY CASE WHEN[\s\S]*?m\.created_at DESC,m\.id DESC LIMIT 1/,
   "normally the latest sender-bound inbound wins, except a repeated unreadable event may retain its verified recovery anchor");
  assert.match(sql,/whatsapp_sender_coexistence_history_messages/);
  assert.match(sql,/whatsapp_opt_out_at IS NULL/);
  assert.match(sql,/appointment_status/);
  assert.match(sql,/whatsapp_sender_followup_attempts/);
 }
 assert.match(service.RECHECK_SQL,/whatsapp_sender_followup_attempts attempt/);
 assert.doesNotMatch(service.RECHECK_SQL,/recent_contact/,
   "last provider recheck stays keyed to the exact reserved inbound");
 for(const [sql, days] of [
   [marketing.CANDIDATES_SQL, 5],
   [marketing.POTENTIAL_DUE_SQL, 5],
   [marketing.RECHECK_SQL, 5],
   [marketing.EXTENDED_CANDIDATES_SQL, 8],
   [marketing.EXTENDED_RECHECK_SQL, 8],
 ]){
  assert.match(sql,/SELECT DISTINCT recent\.contact_id/);
  assert.ok(sql.includes("recent.created_at > $4::timestamptz - INTERVAL '" + days + " days'"),
   "48h/66h need five days; Day4/Day6 keep the proven 8-day ad origin superset");
  assert.match(sql,/sc\.contact_id=recent_contact\.contact_id/);
  assert.match(sql,/whatsapp_marketing_consent_events consent/);
 }
});

test("scheduler shifts due sends during Malaysia quiet hours to 07:00 without delaying daytime slots",()=>{
 assert.equal(new Date(nextAllowedClinicTime(time("2026-11-01T18:00:00Z"))).toISOString(),
  "2026-11-01T23:00:00.000Z","02:00 MYT becomes 07:00 MYT");
 assert.equal(new Date(nextAllowedClinicTime(time("2026-11-02T01:12:00Z"))).toISOString(),
  "2026-11-02T01:12:00.000Z","09:12 MYT stays unchanged");
 const now=time("2026-11-01T17:00:00Z"); // 01:00 MYT
 assert.equal(nextSecondaryDueDelay({
  next_due_at:"2026-11-01T18:30:00Z",has_overdue:false,
 },now),6*HOUR,"02:30 MYT due wakes at 07:00 MYT");
 assert.equal(nextSecondaryDueDelay({
  next_due_at:null,has_overdue:true,
 },now),6*HOUR,"already overdue overnight must wake at quiet-hours end");
 assert.equal(nextSecondaryDueDelay({next_due_at:null,has_overdue:false},now),
  IDLE_RECHECK_MS,"no eligible slots means just the hourly backstop");
 assert.equal(nextSecondaryDueDelay({
  next_due_at:"2026-11-02T02:00:00Z",has_overdue:false,
 },time("2026-11-02T01:00:00Z")),HOUR);
 assert.equal(nextSecondaryDueDelay({
  next_due_at:null,has_overdue:true,
 },time("2026-11-02T01:00:00Z")),IDLE_RECHECK_MS,
 "skipped but overdue daytime work must not loop the database every second");
});

function fakeClock(initial){
 let clock=time(initial),nextId=1;
 const scheduled=new Map();
 const setTimeoutImpl=(fn,delay)=>{
  const handle={id:nextId++,unref(){}};
  scheduled.set(handle.id,{handle,fn,at:clock+delay});
  return handle;
 };
 const clearTimeoutImpl=handle=>scheduled.delete(handle?.id);
 const advance=async(ms)=>{
  const target=clock+ms;
  for(let guard=0;guard<50;guard++){
   const due=[...scheduled.values()].filter(x=>x.at<=target).sort((a,b)=>a.at-b.at)[0];
   if(!due){clock=target;return;}
   scheduled.delete(due.handle.id);
   clock=due.at;
   await due.fn();
  }
  assert.fail("timer loop must never spin");
 };
 return {now:()=>clock,advance,scheduled,createTimer:opts=>
  createAdaptiveWorkerTimer({...opts,now:()=>clock,setTimeoutImpl,clearTimeoutImpl})};
}
function fakeEvents(){
 const listeners=new Map();
 return {
  subscribe(topic,listener){
   const bucket=listeners.get(topic)||new Set();
   bucket.add(listener);listeners.set(topic,bucket);
   return()=>bucket.delete(listener);
  },
  publish(topic,payload){
   for(const fn of listeners.get(topic)||[])fn(payload);
  },
  listenerCount:topic=>listeners.get(topic)?.size||0,
 };
}

test("exact due timer sleeps, booking/opt-out events wake immediately, and stop unsubscribes",async()=>{
 const clock=fakeClock("2026-11-02T00:00:00Z");
 const events=fakeEvents();
 let runs=0,reads=0;
 const scheduler=createSecondaryDueScheduler({
  label:"Secondary due time test",
  env:{},database:{},events,
  createTimer:clock.createTimer,now:clock.now,
  run:async()=>{runs++;return {attempted:0,accepted:0};},
  readNextDue:async()=>{reads++;return{
   next_due_at:"2026-11-02T03:00:00Z",has_overdue:false,
  }},
 });
 assert.equal(scheduler.start(),true);
 await clock.advance(0);
 assert.equal(runs,1);assert.equal(reads,1);
 assert.equal(scheduler.state().dueAt,time("2026-11-02T03:00:00Z"));
 await clock.advance(30*60*1000);
 assert.equal(runs,1,"no five-minute polling while waiting for the due slot");
 events.publish("conversation_changed",{reason:"reaction",contactId:90});
 events.publish("conversation_changed",{reason:"contact_state",followUpStateUnchanged:true});
 events.publish("conversation_changed",{reason:"contact_state",inboxPresentationOnly:true,contactId:90});
 await Promise.resolve();
 assert.equal(scheduler.state().dueAt,time("2026-11-02T03:00:00Z"));
 events.publish("conversation_changed",{reason:"message",contactId:90});
 events.publish("pipeline_changed",{contactId:90,reason:"appointment_set"});
 events.publish("conversation_changed",{reason:"booking_confirmed",contactId:90});
 await Promise.resolve();
 await clock.advance(0);
 assert.equal(runs,2,"same-turn state events cause just one immediate run");
 events.publish("pipeline_changed",{contactId:90,reason:"marketing_opt_out"});
 await Promise.resolve();await clock.advance(0);
 assert.equal(runs,3,"opt-out must immediately recompute ineligibility");
 events.publish("secondary_followup_rules_changed",{type:"marketing"});
 await Promise.resolve();await clock.advance(0);
 assert.equal(runs,4,"new or disabled rule must recompute immediately");
 scheduler.stop();
 assert.equal(events.listenerCount("conversation_changed"),0);
 assert.equal(events.listenerCount("pipeline_changed"),0);
 assert.equal(events.listenerCount("secondary_followup_rules_changed"),0);
 assert.equal(clock.scheduled.size,0);
});

test("secondary delivery status bursts defer one query but booked, opted-out and new messages wake immediately",async()=>{
 const clock=fakeClock("2026-11-02T00:00:00Z"),events=fakeEvents();
 const env={WHATSAPP_SECONDARY_PHONE_NUMBER_ID:"1318355951360575"};
 let runs=0;
 const scheduler=createSecondaryDueScheduler({
  label:"Secondary receipt burst test",env,database:{},events,
  createTimer:clock.createTimer,now:clock.now,
  run:async()=>{runs++;return{attempted:0,accepted:0};},
  readNextDue:async()=>({next_due_at:"2026-11-02T03:00:00Z",has_overdue:false}),
 });
 const status={reason:"delivery_status",channel:"whatsapp",
  businessPhoneNumberId:"1318355951360575",deliveryStatus:"delivered"};
 scheduler.start();await clock.advance(0);
 assert.equal(runs,1);
 events.publish("conversation_changed",status);
 await Promise.resolve();
 assert.equal(scheduler.state().dueAt,clock.now()+DELIVERY_RECEIPT_WAKE_DELAY_MS);
 await clock.advance(1000);
 events.publish("conversation_changed",{...status,deliveryStatus:"read"});
 await Promise.resolve();
 assert.equal(scheduler.state().dueAt,
  time("2026-11-02T00:00:00Z")+DELIVERY_RECEIPT_WAKE_DELAY_MS);
 await clock.advance(DELIVERY_RECEIPT_WAKE_DELAY_MS-1001);
 assert.equal(runs,1,"repeated receipt updates must not repeatedly scan the database");
 await clock.advance(1);
 assert.equal(runs,2,"first receipt group triggers one bounded-delay check");
 events.publish("conversation_changed",status);
 await Promise.resolve();
 events.publish("pipeline_changed",{reason:"appointment_set"});
 await Promise.resolve();
 await clock.advance(0);
 assert.equal(runs,3,"booking updates override a pending receipt delay");
 events.publish("conversation_changed",status);await Promise.resolve();
 events.publish("conversation_changed",{reason:"whatsapp_opt_out"});await Promise.resolve();
 await clock.advance(0);
 assert.equal(runs,4,"opt-outs override a pending receipt delay");
 events.publish("conversation_changed",status);await Promise.resolve();
 events.publish("conversation_changed",{reason:"message",channel:"whatsapp",
  businessPhoneNumberId:"1318355951360575"});await Promise.resolve();
 await clock.advance(0);
 assert.equal(runs,5,"new customer messages remain immediate");
 scheduler.stop();
 assert.equal(clock.scheduled.size,0);
});

test("worker restart immediately checks overdue slots, then schedules the next genuine due time",async()=>{
 const clock=fakeClock("2026-11-02T00:00:00Z"),events=fakeEvents();
 let runs=0;
 const scheduler=createSecondaryDueScheduler({
  label:"Secondary restart recovery",env:{},database:{},events,
  createTimer:clock.createTimer,now:clock.now,
  run:async()=>{runs++;return{attempted:1,accepted:1};},
  readNextDue:async()=>({next_due_at:"2026-11-02T00:07:00Z",has_overdue:false}),
 });
 scheduler.start();
 await clock.advance(0);
 assert.equal(runs,1,"restart must catch up without waiting five minutes");
 await clock.advance(6*60*1000);
 assert.equal(runs,1);
 await clock.advance(60*1000);
 assert.equal(runs,2,"real due time is respected");
 scheduler.stop();
});

test("full secondary follow-up batches skip discarded due hints and still drain promptly",async()=>{
 const clock=fakeClock("2026-11-02T00:00:00Z"),events=fakeEvents();
 let runs=0,reads=0;
 const scheduler=createSecondaryDueScheduler({
  label:"Secondary backlog avoids an unnecessary hint query",
  env:{},database:{},events,
  createTimer:clock.createTimer,now:clock.now,
  run:async()=>({attempted:++runs===1?10:0,accepted:0}),
  readNextDue:async()=>{reads++;return{
   next_due_at:"2026-11-02T03:00:00Z",has_overdue:false,
  }},
 });
 scheduler.start();await clock.advance(0);
 assert.equal(runs,1);
 assert.equal(reads,0,"a full batch uses its ten-second drain delay without the discarded DB hint");
 assert.equal(scheduler.state().dueAt,time("2026-11-02T00:00:10Z"));
 await clock.advance(10*1000);
 assert.equal(runs,2,"the next batch remains on the existing ten-second cadence");
 assert.equal(reads,1,"after the backlog drains, restore the exact due-time lookup");
 assert.equal(scheduler.state().dueAt,time("2026-11-02T03:00:00Z"));
 scheduler.stop();
});

test("failed due lookups use existing five-minute error retry, never hot-loop",async()=>{
 const clock=fakeClock("2026-11-02T00:00:00Z"),events=fakeEvents();
 let runs=0,errors=0;
 const scheduler=createSecondaryDueScheduler({
  label:"Secondary scheduler error retry",env:{},database:{},events,
  createTimer:clock.createTimer,now:clock.now,
  logger:{error:()=>{errors++;}},
  run:async()=>{runs++;return{attempted:0,accepted:0};},
  readNextDue:async()=>{if(runs===1)throw Error("temporary Neon timeout");return null;},
 });
 scheduler.start();
 await clock.advance(0);
 assert.equal(runs,1);assert.equal(errors,1);
 await clock.advance(ERROR_RETRY_MS-1);
 assert.equal(runs,1);
 await clock.advance(1);
 assert.equal(runs,2);
 scheduler.stop();
});

test("legacy secondary metrics collect duration/failure without querying the database",async()=>{
 await measureSecondaryWorkerRun("Secondary tested passive monitor",async()=>null);
 await assert.rejects(()=>measureSecondaryWorkerRun(
  "Secondary tested passive failure",async()=>{throw Error("simulated");}),/simulated/);
 const rows=takeWorkerActivity();
 assert.equal(rows.find(r=>r.label==="Secondary tested passive monitor")?.runs,1);
 assert.equal(rows.find(r=>r.label==="Secondary tested passive failure")?.failures,1);
});

test("secondary scheduler ignores only proven unrelated inbound and CRM events",()=> {
 const env={WHATSAPP_SECONDARY_PHONE_NUMBER_ID:"1318355951360575"};
 const check=(type,payload)=>secondaryEventRequiresWake(type,payload,env);
 assert.equal(check("conversation_changed",{channel:"facebook",reason:"message"}),false);
 assert.equal(check("conversation_changed",{channel:"instagram",reason:"message"}),false);
 assert.equal(check("conversation_changed",{
  channel:"whatsapp",businessPhoneNumberId:"1408739622311791",reason:"message",
 }),false,"primary sender must never awaken secondary scheduler");
 assert.equal(check("conversation_changed",{
  channel:"whatsapp",businessPhoneNumberId:"1318355951360575",reason:"message",
 }),true,"verified secondary message must wake immediately");
 assert.equal(check("conversation_changed",{reason:"message",contactId:90}),true,
  "legacy publishers with unknown sender must still wake safely");
 assert.equal(check("conversation_changed",{
   reason:"delivery_status",channel:"whatsapp",
   businessPhoneNumberId:"1318355951360575",
   followUpStateUnchanged:true,deliveryStatus:"delivered",
 }),false,"verified already-sent automated step cannot create a new due slot");
 assert.equal(check("conversation_changed",{
   reason:"delivery_status",channel:"whatsapp",
   businessPhoneNumberId:"1318355951360575",
   deliveryStatus:"sent",
 }),true,"initial or unclassified secondary receipt still wakes");
 assert.equal(check("conversation_changed",{
   reason:"delivery_status",channel:"whatsapp",
   businessPhoneNumberId:"1318355951360575",
   deliveryStatus:"failed",
 }),true,"failed delivery status remains actionable");
 assert.equal(check("conversation_changed",{reason:"booking_confirmed"}),true);
 assert.equal(check("conversation_changed",{reason:"whatsapp_opt_out"}),true);
 assert.equal(check("pipeline_changed",{reason:"lead_scored"}),false);
 assert.equal(check("pipeline_changed",{reason:"meta_ad_enriched"}),false);
 assert.equal(check("pipeline_changed",{reason:"lead_assignment_recovered"}),false);
 assert.equal(check("conversation_changed",{reason:"lead_assignment_recovered"}),false);
 assert.equal(check("pipeline_changed",{reason:"appointment_set"}),true);
 assert.equal(check("pipeline_changed",{reason:"appointment_set",channel:"facebook"}),true,
  "a channel label alone cannot silence shared booking changes");
 assert.equal(check("pipeline_changed",{reason:"appointment_set",channel:"instagram"}),true);
 assert.equal(check("pipeline_changed",{reason:"whatsapp_opt_out",channel:"facebook"}),true,
  "cross-channel opt-out must never be ignored");
 assert.equal(check("pipeline_changed",{
  reason:"appointment_set",channel:"facebook",
  businessPhoneNumberId:env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID,
 }),true,"conflicting sender evidence must conservatively wake");
 assert.equal(check("pipeline_changed",{reason:"appointment_set",channel:"whatsapp"}),true,
  "WhatsApp booking must still trigger recheck");
 assert.equal(check("pipeline_changed",{reason:"lead_scored",channel:"facebook"}),false,
  "only proven CRM-only pipeline reasons may skip");
 assert.equal(check("pipeline_changed",{}),true);
 assert.equal(check("config_changed",{}),true);
});

test("both secondary schedulers ignore only proven unchanged status updates",async()=>{
 const clock=fakeClock("2026-11-02T00:00:00Z"),events=fakeEvents();
 const env={WHATSAPP_SECONDARY_PHONE_NUMBER_ID:"1318355951360575"};
 const counts={secondary_service:0,secondary_marketing:0};
 const schedulers=[];
 for(const lane of Object.keys(counts)){
   const scheduler=createSecondaryDueScheduler({
     label:lane==="secondary_marketing"
       ?"Secondary WhatsApp marketing followup scheduler"
       :"Secondary WhatsApp service followup scheduler",
     env,database:{},events,createTimer:clock.createTimer,now:clock.now,
     run:async()=>{counts[lane]++;return{attempted:0,accepted:0};},
     readNextDue:async()=>({next_due_at:"2026-11-02T03:00:00Z",has_overdue:false}),
   });
   scheduler.start();schedulers.push(scheduler);
 }
 try{
   await clock.advance(0);
   assert.deepEqual(counts,{secondary_service:1,secondary_marketing:1});
   const secondaryReceipt={
     reason:"delivery_status",channel:"whatsapp",
     businessPhoneNumberId:env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID,
     deliveryStatus:"delivered",
   };
   events.publish("conversation_changed",{
     ...secondaryReceipt,followUpStateUnchanged:true,
   });
   await Promise.resolve();await clock.advance(0);
   assert.deepEqual(counts,{secondary_service:1,secondary_marketing:1});
   events.publish("conversation_changed",secondaryReceipt);
   await Promise.resolve();await clock.advance(DELIVERY_RECEIPT_WAKE_DELAY_MS);
   assert.deepEqual(counts,{secondary_service:2,secondary_marketing:2},
     "unknown or first-reply receipts still wake both workers after the bounded receipt delay");
   events.publish("conversation_changed",{
     reason:"message",channel:"whatsapp",
     businessPhoneNumberId:env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID,
   });
   await Promise.resolve();await clock.advance(0);
   assert.deepEqual(counts,{secondary_service:3,secondary_marketing:3},
     "incoming messages remain immediate");
   events.publish("pipeline_changed",{reason:"appointment_set"});
   await Promise.resolve();await clock.advance(0);
   assert.deepEqual(counts,{secondary_service:4,secondary_marketing:4},
     "booking changes remain immediate");
 }finally{schedulers.forEach(s=>s.stop());}
});

test("unrelated verified events do not reschedule a genuine due slot",async()=>{
 const clock=fakeClock("2026-11-02T00:00:00Z"),events=fakeEvents();
 let runs=0;
 const scheduler=createSecondaryDueScheduler({
  label:"Secondary event routing test",
  env:{WHATSAPP_SECONDARY_PHONE_NUMBER_ID:"1318355951360575"},database:{},events,
  createTimer:clock.createTimer,now:clock.now,
  run:async()=>{runs++;return{attempted:0,accepted:0};},
  readNextDue:async()=>({next_due_at:"2026-11-02T03:00:00Z",has_overdue:false}),
 });
 scheduler.start();await clock.advance(0);
 events.publish("conversation_changed",{
  channel:"whatsapp",businessPhoneNumberId:"1408739622311791",reason:"message",
 });
 events.publish("conversation_changed",{channel:"facebook",reason:"message"});
 events.publish("pipeline_changed",{reason:"lead_scored"});
 await Promise.resolve();await clock.advance(0);
 assert.equal(runs,1,"proven unrelated events must not query Neon");
 events.publish("conversation_changed",{
  channel:"whatsapp",businessPhoneNumberId:"1318355951360575",reason:"message",
 });
 await Promise.resolve();await clock.advance(0);
 assert.equal(runs,2,"secondary message still wakes immediately");
 scheduler.stop();
});

test("secondary preflight skips full candidate scans until a fresh hint shows due work",async()=>{
 const clock=fakeClock("2026-11-02T00:00:00Z"),events=fakeEvents();
 let due=false,runs=0,reads=0;
 const scheduler=createSecondaryDueScheduler({
  label:"Secondary WhatsApp marketing followup scheduler",
  env:{},database:{},events,createTimer:clock.createTimer,now:clock.now,
  preflightDueHint:true,
  run:async()=>{runs++;return {attempted:0,accepted:0};},
  readNextDue:async()=>{reads++;return due
    ? {next_due_at:null,has_overdue:true}
    : {next_due_at:"2026-11-02T02:00:00Z",has_overdue:false};},
 });
 scheduler.start();await clock.advance(0);
 assert.equal(reads,1);
 assert.equal(runs,0,"no candidate scan when no slot could be due");
 assert.equal(scheduler.state().dueAt,time("2026-11-02T02:00:00Z"));
 events.publish("conversation_changed",{reason:"delivery_status",deliveryStatus:"sent"});
 await Promise.resolve();await clock.advance(DELIVERY_RECEIPT_WAKE_DELAY_MS);
 assert.equal(reads,2,"receipt wakes still read a fresh due hint");
 assert.equal(runs,0,"status-only wake avoids the full candidate scan");
 due=true;
 events.publish("conversation_changed",{reason:"message"});
 await Promise.resolve();await clock.advance(0);
 assert.equal(runs,1,"a new eligible customer message must run full safeguards");
 assert.equal(reads,4,"due work refreshes its hint after the candidate scan");
 events.publish("pipeline_changed",{reason:"appointment_set"});
 await Promise.resolve();await clock.advance(0);
 assert.equal(runs,2,"booking updates still trigger the full check when a slot is due");
 scheduler.stop();
 assert.equal(clock.scheduled.size,0);
});

test("secondary preflight fails open to the candidate scan for untrusted due hints",async()=>{
 const clock=fakeClock("2026-11-02T00:00:00Z"),events=fakeEvents();
 let runs=0,reads=0;
 const hints=[
  null,
  {next_due_at:"invalid",has_overdue:false},
  {next_due_at:null,has_overdue:null},
  {next_due_at:null,has_overdue:true},
 ];
 const scheduler=createSecondaryDueScheduler({
  label:"Secondary WhatsApp service followup scheduler",
  env:{},database:{},events,createTimer:clock.createTimer,now:clock.now,
  preflightDueHint:true,
  run:async()=>{runs++;return {attempted:0,accepted:0};},
  readNextDue:async()=>{reads++;return hints[Math.min(runs,hints.length-1)];},
 });
 scheduler.start();await clock.advance(0);
 assert.equal(runs,1,"null hint must not suppress due work");
 events.publish("conversation_changed",{reason:"message"});
 await Promise.resolve();await clock.advance(0);
 assert.equal(runs,2,"malformed future time must not suppress due work");
 events.publish("conversation_changed",{reason:"booking_confirmed"});
 await Promise.resolve();await clock.advance(0);
 assert.equal(runs,3,"ambiguous overdue flag must not suppress due work");
 events.publish("conversation_changed",{reason:"whatsapp_opt_out"});
 await Promise.resolve();await clock.advance(0);
 assert.equal(runs,4,"actual overdue work must still run");
 assert.equal(reads,8,"every full run reads preflight and post-run due hints");
 scheduler.stop();
});

test("no-due preflight never suppresses disabled or uncertain follow-up state",()=>{
 const {noPotentialDueNow}=require("../src/utils/secondaryDueTimeScheduler");
 const now=time("2026-11-02T00:00:00Z");
 assert.equal(noPotentialDueNow(null,now),false);
 assert.equal(noPotentialDueNow({has_overdue:true,next_due_at:null},now),false);
 assert.equal(noPotentialDueNow({has_overdue:null,next_due_at:null},now),false);
 assert.equal(noPotentialDueNow({has_overdue:false},now),false,
  "missing next_due_at is not a valid negative due hint");
 assert.equal(noPotentialDueNow({has_overdue:false,next_due_at:undefined},now),false,
  "undefined next_due_at must not be interpreted as a valid SQL NULL");
 assert.equal(noPotentialDueNow({has_overdue:false,next_due_at:"not-a-date"},now),false);
 assert.equal(noPotentialDueNow({has_overdue:false,next_due_at:"2026-11-01T23:59:59Z"},now),false);
 assert.equal(noPotentialDueNow({has_overdue:false,next_due_at:"2026-11-02T00:00:01Z"},now),true);
 assert.equal(noPotentialDueNow({has_overdue:false,next_due_at:null},now),true);
});

test("failed secondary preflight read falls back to normal scan before error backoff",async()=>{
 const clock=fakeClock("2026-11-02T00:00:00Z"),events=fakeEvents();
 let runs=0,reads=0,warnings=0;
 const scheduler=createSecondaryDueScheduler({
  label:"Secondary due-hint fail-open test",
  env:{},database:{},events,createTimer:clock.createTimer,now:clock.now,
  preflightDueHint:true,
  logger:{error:()=>assert.fail("preflight failure must not abort the worker"),
    warn:()=>warnings++},
  run:async()=>{runs++;return {attempted:0,accepted:0};},
  readNextDue:async()=>{
   reads++;
   if(reads===1)throw Error("temporary Neon error");
   return {next_due_at:"2026-11-02T02:00:00Z",has_overdue:false};
  },
 });
 scheduler.start();await clock.advance(0);
 assert.equal(runs,1,"the original full selector runs if preflight fails");
 assert.equal(reads,2,"the normal post-run hint still determines the next schedule");
 assert.equal(warnings,1);
 assert.equal(scheduler.state().dueAt,time("2026-11-02T02:00:00Z"));
 scheduler.stop();
});

test("combined secondary marketing hints do not turn missing lane data into no due work",()=>{
 const combine=marketing.combinePotentialDueHints;
 const none={next_due_at:null,has_overdue:false};
 const future={next_due_at:"2026-11-02T08:00:00Z",has_overdue:false};
 const due={next_due_at:null,has_overdue:true};
 assert.equal(combine([none,null]),null,"missing Day4 or general lane must force full query");
 assert.equal(combine([none,{next_due_at:null}]),null,"missing overdue boolean is uncertain");
 assert.equal(combine([none,{has_overdue:false}]),null,
  "an enabled lane with missing next_due_at must be uncertain");
 assert.equal(combine([none,{has_overdue:false,next_due_at:undefined}]),null,
  "undefined due-time values must be uncertain");
 assert.equal(combine([none,{next_due_at:"bad",has_overdue:false}]),null,
  "invalid future deadline must not be silently discarded");
 assert.equal(combine([]),null);
 assert.deepEqual(combine([none,none]),none);
 assert.equal(combine([none,due]).has_overdue,true);
 assert.equal(combine([none,future]).next_due_at.toISOString(),
  "2026-11-02T08:00:00.000Z");
});

test("unknown secondary due hints use five-minute recovery rather than one-hour sleep",async()=>{
 const clock=fakeClock("2026-11-02T00:00:00Z"),events=fakeEvents();
 let runs=0,reads=0;
 const scheduler=createSecondaryDueScheduler({
  label:"Secondary uncertain due recovery",env:{},database:{},events,
  createTimer:clock.createTimer,now:clock.now,preflightDueHint:true,
  run:async()=>{runs++;return {attempted:0,accepted:0};},
  readNextDue:async()=>{reads++;return null;},
 });
 scheduler.start();await clock.advance(0);
 assert.equal(runs,1,"a missing hint must execute the full candidate selector");
 assert.equal(reads,2,"both preflight and regular post-run hints are attempted");
 assert.equal(scheduler.state().dueAt,time("2026-11-02T00:05:00Z"),
  "unknown hint must not strand a due slot behind the one-hour idle backstop");
 await clock.advance(ERROR_RETRY_MS);
 assert.equal(runs,2,"recovery retries after five minutes");
 scheduler.stop();
});

test("known-empty secondary hints retain hourly recovery and no full scan",async()=>{
 const clock=fakeClock("2026-11-02T00:00:00Z"),events=fakeEvents();
 let runs=0;
 const scheduler=createSecondaryDueScheduler({
  label:"Secondary known-empty due idle",env:{},database:{},events,
  createTimer:clock.createTimer,now:clock.now,preflightDueHint:true,
  run:async()=>{runs++;return {attempted:0,accepted:0};},
  readNextDue:async()=>({next_due_at:null,has_overdue:false}),
 });
 scheduler.start();await clock.advance(0);
 assert.equal(runs,0,"no full scan when an aggregate proves no due work");
 assert.equal(scheduler.state().dueAt,time("2026-11-02T01:00:00Z"),
  "valid empty hints preserve the existing hourly idle recovery");
 scheduler.stop();
});

test("incomplete object-shaped secondary due hints use five-minute recovery",async()=>{
 const clock=fakeClock("2026-11-02T00:00:00Z"),events=fakeEvents();
 let runs=0;
 const scheduler=createSecondaryDueScheduler({
  label:"Secondary incomplete due recovery",env:{},database:{},events,
  createTimer:clock.createTimer,now:clock.now,preflightDueHint:true,
  run:async()=>{runs++;return {attempted:0,accepted:0};},
  readNextDue:async()=>({has_overdue:false,next_due_at:undefined}),
 });
 scheduler.start();await clock.advance(0);
 assert.equal(runs,1,"the incomplete preflight must not skip candidate processing");
 assert.equal(scheduler.state().dueAt,time("2026-11-02T00:05:00Z"),
  "the incomplete post-run hint must recheck promptly");
 scheduler.stop();
});

test("quiet-hour hints enforce the original 07:00 Malaysia opening without any SQL",()=>{
 const q=quietHoursNextOpenHint;
 assert.equal(new Date(q(time("2026-11-22T16:00:00Z")).next_due_at).toISOString(),
  "2026-11-22T23:00:00.000Z","midnight MYT waits until 07:00 MYT");
 assert.equal(new Date(q(time("2026-11-22T22:59:59Z")).next_due_at).toISOString(),
  "2026-11-22T23:00:00.000Z","06:59:59 is still quiet");
 assert.equal(q(time("2026-11-22T23:00:00Z")),null,"07:00 is eligible");
 assert.equal(q(time("2026-11-22T15:59:59Z")),null,"23:59:59 is eligible");
 assert.equal(q(NaN),null);
 assert.equal(q(Infinity),null);
 // The service recheck binds $4 to the sender key, not current time.
 // Full candidate discovery is the only way the worker starts a new send.
 assert.equal(hasSecondaryClinicQuietHoursGuard(service.RECHECK_SQL),false);
 for(const sql of [service.CANDIDATES_SQL,
   marketing.CANDIDATES_SQL,marketing.RECHECK_SQL,
   marketing.EXTENDED_CANDIDATES_SQL,marketing.EXTENDED_RECHECK_SQL,
   require("../src/services/neutroSecondaryGeneralMarketingSql").CANDIDATES_SQL,
   require("../src/services/neutroSecondaryGeneralMarketingSql").RECHECK_SQL]){
   assert.equal(hasSecondaryClinicQuietHoursGuard(sql),true,
    "all live send selectors must retain the hard quiet-hours predicate");
 }
 assert.equal(hasSecondaryClinicQuietHoursGuard("SELECT true"),false);
 const genuineGuard = "SELECT true\n   AND EXTRACT(HOUR FROM ($4::timestamptz AT TIME ZONE 'Asia/Kuala_Lumpur'))\n       BETWEEN 7 AND 23";
 assert.equal(hasSecondaryClinicQuietHoursGuard(genuineGuard),true);
 assert.equal(hasSecondaryClinicQuietHoursGuard(
   "SELECT true\n -- AND EXTRACT(HOUR FROM ($4::timestamptz AT TIME ZONE 'Asia/Kuala_Lumpur'))\n -- BETWEEN 7 AND 23"),false,
   "commented quiet-hour rule cannot enable skipping all nightly checks");
 assert.equal(hasSecondaryClinicQuietHoursGuard(
   "SELECT true /*\n AND EXTRACT(HOUR FROM ($4::timestamptz AT TIME ZONE 'Asia/Kuala_Lumpur'))\n BETWEEN 7 AND 23\n */"),false,
   "block-commented rule must not be treated as a real guard");
 assert.equal(hasSecondaryClinicQuietHoursGuard(
  "EXTRACT(HOUR FROM ($4::timestamptz AT TIME ZONE 'Asia/Kuala_Lumpur')) BETWEEN 8 AND 23"),false);
});

test("quiet-hour service and marketing wakes never query Neon and recheck at 07:00",async()=>{
 const clock=fakeClock("2026-11-22T20:00:00Z"),events=fakeEvents();
 const states={secondary_service:{scans:0,reads:0},
   secondary_marketing:{scans:0,reads:0}};
 const schedulers=[];
 for(const lane of Object.keys(states)){
  const state=states[lane];
  const scheduler=createSecondaryDueScheduler({
   label:lane==="secondary_service"
    ?"Secondary WhatsApp service followup scheduler"
    :"Secondary WhatsApp marketing followup scheduler",
   env:{},database:{},events,createTimer:clock.createTimer,now:clock.now,
   quietHoursPreflight:true,preflightDueHint:true,
   run:async()=>{state.scans++;return {attempted:0,accepted:0};},
   readNextDue:async()=>{state.reads++;return {
    next_due_at:null,has_overdue:true,
   };},
  });
  scheduler.start();schedulers.push(scheduler);
 }
 try{
  await clock.advance(0);
  assert.equal(states.secondary_service.reads,0);
  assert.equal(states.secondary_marketing.scans,0);
  for(const scheduler of schedulers)
   assert.equal(scheduler.state().dueAt,time("2026-11-22T23:00:00Z"));
  events.publish("conversation_changed",{reason:"message",channel:"whatsapp"});
  events.publish("pipeline_changed",{reason:"appointment_set"});
  await Promise.resolve();await clock.advance(0);
  events.publish("conversation_changed",{reason:"delivery_status",channel:"whatsapp"});
  await Promise.resolve();await clock.advance(DELIVERY_RECEIPT_WAKE_DELAY_MS);
  for(const state of Object.values(states))
   assert.deepEqual(state,{scans:0,reads:0},
    "receipt, booking, and messages cannot cause sends or SQL before 07:00");
  await clock.advance(time("2026-11-22T23:00:00Z")-clock.now()-1);
  for(const state of Object.values(states))assert.equal(state.reads,0);
  await clock.advance(1);
  for(const state of Object.values(states))
   assert.deepEqual(state,{scans:1,reads:2},
    "exact opening must run fresh due SQL, full eligibility and post-scan hint");
 }finally{for(const scheduler of schedulers)scheduler.stop();}
});

test("ordinary and all enabled marketing hints are batched in one SQL statement",()=>{
 const general=require("../src/services/neutroSecondaryGeneralMarketingSql");
 assert.equal(marketing.combinedPotentialDueSql({}),marketing.POTENTIAL_DUE_SQL,
  "disabled lanes preserve exact original ordinary hint");
 const sql=marketing.combinedPotentialDueSql({extended:true,general:true});
 assert.ok(sql.includes(marketing.POTENTIAL_DUE_SQL));
 assert.ok(sql.includes(marketing.EXTENDED_POTENTIAL_DUE_SQL));
 assert.ok(sql.includes(general.POTENTIAL_DUE_SQL));
 assert.equal(sql.split(" UNION ALL").length-1,2);
 assert.match(sql,/COALESCE\(BOOL_OR\(has_overdue\),FALSE\)/);
 assert.match(sql,/\$8::timestamptz/,"general marketing activation remains bound");
 assert.doesNotMatch(sql,/\$9\b/,"candidate LIMIT binding must be removed");
 const extendedOnly=marketing.combinedPotentialDueSql({extended:true,general:false});
 assert.equal(extendedOnly.split(" UNION ALL").length-1,1);
 assert.doesNotMatch(extendedOnly,/\$8::timestamptz/,
  "only general campaign uses the eighth due-hint parameter");
 const generalOnly=marketing.combinedPotentialDueSql({extended:false,general:true});
 assert.ok(generalOnly.includes(general.POTENTIAL_DUE_SQL));
 assert.equal(generalOnly.split(" UNION ALL").length-1,1);
});


test("only verified Inbox presentation writes skip secondary worker wakes",()=> {
 const check=(type,payload)=>secondaryEventRequiresWake(type,payload,{});
 assert.equal(check("conversation_changed",{reason:"contact_state",inboxPresentationOnly:true}),false);
 for (const payload of [
  {reason:"contact_state"},
  {reason:"contact_state",inboxPresentationOnly:false},
  {reason:"contact_state",inboxPresentationOnly:"true"},
  {reason:"message",inboxPresentationOnly:true},
  {reason:"message_updated",staffWaitingStateUnchanged:true},
  {reason:"booking_confirmed",inboxPresentationOnly:true},
  {reason:"whatsapp_marketing_opt_out",inboxPresentationOnly:true}
 ]) assert.equal(check("conversation_changed",payload),true,JSON.stringify(payload));
 assert.equal(check("pipeline_changed",{reason:"appointment_set",inboxPresentationOnly:true}),true);
});

test("eligibility-changing receipts keep three seconds and failure acceleration is independently opted in",async()=>{
 for(const enabled of [false,true]){
  const clock=fakeClock("2026-12-04T00:00:00Z"),events=fakeEvents();
  const env={WHATSAPP_SECONDARY_PHONE_NUMBER_ID:"123",
   NEUTRO_SECONDARY_RECEIPT_FAST_FAILURE_ENABLED:String(enabled)};
  let runs=0;
  const scheduler=createSecondaryDueScheduler({
   label:"Secondary receipt timing regression",env,database:{},events,
   createTimer:clock.createTimer,now:clock.now,
   run:async()=>{runs++;return{attempted:0,accepted:0};},
   readNextDue:async()=>({next_due_at:null,has_overdue:false}),
  });
  const receipt={reason:"delivery_status",channel:"whatsapp",businessPhoneNumberId:"123",deliveryStatus:"delivered"};
  scheduler.start();await clock.advance(0);
  events.publish("conversation_changed",receipt);await Promise.resolve();
  assert.equal(scheduler.state().dueAt,clock.now()+3000);
  await clock.advance(1000);
  events.publish("conversation_changed",{...receipt,deliveryStatus:"read"});await Promise.resolve();
  assert.equal(scheduler.state().dueAt,time("2026-12-04T00:00:00Z")+3000);
  events.publish("conversation_changed",{...receipt,deliveryStatus:"failed"});await Promise.resolve();
  await clock.advance(enabled?0:2000);assert.equal(runs,2);
  const idleDeadline=scheduler.state().dueAt;
  events.publish("conversation_changed",{...receipt,followUpStateUnchanged:true});await Promise.resolve();
  assert.equal(scheduler.state().dueAt,idleDeadline);
  events.publish("conversation_changed",{reason:"delivery_status"});await Promise.resolve();
  assert.equal(scheduler.state().dueAt,clock.now()+3000);
  await clock.advance(3000);assert.equal(runs,3);
  scheduler.stop();
 }
});

test("midnight inbound processing does not wait for secondary follow-up quiet hours or routine scoring",async()=>{
 const {processClaimedBatch}=require("../src/services/inboundProcessingService");
 const {routineLeadScoringDelay}=require("../src/services/leadScoringService");
 const clock=fakeClock("2026-12-03T16:00:00Z"),events=fakeEvents(); // 00:00 MYT
 const env={NEUTRO_IDLE_MAINTENANCE_ALIGN_ENABLED:"true",WHATSAPP_SECONDARY_PHONE_NUMBER_ID:"123"};
 let scans=0,reads=0;
 const scheduler=createSecondaryDueScheduler({
  label:"Secondary midnight regression",env,database:{},events,
  createTimer:clock.createTimer,now:clock.now,quietHoursPreflight:true,
  preflightDueHint:true,
  run:async()=>{scans++;return{attempted:0,accepted:0};},
  readNextDue:async()=>{reads++;return{next_due_at:null,has_overdue:false};},
 });
 scheduler.start();await clock.advance(0);
 const seen=[],completed=[];
 // Model/provider are mocked; exercise the real durable inbound batch handoff.
 const items=[{processingJobId:1,incoming:{id:"primary-midnight",channel:"whatsapp"}},
  {processingJobId:2,incoming:{id:"secondary-midnight",channel:"whatsapp"}}];
 assert.equal(routineLeadScoringDelay(env),300000);
 for(const item of items){
  events.publish("conversation_changed",{reason:"message",channel:"whatsapp"});
  await processClaimedBatch([item],async batch=>seen.push(batch[0].incoming.id),{
   markCompleted:async id=>{completed.push(id);return{id,status:"completed"};},
   markFailed:async()=>assert.fail("live inbound must not be blocked"),
  });
 }
 await Promise.resolve();await clock.advance(0);
 assert.deepEqual(seen,["primary-midnight","secondary-midnight"]);
 assert.deepEqual(completed,[1,2]);
 assert.equal(clock.now(),time("2026-12-03T16:00:00Z"),"no scoring or follow-up delay in inbound handoff");
 assert.equal(scans,0);assert.equal(reads,0);
 assert.equal(scheduler.state().dueAt,time("2026-12-03T23:00:00Z"));
 scheduler.stop();
});

function scopedFixture({hint,run,initial="2026-12-08T02:00:00Z",
 batchRoutineMessageEvents=false,label="Secondary WhatsApp service followup scheduler"}={}){
 const clock=fakeClock(initial),events=fakeEvents(),reads=[],runs=[];
 const scheduler=createSecondaryDueScheduler({
  label,env:{WHATSAPP_SECONDARY_SENDER_KEY:"neutro_secondary",WHATSAPP_SECONDARY_DELIVERY_ONLY:"true"},database:{},events,
  batchRoutineMessageEvents,
  createTimer:clock.createTimer,now:clock.now,preflightDueHint:true,scopeEventHints:true,
  readNextDue:async args=>{reads.push(args.contactIds??null);return hint?hint(args):{
   next_due_at:new Date(clock.now()+30*60*1000),has_overdue:false};},
  run:async args=>{runs.push(args);return run?run(args):{attempted:0,accepted:0};},
 });
 return {clock,events,reads,runs,scheduler};
}

test("contact-only checks preserve another customer's earlier global deadline",async()=>{
 let globalReads=0;
 const f=scopedFixture({hint:async({contactIds})=>contactIds?
  {next_due_at:null,has_overdue:false}:
  {next_due_at:new Date(time("2026-12-08T02:10:00Z")),has_overdue:++globalReads>1}});
 f.scheduler.start();await f.clock.advance(0);
 await f.clock.advance(60*1000);
 f.events.publish("conversation_changed",{contactId:21,reason:"delivery_status"});
 await Promise.resolve();await f.clock.advance(DELIVERY_RECEIPT_WAKE_DELAY_MS);
 assert.deepEqual(f.reads,[null,[21]]);
 assert.equal(f.scheduler.state().dueAt,time("2026-12-08T02:10:00Z"));
 await f.clock.advance(9*60*1000);
 assert.ok(f.runs.length>0,"another customer's due work still receives the full send scan");
 assert.ok(f.runs.every(args=>!args.contactIds),"send authorization remains global and fresh");
 f.scheduler.stop();
});

test("event bursts combine contact IDs and unknown events require a global hint",async()=>{
 const f=scopedFixture();f.scheduler.start();await f.clock.advance(0);
 for(const contactId of [21,22,21])f.events.publish("conversation_changed",{contactId,reason:"message"});
 await Promise.resolve();await f.clock.advance(0);
 assert.deepEqual(f.reads.at(-1),[21,22]);
 for(const payload of [{contactId:0},{contactId:true},{contactId:"1x"},{leadId:99}]){
  f.events.publish("pipeline_changed",payload);
  await Promise.resolve();await f.clock.advance(0);
  assert.equal(f.reads.at(-1),null);
 }
 f.events.publish("conversation_changed",{contactId:21,reason:"message"});
 f.events.publish("config_changed",{contactId:22});
 await Promise.resolve();await f.clock.advance(0);
 assert.equal(f.reads.at(-1),null,"global config changes override pending scoped work");
 f.scheduler.stop();
});

test("a scoped future due time can advance but never postpone global discovery",async()=>{
 const due=time("2026-12-08T02:04:00Z");
 const f=scopedFixture({hint:async({contactIds})=>({
  next_due_at:new Date(contactIds?due:time("2026-12-08T02:30:00Z")),has_overdue:false})});
 f.scheduler.start();await f.clock.advance(0);
 f.events.publish("pipeline_changed",{contactId:"21",reason:"stage_changed"});
 await Promise.resolve();await f.clock.advance(0);
 assert.deepEqual(f.reads,[null,[21]]);
 assert.equal(f.scheduler.state().dueAt,due);
 await f.clock.advance(4*60*1000);
 assert.equal(f.reads.at(-1),null,"reaching a due time always rechecks all contacts");
 f.scheduler.stop();
});

test("events arriving during a scoped read are not lost",async()=>{
 let release;
 const waiting=new Promise(resolve=>{release=resolve;});
 const f=scopedFixture({hint:async({contactIds})=>{
  if(contactIds?.includes(21))await waiting;
  return{next_due_at:null,has_overdue:false};
 }});
 f.scheduler.start();await f.clock.advance(0);
 f.events.publish("conversation_changed",{contactId:21,reason:"message"});
 await Promise.resolve();const running=f.clock.advance(0);await Promise.resolve();
 f.events.publish("conversation_changed",{contactId:22,reason:"contact_state"});
 await Promise.resolve();release();await running;await f.clock.advance(0);
 assert.deepEqual(f.reads,[null,[21],[22]]);
 f.scheduler.stop();
});

test("a failed or malformed scoped hint uses the full sender scan",async()=>{
 for(const broken of [null,{has_overdue:false},new Error("read unavailable")]){
  const f=scopedFixture({hint:async({contactIds})=>{
   if(!contactIds)return{next_due_at:null,has_overdue:false};
   if(broken instanceof Error)throw broken;return broken;
  }});
  f.scheduler.start();await f.clock.advance(0);
  f.events.publish("conversation_changed",{contactId:21,reason:"contact_state"});
  await Promise.resolve();await f.clock.advance(0);
  assert.equal(f.runs.length,1);
  assert.equal(f.reads.at(-1),null,"full post-scan hint restores all deadlines");
  f.scheduler.stop();
 }
});

test("continuous contact events cannot displace hourly global recovery",async()=>{
 const f=scopedFixture({hint:async()=>({next_due_at:null,has_overdue:false})});
 f.scheduler.start();await f.clock.advance(0);
 const recoveryAt=f.scheduler.state().dueAt;
 for(let i=0;i<5;i++){
  await f.clock.advance(10*60*1000);
  f.events.publish("conversation_changed",{contactId:i+1,reason:"message"});
  await Promise.resolve();await f.clock.advance(0);
  assert.equal(f.scheduler.state().dueAt,recoveryAt);
 }
 await f.clock.advance(10*60*1000);
 assert.equal(f.reads.at(-1),null);
 f.scheduler.stop();
});

test("service and every enabled marketing lane bind event contacts in their earliest seed",async()=>{
 const {scopeSecondaryDueSql}=require("../src/utils/secondaryDueTimeScheduler");
 const serviceSql=scopeSecondaryDueSql(service.POTENTIAL_DUE_SQL,9);
 assert.match(serviceSql,/AND recent.role='user' AND recent.contact_id=ANY\(\$9::int\[\]\)/);
 assert.match(serviceSql,/whatsapp_opt_out_at IS NULL/);
 for(const extended of [false,true])for(const general of [false,true]){
  const parameter=general?9:8;
  const sql=marketing.combinedPotentialDueSql({extended,general,scopeParameter:parameter});
  assert.equal((sql.match(/contact_id=ANY\(/g)||[]).length,1+Number(extended)+Number(general));
  assert.match(sql,new RegExp('\\$'+parameter+'::int\\[\\]'));
  assert.match(sql,/marketing_consent='opted_in'/);
 }
 assert.throws(()=>scopeSecondaryDueSql("SELECT 1",8),/mismatch/);
});


test("legacy billing receipts retain sender-wide discovery even with a contact ID",()=>{
 const {secondaryEventContactId}=require('../src/utils/secondaryDueTimeScheduler');
 const event={contactId:21,reason:'delivery_status'};
 assert.equal(secondaryEventContactId('conversation_changed',event,{}),null);
 assert.equal(secondaryEventContactId('conversation_changed',event,{
  WHATSAPP_SECONDARY_SENDER_KEY:'neutro_secondary',WHATSAPP_SECONDARY_DELIVERY_ONLY:'true',
 }),21);
});

test("routine secondary message batches are non-sliding and retain every changed contact",async()=>{
 for(const label of ["Secondary WhatsApp service followup scheduler","Secondary WhatsApp marketing followup scheduler"]){
  const f=scopedFixture({label,batchRoutineMessageEvents:true});
  f.scheduler.start();await f.clock.advance(0);
  const firstAt=f.clock.now()+ROUTINE_MESSAGE_WAKE_BATCH_MS;
  f.events.publish("conversation_changed",{contactId:21,reason:"message"});
  await Promise.resolve();await f.clock.advance(100);
  f.events.publish("conversation_changed",{contactId:22,reason:"message_updated"});
  await Promise.resolve();await f.clock.advance(100);
  f.events.publish("conversation_changed",{contactId:21,reason:"message"});
  await Promise.resolve();assert.equal(f.scheduler.state().dueAt,firstAt);
  assert.deepEqual(f.reads,[null]);
  await f.clock.advance(50);assert.deepEqual(f.reads,[null,[21,22]]);
  f.scheduler.stop();
 }
});
test("booking, opt-out, unknown events and config immediately supersede a routine batch",async()=>{
 const f=scopedFixture({batchRoutineMessageEvents:true});
 f.scheduler.start();await f.clock.advance(0);
 for(const [topic,payload] of [
  ["pipeline_changed",{contactId:22,reason:"appointment_set"}],
  ["conversation_changed",{contactId:22,reason:"whatsapp_opt_out"}],
  ["conversation_changed",{contactId:22,reason:"contact_state"}],
  ["conversation_changed",{reason:"message"}],
  ["config_changed",{contactId:22}],
  ["secondary_followup_rules_changed",{}],
 ]){
  const before=f.reads.length;
  f.events.publish("conversation_changed",{contactId:21,reason:"message"});
  await Promise.resolve();
  f.events.publish(topic,payload);await Promise.resolve();await f.clock.advance(0);
  assert.equal(f.reads.length,before+1);
  const scoped=topic!=="config_changed"&&topic!=="secondary_followup_rules_changed"&&payload.contactId;
  assert.deepEqual(f.reads.at(-1),scoped?[21,22]:null);
 }
 f.scheduler.stop();
});
test("a genuine due time wins over the routine secondary batching window",async()=>{
 const due=time("2026-12-08T02:00:01Z");
 let globalReads=0;
 const g=scopedFixture({batchRoutineMessageEvents:true,hint:async()=>({
  next_due_at:new Date(due),has_overdue:++globalReads===2})});
 g.scheduler.start();await g.clock.advance(0);await g.clock.advance(900);
 g.events.publish("conversation_changed",{contactId:21,reason:"message"});
 await Promise.resolve();assert.equal(g.scheduler.state().dueAt,due);
 await g.clock.advance(100);assert.equal(g.reads[1],null);
 assert.equal(g.runs.length,1);
 g.scheduler.stop();
});
test("routine secondary events arriving during a read survive into the next batch",async()=>{
 let release;
 const blocked=new Promise(resolve=>release=resolve);
 const f=scopedFixture({batchRoutineMessageEvents:true,hint:async({contactIds})=>{
  if(contactIds?.includes(21))await blocked;
  return {next_due_at:null,has_overdue:false};
 }});
 f.scheduler.start();await f.clock.advance(0);
 f.events.publish("conversation_changed",{contactId:21,reason:"message"});
 await Promise.resolve();
 const running=f.clock.advance(ROUTINE_MESSAGE_WAKE_BATCH_MS);await Promise.resolve();
 f.events.publish("conversation_changed",{contactId:22,reason:"message_updated"});
 await Promise.resolve();release();await running;
 await f.clock.advance(ROUTINE_MESSAGE_WAKE_BATCH_MS);
 assert.deepEqual(f.reads,[null,[21],[22]]);
 f.scheduler.stop();
});
test("routine message batching leaves signed receipt delay and scope intact",async()=>{
 const f=scopedFixture({batchRoutineMessageEvents:true});
 f.scheduler.start();await f.clock.advance(0);
 const due=f.clock.now()+DELIVERY_RECEIPT_WAKE_DELAY_MS;
 f.events.publish("conversation_changed",{contactId:21,reason:"delivery_status"});
 await Promise.resolve();assert.equal(f.scheduler.state().dueAt,due);
 await f.clock.advance(1000);
 f.events.publish("conversation_changed",{contactId:22,reason:"delivery_status"});
 await Promise.resolve();assert.equal(f.scheduler.state().dueAt,due);
 await f.clock.advance(2000);assert.deepEqual(f.reads,[null,[21,22]]);
 f.scheduler.stop();
});
test("secondary message scope overflow falls back to an immediate global hint",async()=>{
 const f=scopedFixture({batchRoutineMessageEvents:true});
 f.scheduler.start();await f.clock.advance(0);
 for(let id=1;id<=101;id++)f.events.publish("conversation_changed",{contactId:id,reason:"message"});
 await Promise.resolve();await f.clock.advance(0);
 assert.deepEqual(f.reads,[null,null]);
 f.scheduler.stop();
});
