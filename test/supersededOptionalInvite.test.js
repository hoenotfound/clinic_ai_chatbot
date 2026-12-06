"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {optionalInviteParts,supersededOptionalInvite}=require("../src/utils/appointmentInviteContinuity");
const prompt={role:"assistant",content:"Pulse Wave is a whole-body care session. Are there particular areas you'd like to pay extra attention to?",pricingDeliveredBotMessage:true};
const customerText="All";
const history=[prompt,{role:"assistant",content:"[Verified STAFF message] Yes for full body",pricingStaffAuthored:true,pricingVerifiedStaffText:true},{role:"user",content:customerText}];
test("a later explicit price question removes only the optional appointment invitation",()=>{
 const reply="Got it! Our practitioner will cover the full body and tailor the focus across your areas during the session 😊 Would you like to check out a day to come in for a consultation and experience?";
 const parts=optionalInviteParts({reply,customerText,history});
 assert.ok(parts);
 assert.equal(supersededOptionalInvite({parts,newerText:"Whats the price again"})?.reply,"Got it! Our practitioner will cover the full body and tailor the focus across your areas during the session 😊");
 assert.equal(supersededOptionalInvite({parts,newerText:"Price"})?.reply,parts.prefix);
 assert.equal(supersededOptionalInvite({parts,newerText:"How long?"}),null);
 for(const prefix of ["Useful explanation.","Got it! Our practitioner will cover the full body 😊","Useful explanation!\nAnother useful fact."]){
   for(const separator of [" ","\n"]){
     const parts=optionalInviteParts({reply:prefix+separator+"Would weekdays or weekends be more convenient for you?",customerText,history});
     assert.equal(supersededOptionalInvite({parts,newerText:"Price"})?.reply,prefix);
   }
 }
 const pure=optionalInviteParts({reply:"Would weekdays or weekends be more convenient for you?",customerText,history});
 assert.ok(pure);assert.equal(supersededOptionalInvite({parts:pure,newerText:"Price"})?.reply,"");
});
test("do not suppress prior substantive questions, actual appointment replies or unverified scope prompts",()=>{
 for(const reply of ["Your appointment is confirmed.","What is your preferred date for your booked appointment?","How many areas would you like to focus on?","Would you like to book for RM388?"]){
   assert.equal(optionalInviteParts({reply,customerText,history}),null,reply);
 }
 assert.equal(optionalInviteParts({reply:"Would weekdays or weekends be more convenient for you?",customerText:"How does it work?",history:[prompt,{role:"user",content:"How does it work?"}]}),null);
 assert.equal(optionalInviteParts({reply:"Would weekdays or weekends be more convenient for you?",customerText,history:[{...prompt,pricingDeliveredBotMessage:false},{role:"user",content:customerText}]}),null);
});
test("newer customer lookup does not treat unknown media or edits as plain text",async()=>{
 const {getNewerCustomerText}=require("../src/db/messagesRepo");
 const run=row=>getNewerCustomerText(1,2,async(sql,params)=>{assert.deepEqual(params,[1,2]);assert.match(sql,/ORDER BY m.created_at DESC,m.id DESC LIMIT 1/);return {rows:row?[row]:[]};});
 assert.equal(await run({content:"Price"}),"Price");
 assert.equal(await run({content:"Price",media_mime_type:"image/jpeg"}),null);
 assert.equal(await run({content:"Price",whatsapp_customer_mutation:"revoke"}),null);
 assert.equal(await run({content:"Price",is_forwarded:true}),null);
 assert.equal(await run(null),null);
});
