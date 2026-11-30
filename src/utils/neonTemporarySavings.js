const { timedPauseUntil, optionalWorkersPauseDelay } = require("./optionalWorkersPause");

function temporarySavingsUntil(env = process.env, nowMs = Date.now()) {
  return timedPauseUntil(env.NEON_TEMPORARY_SAVINGS_UNTIL, nowMs);
}

// Only use after a fresh queue read proves that no work is due or pending.
// Explicit enqueue/receipt wakes still interrupt the idle timer.
function idleMediaRecoveryDelay(normalDelay, env = process.env, nowMs = Date.now()) {
  const pausedUntil = temporarySavingsUntil(env, nowMs);
  if (pausedUntil) return optionalWorkersPauseDelay({ pausedUntil }, nowMs);
  // Apply only to verified empty queues. Keep a bounded safety scan even if
  // an enqueue notification is lost; pending/claimed deadlines bypass this.
  const configured = Number(env.NEON_MEDIA_IDLE_CHECK_MS);
  const idleFloor = Number.isFinite(configured) && configured > 0
    ? Math.min(24 * 60 * 60 * 1000, Math.max(60 * 60 * 1000, configured))
    : 0;
  return Math.max(normalDelay, idleFloor);
}

module.exports = { temporarySavingsUntil, idleMediaRecoveryDelay };
