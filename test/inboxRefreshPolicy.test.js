"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

async function policy() {
  return import("../portal-frontend/src/utils/inboxRefreshPolicy.js");
}

test("single-flight Inbox refresh folds overlapping requests into one trailing snapshot", async () => {
  const { createSingleFlightInboxRefresh } = await policy();
  const refresh = createSingleFlightInboxRefresh();
  let unblock;
  const gate = new Promise(resolve => { unblock = resolve; });
  let runs = 0;
  const first = refresh(async () => { runs += 1; await gate; });
  const second = refresh(async () => { runs += 1; });
  for (let i = 0; i < 25; i++) refresh(async () => { runs += 1; });
  assert.equal(second, first, "all callers await the same ongoing refresh");
  assert.equal(runs, 1, "the first request starts immediately");
  unblock();
  await first;
  assert.equal(runs, 2, "one final snapshot captures concurrent events");
});

test("Inbox refresh can request another read when a newer local summary supersedes it", async () => {
  const { createSingleFlightInboxRefresh } = await policy();
  const refresh = createSingleFlightInboxRefresh();
  let attempts = 0;
  await refresh(async (requestTrailing) => {
    attempts += 1;
    if (attempts === 1) requestTrailing();
  });
  assert.equal(attempts, 2);
});

test("failed Inbox refresh does not strand future refreshes", async () => {
  const { createSingleFlightInboxRefresh } = await policy();
  const refresh = createSingleFlightInboxRefresh();
  await assert.rejects(refresh(async () => { throw new Error("network failure"); }), /network failure/);
  let recovered = false;
  await refresh(async () => { recovered = true; });
  assert.equal(recovered, true);
});

test("pipeline updates target a single authorized summary only when identity is grounded", async () => {
  const { pipelineRefreshContactId } = await policy();
  const conversations = [
    { contact_id: 11, lead_id: 101, channel: "whatsapp" },
    { contact_id: 22, lead_id: 202, channel: "facebook" },
  ];
  assert.equal(pipelineRefreshContactId({ contactId: 11 }, conversations), 11);
  assert.equal(pipelineRefreshContactId({ leadId: 202 }, conversations), 22);
  assert.equal(pipelineRefreshContactId({ leadId: 303 }, conversations), null, "new lead requires full list");
  assert.equal(pipelineRefreshContactId({}, conversations), null, "redacted staff SSE requires full list");
  assert.equal(pipelineRefreshContactId({ leadId: null }, conversations), null, "global event requires full list");
  assert.equal(pipelineRefreshContactId({ contactId: "invalid" }, conversations), null);
  assert.equal(pipelineRefreshContactId({ leadId: 101 }, [{ contact_id: 11, lead_id: 101 }, { contact_id: 12, lead_id: 101 }]), null);
  assert.equal(pipelineRefreshContactId({ leadId: 202 }, null), null, "initial list must be loaded first");
});

test("Inbox wiring retains staff-safe full-list fallback and live summary refreshes", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../portal-frontend/src/pages/Inbox.jsx"), "utf8"
  );
  assert.match(source, /createSingleFlightInboxRefresh/);
  assert.match(source, /requestAnother\(\)/);
  assert.match(source, /pipelineRefreshContactId\(payload, conversationsRef\.current\)/);
  assert.match(source, /knownSummaryRefreshIds\(changedContacts\)/);
  assert.match(source, /settleInboxReads\(knownIds\.map\(id => refreshConversationSummary\(id\)\)\)/);
  assert.match(source, /pendingUnknownConversationChange = true/);
  assert.match(source, /unknownOrRedacted \? unknownReason/);
  assert.match(source, /catch\s*\{[\s\S]{0,320}?await refreshConversations\("summary_fallback"\)/);
  assert.match(source, /scheduleRefresh\(payload\.contactId \?\? null,/);
  assert.match(source, /createInboxLiveStartup\(\{/);
  assert.match(source, /source\.onopen = \(\) => startup\.onOpen\(\)/);
  assert.match(source, /startup\.stop\(\)/);
  assert.match(source, /refreshConversations\("startup"\)/);
  assert.match(source, /scheduleRefresh\(null, "reconnect", \{refreshAttribution:true\}\)/);
  assert.match(source, /"pipeline_unknown_event"/);
  assert.doesNotMatch(source, /pipelineListTimer/);
  assert.match(source, /scheduleRefresh\(id, "pipeline_unknown_event", \{refreshThread:false, refreshAttribution\}\)/);
  const apiSource = fs.readFileSync(
    path.join(__dirname, "../portal-frontend/src/api.js"), "utf8"
  );
  assert.match(apiSource, /"X-Inbox-Refresh-Reason": refreshReason/);
  assert.match(apiSource, /"If-None-Match": inboxSnapshotEtag/);
  assert.match(apiSource, /cache: "no-store"/);
  assert.match(apiSource, /clearInboxSnapshotCache\(\)/);
  assert.doesNotMatch(source, /refreshConversations\(\);\s*\}, \[\]\)/);
});

test("first SSE open loads the Inbox once; reconnects resync", async () => {
  const { createInboxLiveStartup } = await policy();
  const timers = new Map();
  let next = 0, loads = 0, reconnects = 0;
  const startup = createInboxLiveStartup({
    loadInitial: () => { loads++; },
    refreshOnReconnect: () => { reconnects++; },
    schedule: fn => { const id = ++next; timers.set(id, fn); return id; },
    cancel: id => { timers.delete(id); },
  });
  startup.onOpen();
  assert.equal(loads, 1, "first SSE open becomes the initial snapshot");
  assert.equal(reconnects, 0);
  assert.equal(timers.size, 0, "no later fallback read");
  startup.onOpen();
  assert.equal(loads, 1);
  assert.equal(reconnects, 1, "reconnect still reloads staff permissions and missing events");
  startup.stop();
});

test("unavailable SSE falls back promptly and late connection resynchronizes", async () => {
  const { createInboxLiveStartup } = await policy();
  const timers = new Map();
  let loadCount = 0, resyncCount = 0, scheduledDelay;
  const startup = createInboxLiveStartup({
    loadInitial: () => { loadCount++; },
    refreshOnReconnect: () => { resyncCount++; },
    schedule: (fn, delay) => { timers.set(1, fn); scheduledDelay = delay; return 1; },
    cancel: id => timers.delete(id),
  });
  assert.equal(scheduledDelay, 450);
  timers.get(1)();
  assert.equal(loadCount, 1, "Inbox remains available without the live connection");
  startup.onOpen();
  assert.equal(loadCount, 1);
  assert.equal(resyncCount, 1, "connection after fallback must close the event gap");
  startup.stop();
});

test("unmounted Inbox never launches a delayed fallback or reconnect", async () => {
  const { createInboxLiveStartup } = await policy();
  let fallback, loads = 0, reconnects = 0, cancelled = false;
  const startup = createInboxLiveStartup({
    loadInitial: () => { loads++; },
    refreshOnReconnect: () => { reconnects++; },
    schedule: fn => { fallback = fn; return 1; },
    cancel: () => { cancelled = true; },
  });
  startup.stop();
  fallback();
  startup.onOpen();
  assert.equal(cancelled, true);
  assert.equal(loads, 0);
  assert.equal(reconnects, 0);
});

test("small known contact bursts use summaries and never suppress unknown/invalid change IDs", async () => {
  const { knownSummaryRefreshIds } = await policy();
  assert.deepEqual(knownSummaryRefreshIds(new Set([101])), [101]);
  assert.deepEqual(knownSummaryRefreshIds(new Set([101, 102, 103])), [101, 102, 103]);
  assert.equal(knownSummaryRefreshIds(new Set()), null);
  assert.equal(knownSummaryRefreshIds(new Set([1, 2, 3, 4])), null,
    "large event bursts retain a full permission-checked Inbox snapshot");
  assert.equal(knownSummaryRefreshIds(new Set([1, NaN])), null);
  assert.equal(knownSummaryRefreshIds([1, 1]), null);
  assert.equal(knownSummaryRefreshIds([0]), null);
  assert.equal(knownSummaryRefreshIds([5, "invalid"]), null);
});


test("complete successful receipt updates avoid message reads only for an already loaded outbound row", async () => {
  const { inboxEventNeedsMessageRefresh: needs } = await policy();
  const event = {reason:"delivery_status",contactId:11,messageId:42,
    deliveryStatus:"delivered",deliveryError:null,whatsappMessageId:"wamid.test"};
  const rows = [{id:42,role:"assistant"}];
  for (const deliveryStatus of ["sent","delivered","read"]) {
    assert.equal(needs({...event,deliveryStatus},11,rows),false);
  }
  for (const change of [{reason:"message"},{reason:"message_mutation"},
    {deliveryStatus:"failed"},{deliveryStatus:"unknown"},{message:{id:42}},
    {messageId:43},{contactId:12},{contactId:null},{messageId:null}]) {
    assert.equal(needs({...event,...change},11,rows),true,JSON.stringify(change));
  }
  for (const field of ["deliveryError","whatsappMessageId"]) {
    const incomplete={...event};delete incomplete[field];
    assert.equal(needs(incomplete,11,rows),true);
  }
  assert.equal(needs(event,11,[]),true,"receipt before message load must fetch");
  assert.equal(needs(event,11,[{id:42,role:"user"}]),true);
  assert.equal(needs({},11,rows),true,"redacted permission event must fetch");
});

test("verified read/name-only contact state does not reload the selected messages", async()=>{
  const {inboxEventNeedsMessageRefresh:needs}=await policy();
  const event={reason:"contact_state",contactId:11,inboxPresentationOnly:true};
  assert.equal(needs(event,11,[]),false);
  for(const change of [{contactId:null},{contactId:12},{inboxPresentationOnly:"true"},
    {reason:"message"},{message:{id:42}},{messageId:42}]) {
    assert.equal(needs({...event,...change},11,[]),true,JSON.stringify(change));
  }
});

test("read timeout aborts outstanding work and clears its timer",async()=>{
  const {withInboxReadTimeout}=await policy();
  let trigger,cancelled=0,signal;
  const read=withInboxReadTimeout(s=>{
    signal=s;
    return new Promise((_,reject)=>s.addEventListener("abort",()=>reject(Error("aborted")),{once:true}));
  },{schedule:(fn,ms)=>{assert.equal(ms,15000);trigger=fn;return 1;},cancel:()=>{cancelled++;}});
  assert.equal(signal.aborted,false);
  trigger();await assert.rejects(read,/aborted/);assert.equal(cancelled,1);
  assert.equal(await withInboxReadTimeout(async()=>42,{schedule:()=>2,cancel:()=>{cancelled++;}}),42);
  assert.equal(cancelled,2);
});
test("failed read waits for outstanding siblings",async()=>{
  const {settleInboxReads}=await policy();
  let finish,settled=false;
  const pending=new Promise(resolve=>{finish=resolve;});
  const observed=settleInboxReads([Promise.reject(Error("failed summary")),pending])
    .catch(error=>{settled=true;assert.match(error.message,/failed summary/);});
  await Promise.resolve();await Promise.resolve();assert.equal(settled,false);
  finish("done");await observed;assert.equal(settled,true);
  assert.deepEqual(await settleInboxReads([Promise.resolve(1),Promise.resolve(2)]),[1,2]);
});
test("full-list single flight exposes final recovery result",async()=>{
  const {createSingleFlightInboxRefresh}=await policy();
  const refresh=createSingleFlightInboxRefresh();
  assert.equal(await refresh(async()=>false),false);
  let n=0;
  assert.equal(await refresh(async retry=>{if(++n===1){retry();return false;}return true;}),true);
});
