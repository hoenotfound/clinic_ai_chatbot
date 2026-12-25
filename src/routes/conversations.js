const express = require("express");
const { randomUUID } = require("node:crypto");
const { verboseInboxMediaLogs, logInboxMediaSummary, trackInboxMediaResponse } = require("../utils/inboxMediaLogging");
const fs = require("node:fs/promises");
const os = require("node:os");
const { withInboxDatabaseTimeouts } = require("../db/inboxDatabaseScope");
const { withDatabaseActivitySource } = require("../utils/databaseActivityContext");
const { recordInboxFullList, recordInboxRevisionCheck,
  recordInboxRevisionFallback, recordSseLifecycle } = require("../utils/refreshWakeDiagnostics");
const { inboxPayloadEtag, matchesInboxPayloadEtag } = require("../utils/inboxConditionalResponse");
const { createInboxRevisionGuard } = require("../utils/inboxRevisionGuard");
const inboxRevisionGuard = createInboxRevisionGuard();
const { createSameRevisionSingleFlight } = require("../utils/inboxQuerySingleFlight");
const shareUnscopedInboxQuery = createSameRevisionSingleFlight();

function sameInboxPermissionScope(first, second) {
  if (first === null || second === null) return first === second;
  if (!Array.isArray(first) || !Array.isArray(second)) return false;
  if (first.length !== second.length) return false;
  const ids = new Set(first.map(Number));
  return ids.size === second.length && second.every(id => ids.has(Number(id)));
}

// One tiny read-only PostgreSQL call replaces the expensive full-list SQL
// only when WAL, authenticated staff scope and the previously served body
// are proven unchanged. Failure always falls back to the original query.
async function readInboxWal() {
  try {
    const result = await pool.query("SELECT pg_current_wal_lsn()::text AS wal_lsn");
    return result.rows[0]?.wal_lsn || null;
  } catch {
    return null;
  }
}
const multer = require("multer");
const { singleFileMultipartLimits } = require("../middleware/multipartLimits");
const { pipeline } = require("node:stream/promises");
const { CONVERSATION_ACCESS, canAccessContact, getAccessibleContactIds } = require("../utils/accessControl");
const { hasCapability } = require("../utils/permissions");
const contactsRepo = require("../db/contactsRepo");
const { listInboxPageIndex } = require("../db/inboxPageIndexRepo");
const { normalizeInboxPageFilters, inboxPageModel } = require("../services/inboxPaginationService");
const { pool } = require("../db/db");
const messagesRepo = require("../db/messagesRepo");
const pipelineRepo = require("../db/pipelineRepo");
const { recordStaffConfirmedBooking } = require("../services/staffBookingConfirmationService");
const staffReminderRecovery = require("../services/staffAppointmentReminderRecoveryService");
const {isProactiveAppointmentReminder} = require("../utils/staffAppointmentReminderText");
const leadAttributionRepo = require("../db/leadAttributionRepo");
const telegramImmediateAlertRepo = require("../db/telegramImmediateAlertRepo");
const conversationStore = require("../utils/conversationStore");
const realtimeEvents = require("../utils/realtimeEvents");
const whatsapp = require("../services/whatsappService");
const whatsappCustomerMutations = require("../services/whatsappCustomerMutationService");
const { sendSecondaryStaffText } = require("../services/whatsappSecondaryStaffDispatch");
const {eligibleSecondaryAiReplyContactIds,secondaryAutomationActivation}=require("../services/whatsappSecondaryAdsOnlyEligibility");
const {secondaryLegacyStaffCutoff}=require("../services/whatsappSecondaryLegacyStaffPolicy");
const {secondaryUsesPrimaryClinicContent}=require("../services/whatsappSenderActivationGate");
const { canForwardBetweenInboxContacts } = require("../utils/inboxForwardSenderPermission");
function secondaryManualApprovalAvailable(c) {
  return c.channel==="whatsapp" &&
    c.whatsapp_sender_key==="neutro_secondary" &&
    c.whatsapp_sender_state==="active" &&
    c.whatsapp_sender_coexistence_enabled===true &&
    c.mode==="ai" && c.needs_attention!==true &&
    c.whatsapp_opt_out_at==null &&
    process.env.WHATSAPP_SECONDARY_AI_REPLY_AUDIENCE==="all_contacts" &&
    process.env.WHATSAPP_SECONDARY_AUTOMATION_AUDIENCE==="all_contacts" &&
    process.env.WHATSAPP_SECONDARY_AI_SEND_ENABLED==="true" &&
    process.env.WHATSAPP_PAID_SECONDARY_AUTOMATION_MODE_ENABLED==="true" &&
    !!secondaryLegacyStaffCutoff(process.env) &&
    !!secondaryAutomationActivation(process.env) &&
    secondaryUsesPrimaryClinicContent(process.env);
}
const {secondaryAiIndicatorCandidate,readInboxSecondaryAiEligibility:readEligibleInboxRows}=
  require("../utils/inboxSecondaryAiIndicator");
function secondaryAiForContact(c, eligibleIds) {
  return secondaryAiIndicatorCandidate(c,process.env,secondaryUsesPrimaryClinicContent) &&
    eligibleIds.has(Number(c.contact_id));
}
function readInboxSecondaryAiEligibility(rows) {
  return readEligibleInboxRows(rows,{env:process.env,
    usesPrimaryClinicContent:secondaryUsesPrimaryClinicContent,
    readEligibility:eligibleSecondaryAiReplyContactIds});
}

const channelMessaging = require("../services/channelMessagingService");
const mediaStorage = require("../services/mediaStorageService");
const { tryDirectInboxVideo } = require("../services/inboxDirectR2VideoService");
const { prepareStoredInboxImage } = require("../services/inboxImagePreparationService");
const clinicImage = require("../services/whatsappSecondaryClinicImage");
const followUpVideoPreparation = require("../services/followUpVideoPreparationService");
const { convertToWhatsAppVoice } = require("../services/audioConvertService");
const { resolveAutomatedVoicePlayback } = require("../services/followUpVoicePlaybackService");
const { transcribeStaffAudio } = require("../services/transcriptionService");
const whatsappPolicy = require("../services/whatsappPolicyService");
const whatsappTemplate = require("../services/whatsappTemplateService");
const secondaryTemplate = require("../services/whatsappSecondaryTemplateService");
const whatsappTemplateMedia = require("../services/whatsappTemplateMediaService");
const whatsappTemplateBillingAdvisory = require("../services/whatsappTemplateBillingAdvisory");
const promotionalBlast = require("../services/promotionalBlastService");

const clinicConfig = require("../config/clinicConfig");
const { supportsSuspectedInboxAd, resolveSuspectedInboxAd } = require("../utils/suspectedInboxAd");
const aiReplyCancellation = require("../services/aiReplyCancellationService");
const { AI_HANDOFF_OWNER } = require("../services/aiHandoffService");
const { claimAiHandoffOwnership } = require("../services/staffOwnershipService");
const { sameStaffVideoOwner } = require("../utils/staffVideoOwnership");
const {
  hasPartialCaptionMarker,
  deliveryErrorForSend,
  publicDeliveryError,
} = require("../utils/socialDeliveryError");

const router = express.Router();
// All contact-specific routes share one server-side authorization boundary,
// including message history, attachments, template sends, retries and forward.
router.param("contactId", async (req,res,next,value) => {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    return res.status(400).json({ error:"Invalid contact id." });
  }
  try {
    const routeParts = String(req.path || "").split("/").filter(Boolean).slice(1);
    const freeWindowRead = req.method === "GET" && routeParts.length === 1 &&
      routeParts[0] === "whatsapp-template-free-window";
    const access = req[CONVERSATION_ACCESS];
    if (!(freeWindowRead && access?.user === req.user && access?.contactId === id) &&
        !await canAccessContact(req.user,id)) {
      return res.status(403).json({ error:"You cannot access this conversation." });
    }
    if (freeWindowRead) req[CONVERSATION_ACCESS] = { user: req.user, contactId: id };
    const sending = req.method === "POST" && (
      (routeParts.length === 1 &&
        ["messages","media","video","document","voice"].includes(routeParts[0])) ||
      (routeParts.length === 2 && routeParts[0] === "whatsapp-templates" &&
        routeParts[1] === "send") ||
      (routeParts.length === 3 && routeParts[0] === "messages" &&
        ["retry","forward"].includes(routeParts[2]))
    );
    if (sending && !hasCapability(req.user,"reply_to_assigned_leads")) {
      return res.status(403).json({ error:"You cannot reply to this conversation." });
    }
    next();
  } catch (err) { next(err); }
});
const STAFF_TRANSCRIPTION_TIMEOUT_MS = 15 * 1000;
const DEFAULT_MESSAGE_PAGE_SIZE = 50;
const MAX_INCREMENTAL_PAGE_SIZE = 100;
const SSE_HEARTBEAT_MS = 25 * 1000;
const SEND_REJECTED_ERROR =
  "WhatsApp did not accept this message. Check the reply window or connection and try again.";
const MAX_DELIVERY_STATUS_IDS = 500;
const WHATSAPP_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const WHATSAPP_IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png"]);
const MAX_INBOX_VIDEO_UPLOAD_BYTES = followUpVideoPreparation.MAX_FOLLOW_UP_VIDEO_UPLOAD_BYTES;
const INBOX_VIDEO_EXTENSIONS = new Set(["mp4"]);
const MAX_INBOX_DOCUMENT_BYTES = 16 * 1024 * 1024;
const INBOX_DOCUMENT_MIME_TYPES = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
]);
const INBOX_DOCUMENT_EXTENSIONS = new Set([
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "csv",
]);

function inboxDocumentExtension(filename) {
  const match = String(filename || "").toLowerCase().match(/\.([a-z0-9]+)$/);
  return match?.[1] || "";
}

function isAllowedInboxVideo(file) {
  const mimeType = String(file?.mimetype || "").toLowerCase();
  const extension = inboxDocumentExtension(file?.originalname);
  return (
    INBOX_VIDEO_EXTENSIONS.has(extension) &&
    (
      mimeType.startsWith("video/") ||
      mimeType === "" ||
      mimeType === "application/octet-stream"
    )
  );
}

function normalizedInboxVideoFilename(filename) {
  const safe = safeInboxFilename(filename, "video.mp4");
  return /\.mp4$/i.test(safe) ? safe : "video.mp4";
}

function isAllowedInboxDocument(file) {
  const mimeType = String(file?.mimetype || "").toLowerCase();
  const extension = inboxDocumentExtension(file?.originalname);
  return (
    INBOX_DOCUMENT_MIME_TYPES.has(mimeType) ||
    ((mimeType === "" || mimeType === "application/octet-stream") &&
      INBOX_DOCUMENT_EXTENSIONS.has(extension))
  );
}

function normalizedInboxDocumentMimeType(file) {
  const raw = String(file?.mimetype || "").toLowerCase();
  if (raw && raw !== "application/octet-stream") return raw;
  const extension = inboxDocumentExtension(file?.originalname);
  const mimeByExtension = {
    pdf: "application/pdf",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ppt: "application/vnd.ms-powerpoint",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    txt: "text/plain",
    csv: "text/csv",
  };
  return mimeByExtension[extension] || raw || "application/octet-stream";
}

function safeInboxFilename(filename, fallback = "document") {
  const cleaned = String(filename || "")
    .replace(/[\\/\u0000-\u001f\u007f]/g, "_")
    .trim()
    .slice(0, 240);
  return cleaned || fallback;
}

function isInboxDocumentMimeType(mimeType) {
  const type = String(mimeType || "").toLowerCase();
  return Boolean(
    type &&
    !type.startsWith("image/") &&
    !type.startsWith("audio/") &&
    !type.startsWith("video/")
  );
}

function documentFilenameForMimeType(mimeType) {
  const type = String(mimeType || "").toLowerCase();
  const extensions = {
    "application/pdf": "pdf",
    "application/msword": "doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/vnd.ms-excel": "xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "application/vnd.ms-powerpoint": "ppt",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
    "text/plain": "txt",
    "text/csv": "csv",
  };
  return `document.${extensions[type] || "bin"}`;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: singleFileMultipartLimits(16 * 1024 * 1024),
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith("image/")) {
      return cb(new Error("Only image files are allowed."));
    }
    cb(null, true);
  },
});

const voiceUpload = multer({
  storage: multer.memoryStorage(),
  limits: singleFileMultipartLimits(16 * 1024 * 1024),
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith("audio/")) {
      return cb(new Error("Only audio recordings are allowed."));
    }
    cb(null, true);
  },
});

const inboxVideoUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, os.tmpdir()),
    filename: (req, file, cb) => {
      const extension = inboxDocumentExtension(file?.originalname);
      cb(
        null,
        `inbox-video-${process.pid}-${randomUUID()}.${INBOX_VIDEO_EXTENSIONS.has(extension) ? extension : "mp4"}`
      );
    },
  }),
  limits: singleFileMultipartLimits(MAX_INBOX_VIDEO_UPLOAD_BYTES),
  fileFilter: (req, file, cb) => {
    if (!isAllowedInboxVideo(file)) {
      return cb(new Error("Please choose an MP4 video. H.264 video with AAC audio is required."));
    }
    cb(null, true);
  },
});

const templateMediaUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, os.tmpdir()),
    filename: (req, file, cb) => cb(null, `whatsapp-template-${process.pid}-${randomUUID()}.upload`),
  }),
  // Normal template sends use six fields; a reviewed promotional blast adds
  // both the campaign key and one-shot reservation token (eight total).
  // Leave room for two optional fields without lifting the single-file limit.
  limits: singleFileMultipartLimits(16 * 1024 * 1024),
}).single("media");

function handleTemplateMediaUpload(req, res, next) {
  if (!req.is("multipart/form-data")) return next();
  templateMediaUpload(req, res, (err) => {
    if (!err) return next();
    return res.status(400).json({
      code: "invalid_template_media_upload",
      error: err.code === "LIMIT_FILE_SIZE"
        ? "WhatsApp template video must be at most 16MB (images at most 5MB)."
        : err.code === "LIMIT_FIELD_COUNT"
          ? "The template form has too many fields. Refresh the page and try again."
          : "Could not upload template media. Choose one JPEG, PNG or H.264 MP4 file.",
    });
  });
}

const inboxDocumentUpload = multer({
  storage: multer.memoryStorage(),
  limits: singleFileMultipartLimits(MAX_INBOX_DOCUMENT_BYTES),
  fileFilter: (req, file, cb) => {
    if (!isAllowedInboxDocument(file)) {
      return cb(new Error("Unsupported document type. Please use PDF, Word, Excel, PowerPoint, TXT, or CSV."));
    }
    cb(null, true);
  },
});

function inboxMediaTimings(req = null) {
  const suppliedId = String(req?.headers?.["x-inbox-request-id"] || "");
  return { requestId: /^[A-Za-z0-9_-]{1,80}$/.test(suppliedId) ? suppliedId : randomUUID(), startedAtMs: Date.now() };
}

async function timedMediaStage(timings, stage, work, database = false) {
  const startedAt = performance.now();
  if (verboseInboxMediaLogs()) console.info("[Inbox media stage]", JSON.stringify({ requestId: timings.requestId, stage, status: "started" }));
  try {
    return await (database ? withInboxDatabaseTimeouts(work, timings) : work());
  } catch (err) {
    timings.failedStage = stage;
    throw err;
  } finally {
    timings[stage] = Math.round(performance.now() - startedAt);
    if (verboseInboxMediaLogs()) console.info("[Inbox media stage]", JSON.stringify({ requestId: timings.requestId, stage, status: "finished", elapsedMs: timings[stage] }));
  }
}

// A successful provider send is not proof of delivery, but it *is* the first
// point at which a routine Staff-owned or resolved-delivery attention flag may
// be safely reconciled. Run after the provider ID is persisted; never let an
// Inbox cleanup failure turn an already accepted send into an HTTP 500.
// Pending clinical, booking and unresolved-media tasks are guarded in SQL.
async function reconcileAcceptedStaffReplyAttention(contactId) {
  try {
    return await contactsRepo.clearDeliveryAttentionIfNoFailedMessages(contactId);
  } catch (error) {
    console.error("Failed to reconcile accepted staff-reply attention:", {
      contactId, error,
    });
    return null;
  }
}

async function finishInboxMediaSend(saved, sendResult, contact, username, timings) {
  const errorText = deliveryErrorForSend(sendResult, sendResult.error || rejectedErrorFor(contact));
  timings.contactId = contact.id;
  timings.channel = contact.channel || "whatsapp";
  timings.outcome = sendResult.success ? "accepted" : sendResult.unknown === true || sendResult.ambiguous === true ? "unknown" : "failed";
  let finalMessage = null;
  await timedMediaStage(timings, "outcomeSaveMs", async () => {
    for (let attempt = 1; attempt <= 2 && !finalMessage; attempt += 1) {
      try {
        finalMessage = await withInboxDatabaseTimeouts(
          () => persistSendOutcome(saved, sendResult, errorText, contact.channel || "whatsapp"), timings
        );
      } catch (err) {
        console.error(`[Inbox image] failed to persist provider outcome for message ${saved.id} (attempt ${attempt}/2):`, err);
      }
    }
  });
  if (!finalMessage) {
    timings.persistenceIssue = true;
    const unknown = sendResult.unknown === true || sendResult.ambiguous === true;
    finalMessage = { ...saved, whatsapp_message_id: sendResult.wamid || saved.whatsapp_message_id || null,
      delivery_status: unknown ? "unknown" : sendResult.success ? "pending" : "failed", delivery_error: errorText };
    await flagInboxMediaAttention(contact.id,
      "Provider send completed, but its delivery state could not be fully persisted. Please verify this conversation before retrying.", timings, saved.id);
  }
  if (sendResult.success) {
    await reconcileAcceptedStaffReplyAttention(contact.id);
    await timedMediaStage(timings, "pipelineMs", () => markLeadContacted(contact.id, username, sendResult), true);
  } else {
    await flagInboxMediaAttention(contact.id,
      `${sendResult.unknown === true || sendResult.ambiguous === true ? "Delivery unconfirmed" : "Delivery failed"}: ${publicDeliveryError(errorText, saved.media_mime_type)}`, timings, saved.id);
  }
  return finalMessage;
}

async function flagInboxMediaAttention(contactId, reason, timings, failedMessageId = null) {
  try {
    await withInboxDatabaseTimeouts(() => contactsRepo.setDeliveryAttention(contactId, reason, failedMessageId), timings);
  } catch (err) {
    console.error(`[Inbox image] failed to flag attention for contact ${contactId}:`, err);
  }
}

async function attachInboxMedia(contactId, saved, key, mimeType, timings) {
  let updated = null;
  await timedMediaStage(timings, "mediaAttachMs", async () => {
    for (let attempt = 1; attempt <= 2 && !updated; attempt += 1) {
      try {
        updated = await withInboxDatabaseTimeouts(
          () => conversationStore.attachStoredMediaForContact(contactId, saved.id, key, mimeType), timings
        );
      } catch (err) {
        console.error(`[Inbox image] failed to attach media for message ${saved.id} (attempt ${attempt}/2):`, err);
      }
    }
  });
  return updated;
}

async function resolveWithin(promise, timeoutMs, fallbackValue) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve(promise).catch(() => fallbackValue),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(fallbackValue), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function parsePositiveInt(value) {
  if (value == null || value === "") return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= items.length) return;
        results[index] = await worker(items[index], index);
      }
    })
  );

  return results;
}

async function resolveReplyTarget(contact, rawMessageId, res) {
  if (rawMessageId == null || rawMessageId === "") {
    return { ok: true, target: null };
  }

  const messageId = parsePositiveInt(rawMessageId);
  if (!messageId) {
    res.status(400).json({ error: "Invalid reply message id." });
    return { ok: false, target: null };
  }

  if ((contact.channel || "whatsapp") !== "whatsapp") {
    res.status(400).json({
      error: "Quoted replies are currently available for WhatsApp conversations only.",
    });
    return { ok: false, target: null };
  }

  const target = await messagesRepo.getMessageForReplyContext(contact.id, messageId);
  if (!target) {
    res.status(404).json({ error: "The message you are replying to could not be found." });
    return { ok: false, target: null };
  }
  if (!target.whatsapp_message_id) {
    res.status(409).json({ error: "That message is not available to quote on WhatsApp yet." });
    return { ok: false, target: null };
  }

  const targetDeliveryStatus = String(target.delivery_status || "").toLowerCase();
  if (
    target.role !== "user" &&
    ["failed", "unknown"].includes(targetDeliveryStatus)
  ) {
    res.status(409).json({
      error:
        "That outbound message was not confirmed delivered, so it cannot be used as a WhatsApp quote.",
    });
    return { ok: false, target: null };
  }

  return { ok: true, target };
}

function normalizeSingleByteRange(value) {
  if (!value) return { valid: true, range: null };

  const range = String(value).trim();
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) {
    return { valid: false, range: null };
  }

  const start = match[1] ? Number(match[1]) : null;
  const end = match[2] ? Number(match[2]) : null;
  if (
    (start !== null && (!Number.isSafeInteger(start) || start < 0)) ||
    (end !== null && (!Number.isSafeInteger(end) || end < 0)) ||
    (start !== null && end !== null && end < start) ||
    (start === null && end === 0)
  ) {
    return { valid: false, range: null };
  }

  return { valid: true, range };
}

function publishDeliveryStatus(message) {
  if (!message) return;
  realtimeEvents.publish("conversation_changed", {
    contactId: message.contact_id,
    messageId: message.id,
    whatsappMessageId: message.whatsapp_message_id,
    deliveryStatus: message.delivery_status,
    deliveryError: message.delivery_error,
    reason: "delivery_status",
  });
}

function rejectedErrorFor(contact) {
  return channelMessaging.rejectedError(contact?.channel || "whatsapp");
}


async function requireFreeformPolicy(contact, res, purpose = "service") {
  try {
    const policy = await whatsappPolicy.checkFreeformAllowed(contact, new Date(), {
      purpose,
    });
    if (policy.allowed) return true;

    res.status(403).json({
      error: policy.message,
      code: policy.code,
      policyBlocked: true,
    });
    return false;
  } catch (err) {
    const label = channelMessaging.labelForChannel(contact?.channel || "whatsapp");
    console.error(`Failed to pre-check ${label} messaging policy:`, err);
    res.status(503).json({
      error: `${label} messaging status could not be verified. Please try again shortly.`,
      code: "policy_state_unavailable",
      policyBlocked: true,
    });
    return false;
  }
}

async function prepareStaffSend(contact, username) {
  // Cancel immediately from the route snapshot, then refresh ownership before
  // making any durable Staff Assist decision. The route-level contact can be
  // stale after policy checks or media preparation.
  aiReplyCancellation.cancelForContact(contact);

  let preparedContact = await contactsRepo.getContactById(contact.id);
  if (!preparedContact) {
    throw new Error("Contact disappeared before the staff send could be prepared.");
  }
  aiReplyCancellation.cancelForContact(preparedContact);

  if (
    preparedContact.mode === "human" &&
    preparedContact.takeover_by === AI_HANDOFF_OWNER
  ) {
    const claimed = await claimAiHandoffOwnership(
      preparedContact.id,
      username
    );
    if (claimed) {
      // Ownership claims return contacts.* without the joined sender identity.
      // Refresh through the verified contact lookup before any staff send.
      preparedContact = await contactsRepo.getContactById(claimed.id);
      if (!preparedContact) {
        throw new Error("Contact disappeared after claiming the AI handoff.");
      }
    } else {
      // Ownership may have changed while the claim was waiting on its DB lock.
      // Re-read once and only fail if the synthetic handoff still exists.
      const latest = await contactsRepo.getContactById(preparedContact.id);
      if (
        latest?.mode === "human" &&
        latest?.takeover_by === AI_HANDOFF_OWNER
      ) {
        throw new Error("AI handoff ownership could not be claimed safely.");
      }
      if (!latest) {
        throw new Error("Contact disappeared while claiming the AI handoff.");
      }
      preparedContact = latest;
    }
  }

  return preparedContact;
}

async function finalizeStaffSendState(contactId, username) {
  let latest = await contactsRepo.getContactById(contactId);
  if (!latest) return null;

  // Catch a synthetic handoff that began after prepareStaffSend() but before
  // the staff-authored row was persisted.
  if (
    latest.mode === "human" &&
    latest.takeover_by === AI_HANDOFF_OWNER
  ) {
    const claimed = await claimAiHandoffOwnership(latest.id, username);
    if (claimed) {
      // A claimed handoff is a bare UPDATE row, not a verified sender.
      latest = await contactsRepo.getContactById(contactId);
      if (!latest) {
        throw new Error("Contact disappeared after finalizing the AI handoff.");
      }
    } else {
      latest = await contactsRepo.getContactById(contactId);
      if (!latest) return null;
    }
  }

  if (!latest.needs_attention && !latest.is_unread) return latest;

  const cleared = await contactsRepo.clearStaffAssistStateIfUnchanged(latest);
  if (cleared) {
    // UPDATE RETURNING contacts.* strips sender-joined fields for every media
    // and forwarding route that relies on this helper. Never return it to
    // delivery code without reloading its verified sender identity.
    const refreshed = await contactsRepo.getContactById(contactId);
    if (!refreshed) {
      throw new Error("Contact disappeared after clearing Staff Assist state.");
    }
    return refreshed;
  }

  // A newer inbound message, safety handoff, or attention reason won the race.
  // Return the current state without clearing it.
  return await contactsRepo.getContactById(contactId) || latest;
}

async function persistSendOutcome(
  savedMessage,
  sendResult,
  errorText = SEND_REJECTED_ERROR,
  channel = "whatsapp"
) {
  let updated = null;
  if (sendResult.wamid) {
    updated = await messagesRepo.setWhatsappMessageId(savedMessage.id, sendResult.wamid, {
      preserveVerifiedSecondaryReceipt: sendResult.secondarySender === true,
    });
  } else if (sendResult.externalMessageId && channel !== "whatsapp") {
    updated = await messagesRepo.setSocialProviderMessageId(
      savedMessage.id,
      `${channel}:${sendResult.externalMessageId}`,
      null
    );
  } else if (sendResult.unknown === true) {
    updated = await messagesRepo.setDeliveryStatusById(savedMessage.id, "unknown", errorText);
  } else if (!sendResult.success) {
    updated = await messagesRepo.setDeliveryStatusById(savedMessage.id, "failed", errorText);
  } else {
    // Facebook/Instagram accepted sends intentionally have no WhatsApp WAMID.
    // Keep their delivery state neutral instead of entering WhatsApp's async
    // sent/delivered/read status pipeline.
    updated = await messagesRepo.setDeliveryStatusById(savedMessage.id, null, null);
  }
  publishDeliveryStatus(updated);
  return updated || savedMessage;
}

async function markLeadContacted(contactId, actor, sendResult) {
  if (!sendResult?.success) return;
  try {
    await pipelineRepo.markContactedForContact(contactId, actor);
  } catch (err) {
    // A pipeline update must never change the result of a successful send.
    console.error(`Failed to mark lead ${contactId} as contacted:`, err);
  }
}

function socialProviderSendOptions(message, contact, options = {}) {
  const recorder = messagesRepo.socialProviderAliasRecorder(
    message?.id,
    contact?.channel
  );
  // This adapter is invoked only from authenticated staff Inbox routes.
  const withCurrentMessage = { ...options, currentMessageId: message?.id, staffMedia: true };
  // A staff video can take seconds to upload. Re-check the *persisted* owner
  // before caption, after upload, and again before a URL fallback. This also
  // covers saved video Retry and Forward through the common staff adapter.
  if (["facebook", "instagram"].includes(contact?.channel) &&
      String(message?.media_mime_type || "").toLowerCase().startsWith("video/")) {
    const priorCheck = withCurrentMessage.preSendCheck;
    withCurrentMessage.preSendCheck = async () => {
      try {
        const latest = await contactsRepo.getContactById(contact.id);
        if (!sameStaffVideoOwner(contact, latest)) return false;
        return typeof priorCheck !== "function" || await priorCheck() === true;
      } catch (error) {
        console.warn("[Staff video] Could not confirm conversation ownership before send:", error?.message);
        return false;
      }
    };
  }
  return recorder
    ? { ...withCurrentMessage, onProviderMessageId: recorder }
    : withCurrentMessage;
}

async function sendStoredMessage(contact, message, options = {}) {
  const mimeType = String(message.media_mime_type || "").toLowerCase();
  const channel = contact.channel || "whatsapp";
  const skipCaption = hasPartialCaptionMarker(message.delivery_error);
  if (message.reply_to_provider_message_id) {
    options = {
      ...options,
      replyToProviderMessageId: message.reply_to_provider_message_id,
    };
  }

  const storedSticker =
    mimeType === "image/webp" &&
    /(?:sent a sticker|forwarded sticker|sticker sent from)/i.test(
      String(message.content || "")
    );

  if (mimeType.startsWith("video/") && message.media_key) {
    return channelMessaging.sendVideoByStoredKey(
      contact,
      message.media_key,
      skipCaption ? undefined : (message.content || undefined),
      message.media_filename || null,
      socialProviderSendOptions(message, contact, {
        ...options,
        skipCaption,
        videoMimeType: mimeType,
      })
    );
  }

  if (
    message.media_key &&
    mimeType &&
    !mimeType.startsWith("image/") &&
    !mimeType.startsWith("audio/") &&
    !mimeType.startsWith("video/")
  ) {
    const storedBuffer = await mediaStorage.downloadMedia(message.media_key, {
      maxBytes: MAX_INBOX_DOCUMENT_BYTES,
    });
    return channelMessaging.sendDocumentBuffer(
      contact,
      storedBuffer,
      mimeType,
      message.media_filename || documentFilenameForMimeType(mimeType),
      skipCaption ? undefined : (message.content || undefined),
      socialProviderSendOptions(message, contact, { ...options, skipCaption })
    );
  }

  // Normal stored images can stay entirely inside R2. Create a disposable
  // provider-facing copy and let Meta fetch it instead of downloading the
  // permanent object into Render and uploading those bytes again.
  if (
    mimeType.startsWith("image/") &&
    !storedSticker &&
    message.media_key
  ) {
    try {
      const temporaryMedia = await mediaStorage.copyStoredMediaToTemporary(
        message.media_key,
        mimeType,
        {
          contactId: contact.id,
          expiresSeconds: 10 * 60,
        }
      );
      mediaStorage.scheduleTemporaryMediaDelete(temporaryMedia.key);
      return await channelMessaging.sendImageByUrl(
        contact,
        temporaryMedia.url,
        skipCaption ? undefined : (message.content || undefined),
        socialProviderSendOptions(message, contact, { ...options, skipCaption })
      );
    } catch (copyErr) {
      console.warn(
        `[Inbox stored image] R2 provider-copy fast path failed for contact ${contact.id}; falling back to buffered send:`,
        copyErr
      );
      const storedBuffer = await mediaStorage.downloadMedia(message.media_key);
      return channelMessaging.sendImageBuffer(
        contact,
        storedBuffer,
        mimeType,
        skipCaption ? undefined : (message.content || undefined),
        "image",
        socialProviderSendOptions(message, contact, { ...options, skipCaption })
      );
    }
  }

  // Voice notes and stickers need provider-specific upload semantics, so only
  // those uncommon stored media types are materialized into Render memory.
  if (
    message.media_key &&
    !message.media_base64 &&
    (mimeType.startsWith("audio/") || storedSticker)
  ) {
    const storedBuffer = await mediaStorage.downloadMedia(message.media_key);
    message = {
      ...message,
      media_base64: storedBuffer.toString("base64"),
    };
  }

  if (mimeType.startsWith("audio/") && message.media_base64) {
    const storedBuffer = Buffer.from(message.media_base64, "base64");
    if (channel === "whatsapp") {
      const converted = await convertToWhatsAppVoice(storedBuffer, mimeType);
      if (!converted) {
        return { success: false, wamid: null, error: "The saved voice recording could not be processed." };
      }
      return channelMessaging.sendAudioBuffer(
        contact,
        converted.whatsapp.buffer,
        converted.whatsapp.mimeType,
        converted.whatsapp.filename,
        socialProviderSendOptions(message, contact, options)
      );
    }
    return channelMessaging.sendAudioBuffer(
      contact,
      storedBuffer,
      mimeType,
      "voice.mp3",
      socialProviderSendOptions(message, contact, options)
    );
  }

  if (storedSticker && message.media_base64 && channel === "whatsapp") {
    return channelMessaging.sendStickerBuffer(
      contact,
      Buffer.from(message.media_base64, "base64"),
      mimeType,
      "sticker.webp",
      socialProviderSendOptions(message, contact, options)
    );
  }

  if (mimeType.startsWith("image/") && message.media_base64) {
    return channelMessaging.sendImageBuffer(
      contact,
      Buffer.from(message.media_base64, "base64"),
      mimeType,
      skipCaption ? undefined : (message.content || undefined),
      "image",
      socialProviderSendOptions(message, contact, { ...options, skipCaption })
    );
  }

  if (message.media_url) {
    // Clinic Settings media is stored behind a private, relative preview path.
    // Forwarded images on the verified secondary number must use its own
    // media-upload transport, never hand that private preview path to Meta.
    const secondaryClinicForward =
      options.staffForward === true &&
      channel === "whatsapp" &&
      contact.whatsapp_sender_id != null &&
      contact.whatsapp_sender_key === "neutro_secondary" &&
      clinicImage.storedClinicImageRef(message.media_url);
    if (secondaryClinicForward) {
      let ownedImage;
      try {
        ownedImage = await clinicImage.loadOwnedClinicImage(message.media_url);
      } catch {
        // No patient media, private URLs or database details in logs.
        console.warn("[Inbox forward] Stored secondary clinic image could not be verified.");
      }
      if (!ownedImage) {
        return {
          success: false, wamid: null, retryable: false, policyBlocked: true,
          code: "secondary_forward_private_image_unavailable",
          error: "The stored clinic image could not be verified. No message was sent.",
        };
      }
      // The normal secondary dispatcher must still prove the persisted
      // is_forwarded row, staff-forward permission, sender binding, service
      // window and billing reservation before using Meta's secondary token.
      return channelMessaging.sendImageBuffer(
        contact,
        ownedImage.buffer,
        ownedImage.mimeType,
        skipCaption ? undefined : (message.content || undefined),
        ownedImage.filename,
        socialProviderSendOptions(message, contact, { ...options, skipCaption })
      );
    }
    return channelMessaging.sendImageByUrl(
      contact,
      message.media_url,
      skipCaption ? undefined : (message.content || undefined),
      socialProviderSendOptions(message, contact, { ...options, skipCaption })
    );
  }

  if (message.content?.trim()) {
    return channelMessaging.sendText(
      contact,
      message.content.trim(),
      socialProviderSendOptions(message, contact, options)
    );
  }

  return { success: false, wamid: null, error: "This message has no retryable content." };
}

// Aggregate diagnostics only: no patient names, phone numbers, tokens, URLs or message text.
function sendMeasuredInboxJson(res, payload, startedAt, kind) {
  const serialized = JSON.stringify(payload);
  const durationMs = Math.round(Number(process.hrtime.bigint() - startedAt) / 1e6);
  const responseBytes = Buffer.byteLength(serialized, "utf8");
  res.set("Server-Timing", `inbox-${kind};dur=${durationMs}`);
  if (kind === "list") {
    // Always compute the payload after CURRENT staff permissions are checked.
    // Do not store patient snapshots on the server or in browser disk caches.
    const etag = inboxPayloadEtag(serialized);
    res.set("Cache-Control", "private, no-store");
    res.set("ETag", etag);
    if (res.locals?.inboxWalProof) {
      const { wal, permittedIds } = res.locals.inboxWalProof;
      const proof = inboxRevisionGuard.makeProof({
        etag, wal, permittedIds, user: res.req?.user,
      });
      if (proof) res.set("X-Inbox-Revision-Proof", proof);
    }
    if (matchesInboxPayloadEtag(res.req?.get("If-None-Match"), etag)) {
      res.status(304).end();
      return;
    }
  }
  res.type("json").send(serialized);
  if (durationMs >= 750 || responseBytes >= 250000) {
    console.info("[Inbox response metrics]", {
      kind, durationMs, responseBytes,
      rows: Array.isArray(payload) ? payload.length : (payload ? 1 : 0),
    });
  }
}

router.get("/", async (req, res) => {
  if (req.query.paged === "true") return handleInboxPage(req,res);
  const startedAt = process.hrtime.bigint();
  recordInboxFullList(req.get("X-Inbox-Refresh-Reason"));
  try {
    // WAL is read BEFORE the full list so a concurrent write can never be
    // accidentally covered by the next fast-path proof. On a preflight 304,
    // recheck permissions and WAL after the access check to narrow the race.
    const wal = await readInboxWal();
    const clientEtag = req.get("If-None-Match");
    const clientProof = req.get("X-Inbox-Revision-Proof");
    // Fixed-label reasons tell us whether full SQL followed a missing browser
    // validator, unavailable WAL, stale proof or a write during verification.
    // The existing authorization and fail-closed fast path are unchanged.
    let scopedAccess;
    let fallbackReason = !wal ? "wal_unavailable"
      : !clientEtag ? "missing_etag"
        : !clientProof ? "missing_proof" : "proof_mismatch_or_wal_changed";
    if (wal && clientEtag && clientProof) {
      const currentAccess = await getAccessibleContactIds(req.user);
      scopedAccess = currentAccess;
      const proofMatches = inboxRevisionGuard.matchesProof(clientProof, {
        etag: clientEtag, wal, permittedIds: currentAccess, user: req.user,
      });
      if (proofMatches && (await readInboxWal()) === wal) {
        res.set("Cache-Control", "private, no-store");
        res.set("ETag", clientEtag);
        res.set("X-Inbox-Revision-Check", "fast");
        res.set("Server-Timing",
          `inbox-wal-check;dur=${Math.round(Number(process.hrtime.bigint() - startedAt) / 1e6)}`);
        recordInboxRevisionCheck("skipped_full_query");
        res.status(304).end();
        return;
      }
      if (proofMatches) fallbackReason = "wal_changed_during_check";
    }
    recordInboxRevisionFallback(fallbackReason);
    recordInboxRevisionCheck(wal ? "full_query" : "wal_unavailable");
    if (scopedAccess === undefined) {
      scopedAccess = await getAccessibleContactIds(req.user);
    }
    // Read only currently permitted contacts from Neon; permissions are
    // rechecked afterwards so reassignment during the query cannot disclose
    // an old or newly forbidden conversation.
    const loadScoped = access => withDatabaseActivitySource(
      "Inbox full conversation list",
      () => contactsRepo.listConversations({ accessibleContactIds: access }));
    let conversations = scopedAccess === null
      ? await shareUnscopedInboxQuery(wal, () => loadScoped(null))
      : await loadScoped(scopedAccess);
    let permittedIds = await getAccessibleContactIds(req.user);
    // Assignments can change mid-query. Repeat the scoped read once if so,
    // then apply the final current permission filter regardless.
    if (!sameInboxPermissionScope(scopedAccess, permittedIds)) {
      conversations = await loadScoped(permittedIds);
      permittedIds = await getAccessibleContactIds(req.user);
    }
    if (wal) res.locals.inboxWalProof = { wal, permittedIds };
    const allowedSet = permittedIds === null ? null : new Set(permittedIds.map(Number));
    const eligibleIds=await withDatabaseActivitySource("Inbox secondary eligibility",
      () => readInboxSecondaryAiEligibility(conversations.filter(c=>
        allowedSet===null || allowedSet.has(Number(c.contact_id)))));
    const mapped = conversations.filter((c) =>
      allowedSet === null || allowedSet.has(Number(c.contact_id))).map(c => {
      const secondary = c.channel === "whatsapp" &&
        c.whatsapp_sender_id != null &&
        Boolean(c.whatsapp_sender_phone_number_id) &&
        String(c.whatsapp_sender_phone_number_id) !==
          String(process.env.WHATSAPP_PHONE_NUMBER_ID || "");
      return {
        ...c,
        whatsapp_is_secondary: secondary,
        whatsapp_secondary_connection_state: secondary
          ? (c.whatsapp_sender_state === "active" && c.whatsapp_sender_coexistence_enabled === true
            ? "connected" : "suspended") : null,
        whatsapp_secondary_ai_enabled: secondary && secondaryAiForContact(c,eligibleIds),
        whatsapp_secondary_manual_ai_can_enable: secondary && secondaryManualApprovalAvailable(c),
      };
    });
    sendMeasuredInboxJson(res, mapped, startedAt, "list");
  } catch (err) {
    console.error("Failed to list conversations:", err);
    res.status(500).json({ error: "Something went wrong loading conversations." });
  }
});

// Paginated staff Inbox. The index remains entirely inside the server: only
// the selected page of full conversation rows crosses Neon -> Render -> browser.
// Search/status counts are calculated across all staff-accessible contacts.
async function handleInboxPage(req,res) {
  const startedAt=process.hrtime.bigint();
  try {
    const filters=normalizeInboxPageFilters(req.query);
    const offset=Number(req.query.offset ?? 0);
    const limit=Number(req.query.limit ?? 100);
    if (!Number.isSafeInteger(offset) || offset<0 || offset>100000 ||
        !Number.isSafeInteger(limit) || limit<1 || limit>100) {
      return res.status(400).json({error:"Invalid Inbox page."});
    }
    const load=async(access)=>{
      const index=await withDatabaseActivitySource("Inbox page index",
        ()=>listInboxPageIndex({accessibleContactIds:access,query:filters.query}));
      // Portal sender labels and social profile fallbacks are presentation-only.
      const current=index.map(row=>contactsRepo.presentPortalContact(row));
      const model=inboxPageModel(current,filters,{
        offset,limit,username:req.user?.username || "",
        canViewAll:hasCapability(req.user,"view_all_leads"),
      });
      const rows=model.ids.length ? await withDatabaseActivitySource(
        "Inbox page hydration",()=>contactsRepo.listConversations({
          contactIds:model.ids,accessibleContactIds:access,
        })) : [];
      const byId=new Map(rows.map(row=>[Number(row.contact_id),row]));
      const ordered=model.ids.map(id=>byId.get(id)).filter(Boolean);
      const eligibleIds=await withDatabaseActivitySource("Inbox page secondary eligibility",
        ()=>readInboxSecondaryAiEligibility(ordered));
      const items=ordered.map(row=>{
        const secondary=row.channel==="whatsapp" &&
          row.whatsapp_sender_id!=null &&
          Boolean(row.whatsapp_sender_phone_number_id) &&
          String(row.whatsapp_sender_phone_number_id)!==
            String(process.env.WHATSAPP_PHONE_NUMBER_ID||"");
        return {...row,
          whatsapp_is_secondary:secondary,
          whatsapp_secondary_connection_state:secondary
            ? (row.whatsapp_sender_state==="active" && row.whatsapp_sender_coexistence_enabled===true
              ? "connected" : "suspended") : null,
          whatsapp_secondary_ai_enabled:secondary && secondaryAiForContact(row,eligibleIds),
          whatsapp_secondary_manual_ai_can_enable:secondary && secondaryManualApprovalAvailable(row),
        };
      });
      return {...model,items,ids:undefined};
    };
    let access=await getAccessibleContactIds(req.user);
    let result=await load(access);
    let current=await getAccessibleContactIds(req.user);
    if (!sameInboxPermissionScope(access,current)) {
      // Recheck and redo under the new assignment before responding.
      access=current;
      result=await load(access);
      current=await getAccessibleContactIds(req.user);
      if (!sameInboxPermissionScope(access,current)) {
        return res.status(409).json({error:"Inbox permissions changed. Refresh the list."});
      }
    }
    res.set("Cache-Control","private, no-store");
    sendMeasuredInboxJson(res,result,startedAt,"page");
  } catch(err) {
    console.error("Failed to load paginated Inbox:",err);
    res.status(500).json({error:"Something went wrong loading conversations."});
  }
}
router.get("/page",handleInboxPage);

// Search the complete customer directory, including archived contact-only
// Coexistence imports, with a bounded result set and CURRENT staff ownership.
// This endpoint returns only safe contact summaries, never messages or media.
router.get("/directory-search", async (req, res) => {
  const startedAt = process.hrtime.bigint();
  try {
    const query = String(req.query.q || "").trim();
    if (query.length < 2) return res.json([]);
    const access = await getAccessibleContactIds(req.user);
    const matches = await contactsRepo.searchConversationDirectory({
      term: query, accessibleContactIds: access, limit: 40,
    });
    sendMeasuredInboxJson(res, matches, startedAt, "directory-search");
  } catch (err) {
    console.error("Failed to search Inbox contact directory:", err);
    res.status(500).json({ error: "Something went wrong searching contacts." });
  }
});

// Single-contact refresh keeps active Inbox SSE updates from re-downloading
// every conversation. The shared contactId middleware checks staff access.
router.get("/:contactId/summary", async (req, res) => {
  const startedAt = process.hrtime.bigint();
  try {
    const contactId = parsePositiveInt(req.params.contactId);
    if (!contactId) return res.status(400).json({ error: "Invalid contact id." });
    const rows = await withDatabaseActivitySource("Inbox contact summary",
      () => contactsRepo.listConversations({
        contactId, includeEmptyCoexistenceContacts: req.query.includeArchived === "true",
      }));
    if (!rows.length) return res.status(404).json({ error: "Conversation not in active Inbox." });
    const c = rows[0];
    const eligibleIds=await withDatabaseActivitySource("Inbox secondary eligibility",
      ()=>readInboxSecondaryAiEligibility([c]));
    const secondary = c.channel === "whatsapp" &&
      c.whatsapp_sender_id != null &&
      Boolean(c.whatsapp_sender_phone_number_id) &&
      String(c.whatsapp_sender_phone_number_id) !==
        String(process.env.WHATSAPP_PHONE_NUMBER_ID || "");
    sendMeasuredInboxJson(res, {
      ...c,
      whatsapp_is_secondary: secondary,
      whatsapp_secondary_connection_state: secondary
        ? (c.whatsapp_sender_state === "active" && c.whatsapp_sender_coexistence_enabled === true
          ? "connected" : "suspended") : null,
      whatsapp_secondary_ai_enabled: secondary && secondaryAiForContact(c,eligibleIds),
      whatsapp_secondary_manual_ai_can_enable: secondary && secondaryManualApprovalAvailable(c),
    }, startedAt, "summary");
  } catch (err) {
    console.error("Failed to load Inbox conversation summary:", err);
    res.status(500).json({ error: "Something went wrong loading conversation summary." });
  }
});

router.get("/:contactId/attribution", async (req, res) => {
  try {
    const contactId = parsePositiveInt(req.params.contactId);
    if (!contactId) return res.status(400).json({ error: "Invalid contact id." });

    const context = await leadAttributionRepo.getForContactCurrentLead(contactId, {
      includeInboxOpening: supportsSuspectedInboxAd(clinicConfig),
    });
    if (!context) return res.json({ lead: null, attribution: null });

    res.json({
      lead: {
        id: context.lead_id,
        contactId: context.contact_id,
        temperature: context.temperature || null,
        treatmentInterest: context.treatment_interest || null,
        appointmentStatus: context.appointment_status || null,
        estimatedValue: context.estimated_value == null ? null : Number(context.estimated_value),
        ownerUsername: context.owner_username || null,
        branchName: context.branch_name || null,
        stageName: context.stage_name || null,
        stageType: context.stage_type || null,
      },
      attribution: context.source ? {
        source: context.source,
        channel: context.attribution_channel || null,
        platform: context.platform || null,
        meta_ad_id: context.meta_ad_id || null,
        meta_account_id: context.meta_account_id || null,
        campaign_id: context.campaign_id || null,
        campaign_name: context.campaign_name || null,
        adset_id: context.adset_id || null,
        adset_name: context.adset_name || null,
        ad_name: context.ad_name || null,
        ctwa_clid: context.ctwa_clid || null,
        headline: context.headline || null,
        body: context.body || null,
        media_type: context.media_type || null,
        media_url: context.media_url || null,
        enrichment_status: context.enrichment_status || null,
        enriched_at: context.enriched_at || null,
        attributed_at: context.attributed_at || null,
      } : null,
      suspectedAd: resolveSuspectedInboxAd(context, clinicConfig),
      latestAd: context.latest_meta_ad_id ? {
        source: "meta_ads",
        meta_ad_id: context.latest_meta_ad_id,
        ad_name: context.latest_ad_name || null,
        campaign_name: context.latest_campaign_name || null,
      } : null,
    });
  } catch (err) {
    console.error("Failed to load conversation attribution:", err);
    res.status(500).json({ error: "Something went wrong loading acquisition details." });
  }
});

// Authenticated server-sent event stream for the Inbox. Events contain only
// tiny contact/message identifiers; the browser then asks for lightweight
// incremental data only when something actually changed. This replaces idle
// polling without putting message or media payloads on the SSE connection.
router.get("/events", (req, res) => {
  res.status(200).set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders?.();
  res.write("retry: 3000\n\n");

  const openedAt = Date.now();
  recordSseLifecycle("opened");
  const removeClient = realtimeEvents.addClient(res);
  let closed = false;
  function finishStream() {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    removeClient();
    recordSseLifecycle("closed", Date.now() - openedAt);
  }
  const heartbeat = setInterval(() => {
    try {
      res.write(": keepalive\n\n");
    } catch {
      finishStream();
    }
  }, SSE_HEARTBEAT_MS);

  // Tie lifecycle to the response actually carrying SSE. Incoming request
  // completion is not reliable evidence that the outbound stream has closed.
  res.once("close", finishStream);
});

// Portal message history is cursor-paginated. The first request returns only
// the newest 50 messages. beforeId loads older history, while afterId fetches
// only messages newer than the browser's current cursor.
router.get("/:contactId/messages", async (req, res) => {
  try {
    const contactId = parsePositiveInt(req.params.contactId);
    if (!contactId) return res.status(400).json({ error: "Invalid contact id." });

    const beforeId = parsePositiveInt(req.query.beforeId);
    const afterId = parsePositiveInt(req.query.afterId);
    if (beforeId && afterId) {
      return res.status(400).json({ error: "Use beforeId or afterId, not both." });
    }

    const requestedLimit = parsePositiveInt(req.query.limit) || DEFAULT_MESSAGE_PAGE_SIZE;
    const limit = Math.min(
      requestedLimit,
      afterId ? MAX_INCREMENTAL_PAGE_SIZE : DEFAULT_MESSAGE_PAGE_SIZE
    );
    const includeMedia = req.query.includeMedia === "true";

    const page = await messagesRepo.getMessagePageForContact(contactId, {
      limit,
      beforeId,
      afterId,
      includeMedia,
    });
    const mutationNotices = req.query.includeMutationNotices === "true"
      ? await whatsappCustomerMutations.listNoticesForContact(contactId) : null;

    res.json({
      ...(mutationNotices ? {mutationNotices} : {}),
      messages: page.rows,
      hasMore: page.hasMore,
      oldestId: page.rows[0]?.id || null,
      newestId: page.rows[page.rows.length - 1]?.id || null,
    });
  } catch (err) {
    console.error("Failed to load conversation thread:", err);
    res.status(500).json({ error: "Something went wrong loading the conversation." });
  }
});

// Only return loaded message IDs for this authorized contact. This is used
// on mutation notifications; fetching just the newest page misses old edits.
router.get("/:contactId/messages/updates", async (req,res) => {
  try {
    const contactId=parsePositiveInt(req.params.contactId);
    if(!contactId) return res.status(400).json({error:"Invalid contact id."});
    const idText=String(req.query.ids || "");
    if(idText.length>5000 || !/^\d+(?:,\d+)*$/.test(idText)) {
      return res.status(400).json({error:"Invalid message id list."});
    }
    const ids=[...new Set(idText.split(",").map(Number))];
    if(ids.length>300 || ids.some(id=>!Number.isSafeInteger(id)||id<=0)) {
      return res.status(400).json({error:"Too many message IDs."});
    }
    const messages=await messagesRepo.getMessageUpdatesForContact(contactId,ids);
    res.json({messages});
  } catch(error) {
    console.error("Failed to refresh mutated Inbox messages:",error);
    res.status(500).json({error:"Something went wrong refreshing messages."});
  }
});

router.get("/:contactId/messages/:messageId/media", async (req, res) => {
  try {
    const contactId = parsePositiveInt(req.params.contactId);
    const messageId = parsePositiveInt(req.params.messageId);
    if (!contactId || !messageId) {
      return res.status(400).json({ error: "Invalid contact or message id." });
    }

    const mediaRef = await messagesRepo.getMessageMediaReferenceForContact(
      contactId,
      messageId
    );
    if (!mediaRef) {
      return res.status(404).json({ error: "Message attachment not found." });
    }

    // Protect signed R2 and forced-Render delivery for opted-in MP4 playback.
    // Other clinics and their audio, image and document access remain unchanged.
    const mp4DirectMode = process.env.INBOX_DIRECT_R2_VIDEO_ENABLED === "true" &&
      String(mediaRef.media_mime_type || "").split(";")[0].trim().toLowerCase() === "video/mp4";
    if (mp4DirectMode && !await canAccessContact(req.user, contactId)) {
      return res.status(403).json({ error: "Not authorized to access this conversation." });
    }

    // Preserve the original validation (416) before any signed redirect.
    const requestedRange = normalizeSingleByteRange(req.headers.range);
    if (!requestedRange.valid) {
      return res.sendStatus(416);
    }

    // Only historical MP4 Inbox playback can redirect directly to private R2.
    // Any disabled/unsupported/error case retains the original Render stream.
    if (await tryDirectInboxVideo({
      mediaRef,
      query: req.query,
      res,
      storage: mediaStorage,
    })) return;

    // Meta's native voice format is OGG/Opus. Safari/iOS require MP3 for
    // reliable Inbox playback; resolve only a verified linked preview asset.
    // Missing/corrupt MP3 must not grant access to another R2 object.
    let voicePlayback = null;
    if (mediaRef.is_automated_follow_up === true &&
        mediaRef.media_mime_type === "audio/ogg") {
      try {
        voicePlayback = await resolveAutomatedVoicePlayback(mediaRef, mediaStorage);
      } catch (err) {
        console.warn("[Inbox automated voice] MP3 preview unavailable:", err?.message);
      }
    }
    const media = await mediaStorage.openMediaStream(
      voicePlayback?.key || mediaRef.media_key,
      { range: requestedRange.range }
    );
    const mimeType = voicePlayback?.mimeType ||
      mediaRef.media_mime_type || media.contentType || "application/octet-stream";

    const responseHeaders = {
      "Accept-Ranges": media.acceptRanges || "bytes",
      "Cache-Control": "private, max-age=3600, immutable",
      "Content-Type": mimeType,
      "X-Content-Type-Options": "nosniff",
    };
    if (mediaRef.media_filename) {
      const filename = safeInboxFilename(mediaRef.media_filename, "attachment");
      const asciiFilename = filename
        .replace(/[^\x20-\x7e]/g, "_")
        .replace(/["\\]/g, "_");
      responseHeaders["Content-Disposition"] =
        `inline; filename="${asciiFilename}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
    }
    res.set(responseHeaders);
    if (media.contentLength !== null) {
      res.set("Content-Length", String(media.contentLength));
    }
    if (media.contentRange) {
      res.set("Content-Range", media.contentRange);
    }
    if (media.etag) {
      res.set("ETag", media.etag);
    }
    if (media.lastModified instanceof Date && !Number.isNaN(media.lastModified.getTime())) {
      res.set("Last-Modified", media.lastModified.toUTCString());
    }

    res.status(media.contentRange ? 206 : 200);
    await pipeline(media.body, res);
  } catch (err) {
    if (mediaStorage.isRangeNotSatisfiableError(err)) {
      if (!res.headersSent) return res.sendStatus(416);
      return;
    }

    if (
      req.aborted ||
      res.destroyed ||
      err?.code === "ERR_STREAM_PREMATURE_CLOSE" ||
      err?.code === "ECONNRESET"
    ) {
      return;
    }

    console.error("Failed to stream message attachment:", err);
    if (!res.headersSent) {
      return res.status(500).json({ error: "Something went wrong loading this attachment." });
    }
    res.destroy(err);
  }
});

router.post("/:contactId/takeover", async (req, res) => {
  try {
    const contact = await contactsRepo.getContactById(req.params.contactId);
    if (!contact) return res.status(404).json({ error: "Contact not found." });

    const updated = await contactsRepo.takeOver(contact.id, req.session.username);
    res.json(updated);
  } catch (err) {
    console.error("Failed to take over conversation:", err);
    res.status(500).json({ error: "Something went wrong taking over this conversation." });
  }
});

router.post("/:contactId/enable-secondary-ai", async (req, res) => {
  try {
    if (!secondaryLegacyStaffCutoff(process.env) ||
        !secondaryAutomationActivation(process.env) ||
        !secondaryUsesPrimaryClinicContent(process.env)) {
      return res.status(409).json({ error: "Secondary AI approval is not available under the current rollout settings." });
    }
    const version = req.body?.expectedUpdatedAt;
    if (typeof version !== "string" || !Number.isFinite(Date.parse(version))) {
      return res.status(400).json({ error: "A valid conversation version is required." });
    }
    const updated = await contactsRepo.approveSecondaryManualAi(
      req.params.contactId, req.session.username, version
    );
    if (!updated) {
      return res.status(409).json({ error: "AI approval was blocked. Refresh and check staff ownership, pending reviews, opt-out, sender connection and approval status." });
    }
    res.json({ enabled: true, expiresAt: updated.whatsapp_secondary_manual_ai_approved_until });
  } catch (err) {
    console.error("Failed to approve secondary AI:", err);
    res.status(500).json({ error: "Could not enable AI for this conversation." });
  }
});

router.post("/:contactId/return-to-ai", async (req, res) => {
  try {
    const contact = await contactsRepo.getContactById(req.params.contactId);
    if (!contact) return res.status(404).json({ error: "Contact not found." });

    // The Inbox provides the exact contact version it displayed. Older
    // actions must not overwrite a newer handoff, staff claim or customer turn.
    const version = req.body?.expectedUpdatedAt;
    if (version != null && (
      typeof version !== "string" ||
      !Number.isFinite(Date.parse(version))
    )) {
      return res.status(400).json({ error: "Invalid conversation version." });
    }
    const updated = await contactsRepo.returnToAi(
      contact.id,
      version || contact.updated_at
    );
    if (!updated) {
      return res.status(409).json({
        error: "The conversation changed or the handoff still needs a confirmed staff reply. Review the latest messages and dismiss attention when resolved.",
      });
    }
    res.json(updated);
  } catch (err) {
    console.error("Failed to return conversation to AI:", err);
    res.status(500).json({ error: "Something went wrong returning this conversation to the AI." });
  }
});

router.patch("/:contactId/attention", async (req, res) => {
  try {
    const contact = await contactsRepo.getContactById(req.params.contactId);
    if (!contact) return res.status(404).json({ error: "Contact not found." });

    const { needsAttention, reason } = req.body || {};
    if (typeof needsAttention !== "boolean") {
      return res.status(400).json({ error: "needsAttention (boolean) is required." });
    }

    const updated = needsAttention
      ? await contactsRepo.setAttention(contact.id, true, reason || "Flagged by staff.")
      : await contactsRepo.dismissAttentionAndReviews(contact.id);
    res.json(updated);
  } catch (err) {
    console.error("Failed to update attention flag:", err);
    res.status(500).json({ error: "Something went wrong updating this conversation." });
  }
});

router.patch("/:contactId/reviews/:reviewId/resolve", async (req, res) => {
  try {
    const contactId = parsePositiveInt(req.params.contactId);
    const reviewId = parsePositiveInt(req.params.reviewId);
    if (!contactId || !reviewId) {
      return res.status(400).json({ error: "Invalid contact or review ID." });
    }
    const allowed = await canAccessContact(req.user, contactId);
    if (!allowed) return res.status(403).json({ error: "You cannot manage this conversation." });
    const contact = await contactsRepo.getContactById(contactId);
    if (!contact) return res.status(404).json({ error: "Contact not found." });
    const updated = await contactsRepo.resolveAiReviewItem(contactId, reviewId);
    if (!updated) return res.status(409).json({ error: "This question is already resolved or unavailable." });
    return res.json(updated);
  } catch (err) {
    console.error("Failed to resolve AI review question:", err);
    return res.status(500).json({ error: "Could not resolve this question." });
  }
});

router.patch("/:contactId/read-state", async (req, res) => {
  try {
    const contactId = parsePositiveInt(req.params.contactId);
    if (!contactId) return res.status(400).json({ error: "Invalid contact id." });

    const contact = await contactsRepo.getContactById(contactId);
    if (!contact) return res.status(404).json({ error: "Contact not found." });

    const { unread } = req.body || {};
    if (typeof unread !== "boolean") {
      return res.status(400).json({ error: "unread (boolean) is required." });
    }

    const updated = await contactsRepo.setUnread(contact.id, unread);
    res.json(updated);
  } catch (err) {
    console.error("Failed to update conversation read state:", err);
    res.status(500).json({ error: "Something went wrong updating this conversation." });
  }
});

// Archiving only changes shared staff Inbox visibility, never the contact's
// AI mode, lead stage, opt-out, follow-up schedule or sending permissions.
router.patch("/:contactId/archive", async (req, res) => {
  try {
    const contactId = parsePositiveInt(req.params.contactId);
    if (!contactId) return res.status(400).json({ error: "Invalid contact id." });
    const { archived } = req.body || {};
    if (typeof archived !== "boolean") {
      return res.status(400).json({ error: "archived (boolean) is required." });
    }
    // Archive is a staff management action, not an unrestricted contact-ID
    // update. Recheck ownership on every request, including from old tabs.
    if (!hasCapability(req.user, "manage_assigned_leads") ||
        !await canAccessContact(req.user, contactId)) {
      return res.status(403).json({ error: "You cannot manage this conversation." });
    }
    const contact = await contactsRepo.getContactById(contactId);
    if (!contact) return res.status(404).json({ error: "Contact not found." });
    const updated = await contactsRepo.setInboxArchived(contact.id, archived);
    if (!updated) return res.status(404).json({ error: "Contact not found." });
    res.json({ contactId, archived: !!updated.inbox_archived_at, archivedAt: updated.inbox_archived_at });
  } catch (err) {
    console.error("Failed to change Inbox archive state:", err);
    res.status(500).json({ error: "Something went wrong updating archive state." });
  }
});

router.patch("/:contactId/follow-up", async (req, res) => {
  try {
    const contactId = parsePositiveInt(req.params.contactId);
    if (!contactId) return res.status(400).json({ error: "Invalid contact id." });

    const contact = await contactsRepo.getContactById(contactId);
    if (!contact) return res.status(404).json({ error: "Contact not found." });

    const { needsFollowUp } = req.body || {};
    if (typeof needsFollowUp !== "boolean") {
      return res.status(400).json({ error: "needsFollowUp (boolean) is required." });
    }

    const updated = await contactsRepo.setFollowUp(contact.id, needsFollowUp);
    res.json(updated);
  } catch (err) {
    console.error("Failed to update follow-up state:", err);
    res.status(500).json({ error: "Something went wrong updating this conversation." });
  }
});

router.post("/:contactId/messages/delivery-statuses", async (req, res) => {
  try {
    const contactId = parsePositiveInt(req.params.contactId);
    if (!contactId) return res.status(400).json({ error: "Invalid contact id." });

    const rawMessageIds = req.body?.messageIds;
    if (!Array.isArray(rawMessageIds) || rawMessageIds.length > MAX_DELIVERY_STATUS_IDS) {
      return res.status(400).json({
        error: `messageIds must be an array of at most ${MAX_DELIVERY_STATUS_IDS} ids.`,
      });
    }

    const messageIds = rawMessageIds.map(parsePositiveInt);
    if (messageIds.some((id) => id == null)) {
      return res.status(400).json({ error: "Every message id must be a positive integer." });
    }

    const uniqueMessageIds = [...new Set(messageIds)];
    const statuses = await messagesRepo.getDeliveryStatusesForContact(contactId, uniqueMessageIds);
    res.json(statuses);
  } catch (err) {
    console.error("Failed to resync delivery statuses:", err);
    res.status(500).json({ error: "Something went wrong refreshing delivery statuses." });
  }
});

// Inbox display only. A positive check is not a reservation, a Meta quote,
// or permission to bypass template approval, consent, opt-out or billing checks.
router.get("/:contactId/whatsapp-template-free-window", async (req, res) => {
  try {
    const contactId = parsePositiveInt(req.params.contactId);
    if (!contactId) return res.status(400).json({ error: "Invalid contact id." });
    const access = req[CONVERSATION_ACCESS];
    // requireAuth has just checked this exact user/contact. Independently
    // mounted handlers still fail closed unless their own fresh check passes.
    if (!(access?.user === req.user && access?.contactId === contactId) &&
        !await canAccessContact(req.user, contactId)) {
      return res.status(403).json({ error: "Not authorized to access this conversation." });
    }
    const contact = await contactsRepo.getContactById(contactId);
    if (!contact) return res.status(404).json({ error: "Contact not found." });
    if ((contact.channel || "whatsapp") !== "whatsapp") {
      return res.status(400).json({ error: "WhatsApp only." });
    }

    if (contact.whatsapp_sender_id != null &&
        contact.whatsapp_sender_phone_number_id !== process.env.WHATSAPP_PHONE_NUMBER_ID) {
      res.set("Cache-Control","no-store");
      return res.json({
        verified:false,sendReady:false,
        blockedReason:"secondary WhatsApp billing is sender-specific. Do not infer free Meta charges from Neutro's evidence.",
      });
    }
    // An ad label, ad click or opt-in alone is never sufficient proof.
    // The actual send still rechecks consent and billing restrictions.
    const advisory = await whatsappTemplateBillingAdvisory.getTemplateBillingAdvisory(contact.id);
    const verified = advisory.evidence === "recent_free_entry_evidence";
    res.set("Cache-Control", "no-store");
    return res.json({
      verified,
      sendReady: verified && advisory.freeEntry?.sendReady === true,
      blockedReason: verified ? advisory.freeEntry?.blockedReason || null : null,
    });
  } catch (err) {
    console.warn("WhatsApp free-entry status could not be verified:", err?.message);
    return res.status(503).json({ error: "WhatsApp free-entry status unavailable." });
  }
});

router.get("/:contactId/whatsapp-templates", async (req, res) => {
  try {
    const contactId = parsePositiveInt(req.params.contactId);
    if (!contactId) return res.status(400).json({ error: "Invalid contact id." });

    const contact = await contactsRepo.getContactById(contactId);
    if (!contact) return res.status(404).json({ error: "Contact not found." });
    if ((contact.channel || "whatsapp") !== "whatsapp") {
      return res.status(400).json({ error: "WhatsApp templates are only available for WhatsApp contacts." });
    }

    // An secondary WhatsApp Inbox must never query Neutro's template catalog or
    // legacy billing advisory. All approval and billing warnings are
    // sender-scoped and independently verified.
    if (contact.whatsapp_sender_id != null &&
        contact.whatsapp_sender_key !== process.env.WHATSAPP_PRIMARY_SENDER_KEY) {
      const catalog = await secondaryTemplate.listSecondaryApprovedTemplates(contact, {
        staffUsername: req.session?.username,
      });
      if (!catalog.success) return res.status(503).json({
        code: catalog.code, error: catalog.error,
      });
      res.set("Cache-Control","no-store");
      return res.json(catalog);
    }

    let eligibility;
    try {
      eligibility = await whatsappPolicy.checkTemplateAllowed(contact);
    } catch (err) {
      console.error("Failed to verify WhatsApp template eligibility:", err);
      return res.status(503).json({
        error: "WhatsApp template eligibility could not be verified. Please try again shortly.",
        code: "policy_state_unavailable",
      });
    }

    const forceRefresh = String(req.query?.refresh || "").toLowerCase() === "true";
    const catalog = await whatsappTemplate.listApprovedTemplates({
      force: forceRefresh,
    });
    if (!catalog.success) {
      const status = catalog.code === "template_catalog_not_configured" ? 503 : 502;
      return res.status(status).json({
        error: catalog.error,
        code: catalog.code,
      });
    }

    // Inform staff of possible Meta charges separately from customer opt-in.
    // Never imply that a CTWA click or past free callback guarantees free sends.
    let billingAdvisory = { evidence: "unknown" };
    try {
      billingAdvisory = await whatsappTemplateBillingAdvisory.getTemplateBillingAdvisory(contact.id, {
        staffUsername: req.session?.username,
        templates: catalog.templates,
      });
    } catch (error) {
      console.warn("WhatsApp template billing evidence could not be checked:", error?.message);
    }

    res.json({
      templates: catalog.templates,
      reusableMedia: whatsappTemplateMedia.publicMediaOptions(),
      billingAdvisory,
      eligibility: {
        allowed: eligibility.allowed === true,
        code: eligibility.code || null,
        message: eligibility.message || null,
        optInAt: eligibility.state?.whatsapp_opt_in_at || null,
        marketingOptOutAt:
          eligibility.state?.whatsapp_marketing_opt_out_at || null,
        marketingOptOutSource:
          eligibility.state?.whatsapp_marketing_opt_out_source || null,
      },
      cached: catalog.cached === true,
    });
  } catch (err) {
    console.error("Failed to load WhatsApp templates:", err);
    res.status(500).json({ error: "Something went wrong loading WhatsApp templates." });
  }
});

router.post("/:contactId/whatsapp-opt-in", async (req, res) => {
  try {
    const contactId = parsePositiveInt(req.params.contactId);
    if (!contactId) return res.status(400).json({ error: "Invalid contact id." });

    const contact = await contactsRepo.getContactById(contactId);
    if (!contact) return res.status(404).json({ error: "Contact not found." });
    if ((contact.channel || "whatsapp") !== "whatsapp") {
      return res.status(400).json({ error: "WhatsApp opt-in can only be recorded for WhatsApp contacts." });
    }

    if (req.body?.confirmed !== true) {
      return res.status(400).json({
        error: "Confirm that the customer explicitly agreed to receive WhatsApp messages before recording opt-in.",
        code: "opt_in_confirmation_required",
      });
    }

    const source = String(req.body?.source || "").trim();
    if (source.length < 3 || source.length > 240) {
      return res.status(400).json({
        error: "Enter a clear opt-in source between 3 and 240 characters.",
      });
    }

    const marketingConfirmed = req.body?.marketingConsentConfirmed === true;
    let updated;
    if (marketingConfirmed) {
      // Staff must explicitly verify marketing consent and its source.
      // Commit WhatsApp and CRM consent atomically; an ad click alone
      // never qualifies, and we do not infer permission for existing leads.
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const leadResult = await client.query(
          `SELECT id FROM leads WHERE contact_id=$1
           ORDER BY is_closed ASC, created_at DESC, id DESC LIMIT 1 FOR UPDATE`,
          [contact.id]
        );
        const leadId = leadResult.rows[0]?.id;
        if (!leadId) {
          await client.query("ROLLBACK");
          return res.status(409).json({ error: "Create a CRM lead before confirming marketing consent." });
        }
        const changed = await client.query(
          `UPDATE contacts SET whatsapp_opt_in_at=now(), whatsapp_opt_in_source=$2,
           whatsapp_opt_out_at=NULL, whatsapp_opt_out_source=NULL,
           whatsapp_marketing_opt_out_at=NULL, whatsapp_marketing_opt_out_source=NULL,
           updated_at=now()
           WHERE id=$1 AND channel='whatsapp' RETURNING *`,
          [contact.id, source]
        );
        updated = changed.rows[0];
        await client.query(
          "UPDATE leads SET marketing_consent='opted_in', updated_at=now() WHERE id=$1",
          [leadId]
        );
        await client.query(
          `INSERT INTO whatsapp_marketing_consent_events
          (contact_id,lead_id,source,recorded_by) VALUES ($1,$2,$3,$4)`,
          [contact.id, leadId, source, req.user?.username || null]
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally { client.release(); }
    } else {
      updated = await whatsappPolicy.recordOptIn(contact.id, source);
    }
    realtimeEvents.publish("conversation_changed", {
      contactId: updated.id,
      reason: marketingConfirmed ? "whatsapp_marketing_opt_in" : "whatsapp_opt_in",
    });
    res.json({
      contactId: updated.id,
      whatsapp_opt_in_at: updated.whatsapp_opt_in_at,
      whatsapp_opt_in_source: updated.whatsapp_opt_in_source,
      marketingConsentConfirmed: marketingConfirmed,
      whatsapp_opt_out_at: updated.whatsapp_opt_out_at,
      whatsapp_opt_out_source: updated.whatsapp_opt_out_source,
      whatsapp_marketing_opt_out_at: updated.whatsapp_marketing_opt_out_at,
      whatsapp_marketing_opt_out_source: updated.whatsapp_marketing_opt_out_source,
    });
  } catch (err) {
    console.error("Failed to record WhatsApp opt-in:", err);
    res.status(500).json({ error: "Something went wrong recording WhatsApp opt-in." });
  }
});

router.post("/:contactId/whatsapp-templates/send", handleTemplateMediaUpload, async (req, res) => {
  let mediaKey = null;
  let mediaKeyIsShared = false;
  let cleanupUnsubmittedMedia = true;
  try {
    const contactId = parsePositiveInt(req.params.contactId);
    if (!contactId) return res.status(400).json({ error: "Invalid contact id." });

    const contact = await contactsRepo.getContactById(contactId);
    if (!contact) return res.status(404).json({ error: "Contact not found." });
    if ((contact.channel || "whatsapp") !== "whatsapp") {
      return res.status(400).json({ error: "WhatsApp templates are only available for WhatsApp contacts." });
    }

    let blastBeforeProviderDispatch=null;
    let blastCampaignKeyForMessage=null;
    if(req.body?.blastCampaignKey!=null) {
      const campaign=await promotionalBlast.getCampaign(req.body.blastCampaignKey);
      const key=String(req.body?.blastCampaignKey||"");
      const token=String(req.body?.blastReservationToken||"");
      const language=String(req.body?.languageCode||"");
      if(req.user?.role!=="admin" ||
         !["manage_tools","view_all_leads","reply_to_assigned_leads"]
           .every(cap=>req.user?.permissions?.[cap]===true) ||
         !campaign || campaign.enabled!==true ||
         new Date(campaign.valid_until).getTime()<=Date.now() ||
         req.body?.templateName!==campaign.template_name ||
         !promotionalBlast.LANGUAGES.has(language) ||
         !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token)) {
        return res.status(403).json({
          code:"blast_send_not_authorized",
          error:"This promotional campaign, reservation or approved template is no longer valid.",
        });
      }
      // The claim is deliberately NOT consumed here. Media and template
      // preparation can fail or take time before any Meta message is attempted.
      blastCampaignKeyForMessage=key;
      blastBeforeProviderDispatch=messageId=>promotionalBlast.consumeClaim(
        contact.id,key,language,req.session?.username,token,messageId
      );
    }

    // Secondary templates must never fall through to Neutro's catalog,
    // pricing, media-upload credentials or primary Meta send endpoint.
    if (contact.whatsapp_sender_id != null &&
        contact.whatsapp_sender_key !== process.env.WHATSAPP_PRIMARY_SENDER_KEY) {
      // Media reuse is clinic-specific and not shared across senders. A fresh
      // staff upload can go through the secondary sender's own verified media transport.
      if (req.body?.mediaSelectionId) {
        return res.status(409).json({
          code:"secondary_template_media_reuse_disabled",
          error:"Choose a new secondary WhatsApp-specific template media file.",
        });
      }
      let mediaAttachment=null;
      if(req.file) {
        const mime=String(req.file.mimetype||"").toLowerCase();
        if(WHATSAPP_IMAGE_MIME_TYPES.has(mime) &&
           req.file.size>0 && req.file.size<=WHATSAPP_IMAGE_MAX_BYTES){
          mediaAttachment={
            buffer:await fs.readFile(req.file.path),
            mimeType:mime,
            filename:mime==="image/png"?"template-image.png":"template-image.jpg",
          };
        } else if(isAllowedInboxVideo(req.file) && req.file.size>0){
          const video=await followUpVideoPreparation.prepareFollowUpVideoFile(
            req.file.path,{
              originalBytes:req.file.size,
              ensureWhatsAppCompatible:true,
            }
          );
          mediaAttachment={
            buffer:video.buffer,mimeType:"video/mp4",
            filename:"template-video.mp4",
          };
        } else {
          return res.status(400).json({
            code:"secondary_template_media_invalid",
            error:"Choose a valid JPEG/PNG image or WhatsApp-compatible MP4 video.",
          });
        }
      }
      let values=req.body?.values||{};
      if(typeof values==="string"){
        try {values=JSON.parse(values);} catch {
          return res.status(400).json({
            code:"invalid_template_values",error:"Template variables must be valid JSON.",
          });
        }
      }
      const name=String(req.body?.templateName||"").trim();
      const languageCode=String(req.body?.languageCode||"").trim();
      const direct=require('../utils/whatsappSecondaryDeliveryOnly').deliveryOnlyEnabled();
      const prepared=await secondaryTemplate.prepareSecondaryStaffTemplate(contact,{
        name,languageCode,values,mediaAttachment,
        billingAcknowledged:req.body?.billingAcknowledged===true ||
          req.body?.billingAcknowledged==="true",
        marketingConsentConfirmed:req.body?.marketingConsentConfirmed===true ||
          req.body?.marketingConsentConfirmed==="true",
      });
      if(!prepared.success)return res.status(409).json({
        code:prepared.code,error:prepared.error,
      });
      const review=whatsappTemplateBillingAdvisory.verifyReviewToken(
        req.body?.billingReviewToken,contact.id,req.session?.username,{
          templateName:name,languageCode,
        }
      );
      if(!review || (!direct && (review.evidence!=="unknown" ||
          (req.body?.billingAcknowledged!==true &&
           req.body?.billingAcknowledged!=="true")))){
        return res.status(409).json({
          code:"secondary_billing_review_expired",
          error:direct?"Refresh the approved template list before sending.":"Review the possible Meta charge before sending this secondary WhatsApp template.",
        });
      }
      // Retain the exact secondary template attachment in the existing private
      // per-contact R2 storage. Meta's uploaded media ID cannot be used as an
      // Inbox preview, and the sender-specific template transport must still
      // independently upload the bytes to Meta before its message request.
      // Persist BEFORE consuming the one-shot billing token so an R2 outage
      // cannot create an unviewable send or burn the operator's review.
      if(mediaAttachment) {
        try {
          mediaKey=await mediaStorage.uploadMedia(
            mediaAttachment.buffer,mediaAttachment.mimeType,{contactId:contact.id}
          );
        } catch {
          return res.status(503).json({
            code:"secondary_template_media_storage_unavailable",
            error:"Could not save the template attachment for Inbox. No WhatsApp message was sent.",
          });
        }
      }
      const claimed=await whatsappTemplateBillingAdvisory.claimBillingReviewOnce(
        contact.id,req.session?.username,direct?{...req.body,billingAcknowledged:true}:req.body
      );
      if(!claimed.claimed)return res.status(409).json({
        code:claimed.code||"secondary_billing_review_already_used",
        error:direct?"This template request was already used. Check delivery first.":"This template billing confirmation was already used. Check delivery first.",
      });
      const current=await telegramImmediateAlertRepo.withContactAlertLock(
        contact.id,async()=>{
          const ready=await prepareStaffSend(contact,req.session.username);
          // Once the INSERT begins its outcome may be uncertain. Never delete
          // its R2 object on a possible committed row, even if later steps fail.
          cleanupUnsubmittedMedia=false;
          const saved=await conversationStore.appendMessageForContact(
            ready.id,"assistant",prepared.preview,null,
            req.session.username,null,
            mediaAttachment ? {mimeType:mediaAttachment.mimeType} : null,{
              whatsappTemplate:{
                name:prepared.template.name,language:prepared.template.language,
                category:prepared.template.category,
                ...(blastCampaignKeyForMessage
                  ? {blastCampaignKey:blastCampaignKeyForMessage}
                  : {}),
                components:prepared.components,values,
                ...(mediaAttachment ? {mediaFormat:prepared.template.header?.format,
                  mediaFilename:mediaAttachment.filename} : {}),
                billingAcknowledged:true,billingReviewClaimHash:claimed.tokenHash,
                templateSignature:prepared.signature,
              },
              ...(mediaAttachment ? {
                mediaKey,mediaFilename:mediaAttachment.filename,
              } : {}),
              initialDeliveryStatus:"unknown",
              initialDeliveryError:"secondary WhatsApp template attempted; delivery is not yet verified.",
              publish:false,
            }
          );
          const final=await finalizeStaffSendState(ready.id,req.session.username);
          return {ready:final||ready,saved};
        }
      );
      const send=await secondaryTemplate.deliverSecondaryStaffTemplate(
        current.ready,current.saved.id,prepared,{
          ...(blastBeforeProviderDispatch
            ? {beforeProviderDispatch:()=>blastBeforeProviderDispatch(current.saved.id)}
            : {}),
        }
      );
      const errorText=send.error||"secondary WhatsApp template acceptance could not be confirmed.";
      const result=await persistSendOutcome(current.saved,send,errorText,"whatsapp");
      if(send.success){
        await reconcileAcceptedStaffReplyAttention(current.ready.id);
        await markLeadContacted(current.ready.id,req.session.username,send);
      }else if(!(blastBeforeProviderDispatch &&
          send.providerNotAttempted===true &&
          !send.wamid && send.unknown!==true)) {
        // A known pre-provider rejection is already recorded as failed.
        // Do not create an unrelated staff-attention hold that would prevent
        // the unused blast claim from being safely reserved again.
        await contactsRepo.setDeliveryAttention(current.ready.id,
          "secondary WhatsApp template delivery unconfirmed: "+publicDeliveryError(errorText),
          current.saved.id);
      }
      return res.status(201).json({
        ...result,delivered:send.success===true,
        delivery_error:publicDeliveryError(result.delivery_error),
        whatsapp_template:current.saved.whatsapp_template||{
          name,language:languageCode,category:prepared.template.category,
        },
        template:{name,language:languageCode,category:prepared.template.category},
      });
    }

    let policy;
    try {
      policy = await whatsappPolicy.checkTemplateAllowed(contact);
    } catch (err) {
      console.error("Failed to verify WhatsApp template policy:", err);
      return res.status(503).json({
        error: "WhatsApp template policy could not be verified. Please try again shortly.",
        code: "policy_state_unavailable",
        policyBlocked: true,
      });
    }
    if (!policy.allowed) {
      return res.status(403).json({
        error: policy.message,
        code: policy.code,
        policyBlocked: true,
      });
    }

    // A short-lived, staff/contact-bound billing review is required even when
    // consent is valid. Recheck on the server; browser booleans alone are not proof.
    const billingReviewBody = req.body || {};
    async function recheckManualBilling() {
      return whatsappTemplateBillingAdvisory.validateBillingAcknowledgment(
        contact.id, req.session?.username, billingReviewBody
      );
    }
    function rejectBilling(result) {
      return res.status(result.status || 409).json({
        error: result.error, code: result.code,
        ...(result.billingAdvisory ? { billingAdvisory: result.billingAdvisory } : {}),
      });
    }
    let billingReview;
    try {
      billingReview = await recheckManualBilling();
    } catch (err) {
      console.warn("WhatsApp billing acknowledgment validation failed:", err?.message);
      return res.status(503).json({
        code: "billing_review_unavailable",
        error: "Could not verify the Meta billing warning. Please retry in a moment.",
      });
    }
    if (!billingReview.allowed) return rejectBilling(billingReview);

    const templateName = String(req.body?.templateName || "").trim();
    const languageCode = String(req.body?.languageCode || "").trim();
    if (!templateName || !languageCode) {
      return res.status(400).json({ error: "Template name and language are required." });
    }

    const resolved = await whatsappTemplate.resolveApprovedTemplate(
      templateName,
      languageCode,
      { force: true }
    );
    if (!resolved.success) {
      const status = resolved.code === "template_not_available" ? 400 : 502;
      return res.status(status).json({
        error: resolved.error,
        code: resolved.code,
      });
    }

    let values = req.body?.values || {};
    if (typeof values === "string") {
      try { values = JSON.parse(values); }
      catch { return res.status(400).json({ error: "Template variable values must be valid JSON." }); }
    }
    const mediaFormat = resolved.template.header?.format || "TEXT";
    const mediaSelectionId = String(req.body?.mediaSelectionId || "").trim();
    if (req.file && mediaSelectionId) {
      return res.status(400).json({ error: "Choose either a new file or an existing clinic media item, not both." });
    }
    if (!["IMAGE", "VIDEO"].includes(mediaFormat) && (req.file || mediaSelectionId)) {
      return res.status(400).json({ error: "The selected template does not accept a media attachment." });
    }
    if (["IMAGE", "VIDEO"].includes(mediaFormat) && !req.file && !mediaSelectionId) {
      return res.status(400).json({ error: `Choose an ${mediaFormat.toLowerCase()} to send this template.` });
    }
    let selectedClinicMedia = null;
    try {
      selectedClinicMedia = whatsappTemplateMedia.validateTemplateMediaChoice(
        resolved.template.name, languageCode, mediaSelectionId, values
      );
    } catch (error) {
      return res.status(400).json({
        code: error.code || "template_media_mismatch",
        error: error.message,
      });
    }
    let built = whatsappTemplate.buildTemplateComponents(
      resolved.template, values, { allowMissingMedia: true }
    );
    if (!built.valid) {
      return res.status(400).json({
        error: built.error,
        code: "invalid_template_values",
      });
    }

    const preview = whatsappTemplate.renderTemplatePreview(
      resolved.template,
      built.values
    );
    if (!preview) {
      return res.status(400).json({
        error: "This template does not contain a text preview that Inbox can send safely.",
        code: "template_preview_unavailable",
      });
    }

    // Derive the treatment only from configured clinic assets or the exact
    // approved service-label variable. Browser text cannot assert its own
    // broader Marketing permission.
    let templateTreatmentInterest = null;
    if (resolved.template.category === "MARKETING" && mediaSelectionId) {
      // Restricted media templates are already verified against the current
      // clinic config above. Reuse that trusted selection instead of making
      // a second lookup, or relying on a browser-supplied treatment.
      templateTreatmentInterest = selectedClinicMedia?.serviceName || null;
    }
    if (resolved.template.category === "MARKETING" &&
        resolved.template.name === "ns_fu1_service_checkin") {
      const suppliedLabel = String(values?.body?.[0] || "").trim();
      const matches = (clinicConfig.services || []).filter((service) =>
        whatsappTemplateMedia.expectedMediaValue({
          serviceName: service.name,
        }, languageCode) === suppliedLabel
      );
      if (matches.length !== 1) {
        return res.status(400).json({
          error: "This service follow-up must use one configured treatment name.",
          code: "template_treatment_unverified",
        });
      }
      templateTreatmentInterest = matches[0].name;
    }

    const marketingConsentConfirmed =
      resolved.template.category !== "MARKETING" ||
      (req.body?.marketingConsentConfirmed === true || req.body?.marketingConsentConfirmed === "true");
    if (!marketingConsentConfirmed) {
      return res.status(400).json({
        error:
          "Confirm that the customer's WhatsApp opt-in covers marketing or promotional messages before sending this marketing template.",
        code: "marketing_consent_confirmation_required",
      });
    }

    let templatePolicy;
    try {
      templatePolicy = await whatsappPolicy.checkTemplateAllowed(contact, {
        category: resolved.template.category,
        treatmentInterest: templateTreatmentInterest,
      });

      if (
        templatePolicy.code === "marketing_opted_out" &&
        resolved.template.category === "MARKETING" &&
        marketingConsentConfirmed
      ) {
        const latestOptInAt = whatsappTemplate.policyTimestamp(
          templatePolicy.state?.whatsapp_opt_in_at
        );
        const marketingOptOutAt = whatsappTemplate.policyTimestamp(
          templatePolicy.state?.whatsapp_marketing_opt_out_at
        );
        const hasNewerExplicitOptIn =
          latestOptInAt &&
          marketingOptOutAt &&
          new Date(latestOptInAt).getTime() > new Date(marketingOptOutAt).getTime();

        if (hasNewerExplicitOptIn) {
          await whatsappPolicy.recordMarketingOptIn(contact.id);
          templatePolicy = await whatsappPolicy.checkTemplateAllowed(contact, {
            category: resolved.template.category,
            treatmentInterest: templateTreatmentInterest,
          });
        }
      }
    } catch (err) {
      console.error("Failed to verify category-specific WhatsApp template policy:", err);
      return res.status(503).json({
        error: "WhatsApp template policy could not be verified. Please try again shortly.",
        code: "policy_state_unavailable",
        policyBlocked: true,
      });
    }

    if (!templatePolicy.allowed) {
      return res.status(403).json({
        error: templatePolicy.message,
        code: templatePolicy.code,
        policyBlocked: true,
      });
    }

    policy = templatePolicy;

    const consentOptInAt =
      resolved.template.category === "MARKETING"
        ? whatsappTemplate.policyTimestamp(policy.state?.whatsapp_opt_in_at)
        : null;
    if (resolved.template.category === "MARKETING" && !consentOptInAt) {
      return res.status(409).json({
        error:
          "The customer's WhatsApp marketing consent could not be tied to the current opt-in record. Record or reconfirm opt-in and try again.",
        code: "marketing_consent_snapshot_unavailable",
        policyBlocked: true,
      });
    }

    let mediaMimeType = null;
    let mediaFilename = null;
    let mediaUrl = null;
    if (req.file || mediaSelectionId) {
      let buffer;
      if (mediaSelectionId) {
        let reused;
        try {
          reused = await whatsappTemplateMedia.resolveReusableMedia(mediaSelectionId, mediaFormat);
        } catch (error) {
          return res.status(400).json({
            code: error.code || "reusable_media_unavailable",
            error: error.message || "The selected clinic media is unavailable.",
          });
        }
        buffer = reused.buffer;
        mediaMimeType = reused.mimeType;
        mediaFilename = reused.filename;
        mediaKey = reused.mediaKey;
        mediaKeyIsShared = Boolean(mediaKey && mediaStorage.isSharedFollowUpConfigKey(mediaKey));
        mediaUrl = reused.mediaUrl;
      } else if (mediaFormat === "IMAGE") {
        mediaMimeType = String(req.file.mimetype || "").toLowerCase();
        if (!WHATSAPP_IMAGE_MIME_TYPES.has(mediaMimeType) ||
            req.file.size > WHATSAPP_IMAGE_MAX_BYTES || req.file.size <= 0) {
          return res.status(400).json({ error: "Choose a JPEG or PNG image no larger than 5MB." });
        }
        try {
          buffer = await whatsappTemplateMedia.prepareImage(
            await fs.readFile(req.file.path), mediaMimeType
          );
        } catch (error) {
          return res.status(400).json({
            code: error.code || "invalid_template_image",
            error: error.message || "The image is invalid or too large.",
          });
        }
      } else {
        if (!isAllowedInboxVideo(req.file) || req.file.size <= 0) {
          return res.status(400).json({ error: "Choose an MP4 video exported as H.264 with AAC audio." });
        }
        try {
          const preparedVideo = await followUpVideoPreparation.prepareFollowUpVideoFile(req.file.path, {
            originalBytes: req.file.size,
            ensureWhatsAppCompatible: true,
          });
          buffer = preparedVideo.buffer;
        } catch (error) {
          return res.status(400).json({
            code: error.code || "invalid_template_video",
            error: error.message || "Video must be H.264 MP4 with AAC audio, under 16MB.",
          });
        }
        mediaMimeType = "video/mp4";
      }
      if (!mediaSelectionId) {
        mediaFilename = safeInboxFilename(req.file.originalname,
          mediaFormat === "IMAGE" ? "template-image.jpg" : "template-video.mp4");
        // Identical uploads reuse the clinic's private, content-addressed
        // shared object. Legacy unisolated buckets fall back to per-contact
        // storage. Shared assets are retained by message-reference pruning.
        const stored = await mediaStorage.uploadReusableTemplateMedia(
          buffer, mediaMimeType, { contactId: contact.id }
        );
        mediaKey = stored.key;
        mediaKeyIsShared = stored.shared;
      }
      const metaId = await whatsapp.uploadMedia(buffer, mediaMimeType, mediaFilename);
      buffer = null;
      if (!metaId) {
        return res.status(502).json({ error: "WhatsApp could not upload the template attachment. No message was sent." });
      }
      built = whatsappTemplate.buildTemplateComponents(
        resolved.template, values, { media: { id: metaId } }
      );
      if (!built.valid) {
        return res.status(400).json({ error: built.error, code: "invalid_template_media" });
      }
    }

    // Recheck immediately before creating the send record and submitting to
    // Meta: media processing may be slow and pricing callbacks can arrive meanwhile.
    try {
      billingReview = await recheckManualBilling();
    } catch (err) {
      console.warn("WhatsApp billing recheck failed:", err?.message);
      return res.status(503).json({
        code: "billing_review_unavailable",
        error: "Could not recheck the Meta billing warning. No template was sent.",
      });
    }
    if (!billingReview.allowed) return rejectBilling(billingReview);

    // Consume the template/language-specific review before writing a message
    // or contacting Meta. Replaying the same acknowledged request, including
    // after a crash or timeout, can never authorize a second template send.
    let billingClaim;
    try {
      billingClaim = await whatsappTemplateBillingAdvisory.claimBillingReviewOnce(
        contact.id, req.session?.username, billingReviewBody
      );
    } catch (error) {
      console.warn("WhatsApp billing claim failed:", error?.message);
      return res.status(503).json({
        code: "billing_claim_unavailable",
        error: "Could not safely reserve this one-time billing confirmation. No template was sent.",
      });
    }
    if (!billingClaim.claimed) {
      // Return a fresh review rather than encouraging a retry of the same
      // possibly-delivered WhatsApp message.
      const nextAdvisory = await whatsappTemplateBillingAdvisory.getTemplateBillingAdvisory(contact.id, {
        staffUsername: req.session?.username,
        templates: [resolved.template].map((t) => ({ ...t, sendable: true })),
      });
      return res.status(409).json({
        code: billingClaim.code || "billing_review_already_used",
        error: "This billing confirmation has already been used or expired. Check the conversation for delivery before sending another template.",
        billingAdvisory: nextAdvisory,
      });
    }

    const metadata = {
      name: resolved.template.name,
      language: resolved.template.language,
      category: resolved.template.category,
      components: built.components,
      values: built.values,
      ...(mediaMimeType ? { mediaFormat, mediaFilename } : {}),
      ...(mediaSelectionId ? { mediaSelectionId } : {}),
      templateSignature: whatsappTemplate.templateSignature(resolved.template),
      ...(blastCampaignKeyForMessage
        ? {blastCampaignKey:blastCampaignKeyForMessage}
        : {}),
      billingAcknowledged: true,
      billingEvidenceAtSend: billingReview.evidence,
      billingReviewedAt: billingReview.reviewedAt,
      billingReviewClaimHash: billingClaim.tokenHash,
      marketingConsentConfirmed:
        resolved.template.category === "MARKETING"
          ? true
          : null,
      consentOptInAt,
    };
    // From this point a database error may have committed the message row.
    // Never delete its private attachment on an ambiguous write failure.
    cleanupUnsubmittedMedia = false;
    const prepared = await telegramImmediateAlertRepo.withContactAlertLock(
      contact.id,
      async () => {
        const preparedContact = await prepareStaffSend(
          contact,
          req.session.username
        );
        const saved = await conversationStore.appendMessageForContact(
          preparedContact.id,
          "assistant",
          preview,
          null,
          req.session.username,
          mediaUrl,
          mediaMimeType ? { mimeType: mediaMimeType } : null,
          {
            mediaKey,
            mediaFilename,
            whatsappTemplate: metadata,
            initialDeliveryStatus: "unknown",
            initialDeliveryError:
              "Template send started, but delivery has not been confirmed. Check WhatsApp delivery before reviewing a new template send.",
            publish: false,
          }
        );
        // Staff attention updates return plain contacts rows with no joined
        // WhatsApp sender identity. Keep the verified contact from prepareStaffSend
        // for delivery rather than misrouting primary replies as secondary.
        await finalizeStaffSendState(preparedContact.id, req.session.username);
        return { preparedContact, saved };
      }
    );

    const { preparedContact, saved } = prepared;
    const sendResult = await whatsappTemplate.sendApprovedTemplate(preparedContact, {
      templateName: metadata.name,
      languageCode: metadata.language,
      components: metadata.components,
      expectedOptInAt: metadata.consentOptInAt,
      templateCategory: metadata.category,
      treatmentInterest: templateTreatmentInterest,
      currentMessageId: saved.id,
      ...(blastBeforeProviderDispatch
        ? {beforeProviderDispatch:()=>blastBeforeProviderDispatch(saved.id)}
        : {}),
    });
    const errorText =
      sendResult.error || "WhatsApp did not accept this approved template.";
    const finalMessage = await persistSendOutcome(
      saved,
      sendResult,
      errorText,
      "whatsapp"
    );

    if (sendResult.success) {
      await reconcileAcceptedStaffReplyAttention(preparedContact.id);
      await markLeadContacted(preparedContact.id, req.session.username, sendResult);
    } else if (!(blastBeforeProviderDispatch &&
        sendResult.providerNotAttempted===true &&
        !sendResult.wamid && sendResult.unknown!==true)) {
      await contactsRepo.setDeliveryAttention(
        preparedContact.id,
        `${sendResult.unknown === true ? "Delivery unconfirmed" : "Delivery failed"}: ${publicDeliveryError(errorText)}`,
        saved.id
      );
    }

    res.status(201).json({
      ...finalMessage,
      whatsapp_template: saved.whatsapp_template || metadata,
      delivery_error: publicDeliveryError(finalMessage.delivery_error),
      delivered: sendResult.success,
      template: {
        name: metadata.name,
        language: metadata.language,
        category: metadata.category,
      },
    });
  } catch (err) {
    console.error("Failed to send WhatsApp template:", err);
    res.status(500).json({ error: "Something went wrong sending this WhatsApp template." });
  } finally {
    if (req.file?.path) await fs.unlink(req.file.path).catch(() => {});
    if (mediaKey && cleanupUnsubmittedMedia && !mediaKeyIsShared && !req.body?.mediaSelectionId) {
      await mediaStorage.deleteMedia(mediaKey).catch((err) => {
        console.warn("Could not clean up unsent template media:", err);
      });
    }
  }
});

function isKnownWhatsAppVideoCodecFailure(contact, message) {
  if ((contact?.channel || "whatsapp") !== "whatsapp") return false;
  if (!String(message?.media_mime_type || "").toLowerCase().startsWith("video/")) {
    return false;
  }
  if (message?.delivery_status !== "failed") return false;
  const errorText = String(message?.delivery_error || "");
  return /Video file uploaded with mimetype|(?:videoCodec|audioCodec)\s*=/i.test(errorText);
}

router.post("/:contactId/messages/:messageId/retry", async (req, res) => {
  const contactId = parsePositiveInt(req.params.contactId);
  const messageId = parsePositiveInt(req.params.messageId);
  if (!contactId || !messageId) {
    return res.status(400).json({ error: "Invalid contact or message id." });
  }

  let releaseRetryLock = null;

  try {
    releaseRetryLock = await messagesRepo.acquireMessageRetryLock(messageId);
    if (!releaseRetryLock) {
      return res.status(409).json({ error: "This message is already being retried." });
    }

    const contact = await contactsRepo.getContactById(contactId);
    if (!contact) return res.status(404).json({ error: "Contact not found." });

    // The primary Inbox retry endpoint predates sender-qualified billing.
    // It must never reuse the secondary sender's saved message, primary billing gate, token
    // or temporary media URL, including known failed and unknown deliveries.
    if (contact.channel === "whatsapp" &&
        contact.whatsapp_sender_id != null &&
        contact.whatsapp_sender_key !== process.env.WHATSAPP_PRIMARY_SENDER_KEY) {
      return res.status(409).json({
        code: "secondary_sender_retry_requires_fresh_review",
        error: "secondary WhatsApp messages cannot use the legacy retry path. Check Meta delivery and billing, then compose a new approved message if appropriate.",
      });
    }

    const message = await messagesRepo.getMessageForRetry(contactId, messageId);
    if (!message) return res.status(404).json({ error: "Message not found." });
    if (message.role !== "assistant") {
      return res.status(400).json({ error: "Only outbound messages can be retried." });
    }
    if (!["failed", "unknown"].includes(message.delivery_status)) {
      return res.status(409).json({
        error: "Only failed or unconfirmed messages can be retried.",
      });
    }

    // A generic Retry click does not attest the recording, consent or previous
    // Meta delivery. In particular, an unknown send might have been delivered.
    // Never route an automated recorded follow-up through the staff voice
    // sender without explicit fresh staff action and policy review.
    if (message.is_automated_follow_up === true &&
        ["audio/ogg", "audio/mpeg"].includes(String(message.media_mime_type || "").toLowerCase())) {
      return res.status(409).json({
        code: "automated_voice_retry_requires_manual_review",
        error: "This automated voice note cannot be retried directly. Check the channel's delivery status (especially if unconfirmed), then send a new staff voice note only after reviewing the customer's reply window and consent.",
      });
    }

    // An unknown video send may already have reached Meta even without a
    // message ID. Block generic Retry for both staff and automated videos.
    if (message.delivery_status === "unknown" &&
        String(message.media_mime_type || "").toLowerCase().startsWith("video/")) {
      return res.status(409).json({
        code: "video_delivery_unconfirmed_retry_requires_review",
        error: "This video may already have reached the customer. Verify Meta delivery before composing a new staff video; direct Retry is blocked.",
      });
    }

    // An unknown automated follow-up (including text created from an
    // explicitly rejected social voice attachment) might already have reached
    // the customer. Generic Retry cannot establish non-delivery or opt-in.
    if (message.is_automated_follow_up === true &&
        message.delivery_status === "unknown") {
      return res.status(409).json({
        code: "automated_followup_unknown_retry_requires_review",
        error: "This automated follow-up may already have reached the customer. Review provider delivery and the reply window before composing a new staff message; automatic Retry is blocked.",
      });
    }

    if (message.whatsapp_template?.automatedFreeEntry === true) {
      // A timed-out Meta request may already have reached the customer or
      // incurred a charge. Never reuse an expired signed R2 URL or bypass the
      // one-shot seven-day claim via the general Inbox retry endpoint.
      return res.status(409).json({
        code: "extended_followup_retry_blocked",
        error: "Automatic free-entry templates cannot be retried from Inbox. Review delivery and billing evidence; if a new message is appropriate, choose an approved template and reconfirm the customer's marketing consent.",
      });
    }

    if (message.whatsapp_template) {
      // Retrying a saved template could incur a NEW Meta charge, or duplicate
      // an earlier unknown delivery. Require a fresh template-specific signed
      // billing review in the normal Inbox picker, not the generic Retry API.
      return res.status(409).json({
        code: "template_retry_requires_billing_review",
        error: "WhatsApp templates cannot be retried directly. Check whether Meta already delivered this message, then use Send WhatsApp template to review billing and consent again.",
      });
    }

    const isManualStaffRetry =
      Boolean(message.sent_by_username) &&
      message.is_automated_follow_up !== true &&
      message.is_scheduled_message !== true;
    const retryPurpose =
      message.is_automated_follow_up === true
        ? "marketing"
        : message.sent_by_username &&
            message.is_scheduled_message !== true
          ? whatsappPolicy.manualStaffPurpose(contact)
          : "service";
    if (!(await requireFreeformPolicy(contact, res, retryPurpose))) return;

    if (isKnownWhatsAppVideoCodecFailure(contact, message)) {
      return res.status(409).json({
        error:
          "This saved video was rejected by WhatsApp because its codec is not supported. Please send a new MP4 exported as H.264 video with AAC audio and keep it under 16MB.",
        code: "video_requires_compatible_reupload",
      });
    }

    const performRetrySend = (activeContact) =>
      sendStoredMessage(activeContact, message, {
        purpose: retryPurpose,
        ...(isManualStaffRetry
          ? { requireStaffMode: activeContact.mode === "human" }
          : {}),
      });

    let sendResult;
    let updated;
    let sendContact = contact;

    const executeRetry = async (activeContact) => {
      const result = await performRetrySend(activeContact);
      const errorText = deliveryErrorForSend(
        result,
        result.error || rejectedErrorFor(activeContact),
        message.delivery_error
      );
      const persisted = await persistSendOutcome(
        message,
        result,
        errorText,
        activeContact.channel || "whatsapp"
      );
      return { result, errorText, persisted };
    };

    if (isManualStaffRetry) {
      // Keep only the durable Staff Assist preparation under the shared
      // per-contact alert lock. Provider delivery and persistence can take
      // seconds and must not block unrelated staff actions for this contact.
      const preparedContact = await telegramImmediateAlertRepo.withContactAlertLock(
        contact.id,
        async () => {
          const currentContact = await prepareStaffSend(
            contact,
            req.session.username
          );

          // A failed row is intentionally ignored by the durable Staff Assist
          // guard. Mark this retry unconfirmed before contacting the provider
          // so a process interruption cannot make an ambiguous send look safe
          // to retry blindly.
          const retryPending = await messagesRepo.setDeliveryStatusById(
            message.id,
            "unknown",
            "Retry started; delivery has not been confirmed yet."
          );
          publishDeliveryStatus(retryPending);
          return currentContact;
        }
      );

      const retried = await executeRetry(preparedContact);
      sendResult = retried.result;
      updated = retried.persisted;
      sendContact = preparedContact;

      if (sendResult.success) {
        try {
          sendContact =
            await telegramImmediateAlertRepo.withContactAlertLock(
              preparedContact.id,
              async () =>
                await finalizeStaffSendState(
                  preparedContact.id,
                  req.session.username
                ) || preparedContact
            );
        } catch (finalizeErr) {
          // A successful provider retry must never become a browser-visible
          // failure just because the post-send Staff Assist cleanup contended.
          console.error(
            `Failed to finalize Staff Assist after retry for contact ${preparedContact.id}:`,
            finalizeErr
          );
          sendContact = preparedContact;
        }
      }
    } else {
      const retried = await executeRetry(contact);
      sendResult = retried.result;
      updated = retried.persisted;
    }

    const errorText = deliveryErrorForSend(
      sendResult,
      sendResult.error || rejectedErrorFor(sendContact),
      message.delivery_error
    );

    if (sendResult.success) {
      await reconcileAcceptedStaffReplyAttention(sendContact.id);
      await markLeadContacted(sendContact.id, req.session.username, sendResult);
    } else {
      await contactsRepo.setDeliveryAttention(
        sendContact.id,
        `${sendResult.unknown === true ? "Delivery unconfirmed" : "Delivery failed"}: ${publicDeliveryError(errorText, message.media_mime_type)}`,
        message.id
      );
    }

    res.json({
      ...updated,
      accepted: !!sendResult.success,
      retry_error: sendResult.success ? null : publicDeliveryError(errorText, message.media_mime_type),
    });
  } catch (err) {
    console.error("Failed to retry message:", err);
    res.status(500).json({ error: "Something went wrong retrying this message." });
  } finally {
    if (releaseRetryLock) {
      try {
        await releaseRetryLock();
      } catch (lockErr) {
        console.error("Failed to release message retry lock:", lockErr);
      }
    }
  }
});

async function forwardStoredMessage(sourceMessage, targetContact, username, requestTimings = null) {
  const mimeType = String(sourceMessage.media_mime_type || "").toLowerCase();
  const isSticker = mimeType === "image/webp" && /(?:sent a sticker|forwarded sticker|sticker sent from)/i.test(String(sourceMessage.content || ""));
  if (!sourceMessage.media_key || !mimeType.startsWith("image/") || isSticker) {
    return forwardOtherStoredMessage(sourceMessage, targetContact, username);
  }
  const timings = { ...(requestTimings || inboxMediaTimings()), target: targetContact.id, startedAtMs: Date.now(),
    channel: targetContact.channel || "whatsapp" };
  const startedAt = performance.now();
  const policy = await timedMediaStage(timings, "preflightMs", () =>
    whatsappPolicy.checkFreeformAllowed(targetContact, new Date(), { purpose: whatsappPolicy.manualStaffPurpose(targetContact) }), true);
  if (!policy.allowed) {
    logInboxMediaSummary(timings, { type: "forward_image", contactId: targetContact.id, outcome: "blocked" });
    return { contactId: targetContact.id, delivered: false, policyBlocked: true, code: policy.code || null, error: policy.message };
  }
  const normalizedImage = (targetContact.channel || "whatsapp") === "whatsapp"
    ? await timedMediaStage(timings, "imagePreparationMs", () => prepareStoredInboxImage(sourceMessage))
    : null;
  const sourceContent = String(sourceMessage.content || "");
  const content = /^📷\s*\[[^\]]+sent a photo\]\s*$/iu.test(sourceContent.trim()) ? "" : sourceContent.replace(/^📷\s*/u, "");
  const { preparedContact, saved: initialSaved } = await timedMediaStage(timings, "initialSaveMs", () =>
    telegramImmediateAlertRepo.withContactAlertLock(targetContact.id, async () => {
      const preparedContact = await prepareStaffSend(targetContact, username);
      const saved = await conversationStore.appendMessageForContact(preparedContact.id, "assistant", content, null, username, null,
        { mimeType: sourceMessage.media_mime_type }, { isForwarded: true, publish: false });
      const finalContact = await finalizeStaffSendState(preparedContact.id, username);
      return { preparedContact: finalContact || preparedContact, saved };
    }, undefined, timings), true);
  let saved = initialSaved;
  // One buffered fallback shared by the two operations. Normal image forwards
  // never download bytes, and a copy timeout does not trigger another 10s copy.
  let bufferPromise;
  const fallbackBuffer = () => {
    bufferPromise ||= timedMediaStage(timings, "fallbackDownloadMs", () => mediaStorage.downloadMedia(sourceMessage.media_key));
    return bufferPromise;
  };
  const providerTempPromise = normalizedImage ? Promise.resolve(null) : timedMediaStage(timings, "temporaryCopyMs", () =>
    mediaStorage.copyStoredMediaToTemporary(sourceMessage.media_key, sourceMessage.media_mime_type,
      { contactId: preparedContact.id, expiresSeconds: 10 * 60 }));
  const providerPromise = (async () => {
    if (normalizedImage) {
      return timedMediaStage(timings, "providerMs", () => channelMessaging.sendImageBuffer(preparedContact, normalizedImage.buffer,
        normalizedImage.mimeType, content || undefined, "image.jpg", socialProviderSendOptions(saved, preparedContact, { purpose: whatsappPolicy.manualStaffPurpose(preparedContact), staffForward: true, requestId: timings.requestId, inboxMediaTimings: timings })));
    }
    let preparedTemporaryMedia;
    try {
      preparedTemporaryMedia = await providerTempPromise;
      mediaStorage.scheduleTemporaryMediaDelete(preparedTemporaryMedia.key);
    } catch (err) {
      console.warn(`[Inbox forward] provider R2 copy failed for message ${sourceMessage.id}:`, err);
      if (mediaStorage.isR2RequestTimeoutError(err)) return { success: false, error: "Image preparation timed out before provider submission." };
      let buffer;
      try {
        buffer = await fallbackBuffer();
      } catch (preparationError) {
        console.warn(`[Inbox forward] fallback preparation failed for message ${sourceMessage.id}:`, preparationError);
        return {
          success: false,
          error: "The image could not be prepared for forwarding. No message was submitted. Please try again.",
        };
      }
      return timedMediaStage(timings, "providerMs", () => channelMessaging.sendImageBuffer(preparedContact, buffer,
        sourceMessage.media_mime_type, content || undefined, "image", socialProviderSendOptions(saved, preparedContact, { purpose: whatsappPolicy.manualStaffPurpose(preparedContact), staffForward: true, requestId: timings.requestId, inboxMediaTimings: timings })));
    }
    return timedMediaStage(timings, "providerMs", () => channelMessaging.sendImageByUrl(preparedContact, preparedTemporaryMedia.url,
      content || undefined, socialProviderSendOptions(saved, preparedContact, { purpose: whatsappPolicy.manualStaffPurpose(preparedContact), staffForward: true, requestId: timings.requestId, inboxMediaTimings: timings })));
  })();
  const persistencePromise = (async () => {
    let targetMediaKey;
    try {
      targetMediaKey = await timedMediaStage(timings, "permanentCopyMs", () => normalizedImage
        ? mediaStorage.uploadMedia(normalizedImage.buffer, normalizedImage.mimeType, { contactId: preparedContact.id })
        : mediaStorage.copyStoredMediaToMessage(sourceMessage.media_key, sourceMessage.media_mime_type, { contactId: preparedContact.id }));
    } catch (err) {
      console.warn(`[Inbox forward] permanent R2 copy failed for message ${sourceMessage.id}:`, err);
      if (mediaStorage.isR2RequestTimeoutError(err)) throw err;
      targetMediaKey = await timedMediaStage(timings, "fallbackUploadMs", async () => mediaStorage.uploadMedia(
        normalizedImage?.buffer || await fallbackBuffer(), sourceMessage.media_mime_type, { contactId: preparedContact.id }));
    }
    const updated = await attachInboxMedia(preparedContact.id, saved, targetMediaKey, sourceMessage.media_mime_type, timings);
    if (!updated) {
      // Do not delete on an ambiguous DB update: the key may have committed.
      // Customer lifecycle cleanup also covers unreferenced per-contact objects.
      throw new Error("Forwarded attachment could not be linked to its saved message.");
    }
    return updated;
  })();
  const [persistOutcome, providerOutcome] = await Promise.allSettled([persistencePromise, providerPromise]);
  if (persistOutcome.status === "fulfilled") saved = persistOutcome.value;
  else {
    console.error(`[Inbox forward] attachment persistence failed for message ${saved.id}:`, persistOutcome.reason);
    timings.persistenceIssue = true;
    await flagInboxMediaAttention(preparedContact.id, "Forward send attempted, but attachment history/retry may be unavailable.", timings);
  }
  const sendResult = providerOutcome.status === "fulfilled" ? providerOutcome.value : { success: false, unknown: true,
    error: "Forward delivery could not be confirmed. Check the customer chat before retrying." };
  const finalMessage = await finishInboxMediaSend(saved, sendResult, preparedContact, username, timings);
  timings.totalMs = Math.round(performance.now() - startedAt);
  logInboxMediaSummary(timings, { type: "forward_image", contactId: preparedContact.id,
    outcome: timings.outcome, sourceMessageId: sourceMessage.id });
  if (verboseInboxMediaLogs()) console.info("[Inbox forward timing]", JSON.stringify({ ...timings, source: sourceMessage.id, target: preparedContact.id,
    persistence: persistOutcome.status, outcome: timings.outcome }));
  return { contactId: preparedContact.id, delivered: sendResult.success, deliveryUnknown: sendResult.unknown === true || sendResult.ambiguous === true,
    error: sendResult.success ? null : publicDeliveryError(sendResult.error), message: { ...finalMessage, delivery_error: publicDeliveryError(finalMessage.delivery_error), is_forwarded: true } };
}

async function forwardOtherStoredMessage(sourceMessage, targetContact, username) {
  const forwardStartedAt = Date.now();
  const policy = await whatsappPolicy.checkFreeformAllowed(targetContact, new Date(), {
    purpose: whatsappPolicy.manualStaffPurpose(targetContact),
  });
  if (!policy.allowed) {
    return {
      contactId: targetContact.id,
      delivered: false,
      policyBlocked: true,
      code: policy.code || null,
      error: policy.message || "Messaging is not currently allowed for this contact.",
    };
  }

  const sourceMimeType = String(sourceMessage.media_mime_type || "").toLowerCase();
  const sourceContent = String(sourceMessage.content || "");
  const sourceIsSticker =
    sourceMimeType === "image/webp" &&
    /(?:sent a sticker|forwarded sticker|sticker sent from)/i.test(sourceContent);
  let forwardedContent = sourceContent;
  if (sourceIsSticker) {
    forwardedContent = "🙂 [Forwarded sticker]";
  } else if (
    sourceMimeType.startsWith("image/") &&
    /^📷\s*\[[^\]]+sent a photo\]\s*$/iu.test(sourceContent.trim())
  ) {
    forwardedContent = "";
  } else if (sourceMimeType.startsWith("image/")) {
    forwardedContent = sourceContent.replace(/^📷\s*/u, "");
  }

  let targetMediaKey = null;
  let mediaCopyMs = null;
  if (sourceMessage.media_key) {
    const copyStartedAt = Date.now();
    try {
      targetMediaKey = await mediaStorage.copyStoredMediaToMessage(
        sourceMessage.media_key,
        sourceMessage.media_mime_type,
        { contactId: targetContact.id }
      );
      mediaCopyMs = Date.now() - copyStartedAt;
    } catch (copyErr) {
      // A copied video/document must still have a durable target key before
      // provider delivery. Download once and re-upload to the target contact
      // instead of relying on an in-memory attachment that stored-media send
      // paths cannot address.
      console.warn(
        `[Inbox forward] R2 server-side copy failed for message ${sourceMessage.id}; falling back to buffered re-upload:`,
        copyErr
      );
      const buffer = await mediaStorage.downloadMedia(sourceMessage.media_key);
      targetMediaKey = await mediaStorage.uploadMedia(
        buffer,
        sourceMessage.media_mime_type,
        { contactId: targetContact.id }
      );
      mediaCopyMs = Date.now() - copyStartedAt;
    }
  }

  // Historical URL-only image rows can predate media_mime_type. The stored
  // send path already treats media_url as an image, so persist the same
  // conservative image classification on the forwarded staff row. This lets
  // the Strict RM0 staff-media guard audit the row without authorizing any new
  // media source or automated path.
  const legacyUrlImage =
    !targetMediaKey &&
    Boolean(sourceMessage.media_url) &&
    (!sourceMimeType || sourceMimeType.startsWith("image/"));
  const forwardedMimeType = targetMediaKey
    ? sourceMessage.media_mime_type
    : legacyUrlImage
      ? (sourceMessage.media_mime_type || "image/jpeg")
      : null;

  let prepared;
  try {
    prepared = await telegramImmediateAlertRepo.withContactAlertLock(
      targetContact.id,
      async () => {
        const preparedContact = await prepareStaffSend(targetContact, username);
        const saved = await conversationStore.appendMessageForContact(
          preparedContact.id,
          "assistant",
          forwardedContent,
          null,
          username,
          sourceMessage.media_url || null,
          forwardedMimeType ? { mimeType: forwardedMimeType } : null,
          {
            isForwarded: true,
            mediaKey: targetMediaKey,
            mediaFilename: sourceMessage.media_filename || null,
          }
        );
        const finalContact =
          await finalizeStaffSendState(preparedContact.id, username);
        return { preparedContact: finalContact || preparedContact, saved };
      }
    );
  } catch (err) {
    if (targetMediaKey) {
      await mediaStorage.deleteMedia(targetMediaKey).catch((cleanupErr) => {
        console.error(
          `Failed to clean up copied forward media ${targetMediaKey}:`,
          cleanupErr
        );
      });
    }
    throw err;
  }

  const { preparedContact, saved } = prepared;
  const messageForSend = {
    ...sourceMessage,
    id: saved.id,
    contact_id: saved.contact_id,
    content: forwardedContent,
    media_key: targetMediaKey,
    media_mime_type: forwardedMimeType || sourceMessage.media_mime_type,
    media_base64: null,
    delivery_error: null,
    reply_to_provider_message_id: null,
    is_forwarded: true,
  };

  const providerStartedAt = Date.now();
  // A forwarded text to the secondary number MUST use its sender-scoped
  // ledger/Cloud API transport, never the legacy primary WhatsApp sender.
  // The separate staff-forward origin does not grant general Inbox sending.
  const secondaryTarget = preparedContact.channel === "whatsapp" &&
    preparedContact.whatsapp_sender_id != null &&
    preparedContact.whatsapp_sender_key === "neutro_secondary";
  const textOnly = !messageForSend.media_key &&
    !messageForSend.media_url && !messageForSend.media_mime_type;
  const sendResult = secondaryTarget && textOnly
    ? await sendSecondaryStaffText({
        contact: preparedContact,
        messageId: saved.id,
        text: forwardedContent,
        origin: "staff_forward",
      })
    : await sendStoredMessage(preparedContact, messageForSend, {
        purpose: whatsappPolicy.manualStaffPurpose(preparedContact),
        staffForward: true,
      });
  const providerMs = Date.now() - providerStartedAt;

  const errorText = deliveryErrorForSend(
    sendResult,
    sendResult.error || rejectedErrorFor(preparedContact)
  );
  const finalMessage = await persistSendOutcome(
    saved,
    sendResult,
    errorText,
    preparedContact.channel || "whatsapp"
  );

  if (sendResult.success) {
    await reconcileAcceptedStaffReplyAttention(preparedContact.id);
    await markLeadContacted(preparedContact.id, username, sendResult);
  } else {
    const deliveryUnknown =
      sendResult.unknown === true || sendResult.ambiguous === true;
    await contactsRepo.setDeliveryAttention(
      preparedContact.id,
      `${deliveryUnknown ? "Delivery unconfirmed" : "Delivery failed"}: ${publicDeliveryError(errorText)}`,
      saved.id
    );
  }

  const totalMs = Date.now() - forwardStartedAt;
  if (verboseInboxMediaLogs() && sourceMimeType.startsWith("image/") && totalMs >= 1000) {
    console.info(
      `[Inbox forward timing] source=${sourceMessage.id} target=${preparedContact.id} copy=${mediaCopyMs ?? "n/a"}ms provider=${providerMs}ms total=${totalMs}ms`
    );
  }

  return {
    contactId: preparedContact.id,
    delivered: sendResult.success,
    deliveryUnknown:
      sendResult.unknown === true || sendResult.ambiguous === true,
    error: sendResult.success ? null : publicDeliveryError(errorText),
    message: {
      ...finalMessage,
      delivery_error: publicDeliveryError(finalMessage.delivery_error),
      is_forwarded: true,
    },
  };
}

router.post("/:contactId/messages/:messageId/forward", async (req, res) => {
  const requestTimings = inboxMediaTimings(req);
  res.set("X-Inbox-Request-Id", requestTimings.requestId);
  try {
    const sourceContactId = parsePositiveInt(req.params.contactId);
    const sourceMessageId = parsePositiveInt(req.params.messageId);
    if (!sourceContactId || !sourceMessageId) {
      return res.status(400).json({ error: "Invalid message." });
    }

    const requestedTargets = Array.isArray(req.body?.targetContactIds)
      ? req.body.targetContactIds
      : [];
    const targetContactIds = [
      ...new Set(requestedTargets.map(parsePositiveInt).filter(Boolean)),
    ];
    if (!targetContactIds.length) {
      return res.status(400).json({ error: "Choose at least one conversation to forward to." });
    }
    if (targetContactIds.length > 10) {
      return res.status(400).json({ error: "You can forward to up to 10 conversations at a time." });
    }

    const sourceMessage = await timedMediaStage(requestTimings, "sourceLookupMs", () => messagesRepo.getMessageForForward(
      sourceContactId,
      sourceMessageId
    ), true);
    if (!sourceMessage) {
      return res.status(404).json({ error: "Message not found." });
    }
    const hasForwardableContent =
      Boolean(String(sourceMessage.content || "").trim()) ||
      Boolean(sourceMessage.media_key) ||
      Boolean(sourceMessage.media_url);
    if (!hasForwardableContent) {
      return res.status(400).json({ error: "This message cannot be forwarded." });
    }

    const sourceContact = await contactsRepo.getContactById(sourceContactId);
    if (!sourceContact) return res.status(404).json({ error:"Source conversation not found." });
    const targetChecks = await Promise.all(
      targetContactIds.map(async (contactId) => {
        const allowed = await canAccessContact(req.user, contactId);
        if (!allowed) return { contactId, allowed: false, target: null };
        return {
          contactId,
          allowed: true,
          target: await contactsRepo.getContactById(contactId),
        };
      })
    );

    if (targetChecks.some((item) => !item.allowed)) {
      return res.status(403).json({
        error: "One of the selected conversations is not assigned to you.",
      });
    }
    if (targetChecks.some((item) => !item.target)) {
      return res.status(404).json({
        error: "One of the selected conversations no longer exists.",
      });
    }

    const targets = targetChecks.map((item) => item.target);
    if (targets.some(target => !canForwardBetweenInboxContacts(sourceContact, target))) {
      return res.status(409).json({
        code:"cross_business_forward_disallowed",
        error:"Forwarding is only allowed within the same WhatsApp number or the explicitly approved Neutro primary/secondary pair.",
      });
    }
    if (
      sourceMessage.media_key &&
      isInboxDocumentMimeType(sourceMessage.media_mime_type)
    ) {
      const unsupportedTargets = targets.filter(
        (target) => (target.channel || "whatsapp") !== "whatsapp"
      );
      if (unsupportedTargets.length) {
        return res.status(400).json({
          error: "Documents can only be forwarded to WhatsApp conversations.",
          code: "document_forward_channel_unsupported",
        });
      }
    }

    const queuedAt = performance.now();
    const results = await mapWithConcurrency(targets, 3, async (target) => {
      try {
        return await forwardStoredMessage(
          sourceMessage,
          target,
          req.session.username,
          { ...requestTimings, targetQueueWaitMs: Math.round(performance.now() - queuedAt) }
        );
      } catch (err) {
        console.error(
          `Failed to forward message ${sourceMessageId} to contact ${target.id}:`,
          err
        );
        return {
          contactId: target.id,
          delivered: false,
          error: "Something went wrong forwarding this message.",
        };
      }
    });

    const deliveredCount = results.filter((result) => result.delivered).length;
    res.status(200).json({
      deliveredCount,
      requestedCount: results.length,
      results,
    });
  } catch (err) {
    console.error("Failed to forward Inbox message:", err);
    res.status(500).json({ error: "Something went wrong forwarding this message." });
  }
});

router.post("/:contactId/messages", async (req, res) => {
  try {
    const contact = await contactsRepo.getContactById(req.params.contactId);
    if (!contact) return res.status(404).json({ error: "Contact not found." });

    const { text, replyToMessageId } = req.body || {};
    if (!text || !text.trim()) {
      return res.status(400).json({ error: "Message text is required." });
    }
    const reply = await resolveReplyTarget(contact, replyToMessageId, res);
    if (!reply.ok) return;
    const replyTarget = reply.target;
    if (!(await requireFreeformPolicy(contact, res, whatsappPolicy.manualStaffPurpose(contact)))) return;

    const prepared = await telegramImmediateAlertRepo.withContactAlertLock(
      contact.id,
      async () => {
        const preparedContact = await prepareStaffSend(
          contact,
          req.session.username
        );
        const saved = await conversationStore.appendMessageForContact(
          preparedContact.id,
          "assistant",
          text.trim(),
          null,
          req.session.username,
          null,
          null,
          {
            replyToProviderMessageId: replyTarget?.whatsapp_message_id || null,
          }
        );
        // Staff attention updates return plain contacts rows with no joined
        // WhatsApp sender identity. Keep the verified contact from prepareStaffSend
        // for delivery rather than misrouting primary replies as secondary.
        await finalizeStaffSendState(preparedContact.id, req.session.username);
        return { preparedContact, saved };
      }
    );

    const { preparedContact, saved } = prepared;
    // Sender-qualified staff text sends can never fall through to the
    // primary Neutro WhatsApp Cloud API client. Unknown scoped senders are
    // rejected by the separately gated secondary dispatcher.
    const secondaryConversation = preparedContact.channel === "whatsapp" &&
      preparedContact.whatsapp_sender_id != null &&
      preparedContact.whatsapp_sender_key !== process.env.WHATSAPP_PRIMARY_SENDER_KEY;
    const sendResult = secondaryConversation
      ? await sendSecondaryStaffText({
          contact: preparedContact,
          messageId: saved.id,
          text: text.trim(),
          replyToProviderMessageId: replyTarget?.whatsapp_message_id || null,
        })
      : await channelMessaging.sendText(
          preparedContact,
          text.trim(),
          socialProviderSendOptions(saved, preparedContact, {
            purpose: whatsappPolicy.manualStaffPurpose(preparedContact),
            replyToProviderMessageId: replyTarget?.whatsapp_message_id || null,
          })
        );
    const errorText = deliveryErrorForSend(
      sendResult,
      sendResult.error || rejectedErrorFor(preparedContact)
    );
    const finalMessage = await persistSendOutcome(
      saved,
      sendResult,
      errorText,
      preparedContact.channel || "whatsapp"
    );
    if (!sendResult.success) {
      await contactsRepo.setDeliveryAttention(
        preparedContact.id,
        `${sendResult.unknown === true || sendResult.ambiguous === true ? "Delivery unconfirmed" : "Delivery failed"}: ${publicDeliveryError(errorText)}`,
        saved.id
      );
    } else {
      await reconcileAcceptedStaffReplyAttention(preparedContact.id);
      await markLeadContacted(preparedContact.id, req.session.username, sendResult);
    }

    // Staff may finalize a specific booking in chat. Only an unambiguous,
    // dated confirmation accepted by the messaging provider may update CRM.
    // Never turn an availability question or ambiguous send into a booking.
    let bookingSyncWarning = null;
    let bookingSynced = false;
    if (sendResult.success) {
      const explicitBookingConfirmation =
        /(?:已确认|已確認|确认成功|確認成功|appointment confirmed|booking confirmed|booked)/iu.test(text.trim()) &&
        /(?:预约|預約|appointment|booking|temujanji)/iu.test(text.trim());
      try {
        const synchronized = await recordStaffConfirmedBooking(preparedContact.id, text.trim(), { providerAccepted: true, messageId: finalMessage.id });
        bookingSynced = Boolean(synchronized);
        if (explicitBookingConfirmation && !bookingSynced) {
          bookingSyncWarning = "Appointment message sent, but it was not recorded as confirmed. Please enter the verified date/time in Pipeline.";
        }
      } catch (bookingSyncError) {
        console.error("Failed to sync staff chat booking confirmation:", bookingSyncError);
        // Provider accepted this outbound message; a durable local message
        // record will be revisited without another WhatsApp send.
        if (isProactiveAppointmentReminder(text.trim())) staffReminderRecovery.wake();
        bookingSyncWarning = "Appointment message sent, but booking could not be saved to CRM. Please confirm it in Pipeline.";
      }
    }

    res.status(201).json({
      bookingSynced,
      ...(bookingSyncWarning ? { bookingSyncWarning } : {}),
      ...finalMessage,
      delivery_error: publicDeliveryError(finalMessage.delivery_error),
      delivered: sendResult.success,
      delivery_unknown:
        sendResult.unknown === true || sendResult.ambiguous === true,
    });
  } catch (err) {
    console.error("Failed to send staff message:", err);
    res.status(500).json({ error: "Something went wrong sending this message." });
  }
});

function handleImageUpload(req, res, next) {
  req.inboxMediaTimings = inboxMediaTimings(req);
  res.set("X-Inbox-Request-Id", req.inboxMediaTimings.requestId);
  trackInboxMediaResponse(req, res, "image", req.inboxMediaTimings);
  if (verboseInboxMediaLogs()) console.info("[Inbox media stage]", JSON.stringify({ requestId: req.inboxMediaTimings.requestId, stage: "receiveMs", status: "started" }));
  const receiveStartedAt = Date.now();
  upload.single("image")(req, res, (err) => {
    req.inboxImageReceiveMs = Date.now() - receiveStartedAt;
    req.inboxMediaTimings.receiveMs = req.inboxImageReceiveMs;
    req.inboxMediaTimings.bytes = req.file?.size ?? null;
    if (!err) return next();

    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({ error: "Image is too large. Please choose a file under 16MB." });
    }
    return res.status(400).json({ error: err.message || "Failed to upload image." });
  });
}

function handleVoiceUpload(req, res, next) {
  voiceUpload.single("voice")(req, res, (err) => {
    if (!err) return next();

    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({ error: "Voice recording is too large. Please keep it under 16MB." });
    }
    return res.status(400).json({ error: err.message || "Failed to upload voice recording." });
  });
}

function handleVideoUpload(req, res, next) {
  req.inboxMediaTimings = inboxMediaTimings(req);
  res.set("X-Inbox-Request-Id", req.inboxMediaTimings.requestId);
  trackInboxMediaResponse(req, res, "video", req.inboxMediaTimings);
  inboxVideoUpload.single("video")(req, res, (err) => {
    req.inboxMediaTimings.bytes = req.file?.size ?? null;
    if (!err) return next();
    if (req.file?.path) fs.unlink(req.file.path).catch(() => {});
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({
        error: "Video is too large for WhatsApp. Please choose an H.264/AAC MP4 under 16MB. Automatic compression is disabled on this server.",
      });
    }
    return res.status(400).json({ error: err.message || "Failed to upload video." });
  });
}

function handleDocumentUpload(req, res, next) {
  req.inboxMediaTimings = inboxMediaTimings(req);
  res.set("X-Inbox-Request-Id", req.inboxMediaTimings.requestId);
  trackInboxMediaResponse(req, res, "document", req.inboxMediaTimings);
  inboxDocumentUpload.single("document")(req, res, (err) => {
    req.inboxMediaTimings.bytes = req.file?.size ?? null;
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({ error: "Document is too large. Please keep it under 16MB." });
    }
    return res.status(400).json({ error: err.message || "Failed to upload document." });
  });
}

router.post("/:contactId/media", handleImageUpload, async (req, res) => {
  const routeStartedAt = Date.now();
  const timings = req.inboxMediaTimings || inboxMediaTimings(req);

  try {
    const contact = await timedMediaStage(timings, "contactLookupMs", () => contactsRepo.getContactById(req.params.contactId), true);
    if (!contact) return res.status(404).json({ error: "Contact not found." });

    if (!req.file) {
      return res.status(400).json({ error: "An image file is required." });
    }

    const channel = contact.channel || "whatsapp";
    const isWhatsApp = channel === "whatsapp";

    if (isWhatsApp) {
      const mimeType = String(req.file.mimetype || "").toLowerCase();
      if (!WHATSAPP_IMAGE_MIME_TYPES.has(mimeType)) {
        return res.status(400).json({
          error: "WhatsApp images must be JPEG or PNG.",
          code: "unsupported_whatsapp_image_type",
        });
      }
      if (req.file.size > WHATSAPP_IMAGE_MAX_BYTES) {
        return res.status(400).json({
          error: "WhatsApp images must be 5MB or smaller.",
          code: "whatsapp_image_too_large",
        });
      }
    }

    const reply = await timedMediaStage(timings, "replyLookupMs", () => resolveReplyTarget(contact, req.body?.replyToMessageId, res), true);
    if (!reply.ok) return;
    const replyTarget = reply.target;
    if (!(await timedMediaStage(timings, "policyMs", () => requireFreeformPolicy(contact, res, whatsappPolicy.manualStaffPurpose(contact)), true))) return;

    const caption = (req.body?.caption || "").trim();
    let preparedContact;
    let saved;
    let sendResult;
    let r2PersistMs = null;
    let providerSendMs = null;

    if (isWhatsApp) {
      // Save a lightweight message row before any provider call so a successful
      // WhatsApp send can never become an orphaned conversation event. The
      // expensive R2 write and Meta media upload then run in parallel.
      const prepared = await timedMediaStage(timings, "initialSaveMs", () => telegramImmediateAlertRepo.withContactAlertLock(
        contact.id,
        async () => {
          const initialContact = await prepareStaffSend(
            contact,
            req.session.username
          );
          const initialSaved = await conversationStore.appendMessageForContact(
            initialContact.id,
            "assistant",
            caption,
            null,
            req.session.username,
            null,
            { mimeType: req.file.mimetype },
            {
              publish: false,
              replyToProviderMessageId: replyTarget?.whatsapp_message_id || null,
            }
          );
          const finalContact =
            await finalizeStaffSendState(initialContact.id, req.session.username);
          return {
            preparedContact: finalContact || initialContact,
            saved: initialSaved,
          };
        }, undefined, timings
      ), true);

      preparedContact = prepared.preparedContact;
      saved = prepared.saved;
      const sendOptions = socialProviderSendOptions(saved, preparedContact, {
        purpose: whatsappPolicy.manualStaffPurpose(preparedContact),
        replyToProviderMessageId: replyTarget?.whatsapp_message_id || null,
        requestId: timings.requestId,
        inboxMediaTimings: timings,
      });

      const r2StartedAt = Date.now();
      const persistPromise = timedMediaStage(timings, "r2Ms", () => mediaStorage.uploadMedia(req.file.buffer, req.file.mimetype, {
          contactId: preparedContact.id,
        }))
        .then(
          (mediaKey) => {
            r2PersistMs = Date.now() - r2StartedAt;
            return mediaKey;
          },
          (err) => {
            r2PersistMs = Date.now() - r2StartedAt;
            throw err;
          }
        );

      const providerStartedAt = Date.now();
      const providerPromise = timedMediaStage(timings, "providerMs", () => channelMessaging.sendImageBuffer(
          preparedContact,
          req.file.buffer,
          req.file.mimetype,
          caption || undefined,
          req.file.originalname || "image",
          sendOptions
        ))
        .then(
          (result) => {
            providerSendMs = Date.now() - providerStartedAt;
            return result;
          },
          (err) => {
            providerSendMs = Date.now() - providerStartedAt;
            throw err;
          }
        );

      const [persistOutcome, providerOutcome] = await Promise.allSettled([
        persistPromise,
        providerPromise,
      ]);

      let mediaKey = null;
      if (persistOutcome.status === "fulfilled") {
        mediaKey = persistOutcome.value;
      } else if (mediaStorage.isR2RequestTimeoutError(persistOutcome.reason)) {
        // A timed-out R2 write is already a bounded 10s wait. Do not
        // immediately perform the same slow operation again while the staff
        // member is waiting for the send result.
        console.warn(
          `[Inbox image] R2 persistence timed out for contact ${preparedContact.id}; skipping immediate retry.`
        );
      } else {
        console.warn(
          `[Inbox image] initial R2 persistence failed for contact ${preparedContact.id}; retrying once:`,
          persistOutcome.reason
        );
        try {
          mediaKey = await mediaStorage.uploadMedia(
            req.file.buffer,
            req.file.mimetype,
            { contactId: preparedContact.id }
          );
          r2PersistMs = Date.now() - r2StartedAt;
        } catch (persistErr) {
          console.error(
            `[Inbox image] R2 persistence failed after retry for contact ${preparedContact.id}:`,
            persistErr
          );
        }
      }

      let mediaAttached = false;
      if (mediaKey) {
        for (let attempt = 1; attempt <= 2 && !mediaAttached; attempt += 1) {
          try {
            saved =
              (await timedMediaStage(timings, "mediaAttachMs", () => conversationStore.attachStoredMediaForContact(
                preparedContact.id,
                saved.id,
                mediaKey,
                req.file.mimetype
              ), true)) || saved;
            // Attachment updates return a lightweight portal row. The R2 key
            // is deliberately omitted; this flag confirms it was persisted.
            mediaAttached = saved.has_media_attachment === true;
          } catch (attachErr) {
            console.error(
              `[Inbox image] failed to attach R2 media key to message ${saved.id} (attempt ${attempt}/2):`,
              attachErr
            );
          }
        }
      }

      if (!mediaAttached) {
        // Never turn a successful provider send into a browser-visible 500 just
        // because the post-upload DB attachment update had a transient problem.
        // Surface the lightweight row and flag attention instead.
        realtimeEvents.publish("conversation_changed", {
          contactId: preparedContact.id,
          messageId: saved.id,
          message: saved,
          reason: "message",
        });
      }

      sendResult =
        providerOutcome.status === "fulfilled"
          ? providerOutcome.value
          : {
              success: false,
              unknown: true,
              wamid: null,
              error:
                providerOutcome.reason?.message ||
                "WhatsApp image send failed unexpectedly.",
            };

      if (!mediaKey || !mediaAttached) {
        timings.persistenceIssue = true;
        try {
          await flagInboxMediaAttention(
            preparedContact.id,
            mediaKey
              ? "Image was sent, but its stored attachment could not be linked to the message. History/retry may be unavailable."
              : "Image storage failed after send attempt; attachment history/retry may be unavailable.", timings
          );
        } catch (attentionErr) {
          console.error(
            `[Inbox image] failed to flag media persistence attention for contact ${preparedContact.id}:`,
            attentionErr
          );
        }
      }
    } else {
      // Keep the existing social-channel path unchanged. Those providers have
      // different attachment semantics and already rely on stored media.
      const prepared = await timedMediaStage(timings, "initialSaveMs", () => telegramImmediateAlertRepo.withContactAlertLock(
        contact.id,
        async () => {
          const initialContact = await prepareStaffSend(
            contact,
            req.session.username
          );
          const initialSaved = await conversationStore.appendMessageForContact(
            initialContact.id,
            "assistant",
            caption,
            null,
            req.session.username,
            null,
            { mimeType: req.file.mimetype, buffer: req.file.buffer },
            {
              replyToProviderMessageId: replyTarget?.whatsapp_message_id || null,
            }
          );
          const finalContact =
            await finalizeStaffSendState(initialContact.id, req.session.username);
          return {
            preparedContact: finalContact || initialContact,
            saved: initialSaved,
          };
        }, undefined, timings
      ), true);

      preparedContact = prepared.preparedContact;
      saved = prepared.saved;
      const providerStartedAt = Date.now();
      sendResult = await channelMessaging.sendImageBuffer(
        preparedContact,
        req.file.buffer,
        req.file.mimetype,
        caption || undefined,
        req.file.originalname || "image",
        socialProviderSendOptions(saved, preparedContact, {
          purpose: whatsappPolicy.manualStaffPurpose(preparedContact),
          replyToProviderMessageId: replyTarget?.whatsapp_message_id || null,
          requestId: timings.requestId,
          inboxMediaTimings: timings,
        })
      );
      providerSendMs = Date.now() - providerStartedAt;
    }

    const finalMessage = await finishInboxMediaSend(saved, sendResult, preparedContact, req.session.username, timings);

    const totalRouteMs = Date.now() - routeStartedAt;
    if (verboseInboxMediaLogs() && (
      totalRouteMs >= 2000 ||
      Number(req.inboxImageReceiveMs || 0) >= 1500 ||
      Number(r2PersistMs || 0) >= 1500 ||
      Number(providerSendMs || 0) >= 1500
    )) {
      console.info(
        "[Inbox image timing]", JSON.stringify({ ...timings, contact: preparedContact.id, bytes: req.file.size,
          r2Ms: r2PersistMs, providerMs: providerSendMs, routeMs: totalRouteMs })
      );
    }

    res.status(201).json({
      ...finalMessage,
      delivery_error: publicDeliveryError(finalMessage.delivery_error),
      delivered: sendResult.success,
      delivery_unknown:
        sendResult.unknown === true || sendResult.ambiguous === true,
    });
  } catch (err) {
    console.error("Failed to send staff image:", err);
    res.status(500).json({ error: "Something went wrong sending this image." });
  }
});

router.post("/:contactId/video", handleVideoUpload, async (req, res) => {
  const timings = req.inboxMediaTimings || inboxMediaTimings(req);
  try {
    const contact = await timedMediaStage(
      timings,
      "contactLookupMs",
      () => contactsRepo.getContactById(req.params.contactId),
      true
    );
    if (!contact) return res.status(404).json({ error: "Contact not found." });
    if (!req.file?.path) {
      return res.status(400).json({ error: "A video is required." });
    }

    const reply = await timedMediaStage(
      timings,
      "replyLookupMs",
      () => resolveReplyTarget(contact, req.body?.replyToMessageId, res),
      true
    );
    if (!reply.ok) return;
    if (!(await timedMediaStage(
      timings,
      "policyMs",
      () => requireFreeformPolicy(contact, res, whatsappPolicy.manualStaffPurpose(contact)),
      true
    ))) return;

    const videoFilename = normalizedInboxVideoFilename(req.file.originalname);
    const preparedVideo = await timedMediaStage(
      timings,
      "videoPreparationMs",
      () => followUpVideoPreparation.prepareFollowUpVideoFile(req.file.path, {
        originalBytes: req.file.size,
        // Validation only. Never transcode/compress video inside the live web
        // service; incompatible files are rejected before R2/provider upload.
        ensureWhatsAppCompatible: true,
      })
    );
    let mediaKey = null;
    let videoMessagePersisted = false;
    let prepared;
    try {
      mediaKey = await timedMediaStage(
        timings,
        "r2Ms",
        () => mediaStorage.uploadMedia(preparedVideo.buffer, "video/mp4", {
          contactId: contact.id,
        })
      );
      // The provider send below reads the durable R2 object. Drop our reference
      // to the uploaded Buffer before the provider path loads the stored copy.
      preparedVideo.buffer = null;

      prepared = await timedMediaStage(
        timings,
        "initialSaveMs",
        () => telegramImmediateAlertRepo.withContactAlertLock(
          contact.id,
          async () => {
            const currentContact = await contactsRepo.getContactById(contact.id);
            if (!currentContact) throw new Error("Contact disappeared before the video could be sent.");
            const preparedContact = await prepareStaffSend(currentContact, req.session.username);
            const saved = await conversationStore.appendMessageForContact(
              preparedContact.id,
              "assistant",
              String(req.body?.caption || "").trim(),
              null,
              req.session.username,
              null,
              { mimeType: "video/mp4" },
              {
                mediaKey,
                mediaFilename: videoFilename,
                replyToProviderMessageId: reply.target?.whatsapp_message_id || null,
              }
            );
            videoMessagePersisted = true;

            let finalContact = preparedContact;
            try {
              finalContact =
                await finalizeStaffSendState(preparedContact.id, req.session.username) ||
                preparedContact;
            } catch (finalizeErr) {
              console.error(
                `Failed to finalize Staff Assist before video send for contact ${preparedContact.id}:`,
                finalizeErr
              );
            }
            return { preparedContact: finalContact, saved };
          },
          undefined,
          timings
        ),
        true
      );
    } catch (err) {
      if (mediaKey && !videoMessagePersisted) {
        await mediaStorage.deleteMedia(mediaKey).catch((cleanupErr) => {
          console.error(`Failed to clean up unsaved staff video media ${mediaKey}:`, cleanupErr);
        });
      }
      throw err;
    }

    const sendResult = await timedMediaStage(
      timings,
      "providerMs",
      () => channelMessaging.sendVideoByStoredKey(
        prepared.preparedContact,
        mediaKey,
        String(req.body?.caption || "").trim() || undefined,
        videoFilename,
        socialProviderSendOptions(prepared.saved, prepared.preparedContact, {
          purpose: whatsappPolicy.manualStaffPurpose(prepared.preparedContact),
          replyToProviderMessageId: reply.target?.whatsapp_message_id || null,
          requestId: timings.requestId,
          inboxMediaTimings: timings,
        })
      )
    );

    const finalMessage = await finishInboxMediaSend(
      prepared.saved,
      sendResult,
      prepared.preparedContact,
      req.session.username,
      timings
    );
    res.status(201).json({
      ...finalMessage,
      compressed: preparedVideo.compressed === true,
      transcoded: preparedVideo.transcoded === true,
      original_bytes: preparedVideo.originalBytes,
      stored_bytes: preparedVideo.storedBytes,
      delivery_error: publicDeliveryError(finalMessage.delivery_error, finalMessage.media_mime_type),
      delivered: sendResult.success,
      delivery_unknown: sendResult.unknown === true || sendResult.ambiguous === true,
    });
  } catch (err) {
    console.error("Failed to send staff video:", err);
    const clientErrors = new Set([
      "INVALID_FOLLOW_UP_VIDEO",
      "WHATSAPP_VIDEO_TOO_LARGE",
      "WHATSAPP_VIDEO_CODEC_UNSUPPORTED",
    ]);
    res.status(clientErrors.has(err?.code) ? 400 : 500).json({
      error: err?.message || "Something went wrong sending this video.",
      code: err?.code || null,
    });
  } finally {
    if (req.file?.path) await fs.unlink(req.file.path).catch(() => {});
  }
});

router.post("/:contactId/document", handleDocumentUpload, async (req, res) => {
  const timings = req.inboxMediaTimings || inboxMediaTimings(req);
  try {
    const contact = await timedMediaStage(
      timings,
      "contactLookupMs",
      () => contactsRepo.getContactById(req.params.contactId),
      true
    );
    if (!contact) return res.status(404).json({ error: "Contact not found." });
    if ((contact.channel || "whatsapp") !== "whatsapp") {
      return res.status(400).json({
        error: "Document attachments are currently supported for WhatsApp conversations only.",
        code: "document_channel_unsupported",
      });
    }
    if (!req.file?.buffer) {
      return res.status(400).json({ error: "A document file is required." });
    }

    const reply = await timedMediaStage(
      timings,
      "replyLookupMs",
      () => resolveReplyTarget(contact, req.body?.replyToMessageId, res),
      true
    );
    if (!reply.ok) return;
    if (!(await timedMediaStage(
      timings,
      "policyMs",
      () => requireFreeformPolicy(contact, res, whatsappPolicy.manualStaffPurpose(contact)),
      true
    ))) return;

    aiReplyCancellation.cancelForContact(contact);
    const mimeType = normalizedInboxDocumentMimeType(req.file);
    const documentFilename = safeInboxFilename(
      req.file.originalname,
      documentFilenameForMimeType(mimeType)
    );
    const caption = String(req.body?.caption || "").trim();
    let mediaKey = null;
    let documentMessagePersisted = false;
    let prepared;
    try {
      mediaKey = await timedMediaStage(
        timings,
        "r2Ms",
        () => mediaStorage.uploadMedia(req.file.buffer, mimeType, { contactId: contact.id })
      );

      prepared = await timedMediaStage(
        timings,
        "initialSaveMs",
        () => telegramImmediateAlertRepo.withContactAlertLock(
          contact.id,
          async () => {
            const currentContact = await contactsRepo.getContactById(contact.id);
            if (!currentContact) throw new Error("Contact disappeared before the document could be sent.");
            const preparedContact = await prepareStaffSend(currentContact, req.session.username);
            const saved = await conversationStore.appendMessageForContact(
              preparedContact.id,
              "assistant",
              caption,
              null,
              req.session.username,
              null,
              { mimeType },
              {
                mediaKey,
                mediaFilename: documentFilename,
                replyToProviderMessageId: reply.target?.whatsapp_message_id || null,
              }
            );
            documentMessagePersisted = true;

            let finalContact = preparedContact;
            try {
              finalContact =
                await finalizeStaffSendState(preparedContact.id, req.session.username) ||
                preparedContact;
            } catch (finalizeErr) {
              console.error(
                `Failed to finalize Staff Assist before document send for contact ${preparedContact.id}:`,
                finalizeErr
              );
            }
            return { preparedContact: finalContact, saved };
          },
          undefined,
          timings
        ),
        true
      );
    } catch (err) {
      if (mediaKey && !documentMessagePersisted) {
        await mediaStorage.deleteMedia(mediaKey).catch((cleanupErr) => {
          console.error(`Failed to clean up unsaved staff document media ${mediaKey}:`, cleanupErr);
        });
      }
      throw err;
    }

    const sendResult = await timedMediaStage(
      timings,
      "providerMs",
      () => channelMessaging.sendDocumentBuffer(
        prepared.preparedContact,
        req.file.buffer,
        mimeType,
        documentFilename,
        caption || undefined,
        socialProviderSendOptions(prepared.saved, prepared.preparedContact, {
          purpose: whatsappPolicy.manualStaffPurpose(prepared.preparedContact),
          replyToProviderMessageId: reply.target?.whatsapp_message_id || null,
          requestId: timings.requestId,
          inboxMediaTimings: timings,
        })
      )
    );

    const finalMessage = await finishInboxMediaSend(
      prepared.saved,
      sendResult,
      prepared.preparedContact,
      req.session.username,
      timings
    );
    res.status(201).json({
      ...finalMessage,
      media_filename: documentFilename,
      delivery_error: publicDeliveryError(finalMessage.delivery_error),
      delivered: sendResult.success,
      delivery_unknown: sendResult.unknown === true || sendResult.ambiguous === true,
    });
  } catch (err) {
    console.error("Failed to send staff document:", err);
    res.status(500).json({ error: "Something went wrong sending this document." });
  }
});

router.post("/:contactId/voice", handleVoiceUpload, async (req, res) => {
  try {
    const contact = await contactsRepo.getContactById(req.params.contactId);
    if (!contact) return res.status(404).json({ error: "Contact not found." });
    if (!(await requireFreeformPolicy(contact, res, whatsappPolicy.manualStaffPurpose(contact)))) return;

    if (!req.file) {
      return res.status(400).json({ error: "A voice recording is required." });
    }

    const reply = await resolveReplyTarget(contact, req.body?.replyToMessageId, res);
    if (!reply.ok) return;
    const replyTarget = reply.target;

    // Stop an in-flight AI reply immediately. Expensive conversion, R2
    // persistence, transcription, and provider delivery all stay outside the
    // shared Telegram/contact advisory lock.
    aiReplyCancellation.cancelForContact(contact);

    const converted = await convertToWhatsAppVoice(
      req.file.buffer,
      req.file.mimetype
    );
    if (!converted) {
      return res.status(422).json({ error: "Couldn't process that recording. Please record it again." });
    }

    let voiceMediaKey = null;
    let voicePreparation;
    try {
      voiceMediaKey = await mediaStorage.uploadMedia(
        converted.playback.buffer,
        converted.playback.mimeType,
        { contactId: contact.id }
      );

      // Persist a valid staff-authored voice row quickly under the shared lock
      // so Staff Waiting resolves while transcription and provider delivery
      // continue outside the critical section.
      voicePreparation = await telegramImmediateAlertRepo.withContactAlertLock(
        contact.id,
        async () => {
          const currentContact = await contactsRepo.getContactById(contact.id);
          if (!currentContact) {
            return { status: "contact_missing" };
          }

          const preparedContact = await prepareStaffSend(
            currentContact,
            req.session.username
          );

          const saved = await conversationStore.appendMessageForContact(
            preparedContact.id,
            "assistant",
            "🎤 Staff sent a voice message",
            null,
            req.session.username,
            null,
            { mimeType: converted.playback.mimeType },
            {
              mediaKey: voiceMediaKey,
              replyToProviderMessageId: replyTarget?.whatsapp_message_id || null,
            }
          );
          let finalContact = preparedContact;
          try {
            finalContact =
              await finalizeStaffSendState(
                preparedContact.id,
                req.session.username
              ) || preparedContact;
          } catch (finalizeErr) {
            // The staff-authored row is already durable at this point. Do not
            // discard its R2 media or abort the send because attention cleanup
            // encountered a transient database conflict.
            console.error(
              `Failed to finalize Staff Assist before voice send for contact ${preparedContact.id}:`,
              finalizeErr
            );
          }

          return {
            status: "ready",
            currentContact: finalContact,
            saved,
          };
        }
      );
    } catch (err) {
      if (voiceMediaKey) {
        await mediaStorage.deleteMedia(voiceMediaKey).catch((cleanupErr) => {
          console.error(
            `Failed to clean up unsaved staff voice media ${voiceMediaKey}:`,
            cleanupErr
          );
        });
      }
      throw err;
    }

    if (voicePreparation.status === "contact_missing") {
      if (voiceMediaKey) {
        await mediaStorage.deleteMedia(voiceMediaKey).catch(() => {});
      }
      return res.status(404).json({ error: "Contact not found." });
    }

    let {
      currentContact,
      saved,
    } = voicePreparation;

    const transcriptPromise = resolveWithin(
      transcribeStaffAudio(converted.whatsapp.buffer, converted.whatsapp.mimeType),
      STAFF_TRANSCRIPTION_TIMEOUT_MS,
      null
    );

    const channel = currentContact.channel || "whatsapp";
    const outboundAudio = channel === "whatsapp" ? converted.whatsapp : {
      buffer: converted.playback.buffer,
      mimeType: converted.playback.mimeType,
      filename: "voice.mp3",
    };
    const sendPromise = channelMessaging.sendAudioBuffer(
      currentContact,
      outboundAudio.buffer,
      outboundAudio.mimeType,
      outboundAudio.filename,
      socialProviderSendOptions(saved, currentContact, {
        purpose: whatsappPolicy.manualStaffPurpose(currentContact),
        requireStaffMode: currentContact.mode === "human",
        replyToProviderMessageId: replyTarget?.whatsapp_message_id || null,
      })
    );

    const [transcript, sendResult] = await Promise.all([
      transcriptPromise,
      sendPromise,
    ]);

    if (transcript) {
      try {
        const updatedVoiceMessage = await messagesRepo.setMessageContentById(
          saved.id,
          currentContact.id,
          `🎤 ${transcript}`
        );
        if (updatedVoiceMessage) {
          saved = updatedVoiceMessage;
          realtimeEvents.publish("conversation_changed", {
            contactId: currentContact.id,
            messageId: updatedVoiceMessage.id,
            message: updatedVoiceMessage,
            reason: "message_updated",
            // Transcription only; the send outcome retains its own event.
            staffWaitingStateUnchanged: true,
          });
        }
      } catch (transcriptSaveErr) {
        // Transcription is useful context, but losing it must not change the
        // result of the staff voice send.
        console.error(
          `Failed to save staff voice transcript for message ${saved.id}:`,
          transcriptSaveErr
        );
      }
    }

    const errorText = sendResult.error || rejectedErrorFor(currentContact);
    const finalMessage = await persistSendOutcome(
      saved,
      sendResult,
      errorText,
      contact.channel || "whatsapp"
    );
    try {
      if (sendResult.success) {
        await reconcileAcceptedStaffReplyAttention(currentContact.id);
        await markLeadContacted(currentContact.id, req.session.username, sendResult);
      } else {
        await contactsRepo.setDeliveryAttention(
          currentContact.id,
          `${sendResult.unknown === true || sendResult.ambiguous === true ? "Delivery unconfirmed" : "Delivery failed"}: ${errorText}`,
          saved.id
        );
      }
    } catch (attentionErr) {
      console.error("Failed to update attention after staff voice message:", attentionErr);
    }

    res.status(201).json({
      ...finalMessage,
      delivered: sendResult.success,
      delivery_unknown:
        sendResult.unknown === true || sendResult.ambiguous === true,
      transcribed: !!transcript,
    });
  } catch (err) {
    console.error("Failed to send staff voice message:", err);
    res.status(500).json({ error: "Something went wrong sending this voice message." });
  }
});

module.exports = router;
