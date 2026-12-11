-- Timing deferrals have not attempted provider delivery or consumed a failure retry.
ALTER TABLE pricing_reminder_preflight_retries
  DROP CONSTRAINT pricing_reminder_preflight_retries_attempts_check,
  ADD CONSTRAINT pricing_reminder_preflight_retries_attempts_check CHECK (attempts BETWEEN 0 AND 3);
