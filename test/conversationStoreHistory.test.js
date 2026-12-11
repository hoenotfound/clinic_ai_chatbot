const test = require("node:test");
const assert = require("node:assert/strict");

const messagesRepo = require("../src/db/messagesRepo");
const conversationStore = require("../src/utils/conversationStore");

test("AI history can be bounded to the final message in the current debounce burst", async (t) => {
  const originalPage = messagesRepo.getMessagePageForContact;
  const originalRecent = messagesRepo.getMessagesForContact;
  const originalMedia = messagesRepo.getMessageMediaForContact;
  t.after(() => {
    messagesRepo.getMessagePageForContact = originalPage;
    messagesRepo.getMessagesForContact = originalRecent;
    messagesRepo.getMessageMediaForContact = originalMedia;
  });

  let pageOptions = null;
  messagesRepo.getMessagePageForContact = async (contactId, options) => {
    assert.equal(contactId, 42);
    pageOptions = options;
    return {
      rows: [
        { id: 98, role: "user", content: "hi", has_media_attachment: false },
        { id: 99, role: "assistant", content: "failed send", delivery_status: "failed", has_media_attachment: false },
        { id: 100, role: "user", content: "how much hifu", has_media_attachment: false },
      ],
      hasMore: false,
    };
  };
  messagesRepo.getMessagesForContact = async () => {
    throw new Error("unbounded history path should not be used");
  };
  messagesRepo.getMessageMediaForContact = async () => null;

  const history = await conversationStore.getHistoryForContact(42, {
    throughMessageId: 100,
  });

  assert.deepEqual(pageOptions, {
    limit: 20,
    beforeId: 101,
    includeMedia: false,
  });
  assert.deepEqual(history, [
    { role: "user", content: "hi" },
    { role: "user", content: "how much hifu" },
  ]);
});
test("AI excludes cancelled and pending-unsent pricing messages from both history modes", async (t) => {
  const originalPage = messagesRepo.getMessagePageForContact;
  const originalRecent = messagesRepo.getMessagesForContact;
  t.after(() => {
    messagesRepo.getMessagePageForContact = originalPage;
    messagesRepo.getMessagesForContact = originalRecent;
  });
  const rows = [
    { id: 1, role: "user", content: "How much?", has_media_attachment: false },
    { id: 2, role: "assistant", content: "Unsеnt RM388 graphic", pricing_reminder_anchor_id: 44, delivery_status: null },
    { id: 3, role: "assistant", content: "Cancelled RM388 graphic", pricing_reminder_anchor_id: 44, delivery_status: "cancelled" },
    { id: 4, role: "assistant", content: "Failed", delivery_status: "failed" },
    { id: 5, role: "assistant", content: "Unknown", delivery_status: "unknown" },
    { id: 6, role: "assistant", content: "Follow-up 3 testimonial", delivery_status: "delivered" },
    { id: 7, role: "assistant", content: "Actual price sent", pricing_reminder_anchor_id: 44, delivery_status: "sent" },
    { id: 8, role: "assistant", content: "Queued RM388", pricing_reminder_anchor_id: 44, delivery_status: "queued" },
    { id: 9, role: "assistant", content: "Pending but unsent", pricing_reminder_anchor_id: 44, delivery_status: "pending" },
    { id: 10, role: "assistant", content: "Accepted price", pricing_reminder_anchor_id: 44, delivery_status: "pending", whatsapp_message_id:"wamid.accepted" },
  ];
  messagesRepo.getMessagePageForContact = async () => ({ rows, hasMore: false });
  messagesRepo.getMessagesForContact = async () => rows;
  const expected = [
    { role:"user", content:"How much?" },
    { role:"assistant", content:"Follow-up 3 testimonial" },
    { role:"assistant", content:"Actual price sent" },
    { role:"assistant", content:"Accepted price" },
  ];
  assert.deepEqual(await conversationStore.getHistoryForContact(42,{throughMessageId:10}),expected);
  assert.deepEqual(await conversationStore.getHistoryForContact(42),expected);
});

test("AI history SQL excludes unsent pricing claims before loading the 20-message window", async(t)=>{
  const {pool}=require("../src/db/db");
  const original=pool.query;
  t.after(()=>{pool.query=original});
  let sql="";
  pool.query=async (query)=>{sql=query;return {rows:[]}};
  const messages=await messagesRepo.getMessagesForContact(42,20,false);
  assert.deepEqual(messages,[]);
  assert.match(sql,/NOT IN \('failed', 'unknown', 'cancelled'\)/);
  assert.match(sql,/pricing_reminder_anchor_id IS NOT NULL/);
  assert.match(sql,/delivery_status IS NULL OR delivery_status = 'cancelled' OR delivery_status = 'queued'/);
  assert.match(sql,/delivery_status = 'pending' AND whatsapp_message_id IS NULL/);
});


test("pricing-only history reads up to 100 rows without changing the 20-turn model prompt", async (t) => {
  const original=messagesRepo.getMessagePageForContact;
  t.after(()=>{messagesRepo.getMessagePageForContact=original;});
  const stamp=new Date(Date.now()-60_000).toISOString();
  const rows=Array.from({length:27},(_,index)=>({
    id:index+1,role:index===0||index===26?"user":"assistant",
    content:index===0?"想了解骨盆调理":index===26?"多少钱？":"骨盆调理护理说明",
    created_at:new Date(Date.now()-(27-index)*30_000).toISOString(),
    sent_by_username:index===8?"WhatsApp Business App":null,
    is_automated_follow_up:false,
  }));
  let requestedLimit=0;
  messagesRepo.getMessagePageForContact=async(_contactId,options)=>{
    requestedLimit=options.limit;
    return {rows: options.limit===20?rows.slice(-20):rows,hasMore:false};
  };
  const ordinary=await conversationStore.getHistoryForContact(18,{throughMessageId:27});
  assert.equal(requestedLimit,20);
  assert.equal(ordinary.length,20);
  const pricing=await conversationStore.getPricingHistoryForContact(18,{throughMessageId:27});
  assert.equal(requestedLimit,100);
  assert.equal(pricing.length,27);
  assert.equal(pricing[0].content,"想了解骨盆调理");
  assert.equal(pricing[8].pricingStaffAuthored,true);
  assert.match(pricing[8].content,/^\[Verified STAFF message\]/u);
  assert.equal(Object.keys(pricing[8]).includes("pricingStaffAuthored"),false);
  assert.equal(pricing.at(-1).contextMessageId,27);
});

test("pricing history fails closed on a truncated seven-day window or mutated staff row", async (t) => {
  const original=messagesRepo.getMessagePageForContact;
  t.after(()=>{messagesRepo.getMessagePageForContact=original;});
  const nowIso=new Date().toISOString();
  const fresh=[
    {id:9,role:"user",content:"骨盆调理",created_at:nowIso},
    {id:10,role:"assistant",content:"骨盆调理护理说明",created_at:nowIso},
    {id:11,role:"user",content:"价钱",created_at:nowIso},
  ];
  messagesRepo.getMessagePageForContact=async()=>({rows:fresh,hasMore:true});
  assert.equal(await conversationStore.getPricingHistoryForContact(11,{throughMessageId:11}),null,
    "cannot infer that the earlier staff/topic messages were absent");
  messagesRepo.getMessagePageForContact=async()=>({
    rows:[fresh[0],{...fresh[1],whatsapp_customer_mutation:"edit"},fresh[2]],
    hasMore:false,
  });
  assert.equal(await conversationStore.getPricingHistoryForContact(11,{throughMessageId:11}),null);
  messagesRepo.getMessagePageForContact=async()=>({
    rows:[fresh[0],{...fresh[1],delivery_status:"failed"},fresh[2]],
    hasMore:false,
  });
  assert.equal(await conversationStore.getPricingHistoryForContact(11,{throughMessageId:11}),null);
  messagesRepo.getMessagePageForContact=async()=>({rows:fresh.slice(0,2),hasMore:false});
  assert.equal(await conversationStore.getPricingHistoryForContact(11,{throughMessageId:11}),null);
});

test("seven-day cut-off allows older historical pages without inheriting old staff", async (t) => {
  const original=messagesRepo.getMessagePageForContact;
  t.after(()=>{messagesRepo.getMessagePageForContact=original;});
  const old=new Date(Date.now()-9*24*60*60*1000).toISOString();
  const fresh=new Date(Date.now()-1000).toISOString();
  messagesRepo.getMessagePageForContact=async()=>({
    rows:[
      {id:1,role:"assistant",content:"staff replied",sent_by_username:"admin",created_at:old},
      {id:2,role:"user",content:"骨盆调理",created_at:fresh},
      {id:3,role:"assistant",content:"骨盆调理护理说明",created_at:fresh},
      {id:4,role:"user",content:"价钱",created_at:fresh},
    ],hasMore:true,
  });
  const history=await conversationStore.getPricingHistoryForContact(12,{throughMessageId:4});
  assert.equal(history.length,3);
  assert.equal(history[0].content,"骨盆调理");
});

test("AI history preserves same-thread quoted message metadata without changing customer text or querying again",async t=>{
 const original=messagesRepo.getMessagePageForContact;
 t.after(()=>{messagesRepo.getMessagePageForContact=original;});
 let calls=0;
 const rows=[
  {id:1,role:"user",content:"脸型、下巴",whatsapp_message_id:"wamid.target"},
  {id:2,role:"assistant",content:"Which treatment?",whatsapp_message_id:"wamid.failed",delivery_status:"failed"},
  {id:3,role:"user",content:"这个",reply_to_provider_message_id:"wamid.target"},
 ];
 messagesRepo.getMessagePageForContact=async()=>{calls++;return {rows,hasMore:false}};
 const history=await conversationStore.getHistoryForContact(42,{throughMessageId:3});
 assert.equal(calls,1);
 assert.equal(history.at(-1).content,"这个");
 assert.deepEqual(history.at(-1).verifiedQuotedMessage,{id:1,role:"user",content:"脸型、下巴"});
 assert.equal(JSON.stringify(history).includes("verifiedQuotedMessage"),false);
 const context=require("../src/utils/conversationPromptContext").buildConversationPromptContext(history);
 assert.equal(context.verifiedQuotedMessage.content,"脸型、下巴");
 const prompt=require("../src/utils/systemPrompt").buildSystemPrompt({conversationContext:context});
 assert.match(prompt,/VERIFIED WHATSAPP REPLY REFERENCE/u);
 assert.match(prompt,/脸型、下巴/u);
 rows[2].reply_to_provider_message_id="wamid.failed";
 assert.equal((await conversationStore.getHistoryForContact(42,{throughMessageId:3})).at(-1).verifiedQuotedMessage,undefined);
 rows[2].reply_to_provider_message_id="wamid.target";
 rows[0].whatsapp_customer_mutation="revoke";
 assert.equal((await conversationStore.getHistoryForContact(42,{throughMessageId:3})).at(-1).verifiedQuotedMessage,undefined);
});


test("only current promotion lookups retain the bounded 30-day history",async t=>{
 const original=messagesRepo.getMessagePageForContact;
 t.after(()=>{messagesRepo.getMessagePageForContact=original;});
 const old=new Date(Date.now()-17*86400000).toISOString(),fresh=new Date(Date.now()-1000).toISOString();
 const rows=[{id:1,role:"user",content:"9D",created_at:old},{id:2,role:"assistant",content:"9D 护理",created_at:old,delivery_status:"read"},{id:3,role:"user",content:"这个月有什么优惠",created_at:fresh}];
 let count=0,truncated=false;
 messagesRepo.getMessagePageForContact=async(id,opts)=>{count++;assert.equal(opts.limit,100);assert.equal(opts.beforeId,4);assert.equal(opts.includeMedia,false);return {rows,hasMore:truncated};};
 assert.equal((await conversationStore.getPricingHistoryForContact(11,{throughMessageId:3})).length,1);
 const extended=await conversationStore.getPricingHistoryForContact(11,{throughMessageId:3,currentPromotionEnquiry:true});
 assert.equal(extended.length,3);assert.equal(extended[1].pricingDeliveredBotMessage,true);
 assert.equal(count,2);
 truncated=true;
 assert.equal(await conversationStore.getPricingHistoryForContact(11,{throughMessageId:3,currentPromotionEnquiry:true}),null);
 const before=count;
 const split=await conversationStore.getPricingHistoryForContact(11,{throughMessageId:3,currentPromotionEnquiry:true,includeOrdinaryHistory:true});
 assert.equal(count,before+1);
 assert.equal(split.currentPromotionHistory,null);
 assert.equal(split.ordinaryHistory.length,1);
 truncated=false;
 const complete=await conversationStore.getPricingHistoryForContact(11,{throughMessageId:3,currentPromotionEnquiry:true,includeOrdinaryHistory:true});
 assert.equal(complete.ordinaryHistory.length,1);
 assert.equal(complete.currentPromotionHistory.length,3);
 rows[0].whatsapp_customer_mutation="revoke";
 const mutated=await conversationStore.getPricingHistoryForContact(11,{throughMessageId:3,currentPromotionEnquiry:true,includeOrdinaryHistory:true});
 assert.equal(mutated.currentPromotionHistory,null);
 assert.equal(mutated.ordinaryHistory.length,1);
});

test("pricing-only history excludes unsent queued and pending price claims without losing customer context",async t=>{
  const stamp=new Date().toISOString();
  t.mock.method(messagesRepo,"getMessagePageForContact",async()=>({hasMore:false,rows:[
    {id:1,role:"user",content:"骨盆调理",created_at:stamp},
    {id:2,role:"assistant",content:"RM388",created_at:stamp,pricing_reminder_anchor_id:1,delivery_status:"queued"},
    {id:3,role:"assistant",content:"RM268",created_at:stamp,pricing_reminder_anchor_id:1,delivery_status:"pending"},
    {id:4,role:"assistant",content:"Assessment first",created_at:stamp,delivery_status:"delivered"},
    {id:5,role:"user",content:"多少钱",created_at:stamp}
  ]}));
  const history=await conversationStore.getPricingHistoryForContact(1,{throughMessageId:5});
  assert.deepEqual(history.map(x=>x.content),["骨盆调理","Assessment first","多少钱"]);
});
