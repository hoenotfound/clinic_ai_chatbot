"use strict";

// Single guarded path for sender-specific *staff text only*. Nothing calls this
// for primary Neutro, AI, follow-ups, media or templates. Every flag defaults
// OFF; a saved draft is never itself authorization to send.
const { pool } = require("../db/db");
const clinicConfig = require("../config/clinicConfig");
const templateTools = require("./whatsappTemplateService");
const senderRepo = require("../db/whatsappSenderConversationRepo");
const policy = require("./whatsappSecondaryPolicyService");
const billing = require("../db/whatsappSenderBillingGateRepo");
const delivery=require("../db/whatsappSecondaryDeliveryRepo");
const {deliveryOnlyEnabled}=require("../utils/whatsappSecondaryDeliveryOnly");
const { createVerifiedSecondaryOutboundTransport } =
  require("./whatsappSenderOutboundTransport");
const { secondaryUsesPrimaryClinicContent, secondaryAdsOnlyFullAiMode } =
  require("./whatsappSenderActivationGate");
const {isSecondaryAdsOnlyEligible,isSecondaryAiReplyEligible,
  isSecondaryAutomationEligible} =
  require("./whatsappSecondaryAdsOnlyEligibility");
const {isSecondarySupervisedAiTextTestEligible}=require("./whatsappSecondarySupervisedAiTextTest");
const {validRecoveryTreatmentButtons, recoveryActivation, canSend131060Recovery, RECOVERY_SECOND_TEXT} = require("./whatsapp131060Recovery");
const {parseConsentButton,SENTENCES}=require("../utils/neutroGeneralFollowupConsent");
const generalCampaign=require("./neutroSecondaryGeneralMarketingSql");

function block(code) {
  return {
    success: false, wamid: null, policyBlocked: true,
    retryable: false, code,
    error: code === "secondary_billing_unknown_hold_not_reviewed"
      ? "An earlier WhatsApp send is unconfirmed. Ask an administrator to review non-delivery and billing before composing a new message."
      : code === "secondary_billing_previous_send_unresolved"
      ? "The previous WhatsApp message is still being confirmed. Check its delivery before another send."
      : code === "secondary_billing_sender_alarm"
      ? "This WhatsApp sender has a billing safety hold. An administrator must investigate it."
      : "This WhatsApp number is not ready to send, or the sender-specific policy check failed.",
  };
}
const ALLOWED_RESERVATION_SQL = `
 SELECT g.reservation_id
 FROM whatsapp_sender_billing_gates g
 JOIN whatsapp_sender_accounts sa ON sa.id=g.sender_id
 WHERE sa.sender_key=$1 AND sa.meta_phone_number_id=$2
   AND sa.meta_account_id=$3 AND sa.state='active'
   AND g.state='reserved' AND g.reservation_id=$4::uuid
   AND g.contact_id=$5 AND g.message_id=$6
   AND NOT EXISTS(
     SELECT 1 FROM whatsapp_sender_billing_alarms alarm
     WHERE alarm.sender_id=g.sender_id
   )
`;

async function sendSecondaryStaffText({
  contact, messageId, text, replyToProviderMessageId = null,
  origin = "staff", preSendCheck = null, dispatchTransport = null,
  templateRequest = null, anchorMessageId = null,
  interactiveButtons = null, firstRecoveryMessageId = null,
  standalonePricingReminder = false,
}, {
  env = process.env, database = pool,
  fetchImpl = global.fetch,
  createTransport = createVerifiedSecondaryOutboundTransport,
  policyService = policy, billingRepo = billing, conversationRepo = senderRepo,
  now = () => new Date(),
  waitForPriorSettlement = (ms) => new Promise(resolve => setTimeout(resolve, ms)),
  audienceEligible=isSecondaryAdsOnlyEligible,
  replyAudienceEligible=isSecondaryAiReplyEligible,
  automationAudienceEligible=isSecondaryAutomationEligible,
} = {}) {
  const queuedOrigin=["followup","marketing_followup","ai_media"].includes(origin) ||
    (origin==="system_fallback" && firstRecoveryMessageId!=null);
  const preBlock=code=>queuedOrigin
    ? {...block(code),preProviderCancelled:true,noReservation:true}
    : block(code);
  const direct=deliveryOnlyEnabled(env);
  const reserveAttempt=direct?delivery.claim:billingRepo.reserveSecondaryBillingAttempt;
  const recordOutcome=direct?delivery.record:billingRepo.recordSecondaryProviderOutcome;
  let reservationStarted=false;
  try {
  // Only two verified interactive flows are permitted: 131060 treatment
  // recovery and a single affirmative marketing button in an existing 6h/20h
  // service follow-up. The latter must be bound to THIS saved message ID,
  // contain its own full explicit consent sentence, and pass all normal
  // sender, service-window, billing and final pre-send checks.
  const hasInteractive = interactiveButtons !== null;
  const recoveryMenu = hasInteractive && origin === "system_fallback";
  const rawButton = Array.isArray(interactiveButtons) && interactiveButtons.length===1
    ? interactiveButtons[0] : null;
  const optedButton = rawButton?parseConsentButton(rawButton.id):null;
  const generalConsentMenu = hasInteractive && origin === "followup" &&
    templateRequest == null && dispatchTransport == null &&
    typeof preSendCheck === "function" && generalCampaign.enabled(env) &&
    Number.isSafeInteger(Number(anchorMessageId)) && Number(anchorMessageId)>0 &&
    optedButton?.promptId === Number(messageId) &&
    rawButton?.title ===
      ({zh:"同意接收",en:"Yes, send updates",ms:"Ya, saya setuju"})[optedButton?.language] &&
    typeof text === "string" && text.includes(SENTENCES[optedButton?.language]) &&
    text.length<=1024;
  if (hasInteractive && !generalConsentMenu &&
      (!recoveryMenu || typeof dispatchTransport === "function" ||
       templateRequest != null || !recoveryActivation(env) ||
       !validRecoveryTreatmentButtons(interactiveButtons) ||
       typeof text !== "string" ||
       (firstRecoveryMessageId == null ? !text.startsWith("Hi～欢迎来到 Neutro Sense 😊") : text !== RECOVERY_SECOND_TEXT) || text.length>1024)) {
    const looksLikeRecovery=origin==="system_fallback" ||
      (Array.isArray(interactiveButtons) && interactiveButtons.length===3);
    return preBlock(looksLikeRecovery
      ?"secondary_131060_recovery_menu_invalid":"secondary_interactive_followup_invalid");
  }
  const aiTextOnly = env.WHATSAPP_PAID_SECONDARY_AUTOMATION_MODE_ENABLED === "true";
  const parityRequested = env.WHATSAPP_PAID_SECONDARY_PARITY_MODE_ENABLED === "true";
  const parity = aiTextOnly && parityRequested &&
    env.WHATSAPP_SECONDARY_STAFF_SEND_ENABLED === "true" &&
    (deliveryOnlyEnabled(env)||env.WHATSAPP_SECONDARY_AUTO_RECONCILE_ENABLED === "true");
  const fullAiRequested = env.WHATSAPP_PAID_SECONDARY_ADS_ONLY_FULL_AI_MODE_ENABLED === "true";
  const fullAi = secondaryAdsOnlyFullAiMode(env);
  const elevatedAi = parity || fullAi;
  const aiTextAuthorized = aiTextOnly &&
    env.WHATSAPP_PAID_SECONDARY_LIVE_RECEIVER_ENABLED === "true" &&
    env.WHATSAPP_PAID_SECONDARY_HISTORY_RECEIVER_ENABLED !== "true" &&
    env.WHATSAPP_SECONDARY_RECEIPT_INGRESS_ENABLED === "true" &&
    (deliveryOnlyEnabled(env)||env.WHATSAPP_SECONDARY_SERVICE_CHARGES_ACKNOWLEDGED === "true") &&
    env.WHATSAPP_SECONDARY_AI_SEND_ENABLED === "true" &&
    (parity || fullAi || env.WHATSAPP_SECONDARY_STAFF_SEND_ENABLED !== "true") &&
    (elevatedAi || env.WHATSAPP_SECONDARY_AI_MEDIA_ENABLED !== "true") &&
    (elevatedAi || direct || (env.WHATSAPP_SECONDARY_FOLLOWUPS_ENABLED === "true") ===
      ((deliveryOnlyEnabled(env)||env.WHATSAPP_SECONDARY_AUTO_RECONCILE_ENABLED === "true"))) &&
    (elevatedAi || env.WHATSAPP_SECONDARY_TEMPLATE_SEND_ENABLED !== "true") &&
    env.WHATSAPP_COEXISTENCE_ENABLED === "true" &&
    secondaryUsesPrimaryClinicContent(env);
  const authorizedOrigin = origin === "staff"
    ? env.WHATSAPP_SECONDARY_STAFF_SEND_ENABLED === "true" &&
      (!aiTextOnly || ((parity || fullAi) && aiTextAuthorized))
    : (origin === "staff_forward" &&
        env.WHATSAPP_SECONDARY_FORWARD_SEND_ENABLED === "true" &&
        env.WHATSAPP_INBOX_CROSS_NUMBER_FORWARD_ENABLED === "true" &&
        elevatedAi && aiTextAuthorized &&
        secondaryUsesPrimaryClinicContent(env) &&
        env.WHATSAPP_PRIMARY_SENDER_KEY === "neutro" &&
        env.WHATSAPP_SECONDARY_SENDER_KEY === "neutro_secondary") ||
      (["ai_reply","system_fallback"].includes(origin) && aiTextAuthorized) ||
      ((!aiTextOnly || (elevatedAi && aiTextAuthorized)) && origin === "ai_media" &&
        env.WHATSAPP_SECONDARY_AI_SEND_ENABLED === "true" &&
        env.WHATSAPP_SECONDARY_AI_MEDIA_ENABLED === "true" &&
        (deliveryOnlyEnabled(env)||env.WHATSAPP_SECONDARY_AUTO_RECONCILE_ENABLED === "true") &&
        env.WHATSAPP_SECONDARY_RECEIPT_INGRESS_ENABLED === "true") ||
      (origin === "followup" &&
        env.WHATSAPP_SECONDARY_FOLLOWUPS_ENABLED === "true" &&
        (!aiTextOnly || aiTextAuthorized) &&
        env.WHATSAPP_SECONDARY_AI_SEND_ENABLED === "true" &&
        env.WHATSAPP_SECONDARY_RECEIPT_INGRESS_ENABLED === "true" &&
        (deliveryOnlyEnabled(env)||env.WHATSAPP_SECONDARY_AUTO_RECONCILE_ENABLED === "true")) ||
      (origin === "marketing_followup" && elevatedAi && aiTextAuthorized &&
        env.WHATSAPP_SECONDARY_MARKETING_FOLLOWUPS_ENABLED === "true" &&
        (deliveryOnlyEnabled(env)||env.WHATSAPP_SECONDARY_MARKETING_BILLING_APPROVED === "true") &&
        (deliveryOnlyEnabled(env)||env.WHATSAPP_SECONDARY_AUTO_RECONCILE_BILLABLE_ENABLED === "true") &&
        env.WHATSAPP_SECONDARY_TEMPLATE_SEND_ENABLED === "true" &&
        templateRequest?.automatedMarketingApproved === true);
  if ((parityRequested && !parity) || (fullAiRequested && !fullAi) ||
      !authorizedOrigin ||
      // AI text-only and Phase B text follow-ups must not use a callback
      // capable of uploading media or sending non-text Graph payloads.
      (aiTextOnly && typeof dispatchTransport === "function" &&
        (!elevatedAi || !aiTextAuthorized ||
         (origin === "ai_media" && env.WHATSAPP_SECONDARY_AI_MEDIA_ENABLED !== "true") ||
         (origin === "followup" && env.WHATSAPP_SECONDARY_AI_MEDIA_ENABLED !== "true") ||
         (origin === "staff" && !templateRequest &&
           env.WHATSAPP_SECONDARY_STAFF_MEDIA_ENABLED !== "true") ||
         (origin === "staff_forward" &&
           env.WHATSAPP_SECONDARY_FORWARD_SEND_ENABLED !== "true") ||
         !["staff","staff_forward","ai_media","followup","marketing_followup"].includes(origin))) ||
      // Neither the existing follow-up sender nor an optional transport
      // callback may upload/dispatch media while sender media is disabled.
      (origin === "followup" && typeof dispatchTransport === "function" &&
        env.WHATSAPP_SECONDARY_AI_MEDIA_ENABLED !== "true") ||
      (templateRequest && (!["staff","marketing_followup"].includes(origin) ||
        env.WHATSAPP_SECONDARY_TEMPLATE_SEND_ENABLED !== "true" ||
        typeof dispatchTransport !== "function" ||
        (!direct && templateRequest.billingConfirmed !== true))) ||
      env.WHATSAPP_SECONDARY_OUTBOUND_TRANSPORT_ENABLED !== "true" ||
      (!direct && (!deliveryOnlyEnabled(env)&&env.WHATSAPP_SECONDARY_BILLING_RESERVATIONS_ENABLED !== "true")) ||
      env.WHATSAPP_SECONDARY_RECEIPT_STAGING_ENABLED !== "true" ||
      env.WHATSAPP_SECONDARY_POLICY_EVALUATION_ENABLED !== "true" ||
      (!direct && (!deliveryOnlyEnabled(env)&&env.WHATSAPP_SECONDARY_MANUAL_RECONCILIATION_ENABLED !== "true"))) {
    return preBlock("secondary_staff_send_disabled");
  }
  const cid = Number(contact?.id);
  const mid = Number(messageId);
  if (contact?.channel !== "whatsapp" ||
      !Number.isSafeInteger(cid) || cid <= 0 ||
      !Number.isSafeInteger(mid) || mid <= 0 ||
      typeof text !== "string" || !text.trim() ||
      text.trim().length > 4096 ||
      (replyToProviderMessageId != null &&
       !/^wamid\.[A-Za-z0-9._:+/=-]{1,450}$/.test(replyToProviderMessageId))) {
    return preBlock("secondary_staff_send_invalid_input");
  }
  // A forwarded staff row is not general staff sending authority. Verify its
  // persisted marker before any policy preview, billing reservation or Meta call.
  if (origin === "staff_forward") {
    try {
      const evidence = await database.query(
        "SELECT 1 FROM messages WHERE id=$1 AND contact_id=$2 AND is_forwarded=TRUE LIMIT 1",
        [mid, cid]
      );
      if (evidence.rows?.length !== 1) return preBlock("secondary_forward_message_not_verified");
    } catch {
      return preBlock("secondary_forward_message_not_verified");
    }
  }
  // Include paid automated marketing; staff templates never inherit AI restrictions.
  if (firstRecoveryMessageId != null) {
    if (!recoveryMenu || !Number.isSafeInteger(Number(firstRecoveryMessageId)) ||
        Number(firstRecoveryMessageId)>=mid) return preBlock("secondary_131060_recovery_menu_invalid");
    const stored=await database.query(
      `SELECT 1 FROM messages m JOIN whatsapp_131060_continuations q
        ON q.second_message_id=m.id AND q.contact_id=m.contact_id
        WHERE m.id=$1 AND m.contact_id=$2 AND m.role='assistant' AND m.sent_by_username IS NULL
          AND m.content=$3 AND m.whatsapp_interactive=$4::jsonb AND m.whatsapp_message_id IS NULL AND m.delivery_status='unknown'
          AND q.state='claimed' AND q.expires_at>NOW() AND q.first_message_id=$5
          AND q.inbound_message_id=$6 AND q.buttons=m.whatsapp_interactive->'buttons'`,
      [mid,cid,RECOVERY_SECOND_TEXT,JSON.stringify({type:"button",buttons:interactiveButtons}),Number(firstRecoveryMessageId),Number(anchorMessageId)]);
    if (stored.rows?.length!==1) return preBlock("secondary_131060_recovery_menu_invalid");
  }
  const automatedOrigin=["ai_reply","system_fallback","ai_media","followup","marketing_followup"].includes(origin);
  // Only ordinary AI text replies may use the expiring supervised test.
  // Media, templates, follow-ups and automated fallback messages must
  // continue to prove the genuine first-ad referral.
  // Broader AI reply audience never expands media, follow-up, or marketing.
  const allContactText = ["ai_reply","system_fallback"].includes(origin) &&
    env.WHATSAPP_SECONDARY_AI_REPLY_AUDIENCE === "all_contacts";
  const allContactAutomation = !allContactText &&
    automatedOrigin && env.WHATSAPP_SECONDARY_AUTOMATION_AUDIENCE === "all_contacts";
  // This exception is limited to an actual persisted, current standalone pricing
  // claim. Other AI media and follow-up jobs retain their configured audiences.
  const standaloneEligible=async()=>{
    if(standalonePricingReminder!==true || origin!=="ai_media" ||
       typeof dispatchTransport!=="function" || typeof preSendCheck!=="function" ||
       templateRequest || hasInteractive ||
       !/^Neutro\s+Sense\b/iu.test(String(clinicConfig.businessName||clinicConfig.clinicName||"")) ||
       clinicConfig.automatedFollowUp?.enabled!==true ||
       clinicConfig.automatedFollowUp?.triggerMode!=="all" ||
       env.NEUTRO_STANDALONE_PRICING_REMINDER_ENABLED!=="true" ||
       env.NEUTRO_STANDALONE_PRICING_SECONDARY_ENABLED!=="true")return false;
    const activation=Date.parse(env.NEUTRO_STANDALONE_PRICING_REMINDER_ACTIVATED_AT);
    const replyCutoff=Date.parse(env.WHATSAPP_SECONDARY_AI_REPLY_ALL_ACTIVATED_AT);
    if(!Number.isFinite(activation)||!Number.isFinite(replyCutoff))return false;
    const proof=await database.query(`
      SELECT 1 FROM messages outbound
      JOIN messages inbound ON inbound.id=outbound.pricing_reminder_anchor_id
        AND inbound.contact_id=outbound.contact_id AND inbound.role='user'
      JOIN contacts c ON c.id=outbound.contact_id
      WHERE outbound.id=$1 AND outbound.contact_id=$2 AND inbound.id=$3
        AND outbound.role='assistant' AND outbound.is_automated_follow_up=TRUE
        AND outbound.sent_by_username='Follow-up automation'
        AND outbound.automated_follow_up_step=4
        AND outbound.pricing_reminder_package_key IS NOT NULL
        AND outbound.delivery_status='unknown' AND outbound.whatsapp_message_id IS NULL
        AND c.mode='ai' AND c.takeover_by IS NULL
        AND c.whatsapp_opt_out_at IS NULL AND c.whatsapp_marketing_opt_out_at IS NULL
        AND inbound.source_created_at>NOW()-INTERVAL '23 hours 30 minutes'
        AND inbound.source_created_at<=NOW()
        AND inbound.created_at>=$4::timestamptz
        AND inbound.id=(SELECT latest.id FROM messages latest
          WHERE latest.contact_id=c.id AND latest.role='user'
          ORDER BY latest.created_at DESC,latest.id DESC LIMIT 1)
    `,[mid,cid,anchorMessageId,new Date(activation).toISOString()]);
    if(proof.rows?.length!==1)return false;
    // Reuse the existing all-contact automation gate, including its reply
    // rollout, legacy-staff ownership, sender binding and attention checks.
    const configured=Date.parse(env.WHATSAPP_SECONDARY_ALL_AUTOMATION_ACTIVATED_AT);
    const cutoff=Math.max(activation,replyCutoff,Number.isFinite(configured)?configured:0);
    const pricingEnv={...env,WHATSAPP_SECONDARY_AUTOMATION_AUDIENCE:"all_contacts",
      WHATSAPP_SECONDARY_ALL_AUTOMATION_ACTIVATED_AT:new Date(cutoff).toISOString()};
    return automationAudienceEligible(cid,{database,env:pricingEnv,
      inboundMessageId:anchorMessageId,outboundMessageId:mid});
  };
  const stillEligible=async()=>!automatedOrigin ||
    // One signed, sender-bound 131060 selection menu may be sent to an old
    // contact; no ordinary AI, media or follow-up receives this exception.
    (recoveryMenu && origin==="system_fallback" &&
      Number.isSafeInteger(Number(anchorMessageId)) && Number(anchorMessageId)>0 &&
      await canSend131060Recovery({
        contactId:cid,inboundMessageId:Number(anchorMessageId),
        ignoreOutboundMessageId:mid,firstRecoveryMessageId,database,env,
      })) ||
    (!recoveryMenu && (allContactText
      ? await replyAudienceEligible(cid,{
          database,env,
          ...(origin==="ai_reply" && anchorMessageId != null
            ? {inboundMessageId:anchorMessageId,
                allowReviewContinuation:contact.needs_attention===true &&
                  String(contact.attention_reason||"").startsWith("AI review requested:"),
                allowAutomaticFreshReply:true,outboundMessageId:mid} : {}),
        })
      : allContactAutomation
        ? await automationAudienceEligible(cid,{
            database,env,inboundMessageId:anchorMessageId,outboundMessageId:mid
          })
        : await audienceEligible(cid,{database,env})) ||
    (standalonePricingReminder===true && await standaloneEligible().catch(()=>false)) ||
    (origin==="ai_reply" && !dispatchTransport && !templateRequest &&
     await isSecondarySupervisedAiTextTestEligible(cid,{database,env,now:now()})));
  if (!await stillEligible())return preBlock("secondary_ads_only_contact_ineligible");

  if (typeof preSendCheck === "function" && await preSendCheck() !== true) {
    return { ...preBlock("secondary_send_cancelled"), cancelled: true };
  }
  const preview = async () => {
    const result = templateRequest
      ? await policyService.previewSecondaryTemplatePolicy(contact, {
          name: templateRequest.name,
          languageCode: templateRequest.languageCode,
          treatmentInterest: templateRequest.treatmentInterest || null,
          automatedMarketing: origin === "marketing_followup" && templateRequest.automatedMarketingApproved === true,
          database, env, now: now(), fetchImpl,
        })
      : await policyService.previewSecondaryFreeformPolicy(contact, {
          database, env, now: now(), purpose: "service",
        });
    if (templateRequest && result.policyAllowed === true) {
      const verified = result.template?.definition;
      if (!verified ||
          templateTools.templateSignature(templateTools.normalizeTemplate(verified))
            !== templateRequest.expectedSignature) {
        return { policyAllowed: false, code: "secondary_template_definition_changed" };
      }
    }
    return result;
  };
  const before = await preview();
  if (before.policyAllowed !== true) return preBlock(before.code || "secondary_staff_policy_blocked");

  let conversation, transport;
  try {
    conversation = await conversationRepo.senderForContact(cid, database);
    if (!conversation || String(conversation.conversation_id) !==
        String(before.row?.sender_conversation_id)) {
      // Preview does not return raw row to external callers. An exact
      // sender-specific identity is separately checked below and again by
      // the transport before Graph API use.
      const snapshot = await policyService.secondaryPolicySnapshot(contact, { database, env });
      if (!snapshot.row ||
          String(conversation?.conversation_id) !==
            String(snapshot.row.sender_conversation_id)) {
        return preBlock("secondary_staff_sender_mismatch");
      }
    }
    if (conversation?.sender_key !== env.WHATSAPP_SECONDARY_SENDER_KEY ||
        conversation?.sender_state !== "active" ||
        conversation?.meta_phone_number_id !== env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID ||
        conversation?.meta_account_id !== env.WHATSAPP_SECONDARY_WABA_ID ||
        conversation?.customer_wa_id !== contact.whatsapp_number) {
      return preBlock("secondary_staff_sender_mismatch");
    }
    const attached = await conversationRepo.attachMessageContext({
      messageId: mid, contactId: cid, conversationId: conversation.conversation_id,
    }, database);
    if (!attached || String(attached.conversation_id) !== String(conversation.conversation_id)) {
      return preBlock("secondary_staff_message_not_owned");
    }
    transport = await createTransport(contact, { database, env, fetchImpl });
  } catch {
    return preBlock("secondary_staff_sender_verification_failed");
  }

  const justBefore = direct?before:await preview();
  if (!direct && !await stillEligible())return preBlock("secondary_ads_only_contact_ineligible");
  if (justBefore.policyAllowed !== true) return preBlock(justBefore.code || "secondary_staff_policy_blocked");

  reservationStarted=true;
  let reserved = await reserveAttempt({
    contactId: cid, messageId: mid, origin,
    // Freeform service messages may be charged after Meta's monthly free
    // allowance. Operator acknowledgment is separate from a template's
    // individual staff review and must be captured in the durable attempt.
    billableAuthorized: Boolean(templateRequest) ||
      (deliveryOnlyEnabled(env)||env.WHATSAPP_SECONDARY_SERVICE_CHARGES_ACKNOWLEDGED === "true"),
    expectedTemplateSignature: templateRequest?.expectedSignature || null,
        freshAiInboundMessageId: origin === "ai_reply" && !dispatchTransport && !templateRequest && !hasInteractive
          ? anchorMessageId : null,
  }, { database, env });
  // A signed pricing receipt can arrive shortly after Meta accepts an
  // earlier message. In particular, AI text may be ready while the previous
  // AI media message is still awaiting its receipt. No reservation or provider
  // request exists for this NEXT message yet, so retry only the pre-provider
  // billing reservation, never a Meta send. Keep media's existing 3s bound;
  // AI text gets up to 6s, with policy, audience and cancellation rechecked
  // on each iteration. An unknown prior outcome must remain blocked.
  const waitingStaffMedia = (origin === "staff" || origin === "staff_forward") &&
    typeof dispatchTransport === "function";
  const waitingAutomatedText = (origin === "ai_reply" || origin === "system_fallback") &&
    typeof dispatchTransport !== "function" && templateRequest == null;
  // Follow-ups may wait only for the PRE-provider billing gate, never retry Meta.
  const waitingScheduledFollowup = origin === "followup" ||
    origin === "marketing_followup";
  if (!direct && (waitingStaffMedia || waitingAutomatedText || waitingScheduledFollowup) &&
      !reserved.reserved &&
      reserved.code === "secondary_billing_previous_send_unresolved") {
    const maxWaitChecks = (waitingAutomatedText || waitingScheduledFollowup) ? 8 : 4;
    for (let i = 0; i < maxWaitChecks; i++) {
      await waitForPriorSettlement(750);
      if (typeof preSendCheck === "function" && await preSendCheck() !== true) {
        return { ...preBlock("secondary_send_cancelled"), cancelled: true };
      }
      if (!await stillEligible()) return preBlock("secondary_ads_only_contact_ineligible");
      const currentPolicy = await preview();
      if (currentPolicy.policyAllowed !== true) {
        return preBlock(currentPolicy.code || "secondary_staff_policy_changed");
      }
      reserved = await reserveAttempt({
        contactId: cid, messageId: mid,
        billableAuthorized: Boolean(templateRequest) ||
          (deliveryOnlyEnabled(env)||env.WHATSAPP_SECONDARY_SERVICE_CHARGES_ACKNOWLEDGED === "true"),
        expectedTemplateSignature: templateRequest?.expectedSignature || null,
        freshAiInboundMessageId: origin === "ai_reply" && !dispatchTransport && !templateRequest && !hasInteractive
          ? anchorMessageId : null,
      }, { database, env });
      if (reserved.reserved || reserved.code !== "secondary_billing_previous_send_unresolved") break;
    }
  }
  if (!reserved.reserved || !reserved.reservationId) {
    return firstRecoveryMessageId!=null
      ? preBlock(reserved.code || "secondary_staff_billing_blocked")
      : block(reserved.code || "secondary_staff_billing_blocked");
  }
  // Freeze the exact destination used for both provider dispatch and later
  // billing receipts. An intervening customer webhook can change the contact's
  // most-recent address, but it must not rewrite a reserved destination.
  if (reserved.recipientAddress && transport.recipientAddress &&
      reserved.recipientAddress !== transport.recipientAddress) {
    await recordOutcome({
      reservationId: reserved.reservationId, definitivelyRejected: true,
    }, { database, env });
    return block("secondary_recipient_changed_before_provider");
  }
  // Once reserved, fail/timeout/connection errors cannot silently unlock it.
  // This prevents accidental second sends after an ambiguous Meta response.
  const markUnknown = async () => {
    await recordOutcome({
      reservationId: reserved.reservationId,
    }, { database, env }).catch(() => {});
  };
  // Only proven pre-message cancellations may settle a reservation as rejected.
  // Actual ambiguous provider sends retain their existing protective holds.
  const cancelProvenMarketingBeforeProvider = async (code) => {
    const outcome = await recordOutcome({
      reservationId: reserved.reservationId, definitivelyRejected: true,
    }, { database, env }).catch(() => null);
    if (outcome?.recorded === true && outcome.state === "rejected") {
      return { ...block(code), cancelled: true, preProviderCancelled: true };
    }
    await markUnknown();
    return { ...block(code), unknown: true, ambiguous: true };
  };
  let providerBoundaryReached=false;
  try {
    const fresh = direct?justBefore:await preview();
    if (typeof preSendCheck === "function" && await preSendCheck() !== true) {
      if (queuedOrigin || direct) {
        return cancelProvenMarketingBeforeProvider("secondary_send_cancelled_after_reservation");
      }
      await markUnknown();
      return { ...block("secondary_send_cancelled_after_reservation"),
        unknown: true, ambiguous: true };
    }
    if (fresh.policyAllowed !== true) {
      if (queuedOrigin || direct) {
        return cancelProvenMarketingBeforeProvider(fresh.code || "secondary_staff_policy_changed");
      }
      await markUnknown();
      return block(fresh.code || "secondary_staff_policy_changed");
    }
    const state = direct?null:await database.query(ALLOWED_RESERVATION_SQL, [
      env.WHATSAPP_SECONDARY_SENDER_KEY,
      env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID,
      env.WHATSAPP_SECONDARY_WABA_ID,
      reserved.reservationId, cid, mid,
    ]);
    if (!direct && state.rows?.length !== 1) {
      if (queuedOrigin || direct) return cancelProvenMarketingBeforeProvider("secondary_staff_reservation_unverified");
      await markUnknown();
      return block("secondary_staff_reservation_unverified");
    }
    if (!direct && !await stillEligible()) {
      if (queuedOrigin || direct) {
        return cancelProvenMarketingBeforeProvider("secondary_ads_only_contact_ineligible");
      }
      await markUnknown();
      return {...block("secondary_ads_only_contact_ineligible"),unknown:true,ambiguous:true};
    }
    // An app-originated staff echo can arrive during the final reservation
    // check. Recheck the sender-qualified cancellation epoch at the last
    // possible point before calling Meta. The consumed billing hold stays
    // unknown even when cancellation prevents the provider call.
    if (typeof preSendCheck === "function" && await preSendCheck() !== true) {
      if (queuedOrigin || direct) {
        return cancelProvenMarketingBeforeProvider("secondary_send_cancelled_before_provider");
      }
      await markUnknown();
      return {...block("secondary_send_cancelled_before_provider"),
        unknown:true, ambiguous:true};

    }

    // In direct mode guard each actual customer request, including callbacks
    // that upload media before sending. A callback cannot send twice.
    let customerRequestStarted=false;
    const actualTransport=direct?{...transport}:transport;
    if(direct)for(const method of ["sendText","sendInteractiveButtons","sendImageByUrl","sendMediaById","sendTemplatePayload"]){
      actualTransport[method]=async(...args)=>{
        if(customerRequestStarted)throw Error("Duplicate customer request");
        const finalPolicy=await preview();
        if(finalPolicy.policyAllowed!==true || !await stillEligible() || (typeof preSendCheck==="function" && !await preSendCheck()))return {success:false,definitivelyRejected:true,preProviderCancelled:true};
        const verified=await database.query(delivery.ALLOWED_DELIVERY_SQL,[env.WHATSAPP_SECONDARY_SENDER_KEY,env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID,env.WHATSAPP_SECONDARY_WABA_ID,reserved.reservationId,cid,mid]);
        if(verified.rows?.length!==1)return {success:false,definitivelyRejected:true,preProviderCancelled:true};
        if(customerRequestStarted)throw Error("Duplicate customer request");
        customerRequestStarted=true;
        return transport[method](...args);
      };
    }
    providerBoundaryReached=true;
    const send = (recoveryMenu || generalConsentMenu)
      ? await actualTransport.sendInteractiveButtons(text.trim(), interactiveButtons)
      : typeof dispatchTransport === "function"
        ? await dispatchTransport(actualTransport)
        : await actualTransport.sendText(text.trim(), { replyToProviderMessageId });
    if(direct && !customerRequestStarted)return cancelProvenMarketingBeforeProvider(send?.code || 'secondary_send_cancelled_before_provider');
    // A trusted callback may prove no /messages call occurred. Media
    // preparation and /media upload failures are not customer sends.
    // Only the listed markers and a durably rejected reservation authorize
    // cancellation; actual ambiguous provider outcomes remain held.
    if (origin === "ai_media" && typeof dispatchTransport === "function" &&
        ["secondary_ai_media_language_changed","secondary_ai_media_preparation_failed",
         "secondary_ai_media_preparation_retryable","secondary_ai_media_cancelled_before_provider"].includes(send?.code) &&
        send?.preProviderCancelled === true && send?.success === false &&
        !send?.wamid && send?.unknown !== true && send?.ambiguous !== true) {
      return cancelProvenMarketingBeforeProvider(send.code);
    }
    // The video/marketing callback may explicitly prove no customer send.
    if ((origin === "marketing_followup" || origin === "followup") &&
        typeof dispatchTransport === "function" &&
        send?.preProviderCancelled === true &&
        send?.success === false && !send?.wamid &&
        send?.unknown !== true && send?.ambiguous !== true) {
      return cancelProvenMarketingBeforeProvider(
        origin === "marketing_followup" ? "secondary_marketing_cancelled_before_meta" : "secondary_followup_cancelled_before_meta");
    }
    const accepted = send?.success === true && /^wamid\./.test(String(send.wamid || ""));
    if (!accepted) {
      // Only allowlisted scalar diagnostics. The transport's original body,
      // error text, access token, recipient and message content stay private.
      const safeKinds = new Set(["http_rejection", "invalid_json", "timeout",
        "network_error", "transport_exception", "http_success_without_wamid"]);
      const kind = safeKinds.has(send?.providerFailureKind)
        ? send.providerFailureKind : "unclassified_response";
      const status = Number(send?.providerStatus);
      const errorCode = Number(send?.providerErrorCode);
      console.warn("[Secondary WhatsApp provider outcome]", JSON.stringify({
        outboundMessageId: mid,
        origin: ["ai_reply", "staff", "system_fallback", "followup",
          "ai_media", "marketing_followup"].includes(origin) ? origin : "other",
        kind,
        ...(/^[A-Z0-9_]{2,45}$/.test(send?.providerNetworkCauseCode || "")
          ? { networkCauseCode: send.providerNetworkCauseCode } : {}),
        httpStatus: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
        metaErrorCode: Number.isInteger(errorCode) && errorCode > 0 ? errorCode : null,
        definitivelyRejected: send?.definitivelyRejected === true,
        ambiguous: send?.ambiguous === true,
      }));
    }
    const evidence = await recordOutcome({
      reservationId: reserved.reservationId,
      acceptedWamid: accepted ? send.wamid : null,
      definitivelyRejected: !accepted && send?.definitivelyRejected === true,
    }, { database, env });
    if (!evidence?.recorded) {
      // A provider may have accepted the message even though Neon could not
      // persist the billing transition; never advertise a safe retry.
      return {
        // A Meta WAMID is not proof the sender-specific billing ledger
        // committed. Do not tell the AI pipeline a completed send occurred.
        success: false, wamid: accepted ? send.wamid : null,
        unknown: true, ambiguous: true, retryable: false,
        code: direct?"secondary_staff_delivery_outcome_unverified":"secondary_staff_billing_outcome_unverified",
        error: "Provider outcome requires staff review; do not resend.",
      };
    }
    if (accepted) return { ...send, retryable:false, secondarySender:true };
    if (evidence.state === "rejected") return {
      ...send, success:false, wamid:null,
      unknown:false, ambiguous:false, retryable:false,
      code:"secondary_provider_definitively_rejected",
      error:"Meta rejected this message. Review the error before composing a new send.",
    };
    return { ...send, success: false, wamid: null,
      unknown: true, ambiguous: true, retryable: false,
      preProviderCancelled: undefined, cancelled: undefined,
      code: "secondary_staff_provider_outcome_unverified",
      error: "Delivery needs staff review; do not resend." };
  } catch {
    if ((queuedOrigin || direct) && !providerBoundaryReached) return cancelProvenMarketingBeforeProvider("secondary_pre_provider_preflight_exception");
    await markUnknown();
    return {
      success: false, wamid: null, unknown: true, ambiguous: true,
      retryable: false, code: "secondary_staff_unconfirmed",
      error: "Delivery outcome is unknown; do not resend without review.",
    };
  }
  } catch (err) {
    if (queuedOrigin && !reservationStarted)
      return preBlock("secondary_pre_provider_preflight_exception");
    throw err;
  }
}

module.exports = { sendSecondaryStaffText, ALLOWED_RESERVATION_SQL };
