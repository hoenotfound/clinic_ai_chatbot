"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {resolveContextualPriceDiscussion,validateContextualPriceDiscussion}=require("../src/utils/contextualPriceDiscussion");
const {parseAiReplyResult}=require("../src/utils/aiReplyResult");

const now=Date.parse("2026-12-31T08:00:00Z");
const treatment="脉冲波调理";
const caption="【脉冲波调理】\n首次体验只需 RM388❗\n全身护理。\n请问你平日还是周末比较方便呢？";
const promotion={name:"脉冲波调理 First Trial",linkedService:treatment,pricing:{offer:388,normal:688,currency:"MYR"},
  caption,imageUrl:"https://example.invalid/pulse.png",sendOnPriceQuery:true,packages:[]};
const config={businessType:"tcm_clinic",businessName:"Neutro Sense TCM Centre",aiPricingIntentMode:"enabled",aiReplyAuthorityMode:"observe",
 services:[{name:treatment,priceRange:"Normal price RM688 per session; promotional amount from active promotions"},{name:"9D 逆龄抗衰"}],
 serviceAliases:[{alias:"Pulse Wave",officialService:treatment}],promotions:[promotion]};
function input(customerText="那么高啊",extra={}){
 const history=[
  {role:"user",content:"脉冲波多少钱？",pricingCreatedAtMs:now-120000},
  {role:"assistant",content:caption,pricingCreatedAtMs:now-60000,pricingDeliveredBotMessage:true,verifiedOutboundImageUrl:promotion.imageUrl},
  {role:"user",content:customerText,pricingCreatedAtMs:now}];
 const parsed={structured:true,outcome:"normal",priceDiscussion:true,details:{treatment}};
 return {config,history,customerText,parsed,now,...extra};
}
const drafts=[
 ["那么高啊","明白你会觉得贵哦。我们的中医师会针对你的需求安排护理。原价 RM688，首次体验 RM388。"],
 ["That's rather expensive","I understand your budget concern. Our TCM practitioner tailors the care. Normal price RM688, first trial RM388."],
 ["Mahal juga ya","Saya faham kebimbangan anda. Penjagaan mengikut keperluan anda. Harga asal RM688, percubaan pertama RM388."]
];
test("semantic objections in three languages preserve verified model wording, without a price/media action",()=>{
 for(const [text,draft] of drafts){
  const proof=resolveContextualPriceDiscussion(input(text));
  assert.ok(proof,text);
  assert.equal(proof.offer,388);
  assert.equal(proof.normal,688);
  assert.equal(validateContextualPriceDiscussion(draft,proof,config),true,draft);
 }
});
test("unrequested monetary amount and explicit new price enquiry cannot acquire discussion authority",()=>{
 for(const patch of [{parsed:{structured:true,outcome:"normal",details:{treatment}}},{parsed:{structured:true,outcome:"normal",priceDiscussion:true,priceQuery:true,details:{treatment}}},{parsed:{structured:true,outcome:"normal",priceDiscussion:true,packageQuery:true,details:{treatment}}}]){
  assert.equal(resolveContextualPriceDiscussion(input("那么高啊",patch)),null);
 }
 for(const q of ["多少钱？","How much?","Berapa harga?","我怀孕可以做吗？","I have severe pain","Saya mahu bercakap dengan staff","No promotions please","不需要优惠"]){
  assert.equal(resolveContextualPriceDiscussion(input(q)),null,q);
 }
});
test("clinical reviews, booking, unresolved staff intent, undelivered/old/other-topic quote cannot be bypassed",()=>{
 for(const patch of [{outcome:"review_required",reviewRequired:true},{outcome:"needs_human",flagged:true},{outcome:"booking_ready",bookingReady:true},{details:{treatment,appointmentScheduling:true}},{details:{treatment,salesFollowUpIntent:"declined"}},{details:{treatment:"9D 逆龄抗衰"}}]){
  const a=input();a.parsed={...a.parsed,...patch};
  assert.equal(resolveContextualPriceDiscussion(a),null);
 }
 for(const change of [{pricingDeliveredBotMessage:false},{pricingCreatedAtMs:now-4*3600000},{verifiedOutboundImageUrl:"https://example.invalid/other.png"},{content:"首次体验 RM999"}]){
  const a=input();Object.assign(a.history[1],change);
  assert.equal(resolveContextualPriceDiscussion(a),null);
 }
 const a=input();a.history.unshift({role:"user",content:"我怀孕了",pricingCreatedAtMs:now-180000});
 assert.equal(resolveContextualPriceDiscussion(a),null);
});
test("expired, changed, ambiguous or voucher offers fail closed; regular amount must come from service facts",()=>{
 for(const promotions of [[{...promotion,validUntil:"2026-12-30"}],[{...promotion,pricing:{...promotion.pricing,offer:399}}],[promotion,{...promotion,name:"Other"}],[{...promotion,packages:[{name:"A",caption,pricing:promotion.pricing}]}]]){
  const a=input();a.config={...config,promotions};
  assert.equal(resolveContextualPriceDiscussion(a),null);
 }
 const a=input();a.config={...config,services:[{name:treatment,priceRange:"Not confirmed"}]};
 const proof=resolveContextualPriceDiscussion(a);
 assert.ok(proof);assert.equal(proof.normal,null);
 assert.equal(validateContextualPriceDiscussion(drafts[0][1],proof,a.config),false);
});
test("reject fabricated monetary terms, another treatment, unsupported clinical claims and media promises",()=>{
 const proof=resolveContextualPriceDiscussion(input());assert.ok(proof);
 for(const draft of ["首次体验 RM299。","原价 RM388，首次体验 RM688。","首次体验 RM388，优惠券 RM100。","首次体验 RM388，再打9折。","首次体验 RM388，保证有效。","首次体验 RM388，我会发优惠图给你。","9D 逆龄抗衰首次体验 RM388。","First trial RM388-400.","First trial RM388, free full treatment.","First trial RM388 for 5 sessions.","First trial, subsequent charge RM388."]){
  assert.equal(validateContextualPriceDiscussion(draft,proof,config),false,draft);
 }
});
test("structured parser preserves optional semantic flag, never requires it from legacy providers",()=>{
 const parsed=parseAiReplyResult(JSON.stringify({reply:"Hello",outcome:"normal",priceDiscussion:true}));
 assert.equal(parsed.priceDiscussion,true);
 assert.equal(parseAiReplyResult(JSON.stringify({reply:"Hello",outcome:"normal"})).priceDiscussion,undefined);
});
test("compact proposal keeps exact reviewed configuration fingerprint and objection safety",()=>{
 const p=require("../scripts/config-proposals/neutro-prompt-consolidation-20261231.json");
 assert.match(p.replacement.closingPlaybook,/AI-LED SALES & OBJECTION HANDLING/);
 assert.match(p.replacement.closingPlaybook,/Clinical safety and missing facts still take priority/);
 assert.match(p.replacement.sop,/not authorize resending the promotional image/i);
 assert.match(p.replacement.messagingStyle,/SALES REPLY TONE/);
 assert.equal(Object.keys(p.expectedMd5).length,3);
});
