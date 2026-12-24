"use strict";
const {deliveryOnlyEnabled}=require("../utils/whatsappSecondaryDeliveryOnly");
// Optional, independent Neutro pricing reminder. OFF by default.
// The existing 2h/6h/20h and consent/marketing workers are untouched.
const clinicConfig=require("../config/clinicConfig");
const repo=require("../db/standalonePricingReminderRepo");
const contactsRepo=require("../db/contactsRepo");
const messagesRepo=require("../db/messagesRepo");
const channelMessaging=require("./channelMessagingService");
const secondaryDispatch=require("./whatsappSecondaryStaffDispatch");
const clinicImage=require("./whatsappSecondaryClinicImage");
const approval=require("./whatsappSecondaryClinicMediaAuthorization");
const {getActivePromotions}=require("../utils/activePromotion");
const {evaluatePricingReminder}=require("../utils/pricingReminderSelection");
const {imageReview}=require("../utils/standalonePricingManualMedia");
const {detectConversationLanguage}=require("../utils/chatLanguage");
const {inferConfiguredServiceFromText,normalizeServiceText}=require("../utils/serviceInterest");
const {hasClinicalMediaRisk}=require("../utils/aiReviewPolicy");
const {quietHoursStatus,normalizeQuietHours}=require("../utils/quietHours");
const {dueAt,beforeEnd,detailDiscoveryBounds,PRICING_PRIORITY_MS}=require("../utils/standalonePricingTiming");
const realtimeEvents=require("../utils/realtimeEvents");
const {recordPricingDiscoveryDecision}=require("../utils/refreshWakeDiagnostics");
const {personalizePricingCaption}=require("../utils/neutroRemoteLeadContext");

const PRIMARY="neutro";
const SECONDARY="neutro_secondary";
const MAX_SENDS_PER_WAKE=2;
const FLAG="NEUTRO_STANDALONE_PRICING_REMINDER_ENABLED";
const ACTIVATION="NEUTRO_STANDALONE_PRICING_REMINDER_ACTIVATED_AT";

function settings(env=process.env,config=clinicConfig){
  if(env[FLAG]!=="true" ||
      !/^neutro\s+sense\b/i.test(String(config.businessName||config.clinicName||"")) ||
      !Number.isFinite(Date.parse(env[ACTIVATION])) ||
      config.automatedFollowUp?.enabled!==true)return null;
  const senderKeys=[];
  if(env.NEUTRO_STANDALONE_PRICING_PRIMARY_ENABLED==="true")senderKeys.push(PRIMARY);
  if(env.NEUTRO_STANDALONE_PRICING_SECONDARY_ENABLED==="true")senderKeys.push(SECONDARY);
  if(!senderKeys.length)return null;
  const quietHours=normalizeQuietHours(config.automatedFollowUp.quietHours);
  if(!quietHours)return null;
  return {senderKeys,activatedAt:new Date(env[ACTIVATION]).toISOString(),
    sendBothPelvicPackages:true,requirePricingInterest:false,quietHours};
}

// Resolve a vague reply to a single, supported treatment. Strongest evidence
// is the customer's own recent wording, then a recent authenticated ad on
// the exact sender, then recent provider-verified consent for the current
// treatment. Never guess a treatment from a stale lead label alone.
function resolveRecentPricingTreatment(candidate,customerTexts,config=clinicConfig){
  const services=config.services||[];
  const aliases=config.serviceAliases||[];
  const lead=normalizeServiceText(candidate.treatment_interest);
  const named=new Set(customerTexts.map(text=>
    inferConfiguredServiceFromText(String(text||""),{
      services,serviceAliases:aliases,
    })).filter(Boolean).map(normalizeServiceText));
  if(named.size>1)return {service:null,reason:"conflicting_customer_treatments"};

  // A comparison such as "3D or 9D?" must not become a guessed price even
  // when our generic service parser correctly returns no single service.
  const simple=services.filter(service=>!String(service.name||"").includes("+"));
  const individualMentions=new Set();
  for(const text of customerTexts){
    for(const service of simple){
      const matched=inferConfiguredServiceFromText(String(text||""),{
        services:[service],serviceAliases:aliases,
      });
      if(matched)individualMentions.add(normalizeServiceText(matched));
    }
  }
  if(individualMentions.size>1 && (
    named.size===0 || ![...named][0].includes("+")))
    return {service:null,reason:"ambiguous_comparison"};

  let chosen=named.size===1?[...named][0]:null;
  if(!chosen){
    if(candidate.verified_treatment_status==='ambiguous')return {service:null,reason:'ambiguous_customer_selection'};
    if(candidate.verified_treatment_status==='selected' && candidate.verified_treatment_name){
      const verified=normalizeServiceText(candidate.verified_treatment_name);
      if(services.some(service=>normalizeServiceText(service.name)===verified))return {service:verified,reason:null};
    }
    if(candidate.ad_treatment_source==="conflict")return {service:null,reason:"conflicting_ad_treatment"};
    // Verified exact ad metadata outranks the original (possibly misleading)
    // headline. Customer wording above still takes precedence over both.
    const verified=["cache","enriched"].includes(candidate.ad_treatment_source);
    if(verified&&!candidate.ad_treatment_interest)return {service:null,reason:"conflicting_ad_treatment"};
    const fromAd=new Set([
      candidate.ad_treatment_interest,
      ...(verified?[]:[inferConfiguredServiceFromText(candidate.ad_name,{services,serviceAliases:aliases})]),
    ].filter(Boolean).map(normalizeServiceText));
    if(fromAd.size>1)return {service:null,reason:"conflicting_ad_treatment"};
    if(fromAd.size===1)chosen=[...fromAd][0];
    else if(candidate.recent_verified_treatment_consent===true)chosen=lead;
  }
  if(!chosen)return {service:null,reason:"ambiguous_or_missing_customer_treatment"};
  // A customer's current explicit treatment, or a recent authenticated
  // WhatsApp ad on this sender, outranks a stale/missing CRM treatment label.
  // The lead label is usable alone only with recent customer-authored proof.
  return {service:chosen,reason:null};
}
function select(candidate,options){
  const customerTexts=Array.isArray(candidate.recent_customer_messages)
    ?candidate.recent_customer_messages:[];
  // A declined offer anywhere in this service session overrides older
  // treatment labels, even if the latest inbound was only "Hi".
  if(customerTexts.some(text=>
      /(不要了|不需要|没兴趣|沒興趣|停止优惠|停止優惠|停止跟进|停止跟進|not interested|no thanks|stop promotions|unsubscribe|tak berminat)/iu
        .test(String(text||""))))
    return {offers:[],reason:"customer_declined"};
  // An old CRM label or unverified ad guess must not authorize unsolicited
  // pricing. Require exactly one service in real, recent customer wording.
  if(!customerTexts.length || customerTexts.some(hasClinicalMediaRisk))
    return {offers:[],reason:"unverified_or_clinical_interest"};
  const matched=resolveRecentPricingTreatment(candidate,customerTexts);
  if(!matched.service)return {offers:[],reason:matched.reason};
  const language=detectConversationLanguage(customerTexts,"zh",candidate.reply_language_preference);
  const result=evaluatePricingReminder({
    promotions:getActivePromotions(clinicConfig.promotions||[]),
    candidate:{...candidate,treatment_interest:matched.service,
      allowDistinctAfterUncertain:deliveryOnlyEnabled() && candidate.whatsapp_sender_key===SECONDARY,
      // A staff-sent image may have no caption. Preserve it when checking
      // all language variants and uncertain delivery statuses.
      sent_media:(candidate.sent_media||[]).map(m=>({
        ...m,content:m.content||"[image]"
      }))},
    services:clinicConfig.services||[],
    aliases:clinicConfig.serviceAliases||[],
    language,
    requirePricingInterest:options.requirePricingInterest,
    sendBothPelvicPackages:options.sendBothPelvicPackages,
  });
  const only=matched.service;
  if(!result.offers?.every(offer=>
    String(offer.serviceName||"").normalize("NFKC").toLowerCase()===only))
    return {offers:[],reason:"customer_treatment_changed"};
  const offers=result.offers.map(offer=>({...offer,
    sendCaption:personalizePricingCaption(offer.caption,customerTexts,language)}));
  return {...result,offer:offers[0]||null,offers};
}
function publish(row){
  if(row?.id)realtimeEvents.publish("conversation_changed",{
    contactId:row.contact_id,messageId:row.id,
    deliveryStatus:row.delivery_status,reason:"delivery_status",
  });
}
async function reportUncertain(candidate,id){
  await contactsRepo.setDeliveryAttention(candidate.contact_id,
    "Scheduled pricing image delivery is unconfirmed. Check WhatsApp before resending.",id)
      .catch(()=>{});
}
// Alerts are created once per contact/window/reason, not every scheduler wake.
// Preserve higher-priority staff/clinical Inbox alerts through contactsRepo.
async function staffReview(candidate,reason){
  const inserted=await repo.recordDecision(candidate,"review:"+reason);
  if(inserted)await contactsRepo.setDeliveryAttention(candidate.contact_id,
    "Pricing reminder needs staff review: a manual image or uncertain delivery may already contain the price. Check this chat before sending any graphic.").catch(error=>
      console.warn("[Standalone pricing] Could not surface Inbox review:",error?.message));
}
async function classifyStaffImages(candidate,offers){
  const images=await repo.listRecentStaffImages(candidate);
  return imageReview(offers,images,{inboundAt:candidate.inbound_at});
}
async function safeContact(candidate){
  const contact=await contactsRepo.getContactById(candidate.contact_id);
  if(!contact || contact.channel!=="whatsapp" ||
      Number(contact.whatsapp_sender_id)!==Number(candidate.whatsapp_sender_id) ||
      contact.whatsapp_sender_key!==candidate.whatsapp_sender_key ||
      contact.whatsapp_number!==candidate.whatsapp_number || contact.mode!=="ai")
    return null;
  return contact;
}
async function dispatch(candidate,offer,options,row,allOffers){
  const sendCaption=row.content??offer.sendCaption??offer.caption;
  const originalRecipient=candidate.whatsapp_number;
  let preflightCode="preflight";
  let preflightTiming=null;
  const blocked=(code,timing=null)=>{preflightCode=code;preflightTiming=timing;return false;};
  const blockedResult=result=> (result?.cancelled===true || result?.policyBlocked===true || result?.preProviderCancelled===true) && preflightCode!=="preflight"
    ? {...result,code:preflightCode,...(preflightTiming?{pricingTiming:preflightTiming}:{})}:result;
  const preSendCheck=async()=>{
    const live=settings();
    if(!live || live.activatedAt!==options.activatedAt ||
       !live.senderKeys.includes(candidate.whatsapp_sender_key))
      return blocked("pricing_configuration_changed");
    if(!beforeEnd(candidate))return blocked("pricing_timing_no_safe_window",{nextAt:null});
    const fresh=await safeContact(candidate);
    if(!fresh || fresh.whatsapp_number!==originalRecipient)return blocked("pricing_sender_or_contact_changed");
    // Preserve the secondary AI media review/approval hold used by normal
    // promotional media. Text permission alone never authorizes images.
    if(candidate.whatsapp_sender_key===SECONDARY &&
       !(await contactsRepo.canSendAutomaticReviewMedia(candidate.contact_id)))
      return blocked("pricing_media_review_hold");
    const still=await repo.stillEligible(candidate,row.id,{...live,returnDetails:true},offer);
    if(!still.allowed)return blocked(still.reason,still.reason.startsWith("pricing_timing_")?{nextAt:still.nextAt}:null);
    const selected=select(candidate,options);
    // Staff may have just sent the graphic from the WhatsApp Business App,
    // using a different R2 key. Recheck immediately before the Meta call.
    const manual=await classifyStaffImages(candidate,allOffers);
    if(manual.action!=="clear"){
      if(manual.action==="review")await staffReview(candidate,manual.reason);
      else await repo.recordDecision(candidate,"skipped:"+manual.reason);
      return blocked("pricing_staff_image_"+manual.action);
    }
    const sameOffer=selected.offers.length===allOffers.length &&
      selected.offers.some(item=>
        item.packageName===offer.packageName &&
        item.imageUrl===offer.imageUrl && item.caption===offer.caption &&
        item.sendCaption===offer.sendCaption && sendCaption===(item.sendCaption??item.caption));
    return sameOffer || blocked("pricing_offer_changed");
  };
  const contact=await safeContact(candidate);
  if(!contact)return {success:false,cancelled:true,code:"pricing_sender_or_contact_changed"};
  if(!await preSendCheck())return blockedResult({success:false,cancelled:true});

  if(candidate.whatsapp_sender_key===PRIMARY){
    // The original primary sender/policy path already verifies sender identity,
    // marketing purpose, the service window and the image receipt.
    const result=await channelMessaging.sendImageByUrl(contact,offer.imageUrl,sendCaption,{
      purpose:"marketing",currentMessageId:row.id,preSendCheck
    });
    return blockedResult(result);
  }
  if(candidate.whatsapp_sender_key!==SECONDARY)return {success:false,cancelled:true};

  // Secondary MUST NOT call channelMessaging's legacy media path. It uses
  // its own sender-bound transport, billing reservations and verified WAMIDs.
  const result=await secondaryDispatch.sendSecondaryStaffText({
    contact,messageId:row.id,text:sendCaption,
    origin:"ai_media",anchorMessageId:candidate.inbound_id,preSendCheck,
    standalonePricingReminder:true,
    dispatchTransport:async transport=>{
      // A failed /media upload or local validation is not a /messages
      // request. Use the dispatcher's existing proven-unsent contract.
      const notSent=code=>({success:false,preProviderCancelled:true,code});
      const cancelled=()=>notSent("secondary_ai_media_cancelled_before_provider");
      if(!await preSendCheck())return cancelled();
      if(clinicImage.storedClinicImageRef(offer.imageUrl)){
        let uploaded;
        try{
          const image=await clinicImage.loadOwnedClinicImage(offer.imageUrl);
          if(!image)return notSent("secondary_ai_media_preparation_failed");
          if(!await preSendCheck())return cancelled();
          uploaded=await transport.uploadMedia(image.buffer,image.mimeType,image.filename);
        }catch{
          return notSent("secondary_ai_media_preparation_retryable");
        }
        if(!uploaded?.success || !/^[0-9]+$/.test(String(uploaded.mediaId||"")))
          return notSent("secondary_ai_media_preparation_retryable");
        if(!await preSendCheck())return cancelled();
        // Never catch an ambiguous customer-message send as a preparation error.
        return transport.sendMediaById("image",uploaded.mediaId,{caption:sendCaption});
      }
      // External image URLs must still be configured and approved.
      if(!approval.isCurrentApprovedClinicImage({
        imageUrl:offer.imageUrl,kind:"promotion",config:clinicConfig
      }))return notSent("secondary_ai_media_preparation_failed");
      return transport.sendImageByUrl(offer.imageUrl,sendCaption);
    }
  });
  return blockedResult(result);
}
async function sendOne(candidate,offer,options,allOffers){
  // Reuse only a provably unsent queued claim. For a fresh request, claim the
  // first image; Package B is a separate claim after A's verified acceptance.
  const row=await repo.resumeDeferred(candidate,offer)
    || await repo.claim(candidate,offer)
    || await repo.claimAdditional(candidate,offer);
  if(!row)return {sent:false,waiting:true};
  publish(row);
  let result;
  try{result=await dispatch(candidate,offer,options,row,allOffers);}
  catch(error){
    console.warn("[Standalone pricing] Uncertain send; staff review required:",error?.message);
    result={success:false,unknown:true,ambiguous:true};
  }
  const accepted=result?.success===true &&
    result?.unknown!==true && /^wamid\./.test(String(result.wamid||""));
  if(accepted){
    try{
      const saved=await messagesRepo.setWhatsappMessageId(row.id,result.wamid,
        candidate.whatsapp_sender_key===SECONDARY?
          {preserveVerifiedSecondaryReceipt:true}:undefined);
      if(saved){
        publish(saved);
        await repo.recordDecision(candidate,"provider_accepted:"+offer.packageName).catch(()=>{});
        return {sent:true};
      }
    }catch(error){
      console.warn("[Standalone pricing] Accepted but receipt save unconfirmed:",error?.message);
    }
    await repo.recordDecision(candidate,"provider_accepted_local_receipt_unconfirmed").catch(()=>{});
    await reportUncertain(candidate,row.id);
    return {sent:false,review:true};
  }
  // Only a confirmed PRE-provider block can be retried; a sender billing
  // reservation, ambiguous HTTP response or WAMID is never reset.
  const safelyBlocked=result?.unknown!==true && result?.ambiguous!==true &&
    !result?.wamid && (result?.policyBlocked===true || result?.cancelled===true ||
      (result?.preProviderCancelled===true && !!result.pricingTiming));
  if(safelyBlocked){
    const expectedTiming=result.pricingTiming;
    const deferred=await repo.deferUnsent(candidate,row,result.code||"preflight",undefined,expectedTiming);
    if(deferred){
      publish(deferred.row);
      const retry=deferred.retry;
      if(expectedTiming){
        await repo.recordDecision(candidate,(expectedTiming.nextAt?"timing_deferred:":"timing_skipped:")+offer.packageName).catch(()=>{});
        return {sent:false,nextAt:expectedTiming.nextAt?retry?.retry_after:null};
      }
      await repo.recordDecision(candidate,"deferred:"+String(result.code||"preflight")).catch(()=>{});
      if(retry && Number(retry.attempts)>=3){
        await repo.recordDecision(candidate,"preflight_exhausted:"+offer.packageName).catch(()=>{});
        // This was provably not sent. Surface the decision and cancelled message
        // in Inbox/Follow-up Health without placing a contact-wide attention hold.
        return {sent:false,review:true};
      }
      return {sent:false,nextAt:retry?.retry_after||null};
    }
    // Another worker or receipt may have changed the row. Never overwrite it.
    await repo.recordDecision(candidate,"review:preflight_state_changed").catch(()=>{});
    return {sent:false,review:true};
  }
  const rejected=result?.definitivelyRejected===true &&
    result?.unknown!==true && result?.ambiguous!==true;
  const status=rejected?"failed":"unknown";
  try{
    const saved=await messagesRepo.setDeliveryStatusById(row.id,status,
      rejected?"Pricing image rejected by Meta. Manual review required."
        :"Pricing image delivery uncertain. Check sender receipt; do not retry blindly.");
    publish(saved);
  }catch{}
  await repo.recordDecision(candidate,status+":"+offer.packageName).catch(()=>{});
  // A definite rejection should not trigger the identical image again; an
  // unknown outcome must be surfaced and block any subsequent package.
  await reportUncertain(candidate,row.id);
  return {sent:false,review:true};
}
// Periodically recheck unknown holds, rather than only once at startup:
// a video failure can arrive hours after the service was deployed.
// This read-only discovery never releases or retries an outbound message.
const UNKNOWN_HOLD_REVIEW_INTERVAL_MS=5*60*1000;
let lastUnknownHoldReviewMs=0;
let unknownHoldReviewInFlight=false;
async function reviewUnknownSecondaryBillingHoldsOnce(nowMs=Date.now()){
  if(deliveryOnlyEnabled() || unknownHoldReviewInFlight ||
     nowMs-lastUnknownHoldReviewMs<UNKNOWN_HOLD_REVIEW_INTERVAL_MS)return;
  unknownHoldReviewInFlight=true;
  try {
  const holds=await repo.listUnresolvedSecondaryBillingHolds();
  for(const hold of holds){
    // The error code comes only from the saved HMAC-verified Meta failure.
    // Never include raw provider error titles, media URLs or customer data.
    const savedCode=/\(code ([1-9][0-9]{0,9})\)/.exec(
      String(hold.verified_delivery_error||""));
    const code=savedCode && Number(savedCode[1])<=2147483647
      ? " Meta code "+savedCode[1]+"." : "";
    const reason=hold.signed_failed===true
      ? "Delivery failed: Signed Meta failure left a secondary WhatsApp billing hold."+
        code+" Staff must reconcile the exact send; do not retry."
      : "Delivery unconfirmed: Secondary WhatsApp send has no verified receipt. Staff must inspect the billing hold; do not retry.";
    await contactsRepo.setDeliveryAttention(
      hold.contact_id,reason,hold.message_id||null);
  }
  lastUnknownHoldReviewMs=nowMs;
  if(holds.length)console.warn(
    "[Standalone pricing] Flagged "+holds.length+
    " unresolved secondary billing holds for staff review; no automatic billing release or resend.");
  } finally {
    unknownHoldReviewInFlight=false;
  }
}

// Use the exact same timing decision for discovery and the full candidate.
// Timing hints can only postpone a read; they never authorize a send or
// change the service-window cutoff, quiet-hours adjustment or retry rules.
function classifyPricingTiming(candidate,now,quietHours){
  const due=dueAt(candidate,quietHours);
  if(!due)return {due,reason:"quiet_hours_no_safe_window"};
  if(!beforeEnd(candidate,now))return {due,reason:"expired_before_dispatch"};
  const retryAt=Date.parse(candidate.next_preflight_retry_at||"");
  if(Number.isFinite(retryAt) && retryAt>now.getTime()){
    const next=new Date(Math.max(due.getTime(),retryAt));
    return beforeEnd(candidate,next)?{due,next}:{due,reason:"retry_window_expired"};
  }
  return due.getTime()>now.getTime()?{due,next:due}:{due};
}

function needsPricingPriority(timing,candidate,now,pricingPriorityContacts){
  return Boolean(pricingPriorityContacts && timing.due && beforeEnd(candidate,now) &&
    timing.due.getTime()<=now.getTime()+PRICING_PRIORITY_MS);
}

function validatedTimingHints(hints,contactIds){
  if(!Array.isArray(hints))throw new Error("Invalid pricing timing hints.");
  const requested=contactIds===undefined?null:new Set(contactIds.map(Number));
  const seen=new Set();
  for(const hint of hints){
    const id=Number(hint?.contact_id);
    if(typeof hint?.contact_id==="boolean" || !Number.isSafeInteger(id) ||
       id<=0 || id>2147483647 || seen.has(id) || (requested && !requested.has(id)) ||
       !/^\d+$/.test(String(hint.inbound_id||"")) ||
       !Number.isFinite(Date.parse(hint.source_at)) ||
       !Object.hasOwn(hint,"last_automation_at") ||
       !Object.hasOwn(hint,"last_automation_slot_hours") ||
       !Object.hasOwn(hint,"next_preflight_retry_at") ||
       (hint.last_automation_at!=null && !Number.isFinite(Date.parse(hint.last_automation_at))) ||
       (hint.next_preflight_retry_at!=null && !Number.isFinite(Date.parse(hint.next_preflight_retry_at)))){
      throw new Error("Invalid pricing timing hint.");
    }
    seen.add(id);
  }
  return hints;
}

async function discoverPricingCandidates(options,contactIds,now,pricingPriorityContacts){
  const original={...options,contactIds};
  const bounds=detailDiscoveryBounds(now,options.quietHours,Boolean(pricingPriorityContacts));
  if(!bounds){
    recordPricingDiscoveryDecision("unsupported_bounds");
    recordPricingDiscoveryDecision("full_query");
    return repo.listCandidates(original);
  }
  let rows,missing=[];
  try{
    recordPricingDiscoveryDecision(contactIds===undefined?"global_conditional_query":"scoped_conditional_query");
    rows=validatedTimingHints(await repo.listDiscoveryCandidates({...original,bounds}),contactIds);
    if(!rows.length)recordPricingDiscoveryDecision("conditional_empty");
    for(const row of rows){
      if(typeof row.details_loaded!=="boolean")throw new Error("Missing pricing projection marker.");
      const timing=classifyPricingTiming(row,now,options.quietHours);
      // Never select an offer or send from a timing-only row. A terminal
      // timing decision needs only the same anchor/contact identity for the
      // existing expiry cleanup and audit, not message/media history.
      const requiresDetails=(!timing.reason && !timing.next) ||
        needsPricingPriority(timing,row,now,pricingPriorityContacts);
      if(row.details_loaded){
        if(!Array.isArray(row.recent_customer_messages) || !Array.isArray(row.sent_media))
          throw new Error("Incomplete pricing detail projection.");
        recordPricingDiscoveryDecision("conditional_detail_loaded");
      }else if(requiresDetails){
        missing.push(Number(row.contact_id));
      }else{
        recordPricingDiscoveryDecision("conditional_detail_deferred");
        if(timing.next)recordPricingDiscoveryDecision("future_candidate_deferred");
      }
    }
  }catch{
    // Invalid/failed discovery is not proof that follow-up work is absent.
    recordPricingDiscoveryDecision("timing_fallback");
    recordPricingDiscoveryDecision("full_query");
    return repo.listCandidates(original);
  }
  if(!missing.length){
    if(rows.length && rows.every(row=>!row.details_loaded))
      recordPricingDiscoveryDecision("full_query_skipped");
    return rows;
  }
  // The conservative projection should cover all normal due/priority rows.
  // If the exact JavaScript timing disagrees, hydrate just those contacts
  // using the original full eligibility query. Never discard a due deadline.
  recordPricingDiscoveryDecision("projection_fallback");
  recordPricingDiscoveryDecision("scoped_detail_query");
  const fresh=await repo.listCandidates({...options,contactIds:missing});
  const missingSet=new Set(missing);
  return [...rows.filter(row=>!missingSet.has(Number(row.contact_id))),...fresh]
    .sort((a,b)=>new Date(a.source_at)-new Date(b.source_at) ||
      Number(a.contact_id)-Number(b.contact_id));
}

// Continue re-evaluating skipped offers on fresh evidence. Only avoid a
// duplicate audit insert for an already recorded identical skip reason.
async function recordCandidateSkip(candidate,reason){
  const audit="standalone:"+String(reason||"unknown").slice(0,145);
  if(Array.isArray(candidate.recorded_pricing_skips) &&
      candidate.recorded_pricing_skips.includes(audit))return false;
  return repo.recordDecision(candidate,reason);
}

async function runOnce(now=new Date(),{contactIds,pricingPriorityContacts}={}){
  now=new Date(now);
  const options=settings();
  if(!options)return null;
  // Surface existing unknown billing states even while quiet hours prevent
  // customer sends. Failures here must not suppress the normal scheduler.
  try{await reviewUnknownSecondaryBillingHoldsOnce();}
  catch(error){console.warn("[Standalone pricing] Billing hold alert check failed:",error?.message);}
  // Cleanup is not a customer send and must also run during quiet hours.
  for(const row of await repo.cancelExpiredTiming(contactIds))publish(row);
  if(quietHoursStatus(now,options.quietHours).active)return null;
  let sends=0,nextDue=null;
  const soon=(delayMs=90000)=>new Date(new Date(now).getTime()+delayMs);
  const track=(timestamp)=>{
    if(!timestamp || !Number.isFinite(Date.parse(timestamp)))return;
    const date=new Date(timestamp);
    if(!nextDue || date<nextDue)nextDue=date;
  };
  const candidates=await discoverPricingCandidates(options,contactIds,now,pricingPriorityContacts);
  // Reserve due/near-due price slots against optional consent in this sweep.
  // Keep ordinary earlier follow-ups unchanged and do not reserve unverified
  // or already quoted offers. No additional candidate scan is necessary.
  if(pricingPriorityContacts){
    for(const candidate of candidates){
      const due=dueAt(candidate,options.quietHours);
      if(needsPricingPriority({due},candidate,now,pricingPriorityContacts) &&
         select(candidate,options).offers?.length)
        pricingPriorityContacts.add(Number(candidate.contact_id));
    }
  }
  for(const candidate of candidates){
    const timing=classifyPricingTiming(candidate,now,options.quietHours);
    if(timing.reason){
      for(const row of await repo.cancelExpiredTiming([candidate.contact_id],candidate.inbound_id))publish(row);
      await repo.recordDecision(candidate,timing.reason).catch(()=>{});
      continue;
    }
    if(timing.next){
      track(timing.next);
      continue;
    }
    if(sends>=MAX_SENDS_PER_WAKE){track(soon().toISOString());break;}
    const selected=select(candidate,options);
    if(!selected.offers?.length){
      if(selected.reason==="delivery_review")await staffReview(candidate,"prior_image_delivery_unverified");
      else await recordCandidateSkip(candidate,"skipped:"+String(selected.reason||"no_offer")).catch(()=>{});
      continue;
    }
    // Do not claim a new send while staff's image could already contain the
    // price. A caption match confirms a duplicate; captionless/unclear media
    // goes to Inbox review rather than being resent automatically.
    const manual=await classifyStaffImages(candidate,selected.offers);
    if(manual.action!=="clear"){
      if(manual.action==="review")await staffReview(candidate,manual.reason);
      else await recordCandidateSkip(candidate,"skipped:"+manual.reason);
      continue;
    }
    // The selected package set is fixed for this pass, but final rechecks
    // still verify current promotions, recipient and follow-up state.
    let sentForCandidate=0;
    for(const offer of selected.offers){
      if(!beforeEnd(candidate)){
        await repo.recordDecision(candidate,"expired_before_package:"+offer.packageName).catch(()=>{});
        break;
      }
      const result=await sendOne(candidate,offer,options,selected.offers);
      if(result.sent){sends++;sentForCandidate++;continue;}
      if(result.nextAt)track(result.nextAt);
      if(result.waiting &&
         (candidate.has_accepted_package_a || candidate.next_preflight_retry_at)){
        const retry=Date.parse(candidate.next_preflight_retry_at||"");
        track(Number.isFinite(retry)&&retry>new Date(now).getTime()
          ?new Date(retry).toISOString():soon().toISOString());
      }
      if(result.review)await repo.recordDecision(candidate,"staff_review:"+offer.packageName).catch(()=>{});
      if(result.review && deliveryOnlyEnabled() && candidate.whatsapp_sender_key===SECONDARY && offer.packageName==='Package A')track(soon().toISOString());
      break;
    }
    // After accepting A on secondary, B cannot be sent until the signed Meta
    // receipt has released the sender-specific billing gate. Wake again later.
    if(!deliveryOnlyEnabled() && candidate.whatsapp_sender_key===SECONDARY && selected.offers.length>1 &&
       sentForCandidate>0)track(soon().toISOString());
  }
  return nextDue?.toISOString()||null;
}
module.exports={settings,dueAt,beforeEnd,resolveRecentPricingTreatment,select,runOnce};
