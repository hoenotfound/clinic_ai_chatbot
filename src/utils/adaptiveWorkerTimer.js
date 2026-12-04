const { withDatabaseActivitySource } = require("./databaseActivityContext");
const { recordWorkerRun } = require("./workerActivityMetrics");

function normalizeDelay(delayMs) {
  if (delayMs === null || delayMs === undefined) return null;
  const value = Number(delayMs);
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.round(value));
}

function createAdaptiveWorkerTimer({
  run,
  includeRunTrigger = false,
  delayForResult = () => null,
  errorRetryDelayMs = 60 * 1000,
  logger = console,
  label = "background worker",
  now = Date.now,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout,
} = {}) {
  if (typeof run !== "function") {
    throw new TypeError("createAdaptiveWorkerTimer requires a run function.");
  }
  if (typeof delayForResult !== "function") {
    throw new TypeError("delayForResult must be a function.");
  }

  let timer = null;
  let timerDueAt = null;
  let running = false;
  let stopped = true;
  let pendingWakeDueAt = null;
  let pendingWakeTrigger = null;
  let runCount = 0;

  function clearScheduledTimer() {
    if (timer) clearTimeoutImpl(timer);
    timer = null;
    timerDueAt = null;
  }

  function schedule(delayMs, trigger) {
    const delay = normalizeDelay(delayMs);
    if (stopped || delay === null) return false;

    const dueAt = now() + delay;
    if (timer && timerDueAt !== null && timerDueAt <= dueAt) {
      return false;
    }

    clearScheduledTimer();
    timerDueAt = dueAt;
    timer = setTimeoutImpl(() => execute(trigger), delay);
    timer?.unref?.();
    return true;
  }

  function wake(delayMs = 0, trigger = "wake") {
    const delay = normalizeDelay(delayMs);
    if (stopped || delay === null) return false;

    if (running) {
      const dueAt = now() + delay;
      if (pendingWakeDueAt === null || dueAt < pendingWakeDueAt) {
        pendingWakeDueAt = dueAt;
        pendingWakeTrigger = trigger;
      }
      return true;
    }

    return schedule(delay, trigger);
  }

  async function execute(trigger) {
    if (stopped) return;
    clearScheduledTimer();

    if (running) {
      const dueAt = now();
      if (pendingWakeDueAt === null || pendingWakeDueAt > dueAt) {
        pendingWakeDueAt = dueAt;
        pendingWakeTrigger = trigger;
      }
      return;
    }

    running = true;
    runCount += 1;
    const startedAtMs = Date.now();
    let result;
    let failed = false;

    try {
      const task = includeRunTrigger ? () => run({ trigger }) : run;
      result = await withDatabaseActivitySource(label, task);
    } catch (err) {
      failed = true;
      const failureLabel = includeRunTrigger ? `${label} failed (${trigger}):` : `${label} failed:`;
      logger.error?.(failureLabel, err);
    } finally {
      // Diagnostics are deliberately outside the worker's success/failure path.
      try { recordWorkerRun(label, Date.now() - startedAtMs, failed); } catch (_) {}
      running = false;
      if (stopped) return;

      let nextDelay;
      try {
        nextDelay = normalizeDelay(failed
          ? errorRetryDelayMs
          : delayForResult(result, { runCount }));
      } catch (error) {
        // A failing delay-calculation callback must not strand the timer
        // permanently, even if another event tried to wake it mid-run.
        logger.error?.(`${label} scheduling failed:`, error);
        nextDelay = normalizeDelay(errorRetryDelayMs);
        failed = true;
      }
      // An event arriving during a sweep must not postpone an earlier
      // deadline calculated by that same sweep. Null means the worker
      // otherwise sleeps, in which case a pending event still wakes it.
      // Pending event deadlines are absolute: time spent in the running job
      // must not restart the event's batching interval.
      const pendingDelay = pendingWakeDueAt === null ? null : Math.max(0, pendingWakeDueAt - now());
      const wakeWins = pendingDelay !== null
        && (nextDelay === null || pendingDelay < nextDelay);
      const delay = wakeWins ? pendingDelay : nextDelay;
      const nextTrigger = wakeWins ? pendingWakeTrigger : failed ? "error_retry" : "scheduled";
      pendingWakeDueAt = null;
      pendingWakeTrigger = null;
      schedule(delay, nextTrigger);
    }
  }

  function start(initialDelayMs = 0) {
    if (!stopped) return stop;
    stopped = false;
    runCount = 0;
    pendingWakeDueAt = null;
    pendingWakeTrigger = null;
    schedule(initialDelayMs, "startup");
    return stop;
  }

  function stop() {
    stopped = true;
    pendingWakeDueAt = null;
    pendingWakeTrigger = null;
    clearScheduledTimer();
  }

  function state() {
    return {
      running,
      stopped,
      scheduled: Boolean(timer),
      dueAt: timerDueAt,
      runCount,
    };
  }

  return { start, stop, wake, state };
}

module.exports = { createAdaptiveWorkerTimer, normalizeDelay };
