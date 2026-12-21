import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import {
  PORTAL_VERSION_POLL_MS, PORTAL_VERSION_CHECK_MIN_MS,
  createPortalVersionObserver, reserveAutomaticReload,
  portalReloadGuards, canAutomaticallyReload,
} from "../utils/portalRefreshPolicy.js";

const BUILD = import.meta.env.VITE_PORTAL_BUILD_VERSION;
const EDITABLE = 'input:not([type="button"]):not([type="submit"]), textarea, select, [contenteditable="true"]';
const DIALOG = '[role="dialog"], [aria-modal="true"], dialog[open]';
const isInbox = pathname => pathname.replace(/\/+$/, "") === "/inbox";
const hasUnfinishedWork = pathname => !portalReloadGuards.safe({ requireInbox: isInbox(pathname) }) || Boolean(document.querySelector(DIALOG));

export default function PortalRefreshMonitor() {
  const { username } = useAuth();
  const { pathname } = useLocation();
  const [pending, setPending] = useState(null);
  const [blocked, setBlocked] = useState(false);
  const lastInteraction = useRef(Date.now());
  const attempted = useRef(null);

  useEffect(() => {
    if (!username || !BUILD || !import.meta.env.PROD) return undefined;
    let stopped = false;
    let current = null;
    let lastCheckAt = -Infinity;
    const observe = createPortalVersionObserver(BUILD);
    setPending(null);
    lastInteraction.current = Date.now();

    const interact = () => { lastInteraction.current = Date.now(); };
    async function check() {
      if (stopped || current || document.visibilityState !== "visible" ||
          Date.now() - lastCheckAt < PORTAL_VERSION_CHECK_MIN_MS) return;
      lastCheckAt = Date.now();
      const controller = new AbortController();
      current = controller;
      const timeout = setTimeout(() => controller.abort(), 10_000);
      try {
        // Deliberately omit cookies. This endpoint has no Neon/auth lookup.
        const response = await fetch("/api/portal-version", {
          cache: "no-store", credentials: "omit", signal: controller.signal,
        });
        if (!response.ok) return;
        const target = observe(await response.json());
        if (!stopped && target) setPending(target);
      } catch {
        // Offline, rolling deployment, or old server: keep the current app.
      } finally {
        clearTimeout(timeout);
        if (current === controller) current = null;
      }
    }
    function onReturn() {
      interact();
      void check();
    }
    const activityEvents = ["pointerdown", "keydown", "input", "wheel", "touchstart"];
    for (const event of activityEvents) window.addEventListener(event, interact, { capture: true, passive: true });
    window.addEventListener("focus", onReturn);
    window.addEventListener("pageshow", onReturn);
    window.addEventListener("online", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    const timer = setInterval(check, PORTAL_VERSION_POLL_MS);
    void check();
    return () => {
      stopped = true;
      current?.abort();
      clearInterval(timer);
      for (const event of activityEvents) window.removeEventListener(event, interact, true);
      window.removeEventListener("focus", onReturn);
      window.removeEventListener("pageshow", onReturn);
      window.removeEventListener("online", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [username]);

  useEffect(() => {
    if (!pending || !username) return undefined;
    function considerReload() {
      setBlocked(hasUnfinishedWork(pathname));
      if (attempted.current === pending || !canAutomaticallyReload({
        pathname, visible: document.visibilityState === "visible",
        idleMs: Date.now() - lastInteraction.current,
        editing: Boolean(document.activeElement?.matches?.(EDITABLE)),
        dialogOpen: Boolean(document.querySelector(DIALOG)), guards: portalReloadGuards,
      })) return;
      attempted.current = pending;
      // Accessing sessionStorage itself can throw in restricted browsers.
      try {
        if (reserveAutomaticReload(window.sessionStorage, pending)) window.location.reload();
      } catch { /* Manual refresh remains available. */ }
    }
    // Local-only safety checks, not HTTP or database polling.
    const timer = setInterval(considerReload, 2_000);
    considerReload();
    return () => clearInterval(timer);
  }, [pending, username, pathname]);

  function refreshNow() {
    // Re-read current guards at click time, not from stale button state.
    if (hasUnfinishedWork(pathname)) { setBlocked(true); return; }
    if (!isInbox(pathname) && !window.confirm("Refresh this page? Save any unsaved changes first.")) return;
    window.location.reload();
  }

  if (!pending || !username) return null;
  return (
    <div role="status" className="fixed top-3 left-3 right-3 z-[40] flex max-w-xl flex-wrap items-center gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-sm shadow-lg sm:left-auto sm:right-4">
      <div className="min-w-0 flex-1">
        <p className="font-semibold">Dashboard refresh requested</p>
        <p className="text-xs text-[var(--color-text-muted)]">
          {blocked ? "Finish or discard your draft, media or current action before refreshing."
            : isInbox(pathname) ? "This Inbox will refresh when idle. You can also refresh now."
              : "Save your changes, then refresh when ready."}
        </p>
      </div>
      <button type="button" onClick={refreshNow} disabled={blocked} className="rounded-lg bg-[var(--color-primary)] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">Refresh now</button>
    </div>
  );
}
