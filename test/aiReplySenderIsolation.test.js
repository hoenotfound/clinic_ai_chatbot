"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const cancellation = require("../src/services/aiReplyCancellationService");

test("unchanged legacy WhatsApp cancellation identity", () => {
  assert.equal(cancellation.keyForWhatsAppNumber("60123001234"), "whatsapp:60123001234");
  assert.equal(cancellation.keyForContact({ channel: "whatsapp", whatsapp_number: "60123001234" }),
    "whatsapp:60123001234");
});

test("same customer on two senders has isolated AI cancellation and Business App echoes", () => {
  const first = cancellation.keyForWhatsAppNumber("60123001234", "neutro");
  const second = cancellation.keyForWhatsAppNumber("+60 12 300 1234", "ariel");
  const beforeFirst = cancellation.snapshot(first);
  const beforeSecond = cancellation.snapshot(second);
  cancellation.cancel(first);
  assert.equal(cancellation.cancelledSince(first, beforeFirst), true);
  assert.equal(cancellation.cancelledSince(second, beforeSecond), false);
  cancellation.beginPendingEcho(first, "echo-1");
  assert.equal(cancellation.hasPendingEcho(second), false);
  cancellation.endPendingEcho(first, "echo-1");
  assert.equal(cancellation.keyForContact({
    channel: "whatsapp", whatsapp_number: "60123001234", whatsapp_sender_key: "ariel",
  }), second);
});

test("malformed sender keys cannot silently cancel a legacy customer", () => {
  assert.throws(() => cancellation.keyForWhatsAppNumber("60123001234", "bad sender"));
});

test("pending echo retry is restricted to the unresolved sender-specific turn",()=>{
 const key=cancellation.keyForWhatsAppNumber("60123001235","neutro");
 const other=cancellation.keyForWhatsAppNumber("60123001235","ariel");
 const token=cancellation.snapshot(key),otherToken=cancellation.snapshot(other);
 assert.equal(cancellation.pendingEchoNeedsRetry(key,token,913201),false);
 cancellation.beginPendingEcho(key,"unresolved");
 try{
  assert.equal(cancellation.pendingEchoNeedsRetry(key,token,913201),true);
  assert.equal(cancellation.pendingEchoNeedsRetry(other,otherToken,913201),false);
  cancellation.cancelInboundMessage(913202);
  assert.equal(cancellation.pendingEchoNeedsRetry(key,token,913202),false);
  cancellation.cancel(key);
  assert.equal(cancellation.pendingEchoNeedsRetry(key,token,913201),false);
 }finally{cancellation.endPendingEcho(key,"unresolved");}
});
