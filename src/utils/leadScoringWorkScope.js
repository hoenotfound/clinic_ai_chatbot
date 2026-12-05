// Immediate message events can check only the changed contacts. Startup,
// configuration changes and durable retries still request an unrestricted run.
function createLeadScoringWorkScope() {
  let full = true;
  let required = false;
  const contacts = new Set();
  return {
    requestFull() { full = true; },
    requireRun() { required = true; },
    hasRequiredWork() { return full || required; },
    noteContact(contactId) {
      const id = Number(contactId);
      if (!Number.isSafeInteger(id) || id <= 0) {
        this.requestFull();
      } else {
        contacts.add(id);
      }
    },
    hasPending() { return full || contacts.size > 0; },
    take(limit = 5) {
      const contactIds = full || !contacts.size ? undefined : [...contacts].slice(0, limit);
      full = false;
      required = false;
      if (contactIds) contactIds.forEach(id => contacts.delete(id));
      // A global selector also has a batch limit. It cannot prove that every
      // recently changed contact was included, so retain those explicit wakes.
      return contactIds;
    },
  };
}

// Use the same batch handoff for message, inactivity and recovery work. A
// continuation retains its original scope rather than expanding to all leads.
function createLeadScoringBatchRun({ scope, run, wake, batchSize = 5, shouldDefer = () => false }) {
  return async (context = {}) => {
    // Keep all queued contacts intact when an existing inactivity deadline
    // can do this routine work without adding a separate database wake.
    // A timer can retain an earlier routine trigger when a required wake
    // arrives at the same deadline or during a run. Keep urgency on the work
    // itself so coalescing timer callbacks cannot postpone required work.
    if (!scope.hasRequiredWork() && shouldDefer(context)) return { deferred: true };
    const contactIds = scope.take(batchSize);
    const result = await run({ contactIds });
    if (result?.pausedUntil) {
      // Keep a global catch-up pending, but do not spin while paused.
      scope.requestFull();
      return result;
    }
    if (result?.hasMore === true) {
      if (contactIds === undefined) scope.requestFull();
      else contactIds.forEach(id => scope.noteContact(id));
    }
    if (scope.hasPending()) {
      scope.requireRun();
      wake();
    }
    return result;
  };
}

// Do not postpone an earlier inactivity check when another contact speaks.
// Track each contact's latest activity, but keep only one actual timer.
function createInactivityWakeScheduler({
  wake, now = Date.now, setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout,
}) {
  let timer = null;
  let dueAt = null;
  const deadlines = new Map();
  function arm() {
    if (!deadlines.size) return;
    const deadline = Math.min(...deadlines.values());
    dueAt = deadline;
    timer = setTimeoutImpl(() => {
      timer = null;
      dueAt = null;
      const expired = [];
      for (const [key, at] of deadlines) {
        if (at <= now()) { deadlines.delete(key); expired.push(key); }
      }
      arm();
      // Transfer every expired contact to the work queue before forgetting it.
      // The receiver drains batches and preserves any simultaneous global wake.
      if (expired.length) wake(expired);
    }, Math.max(0, deadline - now()));
    timer?.unref?.();
  }
  return {
    hasPending() { return deadlines.size > 0; },
    schedule(delayMs, key = "global") {
      if (!Number.isFinite(delayMs) || delayMs < 0) return false;
      const deadline = now() + delayMs;
      deadlines.set(key, deadline);
      if (timer === null || deadline < dueAt) {
        if (timer !== null) clearTimeoutImpl(timer);
        arm();
      }
      return true;
    },
    clear() {
      if (timer !== null) clearTimeoutImpl(timer);
      timer = null;
      dueAt = null;
      deadlines.clear();
    },
  };
}

module.exports = { createLeadScoringWorkScope, createLeadScoringBatchRun, createInactivityWakeScheduler };
