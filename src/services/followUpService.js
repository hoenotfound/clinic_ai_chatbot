const clinicConfig = require("../config/clinicConfig");
const { hasTreatmentPriceContent, assessmentFirstInvitation, safeServiceFromCustomer } = require("../utils/initialOfferReplyGuard");
const { adaptNeutroAppointmentInvitation, isNeutroBusiness } = require("../utils/appointmentInviteContinuity");
const {resolveAiReplyAuthorityMode}=require("../utils/neutroAiReplyAuthority");
const { guardAppointmentReply } = require("../utils/appointmentHoursGuard");
const messagesRepo = require("../db/messagesRepo");
const followUpRepo = require("../db/followUpRepo");
const policyHoldRepo = require("../db/whatsappFollowUpPolicyHoldRepo");
const contactsRepo = require("../db/contactsRepo");
const pipelineRepo = require("../db/pipelineRepo");
const realtimeEvents = require("../utils/realtimeEvents");
const { createContactScopedWorker } = require("../utils/contactScopedWorker");
const { recordWorkerWake, recordPresentationWakeSkip, recordPrimaryDiscoveryDecision } = require("../utils/refreshWakeDiagnostics");
const { followUpChangeRequiresWake,
  primaryPipelineChangeRequiresWake } =
  require("../utils/followUpWakePolicy");
const { detectConversationLanguage } = require("../utils/chatLanguage");
const {resolveStaffDiscussedFollowUpTopic,assessFollowUpTopicSafety,staffTopicFeatureEnabled} =
  require("../utils/followUpCurrentTopic");
const { campaignFollowUp } = require("../utils/neutroBreastRm68Campaign");
const { inferConfiguredServiceFromText } = require("../utils/serviceInterest");
const { resolveAdFollowUpTreatment, neutralMixedAdFollowUp } =
  require("../utils/adFollowUpTreatment");
const { termSpans, pruneCoveredServiceMentions } = require("../utils/serviceMentionResolution");
const {
  getActivePromotions,
  promotionPackages,
  promotionFollowUpTexts,
  promotionHasFollowUpMessage,
  findAmbiguousPromotionPackageTerm,
  findMentionedPromotionPackages,
} = require("../utils/activePromotion");
const { randomUUID, createHash } = require("node:crypto");
const { configuredPromotionCopyBlocked } = require("../utils/promotionClinicalCopyPolicy");
const {
  normalizeVoiceNotes, voiceNotesPresent, selectedVoiceNote,
  isVoiceAssetMetadataValid, validVoiceAssetKey, unsafeVoiceTranscript,
} = require("../utils/followUpVoicePolicy");
const channelMessaging = require("./channelMessagingService");
const whatsappZeroCostGuard = require("./whatsappZeroCostGuard");
const mediaStorage = require("./mediaStorageService");
const followUpAiService = require("./followUpAiService");
const { normalizeFollowUpDecision } = require("../utils/followUpDecisionSql");
const { customerRequestsNearbyAlternative } = require("../utils/followUpLocationIntent");
const { isGenericCurrentPromotionQuestion, isUnansweredOfferCallback, unresolvedOfferForFollowUp } = require("../utils/currentOfferEnquiry");
const { pool } = require("../db/db");
const { previouslySentVideo, textOnlyVideoFallback } = require("../utils/followUpVideoPolicy");
const followUpAiLeaseRepo = require("../db/followUpAiLeaseRepo");
const pricingReminderService = require("./pricingReminderService");
const standalonePricingReminderService = require("./standalonePricingReminderService");
const whatsappConsentPromptService = require("./whatsappConsentPromptService");
const { automatedRepliesEnabled } = require("./automaticReplyControl");
const {
  normalizeQuietHours,
  quietHoursStatus,
} = require("../utils/quietHours");

// Retained as the failure-retry delay/export. Normal operation now sleeps until
// the next actual follow-up is due instead of polling Postgres every minute.
const FOLLOW_UP_CHECK_INTERVAL_MS = 60 * 1000;
const FOLLOW_UP_BATCH_SIZE = 25;
const STALE_CLAIM_GRACE_MINUTES = 10;
// Briefly group related inbound, outbound and receipt events. Existing actual
// send deadlines and explicit global/configuration wakes still win.
const FOLLOW_UP_CONTACT_WAKE_BATCH_MS = 250;

let sweepRunning = false;
let followUpTimer = null;

function normalizeFollowUpTranslations(value, fallbackMessage) {
  if (value !== undefined && (typeof value !== "object" || value === null)) {
    return null;
  }
  return Object.fromEntries(
    ["en", "ms", "zh"].map((key) => [
      key,
      typeof value?.[key] === "string" && value[key].trim()
        ? value[key].trim()
        : fallbackMessage,
    ])
  );
}

function normalizeServiceOverrides(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50) return null;

  const configuredServices = new Set(
    (Array.isArray(clinicConfig.services) ? clinicConfig.services : [])
      .map((service) =>
        typeof service?.name === "string"
          ? service.name.trim().toLocaleLowerCase()
          : ""
      )
      .filter(Boolean)
  );
  const seen = new Set();
  const normalized = [];
  for (const item of value) {
    const serviceName =
      typeof item?.serviceName === "string" ? item.serviceName.trim() : "";
    const message = typeof item?.message === "string" ? item.message.trim() : "";
    if (!serviceName || !message || message.length > 1000) return null;

    const key = serviceName.toLocaleLowerCase();
    if (seen.has(key)) return null;
    seen.add(key);

    // Fail safe at runtime for legacy/stale configs. A renamed or removed
    // service must fall back to the step's general message rather than keep
    // sending copy for a service that no longer exists.
    if (!configuredServices.has(key)) continue;

    const translations = normalizeFollowUpTranslations(
      item.translations,
      message
    );
    if (!translations) return null;
    const imageUrl =
      typeof item?.imageUrl === "string" ? item.imageUrl.trim() : "";
    const videoKey =
      typeof item?.videoKey === "string" ? item.videoKey.trim() : "";
    const voiceNotes = normalizeVoiceNotes(item?.voiceNotes, mediaStorage);
    if (!voiceNotes || [imageUrl, videoKey, voiceNotesPresent(voiceNotes) ? "voice" : ""].filter(Boolean).length > 1) return null;

    normalized.push({
      serviceName,
      message,
      translations,
      imageUrl,
      videoKey,
      videoFilename:
        typeof item?.videoFilename === "string"
          ? item.videoFilename.trim().slice(0, 255)
          : "",
      voiceNotes,
    });
  }
  return normalized;
}

function normalizeFollowUpStep(value) {
  const timingMode =
    value?.timingMode === "before_window_expiry"
      ? "before_window_expiry"
      : "after_reply";
  const beforeWindowExpiryMinutes = Number(
    value?.beforeWindowExpiryMinutes ?? 120
  );
  const delayMinutes =
    timingMode === "before_window_expiry" &&
    Number.isInteger(beforeWindowExpiryMinutes)
      ? 24 * 60 - beforeWindowExpiryMinutes
      : Number(value?.delayMinutes);
  const message = typeof value?.message === "string" ? value.message.trim() : "";
  if (
    !Number.isInteger(delayMinutes) ||
    delayMinutes < 5 ||
    delayMinutes > 23 * 60 ||
    !Number.isInteger(beforeWindowExpiryMinutes) ||
    beforeWindowExpiryMinutes < 60 ||
    beforeWindowExpiryMinutes > 360 ||
    !message ||
    message.length > 1000 ||
    (value?.imageUrl !== undefined && typeof value.imageUrl !== "string") ||
    (value?.videoKey !== undefined && typeof value.videoKey !== "string") ||
    normalizeVoiceNotes(value?.voiceNotes, mediaStorage) === null ||
    (value?.videoFilename !== undefined && typeof value.videoFilename !== "string") ||
    [String(value?.imageUrl || "").trim(), String(value?.videoKey || "").trim(), voiceNotesPresent(value?.voiceNotes) ? "voice" : ""].filter(Boolean).length > 1
  ) {
    return null;
  }

  const translations = normalizeFollowUpTranslations(
    value.translations,
    message
  );
  const serviceOverrides = normalizeServiceOverrides(value.serviceOverrides);
  if (!translations || !serviceOverrides) return null;

  return {
    delayMinutes,
    timingMode,
    beforeWindowExpiryMinutes,
    messageMode: value?.messageMode === "ai" ? "ai" : "fixed",
    aiInstruction:
      typeof value?.aiInstruction === "string"
        ? value.aiInstruction.trim().slice(0, 1000)
        : "",
    message,
    translations,
    imageUrl: value.imageUrl?.trim() || "",
    videoKey: value.videoKey?.trim() || "",
    videoFilename:
      typeof value?.videoFilename === "string"
        ? value.videoFilename.trim().slice(0, 255)
        : "",
    voiceNotes: normalizeVoiceNotes(value.voiceNotes, mediaStorage),
    serviceOverrides,
  };
}

function getActiveSettings() {
  if (!automatedRepliesEnabled()) return null;

  const settings = clinicConfig.automatedFollowUp;
  if (
    !settings?.enabled ||
    !["all", "staff"].includes(settings.triggerMode) ||
    typeof settings.activatedAt !== "string" ||
    Number.isNaN(Date.parse(settings.activatedAt))
  ) {
    return null;
  }

  const quietHours = normalizeQuietHours(settings.quietHours);
  if (!quietHours) return null;

  const rawAdditionalSteps =
    settings.additionalSteps === undefined ? [] : settings.additionalSteps;
  if (!Array.isArray(rawAdditionalSteps) || rawAdditionalSteps.length > 2) {
    return null;
  }

  const steps = [
    normalizeFollowUpStep(settings),
    ...rawAdditionalSteps.map(normalizeFollowUpStep),
  ];
  if (steps.some((step) => !step)) return null;

  for (let index = 1; index < steps.length; index += 1) {
    if (steps[index].delayMinutes <= steps[index - 1].delayMinutes) {
      return null;
    }
  }

  return {
    triggerMode: settings.triggerMode,
    activatedAt: settings.activatedAt,
    quietHours,
    steps,
    consentRequest: {
      enabled: settings.consentRequest?.enabled === true,
      activatedAt: settings.consentRequest?.activatedAt || null,
    },
    pricingReminder: {
      enabled: !/^Neutro\s+Sense\b/iu.test(String(clinicConfig.businessName||clinicConfig.clinicName||"")) && settings.pricingReminder?.enabled === true,
      activatedAt: settings.pricingReminder?.activatedAt || null,
      socialActivatedAt: settings.pricingReminder?.socialActivatedAt || null,
      requirePricingInterest: settings.pricingReminder?.requirePricingInterest !== false,
      sendBothPelvicPackages: settings.pricingReminder?.sendBothPelvicPackages === true,
      enableSocialChannels: settings.pricingReminder?.enableSocialChannels === true,
    },
  };
}

function normalizedServiceName(value) {
  return typeof value === "string"
    ? value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase()
    : "";
}

function serviceTerms(serviceName) {
  const normalizedTarget = normalizedServiceName(serviceName);
  const aliases = Array.isArray(clinicConfig.serviceAliases)
    ? clinicConfig.serviceAliases
        .filter(
          (item) =>
            normalizedServiceName(item?.officialService) === normalizedTarget
        )
        .map((item) => String(item?.alias || "").trim())
        .filter(Boolean)
    : [];
  return [serviceName, ...aliases]
    .map(normalizedServiceName)
    .filter(Boolean);
}

function escapeRegex(value) {
  return value.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
}

function textContainsServiceTerm(text, term) {
  const normalizedText = normalizedServiceName(text);
  if (!normalizedText || !term) return false;

  // Short Latin service aliases such as "3D" need token boundaries so they
  // do not match inside unrelated words. Chinese/mixed-language names can use
  // a normal substring match because word boundaries are not reliable there.
  if (/^[a-z0-9][a-z0-9 .+\-_/]{0,3}$/i.test(term)) {
    return new RegExp(`(^|[^a-z0-9])${escapeRegex(term)}([^a-z0-9]|$)`, "i")
      .test(normalizedText);
  }
  return normalizedText.includes(term);
}

function configuredServicesMentionedInText(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return [];

  const matches = [];
  const normalizedText = normalizedServiceName(text);
  for (const service of Array.isArray(clinicConfig.services)
    ? clinicConfig.services
    : []) {
    const serviceName =
      typeof service?.name === "string" ? service.name.trim() : "";
    const normalized = normalizedServiceName(serviceName);
    if (!normalized) continue;

    const matchedTerms = serviceTerms(serviceName).filter((term) =>
      textContainsServiceTerm(text, term)
    );
    if (matchedTerms.length > 0) {
      matches.push({ serviceName, matchedTerms, spans: matchedTerms.flatMap((term) => termSpans(normalizedText, term)) });
    }
  }

  const distinctMatches = pruneCoveredServiceMentions(matches);
  if (distinctMatches.length <= 1) {
    return distinctMatches.map((item) => item.serviceName);
  }

  // Prefer one explicitly named combined service only when its matched phrase
  // fully contains the component-service phrases and those components do not
  // also appear separately elsewhere in the same customer message. This turns
  // "3D+9D" into the configured combination service while keeping genuine
  // comparisons such as "3D or 9D?" ambiguous.
  const covering = distinctMatches.filter((candidate) =>
    candidate.matchedTerms.some((candidateTerm) =>
      distinctMatches.every((other) => {
        if (other === candidate) return true;
        return other.matchedTerms.some(
          (otherTerm) =>
            candidateTerm.length > otherTerm.length &&
            candidateTerm.includes(otherTerm)
        );
      })
    )
  );

  if (covering.length === 1) {
    const [candidate] = covering;
    const residual = candidate.matchedTerms.reduce(
      (current, term) => current.split(term).join(" "),
      normalizedText
    );
    const hasSeparateComponent = distinctMatches.some(
      (other) =>
        other !== candidate &&
        serviceTerms(other.serviceName).some((term) =>
          textContainsServiceTerm(residual, term)
        )
    );
    if (!hasSeparateComponent) {
      return [candidate.serviceName];
    }
  }

  // Keep follow-up targeting aligned with the durable CRM/scoring resolver.
  // When the customer names both component services without an explicit combo
  // alias (for example "3D 小颜术 / 9D 逆龄抗衰"), the CRM correctly stores the
  // configured combination. The older follow-up matcher used to see two
  // services and fall back to a generic follow-up. Reuse the shared resolver
  // only when no combined service phrase was already matched above, preserving
  // the stricter residual check for text such as "3D+9D, but I want 3D".
  const hasDirectCombinedMatch = distinctMatches.some((item) =>
    normalizedServiceName(item.serviceName).includes("+")
  );
  if (!hasDirectCombinedMatch) {
    const inferredService = inferConfiguredServiceFromText(text);
    if (
      inferredService &&
      normalizedServiceName(inferredService).includes("+")
    ) {
      return [inferredService];
    }
  }

  return distinctMatches.map((item) => item.serviceName);
}

function serviceMentionFromMessages(messages) {
  for (const message of Array.isArray(messages) ? messages : []) {
    const matches = configuredServicesMentionedInText(message);
    if (matches.length === 1) {
      return { serviceName: matches[0], mentioned: true };
    }
    if (matches.length > 1) {
      return { serviceName: null, mentioned: true };
    }
  }
  return { serviceName: null, mentioned: false };
}

function followUpServiceContext(candidate) {
  // The current customer exchange is authoritative. An explicit service switch
  // or comparison here must never be overridden by older history.
  const currentCustomer = serviceMentionFromMessages(
    candidate.recent_inbound_messages
  );
  if (currentCustomer.mentioned) return currentCustomer;

  // A single service in the latest outbound anchor is strong current context
  // (for example a 3D result/ad reply). A multi-service package anchor is not:
  // its included treatments should not hijack the customer's primary interest.
  const anchorMatches = configuredServicesMentionedInText(
    candidate.trigger_message_content
  );
  if (anchorMatches.length === 1) {
    return { serviceName: anchorMatches[0], mentioned: true };
  }

  // When the current customer turn is generic ("price?", "how much?") and the
  // anchor lists several package components, carry forward the most recent
  // customer-named service from the last 24 hours. This is what keeps a Pelvic
  // Care enquiry targeted even when the package caption also mentions uterus
  // care or moxibustion.
  const recentCustomer = serviceMentionFromMessages(
    candidate.recent_service_messages
  );
  if (recentCustomer.mentioned) return recentCustomer;

  if (anchorMatches.length > 1) {
    return { serviceName: null, mentioned: true };
  }

  return { serviceName: null, mentioned: false };
}

function looksLikePromotionEnquiry(value) {
  const text = String(value || "").normalize("NFKC").trim();
  if (!text) return false;
  return /(?:\b(?:price|pricing|cost|harga|berapa|promo|promotion|offer|discount|package|packages)\b|\brm\s*\d+|价格|價錢|价钱|多少钱|多少錢|几钱|幾錢|收费|收費|费用|費用|优惠|優惠|配套|套餐|促销|促銷)/iu.test(text);
}

function configuredServiceByName(value) {
  const target = normalizedServiceName(value);
  if (!target) return null;
  return (Array.isArray(clinicConfig.services) ? clinicConfig.services : [])
    .map((service) => typeof service?.name === "string" ? service.name.trim() : "")
    .find((serviceName) => normalizedServiceName(serviceName) === target) || null;
}

function mostSpecificConfiguredServiceInText(value) {
  const transcript = String(value || "").trim();
  if (!transcript) return { serviceName: null, mentioned: false };

  const scored = [];
  for (const service of Array.isArray(clinicConfig.services)
    ? clinicConfig.services
    : []) {
    const serviceName =
      typeof service?.name === "string" ? service.name.trim() : "";
    if (!serviceName) continue;

    const scores = serviceTerms(serviceName)
      .filter((term) => textContainsServiceTerm(transcript, term))
      .map((term) =>
        normalizedServiceName(term).replace(/[^\p{L}\p{N}]+/gu, "").length
      )
      .filter((score) => score > 0);
    if (scores.length > 0) {
      scored.push({ serviceName, score: Math.max(...scores) });
    }
  }

  if (scored.length === 0) {
    return { serviceName: null, mentioned: false };
  }

  const bestScore = Math.max(...scored.map((item) => item.score));
  const winners = scored.filter((item) => item.score === bestScore);
  return {
    serviceName: winners.length === 1 ? winners[0].serviceName : null,
    mentioned: true,
  };
}

function mostRecentConfiguredServiceInMessages(messages) {
  for (const value of Array.isArray(messages) ? messages : []) {
    const match = mostSpecificConfiguredServiceInText(value);
    if (match.mentioned) return match;
  }
  return { serviceName: null, mentioned: false };
}

function localizedPromotionFollowUp(value, language) {
  const fallback = String(value?.followUpMessage || "").trim();
  const localized = value?.followUpTranslations
    && typeof value.followUpTranslations === "object"
    && !Array.isArray(value.followUpTranslations)
    ? String(value.followUpTranslations[language] || "").trim()
    : "";
  return localized || fallback;
}

function promotionFollowUpForCandidate(candidate, language = "en") {
  if (candidate.adFollowUpPolicy?.ambiguous) return null;
  // Never substitute a fixed promotional price/caption for an assessment-first follow-up.
  if (clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true) return null;
  const recentInbound = Array.isArray(candidate.recent_inbound_messages)
    ? candidate.recent_inbound_messages.filter(
        (value) => typeof value === "string" && value.trim()
      )
    : [];
  const latestInbound = recentInbound[0] || null;
  const latestIsPromotionEnquiry = looksLikePromotionEnquiry(latestInbound);

  const customerTranscript = recentInbound.join("\n");
  const activePromotions = getActivePromotions(clinicConfig.promotions || []);

  // Customer wording is authoritative. Walk newest -> oldest and stop at the
  // first customer message that mentions any configured service. Only when the
  // customer never named a service do we consult the outbound anchor/CRM.
  // This prevents package captions such as "子宫护理" from hijacking a current
  // "骨盆调理多少钱？" enquiry.
  const customerService = mostRecentConfiguredServiceInMessages(recentInbound);
  let serviceName = customerService.serviceName;
  if (!serviceName && customerService.mentioned) return null;

  if (candidate.adFollowUpPolicy?.treatment) {
    serviceName = candidate.adFollowUpPolicy.treatment;
  } else if (!serviceName) {
    serviceName = configuredServiceByName(candidate.treatment_interest);
  }

  // The latest lead treatment interest is populated from the structured reply
  // path and is safer than parsing package/media captions. Only consult the
  // outbound anchor when neither the customer nor the current CRM state names
  // a configured service.
  if (!serviceName) {
    const outboundService = mostSpecificConfiguredServiceInText(
      candidate.trigger_message_content
    );
    serviceName = outboundService.serviceName;
    if (!serviceName && outboundService.mentioned) return null;
  }
  if (!serviceName) return null;

  const serviceKey = normalizedServiceName(serviceName);
  const matches = activePromotions.filter(
    (item) =>
      normalizedServiceName(item?.linkedService) === serviceKey &&
      promotionHasFollowUpMessage(item)
  );
  if (matches.length !== 1) return null;
  const [promotion] = matches;
  if (configuredPromotionCopyBlocked(promotion, clinicConfig.trustAdminConfiguredContent === true)) return null;

  const configuredPackages = Array.isArray(promotion.packages)
    ? promotion.packages.filter((item) => item && typeof item === "object")
    : [];

  if (configuredPackages.length > 0) {
    // Advanced Config blocks ambiguous package terms, but legacy/stale runtime
    // config must still fail closed instead of guessing a package.
    if (findAmbiguousPromotionPackageTerm(promotion)) return null;

    const packages = promotionPackages(promotion);

    // The recent-price-context bridge exists only to choose between multiple
    // package offers. A single-package promotion keeps the original strict
    // behavior: the current customer message itself must be a price/promo
    // enquiry before its hidden follow-up can replace the normal step.
    if (packages.length === 1 && !latestIsPromotionEnquiry) return null;

    const mentionedByCustomer = findMentionedPromotionPackages(
      packages,
      customerTranscript
    );

    // A single explicit package mention is authoritative and does not need AI.
    // A service with only one configured package is also unambiguous.
    const deterministicPackage =
      mentionedByCustomer.length === 1
        ? mentionedByCustomer[0]
        : mentionedByCustomer.length === 0 && packages.length === 1
          ? packages[0]
          : null;

    if (deterministicPackage) {
      const message = localizedPromotionFollowUp(deterministicPackage, language);
      return message
        ? {
            message,
            targetedService: serviceName,
            promotionFollowUp: true,
            promotionPackageName: deterministicPackage.name,
            promotionFollowUpImageUrl: String(
              deterministicPackage.followUpImageUrl || ""
            ).trim(),
          }
        : null;
    }

    // Generic package enquiries and comparisons no longer send every hidden
    // discount. A small internal AI routing pass may choose exactly one package
    // from the customer's own history. If it cannot, the normal step message
    // remains the safe fallback.
    if (packages.length > 1) {
      return {
        message: null,
        targetedService: serviceName,
        promotionFollowUp: false,
        packageSelection: {
          serviceName,
          packages,
          requiresRecentPromotionEnquiry: !latestIsPromotionEnquiry,
        },
      };
    }
    return null;
  }

  if (!latestIsPromotionEnquiry) return null;

  const message = localizedPromotionFollowUp(promotion, language);
  return message
    ? {
        message,
        targetedService: serviceName,
        promotionFollowUp: true,
        promotionFollowUpImageUrl: String(
          promotion.followUpImageUrl || ""
        ).trim(),
      }
    : null;
}

function activePromotionFollowUpStillConfigured(
  serviceName,
  message,
  packageName = null,
  imageUrl = ""
) {
  const serviceKey = normalizedServiceName(serviceName);
  const expectedMessage = String(message || "").trim();
  const expectedPackage = normalizedServiceName(packageName);
  const expectedImageUrl = String(imageUrl || "").trim();
  if (!serviceKey || !expectedMessage) return false;

  const matches = getActivePromotions(clinicConfig.promotions || []).filter(
    (item) =>
      normalizedServiceName(item?.linkedService) === serviceKey &&
      promotionHasFollowUpMessage(item)
  );
  if (matches.length !== 1) return false;

  const [promotion] = matches;
  if (configuredPromotionCopyBlocked(promotion, clinicConfig.trustAdminConfiguredContent === true)) return false;
  const configuredPackages = Array.isArray(promotion.packages)
    ? promotion.packages.filter((item) => item && typeof item === "object")
    : [];

  if (configuredPackages.length > 0) {
    if (findAmbiguousPromotionPackageTerm(promotion)) return false;
    const packages = promotionPackages(promotion);
    if (expectedPackage) {
      const matches = packages.filter(
        (item) => normalizedServiceName(item.name) === expectedPackage
      );
      return (
        matches.length === 1 &&
        promotionFollowUpTexts(matches[0]).includes(expectedMessage) &&
        String(matches[0].followUpImageUrl || "").trim() === expectedImageUrl
      );
    }
    return packages.some(
      (item) =>
        promotionFollowUpTexts(item).includes(expectedMessage) &&
        String(item.followUpImageUrl || "").trim() === expectedImageUrl
    );
  }

  return (
    promotionFollowUpTexts(promotion).includes(expectedMessage) &&
    String(promotion.followUpImageUrl || "").trim() === expectedImageUrl
  );
}

function messageForCandidate(step, candidate, language, stepIndex = 1) {
  // Follow-up-only, sender-verified staff discussion. Never update the
  // customer selection, CRM, marketing permission or Before & After triggers.
  const enabledStaffTopic = staffTopicFeatureEnabled() &&
    candidate.channel === "whatsapp" &&
    clinicConfig.businessType === "tcm_clinic" &&
    /^Neutro Sense\b/iu.test(String(clinicConfig.businessName || clinicConfig.clinicName || ""));
  const topicSafety=enabledStaffTopic ? assessFollowUpTopicSafety({
    turns:candidate.followup_topic_turns,clinicConfig,
    originalTreatment:candidate.adFollowUpPolicy?.treatment||candidate.treatment_interest,
  }) : {unsafe:false};
  if(topicSafety.unsafe){
    const copy={
      zh:"Hi～之前聊到的护理还需要中医师了解情况，才能判断是否适合您 😊 若想了解评估流程，可以随时问我们，不需要急着决定。",
      en:"Hi! Our practitioner would need to understand your situation before recommending any care 😊 Feel free to ask about the assessment; there is no need to decide now.",
      ms:"Hai! Pengamal kami perlu memahami keadaan anda sebelum cadangkan rawatan 😊 Kalau ada soalan tentang penilaian, boleh tanya kami bila-bila masa.",
    };
    // No treatment-specific promotion, video, photo, voice or AI rewrite.
    return {message:copy[language]||copy.en,
      targetedService:null,targetedMediaService:null,
      selectedImageUrl:"",selectedVideoKey:"",selectedVideoFilename:"",
      selectedVoiceNote:null,promotionFollowUp:false,
      promotionPackageSelection:null,unsafeFollowUpTopic:true};
  }
  const staffTopic = enabledStaffTopic &&

    candidate.channel === "whatsapp" &&
    clinicConfig.businessType === "tcm_clinic" &&
    /^Neutro Sense\b/iu.test(String(clinicConfig.businessName || clinicConfig.clinicName || "")) &&
    !candidate.adFollowUpPolicy?.ambiguous
    ? resolveStaffDiscussedFollowUpTopic({
        turns:candidate.followup_topic_turns,clinicConfig,
      }) : null;
  let promotionPackageSelection = null;
  // Preserve the established promotion-specific eligibility, exact caption
  // and graphic selection. Staff discussion only affects the normal fallback
  // when the existing promotion logic does not select a valid offer.
  if (stepIndex === 1) {
    const promotionFollowUp = promotionFollowUpForCandidate(candidate, language);
    if (promotionFollowUp?.promotionFollowUp) return promotionFollowUp;
    promotionPackageSelection = promotionFollowUp?.packageSelection || null;
  }

  const currentService = staffTopic
    ? {mentioned:true,serviceName:staffTopic.treatment}
    : candidate.adFollowUpPolicy
      ? {mentioned:true,serviceName:candidate.adFollowUpPolicy.treatment}
      : followUpServiceContext(candidate);
  const overrideForService = (serviceName) =>
    step.serviceOverrides.find(
      (item) =>
        normalizedServiceName(item.serviceName) ===
        normalizedServiceName(serviceName)
    ) || null;

  const interest = normalizedServiceName(candidate.treatment_interest);
  const exactInterest = interest
    ? step.serviceOverrides.find(
        (item) => normalizedServiceName(item.serviceName) === interest
      )
    : null;

  // The newest customer-named service wins, even when the outbound package
  // caption lists several included services. Ambiguous customer or anchor
  // wording fails closed to the general step. CRM interest is only a fallback
  // when the current conversation does not name any configured service.
  const targeted = currentService.mentioned
    ? currentService.serviceName
      ? overrideForService(currentService.serviceName)
      : null
    : exactInterest || null;
  const source = targeted || step;
  // Service-specific media overrides the general attachment only when that
  // service actually has media configured. Otherwise keep the general media
  // as the safe fallback, preserving the existing general-image behavior.
  const targetedMedia =
    targeted && (targeted.imageUrl || targeted.videoKey || voiceNotesPresent(targeted.voiceNotes)) ? targeted : null;
  // Mixed ads must not inherit a configured generic/CRM media asset that
  // could depict 3D or 9D before the customer confirms a treatment.
  const mediaSource = candidate.adFollowUpPolicy?.ambiguous
    ? null : (targetedMedia || step);
  return {
    message: neutralMixedAdFollowUp({
      policy:candidate.adFollowUpPolicy,language,slot:stepIndex===1?2:0,
    }) || source.translations[language] || source.message,
    targetedService: targeted?.serviceName || null,
    targetedMediaService: targetedMedia?.serviceName || null,
    selectedImageUrl: mediaSource?.imageUrl || "",
    selectedVideoKey: mediaSource?.videoKey || "",
    selectedVideoFilename: mediaSource?.videoFilename || "",
    selectedVoiceNote: mediaSource ? selectedVoiceNote(mediaSource.voiceNotes, language) : null,
    promotionFollowUp: false,
    promotionPackageSelection,
    staffDiscussedFollowupTopic:staffTopic?.treatment||null,
  };
}

function publishConversationChange(message, reason) {
  if (!message) return;
  realtimeEvents.publish("conversation_changed", {
    contactId: message.contact_id,
    messageId: message.id,
    whatsappMessageId: message.whatsapp_message_id,
    deliveryStatus: message.delivery_status,
    deliveryError: message.delivery_error,
    reason,
  });
}

function contactForCandidate(candidate) {
  const channel = candidate.channel || "whatsapp";
  return {
    id: candidate.contact_id,
    channel,
    whatsapp_number: candidate.whatsapp_number,
    channel_user_id: candidate.channel_user_id,
  };
}

function rejectedFollowUpError(channel) {
  return `${channelMessaging.labelForChannel(channel)} did not accept this automated follow-up. Check the reply window or connection and retry it from the Inbox.`;
}

function deliveryErrorFor(channel, sendResult, rejectedError) {
  // Policy/final-eligibility failures contain a useful reason staff need to
  // see. Other provider failures keep the existing channel-specific wording.
  return sendResult?.error &&
    (sendResult?.policyBlocked || sendResult?.preSendCheckFailed ||
      sendResult?.voiceIntegrityBlocked === true)
    ? sendResult.error
    : rejectedError;
}

async function markContacted(contactId) {
  try {
    await pipelineRepo.markContactedForContact(
      contactId,
      "Automated follow-up"
    );
  } catch (err) {
    console.error(
      `Failed to mark lead ${contactId} as contacted after automated follow-up:`,
      err
    );
  }
}

async function sendSocialImageCompanion(contact, contactId, parentMessageId, imageUrl, quietHours) {
  if (quietHoursStatus(new Date(), quietHours).active) return;

  let imageMessage;
  try {
    imageMessage = await followUpRepo.saveSocialImageCompanion({
      contactId,
      parentMessageId,
      imageUrl,
    });
  } catch (err) {
    console.error(
      `Failed to save optional social follow-up image for contact ${contactId}:`,
      err
    );
    await contactsRepo.setDeliveryAttention(
      contactId,
      "Follow-up text was sent, but the optional follow-up graphic could not be queued."
    );
    return;
  }

  if (!imageMessage) {
    console.warn(
      `Social follow-up image companion not queued: parent follow-up ${parentMessageId} unavailable for contact ${contactId}.`
    );
    await contactsRepo.setDeliveryAttention(
      contactId,
      "Follow-up text was sent, but its optional image was not queued because the parent follow-up record was unavailable. Check Inbox before attempting a manual resend."
    );
    return;
  }
  publishConversationChange(imageMessage, "message");

  let imageResult;
  try {
    // Facebook Messenger and Instagram cannot attach caption text to this
    // image in the same API message. The follow-up text has already been sent
    // and recorded, so this companion must contain only the image. A retry can
    // then resend the image without duplicating the customer-facing text.
    const imageProviderRecorder = messagesRepo.socialProviderAliasRecorder(
      imageMessage.id,
      contact.channel
    );
    imageResult = await channelMessaging.sendImageByUrl(
      contact,
      imageUrl,
      undefined,
      {
        purpose: "marketing",
        preSendCheck: async () =>
          !quietHoursStatus(new Date(), quietHours).active,
        ...(imageProviderRecorder
          ? { onProviderMessageId: imageProviderRecorder }
          : {}),
      }
    );
  } catch (err) {
    console.error("Optional social follow-up image send failed:", err);
    imageResult = { success: false, wamid: null, externalMessageId: null };
  }

  if (imageResult?.cancelled && !imageResult?.preSendCheckFailed) {
    const discarded = await followUpRepo.discardUnsentSocialImageCompanion({
      messageId: imageMessage.id,
      contactId,
    });
    if (discarded) {
      publishConversationChange(discarded, "message_cancelled");
    }
    return;
  }

  const imageError = imageResult?.policyBlocked && imageResult.error
    ? imageResult.error
    : `${channelMessaging.labelForChannel(contact.channel)} did not accept the optional follow-up graphic. The follow-up text was sent; retry this image from the Inbox if needed.`;
  let finalImageMessage = imageMessage;
  if (imageResult?.success && imageResult.externalMessageId) {
    finalImageMessage =
      (await messagesRepo.setSocialProviderMessageId(
        imageMessage.id,
        `${contact.channel}:${imageResult.externalMessageId}`,
        "sent"
      )) || imageMessage;
  } else {
    finalImageMessage =
      (await messagesRepo.setDeliveryStatusById(
        imageMessage.id,
        imageResult?.success ? "sent" : "failed",
        imageResult?.success ? null : imageError
      )) || imageMessage;
  }
  publishConversationChange(finalImageMessage, "delivery_status");

  if (!imageResult?.success) {
    await contactsRepo.setDeliveryAttention(
      contactId,
      `Delivery failed: ${imageError}`,
      imageMessage.id
    );
  }
}

async function sendSocialVideoCompanion(
  contact,
  contactId,
  parentMessageId,
  sourceVideoKey,
  filename,
  quietHours
) {
  if (quietHoursStatus(new Date(), quietHours).active) return;

  const protectVideo = clinicConfig.automatedFollowUp?.videoDuplicateProtectionEnabled === true;
  if (protectVideo) {
    try {
      if (await previouslySentVideo({ database: pool, contactId, mediaKey: sourceVideoKey })) {
        console.info(`[Social follow-up video] duplicate suppressed for contact ${contactId}`);
        return;
      }
    } catch (error) {
      console.warn("[Social follow-up video] duplicate check unavailable; skipping optional media:", error?.message);
      return;
    }
  }

  // Save the configured private R2 object key directly. The companion message
  // references the same video, so retries and repeated recipients never create
  // additional permanent copies.
  let videoMessage;
  try {
    videoMessage = await followUpRepo.saveSocialVideoCompanion({
      contactId,
      parentMessageId,
      mediaKey: sourceVideoKey,
      mediaMimeType: "video/mp4",
    });
  } catch (err) {
    console.error(
      `Failed to save optional social follow-up video for contact ${contactId}:`,
      err
    );
    await contactsRepo.setDeliveryAttention(
      contactId,
      "Follow-up text was sent, but the service video could not be queued."
    );
    return;
  }

  if (!videoMessage) {
    console.warn(
      `Social follow-up video companion not queued: parent follow-up ${parentMessageId} unavailable for contact ${contactId}.`
    );
    await contactsRepo.setDeliveryAttention(
      contactId,
      "Follow-up text was sent, but its service video was not queued because the parent follow-up record was unavailable. Check Inbox before attempting a manual resend."
    );
    return;
  }

  publishConversationChange(videoMessage, "message");

  let videoResult;
  let duplicateBeforeSend = false;
  try {
    const videoProviderRecorder = messagesRepo.socialProviderAliasRecorder(
      videoMessage.id,
      contact.channel
    );
    videoResult = await channelMessaging.sendVideoByStoredKey(
      contact,
      sourceVideoKey,
      undefined,
      filename || "service-video.mp4",
      {
        purpose: "marketing",
        preSendCheck: async () => {
          if (quietHoursStatus(new Date(), quietHours).active) return false;
          if (!protectVideo) return true;
          try {
            duplicateBeforeSend = await previouslySentVideo({
              database: pool, contactId, mediaKey: sourceVideoKey,
              excludeMessageId: videoMessage.id,
            });
            return !duplicateBeforeSend;
          } catch (error) {
            console.warn("[Social follow-up video] final check failed:", error?.message);
            duplicateBeforeSend = true;
            return false;
          }
        },
        ...(videoProviderRecorder
          ? { onProviderMessageId: videoProviderRecorder }
          : {}),
      }
    );
  } catch (err) {
    console.error("Optional social follow-up video send failed:", err);
    videoResult = { success: false, wamid: null, externalMessageId: null };
  }

  if (videoResult?.cancelled &&
      (!videoResult?.preSendCheckFailed || duplicateBeforeSend)) {
    const discarded = await followUpRepo.discardUnsentSocialVideoCompanion({
      messageId: videoMessage.id,
      contactId,
    });
    if (discarded) publishConversationChange(discarded, "message_cancelled");
    return;
  }

  const videoAccepted = videoResult?.success === true &&
    typeof videoResult.externalMessageId === "string" &&
    videoResult.externalMessageId.trim().length > 0;
  // Meta can accept /messages while losing the response. A missing message ID
  // or an explicit uncertain result is NOT proof of non-delivery.
  const videoUnknown = videoResult?.unknown === true ||
    videoResult?.ambiguous === true ||
    (videoResult?.success === true && !videoAccepted);
  const videoError = videoUnknown
    ? `${channelMessaging.labelForChannel(contact.channel)} service-video delivery is unconfirmed. The follow-up text was sent; check Meta before attempting any retry.`
    : videoResult?.policyBlocked && videoResult.error
      ? videoResult.error
      : `${channelMessaging.labelForChannel(contact.channel)} did not accept the optional service video. The follow-up text was sent; retry this video from the Inbox if needed.`;
  let finalVideoMessage = videoMessage;
  if (videoAccepted) {
    finalVideoMessage =
      (await messagesRepo.setSocialProviderMessageId(
        videoMessage.id,
        `${contact.channel}:${videoResult.externalMessageId}`,
        "sent"
      )) || videoMessage;
  } else {
    finalVideoMessage =
      (await messagesRepo.setDeliveryStatusById(
        videoMessage.id,
        videoUnknown ? "unknown" : "failed",
        videoError
      )) || videoMessage;
  }
  publishConversationChange(finalVideoMessage, "delivery_status");

  if (!videoAccepted) {
    await contactsRepo.setDeliveryAttention(
      contactId,
      `${videoUnknown ? "Delivery unconfirmed" : "Delivery failed"}: ${videoError}`,
      videoMessage.id
    );
  }
}

async function releaseAiGenerationLease({
  contactId,
  triggerMessageId,
  stepIndex,
  leaseToken,
}) {
  if (!leaseToken) return;
  try {
    await followUpAiLeaseRepo.release({
      contactId,
      triggerMessageId,
      stepIndex,
      leaseToken,
    });
  } catch (err) {
    console.error(
      `Failed to release AI follow-up generation lease for contact ${contactId}:`,
      err
    );
  }
}

function currentSessionHasPromotionEnquiry(
  messages,
  triggerMessageId,
  serviceName
) {
  const target = normalizedServiceName(serviceName);
  if (!target) return false;

  const scoped = followUpAiService.scopePackageSelectionConversation(
    messages,
    triggerMessageId
  );
  let currentCustomerService = null;
  let targetPromotionEnquirySeen = false;
  let genericPromotionEnquirySeen = false;
  let incompatibleServiceSeen = false;

  for (const message of scoped) {
    if (message?.role !== "user") continue;

    const service = mostSpecificConfiguredServiceInText(message.content);
    if (service.mentioned) {
      if (!service.serviceName) {
        currentCustomerService = null;
        incompatibleServiceSeen = true;
      } else {
        currentCustomerService = normalizedServiceName(service.serviceName);
        if (currentCustomerService !== target) {
          incompatibleServiceSeen = true;
        }
      }
    }

    if (!looksLikePromotionEnquiry(message?.content)) continue;

    if (service.mentioned) {
      if (service.serviceName && currentCustomerService === target) {
        targetPromotionEnquirySeen = true;
      }
      continue;
    }

    // Real chats commonly establish the service in one turn and then ask only
    // "多少钱？" / "price?". Carry that customer-only service context into the
    // generic price turn.
    if (currentCustomerService) {
      if (currentCustomerService === target) {
        targetPromotionEnquirySeen = true;
      }
      continue;
    }

    // With no customer-spoken service yet (for example a Meta ad already set
    // the structured treatment interest), remember the generic price enquiry.
    // It is usable only if the rest of this scoped session never introduces a
    // competing/ambiguous service.
    genericPromotionEnquirySeen = true;
  }

  // Fail closed if the customer explicitly moved to another/ambiguous service
  // anywhere in this current session. The normal follow-up is safer than
  // reviving a hidden offer for stale CRM interest.
  if (incompatibleServiceSeen) return false;

  return targetPromotionEnquirySeen || genericPromotionEnquirySeen;
}

function isConfiguredPromotionPriceGraphic(url, promotions = clinicConfig.promotions) {
  const candidate = String(url || "").trim();
  if (!candidate) return false;
  const normalized = candidate.replace(/^https?:\/\/[^/]+/iu, "").split(/[?#]/u)[0];
  return (Array.isArray(promotions) ? promotions : []).some(promotion => [
    promotion?.imageUrl,
    promotion?.followUpImageUrl,
    ...(Array.isArray(promotion?.packages)
      ? promotion.packages.flatMap(item => [item?.imageUrl, item?.followUpImageUrl])
      : []),
  ].some(item => {
    const path = String(item || "").trim().replace(/^https?:\/\/[^/]+/iu, "").split(/[?#]/u)[0];
    return path && path === normalized;
  }));
}

function enforceAssessmentFirstFollowUpCopy({
  message, candidate = {}, targetedService = null, language = "en", staffDiscussedTreatment = null,
} = {}) {
  const original = String(message || "");
  if (clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled !== true ||
      !hasTreatmentPriceContent(original)) {
    return { message: original, suppressMedia: false };
  }
  let treatment=targetedService || candidate.treatment_interest;
  let customerText=(candidate.recent_inbound_messages || [])[0] || candidate.trigger_message_content || "";
  if(isNeutroBusiness(clinicConfig)){
    // Use the newest customer-named service even if no override is configured.
    // An ambiguous or rejected selection must not revive the old CRM topic.
    const recent=[...(candidate.recent_inbound_messages||[]),...(candidate.recent_service_messages||[])];
    const named=recent.find(text=>configuredServicesMentionedInText(text).length>0);
    if(staffDiscussedTreatment){
      treatment=staffDiscussedTreatment;
    }else if(named!==undefined){
      treatment=safeServiceFromCustomer(named,clinicConfig.services,clinicConfig.serviceAliases)?.name||null;
      customerText="";
    }else if(candidate.adFollowUpPolicy){
      // An ambiguous ad cannot be resolved by an older assistant anchor.
      treatment=candidate.adFollowUpPolicy.ambiguous?null:candidate.adFollowUpPolicy.treatment||null;
      customerText="";
    }else{
      const current=followUpServiceContext(candidate);
      if(current.mentioned){
        treatment=current.serviceName;
        customerText="";
      }
    }
  }
  return {
    message: assessmentFirstInvitation({
      treatment,
      customerText,
      language,
      services: clinicConfig.services,
      serviceAliases: clinicConfig.serviceAliases,
    }),
    suppressMedia: true,
  };
}

// Policy denials without a Meta provider request are not delivery failures.
// Ambiguous one-shot reservations and programming/context errors require staff review.
async function verifiedVoiceMedia(key, note, language) {
  if (unsafeVoiceTranscript(note?.transcript) ||
      !validVoiceAssetKey(key, "ogg", mediaStorage) ||
      !mediaStorage.isSharedFollowUpConfigKey(key)) return false;
  const info = await mediaStorage.getSharedFollowUpMediaInfo(key);
  return isVoiceAssetMetadataValid(info, note, language);
}

// Messenger and Instagram send a standard audio attachment, not WhatsApp's
// native voice flag. The already-approved MP3 preview must still be tied to
// the original OGG transcript digest, and the MP3 itself must be verified.
async function verifiedVoiceDelivery(note, language, channel) {
  if (!(await verifiedVoiceMedia(note.key, note, language))) return false;
  if (channel === "whatsapp") return true;
  if (!["facebook", "instagram"].includes(channel) ||
      !validVoiceAssetKey(note.previewKey, "mp3", mediaStorage)) return false;
  // The trusted OGG upload metadata anchors the MP3's actual bytes, rather
  // than merely its key, MIME type or size. Legacy recordings without this
  // upload-time seal remain usable on WhatsApp but must be reuploaded before
  // sending through Meta's social-channel audio APIs.
  const original = await mediaStorage.getSharedFollowUpMediaInfo(note.key);
  const expectedSha256 = String(original.metadata?.voicepreviewsha256 || "");
  if (!/^[a-f0-9]{64}$/u.test(expectedSha256)) return false;
  const preview = await mediaStorage.getSharedFollowUpMediaInfo(note.previewKey);
  if (preview.mimeType !== "audio/mpeg" ||
      !Number.isFinite(preview.bytes) || preview.bytes <= 0 ||
      preview.bytes > 8 * 1024 * 1024) return false;
  return expectedSha256;
}

async function sendConfiguredVoiceFollowUp(contact, note, language, options) {
  const channel = contact.channel || "whatsapp";
  // Revalidate immutable transcript metadata and private audio copies right
  // before handing any customer media to the provider's send layer.
  const approved = await verifiedVoiceDelivery(note, language, channel);
  if (!approved) {
    return { success: false, voiceIntegrityBlocked: true,
      error: "Voice recording metadata no longer matches its approved transcript or MP3 integrity seal. Please reupload before sending." };
  }
  const isSocial = channel === "facebook" || channel === "instagram";
  const buffer = await mediaStorage.downloadMedia(
    isSocial ? note.previewKey : note.key, { maxBytes: 8 * 1024 * 1024 }
  );
  // Never hand mismatched MP3 bytes to the provider, including if someone
  // replaced the object between the metadata check and the actual download.
  if (isSocial && createHash("sha256").update(buffer).digest("hex") !== approved) {
    return { success: false, voiceIntegrityBlocked: true,
      error: "The approved MP3 recording failed its SHA-256 integrity check. Please reupload the voice note." };
  }
  return channelMessaging.sendAudioBuffer(
    contact, buffer, isSocial ? "audio/mpeg" : "audio/ogg",
    isSocial ? "voice.mp3" : "voice.ogg",
    { ...options, requireStaffMode: false }
  );
}

// Only free-form WhatsApp messages within the active customer reply window
// can use the voice flag. The channel guard still enforces that window.
const POSTPONABLE_POLICY_CODES = new Set([
  "zero_cost_unverified_free_entry",
  "zero_cost_previous_send_unreconciled",
  "zero_cost_billing_alarm",
  "zero_cost_database_unavailable",
  "zero_cost_configuration_invalid",
  "policy_state_unavailable",
  "outside_customer_service_window",
  "marketing_opted_out",
  "opted_out",
  "no_customer_message",
]);
function policyHoldDelaySeconds(code) {
  if (code === "zero_cost_previous_send_unreconciled" ||
      code === "zero_cost_database_unavailable" ||
      code === "policy_state_unavailable") return 180;
  return 600;
}
async function deferPolicyCandidate(candidate, stepIndex, code) {
  return policyHoldRepo.defer({
    contactId: candidate.contact_id,
    triggerMessageId: candidate.trigger_message_id,
    stepIndex,
    reason: code,
    delaySeconds: policyHoldDelaySeconds(code),
  });
}

async function sendCandidate(candidate) {
  // Before a follow-up is claimed, verify its persisted business sender.
  // A disabled/unconfigured second number must not consume a Neutro billing
  // reservation or follow-up slot through a bare scheduler candidate.
  if (candidate?.channel === "whatsapp") {
    const senderGate = await require("./whatsappSenderDispatchGuard")
      .checkWhatsAppDispatchContact({
        id: candidate.contact_id, channel: "whatsapp",
        whatsapp_number: candidate.whatsapp_number,
      });
    if (senderGate) return;
  }
  // Read the live settings again for every candidate. A staff member may
  // pause the tool or make its criteria stricter while a sweep is running.
  const settings = getActiveSettings();
  if (!settings) return;

  // Treat the latest lead's verified Meta creative as the advertisement
  // evidence. A guessed CRM treatment must never select one of two advertised
  // services until the customer names that treatment.
  const adFollowUpPolicy = resolveAdFollowUpTreatment({
    adSource:candidate.ad_followup_source,
    headline:candidate.ad_followup_headline,body:candidate.ad_followup_body,
    customerTexts:candidate.recent_service_messages,
    services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,
  });
  if (adFollowUpPolicy) {
    candidate={...candidate,adFollowUpPolicy,
      treatment_interest:adFollowUpPolicy.treatment || null};
  }
  const stepIndex = Number(candidate.next_follow_up_step) || 1;
  const step = settings.steps[stepIndex - 1];
  if (!step) return;

  const rm68FollowUp = campaignFollowUp({ candidate });
  if (rm68FollowUp?.expired || rm68FollowUp?.stop) {
    // End only this expired ad's follow-up sequence; avoid repeatedly
    // attempting to send an obsolete offer after 6 December.
    const decision = normalizeFollowUpDecision({
      action: "stop_sequence",
      reason: rm68FollowUp.expired ? "neutro_rm68_campaign_expired" : "neutro_rm68_alternative_date_requested",
    });
    return Boolean(await followUpRepo.recordAiDecisionIfStillEligible({
      contactId: candidate.contact_id,
      triggerMessageId: candidate.trigger_message_id,
      stepIndex,
      action: decision.action,
      reason: decision.reason,
      topic: rm68FollowUp.expired ? "expired_rm68_event" : "rm68_alternative_date",
      delayMinutes: step.delayMinutes,
      previousDelayMinutes:
        stepIndex > 1 ? settings.steps[stepIndex - 2].delayMinutes : 0,
      timingMode: step.timingMode,
      beforeWindowExpiryMinutes: step.beforeWindowExpiryMinutes,
      quietHours: settings.quietHours,
      triggerMode: settings.triggerMode,
      activatedAt: settings.activatedAt,
    }));
  }

  // Respect an explicit request for a local alternative outside PJ. Persist
  // a terminal sequence stop before any Meta send, AI generation or billing
  // preflight. A city mention alone is not a stop; a fresh customer conversation
  // may start a new eligible follow-up cycle normally.
  if (customerRequestsNearbyAlternative(candidate)) {
    const decision = normalizeFollowUpDecision({
      action: "stop_sequence",
      reason: "customer_requested_nearby_provider_outside_pj",
    });
    const stopped = await followUpRepo.recordAiDecisionIfStillEligible({
      contactId: candidate.contact_id,
      triggerMessageId: candidate.trigger_message_id,
      stepIndex,
      action: decision.action,
      reason: decision.reason,
      topic: "explicit_out_of_area_preference",
      delayMinutes: step.delayMinutes,
      previousDelayMinutes:
        stepIndex > 1 ? settings.steps[stepIndex - 2].delayMinutes : 0,
      timingMode: step.timingMode,
      beforeWindowExpiryMinutes: step.beforeWindowExpiryMinutes,
      quietHours: settings.quietHours,
      triggerMode: settings.triggerMode,
      activatedAt: settings.activatedAt,
    });
    return Boolean(stopped);
  }

  // Do not send generic sales material over a demonstrably unanswered
  // current promotion request. Keep the bounded context read restricted to
  // contacts with recent commercial/callback evidence. The existing atomic
  // decision write rechecks the anchor and staff/customer races.
  if (isNeutroBusiness(clinicConfig) && clinicConfig.aiPricingOfferEnquiriesEnabled===true &&
      (candidate.recent_service_messages||[]).some(value=>
        isGenericCurrentPromotionQuestion(value)||isUnansweredOfferCallback(value))) {
    const openContext=await followUpRepo.getAiFollowUpContext({contactId:candidate.contact_id});
    const unresolved=unresolvedOfferForFollowUp(openContext?.messages);
    if(unresolved){
      const recorded=await followUpRepo.recordAiDecisionIfStillEligible({
        contactId:candidate.contact_id,triggerMessageId:candidate.trigger_message_id,
        stepIndex,action:"human_review",reason:"Customer's current promotion question is still unanswered.",
        topic:"unresolved_current_promotion_enquiry",delayMinutes:step.delayMinutes,
        previousDelayMinutes:stepIndex>1?settings.steps[stepIndex-2].delayMinutes:0,
        timingMode:step.timingMode,beforeWindowExpiryMinutes:step.beforeWindowExpiryMinutes,
        quietHours:settings.quietHours,triggerMode:settings.triggerMode,activatedAt:settings.activatedAt,
      });
      if(recorded && Number.isSafeInteger(Number(unresolved.id)) && Number(unresolved.id)>0)
        await contactsRepo.setAiReviewAttention(candidate.contact_id,unresolved.id,
          String(unresolved.content||"Unanswered promotion enquiry").slice(0,350),"information",{unansweredOnly:true});
      return Boolean(recorded);
    }
  }

  // A sweep can begin just before quiet hours start. Re-check before claiming
  // so we never create an outbound row that should simply wait until morning.
  if (quietHoursStatus(new Date(), settings.quietHours).active) return;

  // Don't spend AI tokens or create a failed Inbox message when the strict
  // free-only gate cannot yet authorize this contact. The hold is reversible,
  // expires into a bounded later check and does not consume a follow-up step.
  // With the explicit 24-hour opt-in, the final DB-backed sender authorizes
  // the ordinary service window instead.
  if (candidate.channel === "whatsapp" && whatsappZeroCostGuard.enabled() &&
      !whatsappZeroCostGuard.allow24hAutoFollowUps()) {
    const eligible = await whatsappZeroCostGuard.preflightFreeform(candidate.whatsapp_number, { contactId: candidate.contact_id });
    if (!eligible.allowed) {
      const retryAt = await deferPolicyCandidate(candidate, stepIndex,
        POSTPONABLE_POLICY_CODES.has(eligible.code)
          ? eligible.code : "zero_cost_preflight_unavailable");
      return Boolean(retryAt);
    }
  }

  // Only the customer can establish a preferred language. An outbound
  // follow-up anchor may have been written by staff or an older AI reply in
  // another language. Use that anchor only when customer history provides no
  // meaningful language evidence.
  const language = detectConversationLanguage(
    candidate.recent_inbound_messages || [], null, candidate.reply_language_preference
  ) || detectConversationLanguage([candidate.trigger_message_content], "en");
  const fallbackSelection = messageForCandidate(
    step,
    candidate,
    language,
    stepIndex
  );
  // Do not let a campaign-specific offer overwrite a staff clinical caution.
  if (fallbackSelection.unsafeFollowUpTopic && rm68FollowUp) return;
  let followUpMessage = rm68FollowUp?.message || fallbackSelection.message;
  let targetedService = rm68FollowUp ? null : fallbackSelection.targetedService;
  let targetedMediaService = fallbackSelection.targetedMediaService || null;
  let selectedImageUrl = fallbackSelection.selectedImageUrl || "";
  let selectedVideoKey = fallbackSelection.selectedVideoKey || "";
  let selectedVideoFilename =
    fallbackSelection.selectedVideoFilename || "";
  const selectedVoice = fallbackSelection.selectedVoiceNote || null;
  let promotionFollowUp = fallbackSelection.promotionFollowUp === true;
  let promotionPackageName = fallbackSelection.promotionPackageName || null;
  let promotionFollowUpImageUrl =
    fallbackSelection.promotionFollowUpImageUrl || "";
  const promotionPackageSelection =
    fallbackSelection.promotionPackageSelection || null;

  let followUpMessageMode = "fixed";
  let acceptedAiFollowUpText = null;
  let aiGenerationUnavailable = false;
  let aiLeaseToken = null;
  let appointmentConversation = [];
  const needsAiWork =
    !rm68FollowUp &&
    !fallbackSelection.unsafeFollowUpTopic &&
    !candidate.adFollowUpPolicy?.ambiguous &&
    (Boolean(promotionPackageSelection) ||
     (step.messageMode === "ai" && !promotionFollowUp));

  if (needsAiWork) {
    aiLeaseToken = randomUUID();
    const lease = await followUpAiLeaseRepo.claimIfStillEligible({
      contactId: candidate.contact_id,
      triggerMessageId: candidate.trigger_message_id,
      stepIndex,
      leaseToken: aiLeaseToken,
      delayMinutes: step.delayMinutes,
      previousDelayMinutes:
        stepIndex > 1 ? settings.steps[stepIndex - 2].delayMinutes : 0,
      timingMode: step.timingMode,
      beforeWindowExpiryMinutes: step.beforeWindowExpiryMinutes,
      quietHours: settings.quietHours,
      triggerMode: settings.triggerMode,
      activatedAt: settings.activatedAt,
    });
    if (!lease) return;

    let aiContext = null;
    try {
      aiContext = await followUpRepo.getAiFollowUpContext({
        contactId: candidate.contact_id,
      });
      appointmentConversation=aiContext?.messages||[];
    } catch (err) {
      console.error(
        `AI follow-up context load failed for contact ${candidate.contact_id}; using reviewed fallback:`,
        err
      );
    }

    const packagePromotionContextAllowed =
      Boolean(promotionPackageSelection) &&
      Boolean(aiContext) &&
      (
        promotionPackageSelection.requiresRecentPromotionEnquiry !== true ||
        currentSessionHasPromotionEnquiry(
          aiContext.messages,
          candidate.trigger_message_id,
          promotionPackageSelection.serviceName
        )
      );

    if (packagePromotionContextAllowed) {
      try {
        const selectedPackageName =
          await followUpAiService.selectPromotionPackageForFollowUp({
            conversation: aiContext.messages,
            triggerMessageId: candidate.trigger_message_id,
            serviceName: promotionPackageSelection.serviceName,
            packages: promotionPackageSelection.packages,
            channel: candidate.channel || "whatsapp",
            contactId: candidate.contact_id,
            leadId: aiContext.lead?.id || null,
          });

        if (selectedPackageName) {
          const selectedKey = normalizedServiceName(selectedPackageName);
          const selectedPackages = promotionPackageSelection.packages.filter(
            (item) => normalizedServiceName(item?.name) === selectedKey
          );
          const selectedPackage =
            selectedPackages.length === 1 ? selectedPackages[0] : null;

          const selectedFollowUp = localizedPromotionFollowUp(
            selectedPackage,
            language
          );
          if (selectedFollowUp) {
            // AI chooses only the package key. Customer-facing promo wording is
            // always copied verbatim from trusted config and is never generated.
            followUpMessage = selectedFollowUp;
            targetedService = promotionPackageSelection.serviceName;
            promotionPackageName = selectedPackage.name;
            promotionFollowUpImageUrl = String(
              selectedPackage.followUpImageUrl || ""
            ).trim();
            promotionFollowUp = true;
          }
        }
      } catch (err) {
        // Package selection is optional intelligence. Any provider/JSON failure
        // falls back to the normal step rather than sending multiple offers.
        console.error(
          `AI package selection failed for contact ${candidate.contact_id}; using normal follow-up fallback:`,
          err
        );
      }
    }

    // Configured promotion copy remains exact. AI still reviews an AI-mode
    // targeted-media follow-up so skip/human-review safety decisions remain
    // active, but a send decision must not rewrite the configured caption that
    // was authored together with the service image/video.
    if (step.messageMode === "ai" && !promotionFollowUp) {
      if (!aiContext) {
        aiGenerationUnavailable = true;
        followUpMessageMode = "ai_fallback";
      } else {
        try {
          const mediaTreatment = targetedMediaService ||
            followUpAiService.configuredVideoTreatment(selectedVideoKey);
          const rawDecision = await followUpAiService.generatePersonalizedFollowUp({
            conversation: aiContext.messages,
            triggerMessageId: candidate.trigger_message_id,
            stepNumber: stepIndex,
            treatmentInterest:
              fallbackSelection.staffDiscussedFollowupTopic ||
              aiContext.lead?.treatment_interest || candidate.treatment_interest,
            verifiedTreatment: fallbackSelection.staffDiscussedFollowupTopic || null,
            staffDiscussedTreatment: Boolean(fallbackSelection.staffDiscussedFollowupTopic),
            mediaTreatment,
            mediaAttached: Boolean(selectedVideoKey || selectedImageUrl || selectedVoice),
            stageName: aiContext.lead?.stage_name,
            branchName: aiContext.lead?.branch_name,
            appointmentStatus: aiContext.lead?.appointment_status,
            instruction: step.aiInstruction,
            channel: candidate.channel || "whatsapp",
            contactId: candidate.contact_id,
            leadId: aiContext.lead?.id || null,
          });

          const aiDecision = followUpAiService.validateFollowUpMediaDecision(rawDecision, mediaTreatment);
          if (aiDecision.action !== "send") {
            const suppressStaffPromotionReview =
              aiDecision.action === "human_review" &&
              followUpAiService.shouldSuppressStaffPromotionHumanReview({
                conversation: aiContext.messages,
                triggerMessageId: candidate.trigger_message_id,
                decision: aiDecision,
              });

            if (suppressStaffPromotionReview) {
              // Staff already chose to send this ad-hoc offer. Do not persist a
              // false human-review decision just because the same offer was not
              // duplicated into Promotions. Fall back to the reviewed fixed
              // follow-up instead of trusting the model's empty review result.
              console.warn(
                `Suppressed promotion-config-only AI human review for staff-authored follow-up anchor ${candidate.trigger_message_id}.`
              );
              followUpMessageMode = "ai_fallback";
            } else {
              const persistedDecision = normalizeFollowUpDecision(aiDecision);
              let recorded = null;
              try {
                recorded = await followUpRepo.recordAiDecisionIfStillEligible({
                  contactId: candidate.contact_id,
                  triggerMessageId: candidate.trigger_message_id,
                  stepIndex,
                  action: persistedDecision.action,
                  reason: persistedDecision.reason,
                  topic: aiDecision.topic,
                  delayMinutes: step.delayMinutes,
                  previousDelayMinutes:
                    stepIndex > 1 ? settings.steps[stepIndex - 2].delayMinutes : 0,
                  timingMode: step.timingMode,
                  beforeWindowExpiryMinutes: step.beforeWindowExpiryMinutes,
                  quietHours: settings.quietHours,
                  triggerMode: settings.triggerMode,
                  activatedAt: settings.activatedAt,
                });
              } finally {
                await releaseAiGenerationLease({
                  contactId: candidate.contact_id,
                  triggerMessageId: candidate.trigger_message_id,
                  stepIndex,
                  leaseToken: aiLeaseToken,
                });
                aiLeaseToken = null;
              }

              // A customer or staff reply may have arrived while the model was
              // generating. In that case the old anchor is no longer eligible and
              // the decision is discarded instead of affecting the new conversation.
              if (!recorded) return;

              if (aiDecision.action === "human_review") {
                try {
                  await contactsRepo.setAttention(
                    candidate.contact_id,
                    true,
                    `AI follow-up requested human review: ${aiDecision.reason || "Staff should review this conversation before any follow-up."}`,
                    {adAttentionOnly:isNeutroBusiness(clinicConfig)&&
                      !((aiContext?.messages||[]).filter(m=>m.role==="user").slice(-1).some(m=>
                        require("../utils/aiReviewPolicy").hasClinicalMediaRisk(m.content)||
                        require("../utils/attentionTriggers").isActiveSafetyConcern(m.content)||
                        require("../utils/attentionTriggers").isExplicitStaffRequest(m.content)))}
                  );
                } catch (err) {
                  console.error(
                    `Failed to publish AI follow-up human review for contact ${candidate.contact_id}:`,
                    err
                  );
                }
              }
              return true; // A durable AI decision advanced this step.
            }
          } else if (targetedMediaService &&
              clinicConfig.automatedFollowUp?.videoAiCaptionsEnabled !== true) {
            // Preserve the original reviewed caption behavior for clinics
            // that have not opted in to AI-personalized video captions.
            followUpMessageMode = "fixed";
          } else {
            followUpMessage = aiDecision.message;
            acceptedAiFollowUpText = followUpMessage;
            followUpMessageMode = "ai_personalized";
          }
        } catch (err) {
          aiGenerationUnavailable = true;
          followUpMessageMode = "ai_fallback";
          console.error(
            `AI follow-up generation failed for contact ${candidate.contact_id}; using fixed fallback:`,
            err
          );
        }
      }
    }
  }

  // Provider/context outages are not a customer skip. Retain the existing
  // generation lease until its bounded expiry; recheck eligibility before retry.
  if(aiGenerationUnavailable && resolveAiReplyAuthorityMode(clinicConfig)!=="legacy" &&
    step.messageMode==="ai" && !rm68FollowUp && !promotionFollowUp)return;

  // AI generation can take several seconds. If quiet hours began meanwhile,
  // leave the conversation untouched so the normal worker wake can resume it
  // after the quiet window instead of creating an unsent claim.
  if (quietHoursStatus(new Date(), settings.quietHours).active) {
    if (aiLeaseToken) {
      await releaseAiGenerationLease({
        contactId: candidate.contact_id,
        triggerMessageId: candidate.trigger_message_id,
        stepIndex,
        leaseToken: aiLeaseToken,
      });
    }
    return;
  }

  // Guard every follow-up channel and mode just before durable reservation.
  // If configured media was paired with a price-bearing caption, omit the
  // attachment as well: an image itself might display an unasked amount.
  // Keep fixed/AI booking invitations aligned with the latest customer-provided
  // visit day. Never ask them to choose a different week when they already
  // proposed one; this does not confirm a slot or change promotion media.
  const safeFollowUp = rm68FollowUp
    ? { message: rm68FollowUp.message, suppressMedia: false }
    : enforceAssessmentFirstFollowUpCopy({
        message: followUpMessage, candidate, targetedService, language,
        staffDiscussedTreatment: fallbackSelection.staffDiscussedFollowupTopic,
      });
  if (safeFollowUp.suppressMedia) {
    console.info(`[Assessment-first] Suppressed unsolicited price in follow-up step ${stepIndex} contact ${candidate.contact_id}`);
  }
  followUpMessage = safeFollowUp.message;
  const originalHasPrice = safeFollowUp.suppressMedia;
  const beforeAppointmentContinuity=followUpMessage;
  if (stepIndex === 3) {
    // The assessment-first price correction can replace the entire message.
    // Apply continuity to the final text, without modifying RM68 campaign copy.
    if (!rm68FollowUp && !(followUpMessageMode==="ai_personalized"&&!safeFollowUp.suppressMedia&&resolveAiReplyAuthorityMode(clinicConfig)!=="legacy")) followUpMessage = adaptNeutroAppointmentInvitation({
      message: followUpMessage,
      customerTexts: [...(candidate.recent_inbound_messages || [])].reverse(),
      customerTimes:[...(candidate.recent_inbound_times||[])].reverse(),
      receivedAt:candidate.latest_inbound_created_at,
      conversation:appointmentConversation,
      language, businessConfig: clinicConfig,
      preserveNaturalReply:!safeFollowUp.suppressMedia&&followUpMessageMode==="ai_personalized"&&resolveAiReplyAuthorityMode(clinicConfig)!=="legacy",
    });
  }
  const appointmentRewritten=followUpMessage!==beforeAppointmentContinuity;
  const contact = contactForCandidate(candidate);
  const channel = contact.channel || "whatsapp";
  const isSocial = channel === "facebook" || channel === "instagram";
  // A promotion override replaces the normal step content. Use only the
  // matched promotion/package follow-up graphic; never fall back to the
  // generic step image because it may belong to a different offer.
  const selectedFollowUpImage = rm68FollowUp ? ""
    : promotionFollowUp ? promotionFollowUpImageUrl
    : selectedImageUrl;
  let effectiveImageUrl =
    originalHasPrice ||
    (clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true &&
      isConfiguredPromotionPriceGraphic(selectedFollowUpImage))
      ? "" : selectedFollowUpImage;
  let effectiveVideoKey =
    !rm68FollowUp && !originalHasPrice && !promotionFollowUp && selectedVideoKey ? selectedVideoKey : "";
  let effectiveVoice = !rm68FollowUp && !originalHasPrice && !promotionFollowUp &&
    ["whatsapp", "facebook", "instagram"].includes(channel) ? selectedVoice : null;
  // A voice recording is a stand-alone message, not a caption.
  // Validate its own speech rather than the independently generated fallback.
  if (effectiveVoice) {
    try {
      if (!(await verifiedVoiceDelivery(effectiveVoice, language, channel)) ||
          await previouslySentVideo({ database: pool, contactId: candidate.contact_id,
            mediaKey: isSocial ? effectiveVoice.previewKey : effectiveVoice.key })) {
        effectiveVoice = null;
      }
    } catch (error) {
      console.warn("[Follow-up voice] Cannot validate recording or duplicate status; using text:", error?.message);
      effectiveVoice = null;
    }
  }

  // An absent or unconfigured video must never be described as if it were
  // attached, even when an AI model or old fallback copy says otherwise.
  if (clinicConfig.automatedFollowUp?.videoAiCaptionsEnabled === true &&
      !effectiveVideoKey && !promotionFollowUp && !originalHasPrice &&
      stepIndex <= 2 &&
      /(?:这段影片|这支影片|看视频|看看视频|视频发给|跟你分享.*视频|watch (?:the|this) video|here(?:'s| is) (?:the|a) video|attached video|video ini|tonton video)/iu.test(followUpMessage)) {
    followUpMessage = textOnlyVideoFallback({
      language,
      serviceName: targetedMediaService || targetedService || candidate.treatment_interest,
      stepIndex,
    });
    followUpMessageMode = "fixed";
  }

  // Avoid sending a video that staff, an earlier follow-up or another
  // automated system has already shared. Preserve the helpful text instead.
  if (effectiveVideoKey &&
      clinicConfig.automatedFollowUp?.videoDuplicateProtectionEnabled === true) {
    try {
      if (await previouslySentVideo({ database: pool,
        contactId: candidate.contact_id, mediaKey: effectiveVideoKey })) {
        console.info(`[Follow-up video] duplicate media suppressed, contact ${candidate.contact_id}, step ${stepIndex}`);
        effectiveVideoKey = "";
        followUpMessage = textOnlyVideoFallback({
          language,
          serviceName: targetedMediaService || targetedService || candidate.treatment_interest,
          stepIndex,
        });
        followUpMessageMode = "fixed";
      }
    } catch (error) {
      // On database errors, never risk repeating the attachment.
      console.warn("[Follow-up video] duplicate lookup failed; sending text only:", error?.message);
      effectiveVideoKey = "";
      followUpMessage = textOnlyVideoFallback({
        language,
        serviceName: targetedMediaService || targetedService || candidate.treatment_interest,
        stepIndex,
      });
      followUpMessageMode = "fixed";
    }
  }
  // With social channels the caption text is delivered first and the video
  // is a separate optional message. Keep the text truthful if the media fails.
  if (effectiveVideoKey &&
      (contact.channel === "facebook" || contact.channel === "instagram") &&
      clinicConfig.automatedFollowUp?.videoAiCaptionsEnabled === true &&
      /(?:视频|影片|片段|发给你看|分享给你|video|clip|watch this|sent you|lihat video|tonton video)/iu.test(followUpMessage)) {
    followUpMessage = textOnlyVideoFallback({
      language,
      serviceName: targetedMediaService || targetedService || candidate.treatment_interest,
      stepIndex,
    });
    followUpMessageMode = "fixed";
  }

  // Check the FINAL selected text, after RM68/promotion/media fallback
  // overrides. Otherwise those late rewrites could bypass the first guard.
  // A corrected scheduling reply is text only; do not attach a now-mismatched
  // promotion graphic or an old media caption.
  if (clinicConfig.hours?.weekly) {
    const checked = guardAppointmentReply({
      hours: clinicConfig.hours, customerText: "",
      reply: followUpMessage, receivedAt: new Date(), now: new Date(),
      language,
    });
    if (checked.blocked && checked.reply !== followUpMessage) {
      followUpMessage = checked.reply;
      effectiveImageUrl = "";
      effectiveVideoKey = "";
      effectiveVoice = null;
      console.info("[Appointment hours] corrected final follow-up contact=" +
        candidate.contact_id + " reason=" + checked.issue?.status);
    }
  }

  const effectiveVideoFilename =
    selectedVideoFilename || "follow-up-video.mp4";

  // Keep the configured video as a single private R2 object. The saved
  // WhatsApp message references that key, so Inbox history and Retry use the
  // same bytes without copying them into each customer's folder.
  const durableVideoKey = !isSocial && effectiveVideoKey ? effectiveVideoKey : null;
  // A staff-approved recorded voice note cannot be rewritten. If its
  // transcript offers a closed/past time, send the already guarded text
  // instead of delivering contradictory appointment guidance by audio.
  if (effectiveVoice && clinicConfig.hours?.weekly) {
    const voiceCheck = guardAppointmentReply({
      hours: clinicConfig.hours,
      customerText: effectiveVoice.transcript,
      reply: effectiveVoice.transcript,
      receivedAt: new Date(), now: new Date(), language,
    });
    if (voiceCheck.blocked) {
      effectiveVoice = null;
      console.info("[Appointment hours] suppressed invalid voice invitation contact=" +
        candidate.contact_id + " reason=" + voiceCheck.issue?.status);
    }
  }
  let durableVoiceKey = effectiveVoice
    ? isSocial ? effectiveVoice.previewKey : effectiveVoice.key
    : null;
  // Every payload that can reach Meta must pass AFTER the last rewrite.
  // A social voice note may fall back to its caption only on a confirmed
  // pre-delivery audio rejection. Validate BOTH variants now so that path
  // cannot bypass the safety or unanswered-booking check.
  const outboundVariants = effectiveVoice
    ? [effectiveVoice.transcript, followUpMessage]
    : [followUpMessage];
  // The medical-copy heuristic applies to AI-written replies only. Fixed
  // steps, selected promotional copy and recorded voice are explicitly
  // configured by clinic staff; do not silently veto their exact wording.
  // Appointment repetition, consent, pricing, provider and delivery gates
  // still apply to every mode.
  const trustStaffCopy = clinicConfig.trustAdminConfiguredContent === true;
  const reviewClinicalCopy = (copy) =>
    !trustStaffCopy ||
    (followUpMessageMode === "ai_personalized" && copy === followUpMessage);
  // Trust staff-approved voice even when a different AI-generated text caption
  // is present; AI text must continue to pass clinical-copy scrutiny.
  // An optional AI reminder should be skipped, not rewritten into a sales
  // script. Preserve explicitly configured fixed media/promotion captions.
  const modelCopyReplaced = resolveAiReplyAuthorityMode(clinicConfig)!=="legacy" &&
    step.messageMode==="ai" && !rm68FollowUp && !promotionFollowUp &&
    (followUpMessageMode==="ai_fallback" || (acceptedAiFollowUpText!==null && acceptedAiFollowUpText!==followUpMessage));
  let copyViolation = modelCopyReplaced ? "ai_followup_wording_not_validated" : outboundVariants.some(copy =>
    reviewClinicalCopy(copy) &&
    followUpAiService.hasUnsafeClinicalFollowUpClaim(copy))
    ? "unsafe_clinical_promise" : null;
  if (!copyViolation && (appointmentRewritten || outboundVariants.some(copy =>
      followUpAiService.isSchedulingNudge(copy)))) {
    try {
      // A rewritten slot-check is still a reminder even without a question.
      // Reuse the loaded history; retain the existing bounded safety read
      // only for fixed-copy paths that already needed scheduling validation.
      const safetyContext = appointmentConversation.length
        ? {messages:appointmentConversation}
        : await followUpRepo.getAiFollowUpContext({
            contactId: candidate.contact_id,
          });
      for (const copy of outboundVariants) {
        copyViolation = followUpAiService.followUpCopyViolation(
          copy, safetyContext?.messages || [],
          { checkClinicalCopy: reviewClinicalCopy(copy) }
        );
        if (copyViolation) break;
      }
    } catch (err) {
      // Fail closed only for potential duplicate reminders if context cannot
      // be loaded. Do not block unrelated useful informational follow-ups.
      copyViolation = "recent_conversation_unavailable";
      console.warn("[Follow-up] Duplicate safety context unavailable:", err?.message);
    }
  }
  if (copyViolation) {
    // Skipping one repetitive or unsafe outbound COPY is not an opt-out:
    // persist a step-level skip so FU2/FU3 may still proceed if eligible.
    const copyDecision = normalizeFollowUpDecision({
      action: "skip", reason: copyViolation,
    });
    let recordedCopyDecision = null;
    try {
      recordedCopyDecision = await followUpRepo.recordAiDecisionIfStillEligible({
        contactId: candidate.contact_id,
        triggerMessageId: candidate.trigger_message_id,
        stepIndex, action: copyDecision.action, reason: copyDecision.reason,
        topic: "outbound_copy_guard",
        delayMinutes: step.delayMinutes,
        previousDelayMinutes: stepIndex > 1
          ? settings.steps[stepIndex - 2].delayMinutes : 0,
        timingMode: step.timingMode,
        beforeWindowExpiryMinutes: step.beforeWindowExpiryMinutes,
        quietHours: settings.quietHours,
        triggerMode: settings.triggerMode,
        activatedAt: settings.activatedAt,
      });
    } finally {
      if (aiLeaseToken) {
        await releaseAiGenerationLease({
          contactId: candidate.contact_id,
          triggerMessageId: candidate.trigger_message_id,
          stepIndex, leaseToken: aiLeaseToken,
        });
        aiLeaseToken = null;
      }
    }
    console.info("[Follow-up] Skipped unsafe/repeated copy: " + copyViolation +
      " contact=" + candidate.contact_id + " step=" + stepIndex);
    return Boolean(recordedCopyDecision);
  }

  // Only the transcript of the actual selected recording belongs to a voice
  // message. Never store an AI-generated text reply as if it was delivered.
  const storedContent = effectiveVoice
    ? `🎤 [Automated voice note, ${language}; transcript] ${effectiveVoice.transcript}`
    : followUpMessage;

  // Audio is one tracked outbound message on all channels. Social image/video
  // follow-ups keep their separate media-companion behavior unchanged.
  let saved;
  try {
    saved = await followUpRepo.saveIfStillEligible({
      contactId: candidate.contact_id,
      triggerMessageId: candidate.trigger_message_id,
      content: storedContent,
      mediaUrl: !isSocial && effectiveImageUrl && !effectiveVoice ? effectiveImageUrl : null,
      mediaKey: durableVoiceKey || durableVideoKey,
      mediaMimeType: durableVoiceKey
        ? isSocial ? "audio/mpeg" : "audio/ogg"
        : durableVideoKey ? "video/mp4" : null,
      stepIndex,
      targetedService:
        followUpMessageMode === "ai_personalized"
          ? targetedMediaService
          : targetedService,
      messageMode: effectiveVoice ? "fixed" : followUpMessageMode,
      delayMinutes: step.delayMinutes,
      previousDelayMinutes:
        stepIndex > 1 ? settings.steps[stepIndex - 2].delayMinutes : 0,
      timingMode: step.timingMode,
      beforeWindowExpiryMinutes: step.beforeWindowExpiryMinutes,
      quietHours: settings.quietHours,
      triggerMode: settings.triggerMode,
      activatedAt: settings.activatedAt,
    });
  } finally {
    if (aiLeaseToken) {
      await releaseAiGenerationLease({
        contactId: candidate.contact_id,
        triggerMessageId: candidate.trigger_message_id,
        stepIndex,
        leaseToken: aiLeaseToken,
      });
      aiLeaseToken = null;
    }
  }

  // The customer may have replied since the candidate query, or another
  // server instance may already have claimed this exact trigger.
  if (!saved) return;

  publishConversationChange(saved, "message");

  const rejectedError = isSocial && durableVoiceKey
    ? `${channelMessaging.labelForChannel(channel)} did not confirm the automated voice note. Review Meta delivery and the reply window before creating a new staff recording; do not retry the automated voice directly.`
    : rejectedFollowUpError(channel);

  const finalPreSendCheck = async () => {
    const liveSettings = getActiveSettings();
    const liveStep = liveSettings?.steps?.[stepIndex - 1];
    if (
      !liveSettings ||
      !liveStep ||
      liveSettings.activatedAt !== settings.activatedAt ||
      liveSettings.triggerMode !== settings.triggerMode ||
      JSON.stringify(liveStep) !== JSON.stringify(step) ||
      quietHoursStatus(new Date(), liveSettings.quietHours).active ||
      (promotionFollowUp &&
        !activePromotionFollowUpStillConfigured(
          targetedService,
          followUpMessage,
          promotionPackageName,
          promotionFollowUpImageUrl
        ))
    ) {
      return false;
    }

    const eligible = await followUpRepo.isClaimStillEligible({
      messageId: saved.id,
      contactId: candidate.contact_id,
    });
    if (!eligible) return false;
    if (durableVoiceKey) {
      try {
        if (!(await verifiedVoiceDelivery(effectiveVoice, language, channel)) ||
            await previouslySentVideo({ database: pool,
              contactId: candidate.contact_id, mediaKey: durableVoiceKey,
              excludeMessageId: saved.id })) return false;
      } catch (error) {
        console.warn("[Follow-up voice] Final verification unavailable:", error?.message);
        return false;
      }
    }
    if (durableVideoKey &&
        clinicConfig.automatedFollowUp?.videoDuplicateProtectionEnabled === true) {
      // A different worker/manual reply may have sent the same video after
      // the initial check. Fail closed before a provider request is made.
      try {
        if (await previouslySentVideo({ database: pool,
          contactId: candidate.contact_id, mediaKey: durableVideoKey,
          excludeMessageId: saved.id })) return false;
      } catch (error) {
        console.warn("[Follow-up video] final duplicate check failed:", error?.message);
        return false;
      }
    }
    return true;
  };

  let sendResult;
  try {
    if (isSocial) {
      // Exactly one provider message: an audio attachment when available,
      // otherwise the existing text fallback. Persist the provider alias as
      // soon as Meta accepts the send to reconcile uncertain outcomes.
      const providerRecorder = messagesRepo.socialProviderAliasRecorder(saved.id, channel);
      const socialOptions = {
        purpose: "marketing",
        preSendCheck: finalPreSendCheck,
        currentMessageId: saved.id,
        autoFollowUp: true,
        ...(providerRecorder ? { onProviderMessageId: providerRecorder } : {}),
      };
      sendResult = effectiveVoice
        ? await sendConfiguredVoiceFollowUp(contact, effectiveVoice, language, socialOptions)
        : await channelMessaging.sendText(contact, followUpMessage, socialOptions);
    } else {
      const policyOptions = {
        purpose: "marketing",
        preSendCheck: finalPreSendCheck,
        currentMessageId: saved.id,
        autoFollowUp: true,
      };
      sendResult = effectiveVoice
        ? await sendConfiguredVoiceFollowUp(contact, effectiveVoice, language, policyOptions)
        : effectiveVideoKey
        ? await channelMessaging.sendVideoByStoredKey(
            contact,
            durableVideoKey,
            followUpMessage,
            effectiveVideoFilename,
            policyOptions
          )
        : effectiveImageUrl
          ? await channelMessaging.sendImageByUrl(
              contact,
              effectiveImageUrl,
              followUpMessage,
              policyOptions
            )
          : await channelMessaging.sendText(
              contact,
              followUpMessage,
              policyOptions
            );
    }
  } catch (err) {
    console.error("Automated follow-up send failed:", err);
    sendResult = { success: false, wamid: null, externalMessageId: null };
  }

  // Only a definitive pre-delivery audio rejection can use text fallback.
  // A timeout, 5xx or missing provider ID is UNCERTAIN and must never cause
  // a second customer-facing message automatically.
  if (isSocial && durableVoiceKey &&
      sendResult?.audioNotDelivered === true &&
      sendResult?.unknown !== true && sendResult?.ambiguous !== true) {
    try {
      const updated = await followUpRepo.replaceUnsentSocialVoiceWithText({
        contactId: candidate.contact_id,
        messageId: saved.id,
        content: followUpMessage,
        messageMode: followUpMessageMode,
      });
      if (updated) {
        saved = updated;
        durableVoiceKey = null;
        effectiveVoice = null;
        publishConversationChange(saved, "message");
        const recorder = messagesRepo.socialProviderAliasRecorder(saved.id, channel);
        sendResult = await channelMessaging.sendText(contact, followUpMessage, {
          purpose: "marketing",
          preSendCheck: finalPreSendCheck,
          currentMessageId: saved.id,
          autoFollowUp: true,
          // Only this safely converted audio claim uses bounded Meta text
          // delivery and unknown-on-timeout semantics.
          voiceFollowUpTextFallback: true,
          ...(recorder ? { onProviderMessageId: recorder } : {}),
        });
      }
    } catch (error) {
      // Keep the original claimed audio unsent. Never send text unless the
      // durable row was successfully changed to match the actual payload.
      console.error("[Follow-up social voice] Safe text fallback failed:", error);
      sendResult = { success: false, error: "Audio was rejected and the safe text fallback could not be completed. Staff review required." };
    }
  }

  // These specific policy rejections occur BEFORE Meta receives anything.
  // Delete only a provably unsent claim, then defer without a misleading
  // delivery-failure alert. Never discard an ambiguous/previously attempted
  // service reply: its provider status might be unknown.
  if (channel === "whatsapp" && sendResult?.policyBlocked === true &&
      POSTPONABLE_POLICY_CODES.has(sendResult?.policyCode)) {
    const discarded = await followUpRepo.discardUnsentClaim({
      messageId: saved.id, contactId: candidate.contact_id,
    });
    if (discarded) {
      const retryAt = await deferPolicyCandidate(candidate,stepIndex,sendResult.policyCode);
      publishConversationChange(discarded, "message_cancelled");
      return Boolean(retryAt);
    }
  }

  // A failed final database verification happens before any provider call.
  // It is safe to discard the unsent claim and retry eligibility on a later sweep.
  if (sendResult?.cancelled) {
    const discarded = await followUpRepo.discardUnsentClaim({
      messageId: saved.id,
      contactId: candidate.contact_id,
    });
    if (discarded) publishConversationChange(discarded, "message_cancelled");
    return false;
  }

  const uncertainSend =
    sendResult?.ambiguous === true || sendResult?.unknown === true ||
    (channel === "whatsapp" && sendResult?.policyCode === "zero_cost_service_reply_already_attempted");
  const deliveryError = uncertainSend
    ? (sendResult?.error || `${channelMessaging.labelForChannel(channel)} delivery is unconfirmed; check Meta before any manual resend.`)
    : deliveryErrorFor(channel, sendResult, rejectedError);
  let finalMessage = saved;
  if (sendResult?.wamid) {
    // WhatsApp keeps using its asynchronous WAMID delivery-status pipeline.
    finalMessage =
      (await messagesRepo.setWhatsappMessageId(saved.id, sendResult.wamid)) || saved;
  } else if (!sendResult?.success) {
    finalMessage =
      (await messagesRepo.setDeliveryStatusById(
        saved.id,
        uncertainSend ? "unknown" : "failed",
        deliveryError
      )) || saved;
  } else if (isSocial) {
    // Keep Meta's provider id for echo dedupe without entering WhatsApp's
    // asynchronous delivery-status pipeline.
    finalMessage = sendResult.externalMessageId
      ? (await messagesRepo.setSocialProviderMessageId(
          saved.id,
          `${channel}:${sendResult.externalMessageId}`,
          "sent"
        )) || saved
      : (await messagesRepo.setDeliveryStatusById(saved.id, "sent", null)) || saved;
  }

  publishConversationChange(finalMessage, "delivery_status");

  if (!sendResult?.success) {
    await contactsRepo.setDeliveryAttention(
      candidate.contact_id,
      `${uncertainSend ? "Delivery unconfirmed" : "Delivery failed"}: Automated follow-up #${saved.id} (step ${stepIndex}, ${durableVoiceKey ? "voice" : durableVideoKey ? "video" : effectiveImageUrl ? "image" : "text"}): ${deliveryError}`,
      saved.id
    );
    return true; // Delivery outcome is durably retained for staff review.

  }

  // Clear any prior temporary hold only AFTER provider acceptance.
  if (channel === "whatsapp" && candidate.policy_retry_at) {
    policyHoldRepo.clear({
      contactId: candidate.contact_id,
      triggerMessageId: candidate.trigger_message_id,
      stepIndex,
    }).catch(err => console.warn("[Follow-up] Could not clear policy hold:",err.message));
  }

  // The successful text/WhatsApp follow-up is enough to move a new lead to
  // Contacted. Optional social image delivery is tracked independently below.
  await markContacted(candidate.contact_id);

  if (isSocial && effectiveVideoKey) {
    await sendSocialVideoCompanion(
      contact,
      candidate.contact_id,
      saved.id,
      effectiveVideoKey,
      effectiveVideoFilename,
      settings.quietHours
    );
  } else if (isSocial && effectiveImageUrl) {
    await sendSocialImageCompanion(
      contact,
      candidate.contact_id,
      saved.id,
      effectiveImageUrl,
      settings.quietHours
    );
  }
  return true; // Provider-accepted follow-up is recorded.
}

async function recoverInterruptedFollowUps() {
  const recovered = await followUpRepo.markStaleClaimsUnconfirmed({
    olderThanMinutes: STALE_CLAIM_GRACE_MINUTES,
    limit: FOLLOW_UP_BATCH_SIZE,
  });

  for (const message of recovered) {
    publishConversationChange(message, "delivery_status");
    try {
      await contactsRepo.setDeliveryAttention(
        message.contact_id,
        `Delivery unconfirmed: ${message.delivery_error}`,
        message.id
      );
    } catch (err) {
      console.error(
        `Failed to flag interrupted automated follow-up ${message.id} for attention:`,
        err
      );
    }
  }
  return recovered.length;
}

// Contact-scoped events need only that contact's stale-claim deadline.
// createContactScopedWorker retains the earliest previous global deadline;
// startup, scheduled recovery, unknown events and failures still sweep all.
async function nextInterruptedRecoveryAt(contactIds) {
  if (typeof followUpRepo.getNextStaleClaimDueAt !== "function") return null;
  return followUpRepo.getNextStaleClaimDueAt({
    olderThanMinutes: STALE_CLAIM_GRACE_MINUTES,
    ...(contactIds === undefined ? {} : { contactIds }),
  });
}

async function runAutomatedFollowUps({ now = new Date(), contactIds } = {}) {
  if (sweepRunning) {
    return {
      enabled: Boolean(getActiveSettings()),
      candidateCount: 0,
      recoveredCount: 0,
      nextDueAt: null,
      nextRecoveryAt: null,
    };
  }

  sweepRunning = true;
  try {
    // Recovery is independent of the current tool setting. A staff member
    // may disable the tool after a restart, but an already-claimed message
    // must still become visible and retryable in the Inbox.
    const recoveredCount = contactIds === undefined ? await recoverInterruptedFollowUps() : 0;

    const settings = getActiveSettings();
    if (!settings) {
      return {
        enabled: false,
        candidateCount: 0,
        recoveredCount,
        nextDueAt: null,
        nextRecoveryAt: await nextInterruptedRecoveryAt(contactIds),
      };
    }

    const quiet = quietHoursStatus(now, settings.quietHours);
    if (quiet.active) {
      return {
        enabled: true,
        candidateCount: 0,
        recoveredCount,
        nextDueAt: quiet.endsAt,
        nextRecoveryAt: await nextInterruptedRecoveryAt(contactIds),
      };
    }

    // The ordinary worker handles primary WhatsApp and social channels only.
    // A secondary-only contact event still needs the independent pricing,
    // consent and stale-claim lanes below. Never narrow those lanes, nor the
    // timer's global recovery/actual due sweeps. The persisted sender proof is
    // fresh for this run only; it cannot authorize a send or change a timer.
    let ordinaryContactIds = contactIds;
    if (Array.isArray(contactIds) && contactIds.length &&
        followUpRepo.primaryDiscoveryScopeEnabled()) {
      recordPrimaryDiscoveryDecision("scope_probe");
      try {
        const scope = await followUpRepo.getOrdinaryFollowUpContactScope(contactIds);
        const original = new Set(contactIds.map(Number));
        if (!Array.isArray(scope) || scope.some(id => !original.has(id))) {
          throw new Error("Ordinary follow-up scope incomplete.");
        }
        ordinaryContactIds = scope;
        recordPrimaryDiscoveryDecision(scope.length === 0 ? "secondary_only_skipped"
          : scope.length < original.size ? "mixed_scope_narrowed" : "scope_unchanged");
      } catch {
        // Missing/uncertain proof must not postpone an ordinary follow-up.
        recordPrimaryDiscoveryDecision("scope_fallback");
      }
    }
    const skipOrdinaryDiscovery = Array.isArray(ordinaryContactIds) && ordinaryContactIds.length === 0;
    if (!skipOrdinaryDiscovery) recordPrimaryDiscoveryDecision(contactIds === undefined ? "global_scan" : "scoped_scan");
    const candidates = skipOrdinaryDiscovery ? [] : await followUpRepo.findCandidates({
      contactIds: ordinaryContactIds,
      delayMinutes: settings.steps.map((step) => step.delayMinutes),
      timingModes: settings.steps.map((step) => step.timingMode),
      beforeWindowExpiryMinutes: settings.steps.map(
        (step) => step.beforeWindowExpiryMinutes
      ),
      quietHours: settings.quietHours,
      triggerMode: settings.triggerMode,
      activatedAt: settings.activatedAt,
      limit: FOLLOW_UP_BATCH_SIZE,
    });

    let progressedCount = 0;
    for (const candidate of candidates) {
      try {
        if (await sendCandidate(candidate) === true) progressedCount += 1;
      } catch (err) {
        console.error(
          `Failed to process automated follow-up for contact ${candidate.contact_id}:`,
          err
        );
      }
    }

    const pricingNextDueAt = await pricingReminderService.runPricingReminders(settings, now, {contactIds});
    // Service follow-ups retain priority. Process standalone pricing before
    // the optional consent prompt so the latter cannot take a due price slot.
    const pricingPriorityContacts=whatsappConsentPromptService.finalConsentPromptEnabled(settings)
      ? new Set() : undefined;
    const standalonePricingNextDueAt = await standalonePricingReminderService
      .runOnce(now, {contactIds,pricingPriorityContacts}).catch(error => {
        console.error("[Standalone pricing] Isolated scheduler failed:", error);
        // A failed lane cannot establish its next due time. Keep a full retry
        // even when this was the only contact with outstanding pricing work.
        return new Date(Date.now() + FOLLOW_UP_CHECK_INTERVAL_MS).toISOString();
      });

    const consentNextDueAt = await whatsappConsentPromptService.runFinalConsentPrompts(settings, now, {contactIds,pricingPriorityContacts});

    const liveSettings = getActiveSettings();
    const nextDueAt = liveSettings && !skipOrdinaryDiscovery && typeof followUpRepo.getNextCandidateDueAt === "function"
      ? await followUpRepo.getNextCandidateDueAt({
          contactIds: ordinaryContactIds,
          delayMinutes: liveSettings.steps.map((step) => step.delayMinutes),
          timingModes: liveSettings.steps.map((step) => step.timingMode),
          beforeWindowExpiryMinutes: liveSettings.steps.map(
            (step) => step.beforeWindowExpiryMinutes
          ),
          quietHours: liveSettings.quietHours,
          triggerMode: liveSettings.triggerMode,
          activatedAt: liveSettings.activatedAt,
        })
      : null;
    const nextRecoveryAt = await nextInterruptedRecoveryAt(contactIds);

    return {
      enabled: Boolean(liveSettings),
      candidateCount: candidates.length,
      progressedCount,
      recoveredCount,
      nextDueAt: (() => {
        const times = [nextDueAt, pricingNextDueAt, standalonePricingNextDueAt, consentNextDueAt]
          .filter(Boolean)
          .map((value) => new Date(value).getTime())
          .filter(Number.isFinite);
        return times.length ? new Date(Math.min(...times)).toISOString() : null;
      })(),
      nextRecoveryAt,
    };
  } catch (err) {
    console.error("Automated follow-up sweep failed:", err);
    throw err;
  } finally {
    sweepRunning = false;
  }
}

// A due-time hint is not a guarantee that an outbound follow-up can proceed.
// A permanently overdue hint must not run expensive DB sweeps every second.
const OVERDUE_IDLE_RECHECK_MS = 60 * 1000;
const OVERDUE_ACTIVE_RECHECK_MS = 10 * 1000;

function delayUntilNextFollowUp(result, nowMs = Date.now()) {
  const times = [
    result?.enabled ? result.nextDueAt : null,
    result?.nextRecoveryAt,
  ].filter(Boolean);
  if (!times.length) return null;

  const timestamps = times.map(value => Date.parse(value));
  if (timestamps.some(value => !Number.isFinite(value))) return FOLLOW_UP_CHECK_INTERVAL_MS;

  // Finding a candidate is not progress: sender guards, expired windows and
  // concurrent claims can decline it without changing the database.
  const hasActionableWork = Number(result?.progressedCount || 0) > 0
    || Number(result?.recoveredCount || 0) > 0;
  const overdueDelay = timestamps.some(value => value <= nowMs)
    ? (hasActionableWork ? OVERDUE_ACTIVE_RECHECK_MS : OVERDUE_IDLE_RECHECK_MS)
    : Infinity;
  const upcomingDelays = timestamps
    .filter(value => value > nowMs)
    .map(value => Math.max(1000, value - nowMs));

  // A genuinely new due time wins over the backoff. Conversation/pipeline
  // events still wake the worker immediately through wakeAutomatedFollowUps(0).
  return Math.min(overdueDelay, ...upcomingDelays);
}

function wakeAutomatedFollowUps(delayMs = 0) {
  return followUpTimer?.wake(delayMs) || false;
}

function startAutomatedFollowUps() {
  if (followUpTimer && !followUpTimer.state().stopped) {
    return () => followUpTimer.stop();
  }

  followUpTimer = createContactScopedWorker({
    run: runAutomatedFollowUps,
    contactWakeDelayMs: FOLLOW_UP_CONTACT_WAKE_BATCH_MS,
    delayForResult: delayUntilNextFollowUp,
    errorRetryDelayMs: FOLLOW_UP_CHECK_INTERVAL_MS,
    label: "Automated follow-up worker",
  });
  return followUpTimer.start();
}

// Fold closely spaced committed events into one bounded 250ms wake while
// retaining every affected contact. Unknown/global changes wake immediately.
// The worker preserves any earlier global due or recovery time.
function wakeForRealtimeStateChange(payload) {
  return followUpTimer?.wakeContact(payload?.contactId) || false;
}

// Real messages, mode/attention changes and delivery status still re-evaluate
// promptly. Reactions and presentation-only profile updates cannot change
// follow-up eligibility and must not run the expensive candidate queries.
realtimeEvents.subscribe("conversation_changed", (payload) => {
  if (!followUpChangeRequiresWake(payload)) {
    recordWorkerWake("primary", "conversation_changed", payload, "ignored");
    recordPresentationWakeSkip("primary", payload);
    return;
  }
  recordWorkerWake("primary", "conversation_changed", payload,
    wakeForRealtimeStateChange(payload) ? "queued" : "coalesced");
});

// Booking, consent, and lead changes always wake the same worker, including
// previously booked contacts that become eligible again on cancellation.
realtimeEvents.subscribe("pipeline_changed", (payload) => {
  if (!primaryPipelineChangeRequiresWake(payload)) {
    recordWorkerWake("primary", "pipeline_changed", payload, "ignored");
    return;
  }
  recordWorkerWake("primary", "pipeline_changed", payload,
    wakeForRealtimeStateChange(payload) ? "queued" : "coalesced");
});

realtimeEvents.subscribe("config_changed", (payload) => {
  if (payload?.keys?.includes("automatedFollowUp")) {
    // An operator may have enabled the potentially billable 24h lane. Wake
    // existing holds as soon as saved settings change, but re-verify policy.
    policyHoldRepo.releaseAll()
      .catch(err => console.warn("[Follow-up] Policy hold wake failed:",err.message))
      .finally(() => wakeAutomatedFollowUps(0));
  } else if (payload?.keys?.includes("promotions")) {
    wakeAutomatedFollowUps(0);
  }
});

module.exports = {
  // Pure, side-effect-free selector exported for cross-sender regression tests.
  messageForCandidate,
  isConfiguredPromotionPriceGraphic,
  enforceAssessmentFirstFollowUpCopy,
  FOLLOW_UP_CHECK_INTERVAL_MS,
  OVERDUE_IDLE_RECHECK_MS,
  OVERDUE_ACTIVE_RECHECK_MS,
  delayUntilNextFollowUp,
  STALE_CLAIM_GRACE_MINUTES,
  runAutomatedFollowUps,
  startAutomatedFollowUps,
  wakeAutomatedFollowUps,
};
