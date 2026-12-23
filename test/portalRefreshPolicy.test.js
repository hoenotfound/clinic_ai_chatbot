const test = require("node:test");
const assert = require("node:assert/strict");
const BUILD = "11111111-1111-4111-8111-111111111111";
const NEXT = "22222222-2222-4222-8222-222222222222";
const MANUAL = "33333333-3333-4333-8333-333333333333";
const modules = () => import("../portal-frontend/src/utils/portalRefreshPolicy.js");

test("new deployments, manual generations, malformed responses and initial same-build baselines", async () => {
  const { createPortalVersionObserver } = await modules();
  const observe = createPortalVersionObserver(BUILD);
  assert.equal(observe({ buildVersion: BUILD, refreshId: null }), null);
  assert.equal(observe({ buildVersion: BUILD, refreshId: MANUAL }), `refresh:${MANUAL}`);
  assert.equal(observe({ invalid: true }), `refresh:${MANUAL}`);
  assert.equal(observe({ buildVersion: NEXT, refreshId: null }), `build:${NEXT}`);
  assert.equal(createPortalVersionObserver(BUILD)({ buildVersion: NEXT, refreshId: null }), `build:${NEXT}`);
  assert.equal(createPortalVersionObserver(BUILD)({ buildVersion: BUILD, refreshId: MANUAL }), null);
});

test("auto reload is only allowed for visible, idle, guarded Inbox; drafts, dialogs and pending mutations block it", async () => {
  const { createPortalReloadGuards, canAutomaticallyReload } = await modules();
  const guards = createPortalReloadGuards();
  const opts = { pathname: "/inbox", visible: true, idleMs: 30_000, editing: false, dialogOpen: false, guards };
  assert.equal(canAutomaticallyReload(opts), false); // absent guards fail closed
  let hasDraft = false;
  const unregister = guards.register("inbox", () => !hasDraft);
  guards.register("scheduled", () => true);
  assert.equal(canAutomaticallyReload(opts), true);
  for (const overrides of [{ pathname: "/settings" }, { visible: false }, { idleMs: 29_999 }, { editing: true }, { dialogOpen: true }]) {
    assert.equal(canAutomaticallyReload({ ...opts, ...overrides }), false);
  }
  hasDraft = true;
  assert.equal(canAutomaticallyReload(opts), false);
  hasDraft = false;
  const release = guards.register("thread", () => false);
  assert.equal(canAutomaticallyReload(opts), false);
  release();
  const finish1 = guards.beginWrite(), finish2 = guards.beginWrite();
  assert.equal(canAutomaticallyReload(opts), false);
  finish1(); finish1();
  assert.equal(canAutomaticallyReload(opts), false);
  finish2();
  assert.equal(canAutomaticallyReload(opts), true);
  unregister();
  assert.equal(canAutomaticallyReload(opts), false);
});

test("automatic reload retry is guarded across reloads, and inaccessible storage fails closed", async () => {
  const { reserveAutomaticReload } = await modules();
  const items = new Map();
  const storage = { getItem: key => items.get(key), setItem: (key, value) => items.set(key, value) };
  assert.equal(reserveAutomaticReload(storage, `build:${BUILD}`), true);
  assert.equal(reserveAutomaticReload(storage, `build:${BUILD}`), false);
  assert.equal(reserveAutomaticReload(storage, `refresh:${MANUAL}`), true);
  assert.equal(reserveAutomaticReload(storage, `build:${BUILD}`), false);
  assert.equal(reserveAutomaticReload({ getItem() { throw Error("blocked"); } }, "anything"), false);
});
