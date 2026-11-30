// Only scoring/conversation summaries and ad reporting use this switch.
// An expired value is inert, including after a service restart.
function optionalWorkersPausedUntil(env = process.env, nowMs = Date.now()) {
  return timedPauseUntil(env.OPTIONAL_WORKERS_PAUSED_UNTIL, nowMs);
}

function timedPauseUntil(value, nowMs = Date.now()) {
  const raw = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) return null;
  const cutoff = Date.parse(raw);
  return Number.isFinite(cutoff) && cutoff > nowMs ? cutoff : null;
}

function optionalWorkersPauseDelay(result, nowMs = Date.now()) {
  if (!Number.isFinite(result?.pausedUntil)) return null;
  // Node timers overflow above a signed 32-bit delay.
  return Math.min(2147483647, Math.max(0, result.pausedUntil - nowMs));
}

module.exports = { optionalWorkersPausedUntil, optionalWorkersPauseDelay, timedPauseUntil };
