"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const path=require("node:path");
const read=file=>fs.readFileSync(path.join(__dirname,"..",file),"utf8");

test("review label, action menu and expanded review panel share pending-review visibility",()=>{
  const source=read("portal-frontend/src/pages/Inbox.jsx");
  const start=source.indexOf("function hasReviewAttention("),end=source.indexOf("function inboxControlStatus(",start);
  const predicate=vm.runInNewContext(source.slice(start,end)+";hasReviewAttention");
  assert.equal(predicate({needs_attention:false,pending_review_count:1}),true);
  assert.equal(predicate({needs_attention:true,pending_review_count:0}),true);
  assert.equal(predicate({needs_attention:false,pending_review_count:0}),false);
  assert.ok(source.includes("canManageLeads && hasReviewAttention(contact)"));
  assert.ok(source.includes("hasReviewAttention(contact) && attentionExpanded"));
  assert.ok(source.includes("{hasReviewAttention(contact) && ("));
  // Billing actions still require the original attention/permission gate.
  assert.ok(source.includes("canReviewSecondaryBilling && contact.whatsapp_is_secondary===true && contact.needs_attention"));
});

const args={contactId:12,inboundId:200,outboundId:201,treatment:"骨盆调理",customerText:"骨盆调理多少钱？营业时间是几点？",reply:"Verified quote and hours"};
test("repository writes one serialized conditional reconciliation and publishes only on success",async()=>{
  const source=read("src/db/contactsRepo.js");
  const start=source.indexOf("async function resolveRepeatedVerifiedPriceReview("),end=source.indexOf("// Only close the exact informational 131060 item",start);
  assert.ok(start>0&&end>start);
  const calls=[],events=[];
  let rows=[];
  const ctx={pool:{query:async(sql,params)=>{calls.push({sql,params});return {rows};}},
    ...require("../src/utils/deliveryReplyAttentionSql"),
    publishContactChange:(...event)=>events.push(event)};
  const resolve=vm.runInNewContext(source.slice(start,end)+";resolveRepeatedVerifiedPriceReview",ctx);
  for(const invalid of [{outboundId:200},{contactId:null},{customerText:"x".repeat(350)},{treatment:""},{reply:""}]){
    assert.equal(await resolve({...args,...invalid}),null);
  }
  assert.equal(calls.length,0);
  assert.equal(await resolve(args),null);
  assert.equal(events.length,0);
  const query=calls[0];
  assert.deepEqual(Array.from(query.params),[12,200,201,args.treatment,args.customerText,args.reply]);
  for(const proof of ["FOR UPDATE","c.mode='ai'","c.takeover_by IS NULL","r.category='information'",
    "a.approved IS TRUE","a.treatment=$4","a.reply_status='held_before_send'","a.media_reason='final_non_model_wording_held'",
    "btrim(r.summary)=$5","btrim(inbound.content)=$5","inbound.whatsapp_customer_mutation IS NULL",
    "old.whatsapp_customer_mutation='revoke'","outbound.content=$6","outbound.sent_by_username IS NULL",
    "outbound.whatsapp_message_id IS NOT NULL","other.id<>r.id","c.delivery_attention_message_id IS NULL",
    "newer.role='user'","failure.delivery_status IN ('failed', 'unknown')","r.status='pending'","RETURNING c.*"]){
    assert.ok(query.sql.includes(proof),proof);
  }
  rows=[{id:12,mode:"ai",needs_attention:false}];
  assert.equal((await resolve(args)).id,12);
  assert.equal(events.length,1);
});

test("actual final reply gate permits only complete verified ordinary price contracts",()=>{
  const source=read("src/server.js");
  const start=source.indexOf("var repeatedVerifiedPriceReviewTreatment="),end=source.indexOf("      if(selectedContract&&",start);
  assert.ok(start>0&&end>start);
  const evaluate=overrides=>vm.runInNewContext(source.slice(start,end)+";repeatedVerifiedPriceReviewTreatment",{
    selectedContract:{configured:"Verified price"},independentPriceOnly:false,verifiedMixedWording:true,
    ordinaryTextContract:null,reviewRequired:false,bookingReady:false,reviewContinuationTextOnly:false,
    priceDecision:{treatment:args.treatment},...overrides});
  assert.equal(evaluate({}),args.treatment);
  assert.equal(evaluate({independentPriceOnly:true,verifiedMixedWording:false}),args.treatment);
  for(const blocked of [{selectedContract:null},{selectedContract:{partialAnswer:"pending"}},
    {selectedContract:{guidance:{answer:"other"}}},{selectedContract:{durationContext:{}}},
    {ordinaryTextContract:{}},{reviewRequired:true},{bookingReady:true},{reviewContinuationTextOnly:true},
    {independentPriceOnly:false,verifiedMixedWording:false}]){
    assert.equal(evaluate(blocked),null,JSON.stringify(blocked));
  }
});

test("actual post-send cleanup never runs on failure, unquoted, revoked ownership or protected turns",async()=>{
  const source=read("src/server.js");
  const start=source.indexOf("    if (!flagged && sendOutcome.sendResult.success) {");
  const end=source.indexOf("    // Apply conversion-ready state",start);
  assert.ok(start>0&&end>start);
  async function run(overrides={}){
    const calls=[];
    const ctx={flagged:false,sendOutcome:{sendResult:{success:true},finalMessage:{id:201}},
      repeatedVerifiedPriceReviewTreatment:args.treatment,finalPricingPlan:{quoteStatus:"quoted"},
      reviewRequired:false,bookingReady:false,reviewContinuationTextOnly:false,canSendAutomatedReply:()=>true,
      contact:{id:12,channel:"whatsapp",attention_reason:null},savedInbound:{id:200},text:args.customerText,reply:args.reply,
      contactsRepo:{clearTemporaryAiAttention:async()=>null,resolveRepeatedVerifiedPriceReview:async input=>{calls.push(input);return {id:12,mode:"ai",needs_attention:false};}},
      console:{warn(){},error(){}},process:{env:{}},...overrides};
    await vm.runInNewContext("(async()=>{"+source.slice(start,end)+"})()",ctx);
    return calls;
  }
  const accepted=await run();
  assert.equal(accepted.length,1);
  assert.deepEqual(JSON.parse(JSON.stringify(accepted[0])),args);
  for(const blocked of [{flagged:true},{sendOutcome:{sendResult:{success:false},finalMessage:{id:201}}},
    {sendOutcome:{sendResult:{success:true},finalMessage:null}},{finalPricingPlan:{quoteStatus:"safe_unquoted"}},
    {reviewRequired:true},{bookingReady:true},{reviewContinuationTextOnly:true},{canSendAutomatedReply:()=>false},
    {repeatedVerifiedPriceReviewTreatment:null}]){
    assert.equal((await run(blocked)).length,0,JSON.stringify(blocked));
  }
});
