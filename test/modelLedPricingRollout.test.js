"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {resolveAiPricingDecision,resolveModelLedPricingDecision,shouldApplyModelLedPricing,shouldBlockRejectedModelPricing,hasConflictingStaffPrice,staleCommercialIntent,hasCustomerRequestedPriceReply}=require("../src/utils/aiPricingIntentDecision");
const {resolveApprovedPricingAssessment}=require("../src/utils/approvedPricingDecision");
const {ensureVerifiedPriceReply}=require("../src/utils/verifiedPriceReply");
const {resolvePricePromotionForReply}=require("../src/utils/pricePromotionTrigger");

const now=Date.now();
const services=[{name:"3D 小颜术"},{name:"9D 逆龄抗衰"},{name:"骨盆调理"}];
const serviceAliases=[{alias:"3D",officialService:"3D 小颜术"},{alias:"9D",officialService:"9D 逆龄抗衰"},{alias:"Pelvic Care",officialService:"骨盆调理"},{alias:"骨盆调整",officialService:"骨盆调理"}];
const promo=(name,price)=>({name:name+" First Trial",linkedService:name,sendOnPriceQuery:true,validFrom:"2000-01-01",validUntil:"2999-12-31",imageUrl:"https://example.test/"+price,caption:"First Trial RM"+price,pricing:{currency:"MYR",offer:price}});
const promotions=[promo("3D 小颜术",388),promo("9D 逆龄抗衰",488),
 {...promo("骨盆调理",388),packages:[
  {name:"Package A",imageUrl:"https://example.test/a",caption:"First Trial RM388",pricing:{currency:"MYR",offer:388}},
  {name:"Package B",imageUrl:"https://example.test/b",caption:"First Trial RM268",pricing:{currency:"MYR",offer:268}},
 ]}];
const turn=(role,content,ms)=>({role,content,pricingCreatedAtMs:now-ms});
function args(current="What would I be paying?",name="3D 小颜术",extra={}){
 return {now,services,serviceAliases,promotions,customerText:current,
  conversationHistory:[turn("user",name,2000),turn("assistant",name+" is available.",1000),turn("user",current,0)],
  modelIntent:{structured:true,outcome:"normal",priceQuery:true,packageQuery:false,treatment:name,pricingStage:null,promotionOption:null},...extra};
}
test("reuse actual model interpretation of novel phrasing without a positive price keyword",async()=>{
 for(const [question,name,expected] of [
  ["What would I be paying?","3D 小颜术",["RM388"]],
  ["我需要准备多少预算才够？","骨盆调理",["RM388","RM268"]],
  ["Berapa perlu saya sediakan?","9D 逆龄抗衰",["RM488"]],
 ]){
  const a=args(question,name);
  const d=resolveModelLedPricingDecision(a);
  assert.equal(d?.source,"model_led_customer_context",question);
  assert.equal(d?.treatment,name);
  assert.deepEqual(d.prices.map(p=>p.price),expected);
  const approved=resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:d});
  assert.equal(approved.reason,"approved");
  const r=ensureVerifiedPriceReply({...a,reply:"Let me check for you.",treatment:name,
   clarifiedPriceService:name,pricingDecision:approved.decision,priceOnlyResponse:true,priceRequested:true,language:"en"});
  for(const amount of expected)assert.ok(r.reply.includes(amount),r.reply);
  const media=await resolvePricePromotionForReply({...a,aiPricingEnabled:true,pricingDecision:approved.decision,
   treatment:name,verifiedServiceFromText:name,textSendSucceeded:true,contactId:1,
   wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>false,now:new Date(now)});
  assert.equal(media?.packages?.length,expected.length);
  const blocked=await resolvePricePromotionForReply({...a,aiPricingEnabled:true,pricingDecision:approved.decision,
   treatment:name,verifiedServiceFromText:name,textSendSucceeded:true,contactId:1,
   wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>true,now:new Date(now)});
  assert.equal(blocked,null);
 }
});
test("grounded direct treatment changes take precedence; model-only treatment cannot authorize",()=>{
 const a=args("What would I be paying for 9D?","9D 逆龄抗衰");
 a.conversationHistory=[turn("user","3D 小颜术",2000),turn("assistant","3D 小颜术 is available",1000),turn("user",a.customerText,0)];
 assert.equal(resolveModelLedPricingDecision(a)?.treatment,"9D 逆龄抗衰");
 const b=args();b.conversationHistory=[turn("user","Hello",2000),turn("assistant","3D 小颜术",1000),turn("user",b.customerText,0)];
 assert.equal(resolveModelLedPricingDecision(b),null);
});
test("known non-price and safety cases, false model metadata, conflicting context and stale history fail closed",()=>{
 for(const current of ["Hi","Thanks","一次有效吗？","3D 小颜术","How long does it take?","不要报价","How much is the deposit?","太贵了","Where is your branch?","我有乳腺结节","可以跟进我，有优惠也发我看看"]){
  assert.equal(resolveModelLedPricingDecision(args(current)),null,current);
 }
 for(const intent of [{priceQuery:false},{structured:false},{outcome:"review_required"},{outcome:"booking_ready"},{treatment:"invented"},{pricingStage:"subsequent_session"},{promotionOption:"Package C"}]){
  const a=args();a.modelIntent={...a.modelIntent,...intent};
  assert.equal(resolveModelLedPricingDecision(a),null,JSON.stringify(intent));
 }
 for(const kind of ["staff","multiple","stale","missing","clinical"]){
  const a=args();
  if(kind==="staff")a.conversationHistory[1].pricingStaffAuthored=true;
  if(kind==="multiple")a.conversationHistory[1].content="3D 小颜术 or 9D 逆龄抗衰";
  if(kind==="stale")a.conversationHistory[0].pricingCreatedAtMs=now-25*3600000;
  if(kind==="missing")delete a.conversationHistory[0].pricingCreatedAtMs;
  if(kind==="clinical")a.conversationHistory.unshift(turn("user","我有乳腺结节",3000));
  assert.equal(resolveModelLedPricingDecision(a),null,kind);
 }
 assert.equal(resolveModelLedPricingDecision(args(undefined,undefined,{promotions:[]})),null);
});
test("specific configured package remains independently checked; package enquiry setting remains authoritative",()=>{
 const a=args("What would I be paying for Package B?","骨盆调理");
 a.modelIntent.promotionOption="Package B";
 assert.deepEqual(resolveModelLedPricingDecision(a)?.prices.map(p=>p.price),["RM268"]);
 a.modelIntent.promotionOption="Package A";
 assert.equal(resolveModelLedPricingDecision(a),null);
 const b=args("What are the options?","骨盆调理");b.modelIntent.priceQuery=false;b.modelIntent.packageQuery=true;
 assert.equal(resolveModelLedPricingDecision(b),null);
 assert.equal(resolveModelLedPricingDecision({...b,allowOfferEnquiries:true})?.type,"package_options");
});
test("shadow and off never apply semantic decision; enabled prefers approved model interpretation",()=>{
 const d=resolveModelLedPricingDecision(args());assert.ok(d);
 const base={mode:"enabled",legacyApproval:{decision:null},semanticApproval:{decision:d}};
 assert.equal(shouldApplyModelLedPricing(base),true);
 assert.equal(shouldApplyModelLedPricing({...base,legacyCandidate:d,legacyApproval:{decision:d}}),true);
 for(const override of [{mode:"off"},{mode:"shadow"},{legacyCandidate:d},{hasSpecialDecision:true},{semanticApproval:{decision:null}}]){
  assert.equal(shouldApplyModelLedPricing({...base,...override}),false,JSON.stringify(override));
 }
 for(const override of [{flagged:true},{bookingReady:true},{marketingStopQuestion:true},{keywordReason:"review"}]){
  assert.equal(resolveApprovedPricingAssessment({...args(),mode:"enabled",aiDecision:d,...override}).decision,null);
 }
});

test("natural multi-turn treatment context, verified staff assistance, and changed treatment",()=>{
 const a=args("那我要准备多少预算呢？","骨盆调理");
 a.conversationHistory=[
  turn("user","骨盆调理",9000),turn("assistant","骨盆调理可以先了解。",8000),
  turn("user","一次有效吗？",7000),turn("assistant","每个人情况不同哦。",6000),
  turn("user","那需要多久？",5000),turn("assistant","我们可以先介绍护理。",4000),
  turn("user",a.customerText,0)
 ];
 assert.deepEqual(resolveModelLedPricingDecision(a)?.prices.map(p=>p.price),["RM388","RM268"]);
 const delivered={...turn("assistant","[Verified STAFF message] 骨盆调理 Before & After",3000),pricingStaffAuthored:true,pricingDeliveredStaffImage:true};
 a.conversationHistory.splice(-1,0,delivered);
 assert.equal(resolveModelLedPricingDecision(a)?.treatment,"骨盆调理");
 a.conversationHistory[a.conversationHistory.length-2]={...delivered,pricingDeliveredStaffImage:false,pricingVerifiedStaffText:true,content:"[Verified STAFF message] 骨盆调理是本店护理项目。"};
 assert.equal(resolveModelLedPricingDecision(a)?.treatment,"骨盆调理");
 a.conversationHistory[a.conversationHistory.length-2].content="[Verified STAFF message] 骨盆调理 RM999";
 assert.equal(resolveModelLedPricingDecision(a),null);
 a.conversationHistory[a.conversationHistory.length-2]={...delivered,pricingDeliveredStaffImage:false};
 assert.equal(resolveModelLedPricingDecision(a),null);
 a.conversationHistory.splice(-1,0,turn("user","9D 逆龄抗衰",1000));
 assert.equal(resolveModelLedPricingDecision(a),null);
});
test("indirect package reference requires a grounded menu with matching configured package amounts",()=>{
 const a=args("比较便宜的那个多少钱？","骨盆调理");
 a.modelIntent.promotionOption="Package B";
 a.conversationHistory[1].content="骨盆调理\nPackage A: RM388\nPackage B: RM268";
 assert.deepEqual(resolveModelLedPricingDecision(a)?.prices.map(p=>p.price),["RM268"]);
 a.modelIntent.promotionOption="Package A";
 assert.equal(resolveModelLedPricingDecision(a),null);
 a.modelIntent.promotionOption="Package B";
 a.conversationHistory[1].content="骨盆调理\nPackage A: RM268\nPackage B: RM388";
 assert.equal(resolveModelLedPricingDecision(a),null);
 a.conversationHistory[1].content="骨盆调理有两种选择";
 assert.equal(resolveModelLedPricingDecision(a),null);
});
test("ordinary service questions and future consent with honest model intent do not produce a price",()=>{
 for(const current of ["一次有效吗？","这个适合我吗？","How many sessions?","以后有优惠发我看看","Terima kasih"]){
  const a=args(current);
  a.modelIntent.priceQuery=false;
  a.modelIntent.packageQuery=false;
  assert.equal(resolveModelLedPricingDecision(a),null,current);
 }
});
test("model-led graphic must match the configured amounts after price changes",async()=>{
 const a=args(),d=resolveModelLedPricingDecision(a);
 assert.ok(d);
 const changed=promotions.map(p=>p.linkedService===d.treatment?
   {...p,caption:"First Trial RM488",pricing:{currency:"MYR",offer:488}}:p);
 const media=await resolvePricePromotionForReply({...a,promotions:changed,
  aiPricingEnabled:true,pricingDecision:d,treatment:d.treatment,
  verifiedServiceFromText:d.treatment,textSendSucceeded:true,contactId:1,
  wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>false,
  now:new Date(now)});
 assert.equal(media,null);
});

test("staff quote conflict survives fallback and ignores a separately named unrelated service",()=>{
 const a=args();
 const staff={...turn("assistant","[Verified STAFF message] 3D 小颜术 RM999",500),
  pricingStaffAuthored:true,pricingVerifiedStaffText:true};
 a.conversationHistory.splice(-1,0,staff);
 const input={...a,treatment:"3D 小颜术"};
 assert.equal(hasConflictingStaffPrice(input),true);
 staff.content="[Verified STAFF message] 3D 小颜术 RM388";
 assert.equal(hasConflictingStaffPrice(input),false);
 staff.content="[Verified STAFF message] 9D 逆龄抗衰 RM999";
 assert.equal(hasConflictingStaffPrice(input),false);
});
test("simple verified natural quote survives formatting; extra or wrong commercial claims do not",()=>{
 const a=args(),d=resolveModelLedPricingDecision(a);
 assert.ok(d);
 const input={...a,treatment:d.treatment,pricingDecision:d,priceRequested:true,language:"zh"};
 const good="亲爱的，3D 小颜术目前首次体验只需 RM388 哦 😊";
 assert.equal(ensureVerifiedPriceReply({...input,reply:good}).reply,good);
 for(const reply of ["3D 小颜术首次体验只需 RM999","3D 小颜术首次体验只需 RM388，保证一次见效","3D 小颜术首次体验 RM388，再送 RM100 优惠券"]){
  const result=ensureVerifiedPriceReply({...input,reply});
  assert.equal(result.restored,true,reply);
  assert.ok(result.reply.includes("RM388"),result.reply);
  assert.ok(!result.reply.includes("RM999")&&!result.reply.includes("保证一次见效")&&!result.reply.includes("RM100"),result.reply);
 }
});
test("server uses accepted language result and both approved price intent types in quiet hours",()=>{
 const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../src/server.js"),"utf8");
 assert.match(source,/modelPricingIntent = languageCheckedReply\.languageCorrectionFailed\s*\? null/u);
 assert.match(source,/solicitedPricing:Boolean\(secondaryAiConversation && finalPricingPlan\.solicitedPricing\)/u);
});

test("rejected model package scope cannot widen a legacy quote",()=>{
 const a=args("比较便宜的那个多少钱？","骨盆调理");
 a.modelIntent.promotionOption="Package B";
 const legacy={decision:{treatment:"骨盆调理",prices:[{name:"Package A",price:"RM388"},{name:"Package B",price:"RM268"}]}};
 const base={mode:"enabled",modelIntent:a.modelIntent,semanticCandidate:null,semanticApproval:{decision:null},
  legacyApproval:legacy,customerText:a.customerText,promotions};
 assert.equal(shouldBlockRejectedModelPricing(base),true);
 assert.equal(shouldBlockRejectedModelPricing({...base,mode:"shadow"}),false);
 assert.equal(shouldBlockRejectedModelPricing({...base,hasSpecialDecision:true}),false);
 assert.equal(shouldBlockRejectedModelPricing({...base,customerText:"Package B 多少钱？",
  legacyApproval:{decision:{treatment:"骨盆调理",prices:[{name:"Package B",price:"RM268"}]}}}),false);
 assert.equal(shouldBlockRejectedModelPricing({...base,semanticCandidate:{treatment:"骨盆调理"}}),true);
});
test("verified staff price accepts correctly associated original and voucher but rejects wrong payable price",()=>{
 const {staffQuoteMatchesConfiguredPrice}=require("../src/utils/verifiedPriceReply");
 const structured={currency:"MYR",normal:488,offer:388},verified={name:"Package A",price:"RM388",afterVoucher:true};
 const good="Package A\n原价 RM488\nRM100 优惠券\n优惠后仅需 RM388";
 assert.equal(staffQuoteMatchesConfiguredPrice(good,structured,verified),true);
 for(const bad of [good.replace("仅需 RM388","仅需 RM399"),good.replace("原价 RM488","原价 RM588"),good.replace("RM100 优惠券","RM200 优惠券")])
   assert.equal(staffQuoteMatchesConfiguredPrice(bad,structured,verified),false,bad);
});
test("simple correct package menu preserves model wording but swapped amounts are rejected",()=>{
 const {preserveVerifiedModelQuote}=require("../src/utils/verifiedPriceReply");
 const good="亲爱的，骨盆调理目前有两个配套哦 😊\nPackage A：RM388\nPackage B：RM268";
 const prices=[{name:"Package A",price:"RM388"},{name:"Package B",price:"RM268"}];
 assert.equal(preserveVerifiedModelQuote({reply:good,treatment:"骨盆调理",prices,firstTrialQuote:false}),good);
 assert.equal(preserveVerifiedModelQuote({reply:good.replace("RM388","RM268").replace(/RM268$/,"RM388"),treatment:"骨盆调理",prices,firstTrialQuote:false}),null);
 assert.equal(preserveVerifiedModelQuote({reply:good,treatment:"骨盆调理",prices:[{...prices[0],afterVoucher:true},prices[1]],firstTrialQuote:false}),null);
});

test("live A/B: exact negated treatment correction approves only the newly requested service",async()=>{
 const a=args("不是3D，我想了解9D的价钱","9D 逆龄抗衰");
 a.conversationHistory=[turn("user","3D 小颜术",2000),turn("assistant","3D 小颜术 is available",1000),turn("user",a.customerText,0)];
 const d=resolveModelLedPricingDecision(a);
 assert.equal(d?.treatment,"9D 逆龄抗衰");
 assert.deepEqual(d.prices.map(p=>p.price),["RM488"]);
 const approved=resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:d});
 assert.equal(approved.reason,"approved");
 const media=await resolvePricePromotionForReply({...a,aiPricingEnabled:true,pricingDecision:approved.decision,
  treatment:d.treatment,verifiedServiceFromText:d.treatment,textSendSucceeded:true,contactId:1,
  wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>false,now:new Date(now)});
 assert.equal(media?.packages?.length,1);
 for(const current of ["不是3D，我想了解3D的价钱","3D和9D的价钱","不是3D，我想了解9D的价钱，停止联系我"]){
  const b=args(current,"9D 逆龄抗衰");
  assert.equal(resolveModelLedPricingDecision(b),null,current);
 }
 const wrong={...a,modelIntent:{...a.modelIntent,treatment:"3D 小颜术"}};
 assert.equal(resolveModelLedPricingDecision(wrong),null);
 const contradictory=args("不要3D，3D多少钱？","3D 小颜术");
 assert.equal(resolveModelLedPricingDecision(contradictory),null);
 assert.equal(resolveAiPricingDecision({...contradictory,priceQuery:true,treatment:"3D 小颜术"}),null);
});
test("live A/B: future notification alone cannot become a quote in either resolver or send boundary",async()=>{
 const {hasFuturePromotionPermissionWithoutPrice}=require("../src/utils/customerEnquiryEvidence");
 const current="Kalau ada promosi nanti, beritahu saya ya";
 const a=args(current,"骨盆调理",{allowOfferEnquiries:true});
 assert.equal(hasFuturePromotionPermissionWithoutPrice(current),true);
 assert.equal(hasFuturePromotionPermissionWithoutPrice(current+". Berapa harga Pelvic Care?"),false);
 for(const flags of [{priceQuery:false,packageQuery:false},{priceQuery:true,packageQuery:true}]){
  assert.equal(resolveAiPricingDecision({...a,...flags,treatment:"骨盆调理"}),null);
  assert.equal(resolveModelLedPricingDecision({...a,modelIntent:{...a.modelIntent,...flags}}),null);
 }
 const forged=resolveModelLedPricingDecision(args("What would I be paying?","骨盆调理"));
 assert.ok(forged);
 assert.equal(resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:forged}).reason,"future_offer_permission_only");
 assert.equal(resolveApprovedPricingAssessment({...a,mode:"shadow",shadowException:forged}).reason,"future_offer_permission_only");
 for(const enabled of [true,false]){
  let reason;
  const media=await resolvePricePromotionForReply({...a,aiPricingEnabled:enabled,pricingDecision:forged,
   treatment:forged.treatment,priceQuery:true,packageQuery:true,verifiedServiceFromText:forged.treatment,
   textSendSucceeded:true,contactId:1,wasPromoRecentlySent:async()=>false,
   hasUnconfirmedMediaDelivery:async()=>false,onSkip:r=>reason=r,now:new Date(now)});
  assert.equal(media,null);
  assert.equal(reason,"future_offer_permission_only");
 }
});
test("live A/B: approved narrower package beats broad legacy quote and selects only matching artwork",async()=>{
 const a=args("比较便宜的那个多少钱？","骨盆调理");
 a.modelIntent.promotionOption="Package B";
 a.conversationHistory[1].content="骨盆调理\nPackage A: RM388\nPackage B: RM268";
 const semantic=resolveModelLedPricingDecision(a);
 const legacy={...semantic,prices:[{name:"Package A",price:"RM388"},{name:"Package B",price:"RM268"}]};
 const legacyApproval=resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:legacy});
 const semanticApproval=resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:semantic});
 assert.ok(legacyApproval.decision);
 assert.ok(semanticApproval.decision);
 assert.equal(shouldApplyModelLedPricing({mode:"enabled",legacyCandidate:legacy,legacyApproval,semanticApproval}),true);
 assert.equal(shouldApplyModelLedPricing({mode:"enabled",legacyCandidate:legacy,legacyApproval,semanticApproval,hasSpecialDecision:true}),false);
 const decision=semanticApproval.decision;
 const formatted=ensureVerifiedPriceReply({...a,reply:"比较优惠的是 Package B，First Trial RM268 😊",
  treatment:decision.treatment,pricingDecision:decision,priceRequested:true,priceOnlyResponse:true,language:"zh"});
 assert.ok(formatted.reply.includes("RM268"));
 assert.ok(!formatted.reply.includes("RM388"));
 const media=await resolvePricePromotionForReply({...a,aiPricingEnabled:true,pricingDecision:decision,
  treatment:decision.treatment,verifiedServiceFromText:decision.treatment,textSendSucceeded:true,contactId:1,
  wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>false,now:new Date(now)});
 assert.deepEqual(media?.packages?.map(p=>p.name),["Package B"]);
});


test("live WhatsApp: delivered configured package graphics do not hide the actual priced menu",async()=>{
 const a=args("比较便宜的那个多少钱？","骨盆调理");
 a.services=[...a.services,{name:"子宫调理"}];
 a.serviceAliases=[...a.serviceAliases,{alias:"骨盆",officialService:"骨盆调理"},{alias:"子宫",officialService:"子宫调理"}];
 a.modelIntent.promotionOption="Package B";
 const menu={...turn("assistant","骨盆调理目前的配套价格是：\n• Package A（尊享护理配套｜2小时30分钟）：RM388\n• Package B（60分钟女性护理配套）：RM268\n\nPackage A 的上述价格为使用优惠券后的价格 😊",3000),pricingDeliveredBotMessage:true};
 const imageA={...turn("assistant","优惠后仅需 RM3️⃣8️⃣8️⃣\n✅骨盆调整与体态矫正疗程\n✅子宫草药护理",2000),pricingDeliveredBotMessage:true,verifiedOutboundImageUrl:"https://example.test/a"};
 const imageB={...turn("assistant","现在只需 RM2️⃣6️⃣8️⃣\n✅骨盆调整与体态矫正疗程",1000),pricingDeliveredBotMessage:true,verifiedOutboundImageUrl:"https://example.test/b"};
 a.conversationHistory=[turn("user","你好，我想了解骨盆调理",6000),turn("assistant","骨盆调理是徒手护理",5000),turn("user","那我要准备多少预算呢？",4000),menu,imageA,imageB,turn("user",a.customerText,0)];
 const d=resolveModelLedPricingDecision(a);
 assert.deepEqual(d?.prices.map(p=>p.price),["RM268"]);
 const approved=resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:d});
 assert.equal(approved.reason,"approved");
 const media=await resolvePricePromotionForReply({...a,aiPricingEnabled:true,pricingDecision:approved.decision,
  treatment:d.treatment,verifiedServiceFromText:d.treatment,textSendSucceeded:true,contactId:1,
  wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>false,now:new Date(now)});
 assert.deepEqual(media?.packages?.map(p=>p.name),["Package B"]);
 for(const invalid of [
   {...imageB,pricingDeliveredBotMessage:false},
   {...imageB,verifiedOutboundImageUrl:"https://example.test/other"},
   {...imageB,pricingStaffAuthored:true},
   {...imageB,verifiedOutboundImageUrl:null,content:"骨盆调理可以预约星期三"},
 ]){
   const b={...a,conversationHistory:a.conversationHistory.map(t=>t===imageB?invalid:t)};
   assert.equal(resolveModelLedPricingDecision(b),null,JSON.stringify(invalid));
 }
 const wrongMenu={...a,conversationHistory:a.conversationHistory.map(t=>t===menu?{...menu,content:menu.content.replace("RM268","RM288")}:t)};
 assert.equal(resolveModelLedPricingDecision(wrongMenu),null);
 assert.equal(resolveModelLedPricingDecision({...a,modelIntent:{...a.modelIntent,promotionOption:"Package A"}}),null);
 const missingChoice={...a.modelIntent,promotionOption:null};
 assert.equal(resolveModelLedPricingDecision({...a,modelIntent:missingChoice}),null);
 assert.equal(shouldBlockRejectedModelPricing({mode:"enabled",modelIntent:missingChoice,
   semanticApproval:{decision:null},legacyApproval:{decision:{...d,prices:[
     {name:"Package A",price:"RM388"},{name:"Package B",price:"RM268"}]}},
   customerText:a.customerText,promotions:a.promotions}),true);
});

test("live WhatsApp: old or resolved price enquiries do not authorize new treatment introductions",()=>{
 const {resolveRecentPriceSelection}=require("../src/utils/priceConversationRecovery");
 const {resolveShadowPriceException}=require("../src/utils/shadowPriceException");
 const check=(current,prior)=>{
  const a=args(current,"3D 小颜术");
  a.modelIntent.priceQuery=false;
  a.conversationHistory=[...prior,turn("user",current,0)];
  assert.equal(resolveRecentPriceSelection({...a,session:a.conversationHistory}),null,current);
  assert.equal(resolveShadowPriceException(a),null,current);
  assert.equal(resolveModelLedPricingDecision(a),null,current);
 };
 check("我也想了解3D小颜术",[
  turn("user","你好，我想了解骨盆调理",7000),
  turn("assistant","骨盆调理是徒手护理",6000),
  turn("user","那我要准备多少预算呢？",5000),
  turn("assistant","骨盆调理\nPackage A: RM388\nPackage B: RM268",4000),
  turn("user","比较便宜的那个多少钱？",3000),
  turn("assistant","请问你指的是哪一个配套或疗程呢？我帮你确认正确的价格哦 😊",2000),
 ]);
 check("I'm interested in the 3D facial treatment.",[
  turn("user","我也想了解3D小颜术",6000),
  turn("assistant","3D 小颜术 First Trial RM388",5000),
  turn("user","不是3D，我想了解9D的价钱",4000),
  turn("assistant","9D 逆龄抗衰 First Trial RM488",3000),
 ]);
 // Preserve genuine unanswered price selection after the bot's menu.
 const a=args("3D","3D 小颜术");
 a.conversationHistory=[turn("user","多少钱？",4000),turn("assistant","请问想了解哪项疗程的价格？3D 小颜术 或 9D 逆龄抗衰",3000),turn("user","3D",0)];
 assert.equal(resolveRecentPriceSelection({...a,session:a.conversationHistory})?.name,"3D 小颜术");
});


test("live retest: a model's false-positive price flag cannot turn plain named treatment interest into a quote",()=>{
 for(const [current,name] of [
  ["我想了解骨盆调理","骨盆调理"],
  ["我也想了解3D小颜术","3D 小颜术"],
  ["I'm interested in the 3D facial treatment.","3D 小颜术"],
  ["Saya berminat dengan Pelvic Care.","骨盆调理"],
  ["你好，我想了解骨盆调理","骨盆调理"],
 ]){
  const a=args(current,name);
  a.conversationHistory=[turn("user","那我要准备多少预算呢？",5000),
    turn("assistant","骨盆调理 Package A RM388 / Package B RM268",4000),
    turn("user",current,0)];
  for(const flags of [{priceQuery:true,packageQuery:false},{priceQuery:false,packageQuery:true}]){
   assert.equal(resolveModelLedPricingDecision({...a,allowOfferEnquiries:true,
     modelIntent:{...a.modelIntent,...flags}}),null,current);
  }
 }
 // Do not replace semantic understanding with a mandatory positive keyword.
 for(const [current,name] of [["What would I be paying for 9D?","9D 逆龄抗衰"],
  ["那我要准备多少预算呢？","骨盆调理"],["Berapa perlu saya sediakan?","骨盆调理"],
  ["我想了解骨盆调理多少钱","骨盆调理"]]){
  assert.ok(resolveModelLedPricingDecision(args(current,name)),current);
 }
});

test("live retest: approved relative selection narrows the protected returning-treatment fallback",async()=>{
 const a=args("比较便宜的那个多少钱？","骨盆调理");
 a.modelIntent.promotionOption="Package B";
 a.conversationHistory[1].content="骨盆调理目前的配套价格是：\n• Package A：RM388\n• Package B：RM268\n\nPackage A 的上述价格为使用优惠券后的价格 😊\n\n骨盆调理目前有两款配套可以参考哦：";
 const d=resolveModelLedPricingDecision(a);
 assert.deepEqual(d?.prices.map(p=>p.name),["Package B"]);
 const legacy={...d,source:"customer_returning_treatment_price",
  prices:[{name:"Package A",price:"RM388"},{name:"Package B",price:"RM268"}]};
 const legacyApproval=resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:legacy});
 const semanticApproval=resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:d});
 const input={mode:"enabled",legacyCandidate:legacy,legacyApproval,semanticApproval,hasSpecialDecision:true};
 assert.equal(shouldApplyModelLedPricing(input),true);
 assert.equal(shouldApplyModelLedPricing({...input,mode:"shadow"}),false);
 assert.equal(shouldApplyModelLedPricing({...input,legacyApproval:{decision:null}}),false);
 for(const source of ["confirmed_prior_quote","customer_staff_result_price","customer_concern_both"]){
  assert.equal(shouldApplyModelLedPricing({...input,legacyApproval:{decision:{...legacy,source}}}),false,source);
 }
 for(const changed of [{...d,treatment:"9D 逆龄抗衰"},
   {...d,prices:[{name:"Package B",price:"RM999"}]},
   {...d,prices:legacy.prices}]){
  assert.equal(shouldApplyModelLedPricing({...input,semanticApproval:{decision:changed}}),false);
 }
 assert.equal(shouldBlockRejectedModelPricing({mode:"enabled",modelIntent:a.modelIntent,
   semanticCandidate:null,semanticApproval:{decision:null},legacyApproval,hasSpecialDecision:true,
   customerText:a.customerText,promotions}),true);
 const chosen=shouldApplyModelLedPricing(input)?semanticApproval.decision:legacyApproval.decision;
 const formatted=ensureVerifiedPriceReply({...a,reply:"Package A RM388\nPackage B RM268",
   treatment:chosen.treatment,pricingDecision:chosen,priceRequested:true,priceOnlyResponse:true,language:"zh"});
 assert.match(formatted.reply,/RM268/u);
 assert.doesNotMatch(formatted.reply,/RM388/u);
 const media=await resolvePricePromotionForReply({...a,aiPricingEnabled:true,pricingDecision:chosen,
   treatment:chosen.treatment,verifiedServiceFromText:chosen.treatment,textSendSucceeded:true,contactId:1,
   wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>false,now:new Date(now)});
 assert.deepEqual(media?.packages?.map(p=>p.name),["Package B"]);
});

test("delivered AI recommendation plus customer engagement grounds the real Pulse Wave price request", async()=>{
 const name="脉冲波调理",current="价格？";
 const bot=(content,ms)=>({...turn("assistant",content,ms),pricingDeliveredBotMessage:true});
 const a=args(current,name,{
   services:[...services,{name},{name:"1对1体态评估"}],
   promotions:[...promotions,promo(name,388)],
   conversationHistory:[
     turn("user","瘦身",9000),
     bot("了解，如果是想整体瘦身，我们的脉冲波调理会用在局部身体塑形方面。你主要是想瘦哪个部位呢？比如肚子、腰、臀还是腿这些？",8000),
     turn("user","肚子，腿",7000),
     bot("收到，肚子和大腿是很多人想针对的部位。脉冲波调理主要针对局部身体线条和肌肉紧绷放松。你平时会经常久坐吗？",6000),
     turn("user","会",5000),
     bot("可以先安排免费的1对1体态评估 + 入门体验。你下星期哪一天比较方便？",4000),
     turn("user",current,0),
   ],
 });
 const d=resolveModelLedPricingDecision(a);
 assert.equal(d?.treatment,name);
 assert.deepEqual(d.prices.map(p=>p.price),["RM388"]);
 const approval=resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:d});
 assert.equal(approval.reason,"approved");
 assert.equal(resolveApprovedPricingAssessment({...a,mode:"shadow",aiDecision:d}).decision,null);
 const media=await resolvePricePromotionForReply({...a,aiPricingEnabled:true,pricingDecision:approval.decision,
   treatment:name,verifiedServiceFromText:name,textSendSucceeded:true,contactId:1,
   wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>false,now:new Date(now)});
 assert.equal(media?.packages?.length,1);
 // The actual live thread also contained introduction/result records without
 // delivery receipts before the later delivered treatment-specific question.
 // They cannot be anchors, but must not invalidate the newer engagement.
 const liveHistory=a.conversationHistory.map(t=>({...t}));
 liveHistory.splice(2,0,
   turn("assistant","脉冲波调理介绍：产后身体及骨盆调理",7900),
   turn("assistant","脉冲波调理顾客 Before & After 参考图",7800),
   turn("assistant","再分享一组个别案例参考图",7700));
 assert.deepEqual(resolveModelLedPricingDecision({...a,conversationHistory:liveHistory})?.prices?.map(p=>p.price),["RM388"]);
 for (const wording of ["一般是怎么算?", "What would I be paying", "Berapa perlu saya sediakan"]) {
   const b={...a,customerText:wording,conversationHistory:a.conversationHistory.map(t=>({...t}))};
   b.conversationHistory.at(-1).content=wording;
   assert.equal(resolveModelLedPricingDecision(b)?.treatment,name,wording);
 }
 for (const kind of ["unverified","competing","staff","no_engagement","unrelated_answer","unrelated_concern","stale","nonprice","benefits","clinical","later_session"]) {
   const b={...a,modelIntent:{...a.modelIntent},conversationHistory:a.conversationHistory.map(t=>({...t}))};
   if(kind==="unverified") b.conversationHistory.filter(t=>t.role==="assistant").forEach(t=>t.pricingDeliveredBotMessage=false);
   if(kind==="competing") b.conversationHistory[5].content="也可以选择3D 小颜术。";
   if(kind==="staff") b.conversationHistory[5].pricingStaffAuthored=true;
   if(kind==="no_engagement") b.conversationHistory[4].content="谢谢";
   if(kind==="unrelated_answer") b.conversationHistory[4].content="我要买鞋";
   if(kind==="unrelated_concern") {b.conversationHistory[0].content="买鞋";b.conversationHistory[2].content="我要买鞋";}
   if(kind==="benefits"){b.customerText="有什么作用？";b.conversationHistory.at(-1).content=b.customerText;}
   if(kind==="stale") b.conversationHistory.slice(0,-1).forEach(t=>t.pricingCreatedAtMs-=25*3600000);
   if(kind==="nonprice"){b.customerText="多久？";b.conversationHistory.at(-1).content=b.customerText;}
   if(kind==="clinical") b.conversationHistory[2].content="我怀孕了";
   if(kind==="later_session") b.modelIntent.pricingStage="subsequent_session";
   assert.equal(resolveModelLedPricingDecision(b),null,kind);
 }
});

test("rapid Pulse Wave concern messages must not inherit an earlier pricing request",async()=>{
 const name="脉冲波调理";
 const prior=[turn("user","你好，我想了解黄金脉冲技术",12000),
   {...turn("assistant","脉冲波调理主要针对局部身体线条。请问你想改善哪个部位呢？",11000),pricingDeliveredBotMessage:true},
   turn("user","大概多少钱 有全身的吗？",9000)];
 const quoted={...turn("assistant","脉冲波调理首次体验价 RM388。主要是局部护理。",5000),pricingDeliveredBotMessage:true};
 const first=args(prior.at(-1).content,name,{
   services:[...services,{name}],serviceAliases:[...serviceAliases,{alias:"黄金脉冲技术",officialService:name}],
   promotions:[...promotions,promo(name,388)],conversationHistory:prior,
 });
 assert.deepEqual(resolveModelLedPricingDecision(first)?.prices.map(p=>p.price),["RM388"]);
 for(const current of ["排毒全身","减肥","whole body","weight loss","kurus badan","肚子，腿","会","yes","全身排毒吗？","想了解减肥","肚子呢？","What areas does it cover?","Is this for the whole body?"]){
   for(const afterQuote of [false,true]){
     const history=[...prior,...(afterQuote?[quoted]:[]),
       turn("user","排毒全身",2000),turn("user",current,0)];
     const a={...first,customerText:current,conversationHistory:history};
     assert.equal(staleCommercialIntent(a),true,current+" afterQuote="+afterQuote);
     assert.equal(resolveModelLedPricingDecision(a),null,current);
     assert.equal(hasCustomerRequestedPriceReply({customerText:current,pricingDecision:null}),false,current);
     const r=ensureVerifiedPriceReply({...a,reply:"RM388",pricingDecision:null,priceRequested:false,language:"zh"});
     assert.doesNotMatch(r.reply,/RM\s*388|哪项疗程的价格/iu);
     const media=await resolvePricePromotionForReply({...a,aiPricingEnabled:true,pricingDecision:null,
       priceQuery:true,packageQuery:false,treatment:name,verifiedServiceFromText:name,textSendSucceeded:true,contactId:1,
       wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>false,now:new Date(now)});
     assert.equal(media,null,current);
   }
 }
 // Fresh independently evidenced price questions still work in the burst.
 for(const current of ["多少钱？","How much for two?","Berapa harga?"]){
   const a={...first,customerText:current,conversationHistory:[...prior,quoted,turn("user",current,0)]};
   assert.equal(staleCommercialIntent(a),false,current);
   assert.deepEqual(resolveModelLedPricingDecision(a)?.prices.map(p=>p.price),["RM388"],current);
 }
 // Do not impose a grammar or monetary-keyword requirement on the normal
 // AI-led conversation outside this narrow rapid-inbound exception.
 const older=[...prior,quoted].map(t=>({...t,pricingCreatedAtMs:t.pricingCreatedAtMs-20_000}));
 for(const current of ["一般是怎么算?","What would I be paying","I'd like to know what I'd be paying","Berapa perlu saya sediakan","Total for both","And for two people"]){
   const a={...first,customerText:current,conversationHistory:[...older,turn("user",current,0)]};
   assert.equal(staleCommercialIntent(a),false,current);
   assert.deepEqual(resolveModelLedPricingDecision(a)?.prices.map(p=>p.price),["RM388"],current);
 }
 // No previous customer price request: an assistant quote alone does not
 // invoke the new safeguard (e.g. an automated promotion or old caption).
 const onlyBot={...first,customerText:"减肥",
   conversationHistory:[...prior.slice(0,2),quoted,turn("user","减肥",0)]};
 assert.equal(staleCommercialIntent(onlyBot),false);
 // The observed 7-second burst is in scope; a 15-second-old request is the
 // upper boundary. Beyond it no new pricing restriction applies.
 for(const age of [7_000,15_000,15_001,60_000]){
   const current="减肥";
   const history=[turn("user",prior.at(-1).content,age),turn("user",current,0)];
   assert.equal(staleCommercialIntent({...first,customerText:current,conversationHistory:history}),age<=15_000);
 }
 const noPrior={...first,customerText:"我要知道你们的收费标准",
   conversationHistory:[...prior.slice(0,2),turn("user","我要知道你们的收费标准",0)]};
 assert.equal(staleCommercialIntent(noPrior),false);
 assert.equal(resolveModelLedPricingDecision(noPrior)?.treatment,name);
});

test("an actual unanswered price clarification is not stale commercial intent",()=>{
 const a=args("3D","3D 小颜术");
 a.conversationHistory=[turn("user","多少钱？",2000),
   turn("assistant","请问你想了解哪一项疗程的价格呢？",1000),turn("user","3D",0)];
 assert.equal(staleCommercialIntent(a),false);
 assert.equal(resolveModelLedPricingDecision(a)?.treatment,"3D 小颜术");
});

test("rapid guard leaves verified legacy pricing exceptions and Shadow observational",()=>{
 const fs=require("node:fs"),path=require("node:path");
 const source=fs.readFileSync(path.join(__dirname,"../src/server.js"),"utf8");
 assert.match(source,/staleModelPricing = aiPricingEnabled && staleIntent && !legacyPricingApproval\.decision/u);
 assert.match(source,/const selectedPricingApproval = futureOfferPermissionOnly\|\|declinedCommercialOnly\s*\? \{decision:null,reason:declinedCommercialOnly\?"customer_declined_commercial":"future_offer_permission_only"\}\s*:\s*unresolvedAssessmentPrice\s*\? \{decision:null,reason:"assessment_or_treatment_fee_ambiguous"\}\s*:\s*staleModelPricing\s*\? \{decision:null,reason:"stale_current_intent"\}/u);
 assert.match(source,/if \(staleModelPricing\) \{[\s\S]*?priceQuery = false;\s*packageQuery = false;\s*modelPricingStage = null;/u);
});

test("returning customer: named 3D, concern, location, price and quoted clarification use the same verified offer",async()=>{
 const stamp=(id,role,content,ms,extra={})=>({...turn(role,content,ms),contextMessageId:id,...extra});
 const history=[
  stamp(1,"user","嗨",180*24*3600000),
  stamp(2,"user","Hi～想了解 Neutro Sense TCM 3D 小颜术，可以 WhatsApp 跟进我和发相关优惠～",220000),
  stamp(3,"assistant","3D小颜术主要是徒手做的脸型和轮廓护理，不打针哦～请问你目前最想改善脸部哪一块呢？",210000,{pricingDeliveredBotMessage:true}),
  stamp(4,"assistant","这个是我们顾客完成【3D小颜术】后的 Before & After",200000,{pricingDeliveredBotMessage:true}),
  stamp(5,"assistant","再给你看一个顾客【3D小颜术】护理后的 Before & After",195000,{pricingDeliveredBotMessage:true}),
  stamp(6,"user","脸型、下巴",120000),
  stamp(7,"assistant","针对脸型和下巴轮廓，3D小颜术会通过手法针对下颌线条调整。",110000,{pricingDeliveredBotMessage:true}),
  stamp(8,"user","Kota Damansara?",90000),
  stamp(9,"assistant","我们不在 Kota Damansara 哦～我们的门市在 Petaling Jaya 的 Section 19。",85000,{pricingDeliveredBotMessage:true}),
  stamp(10,"user","费用多少",60000),
 ];
 const aliases=[...serviceAliases,{alias:"小颜术",officialService:"3D 小颜术"},{alias:"3D小颜术",officialService:"3D 小颜术"}];
 const a=args("费用多少","3D 小颜术",{conversationHistory:history,serviceAliases:aliases});
 const legacy=resolveAiPricingDecision({...a,priceQuery:false,treatment:null});
 assert.equal(legacy?.treatment,"3D 小颜术");
 assert.equal(legacy?.prices?.[0]?.price,"RM388");
 const shadow=require("../src/utils/shadowPriceException").resolveShadowPriceException(a);
 assert.equal(shadow?.treatment,"3D 小颜术");
 const model=resolveModelLedPricingDecision(a);
 assert.equal(model?.treatment,"3D 小颜术");
 const quote=stamp(12,"user","这个",0,{verifiedQuotedMessage:{id:6,role:"user",content:"脸型、下巴"}});
 const extended=[...history,stamp(11,"assistant","我可以帮你确认 😊\n\n请问你想了解哪项疗程的价格呢？我帮你确认 😊",55000,{pricingDeliveredBotMessage:true}),quote];
 const b={...a,customerText:"这个",conversationHistory:extended};
 const clarification=require("../src/utils/priceClarificationContext").resolveClarifiedPriceService;
 assert.equal(clarification(b),"3D 小颜术");
 const recovered=require("../src/utils/shadowPriceException").resolveShadowPriceException(b);
 assert.equal(recovered?.treatment,"3D 小颜术");
 const approved=resolveApprovedPricingAssessment({...b,mode:"enabled",aiDecision:recovered});
 assert.equal(approved.reason,"approved");
 const media=await resolvePricePromotionForReply({...b,aiPricingEnabled:true,pricingDecision:approved.decision,
  treatment:"3D 小颜术",verifiedServiceFromText:"3D 小颜术",textSendSucceeded:true,contactId:1,
  wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>false,now:new Date(now)});
 assert.equal(media?.packages?.length,1);
 assert.equal(media.packages[0].imageUrl,"https://example.test/388");
 for(const unsafe of [
  {...quote,verifiedQuotedMessage:null},
  {...quote,verifiedQuotedMessage:{id:999,role:"user",content:"脸型、下巴"}},
  {...quote,content:"不要报价"},
  {...quote,content:"不是"},
  {...quote,content:"多久？"},
  {...quote,content:"我有乳腺结节"},
 ])assert.equal(clarification({...b,customerText:unsafe.content,conversationHistory:[...extended.slice(0,-1),unsafe]}),null);
 const changed=extended.map(t=>t.contextMessageId===8?{...t,content:"另外想了解 9D 逆龄抗衰"}:t);
 assert.equal(clarification({...b,conversationHistory:changed}),null);
});

test("new treatment selection separates rapid fresh budget questions from old price intent",()=>{
 const a=args("那我要准备多少预算呢？","骨盆调理");
 a.conversationHistory=[
   turn("user","3D第一次体验之后，第二次收费多少？",10000),
   turn("user","我想了解骨盆调理",8000),
   turn("assistant","骨盆调理主要是徒手护理，可以先安排免费体态评估。",6000),
   turn("user",a.customerText,0)];
 assert.equal(staleCommercialIntent(a),false);
 assert.equal(resolveModelLedPricingDecision(a)?.treatment,"骨盆调理");
});

test("rejected pricing preserves clear ordinary answers but never an unverified quote",()=>{
 const {shouldRewriteRejectedPricingReply}=require("../src/utils/aiPricingIntentDecision");
 const decision=(customerText,reply)=>shouldRewriteRejectedPricingReply({customerText,reply,services,serviceAliases});
 for(const [question,reply] of [
  ["How long does it take?","The session takes about 90 minutes."],
  ["Where is your branch?","We are in Petaling Jaya."],
  ["要做几次？","护理安排因个人情况而异。"],
  ["I want to know more about 3D","I can explain how the treatment works."],
 ]) assert.equal(decision(question,reply),false,question);
 for(const question of ["How much is 3D?","价钱呢？","What would I be paying?","Package B","The cheaper one","Berapa harga?"])
  assert.equal(decision(question,"Let me help you."),true,question);
 for(const reply of ["RM388", "骨盆 388 / 268","Free trial","I can send the promotion"])
  assert.equal(decision("How long does it take?",reply),true,reply);
});


test("Stage 18 independently verified two-treatment drafts preserve exact wording",()=>{
  const customerText="How much are both treatments separately?";
  const quote={source:"verified_two_separate_treatments",reply:"verified fallback",prices:[
    {treatment:"3D 小颜术",amount:"RM388",label:"first_trial"},
    {treatment:"9D 逆龄抗衰",amount:"RM488",label:"first_trial"},
  ]};
  const good="3D 小颜术 First Trial: RM388 😊\n9D 逆龄抗衰 First Trial: RM488";
  const input={customerText,promotions,preserveNaturalReply:true,verifiedTwoTreatmentQuote:quote};
  assert.deepEqual(ensureVerifiedPriceReply({...input,reply:good}),
    {reply:good,restored:false,verifiedQuote:true});
  for(const bad of [
    good.replace("RM388","RM999"),
    good.replace("RM388","RM488").replace(/RM488$/u,"RM388"),
    good.replace("First Trial","Normal price"),
    good+"\nFree gifts included!",
    good.replace("RM388","RM388 only for three sessions"),
    good.replace("RM388","RM388 + RM100 voucher"),
    good.replace("RM388","RM388, guaranteed results"),
    good.replace("RM388","RM388.50"),
    good.replace("9D 逆龄抗衰","3D 小颜术"),
  ]) assert.equal(ensureVerifiedPriceReply({...input,reply:bad}).reply,quote.reply,bad);
  for(const equivalent of [good.replace("RM388","MYR 388.00"),good.replace("RM488","RM488.")])
    assert.equal(ensureVerifiedPriceReply({...input,reply:equivalent}).reply,equivalent);
  const withAliases={...input,services,serviceAliases};
  for(const natural of [
    "Hi 😊\n3D First Trial: RM388; 9D First Trial: MYR 488.00",
    "3D First Trial is RM388 and 9D First Trial is RM488.",
    "您好😊\n3D 首次体验 RM388；9D 首次体验 RM488",
  ]) assert.equal(ensureVerifiedPriceReply({...withAliases,reply:natural}).reply,natural,natural);
  for(const invalid of [
    "3D First Trial RM488; 9D First Trial RM388",
    "3D First Trial RM388; 9D First Trial RM488; both include free gifts",
    "3D First Trial RM388; 9D First Trial RM488; RM1,00",
    "3D First Trial RM388; 9D First Trial RM488; suitable for everyone",
  ]) assert.equal(ensureVerifiedPriceReply({...withAliases,reply:invalid}).reply,quote.reply,invalid);
  const voucherPromotions=promotions.map(p=>p.linkedService==="3D 小颜术"?
    {...p,caption:"RM100 voucher. After voucher RM388"}:p);
  assert.equal(ensureVerifiedPriceReply({...input,promotions:voucherPromotions,reply:good}).reply,quote.reply);
  assert.equal(ensureVerifiedPriceReply({...input,customerText:"How much? Where is your clinic?",reply:good}).reply,quote.reply);
  const source=require("node:fs").readFileSync(require("node:path").join(__dirname,"../src/server.js"),"utf8");
  assert.match(source,/naturalTwoTreatmentQuote\?\.verifiedQuote === true/);
  assert.match(source,/!preserveTwoTreatmentDraft \|\| reply !== naturalTwoTreatmentQuote.reply/);
});

test("Nov 27: pricing after delivered assessment follow-up preserves the customer's established treatment",async()=>{
 const {hasCurrentPriceAmountRequest}=require("../src/utils/aiPricingIntentDecision");
 const {hasExplicitPriceRequest,isStandalonePriceQuestion}=require("../src/utils/customerEnquiryEvidence");
 const {guardAssessmentFirstPricingReply}=require("../src/utils/initialOfferReplyGuard");
 const contextServices=[...services,{name:"1对1体态评估"},{name:"子宫调理"},{name:"脉冲波调理"}];
 const aliases=[...serviceAliases,{alias:"体态评估",officialService:"1对1体态评估"},
  {alias:"骨盆",officialService:"骨盆调理"}];
 const followUp={...turn("assistant","Hi～如果之后想先了解体态情况，我们中医师也可以先为你安排一个1对1的体态评估+体验哦 😊 你有空时再随时回复我就好～",75*60000),pricingDeliveredAssessmentFollowUp:true};
 for(const question of ["价格怎么算","价钱如何计算？","How much does it cost?","Berapa harga?"]){
  const a=args(question,"骨盆调理",{
   services:contextServices,serviceAliases:aliases,complimentaryAssessmentExperienceEnabled:true,
   conversationHistory:[
    turn("user","Hi～我对 Neutro Sense TCM 骨盆调理有兴趣，可以跟进我，有优惠也发我看看 😊",21*3600000+15*60000),
    turn("assistant","Hi～欢迎来到 Neutro Sense 😊 想了解骨盆调理对吗～",21*3600000+14*60000),
    turn("assistant","跟你分享一位顾客的骨盆调理体验 😊 每个人情况不一样，可以当作参考～ 你想先了解护理过程，还是体验当天怎样安排？",15*3600000+15*60000),
    followUp,turn("user",question,0),
   ],
  });
  for(const intent of [a.modelIntent,{...a.modelIntent,treatment:null}]){
   const candidate=resolveModelLedPricingDecision({...a,modelIntent:intent});
   assert.equal(candidate?.treatment,"骨盆调理",question);
   assert.deepEqual(candidate?.prices?.map(p=>p.price),["RM388","RM268"],question);
   const approval=resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:candidate});
   assert.equal(approval.reason,"approved");
   const raw="骨盆调理 Package A：RM388\nPackage B：RM268";
   assert.equal(guardAssessmentFirstPricingReply({...a,reply:raw,treatment:candidate.treatment,
    verifiedPricingIntent:true,requireVerifiedTreatment:true}).replaced,false);
   const media=await resolvePricePromotionForReply({...a,aiPricingEnabled:true,
    pricingDecision:approval.decision,treatment:candidate.treatment,verifiedServiceFromText:candidate.treatment,
    textSendSucceeded:true,contactId:1,wasPromoRecentlySent:async()=>false,
    hasUnconfirmedMediaDelivery:async()=>false,now:new Date(now)});
   assert.equal(media?.packages?.length,2,question);
  }
  if(question==="价格怎么算"||question==="价钱如何计算？"){
   assert.equal(hasCurrentPriceAmountRequest(question),true);
   assert.equal(hasExplicitPriceRequest(question),true);
   assert.equal(isStandalonePriceQuestion(question),true);
   assert.equal(resolveAiPricingDecision({...a,priceQuery:true,treatment:"骨盆调理"})?.treatment,"骨盆调理");
  }
  const history=a.conversationHistory;
  for(const replacement of [
   {...followUp,pricingDeliveredAssessmentFollowUp:false},
   {...followUp,content:"体态评估 RM200，欢迎预约"},
   {...followUp,content:"体态评估和脉冲波调理，欢迎预约"},
   {...followUp,pricingStaffAuthored:true},
  ]){
   assert.equal(resolveModelLedPricingDecision({...a,conversationHistory:[...history.slice(0,-2),replacement,history.at(-1)]}),null);
  }
  assert.equal(resolveModelLedPricingDecision({...a,complimentaryAssessmentExperienceEnabled:false}),null);
  assert.equal(resolveModelLedPricingDecision({...a,modelIntent:{...a.modelIntent,treatment:"脉冲波调理"}}),null);
  assert.equal(resolveModelLedPricingDecision({...a,conversationHistory:[...history.slice(0,-1),
   turn("user","我想了解脉冲波调理",1000),history.at(-1)]}),null);
 }
});

test("Nov 27 production replay uses actual follow-up metadata, prices and localized captions",async()=>{
 const fixture=require("./fixtures/neutro-pricing-assessment-20261127.json");
 const {withPricingHistoryMetadata}=require("../src/utils/conversationStore");
 const history=fixture.rows.map((row,i)=>withPricingHistoryMetadata({role:row.role,content:row.content},
  {...row,id:i+1,created_at:new Date(now-row.ageMs)}));
 assert.equal(history.length,8);
 assert.equal(history.at(-2).pricingDeliveredAssessmentFollowUp,true);
 assert.equal(JSON.stringify(history).includes("pricingDeliveredAssessmentFollowUp"),false);
 for(const language of ["zh","en","ms"]){
  const input=args("价格怎么算","骨盆调理",{services:fixture.services,serviceAliases:fixture.serviceAliases,
   promotions:fixture.promotions,conversationHistory:history,complimentaryAssessmentExperienceEnabled:true});
  const candidate=resolveModelLedPricingDecision(input);
  assert.deepEqual(candidate?.prices.map(p=>p.price),["RM388","RM268"]);
  const approval=resolveApprovedPricingAssessment({...input,mode:"enabled",aiDecision:candidate});
  assert.equal(approval.reason,"approved");
  const media=await resolvePricePromotionForReply({...input,language,aiPricingEnabled:true,
   pricingDecision:approval.decision,treatment:"骨盆调理",verifiedServiceFromText:"骨盆调理",
   textSendSucceeded:true,contactId:1,wasPromoRecentlySent:async()=>false,
   hasUnconfirmedMediaDelivery:async()=>false,now:new Date(now)});
  assert.deepEqual(media?.packages.map(p=>p.name),["Package A","Package B"]);
  assert.deepEqual(media.packages.map(p=>p.caption),fixture.promotions[0].packages.map(p=>
   language==="zh"?p.caption:p.mediaTranslations[language].caption));
 }
});


test("Nov 27 Pulse Wave price replay resolves the delivered conversation in three languages",async()=>{
 const name="脉冲波调理";
 const offer={...promo(name,388),caption:"首次体验优惠价 RM388",imageUrl:"https://example.test/pulse-zh",
   mediaTranslations:{en:{caption:"First Trial RM388",imageUrl:"https://example.test/pulse-en"},
    ms:{caption:"Harga promosi First Trial RM388",imageUrl:"https://example.test/pulse-ms"}}};
 const bot=(content,ms,extra={})=>({...turn("assistant",content,ms),pricingDeliveredBotMessage:true,...extra});
 const explanation="脉冲波调理属于全身护理疗程，并非只针对单一部位哦～中医师会根据你的身体状况和需求，针对你比较在意的肚腩、大腿或手臂做针对性加强护理 😊\n\n它主要是帮助身体线条管理和局部紧绷放松，不是保证减固定公斤数的减肥疗程哦～如果想了解更适合你的调理方向，中医师也可以先帮你看看整体状态💚";
 const history=[
   turn("user","📎 [Customer sent a WhatsApp message that could not be displayed]",180000),
   bot("Hi～欢迎来到 Neutro Sense 😊 想了解哪方面的护理呢？",175000),
   bot("我们也有提供以下护理哦 🥰",169000),
   turn("user","瘦身",88000),
   bot("如果你是想针对身体线条或局部塑形，我们这边主要是通过脉冲波调理来做身体线条管理。你主要在意腹部、腰臀腿的线条，还是整体肌肉紧绷或产后调理呢？",82000),
   turn("user","肚腩大腿手臂要减",35000),
   bot(explanation,29000),
 ];
 const variants=[
   ["价钱？","zh","请问你平时还是周末过来比较方便呢？","脉冲波调理 的 First Trial 体验优惠价是 RM388 😊",/体验优惠价/u],
   ["Price?","en","Would weekdays or weekends be more convenient?","The First Trial promotional price for 脉冲波调理 is RM388 😊",/promotional price/u],
   ["How much?","en","Would weekdays or weekends be more convenient?","The First Trial promotional price for 脉冲波调理 is RM388 😊",/promotional price/u],
   ["Harga?","ms","Hari biasa atau hujung minggu lebih sesuai?","Harga promosi First Trial untuk 脉冲波调理: RM388 😊",/Harga promosi/u],
 ];
 for(const [current,language,draft,good,localized] of variants){
  const a=args(current,name,{
    services:[...services,{name},{name:"产后调理"},{name:"1对1体态评估"}],
    serviceAliases:[...serviceAliases,{alias:"体态评估",officialService:"1对1体态评估"}],
    promotions:[...promotions,offer],complimentaryAssessmentExperienceEnabled:true,
    conversationHistory:[...history,turn("user",current,0)],
  });
  for(const metadata of [{treatment:name,priceQuery:true},{treatment:null,priceQuery:true},
    {treatment:null,priceQuery:false},{treatment:"骨盆调理",priceQuery:true}]){
   const input={...a,modelIntent:{...a.modelIntent,...metadata}};
   const d=resolveModelLedPricingDecision(input);
   assert.equal(d?.treatment,name,current+JSON.stringify(metadata));
   assert.equal(d?.directDeliveredPriceReference,true);
   assert.deepEqual(d?.prices.map(p=>p.price),["RM388"]);
   const approval=resolveApprovedPricingAssessment({...input,mode:"enabled",aiDecision:d});
   assert.equal(approval.reason,"approved");
   const format=reply=>ensureVerifiedPriceReply({...input,reply,treatment:name,pricingDecision:approval.decision,priceRequested:true,language,preserveNaturalReply:true});
   const reply=format(draft);
   assert.match(reply.reply,/RM388/u);
   assert.match(reply.reply,localized);
   assert.ok(!reply.reply.includes(draft));
   assert.equal(format(good).reply,good.replace("脉冲波调理",language==="en"?"Pulse Wave treatment":language==="ms"?"rawatan Pulse Wave":"脉冲波调理"));
   assert.equal(format(good).restored,false);
   assert.ok(!format(good+"\n"+draft).reply.includes(draft));
   const media=await resolvePricePromotionForReply({...input,language,aiPricingEnabled:true,pricingDecision:approval.decision,treatment:name,verifiedServiceFromText:name,textSendSucceeded:true,contactId:1,wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>false,now:new Date(now)});
   assert.equal(media?.packages?.length,1);
   const expected=language==="zh"?offer:offer.mediaTranslations[language];
   assert.equal(media.packages[0].caption,expected.caption);
   assert.equal(media.packages[0].imageUrl,expected.imageUrl);
   assert.equal(resolveApprovedPricingAssessment({...input,mode:"shadow",aiDecision:d}).decision,null);
  }
  // Recovery bridges are not independent anchors; every intervening turn
  // must remain recent, delivered when outbound, and consistent in topic.
  const bridges=[
    [bot("📷 这是 Neutro Sense 脉冲波调理顾客的 Before & After 参考图 😊 图片仅供个别案例参考，是否适合调理及实际变化需由中医师评估。",20000,{verifiedOutboundImageUrl:"https://example.test/result"})],
    [bot("有空时可以再回复我们 😊",20000,{pricingDeliveredBotMessage:false,pricingDeliveredAssessmentFollowUp:true})],
    [turn("user","这个疗程多久？",20000)],
  ];
  for(const bridge of bridges){
   const input={...a,conversationHistory:[...history,...bridge,a.conversationHistory.at(-1)]};
   assert.deepEqual(resolveModelLedPricingDecision(input)?.prices.map(p=>p.price),["RM388"]);
  }
  const {unresolvedIntroAssessmentPriceReference,introAssessmentPriceClarification}=require("../src/utils/complimentaryAssessmentExperience");
  for(const intro of [
    bot("先安排1对1体态评估+体验哦",20000,{pricingDeliveredBotMessage:false,pricingDeliveredAssessmentFollowUp:true}),
    bot("我们可以先为您安排1对1体态评估+体验，之后再决定正式护理疗程。",20000),
  ]){
    const input={...a,conversationHistory:[...history,intro,a.conversationHistory.at(-1)]};
    assert.equal(unresolvedIntroAssessmentPriceReference({...input,enabled:true}),true);
    assert.equal(resolveModelLedPricingDecision(input),null);
    assert.doesNotMatch(introAssessmentPriceClarification(language),/RM388/u);
    assert.match(introAssessmentPriceClarification(language),language==="zh"?/免费/u:language==="en"?/free/u:/percuma/u);
  }
  // Keep each rejection isolated so older conversation cannot establish an
  // independent valid anchor in these deliberately ambiguous cases.
  const short=[turn("user","可以改善全身线条吗？",2000),bot(explanation,1000),turn("user",current,0)];
  for(const kind of ["unverified","staff","media","competing","greeting","stale","nonprice","clinical","laterSession","noPromo","otherCustomer","otherImage","otherFollowUp","unknownImage","unknownStaff","packageScope"]){
   const b={...a,modelIntent:{...a.modelIntent},conversationHistory:short.map(t=>({...t}))};
   if(kind==="unverified")b.conversationHistory[1].pricingDeliveredBotMessage=false;
   if(kind==="staff")b.conversationHistory[1].pricingStaffAuthored=true;
   if(kind==="media")b.conversationHistory[1].verifiedOutboundImageUrl="https://example.test/picture";
   if(kind==="competing")b.conversationHistory[1].content+="也可以选择3D 小颜术。";
   if(kind==="greeting")b.conversationHistory[0].content="Hi";
   if(kind==="stale")b.conversationHistory[0].pricingCreatedAtMs-=25*3600000;
   if(kind==="nonprice"){b.customerText="多久？";b.conversationHistory[2].content=b.customerText;}
   if(kind==="clinical")b.conversationHistory[0].content="我怀孕了";
   if(kind==="laterSession")b.modelIntent.pricingStage="subsequent_session";
   if(kind==="noPromo")b.promotions=[];
   if(kind==="otherCustomer")b.conversationHistory.splice(2,0,turn("user","我想了解3D 小颜术",500));
   if(kind==="otherImage")b.conversationHistory.splice(2,0,bot("骨盆调理案例",500,{verifiedOutboundImageUrl:"https://example.test/pelvic"}));
   if(kind==="otherFollowUp")b.conversationHistory.splice(2,0,bot("也可以了解骨盆调理",500,{pricingDeliveredBotMessage:false,pricingDeliveredAssessmentFollowUp:true}));
   if(kind==="unknownImage")b.conversationHistory.splice(2,0,bot("参考图",500,{verifiedOutboundImageUrl:"https://example.test/unknown"}));
   if(kind==="unknownStaff")b.conversationHistory.splice(2,0,bot("[Verified STAFF message] Hi",500,{pricingStaffAuthored:true}));
   if(kind==="packageScope")b.modelIntent.promotionOption="Package C";
   assert.equal(resolveModelLedPricingDecision(b),null,kind);
  }
 }
 const rejected=ensureVerifiedPriceReply({customerText:"价钱？",reply:"请问你平时还是周末过来比较方便呢？",pricingDecision:null,priceRequested:true,language:"zh",services});
 assert.doesNotMatch(rejected.reply,/平时还是周末/u);
 assert.match(rejected.reply,/价格/u);
 assert.equal(rejected.optionalClarification,false);
 for(const [language,customerText,reply] of [
   ["zh","价钱？","请问你想了解哪项护理呢？"],
   ["en","Price?","Which treatment would you like the price for?"],
   ["ms","Harga?","Harga untuk rawatan yang mana satu ya?"],
 ]){
   const input={language,customerText,reply,pricingDecision:null,priceRequested:true,preserveNaturalReply:true,aiFirstReplyAuthority:true};
   assert.equal(ensureVerifiedPriceReply(input).optionalClarification,true,language);
   const mixed=ensureVerifiedPriceReply({...input,reply:reply+"\n"+(language==="zh"?"周末方便过来吗？":language==="en"?"Would weekends work?":"Hujung minggu sesuai?")});
   assert.equal(mixed.optionalClarification,false,language);
 }
 const {isSafeUnquotedReply}=require("../src/utils/verifiedPriceReply");
 assert.equal(isSafeUnquotedReply("Harga untuk rawatan yang mana satu ya?"),true);
 for(const reply of ["Harga satu ratus ringgit","Harga dua ratus","Harga untuk rawatan yang mana satu ya? RM388","Harga untuk rawatan yang mana satu ya? Harga satu ratus"]){
   assert.equal(isSafeUnquotedReply(reply),false,reply);
 }
});

test("Dec 1 pelvic ad prefill plus result photos preserves explicit price context",()=>{
 const name="骨盆调理",current="多少钱？";
 const intro="Hi～欢迎来到 Neutro Sense 😊\n\n想了解骨盆调理对吗～\n\n想问下，你目前比较困扰的是小腹凸、腰髋紧，还是体态不平衡呢？";
 const bot=(content,ms,extra={})=>({...turn("assistant",content,ms),pricingDeliveredBotMessage:true,...extra});
 const prior=turn("user","Hi～我对 Neutro Sense TCM 骨盆调理有兴趣，可以跟进我，有优惠也发我看看 😊",240000);
 const input=args(current,name,{serviceAliases:[...serviceAliases,{alias:"骨盆",officialService:name}],
   resultMedia:[{service:name,enabled:true,items:[{imageUrl:"/api/config/result-media/image/56"},{imageUrl:"/api/config/result-media/image/57"}]}],
   conversationHistory:[prior,bot(intro,239000),
    bot("这个是我们顾客护理后的 Before & After 😊\n从照片可以参考她当次在骨盆/下半身线条和整体体态视觉上的变化。每个人基础状态不同，实际变化会不一样哦～",238000,{verifiedOutboundImageUrl:"/api/config/result-media/image/56"}),
    bot("再给你看一个顾客护理后的 Before & After 😊\n可以参考她当次在体态、下半身线条和整体视觉上的变化。实际效果还是会看每个人本身的状态哦～",237000,{verifiedOutboundImageUrl:"/api/config/result-media/image/57"}),turn("user",current,0)]});
 for(const metadata of [{treatment:null,priceQuery:false},{treatment:"3D 小颜术",priceQuery:true}]){
  const a={...input,modelIntent:{...input.modelIntent,...metadata}};
  const d=resolveModelLedPricingDecision(a);
  assert.equal(d?.treatment,name);
  assert.deepEqual(d?.prices.map(p=>p.price),["RM388","RM268"]);
  assert.equal(resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:d}).reason,"approved");
 }
 const withoutProof={...input,resultMedia:[],modelIntent:{...input.modelIntent,treatment:null,priceQuery:false}};
 assert.equal(resolveModelLedPricingDecision(withoutProof),null);
 const conflict={...withoutProof,resultMedia:[...input.resultMedia,{service:"3D 小颜术",enabled:true,items:[{imageUrl:"/api/config/result-media/image/57"}]}]};
 assert.equal(resolveModelLedPricingDecision(conflict),null);
 const consentOnly={...input,customerText:prior.content,conversationHistory:[prior]};
 assert.equal(resolveModelLedPricingDecision(consentOnly),null);
});
test("Verified price fallback localizes canonical service and package display names",()=>{
 const {localizedPriceServiceName,localizedPricePackageTitle}=require("../src/utils/verifiedPriceReply");
 assert.equal(localizedPriceServiceName("脉冲波调理","en"),"Pulse Wave treatment");
 assert.equal(localizedPriceServiceName("骨盆调理","ms"),"rawatan pelvis");
 assert.equal(localizedPriceServiceName("骨盆调理","zh"),"骨盆调理");
 assert.equal(localizedPricePackageTitle("尊享护理配套｜2小时30分钟","en"),"Premium Care Package｜2h 30min");
 const a=args("How much?","骨盆调理");
 const d=resolveModelLedPricingDecision(a);
 const out=ensureVerifiedPriceReply({...a,reply:"Let me check.",treatment:d.treatment,pricingDecision:d,priceRequested:true,language:"en",priceOnlyResponse:true});
 assert.match(out.reply,/Pelvic treatment/u);
 assert.match(out.reply,/RM388/u);
 assert.match(out.reply,/RM268/u);
 assert.doesNotMatch(out.reply,/骨盆调理/u);
});


test("Dec 1: an independently selected single offer survives a longer discussion and a later non-urgent suitability enquiry",async()=>{
 const {resolveEngagedSingleServicePrice,isolatedVerifiedAmountQuestion}=require("../src/utils/aiPricingIntentDecision");
 const name="脉冲波调理";
 const sv=[...services,{name},{name:"1对1体态评估"}];
 const aliases=[...serviceAliases,{alias:"黄金脉冲技术",officialService:name},{alias:"脉冲波",officialService:name}];
 const offer=promo(name,388);
 const messages=[
  ["user","Hi～我对 Neutro Sense TCM 黄金脉冲技术有兴趣，可以跟进我，有优惠也发我看看 😊"],
  ["assistant","脉冲波调理属于全身护理，中医师会根据情况加强指定部位。你主要想了解哪方面呢？"],
  ["assistant","这是脉冲波调理的顾客 Before & After 参考图 😊"],
  ["assistant","再分享一组脉冲波调理的参考图 😊"],
  ["user","想了解这个"],
  ["assistant","脉冲波调理属于全身护理，亲爱的，你目前主要是在意腹部还是肌肉紧绷呢？"],
  ["user","全身"],
  ["assistant","脉冲波调理是全身性护理。你平时主要觉得紧绷疲劳、水肿，还是想整体带到线条体态呢？"],
  ["user","全部都有"],
  ["assistant","脉冲波调理是全身性护理。我们可以先安排中医师评估。"],
  ["user","请问可以先尝试吗？"],
  ["assistant","我们会先安排中医师为你做1对1评估，了解你的整体状态和想加强的部位，再进行体验 ❤️ 你这星期哪一天比较方便过来呢？"],
  ["user","请问价格是多少？"],
 ];
 const history=entries=>entries.map(([role,content],i)=>({...turn(role,content,(entries.length-1-i)*1000),...(role==="assistant"?{pricingDeliveredBotMessage:true}:{})}));
 const opts={now,services:sv,serviceAliases:aliases,promotions:[offer],complimentaryAssessmentExperienceEnabled:true};
 const run=entries=>resolveEngagedSingleServicePrice({...opts,customerText:entries.at(-1)[1],conversationHistory:history(entries)});
 const first=run(messages);
 assert.equal(first?.treatment,name);
 assert.equal(first?.prices?.[0]?.price,"RM388");
 assert.equal(first?.clinicalHistory,false);
 const second=[...messages,["assistant","请问你平时还是周末比较方便过来呢？"],
  ["user","如果我现在来月经 可以进行吗？"],["user","周末吧"],
  ["assistant","是否适合护理需要专业确认。"],["user","好的明白"],
  ["assistant","等经期结束后再请中医师评估安排。"],["user","那样请问价格方面呢？"]];
 assert.equal(isolatedVerifiedAmountQuestion(second.at(-1)[1]),true);
 const next=run(second);
 assert.equal(next?.treatment,name);
 assert.equal(next?.prices?.[0]?.price,"RM388");
 assert.equal(next?.clinicalHistory,true);
 const a={...opts,customerText:second.at(-1)[1],conversationHistory:history(second),mode:"enabled",aiDecision:next};
 assert.equal(resolveApprovedPricingAssessment(a).reason,"approved");
 const quote=ensureVerifiedPriceReply({...a,reply:"Let me check",pricingDecision:next,treatment:name,priceRequested:true,priceOnlyResponse:true,language:"zh"});
 assert.match(quote.reply,/RM388/);
 const media=await resolvePricePromotionForReply({...a,aiPricingEnabled:true,pricingDecision:next,treatment:name,
  verifiedServiceFromText:name,needsAttention:true,textSendSucceeded:true,contactId:1});
 assert.equal(media,null);
 for(const q of ["好的谢谢你","价格太贵了","我来月经可以做吗？","押金多少钱？","多久一次？"]){
  assert.equal(run([...messages.slice(0,-1),["user",q]]),null,q);
 }
 for(const bridge of [["user","想换其他疗程"],["user","3D 9D 都想知道"],["assistant","也可以做9D 逆龄抗衰"]]){
  assert.equal(run([...messages.slice(0,-1),bridge,messages.at(-1)]),null,bridge[1]);
 }
 assert.equal(resolveEngagedSingleServicePrice({...a,promotions:[]}),null);
 assert.equal(resolveEngagedSingleServicePrice({...a,conversationHistory:a.conversationHistory.map((t,i)=>i===0?{...t,pricingCreatedAtMs:now-4*3600000}:t)}),null);
});


test("Recovered treatment continuity supports multiple active packages and ordinary prompted concern answers",()=>{
 const {resolveEngagedSingleServicePrice}=require("../src/utils/aiPricingIntentDecision");
 const customerText="那样请问价格方面呢？";
 const messages=[
  ["user","我想了解骨盆调理"],
  ["assistant","骨盆调理是我们的护理之一。你目前主要困扰是什么呢？"],
  ["user","坐办公室太久觉得腰髋很紧"],
  ["assistant","我们可以先了解你的身体情况。你哪一天方便呢？"],
  ["user","星期六下午"],
  ["assistant","好的，我们可以再确认时间。"],
  ["user",customerText],
 ];
 const history=entries=>entries.map(([role,content],i)=>({...turn(role,content,(entries.length-1-i)*1000),...(role==="assistant"?{pricingDeliveredBotMessage:true}:{})}));
 const opts={now,services,serviceAliases,promotions,customerText};
 const run=entries=>resolveEngagedSingleServicePrice({...opts,conversationHistory:history(entries)});
 const d=run(messages);
 assert.equal(d?.treatment,"骨盆调理");
 assert.deepEqual(d?.prices.map(p=>p.price),["RM388","RM268"]);
 const withBridge=bridge=>[...messages.slice(0,-1),bridge,messages.at(-1)];
 for(const bridge of [["user","我想了解Package B"],["user","第二次疗程多少钱"],["user","不要做了"],["user","还有其他疗程吗？"],["assistant","另一个是9D 逆龄抗衰"]]){
  assert.equal(run(withBridge(bridge)),null,bridge[1]);
 }
 const missing=history(messages);
 delete missing[1].pricingDeliveredBotMessage;
 assert.equal(resolveEngagedSingleServicePrice({...opts,conversationHistory:missing}),null);
});

test("Actual server information-review recovery keeps clinical and handoff protections",async()=>{
 const fs=require("node:fs"),vm=require("node:vm");
 const {resolveEngagedSingleServicePrice,isolatedVerifiedAmountQuestion,hasConflictingStaffPrice}=require("../src/utils/aiPricingIntentDecision");
 const source=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=source.indexOf("    let engagedPriceHistory = commercialHistory;");
 const end=source.indexOf('    const pricingDecision = ["shadow", "enabled"]',start);
 assert.ok(start>0&&end>start);
 const fragment=source.slice(start,end)+"\nreturn {flagged,reviewRequired,reviewType,priceQuery,engagedPriceCandidate};";
 const customerText="请问价格是多少？";
 const name="3D 小颜术";
 const history=[
   {...turn("user",name,4000)},
   {...turn("assistant",name+" 是我们的护理。主要想了解哪方面呢？",3000),pricingDeliveredBotMessage:true},
   {...turn("user","想了解这个",2000)},
   {...turn("assistant","你平日还是周末比较方便呢？",1000),pricingDeliveredBotMessage:true},
   {...turn("user",customerText,0)}
 ];
 async function run({category="information",evidence={pendingClinicalReview:false},urgentSafety=false,keywordReason=null,reviewRequired=true,languageReviewRequired=false,clinicalAcknowledgement=null}={}){
  const ctx={require:require("node:module").createRequire(require.resolve("../src/server.js")),contact:{needs_attention:false},commercialHistory:history,returningPricingHistory:null,currentPromotionEnquiry:false,aiPricingEnabled:true,
   clinicConfig:{businessType:"tcm_clinic",businessName:"Neutro Sense",services,serviceAliases,promotions,resultMedia:[]},
   text:customerText,flagged:true,reviewRequired,reviewType:category,bookingReady:false,keywordReason,urgentSafety,
   marketingStopQuestion:false,modelPricingIntent:{structured:true,outcome:"review_required",reviewType:category,promotionOption:null},
   modelPricingStage:null,languageReviewRequired,clinicalAcknowledgement,fixedAdFirstReply:null,numberedPricingSelection:null,
   scopedPackagePrice:null,twoTreatmentQuote:null,repeatVisitPriceReply:null,priceQuery:false,packageQuery:false,details:null,
   serviceQuery:false,serviceQuerySource:null,isActiveSafetyConcern:()=>false,isExplicitStaffRequest:()=>false,hasClinicalMediaRisk:()=>false,
   readRoutineReviewEvidence:async()=>evidence,resolveEngagedSingleServicePrice,isolatedVerifiedAmountQuestion,
   hasConflictingStaffPrice,resolveApprovedPricingAssessment,verifiedFirstReadableAd:false,acceptedStaffOffer:null,
   resolveDeliveredResultPrice:require("../src/utils/aiPricingIntentDecision").resolveDeliveredResultPrice,replyOverrideAudit:{note(){}}};
  return vm.runInNewContext("(async()=>{"+fragment+"})()",ctx);
 }
 const recovered=await run();
 assert.equal(recovered.flagged,false);
 assert.equal(recovered.reviewRequired,false);
 assert.equal(recovered.priceQuery,true);
 assert.equal(recovered.engagedPriceCandidate.prices[0].price,"RM388");
 const pending=await run({evidence:{pendingClinicalReview:true}});
 assert.equal(pending.flagged,false);
 assert.equal(pending.engagedPriceCandidate.clinicalHistory,true);
 for(const options of [{category:"clinical"},{urgentSafety:true},{keywordReason:"handoff"},{reviewRequired:false},
   {evidence:null},{languageReviewRequired:true},{clinicalAcknowledgement:"Clinical assessment pending"}]){
  const blocked=await run(options);
  assert.equal(blocked.flagged,true,JSON.stringify(options));
  assert.equal(blocked.engagedPriceCandidate,null,JSON.stringify(options));
 }
});


test("Longer generic fee questions distinguish a separate complimentary assessment from established paid treatment",()=>{
 const {unresolvedIntroAssessmentPriceReference,ambiguousAssessmentOrTreatmentFeeReply}=require("../src/utils/complimentaryAssessmentExperience");
 for(const [question,language,intro] of [
  ["请问价格是多少？","zh","我们可以安排免费的1对1体态评估+体验，正式疗程会另外收费。"],
  ["那样请问价格方面呢？","zh","先做1对1体态评估+体验，之后再决定正式护理疗程。"],
  ["What is the price?","en","Our 1-on-1 assessment and introductory experience is free. Full treatment is separate."],
  ["Berapa harga?","ms","Penilaian postur bersama sesi pengenalan adalah percuma. Rawatan penuh berasingan."],
 ]){
  const history=[turn("user","3D 小颜术",3000),{...turn("assistant",intro,1000),pricingDeliveredBotMessage:true},turn("user",question,0)];
  const input={customerText:question,conversationHistory:history,services,serviceAliases,enabled:true,now};
  assert.equal(unresolvedIntroAssessmentPriceReference(input),true,question);
  const clarification=ambiguousAssessmentOrTreatmentFeeReply(question,history,language);
  assert.match(clarification,language==="zh"?/免费/u:language==="ms"?/percuma/u:/free/u);
  assert.doesNotMatch(clarification,/RM388/u);
  const staleLanguage=language==="zh"?"en":"zh";
  assert.match(ambiguousAssessmentOrTreatmentFeeReply(question,history,staleLanguage),
    language==="zh"?/免费/u:language==="ms"?/percuma/u:/free/u);
  assert.equal(unresolvedIntroAssessmentPriceReference({...input,enabled:false}),false);
  assert.equal(unresolvedIntroAssessmentPriceReference({...input,conversationHistory:history.map((t,i)=>i===1?{...t,pricingDeliveredBotMessage:false}:t)}),false);
 }
 const question="请问价格是多少？";
 const history=[turn("user","3D 小颜术",3000),{...turn("assistant","先安排中医师为你做1对1评估，了解你的整体状态，再进行体验。你这星期哪一天方便？",1000),pricingDeliveredBotMessage:true},turn("user",question,0)];
 assert.equal(unresolvedIntroAssessmentPriceReference({customerText:question,conversationHistory:history,enabled:true,services,serviceAliases,now}),false);
 const explicit="正式疗程价格是多少？";
 assert.equal(unresolvedIntroAssessmentPriceReference({customerText:explicit,conversationHistory:[...history.slice(0,-1),turn("user",explicit,0)],enabled:true,services,serviceAliases,now}),false);
});


test("Dec 2 pelvic contextual fee enquiry after result-count and weekend discussion",async()=>{
 const {resolveEngagedSingleServicePrice,isolatedVerifiedAmountQuestion}=require("../src/utils/aiPricingIntentDecision");
 const question="了解下你们收费如何";
 const entries=[
  ["user","骨盆调理"],
  ["assistant","我们的骨盆调理是主要针对骨盆、腰臀紧绷、体态平衡或产后体态的徒手调理项目～每次大约 30–40分钟 😊\n\n中医师会先帮你做一个1对1的体态评估+体验，了解整体体态后再看适合怎样安排。请问你主要是平时久坐腰酸、小腹突出，还是产后想调理体态呢？"],
  ["assistant","这个是我们顾客护理后的 Before & After 😊","https://example.test/result1"],
  ["assistant","再给你看一个顾客护理后的 Before & After 😊","https://example.test/result2"],
  ["user","请问这是多少次的效果？"],
  ["assistant","这两组照片都是单次护理后的视觉参考哦☺️ 不过每个人的骨盆基础和体态状态都不一样，实际变化会因人而异～你目前主要是想改善哪一方面的体态困扰呢？"],
  ["user","骨盆"],
  ["assistant","你平时是星期几或周末比较方便过来呢？\n我先帮你看看时间～"],
  ["user","六日 但这2个星期目前都不行"],
  ["assistant","没问题呀，完全理解 😊 那我们等你方便的时候再安排～如果你之后想过来做1对1体态评估+体验，随时跟我们说，我再帮你确认周末的时间哦 ❤️"],
  ["user",question]
 ];
 const aliases=[...serviceAliases,{alias:"骨盆",officialService:"骨盆调理"},{alias:"徒手调理",officialService:"徒手体态调理"},{alias:"产后",officialService:"产后调理"},{alias:"体态评估",officialService:"1对1体态评估"}];
 const history=entries.map(([role,content,image],i)=>({...turn(role,content,(entries.length-1-i)*1000),...(role==="assistant"?{pricingDeliveredBotMessage:true,verifiedOutboundImageUrl:image||null}:{})}));
 const opts={now,services:[...services,{name:"徒手体态调理"},{name:"产后调理"},{name:"1对1体态评估"}],serviceAliases:aliases,promotions,customerText:question,conversationHistory:history,complimentaryAssessmentExperienceEnabled:true};
 assert.equal(isolatedVerifiedAmountQuestion(question),true);
 const d=resolveEngagedSingleServicePrice(opts);
 assert.equal(d?.treatment,"骨盆调理");
 assert.deepEqual(d?.prices.map(p=>p.price),["RM388","RM268"]);
 const approved=resolveApprovedPricingAssessment({...opts,mode:"enabled",aiDecision:d});
 assert.equal(approved.reason,"approved");
 const quote=ensureVerifiedPriceReply({...opts,reply:"Let me check.",treatment:d.treatment,pricingDecision:approved.decision,priceRequested:true,priceOnlyResponse:true,language:"zh"});
 assert.match(quote.reply,/RM388/u);
 assert.match(quote.reply,/RM268/u);
 const media=await resolvePricePromotionForReply({...opts,aiPricingEnabled:true,pricingDecision:approved.decision,treatment:d.treatment,verifiedServiceFromText:d.treatment,textSendSucceeded:true,contactId:1,wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>false,now:new Date(now)});
 assert.equal(media?.packages?.length,2);
 for(const [index,patch] of [[0,{content:"9D 逆龄抗衰"}],[3,{verifiedOutboundImageUrl:null}],[6,{content:"我想换成9D"}],[8,{content:"取消预约，不想做了"}]]){
  const modified=history.map((t,i)=>i===index?{...t,...patch}:t);
  assert.equal(resolveEngagedSingleServicePrice({...opts,conversationHistory:modified}),null,JSON.stringify(patch));
 }
 assert.equal(resolveEngagedSingleServicePrice({...opts,promotions:[]}),null);
});

test("Generic fee enquiry retains a distinct complimentary offer unless the visit reminder is demonstrably deferred",()=>{
 const {unresolvedIntroAssessmentPriceReference}=require("../src/utils/complimentaryAssessmentExperience");
 const {isolatedVerifiedAmountQuestion,resolveEngagedSingleServicePrice}=require("../src/utils/aiPricingIntentDecision");
 const q="了解下你们收费如何";
 const base=[turn("user","骨盆调理",3000),{...turn("assistant","我们的1对1体态评估+体验是免费的，正式护理另收费。",1000),pricingDeliveredBotMessage:true},turn("user",q,0)];
 const opts={now,services,serviceAliases,promotions,customerText:q,conversationHistory:base,enabled:true,complimentaryAssessmentExperienceEnabled:true};
 assert.equal(isolatedVerifiedAmountQuestion(q),true);
 assert.equal(unresolvedIntroAssessmentPriceReference(opts),true);
 assert.equal(resolveEngagedSingleServicePrice(opts),null);
});


test("Dec 6: repeat price after a verified staff clarification and a whole-body discussion",async()=>{
 const name="脉冲波调理", offer=promo(name,388);
 const sv=[...services,{name}];
 const aliases=[...serviceAliases,{alias:"Pulse Wave",officialService:name}];
 const bot=(content,ms)=>({...turn("assistant",content,ms),pricingDeliveredBotMessage:true});
 const staff={...turn("assistant","[Verified STAFF message] Yes for full body",5000),pricingStaffAuthored:true,pricingVerifiedStaffText:true};
 const prior=[turn("user","Whole body body confouring",12000),
   bot("Pulse Wave conditioning is actually a whole-body care session. Are there particular areas you'd like to pay extra attention to?",10000),staff,
   turn("user","All",4000)];
 const first="Whats the price again";
 const second="Price";
 const repeats=[...prior,turn("user",first,3000),bot("Got it! Since Pulse Wave is already a whole-body care session, our TCM practitioner will cover the full body. Would you like to check out a day to come in?",2000),bot("Would weekdays or weekends be more convenient for you?",1000)];
 const {isStandalonePriceQuestion}=require("../src/utils/customerEnquiryEvidence");
 const {hasCurrentPriceAmountRequest}=require("../src/utils/aiPricingIntentDecision");
 for(const [current,history] of [[first,prior],[second,repeats]]){
   assert.equal(isStandalonePriceQuestion(current),true);
   assert.equal(hasCurrentPriceAmountRequest(current),true);
   const opts=args(current,name,{services:sv,serviceAliases:aliases,promotions:[offer],conversationHistory:[...history,turn("user",current,0)]});
   for(const treatment of [name,null]){
     const input={...opts,modelIntent:{...opts.modelIntent,treatment,priceQuery:true}};
     const decision=resolveModelLedPricingDecision(input);
     assert.equal(decision?.treatment,name,current);
     assert.equal(decision?.prices[0]?.price,"RM388");
     const approval=resolveApprovedPricingAssessment({...input,mode:"enabled",aiDecision:decision});
     assert.equal(approval.reason,"approved");
     const result=ensureVerifiedPriceReply({...input,reply:"Would weekdays or weekends be more convenient?",pricingDecision:approval.decision,treatment:name,priceRequested:true,language:"en",preserveNaturalReply:true});
     assert.match(result.reply,/RM388/);
     assert.doesNotMatch(result.reply,/Which treatment/iu);
     const mediaInput={...input,aiPricingEnabled:true,pricingDecision:approval.decision,treatment:name,verifiedServiceFromText:name,textSendSucceeded:true,contactId:1,wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>false,now:new Date(now)};
     assert.equal((await resolvePricePromotionForReply({...mediaInput,needsAttention:false}))?.packages?.length,1);
     assert.equal(await resolvePricePromotionForReply({...mediaInput,needsAttention:true}),null);
   }
 }
 // Arbitrary short statements cannot become a scope answer for a missing model treatment.
 for(const unrelated of ["I need a refund","My car broke down","I want to ask about my insurance"]){
   const input=args(first,name,{services:sv,serviceAliases:aliases,promotions:[offer],conversationHistory:[...prior.slice(0,-1),turn("user",unrelated,4000),turn("user",first,0)]});
   input.modelIntent={...input.modelIntent,treatment:null};
   assert.equal(resolveModelLedPricingDecision(input),null,unrelated);
 }
 const blocked=[{...staff,pricingVerifiedStaffText:false},{...staff,content:"[Verified STAFF message] 3D 小颜术"},{...staff,content:"[Verified STAFF message] RM999"},{...staff,content:"[Verified STAFF message] message deleted"}];
 for(const bridge of blocked){
   const input=args(first,name,{services:sv,serviceAliases:aliases,promotions:[offer],conversationHistory:[prior[0],prior[1],bridge,prior[3],turn("user",first,0)]});
   assert.equal(resolveModelLedPricingDecision(input),null,bridge.content);
 }
 for(const current of ["How many sessions again?","How much time again?","Price too high","My budget is RM388"]){assert.equal(isStandalonePriceQuestion(current),false,current);}
});

test("explicit named price question recovers missing AI metadata without relaxing contextual proof",()=>{
 const current="骨盆调理多少钱？";
 const a=args(current,"骨盆调理");
 a.modelIntent={...a.modelIntent,priceQuery:false,treatment:null};
 const decision=resolveModelLedPricingDecision(a);
 assert.equal(decision?.treatment,"骨盆调理");
 assert.deepEqual(decision?.prices.map(p=>p.price),["RM388","RM268"]);
 assert.equal(resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:decision}).reason,"approved");
 for(const text of ["骨盆调理多久？","不要报价","How much is the deposit?","Hi"]){
  const b=args(text,"骨盆调理",{modelIntent:a.modelIntent});
  assert.equal(resolveModelLedPricingDecision(b),null,text);
 }
 const ambiguous=args("Price?","骨盆调理",{modelIntent:a.modelIntent});
 ambiguous.conversationHistory=[turn("user","Hi",2000),turn("assistant","骨盆调理 or 3D 小颜术",1000),turn("user","Price?",0)];
 assert.equal(resolveModelLedPricingDecision(ambiguous),null);
 const repeat={...a,modelIntent:{...a.modelIntent,pricingStage:"subsequent_session"}};
 assert.equal(resolveModelLedPricingDecision(repeat),null);
});

test("named treatment price after routine introductory assessment, including common spelling",()=>{
 const {unresolvedIntroAssessmentPriceReference,verifiedRoutineAssessmentPriceService}=require("../src/utils/complimentaryAssessmentExperience");
 const sv=[...services,{name:"1对1体态评估"},{name:"产后调理"}];
 const aliases=[...serviceAliases,{alias:"骨盆",officialService:"骨盆调理"},{alias:"体态评估",officialService:"1对1体态评估"},{alias:"产后",officialService:"产后调理"}];
 const current="价格？",name="骨盆调理";
 const bot={...turn("assistant","了解～关于骨盆和体态调理，我们主要是用纯手法进行调理的哦 😊 比较多顾客会因为久坐腰酸、腰臀紧绷、小腹凸出或产后体态改变来了解。\n\n中医师会先帮你做一个1对1的体态评估+体验，再根据你的情况看怎样调理最合适 ❤️ 你目前主要是觉得腰臀酸紧、小腹比较明显，还是产后调理呢？",1000),pricingDeliveredBotMessage:true};
 const input=args(current,name,{services:sv,serviceAliases:aliases,enabled:true,complimentaryAssessmentExperienceEnabled:true,conversationHistory:[turn("user","盘骨",2000),bot,turn("user",current,0)]});
 assert.equal(verifiedRoutineAssessmentPriceService(input),name);
 for(const separator of ["❤","❤️","❤︎","。","😊"]){
   const history=[input.conversationHistory[0],{...bot,content:bot.content.replace("❤️",separator)},input.conversationHistory[2]];
   assert.equal(verifiedRoutineAssessmentPriceService({...input,conversationHistory:history}),name,separator);
 }
 assert.equal(unresolvedIntroAssessmentPriceReference(input),false);
 const d=resolveModelLedPricingDecision(input);
 assert.equal(d?.treatment,name);
 assert.deepEqual(d?.prices?.map(x=>x.price),["RM388","RM268"]);
 for(const copy of ["我们的1对1体态评估+体验是免费的，正式护理另收费。","骨盆调理之外也有独立的1对1体态评估+体验。"]){
   const opts={...input,conversationHistory:[input.conversationHistory[0],{...bot,content:copy},input.conversationHistory[2]]};
   assert.equal(unresolvedIntroAssessmentPriceReference(opts),true);
 }
});
test("price-only repair does not append orphaned greeting or unrequested draft fragments",()=>{
 const input=args("Hi wanted to check with you on your price for pelvic adjustment, would you be able to share me? Thanks","骨盆调理",{serviceAliases:[...serviceAliases,{alias:"pelvic adjustment",officialService:"骨盆调理"}]});
 const decision=resolveModelLedPricingDecision(input);
 assert.ok(decision);
 const result=ensureVerifiedPriceReply({...input,treatment:decision.treatment,pricingDecision:decision,priceRequested:true,aiFirstReplyAuthority:true,preserveNaturalReply:true,language:"en",reply:"Hi!\nFor our pelvic adjustment, we have these promotional packages available:\nPackage A RM999\nIncludes pelvic adjustment and posture alignment.\nOur practitioner will first assess your posture and concerns.\nAre you looking to address any specific concerns?"});
 assert.match(result.reply,/RM388/);assert.match(result.reply,/RM268/);assert.doesNotMatch(result.reply,/RM999|Hi!|Are you looking|Includes pelvic/);assert.match(result.reply,/Our practitioner will first assess your posture and concerns\./);
});


test("engaged concern choice on Pulse Wave produces verified pricing without a named customer treatment",async()=>{
 const pulse="脉冲波调理",q="什么价格呢";
 const incident=require("./fixtures/neutroPricingIncidents20261212");
 const history=incident.engagedHistory(now);
 const a=args(q,pulse,{services:incident.services,serviceAliases:incident.serviceAliases,
  promotions:[...promotions,promo(pulse,388)],conversationHistory:history});
 for(const treatment of [pulse,null]){
   const d=resolveModelLedPricingDecision({...a,modelIntent:{...a.modelIntent,treatment}});
   assert.equal(d?.treatment,pulse,String(treatment));
   assert.equal(d.prices[0].price,"RM388");
   const approval=resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:d});
   assert.equal(approval.reason,"approved");
   const media=await resolvePricePromotionForReply({...a,aiPricingEnabled:true,pricingDecision:approval.decision,treatment:pulse,
     verifiedServiceFromText:pulse,textSendSucceeded:true,contactId:1,wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>false,now:new Date(now)});
   assert.equal(media?.packages?.length,1);
 }
 for(const kind of ["competing","competingPolitePrice","noEngagement","unverified","clinical","wrongModel","notPrice"]){
   const b={...a,conversationHistory:history.map(t=>({...t})),modelIntent:{...a.modelIntent}};
   if(kind==="competing"||kind==="competingPolitePrice")b.conversationHistory[5].content+=" 或者我们还有骨盆调理。";
   if(kind==="competingPolitePrice")b.customerText=b.conversationHistory.at(-1).content="请问什么价格？";
   if(kind==="noEngagement")b.conversationHistory[6].content="谢谢";
   if(kind==="unverified")b.conversationHistory[5].pricingDeliveredBotMessage=false;
   if(kind==="clinical")b.conversationHistory[6].content="我怀孕了";
   if(kind==="wrongModel")b.modelIntent.treatment="骨盆调理";
   if(kind==="notPrice")b.customerText=b.conversationHistory.at(-1).content="多久？";
   assert.equal(resolveModelLedPricingDecision(b),null,kind);
 }
});

test("first-inbound two-clause ad price and location requires fresh unique creative and complete customer scope",()=>{
 const q="Where is your location ?\nHow much per section ?",name=services[0].name;
 const {splitPriceLocationQuestion}=require("../src/utils/verifiedPricingBusinessFacts");
 assert.deepEqual(splitPriceLocationQuestion(q),{locationText:"Where is your location ?",priceText:"How much per section ?"});
 const incident=require("./fixtures/neutroPricingIncidents20261212");
 const a=args(q,name,{services:incident.services,serviceAliases:incident.serviceAliases,conversationHistory:[turn("user",q,0)],priceQuery:true,treatment:name,allowVerifiedAdPricing:true,
  metaAdContext:incident.normalizedAd({promotions,now})});
 assert.equal(a.metaAdContext?.serviceHint,name);
 const d=resolveAiPricingDecision(a);
 assert.equal(d?.source,"meta_ad");assert.equal(d.treatment,name);
 assert.equal(resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:d}).reason,"approved");
 for(const kind of ["noAd","expiredAd","ambiguous","untrusted","extraQuestion","deposit","notPrice","history"]){
   const b={...a,metaAdContext:{...a.metaAdContext},conversationHistory:[...a.conversationHistory]};
   if(kind==="noAd")b.metaAdContext=null;
   if(kind==="expiredAd")b.metaAdContext.attributedAt=new Date(now-30*86400000).toISOString();
   if(kind==="ambiguous")b.metaAdContext.body+=" 9D 逆龄抗衰";
   if(kind==="untrusted")b.metaAdContext.serviceHintSource="crm";
   if(kind==="extraQuestion")b.customerText=q+"\nDoes it hurt?";
   if(kind==="deposit")b.customerText="Where is your location?\nHow much deposit?";
   if(kind==="notPrice")b.customerText="Where is your location?\nHow long?";
   if(b.customerText!==q)b.conversationHistory=[turn("user",b.customerText,0)];
   if(kind==="history")b.conversationHistory.unshift(turn("user","9D 逆龄抗衰",1000));
   const candidate=resolveAiPricingDecision(b);
   assert.notEqual(candidate?.source,"meta_ad",kind);
 }
});


test("treatment outcome is not permission to quote even when model marks a price or package request",async()=>{
 const {isTreatmentOutcomeOnly}=require("../src/utils/aiPricingIntentDecision");
 const valid=resolveModelLedPricingDecision(args("What would I be paying?","骨盆调理"));
 assert.ok(valid);
 for(const current of ["我骨盆很大，想收小","我想改善体态","我想瘦脸","I want my hips to look smaller","I want to improve my posture","Saya nak kecilkan pinggul"]){
  const a=args(current,"骨盆调理",{allowOfferEnquiries:true});
  assert.equal(isTreatmentOutcomeOnly(current),true,current);
  for(const metadata of [{priceQuery:true,packageQuery:false},{priceQuery:false,packageQuery:true}]){
   const modelIntent={...a.modelIntent,...metadata};
   assert.equal(resolveModelLedPricingDecision({...a,modelIntent}),null,current);
   const approved=resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:{...valid,type:metadata.priceQuery?"price":"package_options"}});
   assert.equal(approved.decision,null,current);
   assert.equal(approved.reason,"noncommercial_treatment_outcome");
   assert.equal(await resolvePricePromotionForReply({...a,aiPricingEnabled:true,pricingDecision:approved.decision,
    treatment:"骨盆调理",verifiedServiceFromText:"骨盆调理",textSendSucceeded:true,contactId:1,
    wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>false,now:new Date(now)}),null,current);
  }
 }
 for(const current of ["What would I be paying?","那我要准备多少预算呢？","Berapa perlu saya sediakan?","我想收小骨盆，多少钱？","I want to improve my posture. What would I be paying?","Saya nak kecilkan pinggul, berapa harga?"]){
  assert.equal(isTreatmentOutcomeOnly(current),false,current);
  const decision=resolveModelLedPricingDecision(args(current,"骨盆调理"));
  assert.equal(decision?.treatment,"骨盆调理",current);
 }
});

test("actual server clears rejected outcome metadata before staff conflict and price formatting",()=>{
 const fs=require("node:fs"),vm=require("node:vm");
 const {isTreatmentOutcomeOnly}=require("../src/utils/aiPricingIntentDecision");
 const source=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=source.indexOf("    const futureOfferPermissionOnly =");
 const end=source.indexOf("    const selectedPricingApproval =",start);
 assert.ok(start>0&&end>start);
 for(const [text,legacy,expected] of [["我骨盆很大，想收小",null,false],["我骨盆很大，想收小",{source:"customer_price_clarification"},true],["我想收小骨盆，多少钱？",null,true],["Hi～想了解 Neutro Sense TCM 9D 护理，有后续配套和优惠可以 WhatsApp 发我 😊",null,false],["9D 护理多少钱？以后有优惠发我看看",null,true]]){
  const ctx={text,require:path=>require(path.replace("./utils/","../src/utils/")),aiPricingEnabled:true,isTreatmentOutcomeOnly,legacyPricingApproval:{decision:legacy},
    semanticPricingApproval:null,twoTreatmentQuote:null,priceQuery:true,packageQuery:true,modelPricingStage:"first_trial",
    modelPricingIntent:{structured:true,priceQuery:true,packageQuery:true,promotionOption:"Package A",treatment:"骨盆调理",serviceQuery:true},rejectedModelPricing:true};
  vm.runInNewContext(source.slice(start,end),ctx);
  assert.equal(ctx.priceQuery,expected,text);assert.equal(ctx.packageQuery,expected,text);
  assert.equal(ctx.modelPricingIntent.serviceQuery,true);
  assert.equal(ctx.modelPricingIntent.treatment,"骨盆调理");
  if(!expected){assert.equal(ctx.rejectedModelPricing,false);assert.equal(ctx.modelPricingIntent.promotionOption,null);}
 }
});


test("production 29721: future promotion permission cannot restore a quote or erase a complete ordinary answer",()=>{
 const current="Hi～想了解 Neutro Sense TCM 9D 护理，有后续配套和优惠可以 WhatsApp 发我 😊";
 const a=args(current,"9D 逆龄抗衰",{allowOfferEnquiries:true,conversationHistory:[turn("user",current,0)]});
 const {hasFuturePromotionPermissionWithoutPrice}=require("../src/utils/customerEnquiryEvidence");
 const {isSafeUnquotedReply}=require("../src/utils/verifiedPriceReply");
 assert.equal(hasFuturePromotionPermissionWithoutPrice(current),true);
 assert.equal(hasCustomerRequestedPriceReply({customerText:current,allowOfferEnquiries:true}),false);
 const forged={treatment:"9D 逆龄抗衰",type:"price",prices:[{name:"Main offer",price:"RM488"}]};
 assert.equal(resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:forged}).reason,"future_offer_permission_only");
 const answer="9D 护理会根据个人情况进行评估。";
 const opts={...a,treatment:forged.treatment,pricingDecision:forged,priceRequested:true,
   aiFirstReplyAuthority:true,preserveNaturalReply:true,language:"zh"};
 assert.equal(isSafeUnquotedReply(answer),true);
 assert.deepEqual(ensureVerifiedPriceReply({...opts,reply:answer}),{reply:answer,restored:false});
 for(const sep of ["\n",""]){
   const result=ensureVerifiedPriceReply({...opts,reply:answer+sep+"目前优惠价 RM488。"});
   assert.equal(result.reply,answer);
   assert.equal(result.retainedModelText,answer);
   assert.equal(result.verifiedQuote,undefined);
 }
 const mixed="9D 护理多少钱？以后有优惠发我看看";
 assert.equal(hasFuturePromotionPermissionWithoutPrice(mixed),false);
 assert.equal(hasCustomerRequestedPriceReply({customerText:mixed,allowOfferEnquiries:true}),true);
});
