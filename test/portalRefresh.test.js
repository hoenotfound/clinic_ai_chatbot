"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");
const { readPortalBuildVersion, createPortalRefreshController, rejectLegacyFreeWindowPreview } = require("../src/utils/portalRefresh");
const BUILD = "11111111-1111-4111-8111-111111111111";
const MANUAL = "22222222-2222-4222-8222-222222222222";

test("version is read from the matching compiled manifest; invalid/missing builds fail closed", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "portal-version-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(readPortalBuildVersion(dir), null);
  fs.writeFileSync(path.join(dir, "portal-build-version.json"), JSON.stringify({ buildVersion: "invalid" }));
  assert.equal(readPortalBuildVersion(dir), null);
  fs.writeFileSync(path.join(dir, "portal-build-version.json"), JSON.stringify({ buildVersion: BUILD }));
  assert.equal(readPortalBuildVersion(dir), BUILD);
});

test("version polling bypasses auth; only fresh administrator authorization changes the refresh signal", async t => {
  const app = express();
  let authChecks = 0;
  const controller = createPortalRefreshController({ buildVersion: BUILD, makeId: () => MANUAL });
  app.get("/version", controller.status);
  app.post("/version/refresh", (req, res, next) => {
    authChecks++;
    const role = req.get("x-test-role");
    if (!role) return res.sendStatus(401);
    req.user = { role };
    next();
  }, controller.request);
  const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const status = async () => {
    const r = await fetch(`${origin}/version`);
    assert.equal(r.headers.get("cache-control"), "no-store");
    return r.json();
  };
  assert.deepEqual(await status(), { buildVersion: BUILD, refreshId: null });
  assert.equal(authChecks, 0);
  const post = role => fetch(`${origin}/version/refresh`, { method: "POST", headers: role ? { "x-test-role": role } : {} });
  assert.equal((await post()).status, 401);
  assert.equal((await post("sales")).status, 403);
  assert.deepEqual(await status(), { buildVersion: BUILD, refreshId: null });
  const success = await post("admin");
  assert.equal(success.status, 200);
  assert.deepEqual(await success.json(), { buildVersion: BUILD, refreshId: MANUAL });
  assert.deepEqual(await status(), { buildVersion: BUILD, refreshId: MANUAL });
  assert.equal(authChecks, 3);
});

test("legacy Inbox preview guard cannot authorize requests or block actual template sends", () => {
  function call(method, route, header) {
    let forwarded = false;
    const res = { statusCode: 200, set() { return this; }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    rejectLegacyFreeWindowPreview({ method, path: route, get: () => header }, res, () => { forwarded = true; });
    return { forwarded, res };
  }
  for (const method of ["GET", "HEAD"]) {
    const rejected = call(method, "/101/whatsapp-template-free-window/");
    assert.equal(rejected.forwarded, false);
    assert.equal(rejected.res.statusCode, 409);
    assert.equal(rejected.res.body.verified, undefined);
  }
  assert.equal(call("GET", "/101/whatsapp-template-free-window", "idle-safe-v1").forwarded, true);
  assert.equal(call("GET", "/101/whatsapp-template-free-window", "wrong").forwarded, false);
  assert.equal(call("GET", "/101/whatsapp-templates").forwarded, true);
  assert.equal(call("POST", "/101/whatsapp-templates/send").forwarded, true);
  assert.equal(call("POST", "/101/messages").forwarded, true);
});

test("real app mounts version reads without requireAuth and admin requests behind it; preview guard precedes auth", () => {
  const source = fs.readFileSync(path.join(__dirname, "../src/createApp.js"), "utf8");
  assert.match(source, /app\.get\("\/api\/portal-version", portalRefresh\.status\)/);
  assert.match(source, /app\.post\("\/api\/portal-version\/refresh", requireAuth, portalRefresh\.request\)/);
  assert.ok(source.indexOf('app.use("/api/conversations", rejectLegacyFreeWindowPreview)') < source.indexOf('app.use("/api/conversations", requireAuth, conversationsRoutes)'));
  assert.ok(source.indexOf('app.use("/api", enforcePortalRequestOrigin)') < source.indexOf('app.post("/api/portal-version/refresh"'));
});
