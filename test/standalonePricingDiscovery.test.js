"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const feature=require("../src/services/standalonePricingReminderService");
const repo=require("../src/db/standalonePricingReminderRepo");
const config=require("../src/config/clinicConfig");
const {detailDiscoveryBounds,dueAt,beforeEnd}=require("../src/utils/standalonePricingTiming");
const {snapshotPricingDiscovery}=require("../src/utils/refreshWakeDiagnostics");

const now=new Date("2026-12-24T04:00:00Z");
const iso=offset=>new Date(now.getTime()+offset*60000).toISOString();
const timingHint=(id,minutesUntilDue,extra={})=>({
  contact_id:id,inbound_id:String(1000+id),source_at:iso(minutesUntilDue-22*60),
  last_automation_at:null,last_automation_slot_hours:null,next_preflight_retry_at:null,...extra,
});
const timingOnly=hint=>({...hint,details_loaded:false,recent_customer_messages:null,sent_media:null});
const full=hint=>({...hint,details_loaded:true,whatsapp_sender_key:"neutro_secondary",recent_customer_messages:["骨盆调理"],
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

test("conditional projection uses the same eligibility tail and parameterized bounds",async()=>{
  const opts={senderKeys:["neutro_secondary"],activatedAt:iso(-1440),contactIds:[42],
    bounds:detailDiscoveryBounds(now,{enabled:false,start:"00:00",end:"07:00"},false)};
  const fullSql=repo.buildEligibleSql([42]);
  const conditional=repo.buildEligibleSql([42],{conditionalDetails:true});
  const eligibility=sql=>sql.slice(sql.indexOf("WHERE c.channel='whatsapp'"));
  assert.equal(eligibility(conditional),eligibility(fullSql));
  assert.match(conditional,/CASE WHEN detail_gate.load_details THEN \(SELECT COALESCE\(jsonb_agg/);
  assert.match(conditional,/detail_gate.load_details AS details_loaded/);
  assert.match(conditional,/AND detail_gate.load_details/);
  assert.match(conditional,/inbound.source_at <= NOW\(\)-INTERVAL '23 hours 30 minutes'/);
  assert.match(conditional,/done.inbound_message_id=inbound.id/);
  const calls=[];
  const db={query:async(sql,params)=>{calls.push({sql,params});return {rows:[]};}};
  await repo.listDiscoveryCandidates(opts,db);
  const b=opts.bounds;
  assert.deepEqual(calls,[{sql:conditional,params:[opts.senderKeys,opts.activatedAt,[42],
    b.sourceAtOrBefore,b.automationAtOrBefore,b.retryAtOrBefore,false]}]);
  await repo.listDiscoveryCandidates({...opts,contactIds:[]},db);
  assert.equal(calls.length,1);
});

test("future-only reminders omit detail history in one read and retain the exact earliest deadline",async t=>{
  setup(t);
  t.mock.method(repo,"listDiscoveryCandidates",async({contactIds,bounds})=>{
    assert.deepEqual(contactIds,[1,2]);assert.equal(bounds.reservePriority,true);
    return [timingOnly(timingHint(1,180)),timingOnly(timingHint(2,90))];
  });
  t.mock.method(repo,"listCandidates",async()=>assert.fail("future-only contact hydrated"));
  const priority=new Set();
  assert.equal(await feature.runOnce(now,{contactIds:[1,2],pricingPriorityContacts:priority}),iso(90));
  assert.equal(priority.size,0);
  const counters=snapshotPricingDiscovery().counters;
  assert.ok(counters.some(x=>x.key==="pricing_discovery|full_query_skipped" && x.total>=1));
  assert.ok(counters.some(x=>x.key==="pricing_discovery|future_candidate_deferred" && x.total>=2));
});

test("near-due consent priority, due work, and expiry use one read and minimal required history",async t=>{
  const {cleanup,decisions}=setup(t);
  const hints=[timingHint(1,180),timingHint(2,45),timingHint(4,-95),
    timingHint(5,120,{next_preflight_retry_at:iso(400)})];
  t.mock.method(repo,"listDiscoveryCandidates",async({contactIds,bounds})=>{
    assert.equal(contactIds,undefined);assert.equal(bounds.reservePriority,true);
    return [timingOnly(hints[0]),full(hints[1]),timingOnly(hints[2]),timingOnly(hints[3])];
  });
  t.mock.method(repo,"listCandidates",async()=>assert.fail("normal mixed scan cannot repeat eligibility"));
  const priority=new Set();
  assert.equal(await feature.runOnce(now,{pricingPriorityContacts:priority}),iso(45));
  assert.deepEqual([...priority],[2]);
  assert.deepEqual(decisions,[[4,"expired_before_dispatch"],[5,"retry_window_expired"]]);
  assert.deepEqual(cleanup,[[undefined],[[4],"1004"],[[5],"1005"]]);
});

test("disabled consent does not retrieve near-due or safely deferred retry details",async t=>{
  setup(t);
  t.mock.method(repo,"listDiscoveryCandidates",async({bounds})=>{
    assert.equal(bounds.reservePriority,false);
    return [timingOnly(timingHint(1,-10,{next_preflight_retry_at:iso(20)})),
      timingOnly(timingHint(2,30))];
  });
  t.mock.method(repo,"listCandidates",async()=>assert.fail("waiting retry hydrated"));
  assert.equal(await feature.runOnce(now,{contactIds:[1,2]}),iso(20));
});

test("malformed or failed conditional read falls back to the original contact scope",async t=>{
  setup(t);
  let scenario=0;
  t.mock.method(repo,"listDiscoveryCandidates",async()=>{
    if(scenario===0)throw Error("probe failed");
    if(scenario===1)return [timingOnly(timingHint(99,80))];
    if(scenario===2)return [{...timingOnly(timingHint(1,80)),last_automation_at:"invalid"}];
    if(scenario===3)return [timingOnly(timingHint(1,80)),timingOnly(timingHint(1,80))];
    return [timingHint(1,80)];
  });
  let calls=0;
  t.mock.method(repo,"listCandidates",async({contactIds})=>{
    calls++;assert.deepEqual(contactIds,[1]);return [full(timingHint(1,80))];
  });
  for(scenario=0;scenario<5;scenario++)assert.equal(
    await feature.runOnce(now,{contactIds:[1]}),iso(80));
  assert.equal(calls,5);
});

test("empty discovery does not hydrate or schedule another pricing run",async t=>{
  setup(t);
  t.mock.method(repo,"listDiscoveryCandidates",async()=>[]);
  t.mock.method(repo,"listCandidates",async()=>assert.fail("empty probe hydrated"));
  assert.equal(await feature.runOnce(now,{}),null);
  assert.ok(snapshotPricingDiscovery().counters.some(x=>x.key==="pricing_discovery|conditional_empty"));
});

test("an unexpected missing due projection is re-read in original eligibility scope",async t=>{
  setup(t);
  const due=timingHint(1,-5);
  t.mock.method(repo,"listDiscoveryCandidates",async()=>[timingOnly(due),timingOnly(timingHint(2,120))]);
  t.mock.method(repo,"listCandidates",async({contactIds})=>{
    assert.deepEqual(contactIds,[1]);
    // A fresh accepted follow-up moves the 45-minute spacing deadline.
    return [full({...due,last_automation_at:iso(-10),last_automation_slot_hours:"20"})];
  });
  assert.equal(await feature.runOnce(now,{}),iso(35));
});

test("a failed exceptional detail lookup remains a worker error rather than losing due work",async t=>{
  setup(t);
  t.mock.method(repo,"listDiscoveryCandidates",async()=>[timingOnly(timingHint(1,-5))]);
  t.mock.method(repo,"listCandidates",async()=>{throw Error("detail read failed");});
  await assert.rejects(feature.runOnce(now,{}),/detail read failed/);
});

test("a changed consent or promotion can make an earlier skipped anchor eligible again",async t=>{
  const {decisions}=setup(t);
  const RealDate=Date;
  global.Date=class extends RealDate {
    constructor(...args){super(...(args.length?args:[now.getTime()]));}
    static now(){return now.getTime();}
  };
  t.after(()=>{global.Date=RealDate;});
  const hint=timingHint(1,-5);
  const skipped={...full(hint),recent_customer_messages:["Hello"],
    recorded_pricing_skips:["standalone:skipped:ambiguous_or_missing_customer_treatment"]};
  // Use the actual skip reason generated by the existing selector.
  skipped.recorded_pricing_skips=["standalone:skipped:"+feature.select(skipped,feature.settings()).reason];
  let candidate=skipped,claims=0;
  t.mock.method(repo,"listDiscoveryCandidates",async()=>[candidate]);
  t.mock.method(repo,"listCandidates",async()=>assert.fail("unnecessary second read"));
  t.mock.method(repo,"listRecentStaffImages",async()=>[]);
  t.mock.method(repo,"resumeDeferred",async()=>null);
  t.mock.method(repo,"claim",async()=>{claims++;return null;});
  t.mock.method(repo,"claimAdditional",async()=>null);
  await feature.runOnce(now,{});
  assert.deepEqual(decisions,[],"an identical previous skip needs no duplicate insert");
  assert.equal(claims,0);
  candidate={...full(hint),recorded_pricing_skips:skipped.recorded_pricing_skips};
  await feature.runOnce(now,{});
  assert.equal(claims,1,"the same anchor is reconsidered using fresh verified interest");
});

test("conservative Malaysia bounds include real due and priority times at quiet-hour transitions",async t=>{
  setup(t);
  const quiet={enabled:true,start:"00:00",end:"07:00"};
  // Cover the prior evening, midnight and reopening, and the five-minute
  // exception for a late accepted 20h nudge.
  const cases=[
    {source_at:"2026-12-23T22:00:00Z"},
    {source_at:"2026-12-24T00:26:56Z"},
    {source_at:"2026-12-23T23:43:02Z",last_automation_at:"2026-12-24T23:00:07Z",last_automation_slot_hours:"20"},
    {source_at:"2026-12-23T10:00:00Z",last_automation_at:"2026-12-24T07:50:00Z"},
  ];
  for(const candidate of cases){
    const due=dueAt(candidate,quiet);
    if(!due)continue;
    for(const reserve of [false,true]){
      const at=new Date(due.getTime()-(reserve?45*60000:0));
      assert.ok(beforeEnd(candidate,at));
      const bounds=detailDiscoveryBounds(at,quiet,reserve);
      assert.ok(Date.parse(candidate.source_at)<=Date.parse(bounds.sourceAtOrBefore));
      if(candidate.last_automation_at)assert.ok(
        Date.parse(candidate.last_automation_at)<=Date.parse(bounds.automationAtOrBefore));
    }
  }
  // 23:19:59 MYT is outside the previous-evening projection; 23:20 includes
  // the following quiet window without assuming any actual send eligibility.
  const before=detailDiscoveryBounds(new Date("2026-12-24T15:19:59Z"),quiet,false);
  const at=detailDiscoveryBounds(new Date("2026-12-24T15:20:00Z"),quiet,false);
  assert.equal(before.sourceAtOrBefore,"2026-12-23T17:19:59.000Z");
  assert.equal(at.sourceAtOrBefore,"2026-12-24T01:00:00.000Z");
});

test("unsupported quiet-hours schedule falls back without losing deadlines",async t=>{
  setup(t);
  config.automatedFollowUp={...config.automatedFollowUp,
    quietHours:{enabled:true,start:"01:00",end:"06:00"}};
  t.mock.method(repo,"listDiscoveryCandidates",async()=>assert.fail("unbounded schedule cannot use partial projection"));
  t.mock.method(repo,"listCandidates",async()=>[full(timingHint(1,120))]);
  assert.equal(await feature.runOnce(now,{}),iso(120));
});
