"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const media=require("../src/services/whatsappSecondaryAiMediaQueue");
const MIN=60000;
const env={
 WHATSAPP_PRIMARY_SENDER_KEY:"neutro",
 WHATSAPP_SECONDARY_SENDER_KEY:"ariel",
 WHATSAPP_PAID_SECONDARY_AUTOMATION_MODE_ENABLED:"true",
 WHATSAPP_SECONDARY_AUTOMATION_AUDIENCE:"ads_only",
 WHATSAPP_SECONDARY_ADS_ONLY_ACTIVATED_AT:"2026-10-30T03:00:00Z",
 WHATSAPP_SECONDARY_CLINIC_CONTENT_SOURCE:"primary",
 WHATSAPP_SECONDARY_SHARED_CLINIC_CONTENT_APPROVED:"true",
 WHATSAPP_SECONDARY_AI_SEND_ENABLED:"true",
 WHATSAPP_SECONDARY_AI_MEDIA_ENABLED:"true",
 WHATSAPP_SECONDARY_SERVICE_CHARGES_ACKNOWLEDGED:"true",
 WHATSAPP_SECONDARY_AUTO_RECONCILE_ENABLED:"true",
 WHATSAPP_SECONDARY_RECEIPT_INGRESS_ENABLED:"true",
 WHATSAPP_SECONDARY_BILLING_RESERVATIONS_ENABLED:"true",
 WHATSAPP_SECONDARY_OUTBOUND_TRANSPORT_ENABLED:"true",
 WHATSAPP_SECONDARY_PHONE_NUMBER_ID:"100000000000002",
 WHATSAPP_SECONDARY_WABA_ID:"200000000000002",
};
function harness(t,start="2026-12-22T11:36:00Z"){
 const initial=Date.parse(start);
 let now=initial,seq=0;
 const timers=new Map(),logs=[],errors=[];
 let state={has_claimed:false,has_pending:true,has_pending_jobs:true,
   next_pending_at:new Date(initial-MIN),next_future_pending_at:null,
   next_priority_pending_at:null,next_pending_expiry_at:new Date(initial+240*MIN)};
 let ready=0,accepted=0,pending=0,runs=0,reads=0,fail=false,afterRun=null;
 const database={query:async sql=>{
   if(sql===media.RECOVERY_DEADLINE_SQL){
     reads++;
     if(fail)throw Error("read failed");
     return{rows:[{...state}]};
   }
   return{rows:[],rowCount:0};
 }};
 const run=async({onReadyJobs})=>{
   runs++;onReadyJobs(ready);
   const outcome={disabled:false,accepted,pending};
   if(afterRun){const action=afterRun;afterRun=null;await action();}
   return outcome;
 };
 assert.equal(media.start({env,database,run,now:()=>now,
   logger:{info:(_label,payload)=>logs.push(JSON.parse(payload)),error:(...a)=>errors.push(a)},
   setTimeoutImpl(fn,delay){const timer={id:++seq,unref(){}};timers.set(timer.id,{fn,at:now+delay});return timer;},
   clearTimeoutImpl(timer){timers.delete(timer.id);},
 }),true);
 t.after(()=>media.stop());
 async function advance(ms){
   const end=now+ms;
   while(true){
     const next=[...timers.entries()].sort((a,b)=>a[1].at-b[1].at)[0];
     if(!next || next[1].at>end)break;
     timers.delete(next[0]);now=Math.max(now,next[1].at);await next[1].fn();
   }
   now=Math.max(now,end);
 }
 return{advance,logs,errors,now:()=>now,delay:()=>[...timers.values()][0].at-now,
   get runs(){return runs;},get reads(){return reads;},
   patch:s=>{state={...state,...s};},
   result:(r,a=0,p=0)=>{ready=r;accepted=a;pending=p;},
   afterRun:fn=>{afterRun=fn;},fail:v=>{fail=v;},advanceInsideRun:ms=>{now+=ms;},
 };
}

test("repeated due-but-empty scheduled sweeps back off to ten minutes and leave a Neon idle window",async t=>{
 const h=harness(t);
 await h.advance(0);assert.equal(h.delay(),MIN);
 for(const [elapsed,next] of [[1,2],[2,4],[4,8],[8,10],[10,10]]){
   await h.advance(elapsed*MIN);assert.equal(h.delay(),next*MIN);
 }
 const before=h.reads;
 await h.advance(5*MIN);assert.equal(h.reads,before);
 assert.equal(h.logs.at(-1).blockedEmptyStreak,4);
 assert.equal(h.logs.at(-1).blockedEmptyBackoffMs,9*MIN);
 await h.advance(145*MIN);
 assert.ok(h.runs<=21,`three-hour empty loop should need at most ~21 sweeps, got ${h.runs}`);
});

test("new enqueue and receipt interrupt backed-off sweeps; ready work and failure retain the minute cadence",async t=>{
 const h=harness(t);await h.advance(15*MIN);assert.equal(h.delay(),10*MIN);
 h.result(1,1);const before=h.runs;
 assert.equal(media.wake("enqueue"),true);await h.advance(0);
 assert.equal(h.runs,before+1);assert.equal(h.logs.at(-1).trigger,"enqueue");assert.equal(h.delay(),MIN);
 h.result(0);await h.advance(15*MIN);assert.equal(h.delay(),10*MIN);
 h.result(1,0,1);assert.equal(media.wake("receipt"),true);await h.advance(0);
 assert.equal(h.logs.at(-1).trigger,"receipt");assert.equal(h.delay(),MIN);
 await h.advance(MIN);assert.equal(h.delay(),MIN,"ready but deferred work is not an empty sweep");
 h.result(0);await h.advance(15*MIN);assert.equal(h.delay(),10*MIN);
 h.fail(true);await h.advance(10*MIN);assert.equal(h.errors.length,1);assert.equal(h.delay(),MIN);
 h.fail(false);await h.advance(MIN);assert.equal(h.logs.at(-1).trigger,"error_retry");assert.equal(h.delay(),MIN);
});

test("another future retry and expiry cap the empty-sweep delay, including deadlines crossing a sweep",async t=>{
 const h=harness(t);await h.advance(15*MIN);assert.equal(h.delay(),10*MIN);
 h.patch({next_future_pending_at:new Date(h.now()+13*MIN)});
 await h.advance(10*MIN);assert.equal(h.delay(),3*MIN);
 h.patch({next_future_pending_at:null,next_pending_expiry_at:new Date(h.now()+15*MIN)});
 await h.advance(3*MIN);assert.equal(h.delay(),2*MIN,"wake at entry to final ten minutes, not expiry");
 await h.advance(2*MIN);assert.equal(h.delay(),MIN);
 h.patch({next_future_pending_at:new Date(h.now()+MIN+1000),next_pending_expiry_at:new Date(h.now()+60*MIN)});
 h.afterRun(()=>{h.advanceInsideRun(2000);h.patch({next_future_pending_at:null});});
 await h.advance(MIN);assert.equal(h.delay(),MIN,"a deadline crossed during selection must not be forgotten");
});

test("claimed work, unknown readiness, malformed new deadline fields and overnight customer-requested media keep normal cadence",async t=>{
 const h=harness(t);await h.advance(15*MIN);assert.equal(h.delay(),10*MIN);
 h.patch({has_claimed:true});await h.advance(10*MIN);assert.equal(h.delay(),MIN);
 h.patch({has_claimed:false,next_future_pending_at:undefined});await h.advance(MIN);assert.equal(h.delay(),MIN);
 h.patch({next_future_pending_at:null});h.result(undefined);await h.advance(MIN);assert.equal(h.delay(),MIN);
 h.result(0);h.afterRun(()=>{h.patch({has_claimed:true});});await h.advance(MIN);assert.equal(h.delay(),MIN);
 media.stop();
 const night=harness(t,"2026-12-22T17:00:00Z");
 night.patch({has_solicited_pending:true,next_solicited_at:new Date(night.now()-MIN)});
 await night.advance(5*MIN);assert.equal(night.delay(),MIN);
 night.patch({has_solicited_pending:false,has_direct_result_pending:true,next_direct_result_at:new Date(night.now()-MIN)});
 await night.advance(5*MIN);assert.equal(night.delay(),MIN);
});

test("enqueue during a sweep retains its immediate wake despite empty backoff",async t=>{
 const h=harness(t);await h.advance(15*MIN);assert.equal(h.delay(),10*MIN);
 h.afterRun(()=>{h.result(1,1);assert.equal(media.wake("enqueue"),true);});
 // First sweep sees zero ready jobs, then the enqueue wakes another pass.
 await h.advance(10*MIN);
 assert.equal(h.logs.at(-2).blockedEmptyBackoffMs,9*MIN);
 assert.equal(h.logs.at(-1).trigger,"enqueue");assert.equal(h.logs.at(-1).readyJobs,1);assert.equal(h.delay(),MIN);
});

test("ordinary future retries respect earlier expiry",()=>{
 const now=Date.parse("2026-12-22T11:36:00Z");
 assert.equal(media.nextMediaRecoveryDelay({has_claimed:false,has_pending:true,
   next_pending_at:new Date(now+30*MIN),next_pending_expiry_at:new Date(now+12*MIN)},now,env),12*MIN);
});


test("due customer pricing or result art never inherits daytime empty backoff, even without another wake",async t=>{
 const h=harness(t);
 // First confirm that ordinary blocked work really has backed off.
 await h.advance(15*MIN);assert.equal(h.delay(),10*MIN);
 const due=new Date(h.now()-MIN);
 h.patch({has_solicited_pending:true,next_solicited_at:due,next_priority_pending_at:due});
 await h.advance(10*MIN);assert.equal(h.delay(),MIN);
 await h.advance(5*MIN);assert.equal(h.delay(),MIN,"pricing remains responsive despite an accumulated streak");
 assert.equal(h.logs.at(-1).priorityDeadlineDue,true);
 assert.equal(h.logs.at(-1).blockedEmptyBackoffMs,0);
 let before=h.runs;
 h.result(1,1);await h.advance(MIN);assert.equal(h.runs,before+1);
 assert.equal(h.logs.at(-1).accepted,1,"silent eligibility change gets the next minute attempt");
 // A result job can still be pending after the recent-result quiet-hours
 // exception has lapsed. Its daytime protection does not depend on that flag.
 h.result(0);h.patch({has_solicited_pending:false,has_direct_result_pending:false,
   next_solicited_at:null,next_direct_result_at:null,next_priority_pending_at:due});
 await h.advance(5*MIN);assert.equal(h.delay(),MIN);
 before=h.runs;h.result(1,1);await h.advance(MIN);assert.equal(h.runs,before+1);
});

test("future priority preparation hold does not disable ordinary backoff, and priority that becomes due during a sweep is protected",async t=>{
 const h=harness(t);await h.advance(15*MIN);assert.equal(h.delay(),10*MIN);
 const due=new Date(h.now()+14*MIN);
 h.patch({has_solicited_pending:true,next_solicited_at:due,next_priority_pending_at:due,next_future_pending_at:due});
 await h.advance(10*MIN);assert.equal(h.delay(),4*MIN);
 await h.advance(4*MIN);assert.equal(h.delay(),MIN);
 h.patch({has_solicited_pending:false,next_priority_pending_at:null,next_future_pending_at:null});
 await h.advance(h.delay());assert.equal(h.delay(),10*MIN);
 h.afterRun(()=>{h.patch({has_direct_result_pending:true,next_direct_result_at:new Date(h.now()),next_priority_pending_at:new Date(h.now())});});
 await h.advance(10*MIN);assert.equal(h.delay(),MIN,"fresh post-sweep priority deadline restores minute checks");
});

test("ordinary blocked media can become eligible shortly before expiry and still receive a send attempt",async t=>{
 const h=harness(t);
 h.patch({next_pending_expiry_at:new Date(h.now()+19*MIN)});
 await h.advance(15*MIN);
 assert.equal(h.delay(),MIN,"already inside the final ten minutes");
 assert.equal(h.logs.at(-1).nearExpiryProtection,true);
 h.result(1,1);const before=h.runs;
 await h.advance(MIN);assert.equal(h.runs,before+1);
 assert.equal(h.logs.at(-1).accepted,1);
 assert.ok(h.now()<Date.parse("2026-12-22T11:55:00Z"));
});

test("missing priority or expiry data cannot authorize longer recovery intervals",async t=>{
 const h=harness(t);await h.advance(15*MIN);assert.equal(h.delay(),10*MIN);
 h.patch({next_priority_pending_at:undefined});await h.advance(10*MIN);assert.equal(h.delay(),MIN);
 h.patch({next_priority_pending_at:"invalid"});await h.advance(MIN);assert.equal(h.delay(),MIN);
 h.patch({next_priority_pending_at:null,next_pending_expiry_at:null});await h.advance(MIN);assert.equal(h.delay(),MIN);
 h.patch({next_pending_expiry_at:new Date(h.now()+60*MIN),has_solicited_pending:true});
 await h.advance(MIN);assert.equal(h.delay(),MIN,"contradictory priority fields fail safe");
});
