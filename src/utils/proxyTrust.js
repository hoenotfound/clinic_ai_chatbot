const { isIP } = require("node:net");

function isRenderEnvironment(env = process.env) {
  return String(env?.RENDER || "").trim().toLowerCase() === "true";
}

function resolveTrustProxy(env = process.env) {
  const configured = String(env?.TRUST_PROXY_HOPS || "").trim();
  if (configured) {
    const hops = Number(configured);
    if (!Number.isInteger(hops) || hops < 0 || hops > 10) {
      throw new Error("TRUST_PROXY_HOPS must be an integer from 0 to 10.");
    }
    return hops === 0 ? false : hops;
  }

  // This setting is used so Express can reconstruct the original HTTPS
  // protocol behind Render. Security-sensitive rate limiting does not use
  // req.ip; it uses the existing Render CF-Connecting-IP policy instead.
  return isRenderEnvironment(env) ? 1 : false;
}

function renderClientIp(headers = {}) {
  const raw = headers?.["cf-connecting-ip"];
  if (Array.isArray(raw)) {
    if (raw.length !== 1) return null;
    return renderClientIp({ "cf-connecting-ip": raw[0] });
  }

  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value || value.includes(",")) return null;
  return value;
}

// Use the same address policy for public fallback, login and security telemetry.
// A malformed or missing edge header falls back to the direct peer. Never
// trust arbitrary X-Forwarded-For or Express req.ip for security decisions.
function normalizeSecurityIp(value) {
  if (typeof value !== "string") return null;
  const ip = value.trim().toLowerCase();
  if (ip.length > 64 || ip.includes("%")) return null;
  const version = isIP(ip);
  if (version === 4) return ip;
  if (version !== 6) return null;
  // WHATWG URL canonicalizes valid IPv6, including embedded dotted IPv4.
  // Validate before parsing so non-IP host strings cannot become identities.
  const canonical = new URL("http://[" + ip + "]/").hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
  if (mapped) {
    const high = parseInt(mapped[1], 16);
    const low = parseInt(mapped[2], 16);
    return [high >> 8, high & 255, low >> 8, low & 255].join(".");
  }
  return canonical;
}

// A syntactically valid edge header is not proof of origin. Retain the
// pre-existing Render trust policy, but expose the source mode to aggregate
// diagnostics so operators can check the actual deployed proxy behaviour.
// Never fall back to arbitrary forwarded headers.
function extractSecurityClientIdentity(req, env = process.env) {
  const render = isRenderEnvironment(env);
  if (render) {
    const address = normalizeSecurityIp(renderClientIp(req?.headers));
    if (address) return { address, mode: "render_header" };
  }
  const address = normalizeSecurityIp(req?.socket?.remoteAddress ||
    req?.connection?.remoteAddress);
  if (address) return { address, mode: render ? "render_peer_fallback" : "direct_peer" };
  return { address: "unknown", mode: "unknown" };
}

function extractSecurityClientIp(req, env = process.env) {
  return extractSecurityClientIdentity(req, env).address;
}

function rightmostForwardedAddress(value) {
  const raw = Array.isArray(value) ? value.join(",") : String(value || "");
  const addresses = raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return addresses.length ? addresses[addresses.length - 1] : null;
}

module.exports = {
  extractSecurityClientIdentity,
  extractSecurityClientIp,
  normalizeSecurityIp,
  isRenderEnvironment,
  renderClientIp,
  resolveTrustProxy,
  rightmostForwardedAddress,
};
