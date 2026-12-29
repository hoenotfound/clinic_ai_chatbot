const inboundProcessingRepo = require("../db/inboundProcessingRepo");
const contactsRepo = require("../db/contactsRepo");
const clinicConfig = require("../config/clinicConfig");
const {silentNeutro131060,isNeutroAttentionScope}=require("../utils/neutroAttentionPolicy");
const realtimeEvents = require("../utils/realtimeEvents");
const { createAdaptiveWorkerTimer } = require("../utils/adaptiveWorkerTimer");
const metaMessaging = require("./metaMessagingService");
const {
  resumeIncomingProcessingJob,
  storeIncomingMessage,
} = require("./inboundMessageClaimService");
const { enqueueReplyConversation } = require("../utils/conversationQueue");

// Fast retry remains available while there is actual failed/recoverable work.
const RECOVERY_SWEEP_INTERVAL_MS = 10 * 1000;
// When completely idle, a very slow safety sweep protects against an unknown
// edge case without preventing Neon from scaling to zero.
const IDLE_RECOVERY_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;
// Customer processing can legitimately include media download/transcription,
// a bounded Gemini/Claude reply chain and an outbound Meta request. Give the
// live worker a generous lease so recovery never races a healthy slow request.
// A real restart releases the process immediately; waiting up to three minutes
// is preferable to producing a duplicate outbound response.
const STALE_PROCESSING_SECONDS = 3 * 60;
const STALE_RECHECK_GRACE_MS = 5 * 1000;
const RECOVERY_BATCH_SIZE = 25;
const MAX_PROCESSING_ATTEMPTS = 5;
const COMPLETED_RETENTION_HOURS = 24;
const PRUNE_INTERVAL_MS = 6 * 60 * 60 * 1000;

let recoverySweepRunning = false;
let lastPrunedAt = Date.now();
let recoveryTimer = null;

function wakeInboundProcessingRecovery(delayMs = 0) {
  return recoveryTimer?.wake(delayMs) || false;
}

async function claimLiveItem(item, repository = inboundProcessingRepo) {
  if (!item?.savedInbound?.id) return null;
  const job = await repository.claimPendingByMessageId(item.savedInbound.id);
  if (!job) return null;
  return {
    ...item,
    processingJobId: job.id,
  };
}

async function markBatchFailed(items, error, repository = inboundProcessingRepo) {
  const failures = [];
  for (const item of items || []) {
    if (!item?.processingJobId) continue;
    try {
      const failed = await repository.markFailed(item.processingJobId, error);
      if (failed) failures.push(failed);
    } catch (markErr) {
      console.error(
        `Failed to persist inbound processing failure for job ${item.processingJobId}:`,
        markErr
      );
    }
  }

  // Live webhook processing uses this same helper outside the recovery timer.
  // If a real attempt failed, request a fast retry instead of depending on an
  // always-on 10-second database poll.
  if (failures.length > 0 && repository === inboundProcessingRepo) {
    wakeInboundProcessingRecovery(RECOVERY_SWEEP_INTERVAL_MS);
  }
  return failures;
}

async function processClaimedBatch(
  items,
  batchProcessor,
  repository = inboundProcessingRepo
) {
  if (!items?.length) return;
  // Isolated PR395 signed-provider rehearsal is strictly ingest-only. A
  // webhook may enqueue a claim, but must never run the AI/send processor.
  if (process.env.PR395_STAGING_MODE === "true") return;
  const processed = new Set();
  const progressByJob = new Map();
  try {
    await batchProcessor(items, { onItemProcessed: (item, context) => {
      if (!item?.processingJobId) return;
      processed.add(item.processingJobId);
      if (context) progressByJob.set(item.processingJobId, context);
    } });
    await Promise.all(
      items
        .filter((item) => item?.processingJobId)
        .map((item) => repository.markCompleted(item.processingJobId))
    );
  } catch (err) {
    // On a late target mutation, an earlier suppressed turn whose review
    // could not be persisted must remain recoverable, not completed.
    for (const id of Array.isArray(err?.retrySuppressedJobIds) ? err.retrySuppressedJobIds : []) {
      processed.delete(id);
      progressByJob.delete(id);
    }
    // Persist the processed prefix and retry context atomically.
    if (processed.size && typeof repository.markPartialBatchFailed === "function") {
      let prefix = {};
      const states = items.filter(item => item?.processingJobId).map(item => {
        const jobId = item.processingJobId;
        const done = processed.has(jobId);
        const previous = item.replyBatchRecovery || {};
        if (done && progressByJob.has(jobId)) prefix = progressByJob.get(jobId);
        return { id: jobId, completed: done, context: done ? null : {
          firstMessageWasSuppressed: previous.firstMessageWasSuppressed === true || prefix.firstMessageWasSuppressed === true,
          urgentSafety: previous.urgentSafety === true || prefix.urgentSafety === true,
          replyTargetProcessed: previous.replyTargetProcessed === true || prefix.replyTargetProcessed === true,
        } };
      });
      try {
        err.inboundProcessingFailures = await repository.markPartialBatchFailed(states, err);
        if (repository === inboundProcessingRepo && err.inboundProcessingFailures.length)
          wakeInboundProcessingRecovery(RECOVERY_SWEEP_INTERVAL_MS);
      } catch (persistErr) {
        // Never complete the prefix separately if context persistence failed.
        console.error("[Inbound recovery] atomic batch progress unavailable", persistErr?.code || "unknown");
        err.inboundProcessingFailures = await markBatchFailed(items, err, repository);
      }
      throw err;
    }
    // Preserve successfully processed prefixes on partial batch failure. If
    // completion persistence fails, leave that item recoverable rather than
    // claim that it was completed. Normal successful batches use the same
    // number of writes as before.
    for(const item of items){
      if(!processed.has(item?.processingJobId))continue;
      try{await repository.markCompleted(item.processingJobId);}
      catch(markError){processed.delete(item.processingJobId);console.warn("[Inbound recovery] completion unavailable",markError?.code||"unknown");}
    }
    err.inboundProcessingFailures = await markBatchFailed(items.filter(item=>!processed.has(item?.processingJobId)), err, repository);
    throw err;
  }
}

function groupJobsByContact(jobs) {
  const groups = new Map();
  for (const job of jobs || []) {
    const key = Number(job.contact_id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(job);
  }
  for (const group of groups.values()) {
    group.sort((a, b) => Number(a.message_id) - Number(b.message_id));
  }
  return [...groups.values()];
}

/**
 * Recovered jobs must use the exact same slow-reply queue key as live webhook
 * traffic. Otherwise a recovered message and a brand-new message from the same
 * customer could generate/send replies concurrently after a restart.
 */
function replyQueueKeyForRecoveredItems(items) {
  const first = items?.[0] || {};
  const incoming = first.incoming || {};
  const channel = incoming.channel || "whatsapp";
  const from = String(incoming.from || "").trim();

  if (from) {
    return channel === "whatsapp" ? from : `${channel}:${from}`;
  }

  // Valid Meta/WhatsApp inbound payloads always contain `from`, but retaining a
  // stable contact-id fallback prevents unrelated recovered conversations from
  // collapsing onto a shared "unknown" queue if an old/corrupt payload lacks it.
  const contactId = first.contact?.id || first.savedInbound?.contact_id || "unknown";
  return `contact:${contactId}`;
}

// All exhausted ordinary inbound jobs have an original message anchor.
// Use the persisted readable content as well as the original payload. This
// also works after a crash on the last attempt erased a prior error string.
async function recordUnansweredRecoveryReview(job,contacts,repository,summary){
  // Keep recovery bookkeeping, not a review for the unreadable payload.
  const payload={...job.incoming_payload,channel:job.channel||job.incoming_payload?.channel};
  if(silentNeutro131060(payload,{},clinicConfig,process.env))return;
  const mid=Number(job.message_id);
  if(!Number.isSafeInteger(mid)||mid<1||typeof contacts.setAiReviewAttention!=="function"){
    await contacts.setAttention(job.contact_id,true,summary);return;
  }
  const context=typeof repository.getJobContext==="function"?await repository.getJobContext(job.id):null;
  if(typeof repository.getJobContext==="function"&&!context)throw new Error("Missing persisted recovery message");
  const savedPayload={...context?.job?.incoming_payload,channel:context?.job?.channel||job.channel};
  if(silentNeutro131060(savedPayload,{},clinicConfig,process.env))return;
  const text=[context?.savedInbound?.content,job.incoming_payload?.text].filter(Boolean).join("\n");
  const {hasClinicalMediaRisk}=require("../utils/aiReviewPolicy");
  const {isActiveSafetyConcern,isUrgentSafetyMessage,isExplicitStaffRequest}=require("../utils/attentionTriggers");
  const inheritedUrgency = job.incoming_payload?.__replyBatchRecovery?.urgentSafety === true ||
    context?.job?.incoming_payload?.__replyBatchRecovery?.urgentSafety === true;
  const category=inheritedUrgency||hasClinicalMediaRisk(text)||isActiveSafetyConcern(text)||isUrgentSafetyMessage(text)?"clinical":"information";
  // A genuine staff-owned conversation needs a guarded staff attention
  // record, not an AI review. The existing staff answer guard is retained.
  const adOnly=category==="information"&&!isExplicitStaffRequest(text)&&isNeutroAttentionScope({},clinicConfig,process.env);
  const review=await contacts.setAiReviewAttention(job.contact_id,mid,summary,category,{unansweredOnly:true,...(adOnly?{adAttentionOnly:true}:{})});
  if(review?.mode==="human" && !review.needs_attention)
    await contacts.setAttention(job.contact_id,true,summary,{unansweredInboundId:mid,...(adOnly?{adAttentionOnly:true}:{})});
}
// A recovered older enquiry may be blocked by the sender's existing
// delivery-attention gate. Never bypass that gate or silently complete it.
// Persist a separate, original-inbound review without replacing the delivery
// banner; the repository protects staff ownership and already-answered turns.
async function preserveBlockedRecoveredSecondaryReply({isRecovery,contact,inbound,text,jobId,
  inheritedUrgency=false,eligible=false,finalBoundary=false}={},contacts=contactsRepo){
  const content=String(text||"").trim();
  if(!isRecovery||eligible||!jobId||!contact?.id||!inbound?.id||
      contact.mode!=="ai"||contact.takeover_by!=null||contact.whatsapp_opt_out_at||
      !content||/^(?:hi|hello|hey|ok(?:ay)?|thanks|thank you|terima kasih|你好|您好|好的|谢谢|謝謝)[.!。！\s]*$/iu.test(content))return false;
  if(!finalBoundary && !(contact.needs_attention===true &&
      /^Delivery (?:failed|unconfirmed):/u.test(String(contact.attention_reason||""))))return false;
  const {hasClinicalMediaRisk}=require("../utils/aiReviewPolicy");
  const {isActiveSafetyConcern,isUrgentSafetyMessage}=require("../utils/attentionTriggers");
  const category=inheritedUrgency||hasClinicalMediaRisk(content)||isActiveSafetyConcern(content)||isUrgentSafetyMessage(content)?"clinical":"information";
  await contacts.setAiReviewAttention(contact.id,inbound.id,
    "Recovered customer enquiry was not sent because secondary WhatsApp reply eligibility is blocked. Staff should check the unanswered message.",
    category,{unansweredOnly:true});
  return true;
}

// Require a concrete answer to a repeated or explicitly quoted question.
// Unknown, mixed, or clinical enquiries retain their staff review.
function isCoveredRecoveryQuestion(evidence) {
  if (!evidence) return false;
  const question = String(evidence.question || "").trim();
  const reply = String(evidence.reply || "").trim();
  if (!question || !reply || (evidence.quoted !== true && question !== String(evidence.newer_question || "").trim())) return false;
  const { hasClinicalMediaRisk } = require("../utils/aiReviewPolicy");
  const { isActiveSafetyConcern, isUrgentSafetyMessage, isExplicitStaffRequest } = require("../utils/attentionTriggers");
  if (hasClinicalMediaRisk(question) || isActiveSafetyConcern(question) || isUrgentSafetyMessage(question) || isExplicitStaffRequest(question)) return false;
  const config = require("../config/clinicConfig");
  const facts = require("../utils/verifiedPricingBusinessFacts");
  const {detectMessageLanguage} = require("../utils/chatLanguage");
  const language = detectMessageLanguage(reply) || detectMessageLanguage(question) || "zh";
  if (facts.standaloneLocationQuestion(question)) {
    const answer = facts.confirmedSingleBranchLocationAnswer({customerText:question,branches:config.branches,language,resolvedLanguage:language,omitInvitation:true});
    return Boolean(answer && facts.verifyLocationDraft(reply,answer,{allowNeutralCourtesy:true}) === "verified_address_only");
  }
  if (facts.standaloneBusinessHoursQuestion(question)) {
    const answer = facts.confirmedBusinessHoursAnswer({customerText:question,hours:config.hours,language});
    return Boolean(answer && facts.verifyBusinessHoursDraft(reply,answer,{allowNeutralCourtesy:true}));
  }
  const singlePrice = /^(?:(?:how much (?:is|for)|price (?:of|for)|harga)\s+(?:3d|9d|pelvic correction|pelvic treatment|pulse wave)|(?:3d|9d|骨盆调理|骨盆調理|小颜术|小顏術|脉冲波|脈衝波)\s*(?:多少钱|多少錢|价格|價格|价钱|價錢|收费|收費|price|harga|how much))\s*[?？.!。]*$/iu;
  if (!singlePrice.test(question)) return false;
  const service = value => {
    const labels = String(value || "").normalize("NFKC");
    const matches = [/\b3\s*d\b|小[颜顏]/iu, /\b9\s*d\b|逆[龄齡]/iu, /pelvic|骨盆/iu, /pulse\s*wave|[脉脈][冲衝]波/iu].map((pattern,i)=>pattern.test(labels)?i:-1).filter(i=>i>=0);
    return matches.length===1 ? matches[0] : null;
  };
  const wanted = service(question);
  // An optional missing audit is not evidence. Only accepted, verified,
  // single-treatment quotes can suppress an older explicit price question.
  if (wanted===null || evidence.pricing_approved!==true || evidence.pricing_mode!=="enabled" ||
      !["approved_price_quoted","approved_service_price_quoted"].includes(evidence.pricing_reply_status) ||
      service(evidence.pricing_treatment)!==wanted) return false;
  // Even with the approved audit, do not treat an unrelated monetary amount
  // as the requested price. Restrict to a single service in the same clause.
  return reply.split(/[\n。！？!?;；]+|(?<!\d)\.(?!\d)/u).some(clause=>
    service(clause)===wanted && /\bRM\s*\d[\d,]*(?:\.\d{1,2})?\b/iu.test(clause) &&
    !/(?:not|instead|but|rather than|unavailable|cannot|can't|不[是能]|而是|没有|沒有|bukan|tetapi)/iu.test(clause));
}

// The same answer/attention rule applies to both recovery paths. Only
// a proven processed burst member with an unambiguously social message can
// skip a review without verified answer evidence. Never infer burst membership
// from message order or a later reservation alone.
async function reviewSupersededJob(job, contacts, repository) {
  const evidence = typeof repository.getNewerAcceptedReplyEvidence === "function"
    ? await repository.getNewerAcceptedReplyEvidence(job.contact_id, job.message_id) : null;
  const inheritedUrgency = job.incoming_payload?.__replyBatchRecovery?.urgentSafety === true;
  if (!inheritedUrgency && isCoveredRecoveryQuestion(evidence)) return;
  if (!inheritedUrgency && typeof repository.hasAcceptedReplyBatchCoverage === "function" &&
      await repository.hasAcceptedReplyBatchCoverage(job.contact_id, job.id)) {
    const context = await repository.getJobContext(job.id);
    const text = String(context?.savedInbound?.content || "").trim();
    if (context && /^(?:hi|hello|hey|thank you|thanks|terima kasih|你好|您好|谢谢|謝謝)[.!。！\s]*$/iu.test(text)) return;
  }
  await recordUnansweredRecoveryReview(job,contacts,repository,
    "An earlier customer message could not be answered before a newer reply. Staff should check whether any question remains unanswered.");
}

async function flagTerminalFailure(
  job,
  contacts = contactsRepo,
  repository = inboundProcessingRepo
) {
  if (!job || Number(job.attempts) < MAX_PROCESSING_ATTEMPTS) return false;
  try {
    const summary="A customer message could not be processed after multiple automatic retries. Staff review is required.";
    await recordUnansweredRecoveryReview(job,contacts,repository,summary);
  } catch (err) {
    // Do not mark the job terminal until the staff-attention write succeeds.
    // That leaves it discoverable so a later sweep can try the handoff again.
    console.error(
      `Failed to flag terminal inbound-processing job ${job.id} for staff attention:`,
      err
    );
    return false;
  }

  try {
    await repository.markTerminal(job.id);
    return true;
  } catch (err) {
    // Staff has already been alerted, so the customer is safe. Leaving
    // terminal_at unset simply makes a later sweep retry this bookkeeping.
    console.error(
      `Failed to mark inbound-processing job ${job.id} terminal after staff handoff:`,
      err
    );
    return false;
  }
}

/**
 * Resolves pre-ACK durable Meta message_edit placeholders. The resolver only
 * needs to turn the opaque Meta message id into a normal durable customer
 * message; the ordinary inbound-processing recovery immediately below then
 * handles preparation/AI/outbound work in the same sweep.
 */
async function recoverMetaResolutionJobs({
  repository = inboundProcessingRepo,
  resolveJob = metaMessaging.resolveClaimedMessageEditJob,
  storeIncoming = storeIncomingMessage,
} = {}) {
  if (typeof repository.claimRecoverableMetaResolutions !== "function") return 0;

  const jobs = await repository.claimRecoverableMetaResolutions({
    limit: RECOVERY_BATCH_SIZE,
    staleAfterSeconds: STALE_PROCESSING_SECONDS,
    maxAttempts: MAX_PROCESSING_ATTEMPTS,
  });

  for (const job of jobs) {
    try {
      const incoming = await resolveJob(job);
      if (!incoming) {
        await repository.markMetaResolutionCompleted(job.id);
        continue;
      }

      // storeIncomingMessage atomically creates the ordinary customer message
      // + processing job and then completes this resolution row. If a standard
      // message webhook already created the same message, its dedupe path still
      // completes the resolution row without generating duplicate reply work.
      await storeIncoming(incoming);
    } catch (err) {
      console.error(`Failed to recover Meta message resolution job ${job.id}:`, err);
      const failed = await repository.markMetaResolutionFailed(job.id, err).catch(() => null);
      if (failed && Number(failed.attempts) >= MAX_PROCESSING_ATTEMPTS) {
        await repository.markMetaResolutionTerminal(job.id).catch((terminalErr) => {
          console.error(
            `Failed to mark exhausted Meta resolution job ${job.id} terminal:`,
            terminalErr
          );
        });
      }
    }
  }

  if (typeof repository.listExhaustedMetaResolutions !== "function") return jobs.length;
  const exhausted = await repository.listExhaustedMetaResolutions({
    limit: RECOVERY_BATCH_SIZE,
    staleAfterSeconds: STALE_PROCESSING_SECONDS,
    maxAttempts: MAX_PROCESSING_ATTEMPTS,
  });
  for (const job of exhausted) {
    console.error(
      `Meta message resolution job ${job.id} exhausted ${job.attempts} attempts; ` +
      `leaving the durable failure for diagnostics.`
    );
    await repository.markMetaResolutionTerminal(job.id).catch((err) => {
      console.error(`Failed to mark Meta resolution job ${job.id} terminal:`, err);
    });
  }
  return jobs.length + exhausted.length;
}

async function reconcileRecoveredOutbound(
  job,
  {
    repository = inboundProcessingRepo,
    contacts = contactsRepo,
    attempt: suppliedAttempt,
  } = {}
) {
  if (!job || typeof repository.getOutboundAttempt !== "function") return false;

  const attempt =
    suppliedAttempt === undefined
      ? await repository.getOutboundAttempt(job.id)
      : suppliedAttempt;
  if (!attempt) return false;

  const deliveryStatus = String(attempt.delivery_status || "").toLowerCase();
  const providerMessageId =
    attempt.provider_message_id || attempt.whatsapp_message_id || null;
  const finalizedOutcome = String(attempt.outcome || "").toLowerCase();

  const activeWhatsappRetry = ["scheduled", "processing", "attention_pending"].includes(
    String(attempt.whatsapp_retry_status || "").toLowerCase()
  );

  // A transient provider rejection may already have been handed to the
  // dedicated durable WhatsApp retry queue. That queue now owns the exact
  // saved outbound text and all later delivery/attention recovery. Completing
  // the inbound job here prevents restart recovery from raising delivery
  // attention and then causing the retry worker to cancel itself.
  if (activeWhatsappRetry) {
    await repository.markCompleted(job.id);
    return true;
  }

  const accepted =
    finalizedOutcome === "accepted" ||
    Boolean(providerMessageId) ||
    ["pending", "sent", "delivered", "read"].includes(deliveryStatus);
  const rejected =
    finalizedOutcome === "rejected" ||
    deliveryStatus === "failed";
  const cancelled = finalizedOutcome === "cancelled";

  if (rejected) {
    try {
      if (typeof contacts.setDeliveryAttention !== "function") {
        throw new Error("Delivery-attention persistence is unavailable.");
      }
      await contacts.setDeliveryAttention(
        job.contact_id,
        `Delivery failed: ${attempt.error_text || attempt.delivery_error || "The automated reply was rejected by the messaging provider."}`,
        attempt.assistant_message_id || job.assistant_message_id || null
      );
    } catch (err) {
      console.error(
        `Failed to restore delivery attention for recovered inbound job ${job.id}:`,
        err
      );
      const attentionErr = new Error(
        "Recovered rejected reply could not restore staff delivery attention."
      );
      attentionErr.code = "DELIVERY_ATTENTION_RESTORE_FAILED";
      attentionErr.cause = err;
      throw attentionErr;
    }
  }

  if (accepted || rejected || cancelled) {
    await repository.markCompleted(job.id);
    return true;
  }

  // The assistant row was reserved before the provider call, but no durable
  // provider outcome exists. The process may have died either just before or
  // just after Meta accepted the request. Mark the visible message unconfirmed
  // so it is excluded from future AI context and never looks successfully sent.
  const ambiguousReason =
    "Delivery could not be confirmed because the server restarted during this automated reply. Check the customer chat before replying to avoid sending it twice.";
  if (
    finalizedOutcome !== "ambiguous" &&
    typeof repository.markOutboundAttemptAmbiguous === "function"
  ) {
    const ambiguousResult = await repository.markOutboundAttemptAmbiguous(
      job.id,
      ambiguousReason
    );

    // A provider outcome may have become durable after the first read but
    // before this recovery transaction acquired its locks. Re-read that state
    // rather than overwriting it as ambiguous.
    if (ambiguousResult?.marked === false) {
      if (String(ambiguousResult.state?.outcome || "").toLowerCase() !== "ambiguous") {
        return reconcileRecoveredOutbound(job, { repository, contacts });
      }
    } else if (ambiguousResult?.message) {
      realtimeEvents.publish("conversation_changed", {
        contactId: ambiguousResult.message.contact_id,
        messageId: ambiguousResult.message.id,
        deliveryStatus: ambiguousResult.message.delivery_status,
        deliveryError: ambiguousResult.message.delivery_error,
        reason: "delivery_status",
      });
    }
  }

  // Automatic resend would risk a duplicate customer reply, so hand this one
  // to staff instead.
  try {
    await contacts.setAttention(
      job.contact_id,
      true,
      "An automated reply was interrupted during delivery and may already have reached the customer. Review the conversation before replying."
    );
  } catch (err) {
    console.error(
      `Failed to flag ambiguous outbound attempt for inbound job ${job.id}:`,
      err
    );
    return true;
  }

  await repository.markTerminal(job.id);
  return true;
}

async function runInboundProcessingRecovery({
  repository = inboundProcessingRepo,
  resumeJob = resumeIncomingProcessingJob,
  processBatch,
  contacts = contactsRepo,
  resolveMetaJob = metaMessaging.resolveClaimedMessageEditJob,
  storeIncoming = storeIncomingMessage,
} = {}) {
  if (recoverySweepRunning) return { workCount: 0 };
  if (typeof processBatch !== "function") {
    throw new TypeError("runInboundProcessingRecovery requires processBatch.");
  }

  recoverySweepRunning = true;
  let workCount = 0;
  try {
    // Resolve opaque Instagram/Facebook message_edit notifications first. Any
    // customer messages created here are pending ordinary jobs and are picked
    // up by claimRecoverable immediately below, so restart recovery remains one
    // ordered pipeline rather than a second reply path.
    workCount += await recoverMetaResolutionJobs({
      repository,
      resolveJob: resolveMetaJob,
      storeIncoming,
    });

    const jobs = await repository.claimRecoverable({
      limit: RECOVERY_BATCH_SIZE,
      staleAfterSeconds: STALE_PROCESSING_SECONDS,
      maxAttempts: MAX_PROCESSING_ATTEMPTS,
    });
    workCount += jobs.length;

    for (const group of groupJobsByContact(jobs)) {
      const handledJobIds = new Set();
      const outboundAttempts = new Map();
      let coveredThroughMessageId = null;
      let outboundLookupError = null;

      // Read all durable outbound fences before replaying any job for this
      // contact. If even one lookup fails, the relationship between these
      // recovered messages and prior provider sends is unknown. Fail closed for
      // the whole contact group and retry on a later sweep instead of risking a
      // duplicate AI reply from an older burst item.
      if (typeof repository.getOutboundAttempt === "function") {
        for (let index = group.length - 1; index >= 0; index -= 1) {
          const job = group[index];
          try {
            outboundAttempts.set(
              job.id,
              await repository.getOutboundAttempt(job.id)
            );
          } catch (err) {
            outboundLookupError = err;
            console.error(
              `Failed to read recovered outbound state for inbound job ${job.id}:`,
              err
            );
            break;
          }
        }
      }

      if (outboundLookupError) {
        for (const job of group) {
          const failed = await repository
            .markFailed(job.id, outboundLookupError)
            .catch(() => null);
          await flagTerminalFailure(failed || job, contacts, repository);
        }
        continue;
      }

      // A newer reservation is a duplicate-send fence, not proof that older
      // jobs belonged to its burst or that their enquiries were answered.
      for (let index = group.length - 1; index >= 0; index -= 1) {
        const job = group[index];
        try {
          const outboundAttempt = outboundAttempts.get(job.id) || null;

          // A proven unsent, reconciled attempt cannot cover another inbound.
          // Keep the fence for accepted/uncertain sends, active exact-message
          // retries, and failed reconciliation (handled in the catch below).
          const provenUnsent = outboundAttempt &&
            ["cancelled","rejected"].includes(String(outboundAttempt.outcome || "").toLowerCase()) &&
            !outboundAttempt.provider_message_id && !outboundAttempt.whatsapp_message_id &&
            !["pending","sent","delivered","read"].includes(String(outboundAttempt.delivery_status || "").toLowerCase()) &&
            !["scheduled","processing","attention_pending"].includes(String(outboundAttempt.whatsapp_retry_status || "").toLowerCase());
          if (outboundAttempt && !provenUnsent) {
            const messageId = Number(job.message_id);
            if (Number.isSafeInteger(messageId)) {
              coveredThroughMessageId = coveredThroughMessageId == null
                ? messageId
                : Math.max(coveredThroughMessageId, messageId);
            }
          }

          if (
            await reconcileRecoveredOutbound(job, {
              repository,
              contacts,
              attempt: outboundAttempt,
            })
          ) {
            handledJobIds.add(job.id);
          }
        } catch (err) {
          // Do not replay an older enquiry if newer delivery reconciliation
          // failed; its delivery/staff attention state is not yet reliable.
          if (outboundAttempts.get(job.id)) {
            const messageId=Number(job.message_id);
            if(Number.isSafeInteger(messageId)) coveredThroughMessageId=coveredThroughMessageId==null
              ? messageId : Math.max(coveredThroughMessageId,messageId);
          }
          console.error(`Failed to reconcile recovered outbound job ${job.id}:`, err);
          const failed = await repository.markFailed(job.id, err).catch(() => null);
          await flagTerminalFailure(failed || job, contacts, repository);
          handledJobIds.add(job.id);
        }
      }

      const items = [];
      for (const job of group) {
        if (handledJobIds.has(job.id)) continue;

        const messageId = Number(job.message_id);
        if (
          coveredThroughMessageId != null &&
          Number.isSafeInteger(messageId) &&
          messageId < coveredThroughMessageId
        ) {
          try {
            await enqueueReplyConversation(replyQueueKeyForRecoveredItems([{incoming:job.incoming_payload,contact:{id:job.contact_id}}]), async()=>{
              await reviewSupersededJob(job,contacts,repository);
              await repository.markCompleted(job.id);
            });
          } catch (err) {
            console.error(
              `Failed to complete superseded inbound job ${job.id}:`,
              err
            );
            const failed = await repository.markFailed(job.id, err).catch(() => null);
            await flagTerminalFailure(failed || job, contacts, repository);
          }
          continue;
        }

        try {
          const item = await resumeJob(job);
          // Opt-outs deliberately complete their durable job during prepare and
          // return null because there must be no automated outbound response.
          if (item) items.push({ ...item, replyBatchRecovery: job.incoming_payload?.__replyBatchRecovery || null });
        } catch (err) {
          console.error(`Failed to restore inbound processing job ${job.id}:`, err);
          const failed = await repository.markFailed(job.id, err).catch(() => null);
          await flagTerminalFailure(failed || job, contacts, repository);
        }
      }

      if (!items.length) continue;
      try {
        // Messages from the same contact are replayed together in message-id
        // order. Use the same reply queue as live typing bursts so restart
        // recovery can never race a fresh message from this customer.
        await enqueueReplyConversation(
          replyQueueKeyForRecoveredItems(items),
          () => processClaimedBatch(items, async (batch,progress)=>{
            const ready=[];
            for(const item of batch){
              const job=group.find(candidate=>Number(candidate.id)===Number(item.processingJobId));
              // This read runs INSIDE the live reply lane, not before waiting
              // behind a possibly newer accepted provider send.
              if(job && typeof repository.hasNewerOutboundAttempt==="function" &&
                await repository.hasNewerOutboundAttempt(job.contact_id,job.message_id)){
                await reviewSupersededJob(job,contacts,repository);
                progress.onItemProcessed(item);
              }else ready.push(item);
            }
            if(ready.length)await processBatch(ready,{...progress,isRecovery:true});
          }, repository)
        );
      } catch (err) {
        console.error(
          `Recovered inbound batch for contact ${group[0]?.contact_id} failed:`,
          err
        );
        const failures = err.inboundProcessingFailures || group;
        for (const failed of failures) {
          await flagTerminalFailure(failed, contacts, repository);
        }
      }
    }

    // A process can die immediately after leasing the final allowed attempt.
    // Such a stale job is no longer retryable, so surface it to staff instead
    // of allowing it to disappear forever just because the crash happened at
    // the exact retry boundary.
    const exhaustedJobs = await repository.listExhausted({
      limit: RECOVERY_BATCH_SIZE,
      staleAfterSeconds: STALE_PROCESSING_SECONDS,
      maxAttempts: MAX_PROCESSING_ATTEMPTS,
    });
    workCount += exhaustedJobs.length;
    for (const job of exhaustedJobs) {
      await flagTerminalFailure(job, contacts, repository);
    }

    if (Date.now() - lastPrunedAt >= PRUNE_INTERVAL_MS) {
      lastPrunedAt = Date.now();
      await repository.pruneCompleted({
        olderThanHours: COMPLETED_RETENTION_HOURS,
      }).catch((err) => {
        console.warn("Failed to prune completed inbound-processing jobs:", err?.message || err);
      });
    }

    return { workCount };
  } catch (err) {
    console.error("Inbound processing recovery sweep failed:", err);
    throw err;
  } finally {
    recoverySweepRunning = false;
  }
}

function recoveryDelayForResult(result, { runCount }) {
  if (Number(result?.workCount) > 0) return RECOVERY_SWEEP_INTERVAL_MS;
  // A fresh processing lease from the previous Render instance may not be stale
  // during the first startup sweep. Recheck once just after the lease window,
  // then become truly idle.
  if (runCount === 1) {
    return STALE_PROCESSING_SECONDS * 1000 + STALE_RECHECK_GRACE_MS;
  }
  return IDLE_RECOVERY_SWEEP_INTERVAL_MS;
}

function startInboundProcessingRecovery({ processBatch } = {}) {
  if (typeof processBatch !== "function") {
    throw new TypeError("startInboundProcessingRecovery requires processBatch.");
  }
  if (recoveryTimer && !recoveryTimer.state().stopped) {
    return () => recoveryTimer.stop();
  }

  recoveryTimer = createAdaptiveWorkerTimer({
    run: () => runInboundProcessingRecovery({ processBatch }),
    delayForResult: recoveryDelayForResult,
    errorRetryDelayMs: RECOVERY_SWEEP_INTERVAL_MS,
    label: "Inbound processing recovery",
  });
  return recoveryTimer.start();
}

// The durability phase emits this only when a durable job genuinely needs a
// recovery safety check. Normal webhook replies still use the immediate live
// path and are never delayed by this timer.
realtimeEvents.subscribe("durable_inbound_pending", (payload) => {
  if (payload?.reason === "meta_resolution") {
    wakeInboundProcessingRecovery(0);
    return;
  }
  if (payload?.reason === "prepare_failed") {
    wakeInboundProcessingRecovery(RECOVERY_SWEEP_INTERVAL_MS);
    return;
  }
  wakeInboundProcessingRecovery(
    STALE_PROCESSING_SECONDS * 1000 + STALE_RECHECK_GRACE_MS
  );
});

module.exports = {
  COMPLETED_RETENTION_HOURS,
  IDLE_RECOVERY_SWEEP_INTERVAL_MS,
  MAX_PROCESSING_ATTEMPTS,
  RECOVERY_BATCH_SIZE,
  RECOVERY_SWEEP_INTERVAL_MS,
  STALE_PROCESSING_SECONDS,
  claimLiveItem,
  flagTerminalFailure,
  groupJobsByContact,
  markBatchFailed,
  isCoveredRecoveryQuestion,
  processClaimedBatch,
  preserveBlockedRecoveredSecondaryReply,
  recoverMetaResolutionJobs,
  reconcileRecoveredOutbound,
  replyQueueKeyForRecoveredItems,
  runInboundProcessingRecovery,
  startInboundProcessingRecovery,
  wakeInboundProcessingRecovery,
};
