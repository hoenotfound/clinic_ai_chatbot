"use strict";
const { temporarySavingsUntil } = require("../utils/neonTemporarySavings");
const {deliveryOnlySql,deliveryOnlyEnabled}=require("../utils/whatsappSecondaryDeliveryOnly");
const { runFollowUpRead } = require("../utils/namedFollowUpRead");
// Never share primary Neutro marketing templates, opt-in or billing entries.
// Exact one-shot sender, contact, inbound and template authorization required.
const {pool}=require("../db/db");
const {recordSecondaryDueDecision}=require("../utils/refreshWakeDiagnostics");
const {sequenceAllowedSql,treatmentConsentSql,unsentMarketingValidationSql,recoverableMarketingAttemptSql}=require("../utils/whatsappSecondaryFollowUpEligibility");
const {temporaryStaffConversationSql}=require("../utils/temporaryStaffConversation");
const {marketingReplyAnchorSql,latestUnresolvedStaffSql,recentStaffReplySql}=require("../utils/whatsappSecondaryStaffReplyPolicy");
const {pendingCancellationFollowupAllowedSql}=require("../utils/appointmentCancellationSafety");
const contactsRepo=require("../db/contactsRepo");
const messagesRepo=require("../db/messagesRepo");
const configRepo=require("../db/configRepo");
const {latestMarketingIntentMatches}=require("./whatsappSecondaryFollowUpDecision");
const policy=require("./whatsappSecondaryPolicyService");
const tools=require("./whatsappTemplateService");
const generalSql=require("./neutroSecondaryGeneralMarketingSql");
const {pinned:pinnedGeneralTemplate}=require("./neutroSecondaryGeneralMarketingTemplates");
const {sendSecondaryStaffText}=require("./whatsappSecondaryStaffDispatch");
const {deferProvenUnsent,reclaimClause,marketingRecoveryReclaimClause,deferredRetryAtSql,DEFERRED_READY_PREDICATE}=require("./whatsappSecondaryPreSendDeferral");
const {secondaryAutomationActivation,secondaryAutomationEligibleSql,adsOnlyEligibleSql,
  reviewedContactFollowupGuardSql,originalAdsOnlyCutoff,secondaryAutomationAttentionAllowedSql }=require("./whatsappSecondaryAdsOnlyEligibility");
const {clinicalFollowUpAnchorAllowedSql}=require("../utils/aiReviewPolicy");
const { pendingAcceptedAppointmentAllowedSql }=require("../utils/pendingAcceptedAppointmentFollowUp");
const {secondaryAdsOnlyFullAiMode}=require("./whatsappSenderActivationGate");
const {detectConversationLanguage}=require("../utils/chatLanguage");
const realtimeEvents=require("../utils/realtimeEvents");
const {reviewedUnknownGateCandidateSql}=require("../utils/whatsappSecondaryReviewedUnknownSend");
const {deriveSecondaryPotentialDueSql,createSecondaryDueScheduler,scopeSecondaryDueSql,
 hasSecondaryClinicQuietHoursGuard}=
 require("../utils/secondaryDueTimeScheduler");

// Select a locale only from actual sender-owned customer text. Do not infer
// Malay from Latin characters or silently send English to an unknown speaker.
function customerTemplateLocale(messages, preference=null){
 const detected=detectConversationLanguage(Array.isArray(messages)?messages:[],null,preference);
 return detected==="zh"?"zh_CN":detected==="en"?"en_US":detected==="ms"?"ms":null;
}

const SLOTS=new Set([48,66,96,144]);
const EXTENDED_SLOTS=new Set([96,144]);
function extendedEnabled(env=process.env){
 return enabled(env) && env.WHATSAPP_SECONDARY_EXTENDED_DAY4_DAY6_ENABLED==="true";
}
function enabled(env=process.env){
 return Boolean(secondaryAutomationActivation(env)) &&
   env.PR395_STAGING_MODE!=="true" &&
   env.WHATSAPP_PAID_SECONDARY_AUTOMATION_MODE_ENABLED==="true" &&
   ((env.WHATSAPP_PAID_SECONDARY_PARITY_MODE_ENABLED==="true" &&
     env.WHATSAPP_SECONDARY_STAFF_SEND_ENABLED==="true") ||
     secondaryAdsOnlyFullAiMode(env)) &&
   env.WHATSAPP_PAID_SECONDARY_LIVE_RECEIVER_ENABLED==="true" &&
   env.WHATSAPP_PAID_SECONDARY_HISTORY_RECEIVER_ENABLED!=="true" &&
   env.WHATSAPP_SECONDARY_AI_SEND_ENABLED==="true" &&
   (deliveryOnlyEnabled(env)||env.WHATSAPP_SECONDARY_SERVICE_CHARGES_ACKNOWLEDGED==="true") &&
   env.WHATSAPP_SECONDARY_POLICY_EVALUATION_ENABLED==="true" &&
   (deliveryOnlyEnabled(env)||env.WHATSAPP_SECONDARY_MANUAL_RECONCILIATION_ENABLED==="true") &&
   (deliveryOnlyEnabled(env)||env.WHATSAPP_SECONDARY_BILLING_RESERVATIONS_ENABLED==="true") &&
   env.WHATSAPP_SECONDARY_RECEIPT_STAGING_ENABLED==="true" &&
   env.WHATSAPP_COEXISTENCE_ENABLED==="true" &&
   env.WHATSAPP_SECONDARY_CLINIC_CONTENT_SOURCE==="primary" &&
   env.WHATSAPP_SECONDARY_SHARED_CLINIC_CONTENT_APPROVED==="true" &&
   typeof env.WHATSAPP_SECONDARY_TOKEN==="string" &&
   env.WHATSAPP_SECONDARY_TOKEN.trim().length>0 &&
   env.WHATSAPP_SECONDARY_MARKETING_FOLLOWUPS_ENABLED==="true" &&
   (deliveryOnlyEnabled(env)||env.WHATSAPP_SECONDARY_MARKETING_BILLING_APPROVED==="true") &&
   env.WHATSAPP_SECONDARY_TEMPLATE_SEND_ENABLED==="true" &&
   (deliveryOnlyEnabled(env)||env.WHATSAPP_SECONDARY_AUTO_RECONCILE_BILLABLE_ENABLED==="true") &&
   env.WHATSAPP_SECONDARY_RECEIPT_INGRESS_ENABLED==="true" &&
   env.WHATSAPP_SECONDARY_FOLLOWUPS_ENABLED==="true" &&
   env.WHATSAPP_SECONDARY_OUTBOUND_TRANSPORT_ENABLED==="true" &&
   (deliveryOnlyEnabled(env)||env.WHATSAPP_SECONDARY_AUTO_RECONCILE_ENABLED==="true");
}

 // Anchor 48h/66h to the first verified sender-owned business reply,
 // matching the primary WhatsApp session, not a later customer message.
const FIRST_REPLY_SQL=marketingReplyAnchorSql();

// Guard current message intent at discovery AND at the last provider recheck.
// The same SQL is inherited by the separately disabled Day4/Day6 path.
const MARKETING_CUSTOMER_INTENT_SQL=String.raw`
 AND COALESCE(inbound.last_customer_text,'') !~* '(health[[:space:]]+professional[[:space:]]+program|business[[:space:]]+(collaboration|partnership)|医疗专业人员|醫療專業人員|商务合作|商業合作|邀请.{0,50}zoom|邀請.{0,50}zoom)'
 -- Asking whether there is a branch nearer home is not a withdrawal.
`;
// Legacy ads-only proof includes historical and cross-number safety checks.
// Calculate that unchanged predicate once per recent contact instead of
// repeatedly for each configured marketing language and follow-up slot.
const LEGACY_AD_PROOF_SQL=adsOnlyEligibleSql("c","$8");
const MARKETING_AUTOMATION_ELIGIBLE_SQL=
 secondaryAutomationEligibleSql("c","$6","inbound","$7","$8")
 .replace(LEGACY_AD_PROOF_SQL,"recent_contact.legacy_ads_eligible");
// Schedule ordinary marketing templates only after a genuine 24-hour
// inactivity period following the latest verified customer reply. A 66h
// invitation also waits 18h after any accepted 48h from the same session.
// These dynamic timings MUST NOT apply to the Day4/Day6 verified ad path.
function ordinaryMarketingDueSql(slotAlias){
 return `GREATEST(
   first_reply.at+${slotAlias}.slot_hours*INTERVAL '1 hour',
   inbound.created_at+INTERVAL '24 hours',
   CASE WHEN ${slotAlias}.slot_hours=66 THEN
     COALESCE((
       SELECT MAX(prior48.completed_at)+INTERVAL '18 hours'
       FROM whatsapp_sender_marketing_followup_attempts prior48
       WHERE prior48.sender_id=sa.id AND prior48.contact_id=c.id
         AND prior48.slot_hours=48 AND prior48.status='accepted'
         AND prior48.claimed_at>=first_reply.at
         AND prior48.claimed_at<first_reply.at+INTERVAL '167 hours'
     ),first_reply.at+INTERVAL '66 hours')
   ELSE first_reply.at+${slotAlias}.slot_hours*INTERVAL '1 hour' END
 )`;
}
const ORDINARY_MARKETING_DUE_SQL=ordinaryMarketingDueSql("rule");
const ORDINARY_NEWER_DUE_SQL=ordinaryMarketingDueSql("newer");
const CANDIDATES_SQL=`
 SELECT c.id AS contact_id,c.channel,c.whatsapp_number,c.whatsapp_sender_id,c.reply_language_preference,
   sa.sender_key AS whatsapp_sender_key,
   sa.meta_phone_number_id AS whatsapp_sender_phone_number_id,
   sa.meta_account_id AS whatsapp_sender_account_id,
   sc.id AS conversation_id,sa.id AS sender_id,
   inbound.id AS inbound_id,inbound.created_at AS inbound_at,
   inbound.customer_messages,
   rule.slot_hours,rule.template_name,rule.language_code,
   rule.template_signature,rule.updated_at AS rule_updated_at,
   lead.treatment_interest
 FROM whatsapp_sender_marketing_followup_rules rule
 JOIN whatsapp_sender_accounts sa ON sa.id=rule.sender_id
   AND sa.state='active' AND sa.sender_key=$1
   AND sa.meta_phone_number_id=$2 AND sa.meta_account_id=$3
 -- For 48h/66h, the first verified reply must occur within 24h of
 -- the inbound, and can be no more than eight hours overdue. A five-day
 -- shortlist safely covers 66+24+8 hours of possible sessions.
 -- Day4/Day6 instead starts from a verified ad-origin within eight days
 -- below. Sender, consent, staff, booking, billing and one-shot checks still
 -- independently authorize sends.
 JOIN (
   WITH recent_seed AS MATERIALIZED (
     SELECT DISTINCT recent.contact_id
     FROM messages recent
     WHERE recent.created_at > $4::timestamptz - INTERVAL '5 days'
       AND recent.role='user'
       AND recent.whatsapp_message_id IS NOT NULL
        -- Exclude contacts that cannot meet the identical outer sender,
        -- ownership and consent predicates before the legacy-ad lookup.
        AND EXISTS (
          SELECT 1 FROM contacts seed_contact
          JOIN whatsapp_sender_accounts seed_sender
            ON seed_sender.id=seed_contact.whatsapp_sender_id
          WHERE seed_contact.id=recent.contact_id
            AND seed_sender.state='active' AND seed_sender.sender_key=$1
            AND seed_sender.meta_phone_number_id=$2 AND seed_sender.meta_account_id=$3
            AND seed_contact.channel='whatsapp' AND seed_contact.mode='ai'
            AND seed_contact.takeover_by IS NULL
            AND seed_contact.whatsapp_opt_in_at IS NOT NULL
            AND NULLIF(BTRIM(seed_contact.whatsapp_opt_in_source),'') IS NOT NULL
            AND seed_contact.whatsapp_opt_out_at IS NULL
            AND seed_contact.whatsapp_marketing_opt_out_at IS NULL
        )
       -- This shortlist cannot authorize any recipient. All current
       -- consent, sender, appointment and billing checks remain below.
       AND EXISTS (
         SELECT 1 FROM leads consent_seed
         WHERE consent_seed.contact_id=recent.contact_id
           AND consent_seed.marketing_consent='opted_in'
       )
   ), verified_seed AS MATERIALIZED (
     SELECT recent_seed.contact_id,
       CASE WHEN $7::text='all_contacts'
         THEN ${LEGACY_AD_PROOF_SQL}
         ELSE FALSE END AS legacy_ads_eligible
     FROM recent_seed JOIN contacts c ON c.id=recent_seed.contact_id
   )
   SELECT contact_id,legacy_ads_eligible FROM verified_seed
 ) recent_contact ON TRUE
 JOIN whatsapp_sender_conversations sc ON sc.sender_id=sa.id
   AND sc.state='bound' AND sc.contact_id=recent_contact.contact_id
 JOIN contacts c ON c.id=sc.contact_id AND c.whatsapp_sender_id=sa.id
   AND c.channel='whatsapp' AND c.whatsapp_number=sc.customer_wa_id
 JOIN LATERAL(
   SELECT m.id,m.created_at,m.source_created_at,m.whatsapp_message_id,m.role,
     m.content,m.content AS last_customer_text, ARRAY(
     SELECT LEFT(recent.content,500) FROM messages recent
     JOIN whatsapp_sender_message_context recent_ctx
       ON recent_ctx.message_id=recent.id AND recent_ctx.conversation_id=sc.id
     WHERE recent.contact_id=c.id AND recent.role='user'
       AND recent.whatsapp_message_id IS NOT NULL
       AND NOT EXISTS(SELECT 1 FROM whatsapp_sender_coexistence_history_messages imported
         WHERE imported.sender_id=sa.id AND imported.message_id=recent.id)
     ORDER BY recent.created_at DESC,recent.id DESC LIMIT 8
   ) AS customer_messages FROM messages m
   JOIN whatsapp_sender_message_context mc ON mc.message_id=m.id
     AND mc.conversation_id=sc.id
   WHERE m.contact_id=c.id AND m.role='user' AND m.whatsapp_message_id IS NOT NULL
     AND NOT EXISTS(SELECT 1 FROM whatsapp_sender_coexistence_history_messages h
       WHERE h.sender_id=sa.id AND h.message_id=m.id)
   ORDER BY m.created_at DESC,m.id DESC LIMIT 1
 ) inbound ON TRUE
 ${FIRST_REPLY_SQL}
 -- A signed sender-owned customer choice outranks an older ad-inferred
 -- CRM treatment. This is NOT consent: the independently recorded MARKETING
 -- consent below must still match the effective treatment exactly. A stopped
 -- or ambiguous choice continues to block the entire marketing sequence.
 LEFT JOIN whatsapp_sender_followup_treatment_state verified_choice
   ON verified_choice.sender_id=sa.id
  AND verified_choice.contact_id=c.id
  AND verified_choice.source_message_id<=inbound.id
 JOIN LATERAL(
   SELECT l.id,l.marketing_consent,
     CASE WHEN verified_choice.status='selected' AND
        NULLIF(BTRIM(verified_choice.treatment_name),'') IS NOT NULL
       THEN verified_choice.treatment_name
       ELSE l.treatment_interest END AS treatment_interest,
     l.is_closed,l.appointment_status,stage.system_key AS stage_key
   FROM leads l LEFT JOIN pipeline_stages stage ON stage.id=l.stage_id
   WHERE l.contact_id=c.id ORDER BY l.created_at DESC,l.id DESC LIMIT 1
 ) lead ON TRUE
 WHERE rule.enabled=TRUE AND (${deliveryOnlySql()} OR rule.operator_billing_approved=TRUE)
   AND rule.slot_hours IN(48,66)
   AND ${MARKETING_AUTOMATION_ELIGIBLE_SQL}
   -- Refuse stopped or ambiguous customer choices. For a verified change
   -- from 3D to 9D, the effective service above becomes 9D, but only a
   -- separate 9D-scoped MARKETING consent below can authorize any reminder.
   -- Neither the ad name nor an old 3D consent is sufficient.
   AND NOT EXISTS(
     SELECT 1 FROM whatsapp_sender_followup_treatment_state decision_hold
     WHERE decision_hold.sender_id=sa.id AND decision_hold.contact_id=c.id
       AND decision_hold.source_message_id<=inbound.id
       AND (decision_hold.status IN('declined','deferred','ambiguous')
         OR (decision_hold.status='selected' AND
           LOWER(BTRIM(decision_hold.treatment_name))
             IS DISTINCT FROM LOWER(BTRIM(lead.treatment_interest))))
   )
   -- A negative phrase in a verified 3D-to-9D switch is not a refusal.
   -- If persistence fails, keep the conservative lexical send hold.
   AND (
     COALESCE(inbound.last_customer_text,'') !~* '(算了.{0,20}(不要|不用)|(暂时|暫時)?(不要了|不用了|不需要了|不做了|不考虑了|不考慮了)|没兴趣|沒興趣|not interested|no longer interested|tak berminat)'
     OR EXISTS(
       SELECT 1 FROM whatsapp_sender_followup_treatment_state explicit_switch
       WHERE explicit_switch.sender_id=sa.id AND explicit_switch.contact_id=c.id
         AND explicit_switch.source_message_id=inbound.id
         AND explicit_switch.status='selected'
     )
   )
   AND ${reviewedContactFollowupGuardSql("c","inbound")}
   AND ${pendingAcceptedAppointmentAllowedSql("c")}
   AND ${sequenceAllowedSql()}
   ${MARKETING_CUSTOMER_INTENT_SQL}
   AND NOT ${temporaryStaffConversationSql('c','inbound')}
   AND ${pendingCancellationFollowupAllowedSql('c')}
   AND c.mode='ai' AND c.takeover_by IS NULL
   AND ${secondaryAutomationAttentionAllowedSql("c","inbound")}
   AND ${clinicalFollowUpAnchorAllowedSql("c","inbound")}
   AND c.whatsapp_opt_in_at IS NOT NULL
   AND NULLIF(BTRIM(c.whatsapp_opt_in_source),'') IS NOT NULL
   AND c.whatsapp_opt_out_at IS NULL AND c.whatsapp_marketing_opt_out_at IS NULL
   AND lead.marketing_consent='opted_in' AND lead.is_closed=FALSE
   AND NULLIF(BTRIM(lead.treatment_interest),'') IS NOT NULL
   AND COALESCE(lead.appointment_status,'none')
     NOT IN('set','visited','confirmed','booked','completed')
   AND COALESCE(lead.stage_key,'')
     NOT IN('appointment_set','visited','confirmed','booked','completed')
   -- Only explicit, message-linked marketing opt-in belonging to this
   -- sender conversation; imported history or CTWA prefill alone is NOT proof.
   AND ${treatmentConsentSql()}
   -- The 20h invitation already asks for an assessment. Only send a
   -- second booking invitation at 66h after a verified customer re-engages
   -- following the first normal AI reply in this sender conversation.
   AND (rule.slot_hours<>66 OR EXISTS (
     SELECT 1 FROM messages engaged
     JOIN whatsapp_sender_message_context engaged_context
       ON engaged_context.message_id=engaged.id
       AND engaged_context.conversation_id=sc.id
     WHERE engaged.contact_id=c.id AND engaged.role='user'
       AND engaged.whatsapp_message_id IS NOT NULL
       AND engaged.created_at>first_reply.at
       AND engaged.created_at<=$4::timestamptz
       AND NOT EXISTS (
         SELECT 1 FROM whatsapp_sender_coexistence_history_messages imported_engagement
         WHERE imported_engagement.sender_id=sa.id
           AND imported_engagement.message_id=engaged.id
       )
   ) OR (
     $7::text='all_contacts' AND recent_contact.legacy_ads_eligible=FALSE
     AND EXISTS (
       SELECT 1 FROM messages earlier_ai
       JOIN whatsapp_sender_message_context earlier_ai_context
         ON earlier_ai_context.message_id=earlier_ai.id
         AND earlier_ai_context.conversation_id=sc.id
       WHERE earlier_ai.contact_id=c.id AND earlier_ai.role='assistant'
         AND earlier_ai.whatsapp_message_id IS NOT NULL
         AND earlier_ai.sent_by_username IS NULL
         AND earlier_ai.is_automated_follow_up IS DISTINCT FROM TRUE
         AND earlier_ai.created_at<inbound.created_at
         AND earlier_ai.created_at>=inbound.created_at-INTERVAL '7 days'
         AND NOT EXISTS (
           SELECT 1 FROM whatsapp_sender_coexistence_history_messages earlier_imported
           WHERE earlier_imported.sender_id=sa.id AND earlier_imported.message_id=earlier_ai.id
         )
         AND EXISTS (
           SELECT 1 FROM messages earlier_customer
           JOIN whatsapp_sender_message_context earlier_customer_context
             ON earlier_customer_context.message_id=earlier_customer.id
             AND earlier_customer_context.conversation_id=sc.id
           WHERE earlier_customer.contact_id=c.id AND earlier_customer.role='user'
             AND earlier_customer.whatsapp_message_id IS NOT NULL
             AND earlier_customer.created_at<=earlier_ai.created_at
             AND earlier_customer.created_at>earlier_ai.created_at-INTERVAL '24 hours'
             AND NOT EXISTS (
               SELECT 1 FROM whatsapp_sender_coexistence_history_messages earlier_history
               WHERE earlier_history.sender_id=sa.id
                 AND earlier_history.message_id=earlier_customer.id
             )
         )
     )
   ))
   -- For ad-originated sessions first_reply is the original AI response.
   -- For all_contacts non-ad conversations it is instead anchored to the
   -- latest inbound; that cannot prove re-engagement by itself. Require a
   -- genuine earlier inbound + normal, sender-owned AI reply in the SAME
   -- bound conversation before the latest customer response.
   -- Five accepted follow-ups is the maximum across the 2/6/20h service
   -- steps AND all marketing templates for a completely silent customer.
   -- An actual later sender-owned customer reply resets the silence guard;
   -- it does not bypass consent, opt-out, booking or billing checks.
   AND (
     EXISTS (
       SELECT 1 FROM messages engagement
       JOIN whatsapp_sender_message_context engagement_context
         ON engagement_context.message_id=engagement.id
         AND engagement_context.conversation_id=sc.id
       WHERE engagement.contact_id=c.id AND engagement.role='user'
         AND engagement.whatsapp_message_id IS NOT NULL
         AND engagement.created_at>first_reply.at
         AND engagement.created_at<=$4::timestamptz
         AND NOT EXISTS (
           SELECT 1 FROM whatsapp_sender_coexistence_history_messages imported_engagement
           WHERE imported_engagement.sender_id=sa.id
             AND imported_engagement.message_id=engagement.id
         )
     )
     OR (
       (SELECT COUNT(*) FROM whatsapp_sender_followup_attempts service_sent
        WHERE service_sent.sender_id=sa.id
          AND service_sent.contact_id=c.id
          AND service_sent.status='accepted'
          AND service_sent.claimed_at>=first_reply.at
          AND service_sent.claimed_at<first_reply.at+INTERVAL '167 hours')
       +
       (SELECT COUNT(*) FROM whatsapp_sender_marketing_followup_attempts marketing_sent
        WHERE marketing_sent.sender_id=sa.id
          AND marketing_sent.contact_id=c.id
          AND marketing_sent.status='accepted'
          AND marketing_sent.claimed_at>=first_reply.at
          AND marketing_sent.claimed_at<first_reply.at+INTERVAL '167 hours')
     ) < 5
   )
   -- Late replies may delay a template, but cannot make the 48h
   -- message overtake 66h or the 66h message overtake Day4.
   AND (rule.slot_hours NOT IN(48,66) OR
     ${ORDINARY_MARKETING_DUE_SQL} <
       first_reply.at+
       (CASE WHEN rule.slot_hours=48 THEN INTERVAL '66 hours'
             ELSE INTERVAL '96 hours' END))
   AND $4::timestamptz < first_reply.at+INTERVAL '167 hours'
   AND EXTRACT(HOUR FROM ($4::timestamptz AT TIME ZONE 'Asia/Kuala_Lumpur'))
     BETWEEN 7 AND 23
   AND ${ORDINARY_MARKETING_DUE_SQL}<=$4::timestamptz
   AND ${ORDINARY_MARKETING_DUE_SQL}
     >$4::timestamptz-INTERVAL '8 hours'
   AND inbound.created_at>$4::timestamptz-INTERVAL '7 days'
   AND inbound.created_at<=$4::timestamptz-INTERVAL '24 hours'
   AND NOT EXISTS (
     SELECT 1 FROM whatsapp_sender_marketing_followup_rules newer
     WHERE newer.sender_id=rule.sender_id AND newer.enabled=TRUE
       AND newer.language_code=rule.language_code
       AND newer.slot_hours>rule.slot_hours
       AND ${ORDINARY_NEWER_DUE_SQL}<=$4::timestamptz
   )
   -- A staff answer is not a permanent marketing ban. Wait until staff
   -- have been inactive for 24h and refuse any unresolved staff question
   -- or promised action. The original signed, treatment-scoped consent
   -- and sender-specific template restrictions remain mandatory.
   AND NOT ${recentStaffReplySql()}
   AND NOT ${latestUnresolvedStaffSql()}
   AND NOT EXISTS (
     SELECT 1 FROM whatsapp_sender_marketing_followup_attempts bad
     WHERE bad.sender_id=sa.id AND bad.contact_id=c.id
       AND bad.anchor_message_id=inbound.id
       AND bad.status IN('unknown','blocked')
       AND NOT ${unsentMarketingValidationSql('bad')}
       AND NOT (${deliveryOnlySql()} AND bad.status='unknown' AND bad.completed_at IS NOT NULL)
   )
   -- An actual customer reply changes the anchor, not the marketing
   -- session. A previous claimed or ambiguous slot must never be replayed.
   AND (rule.slot_hours NOT IN(48,66) OR NOT EXISTS (
     SELECT 1 FROM whatsapp_sender_marketing_followup_attempts same_session
     WHERE same_session.sender_id=sa.id
       AND same_session.contact_id=c.id
       AND same_session.slot_hours=rule.slot_hours
       AND same_session.anchor_message_id<>inbound.id
       AND same_session.claimed_at>=first_reply.at
       AND same_session.claimed_at<first_reply.at+INTERVAL '167 hours'
       AND same_session.status IN('claimed','accepted','unknown','blocked')
   ))
   AND NOT EXISTS (
     SELECT 1 FROM whatsapp_sender_marketing_followup_attempts attempted
     WHERE attempted.sender_id=sa.id AND attempted.contact_id=c.id
       AND attempted.anchor_message_id=inbound.id
       AND attempted.slot_hours=rule.slot_hours
       AND (${DEFERRED_READY_PREDICATE})
     AND NOT ${recoverableMarketingAttemptSql('attempted')}
   )
   -- Discovery must not consume a one-shot slot for an unreviewed hold.
   -- The billing reservation validates this evidence again under a lock.
   AND ${reviewedUnknownGateCandidateSql("c","sa")}
   AND (${deliveryOnlySql()} OR NOT EXISTS(SELECT 1 FROM whatsapp_sender_billing_gates discovery_gate
     WHERE discovery_gate.sender_id=sa.id AND discovery_gate.owner_contact_id=c.id
       AND discovery_gate.state IN ('reserved','awaiting_pricing')))
   AND (${deliveryOnlySql()} OR NOT EXISTS(SELECT 1 FROM whatsapp_sender_billing_alarms discovery_alarm
     WHERE discovery_alarm.sender_id=sa.id))
   -- The RM68 event is a different 90-minute offer from the standing RM388
   -- Pulse Wave template. Skip unapproved generic 48h/66h/Day4/Day6
   -- templates for this verified RM68 session (also on pre-send rechecks).
   AND NOT EXISTS (
     SELECT 1 FROM messages event_reply
     WHERE event_reply.contact_id=c.id AND event_reply.role='assistant'
       AND event_reply.created_at>=first_reply.at
       AND event_reply.created_at<first_reply.at+INTERVAL '167 hours'
       AND (
          (event_reply.content LIKE '%我们目前推出【胸部专业检查 + 脉冲波疏通乳腺护理】%'
           AND event_reply.content LIKE '%首次体验只需 RM68%')
          OR (event_reply.content LIKE '%Our limited-time breast wellness assessment + gentle pulse wave care offer%'
              AND event_reply.content LIKE '%First trial: RM68%')
          OR (event_reply.content LIKE '%Promosi terhad penilaian kesejahteraan payudara + penjagaan gelombang denyutan lembut%'
              AND event_reply.content LIKE '%Percubaan pertama: RM68%')
        )
   )
 ORDER BY inbound.created_at,c.id,rule.slot_hours,rule.language_code LIMIT $5
`;
// This read-only hint keeps every candidate consent, sender and billing rule
// while looking ahead to the next sendable slot. The actual candidate selector
// and pre-send policy recheck still exclusively authorize messages.
const POTENTIAL_DUE_SQL=deriveSecondaryPotentialDueSql(CANDIDATES_SQL,{
 fromTable:"whatsapp_sender_marketing_followup_rules",
 dueExpression:ORDINARY_MARKETING_DUE_SQL,
 retryAtExpression:deferredRetryAtSql("whatsapp_sender_marketing_followup_attempts","inbound.id"),
 deferredReadyPredicate:DEFERRED_READY_PREDICATE,
 quietWindowEndMarker:"   AND inbound.created_at>$4::timestamptz-INTERVAL '7 days'",
});
// Day4/Day6 remain anchored to the first verified reply in the seven-day
// ad-originated session, never the latest customer inbound. Delivery-only
// intentionally discards pricing metadata (PR #767). Its exact signed,
// matched receipt proves delivery evidence, not free pricing or consent.
// Explicit historical pricing conflicts remain disqualifying.
const EXTENDED_SESSION_SQL=`
 JOIN LATERAL(
  SELECT origin.id AS origin_id, reply.created_at AS first_reply_at
  FROM whatsapp_free_entry_referrals referral
  JOIN messages origin ON origin.id=referral.origin_message_id
    AND origin.contact_id=c.id AND origin.role='user'
    AND origin.whatsapp_message_id IS NOT NULL
  JOIN whatsapp_sender_message_context origin_context
    ON origin_context.message_id=origin.id AND origin_context.conversation_id=sc.id
  JOIN LATERAL(
    SELECT first.id,first.created_at,first.whatsapp_message_id
    FROM messages first
    JOIN whatsapp_sender_message_context reply_context
      ON reply_context.message_id=first.id AND reply_context.conversation_id=sc.id
    WHERE first.contact_id=c.id AND first.role='assistant'
      AND first.whatsapp_message_id IS NOT NULL
      AND first.sent_by_username IS NULL
      AND first.is_automated_follow_up IS DISTINCT FROM TRUE
      AND first.created_at>=origin.created_at
      AND first.created_at<origin.created_at+INTERVAL '24 hours'
    ORDER BY first.created_at,first.id LIMIT 1
  ) reply ON TRUE
  JOIN whatsapp_sender_status_receipts receipt ON receipt.sender_id=sa.id
    AND receipt.wamid=reply.whatsapp_message_id
    AND receipt.matched=TRUE AND ((receipt.pricing_type='free_entry_point'
    AND receipt.pricing_billable=FALSE) OR (${deliveryOnlySql()}
      AND receipt.pricing_type IS NULL AND receipt.pricing_billable IS NULL))
    AND receipt.delivery_status IN('sent','delivered','read')
    AND receipt.meta_phone_number_id=sa.meta_phone_number_id
    AND receipt.meta_account_id=sa.meta_account_id
  WHERE referral.contact_id=c.id AND referral.source_type='ad'
    AND (NULLIF(BTRIM(referral.ctwa_clid),'') IS NOT NULL
      OR NULLIF(BTRIM(referral.meta_ad_id),'') IS NOT NULL)
    AND origin.created_at >= $6::timestamptz
    AND NOT EXISTS (SELECT 1 FROM whatsapp_sender_coexistence_history_messages imported
      WHERE imported.sender_id=sa.id AND imported.message_id=origin.id)
    AND $4::timestamptz>=reply.created_at
    AND $4::timestamptz<reply.created_at+INTERVAL '167 hours'
    AND NOT EXISTS(SELECT 1 FROM whatsapp_sender_status_receipts conflict
      WHERE conflict.sender_id=sa.id AND conflict.wamid=reply.whatsapp_message_id
        AND (conflict.delivery_status='failed' OR (
          NOT (${deliveryOnlySql()} AND conflict.pricing_type IS NULL
            AND conflict.pricing_billable IS NULL)
          AND (conflict.pricing_billable IS DISTINCT FROM FALSE
            OR conflict.pricing_type IS DISTINCT FROM 'free_entry_point'))))
  ORDER BY reply.created_at,origin.id LIMIT 1
 ) qualified_session ON TRUE
`;
// An earlier Day4/Day6 attempt cancelled *before Meta* must not suppress
// a different future slot. Only sender-bound proof that the saved message
// was never sent may clear this blocker. Unknown outcomes and actual provider
// failures retain all normal review and one-shot protections.
const PROVEN_CANCELLED_MARKETING_ATTEMPT_SQL=`
 bad.status='blocked'
 AND bad.error_code='secondary_pre_provider_cancelled'
 AND EXISTS (
   SELECT 1 FROM messages cancelled
   JOIN whatsapp_sender_billing_attempts rejected
     ON rejected.sender_id=bad.sender_id
     AND rejected.contact_id=bad.contact_id
     AND rejected.message_id=cancelled.id
   WHERE cancelled.id=bad.message_id
     AND cancelled.contact_id=bad.contact_id
     AND cancelled.role='assistant'
     AND cancelled.delivery_status='cancelled'
     AND cancelled.whatsapp_message_id IS NULL
     AND cancelled.whatsapp_accepted_at IS NULL
     AND rejected.state='rejected' AND rejected.wamid IS NULL
     AND NOT EXISTS (
       SELECT 1 FROM whatsapp_sender_status_receipts receipt
       WHERE receipt.sender_id=rejected.sender_id
         AND receipt.reservation_id=rejected.reservation_id
     )
     AND NOT EXISTS (
       SELECT 1 FROM outbound_message_evidence outbound
       WHERE outbound.message_id=cancelled.id
     )
 )`;
const EXTENDED_CANDIDATES_SQL=CANDIDATES_SQL
 // Preserve the independent fixed Day4/Day6 ad-session deadlines.
 .replaceAll(ORDINARY_MARKETING_DUE_SQL,"first_reply.at+rule.slot_hours*INTERVAL '1 hour'")
 .replaceAll(ORDINARY_NEWER_DUE_SQL,"first_reply.at+newer.slot_hours*INTERVAL '1 hour'")
 // The verified ad session below is its own complete first-reply proof.
 // The 48/66h first-reply join anchors to contact creation for legacy leads
 // and would incorrectly exclude returning contacts who clicked a new ad.
 .replace(FIRST_REPLY_SQL,"")
 .replace("inbound.id AS inbound_id,inbound.created_at AS inbound_at,",
  "qualified_session.origin_id AS inbound_id,qualified_session.first_reply_at AS inbound_at,")
 .replace(") lead ON TRUE",") lead ON TRUE"+EXTENDED_SESSION_SQL)
 .replace("rule.slot_hours IN(48,66)","rule.slot_hours IN(96,144)\n   AND qualified_session.first_reply_at>=rule.updated_at")
 // Only Day4/Day6 needs a seven-day, verified ad-origin session. The
 // original broad scan starts from every recent WhatsApp inbound; instead
 // use its proven referral origin as a *shortlist* before the expensive
 // sender/reply/receipt joins. The complete signed session + Meta billing
 // and all customer-consent/appointment safeguards remain below unchanged.
 //
 // At most 167h after the first reply, and reply < origin+24h, means any
 // valid origin must be newer than 191h ago. Eight days is a conservative
 // superset, including the 8h overdue tolerance of the due-time hint.
 .replace(
   "FROM messages recent\n     WHERE recent.created_at > $4::timestamptz - INTERVAL '5 days'",
   `FROM whatsapp_free_entry_referrals seed_referral
     JOIN messages recent ON recent.id=seed_referral.origin_message_id
       AND recent.contact_id=seed_referral.contact_id
     WHERE seed_referral.source_type='ad'
       AND (NULLIF(BTRIM(seed_referral.ctwa_clid),'') IS NOT NULL
         OR NULLIF(BTRIM(seed_referral.meta_ad_id),'') IS NOT NULL)
       AND recent.created_at > $4::timestamptz - INTERVAL '8 days'`
 )
 .replaceAll("first_reply.at","qualified_session.first_reply_at")
 .replace("inbound.created_at>$4::timestamptz-INTERVAL '7 days'",
  "qualified_session.first_reply_at>$4::timestamptz-INTERVAL '7 days'")
 .replace("bad.anchor_message_id=inbound.id",`bad.anchor_message_id IS NOT NULL
       AND (bad.status='unknown' OR bad.message_id IS NOT NULL OR bad.wamid IS NOT NULL
         OR bad.claimed_at>=qualified_session.first_reply_at
         OR bad.anchor_message_id=qualified_session.origin_id)`)
 // Preserve the single-attempt ban for the *same* slot below. The shared
 // session blocker applies only to genuinely uncertain/unsent-unverified rows.
 .replace("bad.status IN('unknown','blocked')",
   "bad.status IN('unknown','blocked') AND NOT ("+
     PROVEN_CANCELLED_MARKETING_ATTEMPT_SQL+")")
 .replace("attempted.anchor_message_id=inbound.id",
  "attempted.anchor_message_id=qualified_session.origin_id")
 .replace("ORDER BY inbound.created_at,c.id,rule.slot_hours,rule.language_code LIMIT $5",
  `AND (${deliveryOnlySql()} OR NOT EXISTS(SELECT 1 FROM whatsapp_sender_billing_alarms alarm WHERE alarm.sender_id=sa.id))
   AND (${deliveryOnlySql()} OR NOT EXISTS(SELECT 1 FROM whatsapp_sender_billing_gates gate
      WHERE gate.sender_id=sa.id AND gate.owner_contact_id=c.id
        AND gate.state IN ('reserved','awaiting_pricing')))
   -- Old UNKNOWN outcomes are eligible only after a sender-bound staff
   -- review and one-shot authorization at the final billing reservation.
   -- Do not mark the old attempt as successful or replay its original media.
   -- Each verified seven-day ad session may receive up to four template
   -- reminders, even if the contact had prior successful ad sessions.
   AND NOT EXISTS(SELECT 1 FROM whatsapp_sender_marketing_followup_attempts other
      WHERE other.sender_id=sa.id AND other.contact_id=c.id
        AND other.slot_hours=rule.slot_hours
        AND other.claimed_at>=qualified_session.first_reply_at
        AND other.claimed_at<qualified_session.first_reply_at+INTERVAL '167 hours'
        AND other.status IN('accepted','unknown','blocked')
        AND NOT (other.anchor_message_id=qualified_session.origin_id
          AND ${recoverableMarketingAttemptSql('other')}))
   AND (SELECT COUNT(*) FROM whatsapp_sender_marketing_followup_attempts sent
      WHERE sent.sender_id=sa.id AND sent.contact_id=c.id
        AND sent.claimed_at>=qualified_session.first_reply_at
        AND sent.claimed_at<qualified_session.first_reply_at+INTERVAL '167 hours'
        AND sent.status='accepted')<4
  ORDER BY qualified_session.first_reply_at,c.id,rule.slot_hours,rule.language_code LIMIT $5`);

// Only freshly configured Day 4/6 rules may follow new ad sessions.
// An enabled rule never backfills earlier ad conversations.
const EXTENDED_POTENTIAL_DUE_SQL=deriveSecondaryPotentialDueSql(EXTENDED_CANDIDATES_SQL,{
  fromTable:"whatsapp_sender_marketing_followup_rules",
  dueExpression:"qualified_session.first_reply_at+rule.slot_hours*INTERVAL '1 hour'",
  retryAtExpression:deferredRetryAtSql("whatsapp_sender_marketing_followup_attempts","qualified_session.origin_id"),
  deferredReadyPredicate:DEFERRED_READY_PREDICATE,
  quietWindowEndMarker:"   AND qualified_session.first_reply_at>$4::timestamptz-INTERVAL '7 days'",
  orderMarker:"ORDER BY qualified_session.first_reply_at,c.id,rule.slot_hours,rule.language_code LIMIT $5",
});

// Recheck with the existing claim; sender, real inbound, consent and operator
// rule version must stay eligible. No second claim after Meta ambiguity.
const MARKETING_DISCOVERY_RESERVATION_GUARD=`   AND (${deliveryOnlySql()} OR NOT EXISTS(SELECT 1 FROM whatsapp_sender_billing_gates discovery_gate
     WHERE discovery_gate.sender_id=sa.id AND discovery_gate.owner_contact_id=c.id
       AND discovery_gate.state IN ('reserved','awaiting_pricing')))
`;
const RECHECK_SQL=CANDIDATES_SQL.replace(MARKETING_DISCOVERY_RESERVATION_GUARD,"").replace(
 `   AND NOT EXISTS (
     SELECT 1 FROM whatsapp_sender_marketing_followup_attempts attempted
     WHERE attempted.sender_id=sa.id AND attempted.contact_id=c.id
       AND attempted.anchor_message_id=inbound.id
       AND attempted.slot_hours=rule.slot_hours
       AND (${DEFERRED_READY_PREDICATE})
     AND NOT ${recoverableMarketingAttemptSql('attempted')}
   )`,
 `   AND EXISTS (
     SELECT 1 FROM whatsapp_sender_marketing_followup_attempts attempted
     WHERE attempted.sender_id=sa.id AND attempted.contact_id=c.id
       AND attempted.anchor_message_id=inbound.id
       AND attempted.slot_hours=rule.slot_hours AND attempted.status='claimed'
   )`
);
// Candidate discovery rejects every unsettled reservation. Rechecking an
// already-claimed slot must allow only its own new reservation, never another.
const EXTENDED_RECHECK_SQL=EXTENDED_CANDIDATES_SQL.replace(MARKETING_DISCOVERY_RESERVATION_GUARD,"").replace(
 "AND gate.state IN ('reserved','awaiting_pricing')))",
 `AND gate.state IN ('reserved','awaiting_pricing')
       AND NOT (gate.state='reserved' AND EXISTS (
         SELECT 1 FROM whatsapp_sender_marketing_followup_attempts own
         WHERE own.sender_id=sa.id AND own.contact_id=c.id
           AND own.anchor_message_id=qualified_session.origin_id
           AND own.slot_hours=rule.slot_hours AND own.status='claimed'
           AND own.message_id IS NOT NULL AND own.message_id=gate.message_id
       ))))`
).replace(
 `   AND NOT EXISTS (
     SELECT 1 FROM whatsapp_sender_marketing_followup_attempts attempted
     WHERE attempted.sender_id=sa.id AND attempted.contact_id=c.id
       AND attempted.anchor_message_id=qualified_session.origin_id
       AND attempted.slot_hours=rule.slot_hours
       AND (${DEFERRED_READY_PREDICATE})
     AND NOT ${recoverableMarketingAttemptSql('attempted')}
   )`,
 `   AND EXISTS (
     SELECT 1 FROM whatsapp_sender_marketing_followup_attempts attempted
     WHERE attempted.sender_id=sa.id AND attempted.contact_id=c.id
       AND attempted.anchor_message_id=qualified_session.origin_id
       AND attempted.slot_hours=rule.slot_hours AND attempted.status='claimed'
   )`
);
const SCOPED_RECHECK_SQL=generalSql.scopeMarketingRecheckSql(RECHECK_SQL,9,"recent");
const SCOPED_EXTENDED_RECHECK_SQL=generalSql.scopeMarketingRecheckSql(EXTENDED_RECHECK_SQL,9,"recent");
// Only a durably rejected billing reservation with no provider evidence can
// be marked cancelled. Keep the slot blocked so it is never blindly replayed.
async function finishProvenMarketingPreProviderCancellation({
 database,attemptId,messageId,contactId,result,
}){
 if(result?.preProviderCancelled!==true || result?.success!==false ||
    result?.unknown===true || result?.ambiguous===true || result?.wamid ||
    !Number.isSafeInteger(Number(attemptId)) ||
    !Number.isSafeInteger(Number(messageId)) ||
    !Number.isSafeInteger(Number(contactId)))return false;
 try{
  const done=await database.query(`
   WITH eligible AS MATERIALIZED (
     SELECT a.id
     FROM whatsapp_sender_marketing_followup_attempts a
     JOIN messages m ON m.id=a.message_id AND m.contact_id=a.contact_id
     JOIN whatsapp_sender_billing_attempts bill
       ON bill.message_id=m.id AND bill.contact_id=a.contact_id
       AND bill.sender_id=a.sender_id
     WHERE a.id=$1 AND a.message_id=$2 AND a.contact_id=$3
       AND a.status='claimed' AND m.role='assistant'
       AND m.delivery_status='unknown'
       AND m.whatsapp_message_id IS NULL AND m.whatsapp_accepted_at IS NULL
       AND bill.state='rejected' AND bill.wamid IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM whatsapp_sender_status_receipts receipt
         WHERE receipt.sender_id=bill.sender_id
           AND receipt.reservation_id=bill.reservation_id
       )
       AND NOT EXISTS (
         SELECT 1 FROM outbound_message_evidence outbound
         WHERE outbound.message_id=m.id
       )
     FOR UPDATE OF a,m
   ), cancelled AS (
     UPDATE messages m
     SET delivery_status='cancelled',
         delivery_error='Secondary marketing follow-up cancelled before Meta send.'
     WHERE m.id=$2 AND EXISTS(SELECT 1 FROM eligible)
     RETURNING m.id
   ), finished AS (
     UPDATE whatsapp_sender_marketing_followup_attempts a
     SET status='blocked',error_code='secondary_pre_provider_cancelled',
         completed_at=NOW()
     WHERE a.id=$1 AND a.status='claimed'
       AND EXISTS(SELECT 1 FROM cancelled)
     RETURNING a.id
   )
   SELECT id FROM finished`,[Number(attemptId),Number(messageId),Number(contactId)]);
  return done.rows?.length===1;
 }catch{return false;}
}
function approvedStaticMarketingTemplate(definition,expectedSignature){
 const normalized=tools.normalizeTemplate(definition);
 return normalized.status==="APPROVED" && normalized.category==="MARKETING" &&
   normalized.sendable===true &&
   normalized.header?.format!=="IMAGE" &&
   normalized.header?.format!=="VIDEO" &&
   normalized.variableFields.length===0 &&
   normalized.buttons.length===0 &&
   Boolean(normalized.body?.text) &&
   tools.templateSignature(normalized)===expectedSignature
     ?normalized:null;
}
async function runOnce({
 env=process.env,database=pool,now=new Date(),limit=10,
 contacts=contactsRepo,store=messagesRepo,templatePolicy=policy,
 send=sendSecondaryStaffText,fetchImpl=global.fetch,
 getConfig=()=>configRepo.getConfig(),
}={}){
 const pausedUntil=temporarySavingsUntil(env,new Date(now).getTime());
 if(pausedUntil)return{pausedUntil,attempted:0,accepted:0};
 const cutoff=secondaryAutomationActivation(env);
 if(!enabled(env)||!cutoff)return{disabled:true,attempted:0,accepted:0};
 const maxAttempts=Math.max(1,Math.min(20,Number(limit)||10));
 // A customer can have several configured languages but is only eligible
 // for ONE. Allow up to three candidate rows per slot, not extra attempts.
 const params=[env.WHATSAPP_SECONDARY_SENDER_KEY,
   env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID,env.WHATSAPP_SECONDARY_WABA_ID,
   now,maxAttempts*3,cutoff,env.WHATSAPP_SECONDARY_AUTOMATION_AUDIENCE,
   originalAdsOnlyCutoff(env)];
 const candidates=(await runFollowUpRead(database,pool,CANDIDATES_SQL,params,{env})).rows||[];
 if(generalSql.enabled(env)){
   const generic=(await runFollowUpRead(database,pool,generalSql.CANDIDATES_SQL,
     [...params,generalSql.activation(env)],{env})).rows||[];
   candidates.push(...generic);
 }
 if(extendedEnabled(env)){
   const extra=(await runFollowUpRead(database,pool,EXTENDED_CANDIDATES_SQL,params,{env})).rows||[];
   candidates.push(...extra);
 }
 let attempted=0,accepted=0;
 const intentMatches=entry=>latestMarketingIntentMatches({
  customerMessages:entry.customer_messages,
  treatmentInterest:entry.treatment_interest,
  clinicConfig:getConfig(),
 });
 for(const candidate of candidates){
  if(attempted>=maxAttempts)break;
  const slot=Number(candidate.slot_hours);
  const isGeneral=candidate.general_campaign===true;
  const approvedGeneral=isGeneral?pinnedGeneralTemplate(slot,candidate.language_code):null;
  if(!SLOTS.has(slot) ||
     (EXTENDED_SLOTS.has(slot) && !isGeneral && !extendedEnabled(env)) ||
     (isGeneral && (!generalSql.enabled(env) || !approvedGeneral ||
       approvedGeneral.name!==candidate.template_name ||
       !Number.isSafeInteger(Number(candidate.consent_id)) ||
       Number(candidate.consent_id)<=0)) ||
     (!isGeneral &&
       (customerTemplateLocale(candidate.customer_messages,candidate.reply_language_preference)!==candidate.language_code ||
        !intentMatches(candidate)))){
   recordSecondaryDueDecision("secondary_marketing","candidate_language_or_intent");continue;
  }
  const expectedSignature=isGeneral?approvedGeneral.signature:candidate.template_signature;
  const claimed=await database.query(
   `INSERT INTO whatsapp_sender_marketing_followup_attempts
     (sender_id,contact_id,anchor_message_id,slot_hours)
    VALUES($1,$2,$3,$4) ${isGeneral?reclaimClause("whatsapp_sender_marketing_followup_attempts"):marketingRecoveryReclaimClause()}`,
   [candidate.sender_id,candidate.contact_id,candidate.inbound_id,slot]);
  const id=claimed.rows?.[0]?.id;
  if(!id){recordSecondaryDueDecision("secondary_marketing","candidate_claim_conflict");continue;}
  attempted++;
  let savedMessageId=null;
  const fail=async code=>{
   // If a fresh customer message arrived AFTER discovery but before any
   // outbound message was saved, safely release only this unsent generic
   // claim. The later 24h inactivity window can then reschedule the slot.
   // No claim associated with a saved message or possible Meta send is ever
   // released or retried automatically.
   if(isGeneral && ["secondary_marketing_policy_changed",
     "secondary_marketing_policy_revoked"].includes(code)){
    try{
     const released=await database.query(
      `DELETE FROM whatsapp_sender_marketing_followup_attempts attempt
       WHERE attempt.id=$1 AND attempt.status='claimed'
         AND attempt.message_id IS NULL
         AND EXISTS(
           SELECT 1 FROM messages fresh
           JOIN whatsapp_sender_message_context sc_ctx
             ON sc_ctx.message_id=fresh.id
             AND sc_ctx.conversation_id=$3
           WHERE fresh.contact_id=$2 AND fresh.role='user'
             AND fresh.whatsapp_message_id IS NOT NULL
             AND fresh.created_at>=$4::timestamptz
             AND COALESCE(fresh.source_created_at,fresh.created_at)
               >NOW()-INTERVAL '24 hours'
             AND NOT EXISTS(
               SELECT 1 FROM whatsapp_sender_coexistence_history_messages imported
               WHERE imported.sender_id=attempt.sender_id
                 AND imported.message_id=fresh.id
             )
         ) RETURNING attempt.id`,
      [id,candidate.contact_id,candidate.conversation_id,now]);
     if(Number(released.rows?.[0]?.id)===Number(id))return;
    }catch{}
   }
   await database.query(
    savedMessageId===null
      ? "UPDATE whatsapp_sender_marketing_followup_attempts SET status='blocked',error_code=$2,completed_at=NOW() WHERE id=$1 AND status='claimed'"
      : "UPDATE whatsapp_sender_marketing_followup_attempts SET status='unknown',error_code=$2,completed_at=NOW() WHERE id=$1 AND status='claimed'",
    [id,String(code||"unconfirmed").slice(0,120)]).catch(()=>{});
  };
  const current=async()=>{
   if(EXTENDED_SLOTS.has(slot) && !isGeneral && !extendedEnabled(env))return false;
   if(isGeneral && !generalSql.enabled(env))return false;
   const query=isGeneral?generalSql.SCOPED_RECHECK_SQL:
     EXTENDED_SLOTS.has(slot)?SCOPED_EXTENDED_RECHECK_SQL:SCOPED_RECHECK_SQL;
   const queryParams=[params[0],params[1],params[2],
     new Date(),1000,cutoff,env.WHATSAPP_SECONDARY_AUTOMATION_AUDIENCE,
     originalAdsOnlyCutoff(env),...(isGeneral?[generalSql.activation(env)]:[]),
     candidate.contact_id];
   const result=await database.query(query,queryParams);
   return result.rows?.some(x=>
    Number(x.contact_id)===Number(candidate.contact_id) &&
    Number(x.inbound_id)===Number(candidate.inbound_id) &&
    Number(x.slot_hours)===slot &&
    String(x.rule_updated_at)===String(candidate.rule_updated_at) &&
    (isGeneral
      ? x.general_campaign===true &&
        Number(x.consent_id)===Number(candidate.consent_id) &&
        pinnedGeneralTemplate(slot,x.language_code)?.signature===expectedSignature
      : x.template_signature===expectedSignature &&
        customerTemplateLocale(x.customer_messages,x.reply_language_preference)===candidate.language_code &&
        intentMatches(x)) &&
    x.template_name===candidate.template_name &&
    x.language_code===candidate.language_code)===true;
  };
  try{
   if(!await current()){await fail("secondary_marketing_policy_changed");continue;}
   const contact=await contacts.getContactById(candidate.contact_id);
   if(contact?.whatsapp_sender_key!==env.WHATSAPP_SECONDARY_SENDER_KEY ||
      String(contact.whatsapp_sender_id)!==String(candidate.sender_id)){
    await fail("secondary_marketing_owner_changed");continue;
   }
   const validateTemplate=async()=>{
    const result=await templatePolicy.previewSecondaryTemplatePolicy(contact,{
     name:candidate.template_name,languageCode:candidate.language_code,
     treatmentInterest:isGeneral?null:candidate.treatment_interest,
     automatedMarketing:true,
     env,database,fetchImpl,now:new Date(),
    });
    if(result.policyAllowed!==true || result.template?.category!=="MARKETING"){
     recordSecondaryDueDecision("secondary_marketing",/consent|opt_in|opted_out/.test(String(result.code||""))?"template_consent_denied":"template_catalog_denied");
     return null;
    }
    const approved=approvedStaticMarketingTemplate(result.template.definition,expectedSignature);
    if(!approved)recordSecondaryDueDecision("secondary_marketing","template_signature_denied");
    return approved;
   };
   const template=await validateTemplate();
   if(!template){await fail("secondary_marketing_template_or_consent_unverified");continue;}
   if(!await current()){await fail("secondary_marketing_policy_revoked");continue;}
   const saved=await store.saveMessage(
    candidate.contact_id,"assistant",template.body.text,null,null,null,null,null,{
     whatsappTemplate:{
      automatedSecondaryMarketingFollowup:true,
      senderKey:env.WHATSAPP_SECONDARY_SENDER_KEY,slotHours:slot,
      anchorMessageId:candidate.inbound_id,
      templateSignature:expectedSignature,
      generalCampaign:isGeneral,
      consentId:isGeneral?candidate.consent_id:null,
      name:template.name,language:template.language,
     },
     isAutomatedFollowUp:true,initialDeliveryStatus:"unknown",
     initialDeliveryError:"Secondary marketing template attempted; provider delivery unconfirmed.",
    });
   savedMessageId=saved.id;
   await database.query(
    "UPDATE whatsapp_sender_marketing_followup_attempts SET message_id=$2 WHERE id=$1 AND status='claimed'",
    [id,saved.id]);
   const result=await send({
     contact,messageId:saved.id,text:"[approved-marketing-template]",
     origin:"marketing_followup",anchorMessageId:candidate.inbound_id,
     templateRequest:{
      name:template.name,languageCode:template.language,
      treatmentInterest:isGeneral?null:candidate.treatment_interest,
      expectedSignature,
      billingConfirmed:true,automatedMarketingApproved:true,
     },
     preSendCheck:async()=>await current() && Boolean(await validateTemplate()),
     dispatchTransport:async transport=>{
      // No Graph API call has happened when this final authorization fails.
      // Return an explicit pre-provider cancellation, never an ambiguous
      // provider outcome that would create a false billing hold.
      let allowed=false;
      try{
       allowed=await current() && Boolean(await validateTemplate());
      }catch{
       // A failed policy lookup also occurs before any provider request.
       // Never wrap the actual Meta send in this catch.
      }
      if(!allowed)
       return{success:false,preProviderCancelled:true,retryable:false};
      return transport.sendTemplatePayload(template.name,template.language,[]);
     },
   },{database,env,fetchImpl});
   if(result.success===true && /^wamid\./.test(String(result.wamid||"")) &&
      result.unknown!==true){
    await store.setWhatsappMessageId(saved.id,result.wamid,{
     preserveVerifiedSecondaryReceipt:true});
    const finalized=await database.query(
     "UPDATE whatsapp_sender_marketing_followup_attempts SET status='accepted',wamid=$2,completed_at=NOW() WHERE id=$1 AND status='claimed'",
     [id,result.wamid]);
    // A signed failed receipt may have moved a claimed slot to unknown
    // before Meta HTTP acceptance reached this worker.
    if(finalized.rowCount===1)accepted++;
   }else if(await deferProvenUnsent({
     database,table:"whatsapp_sender_marketing_followup_attempts",
     attemptId:id,messageId:saved.id,contactId:candidate.contact_id,result,
   })){
     // Proven unsent draft. Keep the same slot and recheck current eligibility.
   }else if(await finishProvenMarketingPreProviderCancellation({
     database,attemptId:id,messageId:saved.id,contactId:candidate.contact_id,result,
   })){
     // Retain legacy terminal proof when the defer transition is unavailable.
   }else await fail(result?.code||"secondary_marketing_send_unconfirmed");
  }catch{await fail("secondary_marketing_unconfirmed");}
 }
 return{disabled:false,attempted,accepted};
}
async function nextPotentialDueAt({database=pool,env=process.env,now=new Date(),contactIds=null}={}){
 const cutoff=secondaryAutomationActivation(env);
 if(!enabled(env)||!cutoff)return null;
 const params=[
   env.WHATSAPP_SECONDARY_SENDER_KEY,
   env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID,
   env.WHATSAPP_SECONDARY_WABA_ID,now,cutoff,
   env.WHATSAPP_SECONDARY_AUTOMATION_AUDIENCE,
   originalAdsOnlyCutoff(env),
 ];
 const isExtended=extendedEnabled(env);
 const isGeneral=generalSql.enabled(env);
 // PostgreSQL computes exactly the same lane aggregates as before, but one
 // read/pool checkout replaces up to three serial reads on every wake.
 // Every enabled lane remains mandatory; a SQL error or incomplete row
 // falls back to the full candidate scan in the shared scheduler.
 const values=isGeneral?[...params,generalSql.activation(env)]:params;
 const sql=combinedPotentialDueSql({extended:isExtended,general:isGeneral,
   scopeParameter:contactIds?values.length+1:null});
 if(contactIds)values.push(contactIds);
 const result=await runFollowUpRead(database,pool,sql,values,{env});
 const row=result.rows?.[0]||null;
 return combinePotentialDueHints([row]);
}
function combinedPotentialDueSql({extended=false,general=false,scopeParameter=null}={}){
 const lanes=[POTENTIAL_DUE_SQL];
 if(extended)lanes.push(EXTENDED_POTENTIAL_DUE_SQL);
 if(general)lanes.push(generalSql.POTENTIAL_DUE_SQL);
 if(scopeParameter)for(let i=0;i<lanes.length;i++){
   lanes[i]=scopeSecondaryDueSql(lanes[i],scopeParameter,
     general && i===lanes.length-1?"e":"recent");
 }
 if(lanes.length===1)return lanes[0];
 return `SELECT MIN(next_due_at) AS next_due_at,
 COALESCE(BOOL_OR(has_overdue),FALSE) AS has_overdue
 FROM (${lanes.map(sql=>`(${sql})`).join("\n UNION ALL\n")}) lane_due_hints`;
}
function combinePotentialDueHints(hints){
 // The short-circuit is safe only if EVERY enabled marketing lane
 // actually returned a valid aggregate row. Never turn a missing/invalid
 // sub-query result into the authoritative "nothing is due" answer.
 if(!Array.isArray(hints)||!hints.length)return null;
 const dueTimes=[];
 let hasOverdue=false;
 for(const hint of hints){
   if(!hint||typeof hint.has_overdue!=="boolean"||
      !Object.prototype.hasOwnProperty.call(hint,"next_due_at")||
      hint.next_due_at===undefined)return null;
   hasOverdue ||= hint.has_overdue;
   if(hint.next_due_at!=null){
     const dueAt=new Date(hint.next_due_at).getTime();
     if(!Number.isFinite(dueAt))return null;
     dueTimes.push(dueAt);
   }
 }
 return {
   next_due_at:dueTimes.length?new Date(Math.min(...dueTimes)):null,
   has_overdue:hasOverdue,
 };
}

let scheduler=null;
function start({env=process.env,run=runOnce,readNextDue=nextPotentialDueAt,
 database=pool,events=realtimeEvents,createTimer,now}={}){
 if(!enabled(env)||scheduler)return false;
 scheduler=createSecondaryDueScheduler({
   label:"Secondary WhatsApp marketing followup scheduler",
   pauseUntil:temporarySavingsUntil,
   run,readNextDue,database,env,events,createTimer,now,
   // Avoid the expensive multi-slot candidate search when no slot is due.
   preflightDueHint:true,scopeEventHints:true,batchRoutineMessageEvents:true,
   quietHoursPreflight:[
     CANDIDATES_SQL,RECHECK_SQL,EXTENDED_CANDIDATES_SQL,EXTENDED_RECHECK_SQL,
     generalSql.CANDIDATES_SQL,generalSql.RECHECK_SQL,
   ].every(hasSecondaryClinicQuietHoursGuard),
 });
 const pausedUntil=temporarySavingsUntil(env,(now||Date.now)());
 if(pausedUntil)console.log(`Secondary WhatsApp post-24h promotions paused until ${new Date(pausedUntil).toISOString()}.`);
 return scheduler.start();
}
function stop(){scheduler?.stop();scheduler=null;}
module.exports={
 ORDINARY_MARKETING_DUE_SQL,ORDINARY_NEWER_DUE_SQL,
 CANDIDATES_SQL,RECHECK_SQL,EXTENDED_CANDIDATES_SQL,EXTENDED_RECHECK_SQL,
 SCOPED_RECHECK_SQL,SCOPED_EXTENDED_RECHECK_SQL,
 PROVEN_CANCELLED_MARKETING_ATTEMPT_SQL,
 MARKETING_CUSTOMER_INTENT_SQL,
 POTENTIAL_DUE_SQL,EXTENDED_POTENTIAL_DUE_SQL,enabled,extendedEnabled,combinedPotentialDueSql,combinePotentialDueHints,customerTemplateLocale,
 approvedStaticMarketingTemplate,finishProvenMarketingPreProviderCancellation,runOnce,nextPotentialDueAt,start,stop,
};
