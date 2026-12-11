"use strict";
const { createAdaptiveWorkerTimer } = require("./adaptiveWorkerTimer");

function normalizeContactIds(ids) {
  if (ids === undefined) return undefined;
  if (!Array.isArray(ids) || ids.some(id => !Number.isSafeInteger(Number(id)) || Number(id) <= 0)) {
    throw new TypeError("Contact scope must contain positive integer IDs");
  }
  return [...new Set(ids.map(Number))];
}

// One timer, with an independent deadline for the full sweep. A contact event
// may run earlier, but its result must never erase another contact's deadline.
function createContactScopedWorker({run, delayForResult, now = Date.now,
  createTimer = createAdaptiveWorkerTimer, contactWakeDelayMs = 0, ...options}) {
  if (!Number.isFinite(contactWakeDelayMs) || contactWakeDelayMs < 0) {
    throw new TypeError("Contact wake batching delay must be nonnegative");
  }
  const contacts = new Set();
  let full = true, dueAt = Infinity, contactWakeAt = Infinity;
  const timer = createTimer({...options, now, includeRunTrigger: true,
    run: async ({trigger}) => {
      const global = full || now() >= dueAt || trigger === "error_retry" || !contacts.size;
      const contactIds = global ? undefined : [...contacts];
      full = false;
      contacts.clear();
      contactWakeAt = Infinity;
      try {
        const result = await run({contactIds});
        const delay = delayForResult(result, now());
        const next = delay == null ? Infinity : now() + Math.max(0, delay);
        dueAt = global ? next : Math.min(dueAt, next);
        return result;
      } catch (error) {
        // A failed selection cannot prove that the consumed scope was handled.
        full = true;
        throw error;
      }
    },
    // Preserve the FIRST event's batching deadline even when more events
    // arrive during an in-flight read. An existing due/recovery timer wins
    // whenever it is earlier; sustained traffic cannot defer either deadline.
    delayForResult: () => {
      if (full) return 0;
      const nextAt = Math.min(dueAt, contactWakeAt);
      return Number.isFinite(nextAt) ? Math.max(0, nextAt - now()) : null;
    },
  });
  return {
    start() { full = true; dueAt = Infinity; contactWakeAt = Infinity; contacts.clear(); return timer.start(); },
    stop() { contacts.clear(); contactWakeAt = Infinity; timer.stop(); },
    state: timer.state,
    wake(delayMs = 0) { full = true; return timer.wake(delayMs); },
    wakeContact(contactId) {
      const id = Number(contactId);
      if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647 ||
          typeof contactId === "boolean" || Array.isArray(contactId)) {
        full = true;
        return timer.wake(0);
      }
      contacts.add(id);
      contactWakeAt = Math.min(contactWakeAt, now() + contactWakeDelayMs);
      return timer.wake(Math.max(0, contactWakeAt - now()));
    },
  };
}
module.exports = { createContactScopedWorker, normalizeContactIds };
