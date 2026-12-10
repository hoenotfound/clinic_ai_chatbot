const https = require("https");
const { recordOutboundRequest } = require("../utils/outboundPayloadDiagnostics");
const telegramAlertRepo = require("../db/telegramAlertRepo");
const {isSecondaryAutomationEligible}=require("./whatsappSecondaryAdsOnlyEligibility");
const {pool}=require("../db/db");
const {isNeutroAttentionScope,attentionAdEvidenceSql,unavailableInboundSql}=require("../utils/neutroAttentionPolicy");
const telegramImmediateAlertRepo = require("../db/telegramImmediateAlertRepo");
const clinicConfig = require("../config/clinicConfig");
const { getOperationalLabels } = require("../utils/businessTerminology");
const { isBsuid, normalizeCustomerAddress, isPhoneAddress } =
  require("../utils/whatsappCustomerIdentity");

const TELEGRAM_MESSAGE_LIMIT = 4000;
const TELEGRAM_TIMEOUT_MS = 8000;
const TELEGRAM_FLUSH_BATCH_SIZE = 5;

function isTelegramEnabled(env = process.env) {
  return (
    String(env.TELEGRAM_ALERTS_ENABLED || "").toLowerCase() === "true" &&
    Boolean(env.TELEGRAM_BOT_TOKEN) &&
    Boolean(env.TELEGRAM_CHAT_ID)
  );
}

function clean(value, fallback = "Not captured") {
  const text = String(value || "").trim();
  return text || fallback;
}

function formatWhatsappNumber(value) {
  if (isBsuid(value)) return "Phone hidden (WhatsApp user ID)";
  const phone = normalizeCustomerAddress(value);
  return isPhoneAddress(phone) ? `+${phone}` : "Not captured";
}

function verifiedWhatsappLinkPhone(contact) {
  // Phone visibility and phone changes are provider-scoped. Never construct
  // a wa.me link from the digits embedded in a BSUID or an obsolete number.
  if (isBsuid(contact?.whatsapp_last_customer_address)) return null;
  const last = normalizeCustomerAddress(contact?.whatsapp_last_customer_address);
  if (isPhoneAddress(last)) return last;
  const canonical = normalizeCustomerAddress(contact?.whatsapp_number);
  return isPhoneAddress(canonical) ? canonical : null;
}
function buildWhatsappChatUrl(contact) {
  if (String(contact?.channel || "whatsapp").toLowerCase() !== "whatsapp") return null;
  const phone = verifiedWhatsappLinkPhone(contact);
  return phone ? `https://wa.me/${phone}` : null;
}

function shouldShowBranch(config) {
  return !Array.isArray(config?.branches) || config.branches.length !== 1;
}

function shouldShowAssignedOwner(config) {
  return config?.leadDistribution?.enabled === true;
}

function channelLabel(channel) {
  if (channel === "facebook") return "Facebook Messenger";
  if (channel === "instagram") return "Instagram";
  return "WhatsApp";
}

function formatContactIdentifier(contact) {
  const channel = contact?.channel || "whatsapp";
  if (channel === "whatsapp") {
    return isBsuid(contact?.whatsapp_last_customer_address)
      ? "Phone hidden (WhatsApp username)"
      : formatWhatsappNumber(verifiedWhatsappLinkPhone(contact));
  }
  return `${channelLabel(channel)}: ${clean(contact?.channel_user_id)}`;
}

function formatAssignedOwner(lead) {
  return clean(lead?.owner_display_name || lead?.owner_username, "Unassigned");
}

function formatAppointment(value) {
  if (!value) return "Not captured";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return clean(value);
  try {
    return new Intl.DateTimeFormat("en-MY", {
      timeZone: "Asia/Kuala_Lumpur",
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

function formatAppointmentForLead(lead, preferredAppointment = null) {
  const status = String(lead?.appointment_status || "").toLowerCase();
  if (status === "cancelled") return "Cancelled";
  if (status === "reschedule") return "Rescheduling";
  if (status === "visited") {
    return lead?.appointment_at
      ? `Visited (${formatAppointment(lead.appointment_at)})`
      : "Visited";
  }
  if (status === "set") return formatAppointment(lead?.appointment_at);
  return clean(preferredAppointment);
}

function temperatureLabel(value, fallback = "Not captured") {
  if (!value) return fallback;
  const temperature = String(value).toLowerCase();
  if (temperature === "hot") return "🔥 Hot";
  if (temperature === "cold") return "❄️ Cold";
  if (temperature === "warm") return "🟠 Warm";
  return fallback;
}

function buildInboxUrl(contactId, env = process.env) {
  const baseUrl = String(env.PUBLIC_BASE_URL || "").trim().replace(/\/$/, "");
  if (!baseUrl || !contactId) return null;
  return `${baseUrl}/inbox?contact=${encodeURIComponent(contactId)}`;
}

function limitTelegramMessage(lines) {
  const message = lines.join("\n");
  return message.length <= TELEGRAM_MESSAGE_LIMIT
    ? message
    : `${message.slice(0, TELEGRAM_MESSAGE_LIMIT - 3)}...`;
}

function buildConversationSummaryMessage({
  lead,
  score,
  env = process.env,
  config = clinicConfig,
}) {
  const labels = getOperationalLabels(config);
  const name = clean(lead.name || lead.whatsapp_profile_name, "Unknown contact");
  const inboxUrl = buildInboxUrl(lead.contact_id, env);
  const currentTemperature = temperatureLabel(lead.current_temperature);
  const contactIdentifier = formatContactIdentifier(lead);
  const assignedOwner = formatAssignedOwner(lead);
  const whatsappChatUrl = buildWhatsappChatUrl(lead);
  const showBranch = shouldShowBranch(config);
  const showAssignedOwner = shouldShowAssignedOwner(config);
  const currentTemperatureValue = String(lead.current_temperature || "").toLowerCase();
  const aiTemperatureValue = String(score?.temperature || "").toLowerCase();
  const aiTemperature = ["hot", "warm", "cold"].includes(aiTemperatureValue)
    ? temperatureLabel(aiTemperatureValue)
    : null;
  const aiConfidenceValue = String(score?.confidence || "").toLowerCase();
  const aiSuggestion =
    aiTemperature &&
    aiTemperatureValue !== currentTemperatureValue
      ? `AI suggests: ${aiTemperature}${
          ["high", "medium", "low"].includes(aiConfidenceValue)
            ? ` (${aiConfidenceValue} confidence)`
            : ""
        }`
      : null;

  if (score?.summaryUnavailable === true || score?.alertType === "ai_scoring_failed") {
    const lines = [
      "⚠️ Conversation Needs Manual Review",
      "",
      `${name} (${contactIdentifier})`,
      "",
      `Stage: ${clean(lead.stage_name)}`,
      `Temperature: ${currentTemperature}`,
      `${labels.serviceInterestLabel}: ${clean(lead.treatment_interest)}`,
    ];

    if (showBranch) {
      lines.push(`${labels.locationLabel}: ${clean(lead.branch_name)}`);
    }
    if (showAssignedOwner) {
      lines.push(`Assigned to: ${assignedOwner}`);
    }

    lines.push(
      `${labels.nextStepTimingLabel}: ${formatAppointmentForLead(lead)}`,
      "",
      "AI Summary: Unavailable",
      "",
      "Recommended Action:",
      `Open the Inbox, review the conversation manually, and follow up with the ${labels.customerSingular}.`
    );

    const actionLinks = [];
    if (inboxUrl) actionLinks.push(`Inbox: ${inboxUrl}`);
    if (whatsappChatUrl) actionLinks.push(`WhatsApp follow-up: ${whatsappChatUrl}`);
    if (actionLinks.length > 0) {
      lines.push("", ...actionLinks);
    }
    return limitTelegramMessage(lines);
  }

  const summary = score?.summary || {};
  const treatment = clean(summary.treatmentInterest || lead.treatment_interest);
  const branch = clean(summary.preferredBranch || lead.branch_name);
  const appointment = formatAppointmentForLead(lead, summary.preferredAppointment);
  const lines = [`${currentTemperature} Conversation Summary`];
  if (aiSuggestion) {
    lines.push(aiSuggestion);
  }
  lines.push(
    "",
    `${name} (${contactIdentifier})`,
    "",
    `Stage: ${clean(lead.stage_name)}`,
    `${labels.serviceInterestLabel}: ${treatment}`
  );

  if (showBranch) {
    lines.push(`${labels.locationLabel}: ${branch}`);
  }
  if (showAssignedOwner) {
    lines.push(`Assigned to: ${assignedOwner}`);
  }

  lines.push(
    `${labels.nextStepTimingLabel}: ${appointment}`,
    `Main concern: ${clean(summary.mainConcern)}`,
    "",
    "Chat Summary:",
    clean(summary.chatSummary, "No summary was generated."),
    "",
    "Recommended Action:",
    clean(summary.nextAction, "Review the conversation and follow up as needed.")
  );

  const actionLinks = [];
  if (inboxUrl) actionLinks.push(`Inbox: ${inboxUrl}`);
  if (whatsappChatUrl) actionLinks.push(`WhatsApp follow-up: ${whatsappChatUrl}`);
  if (actionLinks.length > 0) {
    lines.push("", ...actionLinks);
  }

  return limitTelegramMessage(lines);
}

function buildTelegramRequestOptions({ token, payload }) {
  return {
    hostname: "api.telegram.org",
    port: 443,
    // Render production has observed Telegram IPv6 routes failing with
    // ENETUNREACH. Keep this workaround scoped to Telegram so Node does not
    // attempt the unusable IPv6 route while other outbound traffic is unchanged.
    family: 4,
    path: `/bot${token}/sendMessage`,
    method: "POST",
    timeout: TELEGRAM_TIMEOUT_MS,
    headers: {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(payload),
    },
  };
}

function postTelegramMessage({ token, chatId, text }) {
  const payload = JSON.stringify({
    chat_id: chatId,
    text,
    disable_web_page_preview: true,
  });
  recordOutboundRequest("telegram_json", Buffer.byteLength(payload));

  return new Promise((resolve, reject) => {
    const request = https.request(
      buildTelegramRequestOptions({ token, payload }),
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          body += chunk;
        });
        response.on("end", () => {
          let parsed = null;
          try {
            parsed = body ? JSON.parse(body) : null;
          } catch {
            parsed = null;
          }

          if (response.statusCode >= 200 && response.statusCode < 300 && parsed?.ok) {
            return resolve(parsed.result || null);
          }

          const detail = parsed?.description || body || `HTTP ${response.statusCode}`;
          reject(new Error(`Telegram send failed: ${detail}`));
        });
      }
    );

    request.on("timeout", () => {
      request.destroy(new Error("Telegram send timed out."));
    });
    request.on("error", reject);
    request.write(payload);
    request.end();
  });
}

function createTelegramAlertService({
  env = process.env,
  repository = telegramAlertRepo,
  sendMessage = postTelegramMessage,
  config = clinicConfig,
  withContactAlertLock = repository === telegramAlertRepo
    ? telegramImmediateAlertRepo.withContactAlertLock
    : async (_contactId, work) => work(),
} = {}) {
  return {
    async queueConversationSummary({ leadId, throughMessageId, score }) {
      if (!isTelegramEnabled(env)) {
        return { status: "disabled" };
      }
      const queued = await repository.queueSummary({
        leadId,
        throughMessageId,
        score,
      });
      return queued
        ? { status: "queued", alertId: queued.id }
        : { status: "already-queued" };
    },

    async flushConversationSummaries({
      inactivityMinutes,
      limit = TELEGRAM_FLUSH_BATCH_SIZE,
      suppressionMinutes = telegramAlertRepo.ACTIONABLE_SUMMARY_SUPPRESSION_MINUTES,
    }) {
      if (!isTelegramEnabled(env)) {
        return { status: "disabled", sent: 0 };
      }

      if (typeof repository.supersedeCoveredSummaries === "function") {
        await repository.supersedeCoveredSummaries(suppressionMinutes);
      }

      const candidates = await repository.findReadySummaries({
        inactivityMinutes,
        limit,
        suppressionMinutes,
      });
      let sent = 0;

      for (const candidate of candidates) {
        const claim = await repository.claimSummary(
          candidate.alert_id,
          inactivityMinutes,
          suppressionMinutes
        );
        if (!claim) continue;

        try {
          let sendOutcomePromise = null;
          const outcome = await withContactAlertLock(
            claim.contact_id,
            async () => {
              // Old/queued secondary summaries and recovered failures must
              // never reach Telegram if this is not a new CTWA ad contact.
              let secondary=claim.whatsapp_sender_key==="neutro_secondary";
              if (!secondary &&
                  env.WHATSAPP_SECONDARY_SENDER_KEY==="neutro_secondary") {
                // Only Neutro's multi-sender deployment needs this lookup.
                // Other clinics and minimal legacy test schemas stay unchanged.
                const owner=await pool.query(
                  "SELECT EXISTS (SELECT 1 FROM contacts c " +
                  "JOIN whatsapp_sender_accounts sa ON sa.id=c.whatsapp_sender_id " +
                  "WHERE c.id=$1 AND sa.sender_key='neutro_secondary') AS secondary",
                  [claim.contact_id]
                );
                secondary=owner.rows?.[0]?.secondary===true;
              }
              if (secondary &&
                  !await isSecondaryAutomationEligible(claim.contact_id,{
                    env,inboundMessageId:claim.through_message_id
                  })) {
                await repository.markSuperseded(claim.alert_id);
                return "superseded";
              }
              // Notification-only gate for both WhatsApp senders. Preserve
              // the existing secondary automation restriction above.
              if(isNeutroAttentionScope(claim,config,env)){
                const evidence=await pool.query(
                  `SELECT (c.channel<>'whatsapp' OR (
                    ${attentionAdEvidenceSql("c")} AND
                    NOT ${unavailableInboundSql("c","$2")}
                  )) AS allowed FROM contacts c WHERE c.id=$1`,
                  [claim.contact_id,claim.through_message_id]);
                if(evidence.rows?.[0]?.allowed!==true){
                  await repository.markSuperseded(claim.alert_id);
                  return "superseded";
                }
              }
              if (typeof repository.findActionableCoverage === "function") {
                const coverage = await repository.findActionableCoverage(
                  claim.alert_id,
                  suppressionMinutes
                );
                if (coverage === "sent") {
                  await repository.markSuperseded(claim.alert_id);
                  return "superseded";
                }
                if (coverage === "pending" || coverage === "sending") {
                  await repository.releaseClaim(claim.alert_id);
                  return "held";
                }
              }

              const text = buildConversationSummaryMessage({
                lead: claim,
                score: claim.score_data,
                env,
                config,
              });

              // Start the request while the final coverage check is still
              // fenced, then release the contact lock before waiting on
              // Telegram. Inbox replies must not be blocked by Telegram
              // response time or timeout behaviour.
              sendOutcomePromise = Promise.resolve(sendMessage({
                token: env.TELEGRAM_BOT_TOKEN,
                chatId: env.TELEGRAM_CHAT_ID,
                text,
              })).then(
                (value) => ({ status: "fulfilled", value }),
                (reason) => ({ status: "rejected", reason })
              );
              return "submitted";
            }
          );

          if (outcome === "submitted") {
            const sendOutcome = await sendOutcomePromise;
            if (sendOutcome.status === "rejected") {
              throw sendOutcome.reason;
            }
            await repository.markSent(claim.alert_id);
            sent += 1;
          }
        } catch (err) {
          await repository.markFailed(claim.alert_id, err);
          console.error(
            `Telegram summary failed for lead ${claim.lead_id}:`,
            err
          );
        }
      }

      let nextRetryAt = null;
      if (typeof repository.findNextRetryAt === "function") {
        try {
          nextRetryAt = await repository.findNextRetryAt({
            inactivityMinutes,
            suppressionMinutes,
          });
        } catch (err) {
          console.error("Failed to read next Telegram summary retry time:", err);
        }
      }

      return nextRetryAt
        ? { status: "completed", sent, nextRetryAt }
        : { status: "completed", sent };
    },
  };
}

const defaultService = createTelegramAlertService();

module.exports = {
  TELEGRAM_FLUSH_BATCH_SIZE,
  TELEGRAM_MESSAGE_LIMIT,
  buildConversationSummaryMessage,
  buildTelegramRequestOptions,
  buildWhatsappChatUrl,
  channelLabel,
  createTelegramAlertService,
  formatAppointmentForLead,
  formatAssignedOwner,
  formatContactIdentifier,
  formatWhatsappNumber,
  isTelegramEnabled,
  postTelegramMessage,
  temperatureLabel,
  queueConversationSummary: defaultService.queueConversationSummary,
  flushConversationSummaries: defaultService.flushConversationSummaries,
};
