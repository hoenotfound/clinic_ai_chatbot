const { pool } = require("../db/db");
const realtimeEvents = require("../utils/realtimeEvents");
const telegramImmediateAlerts = require("./telegramImmediateAlertService");
const webPushNotifications = require("./webPushNotificationService");

const AI_HANDOFF_OWNER = "AI handoff";

/**
 * Converts an AI-owned conversation into Staff mode without using the normal
 * staff takeover helper (which intentionally clears Needs Attention).
 *
 * The update is conditional on mode='ai', so if a staff member takes over
 * while the model is generating this becomes a no-op and the late AI reply is
 * suppressed by the caller.
 */
function createAiHandoffService({
  database = pool,
  publish = realtimeEvents.publish,
  sendHumanInterventionAlert = telegramImmediateAlerts.sendHumanInterventionAlert,
} = {}) {
  return async function pauseAiForHumanHandoff(
    contactId,
    reason = "AI handed off this conversation.",
    pending = null
  ) {
    const durable = pending && Number.isSafeInteger(Number(pending.jobId)) && Number(pending.jobId)>0 &&
      Number.isSafeInteger(Number(pending.inboundId)) && Number(pending.inboundId)>0 &&
      typeof pending.text==="string" && pending.text.trim() && pending.text.length<=2000;
    // Keep the final acknowledgement bound to the exact job and takeover.
    const result = durable ? await database.query(
      `WITH job AS MATERIALIZED (
         SELECT id,message_id,contact_id FROM inbound_processing_jobs
         WHERE id=$4 AND contact_id=$3 AND message_id=$5 AND status='processing'
           AND terminal_at IS NULL FOR UPDATE
       ), paused AS (
         UPDATE contacts c SET mode='human', takeover_by=$1, takeover_at=now(),
           needs_attention=true,attention_reason=$2,updated_at=now()
         FROM job WHERE c.id=job.contact_id AND c.mode='ai'
         RETURNING c.*
       ), recorded AS (
         UPDATE inbound_processing_jobs j SET incoming_payload=jsonb_set(j.incoming_payload,
           '{__pendingAiHandoff}',jsonb_build_object('text',$6::text,'takeoverAt',paused.takeover_at),true),updated_at=now()
         FROM paused,job WHERE j.id=job.id RETURNING j.id
       ) SELECT paused.*, $5::integer AS attention_message_id FROM paused,recorded`,
      [AI_HANDOFF_OWNER,reason,contactId,Number(pending.jobId),Number(pending.inboundId),pending.text]
    ) : await database.query(
      `UPDATE contacts c
       SET mode = 'human',
           takeover_by = $1,
           takeover_at = now(),
           needs_attention = true,
           attention_reason = $2,
           updated_at = now()
       WHERE c.id = $3
         AND c.mode = 'ai'
       RETURNING c.*,
         (SELECT m.id FROM messages m
          WHERE m.contact_id = c.id AND m.role = 'user'
          ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS attention_message_id`,
      [AI_HANDOFF_OWNER, reason, contactId]
    );

    const updated = result.rows[0] || null;
    if (!updated) return null;

    publish("conversation_changed", {
      contactId: updated.id,
      reason: "ai_handoff",
    });

    Promise.resolve(
      sendHumanInterventionAlert({
        contactId: updated.id,
        messageId: updated.attention_message_id,
        reason: updated.attention_reason || reason,
      })
    ).catch((err) => {
      console.error(`Telegram AI-handoff alert failed for contact ${updated.id}:`, err);
    });
    webPushNotifications.sendContactAlertBestEffort({
      contactId: updated.id,
      type: "human_intervention",
    });

    return updated;
  };
}

/**
 * Re-checks that the conversation is still in the temporary synthetic handoff
 * state immediately before the one final AI handoff acknowledgement is sent.
 * If a real staff member has claimed the chat in the meantime, this returns
 * null so the late AI message is suppressed.
 */
async function getPendingAiHandoffContact(contactId, database = pool) {
  const result = await database.query(
    `SELECT *
     FROM contacts
     WHERE id = $1
       AND mode = 'human'
       AND takeover_by = $2
     LIMIT 1`,
    [contactId, AI_HANDOFF_OWNER]
  );
  return result.rows[0] || null;
}

// Recovery must match the exact persisted handoff and original customer turn.
// A newer inbound, real staff reply or changed ownership invalidates it.
async function getRecoverableAiHandoff(contactId,jobId,inboundId,database=pool) {
  const {verifiedStaffReplySql}=require("../utils/verifiedStaffReplySql");
  const result=await database.query(
    `SELECT c.*, j.incoming_payload->'__pendingAiHandoff'->>'text' AS pending_handoff_text
     FROM contacts c JOIN inbound_processing_jobs j ON j.contact_id=c.id
     JOIN messages inbound ON inbound.id=j.message_id AND inbound.contact_id=c.id AND inbound.role='user'
     WHERE c.id=$1 AND j.id=$2 AND inbound.id=$3 AND j.status='processing' AND j.terminal_at IS NULL
       AND c.mode='human' AND c.takeover_by='AI handoff' AND c.needs_attention IS TRUE
       AND c.takeover_at=(j.incoming_payload->'__pendingAiHandoff'->>'takeoverAt')::timestamptz
       AND c.whatsapp_opt_out_at IS NULL AND c.social_opt_out_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM messages newer WHERE newer.contact_id=c.id AND newer.role='user' AND newer.id>inbound.id)
       AND NOT EXISTS (SELECT 1 FROM messages staff WHERE staff.contact_id=c.id AND ${verifiedStaffReplySql("staff")}
         AND (staff.created_at,staff.id)>(inbound.created_at,inbound.id))
     LIMIT 1`,[contactId,jobId,inboundId]);
  return result.rows[0] || null;
}

const pauseAiForHumanHandoff = createAiHandoffService();

module.exports = {
  AI_HANDOFF_OWNER,
  createAiHandoffService,
  getPendingAiHandoffContact,
  getRecoverableAiHandoff,
  pauseAiForHumanHandoff,
};