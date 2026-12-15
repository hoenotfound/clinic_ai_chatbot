"use strict";
// Secondary automation only. Reuse durable service decisions in every
// scheduler and final recheck; a step-only skip is deliberately not a hold.
function sequenceAllowedSql(now="$4::timestamptz"){
 if(!["$4::timestamptz","NOW()"].includes(now))throw Error("Invalid follow-up clock");
 return `NOT EXISTS (
   SELECT 1 FROM whatsapp_sender_followup_attempts terminal
   JOIN messages stop_inbound ON stop_inbound.id=terminal.anchor_message_id
     AND stop_inbound.contact_id=c.id AND stop_inbound.role='user'
     AND stop_inbound.whatsapp_message_id IS NOT NULL
   JOIN whatsapp_sender_message_context stop_ctx
     ON stop_ctx.message_id=stop_inbound.id AND stop_ctx.conversation_id=sc.id
   WHERE terminal.sender_id=sa.id AND terminal.contact_id=c.id
     AND terminal.status='blocked'
     AND terminal.error_code IN ('secondary_contextual_ai_stop_sequence','secondary_contextual_ai_human_review')
     AND terminal.message_id IS NULL AND terminal.wamid IS NULL
     AND terminal.completed_at IS NOT NULL
     AND terminal.claimed_at<=${now}
     AND NOT EXISTS (
       SELECT 1 FROM messages reopened
       JOIN whatsapp_sender_message_context reopen_ctx
         ON reopen_ctx.message_id=reopened.id AND reopen_ctx.conversation_id=sc.id
       WHERE reopened.contact_id=c.id AND reopened.role='user'
         AND reopened.whatsapp_message_id IS NOT NULL
         AND reopened.created_at>terminal.completed_at
         AND reopened.source_created_at>terminal.completed_at
         AND reopened.created_at<=${now}
         AND NOT EXISTS (SELECT 1 FROM whatsapp_sender_coexistence_history_messages imported
           WHERE imported.sender_id=sa.id AND imported.message_id=reopened.id)
         AND COALESCE(reopened.content,'') NOT LIKE '📎 [%'
         AND reopened.whatsapp_customer_mutation IS NULL
         AND reopened.is_forwarded IS DISTINCT FROM TRUE
         -- Require the existing AI's verified renewed-interest decision, not
         -- merely an acknowledgement or any answered message.
         AND EXISTS (
           SELECT 1 FROM lead_activities reopening
           JOIN leads reopening_lead ON reopening_lead.id=reopening.lead_id
             AND reopening_lead.contact_id=c.id
           WHERE reopening.metadata->>'outcome'='customer_sales_followup_state'
             AND reopening.metadata->>'state'='reopened'
             AND reopening.metadata->>'inboundMessageId'=reopened.id::text
             AND reopening_lead.id=(SELECT latest.id FROM leads latest
               WHERE latest.contact_id=c.id ORDER BY latest.created_at DESC,latest.id DESC LIMIT 1)
         )
         -- A direct stop request is not released by a new service question;
         -- require a fresh recorded opt-in, besides all normal consent checks.
         AND (COALESCE(stop_inbound.content,'') !~* '(别再发|別再發|不要再发|不要再發|停止联系|停止聯繫|不要再联系|不要再聯繫|停止发送|停止發送|退订|退訂|unsubscribe|opt[ -]?out|(^|[[:space:]])stop([[:space:][:punct:]]|$)|do not contact|jangan hubungi|jangan hantar|jangan mesej)'
           OR c.whatsapp_opt_in_at>terminal.completed_at)
         -- Human review is released only by the normal clinical/attention
         -- checks plus an actual new, answered customer turn.
         AND EXISTS (
           SELECT 1 FROM messages reopened_reply
           JOIN whatsapp_sender_message_context reopen_reply_ctx
             ON reopen_reply_ctx.message_id=reopened_reply.id AND reopen_reply_ctx.conversation_id=sc.id
           WHERE reopened_reply.contact_id=c.id AND reopened_reply.role='assistant'
             AND reopened_reply.whatsapp_message_id IS NOT NULL
             AND reopened_reply.delivery_status IN ('sent','delivered','read')
             AND reopened_reply.is_automated_follow_up IS DISTINCT FROM TRUE
             AND reopened_reply.whatsapp_customer_mutation IS NULL
             AND reopened_reply.is_forwarded IS DISTINCT FROM TRUE
             AND (terminal.error_code<>'secondary_contextual_ai_human_review'
               OR (reopened_reply.sent_by_username IS NOT NULL AND c.needs_attention IS NOT TRUE))
             AND reopened_reply.created_at>=reopened.created_at
             AND reopened_reply.created_at<=${now}
             AND reopened_reply.created_at<reopened.created_at+INTERVAL '24 hours'
             AND NOT EXISTS (SELECT 1 FROM whatsapp_sender_coexistence_history_messages imported_reply
               WHERE imported_reply.sender_id=sa.id AND imported_reply.message_id=reopened_reply.id)
         )
     )
 )`;
}
// Message-linked consent for automated treatment marketing. Manual staff
// templates retain their separately reviewed legacy policy.
function treatmentConsentSql({contact="c.id",conversation="sc.id",sender="sa.id",optIn="c.whatsapp_opt_in_at",treatment="lead.treatment_interest"}={}){
 return `EXISTS (
      SELECT 1 FROM whatsapp_marketing_consent_events consent
      JOIN messages cm ON cm.id=consent.message_id
        AND cm.contact_id=${contact} AND cm.role='user'
        AND cm.whatsapp_message_id=consent.provider_message_id
      JOIN whatsapp_sender_message_context consent_ctx
        ON consent_ctx.message_id=cm.id AND consent_ctx.conversation_id=${conversation}
      WHERE consent.contact_id=${contact} AND consent.consent_category='MARKETING'
        AND consent.consent_scope='treatment_followups_and_related_offers'
        AND consent.consented_at=${optIn}
        AND consent.created_at>=${optIn}
        AND NULLIF(BTRIM(${treatment}),'') IS NOT NULL
        AND LOWER(BTRIM(consent.consent_service))=LOWER(BTRIM(${treatment}))
        AND NOT EXISTS(SELECT 1 FROM whatsapp_sender_coexistence_history_messages h
          WHERE h.sender_id=${sender} AND h.message_id=cm.id)
    )`;
}
// Only this exact pre-save validation outcome proves an unsent marketing
// slot. Keep ambiguous/unknown outcomes and saved drafts outside recovery.
function unsentMarketingValidationSql(alias){
 if(!/^[a-z_][a-z0-9_]*$/.test(alias))throw Error("Invalid attempt alias");
 return `(${alias}.status='blocked' AND ${alias}.error_code IS NOT DISTINCT FROM 'secondary_marketing_template_or_consent_unverified'
   AND ${alias}.message_id IS NULL AND ${alias}.wamid IS NULL
   AND ${alias}.completed_at IS NOT NULL)`;
}
function recoverableMarketingAttemptSql(alias){
 return `(${unsentMarketingValidationSql(alias)} AND ${alias}.defer_count=0)`;
}
module.exports={sequenceAllowedSql,treatmentConsentSql,unsentMarketingValidationSql,recoverableMarketingAttemptSql};
