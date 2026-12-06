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
  createTimer = createAdaptiveWorkerTimer, ...options}) {
  const contacts = new Set();
  let full = true, dueAt = Infinity;
  const timer = createTimer({...options, now, includeRunTrigger: true,
    run: async ({trigger}) => {
      const global = full || now() >= dueAt || trigger === "error_retry" || !contacts.size;
      const contactIds = global ? undefined : [...contacts];
      full = false;
      contacts.clear();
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
    delayForResult: () => full || contacts.size ? 0
      : Number.isFinite(dueAt) ? Math.max(0, dueAt - now()) : null,
  });
  return {
    start() { full = true; dueAt = Infinity; contacts.clear(); return timer.start(); },
    stop() { contacts.clear(); timer.stop(); },
    state: timer.state,
    wake(delayMs = 0) { full = true; return timer.wake(delayMs); },
    wakeContact(contactId) {
      const id = Number(contactId);
      if (!Number.isSafeInteger(id) || id <= 0) full = true;
      else contacts.add(id);
      return timer.wake(0);
    },
  };
}
module.exports = { createContactScopedWorker, normalizeContactIds };
