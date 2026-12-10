"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const path=require("node:path");
const {is131060Message}=require("../src/services/whatsapp131060Recovery");
const {silentNeutro131060,unreadableOriginSql,attentionAdEvidenceSql}=require("../src/utils/neutroAttentionPolicy");
const {manualOnlySecondaryAttention}=require("../src/utils/manualOnlySecondaryAttention");
const server=fs.readFileSync(path.join(__dirname,"../src/server.js"),"utf8");
const repo=fs.readFileSync(path.join(__dirname,"../src/db/contactsRepo.js"),"utf8");

test("Neutro 131060 is Inbox-visible without creating an AI review or Telegram alert",async()=>{
  const start=server.indexOf("    if (unsupportedType) {");
  const end=server.indexOf('    let text = incoming.text || "";',start);
  assert.ok(start>=0&&end>start);
  const block=server.slice(start,end);
  async function run(code,sender="neutro_secondary",recovery=false){
    const calls=[];
    const result=await vm.runInNewContext("(async()=>{"+block+"})()",{
      incoming:{channel:"whatsapp",unsupportedType:"unsupported",unsupportedErrors:[{code}]},
      contact:{id:1,whatsapp_sender_key:sender},
      clinicConfig:{},is131060Message,silentNeutro131060,unsupportedType:"unsupported",channel:"whatsapp",
      secondaryInboxOnly:false,secondaryAiConversation:recovery,
      recoveryActivation:()=>recovery,process:{env:{}},RECOVERY_DELAY_MS:0,
      setTimeout:fn=>fn(),canSend131060Recovery:async()=>true,
      canSendAutomatedReply:()=>true,processingJobId:9,deferPendingCheck:()=>{},
      recoveryTreatmentGroups:()=>[[],[]],build131060RecoveryReply:()=>"menu",
      sendTrackedText:async()=>{calls.push("menu");},savedInbound:{id:2},
      contactsRepo:{setAiReviewAttention:async()=>{calls.push("review");}},
      channelMessaging:{labelForChannel:()=>"WhatsApp"},formatUnsupportedReview:()=>"review",
      wasFirstMessage:true,keywordReason:null,console
    });
    assert.equal(result.wasFirstMessage,true);
    return calls;
  }
  assert.deepEqual(await run(131060),[]);
  assert.deepEqual(await run(131060,"neutro"),[]);
  assert.deepEqual(await run(131060,"neutro_secondary",true),["menu"]);
  assert.deepEqual(await run(131051),["review"]);
  assert.deepEqual(await run(131060,"other_clinic"),["review"]);
});

test("manual attention uses the same sender-bound unverified-origin evidence as Inbox",async()=>{
  const start=repo.indexOf("function recentUnreadableOriginSql()");
  const end=repo.indexOf("async function setAttention(",start);
  assert.ok(start>=0&&end>start);
  let sql;
  const check=vm.runInNewContext(repo.slice(start,end)+"\nhasManualAttentionAdEvidence;",{unreadableOriginSql,attentionAdEvidenceSql});
  for(const retain of [true,false]){
    const result=await check(12,{database:{query:async(q,args)=>{
      sql=q;assert.equal(args[0],12);return {rows:[{retain_attention:retain}]};
    }}});
    assert.equal(result,retain);
  }
  assert.match(sql,/whatsapp_free_entry_referrals/);
  assert.match(sql,/meta_ad_id/);
  assert.match(sql,/ctwa_clid/);
  assert.match(sql,/source_conversation.sender_id=c.whatsapp_sender_id/);
  assert.match(sql,/could not be displayed/);
  assert.match(sql,/whatsapp_sender_coexistence_history_messages/);
  assert.doesNotMatch(sql,/inbound_processing_jobs/);
  await assert.rejects(check(12,{database:{query:async()=>({rows:[]})}}),/evidence unavailable/);
});
test("urgent safety remains actionable even for a non-ad contact",()=>{
  assert.equal(manualOnlySecondaryAttention("I cannot breathe")?.kind,"urgent");
});

test("shared policy is notification-only and retains historical verified and unknown ad evidence",()=>{
  const {isNeutroAttentionScope,silentNeutro131060,attentionAdEvidenceSql,unavailableInboundSql}=require("../src/utils/neutroAttentionPolicy");
  assert.equal(isNeutroAttentionScope({}, {}, {}),false);
  assert.equal(isNeutroAttentionScope({}, {}, {WHATSAPP_SECONDARY_SENDER_KEY:"neutro_secondary"}),true);
  const current={channel:"whatsapp",unsupportedType:"unsupported",unsupportedErrors:[{code:131060}]};
  assert.equal(silentNeutro131060(current,{whatsapp_sender_key:"neutro"},{},{}),true);
  assert.equal(silentNeutro131060({...current,channel:"facebook"},{whatsapp_sender_key:"neutro"},{},{}),false);
  assert.equal(silentNeutro131060({...current,unsupportedErrors:[{code:131051}]},{whatsapp_sender_key:"neutro"},{},{}),false);
  assert.match(attentionAdEvidenceSql(),/lead_attributions/);
  assert.match(attentionAdEvidenceSql(),/source='meta_ads'/);
  assert.match(unavailableInboundSql("c","waiting_message.id"),/unavailable.id=waiting_message.id/);
});
test("waiting-worker selection and send-time checks share the notification-only rule",()=>{
  const {staffWaitingOwnershipSql}=require("../src/db/staffWaitingEligibility");
  const old=process.env.WHATSAPP_SECONDARY_SENDER_KEY;
  try{
    process.env.WHATSAPP_SECONDARY_SENDER_KEY="neutro_secondary";
    for(const alias of ["latest_waiting","waiting_message"]){
      const sql=staffWaitingOwnershipSql(alias);
      assert.ok(sql.includes("unavailable.id="+alias+".id"));
      assert.match(sql,/lead_attributions/);
      assert.match(sql,/Flagged by staff/);
      assert.match(sql,/Urgent safety message/);
    }
  }finally{
    if(old===undefined)delete process.env.WHATSAPP_SECONDARY_SENDER_KEY;
    else process.env.WHATSAPP_SECONDARY_SENDER_KEY=old;
  }
});

test("non-emergency adverse reaction still triggers staff review",()=>{
  assert.equal(manualOnlySecondaryAttention("I am having side effects")?.kind,"active_safety");
});
test("terminal inbound recovery does not alert staff for verified Neutro 131060",async()=>{
  const source=fs.readFileSync(path.join(__dirname,"../src/services/inboundProcessingService.js"),"utf8");
  const start=source.indexOf("async function recordUnansweredRecoveryReview(");
  const end=source.indexOf("// A recovered older enquiry",start);
  const fn=vm.runInNewContext(source.slice(start,end)+"\\nrecordUnansweredRecoveryReview;".replace("\\n","\n"),{
    silentNeutro131060,clinicConfig:{},process:{env:{WHATSAPP_SECONDARY_SENDER_KEY:"neutro_secondary"}}
  });
  let calls=0;
  await fn({channel:"whatsapp",message_id:7,contact_id:1,incoming_payload:{
    unsupportedType:"unsupported",unsupportedErrors:[{code:131060}]
  }},{setAttention:async()=>{calls++;},setAiReviewAttention:async()=>{calls++;}},
  {getJobContext:async()=>{throw Error("unneeded");}},"review");
  assert.equal(calls,0);
});
test("scheduled messages do not dismiss Neutro's unrelated attention or unread state",()=>{
  const source=fs.readFileSync(path.join(__dirname,"../src/services/scheduledMessageService.js"),"utf8");
  assert.match(source,/if\(!isNeutroAttentionScope\(contact,clinicConfig,process.env\)\)\{\s*await contactsRepo.setAttention\(contact.id, false\);\s*await contactsRepo.setUnread\(contact.id, false\);/);
});
