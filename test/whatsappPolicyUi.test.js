const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("portal policy state distinguishes open, closed, never-contacted and opted-out WhatsApp chats", async () => {
  const { messagingPolicyStatus } = await import(
    "../portal-frontend/src/utils/whatsappPolicy.js"
  );
  const now = Date.parse("2026-09-03T12:00:00.000Z");

  const open = messagingPolicyStatus({
    channel: "whatsapp",
    latest_inbound_at: "2026-09-03T10:30:00.000Z",
  }, now);
  assert.equal(open.freeformAllowed, true);
  assert.match(open.label, /Reply available/);
  assert.equal(open.explanation, null);

  const closed = messagingPolicyStatus({
    channel: "whatsapp",
    latest_inbound_at: "2026-09-02T10:30:00.000Z",
  }, now);
  assert.equal(closed.code, "outside_customer_service_window");

  const neverMessaged = messagingPolicyStatus({ channel: "whatsapp" }, now);
  assert.equal(neverMessaged.code, "no_customer_message");

  const optedOut = messagingPolicyStatus({
    channel: "whatsapp",
    latest_inbound_at: "2026-09-03T11:00:00.000Z",
    whatsapp_opt_out_at: "2026-09-03T11:00:00.000Z",
  }, now);
  assert.equal(optedOut.code, "opted_out");
  assert.equal(optedOut.automatedAllowed, false);

  const marketingOptedOut = messagingPolicyStatus({
    channel: "whatsapp",
    latest_inbound_at: "2026-09-03T11:00:00.000Z",
    whatsapp_marketing_opt_out_at: "2026-09-03T10:30:00.000Z",
  }, now);
  assert.equal(marketingOptedOut.freeformAllowed, true);
  assert.equal(marketingOptedOut.marketingOptedOut, true);
  assert.equal(
    marketingOptedOut.marketingOptedOutAt,
    "2026-09-03T10:30:00.000Z"
  );

  const instagram = messagingPolicyStatus({
    channel: "instagram",
    human_agent_enabled: true,
    latest_inbound_at: "2026-09-02T10:30:00.000Z",
  }, now);
  assert.equal(instagram.applies, true);
  assert.equal(instagram.freeformAllowed, false);
  assert.equal(instagram.humanAgentAllowed, true);
  assert.equal(instagram.manualReplyAllowed, true);
  assert.equal(instagram.automatedAllowed, false);
  assert.equal(instagram.code, "human_agent_only");
  assert.match(instagram.label, /Staff reply only/);
  assert.equal(instagram.channelLabel, "Instagram");

  const instagramExpired = messagingPolicyStatus({
    channel: "instagram",
    human_agent_enabled: true,
    latest_inbound_at: "2026-08-20T10:30:00.000Z",
  }, now);
  assert.equal(instagramExpired.code, "outside_human_agent_window");
  assert.equal(instagramExpired.manualReplyAllowed, false);

  const facebookWithoutHumanAgent = messagingPolicyStatus({
    channel: "facebook",
    human_agent_enabled: false,
    latest_inbound_at: "2026-09-02T10:30:00.000Z",
  }, now);
  assert.equal(facebookWithoutHumanAgent.code, "outside_customer_service_window");
  assert.equal(facebookWithoutHumanAgent.humanAgentAllowed, false);
  assert.equal(facebookWithoutHumanAgent.manualReplyAllowed, false);

  const facebook = messagingPolicyStatus({
    channel: "facebook",
    latest_inbound_at: "2026-09-03T11:30:00.000Z",
  }, now);
  assert.equal(facebook.applies, true);
  assert.equal(facebook.freeformAllowed, true);
  assert.equal(facebook.channelLabel, "Facebook Messenger");

  const unsupported = messagingPolicyStatus({ channel: "telegram" }, now);
  assert.equal(unsupported.applies, false);
  assert.equal(unsupported.freeformAllowed, true);
  assert.equal(unsupported.manualReplyAllowed, true);
});

test("portal hides retry for policy failures but keeps ordinary delivery failures retryable", async () => {
  const { policyFailureExplanation } = await import(
    "../portal-frontend/src/utils/whatsappPolicy.js"
  );

  assert.match(
    policyFailureExplanation({ delivery_error: "WhatsApp send blocked because this customer opted out." }),
    /opted out/i
  );
  assert.match(
    policyFailureExplanation({ policy_code: "marketing_opted_out" }),
    /utility templates/i
  );
  assert.match(
    policyFailureExplanation({ delivery_error: "The 24-hour customer-service window has closed." }),
    /message again/i
  );
  const instagramFailure = policyFailureExplanation(
    { delivery_error: "Instagram send blocked because the 24-hour standard messaging window has closed." },
    "instagram"
  );
  assert.match(instagramFailure, /message again/i);
  assert.match(instagramFailure, /Instagram/);
  assert.doesNotMatch(instagramFailure, /WhatsApp/);
  assert.equal(
    policyFailureExplanation({ delivery_error: "Meta temporarily rejected the request." }),
    null
  );
});

test("Inbox and contact details expose policy guidance for standard-window channels", () => {
  const root = path.join(__dirname, "..");
  const inbox = fs.readFileSync(path.join(root, "portal-frontend/src/pages/Inbox.jsx"), "utf8");
  const details = fs.readFileSync(path.join(root, "portal-frontend/src/components/WhatsAppMessagingDetails.jsx"), "utf8");
  const contactsRepo = fs.readFileSync(path.join(root, "src/db/contactsRepo.js"), "utf8");
  const tools = fs.readFileSync(path.join(root, "portal-frontend/src/pages/Tools.jsx"), "utf8");
  const leadDrawer = fs.readFileSync(path.join(root, "portal-frontend/src/components/pipeline/LeadDrawer.jsx"), "utf8");
  const contactInsights = fs.readFileSync(path.join(root, "portal-frontend/src/components/ContactInsights.jsx"), "utf8");

  assert.doesNotMatch(inbox, /Sending unavailable\./);
  assert.match(inbox, /quietReplyAvailable/);
  assert.match(inbox, /manualReplyAllowed/);
  assert.match(contactsRepo, /human_agent_enabled: humanAgentChannelEnabled\(row\.channel\)/);
  assert.match(inbox, /Cannot retry/);
  assert.match(inbox, /must message the business before staff can send a normal reply/);
  assert.match(inbox, /whatsappTemplateNeedsOptIn/);
  assert.match(inbox, /WhatsApp opt-in is not recorded/);
  assert.match(inbox, /Record opt-in & choose template/);
  assert.match(details, /policy\.channelLabel} reply window/);
  assert.match(details, /Standard 24-hour reply-window status/);
  assert.match(details, /Opt-in date \/ source/);
  assert.match(details, /Opt-out date \/ source/);
  assert.match(details, /aria-expanded=\{expanded\}/);
  assert.match(details, /setExpanded\(false\)/);
  assert.match(details, /Marketing opt-out/);
  assert.match(details, /Opt-out recorded/);
  assert.match(contactInsights, /api\.updateLead\(lead\.id, patch\)/);
  assert.match(contactInsights, /temperatureLocked: true/);
  assert.match(contactInsights, /Allow AI updates/);
  assert.match(tools, /Messenger, and Instagram follow-ups/);
  assert.match(tools, /WhatsApp opt-outs remain a hard stop/);
  assert.match(leadDrawer, /CRM marketing consent/);
  assert.match(leadDrawer, /does not record the dedicated WhatsApp opt-in/);
});

test("staff send routes check channel policy before Staff Assist", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../src/routes/conversations.js"),
    "utf8"
  );
  const textRoute = source.slice(
    source.indexOf('router.post("/:contactId/messages",'),
    source.indexOf("function handleImageUpload")
  );
  const imageRoute = source.slice(
    source.indexOf('router.post("/:contactId/media",'),
    source.indexOf('router.post("/:contactId/voice",')
  );

  assert.ok(textRoute.indexOf("requireFreeformPolicy") < textRoute.indexOf("prepareStaffSend"));
  assert.ok(imageRoute.indexOf("requireFreeformPolicy") < imageRoute.indexOf("prepareStaffSend"));
  const helperStart = source.indexOf("async function prepareStaffSend");
  const helperEnd = source.indexOf("async function persistSendOutcome", helperStart);
  const helper = source.slice(helperStart, helperEnd);
  assert.match(helper, /aiReplyCancellation\.cancelForContact\(contact\)/);
  assert.doesNotMatch(helper, /contactsRepo\.takeOver/);
  assert.match(
    textRoute,
    /telegramImmediateAlertRepo\.withContactAlertLock\(\s*contact\.id,[\s\S]*prepareStaffSend\(\s*contact,\s*req\.session\.username\s*\)[\s\S]*appendMessageForContact/
  );
  assert.match(
    imageRoute,
    /telegramImmediateAlertRepo\.withContactAlertLock\(\s*contact\.id,[\s\S]*prepareStaffSend\(\s*contact,\s*req\.session\.username\s*\)[\s\S]*appendMessageForContact/
  );
  assert.match(
    textRoute,
    /requireFreeformPolicy\(contact, res, whatsappPolicy\.manualStaffPurpose\(contact\)\)/
  );
  assert.match(
    imageRoute,
    /requireFreeformPolicy\(contact, res, whatsappPolicy\.manualStaffPurpose\(contact\)\)/
  );
  assert.match(source, /message\.is_automated_follow_up !== true/);
  assert.match(source, /message\.is_automated_follow_up === true[\s\S]*\? "marketing"/);
  assert.match(source, /message\.is_scheduled_message !== true/);
  assert.match(source, /\? whatsappPolicy\.manualStaffPurpose\(contact\)/);
  assert.match(
    source,
    /socialProviderSendOptions\(message, contact, \{ \.\.\.options, skipCaption \}\)/
  );
  assert.match(source, /channelMessaging\.sendText/);
  assert.match(source, /channelMessaging\.sendImageBuffer/);
});
test("Inbox WhatsApp reply and image routes fail closed on invalid provider media state", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../src/routes/conversations.js"),
    "utf8"
  );
  const imageRoute = source.slice(
    source.indexOf('router.post("/:contactId/media",'),
    source.indexOf('router.post("/:contactId/voice",')
  );
  const replyHelper = source.slice(
    source.indexOf("async function resolveReplyTarget"),
    source.indexOf("function normalizeSingleByteRange")
  );

  assert.match(imageRoute, /WHATSAPP_IMAGE_MIME_TYPES/);
  assert.match(imageRoute, /WHATSAPP_IMAGE_MAX_BYTES/);
  assert.match(imageRoute, /unsupported_whatsapp_image_type/);
  assert.match(imageRoute, /whatsapp_image_too_large/);
  assert.match(imageRoute, /publish: false/);
  assert.match(imageRoute, /mediaStorage\.uploadMedia/);
  assert.match(imageRoute, /channelMessaging[\s\S]*\.sendImageBuffer/);
  assert.match(imageRoute, /Promise\.allSettled/);
  assert.match(imageRoute, /attachStoredMediaForContact/);
  assert.match(imageRoute, /for \(let attempt = 1; attempt <= 2 && !mediaAttached/);
  assert.match(imageRoute, /isR2RequestTimeoutError/);
  assert.match(imageRoute, /skipping immediate retry/);
  assert.match(imageRoute, /finishInboxMediaSend/);
  assert.match(source, /for \(let attempt = 1; attempt <= 2 && !finalMessage/);
  assert.match(source, /Provider send completed, but its delivery state could not be fully persisted/);
  assert.match(imageRoute, /delivery_unknown/);
  assert.match(imageRoute, /\[Inbox image timing\]/);
  assert.match(replyHelper, /target\.role !== "user"/);
  assert.match(replyHelper, /\["failed", "unknown"\]\.includes\(targetDeliveryStatus\)/);
});

test("Inbox image forwarding keeps normal photos inside R2", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../src/routes/conversations.js"),
    "utf8"
  );
  const storedSend = source.slice(
    source.indexOf("async function sendStoredMessage"),
    source.indexOf('router.get("/",')
  );
  const forwardRoute = source.slice(
    source.indexOf("async function forwardStoredMessage"),
    source.indexOf('router.post("/:contactId/messages",')
  );

  assert.match(forwardRoute, /getMessageForForward/);
  assert.doesNotMatch(forwardRoute, /getMessageForRetry/);
  assert.match(forwardRoute, /providerTempPromise/);
  assert.match(forwardRoute, /copyStoredMediaToTemporary/);
  assert.match(forwardRoute, /copyStoredMediaToMessage/);
  assert.ok(
    forwardRoute.indexOf("providerTempPromise") <
      forwardRoute.indexOf("copyStoredMediaToMessage"),
    "provider-facing R2 copy should start before waiting on the permanent target copy"
  );
  assert.match(forwardRoute, /preparedTemporaryMedia/);
  assert.match(forwardRoute, /media_key: targetMediaKey/);
  assert.match(forwardRoute, /\[Inbox forward timing\]/);
  assert.match(storedSend, /message\.media_key/);
  assert.match(storedSend, /copyStoredMediaToTemporary/);
  assert.match(storedSend, /channelMessaging\.sendImageByUrl/);
});

test("staff voice sends persist quickly without holding the alert lock across slow work", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../src/routes/conversations.js"),
    "utf8"
  );
  const voiceRoute = source.slice(
    source.indexOf('router.post("/:contactId/voice",'),
    source.indexOf("module.exports = router;")
  );

  const policyIndex = voiceRoute.indexOf("requireFreeformPolicy");
  const conversionIndex = voiceRoute.indexOf("convertToWhatsAppVoice");
  const mediaUploadIndex = voiceRoute.indexOf("mediaStorage.uploadMedia");
  const lockIndex = voiceRoute.indexOf("telegramImmediateAlertRepo.withContactAlertLock");
  const prepareIndex = voiceRoute.indexOf("prepareStaffSend");
  const persistIndex = voiceRoute.indexOf("conversationStore.appendMessageForContact");
  const transcriptIndex = voiceRoute.indexOf("transcribeStaffAudio");
  const providerIndex = voiceRoute.indexOf("channelMessaging.sendAudioBuffer");

  assert.ok(policyIndex >= 0 && conversionIndex > policyIndex);
  assert.ok(mediaUploadIndex > conversionIndex && lockIndex > mediaUploadIndex);
  assert.ok(prepareIndex > lockIndex && persistIndex > prepareIndex);
  assert.ok(transcriptIndex > persistIndex && providerIndex > transcriptIndex);
  assert.match(voiceRoute, /mediaKey: voiceMediaKey/);
  assert.match(voiceRoute, /messagesRepo\.setMessageContentById/);
  assert.match(voiceRoute, /if \(updatedVoiceMessage\) \{[\s\S]*?realtimeEvents\.publish\("conversation_changed", \{[\s\S]*?message: updatedVoiceMessage,[\s\S]*?reason: "message_updated",[\s\S]*?staffWaitingStateUnchanged: true,/);
  assert.match(voiceRoute, /const finalMessage = await persistSendOutcome\(/);
  assert.match(voiceRoute, /await contactsRepo\.setDeliveryAttention\(/);
  assert.match(voiceRoute, /voicePreparation\.status === "contact_missing"/);
  assert.match(voiceRoute, /requireStaffMode: currentContact\.mode === "human"/);
  assert.doesNotMatch(voiceRoute, /withContactAlertLock\([\s\S]*transcribeStaffAudio[\s\S]*return \{[\s\S]*status: "ready"/);
  assert.doesNotMatch(voiceRoute, /Take over this conversation before sending a voice message/);
});

test("manual WhatsApp templates use Staff Assist without automatic takeover", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../src/routes/conversations.js"),
    "utf8"
  );
  const templateRoute = source.slice(
    source.indexOf('router.post("/:contactId/whatsapp-templates/send",'),
    source.indexOf('router.post("/:contactId/messages/:messageId/retry",')
  );

  assert.match(
    templateRoute,
    /telegramImmediateAlertRepo\.withContactAlertLock\(\s*contact\.id,[\s\S]*prepareStaffSend\(\s*contact,[\s\S]*appendMessageForContact/
  );
  assert.doesNotMatch(templateRoute, /contactsRepo\.takeOver/);
  assert.match(
    templateRoute,
    /whatsappTemplate\.sendApprovedTemplate\(preparedContact/
  );
});

test("manual failed-message retry releases the contact alert lock before provider delivery", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../src/routes/conversations.js"),
    "utf8"
  );
  const retryRoute = source.slice(
    source.indexOf('router.post("/:contactId/messages/:messageId/retry",'),
    source.indexOf('router.post("/:contactId/messages",')
  );

  const firstLockIndex = retryRoute.indexOf("telegramImmediateAlertRepo.withContactAlertLock");
  const prepareIndex = retryRoute.indexOf("prepareStaffSend");
  const unknownIndex = retryRoute.indexOf("setDeliveryStatusById");
  const providerIndex = retryRoute.indexOf("const retried = await executeRetry(preparedContact);");
  const finalizeLockIndex = retryRoute.indexOf(
    "telegramImmediateAlertRepo.withContactAlertLock",
    firstLockIndex + 1
  );

  assert.match(retryRoute, /isManualStaffRetry/);
  assert.ok(firstLockIndex >= 0 && prepareIndex > firstLockIndex);
  assert.ok(unknownIndex > prepareIndex && providerIndex > unknownIndex);
  assert.ok(finalizeLockIndex > providerIndex);
  assert.match(retryRoute, /return currentContact;[\s\S]*const retried = await executeRetry\(preparedContact\);/);
  assert.match(retryRoute, /Failed to finalize Staff Assist after retry/);
  assert.match(retryRoute, /requireStaffMode: activeContact\.mode === "human"/);
  assert.match(retryRoute, /markLeadContacted\(sendContact\.id/);
});

test("Staff Assist cancellation epochs are bounded in memory", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../src/services/aiReplyCancellationService.js"),
    "utf8"
  );
  assert.match(source, /EPOCH_TTL_MS/);
  assert.match(source, /MAX_EPOCH_KEYS/);
  assert.match(source, /function pruneEpochs/);
  assert.match(source, /!pendingEchoes\.has\(key\)/);
});

test("Inbox outbound sends unlock the composer but stay ordered per conversation", () => {
  const inbox = fs.readFileSync(
    path.join(__dirname, "../portal-frontend/src/pages/Inbox.jsx"),
    "utf8"
  );

  assert.match(inbox, /outboundQueueByContactRef = useRef\(new Map\(\)\)/);
  assert.match(inbox, /function enqueueOutbound\(contactId, task, requestId = null\)/);
  assert.match(inbox, /previous\.catch\(\(\) => \{\}\)\.then\(async \(\) =>/);
  assert.match(inbox, /enqueueOutbound\(\s*contactId,[\s\S]*api\.sendImage/);
  assert.match(inbox, /composerSendVersionRef/);
  assert.match(inbox, /await Promise\.resolve\(\);[\s\S]*setSending\(false\)/);
  assert.match(inbox, /composerSendVersionRef\.current === sendVersion/);
});

test("Inbox optional image optimization has a strict mobile latency budget", () => {
  const inbox = fs.readFileSync(
    path.join(__dirname, "../portal-frontend/src/pages/Inbox.jsx"),
    "utf8"
  );

  assert.match(inbox, /OPTIONAL_IMAGE_PREPARATION_BUDGET_MS = 1200/);
  assert.match(inbox, /const mandatoryPreparation =/);
  assert.match(inbox, /Promise\.race/);
  assert.match(inbox, /Optional compression must never make a valid image feel stuck/);
  assert.match(inbox, /delivery_unknown === true/);
  assert.match(inbox, /Check WhatsApp before retrying to avoid sending it twice/);
});

test("messaging-policy surfaces keep responsive mobile affordances", () => {
  const root = path.join(__dirname, "..");
  const inbox = fs.readFileSync(path.join(root, "portal-frontend/src/pages/Inbox.jsx"), "utf8");
  const details = fs.readFileSync(path.join(root, "portal-frontend/src/components/WhatsAppMessagingDetails.jsx"), "utf8");
  const scheduler = fs.readFileSync(path.join(root, "portal-frontend/src/components/ScheduledInboxMessages.jsx"), "utf8");

  assert.match(inbox, /safe-area-inset-bottom/);
  assert.match(inbox, /min-\[430px\]:inline/);
  assert.match(inbox, /touch-manipulation/);
  assert.match(details, /touch-manipulation/);
  assert.match(details, /aria-expanded=\{expanded\}/);
  assert.match(details, /grid grid-cols-2/);
  assert.match(scheduler, /max-h-\[92dvh\]/);
  assert.match(scheduler, /pb-\[env\(safe-area-inset-bottom\)\]/);
});


test("Inbox lead temperature indicator stays minimal and exception-only", () => {
  const inbox = fs.readFileSync(
    path.join(__dirname, "../portal-frontend/src/pages/Inbox.jsx"),
    "utf8"
  );

  assert.match(inbox, /LeadTemperatureIndicator/);
  assert.match(inbox, /conversation\.lead_temperature/);
  assert.match(inbox, /schedulePipelineListRefresh/);
  assert.match(inbox, /normalized !== "hot" && normalized !== "cold"/);
  assert.match(inbox, /Hot lead/);
  assert.match(inbox, /Cold lead/);
  assert.doesNotMatch(inbox, /Warm lead/);
});


test("secondary queued and cancelled images never display misleading Meta delivery warnings",()=>{
 const inbox = fs.readFileSync(path.join(__dirname,
   "../portal-frontend/src/pages/Inbox.jsx"),"utf8");
 assert.match(inbox,/deliveryQueued = !isPatient && message.delivery_status === "queued"/);
 assert.match(inbox,/deliveryCancelled = !isPatient && message.delivery_status === "cancelled"/);
 assert.match(inbox,/deliveryQueued \? "Queued · not sent yet"/);
 assert.match(inbox,/deliveryCancelled \? "Not sent"/);
 assert.match(inbox,/!isSecondaryWhatsApp && !deliveryQueued && !deliveryCancelled/);
 assert.match(inbox,/isSecondaryWhatsApp && !deliveryQueued && !deliveryCancelled/);
 assert.match(inbox,/cancelled: 6/);
});


test("secondary media SSE refreshes a cancelled image and safely requeues a known pre-provider hold",()=>{
 const s=fs.readFileSync(path.join(__dirname,"../portal-frontend/src/pages/Inbox.jsx"),"utf8");
 assert.match(s,/secondaryMediaSafelyRequeued/);
 assert.match(s,/existingStatus === "unknown" && incomingStatus === "queued"/);
 assert.match(s,/existing\.whatsapp_template\?\.automatedSecondaryAiMedia === true/);
 assert.match(s,/!existing\.whatsapp_message_id/);
 assert.match(s,/existingStatus &&[\s\S]*DELIVERY_STATUS_RANK\[existingStatus\]/);
});
