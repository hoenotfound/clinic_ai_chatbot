const { pool } = require("../db/db");
const { staffWaitingOwnershipSql } = require("../db/staffWaitingEligibility");
const { isSecondaryAiReplyEligible, secondaryAllContactReplyActivation } =
  require("./whatsappSecondaryAdsOnlyEligibility");
const clinicConfig = require("../config/clinicConfig");
const {isNeutroAttentionScope}=require("../utils/neutroAttentionPolicy");
const realtimeEvents = require("../utils/realtimeEvents");
const { createAdaptiveWorkerTimer } = require("../utils/adaptiveWorkerTimer");
const { createCoalescedImmediateWake } = require("../utils/followUpWakePolicy");
const { recordPresentationWakeSkip } = require("../utils/refreshWakeDiagnostics");
const { getOperationalLabels } = require("../utils/businessTerminology");
const {
  formatContactIdentifier,
  isTelegramEnabled,
  temperatureLabel,
} = require("./telegramAlertService");
const {
  getImmediateAlertContext,
  queuePreparedAlert,
} = require("./telegramImmediateAlertService");

const STAFF_WAITING_MINUTES = 10;
// Retained as the retry delay/export. Normal operation sleeps until the next
// conversation can actually reach the waiting threshold instead of polling.
const STAFF_WAITING_CHECK_INTERVAL_MS = 60 * 1000;
// Rare recovery for missed eligibility events, not continuous polling.
const STAFF_WAITING_RECOVERY_MS = 60 * 60 * 1000;
const STAFF_WAITING_BATCH_SIZE = 10;
const STAFF_WAITING_MESSAGE_LIMIT = 4000;
const LATEST_MESSAGE_LIMIT = 600;

let staffWaitingWorker = null;

function clean(value, fallback = "Not captured") {
  const text = String(value || "").trim();
  return text || fallback;
}

function buildInboxUrl(contactId, env = process.env) {
  const baseUrl = String(env.PUBLIC_BASE_URL || "").trim().replace(/\/$/, "");
  if (!baseUrl || !contactId) return null;
  return `${baseUrl}/inbox?contact=${encodeURIComponent(contactId)}`;
}

function staffWaitingEventKey(contactId, waitingSinceMessageId) {
  return `staff_waiting:${contactId}:${waitingSinceMessageId}`;
}

// A customer can send several messages before staff replies. Those messages are
// still one unanswered episode, so any live/sent Staff Waiting alert created
// after the last valid staff reply suppresses another reminder for that episode.
// Once staff replies, later customer messages form a new episode.
function staffWaitingCandidateJoins() {
  return `
     FROM contacts c
     LEFT JOIN LATERAL (
       SELECT m.id, m.created_at
       FROM messages m
       WHERE m.contact_id = c.id
         AND m.role = 'assistant'
         AND m.sent_by_username IS NOT NULL
         AND m.is_automated_follow_up = false
         AND (
           m.delivery_status IS NULL
           OR m.delivery_status NOT IN ('failed', 'unknown')
         )
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT 1
     ) last_valid_staff_outbound ON true
     JOIN LATERAL (
       SELECT m.id, m.created_at
       FROM messages m
       WHERE m.contact_id = c.id
         AND m.role = 'user'
         ${isNeutroAttentionScope({},clinicConfig,process.env) ? `AND (
           c.channel <> 'whatsapp' OR COALESCE(m.content,'') NOT LIKE
             '📎 [% sent a WhatsApp message that could not be displayed]'
         )` : ""}
         AND (
           last_valid_staff_outbound.id IS NULL
           OR (m.created_at, m.id) >
              (last_valid_staff_outbound.created_at, last_valid_staff_outbound.id)
         )
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT 1
     ) latest_waiting ON true
     WHERE ${staffWaitingOwnershipSql("latest_waiting")}
       AND NOT EXISTS (
         SELECT 1
         FROM telegram_immediate_alerts a
         WHERE a.contact_id = c.id
           AND (a.alert_type = 'staff_waiting'
             ${isNeutroAttentionScope({},clinicConfig,process.env) ? `OR (
               a.alert_type IN ('human_intervention','ai_review','booking_ready')
               AND a.event_key IN (
                 'human:'||c.id||':'||latest_waiting.id,
                 'ai-review:'||c.id||':'||latest_waiting.id,
                 'booking-ready:'||c.id||':'||latest_waiting.id
               )
             )` : ""})
           AND a.status IN ('pending', 'sending', 'sent')
           AND (
             last_valid_staff_outbound.id IS NULL
             OR a.created_at > last_valid_staff_outbound.created_at
           )
       )`;
}

async function findWaitingStaffOwnedConversations(
  {
    waitMinutes = STAFF_WAITING_MINUTES,
    limit = STAFF_WAITING_BATCH_SIZE,
  } = {},
  query = pool.query.bind(pool)
) {
  const result = await query(
    `SELECT
       c.id AS contact_id,
       latest_waiting.id AS waiting_since_message_id,
       latest_waiting.created_at AS waiting_since,
       latest_waiting.id AS latest_customer_message_id,
       GREATEST(
         1,
         FLOOR(EXTRACT(EPOCH FROM (now() - latest_waiting.created_at)) / 60)::integer
       ) AS waiting_minutes
     ${staffWaitingCandidateJoins()}
       AND latest_waiting.created_at <=
           now() - ($1::integer * interval '1 minute')
     ORDER BY latest_waiting.created_at ASC, c.id ASC
     LIMIT $2`,
    [waitMinutes, limit]
  );
  return result.rows;
}

/**
 * Returns the first threshold time for any currently unanswered staff-owned
 * conversation. The worker can then sleep until that exact time instead of
 * polling Postgres every minute. Activity wakes it immediately to recalculate.
 */
async function findNextStaffWaitingDueAt(
  { waitMinutes = STAFF_WAITING_MINUTES, contactIds = null } = {},
  query = pool.query.bind(pool)
) {
  // An explicit scope is a scheduling hint, never a send authorization.
  // The complete ownership and duplicate-alert predicates remain identical.
  if (contactIds !== null && (!Array.isArray(contactIds) || !contactIds.length ||
      contactIds.some(id => !Number.isSafeInteger(id) || id < 1 || id > 2147483647))) {
    throw new TypeError("Invalid staff waiting contact scope");
  }
  const scoped = contactIds !== null;
  const result = await query(
    `SELECT MIN(
       latest_waiting.created_at + ($1::integer * interval '1 minute')
     ) AS due_at
     ${staffWaitingCandidateJoins()}
     ${scoped ? "AND c.id = ANY($2::integer[])" : ""}`,
    scoped ? [waitMinutes, contactIds] : [waitMinutes]
  );
  const row = result.rows?.[0];
  if (!row || !Object.prototype.hasOwnProperty.call(row, "due_at") ||
      (row.due_at !== null && !Number.isFinite(Date.parse(row.due_at)))) {
    throw new Error("Invalid staff waiting deadline result");
  }
  return row.due_at;
}

// One read for idle wakes: retain exactly the existing ownership, unanswered
// episode and duplicate-alert predicates. If any alerts are sent, calculate
// the next deadline again afterwards because the alert ledger has changed.
async function findStaffWaitingAndNextDue(
  { waitMinutes = STAFF_WAITING_MINUTES, limit = STAFF_WAITING_BATCH_SIZE } = {},
  query = pool.query.bind(pool)
) {
  const result = await query(
    `WITH eligible AS MATERIALIZED (
       SELECT c.id AS contact_id,
         latest_waiting.id AS waiting_since_message_id,
         latest_waiting.created_at AS waiting_since,
         latest_waiting.id AS latest_customer_message_id,
         GREATEST(1,FLOOR(EXTRACT(EPOCH FROM (now()-latest_waiting.created_at))/60)::integer) AS waiting_minutes
       ${staffWaitingCandidateJoins()}
     ), ready AS (
       SELECT * FROM eligible
       WHERE waiting_since<=now()-($1::integer*interval '1 minute')
       ORDER BY waiting_since ASC,contact_id ASC LIMIT $2
     )
     SELECT COALESCE((SELECT jsonb_agg(to_jsonb(ready) ORDER BY waiting_since,contact_id) FROM ready),'[]'::jsonb) AS candidates,
       (SELECT MIN(waiting_since+($1::integer*interval '1 minute')) FROM eligible) AS due_at`,
    [waitMinutes,limit]
  );
  const row = result.rows?.[0];
  if (!row || !Array.isArray(row.candidates) ||
      !Object.prototype.hasOwnProperty.call(row,"due_at") ||
      (row.due_at!==null && !Number.isFinite(Date.parse(row.due_at)))) {
    throw new Error("Invalid staff waiting deadline result");
  }
  return { candidates: row.candidates, nextDueAt: row.due_at };
}

async function isStillWaitingForStaff(
  contactId,
  waitingSinceMessageId,
  query = pool.query.bind(pool)
) {
  const result = await query(
    `SELECT EXISTS (
       SELECT 1
       FROM contacts c
       JOIN messages waiting_message
         ON waiting_message.id = $2
        AND waiting_message.contact_id = c.id
        AND waiting_message.role = 'user'
       WHERE c.id = $1
         AND ${staffWaitingOwnershipSql("waiting_message")}
         AND NOT EXISTS (
           SELECT 1
           FROM messages outbound
           WHERE outbound.contact_id = c.id
             AND outbound.role = 'assistant'
             AND outbound.sent_by_username IS NOT NULL
             AND outbound.is_automated_follow_up = false
             AND (
               outbound.delivery_status IS NULL
               OR outbound.delivery_status NOT IN ('failed', 'unknown')
             )
             AND (outbound.created_at, outbound.id) >
                 (waiting_message.created_at, waiting_message.id)
         )
     ) AS waiting`,
    [contactId, waitingSinceMessageId]
  );
  return Boolean(result.rows[0]?.waiting);
}

function buildStaffWaitingAlertMessage({
  context,
  waitingMinutes,
  env = process.env,
  config = clinicConfig,
}) {
  const labels = getOperationalLabels(config);
  const name = clean(context.name || context.whatsapp_profile_name, "Unknown contact");
  const lines = [
    `⏰ ${labels.customerLabel} Waiting for Staff`,
    "",
    `${name} (${formatContactIdentifier(context)})`,
    "",
    `${labels.customerLabel} still has an unanswered message that needs staff attention.`,
    `Waiting: ${Math.max(1, Number(waitingMinutes) || 1)} minutes`,
    `Temperature: ${temperatureLabel(context.temperature)}`,
    `Stage: ${clean(context.stage_name)}`,
    `${labels.serviceInterestLabel}: ${clean(context.treatment_interest)}`,
    `${labels.locationLabel}: ${clean(context.branch_name)}`,
  ];

  if (context.latest_customer_message) {
    lines.push(
      "",
      `Latest ${labels.customerLabel} Message:`,
      clean(context.latest_customer_message).slice(0, LATEST_MESSAGE_LIMIT)
    );
  }

  // The secondary WhatsApp cannot use staff sends from Inbox, and its
  // ads-only audience check is independent of the Inbox AI/Staff mode switch.
  // Never tell an excluded contact to "Return to AI" as a repair.
  let action;
  if (context.whatsapp_sender_key === "neutro_secondary") {
    if (secondaryAllContactReplyActivation(env)) {
      action = context.secondary_ai_eligible === true
        ? "Action: Check staff ownership and reply in the WhatsApp Business App if staff is handling this chat. AI can handle new incoming messages; old enquiries are never replayed."
        : "Action: Reply in the WhatsApp Business App. AI is paused while staff attention, handoff or opt-out restrictions apply. Return to AI only for future incoming messages when appropriate; previous enquiries are never replayed.";
    } else {
      action = context.secondary_ai_eligible === true
        ? `Action: Reply in the WhatsApp Business App. Return to AI only for future eligible customer messages. This enquiry will not be replayed.`
        : `Action: Reply in the WhatsApp Business App. This contact is not eligible for secondary AI. Return to AI does not override the eligibility restriction.`;
    }
  } else if (context.mode === "ai") {
    action = `Action: Resolve the outstanding staff attention and reply to the ${labels.customerSingular}. This conversation is already in AI mode.`;
  } else {
    action = `Action: Reply to the ${labels.customerSingular}. If you want AI to handle future messages, Return to AI after replying.`;
  }
  lines.push("", action);

  const inboxUrl = buildInboxUrl(context.contact_id, env);
  if (inboxUrl) lines.push("", `Inbox: ${inboxUrl}`);

  const message = lines.join("\n");
  return message.length <= STAFF_WAITING_MESSAGE_LIMIT
    ? message
    : `${message.slice(0, STAFF_WAITING_MESSAGE_LIMIT - 3)}...`;
}

function createStaffWaitingAlertService({
  env = process.env,
  getContext = getImmediateAlertContext,
  stillWaiting = isStillWaitingForStaff,
  queueAlert = queuePreparedAlert,
  eligibleForSecondaryAi = isSecondaryAiReplyEligible,
  config = clinicConfig,
} = {}) {
  return async function sendStaffWaitingAlert({
    contactId,
    waitingSinceMessageId,
    waitingMinutes,
  }) {
    if (!isTelegramEnabled(env)) return { status: "disabled" };

    const context = await getContext(contactId);
    if (!context) {
      return { status: "skipped", reason: "contact-not-found" };
    }

    if (!await stillWaiting(contactId, waitingSinceMessageId)) {
      return { status: "resolved" };
    }

    const eventKey = staffWaitingEventKey(contactId, waitingSinceMessageId);
    // One bounded check per due alert, not on every timer wake. Fail closed:
    // a missing/malformed audience result must not promise AI coverage.
    const alertContext = context.whatsapp_sender_key === "neutro_secondary"
      ? {
          ...context,
          secondary_ai_eligible: await eligibleForSecondaryAi(contactId, { env }),
        }
      : context;
    const messageText = buildStaffWaitingAlertMessage({
      context: alertContext,
      waitingMinutes,
      env,
      config,
    });

    return queueAlert({
      eventKey,
      type: "staff_waiting",
      contactId,
      leadId: context.lead_id,
      messageText,
    });
  };
}

const sendStaffWaitingAlert = createStaffWaitingAlertService();

function createStaffWaitingAlertRunner({
  findWaiting = findWaitingStaffOwnedConversations,
  findNextDue = findNextStaffWaitingDueAt,
  findWaitingAndNextDue = null,
  sendAlert = sendStaffWaitingAlert,
  env = process.env,
  scheduleRetry = null,
} = {}) {
  let sweepRunning = false;

  return async function runStaffWaitingAlerts() {
    if (sweepRunning || !isTelegramEnabled(env)) {
      return { candidateCount: 0, failedCount: 0, nextDueAt: null };
    }

    sweepRunning = true;
    let failedCount = 0;
    try {
      const options = { waitMinutes: STAFF_WAITING_MINUTES, limit: STAFF_WAITING_BATCH_SIZE };
      const snapshot = findWaitingAndNextDue ? await findWaitingAndNextDue(options) : null;
      const candidates = snapshot ? snapshot.candidates : await findWaiting(options);
      for (const candidate of candidates) {
        try {
          await sendAlert({
            contactId: candidate.contact_id,
            waitingSinceMessageId: candidate.waiting_since_message_id,
            waitingMinutes: candidate.waiting_minutes,
          });
        } catch (err) {
          failedCount += 1;
          console.error(
            `Telegram staff-waiting alert failed for contact ${candidate.contact_id}:`,
            err
          );
        }
      }

      if (failedCount > 0 && typeof scheduleRetry === "function") {
        scheduleRetry(STAFF_WAITING_CHECK_INTERVAL_MS);
      }

      const nextDueAt = failedCount === 0
        ? (snapshot && candidates.length===0
          ? snapshot.nextDueAt
          : await findNextDue({ waitMinutes: STAFF_WAITING_MINUTES }))
        : null;
      return { candidateCount: candidates.length, failedCount, nextDueAt };
    } catch (err) {
      console.error("Telegram staff-waiting sweep failed:", err);
      if (typeof scheduleRetry === "function") {
        scheduleRetry(STAFF_WAITING_CHECK_INTERVAL_MS);
      }
      return { candidateCount: 0, failedCount: 1, nextDueAt: null };
    } finally {
      sweepRunning = false;
    }
  };
}

function wakeStaffWaitingAlerts(delayMs = 0) {
  // Explicit/unknown wakes (including retry) still perform the full sweep.
  staffWaitingScopedRunner.requireGlobal();
  return staffWaitingWorker?.wake(delayMs) || false;
}

function delayUntilNextStaffWaitingAlert(result) {
  const deadlines = [result?.nextDueAt, result?.recoveryDueAt].filter(value => value != null);
  if (!deadlines.length) return null;
  const timestamps = deadlines.map(value => Date.parse(value));
  if (timestamps.some(value => !Number.isFinite(value))) return STAFF_WAITING_CHECK_INTERVAL_MS;
  return Math.max(1000, Math.min(...timestamps) - Date.now());
}

const runStaffWaitingAlerts = createStaffWaitingAlertRunner({
  findWaitingAndNextDue: findStaffWaitingAndNextDue,
  scheduleRetry: wakeStaffWaitingAlerts,
});

// Maintain only the earliest conservative deadline, not a cached eligibility
// decision. Normal known-contact changes need only a scoped deadline query.
// Startup, actual deadlines, unknown/overflow events, and retries use the
// existing complete sweep and its existing send-time authorization.
function createStaffWaitingScopedRunner({
  runGlobal = runStaffWaitingAlerts,
  findScopedDue = findNextStaffWaitingDueAt,
  now = Date.now,
  recoveryMs = STAFF_WAITING_RECOVERY_MS,
} = {}) {
  let nextDueAt = null;
  let recoveryDueAt = null;
  let globalRequired = true;
  const dirty = new Set();
  function requireGlobal() {
    globalRequired = true;
    dirty.clear();
  }
  function record(contactId) {
    if (typeof contactId !== "number" || !Number.isSafeInteger(contactId) ||
        contactId < 1 || contactId > 2147483647) {
      requireGlobal();
      return;
    }
    if (!globalRequired) {
      dirty.add(contactId);
      if (dirty.size > 100) requireGlobal();
    }
  }
  async function run() {
    const ids = [...dirty];
    const full = globalRequired || !ids.length ||
      (recoveryDueAt !== null && Date.parse(recoveryDueAt) <= now()) ||
      (nextDueAt !== null && Date.parse(nextDueAt) <= now());
    // Consume only the changes received before this read. Events during
    // either await remain queued for the adaptive timer's trailing wake.
    globalRequired = false;
    dirty.clear();
    try {
      if (!full) {
        const due = await findScopedDue({ contactIds: ids });
        if (due !== null && !Number.isFinite(Date.parse(due))) {
          throw new Error("Invalid scoped staff waiting deadline");
        }
        // A resolved/moved deadline can cause one harmless early global
        // sweep; it must never postpone another contact's earlier deadline.
        if (due !== null && (nextDueAt === null ||
            Date.parse(due) < Date.parse(nextDueAt))) nextDueAt = due;
        if (nextDueAt === null || Date.parse(nextDueAt) > now()) {
          return { candidateCount: 0, failedCount: 0, nextDueAt, recoveryDueAt };
        }
      }
      const result = await runGlobal();
      nextDueAt = result.nextDueAt;
      if (result.failedCount > 0) requireGlobal();
      recoveryDueAt = new Date(now() + (result.failedCount > 0 ? STAFF_WAITING_CHECK_INTERVAL_MS : recoveryMs));
      return { ...result, recoveryDueAt };
    } catch (error) {
      requireGlobal();
      throw error;
    }
  }
  return { record, requireGlobal, run };
}

const staffWaitingScopedRunner = createStaffWaitingScopedRunner();

function startStaffWaitingAlerts() {
  if (!isTelegramEnabled()) return () => {};
  if (staffWaitingWorker && !staffWaitingWorker.state().stopped) {
    return () => staffWaitingWorker.stop();
  }

  staffWaitingScopedRunner.requireGlobal();
  staffWaitingWorker = createAdaptiveWorkerTimer({
    run: staffWaitingScopedRunner.run,
    delayForResult: delayUntilNextStaffWaitingAlert,
    errorRetryDelayMs: STAFF_WAITING_CHECK_INTERVAL_MS,
    label: "Staff waiting alert worker",
  });
  return staffWaitingWorker.start();
}

// Several stored message/status changes can publish synchronously for one
// inbound. Fold those events into one immediate worker wake without adding
// time delay, discarding later real messages, or altering the ten-minute
// alert threshold, scheduled retries, or startup recovery.
function createStaffWaitingChangeSignal(wake, scheduleMicrotask = queueMicrotask) {
  return createCoalescedImmediateWake(wake,scheduleMicrotask);
}
const staffWaitingChangeSignal = createStaffWaitingChangeSignal(
  () => staffWaitingWorker?.wake(0)
);

// A message or ownership change can start, resolve, or move the next waiting
// deadline. Recalculate immediately while the database is already active.
// Startup still performs one catch-up sweep for anything overdue after Render
// Free wakes from a cold start.
function staffWaitingEventRequiresWake(payload) {
  // These markers are set by narrowly scoped persisted UPDATE operations.
  // Staff waiting depends on ownership, author, delivery, timestamps and
  // alert history, not read state, display name, message content or media.
  // An unmarked message update may still change those fields: keep the wake.
  if (payload?.reason === "contact_state") {
    return payload.followUpStateUnchanged !== true &&
      payload.inboxPresentationOnly !== true;
  }
  if (payload?.reason === "message_updated") {
    return payload.staffWaitingStateUnchanged !== true;
  }
  return payload?.reason === "message";
}

realtimeEvents.subscribe("conversation_changed", (payload) => {
  if (staffWaitingEventRequiresWake(payload)) {
    // Save all contact IDs before coalescing the wake itself.
    staffWaitingScopedRunner.record(payload?.contactId);
    staffWaitingChangeSignal();
  } else recordPresentationWakeSkip("staff_waiting", payload);
});

// Verified ad evidence can make a previously excluded contact eligible.
function staffWaitingEligibilityEventContactId(payload) {
  const id = payload?.contactId;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 &&
    id <= 2147483647 ? id : null;
}
realtimeEvents.subscribe("inbox_latest_ad_changed", (payload) => {
  staffWaitingScopedRunner.record(staffWaitingEligibilityEventContactId(payload));
  staffWaitingChangeSignal();
});

module.exports = {
  STAFF_WAITING_RECOVERY_MS,
  staffWaitingEligibilityEventContactId,
  STAFF_WAITING_BATCH_SIZE,
  STAFF_WAITING_CHECK_INTERVAL_MS,
  STAFF_WAITING_MINUTES,
  buildStaffWaitingAlertMessage,
  createStaffWaitingAlertRunner,
  createStaffWaitingAlertService,
  createStaffWaitingChangeSignal,
  createStaffWaitingScopedRunner,
  delayUntilNextStaffWaitingAlert,
  findNextStaffWaitingDueAt,
  findStaffWaitingAndNextDue,
  findWaitingStaffOwnedConversations,
  isStillWaitingForStaff,
  runStaffWaitingAlerts,
  staffWaitingEventKey,
  staffWaitingEventRequiresWake,
  startStaffWaitingAlerts,
  wakeStaffWaitingAlerts,
};
