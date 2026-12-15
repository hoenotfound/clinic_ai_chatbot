import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../context/AuthContext";
import Spinner from "../components/Spinner";
import { ToastContainer, useToasts } from "../components/Toast";
import LeadDistribution from "./LeadDistribution";
import { ApprovedFollowUpTemplatePicker, FollowUpTemplateMediaPicker, supportedForAutomation } from "../components/FollowUpTemplatePicker";
import PricingPromotionReadiness from "../components/PricingPromotionReadiness";
import FollowUpActivity from "../components/FollowUpActivity";
import FollowUpHealth from "../components/FollowUpHealth";
import FollowUpPerformance from "../components/FollowUpPerformance";
import ArielFollowUpRules from "../components/ArielFollowUpRules";
import ArielMediaReview from "../components/ArielMediaReview";

const DEFAULT_FOLLOW_UP = {
  enabled: false,
  delayMinutes: 120,
  timingMode: "after_reply",
  beforeWindowExpiryMinutes: 120,
  triggerMode: "all",
  quietHours: {
    enabled: true,
    start: "00:00",
    end: "07:00",
  },
  messageMode: "fixed",
  aiInstruction: "",
  message: "Hi! Just checking in to see if you still need any help. Feel free to reply whenever you're ready 😊",
  translations: {
    en: "Hi! Just checking in to see if you still need any help. Feel free to reply whenever you're ready 😊",
    ms: "Hai! Saya cuma ingin bertanya sama ada anda masih memerlukan bantuan. Balas sahaja apabila anda sudah bersedia 😊",
    zh: "嗨！想跟进一下，看看您是否还需要任何帮助。方便时回复我们就可以了 😊",
  },
  imageUrl: "",
  videoKey: "",
  videoFilename: "",
  serviceOverrides: [],
  additionalSteps: [],
  freeEntry: { enabled: false, templateName: "", language: "auto", fallbackLanguage: "zh_CN", slotsHours: [26, 50, 74, 98, 122, 162], templateRules: [] },
  pricingReminder: { enabled:false,requirePricingInterest:true,sendBothPelvicPackages:false,enableSocialChannels:false },
  consentRequest: { enabled:false },
  whatsappFreeOnly: { enabled: false, allow24hServiceReplies: false, allow24hAutoFollowUps: false },
};

const DEFAULT_LEAD_SCORING = {
  enabled: false,
  inactivityMinutes: 10,
  maxConversationMinutes: 60,
  maxMessages: 40,
};

const DEFAULT_COMMENT_AUTOMATION = {
  enabled: false,
  facebookEnabled: true,
  instagramEnabled: true,
  publicReplyEnabled: true,
  privateReplyEnabled: true,
  publicReplyStyle: "ai",
  fixedPublicReply: "Thanks for your comment! I’ll send you a private message 😊",
  skipEmojiOnly: true,
  skipNestedReplies: true,
};

const FOLLOW_UP_LANGUAGES = [
  { key: "en", label: "English" },
  { key: "ms", label: "Bahasa Malaysia" },
  { key: "zh", label: "中文" },
];

const MAX_FOLLOW_UP_IMAGE_BYTES = 5 * 1024 * 1024;
const FOLLOW_UP_IMAGE_TYPES = new Set(["image/jpeg", "image/png"]);
const MAX_FOLLOW_UP_VIDEO_BYTES = 16 * 1024 * 1024;
const MAX_FOLLOW_UP_VOICE_BYTES = 8 * 1024 * 1024;

function hasCompleteTranslations(value) {
  return !!value && FOLLOW_UP_LANGUAGES.every(({ key }) => value[key]?.trim());
}

function normalizeTranslations(value, fallbackMessage, useDefaultTranslations = false) {
  if (hasCompleteTranslations(value)) {
    return Object.fromEntries(
      FOLLOW_UP_LANGUAGES.map(({ key }) => [key, value[key]])
    );
  }
  return {
    en: fallbackMessage,
    ms: useDefaultTranslations ? DEFAULT_FOLLOW_UP.translations.ms : "",
    zh: useDefaultTranslations ? DEFAULT_FOLLOW_UP.translations.zh : "",
  };
}

function normalizeServiceOverrides(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const serviceName = String(item?.serviceName || "").trim();
      const message = String(item?.message || "").trim();
      if (!serviceName || !message) return null;
      return {
        serviceName,
        message,
        translations: normalizeTranslations(item?.translations, message),
        imageUrl: String(item?.imageUrl || ""),
        videoKey: String(item?.videoKey || ""),
        videoFilename: String(item?.videoFilename || ""),
        voiceNotes: item?.voiceNotes && typeof item.voiceNotes === "object" ? item.voiceNotes : {},
      };
    })
    .filter(Boolean);
}

function normalizeSequenceStep(value = {}) {
  const message = String(value.message || "").trim();
  const timingMode =
    value.timingMode === "before_window_expiry"
      ? "before_window_expiry"
      : "after_reply";
  const beforeWindowExpiryMinutes =
    Number(value.beforeWindowExpiryMinutes) || 120;
  return {
    delayMinutes:
      timingMode === "before_window_expiry"
        ? 24 * 60 - beforeWindowExpiryMinutes
        : Number(value.delayMinutes) || 120,
    timingMode,
    beforeWindowExpiryMinutes,
    messageMode: value.messageMode === "ai" ? "ai" : "fixed",
    aiInstruction: String(value.aiInstruction || ""),
    message,
    translations: normalizeTranslations(value.translations, message),
    imageUrl: value.imageUrl || "",
    videoKey: value.videoKey || "",
    videoFilename: value.videoFilename || "",
    voiceNotes: value.voiceNotes && typeof value.voiceNotes === "object" ? value.voiceNotes : {},
    serviceOverrides: normalizeServiceOverrides(value.serviceOverrides),
  };
}

function normalizeFollowUpSettings(value = {}) {
  const settings = { ...DEFAULT_FOLLOW_UP, ...value };
  const quietHours = {
    ...DEFAULT_FOLLOW_UP.quietHours,
    ...(value?.quietHours && typeof value.quietHours === "object"
      ? value.quietHours
      : {}),
  };
  const usesDefaultMessage = settings.message === DEFAULT_FOLLOW_UP.message;
  const firstTimingMode =
    settings.timingMode === "before_window_expiry"
      ? "before_window_expiry"
      : "after_reply";
  const firstBeforeWindowExpiryMinutes =
    Number(settings.beforeWindowExpiryMinutes) ||
    DEFAULT_FOLLOW_UP.beforeWindowExpiryMinutes;
  const firstStep = {
    delayMinutes:
      firstTimingMode === "before_window_expiry"
        ? 24 * 60 - firstBeforeWindowExpiryMinutes
        : Number(settings.delayMinutes) || DEFAULT_FOLLOW_UP.delayMinutes,
    timingMode: firstTimingMode,
    beforeWindowExpiryMinutes: firstBeforeWindowExpiryMinutes,
    messageMode: settings.messageMode === "ai" ? "ai" : "fixed",
    aiInstruction: String(settings.aiInstruction || ""),
    message: settings.message || DEFAULT_FOLLOW_UP.message,
    translations: normalizeTranslations(
      value.translations,
      settings.message || DEFAULT_FOLLOW_UP.message,
      usesDefaultMessage
    ),
    imageUrl: settings.imageUrl || "",
    videoKey: settings.videoKey || "",
    videoFilename: settings.videoFilename || "",
    voiceNotes: settings.voiceNotes && typeof settings.voiceNotes === "object" ? settings.voiceNotes : {},
    serviceOverrides: normalizeServiceOverrides(value.serviceOverrides),
  };

  return {
    ...settings,
    quietHours: {
      enabled: quietHours.enabled !== false,
      start: String(quietHours.start || DEFAULT_FOLLOW_UP.quietHours.start),
      end: String(quietHours.end || DEFAULT_FOLLOW_UP.quietHours.end),
    },
    ...firstStep,
    additionalSteps: Array.isArray(value.additionalSteps)
      ? value.additionalSteps.slice(0, 2).map(normalizeSequenceStep)
      : [],
    freeEntry: {
      enabled: value?.freeEntry?.enabled === true,
      templateName: String(value?.freeEntry?.templateName || ""),
      language: String(value?.freeEntry?.language || "auto"),
      fallbackLanguage: String(value?.freeEntry?.fallbackLanguage || "zh_CN"),
      templateRules: Array.isArray(value?.freeEntry?.templateRules) ? value.freeEntry.templateRules.map((rule) => ({
        slotHours: Number(rule.slotHours),
        serviceName: String(rule.serviceName || ""),
        templateName: String(rule.templateName || ""),
        mediaUrl: String(rule.mediaUrl || ""),
        mediaKey: String(rule.mediaKey || ""),
        mediaSourceId: String(rule.mediaSourceId || ""),
        videoCodecVerified: rule.videoCodecVerified === true,
      })) : [],
      slotsHours: Array.isArray(value?.freeEntry?.slotsHours)
        ? value.freeEntry.slotsHours.map(Number)
        : [26, 50, 74, 98, 122, 162],
    },
    whatsappFreeOnly: {
      enabled: value?.whatsappFreeOnly?.enabled === true,
      allow24hServiceReplies: value?.whatsappFreeOnly?.allow24hServiceReplies === true,
      allow24hStaffMedia: value?.whatsappFreeOnly?.allow24hStaffMedia === true,
      allow24hAutoFollowUps: value?.whatsappFreeOnly?.allow24hAutoFollowUps === true,
    },
    consentRequest: { enabled: value?.consentRequest?.enabled === true },
    pricingReminder: {
      enabled:value?.pricingReminder?.enabled === true,
      requirePricingInterest:value?.pricingReminder?.requirePricingInterest !== false,
      sendBothPelvicPackages:value?.pricingReminder?.sendBothPelvicPackages === true,
      enableSocialChannels:value?.pricingReminder?.enableSocialChannels === true,
    },
  };
}

function followUpFormFromSettings(value = {}) {
  const settings = normalizeFollowUpSettings(value);
  return {
    enabled: !!settings.enabled,
    triggerMode: settings.triggerMode === "staff" ? "staff" : "all",
    quietHours: settings.quietHours,
    delayMinutes: settings.delayMinutes,
    timingMode: settings.timingMode,
    beforeWindowExpiryMinutes: settings.beforeWindowExpiryMinutes,
    messageMode: settings.messageMode,
    aiInstruction: settings.aiInstruction,
    message: settings.message,
    translations: settings.translations,
    imageUrl: settings.imageUrl,
    videoKey: settings.videoKey,
    videoFilename: settings.videoFilename,
    voiceNotes: settings.voiceNotes,
    serviceOverrides: settings.serviceOverrides,
    additionalSteps: settings.additionalSteps,
    freeEntry: settings.freeEntry,
    whatsappFreeOnly: settings.whatsappFreeOnly,
    pricingReminder: settings.pricingReminder,
    consentRequest: settings.consentRequest,
  };
}

function comparableFollowUp(value = {}) {
  const settings = followUpFormFromSettings(value);
  return {
    ...settings,
    delayMinutes: Number(settings.delayMinutes),
    additionalSteps: settings.additionalSteps.map((step) => ({
      ...step,
      delayMinutes: Number(step.delayMinutes),
    })),
  };
}

function scoringFormFromSettings(value = {}) {
  const settings = { ...DEFAULT_LEAD_SCORING, ...value };
  return {
    enabled: !!settings.enabled,
    inactivityMinutes: Number(settings.inactivityMinutes),
    maxConversationMinutes: Number(settings.maxConversationMinutes),
    maxMessages: Number(settings.maxMessages),
  };
}

function commentFormFromSettings(value = {}) {
  const settings = { ...DEFAULT_COMMENT_AUTOMATION, ...value };
  return {
    enabled: !!settings.enabled,
    facebookEnabled: settings.facebookEnabled !== false,
    instagramEnabled: settings.instagramEnabled !== false,
    publicReplyEnabled: settings.publicReplyEnabled !== false,
    privateReplyEnabled: settings.privateReplyEnabled !== false,
    publicReplyStyle: settings.publicReplyStyle === "fixed" ? "fixed" : "ai",
    fixedPublicReply: settings.fixedPublicReply || DEFAULT_COMMENT_AUTOMATION.fixedPublicReply,
    skipEmojiOnly: settings.skipEmojiOnly !== false,
    skipNestedReplies: settings.skipNestedReplies !== false,
  };
}

function toolFromQuery(value) {
  if (value === "comment-automation") return "commentAutomation";
  if (value === "lead-temperature") return "leadScoring";
  if (value === "lead-distribution") return "leadDistribution";
  return "followUp";
}

function queryForTool(tool) {
  if (tool === "commentAutomation") return "comment-automation";
  if (tool === "leadScoring") return "lead-temperature";
  if (tool === "leadDistribution") return "lead-distribution";
  return "";
}

export default function Tools() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTool = toolFromQuery(searchParams.get("tool"));
  const [config, setConfig] = useState(null);
  const [form, setForm] = useState(DEFAULT_FOLLOW_UP);
  const [scoringForm, setScoringForm] = useState(DEFAULT_LEAD_SCORING);
  const [commentForm, setCommentForm] = useState(DEFAULT_COMMENT_AUTOMATION);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [freeOnlyImpactConfirmed, setFreeOnlyImpactConfirmed] = useState(false);
  const [followUpSaveIssue, setFollowUpSaveIssue] = useState(null);
  const [scoringSaving, setScoringSaving] = useState(false);
  const [commentSaving, setCommentSaving] = useState(false);
  const [commentChannelStatus, setCommentChannelStatus] = useState(null);
  const [commentStatusLoading, setCommentStatusLoading] = useState(false);
  const [commentStatusError, setCommentStatusError] = useState("");
  const [translating, setTranslating] = useState(false);
  const [translationLanguage, setTranslationLanguage] = useState("en");
  const [translationsSource, setTranslationsSource] = useState(DEFAULT_FOLLOW_UP.message);
  const [manualTranslationEdits, setManualTranslationEdits] = useState([]);
  const [reviewTranslations, setReviewTranslations] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const [uploadingVoice, setUploadingVoice] = useState(false);
  const [voicePreviewUrls, setVoicePreviewUrls] = useState({});
  const [distributionDirty, setDistributionDirty] = useState(false);
  const [distributionActive, setDistributionActive] = useState(false);
  const { user, permissions } = useAuth();
  const { toasts, showToast, dismissToast } = useToasts();

  useEffect(() => {
    let cancelled = false;
    api
      .getConfig()
      .then((data) => {
        if (cancelled) return;
        const followUp = followUpFormFromSettings(data.automatedFollowUp);
        const scoring = scoringFormFromSettings(data.leadScoring);
        const comments = commentFormFromSettings(data.commentAutomation);
        setConfig(data);
        setForm(followUp);
        setScoringForm(scoring);
        setCommentForm(comments);
        setTranslationsSource(followUp.message);
        setManualTranslationEdits([]);
        setDistributionActive(Boolean(data.leadDistribution?.enabled));
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err.message || "Failed to load tools.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loadCommentChannelStatus = useCallback(async () => {
    setCommentStatusLoading(true);
    setCommentStatusError("");
    try {
      const status = await api.getCommentAutomationStatus();
      setCommentChannelStatus(status);
      return status;
    } catch (err) {
      setCommentStatusError(err.message || "Couldn't load channel status.");
      return null;
    } finally {
      setCommentStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeTool !== "commentAutomation") return;
    loadCommentChannelStatus();
  }, [activeTool, loadCommentChannelStatus]);

  const savedSettings = normalizeFollowUpSettings(config?.automatedFollowUp);
  const savedEnabled = !!savedSettings.enabled;
  const savedScoring = { ...DEFAULT_LEAD_SCORING, ...(config?.leadScoring || {}) };
  const hasUnsavedScoringChanges =
    scoringForm.enabled !== !!savedScoring.enabled ||
    Number(scoringForm.inactivityMinutes) !== Number(savedScoring.inactivityMinutes) ||
    Number(scoringForm.maxConversationMinutes) !== Number(savedScoring.maxConversationMinutes) ||
    Number(scoringForm.maxMessages) !== Number(savedScoring.maxMessages);
  const savedCommentSettings = commentFormFromSettings(config?.commentAutomation);
  const hasUnsavedCommentChanges =
    Object.keys(DEFAULT_COMMENT_AUTOMATION).some(
      (key) => key !== "activatedAt" && commentForm[key] !== savedCommentSettings[key]
    );
  const hasUnsavedChanges =
    JSON.stringify(comparableFollowUp(form)) !==
    JSON.stringify(comparableFollowUp(config?.automatedFollowUp));
  const translationsNeedRefresh =
    form.message.trim() !== translationsSource || !hasCompleteTranslations(form.translations);
  const translationReadyCount = FOLLOW_UP_LANGUAGES.filter(({ key }) => form.translations[key]?.trim()).length;
  const activeLanguage = FOLLOW_UP_LANGUAGES.find(({ key }) => key === translationLanguage);

  function currentToolHasUnsavedChanges() {
    if (activeTool === "followUp") return hasUnsavedChanges;
    if (activeTool === "commentAutomation") return hasUnsavedCommentChanges;
    if (activeTool === "leadScoring") return hasUnsavedScoringChanges;
    if (activeTool === "leadDistribution") return distributionDirty;
    return false;
  }

  function discardCurrentToolChanges() {
    if (activeTool === "followUp") {
      const saved = followUpFormFromSettings(config?.automatedFollowUp);
      setForm(saved);
      setFreeOnlyImpactConfirmed(false);
      setTranslationsSource(saved.message);
      setManualTranslationEdits([]);
      setReviewTranslations(false);
      setTranslationLanguage("en");
      return;
    }
    if (activeTool === "commentAutomation") {
      setCommentForm(commentFormFromSettings(config?.commentAutomation));
      return;
    }
    if (activeTool === "leadScoring") {
      setScoringForm(scoringFormFromSettings(config?.leadScoring));
      return;
    }
    if (activeTool === "leadDistribution") {
      setDistributionDirty(false);
    }
  }

  function selectTool(tool) {
    if (tool === activeTool) return;
    if (currentToolHasUnsavedChanges()) {
      const leave = window.confirm("You have unsaved changes in this tool. Leave without saving them?");
      if (!leave) return;
      discardCurrentToolChanges();
    }
    const next = new URLSearchParams(searchParams);
    const queryValue = queryForTool(tool);
    if (queryValue) next.set("tool", queryValue);
    else next.delete("tool");
    setSearchParams(next, { replace: true });
  }

  const handleDistributionDirty = useCallback((dirty) => {
    setDistributionDirty(Boolean(dirty));
  }, []);

  const handleDistributionSavedStatus = useCallback((enabled) => {
    setDistributionActive(Boolean(enabled));
  }, []);

  async function requestTranslations(message, { announce = true } = {}) {
    setTranslating(true);
    try {
      const { translations } = await api.translateFollowUp(message);
      if (announce) showToast("Language versions updated.", "info");
      return translations;
    } catch (err) {
      showToast(err.message || "Couldn't generate the language versions.", "error");
      return null;
    } finally {
      setTranslating(false);
    }
  }

  async function requestTranslationBatch(messages) {
    const uniqueMessages = [
      ...new Set(
        messages
          .map((message) => String(message || "").trim())
          .filter(Boolean)
      ),
    ];
    if (!uniqueMessages.length) return new Map();

    setTranslating(true);
    try {
      const generatedByMessage = new Map();
      const chunkSize = 20;
      for (let start = 0; start < uniqueMessages.length; start += chunkSize) {
        const chunk = uniqueMessages.slice(start, start + chunkSize);
        const { translations } = await api.translateFollowUps(chunk);
        if (!Array.isArray(translations) || translations.length !== chunk.length) {
          throw new Error("The translation batch was incomplete.");
        }
        chunk.forEach((message, index) => {
          generatedByMessage.set(message, translations[index]);
        });
      }
      return generatedByMessage;
    } finally {
      setTranslating(false);
    }
  }

  async function handleGenerateTranslations() {
    const message = form.message.trim();
    if (!message) {
      showToast("Add the follow-up message first.", "error");
      return;
    }
    const translations = await requestTranslations(message);
    if (!translations) return;
    setForm((current) => ({ ...current, translations }));
    setTranslationsSource(message);
    setManualTranslationEdits([]);
  }

  async function generateTranslationsForMessage(message) {
    const source = String(message || "").trim();
    if (!source) {
      showToast("Add the message first.", "error");
      return null;
    }
    return requestTranslations(source, { announce: false });
  }

  function handleSourceMessageChange(value) {
    setForm((current) => ({ ...current, message: value }));
    // Any translation edits made before a source-message change belong to the
    // previous source. Only edits made after the latest source change should
    // be preserved when Save auto-generates fresh versions.
    setManualTranslationEdits([]);
  }

  function handleTranslationChange(languageKey, value) {
    setForm((current) => ({
      ...current,
      translations: { ...current.translations, [languageKey]: value },
    }));
    setManualTranslationEdits((current) =>
      current.includes(languageKey) ? current : [...current, languageKey]
    );
  }

  async function uploadFollowUpImage(file) {
    if (!file) return null;
    if (!FOLLOW_UP_IMAGE_TYPES.has(file.type)) {
      showToast("Please choose a JPG or PNG image.", "error");
      return null;
    }
    if (file.size > MAX_FOLLOW_UP_IMAGE_BYTES) {
      showToast("That image is larger than 5MB. Please choose a smaller file.", "error");
      return null;
    }

    setUploadingImage(true);
    try {
      const { url } = await api.uploadFollowUpImage(file);
      return url;
    } catch (err) {
      showToast(err.message || "Couldn't upload that image.", "error");
      return null;
    } finally {
      setUploadingImage(false);
    }
  }

  async function uploadFollowUpVideo(file) {
    if (!file) return null;
    const extension = String(file.name || "").toLowerCase().split(".").pop() || "";
    const mimeType = String(file.type || "").toLowerCase();
    if (
      extension !== "mp4" ||
      (mimeType && mimeType !== "application/octet-stream" && !mimeType.startsWith("video/"))
    ) {
      showToast("Please choose an MP4 video. WhatsApp requires H.264 video with AAC audio.", "error");
      return null;
    }
    if (file.size > MAX_FOLLOW_UP_VIDEO_BYTES) {
      showToast("That video is larger than 16MB. Please compress or export it before uploading.", "error");
      return null;
    }

    setUploadingVideo(true);
    try {
      return await api.uploadFollowUpVideo(file);
    } catch (err) {
      showToast(err.message || "Couldn't upload that video.", "error");
      return null;
    } finally {
      setUploadingVideo(false);
    }
  }

  async function uploadFollowUpVoice(file, language) {
    if (!file) return null;
    const extension = String(file.name || "").toLowerCase().split(".").pop();
    if (!["ogg", "mp3", "m4a", "mp4", "wav", "webm", "aac"].includes(extension)) {
      showToast("Choose an audio recording (MP3, M4A, WAV, OGG or WebM).", "error");
      return null;
    }
    if (file.size > MAX_FOLLOW_UP_VOICE_BYTES || file.size === 0) {
      showToast("Voice recordings must be between 1 byte and 8MB.", "error");
      return null;
    }
    setUploadingVoice(true);
    try {
      const uploaded = await api.uploadFollowUpVoice(file, language);
      if (uploaded?.previewKey && uploaded?.previewUrl) {
        setVoicePreviewUrls(current => ({
          ...current, [uploaded.previewKey]: uploaded.previewUrl,
        }));
      }
      return uploaded;
    } catch (error) {
      showToast(error.message || "Could not upload voice recording.", "error");
      return null;
    } finally {
      setUploadingVoice(false);
    }
  }

  function followUpValidationError() {
    // Keep the existing save checks intact while identifying the editor location.
    const issue = (message, tab = "sequence", stepIndex = null, target = null, ruleIndex = null) =>
      ({ message, tab, stepIndex, target, ruleIndex });
    if (form.freeEntry?.enabled) {
      if (!/^[a-z0-9_]+$/.test(String(form.freeEntry.templateName || ""))) {
        return issue("Enter an approved WhatsApp MARKETING template name before enabling free-entry follow-ups.", "whatsapp");
      }
      if (!Array.isArray(form.freeEntry.slotsHours) || !form.freeEntry.slotsHours.length) {
        return issue("Select an extended WhatsApp follow-up schedule.", "whatsapp");
      }
    }
    const validSlotHours = new Set(form.freeEntry?.slotsHours || []);
    const serviceNames = new Set((config?.services || [])
      .map((service) => normalizeExtendedServiceName(service?.name))
      .filter(Boolean));
    const seenRules = new Set();
    for (const [index, rule] of (form.freeEntry?.templateRules || []).entries()) {
      const slotHours = Number(rule?.slotHours);
      const serviceName = String(rule?.serviceName || "").trim();
      const templateName = String(rule?.templateName || "").trim();
      const invalid = (message) => issue(message, "whatsapp", null, "extended-rule", index);
      if (!validSlotHours.has(slotHours)) {
        return invalid(`Extended rule ${index + 1} uses +${slotHours}h, which is not in the selected schedule. Reassign its time or remove the rule.`);
      }
      if (!serviceName) return invalid(`Choose a treatment for extended rule ${index + 1}.`);
      if (serviceName !== "*" && !serviceNames.has(normalizeExtendedServiceName(serviceName))) {
        return invalid(`Choose a current clinic treatment for extended rule ${index + 1}.`);
      }
      if (!/^[a-z0-9_]+$/.test(templateName)) {
        return invalid(`Choose an approved marketing template for extended rule ${index + 1}.`);
      }
      const key = `${slotHours}:${normalizeExtendedServiceName(serviceName)}`;
      if (seenRules.has(key)) return invalid(`Extended rule ${index + 1} duplicates another rule at this time for this treatment.`);
      seenRules.add(key);
    }
    const quietTimePattern = /^([01]\d|2[0-3]):([0-5]\d)$/;
    const quietStart = String(form.quietHours?.start || "").trim();
    const quietEnd = String(form.quietHours?.end || "").trim();
    if (
      !quietTimePattern.test(quietStart) ||
      !quietTimePattern.test(quietEnd) ||
      quietStart === quietEnd
    ) {
      return issue("Choose two different valid times for follow-up quiet hours.");
    }

    const steps = [
      {
        delayMinutes: form.delayMinutes,
        timingMode: form.timingMode,
        beforeWindowExpiryMinutes: form.beforeWindowExpiryMinutes,
        messageMode: form.messageMode,
        aiInstruction: form.aiInstruction,
        message: form.message,
        imageUrl: form.imageUrl,
        videoKey: form.videoKey,
        voiceNotes: form.voiceNotes,
        serviceOverrides: form.serviceOverrides,
      },
      ...(form.additionalSteps || []),
    ];
    if (steps.length > 3) return issue("You can configure up to 3 follow-ups.");

    const configuredServices = new Set(
      (config?.services || [])
        .map((service) => String(service?.name || "").trim().toLocaleLowerCase())
        .filter(Boolean)
    );
    let previousDelay = 0;
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index];
      const timingMode =
        step.timingMode === "before_window_expiry"
          ? "before_window_expiry"
          : "after_reply";
      const beforeWindowExpiryMinutes = Number(
        step.beforeWindowExpiryMinutes ?? 120
      );
      const delayMinutes =
        timingMode === "before_window_expiry"
          ? 24 * 60 - beforeWindowExpiryMinutes
          : Number(step.delayMinutes);
      const messageMode = step.messageMode === "ai" ? "ai" : "fixed";
      const aiInstruction = String(step.aiInstruction || "").trim();
      const message = String(step.message || "").trim();
      if ([step.imageUrl, step.videoKey, Object.values(step.voiceNotes || {}).some(note => note?.key) ? "voice" : ""].filter(Boolean).length > 1) {
        return issue(`Follow-up ${index + 1} can use only one attachment.`, "sequence", index);
      }
      if (Object.entries(step.voiceNotes || {}).some(([lang, note]) =>
        !["zh", "en", "ms"].includes(lang) || !note?.key || !note?.previewKey ||
        !note?.transcript || note.approved !== true)) {
        return issue(`Listen to and approve every uploaded voice recording in Follow-up ${index + 1}.`, "sequence", index);
      }
      if (
        timingMode === "before_window_expiry" &&
        (
          !Number.isInteger(beforeWindowExpiryMinutes) ||
          beforeWindowExpiryMinutes < 60 ||
          beforeWindowExpiryMinutes > 360
        )
      ) {
        return issue(`Follow-up ${index + 1} needs an expiry offset between 1 and 6 hours.`, "sequence", index);
      }
      if (
        !Number.isInteger(delayMinutes) ||
        delayMinutes < 5 ||
        delayMinutes > 1380
      ) {
        return issue(`Follow-up ${index + 1} needs a delay between 5 minutes and 23 hours.`, "sequence", index);
      }
      if (index > 0 && delayMinutes <= previousDelay) {
        return issue(`Follow-up ${index + 1} must be later than Follow-up ${index}.`, "sequence", index);
      }
      if (!["fixed", "ai"].includes(messageMode)) {
        return issue(`Choose a message type for Follow-up ${index + 1}.`, "sequence", index);
      }
      if (aiInstruction.length > 1000) {
        return issue(`Keep the AI instruction for Follow-up ${index + 1} under 1,000 characters.`, "sequence", index);
      }
      if (!message) {
        return issue(
          messageMode === "ai"
            ? `Add a fallback message for Follow-up ${index + 1}.`
            : `Add a message for Follow-up ${index + 1}.`,
          "sequence", index
        );
      }
      if (message.length > 1000) {
        return issue(`Keep Follow-up ${index + 1} under 1,000 characters.`, "sequence", index);
      }

      const seenServices = new Set();
      for (const override of step.serviceOverrides || []) {
        const serviceName = String(override?.serviceName || "").trim();
        const targetedMessage = String(override?.message || "").trim();
        if (!serviceName || !targetedMessage) {
          return issue(`Complete every targeted service message in Follow-up ${index + 1}.`, "sequence", index, "service");
        }
        if (!configuredServices.has(serviceName.toLocaleLowerCase())) {
          return issue(`${serviceName} is no longer in Services. Remap or remove that targeted follow-up (Follow-up ${index + 1}).`, "sequence", index, "service");
        }
        if (targetedMessage.length > 1000) {
          return issue(`Keep targeted messages in Follow-up ${index + 1} under 1,000 characters.`, "sequence", index, "service");
        }
        if ([override.imageUrl, override.videoKey, Object.values(override.voiceNotes || {}).some(note => note?.key) ? "voice" : ""].filter(Boolean).length > 1) {
          return issue(`${serviceName} in Follow-up ${index + 1} can use only one attachment.`, "sequence", index, "service");
        }
        if (Object.entries(override.voiceNotes || {}).some(([lang, note]) =>
          !["zh", "en", "ms"].includes(lang) || !note?.key || !note?.previewKey ||
          !note?.transcript || note.approved !== true)) {
          return issue(`Listen to and approve ${serviceName}'s voice recording before saving.`, "sequence", index, "service");
        }
        const serviceKey = serviceName.toLocaleLowerCase();
        if (seenServices.has(serviceKey)) {
          return issue(`${serviceName} is targeted more than once in Follow-up ${index + 1}.`, "sequence", index, "service");
        }
        seenServices.add(serviceKey);
      }
      previousDelay = delayMinutes;
    }
    return "";
  }

  function trimmedTranslations(value = {}) {
    return Object.fromEntries(
      FOLLOW_UP_LANGUAGES.map(({ key }) => [
        key,
        String(value?.[key] || "").trim(),
      ])
    );
  }

  function missingTranslationMessages() {
    const messages = [];
    const firstMessage = form.message.trim();
    if (translationsNeedRefresh) messages.push(firstMessage);

    const collectOverrides = (overrides = []) => {
      for (const item of overrides) {
        if (!hasCompleteTranslations(item.translations)) {
          messages.push(String(item.message || "").trim());
        }
      }
    };

    collectOverrides(form.serviceOverrides);
    for (const step of form.additionalSteps || []) {
      if (!hasCompleteTranslations(step.translations)) {
        messages.push(String(step.message || "").trim());
      }
      collectOverrides(step.serviceOverrides);
    }
    return messages.filter(Boolean);
  }

  function preparedServiceOverrides(overrides, generatedByMessage) {
    return (overrides || []).map((item) => {
      const message = item.message.trim();
      const existingTranslations = trimmedTranslations(item.translations);
      const generated = hasCompleteTranslations(item.translations)
        ? null
        : generatedByMessage.get(message);
      if (!hasCompleteTranslations(item.translations) && !generated) {
        throw new Error("Couldn't generate targeted language versions.");
      }
      const translations = Object.fromEntries(
        FOLLOW_UP_LANGUAGES.map(({ key }) => [
          key,
          existingTranslations[key] || generated?.[key] || "",
        ])
      );
      return {
        serviceName: item.serviceName.trim(),
        message,
        translations,
        imageUrl: String(item.imageUrl || "").trim(),
        videoKey: String(item.videoKey || "").trim(),
        videoFilename: String(item.videoFilename || "").trim(),
        voiceNotes: item.voiceNotes || {},
      };
    });
  }

  function preparedAdditionalSteps(steps, generatedByMessage) {
    return (steps || []).map((step) => {
      const message = step.message.trim();
      const existingTranslations = trimmedTranslations(step.translations);
      const generated = hasCompleteTranslations(step.translations)
        ? null
        : generatedByMessage.get(message);
      if (!hasCompleteTranslations(step.translations) && !generated) {
        throw new Error("Couldn't generate sequence language versions.");
      }
      const translations = Object.fromEntries(
        FOLLOW_UP_LANGUAGES.map(({ key }) => [
          key,
          existingTranslations[key] || generated?.[key] || "",
        ])
      );
      const timingMode =
        step.timingMode === "before_window_expiry"
          ? "before_window_expiry"
          : "after_reply";
      const beforeWindowExpiryMinutes = Number(
        step.beforeWindowExpiryMinutes ?? 120
      );
      return {
        delayMinutes:
          timingMode === "before_window_expiry"
            ? 24 * 60 - beforeWindowExpiryMinutes
            : Number(step.delayMinutes),
        timingMode,
        beforeWindowExpiryMinutes,
        messageMode: step.messageMode === "ai" ? "ai" : "fixed",
        aiInstruction: String(step.aiInstruction || "").trim(),
        message,
        translations,
        imageUrl: step.imageUrl || "",
        videoKey: step.videoKey || "",
        videoFilename: step.videoFilename || "",
        voiceNotes: step.voiceNotes || {},
        serviceOverrides: preparedServiceOverrides(
          step.serviceOverrides,
          generatedByMessage
        ),
      };
    });
  }

  async function handleSave() {
    if (form.whatsappFreeOnly?.enabled === true &&
        config?.automatedFollowUp?.whatsappFreeOnly?.enabled !== true &&
        !freeOnlyImpactConfirmed) {
      const message = "Confirm that ordinary/direct enquiries can be blocked and Meta billing is never absolutely guaranteed.";
      setFollowUpSaveIssue({ message, tab: "whatsapp", stepIndex: null });
      showToast(message, "error");
      return;
    }
    const validationError = followUpValidationError();
    if (validationError) {
      setFollowUpSaveIssue(validationError);
      showToast(validationError.message, "error");
      return;
    }
    setFollowUpSaveIssue(null);

    const delayMinutes = Number(form.delayMinutes);
    const message = form.message.trim();

    setSaving(true);
    try {
      const generatedByMessage = await requestTranslationBatch(
        missingTranslationMessages()
      );

      let translations = trimmedTranslations(form.translations);
      if (translationsNeedRefresh) {
        const generated = generatedByMessage.get(message);
        if (!generated) {
          throw new Error("Couldn't generate the main follow-up language versions.");
        }
        translations = Object.fromEntries(
          FOLLOW_UP_LANGUAGES.map(({ key }) => {
            const manualValue = form.translations[key]?.trim() || "";
            const preserveManual =
              manualTranslationEdits.includes(key) && manualValue;
            return [key, preserveManual ? manualValue : generated[key]];
          })
        );
      }

      const serviceOverrides = preparedServiceOverrides(
        form.serviceOverrides,
        generatedByMessage
      );
      const additionalSteps = preparedAdditionalSteps(
        form.additionalSteps,
        generatedByMessage
      );

      const updated = await api.updateConfig({
        automatedFollowUp: {
          enabled: form.enabled,
          delayMinutes:
            form.timingMode === "before_window_expiry"
              ? 24 * 60 - Number(form.beforeWindowExpiryMinutes || 120)
              : delayMinutes,
          timingMode:
            form.timingMode === "before_window_expiry"
              ? "before_window_expiry"
              : "after_reply",
          beforeWindowExpiryMinutes: Number(
            form.beforeWindowExpiryMinutes || 120
          ),
          messageMode: form.messageMode === "ai" ? "ai" : "fixed",
          aiInstruction: String(form.aiInstruction || "").trim(),
          triggerMode: form.triggerMode,
          quietHours: {
            enabled: form.quietHours?.enabled !== false,
            start: String(form.quietHours?.start || "00:00"),
            end: String(form.quietHours?.end || "07:00"),
          },
          message,
          translations,
          imageUrl: form.imageUrl,
          videoKey: form.videoKey,
          videoFilename: form.videoFilename,
          voiceNotes: form.voiceNotes || {},
          serviceOverrides,
          additionalSteps,
          freeEntry: {
            enabled: form.freeEntry?.enabled === true,
            templateName: String(form.freeEntry?.templateName || "").trim(),
            language: String(form.freeEntry?.language || "auto"),
            fallbackLanguage: String(form.freeEntry?.fallbackLanguage || "zh_CN"),
            templateRules: (form.freeEntry?.templateRules || []).map((rule) => ({
              slotHours: Number(rule.slotHours),
              serviceName: rule.serviceName.trim(),
              templateName: rule.templateName.trim(),
              mediaUrl: (rule.mediaUrl || "").trim(),
              mediaKey: (rule.mediaKey || "").trim(),
              ...((rule.mediaSourceId || "").trim()
                ? { mediaSourceId: String(rule.mediaSourceId).trim() } : {}),
              videoCodecVerified: rule.videoCodecVerified === true,
            })),
            slotsHours: Array.isArray(form.freeEntry?.slotsHours) ? form.freeEntry.slotsHours : [26,50,74,98,122,162],
          },
          whatsappFreeOnly: {
             enabled: form.whatsappFreeOnly?.enabled === true,
             allow24hServiceReplies: form.whatsappFreeOnly?.enabled === true && form.whatsappFreeOnly?.allow24hServiceReplies === true,
             acknowledgeImpact: freeOnlyImpactConfirmed,
             acknowledgeServiceReplyCharges: form.whatsappFreeOnly?.allow24hServiceReplies === true,
             allow24hStaffMedia: form.whatsappFreeOnly?.enabled === true && form.whatsappFreeOnly?.allow24hStaffMedia === true,
             acknowledgeStaffMediaCharges: form.whatsappFreeOnly?.allow24hStaffMedia === true,
             allow24hAutoFollowUps: form.whatsappFreeOnly?.enabled === true && form.whatsappFreeOnly?.allow24hAutoFollowUps === true,
             acknowledgeAutoFollowUpCharges: form.whatsappFreeOnly?.allow24hAutoFollowUps === true,
           },
          consentRequest: { enabled:form.consentRequest?.enabled === true },
          pricingReminder: {
            enabled:form.pricingReminder?.enabled === true,
            requirePricingInterest:form.pricingReminder?.requirePricingInterest !== false,
            sendBothPelvicPackages:form.pricingReminder?.sendBothPelvicPackages === true,
            enableSocialChannels:form.pricingReminder?.enableSocialChannels === true,
          },
        },
      });
      const saved = followUpFormFromSettings(updated.automatedFollowUp);
      setConfig(updated);
      setForm(saved);
      setVoicePreviewUrls({});
      setTranslationsSource(saved.message);
      setManualTranslationEdits([]);
      setFollowUpSaveIssue(null);
      showToast(
        saved.enabled
          ? `Automated follow-up sequence is active (${1 + saved.additionalSteps.length} step${saved.additionalSteps.length ? "s" : ""}).`
          : "Automated follow-up is paused.",
        "info"
      );
    } catch (err) {
      showToast(err.message || "Couldn't save the follow-up tool.", "error");
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveCommentAutomation() {
    if (commentForm.enabled && !commentForm.facebookEnabled && !commentForm.instagramEnabled) {
      showToast("Choose Facebook, Instagram, or both.", "error");
      return;
    }
    if (commentForm.enabled && !commentForm.publicReplyEnabled && !commentForm.privateReplyEnabled) {
      showToast("Enable a public reply, private message, or both.", "error");
      return;
    }
    const fixedPublicReply = commentForm.fixedPublicReply.trim();
    if (
      commentForm.publicReplyEnabled &&
      commentForm.publicReplyStyle === "fixed" &&
      (!fixedPublicReply || fixedPublicReply.length > 300)
    ) {
      showToast("Keep the fixed public reply between 1 and 300 characters.", "error");
      return;
    }

    setCommentSaving(true);
    try {
      const updated = await api.updateConfig({
        commentAutomation: {
          ...commentForm,
          fixedPublicReply,
        },
      });
      const saved = commentFormFromSettings(updated.commentAutomation);
      setConfig(updated);
      setCommentForm(saved);
      showToast(
        saved.enabled ? "Comment automation is active." : "Comment automation is paused.",
        "info"
      );
    } catch (err) {
      showToast(err.message || "Couldn't save comment automation.", "error");
    } finally {
      setCommentSaving(false);
    }
  }

  async function handleSaveScoring() {
    const inactivityMinutes = Number(scoringForm.inactivityMinutes);
    const maxConversationMinutes = Number(scoringForm.maxConversationMinutes);
    const maxMessages = Number(scoringForm.maxMessages);
    if (!Number.isInteger(inactivityMinutes) || inactivityMinutes < 5 || inactivityMinutes > 30) {
      showToast("Choose a quiet period between 5 and 30 minutes.", "error");
      return;
    }
    if (!Number.isInteger(maxConversationMinutes) || maxConversationMinutes < 30 || maxConversationMinutes > 120) {
      showToast("Choose a conversation limit between 30 and 120 minutes.", "error");
      return;
    }
    if (!Number.isInteger(maxMessages) || maxMessages < 20 || maxMessages > 80) {
      showToast("Choose a message limit between 20 and 80 messages.", "error");
      return;
    }

    setScoringSaving(true);
    try {
      const updated = await api.updateConfig({
        leadScoring: {
          enabled: scoringForm.enabled,
          inactivityMinutes,
          maxConversationMinutes,
          maxMessages,
        },
      });
      const saved = scoringFormFromSettings(updated.leadScoring);
      setConfig(updated);
      setScoringForm(saved);
      showToast(saved.enabled ? "Automatic lead temperature is active." : "Automatic lead temperature is paused.", "info");
    } catch (err) {
      showToast(err.message || "Couldn't save automatic lead temperature.", "error");
    } finally {
      setScoringSaving(false);
    }
  }

  if (loadError) {
    return (
      <div className="flex h-full items-center justify-center px-6">
        <p className="text-sm text-[var(--color-danger)]">Couldn't load tools: {loadError}</p>
      </div>
    );
  }

  if (!config) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner className="h-6 w-6 text-[var(--color-text-muted)]" />
      </div>
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-[var(--color-bg)] xl:flex-row">
      <ToolsSidebar
        activeTool={activeTool}
        onSelect={selectTool}
        followUpActive={savedEnabled}
        commentActive={!!savedCommentSettings.enabled}
        scoringActive={!!savedScoring.enabled}
        distributionActive={distributionActive}
      />

      <div className="min-h-0 min-w-0 flex-1">
        {activeTool === "followUp" && (
          <FollowUpTool
            isAdmin={user?.role === "admin"}
            form={form}
            setForm={setForm}
            freeOnlyAlreadyEnabled={config?.automatedFollowUp?.whatsappFreeOnly?.enabled === true}
            freeOnlyImpactConfirmed={freeOnlyImpactConfirmed}
            setFreeOnlyImpactConfirmed={setFreeOnlyImpactConfirmed}
            savedEnabled={savedEnabled}
            savedFreeEntryEnabled={config?.automatedFollowUp?.freeEntry?.enabled === true}
            savedFreeEntry={config?.automatedFollowUp?.freeEntry || savedSettings.freeEntry}
            savedQuietHours={config?.automatedFollowUp?.quietHours || savedSettings.quietHours}
            validationIssue={followUpSaveIssue}
            onDismissValidationIssue={() => setFollowUpSaveIssue(null)}
            hasUnsavedChanges={hasUnsavedChanges}
            translationsNeedRefresh={translationsNeedRefresh}
            translationReadyCount={translationReadyCount}
            reviewTranslations={reviewTranslations}
            setReviewTranslations={setReviewTranslations}
            translationLanguage={translationLanguage}
            setTranslationLanguage={setTranslationLanguage}
            activeLanguage={activeLanguage}
            translating={translating}
            uploadingImage={uploadingImage}
            uploadingVideo={uploadingVideo}
            uploadingVoice={uploadingVoice}
            saving={saving}
            services={config.services || []}
            clinicName={config.businessName || config.clinicName || ""}
            assessmentFirstPricingEnabled={config?.automatedFollowUp?.assessmentFirstPricingEnabled === true}
            promotions={config.promotions || []}
            savedPricingEnabled={savedSettings.pricingReminder?.enabled === true}
            canManagePromotions={user?.role === "admin" || permissions?.manage_settings === true}
            onSourceMessageChange={handleSourceMessageChange}
            onTranslationChange={handleTranslationChange}
            onGenerateTranslations={handleGenerateTranslations}
            onTranslateMessage={generateTranslationsForMessage}
            onUploadImage={uploadFollowUpImage}
            onUploadVideo={uploadFollowUpVideo}
            onUploadVoice={uploadFollowUpVoice}
            voicePreviewUrls={voicePreviewUrls}
            onSave={handleSave}
            toasts={toasts}
            dismissToast={dismissToast}
          />
        )}

        {activeTool === "commentAutomation" && (
          <CommentAutomationTool
            form={commentForm}
            setForm={setCommentForm}
            savedEnabled={!!savedCommentSettings.enabled}
            hasUnsavedChanges={hasUnsavedCommentChanges}
            saving={commentSaving}
            channelStatus={commentChannelStatus}
            isAdmin={user?.role === "admin"}
            statusLoading={commentStatusLoading}
            statusError={commentStatusError}
            onRefreshStatus={loadCommentChannelStatus}
            onSave={handleSaveCommentAutomation}
            toasts={toasts}
            dismissToast={dismissToast}
          />
        )}

        {activeTool === "leadScoring" && (
          <LeadScoringTool
            form={scoringForm}
            setForm={setScoringForm}
            savedEnabled={!!savedScoring.enabled}
            hasUnsavedChanges={hasUnsavedScoringChanges}
            saving={scoringSaving}
            onSave={handleSaveScoring}
            toasts={toasts}
            dismissToast={dismissToast}
          />
        )}

        {activeTool === "leadDistribution" && (
          <LeadDistribution
            onDirtyChange={handleDistributionDirty}
            onSavedStatus={handleDistributionSavedStatus}
          />
        )}
      </div>
    </div>
  );
}

function nextSequenceDelay(previousDelay) {
  const previous = Number(previousDelay);
  const preferred = [480, 1200, 1320, 1380].find(
    (minutes) => minutes > previous
  );
  if (preferred) return preferred;
  return previous < 1380 ? Math.min(1380, previous + 5) : null;
}

function TranslationDetails({
  sourceMessage,
  translations = {},
  onChange,
  onReplace,
  onTranslate,
  translating,
}) {
  const [languageKey, setLanguageKey] = useState("en");
  const language = FOLLOW_UP_LANGUAGES.find((item) => item.key === languageKey);
  const readyCount = FOLLOW_UP_LANGUAGES.filter(
    ({ key }) => String(translations?.[key] || "").trim()
  ).length;

  async function regenerate() {
    const generated = await onTranslate(sourceMessage);
    if (generated) onReplace(generated);
  }

  return (
    <details className="mt-3 rounded-xl border border-[var(--color-border)] bg-white">
      <summary className="cursor-pointer list-none px-3.5 py-3 text-xs font-semibold text-[var(--color-primary)]">
        Review translations · {readyCount}/3 ready
      </summary>
      <div className="border-t border-[var(--color-border)] p-3.5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[10px] leading-4 text-[var(--color-text-muted)]">
            English, BM and Chinese are selected automatically for each customer. You can fine-tune any version here.
          </p>
          <button
            type="button"
            onClick={regenerate}
            disabled={translating || !String(sourceMessage || "").trim()}
            className="shrink-0 rounded-lg border border-[var(--color-primary)]/25 px-2.5 py-1.5 text-[10px] font-semibold text-[var(--color-primary)] disabled:opacity-50"
          >
            {translating ? "Generating…" : "Regenerate"}
          </button>
        </div>
        <div className="mt-3 flex gap-1 overflow-x-auto border-b border-[var(--color-border)]">
          {FOLLOW_UP_LANGUAGES.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setLanguageKey(item.key)}
              className={`shrink-0 border-b-2 px-2.5 py-2 text-[10px] font-semibold ${languageKey === item.key ? "border-[var(--color-primary)] text-[var(--color-primary)]" : "border-transparent text-[var(--color-text-muted)]"}`}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="mt-3 flex items-center justify-between gap-3">
          <label className="text-[10px] font-semibold">{language?.label} message</label>
          <span className="text-[10px] text-[var(--color-text-muted)]">
            {String(translations?.[languageKey] || "").length}/1000
          </span>
        </div>
        <textarea
          rows="3"
          maxLength="1000"
          value={translations?.[languageKey] || ""}
          onChange={(event) => onChange(languageKey, event.target.value)}
          className="mt-1.5 w-full resize-y rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2.5 text-xs leading-5 outline-none focus:border-[var(--color-primary)]"
        />
      </div>
    </details>
  );
}

function FollowUpMessageMode({
  mode = "fixed",
  instruction = "",
  onChange,
}) {
  const normalizedMode = mode === "ai" ? "ai" : "fixed";
  const options = [
    {
      key: "fixed",
      title: "Fixed message",
      description: "Always use the reviewed message you write below.",
    },
    {
      key: "ai",
      title: "AI personalized",
      description: "Review the recent chat and write a useful continuation when a follow-up makes sense.",
    },
  ];

  return (
    <div className="mt-5">
      <div>
        <p className="text-sm font-semibold">Message type</p>
        <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">
          AI mode can send, skip, or flag a conversation for staff. If AI generation fails, the fixed fallback message is used.
        </p>
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Follow-up message type">
        {options.map((option) => {
          const selected = normalizedMode === option.key;
          return (
            <button
              key={option.key}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onChange({ messageMode: option.key })}
              className={`rounded-xl border px-3.5 py-3 text-left transition ${selected ? "border-[var(--color-primary)] bg-white ring-2 ring-[var(--color-primary-light)]" : "border-[var(--color-border)] bg-white hover:border-[var(--color-primary)]/35"}`}
            >
              <div className="flex items-center gap-2">
                <span className={`h-3.5 w-3.5 rounded-full border ${selected ? "border-[var(--color-primary)] bg-[var(--color-primary)] shadow-[inset_0_0_0_3px_white]" : "border-[var(--color-border-strong)]"}`} />
                <span className="text-xs font-semibold">{option.title}</span>
              </div>
              <p className="mt-1.5 pl-5 text-[10px] leading-4 text-[var(--color-text-muted)]">
                {option.description}
              </p>
            </button>
          );
        })}
      </div>

      {normalizedMode === "ai" && (
        <div className="mt-4 border-t border-[var(--color-border)] pt-4">
          <div className="flex items-center justify-between gap-3">
            <label className="text-xs font-semibold">Optional AI instruction</label>
            <span className="text-[10px] text-[var(--color-text-muted)]">{instruction.length}/1000</span>
          </div>
          <textarea
            rows="3"
            maxLength="1000"
            value={instruction}
            onChange={(event) => onChange({ aiInstruction: event.target.value })}
            placeholder="Example: Gently guide interested customers toward booking an assessment. Do not push if they are still comparing options."
            className="mt-1.5 w-full resize-y rounded-xl border border-[var(--color-border)] bg-white px-3.5 py-3 text-sm leading-6 outline-none focus:border-[var(--color-primary)]"
          />
          <p className="mt-1.5 text-[10px] leading-4 text-[var(--color-text-muted)]">
            The AI still follows your current services, promotions, SOP and guardrails. This only guides the follow-up angle.
          </p>
        </div>
      )}
    </div>
  );
}

function StepImagePicker({
  imageUrl,
  uploading,
  onUpload,
  onChange,
  label = "Optional graphic",
}) {
  const inputRef = useRef(null);

  async function handlePicked(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const url = await onUpload(file);
    if (url) onChange(url);
  }

  return (
    <div className="mt-4 rounded-xl border border-[var(--color-border)] bg-white p-3.5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold">{label}</p>
          <p className="mt-0.5 text-[10px] text-[var(--color-text-muted)]">JPG or PNG, up to 5MB.</p>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png"
          aria-label={`${label} upload`}
          className="hidden"
          onChange={handlePicked}
        />
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={uploading}
          className="rounded-lg border border-[var(--color-primary)]/25 px-2.5 py-1.5 text-[10px] font-semibold text-[var(--color-primary)] disabled:opacity-50"
        >
          {uploading ? "Uploading…" : imageUrl ? "Replace" : "Add image"}
        </button>
      </div>
      {imageUrl && (
        <div className="mt-3 overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)]">
          <img src={imageUrl} alt="" className="max-h-48 w-full object-contain" />
          <div className="flex justify-end border-t border-[var(--color-border)] bg-white px-3 py-2">
            <button
              type="button"
              onClick={() => onChange("")}
              disabled={uploading}
              className="text-[10px] font-semibold text-[var(--color-text-muted)] hover:text-[var(--color-danger)] disabled:opacity-50"
            >
              Remove image
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function FollowUpTimingFields({
  step,
  onChange,
  label = "Send timing",
  compact = false,
}) {
  const timingMode =
    step?.timingMode === "before_window_expiry"
      ? "before_window_expiry"
      : "after_reply";
  const beforeWindowExpiryMinutes = Number(
    step?.beforeWindowExpiryMinutes || 120
  );

  return (
    <div>
      <label className={compact ? "text-xs font-semibold" : "text-sm font-semibold"}>
        {label}
      </label>
      <select
        value={timingMode}
        onChange={(event) => {
          const nextMode = event.target.value;
          if (nextMode === "before_window_expiry") {
            onChange({
              timingMode: "before_window_expiry",
              beforeWindowExpiryMinutes: 120,
              delayMinutes: 1320,
            });
          } else {
            onChange({
              timingMode: "after_reply",
              delayMinutes: 120,
            });
          }
        }}
        className="mt-1.5 w-full rounded-xl border border-[var(--color-border)] bg-white px-3 py-2.5 text-sm outline-none focus:border-[var(--color-primary)]"
      >
        <option value="after_reply">After the latest AI/staff reply</option>
        <option value="before_window_expiry">Before messaging window expires</option>
      </select>

      {timingMode === "before_window_expiry" ? (
        <div className="mt-2">
          <select
            value={beforeWindowExpiryMinutes}
            onChange={(event) => {
              const minutes = Number(event.target.value);
              onChange({
                beforeWindowExpiryMinutes: minutes,
                delayMinutes: 24 * 60 - minutes,
              });
            }}
            className="w-full rounded-xl border border-[var(--color-border)] bg-white px-3 py-2.5 text-sm outline-none focus:border-[var(--color-primary)]"
          >
            <option value="60">1 hour before expiry</option>
            <option value="120">2 hours before expiry</option>
            <option value="180">3 hours before expiry</option>
            <option value="240">4 hours before expiry</option>
            <option value="360">6 hours before expiry</option>
          </select>
          <p className="mt-1.5 text-[10px] leading-4 text-[var(--color-text-muted)]">
            Uses the customer's latest inbound message. A newer customer reply resets the window and this timing automatically.
          </p>
        </div>
      ) : (
        <div className="mt-2">
          <div className="flex items-center overflow-hidden rounded-xl border border-[var(--color-border)] bg-white focus-within:border-[var(--color-primary)]">
            <input
              type="number"
              min="5"
              max="1380"
              step="1"
              value={step?.delayMinutes ?? 120}
              onChange={(event) =>
                onChange({ delayMinutes: event.target.value })
              }
              className="min-w-0 flex-1 bg-transparent px-3 py-2.5 text-sm outline-none"
            />
            <span className="border-l border-[var(--color-border)] px-2.5 py-2.5 text-[10px] text-[var(--color-text-muted)]">
              min
            </span>
          </div>
          <p className="mt-1 text-[10px] text-[var(--color-text-muted)]">
            {formatDelay(Number(step?.delayMinutes || 0))} after the original reply
          </p>
        </div>
      )}
    </div>
  );
}

function ServiceVideoPicker({
  videoKey,
  videoFilename,
  uploading,
  onUpload,
  onChange,
  label = "Video",
  description = "Optional MP4 attachment.",
}) {
  const inputRef = useRef(null);

  async function handlePicked(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const uploaded = await onUpload(file);
    if (uploaded?.key) onChange(uploaded);
  }

  return (
    <div className="mt-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-xs font-semibold">{label}</p>
          <p className="mt-0.5 truncate text-[10px] text-[var(--color-text-muted)]">
            {videoKey ? videoFilename || "MP4 video attached" : description}
          </p>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept=".mp4,video/*"
          className="hidden"
          aria-label={`${label} upload`}
          onChange={handlePicked}
        />
        <div className="flex shrink-0 gap-3">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            className="text-[10px] font-semibold text-[var(--color-primary)] disabled:opacity-50"
          >
            {uploading ? "Checking…" : videoKey ? "Replace" : "Add video"}
          </button>
          {videoKey && (
            <button
              type="button"
              onClick={() => onChange({ key: "", filename: "" })}
              disabled={uploading}
              className="text-[10px] font-semibold text-[var(--color-text-muted)] hover:text-[var(--color-danger)] disabled:opacity-50"
            >
              Remove
            </button>
          )}
        </div>
      </div>
      <p className="mt-2 text-[10px] leading-4 text-[var(--color-text-muted)]">
        MP4 only, up to 16MB. WhatsApp requires H.264 video with AAC audio. Automatic video compression is disabled to keep the chatbot server stable.
      </p>
    </div>
  );
}

function ServiceVoicePicker({ voiceNotes = {}, voicePreviewUrls = {}, uploading, onUpload, onChange, label = "Voice note" }) {
  const inputRef = useRef(null);
  const [language, setLanguage] = useState("zh");
  const note = voiceNotes?.[language] || null;
  const previewUrl = note?.previewKey
    ? voicePreviewUrls[note.previewKey] ||
      `/api/config/automated-follow-up/voice-preview?key=${encodeURIComponent(note.previewKey)}`
    : "";

  async function chooseFile(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const uploaded = await onUpload(file, language);
    if (!uploaded?.key || !uploaded?.transcript || !uploaded?.previewKey) return;
    onChange({ ...voiceNotes, [language]: {
      key: uploaded.key, previewKey: uploaded.previewKey,
      filename: uploaded.filename, transcript: uploaded.transcript, approved: false,
    } });
  }

  function modifyNote(patch) {
    if (!note) return;
    onChange({ ...voiceNotes, [language]: { ...note, ...patch } });
  }

  return (
    <div className="mt-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-3">
      <p className="text-xs font-semibold">{label} · Language recordings</p>
      <p className="mt-1 text-xs text-[var(--color-text-muted)]">
        Only the matching customer language is sent. Missing languages use translated text instead.
      </p>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Voice recording language">
        {FOLLOW_UP_LANGUAGES.map(({key, label: title}) => (
          <button type="button" key={key} onClick={() => setLanguage(key)}
            aria-pressed={language === key}
            className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${language === key ? "border-[var(--color-primary)] text-[var(--color-primary)]" : "border-[var(--color-border)] text-[var(--color-text-muted)]"}`}>
            {title}{voiceNotes?.[key]?.key ? " ✓" : ""}
          </button>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span className="max-w-56 truncate text-xs text-[var(--color-text-muted)]">
          {note ? note.filename : "No recording uploaded for this language"}
        </span>
        <input ref={inputRef} type="file" accept=".ogg,.mp3,.m4a,.mp4,.wav,.webm,.aac,audio/*"
          className="hidden" aria-label={`${label} upload ${language}`} onChange={chooseFile} />
        <div className="flex gap-3">
          <button type="button" disabled={uploading} onClick={() => inputRef.current?.click()}
            className="text-xs font-semibold text-[var(--color-primary)] disabled:opacity-50">
            {uploading ? "Transcribing…" : note ? "Replace" : "Upload voice"}
          </button>
          {note && <button type="button" disabled={uploading}
            className="text-xs text-[var(--color-text-muted)]"
            onClick={() => {
              const next = { ...voiceNotes };
              delete next[language];
              onChange(next);
            }}>Remove</button>}
        </div>
      </div>
      {note && <>
        <audio key={note.previewKey} className="mt-3 w-full" controls preload="none" src={previewUrl} />
        <label className="mt-3 block text-xs font-semibold">Transcript from the recording (read only)</label>
        <p className="mt-1 rounded-lg border border-[var(--color-border)] bg-white p-2.5 text-xs leading-5 whitespace-pre-wrap">
          {note.transcript}
        </p>
        <label className="mt-3 flex items-start gap-2 text-xs leading-5">
          <input type="checkbox" checked={note.approved === true}
            onChange={event => modifyNote({ approved: event.target.checked })}
            className="mt-1" />
          I listened to this recording and confirmed its transcript and language.
          It contains no unsolicited prices or unsafe treatment claims.
        </label>
      </>}
      <p className="mt-3 text-[10px] leading-4 text-[var(--color-text-muted)]">
        Max 120 seconds. WhatsApp receives a native voice bubble; Messenger and Instagram
        receive a playable audio attachment. Preview uses MP3 for iPhone and Safari.
        A voice recording replaces the text follow-up rather than adding a caption.
        Recordings uploaded before MP3 integrity fingerprints were introduced must be reuploaded
        for Messenger/Instagram; they still work on WhatsApp and use text fallback elsewhere.
      </p>
    </div>
  );
}

function FollowUpMediaPicker({
  imageUrl, videoKey, videoFilename, voiceNotes = {}, voicePreviewUrls = {},
  uploadingImage, uploadingVideo, uploadingVoice,
  onUploadImage, onUploadVideo, onUploadVoice, onChange,
  label = "Media",
  description = "Optional. Attach one image, video or voice note.",
}) {
  const hasVoice = Object.values(voiceNotes || {}).some(note => note?.key);
  const initialType = hasVoice ? "voice" : videoKey ? "video" : imageUrl ? "image" : "none";
  const [selectedType, setSelectedType] = useState(initialType);

  useEffect(() => {
    if (hasVoice) setSelectedType("voice");
    else if (videoKey) setSelectedType("video");
    else if (imageUrl) setSelectedType("image");
  }, [hasVoice, videoKey, imageUrl]);

  function choose(type) {
    setSelectedType(type);
    if (type === "none" || (type === "voice" && (imageUrl || videoKey)) ||
        (type !== "voice" && hasVoice) ||
        (type === "image" && videoKey) || (type === "video" && imageUrl)) {
      onChange({ imageUrl: "", videoKey: "", videoFilename: "", voiceNotes: {} });
    }
  }

  return (
    <div className="mt-5 border-t border-[var(--color-border)] pt-5">
      <p className="text-sm font-semibold">{label}</p>
      <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">{description}</p>
      <div className="mt-3 grid grid-cols-4 gap-1 rounded-xl border border-[var(--color-border)] bg-white p-1"
        role="radiogroup" aria-label={`${label} type`}>
        {[["none", "No media"], ["image", "Image"], ["video", "Video"], ["voice", "Voice note"]].map(([type, title]) =>
          <button key={type} type="button" role="radio" aria-checked={selectedType === type}
            onClick={() => choose(type)} disabled={uploadingImage || uploadingVideo || uploadingVoice}
            className={`rounded-lg px-2 py-2 text-[11px] font-semibold transition sm:text-xs ${selectedType === type
              ? "bg-[var(--color-primary-light)] text-[var(--color-primary)]"
              : "text-[var(--color-text-muted)] hover:bg-[var(--color-bg)]"}`}>
            {title}
          </button>
        )}
      </div>
      {selectedType === "image" && (
        <StepImagePicker imageUrl={imageUrl} uploading={uploadingImage} onUpload={onUploadImage}
          onChange={url => {
            if (!url) setSelectedType("none");
            onChange({ imageUrl: url, videoKey: "", videoFilename: "", voiceNotes: {} });
          }} label={`${label} image`} />
      )}
      {selectedType === "voice" && (
        <ServiceVoicePicker voiceNotes={voiceNotes} voicePreviewUrls={voicePreviewUrls} uploading={uploadingVoice}
          onUpload={onUploadVoice}
          onChange={notes => onChange({ imageUrl: "", videoKey: "", videoFilename: "", voiceNotes: notes })}
          label={`${label} voice note`} />
      )}
      {selectedType === "video" && (
        <ServiceVideoPicker videoKey={videoKey} videoFilename={videoFilename} uploading={uploadingVideo}
          onUpload={onUploadVideo} onChange={({key, filename}) => {
            if (!key) setSelectedType("none");
            onChange({ imageUrl: "", videoKey: key, videoFilename: filename, voiceNotes: {} });
          }} label={`${label} video`}
          description="MP4 up to 16MB. Export as H.264 video with AAC audio; no server conversion." />
      )}
    </div>
  );
}

function followUpTimingSummary(step) {
  return step?.timingMode === "before_window_expiry"
    ? `${formatDelay(Number(step?.beforeWindowExpiryMinutes || 120))} before window expiry`
    : formatDelay(Number(step?.delayMinutes || 0));
}

// Display-only target labels. The worker remains the authority for actual send times.
function sequenceTargetSummary(step) {
  return step?.timingMode === "before_window_expiry"
    ? `Target: ${formatDelay(Number(step?.beforeWindowExpiryMinutes || 120))} before the 24-hour reply window closes`
    : `Target: ${formatDelay(Number(step?.delayMinutes || 0))} after the sequence-start message`;
}

// Mirrors the server's normalizeServiceText so saved valid names are not rejected.
function normalizeExtendedServiceName(value) {
  return typeof value === "string"
    ? value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase()
    : "";
}

function extendedFollowUpSlotLabel(hours) {
  const days = Math.max(1, Math.round(Number(hours) / 24));
  return `About ${days} day${days === 1 ? "" : "s"} later (+${hours}h)`;
}

const EXTENDED_TEMPLATE_LOCALES = [
  { code: "zh_CN", label: "Chinese" },
  { code: "en_US", label: "English" },
  { code: "ms", label: "Malay" },
];

function extendedTemplateLanguageReadiness(catalog, name) {
  const versions = (catalog?.templates || []).filter((t) => t.name === name);
  const approved = versions.filter(supportedForAutomation);
  const format = approved[0]?.header?.format || "TEXT";
  return EXTENDED_TEMPLATE_LOCALES.map(({ code, label }) => {
    const version = versions.find((t) =>
      t.language === code || (code === "en_US" && t.language === "en"));
    const ready = Boolean(version && supportedForAutomation(version) &&
      (version.header?.format || "TEXT") === format);
    return { code, label, ready, status: ready ? `Approved ${format}` :
      version ? "Unsupported version" : "Missing approved version" };
  });
}

function followUpStepSetupIssue(step, services = []) {
  if (!String(step?.message || "").trim()) return "Add a message";
  if ([step?.imageUrl, step?.videoKey, Object.values(step?.voiceNotes || {}).some(note => note?.key) ? "voice" : ""].filter(Boolean).length > 1) {
    return "Choose one attachment";
  }
  const allowed = new Set(services.map((item) => String(item?.name || "").trim().toLocaleLowerCase()));
  const seen = new Set();
  for (const override of step?.serviceOverrides || []) {
    const service = String(override?.serviceName || "").trim().toLocaleLowerCase();
    if (!service || !String(override?.message || "").trim()) return "Complete service message";
    if (!allowed.has(service) || seen.has(service)) return "Review service selection";
    if ([override.imageUrl, override.videoKey, Object.values(override.voiceNotes || {}).some(note => note?.key) ? "voice" : ""].filter(Boolean).length > 1) return "Choose one service attachment";
    seen.add(service);
  }
  return "";
}

function StepSummaryChips({ step }) {
  const serviceCount = Array.isArray(step?.serviceOverrides)
    ? step.serviceOverrides.length
    : 0;
  const chips = [
    ...(step?.messageMode === "ai" ? ["AI"] : []),
    ...(Object.values(step?.voiceNotes || {}).some(note => note?.key) ? ["Voice note"] : step?.videoKey ? ["Video"] : step?.imageUrl ? ["Image"] : []),
    ...(serviceCount ? [`${serviceCount} service${serviceCount === 1 ? "" : "s"}`] : []),
  ];

  if (!chips.length) return null;

  return (
    <span className="mt-2 flex flex-wrap gap-1.5">
      {chips.map((chip) => (
        <span
          key={chip}
          className="rounded-full border border-[var(--color-border)] bg-white px-2 py-0.5 text-[10px] font-semibold text-[var(--color-text-muted)]"
        >
          {chip}
        </span>
      ))}
    </span>
  );
}

function ServiceOverridesEditor({
  overrides = [],
  voicePreviewUrls = {},
  services = [],
  onChange,
  stepLabel,
  translating,
  uploadingImage,
  uploadingVideo,
  uploadingVoice,
  onUploadImage,
  onUploadVideo,
  onUploadVoice,
  onTranslateMessage,
  forceOpen = false,
}) {
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (forceOpen) setExpanded(true);
  }, [forceOpen]);
  const serviceNames = services
    .map((service) => String(service?.name || "").trim())
    .filter(Boolean);
  const normalizedServices = new Set(
    serviceNames.map((name) => name.toLocaleLowerCase())
  );
  const selected = new Set(
    overrides.map((item) =>
      String(item?.serviceName || "").trim().toLocaleLowerCase()
    )
  );
  const available = serviceNames.filter(
    (name) => !selected.has(name.toLocaleLowerCase())
  );

  function addOverride() {
    if (!available.length) return;
    setExpanded(true);
    onChange([
      ...overrides,
      {
        serviceName: available[0],
        message: "",
        translations: { en: "", ms: "", zh: "" },
        imageUrl: "",
        videoKey: "",
        videoFilename: "",
        voiceNotes: {},
      },
    ]);
  }

  return (
    <div className="mt-5 rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg)]">
      <button
        type="button"
        onClick={() => setExpanded((current) => !current)}
        className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left"
        aria-expanded={expanded}
      >
        <div>
          <p className="text-sm font-semibold">
            Target by service
            <span className="ml-2 font-normal text-[var(--color-text-muted)]">
              Optional · {overrides.length} configured
            </span>
          </p>
          <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">
            Use a more relevant message when exactly one service interest is clear.
          </p>
        </div>
        <span className="shrink-0 text-xs font-semibold text-[var(--color-primary)]">
          {expanded ? "Hide" : "Manage"}
        </span>
      </button>

      {expanded && (
        <div className="border-t border-[var(--color-border)] p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs leading-5 text-[var(--color-text-muted)]">
              If interest is unclear or multiple services are being compared, the default {stepLabel} is used.
            </p>
            <button
              type="button"
              onClick={addOverride}
              disabled={!available.length}
              className="shrink-0 rounded-xl border border-[var(--color-primary)]/25 bg-white px-3 py-2 text-xs font-semibold text-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              + Add service message
            </button>
          </div>

          {!serviceNames.length && (
            <p className="mt-3 rounded-xl border border-dashed border-[var(--color-border)] bg-white px-3 py-2.5 text-xs text-[var(--color-text-muted)]">
              Add services in Settings first. The default follow-up will still work for every lead.
            </p>
          )}

          {overrides.length > 0 && (
            <div className="mt-4 space-y-3">
              {overrides.map((item, index) => {
                const usedByOthers = new Set(
                  overrides
                    .filter((_, otherIndex) => otherIndex !== index)
                    .map((override) =>
                      String(override?.serviceName || "").trim().toLocaleLowerCase()
                    )
                );
                const choices = [
                  item.serviceName,
                  ...serviceNames.filter((name) => name !== item.serviceName),
                ].filter((name, choiceIndex, all) => name && all.indexOf(name) === choiceIndex);
                const stale = !normalizedServices.has(
                  String(item.serviceName || "").trim().toLocaleLowerCase()
                );

                return (
                  <div key={`${item.serviceName || "service"}-${index}`} className="rounded-xl border border-[var(--color-border)] bg-white p-3.5">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                      <select
                        value={item.serviceName}
                        onChange={(event) => {
                          const next = overrides.map((override, overrideIndex) =>
                            overrideIndex === index
                              ? { ...override, serviceName: event.target.value }
                              : override
                          );
                          onChange(next);
                        }}
                        className="min-w-0 flex-1 rounded-xl border border-[var(--color-border)] bg-white px-3 py-2.5 text-sm outline-none focus:border-[var(--color-primary)]"
                      >
                        {choices.map((name) => (
                          <option key={name} value={name} disabled={usedByOthers.has(name.toLocaleLowerCase())}>
                            {name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          onChange(overrides.filter((_, overrideIndex) => overrideIndex !== index))
                        }
                        className="self-start px-1 py-2 text-xs font-semibold text-[var(--color-text-muted)] hover:text-[var(--color-danger)] sm:self-auto"
                      >
                        Remove
                      </button>
                    </div>
                    {stale && (
                      <p className="mt-2 text-[10px] font-semibold text-[var(--color-danger)]">
                        This service no longer exists. Choose a current service or remove this targeted message.
                      </p>
                    )}
                    <div className="mt-3 flex items-center justify-between gap-3">
                      <label className="text-xs font-semibold">Targeted message</label>
                      <span className="text-[10px] text-[var(--color-text-muted)]">{item.message.length}/1000</span>
                    </div>
                    <textarea
                      rows="3"
                      maxLength="1000"
                      value={item.message}
                      onChange={(event) => {
                        const next = overrides.map((override, overrideIndex) =>
                          overrideIndex === index
                            ? {
                                ...override,
                                message: event.target.value,
                                translations: { en: "", ms: "", zh: "" },
                              }
                            : override
                        );
                        onChange(next);
                      }}
                      placeholder="Write a more relevant follow-up for customers interested in this service."
                      className="mt-2 w-full resize-y rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-3.5 py-3 text-sm leading-6 outline-none focus:border-[var(--color-primary)] focus:ring-2 focus:ring-[var(--color-primary-light)]"
                    />
                    <TranslationDetails
                      sourceMessage={item.message}
                      translations={item.translations}
                      translating={translating}
                      onTranslate={onTranslateMessage}
                      onReplace={(translations) =>
                        onChange(
                          overrides.map((override, overrideIndex) =>
                            overrideIndex === index
                              ? { ...override, translations }
                              : override
                          )
                        )
                      }
                      onChange={(languageKey, value) =>
                        onChange(
                          overrides.map((override, overrideIndex) =>
                            overrideIndex === index
                              ? {
                                  ...override,
                                  translations: {
                                    ...override.translations,
                                    [languageKey]: value,
                                  },
                                }
                              : override
                          )
                        )
                      }
                    />
                    <FollowUpMediaPicker
                      imageUrl={item.imageUrl}
                      videoKey={item.videoKey}
                      videoFilename={item.videoFilename}
                      voiceNotes={item.voiceNotes}
                      uploadingImage={uploadingImage}
                      uploadingVideo={uploadingVideo}
                      uploadingVoice={uploadingVoice}
                      onUploadImage={onUploadImage}
                      onUploadVideo={onUploadVideo}
                      onUploadVoice={onUploadVoice}
          voicePreviewUrls={voicePreviewUrls}
                      onChange={(media) =>
                        onChange(
                          overrides.map((override, overrideIndex) =>
                            overrideIndex === index
                              ? { ...override, ...media }
                              : override
                          )
                        )
                      }
                      label="Service media"
                      description="Optional. Used only when this service is the clear current interest; otherwise the default follow-up media is used."
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const AUTOMATIC_FOLLOW_UP_IMAGE_TEMPLATES = new Set(["ns_fu_pricing_graphic", "ns_fu_meridian_gift"]);

function followUpReadinessTone(level) {
  return level === "active"
    ? "border-emerald-200 bg-emerald-50 text-emerald-800"
    : level === "blocked"
      ? "border-red-200 bg-red-50 text-red-800"
      : level === "attention"
        ? "border-amber-200 bg-amber-50 text-amber-900"
        : "border-[var(--color-border)] bg-[var(--color-bg)] text-[var(--color-text)]";
}

// Read-only presentation of SAVED config and observed server checks.
// It never asserts that a specific customer is eligible or that Meta will bill RM0.
function followUpOperationalReadiness({
  savedEnabled, savedFreeEntryEnabled, savedFreeEntry, savedQuietHours, assessmentFirstPricingEnabled, status,
  statusError, statusLoading, catalog, catalogLoading, catalogError,
}) {
  const normal = !savedEnabled
    ? { level: "paused", label: "Paused", detail: "Normal follow-ups are off in saved settings." }
    : status?.automaticRepliesEnabled === false
      ? { level: "blocked", label: "Sending blocked", detail: "The global automated replies server switch is off." }
      : !status || statusError || typeof status.automaticRepliesEnabled !== "boolean"
        ? { level: "attention", label: statusLoading ? "Checking…" : "Needs verification",
            detail: "The global automation switch is not confirmed. Saved settings alone do not prove sending is enabled." }
        : { level: "active", label: "Active", detail: "Enabled in saved settings and globally allowed. Each conversation still requires an eligible reply window." };
  const asExtended = (level, label, detail, target = "whatsapp") =>
    ({ level, label, detail, target });
  let extended;
  if (!savedFreeEntryEnabled) {
    extended = asExtended("paused", "Paused", "Extended WhatsApp templates are off in saved settings.");
  } else if (!savedEnabled) {
    extended = asExtended("blocked", "Sending blocked", "Normal follow-ups must be enabled for extended templates to run. Review the main follow-up switch.", "sequence");
  } else if (statusError) {
    extended = asExtended("attention", "Needs verification", "Could not verify the WhatsApp server or billing status. Do not assume extended sending is active.");
  } else if (!status) {
    extended = asExtended("attention", statusLoading ? "Checking…" : "Needs verification",
      "Checking server eligibility and billing protection before showing readiness.");
  } else if (status.automaticRepliesEnabled === false) {
    extended = asExtended("blocked", "Sending blocked",
      "The global automated replies server switch is off.");
  } else if (typeof status.automaticRepliesEnabled !== "boolean") {
    extended = asExtended("attention", "Needs verification",
      "The global automation switch is unverified. Recheck readiness.");
  } else if (status.enabledInTools !== true) {
    extended = asExtended("attention", "Needs verification",
      "Saved settings and server-reported Tools activation disagree. Refresh and investigate before relying on sends.");
  } else if (status.enabledOnServer !== true) {
    extended = asExtended("blocked", "Sending blocked",
      "The server sending switch is off. Update the server configuration before expecting extended templates.");
  } else if (status.freeOnlyEnabled === true && Number(status.billingSafety?.since_switch || 0) > 0) {
    extended = asExtended("blocked", "Sending blocked",
      "A Meta billable callback triggered strict billing protection. Review the billing alarm; no automatic retry.");
  } else if (status.freeOnlyEnabled === true && status.freeOnlyGate?.status &&
             status.freeOnlyGate.status !== "idle") {
    extended = asExtended("blocked", "Sending blocked",
      "A strict-mode send is awaiting billing verification. Investigate the reservation before another attempt.");
  } else if (!savedFreeEntry?.activatedAt ||
             !Number.isFinite(Date.parse(savedFreeEntry.activatedAt))) {
    extended = asExtended("attention", "Needs setup",
      "The saved extended follow-up activation time is missing or invalid. Save the extended setup again to establish a valid activation time.");
  } else if (!savedFreeEntry?.templateName) {
    extended = asExtended("attention", "Needs setup", "Choose and save a default approved MARKETING text template.");
  } else if (catalogError) {
    extended = asExtended("attention", "Needs verification",
      "Could not confirm Meta template approval. Existing saved templates remain unchanged.");
  } else if (!catalog || catalogLoading) {
    extended = asExtended("attention", "Checking…",
      "Checking approved Meta templates; configuration is not yet verified.");
  } else {
    // In auto mode the worker uses each customer's detected language, not
    // the configured fallback language as a substitute.
    const requiredLocales = savedFreeEntry?.language === "auto"
      ? ["zh_CN", "en_US", "ms"]
      : [savedFreeEntry?.language || "zh_CN"];
    // Check the selections the worker can actually use at configured slots.
    // The default text template is not selected if every slot has a wildcard
    // override; counting it would hide an entirely blocked sequence.
    const selectedSlots = savedFreeEntry.slotsHours || [];
    // Match both constraints in whatsappFreeEntryWindow: slot < ceiling, and
    // send time strictly before ceiling minus its one-hour expiry buffer.
    // At ceiling-1h a slot cannot run at its nominal due time. The final
    // eligible slot MAY shift earlier if configured quiet hours overlap the
    // safety deadline, but that depends on each customer's first reply time.
    const sevenDayAuthorized = status.sevenDayVerified === true &&
      Number(status.periodMaxHours || 72) >= 168 &&
      status.verifiedPost72h === true &&
      (status.freeOnlyEnabled !== true || Number(status.strictCeilingHours || 72) >= 168);
    const ceilingHours = sevenDayAuthorized ? 168 : 72;
    const boundaryHour = ceilingHours - 1;
    const restrictedSlots = selectedSlots.filter(hours => Number(hours) >= ceilingHours);
    const bufferBoundarySlots = selectedSlots.filter(hours => Number(hours) === boundaryHour);
    const conditionalBoundarySlots = savedQuietHours?.enabled === true ? bufferBoundarySlots : [];
    const blockedBoundarySlots = savedQuietHours?.enabled === true ? [] : bufferBoundarySlots;
    const regularlyEligibleSlots = selectedSlots.filter(hours => Number(hours) < boundaryHour);
    const eligibleSlots = [...regularlyEligibleSlots, ...conditionalBoundarySlots];
    const timingWarnings = [
      ...(restrictedSlots.length ? [
        "Times at +72h or later require verified seven-day Meta eligibility and rollout authorization."
      ] : []),
      ...(blockedBoundarySlots.length ? [
        "A +71h slot cannot send at its normal due time: the 72-hour window has a one-hour safety buffer, and quiet-hours early sending is disabled."
      ] : []),
      ...(conditionalBoundarySlots.length ? [
        "A +71h slot is only conditionally possible if quiet hours move the final attempt earlier; eligibility depends on the customer's first reply and cannot be verified in advance."
      ] : []),
    ].join(" ");
    const selectedRules = (savedFreeEntry.templateRules || []).filter(rule =>
      eligibleSlots.some(hours => Number(hours) === Number(rule.slotHours)));
    const names = [
      ...eligibleSlots.filter(hours => !selectedRules.some(rule =>
        Number(rule.slotHours) === Number(hours) && rule.serviceName === "*"))
        .map(() => ({ name: savedFreeEntry.templateName, defaultText: true })),
      ...selectedRules.map(rule => ({ name: rule.templateName, rule })),
    ];
    const problems = [];
    let usableVersions = 0;
    let conditionalImages = 0;
    for (const locale of requiredLocales) {
      for (const { name, defaultText, rule } of names) {
        const valid = (catalog.templates || []).find(template =>
          template.name === name &&
          (template.language === locale || (locale === "en_US" && template.language === "en")) &&
          supportedForAutomation(template) &&
          (!defaultText || (template.header?.format || "TEXT") === "TEXT"));
        if (!valid) { problems.push(locale + ": " + (name || "missing template")); continue; }
        const format = valid.header?.format || "TEXT";
        const automaticImage = format === "IMAGE" && AUTOMATIC_FOLLOW_UP_IMAGE_TEMPLATES.has(name);
        if (automaticImage && assessmentFirstPricingEnabled) {
          problems.push(locale + ": " + name + " unavailable with assessment-first pricing");
          continue;
        }
        if (automaticImage && (rule?.mediaKey || rule?.mediaUrl)) {
          problems.push(locale + ": " + name + " cannot override automatic promotion media");
          continue;
        }
        if (automaticImage) {
          // The worker requires one unambiguous, eligible promotion for the
          // customer's treatment. Catalog approval alone cannot verify it.
          conditionalImages++;
          continue;
        }
        if (rule && (format === "VIDEO" || format === "IMAGE") &&
            (!(rule.mediaKey || rule.mediaUrl) || (format === "VIDEO" && rule.videoCodecVerified !== true))) {
          problems.push(locale + ": " + name + " media");
          continue;
        }
        usableVersions++;
      }
    }
    const selectedNames = (savedFreeEntry?.slotsHours || []).map(hours =>
      (savedFreeEntry.templateRules || []).find(rule =>
        rule.slotHours === hours && rule.serviceName === "*")?.templateName || savedFreeEntry.templateName);
    const duplicates = selectedNames.length > new Set(selectedNames.filter(Boolean)).size;
    if (eligibleSlots.length === 0) {
      extended = asExtended("blocked", "Sending blocked",
        `No configured extended follow-up time can be sent at its nominal due time under the current ${ceilingHours}-hour eligibility ceiling. ${timingWarnings} Configure a time before +${boundaryHour}h or verify eligibility for the seven-day window.`);
    } else if (problems.length > 0) {
      const hasPotentialPath = usableVersions > 0 || conditionalImages > 0;
      extended = asExtended("attention", hasPotentialPath ? "Partially available" : "Needs setup",
        `${problems.length} language/template combination(s) cannot be used (${problems.slice(0, 3).join(", ")}). ${hasPotentialPath
          ? "Some combinations may still work, subject to customer eligibility and media checks."
          : "No configured language/template combination is currently usable. Review approved templates and media."} ${timingWarnings}`);
    } else if (conditionalImages > 0) {
      extended = asExtended("attention", usableVersions > 0 ? "Partially available" : "Needs verification",
        `Automatically selected promotion images need an unambiguous, eligible image for each customer's treatment. Meta approval alone cannot verify these sends. ${timingWarnings}`);
    } else if (timingWarnings) {
      extended = asExtended("attention",
        regularlyEligibleSlots.length > 0 ? "Partially available" : "Needs verification",
        `${timingWarnings} ${regularlyEligibleSlots.length > 0
          ? "Earlier configured slots may still work if the customer remains eligible."
          : "No configured slot has an independently confirmed normal send time."}`);
    } else if (duplicates) {
      extended = asExtended("attention", "Partially available",
        "Later slots may be skipped because the same marketing template cannot be resent in one verified period.");
    } else {
      extended = asExtended("active", "Active",
        "Saved settings, server switch and selected template versions appear ready. Individual sends still require consent, verified eligibility, and Meta billing checks.");
    }
  }
  const overall =
    normal.level === "paused" && extended.level === "paused"
      ? { level: "paused", label: "Paused", detail: "Both follow-up paths are off." }
      : (normal.level === "paused" || normal.level === "blocked") &&
        (extended.level === "paused" || extended.level === "blocked")
        ? { level: "blocked", label: "Sending blocked",
            detail: normal.level === "blocked"
              ? "The global automation switch prevents follow-up sends."
              : "Extended WhatsApp cannot send while the saved 24-hour follow-up switch is off. Enable and save normal follow-ups first." }
        : normal.level === "attention" || extended.level === "blocked" || extended.level === "attention"
          ? { level: "attention", label: "Needs attention",
              detail: normal.level === "active"
                ? "Normal follow-ups may still run. Extended WhatsApp needs review."
                : "Review the details below before expecting messages." }
          : { level: "active", label: "Active", detail: "At least one path is enabled; actual customer sends always depend on eligibility." };
  return { overall, normal, extended };
}

const EXTENDED_ATTEMPT_STATUSES = {
  accepted: { label: "Accepted by WhatsApp", description: "The provider accepted the request; delivery to the customer is not confirmed here.", action: "Check the conversation and provider delivery status before assuming it arrived." },
  sending: { label: "Sending / confirmation pending", description: "This attempt has no final recorded provider outcome.", action: "Review provider evidence before sending anything manually." },
  failed: { label: "Failed", description: "The recorded attempt failed; a customer message is not confirmed.", action: "Inspect the provider error and check the WhatsApp reply window before considering another message." },
  unknown: { label: "Delivery unknown", description: "The system cannot confirm whether WhatsApp received or delivered this attempt.", action: "Check the provider record and the Inbox. Do not retry blindly." },
  cancelled: { label: "Not sent (cancelled)", description: "The system cancelled the attempt; this is not a confirmed customer delivery.", action: "Check the eligibility or template reason before taking action." },
};
const EXTENDED_ELIGIBILITY_MESSAGES = {
  customer_asked_to_decide_later: ["Customer requested more time", "Respect their request. Do not send extra reminders while they are considering."],
  low_interest_extra_followup: ["Additional reminder intentionally skipped", "The customer's interest was too low for another extended message. Wait for a new enquiry."],
  no_distinct_approved_template_in_customer_language: ["No distinct approved template in customer's language", "Approve a suitable language version or choose a different template for that time. Never resend an earlier template."],
  template_already_used: ["Template already sent", "Choose a different approved template for later follow-ups, if the customer remains eligible."],
  quiet_hours: ["Quiet hours", "Wait for the configured permitted period; the worker decides whether another attempt is allowed."],
  billing_preflight_deferred: ["Meta billing verification pending", "Review verified billing evidence. Do not force a manual resend."],
  free_only_policy_deferred_no_provider_send: ["Policy-protected deferral", "The worker did not submit a provider send. Verify the reply window before retrying."],
  media_validation_failed: ["Media validation failed", "Check the approved template's required image or video attachment."],
  unsupported_or_ambiguous_template_media: ["Template or media cannot be selected safely", "Check the service-specific matching, approval and media selection."],
  opted_out: ["Customer opted out", "Do not send marketing unless the customer opts in again."],
  marketing_consent_missing: ["Marketing permission not recorded", "Review recorded consent before any promotional message."],
  whatsapp_opt_in_missing: ["WhatsApp opt-in not verified", "Check the customer's WhatsApp opt-in evidence."],
  human_takeover: ["Human handling active", "Review the conversation; staff are handling this contact."],
  staff_attention: ["Staff attention required", "Review the customer conversation before acting."],
  booked_or_closed: ["Booked or closed", "Do not chase a lead who is already booked or closed."],
  first_response_not_confirmed: ["First business reply unverified", "Check that the qualifying business reply was delivered and recorded."],
  charged_by_meta: ["Meta reported a charge", "Review the Meta billing record before assuming any free-entry eligibility."],
  free_entry_billing_unconfirmed: ["Free-entry billing not confirmed", "Wait for verified Meta pricing evidence; do not force a template send."],
  expired: ["Eligibility period expired", "A new approved contact opportunity is required before marketing."],
  previous_send_unconfirmed: ["Previous send unresolved", "Check the previous provider attempt; avoid duplicate sends."],
  previous_template_pricing_unconfirmed: ["Previous template billing unresolved", "Verify the prior template's pricing evidence."],
  staff_intervened: ["Staff intervened", "Review the conversation. Automation may not be appropriate now."],
  waiting_for_business_reply: ["Waiting for qualifying reply", "Check the most recent business reply and eligibility window."],
  recent_customer_reply: ["Customer recently replied", "Respond to the customer instead of repeating an automated reminder."],
  minimum_message_spacing: ["Too soon after another message", "Allow the normal message spacing; do not bypass the worker."],
  passes_initial_checks_verify_schedule: ["Initial checks passed", "This is not a scheduled send; other worker checks still apply."],
};
function extendedEligibilityDescription(raw) {
  const key = String(raw || "").trim();
  return EXTENDED_ELIGIBILITY_MESSAGES[key] ||
    [key ? key.replaceAll("_", " ") : "Eligibility unknown", "Review the saved contact record and provider evidence before acting."];
}
function extendedAttemptStatus(raw) {
  return EXTENDED_ATTEMPT_STATUSES[String(raw || "").trim().toLowerCase()] ||
    { label: String(raw || "Unknown status").replaceAll("_", " "),
      description: "Only a recorded provider status is available; delivery cannot be inferred.",
      action: "Review the conversation and provider evidence before taking action." };
}
function extendedAttemptTime(value) {
  if (!value || Number.isNaN(Date.parse(value))) return "Time not recorded";
  return new Date(value).toLocaleString("en-MY", {
    timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  }) + " MYT";
}

function FollowUpTool({
  isAdmin,
  form,
  setForm,
  freeOnlyAlreadyEnabled,
  freeOnlyImpactConfirmed,
  setFreeOnlyImpactConfirmed,
  savedEnabled,
  savedFreeEntryEnabled,
  savedFreeEntry,
  savedQuietHours,
  validationIssue,
  onDismissValidationIssue,
  hasUnsavedChanges,
  translationsNeedRefresh,
  translationReadyCount,
  reviewTranslations,
  setReviewTranslations,
  translationLanguage,
  setTranslationLanguage,
  activeLanguage,
  translating,
  uploadingImage,
  uploadingVideo,
  uploadingVoice,
  saving,
  services,
  clinicName,
  assessmentFirstPricingEnabled,
  promotions,
  canManagePromotions,
  savedPricingEnabled,
  onSourceMessageChange,
  onTranslationChange,
  onGenerateTranslations,
  onTranslateMessage,
  onUploadImage,
  onUploadVideo,
  onUploadVoice,
  voicePreviewUrls,
  onSave,
  toasts,
  dismissToast,
}) {
  const [expandedStepIndex, setExpandedStepIndex] = useState(null);
  const [previewStepIndex, setPreviewStepIndex] = useState(0);
  const [previewServiceName, setPreviewServiceName] = useState("");
  const [mobilePreviewOpen, setMobilePreviewOpen] = useState(false);
  const [followUpTab, setFollowUpTab] = useState("sequence");
  const [senderView, setSenderView] = useState("primary");
  const [secondarySection, setSecondarySection] = useState("service");
  const [activitySection, setActivitySection] = useState("recent");
  const [showDeliveryRules, setShowDeliveryRules] = useState(false);
  const [showBuilderHelp, setShowBuilderHelp] = useState(false);
  const [showAdvancedTemplateRules, setShowAdvancedTemplateRules] = useState(false);
  const [focusAdvancedRule, setFocusAdvancedRule] = useState(null);
  const [jumpExtendedSlotHour, setJumpExtendedSlotHour] = useState(null);
  const [proposedTemplateSchedule, setProposedTemplateSchedule] = useState(null);
  const [billingProtectionOpen, setBillingProtectionOpen] = useState(form.whatsappFreeOnly?.enabled === true);
  useEffect(() => {
    if (form.whatsappFreeOnly?.enabled === true) setBillingProtectionOpen(true);
  }, [form.whatsappFreeOnly?.enabled]);
  const [jumpStepIndex, setJumpStepIndex] = useState(null);
  useEffect(() => {
    if (validationIssue?.tab === "sequence" && /quiet hours/i.test(validationIssue.message || "")) {
      setShowDeliveryRules(true);
    }
  }, [validationIssue]);
  const [templateCatalog, setTemplateCatalog] = useState(null);
  const [templateCatalogLoading, setTemplateCatalogLoading] = useState(false);
  const [templateCatalogError, setTemplateCatalogError] = useState("");
  const [standalonePricingStatus,setStandalonePricingStatus]=useState(null);
  const [standalonePricingError,setStandalonePricingError]=useState("");
  const [standalonePricingLoading,setStandalonePricingLoading]=useState(false);
  const refreshStandalonePricing=useCallback(async()=>{
    setStandalonePricingLoading(true);
    setStandalonePricingError("");
    try{setStandalonePricingStatus(await api.getStandalonePricingStatus());}
    catch(error){setStandalonePricingStatus(null);setStandalonePricingError(error.message||"Status unavailable.");}
    finally{setStandalonePricingLoading(false);}
  },[]);
  useEffect(()=>{
    if(/^Neutro\s+Sense\b/iu.test(clinicName) && followUpTab==="pricing")refreshStandalonePricing();
  },[clinicName,followUpTab,refreshStandalonePricing]);
  const [freeEntryStatus, setFreeEntryStatus] = useState(null);
  const [freeEntryStatusError, setFreeEntryStatusError] = useState("");
  const [freeEntryStatusLoading, setFreeEntryStatusLoading] = useState(false);
  const [reconcileReason, setReconcileReason] = useState("");
  const [billingHubChecked, setBillingHubChecked] = useState(false);
  const [reconcileBusy, setReconcileBusy] = useState(false);
  const [reconcileError, setReconcileError] = useState("");
  const handleReconcile = async () => {
    if (!billingHubChecked || reconcileReason.trim().length < 30) {
      setReconcileError("Check Meta Billing Hub and provide at least 30 characters describing your investigation.");
      return;
    }
    setReconcileBusy(true);
    setReconcileError("");
    try {
      await api.reconcileWhatsAppFreeOnly({
        reservationId: freeEntryStatus?.freeOnlyGate?.reservation_id,
        reason: reconcileReason.trim(), confirmedBillingHub: true,
      });
      setReconcileReason("");
      setBillingHubChecked(false);
      await refreshFreeEntryStatus();
    } catch (error) {
      setReconcileError(error.message || "Unable to reconcile this reservation.");
    } finally {
      setReconcileBusy(false);
    }
  };
  const refreshFreeEntryStatus = useCallback(async () => {
    setFreeEntryStatusLoading(true);
    try {
      const status = await api.getFreeEntryStatus();
      setFreeEntryStatus(status);
      setFreeEntryStatusError("");
    } catch (error) {
      setFreeEntryStatusError(error.message || "Could not verify Meta billing status.");
    } finally {
      setFreeEntryStatusLoading(false);
    }
  }, []);
  useEffect(() => { refreshFreeEntryStatus(); }, [refreshFreeEntryStatus]);

  const refreshTemplateCatalog = useCallback(async (refresh = false) => {
    setTemplateCatalogLoading(true);
    setTemplateCatalogError("");
    try {
      const data = await api.getFollowUpTemplateCatalog({ refresh });
      setTemplateCatalog(data);
    } catch (err) {
      setTemplateCatalogError(err.message || "Could not load approved templates from Meta.");
    } finally {
      setTemplateCatalogLoading(false);
    }
  }, []);
  useEffect(() => {
    if ((followUpTab === "whatsapp" || savedFreeEntryEnabled) &&
        !templateCatalog && !templateCatalogLoading && !templateCatalogError) {
      refreshTemplateCatalog();
    }
  }, [followUpTab, savedFreeEntryEnabled, templateCatalog, templateCatalogLoading, templateCatalogError, refreshTemplateCatalog]);
  const saveWasInProgress = useRef(false);
  useEffect(() => {
    if (saving) {
      saveWasInProgress.current = true;
    } else if (saveWasInProgress.current) {
      saveWasInProgress.current = false;
      if (!hasUnsavedChanges) {
        refreshFreeEntryStatus();
        if (savedFreeEntryEnabled) refreshTemplateCatalog(true);
      }
    }
  }, [saving, hasUnsavedChanges, savedFreeEntryEnabled,
      refreshFreeEntryStatus, refreshTemplateCatalog]);

  // Quick template choices edit only the all-treatment TEXT rule for a given
  // existing slot. Treatment-specific media rules remain unchanged.
  function openTreatmentMediaForSlot(slotHours) {
    const currentRules = form.freeEntry?.templateRules || [];
    const existingIndex = currentRules.findIndex((rule) =>
      Number(rule.slotHours) === Number(slotHours) && rule.serviceName && rule.serviceName !== "*");
    setShowAdvancedTemplateRules(true);
    if (existingIndex >= 0) {
      setFocusAdvancedRule(existingIndex);
      return;
    }
    setFocusAdvancedRule(currentRules.length);
    setForm((current) => ({
      ...current,
      freeEntry: {
        ...current.freeEntry,
        templateRules: [
          ...(current.freeEntry?.templateRules || []),
          {
            slotHours: Number(slotHours),
            serviceName: "",
            templateName: "",
            mediaUrl: "",
            mediaKey: "",
            mediaSourceId: "",
            videoCodecVerified: false,
          },
        ],
      },
    }));
  }

  useEffect(() => {
    if (focusAdvancedRule === null || !showAdvancedTemplateRules || followUpTab !== "whatsapp") return;
    const editor = document.getElementById(`extended-template-rule-${focusAdvancedRule}`);
    if (!editor) return;
    editor.focus({ preventScroll: true });
    editor.scrollIntoView({ behavior: "smooth", block: "start" });
    setFocusAdvancedRule(null);
  }, [focusAdvancedRule, showAdvancedTemplateRules, followUpTab, form.freeEntry?.templateRules?.length]);

  function requestTemplateSchedule(nextHours) {
    const currentHours = form.freeEntry?.slotsHours || [];
    if (nextHours.join(",") === currentHours.join(",")) {
      setProposedTemplateSchedule(null);
      return;
    }
    const incompatible = (form.freeEntry?.templateRules || []).filter(
      (rule) => !nextHours.includes(Number(rule.slotHours)));
    if (incompatible.length) {
      setProposedTemplateSchedule({ hours: nextHours, baseHours: [...currentHours], incompatible });
      return;
    }
    setProposedTemplateSchedule(null);
    setForm((current) => ({
      ...current, freeEntry: { ...current.freeEntry, slotsHours: nextHours },
    }));
  }

  function confirmTemplateSchedule() {
    if (!proposedTemplateSchedule) return;
    const nextHours = proposedTemplateSchedule.hours;
    const currentHours = form.freeEntry?.slotsHours || [];
    const incompatibleNow = (form.freeEntry?.templateRules || []).filter(
      (rule) => !nextHours.includes(Number(rule.slotHours)));
    // Recheck the CURRENT full rules (including media) at the confirmation click.
    // A rule added or edited while the dialog is visible requires fresh approval.
    if (JSON.stringify(currentHours) !== JSON.stringify(proposedTemplateSchedule.baseHours)) {
      setProposedTemplateSchedule(null);
      return;
    }
    if (JSON.stringify(incompatibleNow) !== JSON.stringify(proposedTemplateSchedule.incompatible)) {
      setProposedTemplateSchedule({
        ...proposedTemplateSchedule,
        incompatible: incompatibleNow,
      });
      return;
    }
    setForm((current) => ({
      ...current,
      freeEntry: {
        ...current.freeEntry,
        slotsHours: nextHours,
        templateRules: (current.freeEntry?.templateRules || []).filter(
          (rule) => nextHours.includes(Number(rule.slotHours))),
      },
    }));
    setProposedTemplateSchedule(null);
  }

  function setSimpleSlotTemplate(slotHours, templateName) {
    setForm((current) => {
      const currentRules = current.freeEntry?.templateRules || [];
      const previous = currentRules.find((rule) =>
        Number(rule.slotHours) === Number(slotHours) && rule.serviceName === "*");
      const nextRules = currentRules.filter((rule) =>
        !(Number(rule.slotHours) === Number(slotHours) && rule.serviceName === "*"));
      if (templateName) {
        nextRules.push({
          ...(previous || {}),
          slotHours: Number(slotHours),
          serviceName: "*",
          templateName,
          // A different template may have a different header requirement.
          // Never silently reuse an incompatible old media attachment.
          mediaUrl: previous?.templateName === templateName ? previous.mediaUrl || "" : "",
          mediaKey: previous?.templateName === templateName ? previous.mediaKey || "" : "",
          mediaSourceId: previous?.templateName === templateName ? previous.mediaSourceId || "" : "",
          videoCodecVerified: previous?.templateName === templateName && previous.videoCodecVerified === true,
        });
      }
      return { ...current, freeEntry: { ...current.freeEntry, templateRules: nextRules } };
    });
  }

  function updateTemplateRule(index, patch, expectedRule = null, expectedLanguage = null) {
    setForm((current) => ({
      ...current,
      freeEntry: {
        ...current.freeEntry,
        templateRules: (current.freeEntry?.templateRules || []).map((rule, i) =>
          i === index && (expectedRule === null || rule === expectedRule) &&
          (expectedLanguage === null || current.freeEntry.language === expectedLanguage)
            ? { ...rule, ...patch } : rule),
      },
    }));
  }

  useEffect(() => {
    if (!validationIssue) return;
    setFollowUpTab(validationIssue.tab);
    if (validationIssue.tab === "whatsapp" && validationIssue.target === "extended-rule" &&
        Number.isInteger(validationIssue.ruleIndex)) {
      setShowAdvancedTemplateRules(true);
      setFocusAdvancedRule(validationIssue.ruleIndex);
    }
    if (validationIssue.tab === "sequence") {
      if (Number.isInteger(validationIssue.stepIndex)) {
        setExpandedStepIndex(validationIssue.stepIndex > 0 ? validationIssue.stepIndex - 1 : null);
        setPreviewStepIndex(validationIssue.stepIndex);
      } else if (/quiet hours/i.test(validationIssue.message || "")) {
        // Quiet hours live in Follow-up 1's advanced panel, even when the
        // user attempted to save while editing a later follow-up.
        setExpandedStepIndex(null);
        setPreviewStepIndex(0);
      }
    }
  }, [validationIssue]);

  useEffect(() => {
    if (!validationIssue || followUpTab !== validationIssue.tab) return;
    const quietHoursIssue = validationIssue.tab === "sequence" &&
      /quiet hours/i.test(validationIssue.message || "");
    if (quietHoursIssue && (expandedStepIndex !== null || !showDeliveryRules)) return;
    if (validationIssue.stepIndex > 0 &&
        expandedStepIndex !== validationIssue.stepIndex - 1) return;
    const targetId = quietHoursIssue
      ? "follow-up-advanced-delivery-panel"
      : validationIssue.tab === "sequence" && validationIssue.stepIndex > 0
        ? `follow-up-step-${validationIssue.stepIndex + 1}`
        : `follow-up-panel-${validationIssue.tab}`;
    document.getElementById(targetId)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    if (quietHoursIssue) {
      // Place keyboard focus where the staff member can correct the error.
      (document.getElementById("follow-up-quiet-start") ||
       document.querySelector('[aria-controls="follow-up-advanced-delivery-panel"]'))
        ?.focus({ preventScroll: true });
    }
  }, [validationIssue, followUpTab, expandedStepIndex, showDeliveryRules]);

  const allSteps = [
    {
      delayMinutes: form.delayMinutes,
      timingMode: form.timingMode,
      beforeWindowExpiryMinutes: form.beforeWindowExpiryMinutes,
      messageMode: form.messageMode,
      aiInstruction: form.aiInstruction,
      message: form.message,
      translations: form.translations,
      imageUrl: form.imageUrl,
      videoKey: form.videoKey,
      videoFilename: form.videoFilename,
      voiceNotes: form.voiceNotes,
      serviceOverrides: form.serviceOverrides,
    },
    ...(form.additionalSteps || []),
  ];
  const safePreviewIndex = Math.min(
    previewStepIndex,
    Math.max(0, allSteps.length - 1)
  );
  // The preview picker must not change which sequence editor is open.
  const editingStepIndex = expandedStepIndex === null ? 0 : expandedStepIndex + 1;
  const previewStep = allSteps[safePreviewIndex] || allSteps[0];
  const editingStep = allSteps[editingStepIndex] || allSteps[0];
  const editingIssue = followUpStepSetupIssue(editingStep, services);
  const previewOverride =
    (previewStep?.serviceOverrides || []).find(
      (item) => item.serviceName === previewServiceName
    ) || null;
  const previewCopySource = previewOverride || previewStep;
  const previewMediaSource =
    previewOverride && (previewOverride.imageUrl || previewOverride.videoKey || Object.values(previewOverride.voiceNotes || {}).some(note => note?.key))
      ? previewOverride
      : previewStep;
  const previewMessage =
    previewCopySource?.translations?.[translationLanguage] ||
    previewCopySource?.message ||
    "Your follow-up message will appear here.";
  const previewVoiceNote = previewMediaSource?.voiceNotes?.[translationLanguage];
  const previewVoiceUrl = previewVoiceNote?.previewKey
    ? voicePreviewUrls[previewVoiceNote.previewKey] || `/api/config/automated-follow-up/voice-preview?key=${encodeURIComponent(previewVoiceNote.previewKey)}`
    : "";
  const previewVideoUrl = previewMediaSource?.videoKey
    ? `/api/config/automated-follow-up/video-preview?key=${encodeURIComponent(previewMediaSource.videoKey)}`
    : "";
  const lastDelay = allSteps[allSteps.length - 1]?.delayMinutes;
  const suggestedNextDelay = nextSequenceDelay(lastDelay);
  const simpleApprovedTextTemplates = [...new Map(
    (templateCatalog?.templates || [])
      .filter((template) => supportedForAutomation(template) && (template.header?.format || "TEXT") === "TEXT")
      .map((template) => [template.name, template])
  ).values()].sort((a, b) => a.name.localeCompare(b.name));
  const simpleRuleSlots = form.freeEntry?.slotsHours || [];
  const simpleConfiguredNames = simpleRuleSlots.map((hours) =>
    (form.freeEntry?.templateRules || []).find((rule) =>
      Number(rule.slotHours) === Number(hours) && rule.serviceName === "*")?.templateName
      || form.freeEntry?.templateName || ""
  ).filter(Boolean);
  const hasDuplicateExtendedNames = new Set(simpleConfiguredNames).size < simpleConfiguredNames.length;
  const operationalReadiness = followUpOperationalReadiness({
    savedEnabled, savedFreeEntryEnabled, savedFreeEntry, savedQuietHours, assessmentFirstPricingEnabled,
    status: freeEntryStatus, statusError: freeEntryStatusError,
    statusLoading: freeEntryStatusLoading, catalog: templateCatalog,
    catalogLoading: templateCatalogLoading, catalogError: templateCatalogError,
  });
  const hasPromotionFollowUps = (Array.isArray(promotions) ? promotions : []).some(
    (promotion) =>
      String(promotion?.followUpMessage || "").trim() ||
      Object.values(promotion?.followUpTranslations || {}).some(
        (message) => String(message || "").trim()
      ) ||
      (Array.isArray(promotion?.packages) ? promotion.packages : []).some(
        (item) =>
          String(item?.followUpMessage || "").trim() ||
          Object.values(item?.followUpTranslations || {}).some(
            (message) => String(message || "").trim()
          )
      )
  );

  useEffect(() => {
    if (
      previewServiceName &&
      !(previewStep?.serviceOverrides || []).some(
        (item) => item.serviceName === previewServiceName
      )
    ) {
      setPreviewServiceName("");
    }
  }, [previewServiceName, previewStep]);

  function editExtendedFollowUpHour(hours) {
    setFollowUpTab("whatsapp");
    setJumpExtendedSlotHour(hours);
  }

  useEffect(() => {
    if (followUpTab !== "whatsapp" || jumpExtendedSlotHour === null) return;
    const target = document.getElementById(`extended-follow-up-time-${jumpExtendedSlotHour}`);
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    setJumpExtendedSlotHour(null);
  }, [followUpTab, jumpExtendedSlotHour]);

  function editSequenceStep(index) {
    setPreviewStepIndex(index);
    setPreviewServiceName("");
    setExpandedStepIndex(index > 0 ? index - 1 : null);
    setJumpStepIndex(index);
  }

  useEffect(() => {
    if (jumpStepIndex === null || followUpTab !== "sequence") return;
    // The existing editor is mounted after the accordion changes. Move keyboard
    // focus as well as scroll position so it is usable without a pointer.
    const editor = document.getElementById(`follow-up-step-${jumpStepIndex + 1}`);
    if (!editor) return;
    editor.focus({ preventScroll: true });
    editor.scrollIntoView({ behavior: "smooth", block: "start" });
    setJumpStepIndex(null);
  }, [jumpStepIndex, followUpTab, expandedStepIndex]);

  function addAdditionalStep() {
    if (form.additionalSteps.length >= 2 || suggestedNextDelay === null) return;
    const nextIndex = form.additionalSteps.length;
    setForm((current) => ({
      ...current,
      additionalSteps: [
        ...current.additionalSteps,
        {
          delayMinutes: suggestedNextDelay,
          timingMode: "after_reply",
          beforeWindowExpiryMinutes: 120,
          messageMode: "fixed",
          aiInstruction: "",
          message: "",
          translations: { en: "", ms: "", zh: "" },
          imageUrl: "",
          videoKey: "",
          videoFilename: "",
          voiceNotes: {},
          serviceOverrides: [],
        },
      ],
    }));
    setExpandedStepIndex(nextIndex);
    setPreviewStepIndex(nextIndex + 1);
    setPreviewServiceName("");
    setJumpStepIndex(nextIndex + 1);
  }

  function goToNextStep() {
    if (editingStepIndex + 1 < allSteps.length) {
      editSequenceStep(editingStepIndex + 1);
    } else {
      addAdditionalStep();
    }
  }

  function updateAdditionalStep(index, patch) {
    setForm((current) => ({
      ...current,
      additionalSteps: current.additionalSteps.map((step, stepIndex) =>
        stepIndex === index ? { ...step, ...patch } : step
      ),
    }));
  }

  function removeAdditionalStep(index) {
    setForm((current) => ({
      ...current,
      additionalSteps: current.additionalSteps.filter(
        (_, stepIndex) => stepIndex !== index
      ),
    }));
    setExpandedStepIndex(null);
    setPreviewStepIndex((current) =>
      current > index + 1 ? current - 1 : Math.min(current, index)
    );
  }

  return (
    <ToolShell
      title="Automated follow-up"
      description="Send a short sequence when a customer goes quiet, with optional service-specific messages."
      switchLabel="24-hour follow-ups"
      showStatusControl={false}
      enabled={form.enabled}
      savedEnabled={savedEnabled}
      hasUnsavedChanges={senderView === "primary" && hasUnsavedChanges}
      onToggle={() => setForm((current) => ({ ...current, enabled: !current.enabled }))}
      saveLabel="Save changes"
      saving={saving || translating}
      saveDisabled={
        saving ||
        translating ||
        uploadingImage ||
        uploadingVideo ||
        uploadingVoice ||
        !hasUnsavedChanges
      }
      onSave={onSave}
      toasts={toasts}
      dismissToast={dismissToast}
    >
      <nav role="tablist" aria-label="Follow-up sender" className="mb-4 grid gap-2 rounded-2xl border border-[var(--color-border)] bg-white p-2 sm:grid-cols-2">
        {[
          ["primary", "Primary WhatsApp", "Main sequence and shared channel settings"],
          ["secondary", "Secondary WhatsApp", "Separate follow-ups and templates"],
        ].map(([id, title, subtitle]) => (
          <button key={id} id={`follow-up-sender-${id}`} role="tab" aria-label={title} aria-selected={senderView === id}
            aria-controls={`follow-up-sender-panel-${id}`} onClick={() => setSenderView(id)}
            className={`rounded-xl border p-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--color-primary)] ${senderView === id
              ? "border-[var(--color-primary)] bg-[var(--color-primary-light)]/50" : "border-transparent hover:bg-[var(--color-bg)]"}`}>
            <span className="block text-sm font-bold">{title}</span>
            <span className="mt-1 block text-xs text-[var(--color-text-muted)]">{subtitle}</span>
          </button>
        ))}
      </nav>
      <div id="follow-up-sender-panel-secondary" role="tabpanel" aria-labelledby="follow-up-sender-secondary"
        className={senderView === "secondary" ? "space-y-4" : "hidden"}>
        {hasUnsavedChanges && <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          Primary changes are still unsaved. Return to Primary WhatsApp to save them.
        </p>}
        <nav role="tablist" aria-label="Secondary follow-up sections"
          className="grid grid-cols-3 gap-1.5 rounded-xl border border-[var(--color-border)] bg-white p-1.5">
          {[["service","Messages"],["marketing","Templates"],["media","Media"]].map(([id,label]) => (
            <button type="button" key={id} id={`secondary-tab-${id}`} role="tab"
              aria-selected={secondarySection===id} aria-controls={`secondary-panel-${id}`}
              onClick={() => setSecondarySection(id)}
              className={`min-h-11 shrink-0 flex-1 rounded-lg px-3 py-2 text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--color-primary)] sm:text-sm ${secondarySection===id
                ? "bg-[var(--color-primary-light)] text-[var(--color-primary)]"
                : "text-[var(--color-text-muted)] hover:bg-[var(--color-bg)]"}`}>{label}</button>
          ))}
        </nav>
        <div role="tabpanel" id={`secondary-panel-${secondarySection}`} aria-labelledby={`secondary-tab-${secondarySection}`}>
          <div className={secondarySection === "media" ? "hidden" : ""}>
            <ArielFollowUpRules active={senderView === "secondary"} section={secondarySection} />
          </div>
          {senderView === "secondary" && secondarySection === "media" && <ArielMediaReview />}
        </div>
      </div>
      <div id="follow-up-sender-panel-primary" role="tabpanel" aria-labelledby="follow-up-sender-primary"
        className={senderView === "primary" ? "" : "hidden"}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--color-border)] bg-white px-4 py-3">
          <div>
            <h2 className="text-sm font-bold">Main follow-up sequence</h2>
            <p className="mt-0.5 text-xs text-[var(--color-text-muted)]">Primary WhatsApp and supported social channels</p>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs font-semibold text-[var(--color-text-muted)]">
              {form.enabled !== savedEnabled ? (form.enabled ? "On after save" : "Off after save") : form.enabled ? "On" : "Off"}
            </span>
            <Switch checked={form.enabled} onChange={() => setForm((current) => ({ ...current, enabled: !current.enabled }))}
              ariaLabel="Enable 24-hour follow-ups" />
          </div>
        </div>
        {uploadingVideo && (
        <div
          role="status"
          className="mb-5 flex items-start gap-3 rounded-xl border border-[var(--color-primary)]/20 bg-[var(--color-primary-light)]/55 px-3.5 py-3"
        >
          <Spinner className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-primary)]" />
          <div>
            <p className="text-xs font-semibold text-[var(--color-primary)]">Checking video…</p>
            <p className="mt-0.5 text-[11px] leading-4 text-[var(--color-text-muted)]">
              Checking MP4 size and codec compatibility. This server will not compress or convert the video.
            </p>
          </div>
        </div>
      )}

      <section aria-label="Follow-up activation overview" className="mb-4 rounded-xl border border-[var(--color-border)] bg-white p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-bold">Follow-up readiness</h2>
            <p className="mt-1 text-xs text-[var(--color-text-muted)]">
              Saved setup, Meta templates and delivery safeguards
            </p>
          </div>
          <span aria-label={`Overall follow-up readiness: ${operationalReadiness.overall.label}`}
            className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${followUpReadinessTone(operationalReadiness.overall.level)}`}>
            {operationalReadiness.overall.label}
          </span>
        </div>
        {hasUnsavedChanges && (
          <p role="status" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            Unsaved changes are not live. Readiness reflects the last saved settings.
          </p>
        )}
        <details className="group mt-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)]">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--color-primary)] [&::-webkit-details-marker]:hidden">
            <span>View details and checks</span>
            <span className="text-[var(--color-text-muted)] group-open:hidden">Show</span>
            <span className="hidden text-[var(--color-text-muted)] group-open:inline">Hide</span>
          </summary>
          <div className="border-t border-[var(--color-border)] bg-white p-3">
            <p className="text-xs leading-5 text-[var(--color-text-muted)]">{operationalReadiness.overall.detail}</p>
            <p className="mt-2 text-xs leading-5 text-[var(--color-text-muted)]">
              Readiness is based on saved settings and available verification. It is not a promise of delivery or zero Meta charges.
            </p>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {[
                { title: "24-hour follow-ups", status: operationalReadiness.normal, tab: "sequence" },
                { title: "Extended WhatsApp templates", status: operationalReadiness.extended,
                  tab: operationalReadiness.extended.target || "whatsapp" },
              ].map((item) => (
                <div key={item.title} className="rounded-lg border border-[var(--color-border)] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold">{item.title}</h3>
                    <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${followUpReadinessTone(item.status.level)}`}>{item.status.label}</span>
                  </div>
                  <p className="mt-2 text-xs leading-5 text-[var(--color-text-muted)]">{item.status.detail}</p>
                  <button type="button" onClick={() => setFollowUpTab(item.tab)}
                    className="mt-2 min-h-10 rounded-lg px-2 text-xs font-semibold text-[var(--color-primary)]">
                    {item.tab === "sequence" ? "Review sequence" : "Review WhatsApp setup"}
                  </button>
                </div>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--color-text-muted)]">
              <p>Template server: {freeEntryStatusError ? "Unavailable" : !freeEntryStatus ? "Checking" : freeEntryStatus.enabledOnServer ? "On" : "Off"}
                {" · "}Saved templates: {savedFreeEntryEnabled ? "On" : "Off"}</p>
              <button type="button" onClick={() => { refreshFreeEntryStatus(); if (savedFreeEntryEnabled) refreshTemplateCatalog(true); }}
                disabled={freeEntryStatusLoading || templateCatalogLoading}
                className="min-h-10 rounded-lg border border-[var(--color-border)] bg-white px-3 font-semibold text-[var(--color-primary)] disabled:opacity-50">
                {freeEntryStatusLoading || templateCatalogLoading ? "Checking…" : "Recheck readiness"}
              </button>
            </div>
          </div>
        </details>
        {form.freeEntry?.enabled === true && freeEntryStatus && !freeEntryStatus.enabledOnServer && (
          <p role="status" className="mt-2 text-xs text-amber-700">
            Extended templates are selected in Tools but the server sending switch is off. No extended templates will be sent.
          </p>
        )}
        {freeEntryStatus?.freeOnlyEnabled && Number(freeEntryStatus.billingSafety?.since_switch || 0) > 0 && (
          <p role="alert" className="mt-3 rounded-lg border border-red-300 bg-red-50 p-3 text-sm font-semibold text-red-700">
            WhatsApp billing alarm: Meta reported an unexpected billable callback since strict protection was enabled.
            Verified free-entry sends are blocked until staff investigate. Any 24-hour exception currently enabled in Tools (text replies and/or staff media) may still be sent and may be billed.
            Open WhatsApp templates for the audit details.
          </p>
        )}
        {freeEntryStatus?.freeOnlyEnabled &&
          freeEntryStatus.freeOnlyGate?.status &&
          freeEntryStatus.freeOnlyGate.status !== "idle" &&
          Number(freeEntryStatus.billingSafety?.since_switch || 0) === 0 && (
          <p role="status" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
            WhatsApp billing verification pending ({String(freeEntryStatus.freeOnlyGate.status).replaceAll("_", " ")}).
            Additional strict-mode WhatsApp sends are blocked until pricing evidence is resolved.
            Review the reservation under WhatsApp templates.
          </p>
        )}
        {freeEntryStatus?.strictSevenDayBlocked === true && form.freeEntry?.enabled === true && (
          <p role="status" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
            Extended WhatsApp days 4–7 are unavailable until non-billable post-72-hour evidence is verified for this account.
            The scheduler will defer those template slots rather than risk a charge.
          </p>
        )}
        {freeEntryStatusError && (
          <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            <p className="min-w-0 flex-1">
              WhatsApp eligibility and billing status could not be verified: {freeEntryStatusError}
              {" "}Do not assume extended templates are active or free.
            </p>
            <button type="button" onClick={refreshFreeEntryStatus} disabled={freeEntryStatusLoading}
              className="rounded-lg border border-amber-500 px-3 py-2 text-xs font-semibold disabled:opacity-50">
              {freeEntryStatusLoading ? "Checking…" : "Retry check"}
            </button>
          </div>
        )}
      </section>

      <nav role="tablist" aria-label="Follow-up sections"
        className="mb-4 grid grid-cols-3 gap-1.5 rounded-xl border border-[var(--color-border)] bg-white p-1.5 sm:flex">
        {[
          ["sequence", "Sequence"],
          ["pricing", "Pricing"],
          ["whatsapp", "Templates"],
          ["activity", "Activity"],
          ["performance", "Results"],
        ].map(([key, label]) => (
          <button type="button" key={key} id={`follow-up-tab-${key}`} role="tab"
            aria-selected={followUpTab === key} aria-controls={`follow-up-panel-${key}`}
            onClick={() => setFollowUpTab(key)}
            className={`min-h-11 shrink-0 flex-1 rounded-lg px-3 py-2 text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)] sm:text-sm ${followUpTab === key
              ? "bg-[var(--color-primary-light)] text-[var(--color-primary)]"
              : "text-[var(--color-text-muted)] hover:bg-[var(--color-bg)]"}`}>
            {label}
          </button>
        ))}
      </nav>

      {validationIssue && (
        <div role="alert" className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-800">
          <div>
            <p className="font-semibold">Fix this setting before saving</p>
            <p className="mt-1">{validationIssue.message}</p>
            <p className="mt-1 text-xs">
              Opened {validationIssue.tab === "whatsapp" ? "WhatsApp templates" : "Sequence"}
              {validationIssue.stepIndex !== null ? ` · Follow-up ${validationIssue.stepIndex + 1}` : ""}.
            </p>
          </div>
          <button type="button" onClick={onDismissValidationIssue}
            aria-label="Dismiss follow-up validation message"
            className="shrink-0 rounded-lg px-2 py-1 text-xs font-semibold text-red-800 hover:bg-red-100">
            Dismiss
          </button>
        </div>
      )}

      <div data-testid="follow-up-editor-layout"
        className={`grid gap-5 ${followUpTab === "sequence" ? "xl:grid-cols-[minmax(0,1.3fr)_minmax(19rem,0.7fr)]" : "xl:grid-cols-1"}`}>
        <div className="order-2 min-w-0 xl:order-1">
          <div id="follow-up-panel-sequence" role="tabpanel" aria-labelledby="follow-up-tab-sequence" className={followUpTab === "sequence" ? "space-y-5" : "hidden"}>
            <section aria-label="Follow-up sequence overview" className="rounded-xl border border-[var(--color-border)] bg-white p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold">Sequence at a glance</h2>
                  <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">
                    Customer follow-up journey: regular and extended WhatsApp steps in one place. Select any step to edit it; timing and delivery are conditional.
                  </p>
                </div>
                <span className="rounded-full bg-[var(--color-bg)] px-2.5 py-1 text-[11px] font-semibold text-[var(--color-text-muted)]">
                  {allSteps.length} regular · {(form.freeEntry?.slotsHours || []).length} extended times
                </span>
              </div>
              {hasUnsavedChanges && (
                <p role="status" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                  Previewing unsaved configuration — the live automation still uses last-saved settings.
                </p>
              )}
              <ol aria-label="Follow-up sequence timeline" className="mt-4 space-y-2">
                {allSteps.map((step, index) => {
                  const selected = editingStepIndex === index;
                  const previewingDifferentStep = safePreviewIndex === index && !selected;
                  const overrides = step.serviceOverrides || [];
                  const setupIssue = followUpStepSetupIssue(step, services);
                  const messagePreview = step.messageMode === "ai"
                    ? "AI writes a message based on this customer's conversation"
                    : String(step.message || "").trim() || "Add a message to this follow-up";
                  return (
                    <li key={index} className="relative pl-9">
                      {index < allSteps.length - 1 && (
                        <span aria-hidden="true" className="absolute -bottom-3 left-[13px] top-7 w-px bg-[var(--color-border)]" />
                      )}
                      <span aria-hidden="true" className={`absolute left-0 top-3 flex h-7 w-7 items-center justify-center rounded-full border text-xs font-bold ${selected
                        ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-white"
                        : "border-[var(--color-border)] bg-white text-[var(--color-text-muted)]"}`}>
                        {index + 1}
                      </span>
                      <button
                        type="button"
                        aria-label={`Edit Follow-up ${index + 1} from sequence overview`}
                        aria-current={selected ? "step" : undefined}
                        onClick={() => editSequenceStep(index)}
                        className={`w-full min-w-0 rounded-xl border px-3 py-3 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)] ${selected
                          ? "border-[var(--color-primary)] bg-[var(--color-primary-light)]/45"
                          : "border-[var(--color-border)] bg-[var(--color-bg)] hover:border-[var(--color-primary)]/40"}`}
                      >
                        <span className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-semibold">Follow-up {index + 1}</span>
                          <span className="text-[11px] font-semibold text-[var(--color-primary)]">
                            {selected ? "Editing" : "Edit step"}
                          </span>
                        </span>
                        <span className="mt-1 block text-xs leading-5 text-[var(--color-text-muted)]">
                          {sequenceTargetSummary(step)}
                        </span>
                        <span className="mt-1 block truncate text-xs text-[var(--color-text-muted)]" title={messagePreview}>
                          {messagePreview}
                        </span>
                        {overrides.length > 0 && (
                          <span className="mt-1 block text-[11px] text-[var(--color-text-muted)]">
                            {overrides.length} treatment-specific {overrides.length === 1 ? "message" : "messages"}
                          </span>
                        )}
                        <StepSummaryChips step={step} />
                        <span className={`mt-2 block text-[11px] font-semibold ${setupIssue ? "text-amber-700" : "text-[var(--color-text-muted)]"}`}>
                          {setupIssue || "Message added"}
                        </span>
                        {previewingDifferentStep && (
                          <span className="mt-1 block text-[11px] font-semibold text-[var(--color-text-muted)]">
                            Previewing only — select Edit step to open the editor
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ol>
              <details className="group mt-3 rounded-xl border border-[var(--color-border)]">
                <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-3 py-3 text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--color-primary)] [&::-webkit-details-marker]:hidden">
                  <span>Extended WhatsApp timeline · {(form.freeEntry?.slotsHours || []).length} times</span>
                  <span className="text-[var(--color-primary)] group-open:hidden">View</span>
                  <span className="hidden text-[var(--color-primary)] group-open:inline">Hide</span>
                </summary>
                <div className="border-t border-[var(--color-border)] px-3 pb-3">
              <ol aria-label="Extended WhatsApp follow-up timeline" className="mt-2 space-y-2">
                <li className="relative mt-4 pl-9">
                  <span aria-hidden="true" className="absolute left-0 top-2 flex h-7 w-7 items-center justify-center rounded-full border border-[var(--color-border)] bg-white text-[var(--color-text-muted)]">W</span>
                  <div className="rounded-xl border border-dashed border-[var(--color-border)] bg-[var(--color-bg)] p-3">
                    <p className="text-xs font-bold">After 24 hours · WhatsApp templates</p>
                    <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">
                      Possible attempts only. Requires an approved template, recorded consent and verified Meta eligibility.
                      Repeated templates, new replies, appointments or billing safeguards may skip a message.
                    </p>
                    <p className="mt-2 text-xs font-semibold">
                      Saved setup: {!savedFreeEntryEnabled ? "Paused" : !savedEnabled ? "Sending blocked" : "Enabled in Tools"}
                    </p>
                    {hasUnsavedChanges && (
                      <p className="mt-1 text-xs text-amber-800">
                        Draft preview: {!form.freeEntry?.enabled ? "Paused" : !form.enabled ? "Sending blocked" : "Enabled if saved"} (not live)
                      </p>
                    )}
                  </div>
                </li>
                {(form.freeEntry?.slotsHours || []).map((hours, slotIndex) => {
                  const rules = (form.freeEntry?.templateRules || []).filter(rule => Number(rule.slotHours) === Number(hours));
                  const fallback = rules.find(rule => rule.serviceName === "*")?.templateName || form.freeEntry?.templateName || "";
                  const treatmentRules = rules.filter(rule => rule.serviceName && rule.serviceName !== "*");
                  const hasMedia = treatmentRules.some(rule => Boolean(rule.mediaKey || rule.mediaUrl));
                  const earlierNames = (form.freeEntry?.slotsHours || []).slice(0, slotIndex).map(previousHour =>
                    (form.freeEntry?.templateRules || []).find(rule =>
                      Number(rule.slotHours) === Number(previousHour) && rule.serviceName === "*")?.templateName ||
                    form.freeEntry?.templateName || "");
                  const isRepeated = Boolean(fallback) && earlierNames.includes(fallback);
                  return (
                    <li key={`extended-timeline-${hours}-${slotIndex}`} className="relative pl-9">
                      <span aria-hidden="true" className="absolute left-0 top-3 flex h-7 w-7 items-center justify-center rounded-full border border-[var(--color-border)] bg-white text-xs font-bold text-[var(--color-text-muted)]">
                        {allSteps.length + slotIndex + 1}
                      </span>
                      <button type="button"
                        aria-label={`Edit extended WhatsApp +${hours}h follow-up`}
                        onClick={() => editExtendedFollowUpHour(hours)}
                        className="w-full min-w-0 rounded-xl border border-[var(--color-border)] bg-white px-3 py-3 text-left hover:border-[var(--color-primary)]/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)]">
                        <span className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-semibold">Extended WhatsApp · +{hours}h</span>
                          <span className="text-xs font-semibold text-[var(--color-primary)]">Edit template</span>
                        </span>
                        <span className="mt-1 block text-xs text-[var(--color-text-muted)]">
                          {extendedFollowUpSlotLabel(hours)} · possible attempt, not a scheduled guarantee
                        </span>
                        <span className="mt-1 block break-words text-xs text-[var(--color-text-muted)]">
                          {fallback ? `Default template: ${fallback}` : "No default template selected"}
                        </span>
                        {treatmentRules.length > 0 && (
                          <span className="mt-1 block text-xs text-[var(--color-text-muted)]">
                            {treatmentRules.length} treatment-specific rule{treatmentRules.length === 1 ? "" : "s"}{hasMedia ? " · media configured" : ""}
                          </span>
                        )}
                        {isRepeated && (
                          <span className="mt-2 block text-xs font-semibold text-amber-800">
                            May be skipped — this marketing template was selected earlier and cannot be resent within the verified period.
                          </span>
                        )}
                        {!form.freeEntry?.enabled && <span className="mt-1 block text-xs font-semibold text-amber-800">Extended follow-ups paused</span>}
                      </button>
                    </li>
                  );
                })}
              </ol>
                </div>
              </details>

              <div aria-label="Selected follow-up" className="mt-4 rounded-xl border border-[var(--color-primary)]/20 bg-[var(--color-primary-light)]/35 px-3.5 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--color-primary)]">Editing Follow-up {editingStepIndex + 1} of {allSteps.length}</p>
                    <p className="mt-1 text-xs text-[var(--color-text-muted)]">{followUpTimingSummary(editingStep)} · {editingIssue || "Message added"}</p>
                  </div>
                  {editingStepIndex > 0 && (
                    <button
                      type="button"
                      onClick={() => editSequenceStep(0)}
                      className="rounded-lg border border-[var(--color-primary)]/25 bg-white px-3 py-2 text-xs font-semibold text-[var(--color-primary)]"
                    >
                      Back to Follow-up 1
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  aria-expanded={showBuilderHelp}
                  onClick={() => setShowBuilderHelp((open) => !open)}
                  className="mt-2 text-xs font-semibold text-[var(--color-primary)] hover:underline"
                >
                  {showBuilderHelp ? "Hide setup guide" : "How to set up a follow-up"}
                </button>
                {showBuilderHelp && (
                  <p className="mt-2 text-xs leading-5 text-[var(--color-text-muted)]">
                    Choose a step, write its message or AI fallback, optionally attach one image or video,
                    and add treatment-specific messages only if needed. Review the preview, then Save changes.
                    The scheduler still decides whether a customer is eligible.
                  </p>
                )}
              </div>
              {!/^Neutro\s+Sense\b/iu.test(clinicName) && form.pricingReminder?.enabled === true && (
                <section aria-label="Pricing reminder dependency" className="mt-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold">Optional pricing reminder</p>
                    <button
                      type="button"
                      onClick={() => {
                        setFollowUpTab("pricing");
                        document.getElementById("follow-up-tab-pricing")?.focus();
                      }}
                      className="text-[11px] font-semibold text-[var(--color-primary)] hover:underline">
                      View pricing settings
                    </button>
                  </div>
                  <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">
                    {allSteps.length < 3
                      ? "Enabled in settings, but cannot send without Follow-up 3. Add the third step before expecting pricing reminders."
                      : "Eligible no sooner than 5 minutes after the provider accepts Follow-up 3. Treatment, media, spacing and the reply window are still checked."}
                  </p>
                </section>
              )}
              <div className="mt-3 rounded-lg bg-[var(--color-bg)] px-3 py-3 text-xs leading-5 text-[var(--color-text-muted)]">
                {form.quietHours?.enabled !== false
                  ? `Quiet hours: ${form.quietHours?.start || "00:00"}–${form.quietHours?.end || "07:00"} (clinic timezone). Regular follow-ups wait; the eligible final pre-expiry step can move earlier.`
                  : "Quiet hours are off. Channel reply-window deadlines and message spacing still apply."}
                <details className="mt-1.5">
                  <summary className="cursor-pointer font-semibold text-[var(--color-primary)]">Why might a step not send?</summary>
                  <p className="mt-1">
                    A customer reply stops the remaining steps in the current sequence. A later eligible AI or staff reply can start a new sequence.
                    Bookings, human takeover, opt-outs, unconfirmed earlier sends, closed reply windows or insufficient safe spacing
                    can also stop a step. The scheduler makes the final decision.
                  </p>
                </details>
              </div>
            </section>
          {editingStepIndex === 0 && (
          <>
          <Card>
            <SectionHeading
              number="1"
              title="When should the first message go out?"
              description="Set the first message timing. Open advanced options only when you need to change delivery rules."
            />
            <div className="mt-6 max-w-md">
              <FollowUpTimingFields
                step={form}
                label="Follow-up 1 timing"
                onChange={(patch) =>
                  setForm((current) => ({ ...current, ...patch }))
                }
              />
            </div>

            <button
              type="button"
              aria-expanded={showDeliveryRules}
              aria-controls="follow-up-advanced-delivery-panel"
              onClick={() => setShowDeliveryRules((open) => !open)}
              className="mt-5 flex w-full items-center justify-between gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-4 py-3 text-left hover:border-[var(--color-primary)]/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)]"
            >
              <span>
                <span className="block text-sm font-semibold">Advanced delivery options</span>
                <span className="mt-1 block text-xs text-[var(--color-text-muted)]">
                  {form.triggerMode === "staff" ? "Staff replies only" : "AI and staff replies"} · {form.quietHours?.enabled === false
                    ? "Quiet hours off"
                    : `Quiet ${form.quietHours?.start || "00:00"}–${form.quietHours?.end || "07:00"}`}
                </span>
              </span>
              <span className="shrink-0 text-xs font-semibold text-[var(--color-primary)]">
                {showDeliveryRules ? "Hide" : "Edit"}
              </span>
            </button>
            <div
              id="follow-up-advanced-delivery-panel"
              role="region"
              aria-label="Advanced delivery settings"
              className={`mt-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-4 ${showDeliveryRules ? "" : "hidden"}`}
            >
              <fieldset >
                <legend className="text-sm font-semibold">Start the sequence after</legend>
                <div className="mt-2 space-y-2">
                  <Choice
                    checked={form.triggerMode === "all"}
                    label="Any outgoing message"
                    description="Messages sent by the AI or clinic staff can start the sequence."
                    onChange={() => setForm((current) => ({ ...current, triggerMode: "all" }))}
                  />
                  <Choice
                    checked={form.triggerMode === "staff"}
                    label="Staff messages only"
                    description="AI replies will not start a follow-up sequence."
                    onChange={() => setForm((current) => ({ ...current, triggerMode: "staff" }))}
                  />
                </div>
              </fieldset>
              <div className="mt-5 border-t border-[var(--color-border)] pt-4">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-sm font-semibold">Quiet hours</p>
                  <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">
                    Do not send automated follow-ups while customers are likely sleeping. Uses the clinic timezone.
                  </p>
                </div>
                <Switch
                  checked={form.quietHours?.enabled !== false}
                  ariaLabel="Follow-up quiet hours"
                  onChange={() =>
                    setForm((current) => ({
                      ...current,
                      quietHours: {
                        ...(current.quietHours || DEFAULT_FOLLOW_UP.quietHours),
                        enabled: current.quietHours?.enabled === false,
                      },
                    }))
                  }
                />
              </div>

              {form.quietHours?.enabled !== false && (
                <div className="mt-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="follow-up-quiet-start" className="text-xs font-semibold">Quiet from</label>
                      <input
                        id="follow-up-quiet-start"
                        aria-label="Follow-up quiet hours start"
                        type="time"
                        value={form.quietHours?.start || "00:00"}
                        onChange={(event) =>
                          setForm((current) => ({
                            ...current,
                            quietHours: {
                              ...(current.quietHours || DEFAULT_FOLLOW_UP.quietHours),
                              start: event.target.value,
                            },
                          }))
                        }
                        className="mt-1.5 w-full rounded-xl border border-[var(--color-border)] bg-white px-3 py-2.5 text-sm outline-none focus:border-[var(--color-primary)]"
                      />
                    </div>
                    <div>
                      <label htmlFor="follow-up-quiet-end" className="text-xs font-semibold">Resume at</label>
                      <input
                        id="follow-up-quiet-end"
                        aria-label="Follow-up quiet hours end"
                        type="time"
                        value={form.quietHours?.end || "07:00"}
                        onChange={(event) =>
                          setForm((current) => ({
                            ...current,
                            quietHours: {
                              ...(current.quietHours || DEFAULT_FOLLOW_UP.quietHours),
                              end: event.target.value,
                            },
                          }))
                        }
                        className="mt-1.5 w-full rounded-xl border border-[var(--color-border)] bg-white px-3 py-2.5 text-sm outline-none focus:border-[var(--color-primary)]"
                      />
                    </div>
                  </div>
                  <p className="mt-2 text-[10px] leading-4 text-[var(--color-text-muted)]">
                    Follow-ups normally wait until quiet hours end. The final pre-expiry step may move earlier when eligible. Sends are skipped if safe spacing and reply-window limits cannot be met.
                  </p>
                </div>
              )}
              </div>
            </div>
          </Card>

          <Card id="follow-up-step-1" ariaLabel="Follow-up 1 editor">
            <SectionHeading
              number="2"
              title="Follow-up 1"
              description={form.messageMode === "ai"
                ? "AI writes from the recent conversation. Configure the fallback, media and service targeting together here."
                : "Configure the default message, languages, media and optional service-specific version in one place."}
            />
            {hasPromotionFollowUps && (
              <div className="mt-4 rounded-xl border border-[var(--color-primary)]/20 bg-[var(--color-primary-light)]/45 px-3.5 py-3">
                <p className="text-xs font-semibold text-[var(--color-primary)]">Promotion override is available</p>
                <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">
                  For an eligible recent price/package enquiry, a configured promotion follow-up can replace Follow-up 1. If no safe promotion match is found, this normal Follow-up 1 is used.
                </p>
              </div>
            )}

            <FollowUpMessageMode
              mode={form.messageMode}
              instruction={form.aiInstruction}
              onChange={(patch) => setForm((current) => ({ ...current, ...patch }))}
            />

            <div className="mt-6 flex items-center justify-between gap-3">
              <label htmlFor="follow-up-message" className="text-sm font-semibold">
                {form.messageMode === "ai" ? "Fallback message" : "Default message"}
              </label>
              <span className="text-xs text-[var(--color-text-muted)]">{form.message.length}/1000</span>
            </div>
            <textarea
              id="follow-up-message"
              rows="4"
              maxLength="1000"
              value={form.message}
              onChange={(event) => onSourceMessageChange(event.target.value)}
              className="mt-2 w-full resize-y rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-3.5 py-3 text-sm leading-6 outline-none focus:border-[var(--color-primary)] focus:ring-2 focus:ring-[var(--color-primary-light)]"
            />

            <div className="mt-5 border-t border-[var(--color-border)] pt-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold">Customer languages</p>
                    <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-[var(--color-text-muted)]">English · BM · 中文</span>
                  </div>
                  <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">
                    {translationsNeedRefresh
                      ? "Language versions will refresh automatically when you save. Manual edits made after the latest message change are kept."
                      : `${translationReadyCount} language versions are ready and matched to the customer automatically.`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setReviewTranslations((current) => !current)}
                  className="shrink-0 text-xs font-semibold text-[var(--color-primary)] hover:underline"
                >
                  {reviewTranslations ? "Hide translations" : "Review translations"}
                </button>
              </div>

              {reviewTranslations && (
                <div className="mt-4 border-t border-[var(--color-border)] pt-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-xs text-[var(--color-text-muted)]">Review or fine-tune any language. Manual edits are preserved when Save refreshes the other versions.</p>
                    <button
                      type="button"
                      onClick={onGenerateTranslations}
                      disabled={translating || !form.message.trim()}
                      className="inline-flex items-center justify-center gap-2 rounded-xl border border-[var(--color-primary)]/25 bg-white px-3.5 py-2 text-xs font-semibold text-[var(--color-primary)] disabled:opacity-50"
                    >
                      {translating && <Spinner className="h-3.5 w-3.5" />}
                      {translating ? "Generating…" : translationsNeedRefresh ? "Generate now" : "Regenerate"}
                    </button>
                  </div>

                  <div className="mt-4 flex gap-1 ui-scroll-x overflow-x-auto border-b border-[var(--color-border)]" role="tablist" aria-label="Follow-up language">
                    {FOLLOW_UP_LANGUAGES.map((language) => (
                      <button
                        key={language.key}
                        type="button"
                        role="tab"
                        aria-selected={translationLanguage === language.key}
                        onClick={() => setTranslationLanguage(language.key)}
                        className={`shrink-0 border-b-2 px-3 py-2 text-xs font-semibold ${translationLanguage === language.key ? "border-[var(--color-primary)] text-[var(--color-primary)]" : "border-transparent text-[var(--color-text-muted)]"}`}
                      >
                        {language.label}
                      </button>
                    ))}
                  </div>
                  <div className="mt-4 flex items-center justify-between gap-3">
                    <label htmlFor={`follow-up-${translationLanguage}`} className="text-xs font-semibold">{activeLanguage?.label} message</label>
                    <span className="text-[10px] text-[var(--color-text-muted)]">{form.translations[translationLanguage]?.length || 0}/1000</span>
                  </div>
                  <textarea
                    id={`follow-up-${translationLanguage}`}
                    rows="4"
                    maxLength="1000"
                    value={form.translations[translationLanguage] || ""}
                    onChange={(event) => onTranslationChange(translationLanguage, event.target.value)}
                    className="mt-2 w-full resize-y rounded-xl border border-[var(--color-border)] bg-white px-3.5 py-3 text-sm leading-6 outline-none focus:border-[var(--color-primary)] focus:ring-2 focus:ring-[var(--color-primary-light)]"
                  />
                </div>
              )}
            </div>

            <FollowUpMediaPicker
              imageUrl={form.imageUrl}
              videoKey={form.videoKey}
              videoFilename={form.videoFilename}
              voiceNotes={form.voiceNotes}
              uploadingImage={uploadingImage}
              uploadingVideo={uploadingVideo}
              uploadingVoice={uploadingVoice}
              onUploadImage={onUploadImage}
              onUploadVideo={onUploadVideo}
              onUploadVoice={onUploadVoice}
          voicePreviewUrls={voicePreviewUrls}
              onChange={(media) =>
                setForm((current) => ({ ...current, ...media }))
              }
              label="Follow-up 1 media"
              description="Optional. Attach one image or one video to Follow-up 1."
            />

            <ServiceOverridesEditor
              overrides={form.serviceOverrides}
              services={services}
              stepLabel="Follow-up 1"
              forceOpen={validationIssue?.tab === "sequence" && validationIssue.stepIndex === 0 && validationIssue.target === "service"}
              translating={translating}
              uploadingImage={uploadingImage}
              uploadingVideo={uploadingVideo}
              uploadingVoice={uploadingVoice}
              onUploadImage={onUploadImage}
              onUploadVideo={onUploadVideo}
              onUploadVoice={onUploadVoice}
          voicePreviewUrls={voicePreviewUrls}
              onTranslateMessage={onTranslateMessage}
              onChange={(serviceOverrides) =>
                setForm((current) => ({ ...current, serviceOverrides }))
              }
            />
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border)] pt-4">
              <p className="text-xs text-[var(--color-text-muted)]">Review the message preview before saving. Images and videos are optional.</p>
              <button
                type="button"
                onClick={goToNextStep}
                disabled={allSteps.length === 1 && suggestedNextDelay === null}
                className="rounded-xl border border-[var(--color-primary)]/25 bg-[var(--color-primary-light)] px-4 py-2.5 text-xs font-semibold text-[var(--color-primary)] disabled:opacity-40"
              >
                {allSteps.length > 1 ? "Continue to Follow-up 2" : "Add Follow-up 2"}
              </button>
            </div>
          </Card>
          </>
          )}

          <Card>
            <SectionHeading
              number={editingStepIndex > 0 ? undefined : "3"}
              title={editingStepIndex > 0 ? `Edit Follow-up ${editingStepIndex + 1}` : "More follow-ups"}
              description={editingStepIndex > 0
                ? "Only the selected follow-up editor is open. Choose another step in the timeline to switch."
                : "Add up to two more messages. Keep them collapsed when you are not editing them. Use the timeline to switch."}
            />

            {form.additionalSteps.length > 0 ? (
              <div className="mt-5 space-y-3">
                {form.additionalSteps.map((step, index) => {
                  const expanded = expandedStepIndex === index;
                  return (
                    <div
                      key={index}
                      id={`follow-up-step-${index + 2}`}
                      role="region"
                      aria-label={`Follow-up ${index + 2} editor`}
                      tabIndex={-1}
                      className="overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg)]"
                    >
                      <div className="flex items-start gap-3 p-4">
                        <button
                          type="button"
                          className="min-w-0 flex-1 text-left"
                          onClick={() => {
                            setExpandedStepIndex(expanded ? null : index);
                            setPreviewStepIndex(index + 1);
                            setPreviewServiceName("");
                          }}
                          aria-expanded={expanded}
                        >
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <p className="text-sm font-bold">Follow-up {index + 2}</p>
                            <span className="text-xs text-[var(--color-text-muted)]">
                              {followUpTimingSummary(step)}
                            </span>
                          </div>
                          <StepSummaryChips step={step} />
                        </button>
                        <div className="flex shrink-0 items-center gap-3">
                          <button
                            type="button"
                            onClick={() => removeAdditionalStep(index)}
                            className="text-xs font-semibold text-[var(--color-text-muted)] hover:text-[var(--color-danger)]"
                          >
                            Remove
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setExpandedStepIndex(expanded ? null : index);
                              setPreviewStepIndex(index + 1);
                              setPreviewServiceName("");
                            }}
                            className="text-xs font-semibold text-[var(--color-primary)]"
                          >
                            {expanded ? "Close" : "Edit"}
                          </button>
                        </div>
                      </div>

                      {expanded && (
                        <div className="border-t border-[var(--color-border)] bg-white p-4 sm:p-5">
                          <FollowUpMessageMode
                            mode={step.messageMode}
                            instruction={step.aiInstruction}
                            onChange={(patch) => updateAdditionalStep(index, patch)}
                          />

                          <div className="mt-4 grid gap-4 sm:grid-cols-[12rem_minmax(0,1fr)]">
                            <FollowUpTimingFields
                              step={step}
                              compact
                              label="Send timing"
                              onChange={(patch) =>
                                updateAdditionalStep(index, patch)
                              }
                            />
                            <div>
                              <div className="flex items-center justify-between gap-3">
                                <label className="text-xs font-semibold">
                                  {step.messageMode === "ai" ? "Fallback message" : "Default message"}
                                </label>
                                <span className="text-[10px] text-[var(--color-text-muted)]">{step.message.length}/1000</span>
                              </div>
                              <textarea
                                rows="3"
                                maxLength="1000"
                                value={step.message}
                                onChange={(event) =>
                                  updateAdditionalStep(index, {
                                    message: event.target.value,
                                    translations: { en: "", ms: "", zh: "" },
                                  })
                                }
                                placeholder="Write the next follow-up message."
                                className="mt-1.5 w-full resize-y rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-3.5 py-3 text-sm leading-6 outline-none focus:border-[var(--color-primary)]"
                              />
                              <p className="mt-1 text-[10px] text-[var(--color-text-muted)]">
                                {step.messageMode === "ai"
                                  ? "Used only if AI generation is unavailable or invalid. Language versions are prepared automatically."
                                  : "Language versions are generated automatically when you save."}
                              </p>
                              <TranslationDetails
                                sourceMessage={step.message}
                                translations={step.translations}
                                translating={translating}
                                onTranslate={onTranslateMessage}
                                onReplace={(translations) =>
                                  updateAdditionalStep(index, { translations })
                                }
                                onChange={(languageKey, value) =>
                                  updateAdditionalStep(index, {
                                    translations: {
                                      ...step.translations,
                                      [languageKey]: value,
                                    },
                                  })
                                }
                              />
                            </div>
                          </div>

                          <FollowUpMediaPicker
                            imageUrl={step.imageUrl}
                            videoKey={step.videoKey}
                            videoFilename={step.videoFilename}
                            voiceNotes={step.voiceNotes}
                            uploadingImage={uploadingImage}
                            uploadingVideo={uploadingVideo}
                            uploadingVoice={uploadingVoice}
                            onUploadImage={onUploadImage}
                            onUploadVideo={onUploadVideo}
                            onUploadVoice={onUploadVoice}
          voicePreviewUrls={voicePreviewUrls}
                            onChange={(media) =>
                              updateAdditionalStep(index, media)
                            }
                            label={`Follow-up ${index + 2} media`}
                          />

                          <ServiceOverridesEditor
                            overrides={step.serviceOverrides}
                            services={services}
                            stepLabel={`Follow-up ${index + 2}`}
                            forceOpen={validationIssue?.tab === "sequence" && validationIssue.stepIndex === index + 1 && validationIssue.target === "service"}
                            translating={translating}
                            uploadingImage={uploadingImage}
                            uploadingVideo={uploadingVideo}
                            uploadingVoice={uploadingVoice}
                            onUploadImage={onUploadImage}
                            onUploadVideo={onUploadVideo}
                            onUploadVoice={onUploadVoice}
          voicePreviewUrls={voicePreviewUrls}
                            onTranslateMessage={onTranslateMessage}
                            onChange={(serviceOverrides) =>
                              updateAdditionalStep(index, { serviceOverrides })
                            }
                          />
                          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border)] pt-4">
                            <button
                              type="button"
                              onClick={() => editSequenceStep(index)}
                              className="rounded-lg border border-[var(--color-border)] px-3 py-2 text-xs font-semibold text-[var(--color-text-muted)]"
                            >
                              Previous follow-up
                            </button>
                            {index < 1 && (
                              <button
                                type="button"
                                disabled={suggestedNextDelay === null && allSteps.length < 3}
                                onClick={goToNextStep}
                                className="rounded-lg border border-[var(--color-primary)]/25 bg-[var(--color-primary-light)] px-3 py-2 text-xs font-semibold text-[var(--color-primary)] disabled:opacity-40"
                              >
                                {allSteps.length > index + 2 ? `Continue to Follow-up ${index + 3}` : "Add Follow-up 3"}
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="mt-5 rounded-2xl border border-dashed border-[var(--color-border)] bg-[var(--color-bg)] px-5 py-6 text-center">
                <p className="text-sm font-semibold">Only Follow-up 1 is active</p>
                <p className="mt-1 text-xs text-[var(--color-text-muted)]">Add another step if you want to re-engage customers who stay silent.</p>
              </div>
            )}

            <button
              type="button"
              disabled={form.additionalSteps.length >= 2 || suggestedNextDelay === null}
              onClick={addAdditionalStep}
              className="mt-4 rounded-xl border border-[var(--color-primary)]/25 bg-white px-4 py-2.5 text-xs font-semibold text-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              + Add follow-up
            </button>
          </Card>

          </div>
          <div id="follow-up-panel-pricing" role="tabpanel" aria-labelledby="follow-up-tab-pricing" className={followUpTab === "pricing" ? "space-y-5" : "hidden"}>
          {/^Neutro\s+Sense\b/iu.test(clinicName) ? (
            <Card>
              <SectionHeading number="4" title="Standalone pricing reminder"
                description="WhatsApp pricing reminders run independently of Follow-up 3." />
              <p className="mt-3 text-xs leading-5 text-[var(--color-text-muted)]">
                The legacy conditional reminder is retired for Neutro Sense. The standalone
                worker is controlled by server activation and sender settings. It sends
                eligible treatment offers before the customer reply window expires,
                respecting quiet hours, appointment holds, opt-outs and existing pricing.
                Activation reflects server configuration, not a guarantee of delivery.
              </p>
              <div className="mt-3 space-y-2 text-xs">
                <button type="button" className="rounded-lg border px-3 py-2"
                  onClick={refreshStandalonePricing} disabled={standalonePricingLoading}>
                  {standalonePricingLoading?"Checking…":"Refresh pricing status"}
                </button>
                {standalonePricingError && <p role="status">{standalonePricingError}</p>}
                {standalonePricingStatus && <>
                  <p>Server activation: {standalonePricingStatus.enabled?"Enabled":"Disabled"}</p>
                  <p>Configured senders: {standalonePricingStatus.senderKeys.join(", ")||"None"}</p>
                  <p>Pricing messages delivered/read (7 days): {standalonePricingStatus.delivered}</p>
                  <p className="font-semibold">Recorded decisions (7 days, including multiple packages)</p>
                  {Object.entries(standalonePricingStatus.decisions||{}).map(([reason,count])=>
                    <p key={reason}>{reason.replace(/^standalone:/,"").replaceAll("_"," ")}: {count}</p>)}
                  <p className="font-semibold">Expired latest enquiries (24–48 hours, current evidence)</p>
                  {Object.entries(standalonePricingStatus.expired||{}).map(([reason,count])=>
                    <p key={reason}>{reason.replaceAll("_"," ")}: {count}</p>)}
                  <p className="text-[var(--color-text-muted)]">No recorded decision requires investigation; it is not proof a promotion was missed.</p>
                </>}
              </div>
            </Card>
          ) : <>
          <PricingPromotionReadiness
            services={services}
            promotions={promotions}
            pricingEnabled={!assessmentFirstPricingEnabled && form.pricingReminder?.enabled === true}
            savedPricingEnabled={savedPricingEnabled}
            sequenceEnabled={form.enabled === true}
            hasThirdStep={form.additionalSteps.length === 2}
            sendBothPelvicPackages={form.pricingReminder?.sendBothPelvicPackages === true}
            canManagePromotions={canManagePromotions}
            hasUnsavedChanges={hasUnsavedChanges}
          />
          <Card>
            <SectionHeading
              number="4"
              title="Conditional pricing reminder"
              description="An optional pricing reminder sent after the final testimonial."
            />
            <div className="mt-4 flex items-start justify-between gap-4 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-4">
              <div className="min-w-0">
                <p className="text-sm font-semibold">Send missing pricing graphic + caption</p>
                <p className="mt-1.5 text-xs leading-5 text-[var(--color-text-muted)]">
                  WhatsApp by default; optionally Messenger and Instagram. Send at least
                  5 minutes after Meta accepts Follow-up 3, when the treatment
                  is identifiable. A price enquiry is optional per clinic.
                </p>
                <p className="mt-2 text-[11px] leading-5 text-[var(--color-text-muted)]">
                  Requires an accepted Follow-up 3. Pelvic Package A/B can be sent
                  separately when the choice is unclear. Never send outside the
                  channel's 24-hour reply window or during quiet hours.
                </p>
                {form.additionalSteps?.length === 2 &&
                  form.additionalSteps[1]?.timingMode === "before_window_expiry" &&
                  Number(form.additionalSteps[1]?.beforeWindowExpiryMinutes) === 240 &&
                  form.quietHours?.enabled !== false &&
                  form.quietHours?.start === "00:00" &&
                  form.quietHours?.end === "07:00" &&
                  form.pricingReminder?.enabled === true && (
                    <p className="mt-2 text-[11px] leading-5 text-[var(--color-text-muted)]">
                      Timing example: customer last replied at 8:00 AM, Follow-up 2 sent
                      at 2:00 PM. The 20-hour testimonial target falls at 4:00 AM,
                      so Follow-up 3 moves to 11:30 PM and pricing is eligible
                      at 11:35 PM after Meta acceptance. Late Follow-up 2 sends,
                      provider delays or closed reply windows may prevent delivery.
                    </p>
                  )}
              </div>
              <Switch
                checked={!assessmentFirstPricingEnabled && form.pricingReminder?.enabled === true}
                disabled={assessmentFirstPricingEnabled}
                ariaLabel="Conditional pricing reminder"
                onChange={() => setForm((current) => ({
                  ...current,
                  pricingReminder: {
                    ...current.pricingReminder,
                    enabled: current.pricingReminder?.enabled !== true,
                  },
                }))}
              />
            </div>
            {assessmentFirstPricingEnabled && (
              <p role="status" className="mt-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-3 text-xs leading-5 text-[var(--color-text-muted)]">
                This clinic uses assessment-first pricing. Automatic price graphics are
                disabled by the clinic policy, even if an earlier setting was enabled.
                The final consent follow-up can still be used independently.
              </p>
            )}
            {!assessmentFirstPricingEnabled && form.pricingReminder?.enabled === true && allSteps.length < 3 && (
              <p role="status" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs leading-5 text-amber-800">
                Pricing is configured but cannot run without Follow-up 3. The provider must accept that third follow-up before pricing becomes eligible.
              </p>
            )}
            <div className="mt-3 space-y-3 rounded-xl border border-[var(--color-border)] p-3">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold">Include Messenger and Instagram</p>
                  <p className="text-[11px] text-[var(--color-text-muted)]">
                    Off by default for existing clinics. Sends only inside each channel's
                    normal 24-hour window. Saving this change starts a fresh pricing cycle.
                  </p>
                </div>
                <Switch
                  checked={form.pricingReminder?.enableSocialChannels === true}
                  disabled={assessmentFirstPricingEnabled}
                  ariaLabel="Include Messenger and Instagram pricing reminders"
                  onChange={() => setForm((current) => ({
                    ...current,
                    pricingReminder: {
                      ...current.pricingReminder,
                      enableSocialChannels:current.pricingReminder?.enableSocialChannels !== true,
                    },
                  }))}
                />
              </div>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold">Require a customer price enquiry</p>
                  <p className="text-[11px] text-[var(--color-text-muted)]">
                    Disable to send the relevant treatment price even if the customer only asked about results.
                  </p>
                </div>
                <Switch
                  checked={form.pricingReminder?.requirePricingInterest !== false}
                  disabled={assessmentFirstPricingEnabled}
                  ariaLabel="Require a customer price enquiry"
                  onChange={() => setForm((current) => ({
                    ...current,
                    pricingReminder: {
                      ...current.pricingReminder,
                      requirePricingInterest:current.pricingReminder?.requirePricingInterest === false,
                    },
                  }))}
                />
              </div>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold">Send both pelvic package graphics if choice is unclear</p>
                  <p className="text-[11px] text-[var(--color-text-muted)]">
                    Sends A and B as separate images. If one is chosen, only its graphic is sent.
                  </p>
                </div>
                <Switch
                  checked={form.pricingReminder?.sendBothPelvicPackages === true}
                  disabled={assessmentFirstPricingEnabled}
                  ariaLabel="Send both pelvic package graphics"
                  onChange={() => setForm((current) => ({
                    ...current,
                    pricingReminder: {
                      ...current.pricingReminder,
                      sendBothPelvicPackages:current.pricingReminder?.sendBothPelvicPackages !== true,
                    },
                  }))}
                />
              </div>
            </div>
          </Card>
          </>}
          <Card>
            <SectionHeading
              number="5"
              title="Final WhatsApp consent follow-up"
              description="An optional one-time reply-button question after Follow-up 3 and the pricing reminder."
            />
            <div className="mt-4 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-semibold">Ask customers without recorded promotional consent</p>
                <p className="mt-1.5 text-xs leading-5 text-[var(--color-text-muted)]">
                  WhatsApp only. After Follow-up 3 has been accepted, wait 15 minutes.
                  This runs after the optional pricing reminder (5 minutes after Follow-up 3).
                  Skip if the customer already opted in, opted out, replied, booked,
                  or if the 24-hour reply window or quiet hours prevent sending.
                  Only one prompt per lead. Enabling starts a fresh cohort; older conversations are not prompted.
                </p>
              </div>
              <Switch
                checked={form.consentRequest?.enabled === true}
                ariaLabel="Enable final WhatsApp consent follow-up"
                onChange={() => setForm((current) => ({
                  ...current,
                  consentRequest: { enabled:current.consentRequest?.enabled !== true },
                }))}
              />
            </div>
            {form.consentRequest?.enabled === true && form.additionalSteps.length < 2 && (
              <p role="status" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800">
                This final consent message needs an enabled three-step follow-up sequence.
              </p>
            )}
            <div className="mt-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-3">
              <p className="text-[11px] font-semibold text-[var(--color-text-muted)]">WhatsApp consent preview</p>
              <p className="mt-2 whitespace-pre-wrap text-sm leading-6">
                {`对了～之后如果有关于${(services || []).find((item) => item.name === "骨盆调理")?.name || services?.[0]?.name || "相关疗程"}的资讯或相关优惠，${String(clinicName || "本中心").trim().replace(/\s+(?:Centre|Center)$/i, "")} 可以继续 WhatsApp 跟进通知您吗？😊`}
              </p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <span className="rounded-lg border border-[var(--color-border)] bg-white px-2 py-2 text-center text-xs font-semibold">
                  同意接收跟进优惠
                </span>
                <span className="rounded-lg border border-[var(--color-border)] bg-white px-2 py-2 text-center text-xs font-semibold">
                  暂时不用
                </span>
              </div>
              <p className="mt-2 text-[10px] leading-4 text-[var(--color-text-muted)]">
                Actual WhatsApp interactive reply buttons. The treatment and business name come from the current lead and clinic.
                Only a genuine Yes tap records permission and its Meta message ID in Neon.
                An ignored or declined prompt never enables Marketing templates.
                The existing Strict RM0 protection still applies; this is not a template send.
              </p>
            </div>
          </Card>

          </div>
          <div id="follow-up-panel-whatsapp" role="tabpanel" aria-labelledby="follow-up-tab-whatsapp" className={followUpTab === "whatsapp" ? "space-y-5" : "hidden"}>
          <details
            open={billingProtectionOpen}
            onToggle={(event) => setBillingProtectionOpen(event.currentTarget.open)}
            className="rounded-xl border border-[var(--color-border)] bg-white p-3 sm:p-4"
          >
            <summary className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-1 py-1 text-sm font-semibold">
              <span>WhatsApp Free Messaging Only</span>
              <span className="text-xs font-medium text-[var(--color-text-muted)]">
                {form.whatsappFreeOnly?.enabled ? "On" : "Off"} · Advanced billing protection
              </span>
            </summary>
          <div className="mt-3">
          <Card>
            <div className="flex items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold">Billing protection settings</h3>
                <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">
                  Strict protection for templates, automation and unverified free-entry sends.
                  Optional 24-hour text, staff-media and automated-follow-up permissions below are independent.
                  An open 24-hour window does not guarantee free delivery.
                </p>
              </div>
              <Switch
                checked={form.whatsappFreeOnly?.enabled === true}
                ariaLabel="Block potentially paid WhatsApp sends"
                onChange={() => setForm((current) => ({
                  ...current,
                  whatsappFreeOnly: {
                    ...current.whatsappFreeOnly,
                    enabled: current.whatsappFreeOnly?.enabled !== true,
                  },
                }))}
              />
            </div>
            <p className="mt-2 text-[11px] leading-5 text-amber-700">
              {form.whatsappFreeOnly?.enabled
                ? form.whatsappFreeOnly?.allow24hAutoFollowUps
                  ? "Strict protection ON with opted-in 24-hour automated follow-ups: text and configured videos/images may incur Meta charges. Only verified customer windows qualify; templates, pricing reminders, consent prompts, and unrelated automation remain guarded."
                  : form.whatsappFreeOnly?.allow24hServiceReplies && form.whatsappFreeOnly?.allow24hStaffMedia
                  ? "Strict protection ON with 24-hour text replies and staff media allowed: these staff sends may be billed; templates and automated follow-ups still need proven free-entry billing."
                  : form.whatsappFreeOnly?.allow24hServiceReplies
                    ? "Strict protection ON with 24-hour text replies allowed: replies may be billed. Staff media remains blocked unless its separate opt-in is enabled; templates and automated follow-ups still need proven free-entry billing."
                    : form.whatsappFreeOnly?.allow24hStaffMedia
                      ? "Strict protection ON with 24-hour staff media allowed: staff-sent media may be billed. Ordinary text replies remain blocked unless their separate opt-in is enabled; templates and automated follow-ups still need proven free-entry billing."
                      : "Free-only ON (save to apply): messages without proven free billing will be blocked, even ordinary customer replies and staff media. A first TEXT reply to a real, recent Click-to-WhatsApp ad can open a free-entry window; subsequent sends must await Meta billing proof. This is not a Meta billing cap or an absolute RM0 guarantee."
                : "Free-only OFF: existing Meta billing rules apply. Turn on and save to block any unverified WhatsApp outbound send."}
              Meta pricing confirmations arrive after delivery, so check the live billing evidence below.
              Unexpected billable callbacks after activation stop strict template sending.
              Explicitly allowed 24-hour text, staff-media and automated follow-up sends can be billed and are shown separately below.
            </p>
            {form.whatsappFreeOnly?.enabled === true && (
              <label className="mt-3 flex items-start gap-2 text-xs font-medium text-amber-800">
                <input type="checkbox"
                  checked={form.whatsappFreeOnly?.allow24hServiceReplies === true}
                  onChange={event => setForm(current => ({
                    ...current,
                    whatsappFreeOnly: {
                      ...current.whatsappFreeOnly,
                      allow24hServiceReplies: event.target.checked,
                    },
                  }))}/>
                Allow normal text replies inside the latest customer's 24-hour window, including direct/organic leads.
                These replies may incur Meta service-message charges after the monthly allowance.
                Automated follow-ups require their own opt-in below; templates, consent prompts and other automated media still require verified free billing.
              </label>
            )}
            {form.whatsappFreeOnly?.enabled === true && (
              <label className="mt-3 flex items-start gap-2 text-xs font-medium text-amber-800">
                <input type="checkbox"
                  checked={form.whatsappFreeOnly?.allow24hStaffMedia === true}
                  onChange={event => setForm(current => ({
                    ...current,
                    whatsappFreeOnly: {
                      ...current.whatsappFreeOnly,
                      allow24hStaffMedia: event.target.checked,
                    },
                  }))}/>
                Allow staff-sent WhatsApp images, videos, documents, voice messages and forwards
                inside the customer's verified 24-hour window. Meta may charge for these messages.
                Automated before/after media, follow-ups (unless separately enabled), pricing reminders and templates remain protected.
              </label>
            )}
            {form.whatsappFreeOnly?.enabled === true && (
              <label className="mt-3 flex items-start gap-2 text-xs font-medium text-amber-800">
                <input type="checkbox"
                  checked={form.whatsappFreeOnly?.allow24hAutoFollowUps === true}
                  onChange={event => setForm(current => ({
                    ...current,
                    whatsappFreeOnly: {
                      ...current.whatsappFreeOnly,
                      allow24hAutoFollowUps: event.target.checked,
                    },
                  }))}/>
                Allow ONLY the configured 2h/6h/20h automated WhatsApp follow-ups,
                including treatment and testimonial videos, during a verified recent
                customer 24-hour reply window (23h58m safety limit).
                Direct/organic leads qualify, but Meta may charge for these messages.
                This is not guaranteed RM0. Out-of-window messages, templates,
                pricing reminders, and other automatic media remain protected.
              </label>
            )}
            {form.whatsappFreeOnly?.enabled === true &&
              !freeOnlyAlreadyEnabled ? (
              <label className="mt-3 flex items-start gap-2 text-xs font-medium text-amber-800">
                <input type="checkbox" checked={freeOnlyImpactConfirmed}
                  onChange={event => setFreeOnlyImpactConfirmed(event.target.checked)}/>
                I understand verified ad enquiries may receive one qualifying first text reply, but organic/direct leads and unverified or late ad enquiries will be blocked;
                enabling strict mode does not establish a guaranteed RM0 Meta billing limit.
              </label>
            ) : null}
          </Card>
          </div>
          </details>

          <Card>
            <div className="flex items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold">WhatsApp ad leads: extended free-entry follow-ups</h3>
                <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">
                  Up to 7 days for verified Click-to-WhatsApp conversations. Use approved MARKETING templates;
                  supported service and promotion templates fill treatment names and clinic image headers automatically.
                  Sends require recorded promotional consent and Meta free-entry billing evidence.
                </p>
              </div>
              <Switch
                checked={form.freeEntry?.enabled === true}
                ariaLabel="Enable extended WhatsApp free-entry follow-ups"
                onChange={() => setForm((current) => ({
                  ...current,
                  freeEntry: { ...current.freeEntry, enabled: current.freeEntry?.enabled !== true },
                }))}
              />
            </div>
            {freeEntryStatus && (
              <p role="status" className="mt-3 rounded-lg bg-[var(--color-bg)] px-3 py-2.5 text-xs leading-5 text-[var(--color-text-muted)]">
                Server: {freeEntryStatus.enabledOnServer ? "On" : "Off"} · Tools: {freeEntryStatus.enabledInTools ? "On" : "Off"}
                {" · "}Verified period: {freeEntryStatus.sevenDayVerified ? "7-day rollout verified" : "Extended period unverified (72h default)"}
                {Number(freeEntryStatus.billingSafety?.since_switch || 0) > 0 ? " · Billing alarm: sending blocked" : ""}
              </p>
            )}
            <details className="mt-3 rounded-xl border border-[var(--color-border)] bg-white p-3">
              <summary className="cursor-pointer text-xs font-semibold text-[var(--color-primary)]">
                Advanced eligibility and billing details
              </summary>
            <div className="mt-3 rounded-xl border border-[var(--color-border)] p-3">
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs font-semibold">Free-entry eligibility and billing</p>
                <button type="button" className="text-xs font-semibold text-[var(--color-primary)]"
                  disabled={freeEntryStatusLoading} onClick={refreshFreeEntryStatus}>
                  {freeEntryStatusLoading ? "Checking..." : "Refresh"}
                </button>
              </div>
              {freeEntryStatusError ? <p className="mt-2 text-xs text-red-600">{freeEntryStatusError}</p> : null}
              {freeEntryStatus ? (
                <>
                  <p className="mt-1 text-[11px] text-[var(--color-text-muted)]">
                    Server sending: {freeEntryStatus.enabledOnServer ? "Enabled" : "Disabled"}
                    {" · "}Tools: {freeEntryStatus.enabledInTools ? "Enabled" : "Disabled"}
                    {" · "}Safe billing ceiling: {freeEntryStatus.periodMaxHours || 72}h
                    {freeEntryStatus.sevenDayVerified ? " (7-day rollout verified)" : " (extended rollout unverified)"}
                  </p>
                  <div className={`mt-2 rounded-lg border p-2 text-[11px] ${Number(freeEntryStatus.billingSafety?.since_switch || 0) > 0
                    ? "border-red-300 bg-red-50 text-red-700"
                    : "border-[var(--color-border)] text-[var(--color-text-muted)]"}`}>
                    Free-only safeguard: {freeEntryStatus.freeOnlyEnabled ? "ON" : "OFF"}
                    {" · "}Account-wide billable Meta callbacks: {freeEntryStatus.billingSafety?.total_billable ?? "unknown"}
                    {" · "}Unexpected since strict enabled: {freeEntryStatus.billingSafety?.since_switch ?? "unknown"}
                    {" · "}Permitted 24h service charges: {freeEntryStatus.billingSafety?.allowed_service_charges ?? "unknown"}
                    {Number(freeEntryStatus.billingSafety?.since_switch || 0) > 0
                      ? " · BILLING ALARM: strict free-entry sends are blocked until investigated; any enabled 24h text/staff-media exceptions may continue."
                      : ""}
                  </div>
                  {freeEntryStatus.freeOnlyEnabled && !freeEntryStatus.telegramBillingAlertsEnabled ? (
                    <p className="mt-1 text-xs font-semibold text-amber-700">
                      Telegram billing alarms are not configured. Billable callbacks still block strict-mode sends, but no automatic Telegram notification will reach staff.
                    </p>
                  ) : null}
                  <p className="mt-1 text-[11px] text-[var(--color-text-muted)]">
                    Strict free-only period: {freeEntryStatus.strictCeilingHours === 168 ? "167h with verified account evidence" : "71h (no verified 7-day billing proof)"}
                    {" · "}Outbound reservation: {freeEntryStatus.freeOnlyGate?.status || "idle"}
                    {" · "}Pending billing alerts: {freeEntryStatus.billingAlerts?.pending ?? "unknown"}
                  </p>
                  {freeEntryStatus.strictSevenDayBlocked === true ? (
                    <p className="mt-2 text-xs font-semibold text-amber-700">
                      Seven-day strict sending is not yet supported by recorded post-72h Meta nonbillable evidence.
                      Days 4–7 will be deferred BEFORE a template slot is claimed, avoiding paid sends or failed follow-up attempts.
                      Do not send a customer a potentially chargeable template just to test eligibility.
                    </p>
                  ) : null}
                  {freeEntryStatus.freeOnlyGate?.status && freeEntryStatus.freeOnlyGate.status !== "idle" ? (
                    <p className="mt-1 text-xs font-semibold text-amber-700">
                      A previous WhatsApp send is awaiting billing verification. Further strict-mode sends are blocked until Meta confirms free pricing. An unknown send requires manual reconciliation, not an automatic retry. A reserved send cannot be manually released; after 15 minutes without confirmation it changes to unknown and still requires review.
                    </p>
                  ) : null}
                  {isAdmin && freeEntryStatus.freeOnlyEnabled &&
                    ["awaiting_pricing", "unknown"].includes(freeEntryStatus.freeOnlyGate?.status) &&
                    Number(freeEntryStatus.billingSafety?.since_switch || 0) === 0 ? (
                    <div className="mt-3 rounded-xl border border-amber-300 p-3 space-y-2">
                      <p className="text-xs font-semibold">Admin-only: manually reconcile a stuck send</p>
                      <p className="text-xs text-[var(--color-text-muted)]">
                        Verify the customer conversation and the exact send in Meta Billing Hub.
                        This is an audited operator release, NOT confirmation that Meta charged RM0.
                        A billable callback cannot be overridden here.
                      </p>
                      <textarea className="w-full rounded-lg border border-[var(--color-border)] bg-white p-2 text-xs"
                        aria-label="Billing investigation reason" rows={3}
                        placeholder="Document the customer conversation, Meta Billing Hub evidence and why manual release is safe (30+ characters)."
                        value={reconcileReason} onChange={(event) => setReconcileReason(event.target.value)}/>
                      <label className="flex items-start gap-2 text-xs">
                        <input type="checkbox" checked={billingHubChecked}
                          onChange={(event) => setBillingHubChecked(event.target.checked)}/>
                        I personally checked the corresponding send in Meta Billing Hub and the customer chat.
                      </label>
                      {reconcileError ? <p className="text-xs text-red-600">{reconcileError}</p> : null}
                      <button type="button" className="rounded-lg border border-amber-400 px-3 py-2 text-xs font-semibold"
                        disabled={reconcileBusy || !billingHubChecked || reconcileReason.trim().length < 30}
                        onClick={handleReconcile}>
                        {reconcileBusy ? "Reconciling..." : "Release audited send reservation"}
                      </button>
                    </div>
                  ) : null}
                  {(freeEntryStatus.recentBlocks || []).length ? (
                    <div className="mt-2 text-[11px] text-[var(--color-text-muted)]" aria-label="Recent free-only blocked sends">
                      {freeEntryStatus.recentBlocks.map(item => (
                        <p key={item.reason}>{item.reason}: {item.blocked_count} blocked</p>
                      ))}
                    </div>
                  ) : null}
                  <p className="mt-2 text-[11px] text-[var(--color-text-muted)]">
                    Meta callback records are not a spending statement. Reconcile with
                    {" "}<a className="underline" target="_blank" rel="noreferrer"
                      href="https://business.facebook.com/billing_hub/">WhatsApp Billing Hub</a>.
                    Strict mode allows one qualified CTWA first text reply within 24 hours, then blocks further sends until Meta confirms free billing. It cannot absolutely guarantee zero Meta charges.
                    Unverified ad referrals, stale CTWA enquiries and organic leads stay blocked; Meta billing must be reconciled independently.
                  </p>
                  <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[
                      ["Ad leads", freeEntryStatus.leads?.ad_leads || 0],
                      ["Marketing opted-in", freeEntryStatus.leads?.explicit_marketing_optins || 0],
                      ["Confirmed free-entry", freeEntryStatus.leads?.verified_free_entry || 0],
                      ["Billed callbacks", freeEntryStatus.leads?.confirmed_billable || 0],
                    ].map(([label, value]) => (
                      <div className="rounded-lg bg-[var(--color-bg)] p-2" key={label}>
                        <p className="text-base font-bold">{value}</p>
                        <p className="text-[10px] text-[var(--color-text-muted)]">{label}</p>
                      </div>
                    ))}
                  </div>
                  <p className="mt-2 text-[11px] text-[var(--color-text-muted)]">
                    Attempt outcomes: {(freeEntryStatus.attempts || []).map((item) =>
                      `${item.status}: ${item.count}`).join(" · ") || "No extended sends yet"}
                  </p>
                  {(freeEntryStatus.recentAttempts || []).length > 0 ? (
                    <div className="mt-2 max-h-32 overflow-y-auto text-[11px] text-[var(--color-text-muted)]">
                      {(freeEntryStatus.recentAttempts || []).map((item, index) => (
                        <p key={index}>Contact #{item.contact_id} · {item.slot_hours}h · {item.status}
                          {item.billable ? " · Billable" : ""} {item.error ? `· ${item.error}` : ""}</p>
                      ))}
                    </div>
                  ) : null}
                  {(freeEntryStatus.contactDetails || []).length > 0 ? (
                    <div className="mt-3">
                      <p className="text-[11px] font-semibold">Recent lead eligibility and maximum expiry</p>
                      <div className="mt-1 max-h-44 overflow-y-auto space-y-1 text-[11px]">
                        {freeEntryStatus.contactDetails.map((row) => (
                          <div key={row.contact_id}
                            className="rounded-lg border border-[var(--color-border)] p-2">
                            <p>Contact #{row.contact_id}
                              {row.treatment_interest ? ` · ${row.treatment_interest}` : ""}
                            </p>
                            <p className="text-[var(--color-text-muted)]">
                              {String(row.eligibility_reason || "unknown").replaceAll("_", " ")}
                              {row.last_skip_reason ? ` · Last skip: ${row.last_skip_reason.replaceAll("_", " ")}` : ""}
                            </p>
                            <p className="text-[var(--color-text-muted)]">
                              {row.free_entry_max_expires_at
                                ? `Max expiry: ${new Date(row.free_entry_max_expires_at).toLocaleString("en-MY", {timeZone:"Asia/Kuala_Lumpur"})}`
                                : "No confirmed free-entry start"}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  <p className="mt-2 text-[10px] text-[var(--color-text-muted)]">
                    Confirmation reflects past Meta callbacks, not a guarantee of future free sends.
                    Never automatically treat ad clicks as marketing opt-in.
                  </p>
                </>
              ) : null}
            </div>
            </details>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-3">
              <div>
                <p className="text-xs font-bold">Approved WhatsApp marketing templates</p>
                <p className="mt-1 text-[11px] text-[var(--color-text-muted)]">Read directly from this clinic's Meta WABA. Image and video headers can be attached under each scheduled rule below.</p>
                <p className="mt-1 text-[11px] text-amber-800">Saving a changed extended template or attachment starts a fresh activation period for future eligible leads. Existing lead cohorts are not backfilled.</p>
              </div>
              <button type="button" onClick={() => refreshTemplateCatalog(true)} disabled={templateCatalogLoading}
                className="rounded-lg border border-[var(--color-border)] bg-white px-3 py-2 text-xs font-semibold disabled:opacity-50">
                {templateCatalogLoading ? "Loading templates…" : "Refresh approved templates"}
              </button>
              {templateCatalogError && (
                <p role="alert" className="w-full text-xs text-red-700">
                  {templateCatalogError} Saved template names and attachments have not been changed. Retry when Meta is available.
                </p>
              )}
            </div>
            <h3 className="mt-4 text-sm font-bold">1. Choose a default approved message</h3>
            <p className="mt-1 text-xs text-[var(--color-text-muted)]">This is the fallback text used when a scheduled time has no day-specific template.</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <ApprovedFollowUpTemplatePicker
                id="free-entry-default-template"
                label="Free-entry template name"
                name={form.freeEntry?.templateName || ""}
                language={form.freeEntry?.language || "auto"}
                catalog={templateCatalog}
                defaultOnly
                onChange={(value) => setForm((current) => ({
                  ...current, freeEntry: { ...current.freeEntry, templateName: value },
                }))}
              />
              <label className="block text-xs font-semibold">
                Template language
                <select
                  value={form.freeEntry?.language || "auto"}
                  onChange={(event) => setForm((current) => ({
                    ...current, freeEntry: { ...current.freeEntry, language: event.target.value }
                  }))}
                  className="mt-1 w-full rounded-lg border border-[var(--color-border)] bg-white p-2 text-sm"
                  aria-label="Free-entry template language"
                >
                  <option value="auto">Auto-detect conversation language</option>
                  <option value="zh_CN">Chinese (zh_CN)</option>
                  <option value="en_US">English (en_US)</option>
                  <option value="ms">Malay (ms)</option>
                </select>
              </label>
            </div>
            <label className="mt-3 block text-xs font-semibold">
              Fallback language when no approved customer-language version exists
              <select aria-label="Approved template fallback language"
                className="mt-1 w-full rounded-lg border border-[var(--color-border)] p-2"
                value={form.freeEntry?.fallbackLanguage || "zh_CN"}
                onChange={(event) => setForm((current) => ({
                  ...current,
                  freeEntry: { ...current.freeEntry, fallbackLanguage: event.target.value },
                }))}>
                <option value="zh_CN">Chinese (zh_CN)</option>
                <option value="en_US">English (en_US)</option>
                <option value="ms">Malay (ms)</option>
              </select>
              <span className="mt-1 block text-[11px] font-normal text-[var(--color-text-muted)]">
                Only the identical template name in this approved language may be used. Otherwise skip.
              </span>
            </label>
            <h3 className="mt-4 text-sm font-bold">2. Choose your follow-up times</h3>
            <label className="mt-2 block text-xs font-semibold">
              Extended template schedule
              <select
                value={(form.freeEntry?.slotsHours || []).join(",")}
                onChange={(event) => requestTemplateSchedule(event.target.value.split(",").map(Number))}
                className="mt-1 w-full rounded-lg border border-[var(--color-border)] bg-white p-2 text-sm"
                aria-label="Free-entry follow-up schedule"
              >
                {!["26,50,98", "26,50,98,162", "26,50,74,98,122,162"].includes(
                  (form.freeEntry?.slotsHours || []).join(",")) && (
                    <option value={(form.freeEntry?.slotsHours || []).join(",")}>
                      Current custom schedule ({(form.freeEntry?.slotsHours || []).join(", ")}h)
                    </option>
                  )}
                <option value="26,50,98">Simple: +26h, +50h, +98h (3 possible times)</option>
                <option value="26,50,98,162">Four possible times: +26h, +50h, +98h, +162h</option>
                <option value="26,50,74,98,122,162">Six possible times: +26h to +162h (max 3 distinct sends)</option>
              </select>
            </label>
            {proposedTemplateSchedule && (
              <section role="alert" aria-label="Review extended schedule changes"
                className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs leading-5 text-amber-950">
                <p className="font-semibold">This schedule would remove configured messages or media.</p>
                <p className="mt-1">These rules are attached to times excluded from the new schedule:</p>
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  {proposedTemplateSchedule.incompatible.map((rule, index) => (
                    <li key={index}>+{rule.slotHours}h · {rule.serviceName === "*" ? "All treatments" : rule.serviceName || "Treatment not selected"} · {rule.templateName || "Incomplete draft"}
                      {(rule.mediaKey || rule.mediaUrl) ? " · attached image/video" : ""}
                    </li>
                  ))}
                </ul>
                <p className="mt-2">No schedule changes have been applied. If these rules change while this warning is open, the list will be updated and you must confirm again.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" onClick={() => setProposedTemplateSchedule(null)}
                    className="rounded-lg border border-amber-500 bg-white px-3 py-2 font-semibold">
                    Keep existing schedule
                  </button>
                  <button type="button" onClick={confirmTemplateSchedule}
                    className="rounded-lg border border-amber-700 bg-amber-100 px-3 py-2 font-semibold">
                    Remove listed rules and change schedule
                  </button>
                </div>
              </section>
            )}
            <section aria-label="After 24 hours guided setup" className="mt-5 rounded-xl border border-[var(--color-primary)]/20 bg-[var(--color-primary-light)]/20 p-3 sm:p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold">3. Choose the message for each follow-up time</h3>
                  <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">
                    Each time uses the default approved text template above unless you choose another.
                    For individual treatment videos or images, open the advanced editor below.
                  </p>
                </div>
                <span className="rounded-full bg-white px-2.5 py-1 text-[11px] font-semibold text-[var(--color-text-muted)]">
                  Up to 3 distinct template sends, not one send per time
                </span>
              </div>
              {hasDuplicateExtendedNames && (
                <p role="status" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs leading-5 text-amber-900">
                  Some times use the same template. The existing worker does not repeat a template name during a verified period;
                  later times may be skipped. Pick distinct approved templates if you want separate messages.
                </p>
              )}
              {!form.freeEntry?.templateName && (
                <p role="status" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs leading-5 text-amber-900">
                  Choose a default approved text template above before enabling extended follow-ups.
                </p>
              )}
              {form.freeEntry?.enabled === true && !freeEntryStatus?.enabledOnServer && (
                <p role="status" className="mt-3 text-xs text-amber-800">
                  The server has not confirmed extended sending is active. Selecting templates here does not enable the server.
                </p>
              )}
              <div className="mt-3 grid gap-3 lg:grid-cols-2">
                {simpleRuleSlots.map((hours, slotIndex) => {
                  const matches = (form.freeEntry?.templateRules || []).filter((rule) =>
                    Number(rule.slotHours) === Number(hours) && rule.serviceName === "*");
                  const selectedRule = matches[0] || null;
                  const selectedName = selectedRule?.templateName || "";
                  const effectiveName = selectedName || form.freeEntry?.templateName || "";
                  const treatmentCount = (form.freeEntry?.templateRules || []).filter((rule) =>
                    Number(rule.slotHours) === Number(hours) && rule.serviceName && rule.serviceName !== "*").length;
                  const preview = (templateCatalog?.templates || []).find((template) =>
                    template.name === effectiveName && template.language ===
                      (form.freeEntry?.language === "auto" ? "zh_CN" : form.freeEntry?.language)
                  ) || (templateCatalog?.templates || []).find((template) => template.name === effectiveName);
                  const isTextChoice = !selectedName || simpleApprovedTextTemplates.some((template) => template.name === selectedName);
                  const readiness = effectiveName ? extendedTemplateLanguageReadiness(templateCatalog, effectiveName) : [];
                  const requiredLocales = form.freeEntry?.language === "auto"
                    ? EXTENDED_TEMPLATE_LOCALES.map(({ code }) => code)
                    : [form.freeEntry?.language || "zh_CN"];
                  const unavailableLocales = readiness.filter((locale) =>
                    requiredLocales.includes(locale.code) && !locale.ready);
                  const repeatedEarlier = Boolean(effectiveName) &&
                    simpleConfiguredNames.slice(0, slotIndex).includes(effectiveName);
                  return (
                    <div key={`${hours}-${slotIndex}`} id={`extended-follow-up-time-${hours}`} tabIndex={-1} className="min-w-0 scroll-mt-4 rounded-xl border border-[var(--color-border)] bg-white p-3">
                      <p className="text-sm font-semibold">Follow-up time {slotIndex + 1}</p>
                      <p className="mt-1 text-xs text-[var(--color-text-muted)]">{extendedFollowUpSlotLabel(hours)}</p>
                      <label className="mt-3 block text-xs font-semibold">
                        Message at this time
                        <select
                          aria-label={`Message for +${hours}h follow-up`}
                          value={selectedName}
                          onChange={(event) => setSimpleSlotTemplate(hours, event.target.value)}
                          disabled={!templateCatalog || matches.length > 1}
                          className="mt-1.5 w-full min-w-0 rounded-lg border border-[var(--color-border)] bg-white p-2.5 text-sm"
                        >
                          <option value="">Use default text message</option>
                          {selectedName && !isTextChoice && <option value={selectedName}>{selectedName} · edit media in Advanced</option>}
                          {simpleApprovedTextTemplates.map((template) =>
                            <option key={template.name} value={template.name}>
                              {template.name}
                            </option>
                          )}
                        </select>
                      </label>
                      {effectiveName ? (
                        <p className="mt-2 line-clamp-3 whitespace-pre-wrap break-words text-xs leading-5 text-[var(--color-text-muted)]">
                          {preview?.body?.text || `Configured: ${effectiveName} (preview unavailable)`}
                        </p>
                      ) : <p className="mt-2 text-xs text-amber-800">No approved message selected.</p>}
                      {effectiveName && templateCatalog && (
                        <div aria-label={`Language availability for +${hours}h follow-up`}
                          className="mt-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] p-2">
                          <p className="text-[11px] font-semibold">Approved language versions</p>
                          {readiness.map((locale) => (
                            <p key={locale.code} className={`text-[11px] ${locale.ready ? "text-[var(--color-text-muted)]" : "text-amber-800"}`}>
                              {locale.label}: {locale.status}
                            </p>
                          ))}
                          {unavailableLocales.length > 0 && (
                            <p role="status" className="mt-1 text-[11px] text-amber-800">
                              Not ready for {unavailableLocales.map((locale) => locale.label).join(", ")}.
                              The worker may skip customers without a compatible approved version.
                            </p>
                          )}
                        </div>
                      )}
                      {repeatedEarlier && (
                        <p role="status" className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
                          Same template as an earlier time ({effectiveName}). The worker does not resend a template
                          name already used in this period, so this time may be skipped unless a distinct treatment-specific rule applies.
                        </p>
                      )}
                      {treatmentCount > 0 && (
                        <p className="mt-2 text-xs text-[var(--color-text-muted)]">
                          {treatmentCount} treatment-specific rule{treatmentCount === 1 ? "" : "s"} retained in Advanced.
                        </p>
                      )}
                      {matches.length > 1 && (
                        <p role="status" className="mt-2 text-xs text-amber-800">
                          Multiple all-treatment rules exist at this time. Review them in Advanced before editing here.
                        </p>
                      )}
                      <button
                        type="button"
                        aria-label={`Treatment media for +${hours}h follow-up`}
                        disabled={!services?.length}
                        onClick={() => openTreatmentMediaForSlot(hours)}
                        className="mt-3 rounded-lg border border-[var(--color-primary)]/25 px-3 py-2 text-xs font-semibold text-[var(--color-primary)] disabled:opacity-40"
                      >
                        {treatmentCount > 0 ? "Edit treatment-specific video or image" : "Add treatment-specific video or image"}
                      </button>
                    </div>
                  );
                })}
              </div>
              <p className="mt-3 text-[11px] leading-5 text-[var(--color-text-muted)]">
                These are possible attempts measured from the first qualifying reply, not guaranteed delivery times.
                Sends require approval, recorded marketing consent, qualifying CTWA billing evidence, and a valid server window.
                Customer replies, bookings, opt-outs and quiet hours can stop or skip messages.
              </p>
              <button type="button"
                onClick={() => setShowAdvancedTemplateRules(true)}
                className="mt-3 rounded-lg border border-[var(--color-primary)]/25 bg-white px-3 py-2 text-xs font-semibold text-[var(--color-primary)]"
              >
                Configure treatment-specific videos, images and advanced rules
              </button>
            </section>
            <details
              open={showAdvancedTemplateRules}
              onToggle={(event) => setShowAdvancedTemplateRules(event.currentTarget.open)}
              className="mt-3 rounded-xl border border-[var(--color-border)] bg-white p-3"
            >
              <summary className="cursor-pointer text-xs font-semibold text-[var(--color-primary)]">
                Advanced: treatment-specific templates and media
              </summary>
              <div className="mt-3 space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold">Day-specific approved templates & image/video attachments</p>
                  <p className="text-[11px] text-[var(--color-text-muted)]">
                    Choose a slot and All treatments for a day-specific template, or select one treatment to override it.
                    For ns_fu1_service_checkin, the treatment name is filled automatically. For ns_fu_pricing_graphic
                    and ns_fu_meridian_gift, leave media fields blank: the active matching clinic promotion image
                    and approved template variable are selected automatically. For other IMAGE/VIDEO templates,
                    select existing clinic media or upload a new image/video directly below. Stored attachments are
                    reused from R2; each send remains subject to the existing eligibility and billing checks.
                  </p>
                </div>
                <button type="button" aria-label="Add treatment follow-up template"
                  className="rounded-lg border border-[var(--color-border)] px-3 py-2 text-xs font-semibold"
                  onClick={() => setForm((current) => ({
                    ...current,
                    freeEntry: {
                      ...current.freeEntry,
                      templateRules: [
                        ...(current.freeEntry?.templateRules || []),
                        { slotHours: current.freeEntry?.slotsHours?.[0] || 26,
                          serviceName: "*",
                          templateName: "", mediaUrl: "", mediaKey: "", mediaSourceId: "", videoCodecVerified: false }
                      ],
                    },
                  }))}>Add template + media</button>
              </div>
              {(form.freeEntry?.templateRules || []).map((rule, index) => (
                <div key={index} id={`extended-template-rule-${index}`} role="region" aria-label={`Extended template rule ${index + 1}`} tabIndex={-1} className="grid gap-2 scroll-mt-4 rounded-xl border border-[var(--color-border)] p-3 sm:grid-cols-2">
                  <label className="text-xs font-semibold">Follow-up slot
                    <select aria-label={`Extended template slot ${index + 1}`} value={rule.slotHours}
                      className="mt-1 w-full rounded-lg border border-[var(--color-border)] p-2"
                      onChange={(event) => setForm((current) => ({
                        ...current, freeEntry: { ...current.freeEntry,
                          templateRules: current.freeEntry.templateRules.map((r, i) =>
                            i === index ? { ...r, slotHours: Number(event.target.value) } : r)
                        }
                      }))}>
                      {(form.freeEntry?.slotsHours || []).map((hour) => <option key={hour} value={hour}>{hour} hours</option>)}
                    </select>
                  </label>
                  <label className="text-xs font-semibold">Treatment
                    <select aria-label={`Extended template treatment ${index + 1}`} value={rule.serviceName}
                      className="mt-1 w-full rounded-lg border border-[var(--color-border)] p-2"
                      onChange={(event) => setForm((current) => ({
                        ...current, freeEntry: { ...current.freeEntry,
                          templateRules: current.freeEntry.templateRules.map((r, i) =>
                            i === index ? {
                            ...r, serviceName: event.target.value,
                            mediaKey: "", mediaUrl: "", mediaSourceId: "", videoCodecVerified: false,
                          } : r)
                        }
                      }))}>
                      <option value="">Select treatment</option>
                      <option value="*">All treatments (day-specific default)</option>
                      {(services || []).map((service) =>
                        <option key={service.name} value={service.name}>{service.name}</option>)}
                    </select>
                  </label>
                  <div className="sm:col-span-2">
                    <ApprovedFollowUpTemplatePicker
                      id={`extended-treatment-template-${index + 1}`}
                      label={`Approved marketing template for rule ${index + 1}`}
                      name={rule.templateName}
                      language={form.freeEntry?.language || "auto"}
                      catalog={templateCatalog}
                      onChange={(value) => updateTemplateRule(index, {
                        templateName: value,
                        mediaKey: "", mediaUrl: "", mediaSourceId: "", videoCodecVerified: false,
                      })}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <FollowUpTemplateMediaPicker
                      rule={rule}
                      index={index}
                      template={
                        (templateCatalog?.templates || []).find((t) =>
                          t.name === rule.templateName &&
                          t.language === (form.freeEntry?.language === "auto" ? "zh_CN" : form.freeEntry?.language)
                        ) || (templateCatalog?.templates || []).find((t) => t.name === rule.templateName) || null
                      }
                      catalog={templateCatalog}
                      language={form.freeEntry?.language || "auto"}
                      freeEntryStatus={freeEntryStatus}
                      onChange={(patch) => updateTemplateRule(index, patch, rule, form.freeEntry?.language || "auto")}
                    />
                  </div>
                  <button type="button" className="text-left text-xs text-red-600"
                    aria-label={`Remove treatment template rule ${index + 1}`}
                    onClick={() => setForm((current) => ({
                      ...current, freeEntry: { ...current.freeEntry,
                        templateRules: current.freeEntry.templateRules.filter((_, i) => i !== index)
                      }
                    }))}>Remove rule</button>
                </div>
              ))}
            </div>
            </details>
            <p className="mt-2 text-[11px] leading-5 text-[var(--color-text-muted)]">
              At most three distinct approved extended templates can be sent per verified period, even if you select a schedule with more slots. Template names are never repeated. If pelvic Package A/B
              is unclear, the pricing-image template is skipped instead of guessing. An offer without the advertised
              free 1-hour meridian massage cannot use ns_fu_meridian_gift.
              Times are measured from the first qualifying business reply. The server kill switch
              WHATSAPP_FEP_FOLLOWUPS_ENABLED must also be true. No paid fallback is used.
              Unknown eligibility, closed windows, quiet hours, replies, bookings and opt-outs stop or skip sends.
              Meta does not guarantee every template will be free, so confirm billing with actual callbacks.
            </p>
          </Card>
          </div>
          <div id="follow-up-panel-performance" role="tabpanel" aria-labelledby="follow-up-tab-performance" className={followUpTab === "performance" ? "space-y-5" : "hidden"}>
            <p className="rounded-lg border border-[var(--color-border)] bg-white px-3 py-2 text-xs text-[var(--color-text-muted)]">
              These reports are grouped by channel. WhatsApp totals can include both primary and secondary numbers.
            </p>
            <FollowUpPerformance active={followUpTab === "performance"} />
          </div>
          <div id="follow-up-panel-activity" role="tabpanel" aria-labelledby="follow-up-tab-activity" className={followUpTab === "activity" ? "space-y-5" : "hidden"}>
            <p className="rounded-lg border border-[var(--color-border)] bg-white px-3 py-2 text-xs text-[var(--color-text-muted)]">
              Activity is grouped by channel, not WhatsApp phone number. WhatsApp events may include both senders.
            </p>
            <nav role="tablist" aria-label="Activity sections"
              className="flex gap-1.5 overflow-x-auto rounded-xl border border-[var(--color-border)] bg-white p-1.5">
              {[["recent", "Recent activity", "follow-up-delivery-events"],["health", "Delivery health", "follow-up-delivery-health"],["templates", "Templates", "follow-up-template-activity"]].map(([key, label, panelId]) => (
                <button type="button" role="tab" key={key} id={`activity-tab-${key}`}
                  aria-selected={activitySection===key} aria-controls={panelId}
                  onClick={() => setActivitySection(key)}
                  className={`min-h-11 shrink-0 flex-1 rounded-lg px-3 py-2 text-xs font-semibold sm:text-sm ${activitySection===key
                    ? "bg-[var(--color-primary-light)] text-[var(--color-primary)]"
                    : "text-[var(--color-text-muted)] hover:bg-[var(--color-bg)]"}`}>
                  {label}
                </button>
              ))}
            </nav>
            <div id="follow-up-delivery-health" role="tabpanel" aria-labelledby="activity-tab-health"
              className={activitySection === "health" ? "scroll-mt-4" : "hidden"}>
              <FollowUpHealth active={followUpTab === "activity" && activitySection === "health"} />
            </div>
            <div id="follow-up-delivery-events" role="tabpanel" aria-labelledby="activity-tab-recent"
              className={activitySection === "recent" ? "scroll-mt-4" : "hidden"}>
              <FollowUpActivity active={followUpTab === "activity" && activitySection === "recent"} />
            </div>
            <div id="follow-up-template-activity" role="tabpanel" aria-labelledby="activity-tab-templates"
              className={activitySection === "templates" ? "scroll-mt-4" : "hidden"}><Card>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold">Extended WhatsApp template activity</h2>
                  <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">
                    Extended WhatsApp template eligibility, attempts and billing evidence.
                    Regular follow-ups and pricing decisions appear in the recorded activity above.
                  </p>
                </div>
                <button type="button" onClick={refreshFreeEntryStatus} disabled={freeEntryStatusLoading}
                  className="rounded-lg border border-[var(--color-border)] px-3 py-2 text-xs font-semibold text-[var(--color-primary)]">
                  {freeEntryStatusLoading ? "Checking…" : "Refresh"}
                </button>
              </div>
              {freeEntryStatusError && <p role="alert" className="mt-3 text-xs text-red-600">{freeEntryStatusError}</p>}
              {!freeEntryStatus ? (
                <p className="mt-4 text-sm text-[var(--color-text-muted)]">No live diagnostics available.</p>
              ) : (
                <>
                  <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[
                      ["Ad leads", freeEntryStatus.leads?.ad_leads ?? 0],
                      ["Marketing opted-in", freeEntryStatus.leads?.explicit_marketing_optins ?? 0],
                      ["Verified free-entry", freeEntryStatus.leads?.verified_free_entry ?? 0],
                      ["Billable callbacks", freeEntryStatus.leads?.confirmed_billable ?? 0],
                    ].map(([label, value]) => (
                      <div key={label} className="rounded-lg bg-[var(--color-bg)] p-3">
                        <p className="text-lg font-bold">{value}</p>
                        <p className="text-xs text-[var(--color-text-muted)]">{label}</p>
                      </div>
                    ))}
                  </div>
                  <h3 className="mt-5 text-sm font-bold">Recent template attempts</h3>
                  <p className="mt-1 text-xs text-[var(--color-text-muted)]">
                    Statuses are recorded attempts, not proof of delivery or a complete Meta billing statement.
                    Historical attempts do not display the contact's current treatment as if it were the original treatment.
                    No controls on this page resend messages.
                  </p>
                  {(freeEntryStatus.recentAttempts || []).length ? (
                    <div className="mt-2 space-y-2">
                      {(freeEntryStatus.recentAttempts || []).slice(0, 10).map((item, index) => {
                        const outcome = extendedAttemptStatus(item.status);
                        return (
                          <article key={item.attempt_id ?? `${item.contact_id}-${item.slot_hours}-${item.created_at || index}`}
                            className="rounded-xl border border-[var(--color-border)] p-3 text-xs">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-sm font-semibold">Contact #{item.contact_id}</p>
                                <p className="mt-1 text-[var(--color-text-muted)]">
                                  WhatsApp template · +{item.slot_hours}h potential follow-up · {extendedAttemptTime(item.created_at)}
                                </p>
                              </div>
                              <span className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-2 py-1 text-xs font-semibold">
                                {outcome.label}
                              </span>
                            </div>
                            <p className="mt-2 text-xs leading-5">{outcome.description}</p>
                            <p className="mt-2 text-xs leading-5 text-[var(--color-text-muted)]">
                              <strong>Recommended action:</strong> {outcome.action}
                            </p>
                            {item.billable && <p role="alert" className="mt-2 font-semibold text-red-700">
                              Meta reported this attempt as billable. Check the Billing Hub for actual charges.
                            </p>}
                            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                              <Link to={`/inbox?contact=${encodeURIComponent(item.contact_id)}`}
                                className="inline-flex min-h-10 items-center rounded-lg border border-[var(--color-border)] px-3 font-semibold text-[var(--color-primary)]">
                                Open conversation
                              </Link>
                              {(item.error || item.status) && (
                                <details className="min-w-0">
                                  <summary className="cursor-pointer text-xs font-semibold text-[var(--color-text-muted)]">Technical details</summary>
                                  <p className="mt-1 break-words">Recorded status: {item.status || "unknown"}</p>
                                  {item.error && <p className="mt-1 break-words">Recorded error: {item.error}</p>}
                                </details>
                              )}
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  ) : <p className="mt-2 text-xs text-[var(--color-text-muted)]">No extended template attempts recorded.</p>}
                  <h3 className="mt-5 text-sm font-bold">Recent lead eligibility</h3>
                  {(freeEntryStatus.contactDetails || []).length ? (
                    <div className="mt-2 space-y-2">
                      {(freeEntryStatus.contactDetails || []).slice(0, 12).map((item) => {
                        const [label, advice] = extendedEligibilityDescription(item.eligibility_reason);
                        const [skipLabel] = extendedEligibilityDescription(item.last_skip_reason);
                        return (
                          <article key={item.contact_id} className="rounded-xl border border-[var(--color-border)] p-3 text-xs">
                            <p className="text-sm font-semibold">Contact #{item.contact_id}{item.treatment_interest ? ` · ${item.treatment_interest}` : ""}</p>
                            <p className="mt-2 font-semibold">{label}</p>
                            <p className="mt-1 text-[var(--color-text-muted)]">{advice}</p>
                            {item.last_skip_reason && <p className="mt-2 text-amber-800">Most recent skip: {skipLabel}</p>}
                            <div className="mt-2 flex flex-wrap gap-2">
                              <Link to={`/inbox?contact=${encodeURIComponent(item.contact_id)}`}
                                className="inline-flex min-h-10 items-center rounded-lg border border-[var(--color-border)] px-3 font-semibold text-[var(--color-primary)]">
                                Open conversation
                              </Link>
                              <details className="min-w-0">
                                <summary className="cursor-pointer py-2 text-xs font-semibold text-[var(--color-text-muted)]">Technical details</summary>
                                <p className="mt-1 break-all">Eligibility: {item.eligibility_reason || "not recorded"}</p>
                                <p className="mt-1 break-all">Latest skip: {item.last_skip_reason || "not recorded"}</p>
                              </details>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  ) : <p className="mt-2 text-xs text-[var(--color-text-muted)]">No recent eligibility records.</p>}
                  <p className="mt-4 text-xs text-[var(--color-text-muted)]">
                    Meta callbacks are not a complete billing statement. Check Meta Billing Hub for actual charges.
                  </p>
                </>
              )}
              <Link to="/inbox" className="mt-4 inline-flex rounded-lg border border-[var(--color-border)] px-3 py-2.5 text-xs font-semibold text-[var(--color-primary)]">
                Open Inbox
              </Link>
            </Card></div>
          </div>
        </div>

        <aside className={`order-1 xl:order-2 xl:sticky xl:top-6 xl:self-start ${followUpTab === "sequence" ? "" : "hidden"}`}>
          <button
            type="button"
            aria-label="Toggle follow-up preview"
            aria-expanded={mobilePreviewOpen}
            onClick={() => setMobilePreviewOpen((current) => !current)}
            className="flex w-full items-center justify-between gap-3 rounded-2xl border border-[var(--color-border)] bg-white px-4 py-3.5 text-left shadow-sm xl:hidden"
          >
            <div className="min-w-0">
              <p className="text-sm font-bold">Preview message</p>
              <p className="mt-0.5 truncate text-[10px] text-[var(--color-text-muted)]">
                Follow-up {safePreviewIndex + 1} · {followUpTimingSummary(previewStep)}
              </p>
            </div>
            <span className="shrink-0 text-xs font-semibold text-[var(--color-primary)]">
              {mobilePreviewOpen ? "Hide" : "Open"}
            </span>
          </button>

          <div className={`${mobilePreviewOpen ? "mt-3 block" : "hidden"} xl:mt-0 xl:block`}>
            <Card>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--color-text-muted)]">Preview</p>
                  <h2 className="mt-1 font-display text-sm font-bold">Follow-up {safePreviewIndex + 1}</h2>
                </div>
                <div className="flex rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] p-1">
                  {allSteps.map((_, index) => (
                    <button
                      key={index}
                      type="button"
                      aria-label={`Preview Follow-up ${index + 1}`}
                      onClick={() => {
                        setPreviewStepIndex(index);
                        setPreviewServiceName("");
                      }}
                      className={`min-w-8 rounded-md px-2 py-1 text-[10px] font-bold ${safePreviewIndex === index ? "bg-white text-[var(--color-primary)] shadow-sm" : "text-[var(--color-text-muted)]"}`}
                    >
                      {index + 1}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--color-text-muted)]">
                <span className="font-semibold">{followUpTimingSummary(previewStep)}</span>
                {previewStep?.messageMode === "ai" && (
                  <span className="rounded-full bg-[var(--color-bg)] px-2 py-1 font-semibold">AI</span>
                )}
                {Object.values(previewMediaSource?.voiceNotes || {}).some(note => note?.key) && (
                  <span className="rounded-full bg-[var(--color-bg)] px-2 py-1 font-semibold">Voice note</span>
                )}
                {previewMediaSource?.videoKey && (
                  <span className="rounded-full bg-[var(--color-bg)] px-2 py-1 font-semibold">Video</span>
                )}
                {!previewMediaSource?.videoKey && previewMediaSource?.imageUrl && (
                  <span className="rounded-full bg-[var(--color-bg)] px-2 py-1 font-semibold">Image</span>
                )}
                {(previewStep?.serviceOverrides || []).length > 0 && (
                  <span className="rounded-full bg-[var(--color-bg)] px-2 py-1 font-semibold">
                    {previewStep.serviceOverrides.length} service{previewStep.serviceOverrides.length === 1 ? "" : "s"}
                  </span>
                )}
              </div>

              <div className="mt-3 flex gap-1 overflow-x-auto border-b border-[var(--color-border)]" role="tablist" aria-label="Preview language">
                {FOLLOW_UP_LANGUAGES.map((language) => (
                  <button
                    key={language.key}
                    type="button"
                    role="tab"
                    aria-selected={translationLanguage === language.key}
                    onClick={() => setTranslationLanguage(language.key)}
                    className={`shrink-0 border-b-2 px-2 py-1.5 text-[10px] font-semibold ${translationLanguage === language.key ? "border-[var(--color-primary)] text-[var(--color-primary)]" : "border-transparent text-[var(--color-text-muted)]"}`}
                  >
                    {language.label}
                  </button>
                ))}
              </div>

              {(previewStep?.serviceOverrides || []).length > 0 && (
                <div className="mt-3">
                  <label className="text-[10px] font-semibold text-[var(--color-text-muted)]">Preview version</label>
                  <select
                    value={previewServiceName}
                    onChange={(event) => setPreviewServiceName(event.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-[var(--color-border)] bg-white px-3 py-2 text-xs outline-none focus:border-[var(--color-primary)]"
                  >
                    <option value="">Default</option>
                    {(previewStep.serviceOverrides || []).map((item) => (
                      <option key={item.serviceName} value={item.serviceName}>
                        {item.serviceName}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {previewStep?.messageMode === "ai" && (
                <p className="mt-3 text-[10px] leading-4 text-[var(--color-text-muted)]">
                  AI writes the live message from the conversation. This preview shows the configured fallback.
                </p>
              )}

              <div className="inbox-thread-bg mt-4 min-h-48 rounded-2xl border border-[var(--color-border)] p-4">
                <div className="ml-auto max-w-[94%] overflow-hidden rounded-2xl rounded-br-md bg-[var(--color-primary)] text-white shadow-sm">
                  {previewMediaSource?.imageUrl && (
                    <img src={previewMediaSource.imageUrl} alt="" className="max-h-56 w-full object-cover" />
                  )}
                  {previewVoiceNote?.previewKey && (
                    <audio src={previewVoiceUrl} controls preload="none" className="w-full px-3 pt-3" />
                  )}
                  {previewMediaSource?.videoKey && (
                    <video
                      key={previewVideoUrl}
                      src={previewVideoUrl}
                      controls
                      preload="none"
                      playsInline
                      className="max-h-56 w-full bg-black object-contain"
                    />
                  )}
                  <div className="px-3.5 py-2.5">
                    <p className="mb-1 text-[10px] font-semibold text-white/70">
                      {previewServiceName ? `Automated follow-up · ${previewServiceName}` : "Automated follow-up"}
                    </p>
                    {previewVoiceUrl ? (
                      <p className="text-xs leading-5">Voice note · approved recordings are sent on WhatsApp, Messenger and Instagram.
                      Text is used when there is no approved recording in the customer's language.</p>
                    ) : (
                      <p className="whitespace-pre-wrap break-words text-xs leading-5">{previewMessage}</p>
                    )}
                  </div>
                </div>
              </div>

              <details className="group mt-4 border-t border-[var(--color-border)] pt-3">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-xs font-semibold">
                  <span>Sending rules</span>
                  <span className="text-[var(--color-primary)]">
                    <span className="group-open:hidden">View</span>
                    <span className="hidden group-open:inline">Hide</span>
                  </span>
                </summary>
                <ul className="mt-3 space-y-3">
                  <Rule text="Any customer reply stops all remaining follow-ups in that sequence." />
                  <Rule text="WhatsApp, Messenger, and Instagram follow-ups only send while the permitted reply window is open." />
                  <Rule text="A failed or unconfirmed follow-up blocks later steps for staff review." />
                  <Rule text="If AI decides to skip or request human review, the remaining steps for that conversation cycle stop too." />
                  <Rule text="A real staff takeover cancels an older AI-started sequence. A later staff reply can start a fresh sequence." />
                  <Rule text="A newer normal AI or staff reply starts a fresh sequence from that message. Sent scheduled staff messages count as staff replies." />
                  <Rule text="A targeted message is used only when the lead interest clearly matches one configured service; otherwise the default message is used." />
                  <Rule text="The pricing reminder waits 5 minutes after Meta accepts Follow-up 3. Price enquiries and dual pelvic A/B graphics are clinic-specific options. The WhatsApp window and quiet hours remain hard stops." />
                  <Rule text="WhatsApp opt-outs remain a hard stop." />
                  <Rule text="Saving does not add follow-ups to older conversations." />
                </ul>
              </details>
            </Card>
          </div>
        </aside>
      </div>
      </div>
    </ToolShell>
  );
}

function CommentAutomationTool({
  form,
  setForm,
  savedEnabled,
  hasUnsavedChanges,
  saving,
  channelStatus,
  isAdmin,
  statusLoading,
  statusError,
  onRefreshStatus,
  onSave,
  toasts,
  dismissToast,
}) {
  const noChannelSelected =
    form.enabled && !form.facebookEnabled && !form.instagramEnabled;
  const noReplyActionSelected =
    form.enabled && !form.publicReplyEnabled && !form.privateReplyEnabled;
  const fixedReplyInvalid =
    form.enabled &&
    form.publicReplyEnabled &&
    form.publicReplyStyle === "fixed" &&
    !form.fixedPublicReply.trim();
  const hasInvalidState =
    noChannelSelected || noReplyActionSelected || fixedReplyInvalid;
  const replyMode =
    form.publicReplyEnabled && form.privateReplyEnabled
      ? "both"
      : form.privateReplyEnabled
        ? "private"
        : form.publicReplyEnabled
          ? "public"
          : "none";
  const selectedChannelCount =
    Number(form.facebookEnabled) + Number(form.instagramEnabled);
  const selectedStatuses = [
    form.facebookEnabled ? channelStatus?.facebook : null,
    form.instagramEnabled ? channelStatus?.instagram : null,
  ].filter(Boolean);
  const selectedChannelNeedsSetup = selectedStatuses.some(
    (status) => status?.state && status.state !== "ready"
  );
  const selectedChannelsLookReady =
    selectedChannelCount > 0 &&
    selectedStatuses.length === selectedChannelCount &&
    selectedStatuses.every((status) => status?.state === "ready");
  const saveLabel =
    form.enabled !== savedEnabled
      ? form.enabled
        ? "Save & turn on"
        : "Save & pause"
      : "Save changes";

  function setReplyMode(mode) {
    if (mode === "both") {
      setForm((current) => ({
        ...current,
        publicReplyEnabled: true,
        privateReplyEnabled: true,
      }));
      return;
    }
    if (mode === "private") {
      setForm((current) => ({
        ...current,
        publicReplyEnabled: false,
        privateReplyEnabled: true,
      }));
      return;
    }
    setForm((current) => ({
      ...current,
      publicReplyEnabled: true,
      privateReplyEnabled: false,
    }));
  }

  return (
    <ToolShell
      title="Comment automation"
      description="Automatically reply to Facebook and Instagram comments and turn interested commenters into leads."
      enabled={form.enabled}
      savedEnabled={savedEnabled}
      hasUnsavedChanges={hasUnsavedChanges}
      onToggle={() => setForm((current) => ({ ...current, enabled: !current.enabled }))}
      saveLabel={saveLabel}
      saving={saving}
      saveDisabled={saving || !hasUnsavedChanges || hasInvalidState}
      onSave={onSave}
      toasts={toasts}
      dismissToast={dismissToast}
    >
      <div className="grid gap-5 min-[1800px]:grid-cols-[minmax(0,1.28fr)_minmax(19rem,0.72fr)]">
        <div className="space-y-5">
          <Card>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <SectionHeading
                number="1"
                title="Where should this work?"
                description="Choose the social accounts where you want new comments handled automatically."
              />
              <button
                type="button"
                onClick={onRefreshStatus}
                disabled={statusLoading}
                className="inline-flex min-h-10 shrink-0 items-center justify-center gap-2 self-start rounded-xl border border-[var(--color-border)] bg-white px-3.5 text-xs font-semibold text-[var(--color-text)] transition-colors hover:bg-[var(--color-bg)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {statusLoading && <Spinner className="h-3.5 w-3.5" />}
                {statusLoading ? "Checking…" : "Check connection"}
              </button>
            </div>

            <div className="mt-5 grid gap-3 md:grid-cols-2">
              <CommentChannelCard
                label="Facebook"
                description="Reply to comments on your connected Facebook Page posts."
                status={channelStatus?.facebook || null}
                statusLoading={statusLoading && !channelStatus}
                checked={form.facebookEnabled}
                onChange={() =>
                  setForm((current) => ({ ...current, facebookEnabled: !current.facebookEnabled }))
                }
              />
              <CommentChannelCard
                label="Instagram"
                description="Reply to comments on your connected Instagram posts."
                status={channelStatus?.instagram || null}
                statusLoading={statusLoading && !channelStatus}
                checked={form.instagramEnabled}
                onChange={() =>
                  setForm((current) => ({ ...current, instagramEnabled: !current.instagramEnabled }))
                }
              />
            </div>

            {statusError ? (
              <div className="mt-4 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-3.5 py-3">
                <p className="text-xs font-semibold">We couldn't check the connections right now.</p>
                <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">
                  You can keep editing. Try Check connection again before turning the automation on.
                </p>
              </div>
            ) : selectedChannelNeedsSetup ? (
              <div className="mt-4 flex flex-col gap-2 rounded-xl border border-[var(--color-accent)]/30 bg-[var(--color-accent-light)] px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-xs font-semibold text-[var(--color-text)]">One or more selected channels still need setup.</p>
                  <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">
                    {isAdmin
                      ? "Finish the connection first, then come back and run one live comment test."
                      : "Ask an admin to finish the connection first, then come back and run one live comment test."}
                  </p>
                </div>
                {isAdmin && (
                  <Link
                    to="/settings/setup"
                    onClick={(event) => {
                      if (
                        hasUnsavedChanges &&
                        !window.confirm("You have unsaved Comment automation changes. Open connection setup without saving them?")
                      ) {
                        event.preventDefault();
                      }
                    }}
                    className="inline-flex min-h-10 shrink-0 items-center justify-center rounded-xl border border-[var(--color-accent)]/30 bg-white px-3 text-xs font-semibold text-[var(--color-accent-text)] transition hover:bg-white/70"
                  >
                    Fix connection
                  </Link>
                )}
              </div>
            ) : selectedChannelsLookReady ? (
              <div className="mt-4 rounded-xl border border-[var(--color-primary)]/20 bg-[var(--color-primary-light)]/55 px-3.5 py-3">
                <p className="text-xs font-semibold text-[var(--color-primary)]">Connections look ready.</p>
                <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">
                  After you turn this on, leave one new test comment to confirm the public reply and private message work as expected.
                </p>
              </div>
            ) : (
              <p className="mt-4 text-xs leading-5 text-[var(--color-text-muted)]">
                Check the connection before going live. A real test comment is the final check that comment replies are working.
              </p>
            )}

            {noChannelSelected && (
              <InlineWarning>
                Choose Facebook, Instagram, or both before turning this automation on.
              </InlineWarning>
            )}
          </Card>

          <Card>
            <SectionHeading
              number="2"
              title="What should happen when someone comments?"
              description="Pick the experience you want customers to receive. You can change it later."
            />

            <div className="mt-5 grid gap-3" role="radiogroup" aria-label="What should happen when someone comments?">
              <CommentActionChoice
                checked={replyMode === "both"}
                recommended
                title="Reply publicly + send a private message"
                description="Acknowledge the customer under the post, then continue the enquiry privately and add the lead to Inbox / Pipeline."
                onClick={() => setReplyMode("both")}
              />
              <CommentActionChoice
                checked={replyMode === "private"}
                title="Send a private message only"
                description="Move the enquiry straight to DM without posting a public reply under the comment."
                onClick={() => setReplyMode("private")}
              />
              <CommentActionChoice
                checked={replyMode === "public"}
                title="Reply publicly only"
                description="Reply under the post without starting a private conversation or creating a lead from the private reply."
                onClick={() => setReplyMode("public")}
              />
            </div>

            {noReplyActionSelected && (
              <InlineWarning>
                Choose what should happen before turning this automation on.
              </InlineWarning>
            )}

            {form.publicReplyEnabled && (
              <div className="mt-6 border-t border-[var(--color-border)] pt-5">
                <p className="text-sm font-semibold">How should the public reply be written?</p>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    aria-pressed={form.publicReplyStyle === "ai"}
                    onClick={() => setForm((current) => ({ ...current, publicReplyStyle: "ai" }))}
                    className={`rounded-xl border p-4 text-left transition-colors ${
                      form.publicReplyStyle === "ai"
                        ? "border-[var(--color-primary)] bg-[var(--color-primary-light)]/55"
                        : "border-[var(--color-border)] hover:bg-[var(--color-bg)]"
                    }`}
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">Let AI write it</span>
                      <span className="rounded-full bg-[var(--color-primary-light)] px-2 py-0.5 text-[10px] font-semibold text-[var(--color-primary)]">Recommended</span>
                    </span>
                    <span className="mt-1.5 block text-xs leading-5 text-[var(--color-text-muted)]">
                      Match the customer's language and the post context while keeping the reply short.
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={form.publicReplyStyle === "fixed"}
                    onClick={() => setForm((current) => ({ ...current, publicReplyStyle: "fixed" }))}
                    className={`rounded-xl border p-4 text-left transition-colors ${
                      form.publicReplyStyle === "fixed"
                        ? "border-[var(--color-primary)] bg-[var(--color-primary-light)]/55"
                        : "border-[var(--color-border)] hover:bg-[var(--color-bg)]"
                    }`}
                  >
                    <span className="block text-sm font-semibold">Always use the same reply</span>
                    <span className="mt-1.5 block text-xs leading-5 text-[var(--color-text-muted)]">
                      Best when you want every eligible comment to receive identical wording.
                    </span>
                  </button>
                </div>

                {form.publicReplyStyle === "fixed" && (
                  <div className="mt-4">
                    <div className="flex items-center justify-between gap-3">
                      <label htmlFor="comment-fixed-reply" className="text-xs font-semibold">
                        Public reply
                      </label>
                      <span className="text-[10px] text-[var(--color-text-muted)]">
                        {form.fixedPublicReply.length}/300
                      </span>
                    </div>
                    <textarea
                      id="comment-fixed-reply"
                      rows="3"
                      maxLength="300"
                      value={form.fixedPublicReply}
                      onChange={(event) =>
                        setForm((current) => ({ ...current, fixedPublicReply: event.target.value }))
                      }
                      className="mt-2 w-full resize-y rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-3.5 py-3 text-base leading-6 outline-none focus:border-[var(--color-primary)] focus:ring-2 focus:ring-[var(--color-primary-light)] sm:text-sm"
                    />
                    {fixedReplyInvalid && (
                      <p className="mt-2 text-xs font-medium text-[var(--color-danger)]">
                        Add the public reply text before saving.
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </Card>

          <details className="group rounded-xl border border-[var(--color-border)] bg-white">
            <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 rounded-xl px-5 py-4 font-display text-sm font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-primary)]/30 sm:px-6 [&::-webkit-details-marker]:hidden">
              <span>
                Advanced settings
                <span className="mt-1 block font-sans text-xs font-normal leading-5 text-[var(--color-text-muted)]">
                  The recommended defaults work well for most businesses.
                </span>
              </span>
              <ChevronDownIcon className="h-4 w-4 shrink-0 text-[var(--color-text-muted)] transition-transform group-open:rotate-180" />
            </summary>
            <div className="border-t border-[var(--color-border)] px-5 py-5 sm:px-6">
              <div className="space-y-3">
                <ToggleSetting
                  label="Ignore comments containing only emojis"
                  description="Skip comments such as 👍 or 🔥🔥 when there are no words or numbers."
                  checked={form.skipEmojiOnly}
                  onChange={() =>
                    setForm((current) => ({ ...current, skipEmojiOnly: !current.skipEmojiOnly }))
                  }
                />
                <ToggleSetting
                  label="Only respond to the original comment"
                  description="Do not let the automation join conversations happening underneath a comment."
                  checked={form.skipNestedReplies}
                  onChange={() =>
                    setForm((current) => ({ ...current, skipNestedReplies: !current.skipNestedReplies }))
                  }
                />
              </div>
            </div>
          </details>
        </div>

        <aside className="space-y-5 min-[1800px]:sticky min-[1800px]:top-6 min-[1800px]:self-start">
          <CommentFlowPreview form={form} />

          <Card>
            <h2 className="font-display text-sm font-bold">{form.enabled || savedEnabled ? "Test your automation" : "Before you turn it on"}</h2>
            <div className="mt-4 rounded-xl border border-[var(--color-primary)]/20 bg-[var(--color-primary-light)]/45 p-3.5">
              <p className="text-xs font-semibold text-[var(--color-primary)]">Run one real comment test</p>
              <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">
                Leave a new comment on a recent Facebook or Instagram post. Confirm the reply appears and, if enabled, the private message arrives.
              </p>
            </div>
            <h3 className="mt-5 text-xs font-semibold">Good to know</h3>
            <ul className="mt-3 space-y-3">
              <Rule text="Only new comments received after the automation is turned on are handled." />
              <Rule text="The same comment will not be replied to twice if the platform sends it more than once." />
              <Rule text="If AI replies are paused for the whole account, this automation pauses too." />
              <Rule text="A comment alone does not let the bot keep messaging privately. The customer must reply to the private message first." />
              <Rule text="Complaints, safety issues, and requests for a human can still be flagged for staff." />
            </ul>
          </Card>
        </aside>
      </div>
    </ToolShell>
  );
}

function CommentChannelCard({
  label,
  description,
  status,
  statusLoading,
  checked,
  onChange,
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={`Use ${label} for comment automation`}
      onClick={onChange}
      className={`flex w-full items-start justify-between gap-4 rounded-xl border p-4 text-left transition-colors ${
        checked
          ? "border-[var(--color-primary)]/35 bg-[var(--color-primary-light)]/35"
          : "border-[var(--color-border)] bg-[var(--color-bg)] hover:bg-white"
      }`}
    >
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold">{label}</span>
          {(status || statusLoading) && (
            <span className="inline-flex items-center gap-1.5">
              <span className="text-[10px] font-medium text-[var(--color-text-muted)]">Connection</span>
              <ChannelReadinessBadge status={status} loading={statusLoading} />
            </span>
          )}
        </span>
        <span className="mt-1.5 block text-xs leading-5 text-[var(--color-text-muted)]">{description}</span>
        <span className={`mt-2 block text-[10px] font-semibold ${checked ? "text-[var(--color-primary)]" : "text-[var(--color-text-muted)]"}`}>
          {checked ? "Included in automation" : "Not included"}
        </span>
      </span>
      <span
        aria-hidden="true"
        className={`relative mt-0.5 h-8 w-14 shrink-0 rounded-full transition-colors ${checked ? "bg-[var(--color-primary)]" : "bg-[var(--color-border)]"}`}
      >
        <span className={`absolute left-0 top-1 h-6 w-6 rounded-full bg-white shadow-sm transition-transform ${checked ? "translate-x-7" : "translate-x-1"}`} />
      </span>
    </button>
  );
}

function CommentActionChoice({ checked, recommended = false, title, description, onClick }) {
  return (
    <label
      className={`flex w-full cursor-pointer items-start gap-3 rounded-xl border p-4 text-left transition-colors focus-within:ring-2 focus-within:ring-[var(--color-primary)]/25 ${
        checked
          ? "border-[var(--color-primary)] bg-[var(--color-primary-light)]/45"
          : "border-[var(--color-border)] bg-white hover:bg-[var(--color-bg)]"
      }`}
    >
      <input
        type="radio"
        name="comment-action-mode"
        checked={checked}
        onChange={onClick}
        className="sr-only"
      />
      <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${checked ? "border-[var(--color-primary)]" : "border-[var(--color-border)]"}`} aria-hidden="true">
        {checked && <span className="h-2.5 w-2.5 rounded-full bg-[var(--color-primary)]" />}
      </span>
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold">{title}</span>
          {recommended && (
            <span className="rounded-full bg-[var(--color-primary-light)] px-2 py-0.5 text-[10px] font-semibold text-[var(--color-primary)]">Recommended</span>
          )}
        </span>
        <span className="mt-1 block text-xs leading-5 text-[var(--color-text-muted)]">{description}</span>
      </span>
    </label>
  );
}

function CommentFlowPreview({ form }) {
  return (
    <Card>
      <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--color-text-muted)]">
        Customer experience preview
      </p>
      <div className="mt-4 space-y-2.5">
        <CommentPreviewStep label="Customer comment" tone="neutral">
          How much is this?
        </CommentPreviewStep>
        {form.publicReplyEnabled && (
          <>
            <FlowArrow />
            <CommentPreviewStep label="Public reply" tone="primary">
              {form.publicReplyStyle === "fixed"
                ? form.fixedPublicReply || "Your fixed reply will appear here."
                : form.privateReplyEnabled
                  ? "Thanks for asking 😊 I’ll send you the details in a private message."
                  : "Thanks for asking 😊 Send us a DM and we’ll help you there."}
            </CommentPreviewStep>
          </>
        )}
        {form.privateReplyEnabled && (
          <>
            <FlowArrow />
            <CommentPreviewStep label="Private message" tone="surface">
              AI answers using the post and comment context, then continues the conversation privately.
            </CommentPreviewStep>
            <FlowArrow />
            <CommentPreviewStep label="Lead created" tone="success">
              The customer appears in Inbox and Pipeline after the private message is successfully sent.
            </CommentPreviewStep>
          </>
        )}
      </div>
    </Card>
  );
}

function CommentPreviewStep({ label, tone, children }) {
  const classes =
    tone === "primary"
      ? "border-[var(--color-primary)]/20 bg-[var(--color-primary-light)]/45"
      : tone === "success"
        ? "border-[var(--color-primary)]/20 bg-white"
        : tone === "surface"
          ? "border-[var(--color-border)] bg-white shadow-sm"
          : "border-[var(--color-border)] bg-[var(--color-bg)]";

  return (
    <div className={`rounded-xl border p-3.5 ${classes}`}>
      <p className={`text-[11px] font-semibold ${tone === "primary" || tone === "success" ? "text-[var(--color-primary)]" : "text-[var(--color-text-muted)]"}`}>{label}</p>
      <p className="mt-1 text-xs leading-5">{children}</p>
    </div>
  );
}

function FlowArrow() {
  return (
    <div className="flex justify-center" aria-hidden="true">
      <svg viewBox="0 0 24 24" className="h-4 w-4 text-[var(--color-text-muted)]" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M12 4v15m0 0-5-5m5 5 5-5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

function LeadScoringTool({ form, setForm, savedEnabled, hasUnsavedChanges, saving, onSave, toasts, dismissToast }) {
  return (
    <ToolShell
      title="Lead temperature"
      description="Let AI update Hot / Warm / Cold when customer intent is clear. Staff-controlled temperatures always win."
      enabled={form.enabled}
      savedEnabled={savedEnabled}
      hasUnsavedChanges={hasUnsavedChanges}
      onToggle={() => setForm((current) => ({ ...current, enabled: !current.enabled }))}
      saveLabel="Save changes"
      saving={saving}
      saveDisabled={saving || !hasUnsavedChanges}
      onSave={onSave}
      toasts={toasts}
      dismissToast={dismissToast}
    >
      <div className="space-y-5">
        <Card>
          <SectionHeading title="How it works" description="The AI only changes lead temperature when there is a clear sales signal." />
          <div className="mt-5 grid gap-3 md:grid-cols-3">
            <OutcomeCard icon={<HotIcon className="h-4 w-4" />} iconClass="bg-red-50 text-red-600" title="Booking intent → Hot" text="Clear intent to book, schedule, pay or proceed can move a lead to Hot." />
            <OutcomeCard icon={<ColdIcon className="h-4 w-4" />} iconClass="bg-blue-50 text-blue-600" title="Clear rejection → Cold" text="A clear no, rejection or loss of interest can move a lead to Cold." />
            <OutcomeCard icon={<StaffIcon className="h-4 w-4" />} iconClass="bg-[var(--color-primary-light)] text-[var(--color-primary)]" title="Staff changes always win" text="A temperature set manually by staff is never overwritten automatically." />
          </div>
          <p className="mt-4 text-xs leading-5 text-[var(--color-text-muted)]">AI conversation summaries can still run independently when automatic temperature is paused.</p>
        </Card>

        <details className="rounded-xl border border-[var(--color-border)] bg-white p-5 sm:p-6">
          <summary className="cursor-pointer select-none font-display text-sm font-bold">Advanced timing settings</summary>
          <p className="mt-2 text-xs leading-5 text-[var(--color-text-muted)]">Most clinics can keep the defaults. Change these only if you want the AI to review conversations sooner or later.</p>
          <div className="mt-5 grid gap-4 md:grid-cols-3">
            <ScoringField id="scoring-inactivity" label="Conversation quiet for" hint="5 to 30 minutes" value={form.inactivityMinutes} min="5" max="30" suffix="minutes" onChange={(value) => setForm((current) => ({ ...current, inactivityMinutes: value }))} />
            <ScoringField id="scoring-duration" label="Maximum active time" hint="30 to 120 minutes" value={form.maxConversationMinutes} min="30" max="120" suffix="minutes" onChange={(value) => setForm((current) => ({ ...current, maxConversationMinutes: value }))} />
            <ScoringField id="scoring-messages" label="Maximum chat length" hint="20 to 80 messages" value={form.maxMessages} min="20" max="80" suffix="messages" onChange={(value) => setForm((current) => ({ ...current, maxMessages: value }))} />
          </div>
        </details>
      </div>
    </ToolShell>
  );
}

function ToolShell({ title, description, switchLabel = null, showStatusControl = true, enabled, savedEnabled, hasUnsavedChanges, onToggle, saveLabel, saving, saveDisabled, onSave, children, toasts, dismissToast }) {
  const enabledStateChanged = enabled !== savedEnabled;
  const enabledLabel = enabledStateChanged
    ? enabled
      ? "On after save"
      : "Off after save"
    : enabled
      ? "On"
      : "Off";

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--color-bg)]">
      <main className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6 sm:py-6 xl:px-10 xl:py-7">
        <div className="mx-auto max-w-6xl pb-10">
          <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="max-w-3xl">
              <div className="flex flex-wrap items-center gap-3">
                <h1 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">{title}</h1>
              </div>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-[var(--color-text-muted)] sm:text-[15px]">{description}</p>
            </div>

            {showStatusControl && <div className="flex shrink-0 items-center justify-between gap-2 sm:justify-end">
              {switchLabel && <span className="text-xs font-medium text-[var(--color-text-muted)]">{switchLabel}</span>}
              <span className="text-sm font-semibold text-[var(--color-text)]">{enabledLabel}</span>
              <Switch checked={enabled} onChange={onToggle} ariaLabel={`Enable ${switchLabel || title}`} />
            </div>}
          </header>

          <div className="mt-5 sm:mt-6">{children}</div>
        </div>
      </main>

      {(hasUnsavedChanges || saving) && (
        <footer className="sticky bottom-0 z-20 shrink-0 border-t border-[var(--color-border)] bg-white px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-4px_16px_rgba(0,0,0,0.06)] sm:px-6 xl:px-10">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className={`h-2 w-2 shrink-0 rounded-full ${saving ? "bg-[var(--color-primary)]" : "bg-[var(--color-accent)]"}`} />
              <p className="truncate text-[13px] font-medium text-[var(--color-text-muted)]">{saving ? "Saving changes…" : "You have unsaved changes"}</p>
            </div>
            <button type="button" onClick={onSave} disabled={saveDisabled} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-[var(--color-primary)] px-4 py-2 text-xs font-semibold text-white hover:bg-[var(--color-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50 sm:px-5 sm:py-2.5 sm:text-sm">
              {saving && <Spinner />}
              {saving ? "Saving…" : saveLabel}
            </button>
          </div>
        </footer>
      )}

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

function ToolsSidebar({ activeTool, onSelect, followUpActive, commentActive, scoringActive, distributionActive }) {
  return (
    <aside className="w-full min-w-0 max-w-full shrink-0 overflow-hidden border-b border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-2.5 sm:px-3.5 sm:py-3 xl:h-full xl:w-72 xl:border-b-0 xl:border-r xl:px-4 xl:py-5">
      <div className="px-1">
        <p className="font-display text-base font-bold sm:text-lg xl:text-[22px] xl:leading-7">Tools</p>
        <p className="mt-1 hidden text-[13px] leading-5 text-[var(--color-text-muted)] xl:block">
          Choose and manage the automations your team uses.
        </p>
      </div>

      <nav className="mt-2 grid min-w-0 max-w-full grid-cols-4 gap-1 sm:mt-3 sm:gap-1.5 xl:mt-4 xl:block xl:space-y-1" aria-label="Available tools">
        <ToolNavButton active={activeTool === "followUp"} onClick={() => onSelect("followUp")} icon={<ClockIcon className="h-[18px] w-[18px]" />} title="Automated follow-up" shortTitle="Follow-up" description="Remind leads who stop replying" enabled={followUpActive} />
        <ToolNavButton active={activeTool === "commentAutomation"} onClick={() => onSelect("commentAutomation")} icon={<CommentIcon className="h-[18px] w-[18px]" />} title="Comment automation" shortTitle="Comments" description="Reply to comments and open DMs" enabled={commentActive} />
        <ToolNavButton active={activeTool === "leadScoring"} onClick={() => onSelect("leadScoring")} icon={<ScoreIcon className="h-[18px] w-[18px]" />} title="Lead temperature" shortTitle="Temperature" description="Keep Hot, Warm and Cold updated" enabled={scoringActive} />
        <ToolNavButton active={activeTool === "leadDistribution"} onClick={() => onSelect("leadDistribution")} icon={<DistributionIcon className="h-[18px] w-[18px]" />} title="Lead distribution" shortTitle="Routing" description="Assign new leads to Sales staff" enabled={distributionActive} />
      </nav>
    </aside>
  );
}

function ToolNavButton({ active, onClick, icon, title, shortTitle, description, enabled }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={title}
      title={title}
      className={`flex min-h-16 w-full min-w-0 flex-col items-center justify-center gap-1.5 rounded-lg px-1 py-1.5 text-center transition-colors sm:min-h-[4.5rem] sm:gap-2 sm:rounded-xl sm:px-2 xl:min-h-0 xl:flex-row xl:justify-start xl:gap-3 xl:px-3 xl:py-3 xl:text-left ${active ? "bg-[var(--color-primary-light)] text-[var(--color-primary)]" : "text-[var(--color-text-muted)] hover:bg-[var(--color-bg)] hover:text-[var(--color-text)]"}`}
      aria-current={active ? "page" : undefined}
    >
      <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg sm:h-8 sm:w-8 xl:h-9 xl:w-9 ${active ? "bg-white text-[var(--color-primary)]" : "bg-[var(--color-bg)] text-[var(--color-text-muted)]"}`}>
        {icon}
      </span>
      <span className="min-w-0 xl:flex-1">
        <span className={`block text-[11px] font-semibold leading-3.5 sm:hidden ${active ? "text-[var(--color-primary)]" : "text-[var(--color-text)]"}`}>{shortTitle}</span>
        <span className={`hidden text-xs font-semibold leading-4 sm:block sm:text-[13px] xl:whitespace-nowrap xl:text-sm xl:font-bold xl:leading-5 ${active ? "text-[var(--color-primary)]" : "text-[var(--color-text)]"}`}>{title}</span>
        <span aria-hidden="true" className={`mt-1 block text-[11px] font-semibold leading-4 xl:hidden ${enabled ? "text-[var(--color-primary)]" : "text-[var(--color-text-muted)]"}`}>
          {enabled ? "On" : "Off"}
        </span>
        <span className="mt-0.5 hidden text-xs leading-4 text-[var(--color-text-muted)] xl:block">
          <span className={enabled ? "font-semibold text-[var(--color-primary)]" : "font-semibold text-[var(--color-text-muted)]"}>{enabled ? "On" : "Off"}</span>
          <span className="mx-1" aria-hidden="true">·</span>
          {description}
        </span>
      </span>
      <span className="sr-only">{enabled ? "Active" : "Paused"}</span>
    </button>
  );
}

function Card({ children, id, ariaLabel }) {
  return <section id={id} aria-label={ariaLabel} tabIndex={id ? -1 : undefined} className="rounded-xl border border-[var(--color-border)] bg-white p-4 sm:p-5">{children}</section>;
}

function SectionHeading({ number, title, description }) {
  return (
    <div className="flex items-start gap-3">
      {number && <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[var(--color-primary-light)] text-xs font-bold text-[var(--color-primary)]">{number}</span>}
      <div>
        <h2 className="font-display text-base font-bold">{title}</h2>
        {description && <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)] sm:text-[13px]">{description}</p>}
      </div>
    </div>
  );
}

function Switch({ checked, onChange, ariaLabel, disabled = false }) {
  return (
    <button type="button" role="switch" aria-label={ariaLabel} aria-checked={checked} disabled={disabled} onClick={onChange} className={`relative h-7 w-12 shrink-0 rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/30 disabled:cursor-not-allowed disabled:opacity-50 ${checked ? "bg-[var(--color-primary)]" : "bg-[var(--color-border)]"}`}>
      <span aria-hidden="true" className={`absolute left-0 top-1 h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${checked ? "translate-x-6" : "translate-x-1"}`} />
    </button>
  );
}

function ToggleSetting({ label, description, status = null, statusLoading = false, checked, onChange }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
      className="flex w-full items-start justify-between gap-4 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-4 text-left transition-colors hover:border-[var(--color-primary)]/30 hover:bg-white"
    >
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-2">
          <span className="block text-sm font-semibold">{label}</span>
          {(status || statusLoading) && (
            <ChannelReadinessBadge status={status} loading={statusLoading} />
          )}
        </span>
        <span className="mt-1 block text-xs leading-5 text-[var(--color-text-muted)]">{description}</span>
        {status?.detail && (
          <span className="mt-1.5 block text-xs leading-5 text-[var(--color-text-muted)]">
            {status.detail}
          </span>
        )}
      </span>
      <span
        aria-hidden="true"
        className={`relative mt-0.5 h-8 w-14 shrink-0 rounded-full transition-colors ${checked ? "bg-[var(--color-primary)]" : "bg-[var(--color-border)]"}`}
      >
        <span
          className={`absolute left-0 top-1 h-6 w-6 rounded-full bg-white shadow-sm transition-transform ${checked ? "translate-x-7" : "translate-x-1"}`}
        />
      </span>
    </button>
  );
}

function ChannelReadinessBadge({ status, loading = false }) {
  if (loading) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-white px-2 py-0.5 text-[10px] font-semibold text-[var(--color-text-muted)]">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--color-text-muted)]" />
        Checking
      </span>
    );
  }

  const state = status?.state || "setup_needed";
  const classes =
    state === "ready"
      ? "border-[var(--color-primary)]/20 bg-[var(--color-primary-light)] text-[var(--color-primary)]"
      : state === "not_connected"
        ? "border-[var(--color-border)] bg-white text-[var(--color-text-muted)]"
        : "border-[var(--color-accent)]/25 bg-[var(--color-accent-light)] text-[var(--color-accent-text)]";
  const dot =
    state === "ready"
      ? "bg-[var(--color-primary)]"
      : state === "not_connected"
        ? "bg-[var(--color-border)]"
        : "bg-[var(--color-accent)]";

  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${classes}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
      {status?.label || "Setup needed"}
    </span>
  );
}

function InlineWarning({ children }) {
  return (
    <div role="alert" className="mt-4 flex items-start gap-2.5 rounded-xl border border-[var(--color-accent)]/30 bg-[var(--color-accent-light)] px-3.5 py-3">
      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white text-[11px] font-bold text-[var(--color-accent-text)]">!</span>
      <p className="text-xs leading-5 text-[var(--color-text)]">{children}</p>
    </div>
  );
}

function Choice({ checked, label, description, onChange }) {
  return (
    <label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${checked ? "border-[var(--color-primary)] bg-[var(--color-primary-light)]/55" : "border-[var(--color-border)] hover:bg-[var(--color-bg)]"}`}>
      <input type="radio" name="follow-up-trigger" checked={checked} onChange={onChange} className="sr-only" />
      <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${checked ? "border-[var(--color-primary)]" : "border-[var(--color-border)]"}`}>{checked && <span className="h-2 w-2 rounded-full bg-[var(--color-primary)]" />}</span>
      <span>
        <span className="block text-sm font-semibold">{label}</span>
        <span className="mt-1 block text-xs leading-5 text-[var(--color-text-muted)]">{description}</span>
      </span>
    </label>
  );
}

function OutcomeCard({ icon, iconClass, title, text }) {
  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-4">
      <span className={`flex h-9 w-9 items-center justify-center rounded-xl ${iconClass}`} aria-hidden="true">{icon}</span>
      <p className="mt-2 text-xs font-semibold">{title}</p>
      <p className="mt-1 text-xs leading-5 text-[var(--color-text-muted)]">{text}</p>
    </div>
  );
}

function ScoringField({ id, label, hint, value, min, max, suffix, onChange }) {
  return (
    <div>
      <label htmlFor={id} className="text-sm font-semibold">{label}</label>
      <div className="mt-2 flex items-center overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] focus-within:border-[var(--color-primary)] focus-within:ring-2 focus-within:ring-[var(--color-primary-light)]">
        <input id={id} type="number" min={min} max={max} step="1" value={value} onChange={(event) => onChange(event.target.value)} className="min-w-0 flex-1 bg-transparent px-3.5 py-2.5 text-sm outline-none" />
        <span className="border-l border-[var(--color-border)] px-3 py-2.5 text-xs text-[var(--color-text-muted)]">{suffix}</span>
      </div>
      <p className="mt-1.5 text-xs text-[var(--color-text-muted)]">{hint}</p>
    </div>
  );
}

function Rule({ text }) {
  return (
    <li className="flex items-start gap-2.5">
      <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--color-primary-light)] text-[var(--color-primary)]">✓</span>
      <p className="text-xs leading-5 text-[var(--color-text-muted)]">{text}</p>
    </li>
  );
}

function formatDelay(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return "not set";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return `${hours} hour${hours === 1 ? "" : "s"}${remainder ? ` ${remainder} min` : ""}`;
}

function IconBase({ children, ...props }) {
  return <svg {...props} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">{children}</svg>;
}
function ClockIcon(props) { return <IconBase {...props}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" strokeLinecap="round" strokeLinejoin="round" /></IconBase>; }
function CommentIcon(props) { return <IconBase {...props}><path d="M4 5h16v11H9l-5 4V5Z" strokeLinecap="round" strokeLinejoin="round" /><path d="M8 9h8M8 12h5" strokeLinecap="round" /></IconBase>; }
function ChevronDownIcon(props) { return <IconBase {...props}><path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" /></IconBase>; }
function ScoreIcon(props) { return <IconBase {...props}><path d="M4 19V9M10 19V5M16 19v-7M22 19V8" strokeLinecap="round" /><path d="m3 7 6-4 6 7 6-4" strokeLinecap="round" strokeLinejoin="round" /></IconBase>; }
function DistributionIcon(props) { return <IconBase {...props}><circle cx="6" cy="6" r="2" /><circle cx="18" cy="6" r="2" /><circle cx="12" cy="18" r="2" /><path d="M7.7 7.1 10.8 16M16.3 7.1 13.2 16M8 6h8" strokeLinecap="round" /></IconBase>; }
function HotIcon(props) { return <IconBase {...props}><path d="M13 3c1 4-2 5-2 8 0 1.7 1.3 3 3 3 2.2 0 4-1.8 4-4 2 2.1 3 4.2 3 6.1A9 9 0 1 1 6.3 9.2C7 12 8.7 13 10 13c-1.5-4 1-6.8 3-10Z" strokeLinecap="round" strokeLinejoin="round" /></IconBase>; }
function ColdIcon(props) { return <IconBase {...props}><path d="M12 2v20M4.2 6.5l15.6 11M19.8 6.5l-15.6 11M8.5 4.5 12 7l3.5-2.5M8.5 19.5 12 17l3.5 2.5M3.5 10 7 12l-3.5 2M20.5 10 17 12l3.5 2" strokeLinecap="round" strokeLinejoin="round" /></IconBase>; }
function StaffIcon(props) { return <IconBase {...props}><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6" strokeLinecap="round" strokeLinejoin="round" /></IconBase>; }
