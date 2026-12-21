// All state here is browser memory, except the opaque automatic-reload key.
// Never save customer text, selected media, auth tokens or draft contents.
export const PORTAL_VERSION_POLL_MS = 60_000;
export const PORTAL_RELOAD_IDLE_MS = 30_000;
export const PORTAL_VERSION_CHECK_MIN_MS = 10_000;
export const AUTO_RELOAD_KEY = "da-portal-last-auto-refresh";
const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validPortalVersion(value) {
  return value && typeof value.buildVersion === "string" && TOKEN.test(value.buildVersion) &&
    (value.refreshId === null || (typeof value.refreshId === "string" && TOKEN.test(value.refreshId)));
}

// A first successful same-build observation establishes the baseline. New
// tabs opened after a refresh request do not unnecessarily reload. Later
// generations always request a fresh page, even if the build is unchanged.
export function createPortalVersionObserver(localBuild) {
  let observed = false;
  let refreshId = null;
  let pending = null;
  return function observe(remote) {
    if (!validPortalVersion(remote)) return pending;
    if (remote.buildVersion !== localBuild) {
      pending = `build:${remote.buildVersion}`;
    } else if (observed && remote.refreshId !== null && remote.refreshId !== refreshId) {
      pending = `refresh:${remote.refreshId}`;
    }
    observed = true;
    refreshId = remote.refreshId;
    return pending;
  };
}

// If storage is unavailable, fail closed to a manual update. This also limits
// reload loops caused by a stale HTML cache or an interrupted deployment.
export function reserveAutomaticReload(storage, target) {
  try {
    const previous = JSON.parse(storage.getItem(AUTO_RELOAD_KEY) || "[]");
    const keys = Array.isArray(previous) ? previous.filter(key => typeof key === "string") : [];
    if (keys.includes(target)) return false;
    storage.setItem(AUTO_RELOAD_KEY, JSON.stringify([...keys.slice(-7), target]));
    return true;
  } catch {
    return false;
  }
}

// Explicitly registered Inbox views authorize reloads only when safe. Other
// pages do not opt into auto-reload because they may have unsaved forms.
export function createPortalReloadGuards() {
  const guards = new Map();
  let writes = 0;
  return {
    register(name, safe) {
      const key = Symbol(name);
      guards.set(key, { name, safe });
      return () => guards.delete(key);
    },
    beginWrite() {
      writes++;
      let finished = false;
      return () => {
        if (!finished) { finished = true; writes--; }
      };
    },
    safe({ requireInbox = false } = {}) {
      if (writes > 0) return false;
      const entries = [...guards.values()];
      if (requireInbox && (!entries.some(entry => entry.name === "inbox") ||
          !entries.some(entry => entry.name === "scheduled"))) return false;
      try { return entries.every(entry => entry.safe() === true); }
      catch { return false; }
    },
  };
}

export const portalReloadGuards = createPortalReloadGuards();

export function canAutomaticallyReload({ pathname, visible, idleMs, editing, dialogOpen, guards }) {
  return pathname.replace(/\/+$/, "") === "/inbox" && visible && idleMs >= PORTAL_RELOAD_IDLE_MS &&
    !editing && !dialogOpen && guards.safe({ requireInbox: true });
}
