const { temporarySavingsUntil } = require("../utils/neonTemporarySavings");
const { optionalWorkersPauseDelay } = require("../utils/optionalWorkersPause");
const { alignedIdleRecoveryDelay } = require("../utils/maintenanceWindow");
const { pool } = require("../db/db");
const { sessionLateralSql } = require("../db/whatsappFreeEntrySessionSql");
const { CONVERSATION_LOCK_NAMESPACE } = require("../db/conversationLock");
const clinicConfig = require("../config/clinicConfig");
const { automatedRepliesEnabled } = require("./automaticReplyControl");
const whatsappTemplates = require("./whatsappTemplateService");
const zeroCostGuard = require("./whatsappZeroCostGuard");
const whatsapp = require("./whatsappService");
const promoImagesRepo = require("../db/promoImagesRepo");
const mediaCache = require("./whatsappFreeEntryMediaCache");
const messagesRepo = require("../db/messagesRepo");
const mediaStorage = require("./mediaStorageService");
const freeEntryReport = require("../db/whatsappFreeEntryReportRepo");
const realtimeEvents = require("../utils/realtimeEvents");
const { recordPresentationWakeSkip } = require("../utils/refreshWakeDiagnostics");
const { createAdaptiveWorkerTimer } = require("../utils/adaptiveWorkerTimer");
const { quietHoursStatus } = require("../utils/quietHours");
const { pendingAcceptedAppointmentAllowedSql } = require("../utils/pendingAcceptedAppointmentFollowUp");
const { terminalFollowUpDecisionSql } = require("../utils/followUpDecisionSql");
const { effectiveSlotDueAt } = require("../utils/freeEntrySchedule");
const { inferConfiguredServiceFromText } = require("../utils/serviceInterest");
const { selectTemplateSpec, buildStaticMarketingTemplate, materializeTemplateMediaSpec, validateApprovedMedia, validateTemplateRules, enrichAutomatedTemplateSpec, prepareAutoPromotionMedia, SUPPORTED_LANGUAGES } = require("../utils/freeEntryTemplateSelection");
const {
  freeEntryEnabled,
  eligibleFreeEntryTime,
} = require("../utils/whatsappFreeEntryWindow");

const CHECK_INTERVAL_MS = 5 * 60 * 1000;
// When no actionable slot is due, use an hourly backstop. Conversation,
// configuration and billing-evidence events still wake this worker promptly.
const IDLE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const MAX_BATCH_SIZE = 20;
// Only a strictly policy-rejected request that NEVER reached Meta can be
// re-claimed. Unknown, failed, accepted, and manual cancellations stay one-shot.
const SAFE_POLICY_DEFERRAL = "FREE_ONLY_POLICY_DEFERRED_NO_PROVIDER_SEND";
function safelyDeferredAttemptSql(alias) {
  return `${alias}.status = 'cancelled'
    AND ${alias}.error = '${SAFE_POLICY_DEFERRAL}'
    AND ${alias}.wamid IS NULL
    AND ${alias}.message_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM messages deferred_message
      WHERE deferred_message.id = ${alias}.message_id
        AND deferred_message.contact_id = ${alias}.contact_id
        AND deferred_message.role = 'assistant'
        AND deferred_message.whatsapp_message_id IS NULL
        AND deferred_message.delivery_status = 'cancelled'
    )`;
}
let running = false;
let timer = null;
let timerSubscriptions = [];

// A fresh Meta pricing callback on the first real business response is required.
// Ad attribution alone is not sufficient billing proof. A narrow pre-activation
// grace period may include already consented, verified-free CTWA leads whose
// first reply happened shortly before this feature was enabled. No catch-up
// sends occur outside the normal per-slot due windows.
// A recent provider-verified business reply is a NECESSARY condition in both
// existing selectors. Seed the expensive contact/epoch joins with that small
// set. Do not filter the recursive historical epoch itself: older overlapping
// ad referrals still determine the true first reply and billing ceiling.
// No pricing, appointment, consent, staff, retry or final-send guard changes.
function recentVerifiedContactsSql(contactScoped = false) {
  return `WITH recent_verified_contacts AS MATERIALIZED (
    SELECT DISTINCT recent.contact_id
    FROM messages recent
    JOIN whatsapp_free_entry_pricing_evidence recent_proof
      ON recent_proof.wamid=recent.whatsapp_message_id
    WHERE recent.role='assistant'
      AND recent.whatsapp_message_id IS NOT NULL
      AND recent.created_at > now() - interval '7 days'
      AND recent.created_at >= $1::timestamptz - interval '24 hours'
      AND recent_proof.pricing_type='free_entry_point'
      AND recent_proof.billable=false
      AND recent_proof.delivery_status IN ('sent','delivered','read')
      ${contactScoped ? "AND ($2::integer IS NULL OR recent.contact_id=$2::integer)" : ""}
  )`;
}

const candidateSql = `
  ${recentVerifiedContactsSql(true)}
  SELECT c.id AS contact_id, c.whatsapp_number, c.mode, c.whatsapp_opt_in_at,c.reply_language_preference,
         origin.created_at AS first_inbound_at,
         first_reply.id AS first_reply_message_id,
         first_reply.created_at AS first_reply_at,
         last_inbound.created_at AS last_inbound_at,
         evidence.pricing_type AS evidence_type,
         lead.treatment_interest,
         lead.temperature AS lead_temperature,
         lead.started_message_id AS lead_started_message_id,
         origin.id AS epoch_origin_message_id,
         latest_ad.treatment_interest AS referral_treatment_interest,
         latest_ad.treatment_source AS referral_treatment_source,
         COALESCE(NULLIF(latest_ad.ad_name,''),ad_insights.ad_name) AS referral_ad_name,
         latest_ad.origin_message_id AS latest_ad_message_id,
         (SELECT array_agg(text_content ORDER BY msg_time DESC) FROM (
           SELECT m.content AS text_content, m.created_at AS msg_time
           FROM messages m WHERE m.contact_id = c.id AND m.role = 'user'
             AND (m.created_at,m.id) >= (latest_ad.origin_at,latest_ad.origin_message_id)
           ORDER BY m.created_at DESC, m.id DESC LIMIT 8
         ) recent) AS recent_inbound_messages,
         (SELECT COALESCE(array_agg(slot_hours), '{}') FROM whatsapp_free_entry_followup_attempts existing
          WHERE existing.first_reply_message_id = first_reply.id
            AND NOT (${safelyDeferredAttemptSql('existing')})) AS claimed_slots,
         (SELECT COALESCE(array_agg(DISTINCT m.whatsapp_template->>'name'), '{}')
            FROM whatsapp_free_entry_followup_attempts previous
            JOIN messages m ON m.id=previous.message_id
            WHERE previous.first_reply_message_id=first_reply.id
              AND previous.status='accepted'
              AND m.whatsapp_template->>'name' IS NOT NULL) AS used_template_names,
         (SELECT COUNT(*)::integer
            FROM whatsapp_free_entry_followup_attempts previous
            WHERE previous.first_reply_message_id=first_reply.id
              AND previous.status='accepted') AS accepted_extended_sends,
         (SELECT COALESCE(array_agg(DISTINCT media.media_key), '{}')
            FROM messages media
            WHERE media.contact_id = c.id AND media.role = 'assistant'
              AND media.id IS DISTINCT FROM $5::integer
              AND media.created_at >= origin.created_at
              AND NULLIF(media.media_key, '') IS NOT NULL
              AND media.delivery_status IS DISTINCT FROM 'failed'
              AND media.delivery_status IS DISTINCT FROM 'cancelled') AS previously_sent_media_keys,
         true AS source_is_ctwa
  FROM recent_verified_contacts seed
  JOIN contacts c ON c.id=seed.contact_id
  JOIN LATERAL (
    SELECT l.id, l.is_closed, l.appointment_status, l.marketing_consent, l.treatment_interest,
           l.temperature, l.started_message_id,
           s.stage_type, s.system_key
    FROM leads l
    LEFT JOIN pipeline_stages s ON s.id = l.stage_id
    WHERE l.contact_id = c.id
    ORDER BY l.is_closed ASC, l.created_at DESC, l.id DESC
    LIMIT 1
  ) lead ON true
  ${sessionLateralSql({ contactAlias: 'c', ceilingParam: '$8' })}
  JOIN messages origin ON origin.id = referral.origin_message_id
       AND origin.contact_id = c.id AND origin.role = 'user'
  JOIN LATERAL (
    SELECT reply.id, reply.created_at, reply.whatsapp_message_id
    FROM messages reply
    WHERE reply.contact_id = c.id AND reply.role = 'assistant'
      AND reply.whatsapp_message_id IS NOT NULL
      AND reply.created_at >= origin.created_at
      AND reply.created_at < origin.created_at + interval '24 hours'
    ORDER BY reply.created_at ASC, reply.id ASC
    LIMIT 1
  ) first_reply ON true
  JOIN whatsapp_free_entry_pricing_evidence evidence
       ON evidence.wamid = first_reply.whatsapp_message_id
  JOIN LATERAL (
    SELECT e.origin_message_id, e.treatment_interest, e.treatment_source, e.ad_name, e.meta_ad_id,
      message.created_at AS origin_at
    FROM whatsapp_free_entry_referrals e
    JOIN messages message ON message.id=e.origin_message_id
    WHERE e.contact_id=c.id
      AND (message.created_at,message.id) >= (origin.created_at,origin.id)
      AND message.created_at < first_reply.created_at +
        ($8::integer * interval '1 hour')
    ORDER BY message.created_at DESC,message.id DESC LIMIT 1
  ) latest_ad ON true
  LEFT JOIN LATERAL (
    SELECT insight.ad_name FROM meta_ad_insights_daily insight
    WHERE insight.ad_id=latest_ad.meta_ad_id
      AND NULLIF(BTRIM(insight.ad_name),'') IS NOT NULL
    ORDER BY insight.insight_date DESC, insight.updated_at DESC LIMIT 1
  ) ad_insights ON true
  JOIN LATERAL (
    SELECT inbound.created_at
    FROM messages inbound
    WHERE inbound.contact_id = c.id AND inbound.role = 'user'
    ORDER BY inbound.created_at DESC, inbound.id DESC LIMIT 1
  ) last_inbound ON true
  WHERE c.channel = 'whatsapp'
    AND c.whatsapp_number IS NOT NULL
    AND COALESCE(c.mode, 'ai') <> 'human'
    AND c.needs_attention = false
    AND c.whatsapp_opt_in_at IS NOT NULL
    AND NULLIF(BTRIM(c.whatsapp_opt_in_source), '') IS NOT NULL
    AND c.whatsapp_opt_out_at IS NULL
    AND c.whatsapp_marketing_opt_out_at IS NULL
    AND lead.marketing_consent = 'opted_in'
    AND (SELECT count(*) FROM whatsapp_free_entry_followup_attempts sent
         WHERE sent.first_reply_message_id=first_reply.id AND sent.status='accepted') < LEAST(CARDINALITY($4::integer[]), 4)
    AND lead.is_closed = false
    AND COALESCE(lead.stage_type, 'open') = 'open'
    AND COALESCE(lead.system_key, '') NOT IN ('appointment_set','visited')
    AND ${pendingAcceptedAppointmentAllowedSql("c")}
     AND COALESCE(lead.appointment_status, 'none') NOT IN ('set','visited')
    AND (referral.ctwa_clid IS NOT NULL OR referral.meta_ad_id IS NOT NULL)
    AND evidence.pricing_type = 'free_entry_point'
    AND evidence.billable = false
    AND evidence.delivery_status IN ('sent','delivered','read')
    -- Do not advance after a rejected, unconfirmed or unreconciled send.
    AND NOT EXISTS (
      SELECT 1 FROM whatsapp_free_entry_followup_attempts prior
      LEFT JOIN whatsapp_free_entry_pricing_evidence prior_billing
        ON prior_billing.wamid = prior.wamid
      WHERE prior.first_reply_message_id = first_reply.id
        AND prior.id IS DISTINCT FROM $6::bigint
        -- Reconciliation never retries the original claimed slot. It only
        -- permits later eligible slots to advance after manual review.
        AND NOT EXISTS (
          SELECT 1 FROM whatsapp_free_only_reconciliations audit
          WHERE audit.attempt_id=prior.id
            AND audit.verified_billing_hub=true
        )
        AND (
          prior.status IN ('sending', 'failed', 'unknown')
          OR (
            prior.status = 'accepted'
            AND (
              prior_billing.wamid IS NULL
              OR prior_billing.pricing_type <> 'free_entry_point'
              OR prior_billing.billable IS DISTINCT FROM false
              OR prior_billing.delivery_status = 'failed'
            )
          )
        )
    )
    -- Admit at most 24 hours of verified, consented CTWA leads preceding the
    -- feature activation. The usual future 48h/66h slot windows still apply.
    AND first_reply.created_at >= $1::timestamptz - interval '24 hours'
    AND (first_reply.created_at >= $1::timestamptz
      OR c.whatsapp_opt_in_at <= $1::timestamptz)
    AND first_reply.created_at > now() - interval '7 days'
    -- RM68 chest assessment is an event-only offer. Never send unrelated
    -- general Pulse Wave templates to this campaign session.
    AND NOT EXISTS (
      SELECT 1 FROM messages event_reply
      WHERE event_reply.contact_id=c.id AND event_reply.role='assistant'
        AND event_reply.created_at>=origin.created_at
        AND event_reply.created_at<origin.created_at+interval '24 hours'
        AND (
          (event_reply.content LIKE '%我们目前推出【胸部专业检查 + 脉冲波疏通乳腺护理】%'
           AND event_reply.content LIKE '%首次体验只需 RM68%')
          OR (event_reply.content LIKE '%Our limited-time breast wellness assessment + gentle pulse wave care offer%'
              AND event_reply.content LIKE '%First trial: RM68%')
          OR (event_reply.content LIKE '%Promosi terhad penilaian kesejahteraan payudara + penjagaan gelombang denyutan lembut%'
              AND event_reply.content LIKE '%Percubaan pertama: RM68%')
        )
    )
    -- Later customer replies are allowed; restart silence only after
    -- a genuine business response to the latest inbound WhatsApp message.
    AND EXISTS (
      SELECT 1 FROM messages responded
      WHERE responded.contact_id = c.id AND responded.role = 'assistant'
        AND responded.whatsapp_message_id IS NOT NULL
        AND responded.created_at > last_inbound.created_at
        AND responded.delivery_status IS DISTINCT FROM 'failed'
    )
    -- Coordinate with Follow-up 3, pricing graphics and manual staff sends.
    AND NOT EXISTS (
      SELECT 1 FROM messages recent_send
      WHERE recent_send.contact_id = c.id
        AND recent_send.role = 'assistant'
        AND recent_send.created_at > now() - interval '5 hours'
        AND recent_send.id IS DISTINCT FROM $5::integer
        AND recent_send.delivery_status IS DISTINCT FROM 'cancelled'
    )
    -- Personal WhatsApp follow-ups do not produce Meta webhook echoes.
    -- A staff-confirmed sales outcome therefore suppresses the remaining
    -- extended AI marketing sequence for the same lead/session.
    AND NOT EXISTS (
      SELECT 1 FROM sales_follow_up_tasks manual
      JOIN leads handled ON handled.id = manual.lead_id
      WHERE handled.contact_id = c.id
        AND manual.updated_at >= first_reply.created_at
    )
    -- Staff interventions take precedence over automated marketing.
    AND NOT EXISTS (
      SELECT 1 FROM messages staff_reply
      WHERE staff_reply.contact_id = c.id
        AND staff_reply.role = 'assistant'
        AND staff_reply.sent_by_username IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM users human_staff
          WHERE human_staff.username = staff_reply.sent_by_username
        )
        AND (staff_reply.created_at, staff_reply.id) >
          (first_reply.created_at, first_reply.id)
    )
    -- A conversation-level stop from the AI also blocks later free-entry
    -- marketing templates. Step-only skips remain eligible.
    AND NOT EXISTS (
      SELECT 1 FROM follow_up_ai_decisions d
      JOIN messages decision_anchor ON decision_anchor.id = d.trigger_message_id
        AND decision_anchor.contact_id = c.id
      WHERE d.contact_id = c.id
        AND decision_anchor.created_at >= origin.created_at
        AND ${terminalFollowUpDecisionSql("d")}
    )
    AND ($2::integer IS NULL OR c.id = $2::integer)
    -- Only take due, unclaimed slots. Completed/old contacts cannot fill the
    -- page and starve more recent leads when ad volume rises.
    AND ($2::integer IS NOT NULL OR EXISTS (
      SELECT 1
      FROM unnest($4::integer[]) AS slot(hours)
      WHERE NOT EXISTS (
        SELECT 1 FROM whatsapp_free_entry_followup_attempts prior
        WHERE prior.first_reply_message_id = first_reply.id
          AND prior.slot_hours = slot.hours
          AND NOT (${safelyDeferredAttemptSql('prior')})
      )
      AND now() >= first_reply.created_at +
        (slot.hours - CASE WHEN slot.hours = (SELECT max(n) FROM unnest($4::integer[]) AS n WHERE n < $8::integer)
         THEN 12 ELSE 0 END) * interval '1 hour'
      AND now() < first_reply.created_at + (slot.hours + 12) * interval '1 hour'
      AND now() >= last_inbound.created_at + interval '24 hours'
    ))
  ORDER BY first_reply.created_at ASC, c.id ASC
  LIMIT $3::integer OFFSET $7::integer
`;

function settings(env = process.env) {
  if (!freeEntryEnabled(env) || !automatedRepliesEnabled(env)) return null;
  const cfg = clinicConfig.automatedFollowUp;
  if (cfg?.enabled !== true || cfg?.freeEntry?.enabled !== true) return null;
  const activatedAt = cfg.freeEntry.activatedAt;
  const activatedTime = new Date(activatedAt).getTime();
  const templateName = String(cfg.freeEntry.templateName || "").trim();
  const language = String(cfg.freeEntry.language || "").trim();
  const fallbackLanguage = String(cfg.freeEntry.fallbackLanguage || "zh_CN").trim();
  const slots = cfg.freeEntry.slotsHours;
  const templateRules = cfg.freeEntry.templateRules || [];
  // Conservative by default: seven-day rollout must be verified for this account.
  const sevenDayVerified = String(env.WHATSAPP_FEP_7DAY_VERIFIED || "").toLowerCase() === "true";
  if (!activatedAt || !Number.isFinite(activatedTime) ||
      !templateName || !/^[a-z0-9_]+$/.test(templateName) ||
      !SUPPORTED_LANGUAGES.has(language) ||
      !["zh_CN","en_US","ms"].includes(fallbackLanguage) ||
      !Array.isArray(slots) || !slots.length || slots.length > 6 ||
      slots.some((hour) => !Number.isInteger(hour) || hour < 25 || hour > 166) ||
      !validateTemplateRules(templateRules, slots, clinicConfig.services || []))
    return null;
  return { activatedAt: new Date(activatedTime).toISOString(),
    templateName, language, fallbackLanguage, slots, templateRules, sevenDayVerified };
}

// Keep the seven-day follow-up ceiling independent of Strict RM0.
// Customer replies and staff messaging must not depend on a global billing gate.
// A deliberate rollout flag AND independently qualified, post-72h Meta
// free_entry_point / billable=false evidence are still mandatory for 96h/144h.
// Re-check on discovery, claim and immediately before Meta sends. If proof
// cannot be verified, skip ONLY the post-72h slots (48h/66h still work).
async function alignedSettings(active, database = pool) {
  if (!active) return active;
  if (active.sevenDayVerified !== true) {
    return { ...active, sevenDayVerified: false };
  }
  try {
    const ceiling = await zeroCostGuard.authorizedCeilingHours({ database });
    return { ...active, sevenDayVerified: ceiling === 168 };
  } catch (error) {
    console.warn("[WhatsApp FEP] Day 4–7 proof unavailable; continuing 48h/66h only:",
      error?.message);
    return { ...active, sevenDayVerified: false };
  }
}

function selectedSlot(candidate, slots, now = new Date()) {
  const reply = new Date(candidate.first_reply_at).getTime();
  const clock = new Date(now).getTime();
  for (const slotHours of slots) {
    const due = reply + slotHours * 3600000;
    const effectiveDue = effectiveSlotDueAt(candidate.first_reply_at, slotHours,
      slots, clinicConfig.automatedFollowUp?.quietHours,
      { maxCeilingHours: candidate.sevenDayVerified ? 168 : 72 });
    // Never catch up a missed day by blasting several templates together.
    if (clock > due + 12 * 3600000 || candidate.claimed_slots?.includes(slotHours)) continue;
    if (eligibleFreeEntryTime({
      firstInboundAt: candidate.first_inbound_at,
      firstReplyAt: candidate.first_reply_at,
      lastInboundAt: candidate.last_inbound_at,
      evidenceType: candidate.evidence_type,
      sourceIsCtwa: candidate.source_is_ctwa,
      slotHours, now, earlyDueAt: effectiveDue,
      maxCeilingHours: candidate.sevenDayVerified ? 168 : 72,
    })) return slotHours;
  }
  return null;
}

async function listCandidates(active, database = pool, contactId = null, {
  excludeMessageId = null, currentAttemptId = null, offset = 0,
} = {}) {
  const effective = await alignedSettings(active, database);
  const query = await database.query(candidateSql,
    [effective.activatedAt, contactId, contactId ? 1 : MAX_BATCH_SIZE, effective.slots,
      excludeMessageId, currentAttemptId, offset, effective.sevenDayVerified ? 168 : 72]);
  return query.rows;
}

async function claim(candidate, slotHours, requested, database = pool) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1::integer, $2::integer)",
      [CONVERSATION_LOCK_NAMESPACE, candidate.contact_id]);
    const active = await alignedSettings(requested, client);
    const fresh = (await listCandidates(active, client, candidate.contact_id))[0];
    if (!fresh || fresh.first_reply_message_id !== candidate.first_reply_message_id ||
        !active.slots.includes(slotHours) ||
        !eligibleFreeEntryTime({
          firstInboundAt: fresh.first_inbound_at,
          firstReplyAt: fresh.first_reply_at,
          lastInboundAt: fresh.last_inbound_at,
          evidenceType: fresh.evidence_type,
          sourceIsCtwa: fresh.source_is_ctwa,
          slotHours,
          maxCeilingHours: active.sevenDayVerified ? 168 : 72,
          earlyDueAt: effectiveSlotDueAt(fresh.first_reply_at, slotHours,
            active.slots, clinicConfig.automatedFollowUp?.quietHours,
            { maxCeilingHours: active.sevenDayVerified ? 168 : 72 }),
        })) {
      await client.query("ROLLBACK");
      return null;
    }
    // Only a conclusively unattempted, strictly policy-blocked slot may
    // be recycled under the same per-conversation advisory lock.
    let result = await client.query(
      `UPDATE whatsapp_free_entry_followup_attempts deferred
       SET status='sending',message_id=NULL,wamid=NULL,error=NULL,
           updated_at=now()
       WHERE deferred.contact_id=$1
         AND deferred.first_reply_message_id=$2
         AND deferred.slot_hours=$3
         AND (${safelyDeferredAttemptSql('deferred')})
       RETURNING deferred.id`,
      [candidate.contact_id,candidate.first_reply_message_id,slotHours]
    );
    if (!result.rows.length) {
      result = await client.query(
        `INSERT INTO whatsapp_free_entry_followup_attempts
         (contact_id, first_reply_message_id, slot_hours)
         VALUES ($1, $2, $3)
         ON CONFLICT (first_reply_message_id, slot_hours) DO NOTHING
         RETURNING id`,
        [candidate.contact_id, candidate.first_reply_message_id, slotHours]
      );
    }
    await client.query("COMMIT");
    return result.rows[0]?.id || null;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally { client.release(); }
}

async function finish(attemptId, status, values = {}) {
  await pool.query(
    `UPDATE whatsapp_free_entry_followup_attempts
     SET status = $2, message_id = COALESCE($3, message_id),
         wamid = COALESCE($4, wamid),
         error = $5, updated_at = now()
     WHERE id = $1`,
    [attemptId, status, values.messageId || null,
      values.wamid || null, values.error || null]
  );
}

async function processCandidate(candidate, requested, template, now = new Date(), explicitSpec = null, templateCatalog = null) {
  if (temporarySavingsUntil(process.env, new Date(now).getTime())) return "temporarily_paused";
  const active = await alignedSettings(requested);
  const slotHours = selectedSlot({...candidate, sevenDayVerified:active.sevenDayVerified}, active.slots, now);
  if (!slotHours) return "not_due";
  let spec = explicitSpec || enrichAutomatedTemplateSpec(
    selectTemplateSpec(candidate, slotHours, active), template
  );
  if (!spec) return "unsupported_or_ambiguous_template_media";
  if (candidate.used_template_names?.includes(spec.templateName)) return "template_already_used";
  if (!await validateApprovedMedia(template, spec)) return "media_validation_failed";
  const quiet = quietHoursStatus(now, clinicConfig.automatedFollowUp?.quietHours);
  if (quiet.active) return "quiet_hours";

  // Never claim/consume a follow-up slot to discover that the provider-send
  // guard is going to reject it. If another send is pending or the strict
  // 7-day billing evidence is absent, leave this slot eligible for a later
  // sweep. Final reserve() still locks and rechecks right before calling Meta.
  const senderGate = await require("./whatsappSenderDispatchGuard")
    .checkWhatsAppDispatchContact({
      id: candidate.contact_id,
      channel: "whatsapp",
      whatsapp_number: candidate.whatsapp_number,
    });
  if (senderGate) return "sender_not_ready";
  const preflight = await zeroCostGuard.preflightTemplate(candidate.whatsapp_number, { now, contactId: candidate.contact_id });
  if (!preflight.allowed) {
    console.warn("[WhatsApp FEP] deferred before claim:", preflight.code);
    return "billing_preflight_deferred";
  }

  const attemptId = await claim(candidate, slotHours, active);
  if (!attemptId) return "already_claimed_or_ineligible";

  let message = null;
  let acceptedWamid = null;
  try {
    // The candidate page is a snapshot. Recheck stored media after claiming,
    // including any manual/in-window video sent while this worker was waiting.
    if (spec.mediaKey) {
      const alreadySent = await pool.query(
        `SELECT DISTINCT media_key FROM messages
         WHERE contact_id=$1 AND role='assistant'
           AND NULLIF(media_key, '') IS NOT NULL
           AND id IS DISTINCT FROM $3::integer
           AND created_at >= $2::timestamptz
           AND delivery_status IS DISTINCT FROM 'failed'
           AND delivery_status IS DISTINCT FROM 'cancelled'`,
        [candidate.contact_id, candidate.first_inbound_at, message?.id || null]
      );
      const previousMedia = alreadySent.rows.map((row) => row.media_key);
      if (await mediaAlreadyShared(spec.mediaKey, previousMedia)) {
        // Another outbound sender may have published this video between
        // candidate selection and acquiring the claimed slot. Re-select only
        // this slot's configured, approved TEXT fallback before creating the
        // message. Never reuse the video or improvise unrelated copy.
        const fallback = await selectClaimedVideoFallback(
          candidate, slotHours, active, templateCatalog, previousMedia);
        if (!fallback) {
          await finish(attemptId, "cancelled", {
            error: "Media already sent in this ad conversation; no approved slot text fallback",
          });
          return "media_already_sent";
        }
        template = fallback.template;
        spec = fallback.spec;
      }
    }
    // Every value comes from a configured service/active clinic promotion;
    // never from AI-generated text or arbitrary customer-supplied URLs.
    // Upload image assets to Meta using the already validated public-config
    // clinic image bytes. No server-side video compression is performed.
    let uploadedImageId = null;
    let uploadedImageMime = null;
    if (spec.autoPromoImageId) {
      const metadata = await promoImagesRepo.getPublicImageMetadata(spec.autoPromoImageId);
      if (!["image/jpeg","image/png"].includes(metadata?.mime_type)) {
        await finish(attemptId, "cancelled", { error: "Configured promotion image is no longer public" });
        return "media_unavailable";
      }
      uploadedImageMime = metadata.mime_type;
      uploadedImageId = mediaCache.get(spec.autoPromoImageId, uploadedImageMime);
      if (!uploadedImageId) {
        const prepared = await prepareAutoPromotionMedia(spec);
        if (!prepared || prepared.mimeType !== uploadedImageMime) {
          await finish(attemptId, "cancelled", { error: "Configured promotion image no longer available or valid" });
          return "media_unavailable";
        }
        uploadedImageId = await whatsapp.uploadMedia(
          prepared.buffer, prepared.mimeType, prepared.filename
        );
        if (!uploadedImageId) {
          await finish(attemptId, "cancelled", { error: "Meta refused the promotion image upload" });
          return "media_upload_failed";
        }
        mediaCache.put(spec.autoPromoImageId, uploadedImageMime, uploadedImageId);
      }
    }
    const built = buildStaticMarketingTemplate(
      template, materializeTemplateMediaSpec(spec), whatsappTemplates,
      { mediaId: uploadedImageId }
    );
    if (!built) {
      await finish(attemptId, "cancelled", { error: "Unapproved or invalid media/template pairing" });
      return "invalid_template";
    }
    const metadata = {
      name: template.name, language: template.language, category: "MARKETING",
      components: built.components, values: built.values,
      sourceService: spec.identifiedTreatment || spec.serviceName,
      mediaKey: spec.mediaKey || null,
      mediaUrl: spec.autoPromoImageId ? "/promo-images/" + spec.autoPromoImageId :
        spec.mediaKey ? null : spec.mediaUrl || null,
      templateSignature: whatsappTemplates.templateSignature(template),
      automatedFreeEntry: true, slotHours,
      marketingConsentConfirmed: true,
      consentOptInAt: candidate.whatsapp_opt_in_at,
    };
    message = await messagesRepo.saveMessage(
      candidate.contact_id, "assistant", built.preview,
      null, null,
      spec.autoPromoImageId ? "/promo-images/" + spec.autoPromoImageId :
        spec.mediaKey ? null : (spec.mediaUrl || null),
      null, uploadedImageMime || (template.header?.format === "VIDEO" ? "video/mp4" :
        template.header?.format === "IMAGE" ?
          (String(spec.mediaKey || spec.mediaUrl || "").toLowerCase().includes(".png") ?
            "image/png" : "image/jpeg") : null),
      { mediaKey: spec.mediaKey || null, whatsappTemplate: metadata,
        isAutomatedFollowUp: true,
        initialDeliveryStatus: "unknown",
        initialDeliveryError: "Awaiting WhatsApp template delivery confirmation." }
    );
    await pool.query(
      "UPDATE whatsapp_free_entry_followup_attempts SET message_id=$2 WHERE id=$1",
      [attemptId, message.id]
    );

    // Recheck after writes and immediately before the provider call. If Meta's
    // approval or the lead's state changed, keep the claim terminal.
    const liveActive = await alignedSettings(settings());
    const fresh = liveActive &&
      (await listCandidates(liveActive, pool, candidate.contact_id, {
        excludeMessageId: message.id, currentAttemptId: attemptId,
      }))[0];
    if (!fresh || fresh.first_reply_message_id !== candidate.first_reply_message_id ||
      fresh.used_template_names?.includes(spec.templateName) ||
      !eligibleFreeEntryTime({
        firstInboundAt: fresh.first_inbound_at,
        firstReplyAt: fresh.first_reply_at,
        lastInboundAt: fresh.last_inbound_at,
        evidenceType: fresh.evidence_type,
        sourceIsCtwa: fresh.source_is_ctwa,
        slotHours,
        maxCeilingHours: liveActive.sevenDayVerified ? 168 : 72,
        earlyDueAt: effectiveSlotDueAt(fresh.first_reply_at, slotHours,
          liveActive.slots, clinicConfig.automatedFollowUp?.quietHours,
          { maxCeilingHours: liveActive.sevenDayVerified ? 168 : 72 }),
      }) ||
      quietHoursStatus(new Date(), clinicConfig.automatedFollowUp?.quietHours).active ||
      !(await (async () => {
        // Fresh policy, contact, template AND media checks must still select
        // the same exact send, including text fallback and Meta's en variant.
        const selected = templateCatalog
          ? await selectEligibleTemplate(fresh, slotHours, liveActive, templateCatalog)
          : null;
        // Keep the original directly-invoked sender path for approved image
        // templates; the scheduler supplies a catalog and uses the stricter
        // full re-selection path for both video and text fallbacks.
        const base = !templateCatalog ? selectTemplateSpec(fresh, slotHours, liveActive) : null;
        const current = selected?.spec || (base &&
          enrichAutomatedTemplateSpec({ ...base, language: template.language }, template));
        const languageMatches = selected
          ? selected.template.language === template.language
          : base && (base.language === template.language ||
              (base.language === "en_US" && template.language === "en") ||
              template.language === liveActive.fallbackLanguage);
        return current && languageMatches &&
          current.templateName === spec.templateName &&
          current.mediaKey === spec.mediaKey &&
          current.mediaUrl === spec.mediaUrl &&
          current.serviceName === spec.serviceName &&
          current.autoPromoImageId === spec.autoPromoImageId &&
          current.bodyValue === spec.bodyValue;
      })())) {
      await messagesRepo.setDeliveryStatusById(message.id, "cancelled", "No longer eligible");
      await finish(attemptId, "cancelled", { messageId: message.id, error: "No longer eligible" });
      return "cancelled";
    }
    const readyToSend = buildStaticMarketingTemplate(
      template, materializeTemplateMediaSpec(spec), whatsappTemplates,
      { mediaId: uploadedImageId }
    );
    if (!readyToSend || !await validateApprovedMedia(template, spec)) {
      await messagesRepo.setDeliveryStatusById(message.id, "cancelled",
        "Media unavailable or outside WhatsApp format/size limits");
      await finish(attemptId, "cancelled", { messageId: message.id,
        error: "Media unavailable or outside WhatsApp format/size limits" });
      return "media_unavailable";
    }
    const response = await whatsappTemplates.sendApprovedTemplate(
      { id: candidate.contact_id, channel: "whatsapp",
        whatsapp_number: candidate.whatsapp_number },
      { templateName: template.name, languageCode: template.language,
        templateCategory: "MARKETING", components: readyToSend.components,
        treatmentInterest: spec.identifiedTreatment || null,
        expectedOptInAt: fresh.whatsapp_opt_in_at,
        currentMessageId: message.id,
        currentFollowUpAttemptId: attemptId }
    );
    if (response?.wamid) {
      acceptedWamid = response.wamid;
      // Keep provider identity in the durable attempt before the Inbox write.
      // A DB interruption must not discard the only Meta message ID.
      await finish(attemptId, "sending", {
        messageId: message.id, wamid: acceptedWamid
      });
      await messagesRepo.setWhatsappMessageId(message.id, acceptedWamid);
      await finish(attemptId, "accepted", {
        messageId: message.id, wamid: acceptedWamid
      });
      realtimeEvents.publish("conversation_changed", {
        contactId: candidate.contact_id, messageId: message.id,
        reason: "free_entry_template_accepted"
      });
      return "accepted";
    }
    // Provider-policy blocks are not a failed send attempt. They cannot
    // generate WhatsApp charges, and must not poison eligibility for later
    // slots as though a provider request had actually been attempted.
    if (response?.policyBlocked===true && !response?.wamid) {
      await messagesRepo.setDeliveryStatusById(
        message.id,"cancelled",response.error||"WhatsApp policy blocked send"
      );
      // Only central free-only guard denials can be retryable; consent and
      // opt-out denials must not silently restart marketing sends.
      const retryable = String(response?.policyCode || "").startsWith("zero_cost_");
      await finish(attemptId,"cancelled",{
        messageId:message.id,
        error:retryable ? SAFE_POLICY_DEFERRAL :
          (response.error || "WhatsApp messaging policy denied send")
      });
      return retryable ? "policy_deferred" : "policy_cancelled";
    }
    const status = response?.unknown ? "unknown" : "failed";
    // An explicit Meta rejection can indicate an invalid/expired media ID.
    // Force a fresh upload next time; never retry this ambiguous slot.
    if (spec.autoPromoImageId && status === "failed") mediaCache.forget(spec.autoPromoImageId);
    await messagesRepo.setDeliveryStatusById(
      message.id, status, response?.error || "Template delivery not confirmed"
    );
    await finish(attemptId, status, {
      messageId: message.id, error: response?.error || "Not confirmed"
    });
    return status;
  } catch (err) {
    // An exception after the provider request is ambiguous. Never automatically
    // resend this slot because the first attempt might have reached Meta.
    if (message && !acceptedWamid) {
      await messagesRepo.setDeliveryStatusById(
        message.id, "unknown", "Extended follow-up delivery not confirmed"
      ).catch(() => {});
    }
    // Never clear an accepted WAMID after an unrelated persistence failure.
    // The terminal 'unknown' claim prevents a blind repeat of that step.
    await finish(attemptId, "unknown", {
      messageId: message?.id, wamid: acceptedWamid,
      error: String(err?.message || err).slice(0, 300),
    }).catch(() => {});
    console.error("[WhatsApp FEP] send outcome unknown:", err);
    return "unknown";
  }
}

// Compare R2 object ETags as well as keys. Some treatment slots store identical
// video bytes under different filenames, and a customer must never see the
// same footage twice just because their treatment interest changed.
async function mediaAlreadyShared(mediaKey, previousKeys, store = mediaStorage) {
  if (!mediaKey || !Array.isArray(previousKeys) || !previousKeys.length) return false;
  if (previousKeys.includes(mediaKey)) return true;
  if (!/\.mp4$/i.test(mediaKey)) return false;
  const videos = [...new Set(previousKeys)].filter((key) =>
    typeof key === "string" && key.endsWith(".mp4") && store.isSharedFollowUpConfigKey(key));
  if (!videos.length) return false;
  try {
    const current = await store.getSharedFollowUpMediaInfo(mediaKey);
    if (!current?.etag || !Number.isFinite(Number(current.bytes))) return true;
    for (const key of videos) {
      const previous = await store.getSharedFollowUpMediaInfo(key);
      if (!previous?.etag) return true;
      if (previous.etag === current.etag && Number(previous.bytes) === Number(current.bytes)) return true;
    }
    return false;
  } catch {
    // If we cannot prove the earlier video differs, prefer a text follow-up.
    return true;
  }
}

// A video sent by another worker after the slot was claimed must never be
// replayed. At this point no outbound template row exists, so a same-slot
// approved TEXT fallback can safely replace the pending video. This cannot
// make an unapproved or missing text rule sendable.
async function selectClaimedVideoFallback(candidate, slotHours, active,
  catalog, previousMedia, { resolve = resolveSafeTemplate,
    validate = validateApprovedMedia } = {}) {
  if (!catalog) return null;
  const fallback = resolve({
    ...candidate, previously_sent_media_keys: previousMedia,
  }, slotHours, active, catalog, { skipPreferred: true });
  if (!fallback || fallback.spec.mediaKey || fallback.spec.mediaUrl ||
      (fallback.template.header?.format || "TEXT") !== "TEXT" ||
      !(await validate(fallback.template, fallback.spec))) return null;
  return fallback;
}

// Use only an approved variant of the customer's language after the 24h window.
// Meta's existing English video templates use "en" rather than "en_US".
function approvedInLanguage(catalog, name, language) {
  const locales = language === "en_US" ? ["en_US", "en"] : [language];
  return catalog.find((item) => item.name === name &&
    locales.includes(item.language) && item.status === "APPROVED" &&
    item.category === "MARKETING") || null;
}

function resolveSafeTemplate(candidate, slotHours, active, catalog, {
  skipPreferred = false, build = buildStaticMarketingTemplate,
  materialize = materializeTemplateMediaSpec,
} = {}) {
  const preferred = selectTemplateSpec(candidate, slotHours, active);
  if (!preferred) return null;
  const usedNames = candidate.used_template_names || [];
  const previouslySent = candidate.previously_sent_media_keys || [];
  // Use the operator's wildcard text rule for THIS slot, never another slot's
  // template or an unrelated hardcoded follow-up. No wildcard means use the
  // clinic's configured default text template.
  const wildcard = (active.templateRules || []).find((rule) =>
    rule.slotHours === slotHours && rule.serviceName === "*" &&
    !rule.mediaKey && !rule.mediaUrl);
  // If the operator omitted a text rule for this slot, do not silently
  // repurpose the global default or another slot's marketing copy.
  const fallbackName = wildcard?.templateName || null;
  const usePreferred = !skipPreferred && !usedNames.includes(preferred.templateName) &&
    !(preferred.mediaKey && previouslySent.includes(preferred.mediaKey));
  const alternatives = usePreferred
    ? [{ ...preferred }]
    : [];
  if (preferred.mediaKey && fallbackName && fallbackName !== preferred.templateName &&
      !usedNames.includes(fallbackName)) {
    alternatives.push({
      ...preferred, templateName: fallbackName, serviceName: wildcard?.serviceName || null,
      mediaKey: "", mediaUrl: "", mediaSourceId: "", videoCodecVerified: false,
    });
  }
  for (const base of alternatives) {
    const template = approvedInLanguage(catalog, base.templateName, preferred.language);
    if (!template) continue;
    if (base.templateName !== preferred.templateName &&
        (template.header?.format || "TEXT") !== "TEXT") continue;
    const spec = enrichAutomatedTemplateSpec({ ...base, language: template.language }, template);
    if (spec && build(template, materialize(spec), whatsappTemplates,
      { allowUnuploadedMedia: true })) return { template, spec };
  }
  return null;
}

// Decide once, using the same rule and media checks at initial selection and
// immediately before the provider send. An already-seen or unusable video
// falls back only to the configured wildcard TEXT rule for this slot.
async function selectEligibleTemplate(candidate, slotHours, active, catalog, {
  validate = validateApprovedMedia, isDuplicate = mediaAlreadyShared,
  resolve = resolveSafeTemplate,
} = {}) {
  const primary = resolve(candidate, slotHours, active, catalog);
  if (primary &&
      !(primary.spec.mediaKey && await isDuplicate(primary.spec.mediaKey,
        candidate.previously_sent_media_keys || [])) &&
      await validate(primary.template, primary.spec)) return primary;
  const fallback = resolve(candidate, slotHours, active, catalog, { skipPreferred: true });
  if (fallback && await validate(fallback.template, fallback.spec)) return fallback;
  return null;
}

// Keep extra reminders selective; do not keep messaging cold/unknown leads.
function selectiveSlotAllowed(candidate, slotHours) {
  if (slotHours < 48) return true;
  if (String(candidate.lead_temperature || "").toLowerCase() === "cold") return false;
  if(candidate.referral_treatment_source==="conflict")
    return (candidate.recent_inbound_messages || []).some(message=>inferConfiguredServiceFromText(message));
  return Boolean(candidate.treatment_interest || candidate.referral_treatment_interest ||
    inferConfiguredServiceFromText(candidate.referral_ad_name) ||
    (candidate.recent_inbound_messages || [])
      .some((message) => inferConfiguredServiceFromText(message)));
}

// Respect a customer's explicit choice to decide later instead of treating
// their silence as permission for increasingly frequent marketing.
function customerRequestedPause(candidate) {
  const latest = String((candidate.recent_inbound_messages || [])[0] || "").trim();
  if (!latest) return false;
  return /(?:我考虑一下|我再(?:联系|通知|告诉|回复)|(?:等|待)我(?:安排|确认|看看)|有机会再联系|先不用|暂时不需要|不需要了|不用了|不方便过去|太远了|先忙|I(?:'ll| will) (?:confirm|let you know|contact you|get back)|let me (?:think|consider)|can I confirm (?:tomorrow|later)|not interested|too far away|saya (?:akan )?(?:confirm|hubungi) (?:nanti|kemudian)|tak berminat|terlalu jauh)/iu.test(latest);
}

async function run({ now = new Date(), env = process.env } = {}) {
  const pausedUntil = temporarySavingsUntil(env, new Date(now).getTime());
  if (pausedUntil) return { pausedUntil, candidates: 0, accepted: 0 };
  if (running) return { skipped: true };
  const configured = settings();
  if (!configured) return { disabled: true };
  running = true;
  try {
    const active = await alignedSettings(configured);
    const result = { candidates: 0, accepted: 0, skipped: 0, retryable: 0 };
    const catalog = await whatsappTemplates.listApprovedTemplates();
    if (!catalog.success) return { disabled: true, reason: "template_catalog_unavailable" };
    // The queue is paged so 20 contacts missing template variants cannot
    // continually starve all contacts behind them.
    const allCandidates = [];
    for (let offset = 0; offset < 5000; offset += MAX_BATCH_SIZE) {
      const page = await listCandidates(active, pool, null, { offset });
      allCandidates.push(...page);
      if (page.length < MAX_BATCH_SIZE) break;
    }
    result.candidates = allCandidates.length;
    for (const candidate of allCandidates) {
      const slotHours = selectedSlot({...candidate, sevenDayVerified:active.sevenDayVerified}, active.slots, now);
      if (!slotHours) { result.skipped++; continue; }
      if (customerRequestedPause(candidate)) {
        result.skipped++;
        await freeEntryReport.recordSkip(candidate.contact_id,
          candidate.first_reply_message_id, slotHours, "customer_asked_to_decide_later")
          .catch(() => {});
        continue;
      }
      if (!selectiveSlotAllowed(candidate, slotHours)) {
        result.skipped++;
        await freeEntryReport.recordSkip(candidate.contact_id,
          candidate.first_reply_message_id, slotHours, "low_interest_extra_followup")
          .catch(() => {});
        continue;
      }
      const resolved = await selectEligibleTemplate(
        candidate, slotHours, active, catalog.templates);
      if (!resolved) {
        result.skipped++;
        const reason = "no_distinct_approved_template_in_customer_language";
        await freeEntryReport.recordSkip(candidate.contact_id,
          candidate.first_reply_message_id, slotHours, reason).catch((error) =>
          console.warn("[WhatsApp FEP] failed to record skip:", error?.message));
        console.warn("[WhatsApp FEP] skipped", candidate.contact_id, slotHours, reason);
        continue;
      }
      const { template, spec } = resolved;
      const outcome = await processCandidate(candidate, active, template, now, spec, catalog.templates);
      if (outcome === "accepted") result.accepted++;
      else {
        result.skipped++;
        // Intentional declines, absent approved templates, sent-once failures
        // and confirmed opt-outs are not retryable. Only a temporary RM0 gate
        // deferral warrants continued five-minute checks for this due slot.
        if (outcome === "billing_preflight_deferred" || outcome === "policy_deferred") {
          result.retryable++;
        }
      }
    }
    return result;
  } finally { running = false; }
}


/**
 * Read-only scheduler hint, not an eligibility or send decision. Anchor to the
 * same CTWA billing epoch and first business reply as candidateSql, then
 * prune permanent stop states and claimed slots before calculating due times.
 * The original candidateSql, locked claim and final RM0 guard remain the
 * exclusive authorities for outbound sends.
 */
const potentialDueSql = `
  ${recentVerifiedContactsSql()}
  SELECT c.id AS contact_id, first_reply.id AS first_reply_message_id,
         first_reply.created_at AS first_reply_at,
         last_inbound.created_at AS last_inbound_at,
         last_outbound.created_at AS last_outbound_at,
         slot.hours AS slot_hours
  FROM recent_verified_contacts seed
  JOIN contacts c ON c.id=seed.contact_id
  JOIN LATERAL (
    SELECT l.id, l.is_closed, l.appointment_status, l.marketing_consent,
           s.stage_type, s.system_key
    FROM leads l LEFT JOIN pipeline_stages s ON s.id = l.stage_id
    WHERE l.contact_id = c.id
    ORDER BY l.is_closed ASC, l.created_at DESC, l.id DESC LIMIT 1
  ) lead ON true
  ${sessionLateralSql({ contactAlias: 'c', ceilingParam: '$3' })}
  JOIN messages origin ON origin.id = referral.origin_message_id
    AND origin.contact_id = c.id AND origin.role = 'user'
  JOIN LATERAL (
    SELECT reply.id, reply.created_at, reply.whatsapp_message_id
    FROM messages reply
    WHERE reply.contact_id = c.id AND reply.role = 'assistant'
      AND reply.whatsapp_message_id IS NOT NULL
      AND reply.created_at >= origin.created_at
      AND reply.created_at < origin.created_at + interval '24 hours'
    ORDER BY reply.created_at ASC, reply.id ASC LIMIT 1
  ) first_reply ON true
  JOIN whatsapp_free_entry_pricing_evidence proof
    ON proof.wamid = first_reply.whatsapp_message_id
    AND proof.pricing_type = 'free_entry_point'
    AND proof.billable = false
    AND proof.delivery_status IN ('sent','delivered','read')
  JOIN LATERAL (
    SELECT incoming.created_at FROM messages incoming
    WHERE incoming.contact_id = c.id AND incoming.role = 'user'
    ORDER BY incoming.created_at DESC, incoming.id DESC LIMIT 1
  ) last_inbound ON true
  LEFT JOIN LATERAL (
    SELECT outbound.created_at FROM messages outbound
    WHERE outbound.contact_id = c.id AND outbound.role = 'assistant'
      AND outbound.delivery_status IS DISTINCT FROM 'cancelled'
    ORDER BY outbound.created_at DESC, outbound.id DESC LIMIT 1
  ) last_outbound ON true
  CROSS JOIN unnest($2::integer[]) AS slot(hours)
  WHERE c.channel = 'whatsapp'
    AND c.whatsapp_number IS NOT NULL
    AND COALESCE(c.mode,'ai') <> 'human'
    AND c.needs_attention = false
    AND c.whatsapp_opt_in_at IS NOT NULL
    AND NULLIF(BTRIM(c.whatsapp_opt_in_source),'') IS NOT NULL
    AND c.whatsapp_opt_out_at IS NULL
    AND c.whatsapp_marketing_opt_out_at IS NULL
    AND lead.marketing_consent = 'opted_in'
    AND lead.is_closed = false
    AND COALESCE(lead.stage_type,'open') = 'open'
    AND COALESCE(lead.system_key,'') NOT IN ('appointment_set','visited')
    AND ${pendingAcceptedAppointmentAllowedSql("c")}
     AND COALESCE(lead.appointment_status,'none') NOT IN ('set','visited')
    AND (referral.ctwa_clid IS NOT NULL OR referral.meta_ad_id IS NOT NULL)
    AND first_reply.created_at >= $1::timestamptz - interval '24 hours'
    AND (first_reply.created_at >= $1::timestamptz
         OR c.whatsapp_opt_in_at <= $1::timestamptz)
    AND first_reply.created_at > now() - interval '7 days'
    AND slot.hours < $3::integer
    AND now() < first_reply.created_at + ($3::integer * interval '1 hour') - interval '1 hour'
    AND now() < first_reply.created_at + (slot.hours + 12) * interval '1 hour'
    AND (SELECT COUNT(*) FROM whatsapp_free_entry_followup_attempts sent
         WHERE sent.first_reply_message_id = first_reply.id
           AND sent.status = 'accepted') < LEAST(CARDINALITY($2::integer[]), 4)
    AND NOT EXISTS (
      SELECT 1 FROM whatsapp_free_entry_followup_attempts prior
      LEFT JOIN whatsapp_free_entry_pricing_evidence prior_billing
        ON prior_billing.wamid = prior.wamid
      WHERE prior.first_reply_message_id = first_reply.id
        AND NOT EXISTS (
          SELECT 1 FROM whatsapp_free_only_reconciliations audit
          WHERE audit.attempt_id=prior.id AND audit.verified_billing_hub=true
        )
        AND (
          prior.status IN ('sending','failed','unknown')
          OR (prior.status = 'accepted' AND (
            prior_billing.wamid IS NULL
            OR prior_billing.pricing_type <> 'free_entry_point'
            OR prior_billing.billable IS DISTINCT FROM false
            OR prior_billing.delivery_status = 'failed'
          ))
        )
    )
    AND EXISTS (
      SELECT 1 FROM messages responded
      WHERE responded.contact_id = c.id AND responded.role = 'assistant'
        AND responded.whatsapp_message_id IS NOT NULL
        AND responded.created_at > last_inbound.created_at
        AND responded.delivery_status IS DISTINCT FROM 'failed'
    )
    AND NOT EXISTS (
      SELECT 1 FROM messages staff_reply
      WHERE staff_reply.contact_id = c.id
        AND staff_reply.role = 'assistant'
        AND staff_reply.sent_by_username IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM users human_staff
          WHERE human_staff.username=staff_reply.sent_by_username
        )
        AND (staff_reply.created_at,staff_reply.id) >
            (first_reply.created_at,first_reply.id)
    )
    AND NOT EXISTS (
      SELECT 1 FROM follow_up_ai_decisions d
      JOIN messages decision_anchor ON decision_anchor.id = d.trigger_message_id
        AND decision_anchor.contact_id = c.id
      WHERE d.contact_id = c.id
        AND decision_anchor.created_at >= origin.created_at
        AND ${terminalFollowUpDecisionSql("d")}
    )
    AND NOT EXISTS (
      SELECT 1 FROM whatsapp_free_entry_followup_attempts prior
      WHERE prior.first_reply_message_id = first_reply.id
        AND prior.slot_hours = slot.hours
        AND NOT (${safelyDeferredAttemptSql('prior')})
    )
`;

// Compute due time in clinic-local time, so an ordinary last slot is not
// falsely treated as overdue 12h early. Legitimate quiet-hours advancement
// still uses the same effectiveSlotDueAt logic as the actual sender.
function summarizePotentialDue(rows, active, now = new Date()) {
  const clock = new Date(now).getTime();
  let nextFutureAt = null;
  let hasOverdue = false;
  for (const candidate of rows || []) {
    const slotHours = Number(candidate.slot_hours);
    const firstReplyMs = new Date(candidate.first_reply_at).getTime();
    const lastInboundMs = new Date(candidate.last_inbound_at).getTime();
    const outboundMs = candidate.last_outbound_at == null
      ? firstReplyMs
      : new Date(candidate.last_outbound_at).getTime();
    const effective = effectiveSlotDueAt(
      candidate.first_reply_at, slotHours, active.slots,
      clinicConfig.automatedFollowUp?.quietHours,
      { maxCeilingHours: active.sevenDayVerified ? 168 : 72 }
    );
    const effectiveMs = effective ? new Date(effective).getTime() : NaN;
    let dueMs = Math.max(
      effectiveMs,
      lastInboundMs + 24 * 3600000,
      outboundMs + 5 * 3600000
    );
    if (!Number.isFinite(dueMs)) continue;
    // Do not poll repeatedly while the configured quiet hours prohibit
    // sending. Wake at their end instead, provided the slot still exists.
    const quiet = quietHoursStatus(
      new Date(Math.max(dueMs, clock)),
      clinicConfig.automatedFollowUp?.quietHours
    );
    if (quiet.active && quiet.endsAt) {
      dueMs = Math.max(dueMs, Date.parse(quiet.endsAt));
    }
    const expiresMs = firstReplyMs + (slotHours + 12) * 3600000;
    const ceilingMs = firstReplyMs +
      (active.sevenDayVerified ? 168 : 72) * 3600000 - 3600000;
    // A newly replied-to lead may need 24h of silence after the remaining
    // slot window has already expired. Do not keep scheduling impossible work.
    if (dueMs >= expiresMs || dueMs >= ceilingMs) continue;
    if (dueMs <= clock) hasOverdue = true;
    else if (nextFutureAt === null || dueMs < nextFutureAt) nextFutureAt = dueMs;
  }
  return {
    nextDueAt: nextFutureAt === null ? null : new Date(nextFutureAt),
    hasOverdue,
  };
}

async function nextPotentialDueAt(active, database = pool) {
  const aligned = await alignedSettings(active, database);
  const result = await database.query(potentialDueSql, [
    aligned.activatedAt, aligned.slots, aligned.sevenDayVerified ? 168 : 72,
  ]);
  return summarizePotentialDue(result.rows, aligned);
}

function nextPollDelay(due, nowMs = Date.now()) {
  const nextDueAt = due && typeof due === "object" && "nextDueAt" in due
    ? due.nextDueAt : due;
  if (!nextDueAt) return alignedIdleRecoveryDelay(IDLE_CHECK_INTERVAL_MS, nowMs, process.env, "WhatsApp extended follow-up scheduler");
  const dueMs = new Date(nextDueAt).getTime();
  if (!Number.isFinite(dueMs)) return CHECK_INTERVAL_MS;
  // Already-due work is retried promptly only when the actual candidate
  // sweep found actionable work. An obsolete hint cannot force 5m polling.
  if (dueMs <= nowMs) return alignedIdleRecoveryDelay(IDLE_CHECK_INTERVAL_MS, nowMs, process.env, "WhatsApp extended follow-up scheduler");
  return Math.max(1000, Math.min(IDLE_CHECK_INTERVAL_MS, dueMs - nowMs));
}

function followUpDelayForResult(result, hint, nowMs = Date.now()) {
  // Only real scheduler contention, catalog failures or a temporary RM0
  // policy hold on a currently due slot need an early retry. A skipped lead
  // is not necessarily actionable and must not hold Neon on five-minute polls.
  if (result?.skipped === true || result?.reason === "template_catalog_unavailable" ||
      (hint?.hasOverdue && result?.retryable > 0)) {
    return CHECK_INTERVAL_MS;
  }
  return nextPollDelay(hint, nowMs);
}

// Use the very same in-memory clinic quiet-hours policy as the existing
// final send guard. Config-change events wake this worker immediately.
// No provider requests, candidate scans or claims are necessary while all
// extended sends are prohibited. Keep direct run() and send guards intact.
function freeEntryQuietDelay(nowMs = Date.now(), quiet = clinicConfig.automatedFollowUp?.quietHours, env = process.env) {
  if (env.NEUTRO_IDLE_MAINTENANCE_ALIGN_ENABLED !== "true") return null;
  const status = quietHoursStatus(new Date(nowMs), quiet, { timeZone: env.CLINIC_TIMEZONE || undefined });
  const end = status.endsAt ? Date.parse(status.endsAt) : NaN;
  return status.active && Number.isFinite(end) && end > nowMs ? end - nowMs : null;
}

async function runAndSchedule({ clock = Date.now, sweep = run, readSettings = settings, readHint = nextPotentialDueAt, env = process.env } = {}) {
  const pausedUntil = temporarySavingsUntil(env, clock());
  if (pausedUntil) return optionalWorkersPauseDelay({ pausedUntil }, clock());
  const quietDelay = freeEntryQuietDelay(clock());
  if (quietDelay !== null) return quietDelay;
  const result = await sweep();
  if (result?.skipped === true || result?.reason === "template_catalog_unavailable") {
    return CHECK_INTERVAL_MS;
  }
  const configured = readSettings();
  if (!configured) return alignedIdleRecoveryDelay(IDLE_CHECK_INTERVAL_MS, clock(), process.env, "WhatsApp extended follow-up scheduler");
  const hint = await readHint(configured);
  return followUpDelayForResult(result, hint, clock());
}

function wake(delayMs = CHECK_INTERVAL_MS) {
  return timer?.wake(delayMs) || false;
}

function stop() {
  for (const unsubscribe of timerSubscriptions.splice(0)) unsubscribe();
  timer?.stop();
  timer = null;
}

// Fixed, proven non-actionable events can be omitted without waiting on
// Neon. Do not infer safety from a channel label alone: cross-channel booking,
// consent and opt-out edits must still invalidate eligibility promptly.
function freeEntryDueEventRequiresWake(type, payload) {
  if (type === "conversation_changed") {
    if (payload?.reason === "reaction" ||
        payload?.reason === "lead_assignment_recovered" ||
        (payload?.reason === "contact_state" &&
          (payload?.followUpStateUnchanged === true || payload?.inboxPresentationOnly === true))) return false;
    // Only a signed, already-processed automated follow-up receipt is
    // explicitly marked presentation-only. An unverified receipt still wakes.
    if (payload?.reason === "delivery_status" &&
        payload?.followUpStateUnchanged === true) return false;
  }
  if (type === "pipeline_changed") {
    return payload?.reason !== "lead_scored" &&
      payload?.reason !== "meta_ad_enriched" &&
      payload?.reason !== "lead_assignment_recovered";
  }
  return true;
}

function start({
  createTimer = createAdaptiveWorkerTimer,
  events = realtimeEvents,
} = {}) {
  if (timer && !timer.state().stopped) return stop;
  if (!freeEntryEnabled()) return () => {};
  // Recompute on relevant changes. Most conversation changes are debounced
  // to five minutes; next-due timers are never pushed later by these signals.
  timer = createTimer({
    run: runAndSchedule,
    delayForResult: (delayMs) => delayMs,
    errorRetryDelayMs: CHECK_INTERVAL_MS,
    label: "WhatsApp extended follow-up scheduler",
  });
  timerSubscriptions = [
    events.subscribe("conversation_changed", (payload) => {
      if (payload?.contactId == null) return;
      if (freeEntryDueEventRequiresWake("conversation_changed",payload))
        wake(CHECK_INTERVAL_MS);
      else recordPresentationWakeSkip("free_entry", payload);
    }),
    events.subscribe("pipeline_changed", (payload) => {
      if ((payload?.contactId != null || payload?.leadId != null) &&
          freeEntryDueEventRequiresWake("pipeline_changed",payload))
        wake(CHECK_INTERVAL_MS);
    }),
    events.subscribe("config_changed", (payload) => {
      if (!payload?.keys || payload.keys.includes("automatedFollowUp")) wake(0);
    }),
    // Pricing may be confirmed before the matching outbound WAMID is linked.
    // Immediate refresh plus the hourly idle safety backstop cover either ordering.
    events.subscribe("whatsapp_fep_billing_evidence", () => wake(0)),
  ];
  const pausedUntil = temporarySavingsUntil();
  if (pausedUntil) console.log(`WhatsApp post-24h promotions paused until ${new Date(pausedUntil).toISOString()}.`);
  timer.start();
  return stop;
}

module.exports = {
  settings, alignedSettings, selectedSlot, listCandidates, claim,
  processCandidate, run, start, stop, wake, nextPotentialDueAt, nextPollDelay,
  runAndSchedule, freeEntryQuietDelay, followUpDelayForResult, potentialDueSql, summarizePotentialDue,
  freeEntryDueEventRequiresWake,
  CHECK_INTERVAL_MS, IDLE_CHECK_INTERVAL_MS,
  SAFE_POLICY_DEFERRAL, safelyDeferredAttemptSql, approvedInLanguage,
  resolveSafeTemplate, selectEligibleTemplate, selectClaimedVideoFallback,
  selectiveSlotAllowed,
  customerRequestedPause, mediaAlreadyShared,
};
