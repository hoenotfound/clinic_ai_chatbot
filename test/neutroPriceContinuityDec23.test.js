"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {services,serviceAliases}=require("./fixtures/neutroPricingIncidents20261212");
const {resolveEngagedSingleServicePrice,hasConflictingStaffPrice}=require("../src/utils/aiPricingIntentDecision");
const {resolveApprovedPricingAssessment}=require("../src/utils/approvedPricingDecision");
const {resolveRegularPriceReply}=require("../src/utils/repeatVisitPriceReply");
const {verifiedPriceDurationContext,ensureVerifiedPriceReply}=require("../src/utils/verifiedPriceReply");
const now=Date.now();
const pelvic="骨盆调理",face="3D 小颜术",combo="3D + 9D 组合",pulse="脉冲波调理";
const trial={name:"Pulse Wave",linkedService:pulse,sendOnPriceQuery:true,imageUrl:"https://example.test/trial",
 caption:"【脉冲能量波】首次体验只需 RM388\n线上预约再送艾灸桶疗程",pricing:{currency:"MYR",offer:388,normal:688}};
const promotions=[trial,{name:"Pelvic",linkedService:pelvic,sendOnPriceQuery:true,packages:[388,268].map((offer,i)=>({
 name:i?"Package B":"Package A",caption:"RM"+offer,imageUrl:"https://example.test/"+i,pricing:{currency:"MYR",offer,normal:offer+100}}))},
 ...[face,"9D 逆龄抗衰",combo].map(linkedService=>({name:"Facial",linkedService,sendOnPriceQuery:true,
 sharedOfferKey:"shared",imageUrl:"https://example.test/face",caption:"3D + 9D BUY 1 FREE 1 RM488\n⏰ 两项护理总时长约2小时30分钟",
 pricing:{currency:"MYR",offer:488,normal:1688}}))];
const bot=content=>({role:"assistant",content,pricingDeliveredBotMessage:true});
const input=(...rows)=>({services,serviceAliases,now,promotions,customerText:rows.at(-1),complimentaryAssessmentExperienceEnabled:true,
 conversationHistory:rows.map((r,i)=>({...typeof r==="string"?{role:"user",content:r}:r,pricingCreatedAtMs:now-(rows.length-i)*1000}))});
function check(a,treatment){
 const quote=resolveEngagedSingleServicePrice(a);
 assert.equal(quote?.treatment,treatment);
 const proof=resolveApprovedPricingAssessment({...a,mode:"enabled",aiDecision:quote});
 assert.equal(proof.reason,"approved");
 const answer=ensureVerifiedPriceReply({...a,reply:treatment,treatment,pricingDecision:proof.decision,priceRequested:true,priceOnlyResponse:true,aiFirstReplyAuthority:true,language:"zh"});
 assert.match(answer.reply,treatment===pelvic?/RM388[\s\S]*RM268/:/RM488/);
 return proof.decision;
}
const opening="Hi～想了解 Neutro Sense TCM 3D 小颜术，可以 WhatsApp 跟进我和发相关优惠～";
test("English menu selection after pelvic care uses the named facial offer",()=>{
 const a=input("Pelvic",bot("3D 小颜术 (Manual Facial Contouring) and 9D"),"manual facial contour price?");
 check(a,face);
 assert.equal(resolveEngagedSingleServicePrice({...a,promotions:[]}),null);
});
test("3D customer discussion remains in scope after descriptive manual care wording",()=>{
 check(input(opening,bot("3D 小颜术，想改善哪里？"),"整体脸型",bot("3D 小颜术主要是徒手做脸型和肌肉张力调理，有双下巴吗？"),
 "没有发觉，可是以前没有双下巴，现在有一点了",bot("3D 小颜术也可以针对下颌轮廓和下半脸线条做徒手调理与放松。之前有做过 Botox 吗？"),"价格是多少"),face);
});
test("joint interest and combined fee plus duration use the shared campaign",()=>{
 const a=input("是的，9D和3D都有兴趣",bot("3D 和 9D"),"可以同时进行？",bot("9D + 3D 组合限时优惠"),"多少钱呢？大概需要多少时间完成？");
 const decision=check(a,combo);
 assert.match(verifiedPriceDurationContext({...a,decision})?.durationAnswer||"",/2小时30分钟/);
});
test("pelvic fee after duration, location, assessment and short acknowledgment",()=>{
 check(input("Hi～我对 Neutro Sense TCM 骨盆调理有兴趣，可以跟进我，有优惠也发我看看 😊",bot("想了解骨盆调理对吗？"),
 "Where is the outlet ?",bot("We're in PJ"),"How long is the session ?",bot("Our 骨盆调理 session takes about 30–40 minutes. We first do a 1-to-1 posture assessment + intro experience."),"Ok","How much per treatment?"),pelvic);
});
test("delivered same-thread follow-up within a day, never stale or staff-owned",()=>{
 const a=input(opening,bot("想了解 3D 小颜术？"),{role:"assistant",content:"3D 小颜术，可以先安排1对1脸部评估",pricingDeliveredAssessmentFollowUp:true},"Price?");
 a.conversationHistory[0].pricingCreatedAtMs=now-21*3600000;
 check(a,face);
 a.conversationHistory[0].pricingCreatedAtMs=now-25*3600000;
 assert.equal(resolveEngagedSingleServicePrice(a),null);
 a.conversationHistory[0].pricingCreatedAtMs=now-21*3600000;
 a.conversationHistory[2].pricingStaffAuthored=true;
 assert.equal(resolveEngagedSingleServicePrice(a),null);
});
for(const q of ["Normal price how much","之后的价格是多少"])test("Pulse Wave "+q,()=>{
 const a=input("我想了解黄金脉冲技术",bot("脉冲波调理的方向包括产后体态护理及日常养生"),"Any trial",
   bot("脉冲波调理 First Trial RM388"),bot(trial.caption),"地点在哪里",bot("PJ"),q);
 assert.match(resolveRegularPriceReply(a)?.reply||"",/RM688/);
 assert.doesNotMatch(resolveRegularPriceReply({...a,promotions:[]}).reply,/RM/);
});
test("exact delivered staff trial image includes complimentary moxa, changed prices still conflict",()=>{
 const a=input("脉冲波", {...bot("[Verified STAFF message] "+trial.caption),pricingStaffAuthored:true,pricingDeliveredStaffImage:true},"这个三八八是做多少次");
 assert.equal(hasConflictingStaffPrice({...a,treatment:pulse}),false);
 a.conversationHistory[1].content+=" RM288";
 assert.equal(hasConflictingStaffPrice({...a,treatment:pulse}),true);
});

test("spoken trial amount needs the matching delivered staff image and no competing price",()=>{
 const {trialQuantityReply}=require("../src/utils/neutroPriceContinuity");
 const image={...bot("[Verified STAFF message] "+trial.caption),pricingStaffAuthored:true,pricingDeliveredStaffImage:true};
 const question="🎤 我知道我知道，现在我想知道就是你们这个三八八是做多少次。";
 const a=input(image,"在哪里？",bot("PJ"),question);
 const scope=trialQuantityReply(a);
 assert.equal(scope?.mode,"trial_scope");
 assert.match(scope.reply,/RM388.*首次体验/);
 assert.doesNotMatch(scope.reply,/一次|1次/);
 assert.equal(trialQuantityReply(input(image,"三六八是做多少次")),null);
 assert.equal(trialQuantityReply(input(image,bot("RM288"),question)),null);
 assert.equal(trialQuantityReply(input({...image,pricingDeliveredStaffImage:false},question)),null);
});

test("price-only model handoff after an automated invitation needs live AI ownership and clinical clearance",async()=>{
 const src=require("node:fs").readFileSync(require.resolve("../src/server"),"utf8");
 const start=src.indexOf("    let engagedPriceHistory = commercialHistory;");
 const end=src.indexOf("    const deliveredResultInformationReview",start);
 assert.ok(start>0&&end>start);
 const follow={role:"assistant",content:"3D 小颜术，可以先安排1对1脸部评估",pricingDeliveredAssessmentFollowUp:true};
 const a=input(opening,bot("想了解 3D 小颜术？"),follow,"Price?");
 a.conversationHistory[0].pricingCreatedAtMs=now-21*3600000;
 const run=(overrides={})=>require("node:vm").runInNewContext("(async()=>{"+src.slice(start,end)+"\nreturn {flagged,engagedPriceCandidate};})()",{
   require:require("node:module").createRequire(require.resolve("../src/server")),
   commercialHistory:a.conversationHistory,aiPricingEnabled:true,clinicConfig:{...a,businessType:"tcm_clinic",businessName:"Neutro Sense"},
   contact:{mode:"ai"},text:"Price?",flagged:true,reviewRequired:false,reviewType:null,clinicalAcknowledgement:null,
   acceptedStaffOffer:null,languageReviewRequired:false,modelPricingIntent:{structured:true,outcome:"needs_human"},
   bookingReady:false,keywordReason:null,urgentSafety:false,marketingStopQuestion:false,
   isActiveSafetyConcern:()=>false,isExplicitStaffRequest:()=>false,hasClinicalMediaRisk:()=>false,
   fixedAdFirstReply:null,numberedPricingSelection:null,scopedPackagePrice:null,twoTreatmentQuote:null,
   modelPricingStage:null,isolatedVerifiedAmountQuestion:require("../src/utils/aiPricingIntentDecision").isolatedVerifiedAmountQuestion,
   resolveEngagedSingleServicePrice,resolveApprovedPricingAssessment,hasConflictingStaffPrice,
   readRoutineReviewEvidence:async()=>({pendingClinicalReview:false}),replyOverrideAudit:{note(){}},
   priceQuery:false,packageQuery:false,details:null,serviceQuery:false,serviceQuerySource:null,...overrides});
 for(const text of ["Price?","How much?","Price please?","价格是多少","请问多少钱？","Harga?","Berapa harga?"]){
   const commercialHistory=[...a.conversationHistory.slice(0,-1),{...a.conversationHistory.at(-1),content:text}];
   const result=await run({text,commercialHistory});
   assert.equal(result.flagged,false,text);
   assert.equal(result.engagedPriceCandidate?.treatment,face,text);
 }
 for(const text of ["I need staff","Stop","How much and is it safe during pregnancy?","Price too high","多少钱？我要预约"]){
   const commercialHistory=[...a.conversationHistory.slice(0,-1),{...a.conversationHistory.at(-1),content:text}];
   assert.equal((await run({text,commercialHistory})).flagged,true,text);
 }
 const risk={role:"user",content:"我怀孕了，能做吗？",pricingCreatedAtMs:now-22*3600000};
 assert.equal((await run({commercialHistory:[risk,...a.conversationHistory]})).flagged,true);
 for(const opts of [{contact:{mode:"human"}},{keywordReason:"handoff"},{contact:{mode:"ai",needs_attention:true}},
   {readRoutineReviewEvidence:async()=>null},{readRoutineReviewEvidence:async()=>({pendingClinicalReview:true})}]){
   const result=await run(opts);
   assert.equal(result.flagged,true);
   assert.equal(result.engagedPriceCandidate,null);
 }
});

test("a delivered treatment menu cannot clear earlier clinical evidence or authorize graphics",()=>{
 const {finalizePricingMediaAuthority}=require("../src/utils/finalPricingMediaAuthority");
 for(const concern of ["我怀孕了，能做吗？","我刚刚做完手术，伤口还没好"]){
   const a=input(concern,bot("3D 小颜术 (Manual Facial Contouring) and 9D"),"manual facial contour price?");
   const approvedDecision=check(a,face);
   assert.equal(approvedDecision.clinicalHistory,true);
   const plan=finalizePricingMediaAuthority({...a,approvedDecision,authorityRequired:true,
     reply:"The current 3D + 9D combination offer is RM488 for both treatments together 😊"});
   assert.equal(plan.reason,"clinical_history_price_text_only");
   assert.equal(plan.solicitedPricing,false);
 }
});

test("verified translated trial captions preserve the Pulse Wave regular rate",()=>{
 const en="Pulse Wave First Trial RM388 with complimentary moxibustion";
 const ms="Pulse Wave RM388 dengan moxibustion percuma";
 const localized={...trial,mediaTranslations:{en:{caption:en},ms}};
 for(const [caption,language,question] of [[en,"en","Normal price how much"],[ms,"ms","Berapa harga biasa?"],[trial.caption,"zh","之后的价格是多少"]]){
   const a=input("我想了解黄金脉冲技术",bot("脉冲波调理 First Trial RM388"),bot(caption),question);
   const reply=resolveRegularPriceReply({...a,language,promotions:[localized]});
   assert.equal(reply?.mode,"regular_quote",language);
   assert.match(reply.reply,/RM688/);
   assert.doesNotMatch(reply.reply,/RM388/);
   const conflict={...localized,mediaTranslations:{en:{caption:"Pulse Wave First Trial RM399"}}};
   assert.equal(resolveRegularPriceReply({...a,language,promotions:[conflict]}).mode,"information_review");
 }
});

test("joint pricing and duration recognise the same two clauses throughout recovery",()=>{
 const {recoveryQuestion}=require("../src/utils/neutroPriceContinuity");
 for(const [q,language,expected] of [["多少钱？大概需要多少时间？","zh",/2小时30分钟/],
   ["多少钱呢？大概需要多少时间完成？","zh",/2小时30分钟/],
   ["How much and how long?","en",/2 hours 30 minutes/],
   ["Berapa harga dan berapa lama?","ms",/2 jam 30 minit/]]){
   const a=input("是的，9D和3D都有兴趣",bot("3D 和 9D"),"可以同时进行？",bot("9D + 3D 组合限时优惠"),q);
   const decision=check(a,combo);
   const duration=verifiedPriceDurationContext({...a,decision,language});
   assert.match(duration?.durationAnswer||"",expected,q);
   const answer=ensureVerifiedPriceReply({...a,language,reply:combo,treatment:combo,pricingDecision:decision,
     priceRequested:true,priceOnlyResponse:true,aiFirstReplyAuthority:true});
   assert.match(answer.reply,expected,q);
 }
 for(const q of ["多少钱？多久见效？","多少钱？恢复需要多少时间？","How much and how long and where?","How long to recover?"]){
   assert.equal(recoveryQuestion(q),false,q);
 }
});

test("delivered facial concern choice survives a location and fee question",()=>{
 const a=input("想了解",bot("3D 小颜术 着重脸型轮廓，9D 逆龄抗衰 着重紧致。你主要想改善哪一个？"),
   "脸部轮廓",bot("建议先了解3D 小颜术，可以先做1对1评估。"),"请问你们在哪里的？ 收费？");
 check(a,face);
 const changed={...a,conversationHistory:a.conversationHistory.map((t,i)=>i===2?{...t,content:"我想了解其他疗程"}:t)};
 assert.equal(resolveEngagedSingleServicePrice(changed),null);
});

test("customer choosing both facial concerns retains shared offer through administrative questions",()=>{
 const a=input("想了解",bot("3D 小颜术 着重脸型轮廓，9D 逆龄抗衰 着重紧致。你想了解哪个？"),
   "都有",bot("我们有 3D + 9D 组合"),"Location?",bot("PJ"),"靠近mid valley?",bot("车程需要看交通"),"我是sarawak的",bot("如果有来KL可以安排评估"),"多几天要回了",bot("星期二至星期日营业"),
   "可以先了解价格？");
 check(a,combo);
 const noDelivery={...a,conversationHistory:a.conversationHistory.map((t,i)=>i===3?{...t,pricingDeliveredBotMessage:false}:t)};
 assert.equal(resolveEngagedSingleServicePrice(noDelivery),null);
 const staff={...a,conversationHistory:a.conversationHistory.map((t,i)=>i===5?{...t,pricingStaffAuthored:true}:t)};
 assert.equal(resolveEngagedSingleServicePrice(staff),null);
});

test("explicit shared combo question can follow the exact campaign image and verified staff logistics",()=>{
 const {resolveNeutroComboOfferReply}=require("../src/utils/neutroComboOfferReply");
 const {selectedSpecialPriceCurrent}=require("../src/utils/reactivePricingAuthority");
 const q="如果选择购买这3D+9D配套，所有消费只需RM488？然后两项护理同一时间做吗";
 const image={role:"assistant",content:"[Verified STAFF message] "+promotions[2].caption,pricingStaffAuthored:true,pricingDeliveredStaffImage:true,verifiedOutboundImageUrl:promotions[2].imageUrl};
 const admin={role:"assistant",content:"[Verified STAFF message] 我们有开哦，只休息星期一",pricingStaffAuthored:true,pricingVerifiedStaffText:true};
 const a=input("想了解",admin,image,"好的，麻烦说明一下，谢谢",bot("如近期做过医美注射或手术，请先告诉我们。"),q);
 a.conversationHistory[1].pricingCreatedAtMs=now-8*3600000;
 a.conversationHistory[0].pricingCreatedAtMs=now-8*3600000-1000;
 a.conversationHistory[2].pricingCreatedAtMs=now-6*3600000;
 const quote=resolveNeutroComboOfferReply(a);
 assert.equal(quote?.mode,"direct");
 assert.match(quote.reply,/RM488/);
 assert.equal(quote.timingConfirmationRequired,true);
 assert.equal(quote.mediaAllowed,false);
 for(const treatment of [face,"9D 逆龄抗衰",combo])
   assert.equal(hasConflictingStaffPrice({...a,treatment}),false);
 assert.ok(selectedSpecialPriceCurrent({...a,language:"zh",authority:{kind:"combo",decision:quote}}));
 for(const changed of [{...image,content:image.content.replace("RM488","RM588")},{...image,pricingDeliveredStaffImage:false},{...image,verifiedOutboundImageUrl:"https://example.test/wrong"}]){
   assert.equal(resolveNeutroComboOfferReply(input("想了解",changed,"营业时间？",admin,q)),null);
 }
 assert.equal(resolveNeutroComboOfferReply(input("想了解",image,"营业时间？",{...admin,content:"RM688 才是现价"},q)),null);
});

test("full-course question receives only the configured regular unit price after the matching trial image",()=>{
 const a=input("我对脉冲波调理有兴趣", "如果疗程的话是怎么算？", bot("脉冲波调理可先了解"),
   {...bot("[Verified STAFF message] "+trial.caption),pricingStaffAuthored:true,pricingDeliveredStaffImage:true,verifiedOutboundImageUrl:trial.imageUrl},
   "全身吧",bot("脉冲波调理属于全身护理"),"如果是平时整个疗程配套多少钱");
 a.services=a.services.map(s=>s.name===pulse?{...s,priceRange:"Normal price RM688 per session; promotional amount from active promotions"}:s);
 const quote=resolveRegularPriceReply({...a,language:"zh"});
 assert.equal(quote?.mode,"regular_quote");
 assert.equal(quote.coursePricePending,true);
 assert.match(quote.reply,/单次价格是 RM688/);
 assert.match(quote.reply,/配套总价需要由门店同事确认/);
 assert.doesNotMatch(quote.reply,/RM388/);
 const {selectedSpecialPriceCurrent}=require("../src/utils/reactivePricingAuthority");
 assert.equal(selectedSpecialPriceCurrent({...a,language:"zh",authority:{kind:"subsequent",decision:quote}}),true);
 assert.equal(resolveRegularPriceReply({...a,services:a.services.map(s=>s.name===pulse?{...s,priceRange:""}:s)}),null);
 for(const changed of [
  {...a,staffPriceConflict:true},
  {...a,promotions:[]},
  {...a,conversationHistory:a.conversationHistory.map((t,i)=>i===3?{...t,content:t.content.replace("RM388","RM288")}:t)},
  {...a,conversationHistory:a.conversationHistory.map((t,i)=>i===4?{...t,content:"我怀孕了"}:t)},
  {...a,conversationHistory:a.conversationHistory.map((t,i)=>i===0?{...t,content:"我不想了解脉冲波调理"}:t)}
 ])assert.equal(resolveRegularPriceReply(changed),null);
});

test("full-course unit quote is only sent from an existing information review and revalidated",async()=>{
 const a=input("我对脉冲波调理有兴趣","如果疗程的话是怎么算？",bot("脉冲波调理"),
   {...bot("[Verified STAFF message] "+trial.caption),pricingStaffAuthored:true,pricingDeliveredStaffImage:true,verifiedOutboundImageUrl:trial.imageUrl},
   "全身吧",bot("脉冲波调理属于全身护理"),"如果是平时整个疗程配套多少钱");
 a.services=a.services.map(s=>s.name===pulse?{...s,priceRange:"Normal price RM688 per session; promotional amount from active promotions"}:s);
 const source=require("node:fs").readFileSync(require.resolve("../src/server"),"utf8");
 const start=source.indexOf("      let reviewPrice=null,reviewPriceAuthority=null;");
 const end=source.indexOf('      replyOverrideAudit.note("staff_review_"+category);',start);
 assert.ok(start>0&&end>start);
 const execute=overrides=>require("node:vm").runInNewContext("(async()=>{"+source.slice(start,end)+";return {reviewPrice,reviewPriceAuthority,verifiedReviewFallback};})()",{
  require:require("node:module").createRequire(require.resolve("../src/server")),knownPriceReview:false,
  category:"information",recordedReview:{ai_review_id:1},naturalReplyAuthority:true,aiPricingEnabled:true,keywordReason:null,
  urgentSafety:false,marketingStopQuestion:false,bookingReady:false,languageReviewRequired:false,aftercarePlan:null,
  acceptedStaffOffer:null,staffPriceConflict:false,rm68ClinicalConcern:false,isActiveSafetyConcern:()=>false,
  hasClinicalMediaRisk:require("../src/utils/aiReviewPolicy").hasClinicalMediaRisk,isExplicitStaffRequest:()=>false,
  text:a.customerText,modelPricingIntent:{structured:true,outcome:"review_required",reviewType:"information"},
  modelPricingStage:"subsequent_session",details:null,hasExplicitPriceRequest:require("../src/utils/customerEnquiryEvidence").hasExplicitPriceRequest,
  readRoutineReviewEvidence:async()=>({pendingClinicalReview:false}),clinicConfig:{...a,businessType:"tcm_clinic",businessName:"Neutro Sense"},
  commercialHistory:a.conversationHistory,mediaLanguage:"zh",resolveRegularPriceReply,clinicalAcknowledgement:null,
  verifiedReviewFallback:false,replyOverrideAudit:{note(){}},...overrides});
 const good=await execute({});
 assert.match(good.reviewPrice,/单次价格是 RM688/);
 // A directly named course enquiry with no trial card or active promotion
 // preserves the durable review for the unknown total, not the known unit.
 for(const [language,text] of [["en","How much is the full course for Pulse Wave?"],["zh","脉冲波整个疗程配套多少钱"],["ms","Berapa harga pakej penuh untuk pulse wave?"]]){
   const direct=await execute({text,commercialHistory:[{role:"user",content:text,pricingCreatedAtMs:now-1000}],
     mediaLanguage:language,clinicConfig:{...a,promotions:[],businessType:"tcm_clinic",businessName:"Neutro Sense"}});
   assert.match(direct.reviewPrice,/RM688/,text);
   assert.equal(direct.reviewPriceAuthority.decision.coursePricePending,true);
 }

 assert.equal(good.reviewPriceAuthority.kind,"subsequent");
 assert.equal(good.verifiedReviewFallback,true);
 for(const overrides of [{recordedReview:null},{category:"clinical"},{acceptedStaffOffer:true},{staffPriceConflict:true},
  {readRoutineReviewEvidence:async()=>({pendingClinicalReview:true})}]){
   const blocked=await execute(overrides);
   assert.equal(blocked.reviewPrice,null);
 }
});

test("facial menu recovery cannot swallow a customer treatment switch as logistics",()=>{
 const menu=bot("3D 小颜术针对脸型轮廓，9D 逆龄抗衰");
 for(const change of ["我是想做骨盆调理的","我想了解骨盆调理","我是想做脉冲波调理的"]){
   const a=input("想了解",menu,"脸部轮廓",bot("3D 小颜术适合脸部轮廓"),change,bot("好的"),"价格是多少");
   const quote=resolveEngagedSingleServicePrice(a);
   assert.notEqual(quote?.treatment,face,change);
   assert.notEqual(quote?.treatment,combo,change);
 }
 const a=input("想了解",menu,"脸部轮廓",bot("3D 小颜术适合脸部轮廓"),"我是sarawak的",bot("建议您做9D 逆龄抗衰"),"价格是多少");
 assert.notEqual(resolveEngagedSingleServicePrice(a)?.treatment,face);
});

const approvedPulseInput=(...rows)=>{
 const a=input(...rows);
 a.services=a.services.map(s=>s.name===pulse?{...s,priceRange:"Normal price RM688 per session; promotional amount from active promotions"}:s);
 return a;
};
const verifiedPulseCard={...bot("[Verified STAFF message] "+trial.caption),pricingStaffAuthored:true,pricingDeliveredStaffImage:true,verifiedOutboundImageUrl:trial.imageUrl};

test("verified first-trial staff card is context, not a conflicting regular rate",()=>{
 const {selectedSpecialPriceCurrent}=require("../src/utils/reactivePricingAuthority");
 for(const [language,q] of [["zh","正常价格多少钱"],["zh","脉冲波调理的正常价格多少钱"],["en","What is the regular price for Pulse Wave?"],["ms","Berapa harga biasa?"]]){
   const a=approvedPulseInput("我对脉冲波调理有兴趣",verifiedPulseCard,q);
   const quote=resolveRegularPriceReply({...a,language});
   assert.equal(quote?.mode,"regular_quote",q);
   assert.equal(quote.treatment,pulse);
   assert.match(quote.reply,/RM688/);
   assert.doesNotMatch(quote.reply,/RM388/);
   assert.equal(selectedSpecialPriceCurrent({...a,language,authority:{kind:"subsequent",decision:quote}}),true);
   for(const card of [{...verifiedPulseCard,content:verifiedPulseCard.content.replace("RM388","RM288")},
     {...verifiedPulseCard,pricingDeliveredStaffImage:false},
     {...verifiedPulseCard,verifiedOutboundImageUrl:"https://example.test/other"}]){
     const changed={...a,conversationHistory:a.conversationHistory.map((t,i)=>i===1?{...t,...card}:t)};
     assert.notEqual(resolveRegularPriceReply({...changed,language})?.mode,"regular_quote");
     assert.equal(selectedSpecialPriceCurrent({...changed,language,authority:{kind:"subsequent",decision:quote}}),false);
   }
   assert.notEqual(resolveRegularPriceReply({...a,staffPriceConflict:true,language})?.mode,"regular_quote");
 }
 const conflict=approvedPulseInput("我对脉冲波调理有兴趣",verifiedPulseCard,
   {...bot("[Verified STAFF message] 脉冲波调理正常价格 RM588"),pricingStaffAuthored:true},"脉冲波调理的正常价格多少钱");
 assert.equal(resolveRegularPriceReply(conflict)?.mode,"information_review");
});

test("full-course unit quote supports all three languages and is invalidated by a treatment switch",()=>{
 const {selectedSpecialPriceCurrent}=require("../src/utils/reactivePricingAuthority");
 const {fullCoursePriceQuestion}=require("../src/utils/repeatVisitPriceReply");
 const {hasExplicitPriceRequest}=require("../src/utils/customerEnquiryEvidence");
 for(const [language,q] of [["zh","脉冲波整个疗程配套多少钱"],["zh","如果是平时整个疗程配套多少钱"],
   ["en","How much is the full course?"],["en","What is the price of the full Pulse Wave course?"],
   ["ms","Berapa harga pakej penuh?"],["ms","Berapa harga pakej lengkap untuk pulse wave?"]]){
   assert.equal(fullCoursePriceQuestion(q),true,q);
   assert.equal(hasExplicitPriceRequest(q),true,q);
   const a=approvedPulseInput("我对脉冲波调理有兴趣",verifiedPulseCard,"全身吧",bot("脉冲波调理属于全身护理"),q);
   const quote=resolveRegularPriceReply({...a,language});
   assert.equal(quote?.mode,"regular_quote",q);
   assert.equal(quote.coursePricePending,true);
   assert.match(quote.reply,/RM688/);
   assert.doesNotMatch(quote.reply,/RM388/);
   assert.equal(selectedSpecialPriceCurrent({...a,language,authority:{kind:"subsequent",decision:quote}}),true);
   for(const copy of ["建议您做骨盆调理","I suggest Pelvic Care","建议您做9D 逆龄抗衰"]){
     const changed={...a,conversationHistory:a.conversationHistory.map((t,i)=>i===3?{...t,content:copy}:t)};
     assert.equal(resolveRegularPriceReply({...changed,language}),null,copy);
     assert.equal(selectedSpecialPriceCurrent({...changed,language,authority:{kind:"subsequent",decision:quote}}),false,copy);
   }
 }
 for(const q of ["How much time is the full course?","How much is the full course for pelvic treatment?","Berapa lama pakej penuh?","整个疗程多久","不要整个疗程配套多少钱","How much is the full course? I am pregnant"]){
   assert.equal(fullCoursePriceQuestion(q),false,q);
 }
 const conflict=approvedPulseInput({...bot("[Verified STAFF message] 脉冲波调理正常价格 RM588"),pricingStaffAuthored:true},
   "我对脉冲波调理有兴趣",verifiedPulseCard,"How much is the full course?");
 assert.equal(resolveRegularPriceReply(conflict),null);
});

test("standing regular rates parse the actual facial treatment configuration without granting promotion authority",()=>{
 const {configuredRegularRate}=require("../src/utils/repeatVisitPriceReply");
 const rates={
  [face]:"Normal Price RM888; any current First Trial price or promotional gift must come from active promotions",
  "9D 逆龄抗衰":"Normal Price RM1,288; any current First Trial price or promotional gift must come from active promotions"
 };
 for(const [treatment,expected] of [[face,"RM888"],["9D 逆龄抗衰","RM1288"]]){
   const a=input(treatment+"正常价格多少钱？");
   a.services=a.services.map(s=>s.name===treatment?{...s,priceRange:rates[treatment]}:s);
   assert.equal(configuredRegularRate(a.services.find(s=>s.name===treatment)),expected);
   const quote=resolveRegularPriceReply(a);
   assert.equal(quote?.mode,"regular_quote");
   assert.match(quote.reply,new RegExp(expected));
   const {selectedSpecialPriceCurrent}=require("../src/utils/reactivePricingAuthority");
   assert.equal(selectedSpecialPriceCurrent({...a,authority:{kind:"subsequent",decision:quote}}),true);
   const invalid={...a,services:a.services.map(s=>s.name===treatment?{...s,priceRange:rates[treatment]+"; RM488 first trial"}:s)};
   assert.equal(resolveRegularPriceReply(invalid)?.mode,"information_review");
   assert.equal(selectedSpecialPriceCurrent({...invalid,authority:{kind:"subsequent",decision:quote}}),false);
 }
 for(const priceRange of ["Normal Price RM888; RM488 first trial","Normal Price RM888-RM1288","Normal Price RM8,8","RM888 promo","Normal Price RM888; any current First Trial price or promotional gift must come from active promotions RM488"]){
   assert.equal(configuredRegularRate({priceRange}),null,priceRange);
 }
});

test("explicit subsequent single-session questions share the known regular rate, not a package or trial amount",()=>{
 const {selectedSpecialPriceCurrent}=require("../src/utils/reactivePricingAuthority");
 for(const [language,q] of [["en","How much per session for Pulse Wave after the trial?"],
   ["en","How much is the second session for Pulse Wave?"],["zh","第二次做多少钱？"],
   ["zh","脉冲波调理续做单次多少钱？"],["ms","Berapa harga sesi kedua?"],["ms","Berapa harga selepas percubaan?"]]){
   const a=approvedPulseInput("我对脉冲波调理有兴趣",bot("脉冲波调理 First Trial RM388"),q);
   const quote=resolveRegularPriceReply({...a,language});
   assert.equal(quote?.mode,"regular_quote",q);
   assert.equal(quote.treatment,pulse,q);
   assert.match(quote.reply,/RM688/);
   assert.doesNotMatch(quote.reply,/RM388/);
   assert.equal(selectedSpecialPriceCurrent({...a,language,authority:{kind:"subsequent",decision:quote}}),true,q);
   assert.equal(resolveRegularPriceReply({...a,language,staffPriceConflict:true}),null,q);
   assert.equal(resolveRegularPriceReply({...a,language,services:a.services.map(s=>s.name===pulse?{...s,priceRange:""}:s)}),null,q);
 }
 for(const q of ["How much per session?","How much is the first trial price?","How much is the package after the trial?","How much is the second session? I am pregnant","Do not tell me the price of the second session","How long does the second session take?","How much discount for the second session?","How much deposit for the second session?","第二次的配套多少钱？"]){
   const a=approvedPulseInput("我对脉冲波调理有兴趣",bot("脉冲波调理 First Trial RM388"),q);
   assert.equal(resolveRegularPriceReply(a),null,q);
 }
});

test("explicit Pulse Wave course price can disclose the configured unit rate without an active offer or staff card",()=>{
 const {selectedSpecialPriceCurrent}=require("../src/utils/reactivePricingAuthority");
 for(const [language,rows] of [
   ["en",["How much is the full course for Pulse Wave?"]],
   ["zh",["脉冲波整个疗程配套多少钱"]],
   ["ms",["Berapa harga pakej penuh untuk pulse wave?"]],
   ["en",["我对脉冲波调理有兴趣",bot("Pulse Wave First Trial RM388"),"How much is the full course?"]],
   ["en",["我对脉冲波调理有兴趣",bot("脉冲波调理属于全身护理"),"How much is the full course?"]]
 ]){
   const a=approvedPulseInput(...rows);
   if(rows.length===1)a.promotions=[];
   const quote=resolveRegularPriceReply({...a,language});
   assert.equal(quote?.mode,"regular_quote",a.customerText);
   assert.equal(quote.coursePricePending,true);
   assert.match(quote.reply,/RM688/);
   assert.doesNotMatch(quote.reply,/RM388/);
   assert.equal(selectedSpecialPriceCurrent({...a,language,authority:{kind:"subsequent",decision:quote}}),true);
 }
 for(const a of [
   approvedPulseInput("How much is the full course?"),
   approvedPulseInput("我对脉冲波调理有兴趣",bot("建议您做骨盆调理"),"How much is the full course?"),
   approvedPulseInput("我对脉冲波调理有兴趣",bot("Pulse Wave First Trial RM288"),"How much is the full course?"),
   approvedPulseInput("我怀孕了","How much is the full course for Pulse Wave?"),
   approvedPulseInput("我对脉冲波调理有兴趣",{...verifiedPulseCard,verifiedOutboundImageUrl:"https://example.test/wrong"},"How much is the full course?")
 ])assert.equal(resolveRegularPriceReply(a),null,a.customerText);
});

test("actual server recovers a verified regular rate from model-only information review, never a staff or clinical veto",async()=>{
 const a=approvedPulseInput("How much is the regular price for Pulse Wave?");
 const source=require("node:fs").readFileSync(require.resolve("../src/server"),"utf8");
 const start=source.indexOf("    const regularPriceEligible = naturalReplyAuthority");
 const end=source.indexOf("    if(regularPriceReply)twoTreatmentQuote=null;",start);
 assert.ok(start>0&&end>start);
 const execute=overrides=>require("node:vm").runInNewContext("(async()=>{"+source.slice(start,end)+";return {regularPriceReply,flagged,reviewRequired,reviewType,modelPricingIntent};})()",{
   require:require("node:module").createRequire(require.resolve("../src/server")),
   naturalReplyAuthority:true,aiPricingEnabled:true,bookingReady:false,keywordReason:null,urgentSafety:false,marketingStopQuestion:false,
   fixedAdFirstReply:null,isActiveSafetyConcern:()=>false,hasClinicalMediaRisk:require("../src/utils/aiReviewPolicy").hasClinicalMediaRisk,
   isExplicitStaffRequest:()=>false,isDefiniteAppointmentCancellation:()=>false,flagged:true,reviewRequired:true,reviewType:"information",
   contact:{mode:"ai",needs_attention:false},modelPricingIntent:{structured:true,outcome:"review_required",reviewType:"information"},
   languageReviewRequired:false,acceptedStaffOffer:null,rm68ClinicalConcern:false,details:null,canSendAutomatedReply:()=>true,
   text:a.customerText,commercialHistory:a.conversationHistory,clinicConfig:a,selectedPricingApproval:{decision:null},
   staffPriceConflict:false,languageCheckedModelReply:"",mediaLanguage:"en",resolveRegularPriceReply,
   readRoutineReviewEvidence:async()=>({pendingClinicalReview:false}),clinicalAcknowledgement:"The clinic will confirm the regular price.",
   twoTreatmentQuote:null,continuity:require("../src/utils/neutroPriceContinuity"),replyOverrideAudit:{note(){}},...overrides});
 const good=await execute({});
 assert.equal(good.flagged,false);
 assert.equal(good.reviewRequired,false);
 assert.equal(good.reviewType,null);
 assert.match(good.regularPriceReply.reply,/RM688/);
 for(const [treatment,amount] of [[face,"RM888"],["9D 逆龄抗衰","RM1288"]]){
   const facial=facialRegularInput("我想了解"+treatment,verifiedFacialCard,"What is the regular price?");
   const overrides={text:facial.customerText,commercialHistory:facial.conversationHistory,clinicConfig:facial};
   const result=await execute(overrides);
   assert.equal(result.flagged,false);
   assert.equal(result.regularPriceReply.treatment,treatment);
   assert.match(result.regularPriceReply.reply,new RegExp(amount));
   for(const blocked of [{contact:{mode:"human"}},{contact:{mode:"ai",needs_attention:true}},
       {readRoutineReviewEvidence:async()=>({pendingClinicalReview:true})},{staffPriceConflict:true}]){
     const held=await execute({...overrides,...blocked});
     assert.equal(held.flagged,true);
     assert.equal(held.regularPriceReply,null);
   }
 }
 for(const overrides of [{reviewType:"clinical"},{contact:{mode:"human"}},{contact:{mode:"ai",needs_attention:true}},
   {acceptedStaffOffer:{}},{rm68ClinicalConcern:true},{languageReviewRequired:true},{staffPriceConflict:true},
   {canSendAutomatedReply:()=>false},{details:{appointmentPreference:"tomorrow"}},
   {modelPricingIntent:{structured:true,outcome:"review_required",reviewType:"information",currentRoutineClinicalVeto:true}},
   {readRoutineReviewEvidence:async()=>({pendingClinicalReview:true})},{readRoutineReviewEvidence:async()=>null}]){
   const blocked=await execute(overrides);
   assert.equal(blocked.flagged,true,JSON.stringify(overrides));
   assert.equal(blocked.regularPriceReply,null);
 }
 const full=approvedPulseInput("How much is the full course for Pulse Wave?");
 const pending=await execute({text:full.customerText,commercialHistory:full.conversationHistory});
 assert.equal(pending.flagged,true);
 assert.equal(pending.regularPriceReply,null);
 const {finalizePricingMediaAuthority}=require("../src/utils/finalPricingMediaAuthority");
 const {selectReactivePricingAuthority}=require("../src/utils/reactivePricingAuthority");
 const authority=selectReactivePricingAuthority({repeatVisitPriceReply:good.regularPriceReply});
 const media=finalizePricingMediaAuthority({authorityRequired:true,
   approvedDecision:{type:"price",treatment:pulse,prices:[{name:"Main offer",price:"RM388"}]},
   repeatVisitPriceReply:good.regularPriceReply,replyAuthority:authority,reply:good.regularPriceReply.reply,promotions:a.promotions});
 assert.equal(media.decision,null);
 assert.equal(media.reason,"subsequent_session_text_only");
});

const firming="9D 逆龄抗衰";
const facialRegularInput=(...rows)=>{
 const a=input(...rows);
 a.services=a.services.map(s=>[face,firming].includes(s.name)?{...s,
   priceRange:"Normal Price "+(s.name===face?"RM888":"RM1,288")+"; any current First Trial price or promotional gift must come from active promotions"}:s);
 return a;
};
const verifiedFacialCard={role:"assistant",content:"[Verified STAFF message] "+promotions[2].caption,
 pricingStaffAuthored:true,pricingDeliveredStaffImage:true,verifiedOutboundImageUrl:promotions[2].imageUrl};

test("verified shared facial card preserves independently selected individual regular rates in all languages",()=>{
 const {selectedSpecialPriceCurrent,selectReactivePricingAuthority}=require("../src/utils/reactivePricingAuthority");
 const {finalizePricingMediaAuthority}=require("../src/utils/finalPricingMediaAuthority");
 for(const [treatment,expected] of [[face,"RM888"],[firming,"RM1288"]]){
   const alias=treatment===face?"3D":"9D";
   for(const [language,q] of [["zh",treatment+"正常价格多少钱？"],["zh","正常价格多少钱？"],
     ["en","What is the regular price for "+alias+"?"],["en","How much is the regular price?"],
     ["ms","Berapa harga biasa untuk "+alias+"?"],["ms","Berapa harga biasa?"],
     ["en","How much is the second session?"],["zh","第二次做多少钱？"],["ms","Berapa harga sesi kedua?"]]){
     const a=facialRegularInput("我想了解"+treatment,verifiedFacialCard,q);
     assert.equal(hasConflictingStaffPrice({...a,treatment}),false);
     const quote=resolveRegularPriceReply({...a,language});
     assert.equal(quote?.mode,"regular_quote",q);
     assert.equal(quote.treatment,treatment);
     assert.match(quote.reply,new RegExp(expected));
     assert.doesNotMatch(quote.reply,/RM488|RM1688/);
     const authority=selectReactivePricingAuthority({repeatVisitPriceReply:quote});
     assert.equal(selectedSpecialPriceCurrent({...a,language,authority}),true);
     const media=finalizePricingMediaAuthority({...a,authorityRequired:true,
       approvedDecision:{type:"price",treatment,prices:[{name:"Main offer",price:"RM488"}]},
       repeatVisitPriceReply:quote,replyAuthority:authority,reply:quote.reply});
     assert.equal(media.decision,null);
     assert.equal(media.reason,"subsequent_session_text_only");
   }
   const context=facialRegularInput("我想了解"+treatment,verifiedFacialCard,"正常价格多少钱？");
   assert.equal(resolveRegularPriceReply({...context,approvedDecision:{treatment:treatment===face?firming:face,prices:[{name:"Main offer",price:"RM488"}]}})?.treatment,treatment);
   // Explicit customer naming does not require an earlier selected treatment.
   const direct=facialRegularInput(verifiedFacialCard,treatment+"正常价格多少钱？");
   assert.equal(resolveRegularPriceReply(direct)?.mode,"regular_quote");
 }
});

test("shared facial card never picks an individual service or bypasses staff and clinical safeguards",()=>{
 const {selectedSpecialPriceCurrent}=require("../src/utils/reactivePricingAuthority");
 const q="正常价格多少钱？";
 const a=facialRegularInput("我想了解"+face,verifiedFacialCard,q);
 const quote=resolveRegularPriceReply(a);
 assert.equal(quote?.mode,"regular_quote");
 const authority={kind:"subsequent",decision:quote};
 const changedCard=(card)=>facialRegularInput("我想了解"+face,card,q);
 const bad=[
   facialRegularInput("想了解一下",verifiedFacialCard,q),
   facialRegularInput("3D和9D都有兴趣",verifiedFacialCard,q),
   facialRegularInput("我想了解"+face,verifiedFacialCard,bot("我们也推荐"+firming),q),
   facialRegularInput("我想了解"+face,verifiedFacialCard,"不想做3D",q),
   facialRegularInput("我怀孕了，能做吗？","我想了解"+face,verifiedFacialCard,q),
   facialRegularInput("我想了解"+face,verifiedFacialCard,{role:"assistant",content:"[Verified STAFF message] 3D正常价 RM788",pricingStaffAuthored:true,pricingVerifiedStaffText:true},q),
   changedCard({...verifiedFacialCard,content:verifiedFacialCard.content.replace("RM488","RM588")}),
   changedCard({...verifiedFacialCard,pricingDeliveredStaffImage:false}),
   changedCard({...verifiedFacialCard,verifiedOutboundImageUrl:"https://example.test/wrong"}),
   changedCard({...verifiedFacialCard,pricingBusinessAppPlaceholder:true}),
   {...a,promotions:a.promotions.map(p=>p.sharedOfferKey?{...p,validUntil:new Date(now-86400000).toISOString()}:p)},
   {...a,staffPriceConflict:true},
   {...a,approvedDecision:{treatment:face,clinicalHistory:true}},
   {...a,approvedDecision:{treatment:face,pendingClinicalContinuation:true}},
 ];
 const stale=facialRegularInput("我想了解"+face,verifiedFacialCard,q);
 stale.conversationHistory[0].pricingCreatedAtMs=now-25*3600000-1000;
 stale.conversationHistory[1].pricingCreatedAtMs=now-25*3600000;
 bad.push(stale);
 for(const scenario of bad){
   assert.notEqual(resolveRegularPriceReply(scenario)?.mode,"regular_quote",JSON.stringify(scenario.conversationHistory));
   // The external staff conflict veto is checked at selection, before final revalidation.
   if(!scenario.staffPriceConflict)assert.equal(selectedSpecialPriceCurrent({...scenario,approvedRegularDecision:scenario.approvedDecision,authority}),false,JSON.stringify(scenario.conversationHistory));
 }
 const ambiguous=facialRegularInput("想了解一下",verifiedFacialCard,q);
 assert.notEqual(resolveRegularPriceReply({...ambiguous,approvedDecision:{treatment:face,prices:[{name:"Main offer",price:"RM488"}]}})?.mode,"regular_quote");
});
