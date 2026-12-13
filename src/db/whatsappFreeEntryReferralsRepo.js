const {pool}=require("./db");
const { inferConfiguredServiceFromText } = require("../utils/serviceInterest");
const clinicConfig=require("../config/clinicConfig");

function isNeutro(config=clinicConfig){
  return /^neutro\s+sense\b/iu.test(String(config.businessName||config.clinicName||""));
}

// Exact original contact/message/ad identity, never a mutable CRM treatment
// or an unrelated first-touch record. When no enriched attribution exists
// (e.g. another click on an existing lead), use the indexed Meta hierarchy
// cache for this same ad ID. Do not call Meta or an AI model here.
const VERIFIED_AD_NAMES_SQL = `
  SELECT ARRAY(
    SELECT DISTINCT NULLIF(BTRIM(a.ad_name),'')
    FROM lead_attributions a JOIN leads l ON l.id=a.lead_id
    WHERE l.contact_id=$2 AND a.first_message_id=$1
      AND a.meta_ad_id=$3 AND a.source='meta_ads' AND a.channel='whatsapp'
      AND a.enrichment_status='enriched'
      AND NULLIF(BTRIM(a.ad_name),'') IS NOT NULL
  ) AS exact_names,
  (SELECT NULLIF(BTRIM(i.ad_name),'') FROM meta_ad_insights_daily i
   WHERE i.ad_id=$3
   ORDER BY i.insight_date DESC,i.updated_at DESC LIMIT 1) AS cached_name
`;

function inferVerifiedAdEvidence(evidence,config=clinicConfig){
  const names=Array.isArray(evidence?.exact_names)?evidence.exact_names.filter(Boolean):[];
  if(names.length){
    const inferred=names.map(name=>inferConfiguredServiceFromText(name,config));
    // An ambiguous enriched name is not permission to guess from the cache.
    return inferred.every(Boolean)&&new Set(inferred).size===1?{treatment:inferred[0],source:"enriched"}:{treatment:null,source:"conflict"};
  }
  const treatment=inferConfiguredServiceFromText(evidence?.cached_name,config);
  return treatment?{treatment,source:"cache"}:null;
}
function inferVerifiedAdTreatment(evidence,config=clinicConfig){
  return inferVerifiedAdEvidence(evidence,config)?.treatment||null;
}
async function lockReferral(database,originMessageId){
  // A short transaction-scoped lock, shared by both writers. Separate
  // statements after the lock acquire fresh READ COMMITTED snapshots.
  await database.query("SELECT pg_advisory_xact_lock(441122, $1::integer)",[Number(originMessageId)]);
}
async function resolveVerifiedReferralEvidence({originMessageId,contactId,adId},database=pool,config=clinicConfig){
  if(!isNeutro(config)||!Number.isSafeInteger(Number(originMessageId))||
      !Number.isSafeInteger(Number(contactId))||!/^\d+$/u.test(String(adId||"")))return null;
  const result=await database.query(VERIFIED_AD_NAMES_SQL,[Number(originMessageId),Number(contactId),String(adId)]);
  return inferVerifiedAdEvidence(result.rows?.[0],config);
}

async function resolveVerifiedReferralTreatment(evidence,database=pool,config=clinicConfig){
  return (await resolveVerifiedReferralEvidence(evidence,database,config))?.treatment||null;
}

// Update only missing or explicitly headline-derived referral evidence, never
// the original headline, session, lead preference, consent or sender identity.
// Legacy nonempty NULL provenance is eligible only for an explicitly scoped
// historical repair with an exact snapshot of the original headline/value.
// The optional cutoff is a second write-time safety check for manual backfill.
async function fillMissingReferralTreatment({originMessageId,contactId,adId,treatment,source="enriched",expiredOnly=false,legacyHeadline=null},database=pool){
  if(!adId||!["cache","enriched","conflict"].includes(source)||(!treatment&&source!=="conflict"))return false;
  const legacy=expiredOnly===true && legacyHeadline &&
    typeof legacyHeadline.adName==="string" && typeof legacyHeadline.treatment==="string";
  const result=await database.query(
    `UPDATE whatsapp_free_entry_referrals r
     SET treatment_interest=$4,treatment_source=$6
     WHERE r.origin_message_id=$1 AND r.contact_id=$2 AND r.meta_ad_id=$3
       AND r.source_type='ad'
       AND ((NULLIF(BTRIM(r.treatment_interest),'') IS NULL AND r.treatment_source IS NULL)
         OR r.treatment_source='headline'
         ${legacy ? "OR (r.treatment_source IS NULL AND r.ad_name=$7 AND r.treatment_interest=$8)" : ""})
       AND (NOT $5::boolean OR (
         r.recorded_at < NOW()-INTERVAL '8 days'
         AND EXISTS (SELECT 1 FROM messages m WHERE m.id=r.origin_message_id
           AND m.contact_id=r.contact_id AND m.role='user'
           AND COALESCE(m.source_created_at,m.created_at)<NOW()-INTERVAL '8 days')
       ))
     RETURNING origin_message_id`,
    [Number(originMessageId),Number(contactId),String(adId),treatment,expiredOnly===true,source,
      ...(legacy?[legacyHeadline.adName,legacyHeadline.treatment]:[])]
  );
  return result.rowCount===1;
}

// Called within the successful enrichment transaction. It only touches the
// exact corresponding referral; if inbound insertion happens later, the
// post-insert lookup below sees the enriched attribution instead.
async function syncEnrichedReferralTreatment(attribution,details,database=pool,config=clinicConfig){
  if(!isNeutro(config)||attribution?.source!=="meta_ads"||attribution.channel!=="whatsapp"||
     !attribution.first_message_id||!attribution.lead_id||
     String(attribution.meta_ad_id||"")!==String(details?.adId||"")||
     !/^\d+$/u.test(String(details?.adId||"")))return false;
  await lockReferral(database,attribution.first_message_id);
  const treatment=inferConfiguredServiceFromText(details.adName,config);
  const result=await database.query(
    `UPDATE whatsapp_free_entry_referrals r
     SET treatment_interest=CASE
           WHEN r.treatment_source='enriched' AND r.treatment_interest IS DISTINCT FROM $4::text THEN NULL
           ELSE $4::text END,
         treatment_source=CASE
           WHEN r.treatment_source='enriched' AND r.treatment_interest IS DISTINCT FROM $4::text THEN 'conflict'
           ELSE $5::text END
     FROM leads l
     WHERE l.id=$1 AND l.contact_id=r.contact_id
       AND r.origin_message_id=$2 AND r.meta_ad_id=$3 AND r.source_type='ad'
       AND (r.treatment_source IN ('cache','headline')
         OR (r.treatment_source IS NULL AND NULLIF(BTRIM(r.treatment_interest),'') IS NULL)
         OR (r.treatment_source='enriched' AND r.treatment_interest IS DISTINCT FROM $4::text))
     RETURNING r.origin_message_id`,
    [Number(attribution.lead_id),Number(attribution.first_message_id),String(details.adId),treatment,treatment?"enriched":"conflict"]
  );
  return result.rowCount===1;
}

// Record only an actual WhatsApp inbound with ad referral data. Never infer
// a session from the contact's first-touch record, ad name, or an old ad.
async function recordIfQualifying(contactId, messageId, attribution, database=pool) {
  if (!Number.isSafeInteger(Number(contactId)) || !Number.isSafeInteger(Number(messageId)) ||
      !attribution || attribution.source !== "meta_ads" ||
      String(attribution.sourceType || "").toLowerCase() !== "ad") return false;
  const ctwa = String(attribution.ctwaClid || "").trim() || null;
  const adId = String(attribution.adId || "").trim() || null;
  if (!ctwa && !adId) return false;
  const adName=String(attribution.adName || attribution.headline || "").slice(0,500);
  const treatment=inferConfiguredServiceFromText(adName);
  const verify=isNeutro()&&/^\d+$/u.test(adId||"");
  const headlineSource=verify&&Boolean(treatment);
  const result=await database.query(
    `INSERT INTO whatsapp_free_entry_referrals
       (origin_message_id,contact_id,ctwa_clid,meta_ad_id,ad_name,treatment_interest,source_type${headlineSource?",treatment_source":""})
     VALUES ($1,$2,$3,$4,$5,$6,'ad'${headlineSource?",'headline'":""})
     ON CONFLICT (origin_message_id) DO NOTHING
     RETURNING origin_message_id`,
    [Number(messageId),Number(contactId),ctwa,adId,adName || null,treatment]
  );
  // The initial insert is durable before the optional transaction. If
  // enrichment sees no row before insertion, the locked lookup sees its
  // committed result; if it runs later it corrects cache/headline evidence.
  if(result.rowCount===1&&verify){
    let client;
    try{
      client=await database.connect();
      await client.query("BEGIN");
      await lockReferral(client,messageId);
      const identity={originMessageId:messageId,contactId,adId};
      const evidence=await resolveVerifiedReferralEvidence(identity,client);
      if(evidence)await fillMissingReferralTreatment({...identity,...evidence},client);
      await client.query("COMMIT");
    }catch(error){
      if(client)await client.query("ROLLBACK").catch(()=>{});
      console.warn("[WhatsApp referral treatment] Verified ad metadata unavailable; leaving referral unchanged.");
    }finally{client?.release();}
  }
  return result.rowCount===1;
}

module.exports={recordIfQualifying,syncEnrichedReferralTreatment,resolveVerifiedReferralTreatment,fillMissingReferralTreatment,inferVerifiedAdTreatment,resolveVerifiedReferralEvidence,lockReferral,isNeutro};
