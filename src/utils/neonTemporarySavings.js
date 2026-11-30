const { timedPauseUntil, optionalWorkersPauseDelay } = require("./optionalWorkersPause");

function temporarySavingsUntil(env = process.env, nowMs = Date.now()) {
  return timedPauseUntil(env.NEON_TEMPORARY_SAVINGS_UNTIL, nowMs);
}

// Only use after a fresh queue read proves that no work is due or pending.
// Explicit enqueue/receipt wakes still interrupt the idle timer.
function idleMediaRecoveryDelay(normalDelay, env = process.env, nowMs = Date.now()) {
  const pausedUntil = temporarySavingsUntil(env, nowMs);
  return pausedUntil ? optionalWorkersPauseDelay({ pausedUntil }, nowMs) : normalDelay;
}

module.exports = { temporarySavingsUntil, idleMediaRecoveryDelay };
