"use strict";

// Inbox-only hints. These complete opening messages were observed repeatedly
// on provider-verified Neutro ads. Never use this catalog to infer an ad ID,
// CRM source, consent, messaging eligibility, or AI reply authority.
const NEUTRO_DEFAULT_OPENINGS = [
  ["骨盆调理", "Hi～我对 Neutro Sense TCM 骨盆调理有兴趣，可以跟进我，有优惠也发我看看 😊"],
  ["脉冲波调理", "Hi～我对 Neutro Sense TCM 黄金脉冲技术有兴趣，可以跟进我，有优惠也发我看看 😊"],
  ["脉冲波调理", "你好！想了解你们家的【黄金脉冲技术】"],
  ["3D 小颜术", "Hi～想了解 Neutro Sense TCM 3D 小颜术，可以 WhatsApp 跟进我和发相关优惠～"],
  ["9D 逆龄抗衰", "Hi～想了解 Neutro Sense TCM 9D 护理，有后续配套和优惠可以 WhatsApp 发我 😊"],
  ["胸部专业检查 RM68", "Hi～我对 Neutro Sense TCM【胸部专业检查 RM68体验优惠】有兴趣，请问还有名额吗？可以跟进我，有优惠也发我看看 😊"],
  ["胸部专业检查 RM68", "你好！我想了解【胸部专业检查 RM68体验优惠】，请问还有名额吗？"],
].map(([label, opening]) => Object.freeze({ label, opening }));

const normalize = value => typeof value === "string"
  ? value.normalize("NFKC").trim().replace(/[ \t]+/g, " ")
  : "";

function isNeutro(config = {}) {
  return /^neutro\s+sense\s+tcm(?:\s+centre)?$/iu.test(
    String(config.businessName || config.clinicName || "").trim()
  );
}

// A saved empty list intentionally disables the fallback. Missing config
// uses only distinctive observed Neutro campaign messages; other businesses
// start empty. Generic enquiries require explicit staff configuration.
function validInboxAdOpenings(value) {
  if (!Array.isArray(value) || value.length > 50) return false;
  const seen = new Set();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item) ||
        Object.keys(item).some(key => !["label", "opening"].includes(key)) ||
        typeof item.label !== "string" || !item.label.trim() || item.label.length > 100 ||
        typeof item.opening !== "string" || !item.opening.trim() || item.opening.length > 500)
      return false;
    const key = normalize(item.opening);
    if (!key || seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

function getInboxAdOpenings(config = {}) {
  if (Object.prototype.hasOwnProperty.call(config, "inboxAdOpenings"))
    return validInboxAdOpenings(config.inboxAdOpenings) ? config.inboxAdOpenings : [];
  return isNeutro(config) ? NEUTRO_DEFAULT_OPENINGS : [];
}

function supportsSuspectedInboxAd(config) {
  return getInboxAdOpenings(config).length > 0;
}

function resolveSuspectedInboxAd(context, config) {
  if (context?.source !== "whatsapp_unattributed" ||
      context.attribution_channel !== "whatsapp" || context.meta_ad_id ||
      context.ctwa_clid || context.latest_meta_ad_id || context.inbox_has_verified_referral)
    return null;
  const key = normalize(context.inbox_opening_text);
  if (!key) return null;
  const match = getInboxAdOpenings(config).find(item => normalize(item.opening) === key);
  return match ? { label: match.label.trim(), evidence: "matched_campaign_opening" } : null;
}

module.exports = { getInboxAdOpenings, supportsSuspectedInboxAd, validInboxAdOpenings, resolveSuspectedInboxAd };
