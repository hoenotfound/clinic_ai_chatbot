"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const VERSION_FILE = "portal-build-version.json";
const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREVIEW_HEADER = "x-portal-free-window-preview";
const PREVIEW_PROTOCOL = "idle-safe-v1";

function readPortalBuildVersion(buildPath) {
  try {
    const { buildVersion } = JSON.parse(fs.readFileSync(path.join(buildPath, VERSION_FILE), "utf8"));
    return typeof buildVersion === "string" && TOKEN.test(buildVersion) ? buildVersion : null;
  } catch {
    return null;
  }
}

// Per-service process only. The production portal currently runs one Render
// instance. A rebuild changes the build ID; a restart alone does not. A manual
// refresh is a best-effort broadcast to clients of this running instance.
function createPortalRefreshController({ buildVersion, makeId = randomUUID } = {}) {
  let refreshId = null;
  function respond(res) {
    res.set("Cache-Control", "no-store");
    if (!buildVersion) return res.status(503).json({ error: "Portal version is unavailable." });
    return res.json({ buildVersion, refreshId });
  }
  return {
    // Public, opaque build/refresh identifiers only. No session/user lookup,
    // customer information, or database operation on any periodic check.
    status(_req, res) {
      return respond(res);
    },
    // Mounted after fresh requireAuth and CSRF/origin checks. Do not trust a
    // browser-supplied role. The generation does not change application data.
    request(req, res) {
      res.set("Cache-Control", "no-store");
      if (req.user?.role !== "admin") return res.status(403).json({ error: "Administrator access required." });
      if (!buildVersion) return respond(res);
      refreshId = makeId();
      return respond(res);
    },
  };
}

// Legacy bundles cannot be instructed to reload until they have this feature.
// Their minute polling used this display-only GET without a protocol header.
// Reject before requireAuth (which itself reads Neon). Never return customer
// data or a positive billing verdict; the actual template picker/send routes
// and all of their fresh authorization and billing checks are unchanged.
function rejectLegacyFreeWindowPreview(req, res, next) {
  if (!["GET", "HEAD"].includes(req.method) ||
      !/^\/[^/]+\/whatsapp-template-free-window\/?$/i.test(req.path) ||
      req.get(PREVIEW_HEADER) === PREVIEW_PROTOCOL) return next();
  return res.set("Cache-Control", "no-store").status(409).json({
    code: "PORTAL_REFRESH_REQUIRED",
    error: "Refresh the Inbox to check the free-entry window.",
  });
}

module.exports = { readPortalBuildVersion, createPortalRefreshController, rejectLegacyFreeWindowPreview };
