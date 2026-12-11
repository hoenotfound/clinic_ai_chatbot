const test=require('node:test');
const assert=require('node:assert/strict');
const {pool}=require('../src/db/db');
const contacts=require('../src/db/contactsRepo');
test('combined automatic-media read fetches fresh review evidence and retains sender verification',async t=>{
 const old=process.env.WHATSAPP_MULTI_NUMBER_READ_ENABLED;
 process.env.WHATSAPP_MULTI_NUMBER_READ_ENABLED='true';
 t.after(()=>old===undefined?delete process.env.WHATSAPP_MULTI_NUMBER_READ_ENABLED:process.env.WHATSAPP_MULTI_NUMBER_READ_ENABLED=old);
 let calls=0,allowed=true;
 const database={query:async(sql,args)=>{
   calls++;assert.match(sql,/ai_review_items/);assert.match(sql,/r.category <> 'information'/);
   assert.match(sql,/whatsapp_sender_conversations/);assert.deepEqual(args,[21]);
   return {rows:[{id:21,mode:'ai',whatsapp_sender_key:'neutro_secondary',automatic_media_review_allowed:allowed}]};
 }};
 assert.equal((await contacts.getContactForAutomaticMedia(21,{database})).automatic_media_review_allowed,true);
 allowed=false;
 assert.equal((await contacts.getContactForAutomaticMedia(21,{database})).automatic_media_review_allowed,false);
 assert.equal(calls,2,'one read per check; no reuse after state changes');
 await assert.rejects(contacts.getContactForAutomaticMedia(21,{database:{query:async()=>{throw Error('unavailable');}}}));
});
test('scoped discovery binds contact IDs in every candidate and next-due query',async t=>{
 const original=pool.query;t.after(()=>pool.query=original);
 const seen=[];pool.query=async(sql,args)=>{seen.push({sql,args});return {rows:[]};};
 const follow=require('../src/db/followUpRepo');
 const pricing=require('../src/db/pricingReminderRepo');
 const consent=require('../src/db/whatsappConsentPromptRepo');
 const standalone=require('../src/db/standalonePricingReminderRepo');
 const options={contactIds:[21,22],delayMinutes:[120],activatedAt:'2026-01-01T00:00:00Z',triggerMode:'all',senderKeys:['neutro_secondary']};
 await follow.findCandidates(options);await follow.getNextCandidateDueAt(options);
 await pricing.listEligible(options);await consent.listCandidates(options);
 await consent.nextDeferredRetryAt(options);await standalone.listCandidates(options);
 assert.equal(seen.length,6);
 for(const {sql,args} of seen){
   assert.deepEqual(args.at(-1),[21,22]);
   assert.match(sql,new RegExp('(?:contact_id|c.id) = ANY\\(\\$'+args.length+'::int\\[\\]\\)'));
 }
});

test('standalone pricing narrows the latest inbound seed before sorting without changing the global scan',()=>{
 const {buildEligibleSql}=require('../src/db/standalonePricingReminderRepo');
 const scoped=buildEligibleSql([21,22]);
 const seed=scoped.slice(0,scoped.indexOf('SELECT c.id AS contact_id'));
 assert.match(seed,/m\.contact_id = ANY\(\$3::int\[\]\)/);
 assert.ok(seed.indexOf('m.contact_id = ANY')<seed.indexOf('ORDER BY m.contact_id'));
 assert.match(scoped,/c\.id = ANY\(\$3::int\[\]\)/);
 assert.doesNotMatch(buildEligibleSql(),/ANY\(\$3::int\[\]\)/);
});
