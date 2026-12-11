// Share identical in-flight Inbox refreshes while preserving a trailing refresh
// when a new event arrives. No timer, stale cache, or customer-message changes.
export function createSingleFlightInboxRefresh() {
  let inFlight = null;
  let queued = false;
  let latestRun = null;

  return function requestRefresh(run) {
    if (typeof run !== "function") throw new TypeError("Inbox refresh must be a function.");
    latestRun = run;
    if (inFlight) {
      queued = true;
      return inFlight;
    }

    // A new event while a request is in flight always gets one final fresh
    // snapshot. Any burst of events is folded into that final request.
    async function execute() {
      try {
        let result;
        do {
          queued = false;
          result = await latestRun(() => { queued = true; });
        } while (queued);
        return result;
      } finally {
        // Release even after a failed request; later events can always retry.
        inFlight = null;
      }
    }
    inFlight = execute();
    return inFlight;
  };
}

// Refresh a small, explicit batch via the existing permission-checked
// single-contact summary endpoint. Unknown, redacted, or large event bursts
// must keep a full snapshot, including reassignment and newly visible chats.
export function knownSummaryRefreshIds(ids, max = 3) {
  const values = ids instanceof Set ? [...ids] : Array.isArray(ids) ? ids : [];
  if (values.length < 1 || values.length > max) return null;
  const verified = values.map(Number);
  if (verified.some(id => !Number.isSafeInteger(id) || id < 1) ||
      new Set(verified).size !== verified.length) return null;
  return verified;
}

// Known contact or a uniquely matching current lead can use the existing
// permission-checked single-contact summary endpoint. Unknown/global events,
// missing leads and redacted restricted-staff SSE signals must reload the full
// Inbox list to preserve staff access and newly assigned contacts.
export function pipelineRefreshContactId(payload, conversations) {
  const directId = Number(payload?.contactId);
  if (Number.isSafeInteger(directId) && directId > 0) return directId;

  const leadId = Number(payload?.leadId);
  if (!Number.isSafeInteger(leadId) || leadId <= 0 || !Array.isArray(conversations)) {
    return null;
  }
  const matching = new Set();
  for (const row of conversations) {
    if (Number(row?.lead_id) !== leadId) continue;
    const id = Number(row?.contact_id);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    matching.add(id);
    if (matching.size > 1) return null;
  }
  return matching.size === 1 ? [...matching][0] : null;
}


// The initial Inbox snapshot must be taken after the first live connection
// opens, so events between the snapshot and subscription cannot be lost.
// If SSE is slow/unavailable, start an ordinary full read after a short grace
// period; a later first connection still reconciles the gap safely.
// Reconnects always refresh the full list to recheck staff permissions.
export function createInboxLiveStartup({
  loadInitial, refreshOnReconnect, graceMs = 450,
  schedule = setTimeout, cancel = clearTimeout,
} = {}) {
  if (typeof loadInitial !== "function" || typeof refreshOnReconnect !== "function" ||
      typeof schedule !== "function" || typeof cancel !== "function") {
    throw new TypeError("Inbox startup requires initial and reconnect refreshes.");
  }
  let firstOpenSeen = false;
  let initialRequested = false;
  let stopped = false;
  let fallbackTimer = schedule(() => {
    fallbackTimer = null;
    if (stopped || firstOpenSeen || initialRequested) return;
    initialRequested = true;
    loadInitial();
  }, graceMs);

  return {
    onOpen() {
      if (stopped) return;
      if (!firstOpenSeen) {
        firstOpenSeen = true;
        if (fallbackTimer != null) {
          cancel(fallbackTimer);
          fallbackTimer = null;
        }
        if (!initialRequested) {
          initialRequested = true;
          loadInitial();
          return;
        }
      }
      // After an offline fallback (or on any reconnect), the full refresh is
      // necessary: customer messages and staff permissions might have changed.
      refreshOnReconnect();
    },
    stop() {
      stopped = true;
      if (fallbackTimer != null) cancel(fallbackTimer);
      fallbackTimer = null;
    },
  };
}

// Only skip a message fetch when the live event fully updates a row already
// loaded in this thread. Summary/permission refreshes are never skipped.
export function inboxEventNeedsMessageRefresh(payload, selectedId, messages) {
  // The repository emits this exact marker only for read/name-only writes.
  // Still reload the permission-checked summary, but not the message thread.
  if (isInboxPresentationOnlyEvent(payload) &&
      Number(payload.contactId) === Number(selectedId)) return false;
  if (payload?.reason !== "delivery_status" || payload.message != null ||
      !Number.isSafeInteger(Number(payload.contactId)) || Number(payload.contactId) <= 0 ||
      Number(payload.contactId) !== Number(selectedId) ||
      !Number.isSafeInteger(Number(payload.messageId)) || Number(payload.messageId) <= 0 ||
      !["sent", "delivered", "read"].includes(payload.deliveryStatus) ||
      !Object.prototype.hasOwnProperty.call(payload, "deliveryError") ||
      !Object.prototype.hasOwnProperty.call(payload, "whatsappMessageId")) return true;
  return !Array.isArray(messages) || !messages.some(message =>
    Number(message.id) === Number(payload.messageId) && message.role !== "user");
}

// Timeout applies through response parsing, only to explicitly selected reads.
export const INBOX_READ_TIMEOUT_MS = 15000;
export async function withInboxReadTimeout(read, {
  timeoutMs = INBOX_READ_TIMEOUT_MS, schedule = setTimeout, cancel = clearTimeout,
} = {}) {
  const controller = new AbortController();
  const timer = schedule(() => controller.abort(), timeoutMs);
  try { return await read(controller.signal); }
  finally { cancel(timer); }
}

// Wait for all siblings before starting a fallback or trailing batch.
export async function settleInboxReads(reads) {
  const outcomes = await Promise.allSettled(reads);
  const rejected = outcomes.find(outcome => outcome.status === "rejected");
  if (rejected) throw rejected.reason;
  return outcomes.map(outcome => outcome.value);
}

export function isInboxPresentationOnlyEvent(payload) {
  return payload?.reason === "contact_state" && payload.inboxPresentationOnly === true &&
    payload.message == null && payload.messageId == null &&
    Number.isSafeInteger(Number(payload.contactId)) && Number(payload.contactId) > 0;
}
