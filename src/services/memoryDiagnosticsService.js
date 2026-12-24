"use strict";

// Low-overhead, aggregate-only memory diagnostics for Render. We need both
// Node heap and container usage to distinguish JS retention from large buffers
// or native allocations. No request body, contact, phone or message is logged.
const { readFileSync } = require("node:fs");
const { takeOutboundPayloadSnapshot } = require("../utils/outboundPayloadDiagnostics");
const { takeWorkerActivity } = require("../utils/workerActivityMetrics");
const { snapshot: getWakeDiagnostics, snapshotSecondaryDue, snapshotPrimaryDiscovery, snapshotPricingDiscovery } =
  require("../utils/refreshWakeDiagnostics");
const { getPoolActivitySnapshot } = require("./databasePoolActivity");
const { pool } = require("../db/db");
const { installOutboundNetworkDiagnostics, takeOutboundNetworkSnapshot } =
  require("../utils/outboundNetworkDiagnostics");

// Only literal, audited source names may reach Render logs. Unknown sources
// are summed into "other" to avoid exposing arbitrary labels or identifiers.
const SAFE_POOL_SOURCES = new Set([
  "unattributed",
  "HTTP WhatsApp ingress",
  "HTTP Meta webhook",
  "HTTP Inbox list",
  "HTTP Inbox detail",
  "HTTP Inbox free-window",
  "HTTP Inbox realtime",
  "HTTP Inbox summary",
  "HTTP Inbox attribution",
  "HTTP Inbox delivery status",
  "HTTP Inbox thread",
  "HTTP Inbox media",
  "Inbox contact summary",
  "Inbox page secondary eligibility",
  "Inbox page index",
  "Inbox page hydration",
  "HTTP pipeline API",
  "HTTP configuration API",
  "HTTP auth API",
  "HTTP other API",
  "HTTP promo media",
  "HTTP health",
  "HTTP other",
  "Inbox full conversation list",
  "Inbox secondary eligibility",
  "Automated follow-up worker",
  "Secondary WhatsApp service followup scheduler",
  "Secondary WhatsApp marketing followup scheduler",
  "WhatsApp extended follow-up scheduler",
  "Staff waiting alert worker",
  "Lead scoring worker",
  "Meta Ads enrichment worker",
  "Meta Ads Insights sync",
  "Meta comment recovery worker",
  "Inbound processing recovery",
  "WhatsApp delivery-status recovery",
  "Strict RM0 result image queue",
  "Secondary WhatsApp AI media recovery",
  "Secondary WhatsApp Business App media recovery",
  "Secondary WhatsApp coexistence history import",
  "accepted Inbox appointment reminder recovery",
  "Customer retention sweep",
  "Customer purge-job prune",
]);
const safeCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

function summarizePoolActivity(snapshot = {}) {
  const totals = new Map();
  for (const row of Array.isArray(snapshot.bySource) ? snapshot.bySource : []) {
    const source = SAFE_POOL_SOURCES.has(row?.source) ? row.source : "other";
    const item = totals.get(source) || { source, last5Minutes: 0, last15Minutes: 0,
      acquiredTotal: 0 };
    for (const key of ["last5Minutes", "last15Minutes", "acquiredTotal"]) {
      const value = safeCount(row?.[key]);
      if (value !== null) item[key] += value;
    }
    totals.set(source, item);
  }
  const sortSources = (a,b) => b.last15Minutes - a.last15Minutes ||
    b.last5Minutes - a.last5Minutes || b.acquiredTotal - a.acquiredTotal;
  let bySource = [...totals.values()].sort(sortSources);
  if (bySource.length > 32) {
    // Reserve one row for unknown and lower-volume categories. All three
    // counters remain reconcilable even if more than 32 sources are active.
    const named = bySource.filter(row=>row.source!=="other");
    const other = {...(totals.get("other") || {source:"other",last5Minutes:0,
      last15Minutes:0,acquiredTotal:0})};
    for (const row of named.slice(31)) {
      for (const key of ["last5Minutes","last15Minutes","acquiredTotal"]) other[key]+=row[key];
    }
    bySource=[...named.slice(0,31),other].sort(sortSources);
  }
  return {
    acquiredTotal: safeCount(snapshot.acquiredTotal),
    connectedTotal: safeCount(snapshot.connectedTotal),
    removedTotal: safeCount(snapshot.removedTotal),
    last5Minutes: safeCount(snapshot.last5Minutes),
    last15Minutes: safeCount(snapshot.last15Minutes),
    openConnections: safeCount(snapshot.openConnections),
    idleConnections: safeCount(snapshot.idleConnections),
    waitingForConnection: safeCount(snapshot.waitingForConnection),
    lastAcquireAt: typeof snapshot.lastAcquireAt === "string" &&
      !Number.isNaN(Date.parse(snapshot.lastAcquireAt))
      ? new Date(snapshot.lastAcquireAt).toISOString() : null,
    bySource,
  };
}

const INTERVAL_MS = 60 * 1000;
const MIB = 1024 * 1024;
let timer = null;

function readCgroupBytes(file, readFile = readFileSync) {
  try {
    const raw = String(readFile(file, "utf8")).trim();
    if (!/^\d+$/.test(raw)) return null;
    const parsed = Number(raw);
    return Number.isSafeInteger(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

function readCgroupMemoryStat(readFile = readFileSync) {
  try {
    const values = new Map();
    for (const line of String(readFile("/sys/fs/cgroup/memory.stat", "utf8")).split("\n")) {
      const match = /^([a-z_]+) (\d+)$/.exec(line);
      if (match) values.set(match[1], Number(match[2]));
    }
    return values;
  } catch (_) {
    return new Map();
  }
}

function mib(bytes) {
  return Number.isFinite(bytes) && bytes >= 0
    ? Math.round((bytes / MIB) * 10) / 10
    : null;
}

function sampleMemory({
  memoryUsage = process.memoryUsage,
  uptime = process.uptime,
  readFile = readFileSync,
} = {}) {
  const usage = memoryUsage();
  const stat = readCgroupMemoryStat(readFile);
  return {
    rssMiB: mib(usage.rss),
    heapUsedMiB: mib(usage.heapUsed),
    heapTotalMiB: mib(usage.heapTotal),
    externalMiB: mib(usage.external),
    arrayBuffersMiB: mib(usage.arrayBuffers),
    containerUsedMiB: mib(readCgroupBytes("/sys/fs/cgroup/memory.current", readFile)),
    containerLimitMiB: mib(readCgroupBytes("/sys/fs/cgroup/memory.max", readFile)),
    containerAnonMiB: mib(stat.get("anon")),
    containerFileMiB: mib(stat.get("file")),
    containerShmemMiB: mib(stat.get("shmem")),
    containerSlabMiB: mib(stat.get("slab")),
    uptimeSeconds: Math.floor(uptime()),
  };
}

function startMemoryDiagnostics({
  env = process.env,
  logger = console,
  setIntervalFn = setInterval,
  sample = sampleMemory,
  wakeSnapshot = getWakeDiagnostics,
  poolSnapshot = getPoolActivitySnapshot,
} = {}) {
  if (timer || env.DA_MEMORY_DIAGNOSTICS_ENABLED === "false") return timer;
  if (!env.RENDER_SERVICE_ID && env.DA_MEMORY_DIAGNOSTICS_ENABLED !== "true") return null;
  // Diagnostics subscribe to existing network events; no new polling,
  // socket activity, SQL, request or customer-visible behavior.
  if (env.DA_OUTBOUND_PAYLOAD_DIAGNOSTICS_ENABLED === "true") {
    installOutboundNetworkDiagnostics({ env, databasePool: pool });
  }
  let samples = 0;
  const log = () => {
    try {
      // Piggyback on the existing timer every fifth minute. No extra jobs,
      // network, SQL or customer data. Keep Render log output compact.
      samples++;
      logger.info?.("[Memory diagnostics]", {
        ...sample(), workers: takeWorkerActivity(),
      });
      if (samples % 5 === 0) {
        const wake = wakeSnapshot();
        // Emit one compact JSON string instead of a nested object: Node's
        // util.inspect collapses nested arrays into [Object] in Render logs.
        // This uses fixed-category counters only. No IDs, event payloads,
        // customer content, network activity or database access.
        const summary = {
          last5Minutes: wake.last5Minutes,
          last15Minutes: wake.last15Minutes,
          top: wake.counters
            .filter(item => item.last5Minutes > 0)
            .sort((a, b) => b.last5Minutes - a.last5Minutes || a.key.localeCompare(b.key))
            .slice(0, 8)
            .map(item => ({ key: item.key, count: item.last5Minutes })),
        };
        logger.info?.(`[Refresh/wake diagnostics] ${JSON.stringify(summary)}`);
        // Existing five-minute diagnostics tick, no additional interval/SQL.
        // Reports exact skipped vs performed scans for both secondary lanes.
        logger.info?.(`[Secondary due scheduling] ${JSON.stringify(snapshotSecondaryDue())}`);
        logger.info?.(`[Primary follow-up discovery] ${JSON.stringify(snapshotPrimaryDiscovery())}`);
        logger.info?.(`[Standalone pricing discovery] ${JSON.stringify(snapshotPricingDiscovery())}`);
        // Piggyback on the same fifth-minute tick. In-memory node-pg pool
        // counters only: no SQL, new timer, network request, or DB wake-up.
        logger.info?.(`[Neon pool activity] ${JSON.stringify(summarizePoolActivity(poolSnapshot()))}`);
        if (env.DA_OUTBOUND_PAYLOAD_DIAGNOSTICS_ENABLED === "true") {
          logger.info?.(`[Outbound payload diagnostics] ${JSON.stringify(takeOutboundPayloadSnapshot())}`);
          logger.info?.(`[Outbound network diagnostics] ${JSON.stringify(takeOutboundNetworkSnapshot())}`);
        }
      }
    } catch (error) {
      // Diagnostics never interrupt primary WhatsApp or other service workers.
      logger.warn?.("[Memory diagnostics] sample unavailable");
    }
  };
  log();
  timer = setIntervalFn(log, INTERVAL_MS);
  timer?.unref?.();
  return timer;
}

module.exports = { INTERVAL_MS, mib, readCgroupBytes, readCgroupMemoryStat,
  sampleMemory, summarizePoolActivity, startMemoryDiagnostics };
