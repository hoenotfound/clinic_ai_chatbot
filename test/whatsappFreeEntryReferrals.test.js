const test=require("node:test");
const assert=require("node:assert/strict");
const repo=require("../src/db/whatsappFreeEntryReferralsRepo");
const calls=[];
const db={async query(sql,values){calls.push({sql,values});return {rowCount:1}}};
test("Only actual inbound CTWA referral with ad evidence creates a distinct session",async()=>{
 calls.length=0;
 assert.equal(await repo.recordIfQualifying(7,88,{source:"meta_ads",sourceType:"ad",adId:"ad-12"},db),true);
 assert.equal(calls.length,1);
 assert.match(calls[0].sql,/ON CONFLICT \(origin_message_id\) DO NOTHING/);
 assert.deepEqual(calls[0].values,[88,7,null,"ad-12",null,null]);
 assert.equal(await repo.recordIfQualifying(7,89,{source:"meta_ads",sourceType:"post",adId:"ad-12"},db),false);
 assert.equal(await repo.recordIfQualifying(7,90,{source:"meta_ads",sourceType:"ad"},db),false);
 assert.equal(await repo.recordIfQualifying(7,91,{source:"organic",sourceType:"ad",adId:"ad-12"},db),false);
 assert.equal(calls.length,1);
});


const clinicConfig=require("../src/config/clinicConfig");
const config={businessName:"Neutro Sense TCM Centre",services:[{name:"3D 小颜术"},{name:"脉冲波调理"},{name:"骨盆调理"},{name:"徒手体态调理"}],
 serviceAliases:[{alias:"小颜术",officialService:"3D 小颜术"},{alias:"脉冲",officialService:"脉冲波调理"},{alias:"骨盆",officialService:"骨盆调理"},{alias:"徒手整骨",officialService:"徒手体态调理"}]};
function installConfig(t){
 const keys=Object.keys(config);
 const prior=Object.fromEntries(keys.map(k=>[k,clinicConfig[k]]));
 Object.assign(clinicConfig,config);
 t.after(()=>Object.assign(clinicConfig,prior));
}
test("new unresolved genuine ad referral resolves exact enriched origin before cached hierarchy",async t=>{
 installConfig(t);
 const queries=[];
 const database={async query(sql,params){
  queries.push({sql,params});
  if(sql.includes("AS exact_names"))return {rows:[{exact_names:["小颜术 5"],cached_name:"骨盆 1"}]};
  return {rowCount:1,rows:[{origin_message_id:88}]};
 },async connect(){return {...this,release(){}}}};
 assert.equal(await repo.recordIfQualifying(7,88,{source:"meta_ads",sourceType:"ad",adId:"120246874108890540",headline:"1次就能看到明显效果✨"},database),true);
 assert.equal(queries.length,6);
 assert.deepEqual(queries[0].params,[88,7,null,"120246874108890540","1次就能看到明显效果✨",null]);
 assert.match(queries[3].sql,/a\.first_message_id=\$1/);
 assert.match(queries[3].sql,/l\.contact_id=\$2/);
 assert.match(queries[3].sql,/a\.meta_ad_id=\$3/);
 assert.deepEqual(queries[3].params,[88,7,"120246874108890540"]);
 assert.match(queries[4].sql,/NULLIF\(BTRIM\(r\.treatment_interest\),''\) IS NULL/);
 assert.deepEqual(queries[4].params,[88,7,"120246874108890540","3D 小颜术",false,"enriched"]);
 assert.doesNotMatch(queries[4].sql,/SET ad_name|UPDATE leads|INSERT INTO messages/);
});
test("cache fallback supports a new ad click without first-touch attribution and fails closed on conflicts",()=>{
 for(const [evidence,expected] of [
  [{exact_names:[],cached_name:"脉冲5 – Copy 2"},"脉冲波调理"],
  [{exact_names:["小颜术 5"],cached_name:"脉冲5"},"3D 小颜术"],
  [{exact_names:["小颜术 5","脉冲5"],cached_name:"脉冲5"},null],
  [{exact_names:["小颜术 5 骨盆 1"],cached_name:"脉冲5"},null],
  [{exact_names:["1次就能看到明显效果✨"],cached_name:"脉冲5"},null],
  [{exact_names:[],cached_name:"Neutro Sense TCM Centre"},null],
  [undefined,null]
 ])assert.equal(repo.inferVerifiedAdTreatment(evidence,config),expected);
});
test("verified enrichment updates only the corresponding WhatsApp referral",async()=>{
 const queries=[];
 const database={async query(sql,params){queries.push({sql,params});return {rowCount:1}}};
 const a={source:"meta_ads",channel:"whatsapp",lead_id:9,first_message_id:88,meta_ad_id:"300"};
 const d={adId:"300",adName:"小颜术 5"};
 assert.equal(await repo.syncEnrichedReferralTreatment(a,d,database,config),true);
 assert.deepEqual(queries[0].params,[88]);
 assert.deepEqual(queries[1].params,[9,88,"300","3D 小颜术","enriched"]);
 assert.match(queries[1].sql,/l\.contact_id=r\.contact_id/);
 assert.match(queries[1].sql,/r\.origin_message_id=\$2 AND r\.meta_ad_id=\$3/);
 assert.match(queries[1].sql,/NULLIF\(BTRIM\(r\.treatment_interest\),''\) IS NULL/);
 for(const change of [{channel:"messenger"},{first_message_id:null},{meta_ad_id:"301"},{source:"organic"}])
  assert.equal(await repo.syncEnrichedReferralTreatment({...a,...change},d,database,config),false);
 assert.equal(await repo.syncEnrichedReferralTreatment(a,{...d,adName:"generic headline"},database,config),true);
 assert.deepEqual(queries[3].params,[9,88,"300",null,"conflict"]);
 assert.match(queries[3].sql,/r\.treatment_source IN \('cache','headline'\)/);
 assert.match(queries[3].sql,/r\.treatment_source='enriched' AND r\.treatment_interest IS DISTINCT FROM/);
 assert.equal(await repo.syncEnrichedReferralTreatment(a,d,database,{...config,businessName:"Other clinic"}),false);
 assert.equal(queries.length,4);
});
test("recognized but misleading headline is checked once against exact ad evidence; duplicates are ignored",async t=>{
 installConfig(t);
 for(const evidence of [
  {exact_names:["骨盆 1"],cached_name:"骨盆 1"},
  {exact_names:[],cached_name:"骨盆 1"}
 ]){
  const queries=[];
  const database={async query(sql,params){
    queries.push({sql,params});
    if(sql.includes("AS exact_names"))return {rows:[evidence]};
    return {rowCount:1};
  },async connect(){return {...this,release(){}}}};
  assert.equal(await repo.recordIfQualifying(7,88,{source:"meta_ads",sourceType:"ad",adId:"300",headline:"徒手整骨｜从头到脚🦶"},database),true);
  assert.match(queries[0].sql,/'headline'/);
  assert.equal(queries[0].params[5],"徒手体态调理");
  assert.match(queries[4].sql,/r\.treatment_source='headline'/);
  assert.deepEqual(queries[4].params,[88,7,"300","骨盆调理",false,evidence.exact_names.length?"enriched":"cache"]);
 }
 let calls=0;
 const duplicate={async query(){calls++;return {rowCount:0}}};
 assert.equal(await repo.recordIfQualifying(7,88,{source:"meta_ads",sourceType:"ad",adId:"300",headline:"徒手整骨"},duplicate),false);
 assert.equal(calls,1);
});
test("failed optional ad lookup preserves verified referral insertion",async t=>{
 installConfig(t);
 let calls=0;
 const database={async query(){calls++;return {rowCount:1}},async connect(){calls++;throw Error("unavailable")}};
 assert.equal(await repo.recordIfQualifying(7,88,{source:"meta_ads",sourceType:"ad",adId:"300",headline:"generic"},database),true);
 assert.equal(calls,2);
});
test("historical repair is dry-run by default and write-time cutoff is mandatory",async()=>{
 const {backfill}=require("../scripts/backfillVerifiedReferralTreatment");
 const queries=[];
 const database={async query(sql,params){
  queries.push({sql,params});
  if(sql.includes("SELECT data FROM clinic_config"))return {rows:[{data:config}]};
  if(sql.includes("SELECT r.origin_message_id,r.contact_id,r.meta_ad_id"))return {rows:[{origin_message_id:88,contact_id:7,meta_ad_id:"300"}]};
  if(sql.includes("AS exact_names"))return {rows:[{exact_names:[],cached_name:"小颜术 5"}]};
  return {rowCount:1};
 }};
 const logger={log(){}};
 assert.deepEqual(await backfill({database,logger}),{examined:1,resolvable:1,updated:0,unresolved:0,changedOrIneligible:0,pages:1,complete:true});
 assert.equal(queries.some(q=>/UPDATE /.test(q.sql)),false);
 assert.match(queries[1].sql,/r\.recorded_at < NOW\(\)-INTERVAL '8 days'/);
 queries.length=0;
 assert.equal((await backfill({database,logger,apply:true})).updated,1);
 assert.match(queries[3].sql,/r\.recorded_at < NOW\(\)-INTERVAL '8 days'/);
 assert.match(queries[3].sql,/COALESCE\(m\.source_created_at,m\.created_at\)<NOW\(\)-INTERVAL '8 days'/);
 assert.deepEqual(queries[3].params,[88,7,"300","3D 小颜术",true,"cache"]);
});

test("backfill moves past unresolved full pages and reports completion",async()=>{
 const {backfill}=require("../scripts/backfillVerifiedReferralTreatment");
 const cursors=[];
 const database={async query(sql,params){
  if(sql.includes("SELECT data FROM clinic_config"))return {rows:[{data:config}]};
  if(sql.includes("SELECT r.origin_message_id,r.contact_id,r.meta_ad_id")){
    cursors.push(params[1]);
    return {rows:params[1]>100?[{origin_message_id:100,contact_id:7,meta_ad_id:"300"}]:
      params[1]>99?[{origin_message_id:99,contact_id:7,meta_ad_id:"301"}]:[]};
  }
  if(sql.includes("AS exact_names"))return {rows:[{exact_names:[],cached_name:params[2]==="301"?"小颜术 5":"unknown"}]};
  throw Error("dry-run must never write");
 }};
 const totals=await backfill({database,limit:1,logger:{log(){}}});
 assert.deepEqual(cursors,[2147483648,100,99]);
 assert.equal(totals.examined,2);
 assert.equal(totals.unresolved,1);
 assert.equal(totals.resolvable,1);
 assert.equal(totals.complete,true);
});

test("scoped expired legacy headline repair requires unchanged original headline and value",async()=>{
 const {backfill}=require("../scripts/backfillVerifiedReferralTreatment");
 const queries=[];
 const database={async query(sql,params){
  queries.push({sql,params});
  if(sql.includes("SELECT data FROM clinic_config"))return {rows:[{data:config}]};
  if(sql.includes("SELECT r.origin_message_id"))return {rows:[{origin_message_id:88,contact_id:9599,meta_ad_id:"300",ad_name:"徒手整骨｜从头到脚🦶",treatment_interest:"徒手体态调理",treatment_source:null}]};
  if(sql.includes("AS exact_names"))return {rows:[{exact_names:["骨盆 1"]}]};
  return {rowCount:1};
 }};
 const result=await backfill({database,apply:true,contactIds:[9599,9613],logger:{log(){}}});
 assert.equal(result.updated,1);
 assert.deepEqual(queries[1].params,[250,2147483648,[9599,9613]]);
 assert.match(queries[3].sql,/r\.ad_name=\$7 AND r\.treatment_interest=\$8/);
 assert.match(queries[3].sql,/r\.recorded_at < NOW\(\)-INTERVAL '8 days'/);
 assert.deepEqual(queries[3].params,[88,9599,"300","骨盆调理",true,"enriched","徒手整骨｜从头到脚🦶","徒手体态调理"]);
});
