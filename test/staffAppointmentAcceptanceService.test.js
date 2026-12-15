const test = require("node:test");
const assert = require("node:assert/strict");

const {
  AGREED_TIME_REASON,
  isBriefAcceptance,
  isDirectBookingIntent,
  hasSpecificStaffTimeOffer,
  isExplicitRescheduleOffer,
  conflictsWithConfirmedSlot,
  sameSpecificOfferedSlot,
  createStaffAppointmentAcceptanceService,
} = require("../src/services/staffAppointmentAcceptanceService");

function harness({
  offerText = "Hi 你好，星期六，4点的时间你方便吗？",
  bookingStatus = "none",
  existing = false,
  staffAuthored = true,
  relayedOfferText = null,
  appointmentAt = "2026-10-17T08:00:00.000Z",
  attentionUpdated = true,
  telegramStatus = "queued",
  config, now, staffAt, priorOffer = {},
} = {}) {
  const queries = [], events = [], alerts = [], pushes = [], wakes = [];
  const database = {
    async connect() {
      return {
        async query(sql, params = []) {
          queries.push({ sql: String(sql), params });
          if (/^BEGIN$|^COMMIT$|^ROLLBACK$/.test(sql)) return { rows: [] };
          if (/SELECT id FROM contacts WHERE/.test(sql)) return { rows: [{ id: 372 }] };
          if (sql.includes("relay.content AS relay_text")) {
            return { rows: relayedOfferText ? [{
              staff_message_id: 1474, staff_text: offerText,
              relay_message_id: 1475, relay_text: relayedOfferText,
              lead_id: 116, appointment_status: bookingStatus, old_stage_id: 3,
              appointment_at: appointmentAt,
            }] : [] };
          }
          if (/SELECT staff\.id AS staff_message_id/.test(sql)) {
            return { rows: staffAuthored ? [{
              staff_message_id: 1475, staff_text: offerText, staff_at:staffAt, ...priorOffer,
              lead_id: 116, appointment_status: bookingStatus, old_stage_id: 3,
              appointment_at: appointmentAt,
            }] : [] };
          }
          if (/INSERT INTO lead_activities/.test(sql)) return { rows: existing ? [] : [{ id: 999 }] };
          if (/UPDATE contacts SET needs_attention/.test(sql)) return { rows: attentionUpdated ? [{ id: 372 }] : [] };
          throw new Error("Unexpected SQL: " + sql);
        },
        release() {},
      };
    },
  };
  return {
    queries, events, alerts, pushes, wakes,
    service: createStaffAppointmentAcceptanceService({
      database, ...(config?{config}:{}), ...(now?{now}:{}),
      lockContactAlertQueue: async (id, query) => {
        queries.push({ sql: "TEST_ADVISORY_LOCK", params: [id] });
      },
      async sendBookingReadyAlert(input) {
        alerts.push(input);
        return { status: telegramStatus };
      },
      wakeAlertQueue(ms) { wakes.push(ms); },
      sendWebPush(input) { pushes.push(input); },
      publish(type, payload) { events.push({ type, payload }); },
    }),
  };
}

test("brief Malaysian acknowledgments exclude price questions and negations", () => {
  for (const text of ["Ok", "好的 😊", "可以", "boleh", "yes"]) assert.equal(isBriefAcceptance(text), true, text);
  for (const text of ["Not ok", "不可以", "Ok, how much?", "可以改成星期日吗？", "yes but not Saturday"]) {
    assert.equal(isBriefAcceptance(text), false, text);
  }
});

test("only specific date, time, scheduling question qualifies", () => {
  assert.equal(hasSpecificStaffTimeOffer("星期六，4点的时间你方便吗？"), true);
  assert.equal(hasSpecificStaffTimeOffer("17/10 3.30pm 可以吗?"), true);
  assert.equal(hasSpecificStaffTimeOffer("Saturday at 4pm works?"), true);
  assert.equal(hasSpecificStaffTimeOffer("有空吗?"), false);
  assert.equal(hasSpecificStaffTimeOffer("优惠到星期六"), false);
  assert.equal(isExplicitRescheduleOffer("帮你改到星期六 4点可以吗"), true);
  assert.equal(isExplicitRescheduleOffer("星期六4点可以吗"), false);
});

test("Zanne: staff offered 4pm and customer Ok records a pending agreement and durable alert", async () => {
  const { service, queries, events, alerts, pushes, wakes } = harness();
  const result = await service(372, 1476, "Ok");
  assert.equal(result.leadId, 116);
  assert.match(result.agreedTimeText, /4点/);
  const select = queries.find(({ sql }) => /SELECT staff\.id AS/.test(sql));
  assert.match(select.sql, /staff\.id = \(SELECT MAX\(previous\.id\)/);
  assert.match(select.sql, /interval '24 hours'/);
  assert.match(select.sql, /later\.id > staff\.id AND later\.id < inbound\.id/);
  assert.match(select.sql, /staff\.sent_by_username IS NOT NULL/);
  const lockIndex = queries.findIndex(({ sql }) => sql === "TEST_ADVISORY_LOCK");
  const contactLockIndex = queries.findIndex(({ sql }) => /SELECT id FROM contacts WHERE/.test(sql));
  assert.ok(lockIndex < contactLockIndex);
  const activity = queries.find(({ sql }) => /INSERT INTO lead_activities/.test(sql));
  const meta = JSON.parse(activity.params[1]);
  assert.equal(meta.inboundMessageId, 1476);
  assert.equal(meta.staffMessageId, 1475);
  assert.equal(meta.outcome, "staff_time_accepted");
  assert.equal(queries.some(({ sql }) => /UPDATE leads SET/.test(sql)), false);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].messageId, 1476);
  assert.equal(alerts[0].queueLockHeld, true);
  assert.equal(alerts[0].transactionClient != null, true);
  assert.equal(pushes.length, 1);
  assert.deepEqual(wakes, [0]);
  assert.ok(queries.some(({ sql }) => /UPDATE contacts SET/.test(sql)));
  assert.ok(events.some(({ type }) => type === "conversation_changed"));
});

test("confirmed original slot stays booked when staff offers and customer accepts a replacement", async () => {
  const { service, queries, alerts } = harness({
    bookingStatus: "set",
    appointmentAt: "2026-10-17T07:30:00.000Z",
  });
  assert.equal(conflictsWithConfirmedSlot("星期六，4点的时间你方便吗？", "2026-10-17T07:30:00.000Z"), true);
  const outcome = await service(372, 1476, "Ok");
  assert.ok(outcome);
  assert.equal(queries.some(({ sql }) => /UPDATE leads SET/.test(sql)), false);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].reason, /clinic should finalize/i);
});

test("explicit alternative offered by staff also preserves the original confirmed booking", async () => {
  const { service, queries, alerts } = harness({
    offerText: "帮你改到星期六，4点的时间你方便吗？",
    bookingStatus: "set",
  });
  assert.ok(await service(372, 1476, "可以"));
  assert.equal(queries.some(({ sql }) => /UPDATE leads SET/.test(sql)), false);
  assert.equal(alerts.length, 1);
});

test("same confirmed time does not trigger an unnecessary booking alert", async () => {
  const { service, alerts, pushes, queries } = harness({ bookingStatus: "set" });
  await service(372, 1476, "Ok");
  assert.deepEqual(alerts, []);
  assert.deepEqual(pushes, []);
  assert.equal(queries.some(({ sql }) => /UPDATE leads SET/.test(sql)), false);
});

test("retries, missing staff and non-answers do not create duplicate events", async () => {
  const duplicate = harness({ existing: true });
  assert.equal(await duplicate.service(372, 1476, "Ok"), null);
  assert.deepEqual(duplicate.alerts, []);
  assert.equal(duplicate.queries.some(({ sql }) => /UPDATE contacts SET/.test(sql)), false);
  const missing = harness({ staffAuthored: false });
  assert.equal(await missing.service(372, 1476, "Ok"), null);
  const noTime = harness({ offerText: "星期六方便吗？" });
  assert.equal(await noTime.service(372, 1476, "Ok"), null);
  const refusal = harness();
  assert.equal(await refusal.service(372, 1476, "No"), null);
  assert.deepEqual(refusal.queries, []);
});

test("clinical attention remains protected and cannot be replaced by a booking alert", async () => {
  const { service, alerts, pushes, queries } = harness({ attentionUpdated: false });
  await service(372, 1476, "Ok");
  assert.deepEqual(alerts, []);
  assert.deepEqual(pushes, []);
  assert.ok(queries.some(({ sql }) => /ai_review_items/.test(sql)));
});

test("AI relay of the exact staff-offered date and time records a pending booking hold", async () => {
  const staffOffer = "10/11 星期2，10.30可以吗？";
  const relay = "另外，前面中医师有问你 10/11 星期二 10:30am 这个时间合适吗？如果 ok 我们就帮你留这个 slot";
  assert.equal(sameSpecificOfferedSlot(staffOffer, relay), true);
  const { service, alerts, queries } = harness({
    staffAuthored: false, offerText: staffOffer, relayedOfferText: relay,
  });
  const accepted = await service(372, 1476, "ok");
  assert.ok(accepted);
  assert.equal(accepted.leadId, 116);
  const metadata = JSON.parse(queries.find(q => /INSERT INTO lead_activities/.test(q.sql)).params[1]);
  assert.equal(metadata.outcome, "staff_time_accepted");
  assert.equal(metadata.staffMessageId, 1474);
  assert.equal(metadata.relayMessageId, 1475);
  assert.equal(alerts.length, 1);
  assert.equal(queries.some(q => q.sql.includes("UPDATE leads SET")), false);
  const check = queries.find(q => q.sql.includes("relay.content AS relay_text"));
  assert.match(check.sql, /staff\.sent_by_username IS NOT NULL/);
  assert.match(check.sql, /relay\.id=\(SELECT MAX\(previous\.id\)/);
});

test("AI-only suggestions, different slots and generic yes never record a staff acceptance", async () => {
  const staffOffer = "10/11 星期2，10.30可以吗？";
  const otherTime = "10/11 星期二 11:30am 这个时间合适吗？";
  const otherDate = "11/11 星期三 10:30am 这个时间合适吗？";
  assert.equal(sameSpecificOfferedSlot(staffOffer, otherTime), false);
  assert.equal(sameSpecificOfferedSlot(staffOffer, otherDate), false);
  assert.equal(sameSpecificOfferedSlot(staffOffer, "Would you like to know the price?"), false);
  for (const relayedOfferText of [otherTime, otherDate, "Would you like to know the price?"]) {
    const { service, alerts, queries } = harness({
      staffAuthored: false, offerText: staffOffer, relayedOfferText,
    });
    assert.equal(await service(372, 1476, "yes"), null);
    assert.equal(alerts.length, 0);
    assert.equal(queries.some(q => q.sql.includes("INSERT INTO lead_activities")), false);
  }
});

test("pending staff-slot acceptance appears in every primary and secondary follow-up gate", () => {
  const { pendingAcceptedAppointmentAllowedSql } =
    require("../src/utils/pendingAcceptedAppointmentFollowUp");
  const sql = pendingAcceptedAppointmentAllowedSql("c");
  assert.match(sql, /booking_acceptance\.metadata->>'outcome' IN/);
  assert.match(sql, /ORDER BY latest_booking_lead\.created_at DESC/);
  assert.match(sql, /appointment_status,'none'\) = 'reschedule'/);
  assert.throws(() => pendingAcceptedAppointmentAllowedSql("c;DROP TABLE"), /alias/);
  const { followUpAttentionAllowedSql } = require("../src/utils/aiReviewPolicy");
  assert.match(followUpAttentionAllowedSql("c"), /staff_time_accepted/);
  const secondary = require("../src/services/whatsappSecondaryFollowUpService");
  const marketing = require("../src/services/whatsappSecondaryMarketingFollowUpService");
  const extended = require("../src/services/whatsappFreeEntryFollowUpService");
  for (const query of [secondary.CANDIDATES_SQL, secondary.RECHECK_SQL,
    marketing.CANDIDATES_SQL, marketing.RECHECK_SQL,
    extended.CANDIDATES_SQL, extended.POTENTIAL_DUE_SQL].filter(Boolean)) {
    assert.match(query, /staff_time_accepted/);
  }
});

test("direct booking requests exclude exploratory and pricing questions",()=>{
 for(const s of ["我想预约明天10点","请帮我预约","I want to book tomorrow","nak book appointment"])
   assert.equal(isDirectBookingIntent(s),true,s);
 for(const s of ["How to book?","多少钱？","I want to book if there is a discount","I want to cancel booking"])
   assert.equal(isDirectBookingIntent(s),false,s);
});


test("model-interpreted acceptance requires the exact authenticated staff offer and never confirms CRM",async()=>{
  const offerText="19/12-星期六-\n10am ok?";
  const h=harness({offerText});
  const agreement=await h.service(372,1476,"That works perfectly for me, thank you",{modelStaffEvidence:{id:1475,text:offerText}});
  assert.equal(agreement?.leadId,116);
  const activity=h.queries.find(q=>/INSERT INTO lead_activities/.test(q.sql));
  assert.equal(JSON.parse(activity.params[1]).source,"ai_interpreted_verified_staff_offer");
  assert.equal(h.queries.some(q=>/UPDATE leads.*appointment_status/i.test(q.sql)),false);
  for(const evidence of [{id:1474,text:offerText},{id:1475,text:"another slot"}]){
    const rejected=harness({offerText});
    assert.equal(await rejected.service(372,1476,"That works perfectly",{modelStaffEvidence:evidence}),null);
    assert.equal(rejected.queries.some(q=>/INSERT INTO lead_activities/.test(q.sql)),false);
  }
  const cancelled=harness({offerText,bookingStatus:"cancelled"});
  assert.equal(await cancelled.service(372,1476,"That works perfectly",{modelStaffEvidence:{id:1475,text:offerText}}),null);
});

test("Nov 29 split staff alternative is pending acceptance, not an automatic CRM write",()=>{
 const {recoverSplitStaffOffer,hasSpecificStaffTimeOffer}=require("../src/services/staffAppointmentAcceptanceService");
 const row={staff_message_id:25480,staff_text:"130pm not available ya",staff_at:"2026-11-29T07:25:00Z",
   prior_staff_message_id:25479,prior_staff_text:"Dear can u make it Dec 20 at 12pm?",prior_staff_at:"2026-11-29T07:25:00Z"};
 const config={hours:{weekly:{sunday:{open:"10:00",close:"18:00"}}}};
 const at=new Date("2026-11-29T07:32:00Z");
 assert.equal(hasSpecificStaffTimeOffer(row.prior_staff_text),true);
 const {verifiedStaffSlot}=require("../src/utils/verifiedStaffAppointmentSlot");
 const slot=verifiedStaffSlot(row.prior_staff_text,new Date(row.prior_staff_at),at,config.hours);
 assert.equal(slot,"2026-12-20T04:00:00.000Z");
 assert.equal(recoverSplitStaffOffer(row,config,at)?.staff_message_id,25479);
 assert.equal(recoverSplitStaffOffer({...row,staff_text:"12pm not available ya"},config,at),null);
 assert.equal(recoverSplitStaffOffer({...row,staff_text:"Sorry cannot make it"},config,at),null);
});


test("Neutro reminders do not enter pending booking flow, while genuine new staff offers do",async()=>{
  const common={config:{businessType:"tcm_clinic",businessName:"Neutro Sense",
    hours:{weekly:{tuesday:{open:"10:00",close:"20:00"}}}},
    now:()=>new Date("2026-12-07T14:51:32.364Z"),staffAt:"2026-12-07T13:40:34.637Z"};
  for(const bookingStatus of ["none","set","visited"]){
    const h=harness({...common,bookingStatus,offerText:"Reminder 8/12 appointment at 1pm confirm?"});
    assert.equal(await h.service(372,1476,"Yes confirm"),null);
    assert.equal(h.queries.some(q=>/INSERT INTO lead_activities/.test(q.sql)),false);
    assert.equal(h.alerts.length,0);
  }
  const offer=harness({...common,offerText:"Reminder: we have an available appointment tomorrow at 1pm, can you confirm?"});
  assert.equal((await offer.service(372,1476,"Yes confirm"))?.leadId,116);
  assert.equal(offer.alerts.length,1);
  assert.ok(offer.queries.some(q=>/INSERT INTO lead_activities/.test(q.sql)));
});


test("Dec 8 compact staff offer and customer acceptance records the existing sales hold",async()=>{
  const offerText="Hi dear\n这个星期天\n1130am 可以吗？☺️";
  const config={businessType:"tcm_clinic",businessName:"Neutro Sense",
    hours:{weekly:{sunday:{open:"10:00",close:"18:00"}}}};
  const staffAt="2026-12-08T02:07:49.591Z";
  const at=new Date("2026-12-08T02:22:32.894Z");
  const {verifiedStaffSlot}=require("../src/utils/verifiedStaffAppointmentSlot");
  assert.equal(hasSpecificStaffTimeOffer(offerText),true);
  assert.equal(verifiedStaffSlot(offerText,new Date(staffAt),at,config.hours),"2026-12-13T03:30:00.000Z");
  const h=harness({offerText,config,staffAt,now:()=>at});
  assert.equal((await h.service(372,1476,"可以"))?.leadId,116);
  const activity=h.queries.find(q=>/INSERT INTO lead_activities/.test(q.sql));
  const metadata=JSON.parse(activity.params[1]);
  assert.equal(metadata.outcome,"staff_time_accepted");
  assert.equal(metadata.agreedTimeText,offerText);
  assert.equal(h.queries.some(q=>/UPDATE leads SET/.test(q.sql)),false);
});

test("explicit compact staff clocks preserve slot comparisons and reject ambiguous or invalid offers",()=>{
  const {verifiedStaffSlot,normalizeExplicitStaffClock}=require("../src/utils/verifiedStaffAppointmentSlot");
  const at=new Date("2026-12-08T02:22:32.894Z");
  const hours={weekly:{sunday:{open:"10:00",close:"18:00"}}};
  assert.equal(verifiedStaffSlot("Sunday 130pm ok?",at,at,hours),"2026-12-13T05:30:00.000Z");
  assert.equal(sameSpecificOfferedSlot("Sunday 1130am ok?","Sunday 11:30am works?"),true);
  assert.equal(sameSpecificOfferedSlot("Sunday 1130am ok?","Sunday 11:00am works?"),false);
  assert.equal(conflictsWithConfirmedSlot("Sunday 1130am ok?","2026-12-13T03:30:00.000Z"),false);
  assert.equal(conflictsWithConfirmedSlot("Sunday 1130am ok?","2026-12-13T03:00:00.000Z"),true);
  for(const value of ["Sunday 1130 ok?","Sunday 1160am ok?","Sunday 1330pm ok?","Sunday 1130am or 130pm ok?","Sunday 830am ok?"]){
    assert.equal(verifiedStaffSlot(value,at,at,hours),null,value);
  }
  assert.equal(normalizeExplicitStaffClock("RM1130, ref 123456789, 2026"),"RM1130, ref 123456789, 2026");
  assert.equal(hasSpecificStaffTimeOffer("Sunday promotion RM1130"),false);
});


test("compact staff reminder is attendance confirmation, not a new booking-ready event",async()=>{
  const {staffReminderSlot,resolveStaffReminderAcceptance}=require("../src/utils/appointmentHoursGuard");
  const staffAt="2026-12-08T02:07:49.591Z";
  const at=new Date("2026-12-08T02:22:32.894Z");
  const config={businessType:"tcm_clinic",businessName:"Neutro Sense",
    hours:{weekly:{wednesday:{open:"10:00",close:"20:00"}}}};
  for(const offerText of ["Reminder tomorrow appointment at 1130am confirm?",
    "提醒明天预约 1130am 确认？","Peringatan temujanji esok 1130am sahkan?"]){
    const slot=staffReminderSlot(offerText,staffAt,at);
    assert.equal(slot?.slot,Date.parse("2026-12-09T03:30:00.000Z"),offerText);
    const history=[
      {role:"assistant",content:offerText,contextMessageId:1475,pricingVerifiedStaffText:true,pricingCreatedAtMs:Date.parse(staffAt)},
      {role:"user",content:"Yes confirm",contextMessageId:1476}
    ];
    assert.equal(resolveStaffReminderAcceptance({history,inboundId:1476,customerText:"Yes confirm",receivedAt:at})?.minute,690);
    const h=harness({offerText,config,staffAt,now:()=>at});
    assert.equal(await h.service(372,1476,"Yes confirm"),null);
    assert.equal(h.queries.some(q=>/INSERT INTO lead_activities/.test(q.sql)),false);
    assert.equal(h.alerts.length,0);
  }
  const offerText="Reminder: available appointment tomorrow 1130am confirm?";
  assert.equal(staffReminderSlot(offerText,staffAt,at),null);
  const h=harness({offerText,config,staffAt,now:()=>at});
  assert.equal((await h.service(372,1476,"Yes confirm"))?.leadId,116);
});

test("customer date and single authenticated staff time create a silent pending hold",async()=>{
 const {recoverCustomerDateStaffTime}=require("../src/services/staffAppointmentAcceptanceService");
 const now=new Date("2026-12-14T08:31:10Z");
 const config={businessType:"tcm_clinic",businessName:"Neutro Sense",hours:{weekly:{tuesday:{open:"10:00",close:"20:00"}}}};
 const priorOffer={prior_staff_message_id:1474,prior_staff_role:"user",prior_staff_text:"29/12",prior_staff_at:"2026-12-14T07:15:47Z"};
 const row={...priorOffer,staff_message_id:1475,staff_text:"1. 3pm can?",staff_at:"2026-12-14T08:24:42Z"};
 assert.ok(isBriefAcceptance("Ok can"));
 assert.equal(recoverCustomerDateStaffTime(row,config,now)?.staff_text,"29/12 3pm can?");
 for(const patch of [{prior_staff_role:"assistant"},{prior_staff_text:"29/12 or 30/12"},{staff_text:"3pm or 4pm can?"},{staff_text:"9pm can?"},{prior_staff_text:"01/12"}]){
  assert.equal(recoverCustomerDateStaffTime({...row,...patch},config,now),null);
 }
 const h=harness({offerText:row.staff_text,staffAt:row.staff_at,config,now:()=>now,priorOffer});
 assert.equal((await h.service(372,1476,"Ok can",{recordOnly:true}))?.leadId,116);
 const activity=h.queries.find(q=>/INSERT INTO lead_activities/.test(q.sql));
 assert.equal(JSON.parse(activity.params[1]).customerDateMessageId,1474);
 assert.equal(h.alerts.length,0);assert.equal(h.pushes.length,0);
 assert.equal(h.queries.some(q=>/UPDATE leads SET|UPDATE contacts SET needs_attention/.test(q.sql)),false);
});
