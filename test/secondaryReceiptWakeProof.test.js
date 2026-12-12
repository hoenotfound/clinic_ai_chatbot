"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createSecondaryReceiptWakeProof}=require("../src/utils/secondaryReceiptWakeProof");
const env={NEUTRO_IDLE_MAINTENANCE_ALIGN_ENABLED:"true",
  WHATSAPP_SECONDARY_PHONE_NUMBER_ID:"123",WHATSAPP_SECONDARY_WABA_ID:"456"};
function input(overrides={}){
  return {env,scope:{channel:"whatsapp",businessPhoneNumberId:"123"},direct:true,
    message:{id:1,contact_id:2,whatsapp_message_id:"wamid.test",role:"assistant",
      providerStatus:"delivered",delivery_status:"delivered",receiptPricingType:null,
      receiptPricingBillable:null,receiptPricingCategory:null},...overrides};
}
const publish=(proof,item)=>proof.publish(item,()=>{});
test("first delivered/read receipt wakes; later confirmed read ticks preserve Inbox events without a rescan",()=>{
  const proof=createSecondaryReceiptWakeProof(),seen=[];
  const delivered=input();
  assert.equal(proof.publish(delivered,skip=>seen.push(skip)),false);
  const read=input({message:{...delivered.message,providerStatus:"read",delivery_status:"read"}});
  assert.equal(proof.publish(read,skip=>seen.push(skip)),true);
  assert.equal(proof.publish(read,skip=>seen.push(skip)),true);
  assert.deepEqual(seen,[false,true,true],"every receipt still publishes to Inbox");
  assert.equal(publish(createSecondaryReceiptWakeProof(),read),false,"restart has no proof");
});
test("first sent, failures, pricing changes, unknown sender and billing flows never suppress a wake",()=>{
  const original=input();
  for(const changed of [
    {message:{...original.message,providerStatus:"sent",delivery_status:"sent"}},
    {message:{...original.message,providerStatus:"failed",delivery_status:"read"}},
    {message:{...original.message,providerStatus:"read",delivery_status:"failed"}},
    {message:{...original.message,receiptPricingBillable:true}},
    {message:{...original.message,receiptPricingType:"free_entry_point"}},
    {message:{...original.message,receiptPricingCategory:"service"}},
    {message:{...original.message,role:"user"}},
    {scope:{channel:"whatsapp"}}, {direct:false},
    {env:{...env,NEUTRO_IDLE_MAINTENANCE_ALIGN_ENABLED:"false"}},
  ]){
    const proof=createSecondaryReceiptWakeProof();
    assert.equal(publish(proof,original),false);
    assert.equal(publish(proof,input(changed)),false);
  }
  const proof=createSecondaryReceiptWakeProof();
  publish(proof,original);
  publish(proof,input({message:{...original.message,providerStatus:"failed"}}));
  assert.equal(publish(proof,original),false,"success after a failure must wake again");
});
test("proof cannot cross contacts, messages, numbers or accounts and expires without sliding",()=>{
  let now=0;
  const proof=createSecondaryReceiptWakeProof({now:()=>now,ttlMs:100,maxEntries:2}),original=input();
  publish(proof,original);
  for(const message of [{...original.message,contact_id:3},{...original.message,id:4},
    {...original.message,whatsapp_message_id:"wamid.other"}])assert.equal(publish(proof,input({message})),false);
  assert.equal(publish(proof,original),false,"eviction restores the normal wake");
  assert.equal(publish(proof,input({env:{...env,WHATSAPP_SECONDARY_WABA_ID:"789"}})),false);
  assert.equal(publish(proof,input({env:{...env,WHATSAPP_SECONDARY_PHONE_NUMBER_ID:"789"}})),false);
  now=50;assert.equal(publish(proof,original),true);
  now=100;assert.equal(publish(proof,original),false,"expiry is anchored to first proof");
  proof.clear();assert.equal(publish(proof,original),false);
});
test("failed publication never establishes or preserves skip proof",()=>{
  const proof=createSecondaryReceiptWakeProof(),original=input();
  publish(proof,original);
  assert.throws(()=>proof.publish(original,()=>{throw Error("publication failed");}));
  assert.equal(publish(proof,original),false);
});

 test("late sent ticks retain existing proof but never establish or renew it",()=>{
  let now=0;
  const proof=createSecondaryReceiptWakeProof({now:()=>now,ttlMs:100});
  const delivered=input();
  const late=input({message:{...delivered.message,providerStatus:"sent",delivery_error:null}});
  assert.equal(publish(proof,late),false,"no prior delivery proof");
  assert.equal(publish(proof,delivered),false,"first confirmed delivery wakes");
  now=50;
  assert.equal(publish(proof,late),true,"persisted delivered state did not change");
  assert.equal(publish(proof,delivered),true,"late sent did not erase delivery proof");
  now=100;
  assert.equal(publish(proof,late),false,"late sent never renews proof");
  assert.equal(publish(proof,delivered),false,"expired proof is not relearned from sent");
  assert.equal(publish(proof,input({message:{...late.message,delivery_status:"sent"}})),false);
  assert.equal(publish(proof,delivered),false,"downgrade invalidates proof");
  assert.equal(publish(proof,input({message:{...late.message,receiptPricingBillable:true}})),false);
  assert.equal(publish(proof,delivered),false,"billing transition invalidates proof");
});
