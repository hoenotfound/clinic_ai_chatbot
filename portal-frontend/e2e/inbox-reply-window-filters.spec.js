import { expect, test } from "@playwright/test";

const HOUR = 60 * 60 * 1000;
const ago = (hours) => new Date(Date.now() - hours * HOUR).toISOString();

const user = {
  username: "inbox-reviewer",
  displayName: "Inbox Reviewer",
  role: "admin",
  permissions: {
    view_all_leads: true,
    view_assigned_leads: true,
    reply_to_assigned_leads: true,
    manage_assigned_leads: true,
  },
};

function conversation(id, name, changes = {}) {
  return {
    contact_id: id,
    name,
    whatsapp_profile_name: name,
    whatsapp_number: `60120000${id}`,
    channel: "whatsapp",
    mode: "ai",
    latest_inbound_at: ago(1),
    last_message_at: ago(1),
    last_message: "Hello",
    last_message_role: "user",
    has_unreplied: false,
    is_unread: false,
    needs_follow_up: false,
    needs_attention: false,
    ...changes,
  };
}

async function mockInbox(page, conversations, { actor = user, loggedOut = false } = {}) {
  let authenticated = !loggedOut;
  const readIds = [];
  // Preserve the server-side state of the mocked conversations. A static
  // is_unread=true response can overwrite the Inbox's optimistic read update
  // when the iPad suite reloads its conversation list.
  let currentConversations = conversations.map(item => ({ ...item }));
  await page.addInitScript(() => {
    class TestEventSource {
      addEventListener() {}
      removeEventListener() {}
      close() {}
    }
    window.EventSource = TestEventSource;
  });

  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    let value = {};
    if (pathname === "/api/auth/branding") {
      value = { clientName: "Test Clinic", clientLogoUrl: "", loginTagline: "Staff portal" };
    } else if (pathname === "/api/auth/me") {
      value = authenticated ? { user: actor, username: actor.username } : { user: null };
    } else if (pathname === "/api/auth/login") {
      authenticated = true;
      value = { user: actor, username: actor.username };
    } else if (pathname === "/api/conversations") {
      value = currentConversations.map(item => ({ ...item }));
    } else if (/^\/api\/conversations\/\d+\/enable-secondary-ai$/.test(pathname) &&
      route.request().method() === "POST") {
      const id = Number(pathname.split("/")[3]);
      const payload = JSON.parse(route.request().postData() || "{}");
      if (!payload.expectedUpdatedAt) {
        await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "Missing expected version" }) });
        return;
      }
      currentConversations = currentConversations.map(item =>
        Number(item.contact_id) === id ? {
          ...item, whatsapp_secondary_ai_enabled: true,
          whatsapp_secondary_manual_ai_can_enable: false,
          updated_at: new Date().toISOString(),
        } : item
      );
      value = { enabled: true, expiresAt: new Date(Date.now() + 7 * 86400000).toISOString() };
    } else if (/^\/api\/conversations\/\d+\/takeover$/.test(pathname) &&
      route.request().method() === "POST") {
      const id = Number(pathname.split("/")[3]);
      currentConversations = currentConversations.map(item =>
        Number(item.contact_id) === id
          ? { ...item, mode: "human", updated_at: new Date().toISOString() }
          : item
      );
      value = currentConversations.find(item => Number(item.contact_id) === id) || {};
    } else if (/^\/api\/conversations\/\d+\/read-state$/.test(pathname) &&
      route.request().method() === "PATCH") {
      const id = Number(pathname.split("/")[3]);
      const payload = JSON.parse(route.request().postData() || "{}");
      readIds.push(id);
      currentConversations = currentConversations.map(item =>
        Number(item.contact_id) === id
          ? { ...item, is_unread: payload.unread === true }
          : item
      );
      value = currentConversations.find(item => Number(item.contact_id) === id) || {};
    } else if (/^\/api\/conversations\/\d+\/summary$/.test(pathname)) {
      const id = Number(pathname.split("/")[3]);
      const found = currentConversations.find(item => Number(item.contact_id) === id);
      if (!found) {
        await route.fulfill({status: 404, contentType:"application/json", body:JSON.stringify({error:"Conversation unavailable"})});
        return;
      }
      value = found;
    } else if (pathname === "/api/conversations/directory-search") {
      // The real directory endpoint returns an array. An unmocked {} response
      // arrives after the 300ms debounce and crashes slower iPad test runs.
      value = [];
    } else if (/^\/api\/conversations\/\d+\/messages$/.test(pathname)) {
      value = { messages: [], hasMore: false };
    } else if (/^\/api\/conversations\/\d+\/attribution$/.test(pathname)) {
      value = { lead: null, attribution: null };
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(value) });
  });
  return { readIds };
}

async function openFilters(page) {
  const inbox = page.getByRole("complementary", { name: "Conversation inbox" });
  await expect(inbox.getByText("Inbox", { exact: true })).toBeVisible();
  await inbox.getByRole("button", { name: /Filters/ }).click();
  return { inbox, reply: inbox.getByRole("combobox", { name: "Reply window" }) };
}

test("Inbox filters reply-window status, keeps staff-only distinct and scopes counts", async ({ page }) => {
  await mockInbox(page, [
    conversation(101, "WhatsApp Open"),
    conversation(102, "WhatsApp Expired", { latest_inbound_at: ago(26), is_unread: true }),
    conversation(103, "Messenger Staff", { channel: "facebook", human_agent_enabled: true, latest_inbound_at: ago(72) }),
    conversation(104, "Instagram Expired", { channel: "instagram", latest_inbound_at: ago(72) }),
    conversation(105, "Never Messaged", { latest_inbound_at: null }),
    conversation(106, "Opted Out Open", { whatsapp_opt_out_at: ago(2) }),
  ]);

  await page.goto("/inbox");
  const { inbox, reply } = await openFilters(page);
  const status = inbox.getByRole("combobox", { name: "Status" });
  await expect(reply.locator("option[value='open']")).toHaveText("Open (3)");
  await expect(reply.locator("option[value='expired']")).toHaveText("Expired (3)");
  await expect(status.locator("option[value='all']")).toHaveText("All (6)");
  await expect(status.locator("option[value='unread']")).toHaveText("Unread (1)");
  await expect(inbox.getByText("Staff only", { exact: true })).toBeVisible();

  await reply.selectOption("open");
  await expect(status.locator("option[value='all']")).toHaveText("All (3)");
  await expect(status.locator("option[value='unread']")).toHaveText("Unread (0)");
  await expect(inbox.getByText("WhatsApp Open", { exact: true })).toBeVisible();
  await expect(inbox.getByText("Messenger Staff", { exact: true })).toBeVisible();
  await expect(inbox.getByText("Opted Out Open", { exact: true })).toBeVisible();
  await expect(inbox.getByText("WhatsApp Expired", { exact: true })).toHaveCount(0);

  await inbox.getByRole("combobox", { name: "Channel" }).selectOption("whatsapp");
  await expect(reply.locator("option[value='open']")).toHaveText("Open (2)");
  await expect(reply.locator("option[value='expired']")).toHaveText("Expired (2)");
  await expect(status.locator("option[value='all']")).toHaveText("All (2)");
  await expect(inbox.getByText("Messenger Staff", { exact: true })).toHaveCount(0);

  await reply.selectOption("expired");
  await expect(status.locator("option[value='all']")).toHaveText("All (2)");
  await expect(status.locator("option[value='unread']")).toHaveText("Unread (1)");
  await expect(inbox.getByText("WhatsApp Expired", { exact: true })).toBeVisible();
  await expect(inbox.getByText("Never Messaged", { exact: true })).toBeVisible();
  await expect(inbox.getByText("WhatsApp Open", { exact: true })).toHaveCount(0);

  const search = inbox.getByRole("searchbox", { name: /Search by name/ });
  await search.fill("Never");
  await expect(reply.locator("option[value='open']")).toHaveText("Open (0)");
  await expect(reply.locator("option[value='expired']")).toHaveText("Expired (1)");
  await expect(status.locator("option[value='all']")).toHaveText("All (1)");
  await expect(status.locator("option[value='unread']")).toHaveText("Unread (0)");
  await expect(inbox.getByText("Never Messaged", { exact: true })).toBeVisible();

  await inbox.getByRole("button", { name: "Clear filters" }).click();
  await expect(reply).toHaveValue("all");
  await expect(inbox.getByRole("combobox", { name: "Channel" })).toHaveValue("all");
  await expect(search).toHaveValue("Never");
  await search.fill("");
  await expect(inbox.getByText("WhatsApp Open", { exact: true })).toBeVisible();
});

test("Desktop never displays an out-of-filter conversation thread", async ({ page }) => {
  test.skip((page.viewportSize()?.width || 0) < 1024, "Desktop selected-thread behavior");

  await mockInbox(page, [
    conversation(101, "Currently Open"),
    conversation(102, "Expired Customer", { latest_inbound_at: ago(30) }),
  ]);
  await page.goto("/inbox");
  const { inbox, reply } = await openFilters(page);
  await expect(page.locator('section[aria-label="Conversation with Currently Open"]')).toBeVisible();

  await reply.selectOption("expired");
  await expect(inbox.getByText("Currently Open", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "No conversation selected" })).toBeVisible();
  await expect(page.locator('section[aria-label="Conversation with Currently Open"]')).toHaveCount(0);

  await inbox.getByRole("button").filter({ hasText: "Expired Customer" }).click();
  await expect(page.locator('section[aria-label="Conversation with Expired Customer"]')).toBeVisible();
  await expect(page.getByRole("region", { name: "No conversation selected" })).toHaveCount(0);
});

test("Opening an unread chat keeps its thread visible as it gets marked read", async ({ page }) => {
  await mockInbox(page, [
    conversation(101, "Previously Read"),
    conversation(102, "Unread Lead", { is_unread: true }),
  ]);
  await page.goto("/inbox");
  const { inbox } = await openFilters(page);
  await inbox.getByRole("combobox", { name: "Status" }).selectOption("unread");
  const unreadRow = inbox.getByRole("button").filter({ hasText: "Unread Lead" });
  await expect(unreadRow).toBeVisible();
  await unreadRow.click();

  await expect(page.locator('section[aria-label="Conversation with Unread Lead"]')).toBeVisible();
  await expect(inbox.getByText("Unread Lead", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "No conversation selected" })).toHaveCount(0);
});

test("An open chat moves to Expired when its reply window closes without new messages", async ({ page }) => {
  const startedAt = new Date();
  await page.clock.install({ time: startedAt });
  await mockInbox(page, [
    conversation(101, "Almost Expired", { latest_inbound_at: new Date(startedAt.getTime() - 23.5 * HOUR).toISOString() }),
  ]);
  await page.goto("/inbox");
  const { inbox, reply } = await openFilters(page);
  await reply.selectOption("open");
  await expect(inbox.getByText("Almost Expired", { exact: true })).toBeVisible();

  await page.clock.fastForward(40 * 60 * 1000);
  await expect(reply.locator("option[value='open']")).toHaveText("Open (0)");
  await expect(reply.locator("option[value='expired']")).toHaveText("Expired (1)");
  await expect(inbox.getByText("Almost Expired", { exact: true })).toHaveCount(0);
  await reply.selectOption("expired");
  await expect(inbox.getByText("Almost Expired", { exact: true })).toBeVisible();
});

test("Inbox advanced filters share a balanced, touch-friendly grid with single-row chips", async ({ page }) => {
  await mockInbox(page, [
    conversation(101, "WhatsApp Open"),
    conversation(102, "WhatsApp Expired", { latest_inbound_at: ago(26), is_unread: true }),
  ]);
  await page.goto("/inbox");
  const { inbox, reply } = await openFilters(page);
  const status = inbox.getByRole("combobox", { name: "Status" });
  const channel = inbox.getByRole("combobox", { name: "Channel" });
  const owner = inbox.getByRole("combobox", { name: "Lead owner" });
  const treatment = inbox.getByRole("combobox", { name: "Treatment" });
  const handled = inbox.getByRole("combobox", { name: "AI handling" });

  for (const control of [status, channel, owner, treatment, handled, reply]) {
    await expect(control).toBeVisible();
    const rect = await control.boundingBox();
    expect(rect?.height).toBeGreaterThanOrEqual(44);
  }
  const bounds = await Promise.all(
    [status, channel, owner, treatment, handled, reply].map((item) => item.boundingBox())
  );
  const [statusRect, channelRect, ownerRect, treatmentRect, handledRect, replyRect] = bounds;
  expect(Math.abs(statusRect.y - channelRect.y)).toBeLessThan(3);
  expect(Math.abs(ownerRect.y - treatmentRect.y)).toBeLessThan(3);
  expect(Math.abs(ownerRect.width - treatmentRect.width)).toBeLessThan(3);
  expect(Math.abs(ownerRect.width - statusRect.width)).toBeLessThan(3);
  expect(Math.abs(handledRect.y - replyRect.y)).toBeLessThan(3);
  expect(Math.abs(handledRect.width - replyRect.width)).toBeLessThan(3);

  await channel.selectOption("whatsapp");
  await reply.selectOption("expired");
  await status.selectOption("unread");
  const chips = inbox.getByLabel("Active Inbox filters");
  await expect(chips.getByRole("button")).toHaveCount(3);
  const geometry = await chips.evaluate((node) => {
    const rects = [...node.querySelectorAll("button")].map((child) => child.getBoundingClientRect());
    return { sameRow: rects.every((rect) => Math.abs(rect.top - rects[0].top) < 2), withinViewport: node.getBoundingClientRect().right <= window.innerWidth };
  });
  expect(geometry.sameRow).toBe(true);
  expect(geometry.withinViewport).toBe(true);
});

test("Inbox Treatment filter combines with channel and can be cleared", async ({ page }) => {
  await mockInbox(page, [
    conversation(101, "3D WhatsApp", { treatment_interest: "3D 小颜术" }),
    conversation(102, "9D Facebook", { channel: "facebook", treatment_interest: "9D 逆龄抗衰" }),
    conversation(103, "3D Instagram", { channel: "instagram", treatment_interest: " 3d 小颜术 " }),
    conversation(104, "No treatment", { treatment_interest: null }),
  ]);
  await page.goto("/inbox");
  const { inbox } = await openFilters(page);
  const treatment = inbox.getByRole("combobox", { name: "Treatment" });
  const channel = inbox.getByRole("combobox", { name: "Channel" });
  await expect(treatment).toBeVisible();
  await expect(treatment.locator("option")).toHaveCount(4);
  await treatment.selectOption("3D 小颜术");
  await expect(inbox.getByText("3D WhatsApp", { exact: true })).toBeVisible();
  await expect(inbox.getByText("3D Instagram", { exact: true })).toBeVisible();
  await expect(inbox.getByText("9D Facebook", { exact: true })).toHaveCount(0);
  await expect(inbox.getByText("No treatment", { exact: true })).toHaveCount(0);
  await expect(inbox.getByLabel("Active Inbox filters").getByRole("button", { name: /Treatment/ })).toBeVisible();

  await channel.selectOption("instagram");
  await expect(inbox.getByText("3D Instagram", { exact: true })).toBeVisible();
  await expect(inbox.getByText("3D WhatsApp", { exact: true })).toHaveCount(0);
  await channel.selectOption("all");
  await treatment.selectOption("__unspecified__");
  await expect(inbox.getByText("No treatment", { exact: true })).toBeVisible();
  await expect(inbox.getByText("3D Instagram", { exact: true })).toHaveCount(0);

  await inbox.getByRole("button", { name: "Clear filters" }).click();
  await expect(treatment).toHaveValue("all");
  await expect(channel).toHaveValue("all");
  await expect(inbox.getByText("9D Facebook", { exact: true })).toBeVisible();
});

test("Inbox list hides WhatsApp sender badges while opened chat keeps its number label", async ({ page }) => {
  await mockInbox(page, [
    conversation(101, "Main Number Customer", {
      whatsapp_sender_key: "neutro",
      whatsapp_sender_display_name: "DA",
    }),
    conversation(102, "Secondary Number Customer", {
      whatsapp_sender_key: "neutro_secondary",
      whatsapp_sender_display_name: "中医养生馆",
      whatsapp_is_secondary: true,
      whatsapp_secondary_connection_state: "connected",
      whatsapp_sender_state: "active",
      whatsapp_sender_coexistence_enabled: true,
    }),
  ]);
  await page.goto("/inbox");
  const inbox = page.getByRole("complementary", { name: "Conversation inbox" });
  await expect(inbox.getByText("Main Number Customer", { exact: true })).toBeVisible();
  await expect(inbox.getByText("Secondary Number Customer", { exact: true })).toBeVisible();
  await expect(inbox.getByTitle("Receiving WhatsApp business number")).toHaveCount(0);
  await expect(inbox.getByText("DA", { exact: true })).toHaveCount(0);
  await expect(inbox.getByText("中医养生馆", { exact: true })).toHaveCount(0);

  await inbox.getByRole("button").filter({ hasText: "Main Number Customer" }).click();
  const mainThread = page.locator('section[aria-label="Conversation with Main Number Customer"]');
  await expect(mainThread).toBeVisible();
  await expect(mainThread.getByText("via DA", { exact: true })).toBeVisible();

  if ((page.viewportSize()?.width || 0) < 1024) {
    await mainThread.getByRole("button", { name: "Back to conversations" }).click();
  }
  await inbox.getByRole("button").filter({ hasText: "Secondary Number Customer" }).click();
  const secondaryThread = page.locator('section[aria-label="Conversation with Secondary Number Customer"]');
  await expect(secondaryThread).toBeVisible();
  await expect(secondaryThread.getByText("via 中医养生馆", { exact: true })).toBeVisible();

  if ((page.viewportSize()?.width || 0) < 1024) {
    await secondaryThread.getByRole("button", { name: "Back to conversations" }).click();
  }
  await inbox.getByRole("button", { name: /Filters/ }).click();
  await expect(inbox.getByRole("combobox", { name: "WhatsApp business number" })).toBeVisible();
});


test("Inbox distinguishes policy pause, genuine staff ownership, AI review and verified AI", async ({ page }) => {
  await mockInbox(page, [
    conversation(201, "Old Paused Contact", {
      whatsapp_is_secondary: true, whatsapp_secondary_ai_enabled: false, mode: "ai",
      whatsapp_ad_evidence_status: "meta_131060_unverified",
    }),
    conversation(202, "Verified Ad Contact", {
      whatsapp_is_secondary: true, whatsapp_secondary_ai_enabled: true, mode: "ai",
    }),
    conversation(203, "Actual Staff Contact", { mode: "human", takeover_by: "staff" }),
    conversation(204, "Review Contact", { mode: "ai", needs_attention: true, attention_reason: "AI review requested:" }),
    conversation(205, "Pending AI Handoff", { mode: "human", takeover_by: "AI handoff", needs_attention: true }),
    conversation(206, "Cleared AI Handoff", { mode: "human", takeover_by: "AI handoff", needs_attention: false }),
    conversation(207, "Unflagged Pending Review", { mode: "ai", needs_attention: false, pending_review_count: 1 }),
    conversation(208, "Unverified Error Code", { mode: "ai", whatsapp_ad_evidence_status: "unreadable_origin_unverified" }),
  ]);
  await page.goto("/inbox");
  const { inbox } = await openFilters(page);
  const status = inbox.getByRole("combobox", { name: "AI handling" });
  await expect(status.locator("option[value='paused']")).toHaveText("AI paused");
  await expect(status.locator("option[value='review']")).toHaveText("Needs review");
  await expect(inbox.getByText("Ad source unverified", { exact: true })).toHaveCount(2);
  await expect(inbox.getByTitle("Meta error 131060 confirmed; no verified ad referral is stored.")).toBeVisible();
  await expect(inbox.getByTitle("WhatsApp message unavailable; the Meta error code and ad origin are unverified.")).toBeVisible();
  await status.selectOption("human");
  await expect(inbox.getByText("Actual Staff Contact", { exact: true })).toBeVisible();
  await expect(inbox.getByText("Old Paused Contact", { exact: true })).toHaveCount(0);
  await expect(inbox.getByText("Pending AI Handoff", { exact: true })).toHaveCount(0);
  await expect(inbox.getByText("Cleared AI Handoff", { exact: true })).toHaveCount(0);
  await status.selectOption("paused");
  await expect(inbox.getByText("Old Paused Contact", { exact: true })).toBeVisible();
  await expect(inbox.getByText("Cleared AI Handoff", { exact: true })).toBeVisible();
  await expect(inbox.getByText("Actual Staff Contact", { exact: true })).toHaveCount(0);
  await status.selectOption("review");
  await expect(inbox.getByText("Review Contact", { exact: true })).toBeVisible();
  await expect(inbox.getByText("Pending AI Handoff", { exact: true })).toBeVisible();
  await expect(inbox.getByText("Unflagged Pending Review", { exact: true })).toBeVisible();
  await expect(inbox.getByText("Cleared AI Handoff", { exact: true })).toHaveCount(0);
  await expect(inbox.getByText("Old Paused Contact", { exact: true })).toHaveCount(0);
  await status.selectOption("ai");
  await expect(inbox.getByText("Verified Ad Contact", { exact: true })).toBeVisible();
  await expect(inbox.getByText("Old Paused Contact", { exact: true })).toHaveCount(0);
});

test("paused secondary chats can still be taken over by ordinary staff", async ({ page }) => {
  const actor = { ...user, permissions: { ...user.permissions, manage_tools: false } };
  await mockInbox(page, [
    conversation(301, "Paused Secondary", {
      mode: "ai", whatsapp_is_secondary: true,
      whatsapp_secondary_ai_enabled: false,
      whatsapp_secondary_manual_ai_can_enable: true,
      updated_at: ago(1),
    }),
  ], { actor });
  await page.goto("/inbox?contact=301");
  const thread = page.locator('section[aria-label="Conversation with Paused Secondary"]');
  await expect(thread).toBeVisible();
  await expect(thread.getByRole("button", { name: "Enable AI for this contact" })).toHaveCount(0);
  await expect(thread.getByRole("button", { name: "Take over conversation" })).toBeVisible();
  await thread.getByRole("button", { name: "Take over conversation" }).click();
  await expect(thread.getByRole("button", { name: "Return control to AI" })).toBeVisible();
});

test("secondary AI approval requires both permissions and preserves manual takeover", async ({ page }) => {
  const actor = { ...user, permissions: { ...user.permissions, manage_tools: true } };
  await mockInbox(page, [
    conversation(302, "Approval Secondary", {
      mode: "ai", whatsapp_is_secondary: true,
      whatsapp_secondary_ai_enabled: false,
      whatsapp_secondary_manual_ai_can_enable: true,
      updated_at: ago(1),
    }),
  ], { actor });
  await page.goto("/inbox?contact=302");
  const thread = page.locator('section[aria-label="Conversation with Approval Secondary"]');
  await expect(thread).toBeVisible();
  await expect(thread.getByRole("button", { name: "Enable AI for this contact" })).toBeVisible();
  await thread.getByRole("button", { name: "Conversation actions" }).click();
  await expect(thread.getByText("Take over conversation", { exact: true })).toBeVisible();
  await thread.getByRole("button", { name: "Conversation actions" }).click();
  page.once("dialog", dialog => dialog.accept());
  const approved = page.waitForResponse(response =>
    response.url().includes("/api/conversations/302/enable-secondary-ai") &&
    response.request().method() === "POST" && response.status() === 200
  );
  await thread.getByRole("button", { name: "Enable AI for this contact" }).click();
  await approved;
  await expect(thread.getByRole("button", { name: "Take over conversation" })).toBeVisible();
  await expect(thread.getByRole("button", { name: "Enable AI for this contact" })).toHaveCount(0);
});

test("automation-only permission cannot approve AI or claim a contact", async ({ page }) => {
  const actor = { ...user, permissions: {
    ...user.permissions, manage_tools: true, manage_assigned_leads: false,
  } };
  await mockInbox(page, [
    conversation(303, "View Only Secondary", {
      mode: "ai", whatsapp_is_secondary: true,
      whatsapp_secondary_ai_enabled: false,
      whatsapp_secondary_manual_ai_can_enable: true,
      updated_at: ago(1),
    }),
  ], { actor });
  await page.goto("/inbox?contact=303");
  const thread = page.locator('section[aria-label="Conversation with View Only Secondary"]');
  await expect(thread).toBeVisible();
  await expect(thread.getByRole("button", { name: "Enable AI for this contact" })).toHaveCount(0);
  await expect(thread.getByRole("button", { name: "Take over conversation" })).toHaveCount(0);
  await expect(thread.getByText("AI paused", { exact: true })).toBeVisible();
});


test("Inbox deep link survives staff login and opens only the requested customer", async ({ page }) => {
  const mock = await mockInbox(page, [
    conversation(401, "Unrelated Customer", {is_unread: true}),
    conversation(402, "Rotation Review Customer", {is_unread: true}),
  ], {loggedOut:true});
  await page.goto("/inbox?contact=402");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Username").fill("inbox-reviewer");
  await page.getByLabel("Password", {exact:true}).fill("test-password");
  await page.locator("form button[type=submit]").click();
  await expect(page).toHaveURL(/\/inbox\?contact=402$/);
  await expect(page.locator('section[aria-label="Conversation with Rotation Review Customer"]')).toBeVisible();
  await expect(page.locator('section[aria-label="Conversation with Unrelated Customer"]')).toHaveCount(0);
  expect(mock.readIds).not.toContain(401);
});

test("missing linked customer never opens or marks an unrelated conversation read", async ({ page }) => {
  const mock = await mockInbox(page, [conversation(401,"Unrelated Customer",{is_unread:true})]);
  await page.goto("/inbox?contact=999");
  await expect(page.getByRole("alert").filter({hasText:"Linked conversation is unavailable"})).toBeVisible();
  await expect(page).toHaveURL(/\/inbox\?contact=999$/);
  await expect(page.locator('section[aria-label="Conversation with Unrelated Customer"]')).toHaveCount(0);
  expect(mock.readIds).toEqual([]);
  // The staff member can still intentionally select another conversation.
  await page.getByRole("complementary",{name:"Conversation inbox"}).getByText("Unrelated Customer",{exact:true}).click();
  await expect(page.locator('section[aria-label="Conversation with Unrelated Customer"]')).toBeVisible();
  await expect(page).toHaveURL(/\/inbox\?contact=401$/);
  await expect(page.getByRole("alert").filter({hasText:"Linked conversation is unavailable"})).toHaveCount(0);
});

test("invalid Inbox deep link fails closed even after login", async ({ page }) => {
  const mock = await mockInbox(page, [conversation(401,"Unrelated Customer",{is_unread:true})],{loggedOut:true});
  await page.goto("/inbox?contact=invalid");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Username").fill("inbox-reviewer");
  await page.getByLabel("Password", {exact:true}).fill("test-password");
  await page.locator("form button[type=submit]").click();
  await expect(page).toHaveURL(/\/inbox\?contact=invalid$/);
  await expect(page.getByRole("alert").filter({hasText:"Linked conversation is unavailable"})).toBeVisible();
  await expect(page.locator('section[aria-label="Conversation with Unrelated Customer"]')).toHaveCount(0);
  expect(mock.readIds).toEqual([]);
});
