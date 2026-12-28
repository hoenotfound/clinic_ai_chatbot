"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

test("only positive safe integer Inbox contact IDs survive authentication", async () => {
  const {parseInboxContactId, inboxLoginState, inboxLoginDestination} =
    await import("../portal-frontend/src/utils/inboxDeepLink.js");
  assert.equal(parseInboxContactId("402"),402);
  for (const input of [null,"","0","-1","1.2","9007199254740992","https://evil.example","//evil.example"]) {
    assert.equal(parseInboxContactId(input),null);
  }
  assert.deepEqual(inboxLoginState({pathname:"/inbox",search:"?contact=402"}),{inboxContact:"402"});
  assert.equal(inboxLoginDestination({inboxContact:"402"}),"/inbox?contact=402");
  assert.equal(inboxLoginDestination({inboxContact:"//evil.example"}),"/inbox?contact=invalid");
  assert.equal(inboxLoginDestination(inboxLoginState({pathname:"/inbox",search:"?contact="})),"/inbox?contact=invalid");
  assert.equal(inboxLoginState({pathname:"/settings",search:"?contact=402"}),undefined);
  assert.equal(inboxLoginDestination({returnTo:"https://evil.example"}),"/");
});
