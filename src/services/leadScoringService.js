const { optionalWorkersPausedUntil, optionalWorkersPauseDelay } = require("../utils/optionalWorkersPause");
const clinicConfig = require("../config/clinicConfig");
const configRepo = require("../db/configRepo");
const leadScoringRepo = require("../db/leadScoringRepo");
const leadScoringFailureRecoveryRepo = require("../db/leadScoringFailureRecoveryRepo");
const realtimeEvents = require("../utils/realtimeEvents");
const { createAdaptiveWorkerTimer } = require("../utils/adaptiveWorkerTimer");
const { createCoalescedImmediateWake } = require("../utils/followUpWakePolicy");
const { createLeadScoringWorkScope, createLeadScoringBatchRun, createInactivityWakeScheduler } = require("../utils/leadScoringWorkScope");
const { scoreLeadConversation, nextLeadScoringModelRetryAt, restoreLeadScoringModelCooldowns } = require("./leadScoringAiService");
const { isSecondaryAutomationEligible } = require("./whatsappSecondaryAdsOnlyEligibility");
const telegramAlerts = require("./telegramAlertService");
const {getPoolActivitySnapshot}=require("./databasePoolActivity");

// Retained for compatibility and short failure retries. The worker no longer
// polls Postgres every minute while there is no conversation activity.
const LEAD_SCORING_CHECK_INTERVAL_MS = 60 * 1000;
const LEAD_SCORING_BATCH_SIZE = 5;
const MAX_TRANSCRIPT_MESSAGES = 80;
const MAX_TRANSCRIPT_CHARS = 30_000;
const STALE_RECOVERY_GRACE_MS = 5 * 1000;

let leadScoringTimer = null;
let staleRecoveryTimer = null;
const pendingScoringScope = createLeadScoringWorkScope();
const inactivityWakes = createInactivityWakeScheduler({
  wake: contactIds => {
    contactIds.forEach(id => pendingScoringScope.noteContact(id));
    pendingScoringScope.requireRun();
    leadScoringTimer?.wake(0);
  },
});

// Delayed, durable scoring/Telegram retries must survive unrelated early
// conversation_changed wakes. An adaptive worker only owns one next wake,
// and wake(0) replaces it. Keep independent retry deadlines, rearming the
// nearest timer after each one fires without losing later retry deadlines.
function createPinnedWakeScheduler({
  wake,
  now = Date.now,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout,
} = {}) {
  if (typeof wake !== "function") throw new TypeError("Pinned scheduler needs a wake function");
  const deadlines = new Set();
  let timer = null;
  let nextDueAt = null;

  function arm() {
    if (timer) clearTimeoutImpl(timer);
    timer = null;
    nextDueAt = deadlines.size ? Math.min(...deadlines) : null;
    if (nextDueAt === null) return;
    timer = setTimeoutImpl(() => {
      timer = null;
      nextDueAt = null;
      const current = now();
      for (const dueAt of deadlines) if (dueAt <= current) deadlines.delete(dueAt);
      // Arm the next independent deadline even if this wake causes a run
      // to overlap a newly arriving customer message.
      arm();
      wake(0);
    }, Math.max(0, nextDueAt - now()));
    timer?.unref?.();
  }

  function schedule(delayMs) {
    const delay = Number(delayMs);
    if (!Number.isFinite(delay) || delay < 0) return false;
    const dueAt = now() + Math.round(delay);
    if (deadlines.has(dueAt)) return false;
    deadlines.add(dueAt);
    if (nextDueAt === null || dueAt < nextDueAt) arm();
    return true;
  }

  function clear() {
    if (timer) clearTimeoutImpl(timer);
    timer = null;
    nextDueAt = null;
    deadlines.clear();
  }

  function state() {
    return { nextDueAt, pendingCount: deadlines.size };
  }

  return { schedule, clear, state };
}

const pinnedLeadScoringWakes = createPinnedWakeScheduler({
  wake: () => wakeLeadScoring(0),
});
function schedulePinnedLeadScoringWake(delayMs) {
  return pinnedLeadScoringWakes.schedule(delayMs);
}

function isValidTimestamp(value) {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function getTelegramSummaryActivatedAt() {
  const value = clinicConfig.telegramConversationSummary?.activatedAt;
  return isValidTimestamp(value) ? value : null;
}

async function ensureConversationAnalysisActivation() {
  if (!telegramAlerts.isTelegramEnabled()) return null;

  const existing = getTelegramSummaryActivatedAt();
  if (existing) return existing;

  // When Telegram summaries are introduced while automatic scoring is already
  // active, inherit that existing boundary instead of reprocessing old chats.
  // Otherwise start from now so enabling summary-only mode never causes a
  // historical conversation flood.
  const automaticActivatedAt = clinicConfig.leadScoring?.activatedAt;
  const activatedAt = isValidTimestamp(automaticActivatedAt)
    ? automaticActivatedAt
    : new Date().toISOString();

  await configRepo.updateConfig({
    telegramConversationSummary: { activatedAt },
  });
  return activatedAt;
}

function getActiveSettings() {
  const settings = clinicConfig.leadScoring;
  const automaticTemperatureEnabled = settings?.enabled === true;
  const telegramSummaryEnabled = telegramAlerts.isTelegramEnabled();

  if (!automaticTemperatureEnabled && !telegramSummaryEnabled) {
    return null;
  }

  const automaticActivatedAt = isValidTimestamp(settings?.activatedAt)
    ? settings.activatedAt
    : null;
  const summaryActivatedAt = getTelegramSummaryActivatedAt();
  const analysisActivatedAt = telegramSummaryEnabled
    ? summaryActivatedAt
    : automaticActivatedAt;

  if (
    !Number.isInteger(settings?.inactivityMinutes) ||
    settings.inactivityMinutes < 5 ||
    settings.inactivityMinutes > 30 ||
    !Number.isInteger(settings.maxConversationMinutes) ||
    settings.maxConversationMinutes < 30 ||
    settings.maxConversationMinutes > 120 ||
    !Number.isInteger(settings.maxMessages) ||
    settings.maxMessages < 20 ||
    settings.maxMessages > 80 ||
    !analysisActivatedAt
  ) {
    return null;
  }

  return {
    inactivityMinutes: settings.inactivityMinutes,
    maxConversationMinutes: settings.maxConversationMinutes,
    maxMessages: settings.maxMessages,
    activatedAt: analysisActivatedAt,
    autoTemperatureEnabled:
      automaticTemperatureEnabled && automaticActivatedAt !== null,
    temperatureActivatedAt: automaticActivatedAt,
  };
}

function shouldApplyAutomaticTemperature(initialSettings, liveSettings, candidate) {
  // Custom test/injected settings from older callers omit these fields. Treat
  // omission as the historical enabled behavior, while the real settings
  // getter always returns explicit booleans.
  if (initialSettings.autoTemperatureEnabled === false) return false;
  if (liveSettings.autoTemperatureEnabled === false) return false;

  const initialActivation = initialSettings.temperatureActivatedAt || null;
  const liveActivation = liveSettings.temperatureActivatedAt || null;
  if (initialActivation && liveActivation && initialActivation !== liveActivation) {
    return false;
  }

  const activation = liveActivation || initialActivation;
  if (!activation) return true;
  if (!isValidTimestamp(candidate.latest_customer_at)) return false;

  return Date.parse(candidate.latest_customer_at) >= Date.parse(activation);
}

// Keep the newest context if a long conversation exceeds the prompt budget.
// Messages remain in chronological order and are never cut in the middle.
function trimTranscript(messages) {
  const kept = [];
  let totalChars = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const chars = String(message.content || "").length;
    if (kept.length > 0 && totalChars + chars > MAX_TRANSCRIPT_CHARS) break;
    kept.push(message);
    totalChars += chars;
  }
  return kept.reverse();
}

function delayUntilTelegramRetry(nextRetryAt, nowMs = Date.now()) {
  if (!nextRetryAt) return null;
  const dueAt = Date.parse(nextRetryAt);
  if (!Number.isFinite(dueAt)) return null;
  return Math.max(1000, dueAt - nowMs);
}

function buildScoringFailureFallback(failure = {}) {
  const attempts = Number(failure.attempts);
  return {
    alertType: "ai_scoring_failed",
    summaryUnavailable: true,
    attempts: Number.isInteger(attempts) && attempts > 0 ? attempts : leadScoringRepo.MAX_ATTEMPTS,
    summary: {},
  };
}

async function queueScoringFailureFallback({
  failure,
  queueConversationSummary,
}) {
  return queueConversationSummary({
    leadId: failure.lead_id,
    throughMessageId: failure.through_message_id,
    score: buildScoringFailureFallback(failure),
  });
}

function createLeadScoringRunner({
  repository = leadScoringRepo,
  scoreConversation = scoreLeadConversation,
  settingsGetter = getActiveSettings,
  queueConversationSummary = telegramAlerts.queueConversationSummary,
  flushConversationSummaries = telegramAlerts.flushConversationSummaries,
  ensureAnalysisActivation = repository === leadScoringRepo
    ? ensureConversationAnalysisActivation
    : null,
  recoverStaleTerminalFailures = repository === leadScoringRepo
    ? leadScoringFailureRecoveryRepo.recoverStaleTerminalProcessingFailures
    : null,
  // Every run-side schedule is a delayed retry: keep it independently pinned
  // rather than letting a newer immediate activity wake cancel it.
  scheduleWake = schedulePinnedLeadScoringWake,
  // Injected in tests. Only real Gemini scoring enforces its model cooldown:
  // mock scoring/repositories keep their prior deterministic behavior.
  getModelRetryAt = repository === leadScoringRepo && scoreConversation === scoreLeadConversation
    ? nextLeadScoringModelRetryAt : () => null,
  restoreModelCooldowns = repository === leadScoringRepo && scoreConversation === scoreLeadConversation
    ? restoreLeadScoringModelCooldowns : null,
  clock = Date.now,
  env = process.env,
} = {}) {
  let sweepRunning = false;
  let modelCooldownRestored = false;

  return async function runLeadScoring({ contactIds } = {}) {
    const pausedUntil = optionalWorkersPausedUntil(env, clock());
    if (pausedUntil) return { pausedUntil, hasMore: false };
    if (sweepRunning) return;

    if (typeof ensureAnalysisActivation === "function") {
      try {
        await ensureAnalysisActivation();
      } catch (activationErr) {
        console.error(
          "Failed to initialize Telegram conversation-summary analysis:",
          activationErr
        );
      }
    }

    const settings = settingsGetter();
    if (!settings) return;

    sweepRunning = true;
    try {
      if (!modelCooldownRestored && typeof restoreModelCooldowns === "function") {
        try {
          await restoreModelCooldowns({ clock });
          modelCooldownRestored = true;
        } catch (error) {
          // A metrics outage must not disable scoring or customer replies.
          console.warn("[Lead scoring] Could not restore model cooldowns:", error);
        }
      }
      const candidates = await repository.findCandidates({
        ...settings,
        // One lookahead row proves there is another batch without scheduling
        // a redundant scan whenever exactly five candidates are processed.
        limit: LEAD_SCORING_BATCH_SIZE + 1,
        ...(contactIds === undefined ? {} : { contactIds }),
      });

      let claimedCount = 0;
      let interrupted = false;

      // Process sequentially to keep model usage predictable on small hosts.
      for (const candidate of candidates.slice(0, LEAD_SCORING_BATCH_SIZE)) {
        const liveSettings = settingsGetter();
        if (!liveSettings || liveSettings.activatedAt !== settings.activatedAt) {
          interrupted = true;
          break;
        }

        const nextModelRetry = getModelRetryAt(clock());
        if (nextModelRetry) {
          const delay = delayUntilTelegramRetry(nextModelRetry, clock());
          if (delay !== null) scheduleWake(delay + 250);
          interrupted = true;
          // Do not claim a lead while every Gemini model is cooling down.
          // Claiming increments durable attempts, even when no API is called.
          break;
        }

        // The selector and final write both need to respect the audience
        // boundary if a sender/contact changes while the scoring queue runs.
        const secondaryCandidate = candidate.whatsapp_sender_key ===
          (process.env.WHATSAPP_SECONDARY_SENDER_KEY || "neutro_secondary");
        if (secondaryCandidate &&
            !await isSecondaryAutomationEligible(candidate.contact_id,{
                inboundMessageId:candidate.through_message_id
              })) continue;
        const claim = await repository.claimCandidate(candidate);
        if (!claim) continue;
        claimedCount += 1;

        try {
          const transcript = trimTranscript(
            await repository.getTranscript(
              candidate.contact_id,
              candidate.started_message_id,
              candidate.journey_started_at,
              candidate.through_message_id,
              MAX_TRANSCRIPT_MESSAGES
            )
          );
          if (!transcript.some((message) => message.role === "user")) {
            throw new Error("No customer messages were available for lead scoring.");
          }

          const score = await scoreConversation({
            messages: transcript,
            lead: candidate,
          });

          // If all conversation analysis was paused, or its durable activation
          // boundary changed while the AI call was running, discard this result.
          // Toggling only automatic temperature is handled separately below so
          // the AI summary can still complete for Telegram.
          const settingsAfterScore = settingsGetter();
          if (
            !settingsAfterScore ||
            settingsAfterScore.activatedAt !== settings.activatedAt
          ) {
            await repository.markScoreCancelled(claim.id);
            continue;
          }

          if (secondaryCandidate &&
              !await isSecondaryAutomationEligible(candidate.contact_id,{
                inboundMessageId:candidate.through_message_id
              })) {
            await repository.markScoreCancelled(claim.id);
            continue;
          }
          const completion = await repository.completeScore({
            scoreId: claim.id,
            leadId: candidate.lead_id,
            throughMessageId: candidate.through_message_id,
            triggerType: candidate.trigger_type,
            score,
            allowTemperatureUpdate: shouldApplyAutomaticTemperature(
              settings,
              settingsAfterScore,
              candidate
            ),
          });

          if (completion?.status === "completed") {
            try {
              // Queue every completed score snapshot. The Telegram queue checks
              // the current latest message and the inactivity threshold before
              // sending, so a time/message ceiling score can safely wait until
              // the conversation actually ends without another AI call.
              await queueConversationSummary({
                leadId: candidate.lead_id,
                throughMessageId: candidate.through_message_id,
                score,
              });
            } catch (telegramQueueErr) {
              console.error(
                `Failed to queue Telegram summary for lead ${candidate.lead_id}:`,
                telegramQueueErr
              );
            }
          }
        } catch (err) {
          const failure = err?.deferLeadScoringRetry === true &&
            typeof repository.markScoreDeferred === "function"
            ? await repository.markScoreDeferred(claim.id, err)
            : await repository.markScoreFailed(claim.id, err);
          console.error(
            `Lead scoring failed for lead ${candidate.lead_id}:`,
            err
          );

          if (
            failure &&
            !failure.terminal
          ) {
            const retryAfterCooldown = delayUntilTelegramRetry(err?.nextRetryAt, clock());
            scheduleWake(Math.max(
              leadScoringRepo.FAILED_RETRY_MINUTES * 60 * 1000,
              retryAfterCooldown == null ? 0 : retryAfterCooldown + 250
            ));
          }

          // A permanently failed AI score must not make the lead disappear from
          // the sales group's Telegram workflow. Queue a durable manual-review
          // alert for the same transcript boundary. It uses the normal inactivity
          // and newer-customer-message checks, but deliberately contains no AI
          // summary or AI temperature assessment.
          if (failure?.terminal &&
              (!secondaryCandidate ||
               await isSecondaryAutomationEligible(candidate.contact_id,{
                inboundMessageId:candidate.through_message_id
              }))) {
            try {
              await queueScoringFailureFallback({
                failure,
                queueConversationSummary,
              });
            } catch (telegramQueueErr) {
              // The recovery sweep below retries terminal scoring failures that
              // still have no Telegram queue row, including after a process crash.
              console.error(
                `Failed to queue Telegram fallback for lead ${candidate.lead_id}:`,
                telegramQueueErr
              );
            }
          }

          // Provider-wide/model-wide failures are retried by the durable
          // lead-scoring retry path. Stop this batch here so a Gemini outage
          // does not burn requests on every remaining lead in the same sweep.
          if (err?.stopLeadScoringSweep === true) {
            interrupted = true;
            break;
          }
        }
      }

      // If Render died while the final scoring attempt was still marked
      // processing, convert it to failed only after the existing stale timeout.
      // Any late AI completion then sees a non-processing score and is ignored.
      if (typeof recoverStaleTerminalFailures === "function") {
        try {
          await recoverStaleTerminalFailures();
        } catch (staleRecoveryErr) {
          console.error(
            "Failed to recover stale terminal lead-scoring attempts:",
            staleRecoveryErr
          );
        }
      }

      // Recover any terminal scoring failure that was committed before its
      // Telegram fallback could be queued (for example a Render restart between
      // those two operations). This also picks up eligible historical terminal
      // failures that pre-date the fallback behavior. The Telegram queue keeps
      // snapshot ordering monotonic, so an old recovery cannot replace a newer
      // queued summary.
      if (typeof repository.findTerminalFailuresNeedingAlert === "function") {
        try {
          const failures = await repository.findTerminalFailuresNeedingAlert({
            limit: LEAD_SCORING_BATCH_SIZE,
          });
          for (const failure of failures) {
            try {
              await queueScoringFailureFallback({
                failure,
                queueConversationSummary,
              });
            } catch (telegramQueueErr) {
              console.error(
                `Failed to recover Telegram fallback for lead ${failure.lead_id}:`,
                telegramQueueErr
              );
            }
          }
        } catch (fallbackRecoveryErr) {
          console.error(
            "Failed to recover terminal lead-scoring Telegram fallbacks:",
            fallbackRecoveryErr
          );
        }
      }

      // This runs even when automatic temperature updates are disabled. It is
      // important both for summary-only mode and for a queued conversation that
      // only became inactive several minutes after its AI analysis completed.
      const liveSettings = settingsGetter();
      if (liveSettings?.activatedAt === settings.activatedAt) {
        try {
          const telegramFlush = await flushConversationSummaries({
            inactivityMinutes: liveSettings.inactivityMinutes,
          });
          const retryDelayMs = delayUntilTelegramRetry(
            telegramFlush?.nextRetryAt,
            clock()
          );
          if (retryDelayMs !== null) {
            scheduleWake(retryDelayMs);
          }
        } catch (telegramFlushErr) {
          console.error("Telegram summary sweep failed:", telegramFlushErr);
        }
      }
      return {
        hasMore: candidates.length > LEAD_SCORING_BATCH_SIZE && claimedCount > 0 &&
          !interrupted && settingsGetter()?.activatedAt === settings.activatedAt,
      };
    } catch (err) {
      console.error("Lead scoring sweep failed:", err);
      // A failed scoped selector must not lose the consumed contact set.
      scheduleWake(LEAD_SCORING_CHECK_INTERVAL_MS);
    } finally {
      sweepRunning = false;
    }
  };
}

const runLeadScoring = createLeadScoringRunner();

function clearInactivityTimer() {
  inactivityWakes.clear();
}

function clearStaleRecoveryTimer() {
  if (staleRecoveryTimer) clearTimeout(staleRecoveryTimer);
  staleRecoveryTimer = null;
}

function wakeLeadScoring(delayMs = 0) {
  pendingScoringScope.requestFull();
  return leadScoringTimer?.wake(delayMs) || false;
}

function scheduleInactivityCheck(contactId = "global") {
  const settings = getActiveSettings();
  if (!settings) { clearInactivityTimer(); return false; }

  const inactivityMs = settings.inactivityMinutes * 60 * 1000;
  return inactivityWakes.schedule(inactivityMs, contactId);
}

/**
 * A final AI scoring attempt can still look freshly leased during the first
 * startup sweep after a Render restart. Keep one independent one-shot wake just
 * beyond that lease window. It must not be replaced by a shorter inactivity
 * timer, otherwise a 5-minute inactivity check can run too early and leave the
 * stale 10-minute processing row stranded indefinitely.
 */
function scheduleStaleRecoveryCheck() {
  clearStaleRecoveryTimer();
  if (!getActiveSettings()) return false;

  const staleRecoveryMs =
    leadScoringRepo.PROCESSING_STALE_MINUTES * 60 * 1000 +
    STALE_RECOVERY_GRACE_MS;
  staleRecoveryTimer = setTimeout(() => {
    staleRecoveryTimer = null;
    wakeLeadScoring(0);
  }, staleRecoveryMs);
  staleRecoveryTimer.unref?.();
  return true;
}

// Multiple message and voice-transcript events in the same synchronous turn
// describe one newly stored conversation state. Preserve immediate next-turn
// scoring, without repeating the worker wake or resetting the inactivity
// timer for every individual event. New turns still wake normally.
function createLeadScoringActivitySignal({
  wake, scheduleInactivity, scheduleMicrotask = queueMicrotask,
} = {}) {
  if (typeof wake !== "function" || typeof scheduleInactivity !== "function") {
    throw new TypeError("Lead scoring activity requires a wake and inactivity schedule");
  }
  return createCoalescedImmediateWake(() => {
    wake();
    scheduleInactivity();
  }, scheduleMicrotask);
}
// Routine CRM analysis is not part of inbound AI reply generation. On the
// already opted-in Neutro savings deployment, collect nearby conversation
// changes for at most five minutes. Existing inactivity, pinned retries,
// terminal Telegram and manual/config wakes still take precedence.
function routineLeadScoringDelay(env = process.env) {
  if (env.NEUTRO_IDLE_MAINTENANCE_ALIGN_ENABLED !== "true") return 0;
  const raw = env.NEUTRO_ROUTINE_SCORING_BATCH_MS;
  if (raw === undefined || raw === "") return 300_000;
  const delay = Number(raw);
  return Number.isFinite(delay) && delay >= 0 && delay <= 300_000 ? delay : 300_000;
}
const activitySignal = createLeadScoringActivitySignal({
  wake: () => leadScoringTimer?.wake(routineLeadScoringDelay(), "routine"),
  scheduleInactivity: () => {},
});
function shouldDeferRoutineScoring({trigger,env=process.env,hasInactivityWake,
  snapshot,nowMs=Date.now()}={}) {
  if(trigger!=="routine" || routineLeadScoringDelay(env)===0 || !hasInactivityWake)
    return false;
  if(snapshot?.observedSinceProcessStart!==true || !snapshot.lastAcquireAt)return false;
  const age=nowMs-new Date(snapshot.lastAcquireAt).getTime();
  return Number.isFinite(age) && age>60_000;
}
function noteLeadScoringActivity(contactId) {
  // Batch routine message-count checks briefly and run once after inactivity.
  // Real future turns, scheduled retries and manual/config wakes are unchanged.
  pendingScoringScope.noteContact(contactId);
  const id = Number(contactId);
  scheduleInactivityCheck(Number.isSafeInteger(id) && id > 0 ? id : "global");
  activitySignal();
}

function startLeadScoring() {
  if (leadScoringTimer && !leadScoringTimer.state().stopped) {
    return () => {
      clearInactivityTimer();
      clearStaleRecoveryTimer();
      pinnedLeadScoringWakes.clear();
      leadScoringTimer.stop();
    };
  }

  pendingScoringScope.requestFull();
  leadScoringTimer = createAdaptiveWorkerTimer({
    includeRunTrigger: true,
    run: createLeadScoringBatchRun({
      scope: pendingScoringScope,
      run: runLeadScoring,
      wake: () => leadScoringTimer?.wake(0),
      batchSize: LEAD_SCORING_BATCH_SIZE,
      shouldDefer: ({trigger}) => shouldDeferRoutineScoring({
        trigger,hasInactivityWake:inactivityWakes.hasPending(),
        snapshot:getPoolActivitySnapshot(),
      }),
    }),
    delayForResult: result => optionalWorkersPauseDelay(result),
    errorRetryDelayMs: LEAD_SCORING_CHECK_INTERVAL_MS,
    label: "Lead scoring worker",
  });
  const pausedUntil = optionalWorkersPausedUntil();
  if (pausedUntil) console.log(`Lead scoring and conversation summaries paused until ${new Date(pausedUntil).toISOString()}.`);
  const stopWorker = leadScoringTimer.start();
  scheduleInactivityCheck();
  scheduleStaleRecoveryCheck();

  return () => {
    clearInactivityTimer();
    clearStaleRecoveryTimer();
    pinnedLeadScoringWakes.clear();
    stopWorker();
  };
}

realtimeEvents.subscribe("conversation_changed", (payload) => {
  if (payload?.reason === "message" || payload?.reason === "message_updated") {
    noteLeadScoringActivity(payload.contactId);
  }
});

realtimeEvents.subscribe("telegram_alert_terminal", () => {
  // An actionable Telegram alert leaving pending/sending can change whether a
  // queued conversation summary should be superseded or released as fallback.
  wakeLeadScoring(0);
});

realtimeEvents.subscribe("config_changed", (payload) => {
  if (!payload?.keys?.includes("leadScoring")) return;
  wakeLeadScoring(0);
  clearInactivityTimer();
  scheduleInactivityCheck();
  scheduleStaleRecoveryCheck();
});

module.exports = {
  LEAD_SCORING_BATCH_SIZE,
  LEAD_SCORING_CHECK_INTERVAL_MS,
  MAX_TRANSCRIPT_CHARS,
  MAX_TRANSCRIPT_MESSAGES,
  STALE_RECOVERY_GRACE_MS,
  buildScoringFailureFallback,
  createLeadScoringRunner,
  createPinnedWakeScheduler,
  createLeadScoringActivitySignal,
  routineLeadScoringDelay,
  shouldDeferRoutineScoring,
  delayUntilTelegramRetry,
  ensureConversationAnalysisActivation,
  getActiveSettings,
  noteLeadScoringActivity,
  runLeadScoring,
  scheduleStaleRecoveryCheck,
  shouldApplyAutomaticTemperature,
  startLeadScoring,
  trimTranscript,
  wakeLeadScoring,
};
