"use strict";

// Notification-only policy. Never use it as AI or marketing send eligibility.
function isNeutroAttentionScope(contact={},config={},env=process.env) {
  return ["neutro","neutro_secondary"].includes(contact.whatsapp_sender_key) ||
    (config.businessType==="tcm_clinic" &&
      /^neutro\s+sense\b/iu.test(String(config.businessName||config.clinicName||""))) ||
    env.WHATSAPP_SECONDARY_SENDER_KEY==="neutro_secondary";
}
function silentNeutro131060(incoming,contact,config,env) {
  return (incoming?.channel==null||incoming.channel==="whatsapp") &&
    incoming?.unsupportedType==="unsupported" &&
    Array.isArray(incoming.unsupportedErrors) &&
    incoming.unsupportedErrors.some(e=>Number(e?.code)===131060) &&
    isNeutroAttentionScope(contact,config,env);
}
function unreadableOriginSql(alias="c") {
  return `EXISTS (
    SELECT 1 FROM messages unsupported
    JOIN whatsapp_sender_message_context source_context ON source_context.message_id=unsupported.id
    JOIN whatsapp_sender_conversations source_conversation
      ON source_conversation.id=source_context.conversation_id
      AND source_conversation.sender_id=${alias}.whatsapp_sender_id
      AND source_conversation.contact_id=${alias}.id
      AND source_conversation.customer_wa_id=${alias}.whatsapp_number
      AND source_conversation.state='bound'
    WHERE unsupported.contact_id=${alias}.id AND unsupported.role='user'
      AND unsupported.source_created_at >= NOW()-INTERVAL '14 days'
      AND unsupported.content LIKE '📎 [% sent a WhatsApp message that could not be displayed]'
      AND NOT EXISTS (SELECT 1 FROM whatsapp_sender_coexistence_history_messages historical
        WHERE historical.message_id=unsupported.id)
  )`;
}
function attentionAdEvidenceSql(alias="c") {
  return `(EXISTS (
    SELECT 1 FROM whatsapp_free_entry_referrals identified_ad
    WHERE identified_ad.contact_id=${alias}.id AND identified_ad.source_type='ad'
      AND (NULLIF(BTRIM(identified_ad.meta_ad_id),'') IS NOT NULL
        OR NULLIF(BTRIM(identified_ad.ctwa_clid),'') IS NOT NULL)
  ) OR EXISTS (
    SELECT 1 FROM leads ad_lead JOIN lead_attributions ad_origin ON ad_origin.lead_id=ad_lead.id
    WHERE ad_lead.contact_id=${alias}.id AND ad_origin.source='meta_ads'
  ) OR ${unreadableOriginSql(alias)})`;
}
function unavailableInboundSql(alias="c",messageIdSql) {
  return `EXISTS (SELECT 1 FROM messages unavailable
    WHERE unavailable.contact_id=${alias}.id AND unavailable.id=${messageIdSql}
      AND unavailable.role='user'
      AND unavailable.content LIKE '📎 [% sent a WhatsApp message that could not be displayed]')`;
}
module.exports={isNeutroAttentionScope,silentNeutro131060,unreadableOriginSql,attentionAdEvidenceSql,unavailableInboundSql};
