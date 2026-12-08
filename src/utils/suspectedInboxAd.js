"use strict";

// Inbox-only hints. These complete opening messages were observed repeatedly
// on provider-verified Neutro ads. Never use this catalog to infer an ad ID,
// CRM source, consent, messaging eligibility, or AI reply authority.
const OPENINGS = [
  ["骨盆调理", "Hi～我对 Neutro Sense TCM 骨盆调理有兴趣，可以跟进我，有优惠也发我看看 😊"],
  ["骨盆调理", "你好！我想了解你们骨盆的疗程"],
  ["脉冲波调理", "Hi～我对 Neutro Sense TCM 黄金脉冲技术有兴趣，可以跟进我，有优惠也发我看看 😊"],
  ["脉冲波调理", "你好！想了解你们家的【黄金脉冲技术】"],
  ["3D 小颜术", "Hi～想了解 Neutro Sense TCM 3D 小颜术，可以 WhatsApp 跟进我和发相关优惠～"],
  ["3D 小颜术", "我想了解【3D小颜术】疗程！"],
  ["9D 逆龄抗衰", "Hi～想了解 Neutro Sense TCM 9D 护理，有后续配套和优惠可以 WhatsApp 发我 😊"],
  ["胸部专业检查 RM68", "Hi～我对 Neutro Sense TCM【胸部专业检查 RM68体验优惠】有兴趣，请问还有名额吗？可以跟进我，有优惠也发我看看 😊"],
  ["胸部专业检查 RM68", "你好！我想了解【胸部专业检查 RM68体验优惠】，请问还有名额吗？"],
];

const normalize = value => typeof value === "string"
  ? value.normalize("NFKC").trim().replace(/[ \t]+/g, " ")
  : "";
const catalog = new Map(OPENINGS.map(([label, opening]) => [normalize(opening), label]));

function isSupportedBusiness(config = {}) {
  return /^neutro\s+sense\s+tcm(?:\s+centre)?$/iu.test(
    String(config.businessName || config.clinicName || "").trim()
  );
}

function resolveSuspectedInboxAd(context, config) {
  if (!isSupportedBusiness(config) || context?.source !== "whatsapp_unattributed" ||
      context.attribution_channel !== "whatsapp" || context.meta_ad_id ||
      context.ctwa_clid || context.latest_meta_ad_id || context.inbox_has_verified_referral)
    return null;
  const label = catalog.get(normalize(context.inbox_opening_text));
  return label ? { label, evidence: "matched_campaign_opening" } : null;
}

module.exports = { isSupportedBusiness, resolveSuspectedInboxAd };
