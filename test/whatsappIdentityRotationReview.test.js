"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { rotationCustomerReference, rotationReviewLines } =
  require("../src/services/whatsappIdentityRotationReview");
const identity = {
  accountId: "200000000000001", phoneNumberId: "100000000000001",
  previousUserId: "MY.OldPrivate123", newUserId: "MY.NewPrivate456",
};
const env = { WHATSAPP_APP_SECRET: "test-key", PUBLIC_BASE_URL: "https://portal.example.test/" };
const item = {
  fingerprint: "a".repeat(64),
  field: "bsuid_identity_rotation_old_identity_not_bound",
  customerReference: rotationCustomerReference(identity, env),
};

test("customer pseudonym is keyed, stable within a sender and not raw identity", () => {
  assert.match(item.customerReference, /^[a-f0-9]{16}$/);
  assert.equal(rotationCustomerReference({ ...identity, newUserId: "MY.Different" },env),
    item.customerReference);
  assert.notEqual(rotationCustomerReference({ ...identity, phoneNumberId: "100000000000002" },env),
    item.customerReference);
  assert.notEqual(rotationCustomerReference(identity,{ ...env, WHATSAPP_APP_SECRET: "other" }),
    item.customerReference);
  assert.equal(rotationCustomerReference(identity,{}),null);
});

test("unbound identity has audit and customer reference but no guessed conversation", () => {
  const message = rotationReviewLines(item,env).join("\n");
  assert.match(message,/Audit ref: aaaaaaaaaaaa/);
  assert.match(message,/Customer ref: [a-f0-9]{16}/);
  assert.match(message,/Previous identity is not uniquely bound/);
  assert.match(message,/No verified conversation link available/);
  assert.doesNotMatch(message,/https:|MY\.|test-key/);
});

test("different verified sender contacts have separate review-only links", () => {
  const message = rotationReviewLines({ ...item, reviewContacts: {previous: 17, replacement: 24} },env).join("\n");
  assert.match(message,/Inbox \(previous identity; review only\): https:\/\/portal.example.test\/inbox\?contact=17/);
  assert.match(message,/Inbox \(replacement identity; review only\): https:\/\/portal.example.test\/inbox\?contact=24/);
  assert.doesNotMatch(message,/MY\.|test-key/);
});

test("only replacement match is clearly labelled, same contact gets one link", () => {
  const only = rotationReviewLines({ ...item, reviewContacts: {replacement: 24} },env).join("\n");
  assert.match(only,/replacement identity; review only/);
  assert.doesNotMatch(only,/previous identity; review only/);
  const both = rotationReviewLines({ ...item, reviewContacts: {previous: 24,replacement: 24} },env).join("\n");
  assert.equal((both.match(/https:\/\//g)||[]).length,1);
  assert.match(both,/both identities; review only/);
});

test("cannot insert arbitrary URL, BSUID or malformed contact into alert", () => {
  for (const base of ["http://portal.example.test","https://user:pass@portal.example.test","https://portal.example.test/?secret=1",""]) {
    const message = rotationReviewLines({ ...item, reviewContacts: {previous: 24} },
      { ...env, PUBLIC_BASE_URL: base }).join("\n");
    assert.match(message,/No verified conversation link available/);
    assert.doesNotMatch(message,/https?:\/\//);
  }
  const invalid = rotationReviewLines({ ...item, customerReference: "MY.Private", reviewContacts: {
    previous: "https://evil.example", replacement: -1 } },env).join("\n");
  assert.doesNotMatch(invalid,/MY\.Private|evil\.example/);
  assert.match(invalid,/Customer ref unavailable; use audit ref/);
});


test("sender label uses the exact verified account and business-number pair", () => {
  const senderEnv = {...env, WHATSAPP_WABA_ID:"200000000000001",
    WHATSAPP_PHONE_NUMBER_ID:"100000000000001",
    WHATSAPP_SECONDARY_WABA_ID:"200000000000002",
    WHATSAPP_SECONDARY_PHONE_NUMBER_ID:"100000000000002"};
  assert.match(rotationReviewLines({...item,accountId:"200000000000001",phoneNumberId:"100000000000001"},senderEnv).join("\n"),/Sender: Primary WhatsApp/);
  assert.match(rotationReviewLines({...item,accountId:"200000000000002",phoneNumberId:"100000000000002"},senderEnv).join("\n"),/Sender: Secondary WhatsApp/);
  assert.match(rotationReviewLines({...item,accountId:"200000000000001",phoneNumberId:"100000000000002"},senderEnv).join("\n"),/Sender: Registered WhatsApp sender/);
});
