// A free-entry badge is a short-lived, display-only observation. Never poll
// for it: an unattended Inbox must not keep the database awake. Only opening
// the eligible chat, returning to a visible tab or explicitly checking can
// request a fresh observation. The template picker/send paths recheck policy.
export const FREE_WINDOW_PREVIEW_TTL_MS = 60_000;
const EXPLICIT_CHECK_MIN_INTERVAL_MS = 5_000;

export function createInboxFreeWindowCheck({
  read, publish, isVisible, now = Date.now,
  schedule = setTimeout, cancel = clearTimeout,
}) {
  let disposed = false;
  let inFlight = false;
  let lastStartedAt = null;
  let expiry = null;

  function clearPreview() {
    if (expiry !== null) cancel(expiry);
    expiry = null;
    publish(null);
  }

  async function refresh({ force = false } = {}) {
    const startedAt = now();
    const minInterval = force ? EXPLICIT_CHECK_MIN_INTERVAL_MS : FREE_WINDOW_PREVIEW_TTL_MS;
    if (disposed || !isVisible() || inFlight ||
        (lastStartedAt !== null && startedAt - lastStartedAt < minInterval)) return false;
    lastStartedAt = startedAt;
    inFlight = true;
    clearPreview();
    try {
      const result = await read();
      const expiresAt = startedAt + FREE_WINDOW_PREVIEW_TTL_MS;
      // Measured from request start, not response receipt. A stalled request
      // or hidden tab must never resurrect a stale green badge.
      if (disposed || !isVisible() || now() >= expiresAt) return false;
      if (result?.verified === true) {
        publish({ ...result, expiresAt });
        // This timer only removes the local badge. It cannot issue a read.
        expiry = schedule(clearPreview, expiresAt - now());
      }
      return true;
    } catch {
      // Unavailable/denied is not evidence of a free entry period. A later
      // explicit check can recover; there is deliberately no retry timer.
      return false;
    } finally {
      inFlight = false;
    }
  }

  return {
    refresh,
    dispose() {
      disposed = true;
      if (expiry !== null) cancel(expiry);
      expiry = null;
    },
  };
}
