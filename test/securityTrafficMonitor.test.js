"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createSecurityTrafficMonitor, classifySecurityEvent } = require("../src/middleware/securityTrafficMonitor");
const { createPortalFallback, createUnknownPathLimiter } = require("../src/utils/portalFallbackGuard");
const { extractSecurityClientIp } = require("../src/utils/proxyTrust");

const renderEnv = { RENDER: "true" };
function req(path, method = "GET", clientIp = "203.0.113.8") {
  return {
    path, method, ip: "198.51.100.1",
    headers: { "cf-connecting-ip": clientIp, "x-forwarded-for": "198.51.100.1" },
    socket: { remoteAddress: "10.0.0.8" },
  };
}
function finish(monitor, request, status) {
  const res = new EventEmitter();
  res.statusCode = status;
  let proceeded = false;
  monitor(request, res, () => { proceeded = true; });
  assert.equal(proceeded, true, "monitor must not block or await requests");
  res.emit("finish");
}
function logCollector() {
  const logs = [];
  return { logs, logger: { warn: line => logs.push(line) } };
}
function parse(line) { return JSON.parse(line.slice(line.indexOf("{"))); }
function nextTick() { return new Promise(resolve => setImmediate(resolve)); }

test("source identity uses Render edge header, validates it and ignores forwarded spoofing", () => {
  assert.equal(extractSecurityClientIp(req("/"), renderEnv), "203.0.113.8");
  for (const value of ["not-an-address", "1.2.3.4, 5.6.7.8", ["1.2.3.4", "5.6.7.8"], undefined]) {
    const r = req("/");
    r.headers["cf-connecting-ip"] = value;
    assert.equal(extractSecurityClientIp(r, renderEnv), "10.0.0.8");
  }
  assert.equal(extractSecurityClientIp(req("/", "GET", "::ffff:203.0.113.8"), renderEnv), "203.0.113.8");
  assert.equal(extractSecurityClientIp(req("/"), {}), "10.0.0.8");
});
test("unknown-path fallback shares safe client identity and never limits real portal routes", () => {
  const oldRender = process.env.RENDER;
  process.env.RENDER = "true";
  try {
    const fallback = createPortalFallback("/tmp", {
      limiter: createUnknownPathLimiter({maxRequests: 1}),
    });
    function response() {
      return {
        code: 200, status(code) { this.code = code; return this; },
        set() { return this; }, type() { return this; }, send() { return this; },
        sendFile() { return this; },
      };
    }
    const a = response(), b = response(), c = response(), d = response();
    fallback(req("/missing"), a);
    const changedForwarding = req("/missing");
    changedForwarding.ip = "192.0.2.90";
    changedForwarding.headers["x-forwarded-for"] = "192.0.2.90";
    fallback(changedForwarding, b);
    fallback(req("/missing", "GET", "203.0.113.9"), c);
    fallback(req("/inbox"), d);
    assert.deepEqual([a.code, b.code, c.code, d.code], [404, 429, 404, 200]);
  } finally {
    if (oldRender === undefined) delete process.env.RENDER;
    else process.env.RENDER = oldRender;
  }
});

test("security event classifier keeps only fixed categories and actual rejections", () => {
  assert.deepEqual(classifySecurityEvent("/.env", "GET", 404), {kind:"misses",route:"unknown_path",probe:true});
  assert.equal(classifySecurityEvent("/health/live", "GET", 200), null);
  assert.equal(classifySecurityEvent("/inbox", "GET", 200), null);
  assert.equal(classifySecurityEvent("/api/auth/me", "GET", 401), null);
  assert.equal(classifySecurityEvent("/api/conversations", "GET", 401).kind, "apiDenied");
  assert.equal(classifySecurityEvent("/webhook", "POST", 200), null);
  assert.equal(classifySecurityEvent("/whatsapp/default", "POST", 503), null);
  assert.equal(classifySecurityEvent("/api/auth/login", "POST", 401).kind, "login");
  assert.equal(classifySecurityEvent("/meta-webhook", "POST", 403).kind, "webhook");
  assert.equal(classifySecurityEvent("/missing.js", "GET", 429).kind, "limited");
});

test("burst alert and final summary are bounded; no raw sensitive input in logs", () => {
  let time = 1000;
  const {logs, logger} = logCollector();
  const monitor = createSecurityTrafficMonitor({env: renderEnv, logger, now: () => time, salt: Buffer.alloc(32)});
  for (let i=0; i<99; i++) finish(monitor, req("/patient-private-name-" + i), 404);
  assert.equal(logs.length, 0);
  finish(monitor, req("/other-secret-name"), 404);
  assert.equal(logs.length, 1);
  assert.equal(parse(logs[0]).counts.misses, 100);
  for (let i=0; i<200; i++) finish(monitor, req("/missing", "GET", "192.0.2." + (i+1)), 429);
  assert.equal(logs.length, 1);
  time += 300000;
  finish(monitor, req("/health/live"), 200);
  assert.equal(logs.length, 2);
  const summary = parse(logs[1]);
  assert.equal(summary.event, "window_complete");
  assert.equal(summary.counts.limited, 200);
  assert.equal(summary.sources.length, 8);
  assert.ok(summary.untrackedSourceEvents > 0);
  assert.doesNotMatch(logs.join(" "), /patient-private|other-secret|203\.0\.113\.8|192\.0\.2\./);
});

test("security Telegram alerts require explicit destination and are cooldown-limited", async () => {
  let time = 1000;
  const sent = [];
  const {logger} = logCollector();
  const env = {...renderEnv, TELEGRAM_BOT_TOKEN:"test-token", TELEGRAM_CHAT_ID:"customer-chat",
    SECURITY_ALERT_TELEGRAM_ENABLED:"true", SECURITY_ALERT_TELEGRAM_CHAT_ID:"operator-chat"};
  const monitor = createSecurityTrafficMonitor({env, logger, now:()=>time, thresholds:{limited:2}, send: async args => sent.push(args)});
  for(let i=0;i<5;i++) finish(monitor, req("/missing"), 429);
  await nextTick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, "operator-chat");
  assert.doesNotMatch(sent[0].text, /203\.0\.113\.8|test-token|customer-chat|\/missing/);
  time += 300000;
  for(let i=0;i<5;i++) finish(monitor, req("/missing"), 429);
  await nextTick();
  assert.equal(sent.length, 1);
  time += 900000;
  for(let i=0;i<5;i++) finish(monitor, req("/missing"), 429);
  await nextTick();
  assert.equal(sent.length, 2);
  const noDestination = createSecurityTrafficMonitor({env:{...env, SECURITY_ALERT_TELEGRAM_CHAT_ID:""}, logger, thresholds:{limited:1}, send:async args=>sent.push(args)});
  finish(noDestination, req("/missing"), 429);
  await nextTick();
  assert.equal(sent.length, 2);
});

test("monitor can be disabled and failures never interfere with requests", async () => {
  const {logs, logger} = logCollector();
  const disabled = createSecurityTrafficMonitor({env:{SECURITY_TRAFFIC_MONITOR_ENABLED:"false"}, logger, thresholds:{limited:1}});
  finish(disabled, req("/missing"), 429);
  assert.equal(logs.length, 0);
  const monitor = createSecurityTrafficMonitor({
    env:{SECURITY_ALERT_TELEGRAM_ENABLED:"true", SECURITY_ALERT_TELEGRAM_CHAT_ID:"operator",TELEGRAM_BOT_TOKEN:"key"},
    logger, thresholds:{limited:1}, send:async()=>{throw new Error("secret token");}
  });
  finish(monitor, req("/missing"), 429);
  await nextTick();
  assert.equal(logs.length, 2);
  assert.equal(logs[1], "[Security traffic] Telegram security alert failed");
});
