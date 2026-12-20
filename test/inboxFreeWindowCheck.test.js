const test = require("node:test");
const assert = require("node:assert/strict");

async function harness({ visible = true, read } = {}) {
  const { createInboxFreeWindowCheck, FREE_WINDOW_PREVIEW_TTL_MS } =
    await import("../portal-frontend/src/utils/inboxFreeWindowCheck.js");
  let time = 1, next = 0, reads = 0, published = null, shown = visible;
  const timers = new Map();
  const checker = createInboxFreeWindowCheck({
    now: () => time,
    isVisible: () => shown,
    read: async () => {
      reads++;
      return read ? read() : { verified: true, sendReady: true };
    },
    publish: value => { published = value; },
    schedule: (fn, delay) => {
      const id = ++next;
      timers.set(id, { fn, at: time + delay });
      return id;
    },
    cancel: id => timers.delete(id),
  });
  return {
    checker, ttl: FREE_WINDOW_PREVIEW_TTL_MS,
    setVisible: value => { shown = value; },
    count: () => reads, preview: () => published,
    advance(ms) {
      time += ms;
      for (const [id, { fn, at }] of timers) {
        if (at <= time) { timers.delete(id); fn(); }
      }
    },
  };
}

test("an idle visible Inbox expires the display but never polls again", async () => {
  const h = await harness();
  await h.checker.refresh();
  assert.equal(h.preview().verified, true);
  assert.equal(h.count(), 1);
  h.advance(h.ttl);
  assert.equal(h.preview(), null);
  h.advance(8 * 60 * 60 * 1000);
  assert.equal(h.count(), 1);
  await h.checker.refresh({ force: true });
  assert.equal(h.count(), 2);
  assert.equal(h.preview().verified, true);
  await h.checker.refresh({ force: true });
  assert.equal(h.count(), 2, "rapid repeat clicks cannot create extra billing reads");
});

test("hidden Inbox reads nothing, even on explicit requests; return checks once", async () => {
  const h = await harness({ visible: false });
  await h.checker.refresh();
  await h.checker.refresh({ force: true });
  h.advance(8 * 60 * 60 * 1000);
  assert.equal(h.count(), 0);
  h.setVisible(true);
  await h.checker.refresh();
  await h.checker.refresh(); // focus + visibility event
  assert.equal(h.count(), 1);
  h.setVisible(false);
  h.advance(h.ttl);
  await h.checker.refresh();
  assert.equal(h.count(), 1);
  h.setVisible(true);
  await h.checker.refresh();
  assert.equal(h.count(), 2);
});

test("concurrent checks share one request; slow or hidden results do not become green", async () => {
  let finish;
  const h = await harness({ read: () => new Promise(resolve => { finish = resolve; }) });
  const pending = h.checker.refresh();
  await h.checker.refresh({ force: true });
  assert.equal(h.count(), 1);
  h.advance(h.ttl);
  finish({ verified: true, sendReady: true });
  await pending;
  assert.equal(h.preview(), null);
  const second = h.checker.refresh();
  h.setVisible(false);
  finish({ verified: true, sendReady: true });
  await second;
  assert.equal(h.preview(), null);
});

test("a changed conversation/unmounted checker cannot publish stale results", async () => {
  let finish;
  const h = await harness({ read: () => new Promise(resolve => { finish = resolve; }) });
  const pending = h.checker.refresh();
  h.checker.dispose();
  finish({ verified: true, sendReady: true });
  await pending;
  assert.equal(h.preview(), null);
  await h.checker.refresh({ force: true });
  assert.equal(h.count(), 1);
});

test("errors stay unverified and do not schedule retry work; paused billing stays paused", async () => {
  let fail = true;
  const h = await harness({
    read: () => {
      if (fail) throw new Error("network");
      return { verified: true, sendReady: false, blockedReason: "sending_paused" };
    },
  });
  await h.checker.refresh();
  h.advance(h.ttl * 10);
  assert.equal(h.preview(), null);
  assert.equal(h.count(), 1);
  fail = false;
  await h.checker.refresh({ force: true });
  assert.equal(h.preview().verified, true);
  assert.equal(h.preview().sendReady, false);
});

test("Inbox component no longer connects its minute clock to the network check", () => {
  const s = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "../portal-frontend/src/pages/Inbox.jsx"), "utf8");
  assert.doesNotMatch(s, /freeWindowRefreshMinute|freeWindowRefreshSignal/);
  assert.match(s, /isVisible: \(\) => document.visibilityState === "visible"/);
  assert.match(s, /contact\?\.whatsapp_is_secondary !== true/);
  assert.match(s, /verifiedFreeTemplateWindow\?\.scope === freeWindowScope/);
  assert.match(s, /verifiedFreeTemplateWindow\?\.expiresAt > Date.now\(\)/);
});
