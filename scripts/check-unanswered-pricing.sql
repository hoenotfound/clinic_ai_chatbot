-- Read-only triage for recent direct price questions. No customer content
-- in output. Inspect flagged cases before deciding whether to contact anyone.
WITH requests AS (
 SELECT m.id,m.contact_id,m.created_at
 FROM messages m JOIN contacts c ON c.id=m.contact_id
 WHERE m.role='user' AND m.created_at BETWEEN NOW()-INTERVAL '48 hours' AND NOW()-INTERVAL '5 minutes'
   AND c.mode='ai' AND c.takeover_by IS NULL AND c.whatsapp_opt_out_at IS NULL
   AND m.content ~* '(多少钱|多少錢|价格多少|價格多少|收费吗|什么价钱|什么优惠|费用是多少|价钱方面|how much|what.*price|know the pricing|berapa harga)'
   AND m.content !~* '(可以跟进我|可以 WhatsApp 跟进我)'
)
SELECT r.id AS inbound_id,r.contact_id,r.created_at,a.reply_status,a.media_reason
FROM requests r
LEFT JOIN pricing_decision_audit a ON a.inbound_message_id=r.id
WHERE NOT EXISTS (SELECT 1 FROM ai_review_items v WHERE v.inbound_message_id=r.id AND v.status='pending')
 AND NOT EXISTS (
   SELECT 1 FROM messages reply WHERE reply.contact_id=r.contact_id
   AND reply.id>r.id AND reply.role='assistant'
   AND (reply.delivery_status IN ('read','delivered','sent') OR reply.whatsapp_accepted_at IS NOT NULL
        OR reply.social_accepted_at IS NOT NULL OR (reply.whatsapp_message_id IS NOT NULL AND reply.delivery_status IS NULL))
   AND (reply.sent_by_username IS NOT NULL OR reply.content ~* '(RM|MYR)[[:space:]]*[0-9]' OR reply.pricing_reminder_anchor_id=r.id)
 )
ORDER BY r.created_at DESC LIMIT 100;
