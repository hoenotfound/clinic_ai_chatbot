"use strict";
const {acceptedNormalOutboundSql}=require("./normalOutboundProofSql");

// A username alone is not proof of a human response. Automated promotions,
// consent prompts and system fallback messages must never own the customer
// turn. Failed, queued, cancelled and unknown drafts are not accepted sends.
function verifiedStaffReplySql(alias="staff"){
 if(!/^[a-z][a-z0-9_]*$/i.test(alias))throw new TypeError("Invalid staff reply alias");
 return `(
   ${alias}.role='assistant'
   AND NULLIF(BTRIM(${alias}.sent_by_username),'') IS NOT NULL
   AND LOWER(BTRIM(${alias}.sent_by_username)) NOT IN ('follow-up automation','consent request automation')
   AND ${alias}.is_automated_follow_up IS DISTINCT FROM TRUE
   AND ${acceptedNormalOutboundSql(alias)}
   AND NOT EXISTS (
     SELECT 1 FROM outbound_message_evidence automated_evidence
     WHERE automated_evidence.message_id=${alias}.id
       AND automated_evidence.origin IN ('ai_reply','ai_media','followup','marketing_followup','system_fallback')
   )
 )`;
}
module.exports={verifiedStaffReplySql};
