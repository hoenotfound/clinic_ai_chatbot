"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const feature=require("../src/services/standalonePricingReminderService");
const repo=require("../src/db/standalonePricingReminderRepo");
const config=require("../src/config/clinicConfig");
const contacts=require("../src/db/contactsRepo");
const messages=require("../src/db/messagesRepo");
const primary=require("../src/services/channelMessagingService");
const secondary=require("../src/services/whatsappSecondaryStaffDispatch");
const images=require("../src/services/whatsappSecondaryClinicImage");
const realtime=require("../src/utils/realtimeEvents");

test("standalone morning collision and post-scan timing deferrals reach the correct sender boundary",async t=>{
  const now=new Date("2026-12-10T23:05:12Z");
  // Fixed wall clock for the actual service, including its final preflight.
  const RealDate=Date;
  let clock=now.getTime();
  global.Date=class extends RealDate{
    constructor(...args){super(...(args.length?args:[clock]));}
    static now(){return clock;}
  };
  t.after(()=>{global.Date=RealDate;});
  const flags={
    NEUTRO_STANDALONE_PRICING_REMINDER_ENABLED:"true",
    NEUTRO_STANDALONE_PRICING_REMINDER_ACTIVATED_AT:"2026-11-12T12:00:00Z",
    NEUTRO_STANDALONE_PRICING_PRIMARY_ENABLED:"true",
    NEUTRO_STANDALONE_PRICING_SECONDARY_ENABLED:"true",
    CLINIC_TIMEZONE:"Asia/Kuala_Lumpur"
  };
  for(const [key,value] of Object.entries(flags)){
    const old=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  const fixture={
    businessName:"Neutro Sense TCM Centre",
    automatedFollowUp:{enabled:true,quietHours:{enabled:true,start:"00:00",end:"07:00"}},
    services:[{name:"骨盆调理"}],serviceAliases:[],
    promotions:[{name:"Pelvis",linkedService:"骨盆调理",packages:[
      {name:"Package A",imageUrl:"/promo-images/40",caption:"RM388"}
    ]}]
  };
  for(const [key,value] of Object.entries(fixture)){
    const old=config[key];config[key]=value;t.after(()=>{config[key]=old;});
  }
  let candidate,latest,queued=false,accepted=false,claimed=false,deferral=null,decisions=[],sends=[];
  const liveCheck=repo.stillEligible;
  t.mock.method(repo,"listUnresolvedSecondaryBillingHolds",async()=>[]);
  t.mock.method(repo,"cancelExpiredTiming",async()=>[]);
  t.mock.method(repo,"listCandidateTimingHints",async()=>accepted?[]:[{
    contact_id:candidate.contact_id,inbound_id:candidate.inbound_id,source_at:candidate.source_at,
    last_automation_at:candidate.last_automation_at??null,
    last_automation_slot_hours:candidate.last_automation_slot_hours??null,
    next_preflight_retry_at:candidate.next_preflight_retry_at??null,
  }]);
  t.mock.method(repo,"listCandidates",async({contactIds})=>{
    assert.deepEqual(contactIds,[42],"only the due sender's contact is hydrated");
    return accepted?[]:[candidate];
  });
  t.mock.method(repo,"listRecentStaffImages",async()=>[]);
  t.mock.method(repo,"recordDecision",async(_c,reason)=>{decisions.push(reason);return true;});
  t.mock.method(repo,"stillEligible",async(c,id,opts,offer)=>liveCheck(c,id,opts,offer,{
    query:async()=>({rows:[{allowed:true,source_at:c.source_at,
      last_automation_at:latest,last_automation_slot_hours:"20",checked_at:new Date()}]})
  }));
  const row={id:70,contact_id:42,delivery_status:"unknown",content:"RM388"};
  t.mock.method(repo,"resumeDeferred",async()=>{
    if(!queued || clock<Date.parse(deferral.nextAt))return null;
    queued=false;return row;
  });
  t.mock.method(repo,"claim",async()=>{if(claimed)return null;claimed=true;return row;});
  t.mock.method(repo,"claimAdditional",async()=>null);
  t.mock.method(repo,"deferUnsent",async(_c,_row,code,_db,timing)=>{
    assert.equal(code,"pricing_timing_wait");
    deferral=timing;queued=true;
    return {row:{...row,delivery_status:"queued"},retry:{attempts:0,retry_after:timing.nextAt}};
  });
  t.mock.method(contacts,"getContactById",async()=>({
    channel:"whatsapp",mode:"ai",whatsapp_sender_id:candidate.whatsapp_sender_id,
    whatsapp_sender_key:candidate.whatsapp_sender_key,whatsapp_number:candidate.whatsapp_number
  }));
  t.mock.method(contacts,"canSendAutomaticReviewMedia",async()=>true);
  t.mock.method(contacts,"setDeliveryAttention",async()=>{throw Error("Unexpected staff review");});
  t.mock.method(messages,"setWhatsappMessageId",async(_id,wamid)=>{
    accepted=true;return {...row,whatsapp_message_id:wamid,delivery_status:"sent"};
  });
  t.mock.method(realtime,"publish",()=>{});
  t.mock.method(images,"storedClinicImageRef",()=>true);
  t.mock.method(images,"loadOwnedClinicImage",async()=>({buffer:Buffer.from("test"),mimeType:"image/jpeg",filename:"test.jpg"}));
  const outcome=sender=>{sends.push(sender);return {success:true,wamid:"wamid.test."+sender};};
  t.mock.method(primary,"sendImageByUrl",async(_contact,_url,_caption,opts)=>{
    if(!await opts.preSendCheck())return {success:false,cancelled:true};
    return outcome("neutro");
  });
  t.mock.method(secondary,"sendSecondaryStaffText",async(opts)=>{
    assert.equal(opts.standalonePricingReminder,true);
    if(!await opts.preSendCheck())return {success:false,cancelled:true};
    return opts.dispatchTransport({
      uploadMedia:async()=>({success:true,mediaId:"12345"}),
      sendMediaById:async()=>outcome("neutro_secondary")
    });
  });
  for(const [sender,source] of [["neutro","2026-12-09T23:50:21Z"],
    ["neutro_secondary","2026-12-10T00:13:52Z"]]){
    for(const late of [false,true]){
      clock=now.getTime();queued=false;accepted=false;claimed=false;deferral=null;decisions=[];sends=[];
      candidate={contact_id:42,inbound_id:3,inbound_at:source,source_at:source,channel:"whatsapp",
        whatsapp_sender_id:sender==="neutro"?1:2,whatsapp_sender_key:sender,whatsapp_number:"60123456789",
        treatment_interest:"骨盆调理",recent_customer_messages:["骨盆调理"],sent_media:[],
        last_automation_at:"2026-12-10T23:00:08Z",last_automation_slot_hours:"20"};
      latest=late?"2026-12-10T23:04:08Z":candidate.last_automation_at;
      assert.equal(feature.select(candidate,feature.settings()).offers.length,1);
      const pricingPriorityContacts=new Set();
      const next=await feature.runOnce(new Date(),{contactIds:[42],pricingPriorityContacts});
      assert.equal(pricingPriorityContacts.has(42),true);
      if(late){
        assert.deepEqual(sends,[]);
        assert.equal(next,"2026-12-10T23:09:08.000Z");
        assert.equal(queued,true);
        assert.ok(decisions.includes("timing_deferred:Package A"));
        candidate.last_automation_at=latest;
        candidate.next_preflight_retry_at=next;
        clock=Date.parse(next);
        await feature.runOnce(new Date(),{contactIds:[42]});
      }
      assert.deepEqual(sends,[sender],sender+" should send exactly once");
      assert.equal(accepted,true);
      assert.ok(decisions.includes("provider_accepted:Package A"));
      assert.equal(decisions.some(x=>x.startsWith("staff_review:")),false);
    }
  }
});
