// Manual one-time metadata repair. Dry-run by default. No sends, events,
// scheduling changes, new referral records, or writes to leads/consent.
// Usage: node scripts/backfillVerifiedReferralTreatment.js [--apply] [--limit=250] [--contacts=9599,9613]
require("dotenv").config();
const {pool}=require("../src/db/db");
const repo=require("../src/db/whatsappFreeEntryReferralsRepo");
const {inferConfiguredServiceFromText}=require("../src/utils/serviceInterest");

async function backfill({database=pool,apply=false,limit=250,contactIds=[],logger=console}={}){
  if(!Number.isSafeInteger(limit)||limit<1||limit>5000)throw Error("limit must be between 1 and 5000");
  if(!Array.isArray(contactIds)||contactIds.length>50||contactIds.some(id=>!Number.isInteger(id)||id<=0||id>2147483647))throw Error("Invalid contact scope");
  const scoped=contactIds.length>0;
  const cfg=(await database.query("SELECT data FROM clinic_config WHERE id=1")).rows[0]?.data;
  if(!cfg||!repo.isNeutro(cfg))throw Error("Expected Neutro Sense clinic configuration");
  // The maximum customer follow-up window is shorter than eight days.
  // Recent referrals are deliberately excluded to avoid reopening live journeys.
  const totals={examined:0,resolvable:0,updated:0,unresolved:0,changedOrIneligible:0,pages:0,complete:false};
  let cursor=2147483648;
  while(true){
  const rows=(await database.query(
    `SELECT r.origin_message_id,r.contact_id,r.meta_ad_id,r.ad_name,r.treatment_interest,r.treatment_source
     FROM whatsapp_free_entry_referrals r JOIN messages m ON m.id=r.origin_message_id
     WHERE r.source_type='ad' AND r.meta_ad_id ~ '^[0-9]+$'
       AND ${scoped?"r.contact_id=ANY($3::integer[]) AND (r.treatment_source IS NULL OR r.treatment_source='headline')":"NULLIF(BTRIM(r.treatment_interest),'') IS NULL AND r.treatment_source IS NULL"}
       AND r.origin_message_id < $2::bigint
       AND r.recorded_at < NOW()-INTERVAL '8 days'
       AND m.contact_id=r.contact_id AND m.role='user'
       AND COALESCE(m.source_created_at,m.created_at)<NOW()-INTERVAL '8 days'
     ORDER BY r.origin_message_id DESC LIMIT $1`,[limit,cursor,...(scoped?[contactIds]:[])])).rows;
  if(!rows.length){totals.complete=true;break;}
  totals.pages++;totals.examined+=rows.length;
  cursor=Number(rows.at(-1).origin_message_id);
  for(const row of rows){
    const evidence={originMessageId:row.origin_message_id,contactId:row.contact_id,adId:row.meta_ad_id};
    const legacyHeadline=scoped&&row.treatment_source==null&&row.treatment_interest
      ?{adName:row.ad_name,treatment:row.treatment_interest}:null;
    if(legacyHeadline&&inferConfiguredServiceFromText(legacyHeadline.adName,cfg)!==legacyHeadline.treatment){
      totals.unresolved++;continue;
    }
    const verified=await repo.resolveVerifiedReferralEvidence(evidence,database,cfg);
    if(!verified?.treatment){totals.unresolved++;continue;}
    totals.resolvable++;
    if(apply){
      if(await repo.fillMissingReferralTreatment({...evidence,...verified,expiredOnly:true,legacyHeadline},database))totals.updated++;
      else totals.changedOrIneligible++;
    }
  }
  if(rows.length<limit){totals.complete=true;break;}
  }
  logger.log(JSON.stringify({mode:apply?"apply":"dry-run",...totals}));
  return totals;
}

if(require.main===module){
  const args=process.argv.slice(2);
  const limitArg=args.find(x=>x.startsWith("--limit="));
  const contactsArg=args.find(x=>x.startsWith("--contacts="));
  if(args.some(x=>x!=="--apply"&&!/^--limit=\d+$/u.test(x)&&!/^--contacts=\d+(,\d+)*$/u.test(x))){
    console.error("Usage: node scripts/backfillVerifiedReferralTreatment.js [--apply] [--limit=250] [--contacts=9599,9613]");
    process.exitCode=1;
  }else{
    backfill({apply:args.includes("--apply"),limit:limitArg?Number(limitArg.slice(8)):250,contactIds:contactsArg?contactsArg.slice(11).split(",").map(Number):[]})
      .catch(error=>{console.error("Referral backfill failed:",error.message);process.exitCode=1;})
      .finally(()=>pool.end());
  }
}
module.exports={backfill};
