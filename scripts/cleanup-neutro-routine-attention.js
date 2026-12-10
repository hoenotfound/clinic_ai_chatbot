"use strict";

// Run after the new code is deployed. Default is read-only preview.
// DATABASE_URL must point to the intended Neutro database; --apply is explicit.
const {pool}=require("../src/db/db");
const contacts=require("../src/db/contactsRepo");
const {attentionAdEvidenceSql}=require("../src/utils/neutroAttentionPolicy");
const {unresolvedFailedOutboundSql}=require("../src/utils/deliveryReplyAttentionSql");

const scope=`c.channel='whatsapp' AND EXISTS (
  SELECT 1 FROM whatsapp_sender_accounts sa WHERE sa.id=c.whatsapp_sender_id
    AND sa.sender_key IN ('neutro','neutro_secondary')
)`;
const routine=`${scope} AND c.needs_attention IS TRUE
  AND c.attention_reason IN (
    'New message — conversation is staff-owned.',
    'Manual-only secondary WhatsApp: customer asked about an appointment. Staff should check the latest message and availability.',
    'Manual-only secondary WhatsApp: customer needs help with an existing package or account. Staff should verify the records and reply.',
    'Manual-only secondary WhatsApp: unanswered customer enquiry. Staff should check the latest message and reply.'
  )
  AND NOT ${attentionAdEvidenceSql("c")}
  AND c.delivery_attention_message_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM ai_review_items r WHERE r.contact_id=c.id AND r.status='pending')
  AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.contact_id=c.id
    AND ${unresolvedFailedOutboundSql("m","c")})`;
async function main(){
  if(!process.env.DATABASE_URL)throw Error("DATABASE_URL required");
  const apply=process.argv.includes("--apply");
  const reviews=await pool.query(`SELECT r.id,r.contact_id
    FROM ai_review_items r JOIN contacts c ON c.id=r.contact_id
    JOIN messages m ON m.id=r.inbound_message_id AND m.contact_id=c.id AND m.role='user'
    WHERE ${scope} AND r.status='pending' AND r.category='information'
      AND r.summary LIKE 'WhatsApp message unavailable (Meta 131060).%'
      AND m.content LIKE '📎 [% sent a WhatsApp message that could not be displayed]'
    ORDER BY r.contact_id,r.id`);
  if(apply)for(const r of reviews.rows)await contacts.resolveAiReviewItem(r.contact_id,r.id);
  const flags=await pool.query(`SELECT c.id,c.attention_reason FROM contacts c WHERE ${routine} ORDER BY c.id`);
  let cleared=0;
  if(apply)for(const row of flags.rows){
    // Recheck all evidence and exact reason at write time. Never clear an
    // unrelated review, manual flag, safety alert or delivery issue.
    const result=await pool.query(`UPDATE contacts c SET needs_attention=false,
      attention_reason=NULL,updated_at=now()
      WHERE c.id=$1 AND c.attention_reason=$2 AND ${routine} RETURNING c.id`,
      [row.id,row.attention_reason]);
    cleared+=result.rowCount;
  }
  console.log(JSON.stringify({apply,unavailableReviews:reviews.rows.length,
    routineFlags:flags.rows.length,routineFlagsCleared:cleared}));
}
if(require.main===module)main().catch(err=>{console.error(err.message);process.exitCode=1;}).finally(()=>pool.end());
