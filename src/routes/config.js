const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const express = require("express");
const multer = require("multer");
const { singleFileMultipartLimits } = require("../middleware/multipartLimits");
const configRepo = require("../db/configRepo");
const { getInboxAdOpenings, validInboxAdOpenings } = require("../utils/suspectedInboxAd");
const followUpMediaReferencesRepo = require("../db/followUpMediaReferencesRepo");
const promoImagesRepo = require("../db/promoImagesRepo");
const mediaStorage = require("../services/mediaStorageService");
const followUpVideoPreparation = require("../services/followUpVideoPreparationService");
const { convertToWhatsAppVoice } = require("../services/audioConvertService");
const { transcribeStaffAudio } = require("../services/transcriptionService");
const {
  VOICE_LANGUAGES, voiceTranscriptDigest, unsafeVoiceTranscript,
  normalizeVoiceNotes, voiceNotesPresent, validVoiceAssetKey,
} = require("../utils/followUpVoicePolicy");
const usersRepo = require("../db/usersRepo");
const leadDistributionRepo = require("../db/leadDistributionRepo");
const followUpTranslationService = require("../services/followUpTranslationService");
const telegramAlertService = require("../services/telegramAlertService");
const commentAutomationReadiness = require("../services/commentAutomationReadinessService");
const freeEntryReportRepo = require("../db/whatsappFreeEntryReportRepo");
const { freeEntryEnabled } = require("../utils/whatsappFreeEntryWindow");
const { normalizeIndustrySetup } = require("../config/industrySetup");
const { evaluateClientSetup } = require("../services/clientSetupService");
const { normalizeLeadDistributionConfig } = require("../utils/leadDistribution");
const { normalizeQuietHours } = require("../utils/quietHours");
const { SUPPORTED_LANGUAGES, validateTemplateRules } = require("../utils/freeEntryTemplateSelection");
const whatsappTemplate = require("../services/whatsappTemplateService");
const whatsappTemplateMedia = require("../services/whatsappTemplateMediaService");
const { invalidConfiguredMediaRule } = require("../utils/followUpTemplateMediaPolicy");
const {
  findAmbiguousPromotionPackageTerm,
  findOverlappingPromotionFollowUpPair,
  findOverlappingPricePromotionPair,
} = require("../utils/activePromotion");

const router = express.Router();

const MAX_CONFIG_IMAGE_BYTES = 5 * 1024 * 1024;
const CONFIG_IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png"]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: singleFileMultipartLimits(MAX_CONFIG_IMAGE_BYTES),
  fileFilter: (req, file, cb) => {
    if (!CONFIG_IMAGE_MIME_TYPES.has(file.mimetype)) {
      return cb(new Error("Only JPG and PNG images are allowed."));
    }
    cb(null, true);
  },
});

function handleImageUpload(req, res, next) {
  upload.single("image")(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({ error: "Image is too large. Please choose a file under 5MB." });
    }
    return res.status(400).json({ error: err.message || "Failed to upload image." });
  });
}

const MAX_FOLLOW_UP_VIDEO_UPLOAD_BYTES =
  followUpVideoPreparation.MAX_FOLLOW_UP_VIDEO_UPLOAD_BYTES;
const followUpVideoUpload = multer({
  // Keep uploads on ephemeral disk so the compatibility probe does not require
  // holding the whole MP4 in memory before validation.
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, os.tmpdir()),
    filename: (req, file, cb) =>
      cb(
        null,
        `follow-up-upload-${process.pid}-${crypto.randomUUID()}.mp4`
      ),
  }),
  limits: singleFileMultipartLimits(MAX_FOLLOW_UP_VIDEO_UPLOAD_BYTES),
  fileFilter: (req, file, cb) => {
    const filename = String(file?.originalname || "").toLowerCase();
    const mimeType = String(file?.mimetype || "").toLowerCase();
    const isMp4 = filename.endsWith(".mp4");
    const looksLikeVideo =
      mimeType.startsWith("video/") ||
      mimeType === "" ||
      mimeType === "application/octet-stream";
    if (!isMp4 || !looksLikeVideo) {
      return cb(new Error("Only MP4 videos are allowed. WhatsApp requires H.264 video with AAC audio."));
    }
    cb(null, true);
  },
});

function handleFollowUpVideoUpload(req, res, next) {
  followUpVideoUpload.single("video")(req, res, (err) => {
    if (!err) return next();
    if (req.file?.path) {
      fs.unlink(req.file.path).catch(() => {});
    }
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({
        error: "Video is too large for WhatsApp. Please choose an H.264/AAC MP4 under 16MB.",
      });
    }
    return res.status(400).json({
      error: err.message || "Failed to upload video.",
    });
  });
}

const MAX_FOLLOW_UP_VOICE_BYTES = 8 * 1024 * 1024;
const FOLLOW_UP_VOICE_MIME_TYPES = new Set([
  "audio/mpeg", "audio/mp3", "audio/mp4", "audio/x-m4a",
  "audio/wav", "audio/x-wav", "audio/webm", "audio/ogg", "audio/aac",
]);
const followUpVoiceUpload = multer({
  storage: multer.memoryStorage(),
  limits: singleFileMultipartLimits(MAX_FOLLOW_UP_VOICE_BYTES),
  fileFilter: (req, file, cb) => {
    if (!FOLLOW_UP_VOICE_MIME_TYPES.has(String(file.mimetype || "").toLowerCase())) {
      return cb(new Error("Choose an MP3, M4A, WAV, WebM, OGG or AAC recording."));
    }
    cb(null, true);
  },
});

function handleFollowUpVoiceUpload(req, res, next) {
  followUpVoiceUpload.single("voice")(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({ error: "Voice recording must be under 8MB." });
    }
    return res.status(400).json({ error: err.message || "Could not upload voice recording." });
  });
}

function isFollowUpVideoKey(value) {
  if (value === undefined || value === "") return true;
  if (!isString(value) || value.length > 1024 || value.includes("..")) return false;
  try {
    const expectedPrefix = mediaStorage.followUpConfigVideoPrefix();
    return (
      mediaStorage.isOwnedStoredMediaKey(value) &&
      value.startsWith(expectedPrefix) &&
      value.toLowerCase().endsWith(".mp4")
    );
  } catch {
    return false;
  }
}

function followUpVideoKeys(value) {
  if (!isPlainObject(value)) return [];
  const steps = [
    value,
    ...(Array.isArray(value.additionalSteps) ? value.additionalSteps : []),
  ];
  return [
    ...new Set(
      steps.flatMap((step) => [
        String(step?.videoKey || "").trim(),
        ...Object.values(step?.voiceNotes || {}).flatMap(note => [String(note?.key || ""), String(note?.previewKey || "")]),
        ...(Array.isArray(step?.serviceOverrides)
          ? step.serviceOverrides.flatMap((item) => [
              String(item?.videoKey || "").trim(),
              ...Object.values(item?.voiceNotes || {}).flatMap(note => [String(note?.key || ""), String(note?.previewKey || "")]),
            ])
          : []),
        ...(Array.isArray(value.freeEntry?.templateRules) ?
          value.freeEntry.templateRules.map((rule) => String(rule.mediaKey || "").trim()) : []),
      ]).filter(Boolean)
    ),
  ];
}

const VALIDATORS = {
  businessName: isNonEmptyString,
  businessDescription: isString,
  clinicName: isNonEmptyString,
  aiAssistantName: isNonEmptyString,
  introMessage: isNonEmptyString,
  automatedFollowUp: isAutomatedFollowUpConfig,
  commentAutomation: isCommentAutomationConfig,
  leadScoring: isLeadScoringConfig,
  leadDistribution: (v) => normalizeLeadDistributionConfig(v) !== null,
  tone: isString,
  messagingStyle: isString,
  closingPlaybook: isString,
  sop: isString,
  hours: (v) => isPlainObject(v) && isString(v.general) && isString(v.closed),
  contact: (v) =>
    isPlainObject(v) && isString(v.whatsapp) && isString(v.instagram) && isString(v.facebook) && isString(v.tiktok),
  branches: (v) =>
    Array.isArray(v) &&
    v.every((b) => isPlainObject(b) && isNonEmptyString(b.name) && isString(b.address) && isString(b.phone)),
  serviceAreas: (v) => Array.isArray(v) && v.every(isNonEmptyString),
  aiPricingIntentMode: (v) => ["off", "shadow", "enabled"].includes(v),
  aiReplyAuthorityMode: (v) => ["legacy", "observe", "enabled"].includes(v),
  aiPricingOfferEnquiriesEnabled: (v) => typeof v === "boolean",
  recoveryTreatmentOrder: (v) => require("../services/whatsapp131060Recovery").validRecoveryOrder(v),
  inboxAdOpenings: validInboxAdOpenings,
  adFirstReply: (v) => isPlainObject(v) && typeof v.enabled === "boolean" &&
    (v.rm68ImageUrl === undefined ||
      (typeof v.rm68ImageUrl === "string" &&
       (v.rm68ImageUrl === "" || /^\/promo-images\/[1-9][0-9]{0,9}$/.test(v.rm68ImageUrl)))) &&
    Array.isArray(v.replies) && v.replies.length <= 30 &&
    new Set(v.replies.map(item => item?.service)).size === v.replies.length &&
    v.replies.every(item =>
      isPlainObject(item) && isNonEmptyString(item.service) &&
      item.service.length <= 180 &&
      isPlainObject(item.translations) &&
      ["zh", "en", "ms"].every(language =>
        typeof item.translations[language] === "string" &&
        item.translations[language].length <= 1200
      )
    ),
  trustAdminConfiguredContent: (v) => typeof v === "boolean",
  promotions: (v) =>
    Array.isArray(v) &&
    v.every(
      (p) =>
        isPlainObject(p) &&
        isNonEmptyString(p.name) &&
        isString(p.imageUrl) &&
        isString(p.caption) &&
        (p.linkedService === undefined || isString(p.linkedService)) &&
        (p.sharedOfferKey === undefined || (isNonEmptyString(p.sharedOfferKey) && p.sharedOfferKey.length <= 100)) &&
        (p.sendOnPriceQuery === undefined || typeof p.sendOnPriceQuery === "boolean") &&
        (p.automaticMediaHold === undefined || typeof p.automaticMediaHold === "boolean") &&
        isPromotionPricing(p.pricing) &&
        (
          p.followUpMessage === undefined ||
          (isString(p.followUpMessage) && p.followUpMessage.trim().length <= 1000)
        ) &&
        (p.followUpImageUrl === undefined || isString(p.followUpImageUrl)) &&
        isPromotionFollowUpTranslations(p.followUpTranslations) &&
        isMediaTranslations(p.mediaTranslations) &&
        (
          p.packages === undefined ||
          (
            Array.isArray(p.packages) &&
            p.packages.every(isPromotionPackage)
          )
        )
    ),
  resultMedia: (v) =>
    Array.isArray(v) && v.every(isResultMediaSet),
  services: (v) =>
    Array.isArray(v) &&
    v.every(
      (s) =>
        isPlainObject(s) &&
        isNonEmptyString(s.name) &&
        isString(s.description) &&
        isString(s.priceRange) &&
        isString(s.duration)
    ),
  serviceAliases: (v) =>
    Array.isArray(v) && v.every((a) => isPlainObject(a) && isNonEmptyString(a.alias) && isString(a.officialService)),
  faqs: (v) => Array.isArray(v) && v.every((f) => isPlainObject(f) && isNonEmptyString(f.q) && isString(f.a)),
  escalation: (v) =>
    isPlainObject(v) &&
    Array.isArray(v.outOfScopeTriggers) &&
    v.outOfScopeTriggers.every(isString) &&
    isString(v.handoffMessage) &&
    isString(v.handoffNote),
  guardrails: (v) => Array.isArray(v) && v.every(isString),
};

function isString(v) {
  return typeof v === "string";
}
function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}
function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isMediaTranslations(value) {
  if (value === undefined) return true;
  if (!isPlainObject(value)) return false;
  return ["en", "ms", "zh"].every((key) => {
    const entry = value[key];
    if (entry === undefined) return true;
    return (
      isPlainObject(entry) &&
      (entry.imageUrl === undefined || isString(entry.imageUrl)) &&
      (
        entry.caption === undefined ||
        (isString(entry.caption) && entry.caption.trim().length <= 1000)
      )
    );
  });
}

function isPromotionFollowUpTranslations(value) {
  if (value === undefined) return true;
  if (!isPlainObject(value)) return false;
  return ["en", "ms", "zh"].every(
    (key) =>
      value[key] === undefined ||
      (isString(value[key]) && value[key].trim().length <= 1000)
  );
}

function hasPromotionFollowUpCopy(value) {
  if (isString(value?.followUpMessage) && value.followUpMessage.trim()) return true;
  if (!isPlainObject(value?.followUpTranslations)) return false;
  return ["en", "ms", "zh"].some(
    (key) => isString(value.followUpTranslations[key]) && value.followUpTranslations[key].trim()
  );
}

function isPromotionPricing(value) {
  if (value === undefined) return true;
  return isPlainObject(value) && value.currency === "MYR" &&
    Number.isSafeInteger(value.offer) && value.offer > 0 && value.offer <= 1000000 &&
    (value.normal === undefined ||
      (Number.isSafeInteger(value.normal) && value.normal >= value.offer && value.normal <= 1000000)) &&
    (value.sessionsIncluded === undefined ||
      (Number.isSafeInteger(value.sessionsIncluded) &&
        value.sessionsIncluded >= 1 && value.sessionsIncluded <= 20));
}

function isPromotionPackage(value) {
  return (
    isPlainObject(value) &&
    isNonEmptyString(value.name) &&
    (value.title === undefined || isString(value.title)) &&
    isPromotionPricing(value.pricing) &&
    (
      value.aliases === undefined ||
      (Array.isArray(value.aliases) && value.aliases.every(isString))
    ) &&
    isString(value.imageUrl) &&
    isString(value.caption) &&
    (value.automaticMediaHold === undefined || typeof value.automaticMediaHold === "boolean") &&
    (
      value.followUpMessage === undefined ||
      (isString(value.followUpMessage) && value.followUpMessage.trim().length <= 1000)
    ) &&
    (value.followUpImageUrl === undefined || isString(value.followUpImageUrl)) &&
    isPromotionFollowUpTranslations(value.followUpTranslations) &&
    isMediaTranslations(value.mediaTranslations)
  );
}

function isResultMediaItem(value) {
  return (
    isPlainObject(value) &&
    isNonEmptyString(value.imageUrl) &&
    isNonEmptyString(value.caption) &&
    isMediaTranslations(value.mediaTranslations)
  );
}

function isResultMediaSet(value) {
  const hasValidTriggerMode =
    ["off", "price_only", "service_enquiry"].includes(value?.triggerMode);
  const hasLegacyTrigger =
    value?.triggerMode === undefined && typeof value?.sendAfterPrice === "boolean";

  return (
    isPlainObject(value) &&
    isNonEmptyString(value.service) &&
    typeof value.enabled === "boolean" &&
    (hasValidTriggerMode || hasLegacyTrigger) &&
    (
      value.relatedServices === undefined ||
      (Array.isArray(value.relatedServices) &&
        value.relatedServices.length <= 30 &&
        value.relatedServices.every(isNonEmptyString) &&
        new Set(value.relatedServices.map((service) => service.trim().toLowerCase())).size === value.relatedServices.length)
    ) &&
    (
      value.autoSendCount === undefined ||
      (Number.isInteger(value.autoSendCount) &&
        value.autoSendCount >= 1 &&
        value.autoSendCount <= 2)
    ) &&
    Array.isArray(value.items) &&
    value.items.length >= 1 &&
    value.items.length <= 10 &&
    value.items.every(isResultMediaItem)
  );
}

function decorateConfig(config) {
  const normalizedConfig = {
    ...config,
    industrySetup: normalizeIndustrySetup(config?.industrySetup),
  };
  return {
    ...normalizedConfig,
    inboxAdOpenings: getInboxAdOpenings(normalizedConfig),
    clientSetup: evaluateClientSetup(normalizedConfig),
  };
}

function isFollowUpTranslations(value) {
  return (
    isPlainObject(value) &&
    ["en", "ms", "zh"].every(
      (key) => isNonEmptyString(value[key]) && value[key].trim().length <= 1000
    )
  );
}

function isFollowUpServiceOverride(value) {
  const imageUrl = isString(value?.imageUrl) ? value.imageUrl.trim() : "";
  const videoKey = isString(value?.videoKey) ? value.videoKey.trim() : "";
  const voiceNotes = normalizeVoiceNotes(value?.voiceNotes, mediaStorage);
  return (
    isPlainObject(value) &&
    isNonEmptyString(value.serviceName) &&
    value.serviceName.trim().length <= 200 &&
    isNonEmptyString(value.message) &&
    value.message.trim().length <= 1000 &&
    isFollowUpTranslations(value.translations) &&
    (value.imageUrl === undefined || isString(value.imageUrl)) &&
    isFollowUpVideoKey(value.videoKey) &&
    voiceNotes !== null &&
    (value.videoFilename === undefined ||
      (isString(value.videoFilename) && value.videoFilename.trim().length <= 255)) &&
    [imageUrl, videoKey, voiceNotesPresent(voiceNotes) ? "voice" : ""].filter(Boolean).length <= 1
  );
}

function isFollowUpStep(value) {
  const voiceNotes = normalizeVoiceNotes(value?.voiceNotes, mediaStorage);
  const timingMode = value?.timingMode || "after_reply";
  const beforeWindowExpiryMinutes = Number(value?.beforeWindowExpiryMinutes ?? 120);
  return (
    isPlainObject(value) &&
    Number.isInteger(value.delayMinutes) &&
    value.delayMinutes >= 5 &&
    value.delayMinutes <= 23 * 60 &&
    ["after_reply", "before_window_expiry"].includes(timingMode) &&
    Number.isInteger(beforeWindowExpiryMinutes) &&
    beforeWindowExpiryMinutes >= 60 &&
    beforeWindowExpiryMinutes <= 360 &&
    (timingMode !== "before_window_expiry" ||
      value.delayMinutes === 24 * 60 - beforeWindowExpiryMinutes) &&
    ["fixed", "ai"].includes(value.messageMode) &&
    isString(value.aiInstruction) &&
    value.aiInstruction.trim().length <= 1000 &&
    isNonEmptyString(value.message) &&
    value.message.trim().length <= 1000 &&
    isFollowUpTranslations(value.translations) &&
    isString(value.imageUrl) &&
    isFollowUpVideoKey(value.videoKey) &&
    voiceNotes !== null &&
    (value.videoFilename === undefined ||
      (isString(value.videoFilename) && value.videoFilename.trim().length <= 255)) &&
    [value.imageUrl.trim(), String(value.videoKey || "").trim(), voiceNotesPresent(normalizeVoiceNotes(value.voiceNotes, mediaStorage)) ? "voice" : ""].filter(Boolean).length <= 1 &&
    Array.isArray(value.serviceOverrides) &&
    value.serviceOverrides.length <= 50 &&
    value.serviceOverrides.every(isFollowUpServiceOverride)
  );
}

function isFreeEntryFollowUpConfig(value) {
  if (!isPlainObject(value) || typeof value.enabled !== "boolean" ||
      typeof value.templateName !== "string" ||
      typeof value.language !== "string" ||
      !Array.isArray(value.slotsHours) ||
      value.slotsHours.length < 1 || value.slotsHours.length > 6 ||
      value.slotsHours.some((hour) => !Number.isInteger(hour) || hour < 25 || hour > 166) ||
      new Set(value.slotsHours).size !== value.slotsHours.length ||
      !SUPPORTED_LANGUAGES.has(value.language) ||
      (value.fallbackLanguage !== undefined && !["zh_CN","en_US","ms"].includes(value.fallbackLanguage)) ||
      (value.enabled && !/^[a-z0-9_]+$/.test(value.templateName)) ||
      !validateTemplateRules(value.templateRules || [], value.slotsHours,
        configRepo.getConfig()?.services || [])) return false;
  return true;
}

function isAutomatedFollowUpConfig(value) {
  if (
    !isPlainObject(value) ||
    typeof value.enabled !== "boolean" ||
    !["all", "staff"].includes(value.triggerMode) ||
    !normalizeQuietHours(value.quietHours) ||
    !isFollowUpStep(value) ||
    !Array.isArray(value.additionalSteps) ||
    value.additionalSteps.length > 2 ||
    !value.additionalSteps.every(isFollowUpStep) ||
    (value.assessmentFirstPricingEnabled !== undefined &&
      typeof value.assessmentFirstPricingEnabled !== "boolean") ||
    (value.complimentaryAssessmentExperienceEnabled !== undefined &&
      typeof value.complimentaryAssessmentExperienceEnabled !== "boolean") ||
    (value.videoDuplicateProtectionEnabled !== undefined &&
      typeof value.videoDuplicateProtectionEnabled !== "boolean") ||
    (value.videoAiCaptionsEnabled !== undefined &&
      typeof value.videoAiCaptionsEnabled !== "boolean") ||
    (value.freeEntry !== undefined && !isFreeEntryFollowUpConfig(value.freeEntry)) ||
    (value.whatsappFreeOnly !== undefined &&
      (!isPlainObject(value.whatsappFreeOnly) ||
       typeof value.whatsappFreeOnly.enabled !== "boolean" ||
       (value.whatsappFreeOnly.allow24hServiceReplies !== undefined &&
        typeof value.whatsappFreeOnly.allow24hServiceReplies !== "boolean") ||
       (value.whatsappFreeOnly.allow24hStaffMedia !== undefined &&
        typeof value.whatsappFreeOnly.allow24hStaffMedia !== "boolean") ||
       (value.whatsappFreeOnly.allow24hAutoFollowUps !== undefined &&
        typeof value.whatsappFreeOnly.allow24hAutoFollowUps !== "boolean") ||
       (value.whatsappFreeOnly.activatedAt !== null &&
        value.whatsappFreeOnly.activatedAt !== undefined &&
        (typeof value.whatsappFreeOnly.activatedAt !== "string" ||
         Number.isNaN(Date.parse(value.whatsappFreeOnly.activatedAt)))))) ||
    (value.consentRequest !== undefined &&
      (!isPlainObject(value.consentRequest) ||
        typeof value.consentRequest.enabled !== "boolean")) ||
    (value.pricingReminder !== undefined &&
      (!isPlainObject(value.pricingReminder) ||
        typeof value.pricingReminder.enabled !== "boolean" ||
        (value.pricingReminder.requirePricingInterest !== undefined &&
          typeof value.pricingReminder.requirePricingInterest !== "boolean") ||
        (value.pricingReminder.sendBothPelvicPackages !== undefined &&
          typeof value.pricingReminder.sendBothPelvicPackages !== "boolean") ||
        (value.pricingReminder.enableSocialChannels !== undefined &&
          typeof value.pricingReminder.enableSocialChannels !== "boolean"))) ||
    !(value.activatedAt === null || !Number.isNaN(Date.parse(value.activatedAt)))
  ) {
    return false;
  }

  const delays = [
    value.delayMinutes,
    ...value.additionalSteps.map((step) => step.delayMinutes),
  ];
  return delays.every(
    (delay, index) => index === 0 || delay > delays[index - 1]
  );
}

function isCommentAutomationConfig(value) {
  if (!isPlainObject(value)) return false;
  const validDate =
    value.activatedAt === null || !Number.isNaN(Date.parse(value.activatedAt));
  return (
    typeof value.enabled === "boolean" &&
    typeof value.facebookEnabled === "boolean" &&
    typeof value.instagramEnabled === "boolean" &&
    typeof value.publicReplyEnabled === "boolean" &&
    typeof value.privateReplyEnabled === "boolean" &&
    ["ai", "fixed"].includes(value.publicReplyStyle) &&
    typeof value.fixedPublicReply === "string" &&
    value.fixedPublicReply.trim().length <= 300 &&
    (
      !value.enabled ||
      !value.publicReplyEnabled ||
      value.publicReplyStyle !== "fixed" ||
      isNonEmptyString(value.fixedPublicReply)
    ) &&
    typeof value.skipEmojiOnly === "boolean" &&
    typeof value.skipNestedReplies === "boolean" &&
    validDate &&
    (!value.enabled || value.facebookEnabled || value.instagramEnabled) &&
    (!value.enabled || value.publicReplyEnabled || value.privateReplyEnabled)
  );
}

function isLeadScoringConfig(value) {
  return (
    isPlainObject(value) &&
    typeof value.enabled === "boolean" &&
    Number.isInteger(value.inactivityMinutes) &&
    value.inactivityMinutes >= 5 &&
    value.inactivityMinutes <= 30 &&
    Number.isInteger(value.maxConversationMinutes) &&
    value.maxConversationMinutes >= 30 &&
    value.maxConversationMinutes <= 120 &&
    Number.isInteger(value.maxMessages) &&
    value.maxMessages >= 20 &&
    value.maxMessages <= 80 &&
    (value.activatedAt === null || !Number.isNaN(Date.parse(value.activatedAt)))
  );
}

function prepareFollowUpTranslations(requested, fallbackMessage) {
  const input = isPlainObject(requested) ? requested : {};
  return Object.fromEntries(
    ["en", "ms", "zh"].map((key) => {
      const value = typeof input[key] === "string" ? input[key].trim() : "";
      return [key, value || fallbackMessage];
    })
  );
}

function prepareFollowUpServiceOverrides(requested) {
  if (requested === undefined) return [];
  if (!Array.isArray(requested) || requested.length > 50) return null;

  const seen = new Set();
  const prepared = [];
  for (const item of requested) {
    if (!isPlainObject(item)) return null;
    const serviceName =
      typeof item.serviceName === "string" ? item.serviceName.trim() : "";
    const message =
      typeof item.message === "string" ? item.message.trim() : "";
    const translations = prepareFollowUpTranslations(
      item.translations,
      message
    );
    const normalizedService = serviceName.toLocaleLowerCase();

    if (
      !serviceName ||
      serviceName.length > 200 ||
      !message ||
      message.length > 1000 ||
      !isFollowUpTranslations(translations) ||
      seen.has(normalizedService)
    ) {
      return null;
    }
    const imageUrl =
      typeof item.imageUrl === "string" ? item.imageUrl.trim() : "";
    const videoKey =
      typeof item.videoKey === "string" ? item.videoKey.trim() : "";
    const voiceNotes = normalizeVoiceNotes(item.voiceNotes, mediaStorage);
    const videoFilename =
      typeof item.videoFilename === "string"
        ? item.videoFilename.trim().slice(0, 255)
        : "";
    if (!isFollowUpVideoKey(videoKey) || voiceNotes === null ||
        [imageUrl, videoKey, voiceNotesPresent(voiceNotes) ? "voice" : ""].filter(Boolean).length > 1) return null;

    seen.add(normalizedService);
    prepared.push({
      serviceName,
      message,
      translations,
      imageUrl,
      videoKey,
      videoFilename,
      voiceNotes,
    });
  }
  return prepared;
}

function prepareFollowUpStep(requested) {
  if (!isPlainObject(requested)) return null;

  const timingMode =
    requested.timingMode === "before_window_expiry"
      ? "before_window_expiry"
      : "after_reply";
  const beforeWindowExpiryMinutes = Number(
    requested.beforeWindowExpiryMinutes ?? 120
  );
  const delayMinutes =
    timingMode === "before_window_expiry" &&
    Number.isInteger(beforeWindowExpiryMinutes)
      ? 24 * 60 - beforeWindowExpiryMinutes
      : Number(requested.delayMinutes);
  const messageMode = requested.messageMode === "ai" ? "ai" : "fixed";
  const aiInstruction =
    typeof requested.aiInstruction === "string"
      ? requested.aiInstruction.trim()
      : "";
  const message =
    typeof requested.message === "string" ? requested.message.trim() : "";
  const translations = prepareFollowUpTranslations(
    requested.translations,
    message
  );
  const imageUrl =
    typeof requested.imageUrl === "string" ? requested.imageUrl.trim() : "";
  const videoKey =
    typeof requested.videoKey === "string" ? requested.videoKey.trim() : "";
  const voiceNotes = normalizeVoiceNotes(requested.voiceNotes, mediaStorage);
  const videoFilename =
    typeof requested.videoFilename === "string"
      ? requested.videoFilename.trim().slice(0, 255)
      : "";
  const serviceOverrides = prepareFollowUpServiceOverrides(
    requested.serviceOverrides
  );

  const prepared = {
    delayMinutes,
    timingMode,
    beforeWindowExpiryMinutes,
    messageMode,
    aiInstruction,
    message,
    translations,
    imageUrl,
    videoKey,
    videoFilename,
    voiceNotes,
    serviceOverrides,
  };
  return serviceOverrides && voiceNotes !== null && isFollowUpStep(prepared) ? prepared : null;
}

function followUpTargetedServiceNames(value) {
  if (!isPlainObject(value)) return [];
  const steps = [
    value,
    ...(Array.isArray(value.additionalSteps) ? value.additionalSteps : []),
  ];
  return steps.flatMap((step) =>
    Array.isArray(step?.serviceOverrides)
      ? step.serviceOverrides
          .map((item) => String(item?.serviceName || "").trim())
          .filter(Boolean)
      : []
  );
}

function prepareAutomatedFollowUpConfig(requested, current, { retireLegacyPricing = false } = {}) {
  if (!isPlainObject(requested)) return null;

  const enabled = requested.enabled;
  // Keep the existing per-client pricing policy on every Follow-up Tools save.
  // This feature has no portal toggle; an ordinary save cannot disable it.
  if (requested.assessmentFirstPricingEnabled !== undefined &&
      typeof requested.assessmentFirstPricingEnabled !== "boolean") return null;
  if (requested.assessmentFirstPricingEnabled !== undefined &&
      requested.assessmentFirstPricingEnabled !== (current?.assessmentFirstPricingEnabled === true)) return null;
  // Clinic-owned service fact, not a Tools toggle. Do not permit form saves
  // to reset or override the approved complimentary introductory experience.
  if (requested.complimentaryAssessmentExperienceEnabled !== undefined &&
      requested.complimentaryAssessmentExperienceEnabled !==
        (current?.complimentaryAssessmentExperienceEnabled === true)) return null;
  const assessmentFirstPricingEnabled = current?.assessmentFirstPricingEnabled === true;
  const triggerMode = requested.triggerMode;
  const quietHours = normalizeQuietHours(requested.quietHours);
  const firstStep = prepareFollowUpStep(requested);
  const additionalInput =
    requested.additionalSteps === undefined ? [] : requested.additionalSteps;

  if (
    typeof enabled !== "boolean" ||
    !["all", "staff"].includes(triggerMode) ||
    !quietHours ||
    !firstStep ||
    !Array.isArray(additionalInput) ||
    additionalInput.length > 2
  ) {
    return null;
  }

  const requestedFreeEntry = requested.freeEntry ?? current?.freeEntry ?? {
    enabled: false, templateName: "", language: "zh_CN",
    slotsHours: [26, 50, 74, 98, 122, 162],
  };
  if (!isFreeEntryFollowUpConfig(requestedFreeEntry)) return null;
  const freeEntryName = requestedFreeEntry.templateName.trim();
  const templateRules = (requestedFreeEntry.templateRules || []).map((rule) => ({
    slotHours: rule.slotHours,
    serviceName: rule.serviceName.trim(),
    templateName: rule.templateName.trim(),
    mediaUrl: (rule.mediaUrl || "").trim(),
    mediaKey: (rule.mediaKey || "").trim(),
    ...((rule.mediaSourceId || "").trim()
      ? { mediaSourceId: rule.mediaSourceId.trim() } : {}),
    videoCodecVerified: rule.videoCodecVerified === true,
  }));
  const freeEntryLanguage = requestedFreeEntry.language.trim() || "zh_CN";
  const fallbackLanguage = requestedFreeEntry.fallbackLanguage || "zh_CN";
  const freeEntryHours = [...requestedFreeEntry.slotsHours].sort((a, b) => a - b);
  const unchangedFreeEntry = current?.freeEntry?.enabled === true &&
    current.freeEntry.templateName === freeEntryName &&
    current.freeEntry.language === freeEntryLanguage &&
    (current.freeEntry.fallbackLanguage || "zh_CN") === fallbackLanguage &&
    JSON.stringify(current.freeEntry.slotsHours) === JSON.stringify(freeEntryHours) &&
    JSON.stringify(current.freeEntry.templateRules || []) === JSON.stringify(templateRules) &&
    typeof current.freeEntry.activatedAt === "string" &&
    !Number.isNaN(Date.parse(current.freeEntry.activatedAt));
  const freeEntry = {
    enabled: requestedFreeEntry.enabled === true,
    templateName: freeEntryName,
    language: freeEntryLanguage,
    fallbackLanguage,
    slotsHours: freeEntryHours,
    templateRules,
    activatedAt: requestedFreeEntry.enabled === true
      ? unchangedFreeEntry ? current.freeEntry.activatedAt : new Date().toISOString()
      : null,
  };

  const requestedFreeOnly = requested.whatsappFreeOnly ?? current?.whatsappFreeOnly ?? { enabled: false };
  if (!isPlainObject(requestedFreeOnly) || typeof requestedFreeOnly.enabled !== "boolean") return null;
  const freeOnlyEnabled = requestedFreeOnly.enabled === true;
  // Turning this on blocks direct/organic and unverified/late ad leads. A genuine CTWA first text reply inside 24h is allowed to open free entry, but remains contingent on Meta's later nonbillable classification.
  // Require deliberate confirmation at the API layer, not only a UI warning.
  if (freeOnlyEnabled && current?.whatsappFreeOnly?.enabled !== true &&
      requested.whatsappFreeOnly?.acknowledgeImpact !== true) return null;
  const allowReplies=freeOnlyEnabled && requestedFreeOnly.allow24hServiceReplies === true;
  if (allowReplies && current?.whatsappFreeOnly?.allow24hServiceReplies !== true &&
      requestedFreeOnly.acknowledgeServiceReplyCharges !== true) return null;
  const allowStaffMedia=freeOnlyEnabled && requestedFreeOnly.allow24hStaffMedia === true;
  if (allowStaffMedia && current?.whatsappFreeOnly?.allow24hStaffMedia !== true &&
      requestedFreeOnly.acknowledgeStaffMediaCharges !== true) return null;
  const allowAutoFollowUps=freeOnlyEnabled && requestedFreeOnly.allow24hAutoFollowUps === true;
  if (allowAutoFollowUps && current?.whatsappFreeOnly?.allow24hAutoFollowUps !== true &&
      requestedFreeOnly.acknowledgeAutoFollowUpCharges !== true) return null;
  // Re-saving unrelated Tools settings cannot reset the billing alarm.
  const sameFreeOnlyRun = freeOnlyEnabled && current?.whatsappFreeOnly?.enabled === true &&
    typeof current.whatsappFreeOnly.activatedAt === "string" &&
    Number.isFinite(Date.parse(current.whatsappFreeOnly.activatedAt));
  const whatsappFreeOnly = {
    enabled: freeOnlyEnabled,
    allow24hServiceReplies: allowReplies,
    allow24hStaffMedia: allowStaffMedia,
    allow24hAutoFollowUps: allowAutoFollowUps,
    activatedAt: freeOnlyEnabled
      ? sameFreeOnlyRun ? current.whatsappFreeOnly.activatedAt : new Date().toISOString()
      : null,
  };

  const requestedConsent=requested.consentRequest ?? current?.consentRequest ?? { enabled:false };
  if (!isPlainObject(requestedConsent) || typeof requestedConsent.enabled !== "boolean") return null;
  const consentEnabled=requestedConsent.enabled===true;
  const consentRequest={
    enabled:consentEnabled,
    activatedAt:consentEnabled
      ? current?.consentRequest?.enabled===true &&
        typeof current.consentRequest.activatedAt==="string" &&
        Number.isFinite(Date.parse(current.consentRequest.activatedAt))
          ? current.consentRequest.activatedAt : new Date().toISOString()
      : null,
  };

  const requestedPricing = requested.pricingReminder;
  if (requestedPricing !== undefined &&
      (!isPlainObject(requestedPricing) ||
        typeof requestedPricing.enabled !== "boolean" ||
        (requestedPricing.requirePricingInterest !== undefined &&
          typeof requestedPricing.requirePricingInterest !== "boolean") ||
        (requestedPricing.sendBothPelvicPackages !== undefined &&
          typeof requestedPricing.sendBothPelvicPackages !== "boolean") ||
        (requestedPricing.enableSocialChannels !== undefined &&
          typeof requestedPricing.enableSocialChannels !== "boolean"))) return null;
  const requirePricingInterest = requestedPricing?.requirePricingInterest ??
    (current?.pricingReminder?.requirePricingInterest !== false);
  const sendBothPelvicPackages = requestedPricing?.sendBothPelvicPackages ??
    (current?.pricingReminder?.sendBothPelvicPackages === true);
  const enableSocialChannels = requestedPricing?.enableSocialChannels ??
    (current?.pricingReminder?.enableSocialChannels === true);
  // Assessment-first never queues unsolicited reminder graphics, including
  // when older browsers re-submit a stale enabled checkbox.
  const pricingEnabled = (assessmentFirstPricingEnabled || retireLegacyPricing)
    ? false
    : requestedPricing === undefined
      ? current?.pricingReminder?.enabled === true
      : requestedPricing.enabled === true;
  const pricingActivation =
    pricingEnabled
      ? current?.pricingReminder?.enabled === true &&
        (current.pricingReminder.requirePricingInterest !== false) === requirePricingInterest &&
        (current.pricingReminder.sendBothPelvicPackages === true) === sendBothPelvicPackages &&
        typeof current.pricingReminder.activatedAt === "string" &&
        !Number.isNaN(Date.parse(current.pricingReminder.activatedAt))
          ? current.pricingReminder.activatedAt
          : new Date().toISOString()
      : null;
  // Social opt-in starts a distinct cohort, without resetting queued WhatsApp pricing.
  const socialActivation =
    pricingEnabled && enableSocialChannels
      ? current?.pricingReminder?.enabled === true &&
        current.pricingReminder.enableSocialChannels === true &&
        current.pricingReminder.activatedAt === pricingActivation &&
        typeof current.pricingReminder.socialActivatedAt === "string" &&
        !Number.isNaN(Date.parse(current.pricingReminder.socialActivatedAt))
          ? current.pricingReminder.socialActivatedAt
          : new Date().toISOString()
      : null;

  const additionalSteps = additionalInput.map(prepareFollowUpStep);
  if (additionalSteps.some((step) => !step)) return null;

  const allSteps = [firstStep, ...additionalSteps];
  for (let index = 1; index < allSteps.length; index += 1) {
    if (allSteps[index].delayMinutes <= allSteps[index - 1].delayMinutes) {
      return null;
    }
  }

  const scheduleShape = (step) => ({
    delayMinutes: Number(step?.delayMinutes),
    timingMode:
      step?.timingMode === "before_window_expiry"
        ? "before_window_expiry"
        : "after_reply",
    beforeWindowExpiryMinutes: Number(step?.beforeWindowExpiryMinutes ?? 120),
  });
  const requestedSchedule = allSteps.map(scheduleShape);
  const currentAdditionalSteps = Array.isArray(current?.additionalSteps)
    ? current.additionalSteps
    : [];
  const currentSchedule = [
    scheduleShape(current),
    ...currentAdditionalSteps.map(scheduleShape),
  ];
  const scheduleUnchanged =
    JSON.stringify(currentSchedule) === JSON.stringify(requestedSchedule);
  const triggerModeUnchanged = current?.triggerMode === triggerMode;

  // A timing/sequence change or trigger-mode change can make an old silent
  // conversation immediately eligible. Start a fresh activation window in
  // either case so configuration changes never create surprise retroactive
  // sends. Message/translation/targeting edits keep the current activation.
  const continuingCurrentActivation =
    enabled &&
    current?.enabled === true &&
    scheduleUnchanged &&
    triggerModeUnchanged &&
    typeof current.activatedAt === "string" &&
    !Number.isNaN(Date.parse(current.activatedAt));

  return {
    enabled,
    assessmentFirstPricingEnabled,
    complimentaryAssessmentExperienceEnabled:
      current?.complimentaryAssessmentExperienceEnabled === true,
    // Internal per-clinic safety setting; ordinary Tools saves preserve it.
    videoDuplicateProtectionEnabled: current?.videoDuplicateProtectionEnabled === true,
    videoAiCaptionsEnabled: current?.videoAiCaptionsEnabled === true,
    triggerMode,
    quietHours,
    ...firstStep,
    additionalSteps,
    freeEntry,
    whatsappFreeOnly,
    consentRequest,
    pricingReminder: { enabled: pricingEnabled, activatedAt: pricingActivation,
      socialActivatedAt: socialActivation,
      requirePricingInterest, sendBothPelvicPackages, enableSocialChannels },
    activatedAt: enabled
      ? continuingCurrentActivation
        ? current.activatedAt
        : new Date().toISOString()
      : null,
  };
}

function prepareCommentAutomationConfig(requested, current) {
  if (!isPlainObject(requested)) return null;

  const enabled = requested.enabled === true;
  const prepared = {
    enabled,
    facebookEnabled: requested.facebookEnabled === true,
    instagramEnabled: requested.instagramEnabled === true,
    publicReplyEnabled: requested.publicReplyEnabled === true,
    privateReplyEnabled: requested.privateReplyEnabled === true,
    publicReplyStyle: requested.publicReplyStyle === "fixed" ? "fixed" : "ai",
    fixedPublicReply:
      typeof requested.fixedPublicReply === "string"
        ? requested.fixedPublicReply.trim()
        : "",
    skipEmojiOnly: requested.skipEmojiOnly !== false,
    skipNestedReplies: requested.skipNestedReplies !== false,
    activatedAt: null,
  };

  const continuingCurrentActivation =
    enabled &&
    current?.enabled === true &&
    typeof current.activatedAt === "string" &&
    !Number.isNaN(Date.parse(current.activatedAt));

  prepared.activatedAt = enabled
    ? continuingCurrentActivation
      ? current.activatedAt
      : new Date().toISOString()
    : null;

  return isCommentAutomationConfig(prepared) ? prepared : null;
}

function prepareLeadScoringConfig(requested, current) {
  if (!isPlainObject(requested)) return null;

  const prepared = {
    enabled: requested.enabled,
    inactivityMinutes: Number(requested.inactivityMinutes),
    maxConversationMinutes: Number(requested.maxConversationMinutes),
    maxMessages: Number(requested.maxMessages),
    activatedAt: null,
  };
  if (!isLeadScoringConfig(prepared)) return null;

  const continuingCurrentActivation =
    prepared.enabled &&
    current?.enabled === true &&
    typeof current.activatedAt === "string" &&
    !Number.isNaN(Date.parse(current.activatedAt));

  prepared.activatedAt = prepared.enabled
    ? continuingCurrentActivation
      ? current.activatedAt
      : new Date().toISOString()
    : null;
  return prepared;
}

function prepareConfigUpdatePayload(input, currentConfig = configRepo.getConfig()) {
  if (!isPlainObject(input)) {
    return { ok: false, status: 400, error: "Configuration must be a JSON object." };
  }

  const updates = { ...input };
  const keys = Object.keys(updates);
  if (keys.length === 0) {
    return { ok: false, status: 400, error: "No settings provided." };
  }

  const unknownKeys = keys.filter((key) => !VALIDATORS[key]);
  if (unknownKeys.length > 0) {
    return {
      ok: false,
      status: 400,
      error: `Unknown setting(s): ${unknownKeys.join(", ")}`,
      unknownKeys,
    };
  }

  if (Object.prototype.hasOwnProperty.call(updates, "automatedFollowUp")) {
    const prepared = prepareAutomatedFollowUpConfig(
      updates.automatedFollowUp,
      currentConfig.automatedFollowUp,
      { retireLegacyPricing: /^Neutro\s+Sense\b/iu.test(String(currentConfig.businessName || currentConfig.clinicName || "")) }
    );
    if (!prepared) {
      return {
        ok: false,
        status: 400,
        error: "Invalid automated follow-up settings. Check quiet hours and use 1 to 3 steps with increasing delays between 5 minutes and 23 hours.",
      };
    }
    // Reject invalid media associations before saving. The live worker
    // independently repeats these checks and also verifies R2 HEAD metadata.
    const proposedClinic = { ...currentConfig, ...updates, automatedFollowUp: prepared };
    const invalidMedia = prepared.freeEntry?.enabled === true
      ? invalidConfiguredMediaRule(prepared.freeEntry?.templateRules || [], proposedClinic)
      : null;
    if (invalidMedia) {
      return {
        ok: false, status: 400, invalidKeys: ["automatedFollowUp"],
        error: `Extended WhatsApp rule ${invalidMedia.index + 1}: ${invalidMedia.reason}`,
      };
    }
    updates.automatedFollowUp = prepared;
  }

  if (Object.prototype.hasOwnProperty.call(updates, "commentAutomation")) {
    const prepared = prepareCommentAutomationConfig(
      updates.commentAutomation,
      currentConfig.commentAutomation
    );
    if (!prepared) {
      return {
        ok: false,
        status: 400,
        error: "Invalid comment automation settings. Enable at least one channel and one reply action.",
      };
    }
    updates.commentAutomation = prepared;
  }

  if (Object.prototype.hasOwnProperty.call(updates, "leadScoring")) {
    const prepared = prepareLeadScoringConfig(
      updates.leadScoring,
      currentConfig.leadScoring
    );
    if (!prepared) {
      return {
        ok: false,
        status: 400,
        error: "Invalid lead scoring settings. Check the inactivity, duration, and message limits.",
      };
    }
    updates.leadScoring = prepared;
  }

  if (Object.prototype.hasOwnProperty.call(updates, "leadDistribution")) {
    const prepared = normalizeLeadDistributionConfig(updates.leadDistribution);
    if (!prepared) {
      return {
        ok: false,
        status: 400,
        error: "Invalid lead distribution settings. Round robin is the supported distribution method.",
      };
    }
    updates.leadDistribution = prepared;
  }

  const invalidKeys = keys.filter((key) => !VALIDATORS[key](updates[key]));
  if (invalidKeys.length > 0) {
    return {
      ok: false,
      status: 400,
      error: `Invalid value for: ${invalidKeys.join(", ")}`,
      invalidKeys,
    };
  }

  if (
    Object.prototype.hasOwnProperty.call(updates, "services") ||
    Object.prototype.hasOwnProperty.call(updates, "automatedFollowUp")
  ) {
    const services = Object.prototype.hasOwnProperty.call(updates, "services")
      ? updates.services
      : currentConfig.services;
    const followUp = Object.prototype.hasOwnProperty.call(updates, "automatedFollowUp")
      ? updates.automatedFollowUp
      : currentConfig.automatedFollowUp;
    const configuredServiceNames = new Set(
      (Array.isArray(services) ? services : [])
        .map((service) => String(service?.name || "").trim().toLocaleLowerCase())
        .filter(Boolean)
    );
    const staleTarget = followUpTargetedServiceNames(followUp).find(
      (serviceName) => !configuredServiceNames.has(serviceName.toLocaleLowerCase())
    );
    if (staleTarget) {
      return {
        ok: false,
        status: 400,
        error:
          `Follow-up targeting still references "${staleTarget}", which is not a configured service. Remap or remove that targeted follow-up before saving the service change.`,
        invalidKeys: ["automatedFollowUp"],
      };
    }
  }

  if (
    Object.prototype.hasOwnProperty.call(updates, "adFirstReply") ||
    Object.prototype.hasOwnProperty.call(updates, "services")
  ) {
    const adFirstReply = Object.prototype.hasOwnProperty.call(updates, "adFirstReply")
      ? updates.adFirstReply : currentConfig.adFirstReply;
    const services = Object.prototype.hasOwnProperty.call(updates, "services")
      ? updates.services : currentConfig.services;
    if (adFirstReply?.enabled === true) {
      const knownServices = new Set((Array.isArray(services) ? services : [])
        .map(item => String(item?.name || "").trim()).filter(Boolean));
      const unknown = (Array.isArray(adFirstReply.replies) ? adFirstReply.replies : [])
        .find(item => !knownServices.has(String(item?.service || "").trim()));
      if (unknown) {
        return {
          ok: false,
          status: 400,
          error: `Fixed Meta ad reply references an unavailable treatment: "${unknown.service}". Remap or remove it before enabling the feature or changing treatments.`,
          invalidKeys: ["adFirstReply"],
        };
      }
    }
  }

  if (
    Object.prototype.hasOwnProperty.call(updates, "resultMedia") ||
    Object.prototype.hasOwnProperty.call(updates, "services")
  ) {
    const services = Object.prototype.hasOwnProperty.call(updates, "services")
      ? updates.services
      : currentConfig.services;
    const resultMedia = Object.prototype.hasOwnProperty.call(updates, "resultMedia")
      ? updates.resultMedia
      : currentConfig.resultMedia;
    const serviceNames = new Set(
      (Array.isArray(services) ? services : [])
        .map((service) => String(service?.name || "").trim().toLowerCase())
        .filter(Boolean)
    );
    const seenServices = new Set();

    for (const entry of Array.isArray(resultMedia) ? resultMedia : []) {
      const service = String(entry?.service || "").trim();
      const normalized = service.toLowerCase();
      if (!service || !serviceNames.has(normalized)) {
        return {
          ok: false,
          status: 400,
          error: `Result media must link to a currently configured service. Missing service: "${service || "Unknown"}".`,
          invalidKeys: ["resultMedia"],
        };
      }
      if (seenServices.has(normalized)) {
        return {
          ok: false,
          status: 400,
          error: `Only one result media set can be configured for "${service}". Add multiple images inside that set instead.`,
          invalidKeys: ["resultMedia"],
        };
      }
      seenServices.add(normalized);
      for (const related of Array.isArray(entry.relatedServices) ? entry.relatedServices : []) {
        const key = String(related || "").trim().toLowerCase();
        if (!serviceNames.has(key) || key === normalized) {
          return {
            ok: false,
            status: 400,
            error: `Related result service "${related}" must be another configured service.`,
            invalidKeys: ["resultMedia"],
          };
        }
      }
    }
  }

  if (
    Object.prototype.hasOwnProperty.call(updates, "promotions") ||
    Object.prototype.hasOwnProperty.call(updates, "services")
  ) {
    const services = Object.prototype.hasOwnProperty.call(updates, "services")
      ? updates.services
      : currentConfig.services;
    const promotions = Object.prototype.hasOwnProperty.call(updates, "promotions")
      ? updates.promotions
      : currentConfig.promotions;
    const serviceNames = new Set(
      (Array.isArray(services) ? services : [])
        .map((service) => String(service?.name || "").trim().toLowerCase())
        .filter(Boolean)
    );

    for (const promotion of Array.isArray(promotions) ? promotions : []) {
      const packages = Array.isArray(promotion?.packages)
        ? promotion.packages
        : [];

      // Package names/titles/aliases are also used by delayed promotion
      // follow-up routing, even when immediate price-media auto-send is off.
      // Reject ambiguous wording for every package promotion at save/import
      // time instead of silently falling back at runtime.
      if (packages.length > 0) {
        const ambiguousTerm = findAmbiguousPromotionPackageTerm(promotion);
        if (ambiguousTerm) {
          return {
            ok: false,
            status: 400,
            error:
              `Package wording "${ambiguousTerm.term}" is ambiguous between "${ambiguousTerm.firstPackage}" and "${ambiguousTerm.secondPackage}". Use unique package names/titles/aliases.`,
            invalidKeys: ["promotions"],
          };
        }
      }

      const orphanFollowUpGraphic = [promotion, ...packages].find(
        (item) =>
          String(item?.followUpImageUrl || "").trim() &&
          !hasPromotionFollowUpCopy(item)
      );
      if (orphanFollowUpGraphic) {
        return {
          ok: false,
          status: 400,
          error: "A first follow-up graphic requires first follow-up offer text.",
          invalidKeys: ["promotions"],
        };
      }

      const linkedService = String(promotion?.linkedService || "").trim();
      const hasFollowUpMessage =
        hasPromotionFollowUpCopy(promotion) ||
        packages.some((item) => hasPromotionFollowUpCopy(item));
      if (
        hasFollowUpMessage &&
        (!linkedService || !serviceNames.has(linkedService.toLowerCase()))
      ) {
        return {
          ok: false,
          status: 400,
          error: "Promotion follow-up copy must link to a currently configured service.",
          invalidKeys: ["promotions"],
        };
      }

      if (promotion?.sendOnPriceQuery !== true) continue;


      if (!linkedService || !serviceNames.has(linkedService.toLowerCase())) {
        return {
          ok: false,
          status: 400,
          error: "Price-triggered promotions must link to a currently configured service.",
          invalidKeys: ["promotions"],
        };
      }
      if (packages.length > 0) {
        const incompletePackage = packages.find(
          (item) =>
            !String(item?.name || "").trim() ||
            !String(item?.imageUrl || "").trim() ||
            !String(item?.caption || "").trim()
        );
        if (incompletePackage) {
          return {
            ok: false,
            status: 400,
            error: "Every automatic promotion package needs a name, image, and caption.",
            invalidKeys: ["promotions"],
          };
        }
      } else if (!String(promotion?.imageUrl || "").trim() || !String(promotion?.caption || "").trim()) {
        return {
          ok: false,
          status: 400,
          error: "Price-triggered promotions need either package options or a single image and caption.",
          invalidKeys: ["promotions"],
        };
      }
    }

    const followUpOverlap = findOverlappingPromotionFollowUpPair(promotions);
    if (followUpOverlap) {
      const [first, second] = followUpOverlap;
      return {
        ok: false,
        status: 400,
        error:
          `Only one promotion follow-up can be active for ${String(first.linkedService).trim()} at a time. ` +
          `"${first.name}" overlaps with "${second.name}". Adjust the dates or remove one delayed follow-up offer.`,
        invalidKeys: ["promotions"],
      };
    }

    const overlap = findOverlappingPricePromotionPair(promotions);
    if (overlap) {
      const [first, second] = overlap;
      return {
        ok: false,
        status: 400,
        error:
          `Only one automatic price promotion can be active for ${String(first.linkedService).trim()} at a time. ` +
          `"${first.name}" overlaps with "${second.name}". Adjust the dates or disable automatic send on one promotion.`,
        invalidKeys: ["promotions"],
      };
    }
  }

  return { ok: true, updates, keys };
}

router.post("/automated-follow-up/translations", async (req, res) => {
  try {
    if (Array.isArray(req.body?.messages)) {
      const messages = req.body.messages.map((message) =>
        typeof message === "string" ? message.trim() : ""
      );
      if (
        messages.length < 1 ||
        messages.length > followUpTranslationService.MAX_TRANSLATION_BATCH ||
        messages.some((message) => !message || message.length > 1000)
      ) {
        return res.status(400).json({
          error: `Send 1 to ${followUpTranslationService.MAX_TRANSLATION_BATCH} follow-up messages, each under 1,000 characters.`,
        });
      }
      const translations = await followUpTranslationService.translateFollowUps(messages);
      return res.json({ translations });
    }

    const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!message || message.length > 1000) {
      return res.status(400).json({
        error: "Enter a follow-up message under 1,000 characters first.",
      });
    }

    const translations = await followUpTranslationService.translateFollowUp(message);
    res.json({ translations });
  } catch (err) {
    console.error("Failed to translate automated follow-up:", err);
    res.status(502).json({
      error: "The translations could not be generated. Please try again.",
    });
  }
});

// Administrator review records evidence, never sends or resets a gate.
router.get("/automated-follow-up/secondary-inbox-review/:contactId", async (req,res)=>{
  try {
    res.json(await require("../services/whatsappSecondaryInboxReviewService").inspect({contactId:req.params.contactId}));
  } catch(error){res.status(error.status||503).json({error:error.status?error.message:"Billing review unavailable."});}
});
router.post("/automated-follow-up/secondary-inbox-review/:contactId", async (req,res)=>{
  try {
    res.json(await require("../services/whatsappSecondaryInboxReviewService").approve({
      contactId:req.params.contactId,actor:req.user?.username,
      reservationId:req.body?.reservationId,reason:req.body?.reason,
      nonDeliveryChecked:req.body?.nonDeliveryChecked===true,
      billingNoChargeChecked:req.body?.billingNoChargeChecked===true,
    }));
  } catch(error){res.status(error.status||503).json({error:error.status?error.message:"Billing review unavailable."});}
});

// Operational override; it does not change Meta pricing evidence or waive billing.
router.post("/automated-follow-up/free-only-reconcile", async (req, res) => {
  try {
    const result = await require("../services/whatsappFreeOnlyReconciliationService").reconcile({
      actor: req.user?.username,
      reservationId: req.body?.reservationId,
      reason: req.body?.reason,
      confirmedBillingHub: req.body?.confirmedBillingHub === true,
    });
    res.json(result);
  } catch (error) {
    console.error("[WhatsApp free-only] Reconciliation rejected:", error);
    res.status(error.status || 503).json({
      error: error.message || "Billing reconciliation failed.",
      code: error.code || "billing_reconciliation_unavailable",
    });
  }
});

// Template configuration is scoped to the authenticated clinic deployment.
// Reuse the same Meta catalog and media validation as Inbox. No contact data
// or template-send permissions are needed for this read-only configuration API.
router.get("/automated-follow-up/standalone-pricing-status", async (req,res)=>{
  const config=configRepo.getConfig();
  if(!/^Neutro\s+Sense\b/iu.test(String(config.businessName||config.clinicName||"")))
    return res.status(404).json({error:"Standalone pricing is not configured for this clinic."});
  try{
    const active=require("../services/standalonePricingReminderService").settings(process.env,config);
    const summary=await require("../db/standalonePricingReminderRepo").getStatusSummary();
    res.json({enabled:Boolean(active),senderKeys:active?.senderKeys||[],
      activatedAt:active?.activatedAt||null,...summary});
  }catch(error){
    res.status(503).json({error:"Standalone pricing status could not be verified."});
  }
});

router.get("/automated-follow-up/template-catalog", async (req, res) => {
  const catalog = await whatsappTemplate.listApprovedTemplates({
    force: String(req.query.refresh || "").toLowerCase() === "true",
  });
  if (!catalog.success) {
    return res.status(catalog.code === "template_catalog_not_configured" ? 503 : 502)
      .json({ error: catalog.error, code: catalog.code });
  }
  const config = configRepo.getConfig();
  const options = whatsappTemplateMedia.listReusableMedia({ config });
  const shared = options.map((item) => ({
    id: item.id, label: item.label, format: item.format,
    mediaKey: item.format === "VIDEO" ? item.mediaKey : null,
    imageId: item.format === "IMAGE" ? item.imageId : null,
    serviceName: item.serviceName || null,
    compatibleTemplates: catalog.templates.filter((template) =>
      template.category === "MARKETING" &&
      whatsappTemplateMedia.isTemplateCompatible(template.name, item)
    ).map((template) => template.name).filter((name, i, all) => all.indexOf(name) === i),
  }));
  // Previously saved R2 attachments must remain selectable even when they
  // no longer appear in current promotional or standard follow-up media.
  const seenKeys = new Set(shared.map((item) => item.mediaKey).filter(Boolean));
  for (const rule of config?.automatedFollowUp?.freeEntry?.templateRules || []) {
    const key = String(rule.mediaKey || "").trim();
    if (!key || seenKeys.has(key) || !mediaStorage.isSharedFollowUpConfigKey(key) ||
        !/\.(?:jpe?g|png|mp4)$/i.test(key)) continue;
    seenKeys.add(key);
    shared.push({
      id: "configured:" + crypto.createHash("sha256").update(key).digest("hex").slice(0, 24),
      label: "Previously attached template media", mediaKey: key,
      serviceName: rule.serviceName || null,
      format: /\.mp4$/i.test(key) ? "VIDEO" : "IMAGE",
    });
  }
  res.set("Cache-Control", "private, no-store");
  return res.json({ templates: catalog.templates, reusableMedia: shared, cached: catalog.cached === true });
});

// Images use the same clinic-owned shared R2 namespace as validated follow-up
// videos; no public URL, permanent per-send copies, or Meta send occurs here.
router.post("/automated-follow-up/template-media-image", handleImageUpload, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Choose a JPEG or PNG image." });
  if (!mediaStorage.isStorageConfigured()) {
    return res.status(503).json({ error: "Clinic media storage is not configured." });
  }
  try {
    const buffer = await whatsappTemplateMedia.prepareImage(req.file.buffer, req.file.mimetype);
    const key = await mediaStorage.uploadMedia(buffer, req.file.mimetype, { contactId: "follow-up-config" });
    const previewUrl = mediaStorage.createPresignedGetUrl(key, { expiresSeconds: 5 * 60 });
    return res.status(201).json({ key, previewUrl, filename: req.file.originalname, format: "IMAGE" });
  } catch (err) {
    if (err.code === "invalid_template_media") return res.status(400).json({ error: err.message });
    console.error("Template image upload failed:", err);
    return res.status(500).json({ error: "Could not store the image." });
  }
});

router.post("/automated-follow-up/template-library-image", async (req, res) => {
  if (!mediaStorage.isStorageConfigured()) {
    return res.status(503).json({ error: "Clinic media storage is not configured." });
  }
  const selectionId = String(req.body?.selectionId || "");
  const option = whatsappTemplateMedia.listReusableMedia({ config: configRepo.getConfig() })
    .find((item) => item.id === selectionId && item.format === "IMAGE");
  if (!option) return res.status(400).json({ error: "Choose a currently available clinic pricing image." });
  try {
    const image = await promoImagesRepo.getPublicImage(option.imageId);
    if (!image || !["image/jpeg", "image/png"].includes(image.mime_type) ||
        typeof image.data !== "string" || image.data.length > 7_000_000) {
      return res.status(400).json({ error: "That pricing image is no longer available." });
    }
    const buffer = await whatsappTemplateMedia.prepareImage(
      Buffer.from(image.data, "base64"), image.mime_type
    );
    const key = await mediaStorage.uploadMedia(buffer, image.mime_type, {
      contactId: "follow-up-config",
      metadata: { "clinic-promo-image-id": String(option.imageId) },
    });
    const previewUrl = mediaStorage.createPresignedGetUrl(key, { expiresSeconds: 5 * 60 });
    return res.status(201).json({
      key, previewUrl, filename: option.filename, format: "IMAGE",
      mediaSourceId: option.id,
    });
  } catch (err) {
    if (err.code === "invalid_template_media") return res.status(400).json({ error: err.message });
    console.error("Template library image selection failed:", err);
    return res.status(500).json({ error: "Could not prepare the selected pricing image." });
  }
});

// Reusing an existing follow-up video still requires server-side MP4 codec
// verification. The old setting's filename/checkbox does not prove H.264/AAC.
router.post("/automated-follow-up/template-library-video", async (req, res) => {
  if (!mediaStorage.isStorageConfigured()) {
    return res.status(503).json({ error: "Clinic media storage is not configured." });
  }
  const selectionId = String(req.body?.selectionId || "");
  const config = configRepo.getConfig();
  const selected = whatsappTemplateMedia.listReusableMedia({ config })
    .find((item) => item.id === selectionId && item.format === "VIDEO");
  const prefix = mediaStorage.getMediaIsolationStatus().prefix;
  if (!selected || !prefix ||
      !String(selected.mediaKey || "").startsWith(`${prefix}/messages/follow-up-config/`)) {
    return res.status(400).json({ error: "Choose an isolated clinic video or upload a new H.264 MP4." });
  }
  try {
    const verified = await whatsappTemplateMedia.resolveReusableMedia(selectionId, "VIDEO", { config });
    const previewUrl = mediaStorage.createPresignedGetUrl(verified.mediaKey, { expiresSeconds: 5 * 60 });
    res.set("Cache-Control", "private, no-store");
    return res.json({
      key: verified.mediaKey, mediaSourceId: selectionId,
      videoCodecVerified: true, previewUrl, filename: verified.filename, format: "VIDEO",
    });
  } catch (err) {
    if (err.code === "invalid_template_media" || err.code === "reusable_media_unavailable") {
      return res.status(400).json({ error: err.message || "Video failed validation." });
    }
    console.error("Reusable follow-up video validation failed:", err);
    return res.status(503).json({ error: "Could not verify the selected video. No attachment was saved." });
  }
});

router.get("/automated-follow-up/template-media-preview", (req, res) => {
  const key = String(req.query.key || "").trim();
  if (!key || key.length > 1024 ||
      !mediaStorage.isReferencedClinicFollowUpMediaKey(key, configRepo.getConfig()) ||
      !/\.(?:jpe?g|png|mp4)$/i.test(key)) return res.status(404).send("Not found");
  if (!mediaStorage.isStorageConfigured()) return res.status(503).send("Clinic media storage is not configured.");
  try {
    const url = mediaStorage.createPresignedGetUrl(key, { expiresSeconds: 5 * 60 });
    res.set("Cache-Control", "private, no-store");
    res.set("Referrer-Policy", "no-referrer");
    return res.redirect(302, url);
  } catch (err) {
    console.error("Follow-up template preview link failed:", err);
    return res.status(500).send("Could not preview this clinic media.");
  }
});

router.get("/automated-follow-up/free-entry-status", async (_req, res) => {
  try {
    const report = await freeEntryReportRepo.summarize();
    const followUpConfig = configRepo.getConfig().automatedFollowUp || {};
    const clinic = followUpConfig.freeEntry;
    const freeOnly = followUpConfig.whatsappFreeOnly || {};
    // Meta's callbacks, not the local send result, provide billing evidence.
    // Monitor the whole WhatsApp account, including staff and AI replies.
    const billing = await require("../db/db").pool.query(
      `SELECT COUNT(*)::integer AS total_billable,
         COUNT(*) FILTER (WHERE updated_at >= $1::timestamptz
           AND NOT EXISTS(SELECT 1 FROM whatsapp_24h_service_reply_exceptions ex
             WHERE ex.wamid=whatsapp_free_entry_pricing_evidence.wamid AND ex.status='accepted'
              AND whatsapp_free_entry_pricing_evidence.pricing_type='regular'
              AND whatsapp_free_entry_pricing_evidence.pricing_category='service'))::integer AS since_switch,
         COUNT(*) FILTER (WHERE updated_at >= $1::timestamptz
           AND EXISTS(SELECT 1 FROM whatsapp_24h_service_reply_exceptions ex
             WHERE ex.wamid=whatsapp_free_entry_pricing_evidence.wamid AND ex.status='accepted'
              AND whatsapp_free_entry_pricing_evidence.pricing_type='regular'
              AND whatsapp_free_entry_pricing_evidence.pricing_category='service'))::integer AS allowed_service_charges,
         MAX(updated_at) AS most_recent_billable_at
       FROM whatsapp_free_entry_pricing_evidence WHERE billable=true`,
      [freeOnly.enabled === true && freeOnly.activatedAt
        ? freeOnly.activatedAt : "9999-01-01T00:00:00Z"]
    );
    const freeOnlyAccount = String(process.env.WHATSAPP_PHONE_NUMBER_ID || "").trim();
    const db = require("../db/db").pool;
    const zeroCostGuard = require("../services/whatsappZeroCostGuard");
    const [gate, blocked, queuedAlerts, sevenDayEvidence] = freeOnlyAccount
      ? await Promise.all([
          db.query(`SELECT status,updated_at,reservation_id,wamid IS NOT NULL AS has_message_id
             FROM whatsapp_free_only_send_gate WHERE phone_number_id=$1`,[freeOnlyAccount]),
          db.query(`SELECT reason,SUM(count)::integer AS blocked_count,MAX(last_at) AS last_blocked_at
             FROM whatsapp_free_only_block_events WHERE phone_number_id=$1
             GROUP BY reason ORDER BY MAX(last_at) DESC LIMIT 8`,[freeOnlyAccount]),
          db.query(`SELECT COUNT(*) FILTER (WHERE sent_at IS NULL)::integer AS pending,
             COUNT(*)::integer AS total
             FROM whatsapp_free_only_billing_alerts alerts WHERE phone_number_id=$1
               AND observed_at >= $2::timestamptz
               AND NOT EXISTS(SELECT 1 FROM whatsapp_24h_service_reply_exceptions ex
                              WHERE ex.wamid=alerts.wamid AND ex.status='accepted'
                                AND EXISTS(SELECT 1 FROM whatsapp_free_entry_pricing_evidence receipt
                                  WHERE receipt.wamid=alerts.wamid AND receipt.billable=true
                                    AND receipt.pricing_type='regular'
                                    AND receipt.pricing_category='service'))`,
            [freeOnlyAccount,freeOnly.enabled === true && freeOnly.activatedAt
              ? freeOnly.activatedAt : "9999-01-01T00:00:00Z"]),
          db.query(require("../services/whatsappZeroCostGuard").SEVEN_DAY_PROOF_SQL),
        ])
      : [{rows:[]},{rows:[]},{rows:[]},{rows:[]}];
    return res.json({
      ...report,
      freeOnlyEnabled: freeOnly.enabled === true,
      allow24hServiceReplies: freeOnly.allow24hServiceReplies === true,
      allow24hStaffMedia: freeOnly.allow24hStaffMedia === true,
      allow24hAutoFollowUps: freeOnly.allow24hAutoFollowUps === true,
      billingSafety: billing.rows[0],
      freeOnlyGate: gate.rows[0] || { status: "idle" },
      recentBlocks: blocked.rows,
      billingAlerts: queuedAlerts.rows[0] || { pending: 0,total: 0 },
      telegramBillingAlertsEnabled: telegramAlertService.isTelegramEnabled(),
      verifiedPost72h: sevenDayEvidence.rows[0]?.verified === true,
      strictCeilingHours: freeOnly.enabled === true
        ? await zeroCostGuard.authorizedCeilingHours({ database: db })
        : process.env.WHATSAPP_FEP_7DAY_VERIFIED === "true" ? 168 : 72,
      strictSevenDayBlocked: freeOnly.enabled === true &&
        process.env.WHATSAPP_FEP_7DAY_VERIFIED === "true" &&
        sevenDayEvidence.rows[0]?.verified !== true,
      enabledInTools: clinic?.enabled === true,
      enabledOnServer: freeEntryEnabled(),
      automaticRepliesEnabled: require("../services/automaticReplyControl").automatedRepliesEnabled(),
      periodMaxHours: process.env.WHATSAPP_FEP_7DAY_VERIFIED === "true" ? 168 : 72,
      sevenDayVerified: process.env.WHATSAPP_FEP_7DAY_VERIFIED === "true",
      note: "Ad referral does not establish marketing opt-in or guarantee that later Meta sends are free.",
    });
  } catch (error) {
    console.error("Failed to fetch WhatsApp free-entry follow-up status:", error);
    return res.status(503).json({
      error: "Extended follow-up eligibility and billing status could not be checked.",
      code: "free_entry_status_unavailable",
    });
  }
});

router.get("/comment-automation/status", async (req, res) => {
  try {
    const requestBaseUrl = `${req.protocol}://${req.get("host")}`;
    const status = await commentAutomationReadiness.getCommentAutomationReadiness({
      requestBaseUrl,
    });
    res.json(status);
  } catch (err) {
    console.error("Failed to load comment automation channel status:", err);
    res.status(500).json({
      error: "Something went wrong loading comment automation channel status.",
    });
  }
});

router.get("/lead-distribution/status", async (req, res) => {
  try {
    const [accounts, unassigned] = await Promise.all([
      usersRepo.listActiveSalesUsers(),
      leadDistributionRepo.getUnassignedCounts(),
    ]);
    const config = configRepo.getConfig();
    const configuredBranches = (config.branches || [])
      .map((branch) => String(branch?.name || "").trim())
      .filter(Boolean);
    const leadScoringEnabled = config.leadScoring?.enabled === true;
    const telegramSummaryEnabled = telegramAlertService.isTelegramEnabled();

    res.json({
      strategy: "round_robin",
      configuredBranches,
      ...unassigned,
      aiBranchRecording: {
        enabled: leadScoringEnabled || telegramSummaryEnabled,
        leadScoringEnabled,
        telegramSummaryEnabled,
      },
      accounts: accounts.map((user) => ({
        id: user.id,
        username: user.username,
        displayName: user.display_name || user.username,
        branchName: user.branch_name || null,
      })),
    });
  } catch (err) {
    console.error("Failed to load lead distribution status:", err);
    res.status(500).json({ error: "Something went wrong loading lead distribution." });
  }
});

router.post("/lead-distribution/recover-unassigned", async (req, res) => {
  try {
    const config = configRepo.getConfig();
    if (config.leadDistribution?.enabled !== true) {
      return res.status(409).json({
        error: "Enable Automatic Lead Distribution before recovering unassigned leads.",
      });
    }

    const accounts = await usersRepo.listActiveSalesUsers();
    if (accounts.length === 0) {
      return res.status(409).json({
        error: "Add or reactivate an eligible Sales account before recovering unassigned leads.",
      });
    }

    const outcome = await leadDistributionRepo.recoverUnassignedOpenLeads(100);
    res.json(outcome);
  } catch (err) {
    console.error("Failed to recover unassigned leads:", err);
    res.status(500).json({ error: "Something went wrong recovering unassigned leads." });
  }
});

async function saveUploadedImage(
  req,
  res,
  {
    purpose = promoImagesRepo.IMAGE_PURPOSES.PUBLIC_CONFIG,
    privatePreview = false,
  } = {}
) {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "An image file is required." });
    }

    const id = await promoImagesRepo.saveImage(
      req.file.mimetype,
      req.file.buffer.toString("base64"),
      { purpose }
    );

    if (privatePreview) {
      // Same-origin authenticated preview. Do not return a permanent public URL
      // for Before/After media because these images may identify a patient.
      return res.status(201).json({
        url: `/api/config/result-media/image/${id}`,
      });
    }

    const baseUrl = process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get("host")}`;
    return res.status(201).json({ url: `${baseUrl}/promo-images/${id}` });
  } catch (err) {
    console.error("Failed to upload config image:", err);
    return res.status(500).json({ error: "Something went wrong uploading this image." });
  }
}

router.post("/promotions/image", handleImageUpload, (req, res) =>
  saveUploadedImage(req, res)
);
router.post("/result-media/image", handleImageUpload, (req, res) =>
  saveUploadedImage(req, res, {
    purpose: promoImagesRepo.IMAGE_PURPOSES.RESULT_MEDIA,
    privatePreview: true,
  })
);
router.post("/automated-follow-up/image", handleImageUpload, (req, res) =>
  saveUploadedImage(req, res)
);

router.post(
  "/automated-follow-up/video",
  handleFollowUpVideoUpload,
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: "An MP4 video file is required." });
      }
      if (!mediaStorage.isStorageConfigured()) {
        return res.status(503).json({
          error: "Video storage is not configured on this deployment.",
        });
      }

      const prepared = await followUpVideoPreparation.prepareFollowUpVideoFile(
        req.file.path,
        {
          originalBytes: req.file.size,
          // Validation only. Follow-up videos are never compressed/transcoded
          // inside the live Render service.
          ensureWhatsAppCompatible: true,
        }
      );
      const key = await mediaStorage.uploadMedia(
        prepared.buffer,
        "video/mp4",
        { contactId: "follow-up-config" }
      );
      const filename = String(req.file.originalname || "follow-up-video.mp4")
        .replace(/[\\/\0]/g, "")
        .slice(0, 255) || "follow-up-video.mp4";
      // Keep prior settings videos that are still referenced in historical
      // messages (Inbox playback and Retry). Never prune when the DB check
      // fails; a periodic worker can safely retry later.
      followUpMediaReferencesRepo.listReferencedFollowUpConfigVideoKeys()
        .then((referencedKeys) => mediaStorage.pruneStaleFollowUpConfigVideos({
          referencedKeys: [
            ...followUpVideoKeys(configRepo.getConfig().automatedFollowUp),
            ...referencedKeys,
            key,
          ],
        }))
        .catch((err) => {
          console.error("Failed to prune stale follow-up videos after upload:", err);
        });
      return res.status(201).json({
        key,
        filename,
        previewUrl: mediaStorage.createPresignedGetUrl(key, { expiresSeconds: 5 * 60 }),
        compressed: prepared.compressed,
        transcoded: prepared.transcoded === true,
        originalBytes: prepared.originalBytes,
        storedBytes: prepared.storedBytes,
      });
    } catch (err) {
      const clientErrors = new Set([
        "INVALID_FOLLOW_UP_VIDEO",
        "WHATSAPP_VIDEO_TOO_LARGE",
        "WHATSAPP_VIDEO_CODEC_UNSUPPORTED",
      ]);
      if (clientErrors.has(err?.code)) {
        return res.status(400).json({ error: err.message, code: err.code });
      }
      if (err?.code === "VIDEO_VALIDATION_UNAVAILABLE") {
        return res.status(503).json({ error: err.message, code: err.code });
      }
      console.error("Failed to upload automated follow-up video:", err);
      return res.status(500).json({
        error: "Something went wrong validating this video.",
      });
    } finally {
      if (req.file?.path) {
        await fs.unlink(req.file.path).catch(() => {});
      }
    }
  }
);

router.post("/automated-follow-up/voice", handleFollowUpVoiceUpload, async (req, res) => {
  let previewKey = "";
  try {
    const language = String(req.body?.language || "").trim();
    if (!VOICE_LANGUAGES.includes(language)) {
      return res.status(400).json({ error: "Choose Chinese, English or Malay before uploading." });
    }
    if (!req.file?.buffer?.length) return res.status(400).json({ error: "Choose a recorded voice message." });
    if (!mediaStorage.isStorageConfigured()) return res.status(503).json({ error: "Private voice storage is not configured." });
    if (!mediaStorage.getMediaIsolationStatus().prefix) return res.status(503).json({ error: "Voice follow-ups require a configured CLIENT_SLUG for private storage." });
    const converted = await convertToWhatsAppVoice(req.file.buffer, req.file.mimetype, { rejectOverlength: true });
    if (!converted?.whatsapp?.buffer?.length || !converted?.playback?.buffer?.length) {
      return res.status(400).json({ error: "This recording could not be converted to a WhatsApp voice note." });
    }
    // Only the transcription of the *actual* uploaded audio can authorize a
    // scheduled recording. A staff-supplied caption must never substitute it.
    const transcript = await transcribeStaffAudio(converted.playback.buffer, "audio/mpeg");
    if (!transcript || unsafeVoiceTranscript(transcript)) {
      return res.status(422).json({
        error: !transcript
          ? "Could not transcribe the recording. Try a clearer voice recording."
          : "Recording contains a price, unsafe claim or excessive text. Please re-record a safe follow-up.",
      });
    }

    previewKey = await mediaStorage.uploadMedia(converted.playback.buffer, "audio/mpeg", {
      contactId: "follow-up-config",
    });
    const key = await mediaStorage.uploadMedia(converted.whatsapp.buffer, "audio/ogg", {
      contactId: "follow-up-config",
      metadata: {
        voicelanguage: language,
        voicepreviewkey: previewKey,
        voicetranscripthash: voiceTranscriptDigest(transcript, language, previewKey),
        // Anchored in the original OGG object's upload-time metadata. The
        // social MP3 must match this byte digest before Meta ever receives it.
        voicepreviewsha256: crypto.createHash("sha256")
          .update(converted.playback.buffer).digest("hex"),
      },
    });
    return res.status(201).json({
      key,
      previewKey,
      transcript: transcript.trim(),
      language,
      approved: false,
      filename: String(req.file.originalname || "voice.ogg").replace(/[\\/\0]/g, "").slice(0, 255),
      previewUrl: mediaStorage.createPresignedGetUrl(previewKey, { expiresSeconds: 5 * 60 }),
    });
  } catch (error) {
    if (previewKey) {
      mediaStorage.deleteMedia(previewKey).catch(err =>
        console.warn("Could not remove incomplete voice preview:", err.message));
    }
    if (error?.code === "VOICE_TOO_LONG") return res.status(400).json({ error: error.message, code: error.code });
    console.error("Failed to upload follow-up voice:", error);
    return res.status(500).json({ error: "Unable to save voice recording." });
  }
});

router.get("/automated-follow-up/voice-preview", async (req, res) => {
  try {
    const key = String(req.query.key || "").trim();
    const config = configRepo.getConfig();
    if (!validVoiceAssetKey(key, "mp3", mediaStorage) ||
        !mediaStorage.isReferencedClinicFollowUpMediaKey(key, config)) {
      return res.status(404).send("Not found");
    }
    if (!mediaStorage.isStorageConfigured()) return res.status(503).send("Voice storage unavailable");
    const url = mediaStorage.createPresignedGetUrl(key, { expiresSeconds: 5 * 60 });
    res.set("Cache-Control", "private, no-store");
    res.set("Referrer-Policy", "no-referrer");
    return res.redirect(302, url);
  } catch (error) {
    console.error("Failed to preview follow-up voice:", error);
    return res.status(500).send("Unable to load voice preview");
  }
});

router.get("/automated-follow-up/video-preview", async (req, res) => {
  try {
    const key = String(req.query.key || "").trim();
    if (!key || !isFollowUpVideoKey(key)) {
      return res.status(404).send("Not found");
    }
    if (!mediaStorage.isStorageConfigured()) {
      return res.status(503).send("Video storage is not configured.");
    }

    // Keep the permanent R2 object private, but let the authenticated staff
    // browser stream it directly for a few minutes. This avoids proxying up to
    // 16MB through Render just to render the Tools preview and preserves R2
    // byte-range playback/seeking.
    const url = mediaStorage.createPresignedGetUrl(key, {
      expiresSeconds: 5 * 60,
    });
    res.set("Cache-Control", "private, no-store");
    res.set("Referrer-Policy", "no-referrer");
    return res.redirect(302, url);
  } catch (err) {
    console.error("Failed to create private follow-up video preview:", err);
    return res.status(500).send("Something went wrong.");
  }
});

router.get("/result-media/image/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(404).send("Not found");
    }

    const image = await promoImagesRepo.getImage(id);
    if (
      !image ||
      image.purpose !== promoImagesRepo.IMAGE_PURPOSES.RESULT_MEDIA
    ) {
      return res.status(404).send("Not found");
    }

    res.set("Content-Type", image.mime_type);
    res.set("Cache-Control", "private, no-store");
    return res.send(Buffer.from(image.data, "base64"));
  } catch (err) {
    console.error("Failed to serve private result media:", err);
    return res.status(500).send("Something went wrong.");
  }
});

router.delete("/promotions/image/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: "Invalid image id." });
    }

    await promoImagesRepo.deleteImage(id);
    res.status(204).end();
  } catch (err) {
    console.error("Failed to delete promo image:", err);
    res.status(500).json({ error: "Something went wrong deleting this image." });
  }
});

router.get("/", async (req, res) => {
  try {
    res.json(decorateConfig(configRepo.getConfig()));
  } catch (err) {
    console.error("Failed to load clinic config:", err);
    res.status(500).json({ error: "Something went wrong loading settings." });
  }
});

router.patch("/", async (req, res) => {
  try {
    const currentConfig = configRepo.getConfig();
    const prepared = prepareConfigUpdatePayload(req.body || {}, currentConfig);
    if (!prepared.ok) {
      return res.status(prepared.status || 400).json({
        error: prepared.error,
        unknownKeys: prepared.unknownKeys || undefined,
        invalidKeys: prepared.invalidKeys || undefined,
      });
    }

    const updated = await configRepo.updateConfig(prepared.updates);
    // Follow-up config videos are intentionally not deleted inline here. A
    // worker may already be copying the previous file for an in-flight send.
    // The periodic stale-media worker removes unreferenced settings videos
    // after the grace period instead.
    res.json(decorateConfig(updated));
  } catch (err) {
    const status = Number(err?.status) || 500;
    if (status >= 500) {
      console.error("Failed to update clinic config:", err);
    }
    res.status(status).json({
      error: err?.message || "Something went wrong saving settings.",
      code: err?.code || null,
    });
  }
});

module.exports = router;
module.exports.decorateConfig = decorateConfig;
module.exports.isCommentAutomationConfig = isCommentAutomationConfig;
module.exports.prepareCommentAutomationConfig = prepareCommentAutomationConfig;
module.exports.prepareConfigUpdatePayload = prepareConfigUpdatePayload;
module.exports.prepareLeadScoringConfig = prepareLeadScoringConfig;
module.exports.VALIDATORS = VALIDATORS;
