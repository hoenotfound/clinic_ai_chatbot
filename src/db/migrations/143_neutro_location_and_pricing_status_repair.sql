-- Neutro-only repair. No outbound requests, eligibility extensions,
-- opt-in changes or booking edits. Retain source messages and true refusals.
UPDATE messages m
SET delivery_status='cancelled',
    delivery_error='Pricing image not sent: pre-provider retries exhausted. Staff review required.'
FROM pricing_reminder_preflight_retries r, contacts c, whatsapp_sender_accounts sa
WHERE r.anchor_id=m.pricing_reminder_anchor_id
  AND r.package_key=m.pricing_reminder_package_key
  AND r.contact_id=m.contact_id AND r.attempts>=3
  AND m.contact_id=c.id AND c.whatsapp_sender_id=sa.id
  AND sa.sender_key IN ('neutro','neutro_secondary')
  AND m.role='assistant' AND m.delivery_status='queued'
  AND m.delivery_error LIKE 'Pricing image not sent: pre-provider block (%'
  AND m.whatsapp_message_id IS NULL AND m.whatsapp_accepted_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM whatsapp_sender_billing_attempts a
    WHERE a.message_id=m.id AND a.state<>'rejected')
  AND NOT EXISTS(SELECT 1 FROM outbound_message_evidence e WHERE e.message_id=m.id);

-- The audited exact historical turns below describe distance/location only.
-- Reclassify automation-derived metadata, never a customer's original text.
-- A preceding genuine decline remains effective in the ordinary state query.
UPDATE lead_activities a
SET metadata=a.metadata || jsonb_build_object(
  'outcome','customer_sales_followup_location_corrected',
  'previousState',a.metadata->>'state','correction','location_only')
FROM leads l, messages m, contacts c, whatsapp_sender_accounts sa
WHERE a.lead_id=l.id AND l.contact_id=c.id AND c.whatsapp_sender_id=sa.id
  AND sa.sender_key IN ('neutro','neutro_secondary')
  AND a.actor='Automation' AND a.metadata->>'outcome'='customer_sales_followup_state'
  AND a.metadata->>'state' IN ('declined','deferred')
  AND m.id::text=a.metadata->>'inboundMessageId' AND m.contact_id=c.id
  AND m.role='user' AND m.whatsapp_message_id LIKE 'wamid.%'
  AND m.source_created_at IS NOT NULL AND m.is_forwarded IS DISTINCT FROM TRUE
  AND m.whatsapp_customer_mutation IS NULL
  AND lower(btrim(m.content)) IN
      ('penang','哦 不好意思 我在槟城的','太远了','很远',
       '我在penang','我在penang的','我stay ipoh','sorry ur place is a bit far for me');

-- Sender state is a derived snapshot, not the source evidence. Remove only
-- the audited false distance hold after archiving its original state. Do
-- not fabricate a selected treatment or marketing consent. Current verified
-- referral/consent evidence and the normal worker rules remain authoritative.
WITH incorrect AS (
 SELECT s.sender_id,s.contact_id,s.source_message_id,s.status,l.id AS lead_id
 FROM whatsapp_sender_followup_treatment_state s
 JOIN whatsapp_sender_accounts sa ON sa.id=s.sender_id AND sa.sender_key='neutro_secondary'
 JOIN contacts c ON c.id=s.contact_id AND c.whatsapp_sender_id=sa.id
 JOIN messages m ON m.id=s.source_message_id AND m.contact_id=c.id
 JOIN whatsapp_sender_message_context ctx ON ctx.message_id=m.id
 JOIN whatsapp_sender_conversations sc ON sc.id=ctx.conversation_id
   AND sc.sender_id=sa.id AND sc.contact_id=c.id AND sc.state='bound'
   AND sc.customer_wa_id=c.whatsapp_number
 JOIN LATERAL (SELECT id FROM leads WHERE contact_id=c.id
   ORDER BY created_at DESC,id DESC LIMIT 1) l ON TRUE
 WHERE s.status IN ('declined','deferred') AND m.role='user'
   AND m.whatsapp_message_id LIKE 'wamid.%' AND m.source_created_at IS NOT NULL
   AND m.whatsapp_customer_mutation IS NULL AND m.is_forwarded IS DISTINCT FROM TRUE
   AND lower(btrim(m.content)) IN
      ('penang','哦 不好意思 我在槟城的','太远了','很远','我在penang','我在penang的')
   AND NOT EXISTS(SELECT 1 FROM whatsapp_sender_coexistence_history_messages h
     WHERE h.sender_id=sa.id AND h.message_id=m.id)
 FOR UPDATE OF s
), archived AS (
 INSERT INTO lead_activities(lead_id,activity_type,description,actor,metadata)
 SELECT lead_id,'updated','Corrected location-only secondary follow-up hold.','Automation',
   jsonb_build_object('outcome','secondary_location_hold_corrected',
     'inboundMessageId',source_message_id,'previousState',status,'senderId',sender_id)
 FROM incorrect
 RETURNING metadata
)
DELETE FROM whatsapp_sender_followup_treatment_state s
USING incorrect i, archived a
WHERE s.sender_id=i.sender_id AND s.contact_id=i.contact_id
  AND s.source_message_id=i.source_message_id AND s.status=i.status
  AND a.metadata->>'senderId'=i.sender_id::text
  AND a.metadata->>'inboundMessageId'=i.source_message_id::text;
