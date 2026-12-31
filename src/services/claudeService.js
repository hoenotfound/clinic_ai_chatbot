const { trackClaudeRequest } = require("./claudeUsageTelemetry");
const { recordOutboundRequest } = require("../utils/outboundPayloadDiagnostics");
const { normalizeWorkspaceId } = require("./anthropicClient");
const { buildSystemPrompt, normalizeOptions } = require("../utils/systemPrompt");
const { buildConversationPromptContext } = require("../utils/conversationPromptContext");
const { assertReplyHistory } = require("../utils/aiReplyHistory");

const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-5";
const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";
const DEFAULT_REPLY_MAX_TOKENS = 4096;
const TRUNCATION_RETRY_MAX_TOKENS = 8192;
const DEFAULT_REPLY_EFFORT = "medium";

function buildClaudeMessages(messages) {
  return messages.map((m) => {
    if (!Array.isArray(m.content)) return m;

    const content = m.content.flatMap((part) => {
      if (part?.type === "image") {
        // Claude's Messages API permits image blocks in USER messages only.
        // Old persisted conversations may still contain assistant media
        // (e.g. a price graphic sent by the bot or staff), so guard even
        // when the upstream history loader is fixed. Do not describe or
        // interpret the image contents based on a prior attachment.
        if (m.role !== "user") {
          return [{ type: "text", text: "[Previously sent image attachment; image contents not available in this conversation history.]" }];
        }
        return [{
          type: "image",
          source: { type: "base64", media_type: part.mimeType, data: part.data },
        }];
      }
      return part?.type === "text" && String(part.text || "").trim()
        ? [{ type: "text", text: part.text }]
        : [];
    });
    // Never submit an empty list of blocks to the API.
    return {
      role: m.role,
      content: content.length ? content : [{ type: "text", text: "[Previous message had no readable text.]" }],
    };
  });
}

function nullableString() {
  return { type: ["string", "null"] };
}

function buildConversationOutputSchema(options = {}) {
  return {
    type: "object",
    properties: {
      reply: { type: "string" },
      outcome: {
        type: "string",
        enum: ["normal", "review_required", "needs_human", "booking_ready", "no_reply"],
      },
      serviceQuery: { type: "boolean" },
      serviceQuerySource: {
        enum: ["customer_message", "conversation", "meta_ad", null],
      },
      priceQuery: { type: "boolean" },
      packageQuery: { type: "boolean" },
      priceDiscussion: { type: "boolean" },
      pricingStage: { enum: ["first_trial", "subsequent_session", null] },
      promotionOption: nullableString(),
      reviewType: { enum: ["information", "clinical", null] },
      treatment: nullableString(),
      branch: nullableString(),
      appointmentPreference: nullableString(),
      appointmentScheduling: { type: "boolean" },
      appointmentProposal: nullableString(),
      appointmentIntent: { enum: ["accepted", "confirmed", null] },
      appointmentStaffEvidence: nullableString(),
      businessLocationOnly: { type: "boolean" },
      ...(options.languageRequestCandidate ? {requestedReplyLanguage:{enum:[options.languageRequestCandidate,null]},languageRequestEvidence:nullableString()} : {}),
      salesFollowUpIntent: { enum: ["declined","deferred","reopened","non_customer",null] },
      salesFollowUpEvidence: nullableString(),
      projectLocation: nullableString(),
      projectSummary: nullableString(),
      nextStep: {
        enum: ["site_visit", "quotation_discussion", null],
      },
      staffSummary: nullableString(),
    },
    required: [
      "reply",
      "outcome",
      "serviceQuery",
      "serviceQuerySource",
      "priceQuery",
      "packageQuery",
      "pricingStage",
      "promotionOption",
      "treatment",
      "branch",
      "appointmentPreference",
      "appointmentScheduling",
      "appointmentProposal",
      "appointmentIntent",
      "appointmentStaffEvidence",
      "businessLocationOnly",
      ...(options.languageRequestCandidate ? ["requestedReplyLanguage","languageRequestEvidence"] : []),
      "salesFollowUpIntent",
      "salesFollowUpEvidence",
      "projectLocation",
      "projectSummary",
      "nextStep",
      "staffSummary",
    ],
    additionalProperties: false,
  };
}

function buildCommentOutputSchema() {
  return {
    type: "object",
    properties: {
      reply: { type: "string" },
      outcome: {
        type: "string",
        enum: ["normal", "needs_human"],
      },
      treatment: nullableString(),
      branch: nullableString(),
      appointmentPreference: nullableString(),
      projectLocation: nullableString(),
      projectSummary: nullableString(),
      nextStep: { type: "null" },
      publicReply: { type: "string" },
      privateReply: { type: "string" },
      shouldRespond: { type: "boolean" },
    },
    required: [
      "reply",
      "outcome",
      "treatment",
      "branch",
      "appointmentPreference",
      "projectLocation",
      "projectSummary",
      "nextStep",
      "publicReply",
      "privateReply",
      "shouldRespond",
    ],
    additionalProperties: false,
  };
}

function buildFollowUpOutputSchema() {
  return {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["send", "skip", "human_review"],
      },
      message: { type: "string" },
      reason: { type: "string" },
      topic: { type: "string" },
    },
    required: ["action", "message", "reason", "topic"],
    additionalProperties: false,
  };
}

function buildClaudeOutputSchema(options = {}) {
  if (options.surface === "comment_automation") return buildCommentOutputSchema();
  if (options.surface === "follow_up") return buildFollowUpOutputSchema();
  return buildConversationOutputSchema(options);
}

function createClaudeHttpError(status, bodyText, parsedBody = null) {
  const providerMessage = String(
    parsedBody?.error?.message
      || parsedBody?.message
      || bodyText
      || `Claude API request failed with HTTP ${status}.`
  ).trim();

  const err = new Error(providerMessage.slice(0, 1200));
  err.status = status;
  err.statusCode = status;
  err.provider = "claude";
  if (status === 401 || status === 403) {
    err.code = "AI_PROVIDER_AUTHENTICATION_FAILED";
  }
  return err;
}

async function createClaudeMessage({
  apiKey,
  workspaceId,
  body,
  signal = null,
  fetchImpl = global.fetch,
}) {
  if (typeof fetchImpl !== "function") {
    throw new Error("Claude HTTP client is unavailable because fetch is not configured.");
  }

  const resolvedWorkspaceId = normalizeWorkspaceId(workspaceId);
  const requestBody = JSON.stringify(body);
  recordOutboundRequest("anthropic_json", Buffer.byteLength(requestBody));
  const response = await fetchImpl(ANTHROPIC_MESSAGES_URL, {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": ANTHROPIC_VERSION,
      "content-type": "application/json",
      ...(resolvedWorkspaceId
        ? { "anthropic-workspace-id": resolvedWorkspaceId }
        : {}),
    },
    body: requestBody,
    ...(signal ? { signal } : {}),
  });

  const bodyText = await response.text();
  let parsed = null;
  if (bodyText) {
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    throw createClaudeHttpError(response.status, bodyText, parsed);
  }
  if (!parsed || typeof parsed !== "object") {
    const err = new Error("Claude returned an invalid API response.");
    err.code = "INVALID_AI_RESPONSE";
    throw err;
  }
  return parsed;
}

async function getReply(
  messages,
  optionsOrFirstMessage = false,
  apiKey = null,
  workspaceId = null,
  requestControl = {}
) {
  assertReplyHistory(messages);
  const options = normalizeOptions(optionsOrFirstMessage);
  const resolvedKey = String(apiKey || process.env.ANTHROPIC_API_KEY || "").trim();
  if (!resolvedKey) {
    const err = new Error("ANTHROPIC_API_KEY is not configured.");
    err.code = "AI_PROVIDER_NOT_CONFIGURED";
    throw err;
  }

  const maxTokens = requestControl?.previousFailureCode === "AI_OUTPUT_TRUNCATED"
    ? TRUNCATION_RETRY_MAX_TOKENS
    : DEFAULT_REPLY_MAX_TOKENS;
  const promptOptions = options.surface === "conversation"
    ? {
        ...options,
        conversationContext: buildConversationPromptContext(messages, {
          metaAdContext: options.metaAdContext,
        }),
      }
    : options;

  const response = await trackClaudeRequest(() => createClaudeMessage({
    apiKey: resolvedKey,
    workspaceId: workspaceId || process.env.ANTHROPIC_WORKSPACE_ID,
    signal: requestControl?.signal || null,
    fetchImpl: requestControl?.fetchImpl || global.fetch,
    body: {
      model: MODEL,
      max_tokens: maxTokens,
      system: buildSystemPrompt(promptOptions),
      messages: buildClaudeMessages(messages),
      output_config: {
        effort: DEFAULT_REPLY_EFFORT,
        format: {
          type: "json_schema",
          schema: buildClaudeOutputSchema(options),
        },
      },
    },
  }), {
    purpose: options.surface === "follow_up" ? "follow_up_generation" : "customer_reply",
    model: MODEL,
    contactId: options.contactId,
    leadId: options.leadId,
    signal: requestControl?.signal || null,
  });

  if (response.stop_reason === "refusal") {
    const err = new Error("Claude refused the request.");
    err.code = "AI_PROVIDER_REFUSAL";
    throw err;
  }
  if (response.stop_reason === "max_tokens") {
    const err = new Error(
      `Claude hit the output token limit before completing the structured reply (max_tokens=${maxTokens}).`
    );
    err.code = "AI_OUTPUT_TRUNCATED";
    err.maxTokens = maxTokens;
    throw err;
  }

  const textBlock = Array.isArray(response.content)
    ? response.content.find((block) => block?.type === "text")
    : null;
  const text = textBlock?.text?.trim();
  if (!text) {
    const err = new Error("Claude returned an empty response.");
    err.code = "EMPTY_AI_RESPONSE";
    throw err;
  }
  return text;
}

module.exports = {
  ANTHROPIC_MESSAGES_URL,
  ANTHROPIC_VERSION,
  DEFAULT_REPLY_EFFORT,
  DEFAULT_REPLY_MAX_TOKENS,
  TRUNCATION_RETRY_MAX_TOKENS,
  MODEL,
  buildClaudeMessages,
  buildClaudeOutputSchema,
  buildFollowUpOutputSchema,
  createClaudeHttpError,
  createClaudeMessage,
  getReply,
};

