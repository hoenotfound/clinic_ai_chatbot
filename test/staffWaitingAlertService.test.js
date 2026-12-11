const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { getIndustryProfile } = require("../src/config/industryProfiles");
const {
  STAFF_WAITING_BATCH_SIZE,
  STAFF_WAITING_MINUTES,
  buildStaffWaitingAlertMessage,
  createStaffWaitingAlertRunner,
  createStaffWaitingAlertService,
  createStaffWaitingChangeSignal,
  createStaffWaitingScopedRunner,
  staffWaitingEligibilityEventContactId,
  STAFF_WAITING_RECOVERY_MS,
  findNextStaffWaitingDueAt,
  findWaitingStaffOwnedConversations,
  findStaffWaitingAndNextDue,
  isStillWaitingForStaff,
  staffWaitingEventKey,
  staffWaitingEventRequiresWake,
} = require("../src/services/staffWaitingAlertService");

const clinic = getIndustryProfile("aesthetic_clinic");
const renovation = getIndustryProfile("home_renovation");

const context = {
  contact_id: 12,
  lead_id: 7,
  whatsapp_number: "60123456789",
  name: null,
  whatsapp_profile_name: "Kit Leong",
  channel: "whatsapp",
  channel_user_id: null,
  temperature: "hot",
  stage_name: "Contacted",
  treatment_interest: "HIFU",
  branch_name: "Puchong",
  latest_customer_message_id: 46,
  latest_customer_message: "Tomorrow 12pm can?",
};

const enabledEnv = {
  TELEGRAM_ALERTS_ENABLED: "true",
  TELEGRAM_BOT_TOKEN: "bot-token",
  TELEGRAM_CHAT_ID: "-100123",
};

test("waiting candidate uses the latest unanswered message but suppresses an already-alerted episode", async () => {
  let captured = null;
  const rows = [{
    contact_id: 12,
    waiting_since_message_id: 46,
    latest_customer_message_id: 46,
    waiting_minutes: 11,
  }];

  const result = await findWaitingStaffOwnedConversations(
    {},
    async (sql, params) => {
      captured = { sql, params };
      return { rows };
    }
  );

  assert.deepEqual(result, rows);
  assert.deepEqual(captured.params, [STAFF_WAITING_MINUTES, STAFF_WAITING_BATCH_SIZE]);
  assert.match(captured.sql, /c\.mode = 'human'/);
  assert.match(captured.sql, /c\.needs_attention = true/);
  assert.match(captured.sql, /NOT ILIKE 'Historical %'/);
  assert.match(captured.sql, /ai_answer\.sent_by_username IS NULL/);
  assert.match(captured.sql, /ai_answer\.is_automated_follow_up = false/);
  assert.match(captured.sql, /contact_notes admin_review/);
  assert.match(captured.sql, /admin_review.created_at >=/);
  assert.match(captured.sql, /admin_review.author = 'System audit'/);
  assert.doesNotMatch(captured.sql, /48 hours|interval '48 hours'/);
  assert.match(captured.sql, /latest_waiting\.created_at <=/);
  assert.match(captured.sql, /latest_waiting\.id AS waiting_since_message_id/);
  assert.match(captured.sql, /ORDER BY m\.created_at DESC, m\.id DESC/);
  assert.match(captured.sql, /delivery_status NOT IN \('failed', 'unknown'\)/);
  assert.match(captured.sql, /a\.alert_type = 'staff_waiting'/);
  assert.match(captured.sql, /a\.status IN \('pending', 'sending', 'sent'\)/);
  assert.match(captured.sql, /a\.created_at > last_valid_staff_outbound\.created_at/);
});

test("revalidation keeps Staff mode or outstanding attention eligible until a valid reply exists", async () => {
  let captured = null;
  const waiting = await isStillWaitingForStaff(
    12,
    45,
    async (sql, params) => {
      captured = { sql, params };
      return { rows: [{ waiting: true }] };
    }
  );

  assert.equal(waiting, true);
  assert.deepEqual(captured.params, [12, 45]);
  assert.match(captured.sql, /c\.mode = 'human'/);
  assert.match(captured.sql, /c\.needs_attention = true/);
  assert.match(captured.sql, /NOT ILIKE 'Historical %'/);
  assert.match(captured.sql, /ai_answer\.sent_by_username IS NULL/);
  assert.match(captured.sql, /ai_answer\.is_automated_follow_up = false/);
  assert.match(captured.sql, /contact_notes admin_review/);
  assert.match(captured.sql, /admin_review.created_at >=/);
  assert.match(captured.sql, /admin_review.author = 'System audit'/);
  assert.doesNotMatch(captured.sql, /48 hours|interval '48 hours'/);
  assert.match(captured.sql, /outbound\.role = 'assistant'/);
  assert.match(captured.sql, /outbound\.sent_by_username IS NOT NULL/);
  assert.match(captured.sql, /outbound\.is_automated_follow_up = false/);
  assert.match(captured.sql, /outbound\.delivery_status NOT IN \('failed', 'unknown'\)/);
});

test("staff waiting event key is stable for one unanswered episode", () => {
  assert.equal(staffWaitingEventKey(12, 45), "staff_waiting:12:45");
});

test("clinic waiting reminder uses channel-aware identity and clinic terminology", () => {
  const text = buildStaffWaitingAlertMessage({
    context,
    waitingMinutes: 11,
    env: { PUBLIC_BASE_URL: "https://clinic.example.com" },
    config: clinic,
  });

  assert.match(text, /⏰ Patient Waiting for Staff/);
  assert.match(text, /Kit Leong \(\+60123456789\)/);
  assert.match(text, /Patient still has an unanswered message/);
  assert.match(text, /Waiting: 11 minutes/);
  assert.match(text, /🔥 Hot/);
  assert.match(text, /Treatment: HIFU/);
  assert.match(text, /Branch: Puchong/);
  assert.match(text, /Latest Patient Message:/);
  assert.match(text, /Tomorrow 12pm can\?/);
  assert.match(text, /Reply to the patient/);
  assert.match(text, /Return to AI after replying/);
  assert.match(text, /inbox\?contact=12/);
});

test("secondary staff waiting reminder never promises that Return to AI overrides audience exclusion", () => {
  const base={...context,whatsapp_sender_key:"neutro_secondary",mode:"ai"};
  const excluded=buildStaffWaitingAlertMessage({context:{...base,secondary_ai_eligible:false},
    waitingMinutes:31,config:renovation});
  assert.match(excluded,/Reply in the WhatsApp Business App/);
  assert.match(excluded,/not eligible for secondary AI/);
  assert.match(excluded,/Return to AI does not override/);
  assert.doesNotMatch(excluded,/Return to AI after replying/);
  const verified=buildStaffWaitingAlertMessage({context:{...base,secondary_ai_eligible:true},
    waitingMinutes:11,config:renovation});
  assert.match(verified,/Return to AI only for future eligible customer messages/);
  assert.match(verified,/This enquiry will not be replayed/);
  const primaryAi=buildStaffWaitingAlertMessage({
    context:{...context,mode:"ai"},waitingMinutes:11,config:renovation
  });
  assert.match(primaryAi,/already in AI mode/);
  assert.doesNotMatch(primaryAi,/Return to AI after replying/);
});

test("secondary staff waiting service checks eligibility before queuing guidance",async()=>{
  let calls=0,queued=null;
  const svc=createStaffWaitingAlertService({
    env:enabledEnv,config:renovation,
    getContext:async()=>({...context,mode:"ai",whatsapp_sender_key:"neutro_secondary"}),
    stillWaiting:async()=>true,
    eligibleForSecondaryAi:async()=>{calls++;return false;},
    queueAlert:async x=>{queued=x;return{status:"queued"};}
  });
  await svc({contactId:12,waitingSinceMessageId:46,waitingMinutes:31});
  assert.equal(calls,1);
  assert.match(queued.messageText,/not eligible for secondary AI/);
});

test("all-contact secondary waiting alert explains staff pause instead of ad exclusion",()=>{
  const envAll={
    ...enabledEnv,
    WHATSAPP_SECONDARY_SENDER_KEY:"neutro_secondary",
    WHATSAPP_PAID_SECONDARY_AUTOMATION_MODE_ENABLED:"true",
    WHATSAPP_SECONDARY_AI_SEND_ENABLED:"true",
    WHATSAPP_SECONDARY_AI_REPLY_AUDIENCE:"all_contacts",
    WHATSAPP_SECONDARY_AI_REPLY_ALL_ACTIVATED_AT:"2026-11-03T03:20:00Z",
  };
  const text=buildStaffWaitingAlertMessage({
    context:{...context,whatsapp_sender_key:"neutro_secondary",
      mode:"ai",needs_attention:true,secondary_ai_eligible:false},
    waitingMinutes:31,config:renovation,env:envAll,
  });
  assert.match(text,/AI is paused while staff attention/);
  assert.match(text,/WhatsApp Business App/);
  assert.match(text,/previous enquiries are never replayed/);
  assert.doesNotMatch(text,/This contact is not eligible for secondary AI/);
  assert.doesNotMatch(text,/Return to AI does not override/);
});

test("Facebook waiting reminder uses Messenger identifier instead of a WhatsApp placeholder", () => {
  const text = buildStaffWaitingAlertMessage({
    context: {
      ...context,
      whatsapp_number: "facebook:psid-123",
      channel: "facebook",
      channel_user_id: "psid-123",
      name: "Facebook Lead",
    },
    waitingMinutes: 12,
    config: clinic,
  });

  assert.match(text, /Facebook Lead \(Facebook Messenger: psid-123\)/);
  assert.doesNotMatch(text, /Not captured/);
  assert.doesNotMatch(text, /\+123/);
});

test("non-clinic waiting reminder uses service and business-location wording", () => {
  const text = buildStaffWaitingAlertMessage({
    context: {
      ...context,
      treatment_interest: "Kitchen Cabinets",
      branch_name: "Cheras Showroom",
      latest_customer_message: "Can quote my kitchen cabinets?",
    },
    waitingMinutes: 13,
    config: renovation,
  });

  assert.match(text, /⏰ Customer Waiting for Staff/);
  assert.match(text, /Service: Kitchen Cabinets/);
  assert.match(text, /Business location: Cheras Showroom/);
  assert.match(text, /Latest Customer Message:/);
  assert.match(text, /Reply to the customer/);
  assert.doesNotMatch(text, /Treatment:|Branch:|Latest Patient Message:/);
});

test("waiting service revalidates then queues without sending Telegram inline", async () => {
  const steps = [];
  let queued = null;
  const service = createStaffWaitingAlertService({
    env: enabledEnv,
    config: clinic,
    getContext: async (contactId) => {
      assert.equal(contactId, 12);
      steps.push("context");
      return context;
    },
    stillWaiting: async (contactId, waitingSinceMessageId) => {
      assert.deepEqual([contactId, waitingSinceMessageId], [12, 45]);
      steps.push("revalidate");
      return true;
    },
    queueAlert: async (input) => {
      steps.push("queue");
      queued = input;
      return { status: "queued", alertId: 90 };
    },
  });

  const result = await service({
    contactId: 12,
    waitingSinceMessageId: 45,
    waitingMinutes: 11,
  });

  assert.deepEqual(result, { status: "queued", alertId: 90 });
  assert.deepEqual(steps, ["context", "revalidate", "queue"]);
  assert.deepEqual(
    {
      eventKey: queued.eventKey,
      type: queued.type,
      contactId: queued.contactId,
      leadId: queued.leadId,
    },
    {
      eventKey: "staff_waiting:12:45",
      type: "staff_waiting",
      contactId: 12,
      leadId: 7,
    }
  );
  assert.match(queued.messageText, /Waiting: 11 minutes/);
});

test("resolved conversation is rechecked before anything is queued", async () => {
  let queued = 0;
  const service = createStaffWaitingAlertService({
    env: enabledEnv,
    getContext: async () => context,
    stillWaiting: async () => false,
    queueAlert: async () => {
      queued += 1;
    },
  });

  const result = await service({
    contactId: 12,
    waitingSinceMessageId: 45,
    waitingMinutes: 11,
  });
  assert.deepEqual(result, { status: "resolved" });
  assert.equal(queued, 0);
});

test("missing contact is skipped without queueing", async () => {
  let queued = 0;
  const service = createStaffWaitingAlertService({
    env: enabledEnv,
    getContext: async () => null,
    queueAlert: async () => {
      queued += 1;
    },
  });

  const result = await service({
    contactId: 12,
    waitingSinceMessageId: 45,
    waitingMinutes: 11,
  });
  assert.deepEqual(result, { status: "skipped", reason: "contact-not-found" });
  assert.equal(queued, 0);
});

test("disabled waiting alerts do not load context or queue", async () => {
  let contextCalls = 0;
  let queueCalls = 0;
  const service = createStaffWaitingAlertService({
    env: { TELEGRAM_ALERTS_ENABLED: "false" },
    getContext: async () => {
      contextCalls += 1;
      return context;
    },
    queueAlert: async () => {
      queueCalls += 1;
    },
  });

  assert.deepEqual(
    await service({ contactId: 12, waitingSinceMessageId: 45, waitingMinutes: 11 }),
    { status: "disabled" }
  );
  assert.equal(contextCalls, 0);
  assert.equal(queueCalls, 0);
});

test("waiting sweep is a no-op when Telegram alerts are disabled", async () => {
  let finds = 0;
  let sends = 0;
  const run = createStaffWaitingAlertRunner({
    env: { TELEGRAM_ALERTS_ENABLED: "false" },
    findWaiting: async () => {
      finds += 1;
      return [];
    },
    sendAlert: async () => {
      sends += 1;
    },
  });

  await run();
  assert.equal(finds, 0);
  assert.equal(sends, 0);
});

test("waiting sweep continues to later candidates if one queue attempt fails", async (t) => {
  const originalError = console.error;
  t.after(() => {
    console.error = originalError;
  });
  console.error = () => {};

  const queued = [];
  const run = createStaffWaitingAlertRunner({
    env: enabledEnv,
    findWaiting: async () => [
      { contact_id: 12, waiting_since_message_id: 45, waiting_minutes: 11 },
      { contact_id: 13, waiting_since_message_id: 50, waiting_minutes: 12 },
    ],
    sendAlert: async (input) => {
      queued.push(input.contactId);
      if (input.contactId === 12) throw new Error("first queue failed");
    },
  });

  const result = await run();
  assert.deepEqual(queued, [12, 13]);
  assert.equal(result.failedCount, 1);
});

test("staff-waiting service only queues alerts and never performs Telegram I/O inside a transaction", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../src/services/staffWaitingAlertService.js"),
    "utf8"
  );
  const start = source.indexOf("function createStaffWaitingAlertService");
  const end = source.indexOf("const sendStaffWaitingAlert =", start);
  const block = source.slice(start, end);

  assert.doesNotMatch(block, /postTelegramMessage/);
  assert.doesNotMatch(block, /BEGIN|COMMIT|ROLLBACK/);
  assert.doesNotMatch(block, /pg_advisory_xact_lock/);
  assert.match(block, /queueAlert\(\{/);
});

test("staff waiting ignores only verified presentation or content updates",()=>{
  for (const payload of [
    {reason:"contact_state",followUpStateUnchanged:true},
    {reason:"contact_state",inboxPresentationOnly:true},
    {reason:"message_updated",staffWaitingStateUnchanged:true}
  ]) assert.equal(staffWaitingEventRequiresWake(payload),false);
  for (const payload of [
    {reason:"message"}, {reason:"message",staffWaitingStateUnchanged:true},
    {reason:"message_updated"}, {reason:"message_updated",staffWaitingStateUnchanged:false},
    {reason:"message_updated",staffWaitingStateUnchanged:"true"},
    {reason:"contact_state"}, {reason:"contact_state",inboxPresentationOnly:false},
    {reason:"contact_state",inboxPresentationOnly:"true"},
    {reason:"contact_state",staffWaitingStateUnchanged:true}
  ]) assert.equal(staffWaitingEventRequiresWake(payload),true,JSON.stringify(payload));
});

test("staff waiting updates coalesce only same-turn events without losing future wakes",()=>{
  let n=0;
  const microtasks=[];
  const signal=createStaffWaitingChangeSignal(()=>{n++;},fn=>microtasks.push(fn));
  assert.equal(signal(),true);
  assert.equal(signal(),false);
  assert.equal(signal(),false);
  assert.equal(microtasks.length,1);
  assert.equal(n,0);
  microtasks.shift()();
  assert.equal(n,1,"first wake remains immediate within next microtask");
  assert.equal(signal(),true,"a new customer update in a later turn must wake");
  assert.equal(microtasks.length,1);
  microtasks.shift()();
  assert.equal(n,2);
});

test("combined staff waiting read preserves eligibility and returns the next deadline even when no alert is due", async () => {
  const dueAt = new Date("2026-11-27T01:00:00Z");
  const result = await findStaffWaitingAndNextDue({}, async (sql, params) => {
    assert.deepEqual(params, [STAFF_WAITING_MINUTES, STAFF_WAITING_BATCH_SIZE]);
    assert.match(sql, /WITH eligible AS MATERIALIZED/);
    assert.match(sql, /c\.mode = 'human'/);
    assert.match(sql, /c\.needs_attention = true/);
    assert.match(sql, /a\.alert_type = 'staff_waiting'/);
    assert.match(sql, /ORDER BY waiting_since ASC,contact_id ASC LIMIT \$2/);
    return { rows: [{ candidates: [], due_at: dueAt }] };
  });
  assert.deepEqual(result, { candidates: [], nextDueAt: dueAt });
  await assert.rejects(findStaffWaitingAndNextDue({}, async () => ({ rows: [] })), /Invalid staff waiting deadline/);
});

test("idle staff waiting wake uses one snapshot but a due alert refreshes the deadline", async () => {
  const dueAt = new Date("2026-11-27T01:00:00Z");
  let candidates = [], scans = 0, refreshes = 0, sends = 0;
  const run = createStaffWaitingAlertRunner({
    env: enabledEnv,
    findWaitingAndNextDue: async () => { scans++; return { candidates, nextDueAt: dueAt }; },
    findWaiting: async () => { throw new Error("unexpected legacy scan"); },
    findNextDue: async () => { refreshes++; return null; },
    sendAlert: async () => { sends++; }
  });
  assert.deepEqual(await run(), {candidateCount:0,failedCount:0,nextDueAt:dueAt});
  assert.equal(scans,1);
  assert.equal(refreshes,0);
  assert.equal(sends,0);
  candidates=[{contact_id:12,waiting_since_message_id:46,waiting_minutes:11}];
  assert.deepEqual(await run(), {candidateCount:1,failedCount:0,nextDueAt:null});
  assert.equal(scans,2);
  assert.equal(refreshes,1);
  assert.equal(sends,1);
});

test("staff waiting deadline queries bind only explicitly scoped contact IDs", async () => {
  let calls=0;
  const query=async(sql,params)=>{
    calls++;
    assert.match(sql,/c\.id = ANY\(\$2::integer\[\]\)/);
    assert.match(sql,/c\.mode = 'human'/);
    assert.match(sql,/a\.alert_type = 'staff_waiting'/);
    assert.deepEqual(params,[10,[12,13]]);
    return {rows:[{due_at:null}]};
  };
  assert.equal(await findNextStaffWaitingDueAt({contactIds:[12,13]},query),null);
  for (const contactIds of [[],[0],["12"],[NaN],[2147483648]]) {
    await assert.rejects(findNextStaffWaitingDueAt({contactIds},query),/Invalid staff waiting contact scope/);
  }
  assert.equal(calls,1);
});

test("scoped staff waiting wakes preserve other contacts' deadline and recover unknown changes", async()=>{
  let time=Date.parse("2026-12-11T02:00:00Z");
  const first=new Date(time+600000);
  const later=new Date(time+900000);
  const earlier=new Date(time+300000);
  let globalCalls=0, scopedCalls=[], due=later;
  const worker=createStaffWaitingScopedRunner({
    now:()=>time,
    runGlobal:async()=>({candidateCount:0,failedCount:0,nextDueAt:++globalCalls===1?first:null}),
    findScopedDue:async({contactIds})=>{scopedCalls.push(contactIds);return due;}
  });
  assert.equal((await worker.run()).nextDueAt,first);
  worker.record(12);worker.record(13);worker.record(12);
  assert.equal((await worker.run()).nextDueAt,first);
  assert.deepEqual(scopedCalls,[[12,13]]);
  due=earlier;worker.record(14);
  assert.equal((await worker.run()).nextDueAt,earlier);
  assert.equal(globalCalls,1);
  time+=300000;
  worker.record(15);
  await worker.run();
  assert.equal(globalCalls,2,"a due deadline always uses the full authorized sweep");
  worker.record(null);
  await worker.run();
  assert.equal(globalCalls,3);
});

test("changes arriving during scoped reads and read failures retain recovery",async()=>{
  let globalCalls=0,scopes=[],fail=false,worker;
  worker=createStaffWaitingScopedRunner({
    runGlobal:async()=>{globalCalls++;return {candidateCount:0,failedCount:0,nextDueAt:null};},
    findScopedDue:async({contactIds})=>{
      scopes.push(contactIds);
      if(fail)throw Error("read failed");
      if(contactIds.includes(12))worker.record(13);
      return null;
    }
  });
  await worker.run();
  worker.record(12);await worker.run();await worker.run();
  assert.deepEqual(scopes,[[12],[13]]);
  fail=true;worker.record(14);
  await assert.rejects(worker.run(),/read failed/);
  worker.record(15);await worker.run();
  assert.equal(globalCalls,2);
});

test("staff waiting recovers hourly even without a known waiting contact",async()=>{
  let time=Date.parse("2026-12-11T02:00:00Z"),globalCalls=0,scopedCalls=0;
  const worker=createStaffWaitingScopedRunner({
    now:()=>time,
    runGlobal:async()=>{globalCalls++;return {candidateCount:0,failedCount:0,nextDueAt:null};},
    findScopedDue:async()=>{scopedCalls++;return null;}
  });
  const first=await worker.run();
  assert.equal(Date.parse(first.recoveryDueAt),time+STAFF_WAITING_RECOVERY_MS);
  time+=STAFF_WAITING_RECOVERY_MS-1000;worker.record(12);
  assert.equal(Date.parse((await worker.run()).recoveryDueAt),Date.parse(first.recoveryDueAt));
  assert.equal(scopedCalls,1);
  time+=1000;worker.record(13);
  assert.equal(Date.parse((await worker.run()).recoveryDueAt),time+STAFF_WAITING_RECOVERY_MS);
  assert.equal(globalCalls,2);assert.equal(scopedCalls,1);
});
test("persisted ad event retains scope or falls back globally",()=>{
  assert.equal(staffWaitingEligibilityEventContactId({contactId:12}),12);
  for(const payload of [undefined,{}, {contactId:"12"}, {contactId:-1},{contactId:NaN}])
    assert.equal(staffWaitingEligibilityEventContactId(payload),null);
});
test("malformed deadline rows do not silently discard pending work",async()=>{
  for(const rows of [[],[{}],[{due_at:"bad"}]])
    await assert.rejects(findNextStaffWaitingDueAt({contactIds:[12]},async()=>({rows})),/Invalid staff waiting deadline/);
});
