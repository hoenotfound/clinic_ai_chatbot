import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { parseInboxContactId } from "../utils/inboxDeepLink";
import { createPortal } from "react-dom";
import "./InboxWhatsApp.css";
import { api } from "../api";
import { createInboxFreeWindowCheck } from "../utils/inboxFreeWindowCheck";
import { usePortalReloadGuard } from "../utils/usePortalReloadGuard.js";
import { useAuth } from "../context/AuthContext";
import { useSetInboxThreadOpen } from "../context/InboxThreadNavigationContext";
import { useToasts, ToastContainer } from "../components/Toast";
import Lightbox from "../components/Lightbox";
import ContactAvatar from "../components/ContactAvatar";
import InboxMascot from "../components/InboxMascot";
import { classifyMascotEvent, nextMascotActivity } from "../utils/mascotActivity";
import ContactDetailsDrawer from "../components/ContactDetailsDrawer";
import WhatsAppTemplateModal from "../components/WhatsAppTemplateModal";
import LeadAssignmentBadge, {
  buildLeadAssignmentFilterOptions,
  matchesLeadAssignment,
} from "../components/LeadAssignmentBadge";
import { getBusinessTerminology } from "../utils/businessTerminology";
import { inboxSenderDisplayName } from "../utils/inboxSenderDisplayName";
import {
  createSingleFlightInboxRefresh,
  createInboxLiveStartup,
  pipelineRefreshContactId,
  knownSummaryRefreshIds,
  inboxEventNeedsMessageRefresh,
  isInboxPresentationOnlyEvent,
  settleInboxReads,
} from "../utils/inboxRefreshPolicy";
import {
  messagingPolicyStatus,
  hasOpenReplyWindow,
  policyFailureExplanation,
} from "../utils/whatsappPolicy";
import {
  AlertIcon,
  ArchiveIcon,
  UnarchiveIcon,
  ArrowLeftIcon,
  BotIcon,
  CameraIcon,
  ChatOutlineIcon,
  ChevronDownIcon,
  CloseIcon,
  DocumentIcon,
  FlagIcon,
  ImageIcon,
  KeyboardIcon,
  MailIcon,
  MicrophoneIcon,
  MoreIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  ReplyIcon,
  ForwardIcon,
  CopyIcon,
  SearchIcon,
  SendIcon,
  StopIcon,
  TrashIcon,
  UserIcon,
  VideoIcon,
} from "../components/InboxIcons";

// Meta 131060 has no readable Cloud API text/media. Display a clear
// staff-only instruction for Coexistence; never offer an automatic send.
function isUnavailableWhatsAppReview(summary) {
  return /\bMeta\s+131060\b/i.test(String(summary || ""));
}
function hasUnavailableReview(contact) {
  return Array.isArray(contact?.pending_review_items) &&
      contact.pending_review_items.some((review) => isUnavailableWhatsAppReview(review.summary)) ||
    isUnavailableWhatsAppReview(contact?.pending_review_summaries);
}

function displayAiReviewSummary(summary, coexistence = false) {
  const text = String(summary || "");
  if (!isUnavailableWhatsAppReview(text)) return text;
  const marker = text.match(/^(\[#\d+\]\s*)/);
  const detail = coexistence
    ? "WhatsApp message unavailable (Meta 131060). Check this customer's original message in the WhatsApp Business app. The chatbot did not receive the content."
    : "WhatsApp message unavailable (Meta 131060). Meta did not provide the content. Staff review required.";
  return (marker?.[1] || "") + detail;
}

const MESSAGE_PAGE_SIZE = 50;
const MAX_INCREMENTAL_MESSAGES = 100;
const DELIVERY_STATUS_BATCH_SIZE = 500;
const REALTIME_DEBOUNCE_MS = 250;
// Match the database's needs-attention/newest-message ordering after a single
// realtime summary update, without re-fetching every imported customer.
function orderInboxSummaries(rows) {
  return [...rows].sort((a, b) => {
    if (Boolean(a.needs_attention) !== Boolean(b.needs_attention)) {
      return a.needs_attention ? -1 : 1;
    }
    const aTime = Date.parse(a.last_message_at || "") || 0;
    const bTime = Date.parse(b.last_message_at || "") || 0;
    if (aTime !== bTime) return bTime - aTime;
    const aCreated = Date.parse(a.created_at || "") || 0;
    const bCreated = Date.parse(b.created_at || "") || 0;
    return bCreated - aCreated;
  });
}

const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const WHATSAPP_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const WHATSAPP_IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png"]);
const IMAGE_OPTIMIZE_THRESHOLD_BYTES = 1.5 * 1024 * 1024;
const IMAGE_OPTIMIZE_MAX_DIMENSION = 1920;
const IMAGE_JPEG_QUALITY = 0.82;
const IMAGE_PROGRESSIVE_JPEG_QUALITY = 0.92;
const IMAGE_PNG_TO_JPEG_QUALITY = 0.9;
const OPTIONAL_IMAGE_PREPARATION_BUDGET_MS = 1200;
const REQUIRED_IMAGE_PREPARATION_BUDGET_MS = 12000;
const imagePreparationTraces = new WeakMap();
const inboxRequestId = () => globalThis.crypto?.randomUUID?.() || `image-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const JPEG_INSPECTION_BYTES = 1024 * 1024;
const MAX_VOICE_BYTES = 16 * 1024 * 1024;
const MAX_VOICE_SECONDS = 120;
const MAX_INBOX_VIDEO_BYTES = 16 * 1024 * 1024;
const INBOX_VIDEO_EXTENSIONS = new Set(["mp4"]);
const MAX_INBOX_DOCUMENT_BYTES = 16 * 1024 * 1024;
const INBOX_DOCUMENT_EXTENSIONS = new Set(["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "csv"]);
const VOICE_MIME_TYPES = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"];

const STATUS_FILTERS = [
  { key: "all", label: "All" },
  { key: "unreplied", label: "Unreplied" },
  { key: "follow-up", label: "Needs follow-up" },
  { key: "unread", label: "Unread" },
  { key: "archived", label: "Archived" },
  { key: "attention", label: "Needs attention" },
];

const UNSPECIFIED_TREATMENT = "__unspecified__";

function normalizeInboxTreatment(value) {
  return String(value ?? "").normalize("NFKC").replace(/\s+/g, "").toLocaleLowerCase();
}

function matchesInboxTreatment(conversation, treatment) {
  if (!treatment || treatment === "all") return true;
  // The server resolves configured service aliases on hydrated rows.
  const current = conversation.treatment_filter_key ||
    normalizeInboxTreatment(conversation.treatment_interest);
  return treatment === UNSPECIFIED_TREATMENT
    ? !current
    : current === normalizeInboxTreatment(treatment);
}

// A paused AI audience, a review request and an actual staff takeover are
// distinct states. Do not label ineligible secondary contacts as staff-owned.
const INBOX_CONTROL_LABELS = {
  ai: "AI active",
  human: "Staff takeover",
  paused: "AI paused",
  review: "Needs review",
};
const INBOX_CONTROL_TITLES = {
  ai: "AI can handle eligible customer replies",
  human: "Conversation is explicitly handled by staff",
  paused: "AI is not replying due to an audience rule, sender restriction or unresolved handoff",
  review: "A staff review or attention hold needs to be checked",
};
function hasReviewAttention(conversation) {
  return conversation?.needs_attention === true ||
    Number(conversation?.pending_review_count || 0) > 0;
}
function inboxControlStatus(conversation) {
  const pendingReview = hasReviewAttention(conversation);
  if (conversation?.mode === "human") {
    // A synthetic, unclaimed AI handoff is not an actual staff takeover.
    // Clearing attention does NOT restore AI ownership automatically.
    if (conversation?.takeover_by === "AI handoff")
      return pendingReview ? "review" : "paused";
    return "human";
  }
  if (pendingReview) return "review";
  if (conversation?.whatsapp_is_secondary === true &&
      conversation?.whatsapp_secondary_ai_enabled === false) return "paused";
  return "ai";
}
const UNVERIFIED_ORIGIN_TITLES = {
  meta_131060_unverified: "Meta error 131060 confirmed; no verified ad referral is stored.",
  unreadable_origin_unverified: "WhatsApp message unavailable; the Meta error code and ad origin are unverified.",
};
function unverifiedOriginTitle(conversation) {
  return UNVERIFIED_ORIGIN_TITLES[conversation?.whatsapp_ad_evidence_status] || null;
}
function effectiveInboxControlMode(conversation) {
  // Composer behavior remains unchanged for existing primary conversations.
  return conversation?.mode === "human" ||
    (conversation?.whatsapp_is_secondary === true &&
     conversation?.whatsapp_secondary_ai_enabled === false)
    ? "human" : "ai";
}

// Use one matching rule for the Inbox list and all contextual filter counts.
function matchesInboxFilters(conversation, filters, { exclude = null, now, canViewAllLeads, currentUsername }) {
  // Archived is a separate Status choice. Other statuses exclude archived
  // chats, unless staff explicitly searches for them.
  const archived = Boolean(conversation.inbox_archived_at);
  if (exclude !== "status") {
    if (filters.status === "archived") {
      if (!archived) return false;
    } else {
      if (archived && !filters.query.trim()) return false;
      if (filters.status === "unreplied" && !isConversationUnreplied(conversation)) return false;
      if (filters.status === "follow-up" && !conversation.needs_follow_up) return false;
      if (filters.status === "unread" && !conversation.is_unread) return false;
      if (filters.status === "attention" && !conversation.needs_attention) return false;
    }
  }
  if (exclude !== "channel" && filters.channel !== "all" &&
      (conversation.channel || "whatsapp") !== filters.channel) return false;
  if (exclude !== "sender" && filters.sender && filters.sender !== "all" &&
      conversation.whatsapp_sender_key !== filters.sender) return false;
  if (exclude !== "control" && filters.control !== "all" &&
      inboxControlStatus(conversation) !== filters.control) return false;
  if (exclude !== "assignment" && canViewAllLeads &&
      !matchesLeadAssignment(conversation, filters.assignment, currentUsername)) return false;
  if (exclude !== "replyWindow" && filters.replyWindow !== "all" &&
      hasOpenReplyWindow(conversation, now) !== (filters.replyWindow === "open")) return false;
  if (exclude !== "treatment" && !matchesInboxTreatment(conversation, filters.treatment)) return false;
  if (exclude === "query") return true;
  const query = filters.query.trim().toLowerCase();
  if (!query) return true;
  return [
    displayName(conversation),
    conversation.whatsapp_number,
    conversation.last_message,
    conversation.lead_owner_display_name,
    conversation.lead_owner_username,
    inboxSenderDisplayName(conversation),
    conversation.whatsapp_sender_display_name,
  ].filter(Boolean).join(" ").toLowerCase().includes(query);
}

function displayDeliveryError(value, mediaMimeType = "") {
  const raw = String(value || "").trim();
  const prefix = "partial_caption_sent|";
  if (!raw.startsWith(prefix)) return raw;
  const detail = raw.slice(prefix.length).trim();
  const isVideo = String(mediaMimeType || "").toLowerCase().startsWith("video/");
  if (isVideo) {
    return detail
      ? `The caption was sent, but the video failed to send. ${detail}`
      : "The caption was sent, but the video failed to send.";
  }
  return detail
    ? `The caption was sent, but the image failed to send. ${detail}`
    : "The caption was sent, but the image failed to send.";
}

const DELIVERY_STATUS_RANK = {
  pending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  unknown: 4,
  failed: 5,
  queued: 0.5,
  cancelled: 6,
};

function mergeMessageState(existing, incoming) {
  if (!existing) return incoming;
  const merged = { ...existing, ...incoming };
  const existingStatus = existing.delivery_status;
  const incomingStatus = incoming.delivery_status;
  const incomingHasWamid = Object.prototype.hasOwnProperty.call(incoming, "whatsapp_message_id");
  const deliveryAttemptChanged =
    incomingHasWamid && existing.whatsapp_message_id !== incoming.whatsapp_message_id;

  // A secondary image may encounter a known pre-provider billing hold.
  // The server can safely return it to "queued" once it verifies there was
  // no provider attempt. Do not pin the earlier transient "unknown" badge.
  const secondaryMediaSafelyRequeued =
    existingStatus === "unknown" && incomingStatus === "queued" &&
    existing.whatsapp_template?.automatedSecondaryAiMedia === true &&
    !existing.whatsapp_message_id &&
    (incoming.whatsapp_message_id == null);
  if (deliveryAttemptChanged || secondaryMediaSafelyRequeued) {
    return merged;
  }

  if (
    existingStatus &&
    (!incomingStatus ||
      (DELIVERY_STATUS_RANK[existingStatus] ?? -1) >
        (DELIVERY_STATUS_RANK[incomingStatus] ?? -1))
  ) {
    merged.delivery_status = existingStatus;
    merged.delivery_error = existing.delivery_error;
  }
  return merged;
}

function newestPersistedMessageId(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (Number.isInteger(messages[i]?.id)) return messages[i].id;
  }
  return null;
}

function mergeMessages(existing, incoming) {
  if (!incoming?.length) return existing;
  const byId = new Map(existing.map((message) => [message.id, message]));
  for (const message of incoming) {
    byId.set(message.id, mergeMessageState(byId.get(message.id), message));
  }
  return Array.from(byId.values()).sort((a, b) => {
    const aId = Number.isInteger(a.id) ? a.id : Number.MAX_SAFE_INTEGER;
    const bId = Number.isInteger(b.id) ? b.id : Number.MAX_SAFE_INTEGER;
    return aId - bId;
  });
}

function buildReplyPreview(message) {
  if (!message) return null;
  return {
    id: message.id,
    role: message.role,
    content: message.content || "",
    sent_by_username: message.sent_by_username || null,
    media_mime_type: message.media_mime_type || null,
    has_media_attachment: Boolean(
      message.has_media_attachment || message.media_base64 || message.previewUrl
    ),
    media_url: message.media_url || null,
  };
}

function replyPreviewText(message) {
  if (!message) return "Original message unavailable";
  const mimeType = String(message.media_mime_type || "").toLowerCase();
  const content = String(message.content || "").trim();
  if (mimeType.startsWith("audio/")) return content || "Voice message";
  if (mimeType.startsWith("video/")) return content || "Video";
  if (mimeType && !mimeType.startsWith("image/")) return content || "Document";
  if (mimeType === "image/webp") return "Sticker";
  if (mimeType.startsWith("image/")) {
    const placeholder = /\[[^\]]+sent (?:a photo|a sticker)\]$/iu.test(content);
    if (content && !placeholder) return content.replace(/^(?:📷|🙂)\s*/u, "");
    return /sticker/i.test(content) ? "Sticker" : "Photo";
  }
  return content || "Message";
}

function isJpegFile(file) {
  const type = String(file?.type || "").toLowerCase();
  return type === "image/jpeg" || type === "image/jpg";
}

function shouldOptimizeImageUpload(file) {
  if (!file || file.size <= IMAGE_OPTIMIZE_THRESHOLD_BYTES) return false;
  const type = String(file.type || "").toLowerCase();
  return isJpegFile(file) || type === "image/png";
}

const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3,
  0xc5, 0xc6, 0xc7,
  0xc9, 0xca, 0xcb,
  0xcd, 0xce, 0xcf,
]);
const JPEG_PROGRESSIVE_SOF_MARKERS = new Set([0xc2, 0xc6, 0xca, 0xce]);

function jpegFrameEncoding(bytes) {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.length < 4 ||
    bytes[0] !== 0xff ||
    bytes[1] !== 0xd8
  ) {
    return null;
  }

  let offset = 2;
  while (offset < bytes.length - 1) {
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) break;

    const marker = bytes[offset];
    offset += 1;

    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 1 >= bytes.length) break;

    const segmentLength = (bytes[offset] << 8) | bytes[offset + 1];
    if (segmentLength < 2 || offset + segmentLength > bytes.length) break;

    if (JPEG_SOF_MARKERS.has(marker)) {
      return JPEG_PROGRESSIVE_SOF_MARKERS.has(marker)
        ? "progressive"
        : "non-progressive";
    }

    offset += segmentLength;
  }

  return null;
}

async function inspectJpegEncoding(file) {
  if (!isJpegFile(file)) return null;
  try {
    // JPEG frame metadata is normally near the beginning. Bound inspection so
    // a large phone photo does not get copied in full just to read its SOF marker.
    const inspectionSize = Math.min(file.size, JPEG_INSPECTION_BYTES);
    const bytes = new Uint8Array(
      await file.slice(0, inspectionSize).arrayBuffer()
    );
    return jpegFrameEncoding(bytes);
  } catch (err) {
    console.warn("Couldn't inspect JPEG encoding:", err);
    return null;
  }
}

function canvasHasTransparency(context, width, height) {
  const pixels = context.getImageData(0, 0, width, height).data;
  for (let index = 3; index < pixels.length; index += 4) {
    if (pixels[index] !== 255) return true;
  }
  return false;
}

function optimizedImageFileName(name, outputType) {
  const fallbackName = name || "image";
  const withoutExtension = fallbackName.replace(/\.[^.]+$/, "");
  if (outputType === "image/jpeg") return `${withoutExtension || "image"}.jpg`;
  if (outputType === "image/png") return `${withoutExtension || "image"}.png`;
  return fallbackName;
}

async function prepareImageWithin(promise, timeoutMs, controller) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = window.setTimeout(() => {
          controller.abort();
          const error = new Error("Image preparation took too long. Please choose a smaller JPEG or PNG and try again.");
          error.name = "ImagePreparationTimeoutError";
          reject(error);
        }, Math.max(1, timeoutMs));
      }),
    ]);
  } finally {
    window.clearTimeout(timer);
  }
}

async function decodeImageForCanvas(file, signal) {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    if (signal?.aborted) { bitmap.close?.(); signal.throwIfAborted(); }
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      cleanup: () => bitmap.close?.(),
    };
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.decoding = "async";
    await new Promise((resolve, reject) => {
      const abort = () => { image.src = ""; reject(new DOMException("Image preparation cancelled.", "AbortError")); };
      const cleanup = () => signal?.removeEventListener("abort", abort);
      image.onload = () => { cleanup(); resolve(); };
      image.onerror = () => { cleanup(); reject(new Error("Browser could not decode the selected image.")); };
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) { abort(); return; }
      image.src = objectUrl;
    });
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

async function optimizeImageUpload(
  file,
  { normalizeProgressiveJpeg = false, forceCompatibleFormat = false, signal, trace } = {}
) {
  if (
    !shouldOptimizeImageUpload(file) &&
    !normalizeProgressiveJpeg &&
    !forceCompatibleFormat
  ) {
    return file;
  }

  let decoded = null;
  try {
    const decodeStartedAt = performance.now();
    decoded = await decodeImageForCanvas(file, signal);
    if (trace) { trace.decodeMs = Math.round(performance.now() - decodeStartedAt); trace.width = decoded.width; trace.height = decoded.height; }
    signal?.throwIfAborted();
    const largestSide = Math.max(decoded.width, decoded.height);
    const scale = Math.min(1, IMAGE_OPTIMIZE_MAX_DIMENSION / largestSide);
    const width = Math.max(1, Math.round(decoded.width * scale));
    const height = Math.max(1, Math.round(decoded.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { alpha: true });
    if (!context) return file;

    context.drawImage(decoded.source, 0, 0, width, height);

    const inputType = String(file.type || "").toLowerCase();
    let outputType = "image/jpeg";
    let quality = normalizeProgressiveJpeg
      ? IMAGE_PROGRESSIVE_JPEG_QUALITY
      : IMAGE_JPEG_QUALITY;

    if (inputType === "image/png" || forceCompatibleFormat) {
      // Most promo graphics and screenshots are opaque. Sending those as
      // high-quality JPEG dramatically reduces mobile upload time while keeping
      // transparent artwork as PNG so logos/cut-outs are not damaged. For
      // WhatsApp, browser-native formats such as WebP are normalized here
      // because normal image messages accept JPEG/PNG rather than sticker WebP.
      const hasTransparency = canvasHasTransparency(context, width, height);
      outputType = hasTransparency ? "image/png" : "image/jpeg";
      quality = hasTransparency ? undefined : IMAGE_PNG_TO_JPEG_QUALITY;
    }

    const encodeStartedAt = performance.now();
    let blob = await new Promise((resolve) => {
      canvas.toBlob(resolve, outputType, quality);
    });

    if (trace) trace.encodeMs = Math.round(performance.now() - encodeStartedAt);
    signal?.throwIfAborted();
    if (!blob || !blob.size) return file;

    if (normalizeProgressiveJpeg && outputType === "image/jpeg") {
      const generatedEncoding = await inspectJpegEncoding(blob);
      if (generatedEncoding !== "non-progressive") {
        // Canvas encoders do not expose a baseline/progressive switch. If this
        // browser still produced a progressive (or unverifiable) JPEG, fall
        // back to PNG rather than sending the problematic JPEG bytes to Meta.
        const pngBlob = await new Promise((resolve) => {
          canvas.toBlob(resolve, "image/png");
        });
        if (!pngBlob || !pngBlob.size || pngBlob.size > MAX_IMAGE_BYTES) {
          return file;
        }
        blob = pngBlob;
        outputType = "image/png";
      }
    }

    if (!normalizeProgressiveJpeg && !forceCompatibleFormat && blob.size >= file.size) {
      return file;
    }
    if (blob.size > MAX_IMAGE_BYTES) return file;
    return new File([blob], optimizedImageFileName(file.name, outputType), {
      type: outputType,
      lastModified: file.lastModified,
    });
  } catch (err) {
    // Optimization is best-effort. A browser that cannot decode the selected
    // image should still be allowed to send the original file.
    if (signal?.aborted) throw err;
    console.warn("Image optimization skipped:", err);
    return file;
  } finally {
    decoded?.cleanup?.();
  }
}

function isConversationUnreplied(conversation) {
  return typeof conversation.has_unreplied === "boolean"
    ? conversation.has_unreplied
    : conversation.last_message_role === "user";
}

function formatPolicyDate(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "an unknown date";
  return date.toLocaleString([], {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function Inbox() {
  const setInboxThreadOpen = useSetInboxThreadOpen();
  const { user, username, permissions } = useAuth();
  const ui = getBusinessTerminology(user?.businessProfile || {});
  const showUnassignedAssignment = user?.features?.leadDistributionEnabled === true;
  const canViewAllLeads = permissions.view_all_leads === true;
  const canReplyToLeads = permissions.reply_to_assigned_leads === true;
  const canManageLeads = permissions.manage_assigned_leads === true;
  const canManageAutomation = permissions.manage_tools === true;
  const { toasts, showToast, dismissToast } = useToasts();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedContactParam = searchParams.get("contact");
  const requestedContactId = parseInboxContactId(requestedContactParam);
  const requestedContactRef = useRef(requestedContactId);
  requestedContactRef.current = requestedContactId;

  const [conversations, setConversations] = useState(null);
  const [inboxPage, setInboxPage] = useState({
    hasMore:false,nextOffset:0,total:0,allCount:0,
    statusCounts:null,replyWindowCounts:null,senderOptions:null,assignmentOptions:null,
    treatmentOptions:null,
  });
  const [inboxPageLoading, setInboxPageLoading] = useState(false);
  const [olderPageLoading, setOlderPageLoading] = useState(false);
  const inboxFiltersRef = useRef({
    status:"all",channel:"all",sender:"all",control:"all",
    assignment:"all",replyWindow:"all",treatment:"all",query:"",
  });
  const filterRefreshTimerRef = useRef(null);
  const pageLoadingRef = useRef(false);
  const [selectedId, setSelectedId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [mascotActivity, setMascotActivity] = useState(null);
  const mascotHostRef = useRef(null);
  const [mascotSearching, setMascotSearching] = useState(false);
  const [mascotWork, setMascotWork] = useState(null);
  const [customerEditNotices, setCustomerEditNotices] = useState([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [olderMessagesLoading, setOlderMessagesLoading] = useState(false);
  const [hasMoreOlderMessages, setHasMoreOlderMessages] = useState(false);
  const [actionPending, setActionPending] = useState(false);
  const [outboundPendingByContact, setOutboundPendingByContact] = useState({});
  const [conversationStatePending, setConversationStatePending] = useState(false);
  const [mobileThreadOpen, setMobileThreadOpen] = useState(false);
  // Keep unfinished text drafts per contact for this Inbox session only.
  // Never write patient messages into localStorage or other persistent storage.
  const draftsByContactRef = useRef(new Map());
  const [contactDetailsOpen, setContactDetailsOpen] = useState(false);
  const [whatsappTemplateOpen, setWhatsAppTemplateOpen] = useState(false);
  const [whatsappTemplatePrefill, setWhatsAppTemplatePrefill] = useState(null);
  const [visibleConversationIds, setVisibleConversationIds] = useState(null);
  const [keepExplicitlyOpenedThread, setKeepExplicitlyOpenedThread] = useState(false);
  const [acquisitionContext, setAcquisitionContext] = useState(null);
  const [acquisitionLoading, setAcquisitionLoading] = useState(false);
  const selectedIdRef = useRef(selectedId);
  // Prevent a stale ?contact deep link from reopening a just-archived mobile thread.
  const archiveReturningToListRef = useRef(false);
  const acquisitionContextRef = useRef(acquisitionContext);
  const messagesRef = useRef(messages);
  const latestMessageIdRef = useRef(null);
  const threadRequestVersionRef = useRef(0);
  const outboundQueueByContactRef = useRef(new Map());
  const inboxRequestClockRef = useRef(0);
  const latestFullRequestRef = useRef(0);
  const lastAppliedFullRequestRef = useRef(0);
  const latestSummaryByContactRef = useRef(new Map());
  const latestLocalEditByContactRef = useRef(new Map());
  const lastCommittedSummaryStartRef = useRef(0);
  const conversationsRef = useRef(conversations);
  const requestFullInboxRefreshRef = useRef(null);
  if (!requestFullInboxRefreshRef.current) {
    requestFullInboxRefreshRef.current = createSingleFlightInboxRefresh();
  }

  usePortalReloadGuard("inbox", () => conversations !== null &&
    draftsByContactRef.current.size === 0 && outboundQueueByContactRef.current.size === 0 &&
    Object.keys(outboundPendingByContact).length === 0 && !actionPending && !conversationStatePending &&
    !contactDetailsOpen && !whatsappTemplateOpen && !mascotWork?.busy && !mascotWork?.modal);

  conversationsRef.current = conversations;
  selectedIdRef.current = selectedId;
  acquisitionContextRef.current = acquisitionContext;
  messagesRef.current = messages;
  latestMessageIdRef.current = newestPersistedMessageId(messages);

  function refreshConversations(reason = "staff_action") {
    // Only refresh the first page. A changed filter or late SSE response
    // queues one final fresh page without retaining an old staff snapshot.
    return requestFullInboxRefreshRef.current(async (requestAnother) => {
      const started = ++inboxRequestClockRef.current;
      latestFullRequestRef.current = started;
      const filterSnapshot = {...inboxFiltersRef.current};
      setInboxPageLoading(true);
      try {
        const page = await api.listConversationsPage({
          filters:filterSnapshot,offset:0,limit:100,reason,
        });
        let data = page.items;
        if (JSON.stringify(filterSnapshot)!==JSON.stringify(inboxFiltersRef.current)) {
          requestAnother();
          return;
        }
        // A staff deep link or explicitly open contact-only archive must remain
        // reachable. Recheck permission rather than pinning stale customer data.
        const pinnedId = requestedContactRef.current ?? selectedIdRef.current;
        if (pinnedId != null && !data.some((item) =>
          Number(item.contact_id) === Number(pinnedId))) {
          try {
            const archived = await api.getConversationSummary(pinnedId, true);
            if (Number(archived?.contact_id) === Number(pinnedId)) data = [archived, ...data];
          } catch {
            // Access may have changed or the contact may have been deleted.
          }
        }
        if (started !== latestFullRequestRef.current) return;
        // A newer single-contact or local update committed while this full
        // request was in flight. Requery instead of rolling the UI backwards.
        if (lastCommittedSummaryStartRef.current > started) {
          // Preserve correctness; the next full read is caused by stale data.
          reason = "stale_summary_retry";
          requestAnother();
          return;
        }
        lastAppliedFullRequestRef.current = started;
        setConversations(data);
        setInboxPage({
          hasMore:page.hasMore,nextOffset:page.nextOffset,total:page.total,
          allCount:page.allCount,statusCounts:page.statusCounts,
          replyWindowCounts:page.replyWindowCounts,senderOptions:page.senderOptions,
          assignmentOptions:page.assignmentOptions,treatmentOptions:page.treatmentOptions,
        });
        return true;
      } catch (err) {
        console.error("Failed to refresh conversations:", err);
        return false;
      } finally {
        setInboxPageLoading(false);
      }
    });
  }

  function handleInboxFiltersChange(nextFilters) {
    const previous=inboxFiltersRef.current;
    inboxFiltersRef.current={...nextFilters};
    setMascotSearching(Boolean(nextFilters.query.trim()));
    if (filterRefreshTimerRef.current) clearTimeout(filterRefreshTimerRef.current);
    if (previous.query!==nextFilters.query) {
      // Search is global and server-backed. Debounce typing but not filter taps.
      filterRefreshTimerRef.current=setTimeout(()=>{
        filterRefreshTimerRef.current=null;
        void refreshConversations("search");
      },300);
    } else {
      void refreshConversations("filter_change");
    }
  }

  useEffect(() => () => {
    if (filterRefreshTimerRef.current) clearTimeout(filterRefreshTimerRef.current);
  }, []);

  async function loadMoreInboxConversations() {
    if(pageLoadingRef.current || !inboxPage.hasMore || inboxPageLoading) return;
    pageLoadingRef.current=true;
    setOlderPageLoading(true);
    const started=latestFullRequestRef.current;
    const filters={...inboxFiltersRef.current};
    try {
      const page=await api.listConversationsPage({
        filters,offset:inboxPage.nextOffset,limit:100,reason:"older_page",
      });
      if(started!==latestFullRequestRef.current ||
         JSON.stringify(filters)!==JSON.stringify(inboxFiltersRef.current)) return;
      setConversations(current=>{
        const existing=new Set((current||[]).map(row=>Number(row.contact_id)));
        return orderInboxSummaries([
          ...(current||[]),
          ...page.items.filter(row=>!existing.has(Number(row.contact_id))),
        ]);
      });
      setInboxPage({
        hasMore:page.hasMore,nextOffset:page.nextOffset,total:page.total,
        allCount:page.allCount,statusCounts:page.statusCounts,
        replyWindowCounts:page.replyWindowCounts,senderOptions:page.senderOptions,
        assignmentOptions:page.assignmentOptions,
      });
    } catch(err) {
      console.error("Failed to load older conversations:",err);
      showToast("Couldn't load older conversations. Try again.", "warning");
    } finally {
      pageLoadingRef.current=false;
      setOlderPageLoading(false);
    }
  }

  async function refreshConversationSummary(contactId) {
    const id = Number(contactId);
    const started = ++inboxRequestClockRef.current;
    latestSummaryByContactRef.current.set(id, started);
    // Authorization remains on the server; a missing or forbidden summary
    // triggers a full refresh so ownership changes and deletes are respected.
    const summary = await api.getConversationSummary(id);
    if (!summary) throw new Error("Missing Inbox summary.");
    if (latestSummaryByContactRef.current.get(id) !== started ||
        lastAppliedFullRequestRef.current > started ||
        (latestLocalEditByContactRef.current.get(id) || 0) > started) return;
    lastCommittedSummaryStartRef.current =
      Math.max(lastCommittedSummaryStartRef.current, started);
    setConversations((current) => {
      if (!current) return current;
      const without = current.filter((item) =>
        Number(item.contact_id) !== id);
      return orderInboxSummaries([...without, summary]);
    });
  }

  async function openArchivedConversation(contactId) {
    try {
      const summary = await api.getConversationSummary(contactId, true);
      const id = Number(summary.contact_id);
      if (!Number.isSafeInteger(id) || id <= 0) return;
      // Keep in-flight full refreshes from overwriting the newly opened contact.
      const started = ++inboxRequestClockRef.current;
      lastCommittedSummaryStartRef.current = started;
      setConversations((current) => orderInboxSummaries([
        ...(current || []).filter((item) => Number(item.contact_id) !== id),
        summary,
      ]));
      setKeepExplicitlyOpenedThread(true);
      setSelectedId(id);
      setSearchParams({ contact: String(id) }, { replace: true });
      setMobileThreadOpen(true);
      if (summary.is_unread) {
        updateConversationLocally(id, { is_unread: false });
        api.setReadState(id, false).catch(() => void refreshConversations());
      }
    } catch {
      showToast("This contact is no longer available to your account.", "warning");
    }
  }

  async function refreshAcquisitionContext(contactId) {
    if (contactId == null) {
      setAcquisitionContext(null);
      return true;
    }
    try {
      const data = await api.getConversationAttribution(contactId);
      if (selectedIdRef.current === contactId) {
        setAcquisitionContext(data);
      }
      return true;
    } catch (err) {
      console.error("Failed to load conversation acquisition context:", err);
      if (selectedIdRef.current === contactId) setAcquisitionContext(null);
      return false;
    }
  }
  async function refreshMessagesForContact(contactId, { refreshCurrent = false } = {}) {
    if (contactId == null) return true;
    const requestVersion = ++threadRequestVersionRef.current;
    const afterId = latestMessageIdRef.current;
    const loadedIds = refreshCurrent
      ? messagesRef.current.map((row) => row.id)
          .filter((id) => Number.isSafeInteger(id) && id > 0)
      : [];
    // Refresh only actual on-screen message IDs, regardless of age. The
    // ordinary afterId cursor still fetches new messages missed during SSE.
    const updateBatches = [];
    for (let index = 0; index < loadedIds.length; index += 250) {
      updateBatches.push(loadedIds.slice(index, index + 250));
    }

    try {
      const [data, ...updates] = await settleInboxReads([
        api.getMessages(contactId, {
          includeMedia: false,
          limit: afterId ? MAX_INCREMENTAL_MESSAGES : MESSAGE_PAGE_SIZE,
          afterId,
          includeMutationNotices: refreshCurrent,
        }),
        ...updateBatches.map((ids) => api.getMessageUpdates(contactId, ids)),
      ]);
      if (selectedIdRef.current !== contactId ||
          threadRequestVersionRef.current !== requestVersion) return true;

      if (refreshCurrent && Array.isArray(data.mutationNotices)) {
        setCustomerEditNotices(data.mutationNotices);
      }
      const changedRows = updates.flatMap((item) => item.messages || []);
      if (afterId || refreshCurrent) {
        if (data.messages?.length || changedRows.length) {
          setMessages((prev) => mergeMessages(prev, [
            ...(data.messages || []), ...changedRows,
          ]));
        }
      } else {
        setMessages(data.messages || []);
        setHasMoreOlderMessages(!!data.hasMore);
      }
      return true;
    } catch (err) {
      console.error("Failed to refresh messages:", err);
      return false;
    }
  }

  async function reconcileLoadedDeliveryStatuses(contactId) {
    if (contactId == null) return true;
    const loadedOutboundMessages = messagesRef.current.filter(
      (message) => message.role !== "user" && Number.isInteger(message.id)
    );
    const messageIds = loadedOutboundMessages.map((message) => message.id);
    const expectedWamids = new Map(
      loadedOutboundMessages.map((message) => [Number(message.id), message.whatsapp_message_id])
    );
    if (!messageIds.length) return true;

    try {
      const batches = [];
      for (let index = 0; index < messageIds.length; index += DELIVERY_STATUS_BATCH_SIZE) {
        batches.push(
          api.getMessageDeliveryStatuses(
            contactId,
            messageIds.slice(index, index + DELIVERY_STATUS_BATCH_SIZE)
          )
        );
      }
      const statuses = (await settleInboxReads(batches)).flat();
      if (selectedIdRef.current !== contactId) return true;
      const byId = new Map(statuses.map((status) => [Number(status.id), status]));
      setMessages((current) =>
        current.map((message) => {
          const status = byId.get(Number(message.id));
          if (!status) return message;

          const expectedWamid = expectedWamids.get(Number(message.id));
          if (
            message.whatsapp_message_id !== expectedWamid &&
            status.whatsapp_message_id !== message.whatsapp_message_id
          ) {
            return message;
          }

          return mergeMessageState(message, status);
        })
      );
      return true;
    } catch (err) {
      console.error("Failed to reconcile delivery statuses:", err);
      return false;
    }
  }

  // A new deep link can arrive while this Inbox is already mounted.
  // Recheck the requested ID through the authorized summary endpoint.
  useEffect(() => {
    if (requestedContactId != null && conversationsRef.current &&
        !conversationsRef.current.some(item => Number(item.contact_id) === requestedContactId)) {
      void refreshConversations("staff_deep_link");
    }
  }, [requestedContactId]);

  useEffect(() => {
    if (!conversations || conversationStatePending) return;
    // setSearchParams and local state can commit in different renders. Do not
    // reopen the archived conversation from an old deep link in between.
    if (archiveReturningToListRef.current) {
      if (requestedContactParam !== null) return;
      archiveReturningToListRef.current = false;
    }

    const explicitLink = requestedContactParam !== null;
    const requestedConversation = requestedContactId
      ? conversations.find(
          (conversation) => Number(conversation.contact_id) === requestedContactId
        )
      : null;
    if (explicitLink) {
      // A missing, invalid, deleted or inaccessible target must NEVER select
      // an unrelated customer, mark their messages read or clear the link.
      if (!requestedConversation) {
        if (selectedId != null) {
          setSelectedId(null);
          setMessages([]);
          setCustomerEditNotices([]);
          setHasMoreOlderMessages(false);
          setContactDetailsOpen(false);
          setWhatsAppTemplateOpen(false);
          setMobileThreadOpen(false);
        }
        return;
      }
      if (Number(selectedId) === requestedContactId) return;
      setMessages([]);
      setCustomerEditNotices([]);
      setHasMoreOlderMessages(false);
      setContactDetailsOpen(false);
      setWhatsAppTemplateOpen(false);
      setKeepExplicitlyOpenedThread(true);
    } else if (selectedId != null) {
      return;
    }

    const firstConversation = explicitLink ? requestedConversation :
      conversations.find((conversation) => !conversation.inbox_archived_at);
    if (!firstConversation) return;
    setSelectedId(firstConversation.contact_id);
    if (requestedConversation) setMobileThreadOpen(true);

    const threadIsVisible =
      !!requestedConversation || window.matchMedia("(min-width: 1024px)").matches;
    if (firstConversation.is_unread && threadIsVisible) {
      setConversations((current) =>
        current?.map((conversation) =>
          conversation.contact_id === firstConversation.contact_id
            ? { ...conversation, is_unread: false }
            : conversation
        ) || current
      );

      api.setReadState(firstConversation.contact_id, false).catch(async (err) => {
        console.error("Failed to mark the initial conversation as read:", err);
        await refreshConversations();
        showToast("Couldn't mark this conversation as read.", "error");
      });
    }
  }, [
    conversations,
    requestedContactId,
    requestedContactParam,
    selectedId,
    conversationStatePending,
    setSearchParams,
    showToast,
  ]);

  useEffect(() => {
    if (!conversations || selectedId == null) return;
    const stillAccessible = conversations.some(
      (conversation) => Number(conversation.contact_id) === Number(selectedId)
    );
    if (stillAccessible) return;

    // Retain an explicit target after access is revoked; never open a
    // different customer as a substitute for the linked conversation.
    const nextConversation = requestedContactParam === null ? conversations[0] : null;
    setSelectedId(nextConversation?.contact_id ?? null);
    setMessages([]);
    setCustomerEditNotices([]);
    setHasMoreOlderMessages(false);
    setContactDetailsOpen(false);
    setWhatsAppTemplateOpen(false);
    setMobileThreadOpen(false);
    if (requestedContactParam === null) setSearchParams({}, { replace: true });
  }, [conversations, selectedId, requestedContactParam, setSearchParams]);

  useEffect(() => {
    if (selectedId == null) return;
    let cancelled = false;
    const requestVersion = ++threadRequestVersionRef.current;

    async function initialLoad() {
      setMessagesLoading(true);
      try {
        const data = await api.getMessages(selectedId, {
          includeMedia: false,
          limit: MESSAGE_PAGE_SIZE,
          includeMutationNotices: true,
        });
        if (
          !cancelled &&
          selectedIdRef.current === selectedId &&
          threadRequestVersionRef.current === requestVersion
        ) {
          setMessages(data.messages || []);
          setCustomerEditNotices(data.mutationNotices || []);
          setHasMoreOlderMessages(!!data.hasMore);
        }
      } catch (err) {
        console.error("Failed to load messages:", err);
      } finally {
        if (!cancelled && selectedIdRef.current === selectedId) {
          setMessagesLoading(false);
        }
      }
    }

    setOlderMessagesLoading(false);
    setActionPending(false);
    setMessages([]);
    setCustomerEditNotices([]);
    setHasMoreOlderMessages(false);
    initialLoad();

    return () => {
      cancelled = true;
      threadRequestVersionRef.current += 1;
    };
  }, [selectedId]);

  useEffect(() => {
    if (selectedId == null) {
      setAcquisitionContext(null);
      setAcquisitionLoading(false);
      return undefined;
    }

    let cancelled = false;
    setAcquisitionContext(null);
    setAcquisitionLoading(true);
    api.getConversationAttribution(selectedId)
      .then((data) => {
        if (!cancelled && selectedIdRef.current === selectedId) {
          setAcquisitionContext(data);
        }
      })
      .catch((err) => {
        console.error("Failed to load acquisition details:", err);
        if (!cancelled && selectedIdRef.current === selectedId) {
          setAcquisitionContext(null);
        }
      })
      .finally(() => {
        if (!cancelled && selectedIdRef.current === selectedId) {
          setAcquisitionLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedId]);
  useEffect(() => {
    const source = new EventSource("/api/conversations/events", { withCredentials: true });
    const pendingContactIds = new Set();
    let pendingUnknownConversationChange = false;
    let pendingUnknownConversationReason = "unknown_conversation_event";
    let pendingMessageMutation = false;
    let debounceTimer = null;
    const pendingThreadIds = new Set();
    let pendingUnknownThreadChange = false;
    let pendingAttributionRefresh = false;
    let hiddenChanges = false;
    let refreshInFlight = false;
    let refreshStopped = false;
    let recoveryNeeded = false;

    function hasPendingRefresh() {
      return pendingContactIds.size > 0 || pendingUnknownConversationChange ||
        pendingThreadIds.size > 0 || pendingUnknownThreadChange ||
        pendingMessageMutation || pendingAttributionRefresh;
    }

    function deferHiddenRefresh() {
      if (document.visibilityState !== "hidden") return false;
      hiddenChanges = true;
      return true;
    }

    function handleVisibilityChanged() {
      if (document.visibilityState === "hidden") {
        // Hiding alone is not a data change. Preserve an already queued read.
        hiddenChanges ||= debounceTimer != null;
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = null;
        return;
      }
      if (!hiddenChanges && !recoveryNeeded) return;
      hiddenChanges = false;
      // Flush the exact changes received while hidden. Unknown permission
      // events and reconnects still retain their full authorized-list refresh.
      schedulePendingRefresh();
    }

    function scheduleRefresh(contactId = null, sourceReason = "unknown_conversation_event",
      { refreshThread = true, refreshAttribution = false } = {}) {
      pendingAttributionRefresh ||= refreshAttribution;
      if (sourceReason === "message_mutation") pendingMessageMutation = true;
      const id = Number(contactId);
      if (contactId != null && Number.isSafeInteger(id) && id > 0) {
        if (!pendingUnknownConversationChange) pendingContactIds.add(id);
        if (refreshThread && !pendingUnknownThreadChange) pendingThreadIds.add(id);
      } else {
        // Never drop a redacted/unknown permission change merely because
        // an identified conversation changes in the same debounce window.
        pendingUnknownConversationChange = true;
        // Pipeline-only events still recheck the authorized list, but do not
        // add message reads. Preserve any conversation refresh already queued.
        pendingUnknownThreadChange ||= refreshThread;
        pendingUnknownConversationReason = sourceReason;
      }
      // Bound memory for tabs left hidden through large event bursts.
      if (pendingContactIds.size > 100 || pendingThreadIds.size > 100) {
        pendingContactIds.clear();
        pendingThreadIds.clear();
        pendingUnknownConversationChange = true;
        pendingUnknownThreadChange = true;
      }
      schedulePendingRefresh();
    }

    function schedulePendingRefresh(delayMs = REALTIME_DEBOUNCE_MS) {
      if (refreshStopped || deferHiddenRefresh()) return;
      // Events during an authorized read remain in the pending sets. Never
      // launch overlapping summary/thread/attribution batches from SSE.
      if (refreshInFlight) return;
      // Do not starve a queued batch under continuous realtime traffic.
      if (debounceTimer) return;

      debounceTimer = setTimeout(async () => {
        debounceTimer = null;
        if (refreshStopped || deferHiddenRefresh() || refreshInFlight) return;
        refreshInFlight = true;
        const recovering = recoveryNeeded;
        recoveryNeeded = false;
        let failed = false;
        try {
          const changedContacts = new Set(pendingContactIds);
          const unknownOrRedacted = recovering || pendingUnknownConversationChange;
          const unknownReason = recovering ? "reconnect" : pendingUnknownConversationReason;
          const refreshMutation = recovering || pendingMessageMutation;
          const changedThreads = new Set(pendingThreadIds);
          const unknownThreadChange = recovering || pendingUnknownThreadChange;
          const refreshAttribution = recovering || pendingAttributionRefresh;
          pendingThreadIds.clear();
          pendingUnknownThreadChange = false;
          pendingAttributionRefresh = false;
          pendingMessageMutation = false;
          pendingContactIds.clear();
          pendingUnknownConversationChange = false;
          pendingUnknownConversationReason = "unknown_conversation_event";
          debounceTimer = null;

          const knownIds = knownSummaryRefreshIds(changedContacts);
          if (!unknownOrRedacted && knownIds) {
            try {
              // Two or three named changes use small, individually authorized
              // summaries instead of a repeated 2 MB full Inbox snapshot.
              await settleInboxReads(knownIds.map(id => refreshConversationSummary(id)));
            } catch {
              // Recheck the full staff-visible set after a revoked assignment,
              // deleted contact, backend failure or other missing summary.
              if (refreshStopped) return;
              failed = (await refreshConversations("summary_fallback")) === false;
            }
          } else if (unknownOrRedacted || changedContacts.size > 0) {
            // A reconnect or redacted staff SSE MUST always recheck the full
            // authorized list, even when known contacts also changed.
            failed = (await refreshConversations(
              unknownOrRedacted ? unknownReason : "multi_contact_event"
            )) === false;
          }

          if (refreshStopped || failed) return;
          const currentId = selectedIdRef.current;
          if (
            currentId != null &&
            (unknownThreadChange || changedThreads.has(Number(currentId)))
          ) {
            const messagesOk = await refreshMessagesForContact(currentId, {refreshCurrent: refreshMutation});
            failed ||= messagesOk === false;
            if (!refreshStopped && unknownOrRedacted && selectedIdRef.current === currentId) {
              const deliveryOk = await reconcileLoadedDeliveryStatuses(currentId);
              failed ||= deliveryOk === false;
            }
          }
          if (!refreshStopped && currentId != null && refreshAttribution &&
              selectedIdRef.current === currentId) {
            const attributionOk = await refreshAcquisitionContext(currentId);
            failed ||= attributionOk === false;
          }
        } catch (error) {
          failed = true;
          console.error("Realtime Inbox refresh failed:", error);
        } finally {
          refreshInFlight = false;
          // One automatic retry. Further failures retain recovery until
          // another event, reconnect or visibility change, not endless polling.
          if (failed) recoveryNeeded = true;
          if (!refreshStopped && (hasPendingRefresh() || (failed && !recovering))) {
            schedulePendingRefresh(failed ? 2000 : REALTIME_DEBOUNCE_MS);
          }
        }
      }, delayMs);
    }

    function schedulePipelineListRefresh(payload) {
      const id = pipelineRefreshContactId(payload, conversationsRef.current);
      const currentId = selectedIdRef.current;
      const currentLeadId = acquisitionContextRef.current?.lead?.id;
      const refreshAttribution = currentId != null && (id != null
        ? Number(id) === Number(currentId)
        : payload?.leadId == null || currentLeadId == null ||
          Number(payload.leadId) === Number(currentLeadId));
      // One shared debounce merges pipeline and conversation updates without
      // dropping unknown permission changes or a pending message refresh.
      scheduleRefresh(id, "pipeline_unknown_event", {refreshThread:false, refreshAttribution});
    }

    function handleConversationChanged(event) {
      try {
        const payload = JSON.parse(event.data || "{}");
        if (document.visibilityState === "hidden") {
          // Inline edits/status/reaction patches are deferred too. Reload
          // loaded rows only when this contact (or an unknown one) changed.
          if (isInboxPresentationOnlyEvent(payload)) {
            scheduleRefresh(payload.contactId, "unknown_conversation_event", {refreshThread:false});
          } else {
            scheduleRefresh(payload.contactId ?? null, "message_mutation");
          }
          return;
        }
        if (
          payload.message &&
          payload.contactId != null &&
          Number(payload.contactId) === Number(selectedIdRef.current)
        ) {
          setMessages((current) =>
            current.some((message) => Number(message.id) === Number(payload.message.id))
              ? mergeMessages(current, [payload.message])
              : current
          );
        }
        if (
          payload.contactId != null &&
          Number(payload.contactId) === Number(selectedIdRef.current) &&
          payload.messageId != null &&
          Object.prototype.hasOwnProperty.call(payload, "deliveryStatus")
        ) {
          setMessages((current) =>
            current.map((message) =>
              Number(message.id) === Number(payload.messageId)
                ? mergeMessageState(message, {
                    whatsapp_message_id: Object.prototype.hasOwnProperty.call(
                      payload,
                      "whatsappMessageId"
                    )
                      ? payload.whatsappMessageId
                      : message.whatsapp_message_id,
                    delivery_status: payload.deliveryStatus,
                    delivery_error: payload.deliveryError || null,
                  })
                : message
            )
          );
        }
        if (
          payload.contactId != null &&
          Number(payload.contactId) === Number(selectedIdRef.current) &&
          payload.messageId != null &&
          Array.isArray(payload.reactions)
        ) {
          setMessages((current) =>
            current.map((message) =>
              Number(message.id) === Number(payload.messageId)
                ? mergeMessageState(message, { reactions: payload.reactions })
                : message
            )
          );
        }
        // Cosmetic reaction only for identified activity in the open conversation.
        // Do not infer AI generation, bookings or customer activity from redacted events.
        const mascotEvent = classifyMascotEvent(payload, selectedIdRef.current);
        if (mascotEvent) {
          const now = Date.now();
          setMascotActivity(previous => nextMascotActivity(previous, mascotEvent, now));
        }
        if (payload.reason === "message_mutation") pendingMessageMutation = true;
        scheduleRefresh(payload.contactId ?? null, "unknown_conversation_event", {
          refreshThread: inboxEventNeedsMessageRefresh(
            payload, selectedIdRef.current, messagesRef.current),
        });
      } catch (err) {
        console.error("Failed to parse realtime Inbox event:", err);
        scheduleRefresh();
      }
    }

    function handlePipelineChanged(event) {
      // Single-contact changes refresh the same permission-checked summary as
      // conversation events. Unknown, multi-contact, or redacted staff events
      // retain the full-list safety path without changing the 250ms debounce.
      let payload = {};
      try {
        payload = JSON.parse(event.data || "{}");
      } catch {
        // Malformed events must trigger a full refresh.
      }
      schedulePipelineListRefresh(payload);
    }

    function handleLatestAdChanged(event) {
      // No list, message, or pipeline refresh is necessary: this notification
      // updates only the currently open chat's verified ad banner.
      const currentId = selectedIdRef.current;
      if (currentId == null) return;
      try {
        const payload = JSON.parse(event.data || "{}");
        if (payload.contactId != null && Number(payload.contactId) !== Number(currentId)) {
          return;
        }
      } catch {
        // Redacted or malformed signals are safe to recheck through the
        // permission-checked selected-contact endpoint only.
      }
      // Coalesce banner refreshes with pipeline/conversation batches, rather
      // than opening another attribution request for each ad event.
      pendingAttributionRefresh = true;
      schedulePendingRefresh();
    }

    const startup = createInboxLiveStartup({
      loadInitial: () => {
        if (document.visibilityState === "hidden") scheduleRefresh(null, "startup");
        else void refreshConversations("startup");
      },
      refreshOnReconnect: () => {
        pendingMessageMutation = true;
        scheduleRefresh(null, "reconnect", {refreshAttribution:true});
      },
    });
    source.addEventListener("conversation_changed", handleConversationChanged);
    source.addEventListener("pipeline_changed", handlePipelineChanged);
    source.addEventListener("inbox_latest_ad_changed", handleLatestAdChanged);
    source.onopen = () => startup.onOpen();
    source.onerror = () => {};
    document.addEventListener("visibilitychange", handleVisibilityChanged);

    return () => {
      refreshStopped = true;
      startup.stop();
      if (debounceTimer) clearTimeout(debounceTimer);
      document.removeEventListener("visibilitychange", handleVisibilityChanged);
      source.removeEventListener("conversation_changed", handleConversationChanged);
      source.removeEventListener("pipeline_changed", handlePipelineChanged);
      source.removeEventListener("inbox_latest_ad_changed", handleLatestAdChanged);
      source.close();
    };
  }, []);

  async function loadOlderMessages() {
    if (selectedId == null || olderMessagesLoading || !hasMoreOlderMessages) return;
    const contactId = selectedId;
    const oldestId = messages.find((message) => Number.isInteger(message.id))?.id;
    if (!oldestId) return;

    setOlderMessagesLoading(true);
    try {
      const data = await api.getMessages(contactId, {
        includeMedia: false,
        limit: MESSAGE_PAGE_SIZE,
        beforeId: oldestId,
      });
      if (selectedIdRef.current === contactId) {
        setMessages((prev) => mergeMessages(data.messages || [], prev));
        setHasMoreOlderMessages(!!data.hasMore);
      }
    } catch (err) {
      console.error("Failed to load older messages:", err);
      showToast("Couldn't load older messages. Please try again.", "error");
    } finally {
      if (selectedIdRef.current === contactId) setOlderMessagesLoading(false);
    }
  }

  async function handleTakeOver() {
    if (selectedId == null) return;
    const contactId = selectedId;
    setActionPending(true);
    try {
      await api.takeOver(contactId);
      await refreshConversations();
    } catch (err) {
      console.error("Failed to take over conversation:", err);
      showToast("Couldn't take over this conversation — please try again.", "error");
    } finally {
      if (selectedIdRef.current === contactId) setActionPending(false);
    }
  }

  async function handleEnableSecondaryAi() {
    if (selectedId == null) return;
    const contactId = selectedId;
    const snapshot = conversations?.find((item) =>
      Number(item.contact_id) === Number(contactId));
    if (!snapshot || !window.confirm(
      "Enable AI for this contact for 7 days? Only new customer messages can receive AI replies. " +
      "Follow-ups may start only from messages received after approval. " +
      "Opt-outs, unresolved staff issues and WhatsApp rules still apply."
    )) return;
    setActionPending(true);
    try {
      await api.enableSecondaryAi(contactId, snapshot.updated_at);
      await refreshConversations();
      showToast("AI approved for 7 days. No old messages or follow-ups were replayed.", "success");
    } catch (err) {
      console.error("Failed to enable secondary AI:", err);
      showToast(err?.status === 409
        ? "AI approval blocked or conversation changed. Refresh and review the contact."
        : "Couldn't enable AI for this contact.", "error");
      if (err?.status === 409) await refreshConversations();
    } finally {
      if (selectedIdRef.current === contactId) setActionPending(false);
    }
  }

  async function handleReturnToAi() {
    if (selectedId == null) return;
    const contactId = selectedId;
    const snapshot = conversations?.find((item) =>
      Number(item.contact_id) === Number(contactId));
    // A genuine staff handoff requires staff to deliberately confirm that
    // the customer's outstanding request was addressed. Merely sending a
    // message does not prove that a safety / staff issue is resolved.
    if (snapshot?.attention_reason === "AI handed off this conversation." &&
        !window.confirm("Have you fully addressed this customer's staff request? Returning to AI may allow follow-up messages within the normal messaging window.")) {
      return;
    }
    setActionPending(true);
    try {
      await api.returnToAi(contactId, snapshot?.updated_at || null);
      await refreshConversations();
    } catch (err) {
      console.error("Failed to return conversation to AI:", err);
      showToast(err?.status === 409
        ? "Conversation changed or the staff handoff is still unresolved. Refresh and review the latest messages before returning to AI."
        : "Couldn't return this conversation to the AI — please try again.", "error");
      if (err?.status === 409) await refreshConversations();
    } finally {
      if (selectedIdRef.current === contactId) setActionPending(false);
    }
  }

  async function handleDismissAttention() {
    if (selectedId == null) return;
    const contactId = selectedId;
    const conversation = conversations?.find((item) => Number(item.contact_id) === Number(contactId));
    const unresolved = Number(conversation?.pending_review_count) || 0;
    const reviewNoun = hasUnavailableReview(conversation) ? "review" : "review question";
    if (unresolved > 0 && !window.confirm(`Resolve all ${unresolved} pending ${reviewNoun}${unresolved === 1 ? "" : "s"}? Please confirm that staff has checked the reviews. Automated follow-ups may resume.`)) {
      return;
    }
    setActionPending(true);
    try {
      await api.setAttention(contactId, false);
      await refreshConversations();
    } catch (err) {
      console.error("Failed to dismiss attention flag:", err);
      showToast("Couldn't dismiss attention. Please try again.", "error");
    } finally {
      if (selectedIdRef.current === contactId) setActionPending(false);
    }
  }

  async function handleResolveReview(reviewId) {
    if (selectedId == null || !Number.isSafeInteger(Number(reviewId))) return;
    const contactId = selectedId;
    setActionPending(true);
    try {
      await api.resolveAiReview(contactId, reviewId);
      await refreshConversations();
    } catch (err) {
      console.error("Failed to resolve review question:", err);
      showToast("Couldn't mark this question resolved. Please try again.", "error");
      await refreshConversations();
    } finally {
      if (selectedIdRef.current === contactId) setActionPending(false);
    }
  }

  function updateConversationLocally(contactId, updates) {
    // Staff changes must win over older full-list AND single-contact reads.
    const mutationVersion = ++inboxRequestClockRef.current;
    lastCommittedSummaryStartRef.current = mutationVersion;
    latestLocalEditByContactRef.current.set(Number(contactId), mutationVersion);
    setConversations((current) =>
      current?.map((conversation) =>
        conversation.contact_id === contactId ? { ...conversation, ...updates } : conversation
      ) || current
    );
  }

  async function handleSelectConversation(contactId) {
    const conversation = conversations?.find((item) => item.contact_id === contactId);
    // Updating a conversation can move it out of the current filter.
    // Keep its explicitly opened thread visible until staff change filters.
    setKeepExplicitlyOpenedThread(true);
    setSelectedId(contactId);
    setSearchParams({ contact: String(contactId) }, { replace: true });
    setMobileThreadOpen(true);
    if (!conversation?.is_unread) return;

    updateConversationLocally(contactId, { is_unread: false });
    try {
      await api.setReadState(contactId, false);
    } catch (err) {
      console.error("Failed to mark conversation as read:", err);
      await refreshConversations();
      showToast("Couldn't mark this conversation as read.", "error");
    }
  }

  async function handleToggleFollowUp() {
    const conversation = conversations?.find((item) => item.contact_id === selectedId);
    if (!conversation || conversationStatePending) return;

    const needsFollowUp = !conversation.needs_follow_up;
    setConversationStatePending(true);
    updateConversationLocally(conversation.contact_id, { needs_follow_up: needsFollowUp });
    try {
      await api.setFollowUp(conversation.contact_id, needsFollowUp);
    } catch (err) {
      console.error("Failed to update follow-up state:", err);
      updateConversationLocally(conversation.contact_id, {
        needs_follow_up: conversation.needs_follow_up,
      });
      showToast("Couldn't update the follow-up flag.", "error");
    } finally {
      setConversationStatePending(false);
    }
  }

  async function handleToggleArchive(contactId) {
    const id = Number(contactId);
    const conversation = conversationsRef.current?.find((item) => Number(item.contact_id) === id);
    if (!conversation || conversationStatePending || !canManageLeads) return;
    const archived = !Boolean(conversation.inbox_archived_at);
    setConversationStatePending(true);
    // Optimistic UI keeps swipes snappy; the server owns the durable shared
    // state. Never modify AI mode, follow-up flag or message contents.
    updateConversationLocally(id, {
      inbox_archived_at: archived ? new Date().toISOString() : null,
    });
    // Return to Chats immediately for a native-feeling archive action,
    // rather than leaving a disappearing thread on screen during the request.
    const wasOpen = Number(selectedIdRef.current) === id;
    const previousSearchParams = new URLSearchParams(searchParams);
    const previousMobileThreadOpen = mobileThreadOpen;
    const previousExplicitThread = keepExplicitlyOpenedThread;
    if (wasOpen) {
      archiveReturningToListRef.current = true;
      setSelectedId(null);
      setSearchParams({}, { replace: true });
      setMobileThreadOpen(false);
      setKeepExplicitlyOpenedThread(false);
    }
    try {
      await api.setInboxArchived(id, archived);
      // A late list refresh or deep-link selection must not reopen the archived
      // thread after the server confirms the action.
      if (wasOpen && (selectedIdRef.current == null || Number(selectedIdRef.current) === id)) {
        setSelectedId(null);
        setSearchParams({}, { replace: true });
        setMobileThreadOpen(false);
        setKeepExplicitlyOpenedThread(false);
      }
      showToast(archived ? "Chat archived." : "Chat restored.", "info");
      return true;
    } catch (err) {
      console.error("Failed to update Inbox archive:", err);
      updateConversationLocally(id, { inbox_archived_at: conversation.inbox_archived_at || null });
      // Restore the exact thread/navigation state if the server rejected the change.
      if (wasOpen) {
        archiveReturningToListRef.current = false;
        setSelectedId(id);
        setSearchParams(previousSearchParams, { replace: true });
        setMobileThreadOpen(previousMobileThreadOpen);
        setKeepExplicitlyOpenedThread(previousExplicitThread);
      }
      showToast("Couldn't update archive. Please try again.", "error");
      return false;
    } finally {
      setConversationStatePending(false);
    }
  }

  async function handleToggleUnread() {
    const conversation = conversations?.find((item) => item.contact_id === selectedId);
    if (!conversation || conversationStatePending) return;

    const isUnread = !conversation.is_unread;
    setConversationStatePending(true);
    updateConversationLocally(conversation.contact_id, { is_unread: isUnread });
    try {
      await api.setReadState(conversation.contact_id, isUnread);
    } catch (err) {
      console.error("Failed to update read state:", err);
      updateConversationLocally(conversation.contact_id, { is_unread: conversation.is_unread });
      showToast("Couldn't update the read state.", "error");
    } finally {
      setConversationStatePending(false);
    }
  }

  async function handleRetryMessage(messageId) {
    const contactId = selectedIdRef.current;
    if (contactId == null) return;

    setMessages((current) =>
      current.map((message) =>
        message.id === messageId ? { ...message, _retrying: true } : message
      )
    );

    try {
      const result = await api.retryMessage(contactId, messageId);
      if (selectedIdRef.current === contactId) {
        setMessages((current) =>
          current.map((message) =>
            message.id === messageId
              ? {
                  ...mergeMessageState(message, result),
                  _retrying: false,
                }
              : message
          )
        );
      }
      await refreshConversations();

      if (result.accepted) {
        showToast("Message queued again.", "info");
      } else {
        showToast(result.retry_error || "WhatsApp still couldn't accept this message.", "warning");
      }
    } catch (err) {
      console.error("Failed to retry message:", err);
      if (selectedIdRef.current === contactId) {
        setMessages((current) =>
          current.map((message) =>
            message.id === messageId ? { ...message, _retrying: false } : message
          )
        );
      }
      showToast(err.message || "Couldn't retry this message.", "error");
    }
  }

  function makeOptimisticId() {
    return `optimistic-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  function adjustOutboundPending(contactId, delta) {
    setOutboundPendingByContact((current) => {
      const key = String(contactId);
      const nextCount = Math.max(0, Number(current[key] || 0) + delta);
      if (nextCount === Number(current[key] || 0)) return current;
      const next = { ...current };
      if (nextCount > 0) next[key] = nextCount;
      else delete next[key];
      return next;
    });
  }

  function enqueueOutbound(contactId, task, requestId = null) {
    const key = String(contactId);
    const previous =
      outboundQueueByContactRef.current.get(key) || Promise.resolve();

    adjustOutboundPending(contactId, 1);
    const queuedAt = performance.now();
    const run = previous.catch(() => {}).then(async () => {
      const requestStartedAt = performance.now();
      if (requestId) console.info("[Inbox outbound queue]", { requestId, contactId, queueWaitMs: Math.round(requestStartedAt - queuedAt), status: "started" });
      try { return await task(); }
      finally { if (requestId) console.info("[Inbox outbound queue]", { requestId, contactId, requestMs: Math.round(performance.now() - requestStartedAt), status: "finished" }); }
    });
    const tail = run.catch(() => {});
    outboundQueueByContactRef.current.set(key, tail);

    return run.finally(() => {
      adjustOutboundPending(contactId, -1);
      if (outboundQueueByContactRef.current.get(key) === tail) {
        outboundQueueByContactRef.current.delete(key);
      }
    });
  }

  async function handleSend(text, replyToMessageId = null) {
    if (selectedId == null || !text.trim()) return;
    const contactId = selectedId;

    const optimisticId = makeOptimisticId();
    const replyTarget = replyToMessageId == null
      ? null
      : messagesRef.current.find((message) => Number(message.id) === Number(replyToMessageId));
    const replyPreview = buildReplyPreview(replyTarget);
    setMessages((prev) => [
      ...prev,
      {
        id: optimisticId,
        role: "assistant",
        content: text.trim(),
        sent_by_username: username,
        created_at: new Date().toISOString(),
        media_url: null,
        media_base64: null,
        media_mime_type: null,
        reply_to_provider_message_id: replyTarget?.whatsapp_message_id || null,
        reply_preview: replyPreview,
        _optimistic: true,
      },
    ]);

    try {
      const result = await enqueueOutbound(
        contactId,
        () => api.sendMessage(contactId, text.trim(), replyToMessageId)
      );
      const visibleResult = replyPreview ? { ...result, reply_preview: replyPreview } : result;
      if (selectedIdRef.current === contactId) {
        setMessages((prev) => mergeMessages(prev.filter((m) => m.id !== optimisticId), [visibleResult]));
      }
      void refreshConversations();
      if (result?.bookingSyncWarning) {
        showToast(result.bookingSyncWarning, "warning");
      } else if (result?.bookingSynced) {
        showToast("Appointment confirmed and saved in Pipeline.", "success");
        if (Number(selectedIdRef.current) === Number(contactId)) {
          const now = Date.now();
          setMascotActivity(previous => nextMascotActivity(previous, {
            kind: "success", contactId: Number(contactId), key: "booking:" + (result.id ?? optimisticId),
          }, now));
        }
      }
      if (result?.delivery_unknown === true) {
        showToast(
          "Message send could not be confirmed. Check WhatsApp before retrying to avoid sending it twice.",
          "warning"
        );
      } else if (result?.delivered === false) {
        showToast(`Message saved but WhatsApp delivery failed — the ${ui.customerSingular} may not have received it. Please try resending.`, "warning");
      }
    } catch (err) {
      console.error("Failed to send message:", err);
      if (selectedIdRef.current === contactId) {
        setMessages((prev) => prev.filter((m) => m.id !== optimisticId));
      }
      showToast(err.message || "Couldn't send that message — please try again.", "error");
      throw err;
    }
  }

  async function handleSendImage(file, caption, replyToMessageId = null) {
    if (selectedId == null || !file) return;
    const contactId = selectedId;
    const requestId = imagePreparationTraces.get(file)?.requestId || inboxRequestId();
    let previewRetained = false;

    const optimisticId = makeOptimisticId();
    const previewUrl = URL.createObjectURL(file);
    const replyTarget = replyToMessageId == null
      ? null
      : messagesRef.current.find((message) => Number(message.id) === Number(replyToMessageId));
    const replyPreview = buildReplyPreview(replyTarget);
    setMessages((prev) => [
      ...prev,
      {
        id: optimisticId,
        role: "assistant",
        content: caption,
        sent_by_username: username,
        created_at: new Date().toISOString(),
        media_url: null,
        media_base64: null,
        media_mime_type: null,
        previewUrl,
        reply_to_provider_message_id: replyTarget?.whatsapp_message_id || null,
        reply_preview: replyPreview,
        _optimistic: true,
        _uploading: true,
      },
    ]);

    try {
      const result = await enqueueOutbound(
        contactId,
        () => api.sendImage(contactId, file, caption, replyToMessageId, requestId),
        requestId
      );
      const visibleResult = { ...result, ...(replyPreview ? { reply_preview: replyPreview } : {}), previewUrl, _requestId: requestId, _responseAt: performance.now() };
      if (selectedIdRef.current === contactId) {
        previewRetained = true;
        setMessages((prev) => mergeMessages(prev.filter((m) => m.id !== optimisticId), [visibleResult]));
      }
      void refreshConversations();
      if (result?.delivery_unknown === true) {
        showToast(
          "Image send could not be confirmed. Check WhatsApp before retrying to avoid sending it twice.",
          "warning"
        );
      } else if (result?.delivered === false) {
        showToast(`Image saved but WhatsApp delivery failed — the ${ui.customerSingular} may not have received it. Please try resending.`, "warning");
      }
    } catch (err) {
      console.error("Failed to send image:", err);
      if (selectedIdRef.current === contactId) {
        setMessages((prev) => prev.filter((m) => m.id !== optimisticId));
      }
      showToast(err.message || "Couldn't send that image — please try again.", "error");
      throw err;
    } finally {
      if (!previewRetained) URL.revokeObjectURL(previewUrl);
    }
  }

  async function handleSendAttachment(file, kind, caption, replyToMessageId = null) {
    if (selectedId == null || !file || !kind) return;
    const contactId = selectedId;
    const requestId = inboxRequestId();
    const optimisticId = makeOptimisticId();
    const previewUrl = kind === "video" ? URL.createObjectURL(file) : null;
    let previewRetained = false;
    const replyTarget = replyToMessageId == null
      ? null
      : messagesRef.current.find((message) => Number(message.id) === Number(replyToMessageId));
    const replyPreview = buildReplyPreview(replyTarget);
    const mimeType = kind === "video" ? "video/mp4" : (file.type || "application/octet-stream");

    setMessages((prev) => [
      ...prev,
      {
        id: optimisticId,
        role: "assistant",
        content: caption,
        sent_by_username: username,
        created_at: new Date().toISOString(),
        media_url: null,
        media_base64: null,
        media_mime_type: mimeType,
        has_media_attachment: false,
        media_filename: file.name,
        previewUrl,
        reply_to_provider_message_id: replyTarget?.whatsapp_message_id || null,
        reply_preview: replyPreview,
        _optimistic: true,
        _uploading: true,
      },
    ]);

    try {
      const result = await enqueueOutbound(
        contactId,
        () => kind === "video"
          ? api.sendVideo(contactId, file, caption, replyToMessageId, requestId)
          : api.sendDocument(contactId, file, caption, replyToMessageId, requestId),
        requestId
      );
      const visibleResult = {
        ...result,
        ...(replyPreview ? { reply_preview: replyPreview } : {}),
        ...(result.media_filename ? {} : { media_filename: file.name }),
        _requestId: requestId,
        _responseAt: performance.now(),
      };
      if (selectedIdRef.current === contactId) {
        setMessages((prev) =>
          mergeMessages(prev.filter((message) => message.id !== optimisticId), [visibleResult])
        );
      }
      void refreshConversations();
      const label = kind === "video" ? "Video" : "Document";
      if (result?.delivery_unknown === true) {
        showToast(`${label} send could not be confirmed. Check the customer chat before retrying to avoid duplicates.`, "warning");
      } else if (result?.delivered === false) {
        showToast(`${label} was saved but delivery failed. Please try resending.`, "warning");
      }
    } catch (err) {
      console.error(`Failed to send ${kind} attachment:`, err);
      if (selectedIdRef.current === contactId) {
        setMessages((prev) => prev.filter((message) => message.id !== optimisticId));
      }
      showToast(err.message || `Couldn't send that ${kind}.`, "error");
      throw err;
    } finally {
      if (previewUrl && !previewRetained) URL.revokeObjectURL(previewUrl);
    }
  }

  async function handleSendVoice(recording, mimeType, replyToMessageId = null) {
    if (selectedId == null || !recording) return;
    const contactId = selectedId;
    const replyTarget = replyToMessageId == null
      ? null
      : messagesRef.current.find((message) => Number(message.id) === Number(replyToMessageId));
    const replyPreview = buildReplyPreview(replyTarget);

    try {
      const result = await enqueueOutbound(
        contactId,
        () => api.sendVoice(contactId, recording, mimeType, replyToMessageId)
      );
      const visibleResult = replyPreview ? { ...result, reply_preview: replyPreview } : result;
      if (selectedIdRef.current === contactId) {
        setMessages((prev) => mergeMessages(prev, [{ ...visibleResult, has_media_attachment: true }]));
      }
      void refreshConversations();
      if (result?.delivery_unknown === true) {
        showToast(
          "Voice message send could not be confirmed. Check WhatsApp before recording it again to avoid duplicates.",
          "warning"
        );
      } else if (result?.delivered === false) {
        showToast(`Voice message saved but WhatsApp delivery failed — the ${ui.customerSingular} may not have received it. Please try recording again.`, "warning");
      } else if (result?.transcribed === false) {
        showToast("Voice message sent. Its transcript couldn't be generated, but the recording was saved.", "info");
      }
    } catch (err) {
      console.error("Failed to send voice message:", err);
      showToast(err.message || "Couldn't send that voice message — please try again.", "error");
      throw err;
    }
  }

  async function handleForwardMessage(messageId, targetContactIds) {
    if (selectedId == null || !Number.isInteger(Number(messageId))) return null;
    const sourceContactId = selectedId;
    const requestId = inboxRequestId();
    const startedAt = performance.now();
    const result = await api.forwardMessage(sourceContactId, messageId, targetContactIds, requestId);
    console.info("[Inbox forward request]", { requestId, totalMs: Math.round(performance.now() - startedAt), targets: targetContactIds.length });
    const visibleMessages = (result?.results || [])
      .filter((item) => Number(item.contactId) === Number(selectedIdRef.current) && item.message)
      .map((item) => item.message);
    if (visibleMessages.length) {
      setMessages((current) => mergeMessages(current, visibleMessages));
    }
    void refreshConversations();
    return result;
  }

  function handleBackToConversationList() {
    setMobileThreadOpen(false);
    setSearchParams({}, { replace: true });
  }

  const explicitTargetMismatch = requestedContactParam !== null &&
    (requestedContactId === null || Number(selectedId) !== requestedContactId);
  const selectedContact = explicitTargetMismatch ? null : conversations?.find((c) => c.contact_id === selectedId);
  const deepLinkUnavailable = requestedContactParam !== null && conversations !== null &&
    !inboxPageLoading && !conversations.some((c) => Number(c.contact_id) === requestedContactId);
  const selectedContactIsFilteredOut =
    selectedContact && visibleConversationIds !== null &&
    !keepExplicitlyOpenedThread &&
    !visibleConversationIds.includes(selectedContact.contact_id);
  // Hide the mobile list and navigation only when a real thread is visible.
  // An invalid link or a filtered-out conversation must leave navigation usable.
  const visibleMobileThreadOpen = mobileThreadOpen && Boolean(selectedContact) && !selectedContactIsFilteredOut;
  useLayoutEffect(() => {
    setInboxThreadOpen(visibleMobileThreadOpen);
    return () => setInboxThreadOpen(false);
  }, [setInboxThreadOpen, visibleMobileThreadOpen]);

  return (
    <div ref={mascotHostRef} className="wa-inbox-shell relative flex h-full min-w-0 overflow-hidden bg-[var(--color-bg)]">
      <ConversationList
        conversations={conversations}
        selectedId={explicitTargetMismatch ? null : selectedId}
        deepLinkUnavailable={deepLinkUnavailable}
        onSelect={handleSelectConversation}
        onToggleArchive={handleToggleArchive}
        archivePending={conversationStatePending}
        canManageLeads={canManageLeads}
        onSelectArchived={openArchivedConversation}
        onVisibleConversationsChange={setVisibleConversationIds}
        onExplicitFilterChange={() => setKeepExplicitlyOpenedThread(false)}
        onFiltersChange={handleInboxFiltersChange}
        paging={inboxPage}
        onLoadMore={loadMoreInboxConversations}
        pageLoading={inboxPageLoading}
        olderPageLoading={olderPageLoading}
        mobileThreadOpen={visibleMobileThreadOpen}
        currentUsername={username}
        canViewAllLeads={canViewAllLeads}
        showUnassignedAssignment={showUnassignedAssignment}
        customerPlural={ui.customerPlural}
      />
      {selectedContactIsFilteredOut ? (
        <section
          className="hidden min-w-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center lg:flex"
          aria-label="No conversation selected"
        >
          <ChatOutlineIcon className="h-9 w-9 text-[var(--color-text-muted)]" />
          <h2 className="text-sm font-semibold text-[var(--color-text)]">
            Select a conversation from the filtered list
          </h2>
          <p className="max-w-sm text-xs text-[var(--color-text-muted)]">
            The previously open conversation does not match your current Inbox filters.
          </p>
        </section>
      ) : (
      <ThreadView
        key={selectedId ?? "no-conversation"}
        initialDraft={draftsByContactRef.current.get(Number(selectedId)) || ""}
        onDraftChange={(text) => {
          if (selectedId == null) return;
          const id = Number(selectedId);
          if (!text) {
            draftsByContactRef.current.delete(id);
          } else {
            // Cap memory used by open drafts without persisting private content.
            draftsByContactRef.current.delete(id);
            draftsByContactRef.current.set(id, text);
            if (draftsByContactRef.current.size > 100) {
              draftsByContactRef.current.delete(draftsByContactRef.current.keys().next().value);
            }
          }
        }}
        contact={selectedContact}
        conversations={conversations || []}
        currentUsername={username}
        canReplyToLeads={canReplyToLeads}
        canManageLeads={canManageLeads}
        canManageAutomation={canManageAutomation}
        canReviewSecondaryBilling={user?.role==="admin" && permissions.manage_settings===true && canManageAutomation && canViewAllLeads && canReplyToLeads}
        showUnassignedAssignment={showUnassignedAssignment}
        messages={messages}
        mutationNotices={customerEditNotices}
        loading={messagesLoading}
        olderMessagesLoading={olderMessagesLoading}
        hasMoreOlderMessages={hasMoreOlderMessages}
        actionPending={
          actionPending ||
          Boolean(outboundPendingByContact[String(selectedId)] || 0)
        }
        conversationStatePending={conversationStatePending}
        acquisitionContext={acquisitionContext}
        acquisitionLoading={acquisitionLoading}
        onLoadOlder={loadOlderMessages}
        onTakeOver={handleTakeOver}
        onReturnToAi={handleReturnToAi}
        onEnableSecondaryAi={handleEnableSecondaryAi}
        onDismissAttention={handleDismissAttention}
        onResolveReview={handleResolveReview}
        onToggleFollowUp={handleToggleFollowUp}
        onToggleUnread={handleToggleUnread}
        onToggleArchive={() => handleToggleArchive(selectedId)}
        onRetryMessage={handleRetryMessage}
        onSend={handleSend}
        onSendImage={handleSendImage}
        onSendAttachment={handleSendAttachment}
        onSendVoice={handleSendVoice}
        onForwardMessage={handleForwardMessage}
        onOpenContactDetails={() => setContactDetailsOpen(true)}
        onOpenWhatsAppTemplates={(message = null) => {
          const template = message?.whatsapp_template;
          setWhatsAppTemplatePrefill(
            template?.name && template?.language
              ? { name: template.name, language: template.language }
              : null
          );
          setWhatsAppTemplateOpen(true);
        }}
        onToast={showToast}
        mobileThreadOpen={visibleMobileThreadOpen}
        onBack={handleBackToConversationList}
        customerSingular={ui.customerSingular}
        onMascotWork={setMascotWork}
      />
      )}
      <ContactDetailsDrawer
        open={contactDetailsOpen}
        contact={selectedContact}
        onClose={() => setContactDetailsOpen(false)}
      />
      {whatsappTemplateOpen &&
        canReplyToLeads &&
        selectedContact?.channel === "whatsapp" && (
        <WhatsAppTemplateModal
          contact={selectedContact}
          initialTemplate={whatsappTemplatePrefill}
          onClose={() => {
            setWhatsAppTemplateOpen(false);
            setWhatsAppTemplatePrefill(null);
          }}
          onOptInRecorded={async () => {
            await refreshConversations();
            showToast("WhatsApp opt-in recorded.", "info");
          }}
          onSent={async (result) => {
            if (selectedIdRef.current === selectedContact.contact_id) {
              setMessages((current) => mergeMessages(current, [result]));
            }
            await refreshConversations();
            if (result?.delivery_status === "unknown") {
              showToast(
                "Template saved, but delivery is unconfirmed. Check WhatsApp before reviewing a new template send.",
                "warning"
              );
            } else if (result?.delivered === false) {
              showToast(
                "Template was not accepted by WhatsApp. Review a new send from the template picker; direct retry is disabled.",
                "warning"
              );
            } else {
              showToast("WhatsApp template sent.", "info");
            }
          }}
        />
      )}
      <InboxMascot hostRef={mascotHostRef} activity={mascotActivity} selectedId={selectedId}
        searching={mascotSearching && inboxPageLoading} mobileThreadOpen={visibleMobileThreadOpen}
        loading={messagesLoading}
        busy={actionPending || conversationStatePending || Boolean(outboundPendingByContact[String(selectedId)]) || Boolean(mascotWork?.busy)}
        suspended={contactDetailsOpen || whatsappTemplateOpen || Boolean(mascotWork?.modal)}
        layoutKey={String(selectedId) + ":" + visibleMobileThreadOpen + ":" + Boolean(selectedContactIsFilteredOut)} />
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

// Mobile: swipe RIGHT to reveal a staff-only Archive / Unarchive action.
function SwipeArchiveRow({ contactId, displayNameText, archived, pending, enabled, open, onReveal, onArchive, children }) {
  const gestureRef = useRef(null);
  const suppressNextClickRef = useRef(false);
  const [dragOffset, setDragOffset] = useState(null);
  const offset = dragOffset == null ? (open ? 92 : 0) : dragOffset;

  function handleStart(event) {
    if (!enabled || event.touches?.length !== 1 || !window.matchMedia("(max-width: 639px)").matches) return;
    const touch = event.touches[0];
    gestureRef.current = { startX: touch.clientX, startY: touch.clientY, startOffset: open ? 92 : 0, axis: null, offset: open ? 92 : 0 };
  }
  function handleMove(event) {
    const gesture = gestureRef.current;
    if (!gesture || event.touches?.length !== 1) return;
    const touch = event.touches[0];
    const dx = touch.clientX - gesture.startX;
    const dy = touch.clientY - gesture.startY;
    if (!gesture.axis && Math.max(Math.abs(dx), Math.abs(dy)) > 10) {
      gesture.axis = Math.abs(dx) > Math.abs(dy) ? "horizontal" : "vertical";
    }
    if (gesture.axis !== "horizontal") return;
    gesture.offset = Math.max(0, Math.min(92, gesture.startOffset + dx));
    setDragOffset(gesture.offset);
  }
  function handleEnd() {
    const gesture = gestureRef.current;
    gestureRef.current = null;
    if (gesture?.axis !== "horizontal") return;
    suppressNextClickRef.current = true;
    // A swipe may suppress the synthetic click; never block the next real tap.
    window.setTimeout(() => { suppressNextClickRef.current = false; }, 300);
    onReveal(gesture.offset >= 54 ? contactId : null);
    setDragOffset(null);
  }
  function handleCancel() {
    gestureRef.current = null;
    setDragOffset(null);
  }
  function handleClickCapture(event) {
    if (!suppressNextClickRef.current) return;
    suppressNextClickRef.current = false;
    if (event.target.closest("[data-archive-action]")) return;
    event.preventDefault();
    event.stopPropagation();
  }
  return (
    <div className="wa-archive-row relative mb-0.5 overflow-hidden rounded-xl"
      onTouchStart={handleStart} onTouchMove={handleMove} onTouchEnd={handleEnd}
      onTouchCancel={handleCancel} onClickCapture={handleClickCapture}
      style={{ touchAction: "pan-y" }}>
      {enabled && <button data-archive-action="true" type="button"
        aria-label={archived ? "Unarchive chat" : "Archive chat"}
        aria-description={"For " + displayNameText}
        title={(archived ? "Unarchive " : "Archive ") + displayNameText}
        disabled={pending} tabIndex={open ? 0 : -1}
        onClick={() => { onReveal(null); onArchive(contactId); }}
        className={archived
          ? "absolute inset-y-0 left-0 flex w-[92px] flex-col items-center justify-center gap-1 bg-[#53616d] text-xs font-semibold text-white disabled:opacity-50"
          : "absolute inset-y-0 left-0 flex w-[92px] flex-col items-center justify-center gap-1 bg-[#168c79] text-xs font-semibold text-white disabled:opacity-50"}>
        {archived ? <UnarchiveIcon className="h-6 w-6" /> : <ArchiveIcon className="h-6 w-6" />}
        {archived ? "Unarchive" : "Archive"}
      </button>}
      <div className="relative bg-[var(--color-surface)]"
        style={{ transform: "translateX(" + offset + "px)", transition: dragOffset == null ? "transform 180ms ease" : "none" }}>
        {children}
      </div>
    </div>
  );
}

function ConversationList({
  conversations,
  selectedId,
  deepLinkUnavailable,
  onSelect,
  onToggleArchive,
  archivePending,
  canManageLeads,
  onSelectArchived,
  onVisibleConversationsChange,
  onExplicitFilterChange,
  onFiltersChange,
  paging,
  onLoadMore,
  pageLoading,
  olderPageLoading,
  mobileThreadOpen,
  currentUsername,
  canViewAllLeads,
  showUnassignedAssignment,
  customerPlural,
}) {
  const [filters, setFilters] = useState({
    status: "all",
    channel: "all",
    sender: "all",
    control: "all",
    assignment: "all",
    replyWindow: "all",
    treatment: "all",
    query: "",
  });
  const filtersRef = useRef(filters);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [revealedArchiveId, setRevealedArchiveId] = useState(null);
  const [visibleRowCount, setVisibleRowCount] = useState(60);
  const [directoryMatches, setDirectoryMatches] = useState([]);
  const [directorySearching, setDirectorySearching] = useState(false);
  const [replyWindowNow, setReplyWindowNow] = useState(() => Date.now());

  // A conversation can expire without any new messages or server events.
  useEffect(() => {
    const timer = setInterval(() => setReplyWindowNow(Date.now()), 60 * 1000);
    return () => clearInterval(timer);
  }, []);

  const conversationList = useMemo(() => conversations || [], [conversations]);
  // A bounded server search allows staff to recover old, contact-only imports
  // even after they are hidden from the default list. Search never sends messages.
  useEffect(() => {
    const q = filters.query.trim();
    if (q.length < 2) {
      setDirectoryMatches([]);
      setDirectorySearching(false);
      return undefined;
    }
    let cancelled = false;
    setDirectoryMatches([]);
    setDirectorySearching(true);
    const timer = setTimeout(() => {
      api.searchConversationDirectory(q)
        .then((rows) => { if (!cancelled) setDirectoryMatches(rows || []); })
        .catch(() => { if (!cancelled) setDirectoryMatches([]); })
        .finally(() => { if (!cancelled) setDirectorySearching(false); });
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [filters.query]);
  const externalMatches = useMemo(() => {
    const existing = new Set(conversationList.map((item) => Number(item.contact_id)));
    return directoryMatches.filter((item) =>
      !existing.has(Number(item.contact_id)) &&
      (filters.channel === "all" || (item.channel || "whatsapp") === filters.channel) &&
      (filters.sender === "all" || item.whatsapp_sender_key === filters.sender) &&
      matchesInboxTreatment(item, filters.treatment));
  }, [directoryMatches, conversationList, filters.channel, filters.sender, filters.treatment]);
  // Only show business-number switching once the server has verified and
  // linked more than one sender. Legacy single-number clients stay simple.
  const localSenderOptions = useMemo(() => {
    const found = new Map();
    for (const item of conversationList) {
      if (item.channel === "whatsapp" && item.whatsapp_sender_key) {
        found.set(item.whatsapp_sender_key,
          inboxSenderDisplayName(item) || item.whatsapp_sender_key);
      }
    }
    return [...found.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [conversationList]);
  const senderOptions = paging?.senderOptions || localSenderOptions;
  const showSenderFilter = senderOptions.length > 1;
  const localTreatmentOptions = useMemo(() => {
    const treatments = new Map();
    let unspecified = false;
    for (const item of conversationList) {
      const name = String(item.treatment_interest ?? "").trim();
      const normalized = normalizeInboxTreatment(name);
      if (!name) unspecified = true;
      else if (name.length <= 160 && normalized !== "all" &&
        normalized !== UNSPECIFIED_TREATMENT && !treatments.has(normalized)) {
        treatments.set(normalized, name);
      }
    }
    return [
      ["all", "All treatments"],
      ...[...treatments.values()].sort((a, b) => a.localeCompare(b))
        .map((name) => [name, name]),
      ...(unspecified ? [[UNSPECIFIED_TREATMENT, "Unspecified"]] : []),
    ];
  }, [conversationList]);
  const treatmentOptions = paging?.treatmentOptions || localTreatmentOptions;
  const localAssignmentOptions = useMemo(
    () => buildLeadAssignmentFilterOptions(conversationList, currentUsername, {
      includeUnassigned: showUnassignedAssignment,
    }),
    [conversationList, currentUsername, showUnassignedAssignment]
  );
  const assignmentOptions = (paging?.assignmentOptions || localAssignmentOptions)
    .filter(([value])=>showUnassignedAssignment || value!=="unassigned");
  useEffect(() => {
    if (
      (!canViewAllLeads && filters.assignment !== "all") ||
      (!showUnassignedAssignment && filters.assignment === "unassigned")
    ) {
      setFilters((current) => ({ ...current, assignment: "all" }));
    }
  }, [canViewAllLeads, filters.assignment, showUnassignedAssignment]);

  // Each count excludes only its own filter, while honoring the rest.
  // This keeps Status and Reply window counts consistent after other selections.
  const contextualFilterMatches = useMemo(() => {
    const context = { now: replyWindowNow, canViewAllLeads, currentUsername };
    const matching = (exclude) => conversationList.filter((item) =>
      matchesInboxFilters(item, filters, { ...context, exclude })
    );
    const statusBase = matching("status");
    const replyBase = matching("replyWindow");
    // Count ordinary statuses without archived chats. Search remains able to
    // find archived matches without modifying their archive state.
    const inboxStatusBase = statusBase.filter((item) =>
      !item.inbox_archived_at || Boolean(filters.query.trim())
    );
    const statusCounts = {
      all: inboxStatusBase.length,
      unreplied: inboxStatusBase.filter(isConversationUnreplied).length,
      "follow-up": inboxStatusBase.filter((item) => item.needs_follow_up).length,
      unread: inboxStatusBase.filter((item) => item.is_unread).length,
      archived: statusBase.filter((item) => item.inbox_archived_at).length,
      attention: inboxStatusBase.filter((item) => item.needs_attention).length,
    };
    const open = replyBase.filter((item) => hasOpenReplyWindow(item, replyWindowNow)).length;
    return {
      filtered: matching(null),
      statusCounts,
      replyWindowCounts: { open, expired: replyBase.length - open },
    };
  }, [conversationList, filters, replyWindowNow, canViewAllLeads, currentUsername]);

  const { filtered: filteredConversations, statusCounts: localStatusCounts,
    replyWindowCounts: localReplyWindowCounts } = contextualFilterMatches;
  // Server counts include older pages. Legacy mocked arrays use local counts.
  const statusCounts = paging?.statusCounts || localStatusCounts;
  const replyWindowCounts = paging?.replyWindowCounts || localReplyWindowCounts;
  // Bound DOM size without changing search, filters or accurate badge totals.
  const renderedConversations = useMemo(
    () => filteredConversations.slice(0, visibleRowCount),
    [filteredConversations, visibleRowCount]
  );
  // Reset the row window before painting a changed filter. Otherwise a
  // deferred effect can overwrite a Show more action on the newly restored list.
  useLayoutEffect(() => {
    setVisibleRowCount(60);
    setRevealedArchiveId(null);
  }, [filters.status, filters.channel, filters.sender, filters.control,
      filters.assignment, filters.replyWindow, filters.treatment, filters.query]);
  const statusOptions = useMemo(() =>
    STATUS_FILTERS.map((filter) => [
      filter.key,
      `${filter.key === "follow-up" ? "Follow-up" : filter.key === "attention" ? "Attention" : filter.label} (${statusCounts[filter.key]})`,
    ]),
    [statusCounts]
  );

  useEffect(() => {
    if (conversations === null) return;
    onVisibleConversationsChange(filteredConversations.map((item) => item.contact_id));
  }, [conversations, filteredConversations, onVisibleConversationsChange]);

  const activeFilterCount =
    (filters.status !== "all" ? 1 : 0) +
    (filters.channel !== "all" ? 1 : 0) +
    (filters.sender !== "all" ? 1 : 0) +
    (filters.control !== "all" ? 1 : 0) +
    (filters.replyWindow !== "all" ? 1 : 0) +
    (filters.treatment !== "all" ? 1 : 0) +
    (canViewAllLeads && filters.assignment !== "all" ? 1 : 0);

  const hasActiveFilters = activeFilterCount > 0 || !!filters.query.trim();

  const activeFilterChips = useMemo(() => {
    const active = [];
    if (filters.status !== "all") {
      const label = STATUS_FILTERS.find((item) => item.key === filters.status)?.label;
      active.push({ key: "status", label: label || "Status" });
    }
    if (canViewAllLeads && filters.assignment !== "all") {
      const label = assignmentOptions.find(([value]) => value === filters.assignment)?.[1];
      active.push({ key: "assignment", label: `Owner · ${label || "Selected"}` });
    }
    if (filters.sender !== "all") {
      const label = senderOptions.find(([key]) => key === filters.sender)?.[1];
      active.push({ key: "sender", label: "Number · " + (label || filters.sender) });
    }
    if (filters.channel !== "all") {
      const channelLabels = {
        whatsapp: "WhatsApp",
        facebook: "Facebook",
        instagram: "Instagram",
      };
      active.push({ key: "channel", label: channelLabels[filters.channel] || filters.channel });
    }
    if (filters.treatment !== "all") {
      const label = treatmentOptions.find(([value]) => value === filters.treatment)?.[1];
      active.push({ key: "treatment", label: `Treatment · ${label || filters.treatment}` });
    }
    if (filters.control !== "all") {
      active.push({
        key: "control",
        label: "AI handling · " + (INBOX_CONTROL_LABELS[filters.control] || filters.control),
      });
    }
    if (filters.replyWindow !== "all") {
      active.push({
        key: "replyWindow",
        label: filters.replyWindow === "open" ? "Reply · Open" : "Reply · Expired",
      });
    }
    return active;
  }, [assignmentOptions, canViewAllLeads, senderOptions, treatmentOptions, filters.assignment, filters.channel, filters.sender, filters.control, filters.replyWindow, filters.treatment, filters.status]);

  function applyFilters(next) {
    onExplicitFilterChange();
    filtersRef.current=next;
    setFilters(next);
    onFiltersChange?.(next);
  }
  function updateFilter(key, value) {
    applyFilters({ ...filtersRef.current, [key]: value });
  }
  function clearAppliedFilters() {
    applyFilters({
      ...filtersRef.current,status:"all",channel:"all",sender:"all",
      control:"all",assignment:"all",replyWindow:"all",treatment:"all",
    });
  }
  function clearFilters() {
    applyFilters({
      status:"all",channel:"all",sender:"all",control:"all",
      assignment:"all",replyWindow:"all",treatment:"all",query:"",
    });
  }

  return (
    <aside
      className={`wa-inbox-list ${mobileThreadOpen ? "hidden lg:flex" : "flex"} h-full w-full shrink-0 flex-col border-r border-[var(--color-border)] bg-[var(--color-surface)] lg:w-[19rem] xl:w-[20.5rem] 2xl:w-[22rem]`}
      aria-label="Conversation inbox"
    >
      <header className="wa-inbox-list-header shrink-0 border-b border-[var(--color-border)] px-4 pb-3 pt-4 sm:px-5">
        <div className="flex items-center justify-between gap-3">
          <h1 className="font-display text-xl font-bold tracking-[-0.02em]">Inbox</h1>
          <p className="shrink-0 text-[11px] text-[var(--color-text-muted)]" aria-live="polite">
            {!conversations
              ? "Loading…"
              : hasActiveFilters
              ? `${paging?.total ?? filteredConversations.length} / ${paging?.allCount ?? conversationList.length}`
              : statusCounts.all}
          </p>
        </div>

        {deepLinkUnavailable && (
          <p role="alert" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
            Linked conversation is unavailable or you no longer have access. No other conversation was opened. Select a conversation manually to continue.
          </p>
        )}

        <div className="mt-3 flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--color-text-muted)]" />
            <input
              type="search"
              value={filters.query}
              onChange={(event) => updateFilter("query", event.target.value)}
              placeholder="Search conversations"
              aria-label="Search by name, number, message, or assignee"
              className="w-full min-h-11 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] py-2.5 pl-9 pr-9 text-base sm:text-sm lg:text-xs outline-none transition focus:border-[var(--color-primary)] focus:bg-white focus:ring-2 focus:ring-[var(--color-primary-light)]"
            />
            {filters.query && (
              <button
                type="button"
                onClick={() => updateFilter("query", "")}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-[var(--color-text-muted)] hover:bg-white hover:text-[var(--color-text)]"
              >
                <CloseIcon className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setFiltersOpen((current) => !current)}
            aria-expanded={filtersOpen}
            aria-controls="inbox-filter-panel"
            className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/30 ${
              filtersOpen || activeFilterCount > 0
                ? "border-[var(--color-primary)] bg-[var(--color-primary-light)] text-[var(--color-primary)]"
                : "border-[var(--color-border)] bg-white text-[var(--color-text-muted)] hover:border-[var(--color-primary)]/35 hover:text-[var(--color-text)]"
            }`}
          >
            <span>Filters</span>
            {activeFilterCount > 0 && (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--color-primary)] px-1 text-[10px] font-bold leading-none text-white">
                {activeFilterCount}
              </span>
            )}
            <ChevronDownIcon
              className={`h-3 w-3 transition-transform ${filtersOpen ? "rotate-180" : ""}`}
            />
          </button>
        </div>

        {filtersOpen && (
          <div
            id="inbox-filter-panel"
            className="mt-2 max-h-[min(52dvh,380px)] overflow-y-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)]/70 p-2.5 sm:p-3 lg:max-h-none"
            aria-label="Inbox filters"
          >
            {activeFilterCount > 0 && (
              <div className="mb-2 flex justify-end">
                <button
                  type="button"
                  onClick={clearAppliedFilters}
                  className="min-h-9 rounded-lg px-2 py-1 text-xs font-semibold text-[var(--color-primary)] hover:bg-white"
                >
                  Clear filters
                </button>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <FilterSelect
                label="Status"
                value={filters.status}
                onChange={(value) => {
                  updateFilter("status", value);
                  setFiltersOpen(false);
                }}
                options={statusOptions}
              />
              <FilterSelect
                label="Channel"
                value={filters.channel}
                onChange={(value) => updateFilter("channel", value)}
                options={[
                  ["all", "All channels"],
                  ["whatsapp", "WhatsApp"],
                  ["facebook", "Facebook"],
                  ["instagram", "Instagram"],
                ]}
              />
              {showSenderFilter && (
                <div className="col-span-2">
                  <FilterSelect
                    label="WhatsApp business number"
                    value={filters.sender}
                    onChange={(value) => updateFilter("sender", value)}
                    options={[["all", "All numbers"], ...senderOptions]}
                  />
                </div>
              )}
              {canViewAllLeads && (
                <FilterSelect
                  label="Lead owner"
                  value={filters.assignment}
                  onChange={(value) => updateFilter("assignment", value)}
                  options={assignmentOptions}
                />
              )}
              <div className={canViewAllLeads ? "min-w-0" : "col-span-2"}>
                <FilterSelect
                  label="Treatment"
                  value={filters.treatment}
                  onChange={(value) => updateFilter("treatment", value)}
                  options={treatmentOptions}
                />
              </div>
              <FilterSelect
                label="AI handling"
                value={filters.control}
                onChange={(value) => updateFilter("control", value)}
                options={[
                  ["all", "Any"],
                  ["ai", "AI active"],
                  ["human", "Staff takeover"],
                  ["paused", "AI paused"],
                  ["review", "Needs review"],
                ]}
              />
              <FilterSelect
                label="Reply window"
                value={filters.replyWindow}
                onChange={(value) => updateFilter("replyWindow", value)}
                options={[
                  ["all", "All"],
                  ["open", `Open (${replyWindowCounts.open})`],
                  ["expired", `Expired (${replyWindowCounts.expired})`],
                ]}
                hint="Reply window is based on the last incoming customer message. Open can include staff-only Human Agent conversations; an open window does not override consent or sending restrictions."
              />
            </div>
          </div>
        )}

        {activeFilterChips.length > 0 && (
          <div className="mt-2 flex min-w-0 flex-nowrap items-center gap-1.5 overflow-x-auto pb-1" aria-label="Active Inbox filters">
            {activeFilterChips.map((filter) => (
              <button
                key={filter.key}
                type="button"
                onClick={() => updateFilter(filter.key, "all")}
                className={`${filter.key === "sender" ? "hidden sm:inline-flex" : "inline-flex"} min-h-9 max-w-[11rem] shrink-0 items-center gap-1 rounded-full bg-[var(--color-primary-light)] px-2.5 py-1 text-xs font-semibold text-[var(--color-primary)] transition hover:bg-[var(--color-primary)] hover:text-white`}
                title={`Remove ${filter.label} filter`}
              >
                <span className="truncate">{filter.label}</span>
                <CloseIcon className="h-2.5 w-2.5 shrink-0" />
              </button>
            ))}
          </div>
        )}
        <nav className="wa-inbox-status-tabs" aria-label="Quick conversation filters">
          {STATUS_FILTERS.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              aria-pressed={filters.status === key}
              onClick={() => updateFilter("status", key)}
              className="wa-inbox-status-tab"
            >
              {label}
              <span className="ml-1 opacity-70">{statusCounts[key]}</span>
            </button>
          ))}
        </nav>
      </header>

      <div className="wa-inbox-rows min-h-0 flex-1 overflow-y-auto px-2 py-1.5"
        onScroll={(event)=>{
          const element=event.currentTarget;
          // Keep the Show more button stable while touch scrolling or when
          // Playwright scrolls it into view to click. Only fetch a NEW server
          // page automatically after every currently loaded row is visible.
          if (paging?.hasMore && !olderPageLoading && !pageLoading &&
              visibleRowCount>=filteredConversations.length &&
              element.scrollHeight-element.scrollTop-element.clientHeight<180) {
            void onLoadMore?.();
          }
        }}>
        {!conversations && <ConversationListSkeleton />}

        {conversations && conversations.length === 0 && !hasActiveFilters &&
          !directorySearching && externalMatches.length === 0 && (
          <EmptyListState
            title={canViewAllLeads ? "No conversations yet" : "No assigned conversations"}
            description={
              canViewAllLeads
                ? `New ${customerPlural} messages will appear here automatically.`
                : "Leads assigned to you will appear here automatically."
            }
          />
        )}

        {conversations && (conversations.length > 0 || hasActiveFilters) &&
          filteredConversations.length === 0 &&
          !directorySearching && externalMatches.length === 0 && (
          <EmptyListState
            title={filters.status === "archived" && statusCounts.archived === 0
              ? "No archived conversations"
              : "No matching conversations"}
            description={filters.status === "archived" && statusCounts.archived === 0
              ? "Chats you archive will appear here. New customer messages return them to the Inbox."
              : "Try changing your search or filters."}
            action={
              <button
                type="button"
                onClick={clearFilters}
                className="mt-4 rounded-lg border border-[var(--color-border)] bg-white px-3 py-2 text-xs font-semibold hover:bg-[var(--color-bg)]"
              >
                Clear filters
              </button>
            }
          />
        )}

        {renderedConversations.map((conversation) => {
          const selected = conversation.contact_id === selectedId;
          return (
            <SwipeArchiveRow
              key={conversation.contact_id}
              contactId={conversation.contact_id}
              displayNameText={displayName(conversation)}
              archived={Boolean(conversation.inbox_archived_at)}
              pending={archivePending}
              enabled={canManageLeads}
              open={revealedArchiveId === conversation.contact_id}
              onReveal={setRevealedArchiveId}
              onArchive={onToggleArchive}
            >
            <button
              type="button"
              onClick={() => {
                if (revealedArchiveId === conversation.contact_id) {
                  setRevealedArchiveId(null);
                  return;
                }
                onSelect(conversation.contact_id);
              }}
              aria-current={selected ? "true" : undefined}
              className={`wa-inbox-row group mb-0.5 w-full rounded-xl px-3 py-2.5 text-left outline-none transition ${
                selected
                  ? "bg-[var(--color-primary-light)]"
                  : "hover:bg-[var(--color-bg)]"
              } focus:ring-2 focus:ring-inset focus:ring-[var(--color-primary)]/35`}
            >
              <div className="flex items-start gap-3">
                <ContactAvatar src={conversation.photo_url} channel={conversation.channel} size={48} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className={`wa-inbox-contact-name min-w-0 truncate text-sm ${conversation.is_unread ? "font-semibold" : "font-medium"}`}>
                        {displayName(conversation)}
                      </span>
                      <LeadTemperatureIndicator temperature={conversation.lead_temperature} />
                    </div>
                    <span className={`wa-inbox-last-time shrink-0 text-[10px] ${conversation.is_unread ? "font-semibold text-[var(--color-primary)]" : "text-[var(--color-text-muted)]"}`}>
                      {formatConversationTime(conversation.last_message_at)}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2">
                    <p className={`wa-inbox-preview min-w-0 flex-1 truncate text-xs leading-5 ${conversation.is_unread ? "font-medium text-[var(--color-text)]" : "text-[var(--color-text-muted)]"}`}>
                      {conversation.last_message_media_url ? "Photo · " : ""}
                      {conversation.last_message || (conversation.last_message_media_url ? "Attachment" : "No messages yet")}
                    </p>
                    {conversation.is_unread && (
                      <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--color-primary)]" title="Unread" />
                    )}
                  </div>
                  <div className="wa-inbox-row-metadata mt-1.5 flex min-w-0 flex-wrap items-center gap-1.5">
                    <LeadAssignmentBadge
                      ownerUsername={conversation.lead_owner_username}
                      ownerDisplayName={conversation.lead_owner_display_name}
                      currentUsername={currentUsername}
                      compact
                      showUnassigned={showUnassignedAssignment}
                    />
                    <ControlIndicator status={inboxControlStatus(conversation)} />
                    {unverifiedOriginTitle(conversation) && (
                      <span title={unverifiedOriginTitle(conversation)}
                        className="text-[10px] text-[var(--color-text-muted)]">Ad source unverified</span>
                    )}
                    {conversation.whatsapp_is_secondary === true &&
                      conversation.whatsapp_secondary_connection_state !== "connected" && (
                      <span role="status" title="Secondary number disconnected; outgoing messages paused"
                        className="rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                        Number suspended
                      </span>
                    )}
                    {messagingPolicyStatus(conversation, replyWindowNow).humanAgentAllowed && (
                      <span
                        title="Only a staff-written reply is permitted. AI replies and automatic follow-ups are not allowed."
                        className="rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800"
                      >
                        Staff only
                      </span>
                    )}
                    {conversation.inbox_archived_at && <StatusBadge tone="muted">Archived</StatusBadge>}
                    {conversation.needs_follow_up && <StatusBadge tone="accent">Needs follow-up</StatusBadge>}
                    {conversation.needs_attention && <StatusBadge tone="danger">Attention</StatusBadge>}
                  </div>
                </div>
              </div>
            </button>
            </SwipeArchiveRow>
          );
        })}
        {(filteredConversations.length > visibleRowCount || paging?.hasMore) && (
          <button
            type="button"
            disabled={olderPageLoading || pageLoading}
            onClick={()=>{
              if (filteredConversations.length > visibleRowCount) {
                setVisibleRowCount(current=>current+60);
              } else {
                setVisibleRowCount(current=>current+100);
                void onLoadMore?.();
              }
            }}
            className="my-3 w-full rounded-xl border border-[var(--color-border)] px-3 py-3 text-sm font-semibold text-[var(--color-primary)] hover:bg-[var(--color-primary-light)] disabled:opacity-60"
          >
            {olderPageLoading ? "Loading older conversations…" :
              filteredConversations.length > visibleRowCount
                ? `Show more conversations (${Math.max(0,(paging?.total ?? filteredConversations.length)-visibleRowCount)} remaining)`
                : `Load older conversations (${Math.max(0,(paging?.total ?? 0)-filteredConversations.length)} remaining)`}
          </button>
        )}
        {filters.query.trim().length >= 2 && (directorySearching || externalMatches.length > 0) && (
          <div className="mt-4 border-t border-[var(--color-border)] pt-2" aria-label="Other matching contacts">
            <p className="px-3 py-2 text-xs font-semibold text-[var(--color-text-muted)]">
              Other contacts · archived or not in your Inbox
            </p>
            {directorySearching && <p className="px-3 text-xs text-[var(--color-text-muted)]">Searching contacts…</p>}
            {externalMatches.map((contact) => (
              <button key={contact.contact_id} type="button"
                onClick={() => onSelectArchived(contact.contact_id)}
                className="mb-1 flex w-full items-center gap-2 rounded-xl px-3 py-3 text-left hover:bg-[var(--color-bg)]">
                <ContactAvatar src={contact.photo_url} channel={contact.channel} size={40} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{displayName(contact)}</span>
                  <span className="block truncate text-xs text-[var(--color-text-muted)]">
                    {contactMeta(contact)}
                  </span>
                </span>
              </button>
            ))}
            {directoryMatches.length >= 40 && (
              <p className="px-3 py-2 text-xs text-[var(--color-text-muted)]">
                First 40 contact matches shown. Use a more specific name or number to narrow results.
              </p>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}

function FilterSelect({ label, value, onChange, options, hint }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--color-text-muted)]">
        {label}
      </span>
      <span className="relative block" title={hint || undefined}>
        <select
          aria-label={label}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="min-h-11 w-full min-w-0 appearance-none rounded-lg border border-[var(--color-border)] bg-white py-2 pl-2.5 pr-6 text-base font-medium text-[var(--color-text)] outline-none transition focus:border-[var(--color-primary)] focus:ring-2 focus:ring-[var(--color-primary-light)] sm:text-sm lg:text-xs"
        >
          {options.map(([optionValue, optionLabel]) => (
            <option key={optionValue} value={optionValue}>{optionLabel}</option>
          ))}
        </select>
        <ChevronDownIcon className="pointer-events-none absolute right-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--color-text-muted)]" />
      </span>
    </label>
  );
}

function ConversationListSkeleton() {
  return (
    <div className="space-y-1 p-1" aria-label="Loading conversations">
      {[0, 1, 2, 3, 4].map((item) => (
        <div key={item} className="flex animate-pulse items-center gap-3 rounded-xl px-2 py-2.5">
          <div className="h-[42px] w-[42px] shrink-0 rounded-full bg-[var(--color-border)]/70" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="h-3 w-2/3 rounded bg-[var(--color-border)]/70" />
            <div className="h-2.5 w-full rounded bg-[var(--color-border)]/50" />
            <div className="h-2 w-1/2 rounded bg-[var(--color-border)]/40" />
          </div>
        </div>
      ))}
    </div>
  );
}

function EmptyListState({ title, description, action }) {
  return (
    <div className="px-5 py-14 text-center">
      <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--color-primary-light)] text-[var(--color-primary)]">
        <ChatOutlineIcon className="h-5 w-5" />
      </div>
      <p className="mt-3 text-sm font-semibold">{title}</p>
      <p className="mx-auto mt-1 max-w-[15rem] text-xs leading-5 text-[var(--color-text-muted)]">{description}</p>
      {action}
    </div>
  );
}

function LeadTemperatureIndicator({ temperature }) {
  const normalized = String(temperature || "").toLowerCase();
  if (normalized !== "hot" && normalized !== "cold") return null;

  const label = normalized === "hot" ? "Hot lead" : "Cold lead";
  const tone =
    normalized === "hot"
      ? "bg-red-500"
      : "border border-blue-500 bg-white/70";

  return (
    <span
      className={`inline-flex h-2 w-2 shrink-0 rounded-full ${tone}`}
      title={label}
      aria-label={label}
      role="img"
    />
  );
}

function StatusBadge({ tone, children }) {
  const styles = {
    accent: "bg-[var(--color-accent-light)] text-[#8a5d13]",
    muted: "bg-[#e9edef] text-[#54656f]",
    danger: "bg-[var(--color-danger-light)] text-[var(--color-danger)]",
  };
  return (
    <span className={`inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium ${styles[tone]}`}>
      {children}
    </span>
  );
}

function AcquisitionContextBar({ context, loading }) {
  if (loading) {
    return (
      <div className="border-t border-[var(--color-border)] bg-white px-3 py-1.5 sm:px-5 sm:py-2">
        <div className="h-3 w-52 animate-pulse rounded bg-[var(--color-border)]/60" />
      </div>
    );
  }

  // Prefer the most recent provider-verified WhatsApp ad in the chat header.
  // First-touch attribution remains unchanged for CRM and analytics.
  const attribution = context?.latestAd || context?.attribution;
  const lead = context?.lead;
  if (!attribution || attribution.source !== "meta_ads") {
    const suspected = context?.suspectedAd;
    if (suspected?.evidence !== "matched_campaign_opening" || !suspected.label) return null;
    return (
      <div className="border-t border-amber-200 bg-amber-50 px-3 py-1.5 sm:px-5 sm:py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[10px] sm:text-[11px]">
          <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 font-bold text-amber-900">
            Suspected Meta Ad
          </span>
          <span className="min-w-0 truncate font-semibold text-[var(--color-text)]" title={suspected.label}>
            {suspected.label}
          </span>
          <span className="text-amber-900">Unverified · exact ad unavailable</span>
        </div>
      </div>
    );
  }

  const adName = attribution.ad_name || attribution.headline || (attribution.meta_ad_id ? `Ad ${attribution.meta_ad_id}` : "Meta ad");
  const campaignName = attribution.campaign_name || "Campaign details pending";
  const temperature = lead?.temperature
    ? lead.temperature.charAt(0).toUpperCase() + lead.temperature.slice(1)
    : null;

  return (
    <div className="border-t border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 sm:border-blue-100 sm:bg-blue-50/70 sm:px-5 sm:py-2">
      <div className="flex min-w-0 items-center gap-1.5 text-[10px] sm:gap-2 sm:text-[11px]">
        <span className="shrink-0 rounded-full bg-blue-100 px-2 py-0.5 font-bold text-blue-700">
          {context?.latestAd ? "Latest Meta Ad" : "Meta Ads"}
        </span>
        <span className="min-w-0 truncate font-semibold text-[var(--color-text)]" title={adName || undefined}>
          {adName}
        </span>
        <span className="hidden shrink-0 text-[var(--color-text-muted)] sm:inline">·</span>
        <span className="hidden min-w-0 truncate text-[var(--color-text-muted)] sm:inline" title={campaignName}>
          {campaignName}
        </span>
        {temperature && (
          <span className="ml-auto shrink-0 rounded-full bg-white px-2 py-0.5 font-semibold text-[var(--color-text-muted)]">
            {temperature}
          </span>
        )}
      </div>
    </div>
  );
}
function ThreadLoadingSkeleton() {
  return (
    <div className="space-y-4 py-4" aria-label="Loading messages">
      <div className="h-14 w-2/3 animate-pulse rounded-2xl rounded-bl-md bg-white shadow-sm" />
      <div className="ml-auto h-20 w-3/5 animate-pulse rounded-2xl rounded-br-md bg-[var(--color-primary)]/20" />
      <div className="h-20 w-1/2 animate-pulse rounded-2xl rounded-bl-md bg-white shadow-sm" />
      <div className="ml-auto h-14 w-2/3 animate-pulse rounded-2xl rounded-br-md bg-[var(--color-primary)]/20" />
    </div>
  );
}

function shouldShowDateSeparator(messages, index) {
  if (index === 0) return true;
  const current = new Date(messages[index]?.created_at);
  const previous = new Date(messages[index - 1]?.created_at);
  if (Number.isNaN(current.getTime()) || Number.isNaN(previous.getTime())) return false;
  return current.toDateString() !== previous.toDateString();
}

function DateSeparator({ value }) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const label =
    date.toDateString() === today.toDateString()
      ? "Today"
      : date.toDateString() === yesterday.toDateString()
      ? "Yesterday"
      : date.toLocaleDateString([], { month: "short", day: "numeric", year: date.getFullYear() === today.getFullYear() ? undefined : "numeric" });

  return (
    <div className="py-2.5 text-center" aria-label={label}>
      <span className="text-[10px] font-medium text-[var(--color-text-muted)]">{label}</span>
    </div>
  );
}

function SecondaryBillingReview({contactId,onToast}) {
  const [review,setReview]=useState(null);
  const [busy,setBusy]=useState(false);
  const [nonDelivery,setNonDelivery]=useState(false);
  const [noCharge,setNoCharge]=useState(false);
  const [reason,setReason]=useState("");
  usePortalReloadGuard("secondary-billing-review", () => !busy && !(review?.eligible && !review.reviewed));
  async function inspect(){
    setBusy(true);
    try {
      const result=await api.getSecondaryInboxReview(contactId);
      setReview(result);
      if(!result.eligible)onToast("No eligible unconfirmed billing hold for this contact.","warning");
    }catch(error){onToast(error.message||"Could not inspect billing hold.","error");}
    finally{setBusy(false);}
  }
  async function approve(event){
    event.preventDefault();
    setBusy(true);
    try{
      const result=await api.approveSecondaryInboxReview(contactId,{reservationId:review.reservationId,
        reason,nonDeliveryChecked:nonDelivery,billingNoChargeChecked:noCharge});
      if(result.reviewed!==true)throw Error("Review was not recorded.");
      setReview({...review,reviewed:true});
      onToast("Review recorded. Compose a new message; the original message cannot be retried.","success");
    }catch(error){onToast(error.message||"Could not record review.","error");}
    finally{setBusy(false);}
  }
  return <div className="border-t border-[var(--color-border)] px-3 py-2 text-xs">
    {!review?.eligible ? <button type="button" disabled={busy} onClick={inspect}
      className="font-semibold underline">Review secondary WhatsApp billing hold</button>
      : review.reviewed ? <p>Review recorded for message #{review.messageId}. Compose a new message from the reviewing administrator account. Do not retry the original.</p>
      : <form onSubmit={approve} className="space-y-2" aria-label="Review secondary WhatsApp billing hold">
        <p className="font-semibold">Review original message #{review.messageId}</p>
        <label className="flex gap-2"><input type="checkbox" checked={nonDelivery} onChange={e=>setNonDelivery(e.target.checked)} required/>I checked the actual WhatsApp conversation: the original message was not received.</label>
        <label className="flex gap-2"><input type="checkbox" checked={noCharge} onChange={e=>setNoCharge(e.target.checked)} required/>I checked Meta Billing Hub: no charge for this original attempt.</label>
        <textarea aria-label="Review evidence" placeholder="Record what you checked (12–500 characters)" className="w-full rounded border p-2" value={reason} onChange={e=>setReason(e.target.value)} required minLength={12} maxLength={500}/>
        <p>Only a distinct, newly composed message is eligible. Normal WhatsApp policy and billing checks still apply.</p>
        <button type="submit" disabled={busy||!nonDelivery||!noCharge||reason.trim().length<12} className="rounded border px-2 py-1 font-semibold disabled:opacity-50">Authorise one new send</button>
        <button type="button" disabled={busy} onClick={()=>{setReview(null);setNonDelivery(false);setNoCharge(false);setReason("");}} className="ml-2 underline">Cancel</button>
      </form>}
  </div>;
}

function ThreadView({
  contact,
  initialDraft,
  onDraftChange,
  conversations,
  currentUsername,
  canReplyToLeads,
  canManageLeads,
  canManageAutomation,
  canReviewSecondaryBilling,
  showUnassignedAssignment,
  messages,
  mutationNotices = [],
  loading,
  olderMessagesLoading,
  hasMoreOlderMessages,
  actionPending,
  conversationStatePending,
  acquisitionContext,
  acquisitionLoading,
  onLoadOlder,
  onTakeOver,
  onReturnToAi,
  onEnableSecondaryAi,
  onDismissAttention,
  onResolveReview,
  onToggleFollowUp,
  onToggleUnread,
  onToggleArchive,
  onRetryMessage,
  onSend,
  onSendImage,
  onSendAttachment,
  onSendVoice,
  onForwardMessage,
  onOpenContactDetails,
  onOpenWhatsAppTemplates,
  onToast,
  mobileThreadOpen,
  onBack,
  customerSingular,
  onMascotWork,
}) {
  const bottomRef = useRef(null);
  const threadScrollRef = useRef(null);
  const shouldStickToBottomRef = useRef(true);
  const fileInputRef = useRef(null);
  const videoInputRef = useRef(null);
  const documentInputRef = useRef(null);
  const textareaRef = useRef(null);
  const voiceAudioRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const recordingStreamRef = useRef(null);
  const recordingChunksRef = useRef([]);
  const recordingTimerRef = useRef(null);
  const recordingStartedAtRef = useRef(0);
  const discardRecordingRef = useRef(false);
  const recordingStartingRef = useRef(false);
  const recordingRequestIdRef = useRef(0);
  const imagePreparationIdRef = useRef(0);
  const draftEditVersionRef = useRef(0);
  const composerSendVersionRef = useRef(0);
  const actionsMenuRef = useRef(null);
  const mountedRef = useRef(true);
  const activeContactIdRef = useRef(contact?.contact_id);
  const [draft, setDraft] = useState(initialDraft || "");
  const [sending, setSending] = useState(false);
  const [imageFile, setImageFile] = useState(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState(null);
  const [imagePreparing, setImagePreparing] = useState(false);
  const [attachmentFile, setAttachmentFile] = useState(null);
  const [attachmentKind, setAttachmentKind] = useState(null);
  const [attachmentPreviewUrl, setAttachmentPreviewUrl] = useState(null);
  const [attachmentMenuOpen, setAttachmentMenuOpen] = useState(false);
  const [isStartingRecording, setIsStartingRecording] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [voiceBlob, setVoiceBlob] = useState(null);
  const [voiceMimeType, setVoiceMimeType] = useState("");
  const [voiceDuration, setVoiceDuration] = useState(0);
  const [voicePreviewUrl, setVoicePreviewUrl] = useState(null);
  const [voicePreviewPlaying, setVoicePreviewPlaying] = useState(false);
  const [voicePreviewElapsed, setVoicePreviewElapsed] = useState(0);
  const [lightboxSrc, setLightboxSrc] = useState(null);
  const [replyingTo, setReplyingTo] = useState(null);
  const [forwardingMessage, setForwardingMessage] = useState(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [attentionExpanded, setAttentionExpanded] = useState(false);
  const [policyNow, setPolicyNow] = useState(Date.now());
  const [verifiedFreeTemplateWindow, setVerifiedFreeTemplateWindow] = useState(null);
  const freeWindowCheckRef = useRef(null);
  usePortalReloadGuard("thread", () => !draft && !sending && !imageFile && !imagePreparing &&
    !attachmentFile && !attachmentMenuOpen && !isStartingRecording && !isRecording &&
    !voiceBlob && !voicePreviewPlaying && !lightboxSrc && !replyingTo && !forwardingMessage && !actionsOpen);

  useEffect(() => {
    onMascotWork?.({ busy: sending || isRecording || isStartingRecording || !!voiceBlob || imagePreparing || actionsOpen || attachmentMenuOpen,
      modal: Boolean(lightboxSrc || forwardingMessage || attachmentMenuOpen) });
    return () => onMascotWork?.(null);
  }, [onMascotWork, sending, isRecording, isStartingRecording, voiceBlob, imagePreparing, actionsOpen, attachmentMenuOpen, lightboxSrc, forwardingMessage]);

  activeContactIdRef.current = contact?.contact_id;
  const messagingPolicy = messagingPolicyStatus(contact, policyNow);
  const secondarySenderSuspended = contact?.channel === "whatsapp" &&
    contact?.whatsapp_is_secondary === true &&
    (contact?.whatsapp_sender_state !== "active" ||
      contact?.whatsapp_sender_coexistence_enabled !== true);
  const policyBlocksComposer = secondarySenderSuspended ||
    (messagingPolicy.applies && !messagingPolicy.manualReplyAllowed);
  const quietReplyAvailable =
    messagingPolicy.applies &&
    messagingPolicy.freeformAllowed &&
    !messagingPolicy.optedOutAt;
  const whatsappTemplateAvailable =
    canReplyToLeads &&
    messagingPolicy.channel === "whatsapp" &&
    !secondarySenderSuspended &&
    !messagingPolicy.freeformAllowed;
  const whatsappTemplateOptInRecorded = Boolean(
    (contact?.whatsapp_opt_in_at || contact?.whatsappOptInAt) &&
    (contact?.whatsapp_opt_in_source || contact?.whatsappOptInSource)
  );
  const whatsappTemplateNeedsOptIn =
    whatsappTemplateAvailable && !whatsappTemplateOptInRecorded;
  const canCheckFreeTemplateWindow =
    whatsappTemplateAvailable &&
    contact?.whatsapp_is_secondary !== true &&
    messagingPolicy.code === "outside_customer_service_window" &&
    !messagingPolicy.optedOutAt;
  // A changed sender, message or consent snapshot invalidates the badge
  // locally without starting a background billing read.
  const freeWindowScope = JSON.stringify([
    contact?.contact_id, contact?.whatsapp_sender_id, contact?.whatsapp_sender_key,
    contact?.last_message_at, messagingPolicy.latestCustomerMessageAt,
    contact?.whatsapp_opt_in_at, contact?.whatsappOptInAt,
    messagingPolicy.optedOutAt, messagingPolicy.marketingOptedOut,
  ]);
  const freeWindowScopeRef = useRef(freeWindowScope);
  freeWindowScopeRef.current = freeWindowScope;
  const freeTemplateWindowActive =
    canCheckFreeTemplateWindow &&
    verifiedFreeTemplateWindow?.contactId === contact?.contact_id &&
    verifiedFreeTemplateWindow?.scope === freeWindowScope &&
    verifiedFreeTemplateWindow?.expiresAt > Date.now() &&
    verifiedFreeTemplateWindow?.verified === true;
  const freeTemplateSendingPaused =
    freeTemplateWindowActive &&
    verifiedFreeTemplateWindow?.sendReady !== true;
  const freeTemplateGreen = freeTemplateWindowActive && !freeTemplateSendingPaused;
  const replyWindowCompactLabel = quietReplyAvailable
    ? String(messagingPolicy.label || "")
        .replace(/^Reply available\s*·\s*/i, "")
        .replace(/\s+remaining$/i, "")
    : "";
  const controlStatus = inboxControlStatus(contact);
  const effectiveStaff = effectiveInboxControlMode(contact) === "human";
  const needsManualApproval = controlStatus === "paused" && contact.mode !== "human" &&
    contact.whatsapp_is_secondary === true &&
    contact.whatsapp_secondary_ai_enabled === false;
  const canEnablePausedAi = needsManualApproval && canManageLeads &&
    canManageAutomation && contact.whatsapp_secondary_manual_ai_can_enable === true;
  const composerPlaceholder = secondarySenderSuspended
    ? "Secondary WhatsApp disconnected. Sending paused."
    : policyBlocksComposer
    ? "Reply unavailable"
    : imageFile || attachmentFile
    ? "Add a caption…"
    : effectiveStaff
    ? "Message…"
    : "Reply…";
  const composerLabel = secondarySenderSuspended
    ? "Secondary WhatsApp is suspended pending reconnection verification"
    : policyBlocksComposer
    ? `${messagingPolicy.channelLabel} reply unavailable`
    : imageFile || attachmentFile
    ? "Add a caption to the selected attachment"
    : effectiveStaff
    ? `Message this ${customerSingular}`
    : "Reply manually while AI stays on";
  const hasComposerPayload = Boolean(draft.trim() || imageFile || attachmentFile);

  useEffect(() => {
    setPolicyNow(Date.now());
    const timer = setInterval(() => setPolicyNow(Date.now()), 60 * 1000);
    return () => clearInterval(timer);
  }, [contact?.contact_id]);

  // The minute clock above updates reply countdowns only. Free-entry status
  // is fetched once on opening, on a visible return (at most once per minute),
  // or at a staff member's explicit request. No idle/hidden-tab polling.
  useEffect(() => {
    const contactId = contact?.contact_id;
    setVerifiedFreeTemplateWindow(null);
    if (!canCheckFreeTemplateWindow || contactId == null) return undefined;
    const checker = createInboxFreeWindowCheck({
      isVisible: () => document.visibilityState === "visible",
      publish: setVerifiedFreeTemplateWindow,
      read: async () => {
        const scope = freeWindowScopeRef.current;
        const result = await api.getWhatsAppTemplateFreeWindowStatus(contactId);
        return {
          contactId, scope, verified: result?.verified === true,
          sendReady: result?.sendReady === true,
          blockedReason: result?.blockedReason || null,
        };
      },
    });
    freeWindowCheckRef.current = checker;
    const refreshOnReturn = () => {
      if (document.visibilityState !== "visible") return;
      setPolicyNow(Date.now());
      void checker.refresh();
    };
    window.addEventListener("focus", refreshOnReturn);
    document.addEventListener("visibilitychange", refreshOnReturn);
    void checker.refresh();
    return () => {
      checker.dispose();
      if (freeWindowCheckRef.current === checker) freeWindowCheckRef.current = null;
      window.removeEventListener("focus", refreshOnReturn);
      document.removeEventListener("visibilitychange", refreshOnReturn);
    };
  }, [contact?.contact_id, contact?.whatsapp_sender_id,
    contact?.whatsapp_sender_key, canCheckFreeTemplateWindow]);

  useEffect(() => {
    setAttentionExpanded(false);
  }, [contact?.contact_id, contact?.attention_reason]);

  useEffect(() => {
    setReplyingTo(null);
    setForwardingMessage(null);
    setAttachmentMenuOpen(false);
  }, [contact?.contact_id]);

  useEffect(() => {
    if (!loading && messages.length > 0 && shouldStickToBottomRef.current) {
      requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ block: "end" }));
    }
  }, [messages, loading]);

  useEffect(() => {
    if (!policyBlocksComposer) return;
    setAttachmentMenuOpen(false);
    cancelRecording();
    clearVoice();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [policyBlocksComposer]);

  useEffect(() => {
    if (!attachmentMenuOpen) return undefined;
    function handleAttachmentMenuKeyDown(event) {
      if (event.key === "Escape") setAttachmentMenuOpen(false);
    }
    document.addEventListener("keydown", handleAttachmentMenuKeyDown);
    return () => document.removeEventListener("keydown", handleAttachmentMenuKeyDown);
  }, [attachmentMenuOpen]);

  useEffect(() => () => {
    if (imagePreviewUrl) URL.revokeObjectURL(imagePreviewUrl);
  }, [imagePreviewUrl]);

  useEffect(() => () => {
    if (attachmentPreviewUrl) URL.revokeObjectURL(attachmentPreviewUrl);
  }, [attachmentPreviewUrl]);

  useEffect(() => () => {
    if (voicePreviewUrl) URL.revokeObjectURL(voicePreviewUrl);
  }, [voicePreviewUrl]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      recordingRequestIdRef.current += 1;
      recordingStartingRef.current = false;
      discardRecordingRef.current = true;
      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
      const recorder = mediaRecorderRef.current;
      if (recorder?.state !== "inactive") recorder?.stop();
      recordingStreamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }, [draft, composerPlaceholder]);

  useEffect(() => {
    if (!actionsOpen) return;

    function handlePointerDown(event) {
      if (!actionsMenuRef.current?.contains(event.target)) setActionsOpen(false);
    }

    function handleKeyDown(event) {
      if (event.key === "Escape") setActionsOpen(false);
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [actionsOpen]);

  function handleThreadScroll() {
    const el = threadScrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    shouldStickToBottomRef.current = distanceFromBottom < 120;
  }

  function updateDraft(value) {
    setDraft(value);
    onDraftChange?.(value);
  }

  function handleDraftChange(event) {
    draftEditVersionRef.current += 1;
    updateDraft(event.target.value);
  }

  async function selectImageFile(file) {
    if (!file) return;
    if (policyBlocksComposer) {
      onToast(messagingPolicy.explanation, "warning");
      return;
    }
    if (isStartingRecording || isRecording || voiceBlob) {
      onToast("Finish or remove the voice message before adding an image.", "warning");
      return;
    }
    if (!file.type.startsWith("image/")) {
      onToast("Please choose an image file.", "error");
      return;
    }
    // Selecting a new attachment is a user composer edit. An older queued
    // send that fails later must not restore its caption onto this new photo.
    draftEditVersionRef.current += 1;
    clearAttachment();
    if (file.size > MAX_IMAGE_BYTES) {
      onToast("That image is larger than 16MB — please choose a smaller file.", "error");
      return;
    }

    const isWhatsApp = (contact?.channel || "whatsapp") === "whatsapp";
    const inputMimeType = String(file.type || "").toLowerCase();
    const forceCompatibleFormat =
      isWhatsApp && !WHATSAPP_IMAGE_MIME_TYPES.has(inputMimeType);

    const preparationId = imagePreparationIdRef.current + 1;
    imagePreparationIdRef.current = preparationId;
    if (imagePreviewUrl) URL.revokeObjectURL(imagePreviewUrl);
    const nextPreviewUrl = URL.createObjectURL(file);
    setImageFile(file);
    setImagePreviewUrl(nextPreviewUrl);

    const couldNeedPreparation =
      shouldOptimizeImageUpload(file) ||
      isJpegFile(file) ||
      forceCompatibleFormat ||
      (isWhatsApp && file.size > WHATSAPP_IMAGE_MAX_BYTES);
    setImagePreparing(couldNeedPreparation);
    if (!couldNeedPreparation) return;

    const preparationStartedAt = performance.now();
    const controller = new AbortController();
    const remainingBudget = () => REQUIRED_IMAGE_PREPARATION_BUDGET_MS - (performance.now() - preparationStartedAt);
    const trace = { requestId: inboxRequestId(), inputBytes: file.size, inputType: file.type };
    imagePreparationTraces.set(file, trace);
    try {
      const inspectStartedAt = performance.now();
      const inputEncoding = await prepareImageWithin(inspectJpegEncoding(file), remainingBudget(), controller);
      trace.inspectMs = Math.round(performance.now() - inspectStartedAt);
      trace.inputEncoding = inputEncoding;
      const normalizeProgressiveJpeg = inputEncoding === "progressive";
      const shouldOptimize =
        shouldOptimizeImageUpload(file) ||
        normalizeProgressiveJpeg ||
        forceCompatibleFormat ||
        (isWhatsApp && file.size > WHATSAPP_IMAGE_MAX_BYTES);
      if (!shouldOptimize) return;

      const mandatoryPreparation =
        normalizeProgressiveJpeg ||
        forceCompatibleFormat ||
        (isWhatsApp && file.size > WHATSAPP_IMAGE_MAX_BYTES);
      const optimizationPromise = optimizeImageUpload(file, {
        normalizeProgressiveJpeg,
        forceCompatibleFormat,
        signal: controller.signal,
        trace,
      });
      trace.mandatory = mandatoryPreparation;

      let optimizedFile;
      if (mandatoryPreparation) {
        optimizedFile = await prepareImageWithin(optimizationPromise, remainingBudget(), controller);
      } else {
        const prepared = await prepareImageWithin(optimizationPromise, OPTIONAL_IMAGE_PREPARATION_BUDGET_MS, controller)
          .then((value) => ({ completed: true, value }), () => ({ completed: false, value: null }));
        if (!prepared.completed) {
          // Optional compression must never make a valid image feel stuck.
          // Keep the already-selected original and ignore the late optimizer.
          if (
            mountedRef.current &&
            imagePreparationIdRef.current === preparationId
          ) {
            imagePreparationIdRef.current += 1;
            setImagePreparing(false);
          }
          optimizationPromise.catch(() => {});
          trace.fallback = "original";
          return;
        }
        optimizedFile = prepared.value;
      }

      if (
        !mountedRef.current ||
        imagePreparationIdRef.current !== preparationId
      ) {
        return;
      }

      const optimizedMimeType = String(optimizedFile.type || "").toLowerCase();
      if (
        isWhatsApp &&
        !WHATSAPP_IMAGE_MIME_TYPES.has(optimizedMimeType)
      ) {
        URL.revokeObjectURL(nextPreviewUrl);
        setImageFile(null);
        setImagePreviewUrl(null);
        onToast(
          "WhatsApp images must be JPEG or PNG. This image could not be converted safely.",
          "error"
        );
        return;
      }
      if (isWhatsApp && optimizedFile.size > WHATSAPP_IMAGE_MAX_BYTES) {
        URL.revokeObjectURL(nextPreviewUrl);
        setImageFile(null);
        setImagePreviewUrl(null);
        onToast(
          "WhatsApp images must be 5MB or smaller. Please choose a smaller image.",
          "error"
        );
        return;
      }

      if (normalizeProgressiveJpeg) {
        trace.outputEncoding = await prepareImageWithin(inspectJpegEncoding(optimizedFile), remainingBudget(), controller);
        if (optimizedMimeType === "image/jpeg" && trace.outputEncoding !== "non-progressive") {
          throw new Error("This JPEG could not be prepared safely. Please save a smaller JPEG or PNG and try again.");
        }
      }
      if (!mountedRef.current || imagePreparationIdRef.current !== preparationId) return;
      trace.outputBytes = optimizedFile.size;
      imagePreparationTraces.set(optimizedFile, trace);
      setImageFile(optimizedFile);
    } catch (err) {
      controller.abort();
      trace.failed = true;
      if (mountedRef.current && imagePreparationIdRef.current === preparationId) {
        URL.revokeObjectURL(nextPreviewUrl);
        setImageFile(null);
        setImagePreviewUrl(null);
        onToast(err.message || "The image could not be prepared. Please choose another JPEG or PNG.", "error");
      }
    } finally {
      trace.totalMs = Math.round(performance.now() - preparationStartedAt);
      console.info("[Inbox image preparation]", trace);
      if (
        mountedRef.current &&
        imagePreparationIdRef.current === preparationId
      ) {
        setImagePreparing(false);
      }
    }
  }

  function clearAttachment() {
    if (attachmentPreviewUrl) URL.revokeObjectURL(attachmentPreviewUrl);
    setAttachmentFile(null);
    setAttachmentKind(null);
    setAttachmentPreviewUrl(null);
  }

  async function selectNonImageAttachment(file) {
    if (!file) return;
    if (policyBlocksComposer) {
      onToast(messagingPolicy.explanation, "warning");
      return;
    }
    if (isStartingRecording || isRecording || voiceBlob) {
      onToast("Finish or remove the voice message before adding an attachment.", "warning");
      return;
    }

    const type = String(file.type || "").toLowerCase();
    const extension = String(file.name || "").toLowerCase().split(".").pop() || "";
    const isVideo =
      type.startsWith("video/") ||
      INBOX_VIDEO_EXTENSIONS.has(extension);
    if (isVideo) {
      if (!INBOX_VIDEO_EXTENSIONS.has(extension)) {
        onToast("Please choose an MP4 video. WhatsApp requires H.264 video with AAC audio.", "error");
        return;
      }
      if (file.size > MAX_INBOX_VIDEO_BYTES) {
        onToast("That video is larger than 16MB. Please compress or export it before uploading.", "error");
        return;
      }
      clearImage();
      clearAttachment();
      draftEditVersionRef.current += 1;
      setAttachmentFile(file);
      setAttachmentKind("video");
      setAttachmentPreviewUrl(URL.createObjectURL(file));
      return;
    }

    if (!INBOX_DOCUMENT_EXTENSIONS.has(extension)) {
      onToast("Please choose an image, MP4 video, PDF, Word, Excel, PowerPoint, TXT, or CSV file.", "error");
      return;
    }
    if ((contact?.channel || "whatsapp") !== "whatsapp") {
      onToast("Documents can currently be sent from WhatsApp conversations only. Photos and videos work on this channel.", "warning");
      return;
    }
    if (file.size > MAX_INBOX_DOCUMENT_BYTES) {
      onToast("That document is larger than 16MB. Please choose a smaller file.", "error");
      return;
    }

    clearImage();
    clearAttachment();
    draftEditVersionRef.current += 1;
    setAttachmentFile(file);
    setAttachmentKind("document");
  }

  function openPhotoPicker({ camera = false } = {}) {
    setAttachmentMenuOpen(false);
    const input = fileInputRef.current;
    if (!input) return;
    if (camera) input.setAttribute("capture", "environment");
    else input.removeAttribute("capture");
    input.click();
  }

  function openVideoPicker() {
    setAttachmentMenuOpen(false);
    videoInputRef.current?.click();
  }

  function openDocumentPicker() {
    setAttachmentMenuOpen(false);
    documentInputRef.current?.click();
  }

  async function handleFilePicked(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    e.target.removeAttribute?.("capture");
    if (!file) return;
    if (String(file.type || "").startsWith("image/")) {
      await selectImageFile(file);
      return;
    }
    await selectNonImageAttachment(file);
  }

  async function handleComposerPaste(event) {
    const imageItem = Array.from(event.clipboardData?.items || []).find((item) =>
      String(item.type || "").startsWith("image/")
    );
    const pasted =
      imageItem?.getAsFile?.() ||
      Array.from(event.clipboardData?.files || []).find((file) =>
        String(file.type || "").startsWith("image/")
      );
    if (!pasted) return;
    event.preventDefault();
    const extension = pasted.type === "image/png" ? "png" : pasted.type === "image/webp" ? "webp" : "jpg";
    const namedFile = new File(
      [pasted],
      `pasted-image-${Date.now()}.${extension}`,
      { type: pasted.type || "image/jpeg", lastModified: Date.now() }
    );
    await selectImageFile(namedFile);
  }

  function clearImage() {
    imagePreparationIdRef.current += 1;
    setImagePreparing(false);
    if (imagePreviewUrl) URL.revokeObjectURL(imagePreviewUrl);
    setImageFile(null);
    setImagePreviewUrl(null);
  }

  function cleanupRecordingHardware() {
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    recordingStreamRef.current?.getTracks().forEach((track) => track.stop());
    recordingStreamRef.current = null;
    mediaRecorderRef.current = null;
    if (mountedRef.current) setIsRecording(false);
  }

  function clearVoice() {
    const audio = voiceAudioRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
    if (voicePreviewUrl) URL.revokeObjectURL(voicePreviewUrl);
    setVoiceBlob(null);
    setVoiceMimeType("");
    setVoiceDuration(0);
    setVoicePreviewUrl(null);
    setVoicePreviewPlaying(false);
    setVoicePreviewElapsed(0);
  }

  async function toggleVoicePreviewPlayback() {
    const audio = voiceAudioRef.current;
    if (!audio) return;
    if (audio.paused) {
      try {
        await audio.play();
        setVoicePreviewPlaying(true);
      } catch {
        onToast("Couldn't play this voice preview.", "error");
      }
      return;
    }
    audio.pause();
    setVoicePreviewPlaying(false);
  }

  function openAttachmentMenu() {
    textareaRef.current?.blur();
    setAttachmentMenuOpen(true);
  }

  function returnToKeyboard() {
    setAttachmentMenuOpen(false);
    // iOS only opens the software keyboard when focus happens directly in the
    // user's tap/click handler. Deferring this with rAF can focus the field
    // visually without restoring the keyboard.
    textareaRef.current?.focus({ preventScroll: true });
  }

  function stopRecording() {
    const recorder = mediaRecorderRef.current;
    if (recorder?.state === "recording" || recorder?.state === "paused") recorder.stop();
  }

  function cancelRecording() {
    recordingRequestIdRef.current += 1;
    recordingStartingRef.current = false;
    if (mountedRef.current) setIsStartingRecording(false);
    discardRecordingRef.current = true;
    const recorder = mediaRecorderRef.current;
    if (recorder?.state === "recording" || recorder?.state === "paused") recorder.stop();
    else cleanupRecordingHardware();
    recordingChunksRef.current = [];
    setRecordingSeconds(0);
  }

  async function startRecording() {
    if (sending || isRecording || recordingStartingRef.current) return;
    textareaRef.current?.blur();
    setAttachmentMenuOpen(false);
    if (policyBlocksComposer) {
      onToast(messagingPolicy.explanation, "warning");
      return;
    }
    if (imageFile || attachmentFile) {
      onToast("Remove the selected attachment before recording a voice message.", "warning");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      onToast("Voice recording isn't supported in this browser.", "error");
      return;
    }

    recordingStartingRef.current = true;
    const requestId = recordingRequestIdRef.current + 1;
    recordingRequestIdRef.current = requestId;
    setIsStartingRecording(true);

    try {
      const recordingContactId = contact.contact_id;
      clearVoice();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });

      if (
        !mountedRef.current ||
        recordingRequestIdRef.current !== requestId ||
        activeContactIdRef.current !== recordingContactId
      ) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      recordingStreamRef.current = stream;

      const supportsMimeType = typeof MediaRecorder.isTypeSupported === "function";
      const selectedMimeType = supportsMimeType
        ? VOICE_MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type))
        : undefined;
      const options = selectedMimeType
        ? { mimeType: selectedMimeType, audioBitsPerSecond: 64000 }
        : { audioBitsPerSecond: 64000 };
      const recorder = new MediaRecorder(stream, options);
      mediaRecorderRef.current = recorder;
      recordingChunksRef.current = [];
      discardRecordingRef.current = false;

      recorder.addEventListener("dataavailable", (event) => {
        if (event.data?.size > 0) recordingChunksRef.current.push(event.data);
      });

      recorder.addEventListener("error", () => {
        discardRecordingRef.current = true;
        onToast("Recording failed. Please check your microphone and try again.", "error");
        cleanupRecordingHardware();
      });

      recorder.addEventListener("stop", () => {
        const shouldDiscard = discardRecordingRef.current;
        const duration = Math.max(1, Math.min(MAX_VOICE_SECONDS, Math.ceil((Date.now() - recordingStartedAtRef.current) / 1000)));
        const chunks = recordingChunksRef.current;
        const mimeType = recorder.mimeType || selectedMimeType || chunks[0]?.type || "audio/webm";

        cleanupRecordingHardware();
        recordingChunksRef.current = [];
        discardRecordingRef.current = false;
        setRecordingSeconds(0);

        if (shouldDiscard) return;

        const blob = new Blob(chunks, { type: mimeType });
        if (!blob.size) {
          onToast("No audio was captured. Please check your microphone and try again.", "error");
          return;
        }
        if (blob.size > MAX_VOICE_BYTES) {
          onToast("That recording is larger than 16MB. Please record a shorter message.", "error");
          return;
        }

        setVoiceBlob(blob);
        setVoiceMimeType(mimeType);
        setVoiceDuration(duration);
        setVoicePreviewElapsed(0);
        setVoicePreviewPlaying(false);
        setVoicePreviewUrl(URL.createObjectURL(blob));
      });

      recordingStartedAtRef.current = Date.now();
      setRecordingSeconds(0);
      setIsRecording(true);
      recorder.start(1000);
      recordingTimerRef.current = setInterval(() => {
        const elapsed = Math.min(MAX_VOICE_SECONDS, Math.floor((Date.now() - recordingStartedAtRef.current) / 1000));
        setRecordingSeconds(elapsed);
        if (elapsed >= MAX_VOICE_SECONDS) stopRecording();
      }, 250);
    } catch (err) {
      if (recordingRequestIdRef.current !== requestId) return;
      cleanupRecordingHardware();
      if (!mountedRef.current) return;
      const message =
        err?.name === "NotAllowedError"
          ? "Microphone access was blocked. Allow microphone access in your browser and try again."
          : err?.name === "NotFoundError"
          ? "No microphone was found on this device."
          : "Couldn't start recording. Please check your microphone and try again.";
      onToast(message, "error");
    } finally {
      if (recordingRequestIdRef.current === requestId) {
        recordingStartingRef.current = false;
        if (mountedRef.current) setIsStartingRecording(false);
      }
    }
  }

  async function sendRecordedVoice() {
    if (!voiceBlob || sending) return;
    if (policyBlocksComposer) {
      onToast(messagingPolicy.explanation, "warning");
      return;
    }
    setSending(true);
    try {
      await onSendVoice(voiceBlob, voiceMimeType, replyingTo?.id || null);
      if (mountedRef.current) {
        clearVoice();
        setReplyingTo(null);
      }
    } catch {
    } finally {
      if (mountedRef.current) setSending(false);
    }
  }

  function handleReply(message) {
    if (!message || !canReplyToLeads || (contact?.channel || "whatsapp") !== "whatsapp") return;
    if (policyBlocksComposer) {
      onToast(messagingPolicy.explanation || "You cannot reply until the customer messages again.", "warning");
      return;
    }
    if (!message.whatsapp_message_id) {
      onToast("This message cannot be quoted on WhatsApp.", "warning");
      return;
    }
    draftEditVersionRef.current += 1;
    setReplyingTo(message);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  async function handleCopyMessage(message) {
    const text = String(message?.content || "").trim();
    if (!text) {
      onToast("This message has no text to copy.", "info");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      onToast("Message copied.", "info");
    } catch {
      onToast("Couldn't copy the message in this browser.", "error");
    }
  }

  async function handleForwardConfirm(targetContactIds) {
    if (!forwardingMessage || !targetContactIds?.length) return;
    // A forward is an outbound message to each TARGET, not a reply to the
    // source chat. The server checks each target's current reply window, opt-out
    // and sender identity before sending. Do not apply the source 24h window.
    if (!canReplyToLeads || secondarySenderSuspended) {
      setForwardingMessage(null);
      onToast("Forwarding is not available for this business number.", "warning");
      return;
    }
    const messageId = forwardingMessage.id;

    // Match WhatsApp's feel: close the picker as soon as the action is accepted
    // locally instead of keeping a blocking sheet open for every provider send.
    setForwardingMessage(null);
    onToast(
      `Forwarding to ${targetContactIds.length} conversation${targetContactIds.length === 1 ? "" : "s"}…`,
      "info"
    );

    try {
      const result = await onForwardMessage(messageId, targetContactIds);
      const delivered = Number(result?.deliveredCount || 0);
      const requested = Number(result?.requestedCount || targetContactIds.length);
      const unknownCount = (result?.results || []).filter(
        (item) => item.deliveryUnknown === true
      ).length;
      if (delivered === requested) {
        onToast(`Forwarded to ${delivered} conversation${delivered === 1 ? "" : "s"}.`, "info");
      } else if (unknownCount > 0) {
        onToast(
          `${unknownCount} forward${unknownCount === 1 ? "" : "s"} could not be confirmed. Check the customer chat before retrying to avoid duplicates.`,
          "warning"
        );
      } else if (delivered > 0) {
        onToast(`Forwarded to ${delivered} of ${requested} conversations. Some sends were blocked or failed.`, "warning");
      } else {
        const firstError = result?.results?.find((item) => item.error)?.error;
        onToast(firstError || "The message could not be forwarded.", "warning");
      }
      return result;
    } catch (err) {
      onToast(err?.message || "The message could not be forwarded.", "error");
      throw err;
    }
  }

  function handleBackToConversations() {
    if (isStartingRecording || isRecording || voiceBlob) {
      onToast("Finish or cancel the voice message before returning to the Inbox.", "warning");
      return;
    }
    onBack();
  }

  if (!contact) {
    return (
      <div className="hidden flex-1 items-center justify-center bg-[var(--color-bg)] lg:flex">
        <div className="max-w-xs text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--color-primary-light)] text-[var(--color-primary)]">
            <ChatOutlineIcon className="h-6 w-6" />
          </div>
          <h2 className="mt-4 font-display text-base font-bold">Choose a conversation</h2>
          <p className="mt-1.5 text-xs leading-5 text-[var(--color-text-muted)]">
            Select a {customerSingular} to view messages and reply.
          </p>
        </div>
      </div>
    );
  }

  async function handleSubmit(e) {
    e.preventDefault();
    const text = draft.trim();
    if (sending || imagePreparing || isStartingRecording || isRecording || voiceBlob) return;
    if (!text && !imageFile && !attachmentFile) return;
    if (policyBlocksComposer) {
      onToast(messagingPolicy.explanation, "warning");
      return;
    }

    const selectedImage = imageFile;
    const selectedAttachment = attachmentFile;
    const selectedAttachmentKind = attachmentKind;
    const selectedReply = replyingTo;
    const contactIdAtSend = contact?.contact_id;
    const draftEditVersionAtSend = draftEditVersionRef.current;
    const sendVersion = composerSendVersionRef.current + 1;
    composerSendVersionRef.current = sendVersion;
    setSending(true);

    try {
      // The parent handlers add an optimistic bubble synchronously and enqueue
      // the actual request in per-conversation order. Clear and unlock this
      // composer immediately so staff can keep chatting while the bubble shows
      // its own upload/send progress, just like a native messaging app.
      const sendPromise = selectedImage
        ? onSendImage(selectedImage, text, selectedReply?.id || null)
        : selectedAttachment
        ? onSendAttachment(
            selectedAttachment,
            selectedAttachmentKind,
            text,
            selectedReply?.id || null
          )
        : onSend(text, selectedReply?.id || null);

      if (mountedRef.current) {
        updateDraft("");
        setReplyingTo(null);
        if (selectedImage) clearImage();
        if (selectedAttachment) clearAttachment();
      }

      // Yield once so React paints the cleared composer/optimistic bubble before
      // re-enabling submit. Network completion remains serialized by the parent.
      await Promise.resolve();
      if (
        mountedRef.current &&
        composerSendVersionRef.current === sendVersion
      ) {
        setSending(false);
      }

      await sendPromise;
    } catch {
      // Restore the failed send only if no newer send or draft edit has happened.
      if (
        mountedRef.current &&
        activeContactIdRef.current === contactIdAtSend &&
        composerSendVersionRef.current === sendVersion
      ) {
        const draftUntouched =
          draftEditVersionRef.current === draftEditVersionAtSend;
        if (draftUntouched) {
          updateDraft(text);
          setReplyingTo((current) => current || selectedReply);
          if (selectedImage) {
            setImageFile((current) => current || selectedImage);
            setImagePreviewUrl(
              (current) => current || URL.createObjectURL(selectedImage)
            );
          }
          if (selectedAttachment) {
            setAttachmentFile((current) => current || selectedAttachment);
            setAttachmentKind((current) => current || selectedAttachmentKind);
            if (selectedAttachmentKind === "video") {
              setAttachmentPreviewUrl(
                (current) => current || URL.createObjectURL(selectedAttachment)
              );
            }
          }
        }
      }
    } finally {
      if (
        mountedRef.current &&
        composerSendVersionRef.current === sendVersion
      ) {
        setSending(false);
      }
    }
  }

  return (
    <section className={`wa-inbox-thread ${mobileThreadOpen ? "flex" : "hidden lg:flex"} min-w-0 flex-1 flex-col h-full bg-[var(--color-bg)]`} aria-label={`Conversation with ${displayName(contact)}`}>
      <header className="wa-thread-header relative z-30 shrink-0 border-b border-[var(--color-border)] bg-[var(--color-surface)]">
        <div className="wa-thread-toolbar flex items-center justify-between gap-3 px-3 py-2 sm:px-5 sm:py-2.5">
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
            <button
              type="button"
              onClick={handleBackToConversations}
              aria-label="Back to conversations"
              title={isStartingRecording || isRecording || voiceBlob ? "Finish or cancel the voice message first" : "Back to conversations"}
              className="flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-xl text-[var(--color-text-muted)] hover:bg-[var(--color-bg)] lg:hidden"
            >
              <ArrowLeftIcon className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={onOpenContactDetails}
              aria-label={`Open details for ${displayName(contact)}`}
              title="View contact details"
              className="flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-full outline-none transition focus:ring-2 focus:ring-[var(--color-primary)]/40 focus:ring-offset-2"
            >
              <ContactAvatar src={contact.photo_url} channel={contact.channel} size={42} />
            </button>
            <div className="min-w-0">
              <h2 className="wa-thread-contact-name truncate font-display text-[15px] font-bold sm:text-base">{displayName(contact)}</h2>
              <div className="wa-thread-contact-meta mt-1 flex min-w-0 items-center gap-1.5 overflow-hidden">
                <span className="min-w-0 flex-1 truncate text-[10px] text-[var(--color-text-muted)] sm:flex-none sm:text-[11px]">
                  {contactMeta(contact)}
                </span>
                {contact.channel === "whatsapp" && inboxSenderDisplayName(contact) && (
                  <span
                    className="min-w-0 max-w-[8rem] truncate rounded-md border border-[var(--color-border)] px-1.5 py-0.5 text-[9px] font-semibold text-[var(--color-text-muted)]"
                    title={"Reply from " + inboxSenderDisplayName(contact)}
                  >
                    via {inboxSenderDisplayName(contact)}
                  </span>
                )}
                {secondarySenderSuspended && (
                  <span role="status" title="WhatsApp account disconnected. Verify reconnection before sending."
                    className="rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                    Number suspended
                  </span>
                )}
                <span
                  className={`inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[9px] font-semibold ${
                    controlStatus === "human" || controlStatus === "paused"
                      ? "bg-[var(--color-accent-light)] text-[var(--color-accent-text)]"
                      : controlStatus === "review"
                      ? "bg-[var(--color-danger-light)] text-[var(--color-danger)]"
                      : "bg-[var(--color-primary-light)] text-[var(--color-primary)]"
                  }`}
                  title={INBOX_CONTROL_TITLES[controlStatus]}
                >
                  {INBOX_CONTROL_LABELS[controlStatus]}
                </span>
                {unverifiedOriginTitle(contact) && (
                  <span title={unverifiedOriginTitle(contact)}
                    className="rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9px] font-medium text-amber-900">
                    Ad source unverified
                  </span>
                )}
                {quietReplyAvailable && replyWindowCompactLabel && (
                  <span
                    className="inline-flex shrink-0 items-center gap-1 text-[9px] font-medium text-[var(--color-text-muted)] sm:text-[10px]"
                    title={messagingPolicy.label || undefined}
                    aria-label={messagingPolicy.label || undefined}
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                    <span>{replyWindowCompactLabel} left</span>
                  </span>
                )}
                <span className="hidden sm:inline-flex">
                  <LeadAssignmentBadge
                    ownerUsername={contact.lead_owner_username}
                    ownerDisplayName={contact.lead_owner_display_name}
                    currentUsername={currentUsername}
                    compact
                    showUnassigned={showUnassignedAssignment}
                  />
                </span>
              </div>
            </div>
          </div>
          <div ref={actionsMenuRef} className="wa-thread-actions relative flex shrink-0 items-center gap-1.5 sm:gap-2">
            {contact.mode === "human" ? (
              <button
                type="button"
                onClick={() => {
                  setActionsOpen(false);
                  onReturnToAi();
                }}
                disabled={actionPending || !canManageLeads || isStartingRecording || isRecording || !!voiceBlob}
                title={isStartingRecording || isRecording || voiceBlob ? "Finish or cancel the voice recording first" : "Return control to AI"}
                aria-label="Return control to AI"
                className="wa-thread-desktop-handoff inline-flex h-11 min-w-11 shrink-0 touch-manipulation items-center justify-center gap-1.5 rounded-xl border border-[var(--color-border)] bg-white px-2.5 text-xs font-semibold text-[var(--color-text)] transition hover:bg-[var(--color-bg)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/30 disabled:opacity-50 lg:h-auto lg:gap-2 lg:px-3 lg:py-2"
              >
                {actionPending ? <Spinner /> : <BotIcon className="h-4 w-4" />}
                <span className="hidden min-[430px]:inline">Return to AI</span>
              </button>
            ) : canEnablePausedAi ? (
                <button type="button" onClick={() => { setActionsOpen(false); onEnableSecondaryAi(); }}
                  disabled={actionPending} aria-label="Enable AI for this contact"
                  title="Approve AI for seven days. New customer messages only."
                  className="wa-thread-desktop-handoff inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl bg-[var(--color-primary)] px-3 text-xs font-semibold text-white disabled:opacity-50">
                  {actionPending ? <Spinner /> : <BotIcon className="h-4 w-4" />}
                  <span>Enable AI</span>
                </button>
            ) : needsManualApproval && !canManageLeads ? (
              <span title="AI is paused by the secondary-number policy or another restriction"
                className="px-2 text-xs text-[var(--color-text-muted)]">Admin approval required</span>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setActionsOpen(false);
                  onTakeOver();
                }}
                disabled={actionPending || !canManageLeads}
                aria-label="Take over conversation"
                className="wa-thread-desktop-handoff inline-flex h-11 min-w-11 shrink-0 touch-manipulation items-center justify-center gap-1.5 rounded-xl bg-[var(--color-primary)] px-2.5 text-xs font-semibold text-white transition hover:bg-[var(--color-primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/30 focus:ring-offset-2 disabled:opacity-50 lg:h-auto lg:gap-2 lg:px-3 lg:py-2"
              >
                {actionPending ? <Spinner /> : <UserIcon className="h-4 w-4" />}
                <span className="hidden min-[430px]:inline">Take over</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setActionsOpen((current) => !current)}
              aria-label="Conversation actions"
              aria-haspopup="menu"
              aria-expanded={actionsOpen}
              className={`flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-xl border transition focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/30 ${
                actionsOpen
                  ? "border-[var(--color-primary)] bg-[var(--color-primary-light)] text-[var(--color-primary)]"
                  : "border-[var(--color-border)] bg-white text-[var(--color-text-muted)] hover:bg-[var(--color-bg)] hover:text-[var(--color-text)]"
              }`}
            >
              <MoreIcon className="h-5 w-5" />
            </button>
            {actionsOpen && (
              <div role="menu" aria-label="Conversation actions" className="absolute right-0 top-full z-40 mt-2 w-52 overflow-hidden rounded-xl border border-[var(--color-border)] bg-white p-1.5 shadow-[0_16px_40px_rgba(24,39,33,0.16)]">
                <div className="sm:hidden">
                  {contact.mode === "human" ? (
                    <ConversationActionItem
                      icon={BotIcon}
                      label="Return control to AI"
                      disabled={actionPending || !canManageLeads || isStartingRecording || isRecording || !!voiceBlob}
                      onClick={() => { setActionsOpen(false); onReturnToAi(); }}
                    />
                  ) : needsManualApproval ? (
                    canEnablePausedAi ? (
                      <ConversationActionItem
                        icon={BotIcon}
                        label="Enable AI for 7 days"
                        disabled={actionPending}
                        onClick={() => { setActionsOpen(false); onEnableSecondaryAi(); }}
                      />
                    ) : null
                  ) : (
                    <ConversationActionItem
                      icon={UserIcon}
                      label="Take over conversation"
                      disabled={actionPending || !canManageLeads}
                      onClick={() => { setActionsOpen(false); onTakeOver(); }}
                    />
                  )}
                </div>
                {needsManualApproval && canManageLeads && (
                  <ConversationActionItem
                    icon={UserIcon}
                    label="Take over conversation"
                    disabled={actionPending}
                    onClick={() => { setActionsOpen(false); onTakeOver(); }}
                  />
                )}
                {canManageLeads && <ConversationActionItem
                  icon={contact.inbox_archived_at ? UnarchiveIcon : ArchiveIcon}
                  label={contact.inbox_archived_at ? "Unarchive chat" : "Archive chat"}
                  disabled={conversationStatePending}
                  onClick={async () => {
                    setActionsOpen(false);
                    // Navigate to the list only after success; a failed API call
                    // must leave the original mobile thread accessible.
                    if (await onToggleArchive() && mobileThreadOpen) onBack();
                  }}
                />}
                <ConversationActionItem
                  icon={FlagIcon}
                  label={contact.needs_follow_up ? "Remove follow-up" : "Add follow-up"}
                  active={!!contact.needs_follow_up}
                  disabled={conversationStatePending}
                  onClick={() => {
                    setActionsOpen(false);
                    onToggleFollowUp();
                  }}
                />
                <ConversationActionItem
                  icon={MailIcon}
                  label={contact.is_unread ? "Mark as read" : "Mark as unread"}
                  active={!!contact.is_unread}
                  disabled={conversationStatePending}
                  onClick={() => {
                    setActionsOpen(false);
                    onToggleUnread();
                  }}
                />
                {canManageLeads && hasReviewAttention(contact) && (
                  <ConversationActionItem
                    icon={AlertIcon}
                    label={Number(contact.pending_review_count) > 0
                      ? `Resolve all ${contact.pending_review_count} ${hasUnavailableReview(contact) ? "review" : "review question"}${Number(contact.pending_review_count) === 1 ? "" : "s"}`
                      : "Dismiss attention"}
                    disabled={conversationStatePending}
                    tone="danger"
                    onClick={() => {
                      setActionsOpen(false);
                      onDismissAttention();
                    }}
                  />
                )}
              </div>
            )}
          </div>
        </div>

        <AcquisitionContextBar
          context={acquisitionContext}
          loading={acquisitionLoading}
        />

        {hasReviewAttention(contact) && (
          <button
            type="button"
            onClick={() => setAttentionExpanded((current) => !current)}
            aria-expanded={attentionExpanded}
            className="flex w-full touch-manipulation items-start gap-2 border-t border-[var(--color-danger)]/15 bg-[var(--color-danger-light)] px-3 py-2 text-left text-[var(--color-danger)] transition hover:bg-[var(--color-danger-light)] sm:px-5"
            title={attentionExpanded ? "Collapse attention reason" : "Show full attention reason"}
          >
            <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="shrink-0 text-[11px] font-semibold">
              Needs attention{Number(contact.pending_review_count) > 1 ? ` (${contact.pending_review_count} ${hasUnavailableReview(contact) ? "reviews" : "questions"})` : ""}
            </span>
            <span className={`min-w-0 flex-1 text-[11px] leading-4 opacity-80 ${attentionExpanded ? "whitespace-pre-line" : "truncate"}`}>
              {Number(contact.pending_review_count) > 0 && contact.pending_review_summaries
                ? [contact.attention_reason?.startsWith("AI review requested:")
                    ? "AI review requested:"
                    : (contact.attention_reason || "Flagged for staff review."),
                   hasUnavailableReview(contact) ? "Pending reviews:" : "Pending questions:",
                   contact.pending_review_summaries.split("\n").map((summary) => displayAiReviewSummary(summary, contact.whatsapp_is_secondary === true)).join("\n")].join("\n")
                : (contact.attention_reason || "Flagged for staff review.")}
            </span>
            <ChevronDownIcon
              className={`mt-0.5 h-3.5 w-3.5 shrink-0 transition-transform ${attentionExpanded ? "rotate-180" : ""}`}
            />
          </button>
        )}
        {canReviewSecondaryBilling && contact.whatsapp_is_secondary===true && contact.needs_attention && (
          <div hidden={!attentionExpanded}>
            <SecondaryBillingReview key={contact.contact_id} contactId={contact.contact_id} onToast={onToast}/>
          </div>
        )}
        {hasReviewAttention(contact) && attentionExpanded &&
          Array.isArray(contact.pending_review_items) && contact.pending_review_items.length > 0 && (
          <div className="max-h-64 space-y-2 overflow-y-auto border-t border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 sm:px-5"
            aria-label={hasUnavailableReview(contact) ? "Unresolved reviews for staff" : "Unresolved questions for staff"}>
            {contact.pending_review_items.map((review) => (
              <div key={review.id} className="flex items-start gap-2 rounded-lg border border-[var(--color-border)] bg-white px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-xs leading-5 text-[var(--color-text)]">
                    <span className="font-semibold">{isUnavailableWhatsAppReview(review.summary) ? "Message" : "Question"} #{review.messageId}: </span>
                    {displayAiReviewSummary(review.summary, contact.whatsapp_is_secondary === true)}
                  </p>
                </div>
                <button type="button" disabled={!canManageLeads || actionPending || conversationStatePending}
                  onClick={() => onResolveReview(review.id)}
                  className="min-h-9 shrink-0 rounded-lg border border-[var(--color-border)] px-2 text-xs font-semibold text-[var(--color-primary)] disabled:opacity-50"
                  aria-label={isUnavailableWhatsAppReview(review.summary)
                    ? `Mark message ${review.messageId} reviewed`
                    : `Mark question ${review.messageId} resolved`}>Resolve</button>
              </div>
            ))}
            {Number(contact.pending_review_count) > contact.pending_review_items.length && (
              <p className="text-xs text-[var(--color-text-muted)]">
                Showing the latest {contact.pending_review_items.length} of {contact.pending_review_count} questions.
              </p>
            )}
          </div>
        )}
        {messagingPolicy.applies && !quietReplyAvailable && (
          <div
            className={`border-t px-3 py-2.5 sm:px-5 ${
              freeTemplateGreen
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-amber-200 bg-amber-50 text-amber-900"
            }`}
          >
            <div className="flex items-start gap-2">
              <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                freeTemplateGreen ? "bg-emerald-500" : "bg-amber-500"
              }`} />
              <div className="min-w-0 flex-1">
                <p className="break-words text-[11px] font-semibold">
                  {freeTemplateSendingPaused ? "Free-entry verified · sending paused"
                    : freeTemplateWindowActive ? "Free-entry period verified" : messagingPolicy.label}
                </p>
                {freeTemplateWindowActive ? (
                  <p className="mt-0.5 break-words text-[10px] leading-4">
                    {freeTemplateSendingPaused
                      ? "24h closed. Check the billing status before sending."
                      : whatsappTemplateNeedsOptIn
                      ? "24h closed. Confirm opt-in before a template."
                      : messagingPolicy.marketingOptedOut
                      ? "24h closed. Marketing blocked; check Utility templates."
                      : "24h closed. Templates may be free; check consent."}
                  </p>
                ) : (
                  <>
                    {messagingPolicy.explanation && (
                      <p className="mt-0.5 break-words text-[10px] leading-4 opacity-80">{messagingPolicy.explanation}</p>
                    )}
                    {messagingPolicy.optedOutAt && (
                      <p className="mt-1 text-[10px] font-medium leading-4">
                        Customer opted out of WhatsApp messages on {formatPolicyDate(messagingPolicy.optedOutAt)}.
                        {messagingPolicy.customerReinitiatedAfterOptOut
                          ? " Service replies are allowed for this new request, but automated follow-ups remain blocked."
                          : " Automated follow-ups remain blocked."}
                      </p>
                    )}
                    {whatsappTemplateNeedsOptIn && (
                      <p className="mt-1 text-[10px] font-medium leading-4">
                        {messagingPolicy.code === "opted_out"
                          ? "This customer opted out. Record a new explicit WhatsApp opt-in before sending any template."
                          : "WhatsApp opt-in is not recorded. Record confirmed consent in the template window before sending."}
                      </p>
                    )}
                  </>
                )}
                {canCheckFreeTemplateWindow && !freeTemplateWindowActive && (
                  <button
                    type="button"
                    onClick={() => void freeWindowCheckRef.current?.refresh({ force: true })}
                    className="mr-2 mt-2 inline-flex touch-manipulation items-center rounded-lg border border-amber-700 px-3 py-1.5 text-[10px] font-semibold text-amber-900"
                  >
                    Check free-entry status
                  </button>
                )}
                {whatsappTemplateAvailable && (
                  <button
                    type="button"
                    onClick={onOpenWhatsAppTemplates}
                    className={`mt-2 inline-flex touch-manipulation items-center rounded-lg px-3 py-1.5 text-[10px] font-semibold text-white transition ${
                      freeTemplateGreen
                        ? "bg-emerald-700 hover:bg-emerald-800"
                        : "bg-amber-900 hover:bg-amber-950"
                    }`}
                  >
                    {freeTemplateWindowActive
                      ? (whatsappTemplateNeedsOptIn ? "Confirm opt-in & choose template" : "Review consent & templates")
                      : (whatsappTemplateNeedsOptIn ? "Record opt-in & choose template" : "Send WhatsApp template")}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </header>

      <div ref={threadScrollRef} onScroll={handleThreadScroll} className="wa-thread-messages inbox-thread-bg min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-5 sm:py-5">
        <div className="mx-auto w-full max-w-4xl space-y-2.5">
          {hasMoreOlderMessages && (
            <div className="pb-1 text-center">
              <button
                type="button"
                onClick={onLoadOlder}
                disabled={olderMessagesLoading}
                className="inline-flex items-center gap-2 rounded-full border border-[var(--color-border)] bg-white px-3 py-1.5 text-[11px] font-semibold text-[var(--color-text-muted)] transition hover:text-[var(--color-text)] disabled:opacity-50"
              >
                {olderMessagesLoading && <Spinner className="text-[var(--color-primary)]" />}
                {olderMessagesLoading ? "Loading…" : "Load older messages"}
              </button>
            </div>
          )}

          {loading && <ThreadLoadingSkeleton />}

          {!loading && messages.length === 0 && (
            <div className="mx-auto my-6 max-w-md rounded-2xl border border-dashed border-[var(--color-border)] bg-white/70 px-5 py-8 text-center sm:my-10 sm:px-8 sm:py-10">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-white text-[var(--color-primary)]">
                <ChatOutlineIcon className="h-5 w-5" />
              </div>
              <p className="mt-3 text-sm font-semibold">
                {messagingPolicy.applies ? "No customer messages yet" : "No messages yet"}
              </p>
              <p className="mx-auto mt-1 max-w-sm text-xs leading-5 text-[var(--color-text-muted)]">
                {messagingPolicy.applies
                  ? `This ${messagingPolicy.channelLabel} contact must message the business before staff can send a normal reply.`
                  : "Start the conversation below."}
              </p>
            </div>
          )}

          {!loading && messages.map((message, index) => (
            <div key={message.id} className="space-y-2.5">
              {shouldShowDateSeparator(messages, index) && <DateSeparator value={message.created_at} />}
              <MessageBubble
                contactId={contact.contact_id}
                channel={contact.channel}
                isSecondaryWhatsApp={contact.whatsapp_is_secondary === true}
                message={message}
                onImageClick={setLightboxSrc}
                onRetry={onRetryMessage}
                onOpenWhatsAppTemplates={onOpenWhatsAppTemplates}
                onReply={handleReply}
                onForward={(selectedMessage) => setForwardingMessage(selectedMessage)}
                onCopy={handleCopyMessage}
                canReply={
                  canReplyToLeads &&
                  (contact.channel || "whatsapp") === "whatsapp" &&
                  !policyBlocksComposer
                }
                offerReply={canReplyToLeads && (contact.channel || "whatsapp") === "whatsapp" && !message._optimistic}
                replyUnavailableReason={
                  policyBlocksComposer
                    ? (messagingPolicy.explanation || "Reply unavailable until the customer messages again.")
                    : !message.whatsapp_message_id
                    ? "This message cannot be quoted on WhatsApp."
                    : "Reply is unavailable for this message."
                }
                offerForward={canReplyToLeads && !message._optimistic}
                canForward={canReplyToLeads && !secondarySenderSuspended && !message._optimistic}
              />
            </div>
          ))}
          {mutationNotices.length > 0 && (
            <div className="mx-auto my-3 max-w-lg space-y-1.5 rounded-lg border border-[var(--color-border)] bg-white/70 px-3 py-2 text-[11px] text-[var(--color-text-muted)]"
                 role="status" aria-label="WhatsApp edit notices">
              <p className="font-semibold">WhatsApp edit notifications</p>
              {mutationNotices.map((notice) => (
                <p key={notice.id}>
                  {formatMessageTime(notice.created_at)} · Customer edited a message.
                  WhatsApp did not provide the updated text.
                </p>
              ))}
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      <form
        onSubmit={handleSubmit}
        className="wa-thread-composer shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 pt-2.5 sm:px-5"
        style={{ paddingBottom: "max(0.625rem, env(safe-area-inset-bottom))" }}
      >
        <div className="mx-auto w-full max-w-4xl">
          {replyingTo && (
            <div className="mb-2 flex min-h-12 items-stretch overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)]">
              <span className="w-1 shrink-0 bg-[var(--color-primary)]" aria-hidden="true" />
              <div className="min-w-0 flex-1 px-3 py-2">
                <p className="text-[10px] font-semibold text-[var(--color-primary)]">
                  Replying to {replyingTo.role === "user" ? customerSingular : (replyingTo.sent_by_username || "AI")}
                </p>
                <p className="mt-0.5 truncate text-xs text-[var(--color-text-muted)]">
                  {replyPreviewText(replyingTo)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  draftEditVersionRef.current += 1;
                  setReplyingTo(null);
                }}
                disabled={sending}
                className="flex h-12 w-12 shrink-0 touch-manipulation items-center justify-center text-xl text-[var(--color-text-muted)] active:bg-white hover:bg-white disabled:opacity-50"
                aria-label="Cancel reply"
                title="Cancel reply"
              >
                ×
              </button>
            </div>
          )}
          {imagePreviewUrl && (
            <div data-composer-media="true" className="mb-2 flex items-center gap-2 rounded-[18px] border border-[var(--color-border)] bg-white px-2.5 py-2 shadow-sm">
              <img src={imagePreviewUrl} alt="Selected attachment" className="h-11 w-11 rounded-xl object-cover" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold">{imageFile.name}</p>
                <p className="mt-0.5 text-[10px] text-[var(--color-text-muted)]">
                  {imagePreparing ? "Preparing…" : "Photo · Caption optional"}
                </p>
              </div>
              <button type="button" onClick={clearImage} disabled={sending} aria-label="Remove selected image" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--color-text-muted)] transition hover:bg-[var(--color-bg)] disabled:opacity-50"><CloseIcon className="h-4 w-4" /></button>
            </div>
          )}
          {attachmentFile && (
            <div data-composer-media="true" className="mb-2 flex items-center gap-2 rounded-[18px] border border-[var(--color-border)] bg-white px-2.5 py-2 shadow-sm">
              {attachmentKind === "video" && attachmentPreviewUrl ? (
                <video src={attachmentPreviewUrl} muted playsInline preload="metadata" className="h-11 w-11 rounded-xl bg-black object-cover" />
              ) : (
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--color-primary-light)] text-[var(--color-primary)]"><DocumentIcon className="h-5 w-5" /></div>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold">{attachmentFile.name}</p>
                <p className="mt-0.5 text-[10px] text-[var(--color-text-muted)]">
                  {attachmentKind === "video"
                    ? "Video · H.264/AAC MP4 · Max 16MB"
                    : "Document · Caption optional"}
                </p>
              </div>
              <button type="button" onClick={clearAttachment} disabled={sending} aria-label="Remove selected attachment" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--color-text-muted)] transition hover:bg-[var(--color-bg)] disabled:opacity-50"><CloseIcon className="h-4 w-4" /></button>
            </div>
          )}
          <div className={`relative ${attachmentMenuOpen ? "z-[60]" : ""}`}>
            <input ref={fileInputRef} type="file" accept="image/*" onChange={handleFilePicked} className="hidden" />
            <input ref={videoInputRef} type="file" accept=".mp4,video/*" onChange={handleFilePicked} className="hidden" />
            <input ref={documentInputRef} type="file" accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv" onChange={handleFilePicked} className="hidden" />

            {isStartingRecording || isRecording || voiceBlob ? (
              <div className="relative z-[60] flex items-end gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={isStartingRecording || isRecording ? cancelRecording : clearVoice}
                  disabled={sending}
                  aria-label={isStartingRecording || isRecording ? "Cancel voice recording" : "Discard voice message"}
                  className="flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-full text-[var(--color-text-muted)] transition active:bg-[var(--color-bg)] hover:bg-[var(--color-bg)] hover:text-[var(--color-danger)] disabled:opacity-40"
                >
                  <TrashIcon className="h-5 w-5" />
                </button>

                <div className="flex min-h-11 min-w-0 flex-1 items-center rounded-[22px] border border-[var(--color-border)] bg-white px-3">
                  {isStartingRecording ? (
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <Spinner className="shrink-0 text-[var(--color-primary)]" />
                      <span className="truncate text-sm text-[var(--color-text-muted)]">Starting microphone…</span>
                    </div>
                  ) : isRecording ? (
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <span className="relative flex h-2.5 w-2.5 shrink-0">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-70" />
                        <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-red-500" />
                      </span>
                      <span className="w-10 shrink-0 text-xs font-semibold tabular-nums text-red-600">{formatDuration(recordingSeconds)}</span>
                      <div className="flex min-w-0 flex-1 items-center justify-center gap-[3px]" aria-hidden="true">
                        {[5, 10, 14, 8, 17, 11, 19, 7, 15, 9, 13, 6, 18, 10, 14, 8].map((height, index) => (
                          <span key={index} className="w-[2px] rounded-full bg-red-400/70" style={{ height: `${height}px` }} />
                        ))}
                      </div>
                      <span className="hidden shrink-0 text-[10px] text-[var(--color-text-muted)] sm:inline">Recording</span>
                    </div>
                  ) : (
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <audio
                        ref={voiceAudioRef}
                        src={voicePreviewUrl || undefined}
                        className="hidden"
                        onTimeUpdate={() => setVoicePreviewElapsed(voiceAudioRef.current?.currentTime || 0)}
                        onPlay={() => setVoicePreviewPlaying(true)}
                        onPause={() => setVoicePreviewPlaying(false)}
                        onEnded={() => {
                          setVoicePreviewPlaying(false);
                          setVoicePreviewElapsed(0);
                          if (voiceAudioRef.current) voiceAudioRef.current.currentTime = 0;
                        }}
                      />
                      <button
                        type="button"
                        onClick={toggleVoicePreviewPlayback}
                        aria-label={voicePreviewPlaying ? "Pause voice preview" : "Play voice preview"}
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full sm:h-8 sm:w-8 bg-[var(--color-primary-light)] text-[var(--color-primary)] transition hover:bg-[var(--color-bg)]"
                      >
                        {voicePreviewPlaying ? <PauseIcon className="h-4 w-4" /> : <PlayIcon className="ml-0.5 h-4 w-4" />}
                      </button>
                      <div className="flex min-w-0 flex-1 items-center justify-center gap-[3px]" aria-hidden="true">
                        {[6, 12, 9, 17, 11, 7, 18, 13, 8, 16, 10, 14, 7, 17, 11, 8].map((height, index) => (
                          <span key={index} className="w-[2px] rounded-full bg-[var(--color-primary)]/45" style={{ height: `${height}px` }} />
                        ))}
                      </div>
                      <span className="w-10 shrink-0 text-right text-[11px] tabular-nums text-[var(--color-text-muted)]">
                        {formatDuration(Math.floor(voicePreviewPlaying || voicePreviewElapsed > 0 ? voicePreviewElapsed : voiceDuration))}
                      </span>
                    </div>
                  )}
                </div>

                <span data-scheduled-message-composer-slot="true" className="contents" />
                {isStartingRecording ? (
                  <button
                    type="button"
                    disabled
                    aria-label="Starting microphone"
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--color-primary)] text-white opacity-55"
                  >
                    <Spinner />
                  </button>
                ) : isRecording ? (
                  <button
                    type="button"
                    onClick={stopRecording}
                    aria-label="Stop voice recording"
                    className="flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-full bg-[var(--color-primary)] text-white shadow-sm transition active:bg-[var(--color-primary-hover)] hover:bg-[var(--color-primary-hover)]"
                  >
                    <StopIcon className="h-[18px] w-[18px]" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={sendRecordedVoice}
                    disabled={sending || policyBlocksComposer}
                    aria-label="Send voice message"
                    className="flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-full bg-[var(--color-primary)] text-white shadow-sm transition active:bg-[var(--color-primary-hover)] hover:bg-[var(--color-primary-hover)] disabled:opacity-40"
                  >
                    {sending ? <Spinner /> : <SendIcon className="h-[19px] w-[19px]" />}
                  </button>
                )}
              </div>
            ) : (
              <div className="relative z-[60] flex items-end gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={attachmentMenuOpen ? returnToKeyboard : openAttachmentMenu}
                  disabled={sending || imagePreparing || policyBlocksComposer}
                  title={policyBlocksComposer ? messagingPolicy.explanation : attachmentMenuOpen ? "Return to keyboard" : "Attach photo, video, or file"}
                  aria-label={attachmentMenuOpen ? "Return to keyboard" : "Attach photo, video, or file"}
                  aria-expanded={attachmentMenuOpen}
                  className="flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-full text-[var(--color-primary)] transition active:bg-[var(--color-primary-light)] hover:bg-[var(--color-primary-light)] disabled:opacity-40"
                >
                  {attachmentMenuOpen ? <KeyboardIcon className="h-[22px] w-[22px]" /> : <PlusIcon className="h-6 w-6" />}
                </button>

                <div className="flex min-h-11 min-w-0 flex-1 items-end rounded-[22px] border border-[var(--color-border)] bg-white px-2 transition-colors focus-within:border-[var(--color-primary)]">
                  <textarea
                    ref={textareaRef}
                    value={draft}
                    onChange={handleDraftChange}
                    onPaste={handleComposerPaste}
                    disabled={policyBlocksComposer}
                    onFocus={() => {
                      if (attachmentMenuOpen) setAttachmentMenuOpen(false);
                    }}
                    onKeyDown={(e) => {
                      // Phone keyboards use Return for a new line. Physical
                      // desktop keyboards keep Enter-to-send; never send
                      // mid-composition for Chinese/Japanese/Korean input.
                      if (e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229) return;
                      if (e.key === "Enter" && !e.shiftKey &&
                          window.matchMedia("(min-width: 640px)").matches) {
                        e.preventDefault();
                        handleSubmit(e);
                      }
                    }}
                    placeholder={composerPlaceholder}
                    aria-label={composerLabel}
                    rows={1}
                    className="max-h-32 min-h-[42px] min-w-0 flex-1 resize-none overflow-y-auto border-0 bg-transparent px-2 py-[11px] text-sm leading-5 outline-none"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => openPhotoPicker({ camera: true })}
                  disabled={sending || imagePreparing || policyBlocksComposer}
                  title={policyBlocksComposer ? messagingPolicy.explanation : "Open camera"}
                  aria-label="Open camera"
                  className="flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-full text-[var(--color-text-muted)] transition-colors active:bg-[var(--color-bg)] hover:bg-[var(--color-bg)] hover:text-[var(--color-primary)] disabled:opacity-40 sm:hidden"
                >
                  <CameraIcon className="h-[21px] w-[21px]" />
                </button>

                <span data-scheduled-message-composer-slot="true" className="contents" />
                {hasComposerPayload || policyBlocksComposer ? (
                  <button
                    type="submit"
                    disabled={sending || imagePreparing || policyBlocksComposer}
                    title={policyBlocksComposer ? messagingPolicy.explanation : imagePreparing ? "Preparing image" : "Send message"}
                    aria-label="Send message"
                    className="flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-full bg-[var(--color-primary)] text-white shadow-sm transition-colors active:bg-[var(--color-primary-hover)] hover:bg-[var(--color-primary-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {sending || imagePreparing ? <Spinner /> : <SendIcon className="h-[19px] w-[19px]" />}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={startRecording}
                    disabled={sending || imagePreparing || policyBlocksComposer}
                    title={policyBlocksComposer ? messagingPolicy.explanation : "Record a voice message"}
                    aria-label="Record a voice message"
                    className="flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-full bg-[var(--color-primary)] text-white shadow-sm transition-colors active:bg-[var(--color-primary-hover)] hover:bg-[var(--color-primary-hover)] disabled:opacity-40"
                  >
                    <MicrophoneIcon className="h-[20px] w-[20px]" />
                  </button>
                )}
              </div>
            )}

            {attachmentMenuOpen && !isStartingRecording && !isRecording && !voiceBlob && (
              <>
                <button
                  type="button"
                  className="fixed inset-0 z-[50] cursor-default bg-transparent"
                  onClick={() => setAttachmentMenuOpen(false)}
                  aria-label="Close attachment menu"
                />
                <div
                  role="dialog"
                  aria-label="Attachment options"
                  className="relative z-[60] mt-2 rounded-[24px] border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-4 shadow-[0_-8px_28px_rgba(24,39,33,0.10)] sm:absolute sm:bottom-[calc(100%+0.75rem)] sm:left-0 sm:mt-0 sm:w-[360px] sm:rounded-2xl sm:p-4 sm:shadow-[0_18px_48px_rgba(24,39,33,0.18)]"
                >
                  <div className="grid grid-cols-4 gap-2 sm:gap-3">
                    <ComposerAttachmentOption icon={ImageIcon} label="Photos" onClick={() => openPhotoPicker()} />
                    <ComposerAttachmentOption icon={CameraIcon} label="Camera" onClick={() => openPhotoPicker({ camera: true })} />
                    <ComposerAttachmentOption icon={VideoIcon} label="Video" onClick={openVideoPicker} />
                    <ComposerAttachmentOption icon={DocumentIcon} label="Document" onClick={openDocumentPicker} />
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </form>

      <Lightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />
      <ForwardMessageModal
        message={forwardingMessage}
        conversations={conversations}
        currentContactId={contact.contact_id}
        sourceContact={contact}
        onClose={() => setForwardingMessage(null)}
        onConfirm={handleForwardConfirm}
      />
    </section>
  );
}

function ComposerAttachmentOption({ icon: Icon, label, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-w-0 touch-manipulation flex-col items-center gap-2 rounded-2xl px-1 py-2 text-center transition active:bg-[var(--color-bg)] hover:bg-[var(--color-bg)]"
    >
      <span className="flex h-[52px] w-[52px] items-center justify-center rounded-full bg-[var(--color-primary-light)] text-[var(--color-primary)] shadow-sm sm:h-12 sm:w-12">
        <Icon className="h-6 w-6" />
      </span>
      <span className="text-[11px] font-medium text-[var(--color-text)] sm:text-xs">{label}</span>
    </button>
  );
}

function ForwardMessageModal({ message, conversations, currentContactId, sourceContact, onClose, onConfirm }) {
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [visibleChoices, setVisibleChoices] = useState(60);
  const [directoryMatches, setDirectoryMatches] = useState([]);
  const [directorySearching, setDirectorySearching] = useState(false);

  useEffect(() => {
    setQuery("");
    setSelectedIds([]);
    setSending(false);
    setError("");
    setVisibleChoices(60);
  }, [message?.id]);

  useEffect(() => {
    setVisibleChoices(60);
  }, [query]);

  useEffect(() => {
    const q = query.trim();
    if (!message || q.length < 2) {
      setDirectoryMatches([]);
      setDirectorySearching(false);
      return undefined;
    }
    let cancelled = false;
    setDirectoryMatches([]);
    setDirectorySearching(true);
    const timer = setTimeout(() => {
      api.searchConversationDirectory(q)
        .then((rows) => { if (!cancelled) setDirectoryMatches(rows || []); })
        .catch(() => { if (!cancelled) setDirectoryMatches([]); })
        .finally(() => { if (!cancelled) setDirectorySearching(false); });
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [query, message?.id]);

  useEffect(() => {
    if (!message) return undefined;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function handleKeyDown(event) {
      if (event.key === "Escape" && !sending) onClose();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [message, onClose, sending]);

  if (!message) return null;

  const normalizedQuery = query.trim().toLowerCase();
  const forwardMimeType = String(message.media_mime_type || "").toLowerCase();
  const forwardingDocument = Boolean(
    forwardMimeType &&
    !forwardMimeType.startsWith("image/") &&
    !forwardMimeType.startsWith("audio/") &&
    !forwardMimeType.startsWith("video/")
  );
  const source = sourceContact || (conversations || []).find((item) =>
    Number(item.contact_id) === Number(currentContactId));
  const combined = [...(conversations || [])];
  const knownIds = new Set(combined.map((item) => Number(item.contact_id)));
  if (normalizedQuery.length >= 2) {
    for (const match of directoryMatches) {
      if (!knownIds.has(Number(match.contact_id))) {
        combined.push(match);
        knownIds.add(Number(match.contact_id));
      }
    }
  }
  const choices = combined.filter((item) => {
    // Show the two Neutro senders together; the backend still verifies actual
    // sender identities, staff access and deployment-level permission.
    const channel = item.channel || "whatsapp";
    if (source && channel !== (source.channel || "whatsapp")) return false;
    if (source && channel === "whatsapp") {
      const sameSender = String(item.whatsapp_sender_id || "") ===
        String(source.whatsapp_sender_id || "");
      const approvedNeutroPair = source.whatsapp_sender_key !== item.whatsapp_sender_key &&
        ["neutro", "neutro_secondary"].includes(source.whatsapp_sender_key) &&
        ["neutro", "neutro_secondary"].includes(item.whatsapp_sender_key);
      if (!sameSender && !approvedNeutroPair) return false;
    }
    if (forwardingDocument && channel !== "whatsapp") return false;
    if (!normalizedQuery) return true;
    return [
      displayName(item),
      item.whatsapp_number,
      item.last_message,
    ].filter(Boolean).join(" ").toLowerCase().includes(normalizedQuery);
  });

  function targetUnavailableReason(target) {
    const policy = messagingPolicyStatus(target);
    if (target?.channel === "whatsapp" && target?.whatsapp_is_secondary === true &&
        (target.whatsapp_sender_state !== "active" ||
          target.whatsapp_sender_coexistence_enabled !== true)) {
      return "This WhatsApp business number is suspended.";
    }
    if (policy.applies && !policy.manualReplyAllowed) {
      return policy.explanation || "The recipient's reply window is closed.";
    }
    return null;
  }

  function toggleContact(contactId) {
    const target = choices.find((item) => Number(item.contact_id) === Number(contactId));
    if (!target || targetUnavailableReason(target)) return;
    setError("");
    setSelectedIds((current) => {
      if (current.includes(contactId)) return current.filter((id) => id !== contactId);
      if (current.length >= 10) {
        setError("You can forward to up to 10 conversations at a time.");
        return current;
      }
      return [...current, contactId];
    });
  }

  async function submitForward() {
    if (!selectedIds.length || sending) return;
    setSending(true);
    setError("");
    try {
      await onConfirm(selectedIds);
    } catch (err) {
      setError(err?.message || "Couldn't forward this message. Please try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Forward message"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !sending) onClose();
      }}
    >
      <div className="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[24px] bg-white shadow-2xl sm:max-h-[82vh] sm:max-w-md sm:rounded-2xl">
        <div className="flex h-5 shrink-0 items-center justify-center sm:hidden" aria-hidden="true">
          <span className="h-1 w-10 rounded-full bg-slate-300" />
        </div>
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--color-border)] px-4 pb-3 pt-1 sm:py-3.5">
          <div className="min-w-0 pr-3">
            <h3 className="text-base font-bold sm:text-sm">Forward message</h3>
            <p className="mt-0.5 truncate text-xs text-[var(--color-text-muted)] sm:text-[11px]">{replyPreviewText(message)}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={sending}
            className="flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-full text-2xl text-[var(--color-text-muted)] active:bg-[var(--color-bg)] hover:bg-[var(--color-bg)] disabled:opacity-50"
            aria-label="Close forward message"
          >
            ×
          </button>
        </div>
        <div className="shrink-0 px-4 pt-3">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search conversations…"
            aria-label="Search conversations to forward"
            className="h-11 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-3 text-base outline-none focus:border-[var(--color-primary)] focus:ring-2 focus:ring-[var(--color-primary-light)] sm:text-sm"
          />
          <div className="mt-2 flex items-center justify-between text-[11px] text-[var(--color-text-muted)]">
            <span>{forwardingDocument ? "Documents can be forwarded to WhatsApp only" : "Select up to 10 conversations"}</span>
            <span className="font-semibold text-[var(--color-primary)]">{selectedIds.length} selected</span>
          </div>
        </div>
        <div className="min-h-0 flex-1 overscroll-contain overflow-y-auto px-2 py-2">
          {choices.length === 0 ? (
            <p className="px-3 py-10 text-center text-sm text-[var(--color-text-muted)]">No conversations found.</p>
          ) : choices.slice(0, visibleChoices).map((item) => {
            const id = Number(item.contact_id);
            const selected = selectedIds.includes(id);
            const unavailableReason = targetUnavailableReason(item);
            return (
              <button
                key={item.contact_id}
                type="button"
                onClick={() => toggleContact(id)}
                disabled={Boolean(unavailableReason)}
                title={unavailableReason || undefined}
                aria-pressed={selected}
                className={`flex min-h-14 w-full touch-manipulation items-center gap-3 rounded-xl px-3 py-2.5 text-left transition active:bg-[var(--color-bg)] disabled:cursor-not-allowed disabled:opacity-55 ${selected ? "bg-[var(--color-primary-light)]" : "hover:bg-[var(--color-bg)]"}`}
              >
                <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border text-xs font-bold ${selected ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-white" : "border-[var(--color-border)] bg-white text-transparent"}`}>✓</span>
                <ContactAvatar src={item.photo_url} channel={item.channel} size={40} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">
                    {displayName(item)}{Number(item.contact_id) === Number(currentContactId) ? " (current)" : ""}
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] text-[var(--color-text-muted)]">
                    {item.channel === "whatsapp" && ["neutro", "neutro_secondary"].includes(item.whatsapp_sender_key)
                      ? `${item.whatsapp_sender_key === "neutro_secondary" ? "Secondary" : "Primary"} WhatsApp · ` : ""}
                    {unavailableReason || contactMeta(item)}
                  </span>
                </span>
              </button>
            );
          })}
          {directorySearching && normalizedQuery.length >= 2 && (
            <p className="px-3 py-2 text-xs text-[var(--color-text-muted)]">Searching all contacts…</p>
          )}
          {choices.length > visibleChoices && (
            <button
              type="button"
              className="my-2 w-full rounded-lg border border-[var(--color-border)] p-3 text-sm font-semibold text-[var(--color-primary)]"
              onClick={() => setVisibleChoices((current) => current + 60)}
            >
              Show more recipients ({choices.length - visibleChoices} remaining)
            </button>
          )}
        </div>
        {error && <p className="mx-4 mb-2 shrink-0 rounded-lg bg-[var(--color-danger-light)] px-3 py-2.5 text-xs text-[var(--color-danger)]">{error}</p>}
        <div
          className="flex shrink-0 items-center gap-2 border-t border-[var(--color-border)] bg-white px-4 pt-3 sm:justify-end sm:pb-3"
          style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
        >
          <button
            type="button"
            onClick={onClose}
            disabled={sending}
            className="h-11 flex-1 touch-manipulation rounded-xl border border-[var(--color-border)] px-4 text-sm font-semibold active:bg-[var(--color-bg)] hover:bg-[var(--color-bg)] disabled:opacity-50 sm:flex-none"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submitForward}
            disabled={!selectedIds.length || sending}
            className="inline-flex h-11 flex-[1.35] touch-manipulation items-center justify-center gap-2 rounded-xl bg-[var(--color-primary)] px-4 text-sm font-semibold text-white active:bg-[var(--color-primary-hover)] hover:bg-[var(--color-primary-hover)] disabled:opacity-40 sm:flex-none sm:min-w-28"
          >
            {sending && <Spinner />}{sending ? "Forwarding…" : selectedIds.length ? `Forward (${selectedIds.length})` : "Forward"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ConversationActionItem({ icon: Icon, label, active, disabled, tone = "default", onClick }) {
  const danger = tone === "danger";
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      disabled={disabled}
      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${
        danger
          ? "text-[var(--color-danger)] hover:bg-[var(--color-danger-light)]"
          : active
          ? "bg-[var(--color-primary-light)] text-[var(--color-primary)]"
          : "text-[var(--color-text)] hover:bg-[var(--color-bg)]"
      }`}
    >
      <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
        danger
          ? "bg-[var(--color-danger-light)]"
          : active
          ? "bg-white/70"
          : "bg-[var(--color-bg)] text-[var(--color-text-muted)]"
      }`}>
        <Icon className="h-3.5 w-3.5" />
      </span>
      <span className="truncate text-xs font-semibold">{label}</span>
    </button>
  );
}

function ControlIndicator({ status }) {
  if (!INBOX_CONTROL_LABELS[status]) return null;
  return (
    <span
      title={INBOX_CONTROL_TITLES[status]}
      className="inline-flex shrink-0 items-center gap-1 px-0.5 text-[10px] font-medium text-[var(--color-text-muted)]"
    >
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${
        status === "review" ? "bg-red-500" :
        status === "ai" ? "bg-emerald-500" : "bg-[var(--color-accent)]"
      }`} />
      {INBOX_CONTROL_LABELS[status]}
    </span>
  );
}

function Spinner({ className = "" }) {
  return (
    <svg className={`animate-spin h-3.5 w-3.5 ${className}`} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
    </svg>
  );
}

// Staff videos must not download from Render simply because chat history is opened.
// Keep the same authenticated media URL and start playback on the actual click,
// including on iOS where an effect-triggered play() may be blocked.
function OnDemandInboxVideo({ src, uploading = false }) {
  const playerRef = useRef(null);
  const activeSourceRef = useRef(null);
  const playbackAttemptRef = useRef(0);
  const [requested, setRequested] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const canUseRenderFallback = !uploading && src?.startsWith("/api/conversations/");

  function startPlayback(useRenderFallback = false) {
    const player = playerRef.current;
    if (!player || !src) return;

    // A fresh browser gesture renews a possibly expired signed redirect. Staff
    // can explicitly force the original authenticated Render stream on error.
    // Leave the first click exactly as in Phase 1 for iOS Safari/PWA.
    const retrying = activeSourceRef.current !== null;
    const attempt = retrying ? ++playbackAttemptRef.current : 0;
    const separator = src.includes("?") ? "&" : "?";
    const playbackSrc = canUseRenderFallback && (retrying || useRenderFallback)
      ? `${src}${separator}${useRenderFallback ? "delivery=proxy&" : ""}playbackAttempt=${attempt}`
      : src;
    // The source is assigned only in response to the staff member's click.
    if (activeSourceRef.current !== playbackSrc || player.error) {
      if (player.error) {
        player.removeAttribute("src");
        player.load(); // Clear the failed resource before a deliberate retry.
      }
      player.src = playbackSrc;
      activeSourceRef.current = playbackSrc;
    }
    setRequested(true);
    setLoadError(false);

    const playAttempt = player.play();
    if (playAttempt && typeof playAttempt.catch === "function") {
      playAttempt.catch((err) => {
        // Safari may require a second tap. Leave its native controls enabled.
        if (err?.name === "NotAllowedError" || err?.name === "AbortError") return;
        setLoadError(true);
      });
    }
  }

  return (
    <div className="relative mb-1.5">
      <video
        ref={playerRef}
        controls={uploading || requested}
        preload={uploading ? "metadata" : "none"}
        playsInline
        src={uploading ? src : undefined}
        onError={() => {
          if (!uploading && requested) setLoadError(true);
        }}
        onPlaying={() => setLoadError(false)}
        className="min-h-36 max-h-72 w-full max-w-full rounded-lg bg-black"
      />
      {!uploading && !requested && (
        <button
          type="button"
          onClick={() => startPlayback()}
          aria-label="Play video"
          className="absolute inset-0 flex items-center justify-center gap-2 rounded-lg bg-black/75 px-4 text-sm font-semibold text-white hover:bg-black/85 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)]"
        >
          <span aria-hidden="true" className="text-2xl">▶</span>
          Play video
        </button>
      )}
      {!uploading && requested && !loadError && (
        <button
          type="button"
          onClick={() => startPlayback()}
          className="mt-2 rounded-lg border border-current px-3 py-2 text-xs font-semibold"
          aria-label="Reload video"
        >
          Reload video
        </button>
      )}
      {!uploading && requested && loadError && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs" role="alert">
          <span>Video could not play. Please try again.</span>
          <button
            type="button"
            onClick={() => startPlayback()}
            className="rounded-lg border border-current px-3 py-2 font-semibold"
          >
            Retry video
          </button>
          {canUseRenderFallback && (
            <button
              type="button"
              onClick={() => startPlayback(true)}
              className="rounded-lg border border-current px-3 py-2 font-semibold"
            >
              Use compatibility playback
            </button>
          )}
        </div>
      )}
      {uploading && <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-lg bg-black/30"><Spinner className="h-6 w-6 text-white" /></div>}
    </div>
  );
}

function MessageBubble({
  contactId,
  channel,
  isSecondaryWhatsApp = false,
  message,
  onImageClick,
  onRetry,
  onOpenWhatsAppTemplates,
  onReply,
  onForward,
  onCopy,
  canReply,
  offerReply,
  replyUnavailableReason,
  offerForward,
  canForward,
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState(null);
  const [selectedBubbleRect, setSelectedBubbleRect] = useState(null);
  const messageBubbleRef = useRef(null);
  const mobileActionsRef = useRef(null);
  const messageActionsButtonRef = useRef(null);
  const [storedImageLoaded, setStoredImageLoaded] = useState(false);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const [isSwiping, setIsSwiping] = useState(false);
  const swipeStartRef = useRef(null);
  const swipeOffsetRef = useRef(0);
  const suppressClickRef = useRef(false);
  const longPressTimerRef = useRef(null);
  const longPressStartRef = useRef(null);
  const longPressTriggeredRef = useRef(false);
  const isPatient = message.role === "user";
  const customerMutation = String(message.whatsapp_customer_mutation || "");
  const isCustomerDeleted = isPatient && customerMutation === "revoke";
  const isCustomerEditNotice = isPatient &&
    (customerMutation === "unavailable_edit" || customerMutation === "edit_unavailable");
  const isNonActionableMutation = isCustomerDeleted || isCustomerEditNotice;
  const readOnlyReplyButtons = !isPatient &&
    message.whatsapp_interactive?.type === "button" &&
    Array.isArray(message.whatsapp_interactive?.buttons) &&
    message.whatsapp_interactive.buttons.length >= 1 &&
    message.whatsapp_interactive.buttons.length <= 3 &&
    message.whatsapp_interactive.buttons.every((option) =>
      typeof option?.id === "string" && option.id.length > 0 && option.id.length <= 256 &&
      typeof option?.title === "string" && option.title.length > 0 && option.title.length <= 20)
      ? message.whatsapp_interactive.buttons : [];
  const sentByStaff = !isPatient && !!message.sent_by_username;
  // Secondary AI images store delivery bookkeeping in whatsapp_template,
  // but they are regular WhatsApp image sends, not approved Meta templates.
  const templateMetadata = message.whatsapp_template;
  const isWhatsAppTemplate =
    typeof templateMetadata?.name === "string" && templateMetadata.name.trim().length > 0 &&
    typeof templateMetadata?.language === "string" && templateMetadata.language.trim().length > 0;
  const senderLabel = message.is_automated_follow_up
    ? "Automated follow-up"
    : sentByStaff
    ? message.sent_by_username
    : "AI";
  const mediaMimeType = String(message.media_mime_type || "").toLowerCase();
  const isAudio = mediaMimeType.startsWith("audio/");
  const automatedVoiceTranscript = isAudio && message.is_automated_follow_up
    ? String(message.content || "").match(/^🎤 \[Automated voice note, (?:zh|en|ms); transcript\]\s*([\s\S]*)$/u)?.[1] || ""
    : "";
  const isVideo = mediaMimeType.startsWith("video/");
  const isImage = !isCustomerDeleted && (mediaMimeType.startsWith("image/") || (!mediaMimeType && !!message.media_url));
  const isDocument = Boolean(
    (message.has_media_attachment ||
      message.media_base64 ||
      message.previewUrl ||
      message.media_filename ||
      message._optimistic) &&
    !isAudio &&
    !isVideo &&
    !isImage
  );
  const isSticker =
    String(message.media_mime_type || "").toLowerCase() === "image/webp" &&
    /(?:sent a sticker|forwarded sticker|sticker sent from)/i.test(
      String(message.content || "")
    );
  const deliveryFailed = !isPatient && message.delivery_status === "failed";
  const deliveryUnconfirmed = !isPatient && message.delivery_status === "unknown";
  const deliveryQueued = !isPatient && message.delivery_status === "queued";
  const deliveryCancelled = !isPatient && message.delivery_status === "cancelled";
  const deliveryNeedsAction = deliveryFailed || deliveryUnconfirmed || deliveryQueued || deliveryCancelled;
  const policyFailureExplanationText = policyFailureExplanation(message, channel);
  const storedMediaSrc = message.media_base64
    ? `data:${message.media_mime_type || "application/octet-stream"};base64,${message.media_base64}`
    : message.has_media_attachment
    ? api.messageMediaUrl(contactId, message.id)
    : null;
  const permanentImageSrc =
    message.media_url || (isImage ? storedMediaSrc : null);
  const imageSrc =
    isImage && message.previewUrl && !storedImageLoaded
      ? message.previewUrl
      : permanentImageSrc || (isImage ? message.previewUrl : null);
  const videoSrc = isVideo
    ? (message._uploading ? message.previewUrl : (storedMediaSrc || message.previewUrl))
    : null;
  useEffect(() => () => {
    if (message.previewUrl && !message._optimistic) URL.revokeObjectURL(message.previewUrl);
  }, [message.previewUrl, message._optimistic]);
  const hasImage = !!imageSrc;
  const reactionEmojis = Array.isArray(message.reactions)
    ? message.reactions
        .map((reaction) => reaction?.emoji)
        .filter((emoji) => typeof emoji === "string" && emoji.length > 0)
    : [];
  const quoteDeliveryConfirmed =
    isPatient ||
    !["failed", "unknown"].includes(
      String(message.delivery_status || "").toLowerCase()
    );
  const canQuote = Boolean(
    !isNonActionableMutation && canReply &&
    message.whatsapp_message_id &&
    !message._optimistic &&
    quoteDeliveryConfirmed
  );
  const canCopy = !isNonActionableMutation && Boolean(String(message.content || "").trim());
  const showActions = !isNonActionableMutation &&
    (canQuote || canForward || canCopy || offerReply || offerForward);
  const replyPreview = message.reply_preview || null;

  useEffect(() => () => {
    if (longPressTimerRef.current != null) {
      window.clearTimeout(longPressTimerRef.current);
    }
  }, []);

  // Keep the context menu aligned with the selected bubble while images
  // load, window dimensions change or the chat is scrolled. No polling.
  useLayoutEffect(() => {
    if (!menuOpen || !window.matchMedia("(max-width: 639px)").matches) return undefined;
    let frame = null;
    function updatePosition() {
      const bubble = messageBubbleRef.current?.getBoundingClientRect();
      const menu = mobileActionsRef.current?.getBoundingClientRect();
      if (!bubble || !menu) return;
      const viewport = window.visualViewport;
      const viewTop = viewport?.offsetTop || 0;
      const visibleHeight = viewport?.height || window.innerHeight;
      const viewBottom = viewTop + visibleHeight;
      // Closing a floating menu after its message scrolls off-screen
      // avoids leaving an action sheet attached to the wrong chat.
      if (bubble.bottom < viewTop || bubble.top > viewBottom) {
        setMenuOpen(false);
        return;
      }
      const minTop = viewTop + 12;
      const maxTop = Math.max(minTop, viewBottom - menu.height - 12);
      const maxLeft = Math.max(12, window.innerWidth - menu.width - 12);
      const left = Math.min(maxLeft, Math.max(12,
        isPatient ? bubble.left : bubble.right - menu.width
      ));
      const below = bubble.bottom + 8;
      const above = bubble.top - menu.height - 8;
      const preferredTop = below + menu.height <= viewBottom - 12
        ? below
        : above >= minTop
        ? above
        : bubble.top - menu.height / 2;
      const top = Math.min(maxTop, Math.max(minTop, preferredTop));
      // A small inset keeps the spotlight edge off the message itself.
      const bubbleRect = {
        left: Math.max(0, bubble.left - 4),
        top: Math.max(0, bubble.top - 4),
        right: Math.min(window.innerWidth, bubble.right + 4),
        bottom: Math.min(window.innerHeight, bubble.bottom + 4),
      };
      setMenuPosition((previous) =>
        previous?.left === left && previous?.top === top ? previous : { left, top });
      setSelectedBubbleRect((previous) =>
        previous?.left === bubbleRect.left && previous?.top === bubbleRect.top &&
        previous?.right === bubbleRect.right && previous?.bottom === bubbleRect.bottom
          ? previous : bubbleRect);
    }
    function schedulePosition() {
      if (frame != null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        updatePosition();
      });
    }
    updatePosition();
    const observer = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(schedulePosition) : null;
    if (messageBubbleRef.current) observer?.observe(messageBubbleRef.current);
    if (mobileActionsRef.current) observer?.observe(mobileActionsRef.current);
    // Safari may delay a ResizeObserver notification for inline bubble
    // changes and media loading. Attribute / child changes are a separate,
    // event-driven signal, not a polling loop.
    const mutationObserver = typeof MutationObserver !== "undefined"
      ? new MutationObserver(schedulePosition) : null;
    if (messageBubbleRef.current) {
      mutationObserver?.observe(messageBubbleRef.current, {
        attributes: true,
        attributeFilter: ["style", "class", "src", "width", "height"],
        childList: true,
        subtree: true,
      });
    }
    window.addEventListener("resize", schedulePosition);
    window.addEventListener("scroll", schedulePosition, true);
    window.visualViewport?.addEventListener("resize", schedulePosition);
    window.visualViewport?.addEventListener("scroll", schedulePosition);
    return () => {
      if (frame != null) window.cancelAnimationFrame(frame);
      observer?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener("resize", schedulePosition);
      window.removeEventListener("scroll", schedulePosition, true);
      window.visualViewport?.removeEventListener("resize", schedulePosition);
      window.visualViewport?.removeEventListener("scroll", schedulePosition);
    };
  }, [menuOpen, isPatient, canQuote, canForward, canCopy, offerReply, offerForward, replyUnavailableReason]);

  useEffect(() => {
    if (!menuOpen) {
      setMenuPosition(null);
      setSelectedBubbleRect(null);
      return undefined;
    }

    function focusFirstAction() {
      const actions = [...(mobileActionsRef.current?.querySelectorAll('[role="menuitem"]:not(:disabled)') || [])];
      actions[0]?.focus({ preventScroll: true });
    }
    const focusFrame = window.requestAnimationFrame(() => {
      if (window.matchMedia("(max-width: 639px)").matches) focusFirstAction();
    });
    function handleKeyDown(event) {
      if (event.key === "Escape") {
        setMenuOpen(false);
        messageActionsButtonRef.current?.focus({ preventScroll: true });
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const actions = [...(mobileActionsRef.current?.querySelectorAll('[role="menuitem"]:not(:disabled)') || [])];
      if (!actions.length) return;
      event.preventDefault();
      const current = actions.indexOf(document.activeElement);
      const next = event.key === "Home" ? 0
        : event.key === "End" ? actions.length - 1
        : event.key === "ArrowDown" ? (current + 1) % actions.length
        : (current < 0 ? actions.length - 1 : (current - 1 + actions.length) % actions.length);
      actions[next]?.focus({ preventScroll: true });
    }
    document.addEventListener("keydown", handleKeyDown);

    const isMobile = window.matchMedia("(max-width: 639px)").matches;
    const previousOverflow = document.body.style.overflow;
    if (isMobile) document.body.style.overflow = "hidden";

    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener("keydown", handleKeyDown);
      if (isMobile) document.body.style.overflow = previousOverflow;
    };
  }, [menuOpen]);

  function closeAndReply() {
    setMenuOpen(false);
    onReply?.(message);
  }

  function closeAndForward() {
    setMenuOpen(false);
    onForward?.(message);
  }

  function closeAndCopy() {
    setMenuOpen(false);
    onCopy?.(message);
  }

  function clearLongPress() {
    if (longPressTimerRef.current != null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressStartRef.current = null;
  }

  // A held message opens the same actions as the overflow button.
  // This is presentation-only: reply and forward still use the existing
  // policy-checked handlers, and unsupported actions are never offered.
  function handleBubbleTouchStart(event) {
    longPressTriggeredRef.current = false;
    handleSwipeStart(event);
    if (!showActions || event.touches?.length !== 1) return;
    // A held attachment or image opens message actions, while a short tap
    // still opens the document or photo. Do not intercept native playback,
    // seeking, inputs, or control buttons.
    if (event.target?.closest?.("button, audio, video, input, textarea, summary")) return;
    const touch = event.touches[0];
    clearLongPress();
    longPressStartRef.current = { x: touch.clientX, y: touch.clientY };
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      if (!longPressStartRef.current || swipeOffsetRef.current > 0) return;
      longPressTriggeredRef.current = true;
      suppressClickRef.current = true;
      setMenuOpen(true);
      resetSwipe();
      longPressStartRef.current = null;
      window.setTimeout(() => { suppressClickRef.current = false; }, 650);
    }, 450);
  }

  function handleBubbleTouchMove(event) {
    const start = longPressStartRef.current;
    const touch = event.touches?.[0];
    if (start && touch &&
        (Math.abs(touch.clientX - start.x) > 16 ||
          Math.abs(touch.clientY - start.y) > 16)) {
      clearLongPress();
    }
    if (!longPressTriggeredRef.current) handleSwipeMove(event);
  }

  function handleBubbleTouchEnd() {
    clearLongPress();
    if (longPressTriggeredRef.current) {
      longPressTriggeredRef.current = false;
      resetSwipe();
      return;
    }
    finishSwipe();
  }

  function handleBubbleTouchCancel() {
    clearLongPress();
    longPressTriggeredRef.current = false;
    cancelSwipe();
  }

  function handleBubbleContextMenu(event) {
    if (!showActions || event.target?.closest?.("button, audio, video, input, textarea, summary")) return;
    event.preventDefault();
    clearLongPress();
    resetSwipe();
    setMenuOpen(true);
  }

  function handleSwipeStart(event) {
    if (!canQuote || event.touches?.length !== 1) return;
    if (event.target?.closest?.("button, audio, video, input, textarea, a")) return;
    const touch = event.touches[0];
    swipeStartRef.current = { x: touch.clientX, y: touch.clientY };
    swipeOffsetRef.current = 0;
    setIsSwiping(true);
  }

  function handleSwipeMove(event) {
    const start = swipeStartRef.current;
    const touch = event.touches?.[0];
    if (!start || !touch) return;

    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (dx <= 0 || Math.abs(dx) <= Math.abs(dy) * 1.15) {
      if (swipeOffsetRef.current !== 0) {
        swipeOffsetRef.current = 0;
        setSwipeOffset(0);
      }
      return;
    }

    const nextOffset = Math.min(64, Math.max(0, dx * 0.72));
    swipeOffsetRef.current = nextOffset;
    setSwipeOffset(nextOffset);
  }

  function resetSwipe() {
    swipeStartRef.current = null;
    swipeOffsetRef.current = 0;
    setSwipeOffset(0);
    setIsSwiping(false);
  }

  function finishSwipe() {
    if (!swipeStartRef.current) return;
    const shouldReply = swipeOffsetRef.current >= 44;
    resetSwipe();
    if (shouldReply) {
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 500);
      onReply?.(message);
    }
  }

  function cancelSwipe() {
    resetSwipe();
  }

  function handleClickCapture(event) {
    // React events from portalled menus still bubble through this component.
    // Never swallow a menu action after a long press.
    if (event.target?.closest?.('[role="menu"], [aria-label="Close message actions"]')) return;
    if (!suppressClickRef.current) return;
    suppressClickRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div className={`relative flex ${isPatient ? "justify-start" : "justify-end"} ${reactionEmojis.length ? "mb-2" : ""}`}>
      {canQuote && (
        <div
          className={`pointer-events-none absolute left-1 top-1/2 z-0 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-[var(--color-primary-light)] text-lg font-bold text-[var(--color-primary)] transition-opacity sm:hidden ${swipeOffset > 12 ? "opacity-100" : "opacity-0"}`}
          style={{ transform: `translateY(-50%) scale(${Math.min(1, 0.75 + swipeOffset / 160)})` }}
          aria-hidden="true"
        >
          <ReplyIcon className="h-5 w-5" />
        </div>
      )}

      <div
        ref={messageBubbleRef}
        className={`wa-message-bubble group relative z-10 max-w-[88%] touch-pan-y rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed shadow-sm transition-transform ${isSwiping ? "duration-0" : "duration-150"} sm:max-w-[78%] sm:px-4 xl:max-w-[68%] ${isPatient ? "bubble-in rounded-bl-md border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)]" : "bubble-out rounded-br-md bg-[var(--color-primary)] text-white shadow-[0_2px_8px_rgba(47,111,98,0.14)]"} ${message._optimistic ? "opacity-70" : ""} ${deliveryNeedsAction ? "ring-2 ring-[var(--color-danger)]/80 ring-offset-2" : ""}`}
        style={{ transform: swipeOffset ? `translateX(${swipeOffset}px)` : undefined }}
        onTouchStart={handleBubbleTouchStart}
        onTouchMove={handleBubbleTouchMove}
        onTouchEnd={handleBubbleTouchEnd}
        onTouchCancel={handleBubbleTouchCancel}
        onContextMenu={handleBubbleContextMenu}
        onClickCapture={handleClickCapture}
      >
        {showActions && (
          <div className="absolute -right-1 -top-1 z-20 sm:right-1.5 sm:top-1.5">
            <button
              ref={messageActionsButtonRef}
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              className={`flex h-11 w-11 touch-manipulation items-center justify-center rounded-full text-xl leading-none transition sm:h-7 sm:w-7 sm:text-lg ${isPatient ? "text-[var(--color-text-muted)] active:bg-[var(--color-bg)] hover:bg-[var(--color-bg)]" : "text-white/80 active:bg-white/15 hover:bg-white/15"} ${menuOpen ? "opacity-100" : "opacity-100 sm:opacity-0 sm:group-hover:opacity-100"}`}
              aria-label="Message actions"
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              title="Message actions"
            >
              ⋮
            </button>
            {menuOpen && (
              <div className="absolute right-0 top-8 z-30 hidden min-w-36 rounded-xl border border-[var(--color-border)] bg-white p-1.5 text-[var(--color-text)] shadow-lg sm:block" role="menu">
                {offerReply && <button type="button" role="menuitem" disabled={!canQuote} title={!canQuote ? replyUnavailableReason : undefined} onClick={closeAndReply} className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium hover:bg-[var(--color-bg)] disabled:cursor-not-allowed disabled:opacity-45"><ReplyIcon className="h-[18px] w-[18px] shrink-0" />Reply{!canQuote ? " (unavailable)" : ""}</button>}
                {offerForward && <button type="button" role="menuitem" disabled={!canForward} title={!canForward ? "Business number suspended" : undefined} onClick={closeAndForward} className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium hover:bg-[var(--color-bg)] disabled:cursor-not-allowed disabled:opacity-45"><ForwardIcon className="h-[18px] w-[18px] shrink-0" />Forward{!canForward ? " (unavailable)" : ""}</button>}
                {canCopy && <button type="button" role="menuitem" onClick={closeAndCopy} className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium hover:bg-[var(--color-bg)]"><CopyIcon className="h-[18px] w-[18px] shrink-0" />Copy</button>}
              </div>
            )}
          </div>
        )}

        {!isPatient && <p className="mb-1 pr-9 text-[10px] font-semibold text-white/65 sm:pr-7">{senderLabel}</p>}
        {isPatient && showActions && <div className="h-5 sm:h-3" aria-hidden="true" />}
        {message.is_forwarded && (
          <p className={`mb-1 flex items-center gap-1 text-[10px] italic ${isPatient ? "text-[var(--color-text-muted)]" : "text-white/65"}`}><ForwardIcon className="h-3 w-3 shrink-0" />Forwarded</p>
        )}
        {isWhatsAppTemplate && (
          <p className="mb-1.5 inline-flex rounded-full bg-white/15 px-2 py-0.5 text-[9px] font-semibold text-white/80">
            Template · {message.whatsapp_template.name}
          </p>
        )}
        {message.reply_to_provider_message_id && (
          <div className={`mb-2 overflow-hidden rounded-lg border-l-[3px] px-2.5 py-2 ${isPatient ? "border-[var(--color-primary)] bg-[var(--color-bg)]" : "border-white/70 bg-white/12"}`}>
            <p className={`text-[10px] font-semibold ${isPatient ? "text-[var(--color-primary)]" : "text-white/80"}`}>
              {replyPreview?.role === "user" ? "Customer" : (replyPreview?.sent_by_username || (replyPreview ? "AI" : "Original message"))}
            </p>
            <p className={`mt-0.5 truncate text-[11px] ${isPatient ? "text-[var(--color-text-muted)]" : "text-white/75"}`}>
              {replyPreviewText(replyPreview)}
            </p>
          </div>
        )}
        {isAudio && storedMediaSrc ? (
          <audio controls preload="none" src={storedMediaSrc} className="mb-1.5 max-w-full" style={{ height: "36px" }} />
        ) : isVideo && videoSrc ? (
          <OnDemandInboxVideo
            key={`${contactId}-${message.id}`}
            src={videoSrc}
            uploading={Boolean(message._uploading)}
          />
        ) : isDocument ? (
          <a
            href={storedMediaSrc || undefined}
            target={storedMediaSrc ? "_blank" : undefined}
            rel={storedMediaSrc ? "noreferrer" : undefined}
            className={`mb-1.5 flex items-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-semibold ${isPatient ? "border-[var(--color-border)] bg-white text-[var(--color-text)]" : "border-white/25 bg-white/10 text-white"}`}
            onClick={(event) => { if (!storedMediaSrc) event.preventDefault(); }}
          >
            <span aria-hidden="true">📄</span>
            <span className="min-w-0 flex-1 truncate">{message.media_filename || "Open document"}</span>
            {message._uploading && <Spinner className="h-3.5 w-3.5" />}
          </a>
        ) : (
          hasImage && (
            <div className="relative mb-1.5">
              <img
                src={imageSrc}
                alt={isSticker ? "Customer sticker" : (message.content || "Sent image")}
                onClick={() => !message._uploading && onImageClick?.(imageSrc)}
                className={`${isSticker ? "max-h-36 max-w-[9rem] object-contain" : "max-h-64 max-w-full rounded-lg object-cover"} ${message._uploading ? "" : "cursor-zoom-in"}`}
              />
              {message.previewUrl && permanentImageSrc && !storedImageLoaded && (
                <img src={permanentImageSrc} alt="" className="hidden" onLoad={() => {
                  setStoredImageLoaded(true);
                  console.info("[Inbox image display]", { requestId: message._requestId, responseToImageLoadMs: Math.round(performance.now() - (message._responseAt || performance.now())) });
                }} onError={() => console.info("[Inbox image display]", { requestId: message._requestId, imageLoadFailed: true })} />
              )}
              {message._uploading && <div className="absolute inset-0 flex items-center justify-center rounded-lg bg-black/30"><Spinner className="h-6 w-6 text-white" /></div>}
            </div>
          )
        )}
        {automatedVoiceTranscript ? (
          <details className="mt-1.5 max-w-full text-xs">
            <summary className="cursor-pointer font-semibold">Voice note · view transcript (staff only)</summary>
            <p className="mt-1 whitespace-pre-wrap break-words opacity-85">{automatedVoiceTranscript}</p>
          </details>
        ) : message.content && (!isSticker || !hasImage) && (
          <p className="whitespace-pre-wrap break-words">{message.content}</p>
        )}
        {readOnlyReplyButtons.length > 0 && (
          <div className="mt-2" role="group" aria-label="WhatsApp reply options sent">
            <p className="mb-1 text-[10px] font-medium text-white/70">Reply options sent</p>
            <div className="flex flex-col gap-1.5">
              {readOnlyReplyButtons.map((option) => (
                <div
                  key={option.id}
                  className="select-none rounded-lg border border-white/35 bg-white/10 px-3 py-2 text-center text-xs font-semibold text-white"
                  title="Shown on the customer's WhatsApp. Read-only in Inbox."
                >
                  {option.title}
                </div>
              ))}
            </div>
          </div>
        )}
        <div className={`mt-1.5 flex items-center gap-1.5 text-[10px] ${isPatient ? "text-[var(--color-text-muted)]" : "justify-end text-white/70"}`}>
          {message._optimistic && <Spinner className="h-2.5 w-2.5" />}
          <span>{formatMessageTime(message.created_at)}</span>
          {isPatient && customerMutation === "edit" && <span aria-label="Edited message">· Edited</span>}
          {isPatient && customerMutation === "edit_unavailable" && <span>· Edited, text unavailable</span>}
          {isPatient && customerMutation === "unavailable_edit" && <span>· Edit notice</span>}
          {!isPatient && !message._optimistic && !deliveryNeedsAction && (
            <DeliveryIndicator status={message.delivery_status} />
          )}
        </div>
        {reactionEmojis.length > 0 && (
          <div
            className={`absolute -bottom-3 ${isPatient ? "left-3" : "right-3"} inline-flex min-h-6 items-center gap-0.5 rounded-full border border-[var(--color-border)] bg-white px-1.5 py-0.5 text-sm leading-none shadow-sm`}
            title="Customer reaction"
            aria-label={`Customer reacted ${reactionEmojis.join(" ")}`}
          >
            {reactionEmojis.map((emoji, index) => (
              <span key={`${emoji}-${index}`} aria-hidden="true">{emoji}</span>
            ))}
          </div>
        )}
        {deliveryNeedsAction && (
          <div className={`mt-2 rounded-lg bg-white px-2.5 py-2 ${deliveryQueued || deliveryCancelled ? "!text-slate-700" : "!text-red-700"}`}>
            <div className="flex items-center justify-between gap-3">
              <span className="text-[10px] font-semibold">
                {deliveryQueued ? "Queued · not sent yet" : deliveryCancelled ? "Not sent" : deliveryUnconfirmed ? "Delivery unconfirmed" : "Not delivered"}
              </span>
              {!policyFailureExplanationText && !isSecondaryWhatsApp && !deliveryQueued && !deliveryCancelled && (
                <button
                  type="button"
                  data-dashy-priority="true"
                  onClick={() => message.whatsapp_template ? onOpenWhatsAppTemplates?.(message) : onRetry?.(message.id)}
                  disabled={message._retrying}
                  className="inline-flex min-h-10 touch-manipulation items-center gap-1 rounded-md border border-[var(--color-danger)]/30 px-3 py-1 text-[10px] font-semibold transition-colors active:bg-[var(--color-danger-light)] hover:bg-[var(--color-danger-light)] disabled:opacity-60"
                >
                  {message._retrying && <Spinner className="h-2.5 w-2.5" />}
                  {message.whatsapp_template ? "Review & send new template" : message._retrying ? "Retrying…" : "Retry"}
                </button>
              )}
            </div>
            {isSecondaryWhatsApp && !deliveryQueued && !deliveryCancelled && (
              <p className="mt-1 text-[10px] leading-snug opacity-80">
                Secondary WhatsApp retry is disabled to prevent duplicate Meta sends and charges. Verify delivery and billing before composing a new message.
              </p>
            )}
            {message.whatsapp_template && !policyFailureExplanationText && !deliveryQueued && !deliveryCancelled && (
              <p className="mt-1 text-[10px] leading-snug opacity-80">
                A previous send may have reached the customer or incurred a charge. Check delivery before reviewing another template.
              </p>
            )}
            {message.delivery_error && (
              <p
                className="mt-1 text-[10px] leading-snug opacity-80"
                title={displayDeliveryError(message.delivery_error, message.media_mime_type)}
              >
                {displayDeliveryError(message.delivery_error)}
              </p>
            )}
            {policyFailureExplanationText && (
              <p className="mt-1 text-[10px] font-medium leading-snug">
                Cannot retry: {policyFailureExplanationText}
              </p>
            )}
          </div>
        )}
      </div>

      {menuOpen && showActions && createPortal(
        <>
          <button
            type="button"
            className="fixed inset-0 bg-black/35 sm:hidden"
            style={{
              zIndex: 3000,
              // Cut a spotlight around the original bubble instead of
              // dimming it with the rest of the conversation. No DOM clones,
              // duplicate media downloads or duplicate message controls.
              clipPath: selectedBubbleRect
                ? `polygon(evenodd, 0px 0px, 100% 0px, 100% 100%, 0px 100%, 0px 0px, ${selectedBubbleRect.left}px ${selectedBubbleRect.top}px, ${selectedBubbleRect.left}px ${selectedBubbleRect.bottom}px, ${selectedBubbleRect.right}px ${selectedBubbleRect.bottom}px, ${selectedBubbleRect.right}px ${selectedBubbleRect.top}px, ${selectedBubbleRect.left}px ${selectedBubbleRect.top}px)`
                : undefined,
            }}
            onClick={() => setMenuOpen(false)}
            aria-label="Close message actions"
          />
          {selectedBubbleRect && (
            <div
              data-selected-message-spotlight="true"
              aria-hidden="true"
              className="pointer-events-none fixed rounded-xl border-2 border-white/80 shadow-[0_0_0_1px_rgba(0,128,105,0.18)] sm:hidden"
              style={{
                zIndex: 3001,
                left: selectedBubbleRect.left,
                top: selectedBubbleRect.top,
                width: selectedBubbleRect.right - selectedBubbleRect.left,
                height: selectedBubbleRect.bottom - selectedBubbleRect.top,
              }}
            />
          )}
          <div
            ref={mobileActionsRef}
            className="fixed w-[min(17rem,calc(100vw-24px))] max-h-[min(70dvh,24rem)] overflow-y-auto overscroll-contain rounded-[20px] border border-white/70 bg-white/95 p-1.5 text-[#1f292d] shadow-[0_16px_48px_rgba(0,0,0,0.25)] backdrop-blur-xl sm:hidden"
            role="menu"
            aria-label="Message options"
            data-menu-placement="anchored"
            style={{
              zIndex: 3001,
              top: menuPosition?.top ?? 0,
              left: menuPosition?.left ?? 0,
              visibility: menuPosition ? "visible" : "hidden",
              WebkitOverflowScrolling: "touch",
            }}
          >
            {offerReply && (
              <button type="button" role="menuitem" disabled={!canQuote} title={!canQuote ? replyUnavailableReason : undefined}
                onClick={closeAndReply} className="flex min-h-12 w-full touch-manipulation items-center gap-3 rounded-[14px] px-3 py-2 text-left text-[15px] font-medium hover:bg-[#f3f4f6] active:bg-[#e9edef] disabled:cursor-not-allowed disabled:opacity-50">
                <ReplyIcon className="h-6 w-6 shrink-0 text-[#344054]" />
                <span className="min-w-0"><span className="block">Reply</span>{!canQuote && <span className="block text-[11px] font-normal leading-snug text-[#667781]">{replyUnavailableReason}</span>}</span>
              </button>
            )}
            {offerForward && (
              <button type="button" role="menuitem" disabled={!canForward} title={!canForward ? "Business number suspended" : undefined}
                onClick={closeAndForward} className="flex min-h-12 w-full touch-manipulation items-center gap-3 rounded-[14px] px-3 py-2 text-left text-[15px] font-medium hover:bg-[#f3f4f6] active:bg-[#e9edef] disabled:cursor-not-allowed disabled:opacity-50">
                <ForwardIcon className="h-6 w-6 shrink-0 text-[#344054]" />Forward{!canForward ? " (unavailable)" : ""}
              </button>
            )}
            {canCopy && (
              <button type="button" role="menuitem" onClick={closeAndCopy} className="flex min-h-12 w-full touch-manipulation items-center gap-3 rounded-[14px] px-3 py-2 text-left text-[15px] font-medium hover:bg-[#f3f4f6] active:bg-[#e9edef]">
                <CopyIcon className="h-6 w-6 shrink-0 text-[#344054]" />Copy
              </button>
            )}
          </div>
        </>,
        document.body
      )}
    </div>
  );
}

function DeliveryStatusGlyph({ status }) {
  if (status === "pending") {
    return (
      <svg
        viewBox="0 0 12 12"
        className="h-3 w-3 shrink-0"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="6" cy="6" r="4.6" />
        <path d="M6 3.4V6l1.8 1.2" />
      </svg>
    );
  }

  if (status === "sent") {
    return (
      <svg
        viewBox="0 0 11 10"
        className="h-[11px] w-[12px] shrink-0 overflow-visible"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M1 5.2 3.5 7.6 9.5 1.7" />
      </svg>
    );
  }

  if (status === "delivered" || status === "read") {
    return (
      <svg
        viewBox="0 0 14 10"
        className="h-[11px] w-[15px] shrink-0 overflow-visible"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M1 5.2 3.4 7.6 8.8 2" />
        <path d="M5 5.2 7.4 7.6 12.8 2" />
      </svg>
    );
  }

  return null;
}

function DeliveryIndicator({ status }) {
  const indicators = {
    pending: { label: "Queued", className: "text-white/70" },
    sent: { label: "Sent", className: "text-white/70" },
    delivered: { label: "Delivered", className: "text-white/80" },
    read: { label: "Read", className: "text-sky-300" },
  };
  const indicator = indicators[status];
  if (!indicator) return null;

  return (
    <span
      className={`inline-flex h-4 min-w-4 items-center justify-center ${indicator.className}`}
      title={indicator.label}
      aria-label={indicator.label}
      data-delivery-status={status}
    >
      <DeliveryStatusGlyph status={status} />
    </span>
  );
}

function formatPhone(number) {
  if (!number) return "";
  const value = String(number);
  return value.startsWith("+") ? value : `+${value}`;
}

function contactMeta(contact) {
  const channel = contact?.channel || "whatsapp";
  if (channel === "whatsapp") return formatPhone(contact?.whatsapp_number);
  if (channel === "facebook") return "Facebook Messenger";
  if (channel === "instagram") return "Instagram";
  return channel;
}

function displayName(contact) {
  return contact.name || contact.whatsapp_profile_name || formatPhone(contact.whatsapp_number);
}

function formatDuration(seconds) {
  const safeSeconds = Math.max(0, Number(seconds) || 0);
  const minutes = Math.floor(safeSeconds / 60);
  const remainingSeconds = Math.floor(safeSeconds % 60);
  return `${minutes}:${remainingSeconds.toString().padStart(2, "0")}`;
}

function formatConversationTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    console.warn("Invalid date received:", value);
    return "";
  }
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function formatMessageTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    console.warn("Invalid date received:", value);
    return "";
  }
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
