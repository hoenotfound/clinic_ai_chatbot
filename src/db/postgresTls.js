"use strict";

// pg lets URL SSL parameters override an explicit ssl object. Keep certificate
// validation authoritative even for older Neon URLs using sslmode=require.
const URL_TLS_OPTIONS = ["ssl", "sslmode", "sslcert", "sslkey", "sslrootcert", "uselibpqcompat"];
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function deployedEnvironment(env = process.env) {
  return ["production", "staging"].includes(String(env.NODE_ENV || "").toLowerCase()) ||
    String(env.RENDER || "").toLowerCase() === "true";
}

function parsePostgresUrl(connectionString) {
  let url;
  try {
    url = new URL(connectionString);
  } catch (_) {
    // Node's ERR_INVALID_URL carries the complete input, including userinfo.
    // Do not preserve the original error as a cause or attach the URL.
    throw new Error("Invalid PostgreSQL connection URL.");
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error("Expected a PostgreSQL connection URL.");
  }
  return url;
}

function verifiedPostgresOptions(connectionString, env = process.env) {
  // Some unit tests import database modules without opening a connection.
  if (!connectionString) return { connectionString, ssl: { rejectUnauthorized: true } };

  const url = parsePostgresUrl(connectionString);
  const queryHosts = url.searchParams.getAll("host");
  const local = !deployedEnvironment(env) && LOOPBACK_HOSTS.has(url.hostname) &&
    queryHosts.every(host => LOOPBACK_HOSTS.has(host));

  // Managed databases use the system trust store. Do not silently discard
  // custom certificates or keys if an operator has explicitly configured them.
  if (["sslcert", "sslkey", "sslrootcert"].some(key => url.searchParams.get(key))) {
    throw new Error("Custom PostgreSQL TLS files require an explicitly reviewed configuration.");
  }
  for (const key of URL_TLS_OPTIONS) url.searchParams.delete(key);
  // pg-connection-string treats direct negotiation as an implicit SSL value
  // that would override the explicit verification configuration. Pass it
  // separately instead.
  const negotiation = url.searchParams.get("sslnegotiation");
  if (negotiation && !["direct", "postgres"].includes(negotiation)) {
    throw new Error("Unsupported PostgreSQL SSL negotiation mode.");
  }
  url.searchParams.delete("sslnegotiation");

  return {
    connectionString: url.toString(),
    ssl: local ? false : { rejectUnauthorized: true },
    ...(negotiation ? { sslnegotiation: local ? "postgres" : negotiation } : {}),
  };
}

module.exports = { deployedEnvironment, parsePostgresUrl, verifiedPostgresOptions };
