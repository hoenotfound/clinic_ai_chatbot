"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {secondaryAiIndicatorCandidate,readInboxSecondaryAiEligibility}=
  require("../src/utils/inboxSecondaryAiIndicator");
const env={WHATSAPP_SECONDARY_AI_SEND_ENABLED:"true",
  WHATSAPP_PAID_SECONDARY_AUTOMATION_MODE_ENABLED:"true"};
const row={contact_id:12,channel:"whatsapp",whatsapp_sender_key:"neutro_secondary",
  whatsapp_sender_state:"active",whatsapp_sender_coexistence_enabled:true,
  mode:"ai",needs_attention:false};
test("impossible secondary badges never trigger a database read",async()=>{
 const invalid=[
  {...row,channel:"instagram"},{...row,whatsapp_sender_key:"primary"},
  {...row,whatsapp_sender_state:"suspended"},{...row,whatsapp_sender_coexistence_enabled:false},
  {...row,mode:"human"},{...row,needs_attention:true},
 ];
 for(const r of invalid)assert.equal(secondaryAiIndicatorCandidate(r,env,()=>true),false);
 const readEligibility=()=>{throw Error("unexpected database read");};
 const options={env,usesPrimaryClinicContent:()=>true,readEligibility};
 assert.deepEqual(await readInboxSecondaryAiEligibility(invalid,options),new Set());
 assert.deepEqual(await readInboxSecondaryAiEligibility([],options),new Set());
 assert.deepEqual(await readInboxSecondaryAiEligibility([row],{...options,env:{}}),new Set());
 assert.deepEqual(await readInboxSecondaryAiEligibility([row],{...options,
  usesPrimaryClinicContent:()=>false}),new Set());
});
test("eligible badge candidates still use the authoritative batched read",async()=>{
 const calls=[];
 const result=await readInboxSecondaryAiEligibility([
  row,{...row,contact_id:13},{...row,contact_id:14,mode:"human"}
 ],{env,usesPrimaryClinicContent:()=>true,readEligibility:async ids=>{
  calls.push(ids);return new Set([13]);
 }});
 assert.deepEqual(calls,[[12,13]]);
 assert.deepEqual(result,new Set([13]),"local prerequisites never authorize a badge");
});
