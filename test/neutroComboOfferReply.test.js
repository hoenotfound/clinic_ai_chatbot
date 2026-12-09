"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  resolveNeutroComboOfferReply, resolveNeutroComboMediaPricingDecision,
} = require("../src/utils/neutroComboOfferReply");
const { resolvePricePromotionForReply } = require("../src/utils/pricePromotionTrigger");

const now=Date.now();
const turn=(role,content,s=0)=>({role,content,pricingCreatedAtMs:now-s*1000});
const services=[{name:"3D 小颜术"},{name:"9D 逆龄抗衰"},{name:"3D + 9D 组合"}];
const serviceAliases=[
 {alias:"3D",officialService:"3D 小颜术"},
 {alias:"9D",officialService:"9D 逆龄抗衰"},
 {alias:"3D+9D",officialService:"3D + 9D 组合"},
];
const combo={name:"9D + 3D 组合限时优惠",linkedService:"3D + 9D 组合",
 sendOnPriceQuery:true,validFrom:"2000-01-01",validUntil:"2999-12-31",
 pricing:{currency:"MYR",offer:688},
 caption:"9D + 3D 组合限时优惠: RM688",
 followUpMessage:"组合体验价只需 RM688，另免费送你 1 小时经络穴位按摩"};
const promotions=[combo];
function check(text,session,extra={}){
 return resolveNeutroComboOfferReply({customerText:text,session,services,
   serviceAliases,promotions,now,language:"zh",...extra});
}

test("customer naming both therapies receives a combo suggestion only after verified individual quote",()=>{
 const session=[turn("user","9d",240),turn("assistant","9D RM488",235),
   turn("user","3d的多少钱？",180)];
 assert.equal(check("3d的多少钱？",session),null);
 const result=check("3d的多少钱？",session,{verifiedIndividualQuote:true});
 assert.equal(result?.mode,"suggestion");
 assert.match(result.reply,/RM688/u);
});
test("explicit joint-price question quotes the verified combo",()=>{
 for(const text of ["3D+9D组合多少钱？","3D和9D一起做多少钱？"]){
   const result=check(text,[turn("user",text,60)]);
   assert.equal(result?.mode,"direct");
   assert.match(result.reply,/RM688/u);
 }
});
test("general interest, unrelated price and a rejected combo do not trigger pricing",()=>{
 for(const text of ["我想了解3D和9D","9d多少钱","3D 和 9D 分别多少钱？不要组合"]){
   const result=check(text,[turn("user",text,60)],{verifiedIndividualQuote:true});
   assert.equal(result,null,text);
 }
});
test("expired, contradictory or duplicated campaigns fail closed",()=>{
 const text="3D+9D组合多少钱？",session=[turn("user",text,60)];
 assert.equal(check(text,session,{promotions:[{...combo,validUntil:"2020-01-01"}]}),null);
 assert.equal(check(text,session,{promotions:[{...combo,pricing:{currency:"MYR",offer:999}}]}),null);
 assert.equal(check(text,session,{promotions:[combo,{...combo}]}),null);
});
test("unverified timestamps and staff turns do not authorize an offer",()=>{
 const text="3d多少钱";
 const session=[turn("user","9d",220),turn("assistant","9D RM488",200),turn("user",text,100)];
 const missing=[...session];missing[0]={...missing[0],pricingCreatedAtMs:null};
 assert.equal(check(text,missing,{verifiedIndividualQuote:true}),null);
 const staff=[...session];staff[1]={...staff[1],pricingStaffAuthored:true};
 assert.equal(check(text,staff,{verifiedIndividualQuote:true}),null);
});
test("English and Malay messages are localized",()=>{
 const text="3D+9D combo price?";
 assert.match(check(text,[turn("user",text,100)],{language:"en"})?.reply||"",/RM688/u);
 assert.match(check(text,[turn("user",text,100)],{language:"ms"})?.reply||"",/RM688/u);
});

test("a previous combo refusal prevents offering it again",()=>{
 const current="3d的多少钱？";
 const session=[turn("user","9d",260),turn("assistant","9D RM488",245),
   turn("user","不要组合，我要分开看",220),
   turn("assistant","好的，分开了解",200),
   turn("user",current,80)];
 assert.equal(check(current,session,{verifiedIndividualQuote:true}),null);
});

test("the existing Neutro combo promotion can be verified from consistent RM688 copy",()=>{
 const current="3D+9D组合多少钱？";
 const liveShaped={...combo,pricing:null,
   caption:"✨ 9D + 3D 组合限时优惠: RM688",
   followUpMessage:"Hi～组合体验价只需 RM688！还额外免费送你 1 小时经络穴位按摩！",
   mediaTranslations:{en:{caption:"9D + 3D Limited-Time Combo Offer: RM688"}},
   followUpTranslations:{en:"Includes meridian massage"}};
 const result=check(current,[turn("user",current,60)],{promotions:[liveShaped]});
 assert.equal(result?.mode,"direct");
 assert.match(result?.reply||"",/RM688/u);
});

test("separate price wording cannot be mistaken for an explicit combo quote",()=>{
 const queries=["3D+9D 分开多少钱？","3D+9D分别多少钱？",
   "3D+9D separately how much?", "3D+9D masing-masing individually price?"];
 for(const text of queries) {
   const decision=check(text,[turn("user",text,40)]);
   assert.notEqual(decision?.mode,"direct",text);
 }
});

test("both-treatment price enquiry quotes the two verified trials and the combo together",()=>{
 const current="3D和9D多少钱？";
 const standalone=[
   {name:"3D 小颜术 First Trial",linkedService:"3D 小颜术",
     sendOnPriceQuery:true,validFrom:"2000-01-01",validUntil:"2999-12-31",
     pricing:{currency:"MYR",offer:488,normal:888},
     caption:"3D First Trial 优惠价 RM488",imageUrl:"https://example.test/3d.png"},
   {name:"9D 逆龄抗衰 First Trial",linkedService:"9D 逆龄抗衰",
     sendOnPriceQuery:true,validFrom:"2000-01-01",validUntil:"2999-12-31",
     pricing:{currency:"MYR",offer:488,normal:1288},
     caption:"9D First Trial 优惠价 RM488",imageUrl:"https://example.test/9d.png"},
 ];
 const result=check(current,[turn("user",current,60)],{promotions:[...standalone,combo]});
 assert.equal(result?.mode,"direct");
 assert.match(result.reply,/3D 和 9D 分开体验/u);
 assert.equal((result.reply.match(/RM488/gu)||[]).length,2);
 assert.equal((result.reply.match(/RM688/gu)||[]).length,1);
 assert.equal(result.mediaAllowed,false);
 const {comboDraftMatches}=require("../src/utils/verifiedSpecialReply");
 const natural="3D First Trial RM488\n9D First Trial MYR 488.00\n3D + 9D 组合目前优惠价 RM688";
 assert.equal(comboDraftMatches(natural,result),true);
 for(const wrong of [natural.replace("9D First Trial MYR 488.00","9D First Trial RM688"),natural.replace("3D First Trial","3D"),natural.replace("3D First Trial RM488","❌ 3D First Trial RM488")])assert.equal(comboDraftMatches(wrong,result),false,wrong);
 const mediaDecision=resolveNeutroComboMediaPricingDecision({comboOfferDecision:result,promotions:[...standalone,{...combo,imageUrl:"https://example.test/combo.png"}],customerText:current,session:[turn("user",current,60)],reply:natural,now});
 assert.equal(mediaDecision,null);
});

test("customer refusing one treatment is never sold the combination",()=>{
 for(const current of [
   "我只想做9D，3D不要，多少钱？",
   "不要3D，9D多少钱？",
   "Only 9D, not 3D. What is the price?",
   "只要3D不要9D，多少钱",
 ]) {
   assert.equal(check(current,[turn("user",current,60)],{
     verifiedIndividualQuote:true
   }),null,current);
 }
});


const mediaCombo={...combo,
 imageUrl:"https://da-chatbot-neutro-sense-tcm.onrender.com/promo-images/22",
 caption:"✨ 9D + 3D 组合限时优惠: RM688"};
const comboQuery="3D+9D组合多少钱？";
const comboSession=[turn("user",comboQuery,30)];
function comboMedia(promos=[mediaCombo],text=comboQuery,session=comboSession,extra={}){
 const decision=check(text,session,{promotions:promos});
 const pricingDecision=resolveNeutroComboMediaPricingDecision({
   comboOfferDecision:decision,promotions:promos,customerText:text,
   session,reply:decision?.reply,now,...extra
 });
 return {decision,pricingDecision};
}
async function selectMedia({promos=[mediaCombo],text=comboQuery,session=comboSession,
 overrides={},recentlySent=false,unconfirmed=false,replyOverride}={}){
 const {decision,pricingDecision}=comboMedia(promos,text,session,{
   ...(replyOverride!==undefined?{reply:replyOverride}:{})
 });
 const reasons=[];
 const selected=await resolvePricePromotionForReply({
   priceQuery:true,packageQuery:false,
   aiPricingEnabled:true,pricingDecision,
   treatment:pricingDecision?.treatment,
   verifiedServiceFromText:pricingDecision?.treatment,
   customerText:text,conversationHistory:session,
   services,serviceAliases,promotions:promos,
   flagged:false,bookingReady:false,keywordReason:null,needsAttention:false,
   textSendSucceeded:true,language:"zh",contactId:8880,
   wasPromoRecentlySent:async()=>recentlySent,
   hasUnconfirmedMediaDelivery:async()=>unconfirmed,
   onSkip:reason=>reasons.push(reason),
   ...overrides,
 });
 return {decision,pricingDecision,selected,reasons};
}
test("verified RM688 combo selects exactly its approved picture through normal promotion guard",async()=>{
 const {pricingDecision,selected}=await selectMedia();
 assert.equal(pricingDecision?.source,"verified_neutro_combo_image");
 assert.equal(pricingDecision?.prices?.length,1);
 assert.equal(selected?.promotion.linkedService,"3D + 9D 组合");
 assert.equal(selected?.packages?.length,1);
 assert.ok(selected.packages[0].imageUrl.endsWith("/promo-images/22"));
 assert.match(selected.packages[0].caption,/RM688/u);
});
test("combo image is not authorized for absent, mismatched or unverified offer",()=>{
 assert.equal(comboMedia([{...mediaCombo,imageUrl:""}]).pricingDecision,null);
 assert.equal(comboMedia([{...mediaCombo,pricing:{currency:"MYR",offer:999}}]).pricingDecision,null);
 assert.equal(comboMedia([mediaCombo,{...mediaCombo}]).pricingDecision,null);
 const good=comboMedia();
 const unquoted=resolveNeutroComboMediaPricingDecision({
   comboOfferDecision:good.decision,promotions:[mediaCombo],
   customerText:comboQuery,session:comboSession,
   reply:"We will check your price",now
 });
 assert.equal(unquoted,null);
});
test("combo price image respects accepted text, duplicate and uncertain delivery",async()=>{
 for (const [name,opts,expected] of [
   ["text rejected",{overrides:{textSendSucceeded:false}},"text_not_accepted"],
   ["staff reviewing",{overrides:{needsAttention:true}},"staff_review_or_takeover"],
   ["booking ready",{overrides:{bookingReady:true}},"booking_ready"],
   ["clinical review",{overrides:{flagged:true}},"safety_or_review"],
   ["already sent",{recentlySent:true},"all_graphics_already_sent"],
   ["unconfirmed Meta receipt",{unconfirmed:true},"unconfirmed_media_delivery"],
 ]) {
   const {selected,reasons}=await selectMedia(opts);
   assert.equal(selected,null,name);
   assert.ok(reasons.includes(expected),name+" / "+reasons);
 }
});
test("combo image never sends for customer refusal or ordinary 9D-only prices",async()=>{
 for(const text of ["3D+9D组合多少钱？不要组合","9D多少钱？","只要9D不要3D，多少钱？"]){
   const session=[turn("user",text,30)];
   assert.equal(comboMedia([mediaCombo],text,session).pricingDecision,null,text);
 }
});


test("combo media authorization follows validated promotion facts rather than exact wording",()=>{
  for(const draft of [
    "3D + 9D 组合目前优惠价 MYR 688.00 😊",
    "If you'd like to experience both 3D and 9D together, our current combo is only RM688 ya 😊",
    "Harga promosi kombo 3D + 9D sekarang hanya RM688",
  ]) assert.equal(comboMedia([mediaCombo],comboQuery,comboSession,{reply:draft}).pricingDecision?.treatment,"3D + 9D 组合",draft);
  for(const draft of [
    "3D RM688",
    "The 3D + 9D combo is not RM688",
    "The 3D + 9D combo is RM688 each",
    "The 3D + 9D combo is RM688 plus a free ultrasound",
    "The 3D + 9D combo is RM6880",
  ]) assert.equal(comboMedia([mediaCombo],comboQuery,comboSession,{reply:draft}).pricingDecision,null,draft);
});

test("equivalent currency formatting prevents repeating a previous combo suggestion",()=>{
  const current="3d的多少钱？";
  for(const amount of ["MYR 688.00","马币688","RM 6️⃣8️⃣8️⃣"]){
    const session=[turn("user","9d",260),turn("assistant","9D RM488",245),
      turn("assistant","3D + 9D combo "+amount,200),turn("user",current,80)];
    assert.equal(check(current,session,{verifiedIndividualQuote:true}),null,amount);
  }
});


// A shared promotion is deliberately configured rather than inferred from
// equal prices or image reuse. All original independent-offer tests above
// remain unchanged.
const sharedCampaign = [
  "3D 小颜术", "9D 逆龄抗衰", "3D + 9D 组合"
].map((linkedService,i)=>({
  name: i===2 ? "3D + 9D combo" : linkedService+" First Trial",
  linkedService, sharedOfferKey:"facial-seasonal-shared-test",
  sendOnPriceQuery:true, validFrom:"2000-01-01",validUntil:"2999-12-31",
  pricing:{currency:"MYR",offer:488,normal:1688},
  caption:"3D + 9D BUY 1 FREE 1; Special price RM488",
  followUpMessage:"优惠价 RM488，包含两项护理",
  imageUrl:"https://example.test/shared.jpg",
}));
const {verifiedSharedFacialOffer,ensureVerifiedPriceReply}=require("../src/utils/verifiedPriceReply");
const {resolveTwoTreatmentPriceReply}=require("../src/utils/priceConversationRecovery");

test("shared campaign resolves a total, only with explicit matching identity and all active offers",()=>{
 assert.equal(verifiedSharedFacialOffer(sharedCampaign,now)?.price,"RM488");
 const variants=[
   sharedCampaign.map(({sharedOfferKey,...p})=>p),
   sharedCampaign.slice(0,2),
   sharedCampaign.map((p,i)=>i===0?{...p,imageUrl:"https://example.test/different.jpg"}:p),
   sharedCampaign.map((p,i)=>i===0?{...p,pricing:{...p.pricing,offer:588}}:p),
   sharedCampaign.map((p,i)=>i===0?{...p,validUntil:"2001-01-01"}:p),
   sharedCampaign.map((p,i)=>i===0?{...p,mediaTranslations:{en:{caption:"Special price RM388"}}}:p),
 ];
 for(const v of variants) assert.equal(verifiedSharedFacialOffer(v,now),null);
});

test("each verified member's approved quote explicitly says the amount covers both in all three languages",()=>{
 for(const treatment of sharedCampaign.map(p=>p.linkedService)){
  for(const language of ["zh","en","ms"]){
   const current=treatment+" 多少钱？";
   const result=ensureVerifiedPriceReply({
    customerText:current,reply:treatment+" RM488",treatment,language,
    priceRequested:true,preserveNaturalReply:true,services,serviceAliases,
    promotions:sharedCampaign,now,
    pricingDecision:{source:"model_led_customer_context",treatment,prices:[{name:"Main offer",price:"RM488",afterVoucher:false}]},
   });
   assert.equal((result.reply.match(/RM488/g)||[]).length,1);
   assert.match(result.reply,/3D \+ 9D/u);
   assert.match(result.reply,/包含两项|both treatments together|kedua-dua rawatan bersama/u);
  }
 }
});

test("both-price and explicit combo questions produce one verified total and one shared graphic",()=>{
 for(const current of ["3D和9D多少钱？","3D+9D组合多少钱？","How much are 3D and 9D?"]){
  const session=[turn("user",current,60)];
  const result=check(current,session,{promotions:sharedCampaign});
  assert.equal(result?.mode,"direct",current);
  assert.equal(result?.mediaAllowed,true,current);
  assert.equal((result.reply.match(/RM488/g)||[]).length,1);
  assert.equal(result.individualPrices,undefined);
  const approved=resolveNeutroComboMediaPricingDecision({comboOfferDecision:result,promotions:sharedCampaign,customerText:current,session,reply:result.reply,now});
  assert.equal(approved?.treatment,"3D + 9D 组合");
  assert.equal(approved?.prices?.length,1);
 }
});

test("shared identity also prevents the separate-price recovery path quoting the amount twice",()=>{
 const current="3D 和 9D 分别多少钱？";
 const result=resolveTwoTreatmentPriceReply({customerText:current,session:[turn("user",current,60)],services,serviceAliases,promotions:sharedCampaign,language:"zh",now});
 assert.equal(result?.source,"verified_shared_facial_offer");
 assert.equal(result?.prices?.length,1);
 assert.equal((result.reply.match(/RM488/g)||[]).length,1);
});


test("returning customer requests current monthly promotion after delivered follow-ups, not a historical price",async()=>{
 const {resolveReturningCurrentOfferDecision,isGenericCurrentPromotionQuestion}=require("../src/utils/currentOfferEnquiry");
 const {resolveApprovedPricingAssessment}=require("../src/utils/approvedPricingDecision");
 const {hasCustomerRequestedPriceReply,shouldApplyModelLedPricing,shouldBlockRejectedModelPricing}=require("../src/utils/aiPricingIntentDecision");
 const {finalizePricingMediaAuthority}=require("../src/utils/finalPricingMediaAuthority");
 const q="这个月有什么优惠";
 const old=17*86400;
 const row=(role,content,age,extra={})=>({...turn(role,content,age),...extra});
 const bot=(content,age,extra={})=>row("assistant",content,age,{pricingDeliveredBotMessage:true,...extra});
 const follow=(content,age)=>row("assistant",content,age,{pricingDeliveredAssessmentFollowUp:true});
 const history=[
  row("user","Hi～想了解 Neutro Sense TCM 9D 护理，有后续配套和优惠可以 WhatsApp 发我 😊",old),
  bot("9D 是仪器类的脸部紧致提拉护理，一次大约 2 小时。你目前最想改善脸部哪一块呢？",old-5),
  follow("你之前想了解 9D 逆龄抗衰～你比较想了解过程，还是体验怎样安排？",old-7200),
  row("user","了解过程",old-7240),
  bot("9D护理一般大约2小时，你目前最想针对哪一块做改善呢？",old-7250),
  row("user","针对全部",old-7300),
  bot("如果想针对整脸做综合紧致提升，可以先了解9D护理过程。",old-7310),
  row("user","第一次体验是RM488.00过后过后是多少钱呢",old-7400),
  bot("你之前咨询的是9D 逆龄抗衰 😊 这项收费需要由门店同事确认。",old-7410),
  follow("跟你分享一位顾客的 9D 脸部护理心得 😊",16*86400),
  follow("如果你之后还想继续了解之前咨询的护理，随时回复我们就好 😊",11*86400),
  row("user",q,0)
 ];
 const input={customerText:q,conversationHistory:history,services,serviceAliases,promotions:sharedCampaign,allowOfferEnquiries:true,now};
 assert.equal(isGenericCurrentPromotionQuestion(q),true);
 assert.equal(hasCustomerRequestedPriceReply({customerText:q,allowOfferEnquiries:true}),true);
 const candidate=resolveReturningCurrentOfferDecision(input);
 assert.equal(candidate?.treatment,"9D 逆龄抗衰");
 assert.deepEqual(candidate?.prices?.map(p=>p.price),["RM488"]);
 const approval=resolveApprovedPricingAssessment({...input,mode:"enabled",aiDecision:candidate});
 assert.equal(approval.reason,"approved");
 assert.equal(approval.decision.sharedOfferKey,sharedCampaign[0].sharedOfferKey);
 assert.equal(shouldApplyModelLedPricing({mode:"enabled",legacyCandidate:candidate,legacyApproval:approval,semanticApproval:{decision:null},hasSpecialDecision:true}),false);
 assert.equal(shouldBlockRejectedModelPricing({mode:"enabled",modelIntent:{structured:true,outcome:"normal",packageQuery:true,treatment:"3D 小颜术"},legacyApproval:approval,semanticApproval:{decision:null},hasSpecialDecision:true,customerText:q}),false);
 const reply=ensureVerifiedPriceReply({...input,treatment:candidate.treatment,pricingDecision:approval.decision,
    reply:"你想先安排时间来让中医师做个脸部评估体验看看吗？",language:"zh",priceRequested:true,preserveNaturalReply:true,aiFirstReplyAuthority:true}).reply;
 assert.match(reply,/3D \+ 9D/);
 assert.match(reply,/RM488/);
 assert.match(reply,/包含两项/);
 assert.doesNotMatch(reply,/先安排时间/);
 const plan=finalizePricingMediaAuthority({...input,authorityRequired:true,approvedDecision:approval.decision,reply});
 assert.equal(plan.reason,null);
 const selected=await resolvePricePromotionForReply({...input,now:new Date(now),treatment:candidate.treatment,
    aiPricingEnabled:true,pricingDecision:plan.decision,verifiedServiceFromText:candidate.treatment,textSendSucceeded:true,
    contactId:1,language:"zh",wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>false});
 assert.equal(selected?.packages?.[0]?.imageUrl,sharedCampaign[0].imageUrl);
 const updatedCampaign=sharedCampaign.map(p=>({...p,pricing:{...p.pricing,offer:588},caption:"3D + 9D BUY 1 FREE 1; Special price RM588",followUpMessage:"优惠价 RM588，包含两项护理"}));
 assert.equal(resolveReturningCurrentOfferDecision({...input,promotions:updatedCampaign})?.prices?.[0]?.price,"RM588");
 assert.equal(resolveApprovedPricingAssessment({...input,promotions:updatedCampaign,mode:"enabled",aiDecision:candidate}).decision,null);
 for(const changed of [
  row("assistant","[Verified STAFF message] Please wait for our practitioner.",200,{pricingStaffAuthored:true}),
  row("user","我想换个疗程",200),
  row("user","不要再发优惠",200),
  row("user","我怀孕了，可以做吗？",200),
  bot("We also offer 3D separately.",200),
 ]){
  assert.equal(resolveReturningCurrentOfferDecision({...input,conversationHistory:[...history.slice(0,-1),changed,follow("随时回复我们",100),history.at(-1)]}),null,changed.content);
 }
 assert.equal(resolveReturningCurrentOfferDecision({...input,allowOfferEnquiries:false}),null);
 assert.equal(resolveReturningCurrentOfferDecision({...input,promotions:sharedCampaign.map(p=>({...p,validUntil:"2001-01-01"}))}),null);
 assert.equal(resolveReturningCurrentOfferDecision({...input,conversationHistory:history.filter(t=>!t.pricingDeliveredAssessmentFollowUp)})?.treatment,"9D 逆龄抗衰");
 assert.equal(resolveApprovedPricingAssessment({...input,mode:"enabled",aiDecision:candidate,flagged:true}).decision,null);
 for(const text of ["这个月有什么优惠","Any current promotions?","What promotions are available this month?","Ada promo bulan ini?"]){
  // Unknown treatment must receive promotion clarification, not booking.
  const generic=isGenericCurrentPromotionQuestion(text);
  assert.equal(generic,true,text);
  const fallback=ensureVerifiedPriceReply({...input,customerText:text,conversationHistory:[row("user",text,0)],
    pricingDecision:null,priceRequested:true,language:text.includes("优惠")?"zh":text.startsWith("Ada")?"ms":"en",
    aiFirstReplyAuthority:true,reply:"Would you prefer coming on a weekday or weekend?"});
  assert.equal(fallback.optionalClarification,false);
  assert.match(fallback.reply,/优惠|promotion|Promosi/u);
  assert.doesNotMatch(fallback.reply,/weekday|weekend/);
 }
 for(const text of ["以后有优惠发我","下个月有什么优惠","No promotions please","The promo is expensive","How long is the treatment?"]){
  assert.equal(isGenericCurrentPromotionQuestion(text),false,text);
 }
});


test("generic current promotions use the shared request detector without assuming an unknown treatment",()=>{
 const {isGenericCurrentPromotionQuestion}=require("../src/utils/currentOfferEnquiry");
 for(const q of ["现在有什么优惠配套","还有什么优惠","What promotions do you have this month?","What promotions are there this month?","Bulan ini ada promo apa?","Any current promotions?","Ada promo bulan ini?"]){
   assert.equal(isGenericCurrentPromotionQuestion(q),true,q);
 }
 for(const q of ["Any massage promotion?","9D这个月有什么优惠","其他疗程有什么优惠","有没有按摩优惠","Any promo for December?","Ada promosi bulan depan?","以后有优惠发我","No promotions please","I already received the promo","Any deposit promotion?"]){
   assert.equal(isGenericCurrentPromotionQuestion(q),false,q);
 }
});
test("a delivered current promotion clarification completes the original request with one verified graphic",async()=>{
 const {resolveAiPricingDecision,hasCustomerRequestedPriceReply,shouldBlockRejectedModelPricing}=require("../src/utils/aiPricingIntentDecision");
 const {resolveApprovedPricingAssessment}=require("../src/utils/approvedPricingDecision");
 const {finalizePricingMediaAuthority}=require("../src/utils/finalPricingMediaAuthority");
 const {resolveClarifiedCurrentOfferService}=require("../src/utils/currentOfferEnquiry");
 for(const [q,language] of [["这个月有什么优惠","zh"],["What promotions do you have this month?","en"],["Bulan ini ada promo apa?","ms"]]){
   const base={services,serviceAliases,promotions:sharedCampaign,allowOfferEnquiries:true,now,language,aiFirstReplyAuthority:true};
   const clarification=ensureVerifiedPriceReply({...base,customerText:q,pricingDecision:null,priceRequested:true,reply:"Would you prefer coming on a weekday or weekend?"}).reply;
   const prompt={...turn("assistant",clarification,20),pricingDeliveredBotMessage:true};
   const history=[turn("user",q,30),prompt,turn("user","9D",0)];
   const input={...base,customerText:"9D",conversationHistory:history};
   assert.equal(resolveClarifiedCurrentOfferService(input)?.name,"9D 逆龄抗衰");
   const candidate=resolveAiPricingDecision({...input,priceQuery:false,packageQuery:false,treatment:null});
   assert.equal(candidate?.source,"customer_current_offer_clarification");
   const approval=resolveApprovedPricingAssessment({...input,mode:"enabled",aiDecision:candidate});
   assert.equal(approval.reason,"approved");
   assert.equal(hasCustomerRequestedPriceReply({...input,pricingDecision:approval.decision}),true);
   assert.equal(shouldBlockRejectedModelPricing({mode:"enabled",modelIntent:{structured:true,outcome:"normal",packageQuery:true,treatment:"3D 小颜术"},legacyApproval:approval,semanticApproval:{decision:null},hasSpecialDecision:true,customerText:"9D"}),false);
   const reply=ensureVerifiedPriceReply({...input,treatment:candidate.treatment,pricingDecision:approval.decision,priceRequested:true,preserveNaturalReply:true,reply:"Let me explain the treatment."}).reply;
   assert.match(reply,/RM488/);
   const plan=finalizePricingMediaAuthority({...input,authorityRequired:true,approvedDecision:approval.decision,reply});
   assert.equal(plan.reason,null);
   const media=await resolvePricePromotionForReply({...input,now:new Date(now),treatment:candidate.treatment,
     aiPricingEnabled:true,pricingDecision:plan.decision,verifiedServiceFromText:candidate.treatment,textSendSucceeded:true,
     contactId:1,wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async()=>false});
   assert.equal(media?.packages?.[0]?.imageUrl,sharedCampaign[0].imageUrl);
   for(const changed of [{...prompt,pricingDeliveredBotMessage:false},{...prompt,pricingStaffAuthored:true},{...prompt,content:"Which treatment would you like to book?"},{...prompt,content:"Which treatment promotion would you like? RM488"}]){
     assert.equal(resolveClarifiedCurrentOfferService({...input,conversationHistory:[history[0],changed,history[2]]}),null,changed.content);
   }
   for(const customerText of ["9D 适合孕妇吗？","9D和3D","9D多久","不要9D"]){
     assert.equal(resolveClarifiedCurrentOfferService({...input,customerText,conversationHistory:[...history.slice(0,-1),turn("user",customerText,0)]}),null,customerText);
   }
   assert.equal(resolveApprovedPricingAssessment({...input,mode:"enabled",aiDecision:candidate,allowOfferEnquiries:false}).decision,null);
   assert.equal(resolveApprovedPricingAssessment({...input,mode:"enabled",aiDecision:candidate,marketingStopQuestion:true}).decision,null);
   assert.equal(resolveApprovedPricingAssessment({...input,mode:"enabled",aiDecision:candidate,conversationHistory:[history[2]]}).decision,null);
 }
});


test("natural treatment clarification retains the prior promotion intent without a repeated promotion keyword",()=>{
 const {resolveClarifiedCurrentOfferService,resolveReturningCurrentOfferDecision}=require("../src/utils/currentOfferEnquiry");
 const {resolveApprovedPricingAssessment}=require("../src/utils/approvedPricingDecision");
 for(const [q,draft,language] of [["Any current promotions?","Which treatment are you interested in?","en"],["这个月有什么优惠","你想了解哪项护理呢？","zh"],["Ada promo bulan ini?","Rawatan yang mana anda ingin tahu?","ms"]]){
   const base={services,serviceAliases,promotions:sharedCampaign,allowOfferEnquiries:true,now,language,aiFirstReplyAuthority:true};
   const result=ensureVerifiedPriceReply({...base,customerText:q,reply:draft,pricingDecision:null,priceRequested:true});
   assert.equal(result.reply,draft);assert.equal(result.restored,false);
   const history=[turn("user",q,30),{...turn("assistant",draft,20),pricingDeliveredBotMessage:true},turn("user","9D",0)];
   const input={...base,customerText:"9D",conversationHistory:history};
   assert.equal(resolveClarifiedCurrentOfferService(input)?.name,"9D 逆龄抗衰");
   const candidate=resolveReturningCurrentOfferDecision(input);
   assert.equal(candidate?.source,"customer_current_offer_clarification");
   assert.equal(resolveApprovedPricingAssessment({...input,aiDecision:candidate,mode:"enabled"}).reason,"approved");
   for(const unsafe of ["Which treatment would you like to book?","Which treatment is free?","Which treatment would you like? RM488","Which treatment did you receive previously?"]){
     assert.equal(resolveClarifiedCurrentOfferService({...input,conversationHistory:[history[0],{...history[1],content:unsafe},history[2]]}),null);
   }
 }
});


test("current commercial intent matrix: 30 natural enquiries across four evidence conditions",()=>{
 const {isGenericCurrentCommercialQuestion,resolveReturningCurrentOfferDecision}=require("../src/utils/currentOfferEnquiry");
 const {resolveApprovedPricingAssessment}=require("../src/utils/approvedPricingDecision");
 const {hasCustomerRequestedPriceReply}=require("../src/utils/aiPricingIntentDecision");
 const phrases=["多少钱？","几多钱","价钱","价格多少","收费如何","想了解价钱","之前那个现在多少钱？","现在什么价",
 "How much?","Price please","Can I know the price?","What's the price?","How much is it?","How much for this?",
 "Berapa harga?","Harga berapa?","Brp harga?","Brapa harga?",
 "这个月有什么优惠","现在有什么好康","有优惠吗亲","还有什么优惠","有promotion吗",
 "Any current promotions?","Got promo ah?","Any discount lah?","Can send me promo pic?",
 "Ada promo bulan ini?","Ada promo x?","Bulan ini ada promo apa?"];
 for(const q of phrases){
   assert.equal(isGenericCurrentCommercialQuestion(q),true,q);
   const history=[turn("user","9D",17*86400),{...turn("assistant","9D 护理",17*86400-1),pricingDeliveredBotMessage:true},turn("user",q,0)];
   const input={customerText:q,conversationHistory:history,services,serviceAliases,promotions:sharedCampaign,allowOfferEnquiries:true,now};
   const candidate=resolveReturningCurrentOfferDecision(input);
   assert.equal(candidate?.treatment,"9D 逆龄抗衰",q);
   const approved=resolveApprovedPricingAssessment({...input,mode:"enabled",aiDecision:candidate});
   assert.equal(approved.reason,"approved",q);
   assert.equal(hasCustomerRequestedPriceReply({customerText:q,allowOfferEnquiries:true,pricingDecision:approved.decision}),true,q);
   // Four contexts per phrase: verified selection, missing delivery proof,
   // intervening competing service and expired offer.
   assert.equal(resolveReturningCurrentOfferDecision({...input,conversationHistory:[history[0],{...history[1],pricingDeliveredBotMessage:false},history[2]]}),null,q);
   assert.equal(resolveReturningCurrentOfferDecision({...input,conversationHistory:[...history.slice(0,2),turn("user","3D",100),history[2]]}),null,q);
   assert.equal(resolveReturningCurrentOfferDecision({...input,promotions:sharedCampaign.map(p=>({...p,validUntil:"2001-01-01"}))}),null,q);
 }
});

test("broad or seasonal enquiries clarify without inheriting a stale treatment",()=>{
 const {isBroadCommercialQuestion,isGenericCurrentCommercialQuestion,resolveReturningCurrentOfferDecision}=require("../src/utils/currentOfferEnquiry");
 const {hasCustomerRequestedPriceReply}=require("../src/utils/aiPricingIntentDecision");
 for(const q of ["Send me your price list","Can send me all your promotions?","Any Xmas deals?","现在有圣诞优惠吗","有没有比较便宜的配套？","Ada pakej lebih murah?","Senarai harga"]){
   assert.equal(isBroadCommercialQuestion(q),true,q);
   assert.equal(isGenericCurrentCommercialQuestion(q),false,q);
   assert.equal(hasCustomerRequestedPriceReply({customerText:q,allowOfferEnquiries:true}),true,q);
   const history=[turn("user","9D",17*86400),{...turn("assistant","9D 护理",17*86400-1),pricingDeliveredBotMessage:true},turn("user",q,0)];
   assert.equal(resolveReturningCurrentOfferDecision({customerText:q,conversationHistory:history,services,serviceAliases,promotions:sharedCampaign,allowOfferEnquiries:true,now}),null,q);
 }
 for(const q of ["How long?","多少次？","berapa sesi?","以后有优惠发我","No promotions please","My budget is RM300","Any massage promotion?","How much after the first session?","Deposit price?","不要再发优惠","Any promo for December?"]){
   assert.equal(isGenericCurrentCommercialQuestion(q),false,q);
   assert.equal(isBroadCommercialQuestion(q),false,q);
 }
});


test("seasonal and relative affordability requests do not become arbitrary current offers after selection",()=>{
 const {resolveClarifiedCurrentOfferService}=require("../src/utils/currentOfferEnquiry");
 for(const q of ["Any Xmas deals?","有没有比较便宜的配套？","Ada pakej lebih murah?"]){
  const history=[turn("user",q,30),{...turn("assistant","Which treatment are you interested in?",20),pricingDeliveredBotMessage:true},turn("user","9D",0)];
  assert.equal(resolveClarifiedCurrentOfferService({customerText:"9D",conversationHistory:history,services,serviceAliases,now}),null,q);
 }
});


// Production promotion duration is an explicit TOTAL in the active caption.
const withTotal=sharedCampaign.map(p=>({...p,
 caption:p.caption+"\n⏰ 两项护理总时长约2小时30分钟"}));
const durationServices=services.map(s=>({...s,duration:s.name==="3D 小颜术"?"约1小时30分钟":
 s.name==="9D 逆龄抗衰"?"约2小时":"约2小时30分钟（当前3D + 9D Buy 1 Free 1组合护理总时长）"}));
const {sharedFacialOfferReply,verifiedComboDurationMinutes}=require("../src/utils/verifiedPriceReply");
const {selectVerifiedSpecialReply}=require("../src/utils/verifiedSpecialReply");
const {resolveContextualNeutroComboQuestion}=require("../src/utils/neutroComboOfferReply");

test("verified shared offer derives duration only from the active explicit total",()=>{
 assert.equal(verifiedSharedFacialOffer(withTotal,now)?.durationMinutes,150);
 assert.equal(verifiedSharedFacialOffer(sharedCampaign,now)?.durationMinutes,undefined);
 assert.equal(verifiedSharedFacialOffer(withTotal.map(p=>({...p,validUntil:"2001-01-01"})),now),null);
 assert.equal(verifiedComboDurationMinutes({caption:"3D 约1小时30分钟\n9D 约2小时"}),null);
 assert.equal(verifiedComboDurationMinutes({caption:"两项护理总时长约2小时30分钟\n两项护理总时长约3小时30分钟"}),null);
 assert.equal(verifiedSharedFacialOffer(withTotal.map(p=>({...p,caption:p.caption.replace("2小时30分钟","2小时15分钟")})),now)?.durationMinutes,135);
});

test("compound bundle enquiries keep configured duration and valid natural wording in three languages",()=>{
 for(const [language,q,answer,variant] of [
  ["zh","3D+9D 组合多少钱？多久？",/2小时30分钟/u,"两项护理一起做大约2小时30分钟哦。"],
  ["en","How much is the 3D+9D combo and how long does it take?",/2 hours 30 minutes/u,"Both treatments take around 2 hours 30 minutes in total."],
  ["ms","Berapa harga gabungan 3D+9D dan berapa lama?",/2 jam 30 minit/u,"Kedua-dua rawatan mengambil masa kira-kira 2 jam 30 minit."]
 ]){
  const offer=verifiedSharedFacialOffer(withTotal,now);
  const draft=sharedFacialOfferReply(offer,language)+"\n\n"+variant;
  const decision={...offer,mode:"direct",durationRequired:true,reply:sharedFacialOfferReply(offer,language,q)};
  assert.equal(selectVerifiedSpecialReply({draft,decision,language,kind:"combo"}),draft,language);
  const input={customerText:q,treatment:"3D + 9D 组合",language,
    priceRequested:true,preserveNaturalReply:true,services:durationServices,serviceAliases,
    promotions:withTotal,now,
    pricingDecision:{source:"model_led_customer_context",treatment:"3D + 9D 组合",
      prices:[{name:"Main offer",price:"RM488",afterVoucher:false}]}};
  assert.equal(ensureVerifiedPriceReply({...input,reply:draft}).reply,draft,language);
  const bad=draft.replace(/2(?=\s*(?:小时|hours|jam))/u,"3");
  assert.match(ensureVerifiedPriceReply({...input,reply:bad}).reply,answer);
  assert.equal(selectVerifiedSpecialReply({draft:sharedFacialOfferReply(offer,language),
    decision,language,kind:"combo"}),decision.reply);
  const direct=check(q,[turn("user",q,5)],{promotions:withTotal,services:durationServices,language});
  assert.equal(direct?.durationRequired,true,language);
  assert.match(direct.reply,answer);
  assert.ok(resolveNeutroComboMediaPricingDecision({comboOfferDecision:direct,promotions:withTotal,
    customerText:q,session:[turn("user",q,5)],reply:direct.reply,now}));
 }
});

test("contextual price plus duration uses total; no-duration offer still requests staff confirmation",()=>{
 const q="这个一起做是多久，什么价格";
 const history=[turn("assistant","9D 是仪器类护理，3D 是徒手护理",120),
   {...turn("assistant","[Verified STAFF message] 这里有9D介绍哦",30),pricingStaffAuthored:true},
   turn("user",q,5)];
 const input={customerText:q,history,services:durationServices,serviceAliases,language:"zh",now};
 const result=resolveContextualNeutroComboQuestion({...input,promotions:withTotal});
 assert.match(result?.reply||"",/2小时30分钟/u);
 assert.doesNotMatch(result.reply,/门店确认/u);
 assert.equal(resolveNeutroComboMediaPricingDecision({comboOfferDecision:result,promotions:withTotal,
   customerText:q,session:history,reply:result.reply,now}),null);
 assert.match(resolveContextualNeutroComboQuestion({...input,promotions:sharedCampaign})?.reply||"",/总时长.*门店确认/u);
 assert.equal(resolveContextualNeutroComboQuestion({...input,promotions:withTotal.map(p=>({...p,validUntil:"2001-01-01"}))}),null);
});

test("price-only, duration-only and recovery questions do not automatically add a bundle duration or price",()=>{
 const offer=verifiedSharedFacialOffer(withTotal,now);
 for(const q of ["3D+9D多少钱？","3D和9D分别多久？","How long is recovery?","Berapa lama pemulihan?"]){
   assert.doesNotMatch(sharedFacialOfferReply(offer,"zh",q),/2小时30分钟/u,q);
 }
 for(const q of ["3D+9D组合多久？","9D单独做多久？","How long is the 3D+9D combo?"]){
   assert.equal(check(q,[turn("user",q,5)],{promotions:withTotal,services:durationServices}),null,q);
 }
});
