"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const express=require("express");
const {once}=require("node:events");
const access=require("../src/utils/accessControl");
const contacts=require("../src/db/contactsRepo");
const index=require("../src/db/inboxPageIndexRepo");
const eligibility=require("../src/services/whatsappSecondaryAdsOnlyEligibility");
const activation=require("../src/services/whatsappSenderActivationGate");
const {pool}=require("../src/db/db");

test("actual Inbox summary, full list and page avoid impossible secondary badge reads and preserve access",async t=>{
 const env={WHATSAPP_SECONDARY_AI_SEND_ENABLED:"true",
  WHATSAPP_PAID_SECONDARY_AUTOMATION_MODE_ENABLED:"true",WHATSAPP_PHONE_NUMBER_ID:"100"};
 const savedEnv=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
 Object.assign(process.env,env);
 const routerPath=require.resolve("../src/routes/conversations");
 const originalRouter=require.cache[routerPath];
 const original={
  canAccessContact:access.canAccessContact,getAccessibleContactIds:access.getAccessibleContactIds,
  list:contacts.listConversations,present:contacts.presentPortalContact,
  index:index.listInboxPageIndex,eligible:eligibility.eligibleSecondaryAiReplyContactIds,
  uses:activation.secondaryUsesPrimaryClinicContent,query:pool.query,
 };
 const base={channel:"whatsapp",whatsapp_sender_id:2,
  whatsapp_sender_phone_number_id:"200",whatsapp_sender_key:"neutro_secondary",
  whatsapp_sender_state:"active",whatsapp_sender_coexistence_enabled:true,
  mode:"ai",needs_attention:false};
 let rows=[
  {...base,contact_id:11,whatsapp_sender_id:1,whatsapp_sender_phone_number_id:"100",whatsapp_sender_key:"neutro"},
  {...base,contact_id:12,mode:"human"},
  {...base,contact_id:13,needs_attention:true},
  {...base,contact_id:14},
  {...base,contact_id:15},
  {...base,contact_id:16,whatsapp_sender_state:"suspended"},
 ];
 let allowed=[11,12,13,14,15,16],calls=[],listReads=0;
 const visible=()=>rows.filter(r=>allowed.includes(r.contact_id));
 access.canAccessContact=async(_user,id)=>allowed.includes(id);
 access.getAccessibleContactIds=async()=>[...allowed];
 contacts.listConversations=async opts=>{
  listReads++;
  if(opts.contactId!=null)return rows.filter(r=>r.contact_id===opts.contactId);
  return visible().filter(r=>!opts.contactIds||opts.contactIds.includes(r.contact_id));
 };
 contacts.presentPortalContact=row=>row;
 index.listInboxPageIndex=async()=>visible();
 activation.secondaryUsesPrimaryClinicContent=()=>true;
 eligibility.eligibleSecondaryAiReplyContactIds=async ids=>{
  calls.push([...ids]);return new Set(ids.filter(id=>id===14));
 };
 pool.query=async sql=>{
  assert.match(sql,/pg_current_wal_lsn/,"no unmocked database query");
  return {rows:[]};
 };
 let server;
 t.after(async()=>{
  if(server){server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve));}
  access.canAccessContact=original.canAccessContact;access.getAccessibleContactIds=original.getAccessibleContactIds;
  contacts.listConversations=original.list;contacts.presentPortalContact=original.present;
  index.listInboxPageIndex=original.index;eligibility.eligibleSecondaryAiReplyContactIds=original.eligible;
  activation.secondaryUsesPrimaryClinicContent=original.uses;pool.query=original.query;
  delete require.cache[routerPath];if(originalRouter)require.cache[routerPath]=originalRouter;
  for(const [k,v] of Object.entries(savedEnv)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
 });
 delete require.cache[routerPath];
 const app=express();
 app.use((req,_res,next)=>{req.user={id:1,username:"staff",role:"sales"};next();});
 app.use("/api/conversations",require(routerPath));
 server=app.listen(0,"127.0.0.1");await once(server,"listening");
 const get=async suffix=>fetch("http://127.0.0.1:"+server.address().port+"/api/conversations"+suffix);
 for(const id of [11,12,13,16]){
  const r=await get("/"+id+"/summary");assert.equal(r.status,200);
  assert.equal((await r.json()).whatsapp_secondary_ai_enabled,false);
 }
 assert.deepEqual(calls,[]);
 for(const id of [14,15]){
  const r=await get("/"+id+"/summary");assert.equal(r.status,200);
  assert.equal((await r.json()).whatsapp_secondary_ai_enabled,id===14);
 }
 assert.deepEqual(calls,[[14],[15]]);
 for(const suffix of ["/","/page","/?paged=true"]){
  calls=[];const r=await get(suffix);assert.equal(r.status,200);
  const body=await r.json(),items=Array.isArray(body)?body:body.items;
  assert.equal(items.length,6);
  assert.deepEqual(items.filter(x=>x.whatsapp_secondary_ai_enabled).map(x=>x.contact_id),[14]);
  assert.deepEqual(calls,[[14,15]]);
 }
 allowed=[11,12,13,16];calls=[];
 for(const suffix of ["/","/page"]){
  const r=await get(suffix);assert.equal(r.status,200);
  const body=await r.json(),items=Array.isArray(body)?body:body.items;
  assert.equal(items.length,4);assert.ok(items.every(x=>!x.whatsapp_secondary_ai_enabled));
 }
 assert.deepEqual(calls,[]);
 const prior=listReads;const denied=await get("/14/summary");
 assert.equal(denied.status,403);assert.equal(listReads,prior);assert.deepEqual(calls,[]);
});
