"use strict";

const crypto = require("node:crypto");

// Domain-separated, sender-scoped pseudonym. Never send a raw phone number,
// BSUID or even an unkeyed per-customer hash to an external operator channel.
function rotationCustomerReference(identity, env = process.env) {
  const key = env.WHATSAPP_APP_SECRET || env.META_APP_SECRET;
  if (!key) return null;
  return crypto.createHmac("sha256", key).update(JSON.stringify([
    "whatsapp-rotation-review-v1", identity.accountId,
    identity.phoneNumberId, identity.previousUserId,
  ])).digest("hex").slice(0, 16);
}

function buildRotationInboxUrl(id, env = process.env) {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  try {
    const base = new URL(String(env.PUBLIC_BASE_URL || "").trim());
    // Only link to the configured HTTPS portal; never accept a link or
    // customer address supplied by a provider payload.
    if (base.protocol !== "https:" || base.username || base.password ||
        base.search || base.hash) return null;
    base.pathname = base.pathname.replace(/\/+$/, "") + "/inbox";
    base.searchParams.set("contact", String(id));
    return base.toString();
  } catch {
    return null;
  }
}

function rotationSenderLabel(item, env) {
  const matches = (account, phone) => /^[0-9]+$/.test(String(account || "")) &&
    /^[0-9]+$/.test(String(phone || "")) &&
    item.accountId === account && item.phoneNumberId === phone;
  if (matches(env.WHATSAPP_SECONDARY_WABA_ID, env.WHATSAPP_SECONDARY_PHONE_NUMBER_ID)) {
    return "Secondary WhatsApp";
  }
  if (matches(env.WHATSAPP_WABA_ID, env.WHATSAPP_PHONE_NUMBER_ID)) {
    return "Primary WhatsApp";
  }
  return "Registered WhatsApp sender (see audit)";
}

function rotationReviewLines(item, env = process.env) {
  const audit = /^[a-f0-9]{64}$/.test(item.fingerprint || "")
    ? item.fingerprint.slice(0, 12) : "unidentified";
  const lines = ["Audit ref: " + audit, "Sender: " + rotationSenderLabel(item, env)];
  const ref = /^[a-f0-9]{16}$/.test(item.customerReference || "")
    ? item.customerReference : null;
  lines.push(ref ? "Customer ref: " + ref : "Customer ref unavailable; use audit ref.");
  const reasons = {
    bsuid_identity_rotation_old_identity_not_bound: "Previous identity is not uniquely bound.",
    bsuid_identity_rotation_replacement_identity_already_bound: "Replacement identity belongs to a different contact.",
    bsuid_identity_rotation_conflicting_rotation_replay: "Conflicting identity rotation replay.",
  };
  lines.push("Reason: " + (reasons[item.field] || "Identity could not be safely applied."));
  const review = item.reviewContacts || {};
  const previous = buildRotationInboxUrl(review.previous, env);
  const replacement = buildRotationInboxUrl(review.replacement, env);
  if (previous && previous === replacement) {
    lines.push("Inbox (both identities; review only): " + previous);
  } else {
    if (previous) lines.push("Inbox (previous identity; review only): " + previous);
    if (replacement) lines.push("Inbox (replacement identity; review only): " + replacement);
  }
  if (!previous && !replacement) lines.push("Inbox: No verified conversation link available.");
  return lines;
}

module.exports = { rotationCustomerReference, rotationReviewLines };
