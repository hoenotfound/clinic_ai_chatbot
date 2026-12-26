# Phase 2: production security monitoring

## Scope
- Observe rejected public traffic, failed login responses and rejected webhook requests.
- Keep the existing unknown-route limit and staff login thresholds. Use one client address policy for both. On Render, use the same CF-Connecting-IP trust assumption already used by staff login, validating and canonicalizing the IPv4/IPv6 address (including mapped IPv4); otherwise fall back to the direct socket. Do not trust arbitrary forwarded headers. If edge identity is absent, clients may share a fallback bucket. Header syntax alone does not prove edge provenance. Render documents its proxy infrastructure and recommends using forwarded client IP information; the exact CF-Connecting-IP behaviour must be verified in production before changing the existing trust assumption.
- No new database migrations, queries, polling, customer message changes, or webhook blocking. Existing valid portal pages and working static assets bypass the unknown-path limiter.
- This is application-level monitoring, not a firewall or proof of compromise. In-memory detector and limiter state are per process and reset on restart; multi-instance deployment would need a shared store.

## Default behaviour
Monitoring is on by default (disable with `SECURITY_TRAFFIC_MONITOR_ENABLED=false`). A five-minute incident window records 404/429 responses, login rejections (400/401/403/429), webhook rejections (401/403/429), denied API access (401/403 except routine current-user session checks), and fixed common probe-pattern categories. Separate warnings are emitted once per category per window at the thresholds: 100 missing routes, 40 rate-limited requests, 15 login rejections, 20 webhook rejections, 40 denied API requests, or 20 possible probe patterns. A completed summary is emitted on the next request after that window; normal responses do not increment counts. Low-volume events only create a single completed window summary, never per-request logs; idle windows produce none. Missing webhook-looking paths returning 404 are counted as missing routes, not valid webhook deliveries. Counts are not proof of attack; missing files and expired credentials may be legitimate.

Look for `[Security traffic]` in Render application logs. Each warning/summary includes coarse route/outcome categories source-mode totals (Render header, Render peer fallback, direct peer, or unknown), and up to eight ephemeral pseudonymous source samples; at most 64 source buckets per window are tracked. No raw path, IP address, username, customer reference, header, query, credentials or response body is logged. Source identifiers correlate only during one process lifetime; log retention follows Render's service configuration. No historical source attribution is possible for the December 26 incidents.

## Optional operator notification
Set these Render environment variables only after confirming the intended private operator chat:
- `SECURITY_ALERT_TELEGRAM_ENABLED=true`
- `SECURITY_ALERT_TELEGRAM_CHAT_ID=<operator chat ID>`
- Existing `TELEGRAM_BOT_TOKEN` must be configured and authorized to send to that chat.

The notification contains only aggregate counts. It does not implicitly use the customer alert chat. It is best-effort, with a 15-minute cooldown per fixed incident category and one in-flight delivery per process. A bounded queue keyed by category lets separate incidents notify independently. Failure emits a safe warning; no durable retry queue is added. Render warnings remain available independently of Telegram. Keep notifications disabled until the operator destination is confirmed.

## Release verification
1. Review CI, merge and deploy through the normal Render workflow.
2. Check health, authenticated portal access, known static assets, signed webhook handling, and customer/follow-up delivery records. Do not flood live endpoints to test thresholds; local regression tests simulate both incidents.
3. Monitor security warnings and broader HTTP metrics. After deploy, inspect a completed window summary following a single harmless rejected test request to check whether Render header or peer fallback was used. Verify header provenance with Render support if uncertain; do not trust arbitrary forwarded headers or log raw addresses. If legitimate login or portal traffic is affected, investigate shared proxy identity and route categories; disable only the new monitor if needed, retaining existing rate limiting.
4. Review staff user access, session settings, and unused staging services separately. Do not disable services until dependencies, webhook assignments, and rollback requirements are confirmed.
