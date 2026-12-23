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
 assert.equal((await run()).engagedPriceCandidate?.treatment,face);
 for(const opts of [{contact:{mode:"human"}},{keywordReason:"handoff"},{contact:{mode:"ai",needs_attention:true}},
   {readRoutineReviewEvidence:async()=>null},{readRoutineReviewEvidence:async()=>({pendingClinicalReview:true})}]){
   const result=await run(opts);
   assert.equal(result.flagged,true);
   assert.equal(result.engagedPriceCandidate,null);
 }
});
