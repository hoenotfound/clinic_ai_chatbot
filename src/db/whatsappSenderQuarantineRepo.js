"use strict";

// Only opaque event hashes, keyed review references and business-side metadata are stored.
// One bounded database statement avoids serial writes ahead of patient traffic.
const { pool } = require("./db");
const MAX_EVENTS_PER_BATCH = 200;
const QUARANTINE_QUERY_TIMEOUT_MS = 1500;

async function recordQuarantinedWhatsAppChanges(quarantined, db = pool, { returnCustomerReference = false } = {}) {
  if (!Array.isArray(quarantined) || !quarantined.length) return 0;
  if (quarantined.length > MAX_EVENTS_PER_BATCH) {
    throw new Error("Too many quarantined WhatsApp changes");
  }
  // A replayed change may occur twice in one payload. PostgreSQL ON CONFLICT
  // cannot update the same target row twice within a single INSERT statement.
  const unique = [...new Map(quarantined.map(item => [item.fingerprint, item])).values()];
  const rows = unique.map(item => ({
    fingerprint: item.fingerprint,
    reason: item.reason,
    event_field: item.field,
    meta_account_id: item.accountId,
    meta_phone_number_id: item.phoneNumberId,
  }));
  if (returnCustomerReference) {
    if (unique.length !== 1 || typeof unique[0].field !== "string" ||
        !unique[0].field.startsWith("bsuid_identity_rotation_")) {
      throw new Error("A rotation reference requires exactly one rotation audit event");
    }
    const candidate = unique[0].customerReference;
    const reference = typeof candidate === "string" && /^[a-f0-9]{16}$/.test(candidate)
      ? candidate : null;
    const result = await db.query({
      text: `INSERT INTO whatsapp_sender_quarantined_events
        (fingerprint, reason, event_field, meta_account_id, meta_phone_number_id, customer_reference)
        VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (fingerprint) DO UPDATE SET
          last_seen_at = now(),
          seen_count = whatsapp_sender_quarantined_events.seen_count + 1,
          customer_reference = COALESCE(whatsapp_sender_quarantined_events.customer_reference, EXCLUDED.customer_reference)
        RETURNING customer_reference`,
      values: [rows[0].fingerprint, rows[0].reason, rows[0].event_field,
        rows[0].meta_account_id, rows[0].meta_phone_number_id, reference],
      query_timeout: QUARANTINE_QUERY_TIMEOUT_MS,
    });
    // Keep the first persisted reference for this event, including after an
    // app-secret change. The emitted reference must match the audit record.
    return { customerReference: result.rows[0].customer_reference };
  }
  // General webhook quarantine keeps its existing bounded batch write.
  await db.query({
    text: `INSERT INTO whatsapp_sender_quarantined_events
      (fingerprint, reason, event_field, meta_account_id, meta_phone_number_id)
      SELECT fingerprint, reason, event_field, meta_account_id, meta_phone_number_id
      FROM jsonb_to_recordset($1::jsonb)
        AS item(fingerprint text, reason text, event_field text,
                meta_account_id text, meta_phone_number_id text)
      ON CONFLICT (fingerprint) DO UPDATE SET
        last_seen_at = now(),
        seen_count = whatsapp_sender_quarantined_events.seen_count + 1`,
    values: [JSON.stringify(rows)],
    query_timeout: QUARANTINE_QUERY_TIMEOUT_MS,
  });
  return unique.length;
}

module.exports = {
  MAX_EVENTS_PER_BATCH,
  QUARANTINE_QUERY_TIMEOUT_MS,
  recordQuarantinedWhatsAppChanges,
};
