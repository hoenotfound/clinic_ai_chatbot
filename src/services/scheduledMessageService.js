const contactsRepo = require("../db/contactsRepo");
const clinicConfig=require("../config/clinicConfig");
const {isNeutroAttentionScope}=require("../utils/neutroAttentionPolicy");
const messagesRepo = require("../db/messagesRepo");
const pipelineRepo = require("../db/pipelineRepo");
const scheduledRepo = require("../db/scheduledMessageRepo");
const conversationStore = require("../utils/conversationStore");
const realtimeEvents = require("../utils/realtimeEvents");
const { createAdaptiveWorkerTimer } = require("../utils/adaptiveWorkerTimer");
const { AI_HANDOFF_OWNER } = require("./aiHandoffService");
const channelMessaging = require("./channelMessagingService");
const whatsappPolicy = require("./whatsappPolicyService");
const { validateScheduledTime, getServiceWindowEndsAt } = require("./scheduledMessageRules");

// Kept as the retry delay/export for compatibility. Normal operation no longer
// polls every 30 seconds: the worker sleeps until the next scheduled row is due.
const CHECK_INTERVAL_MS = 30 * 1000;
const BATCH_SIZE = 25;
let sweepRunning = false;
let schedulerTimer = null;

function publishConversationChange(message, reason = "message") {
  if (!message) return;
  realtimeEvents.publish("conversation_changed", {
    contactId: message.contact_id,
    messageId: message.id,
    whatsappMessageId: message.whatsapp_message_id,
    deliveryStatus: message.delivery_status,
    deliveryError: message.delivery_error,
    reason,
  });
}

function publishScheduleChange(contactId) {
  realtimeEvents.publish("conversation_changed", {
    contactId,
    reason: "scheduled_message",
  });
}

async function failScheduledOwnership(item, contact, reason) {
  await scheduledRepo.markFailed(item.id, reason);
  await contactsRepo.setAttention(contact.id, true, reason).catch(() => {});
  publishScheduleChange(contact.id);
}

async function failBecauseAiOwnsConversation(item, contact) {
  return failScheduledOwnership(
    item,
    contact,
    "Scheduled message was not sent because this conversation is no longer in Staff mode. Take over the conversation and send or reschedule it."
  );
}

async function failBecauseAiHandoffNeedsStaff(item, contact) {
  return failScheduledOwnership(
    item,
    contact,
    "Scheduled message was not sent because the AI handed this conversation to staff for personal review. A staff member should reply directly before any later message is scheduled."
  );
}

async function processScheduledMessage(item) {
  const contact = await contactsRepo.getContactById(item.contact_id);
  if (!contact) {
    await scheduledRepo.markFailed(item.id, "Contact no longer exists.");
    return;
  }

  // Scheduled messages are staff actions. If staff returned the conversation
  // to AI before the due time, do not let an old staff message fire later and
  // conflict with a live AI conversation.
  if (contact.mode !== "human") {
    await failBecauseAiOwnsConversation(item, contact);
    return;
  }

  // AI handoff intentionally uses Staff mode to stop automated replies, but it
  // is not equivalent to a staff member actively owning the conversation yet.
  // Never allow an old scheduled sales message to fire into a complaint,
  // medical/safety escalation, or provider-failure handoff merely because the
  // AI pause changed mode from ai -> human.
  if (contact.takeover_by === AI_HANDOFF_OWNER) {
    await failBecauseAiHandoffNeedsStaff(item, contact);
    return;
  }

  const policy = await whatsappPolicy.checkFreeformAllowed(contact, new Date(), {
    purpose: "service",
  });
  if (!policy.allowed) {
    await scheduledRepo.markExpired(item.id, policy.message);
    await contactsRepo.setDeliveryAttention(
      contact.id,
      `Scheduled message not sent: ${policy.message}`
    );
    publishScheduleChange(contact.id);
    return;
  }

  const latestInboundAt = await scheduledRepo.getLatestInboundAt(contact.id);
  const windowEndsAt = getServiceWindowEndsAt(latestInboundAt);
  if (!latestInboundAt || !windowEndsAt || Date.now() >= windowEndsAt.getTime()) {
    await scheduledRepo.markExpired(
      item.id,
      "The customer-service reply window closed before this scheduled message could be sent."
    );
    await contactsRepo.setDeliveryAttention(
      contact.id,
      "A scheduled message expired because the customer-service reply window closed."
    );
    publishScheduleChange(contact.id);
    return;
  }

  // A scheduled message is not proof that staff reviewed the current
  // conversation. Neutro keeps unread state and unrelated attention intact.
  if(!isNeutroAttentionScope(contact,clinicConfig,process.env)){
    await contactsRepo.setAttention(contact.id, false);
    await contactsRepo.setUnread(contact.id, false);
  }

  const saved = await conversationStore.appendMessageForContact(
    contact.id,
    "assistant",
    item.content,
    null,
    item.scheduled_by_username || "Scheduled message"
  );
  await scheduledRepo.attachMessage(item.id, saved.id);
  publishConversationChange(saved, "message");

  let sendResult;
  try {
    const providerRecorder = messagesRepo.socialProviderAliasRecorder(
      saved.id,
      contact.channel
    );
    sendResult = await channelMessaging.sendText(
      contact,
      item.content,
      { ...(providerRecorder ? { onProviderMessageId: providerRecorder } : {}),
          currentMessageId: saved.id }
    );
  } catch (err) {
    console.error(`Scheduled message ${item.id} send failed:`, err);
    sendResult = { success: false, wamid: null, error: err?.message || "Send failed." };
  }

  const errorText = sendResult.error || channelMessaging.rejectedError(contact.channel);
  let finalMessage = saved;
  if (sendResult.wamid) {
    finalMessage = (await messagesRepo.setWhatsappMessageId(saved.id, sendResult.wamid)) || saved;
  } else if (!sendResult.success) {
    finalMessage =
      (await messagesRepo.setDeliveryStatusById(saved.id, "failed", errorText)) || saved;
  } else if (
    ["facebook", "instagram"].includes(contact.channel) &&
    sendResult.externalMessageId
  ) {
    finalMessage =
      (await messagesRepo.setSocialProviderMessageId(
        saved.id,
        `${contact.channel}:${sendResult.externalMessageId}`,
        null
      )) || saved;
  } else {
    // Social sends stay neutral because only WhatsApp uses the async
    // sent/delivered/read status pipeline.
    finalMessage =
      (await messagesRepo.setDeliveryStatusById(saved.id, null, null)) || saved;
  }
  publishConversationChange(finalMessage, "delivery_status");

  if (!sendResult.success) {
    await scheduledRepo.markFailed(item.id, errorText);
    await contactsRepo.setDeliveryAttention(contact.id, `Delivery failed: ${errorText}`, saved.id);
    publishScheduleChange(contact.id);
    return;
  }

  await scheduledRepo.markSent(item.id);
  try {
    await pipelineRepo.markContactedForContact(
      contact.id,
      item.scheduled_by_username || "Scheduled message"
    );
  } catch (err) {
    console.error(`Failed to mark scheduled-message contact ${contact.id} as contacted:`, err);
  }
  publishScheduleChange(contact.id);
}

async function runScheduledMessages() {
  if (sweepRunning) return { recoveredCount: 0, dueCount: 0, nextScheduledAt: null };
  sweepRunning = true;
  try {
    const recovered = await scheduledRepo.recoverStaleProcessing();
    for (const item of recovered) {
      if (item.message_id) {
        const message = await messagesRepo.setDeliveryStatusById(
          item.message_id,
          "unknown",
          item.failure_reason
        );
        publishConversationChange(message, "delivery_status");
      }
      await contactsRepo.setDeliveryAttention(item.contact_id, item.failure_reason);
      publishScheduleChange(item.contact_id);
    }

    const due = await scheduledRepo.claimDue(BATCH_SIZE);
    for (const item of due) {
      try {
        await processScheduledMessage(item);
      } catch (err) {
        console.error(`Failed to process scheduled message ${item.id}:`, err);
        await scheduledRepo.markFailed(item.id, "Unexpected scheduler error. Review before retrying.");
        await contactsRepo.setDeliveryAttention(
          item.contact_id,
          "A scheduled message failed unexpectedly and needs review."
        ).catch(() => {});
        publishScheduleChange(item.contact_id);
      }
    }

    // Include fresh processing leases in the next wake calculation. A Render
    // restart can happen after claimDue() but before delivery is confirmed; the
    // row must wake this worker when its existing stale-recovery grace expires.
    const nextScheduledAt = typeof scheduledRepo.getNextWorkerDueAt === "function"
      ? await scheduledRepo.getNextWorkerDueAt()
      : typeof scheduledRepo.getNextScheduledAt === "function"
        ? await scheduledRepo.getNextScheduledAt()
        : null;
    return {
      recoveredCount: recovered.length,
      dueCount: due.length,
      nextScheduledAt,
    };
  } catch (err) {
    console.error("Scheduled-message sweep failed:", err);
    throw err;
  } finally {
    sweepRunning = false;
  }
}

function delayUntilScheduledResult(result) {
  if (!result?.nextScheduledAt) return null;
  const timestamp = Date.parse(result.nextScheduledAt);
  if (Number.isNaN(timestamp)) return CHECK_INTERVAL_MS;
  return Math.max(0, timestamp - Date.now());
}

function wakeScheduledMessages(delayMs = 0) {
  return schedulerTimer?.wake(delayMs) || false;
}

function startScheduledMessages() {
  if (schedulerTimer && !schedulerTimer.state().stopped) {
    return () => schedulerTimer.stop();
  }

  schedulerTimer = createAdaptiveWorkerTimer({
    run: runScheduledMessages,
    delayForResult: delayUntilScheduledResult,
    errorRetryDelayMs: CHECK_INTERVAL_MS,
    label: "Scheduled-message worker",
  });
  return schedulerTimer.start();
}

// Create/edit/cancel routes already publish this event after their durable DB
// write. Recalculate the exact next wake immediately instead of waiting on a
// polling interval.
realtimeEvents.subscribe("conversation_changed", (payload) => {
  if (payload?.reason === "scheduled_message") wakeScheduledMessages(0);
});

function scheduleValidation({ scheduledFor, lastInboundAt, now = new Date() }) {
  return validateScheduledTime({ scheduledFor, lastInboundAt, now });
}

module.exports = {
  CHECK_INTERVAL_MS,
  failBecauseAiHandoffNeedsStaff,
  processScheduledMessage,
  runScheduledMessages,
  startScheduledMessages,
  wakeScheduledMessages,
  scheduleValidation,
};