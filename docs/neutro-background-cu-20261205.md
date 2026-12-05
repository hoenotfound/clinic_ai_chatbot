# Reduce background database activity

## Behavior

For the existing `NEUTRO_IDLE_MAINTENANCE_ALIGN_ENABLED=true` deployment:

- Routine lead-scoring and summary sweeps triggered by new conversation activity collect work for up to five minutes instead of 30 seconds while traffic continues. If the app has made no database acquisition in the last minute and an inactivity wake is already pending, keep the contacts queued for that existing wake instead of causing another database wake. This uses only existing in-memory activity records. Quiet conversations can therefore wait until their configured inactivity deadline for routine scoring. Explicit `NEUTRO_ROUTINE_SCORING_BATCH_MS` overrides are honored, including `0` for immediate checks. Existing inactivity deadlines, urgent Telegram events, configuration changes, startup recovery and pinned retry times still take precedence. Inbound AI processing is unchanged.
- Signed secondary delivery receipts remain verified, committed and published to Inbox. In Neutro's existing delivery-only mode, a successful delivered/read receipt can skip a follow-up wake if this process already published a confirmed delivery for that exact sender, account, contact, message and WAMID. First delivery, failures, missing proof, reconciliation, unmatched/quarantined batches and billing-enabled flows retain their existing handling. No new SQL is added. Proof lasts at most six hours and 2,048 messages, and is discarded at restart. An eviction only restores normal checking.
- Appointment reminder recovery uses the shared hourly maintenance window only after a successful scan returned zero rows and zero eligible reminders. Nonempty or uncertain results retain the 30-minute fallback. Errors retry after one minute. A failed booking write still wakes repair immediately. The maximum discovery delay for work created without its normal wake increases from 30 to 60 minutes after an empty scan.

Customer replies on both numbers, requested pricing/result images, actual follow-up due times, consent, opt-outs and booking checks are unchanged. No database migration or Neon compute configuration change is needed.

## Validation and rollout

Unit tests exercise the real signed-receipt handler with fake database/provider dependencies, durable commit ordering, delivery/failure transitions, proof expiry/eviction, scoring batch draining and inactivity priority, and appointment recovery timers. Existing overnight inbound and requested-media regression tests remain applicable. These checks are not live delivery tests.

Required scoring work is marked in the queue independently of timer trigger labels. Inactivity expiry, global recovery and batch continuations therefore survive a routine timer at the same or an overdue deadline, including events arriving during an active batch. Tests cover both callback orders, delayed event-loop execution, bounded batch draining and clearing the marker so later quiet routine work can still defer.

After CI passes and deployment is approved, verify the deployed commit and existing alignment flag. If `NEUTRO_ROUTINE_SCORING_BATCH_MS` is explicitly `30000`, the override retains the old delay; use `300000` to opt into the larger batch. No environment variables were changed as part of this PR.

Compare passive application logs and Neon management counters over comparable 24-hour windows. Do not run production SQL or generate customer messages to measure savings. Query counts are not CU-hours and no percentage reduction is promised. The approximately 7.88 CU-hours/day observed before this change still exceeds the roughly 2.6/day remaining budget.

Reverting this PR restores prior behavior. Independently, setting the routine scoring override to `30000` restores the previous routine delay. Avoid disabling the shared alignment flag as a rollback for one change because it controls older savings too.
