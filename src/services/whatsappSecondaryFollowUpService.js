"use strict";
const {deliveryOnlySql,deliveryOnlyEnabled}=require("../utils/whatsappSecondaryDeliveryOnly");

// Independent, opt-in-only sender follow-ups. These messages never enter
// Neutro's follow-up queue, template billing or retry worker.
// Its media upload cache may be reused only with the distinct secondary phone ID.
// A claimed slot is one-shot even after timeout, worker crash or uncertain
// provider acceptance. Nothing sends while either flag or rules are disabled.
const {pool}=require("../db/db");
const {recordSecondaryDueDecision}=require("../utils/refreshWakeDiagnostics");
const {sequenceAllowedSql}=require("../utils/whatsappSecondaryFollowUpEligibility");
const {temporaryStaffConversationSql}=require('../utils/temporaryStaffConversation');
const {serviceReplyAnchorSql,gentleStaffQuestionNudge,staffQuestionSql,
 staffPendingSql,staffBookingCoordinationSql,verifiedStaffReplySql}=require("../utils/whatsappSecondaryStaffReplyPolicy");
const {pendingCancellationFollowupAllowedSql}=require("../utils/appointmentCancellationSafety");
const messagesRepo=require("../db/messagesRepo");
const contactsRepo=require("../db/contactsRepo");
const mediaStorage=require("./mediaStorageService");
const {secondaryVideoCacheEligible,dispatchSecondaryFollowUpVideo}=require("./whatsappSecondaryVideoCache");
const configRepo=require("../db/configRepo");
const {isCurrentApprovedFollowUpVideo,selectApprovedTreatmentVideo}=require("./whatsappSecondaryFollowUpVideoApproval");
const {localizedFollowUpText,resolveFollowUpTreatment,neutral20hFallbackText,neutralTreatmentFollowUpText,staffDiscussedFollowUpText}=require("./whatsappSecondaryFollowUpLanguage");
const {classifyVerifiedTreatmentTurn,isStoppedDecision,
  chooseSecondaryFollowUpTreatment,recoveryTopicDecision,requestsNextDayContact}=
  require("./whatsappSecondaryFollowUpDecision");
const {resolveAdFollowUpTreatment,neutralMixedAdFollowUp}=
  require("../utils/adFollowUpTreatment");
const {detectConversationLanguage}=require("../utils/chatLanguage");
const {secondaryCampaignServiceReminder}=require("../utils/neutroBreastRm68Campaign");
const {adaptNeutroAppointmentInvitation}=require("../utils/appointmentInviteContinuity");
const {resolveAiReplyAuthorityMode}=require("../utils/neutroAiReplyAuthority");
const {resolveStaffDiscussedFollowUpTopic,assessFollowUpTopicSafety,assessAiFollowUpTopicDrift,staffTopicFeatureEnabled}=
  require("../utils/followUpCurrentTopic");
const {sendSecondaryStaffText}=require("./whatsappSecondaryStaffDispatch");
const {deferProvenUnsent,reclaimClause,deferredRetryAtSql,DEFERRED_READY_PREDICATE}=require("./whatsappSecondaryPreSendDeferral");
const {reviewedUnknownGateCandidateSql}=require("../utils/whatsappSecondaryReviewedUnknownSend");
const {isVerifiedFailedVideo,textWithoutVideo}=
  require("./whatsappSecondaryVideoQuarantine");
const {createPersonalized20h}=require("./whatsappSecondaryPersonalizedFollowUp");
const {configuredVideoTreatment,followUpCopyViolation}=require("./followUpAiService");
const {secondaryAutomationActivation,secondaryAutomationEligibleSql,
  reviewedContactFollowupGuardSql,originalAdsOnlyCutoff,secondaryAutomationAttentionAllowedSql }=require("./whatsappSecondaryAdsOnlyEligibility");
const {clinicalFollowUpAnchorAllowedSql}=require("../utils/aiReviewPolicy");
const { pendingAcceptedAppointmentAllowedSql }=require("../utils/pendingAcceptedAppointmentFollowUp");
const realtimeEvents=require("../utils/realtimeEvents");
const { runFollowUpRead } = require("../utils/namedFollowUpRead");
const {deriveSecondaryPotentialDueSql,createSecondaryDueScheduler,scopeSecondaryDueSql,
  hasSecondaryClinicQuietHoursGuard}=
  require("../utils/secondaryDueTimeScheduler");

// Primary-parity 24h service follow-ups are separate from opted-in marketing.
// Newly included contacts must initiate a fresh provider-timestamped chat.
function serviceFollowupParityActivation(env=process.env) {
  if(env.WHATSAPP_SECONDARY_SENDER_KEY!=="neutro_secondary" ||
     env.WHATSAPP_SECONDARY_AUTOMATION_AUDIENCE!=="all_contacts")return null;
  const automationCutoff=secondaryAutomationActivation(env);
  const raw=String(env.WHATSAPP_SECONDARY_SERVICE_FOLLOWUP_PARITY_ACTIVATED_AT||"");
  if(!automationCutoff ||
     !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(raw))return null;
  const ms=Date.parse(raw);
  return Number.isFinite(ms) && ms>=Date.parse(automationCutoff)
    ? new Date(ms).toISOString() : null;
}

// A failed policy/identity check must never be converted into a fallback send.
const SAFE_20H_FALLBACK_CODES=new Set([
 "secondary_20h_ai_skipped","secondary_20h_ai_unavailable",
]);
const SLOTS=new Set([2,6,20]);
const MAX_MEDIA=16*1024*1024;
const SLOW_QUERY_WARNING_MS=3000;
// Report only materially slow SQL; never log contact IDs, message bodies,
// bound parameters or provider identifiers. Does not change retry behaviour.
async function monitoredFollowUpRead(database,sql,params,label,env=process.env){
 const started=performance.now();
 try{return await runFollowUpRead(database,pool,sql,params,{env});}
 finally {
   const elapsedMs=Math.round(performance.now()-started);
   if(elapsedMs>=SLOW_QUERY_WARNING_MS)
     console.warn("[Secondary WhatsApp follow-ups] slow "+label+" query:",elapsedMs+"ms");
 }
}
const ALLOWED_MIME={
  video:new Set(["video/mp4","video/3gpp"]),
  image:new Set(["image/jpeg","image/png"]),
  audio:new Set(["audio/ogg","audio/mpeg","audio/mp4","audio/aac"]),
};

// Treat a verified staff answer as a potential service follow-up anchor.
// Imported, forwarded and deleted messages are excluded in the shared policy.
const FIRST_REPLY_SQL=serviceReplyAnchorSql();
// A sender-bound, confirmed-delivered recovery menu anchors the entire
// 131060 service sequence. Staff-authored replies remain visible to the
// safeguards, but do not reset the original reminder due times.
const RECOVERY_MENU_SQL=String.raw`
 LEFT JOIN LATERAL (
   SELECT verified_recovery.id,verified_recovery.created_at AS at FROM messages verified_recovery
    JOIN whatsapp_sender_message_context verified_recovery_context
      ON verified_recovery_context.message_id=verified_recovery.id
      AND verified_recovery_context.conversation_id=sc.id
    JOIN outbound_message_evidence recovery_evidence
      ON recovery_evidence.message_id=verified_recovery.id
      AND recovery_evidence.contact_id=c.id
      AND recovery_evidence.channel='whatsapp'
      AND recovery_evidence.origin='system_fallback'
      AND recovery_evidence.accepted=TRUE
      AND recovery_evidence.provider_message_id=verified_recovery.whatsapp_message_id
    WHERE verified_recovery.contact_id=c.id
      AND verified_recovery.role='assistant'
      AND verified_recovery.whatsapp_message_id IS NOT NULL
      AND verified_recovery.created_at>=inbound.created_at
      AND verified_recovery.created_at<inbound.created_at+INTERVAL '24 hours'
      AND (verified_recovery.created_at,verified_recovery.id)<=(first_reply.at,first_reply.id)
      AND verified_recovery.content LIKE 'Hi～欢迎来到 Neutro Sense 😊%'
      AND verified_recovery.content LIKE '%可以点下面的选项%'
      -- Meta's initial WAMID acceptance is not final delivery evidence.
      -- Hold a reminder unless the provider has subsequently confirmed a
      -- sent/delivered/read state, and never follow up a failed menu.
      AND verified_recovery.delivery_status IN ('sent','delivered','read')
      AND NOT EXISTS (
        SELECT 1 FROM whatsapp_sender_coexistence_history_messages old_menu
        WHERE old_menu.sender_id=sa.id AND old_menu.message_id=verified_recovery.id
      )
   ORDER BY verified_recovery.created_at ASC,verified_recovery.id ASC LIMIT 1
 ) recovery_menu ON TRUE
`;

const RECOVERY_NO_SELECTION_SQL=String.raw`(
  inbound.content LIKE '📎 [% sent a WhatsApp message that could not be displayed]'
  AND recovery_menu.id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM messages newer_customer
    WHERE newer_customer.contact_id=c.id AND newer_customer.role='user'
      AND (newer_customer.created_at,newer_customer.id)
          >(inbound.created_at,inbound.id)
      -- Another unreadable event is not a treatment selection. It does not
      -- restart the seven-day recovery menu or suppress a verified reminder.
      AND newer_customer.content NOT LIKE
          '📎 [% sent a WhatsApp message that could not be displayed]'
  )
)`;
// FU3 remains four hours before the latest inbound 24h window expires.
const FOLLOWUP_DUE_SQL=`(CASE WHEN ${RECOVERY_NO_SELECTION_SQL}
   THEN recovery_menu.at
   WHEN rule.slot_hours=20 THEN inbound.created_at
   WHEN rule.slot_hours=2 AND first_reply.staff_question
     THEN first_reply.at+INTERVAL '4 hours'
   ELSE first_reply.at END)
   + rule.slot_hours * INTERVAL '1 hour'`;
// Resolve only the last enabled earlier slot. A later reminder must not jump
// ahead of an unsent, failed or ambiguous previous reminder.
// A fresh customer reply makes a new 24h service-window anchor. If the
// previous 2h/6h step was accepted shortly before that reply, reuse that
// verified delivery ONLY as a prerequisite for the next step. The cooldown
// still prevents resending the same 2h/6h video. Do not bridge staff
// intervention, unconfirmed sends, imported history, or a new treatment
// choice/withdrawal. All sends remain bound to the new inbound and AI reply.
// A model's step-only skip is not a failed send or a terminal stop. Require
// exact pre-provider evidence; never bypass an ambiguous/attempted message.
function stepOnlySkipSql(alias){
 return `(${alias}.status='blocked' AND COALESCE(${alias}.error_code,'') IN ('secondary_contextual_ai_skip','staff_already_sent_video_introduction','staff_already_sent_customer_example_video')
   AND ${alias}.message_id IS NULL AND ${alias}.wamid IS NULL
   AND ${alias}.completed_at IS NOT NULL)`;
}
const PREVIOUS_STEP_SQL=`
 LEFT JOIN LATERAL (
   SELECT preceding.slot_hours,
     COALESCE(
       (SELECT preceding_sent.completed_at
        FROM whatsapp_sender_followup_attempts preceding_sent
        WHERE preceding_sent.sender_id=sa.id
          AND preceding_sent.contact_id=c.id
          AND preceding_sent.anchor_message_id=inbound.id
          AND preceding_sent.slot_hours=preceding.slot_hours
          AND (preceding_sent.status='accepted' OR (${deliveryOnlySql()} AND preceding_sent.status='unknown' AND preceding_sent.completed_at IS NOT NULL)
            OR ${stepOnlySkipSql('preceding_sent')})
        ORDER BY preceding_sent.completed_at DESC LIMIT 1),
       (SELECT earlier.completed_at
        FROM whatsapp_sender_followup_attempts earlier
        JOIN messages previous_inbound
          ON previous_inbound.id=earlier.anchor_message_id
         AND previous_inbound.contact_id=c.id
         AND previous_inbound.role='user'
         AND previous_inbound.whatsapp_message_id IS NOT NULL
        LEFT JOIN messages previous_outbound
          ON previous_outbound.id=earlier.message_id
         AND previous_outbound.contact_id=c.id
         AND previous_outbound.role='assistant'
        JOIN whatsapp_sender_message_context previous_context
          ON previous_context.message_id=previous_inbound.id
         AND previous_context.conversation_id=sc.id
        WHERE earlier.sender_id=sa.id AND earlier.contact_id=c.id
          AND earlier.slot_hours=preceding.slot_hours
          AND earlier.status='accepted'
          AND earlier.completed_at IS NOT NULL
          AND earlier.completed_at<inbound.created_at
          AND earlier.completed_at>=inbound.created_at-INTERVAL '24 hours'
          AND (previous_inbound.created_at,previous_inbound.id)
              <(inbound.created_at,inbound.id)
          AND NOT EXISTS (
            SELECT 1 FROM whatsapp_sender_coexistence_history_messages imported
            WHERE imported.sender_id=sa.id
              AND imported.message_id=previous_inbound.id
          )
          AND NOT EXISTS (
            SELECT 1 FROM messages human_between
            WHERE human_between.contact_id=c.id
              AND human_between.role='assistant'
              AND human_between.sent_by_username IS NOT NULL
              AND human_between.is_automated_follow_up IS DISTINCT FROM TRUE
              -- Forwarded photos and routine messages do not cancel previously
              -- accepted follow-up stages across a fresh customer reply.
              AND human_between.is_forwarded IS DISTINCT FROM TRUE
              AND COALESCE(human_between.whatsapp_customer_mutation,'')=''
              AND human_between.content NOT LIKE '🗑️ %'
              AND (human_between.media_mime_type IS NULL
                OR human_between.media_mime_type NOT LIKE 'image/%')
              -- An actual staff question, pending action or booking still blocks.
              AND (${staffQuestionSql("human_between")}
                OR ${staffPendingSql("human_between")}
                OR ${staffBookingCoordinationSql("human_between")})
              AND human_between.created_at>=earlier.completed_at
              AND human_between.created_at<=inbound.created_at
          )
          AND NOT EXISTS (
            SELECT 1 FROM whatsapp_sender_followup_attempts uncertain_between
            WHERE uncertain_between.sender_id=sa.id
              AND uncertain_between.contact_id=c.id
              AND uncertain_between.status IN('unknown','blocked')
              AND NOT ${stepOnlySkipSql('uncertain_between')}
              AND uncertain_between.claimed_at>=earlier.completed_at
              AND uncertain_between.claimed_at<=inbound.created_at
          )
          -- A new treatment selection must not inherit media for another
          -- service. A newly repeated SAME treatment may continue only
          -- when the accepted old outbound stored an exact service snapshot.
          -- Legacy attempts without snapshots remain blocked on a new choice.
          AND NOT EXISTS (
            SELECT 1 FROM whatsapp_sender_followup_treatment_state changed
            WHERE changed.sender_id=sa.id AND changed.contact_id=c.id
              AND changed.source_message_id>earlier.anchor_message_id
              AND changed.source_message_id<=inbound.id
              AND (changed.status IS DISTINCT FROM 'selected'
                OR NULLIF(BTRIM(previous_outbound.whatsapp_template->>'treatmentInterest'),'') IS NULL
                OR LOWER(BTRIM(changed.treatment_name))
                   IS DISTINCT FROM LOWER(BTRIM(previous_outbound.whatsapp_template->>'treatmentInterest')))
          )
        ORDER BY earlier.completed_at DESC LIMIT 1)
     ) AS completed_at
   FROM whatsapp_sender_followup_rules preceding
   WHERE preceding.sender_id=rule.sender_id AND preceding.enabled=TRUE
     AND preceding.slot_hours IN(2,6,20)
     AND preceding.slot_hours<rule.slot_hours
   ORDER BY preceding.slot_hours DESC LIMIT 1
 ) previous_step ON TRUE
`;// The 20h check-in must stay inside the customer's original 24h reply
// window. Quiet hours may delay the 6h video until 07:00 MYT; adding
// (20-6)=14 hours after its actual delivery can make 20h impossible.
// Preserve accepted-step ordering, but require only a short spacing buffer
// after a delayed video. Do not let downtime generate backdated messages.
// A verified pre-provider refusal must not permanently suppress later
// stages once an earlier step is outside the eight-hour catch-up window.
// No accepted/ambiguous/blocked step may use this exception. A 20h step may
// also pass a never-claimed 6h slot ONLY when its 2h antecedent was safely
// deferred and both earlier due windows have elapsed.
// A never-claimed or proven unsent older slot may be passed ONLY once its
// original catch-up window has expired. A live claim or genuine failure is
// not evidence of an unsent message. Include late accepted earlier steps
// when computing a previous 6h slot's deadline.
const EXPIRED_UNSENT_PREDECESSORS_SQL=`(
  previous_step.completed_at IS NULL
  AND rule.slot_hours IN (6,20)
  AND NOT EXISTS (
    SELECT 1 FROM whatsapp_sender_followup_rules earlier_rule
    WHERE earlier_rule.sender_id=sa.id AND earlier_rule.enabled=TRUE
      AND earlier_rule.slot_hours IN (2,6)
      AND earlier_rule.slot_hours<rule.slot_hours
      AND NOT EXISTS (
        SELECT 1 FROM whatsapp_sender_followup_attempts earlier_sent
        WHERE earlier_sent.sender_id=sa.id AND earlier_sent.contact_id=c.id
          AND earlier_sent.anchor_message_id=inbound.id
          AND earlier_sent.slot_hours=earlier_rule.slot_hours
          AND (earlier_sent.status='accepted' OR ${stepOnlySkipSql('earlier_sent')})
          AND earlier_sent.completed_at IS NOT NULL
      )
      AND (
        GREATEST(
          (CASE WHEN ${RECOVERY_NO_SELECTION_SQL} THEN recovery_menu.at
            WHEN earlier_rule.slot_hours=2 AND first_reply.staff_question
              THEN first_reply.at+INTERVAL '4 hours'
            ELSE first_reply.at END)+earlier_rule.slot_hours*INTERVAL '1 hour',
          COALESCE((SELECT MAX(older.completed_at+
                    (earlier_rule.slot_hours-older.slot_hours)*INTERVAL '1 hour')
            FROM whatsapp_sender_followup_attempts older
            WHERE older.sender_id=sa.id AND older.contact_id=c.id
              AND older.slot_hours<earlier_rule.slot_hours
              AND older.status='accepted' AND older.completed_at IS NOT NULL
              AND older.completed_at>=inbound.created_at-INTERVAL '24 hours'
          ),'-infinity'::timestamptz)
        ) > NOW()-INTERVAL '8 hours'
        OR EXISTS (
          SELECT 1 FROM whatsapp_sender_followup_attempts earlier_attempt
          WHERE earlier_attempt.sender_id=sa.id AND earlier_attempt.contact_id=c.id
            AND earlier_attempt.anchor_message_id=inbound.id
            AND earlier_attempt.slot_hours=earlier_rule.slot_hours
            AND NOT (earlier_attempt.status='deferred'
              AND earlier_attempt.message_id IS NULL AND earlier_attempt.wamid IS NULL
              AND earlier_attempt.error_code IN ('pre_provider_billing_deferred','secondary_ai_generation_deferred')
              AND earlier_attempt.defer_count>0)
        )
      )
  )
)`;
const SEQUENCE_DUE_SQL=`(CASE WHEN rule.slot_hours=20
 THEN GREATEST(
   ${FOLLOWUP_DUE_SQL},
   COALESCE(previous_step.completed_at + INTERVAL '15 minutes',
     ${FOLLOWUP_DUE_SQL}),
   CASE WHEN first_reply.staff_reply AND NOT ${RECOVERY_NO_SELECTION_SQL}
      THEN first_reply.at+INTERVAL '2 hours'
     ELSE ${FOLLOWUP_DUE_SQL} END
 )
 ELSE GREATEST(
   ${FOLLOWUP_DUE_SQL},
   COALESCE(previous_step.completed_at +
     (rule.slot_hours - previous_step.slot_hours) * INTERVAL '1 hour',
     ${FOLLOWUP_DUE_SQL})
 )
 END)`;

// A new inbound restarts a sequence, but does not mean the customer wants
// another sales reminder after saying goodbye, asking only about a distant
// branch, or pitching a business partnership. Apply the same fail-closed SQL
// at discovery and immediately before dispatch.

// The fixed Meta 131060 recovery greeting may be followed up without a
// customer treatment selection. It must be provider-accepted, tied to the
// original sender-bound unavailable message and never treated as a treatment
// enquiry, ad click, marketing opt-in or permission to send media/templates.
const RECOVERY_REMINDER_TEXT=Object.freeze({
  zh:Object.freeze({
    2:"Hi dear 😊 想跟进一下，您想了解哪方面的护理呢？可以点上面的选项，或直接告诉我们想改善的情况哦。",
    6:"您好 😊 如果还不确定适合什么护理，也可以简单说说您的需求，我们会先了解情况，再安排适合的评估哦。",
    20:"Hi dear 😊 再轻轻跟进一下～如果想了解护理或预约中医师评估，随时回复我们就好 ❤️",
  }),
  en:Object.freeze({
    2:"Hi 😊 Just following up. What would you like to know about our treatments? You can choose an option above or tell us what concerns you.",
    6:"Hello 😊 If you are unsure which treatment is suitable, feel free to share your concerns. We can understand your needs before arranging an assessment.",
    20:"Hi 😊 A gentle final follow-up. If you have questions or would like to arrange an assessment, you are welcome to reply anytime.",
  }),
  ms:Object.freeze({
    2:"Hai 😊 Kami nak susuli pertanyaan anda. Boleh pilih pilihan di atas atau beritahu apa yang anda ingin tahu tentang rawatan kami.",
    6:"Hai 😊 Jika belum pasti rawatan yang sesuai, boleh ceritakan keperluan anda. Kami boleh fahamkan keadaan dahulu sebelum cadangkan penilaian.",
    20:"Hai 😊 Sekadar susulan terakhir. Jika ada soalan atau ingin aturkan penilaian, boleh balas mesej ini bila-bila masa.",
  }),
});
function recoveryNoSelectionReminderText(slot,language,staffHasReplied=false){
  const locale=["zh","en","ms"].includes(language)?language:"zh";
  if(staffHasReplied){
    // Staff have discussed the enquiry but the actual inbound is unavailable.
    // Don't infer selection, mention an unseen treatment or attach media.
    const staffCopy={
      zh:{2:"您好 😊 同事刚才已分享了一些资料，如果还有想了解的地方，可以直接回复我们哦～",6:"如果对同事刚才分享的资料有任何疑问，欢迎告诉我们 😊",20:"Hi 😊 之后若想进一步了解或安排评估，随时回复我们就好～"},
      en:{2:"Hi 😊 Our team shared some information earlier. Feel free to reply if you have any questions.",6:"If anything in the information our team shared needs clarification, just let us know 😊",20:"Hi 😊 Feel free to reply anytime if you'd like more information or an assessment."},
      ms:{2:"Hai 😊 Pasukan kami telah berkongsi maklumat tadi. Jika ada soalan, boleh balas mesej ini.",6:"Jika ada pertanyaan tentang maklumat yang dikongsi oleh pasukan kami, beritahu kami ya 😊",20:"Hai 😊 Boleh balas bila-bila masa jika mahu maklumat lanjut atau penilaian."},
    };
    return staffCopy[locale][slot]||null;
  }
  return (RECOVERY_REMINDER_TEXT[locale]||{})[slot]||null;
}

const CUSTOMER_FOLLOWUP_GUARD_SQL=String.raw`
 -- An unreadable Meta 131060 first message is not a genuine service enquiry.
 -- An automatic request to resend must never start the 2h/6h/20h sequence.
 AND (COALESCE(inbound.content,'') NOT LIKE '📎 [%sent a WhatsApp message that could not be displayed]'
      OR ${RECOVERY_NO_SELECTION_SQL})
 AND COALESCE(inbound.content,'') !~* '(health[[:space:]]+professional[[:space:]]+program|business[[:space:]]+(collaboration|partnership)|医疗专业人员|醫療專業人員|商务合作|商業合作|邀请.{0,50}zoom|邀請.{0,50}zoom)'
 -- If the same authenticated inbound explicitly replaces an old treatment,
 -- its recorded new selection clears a lexical "not interested in 3D" match.
 -- A failed/missing state write does NOT bypass the withdrawal guard.
 AND (
   (COALESCE(inbound.content,'') !~* '(算了.{0,20}(不要|不用)|((暂时|暫時)?(不要了|不用了|不需要了|不做了|不考虑了|不考慮了))|没兴趣|沒興趣|不感兴趣|不感興趣|not interested|no longer interested|tak berminat|tidak berminat)'
    AND COALESCE(inbound.content,'') !~* '(我再(联系|聯繫|通知|回复|回覆)你|我(再)?(考虑|考慮)一下|let me (think|consider)|i will (let you know|get back)|saya akan hubungi nanti)')
   OR EXISTS (
     SELECT 1 FROM whatsapp_sender_followup_treatment_state explicit_switch
     WHERE explicit_switch.sender_id=sa.id AND explicit_switch.contact_id=c.id
       AND explicit_switch.source_message_id=inbound.id
       AND explicit_switch.status='selected'
   )
 )
 -- Asking whether there is a branch nearer home is not a withdrawal.
`;
// Distance and conversational goodbyes do not revoke genuine service interest.
// An explicit, sender-verified withdrawal or deferral blocks every reminder.
const SECONDARY_DECISION_HOLD_SQL=`
 AND NOT EXISTS(
   SELECT 1 FROM whatsapp_sender_followup_treatment_state declined_state
   WHERE declined_state.sender_id=sa.id AND declined_state.contact_id=c.id
     AND declined_state.source_message_id<=inbound.id
     AND declined_state.status IN('declined','deferred')
 )
`;
// A customer replying again must not cause the identical 2h or 6h video to
// be sent twice in a few hours. Other slots remain independent.
function repeatSlotCooldownSql(atSql){
 return `AND NOT EXISTS (
   SELECT 1 FROM whatsapp_sender_followup_attempts same_slot
   WHERE same_slot.sender_id=sa.id AND same_slot.contact_id=c.id
     AND same_slot.slot_hours=rule.slot_hours
     AND same_slot.status='accepted'
     AND same_slot.completed_at > ${atSql} -
       (CASE WHEN rule.slot_hours IN (2,6)
        THEN INTERVAL '7 days' ELSE INTERVAL '12 hours' END)
 )`;
}

// Operator-approved recovery for ONE missed, verified ad conversation.
// Service-window text only. No old AI replay, inferred MARKETING consent,
// additional 6h/20h stages, or out-of-window/template sends.
const MANUAL_SERVICE_CONTINUATION_SQL=String.raw`
 (
   rule.slot_hours=2
   AND first_reply.staff_reply=TRUE
   AND first_reply.staff_question=TRUE
   AND sa.sender_key='neutro_secondary'
   AND c.whatsapp_secondary_manual_ai_approved_at IS NOT NULL
   AND c.whatsapp_secondary_manual_ai_approved_until>NOW()
   AND EXISTS (
     SELECT 1 FROM whatsapp_secondary_manual_service_followup_continuations approved
     JOIN messages staff ON staff.id=approved.staff_message_id
       AND staff.contact_id=c.id AND staff.role='assistant'
       AND staff.sent_by_username IS NOT NULL
       AND staff.whatsapp_message_id IS NOT NULL
       AND staff.delivery_status IN ('sent','delivered','read')
       AND staff.is_automated_follow_up IS DISTINCT FROM TRUE
       AND staff.is_forwarded IS DISTINCT FROM TRUE
     JOIN whatsapp_sender_message_context staff_context
       ON staff_context.message_id=staff.id
       AND staff_context.conversation_id=sc.id
     JOIN whatsapp_free_entry_referrals genuine_ad
       ON genuine_ad.contact_id=c.id
       AND genuine_ad.origin_message_id=inbound.id
       AND genuine_ad.source_type='ad'
       AND (NULLIF(BTRIM(genuine_ad.ctwa_clid),'') IS NOT NULL
         OR NULLIF(BTRIM(genuine_ad.meta_ad_id),'') IS NOT NULL)
     WHERE approved.contact_id=c.id
       AND approved.sender_id=sa.id
       AND approved.anchor_message_id=inbound.id
       AND approved.staff_message_id=first_reply.id
       AND approved.approved_at<=NOW()
       AND approved.approved_at>=staff.created_at
       AND approved.expires_at>NOW()+INTERVAL '2 minutes'
       AND inbound.role='user'
       AND inbound.whatsapp_message_id IS NOT NULL
       AND inbound.source_created_at IS NOT NULL
       AND approved.expires_at<=inbound.source_created_at+INTERVAL '24 hours'
       AND staff.created_at>inbound.created_at
       AND staff.created_at<inbound.source_created_at+INTERVAL '24 hours'
       AND staff.created_at>=c.whatsapp_secondary_manual_ai_approved_at
       AND c.whatsapp_coexistence_imported_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM messages earlier_customer
         WHERE earlier_customer.contact_id=c.id
           AND earlier_customer.role='user'
           AND earlier_customer.id<inbound.id
       )
       AND NOT EXISTS (
         SELECT 1 FROM whatsapp_sender_coexistence_history_messages historical
         WHERE historical.sender_id=sa.id
           AND historical.message_id IN (inbound.id,staff.id)
       )
   )
 )
`;

// A staff-delivered video makes the automatic service step text-only.
// Forwarded Before & After photos do not suppress the follow-up.
function deliveredStaffVideoSql(contactSql,conversationSql,afterSql){
 return `EXISTS (
   SELECT 1 FROM messages staff_video
   JOIN whatsapp_sender_message_context staff_video_context
     ON staff_video_context.message_id=staff_video.id
     AND staff_video_context.conversation_id=${conversationSql}
   WHERE staff_video.contact_id=${contactSql}
     AND staff_video.role='assistant'
     AND staff_video.sent_by_username IS NOT NULL
     AND staff_video.sent_by_username<>'Follow-up automation'
     AND staff_video.is_automated_follow_up IS DISTINCT FROM TRUE
     AND staff_video.whatsapp_message_id IS NOT NULL
     AND staff_video.delivery_status IN ('sent','delivered','read')
     AND staff_video.media_mime_type LIKE 'video/%'
     AND staff_video.created_at>=${afterSql}
 )`;
}
const RECENT_STAFF_VIDEO_SQL=`SELECT NOT (
  ${deliveredStaffVideoSql("$1","$2","$3::timestamptz")} OR
  ${staffVideoPlaceholderSql("$1","$2","$3::timestamptz")}
) AS allowed`;
// A signed Business App echo is not a delivery receipt. Only a distinctive
// caption for the 2h introduction or 6h customer example suppresses its
// matching automated step. Generic video mentions are insufficient.
function deliveredStaffVideoCaptionSql(contactSql,conversationSql,afterSql,slotSql){
 return `EXISTS (
   SELECT 1 FROM messages staff_caption
   JOIN whatsapp_sender_message_context staff_caption_ctx
     ON staff_caption_ctx.message_id=staff_caption.id
    AND staff_caption_ctx.conversation_id=${conversationSql}
   WHERE staff_caption.contact_id=${contactSql}
     AND staff_caption.role='assistant'
     AND staff_caption.sent_by_username IS NOT NULL
     AND staff_caption.sent_by_username NOT IN
       ('Follow-up automation','Consent request automation')
     AND staff_caption.is_automated_follow_up IS DISTINCT FROM TRUE
     AND staff_caption.whatsapp_message_id LIKE 'wamid.%'
     AND staff_caption.delivery_status IS DISTINCT FROM 'failed'
     AND staff_caption.media_mime_type IS NULL
     AND staff_caption.created_at>=${afterSql}
     AND (
       (${slotSql}=2 AND COALESCE(staff_caption.content,'') ~*
         '^[[:space:]]*(🎥|📹)[[:space:]]*(Hi[[:space:]～~]*)?(这段影片简单介绍|這段影片簡單介紹|这段视频简单介绍|這段視頻簡單介紹|intro[[:space:]]+video|video[[:space:]]+introduction)')
       OR (${slotSql}=6 AND COALESCE(staff_caption.content,'') ~*
         '^[[:space:]]*(🎥|📹)[[:space:]]*(跟你分享一位顾客|跟你分享一位顧客|分享一位顾客|分享一位顧客|customer[[:space:]]+testimonial|testimonial[[:space:]]+video)')
     )
 )`;
}
// An explicit provider-signed video placeholder shows that staff sent a
// video but not which one. Keep future media text-only when ambiguous.
function staffVideoPlaceholderSql(contactSql,conversationSql,afterSql){
 return `EXISTS (
   SELECT 1 FROM messages staff_video_placeholder
   JOIN whatsapp_sender_message_context sent_ctx
     ON sent_ctx.message_id=staff_video_placeholder.id
    AND sent_ctx.conversation_id=${conversationSql}
   WHERE staff_video_placeholder.contact_id=${contactSql}
     AND staff_video_placeholder.role='assistant'
     AND staff_video_placeholder.sent_by_username IS NOT NULL
     AND staff_video_placeholder.is_automated_follow_up IS DISTINCT FROM TRUE
     AND staff_video_placeholder.whatsapp_message_id LIKE 'wamid.%'
     AND staff_video_placeholder.delivery_status IS DISTINCT FROM 'failed'
     AND staff_video_placeholder.created_at>=${afterSql}
     AND BTRIM(COALESCE(staff_video_placeholder.content,'')) =
       '🎥 [Video sent from WhatsApp Business App]'
 )`;
}
// One optional, gentle booking-question nudge after the 2h reminder was
// accepted BEFORE staff asked about availability. Never unlocks 20h or media.
// Only fresh questions after a configured UTC rollout time are eligible.
function bookingQuestionNudgeSql(nowSql,env=process.env) {
 const raw=String(env.NEUTRO_FOLLOWUP_STAFF_QUESTION_NUDGE_AFTER||"").trim();
 if(!staffTopicFeatureEnabled(env) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u.test(raw))
  return "FALSE";
 const ms=Date.parse(raw);
 if(!Number.isFinite(ms))return "FALSE";
 const activation=new Date(ms).toISOString();
 return `(
   rule.slot_hours=6 AND first_reply.staff_reply AND first_reply.staff_question
   AND first_reply.at >= '${activation}'::timestamptz
   AND first_reply.at <= ${nowSql} - INTERVAL '2 hours'
   AND first_reply.text ~* '(平日|周末|週末|星期|礼拜|禮拜|哪天|什麼時間|什么时间|方便过来|方便過來|weekday|weekend|what day|which day|when.*(come|visit)|hari.*(datang|sesuai)|masa.*datang)'
   AND date_part('hour', (${nowSql} AT TIME ZONE 'Asia/Kuala_Lumpur')) BETWEEN 8 AND 20
   AND EXISTS (
    SELECT 1 FROM whatsapp_sender_followup_attempts previous_nudge
    WHERE previous_nudge.sender_id=sa.id
      AND previous_nudge.contact_id=c.id
      AND previous_nudge.anchor_message_id=inbound.id
      AND previous_nudge.slot_hours=2 AND previous_nudge.status='accepted'
      AND previous_nudge.completed_at < first_reply.at
   )
  )`;
}

const CANDIDATES_SQL=`
 SELECT c.id AS contact_id,c.channel,c.whatsapp_number,c.whatsapp_sender_id,c.reply_language_preference,
   sa.sender_key AS whatsapp_sender_key,
   sa.meta_phone_number_id AS whatsapp_sender_phone_number_id,
   sa.meta_account_id AS whatsapp_sender_account_id,
   sc.id AS conversation_id,
   inbound.id AS inbound_id,inbound.created_at AS inbound_at,
   rule.sender_id,rule.slot_hours,rule.message_text,rule.media_key,
   rule.media_type,rule.media_mime_type,rule.media_filename,
   first_reply.text AS first_reply_text,
   first_reply.staff_reply,first_reply.staff_question,
   ${RECOVERY_NO_SELECTION_SQL} AS recovery_no_selection,
   CASE WHEN ${RECOVERY_NO_SELECTION_SQL} THEN EXISTS (
     SELECT 1 FROM messages staff_response
     JOIN whatsapp_sender_message_context staff_context
       ON staff_context.message_id=staff_response.id AND staff_context.conversation_id=sc.id
     WHERE staff_response.contact_id=c.id AND staff_response.role='assistant'
       AND staff_response.created_at>=inbound.created_at
       AND staff_response.created_at<=$4::timestamptz
       AND ${verifiedStaffReplySql('staff_response','sa')}
   ) ELSE FALSE END AS recovery_staff_has_replied,
   rule.updated_at AS rule_updated_at,
   EXTRACT(EPOCH FROM rule.updated_at)::text AS rule_version,
   lead.treatment_interest,
   lead.marketing_consent AS lead_marketing_consent,
   ${deliveredStaffVideoSql('c.id','sc.id','inbound.created_at')} AS staff_video_sent,
    ${deliveredStaffVideoCaptionSql('c.id','sc.id','inbound.created_at','rule.slot_hours')} AS staff_video_caption_sent,
   ${staffVideoPlaceholderSql('c.id','sc.id','inbound.created_at')} AS staff_video_placeholder_sent,
   EXISTS (
     SELECT 1 FROM whatsapp_free_entry_referrals r
     JOIN messages ad ON ad.id=r.origin_message_id
       AND ad.contact_id=c.id AND ad.role='user'
     JOIN whatsapp_sender_message_context ad_ctx
       ON ad_ctx.message_id=ad.id AND ad_ctx.conversation_id=sc.id
     WHERE r.contact_id=c.id AND r.source_type='ad'
       AND (NULLIF(BTRIM(r.ctwa_clid),'') IS NOT NULL
        OR NULLIF(BTRIM(r.meta_ad_id),'') IS NOT NULL)
       AND ad.whatsapp_message_id IS NOT NULL
       AND ad.created_at>=inbound.created_at-INTERVAL '7 days'
       AND ad.created_at<=inbound.created_at
       AND NOT EXISTS(
         SELECT 1 FROM whatsapp_sender_coexistence_history_messages imported
         WHERE imported.sender_id=sa.id AND imported.message_id=ad.id
       )
   ) AS verified_meta_ad,
   treatment_state.status AS verified_treatment_status,
   treatment_state.treatment_name AS verified_treatment_name,
   treatment_state.source_message_id AS verified_treatment_source_message_id,
   ad_followup.source AS ad_followup_source,
   ad_followup.headline AS ad_followup_headline,
   ad_followup.body AS ad_followup_body,
   -- Carry forward a verified customer treatment choice after later price,
   -- package or branch questions. Five turns excluded #8943's pelvic request.
   -- Keep the sample recent, bounded and tied to THIS sender's conversation;
   -- never use imported Business App history as treatment evidence.
   ARRAY(SELECT LEFT(language_turn.content,500) FROM messages language_turn
     JOIN whatsapp_sender_message_context language_context
       ON language_context.message_id=language_turn.id
       AND language_context.conversation_id=sc.id
     WHERE language_turn.contact_id=c.id AND language_turn.role='user'
       AND language_turn.whatsapp_message_id IS NOT NULL
       AND language_turn.created_at >= inbound.created_at - INTERVAL '24 hours'
       AND NOT EXISTS (
         SELECT 1 FROM whatsapp_sender_coexistence_history_messages historical
         WHERE historical.sender_id=sa.id AND historical.message_id=language_turn.id
       )
       AND (language_turn.created_at,language_turn.id)
           <= (inbound.created_at,inbound.id)
     ORDER BY language_turn.created_at DESC,language_turn.id DESC LIMIT 20
   ) AS customer_texts,
   -- Read-only, sender-bound staff/customer turns for optional service-window
   -- follow-up topic selection. Not marketing consent or customer selection.
   CASE WHEN ${process.env.NEUTRO_FOLLOWUP_STAFF_TOPIC_ENABLED==='true' ? 'TRUE' : 'FALSE'} OR treatment_state.status='selected' THEN ARRAY(SELECT jsonb_build_object(
       'id',topic.id,'role',topic.role,'content',LEFT(topic.content,850),
       'created_at',topic.created_at,'is_staff',topic.sent_by_username IS NOT NULL)
     FROM messages topic
     JOIN whatsapp_sender_message_context topic_context
       ON topic_context.message_id=topic.id AND topic_context.conversation_id=sc.id
     WHERE topic.contact_id=c.id
       AND topic.created_at>=inbound.created_at-INTERVAL '24 hours'
       AND topic.created_at<=$4::timestamptz
       AND topic.whatsapp_message_id IS NOT NULL
       AND topic.delivery_status IS DISTINCT FROM 'failed'
       AND topic.is_forwarded IS DISTINCT FROM TRUE
       AND COALESCE(topic.whatsapp_customer_mutation,'')=''
       AND NOT EXISTS (
         SELECT 1 FROM whatsapp_sender_coexistence_history_messages historical
         WHERE historical.sender_id=sa.id AND historical.message_id=topic.id
       )
       AND (topic.role='user' OR
         (topic.role='assistant'
         AND topic.is_automated_follow_up IS DISTINCT FROM TRUE
         AND ((topic.sent_by_username IS NOT NULL
           AND topic.sent_by_username<>'Follow-up automation')
         OR (topic.sent_by_username IS NULL
           AND topic.delivery_status IN('sent','delivered','read')
           AND topic.media_key IS NULL AND topic.media_url IS NULL))))
     ORDER BY topic.created_at DESC,topic.id DESC LIMIT 32
   ) ELSE ARRAY[]::jsonb[] END AS followup_topic_turns
 FROM whatsapp_sender_followup_rules rule
 JOIN whatsapp_sender_accounts sa ON sa.id=rule.sender_id
   AND sa.state='active' AND sa.sender_key=$1
   AND sa.meta_phone_number_id=$2 AND sa.meta_account_id=$3
 -- The 24h service-window requirement below means every viable
 -- candidate must have a recent inbound. Materialize that inexpensive,
 -- indexed contact shortlist FIRST, instead of running many correlated
 -- history/consent checks for all of the sender's old conversations.
 -- This is a necessary-condition filter only: the original latest-inbound,
 -- sender, consent, booking and pre-send guards remain authoritative.
 JOIN (
   SELECT DISTINCT recent.contact_id
   FROM messages recent
   WHERE recent.created_at > $4::timestamptz - INTERVAL '24 hours'
     AND recent.role='user'
     AND recent.whatsapp_message_id IS NOT NULL
 ) recent_contact ON TRUE
 JOIN whatsapp_sender_conversations sc ON sc.sender_id=sa.id
   AND sc.state='bound' AND sc.contact_id=recent_contact.contact_id
 JOIN contacts c ON c.id=sc.contact_id AND c.whatsapp_sender_id=sa.id
   AND c.channel='whatsapp' AND c.whatsapp_number=sc.customer_wa_id
 JOIN LATERAL (
   SELECT m.id,m.created_at,m.source_created_at,m.whatsapp_message_id,m.role,m.content FROM messages m
   JOIN whatsapp_sender_message_context mc ON mc.message_id=m.id
     AND mc.conversation_id=sc.id
   WHERE m.contact_id=c.id AND m.role='user'
     AND m.whatsapp_message_id IS NOT NULL
     -- Every eligible free-form follow-up already requires a live 24h
     -- inbound window. Bound the recovery-priority check to that window
     -- instead of scanning a patient's entire historical timeline.
     AND m.created_at > $4::timestamptz - INTERVAL '24 hours'
     AND NOT EXISTS(
       SELECT 1 FROM whatsapp_sender_coexistence_history_messages h
       WHERE h.message_id=m.id AND h.sender_id=sa.id
     )
   -- A second unreadable Meta event has no readable customer intent. Keep
   -- the earlier accepted recovery session as the anchor rather than
   -- switching to a duplicate placeholder that cannot receive a new menu.
   ORDER BY CASE WHEN
     m.content LIKE '📎 [% sent a WhatsApp message that could not be displayed]'
     AND m.source_created_at IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM messages prior_recovery
       JOIN whatsapp_sender_message_context prior_context
         ON prior_context.message_id=prior_recovery.id
         AND prior_context.conversation_id=sc.id
       JOIN outbound_message_evidence prior_acceptance
         ON prior_acceptance.message_id=prior_recovery.id
         AND prior_acceptance.contact_id=c.id
         AND prior_acceptance.channel='whatsapp'
         AND prior_acceptance.origin='system_fallback'
         AND prior_acceptance.accepted=TRUE
         AND prior_acceptance.provider_message_id=prior_recovery.whatsapp_message_id
       WHERE prior_recovery.contact_id=c.id
         AND prior_recovery.created_at>=m.created_at
         AND prior_recovery.created_at<m.created_at+INTERVAL '24 hours'
         AND prior_recovery.content LIKE 'Hi～欢迎来到 Neutro Sense 😊%'
         AND prior_recovery.content LIKE '%可以点下面的选项%'
         AND prior_recovery.delivery_status IN ('sent','delivered','read')
     )
     AND NOT EXISTS (
       SELECT 1 FROM messages readable_later
       WHERE readable_later.contact_id=c.id AND readable_later.role='user'
         AND (readable_later.created_at,readable_later.id)>(m.created_at,m.id)
         AND readable_later.content NOT LIKE
           '📎 [% sent a WhatsApp message that could not be displayed]'
     )
   THEN 1 ELSE 0 END DESC,m.created_at DESC,m.id DESC LIMIT 1
 ) inbound ON true
 ${FIRST_REPLY_SQL}
 ${RECOVERY_MENU_SQL}
 ${PREVIOUS_STEP_SQL}
 LEFT JOIN LATERAL (
   SELECT lead.id,lead.marketing_consent,lead.is_closed,lead.appointment_status,
     lead.treatment_interest,
     stage.system_key AS stage_key
   FROM leads lead LEFT JOIN pipeline_stages stage ON stage.id=lead.stage_id
   WHERE lead.contact_id=c.id ORDER BY lead.created_at DESC,lead.id DESC
   LIMIT 1
 ) lead ON true
 LEFT JOIN LATERAL (
   SELECT attribution.source,attribution.headline,attribution.body
   FROM lead_attributions attribution
   WHERE attribution.lead_id = lead.id
   ORDER BY attribution.attributed_at DESC,attribution.id DESC
   LIMIT 1
 ) ad_followup ON true
 LEFT JOIN whatsapp_sender_followup_treatment_state treatment_state
   ON treatment_state.sender_id=sa.id AND treatment_state.contact_id=c.id
   AND treatment_state.source_message_id<=inbound.id
 WHERE rule.enabled=TRUE
   AND rule.slot_hours IN(2,6,20)
   AND (${secondaryAutomationEligibleSql('c','$6','inbound','$7','$8')} OR ${MANUAL_SERVICE_CONTINUATION_SQL})
   AND ${reviewedContactFollowupGuardSql("c","inbound")}
   AND ${pendingAcceptedAppointmentAllowedSql("c")}
   AND ${sequenceAllowedSql()}
   ${CUSTOMER_FOLLOWUP_GUARD_SQL}
   ${SECONDARY_DECISION_HOLD_SQL}
   AND NOT ${temporaryStaffConversationSql('c','inbound')}
   AND ${pendingCancellationFollowupAllowedSql('c')}
   ${repeatSlotCooldownSql('$4::timestamptz')}
   AND c.mode='ai' AND c.takeover_by IS NULL
   AND NOT first_reply.staff_pending_action
   AND (NOT first_reply.staff_question OR rule.slot_hours=2
      OR ${RECOVERY_NO_SELECTION_SQL} OR ${bookingQuestionNudgeSql('$4::timestamptz')})
   AND ${secondaryAutomationAttentionAllowedSql("c","inbound")}
   AND ${clinicalFollowUpAnchorAllowedSql("c","inbound")}
   AND c.whatsapp_opt_out_at IS NULL
   AND c.whatsapp_marketing_opt_out_at IS NULL
   AND (
     (c.whatsapp_opt_in_at IS NOT NULL
       AND NULLIF(BTRIM(c.whatsapp_opt_in_source),'') IS NOT NULL
       AND lead.marketing_consent='opted_in')
     OR
     ($9::timestamptz IS NOT NULL
       AND inbound.created_at >= $9::timestamptz
       AND inbound.source_created_at >= $9::timestamptz
       AND COALESCE(lead.marketing_consent,'unknown')<>'opted_out')
     OR (${MANUAL_SERVICE_CONTINUATION_SQL}
       AND COALESCE(lead.marketing_consent,'unknown')<>'opted_out')
   )
   AND COALESCE(lead.is_closed,FALSE)=FALSE
   AND COALESCE(lead.appointment_status,'none')
     NOT IN('set','visited','confirmed','booked','completed')
   AND COALESCE(lead.stage_key,'')
     NOT IN('appointment_set','visited','confirmed','booked','completed')
   AND EXTRACT(HOUR FROM ($4::timestamptz AT TIME ZONE 'Asia/Kuala_Lumpur'))
       BETWEEN 7 AND 23
   AND (rule.slot_hours<>20 OR
       ${SEQUENCE_DUE_SQL} < inbound.created_at + INTERVAL '24 hours')
   AND ${SEQUENCE_DUE_SQL} <= $4::timestamptz
   -- Catch up after quiet hours or a worker interruption, but never send
   -- a stale follow-up more than eight hours after its original due time.
   AND ${SEQUENCE_DUE_SQL}
       > $4::timestamptz - INTERVAL '8 hours'
   -- Follow-ups run in order. A later step needs its preceding enabled
   -- sender-specific step to have been accepted, not merely scheduled.
   AND (previous_step.slot_hours IS NULL OR previous_step.completed_at IS NOT NULL
     OR ${EXPIRED_UNSENT_PREDECESSORS_SQL})
   AND inbound.created_at > $4::timestamptz - INTERVAL '24 hours'
   -- Routine staff information and forwards do not cancel AI-owned follow-ups.
   -- Staff questions, pending bookings and explicit takeover remain gated above.
   AND NOT EXISTS (
     SELECT 1 FROM whatsapp_sender_followup_attempts previous
     WHERE previous.sender_id=sa.id AND previous.contact_id=c.id
       AND previous.anchor_message_id=inbound.id
       AND previous.status IN('unknown','blocked')
       AND NOT ${stepOnlySkipSql('previous')}
       AND NOT (${deliveryOnlySql()} AND previous.status='unknown' AND previous.completed_at IS NOT NULL)
   )
   AND NOT EXISTS (
     SELECT 1 FROM whatsapp_sender_followup_attempts attempted
     WHERE attempted.sender_id=sa.id AND attempted.contact_id=c.id
       AND attempted.anchor_message_id=inbound.id
       AND attempted.slot_hours=rule.slot_hours
       AND (${DEFERRED_READY_PREDICATE})
   )
   -- Discovery only: do not generate a new draft while billing cannot settle.
   AND ${reviewedUnknownGateCandidateSql("c","sa")}
   AND (${deliveryOnlySql()} OR NOT EXISTS(SELECT 1 FROM whatsapp_sender_billing_gates preflight
     WHERE preflight.sender_id=sa.id AND preflight.owner_contact_id=c.id
       AND preflight.state IN ('reserved','awaiting_pricing')))
   AND (${deliveryOnlySql()} OR NOT EXISTS(SELECT 1 FROM whatsapp_sender_billing_alarms alarm
     WHERE alarm.sender_id=sa.id))
 ORDER BY inbound.created_at,c.id,rule.slot_hours
 LIMIT $5
`;

const POTENTIAL_DUE_SQL=deriveSecondaryPotentialDueSql(CANDIDATES_SQL,{
  fromTable:"whatsapp_sender_followup_rules",
  dueExpression:SEQUENCE_DUE_SQL,
  retryAtExpression:deferredRetryAtSql("whatsapp_sender_followup_attempts","inbound.id"),
  deferredReadyPredicate:DEFERRED_READY_PREDICATE,
  quietWindowEndMarker:"   -- Follow-ups run in order.",
});

function enabled(env) {
 return Boolean(secondaryAutomationActivation(env)) &&
   env.WHATSAPP_PAID_SECONDARY_AUTOMATION_MODE_ENABLED==="true" &&
   env.WHATSAPP_SECONDARY_FOLLOWUPS_ENABLED==="true" &&
   env.WHATSAPP_SECONDARY_AI_SEND_ENABLED==="true" &&
   env.WHATSAPP_SECONDARY_RECEIPT_INGRESS_ENABLED==="true" &&
   (deliveryOnlyEnabled(env)||env.WHATSAPP_SECONDARY_AUTO_RECONCILE_ENABLED==="true") &&
   (deliveryOnlyEnabled(env)||env.WHATSAPP_SECONDARY_BILLING_RESERVATIONS_ENABLED==="true") &&
   env.WHATSAPP_SECONDARY_OUTBOUND_TRANSPORT_ENABLED==="true";
}

const RECHECK_SQL=`
 SELECT EXISTS (
 SELECT 1 FROM whatsapp_sender_followup_rules rule
 JOIN whatsapp_sender_accounts sa ON sa.id=rule.sender_id
   AND sa.sender_key=$4 AND sa.meta_phone_number_id=$5
   AND sa.meta_account_id=$6 AND sa.state='active'
 JOIN contacts c ON c.id=$1 AND c.whatsapp_sender_id=sa.id
 JOIN whatsapp_sender_conversations sc ON sc.sender_id=sa.id
   AND sc.contact_id=c.id AND sc.state='bound'
   AND sc.customer_wa_id=c.whatsapp_number
 JOIN messages inbound ON inbound.id=$2 AND inbound.contact_id=c.id
   AND inbound.role='user' AND inbound.whatsapp_message_id IS NOT NULL
   AND NOT EXISTS(
     SELECT 1 FROM whatsapp_sender_coexistence_history_messages h
     WHERE h.message_id=inbound.id AND h.sender_id=sa.id
   )
 JOIN whatsapp_sender_message_context mc ON mc.message_id=inbound.id
   AND mc.conversation_id=sc.id
 ${FIRST_REPLY_SQL}
 ${RECOVERY_MENU_SQL}
 ${PREVIOUS_STEP_SQL}
 LEFT JOIN LATERAL (
   SELECT l.marketing_consent,l.is_closed,l.appointment_status,
     stage.system_key AS stage_key
   FROM leads l LEFT JOIN pipeline_stages stage ON stage.id=l.stage_id
   WHERE l.contact_id=c.id ORDER BY l.created_at DESC,l.id DESC LIMIT 1
 ) latest_lead ON TRUE
 JOIN whatsapp_sender_followup_attempts attempt ON
   attempt.sender_id=sa.id AND attempt.contact_id=c.id
   AND attempt.anchor_message_id=inbound.id
   AND attempt.slot_hours=$3 AND attempt.status='claimed'
 WHERE rule.sender_id=sa.id AND rule.slot_hours=$3 AND rule.enabled
   AND EXTRACT(EPOCH FROM rule.updated_at)::text=$7::text
   AND (${secondaryAutomationEligibleSql('c','$8','inbound','$9','$10')} OR ${MANUAL_SERVICE_CONTINUATION_SQL})
   AND ${reviewedContactFollowupGuardSql("c","inbound")}
   AND ${pendingAcceptedAppointmentAllowedSql("c")}
   AND ${sequenceAllowedSql("NOW()")}
   ${CUSTOMER_FOLLOWUP_GUARD_SQL}
   ${SECONDARY_DECISION_HOLD_SQL}
   AND NOT ${temporaryStaffConversationSql('c','inbound')}
   AND ${pendingCancellationFollowupAllowedSql('c')}
   ${repeatSlotCooldownSql('NOW()')}
   AND c.mode='ai' AND c.takeover_by IS NULL
   AND NOT first_reply.staff_pending_action
   AND (NOT first_reply.staff_question OR rule.slot_hours=2
      OR ${RECOVERY_NO_SELECTION_SQL} OR ${bookingQuestionNudgeSql('NOW()')})
   AND ${secondaryAutomationAttentionAllowedSql("c","inbound")}
   AND ${clinicalFollowUpAnchorAllowedSql("c","inbound")}
   AND (rule.slot_hours NOT IN (2,6) OR NOT
     ${deliveredStaffVideoCaptionSql("c.id","sc.id","inbound.created_at","rule.slot_hours")})
   AND c.whatsapp_opt_out_at IS NULL
   AND c.whatsapp_marketing_opt_out_at IS NULL
   AND (
     (c.whatsapp_opt_in_at IS NOT NULL
       AND NULLIF(BTRIM(c.whatsapp_opt_in_source),'') IS NOT NULL
       AND latest_lead.marketing_consent='opted_in')
     OR
     ($11::timestamptz IS NOT NULL
       AND inbound.created_at >= $11::timestamptz
       AND inbound.source_created_at >= $11::timestamptz
       AND COALESCE(latest_lead.marketing_consent,'unknown')<>'opted_out')
     OR (${MANUAL_SERVICE_CONTINUATION_SQL}
       AND COALESCE(latest_lead.marketing_consent,'unknown')<>'opted_out')
   )
   AND COALESCE(latest_lead.is_closed,FALSE)=FALSE
   AND COALESCE(latest_lead.appointment_status,'none')
     NOT IN('set','visited','confirmed','booked','completed')
   AND COALESCE(latest_lead.stage_key,'')
     NOT IN('appointment_set','visited','confirmed','booked','completed')
   AND NOT EXISTS(
     SELECT 1 FROM messages newer
     WHERE newer.contact_id=c.id AND newer.role='user'
       AND (newer.created_at,newer.id)>(inbound.created_at,inbound.id)
       AND (NOT ${RECOVERY_NO_SELECTION_SQL}
         OR newer.content NOT LIKE
            '📎 [% sent a WhatsApp message that could not be displayed]')
   )
   -- Routine staff information and forwards do not cancel AI-owned follow-ups.
   -- Staff questions, pending bookings and explicit takeover remain gated above.
   AND inbound.created_at + INTERVAL '24 hours' > NOW() + INTERVAL '2 minutes'
   AND (rule.slot_hours<>20 OR
       ${SEQUENCE_DUE_SQL} < inbound.created_at + INTERVAL '24 hours')
   AND ${SEQUENCE_DUE_SQL} <= NOW()
   AND ${SEQUENCE_DUE_SQL}
       > NOW() - INTERVAL '8 hours'
   AND (previous_step.slot_hours IS NULL OR previous_step.completed_at IS NOT NULL
     OR ${EXPIRED_UNSENT_PREDECESSORS_SQL})
   AND NOT EXISTS (
     SELECT 1 FROM whatsapp_sender_followup_attempts prior_problem
     WHERE prior_problem.sender_id=sa.id AND prior_problem.contact_id=c.id
       AND prior_problem.anchor_message_id=inbound.id
       AND prior_problem.id<>attempt.id
       AND prior_problem.status IN('unknown','blocked')
       AND NOT ${stepOnlySkipSql('prior_problem')}
       AND NOT (${deliveryOnlySql()} AND prior_problem.status='unknown' AND prior_problem.completed_at IS NOT NULL)
   )
   AND EXTRACT(HOUR FROM (NOW() AT TIME ZONE 'Asia/Kuala_Lumpur')) BETWEEN 7 AND 23
 ) AS allowed`;

async function runOnce({
  database=pool,env=process.env,
  now=new Date(),limit=10,
  sendText=sendSecondaryStaffText,
  store=messagesRepo,storage=mediaStorage,contacts=contactsRepo,
 getConfig=()=>configRepo.getConfig(),
 videoApproved=isCurrentApprovedFollowUpVideo,
 videoSelection=selectApprovedTreatmentVideo,
 videoQuarantined=isVerifiedFailedVideo,
 // Inject only the existing, scoped AI-copy helper for deterministic tests.
 personalize20h=createPersonalized20h,
 onUnexpectedFailure=()=>{},
}={}) {
  const cutoff=secondaryAutomationActivation(env);
  if (!enabled(env)||!cutoff)return{disabled:true,attempted:0,accepted:0};
  const allowedLimit=Math.max(1,Math.min(20,Number(limit)||10));
  const items=(await monitoredFollowUpRead(database,CANDIDATES_SQL,[
    env.WHATSAPP_SECONDARY_SENDER_KEY,
    env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID,
    env.WHATSAPP_SECONDARY_WABA_ID,now,allowedLimit,cutoff,
    env.WHATSAPP_SECONDARY_AUTOMATION_AUDIENCE,
    originalAdsOnlyCutoff(env),
    serviceFollowupParityActivation(env),
  ],"candidate",env)).rows||[];
  let attempted=0,accepted=0;
  for(let candidate of items) {
    const slot=Number(candidate.slot_hours);
    if(!SLOTS.has(slot) || !Number.isSafeInteger(Number(candidate.contact_id)))continue;
    const clinicConfig=getConfig();
    const adFollowUpPolicy=resolveAdFollowUpTreatment({
      adSource:candidate.ad_followup_source,
      headline:candidate.ad_followup_headline,body:candidate.ad_followup_body,
      customerTexts:candidate.customer_texts,
      services:clinicConfig?.services,serviceAliases:clinicConfig?.serviceAliases,
    });
    const requestedNextDayContact=requestsNextDayContact(candidate.customer_texts?.[0]);
    const latestDecision=classifyVerifiedTreatmentTurn({
      text:candidate.customer_texts?.[0],clinicConfig,
    });
    // Reject the entire reminder after an explicit withdrawal or deferral.
    const resetDecision=recoveryTopicDecision(candidate.customer_texts,clinicConfig);
    if(isStoppedDecision(latestDecision?.status) || isStoppedDecision(resetDecision?.status) ||
       isStoppedDecision(candidate.verified_treatment_status)){
       recordSecondaryDueDecision("secondary_service","candidate_stopped_treatment");continue;
     }
    const choice=chooseSecondaryFollowUpTreatment({
      candidate,clinicConfig,adFollowUpPolicy,latestDecision,
    });
    // Any signed staff caution or unresolved comparison must block an
    // obsolete named reminder, EVEN if an older customer selection is valid.
    // This is service-window copy safety, not a CRM or consent mutation.
    const staffAndCustomerTurns=(candidate.followup_topic_turns||[]).filter(turn=>turn.role==='user'||turn.is_staff!==false);
    const aiTopicDrift=assessAiFollowUpTopicDrift({turns:candidate.followup_topic_turns,clinicConfig,
      originalTreatment:choice.treatment,lastConfirmedMessageId:candidate.verified_treatment_source_message_id});
    const safety=staffTopicFeatureEnabled(env) && !candidate.recovery_no_selection
      ? assessFollowUpTopicSafety({
          turns:staffAndCustomerTurns,clinicConfig,
          lastConfirmedMessageId:candidate.verified_treatment_source_message_id,
          originalTreatment:choice.treatment,
        }) : {unsafe:false};
    const unsafeTopic=safety.unsafe===true||aiTopicDrift;
    const staffTopic=staffTopicFeatureEnabled(env) && !unsafeTopic && !resetDecision &&
      !candidate.recovery_no_selection &&
      latestDecision?.status!=="ambiguous" &&
      candidate.verified_treatment_status!=="ambiguous"
      ? resolveStaffDiscussedFollowUpTopic({
          turns:staffAndCustomerTurns,clinicConfig,
          lastConfirmedMessageId:candidate.verified_treatment_source_message_id,
        }) : null;
    // Keep the verified customer selection distinct from a staff-led topic.
    // Existing follow-up snapshots and cross-step checks still use ONLY this.
    const confirmedTreatment=candidate.recovery_no_selection?null:choice.treatment;
    // A neutral message must NEVER inherit old treatment-specific media.
    const generalOnly=unsafeTopic || candidate.recovery_no_selection ||
      (staffTopic?false:choice.generalOnly);
    const followupTreatment=generalOnly?null:
      staffTopic?.treatment||confirmedTreatment;
    const effectivePolicy=unsafeTopic
      ? {ambiguous:true,treatment:null,source:"unsafe_conversation_topic"}
      : confirmedTreatment
        ? {ambiguous:false,treatment:confirmedTreatment,source:"resolved_followup"}
        : adFollowUpPolicy;
    // Staff discussion is only the in-window copy/media topic. Keep the
    // customer-verified policy and the persisted snapshot unchanged.
    const discussionPolicy=staffTopic
      ? {ambiguous:false,treatment:staffTopic.treatment,
          source:"staff_discussed_followup"}
      : effectivePolicy;
    candidate={...candidate,adFollowUpPolicy:discussionPolicy,
      ...(resetDecision ? {recovery_topic_reset:true} : {}),
      staff_discussed_followup_topic:staffTopic?.treatment||null,
      unsafe_followup_topic:unsafeTopic,ai_topic_drift:aiTopicDrift};
    const customerLanguage=detectConversationLanguage(candidate.customer_texts||[],null,candidate.reply_language_preference);
    const commercialCustomerTexts=resetDecision ? (candidate.customer_texts||[]).slice(0,(candidate.customer_texts||[]).findIndex(value=>String(value||"").normalize("NFKC").trim()==="其他护理")+1) : candidate.customer_texts;
    // A generic "PM" provides no language evidence; fall back to the already
    // delivered first reply, not the internal ad name or CRM treatment.
    const replyLanguage=customerLanguage ||
      detectConversationLanguage([candidate.first_reply_text].filter(Boolean),null);
    // Customer-selected and staff-discussed treatments have different copy:
    // never imply a patient selected a service recommended only by staff.
    const localized=unsafeTopic
      ? neutralTreatmentFollowUpText({slot,language:replyLanguage})
      : staffTopic && !generalOnly && slot!==20
        ? staffDiscussedFollowUpText({slot,language:replyLanguage,
            treatment:staffTopic.treatment})
        : neutralMixedAdFollowUp({
          policy:generalOnly&&!resetDecision?adFollowUpPolicy:null,language:replyLanguage,slot,
        }) || localizedFollowUpText({
          slot,originalText:candidate.message_text,
          customerTexts:commercialCustomerTexts,
          languageEvidenceTexts:[...candidate.customer_texts||[],candidate.first_reply_text],
          languagePreference:replyLanguage,
          treatmentInterest:followupTreatment,
          selectedTreatment:followupTreatment,
          clinicConfig,
          forceGeneral:generalOnly,
        });
    const campaignReminder=!unsafeTopic && !resetDecision && !candidate.staff_reply && !candidate.recovery_no_selection
      ? secondaryCampaignServiceReminder({candidate,now:Number(now),language:replyLanguage,config:clinicConfig}) : null;
    // A question from staff gets one low-pressure nudge, not a treatment ad.
    const safeText=campaignReminder?.message || (candidate.recovery_no_selection
      ? recoveryNoSelectionReminderText(slot,replyLanguage,candidate.recovery_staff_has_replied===true || candidate.staff_reply===true)
      : candidate.staff_reply && candidate.staff_question
        ? gentleStaffQuestionNudge(replyLanguage) : localized);
    // Do not burn a one-shot attempt for a language we cannot establish.
    if(!safeText&&!campaignReminder?.stop){recordSecondaryDueDecision("secondary_service","candidate_no_safe_copy");continue;}
    const staffVideoSent=candidate.staff_video_sent===true ||
      candidate.staff_video_placeholder_sent===true;
    // Do not consume a one-shot follow-up attempt or send media from a
    // configured 2h/6h rule until secondary media has independent approval.
    if(!requestedNextDayContact && !campaignReminder && candidate.media_key && !staffVideoSent && !generalOnly && !candidate.staff_reply &&
       !candidate.recovery_no_selection &&
       env.WHATSAPP_SECONDARY_AI_MEDIA_ENABLED!=="true"){recordSecondaryDueDecision("secondary_service","candidate_media_disabled");continue;}
    // Atomic unique one-shot claim across Render worker instances.
    const claimed=await database.query(
      `INSERT INTO whatsapp_sender_followup_attempts
        (sender_id,contact_id,anchor_message_id,slot_hours)
       VALUES($1,$2,$3,$4) ${reclaimClause("whatsapp_sender_followup_attempts")}`,
      [candidate.sender_id,candidate.contact_id,candidate.inbound_id,slot]
    );
    const id=claimed.rows?.[0]?.id;
    if(!id){recordSecondaryDueDecision("secondary_service","candidate_claim_conflict");continue;}
    attempted++;
    let messageId=null;
    let phase="initial_recheck";
    let checkingVideo=false;
    const fail=async(code)=>{
      // Before a message is saved, no provider send is attempted. Keep that
      // one-shot slot blocked without labelling it a possibly delivered
      // WhatsApp message. Once saved, provider acceptance may be ambiguous:
      // preserve 'unknown' and never retry automatically.
      const beforeSave=messageId===null;
      await database.query(
        beforeSave
          ? "UPDATE whatsapp_sender_followup_attempts SET status='blocked',error_code=$2,completed_at=NOW() WHERE id=$1 AND status='claimed'"
          : "UPDATE whatsapp_sender_followup_attempts SET status='unknown',error_code=$2,completed_at=NOW() WHERE id=$1 AND status='claimed'",
        [id,String(code||"unknown").slice(0,120)]
      );
    };
    const preSendCheck=async()=>{
      const result=await database.query(RECHECK_SQL,[
        candidate.contact_id,candidate.inbound_id,slot,
        env.WHATSAPP_SECONDARY_SENDER_KEY,
        env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID,
        env.WHATSAPP_SECONDARY_WABA_ID,
        candidate.rule_version,cutoff,
        env.WHATSAPP_SECONDARY_AUTOMATION_AUDIENCE,
        originalAdsOnlyCutoff(env),
        serviceFollowupParityActivation(env),
      ]);
      if(result.rows?.[0]?.allowed!==true)return false;
      if(!checkingVideo)return true;
      const evidence=await database.query(RECENT_STAFF_VIDEO_SQL,[
        candidate.contact_id,candidate.conversation_id,candidate.inbound_at,
      ]);
      return evidence.rows?.[0]?.allowed===true;
    };
    try {
      // A personal callback request should not become a generic testimonial.
      // Surface it to staff rather than promise a timed automated send outside
      // the verified provider window. A blocked one-shot prevents later sales
      // stages for this anchor. A new inbound starts a fresh eligible exchange.
      if(requestedNextDayContact){
        if(!await preSendCheck()){await fail("sender_followup_policy_changed");continue;}
        const owner=await contacts.getContactById(candidate.contact_id);
        if(owner?.mode==="ai" && owner.whatsapp_sender_key===env.WHATSAPP_SECONDARY_SENDER_KEY &&
           String(owner.whatsapp_sender_id)===String(candidate.sender_id)){
          const date=new Date(new Date(candidate.inbound_at).getTime()+86400000);
          const requestedDay=Number.isFinite(date.getTime())
            ? new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kuala_Lumpur",year:"numeric",month:"2-digit",day:"2-digit"}).format(date)
            : "the next day";
          if(!owner.needs_attention)await contacts.setAttention(candidate.contact_id,true,
            "Customer requested a personal follow-up on "+requestedDay+". Check their calendar/appointment preference and reply at the requested time.");
        }
        await fail("customer_requested_personal_next_day_followup");
        continue;
      }
      if(campaignReminder?.stop){await fail("rm68_campaign_expired");continue;}
      // One-shot deterministic block. Do not keep reconsidering the same
      // captioned 2-hour video after staff has already introduced it.
      if((slot===2 || slot===6) && candidate.staff_video_caption_sent===true){
        await fail(slot===2
          ? "staff_already_sent_video_introduction"
          : "staff_already_sent_customer_example_video");
        continue;
      }
      if(!await preSendCheck()){await fail("sender_followup_policy_changed");continue;}
      phase="media_selection";
      const selectedVideo=!campaignReminder && !staffVideoSent && !candidate.recovery_no_selection &&
        !candidate.staff_reply && !generalOnly &&
        !candidate.media_key && slot!==20 &&
        env.WHATSAPP_SECONDARY_AI_MEDIA_ENABLED==="true" ? videoSelection({
          slot,treatmentInterest:followupTreatment,
          env,clinicConfig,storage:mediaStorage,
        }) : null;
      let key=(campaignReminder || staffVideoSent || generalOnly || candidate.staff_reply ||
        candidate.recovery_no_selection) ? null
        : candidate.media_key || selectedVideo?.mediaKey || null;
      // Stop reusing an immutable video that Meta already rejected with a
      // signed 131053 media-upload failure. A normal service reminder can
      // continue as text within the existing customer window and AI rules.
      const videoWasQuarantined=Boolean(key &&
        await videoQuarantined({
          database,senderId:candidate.sender_id,mediaKey:key,env,
        }));
      if(videoWasQuarantined && !textWithoutVideo(replyLanguage)){
        await fail("sender_followup_quarantined_video_no_safe_language");continue;
      }
      if(videoWasQuarantined)key=null;
      checkingVideo=Boolean(key);
      const mediaType=key ? (candidate.media_key?candidate.media_type:selectedVideo?.mediaType) : null;
      const mediaMime=key ? (candidate.media_key?candidate.media_mime_type:selectedVideo?.mediaMimeType) : null;
      const mediaFilename=key ? (candidate.media_key?candidate.media_filename:selectedVideo?.mediaFilename) : null;
      // Never inherit approval forever from the saved rule. The source
      // clinic may remove/replace a video after rule creation.
      const liveVideoApproval=()=>{
        try{return videoApproved({
          slot,mediaKey:key,env,clinicConfig:getConfig(),storage:mediaStorage,
        })===true;}catch{return false;}
      };
      if(key && (mediaType!=="video" || !liveVideoApproval())){
        await fail("sender_followup_video_approval_revoked");continue;
      }
      const useSharedVideoCache=Boolean(key && secondaryVideoCacheEligible({
        env,storage,mediaKey:key,
      }));
      let bytes=null;
      if(key){
        const mime=mediaMime;
        const kind=mediaType;
        const filename=mediaFilename;
        if(!ALLOWED_MIME[kind]?.has(mime) ||
          !/^[A-Za-z0-9._ -]{1,180}$/.test(String(filename||""))){
          await fail("sender_followup_media_invalid");continue;
        }
        // Preserve the existing pre-save media validation when cache is OFF.
        // With the cache ON, a HEAD validates the object before any reuse,
        // avoiding a full R2 download on each approved follow-up.
        if(!useSharedVideoCache){
          bytes=await storage.downloadMedia(key,{maxBytes:MAX_MEDIA});
          if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>MAX_MEDIA){
            await fail("sender_followup_media_unavailable");continue;
          }
        }
      }
      // Use sender-bound SECONDARY history for optional 20h AI copy.
      // If AI declines or temporarily fails, use a reviewed, treatment-neutral
      // service reminder in the verified customer language. Do not bypass an
      // identity/policy failure, fabricate a treatment, or retry a sent slot.
      let outboundText=videoWasQuarantined
        ?textWithoutVideo(replyLanguage,followupTreatment,{staffDiscussed:Boolean(staffTopic),slot}):safeText;
      let aiMode=null;
      const modelOwnedFollowup=resolveAiReplyAuthorityMode(clinicConfig)!=="legacy";
      let appointmentConversation=[];
      phase="ai_generation";
      // An unresolved comparison is not a clinical contraindication. Let the
      // enabled model ask a neutral clarifying question without old media.
      // Explicit withdrawal and staff treatment cautions remain blocked.
      const neutralComparison = ["staff_multiple_treatment_options","customer_unresolved_treatment_comparison"].includes(safety.reason);
      const contextualAiEnabled = !campaignReminder && !candidate.recovery_no_selection && (!generalOnly || (aiTopicDrift && !safety.unsafe) || neutralComparison) &&
        (slot===20
          ? env.WHATSAPP_SECONDARY_20H_AI_PERSONALIZATION_ENABLED==="true"
          : env.WHATSAPP_SECONDARY_EARLY_AI_FOLLOWUPS_ENABLED==="true");
      if(modelOwnedFollowup && unsafeTopic && !contextualAiEnabled && !candidate.staff_question){
        await fail("unsafe_followup_topic_no_model_copy");continue;
      }
      if(contextualAiEnabled){
        const mediaTreatment=key ? configuredVideoTreatment(key,clinicConfig,followupTreatment) : null;
        const personalized=await personalize20h({candidate,database,env,mediaTreatment,mediaAttached:Boolean(key)});
        appointmentConversation=personalized?.appointmentConversation||[];
        if(!personalized?.ok){
          const code=personalized?.code||"secondary_contextual_ai_unavailable";
          if(["skip","stop_sequence","human_review"].includes(personalized?.action)){
            // Never replace a do-not-send decision with generic sales copy.
            // A clinical/staff review must also be visible in Inbox: silently
            // blocking one slot would otherwise leave the patient unassisted.
            if(personalized.action==="human_review"){
              try {
                if(await preSendCheck()){
                  const reviewOwner=await contacts.getContactById(candidate.contact_id);
                  if(reviewOwner?.mode==="ai" &&
                     reviewOwner.whatsapp_sender_key===env.WHATSAPP_SECONDARY_SENDER_KEY &&
                     String(reviewOwner.whatsapp_sender_id)===String(candidate.sender_id)){
                    await contacts.setAttention(candidate.contact_id,true,
                      "Secondary WhatsApp AI follow-up needs staff review. Check the latest customer request before contacting them.",
                       {adAttentionOnly:require("../utils/neutroAttentionPolicy").isNeutroAttentionScope(reviewOwner,clinicConfig,env)&&
                         !(staffAndCustomerTurns.filter(m=>m.role==="user").slice(-1).some(m=>
                           require("../utils/aiReviewPolicy").hasClinicalMediaRisk(m.content)||
                           require("../utils/attentionTriggers").isActiveSafetyConcern(m.content)||
                           require("../utils/attentionTriggers").isExplicitStaffRequest(m.content)))});
                  }
                }
              } catch(error){
                console.error("[Secondary follow-up] Could not alert staff after AI review:",
                  error?.message||error);
              }
            }
            await fail(code);
            continue;
          }
          // Preserve the pre-existing 20h neutral fallback for transient errors.
          // A failed early-stage review must not fall back to an unreviewed send.
          const fallback=!modelOwnedFollowup && slot===20 && !unsafeTopic && SAFE_20H_FALLBACK_CODES.has(code)
            ? neutral20hFallbackText(replyLanguage):null;
          if(!fallback){
            if(modelOwnedFollowup && messageId===null && ["secondary_20h_ai_unavailable","secondary_20h_context_unavailable","secondary_contextual_ai_unavailable"].includes(code)){
              const deferred=await database.query(`UPDATE whatsapp_sender_followup_attempts
                SET status='deferred',error_code='secondary_ai_generation_deferred',retry_after=CASE
                  WHEN defer_count>=8 THEN NOW()+INTERVAL '24 hours'
                  ELSE NOW()+LEAST(900,30*POWER(2,LEAST(defer_count,5)))*INTERVAL '1 second' END,
                  defer_count=LEAST(8,defer_count+1),completed_at=NULL
                WHERE id=$1 AND status='claimed' AND message_id IS NULL AND wamid IS NULL
                RETURNING id`,[id]);
              if(deferred.rows?.length)continue;
            }
            await fail(code);continue;
          }
          outboundText=fallback;
          aiMode="neutral_20h_fallback";
        }else{
          outboundText=personalized.message;
          aiMode=personalized.mode;
        }
      }
      if(slot===20&&!campaignReminder&&!(aiMode!==null&&aiMode!=="neutral_20h_fallback"&&resolveAiReplyAuthorityMode(clinicConfig)!=="legacy")){
        const original=outboundText;
        outboundText=adaptNeutroAppointmentInvitation({
          // Appointment continuity uses the full recent timing history, not the pricing topic.
          message:outboundText,customerTexts:[...(candidate.customer_texts||[])].reverse(),
          receivedAt:candidate.inbound_at,
          conversation:appointmentConversation,
          language:replyLanguage,businessConfig:clinicConfig,
          preserveNaturalReply:aiMode!==null&&aiMode!=="neutral_20h_fallback"&&resolveAiReplyAuthorityMode(clinicConfig)!=="legacy",
        });
        if(outboundText!==original){
          // Check the final rewrite, including a declarative slot check.
          // If optional AI history was not loaded, the existing verified
          // first reply is the only available unanswered outbound evidence.
          const copyContext=appointmentConversation.length?appointmentConversation:
            candidate.first_reply_text?[{role:"user"},{role:"assistant",content:candidate.first_reply_text}]:[];
          const violation=followUpCopyViolation(outboundText,copyContext);
          if(violation){await fail(violation);continue;}
        }
      }
      // Keep service-window reminders focused on the customer's enquiry.
      // The marketing sender must still verify consent separately.
      if(!await preSendCheck()){
        await fail("secondary_followup_policy_changed_after_ai");continue;
      }
      phase="contact_lookup";
      const contact=await contacts.getContactById(candidate.contact_id);
      if(contact?.whatsapp_sender_key!==env.WHATSAPP_SECONDARY_SENDER_KEY ||
         String(contact.whatsapp_sender_id)!==String(candidate.sender_id)){
        await fail("sender_followup_owner_changed");continue;
      }
      phase="message_save";
      const saved=await store.saveMessage(candidate.contact_id,
        "assistant",outboundText,null,null,null,null,
        key?mediaMime:null,{
          whatsappTemplate:{automatedSecondaryFollowup:true,
            senderKey:env.WHATSAPP_SECONDARY_SENDER_KEY,
            slotHours:slot,anchorMessageId:candidate.inbound_id,
            treatmentInterest:confirmedTreatment||null,
            discussionTreatment:staffTopic?.treatment||null,
            recoveryNoSelection:candidate.recovery_no_selection===true},
          isAutomatedFollowUp:true,mediaKey:key||null,
          // Record the actual resolved targeting decision, not the older CRM label.
          // Staff-question nudges, generic copy and AI fallbacks have no named target.
          followUpTargetingRecorded:true,
          followUpTargetService:campaignReminder || candidate.staff_reply || generalOnly ||
            aiMode==="neutral_20h_fallback" ? null : followupTreatment,
          followUpMessageMode:aiMode==="neutral_20h_fallback" ? "ai_fallback" :
            aiMode!==null ? "ai_personalized" : "fixed",
          mediaFilename:key?mediaFilename:null,
          initialDeliveryStatus:"unknown",
          initialDeliveryError:"Sender-scoped follow-up attempted; provider delivery not confirmed.",
        });
      messageId=saved.id;
      await database.query(
        "UPDATE whatsapp_sender_followup_attempts SET message_id=$2 WHERE id=$1",
        [id,messageId]
      );
      phase="provider_dispatch";
      const result=await sendText({
        contact,messageId,text:outboundText,
        origin:"followup",preSendCheck,anchorMessageId:candidate.inbound_id,
        ...(key?{dispatchTransport:async transport=>dispatchSecondaryFollowUpVideo({
          transport,mediaKey:key,mimeType:mediaMime,filename:mediaFilename,
          caption:outboundText,env,storage,preSendCheck,liveVideoApproval,
          prefetchedBytes:bytes,
        })}:{}),
      },{env,database});
      phase="provider_result_persist";
      if(result?.success===true && /^wamid\./.test(String(result.wamid||""))) {
        await store.setWhatsappMessageId(messageId,result.wamid,{
          preserveVerifiedSecondaryReceipt:true,
        });
      }
      if(result?.success===true && result?.unknown!==true &&
         /^wamid\./.test(String(result.wamid||""))) {
        // A signed failed receipt may arrive before Meta HTTP returns to
        // this worker. Never promote its already-unknown slot to accepted.
        const finalized=await database.query(
          "UPDATE whatsapp_sender_followup_attempts SET status='accepted',wamid=$2,completed_at=NOW() WHERE id=$1 AND status='claimed'",
          [id,result.wamid]
        );
        if(finalized.rowCount===1)accepted++;
      } else if(key && result?.code==="secondary_provider_definitively_rejected" &&
                result?.definitivelyRejected===true &&
                result?.unknown!==true && !result?.wamid) {
        // The /messages call was never accepted. In particular, a video
        // codec failure or definitive /media HTTP rejection is not an
        // unknown delivery. Billing has already committed "rejected" and
        // reset the per-contact gate. The original slot remains one-shot;
        // staff may prepare a corrected NEW video under normal policy.
        const reason=result?.providerFailureKind==="media_preflight_rejected"
          ? "sender_followup_video_preflight_rejected"
          : "sender_followup_video_upload_rejected";
        const marked=await database.query(
          "UPDATE messages SET delivery_status='failed',delivery_error=$2 "+
          "WHERE id=$1 AND contact_id=$3 AND role='assistant' "+
          "AND whatsapp_message_id IS NULL AND delivery_status='unknown' "+
          "RETURNING id",
          [messageId,reason,candidate.contact_id]
        );
        if(marked.rowCount!==1) {
          await fail("secondary_video_rejected_status_unverified");
        }else{
          await database.query(
            "UPDATE whatsapp_sender_followup_attempts SET status='blocked',"+
            "error_code=$2,completed_at=NOW() WHERE id=$1 "+
            "AND message_id=$3 AND status='claimed'",
            [id,reason,messageId]
          );
        }
      } else if(await deferProvenUnsent({
        database,table:"whatsapp_sender_followup_attempts",
        attemptId:id,messageId,contactId:candidate.contact_id,result,
      })){
        // Confirmed pre-provider billing refusal. The old Inbox draft stays
        // cancelled; another scheduler may reclaim only this exact slot.
      } else {
        // Retain a known provider ID even if the billing write failed. Only
        // an explicitly no-WAMID outcome can use automatic fresh-reply recovery.
        if (result?.code==="secondary_staff_billing_outcome_unverified" &&
            !result?.wamid && result?.unknown===true) {
          await fail("secondary_staff_billing_outcome_unverified_no_wamid");
        } else await fail(result?.code||"sender_followup_delivery_unconfirmed");
      }
    }catch{
      // Never automatically replay this one-shot attempt. Report a fixed,
      // content-free processing phase, not error messages or customer data.
      const safePhases=new Set([
        "initial_recheck","media_selection","ai_generation","contact_lookup",
        "message_save","provider_dispatch","provider_result_persist",
      ]);
      const safePhase=safePhases.has(phase)?phase:"unknown";
      try{onUnexpectedFailure({phase:safePhase,slot});}catch{}
      const prefix=messageId?"sender_followup_after_save_":"sender_followup_before_save_";
      if(messageId!==null && safePhase==="message_save"){
        const deferred=await deferProvenUnsent({database,table:"whatsapp_sender_followup_attempts",attemptId:id,messageId,contactId:candidate.contact_id,result:{success:false,preProviderCancelled:true,noReservation:true}}).catch(()=>false);
        if(deferred)continue;
      }
      await fail(prefix+safePhase).catch(()=>{});
    }
  }
  return {disabled:false,attempted,accepted};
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
   serviceFollowupParityActivation(env),
 ];
 const sql=contactIds?scopeSecondaryDueSql(POTENTIAL_DUE_SQL,params.length+1):POTENTIAL_DUE_SQL;
 const result=await monitoredFollowUpRead(database,sql,
   contactIds?[...params,contactIds]:params,"due-time hint",env);
 return result.rows?.[0]||null;
}

let scheduler=null;
function start({env=process.env,run=runOnce,readNextDue=nextPotentialDueAt,
 database=pool,events=realtimeEvents,createTimer,now}={}){
 if(!enabled(env)||scheduler)return false;
 scheduler=createSecondaryDueScheduler({
   label:"Secondary WhatsApp service followup scheduler",
   run,readNextDue,database,env,events,createTimer,now,
   // Keep full send guards; skip only when the fresh hint proves no due slot.
   preflightDueHint:true,scopeEventHints:true,batchRoutineMessageEvents:true,
   // The service RECHECK_SQL binds $4 to sender key, not wall-clock time.
   // Candidate discovery alone gates new sends and hard-blocks 00:00-06:59.
   // Do not treat the differently bound recheck SQL as a time predicate.
   quietHoursPreflight:hasSecondaryClinicQuietHoursGuard(CANDIDATES_SQL),
 });
 return scheduler.start();
}
function stop(){scheduler?.stop();scheduler=null;}
module.exports={
 CANDIDATES_SQL,RECHECK_SQL,RECENT_STAFF_VIDEO_SQL,POTENTIAL_DUE_SQL,PREVIOUS_STEP_SQL,enabled,
 serviceFollowupParityActivation,bookingQuestionNudgeSql,runOnce,
 nextPotentialDueAt,start,stop,
};
