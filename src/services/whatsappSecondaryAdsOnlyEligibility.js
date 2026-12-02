"use strict";

// The legacy ads-only rule still protects media, follow-ups and marketing.
// Under a SEPARATE explicit rollout setting, conversational text AI may reply
// to any secondary-number contact who sends a new inbound after activation.
// Staff ownership, opt-outs, provider-bound sender and billing checks remain.
// Neither setting grants permission to replay earlier customer messages.
const { pool } = require("../db/db");
const { is131060RecoveryAssistantSql } = require("../utils/whatsapp131060RecoverySql");
const {reviewedDeliveryAttentionSql}=require("../utils/whatsappSecondaryReviewedUnknownSend");
const {deliveryOnlyEnabled,deliveryOnlyAttentionSql}=require("../utils/whatsappSecondaryDeliveryOnly");
const {secondaryLegacyStaffCutoff,secondaryLegacyStaffAudienceSql} =
  require("./whatsappSecondaryLegacyStaffPolicy");

function originalAdsOnlyCutoff(env = process.env) {
  const raw = String(env.WHATSAPP_SECONDARY_ADS_ONLY_ACTIVATED_AT || "");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(raw)) return null;
  const parsed = new Date(raw);
  return Number.isFinite(parsed.getTime()) && parsed.getTime() > 0
    ? parsed.toISOString() : null;
}
function adsOnlyActivation(env = process.env) {
  return env.WHATSAPP_SECONDARY_AUTOMATION_AUDIENCE === "ads_only"
    ? originalAdsOnlyCutoff(env) : null;
}

// contactSql must be a trusted server-authored SQL alias. cutoffSql is a bound
// timestamp parameter, never a caller-provided SQL literal.
function adsOnlyEligibleSql(contactSql = "c", cutoffSql = "$2") {
  return `EXISTS (
    SELECT 1
    FROM whatsapp_sender_accounts ads_sa
    JOIN whatsapp_sender_conversations ads_sc
      ON ads_sc.sender_id=ads_sa.id
     AND ads_sc.contact_id=${contactSql}.id
     AND ads_sc.state='bound'
     AND ads_sc.customer_wa_id=${contactSql}.whatsapp_number
    JOIN messages ads_first
      ON ads_first.contact_id=${contactSql}.id
     AND ads_first.role='user'
     AND ads_first.whatsapp_message_id IS NOT NULL
    JOIN whatsapp_sender_message_context ads_context
      ON ads_context.message_id=ads_first.id
     AND ads_context.conversation_id=ads_sc.id
    JOIN whatsapp_free_entry_referrals ads_ref
      ON ads_ref.origin_message_id=ads_first.id
     AND ads_ref.contact_id=${contactSql}.id
     AND ads_ref.source_type='ad'
     AND (NULLIF(BTRIM(ads_ref.ctwa_clid),'') IS NOT NULL
          OR NULLIF(BTRIM(ads_ref.meta_ad_id),'') IS NOT NULL)
    WHERE ads_sa.id=${contactSql}.whatsapp_sender_id
      AND ads_sa.sender_key='neutro_secondary'
      AND ads_sa.state='active'
      AND ${contactSql}.channel='whatsapp'
      AND (
        (${contactSql}.created_at >= ${cutoffSql}::timestamptz
         AND ${contactSql}.whatsapp_coexistence_imported_at IS NULL)
        OR EXISTS (
          -- A contact-only sync is not proof of a prior conversation, but
          -- cannot be auto-cleared: six-month import omits older conversations.
          -- Only an explicit review of BOTH sender histories can
          -- authorize future inbound AI on a verified first ad.
          SELECT 1 FROM whatsapp_secondary_ad_eligibility_reviews ads_review
          WHERE ads_review.contact_id=${contactSql}.id
            AND ads_review.origin_message_id=ads_first.id
            AND ads_review.decision='no_prior_conversation_verified'
            AND ads_review.secondary_app_history_checked=TRUE
            AND ads_review.primary_history_checked=TRUE
            AND ads_review.reviewed_at >= ads_first.created_at
        )
      )
      -- Only genuinely new Neutro patients may enter secondary AI.
      -- Look up older primary contacts by indexed E.164 or legacy local 01x.
      -- Never modify those contacts or their existing conversations.
      AND NOT EXISTS (
        SELECT 1 FROM contacts earlier_clinic_contact
        WHERE earlier_clinic_contact.id <> ${contactSql}.id
          AND earlier_clinic_contact.channel='whatsapp'
          AND (
            earlier_clinic_contact.created_at < ads_first.created_at
            OR EXISTS (
              -- A primary chat imported later can still have occurred before
              -- the secondary ad. Honor original provider timestamps.
              SELECT 1 FROM messages earlier_primary_message
              WHERE earlier_primary_message.contact_id=earlier_clinic_contact.id
                AND earlier_primary_message.role IN ('user','assistant')
                AND COALESCE(earlier_primary_message.source_created_at,
                             earlier_primary_message.created_at)
                    < ads_first.source_created_at
            )
          )
          AND earlier_clinic_contact.whatsapp_number IN (
            ${contactSql}.whatsapp_number,
            CASE WHEN ${contactSql}.whatsapp_number ~ '^601[0-9]{8,9}$'
              THEN '0' || SUBSTRING(${contactSql}.whatsapp_number FROM 3)
              ELSE NULL END
          )
          AND (
            earlier_clinic_contact.whatsapp_sender_id IS NULL
            OR EXISTS (
              SELECT 1 FROM whatsapp_sender_accounts primary_sender
              WHERE primary_sender.id=earlier_clinic_contact.whatsapp_sender_id
                AND primary_sender.sender_key='neutro'
            )
          )
      )
      AND ads_first.created_at >= ${cutoffSql}::timestamptz
      AND ads_first.source_created_at IS NOT NULL
      AND ads_first.source_created_at >= ${cutoffSql}::timestamptz
      AND (
        NOT EXISTS (
          SELECT 1 FROM messages ads_prior
          WHERE ads_prior.contact_id=${contactSql}.id
            AND (ads_prior.created_at, ads_prior.id)
                < (ads_first.created_at, ads_first.id)
        )
        OR EXISTS (
          -- This compact provider-verified proof survives the normal 24-hour
          -- pruning of inbound_processing_jobs. A real prior conversation
          -- can never become an eligible first ad because creation required
          -- exactly one 131060 placeholder before the first readable ad.
          SELECT 1 FROM whatsapp_secondary_131060_first_ads verified_first
          JOIN messages unavailable_first
            ON unavailable_first.id=verified_first.unavailable_message_id
           AND unavailable_first.contact_id=${contactSql}.id
          JOIN whatsapp_sender_message_context first_ctx
            ON first_ctx.message_id=unavailable_first.id
           AND first_ctx.conversation_id=ads_sc.id
          WHERE verified_first.contact_id=${contactSql}.id
            AND verified_first.sender_id=ads_sa.id
            AND verified_first.first_ad_message_id=ads_first.id
            AND verified_first.meta_ad_id=ads_ref.meta_ad_id
            AND unavailable_first.created_at>=${cutoffSql}::timestamptz
            AND unavailable_first.source_created_at>=${cutoffSql}::timestamptz
            AND NOT EXISTS (
              SELECT 1 FROM messages other_prior
              WHERE other_prior.contact_id=${contactSql}.id
                AND (other_prior.created_at,other_prior.id)
                    < (ads_first.created_at,ads_first.id)
                AND other_prior.id<>unavailable_first.id
                AND NOT ${is131060RecoveryAssistantSql("other_prior","unavailable_first")}
            )
        )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM whatsapp_sender_coexistence_history_messages ads_import
        JOIN messages ads_old ON ads_old.id=ads_import.message_id
        WHERE ads_old.contact_id=${contactSql}.id
      )
  )`;
}

// A reviewed, pre-activation contact must not suddenly receive a delayed
// 2h/6h/20h/48h+ reminder for the unanswered ad sent BEFORE staff reviewed it.
// Follow-up anchors on later customer messages can proceed under normal
// consent, billing, mode and treatment rules.
function reviewedContactFollowupGuardSql(contactSql = "c", anchorSql = "inbound") {
  return `NOT EXISTS (
    SELECT 1 FROM whatsapp_secondary_ad_eligibility_reviews reviewed
    WHERE reviewed.contact_id=${contactSql}.id
      AND reviewed.decision='no_prior_conversation_verified'
      AND ${anchorSql}.created_at <= reviewed.reviewed_at
  )`;
}

async function isSecondaryAdsOnlyEligible(contactId, {
  database = pool, env = process.env, throwOnUnavailable = false,
} = {}) {
  const cutoff = adsOnlyActivation(env);
  const id = Number(contactId);
  // The same operational gates as Inbox batching: secondary AI OFF means
  // no per-message audience queries, including during inbound preparation,
  // lead scoring, Telegram filtering and media enqueue checks.
  if (!cutoff || !Number.isSafeInteger(id) || id <= 0 ||
      env.WHATSAPP_SECONDARY_SENDER_KEY !== "neutro_secondary" ||
      env.WHATSAPP_PAID_SECONDARY_AUTOMATION_MODE_ENABLED !== "true" ||
      env.WHATSAPP_SECONDARY_AI_SEND_ENABLED !== "true") return false;
  try {
    const result = await database.query(
      `SELECT ${adsOnlyEligibleSql("c", "$2")} AS eligible
       FROM contacts c WHERE c.id=$1 AND c.channel='whatsapp'`,
      [id, cutoff]
    );
    return result.rows?.length === 1 && result.rows[0].eligible === true;
  } catch (err) {
    console.error("[secondary ads-only] Eligibility unavailable; automation blocked:", err?.message);
    if(throwOnUnavailable)throw require("./aiReplyCancellationService").deferredReplyError("AI_REPLY_ELIGIBILITY_UNAVAILABLE");
    return false;
  }
}


async function eligibleSecondaryAdsOnlyContactIds(ids, {
  database=pool,env=process.env,
}={}) {
  const result=new Set();
  const cutoff=adsOnlyActivation(env);
  if (!cutoff || env.WHATSAPP_SECONDARY_SENDER_KEY!=="neutro_secondary" ||
      // Nothing to query on each Inbox refresh while secondary AI is OFF.
      env.WHATSAPP_PAID_SECONDARY_AUTOMATION_MODE_ENABLED!=="true" ||
      env.WHATSAPP_SECONDARY_AI_SEND_ENABLED!=="true" ||
      !Array.isArray(ids) || ids.length===0)return result;
  const valid=[...new Set(ids.map(Number).filter(n=>Number.isSafeInteger(n)&&n>0))];
  if (!valid.length)return result;
  try {
    // Drive the list from ad referrals, not thousands of imported contacts.
    // One indexed batch query per Inbox refresh, never one per conversation.
    const rows=await database.query(
      `SELECT DISTINCT c.id
       FROM whatsapp_free_entry_referrals ads_candidate
       JOIN contacts c ON c.id=ads_candidate.contact_id
       WHERE c.id=ANY($1::integer[])
         AND ads_candidate.recorded_at >= $2::timestamptz
         AND ${adsOnlyEligibleSql("c","$2")}`,
      [valid,cutoff]
    );
    for(const row of rows.rows||[])result.add(Number(row.id));
  }catch(err){
    console.error("[secondary ads-only] Inbox eligibility unavailable:",err?.message);
  }
  return result;
}

/**
 * Neutro may allow conversational AI replies to all contacts on its secondary
 * number WITHOUT enlarging its separately approved ads-only follow-up audience.
 * This is a separately opted-in setting with a UTC switch-on time, so pre-
 * activation webhook work cannot become a retroactive AI reply.
 */
function secondaryAllContactReplyActivation(env = process.env) {
  if (env.WHATSAPP_SECONDARY_AI_REPLY_AUDIENCE !== "all_contacts" ||
      env.WHATSAPP_SECONDARY_SENDER_KEY !== "neutro_secondary" ||
      env.WHATSAPP_PAID_SECONDARY_AUTOMATION_MODE_ENABLED !== "true" ||
      env.WHATSAPP_SECONDARY_AI_SEND_ENABLED !== "true") return null;
  // A misconfigured staff-mode rollout must fail closed, not accidentally
  // re-enable the broad old-contact audience.
  if(env.WHATSAPP_SECONDARY_LEGACY_STAFF_MODE_ENABLED==="true" &&
     !secondaryLegacyStaffCutoff(env))return null;
  const raw = String(env.WHATSAPP_SECONDARY_AI_REPLY_ALL_ACTIVATED_AT || "");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(raw)) return null;
  const d = new Date(raw);
  return Number.isFinite(d.getTime()) && d.getTime() > 0 ? d.toISOString() : null;
}


/**
 * Only the known Meta 131060 informational review may coexist with a new
 * ordinary AI reply. Never clear the staff review or bypass clinical/safety
 * reviews, booking holds, manual ownership or opt-outs. This is used by both
 * the per-message and Inbox ownership checks, not by marketing/follow-ups.
 */
function verified131060InformationReviewSql(alias = "c") {
  if (!/^[a-z][a-z0-9_]*$/i.test(alias)) throw new Error("Invalid contact SQL alias");
  return `(
    ${alias}.mode='ai'
    AND ${alias}.needs_attention IS TRUE
    AND ${alias}.attention_reason LIKE 'AI review requested:%'
    AND EXISTS (
      SELECT 1 FROM ai_review_items unavailable_review
      WHERE unavailable_review.contact_id=${alias}.id
        AND unavailable_review.status='pending'
        AND unavailable_review.category='information'
        AND unavailable_review.summary LIKE 'WhatsApp message unavailable (Meta 131060)%'
    )
    AND NOT EXISTS (
      SELECT 1 FROM ai_review_items other_review
      WHERE other_review.contact_id=${alias}.id
        AND other_review.status='pending'
        AND (
          other_review.category IS DISTINCT FROM 'information'
          OR other_review.summary NOT LIKE 'WhatsApp message unavailable (Meta 131060)%'
        )
    )
  )`;
}

// Unlike the text reply rule below, secondary media and follow-ups must NEVER
// gain the Booking ready exception. This narrow path preserves all downstream
// appointment, opt-in, window, staff and billing checks.
function secondaryAutomationAttentionAllowedSql(alias = "c", anchorSql = null, {outboundMessageSql=null,env=process.env,allowMediaQueueWait=false}={}) {
  return `(${alias}.needs_attention=FALSE
    OR ${verified131060InformationReviewSql(alias)}
    OR ${deliveryOnlyAttentionSql(alias,env)}
    OR ${deliveryOnlyEnabled(env)?"FALSE":reviewedDeliveryAttentionSql(alias,env,anchorSql,{outboundMessageSql,allowMediaQueueWait})})`;
}
// A prior outbound AI text can be rejected BEFORE any Meta call because the
// preceding accepted send is still awaiting a signed billing receipt. Once
// that contact's gate is idle again, allow only a NEW inbound AI reply to
// proceed. Preserve the visible delivery-attention banner for staff, and do
// not waive clinical, booking, marketing, consent, or sender checks.
function secondaryResolvedTransientDeliveryAttentionSql(alias = "c", outboundMessageSql=null) {
  if (!/^[a-z][a-z0-9_]*$/i.test(alias)) throw new Error("Invalid contact SQL alias");
  if(outboundMessageSql!==null && !/^\$[1-9][0-9]*$/.test(outboundMessageSql))
    throw new Error("Invalid outbound message SQL");
  const reservedCheck=outboundMessageSql===null ? "FALSE" : "cleared_gate.message_id="+outboundMessageSql;
  return `(
    ${alias}.mode='ai'
    AND ${alias}.needs_attention IS TRUE
    AND ${alias}.takeover_by IS NULL
    AND ${alias}.whatsapp_opt_out_at IS NULL
    AND ${alias}.attention_reason IN (
      'Delivery failed: The previous WhatsApp message is still being confirmed. Check its delivery before another send.',
      'Delivery failed: An earlier WhatsApp send is unconfirmed. Ask an administrator to review non-delivery and billing before composing a new message.'
    )
    AND EXISTS (
      SELECT 1 FROM messages failed_text
      WHERE failed_text.id=${alias}.delivery_attention_message_id
        AND failed_text.contact_id=${alias}.id
        AND failed_text.role='assistant'
        AND failed_text.delivery_status='failed'
        AND failed_text.whatsapp_message_id IS NULL
        AND failed_text.whatsapp_accepted_at IS NULL
        AND ${alias}.attention_reason='Delivery failed: ' || failed_text.delivery_error
        AND NOT EXISTS (
          SELECT 1 FROM outbound_message_evidence evidence
          WHERE evidence.message_id=failed_text.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM whatsapp_sender_billing_attempts failed_attempt
          WHERE failed_attempt.contact_id=${alias}.id
            AND failed_attempt.message_id=failed_text.id
        )
    )
    AND EXISTS (
      SELECT 1 FROM whatsapp_sender_billing_gates cleared_gate
      WHERE cleared_gate.sender_id=${alias}.whatsapp_sender_id
        AND cleared_gate.owner_contact_id=${alias}.id
        AND (cleared_gate.state='idle' OR (
          cleared_gate.state='reserved' AND ${reservedCheck} AND EXISTS (
            SELECT 1 FROM whatsapp_sender_billing_attempts next_attempt
            JOIN messages next_draft ON next_draft.id=next_attempt.message_id
              AND next_draft.contact_id=next_attempt.contact_id
            WHERE next_attempt.reservation_id=cleared_gate.reservation_id
              AND next_attempt.sender_id=cleared_gate.sender_id
              AND next_attempt.contact_id=${alias}.id
              AND next_attempt.message_id=cleared_gate.message_id
              AND next_attempt.state='reserved'
              AND next_draft.role='assistant'
              AND next_draft.id<>${alias}.delivery_attention_message_id
              AND next_draft.whatsapp_message_id IS NULL
            )
          )
        )
    )
    -- An idle gate alone cannot authorize recovery while an older unknown
    -- reservation still lacks a recorded review or a new-send audit.
    AND NOT EXISTS (
      SELECT 1 FROM whatsapp_sender_billing_attempts unresolved
      WHERE unresolved.sender_id=${alias}.whatsapp_sender_id
        AND unresolved.contact_id=${alias}.id
        AND unresolved.state='unknown'
        AND NOT EXISTS (
          SELECT 1 FROM whatsapp_sender_unknown_gate_new_sends reviewed
          WHERE reviewed.old_reservation_id=unresolved.reservation_id
            AND reviewed.sender_id=unresolved.sender_id
            AND reviewed.contact_id=unresolved.contact_id
            AND reviewed.old_message_id=unresolved.message_id
        )
        AND NOT EXISTS (
          SELECT 1 FROM whatsapp_sender_unknown_hold_releases released
          WHERE released.reservation_id=unresolved.reservation_id
            AND released.sender_id=unresolved.sender_id
            AND released.contact_id=unresolved.contact_id
            AND released.message_id=unresolved.message_id
            AND released.old_message_retry_prohibited=TRUE
        )
    )
    AND NOT EXISTS (
      SELECT 1 FROM whatsapp_sender_billing_alarms unresolved_alarm
      WHERE unresolved_alarm.sender_id=${alias}.whatsapp_sender_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM ai_review_items pending_review
      WHERE pending_review.contact_id=${alias}.id
        AND pending_review.status='pending'
    )
  )`;
}

// A fresh sender-verified customer turn can continue past an older linked
// delivery alert. Preserve the existing no-review inbound-media permission,
// but only readable text may additionally coexist with an information review.
// No outbound media job, template, historical replay or old send is authorized.
function freshDirectReplyDeliveryAttentionSql(alias, inboundMessageSql, env, allowAutomaticFreshReply=false){
  if(!deliveryOnlyEnabled(env) || !/^\$[1-9][0-9]*$/.test(inboundMessageSql||""))return "FALSE";
  return `(
    ${alias}.mode='ai' AND ${alias}.takeover_by IS NULL
    AND ${alias}.needs_attention IS TRUE AND ${alias}.whatsapp_opt_out_at IS NULL
    AND (${alias}.attention_reason LIKE 'Delivery failed:%'
      OR ${alias}.attention_reason LIKE 'Delivery unconfirmed:%')
    AND NOT EXISTS (SELECT 1 FROM ai_review_items pending
      WHERE pending.contact_id=${alias}.id AND pending.status='pending'
        AND pending.category IS DISTINCT FROM 'information')
    AND EXISTS (
      SELECT 1 FROM messages fresh
      JOIN messages prior ON prior.id=${alias}.delivery_attention_message_id
        AND prior.contact_id=fresh.contact_id AND prior.role='assistant'
      JOIN whatsapp_sender_message_context fresh_ctx ON fresh_ctx.message_id=fresh.id
      JOIN whatsapp_sender_conversations fresh_conv ON fresh_conv.id=fresh_ctx.conversation_id
        AND fresh_conv.sender_id=${alias}.whatsapp_sender_id
        AND fresh_conv.contact_id=${alias}.id AND fresh_conv.state='bound'
        AND fresh_conv.customer_wa_id=${alias}.whatsapp_number
      WHERE fresh.id=${inboundMessageSql} AND fresh.contact_id=${alias}.id
        AND fresh.role='user' AND fresh.whatsapp_message_id LIKE 'wamid.%'
        AND fresh.source_created_at>NOW()-INTERVAL '24 hours'
        AND fresh.source_created_at<=NOW()
        AND (
          NOT EXISTS (SELECT 1 FROM ai_review_items any_pending
            WHERE any_pending.contact_id=${alias}.id AND any_pending.status='pending')
          OR (${allowAutomaticFreshReply ? "TRUE" : "FALSE"}
            AND fresh.media_mime_type IS NULL AND fresh.media_url IS NULL)
        )
        AND NULLIF(BTRIM(fresh.content),'') IS NOT NULL
        AND fresh.content NOT LIKE '📎 [%'
        AND fresh.is_forwarded IS DISTINCT FROM TRUE
        AND fresh.whatsapp_customer_mutation IS NULL
        AND (fresh.created_at,fresh.id)>(prior.created_at,prior.id)
        AND fresh.source_created_at>=prior.created_at - INTERVAL '1 second'
        AND prior.delivery_status IN ('failed','unknown','cancelled')
        AND NOT EXISTS (SELECT 1 FROM messages newer
          WHERE newer.contact_id=fresh.contact_id AND newer.role='user'
            AND (newer.created_at,newer.id)>(fresh.created_at,fresh.id))
        AND NOT EXISTS (SELECT 1 FROM whatsapp_sender_coexistence_history_messages historical
          WHERE historical.sender_id=fresh_conv.sender_id AND historical.message_id=fresh.id)
    )
  )`;
}

function secondaryReplyAttentionAllowedSql(alias = "c", { allowReviewContinuation = false, allowAutomaticFreshReply = false, inboundMessageSql = null, env = process.env, outboundMessageSql = null } = {}) {
  if (!/^[a-z][a-z0-9_]*$/i.test(alias)) throw new Error("Invalid contact SQL alias");
  return `(
    ${alias}.needs_attention IS NOT TRUE
    OR (
      ${alias}.attention_reason LIKE 'Booking ready:%'
      AND NOT EXISTS (
        SELECT 1 FROM ai_review_items booking_review
        WHERE booking_review.contact_id=${alias}.id
          AND booking_review.status='pending'
          AND booking_review.category <> 'information'
      )
    )
    OR ${verified131060InformationReviewSql(alias)}
    -- Anchorless ownership indicators retain their existing display semantics.
    -- A real anchored reply must not bypass the fresh-inbound proof.
    OR ${inboundMessageSql == null ? deliveryOnlyAttentionSql(alias,env) : "FALSE"}
    OR ${freshDirectReplyDeliveryAttentionSql(alias,inboundMessageSql,env,allowAutomaticFreshReply)}
    OR ${deliveryOnlyEnabled(env)?"FALSE":secondaryResolvedTransientDeliveryAttentionSql(alias,outboundMessageSql)}
    OR ${deliveryOnlyEnabled(env)?"FALSE":reviewedDeliveryAttentionSql(alias,env,inboundMessageSql,{allowInboxAiReview:allowAutomaticFreshReply,allowAutomaticFreshReply,outboundMessageSql})}
    ${allowReviewContinuation ? `OR (
      ${alias}.mode='ai'
      AND ${alias}.needs_attention IS TRUE
      AND ${alias}.attention_reason LIKE 'AI review requested:%'
      AND EXISTS (
        SELECT 1 FROM ai_review_items live_review
        WHERE live_review.contact_id=${alias}.id
          AND live_review.status='pending'
      )
    )` : ""}
  )`;
}

// Only use this for replies to incoming customer messages. It deliberately
// does NOT replace the ads-only SQL for follow-ups, marketing, or media jobs.
async function isSecondaryAiReplyEligible(contactId, {
  database = pool, env = process.env, inboundMessageId = null, outboundMessageId = null,
  allowReviewContinuation = false, allowAutomaticFreshReply = false, throwOnUnavailable = false,
} = {}) {
  if (env.WHATSAPP_SECONDARY_AI_REPLY_AUDIENCE !== "all_contacts")
    return isSecondaryAdsOnlyEligible(contactId, { database, env, throwOnUnavailable });
  const cutoff = secondaryAllContactReplyActivation(env);
  const id = Number(contactId);
  const mid = inboundMessageId == null ? null : Number(inboundMessageId);
  const outbound = outboundMessageId == null ? null : Number(outboundMessageId);
  if (!cutoff || !Number.isSafeInteger(id) || id <= 0 ||
      (mid != null && (!Number.isSafeInteger(mid) || mid <= 0)) ||
      (outbound != null && (mid == null || !Number.isSafeInteger(outbound) || outbound <= 0)) ||
      !env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID || !env.WHATSAPP_SECONDARY_WABA_ID)
    return false;
  // Delivery-only attention checks do not reference the optional legacy
  // reservation parameter. Bind it only when that SQL is actually present.
  const legacyOutbound = outbound != null && !deliveryOnlyEnabled(env);
  try {
    const legacyAudience=secondaryLegacyStaffAudienceSql("c",mid==null?null:"inbound",env);
    const proof = mid == null ? "" : `
      AND EXISTS (
        SELECT 1 FROM messages inbound
        JOIN whatsapp_sender_message_context mc
          ON mc.message_id=inbound.id AND mc.conversation_id=sc.id
        WHERE inbound.id=$5
          AND inbound.contact_id=c.id
          AND inbound.role='user'
          AND inbound.whatsapp_message_id IS NOT NULL
          AND inbound.created_at >= $4::timestamptz
          AND inbound.source_created_at >= $4::timestamptz
          AND ${legacyAudience}
      )`;
    const result = await database.query(
      `SELECT EXISTS (
         SELECT 1
         FROM contacts c
         JOIN whatsapp_sender_accounts sa ON sa.id=c.whatsapp_sender_id
         JOIN whatsapp_sender_conversations sc
           ON sc.sender_id=sa.id AND sc.contact_id=c.id
          AND sc.state='bound' AND sc.customer_wa_id=c.whatsapp_number
         WHERE c.id=$1 AND c.channel='whatsapp'
           AND sa.sender_key='neutro_secondary' AND sa.state='active'
           AND sa.meta_phone_number_id=$2 AND sa.meta_account_id=$3
           AND c.mode='ai' AND ${secondaryReplyAttentionAllowedSql("c", {
             allowReviewContinuation: allowReviewContinuation === true && mid != null,
              allowAutomaticFreshReply: allowAutomaticFreshReply === true && mid != null,
              inboundMessageSql: mid != null ? "$5" : null, env,
              outboundMessageSql: legacyOutbound ? "$6" : null,
           })}
           AND c.whatsapp_opt_out_at IS NULL
           ${mid==null ? "AND "+legacyAudience : ""}
           ${proof}
       ) AS eligible`,
      mid == null ? [id,env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID,
        env.WHATSAPP_SECONDARY_WABA_ID] :
        [id,env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID,
          env.WHATSAPP_SECONDARY_WABA_ID,cutoff,mid,...(legacyOutbound ? [outbound] : [])]
    );
    return result.rows?.[0]?.eligible === true;
  } catch (err) {
    console.error("[secondary all-contact reply] Eligibility failed closed:", err?.message);
    if(throwOnUnavailable)throw require("./aiReplyCancellationService").deferredReplyError("AI_REPLY_ELIGIBILITY_UNAVAILABLE");
    return false;
  }
}

// The Inbox needs one batched query, not one DB round trip per contact.
// This is an AI-ownership indicator, not permission to replay old messages.
async function eligibleSecondaryAiReplyContactIds(ids, {
  database = pool, env = process.env,
} = {}) {
  if (env.WHATSAPP_SECONDARY_AI_REPLY_AUDIENCE !== "all_contacts")
    return eligibleSecondaryAdsOnlyContactIds(ids, {database,env});
  const result = new Set();
  if (!secondaryAllContactReplyActivation(env) || !Array.isArray(ids)) return result;
  const valid = [...new Set(ids.map(Number).filter(n => Number.isSafeInteger(n) && n > 0))];
  if (!valid.length || !env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID ||
      !env.WHATSAPP_SECONDARY_WABA_ID) return result;
  try {
    const rows = await database.query(
      `SELECT c.id FROM contacts c
       JOIN whatsapp_sender_accounts sa ON sa.id=c.whatsapp_sender_id
       JOIN whatsapp_sender_conversations sc
         ON sc.sender_id=sa.id AND sc.contact_id=c.id
        AND sc.state='bound' AND sc.customer_wa_id=c.whatsapp_number
       WHERE c.id=ANY($1::integer[]) AND c.channel='whatsapp'
         AND sa.sender_key='neutro_secondary' AND sa.state='active'
         AND sa.meta_phone_number_id=$2 AND sa.meta_account_id=$3
         AND c.mode='ai' AND ${secondaryReplyAttentionAllowedSql("c",{env})}
         AND c.whatsapp_opt_out_at IS NULL
         AND ${secondaryLegacyStaffAudienceSql("c",null,env)}`,
      [valid,env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID,
        env.WHATSAPP_SECONDARY_WABA_ID]
    );
    for (const row of rows.rows || []) result.add(Number(row.id));
  } catch (err) {
    console.error("[secondary all-contact reply] Inbox eligibility failed closed:", err?.message);
  }
  return result;
}


/**
 * A distinct cutover for secondary automatic media and follow-ups.
 * It never backfills a previously received message and is intentionally
 * later than, or equal to, the conversational AI reply cutover.
 */
function secondaryAutomationActivation(env = process.env) {
  if (env.WHATSAPP_SECONDARY_AUTOMATION_AUDIENCE === "ads_only")
    return adsOnlyActivation(env);
  if (env.WHATSAPP_SECONDARY_AUTOMATION_AUDIENCE !== "all_contacts")
    return null;
  const replyCutoff = secondaryAllContactReplyActivation(env);
  if (!originalAdsOnlyCutoff(env)) return null;
  const raw = String(env.WHATSAPP_SECONDARY_ALL_AUTOMATION_ACTIVATED_AT || "");
  if (!replyCutoff ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(raw))
    return null;
  const cutoff = new Date(raw);
  if (!Number.isFinite(cutoff.getTime()) ||
      cutoff.getTime() < new Date(replyCutoff).getTime()) return null;
  return cutoff.toISOString();
}

// The *anchor inbound* is mandatory for non-ad automation. No imported,
// echo-only, unbound, or pre-cutover message can create a fresh marketing
// campaign, result-media job or reminder. Legacy ads-only rules remain intact.
// audienceSql is a bound SQL parameter, never an untrusted SQL string.
function secondaryAutomationEligibleSql(
  contactSql = "c", cutoffSql = "$6", anchorSql = "inbound",
  audienceSql = "$7", legacyCutoffSql = "$8", policyEnv = process.env
) {
  return `(
    (${audienceSql}::text='ads_only'
      AND ${adsOnlyEligibleSql(contactSql,cutoffSql)})
    OR
    (${audienceSql}::text='all_contacts'
      AND ${secondaryLegacyStaffAudienceSql(contactSql,anchorSql,policyEnv)}
      AND (${adsOnlyEligibleSql(contactSql,legacyCutoffSql)}
      OR (
      ${contactSql}.channel='whatsapp'
      AND ${anchorSql}.role='user'
      AND ${anchorSql}.whatsapp_message_id IS NOT NULL
      AND ${anchorSql}.source_created_at IS NOT NULL
      AND ${anchorSql}.source_created_at >= ${cutoffSql}::timestamptz
      AND ${anchorSql}.created_at >= ${cutoffSql}::timestamptz
      AND EXISTS (
        SELECT 1 FROM whatsapp_sender_accounts verified_sa
        JOIN whatsapp_sender_conversations verified_sc
          ON verified_sc.sender_id=verified_sa.id
         AND verified_sc.contact_id=${contactSql}.id
         AND verified_sc.customer_wa_id=${contactSql}.whatsapp_number
         AND verified_sc.state='bound'
        JOIN whatsapp_sender_message_context verified_context
          ON verified_context.conversation_id=verified_sc.id
         AND verified_context.message_id=${anchorSql}.id
        WHERE verified_sa.id=${contactSql}.whatsapp_sender_id
          AND verified_sa.sender_key='neutro_secondary'
          AND verified_sa.state='active'
      )
      AND NOT EXISTS(
        SELECT 1 FROM whatsapp_sender_coexistence_history_messages old_sync
        WHERE old_sync.message_id=${anchorSql}.id
      )
      ))
    )
  )`;
}

async function isSecondaryAutomationEligible(contactId, {
  database = pool, env = process.env, inboundMessageId, outboundMessageId=null, allowMediaQueueWait=false,
} = {}) {
  const cutoff = secondaryAutomationActivation(env);
  const cid = Number(contactId);
  const mid = Number(inboundMessageId);
  const outbound = outboundMessageId == null ? null : Number(outboundMessageId);
  if (!cutoff || !Number.isSafeInteger(cid) || cid <= 0 ||
      !Number.isSafeInteger(mid) || mid <= 0 ||
      (outbound != null && (!Number.isSafeInteger(outbound) || outbound <= 0)) ||
      env.WHATSAPP_SECONDARY_SENDER_KEY !== "neutro_secondary" ||
      env.WHATSAPP_PAID_SECONDARY_AUTOMATION_MODE_ENABLED !== "true" ||
      env.WHATSAPP_SECONDARY_AI_SEND_ENABLED !== "true") return false;
  const legacyOutbound = outbound != null && !deliveryOnlyEnabled(env);
  try {
    const out = await database.query(
      `SELECT ${secondaryAutomationEligibleSql("c","$3","inbound","$4","$5",env)} AS eligible
         FROM contacts c
         JOIN messages inbound ON inbound.contact_id=c.id AND inbound.id=$2
        WHERE c.id=$1 AND c.mode='ai' AND ${secondaryAutomationAttentionAllowedSql("c","inbound",{outboundMessageSql:legacyOutbound?"$6":null,env,allowMediaQueueWait:allowMediaQueueWait===true})}
          AND c.whatsapp_opt_out_at IS NULL`,
      [cid,mid,cutoff,env.WHATSAPP_SECONDARY_AUTOMATION_AUDIENCE,
        originalAdsOnlyCutoff(env),...(legacyOutbound?[outbound]:[])]
    );
    return out.rows?.length === 1 && out.rows[0].eligible === true;
  } catch (error) {
    console.error("[secondary automation] Eligibility failed closed:",error?.message);
    return false;
  }
}

module.exports = { adsOnlyActivation, adsOnlyEligibleSql, isSecondaryAdsOnlyEligible,
  eligibleSecondaryAdsOnlyContactIds, reviewedContactFollowupGuardSql,
  secondaryAllContactReplyActivation, isSecondaryAiReplyEligible,
  eligibleSecondaryAiReplyContactIds, secondaryResolvedTransientDeliveryAttentionSql,
  secondaryAutomationActivation,
  secondaryAutomationEligibleSql, isSecondaryAutomationEligible,
  secondaryReplyAttentionAllowedSql, secondaryAutomationAttentionAllowedSql,
  verified131060InformationReviewSql, originalAdsOnlyCutoff,
  secondaryLegacyStaffCutoff, secondaryLegacyStaffAudienceSql };
