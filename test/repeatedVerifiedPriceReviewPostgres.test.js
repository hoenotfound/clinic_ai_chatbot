"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {Client}=require("pg");
if(process.env.TEST_DATABASE_URL&&!process.env.DATABASE_URL)process.env.DATABASE_URL=process.env.TEST_DATABASE_URL;
const {pool}=require("../src/db/db");
const contacts=require("../src/db/contactsRepo");

test("Postgres resolves only the sole exact previously held question after accepted verified reply",{
  skip:!process.env.TEST_DATABASE_URL,
},async()=>{
  const client=new Client({connectionString:process.env.TEST_DATABASE_URL,ssl:false});
  const schema=`repeat_price_review_${process.pid}_${Date.now()}`;
  const oldQuery=pool.query;
  await client.connect();
  try{
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    await client.query(`
      CREATE TABLE contacts(id integer primary key,mode text default 'ai',takeover_by text,
        needs_attention boolean default false,attention_reason text,delivery_attention_message_id integer,
        delivery_attention_dismissed_at timestamptz,updated_at timestamptz default now());
      CREATE TABLE messages(id integer primary key,contact_id integer references contacts(id),
        role text,content text,delivery_status text,sent_by_username text,
        is_automated_follow_up boolean default false,whatsapp_message_id text,
        whatsapp_template jsonb,pricing_reminder_anchor_id integer,automated_follow_up_for_message_id integer,
        automated_follow_up_parent_message_id integer,media_key text,media_url text,media_base64 text,media_mime_type text,
        whatsapp_customer_mutation text,created_at timestamptz not null default now());
      CREATE TABLE scheduled_messages(message_id integer);
      CREATE TABLE ai_review_items(id integer primary key,contact_id integer references contacts(id),
        inbound_message_id integer references messages(id),category text,summary text,status text,created_at timestamptz default now(),resolved_at timestamptz);
      CREATE TABLE pricing_decision_audit(contact_id integer,inbound_message_id integer,approved boolean,treatment text,reply_status text,media_reason text);
    `);
    pool.query=(...args)=>client.query(...args);
    const q="骨盆调理多少钱？营业时间是几点？",reply="Verified price and hours";
    const args={contactId:1,inboundId:20,outboundId:21,treatment:"骨盆调理",customerText:q,reply};
    async function seed(){
      await client.query("TRUNCATE ai_review_items,pricing_decision_audit,scheduled_messages,messages,contacts");
      await client.query("INSERT INTO contacts(id) VALUES (1),(2)");
      await client.query(`INSERT INTO messages(id,contact_id,role,content,whatsapp_customer_mutation,created_at,whatsapp_message_id,delivery_status) VALUES
        (10,1,'user','[deleted]','revoke',now()-interval '1 hour',null,null),
        (20,1,'user',$1,null,now()-interval '10 seconds',null,null),
        (21,1,'assistant',$2,null,now(),'provider-id','sent')`,[q,reply]);
      await client.query("INSERT INTO ai_review_items(id,contact_id,inbound_message_id,category,summary,status) VALUES (450,1,10,'information',$1,'pending')",[q]);
      await client.query("INSERT INTO pricing_decision_audit VALUES (1,10,true,$1,'held_before_send','final_non_model_wording_held')",[args.treatment]);
    }
    async function status(){return (await client.query("SELECT status FROM ai_review_items WHERE id=450")).rows[0].status;}
    for(const flag of [false,true]){
      await seed();
      if(flag)await client.query("UPDATE contacts SET needs_attention=true,attention_reason=$1 WHERE id=1",["AI review requested: [#10] "+q]);
      const resolved=await contacts.resolveRepeatedVerifiedPriceReview(args);
      assert.equal(resolved?.needs_attention,false);
      assert.equal(resolved?.attention_reason,null);
      assert.equal(await status(),"resolved");
      assert.equal(await contacts.resolveRepeatedVerifiedPriceReview(args),null,"idempotent");
    }
    await seed();
    await client.query("UPDATE messages SET content=$1,whatsapp_customer_mutation=NULL WHERE id=10",[q]);
    assert.ok(await contacts.resolveRepeatedVerifiedPriceReview(args),"unchanged original exact question");
    const blocks=[
      ["clinical","UPDATE ai_review_items SET category='clinical'"],
      ["different summary","UPDATE ai_review_items SET summary='Parking?'"],
      ["different service","UPDATE pricing_decision_audit SET treatment='3D'"],
      ["unapproved","UPDATE pricing_decision_audit SET approved=false"],
      ["different failure reason","UPDATE pricing_decision_audit SET media_reason='staff_review_information'"],
      ["old edited","UPDATE messages SET whatsapp_customer_mutation='edit' WHERE id=10"],
      ["new revoked","UPDATE messages SET whatsapp_customer_mutation='revoke' WHERE id=20"],
      ["not accepted","UPDATE messages SET delivery_status='failed' WHERE id=21"],
      ["no provider ID","UPDATE messages SET whatsapp_message_id=NULL WHERE id=21"],
      ["different outgoing body","UPDATE messages SET content='not the verified reply' WHERE id=21"],
      ["other sender/contact","UPDATE messages SET contact_id=2 WHERE id=21"],
      ["staff reply","UPDATE messages SET sent_by_username='staff' WHERE id=21"],
      ["scheduled","INSERT INTO scheduled_messages VALUES (21)"],
      ["media","UPDATE messages SET media_url='photo' WHERE id=21"],
      ["takeover","UPDATE contacts SET mode='human',takeover_by='staff' WHERE id=1"],
      ["unrelated attention","UPDATE contacts SET needs_attention=true,attention_reason='Booking ready' WHERE id=1"],
      ["delivery anchor","UPDATE contacts SET delivery_attention_message_id=21 WHERE id=1"],
      ["new message","INSERT INTO messages(id,contact_id,role,content,created_at) VALUES (22,1,'user','other question',now()+interval '1 minute')"],
      ["new pending clinical","INSERT INTO ai_review_items(id,contact_id,inbound_message_id,category,summary,status) VALUES (451,1,20,'clinical','other question','pending')"],
      ["older than limit","UPDATE messages SET created_at=now()-interval '8 days' WHERE id=10"],
    ];
    for(const [label,change] of blocks){
      await seed();
      await client.query(change);
      assert.equal(await contacts.resolveRepeatedVerifiedPriceReview(args),null,label);
      assert.equal(await status(),"pending",label);
    }
  }finally{
    pool.query=oldQuery;
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  }
});
