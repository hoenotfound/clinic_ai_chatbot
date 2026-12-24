"use strict";
const { normalizeContactIds } = require("../utils/contactScopedWorker");
const {deliveryOnlySql,deliveryOnlyAttentionSql}=require("../utils/whatsappSecondaryDeliveryOnly");
// Standalone Neutro pricing reminder. Never depends on Follow-up 3 or
// changes the existing follow-up scheduler's customer/marketing eligibility.
const { pool } = require("./db");
const { CONVERSATION_LOCK_NAMESPACE } = require("./conversationLock");
const { followUpAttentionAllowedSql } = require("../utils/aiReviewPolicy");
const {pendingAcceptedAppointmentAllowedSql}=require("../utils/pendingAcceptedAppointmentFollowUp");
const {pendingCancellationFollowupAllowedSql}=require("../utils/appointmentCancellationSafety");
const { temporaryStaffConversationSql } = require("../utils/temporaryStaffConversation");
const { acceptedNormalOutboundSql } = require("../utils/normalOutboundProofSql");
const {timingDecision}=require("../utils/standalonePricingTiming");

// Only follow-up directly in a genuine, recent customer-initiated WhatsApp
// enquiry. No separate treatment-specific marketing consent record is
// required in this customer-service-window path. Never bypass opt-outs,
// sender ownership, service-window expiry, or pre-send delivery checks.
function latestAutomationSql(contact,inbound){return `
  SELECT busy.created_at AS last_automation_at,
         CASE WHEN busy.is_automated_follow_up=TRUE
                AND busy.sent_by_username IS DISTINCT FROM 'Consent request automation'
              THEN COALESCE(busy.whatsapp_template->>'slotHours',
                    CASE WHEN busy.automated_follow_up_step=3 THEN '20' END)
          END AS last_automation_slot_hours
  FROM messages busy WHERE busy.contact_id=${contact}.id AND busy.role='assistant'
    AND busy.created_at>=${inbound}.created_at
    AND busy.whatsapp_message_id IS NOT NULL
    AND (busy.delivery_status IS NULL OR busy.delivery_status IN ('pending','sent','delivered','read'))
    AND (busy.is_automated_follow_up=TRUE OR busy.sent_by_username='Consent request automation')
    AND busy.pricing_reminder_anchor_id IS NULL
  ORDER BY busy.created_at DESC,busy.id DESC LIMIT 1
`;}
// Push an already-required contact scope into the latest-inbound scan, before
// DISTINCT ON. Do not push content, source-time, consent or delivery filters
// into it: the latest inbound must still block older, otherwise eligible turns.
function verifiedAdLateralSql(guard="TRUE"){return `LEFT JOIN LATERAL (
  SELECT referral.origin_message_id, referral.ad_name, referral.treatment_interest, referral.treatment_source
  FROM whatsapp_free_entry_referrals referral
  JOIN messages ad_inbound ON ad_inbound.id=referral.origin_message_id
    AND ad_inbound.contact_id=c.id AND ad_inbound.role='user'
    AND ad_inbound.whatsapp_message_id LIKE 'wamid.%'
  JOIN whatsapp_sender_message_context ad_context
    ON ad_context.message_id=ad_inbound.id
  JOIN whatsapp_sender_conversations ad_sender
    ON ad_sender.id=ad_context.conversation_id
    AND ad_sender.sender_id=sa.id AND ad_sender.contact_id=c.id
    AND ad_sender.customer_wa_id=c.whatsapp_number
    AND ad_sender.state='bound'
  WHERE referral.contact_id=c.id
    AND ${guard}
    AND ad_inbound.created_at>=inbound.created_at-INTERVAL '24 hours'
    AND (ad_inbound.created_at,ad_inbound.id)<=(inbound.created_at,inbound.id)
    AND NOT EXISTS (SELECT 1
      FROM whatsapp_sender_coexistence_history_messages historic
      WHERE historic.message_id=ad_inbound.id)
  ORDER BY ad_inbound.created_at DESC,ad_inbound.id DESC LIMIT 1
) verified_ad ON TRUE`;}

// Reuse the current sender's verified customer selection, never an old CRM label.
// Recheck exactly the same evidence at final send, including source edits.
function verifiedTreatmentSql(guard="TRUE"){return `SELECT state.status,state.treatment_name,state.source_message_id
 FROM whatsapp_sender_followup_treatment_state state
 JOIN messages choice ON choice.id=state.source_message_id AND choice.contact_id=c.id
   AND choice.role='user' AND choice.whatsapp_message_id LIKE 'wamid.%'
   AND choice.source_created_at IS NOT NULL AND choice.whatsapp_customer_mutation IS NULL
   AND choice.is_forwarded IS DISTINCT FROM TRUE
 JOIN whatsapp_sender_message_context choice_ctx ON choice_ctx.message_id=choice.id
 JOIN whatsapp_sender_conversations choice_sc ON choice_sc.id=choice_ctx.conversation_id
   AND choice_sc.sender_id=sa.id AND choice_sc.contact_id=c.id
   AND choice_sc.customer_wa_id=c.whatsapp_number AND choice_sc.state='bound'
 WHERE state.sender_id=sa.id AND state.contact_id=c.id
   AND ${guard}
   AND choice.created_at>=inbound.created_at-INTERVAL '24 hours'
   AND (choice.created_at,choice.id)<=(inbound.created_at,inbound.id)
   AND NOT EXISTS(SELECT 1 FROM whatsapp_sender_coexistence_history_messages history
                  WHERE history.message_id=choice.id)
 LIMIT 1`;}

// The timing projection and full candidate read deliberately share the same
// eligibility, ordering and limit. Keep all send-policy predicates below;
// only defer the expensive evidence/history projections until work is due.
function buildEligibleSql(contactIds,{timingOnly=false,conditionalDetails=false}={}){
  const first=contactIds?4:3;
  const detailGuard=conditionalDetails?"detail_gate.load_details":"TRUE";
  const gatedStart=conditionalDetails?"CASE WHEN detail_gate.load_details THEN ":"";
  const gatedEnd=conditionalDetails?" END":"";
  return `
WITH latest_inbound AS (
  SELECT DISTINCT ON (m.contact_id)
    m.id, m.contact_id, m.created_at,
    COALESCE(m.source_created_at,m.created_at) AS source_at,
    m.content, m.whatsapp_message_id, m.source_created_at,
    m.is_forwarded
  FROM messages m
  WHERE m.role='user' AND m.created_at > NOW()-INTERVAL '25 hours'
  ${contactIds ? 'AND m.contact_id = ANY($3::int[])' : ''}
  ORDER BY m.contact_id,m.created_at DESC,m.id DESC
)
SELECT c.id AS contact_id,inbound.id AS inbound_id,inbound.source_at,
       retry_state.next_preflight_retry_at,
       automation.last_automation_at,automation.last_automation_slot_hours
       ${conditionalDetails?",detail_gate.load_details AS details_loaded":""}
       ${timingOnly ? "" : `,c.channel,c.whatsapp_number,c.reply_language_preference,
       c.whatsapp_sender_id,sa.sender_key AS whatsapp_sender_key,
       inbound.created_at AS inbound_at,lead.id AS lead_id,lead.treatment_interest,
       verified_ad.ad_name AS ad_name,
       verified_ad.treatment_interest AS ad_treatment_interest,
       verified_ad.origin_message_id AS ad_origin_message_id,
       verified_ad.treatment_source AS ad_treatment_source,
       verified_choice.status AS verified_treatment_status,
       verified_choice.treatment_name AS verified_treatment_name,
       verified_choice.source_message_id AS verified_treatment_message_id,
       ${gatedStart}EXISTS (
         SELECT 1 FROM whatsapp_marketing_consent_events permission
         JOIN messages proof ON proof.id=permission.message_id
           AND proof.contact_id=c.id AND proof.role='user'
           AND proof.whatsapp_message_id=permission.provider_message_id
           AND proof.whatsapp_message_id LIKE 'wamid.%'
         JOIN whatsapp_sender_message_context proof_context
           ON proof_context.message_id=proof.id
         JOIN whatsapp_sender_conversations proof_sender
           ON proof_sender.id=proof_context.conversation_id
           AND proof_sender.sender_id=sa.id AND proof_sender.contact_id=c.id
           AND proof_sender.customer_wa_id=c.whatsapp_number
           AND proof_sender.state='bound'
         WHERE permission.contact_id=c.id AND permission.lead_id=lead.id
           AND permission.consent_category='MARKETING'
           AND permission.consent_scope='treatment_followups_and_related_offers'
           AND permission.consent_method IN ('customer_whatsapp_text',
                                             'customer_whatsapp_interactive_button')
           AND LOWER(BTRIM(permission.consent_service))=
               LOWER(BTRIM(lead.treatment_interest))
           AND permission.consented_at>=inbound.created_at-INTERVAL '24 hours'
           AND permission.consented_at<=inbound.created_at
           AND DATE_TRUNC('milliseconds',permission.consented_at)=
               DATE_TRUNC('milliseconds',
                 COALESCE(proof.source_created_at,proof.created_at))
           AND NOT EXISTS (SELECT 1
             FROM whatsapp_sender_coexistence_history_messages historic
             WHERE historic.message_id=proof.id)
       )${gatedEnd} AS recent_verified_treatment_consent,
       ${gatedStart}EXISTS (SELECT 1 FROM messages first_price
         WHERE first_price.pricing_reminder_anchor_id=inbound.id
           AND first_price.pricing_reminder_package_key='Package A'
           AND ((first_price.whatsapp_message_id LIKE 'wamid.%'
           AND (first_price.delivery_status IN ('sent','delivered','read')
             OR (first_price.delivery_status='pending'
               AND first_price.whatsapp_accepted_at IS NOT NULL))) OR (${deliveryOnlySql()} AND EXISTS(SELECT 1 FROM whatsapp_sender_accounts direct_sender WHERE direct_sender.id=sa.id AND direct_sender.sender_key='neutro_secondary') AND first_price.delivery_status IN ('unknown','failed') AND EXISTS(SELECT 1 FROM whatsapp_sender_billing_attempts attempted WHERE attempted.message_id=first_price.id AND attempted.sender_id=sa.id AND attempted.contact_id=first_price.contact_id AND attempted.state IN ('unknown','accepted','reconciled','awaiting_pricing'))))
       )${gatedEnd} AS has_accepted_package_a,
       ${gatedStart}(SELECT COALESCE(jsonb_agg(recent.content ORDER BY recent.created_at DESC,recent.id DESC),'[]'::jsonb)
        FROM (SELECT u.id,u.content,u.created_at FROM messages u
              WHERE u.contact_id=c.id AND u.role='user'
                AND u.created_at>=inbound.created_at-INTERVAL '24 hours'
              ORDER BY u.created_at DESC,u.id DESC LIMIT 15) recent
       )${gatedEnd} AS recent_customer_messages,
       ${gatedStart}(SELECT COALESCE(jsonb_agg(jsonb_build_object(
         'media_url',media.media_url,'content',media.content,
         'delivery_status',media.delivery_status,
         'whatsapp_message_id',media.whatsapp_message_id,'distinct_attempt_consumed',media.distinct_attempt_consumed)),'[]'::jsonb)
        FROM (SELECT x.media_url,x.content,x.delivery_status,x.whatsapp_message_id,
                     (x.pricing_reminder_anchor_id=inbound.id AND (${deliveryOnlySql()} AND EXISTS(SELECT 1 FROM whatsapp_sender_accounts direct_sender WHERE direct_sender.id=sa.id AND direct_sender.sender_key='neutro_secondary') AND x.delivery_status IN ('unknown','failed') AND EXISTS(SELECT 1 FROM whatsapp_sender_billing_attempts attempted WHERE attempted.message_id=x.id AND attempted.sender_id=sa.id AND attempted.contact_id=x.contact_id AND attempted.state IN ('unknown','accepted','reconciled','awaiting_pricing')))) AS distinct_attempt_consumed
              FROM messages x WHERE x.contact_id=c.id AND x.role='assistant'
                AND x.media_url IS NOT NULL AND x.media_url<>''
                AND x.delivery_status IS DISTINCT FROM 'cancelled'
                AND NOT (x.delivery_status='queued'
                  AND x.pricing_reminder_anchor_id=inbound.id
                  AND x.whatsapp_message_id IS NULL
                  AND x.whatsapp_accepted_at IS NULL
                  AND NOT EXISTS (
                    SELECT 1 FROM whatsapp_sender_billing_attempts q
                    WHERE q.message_id=x.id AND q.state<>'rejected'))
              ORDER BY x.created_at DESC,x.id DESC LIMIT 150) media
       )${gatedEnd} AS sent_media,
       ${gatedStart}ARRAY(SELECT d.reason FROM standalone_pricing_reminder_decisions d
         WHERE d.contact_id=c.id AND d.inbound_message_id=inbound.id
           AND d.reason LIKE 'standalone:skipped:%'
         ORDER BY d.reason)${gatedEnd} AS recorded_pricing_skips`}
FROM latest_inbound inbound
JOIN contacts c ON c.id=inbound.contact_id
JOIN whatsapp_sender_accounts sa ON sa.id=c.whatsapp_sender_id
  AND sa.state='active' AND sa.sender_key=ANY($1::text[])
LEFT JOIN LATERAL (${latestAutomationSql("c","inbound")}) automation ON TRUE
LEFT JOIN LATERAL (
  SELECT MIN(retry.retry_after) AS next_preflight_retry_at
  FROM pricing_reminder_preflight_retries retry
  WHERE retry.anchor_id=inbound.id AND retry.attempts<3
) retry_state ON TRUE
${conditionalDetails?`CROSS JOIN LATERAL (
  SELECT (inbound.source_at <= $${first}::timestamptz
    AND inbound.source_at > $${first+2}::timestamptz-INTERVAL '23 hours 30 minutes'
    AND (automation.last_automation_at IS NULL OR automation.last_automation_at <= $${first+1}::timestamptz)
    AND ($${first+3}::boolean OR retry_state.next_preflight_retry_at IS NULL
      OR retry_state.next_preflight_retry_at <= $${first+2}::timestamptz)
  ) AS load_details
) detail_gate`:""}
LEFT JOIN LATERAL (
  SELECT l.id,l.treatment_interest,l.marketing_consent,l.is_closed,l.appointment_status,
         s.stage_type,s.system_key
  FROM leads l LEFT JOIN pipeline_stages s ON s.id=l.stage_id
  WHERE l.contact_id=c.id ORDER BY l.created_at DESC,l.id DESC LIMIT 1
) lead ON TRUE
${timingOnly ? "" : `-- The fallback ad must be a genuine, recent customer entry on THIS exact
-- WhatsApp sender. Never infer a price from old ads, CRM first-touch data,
-- historical coexistence imports, or an unrelated sender's ad.
${verifiedAdLateralSql(detailGuard)}
LEFT JOIN LATERAL (${verifiedTreatmentSql(detailGuard)}) verified_choice ON TRUE`}
WHERE c.channel='whatsapp' AND c.whatsapp_number IS NOT NULL
  ${contactIds ? 'AND c.id = ANY($3::int[])' : ''}
  AND c.mode='ai' AND c.takeover_by IS NULL
  AND (${followUpAttentionAllowedSql("c")} OR ${deliveryOnlyAttentionSql("c")})
   AND ${pendingAcceptedAppointmentAllowedSql("c")}
   AND ${pendingCancellationFollowupAllowedSql("c")}
  AND c.whatsapp_opt_out_at IS NULL AND c.whatsapp_marketing_opt_out_at IS NULL
  AND COALESCE(lead.marketing_consent,'unknown') <> 'opted_out'
  AND inbound.created_at >= $2::timestamptz
  AND inbound.source_at <= NOW()
  AND inbound.source_at > NOW()-INTERVAL '23 hours 45 minutes'
  -- An anchor whose absolute safe service window has ended can never send
  -- another automatic price. Preserve the first expiry audit, but do not
  -- repeatedly process an already-audited terminal anchor. A newer or
  -- corrected inbound, or a still-in-window skipped offer, remains eligible.
  AND NOT (inbound.source_at <= NOW()-INTERVAL '23 hours 30 minutes'
    AND EXISTS (SELECT 1 FROM standalone_pricing_reminder_decisions done
      WHERE done.contact_id=c.id AND done.inbound_message_id=inbound.id
        AND done.reason IN ('standalone:expired_before_dispatch',
          'standalone:quiet_hours_no_safe_window','standalone:retry_window_expired')))
  AND inbound.whatsapp_message_id LIKE 'wamid.%'
  AND NULLIF(BTRIM(inbound.content),'') IS NOT NULL
  AND inbound.content NOT LIKE '📎 [%sent a WhatsApp message that could not be displayed]%'
  AND inbound.is_forwarded IS DISTINCT FROM TRUE
  AND (sa.sender_key <> 'neutro_secondary' OR (
    inbound.source_created_at IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM whatsapp_sender_conversations sc
      JOIN whatsapp_sender_message_context ctx ON ctx.conversation_id=sc.id
        AND ctx.message_id=inbound.id
      WHERE sc.contact_id=c.id AND sc.sender_id=sa.id
        AND sc.customer_wa_id=c.whatsapp_number AND sc.state='bound')
    AND NOT EXISTS (
      SELECT 1 FROM whatsapp_sender_coexistence_history_messages history
      WHERE history.sender_id=sa.id AND history.message_id=inbound.id)))
  AND NOT ${temporaryStaffConversationSql("c","inbound",{appointmentOnly:true})}
  -- A polite thank-you does not revoke the verified service enquiry.
  AND COALESCE(inbound.content,'') !~*
     '(不要了|不需要|没兴趣|沒興趣|not interested|stop promotions|unsubscribe|tak berminat|不要优惠|停止优惠|停止推送|停止跟进|停止跟進)'
  AND NOT EXISTS (
    SELECT 1 FROM whatsapp_sender_followup_treatment_state withdrawal
    WHERE withdrawal.sender_id=sa.id AND withdrawal.contact_id=c.id
      AND withdrawal.status IN ('declined','deferred')
      AND withdrawal.source_message_id<=inbound.id)
  AND (lead.is_closed IS NULL OR
       (lead.is_closed=FALSE AND COALESCE(lead.stage_type,'open')='open'
        AND COALESCE(lead.appointment_status,'none') NOT IN
            ('set','visited','confirmed','booked','completed')
        AND COALESCE(lead.system_key,'') NOT IN ('appointment_set','visited')))
  -- A verified business response is required; an unreadable/unsupported
  -- inbound or an unreplied customer is not a pricing campaign.
  AND EXISTS (
    SELECT 1 FROM messages reply
    WHERE reply.contact_id=c.id AND reply.role='assistant'
      AND (reply.created_at,reply.id)>(inbound.created_at,inbound.id)
      AND reply.is_automated_follow_up IS DISTINCT FROM TRUE
      AND ${acceptedNormalOutboundSql("reply")}
      AND NOT EXISTS (
        SELECT 1 FROM outbound_message_evidence e
        WHERE e.message_id=reply.id AND e.origin='system_fallback'))
  -- When staff or AI has already quoted a price, don't send another.
  -- An uncertain image is treated as a human-review case by the selector.
  AND NOT EXISTS (
    SELECT 1 FROM messages quote
    WHERE quote.contact_id=c.id AND quote.role='assistant'
      AND quote.created_at>=inbound.created_at-INTERVAL '24 hours'
      AND quote.pricing_reminder_anchor_id IS NULL
      AND quote.whatsapp_message_id IS NOT NULL
      AND (quote.delivery_status IS NULL OR quote.delivery_status IN ('pending','sent','delivered','read'))
      AND COALESCE(quote.content,'') ~* '(RM[[:space:]]*[0-9]|(price|pricing|cost|promo|package|harga|价格|價錢|价钱|优惠|套餐|配套).{0,80}[0-9]{2,4}|[0-9]{2,4}.{0,80}(price|cost|harga|价格|價錢|价钱))')
  AND (
    NOT EXISTS(SELECT 1 FROM messages prior
               WHERE prior.pricing_reminder_anchor_id=inbound.id)
    OR (
      EXISTS(SELECT 1 FROM messages a
        WHERE a.pricing_reminder_anchor_id=inbound.id
          AND a.pricing_reminder_package_key='Package A'
          AND ((a.whatsapp_message_id LIKE 'wamid.%'
          AND (a.delivery_status IN ('sent','delivered','read') OR
            (a.delivery_status='pending' AND a.whatsapp_accepted_at IS NOT NULL))) OR (${deliveryOnlySql()} AND EXISTS(SELECT 1 FROM whatsapp_sender_accounts direct_sender WHERE direct_sender.id=sa.id AND direct_sender.sender_key='neutro_secondary') AND a.delivery_status IN ('unknown','failed') AND EXISTS(SELECT 1 FROM whatsapp_sender_billing_attempts attempted WHERE attempted.message_id=a.id AND attempted.sender_id=sa.id AND attempted.contact_id=a.contact_id AND attempted.state IN ('unknown','accepted','reconciled','awaiting_pricing')))))
      AND NOT EXISTS(SELECT 1 FROM messages uncertain
        WHERE uncertain.pricing_reminder_anchor_id=inbound.id
          AND uncertain.pricing_reminder_package_key <> 'Package A'
          AND uncertain.delivery_status NOT IN ('queued','cancelled'))
    )
    OR (
      EXISTS(SELECT 1 FROM messages deferred
        WHERE deferred.pricing_reminder_anchor_id=inbound.id
          AND deferred.delivery_status='queued'
          AND deferred.whatsapp_message_id IS NULL
          AND deferred.whatsapp_accepted_at IS NULL
          AND NOT EXISTS(SELECT 1 FROM whatsapp_sender_billing_attempts pending
                         WHERE pending.message_id=deferred.id AND pending.state<>'rejected'))
      AND NOT EXISTS(SELECT 1 FROM messages other
        WHERE other.pricing_reminder_anchor_id=inbound.id
          AND other.delivery_status NOT IN ('queued','cancelled'))
    )
  )
  AND NOT EXISTS (SELECT 1 FROM messages skipped
    WHERE skipped.pricing_reminder_anchor_id=inbound.id AND skipped.delivery_status='cancelled'
      AND skipped.delivery_error IN ('Pricing reminder skipped: no safe send window.',
        'Pricing reminder skipped: original enquiry no longer eligible.'))
  AND NOT EXISTS (
    SELECT 1 FROM pricing_reminder_preflight_retries exhausted
    WHERE exhausted.anchor_id=inbound.id AND exhausted.attempts>=3)
ORDER BY inbound.source_at ASC,c.id ASC LIMIT 500
`;}
const ELIGIBLE_SQL=buildEligibleSql();

async function listCandidates({senderKeys,activatedAt,contactIds},database=pool){
  contactIds = normalizeContactIds(contactIds);
  if(contactIds?.length===0 || !senderKeys.length || !Number.isFinite(Date.parse(activatedAt)))return[];
  const result=await database.query(buildEligibleSql(contactIds),[senderKeys,activatedAt,...(contactIds ? [contactIds] : [])]);
  return result.rows||[];
}

async function listCandidateTimingHints({senderKeys,activatedAt,contactIds},database=pool){
  contactIds = normalizeContactIds(contactIds);
  if(contactIds?.length===0 || !senderKeys.length || !Number.isFinite(Date.parse(activatedAt)))return[];
  const result=await database.query(buildEligibleSql(contactIds,{timingOnly:true}),
    [senderKeys,activatedAt,...(contactIds ? [contactIds] : [])]);
  if(!Array.isArray(result?.rows))throw new Error("Standalone pricing timing hints unavailable.");
  return result.rows;
}

// One statement with the original eligibility predicates, a conservative
// projection gate and full evidence only for rows which might require it.
async function listDiscoveryCandidates({senderKeys,activatedAt,contactIds,bounds},database=pool){
  contactIds=normalizeContactIds(contactIds);
  if(contactIds?.length===0 || !senderKeys.length || !Number.isFinite(Date.parse(activatedAt)))return[];
  if(!bounds || ![bounds.sourceAtOrBefore,bounds.automationAtOrBefore,bounds.retryAtOrBefore]
      .every(value=>Number.isFinite(Date.parse(value))))throw new Error("Invalid discovery bounds.");
  const result=await database.query(buildEligibleSql(contactIds,{conditionalDetails:true}),
    [senderKeys,activatedAt,...(contactIds ? [contactIds] : []),
      bounds.sourceAtOrBefore,bounds.automationAtOrBefore,bounds.retryAtOrBefore,bounds.reservePriority===true]);
  if(!Array.isArray(result?.rows))throw new Error("Standalone pricing discovery unavailable.");
  return result.rows;
}

// Read again after obtaining the actual sender's outbound/billing proof.
async function stillEligible(candidate,messageId,{senderKeys,activatedAt,quietHours,returnDetails=false},offer,database=pool){
  const result=await database.query(`
    WITH eligible AS (
      SELECT COALESCE(inbound.source_created_at,inbound.created_at) AS source_at,
             automation.last_automation_at,automation.last_automation_slot_hours
      FROM messages outbound
      JOIN contacts c ON c.id=outbound.contact_id
      JOIN whatsapp_sender_accounts sa ON sa.id=c.whatsapp_sender_id
      JOIN messages inbound ON inbound.id=$2 AND inbound.contact_id=c.id
      LEFT JOIN LATERAL (${latestAutomationSql("c","inbound")}) automation ON TRUE
      ${verifiedAdLateralSql()}
      LEFT JOIN LATERAL (${verifiedTreatmentSql()}) verified_choice ON TRUE
      WHERE outbound.id=$1 AND outbound.contact_id=$3
        AND outbound.pricing_reminder_anchor_id=inbound.id
        AND outbound.whatsapp_message_id IS NULL
        AND inbound.role='user' AND inbound.whatsapp_message_id LIKE 'wamid.%'
        AND NULLIF(BTRIM(inbound.content),'') IS NOT NULL
        AND inbound.content NOT LIKE '📎 [%sent a WhatsApp message that could not be displayed]%'
        AND inbound.created_at >= $4::timestamptz
        AND COALESCE(inbound.source_created_at,inbound.created_at)>NOW()-INTERVAL '23 hours 45 minutes'
        AND (SELECT newer.id FROM messages newer WHERE newer.contact_id=c.id
             AND newer.role='user' ORDER BY newer.created_at DESC,newer.id DESC LIMIT 1)=inbound.id
        AND c.channel='whatsapp' AND c.mode='ai' AND c.takeover_by IS NULL
        AND c.whatsapp_opt_out_at IS NULL AND c.whatsapp_marketing_opt_out_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM leads opted_out_lead
          WHERE opted_out_lead.id=(
            SELECT latest_lead.id FROM leads latest_lead
            WHERE latest_lead.contact_id=c.id
            ORDER BY latest_lead.created_at DESC,latest_lead.id DESC LIMIT 1)
            AND opted_out_lead.marketing_consent='opted_out')
        AND NULLIF(BTRIM($8::text),'') IS NOT NULL
        AND LOWER(BTRIM($8::text))=
            LOWER(BTRIM(outbound.automated_follow_up_target_service))
        -- Freeze the latest lead and its treatment at the candidate scan.
        -- A staff edit or newly created lead after that scan invalidates the
        -- already-claimed graphic, even when the customer's older message
        -- and Meta ad still mention the original treatment.
        AND (SELECT latest_lead.id FROM leads latest_lead
             WHERE latest_lead.contact_id=c.id
             ORDER BY latest_lead.created_at DESC,latest_lead.id DESC
             LIMIT 1) IS NOT DISTINCT FROM $9::bigint
        AND COALESCE((
          SELECT LOWER(BTRIM(latest_lead.treatment_interest))
          FROM leads latest_lead WHERE latest_lead.contact_id=c.id
          ORDER BY latest_lead.created_at DESC,latest_lead.id DESC LIMIT 1
        ),'')=COALESCE(LOWER(BTRIM($10::text)),'')
        -- Re-read the same 15 customer messages at the final send boundary.
        -- Edits, removals or newer user text must never retain a stale offer.
        AND (SELECT COALESCE(
          jsonb_agg(recent.content ORDER BY recent.created_at DESC,recent.id DESC),
          '[]'::jsonb)
          FROM (SELECT u.id,u.content,u.created_at FROM messages u
                WHERE u.contact_id=c.id AND u.role='user'
                  AND u.created_at>=inbound.created_at-INTERVAL '24 hours'
                ORDER BY u.created_at DESC,u.id DESC LIMIT 15) recent
        )=$11::jsonb
        AND verified_ad.origin_message_id IS NOT DISTINCT FROM $12::integer
        AND verified_ad.ad_name IS NOT DISTINCT FROM $13::text
        AND verified_ad.treatment_interest IS NOT DISTINCT FROM $14::text
        AND verified_ad.treatment_source IS NOT DISTINCT FROM $15::text
        AND verified_choice.status IS NOT DISTINCT FROM $16::text
        AND verified_choice.treatment_name IS NOT DISTINCT FROM $17::text
        AND verified_choice.source_message_id IS NOT DISTINCT FROM $18::integer
        AND (${followUpAttentionAllowedSql("c")} OR ${deliveryOnlyAttentionSql("c")})
   AND ${pendingAcceptedAppointmentAllowedSql("c")}
   AND ${pendingCancellationFollowupAllowedSql("c")}
        AND sa.id=$5 AND sa.sender_key=ANY($6::text[]) AND sa.state='active'
        AND NOT EXISTS (
          SELECT 1 FROM whatsapp_sender_followup_treatment_state withdrawal
          WHERE withdrawal.sender_id=sa.id AND withdrawal.contact_id=c.id
            AND withdrawal.status IN ('declined','deferred')
            AND withdrawal.source_message_id<=inbound.id)
        AND NOT ${temporaryStaffConversationSql("c","inbound",{appointmentOnly:true})}
        AND NOT EXISTS(
          SELECT 1 FROM messages quote WHERE quote.contact_id=c.id AND quote.role='assistant'
            AND quote.pricing_reminder_anchor_id IS NULL
            AND quote.created_at>=inbound.created_at-INTERVAL '24 hours'
            AND quote.whatsapp_message_id IS NOT NULL
            AND (quote.delivery_status IS NULL OR quote.delivery_status IN ('pending','sent','delivered','read'))
            AND quote.content ~* '(RM[[:space:]]*[0-9]|(price|pricing|cost|promo|package|harga|价格|價錢|价钱|优惠|套餐|配套).{0,80}[0-9]{2,4}|[0-9]{2,4}.{0,80}(price|cost|harga|价格|價錢|价钱))')
        AND NOT EXISTS (
          SELECT 1 FROM messages media
          WHERE media.contact_id=c.id AND media.role='assistant'
            AND media.id<>outbound.id
            AND media.media_url IS NOT NULL AND media.media_url<>''
            AND regexp_replace(trim(trailing '/' FROM
              split_part(media.media_url,'?',1)),
              '^https?://[^/]+','') = ANY($7::text[])
            AND media.delivery_status IS DISTINCT FROM 'cancelled'
            AND NOT (media.delivery_status='queued'
              AND media.whatsapp_message_id IS NULL
              AND media.whatsapp_accepted_at IS NULL
              AND NOT EXISTS(SELECT 1 FROM whatsapp_sender_billing_attempts q
                             WHERE q.message_id=media.id AND q.state<>'rejected')))
        AND NOT EXISTS (
          SELECT 1 FROM leads l LEFT JOIN pipeline_stages s ON s.id=l.stage_id
          WHERE l.id=(SELECT recent.id FROM leads recent WHERE recent.contact_id=c.id
                      ORDER BY recent.created_at DESC,recent.id DESC LIMIT 1)
            AND (l.is_closed=TRUE OR COALESCE(l.appointment_status,'none') IN
              ('set','visited','confirmed','booked','completed')
              OR COALESCE(s.system_key,'') IN ('appointment_set','visited')))
    ) SELECT EXISTS(SELECT 1 FROM eligible) AS allowed, NOW() AS checked_at,
             eligible.source_at,eligible.last_automation_at,eligible.last_automation_slot_hours
      FROM (SELECT 1) snapshot LEFT JOIN eligible ON TRUE
  `,[messageId,candidate.inbound_id,candidate.contact_id,activatedAt,
      candidate.whatsapp_sender_id,senderKeys,offer?.identities||[],offer?.serviceName||"",
      candidate.lead_id??null,candidate.treatment_interest??null,
      JSON.stringify(candidate.recent_customer_messages||[]),candidate.ad_origin_message_id??null,
      candidate.ad_name??null,candidate.ad_treatment_interest??null,candidate.ad_treatment_source??null,
       candidate.verified_treatment_status??null,candidate.verified_treatment_name??null,candidate.verified_treatment_message_id??null]);
  const fresh=result.rows?.[0];
  const decision=fresh?.allowed===true
    ? timingDecision(fresh,quietHours,new Date(fresh.checked_at))
    : {allowed:false,reason:"pricing_live_eligibility_changed"};
  return returnDetails?decision:decision.allowed;
}

// Existing unique (pricing_reminder_anchor_id, package_key) index prevents
// replay across worker crashes. A claim is never treated as unsent after a
// Meta request has possibly started.
async function claim(candidate,offer,database=pool){
  const result=await database.query(`
    WITH lock AS (SELECT pg_advisory_xact_lock(${CONVERSATION_LOCK_NAMESPACE},$1::integer))
    INSERT INTO messages(
      contact_id,role,content,sent_by_username,media_url,
      is_automated_follow_up,automated_follow_up_step,
      pricing_reminder_anchor_id,pricing_reminder_package_key,
      automated_follow_up_target_service,automated_follow_up_targeting_recorded,
      automated_follow_up_message_mode,delivery_status,delivery_error)
    SELECT $1,'assistant',$3,'Follow-up automation',$4,
           TRUE,4,$2,$5,$6,TRUE,'fixed','unknown',
           'Scheduled pricing graphic is awaiting Meta acceptance.'
    FROM lock
    WHERE NOT EXISTS(
       SELECT 1 FROM messages prior WHERE prior.pricing_reminder_anchor_id=$2)
      AND EXISTS(SELECT 1 FROM contacts c
        JOIN messages inbound ON inbound.id=$2 AND inbound.contact_id=c.id
        WHERE c.id=$1 AND c.mode='ai' AND c.takeover_by IS NULL
          AND c.whatsapp_sender_id=$7 AND inbound.role='user'
          AND (SELECT recent.id FROM messages recent
               WHERE recent.contact_id=c.id AND recent.role='user'
               ORDER BY recent.created_at DESC,recent.id DESC LIMIT 1)=inbound.id)
    ON CONFLICT DO NOTHING RETURNING id,contact_id,delivery_status,pricing_reminder_package_key,content
  `,[candidate.contact_id,candidate.inbound_id,offer.sendCaption??offer.caption,offer.imageUrl,
      offer.packageName,offer.serviceName,candidate.whatsapp_sender_id]);
  return result.rows?.[0]||null;
}

async function claimAdditional(candidate,offer,database=pool){
  const result=await database.query(`
    WITH lock AS (SELECT pg_advisory_xact_lock(${CONVERSATION_LOCK_NAMESPACE},$1::integer))
    INSERT INTO messages(
      contact_id,role,content,sent_by_username,media_url,is_automated_follow_up,
      automated_follow_up_step,pricing_reminder_anchor_id,pricing_reminder_package_key,
      automated_follow_up_target_service,automated_follow_up_targeting_recorded,
      automated_follow_up_message_mode,delivery_status,delivery_error)
    SELECT $1,'assistant',$3,'Follow-up automation',$4,TRUE,4,$2,$5,
           $6,TRUE,'fixed','unknown','Scheduled pricing graphic awaiting Meta acceptance.'
    FROM lock WHERE EXISTS(
      SELECT 1 FROM messages previous WHERE previous.pricing_reminder_anchor_id=$2
        AND previous.contact_id=$1 AND ((previous.whatsapp_message_id IS NOT NULL
        AND (previous.delivery_status IN ('sent','delivered','read') OR
             (previous.delivery_status='pending' AND previous.whatsapp_accepted_at IS NOT NULL))) OR (${deliveryOnlySql()} AND EXISTS(SELECT 1 FROM whatsapp_sender_accounts direct_sender WHERE direct_sender.id=$7 AND direct_sender.sender_key='neutro_secondary') AND previous.delivery_status IN ('unknown','failed') AND EXISTS(SELECT 1 FROM whatsapp_sender_billing_attempts attempted WHERE attempted.message_id=previous.id AND attempted.sender_id=$7 AND attempted.contact_id=previous.contact_id AND attempted.state IN ('unknown','accepted','reconciled','awaiting_pricing'))))
        AND previous.pricing_reminder_package_key='Package A'
        AND (
          EXISTS(SELECT 1 FROM whatsapp_sender_accounts own
                 WHERE own.id=$7 AND own.sender_key<>'neutro_secondary')
          OR ${deliveryOnlySql()} OR EXISTS (
            SELECT 1 FROM whatsapp_sender_billing_attempts att
            JOIN whatsapp_sender_status_receipts receipt
              ON receipt.sender_id=att.sender_id
              AND receipt.reservation_id=att.reservation_id
              AND receipt.wamid=previous.whatsapp_message_id
            WHERE att.sender_id=$7 AND att.message_id=previous.id
              AND receipt.matched=TRUE
              AND receipt.delivery_status IN ('sent','delivered','read')
          )))
      AND EXISTS (
        SELECT 1 FROM contacts c
        JOIN whatsapp_sender_accounts sa ON sa.id=c.whatsapp_sender_id
        WHERE c.id=$1 AND c.mode='ai' AND c.takeover_by IS NULL
          AND c.whatsapp_sender_id=$7
          AND (
            sa.sender_key<>'neutro_secondary' OR ${deliveryOnlySql()} OR EXISTS(
              SELECT 1 FROM whatsapp_sender_billing_gates gate
              WHERE gate.sender_id=sa.id AND gate.owner_contact_id=c.id
                -- Final reservation enforces idle/strict new-send override.
                AND NOT EXISTS(SELECT 1 FROM whatsapp_sender_billing_alarms alarm
                               WHERE alarm.sender_id=sa.id)
            ))
      )
      AND NOT EXISTS(
        SELECT 1 FROM messages same WHERE same.pricing_reminder_anchor_id=$2
        AND same.pricing_reminder_package_key=$5)
    ON CONFLICT DO NOTHING RETURNING id,contact_id,delivery_status,pricing_reminder_package_key,content
  `,[candidate.contact_id,candidate.inbound_id,offer.sendCaption??offer.caption,offer.imageUrl,
     offer.packageName,offer.serviceName,candidate.whatsapp_sender_id]);
  return result.rows?.[0]||null;
}



// No Meta reservation, accepted provider ID or unresolved delivery may be
// present when a preflight rejection becomes safely retryable.
async function deferUnsent(candidate,row,code,database=pool,timing=null){
  // The row lock, retry counter and visible terminal state are one statement.
  // A concurrent retry cannot increment the counter for an already queued row.
  const result=await database.query(
    `WITH eligible AS (
       SELECT m.id,m.contact_id,m.pricing_reminder_anchor_id,m.pricing_reminder_package_key
       FROM messages m
       WHERE m.id=$1 AND m.contact_id=$2
         AND m.pricing_reminder_anchor_id=$4
         AND m.whatsapp_message_id IS NULL AND m.whatsapp_accepted_at IS NULL
         AND m.delivery_status='unknown'
         AND NOT EXISTS(SELECT 1 FROM whatsapp_sender_billing_attempts a
           WHERE a.message_id=m.id AND a.state<>'rejected')
         AND NOT EXISTS(SELECT 1 FROM outbound_message_evidence e
           WHERE e.message_id=m.id AND (e.accepted OR e.provider_message_id IS NOT NULL))
       FOR UPDATE OF m
     ), retry AS (
       INSERT INTO pricing_reminder_preflight_retries
         (anchor_id,contact_id,package_key,attempts,retry_after,last_error)
       SELECT pricing_reminder_anchor_id,contact_id,pricing_reminder_package_key,
              CASE WHEN $5::boolean THEN 0 ELSE 1 END,
              CASE WHEN $5::boolean THEN COALESCE($6::timestamptz,NOW()) ELSE NOW()+INTERVAL '30 seconds' END,
              'standalone:'||$3 FROM eligible
       ON CONFLICT (anchor_id,package_key) DO UPDATE
         SET attempts=CASE WHEN $5::boolean THEN pricing_reminder_preflight_retries.attempts
                           ELSE LEAST(pricing_reminder_preflight_retries.attempts+1,3) END,
             retry_after=CASE WHEN $5::boolean THEN COALESCE($6::timestamptz,NOW())
               ELSE NOW()+CASE pricing_reminder_preflight_retries.attempts
                 WHEN 0 THEN INTERVAL '30 seconds' WHEN 1 THEN INTERVAL '1 minute' ELSE INTERVAL '2 minutes' END END,
             last_error=EXCLUDED.last_error,updated_at=NOW()
       RETURNING anchor_id,package_key,attempts,retry_after
     )
     UPDATE messages m SET
       delivery_status=CASE WHEN ($5::boolean AND $6::timestamptz IS NULL) OR retry.attempts>=3 THEN 'cancelled' ELSE 'queued' END,
       delivery_error=CASE WHEN $5::boolean AND $6::timestamptz IS NULL THEN 'Pricing reminder skipped: no safe send window.'
         WHEN $5::boolean THEN 'Pricing reminder deferred until eligible send time.'
         WHEN retry.attempts>=3
         THEN 'Pricing image not sent: pre-provider retries exhausted ('||$3||'). Staff review required.'
         ELSE 'Pricing image not sent: pre-provider block ('||$3||').' END
     FROM eligible, retry
     WHERE m.id=eligible.id AND retry.anchor_id=eligible.pricing_reminder_anchor_id
       AND retry.package_key=eligible.pricing_reminder_package_key
     RETURNING m.id,m.contact_id,m.delivery_status,m.pricing_reminder_package_key,
               retry.attempts,retry.retry_after`,
    [row.id,candidate.contact_id,String(code||"preflight").slice(0,80),candidate.inbound_id,Boolean(timing),timing?.nextAt||null]
  );
  const updated=result.rows?.[0];
  if(!updated)return null;
  const {attempts,retry_after,...message}=updated;
  return {row:message,retry:{attempts,retry_after}};
}

// Clear only provably unsent standalone claims from the retry ledger.
// Durable eligibility changes can invalidate an anchor before its timing deadline.
async function cancelExpiredTiming(contactIds,anchorId=null,database=pool){
  const scope=normalizeContactIds(contactIds);
  if(scope?.length===0)return [];
  const result=await database.query(`
    UPDATE messages m SET delivery_status='cancelled',
      delivery_error=CASE WHEN $2::bigint IS NOT NULL OR COALESCE(inbound.source_created_at,inbound.created_at)<=NOW()-INTERVAL '23 hours 30 minutes'
        THEN 'Pricing reminder skipped: no safe send window.'
        ELSE 'Pricing reminder skipped: original enquiry no longer eligible.' END
    FROM pricing_reminder_preflight_retries retry
    JOIN messages inbound ON inbound.id=retry.anchor_id
    JOIN contacts c ON c.id=retry.contact_id AND c.id=inbound.contact_id
    LEFT JOIN LATERAL (
      SELECT l.marketing_consent,l.is_closed,l.appointment_status,s.stage_type,s.system_key
      FROM leads l LEFT JOIN pipeline_stages s ON s.id=l.stage_id
      WHERE l.contact_id=c.id ORDER BY l.created_at DESC,l.id DESC LIMIT 1
    ) lead ON TRUE
    WHERE m.pricing_reminder_anchor_id=inbound.id
      AND m.pricing_reminder_package_key=retry.package_key
      AND m.contact_id=retry.contact_id
      AND retry.attempts<3 AND retry.last_error LIKE 'standalone:%'
      AND m.delivery_status='queued'
      AND m.whatsapp_message_id IS NULL AND m.whatsapp_accepted_at IS NULL
      AND ($1::int[] IS NULL OR m.contact_id=ANY($1::int[]))
      AND (($2::bigint IS NOT NULL AND inbound.id=$2)
        OR ($2::bigint IS NULL AND (
          COALESCE(inbound.source_created_at,inbound.created_at)<=NOW()-INTERVAL '23 hours 30 minutes'
          OR c.channel IS DISTINCT FROM 'whatsapp' OR c.mode IS DISTINCT FROM 'ai' OR c.takeover_by IS NOT NULL
          OR c.whatsapp_opt_out_at IS NOT NULL OR c.whatsapp_marketing_opt_out_at IS NOT NULL
          OR lead.marketing_consent='opted_out' OR lead.is_closed=TRUE
          OR COALESCE(lead.stage_type,'open')<>'open'
          OR COALESCE(lead.appointment_status,'none') IN ('set','visited','confirmed','booked','completed')
          OR COALESCE(lead.system_key,'') IN ('appointment_set','visited')
          OR NOT (${pendingAcceptedAppointmentAllowedSql("c")})
          OR NOT (${pendingCancellationFollowupAllowedSql("c")})
          OR EXISTS (SELECT 1 FROM messages newer WHERE newer.contact_id=c.id AND newer.role='user'
            AND (newer.created_at,newer.id)>(inbound.created_at,inbound.id))
          OR EXISTS (SELECT 1 FROM whatsapp_sender_followup_treatment_state withdrawal
            WHERE withdrawal.sender_id=c.whatsapp_sender_id AND withdrawal.contact_id=c.id
              AND withdrawal.status IN ('declined','deferred') AND withdrawal.source_message_id<=inbound.id)
          OR EXISTS (SELECT 1 FROM messages quote WHERE quote.contact_id=c.id AND quote.role='assistant'
            AND quote.pricing_reminder_anchor_id IS NULL
            AND quote.created_at>=inbound.created_at-INTERVAL '24 hours'
            AND quote.whatsapp_message_id IS NOT NULL
            AND (quote.delivery_status IS NULL OR quote.delivery_status IN ('pending','sent','delivered','read'))
            AND COALESCE(quote.content,'') ~* '(RM[[:space:]]*[0-9]|(price|pricing|cost|promo|package|harga|价格|價錢|价钱|优惠|套餐|配套).{0,80}[0-9]{2,4}|[0-9]{2,4}.{0,80}(price|cost|harga|价格|價錢|价钱))')
        )))
      AND NOT EXISTS(SELECT 1 FROM whatsapp_sender_billing_attempts a
        WHERE a.message_id=m.id AND a.state<>'rejected')
      AND NOT EXISTS(SELECT 1 FROM outbound_message_evidence e
        WHERE e.message_id=m.id AND (e.accepted OR e.provider_message_id IS NOT NULL))
    RETURNING m.id,m.contact_id,m.delivery_status
  `,[scope??null,anchorId]);
  return result.rows||[];
}

// Reusing an unsent row is permitted only after its recorded backoff, with
// no sender billing attempt or provider receipt. Unknown outcome is never
// eligible for this path.
async function resumeDeferred(candidate,offer,database=pool){
  const result=await database.query(
    `UPDATE messages m SET content=$5,delivery_status='unknown',
       delivery_error='Pricing reminder resumed after verified pre-provider block.'
     WHERE m.contact_id=$1 AND m.pricing_reminder_anchor_id=$2
       AND m.pricing_reminder_package_key=$3 AND m.delivery_status='queued'
       AND m.whatsapp_message_id IS NULL AND m.whatsapp_accepted_at IS NULL
       AND m.media_url=$6 AND m.automated_follow_up_target_service=$7
       AND NOT EXISTS(SELECT 1 FROM outbound_message_evidence e
         WHERE e.message_id=m.id AND (e.accepted OR e.provider_message_id IS NOT NULL))
       AND EXISTS(SELECT 1 FROM pricing_reminder_preflight_retries retry
         WHERE retry.anchor_id=m.pricing_reminder_anchor_id
           AND retry.package_key=m.pricing_reminder_package_key
           AND retry.attempts<3 AND retry.retry_after<=NOW())
       AND NOT EXISTS(SELECT 1 FROM whatsapp_sender_billing_attempts attempt
         WHERE attempt.message_id=m.id AND attempt.state<>'rejected')
       AND EXISTS(SELECT 1 FROM contacts c
          WHERE c.id=m.contact_id AND c.mode='ai'
            AND c.takeover_by IS NULL AND c.whatsapp_sender_id=$4)
     RETURNING m.id,m.contact_id,m.delivery_status,m.pricing_reminder_package_key,m.content`,
    [candidate.contact_id,candidate.inbound_id,offer.packageName,
     candidate.whatsapp_sender_id,offer.sendCaption??offer.caption,offer.imageUrl,offer.serviceName]
  );
  return result.rows?.[0]||null;
}


// Only staff-outbound images are considered. The SQL never returns R2 media
// keys or downloads image bytes. Failed/cancelled media are not duplicates.
// A 7-day search finds a prior manual price graphic from the same enquiry;
// the classifier only puts unrelated/uncaptioned images on hold if they belong
// to the current 24-hour session.
async function listRecentStaffImages(candidate,database=pool){
  if(!candidate?.contact_id||!candidate?.inbound_id)return[];
  const result=await database.query(
    `SELECT m.id,m.content,m.media_url,m.media_mime_type,m.delivery_status,
            m.whatsapp_message_id,m.whatsapp_accepted_at,m.created_at,
            m.sent_by_username
     FROM messages m
     JOIN messages inbound ON inbound.id=$2 AND inbound.contact_id=m.contact_id
     WHERE m.contact_id=$1 AND m.role='assistant'
       AND m.pricing_reminder_anchor_id IS NULL
       AND m.is_automated_follow_up IS DISTINCT FROM TRUE
       AND m.sent_by_username IS NOT NULL
       AND (m.media_key IS NOT NULL OR NULLIF(m.media_url,'') IS NOT NULL)
       AND (m.media_mime_type LIKE 'image/%' OR
            (m.media_mime_type IS NULL AND m.media_key IS NOT NULL))
       AND m.created_at>=GREATEST(NOW()-INTERVAL '7 days',
                                  inbound.created_at-INTERVAL '24 hours')
       AND m.delivery_status IS DISTINCT FROM 'cancelled'
       AND m.delivery_status IS DISTINCT FROM 'failed'
     ORDER BY m.created_at DESC,m.id DESC LIMIT 40`,
    [candidate.contact_id,candidate.inbound_id]
  );
  return result.rows||[];
}

// Existing secondary unknown outcome holds must NEVER be cleared or retried
// by this reminder. Surface only verified owner-bound holds that are not
// already displayed as staff attention, with no phone/token data returned.
async function listUnresolvedSecondaryBillingHolds(database=pool){
  const result=await database.query(`
    SELECT g.owner_contact_id AS contact_id,g.message_id,
      outbound.delivery_error AS verified_delivery_error,
      EXISTS(SELECT 1 FROM whatsapp_sender_status_receipts signed
        WHERE signed.sender_id=g.sender_id
          AND signed.reservation_id=g.reservation_id
          AND signed.matched=TRUE AND signed.delivery_status='failed')
          AS signed_failed
    FROM whatsapp_sender_billing_gates g
    JOIN whatsapp_sender_accounts sa ON sa.id=g.sender_id
      AND sa.sender_key='neutro_secondary' AND sa.state='active'
    JOIN contacts c ON c.id=g.owner_contact_id
      AND c.whatsapp_sender_id=sa.id AND c.channel='whatsapp'
    JOIN messages outbound ON outbound.id=g.message_id
      AND outbound.contact_id=c.id AND outbound.role='assistant'
    JOIN whatsapp_sender_billing_attempts attempt
      ON attempt.sender_id=g.sender_id
      AND attempt.reservation_id=g.reservation_id
      AND attempt.contact_id=c.id AND attempt.message_id=g.message_id
      AND attempt.state='unknown'
    WHERE g.state='unknown' AND g.contact_id=c.id
      -- A hold that has not been acknowledged for THIS exact message still
      -- deserves attention, even if an older delivery incident was flagged.
      -- Do not overwrite unrelated clinical or booking staff tasks.
      AND (
        c.needs_attention IS DISTINCT FROM TRUE
        OR (
          (c.attention_reason LIKE 'Delivery failed:%'
           OR c.attention_reason LIKE 'Delivery unconfirmed:%')
          AND c.delivery_attention_message_id IS DISTINCT FROM g.message_id
        )
      )
    ORDER BY g.updated_at ASC LIMIT 25`);
  return result.rows||[];
}

async function recordDecision(candidate,reason,database=pool){
  if(!candidate?.contact_id||!candidate?.inbound_id)return;
  const safe=String(reason||"unknown").slice(0,145);
  const result=await database.query(
    `INSERT INTO standalone_pricing_reminder_decisions
      (contact_id,inbound_message_id,reason)
     VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id`,
    [candidate.contact_id,candidate.inbound_id,"standalone:"+safe]
  );
  return result.rows?.length===1;
}

 // On-demand, bounded clinic-level diagnostics. This performs no customer
 // sends or periodic writes and distinguishes missing evidence from failure.
 async function getStatusSummary(database=pool){
   const result=await database.query(`
     WITH recent AS (
       SELECT DISTINCT ON (m.contact_id) m.id,m.contact_id,m.created_at,
              COALESCE(m.source_created_at,m.created_at) AS source_at,m.content
       FROM messages m WHERE m.role='user' AND m.created_at>NOW()-INTERVAL '48 hours'
       ORDER BY m.contact_id,m.created_at DESC,m.id DESC
     ), expired AS (
       SELECT CASE
         WHEN EXISTS(SELECT 1 FROM messages price WHERE price.pricing_reminder_anchor_id=r.id
                     AND price.delivery_status IN ('sent','delivered','read')) THEN 'reminder_sent'
         WHEN EXISTS(SELECT 1 FROM standalone_pricing_reminder_decisions d WHERE d.inbound_message_id=r.id)
           THEN 'decision_recorded'
         WHEN c.whatsapp_opt_out_at IS NOT NULL OR c.whatsapp_marketing_opt_out_at IS NOT NULL
           OR l.marketing_consent='opted_out' THEN 'currently_opted_out'
         WHEN c.mode<>'ai' OR c.takeover_by IS NOT NULL THEN 'currently_staff_managed'
         WHEN l.is_closed OR COALESCE(l.appointment_status,'none') IN ('set','visited','confirmed','booked','completed')
           THEN 'currently_booked_or_closed'
         WHEN NULLIF(BTRIM(r.content),'') IS NULL OR r.content LIKE '📎 [%sent a WhatsApp message that could not be displayed]%'
           THEN 'unsupported_inbound'
         WHEN EXISTS(SELECT 1 FROM messages q WHERE q.contact_id=c.id AND q.role='assistant'
            AND q.created_at>=r.created_at-INTERVAL '24 hours' AND q.whatsapp_message_id IS NOT NULL
            AND (q.delivery_status IS NULL OR q.delivery_status IN ('pending','sent','delivered','read'))
            AND q.content ~* '(RM[[:space:]]*[0-9]|(price|pricing|cost|promo|package|harga|价格|價錢|价钱|优惠|套餐|配套).{0,80}[0-9]{2,4})')
           THEN 'existing_text_quote_detected'
         ELSE 'no_recorded_decision_requires_review' END AS outcome
       FROM recent r JOIN contacts c ON c.id=r.contact_id
       JOIN whatsapp_sender_accounts sa ON sa.id=c.whatsapp_sender_id
       LEFT JOIN LATERAL (SELECT marketing_consent,is_closed,appointment_status FROM leads
         WHERE contact_id=c.id ORDER BY created_at DESC,id DESC LIMIT 1) l ON TRUE
       WHERE c.channel='whatsapp' AND sa.sender_key IN ('neutro','neutro_secondary')
         AND r.source_at<=NOW()-INTERVAL '24 hours'
     ), decisions AS (
       SELECT reason,COUNT(*)::int AS count FROM standalone_pricing_reminder_decisions
       WHERE created_at>=NOW()-INTERVAL '7 days' GROUP BY reason
     )
     SELECT COALESCE((SELECT jsonb_object_agg(reason,count) FROM decisions),'{}'::jsonb) AS decisions,
       COALESCE((SELECT jsonb_object_agg(outcome,n) FROM
         (SELECT outcome,COUNT(*)::int n FROM expired GROUP BY outcome) counts),'{}'::jsonb) AS expired,
       (SELECT COUNT(*)::int FROM messages WHERE pricing_reminder_anchor_id IS NOT NULL
          AND created_at>=NOW()-INTERVAL '7 days' AND delivery_status IN ('delivered','read')) AS delivered
   `);
   return result.rows?.[0]||{decisions:{},expired:{},delivered:0};
 }

module.exports={getStatusSummary,ELIGIBLE_SQL,buildEligibleSql,listCandidates,listCandidateTimingHints,listDiscoveryCandidates,stillEligible,claim,claimAdditional,deferUnsent,cancelExpiredTiming,resumeDeferred,recordDecision,listRecentStaffImages,listUnresolvedSecondaryBillingHolds};
