import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";

const STAFF_USER = {
  id: 2,
  username: "sales-test",
  displayName: "Sales Test",
  role: "sales",
  permissions: {
    view_all_leads: true,
    view_assigned_leads: true,
    reply_to_assigned_leads: true,
    manage_assigned_leads: true,
    view_analytics: true,
    manage_tools: true,
    manage_settings: true,
    create_leads: true,
    manage_pipeline_stages: true,
    manage_lead_assignment: true,
  },
  businessProfile: null,
};

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlQ0xkAAAAASUVORK5CYII=",
  "base64"
);

// Real 1.5-second H.264 Baseline, yuv420p, fast-start MP4 (ffmpeg generated).
const SHORT_H264_MP4 = Buffer.from(readFileSync(new URL("./fixtures/tiny-h264-mp4.base64", import.meta.url), "utf8").trim(), "base64");
const SHORT_VP8_WEBM = Buffer.from(readFileSync(new URL("./fixtures/tiny-vp8-webm.base64", import.meta.url), "utf8").trim(), "base64");

const PROGRESSIVE_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wgARCAAQABADASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAABv/EABUBAQEAAAAAAAAAAAAAAAAAAAEC/9oADAMBAAIQAxAAAAEQnQJqP//EABYQAQEBAAAAAAAAAAAAAAAAAAQAEf/aAAgBAQABBQIw4w4w45Mv/8QAFxEBAAMAAAAAAAAAAAAAAAAABQAhMf/aAAgBAwEBPwENzLn/xAAYEQACAwAAAAAAAAAAAAAAAAABAwACEf/aAAgBAgEBPwFbhUaZ/8QAFxABAQEBAAAAAAAAAAAAAAAAADEBEf/aAAgBAQAGPwKIjuv/xAAXEAADAQAAAAAAAAAAAAAAAAAAATER/9oACAEBAAE/IZiImEphiR//2gAMAwEAAgADAAAAEMf/xAAVEQEBAAAAAAAAAAAAAAAAAAAAEf/aAAgBAwEBPxC4/8QAGBEBAAMBAAAAAAAAAAAAAAAAAQARITH/2gAIAQIBAT8QYPQarwJ//8QAGRABAQADAQAAAAAAAAAAAAAAAQARIfHB/9oACAEBAAE/EODbvG4MfCDKpf/Z",
  "base64"
);

function isoAgo(hours) {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}

function conversation({
  contactId = 101,
  name = "Alex Customer",
  number = "+60123456789",
  mode = "human",
  lastMessage = "Hi, I would like to know more.",
  latestInboundAt = isoAgo(1),
  lastMessageAt = isoAgo(1),
  ...overrides
} = {}) {
  return {
    contact_id: contactId,
    name,
    whatsapp_profile_name: name,
    whatsapp_number: number,
    channel: "whatsapp",
    mode,
    takeover_by: mode === "human" ? STAFF_USER.username : null,
    takeover_at: mode === "human" ? isoAgo(1) : null,
    latest_inbound_at: latestInboundAt,
    latest_customer_message_at: latestInboundAt,
    last_message_at: lastMessageAt,
    last_message_role: "user",
    last_message: lastMessage,
    last_message_content: lastMessage,
    has_unreplied: true,
    is_unread: false,
    needs_attention: false,
    needs_follow_up: false,
    lead_owner_username: null,
    lead_owner_display_name: null,
    ...overrides,
  };
}

function inboundMessage({
  id = 1,
  content = "Hi, I would like to know more.",
  createdAt = isoAgo(1),
} = {}) {
  return {
    id,
    role: "user",
    content,
    created_at: createdAt,
    media_url: null,
    media_base64: null,
    media_mime_type: null,
  };
}

function outboundMessage({
  id = 2,
  content = "Sure, here are the details.",
  status = "sent",
  wamid = "wamid.outbound.2",
} = {}) {
  return {
    id,
    role: "assistant",
    content,
    sent_by_username: STAFF_USER.username,
    created_at: isoAgo(0.5),
    media_url: null,
    media_base64: null,
    media_mime_type: null,
    whatsapp_message_id: wamid,
    delivery_status: status,
    delivery_error: null,
    delivered: status === "delivered" || status === "read",
  };
}

async function installRealtimeHarness(page) {
  await page.addInitScript(() => {
    const state = {
      sources: [],
      getUserMediaCalls: 0,
      tracksStopped: 0,
      mediaUploads: [],
    };

    class MockEventSource {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSED = 2;

      constructor(url) {
        this.url = String(url);
        this.readyState = MockEventSource.OPEN;
        this.withCredentials = true;
        this.listeners = new Map();
        this.onopen = null;
        this.onerror = null;
        state.sources.push(this);
      }

      addEventListener(type, listener) {
        const listeners = this.listeners.get(type) || new Set();
        listeners.add(listener);
        this.listeners.set(type, listeners);
      }

      removeEventListener(type, listener) {
        this.listeners.get(type)?.delete(listener);
      }

      close() {
        this.readyState = MockEventSource.CLOSED;
      }

      emit(type, payload) {
        for (const listener of this.listeners.get(type) || []) {
          listener({ data: JSON.stringify(payload) });
        }
      }
    }

    class MockMediaRecorder {
      static isTypeSupported(type) {
        return String(type || "").startsWith("audio/webm");
      }

      constructor(stream, options = {}) {
        this.stream = stream;
        this.mimeType = options.mimeType || "audio/webm;codecs=opus";
        this.state = "inactive";
        this.listeners = new Map();
      }

      addEventListener(type, listener) {
        const listeners = this.listeners.get(type) || new Set();
        listeners.add(listener);
        this.listeners.set(type, listeners);
      }

      dispatch(type, event = {}) {
        for (const listener of this.listeners.get(type) || []) listener(event);
      }

      start() {
        this.state = "recording";
      }

      stop() {
        if (this.state === "inactive") return;
        this.state = "inactive";
        const blob = new Blob(["mock-audio-data"], { type: this.mimeType });
        this.dispatch("dataavailable", { data: blob });
        this.dispatch("stop");
      }
    }

    const mockStream = {
      getTracks() {
        return [{
          stop() {
            state.tracksStopped += 1;
          },
        }];
      },
    };

    Object.defineProperty(window, "EventSource", {
      configurable: true,
      writable: true,
      value: MockEventSource,
    });

    Object.defineProperty(window, "MediaRecorder", {
      configurable: true,
      writable: true,
      value: MockMediaRecorder,
    });

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        async getUserMedia() {
          state.getUserMediaCalls += 1;
          return mockStream;
        },
      },
    });

    function browserJpegFrameEncoding(bytes) {
      const progressiveMarkers = new Set([0xc2, 0xc6, 0xca, 0xce]);
      const sofMarkers = new Set([
        0xc0, 0xc1, 0xc2, 0xc3,
        0xc5, 0xc6, 0xc7,
        0xc9, 0xca, 0xcb,
        0xcd, 0xce, 0xcf,
      ]);

      if (
        !(bytes instanceof Uint8Array) ||
        bytes.length < 4 ||
        bytes[0] !== 0xff ||
        bytes[1] !== 0xd8
      ) {
        return null;
      }

      let offset = 2;
      while (offset < bytes.length - 1) {
        while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
        if (offset >= bytes.length) break;

        const marker = bytes[offset];
        offset += 1;

        if (marker === 0xd9 || marker === 0xda) break;
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
        if (offset + 1 >= bytes.length) break;

        const segmentLength = (bytes[offset] << 8) | bytes[offset + 1];
        if (segmentLength < 2 || offset + segmentLength > bytes.length) break;

        if (sofMarkers.has(marker)) {
          return progressiveMarkers.has(marker) ? "progressive" : "non-progressive";
        }
        offset += segmentLength;
      }

      return null;
    }

    const nativeFetch = window.fetch.bind(window);
    window.fetch = async (input, init = {}) => {
      const url = typeof input === "string" ? input : input?.url || "";
      if (
        /\/api\/conversations\/\d+\/media(?:\?|$)/.test(url) &&
        init.body instanceof FormData
      ) {
        const image = init.body.get("image");
        if (image instanceof Blob) {
          const bytes = new Uint8Array(await image.arrayBuffer());
          state.mediaUploads.push({
            name: image instanceof File ? image.name : "",
            type: image.type || "",
            size: image.size,
            encoding: image.type === "image/jpeg"
              ? browserJpegFrameEncoding(bytes)
              : null,
          });
        }
      }
      return nativeFetch(input, init);
    };

    window.__realtimeMediaTest = {
      emit(type, payload) {
        for (const source of state.sources) source.emit(type, payload);
      },
      reconnect() {
        for (const source of state.sources) source.onopen?.();
      },
      getUserMediaCalls() {
        return state.getUserMediaCalls;
      },
      sourceCount() {
        return state.sources.length;
      },
      tracksStopped() {
        return state.tracksStopped;
      },
      latestMediaUpload() {
        return state.mediaUploads.at(-1) || null;
      },
    };
  });
}

async function installApi(page, {
  initialConversations = [conversation()],
  archivedContactIds = [],
  initialMessagesByContact = new Map([[101, [inboundMessage()]]]),
  imageSendFailure = null,
  imageSendDelayMs = 0,
  documentSendDelayMs = 0,
  voiceSendFailure = null,
} = {}) {
  await installRealtimeHarness(page);

  let conversations = initialConversations.map((item) => ({ ...item }));
  const messagesByContact = new Map(
    [...initialMessagesByContact.entries()].map(([contactId, messages]) => [
      Number(contactId),
      messages.map((message) => ({ ...message })),
    ])
  );
  let nextMessageId = 1000;

  const calls = [];
  const unexpected = [];
  const messageFetchCounts = new Map();
  const hiddenFromInbox = new Set(archivedContactIds.map(Number));
  let listFetches = 0;
  let summaryFetches = 0;
  const delayedFullReplies = [];
  const delayedSummaryReplies = [];
  const mediaRequests = [];
  const documentRequests = [];
  const voiceRequests = [];

  function fulfill(route, body, status = 200) {
    return route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  }

  function record(request, body = undefined) {
    calls.push({
      method: request.method(),
      path: new URL(request.url()).pathname,
      body,
    });
  }

  function updateConversation(contactId, updates) {
    conversations = conversations.map((item) =>
      Number(item.contact_id) === Number(contactId)
        ? { ...item, ...updates }
        : item
    );
  }

  function addMessage(contactId, message, { updateList = true } = {}) {
    const numericId = Number(contactId);
    const next = { ...message };
    messagesByContact.set(numericId, [...(messagesByContact.get(numericId) || []), next]);

    if (updateList) {
      updateConversation(numericId, {
        last_message: next.content || (next.media_url ? "Attachment" : ""),
        last_message_content: next.content || "",
        last_message_at: next.created_at,
        last_message_role: next.role,
        ...(next.role === "user"
          ? {
              latest_inbound_at: next.created_at,
              latest_customer_message_at: next.created_at,
              has_unreplied: true,
              is_unread: true,
            }
          : {}),
      });
    }
  }

  function setDeliveryStatus(contactId, messageId, updates) {
    const numericId = Number(contactId);
    messagesByContact.set(
      numericId,
      (messagesByContact.get(numericId) || []).map((message) =>
        Number(message.id) === Number(messageId)
          ? { ...message, ...updates }
          : message
      )
    );
  }

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();

    if (path === "/api/auth/branding" && method === "GET") {
      return fulfill(route, {
        clientName: "Test Clinic",
        clientLogoUrl: "",
        loginTagline: "Staff portal",
      });
    }

    if (path === "/api/auth/branding/manifest.webmanifest" && method === "GET") {
      return route.fulfill({
        status: 200,
        contentType: "application/manifest+json",
        body: JSON.stringify({
          name: "Test Clinic",
          short_name: "Test Clinic",
          start_url: "/login",
          scope: "/",
          display: "standalone",
          icons: [
            {
              src: "/app-icons/da-chatbot-192.png",
              sizes: "192x192",
              type: "image/png",
              purpose: "any",
            },
            {
              src: "/app-icons/da-chatbot-512.png",
              sizes: "512x512",
              type: "image/png",
              purpose: "any",
            },
          ],
        }),
      });
    }

    if (path === "/api/auth/branding/apple-touch-icon.png" && method === "GET") {
      return route.fulfill({ status: 204, body: "" });
    }

    if (path === "/api/auth/me" && method === "GET") {
      return fulfill(route, {
        username: STAFF_USER.username,
        user: STAFF_USER,
      });
    }

    if (path === "/api/conversations" && method === "GET") {
      listFetches += 1;
      const delayed = delayedFullReplies.shift();
      if (delayed) {
        await new Promise((resolve) => setTimeout(resolve, delayed.ms));
        return fulfill(route, delayed.snapshot, delayed.status || 200);
      }
      return fulfill(route, conversations.filter((item) =>
        !hiddenFromInbox.has(Number(item.contact_id))));
    }

    if (path === "/api/conversations/directory-search" && method === "GET") {
      const query = (url.searchParams.get("q") || "").trim().toLowerCase();
      const matched = conversations.filter((item) => [
        item.name, item.whatsapp_profile_name, item.whatsapp_number,
      ].filter(Boolean).join(" ").toLowerCase().includes(query)).slice(0, 40);
      return fulfill(route, matched);
    }

    const summaryMatch = path.match(/^\/api\/conversations\/(\d+)\/summary$/);
    if (summaryMatch && method === "GET") {
      summaryFetches += 1;
      const delayIndex = delayedSummaryReplies.findIndex(item =>
        item.contactId == null || item.contactId === Number(summaryMatch[1]));
      const delayed = delayIndex < 0 ? null : delayedSummaryReplies.splice(delayIndex,1)[0];
      if (delayed) {
        await new Promise((resolve) => setTimeout(resolve, delayed.ms));
        return fulfill(route, delayed.snapshot, delayed.status || 200);
      }
      const contact = conversations.find((item) =>
        Number(item.contact_id) === Number(summaryMatch[1]));
      return fulfill(route, contact || { error: "Conversation not found" }, contact ? 200 : 404);
    }

    const readStateMatch = path.match(/^\/api\/conversations\/(\d+)\/read-state$/);
    if (readStateMatch && method === "PATCH") {
      const body = request.postDataJSON();
      record(request, body);
      const contactId = Number(readStateMatch[1]);
      const contact = conversations.find(item => Number(item.contact_id) === contactId);
      if (!contact) return fulfill(route, {error: "Conversation not found"}, 404);
      updateConversation(contactId, {is_unread: body.unread});
      return fulfill(route, {...contact, is_unread: body.unread});
    }

    const freeWindowMatch = path.match(/^\/api\/conversations\/(\d+)\/whatsapp-template-free-window$/);
    if (freeWindowMatch && method === "GET") {
      return fulfill(route, { verified: false });
    }

    const attributionMatch = path.match(/^\/api\/conversations\/(\d+)\/attribution$/);
    if (attributionMatch && method === "GET") {
      record(request);
      return fulfill(route, { lead: null, attribution: null });
    }

    const messageMatch = path.match(/^\/api\/conversations\/(\d+)\/messages$/);
    if (messageMatch && method === "GET") {
      const contactId = Number(messageMatch[1]);
      messageFetchCounts.set(contactId, (messageFetchCounts.get(contactId) || 0) + 1);

      const all = messagesByContact.get(contactId) || [];
      const afterId = Number(url.searchParams.get("afterId") || 0);
      const beforeId = Number(url.searchParams.get("beforeId") || 0);
      let result = all;
      if (afterId) result = result.filter((message) => Number(message.id) > afterId);
      if (beforeId) result = result.filter((message) => Number(message.id) < beforeId);

      return fulfill(route, { messages: result, hasMore: false });
    }

    const updatesMatch = path.match(/^\/api\/conversations\/(\d+)\/messages\/updates$/);
    if (updatesMatch && method === "GET") {
      record(request);
      const ids = new Set((url.searchParams.get("ids") || "").split(",").map(Number));
      return fulfill(route, {messages:(messagesByContact.get(Number(updatesMatch[1])) || [])
        .filter(message => ids.has(Number(message.id)))});
    }

    const deliveryMatch = path.match(
      /^\/api\/conversations\/(\d+)\/messages\/delivery-statuses$/
    );
    if (deliveryMatch && method === "POST") {
      const contactId = Number(deliveryMatch[1]);
      const body = request.postDataJSON();
      record(request, body);
      const wanted = new Set((body.messageIds || []).map(Number));
      const statuses = (messagesByContact.get(contactId) || [])
        .filter((message) => wanted.has(Number(message.id)))
        .map((message) => ({
          id: message.id,
          whatsapp_message_id: message.whatsapp_message_id || null,
          delivery_status: message.delivery_status || null,
          delivery_error: message.delivery_error || null,
        }));
      return fulfill(route, statuses);
    }

    const mediaMatch = path.match(/^\/api\/conversations\/(\d+)\/media$/);
    if (mediaMatch && method === "POST") {
      const contactId = Number(mediaMatch[1]);
      const bodyBuffer = request.postDataBuffer() || Buffer.alloc(0);
      const raw = bodyBuffer.toString("latin1");
      mediaRequests.push({
        contactId,
        contentType: request.headers()["content-type"] || "",
        raw,
        bodyBuffer,
      });

      if (imageSendDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, imageSendDelayMs));
      }
      if (imageSendFailure) {
        return fulfill(route, { error: imageSendFailure }, 500);
      }

      const captionMatch = raw.match(/name="caption"\r\n\r\n([^\r\n]*)/);
      const caption = captionMatch?.[1] || "";
      const message = {
        id: nextMessageId++,
        role: "assistant",
        content: caption,
        sent_by_username: STAFF_USER.username,
        created_at: new Date().toISOString(),
        media_url: `data:image/png;base64,${ONE_PIXEL_PNG.toString("base64")}`,
        media_base64: null,
        media_mime_type: "image/png",
        whatsapp_message_id: "wamid.image.success",
        delivery_status: "sent",
        delivery_error: null,
        delivered: true,
      };
      addMessage(contactId, message);
      return fulfill(route, message, 201);
    }

    const documentMatch = path.match(/^\/api\/conversations\/(\d+)\/document$/);
    if (documentMatch && method === "POST") {
      const contactId = Number(documentMatch[1]);
      const bodyBuffer = request.postDataBuffer() || Buffer.alloc(0);
      const raw = bodyBuffer.toString("latin1");
      documentRequests.push({
        contactId,
        contentType: request.headers()["content-type"] || "",
        raw,
        bodyBuffer,
      });

      if (documentSendDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, documentSendDelayMs));
      }

      const captionMatch = raw.match(/name="caption"\r\n\r\n([^\r\n]*)/);
      const filenameMatch = raw.match(/name="document"; filename="([^"]+)"/);
      const caption = captionMatch?.[1] || "";
      const filename = filenameMatch?.[1] || "document.pdf";
      const message = {
        id: nextMessageId++,
        role: "assistant",
        content: caption,
        sent_by_username: STAFF_USER.username,
        created_at: new Date().toISOString(),
        media_url: null,
        media_base64: null,
        media_mime_type: "application/pdf",
        media_filename: filename,
        has_media_attachment: true,
        whatsapp_message_id: "wamid.document.success",
        delivery_status: "sent",
        delivery_error: null,
        delivered: true,
      };
      addMessage(contactId, message);
      return fulfill(route, message, 201);
    }

    const voiceMatch = path.match(/^\/api\/conversations\/(\d+)\/voice$/);
    if (voiceMatch && method === "POST") {
      const contactId = Number(voiceMatch[1]);
      const raw = request.postDataBuffer()?.toString("latin1") || "";
      voiceRequests.push({
        contactId,
        contentType: request.headers()["content-type"] || "",
        raw,
      });

      if (voiceSendFailure) {
        return fulfill(route, { error: voiceSendFailure }, 500);
      }

      const message = {
        id: nextMessageId++,
        role: "assistant",
        content: "Mock voice transcript",
        sent_by_username: STAFF_USER.username,
        created_at: new Date().toISOString(),
        media_url: null,
        media_base64: Buffer.from("mock-audio-data").toString("base64"),
        media_mime_type: "audio/webm",
        whatsapp_message_id: "wamid.voice.success",
        delivery_status: "sent",
        delivery_error: null,
        delivered: true,
        transcribed: true,
      };
      addMessage(contactId, message);
      return fulfill(route, message, 201);
    }

    const scheduledMatch = path.match(/^\/api\/conversations\/(\d+)\/scheduled-messages$/);
    if (scheduledMatch && method === "GET") {
      const contactId = Number(scheduledMatch[1]);
      const contact = conversations.find(
        (item) => Number(item.contact_id) === contactId
      );
      return fulfill(route, {
        items: [],
        lastInboundAt: contact?.latest_inbound_at || null,
        windowEndsAt: null,
        staffMode: contact?.mode === "human",
        channel: contact?.channel || "whatsapp",
        messagingAllowed: true,
        policyCode: null,
        policyMessage: "",
      });
    }

    unexpected.push({ method, path });
    return fulfill(
      route,
      { error: `Unexpected mocked API request: ${method} ${path}` },
      501
    );
  });

  return {
    calls,
    unexpected,
    mediaRequests,
    documentRequests,
    voiceRequests,
    addMessage,
    setDeliveryStatus,
    updateConversation,
    getMessageFetchCount: (contactId) => messageFetchCounts.get(Number(contactId)) || 0,
    getListFetches: () => listFetches,
    getSummaryFetches: () => summaryFetches,
    queueDelayedList: (snapshot, ms, status = 200) => delayedFullReplies.push({ snapshot, ms, status }),
    queueDelayedSummary: (snapshot, ms, status = 200, contactId = null) => delayedSummaryReplies.push({ snapshot, ms, status, contactId }),
    getMessages: (contactId) => messagesByContact.get(Number(contactId)) || [],
    getConversations: () => conversations,
  };
}

async function emitRealtime(page, payload) {
  await expect
    .poll(() => page.evaluate(() => window.__realtimeMediaTest?.sourceCount?.() || 0))
    .toBeGreaterThan(0);

  await page.evaluate((eventPayload) => {
    window.__realtimeMediaTest.emit("conversation_changed", eventPayload);
  }, payload);
}

function imagePayload(name = "test-photo.png") {
  return {
    name,
    mimeType: "image/png",
    buffer: ONE_PIXEL_PNG,
  };
}

function pdfPayload(name = "consultation-form.pdf") {
  return {
    name,
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4\n% test document\n"),
  };
}

function progressiveJpegPayload(name = "progressive-photo.jpg") {
  return {
    name,
    mimeType: "image/jpeg",
    buffer: PROGRESSIVE_JPEG,
  };
}

function jpegFrameEncoding(buffer) {
  const progressiveMarkers = new Set([0xc2, 0xc6, 0xca, 0xce]);
  const sofMarkers = new Set([
    0xc0, 0xc1, 0xc2, 0xc3,
    0xc5, 0xc6, 0xc7,
    0xc9, 0xca, 0xcb,
    0xcd, 0xce, 0xcf,
  ]);

  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    return null;
  }

  let offset = 2;
  while (offset < buffer.length - 1) {
    while (offset < buffer.length && buffer[offset] === 0xff) offset += 1;
    if (offset >= buffer.length) break;

    const marker = buffer[offset];
    offset += 1;

    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 1 >= buffer.length) break;

    const segmentLength = (buffer[offset] << 8) | buffer[offset + 1];
    if (segmentLength < 2 || offset + segmentLength > buffer.length) break;

    if (sofMarkers.has(marker)) {
      return progressiveMarkers.has(marker) ? "progressive" : "non-progressive";
    }
    offset += segmentLength;
  }

  return null;
}

function expectNoUnexpectedApi(apiState) {
  expect(apiState.unexpected, "All browser API calls should be explicitly mocked").toEqual([]);
}


async function openInboxConversation(page, name = "Alex Customer") {
  if ((page.viewportSize()?.width ?? 0) >= 1024) return;

  const inbox = page.getByRole("complementary", { name: "Conversation inbox" });
  const conversation = inbox.getByRole("button").filter({ hasText: name }).first();
  await expect(conversation).toBeVisible();
  await expect(conversation).toHaveAttribute("aria-current", "true");
  await conversation.click();
  await expect(
    page.locator(`section[aria-label="Conversation with ${name}"]`)
  ).toBeVisible();
}

test("large Inbox lists render bounded rows while searching every older active conversation", async ({ page }) => {
  // Give every fixture a distinct timestamp so an asynchronous summary
  // refresh cannot reorder equal-timestamp contacts across the row boundary.
  const newest = Date.now() - 60 * 60 * 1000;
  const extras = Array.from({ length: 139 }, (_, index) => conversation({
    contactId: 1000 + index,
    name: `Synthetic Customer ${String(index + 1).padStart(3, "0")}`,
    lastMessageAt: new Date(newest - (index + 1) * 1000).toISOString(),
  }));
  const apiState = await installApi(page, {
    initialConversations: [conversation({ lastMessageAt: new Date(newest).toISOString() }), ...extras],
  });
  await page.goto("/inbox");
  const inbox = page.getByRole("complementary", { name: "Conversation inbox" });
  await expect(inbox.getByRole("button", { name: /Show more conversations/ })).toBeVisible();
  await expect(inbox.getByRole("button", { name: /Synthetic Customer 139/ })).toHaveCount(0);

  const search = inbox.getByRole("searchbox", { name: "Search by name, number, message, or assignee" });
  const listResponse = (query) => page.waitForResponse((response) => {
    const url = new URL(response.url());
    return response.request().method() === "GET" && response.ok() &&
      url.pathname === "/api/conversations" && url.searchParams.get("query") === query;
  });
  const searched = listResponse("Synthetic Customer 139");
  await search.fill("Synthetic Customer 139");
  await (await searched).finished();
  await expect(inbox.getByRole("button", { name: /Synthetic Customer 139/ })).toBeVisible();
  await expect(inbox.getByRole("button", { name: /Show more conversations/ })).toHaveCount(0);
  const cleared = listResponse("");
  await search.fill("");
  await search.blur();
  await (await cleared).finished();
  const more = inbox.getByRole("button", { name: "Show more conversations (80 remaining)" });
  await expect(more).toBeEnabled();
  await expect(inbox.getByRole("button", { name: /Synthetic Customer 070/ })).toHaveCount(0);
  await more.scrollIntoViewIfNeeded();
  await more.click();
  await expect(inbox.getByRole("button", { name: "Show more conversations (20 remaining)" })).toBeVisible();
  await expect(inbox.getByRole("button", { name: /Synthetic Customer 070/ })).toBeVisible();
  await expect(inbox.getByRole("button", { name: /Synthetic Customer 139/ })).toHaveCount(0);
  expectNoUnexpectedApi(apiState);
});

test("deep links still open contact-only imported archives excluded from default Inbox", async ({ page }) => {
  const archived = conversation({
    contactId: 987,
    name: "Imported Contact Only",
    lastMessage: "",
    lastMessageAt: null,
    has_unreplied: false,
  });
  const apiState = await installApi(page, {
    initialConversations: [conversation(), archived],
    archivedContactIds: [987],
  });
  await page.goto("/inbox?contact=987");
  await expect(page.getByRole("region", {
    name: "Conversation with Imported Contact Only",
  })).toBeVisible();
  await expect.poll(() => apiState.getSummaryFetches()).toBeGreaterThan(0);
  expectNoUnexpectedApi(apiState);
});

test("search retrieves archived Coexistence address-book contacts and opens their chat", async ({ page }) => {
  const archived = conversation({
    contactId: 8987, name: "Archive Search Customer", number: "+60176661122",
    lastMessage: "", lastMessageAt: null, has_unreplied: false,
  });
  const apiState = await installApi(page, {
    initialConversations: [conversation(), archived],
    archivedContactIds: [8987],
  });
  await page.goto("/inbox");
  const inbox = page.getByRole("complementary", { name: "Conversation inbox" });
  await expect(inbox.getByText("Archive Search Customer")).toHaveCount(0);
  await inbox.getByRole("searchbox", { name: "Search by name, number, message, or assignee" })
    .fill("Archive Search");
  const otherContacts = inbox.getByLabel("Other matching contacts");
  await expect(otherContacts.getByRole("button", { name: /Archive Search Customer/ })).toBeVisible();
  await otherContacts.getByRole("button", { name: /Archive Search Customer/ }).click();
  await expect(page.getByRole("region", {
    name: "Conversation with Archive Search Customer",
  })).toBeVisible();
  expectNoUnexpectedApi(apiState);
});

test("selected conversation receives a new customer message through realtime refresh", async ({ page }) => {
  const apiState = await installApi(page);

  await page.goto("/inbox");
  await openInboxConversation(page);
  await expect(page.getByText("Hi, I would like to know more.", { exact: true }).last()).toBeVisible();

  const incoming = inboundMessage({
    id: 2,
    content: "Realtime customer message",
    createdAt: new Date().toISOString(),
  });
  apiState.addMessage(101, incoming);

  await emitRealtime(page, { contactId: 101, messageId: 2, reason: "message" });

  await expect(page.getByText("Realtime customer message", { exact: true }).last()).toBeVisible();
  // The UI may satisfy the realtime update through an incremental fetch or an
  // already-coalesced refresh. Assert the customer-visible state instead of a
  // timing-sensitive request count that flakes on WebKit/iPad.
  expect(apiState.getMessageFetchCount(101)).toBeGreaterThanOrEqual(1);
  expectNoUnexpectedApi(apiState);
});

test("delivery status changes from Sent to Read immediately from realtime event", async ({ page }) => {
  const sent = outboundMessage();
  const apiState = await installApi(page, {
    initialMessagesByContact: new Map([[101, [inboundMessage(), sent]]]),
  });

  await page.goto("/inbox");
  await openInboxConversation(page);

  const sentIndicator = page.getByLabel("Sent");
  await expect(sentIndicator).toBeVisible();
  await expect(sentIndicator).toHaveAttribute("data-delivery-status", "sent");
  await expect(sentIndicator.locator("svg path")).toHaveCount(1);

  apiState.setDeliveryStatus(101, sent.id, {
    delivery_status: "read",
    whatsapp_message_id: sent.whatsapp_message_id,
  });

  await emitRealtime(page, {
    contactId: 101,
    messageId: sent.id,
    whatsappMessageId: sent.whatsapp_message_id,
    deliveryStatus: "read",
    deliveryError: null,
    reason: "delivery_status",
  });

  const readIndicator = page.getByLabel("Read");
  await expect(readIndicator).toBeVisible();
  await expect(readIndicator).toHaveAttribute("data-delivery-status", "read");
  await expect(readIndicator).toHaveClass(/text-sky-300/);
  await expect(readIndicator.locator("svg path")).toHaveCount(2);
  await expect(page.getByLabel("Sent")).toHaveCount(0);
  expectNoUnexpectedApi(apiState);
});

test("Delivered uses double ticks without the blue read state", async ({ page }) => {
  const delivered = outboundMessage({ status: "delivered" });
  const apiState = await installApi(page, {
    initialMessagesByContact: new Map([[101, [inboundMessage(), delivered]]]),
  });

  await page.goto("/inbox");
  await openInboxConversation(page);

  const indicator = page.getByLabel("Delivered");
  await expect(indicator).toBeVisible();
  await expect(indicator).toHaveAttribute("data-delivery-status", "delivered");
  await expect(indicator).not.toHaveClass(/text-sky-300/);
  await expect(indicator.locator("svg path")).toHaveCount(2);
  expectNoUnexpectedApi(apiState);
});

test("realtime event for another conversation updates its list item without replacing the open thread", async ({ page }) => {
  const second = conversation({
    contactId: 202,
    name: "Bella Customer",
    number: "+60199887766",
    lastMessage: "Bella old message",
  });
  const apiState = await installApi(page, {
    initialConversations: [conversation(), second],
    initialMessagesByContact: new Map([
      [101, [inboundMessage()]],
      [202, [inboundMessage({ id: 20, content: "Bella old message" })]],
    ]),
  });

  await page.goto("/inbox");
  await openInboxConversation(page);
  const selectedThread = page.getByRole("region", {
    name: "Conversation with Alex Customer",
  });
  await expect(selectedThread).toBeVisible();

  const fetchCountBefore = apiState.getMessageFetchCount(101);
  const fullListCountBefore = apiState.getListFetches();
  const summaryCountBefore = apiState.getSummaryFetches();
  const bellaMessage = inboundMessage({
    id: 21,
    content: "Bella realtime message",
    createdAt: new Date().toISOString(),
  });
  apiState.addMessage(202, bellaMessage);

  await emitRealtime(page, { contactId: 202, messageId: 21, reason: "message" });

  await expect(selectedThread.getByText("Bella realtime message", { exact: true })).toHaveCount(0);
  await expect(selectedThread.getByText("Hi, I would like to know more.", { exact: true })).toBeVisible();

  if ((page.viewportSize()?.width ?? 0) < 1024) {
    await page.getByRole("button", { name: "Back to conversations" }).click();
  }
  await expect(page.getByText("Bella realtime message", { exact: true }).first()).toBeVisible();
  expect(apiState.getMessageFetchCount(101)).toBe(fetchCountBefore);
  await expect.poll(() => apiState.getSummaryFetches()).toBeGreaterThan(summaryCountBefore);
  expect(apiState.getListFetches()).toBe(fullListCountBefore);
  expectNoUnexpectedApi(apiState);
});

test("stale full Inbox responses cannot overwrite newer realtime contact states", async ({ page }) => {
  const second = conversation({
    contactId: 202, name: "Bella Customer", lastMessage: "Old preview",
  });
  const apiState = await installApi(page, {
    initialConversations: [conversation(), second],
  });
  await page.goto("/inbox");
  await openInboxConversation(page);
  const beforeFull = apiState.getListFetches();
  const beforeSummary = apiState.getSummaryFetches();
  apiState.queueDelayedList(apiState.getConversations().map(item => ({ ...item })), 1100);
  await page.evaluate(() => window.__realtimeMediaTest.emit("conversation_changed", {}));
  await expect.poll(() => apiState.getListFetches()).toBeGreaterThan(beforeFull);

  apiState.updateConversation(202, {
    last_message: "Newer customer state", needs_attention: true,
  });
  await emitRealtime(page, { contactId: 202, reason: "message" });
  // On iPhone the conversation list is intentionally hidden behind an open
  // thread. Reveal it before asserting the updated preview is visible.
  if ((page.viewportSize()?.width ?? 0) < 1024) {
    await page.getByRole("button", { name: "Back to conversations" }).click();
  }
  await expect(page.getByText("Newer customer state", { exact: true }).first()).toBeVisible();
  // The serialized SSE batch now reads the changed contact after the old
  // full snapshot completes, rather than racing it and forcing another full read.
  await expect.poll(() => apiState.getSummaryFetches()).toBeGreaterThan(beforeSummary);
  await expect(page.getByText("Old preview", { exact: true })).toHaveCount(0);
  expectNoUnexpectedApi(apiState);
});

test("out-of-order summaries cannot roll an Inbox conversation back", async ({ page }) => {
  const second = conversation({ contactId: 202, name: "Bella Customer" });
  const apiState = await installApi(page, {
    initialConversations: [conversation(), second],
  });
  await page.goto("/inbox");
  await openInboxConversation(page);
  const before = apiState.getSummaryFetches();
  apiState.queueDelayedSummary({ ...second, last_message: "Stale summary" }, 900);
  await emitRealtime(page, { contactId: 202, reason: "message" });
  await expect.poll(() => apiState.getSummaryFetches()).toBeGreaterThan(before);
  apiState.updateConversation(202, { last_message: "Newest summary" });
  await emitRealtime(page, { contactId: 202, reason: "message" });
  if ((page.viewportSize()?.width ?? 0) < 1024) {
    await page.getByRole("button", { name: "Back to conversations" }).click();
  }
  await expect(page.getByText("Newest summary", { exact: true }).first()).toBeVisible();
  await page.waitForTimeout(1100);
  await expect(page.getByText("Stale summary", { exact: true })).toHaveCount(0);
  expectNoUnexpectedApi(apiState);
});

test("Inbox composer follows WhatsApp-style attachment keyboard and mic/send behavior", async ({ page }) => {
  const apiState = await installApi(page);

  await page.goto("/inbox");
  await openInboxConversation(page);

  const composer = page.locator("textarea").first();
  const attachButton = page.getByRole("button", { name: "Attach photo, video, or file" });
  const micButton = page.getByRole("button", { name: "Record a voice message" });
  const cameraButton = page.getByRole("button", { name: "Open camera" });

  await expect(attachButton).toBeVisible();
  await expect(micButton).toBeVisible();
  if ((page.viewportSize()?.width ?? 0) < 640) {
    await expect(cameraButton).toBeVisible();
  } else {
    await expect(cameraButton).toBeHidden();
  }
  await expect(page.getByRole("button", { name: "Send message" })).toHaveCount(0);

  await composer.focus();
  await expect(composer).toBeFocused();
  await attachButton.click();
  await expect(composer).not.toBeFocused();

  const attachmentDialog = page.getByRole("dialog", { name: "Attachment options" });
  await expect(attachmentDialog).toBeVisible();
  await expect(page.getByRole("button", { name: "Return to keyboard" })).toBeVisible();
  await expect(attachmentDialog.getByRole("button", { name: "Photos" })).toBeVisible();
  await expect(attachmentDialog.getByRole("button", { name: "Camera" })).toBeVisible();
  await expect(attachmentDialog.getByRole("button", { name: "Video" })).toBeVisible();
  await expect(attachmentDialog.getByRole("button", { name: "Document" })).toBeVisible();

  await page.getByRole("button", { name: "Return to keyboard" }).click();
  await expect(attachmentDialog).toBeHidden();
  await expect(composer).toBeFocused();

  await attachButton.click();
  await expect(attachmentDialog).toBeVisible();
  await composer.focus();
  await expect(attachmentDialog).toBeHidden();

  await composer.fill("WhatsApp style send state");
  await expect(page.getByRole("button", { name: "Send message" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Record a voice message" })).toHaveCount(0);

  await composer.fill("");
  await expect(page.getByRole("button", { name: "Record a voice message" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send message" })).toHaveCount(0);
  expectNoUnexpectedApi(apiState);
});

test("staff can preview an image and send it as multipart with its caption", async ({ page }) => {
  const apiState = await installApi(page);

  await page.goto("/inbox");
  await openInboxConversation(page);

  const input = page.locator('input[type="file"][accept*="image/*"]');
  await input.setInputFiles(imagePayload("consultation-photo.png"));

  await expect(page.getByAltText("Selected attachment")).toBeVisible();
  await expect(page.getByText("consultation-photo.png", { exact: true })).toBeVisible();

  const caption = page.getByPlaceholder("Add a caption…");
  await caption.fill("Photo caption from staff");
  await page.getByRole("button", { name: "Send message" }).click();

  await expect(page.getByAltText("Selected attachment")).toHaveCount(0);
  await expect(page.getByText("Photo caption from staff", { exact: true }).last()).toBeVisible();

  expect(apiState.mediaRequests).toHaveLength(1);
  expect(apiState.mediaRequests[0].contactId).toBe(101);
  expect(apiState.mediaRequests[0].contentType).toMatch(/^multipart\/form-data; boundary=/);
  expect(apiState.mediaRequests[0].raw).toContain('filename="consultation-photo.png"');
  expect(apiState.mediaRequests[0].raw).toContain('name="caption"');
  expect(apiState.mediaRequests[0].raw).toContain("Photo caption from staff");
  expectNoUnexpectedApi(apiState);
});

test("pasted WebP is normalized to a WhatsApp-compatible image before upload", async ({ page }) => {
  const apiState = await installApi(page);

  await page.goto("/inbox");
  await openInboxConversation(page);

  const composer = page.locator("textarea").first();
  const pastedType = await composer.evaluate(async (element) => {
    const canvas = document.createElement("canvas");
    canvas.width = 8;
    canvas.height = 8;
    const context = canvas.getContext("2d");
    context.fillStyle = "#16a34a";
    context.fillRect(0, 0, canvas.width, canvas.height);

    const blob = await new Promise((resolve) => {
      canvas.toBlob(resolve, "image/webp", 0.8);
    });
    if (!blob) return null;

    const file = new File([blob], "clipboard.webp", {
      type: blob.type,
      lastModified: Date.now(),
    });
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        items: [{
          type: file.type,
          getAsFile: () => file,
        }],
        files: [file],
      },
    });
    element.dispatchEvent(event);
    return file.type;
  });

  expect(pastedType).toBe("image/webp");
  await expect(page.getByAltText("Selected attachment")).toBeVisible();
  await expect(page.getByText(/^pasted-image-\d+\.(?:jpg|png)$/)).toBeVisible();
  await expect(page.getByText("Photo · Caption optional", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Send message" }).click();

  await expect.poll(() => apiState.mediaRequests.length).toBe(1);
  const uploaded = await page.evaluate(
    () => window.__realtimeMediaTest?.latestMediaUpload?.() || null
  );
  expect(uploaded).not.toBeNull();
  expect(["image/jpeg", "image/png"]).toContain(uploaded.type);
  expect(uploaded.type).not.toBe("image/webp");
  expect(uploaded.name).toMatch(/\.(?:jpg|png)$/i);
  expectNoUnexpectedApi(apiState);
});

test("progressive JPEG is normalized before upload", async ({ page }) => {
  const apiState = await installApi(page);

  await page.goto("/inbox");
  await openInboxConversation(page);

  expect(jpegFrameEncoding(PROGRESSIVE_JPEG)).toBe("progressive");

  const input = page.locator('input[type="file"][accept*="image/*"]');
  await input.setInputFiles(progressiveJpegPayload());

  await expect(page.getByText(/^progressive-photo\.(?:jpg|png)$/)).toBeVisible();
  await expect(page.getByText("Photo · Caption optional", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Send message" }).click();

  // Progressive JPEG normalization can complete after the Send click,
  // particularly on the slower tablet worker. Wait for the real request.
  await expect.poll(() => apiState.mediaRequests.length, {
    timeout: 15000,
  }).toBe(1);

  const uploaded = await page.evaluate(
    () => window.__realtimeMediaTest?.latestMediaUpload?.() || null
  );
  expect(uploaded).not.toBeNull();
  if (uploaded.type === "image/jpeg") {
    expect(uploaded.encoding).toBe("non-progressive");
    expect(uploaded.name).toMatch(/\.jpg$/i);
  } else {
    expect(uploaded.type).toBe("image/png");
    expect(uploaded.name).toMatch(/\.png$/i);
  }

  expectNoUnexpectedApi(apiState);
});

test("a delayed failed image send never overwrites a newer staff draft", async ({ page }) => {
  const apiState = await installApi(page, {
    imageSendFailure: "Image provider temporarily unavailable.",
    imageSendDelayMs: 600,
  });

  await page.goto("/inbox");
  await openInboxConversation(page);

  const input = page.locator('input[type="file"][accept*="image/*"]');
  await input.setInputFiles(imagePayload("slow-failure.png"));

  const composer = page.getByPlaceholder("Add a caption…");
  await composer.fill("Old image caption");
  await page.getByRole("button", { name: "Send message" }).click();

  await expect(page.getByAltText("Selected attachment")).toHaveCount(0);
  const nextDraft = page.locator("textarea").first();
  await nextDraft.fill("New draft typed while the image is sending");
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();

  await expect(
    page.getByText("Image provider temporarily unavailable.", { exact: true })
  ).toBeVisible();
  await expect(nextDraft).toHaveValue("New draft typed while the image is sending");
  await expect(page.getByAltText("Selected attachment")).toHaveCount(0);
  expect(apiState.mediaRequests).toHaveLength(1);
  expectNoUnexpectedApi(apiState);
});

test("failed image upload keeps the selected image and caption ready for retry", async ({ page }) => {
  const apiState = await installApi(page, {
    imageSendFailure: "Image provider temporarily unavailable.",
  });

  await page.goto("/inbox");
  await openInboxConversation(page);

  const input = page.locator('input[type="file"][accept*="image/*"]');
  await input.setInputFiles(imagePayload("retry-photo.png"));

  const caption = page.getByPlaceholder("Add a caption…");
  await caption.fill("Keep this caption");
  await page.getByRole("button", { name: "Send message" }).click();

  await expect(page.getByText("Image provider temporarily unavailable.", { exact: true })).toBeVisible();
  await expect(page.getByAltText("Selected attachment")).toBeVisible();
  await expect(page.getByText("retry-photo.png", { exact: true })).toBeVisible();
  await expect(caption).toHaveValue("Keep this caption");
  expect(apiState.mediaRequests).toHaveLength(1);
  expectNoUnexpectedApi(apiState);
});

test("document upload uses a local optimistic card and preserves the filename after send and reload", async ({ page }) => {
  const apiState = await installApi(page, { documentSendDelayMs: 500 });

  await page.goto("/inbox");
  await openInboxConversation(page);

  const input = page.locator('input[type="file"][accept*=".pdf"]');
  await input.setInputFiles(pdfPayload("consultation-form.pdf"));

  await expect(page.getByText("consultation-form.pdf", { exact: true })).toBeVisible();
  const caption = page.getByPlaceholder("Add a caption…");
  await caption.fill("Please review this file");
  await page.getByRole("button", { name: "Send message" }).click();

  const optimisticCard = page.locator('a').filter({ hasText: "consultation-form.pdf" }).last();
  await expect(optimisticCard).toBeVisible();
  await expect(optimisticCard).not.toHaveAttribute("href", /optimistic-/);

  await expect.poll(() => apiState.documentRequests.length).toBe(1);
  await expect(page.getByText("Please review this file", { exact: true }).last()).toBeVisible();

  const storedCard = page.locator('a').filter({ hasText: "consultation-form.pdf" }).last();
  await expect(storedCard).toHaveAttribute(
    "href",
    /\/api\/conversations\/101\/messages\/\d+\/media$/
  );

  await page.reload();
  await expect(
    page.getByRole("region", { name: "Conversation with Alex Customer" })
  ).toBeVisible();
  await expect(page.getByText("consultation-form.pdf", { exact: true }).last()).toBeVisible();
  expectNoUnexpectedApi(apiState);
});

test("document forward picker hides Messenger and Instagram conversations", async ({ page }) => {
  const documentMessage = {
    ...outboundMessage({ id: 22, content: "Please review" }),
    media_mime_type: "application/pdf",
    media_filename: "consultation-form.pdf",
    has_media_attachment: true,
  };
  const instagram = conversation({
    contactId: 202,
    name: "Instagram Customer",
    number: "ig-202",
    channel: "instagram",
  });
  const manyWhatsApp = Array.from({ length: 78 }, (_, index) => conversation({
    contactId: 1000 + index, name: `Forwardable Customer ${index + 1}`,
  }));
  const archived = conversation({
    contactId: 2040, name: "Archived Forward Recipient", number: "+60199884455",
    lastMessage: "", lastMessageAt: null,
  });
  const otherSender = conversation({
    contactId: 2041, name: "Other Number Recipient",
    whatsapp_sender_id: 9999, whatsapp_sender_key: "other-number",
  });
  const apiState = await installApi(page, {
    initialConversations: [conversation(), instagram, ...manyWhatsApp, archived, otherSender],
    archivedContactIds: [2040],
    initialMessagesByContact: new Map([[101, [inboundMessage(), documentMessage]]]),
  });

  await page.goto("/inbox");
  await openInboxConversation(page);

  const thread = page.getByRole("region", { name: "Conversation with Alex Customer" });
  const documentCard = thread.getByText("consultation-form.pdf", { exact: true });
  await expect(documentCard).toBeVisible();
  const bubble = documentCard.locator("xpath=ancestor::div[contains(@class,'group')][1]");
  await bubble.getByRole("button", { name: "Message actions" }).click();
  await page.getByRole("menuitem", { name: /Forward/ }).click();

  const dialog = page.getByRole("dialog", { name: "Forward message" });
  await expect(dialog.getByText("Documents can be forwarded to WhatsApp only", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Instagram Customer", { exact: false })).toHaveCount(0);
  await expect(dialog.getByText("Alex Customer", { exact: false })).toBeVisible();
  await expect(dialog.getByText("Forwardable Customer 78", { exact: false })).toHaveCount(0);
  await dialog.getByRole("textbox", { name: "Search conversations to forward" }).fill("Forwardable Customer 78");
  await expect(dialog.getByText("Forwardable Customer 78", { exact: false })).toBeVisible();
  await dialog.getByRole("textbox", { name: "Search conversations to forward" })
    .fill("Archived Forward Recipient");
  await expect(dialog.getByText("Archived Forward Recipient", { exact: false })).toBeVisible();
  await dialog.getByRole("textbox", { name: "Search conversations to forward" })
    .fill("Other Number Recipient");
  await expect(dialog.getByText("Other Number Recipient", { exact: false })).toHaveCount(0);

  await dialog.getByRole("button", { name: "Close forward message" }).click();
  expectNoUnexpectedApi(apiState);
});

test("staff can record preview and send voice from the inline WhatsApp-style composer", async ({ page }) => {
  const apiState = await installApi(page);

  await page.goto("/inbox");
  await openInboxConversation(page);

  await page.getByRole("button", { name: "Record a voice message" }).click();
  await expect(page.getByRole("button", { name: "Cancel voice recording" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop voice recording" })).toBeVisible();

  await page.getByRole("button", { name: "Stop voice recording" }).click();

  await expect(page.getByRole("button", { name: "Play voice preview" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Discard voice message" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send voice message" })).toBeVisible();

  await page.getByRole("button", { name: "Send voice message" }).click();

  await expect(page.getByRole("button", { name: "Send voice message" })).toHaveCount(0);
  expect(apiState.voiceRequests).toHaveLength(1);
  expect(apiState.voiceRequests[0].contactId).toBe(101);
  expect(apiState.voiceRequests[0].contentType).toMatch(/^multipart\/form-data; boundary=/);
  expect(apiState.voiceRequests[0].raw).toContain('filename="voice-recording.webm"');
  expect(
    await page.evaluate(() => window.__realtimeMediaTest.getUserMediaCalls())
  ).toBe(1);
  expectNoUnexpectedApi(apiState);
});

test("closed WhatsApp reply window blocks image selection and voice recording", async ({ page }) => {
  const old = isoAgo(26);
  const apiState = await installApi(page, {
    initialConversations: [
      conversation({
        latestInboundAt: old,
        lastMessageAt: old,
      }),
    ],
  });

  await page.goto("/inbox");
  await openInboxConversation(page);

  await expect(page.getByText("Reply window closed", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Attach photo, video, or file" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Send message" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Record a voice message" })).toHaveCount(0);

  const input = page.locator('input[type="file"][accept*="image/*"]');
  await input.setInputFiles(imagePayload("blocked-photo.png"));

  await expect(page.getByAltText("Selected attachment")).toHaveCount(0);
  expect(apiState.mediaRequests).toEqual([]);
  expect(apiState.voiceRequests).toEqual([]);
  expect(
    await page.evaluate(() => window.__realtimeMediaTest.getUserMediaCalls())
  ).toBe(0);
  expectNoUnexpectedApi(apiState);
});

test("stalled mandatory JPEG preparation clears safely and leaves the composer usable", async ({ page }) => {
  const apiState = await installApi(page);
  await page.goto("/inbox");
  await openInboxConversation(page);
  await page.evaluate(() => { window.createImageBitmap = () => new Promise(() => {}); });
  await page.locator('input[type="file"][accept*="image/*"]').setInputFiles(progressiveJpegPayload("stalled.jpeg"));
  await expect(page.getByText("Preparing…", { exact: true })).toBeVisible();
  await expect(page.getByText(/Image preparation took too long/)).toBeVisible({ timeout: 15000 });
  await expect(page.getByAltText("Selected attachment")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Attach photo, video, or file" })).toBeEnabled();
  expect(apiState.mediaRequests).toHaveLength(0);
  expectNoUnexpectedApi(apiState);
});

test("optional compression can time out and send the valid original PNG", async ({ page }) => {
  const apiState = await installApi(page);
  await page.goto("/inbox");
  await openInboxConversation(page);
  await page.evaluate(() => { window.createImageBitmap = () => new Promise(() => {}); });
  await page.locator('input[type="file"][accept*="image/*"]').setInputFiles({
    name: "large.png", mimeType: "image/png", buffer: Buffer.concat([ONE_PIXEL_PNG, Buffer.alloc(1600000)]),
  });
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled({ timeout: 3000 });
  await page.getByRole("button", { name: "Send message" }).click();
  await expect.poll(() => apiState.mediaRequests.length).toBe(1);
  expectNoUnexpectedApi(apiState);
});

function playbackFixture(testInfo) {
  // Linux Playwright Chromium does not ship the proprietary H.264 decoder.
  // Use real VP8 WebM there; iPhone/iPad WebKit exercise the real H.264 MP4.
  const chromium = testInfo.project.name === "desktop-chromium";
  return chromium
    ? { body: SHORT_VP8_WEBM, mime: "video/webm" }
    : { body: SHORT_H264_MP4, mime: "video/mp4" };
}

async function serveTinyVideo(route, { body, mime }) {
  const rangeHeader = route.request().headers().range;
  const match = /^bytes=([0-9]+)-([0-9]*)$/.exec(rangeHeader || "");
  const start = match ? Number(match[1]) : 0;
  const end = match && match[2] ? Math.min(Number(match[2]), body.length - 1) : body.length - 1;
  const bytes = body.subarray(start, end + 1);
  await route.fulfill({
    status: match ? 206 : 200,
    headers: {
      "content-type": mime,
      "accept-ranges": "bytes",
      "content-length": String(bytes.length),
      ...(match ? { "content-range": `bytes ${start}-${end}/${body.length}` } : {}),
    },
    body: bytes,
  });
}

test("historical Inbox videos fetch only when staff explicitly plays real video", async ({ page }, testInfo) => {
  const fixture = playbackFixture(testInfo);
  const mediaGets = [];
  const apiState = await installApi(page, {
    initialMessagesByContact: new Map([[101, [
      inboundMessage({ id: 1 }),
      { ...inboundMessage({ id: 81, content: "Treatment explanation video" }),
        media_mime_type: fixture.mime, has_media_attachment: true },
      { ...inboundMessage({ id: 82, content: "Customer testimonial video" }),
        media_mime_type: fixture.mime, has_media_attachment: true },
    ]]]),
  });

  await page.route("**/api/conversations/101/messages/*/media**", async (route) => {
    mediaGets.push(new URL(route.request().url()).pathname);
    await serveTinyVideo(route, fixture);
  });
  await page.goto("/inbox");
  await openInboxConversation(page);

  const videos = page.locator('section[aria-label="Conversation with Alex Customer"] video');
  const play = page.getByRole("button", { name: "Play video" });
  await expect(videos).toHaveCount(2);
  await expect(play).toHaveCount(2);
  await expect(videos.nth(0)).not.toHaveAttribute("src", /.+/);
  await expect(videos.nth(1)).not.toHaveAttribute("src", /.+/);
  await page.waitForTimeout(300);
  expect(mediaGets).toEqual([]);

  await play.first().click();
  await expect(videos.nth(0)).toHaveAttribute("src", "/api/conversations/101/messages/81/media");
  await expect.poll(() => mediaGets.some((path) => path.endsWith("/81/media"))).toBe(true);
  await expect.poll(() => videos.nth(0).evaluate((element) => element.readyState)).toBeGreaterThan(1);
  await expect.poll(() => videos.nth(0).evaluate((element) => element.currentTime)).toBeGreaterThan(0);
  await expect(videos.nth(0)).toHaveJSProperty("controls", true);
  // A long-paused/expired signed link can stall instead of emitting error.
  // Explicit Reload must always renew the authenticated redirect on click.
  await page.getByRole("button", { name: "Reload video" }).first().click();
  await expect.poll(() => mediaGets.filter((path) => path.endsWith("/81/media")).length)
    .toBeGreaterThanOrEqual(2);
  await expect(videos.nth(0)).toHaveAttribute("src", /playbackAttempt=1/);
  expect(mediaGets.some((path) => path.endsWith("/82/media"))).toBe(false);
  await expect(videos.nth(1)).not.toHaveAttribute("src", /.+/);
  await expect(play).toHaveCount(1);
  expectNoUnexpectedApi(apiState);
});

test("failed historical Inbox video shows Retry and does not fetch other videos", async ({ page }, testInfo) => {
  const fixture = playbackFixture(testInfo);
  let attempts = 0;
  const requestedIds = [];
  const apiState = await installApi(page, {
    initialMessagesByContact: new Map([[101, [
      { ...inboundMessage({ id: 81, content: "Video to retry" }),
        media_mime_type: fixture.mime, has_media_attachment: true },
      { ...inboundMessage({ id: 82, content: "Other video" }),
        media_mime_type: fixture.mime, has_media_attachment: true },
    ]]]),
  });
  // Signed-link refresh adds a query parameter; the fixture must intercept it.
  await page.route("**/api/conversations/101/messages/*/media**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    requestedIds.push(pathname);
    if (pathname.endsWith("/81/media") && attempts++ === 0) {
      return route.fulfill({ status: 503, contentType: "text/plain", body: "temporary failure" });
    }
    return serveTinyVideo(route, fixture);
  });

  await page.goto("/inbox");
  await openInboxConversation(page);
  expect(requestedIds).toEqual([]);
  await page.getByRole("button", { name: "Play video" }).first().click();
  await expect(page.getByRole("button", { name: "Retry video" })).toBeVisible();
  await page.getByRole("button", { name: "Retry video" }).click();
  const first = page.locator('section[aria-label="Conversation with Alex Customer"] video').first();
  await expect.poll(() => first.evaluate((element) => element.readyState)).toBeGreaterThan(1);
  await expect(page.getByRole("button", { name: "Retry video" })).toHaveCount(0);
  expect(requestedIds.filter((path) => path.endsWith("/81/media")).length).toBeGreaterThanOrEqual(2);
  expect(requestedIds.some((path) => path.endsWith("/82/media"))).toBe(false);
  expectNoUnexpectedApi(apiState);
});

test("video compatibility fallback explicitly requests Render without preloading other videos", async ({ page }, testInfo) => {
  const fixture = playbackFixture(testInfo);
  const requests = [];
  const apiState = await installApi(page, {
    initialMessagesByContact: new Map([[101, [
      { ...inboundMessage({ id: 81, content: "Historical video" }),
        media_mime_type: fixture.mime, has_media_attachment: true },
      { ...inboundMessage({ id: 82, content: "Other video" }),
        media_mime_type: fixture.mime, has_media_attachment: true },
    ]]]),
  });
  await page.route("**/api/conversations/101/messages/*/media**", async (route) => {
    const requestedUrl = new URL(route.request().url());
    requests.push(requestedUrl);
    if (requestedUrl.pathname.endsWith("/81/media") &&
        requestedUrl.searchParams.get("delivery") !== "proxy") {
      return route.fulfill({ status: 403, contentType: "text/plain", body: "signed link expired" });
    }
    return serveTinyVideo(route, fixture);
  });
  await page.goto("/inbox");
  await openInboxConversation(page);
  expect(requests).toHaveLength(0);
  await page.getByRole("button", { name: "Play video" }).first().click();
  await expect(page.getByRole("button", { name: "Use compatibility playback" })).toBeVisible();
  await page.getByRole("button", { name: "Use compatibility playback" }).click();
  const player = page.locator('section[aria-label="Conversation with Alex Customer"] video').first();
  await expect.poll(() => player.evaluate((v) => v.readyState)).toBeGreaterThan(1);
  await expect.poll(() => player.evaluate((v) => v.currentTime)).toBeGreaterThan(0);
  expect(requests.some((url) => url.pathname.endsWith("/81/media") &&
    url.searchParams.get("delivery") === "proxy")).toBe(true);
  expect(requests.some((url) => url.pathname.endsWith("/82/media"))).toBe(false);
  expectNoUnexpectedApi(apiState);
});

test("signed R2 redirect streams video cross-origin without fetching Render video bytes", async ({ page }, testInfo) => {
  const fixture = playbackFixture(testInfo);
  let renderRequests = 0;
  const directRanges = [];
  const apiState = await installApi(page, {
    initialMessagesByContact: new Map([[101, [
      { ...inboundMessage({ id: 81, content: "R2 history video" }),
        media_mime_type: fixture.mime, has_media_attachment: true },
      { ...inboundMessage({ id: 82, content: "Unplayed history video" }),
        media_mime_type: fixture.mime, has_media_attachment: true },
    ]]]),
  });

  // Playwright route.fulfill rejects 302 responses, so use a real local HTTP
  // server for the signed redirect and byte-range media. This exercises the
  // actual cross-origin browser path in Chromium and iOS/iPad WebKit.
  const server = createServer((req, res) => {
    if (req.url?.startsWith("/redirect")) {
      res.writeHead(302, {
        Location: `http://127.0.0.1:${server.address().port}/clip?X-Amz-Signature=fixture`,
        "Cache-Control": "private, no-store",
        "Referrer-Policy": "no-referrer",
      });
      res.end();
      return;
    }
    if (!req.url?.startsWith("/clip")) {
      res.writeHead(404);
      res.end();
      return;
    }
    directRanges.push(req.headers.range || null);
    const match = /^bytes=([0-9]+)-([0-9]*)$/.exec(req.headers.range || "");
    const start = match ? Number(match[1]) : 0;
    const end = match && match[2]
      ? Math.min(Number(match[2]), fixture.body.length - 1)
      : fixture.body.length - 1;
    const bytes = fixture.body.subarray(start, end + 1);
    res.writeHead(match ? 206 : 200, {
      "Access-Control-Allow-Origin": "http://127.0.0.1:4173",
      "Access-Control-Allow-Methods": "GET, HEAD",
      "Access-Control-Allow-Headers": "Range",
      "Access-Control-Expose-Headers": "Accept-Ranges, Content-Range",
      "Content-Type": fixture.mime,
      "Accept-Ranges": "bytes",
      "Content-Length": String(bytes.length),
      ...(match ? { "Content-Range": `bytes ${start}-${end}/${fixture.body.length}` } : {}),
    });
    res.end(bytes);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const redirectUrl = `http://127.0.0.1:${server.address().port}/redirect`;
    await page.route("**/api/conversations/101/messages/*/media**", (route) => {
      renderRequests++;
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.endsWith("/82/media")) throw new Error("Unplayed video requested");
      // Chromium has intermittent failures with route.continue({ url })
      // followed by a cross-origin 302. Fulfill the actual 302 in Chromium;
      // WebKit must use a real network redirect because it rejects fulfilled
      // 3xx responses. Both paths still stream from the separate HTTP server.
      if (testInfo.project.name === "desktop-chromium") {
        return route.fulfill({
          status: 302,
          headers: {
            Location: `http://127.0.0.1:${server.address().port}/clip?X-Amz-Signature=fixture`,
            "Cache-Control": "private, no-store",
            "Referrer-Policy": "no-referrer",
          },
        });
      }
      return route.continue({ url: redirectUrl });
    });

    await page.goto("/inbox");
    await openInboxConversation(page);
    expect(renderRequests).toBe(0);
    expect(directRanges).toEqual([]);
    await page.getByRole("button", { name: "Play video" }).first().click();
    const player = page.locator('section[aria-label="Conversation with Alex Customer"] video').first();
    await expect.poll(() => player.evaluate((video) => video.readyState)).toBeGreaterThan(1);
    expect(renderRequests).toBeGreaterThanOrEqual(1);
    // Short files may be fetched entirely (not with Range) by iPad WebKit.
    // Independently confirm that the signed media endpoint supports 206 and
    // that the browser can seek after receiving the cross-origin redirect.
    const rangeResponse = await fetch(`http://127.0.0.1:${server.address().port}/clip?X-Amz-Signature=fixture`, {
      headers: { Range: "bytes=0-2" },
    });
    expect(rangeResponse.status).toBe(206);
    expect(rangeResponse.headers.get("content-range")).toBe(`bytes 0-2/${fixture.body.length}`);
    expect((await rangeResponse.arrayBuffer()).byteLength).toBe(3);
    await player.evaluate((video) => {
      video.pause();
      video.currentTime = 0.5;
    });
    await expect.poll(() => player.evaluate((video) => video.currentTime)).toBeGreaterThan(0.25);
    expect(await player.getAttribute("src")).toBe("/api/conversations/101/messages/81/media");
    expectNoUnexpectedApi(apiState);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("receipt and pipeline bursts share one summary without refetching loaded messages", async ({ page }) => {
  const sent = outboundMessage();
  const apiState = await installApi(page, {
    initialMessagesByContact: new Map([[101, [inboundMessage(), sent]]]),
  });
  await page.goto("/inbox");
  await openInboxConversation(page);
  await expect(page.getByLabel("Sent")).toBeVisible();
  const beforeMessages = apiState.getMessageFetchCount(101);
  const beforeSummary = apiState.getSummaryFetches();
  const beforeList = apiState.getListFetches();
  const attributionCount = () => apiState.calls.filter(call => call.path.endsWith("/attribution")).length;
  const beforeAttribution = attributionCount();
  await page.evaluate(({id, wamid}) => {
    const emit = window.__realtimeMediaTest.emit;
    emit("pipeline_changed", {contactId:101, leadId:987});
    emit("conversation_changed", {contactId:101, messageId:id, whatsappMessageId:wamid,
      deliveryStatus:"read", deliveryError:null, reason:"delivery_status"});
    emit("pipeline_changed", {contactId:101, leadId:987});
  }, {id:sent.id, wamid:sent.whatsapp_message_id});
  await expect(page.getByLabel("Read")).toBeVisible();
  await expect.poll(attributionCount).toBe(beforeAttribution + 1);
  await page.waitForTimeout(500);
  expect(apiState.getSummaryFetches()).toBe(beforeSummary + 1);
  expect(apiState.getMessageFetchCount(101)).toBe(beforeMessages);
  expect(apiState.getListFetches()).toBe(beforeList);
  expectNoUnexpectedApi(apiState);
});

test("a receipt cannot discard a pending new message or unknown permission refresh", async ({ page }) => {
  const sent = outboundMessage();
  const apiState = await installApi(page, {
    initialMessagesByContact: new Map([[101, [inboundMessage(), sent]]]),
  });
  await page.goto("/inbox");
  await openInboxConversation(page);
  await expect(page.getByLabel("Sent")).toBeVisible();
  apiState.addMessage(101, inboundMessage({id:3, content:"New customer reply during receipt burst"}));
  const receipt = {contactId:101, messageId:sent.id, whatsappMessageId:sent.whatsapp_message_id,
    deliveryStatus:"read", deliveryError:null, reason:"delivery_status"};
  await page.evaluate((receipt) => {
    const emit = window.__realtimeMediaTest.emit;
    emit("conversation_changed", {contactId:101, reason:"message"});
    emit("conversation_changed", receipt);
    emit("pipeline_changed", {contactId:101});
  }, receipt);
  await expect(page.getByRole("region", {name:"Conversation with Alex Customer"})
    .getByText("New customer reply during receipt burst", {exact:true})).toBeVisible();
  const beforeList = apiState.getListFetches();
  const beforeMessages = apiState.getMessageFetchCount(101);
  await page.evaluate((receipt) => {
    const emit = window.__realtimeMediaTest.emit;
    emit("pipeline_changed", {});
    emit("pipeline_changed", null);
    emit("conversation_changed", {});
    emit("conversation_changed", receipt);
  }, receipt);
  await expect.poll(() => apiState.getListFetches()).toBeGreaterThan(beforeList);
  await expect.poll(() => apiState.getMessageFetchCount(101)).toBeGreaterThan(beforeMessages);
  expectNoUnexpectedApi(apiState);
});

test("redacted pipeline-only events recheck access without extra message or delivery reads", async ({ page }) => {
  const sent = outboundMessage();
  const apiState = await installApi(page, {
    initialMessagesByContact: new Map([[101, [inboundMessage(), sent]]]),
  });
  await page.goto("/inbox");
  await openInboxConversation(page);
  await expect(page.getByLabel("Sent")).toBeVisible();
  const attributionCount = () => apiState.calls.filter(call => call.path.endsWith("/attribution")).length;
  const deliveryCount = () => apiState.calls.filter(call => call.path.endsWith("/delivery-statuses")).length;

  for (const payload of [{}, null]) {
    const before = {list:apiState.getListFetches(), summary:apiState.getSummaryFetches(),
      messages:apiState.getMessageFetchCount(101), attribution:attributionCount(), delivery:deliveryCount()};
    await page.evaluate(payload => window.__realtimeMediaTest.emit("pipeline_changed", payload), payload);
    await expect.poll(attributionCount).toBe(before.attribution + 1);
    await page.waitForTimeout(500);
    expect(apiState.getListFetches()).toBe(before.list + 1);
    expect(apiState.getSummaryFetches()).toBe(before.summary);
    expect(apiState.getMessageFetchCount(101)).toBe(before.messages);
    expect(deliveryCount()).toBe(before.delivery);
  }

  // Revoking access must still remove the open conversation, even though
  // pipeline-only events no longer reload its messages.
  apiState.getConversations().splice(0);
  await page.evaluate(() => window.__realtimeMediaTest.emit("pipeline_changed", {}));
  await expect(page.getByRole("region", {name:"Conversation with Alex Customer"})).toHaveCount(0);
  expectNoUnexpectedApi(apiState);
});

test("hidden Inbox defers live reads then restores messages, edits and access on return", async ({page}) => {
 const apiState=await installApi(page,{initialMessagesByContact:new Map([[101,[inboundMessage(),outboundMessage()]]])});
 await page.goto('/inbox');await openInboxConversation(page);
 await expect(page.getByLabel('Sent')).toBeVisible();
 const counts=()=>({list:apiState.getListFetches(),summary:apiState.getSummaryFetches(),messages:apiState.getMessageFetchCount(101),
  detail:apiState.calls.filter(c=>c.path.endsWith('/delivery-statuses')||c.path.endsWith('/attribution')||c.path.endsWith('/updates')).length});
 await page.evaluate(()=>{
  window.__testVisibility='hidden';
  Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>window.__testVisibility});
  document.dispatchEvent(new Event('visibilitychange'));
 });
 const before=counts();
 apiState.addMessage(101,inboundMessage({id:3,content:'Reply received while tab was hidden'}));
 apiState.getMessages(101)[0].content='Customer edited the earlier message';
 await page.evaluate(()=>{
  const emit=window.__realtimeMediaTest.emit;
  for(let i=0;i<12;i++){
   emit('conversation_changed',{contactId:101,reason:'message'});
   emit('pipeline_changed',{});
   emit('inbox_latest_ad_changed',{});
  }
  emit('conversation_changed',{reason:'message_mutation'});
 });
 await page.waitForTimeout(700);
 expect(counts()).toEqual(before);
 await page.evaluate(()=>{window.__testVisibility='visible';document.dispatchEvent(new Event('visibilitychange'));});
 const thread=page.getByRole('region',{name:'Conversation with Alex Customer'});
 await expect(thread.getByText('Reply received while tab was hidden',{exact:true})).toBeVisible();
 await expect(thread.getByText('Customer edited the earlier message',{exact:true})).toBeVisible();
 await expect.poll(()=>apiState.getListFetches()).toBe(before.list+1);
 // A later hidden permission change still removes the cached open thread.
 await page.evaluate(()=>{window.__testVisibility='hidden';document.dispatchEvent(new Event('visibilitychange'));});
 apiState.getConversations().splice(0);
 await page.evaluate(()=>window.__realtimeMediaTest.emit('pipeline_changed',{}));
 await page.waitForTimeout(350);
 await page.evaluate(()=>{window.__testVisibility='visible';document.dispatchEvent(new Event('visibilitychange'));});
 await expect(thread).toHaveCount(0);
 expectNoUnexpectedApi(apiState);
});

async function setInboxVisibility(page, visibility) {
 await page.evaluate(value=>{
  window.__testVisibility=value;
  Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>window.__testVisibility});
  document.dispatchEvent(new Event('visibilitychange'));
 },visibility);
}

test('hidden Inbox only refreshes changed data and skips unchanged tab switches',async({page})=>{
 const apiState=await installApi(page,{initialConversations:[conversation(),conversation({contactId:202,name:'Bella Customer'})]});
 await page.goto('/inbox');await openInboxConversation(page);
 await expect(page.getByRole('region',{name:'Conversation with Alex Customer'})
  .getByText('Hi, I would like to know more.',{exact:true})).toBeVisible();
 await expect.poll(()=>apiState.calls.filter(c=>c.path.endsWith('/attribution')).length).toBeGreaterThan(0);
 const counts=()=>({list:apiState.getListFetches(),summary:apiState.getSummaryFetches(),messages:apiState.getMessageFetchCount(101),
  attribution:apiState.calls.filter(c=>c.path.endsWith('/attribution')).length,
  delivery:apiState.calls.filter(c=>c.path.endsWith('/delivery-statuses')).length,
  updates:apiState.calls.filter(c=>c.path.endsWith('/updates')).length});
 const initial=counts();
 for(let n=0;n<2;n++){
  await setInboxVisibility(page,'hidden');await setInboxVisibility(page,'visible');await page.waitForTimeout(350);
 }
 expect(counts()).toEqual(initial);
 // Ad enrichment only reloads attribution, with no list or thread reads.
 await setInboxVisibility(page,'hidden');
 await page.evaluate(()=>window.__realtimeMediaTest.emit('inbox_latest_ad_changed',{contactId:101}));
 await page.waitForTimeout(350);expect(counts()).toEqual(initial);
 await setInboxVisibility(page,'visible');
 await expect.poll(()=>counts().attribution).toBe(initial.attribution+1);
 expect(counts()).toEqual({...initial,attribution:initial.attribution+1});
 // Another contact's message refreshes only its authorized summary.
 const beforeOther=counts();
 await setInboxVisibility(page,'hidden');
 await page.evaluate(()=>window.__realtimeMediaTest.emit('conversation_changed',{contactId:202,reason:'message'}));
 await setInboxVisibility(page,'visible');
 await expect.poll(()=>counts().summary).toBe(beforeOther.summary+1);
 expect(counts()).toEqual({...beforeOther,summary:beforeOther.summary+1});
 // Redacted permission/pipeline changes retain a full list/access check,
 // without reloading the selected thread's unchanged messages.
 const beforePipeline=counts();
 await setInboxVisibility(page,'hidden');
 await page.evaluate(()=>window.__realtimeMediaTest.emit('pipeline_changed',{}));
 await setInboxVisibility(page,'visible');
 await expect.poll(()=>counts().attribution).toBe(beforePipeline.attribution+1);
 expect(counts()).toEqual({...beforePipeline,list:beforePipeline.list+1,attribution:beforePipeline.attribution+1});
 expectNoUnexpectedApi(apiState);
});

test('hidden Inbox preserves a queued read and catches missed events on reconnect',async({page})=>{
 const apiState=await installApi(page);
 await page.goto('/inbox');await openInboxConversation(page);
 await expect(page.getByRole('region',{name:'Conversation with Alex Customer'})
  .getByText('Hi, I would like to know more.',{exact:true})).toBeVisible();
 await expect.poll(()=>apiState.calls.filter(c=>c.path.endsWith('/attribution')).length).toBeGreaterThan(0);
 const before=apiState.getMessageFetchCount(101);
 apiState.addMessage(101,inboundMessage({id:3,content:'Queued before hiding'}));
 await page.evaluate(()=>{
  window.__realtimeMediaTest.emit('conversation_changed',{contactId:101,reason:'message'});
  window.__testVisibility='hidden';
  Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>window.__testVisibility});
  document.dispatchEvent(new Event('visibilitychange'));
 });
 await page.waitForTimeout(350);expect(apiState.getMessageFetchCount(101)).toBe(before);
 await setInboxVisibility(page,'visible');
 const thread=page.getByRole('region',{name:'Conversation with Alex Customer'});
 await expect(thread.getByText('Queued before hiding',{exact:true})).toBeVisible();
 await setInboxVisibility(page,'hidden');
 const beforeReconnect=apiState.getListFetches();
 apiState.addMessage(101,inboundMessage({id:4,content:'Missed during disconnection'}));
 apiState.getMessages(101)[0].content='Edit missed during disconnection';
 await page.evaluate(()=>window.__realtimeMediaTest.reconnect());
 await page.waitForTimeout(350);expect(apiState.getListFetches()).toBe(beforeReconnect);
 await setInboxVisibility(page,'visible');
 await expect(thread.getByText('Missed during disconnection',{exact:true})).toBeVisible();
 await expect(thread.getByText('Edit missed during disconnection',{exact:true})).toBeVisible();
 expect(apiState.getListFetches()).toBe(beforeReconnect+1);
 expectNoUnexpectedApi(apiState);
});

test("slow summary preserves later events without overlapping refreshes",async({page})=>{
  const apiState=await installApi(page);
  await page.goto("/inbox");await openInboxConversation(page);
  await expect(page.getByRole("region",{name:"Conversation with Alex Customer"}).getByText("Hi, I would like to know more.",{exact:true})).toBeVisible();
  const before=apiState.getSummaryFetches();
  apiState.queueDelayedSummary(apiState.getConversations()[0],1200);
  await emitRealtime(page,{contactId:101,reason:"contact_state",inboxPresentationOnly:true});
  await expect.poll(()=>apiState.getSummaryFetches()).toBe(before+1);
  apiState.addMessage(101,inboundMessage({id:3,content:"Arrived during slow summary"}));
  await page.evaluate(()=>{for(let i=0;i<5;i++)window.__realtimeMediaTest.emit("conversation_changed",{contactId:101,reason:"message"});});
  await page.waitForTimeout(350);expect(apiState.getSummaryFetches()).toBe(before+1);
  await expect(page.getByRole("region",{name:"Conversation with Alex Customer"}).getByText("Arrived during slow summary",{exact:true})).toBeVisible();
  await expect.poll(()=>apiState.getSummaryFetches()).toBe(before+2);
  expectNoUnexpectedApi(apiState);
});
test("failed summary waits for sibling before authorized fallback",async({page})=>{
  const second=conversation({contactId:202,name:"Bella Customer"});
  const apiState=await installApi(page,{initialConversations:[conversation(),second]});
  await page.goto("/inbox");await openInboxConversation(page);
  await expect(page.getByRole("region",{name:"Conversation with Alex Customer"}).getByText("Hi, I would like to know more.",{exact:true})).toBeVisible();
  const beforeList=apiState.getListFetches(),beforeSummary=apiState.getSummaryFetches();
  apiState.queueDelayedSummary({error:"temporary unavailable"},0,503,101);
  apiState.queueDelayedSummary(second,1200,200,202);
  apiState.addMessage(101,inboundMessage({id:3,content:"Recovered after partial failure"}));
  await page.evaluate(()=>{const emit=window.__realtimeMediaTest.emit;
    emit("conversation_changed",{contactId:101,reason:"message"});
    emit("conversation_changed",{contactId:202,reason:"message"});
  });
  await expect.poll(()=>apiState.getSummaryFetches()).toBe(beforeSummary+2);
  await page.waitForTimeout(300);expect(apiState.getListFetches()).toBe(beforeList);
  await expect.poll(()=>apiState.getListFetches()).toBe(beforeList+1);
  await expect(page.getByRole("region",{name:"Conversation with Alex Customer"}).getByText("Recovered after partial failure",{exact:true})).toBeVisible();
  expectNoUnexpectedApi(apiState);
});
test("hidden read/name changes refresh summary without message reads",async({page})=>{
  const apiState=await installApi(page);
  await page.goto("/inbox");await openInboxConversation(page);
  await expect(page.getByRole("region",{name:"Conversation with Alex Customer"}).getByText("Hi, I would like to know more.",{exact:true})).toBeVisible();
  const before=apiState.getMessageFetchCount(101),summary=apiState.getSummaryFetches();
  await setInboxVisibility(page,"hidden");
  await emitRealtime(page,{contactId:101,reason:"contact_state",inboxPresentationOnly:true});
  await page.waitForTimeout(350);expect(apiState.getSummaryFetches()).toBe(summary);
  await setInboxVisibility(page,"visible");
  await expect.poll(()=>apiState.getSummaryFetches()).toBe(summary+1);
  await page.waitForTimeout(350);expect(apiState.getMessageFetchCount(101)).toBe(before);
  expectNoUnexpectedApi(apiState);
});

test("failed authorized list refresh retries once and recovers a missed incoming message",async({page})=>{
  const apiState=await installApi(page);
  await page.goto("/inbox");await openInboxConversation(page);
  const thread=page.getByRole("region",{name:"Conversation with Alex Customer"});
  await expect(thread.getByText("Hi, I would like to know more.",{exact:true})).toBeVisible();
  const before=apiState.getListFetches();
  apiState.queueDelayedList({error:"temporary failure"},0,503);
  apiState.addMessage(101,inboundMessage({id:3,content:"Recovered without a second live event"}));
  await emitRealtime(page,{});
  await expect.poll(()=>apiState.getListFetches()).toBe(before+1);
  await expect(thread.getByText("Recovered without a second live event",{exact:true})).toHaveCount(0);
  await expect(thread.getByText("Recovered without a second live event",{exact:true})).toBeVisible({timeout:10000});
  await expect.poll(()=>apiState.getListFetches()).toBe(before+2);
  expectNoUnexpectedApi(apiState);
});

test("stalled summary read is aborted and the authorized fallback restores realtime Inbox",async({page})=>{
  // Accelerate only the explicit Inbox read timeout. Simulate a browser fetch
  // that never receives headers, but respects the real AbortSignal.
  await page.addInitScript(()=>{
    const originalFetch=window.fetch.bind(window),originalTimer=window.setTimeout.bind(window);
    window.__stallInboxSummary=false;
    window.__summaryAbortCount=0;
    window.setTimeout=(fn,ms,...args)=>originalTimer(fn,
      window.__stallInboxSummary && ms===15000 ? 250 : ms,...args);
    window.fetch=(input,options)=>{
      if(window.__stallInboxSummary && typeof input==="string" && input.endsWith("/conversations/101/summary")){
        return new Promise((_,reject)=>options.signal.addEventListener("abort",()=>{
          window.__stallInboxSummary=false;
          window.__summaryAbortCount++;
          reject(new DOMException("Aborted","AbortError"));
        },{once:true}));
      }
      return originalFetch(input,options);
    };
  });
  const apiState=await installApi(page);
  await page.goto("/inbox");await openInboxConversation(page);
  const thread=page.getByRole("region",{name:"Conversation with Alex Customer"});
  await expect(thread.getByText("Hi, I would like to know more.",{exact:true})).toBeVisible();
  const before=apiState.getListFetches();
  apiState.addMessage(101,inboundMessage({id:3,content:"Recovered after stalled summary"}));
  await page.evaluate(()=>{window.__stallInboxSummary=true;window.__realtimeMediaTest.emit("conversation_changed",{contactId:101,reason:"message"});});
  await expect.poll(()=>page.evaluate(()=>window.__summaryAbortCount)).toBe(1);
  await expect(thread.getByText("Recovered after stalled summary",{exact:true})).toBeVisible();
  await expect.poll(()=>apiState.getListFetches()).toBe(before+1);
  expectNoUnexpectedApi(apiState);
});
