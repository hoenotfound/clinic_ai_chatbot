// A reply needs a genuine current user turn. Never repair an assistant-ending
// history by replaying an older customer message or inventing a new one.
const INVALID_REPLY_HISTORY = "AI_INVALID_REPLY_HISTORY";

function invalidReplyHistoryError() {
  const err = new Error("AI reply history must end with a customer/user turn.");
  err.code = INVALID_REPLY_HISTORY;
  err.stopGeminiKeyRotation = true;
  return err;
}

function assertReplyHistory(messages) {
  if (!Array.isArray(messages) || messages.at(-1)?.role !== "user") {
    throw invalidReplyHistoryError();
  }
}

function isGeminiFinalModelTurnError(err) {
  return /requests ending with a model turn are not supported/i.test(String(err?.message || ""));
}

module.exports = { INVALID_REPLY_HISTORY, invalidReplyHistoryError, assertReplyHistory, isGeminiFinalModelTurnError };
