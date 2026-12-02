const { pool } = require("../db/db");
const clinicConfig = require("../config/clinicConfig");
const { evaluateAppointmentHours, verifiedAppointmentPreference, appointmentCustomerContext } = require("../utils/appointmentHoursGuard");
const { getConversionProfile } = require("../config/conversionProfiles");
const realtimeEvents = require("../utils/realtimeEvents");
const telegramImmediateAlerts = require("./telegramImmediateAlertService");
const telegramImmediateAlertRepo = require("../db/telegramImmediateAlertRepo");
const webPushNotifications = require("./webPushNotificationService");

const BOOKING_READY_REASON =
  "Booking ready: customer provided scheduling preferences; staff should confirm availability.";
const VALID_PROJECT_NEXT_STEPS = new Set(["site_visit", "quotation_discussion"]);

function safeMessageId(value) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function safeText(value, max = 240) {
  if (typeof value !== "string") return null;
  const cleaned = value.trim();
  return cleaned ? cleaned.slice(0, max) : null;
}

function safeNextStep(value) {
  const cleaned = safeText(value);
  if (!cleaned) return null;
  const normalized = cleaned.toLowerCase().replace(/[\s-]+/g, "_");
  return VALID_PROJECT_NEXT_STEPS.has(normalized) ? normalized : null;
}

function canonicalConfiguredValue(value, items, key = "name") {
  const cleaned = safeText(value);
  if (!cleaned) return null;
  const match = (items || []).find(
    (item) => String(item?.[key] || "").trim().toLowerCase() === cleaned.toLowerCase()
  );
  return match ? String(match[key]).trim() : null;
}

function normalizeBookingDetails(details = {}) {
  const conversion = getConversionProfile(clinicConfig);
  const normalized = {
    branch: canonicalConfiguredValue(details.branch, clinicConfig.branches),
    treatment: canonicalConfiguredValue(details.treatment, clinicConfig.services),
    appointmentPreference: safeText(details.appointmentPreference),
  };
  const staffSummary = safeText(details.staffSummary, 600);
  if (staffSummary) normalized.staffSummary = staffSummary;

  // Project metadata belongs only to project-mode conversion contracts. Keep a
  // second defensive boundary here so clinic outcomes stay clean even if a
  // future caller bypasses the AI response parser and passes stray project data.
  if (conversion.mode === "project") {
    const projectLocation = safeText(details.projectLocation);
    const projectSummary = safeText(details.projectSummary);
    const nextStep = safeNextStep(details.nextStep);
    if (projectLocation) normalized.projectLocation = projectLocation;
    if (projectSummary) normalized.projectSummary = projectSummary;
    if (nextStep) normalized.nextStep = nextStep;
  }

  return normalized;
}

function currentConversionCopy() {
  const conversion = getConversionProfile(clinicConfig);
  return {
    reason: safeText(conversion.attentionReason, 500) || BOOKING_READY_REASON,
    activityDescription: safeText(conversion.activityDescription, 1000) ||
      "AI marked this conversation ready for staff follow-up.",
  };
}

function normalizeOptions(reasonOrOptions) {
  const defaults = currentConversionCopy();
  if (typeof reasonOrOptions === "string") {
    return { reason: reasonOrOptions, activityDescription: defaults.activityDescription, details: normalizeBookingDetails() };
  }
  const options = reasonOrOptions && typeof reasonOrOptions === "object"
    ? reasonOrOptions
    : {};
  return {
    reason: safeText(options.reason, 500) || defaults.reason,
    activityDescription: safeText(options.activityDescription, 1000) || defaults.activityDescription,
    details: normalizeBookingDetails(options.details || options),
    allowReschedule: options.allowReschedule === true,
    customerText: safeText(options.customerText, 1000) || "",
    receivedAt: options.receivedAt || new Date(),
    previousVerifiedSchedulingPrompt: safeText(options.previousVerifiedSchedulingPrompt, 2000) || null,
    durationMinutes: Number(options.durationMinutes) || 0,
    recentCustomerMessages: Array.isArray(options.recentCustomerMessages)
      ? options.recentCustomerMessages.slice(0, 20) : [],
    recentStaffMessages: Array.isArray(options.recentStaffMessages)
      ? options.recentStaffMessages.slice(0, 20) : [],
  };
}

// Both duplicate suppression and re-open eligibility use the same reset
// evidence. Merely writing the same appointment status is not a new attempt.
function unresolvedBookingSql(activityAlias, leadAlias) {
  return `NOT EXISTS (
    SELECT 1 FROM lead_activities reset
    WHERE reset.lead_id = ${leadAlias}.id
      AND reset.id > ${activityAlias}.id
      AND (reset.metadata->>'outcome' = 'booking_hold_resolved'
        OR (reset.metadata ? 'previousAppointmentStatus'
          AND reset.metadata->>'appointmentStatus' IN ('none','cancelled','reschedule','set','visited')
          AND reset.metadata->>'previousAppointmentStatus' IS DISTINCT FROM reset.metadata->>'appointmentStatus'))
  )`;
}

function createBookingReadyOutcomeService({
  database = pool,
  publish = realtimeEvents.publish,
  sendBookingReadyAlert = telegramImmediateAlerts.sendBookingReadyAlert,
  lockContactAlertQueue = telegramImmediateAlertRepo.lockContactAlertQueue,
  now = () => new Date(),
} = {}) {
  return async function markBookingReadyForContact(
    contactId,
    messageId,
    reasonOrOptions = null
  ) {
    const capturedMessageId = safeMessageId(messageId);
    const { reason, activityDescription, details, allowReschedule = false,
      customerText = "", receivedAt, durationMinutes = 0,
      recentCustomerMessages = [], recentStaffMessages = [], previousVerifiedSchedulingPrompt = null } = normalizeOptions(reasonOrOptions);
    // Second independent guard: no CRM attention, activity or Telegram alert
    // may be created for a closed/past/out-of-hours AI booking preference.
    // This also protects callers other than the normal inbound send path.
    if (getConversionProfile(clinicConfig).mode === "appointment" &&
        clinicConfig.hours?.weekly) {
      const evaluationTime = now();
      const hoursCheck = evaluateAppointmentHours({
        hours: clinicConfig.hours, customerText,
        appointmentPreference: details.appointmentPreference || "",
        recentCustomerMessages, recentStaffMessages, previousVerifiedSchedulingPrompt,
        receivedAt, now: evaluationTime, durationMinutes,
      });
      const verifiedPreference = verifiedAppointmentPreference(hoursCheck);
      if (!verifiedPreference) {
        console.warn("[Appointment hours] refused booking_ready contact=" + contactId +
          " reason=" + hoursCheck.status);
        return {
          contactUpdated: false, leadId: null, leadChanged: false,
          details, blockedReason: hoursCheck.status,
        };
      }
      // Never persist or notify staff with an unverified model-written time.
      // The same canonical date and time is used by CRM and alert delivery.
      details.appointmentPreference = verifiedPreference;
      if (!details.branch && clinicConfig.branches?.length === 1)
        details.branch = canonicalConfiguredValue(clinicConfig.branches[0]?.name, clinicConfig.branches);
      // Keep actual customer concerns separate from the canonical appointment
      // field. Use excerpts rather than trusting model-generated timing claims.
      const context = appointmentCustomerContext({customerText,recentCustomerMessages,receivedAt,now:evaluationTime});
      const formatClock = t => String(Math.floor(t/60)).padStart(2,"0")+":"+String(t%60).padStart(2,"0");
      const feasibleWindow = hoursCheck.validWindows?.length
        ? hoursCheck.validWindows.map(range=>range.map(formatClock).join("–")).join(" or ") : null;
      details.staffSummary = [
        details.treatment ? "Treatment: " + details.treatment : null,
        details.branch ? "Location: " + details.branch : null,
        "Customer preference: " + verifiedPreference,
        feasibleWindow ? "Feasible start window within clinic hours (availability not checked): " + feasibleWindow : null,
        "Staff to confirm availability.",
        context.length ? "Customer context (quoted; not scheduling details): " + context.map(value=>JSON.stringify(value)).join("; ") : null,
      ].filter(Boolean).join(". ").slice(0,600);
    }
    const client = await database.connect();
    let contactUpdated = false;
    let leadId = null;
    let leadChanged = false;
    let bookingAlertQueued = false;

    try {
      await client.query("BEGIN");

      // Keep the per-contact lock order consistent with the Telegram workers:
      // advisory alert lock first, then contact/lead rows. Taking the contact
      // row first can deadlock with a worker that already owns this advisory
      // lock and is revalidating the same conversation.
      await lockContactAlertQueue(
        contactId,
        client.query.bind(client)
      );

      // Normally an unresolved conversion-ready attention flag suppresses
      // another model outcome so an "ok"/"thanks" cannot spam staff. The
      // exception is genuinely changed structured conversion detail on the
      // same open lead. That change must refresh activity/Telegram instead of
      // leaving staff with stale booking or renovation project information.
      const contactResult = await client.query(
        `UPDATE contacts c
         SET needs_attention = true,
             attention_reason = $1,
             updated_at = now()
         WHERE c.id = $2
           AND c.mode = 'ai'
           -- The structured CRM state wins over stale AI outcome predictions.
           -- A genuinely new explicit rescheduling request may still reach staff.
           AND (
             $9::boolean = false OR $10::boolean = true OR NOT EXISTS (
               SELECT 1 FROM leads l
               WHERE l.contact_id = c.id AND l.is_closed = false
                 AND l.appointment_status IN ('set', 'visited')
             )
           )
           -- A pending request is durable even if Inbox attention was
           -- dismissed or replaced. Compare only the latest active-lead request.
           -- A later staff release or appointment-state change resets it.
           AND NOT (
             $9::boolean = true AND $5::text IS NOT NULL AND EXISTS (
               SELECT 1 FROM LATERAL (
                 SELECT l.id FROM leads l
                 WHERE l.contact_id = c.id AND l.is_closed = false
                 ORDER BY l.created_at DESC, l.id DESC LIMIT 1
               ) active_lead
               JOIN LATERAL (
                 SELECT a.id, a.metadata FROM lead_activities a
                 WHERE a.lead_id = active_lead.id
                   AND a.metadata->>'outcome' = 'booking_ready'
                 ORDER BY a.created_at DESC, a.id DESC LIMIT 1
               ) previous_request ON true
               WHERE previous_request.metadata->>'appointmentPreference' = $5::text
                 AND ($3::text IS NULL OR previous_request.metadata->>'branch' = $3::text)
                 AND ($4::text IS NULL OR previous_request.metadata->>'treatment' = $4::text)
                 AND ${unresolvedBookingSql("previous_request","active_lead")}
             )
           )
           AND (
             c.needs_attention = false
             OR c.attention_reason IS NULL
             OR c.attention_reason LIKE 'Delivery failed:%'
             OR c.attention_reason LIKE 'Delivery unconfirmed:%'
             OR (
               c.needs_attention = true
               AND c.attention_reason = $1
               AND EXISTS (
                 SELECT 1
                 FROM LATERAL (
                   SELECT l.id
                   FROM leads l
                   WHERE l.contact_id = c.id
                     AND l.is_closed = false
                   ORDER BY l.created_at DESC, l.id DESC
                   LIMIT 1
                 ) current_lead
                 LEFT JOIN LATERAL (
                   SELECT a.metadata
                   FROM lead_activities a
                   WHERE a.lead_id = current_lead.id
                     AND a.metadata->>'outcome' = 'booking_ready'
                     AND ($9::boolean = false OR ${unresolvedBookingSql("a","current_lead")})
                   ORDER BY a.created_at DESC, a.id DESC
                   LIMIT 1
                 ) latest_booking ON true
                 WHERE
                   ($3::text IS NOT NULL AND latest_booking.metadata->>'branch' IS DISTINCT FROM $3::text)
                   OR ($4::text IS NOT NULL AND latest_booking.metadata->>'treatment' IS DISTINCT FROM $4::text)
                   OR ($5::text IS NOT NULL AND latest_booking.metadata->>'appointmentPreference' IS DISTINCT FROM $5::text)
                   OR ($6::text IS NOT NULL AND latest_booking.metadata->>'projectLocation' IS DISTINCT FROM $6::text)
                   OR ($7::text IS NOT NULL AND latest_booking.metadata->>'projectSummary' IS DISTINCT FROM $7::text)
                   OR ($8::text IS NOT NULL AND latest_booking.metadata->>'nextStep' IS DISTINCT FROM $8::text)
               )
             )
           )
         RETURNING id`,
        [
          reason,
          contactId,
          details.branch,
          details.treatment,
          details.appointmentPreference,
          details.projectLocation || null,
          details.projectSummary || null,
          details.nextStep || null,
          getConversionProfile(clinicConfig).mode === "appointment",
          allowReschedule,
        ]
      );
      contactUpdated = Boolean(contactResult.rows[0]);

      if (contactUpdated) {
        const leadResult = await client.query(
          `SELECT id, temperature, temperature_locked, branch_name, treatment_interest
           FROM leads
           WHERE contact_id = $1 AND is_closed = false
           ORDER BY created_at DESC, id DESC
           LIMIT 1
           FOR UPDATE`,
          [contactId]
        );
        const lead = leadResult.rows[0] || null;

        if (lead) {
          leadId = lead.id;

          const shouldHeat = !lead.temperature_locked && lead.temperature !== "hot";
          const shouldUpdateBranch = details.branch && lead.branch_name !== details.branch;
          const shouldUpdateTreatment = details.treatment && lead.treatment_interest !== details.treatment;

          if (shouldHeat || shouldUpdateBranch || shouldUpdateTreatment) {
            const updated = await client.query(
              `UPDATE leads
               SET temperature = CASE
                     WHEN temperature_locked = false THEN 'hot'
                     ELSE temperature
                   END,
                   temperature_source = CASE
                     WHEN temperature_locked = false THEN 'ai'
                     ELSE temperature_source
                   END,
                   branch_name = COALESCE($2, branch_name),
                   treatment_interest = COALESCE($3, treatment_interest),
                   updated_at = now()
               WHERE id = $1 AND is_closed = false
               RETURNING id`,
              [lead.id, details.branch, details.treatment]
            );
            leadChanged = Boolean(updated.rows[0]);
          }

          const metadata = {
            source: "ai_conversation_outcome",
            // Keep the historical outcome value for compatibility with stored
            // activity data and existing consumers while the domain layer is
            // generalized above it.
            outcome: "booking_ready",
            ...(capturedMessageId ? { messageId: capturedMessageId } : {}),
            ...(details.branch ? { branch: details.branch } : {}),
            ...(details.treatment ? { treatment: details.treatment } : {}),
            ...(details.appointmentPreference
              ? { appointmentPreference: details.appointmentPreference }
              : {}),
            ...(details.projectLocation ? { projectLocation: details.projectLocation } : {}),
            ...(details.projectSummary ? { projectSummary: details.projectSummary } : {}),
            ...(details.nextStep ? { nextStep: details.nextStep } : {}),
            ...(details.staffSummary ? { staffSummary: details.staffSummary } : {}),
          };
          const activityResult = await client.query(
            `INSERT INTO lead_activities (
               lead_id, activity_type, description, actor, metadata
             )
             SELECT $1, 'updated', $2, 'AI outcome', $3
             WHERE NOT EXISTS (
               SELECT 1
               FROM lead_activities existing
               WHERE existing.lead_id = $1
                 AND existing.activity_type = 'updated'
                 AND existing.metadata->>'outcome' = 'booking_ready'
                 AND (
                   $4::integer IS NULL
                   OR existing.metadata->>'messageId' = $4::text
                 )
             )
             RETURNING id`,
            [
              lead.id,
              activityDescription,
              metadata,
              capturedMessageId,
            ]
          );
          leadChanged = leadChanged || Boolean(activityResult.rows[0]);
        }
      }

      if (contactUpdated) {
        const alert = await sendBookingReadyAlert({
          contactId,
          messageId: capturedMessageId,
          reason,
          details,
          transactionClient: client,
          queueLockHeld: true,
        });
        bookingAlertQueued = alert?.status === "queued";
      }

      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    if (contactUpdated) {
      publish("conversation_changed", {
        contactId,
        reason: "booking_ready",
      });
    }
    if (leadId && leadChanged) {
      publish("pipeline_changed", { leadId });
    }

    if (bookingAlertQueued) telegramImmediateAlerts.wakeImmediateAlertQueue(0);
    if (contactUpdated) {
      webPushNotifications.sendContactAlertBestEffort({
        contactId,
        type: "booking_ready",
      });
    }

    return {
      contactUpdated,
      leadId,
      leadChanged,
      details,
    };
  };
}

const markBookingReadyForContact = createBookingReadyOutcomeService();

module.exports = {
  BOOKING_READY_REASON,
  canonicalConfiguredValue,
  createBookingReadyOutcomeService,
  markBookingReadyForContact,
  normalizeBookingDetails,
  normalizeOptions,
};
