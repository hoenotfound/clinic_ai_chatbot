const test = require("node:test");
const assert = require("node:assert/strict");
const gemini = require("../src/services/geminiService");
const claude = require("../src/services/claudeService");
const { getReplyWithEnv, resetGeminiModelHealth } = require("../src/services/aiService");
const { resetGeminiKeyPoolState } = require("../src/services/geminiKeyPool");

const previous = [
  { role: "user", content: "How much?" },
  { role: "assistant", content: "The previous answer." },
];

test("invalid final model turn and empty history are rejected before either provider sends", async () => {
  for (const history of [previous, [], [previous[1]]]) {
    assert.throws(() => gemini.buildGeminiRequest(history, { surface: "conversation" }, "gemini-3.8-flash"),
      { code: "AI_INVALID_REPLY_HISTORY", stopGeminiKeyRotation: true });
    await assert.rejects(() => claude.getReply(history, {}, "test-key", null, {
      fetchImpl: async () => { assert.fail("Claude must not send"); },
    }), { code: "AI_INVALID_REPLY_HISTORY" });
  }
});

test("valid customer turn preserves chronology and media without mutating the input", () => {
  const history = [...previous, { role: "user", content: [
    { type: "text", text: "What about this?" },
    { type: "image", mimeType: "image/jpeg", data: "test" },
  ] }];
  const snapshot = JSON.stringify(history);
  assert.deepEqual(gemini.buildContents(history), [
    { role: "user", parts: [{ text: "How much?" }] },
    { role: "model", parts: [{ text: "The previous answer." }] },
    { role: "user", parts: [{ text: "What about this?" }, { inlineData: { mimeType: "image/jpeg", data: "test" } }] },
  ]);
  assert.equal(JSON.stringify(history), snapshot);
});

test("known request format failure never rotates Gemini credentials, switches models or calls Claude", async (t) => {
  resetGeminiKeyPoolState();
  resetGeminiModelHealth();
  const originalGemini = gemini.getReply;
  const originalClaude = claude.getReply;
  t.after(() => {
    gemini.getReply = originalGemini;
    claude.getReply = originalClaude;
    resetGeminiKeyPoolState();
    resetGeminiModelHealth();
  });
  let calls = 0;
  gemini.getReply = async () => {
    calls++;
    throw Object.assign(new Error('{"error":{"code":400,"message":"Requests ending with a model turn are not supported.","status":"INVALID_ARGUMENT"}}'), { status: 400 });
  };
  claude.getReply = async () => { assert.fail("must not fail over with malformed history"); };
  await assert.rejects(() => getReplyWithEnv([{ role: "user", content: "hello" }], {}, {
    GEMINI_API_KEYS: "key-a,key-b,key-c,key-d,key-e",
    GEMINI_MODEL: "gemini-3.8-flash", GEMINI_FALLBACK_MODEL: "gemini-3.5-flash-lite",
    ANTHROPIC_API_KEY: "test-key", AI_PROVIDER: "gemini",
  }), { code: "AI_INVALID_REPLY_HISTORY" });
  assert.equal(calls, 1);
});
