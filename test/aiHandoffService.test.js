const test = require("node:test");
const assert = require("node:assert/strict");

const {
  AI_HANDOFF_OWNER,
  createAiHandoffService,
  getPendingAiHandoffContact,
  getRecoverableAiHandoff,
} = require("../src/services/aiHandoffService");

test("AI handoff atomically pauses AI, keeps Needs Attention, and alerts staff", async () => {
  const calls = [];
  const published = [];
  const alerts = [];
  const pause = createAiHandoffService({
    database: {
      async query(sql, params) {
        calls.push({ sql: String(sql).replace(/\s+/g, " ").trim(), params });
        return {
          rows: [{
            id: 42,
            mode: "human",
            takeover_by: AI_HANDOFF_OWNER,
            needs_attention: true,
            attention_reason: "AI handed off this conversation.",
            attention_message_id: 777,
          }],
        };
      },
    },
    publish(type, payload) {
      published.push({ type, payload });
    },
    sendHumanInterventionAlert(input) {
      alerts.push(input);
      return { status: "sent" };
    },
  });

  const result = await pause(42);
  assert.equal(result.mode, "human");
  assert.equal(result.needs_attention, true);
  assert.match(calls[0].sql, /mode = 'human'/);
  assert.match(calls[0].sql, /needs_attention = true/);
  assert.match(calls[0].sql, /AND c\.mode = 'ai'/);
  assert.equal(calls[0].params[0], AI_HANDOFF_OWNER);
  assert.deepEqual(published, [{
    type: "conversation_changed",
    payload: { contactId: 42, reason: "ai_handoff" },
  }]);
  assert.deepEqual(alerts, [{
    contactId: 42,
    messageId: 777,
    reason: "AI handed off this conversation.",
  }]);
});

test("AI handoff is a no-op if staff already took ownership", async () => {
  let alerted = false;
  const pause = createAiHandoffService({
    database: { async query() { return { rows: [] }; } },
    publish() { throw new Error("should not publish"); },
    sendHumanInterventionAlert() { alerted = true; },
  });

  assert.equal(await pause(42), null);
  assert.equal(alerted, false);
});

test("final AI handoff reply is allowed only while the synthetic AI owner still owns Staff mode", async () => {
  const queries = [];
  const pending = await getPendingAiHandoffContact(42, {
    async query(sql, params) {
      queries.push({ sql: String(sql).replace(/\s+/g, " ").trim(), params });
      return { rows: [{ id: 42, mode: "human", takeover_by: AI_HANDOFF_OWNER }] };
    },
  });

  assert.equal(pending.id, 42);
  assert.match(queries[0].sql, /mode = 'human'/);
  assert.match(queries[0].sql, /takeover_by = \$2/);
  assert.deepEqual(queries[0].params, [42, AI_HANDOFF_OWNER]);

  const claimedByStaff = await getPendingAiHandoffContact(42, {
    async query() { return { rows: [] }; },
  });
  assert.equal(claimedByStaff, null);
});
test("handoff acknowledgement is recorded atomically for the specific inbound job",async()=>{
 const calls=[];
 const pause=createAiHandoffService({database:{query:async(sql,params)=>{calls.push({sql,params});return {rows:[{id:42,mode:"human",takeover_by:AI_HANDOFF_OWNER,needs_attention:true,attention_message_id:777}]};}},publish:()=>{},sendHumanInterventionAlert:()=>{}});
 const result=await pause(42,"staff request",{jobId:12,inboundId:777,text:"Our team will follow up."});
 assert.equal(result.mode,"human");
 assert.equal(calls.length,1);
 assert.match(calls[0].sql,/WITH job AS MATERIALIZED/);
 assert.match(calls[0].sql,/jsonb_build_object\('text',\$6::text,'takeoverAt',paused.takeover_at\)/);
 assert.match(calls[0].sql,/c.mode='ai'/);
 assert.deepEqual(calls[0].params,[AI_HANDOFF_OWNER,"staff request",42,12,777,"Our team will follow up."]);
});
test("recovery matches exact handoff epoch, original inbound and no newer staff or customer turn",async()=>{
 let calls=[];
 const database={query:async(sql,params)=>{calls.push({sql,params});return {rows:[{id:42,pending_handoff_text:"Our team will follow up."}]};}};
 assert.equal((await getRecoverableAiHandoff(42,12,777,database)).pending_handoff_text,"Our team will follow up.");
 assert.match(calls[0].sql,/c.takeover_at=\(j.incoming_payload/);
 assert.match(calls[0].sql,/newer.id>inbound.id/);
 assert.match(calls[0].sql,/staff.created_at,staff.id/);
 assert.match(calls[0].sql,/c.whatsapp_opt_out_at IS NULL/);
 assert.deepEqual(calls[0].params,[42,12,777]);
 assert.equal(await getRecoverableAiHandoff(42,12,777,{query:async()=>({rows:[]})}),null);
});
