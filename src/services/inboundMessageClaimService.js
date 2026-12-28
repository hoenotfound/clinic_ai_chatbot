const crypto = require("node:crypto");
const contactsRepo = require("../db/contactsRepo");
const { pool } = require("../db/db");
const senderConversations = require("../db/whatsappSenderConversationRepo");
const { recordQuarantinedWhatsAppChanges } = require("../db/whatsappSenderQuarantineRepo");
const { notifyWhatsAppSenderQuarantine } = require("./whatsappSenderQuarantineAlert");
const { rotationCustomerReference } = require("./whatsappIdentityRotationReview");
const messagesRepo = require("../db/messagesRepo");
const pipelineRepo = require("../db/pipelineRepo");
const inboundProcessingRepo = require("../db/inboundProcessingRepo");
const freeEntryReferralsRepo = require("../db/whatsappFreeEntryReferralsRepo");
const firstAdProofRepo = require("../db/whatsapp131060FirstAdRepo");
const whatsappInboundConsentRepo = require("../db/whatsappInboundConsentRepo");
const whatsappConsentPromptRepo = require("../db/whatsappConsentPromptRepo");
const { explicitPromotionConsent } = require("../utils/explicitWhatsAppConsent");
const {explicitGeneralFollowupConsent,parseConsentButton}=require("../utils/neutroGeneralFollowupConsent");
const leadAttributionService = require("./leadAttributionService");
const realtimeEvents = require("../utils/realtimeEvents");
const whatsappPolicy = require("./whatsappPolicyService");
const clinicConfig = require("../config/clinicConfig");
const { getOperationalLabels } = require("../utils/businessTerminology");
const leadReengagementAlertService = require("./leadReengagementAlertService");
const { isSecondaryAutomationEligible } = require("./whatsappSecondaryAdsOnlyEligibility");
const {silentNeutro131060,isNeutroAttentionScope}=require("../utils/neutroAttentionPolicy");

function initialInboundText(incoming, config = clinicConfig) {
  const { customerLabel } = getOperationalLabels(config);
  if (incoming.unsupportedType) {
    if (incoming.unsupportedType === "unsupported") {
      return `📎 [${customerLabel} sent a WhatsApp message that could not be displayed]`;
    }
    return `📎 [${customerLabel} sent an unsupported ${incoming.unsupportedType} message]`;
  }
  if (incoming.mediaType === "audio") return `🎤 [${customerLabel} sent a voice message]`;
  if (incoming.mediaType === "image") {
    return incoming.text ? `📷 ${incoming.text}` : `📷 [${customerLabel} sent a photo]`;
  }
  if (incoming.mediaType === "video") {
    return incoming.text ? `🎥 ${incoming.text}` : `🎥 [${customerLabel} sent a video]`;
  }
  if (incoming.mediaType === "sticker") {
    return `🙂 [${customerLabel} sent a sticker]`;
  }
  return incoming.text || `[${customerLabel} sent an empty message]`;
}

function publishInboundMessage(events, savedInbound, incoming) {
  if (!savedInbound) return;
  events.publish("conversation_changed", {
    contactId: savedInbound.contact_id,
    messageId: savedInbound.id,
    reason: "message",
    // Verified webhook identity lets secondary workers ignore unrelated
    // primary WhatsApp / social activity without querying Neon for routing.
    ...(incoming?.channel ? { channel: incoming.channel } : {}),
    ...(incoming?.channel === "whatsapp" && incoming.businessPhoneNumberId != null
      ? { businessPhoneNumberId: String(incoming.businessPhoneNumberId) } : {}),
  });
}

function createInboundMessageClaimService({
  contacts = contactsRepo,
  messages = messagesRepo,
  pipeline = pipelineRepo,
  attribution = leadAttributionService,
  processing = inboundProcessingRepo,
  freeEntryReferrals = freeEntryReferralsRepo,
  firstAdProof = firstAdProofRepo,
  inboundConsent = whatsappInboundConsentRepo,
  buttonConsent = whatsappConsentPromptRepo,
  events = realtimeEvents,
  policy = whatsappPolicy,
  reengagement = leadReengagementAlertService,
  config = clinicConfig,
  senderIdentity = senderConversations,
  rotationAudit = recordQuarantinedWhatsAppChanges,
  rotationNotify = notifyWhatsAppSenderQuarantine,
  database = pool,
} = {}) {
  function customerOptOutScope(incoming) {
    if (
      !["whatsapp", "facebook", "instagram"].includes(incoming?.channel || "whatsapp") ||
      incoming?.mediaType != null
    ) {
      return null;
    }
    if (typeof policy.classifyOptOutText === "function") {
      return policy.classifyOptOutText(incoming?.text);
    }
    return policy.isOptOutText(incoming?.text) ? "all" : null;
  }

  async function wasDeletedProviderMessage(providerMessageId) {
    if (typeof processing.isDeletedProviderMessageId !== "function") return false;
    return processing.isDeletedProviderMessageId(providerMessageId);
  }

  async function prepareStoredInbound({
    incoming,
    contact,
    savedInbound,
    processingJob,
    derivedFirstMessage = false,
    hasDerivedFirstMessage = false,
  }) {
    const channel = incoming.channel || "whatsapp";

    // A clear stop/unsubscribe request is terminal for this inbound turn. Keep
    // the customer's message durable and visible, mark it unread, and finish
    // processing without a reply. Consent is recorded separately; a routine
    // opt-out must not create or overwrite a staff-attention flag (which would
    // also send an urgent human-intervention notification). Preserve any
    // existing, unrelated staff-attention reason.
    const optOutScope = customerOptOutScope(incoming);
    const socialStopEnforcedAtStore =
      ["facebook", "instagram"].includes(channel) &&
      incoming?._socialStopEnforcedAtomically === true;
    const separateServiceQuestion = optOutScope === "marketing"
      ? whatsappPolicy.extractQuestionAfterMarketingOptOut(incoming.text, optOutScope)
      : null;
    if (optOutScope) {
      const source = incoming?.buttonPayload
        ? "customer_quick_reply"
        : "customer_message";
      const originalStopAt = channel === "whatsapp" ?
        (incoming?.timestamp && Number.isFinite(Number(incoming.timestamp))
          ? new Date(Math.min(Date.now(), Number(incoming.timestamp) * 1000)).toISOString()
          : savedInbound.created_at || null) : null;
      try {
        // WhatsApp and legacy/unmarked social jobs retain this recovery path.
        // New social inbound messages already revoked consent atomically with
        // the durable INSERT. Never redate that STOP on a later job retry.
        if (!socialStopEnforcedAtStore) {
          if (optOutScope === "marketing") {
            await policy.recordMarketingOptOut(contact.id, source, originalStopAt);
          } else {
            await policy.recordOptOut(contact.id, source, originalStopAt);
          }
        }
      } catch (err) {
        // Do not complete an unpersisted STOP. The recovery worker must retry
        // until it is recorded or explicitly surfaced for staff review.
        console.error(`Failed to record ${channel} opt-out for contact ${contact.id}:`, err);
        throw err;
      }

      try {
        await contacts.setUnread(contact.id, true);
      } catch (err) {
        console.error(`Failed to mark opt-out message unread for contact ${contact.id}:`, err);
      }

      if (!separateServiceQuestion) {
        await processing.markCompletedByMessageId(savedInbound.id);
        return null;
      }
      // Marketing consent has already been revoked. Continue a normal
      // customer-initiated service question without any marketing permission.
    }

    // Operational bookkeeping is best-effort after the durable message + job
    // claim. If the process dies anywhere below, prepared_at remains null and
    // the recovery worker re-runs this idempotent preparation before replying.
    try {
      await contacts.setUnread(contact.id, true);
    } catch (err) {
      console.error(`Failed to mark contact ${contact.id} unread after inbound claim:`, err);
    }

    let lead = null;
    let leadOutcome = null;
    try {
      leadOutcome = await pipeline.ensureLeadForContact(
        contact.id,
        "Automation",
        savedInbound.id
      );
      lead = leadOutcome?.lead || null;
    } catch (err) {
      console.error(`Failed to create or locate lead for contact ${contact.id}:`, err);
    }

    // A genuine one-tap general marketing opt-in is independent of the
    // existing treatment-specific button workflow. The repository verifies
    // the exact delivered invitation, sender and current lead before any
    // contact/CRM permission changes. Invalid or stale taps never reach AI.
    if(channel==="whatsapp" && lead?.id &&
       parseConsentButton(incoming?.interactiveReplyId)){
      const outcome=await inboundConsent.recordFromInbound({
        contactId:contact.id,messageId:savedInbound.id,leadId:lead.id,
        businessName:config.clinicName || config.businessName,
        interactiveReplyId:incoming.interactiveReplyId,
        isClickToWhatsApp:incoming.attribution?.source==="meta_ads" &&
          String(incoming.attribution?.sourceType||"").toLowerCase()==="ad",
      });
      // Even a rejected tap must not become a treatment selection or
      // a generic "Yes" that the AI might misinterpret as permission.
      await processing.markCompletedByMessageId(savedInbound.id);
      return null;
    }

    // Only a genuine Meta interactive.button_reply callback can confirm or
    // decline the matching outbound consent request. Never parse typed button
    // labels into permission, and never let the AI answer a consent tap.
    if (channel === "whatsapp" && incoming?.interactiveReplyId && lead?.id) {
      const response = await buttonConsent.recordButtonResponse({
        contactId: contact.id,
        messageId: savedInbound.id,
        leadId: lead.id,
        replyId: incoming.interactiveReplyId,
        businessName: config.clinicName || config.businessName,
      });
      if (response?.pending) {
        // The button callback arrived before the provider-accepted prompt's
        // WAMID could be committed. Do not feed it to the AI or call it consent.
        // The durable inbound job will retry once that evidence exists.
        throw new Error("WhatsApp consent button awaiting outbound provider receipt");
      }
      if (response?.handled) {
        await processing.markCompletedByMessageId(savedInbound.id);
        return null;
      }
    }

    // Capture only customer-authored, explicit promotional permission. This is
    // NOT inferred from a CTWA ad click, ad greeting, or simple price enquiry.
    // The repository reads the saved inbound message again and writes its
    // timestamp/provider ID and scope atomically with contact+CRM permission.
    // Existing 24-hour replies must continue if consent storage is unavailable;
    // in that case extended promotional templates stay blocked (fail closed).
    if (channel === "whatsapp" && incoming?.mediaType == null && lead?.id &&
        (explicitPromotionConsent(incoming?.text, {
          businessName: config.clinicName || config.businessName,
        }) || explicitGeneralFollowupConsent(incoming?.text))) {
      try {
        await inboundConsent.recordFromInbound({
          contactId: contact.id,
          messageId: savedInbound.id,
          leadId: lead.id,
          businessName: config.clinicName || config.businessName,
          isClickToWhatsApp: incoming.attribution?.source === "meta_ads" &&
            String(incoming.attribution?.sourceType || "").toLowerCase() === "ad",
        });
      } catch (err) {
        console.error(`Could not persist explicit WhatsApp consent for inbound message ${savedInbound.id}:`, err);
      }
    }

    // When a customer returns for the SAME treatment, an earlier explicit
    // consent can apply to the new CRM journey. Do not copy across unrelated
    // treatments, ambiguous enquiries, global STOP or marketing opt-outs.
    if (channel === "whatsapp" && leadOutcome?.created === true && lead?.id) {
      try {
        await inboundConsent.inheritForNewLead?.({
          contactId: contact.id,
          leadId: lead.id,
          inboundText: incoming.text,
          adName: incoming.attribution?.adName || incoming.attribution?.headline,
          referralTreatment: incoming.attribution?.treatmentInterest || null,
        });
      } catch (err) {
        // A failed inheritance leaves the CRM at 'unknown' and the sending
        // policy fails closed. It must never delay the ordinary 24-hour reply.
        console.error("Could not verify inherited WhatsApp marketing consent:", err);
      }
    }

    // Telegram re-engagement is operationally useful but never part of the
    // customer-reply critical path. The stable current-message event key makes
    // this safe to repeat during inbound recovery after a Render restart.
    try {
      // Imported/direct secondary contacts are manual, including Telegram
      // re-engagement. The legitimate first ad click is recorded later in
      // this claim, so a new ad lead can qualify from its NEXT message.
      const secondary = channel === "whatsapp" &&
        process.env.WHATSAPP_SECONDARY_SENDER_KEY === "neutro_secondary" &&
        contact.whatsapp_sender_key === "neutro_secondary";
      const silentUnavailable=silentNeutro131060(incoming,contact,config,process.env);
      const manualNonAd=channel==="whatsapp" && contact.mode==="human" &&
        isNeutroAttentionScope(contact,config,process.env) &&
        incoming.attribution?.source!=="meta_ads" &&
        !await contacts.hasManualAttentionAdEvidence(contact.id,{database});
      if (!silentUnavailable && !manualNonAd && (!secondary || await isSecondaryAutomationEligible(contact.id, {
        database, env: process.env,inboundMessageId:savedInbound.id,
      }))) {
        await reengagement.notifyIfReengaged({
          contactId: contact.id,
          currentMessageId: savedInbound.id,
          leadId: lead?.id || null,
        });
      }
    } catch (err) {
      console.error(
        `Failed to evaluate Telegram lead re-engagement for contact ${contact.id}:`,
        err
      );
    }

    // First-touch attribution belongs to the start of a lead journey. Do not
    // retrofit an old open lead with a new ad click after this feature is
    // deployed. The first-touch repository is uniqueness-protected, so a
    // recovery pass can safely attempt this again after an interrupted prepare.
    const startsThisJourney = Boolean(
      lead &&
      (
        leadOutcome?.created === true ||
        Number(lead.started_message_id) === Number(savedInbound.id)
      )
    );

    if (startsThisJourney) {
      try {
        await attribution.captureForInbound({
          lead,
          incoming,
          firstMessageId: savedInbound.id,
        });
      } catch (err) {
        // Attribution must never block the customer conversation. The raw
        // message and processing job are already durable.
        console.error(`Failed to capture lead attribution for lead ${lead.id}:`, err);
      }
    } else {
      // A pending social OPEN_THREAD referral belongs to the next actual
      // message. Clear it once the journey decision has been made so it cannot
      // leak into a future lead after this one is closed.
      try {
        await attribution.consumePendingForInbound?.(incoming);
      } catch (err) {
        console.error(
          `Failed to clear unused pending attribution for ${channel}:${incoming.from}:`,
          err
        );
      }
    }

    // Keep every new CTWA ad-entry independently of the immutable CRM first
    // touch. A second ad click for an existing lead can begin a separate,
    // verified FEP window without overwriting attribution or marketing consent.
    if (channel === "whatsapp" && incoming?.attribution) {
      try {
        const recorded = await freeEntryReferrals.recordIfQualifying(
          contact.id, savedInbound.id, incoming.attribution
        );
        if (recorded) {
          // The chat banner should refresh after the verified referral is saved.
          // Reuse permission-filtered SSE; do not add Inbox polling.
          events.publish("inbox_latest_ad_changed", {
            contactId: contact.id,
          });
        }
      } catch (err) {
        // If the referral record fails, the customer reply must not wait.
        // The extended marketing worker fails closed without that evidence.
        console.error("Failed to record WhatsApp free-entry referral:", err);
      }
    }

    // Store a compact, durable provider-verified exception BEFORE ordinary
    // inbound-job retention removes Meta's 131060 payload. This separate
    // proof does not change customer messages or relax previous-chat rules.
    // Normal ad clicks do not qualify and cannot authorize a first reply.
    let verifiedUnavailableFirstAd = false;
    if (channel === "whatsapp" &&
        contact?.whatsapp_sender_key === "neutro_secondary" &&
        incoming?.attribution?.source === "meta_ads" &&
        incoming?.attribution?.sourceType === "ad" &&
        typeof incoming.text === "string" && incoming.text.trim() &&
        incoming?.attribution?.adId) {
      try {
        const proof = await firstAdProof.recordVerifiedFirstAd({
          contactId: contact.id,
          inboundMessageId: savedInbound.id,
          adId: incoming.attribution.adId,
        },database);
        verifiedUnavailableFirstAd =
          Number(proof?.first_ad_message_id) === Number(savedInbound.id);
      } catch (error) {
        // Availability/attribution must not delay the customer indefinitely.
        // Without proof, future marketing and special first-turn logic fail closed.
        console.error("[Secondary 131060 first-ad proof] Verification unavailable:",error);
      }
    }
    if (!startsThisJourney && verifiedUnavailableFirstAd &&
        lead?.id && lead.source !== "meta_ads") {
      try {
        await attribution.recoverUnavailableFirstTouchAd?.({
          lead, incoming, messageId:savedInbound.id,
        });
      } catch (error) {
        // The verified sender proof stays durable. This optional CRM update
        // must not stop the actual customer AI response.
        console.error(`Failed to repair Meta 131060 first-touch for lead ${lead.id}:`,error);
      }
    }

    let wasFirstMessage = Boolean(derivedFirstMessage);
    if (!hasDerivedFirstMessage) {
      try {
        const firstPage = await messages.getMessagePageForContact(contact.id, {
          limit: 2,
          includeMedia: false,
        });
        wasFirstMessage = firstPage.rows.length === 1 && !firstPage.hasMore;
      } catch (err) {
        // This only controls the fixed intro. It must never sacrifice the real
        // customer reply if the cosmetic first-message lookup has a DB error.
        console.error(`Failed to determine first-message state for contact ${contact.id}:`, err);
      }
    }

    const preparedJob = await processing.markPrepared(
      savedInbound.id,
      wasFirstMessage
    );

    return {
      incoming,
      contact,
      savedInbound,
      wasFirstMessage,
      verifiedUnavailableFirstAd,
      processingJobId: preparedJob?.id || processingJob?.id || null,
    };
  }

  /**
   * The lightweight webhook durability phase. This intentionally stops before
   * lead bookkeeping, media downloads, transcription or AI work so webhook
   * handlers can await it before returning HTTP 200 to Meta.
   */
  async function storeIncomingMessage(incoming) {
    if (incoming?.identityRotationOnly === true) {
      if (process.env.WHATSAPP_SENDER_SCOPED_INGRESS_ENABLED !== "true") {
        throw new Error("WhatsApp BSUID rotation requires verified sender-scoped ingress.");
      }
      const rotationIdentity={
        accountId:incoming.businessAccountId,
        phoneNumberId:incoming.businessPhoneNumberId,
        previousUserId:incoming.previousUserId,
        newUserId:incoming.newUserId,
        newPhone:incoming.newPhone || null,
      };
      const result=await senderIdentity.rotateSenderUserId(rotationIdentity,database);
      // Provider notifications for missing/ambiguous identities must be
      // visible to operators. Never merge by name, phone similarity or ad.
      // A SHA256 fingerprint is stored instead of customer identifiers.
      if (!result.updated && result.reason !== "already_rotated") {
        const reason=String(result.reason || "unmatched").replace(/[^a-z0-9_]/g,"").slice(0,48);
        const fingerprint=crypto.createHash("sha256").update([
          "whatsapp_bsuid_rotation",incoming.businessAccountId,
          incoming.businessPhoneNumberId,incoming.previousUserId,incoming.newUserId,
          reason,
        ].join("|")).digest("hex");
        const notice={
          fingerprint,reason:"unsupported_whatsapp_event",
          field:"bsuid_identity_rotation_"+reason,
          accountId:incoming.businessAccountId,
          phoneNumberId:incoming.businessPhoneNumberId,
          customerReference:rotationCustomerReference(rotationIdentity),
        };
        const persistedAudit = await rotationAudit([notice],database,{returnCustomerReference:true});
        // Only optional notification delivery is asynchronous. The database
        // audit must finish before ACK; failure retries the signed webhook.
        void Promise.resolve().then(async () => {
          const reviewNotice = { ...notice,
            customerReference: persistedAudit && typeof persistedAudit === "object"
              ? persistedAudit.customerReference : notice.customerReference,
          };
          // Enrichment is optional, read-only and after the durable audit.
          // Even if the lookup fails, deliver the original review alert.
          if (typeof senderIdentity.findRotationReviewContacts === "function") {
            try {
              reviewNotice.reviewContacts = await senderIdentity.findRotationReviewContacts(
                rotationIdentity, database);
            } catch {
              console.warn("[WhatsApp identity rotation] Inbox review lookup unavailable");
            }
          }
          return rotationNotify([reviewNotice]);
        }).catch(
          ()=>console.warn("[WhatsApp identity rotation] operator alert unavailable"));
      }
      // No customer turn, AI, opt-in, service window or follow-up is created.
      console.info("[WhatsApp identity rotation]",result.updated
        ? "verified_contact_updated"
        : result.reason === "already_rotated" ? "verified_duplicate" : "needs_manual_review");
      return null;
    }
    // message_edit can represent a brand-new Meta message while containing no
    // sender or text. Persist that unresolved event before the webhook ACK so
    // a Render restart cannot erase the only notification that the message
    // exists. The recovery sweep resolves it through Graph API later.
    if (incoming?.metaResolutionOnly) {
      const channel = incoming.channel;
      const externalMessageId = incoming.metaMessageId;
      if (!channel || !externalMessageId) {
        throw new Error("Meta resolution placeholder is missing channel/message id.");
      }
      const storedMessageId = `${channel}:${externalMessageId}`;
      if (await wasDeletedProviderMessage(storedMessageId)) {
        return null;
      }
      await processing.storeMetaResolutionClaim({
        channel,
        externalMessageId,
        entryId: incoming.metaEntryId || null,
        incoming,
      });
      events.publish("durable_inbound_pending", {
        channel,
        externalMessageId,
        reason: "meta_resolution",
      });
      return null;
    }

    // OPEN_THREAD attribution is already persisted in Postgres. Awaiting it in
    // the webhook durability phase means the referral also survives a restart.
    if (incoming?.attributionOnly) {
      const referralEventId =
        incoming?.channel && incoming?.id
          ? `${incoming.channel}:${incoming.id}`
          : null;
      if (referralEventId && await wasDeletedProviderMessage(referralEventId)) {
        return null;
      }
      await attribution.rememberPendingReferral(incoming);
      return null;
    }

    const channel = incoming.channel || "whatsapp";
    const storedInboundId = channel === "whatsapp"
      ? incoming.id
      : `${channel}:${incoming.id}`;

    // A privacy purge removes the normal message-id dedupe rows. Keep a short
    // opaque tombstone so Meta retrying the exact deleted event cannot recreate
    // the customer. A genuinely new provider message id still starts a fresh
    // contact/journey normally.
    if (await wasDeletedProviderMessage(storedInboundId)) {
      return null;
    }

    const senderScopedIngress = channel === "whatsapp" &&
      process.env.WHATSAPP_SENDER_SCOPED_INGRESS_ENABLED === "true";
    const contact = senderScopedIngress
      ? await senderIdentity.claimSenderContact({
          accountId: incoming.businessAccountId,
          phoneNumberId: incoming.businessPhoneNumberId,
          customerPhone: incoming.from,
          customerUserId: incoming.customerUserId || null,
          customerUsername: incoming.customerUsername || null,
          profileName: incoming.profileName,
        })
      : channel === "whatsapp"
        ? await contacts.getOrCreateContact(incoming.from, incoming.profileName)
        : await contacts.getOrCreateChannelContact(
          channel,
          incoming.from,
          incoming.profileName,
          incoming.photoUrl || null
        );

    const stopScope = customerOptOutScope(incoming);
    const isSocialAtomicStop = ["facebook", "instagram"].includes(channel) &&
      Boolean(stopScope);
    // The inbound JSON persisted in the job must match what live processing
    // sees; recovery uses this marker to avoid re-applying an older STOP.
    const storedIncoming = isSocialAtomicStop
      ? { ...incoming, _socialStopEnforcedAtomically: true }
      : { ...incoming, _socialStopEnforcedAtomically: false };
    // Keep the durable inbound and sender-message association in one
    // PostgreSQL transaction. A transient context failure must roll back
    // the message/job, so Meta can safely redeliver it.
    const senderClient = senderScopedIngress ? await database.connect() : null;
    let durableClaim;
    try {
      if (senderClient) await senderClient.query("BEGIN");
      durableClaim = await processing.storeInboundClaim({
        contactId: contact.id,
        content: initialInboundText(incoming, config),
        storedMessageId: storedInboundId,
        channel,
        incoming: storedIncoming,
        optOutScope: stopScope,
      }, senderClient || undefined);
      if (senderClient) {
        let contextMessageId = durableClaim?.savedInbound?.id;
        if (!contextMessageId) {
          // A duplicate provider callback must repair a missing association,
          // but may NEVER claim a message belonging to another sender.
          const existing = await senderClient.query(
            "SELECT id FROM messages WHERE whatsapp_message_id=$1 " +
            "AND contact_id=$2 AND role='user'",
            [storedInboundId, contact.id]
          );
          contextMessageId = existing.rows[0]?.id;
          if (!contextMessageId) {
            throw new Error("WhatsApp replay cannot be matched to its sender contact.");
          }
        }
        const context = await senderIdentity.attachMessageContext({
          messageId: contextMessageId,
          contactId: contact.id,
          conversationId: contact.whatsapp_sender_conversation_id,
        }, senderClient);
        if (!context) {
          throw new Error("WhatsApp message sender association is inconsistent.");
        }
        await senderClient.query("COMMIT");
      }
    } catch (err) {
      if (senderClient) await senderClient.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      if (senderClient) senderClient.release();
    }

    // A resolved message_edit job is complete only after the normal customer
    // message + reply-processing job is durable. This is intentionally done
    // even when storeInboundClaim returns null because that means an equivalent
    // message already exists (for example a standard message webhook won the
    // race). Either way, the unresolved Meta event is now safely represented.
    if (incoming?.metaResolutionJobId) {
      try {
        await processing.markMetaResolutionCompleted(incoming.metaResolutionJobId);
      } catch (err) {
        // The normal message/job is already durable. Keep processing the
        // customer turn; a later resolution recovery pass can safely dedupe and
        // retry this bookkeeping without creating another customer message.
        console.error(
          `Failed to complete Meta resolution job ${incoming.metaResolutionJobId}:`,
          err
        );
      }
    }

    if (!durableClaim) return null;

    publishInboundMessage(events, durableClaim.savedInbound, storedIncoming);
    return {
      incoming: storedIncoming,
      contact,
      savedInbound: durableClaim.savedInbound,
      processingJob: durableClaim.processingJob,
      derivedFirstMessage: durableClaim.derivedFirstMessage,
      hasDerivedFirstMessage:
        typeof durableClaim.derivedFirstMessage === "boolean",
    };
  }

  /**
   * Starts live processing after the webhook has been acknowledged. Claim the
   * durable row first so the recovery sweep can never process the same fresh
   * message concurrently. If the process dies during preparation, the stale
   * processing lease makes the job recoverable later.
   */
  async function prepareIncomingClaim(durableClaim) {
    if (!durableClaim) return null;
    const { incoming, savedInbound } = durableClaim;

    // Opt-outs never enter the outbound-processing lease; they are completed
    // directly by prepareStoredInbound with no automated response.
    const stopScope = customerOptOutScope(incoming);
    const hasSeparateQuestion = stopScope === "marketing" &&
      whatsappPolicy.extractQuestionAfterMarketingOptOut(incoming.text, stopScope);
    if (stopScope && !hasSeparateQuestion) {
      try {
        return await prepareStoredInbound(durableClaim);
      } catch (err) {
        await processing.markFailed(durableClaim.processingJob?.id, err).catch((markErr) =>
          console.error("Failed to mark STOP persistence for recovery:", markErr));
        throw err;
      }
    }

    let processingJob = durableClaim.processingJob;
    if (processingJob?.status === "pending" || !processingJob?.status) {
      processingJob = await processing.claimPendingByMessageId(savedInbound.id);
      // A newer process may see a fresh predecessor lease from the process that
      // handled the previous message. Leave this job pending for ordered
      // recovery instead of overtaking the older customer turn.
      if (!processingJob) return null;
    }

    try {
      return await prepareStoredInbound({
        ...durableClaim,
        processingJob,
      });
    } catch (err) {
      await processing.markFailed(processingJob.id, err).catch((markErr) => {
        console.error(
          `Failed to persist preparation failure for inbound job ${processingJob.id}:`,
          markErr
        );
      });
      events.publish("durable_inbound_pending", {
        contactId: savedInbound.contact_id,
        messageId: savedInbound.id,
        reason: "prepare_failed",
      });
      throw err;
    }
  }

  // Compatibility/direct-call helper: durable store followed by live prepare.
  async function claimIncomingMessage(incoming) {
    const durableClaim = await storeIncomingMessage(incoming);
    return prepareIncomingClaim(durableClaim);
  }

  async function resumeProcessingJob(job) {
    const context = await processing.getJobContext(job.id);
    if (!context) {
      throw new Error(`Inbound processing job ${job.id} no longer has its customer message.`);
    }

    const liveJob = context.job;
    const incoming = liveJob.incoming_payload;
    const contact = await contacts.getContactById(liveJob.contact_id);
    if (!contact) {
      throw new Error(`Contact ${liveJob.contact_id} no longer exists for inbound job ${job.id}.`);
    }

    if (liveJob.prepared_at) {
      return {
        incoming,
        contact,
        savedInbound: context.savedInbound,
        wasFirstMessage:
          liveJob.was_first_message == null
            ? context.derivedFirstMessage
            : Boolean(liveJob.was_first_message),
        processingJobId: liveJob.id,
      };
    }

    return prepareStoredInbound({
      incoming,
      contact,
      savedInbound: context.savedInbound,
      processingJob: liveJob,
      derivedFirstMessage: context.derivedFirstMessage,
      hasDerivedFirstMessage: true,
    });
  }

  claimIncomingMessage.prepareIncomingClaim = prepareIncomingClaim;
  claimIncomingMessage.prepareStoredInbound = prepareStoredInbound;
  claimIncomingMessage.resumeProcessingJob = resumeProcessingJob;
  claimIncomingMessage.storeIncomingMessage = storeIncomingMessage;
  return claimIncomingMessage;
}

const claimIncomingMessage = createInboundMessageClaimService();
const prepareIncomingClaim = claimIncomingMessage.prepareIncomingClaim;
const resumeIncomingProcessingJob = claimIncomingMessage.resumeProcessingJob;
const storeIncomingMessage = claimIncomingMessage.storeIncomingMessage;

module.exports = {
  createInboundMessageClaimService,
  claimIncomingMessage,
  initialInboundText,
  prepareIncomingClaim,
  resumeIncomingProcessingJob,
  storeIncomingMessage,
};
