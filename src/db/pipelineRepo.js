const { pool } = require("./db");
const realtimeEvents = require("../utils/realtimeEvents");
const clinicConfig = require("../config/clinicConfig");
const { visibleSalesLeadSql } = require("./archivalImportedLeadVisibility");
const { PipelineValidationError } = require("../utils/pipelineValidation");
const {
  isAllowedRuleTemperatureTransition,
} = require("../utils/leadTemperatureTransitions");

const NO_REPLY_HOURS = 24;

function publishPipelineChange(
  leadId = null,
  { refreshInbox = false, contactId = null } = {}
) {
  realtimeEvents.publish("pipeline_changed", {
    leadId,
    ...(contactId != null ? { contactId } : {}),
  });
  if (refreshInbox) {
    realtimeEvents.publish("conversation_changed", {
      ...(contactId != null ? { contactId } : {}),
      reason: "lead_assignment_changed",
    });
  }
}

async function withTransaction(work) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function addActivity(client, leadId, activityType, description, actor, metadata = {}) {
  await client.query(
    `INSERT INTO lead_activities (lead_id, activity_type, description, actor, metadata)
     VALUES ($1, $2, $3, $4, $5)`,
    [leadId, activityType, description, actor, metadata]
  );
}

async function listStages(queryable = pool) {
  const result = await queryable.query(
    `SELECT id, name, sort_order, color, stage_type, system_key,
            (SELECT COUNT(*)::int FROM leads l WHERE l.stage_id = pipeline_stages.id
              AND ${visibleSalesLeadSql("l")}) AS lead_count
     FROM pipeline_stages
     ORDER BY sort_order ASC, id ASC`
  );
  return result.rows;
}

async function getStageById(id, queryable = pool) {
  const result = await queryable.query(
    `SELECT id, name, sort_order, color, stage_type, system_key
     FROM pipeline_stages WHERE id = $1`,
    [id]
  );
  return result.rows[0] || null;
}

const LEAD_SELECT = `
  SELECT
    l.id, l.contact_id, l.stage_id, l.notes, l.temperature,
    l.temperature_source, l.temperature_locked, l.last_temperature_scored_at,
    l.last_temperature_scored_message_id, l.started_message_id, l.branch_name,
    l.owner_username, l.treatment_interest, l.estimated_value, l.source,
    l.campaign_name, l.appointment_status, l.appointment_at,
    l.next_follow_up_at, l.lost_reason, l.marketing_consent, l.is_closed,
    l.closed_at, l.created_by, l.created_at, l.updated_at,
    COALESCE(start_message.created_at, l.created_at) AS journey_started_at,
    s.name AS stage_name, s.color AS stage_color, s.stage_type, s.system_key,
    c.whatsapp_number, c.name, c.whatsapp_profile_name, c.channel, c.photo_url,
    c.mode, c.needs_attention, c.needs_follow_up, c.is_unread,
    latest.content AS last_message, latest.role AS last_message_role,
    latest.created_at AS last_message_at,
    latest.delivery_status AS last_message_delivery_status,
    COALESCE(stage_change.created_at, l.created_at) AS stage_entered_at,
    (
      NOT l.is_closed
      AND latest.role = 'assistant'
      AND (
        latest.delivery_status IS NULL
        OR latest.delivery_status IN ('pending', 'sent', 'delivered', 'read')
      )
      AND latest.created_at <= now() - (${NO_REPLY_HOURS} * interval '1 hour')
    ) AS no_reply
  FROM leads l
  JOIN pipeline_stages s ON s.id = l.stage_id
  JOIN contacts c ON c.id = l.contact_id
  LEFT JOIN messages start_message ON start_message.id = l.started_message_id
  LEFT JOIN LATERAL (
    SELECT later.started_message_id,
           later.created_at AS journey_created_at
    FROM leads later
    WHERE later.contact_id = l.contact_id
      AND (later.created_at, later.id) > (l.created_at, l.id)
    ORDER BY later.created_at ASC, later.id ASC
    LIMIT 1
  ) next_journey ON true
  LEFT JOIN LATERAL (
    SELECT m.content, m.role, m.created_at, m.delivery_status
    FROM messages m
    WHERE m.contact_id = l.contact_id
      AND (
        (l.started_message_id IS NOT NULL AND m.id >= l.started_message_id)
        OR
        (l.started_message_id IS NULL AND m.created_at >= l.created_at)
      )
      AND (
        (
          next_journey.started_message_id IS NOT NULL
          AND m.id < next_journey.started_message_id
        )
        OR
        (
          next_journey.started_message_id IS NULL
          AND (
            next_journey.journey_created_at IS NULL
            OR m.created_at < next_journey.journey_created_at
          )
        )
      )
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT 1
  ) latest ON true
  LEFT JOIN LATERAL (
    SELECT h.created_at
    FROM lead_stage_history h
    WHERE h.lead_id = l.id AND h.to_stage_id = l.stage_id
    ORDER BY h.created_at DESC, h.id DESC
    LIMIT 1
  ) stage_change ON true
`;

async function listLeads() {
  const result = await pool.query(`${LEAD_SELECT} WHERE ${visibleSalesLeadSql("l")} ORDER BY l.updated_at DESC, l.id DESC`);
  return result.rows;
}

async function getLeadById(id) {
  const result = await pool.query(`${LEAD_SELECT} WHERE l.id = $1`, [id]);
  return result.rows[0] || null;
}

async function getActiveLeadForContact(contactId, queryable = pool, {includeSalesState=false}={}) {
  const salesState=includeSalesState
    ? `, (${require("../utils/pendingAcceptedAppointmentFollowUp").latestRecordedSalesStateSql("l.id","l.contact_id")}) AS sales_followup_state`
    : "";
  const result = await queryable.query(
    `SELECT l.*, s.name AS stage_name, s.stage_type, s.system_key${salesState}
     FROM leads l
     JOIN pipeline_stages s ON s.id = l.stage_id
     WHERE l.contact_id = $1 AND l.is_closed = false
     ORDER BY l.created_at DESC, l.id DESC
     LIMIT 1`,
    [contactId]
  );
  return result.rows[0] || null;
}

async function includeMessageInJourney(client, lead, requestedStart) {
  if (
    !lead ||
    !Number.isSafeInteger(requestedStart) ||
    requestedStart < 1 ||
    (lead.started_message_id != null && Number(lead.started_message_id) <= requestedStart)
  ) {
    return { lead, created: false, boundaryInitialized: false };
  }

  const initialized = await client.query(
    `UPDATE leads l
     SET started_message_id = COALESCE(
           (
             SELECT MIN(m.id) FROM messages m
             WHERE m.contact_id = l.contact_id
               AND m.created_at >= l.created_at
           ),
           $2
         ),
         updated_at = now()
     WHERE l.id = $1
       AND (
         l.started_message_id IS NULL
         OR l.started_message_id > COALESCE(
           (
             SELECT MIN(m.id) FROM messages m
             WHERE m.contact_id = l.contact_id
               AND m.created_at >= l.created_at
           ),
           $2
         )
       )
     RETURNING *`,
    [lead.id, requestedStart]
  );
  return {
    lead: initialized.rows[0] || lead,
    created: false,
    boundaryInitialized: Boolean(initialized.rows[0]),
  };
}

async function ensureLeadForContact(
  contactId,
  actor = "Automation",
  startedMessageId = null
) {
  const outcome = await withTransaction(async (client) => {
    const existing = await getActiveLeadForContact(contactId, client);
    const requestedStart = Number(startedMessageId);
    const hasRequestedStart = Number.isSafeInteger(requestedStart) && requestedStart > 0;
    if (existing) {
      return includeMessageInJourney(client, existing, requestedStart);
    }

    const stageResult = await client.query(
      `SELECT id, name FROM pipeline_stages
       WHERE stage_type = 'open'
       ORDER BY CASE WHEN system_key = 'new' THEN 0 ELSE 1 END,
                sort_order ASC, id ASC
       LIMIT 1`
    );
    const stage = stageResult.rows[0];
    if (!stage) {
      const err = new Error("Add at least one open pipeline stage first.");
      err.code = "NO_OPEN_STAGE";
      throw err;
    }

    const inserted = await client.query(
      `INSERT INTO leads (contact_id, stage_id, started_message_id, created_by)
       VALUES (
         $1, $2,
         COALESCE($3, (SELECT MAX(m.id) FROM messages m WHERE m.contact_id = $1)),
         $4
       )
       ON CONFLICT (contact_id) WHERE is_closed = false DO NOTHING
       RETURNING *`,
      [contactId, stage.id, hasRequestedStart ? requestedStart : null, actor]
    );

    if (!inserted.rows[0]) {
      const concurrentLead = await getActiveLeadForContact(contactId, client);
      return includeMessageInJourney(client, concurrentLead, requestedStart);
    }

    const lead = inserted.rows[0];
    await client.query(
      `INSERT INTO lead_stage_history (lead_id, from_stage_id, to_stage_id, changed_by)
       VALUES ($1, NULL, $2, $3)`,
      [lead.id, stage.id, actor]
    );
    await addActivity(client, lead.id, "created", `Lead created in ${stage.name}.`, actor);
    return { lead, created: true, boundaryInitialized: false };
  });

  if (outcome.created || outcome.boundaryInitialized) {
    publishPipelineChange(outcome.lead.id, {
      contactId: outcome.lead.contact_id,
      refreshInbox: outcome.created && Boolean(outcome.lead.owner_username),
    });
  }
  return outcome;
}

async function markContactedForContact(contactId, actor = "Automation") {
  const movedLeadId = await withTransaction(async (client) => {
    const currentResult = await client.query(
      `SELECT l.id, l.stage_id, s.name AS stage_name, s.system_key
       FROM leads l
       JOIN pipeline_stages s ON s.id = l.stage_id
       WHERE l.contact_id = $1 AND l.is_closed = false
       ORDER BY l.created_at DESC, l.id DESC
       LIMIT 1
       FOR UPDATE OF l`,
      [contactId]
    );
    const current = currentResult.rows[0];

    // Do not reopen completed journeys or pull leads backwards after staff
    // have already progressed them beyond the initial stage.
    if (!current || current.system_key !== "new") return null;

    const contactedResult = await client.query(
      `SELECT id, name
       FROM pipeline_stages
       WHERE system_key = 'contacted' AND stage_type = 'open'
       LIMIT 1`
    );
    const contacted = contactedResult.rows[0];
    if (!contacted || Number(contacted.id) === Number(current.stage_id)) return null;

    await client.query(
      `UPDATE leads SET stage_id = $1, updated_at = now() WHERE id = $2`,
      [contacted.id, current.id]
    );
    await client.query(
      `INSERT INTO lead_stage_history (lead_id, from_stage_id, to_stage_id, changed_by)
       VALUES ($1, $2, $3, $4)`,
      [current.id, current.stage_id, contacted.id, actor]
    );
    await addActivity(
      client,
      current.id,
      "stage",
      `Moved from ${current.stage_name} to ${contacted.name} after a message was sent.`,
      actor,
      { fromStageId: current.stage_id, toStageId: contacted.id }
    );
    return current.id;
  });

  if (movedLeadId) publishPipelineChange(movedLeadId, { contactId });
  return Boolean(movedLeadId);
}

async function backfillLeadsForExistingContacts() {
  const inserted = await withTransaction(async (client) => {
    const result = await client.query(
      `INSERT INTO leads (contact_id, stage_id, started_message_id, created_by)
       SELECT c.id, first_stage.id,
              (SELECT MIN(m.id) FROM messages m WHERE m.contact_id = c.id),
              'Migration'
       FROM contacts c
       CROSS JOIN LATERAL (
         SELECT id FROM pipeline_stages
         WHERE stage_type = 'open'
         ORDER BY CASE WHEN system_key = 'new' THEN 0 ELSE 1 END,
                  sort_order ASC, id ASC
         LIMIT 1
       ) first_stage
       WHERE EXISTS (SELECT 1 FROM messages m WHERE m.contact_id = c.id)
         AND NOT EXISTS (SELECT 1 FROM leads existing WHERE existing.contact_id = c.id)
       ON CONFLICT (contact_id) WHERE is_closed = false DO NOTHING
       RETURNING id, stage_id`,
    );

    for (const lead of result.rows) {
      await client.query(
        `INSERT INTO lead_stage_history (lead_id, from_stage_id, to_stage_id, changed_by)
         VALUES ($1, NULL, $2, 'Migration')`,
        [lead.id, lead.stage_id]
      );
      await addActivity(
        client,
        lead.id,
        "created",
        "Existing conversation added to the pipeline.",
        "Migration"
      );
    }
    return result.rows;
  });

  if (inserted.length) publishPipelineChange();
  return inserted.length;
}

async function createLead(data, actor) {
  const outcome = await withTransaction(async (client) => {
    const existing = await getActiveLeadForContact(data.contactId, client);
    if (existing) return { lead: existing, created: false };

    const stage = data.stageId
      ? await getStageById(data.stageId, client)
      : (await client.query(
          `SELECT id, name, stage_type, system_key FROM pipeline_stages
           WHERE stage_type = 'open'
           ORDER BY CASE WHEN system_key = 'new' THEN 0 ELSE 1 END,
                    sort_order ASC, id ASC
           LIMIT 1`
        )).rows[0];
    if (!stage) {
      const err = new Error("Pipeline stage not found.");
      err.code = "INVALID_STAGE";
      throw err;
    }

    // Staff-created bookings must have a verified time and matching stage.
    const isClinicBooking = ["aesthetic_clinic", "tcm_clinic"].includes(clinicConfig.businessType);
    const bookingRequested = isClinicBooking &&
      (data.appointmentStatus === "set" || stage.system_key === "appointment_set");
    if (bookingRequested && !data.appointmentAt) {
      throw new PipelineValidationError("Enter the confirmed appointment date and time before marking it as set.");
    }
    if (isClinicBooking && stage.system_key === "appointment_set" &&
        data.appointmentStatus && data.appointmentStatus !== "set") {
      throw new PipelineValidationError("An unconfirmed appointment cannot use the Appointment Set stage.");
    }
    let initialStage = stage;
    if (isClinicBooking && data.appointmentStatus === "set" &&
        ["new", "contacted"].includes(stage.system_key)) {
      const bookedStage = await client.query(
        `SELECT id, name, stage_type, system_key FROM pipeline_stages
         WHERE system_key = 'appointment_set' AND stage_type = 'open' LIMIT 1`
      );
      if (bookedStage.rows[0]) initialStage = bookedStage.rows[0];
    }
    const isClosed = initialStage.stage_type !== "open";
    const result = await client.query(
      `INSERT INTO leads (
         contact_id, stage_id, temperature, temperature_source,
         temperature_locked, started_message_id, branch_name, owner_username,
         treatment_interest, estimated_value, source, campaign_name,
         appointment_status, appointment_at, next_follow_up_at,
         marketing_consent, is_closed, closed_at, created_by
       )
       VALUES (
         $1, $2, $3, $4, $5,
         NULL,
         $6, $7, $8, $9, $10, $11, $12, $13, $14,
         $15, $16, CASE WHEN $16 THEN now() ELSE NULL END, $17
       )
       ON CONFLICT (contact_id) WHERE is_closed = false DO NOTHING
       RETURNING *`,
      [
        data.contactId,
        initialStage.id,
        data.temperature || "warm",
        data.temperatureLocked ? "manual" : "system",
        data.temperatureLocked === true,
        data.branchName || null,
        data.ownerUsername || null,
        data.treatmentInterest || null,
        data.estimatedValue ?? null,
        data.source || null,
        data.campaignName || null,
        data.appointmentStatus || (isClinicBooking && initialStage.system_key === "appointment_set" ? "set" : "none"),
        data.appointmentAt || null,
        data.nextFollowUpAt || null,
        data.marketingConsent || "unknown",
        isClosed,
        actor,
      ]
    );
    const lead = result.rows[0];
    if (!lead) {
      return {
        lead: await getActiveLeadForContact(data.contactId, client),
        created: false,
      };
    }
    await client.query(
      `INSERT INTO lead_stage_history (lead_id, from_stage_id, to_stage_id, changed_by)
       VALUES ($1, NULL, $2, $3)`,
      [lead.id, initialStage.id, actor]
    );
    await addActivity(client, lead.id, "created", `Lead created in ${initialStage.name}.`, actor);
    return { lead, created: true };
  });

  if (outcome.created) {
    publishPipelineChange(outcome.lead.id, {
      contactId: outcome.lead.contact_id,
      refreshInbox: Boolean(outcome.lead.owner_username),
    });
  }
  return outcome;
}

const PATCH_COLUMNS = {
  temperature: "temperature",
  branchName: "branch_name",
  ownerUsername: "owner_username",
  treatmentInterest: "treatment_interest",
  estimatedValue: "estimated_value",
  source: "source",
  campaignName: "campaign_name",
  appointmentStatus: "appointment_status",
  appointmentAt: "appointment_at",
  nextFollowUpAt: "next_follow_up_at",
  lostReason: "lost_reason",
  marketingConsent: "marketing_consent",
  notes: "notes",
};

function describeChanges(current, patch) {
  const descriptions = [];
  if (Object.hasOwn(patch, "temperature") && patch.temperature !== current.temperature) descriptions.push(`Temperature set to ${patch.temperature}.`);
  if (Object.hasOwn(patch, "temperatureLocked") && patch.temperatureLocked !== current.temperature_locked) descriptions.push(patch.temperatureLocked ? "Temperature locked for staff control." : "Automatic temperature updates enabled.");
  if (Object.hasOwn(patch, "branchName") && (patch.branchName || null) !== (current.branch_name || null)) descriptions.push(patch.branchName ? `Assigned to ${patch.branchName}.` : "Branch assignment cleared.");
  if (Object.hasOwn(patch, "ownerUsername") && (patch.ownerUsername || null) !== (current.owner_username || null)) descriptions.push(patch.ownerUsername ? `Owner changed to ${patch.ownerUsername}.` : "Lead owner cleared.");
  if (Object.hasOwn(patch, "treatmentInterest") && (patch.treatmentInterest || null) !== (current.treatment_interest || null)) descriptions.push(patch.treatmentInterest ? `Treatment interest set to ${patch.treatmentInterest}.` : "Treatment interest cleared.");
  if (Object.hasOwn(patch, "estimatedValue") && Number(patch.estimatedValue || 0) !== Number(current.estimated_value || 0)) descriptions.push(patch.estimatedValue == null ? "Estimated value cleared." : `Estimated value set to RM ${Number(patch.estimatedValue).toFixed(2)}.`);
  if (Object.hasOwn(patch, "source") && (patch.source || null) !== (current.source || null)) descriptions.push(patch.source ? `Lead source set to ${patch.source}.` : "Lead source cleared.");
  if (Object.hasOwn(patch, "campaignName") && (patch.campaignName || null) !== (current.campaign_name || null)) descriptions.push(patch.campaignName ? `Campaign set to ${patch.campaignName}.` : "Campaign cleared.");
  if (Object.hasOwn(patch, "appointmentStatus") && patch.appointmentStatus !== current.appointment_status) descriptions.push(`Appointment status changed to ${patch.appointmentStatus}.`);
  if (Object.hasOwn(patch, "appointmentAt") && dateValue(patch.appointmentAt) !== dateValue(current.appointment_at)) descriptions.push(patch.appointmentAt ? "Appointment date updated." : "Appointment date cleared.");
  if (Object.hasOwn(patch, "nextFollowUpAt") && dateValue(patch.nextFollowUpAt) !== dateValue(current.next_follow_up_at)) descriptions.push(patch.nextFollowUpAt ? "Next follow-up scheduled." : "Next follow-up cleared.");
  if (Object.hasOwn(patch, "lostReason") && (patch.lostReason || null) !== (current.lost_reason || null)) descriptions.push(patch.lostReason ? `Lost reason: ${patch.lostReason}.` : "Lost reason cleared.");
  if (Object.hasOwn(patch, "marketingConsent") && patch.marketingConsent !== current.marketing_consent) descriptions.push(`CRM marketing consent set to ${patch.marketingConsent}.`);
  if (Object.hasOwn(patch, "notes") && patch.notes !== current.notes) descriptions.push("Lead notes updated.");
  return descriptions.join(" ");
}

function dateValue(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

async function updateLead(id, patch, actor, { expectedBookingRecovery = null } = {}) {
  const updatedLead = await withTransaction(async (client) => {
    // Same lock as inbound edits/echo processing; acquire before the lead row.
    if(expectedBookingRecovery?.contactId)await require("./conversationLock").lockConversation(client,expectedBookingRecovery.contactId);
    const currentResult = await client.query(
      `SELECT l.*, s.name AS stage_name, s.stage_type, s.system_key
       FROM leads l JOIN pipeline_stages s ON s.id = l.stage_id
       WHERE l.id = $1 FOR UPDATE`,
      [id]
    );
    const current = currentResult.rows[0];
    if (!current) return null;
    // Reconciliation may only update the exact unchanged lead and source
    // snapshot. A reschedule additionally requires the old confirmed time
    // and the prior customer/staff evidence to remain unchanged.
    if(expectedBookingRecovery){
      const proof=expectedBookingRecovery;
      const reschedule=proof.expectedAppointmentAt!=null;
      const correctPriorState=reschedule
        ? current.appointment_status==="set"&&dateValue(current.appointment_at)===dateValue(proof.expectedAppointmentAt)
        : ["none",null].includes(current.appointment_status)&&!current.appointment_at;
      if(patch.appointmentStatus!=="set"||current.is_closed||!correctPriorState||
        Number(current.contact_id)!==Number(proof.contactId)||
        dateValue(current.updated_at)!==dateValue(proof.updatedAt))return null;
      const fresh=await client.query(
        `SELECT 1 FROM messages source
         WHERE source.id=$1 AND source.contact_id=$2 AND source.role='assistant'
           AND source.content=$3 AND source.whatsapp_message_id LIKE 'wamid.%'
           AND source.whatsapp_customer_mutation IS NULL AND source.is_forwarded IS DISTINCT FROM TRUE
           AND source.sent_by_username IS NOT NULL
           AND source.sent_by_username NOT IN ('Follow-up automation','Consent request automation')
           AND source.is_automated_follow_up IS DISTINCT FROM TRUE
           AND source.media_mime_type IS NULL AND source.media_url IS NULL
           AND COALESCE(source.delivery_status,'pending') NOT IN ('failed','unknown','cancelled')
           AND NOT EXISTS(SELECT 1 FROM messages newer WHERE newer.contact_id=$2 AND newer.id>$4)
           AND NOT EXISTS(SELECT 1 FROM leads newer WHERE newer.contact_id=$2 AND
             (newer.created_at,newer.id)>($5::timestamptz,$6::bigint))
           AND NOT EXISTS(SELECT 1 FROM lead_activities a WHERE a.lead_id=$6
              AND a.created_at>=source.created_at AND a.metadata->>'outcome'='booking_hold_resolved')`,
        [proof.staffMessageId,proof.contactId,proof.staffText,proof.latestMessageId,current.created_at,id]);
      if(!fresh.rows.length)return null;
      if(reschedule){
        if(!Array.isArray(proof.priorEvidence)||!proof.priorEvidence.length||proof.priorEvidence.length>150||
          !proof.priorEvidence.every(e=>Number.isSafeInteger(Number(e.id))&&typeof e.content==="string"))return null;
        const evidence=await client.query(
          `SELECT COUNT(*)::integer AS verified FROM jsonb_to_recordset($1::jsonb)
             AS expected(id bigint,content text,mutation text)
           JOIN messages m ON m.id=expected.id AND m.contact_id=$2
             AND m.content=expected.content
             AND (to_jsonb(m)->>'whatsapp_customer_mutation') IS NOT DISTINCT FROM expected.mutation`,
          [JSON.stringify(proof.priorEvidence),proof.contactId]);
        if(Number(evidence.rows[0]?.verified)!==proof.priorEvidence.length)return null;
      }
    }

    const changes = { ...patch };
    const temperatureChanged =
      Object.hasOwn(changes, "temperature") &&
      changes.temperature !== current.temperature;
    const lockChanged =
      Object.hasOwn(changes, "temperatureLocked") &&
      changes.temperatureLocked !== current.temperature_locked;
    if (temperatureChanged) {
      if (!Object.hasOwn(changes, "temperatureLocked")) {
        changes.temperatureLocked = true;
      }
      changes.temperatureSource = "manual";
    } else if (lockChanged && changes.temperatureLocked) {
      changes.temperatureSource = "manual";
    }
    // A staff-confirmed appointment status and the built-in Appointment Set
    // stage must agree. Do not override custom, visited, or closed stages.
    const isClinicBooking = ["aesthetic_clinic", "tcm_clinic"].includes(clinicConfig.businessType);
    if (isClinicBooking && changes.appointmentStatus === "set" &&
        !Object.hasOwn(changes, "stageId") &&
        ["new", "contacted"].includes(current.system_key)) {
      const appointmentStage = await client.query(
        `SELECT id FROM pipeline_stages WHERE system_key = 'appointment_set' AND stage_type = 'open' LIMIT 1`
      );
      if (appointmentStage.rows[0]) changes.stageId = appointmentStage.rows[0].id;
    }
    // Do not leave a lead in a confirmed booking stage after staff starts a
    // reschedule/cancellation. Keeping stale appointment_at here would make
    // the AI report the previous slot as the current confirmed booking.
    if (isClinicBooking &&
        ["none", "reschedule", "cancelled"].includes(changes.appointmentStatus)) {
      changes.appointmentAt = null;
      if (!Object.hasOwn(changes, "stageId") && current.system_key === "appointment_set") {
        const contacted = await client.query(
          `SELECT id FROM pipeline_stages WHERE system_key = 'contacted' AND stage_type = 'open' LIMIT 1`
        );
        if (contacted.rows[0]) changes.stageId = contacted.rows[0].id;
      }
    }
    let nextStage = null;
    if (Object.hasOwn(changes, "stageId")) {
      nextStage = await getStageById(changes.stageId, client);
      if (!nextStage) {
        const err = new Error("Pipeline stage not found.");
        err.code = "INVALID_STAGE";
        throw err;
      }

      const stageChanged = Number(current.stage_id) !== Number(nextStage.id);
      if (stageChanged) {
        changes.isClosed = nextStage.stage_type !== "open";
        changes.closedAt = changes.isClosed ? new Date().toISOString() : null;
        if (nextStage.stage_type === "lost" && !changes.lostReason && !current.lost_reason) {
          changes.lostReason = "Not specified";
        } else if (nextStage.stage_type !== "lost") {
          changes.lostReason = null;
        }
        if (nextStage.system_key === "appointment_set" && !Object.hasOwn(changes, "appointmentStatus")) {
          changes.appointmentStatus = "set";
        }
        if (nextStage.system_key === "visited" && !Object.hasOwn(changes, "appointmentStatus")) {
          changes.appointmentStatus = "visited";
        }
        if (isClinicBooking && current.system_key === "appointment_set" &&
            nextStage.stage_type === "open" &&
            !["appointment_set", "visited"].includes(nextStage.system_key) &&
            !Object.hasOwn(changes, "appointmentStatus")) {
          changes.appointmentStatus = "reschedule";
          changes.appointmentAt = null;
        }
      }
    }

    // The pipeline move itself may mark an appointment as set. Require a real
    // timestamp in the same operation or one previously recorded by staff.
    // Do not reject unrelated edits to old historical leads with missing dates.
    const enteringBookedStage = nextStage?.system_key === "appointment_set" &&
      Number(nextStage.id) !== Number(current.stage_id);
    const newConfirmation = changes.appointmentStatus === "set" &&
      current.appointment_status !== "set";
    const effectiveDate = Object.hasOwn(changes, "appointmentAt")
      ? changes.appointmentAt : current.appointment_at;
    const dateBeingCleared = Object.hasOwn(changes, "appointmentAt") && !changes.appointmentAt &&
      (changes.appointmentStatus || current.appointment_status) === "set";
    if (isClinicBooking && (enteringBookedStage || newConfirmation || dateBeingCleared) && !effectiveDate) {
      throw new PipelineValidationError("Enter the confirmed appointment date and time before marking it as set.");
    }
    // A pending or cancelled booking cannot simultaneously be placed in the
    // confirmed stage, even when a client sends an explicit conflicting patch.
    if (isClinicBooking && nextStage?.system_key === "appointment_set" &&
        ["none", "reschedule", "cancelled"].includes(changes.appointmentStatus)) {
      throw new PipelineValidationError("An unconfirmed appointment cannot use the Appointment Set stage.");
    }

    const setters = [];
    const values = [];
    function addSetter(column, value) {
      values.push(value);
      setters.push(`${column} = $${values.length}`);
    }

    if (Object.hasOwn(changes, "stageId")) addSetter("stage_id", changes.stageId);
    for (const [key, column] of Object.entries(PATCH_COLUMNS)) {
      if (Object.hasOwn(changes, key)) addSetter(column, changes[key]);
    }
    if (Object.hasOwn(changes, "temperatureLocked")) {
      addSetter("temperature_locked", changes.temperatureLocked);
    }
    if (Object.hasOwn(changes, "temperatureSource")) {
      addSetter("temperature_source", changes.temperatureSource);
    }
    if (Object.hasOwn(changes, "isClosed")) addSetter("is_closed", changes.isClosed);
    if (Object.hasOwn(changes, "closedAt")) addSetter("closed_at", changes.closedAt);
    if (!setters.length) return current;

    values.push(id);
    const result = await client.query(
      `UPDATE leads SET ${setters.join(", ")}, updated_at = now()
       WHERE id = $${values.length} RETURNING *`,
      values
    );

    if (nextStage && Number(current.stage_id) !== Number(nextStage.id)) {
      await client.query(
        `INSERT INTO lead_stage_history (lead_id, from_stage_id, to_stage_id, changed_by)
         VALUES ($1, $2, $3, $4)`,
        [id, current.stage_id, nextStage.id, actor]
      );
      await addActivity(
        client,
        id,
        "stage",
        `Moved from ${current.stage_name} to ${nextStage.name}.`,
        actor,
        { fromStageId: current.stage_id, toStageId: nextStage.id }
      );
    }

    const description = describeChanges(current, changes);
    if (description) {
      await addActivity(
        client,
        id,
        "updated",
        description,
        actor,
        Object.hasOwn(changes, "appointmentStatus")
          ? {
              appointmentStatus: changes.appointmentStatus,
              previousAppointmentStatus: current.appointment_status,
            }
          : {}
      );
    }
    // A staff edit of the actual appointment resolves any older discrepancy
    // signal. Leave unrelated booking, clinical and sales evidence intact.
    if(isClinicBooking&&clinicConfig.aiAppointmentRecognition!==false&&
      /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName||clinicConfig.clinicName||""))&&
      (dateValue(result.rows[0].appointment_at)!==dateValue(current.appointment_at)||
        result.rows[0].appointment_status!==current.appointment_status)){
      await client.query(`INSERT INTO lead_activities(lead_id,activity_type,description,actor,metadata)
        SELECT $1,'updated','Staff reconciled the appointment discrepancy.',$2,
          jsonb_build_object('outcome','booking_hold_resolved','reviewedSignalId',signal.id)
        FROM lead_activities signal
        WHERE signal.lead_id=$1 AND signal.metadata->>'outcome'='staff_appointment_reminder'
          AND signal.metadata ? 'proposedAppointmentAt'
          AND NOT EXISTS(SELECT 1 FROM lead_activities resolved WHERE resolved.lead_id=$1
            AND resolved.metadata->>'outcome'='booking_hold_resolved' AND resolved.id>signal.id)
        ORDER BY signal.id DESC LIMIT 1`,[id,actor]);
    }
    return result.rows[0];
  });

  if (updatedLead) {
    // Do not dismiss general, clinical, or delivery alerts. A staff-confirmed
    // CRM booking resolves ONLY the stale Booking Ready attention flag.
    // Run after the lead transaction so we never take the contact lock while
    // holding the lead lock (booking-ready outcomes use the opposite order).
    const bookingChangeRequested = Object.hasOwn(patch, "appointmentStatus") || Object.hasOwn(patch, "stageId");
    if (bookingChangeRequested && updatedLead.contact_id &&
        ["set", "visited"].includes(updatedLead.appointment_status)) {
      try {
        const cleared = await pool.query(
          `UPDATE contacts c
           SET needs_attention = false, attention_reason = NULL, updated_at = now()
           WHERE c.id = $1 AND c.needs_attention = true
             AND c.attention_reason LIKE 'Booking ready:%'
             AND EXISTS (
               SELECT 1 FROM leads l
               WHERE l.id = $2 AND l.contact_id = c.id
                 AND l.appointment_status IN ('set', 'visited')
             )
           RETURNING c.id`,
          [updatedLead.contact_id, updatedLead.id]
        );
        if (cleared.rows[0]) {
          realtimeEvents.publish("conversation_changed", {
            contactId: updatedLead.contact_id,
            reason: "booking_confirmed",
          });
        }
      } catch (err) {
        // CRM booking changes are already committed. Avoid failing the staff
        // action over an Inbox attention-cleanup error.
        console.error(`Could not clear Booking Ready attention for lead ${updatedLead.id}:`, err);
      }
    }
    publishPipelineChange(updatedLead.id, {
      contactId: updatedLead.contact_id,
      refreshInbox: Object.hasOwn(patch, "ownerUsername"),
    });
  }
  return updatedLead;
}

async function applyRuleBasedTemperature(
  id,
  classification,
  currentTemperature = "warm"
) {
  if (!isAllowedRuleTemperatureTransition(currentTemperature, classification)) {
    return null;
  }

  const updatedLead = await withTransaction(async (client) => {
    const result = await client.query(
      `UPDATE leads
       SET temperature = $2, temperature_source = 'rule', updated_at = now()
       WHERE id = $1 AND is_closed = false AND temperature = $3
         AND temperature_locked = false
       RETURNING *`,
      [id, classification.temperature, currentTemperature]
    );
    const updated = result.rows[0];
    if (!updated) return null;

    const previousTemperature =
      currentTemperature[0].toUpperCase() + currentTemperature.slice(1);
    const nextTemperature =
      classification.temperature[0].toUpperCase() + classification.temperature.slice(1);
    await addActivity(
      client,
      id,
      "updated",
      `Temperature automatically changed from ${previousTemperature} to ${nextTemperature}. ${classification.reason}`,
      "Rule automation",
      {
        source: "conversation_rules",
        matchedRule: classification.matchedRule,
        ...(classification.warmStrength
          ? { warmStrength: classification.warmStrength }
          : {}),
        ...(classification.rejectionStrength
          ? { rejectionStrength: classification.rejectionStrength }
          : {}),
        evidence: classification.evidence,
      }
    );
    return updated;
  });

  if (updatedLead) publishPipelineChange(updatedLead.id, { contactId: updatedLead.contact_id });
  return updatedLead;
}

async function listActivities(leadId) {
  const result = await pool.query(
    `SELECT id, activity_type, description, actor, metadata, created_at
     FROM lead_activities WHERE lead_id = $1
     ORDER BY created_at DESC, id DESC`,
    [leadId]
  );
  return result.rows;
}

async function addNote(leadId, content, actor) {
  let contactId = null;
  const activity = await withTransaction(async (client) => {
    const lead = await client.query("SELECT id, contact_id FROM leads WHERE id = $1", [leadId]);
    if (!lead.rows[0]) return null;
    contactId = lead.rows[0].contact_id;
    const result = await client.query(
      `INSERT INTO lead_activities (lead_id, activity_type, description, actor)
       VALUES ($1, 'note', $2, $3)
       RETURNING id, activity_type, description, actor, metadata, created_at`,
      [leadId, content, actor]
    );
    await client.query("UPDATE leads SET updated_at = now() WHERE id = $1", [leadId]);
    return result.rows[0];
  });
  if (activity) publishPipelineChange(leadId, { contactId });
  return activity;
}

async function createStage({ name, color, stageType }) {
  const result = await pool.query(
    `INSERT INTO pipeline_stages (name, color, stage_type, sort_order)
     SELECT $1, $2, $3, COALESCE((SELECT MAX(sort_order) FROM pipeline_stages), 0) + 10
     WHERE NOT EXISTS (SELECT 1 FROM pipeline_stages WHERE lower(name) = lower($1))
     RETURNING id, name, sort_order, color, stage_type, system_key`,
    [name, color, stageType]
  );
  if (!result.rows[0]) {
    const err = new Error("A stage with that name already exists.");
    err.code = "DUPLICATE_STAGE";
    throw err;
  }
  publishPipelineChange();
  return result.rows[0];
}

async function updateStage(id, patch) {
  const updated = await withTransaction(async (client) => {
    const current = await getStageById(id, client);
    if (!current) return null;

    if (patch.stageType && patch.stageType !== current.stage_type) {
      if (current.system_key) {
        const err = new Error("Built-in stages keep their workflow type so lead automation continues to work.");
        err.code = "SYSTEM_STAGE";
        throw err;
      }
      const usage = await client.query("SELECT COUNT(*)::int AS count FROM leads WHERE stage_id = $1", [id]);
      if (usage.rows[0].count > 0) {
        const err = new Error("Move leads out of this stage before changing its type.");
        err.code = "STAGE_IN_USE";
        throw err;
      }
    }

    const name = patch.name ?? current.name;
    const duplicate = await client.query(
      "SELECT 1 FROM pipeline_stages WHERE lower(name) = lower($1) AND id <> $2",
      [name, id]
    );
    if (duplicate.rows[0]) {
      const err = new Error("A stage with that name already exists.");
      err.code = "DUPLICATE_STAGE";
      throw err;
    }

    const result = await client.query(
      `UPDATE pipeline_stages
       SET name = $1, color = $2, stage_type = $3
       WHERE id = $4
       RETURNING id, name, sort_order, color, stage_type, system_key`,
      [name, patch.color ?? current.color, patch.stageType ?? current.stage_type, id]
    );
    return result.rows[0] || null;
  });
  if (updated) publishPipelineChange();
  return updated;
}

async function reorderStages(stageIds) {
  await withTransaction(async (client) => {
    const current = await client.query("SELECT id FROM pipeline_stages ORDER BY id");
    const currentIds = current.rows.map((row) => Number(row.id)).sort((a, b) => a - b);
    const requestedIds = stageIds.map(Number).sort((a, b) => a - b);
    if (currentIds.length !== requestedIds.length || currentIds.some((id, i) => id !== requestedIds[i])) {
      const err = new Error("Stage order must include every pipeline stage exactly once.");
      err.code = "INVALID_STAGE_ORDER";
      throw err;
    }
    for (let index = 0; index < stageIds.length; index += 1) {
      await client.query("UPDATE pipeline_stages SET sort_order = $1 WHERE id = $2", [
        (index + 1) * 10,
        stageIds[index],
      ]);
    }
  });
  publishPipelineChange();
  return listStages();
}

async function deleteStage(id) {
  const deleted = await withTransaction(async (client) => {
    const stage = await getStageById(id, client);
    if (!stage) return null;
    if (stage.system_key) {
      const err = new Error("Built-in stages can be renamed and reordered, but cannot be deleted.");
      err.code = "SYSTEM_STAGE";
      throw err;
    }
    const usage = await client.query("SELECT COUNT(*)::int AS count FROM leads WHERE stage_id = $1", [id]);
    if (usage.rows[0].count > 0) {
      const err = new Error("Move leads out of this stage before deleting it.");
      err.code = "STAGE_IN_USE";
      throw err;
    }
    if (stage.stage_type === "open") {
      const openCount = await client.query("SELECT COUNT(*)::int AS count FROM pipeline_stages WHERE stage_type = 'open'");
      if (openCount.rows[0].count <= 1) {
        const err = new Error("The pipeline needs at least one open stage.");
        err.code = "LAST_OPEN_STAGE";
        throw err;
      }
    }
    await client.query("DELETE FROM pipeline_stages WHERE id = $1", [id]);
    return stage;
  });
  if (deleted) publishPipelineChange();
  return deleted;
}

module.exports = {
  NO_REPLY_HOURS,
  listStages,
  listLeads,
  getLeadById,
  getActiveLeadForContact,
  ensureLeadForContact,
  markContactedForContact,
  backfillLeadsForExistingContacts,
  createLead,
  updateLead,
  applyRuleBasedTemperature,
  listActivities,
  addNote,
  createStage,
  updateStage,
  reorderStages,
  deleteStage,
};
