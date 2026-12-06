"use strict";

// Neutro-only, text-first handling for prices AFTER the First Trial.
// Do not confuse the configured First Trial media with the later-session rate.
// Media acceptance and package-pitch acceptance must be verified from messages,
// never inferred from a model flag, lead label, or queued WhatsApp image.
const messagesRepo = require("../db/messagesRepo");
const { getPricePromotionBundle } = require("../utils/activePromotion");
const { mediaVariants } = require("../utils/mediaLocalization");
const { resolveRepeatVisitPriceReply, isExplicitNormalPriceQuestion } = require("../utils/repeatVisitPriceReply");
const { hasExplicitPriceRequest } = require("../utils/customerEnquiryEvidence");
const { hasClinicalMediaRisk } = require("../utils/aiReviewPolicy");
const { findServicesInText, serviceCandidates } = require("../utils/conversationPromptContext");
const { pricingMessageText, isVerifiedStaffTurn } = require("../utils/priceFollowUpContext");

const SUPPORTED = new Set(["3D 小颜术", "9D 逆龄抗衰"]);
const PROMO_LOOKBACK_HOURS = 168;

function textForStage(service, language = "zh", stage = "suggest_package") {
  const locale = String(language || "").toLowerCase();
  const zh = locale.startsWith("zh");
  const ms = locale.startsWith("ms");
  if (stage === "before_promo") {
    if (ms) return "Harga First Trial untuk " + service + " berbeza daripada caj sesi seterusnya 😊 Promosi First Trial boleh dijadikan rujukan, tetapi staf pusat perlu mengesahkan harga sesi susulan.";
    if (!zh) return "The First Trial promotion for " + service + " is separate from subsequent-session pricing 😊 The First Trial offer is a reference only; our team can confirm the later-session rate.";
    return service + " 的 First Trial 体验优惠和第二次之后的收费是不同的哦 😊 体验优惠只能作为参考，续做单次收费可以由门店同事确认。";
  }
  if (stage === "staff_handoff") {
    if (ms) return "Boleh 😊 Saya faham anda ingin tahu harga sesi susulan " + service + " secara khusus. Saya akan minta staf pusat mengesahkan harga sesi individu dan pilihan pakej untuk anda.";
    if (!zh) return "Of course 😊 I understand you're asking specifically for the subsequent-session price of " + service + ". I'll ask our team to confirm the individual-session rate and available package options with you.";
    return "明白哦 😊 你想确认的是 " + service + " 续做时的单次收费。我会请门店同事直接帮你确认单次价格，也可以一起介绍适合的配套选择。";
  }
  if (ms) return "Jika anda bercadang sambung " + service + ", anda juga boleh pertimbangkan pilihan pakej rawatan 😊 Staf pusat boleh terangkan pilihan yang sesuai selepas memahami keperluan anda. Mahu saya bantu semak?";
  if (!zh) return "If you're planning to continue with " + service + ", you could also explore a multi-session treatment package 😊 Our team can explain the available options based on your needs. Would you like me to help you check?";
  return "如果你打算继续做 " + service + "，也可以考虑了解多次护理配套哦 😊 门店同事可以根据你的需求介绍适合的选择。要我帮你了解一下吗？";
}

function packageSuggestionVariants(service) {
  return ["zh", "en", "ms"].map(language =>
    textForStage(service, language, "suggest_package")
  );
}

function staffPriceReference(service, services = []) {
  const configured = services.find(entry => entry?.name === service);
  const match = String(configured?.priceRange || "").match(/\bNormal\s+Price\s*(RM\s*[\d,]+)\b/iu);
  return match ? match[1].replace(/\s+/gu, "") : "refer to Treatment configuration";
}

// After an ACCEPTED package pitch, "But how much?" is still a request for
// the later-session rate. Do not require the customer to repeat "second".
// A new named treatment price enquiry or a package-price enquiry is NOT this
// continuation, and must retain the ordinary promotion rules.
function isPersistentIndividualPriceQuestion(customerText, services, serviceAliases) {
  const text = String(customerText || "").trim();
  if (!text || text.length > 180 ||
      hasClinicalMediaRisk(text) || !hasExplicitPriceRequest(text)) return false;
  const mentions = [...new Set(findServicesInText(
    text, serviceCandidates(services, serviceAliases)
  ))];
  if (mentions.length > 1) return false;
  const explicitIndividual = /(?:第二次|第2次|续做|續做|后续|後續|之后|之後|正常价|正常價|原价|原價|单次|單次|每次|\b(?:second|next|subsequent|repeat|regular|normal|individual|per[\s-]?session)\b|\b(?:sesi|rawatan)\s+(?:kedua|seterusnya)\b)/iu.test(text);
  const trialOnly = /(?:first[\s-]*trial|首次体验|首次體驗|体验价|體驗價|优惠价|優惠價|\b(?:promotion|promo|offer)\b)/iu.test(text)
    && !explicitIndividual;
  const packageRequest = /(?:配套|套餐|\b(?:packages?|pakej)\b)/iu.test(text);
  const packageRefusal = /(?:不要|不需要|不想|不用|只想|不考虑|不考慮|don't|do not|not interested|just want|only want)/iu.test(text);
  if (trialOnly || (packageRequest && !packageRefusal && !explicitIndividual)) return false;
  // If the new question names a treatment, require a clear regular-session
  // marker; otherwise "3D多少钱" remains eligible for the First Trial graphic.
  if (mentions.length && !explicitIndividual) return false;
  return true;
}

function createNeutroSubsequentPricingService({
  wasMediaRecentlySent = messagesRepo.wasMediaRecentlySent,
  hasRecentAcceptedPackageSuggestion = messagesRepo.hasRecentAcceptedPackageSuggestion,
} = {}) {
  return async function resolveNeutroSubsequentPricing({
    contactId, inboundMessageId, customerText, conversationHistory = [],
    services = [], serviceAliases = [], promotions = [], language = "zh",
    modelPricingStage = null, verifiedNormalPriceTreatment = null, now = Date.now(),
  } = {}) {
    const classification = resolveRepeatVisitPriceReply({
      customerText, conversationHistory, services, serviceAliases, language, now,
      modelPricingStage, allowDirectNamedService: true,
    });
    if (!Number.isSafeInteger(Number(contactId)) ||
        !Number.isSafeInteger(Number(inboundMessageId))) return null;
    let service = classification?.treatment;
    let priorSuggested = false;
    // The Pulse Wave trial is not a verified standing treatment rate. The
    // same subsequent-price handoff can be used for an explicitly requested
    // normal price, without re-sending the introductory creative.
    if ((service === "脉冲波调理" || verifiedNormalPriceTreatment === "脉冲波调理") &&
        isExplicitNormalPriceQuestion(customerText) && !hasClinicalMediaRisk(customerText) &&
        services.some(entry => entry?.name === "脉冲波调理")) {
      service = "脉冲波调理";
      return {
        treatment: service, mode: "staff_handoff",
        reply: textForStage(service, language, "staff_handoff"),
        staffReason: "Customer asked for the normal Pulse Wave price. Confirm the standing rate with the clinic; the First Trial amount is not the normal rate.",
      };
    }

    // A customer may reply "But how much?" after the package invitation.
    // Recover the treatment from the exact accepted invitation, NOT an ad,
    // lead label, or model guess. Keep the match sender/contact scoped.
    if (!SUPPORTED.has(service) &&
        isPersistentIndividualPriceQuestion(customerText, services, serviceAliases)) {
      const named = [...new Set(findServicesInText(
        customerText, serviceCandidates(services, serviceAliases)
      ))];
      const candidates = [...SUPPORTED].filter(name =>
        named.length === 0 || (named.length === 1 && named[0] === name)
      );
      const matches = [];
      for (const name of candidates) {
        if (await hasRecentAcceptedPackageSuggestion(
          contactId, packageSuggestionVariants(name), inboundMessageId
        )) matches.push(name);
      }
      if (matches.length === 1) {
        service = matches[0];
        priorSuggested = true;
      }
    }
    if (!SUPPORTED.has(service)) return null;

    // Only current, independently configured FIRST TRIAL campaign images
    // qualify. In particular, a combined 3D+9D graphic is not evidence for
    // an individual treatment's repeat-session conversation.
    const bundle = getPricePromotionBundle(promotions, service, null, new Date(now));
    const images = [...new Set((bundle?.packages || [])
      .flatMap(option => mediaVariants(option).map(variant => variant.imageUrl))
      .filter(Boolean))];
    let promoAccepted = false;
    for (const imageUrl of images) {
      if (await wasMediaRecentlySent(contactId, imageUrl, PROMO_LOOKBACK_HOURS)) {
        promoAccepted = true;
        break;
      }
    }

    // The customer may have already received a verified First Trial amount
    // in this same sender conversation, without an image. Do not repeat that
    // introductory quote or send a promo graphic in response to a request for
    // the *later* session's price. Refer the unknown rate to staff instead.
    const recentTrialText = modelPricingStage === "subsequent_session" &&
      (Array.isArray(conversationHistory) ? conversationHistory : []).some(turn =>
        turn?.role === "assistant" && !isVerifiedStaffTurn(turn) &&
        Number.isFinite(turn.pricingCreatedAtMs) &&
        now - turn.pricingCreatedAtMs >= 0 &&
        now - turn.pricingCreatedAtMs <= 3 * 3600_000 &&
        /(?:First[\s-]*Trial|首次体验|首次體驗|体验优惠|體驗優惠|体验价|體驗價)/iu.test(pricingMessageText(turn)) &&
        /\b(?:RM|MYR)\s*[1-9]\d+/iu.test(pricingMessageText(turn)) &&
        findServicesInText(pricingMessageText(turn),
          serviceCandidates(services, serviceAliases)).includes(service)
      );
    if (recentTrialText) return {
      treatment: service, mode: "staff_handoff",
      reply: textForStage(service, language, "staff_handoff"),
      staffReason: "Customer asked for later-session pricing after receiving the " +
        "verified First Trial quote in this thread. Confirm the subsequent " +
        "individual-session price; configured normal-price reference is " +
        staffPriceReference(service, services) + ".",
    };
    if (!promoAccepted) return {
      treatment: service, mode: "before_promo",
      reply: textForStage(service, language, "before_promo"),
    };

    const alreadySuggested = priorSuggested ||
      await hasRecentAcceptedPackageSuggestion(
        contactId, packageSuggestionVariants(service), inboundMessageId
      );
    if (!alreadySuggested) return {
      treatment: service, mode: "suggest_package",
      reply: textForStage(service, language, "suggest_package"),
    };

    return {
      treatment: service, mode: "staff_handoff",
      reply: textForStage(service, language, "staff_handoff"),
      staffReason: "Repeat-session price requested after package suggestion: " +
        service + " (configured normal rate: " +
        staffPriceReference(service, services) + "). Staff to confirm individual " +
        "and package options.",
    };
  };
}

module.exports = {
  createNeutroSubsequentPricingService,
  resolveNeutroSubsequentPricing: createNeutroSubsequentPricingService(),
  textForStage,
  packageSuggestionVariants,
  staffPriceReference,
  isPersistentIndividualPriceQuestion,
};
