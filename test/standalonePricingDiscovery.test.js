"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const feature=require("../src/services/standalonePricingReminderService");
const repo=require("../src/db/standalonePricingReminderRepo");
const config=require("../src/config/clinicConfig");
const {snapshotPricingDiscovery}=require("../src/utils/refreshWakeDiagnostics");

const now=new Date("2026-12-24T04:00:00Z");
const iso=offset=>new Date(now.getTime()+offset*60000).toISOString();
const timingHint=(id,minutesUntilDue,extra={})=>({
  contact_id:id,inbound_id:String(1000+id),source_at:iso(minutesUntilDue-22*60),
  last_automation_at:null,last_automation_slot_hours:null,next_preflight_retry_at:null,...extra,
});
const full=hint=>({...hint,whatsapp_sender_key:"neutro_secondary",recent_customer_messages:["骨盆调理"],
  sent_media:[],treatment_interest:"骨盆调理"});

function setup(t){
  const flags={
    NEUTRO_STANDALONE_PRICING_REMINDER_ENABLED:"true",
    NEUTRO_STANDALONE_PRICING_REMINDER_ACTIVATED_AT:"2026-11-12T12:00:00Z",
    NEUTRO_STANDALONE_PRICING_PRIMARY_ENABLED:"true",
    NEUTRO_STANDALONE_PRICING_SECONDARY_ENABLED:"true",
    CLINIC_TIMEZONE:"Asia/Kuala_Lumpur",
  };
  for(const [key,value] of Object.entries(flags)){
    const old=process.env[key];process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  const fixture={
    businessName:"Neutro Sense TCM Centre",
    automatedFollowUp:{enabled:true,quietHours:{enabled:false,start:"00:00",end:"07:00"}},
    services:[{name:"骨盆调理"}],serviceAliases:[],
    promotions:[{name:"Pelvis",linkedService:"骨盆调理",packages:[
      {name:"Package A",imageUrl:"/promo-images/40",caption:"RM388"},
    ]}],
  };
  for(const [key,value] of Object.entries(fixture)){
    const old=config[key];config[key]=value;t.after(()=>{config[key]=old;});
  }
  const cleanup=[],decisions=[];
  t.mock.method(repo,"listUnresolvedSecondaryBillingHolds",async()=>[]);
  t.mock.method(repo,"cancelExpiredTiming",async(...args)=>{cleanup.push(args);return[];});
  t.mock.method(repo,"recordDecision",async(c,reason)=>{decisions.push([c.contact_id,reason]);return true;});
  t.mock.method(repo,"claim",async()=>{assert.fail("a timing hint must not authorize a send");});
  return {cleanup,decisions};
}

test("timing SQL retains the identical eligibility tail and excludes expensive detail projections",async()=>{
  const opts={senderKeys:["neutro_secondary"],activatedAt:iso(-1440),contactIds:[42]};
  const fullSql=repo.buildEligibleSql([42]);
  const hintSql=repo.buildEligibleSql([42],{timingOnly:true});
  const eligibility=sql=>sql.slice(sql.indexOf("WHERE c.channel='whatsapp'"));
  assert.equal(eligibility(hintSql),eligibility(fullSql));
  assert.doesNotMatch(hintSql,/AS recent_customer_messages|AS sent_media|verified_ad ON TRUE|verified_choice ON TRUE|AS recent_verified_treatment_consent/);
  assert.match(hintSql,/last_automation_slot_hours/);
  assert.match(hintSql,/next_preflight_retry_at/);
  const calls=[];
  const db={query:async(sql,params)=>{calls.push({sql,params});return {rows:[]};}};
  await repo.listCandidateTimingHints(opts,db);
  assert.deepEqual(calls,[{sql:hintSql,params:[opts.senderKeys,opts.activatedAt,[42]]}]);
  await repo.listCandidateTimingHints({...opts,contactIds:[]},db);
  await repo.listCandidates({...opts,contactIds:[]},db);
  assert.equal(calls.length,1,"empty scope performs no database read");
});

test("future-only reminders avoid the expensive detail query while retaining exact earliest deadline",async t=>{
  setup(t);
  t.mock.method(repo,"listCandidateTimingHints",async({contactIds})=>{
    assert.deepEqual(contactIds,[1,2]);return [timingHint(1,180),timingHint(2,90)];
  });
  t.mock.method(repo,"listCandidates",async()=>assert.fail("future-only contact hydrated"));
  const priority=new Set();
  const next=await feature.runOnce(now,{contactIds:[1,2],pricingPriorityContacts:priority});
  assert.equal(next,iso(90));
  assert.equal(priority.size,0);
  const counters=snapshotPricingDiscovery().counters;
  assert.ok(counters.some(x=>x.key==="pricing_discovery|full_query_skipped" && x.total>=1));
  assert.ok(counters.some(x=>x.key==="pricing_discovery|future_candidate_deferred" && x.total>=2));
});

test("near-due consent priority, due work, and expiry use fresh details, not future contact history",async t=>{
  const {cleanup,decisions}=setup(t);
  const hints=[timingHint(1,180),timingHint(2,45),timingHint(3,-5),timingHint(4,-95),
    timingHint(5,120,{next_preflight_retry_at:iso(400)})];
  // The final hint's retry is outside the 23h30 service window; preserve the
  // former cancellation path. The due contact was opted out during discovery.
  t.mock.method(repo,"listCandidateTimingHints",async({contactIds})=>{
    assert.equal(contactIds,undefined);return hints;
  });
  t.mock.method(repo,"listCandidates",async({contactIds})=>{
    assert.deepEqual(contactIds,[2,3,4,5]);
    return [full(hints[1]),full(hints[3]),full(hints[4])];
  });
  const priority=new Set();
  assert.equal(await feature.runOnce(now,{pricingPriorityContacts:priority}),iso(45));
  assert.deepEqual([...priority],[2]);
  assert.deepEqual(decisions,[[4,"expired_before_dispatch"],[5,"retry_window_expired"]]);
  assert.deepEqual(cleanup,[[undefined],[[4],"1004"],[[5],"1005"]]);
});

test("future backoff uses the later safe retry and does not hydrate when priority is not needed",async t=>{
  setup(t);
  t.mock.method(repo,"listCandidateTimingHints",async()=>[
    timingHint(1,-10,{next_preflight_retry_at:iso(20)}),
    timingHint(2,120,{next_preflight_retry_at:iso(135)}),
  ]);
  t.mock.method(repo,"listCandidates",async()=>assert.fail("waiting retry hydrated"));
  assert.equal(await feature.runOnce(now,{contactIds:[1,2]}),iso(20));
});

test("malformed or failed timing probe falls back to the original contact scope",async t=>{
  setup(t);
  let scenario=0;
  t.mock.method(repo,"listCandidateTimingHints",async()=>{
    if(scenario===0)throw Error("probe failed");
    if(scenario===1)return [timingHint(99,80)];
    if(scenario===2)return [{...timingHint(1,80),last_automation_at:"invalid"}];
    return [timingHint(1,80),timingHint(1,80)];
  });
  let calls=0;
  t.mock.method(repo,"listCandidates",async({contactIds})=>{
    calls++;assert.deepEqual(contactIds,[1]);return [full(timingHint(1,80))];
  });
  for(scenario=0;scenario<4;scenario++)assert.equal(
    await feature.runOnce(now,{contactIds:[1]}),iso(80));
  assert.equal(calls,4);
});

test("empty discovery does not hydrate or schedule another pricing run",async t=>{
  setup(t);
  t.mock.method(repo,"listCandidateTimingHints",async()=>[]);
  t.mock.method(repo,"listCandidates",async()=>assert.fail("empty probe hydrated"));
  assert.equal(await feature.runOnce(now,{}),null);
});

test("a failed full detail lookup remains a worker error instead of silently losing due work",async t=>{
  setup(t);
  t.mock.method(repo,"listCandidateTimingHints",async()=>[timingHint(1,-5)]);
  t.mock.method(repo,"listCandidates",async()=>{throw Error("detail read failed");});
  await assert.rejects(feature.runOnce(now,{}),/detail read failed/);
});

test("a timing change between probe and hydration uses the fresh full candidate deadline",async t=>{
  setup(t);
  const due=timingHint(1,-5);
  t.mock.method(repo,"listCandidateTimingHints",async()=>[due]);
  t.mock.method(repo,"listCandidates",async({contactIds})=>{
    assert.deepEqual(contactIds,[1]);
    // An accepted follow-up after the probe moves the 45-minute spacing
    // deadline. Only the fresh candidate may decide the next run.
    return [full({...due,last_automation_at:iso(-10),last_automation_slot_hours:"20"})];
  });
  assert.equal(await feature.runOnce(now,{}),iso(35));
});

test("the timing-only path preserves the earlier evening instead of extending the safe window",async t=>{
  setup(t);
  config.automatedFollowUp={...config.automatedFollowUp,
    quietHours:{enabled:true,start:"00:00",end:"07:00"}};
  const source_at="2026-12-23T22:00:00Z";
  const hint=timingHint(1,0,{source_at});
  t.mock.method(repo,"listCandidateTimingHints",async()=>[hint]);
  t.mock.method(repo,"listCandidates",async()=>assert.fail("far-future reminder hydrated"));
  assert.equal(await feature.runOnce(now,{}),"2026-12-24T15:20:00.000Z");
});
