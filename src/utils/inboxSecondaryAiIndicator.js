"use strict";

// This is only the Inbox's local display prerequisite. The existing database
// eligibility service remains authoritative for every candidate that passes.
function secondaryAiIndicatorCandidate(c, env, usesPrimaryClinicContent) {
  return c.channel==="whatsapp" &&
    c.whatsapp_sender_key==="neutro_secondary" &&
    c.whatsapp_sender_state==="active" &&
    c.whatsapp_sender_coexistence_enabled===true &&
    c.mode==="ai" && c.needs_attention!==true &&
    env.WHATSAPP_SECONDARY_AI_SEND_ENABLED==="true" &&
    env.WHATSAPP_PAID_SECONDARY_AUTOMATION_MODE_ENABLED==="true" &&
    usesPrimaryClinicContent(env);
}

async function readInboxSecondaryAiEligibility(rows, {
  env, usesPrimaryClinicContent, readEligibility,
}) {
  const ids=rows.filter(c=>secondaryAiIndicatorCandidate(c,env,usesPrimaryClinicContent))
    .map(c=>Number(c.contact_id));
  return ids.length ? readEligibility(ids) : new Set();
}

module.exports={secondaryAiIndicatorCandidate,readInboxSecondaryAiEligibility};
