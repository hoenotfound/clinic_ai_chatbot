"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const worker=require("../src/services/whatsappSecondaryAiMediaQueue");
const approved={
  WHATSAPP_PRIMARY_SENDER_KEY:"neutro",
  WHATSAPP_SECONDARY_SENDER_KEY:"ariel",
  WHATSAPP_PAID_SECONDARY_AUTOMATION_MODE_ENABLED:"true",
  WHATSAPP_SECONDARY_AUTOMATION_AUDIENCE:"ads_only",
  WHATSAPP_SECONDARY_ADS_ONLY_ACTIVATED_AT:"2026-10-30T03:00:00Z",
  WHATSAPP_SECONDARY_CLINIC_CONTENT_SOURCE:"primary",
  WHATSAPP_SECONDARY_SHARED_CLINIC_CONTENT_APPROVED:"true",
  WHATSAPP_SECONDARY_AI_SEND_ENABLED:"true",
  WHATSAPP_SECONDARY_AI_MEDIA_ENABLED:"true",
  WHATSAPP_SECONDARY_AUTO_RECONCILE_ENABLED:"true",
  WHATSAPP_SECONDARY_RECEIPT_INGRESS_ENABLED:"true",
  WHATSAPP_SECONDARY_BILLING_RESERVATIONS_ENABLED:"true",
  WHATSAPP_SECONDARY_OUTBOUND_TRANSPORT_ENABLED:"true",
  WHATSAPP_SECONDARY_SERVICE_CHARGES_ACKNOWLEDGED:"true",
  WHATSAPP_SECONDARY_PHONE_NUMBER_ID:"100000000000002",
  WHATSAPP_SECONDARY_WABA_ID:"200000000000002",
};
const job={id:2,sender_id:9,contact_id:21,whatsapp_number:"60125550000",
  inbound_message_id:41,sequence_no:0,caption:"Neutro approved promotion",
  media_kind:"promotion",image_url:"https://example.test/neutro-promo.jpg",
};
function mocks({result={success:true,wamid:"wamid.ariel-media"},ready=true,jobImageUrl=job.image_url,
  preexistingMessageId=null}={}){
  const calls=[];
  const database={query:async(sql,args)=>{
    calls.push({sql,args});
    if(sql===worker.READY_SQL)return{rows:[{...job,image_url:jobImageUrl,
      outbound_message_id:preexistingMessageId}]};
    if(sql===worker.STILL_VALID_SQL)return{rows:[{allowed:ready}]};
    if(sql.includes("state='claimed'")&&sql.includes("RETURNING id"))return{rowCount:1,rows:[{id:2}]};
    if(preexistingMessageId && sql.includes("state=$2") && sql.includes("RETURNING outbound_message_id"))
      return{rowCount:1,rows:[{outbound_message_id:preexistingMessageId}]};
    if(sql.includes("UPDATE messages AS m") && sql.includes("delivery_status='cancelled'"))
      return{rowCount:1,rows:[{id:preexistingMessageId,contact_id:21,
        delivery_status:"cancelled",delivery_error:"Image not sent"}]};
    return{rowCount:1,rows:[]};
  }};
  const contact={id:21,channel:"whatsapp",mode:"ai",needs_attention:false,
    whatsapp_sender_id:9,whatsapp_sender_key:"ariel",
    whatsapp_number:"60125550000"};
  const contacts={getContactById:async()=>contact,
    canSendAutomaticReviewMedia:async()=>true};
  const store={appendMessageForContact:async(...a)=>{
    calls.push({appended:a});return{id:89,contact_id:21};
  }};
  const messages={setWhatsappMessageId:async(...a)=>{
    calls.push({wamid:a});return{id:a[0]};
  }};
  const send=async(payload)=>{
    calls.push({send:payload});
    assert.equal(payload.origin,"ai_media");
    assert.equal(payload.contact.whatsapp_sender_key,"ariel");
    const provider=await payload.dispatchTransport({
      sendImageByUrl:async(url,caption)=>{
        assert.equal(url,jobImageUrl);assert.equal(caption,job.caption);
        return result;
      },
      uploadMedia:async(buffer,mimeType,filename)=>{
        calls.push({upload:{buffer,mimeType,filename}});
        return{success:true,mediaId:"77777"};
      },
      sendMediaById:async(type,id,options)=>{
        calls.push({sendMediaById:{type,id,options}});
        return result;
      },
    });
    return provider;
  };
  const policy={previewSecondaryFreeformPolicy:async()=>({policyAllowed:true})};
  return{database,contacts,store,messageRepo:messages,policy,send,calls,
    getConfig:()=>({promotions:[{imageUrl:jobImageUrl,validFrom:"2020-01-01",validUntil:"2099-12-31"}]}),
  };
}
test("Ariel graphics disabled by default and missing clinic/billing authorization",async()=>{
  assert.equal(worker.enabled({}),false);
  assert.equal(worker.enabled({...approved,WHATSAPP_SECONDARY_AI_MEDIA_ENABLED:"false"}),false);
  assert.equal(worker.enabled({...approved,WHATSAPP_SECONDARY_SERVICE_CHARGES_ACKNOWLEDGED:"false"}),false);
  assert.equal(worker.enabled({...approved,WHATSAPP_SECONDARY_SHARED_CLINIC_CONTENT_APPROVED:"false"}),false);
  assert.equal(worker.enabled(approved),true);
  assert.equal(worker.start({env:{},setIntervalFn:()=>{throw Error("unexpected")}}),false);
  assert.deepEqual(await worker.runOnce({env:{}}),{disabled:true,accepted:0,pending:0});
});
test("sender-owned queue rejects unsafe images and a missing primary authorization",async()=>{
  let queried=false;
  const database={connect:async()=>{queried=true;throw Error("unexpected")}};
  const input={contactId:21,inboundMessageId:41,items:[{imageUrl:"http://not-https/p.jpg",caption:"ok"}]};
  assert.equal(await worker.enqueue(input,{database,env:approved}),false);
  assert.equal(await worker.enqueue({...input,items:[{imageUrl:"https://u:p@provider.test/x",caption:"bad"}]},
    {database,env:approved}),false);
  assert.equal(await worker.enqueue({...input,items:[{imageUrl:"https://valid.test/x",caption:"valid"}]},
    {database,env:{}}),false);
  assert.equal(queried,false);
});
test("accepted Ariel graphics use own transport once and retain verified receipt evidence",async()=>{
  const args=mocks();
  const r=await worker.runOnce({...args,env:approved});
  assert.deepEqual(r,{disabled:false,accepted:1,pending:0});
  assert.equal(args.calls.filter(x=>x.appended).length,1);
  assert.equal(args.calls.filter(x=>x.send).length,1);
  assert.equal(args.calls.filter(x=>x.wamid).length,1);
  assert.ok(args.calls.some(x=>x.sql?.includes("state='accepted'")));
  assert.equal(args.calls.some(x=>x.sql?.includes("whatsapp_result_media_queue")),false);
});
test("131060-only pending informational review permits approved secondary media; clinical review still blocks",async()=>{
  const allowed=mocks();
  const originalGet=allowed.contacts.getContactById;
  allowed.contacts.getContactById=async()=>({
    ...await originalGet(),needs_attention:true,
    attention_reason:"AI review requested: WhatsApp message unavailable (Meta 131060)",
  });
  const sent=await worker.runOnce({...allowed,env:approved});
  assert.equal(sent.accepted,1,
    "the earlier informational flag is not a reason to suppress an independently eligible image");
  assert.equal(allowed.calls.filter(x=>x.send).length,1);

  const blocked=mocks();
  const originalBlockedGet=blocked.contacts.getContactById;
  blocked.contacts.getContactById=async()=>({
    ...await originalBlockedGet(),needs_attention:true,
    attention_reason:"AI review requested: clinical question",
  });
  blocked.contacts.canSendAutomaticReviewMedia=async()=>false;
  const skipped=await worker.runOnce({...blocked,env:approved});
  assert.equal(skipped.accepted,0);
  assert.equal(blocked.calls.filter(x=>x.send).length,0);
  assert.equal(blocked.calls.filter(x=>x.appended).length,0,
    "a clinical safety review cannot create an outbound row");
});

test("private before/after image loads trusted DB bytes and uploads through secondary transport",async()=>{
 const url="/api/config/result-media/image/78";
 const args=mocks({jobImageUrl:url});
 args.loadClinicImage=async x=>{
  assert.equal(x,url);
  return{buffer:Buffer.from("image-bytes"),mimeType:"image/png",filename:"clinic-result.png"};
 };
 const result=await worker.runOnce({...args,env:approved});
 assert.equal(result.accepted,1);
 assert.equal(args.calls.filter(c=>c.upload).length,1);
 const request=args.calls.find(c=>c.sendMediaById).sendMediaById;
 assert.deepEqual(request,{type:"image",id:"77777",options:{caption:job.caption}});
 assert.equal(args.calls.filter(c=>c.wamid).length,1);
});
test("late English request swaps queued result to approved English artwork and caption",async()=>{
 const chinese="https://clinic.example/result-zh.jpg";
 const english="https://clinic.example/result-en.jpg";
 const args=mocks({jobImageUrl:chinese});
 const originalQuery=args.database.query;
 args.database.query=async(sql,params)=>sql===worker.READY_SQL
   ? {...await originalQuery(sql,params),rows:[{...job,image_url:chinese,media_kind:"result"}]}
   : sql.includes("SELECT newer.content")
     ? {rows:[{content:"In English please"}]}
     : originalQuery(sql,params);
 args.getConfig=()=>({resultMedia:[{enabled:true,triggerMode:"service_enquiry",
   items:[{imageUrl:chinese,caption:"中文案例",
     mediaTranslations:{en:{imageUrl:english,caption:"English result example"}}}]}]});
 args.send=async payload=>{
   assert.equal(payload.text,"English result example");
   return payload.dispatchTransport({sendImageByUrl:async(url,caption)=>{
     assert.equal(url,english);
     assert.equal(caption,"English result example");
     return {success:true,wamid:"wamid.localized"};
   }});
 };
 const r=await worker.runOnce({...args,env:approved});
 assert.equal(r.accepted,1);
 const outbound=args.calls.find(entry=>entry.appended)?.appended;
 assert.equal(outbound?.[2],"English result example");
 assert.equal(outbound?.[5],english);
});

test("late English request with no approved localized artwork suppresses optional media",async()=>{
 const chinese="https://clinic.example/result-zh.jpg";
 const args=mocks({jobImageUrl:chinese});
 const originalQuery=args.database.query;
 args.database.query=async(sql,params)=>sql===worker.READY_SQL
   ? {...await originalQuery(sql,params),rows:[{...job,image_url:chinese,media_kind:"result"}]}
   : sql.includes("SELECT newer.content")
     ? {rows:[{content:"In English please"}]}
     : originalQuery(sql,params);
 args.getConfig=()=>({resultMedia:[{enabled:true,triggerMode:"service_enquiry",
   items:[{imageUrl:chinese,caption:"中文案例"}]}]});
 const r=await worker.runOnce({...args,env:approved});
 assert.equal(r.accepted,0);
 assert.equal(args.calls.filter(entry=>entry.appended || entry.send).length,0);
 assert.ok(args.calls.some(entry=>entry.sql?.includes("state=$2")&&entry.args?.[1]==="expired"));
});

test("language switch after image upload cancels without sending the media message",async()=>{
 const base="/api/config/result-media/image/78";
 const args=mocks({jobImageUrl:base});
 let languageChecks=0,uploads=0,providerSends=0,cancellations=0;
 const originalQuery=args.database.query;
 args.database.query=async(sql,params)=>sql===worker.READY_SQL
   ? {...await originalQuery(sql,params),
      rows:[{...job,image_url:base,media_kind:"result"}]}
   : sql.includes("SELECT newer.content")
     ? {rows:[{content:++languageChecks<=2?"In English please":"Bahasa Melayu"}]}
     : originalQuery(sql,params);
 args.getConfig=()=>({resultMedia:[{enabled:true,triggerMode:"service_enquiry",
   items:[{imageUrl:base,caption:"中文案例",
     mediaTranslations:{en:{caption:"Customer result example"}}}]}]});
 args.loadClinicImage=async()=>({buffer:Buffer.from("example"),
   mimeType:"image/png",filename:"example.png"});
 args.send=async payload=>{
   const cancelled=await payload.dispatchTransport({
     uploadMedia:async()=>{uploads++;return{success:true,mediaId:"7788"}},
     sendMediaById:async()=>{providerSends++;return{success:true,wamid:"wamid.should-not-send"}},
   });
   if(cancelled.preProviderCancelled)cancellations++;
   return cancelled;
 };
 const r=await worker.runOnce({...args,env:approved});
 assert.equal(r.accepted,0);
 assert.equal(uploads,1);
 assert.equal(providerSends,0);
 assert.equal(cancellations,1);
 assert.equal(languageChecks,3);
 assert.ok(args.calls.some(e=>e.sql?.includes("state=$2")&&e.args?.[1]==="expired"));
});

test("missing private image never falls back to private HTTP URL or sends a Graph message",async()=>{
 const url="/api/config/result-media/image/78";
 const args=mocks({jobImageUrl:url});
 args.loadClinicImage=async()=>null;
 const result=await worker.runOnce({...args,env:approved});
 assert.equal(result.accepted,0);
 assert.equal(args.calls.filter(c=>c.upload || c.sendMediaById).length,0);
 assert.ok(args.calls.some(c=>c.sql?.includes("state=$2")&&c.args?.[1]==="expired"));
});
test("removed promotion is cancelled without reserving a billable message",async()=>{
  const args=mocks();
  args.getConfig=()=>({promotions:[]});
  const result=await worker.runOnce({...args,env:approved});
  assert.equal(result.accepted,0);
  assert.equal(args.calls.filter(x=>x.send).length,0);
  assert.equal(args.calls.filter(x=>x.appended).length,0);
  assert.ok(args.calls.some(x=>x.sql?.includes("state=$2")&&x.args?.[1]==="expired"));
});
test("revoked private result after upload is NOT sent to Meta",async()=>{
  const url="/api/config/result-media/image/78";
  const args=mocks({jobImageUrl:url});
  let allowed=true, providerSends=0, uploads=0;
  args.getConfig=()=>({resultMedia:[{enabled:true,triggerMode:"service_enquiry",items:[{imageUrl:url}]}]});
  args.isAuthorizedImage=()=>allowed;
  args.loadClinicImage=async()=>({buffer:Buffer.from("fake-image"),mimeType:"image/png",filename:"x.png"});
  args.send=async payload=>{
    const outcome=await payload.dispatchTransport({
      uploadMedia:async()=>{uploads++;allowed=false;return{success:true,mediaId:"1234"}},
      sendMediaById:async()=>{providerSends++;return{success:true,wamid:"wamid.should-not-send"}},
    });
    return outcome;
  };
  const result=await worker.runOnce({...args,env:approved});
  assert.equal(uploads,1);
  assert.equal(providerSends,0);
  assert.equal(result.accepted,0);
});
test("uncertain Ariel media never automatically resends",async()=>{
  const args=mocks({result:{success:false,unknown:true,code:"secondary_staff_unconfirmed"}});
  const r=await worker.runOnce({...args,env:approved});
  assert.equal(r.accepted,0);
  assert.ok(args.calls.some(x=>x.sql?.includes("state=$2")&&x.args?.[1]==="unknown"));
  assert.equal(args.calls.filter(x=>x.send).length,1);
});
test("unresolved prior billing defers safely without provider transmission",async()=>{
  const args=mocks();
  args.send=async()=>({success:false,unknown:false,policyBlocked:true,code:"secondary_billing_previous_send_unresolved"});
  const r=await worker.runOnce({...args,env:approved});
  assert.equal(r.pending,1);
  assert.ok(args.calls.some(x=>x.sql?.includes("state='pending'")));
});
test("worker rechecks that no newer inbound, staff takeover, opt-out or night-time send is allowed",()=>{
  assert.match(worker.READY_SQL,/newer\.contact_id=c\.id/);
  assert.match(worker.READY_SQL,/staff\.sent_by_username IS NOT NULL/);
  assert.match(worker.READY_SQL,/whatsapp_marketing_opt_out_at IS NULL/);
  assert.match(worker.STILL_VALID_SQL,/whatsapp_marketing_opt_out_at IS NULL/);
  assert.match(worker.STILL_VALID_SQL,/BETWEEN 7 AND 23/);
  assert.match(worker.STILL_VALID_SQL,/job\.state='claimed'/);
});

test("stale claimed secondary images are quarantined once, never automatically resent",async()=>{
  const calls=[];
  const database={query:async(sql,args)=>{
    calls.push({sql,args});
    return{rows:[{id:13,outbound_message_id:89},
      {id:14,outbound_message_id:null}]};
  }};
  const messageRepo={markDeliveryUnknownIfUnconfirmed:async(id,reason)=>{
    calls.push({marked:id,reason});
  }};
  const report=await worker.quarantineStaleClaims({database,env:approved,messageRepo});
  assert.deepEqual(report,{disabled:false,quarantined:2});
  const query=calls[0];
  assert.match(query.sql,/job.state='claimed'/);
  assert.match(query.sql,/state='unknown'/);
  assert.match(query.sql,/30 minutes/);
  assert.match(query.sql,/sender.sender_key=\$1/);
  assert.match(query.sql,/sender.meta_phone_number_id=\$2/);
  assert.match(query.sql,/sender.meta_account_id=\$3/);
  assert.deepEqual(query.args,["ariel","100000000000002","200000000000002"]);
  assert.equal(calls.filter(c=>c.marked).length,1);
  assert.equal(calls.find(c=>c.marked)?.marked,89);
  assert.match(calls.find(c=>c.marked)?.reason,/Verify the actual WhatsApp delivery/);
  assert.ok(!calls.some(c=>c.send));
});
test("no sender authorization means stale images cannot be touched",async()=>{
  const database={query:async()=>assert.fail("disabled secondary worker queried the DB")};
  const result=await worker.quarantineStaleClaims({database,env:{}});
  assert.deepEqual(result,{disabled:true,quarantined:0});
});

test("nighttime image jobs survive quiet hours without exceeding the 23h service window",async()=>{
 const statements=[];
 const client={query:async(sql)=>{
  statements.push(sql);
  if(sql.includes("SELECT c.whatsapp_sender_id AS sender_id"))
    return{rows:[{sender_id:9,created_at:new Date("2026-11-02T00:30:00Z")}],rowCount:1};
  return{rows:[],rowCount:1};
 },release:()=>{}};
 const database={connect:async()=>client,
  query:async()=>({rows:[{eligible:true}],rowCount:1})};
 const ok=await worker.enqueue({contactId:21,inboundMessageId:41,
  items:[{imageUrl:"https://example.test/clinic.jpg",caption:"clinic approved"}]},
  {database,env:{...approved,WHATSAPP_SECONDARY_SENDER_KEY:"neutro_secondary"}});
 assert.equal(ok,true);
 const insert=statements.find(x=>x.includes("INSERT INTO whatsapp_sender_ai_media_jobs"));
 assert.ok(insert);
 assert.match(insert,/INTERVAL '1 day 9 hours'/);
 assert.match(insert,/INTERVAL '9 hours'/);
 assert.match(insert,/INTERVAL '23 hours'/);
 assert.match(worker.READY_SQL,/BETWEEN 7 AND 23/);
 assert.match(worker.STILL_VALID_SQL,/BETWEEN 7 AND 23/);
});


test("superseded pending images are retired by exact sender; confirmed or claimed sends stay untouched",async()=>{
  const calls=[];
  const database={query:async(sql,params)=>{
    calls.push({sql,params});
    return{rowCount:1,rows:[{retired:2,messages_cancelled:1}]};
  }};
  const result=await worker.cancelObsoletePending({database,env:approved});
  assert.deepEqual(result,{disabled:false,cancelled:2});
  assert.equal(calls.length,1);
  const {sql,params}=calls[0];
  assert.match(sql,/job.state='pending'/);
  assert.match(sql,/job.expires_at<=NOW\(\)/);
  assert.match(sql,/newer.role='user'/);
  assert.match(sql,/staff.sent_by_username IS NOT NULL/);
  assert.match(sql,/NOT \(.*\)/s);
  assert.match(sql,/sa.sender_key=\$1/);
  assert.match(sql,/sa.meta_phone_number_id=\$2/);
  assert.match(sql,/sa.meta_account_id=\$3/);
  assert.match(sql,/state='expired'/);
  assert.match(sql,/delivery_status='cancelled'/);
  assert.match(sql,/m.whatsapp_message_id IS NULL/);
  assert.match(sql,/m.whatsapp_accepted_at IS NULL/);
  assert.match(sql,/a.state<>'rejected'/);
  assert.match(sql,/e.accepted=TRUE/);
  assert.deepEqual(params.slice(0,3),["ariel","100000000000002","200000000000002"]);
  assert.match(params[4],/Image not sent/);
  assert.deepEqual(await worker.cancelObsoletePending({
    database:{query:async()=>assert.fail("disabled media cleanup queried Neon")},
    env:{}
  }),{disabled:true,cancelled:0});
});

test("only a verified sender billing reconciliation wakes the delayed media queue",async()=>{
  const calls=[];
  const database={query:async(sql,params)=>{
    calls.push({sql,params});return{rowCount:1,rows:[{id:7}]};
  }};
  assert.equal(await worker.wakeAfterVerifiedReconciliation({
    contactIds:[21,21],database,env:approved,
  }),true);
  assert.equal(calls.length,1);
  assert.match(calls[0].sql,/job.state='pending'/);
  assert.doesNotMatch(calls[0].sql,/gate.state='idle'/);
  assert.match(calls[0].sql,/gate.owner_contact_id=job.contact_id/);
  assert.match(calls[0].sql,/job.contact_id=ANY\(\$4::int\[\]\)/);
  assert.match(calls[0].sql,/next_attempt_at=NOW\(\)/);
  assert.match(calls[0].sql,/job\.preparation_retry_not_before IS NULL OR job\.preparation_retry_not_before<=NOW\(\)/);
  assert.match(worker.READY_SQL,/job\.preparation_retry_not_before IS NULL OR job\.preparation_retry_not_before<=NOW\(\)/);
  assert.match(calls[0].sql,/job.expires_at>NOW\(\)/);
  assert.deepEqual(calls[0].params,["ariel","100000000000002","200000000000002",[21]]);
  assert.equal(await worker.wakeAfterVerifiedReconciliation({
    contactIds:[21],database:{query:async()=>({rowCount:0,rows:[]})},env:approved
  }),false);
  assert.equal(await worker.wakeAfterVerifiedReconciliation({
    database:{query:async()=>assert.fail("disabled media wake queried Neon")},env:{}
  }),false);
  assert.equal(await worker.wakeAfterVerifiedReconciliation({
    database:{query:async()=>assert.fail("empty contact scope queried Neon")},env:approved,
  }),false);
});

test("media placeholder starts queued, becomes uncertain when claimed, then queues on known pre-send billing hold",async()=>{
  const args=mocks();
  args.send=async()=>({success:false,unknown:false,policyBlocked:true,code:"secondary_billing_previous_send_unresolved"});
  const result=await worker.runOnce({...args,env:approved});
  assert.equal(result.pending,1);
  const placeholder=args.calls.find(x=>x.appended).appended;
  assert.equal(placeholder.at(-1).initialDeliveryStatus,"queued");
  assert.ok(args.calls.some(x=>x.sql?.includes("delivery_status='unknown'")));
  const deferred=args.calls.find(x=>x.sql?.includes("WITH deferred AS"));
  assert.ok(deferred);
  assert.equal(deferred.args[0],2);
  assert.equal(deferred.args[1],90*1000);
  assert.ok(!args.calls.some(x=>x.wamid));
});

test("cancelled pending images notify only their verified sender and do not retry Meta",async()=>{
 const events=[];
 const realtime=require("../src/utils/realtimeEvents");
 const unsubscribe=realtime.subscribe("conversation_changed",e=>events.push(e));
 try{
   const database={query:async(sql)=>{
     assert.match(sql,/FROM cancelled_messages changed/);
     return{rows:[{retired:2,messages_cancelled:1,
       inbound_ids:[41],
       changed_messages:[{id:89,contact_id:21,delivery_status:"cancelled",
         delivery_error:"Image not sent"}]}],rowCount:1};
   }};
   assert.equal((await worker.cancelObsoletePending({database,env:approved})).cancelled,2);
   assert.deepEqual(events,[{
     channel:"whatsapp",businessPhoneNumberId:approved.WHATSAPP_SECONDARY_PHONE_NUMBER_ID,
     contactId:21,messageId:89,deliveryStatus:"cancelled",
     deliveryError:"Image not sent",reason:"delivery_status",
   }]);
 }finally{unsubscribe();}
});

test("revoked pre-send secondary image with an existing placeholder is cancelled without a Meta attempt",async()=>{
 const args=mocks({preexistingMessageId:89});
 args.getConfig=()=>({promotions:[]});
 const sent=[];
 const realtime=require("../src/utils/realtimeEvents");
 const unsubscribe=realtime.subscribe("conversation_changed",e=>sent.push(e));
 try{
   const r=await worker.runOnce({...args,env:approved});
   assert.equal(r.accepted,0);
   assert.ok(args.calls.some(c=>c.sql?.includes("UPDATE messages AS m") &&
     c.sql.includes("a.state<>'rejected'") &&
     c.sql.includes("e.accepted=TRUE")));
   assert.equal(args.calls.filter(c=>c.send).length,0);
   assert.deepEqual(sent.map(e=>e.deliveryStatus),["cancelled"]);
 }finally{unsubscribe();}
});

test("outdated queued Before & After images retire without calling Meta or re-sending",async()=>{
  const calls=[];
  const db={query:async (sql,params)=>{
    calls.push({sql,params});
    assert.match(sql,/job.state='pending'/);
    assert.match(sql,/job.expires_at<=NOW\(\)/);
    assert.match(sql,/newer\.role='user'/);
    assert.match(sql,/staff\.sent_by_username IS NOT NULL/);
    assert.match(sql,/whatsapp_opt_out_at IS NOT NULL/);
    assert.match(sql,/NOT EXISTS\(/);
    assert.match(sql,/outbound_message_evidence/);
    return{rows:[{retired:9,messages_cancelled:2,inbound_ids:[],changed_messages:[]}]};
  }};
  const result=await worker.cancelObsoletePending({database:db,env:approved});
  assert.deepEqual(result,{disabled:false,cancelled:9});
  assert.equal(calls.length,1);
  // A cancelled pending media job is not requeued or provider-dispatched.
  assert.doesNotMatch(calls[0].sql,/INSERT INTO whatsapp_sender_ai_media_jobs/);
});


test("location and treatment-method questions preserve media, while price and clinical concerns supersede it",async()=>{
  for(const text of [
    "Location", "location please", "Is it manual?", "Is it HIFU?",
    "请问是徒手吗", "是HIFu吗？",
  ]){
    assert.equal(worker.isHarmlessContinuationQuestion(text),true,text);
  }
  for(const text of ["四方脸","方脸","大小脸","下颌线","双下巴",
    "square face","jawline","muka petak"]){
    assert.equal(worker.isHarmlessContinuationQuestion(text,{
      mediaKind:"result",inboundText:"想了解 Neutro Sense TCM 3D 小颜术",
    }),true,text);
    assert.equal(worker.isHarmlessContinuationQuestion(text,{
      mediaKind:"result",inboundText:"我对骨盆调理有兴趣",
    }),false,"pelvic media must not survive face-shape switch");
    assert.equal(worker.isHarmlessContinuationQuestion(text),false,
      "facial reply cannot preserve arbitrary old media");
  }
  for(const text of [
    "How much", "how much for 1 session", "想要了解价钱", "按一次多少钱",
    "9D", "How much for 9D", "我是腹直肌分离", "体太不平衡",
    "Stop promotions", "不要一直发信息来", "Cancel appointment",
    "I'd like a different treatment", "Send the photo instead",
  ]){
    assert.equal(worker.isHarmlessContinuationQuestion(text),false,text);
  }
  for(const sql of [worker.READY_SQL,worker.STILL_VALID_SQL]){
    assert.match(sql,/job\.media_kind='promotion' AND/);
    assert.match(sql,/COALESCE\(newer\.content/);
    assert.match(sql,/newer\.role='user'/);
    assert.match(sql,/(staff|human)\.sent_by_username IS NOT NULL/);
    assert.match(sql,/successor\.sender_id=job\.sender_id/);
    assert.match(sql,/successor\.contact_id=job\.contact_id/);
  }
  assert.match(worker.HARMLESS_CONTINUATION_SQL,/newer\.media_url IS NULL/);
  assert.match(worker.HARMLESS_CONTINUATION_SQL,/job\.media_kind='result'/);
  assert.match(worker.HARMLESS_CONTINUATION_SQL,/inbound\.content ~\*/);
  assert.match(worker.HARMLESS_CONTINUATION_SQL,/四方脸/);
  assert.match(worker.HARMLESS_CONTINUATION_SQL,/newer\.media_mime_type IS NULL/);
  assert.match(worker.HARMLESS_CONTINUATION_SQL,/CHAR_LENGTH\(BTRIM/);
  const calls=[];
  const database={query:async(sql,args)=>{
    calls.push({sql,args});
    return {rows:[{retired:0,messages_cancelled:0,inbound_ids:[],changed_messages:[]}],rowCount:1};
  }};
  await worker.cancelObsoletePending({database,env:approved});
  assert.match(calls[0].sql,/job\.media_kind='promotion' AND/);
  assert.match(calls[0].sql,/COALESCE\(newer\.content/);
  assert.match(calls[0].sql,/job.state='pending'/);
  assert.match(calls[0].sql,/successor\.sender_id=job\.sender_id/);
  assert.match(calls[0].sql,/successor_inbound\.created_at/);
  assert.match(worker.HARMLESS_CONTINUATION_SQL,/BTRIM\(newer\.content\) ~\*/);
});

test("receipt wake includes already-due images but remains contact-bound and billing-gated",async()=>{
  const calls=[];
  const database={query:async(sql,args)=>{calls.push({sql,args});return{rowCount:1,rows:[{id:8}]}}};
  assert.equal(await worker.wakeAfterVerifiedReconciliation({
    contactIds:[42],database,env:approved,
  }),true);
  assert.equal(calls.length,1);
  assert.doesNotMatch(calls[0].sql,/job\.next_attempt_at>NOW\(\)/);
  assert.match(calls[0].sql,/job\.state='pending'/);
  assert.doesNotMatch(calls[0].sql,/gate\.state='idle'/);
  assert.match(calls[0].sql,/job\.contact_id=ANY\(\$4::int\[\]\)/);
  assert.match(calls[0].sql,/job\.expires_at>NOW\(\)/);
  assert.deepEqual(calls[0].args.slice(-1),[[42]]);
});

test("accepted image wakes after its state transition when the verified receipt arrived first",async()=>{
  const args=mocks();
  const r=await worker.runOnce({...args,env:approved});
  assert.equal(r.accepted,1);
  const accepted=args.calls.find(c=>c.sql?.includes("state='accepted'") &&
    c.sql.includes("accepted_wamid"));
  const wake=args.calls.find(c=>c.sql?.includes("UPDATE whatsapp_sender_ai_media_jobs AS job") &&
    c.sql.includes("gate.owner_contact_id=job.contact_id"));
  assert.ok(accepted);
  assert.ok(wake);
  assert.ok(args.calls.indexOf(wake)>args.calls.indexOf(accepted));
  assert.deepEqual(wake.args.slice(-1),[[job.contact_id]]);
  assert.equal(args.calls.filter(c=>c.send).length,1,"Meta is never retried");
});

test("Before & After results and price graphics survive ordinary customer questions",async()=>{
  // A same-treatment follow-up must not discard an approved promo during
  // quiet hours. New service, opt-out, clinical review and staff takeover do.
  for(const sql of [worker.READY_SQL,worker.STILL_VALID_SQL]){
    assert.match(sql,/job\.media_kind='result' AND/);
    assert.match(sql,/job\.media_kind='promotion' AND/);
    assert.match(sql,/COALESCE\(job\.caption/);
    assert.match(sql,/newer\.media_url IS NOT NULL/);
    assert.doesNotMatch(sql,/job\.media_kind<>'result' AND NOT/);
    assert.match(sql,/successor\.media_kind='result'/);
    assert.match(sql,/stop\|unsubscribe\|opt/);
    assert.match(sql,/c\.whatsapp_opt_out_at IS NULL/);
    assert.match(sql,/c\.whatsapp_marketing_opt_out_at IS NULL/);
    assert.match(sql,/sent_by_username IS NOT NULL/);
  }
  const statements=[];
  const db={query:async(sql)=>{
    statements.push(sql);
    return{rows:[{retired:0,messages_cancelled:0,inbound_ids:[],changed_messages:[]}]};
  }};
  await worker.cancelObsoletePending({database:db,env:approved});
  assert.equal(statements.length,1);
  assert.match(statements[0],/job\.media_kind='result' AND/);
  assert.match(statements[0],/job\.media_kind='promotion' AND/);
  assert.match(statements[0],/successor\.media_kind='result'/);
  assert.match(statements[0],/job\.expires_at<=NOW\(\)/);
});

test("promotion supersession distinguishes continued pelvis questions from real safety changes",()=>{
  // The customer's actual follow-up was "一次调理就够了还是更多".
  // It must not be treated as a cancellation of Package A and Package B.
  const promo=worker.PROMOTION_MEDIA_SUPERSESSION_SQL;
  assert.match(promo,/COALESCE\(job\.caption/);
  assert.match(promo,/COALESCE\(newer\.content/);
  assert.match(promo,/骨盆/);
  assert.match(promo,/3\[\[:space:\]\]\*d|小颜/);
  assert.match(promo,/出血|pregnant/);
  assert.match(promo,/stop\|unsubscribe\|opt/);
  assert.match(promo,/不用了|不需要了/);
  assert.match(promo,/其他疗程|another treatment/);
  const {COURTESY_CLOSING_PATTERN}=require("../src/utils/resultMediaSupersessionSql");
  assert.equal(promo.includes(COURTESY_CLOSING_PATTERN),false,
    "standalone thanks cannot cancel independently requested pricing graphics");
  assert.match(promo,/no thanks|no thank you/,
    "an actual decline still cancels unsent promotions");
  assert.match(promo,/newer\.media_url IS NOT NULL/);
  assert.match(promo,/newer\.media_mime_type IS NOT NULL/);
  // Keep the result and promotion predicates identical across all three
  // pre-send checks, so cleanup cannot discard what READY would send.
  for(const sql of [worker.READY_SQL,worker.STILL_VALID_SQL]){
    assert.ok(sql.includes(promo));
    assert.match(sql,/BETWEEN 7 AND 23/);
    assert.match(sql,/whatsapp_marketing_opt_out_at IS NULL/);
  }
  assert.match(worker.PROMOTION_MEDIA_SUPERSESSION_SQL,/job\.caption/);
});

test("fresh verified customer-triggered result images may send overnight, never stale or unverified ones",()=>{
  const gate=worker.RECENT_DIRECT_RESULT_SQL;
  assert.match(gate,/job\.media_kind='result'/);
  assert.match(gate,/inbound\.whatsapp_message_id IS NOT NULL/);
  assert.match(gate,/inbound\.created_at BETWEEN NOW\(\)-INTERVAL '2 hours' AND NOW\(\)/);
  assert.match(gate,/job\.created_at >= inbound\.created_at/);
  assert.match(gate,/job\.created_at <= inbound\.created_at\+INTERVAL '5 minutes'/);
  for(const query of [worker.READY_SQL,worker.STILL_VALID_SQL]){
    assert.ok(query.includes(gate), "the same exact gate applies to claim and final send check");
    assert.match(query,/job\.expires_at>NOW\(\)/);
    assert.match(query,/job\.state='pending'|job\.state='claimed'/);
    assert.match(query,/c\.whatsapp_opt_out_at IS NULL/);
    assert.match(query,/c\.whatsapp_marketing_opt_out_at IS NULL/);
    assert.match(query,/sent_by_username IS NOT NULL/);
    assert.match(query,/secondaryAutomationEligibleSql|sender_key=\$[12]/);
    assert.match(query,/NOT EXISTS\(/);
  }
  assert.doesNotMatch(gate,/job\.media_kind='promotion'/);
  assert.match(worker.RECOVERY_DEADLINE_SQL,/has_direct_result_pending/);
  assert.match(worker.RECOVERY_DEADLINE_SQL,/next_direct_result_at/);
});

test("solicited pricing is recorded durably, while normal promotions and results stay quiet",async()=>{
  const enqueueFor=async({solicitedPricing=false,kind="promotion"})=>{
    const calls=[];
    const client={query:async(sql,args)=>{
      calls.push({sql,args});
      if(sql.includes("SELECT c.whatsapp_sender_id AS sender_id"))
        return{rows:[{sender_id:9,created_at:new Date("2026-11-15T22:40:41Z")}],rowCount:1};
      return{rows:[],rowCount:1};
    },release:()=>{}};
    const database={connect:async()=>client,
      query:async()=>({rows:[{eligible:true}],rowCount:1})};
    const result=await worker.enqueue({
      contactId:21,inboundMessageId:41,kind,solicitedPricing,
      items:[{imageUrl:"https://example.test/clinic.jpg",caption:"approved"}],
    },{database,env:{...approved,WHATSAPP_SECONDARY_SENDER_KEY:"neutro_secondary"}});
    return{result,calls};
  };
  for(const input of [
    {kind:"promotion",solicitedPricing:true,expected:true},
    {kind:"promotion",solicitedPricing:false,expected:false},
    {kind:"result",solicitedPricing:false,expected:false},
  ]){
    const {result,calls}=await enqueueFor(input);
    assert.equal(result,true);
    const insert=calls.find(c=>c.sql.includes("INSERT INTO whatsapp_sender_ai_media_jobs"));
    assert.ok(insert);
    assert.match(insert.sql,/media_kind,solicited_pricing,image_url/);
    assert.equal(insert.args[5],input.expected);
    assert.equal(insert.args[6],"https://example.test/clinic.jpg");
  }
  const forbidden=await enqueueFor({kind:"result",solicitedPricing:true});
  assert.equal(forbidden.result,false);
  assert.equal(forbidden.calls.length,0);
  // The exception applies identically at the initial dequeue and again
  // immediately before each Meta provider attempt.
  for(const sql of [worker.READY_SQL,worker.STILL_VALID_SQL]){
    assert.match(sql,/BETWEEN 7 AND 23/);
    assert.match(sql,/job\.media_kind='promotion' AND job\.solicited_pricing=TRUE/);
    assert.match(sql,/whatsapp_marketing_opt_out_at IS NULL/);
    assert.match(sql,/staff\.sent_by_username IS NOT NULL|human\.sent_by_username IS NOT NULL/);
  }
});

test("server can mark a solicited image only from approved pricing authority",()=>{
  const fs=require("node:fs");
  const path=require("node:path");
  const s=fs.readFileSync(path.join(__dirname,"../src/server.js"),"utf8");
  // Exercise the actual server expression rather than pinning its former
  // price-only spelling. Only approved, nonempty price/package decisions
  // on the secondary sender qualify for the quiet-hours exemption.
  const match=s.match(/kind:"promotion",[\s\S]{0,370}solicitedPricing:(Boolean\([\s\S]*?\)),\s*sequenceOffset:0/);
  assert.ok(match,"Missing approved promotion queue eligibility expression");
  const vm=require("node:vm");
  const {finalizePricingMediaAuthority}=require("../src/utils/finalPricingMediaAuthority");
  const promotions=[{linkedService:"骨盆调理",name:"Pelvic",sendOnPriceQuery:true,packages:[
    {name:"Package B",caption:"Package B RM268",imageUrl:"https://example.test/b.jpg",pricing:{currency:"MYR",offer:268}}
  ]}];
  const qualifies=(secondaryAiConversation,approvedPricingDecision)=>{
    const finalPricingPlan=finalizePricingMediaAuthority({
      authorityRequired:true,approvedDecision:approvedPricingDecision?{treatment:"骨盆调理",...approvedPricingDecision}:null,
      promotions,reply:"Package B RM268"
    });
    return vm.runInNewContext(match[1],{secondaryAiConversation,finalPricingPlan});
  };
  const prices=[{name:"Package B",price:"RM268"}];
  for(const type of ["price","package_options"]){
    assert.equal(qualifies(true,{type,prices}),true,type);
    assert.equal(qualifies(false,{type,prices}),false,type);
    assert.equal(qualifies(true,{type,prices:[]}),false,type);
    assert.equal(qualifies(true,{type}),false,type);
  }
  for(const decision of [undefined,null,{type:"result",prices},{type:"service_query",prices}]){
    assert.equal(qualifies(true,decision),false);
  }
});

test("Neutro absolute promo image uses secondary Meta upload, not Render link fetch",async()=>{
 const url="https://da-chatbot-neutro-sense-tcm.onrender.com/promo-images/30";
 const args=mocks({jobImageUrl:url});
 args.loadClinicImage=async value=>{
  assert.equal(value,url);
  return{buffer:Buffer.from("approved-jpeg"),mimeType:"image/jpeg",filename:"clinic-promo.jpg"};
 };
 const result=await worker.runOnce({...args,env:approved});
 assert.equal(result.accepted,1);
 assert.equal(args.calls.filter(x=>x.upload).length,1);
 assert.equal(args.calls.filter(x=>x.sendMediaById).length,1);
 assert.equal(args.calls.find(x=>x.sendMediaById)?.sendMediaById.type,"image");
});

test("temporary private image preparation failure requeues only a proven rejected draft",async()=>{
 const args=mocks({jobImageUrl:"/api/config/result-media/image/78"});
 args.loadClinicImage=async()=>{throw Error("temporary DB failure")};
 const query=args.database.query;
 args.database.query=async(sql,params)=>{
   if(sql.includes("requeued AS") && sql.includes("whatsapp_sender_status_receipts")){
     assert.match(sql,/b.state='rejected'/);
     assert.match(sql,/outbound_message_id=NULL/);
     assert.match(sql,/preparation_retry_not_before=NOW\(\)/);
     assert.equal(params[2],600000);
     return{rows:[{id:89,contact_id:21,delivery_status:"cancelled"}]};
   }
   return query(sql,params);
 };
 const result=await worker.runOnce({...args,env:approved});
 assert.equal(result.pending,1);
 assert.equal(result.accepted,0);
 assert.equal(args.calls.filter(c=>c.upload||c.sendMediaById).length,0);
});

test("actual post-reply promotion boundary queues approved localized artwork through real secondary enqueue at midnight",async(t)=>{
 // Node 22 Date mock applies to imported pricing helpers and real enqueue;
 // VM fragments also receive this same clock explicitly.
 t.mock.timers.enable({apis:["Date"],now:new Date("2026-12-04T00:00:00+08:00")});
 const fs=require("node:fs"),vm=require("node:vm");
 const {resolveModelLedPricingDecision,hasCustomerRequestedPriceReply,resolveDeliveredResultPrice}=require("../src/utils/aiPricingIntentDecision");
 const {resolveApprovedPricingAssessment}=require("../src/utils/approvedPricingDecision");
 const {resolvePricePromotionForReply,selectPromoDuplicateCheck}=require("../src/utils/pricePromotionTrigger");
 const {containsApprovedPriceAmount,allowsApprovedPromotionWithoutTextQuote,ensureVerifiedPriceReply,preserveVerifiedModelQuote,revalidateEngagedPriceDecision}=require("../src/utils/verifiedPriceReply");
 const {resolveAiReplyAuthorityMode}=require("../src/utils/neutroAiReplyAuthority");
 const {planPromotionMediaPacing}=require("../src/utils/resultMediaPacing");
 const {resolveNeutroComboMediaPricingDecision}=require("../src/utils/neutroComboOfferReply");
 const {finalizePricingMediaAuthority,finalApprovedQuoteStatus}=require("../src/utils/finalPricingMediaAuthority");
 const source=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=source.indexOf("    // Honor the just-recorded marketing opt-out on this turn.");
 const end=source.indexOf("        for (const promoPackage of (queuedPromotions",start);
 assert.ok(start>0&&end>start);
 // Execute the production handler's entire post-reply decision and actual
 // queue call, stopping just before the direct-primary send loop. The
 // real secondary enqueue implementation runs against a database stub.
 const fragment=source.slice(start,end)+"\n} }\nreturn {automaticPromoMediaSent,queuedPromotionCount};";
 const finalPriceStart=source.indexOf("    // A verified isolated amount request must not be replaced");
 const finalPriceEnd=source.indexOf("    // Final append-only recovery",finalPriceStart);
 assert.ok(finalPriceStart>0&&finalPriceEnd>finalPriceStart);
 const finalPriceFragment=source.slice(finalPriceStart,finalPriceEnd);
 const services=[{name:"骨盆调理"}],serviceAliases=[{alias:"pelvic care",officialService:"骨盆调理"}];
 const packages=[{name:"Package A",imageUrl:"https://example.test/a.jpg",caption:"骨盆调理 Package A RM388",pricing:{offer:388,currency:"MYR"},
   mediaTranslations:{en:{caption:"Pelvic care Package A RM388",imageUrl:"https://example.test/a-en.jpg"},ms:{caption:"Penjagaan pelvis Package A RM388"}}},
  {name:"Package B",imageUrl:"https://example.test/b.jpg",caption:"骨盆调理 Package B RM268",pricing:{offer:268,currency:"MYR"},
   mediaTranslations:{en:{caption:"Pelvic care Package B RM268",imageUrl:"https://example.test/b-en.jpg"},ms:{caption:"Penjagaan pelvis Package B RM268"}}}];
 const promotions=[{name:"Pelvic Care",linkedService:"骨盆调理",sendOnPriceQuery:true,validFrom:"2000-01-01",validUntil:"2099-12-31",packages}];
 const now=Date.now(),text="骨盆调理多少钱？";
 const commercialHistory=[{role:"user",content:text,pricingCreatedAtMs:now}];
 const pricingInput={modelIntent:{structured:true,outcome:"normal",priceQuery:true,treatment:"骨盆调理",promotionOption:null},
  customerText:text,conversationHistory:commercialHistory,services,serviceAliases,promotions,now};
 const candidate=resolveModelLedPricingDecision(pricingInput);
 assert.ok(candidate);
 const approval=resolveApprovedPricingAssessment({...pricingInput,mode:"enabled",aiDecision:candidate});
 assert.equal(approval.reason,"approved");
 async function run({reply="目前有两个护理配套哦 😊",language="zh",mode="enabled",decision=approval.decision,
   accepted=true,attention=false,queueOwner=true,duplicate=false,unconfirmed=false,optOut=false,
   textOnly=false,expired=false,disabled=false,recovered=false,clinical=false,priceChanged=false,wrongAmount=false,changedBeforeText=false,resultCase=false,currentOfferCase=null}={}){
  if(recovered)decision={...decision,source:"customer_engaged_single_offer",clinicalHistory:clinical};
  const writes=[],audits=[],queueCalls=[];
  const client={query:async(sql,args)=>{
   if(sql.includes("SELECT c.whatsapp_sender_id AS sender_id"))
    return queueOwner?{rows:[{sender_id:9,created_at:new Date(now)}],rowCount:1}:{rows:[],rowCount:0};
   if(sql.includes("INSERT INTO whatsapp_sender_ai_media_jobs"))writes.push(args);
   return {rows:[],rowCount:1};
  },release(){}};
  const database={query:async()=>({rows:[{eligible:true}],rowCount:1}),connect:async()=>client};
  const env={...approved,WHATSAPP_SECONDARY_SENDER_KEY:"neutro_secondary",
   ...(disabled?{WHATSAPP_SECONDARY_AI_MEDIA_ENABLED:"false"}:{})};
  const clinicConfig={businessType:"tcm_clinic",businessName:"Neutro Sense TCM",aiPricingIntentMode:"enabled",aiReplyAuthorityMode:mode,
   services,serviceAliases,promotions:expired?promotions.map(p=>({...p,validUntil:"2000-01-02"})):promotions,resultMedia:[]};
  const messageRepo={wasMediaRecentlySent:async()=>duplicate,wasPromoRecentlySent:async()=>duplicate,
    hasUnconfirmedMediaDelivery:async()=>unconfirmed};
  const context={Date,reply,text,channel:"whatsapp",mediaLanguage:language,clinicConfig,commercialHistory,
   naturalReplyAuthority:true,
   contact:{id:21},savedInbound:{id:41},wasFirstMessage:false,keywordReason:null,marketingStopQuestion:optOut,
   fixedAdFirstReply:null,rm68CampaignContinuationTextOnly:false,rm68RecoveredOpening:null,urgentSafety:false,reviewContinuationTextOnly:textOnly,
   repeatVisitPriceReply:null,pelvicPackageComparison:null,twoTreatmentQuote:null,comboOfferDecision:null,
   approvedPricingDecision:decision,pricingAuthorityRequired:true,verifiedPriceService:decision?services[0]:null,
   priceQuery:true,packageQuery:false,metaAdContext:null,details:null,numberedPricingSelection:null,shadowPriceException:null,scopedPackagePrice:null,
   flagged:false,bookingReady:false,staleModelPricing:false,pricingDecision:decision,pricingApproval:approval,aiPricingMode:"enabled",
   sendOutcome:{sendResult:{success:accepted}},secondaryAiConversation:true,
   contactsRepo:{canSendAutomaticReviewMedia:async()=>!attention,setDeliveryAttention:async()=>{}},
   messagesRepo:messageRepo,resultMediaDecisionRepo:{recordDecision:async x=>audits.push(x)},
   pricingDecisionAuditRepo:{recordDecision:async x=>audits.push(x)},hasCustomerRequestedPriceReply,
   resolveNeutroComboMediaPricingDecision,containsApprovedPriceAmount,allowsApprovedPromotionWithoutTextQuote,
   finalizePricingMediaAuthority,finalApprovedQuoteStatus,
   resolveAiReplyAuthorityMode,resolvePricePromotionForReply,selectPromoDuplicateCheck,planPromotionMediaPacing,
   secondaryAiMediaQueue:{enqueue:async input=>{queueCalls.push(input);return worker.enqueue(input,{database,env});}},
   whatsappResultMediaQueue:{enqueue:async()=>assert.fail("primary queue must not receive secondary promotion")},
   whatsappZeroCostGuard:{enabled:()=>false},console:{info(){},warn(){},error(){}}
  };
  if(resultCase){
   // Replay the actual TT1331 pricing decision and the existing real secondary queue.
   const names=["3D 小颜术","9D 逆龄抗衰","3D + 9D 组合"];
   const facialServices=names.map(name=>({name,priceRange:"RM488"}));
   const aliases=[{alias:"3D",officialService:names[0]},{alias:"9D",officialService:names[1]}];
   const resultMedia=[{enabled:true,service:names[1],items:[{imageUrl:"/api/config/result-media/image/55"},{imageUrl:"/api/config/result-media/image/60"}]}];
   const facialPromos=names.map(name=>({name:"First Trial",linkedService:name,sendOnPriceQuery:true,validFrom:"2000-01-01",validUntil:"2099-12-31",sharedOfferKey:"facial",imageUrl:"https://example.test/facial",caption:"3D + 9D RM488",pricing:{currency:"MYR",offer:488}}));
   const history=[["user","Hi～想了解 Neutro Sense TCM 3D 小颜术，可以 WhatsApp 跟进我和发相关优惠～"],["user","Hi～想了解 Neutro Sense TCM 9D 护理，有后续配套和优惠可以 WhatsApp 发我 😊"],["assistant","3D 小颜术是徒手护理"],["assistant","3D 小颜术和 9D 逆龄抗衰，你想改善什么呢？"],["assistant","9D 逆龄抗衰 Before & After"],["assistant","9D 逆龄抗衰 Before & After"],["user","多少钱"]].map(([role,content],i)=>({role,content,pricingCreatedAtMs:now-(6-i)*1000,...(role==="assistant"?{pricingDeliveredBotMessage:true}:{}),...(i===4||i===5?{verifiedOutboundImageUrl:resultMedia[0].items[i-4].imageUrl}:{})}));
   Object.assign(clinicConfig,{services:facialServices,serviceAliases:aliases,promotions:facialPromos,resultMedia});
   Object.assign(context,{text:"多少钱",commercialHistory:history,aiPricingEnabled:true,currentPromotionEnquiry:false,flagged:true,reviewRequired:true,reviewType:"information",bookingReady:false,languageReviewRequired:false,clinicalAcknowledgement:null,verifiedFirstReadableAd:false,modelPricingStage:null,acceptedStaffOffer:null,serviceQuery:false,serviceQuerySource:null,priceQuery:false,packageQuery:true,details:{},isActiveSafetyConcern:()=>false,hasClinicalMediaRisk:()=>false,isExplicitStaffRequest:()=>false,resolveDeliveredResultPrice,resolveApprovedPricingAssessment,hasConflictingStaffPrice:()=>false,readRoutineReviewEvidence:async()=>({pendingClinicalReview:false}),replyOverrideAudit:{note(){},change(){}},staffPriceConflict:false,rejectedModelPricing:false,unresolvedAssessmentPrice:false,recoveryOther:false,approvedPackagePricesCurrent:require("../src/utils/finalPricingMediaAuthority").approvedPackagePricesCurrent,ensureVerifiedPriceReply,clearReplyLanguageMismatch:()=>false});
   const recoveryStart=source.indexOf("    const deliveredResultInformationReview =");
   const recoveryEnd=source.indexOf('    const pricingDecision = ["shadow", "enabled"]',recoveryStart);
   const recovered=await vm.runInNewContext("(async()=>{"+source.slice(recoveryStart,recoveryEnd)+"\nreturn deliveredResultPriceCandidate;})()",context);
   assert.equal(recovered?.treatment,names[1]);
   const checked=resolveApprovedPricingAssessment({mode:"enabled",aiDecision:recovered,customerText:context.text,conversationHistory:history,services:facialServices,serviceAliases:aliases,promotions:facialPromos,resultMedia});
   assert.equal(checked.reason,"approved");
   Object.assign(context,{pricingDecision:recovered,approvedPricingDecision:checked.decision,pricingApproval:checked,verifiedPriceService:facialServices[1],reply:"请问你想了解哪项疗程的价格呢？",reviewContinuationTextOnly:true});
   const resultStart=source.indexOf("    // Restore the verified result-image price if a later formatter replaced it.");
   assert.ok(resultStart>0);
   vm.runInNewContext(source.slice(resultStart,finalPriceEnd),context);
   assert.match(context.reply,/3D \+ 9D/);assert.match(context.reply,/RM488/);
   assert.equal(context.reviewContinuationTextOnly,false);
  }
  if(currentOfferCase){
   const {resolveReturningCurrentOfferDecision}=require("../src/utils/currentOfferEnquiry");
   const names=["3D 小颜术","9D 逆龄抗衰","3D + 9D 组合"];
   const facialServices=names.map(name=>({name,priceRange:"RM488"}));
   const aliases=[{alias:"3D",officialService:names[0]},{alias:"9D",officialService:names[1]}];
   const facialPromos=names.map(name=>({name:"First Trial",linkedService:name,sendOnPriceQuery:true,validFrom:"2000-01-01",validUntil:"2099-12-31",sharedOfferKey:"facial",imageUrl:"https://example.test/facial",caption:"3D + 9D RM488",pricing:{currency:"MYR",offer:488}}));
   const row=(role,content,age,extra={})=>({role,content,pricingCreatedAtMs:now-age,...extra});
   const q="这个月有什么优惠";
   const current=currentOfferCase==="returning"?q:"9D";
   const history=currentOfferCase==="returning"?[
    row("user","9D",17*86400000),row("assistant","9D 护理",17*86400000-1000,{pricingDeliveredBotMessage:true}),
    row("assistant","随时回复我们",11*86400000,{pricingDeliveredAssessmentFollowUp:true}),row("user",q,0)
   ]:[row("user",q,30000),row("assistant","你想了解哪项护理呢？",20000,{pricingDeliveredBotMessage:true}),row("user","9D",0)];
   const input={customerText:current,conversationHistory:history,services:facialServices,serviceAliases:aliases,promotions:facialPromos,allowOfferEnquiries:true,now};
   const candidate=resolveReturningCurrentOfferDecision(input);
   assert.equal(candidate?.source,currentOfferCase==="returning"?"customer_returning_current_offer":"customer_current_offer_clarification");
   const checked=resolveApprovedPricingAssessment({...input,mode:"enabled",aiDecision:candidate});
   assert.equal(checked.reason,"approved");
   Object.assign(clinicConfig,{services:facialServices,serviceAliases:aliases,promotions:expired?facialPromos.map(p=>({...p,validUntil:"2000-01-02"})):facialPromos,aiPricingOfferEnquiriesEnabled:true});
   Object.assign(context,{text:current,commercialHistory:currentOfferCase==="returning"?[history.at(-1)]:history,
    approvedPricingDecision:checked.decision,pricingDecision:candidate,pricingApproval:checked,verifiedPriceService:facialServices[1],
    reply:"你想周末过来吗？",reviewContinuationTextOnly:true,reviewRequired:false,serviceQuery:false,serviceQuerySource:null,
    isActiveSafetyConcern:()=>false,hasClinicalMediaRisk:()=>false,isExplicitStaffRequest:()=>false,
    staffPriceConflict:false,rejectedModelPricing:false,unresolvedAssessmentPrice:false,recoveryOther:false,
    approvedPackagePricesCurrent:require("../src/utils/finalPricingMediaAuthority").approvedPackagePricesCurrent,
    ensureVerifiedPriceReply,clearReplyLanguageMismatch:()=>false,replyOverrideAudit:{change(){}}});
   const resultStart=source.indexOf("    // Restore the verified result-image price if a later formatter replaced it.");
   vm.runInNewContext(source.slice(resultStart,finalPriceEnd),context);
  }
  if(recovered){
   Object.assign(context,{engagedPriceHistory:commercialHistory,staffPriceConflict:false,rejectedModelPricing:false,
    unresolvedAssessmentPrice:false,recoveryOther:false,serviceQuery:true,serviceQuerySource:"customer_message",
    isActiveSafetyConcern:()=>false,isExplicitStaffRequest:()=>false,hasClinicalMediaRisk:()=>false,
    clearReplyLanguageMismatch:()=>false,ensureVerifiedPriceReply,preserveVerifiedModelQuote,revalidateEngagedPriceDecision,verifiedEngagedPricingReply:null,
    replyOverrideAudit:{change(){}}});
   if(wrongAmount)context.reply="骨盆调理 Package A RM388, Package B RM268, RM999";
   const changePrice=()=>{clinicConfig.promotions=promotions.map(p=>({...p,packages:p.packages.map((v,i)=>
    i===0?{...v,pricing:{...v.pricing,offer:399},caption:v.caption.replace("388","399"),mediaTranslations:{}}:v)}));};
   if(changedBeforeText)changePrice();
   vm.runInNewContext(finalPriceFragment,context);
   if(priceChanged)context.changePriceAfterText=changePrice;
  }
  // Execute the actual pre-send plan code before the post-reply queue fragment.
  const planStart=source.indexOf("    // Freeze the same final text/media authority before submission.");
  const planEnd=source.indexOf("    responseAttempted = true;",planStart);
  assert.ok(planStart>0&&planEnd>planStart);
  context.verifiedUnquotedPricingReply=context.reply;
  context.validatedOrdinaryQuote=null;
  // These ordinary price/media replays do not contain special-offer business questions.
  context.specialBusinessReply=false;
  // The full handler selects this fact contract at the final wording boundary.
  // Reconstruct the same selected authority for this isolated media VM replay.
  context.reactivePricingAuthority=context.resolveAiReplyAuthorityMode(clinicConfig)!=="legacy"?
    require("../src/utils/reactivePricingAuthority").selectReactivePricingAuthority({
      approvedDecision:context.approvedPricingDecision,comboOfferDecision:context.comboOfferDecision,
      twoTreatmentQuote:context.twoTreatmentQuote,pelvicPackageComparison:context.pelvicPackageComparison,
      repeatVisitPriceReply:context.repeatVisitPriceReply}):null;
  context.finalPricingPlan=vm.runInNewContext("(()=>{\n"+source.slice(planStart,planEnd)+"\nreturn finalPricingPlan;\n})()",context);
  if(context.changePriceAfterText)context.changePriceAfterText();
  await vm.runInNewContext("(async()=>{\n"+fragment+"\n})()",context);
  return {writes,audits,queueCalls,reply:context.reply,textOnly:context.reviewContinuationTextOnly};
 }
 for(const [language,reply] of [["zh","目前有两个护理配套哦 😊"],["en","Of course, we have two care packages."],["ms","Boleh, kami ada dua pakej penjagaan."]]){
  const r=await run({language,reply});
  assert.equal(r.queueCalls.length,1);
  assert.equal(r.writes.length,2);
  for(let i=0;i<packages.length;i++){
   const expected=packages[i].mediaTranslations[language]||packages[i];
   assert.deepEqual(Array.from(r.writes[i].slice(0,6)),[9,21,41,i,"promotion",true]);
   assert.equal(r.writes[i][6],expected.imageUrl||packages[i].imageUrl);
   assert.equal(r.writes[i][7],expected.caption);
  }
 }
 for(const options of [{accepted:false},{attention:true},{duplicate:true},{unconfirmed:true},{optOut:true},
  {textOnly:true},{expired:true},{decision:null},{reply:"Package A RM999"},{reply:"不收费"},{mode:"legacy"}]){
  const r=await run(options);
  assert.equal(r.queueCalls.length,0,JSON.stringify(options));
  assert.equal(r.writes.length,0,JSON.stringify(options));
 }
 for(const options of [{queueOwner:false},{disabled:true}]){
  const r=await run(options);
  assert.equal(r.queueCalls.length,1);
  assert.equal(r.writes.length,0,JSON.stringify(options));
  assert.ok(r.audits.some(x=>x.reason==="secondary_media_not_enabled"));
 }
 // Exercise the actual final price recovery and actual queue boundary together.
 const recovered=await run({recovered:true,textOnly:true,reply:"周末什么时候方便？"});
 assert.match(recovered.reply,/RM388/);
 assert.match(recovered.reply,/RM268/);
 assert.equal(recovered.textOnly,false);
 assert.equal(recovered.writes.length,2);
 const corrected=await run({recovered:true,wrongAmount:true});
 assert.doesNotMatch(corrected.reply,/RM999/);
 assert.equal(corrected.writes.length,2);
 for(const options of [{clinical:true},{attention:true},{accepted:false},{duplicate:true},{unconfirmed:true},{optOut:true},{expired:true},{priceChanged:true},{queueOwner:false},{disabled:true}]){
  const blocked=await run({recovered:true,textOnly:true,...options});
  assert.equal(blocked.writes.length,0,JSON.stringify(options));
 }
 for(const options of [{expired:true},{changedBeforeText:true}]){
  const outdated=await run({recovered:true,reply:"骨盆调理 Package A RM388，Package B RM268",...options});
  assert.doesNotMatch(outdated.reply,/RM(?:388|268|399)/u);
  assert.match(outdated.reply,/重新确认/u);
  assert.equal(outdated.textOnly,true);
  assert.equal(outdated.writes.length,0);
 }
 const result=await run({resultCase:true});
 assert.equal(result.writes.length,1);
 assert.equal(result.writes[0][6],"https://example.test/facial");
 assert.equal(result.audits.filter(x=>x.mediaStatus).length,1);
 const blocked=await run({resultCase:true,attention:true});
 assert.equal(blocked.writes.length,0);
 assert.equal(blocked.audits.filter(x=>x.mediaStatus).length,1);
 for(const currentOfferCase of ["returning","clarified"]){
  const restored=await run({currentOfferCase});
  assert.match(restored.reply,/RM488/);assert.equal(restored.textOnly,false);
  assert.equal(restored.writes.length,1);assert.equal(restored.writes[0][6],"https://example.test/facial");
  for(const options of [{attention:true},{accepted:false},{duplicate:true},{unconfirmed:true},{optOut:true},{expired:true}]){
   const blocked=await run({currentOfferCase,...options});
   assert.equal(blocked.writes.length,0,JSON.stringify(options));
  }
 }
 const quoted=await run({mode:"legacy",reply:"骨盆调理 Package A RM388，Package B RM268"});
 assert.equal(quoted.writes.length,2);
});


test("RM68 enqueue deduplicates concurrent requests for the same sender/contact/artwork and reports skips",async()=>{
 const records=[],checks=[],locks=[];
 let tail=Promise.resolve();
 const database={
  query:async()=>({rows:[{eligible:true}],rowCount:1}),
  connect:async()=>{
   let unlock;
   return {query:async(sql,args)=>{
    if(sql.includes("SELECT c.whatsapp_sender_id AS sender_id"))return {rows:[{sender_id:9,created_at:new Date()}],rowCount:1};
    if(sql.includes("pg_advisory_xact_lock")){
     locks.push(args[0]); const prev=tail;tail=new Promise(resolve=>{unlock=resolve;});await prev;
     return {rows:[],rowCount:1};
    }
    if(sql.includes("SELECT 1 FROM whatsapp_sender_ai_media_jobs")){
     checks.push({sql,args});return {rows:records.filter(r=>r.sender===args[0]&&r.contact===args[1]&&r.image===args[2])};
    }
    if(sql.includes("INSERT INTO whatsapp_sender_ai_media_jobs")){
     records.push({sender:args[0],contact:args[1],image:args[6]});return {rowCount:1,rows:[]};
    }
    if(sql==="COMMIT"||sql==="ROLLBACK"){unlock?.();unlock=null;}
    return {rows:[],rowCount:1};
   },release(){unlock?.();}};
  },
 };
 const input={contactId:21,inboundMessageId:41,items:[{imageUrl:"/promo-images/45",caption:""}],kind:"promotion",campaignImageDedup:true};
 // The real automation eligibility gate permits only the Neutro secondary sender.
 const opts={database,env:{...approved,WHATSAPP_SECONDARY_SENDER_KEY:"neutro_secondary"}};
 assert.equal(await worker.enqueue(input,{database,env:approved}),false);
 const results=await Promise.all([worker.enqueue(input,opts),worker.enqueue({...input,inboundMessageId:42},opts)]);
 assert.deepEqual(results.sort((a,b)=>String(a).localeCompare(String(b))),["duplicate",true]);
 assert.equal(records.length,1);
 assert.equal(await worker.enqueue({...input,inboundMessageId:43},opts),"duplicate");
 assert.equal(locks[0],locks[1]);
 assert.ok(checks.every(x=>x.sql.includes("sender_id=$1")&&x.sql.includes("state='pending'")&&x.sql.includes("state='claimed'")&&x.sql.includes("state='accepted'")));
 assert.equal(await worker.enqueue({...input,contactId:22,inboundMessageId:44},opts),true);
 assert.equal(records.length,2);
});

test("midnight solicited pricing queue retains its real retry deadline and secondary transport",async(t)=>{
 t.mock.timers.enable({apis:["Date"],now:new Date("2026-12-04T02:00:00+08:00")});
 const now=Date.now();
 const args=mocks();
 const query=args.database.query;
 args.database.query=async(sql,params)=>{
  const result=await query(sql,params);
  if(sql===worker.READY_SQL)result.rows=result.rows.map(row=>({...row,solicited_pricing:true}));
  return result;
 };
 const state={has_claimed:false,has_pending:true,has_pending_jobs:true,
  has_solicited_pending:true,next_solicited_at:new Date(now).toISOString(),
  next_pending_at:new Date(now).toISOString(),has_direct_result_pending:false};
 assert.equal(worker.nextMediaRecoveryDelay(state,now,approved),60000);
 const sent=await worker.runOnce({...args,env:approved,recoveryState:state});
 assert.equal(sent.accepted,1);
 assert.equal(args.calls.filter(x=>x.send).length,1);
 assert.equal(args.calls.find(x=>x.send).send.contact.whatsapp_sender_key,"ariel");
});

test('combined media safety read is refreshed at send boundaries and blocks a newly raised review',async()=>{
 const h=mocks();let checks=0;
 const original=h.contacts.getContactById;
 h.contacts.getContactForAutomaticMedia=async()=>({...await original(),automatic_media_review_allowed:++checks===1});
 h.contacts.canSendAutomaticReviewMedia=async()=>assert.fail('no duplicate safety query');
 const result=await worker.runOnce({...h,env:approved});
 assert.equal(result.accepted,0);
 assert.ok(checks>=2,'fresh safety check after preparing the outbound message');
});

test("media uses one fresh job/contact/review read at each send boundary",async()=>{
 const h=mocks();const legacy=h.database.query;
 let snapshots=0,initialReads=0,policyReads=0;
 const contact=await h.contacts.getContactById();
 h.contacts.automaticMediaReviewAllowedSql=require('../src/db/contactsRepo').automaticMediaReviewAllowedSql;
 h.contacts.getContactById=async()=>{initialReads++;return contact;};
 h.contacts.getContactForAutomaticMedia=async()=>assert.fail('snapshot already contains the fresh contact');
 h.contacts.canSendAutomaticReviewMedia=async()=>assert.fail('snapshot already checks review state');
 h.database.query=async(sql,args)=>{
  if(sql.includes('SELECT TRUE AS allowed, c.*')){
   snapshots++;
   assert.match(sql,/r.status = 'pending'/);
   assert.match(sql,/sa.sender_key=\$2/);
   assert.match(sql,/job.state='claimed'/);
   return{rows:[{...contact,allowed:true,automatic_media_review_allowed:true}]};
  }
  return legacy(sql,args);
 };
 h.policy.previewSecondaryFreeformPolicy=async()=>{policyReads++;return{policyAllowed:true};};
 const result=await worker.runOnce({...h,env:approved});
 assert.equal(result.accepted,1);
 assert.equal(initialReads,1,'only the initial routing read remains separate');
 assert.ok(snapshots>=3,'all original pre-send boundaries retain a fresh read');
 assert.equal(policyReads,snapshots,'policy is never cached across boundaries');
});

test("combined media snapshot blocks takeover or clinical review raised during upload",async()=>{
 for(const changed of [{mode:'human'},{automatic_media_review_allowed:false},null]){
  const h=mocks({jobImageUrl:'/api/config/result-media/image/78'});
  const contact=await h.contacts.getContactById(),legacy=h.database.query;
  let uploaded=false,sends=0;
  h.contacts.automaticMediaReviewAllowedSql=require('../src/db/contactsRepo').automaticMediaReviewAllowedSql;
  h.database.query=async(sql,args)=>sql.includes('SELECT TRUE AS allowed, c.*')?{
   rows:uploaded&&changed===null?[]:[{...contact,allowed:true,
    automatic_media_review_allowed:true,...(uploaded?changed:{})}],
  }:legacy(sql,args);
  h.loadClinicImage=async()=>({buffer:Buffer.from('image'),mimeType:'image/png',filename:'image.png'});
  h.send=async payload=>payload.dispatchTransport({
   uploadMedia:async()=>{uploaded=true;return{success:true,mediaId:'1234'};},
   sendMediaById:async()=>{sends++;return{success:true,wamid:'wamid.invalid'};},
  });
  const result=await worker.runOnce({...h,env:approved});
  assert.equal(uploaded,true);
  assert.equal(sends,0);
  assert.equal(result.accepted,0);
 }
});

// Exercise the real policy evaluator, rather than an always-allowed policy mock.
function combinedPolicyMediaHarness(){
 const h=mocks({jobImageUrl:'/api/config/result-media/image/78'});
 const env={...approved,WHATSAPP_MULTI_NUMBER_READ_ENABLED:'true',
  WHATSAPP_SENDER_SCOPED_INGRESS_ENABLED:'true',WHATSAPP_SECONDARY_INBOX_ONLY_ENABLED:'true',
  WHATSAPP_SECONDARY_POLICY_EVALUATION_ENABLED:'true',WHATSAPP_PHONE_NUMBER_ID:'100000000000001',
  WHATSAPP_WABA_ID:'200000000000001'};
 const policy=require('../src/services/whatsappSecondaryPolicyService');
 h.policy={...policy,previewSecondaryFreeformPolicy:async()=>assert.fail('no separate policy read')};
 h.contacts.automaticMediaReviewAllowedSql=require('../src/db/contactsRepo').automaticMediaReviewAllowedSql;
 h.loadClinicImage=async()=>({buffer:Buffer.from('image'),mimeType:'image/png',filename:'image.png'});
 return {h,env};
}
test('combined media policy uses one read per guard and rechecks after upload',async()=>{
 const {h,env}=combinedPolicyMediaHarness(),legacy=h.database.query;
 const contact=await h.contacts.getContactById();let guards=0,uploaded=false,afterUpload=0;
 h.database.query=async(sql,args)=>{
  if(!sql.includes('SELECT TRUE AS allowed, c.*'))return legacy(sql,args);
  guards++;if(uploaded)afterUpload++;
  assert.match(sql,/row_to_json\(policy_snapshot\)/);
  assert.match(sql,/mc.conversation_id=sc.id/);
  assert.match(sql,/whatsapp_sender_coexistence_history_messages/);
  return {rows:[{...contact,allowed:true,automatic_media_review_allowed:true,secondary_policy_snapshot:{
   ...contact,sender_key:'ariel',sender_state:'active',binding_state:'bound',
   customer_wa_id:contact.whatsapp_number,meta_phone_number_id:env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID,
   meta_account_id:env.WHATSAPP_SECONDARY_WABA_ID,latest_inbound_at:new Date().toISOString(),
  }}]};
 };
 h.send=async payload=>payload.dispatchTransport({
  uploadMedia:async()=>{uploaded=true;return{success:true,mediaId:'1234'};},
  sendMediaById:async()=>({success:true,wamid:'wamid.fresh'}),
 });
 assert.equal((await worker.runOnce({...h,env})).accepted,1);
 assert.equal(guards,3,'initial, before upload, and after upload each read fresh state');
 assert.equal(afterUpload,1);
});
test('combined media policy fails closed on changed or missing sender policy after upload',async()=>{
 for(const change of [null,{sender_state:'disabled'},{binding_state:'pending'},
   {meta_phone_number_id:'999'},{latest_inbound_at:'2000-01-01T00:00:00Z'},
   {whatsapp_opt_out_at:new Date(Date.now()+60000).toISOString()}]){
  const {h,env}=combinedPolicyMediaHarness(),legacy=h.database.query;
  const contact=await h.contacts.getContactById();let uploaded=false,sends=0;
  h.database.query=async(sql,args)=>{
   if(!sql.includes('SELECT TRUE AS allowed, c.*'))return legacy(sql,args);
   const snapshot={...contact,sender_key:'ariel',sender_state:'active',binding_state:'bound',
    customer_wa_id:contact.whatsapp_number,meta_phone_number_id:env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID,
    meta_account_id:env.WHATSAPP_SECONDARY_WABA_ID,latest_inbound_at:new Date().toISOString(),
    ...(uploaded?change:{})};
   return {rows:[{...contact,allowed:true,automatic_media_review_allowed:true,
    secondary_policy_snapshot:uploaded&&change===null?null:snapshot}]};
  };
  h.send=async payload=>payload.dispatchTransport({
   uploadMedia:async()=>{uploaded=true;return{success:true,mediaId:'1234'};},
   sendMediaById:async()=>{sends++;return{success:true,wamid:'wamid.invalid'};},
  });
  assert.equal((await worker.runOnce({...h,env})).accepted,0,JSON.stringify(change));
  assert.equal(uploaded,true);
  assert.equal(sends,0);
 }
});
