# Neutro December compute savings, first safe batch

Baseline: production Render logs from 4 Dec 00:00–08:24 MYT show 898 WhatsApp ingress acquisitions, 286 secondary service follow-up, 205 secondary marketing follow-up, 204 lead scoring, and 117 secondary media acquisitions. Acquisitions are not CU-hours. Two media runs accepted actual images; do not throttle them.

Changes:
- For known successful secondary delivery events, both proactive follow-up schedulers use a non-sliding 30-second receipt wake. Earlier due deadlines win, failed receipt and new-message/booking/opt-out/config events wake immediately. Unknown receipt events retain 3 seconds. This affects only follow-up candidate scheduling, not inbound processing, delivery reconciliation or provider sends.
- Routine lead-scoring message events batch for at most 30 seconds when the existing NEUTRO_IDLE_MAINTENANCE_ALIGN_ENABLED=true flag is enabled. NEUTRO_ROUTINE_SCORING_BATCH_MS=0 restores immediate routine checks. Inactivity deadlines, terminal Telegram fallback, pinned retries, startup and config wakes are unchanged. Direct AI reply generation is not gated by this timer.
- No change to inbound webhook, durable inbound queue, AI model, pricing decision, media enqueues, media retries, quiet-hour exceptions for solicited pricing and verified customer-requested result images, or staff booking recovery.

Validation: full CI; verify both numbers with controlled test messages during 00:00–07:00 MYT including plain enquiry, price enquiry, requested result images and appointment enquiry; verify ordinary unsolicited scheduled promotions remain quiet and resume at 07:00. Check passive pool metrics and CU-hour deltas at comparable volume, not repeated active SQL probes. Never replay production customer messages. Roll back this PR if reply/follow-up regression occurs. Do not merge or deploy before CI is green.

Follow-on work: benchmark exact current Inbox and status-receipt query plans, verify idle recovery and secondary media attribution, then consider compute cap in an isolated environment. Cumulative table statistics alone do not justify an index migration or lowering live maximum CU. Do not claim a measured CU reduction until after deployment.
