"use strict";

// A bounded, process-local proof of a previously published signed delivery.
// This never skips receipt persistence, media audit or Inbox updates. A miss,
// restart or expired entry simply retains the existing scheduler wake.
function createSecondaryReceiptWakeProof({now=Date.now,ttlMs=6*60*60*1000,maxEntries=2048}={}){
  const delivered=new Map();
  function keyFor({message,scope,env}){
    if(scope?.channel!=="whatsapp" || !env?.WHATSAPP_SECONDARY_PHONE_NUMBER_ID ||
       !env?.WHATSAPP_SECONDARY_WABA_ID ||
       scope.businessPhoneNumberId!==env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID ||
       !Number.isSafeInteger(Number(message?.id)) || Number(message.id)<=0 ||
       !Number.isSafeInteger(Number(message?.contact_id)) || Number(message.contact_id)<=0 ||
       typeof message?.whatsapp_message_id!=="string" || !message.whatsapp_message_id)return null;
    return JSON.stringify([env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID,
      env.WHATSAPP_SECONDARY_WABA_ID,message.contact_id,message.id,message.whatsapp_message_id]);
  }
  function eligible(input, { allowLateSent=false }={}){
    const {message,env,direct}=input;
    // Billing-enabled flows always retain their existing wake rules. The
    // delivery-only parser explicitly records null pricing and cannot open
    // a new priced session on a later delivered/read tick.
    return env?.NEUTRO_IDLE_MAINTENANCE_ALIGN_ENABLED==="true" && direct===true &&
      message?.role==="assistant" &&
      (["delivered","read"].includes(message.providerStatus) ||
        (allowLateSent && message.providerStatus==="sent" && message.delivery_error===null)) &&
      ["delivered","read"].includes(message.delivery_status) &&
      message.receiptPricingType===null && message.receiptPricingBillable===null &&
      message.receiptPricingCategory===null;
  }
  return {
    clear(){delivered.clear();},
    publish(input,notify){
      const key=keyFor(input),time=now();
      const prior=key===null?undefined:delivered.get(key);
      const priorFresh=prior!==undefined && time>=prior && time-prior<ttlMs;
      // A late sent tick cannot downgrade a persisted delivered/read row.
      // Only an already published, unexpired delivery proof may suppress it;
      // sent alone must never establish proof or extend its lifetime.
      const valid=key!==null && eligible(input,{allowLateSent:priorFresh});
      const unchanged=valid && priorFresh;
      if(key!==null)delivered.delete(key);
      // Learn only after the first delivery event was published. Exceptions
      // discard proof so a later callback retries the ordinary wake.
      const decision=unchanged ? (input.message.providerStatus==="sent" ? "late_sent" : "repeated_delivery")
        : valid ? "first_or_expired_delivery" : "unproven_or_adverse";
      notify(unchanged,decision);
      if(valid){
        // Do not extend the lifetime on repeated reads.
        delivered.set(key,unchanged?prior:time);
        while(delivered.size>maxEntries)delivered.delete(delivered.keys().next().value);
      }
      return unchanged;
    },
  };
}
module.exports={createSecondaryReceiptWakeProof};
