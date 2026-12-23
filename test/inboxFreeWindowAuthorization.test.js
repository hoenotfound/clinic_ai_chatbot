const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { pool } = require("../src/db/db");
const users = require("../src/db/usersRepo");
const contacts = require("../src/db/contactsRepo");
const billing = require("../src/services/whatsappTemplateBillingAdvisory");
const { requireAuth } = require("../src/middleware/requireAuth");
const conversations = require("../src/routes/conversations");
const { rejectLegacyFreeWindowPreview } = require("../src/utils/portalRefresh");

test("free-window status uses one fresh assignment check per authenticated request, not a cached grant", async t => {
  let owner = "staff", userReads = 0, assignmentReads = 0, contactReads = 0, billingReads = 0;
  const staff = {
    id: 1, username: "staff", role: "sales", is_active: true, auth_version: 0,
    permissions: { view_all_leads: false, view_assigned_leads: true },
  };
  t.mock.method(users, "getUserById", async () => { userReads++; return staff; });
  t.mock.method(pool, "query", async (sql, args) => {
    assert.match(sql, /FROM leads/);
    assert.deepEqual(args, [101]);
    assignmentReads++;
    return { rows: [{ owner_username: owner }] };
  });
  t.mock.method(contacts, "getContactById", async id => {
    assert.equal(id, 101);
    contactReads++;
    return { id, channel: "whatsapp" };
  });
  t.mock.method(billing, "getTemplateBillingAdvisory", async id => {
    assert.equal(id, 101);
    billingReads++;
    return { evidence: "recent_free_entry_evidence", freeEntry: { sendReady: false } };
  });

  const app = express();
  app.use((req, res, next) => {
    req.session = { userId: 1, authVersion: 0 };
    next();
  });
  app.use("/api/conversations", rejectLegacyFreeWindowPreview, requireAuth, conversations);
  // Directly mounted handlers must still enforce an independent contact check.
  app.use("/direct", (req, res, next) => { req.user = staff; next(); }, conversations);
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const get = (path, legacy = false) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    headers: legacy ? {} : { "X-Portal-Free-Window-Preview": "idle-safe-v1" },
  });
  const path = "/101/whatsapp-template-free-window";
  const rejected = await get("/api/conversations" + path, true);
  assert.equal(rejected.status, 409);
  assert.equal((await rejected.json()).code, "PORTAL_REFRESH_REQUIRED");
  assert.deepEqual([userReads, assignmentReads, contactReads, billingReads], [0, 0, 0, 0]);
  const allowed = await get("/api/conversations" + path);
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("cache-control"), "no-store");
  assert.deepEqual(await allowed.json(), { verified: true, sendReady: false, blockedReason: null });
  assert.equal(assignmentReads, 1);
  assert.equal(contactReads, 1);
  assert.equal(billingReads, 1);

  owner = "someone-else";
  assert.equal((await get("/api/conversations" + path)).status, 403);
  assert.equal((await get("/direct" + path)).status, 403);
  assert.equal(assignmentReads, 3);
  assert.equal(contactReads, 1);
  assert.equal(billingReads, 1);

  owner = "staff";
  assert.equal((await get("/direct" + path)).status, 200);
  assert.equal(assignmentReads, 4);
  assert.equal(contactReads, 2);
  assert.equal(billingReads, 2);
});
