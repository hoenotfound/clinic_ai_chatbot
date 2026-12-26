"use strict";

const { createHmac, randomBytes } = require("node:crypto");
const { extractSecurityClientIdentity } = require("../utils/proxyTrust");
const { coarseHttpRoute } = require("../utils/outboundPayloadDiagnostics");

const WINDOW_MS = 5 * 60 * 1000;
const ALERT_COOLDOWN_MS = 15 * 60 * 1000;
const MAX_SOURCES = 64;
const THRESHOLDS = Object.freeze({ misses: 100, limited: 40, login: 15, webhook: 20, apiDenied: 40, probes: 20 });
const WEBHOOK_CATEGORIES = new Set(["webhook", "meta_webhook", "whatsapp_ingress"]);

// The input is never included in a log or alert. Only fixed categories leave
// this classifier; do not add user-controlled paths, query strings or headers.
function classifySecurityEvent(pathname, method, status) {
  if (typeof pathname !== "string") return null;
  const path = pathname.slice(0, 1024).toLowerCase().replace(/\/+$/, "") || "/";
  const route = coarseHttpRoute(path);
  if (route === "health" || route === "portal_page") return null;
  if (path === "/api/auth/login" && method === "POST" &&
      [400, 401, 403, 429].includes(status)) return { kind: "login", route };
  if (WEBHOOK_CATEGORIES.has(route) && [401, 403, 429].includes(status)) {
    return { kind: "webhook", route };
  }
  // Unknown webhook-looking paths can return 404. Count those as missing
  // routes without changing the real webhook handlers or their response.

  // A normal session check returns 401 when staff are signed out. Avoid
  // alerting on that routine endpoint, but monitor rejected API access.
  if (path !== "/api/auth/me" && (path === "/api" || path.startsWith("/api/")) &&
      [401, 403].includes(status)) return { kind: "apiDenied", route };
  if (status !== 404 && status !== 429) return null;
  // Fixed labels for suspicious URL families. Never decode/log raw paths.
  const probe = /(?:^|\/)(?:\.env(?:[./-]|$)|\.git(?:\/|$)|wp-admin(?:\/|$)|wp-login\.php$|phpmyadmin(?:\/|$)|\.ssh(?:\/|$)|\.aws(?:\/|$))/.test(path);
  return { kind: status === 429 ? "limited" : "misses", route, probe };
}

function createSecurityTrafficMonitor({
  env = process.env,
  now = Date.now,
  logger = console,
  salt = randomBytes(32),
  // Lazy transport: no DB operations, token lookup or timer on normal requests.
  send = (args) => require("../services/telegramAlertService").postTelegramMessage(args),
  windowMs = WINDOW_MS,
  cooldownMs = ALERT_COOLDOWN_MS,
  thresholds = THRESHOLDS,
} = {}) {
  let window = null;
  const nextNotificationAt = new Map();
  const notificationQueue = new Map();
  let pending = false;
  const enabled = env.SECURITY_TRAFFIC_MONITOR_ENABLED !== "false";

  function snapshot(w) {
    return {
      windowStart: new Date(w.start).toISOString(),
      counts: { ...w.counts },
      routes: { ...w.routes },
      identityModes: { ...w.identityModes },
      thresholdCategories: [...w.alerted],
      sources: [...w.sources.entries()].sort((a, b) => b[1] - a[1])
        .slice(0, 8).map(([id, count]) => ({ id, count })),
      untrackedSourceEvents: w.untracked,
    };
  }

  function log(event, w, category) {
    // At most one warning per fixed category and one summary per window.
    try {
      logger.warn("[Security traffic] " + JSON.stringify({ event, ...(category ? { category } : {}), ...snapshot(w) }));
    } catch (_) { /* Security telemetry must never interrupt the app. */ }
  }

  // A finite queue keyed by category prevents a pending scan notification
  // from suppressing a separate login/webhook alert. Sends remain serial.
  function drainNotifications() {
    if (pending || !notificationQueue.size) return;
    const [category, counts] = notificationQueue.entries().next().value;
    notificationQueue.delete(category);
    pending = true;
    Promise.resolve().then(() => send({
      token: env.TELEGRAM_BOT_TOKEN,
      chatId: env.SECURITY_ALERT_TELEGRAM_CHAT_ID,
      text: "Security traffic alert: " + category + " threshold reached.\n" +
        "Missing routes: " + counts.misses + "\nRate limited: " + counts.limited +
        "\nLogin rejections: " + counts.login + "\nWebhook rejections: " + counts.webhook +
        "\nAPI access denied: " + counts.apiDenied + "\nPossible probe patterns: " + counts.probes + "\nReview Render security logs. This is not proof of an intrusion.",
    })).catch(() => {
      try { logger.warn("[Security traffic] Telegram security alert failed"); } catch (_) {}
    }).finally(() => {
      pending = false;
      drainNotifications();
    });
  }

  function notify(w, timestamp, category) {
    if (env.SECURITY_ALERT_TELEGRAM_ENABLED !== "true" ||
        !env.TELEGRAM_BOT_TOKEN || !env.SECURITY_ALERT_TELEGRAM_CHAT_ID ||
        timestamp < (nextNotificationAt.get(category) || 0)) return;
    nextNotificationAt.set(category, timestamp + cooldownMs);
    // No raw paths, source IDs, account/customer data, or provider error text.
    notificationQueue.set(category, { ...w.counts });
    drainNotifications();
  }

  function observe(req, status, pathname = req.path) {
    if (!enabled) return;
    const timestamp = now();
    if (window && timestamp - window.start >= windowMs) {
      log("window_complete", window);
      window = null;
    }
    const event = classifySecurityEvent(pathname, req.method, status);
    if (!event) return;
    if (!window) {
      window = {
        start: timestamp, counts: { misses: 0, limited: 0, login: 0, webhook: 0, apiDenied: 0, probes: 0 },
        routes: Object.create(null), identityModes: Object.create(null), sources: new Map(), untracked: 0, alerted: new Set(),
      };
    }
    window.counts[event.kind]++;
    if (event.probe) window.counts.probes++;
    const routeKey = event.route + ":" + event.kind;
    window.routes[routeKey] = (window.routes[routeKey] || 0) + 1;
    const { address, mode } = extractSecurityClientIdentity(req, env);
    window.identityModes[mode] = (window.identityModes[mode] || 0) + 1;
    // Ephemeral HMAC key; IDs correlate within this process only. Keep a
    // bounded sample of sources, but always count all events in totals.
    const sourceId = createHmac("sha256", salt).update(mode + "\n" + address).digest("hex").slice(0, 16);
    if (window.sources.has(sourceId) || window.sources.size < MAX_SOURCES) {
      window.sources.set(sourceId, (window.sources.get(sourceId) || 0) + 1);
    } else {
      window.untracked++;
    }
    for (const category of Object.keys(THRESHOLDS)) {
      if (thresholds[category] == null || window.alerted.has(category) ||
          window.counts[category] < thresholds[category]) continue;
      window.alerted.add(category);
      log("threshold_reached", window, category);
      notify(window, timestamp, category);
    }
  }

  return function securityTrafficMonitor(req, res, next) {
    if (!enabled) return next();
    let pathname;
    try { pathname = req.path; } catch (_) { return next(); }
    res.once("finish", () => {
      try { observe(req, res.statusCode, pathname); } catch (_) {
        // Observability is deliberately fail-open, without dumping request data.
      }
    });
    return next();
  };
}

module.exports = { createSecurityTrafficMonitor, classifySecurityEvent };
