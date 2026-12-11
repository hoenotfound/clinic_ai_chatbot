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

function inferVerifiedAdTreatment(evidence,config=clinicConfig){
  const names=Array.isArray(evidence?.exact_names)?evidence.exact_names.filter(Boolean):[];
  if(names.length){
    const inferred=names.map(name=>inferConfiguredServiceFromText(name,config));
    // An ambiguous enriched name is not permission to guess from the cache.
    return inferred.every(Boolean)&&new Set(inferred).size===1?inferred[0]:null;
  }
  return inferConfiguredServiceFromText(evidence?.cached_name,config);
}

async function resolveVerifiedReferralTreatment({originMessageId,contactId,adId},database=pool,config=clinicConfig){
  if(!isNeutro(config)||!Number.isSafeInteger(Number(originMessageId))||
      !Number.isSafeInteger(Number(contactId))||!/^\d+$/u.test(String(adId||"")))return null;
  const result=await database.query(VERIFIED_AD_NAMES_SQL,[Number(originMessageId),Number(contactId),String(adId)]);
  return inferVerifiedAdTreatment(result.rows?.[0],config);
}

// Update only a missing referral value, never the original headline, session,
// lead preference, consent, sender identity or an existing treatment.
// The optional cutoff is a second write-time safety check for manual backfill.
async function fillMissingReferralTreatment({originMessageId,contactId,adId,treatment,expiredOnly=false},database=pool){
  if(!treatment||!adId)return false;
  const result=await database.query(
    `UPDATE whatsapp_free_entry_referrals r
     SET treatment_interest=$4
     WHERE r.origin_message_id=$1 AND r.contact_id=$2 AND r.meta_ad_id=$3
       AND r.source_type='ad' AND NULLIF(BTRIM(r.treatment_interest),'') IS NULL
       AND (NOT $5::boolean OR (
         r.recorded_at < NOW()-INTERVAL '8 days'
         AND EXISTS (SELECT 1 FROM messages m WHERE m.id=r.origin_message_id
           AND m.contact_id=r.contact_id AND m.role='user'
           AND COALESCE(m.source_created_at,m.created_at)<NOW()-INTERVAL '8 days')
       ))
     RETURNING origin_message_id`,
    [Number(originMessageId),Number(contactId),String(adId),treatment,expiredOnly===true]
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
  const treatment=inferConfiguredServiceFromText(details.adName,config);
  if(!treatment)return false;
  const result=await database.query(
    `UPDATE whatsapp_free_entry_referrals r
     SET treatment_interest=$4
     FROM leads l
     WHERE l.id=$1 AND l.contact_id=r.contact_id
       AND r.origin_message_id=$2 AND r.meta_ad_id=$3 AND r.source_type='ad'
       AND NULLIF(BTRIM(r.treatment_interest),'') IS NULL
     RETURNING r.origin_message_id`,
    [Number(attribution.lead_id),Number(attribution.first_message_id),String(details.adId),treatment]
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
  const result=await database.query(
    `INSERT INTO whatsapp_free_entry_referrals
       (origin_message_id,contact_id,ctwa_clid,meta_ad_id,ad_name,treatment_interest,source_type)
     VALUES ($1,$2,$3,$4,$5,$6,'ad')
     ON CONFLICT (origin_message_id) DO NOTHING
     RETURNING origin_message_id`,
    [Number(messageId),Number(contactId),ctwa,adId,adName || null,treatment]
  );
  // Only newly recorded, otherwise unresolved Neutro referrals do an extra
  // indexed lookup. Failure does not invalidate the actual ad-entry record.
  if(result.rowCount===1&&!treatment&&isNeutro()&&/^\d+$/u.test(adId||"")){
    try{
      const evidence={originMessageId:messageId,contactId,adId};
      const verified=await resolveVerifiedReferralTreatment(evidence,database);
      if(verified)await fillMissingReferralTreatment({...evidence,treatment:verified},database);
    }catch(error){
      console.warn("[WhatsApp referral treatment] Verified ad metadata unavailable; leaving referral unchanged.");
    }
  }
  return result.rowCount===1;
}

module.exports={recordIfQualifying,syncEnrichedReferralTreatment,resolveVerifiedReferralTreatment,fillMissingReferralTreatment,inferVerifiedAdTreatment,isNeutro};
