# Secondary follow-up and media database work, 8 December 2026

## Evidence and scope

Read-only production investigation used Neon control-plane counters and existing
Render logs. No production SQL, customer messages or database connections were
used. The observed deployed commit was 7a3e933b; implementation starts from main
c153fa7f, retaining the merged PR #814 conversation changes.

Log window: 2026-12-07 09:10 to 2026-12-08 08:39 Asia/Kuala_Lumpur.
The process acquired database connections 23,539 times: WhatsApp ingress 8,360,
secondary media 3,420, primary follow-ups 3,213, secondary service 2,724,
secondary marketing 1,092. Acquisitions are neither query counts nor CU shares.
Secondary service/marketing issued 612/548 preliminary hints, with 34/6 hints
reporting overdue work. Media had 68 runs, 67 accepted sends and one empty run;
its recovery timer was not an empty polling loop in this window.

Project counter at 2026-12-08T00:40:14.201Z: compute_time_seconds 171594,
active_time_seconds 371255, data_transfer_bytes 574750567. Prior observation at
2026-12-07T00:14:16.018Z: 140800 compute seconds, 311919 active seconds,
487465767 transfer bytes. This gives approximately 8.40 CU-hours/day over a
24.43-hour interval, not a verified billing total. These observations precede
this release and cannot establish its savings.

## Changes

- Contact-specific secondary events read a bound list of contact IDs at the
  earliest service, ordinary marketing, extended marketing or general marketing
  candidate seed. All original consent, ownership, appointment and send guards
  remain. Unknown contact IDs, configuration changes and restart recovery read
  the whole sender. Legacy billing receipts also remain global because they can
  affect a sender-wide alarm.
- A scoped hint never postpones the established global deadline. New earlier
  deadlines advance the timer. An hourly global backstop remains, daytime only;
  the existing 00:00-06:59 MYT quiet-hours check requires no database read.
  Concurrent events are retained for the next run. Overdue or uncertain hints
  fall back to the existing full send scan and global scheduling hint.
- Media eligibility, current contact routing and pending clinical-review evidence
  share one fresh read at each existing pre-send boundary. Policy and language
  remain independently checked, including after media preparation/upload. No
  eligibility result is cached across provider calls.
- Signed receipts with both phone and BSUID addresses resolve them in one locked
  ownership query. Ambiguous matches roll back. Every status still gets a fresh
  lookup and the existing durable receipt/message update. Single-address
  receipts retain their prior lookup.
- Existing in-memory diagnostics additionally count scoped_hint_query and
  global_hint_query. No new production polling or diagnostic SQL.

## Validation and rollout

Unit coverage checks independent customer deadlines, event bursts, in-flight
updates, malformed/failed hints, hourly recovery, legacy billing receipts,
all marketing lane parameter layouts, media takeover/review during upload,
and ambiguous or unmatched multi-address receipts. The existing isolated
PostgreSQL integration fixture also compiles/executes all new read shapes;
its database is CI's test database, never Neon.

Deploy only a reviewed, CI-green commit. There are no migrations or new
configuration switches. Reverting the code restores the earlier behavior.
Do not pause reply handling or customer-requested media as part of this rollout.

## 24-48-hour comparison

1. Verify the live Render commit contains this change. A merge alone is not a
   deployment. Record the successful live timestamp and the first available
   Neon management counter snapshot, including observation timestamp.
2. At approximately 24 and 48 hours, compare compute seconds / 3600, active
   hours and transfer deltas within the same consumption period. State the exact
   observation interval and any gap between deployment and the first snapshot.
   Reset counters or plan changes invalidate direct cross-period subtraction.
3. Read existing Render diagnostics for scoped/global hint counts, full scans,
   slow-hint warnings, media accepted/runs, receipt failures and pool activity.
   Difference cumulative counters per process; account for deployments/restarts.
   Compare similar traffic levels and hours. Acquisitions cannot attribute CU
   cost, and provider acceptance does not establish confirmed delivery.
4. Report customer handling failures visible in logs, missing evidence, and
   whether the observed rate fits the remaining Free allowance. Never claim
   verified delivery or exact query cost without evidence.
5. Use Neon management APIs only. Never run SELECT, EXPLAIN, pg_stat_statements,
   open a database connection, wake compute, or modify plans/settings/data.
   Check old project steep-forest-44509907 endpoints through management only.
