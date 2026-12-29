const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("../src/server"), "utf8");
const code = source.slice(source.indexOf("function unwrapIncoming(item)"), source.indexOf("/**\n * Store only the durable"));
const { processClaimedBatch } = require("../src/services/inboundProcessingService");
const messagesRepo = require("../src/db/messagesRepo");

function item(id, text = "How much?") {
  return { incoming: { id: "test-" + id, channel: "whatsapp", text },
    savedInbound: { id, role: "user", contact_id: 7 }, contact: { id: 7 }, processingJobId: id + 100 };
}
function harness({ mutations = {}, invalidated = new Set(), during, reviewFailure = false } = {}) {
  const calls = [], reads = [], reviews = [];
  const process = vm.runInNewContext(code + "\nprocessIncomingBatch;", {
    checkKeywordTriggers: text => text === "urgent" ? "urgent" : null,
    URGENT_SAFETY_REASON: "urgent",
    aiReplyCancellation: { inboundMessageCanSend: id => !invalidated.has(id) },
    messagesRepo: { getInboundMutationStatesForContact: async (cid, ids) => {
      reads.push([cid, Array.from(ids)]);
      return Array.from(ids).map(id => ({ id, whatsapp_customer_mutation: mutations[id] || null }));
    } },
    contactsRepo: { setAiReviewAttention: async (cid, id, summary, category, options) => {
      if (reviewFailure) throw Error("review unavailable");
      reviews.push({ cid, id, category, guarded: options.readableUnansweredOnly });
    } },
    hasClinicalMediaRisk: () => false, isActiveSafetyConcern: () => false, isUrgentSafetyMessage: t => t === "urgent",
    processIncomingMessage: async (i, opts) => {
      calls.push({ id: i.savedInbound.id, suppressed: opts.suppressAutoReply, inherited: opts.inheritedKeywordReason });
      if (during) await during(i, opts, invalidated, mutations);
      if (invalidated.has(i.savedInbound.id)) return { replyTargetInvalidated: true };
      return { wasFirstMessage: false, replyWasSuppressedForBatch: opts.suppressAutoReply };
    },
  });
  return { process, calls, reads, reviews };
}

test("durably revoked final turn cannot suppress the earlier genuine pricing enquiry", async () => {
  const h = harness({ mutations: { 2: "revoke" } });
  await h.process([item(1), item(2, "deleted text")]);
  assert.deepEqual(h.calls, [{ id: 1, suppressed: false, inherited: null }]);
  assert.deepEqual(h.reads, [[7, [1, 2]]]);
  assert.deepEqual(h.reviews, []);
});
test("deleted safety text cannot override a later genuine enquiry or leak inherited urgency", async () => {
  const h = harness({ mutations: { 1: "revoke" } });
  await h.process([item(1, "urgent"), item(2)]);
  assert.deepEqual(h.calls, [{ id: 2, suppressed: false, inherited: null }]);
});
test("normal single-message path adds no database read; normal burst replies once", async () => {
  const h = harness();
  await h.process([item(1)]);
  assert.deepEqual(h.reads, []);
  await h.process([item(2), item(3)]);
  assert.deepEqual(h.calls.map(c => [c.id, c.suppressed]), [[1,false],[2,true],[3,false]]);
});
test("late invalidation preserves previously suppressed readable enquiry in guarded staff review", async () => {
  const h = harness({ during: async (i, _o, invalidated) => { if (i.savedInbound.id === 1) invalidated.add(2); } });
  await h.process([item(1), item(2)]);
  assert.deepEqual(h.calls.map(c => [c.id, c.suppressed]), [[1,true]]);
  assert.deepEqual(h.reviews, [{ cid: 7, id: 1, category: "information", guarded: true }]);
});
test("late invalidated priority target selects a later unprocessed genuine customer message", async () => {
  const h = harness({ during: async (i, _o, invalidated) => { if (i.savedInbound.id === 1) invalidated.add(1); } });
  await h.process([item(1,"urgent"), item(2)]);
  assert.deepEqual(h.calls.map(c => [c.id,c.suppressed,c.inherited]), [[1,false,null],[2,false,null]]);
  assert.deepEqual(h.reviews, []);
});
test("failure to save late-cancellation review leaves earlier job recoverable", async () => {
  const h = harness({ reviewFailure: true, during: async (i, _o, invalidated) => { if (i.savedInbound.id === 1) invalidated.add(2); } });
  let saved;
  const repo = { markPartialBatchFailed: async states => { saved = states; return []; } };
  await assert.rejects(() => processClaimedBatch([item(1), item(2)], h.process, repo), /Could not preserve unanswered/);
  assert.equal(saved.find(s=>s.id===101).completed, false);
  assert.equal(saved.find(s=>s.id===101).context.replyTargetProcessed, false);
});
test("mutation query is bounded to exact contact and inbound IDs; no content is fetched", async () => {
  let captured;
  const db = { query: async (sql,args) => { captured = {sql,args}; return { rows: [{id:2,whatsapp_customer_mutation:"revoke"}] }; } };
  const rows = await messagesRepo.getInboundMutationStatesForContact(7,[2,2,3],db);
  assert.deepEqual(rows,[{id:2,whatsapp_customer_mutation:"revoke"}]);
  assert.deepEqual(captured.args,[7,[2,3]]);
  assert.match(captured.sql,/contact_id = \$1 AND role = 'user' AND id = ANY\(\$2::integer\[\]\)/);
  assert.doesNotMatch(captured.sql,/\b(content|media_key)\b/);
});
test("persisted final send check rejects an invalidated customer turn without extra database reads", async () => {
  let sql;
  const allowed = await messagesRepo.canSendTrackedAiReply(7, 2, {query: async (q, args) => {
    sql=q;
    assert.deepEqual(args,[7,2,false]);
    return {rows:[{allowed:false}]};
  }});
  assert.equal(allowed,false);
  assert.match(sql,/inbound\.whatsapp_customer_mutation IS NULL/);
});
