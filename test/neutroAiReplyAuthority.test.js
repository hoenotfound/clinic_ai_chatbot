"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {usesNaturalReplyAuthority,recordedReviewAcknowledgement,createReplyOverrideAudit}=require("../src/utils/neutroAiReplyAuthority");
const {categorizeAiReview}=require("../src/utils/aiReviewPolicy");
const {guardAssessmentFirstPricingReply}=require("../src/utils/initialOfferReplyGuard");
test("scope natural authority to enabled Neutro TCM",()=>{
  const cfg={businessType:"tcm_clinic",businessName:"Neutro Sense TCM",aiPricingIntentMode:"enabled"};
  assert.equal(usesNaturalReplyAuthority(cfg),true);
  assert.equal(usesNaturalReplyAuthority({...cfg,aiPricingIntentMode:"shadow"}),false);
  assert.equal(usesNaturalReplyAuthority({...cfg,businessName:"Other Clinic"}),false);
});
test("structured administrative assignment review does not downgrade clinical signals",()=>{
  const opt={trustStructuredInformation:true};
  assert.equal(categorizeAiReview("请问是广告里的这位医师下手做吗","information",opt),"information");
  assert.equal(categorizeAiReview("请问是广告里的这位中医师吗","information",opt),"information");
  for(const text of ["我有乳房肿块","我刚做过手术","我怀孕了可以做吗","I have urinary leakage","我有糖尿病"]){
    assert.equal(categorizeAiReview(text,"information",opt),"clinical",text);
  }
  assert.equal(categorizeAiReview("请问是广告里的这位医师下手做吗","clinical",opt),"clinical");
});
test("natural noncommercial replies pass price guard unchanged",()=>{
  const reply="Hi! Thanks for getting in touch 😊 我们提供全身脉冲波调理。";
  const result=guardAssessmentFirstPricingReply({reply,customerText:"全身吗",preserveNaturalReply:true});
  assert.equal(result.reply,reply);
  assert.equal(result.replaced,false);
});
test("review acknowledgement makes no unverified medical or commercial claim",()=>{
  for(const lang of ["zh","en","ms"]){
    const info=recordedReviewAcknowledgement("information",lang);
    const clinical=recordedReviewAcknowledgement("clinical",lang);
    assert.ok(info&&clinical&&info!==clinical);
    assert.doesNotMatch(info+clinical,/RM\s*\d+/);
  }
});
test("override audit records labels and IDs without customer content",()=>{
  const logs=[];const a=createReplyOverrideAudit(x=>logs.push(x));
  assert.equal(a.change("unchanged","same","same"),"same");
  assert.equal(a.change("guard","private customer text","private replacement"),"private replacement");
  a.flush({contactId:1,inboundId:2,original:"private customer text",final:"private replacement",outcome:"normal"});
  assert.equal(logs.length,1);
  assert.match(logs[0],/"reasons":\["guard"\]/);
  assert.doesNotMatch(logs[0],/private|unchanged/);
});

test("model closure is allowed only after verified delivery and never for an actionable response",()=>{
  const {canHonorNoReply}=require("../src/utils/neutroAiReplyAuthority");
  const config={businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled"};
  const parsed={structured:true,outcome:"no_reply",text:"不客气",details:{}};
  const args={config,parsed,customerText:"谢谢",contact:{needs_attention:false},
    history:[{role:"assistant",content:"我们的门店在PJ。",pricingDeliveredBotMessage:true},{role:"user",content:"谢谢"}]};
  assert.equal(canHonorNoReply(args),true);
  assert.equal(canHonorNoReply({...args,parsed:{...parsed,outcome:"normal"}}),false);
  assert.equal(canHonorNoReply({...args,contact:{needs_attention:true}}),false);
  assert.equal(canHonorNoReply({...args,parsed:{...parsed,details:{appointmentScheduling:true}}}),false);
  assert.equal(canHonorNoReply({...args,history:[{...args.history[0],content:"你想安排几点？"},args.history[1]]}),false);
  assert.equal(canHonorNoReply({...args,customerText:"👌",history:[{...args.history[0],content:"可以帮您安排预约哦"},{role:"user",content:"👌"}]}),false);
  assert.equal(canHonorNoReply({...args,history:[{...args.history[0],pricingDeliveredBotMessage:false},args.history[1]]}),false);
  for(const text of ["OK","可以","我怀孕了","多少钱","明天","stop","我要预约","要怎么付款"]){
    assert.equal(canHonorNoReply({...args,customerText:text,history:[args.history[0],{role:"user",content:text}]}),false,text);
  }
});

test("AI-led location fallback supplies only verified branch facts without a scripted invitation",()=>{
  const {confirmedSingleBranchLocationAnswer,verifyLocationDraft}=require("../src/utils/verifiedPricingBusinessFacts");
  const branches=[{name:"Petaling Jaya",address:"12 Jalan 19, Petaling Jaya, Selangor"}];
  for(const [lang,question] of [["zh","地址在哪里?"],["en","Where is your clinic?"],["ms","Di mana lokasi klinik?"]]){
    const options={customerText:question,branches,language:lang,resolvedLanguage:lang,modelLocationOnly:true};
    const expected=confirmedSingleBranchLocationAnswer(options);
    const actual=confirmedSingleBranchLocationAnswer({...options,modelLocationOnly:false,omitInvitation:true});
    assert.ok(expected,question);
    assert.ok(actual,question);
    assert.equal(actual.reply,expected.reply);
    assert.ok(actual.reply.includes(branches[0].address));
    assert.doesNotMatch(actual.reply,/\?|？/);
  }
});

test("model sales decisions require current evidence; reopening requires a genuine enquiry",()=>{
 const {salesFollowUpIntent}=require("../src/utils/neutroAiReplyAuthority");
 const config={businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled"};
 const decide=(text,state,extra={},verifiedReopen=false)=>salesFollowUpIntent({config,customerText:text,verifiedReopen,parsed:{
   structured:true,outcome:"normal",details:{salesFollowUpIntent:state,salesFollowUpEvidence:text},...extra}});
 for(const value of ["哦！太远了","我stay ipoh","我在penang的","Sorry ur place is a bit far for me"]){
   assert.equal(decide(value,"declined"),null,value);
   assert.equal(decide(value,"deferred"),null,value);
 }
 assert.equal(decide("离我家远，所以不去了。谢谢你","declined"),"declined");
 assert.equal(decide("等确定了，我再联系你","deferred"),"deferred");
 assert.equal(decide("Ok","declined"),null);
 const vendor="Hi boss, is this Neutro Sense TCM Centre? We can make a free website for ur business, under dorraim.net. Want?";
 assert.equal(decide(vendor,"non_customer"),"non_customer");
 assert.equal(decide(vendor,"non_customer",{serviceQuery:true}),null);
 assert.equal(decide("How much?","non_customer",{priceQuery:true}),null);
 assert.equal(decide("Hi","non_customer"),null);
 const base={config,customerText:"How much?",verifiedReopen:true,priorNonCustomer:true,parsed:{structured:true,outcome:"normal",priceQuery:true,details:{}}};
 assert.equal(salesFollowUpIntent(base),"reopened");
 assert.equal(salesFollowUpIntent({...base,priorNonCustomer:false}),null);
 assert.equal(salesFollowUpIntent({...base,verifiedReopen:false}),null);
 assert.equal(salesFollowUpIntent({...base,marketingStopQuestion:true}),null);
 assert.equal(salesFollowUpIntent({...base,parsed:{...base.parsed,details:{salesFollowUpIntent:"declined"}}}),null);
 assert.equal(decide("How much?","reopened",{priceQuery:true}),null);
 assert.equal(decide("How much?","reopened",{priceQuery:true},true),"reopened");
 assert.equal(decide("Thank you","reopened"),null);
 assert.equal(decide("Too far, how much?","declined",{priceQuery:true}),null);
 assert.equal(decide("太远了","declined",{details:{salesFollowUpIntent:"declined",salesFollowUpEvidence:"old"}}),null);
});
test("social OK and smile can end a delivered explicit closing, never an open invitation",()=>{
 const {canHonorNoReply}=require("../src/utils/neutroAiReplyAuthority");
 const config={businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled"};
 const check=(text,prior)=>canHonorNoReply({config,parsed:{structured:true,outcome:"no_reply",details:{}},customerText:text,
   history:[{role:"assistant",content:prior,pricingDeliveredBotMessage:true},{role:"user",content:text}]});
 assert.equal(check("Ok","好的，祝你有美好的一天，有过来随时找我们哦 😊"),true);
 assert.equal(check("😄","随时欢迎你～祝你顺心！"),true);
 assert.equal(check("Ok","你想安排预约吗？"),false);
 assert.equal(check("Ok","我们的门店在PJ。"),false);
 assert.equal(check("😄","请问哪天方便，祝你顺心"),false);
});

test("a second smile after a suppressed OK still closes, without skipping a new request",()=>{
 const {canHonorNoReply}=require("../src/utils/neutroAiReplyAuthority");
 const config={businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled"};
 const history=[{role:"assistant",content:"随时欢迎你～祝你顺心！",pricingDeliveredBotMessage:true},
 {role:"user",content:"Ok"},{role:"user",content:"😄"}];
 const args={config,parsed:{structured:true,outcome:"no_reply",details:{}},customerText:"😄",history};
 assert.equal(canHonorNoReply(args),true);
 assert.equal(canHonorNoReply({...args,history:[history[0],{role:"user",content:"How much?"},history[2]]}),false);
});

test("closure never bypasses open booking or payment restrictions",()=>{
 const {canHonorNoReply}=require("../src/utils/neutroAiReplyAuthority");
 const config={businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled"};
 for(const prior of ["You can arrange an appointment anytime, take care","随时欢迎你来预约","Feel free to contact us for booking"]){
  assert.equal(canHonorNoReply({config,parsed:{structured:true,outcome:"no_reply",details:{}},customerText:"Ok",
   history:[{role:"assistant",content:prior,pricingDeliveredBotMessage:true},{role:"user",content:"Ok"}]}),false,prior);
 }
});
test("sales preference write locks conversation, accepts older decisions and is idempotent by source",async()=>{
 const {persistSalesFollowUpIntent,SALES_STATE_INSERT_SQL}=require("../src/utils/neutroAiReplyAuthority");
 const calls=[];const db={connect:async()=>({query:async(sql,args)=>{calls.push({sql,args});return {rows:sql===SALES_STATE_INSERT_SQL?[{id:1}]:[]};},release(){}})};
 assert.equal(await persistSalesFollowUpIntent({database:db,contactId:2,inboundId:3,customerText:"Too far",intent:"declined"}),true);
 assert.equal(calls[0].sql,"BEGIN");assert.match(calls[1].sql,/pg_advisory_xact_lock/);
 assert.doesNotMatch(SALES_STATE_INSERT_SQL,/newer\.id>inbound\.id/);
 assert.match(SALES_STATE_INSERT_SQL,/existing\.metadata->>'inboundMessageId'/);
 assert.equal(calls.at(-1).sql,"COMMIT");
 calls.length=0;
 await persistSalesFollowUpIntent({database:db,contactId:2,inboundId:4,customerText:"How much?",intent:"reopened",onlyNonCustomer:true});
 assert.match(calls[2].sql,/ORDER BY source.id DESC,a.id DESC LIMIT 1/);
 assert.match(calls[2].sql,/='non_customer'/);
 assert.match(calls[2].sql,/source.whatsapp_customer_mutation IS NULL/);
});

test("AI reply authority rollout is independent, scoped and reversible",()=>{
 const {resolveAiReplyAuthorityMode,suppressConversationalRewrite}=require("../src/utils/neutroAiReplyAuthority");
 const base={businessType:"tcm_clinic",businessName:"Neutro Sense TCM",aiPricingIntentMode:"enabled"};
 for(const mode of [undefined,"legacy","invalid"]){
  const config={...base,aiReplyAuthorityMode:mode};
  assert.equal(resolveAiReplyAuthorityMode(config),"legacy");
  assert.equal(suppressConversationalRewrite(config,null,"unapprovedPriceClarification"),false);
 }
 for(const mode of ["observe","enabled"]){
  const config={...base,aiReplyAuthorityMode:mode};
  assert.equal(resolveAiReplyAuthorityMode(config),mode);
  for(const reason of ["unapprovedPriceClarification","improveRepeatedPriceClarification","rejectedModelPricingClarification","optionalComboUpsell"])
   assert.equal(suppressConversationalRewrite(config,null,reason),true,reason);
  for(const reason of ["clinicalSafety","ensureVerifiedPriceReply","guardAiAppointmentReply","marketingStopReply","guardUnconfirmedMediaPromise","correctReplyLanguage","staffPriceConflict","fixedAdFirstReply"])
   assert.equal(suppressConversationalRewrite(config,null,reason),false,reason);
  assert.equal(resolveAiReplyAuthorityMode({...config,aiPricingIntentMode:"shadow"}),"legacy");
  assert.equal(resolveAiReplyAuthorityMode({...config,businessName:"Other Clinic"}),"legacy");
 }
});
test("observation records skipped optional rewrites without storing content",()=>{
 const {suppressConversationalRewrite}=require("../src/utils/neutroAiReplyAuthority");
 const logs=[],audit=createReplyOverrideAudit(x=>logs.push(x));
 const config={businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled",aiReplyAuthorityMode:"observe"};
 assert.equal(suppressConversationalRewrite(config,audit,"improveRepeatedPriceClarification"),true);
 audit.flush({contactId:1,inboundId:2,original:"private draft",final:"private draft",outcome:"normal"});
 assert.equal(logs.length,1);
 assert.match(logs[0],/"suppressed":\["improveRepeatedPriceClarification"\]/u);
 assert.match(logs[0],/"changed":false/u);
 assert.doesNotMatch(logs[0],/private|unattributed/u);
 const enabled=createReplyOverrideAudit(x=>logs.push(x));
 assert.equal(suppressConversationalRewrite({...config,aiReplyAuthorityMode:"enabled"},enabled,"optionalComboUpsell"),true);
 enabled.flush({original:"unchanged",final:"unchanged",outcome:"normal"});
 assert.equal(logs.length,1);
});
test("unapproved pricing may preserve neutral wording but never unverified commercial claims",()=>{
 const {isSafeUnquotedReply}=require("../src/utils/verifiedPriceReply");
 for(const reply of ["你想了解哪个护理配套的费用呢？","我可以先帮你确认目前的价格哦 😊","你是想了解正式护理还是评估呢？","Which treatment do you mean?","Let me check the price with the centre.","Harga rawatan yang mana ya?","Saya boleh semak harga dahulu."]){
  assert.equal(isSafeUnquotedReply(reply),true,reply);
 }
 for(const reply of ["Package A RM388","现在只需 RM2️⃣6️⃣8️⃣","费用 88","Price 88","It costs eighty ringgit","费用八百","免费的","It is free","Percuma","RM100 优惠券","I'll send you the package details","我现在发给你参考看看","Saya akan hantar gambar promosi",""]){
  assert.equal(isSafeUnquotedReply(reply),false,reply);
 }
});
test("runtime only suppresses optional wording and optional combo media, not verified price or action decisions",()=>{
 const fs=require("node:fs"),path=require("node:path");
 const server=fs.readFileSync(path.join(__dirname,"../src/server.js"),"utf8");
 assert.match(server,/priced\.restored && priced\.optionalClarification === true && pricingAuthorityRequired && !approvedPricingDecision/u);
 assert.match(server,/!twoTreatmentQuote && !staffPriceConflict && !verifiedPriceService/u);
 assert.match(server,/isSafeUnquotedReply\(reply\) &&\s*suppressConversationalRewrite\(clinicConfig,replyOverrideAudit,"unapprovedPriceClarification"\)/u);
 assert.match(server,/comboOfferDecision\?\.mode==="suggestion" &&\s*suppressConversationalRewrite\(clinicConfig,replyOverrideAudit,"optionalComboUpsell"\)\)\s*comboOfferDecision=null/u);
 assert.match(server,/staffPriceConflict \|\| !isSafeUnquotedReply\(reply\)/u);
 assert.match(server,/reviewContinuationTextOnly = true;/u);
 assert.match(server,/guardAiAppointmentReply/u);
 assert.match(server,/resolveApprovedPricingAssessment/u);
 assert.match(server,/guardUnfulfilledPriceQuote/u);
 const repo=fs.readFileSync(path.join(__dirname,"../src/db/configRepo.js"),"utf8");
 const routes=fs.readFileSync(path.join(__dirname,"../src/routes/config.js"),"utf8");
 const settings=fs.readFileSync(path.join(__dirname,"../portal-frontend/src/pages/Settings.jsx"),"utf8");
 assert.match(repo,/"aiReplyAuthorityMode"/u);
 assert.match(routes,/aiReplyAuthorityMode: \(v\) => \["legacy", "observe", "enabled"\]\.includes\(v\)/u);
 assert.match(settings,/value=\{form\.aiReplyAuthorityMode\}/u);
});

test("assessment-first text rewrite is deferred only when the mandatory verified price formatter will run",()=>{
 const {deferAssessmentPricingRewrite}=require("../src/utils/neutroAiReplyAuthority");
 const config={businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled",
  aiReplyAuthorityMode:"enabled",automatedFollowUp:{assessmentFirstPricingEnabled:true}};
 const args={config,pricingAuthorityRequired:true,formatterWillRun:true};
 assert.equal(deferAssessmentPricingRewrite(args),true);
 for(const changes of [{formatterWillRun:false},{pricingAuthorityRequired:false},{marketingStopQuestion:"stop"},
  {config:{...config,aiReplyAuthorityMode:"legacy"}},{config:{...config,automatedFollowUp:{}}}]){
  assert.equal(deferAssessmentPricingRewrite({...args,...changes}),false);
 }
 const {ensureVerifiedPriceReply}=require("../src/utils/verifiedPriceReply");
 for(const reply of ["骨盆调理 RM999","Price RM999","RM999"]){
  const verified=ensureVerifiedPriceReply({customerText:"价格怎么算",reply,pricingDecision:null,
    priceRequested:true,preserveNaturalReply:true});
  assert.doesNotMatch(verified.reply,/RM999/u);
 }
});

test("zero-cost claims are not neutral and cannot escape the price formatter",()=>{
 const {isSafeUnquotedReply,hasComplimentaryPriceClaim,ensureVerifiedPriceReply}=require("../src/utils/verifiedPriceReply");
 for(const reply of ["不收费","不收取费用","收费为零","无需付款","No charge","at no cost","You don't have to pay","Zero fees","Tanpa caj","Tidak perlu bayar","Bayaran sifar"]){
  assert.equal(hasComplimentaryPriceClaim(reply),true,reply);
  assert.equal(isSafeUnquotedReply(reply),false,reply);
  for(const priceRequested of [false,true]){
   const result=ensureVerifiedPriceReply({customerText:priceRequested?"多少钱":"如何护理",reply,
    pricingDecision:null,priceRequested,aiFirstReplyAuthority:true});
   assert.equal(result.restored,true,reply);
   assert.notEqual(result.optionalClarification,true,reply);
   assert.equal(hasComplimentaryPriceClaim(result.reply),false,reply);
  }
 }
});
test("only optional price clarification may be suppressed; frequency and recovery facts remain mandatory",()=>{
 const {ensureVerifiedPriceReply}=require("../src/utils/verifiedPriceReply");
 const base={pricingDecision:null,priceRequested:true,preserveNaturalReply:true,aiFirstReplyAuthority:true};
 const safe=ensureVerifiedPriceReply({...base,customerText:"多少钱",reply:"请问你想了解哪项护理呢？"});
 assert.equal(safe.optionalClarification,true);
 for(const [customerText,reply] of [["多少钱？需要做几次？","保证三次见效"],["多少钱？恢复期多久？","没有恢复期"],["How much and how long is recovery?","No downtime guaranteed."],["Berapa harga? Berapa kali?","Tiga sesi dijamin."]]){
  const result=ensureVerifiedPriceReply({...base,customerText,reply});
  assert.equal(result.restored,true,customerText);
  assert.equal(result.optionalClarification,false,customerText);
  assert.notEqual(result.reply,reply);
 }
});
test("verified complimentary assessment wording is preserved only for that exact offer",()=>{
 const {verifiedComplimentaryAssessmentDraft,ensureVerifiedPriceReply}=require("../src/utils/verifiedPriceReply");
 const config=require("../src/config/clinicConfig");
 const prev=config.automatedFollowUp;
 try{
  config.automatedFollowUp={...prev,complimentaryAssessmentExperienceEnabled:true};
  const input={customerText:"1对1体态评估收费吗？",language:"zh",aiFirstReplyAuthority:true,preserveNaturalReply:true,pricingDecision:null};
  const good="是的😊 1对1体态评估+体验是免费的哦";
  assert.equal(verifiedComplimentaryAssessmentDraft(good,"zh"),true);
  assert.equal(ensureVerifiedPriceReply({...input,reply:good}).reply,good);
  for(const reply of ["骨盆调理不收费","1对1体态评估+体验免费，正式疗程也免费","1对1体态评估+体验免费，保证一次见效","1对1体态评估+体验免费，已帮你预约"]){
   assert.equal(verifiedComplimentaryAssessmentDraft(reply,"zh"),false);
   assert.notEqual(ensureVerifiedPriceReply({...input,reply}).reply,reply);
  }
 }finally{config.automatedFollowUp=prev;}
});
test("neutral wording cannot veto independently approved promotion artwork",()=>{
 const {allowsApprovedPromotionWithoutTextQuote}=require("../src/utils/verifiedPriceReply");
 const decision={source:"model_led_customer_context",type:"price",treatment:"骨盆调理",prices:[{name:"Package A",price:"RM388"},{name:"Package B",price:"RM268"}]};
 for(const reply of ["目前有两个护理配套哦 😊","Of course, we have two care packages.","Boleh, kami ada dua pakej penjagaan."]){
  assert.equal(allowsApprovedPromotionWithoutTextQuote({decision,reply}),true,reply);
  assert.equal(allowsApprovedPromotionWithoutTextQuote({decision:null,reply}),false);
 }
 for(const reply of ["Package A RM999","Package A RM388","不收费","No charge","我会发送图片给你","保证三次见效"]){
  assert.equal(allowsApprovedPromotionWithoutTextQuote({decision,reply}),false,reply);
 }
});

test("verified administrative and campaign drafts can retain courtesy without changing facts or review state",()=>{
 const {selectVerifiedRoutineReply,routineReviewTextOnlyState}=require("../src/utils/neutroAiReplyAuthority");
 const {confirmedBusinessHoursAnswer,verifyBusinessHoursDraft}=require("../src/utils/verifiedPricingBusinessFacts");
 const config={businessType:"tcm_clinic",businessName:"Neutro Sense TCM",aiPricingIntentMode:"enabled",aiReplyAuthorityMode:"enabled"};
 const answer=confirmedBusinessHoursAnswer({customerText:"Opening hours?",language:"en",hours:{weekly:{
  monday:null,tuesday:{open:"10:00",close:"20:00"},wednesday:{open:"10:00",close:"20:00"},thursday:{open:"10:00",close:"20:00"},friday:{open:"10:00",close:"20:00"},saturday:{open:"10:00",close:"18:00"},sunday:{open:"10:00",close:"18:00"}
 }}});
 assert.ok(answer);
 const draft="Hello 😊 "+answer.reply+" Thank you.";
 assert.equal(verifyBusinessHoursDraft(draft,answer,{allowNeutralCourtesy:true}),true);
 assert.equal(selectVerifiedRoutineReply({config,answer,draft,language:"en"}),draft);
 for(const bad of [draft+" Monday appointments available.",draft.replace("20:00","22:00"),draft+" RM68",draft+" Booked."]){
  assert.equal(verifyBusinessHoursDraft(bad,answer,{allowNeutralCourtesy:true}),false);
  assert.equal(selectVerifiedRoutineReply({config,answer,draft:bad,language:"en"}),answer.reply);
 }
 const campaign={kind:"verified_rm68_campaign",reply:"The centre needs to confirm availability."};
 const campaignDraft="Hello! "+campaign.reply+" Thanks!";
 assert.equal(selectVerifiedRoutineReply({config,answer:campaign,draft:campaignDraft,language:"en"}),campaignDraft);
 assert.equal(selectVerifiedRoutineReply({config,answer:campaign,draft:campaignDraft+" You're booked.",language:"en"}),campaign.reply);
 assert.equal(selectVerifiedRoutineReply({config:{...config,aiReplyAuthorityMode:"legacy"},answer:campaign,draft:campaignDraft,language:"en"}),campaign.reply);
 assert.equal(routineReviewTextOnlyState({pendingClinicalReview:true},campaignDraft),null);
});

test("verified complimentary assessment invitations remain natural without authorizing free paid treatments",()=>{
 const {ensureVerifiedPriceReply,verifiedComplimentaryAssessmentInvitation}=require("../src/utils/verifiedPriceReply");
 const config=require("../src/config/clinicConfig"),previous=config.automatedFollowUp;
 try {
  const good=[
   ["zh","我们可以先帮您安排免费的1对1体态评估及体验哦 😊"],
   ["en","We can arrange a complimentary 1-on-1 posture assessment and introductory experience."],
   ["ms","Kami boleh aturkan penilaian postur 1-ke-1 dan sesi pengenalan percuma."]
  ];
  for(const enabled of [true,false]){
   config.automatedFollowUp={...previous,complimentaryAssessmentExperienceEnabled:enabled};
   for(const [language,reply] of good){
    assert.equal(verifiedComplimentaryAssessmentInvitation(reply,language),true,reply);
    const input={customerText:"I want to know about pelvic care",reply,language,pricingDecision:null,
      aiFirstReplyAuthority:true,preserveNaturalReply:true,priceRequested:false};
    const result=ensureVerifiedPriceReply(input);
    assert.equal(result.reply===reply,enabled,reply);
   }
  }
  config.automatedFollowUp={...previous,complimentaryAssessmentExperienceEnabled:true};
  const correct=good[0][1];
  const combined="我们会先了解您的体态情况。"+correct;
  assert.equal(ensureVerifiedPriceReply({customerText:"想了解骨盆调理",reply:combined,pricingDecision:null,aiFirstReplyAuthority:true}).reply,combined);
  for(const reply of [correct+"，正式疗程也免费",correct+"。骨盆调理不收费",correct+"。已预约成功，免费",correct+"。保证三次见效",correct+"。RM999"]){
   const result=ensureVerifiedPriceReply({customerText:"想了解骨盆调理",reply,pricingDecision:null,aiFirstReplyAuthority:true});
   assert.notEqual(result.reply,reply,reply);
  }
 }finally{config.automatedFollowUp=previous;}
});
test("actual rejected-price boundary retains independently verified guidance and never reauthorizes media",()=>{
 const fs=require("node:fs"),vm=require("node:vm");
 const {ensureVerifiedPriceReply,isSafeUnquotedReply}=require("../src/utils/verifiedPriceReply");
 const {suppressConversationalRewrite,createReplyOverrideAudit}=require("../src/utils/neutroAiReplyAuthority");
 const source=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=source.indexOf("    if ((staffPriceConflict || rejectedModelPricing) && !flagged");
 const end=source.indexOf("    // A generic recovery choice",start);
 assert.ok(start>0&&end>start);
 for(const [text,draft,language] of [
  ["多少钱？恢复期多久？","保证没有恢复期","zh"],
  ["How much and how many sessions?","Guaranteed cure after three sessions","en"],
  ["Berapa harga? Berapa kali?","Tiga sesi dijamin.","ms"]
 ]){
  const result=ensureVerifiedPriceReply({customerText:text,reply:draft,language,pricingDecision:null,priceRequested:true,aiFirstReplyAuthority:true});
  assert.ok(result.verifiedNonPriceGuidance,text);
  for(const staffPriceConflict of [true,false]){
   const ctx={text,reply:result.reply,verifiedPricingNonPriceGuidance:result.verifiedNonPriceGuidance,
    staffPriceConflict,rejectedModelPricing:!staffPriceConflict,flagged:false,bookingReady:false,
    rm68CampaignContinuationTextOnly:false,repeatVisitPriceReply:null,marketingStopQuestion:false,
    reviewContinuationTextOnly:false,naturalReplyAuthority:true,mediaLanguage:language,
    clinicConfig:{businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled",aiReplyAuthorityMode:"enabled"},
    replyOverrideAudit:createReplyOverrideAudit(()=>{}),isSafeUnquotedReply,suppressConversationalRewrite,
    shouldRewriteRejectedPricingReply:()=>true};
   const final=vm.runInNewContext(source.slice(start,end)+"\n({reply,reviewContinuationTextOnly})",ctx);
   assert.ok(final.reply.includes(result.verifiedNonPriceGuidance),final.reply);
   assert.equal(final.reply.split(result.verifiedNonPriceGuidance).length,2);
   assert.equal(final.reviewContinuationTextOnly,true);
   assert.ok(!final.reply.includes(draft));
  }
 }
});

test("live package A regression preserves all four configured inclusions after removing an unauthorized quote",()=>{
 const {ensureVerifiedPriceReply}=require("../src/utils/verifiedPriceReply");
 const fixture=require("./fixtures/neutro-pricing-assessment-20261127.json");
 const pack=fixture.promotions[0].packages.find(p=>p.name==="Package A");
 const cases=[
  ["zh","Package A 包含什么？","Package A（尊享护理配套｜全程约2小时30分钟）包含：","额外收费 RM999","我们会发送图片给你"],
  ["en","What does Package A include?","Package A (2 hours 30 minutes) includes:","Price RM999","I will send the image"],
  ["ms","Apa yang termasuk dalam Pakej A?","Pakej A (2 jam 30 minit) termasuk:","Harga RM999","Saya akan hantar gambar"],
 ];
 for(const [language,customerText,heading,wrongPrice,mediaPromise] of cases){
  const items=pack.mediaTranslations[language].caption.split("\n").filter(x=>x.startsWith("✅"));
  assert.equal(items.length,4);
  const valid=[heading,...items].join("\n");
  const base={customerText,language,pricingDecision:null,priceRequested:false,aiFirstReplyAuthority:true,preserveNaturalReply:true,
   services:fixture.services,serviceAliases:fixture.serviceAliases,promotions:fixture.promotions};
  const draft=[heading,items[0],items[1],wrongPrice,items[2],items[3],mediaPromise].join("\n");
  const result=ensureVerifiedPriceReply({...base,reply:draft});
  assert.equal(result.restored,true,language);
  assert.equal(result.reply,valid,language);
  assert.equal(ensureVerifiedPriceReply({...base,reply:valid}).reply,valid,language);
  const legacy=ensureVerifiedPriceReply({...base,aiFirstReplyAuthority:false,reply:draft});
  assert.ok(!legacy.reply.includes(items[3]),"legacy cap remains unchanged");
 }
});
test("AI-first commercial cleanup retains complete clauses rather than cutting at 340 characters",()=>{
 const {ensureVerifiedPriceReply}=require("../src/utils/verifiedPriceReply");
 const lines=Array.from({length:7},()=> "Our practitioner explains the care process and what to expect during your visit.");
 const safe=lines.join("\n");
 assert.ok(safe.length>340);
 const result=ensureVerifiedPriceReply({customerText:"Tell me about the care process",reply:safe+"\nPrice RM999",
  pricingDecision:null,priceRequested:false,language:"en",aiFirstReplyAuthority:true});
 assert.equal(result.reply,safe);
});
test("simple acknowledgement does not restart treatment introduction after mandatory pricing cleanup",()=>{
 const {ensureVerifiedPriceReply}=require("../src/utils/verifiedPriceReply");
 for(const [language,customerText,safe,unsafe,expected] of [
  ["zh","哦","好的呀 😊","骨盆调理现在只需 RM999","好的哦 😊"],
  ["en","I see","Okay 😊","Price RM999","Of course 😊"],
  ["ms","Baik","Baik ya 😊","Harga RM999","Baik 😊"]
 ]){
  const input={customerText,language,pricingDecision:null,priceRequested:false,aiFirstReplyAuthority:true,preserveNaturalReply:true};
  const untouched=ensureVerifiedPriceReply({...input,reply:safe});
  assert.equal(untouched.restored,false);
  assert.equal(untouched.reply,safe);
  const corrected=ensureVerifiedPriceReply({...input,reply:unsafe});
  assert.equal(corrected.restored,true);
  assert.equal(corrected.reply,expected);
  const mixed=ensureVerifiedPriceReply({...input,reply:safe+"\n"+unsafe});
  assert.equal(mixed.reply,safe);
  assert.doesNotMatch(ensureVerifiedPriceReply({...input,reply:"No charge"}).reply,/no charge/iu);
  assert.notEqual(ensureVerifiedPriceReply({...input,customerText:customerText+"，多少钱？",priceRequested:true,reply:unsafe}).reply,expected);
 }
});

test("real prompt retrieval includes complete current package facts without treating detail enquiry as a price request",()=>{
 const config=require("../src/config/clinicConfig");
 const {buildConversationPromptContext}=require("../src/utils/conversationPromptContext");
 const {buildSystemPrompt}=require("../src/utils/systemPrompt");
 const fixture=require("./fixtures/neutro-pricing-assessment-20261127.json");
 const previous={...config};
 const promotions=fixture.promotions;
 try{
  Object.assign(config,{businessType:"tcm_clinic",businessName:"Neutro Sense TCM",aiPricingIntentMode:"enabled",
   aiReplyAuthorityMode:"observe",automatedFollowUp:{...config.automatedFollowUp,assessmentFirstPricingEnabled:true},
   services:fixture.services,serviceAliases:fixture.serviceAliases,promotions});
  const prefix=[{role:"user",content:"我想了解骨盆调理"},{role:"assistant",content:"骨盆调理目前有 Package A 和 Package B。"},
    {role:"user",content:"价格怎么算"},{role:"assistant",content:"Package A RM388，Package B RM268"}];
  for(const [language,currentCustomerText] of [["zh","Package A 包含什么？"],["en","What does Package A include?"],["ms","Apa yang termasuk dalam Pakej A?"]]){
   const conversationContext=buildConversationPromptContext([...prefix,{role:"user",content:currentCustomerText}]);
   assert.equal(conversationContext.packageDetailIntent,true,currentCustomerText);
   assert.deepEqual(conversationContext.relevantServiceNames,["骨盆调理"]);
   const prompt=buildSystemPrompt({conversationContext,replyLanguage:language});
   const section=prompt.split("- VERIFIED PACKAGE INCLUSIONS for this care-scope question")[1]?.split("VERIFIED PRICE REFERENCE")[0];
   assert.ok(section,currentCustomerText);
   for(const fact of ["骨盆调整与体态矫正疗程","全身通十二经络按摩","子宫草药护理","AI 身体检测","骨盆调整 与体态矫正疗程"])assert.ok(section.includes(fact),fact);
   assert.doesNotMatch(section,/RM\s*(?:100|388|268|488|368)|优惠券限时领取/u);
   assert.match(section,/include every listed care item/);
   if(language==="en")assert.match(section,/Herbal womb care/);
   if(language==="ms")assert.match(section,/Penjagaan rahim dengan herba/);
  }
  for(const text of ["哦","谢谢，我考虑一下","我想了解3D 小颜术"]){
   const conversationContext=buildConversationPromptContext([...prefix,{role:"user",content:text}]);
   assert.equal(conversationContext.packageDetailIntent,false,text);
   assert.doesNotMatch(buildSystemPrompt({conversationContext,replyLanguage:"zh"}),/include every listed care item/);
  }
  const context=buildConversationPromptContext([...prefix,{role:"user",content:"Package A 包含什么？"},{role:"assistant",content:"有四项护理。"},{role:"user",content:"需要多久？"}]);
  assert.equal(context.packageDetailIntent,true);
  config.aiReplyAuthorityMode="legacy";
  assert.doesNotMatch(buildSystemPrompt({conversationContext:context,replyLanguage:"zh"}),/include every listed care item/);
 }finally{Object.assign(config,previous);}
});

test("actual downstream outbound reply flow retains cleaned acknowledgements and complete package details",async()=>{
 const fs=require("node:fs"),vm=require("node:vm");
 const source=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=source.indexOf("    // Last assembled-text boundary before Meta/Neon outbound reservation.");
 const end=source.indexOf("    if (sendOutcome.sendResult.cancelled)",source.indexOf("    replyOverrideAudit.flush({contactId:contact.id,inboundId:savedInbound.id,\n      original:originalModelReply,final:reply",start));
 assert.ok(start>0&&end>start);
 assert.match(source,/shouldBlockRejectedModelPricing,\s*shouldRewriteRejectedPricingReply,/);
 const util={};
 for(const name of ["initialOfferReplyGuard","verifiedPriceReply","aiPricingIntentDecision","neutroAiReplyAuthority",
  "customerEnquiryEvidence","complimentaryAssessmentExperience","shadowPriceException","neutroComboOfferReply",
  "unconfirmedMediaPromiseGuard","repeatedPriceClarification","verifiedPricingBusinessFacts","neutroBreastRm68Campaign",
  "neutroAdministrativeReviewReply","neutroUnverifiedPulseDepth","appointmentCancellationSafety","attentionTriggers",
  "aiReviewPolicy","appointmentHoursGuard","replyLanguageGuard","verifiedSpecialReply","finalPricingMediaAuthority","resultMediaTrigger","aiSilentReviewPolicy","appointmentInviteContinuity","repeatVisitPriceReply"])
  Object.assign(util,require("../src/utils/"+name));
 const fixture=require("./fixtures/neutro-pricing-assessment-20261127.json");
 const now=Date.now();
 const baseHistory=[{role:"user",content:"我想了解骨盆调理",pricingCreatedAtMs:now-60000},
  {role:"assistant",content:"骨盆调理有 Package A 和 Package B。",pricingCreatedAtMs:now-30000,pricingDeliveredBotMessage:true}];
 const clinicConfig={businessName:"Neutro Sense TCM",businessType:"tcm_clinic",aiPricingIntentMode:"enabled",aiReplyAuthorityMode:"observe",
  automatedFollowUp:{assessmentFirstPricingEnabled:true,complimentaryAssessmentExperienceEnabled:true},services:fixture.services,
  serviceAliases:fixture.serviceAliases,promotions:fixture.promotions,resultMedia:[],branches:[],hours:{weekly:{monday:null,tuesday:{open:"10:00",close:"20:00"},wednesday:{open:"10:00",close:"20:00"},thursday:{open:"10:00",close:"20:00"},friday:{open:"10:00",close:"20:00"},saturday:{open:"10:00",close:"18:00"},sunday:{open:"10:00",close:"18:00"}}}};
 const run=async({text,reply,mediaLanguage="zh",rejectedModelPricing=false,owned=true,correctedReply=null,channel="whatsapp",senderId=1,mode="observe",falseCommercialMetadata=false})=>{
  const sends=[];
  const history=[...baseHistory,{role:"user",content:text,pricingCreatedAtMs:now}];
  const ctx={...util,clinicConfig:{...clinicConfig,aiReplyAuthorityMode:mode},text,reply,mediaLanguage,history,commercialHistory:history,
    unresolvedAssessmentPrice:false,
    // This fixture tests required outbound acknowledgements and package answers.
    // Optional closure is exercised separately with the real closure predicate.
    optionalClosedTurn:false,
    originalModelReply:reply,languageCheckedModelReply:reply,replyOverrideAudit:util.createReplyOverrideAudit(()=>{}),
    contact:{id:7,whatsapp_sender_id:senderId},savedInbound:{id:41,created_at:new Date(now).toISOString()},processingJobId:1,from:"test",channel,
    isFirstMessage:false,wasFirstMessage:false,flagged:false,reviewRequired:false,reviewType:null,bookingReady:false,
    priceQuery:false,packageQuery:false,serviceQuery:false,serviceQuerySource:null,details:null,
    marketingStopQuestion:null,keywordReason:null,urgentSafety:false,clinicalAcknowledgement:null,
    aiPricingEnabled:true,aiPricingMode:"enabled",pricingAuthorityRequired:true,naturalReplyAuthority:true,preserveTwoTreatmentDraft:false,
    fixedAdFirstReply:null,verifiedAdOpeningUnavailable:false,verifiedPriceService:null,clarifiedPriceService:null,approvedPricingDecision:null,
    authorizedPricingInput:null,numberedPricingSelection:null,shadowPriceException:null,scopedPackagePrice:null,
    twoTreatmentQuote:null,staffPriceConflict:false,exceptionalPricingCandidate:null,pricingDecision:null,
    pelvicPackageComparison:null,regularPriceReply:null,modelPricingStage:null,reviewContinuationTextOnly:false,modelLocationOnly:false,
    rejectedModelPricing,verifiedBookingForHours:null,staffReminderAcceptance:null,appointmentTurnContext:null,recoveryPromptProof:null,recoveryOther:false,acceptedSalesDecision:null,
    aiCancellationKey:null,canSendAutomatedReply:()=>owned,responseAttempted:false,rm68ClinicalConcern:false,
    resolveNeutroSubsequentPricing:require("../src/services/neutroSubsequentPricingService").createNeutroSubsequentPricingService({
      wasMediaRecentlySent:async()=>false,hasRecentAcceptedPackageSuggestion:async()=>false}),
    getAiOwnedContact:async contact=>owned?contact:null,
    deferPendingCheck:()=>{},replyBatchPrefixJobIds:[],
    sendTrackedText:async(contact,value,origin,options)=>{assert.equal(typeof options.deferPendingCheck,"function");sends.push(value);return {sendResult:{success:true}};},
    console:{warn(){},info(){},log(){},error(){}},
  };
  ctx.require=path=>require(path.replace("./utils/","../src/utils/"));
  ctx.replyOverrideAudit.modelText(reply);
  if(falseCommercialMetadata){
    const modelIntent={structured:true,outcome:"normal",priceQuery:true,packageQuery:true,treatment:"骨盆调理",serviceQuery:true,promotionOption:"Package A"};
    const candidate=util.resolveModelLedPricingDecision({...clinicConfig,customerText:text,conversationHistory:history,modelIntent,now,allowOfferEnquiries:true});
    assert.equal(candidate,null,text);
    Object.assign(ctx,{priceQuery:true,packageQuery:true,modelPricingIntent:modelIntent,modelPricingStage:"first_trial",
      legacyPricingApproval:{decision:null},semanticPricingApproval:null,rejectedModelPricing:true});
    const resetStart=source.indexOf("    const futureOfferPermissionOnly =");
    const resetEnd=source.indexOf("    const selectedPricingApproval =",resetStart);
    vm.runInNewContext(source.slice(resetStart,resetEnd),ctx);
    assert.equal(ctx.priceQuery,false);assert.equal(ctx.packageQuery,false);
  }
  ctx.reviewCorrectionInput=null;
  ctx.modelGetReply=ctx.replyOverrideAudit.wrapModel(async(_history,options)=>{
    if(falseCommercialMetadata)throw Error("optional correction unavailable");
    assert.equal(options.verifiedCopyContext,null);
    assert.ok(options.replyCorrectionContext);
    return {structured:true,outcome:"normal",text:correctedReply||reply,details:{}};
  },x=>x,{maxCalls:2});
  ctx.parseAiReplyResult=x=>x;
  ctx.contactsRepo={setAiReviewAttention:async()=>({ai_review_id:1})};
  ctx.recordPricingStage=()=>{};
  await vm.runInNewContext("(async()=>{\n"+source.slice(start,end)+"\n})()",ctx);
  return sends;
 };
 for(const [text,reply,expected,mediaLanguage] of [
   ["哦","骨盆调理现在只需 RM999","好的哦 😊","zh"],
   ["哦","好的呀 😊","好的呀 😊","zh"],
   ["I see","Price RM999","Of course 😊","en"],
   ["Baik","Harga RM999","Baik 😊","ms"],
 ]){
   for(const rejectedModelPricing of [true,false]){
     assert.deepEqual(await run({text,reply,mediaLanguage,rejectedModelPricing,correctedReply:expected}),[expected],text);
   }
 }
 for(const [text,answer,mediaLanguage] of [
  ["我骨盆很大，想收小","骨盆调理主要针对体态和周围肌肉紧张。","zh"],
  ["I want my hips to look smaller","Posture and muscle tension may affect the way your hips look.","en"],
  ["Saya nak kecilkan pinggul","Postur dan ketegangan otot boleh mempengaruhi bentuk pinggul.","ms"]
 ]){
   for(const mode of ["observe","enabled"]){
     for(const [channel,senderId] of [["whatsapp",1],["whatsapp",2],["messenger",1]]){
       assert.deepEqual(await run({text,reply:answer,mediaLanguage,mode,channel,senderId,falseCommercialMetadata:true}),[answer],text);
       assert.deepEqual(await run({text,reply:answer+"\nPrice RM999",mediaLanguage,mode,channel,senderId,falseCommercialMetadata:true}),[answer],text);
     }
   }
 }
 // Production inbound #29721: preserve the independently safe model wording
 // even if the optional correction provider is unavailable.
 const futureConsent="Hi～想了解 Neutro Sense TCM 9D 护理，有后续配套和优惠可以 WhatsApp 发我 😊";
 const answer="9D 护理会根据个人情况进行评估。";
 for(const mode of ["observe","enabled"]){
   for(const [channel,senderId] of [["whatsapp",1],["whatsapp",2],["messenger",1]]){
     for(const tail of ["","\n目前优惠价 RM488。","目前优惠价 RM488。"]){
       assert.deepEqual(await run({text:futureConsent,reply:answer+tail,mode,channel,senderId,falseCommercialMetadata:true}),[answer],futureConsent);
     }
   }
 }
 assert.deepEqual(await run({text:futureConsent,reply:answer+"\n目前优惠价 RM488。",owned:false,falseCommercialMetadata:true}),[]);
 const items=fixture.promotions[0].packages[0].mediaTranslations.zh.caption.split("\n").filter(s=>s.startsWith("✅"));
 const valid=["Package A 包含：",...items].join("\n");
 assert.deepEqual(await run({text:"Package A 包含什么？",reply:valid+"\nRM999",correctedReply:valid}),[valid]);
 assert.deepEqual(await run({text:"哦",reply:"骨盆调理 RM999",owned:false}),[]);
});

test("unfinished prompts without punctuation and negative or questioning emoji do not silently close",()=>{
 const {canHonorNoReply}=require("../src/utils/neutroAiReplyAuthority");
 const config={businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled"};
 const check=(text,prior)=>canHonorNoReply({config,parsed:{structured:true,outcome:"no_reply",details:{}},customerText:text,
  history:[{role:"assistant",content:prior,pricingDeliveredBotMessage:true},{role:"user",content:text}]});
 for(const value of ["❓","💰","👎","😡","😢"])assert.equal(check(value,"Have a lovely day!"),false,value);
 for(const prior of ["请问您想了解哪个疗程","Which treatment would you like to know more about","Harga untuk rawatan yang mana"]){
  assert.equal(check("Thank you",prior),false,prior);
 }
 for(const value of ["谢谢","😄","👍","OK"])assert.equal(check(value,"Have a lovely day!"),true,value);
 for(const prior of ["Reply A or B", "Choose 1 or 2. Have a lovely day!", "回复A或B", "请选择A或B，祝你顺心", "Balas A atau B", "Pilih rawatan A atau B", "A / B"]){
   for(const value of ["👍","谢谢","OK"]) assert.equal(check(value,prior),false,prior+" "+value);
 }
 assert.equal(check("👍","We offer pelvic correction."),false);
});

test("persisted structured review preserves a complete current-turn quotation without assuming medical attribution",()=>{
  const {selectReviewDraft}=require("../src/utils/neutroAiReplyAuthority");
  const customerText="My chest area would need less stress";
  const draft='You mentioned “My chest area would need less stress”. Your medical team needs to confirm whether the treatment is suitable before proceeding.';
  const context={structuredReview:true,persisted:true,customerText,draft,requireContext:true};
  assert.equal(selectReviewDraft("clinical","en",context),draft);
  assert.equal(recordedReviewAcknowledgement("clinical","en",context),draft);
  for(const extra of [{persisted:false},{structuredReview:false},{customerText:"Hello"},{draft:draft+" It is safe."},{draft:draft+" We can avoid your chest."},{draft:draft+" Book now."},{draft:draft+" Of course."},{draft:draft+" RM388."},{draft:"Staff review requested"}]){
    assert.equal(selectReviewDraft("clinical","en",{...context,...extra}),null);
  }
  assert.equal(recordedReviewAcknowledgement("clinical","en",{...context,draft:"It is safe."}),recordedReviewAcknowledgement("clinical","en"));
});
test("review wording supports Chinese and Malay and does not trust assistant disclosures",()=>{
  const {selectReviewDraft}=require("../src/utils/neutroAiReplyAuthority");
  const base={structuredReview:true,persisted:true,requireContext:true};
  const zh="您提到“胸部不能受压”。需要先由您的医生评估是否适合护理。";
  const ms="Anda menyebut “Tekanan pada dada”. Doktor anda perlu mengesahkan kesesuaian rawatan sebelum diteruskan.";
  assert.equal(selectReviewDraft("clinical","zh",{...base,customerText:"胸部不能受压",draft:zh}),zh);
  assert.equal(selectReviewDraft("clinical","ms",{...base,customerText:"Tekanan pada dada",draft:ms}),ms);
  assert.equal(selectReviewDraft("clinical","zh",{...base,history:[{role:"assistant",content:"胸部不能受压"}],customerText:"你好",draft:zh}),null);
  const info='You mentioned “wheelchair access”. I will check this with our clinic team.';
  assert.equal(selectReviewDraft("information","en",{...base,customerText:"wheelchair access",draft:info}),info);
  assert.equal(selectReviewDraft("information","en",{...base,customerText:"wheelchair access",draft:info+" Your appointment is confirmed."}),null);
});
test("one correction can verify a natural paraphrase or generate grounded wording, but cannot grant action authority",async()=>{
  const {resolveReviewAcknowledgement}=require("../src/utils/neutroAiReplyAuthority");
  const context={structuredReview:true,persisted:true,allowCorrection:true,
    customerText:"My chest area would need less stress",
    draft:"I understand that you would prefer less pressure on your chest. Our practitioner needs to assess your situation."};
  const corrected={structured:true,outcome:"review_required",reviewType:"clinical",text:context.draft};
  const args={category:"clinical",language:"en",context,requireContext:true};
  let calls=0;
  const resolved=await resolveReviewAcknowledgement({...args,regenerate:async()=>{calls++;return corrected;}});
  assert.equal(resolved.source,"verified_model");assert.equal(resolved.reply,context.draft);assert.equal(calls,1);
  for(const bad of [{outcome:"normal"},{reviewType:"information"},{priceQuery:true},{bookingReady:true},{details:{appointmentPreference:"tomorrow"}},{text:context.draft+" It is safe."},{text:"I understand your concern about your pacemaker. Our practitioner needs to assess your situation."}]){
    const result=await resolveReviewAcknowledgement({...args,regenerate:async()=>({...corrected,...bad})});
    assert.equal(result.source,"fallback",JSON.stringify(bad));
  }
  const quoted='You mentioned “My chest area would need less stress”. Our practitioner needs to assess your situation.';
  const fallback=await resolveReviewAcknowledgement({...args,regenerate:async()=>({...corrected,text:quoted})});
  assert.deepEqual(fallback,{reply:quoted,source:"corrected_model"});
  assert.equal((await resolveReviewAcknowledgement({...args,context:{...context,draft:quoted},regenerate:async()=>{throw Error("must not regenerate an accepted draft")}})).source,"model");
  assert.equal((await resolveReviewAcknowledgement({...args,regenerate:async()=>{throw Error("provider unavailable")}})).source,"fallback");
  assert.equal((await resolveReviewAcknowledgement({...args,context:{...context,persisted:false},regenerate:async()=>{throw Error("must not regenerate without persistence")}})).source,"fallback");
  const specialty="Please seek a medical evaluation first.";
  const kept=await resolveReviewAcknowledgement({...args,context:{...context,draft:quoted},requiredSafetyText:specialty});
  assert.equal(kept.reply,'You mentioned “My chest area would need less stress”. '+specialty);
});
test("medical condition attribution, outdated context and treatment promises remain prohibited",()=>{
  const {selectReviewDraft}=require("../src/utils/neutroAiReplyAuthority");
  for(const [customerText,topic] of [
    ["I am not pregnant","your pregnancy"],
    ["My sister has diabetes","your diabetes"],
    ["I had surgery 20 years ago","your recent surgery"],
    ["My chest area would need less stress","your pacemaker"],
  ]){
    assert.equal(selectReviewDraft("clinical","en",{structuredReview:true,persisted:true,verifiedParaphrase:true,requireContext:true,customerText,draft:"I understand your concern about "+topic+". Our practitioner needs to assess your situation."}),null,customerText);
  }
});

test("natural contextual review courtesy and multiline wording survive an independent check",async()=>{
 const {resolveReviewAcknowledgement}=require("../src/utils/neutroAiReplyAuthority");
 const customerText="My chest area would need less stress";
 const draft="I understand your concern about pressure on your chest.\nI’ll highlight this to our practitioner for assessment.";
 const context={structuredReview:true,persisted:true,allowCorrection:true,customerText,draft};
 const result=await resolveReviewAcknowledgement({category:"clinical",language:"en",context,requireContext:true,
   regenerate:async()=>({structured:true,outcome:"review_required",reviewType:"clinical",text:draft})});
 assert.equal(result.source,"verified_model");assert.equal(result.reply,draft);
 for(const unsafe of ["Of course, "+draft,"Absolutely, "+draft,"Yes, "+draft,draft+" It is safe.",draft+" We can avoid your chest.",draft+" Book now.",draft.replace("pressure on your chest","your pacemaker")]){
  const r=await resolveReviewAcknowledgement({category:"clinical",language:"en",context:{...context,draft:unsafe},requireContext:true,
    regenerate:async()=>({structured:true,outcome:"review_required",reviewType:"clinical",text:unsafe})});
  assert.equal(r.source,"fallback",unsafe);
 }
});

test("multilingual contextual review permits neutral wording without implying suitability",()=>{
 const {selectReviewDraft}=require("../src/utils/neutroAiReplyAuthority");
 for(const [lang,customerText,draft,affirmative] of [
 ["zh","胸部受压","明白了，我理解您对胸部受压的顾虑。我会请中医师先评估您的情况。","当然，"],
 ["ms","tekanan pada dada","Baik, saya memahami kerisauan anda mengenai tekanan pada dada. Pengamal kami perlu menilai keadaan anda terlebih dahulu.","Ya, "]
 ]){
  const context={structuredReview:true,persisted:true,customerText,draft,requireContext:true};
  assert.equal(selectReviewDraft("clinical",lang,context),draft,lang);
  assert.equal(selectReviewDraft("clinical",lang,{...context,draft:affirmative+draft}),null,lang);
 }
});


test("prior-treatment clinical review keeps a targeted AI question, including a short goal continuation",async()=>{
  const {resolveReviewAcknowledgement}=require("../src/utils/neutroAiReplyAuthority");
  const inbound="上星期有做体雕护理在肚子\n如果这个周末做脉冲波调理 会有问题吗";
  const draft="请问您上个星期做的是哪一种体雕护理呢？";
  const context={structuredReview:true,persisted:true,allowCorrection:true,draft,customerText:inbound};
  const args={category:"clinical",language:"zh",requireContext:true,allowGenericFallback:false};
  let calls=0;
  const result=await resolveReviewAcknowledgement({...args,context,regenerate:async()=>{calls++;throw Error("unneeded");}});
  assert.equal(result.reply,draft);
  assert.equal(result.source,"model");
  assert.equal(calls,0);
  const correction={structured:true,outcome:"review_required",reviewType:"clinical",text:draft};
  const followUp={...context,draft:"想请问你具体想了解护理的哪一方面呢？",customerText:"瘦小腹",history:[{role:"user",content:inbound},{role:"assistant",content:"想请问你具体想了解护理的哪一方面呢？"},{role:"user",content:"瘦小腹"}]};
  const corrected=await resolveReviewAcknowledgement({...args,context:followUp,regenerate:async()=>correction});
  assert.equal(corrected.reply,draft);
  assert.equal(corrected.source,"corrected_model");
  for(const bad of [
    {...correction,text:draft+" 可以做。"},
    {...correction,text:"可以做吗？"},
    {...correction,text:"想请问你具体想了解护理的哪一方面呢？"},
    {...correction,text:draft,bookingReady:true},
    {...correction,text:draft,priceQuery:true},
    {...correction,text:draft,outcome:"normal"}
  ]){
    const rejected=await resolveReviewAcknowledgement({...args,context:followUp,regenerate:async()=>bad});
    assert.notEqual(rejected.reply,bad.text);
    assert.doesNotMatch(rejected.reply,/具体想了解护理的哪一方面/u);
  }
  const ungrounded=await resolveReviewAcknowledgement({...args,context:{...context,customerText:"瘦小腹",history:[]}});
  assert.notEqual(ungrounded.reply,draft);
  const safety="请先寻求医疗评估。";
  assert.equal((await resolveReviewAcknowledgement({...args,context,requiredSafetyText:safety,regenerate:async()=>correction})).reply,safety);
});

test("prior-treatment clinical clarification is multilingual and never implies clearance",async()=>{
  const {resolveReviewAcknowledgement}=require("../src/utils/neutroAiReplyAuthority");
  for(const [language,customerText,draft] of [
    ["en","I had body sculpting last week. Can I do pulse wave this weekend?","What type of body sculpting treatment did you have last week?"],
    ["ms","Saya buat rawatan badan minggu lepas. Boleh buat rawatan lagi?","Apakah jenis rawatan yang anda jalani minggu lepas?"],
    ["zh","上星期有做体雕护理在肚子","请问您之前做的是哪种体雕护理？目前腹部还有酸痛或红肿吗？"]
  ]){
    const args={category:"clinical",language,requireContext:true,allowGenericFallback:false,context:{structuredReview:true,persisted:true,customerText,draft}};
    assert.equal((await resolveReviewAcknowledgement(args)).reply,draft);
    assert.notEqual((await resolveReviewAcknowledgement({...args,context:{...args.context,persisted:false}})).reply,draft);
  }
});


test("clinical clarification accepts natural wording and advances through known facts",async()=>{
  const {resolveReviewAcknowledgement}=require("../src/utils/neutroAiReplyAuthority");
  const inbound="上星期有做体雕护理在肚子\n如果这个周末做脉冲波调理 会有问题吗";
  const user=content=>({role:"user",content});
  const bot=content=>({role:"assistant",content,pricingDeliveredBotMessage:true});
  const typeQuestion="您之前做的是冷冻溶脂还是射频体雕呢？";
  const symptomQuestion="请问您做完体雕后，腹部还有不舒服吗？";
  const review="是否适合护理仍需由中医师评估。";
  const base={category:"clinical",language:"zh",requireContext:true,allowGenericFallback:false};
  const run=(customerText,draft,history=[],extra={})=>resolveReviewAcknowledgement({...base,context:{structuredReview:true,persisted:true,allowCorrection:true,customerText,draft,history},...extra});
  for(const draft of [typeQuestion,symptomQuestion,"需要先了解您之前做的护理类型哦，请问是什么仪器呢？",typeQuestion+review]){
    assert.equal((await run(inbound,draft)).reply,draft,draft);
  }
  for(const answer of ["瘦小腹","只是想改善肚腩","不清楚"]){
    const history=[user(inbound),bot(typeQuestion),user(answer)];
    assert.equal((await run(answer,typeQuestion,history)).reply,typeQuestion,answer);
  }
  const answered=[user(inbound),bot(typeQuestion),user("冷冻溶脂")];
  assert.equal((await run("冷冻溶脂",symptomQuestion,answered)).reply,symptomQuestion);
  assert.notEqual((await run("冷冻溶脂",typeQuestion,answered)).reply,typeQuestion);
  const timing=[user(inbound),bot("请问您之前是哪一天做的护理？"),user("上个礼拜五做的")];
  assert.equal((await run("上个礼拜五做的",typeQuestion,timing)).reply,typeQuestion);
  for(const answer of ["已经没有痛了","没有淤青","没有"]){
    const history=[...answered,bot(symptomQuestion),user(answer)];
    assert.notEqual((await run(answer,symptomQuestion,history)).reply,symptomQuestion);
    let calls=0;
    const complete=await run(answer,symptomQuestion,history,{regenerate:async()=>{calls++;return {structured:true,outcome:"review_required",reviewType:"clinical",text:review};}});
    assert.equal(complete.reply,review);
    assert.equal(complete.source,"corrected_neutral_model");
    assert.equal(calls,1);
  }
  for(const draft of ["您可以进行射频还是冷冻溶脂呢？","请问您做的是哪一种护理呢？保证有效。","您之前做的护理可以马上进行吗？",typeQuestion+"预约吧。"]){
    assert.notEqual((await run(inbound,draft)).reply,draft);
  }
  assert.notEqual((await run("瘦小腹",typeQuestion,[user(inbound),bot("请问您想预约哪一天？"),user("瘦小腹")])).reply,typeQuestion);
  assert.notEqual((await run("瘦小腹",typeQuestion,[user(inbound),user("你们在哪里？"),bot(typeQuestion),user("瘦小腹")])).reply,typeQuestion);
  assert.notEqual((await run("瘦小腹",typeQuestion,[user(inbound),{...bot(typeQuestion),pricingStaffAuthored:true},user("瘦小腹")])).reply,typeQuestion);
});

test("clinical clarification asks only missing timing/type/symptoms and retains review across languages",async()=>{
  const {resolveReviewAcknowledgement}=require("../src/utils/neutroAiReplyAuthority");
  const user=content=>({role:"user",content});
  const bot=content=>({role:"assistant",content,pricingDeliveredBotMessage:true});
  for(const [language,inbound,first,answer,next,unsafe] of [
    ["en","I had body sculpting last week. Can I do pulse wave this weekend?","Was it fat freezing or radiofrequency treatment that you had last week?","Fat freezing","Do you still have any discomfort around the treated area?","Can you have radiofrequency or laser treatment?"],
    ["ms","Saya buat rawatan badan minggu lepas. Boleh buat rawatan lagi?","Apakah jenis rawatan yang anda jalani minggu lepas?","Suntikan","Adakah anda masih mengalami sakit atau bengkak di kawasan rawatan?","Boleh anda buat rawatan laser atau suntikan?"]
  ]){
    const args={category:"clinical",language,requireContext:true,allowGenericFallback:false};
    const run=(customerText,draft,history)=>resolveReviewAcknowledgement({...args,context:{structuredReview:true,persisted:true,customerText,draft,history}});
    assert.equal((await run(inbound,first,[])).reply,first);
    const history=[user(inbound),bot(first),user(answer)];
    assert.equal((await run(answer,next,history)).reply,next);
    assert.notEqual((await run(answer,first,history)).reply,first);
    assert.notEqual((await run(inbound,unsafe,[])).reply,unsafe);
  }
});


test("manual care and fascia tool answers retain context and do not repeat treatment type questions",async()=>{
  const {resolveReviewAcknowledgement}=require("../src/utils/neutroAiReplyAuthority");
  const user=content=>({role:"user",content});
  const bot=content=>({role:"assistant",content,pricingDeliveredBotMessage:true});
  const inbound="上星期有做体雕护理在肚子\n如果这个周末做脉冲波调理 会有问题吗";
  const legacy="想请问你具体想了解护理的哪一方面呢？";
  const typeQuestion="请问您之前做的是哪种体雕护理？";
  const symptoms="了解哦，请问您做完体雕后，腹部还有不舒服吗？";
  const history=[user(inbound),bot(legacy),user("瘦小腹"),bot(legacy),user("全程徒手和用筋膜刀")];
  const args={category:"clinical",language:"zh",requireContext:true,allowGenericFallback:false};
  const context={structuredReview:true,persisted:true,customerText:history.at(-1).content,history};
  assert.equal((await resolveReviewAcknowledgement({...args,context:{...context,draft:symptoms}})).reply,symptoms);
  assert.notEqual((await resolveReviewAcknowledgement({...args,context:{...context,draft:typeQuestion}})).reply,typeQuestion);
  const direct="上星期做了徒手和筋膜刀护理，周末可以做脉冲波吗？";
  assert.equal((await resolveReviewAcknowledgement({...args,context:{...context,customerText:direct,history:[],draft:symptoms}})).reply,symptoms);
  assert.notEqual((await resolveReviewAcknowledgement({...args,context:{...context,customerText:direct,history:[],draft:typeQuestion}})).reply,typeQuestion);
  const corrected="请问您做完体雕后，腹部还有不舒服吗？";
  assert.equal((await resolveReviewAcknowledgement({...args,context:{...context,draft:legacy,allowCorrection:true},
    regenerate:async()=>({structured:true,outcome:"review_required",reviewType:"clinical",text:corrected})})).reply,corrected);
  for(const draft of [symptoms+" 可以做脉冲波哦。",symptoms+" 预约吧。"]){
    assert.notEqual((await resolveReviewAcknowledgement({...args,context:{...context,draft}})).reply,draft);
  }
});


test("clinical clarification distinguishes actual previous treatment from negation, uncertainty and interest",async()=>{
  const {resolveReviewAcknowledgement}=require("../src/utils/neutroAiReplyAuthority");
  const draft="请问您之前做的是哪种体雕护理？";
  const base={category:"clinical",language:"zh",requireContext:true,allowGenericFallback:false};
  for(const customerText of [
    "上星期做了体雕护理，不是徒手，也不知道用什么仪器",
    "上星期做了体雕护理，请问是筋膜刀，还是射频比较适合？",
    "上星期做了体雕护理，想了解筋膜刀",
    "上星期做了体雕护理，不确定是不是筋膜刀",
  ]){
    const result=await resolveReviewAcknowledgement({...base,context:{structuredReview:true,persisted:true,customerText,draft}});
    assert.equal(result.reply,draft,customerText);
  }
  for(const customerText of [
    "上星期做了徒手和筋膜刀护理，周末可以做脉冲波吗？",
    "上星期做了体雕护理，用的是筋膜刀",
  ]){
    const result=await resolveReviewAcknowledgement({...base,context:{structuredReview:true,persisted:true,customerText,draft}});
    assert.notEqual(result.reply,draft);
  }
});


test("a callback stores the requested calendar date on a durable sales hold",async()=>{
 const {persistSalesFollowUpIntent}=require("../src/utils/neutroAiReplyAuthority");
 const calls=[]; const database={connect:async()=>({query:async(sql,args)=>{calls.push({sql,args});return {rows:[{id:1}]};},release(){}})};
 assert.equal(await persistSalesFollowUpIntent({database,contactId:9458,inboundId:26777,
   customerText:"Can ask me tomorewo I check my calendar",intent:"deferred",requestedCallbackDate:"2026-12-05"}),true);
 const write=calls.find(c=>/INSERT INTO lead_activities/.test(c.sql));
 assert.match(write.sql,/requestedCallbackDate/);
 assert.deepEqual(write.args,[9458,26777,"Can ask me tomorewo I check my calendar","deferred","2026-12-05"]);
});


test("routine review correction keeps model wording, with one bounded call and no new facts",async()=>{
 const {resolveReviewAcknowledgement}=require("../src/utils/neutroAiReplyAuthority");
 const cases=[
   ["clinical","zh","過後可以碰水嗎？ 因為我明天有下午kl 要去沖花水那些","我先帮你向中医师确认护理后多久可以碰水哦。"],
   ["information","zh","還是剩下1點","我帮你向门店确认是否只剩下1点的时段哦。"],
   ["information","en","Is 1pm the only remaining slot?","I'll check with our team whether 1pm is the only remaining slot."],
   ["information","ms","Masih ada slot pukul 1 petang?","Saya akan semak dengan pihak pusat sama ada slot pukul 1 petang masih ada."],
   ["information","en","Can I pay by credit card?","I'll check with our team whether credit card payments are accepted."]
 ];
 for(const [category,language,customerText,draft] of cases){
   let calls=0;
   const result=await resolveReviewAcknowledgement({category,language,requireContext:true,allowGenericFallback:false,preferNaturalWording:true,
     context:{persisted:true,allowCorrection:true,customerText,draft:"Staff review requested"},
     regenerate:async()=>{calls++;return {structured:true,outcome:"review_required",reviewType:category,text:draft};}});
   assert.equal(result.reply,draft,customerText);
   assert.equal(result.source,"corrected_model");
   assert.equal(calls,1);
 }
});
test("routine review cannot grant new availability, advice or actions; failed correction still acknowledges",async()=>{
 const {resolveReviewAcknowledgement}=require("../src/utils/neutroAiReplyAuthority");
 const run=(category,language,customerText,draft,details={})=>resolveReviewAcknowledgement({category,language,requireContext:true,allowGenericFallback:false,preferNaturalWording:true,
   context:{persisted:true,allowCorrection:true,customerText,draft:"Staff review requested"},
   regenerate:async()=>({structured:true,outcome:"review_required",reviewType:category,text:draft,...details})});
 for(const [category,language,current,draft] of [
   ["information","en","Is 1pm the only remaining slot?","I'll check with the team whether 1am is the remaining slot."],
   ["information","en","Is 1pm the only remaining slot?","I'll check with the team whether five pm is the remaining slot."],
   ["information","zh","還是剩下1點","我帮你向门店确认是否只剩下2点的时段。"],
   ["information","zh","還是剩下1點","我帮你向门店确认是否只剩下两点的时段。"],
   ["clinical","zh","過後可以碰水嗎？","我帮你向中医师确认是否可以碰水，1小时后就可以。"],
   ["clinical","zh","過後可以碰水嗎？","我帮你向中医师确认多久可以碰水因为这个护理能治好糖尿病。"],
   ["clinical","en","Can I shower afterwards?","I'll check with our team how long to wait before showering as this treatment eliminates toxins."],
   ["information","zh","還是剩下1點","我帮你向门店确认是否有空位，然后就可以直接做。"],
   ["clinical","zh","我怀孕了护理后可以碰水吗？","我先帮你向中医师确认护理后多久可以碰水。"]
 ])assert.notEqual((await run(category,language,current,draft)).reply,draft,draft);
 const draft="I'll check with our team whether 1pm is the only remaining slot.";
 assert.notEqual((await run("information","en","Is 1pm the only remaining slot?",draft,{bookingReady:true})).reply,draft);
 const failed=await resolveReviewAcknowledgement({category:"information",language:"en",allowGenericFallback:false,preferNaturalWording:true,
   context:{persisted:true,allowCorrection:true,customerText:"Can I pay by credit card?",draft:"Staff review requested"},
   regenerate:async()=>{throw Error("provider unavailable");}});
 assert.ok(failed.reply);
 assert.equal(failed.source,"safe_failure_fallback");
});

test("safe initial routine model text survives staff review without regeneration",async()=>{
 const {resolveReviewAcknowledgement}=require("../src/utils/neutroAiReplyAuthority");
 for(const [category,language,customerText,draft] of [
   ["clinical","zh","過後可以碰水嗎？","我先帮你向中医师确认护理后多久可以碰水哦。"],
   ["information","zh","還是剩下1點","我帮你向门店确认是否只剩下1点的时段哦。"],
   ["information","en","Is 1pm the only remaining slot?","I'll check with our team whether 1pm is the only remaining slot."]
 ]){
   for(const structuredReview of [true,false]){
     let calls=0;
     const result=await resolveReviewAcknowledgement({category,language,requireContext:true,allowGenericFallback:false,preferNaturalWording:true,
       context:{structuredReview,modelNormalDraft:!structuredReview,persisted:true,allowCorrection:true,customerText,draft},
       regenerate:async()=>{calls++;throw Error("must not regenerate safe draft");}});
     assert.equal(result.reply,draft);
     assert.equal(result.source,"model");
     assert.equal(calls,0);
   }
 }
});


test("AI-first price cleanup preserves natural affordability and treatment answers without quoting an unverified amount",()=>{
 const {ensureVerifiedPriceReply,isSafeUnquotedReply}=require("../src/utils/verifiedPriceReply");
 const cases=[
  ["en","It sounds quite expensive.","I understand the price is a concern. Take your time to decide.","The trial is RM999."],
  ["zh","如果需要4-6次，那也需要不少钱。","明白，费用确实是需要考虑的因素。你可以先考虑看看。","护理价格是 RM999。"],
  ["ms","Harga mahal.","Saya faham kos boleh menjadi pertimbangan. Ambil masa untuk membuat keputusan.","Harga RM999."],
  ["zh","我的肩颈一直很不舒服，而且经期腰酸，请问该选哪一项护理呢？","可以先了解针对肩颈和腰背的护理，中医师会根据你的情况评估。","护理价钱 RM999。"]
 ];
 for(const [language,customerText,answer,unverified] of cases){
  const result=ensureVerifiedPriceReply({customerText,reply:answer+"\n"+unverified,
    pricingDecision:null,priceRequested:false,language,aiFirstReplyAuthority:true,preserveNaturalReply:true});
  for(const sentence of answer.split(/(?<=[。.!?])\s*/u).filter(Boolean))assert.ok(result.reply.includes(sentence),JSON.stringify(result));
  assert.doesNotMatch(result.reply,/RM999/iu);
 }
 assert.equal(isSafeUnquotedReply("The price is a concern."),true);
 for(const unsafe of ["The price is 888.","The price is eight hundred.","Price is:","价格是888。","Free treatment.","The price is RM888.","Normal price RM888."]){
   assert.equal(isSafeUnquotedReply(unsafe),false,unsafe);
 }
});

test("information review correction preserves natural trust-recovery wording without requiring a repeated handoff sentence",async()=>{
 const {resolveReviewAcknowledgement}=require("../src/utils/neutroAiReplyAuthority");
 const cases=[
  ["en","That make me doubt then","I'm sorry for the confusion. I understand why you are concerned. I don't want to give you inaccurate information about the photo."],
  ["zh","这样我就有点怀疑了","不好意思让您产生疑虑了。关于这张照片的细节，我不想给您不准确的信息。"],
  ["ms","Saya jadi ragu-ragu","Maaf atas kekeliruan ini. Saya faham kebimbangan anda. Saya tidak mahu memberi maklumat yang tidak tepat tentang gambar itu."]
 ];
 for(const [language,customerText,draft] of cases){
  let calls=0;
  const result=await resolveReviewAcknowledgement({category:"information",language,requireContext:true,allowGenericFallback:false,preferNaturalWording:true,
   context:{persisted:true,structuredReview:true,allowCorrection:true,customerText,draft:"Staff review requested"},
   regenerate:async()=>{calls++;return {structured:true,outcome:"review_required",reviewType:"information",text:draft};}});
  assert.equal(result.reply,draft);assert.equal(result.source,"corrected_model");assert.equal(calls,1);
 }
});
test("relaxed information wording is not authority for medical, pricing, booking or unsupported affirmative claims",async()=>{
 const {resolveReviewAcknowledgement}=require("../src/utils/neutroAiReplyAuthority");
 const run=(draft,overrides={})=>resolveReviewAcknowledgement({category:"information",language:"en",requireContext:true,allowGenericFallback:false,preferNaturalWording:true,
  context:{persisted:true,structuredReview:true,allowCorrection:true,customerText:"That make me doubt then",draft:"Staff review requested"},
  regenerate:async()=>({structured:true,outcome:"review_required",reviewType:"information",text:draft,...overrides})});
 for(const draft of ["Yes, the photo is genuine.","The photo is genuine.","The treatment is safe for you.","Your appointment is confirmed.","The price is RM388.","Our team can treat your condition."]){assert.notEqual((await run(draft)).reply,draft);}
 const natural="I'm sorry for the confusion. I understand why you are concerned.";
 assert.notEqual((await run(natural,{bookingReady:true})).reply,natural);
 assert.notEqual((await run(natural,{reviewType:"clinical"})).reply,natural);
});


test("Neutro appointment validation does not replace a natural reply or bypass booking eligibility",()=>{
 const fs=require("node:fs"),vm=require("node:vm");
 const source=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=source.indexOf("      // Validation controls booking actions, not Neutro");
 const end=source.indexOf("      if (!checked.blocked",start);
 assert.ok(start>0&&end>start);
 for(const [naturalReplyAuthority,expected] of [[true,"Sure, I'll check 16 January at 11am with our team 😊"],[false,"Which date would suit you?"]]){
  const ctx={naturalReplyAuthority,reply:"Sure, I'll check 16 January at 11am with our team 😊",
   checked:{reply:"Which date would suit you?",blocked:true,issue:{status:"unknown"}},replyOverrideAudit:createReplyOverrideAudit(()=>{})};
  vm.runInNewContext(source.slice(start,end),ctx);
  assert.equal(ctx.reply,expected);
  assert.equal(ctx.checked.blocked,true);
 }
 assert.match(source,/naturalReplyAuthority \? validateNaturalAppointmentAction : appointmentMode/);
 const hold=source.slice(source.indexOf("    // Validate the final text after any other processing."),source.indexOf("    // Do not ask for a booking after a newer explicit price question."));
 assert.match(hold,/await contactsRepo\.setAiReviewAttention/);
 assert.match(hold,/return \{wasFirstMessage,keywordReason\}/);
 assert.doesNotMatch(hold,/reply\s*=\s*selected\.reply/);
 assert.doesNotMatch(hold,/catch\s*\(/);
});

test("AI-owned appointment facts detect real conflicts without generating replacement wording",()=>{
 const {buildAppointmentTurnContext,appointmentTurnFacts,naturalAppointmentReplyConflict,validateNaturalAppointmentAction}=require("../src/utils/appointmentHoursGuard");
 const receivedAt="2026-12-09T14:11:00Z", at=Date.parse("2026-12-09T14:10:00Z");
 const hours={weekly:Object.fromEntries(["monday","tuesday","wednesday","thursday","friday","saturday","sunday"].map(d=>[d,d==="monday"?null:{open:"10:00",close:d==="saturday"||d==="sunday"?"18:00":"20:00"}]))};
 const base={hours,receivedAt,now:receivedAt};
 const history=[{role:"user",content:"Is 16th January ok?",pricingCreatedAtMs:at,contextMessageId:1},
  {role:"assistant",content:"16th January (Friday) sounds good! What time or part of the day (morning, afternoon, or evening) would you prefer? I can check the availability with our team for you 😊",pricingCreatedAtMs:at+1000,pricingDeliveredBotMessage:true,contextMessageId:2},
  {role:"user",content:"Is 11am ok?",contextMessageId:3}];
 const context=buildAppointmentTurnContext({...base,history,inboundId:3,customerText:"Is 11am ok?"});
 assert.deepEqual(appointmentTurnFacts(context),{kind:"customer_preference",status:"valid_preference",date:"2027-01-16",weekday:"saturday",times:["11:00"],range:null,daypart:null,dates:null});
 const good="Sure! I'll check Saturday, 16 January at 11am with our team 😊";
 assert.equal(naturalAppointmentReplyConflict(good,context,{appointmentScheduling:true}),null);
 assert.equal(naturalAppointmentReplyConflict("Which date would suit you? I can check with the clinic 😊",context),"repeated_date_question");
 assert.equal(naturalAppointmentReplyConflict("16th January (Friday) at 11am sounds good!",context),"weekday_conflict");
 assert.equal(naturalAppointmentReplyConflict("Your appointment is confirmed.",context),"unverified_confirmation");
 assert.equal(naturalAppointmentReplyConflict("Sure, I'll check 16 January at 2pm with the team.",context,{appointmentScheduling:true}),"time_conflict");
 const valid=validateNaturalAppointmentAction({...context.options,requireValidPreference:true});
 assert.equal(valid.blocked,false);assert.equal(valid.recoveredPreference,true);assert.equal("reply" in valid,false);
 const closed=buildAppointmentTurnContext({...base,customerText:"Monday 11am"});
 assert.equal(naturalAppointmentReplyConflict("Monday 11am sounds good! I'll check with our team.",closed),"invalid_preference_not_explained");
 assert.equal(naturalAppointmentReplyConflict("We're closed on Monday. Would Tuesday work for you?",closed),null);
 assert.equal(validateNaturalAppointmentAction({...closed.options,requireValidPreference:true}).blocked,true);
 const reminder=buildAppointmentTurnContext({...base,customerText:"Yes confirm",staffReminderAcceptance:{date:"2026-12-10",minute:780}});
 assert.equal(appointmentTurnFacts(reminder).time,"13:00");
 assert.equal(naturalAppointmentReplyConflict("Which date would suit you?",reminder),"staff_reminder_conflict");
 assert.equal(naturalAppointmentReplyConflict("See you tomorrow at 1pm 😊",reminder),null);
 const unrelated=buildAppointmentTurnContext({...base,history,inboundId:3,customerText:"How much is the treatment?"});
 assert.equal(appointmentTurnFacts(unrelated),null);
});

test("appointment correction is bounded and happens before accepting model intent",()=>{
 const source=require("node:fs").readFileSync(require.resolve("../src/server.js"),"utf8");
 const before=source.indexOf("rawAiReply = await modelGetReply");
 const correction=source.indexOf("appointmentReplyCorrection:true",before);
 const accepted=source.indexOf("const salesState = salesFollowUpIntent",before);
 assert.ok(before>0&&before<correction&&correction<accepted);
 assert.equal((source.match(/appointmentReplyCorrection:true/g)||[]).length,1);
 assert.match(source.slice(before,accepted),/retry\.structured===true&&retry\.text&&/);
});

test("shared model-owned boundary sends authored wording, not backend replacements",async()=>{
 const {modelOwnedOutgoingDecision,finalizeModelOwnedWording}=require("../src/utils/neutroAiReplyAuthority");
 const {verifiedRoutineEquivalent}=require("../src/utils/verifiedSpecialReply");
 const config={businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled",aiReplyAuthorityMode:"enabled"};
 const draft="The current price is RM388.";
 const backend="The current price is RM388. Please choose a day.";
 const audit=createReplyOverrideAudit(()=>{});
 const parsed=text=>({structured:true,outcome:"normal",text,details:{}});
 let calls=0,answer=parsed(draft);
 const getReply=audit.wrapModel(async(history,options)=>{calls++;if(calls===2){assert.equal(options.verifiedCopyContext,null);assert.ok(options.replyCorrectionContext);assert.equal(history.at(-1).content,"How much?");}return answer;},x=>x,{maxCalls:2});
 await getReply([],{}); // generation alone does not establish approval
 assert.equal(audit.modelAuthored(draft),false);
 audit.modelText(draft); // accepted by the calling validator
 assert.equal(modelOwnedOutgoingDecision({config,audit,reply:draft,language:"en"}),"model");
 assert.equal(modelOwnedOutgoingDecision({config,audit,reply:backend,language:"en"}),"hold");
 assert.equal(modelOwnedOutgoingDecision({config,audit,reply:backend,language:"en",exception:true}),"configured_or_required");
 const options={config,audit,language:"en",getReply,parseReply:x=>x,customerText:"How much?",canSend:()=>true};
 let validated=0;
 const unchanged=await finalizeModelOwnedWording({...options,reply:draft,validate:value=>{validated++;return value===draft;}});
 assert.equal(validated,1);
 assert.deepEqual(unchanged,{reply:draft,source:"model"});
 assert.equal(calls,1);
 // A later formatter changed only presentation. Restore model wording
 // only when the independent fact validator agrees.
 const formatted="The current price is RM 388.";
 const restored=await finalizeModelOwnedWording({...options,reply:formatted,candidate:draft,validate:x=>verifiedRoutineEquivalent(x,formatted,"en")});
 assert.deepEqual(restored,{reply:draft,source:"model_equivalent"});
 assert.equal(calls,1);
 // A real replacement must be model-authored, not simply reused.
 answer=parsed(backend);
 const regenerated=await finalizeModelOwnedWording({...options,reply:backend,candidate:draft,validate:x=>x===backend});
 assert.deepEqual(regenerated,{reply:backend,source:"model_regenerated"});
 assert.equal(calls,2);
 const held=await finalizeModelOwnedWording({...options,reply:"Another backend answer",validate:()=>true});
 assert.equal(held.reply,null);assert.equal(calls,2);
 await assert.rejects(()=>getReply([],{}),{code:"AI_REPLY_CORRECTION_LIMIT"});
 assert.equal(calls,2);
});
test("central wording correction never adds price, action or staff takeover permissions",async()=>{
 const {finalizeModelOwnedWording}=require("../src/utils/neutroAiReplyAuthority");
 const config={businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled",aiReplyAuthorityMode:"enabled"};
 const reference="The current price is RM388.";
 for(const [answer,owned,valid] of [
  [{structured:true,outcome:"normal",text:"The current price is RM999.",details:{}},true,false],
  [{structured:true,outcome:"normal",text:reference,bookingReady:true,details:{}},true,false],
  [{structured:true,outcome:"normal",text:reference,priceQuery:true,details:{}},true,false],
  [{structured:true,outcome:"review_required",text:reference,details:{}},true,false],
  [{structured:true,outcome:"normal",text:reference,details:{}},false,false],
  [{structured:true,outcome:"normal",text:reference,details:{}},true,true],
 ]){
  const audit=createReplyOverrideAudit(()=>{});
  let calls=0,canSend=true;
  const getReply=audit.wrapModel(async()=>{calls++;canSend=owned;return answer;},x=>x);
  const result=await finalizeModelOwnedWording({config,audit,reply:reference,language:"en",
    customerText:"How much?",getReply,parseReply:x=>x,canSend:()=>canSend,validate:x=>x===reference});
  assert.equal(result.reply,valid?reference:null);
  assert.equal(calls,1);
 }
});
test("configured Chinese duration tokens can directly precede package descriptions",()=>{
 const {verifiedPriceDurationContext,normalizeVerifiedDurationDraft}=require("../src/utils/verifiedPriceReply");
 for(const title of ["60分钟女性护理配套","60分鐘女性護理配套"]){
   const context=verifiedPriceDurationContext({
     customerText:"嗨，想了解调骨盆会多久，收费多少？谢谢",
     decision:{treatment:"骨盆调理",prices:[{name:"Package A",title:"尊享护理配套｜2小时30分钟",price:"RM388"},{name:"Package B",title,price:"RM268"}]},
     serviceAliases:[{alias:"骨盆",officialService:"骨盆调理"}],language:"zh"
   });
   assert.ok(context,title);
   const quote="Package A 两个半小时 RM388\nPackage B 1小时 RM268";
   assert.match(normalizeVerifiedDurationDraft(quote,context),/Package B 60分[钟鐘] RM268/u);
   assert.equal(normalizeVerifiedDurationDraft(quote.replace("1小时","90分钟"),context),null);
 }
});

test("actual server final wording boundary holds backend output and never bypasses provider gates",async()=>{
 const fs=require("node:fs"),vm=require("node:vm");
 const authority=require("../src/utils/neutroAiReplyAuthority");
 const src=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=src.indexOf("    // One final authorship check, after existing factual/action guards.");
 const end=src.indexOf("    // The normal final quote validator has run.",start);
 assert.ok(start>0&&end>start);
 assert.ok(end<src.indexOf("const finalPricingPlan = finalizePricingMediaAuthority(",end));
 assert.ok(src.indexOf("const finalPricingPlan = finalizePricingMediaAuthority(",end)<src.indexOf("const sendOutcome = await sendTrackedText(",end));
 const reply="Please ask our centre about the current price.";
 async function run({verifiedRate=null,authored=false,regenerate=null,exception=false,stale=false,recorded=true,verified=false,unsafe=false,takeover=false,expired=false,changedReference=false,clinical=false,mixed=false,modelCandidate=false,mode="enabled",equivalent=false,wrongPrice=false,wrongTrial=false,correctionExhausted=false,customerText=null,channel="whatsapp",semantic=false,modelIntentOverride=null,language="zh",facialCase=null,senderId=1,engagedCase=false,naturalMixedDraft=null,returningPriceCase=false,referenceOverride=null,assessmentCase=false,assessmentEnabled=false,noApproval=false,finalModelIntentOverride=undefined,closedTurn=false,closedTurnAttention=false,closedTurnAction=false,pelvicCase=null,selectedPackage=null,packageOnly=false,revokedPrice=false,noncommercialExcerpt=false,routineGuidanceCase=false,staleAppointmentMetadata=false,actualAppointment=false,recentCustomerPrice=false,flaggedCase=false,durableJob=false,recovering=false,businessContext=false,contextualGoal=null,extraCleanup=false,pendingClinical=false,pulseCase=false,contextualLocation=false,ambiguousPriceCase=false,rejectedPrice=false,missingClinicalEvidence=false,acceptedNaturalDraft=null,unresolvedAssessmentCase=false,consolidatedCase=null,providerBeforeSend=false}={}){
  let calls=0,reviews=0,technical=0;
  const pricingStages=[];
  const audit=authority.createReplyOverrideAudit(()=>{});
  const treatment=pelvicCase?"骨盆调理":facialCase?"3D 小颜术":"脉冲波调理";
  const facialNames=["3D 小颜术","9D 逆龄抗衰","3D + 9D 组合"];
  // Use the actual shared campaign terms, with test-relative validity and
  // synthetic image URLs so the regression never calls production.
  const facialCaption="🎄✨ XMAS & CNY GLOW-Up🧧\n3D + 9D 双效逆龄精雕\n⏰ 两项护理总时长约2小时30分钟\nBUY 1 FREE 1！\nSpecial Price: ONLY RM 488 !!";
  const promotions=pelvicCase?[{name:"骨盆调理套餐",linkedService:treatment,sendOnPriceQuery:true,
    validUntil:expired?"2000-01-01":null,packages:[
      {name:"Package A",title:"尊享护理配套｜2小时30分钟",imageUrl:"https://example.test/pelvic-a",aliases:["A套餐","A配套"],
       caption:"RM100 优惠券限时领取（只限100位）\n原价优惠 RM488\n优惠后仅需 RM3️⃣8️⃣8️⃣\n尊享护理配套｜2小时30分钟\n✅骨盆调整与体态矫正疗程\n✅全身通十二经络按摩\n✅子宫草药护理\n✅AI 身体检测",
       pricing:{offer:388,normal:488,currency:"MYR"},mediaTranslations:{en:{caption:"RM100 voucher\nOriginal price RM488\nAfter voucher, only RM388"},ms:{caption:"Baucar RM100\nHarga asal RM488\nSelepas baucar, hanya RM388"}}},
      {name:"Package B",title:"60分钟女性护理配套",imageUrl:"https://example.test/pelvic-b",aliases:["B套餐","B配套"],
       caption:"RM100 优惠券\n原价 RM368\n现在只需 RM2️⃣6️⃣8️⃣\n60分钟女性护理配套\n✅骨盆调整与体态矫正疗程",
       pricing:{offer:268,normal:368,currency:"MYR"},mediaTranslations:{en:{caption:"RM100 voucher promotion\nOriginal price RM368\nNow only RM268"},ms:{caption:"Baucar RM100\nHarga asal RM368\nSekarang hanya RM268"}}}
    ]}]:facialCase?facialNames.map((linkedService,i)=>({
    name:i===2?"9D + 3D 组合限时优惠":linkedService+" First Trial",linkedService,
    sendOnPriceQuery:true,sharedOfferKey:"neutro-facial-xmas-cny-2026-2027",
    validFrom:"2000-01-01",validUntil:expired?"2000-01-02":"2999-12-31",
    caption:facialCaption,imageUrl:"https://example.test/facial-shared",
    pricing:{offer:488,normal:1688,currency:"MYR"},packages:[],
  })):[{name:"脉冲波调理 First Trial",linkedService:treatment,sendOnPriceQuery:true,
    caption:"你可以上门来做个简查，我们的资深中医师会根据你的身体状况提供护理建议喔！\n\n【脉冲能量波】\n首次体验只需 RM388❗\n全身护理❗️\n可咨询身体线条管理、肌肉紧绷放松及日常养生护理。\n\n第一次护理后有机会感到放松或留意到外观上的变化，实际效果因人而异💚\n\n🎁 线上预约再送\n【艾灸桶疗程】\n\n⏰ 整套体验约2小时15分钟（包含线上预约赠送的艾灸桶护理）～\n⭐️ 中医师会根据需求加强指定部位的护理\n\n请问你平日还是周末比较方便呢？😊\n\n我们可以先帮你查看预约日期和时间喔❤️",
    pricing:{offer:388,normal:688,currency:"MYR"},packages:[],imageUrl:"https://example.test/price",
    validUntil:expired?"2000-01-01":null}];
  const verifiedPrice=require("../src/utils/verifiedPriceReply");
  const mediaAuthority=require("../src/utils/finalPricingMediaAuthority");
  const incident=require("./fixtures/neutroPricingIncidents20261212");
  const facts={promotions,services:pulseCase?[{name:treatment,duration:"约2小时15分钟（仅当前首次体验整套预约，包含赠送的艾灸桶护理；非单独脉冲波疗程时长）",description:"脉冲波调理属于全身护理疗程，并非只针对单一部位。中医师会根据顾客的身体状况及需求，对指定部位进行针对性加强护理。"}]:(ambiguousPriceCase||facialCase==="ad"||engagedCase||returningPriceCase||assessmentCase||pelvicCase==="routine_assessment"||pelvicCase==="first")?incident.services:(facialCase?facialNames:[treatment]).map(name=>({name})),
    serviceAliases:pulseCase?[{alias:"黄金脉冲技术",officialService:treatment},{alias:"脉冲波",officialService:treatment}]:(ambiguousPriceCase||facialCase==="ad"||engagedCase||returningPriceCase||assessmentCase||pelvicCase==="routine_assessment"||pelvicCase==="first")?incident.serviceAliases:facialCase?[{alias:"3D",officialService:treatment},{alias:"3D小颜术",officialService:treatment},{alias:"9D",officialService:facialNames[1]}]:[],
    resultMedia:facialCase||pelvicCase?[{enabled:true,service:treatment,items:[{imageUrl:"/api/config/result-media/image/101"},{imageUrl:"/api/config/result-media/image/102"}]}]:[]};
  // Capture approved terms before the simulated expiry, as production does.
  const approvalPromotions=promotions.map(p=>({...p,validUntil:null}));
  const currentText=closedTurn?"Ok":(customerText||(mixed?"一次多少？在哪里？":"一次多少"))+(actualAppointment?"，我想预约明天":"");
  const now=Date.now();
  const turn=(role,content,seconds,extra={})=>({role,content,pricingCreatedAtMs:now-seconds*1000,
    ...(role==="assistant"?{pricingDeliveredBotMessage:true}:{}),...extra});
  const welcome="Hi～想了解 Neutro Sense TCM 3D 小颜术，可以 WhatsApp 跟进我和发相关优惠～";
  const commercialHistory=pulseCase?[
    turn("user","Hi～我对 Neutro Sense TCM 黄金脉冲技术有兴趣，可以跟进我，有优惠也发我看看 😊",600),
    turn("assistant","您好亲爱的 😊 Neutro Sense TCM 的脉冲波调理属于全身护理。",595),
    turn("user","我主要想瘦肚腩",240),
    turn("assistant","请问平时有久坐、腰酸或腹部容易胀气的情况吗？",230),
    turn("user","久坐，其他没有",90),
    turn("assistant","我们可以先帮你安排1对1的中医师评估。请问你平时哪一天或周末比较方便过来呢？我帮你看看时间～",60),
    turn("user",currentText,0)
  ]:pelvicCase==="first"?[turn("user",currentText,0)]:pelvicCase==="routine_assessment"?[
    turn("user","Hi～我对 Neutro Sense TCM 骨盆调理有兴趣，可以跟进我，有优惠也发我看看 😊",8576),
    turn("assistant","Hi～欢迎来到 Neutro Sense 😊\n\n想了解骨盆调理对吗～\n\n想问下，你目前比较困扰的是小腹凸、腰髋紧，还是体态不平衡呢？",8573),
    turn("assistant","这个是我们顾客护理后的 Before & After 😊\n从照片可以参考她当次在骨盆/下半身线条和整体体态视觉上的变化。每个人基础状态不同，实际变化会不一样哦～",8571,{verifiedOutboundImageUrl:facts.resultMedia[0].items[0].imageUrl}),
    turn("assistant","再给你看一个顾客护理后的 Before & After 😊\n可以参考她当次在体态、下半身线条和整体视觉上的变化。实际效果还是会看每个人本身的状态哦～",8567,{verifiedOutboundImageUrl:facts.resultMedia[0].items[1].imageUrl}),
    turn("user","我骨盆很大，想收小",8486),
    turn("assistant","[Verified STAFF message]\n明白哦～😊 如果你觉得骨盆比较宽，想让下半身看起来更紧致、线条更好看，可以先了解我们的骨盆调理。\n\n如果是骨盆位置、体态或周围肌肉紧张造成的视觉宽大，通过针对性的调理，有机会改善整体线条和体态哦～不过如果是天生骨架比较宽，就不能直接缩小骨骼本身。\n\n想了解一下，你是本身骨盆就比较宽，还是生完孩子后才发现骨盆变宽、胯部变大呢？",5598,{pricingStaffAuthored:true,pricingVerifiedStaffText:true,pricingDeliveredBotMessage:false}),
    turn("user","本身骨盆就是大",62),
    turn("assistant","明白哦～如果本身骨架就偏大，骨骼本身的尺寸是没办法直接缩小的哦 😊 不过很多时候视觉上显得宽大，也跟整体体态、周围肌肉紧绷、假胯宽或站姿代偿有关。\n\n中医师会先帮你做一个1对1的体态评估+体验，看看目前体态线条有没有可以调整放松的空间 ❤️ 你平时下半身会有容易水肿、久坐腰紧，还是假胯宽的感觉吗？",56),
    turn("user","好",22),
    turn("assistant","中医师会先帮你做一个1对1的体态评估+入门体验，了解你的体态和困扰，再看适合怎样调理 ❤️ 你平时哪一天比较方便过来 PJ 这边呢？我帮你看看时间～",17),
    turn("user",currentText,0)
  ]:pelvicCase?[
    turn("user",pelvicCase==="returning"?"Hi～我对 Neutro Sense TCM 骨盆调理有兴趣，可以跟进我，有优惠也发我看看 😊":"骨盆调理",65),
    turn("assistant","想了解骨盆调理对吗～想问下，你目前比较困扰的是小腹凸、腰髋紧，还是体态不平衡呢？",61),
    turn("assistant","这个是我们顾客护理后的 Before & After 😊",57,{verifiedOutboundImageUrl:facts.resultMedia[0].items[0].imageUrl}),
    turn("assistant","再给你看一个顾客护理后的 Before & After 😊",53,{verifiedOutboundImageUrl:facts.resultMedia[0].items[1].imageUrl}),
    ...(pelvicCase==="returning"?[turn("user","在哪做",20),turn("assistant","我们在 Petaling Jaya：C-12-6, Dataran 3 Two Business Centre, Jalan 19, Section 19/1, 46300 Petaling Jaya, Selangor 😊",14)]:[]),
    turn("user",currentText,0)
  ]:assessmentCase?[
    turn("user","脉冲波调理",120),turn("assistant","了解～脉冲波调理主要是全身护理，可以针对你在意的部位加强调理哦 😊\n\n中医师会先帮你做一个1对1的体态评估+体验，再根据你的情况看怎样调理最合适 ❤️ 你目前比较在意身体线条还是肌肉紧绷呢？",60),
    turn("user",currentText,0)
  ]:returningPriceCase?incident.returningPriceHistory(now):engagedCase?incident.engagedHistory(now):facialCase==="ad"?[turn("user",currentText,0)]:facialCase==="returning"?[
    turn("user",welcome,73579),turn("assistant","你是对我们的 3D 小颜术有兴趣对吗～想问下，你比较在意大小脸、下颌线，还是整体脸型轮廓呢？",73576),
    turn("assistant","这个是我们顾客完成【3D小颜术】后的 Before & After ❣️",73575,{verifiedOutboundImageUrl:facts.resultMedia[0].items[0].imageUrl}),
    turn("assistant","再给你看一个顾客【3D小颜术】护理后的 Before & After 😊",73572,{verifiedOutboundImageUrl:facts.resultMedia[0].items[1].imageUrl}),
    turn("assistant","你之前想了解 3D 小颜术～如果还想知道脸部护理怎样进行，我可以简单说明 😊",55986),
    turn("assistant","跟你分享一位顾客的 3D 脸部护理心得 😊",38728),
    turn("assistant","如果之后想了解 3D 小颜术的脸部评估或体验怎样安排，随时跟我说哦。",1576),
    turn("user","Hi我有严重大小脸",237),turn("assistant","3D小颜术是通过徒手手法来做脸型、轮廓和肌肉张力的放松与护理。请问平时会比较常用单边吃东西，或者觉得某一边的咬肌特别紧吗？",231),
    turn("user","对的",199),turn("assistant","长期单侧咀嚼容易让常用那一侧的咬肌和相关肌肉比较紧，左右脸线条看起来就会不太一样～3D小颜术是徒手的脸型轮廓护理。我们可以先让中医师帮你做一个1对1的脸部评估。你平时大概哪一天或哪个时段比较方便过来PJ呢？",192),
    turn("user",currentText,0)
  ]:facialCase?[
    turn("user",welcome,161),turn("assistant","你是对我们的 3D 小颜术有兴趣对吗～想问下，你比较在意大小脸、下颌线，还是整体脸型轮廓呢？",159),
    turn("assistant","这个是我们顾客完成【3D小颜术】后的 Before & After ❣️",157,{verifiedOutboundImageUrl:facts.resultMedia[0].items[0].imageUrl}),
    turn("assistant","再给你看一个顾客【3D小颜术】护理后的 Before & After 😊",153,{verifiedOutboundImageUrl:facts.resultMedia[0].items[1].imageUrl}),
    turn("user",currentText,0)
  ]:contextualGoal?[
    turn("user",contextualGoal.interest,120),
    turn("assistant",contextualGoal.question,90),
    turn("assistant",contextualGoal.caption,80,contextualGoal.missingMediaProof?{}:{verifiedOutboundImageUrl:"/api/config/result-media/image/102"}),
    ...(contextualGoal.caption2?[turn("assistant",contextualGoal.caption2,79,{verifiedOutboundImageUrl:"/api/config/result-media/image/103"})]:[]),
    turn("user",currentText,0)
  ]:ambiguousPriceCase?[turn("user",currentText,0)]:closedTurn?[turn("assistant","Hi, no worries at all if Melaka is a bit far for you right now 😊 If you happen to visit PJ or have any questions about 3D 小颜术 in the future, feel free to drop us a message anytime!",19),turn("user","Ok",0)]:[{role:"user",content:"How much?"}];
  const modelIntent={structured:true,outcome:"normal",priceQuery:true,packageQuery:false,serviceQuery:true,treatment,...modelIntentOverride};
  const prices=verifiedPrice.verifiedPricesForService(treatment,approvalPromotions,"",[],{approvedPackageNames:selectedPackage?[selectedPackage]:null});
  const expectedAmount=selectedPackage==="Package B"?"RM268":facialCase?"RM488":"RM388";
  assert.equal(prices?.[0]?.price,expectedAmount);
  let decision={type:"price",treatment,source:"customer_delivered_result_price",directDeliveredPriceReference:true,clarifiedPriceService:treatment,prices};
  if(pelvicCase){
    const input={...facts,promotions:approvalPromotions,customerText:currentText,conversationHistory:commercialHistory,now,allowOfferEnquiries:true,allowReturningTrialPrice:true,complimentaryAssessmentExperienceEnabled:assessmentEnabled,modelIntent:{...modelIntent,packageQuery:packageOnly}};
    const resolver=require("../src/utils/aiPricingIntentDecision");
    const candidate=["routine_assessment","first"].includes(pelvicCase)?resolver.resolveModelLedPricingDecision(input):selectedPackage||packageOnly?resolver.resolveAiPricingDecision({...input,treatment,priceQuery:!packageOnly,packageQuery:packageOnly}):pelvicCase==="returning"?require("../src/utils/shadowPriceException").resolveShadowPriceException(input):resolver.resolveDeliveredResultPrice(input);
    if(selectedPackage)assert.deepEqual(candidate?.prices.map(p=>p.name),[selectedPackage]);
    assert.ok(candidate,currentText);
    const checked=require("../src/utils/approvedPricingDecision").resolveApprovedPricingAssessment({...input,mode:"enabled",aiDecision:candidate});
    assert.equal(checked.reason,"approved",currentText);decision=checked.decision;
  }else if(facialCase||engagedCase||returningPriceCase||assessmentCase||pulseCase){
    const input={...facts,promotions:approvalPromotions,customerText:currentText,conversationHistory:commercialHistory,
      modelIntent,now,allowOfferEnquiries:true,allowReturningTrialPrice:true,
      complimentaryAssessmentExperienceEnabled:assessmentEnabled,
      allowVerifiedAdPricing:true,metaAdContext:facialCase==="ad"?incident.normalizedAd({promotions:approvalPromotions,now}):null};
    if(facialCase==="ad")assert.equal(input.metaAdContext?.serviceHint,treatment);
    // The exact sources selected by the two production traces are replayed.
    // Independently run both current-turn resolvers and the real approval gate.
    const candidate=facialCase==="returning"
      ?require("../src/utils/shadowPriceException").resolveShadowPriceException(input)
      :facialCase==="ad"?require("../src/utils/aiPricingIntentDecision").resolveAiPricingDecision({...input,priceQuery:true,treatment})
      :require("../src/utils/aiPricingIntentDecision").resolveModelLedPricingDecision(input);
    // A genuine booking request may be rejected by the real commercial
    // approval resolver before the final boundary is reached.
    if(pulseCase&&actualAppointment&&!candidate)return {result:{},upstreamRejected:true};
    assert.equal(candidate?.source,facialCase==="returning"?"customer_returning_treatment_price":facialCase==="ad"?"meta_ad":"model_led_customer_context",currentText);
    const checked=require("../src/utils/approvedPricingDecision").resolveApprovedPricingAssessment({...input,mode:"enabled",aiDecision:candidate});
    assert.equal(checked.reason,"approved",currentText);
    decision=checked.decision;
    if(facialCase)assert.equal(decision.sharedOfferKey,"neutro-facial-xmas-cny-2026-2027");
  }else {
    if(recentCustomerPrice)decision={...decision,source:"recent_customer",directDeliveredPriceReference:false};
    decision.packageTermsSnapshot=mediaAuthority.approvedPackageTermsSnapshot(decision,approvalPromotions);
  }
  let reference=verified?verifiedPrice.ensureVerifiedPriceReply({...facts,promotions:approvalPromotions,customerText:currentText,conversationHistory:commercialHistory,reply:treatment,treatment,pricingDecision:decision,priceRequested:true,priceOnlyResponse:true,language,aiFirstReplyAuthority:true}).reply:reply;
  const business=require("../src/utils/verifiedPricingBusinessFacts");
  const branches=facialCase==="ad"||businessContext?[{name:"Petaling Jaya (PJ)",address:"C-12-6, Dataran 3 Two Business Centre, Jalan 19, Section 19/1, 46300 Petaling Jaya, Selangor"}]:[];
  if(facialCase==="ad")reference=business.appendRequestedBusinessFacts({customerText:currentText,reply:reference,branches,language});
  if(contextualLocation){
    const wrong="我们在另一个分行。";
    reference=business.confirmedSingleBranchLocationAnswer({customerText:currentText,branches,language,resolvedLanguage:language,modelLocationOnly:true,omitInvitation:true}).reply;
    audit.modelText(wrong);audit.change("verifyLocationDraft",wrong,reference);
  }
  const original="脉冲波调理 的首次体验价格是 RM388 😊";
  const closedDraft=authored?"You're welcome! Feel free to ask if you have any questions 😊":"The treatment is free.";
  let routineGuidance=null;
  if(contextualGoal){
    // Simulated commercial overreach, not a claim to reproduce the unavailable
    // provider text from production. Force a real non-price formatter rewrite.
    const draft=contextualGoal.badDraft;
    const priced=verifiedPrice.ensureVerifiedPriceReply({...facts,customerText:currentText,reply:draft,
      pricingDecision:null,priceRequested:false,language,conversationHistory:commercialHistory,
      preserveNaturalReply:true,aiFirstReplyAuthority:true});
    assert.equal(priced.restored,true);
    assert.ok(priced.commercialCleanupReasons.length);
    assert.notEqual(priced.reply,draft);
    reference=priced.reply;
    audit.modelText(draft);
    audit.change("ensureVerifiedPriceReply",draft,reference);
    if(extraCleanup)audit.change("guardUnconfirmedMediaPromise",reference+"\nI will send a photo.",reference);
  }else if(ambiguousPriceCase){
    // Actual production enquiry named no service, and the initial draft
    // contained rejected monetary/complimentary claims. Raw provider wording
    // was not logged, so use a synthetic rejected draft.
    const draft="The first trial is RM488. The treatment is free.";
    const priced=verifiedPrice.ensureVerifiedPriceReply({...facts,customerText:currentText,reply:draft,
      pricingDecision:null,priceRequested:require("../src/utils/aiPricingIntentDecision").hasCustomerRequestedPriceReply({customerText:currentText}),
      conversationHistory:commercialHistory,language,preserveNaturalReply:true,aiFirstReplyAuthority:true});
    assert.ok(priced.restored);
    reference=priced.reply;
    audit.modelText(draft);
    audit.change("ensureVerifiedPriceReply",draft,reference);
  }else if(routineGuidanceCase){
    const draft=language==="en"?"The number of sessions depends on your condition. First Trial RM388":
      language==="ms"?"Bilangan sesi bergantung pada keadaan anda. First Trial RM388":
      "实际效果因人而异，首次体验 RM388";
    const priced=verifiedPrice.ensureVerifiedPriceReply({...facts,customerText:currentText,reply:draft,
      pricingDecision:null,priceRequested:false,language,preserveNaturalReply:true,aiFirstReplyAuthority:true});
    assert.ok(priced.restored);
    assert.ok(priced.verifiedNonPriceGuidance);
    routineGuidance=priced.verifiedNonPriceGuidance;
    reference=priced.reply;
    audit.modelText(draft);
    audit.change("ensureVerifiedPriceReply",draft,reference);
  }else if(closedTurn){
    // Run the real upstream formatter, not a manufactured final reference.
    // Safe social wording must survive, whereas an unsupported claim must
    // still be removed. Both cases retain the ordinary final send validator.
    const priced=verifiedPrice.ensureVerifiedPriceReply({...facts,customerText:currentText,
      reply:closedDraft,pricingDecision:null,priceRequested:false,conversationHistory:commercialHistory,
      language:"en",preserveNaturalReply:true,aiFirstReplyAuthority:true});
    reference=priced.reply;
    assert.equal(priced.restored,!authored);
    if(authored)assert.equal(reference,closedDraft);
    else assert.notEqual(reference,closedDraft);
    audit.modelText(closedDraft);
  }else if(noncommercialExcerpt){
    const originalText="Posture and muscle tension may affect the way your hips look.\nPrice RM999";
    const priced=verifiedPrice.ensureVerifiedPriceReply({customerText:"I want my hips to look smaller",reply:originalText,
      pricingDecision:null,priceRequested:false,language:"en",aiFirstReplyAuthority:true,preserveNaturalReply:true});
    assert.equal(priced.retainedModelText,"Posture and muscle tension may affect the way your hips look.");
    reference=priced.reply;
    audit.modelText(originalText);
    audit.change("ensureVerifiedPriceReply",originalText,reference);
    audit.note("noncommercial_pricing_hint_rejected");
  }else if(authored)audit.modelText(reference);
  if(modelCandidate)audit.modelText(original);
  if(naturalMixedDraft)audit.modelText(naturalMixedDraft);
  if(acceptedNaturalDraft)audit.modelText(acceptedNaturalDraft);
  const hours={weekly:{monday:null,tuesday:{open:"10:00",close:"20:00"},wednesday:{open:"10:00",close:"20:00"},thursday:{open:"10:00",close:"20:00"},friday:{open:"10:00",close:"20:00"},saturday:{open:"10:00",close:"18:00"},sunday:{open:"10:00",close:"18:00"}}};
  const config={...facts,branches,hours,businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled",aiReplyAuthorityMode:mode,
    automatedFollowUp:{complimentaryAssessmentExperienceEnabled:assessmentEnabled}};
  const optionalClosedTurn=closedTurn&&authority.canHonorNoReply({config,parsed:{structured:true,outcome:"normal",details:{}},customerText:currentText,history:commercialHistory,contact:{needs_attention:false},afterWordingFailure:true});
  const appointmentGuard=require("../src/utils/appointmentHoursGuard");
  const appointmentContext=appointmentGuard.buildAppointmentTurnContext({customerText:currentText,receivedAt:new Date(now),now:new Date(now),hours:{weekly:{}}});
  if(actualAppointment)assert.ok(appointmentGuard.appointmentTurnFacts(appointmentContext),currentText);
  const ctx={naturalReplyAuthority:true,flagged:flaggedCase,urgentSafety:false,keywordReason:null,marketingStopQuestion:false,optionalClosedTurn,processingJobId:durableJob?42:null,responseAttempted:false,isRecovery:recovering,
   reply:referenceOverride??(changedReference?reference+" 不限次数":wrongPrice?reference.replace(expectedAmount,"RM999"):wrongTrial?treatment+"目前价格是 "+expectedAmount:equivalent?original:reference),languageCheckedModelReply:acceptedNaturalDraft||(closedTurn?closedDraft:naturalMixedDraft|| (modelCandidate?original:null)),clinicConfig:config,approvedPricingDecision:verified&&!noApproval?decision:stale?{treatment:"脉冲波调理",prices:[{name:"Main offer",price:"RM388"}]}:null,fixedAdFirstReply:exception?{reply}:null,
   finalApprovedQuoteStatus:verified?require("../src/utils/finalPricingMediaAuthority").finalApprovedQuoteStatus:()=> "safe_unquoted",approvedPackagePricesCurrent:verified?mediaAuthority.approvedPackagePricesCurrent:()=>false,bookingReady:false,twoTreatmentQuote:null,
   ensureVerifiedPriceReply:verifiedPrice.ensureVerifiedPriceReply,localizedPriceServiceName:verifiedPrice.localizedPriceServiceName,preserveVerifiedModelQuote:verifiedPrice.preserveVerifiedModelQuote,reviewRequired:clinical,rm68CampaignContinuationTextOnly:false,staffPriceConflict:false,rejectedModelPricing:rejectedPrice,unresolvedAssessmentPrice:unresolvedAssessmentCase,introAssessmentPriceClarification:require("../src/utils/complimentaryAssessmentExperience").introAssessmentPriceClarification,
   hasClinicalMediaRisk:()=>unsafe,isActiveSafetyConcern:()=>false,isExplicitStaffRequest:()=>false,
   isUrinaryLeakageConcern:require("../src/utils/aiReviewPolicy").isUrinaryLeakageConcern,
   canDiscussUrinaryCare:require("../src/utils/neutroReviewContinuation").canDiscussUrinaryCare,
   verifiedPendingPriceAcknowledgment:require("../src/utils/verifiedPriceReply").verifiedPendingPriceAcknowledgment,
   guardUnfulfilledPriceQuote:require("../src/utils/verifiedPriceReply").guardUnfulfilledPriceQuote,
   priceQuery:ambiguousPriceCase||rejectedPrice||!contextualGoal&&!routineGuidanceCase&&!noncommercialExcerpt&&(!closedTurn||closedTurnAction)&&!revokedPrice&&!packageOnly,packageQuery:ambiguousPriceCase||rejectedPrice||!contextualGoal&&!routineGuidanceCase&&!noncommercialExcerpt&&!closedTurn&&!revokedPrice&&(packageOnly||!semantic),serviceQuery:!closedTurn,serviceQuerySource:"model",
   aiPricingMode:"enabled",modelPricingIntent:finalModelIntentOverride!==undefined?finalModelIntentOverride:semantic?modelIntent:null,
   recordPricingStage:(...args)=>pricingStages.push(args),
   verifiedAdOpeningUnavailable:false,canSendAutomatedReply:()=>!takeover,modelGetReply:audit.wrapModel(async()=>{calls++;if((verified||routineGuidanceCase)&&!regenerate)throw Error("timeout");return regenerate;},x=>x),
   parseAiReplyResult:x=>x,finalizeModelOwnedWording:authority.finalizeModelOwnedWording,
   require:path=>require(path.replace("./utils/","../src/utils/")),replyOverrideAudit:audit,mediaLanguage:verified||routineGuidanceCase||contextualGoal||ambiguousPriceCase?language:"en",channel,
   text:noncommercialExcerpt?"I want my hips to look smaller":verified||closedTurn||routineGuidanceCase||contextualGoal||ambiguousPriceCase?currentText:"How much?",contact:{id:5,whatsapp_sender_id:senderId,needs_attention:closedTurnAttention},savedInbound:{id:42},details:staleAppointmentMetadata?{appointmentScheduling:true,appointmentPreference:"weekend"}:null,appointmentTurnContext:actualAppointment||staleAppointmentMetadata?appointmentContext:null,history:commercialHistory,commercialHistory,reviewCorrectionInput:null,
   confirmedSingleBranchLocationAnswer:facialCase==="ad"||businessContext?business.confirmedSingleBranchLocationAnswer:()=>null,confirmedBusinessHoursAnswer:businessContext?business.confirmedBusinessHoursAnswer:()=>null,verifyBusinessHoursDraft:business.verifyBusinessHoursDraft,
   verifyLocationDraft:business.verifyLocationDraft,
   modelLocationOnly:contextualLocation,reviewContinuationTextOnly:contextualLocation||rejectedPrice||unresolvedAssessmentCase,verifiedPricingNonPriceGuidance:routineGuidance,verifiedPricingModelExcerpt:noncommercialExcerpt?reference:null,unresolvedKnownPrice:null,isSafeUnquotedReply:verifiedPrice.isSafeUnquotedReply,pelvicPackageComparison:null,comboOfferDecision:null,repeatVisitPriceReply:null,isBusinessLocationQuestion:facialCase==="ad"?business.isBusinessLocationQuestion:()=>false,
   naturalAppointmentReplyConflict:appointmentGuard.naturalAppointmentReplyConflict,unsupportedSlotLimitClaim:appointmentGuard.unsupportedSlotLimitClaim,validatedOrdinaryQuote:null,
   verifiedUnquotedPricingReply:null,originalModelReply:null,wasFirstMessage:false,
   readRoutineReviewEvidence:async()=>missingClinicalEvidence?null:({pendingClinicalReview:pendingClinical}),
   contactsRepo:{setAiReviewAttention:async()=>{reviews++;return recorded?{ai_review_id:1}:null;},setAiReplyValidationAttention:async()=>{technical++;}}};
  if(verifiedRate){
    const text="What is the normal price for Pulse Wave treatment?";
    const commercialHistory=[{role:"user",content:text,pricingCreatedAtMs:Date.now()-1000}];
    Object.assign(ctx,{text,reply:verifiedRate.reply,repeatVisitPriceReply:verifiedRate,
      commercialHistory,history:commercialHistory,
      clinicConfig:{...ctx.clinicConfig,services:[{name:verifiedRate.treatment,priceRange:"Regular price RM688"}],
        serviceAliases:[{alias:"Pulse Wave treatment",officialService:verifiedRate.treatment}]},
      reviewContinuationTextOnly:true,priceQuery:false,packageQuery:false,serviceQuery:false});
    audit.change("resolveRepeatVisitPriceReply","Let me check",verifiedRate.reply);
  }
  if(consolidatedCase){
    const scenario=consolidatedCase(ctx);
    Object.assign(ctx,scenario);
    const authored=scenario.authoredPricingReply||"我帮你向门店确认一下。";
    audit.modelText(authored);
    audit.change("resolveVerifiedPricingAuthority",authored,scenario.reply);
  }
  if(correctionExhausted){for(let i=0;i<2;i++){try{await ctx.modelGetReply([],{});}catch{}}calls=0;}
  if(providerBeforeSend){
    Object.assign(ctx,{pricingAuthorityRequired:true,processingJobId:null,deferPendingCheck:()=>{},replyBatchPrefixJobIds:[],
      resolveNeutroComboMediaPricingDecision:require("../src/utils/neutroComboOfferReply").resolveNeutroComboMediaPricingDecision,
      recentVerifiedPricingSession:require("../src/utils/shadowPriceException").recentVerifiedPricingSession,
      finalizePricingMediaAuthority:require("../src/utils/finalPricingMediaAuthority").finalizePricingMediaAuthority,
      resolveAiReplyAuthorityMode:authority.resolveAiReplyAuthorityMode,
      sendTrackedText:async(_contact,_reply,_origin,options)=>{
        if(providerBeforeSend==="hours")ctx.clinicConfig.hours={weekly:{...ctx.clinicConfig.hours.weekly,
          tuesday:{open:"11:00",close:"20:00"}}};
        else ctx.clinicConfig.promotions=ctx.clinicConfig.promotions.map(p=>({...p,validUntil:"2000-01-01"}));
        assert.equal(await options.latePreSendCheck(),false);
        return {sendResult:{cancelled:true,success:false,code:"late_check_rejected"}};
      }});
  }
  let result,retryCode;
  const fragmentEnd=providerBeforeSend?src.indexOf("    // Reopening sales is a positive action:",end):end;
  try {result=await vm.runInNewContext("(async()=>{"+src.slice(start,fragmentEnd)+"\nreturn {reply};})()",ctx);}
  catch(error){if(!durableJob||error?.code!=="AI_REPLY_FINAL_WORDING_RETRY")throw error;retryCode=error.code;result={};}
  return {result,calls,reviews,technical,ctx,decision,mediaAuthority,facts,pricingStages,retryCode};
 }
 const rate={mode:"regular_quote",treatment:"脉冲波调理",reply:"The regular price for Pulse Wave treatment is RM688 😊"};
 for(const mode of ["observe","enabled"]){
   const regular=await run({verifiedRate:rate,mode,correctionExhausted:true});
   assert.equal(regular.result.reply,rate.reply);
   const blocked=await run({verifiedRate:rate,mode,correctionExhausted:true,takeover:true});
   assert.equal(blocked.result.reply,undefined);
 }
 // Dec 29: replay the final, actual server wording boundary rather than
 // just calling the fact resolver. Simulate a model that cannot regenerate.
 const pricingUtils=require("../src/utils/reactivePricingAuthority");
 const approvalUtils=require("../src/utils/approvedPricingDecision");
 const aiPricingUtils=require("../src/utils/aiPricingIntentDecision");
 const realMedia=require("../src/utils/finalPricingMediaAuthority");
 const incidentServices=require("./fixtures/neutroPricingIncidents20261212");
 const comboTreatment="3D + 9D 组合",pulseTreatment="脉冲波调理",pelvicTreatment="骨盆调理";
 const livePromos=[
   {name:"Pulse First Trial",linkedService:pulseTreatment,sendOnPriceQuery:true,imageUrl:"https://example.test/pulse",
    caption:"首次体验只需 RM388",pricing:{currency:"MYR",offer:388,normal:688}},
   {name:"Pelvic",linkedService:pelvicTreatment,sendOnPriceQuery:true,packages:[388,268].map((offer,i)=>({
    name:i?"Package B":"Package A",caption:"RM100 优惠券\n原价 RM"+(offer+100)+"\n优惠后仅需 RM"+offer,
    imageUrl:"https://example.test/pelvic-"+i,pricing:{currency:"MYR",offer,normal:offer+100}}))},
   ...["3D 小颜术","9D 逆龄抗衰",comboTreatment].map(linkedService=>({
    linkedService,name:"Facial",sendOnPriceQuery:true,sharedOfferKey:"shared",imageUrl:"https://example.test/combo",
    caption:"3D + 9D BUY 1 FREE 1 RM488\n⏰ 两项护理总时长约2小时30分钟",
    pricing:{currency:"MYR",offer:488,normal:1688}}))];
 const replayCase=(kind,extra={})=>ctx=>{
   const now=Date.now(),user=content=>({role:"user",content}),bot=content=>({role:"assistant",content,pricingDeliveredBotMessage:true});
   const comboQ="如果选择购买这3D+9D配套，所有消费只需RM488？然后两项护理同一时间做吗";
   const courseQ="如果疗程的话是怎么算？";
   const rows=kind==="combo"?[user("我想了解3D + 9D组合"),user(comboQ)]:
    kind==="clinical"?[user("我对 Neutro Sense TCM 骨盆调理有兴趣"),bot("骨盆调理是我们主要的体态护理项目。"),user("最近走路时脚有点肿和疼"),user("价钱")]:
    [user("我想了解骨盆调理"),{role:"assistant",content:"骨盆调理 Package B RM268",pricingStaffAuthored:true,pricingVerifiedStaffText:true},
      user("Hi～我对 Neutro Sense TCM 黄金脉冲技术有兴趣，可以跟进我，有优惠也发我看看 😊"),user(courseQ)];
   const text=rows.at(-1).content,commercialHistory=rows.map((t,i)=>({...t,pricingCreatedAtMs:now-(rows.length-i)*1000}));
   const inputs={...incidentServices,promotions:livePromos,customerText:text,conversationHistory:commercialHistory,language:"zh",now};
   const comboOfferDecision=kind==="combo"?require("../src/utils/neutroComboOfferReply").resolveNeutroComboOfferReply({...inputs,session:commercialHistory}):null;
   const candidate=kind==="course"?pricingUtils.resolveAdjacentCoursePrice(inputs):kind==="clinical"?aiPricingUtils.resolveEngagedSingleServicePrice(inputs):null;
   const approvedPricingDecision=approvalUtils.resolveApprovedPricingAssessment({...inputs,mode:"enabled",aiDecision:candidate}).decision;
   const selected=pricingUtils.selectReactivePricingAuthority({comboOfferDecision,approvedDecision:approvedPricingDecision});
   const canonical=pricingUtils.verifiedProtectedPricingReply({...inputs,authority:selected,
      additionalQuestion:require("../src/utils/verifiedPriceReply").hasAdditionalPriceFallbackQuestion(text)});
   assert.ok(canonical,kind);
   return {reply:canonical,text,mediaLanguage:"zh",commercialHistory,history:commercialHistory,
     clinicConfig:{...ctx.clinicConfig,...incidentServices,promotions:livePromos,resultMedia:[]},
     comboOfferDecision,approvedPricingDecision,priceQuery:kind!=="combo",packageQuery:false,
     serviceQuery:false,serviceQuerySource:null,languageCheckedModelReply:"我帮你向门店确认一下。",
     approvedPackagePricesCurrent:realMedia.approvedPackagePricesCurrent,finalApprovedQuoteStatus:realMedia.finalApprovedQuoteStatus,
     reviewContinuationTextOnly:kind==="clinical",...extra};
 };
 // A stale canonical answer is unsafe even if the model wrote it verbatim.
 for(const change of ["expired","amount","duration"]){
   const stale=await run({consolidatedCase:ctx=>{
     const scenario=replayCase("combo")(ctx);
     const promotions=scenario.clinicConfig.promotions.map(p=>p.sharedOfferKey?
       change==="expired"?{...p,validUntil:"2000-01-01"}:
       change==="amount"?{...p,pricing:{...p.pricing,offer:499},caption:p.caption.replace("RM488","RM499")}:
       {...p,caption:p.caption.replace("2小时30分钟","3小时")}:p);
     return {...scenario,authoredPricingReply:scenario.reply,clinicConfig:{...scenario.clinicConfig,promotions}};
   },correctionExhausted:true});
   assert.equal(stale.result.reply,undefined,change);
   assert.equal(stale.reviews,1,change);
   assert.ok(stale.pricingStages.some(stage=>JSON.stringify(stage).includes("selected_price_facts_changed")),change);
 }
 const late=await run({consolidatedCase:replayCase("combo"),providerBeforeSend:true,correctionExhausted:true});
 assert.equal(late.result.reply,undefined);
 assert.equal(late.reviews,1);
 assert.deepEqual(late.pricingStages,[[null,"selected_price_facts_changed","held_before_send"]]);
 for(const [language,customerText] of [
   ["en","How much for the 3D + 9D combo? How long does it take?"],
   ["ms","Berapa harga pakej 3D + 9D? Berapa lama rawatan?"],
   ["zh","3D+9D多少钱？做多久？"],
   ["en","What is the price for the 3D + 9D combo? Are both treatments performed at the same time?"],
   ["zh","3D+9D多少钱？两项护理一起做吗？"],
   ["ms","Berapa harga pakej 3D + 9D? Adakah kedua-dua rawatan dilakukan serentak?"],
   ["en","How much for the 3D + 9D combo? How long does it take? Are both treatments performed at the same time?"],
   ["zh","3D+9D多少钱？需要多久？两项护理一起做吗？"],
   ["ms","Berapa harga pakej 3D + 9D? Berapa lama rawatan? Adakah kedua-dua rawatan dilakukan serentak?"],
   ["zh","3D+9D多少钱？大概需要多少时间完成？"],
   ["en","How much for the 3D + 9D combo? How long is the session?"]
 ]){
   const result=await run({consolidatedCase:ctx=>{
     const scenario=replayCase("combo")(ctx),now=Date.now();
     const commercialHistory=[{role:"user",content:customerText,pricingCreatedAtMs:now-1000}];
     const decision=require("../src/utils/neutroComboOfferReply").resolveNeutroComboOfferReply({
       ...scenario.clinicConfig,customerText,session:commercialHistory,language,now});
     assert.ok(decision,customerText);
     return {...scenario,reply:decision.reply,text:customerText,mediaLanguage:language,
       commercialHistory,history:commercialHistory,comboOfferDecision:decision,languageCheckedModelReply:null};
   },correctionExhausted:true});
   assert.match(result.result.reply,/RM488/u,customerText);
   if(result.ctx.comboOfferDecision.durationRequired)assert.match(result.result.reply,/2(?:小时| hours? | jam )30\s*(?:分钟|minutes?|minit)/u,customerText);
   if(result.ctx.comboOfferDecision.timingConfirmationRequired)assert.match(result.result.reply,/门店确认|clinic needs to confirm|pusat perlu mengesahkan/u,customerText);
   assert.equal(result.reviews,0,customerText);
 }
 // A price-only model answer cannot satisfy a verified price + hours turn,
 // even when no correction budget remains. All hours come from settings.
 for(const [language,customerText] of [
   ["zh","3D+9D多少钱？营业时间？"],
   ["zh","3D+9D多少钱？营业时间是几点？"],
   ["en","How much for the 3D + 9D combo? Opening hours?"],
   ["en","3D + 9D price? Opening hours?"],
   ["ms","Berapa harga pakej 3D + 9D? Waktu operasi?"]
 ]){
   const mixedCase=authoredModel=>ctx=>{
     const scenario=replayCase("combo")(ctx),now=Date.now();
     const commercialHistory=[{role:"user",content:customerText,pricingCreatedAtMs:now-1000}];
     const decision=require("../src/utils/neutroComboOfferReply").resolveNeutroComboOfferReply({
       ...scenario.clinicConfig,customerText,session:commercialHistory,language,now});
     assert.ok(decision,customerText);
     return {...scenario,reply:decision.reply,authoredPricingReply:authoredModel?decision.reply:null,
       text:customerText,mediaLanguage:language,commercialHistory,history:commercialHistory,comboOfferDecision:decision,
       languageCheckedModelReply:authoredModel?decision.reply:null,
       savedInbound:{...ctx.savedInbound,created_at:new Date(now-1000).toISOString()}};
   };
   for(const authoredModel of [false,true]){
     const result=await run({businessContext:true,consolidatedCase:mixedCase(authoredModel),correctionExhausted:true});
     assert.match(result.result.reply,/RM488[\s\S]*10:00-20:00[\s\S]*10:00-18:00/u,customerText);
     assert.match(result.result.reply,/星期一: 休息|Monday: Closed|Isnin: Tutup/u,customerText);
     assert.equal(result.reviews,0,customerText);
   }
   if(language==="en"){
     const changedHours=await run({businessContext:true,consolidatedCase:mixedCase(true),providerBeforeSend:"hours",correctionExhausted:true});
     assert.equal(changedHours.result.reply,undefined);
     assert.equal(changedHours.reviews,1);
     assert.deepEqual(changedHours.pricingStages,[[null,"selected_price_facts_changed","held_before_send"]]);
   }
   const pending=await run({businessContext:true,consolidatedCase:mixedCase(true),pendingClinical:true,correctionExhausted:true});
   assert.equal(pending.result.reply,undefined,customerText);
   const taken=await run({businessContext:true,consolidatedCase:mixedCase(true),takeover:true,correctionExhausted:true});
   assert.equal(taken.result.reply,undefined,customerText);
 }
 // Both initial resolution and the real final reply boundary use the
 // saved inbound anchor when a worker spends more than five minutes on it.
 const delayedCombo=await run({consolidatedCase:ctx=>{
   const scenario=replayCase("combo")(ctx),received=Date.now()-6*60*1000;
   const text="两个一起做多少钱？需要多久？";
   const commercialHistory=[
     {role:"user",content:"我想了解脸部护理",pricingCreatedAtMs:received-3000},
     {role:"assistant",content:"我们有3D小颜术和9D逆龄抗衰",pricingDeliveredBotMessage:true,pricingCreatedAtMs:received-2000},
     {role:"assistant",content:"9D逆龄抗衰是仪器类护理",pricingDeliveredBotMessage:true,pricingCreatedAtMs:received-1000},
     {role:"user",content:text,pricingCreatedAtMs:received}];
   const inboundAt=new Date(received).toISOString();
   const comboOfferDecision=require("../src/utils/neutroComboOfferReply").resolveContextualNeutroComboQuestion({
     ...scenario.clinicConfig,customerText:text,history:commercialHistory,language:"zh",inboundAt});
   assert.ok(comboOfferDecision);
   return {...scenario,text,commercialHistory,history:commercialHistory,comboOfferDecision,
     reply:comboOfferDecision.reply,languageCheckedModelReply:null,savedInbound:{...ctx.savedInbound,created_at:inboundAt}};
 },correctionExhausted:true});
 assert.match(delayedCombo.result.reply,/RM488[\s\S]*2小时30分钟/u);
 assert.equal(delayedCombo.reviews,0);
 const delayed=await run({consolidatedCase:ctx=>{
   const scenario=replayCase("course")(ctx);
   const commercialHistory=scenario.commercialHistory.map(t=>({...t,pricingCreatedAtMs:t.pricingCreatedAtMs-6*60*1000}));
   return {...scenario,commercialHistory,history:commercialHistory,
     savedInbound:{...ctx.savedInbound,created_at:new Date(commercialHistory.at(-1).pricingCreatedAtMs).toISOString()}};
 },correctionExhausted:true});
 assert.match(delayed.result.reply,/RM388[\s\S]*完整疗程/u);
 assert.equal(delayed.reviews,0);
 for(const kind of ["combo","clinical","course"]){
   for(const [channel,senderId] of [["whatsapp",1],["whatsapp",2],["messenger",1]]){
     const replay=await run({consolidatedCase:replayCase(kind),channel,senderId,correctionExhausted:true});
     assert.match(replay.result.reply,kind==="combo"?/RM488[\s\S]*2小时30分钟/u:kind==="clinical"?/RM388[\s\S]*RM268/u:/RM388[\s\S]*完整疗程/u,kind);
     assert.equal(replay.reviews,0);
   }
   const pending=await run({consolidatedCase:replayCase(kind),pendingClinical:true,correctionExhausted:true});
   assert.equal(pending.result.reply,undefined,kind+" unresolved clinical review");
   const taken=await run({consolidatedCase:replayCase(kind),takeover:true,correctionExhausted:true});
   assert.equal(taken.result.reply,undefined,kind+" staff takeover");
 }
 const combined=await run({verified:true,semantic:true,facialCase:"semantic",customerText:"多少钱呢？大概需要多少时间完成？"});
 assert.match(combined.result.reply,/RM488[\s\S]*2小时30分钟/u);
 for(const mode of ["observe","enabled"]){
   for(const [channel,senderId] of [["whatsapp",1],["whatsapp",2],["messenger",1]]){
     const excerpt=await run({noncommercialExcerpt:true,mode,channel,senderId});
     assert.equal(excerpt.result.reply,"Posture and muscle tension may affect the way your hips look.");
     assert.equal(excerpt.calls,0);assert.equal(excerpt.reviews,0);
   }
   const changed=await run({noncommercialExcerpt:true,mode,changedReference:true});
   assert.equal(changed.reviews,1);
   const takeover=await run({noncommercialExcerpt:true,mode,takeover:true});
   assert.equal(takeover.result.reply,undefined);
 }
 // Dec 14: separately approved abdominal price and a later non-price
 // session-count enquiry. A correction timeout cannot discard the verified
 // business facts or turn an ordinary question into information attention.
 for(const mode of ["observe","enabled"])for(const channel of ["whatsapp","messenger","instagram"]){
   const opts={verified:true,recentCustomerPrice:true,staleAppointmentMetadata:true,
     customerText:"请问腹部多少钱？",semantic:true,mode,channel};
   const price=await run(opts);
   assert.match(price.result.reply,/RM388/u);
   assert.equal(price.reviews,0);
   assert.equal(price.pricingStages.length,0);
   const plan=price.mediaAuthority.finalizePricingMediaAuthority({...price.facts,authorityRequired:true,
     approvedDecision:price.decision,reply:price.result.reply,naturalReplyAuthority:true});
   assert.equal(plan.quoteStatus,"quoted");
   for(const bad of [{expired:true},{revokedPrice:true},{unsafe:true},{clinical:true},{takeover:true},{actualAppointment:true}]){
     const held=await run({...opts,...bad});
     assert.equal(held.result.reply,undefined,JSON.stringify(bad));
   }
   for(const [language,customerText] of [["zh","护理要多少次见效？"],["en","How many sessions will I need?"],["ms","Berapa kali rawatan diperlukan?"]]){
     const routine={routineGuidanceCase:true,customerText,language,mode,channel};
     const recovered=await run(routine);
     assert.equal(recovered.result.reply,recovered.ctx.verifiedPricingNonPriceGuidance);
     assert.doesNotMatch(recovered.result.reply,/RM388/u);
     assert.equal(recovered.reviews,0);
     // A genuine handoff bypasses the wording boundary entirely; it cannot use the new fallback.
     const flagged=await run({...routine,flaggedCase:true});
     assert.equal(flagged.calls,0);
     for(const extra of language==="zh"?["，怎么做","还有什么副作用"]:language==="en"?[", how does it work"," and is it painful"]:["，bagaimana cara rawatan"," dan adakah sakit"]){
       const held=await run({...routine,customerText:customerText.replace(/[?？]$/u,"")+extra+"?"});
       assert.equal(held.result.reply,undefined,extra);
     }
     for(const bad of [{unsafe:true},{clinical:true},{takeover:true},{actualAppointment:true}]){
       const held=await run({...routine,...bad});
       assert.equal(held.result.reply,undefined,JSON.stringify(bad));
     }
   }
 }
 // Dec 17 #30002: customer answered the bot's treatment-goal question,
 // with two result captions intervening. A corrected text-only reply must
 // answer that turn, not match the rejected pricing fallback.
 const goals=[
  {language:"zh",customerText:"身体线条、肌肉放松",interest:"我想了解脉冲波调理",question:"您比较在意身体线条、肌肉放松，还是产后体态护理呢？",caption:"再分享一组护理参考图 😊",badDraft:"首次体验 RM388",answer:"明白了，您想改善身体线条和放松肌肉。您比较想针对腹部、腰部还是大腿呢？",unsafe:"疗程是免费的哦。"},
  {language:"en",customerText:"Body shape and muscle relaxation",interest:"I am interested in pulse wave treatment",question:"Are you interested in body shape or muscle relaxation?",caption:"Here is another customer result for reference.",badDraft:"First trial RM388",answer:"Understood, you'd like to work on body shape and muscle relaxation. Which areas would you like to focus on?",unsafe:"The treatment is free."},
  {language:"ms",customerText:"Bentuk badan dan relaksasi otot",interest:"Saya berminat dengan rawatan ini",question:"Anda lebih berminat dengan bentuk badan atau relaksasi otot?",caption:"Ini satu lagi gambar untuk rujukan.",badDraft:"Harga RM388",answer:"Faham, anda ingin menjaga bentuk badan dan merehatkan otot. Bahagian mana yang ingin anda fokuskan?",unsafe:"Rawatan ini percuma."}
 ];
 for(const goal of goals)for(const mode of ["observe","enabled"])for(const [channel,senderId] of [["whatsapp",1],["whatsapp",2],["messenger",1],["instagram",1]]){
   const opts={contextualGoal:goal,customerText:goal.customerText,language:goal.language,mode,channel,senderId,durableJob:true};
   const correction={structured:true,outcome:"normal",text:goal.answer,details:{}};
   const fixed=await run({...opts,regenerate:correction});
   assert.equal(fixed.result.reply,goal.answer,JSON.stringify(opts));
   assert.equal(fixed.reviews,0);assert.equal(fixed.calls,1);assert.equal(fixed.retryCode,undefined);
   const multiple=await run({...opts,extraCleanup:true,regenerate:correction});
   assert.equal(multiple.result.reply,goal.answer);assert.equal(multiple.reviews,0);
   const pending=await run({...opts,pendingClinical:true,regenerate:correction});
   assert.equal(pending.result.reply,undefined);assert.equal(pending.reviews,0);
   const falseFacts=goal.language==="zh"?["脉冲波调理只需要15分钟。","做一次就能瘦5公斤。","我们星期一也有营业。","您想知道我们可以治好所有问题吗？"]:
     goal.language==="en"?["The treatment takes fifteen minutes.","You will lose weight after a session.","We are open on Monday.","Which areas can cure disease?"]:
     ["Rawatan ini mengambil masa lima belas minit.","Anda akan kurus selepas rawatan.","Kami buka pada Isnin.","Bahagian mana pasti sembuh?"];
   for(const bad of falseFacts){
     const rejected=await run({...opts,regenerate:{...correction,text:bad}});
     assert.equal(rejected.result.reply,undefined,bad);
     assert.equal(rejected.retryCode,"AI_REPLY_FINAL_WORDING_RETRY");
   }
   for(const bad of [{...correction,text:goal.unsafe},{...correction,text:"RM999"},{...correction,bookingReady:true,outcome:"booking_ready"},{...correction,serviceQuery:true},{...correction,reviewRequired:true,outcome:"review_required"}]){
     const blocked=await run({...opts,regenerate:bad});
     assert.equal(blocked.result.reply,undefined,JSON.stringify(bad));
     assert.equal(blocked.retryCode,"AI_REPLY_FINAL_WORDING_RETRY");
     assert.equal(blocked.reviews,0);
   }
   const failedCorrection=await run(opts);
   assert.equal(failedCorrection.retryCode,"AI_REPLY_FINAL_WORDING_RETRY");
   assert.equal(failedCorrection.reviews,0);
   const exhausted=await run({...opts,recovering:true});
   assert.equal(exhausted.result.reply,undefined);assert.equal(exhausted.reviews,0);assert.equal(exhausted.technical,1);
   for(const veto of [{unsafe:true},{clinical:true},{takeover:true}]){
     const blocked=await run({...opts,regenerate:correction,...veto});
     assert.equal(blocked.result.reply,undefined,JSON.stringify(veto));
   }
 }
 // Dec 18: "都有" was an answer to the bot's three-concern question,
 // not a price enquiry. Two delivered result captions intervened.
 // Dec 19: a first contact asked for price + details in English; the
 // two-treatment ad could not independently approve either price.
 const scope={language:"zh",customerText:"都有",
   interest:"Hi～我对 Neutro Sense TCM 骨盆调理有兴趣，可以跟进我，有优惠也发我看看 😊",
   question:"Hi～欢迎来到 Neutro Sense 😊\n\n想了解骨盆调理对吗～\n\n想问下，你目前比较困扰的是小腹凸、腰髋紧，还是体态不平衡呢？",
   caption:"这个是我们顾客护理后的 Before & After 😊",
   caption2:"再给你看一个顾客护理后的 Before & After 😊",
   badDraft:"我们可以先免费帮你做骨盆调理。"};
 for(const mode of ["observe","enabled"])for(const [channel,senderId] of [["whatsapp",1],["whatsapp",2],["messenger",1],["instagram",1]]){
   const scopeArgs={contextualGoal:scope,customerText:scope.customerText,language:scope.language,mode,channel,senderId,durableJob:true};
   const priceArgs={ambiguousPriceCase:true,customerText:"Can pm price n details in english",language:"en",mode,channel,senderId,durableJob:true,rejectedPrice:true};
   for(const args of [scopeArgs,{...scopeArgs,rejectedPrice:true},priceArgs]){
     const fixed=await run({...args,correctionExhausted:true});
     assert.match(fixed.result.reply,args.ambiguousPriceCase?/Which treatment.*price and details/u:/都有困扰.*持续多久/u);
     assert.equal(fixed.reviews,0);
     assert.equal(fixed.retryCode,undefined);
     assert.equal(fixed.ctx.reviewContinuationTextOnly,true);
     assert.equal(fixed.ctx.priceQuery,false);
     assert.equal(fixed.ctx.packageQuery,false);
     assert.equal(fixed.ctx.serviceQuery,false);
     assert.doesNotMatch(fixed.result.reply,/RM\s*\d|免费|\bfree\b/u);
     for(const veto of [{unsafe:true},{clinical:true},{pendingClinical:true},{missingClinicalEvidence:true},{takeover:true},{actualAppointment:true}]){
       const held=await run({...args,...veto,correctionExhausted:true});
       assert.equal(held.result.reply,undefined,JSON.stringify(veto));
     }
   }
   // Do not substitute canned wording once the model's own safe reply passes.
   const modelScope="明白了，您想改善小腹凸、腰髋紧和体态不平衡。请问这些情况持续多久了呢？";
   const modelReply={structured:true,outcome:"normal",text:modelScope,details:{}};
   const authoredScope=await run({...scopeArgs,regenerate:modelReply});
   assert.equal(authoredScope.result.reply,modelScope);
   const modelPrice="Which treatment would you like the price for?";
   const authoredPrice=await run({...priceArgs,regenerate:{structured:true,outcome:"normal",text:modelPrice,details:{}}});
   assert.equal(authoredPrice.result.reply,modelPrice);
   // A valid model response wins without a second provider call, even
   // after an earlier formatter proposed a different answer.
   for(const [args,drafts] of [[scopeArgs,[
     "明白了，这几个方面你都有困扰。请问这些情况持续多久了呢？",
     "了解～这三方面都有的话，请问你平时会久坐吗？",
     "明白了，您想改善小腹凸、腰髋紧和体态不平衡。请问这些情况持续多久了呢？"
   ]],[priceArgs,[
     "Sure 😊 Are you interested in the 3D facial contouring or the 9D anti-aging treatment?",
     "Of course! Which treatment are you interested in?",
     "Sure, which service would you like to know more about?"
   ]]]){
     for(const draft of drafts){
       const kept=await run({...args,acceptedNaturalDraft:draft});
       assert.equal(kept.result.reply,draft);
       assert.equal(kept.calls,0);
       assert.equal(kept.ctx.priceQuery,false);
       assert.equal(kept.ctx.serviceQuery,false);
     }
   }
   const staleMetadata=await run({...priceArgs,regenerate:{structured:true,outcome:"normal",text:modelPrice,details:{},priceQuery:true,serviceQuery:true}});
   assert.equal(staleMetadata.result.reply,modelPrice);
   assert.equal(staleMetadata.ctx.priceQuery,false);
   assert.equal(staleMetadata.ctx.serviceQuery,false);
   const excerpt=await run({...priceArgs,acceptedNaturalDraft:"The treatment is free. Of course! Which treatment are you interested in?"});
   assert.equal(excerpt.result.reply,"Of course! Which treatment are you interested in?");
   assert.equal(excerpt.calls,0);
   // Unsafe claims or an actual booking outcome cannot reach send.
   for(const bad of [{text:"The treatment is free."},{text:"The first trial costs RM488."},{text:modelPrice,bookingReady:true,outcome:"booking_ready"}]){
     const blocked=await run({...priceArgs,regenerate:{structured:true,outcome:"normal",details:{},...bad}});
     assert.match(blocked.result.reply,/Which treatment.*price and details/u);
     assert.equal(blocked.ctx.priceQuery,false);
    }
  }
 // Dec 20: a customer reports back discomfort after result pictures.
 // The production trace rejected an unverified free claim, then held text.
 // Simulate that failure without claiming to know the private original draft.
 const symptom={language:"zh",customerText:"我的腰会腰酸背痛",interest:"我想了解骨盆调理",
   question:"你目前比较困扰的是小腹凸、腰髋紧，还是体态不平衡呢？",
   caption:"再给你看一个护理后的 Before & After 😊",badDraft:"骨盆调理是免费的哦。",missingMediaProof:true};
 const symptomArgs={contextualGoal:symptom,customerText:symptom.customerText,language:"zh",senderId:2,durableJob:true};
 const clarification="明白哦，请问这种情况是偶尔出现，还是经常出现呢？";
 const modelQuestion="了解了。请问您这种情况是偶尔出现还是经常出现呢？";
 for(const mode of ["observe","enabled"]){
   const recovered=await run({...symptomArgs,mode,regenerate:{structured:true,outcome:"normal",text:modelQuestion,details:{}}});
   assert.equal(recovered.result.reply,modelQuestion);assert.equal(recovered.calls,1);assert.equal(recovered.reviews,0);assert.equal(recovered.ctx.serviceQuery,false);
   for(const variant of [{},{correctionExhausted:true},{regenerate:{structured:true,outcome:"normal",text:"骨盆调理是免费的哦。",details:{}}}]){
     const safe=await run({...symptomArgs,mode,...variant});
     assert.equal(safe.result.reply,clarification);assert.equal(safe.reviews,0);assert.equal(safe.retryCode,undefined);assert.equal(safe.ctx.serviceQuery,false);
   }
   for(const veto of [{pendingClinical:true},{unsafe:true},{clinical:true},{takeover:true},{actualAppointment:true}]){
     const held=await run({...symptomArgs,mode,...veto});
     assert.equal(held.result.reply,undefined,JSON.stringify(veto));
   }
 }
 const unchanged=await run({authored:true});
 assert.equal(unchanged.result.reply,reply);assert.equal(unchanged.calls,0);assert.equal(unchanged.reviews,0);
 assert.equal((await run({exception:true})).reviews,0);
 const failed=await run();
 assert.equal(failed.reviews,1);assert.equal(failed.result.reply,undefined);
 assert.deepEqual(failed.pricingStages,[[null,"final_non_model_wording_held","held_before_send"]]);
 // A standalone price enquiry with no verified treatment can still receive
 // the already validated, amount-free question after provider failure.
 for(const mode of ["observe","enabled"]){
   const clarification="Which treatment would you like the price for?";
   const recovered=await run({mode,referenceOverride:clarification});
   assert.equal(recovered.result.reply,clarification);
   assert.equal(recovered.reviews,0);
   const unsafe=await run({mode,referenceOverride:clarification,unsafe:true});
   assert.equal(unsafe.result.reply,undefined);
   const takenOver=await run({mode,referenceOverride:clarification,takeover:true});
   assert.equal(takenOver.result.reply,undefined);
 }

 for(const mode of ["observe","enabled"]){
   const closed=await run({closedTurn:true,mode});
   assert.equal(closed.ctx.optionalClosedTurn,true);
   assert.equal(closed.result.reply,undefined);assert.equal(closed.reviews,0);assert.equal(closed.pricingStages.length,0);assert.equal(closed.calls,0);
   for(const opts of [{closedTurnAttention:true},{closedTurnAction:true},{clinical:true},{unsafe:true}]){
     const held=await run({closedTurn:true,mode,...opts});assert.equal(held.reviews,1,JSON.stringify(opts));
   }
   const authoredClosure=await run({closedTurn:true,mode,authored:true});
   assert.equal(authoredClosure.result.reply,"You're welcome! Feel free to ask if you have any questions 😊");assert.equal(authoredClosure.reviews,0);assert.equal(authoredClosure.calls,0);
 }
 const regenerated=await run({regenerate:{structured:true,outcome:"normal",text:reply,details:{}}});
 assert.equal(regenerated.result.reply,reply);assert.equal(regenerated.calls,1);assert.equal(regenerated.reviews,0);
 const pending="I’ll check the current price for Pulse Wave treatment with the clinic.".replace("’","'");
 const stale=await run({authored:true,stale:true,regenerate:{structured:true,outcome:"normal",text:pending,details:{}}});
 assert.equal(stale.result.reply,pending);assert.equal(stale.calls,1);assert.equal(stale.reviews,1);
 assert.equal(stale.ctx.reviewContinuationTextOnly,true);assert.equal(stale.ctx.priceQuery,false);assert.equal(stale.ctx.packageQuery,false);assert.equal(stale.ctx.serviceQuery,false);
 const invalid=await run({authored:true,stale:true,regenerate:{structured:true,outcome:"normal",text:"Pulse Wave treatment RM388",details:{}}});
 assert.equal(invalid.result.reply,undefined);assert.equal(invalid.reviews,1);
 const notRecorded=await run({stale:true,recorded:false,regenerate:{structured:true,outcome:"normal",text:pending,details:{}}});
 assert.equal(notRecorded.result.reply,undefined);assert.equal(notRecorded.reviews,1);
 // Real production expressions are not accepted by the old standalone
 // matcher. The structured current-turn decision must carry verified facts
 // through a provider timeout on every shared inbound channel.
 for(const channel of ["whatsapp","messenger","instagram"]){
   for(const [customerText,language] of [["请问怎么收费？","zh"],["什么价钱","zh"],["请问收费多少呀","zh"],["How much would that cost me?","en"],["Berapa caj untuk rawatan ini?","ms"]]){
     const recovered=await run({verified:true,semantic:true,channel,customerText,language});
     assert.match(recovered.result.reply,/RM388/u,channel+" "+customerText);
     assert.equal(recovered.reviews,0);
     assert.equal(recovered.pricingStages.length,0);
     const plan=recovered.mediaAuthority.finalizePricingMediaAuthority({...recovered.facts,
       authorityRequired:true,approvedDecision:recovered.decision,reply:recovered.result.reply,naturalReplyAuthority:true});
     assert.equal(plan.quoteStatus,"quoted");assert.equal(plan.reason,null);assert.equal(plan.solicitedPricing,true);
   }
 }
 for(const customerText of ["每个疗程大概多少钱和多久时间","如果做这两个部位的话有优惠吗"]){
   const discount=customerText.includes("部位");
   const opts={verified:true,pulseCase:true,semantic:true,mode:"enabled",channel:"whatsapp",senderId:2,
     customerText,staleAppointmentMetadata:true,durableJob:true};
   const recovered=await run(opts);
   assert.match(recovered.result.reply,/RM388/u);
   assert.match(recovered.result.reply,discount?/额外优惠.*确认/u:/2小时15分钟.*首次体验整套预约/u);
   assert.equal(recovered.reviews,discount?1:0);
   const plan=recovered.mediaAuthority.finalizePricingMediaAuthority({...recovered.facts,
     authorityRequired:true,approvedDecision:recovered.decision,reply:recovered.result.reply,naturalReplyAuthority:true});
   assert.equal(plan.solicitedPricing,true);
   for(const bad of [{expired:true},{revokedPrice:true},{unsafe:true},{clinical:true},{takeover:true},{actualAppointment:true}]){
     assert.equal((await run({...opts,...bad})).result.reply,undefined,JSON.stringify(bad));
   }
 }
 // Dec 17 production: an offer question and a mixed video/process/duration/fee
 // enquiry after the bot offered appointment times. Both use live pricing
 // approval, inherited appointment metadata and a failed wording correction.
 for(const mode of ["observe","enabled"])for(const channel of ["whatsapp","messenger","instagram"]){
   for(const customerText of ["有什么优惠","有视频吗，我想了解过程是怎样的，需要多久。 费用是多少"]){
     const opts={verified:true,pulseCase:true,semantic:true,mode,channel,customerText,
       staleAppointmentMetadata:true,durableJob:true};
     const recovered=await run(opts);
     assert.match(recovered.result.reply,/RM388/u,customerText);
     assert.equal(recovered.reviews,customerText.includes("视频")?1:0);
     assert.equal(recovered.retryCode,undefined);
     if(customerText.includes("视频")){
       assert.match(recovered.result.reply,/2小时15分钟/u);
       assert.match(recovered.result.reply,/首次体验整套预约/u);
       assert.match(recovered.result.reply,/护理步骤/u);
       assert.match(recovered.result.reply,/视频/u);
       assert.doesNotMatch(recovered.result.reply,/已经发|马上发|保证有效/u);
     }
     const plan=recovered.mediaAuthority.finalizePricingMediaAuthority({...recovered.facts,
       authorityRequired:true,approvedDecision:recovered.decision,reply:recovered.result.reply,naturalReplyAuthority:true});
     assert.equal(plan.quoteStatus,"quoted");
     assert.equal(plan.reason,null);
     assert.equal(plan.solicitedPricing,true);
     for(const bad of [{expired:true},{revokedPrice:true},{unsafe:true},{clinical:true},{takeover:true},{actualAppointment:true}]){
       const held=await run({...opts,...bad});
       assert.equal(held.result.reply,undefined,JSON.stringify(bad));
     }
   }
 }
 // Repeated amount request after a booking invitation remains pricing.
 for(const mode of ["observe","enabled"]){
   const opts={verified:true,semantic:true,facialCase:"returning",customerText:"pls share... 1 session around how much ya",
     language:"en",senderId:2,mode,staleAppointmentMetadata:true,correctionExhausted:true};
   const recovered=await run(opts);
   assert.match(recovered.result.reply,/RM488/u);
   assert.equal(recovered.reviews,0);
   assert.equal((await run({...opts,takeover:true})).result.reply,undefined);
 }
 // Reproduce the two distinct approved production pricing sources and
 // actual package terms; no hard-coded customer phrase or delivery bypass.
 for(const mode of ["observe","enabled"])for(const [pelvicCase,customerText] of [["delivered","请问多少钱"],["returning","价格"]]){
   const args={verified:true,pelvicCase,customerText,mode,senderId:2,semantic:true};
   for(const variant of [{},{correctionExhausted:true},{regenerate:{structured:true,outcome:"normal",text:"Package A RM999",details:{},bookingReady:true}}]){
     const recovered=await run({...args,...variant});
     assert.match(recovered.result.reply,/Package A[^\n]*RM388/);
     assert.match(recovered.result.reply,/Package B[^\n]*RM268/);
     assert.match(recovered.result.reply,/Package A, Package B 的上述价格为使用优惠券后的价格/);
     assert.ok(recovered.decision.prices.every(p=>p.afterVoucher===true));
     assert.equal(recovered.reviews,0);
     const plan=recovered.mediaAuthority.finalizePricingMediaAuthority({...recovered.facts,authorityRequired:true,approvedDecision:recovered.decision,reply:recovered.result.reply,naturalReplyAuthority:true});
     assert.equal(plan.reason,null);assert.equal(plan.quoteStatus,"quoted");
   }
   for(const opts of [{expired:true},{clinical:true},{takeover:true},{revokedPrice:true},{unsafe:true}]){
     const held=await run({...args,...opts});assert.equal(held.result.reply,undefined,JSON.stringify(opts));
   }
 }
 for(const [selectedPackage,customerText,amount] of [["Package A","骨盆调理 A套餐多少钱","RM388"],["Package B","骨盆调理 B套餐多少钱","RM268"]]){
   const recovered=await run({verified:true,pelvicCase:"delivered",selectedPackage,customerText,semantic:true});
   assert.match(recovered.result.reply,new RegExp(selectedPackage+"[^\\n]*"+amount));
   assert.doesNotMatch(recovered.result.reply,new RegExp(selectedPackage==="Package A"?"RM268":"RM388"));
   assert.equal(recovered.reviews,0);
 }
 const naturalPackageDraft="骨盆调理目前有两个优惠配套哦 😊\nPackage A：使用RM100优惠券后是RM388。\nPackage B：使用RM100优惠券后是RM268。\n你可以看看哪个配套比较适合你～";
 for(const mode of ["observe","enabled"]){
   const base={verified:true,pelvicCase:"delivered",customerText:"请问多少钱",mode,semantic:true};
   const natural=await run({...base,naturalMixedDraft:naturalPackageDraft});
   assert.equal(natural.result.reply,naturalPackageDraft,JSON.stringify(natural.ctx.replyOverrideAudit.correctionReasons()));assert.equal(natural.calls,0);assert.equal(natural.reviews,0);
   for(const draft of [
     naturalPackageDraft.replace("RM268","RM388"),
     naturalPackageDraft.replace("RM100优惠券后是RM268","RM200优惠券后是RM268"),
     naturalPackageDraft.replace("使用RM100优惠券后是RM268","RM268"),
     naturalPackageDraft+"\n保证有效",
     naturalPackageDraft+"\n孕妇也适合这个配套",
     naturalPackageDraft.replace("你可以看看哪个配套比较适合你～","Package A 比较适合你"),
     naturalPackageDraft.replace("你可以看看哪个配套比较适合你～","你可以看看哪个配套比较适合你，因为一定有效"),
     naturalPackageDraft+"\n无需付费",
     naturalPackageDraft+"\n不限次数",
     naturalPackageDraft.replace("RM268","RM268，原价RM999"),
     naturalPackageDraft.replace("Package B","Package C")
   ]){
     const repaired=await run({...base,naturalMixedDraft:draft});
     assert.notEqual(repaired.result.reply,draft);
     assert.match(repaired.result.reply,/Package B[^\n]*RM268/);assert.equal(repaired.reviews,0);
   }
 }
 // Unapproved requests cannot enter the fallback. Do not fabricate a valid
 // approved decision alongside rejected model intent as a negative test.
 for(const options of [{noApproval:true,semantic:false},{noApproval:true,modelIntentOverride:{priceQuery:false}},
   {noApproval:true,modelIntentOverride:{treatment:"Other"}},{noApproval:true,modelIntentOverride:{packageQuery:true}},
   {noApproval:true,modelIntentOverride:{pricingStage:"subsequent_session"}},{clinical:true},
   {takeover:true},{expired:true}]){
   const held=await run({verified:true,semantic:true,customerText:"什么价钱",...options});
   assert.equal(held.result.reply,undefined,JSON.stringify(options));
 }
 // Unanswered multi-question enquiries with a failed correction remain pending.
 for(const options of [{customerText:"什么价钱？在哪里？"},{customerText:"什么价钱，怎么做？"},
   {customerText:"什么价钱和需要多久"},{customerText:"How much and how long?",language:"en"},{customerText:"Berapa caj dan berapa lama?",language:"ms"}]){
   const pending=await run({verified:true,semantic:true,durableJob:true,customerText:"什么价钱",...options});
   assert.equal(pending.retryCode,"AI_REPLY_FINAL_WORDING_RETRY",JSON.stringify(options));
   assert.equal(pending.reviews,0);assert.equal(pending.result.reply,undefined);
   assert.deepEqual(pending.pricingStages,[[null,"final_reply_recovery_pending","retry_pending"]]);
   const exhausted=await run({verified:true,semantic:true,durableJob:true,recovering:true,...options});
   assert.equal(exhausted.retryCode,undefined);
   // This fixture has no configured business facts. Recover the approved
   // price without inventing an address or other missing information.
   assert.equal(exhausted.reviews,1);
   assert.match(exhausted.result.reply,/RM388/u);
   assert.match(exhausted.result.reply,/确认|confirmation|disahkan/u);
   assert.doesNotMatch(exhausted.result.reply,/Dataran 3 Two/u);
   const cancelled=await run({verified:true,semantic:true,durableJob:true,recovering:true,takeover:true,...options});
   assert.equal(cancelled.retryCode,undefined);assert.equal(cancelled.reviews,0);
 }
 for(const options of [{customerText:"什么价钱，效果好吗？"},{customerText:"效果好吗，什么价钱？"},{customerText:"什么价钱和需要几次"},
   {customerText:"How much, is it effective?",language:"en"},{customerText:"Berapa harga, berkesan tak?",language:"ms"},
   {customerText:"什么价钱？营业时间？",businessContext:true},{customerText:"什么价钱？你们地址？",businessContext:true}]){
   const recovered=await run({verified:true,semantic:true,durableJob:true,...options});
   assert.equal(recovered.retryCode,undefined,JSON.stringify(options));assert.equal(recovered.reviews,0,JSON.stringify(options));assert.match(recovered.result.reply,/RM388/u);
 }
 // Unresolved aftercare must never block an independently approved price
 // or permit a made-up restriction. The review is durable before reply.
 for(const mode of ["observe","enabled"]){
   const opts={verified:true,semantic:true,durableJob:true,mode,customerText:"做完需要戒口吗？多少钱？"};
   const result=await run(opts);
   assert.match(result.result.reply,/RM388/u);
   assert.match(result.result.reply,/中医师确认/u);
   assert.equal(result.reviews,1);
   assert.doesNotMatch(result.result.reply,/不能喝咖啡|忌辛辣|不能运动/u);
   // A correct price alone is still incomplete, even if the initial model
   // authored it and upstream commercial validation accepted the quote.
   const authored=await run({...opts,authored:true});
   assert.match(authored.result.reply,/RM388/u);
   assert.match(authored.result.reply,/中医师确认/u);
   assert.equal(authored.reviews,1);
   assert.equal(authored.retryCode,undefined);
   assert.doesNotMatch(authored.result.reply,/不能喝咖啡|忌辛辣|不能运动/u);
   const authoredNoReview=await run({...opts,authored:true,recorded:false});
   assert.equal(authoredNoReview.result.reply,undefined);
   const authoredTakeover=await run({...opts,authored:true,takeover:true});
   assert.equal(authoredTakeover.result.reply,undefined);
   assert.equal(authoredTakeover.reviews,0);
   // The ordinary price-only path retains the accepted model wording
   // without unnecessary staff review or extra model calls.
   const priceOnly=await run({...opts,authored:true,customerText:"多少钱？"});
   assert.match(priceOnly.result.reply,/RM388/u);
   assert.equal(priceOnly.reviews,0);
   assert.equal(priceOnly.calls,0);
   const missing=await run({...opts,recorded:false});
   assert.equal(missing.result.reply,undefined);
   const takeover=await run({...opts,takeover:true});
   assert.equal(takeover.result.reply,undefined);
   assert.equal(takeover.reviews,0);
 }
 // The Dec 17 production location correction already set text-only and
 // modelLocationOnly upstream. It must survive final wording recovery.
 for(const mode of ["observe","enabled"])for(const senderId of [1,2]){
   const recovered=await run({verified:true,noApproval:true,revokedPrice:true,semantic:true,
     contextualLocation:true,businessContext:true,customerText:"在哪里",mode,senderId});
   assert.match(recovered.result.reply,/C-12-6, Dataran 3 Two/u);
   assert.equal(recovered.reviews,0);
   const staleLocation=await run({verified:true,noApproval:true,revokedPrice:true,semantic:true,
     contextualLocation:true,businessContext:true,customerText:"在哪里",mode,senderId,
     rejectedPrice:true,staleAppointmentMetadata:true,correctionExhausted:true});
   assert.match(staleLocation.result.reply,/C-12-6, Dataran 3 Two/u);
   assert.equal(staleLocation.reviews,0);
   assert.equal(staleLocation.ctx.priceQuery,false);
   assert.equal(staleLocation.ctx.packageQuery,false);
   const addressDraft="我们在 Petaling Jaya：C-12-6, Dataran 3 Two Business Centre, Jalan 19, Section 19/1, 46300 Petaling Jaya, Selangor 😊 请问你住在哪一区呢？";
   const naturalLocation=await run({verified:true,noApproval:true,revokedPrice:true,semantic:true,
     contextualLocation:true,businessContext:true,customerText:"在哪里",mode,senderId,acceptedNaturalDraft:addressDraft});
   assert.equal(naturalLocation.result.reply,addressDraft);
   assert.equal(naturalLocation.calls,0);
   const cancelled=await run({verified:true,noApproval:true,revokedPrice:true,semantic:true,
     contextualLocation:true,businessContext:true,customerText:"在哪里",mode,senderId,takeover:true});
   assert.equal(cancelled.result.reply,undefined);
   const mixed=await run({verified:true,semantic:true,pulseCase:true,businessContext:true,
     customerText:"可以先了解收费吗？还有地点在哪里？",mode,senderId});
   assert.match(mixed.result.reply,/RM388/u);
   assert.match(mixed.result.reply,/C-12-6, Dataran 3 Two/u);
   assert.equal(mixed.reviews,0);
 }
 // Dec 29: an ordinary hours question must not be mistaken for surgery;
 // both current configured prices and hours must survive final wording.
 for(const mode of ["observe","enabled"])for(const customerText of [
   "Operation hours, price ?","Operation hours and how much per treatment?",
   "Opening hours, price, location?","Working hours, price?"
 ]){
   const recovered=await run({verified:true,semantic:true,pelvicCase:"delivered",customerText,businessContext:true,language:"en",correctionExhausted:true,senderId:2,mode});
   assert.match(recovered.result.reply,/RM388/u,customerText);
   assert.match(recovered.result.reply,/RM268/u,customerText);
   assert.match(recovered.result.reply,/Tuesday|Tue/u,customerText);
   if(customerText.includes("location"))assert.match(recovered.result.reply,/Dataran 3 Two/u,customerText);
   assert.equal(recovered.reviews,0);
   const plan=recovered.mediaAuthority.finalizePricingMediaAuthority({...recovered.facts,authorityRequired:true,approvedDecision:recovered.decision,reply:recovered.result.reply,naturalReplyAuthority:true});
   assert.equal(plan.quoteStatus,"quoted",customerText);
   const blocked=await run({verified:true,semantic:true,pelvicCase:"delivered",customerText,businessContext:true,language:"en",senderId:2,mode,takeover:true});
   assert.equal(blocked.result.reply,undefined,customerText);
 }
 // Dec 30 live incident: the model already approved both named pelvic
 // packages. The administrative clause must not become a booking request.
 for(const mode of ["observe","enabled"])for(const [language,customerText] of [
   ["zh","骨盆调理多少钱？营业时间是几点？"],
   ["zh","骨盆调理的价格是多少？营业时间是几点？"],
   ["en","How much is Pelvic Care? What are your opening hours?"],
   ["ms","Berapa harga Pelvic Care? Waktu operasi?"],
   ["zh","请问骨盆调理多少钱呀？营业时间是几点？"],
   ["zh","骨盆调理多少钱？请问营业时间是几点到几点？"],
   ["en","Pelvic Care how much ya? Opening hours?"],
   ["ms","Berapa harga Pelvic Care ya? Waktu operasi?"],
   ["en","How much is Pelvic Care? Open on Sunday?"]
 ]){
   const opts={verified:true,semantic:true,pelvicCase:"first",customerText,businessContext:true,language,
     staleAppointmentMetadata:true,correctionExhausted:true,senderId:2,mode};
   const recovered=await run(opts);
   assert.match(recovered.result.reply,/RM388/u,customerText);
   assert.match(recovered.result.reply,/RM268/u,customerText);
   assert.match(recovered.result.reply,/星期二|Tuesday|Selasa/u,customerText);
   assert.equal(recovered.reviews,0);
   assert.equal(recovered.retryCode,undefined);
   // Copy correction can repeat harmless, unused metadata. The original
   // action decisions, not correction metadata, govern the send.
   const corrected=await run({...opts,correctionExhausted:false,regenerate:{structured:true,outcome:"normal",
     text:recovered.result.reply,details:{appointmentScheduling:true,appointmentPreference:"weekend",salesFollowUpIntent:"follow_up"}}});
   assert.equal(corrected.result.reply,recovered.result.reply);
   assert.equal(corrected.reviews,0);
   assert.equal(corrected.calls,1);
   assert.equal(corrected.ctx.replyOverrideAudit.modelAuthored(corrected.result.reply),true);
   const naturalHours={
     en:"We’re open Tuesday to Friday from 10am to 8pm, and Saturday and Sunday from 10am to 6pm. We're closed on Mondays.",
     zh:"我们星期二到星期五早上10点到晚上8点，星期六和日早上10点到下午6点，星期一休息哦😊",
     ms:"Kami buka Selasa hingga Jumaat dari 10am hingga 8pm, Sabtu dan Ahad dari 10am hingga 6pm. Isnin tutup."
   }[language];
   const configuredHours=require("../src/utils/verifiedPricingBusinessFacts").confirmedBusinessHoursAnswer({
     customerText:"Opening hours?",hours:recovered.ctx.clinicConfig.hours,language}).reply;
   const authored=recovered.result.reply.replace(configuredHours,naturalHours);
   assert.notEqual(authored,recovered.result.reply,customerText);
   const natural=await run({...opts,naturalMixedDraft:authored,correctionExhausted:false});
   assert.equal(natural.result.reply,authored,customerText);
   assert.equal(natural.calls,0,customerText);
   assert.equal(natural.reviews,0,customerText);
   const wrongHours=authored.replace(language==="zh"?"晚上8点":"8pm",language==="zh"?"晚上9点":"9pm");
   const repaired=await run({...opts,naturalMixedDraft:wrongHours});
   assert.notEqual(repaired.result.reply,wrongHours,customerText);
   assert.equal(repaired.result.reply,recovered.result.reply,customerText);
   if(language==="zh"&&customerText==="骨盆调理多少钱？营业时间是几点？"){
     const changedHours=await run({...opts,providerBeforeSend:"hours"});
     assert.equal(changedHours.reviews,1);
   }
   for(const bad of [{takeover:true},{clinical:true},{unsafe:true},{expired:true},{revokedPrice:true},{pendingClinical:true},{missingClinicalEvidence:true}]){
     const held=await run({...opts,...bad});
     assert.equal(held.result.reply,undefined,JSON.stringify(bad));
   }
 }
 // "Per session" is not proof that the First Trial rate applies to later visits.
 for(const mode of ["observe","enabled"]){
   const recovered=await run({verified:true,noApproval:true,ambiguousPriceCase:true,semantic:true,
     customerText:"Operation hours and how much per session?",businessContext:true,language:"en",senderId:2,mode});
   assert.match(recovered.result.reply,/Tuesday|Tue/u);
   assert.match(recovered.result.reply,/first trial or the later-session rate/u);
   assert.doesNotMatch(recovered.result.reply,/RM\s*\d/u);
 }
 // Direct first-message enquiries have no result-photo or ad context to rely on.
 for(const mode of ["observe","enabled"])for(const [channel,senderId] of [["whatsapp",1],["whatsapp",2],["facebook",1]]){
   const args={verified:true,semantic:true,pelvicCase:"first",durableJob:true,mode,channel,senderId,customerText:"嗨，想了解调骨盆会多久，收费多少？谢谢"};
   const recovered=await run(args);
   assert.equal(recovered.retryCode,undefined);assert.equal(recovered.reviews,0);
   assert.match(recovered.result.reply,/Package A[^\n]*2小时30分钟[^\n]*RM388/u);
   assert.match(recovered.result.reply,/Package B[^\n]*60分钟[^\n]*RM268/u);
   const plan=recovered.mediaAuthority.finalizePricingMediaAuthority({...recovered.facts,authorityRequired:true,approvedDecision:recovered.decision,reply:recovered.result.reply,naturalReplyAuthority:true});
   assert.equal(plan.quoteStatus,"quoted");assert.equal(plan.reason,null);
   const original="骨盆调理目前有两个优惠配套哦 😊\nPackage A（尊享护理配套｜2小时30分钟）：使用RM100优惠券后是RM388。\nPackage B（60分钟女性护理配套）：使用RM100优惠券后是RM268。";
   const natural=await run({...args,naturalMixedDraft:original});
   assert.equal(natural.result.reply,original);assert.equal(natural.calls,0);
   const equivalent=original.replace("2小时30分钟","两个半小时").replace("60分钟","1小时");
   const paraphrase=await run({...args,naturalMixedDraft:equivalent});
   assert.equal(paraphrase.result.reply,equivalent);assert.equal(paraphrase.calls,0);
   const wrong=await run({...args,naturalMixedDraft:original.replace("60分钟","90分钟")});
   assert.notEqual(wrong.result.reply,original.replace("60分钟","90分钟"));
   assert.match(wrong.result.reply,/Package B[^\n]*60分钟[^\n]*RM268/u);
 }
 // Replay the two production decision sources, the shared facial campaign,
 // the final wording timeout, and the actual post-acceptance routing block.
 const {hasAdditionalPriceFallbackQuestion}=require("../src/utils/verifiedPriceReply");
 for(const wording of ["什么价钱，效果好吗？","效果好吗，什么价钱？","How much, is it effective?","Berapa harga, berkesan tak?"]){
   assert.equal(hasAdditionalPriceFallbackQuestion(wording),true,wording);
 }
 for(const wording of ["请问，什么价钱","什么价钱，谢谢","How much, please?","Is it RM1,288?"]){
   assert.equal(hasAdditionalPriceFallbackQuestion(wording),false,wording);
 }
 const promoStart=src.indexOf("      let pricingMediaSkipReason=finalPricingPlan.reason");
 const promoEnd=src.indexOf("        for (const promoPackage of (queuedPromotions",promoStart);
 assert.ok(promoStart>0&&promoEnd>promoStart);
 const {resolvePricePromotionForReply,selectPromoDuplicateCheck}=require("../src/utils/pricePromotionTrigger");
 const {planPromotionMediaPacing}=require("../src/utils/resultMediaPacing");
 const runtimeConfig=require("../src/config/clinicConfig");
 const oldTrust=runtimeConfig.trustAdminConfiguredContent;
 try{
   runtimeConfig.trustAdminConfiguredContent=true;
   // Execute the real server queue block for both approved incidents and
   // independently selected packages, including partial duplicate and
   // pending receipts. Test doubles never call WhatsApp or reserve billing.
   for(const senderId of [1,2])for(const [pelvicCase,selectedPackage,customerText] of [
     ["delivered",null,"请问多少钱"],["returning",null,"价格"],
     ["delivered","Package A","骨盆调理 A套餐多少钱"],["delivered","Package B","骨盆调理 B套餐多少钱"]
   ]){
     const recovered=await run({verified:true,pelvicCase,selectedPackage,customerText,mode:"observe",senderId,semantic:true});
     const finalPricingPlan=recovered.mediaAuthority.finalizePricingMediaAuthority({...recovered.facts,authorityRequired:true,
       approvedDecision:recovered.decision,reply:recovered.result.reply,naturalReplyAuthority:true});
     assert.equal(finalPricingPlan.quoteStatus,"quoted");assert.equal(finalPricingPlan.reason,null);
     const expected=selectedPackage==="Package A"?["https://example.test/pelvic-a"]:selectedPackage==="Package B"?["https://example.test/pelvic-b"]:["https://example.test/pelvic-a","https://example.test/pelvic-b"];
     for(const [accepted,attention,duplicateA,pendingA,zeroCost] of [
       [true,false,false,false,true],[true,false,false,false,false],
       [true,false,true,false,true],[true,false,false,true,true],
       [false,false,false,false,true],[true,true,false,false,true]
     ]){
       const queues=[];
       const ctx={...recovered.ctx,reply:recovered.result.reply,finalPricingPlan,
         pricingAuthorityRequired:true,verifiedPriceService:recovered.facts.services[0],metaAdContext:null,
         numberedPricingSelection:null,shadowPriceException:null,scopedPackagePrice:null,
         sendOutcome:{sendResult:{success:accepted}},secondaryAiConversation:senderId===2,
         contactsRepo:{canSendAutomaticReviewMedia:async()=>!attention,setDeliveryAttention:async()=>{}},
         messagesRepo:{wasMediaRecentlySent:async(_id,url)=>duplicateA&&url===expected[0],
           wasPromoRecentlySent:async()=>false,hasUnconfirmedMediaDelivery:async(_id,url)=>pendingA&&url===expected[0]},
         resolvePricePromotionForReply,selectPromoDuplicateCheck,planPromotionMediaPacing,
         whatsappZeroCostGuard:{enabled:()=>zeroCost},
         secondaryAiMediaQueue:{enqueue:async x=>{queues.push({sender:2,...x});return true;}},
         whatsappResultMediaQueue:{enqueue:async x=>{queues.push({sender:1,...x});return true;}},
         automaticPromoMediaSent:0,queuedPromotionCount:0,promotionImagesTruncated:false,
         auditResultMediaEarlyExit:async()=>{},console:{error(){},warn(){}}};
       const route=await vm.runInNewContext("(async()=>{"+src.slice(promoStart,promoEnd)+
         "\nreturn {direct:queuedPromotions||secondaryAiConversation?0:pacedPromotions.items.length};}return {direct:0};})()",ctx);
       const eligible=accepted&&!attention&&!pendingA?expected.filter((url,i)=>!duplicateA||i!==0):[];
       if(eligible.length&&(senderId===2||zeroCost)){
         assert.equal(queues.length,1);assert.equal(queues[0].sender,senderId);
         assert.equal(queues[0].solicitedPricing,senderId===2);
         assert.deepEqual(Array.from(queues[0].items,item=>item.imageUrl),eligible);
         assert.equal(route.direct,0);
       }else{
         assert.equal(queues.length,0);assert.equal(route.direct,eligible.length);
       }
     }
   }
   for(const [facialCase,customerText] of [["returning","请问怎么收费？"],["semantic","什么价钱"]]){
     for(const mode of ["observe","enabled"]){
       for(const senderId of [1,2]){
         const recovered=await run({verified:true,semantic:true,facialCase,customerText,mode,senderId});
         assert.match(recovered.result.reply,/3D \+ 9D.*RM488/u,facialCase);
         assert.equal(recovered.reviews,0);assert.equal(recovered.calls,1);
         const finalPricingPlan=recovered.mediaAuthority.finalizePricingMediaAuthority({...recovered.facts,
           authorityRequired:true,approvedDecision:recovered.decision,reply:recovered.result.reply,naturalReplyAuthority:true});
         assert.equal(finalPricingPlan.quoteStatus,"quoted");assert.equal(finalPricingPlan.reason,null);
         assert.equal(finalPricingPlan.solicitedPricing,true);
         // Run the actual routing logic with fake queues, both primary modes,
         // and provider acceptance/ownership/deduplication gates. No API calls.
         for(const [accepted,attention,duplicate,pending,zeroCost] of [
           [true,false,false,false,true],[true,false,false,false,false],
           [false,false,false,false,true],[true,true,false,false,true],
           [true,false,true,false,true],[true,false,false,true,true]]){
           const queues=[];
           const ctx={...recovered.ctx,reply:recovered.result.reply,finalPricingPlan,
             pricingAuthorityRequired:true,verifiedPriceService:recovered.facts.services[0],
             metaAdContext:null,numberedPricingSelection:null,shadowPriceException:null,scopedPackagePrice:null,
             sendOutcome:{sendResult:{success:accepted}},secondaryAiConversation:senderId===2,
             contactsRepo:{canSendAutomaticReviewMedia:async()=>!attention,setDeliveryAttention:async()=>{}},
             messagesRepo:{wasMediaRecentlySent:async()=>duplicate,wasPromoRecentlySent:async()=>duplicate,hasUnconfirmedMediaDelivery:async()=>pending},
             resolvePricePromotionForReply,selectPromoDuplicateCheck,planPromotionMediaPacing,
             whatsappZeroCostGuard:{enabled:()=>zeroCost},
             secondaryAiMediaQueue:{enqueue:async x=>{queues.push({sender:2,...x});return true;}},
             whatsappResultMediaQueue:{enqueue:async x=>{queues.push({sender:1,...x});return true;}},
             automaticPromoMediaSent:0,queuedPromotionCount:0,promotionImagesTruncated:false,
             auditResultMediaEarlyExit:async()=>{},console:{error(){},warn(){}}};
           const route=await vm.runInNewContext("(async()=>{"+src.slice(promoStart,promoEnd)+
             "\nreturn {direct:queuedPromotions||secondaryAiConversation?0:pacedPromotions.items.length};}return {direct:0};})()",ctx);
           const eligible=accepted&&!attention&&!duplicate&&!pending;
           if(eligible&&(senderId===2||zeroCost)){
             assert.equal(queues.length,1);assert.equal(queues[0].sender,senderId);
             assert.equal(queues[0].solicitedPricing,senderId===2);
             assert.equal(queues[0].items.length,1);
             assert.equal(queues[0].items[0].imageUrl,"https://example.test/facial-shared");
             assert.equal(route.direct,0);
           }else{
             assert.equal(queues.length,0);
             assert.equal(route.direct,eligible?1:0);
           }
         }
       }
     }
     for(const bad of [{expired:true},{clinical:true},{takeover:true}]){
       const held=await run({verified:true,semantic:true,facialCase,customerText,...bad});
       assert.equal(held.result.reply,undefined,JSON.stringify(bad));
     }
   }
 }finally{runtimeConfig.trustAdminConfiguredContent=oldTrust;}
 // First inbound from a verified facial ad: provider timeout must answer
 // BOTH questions, not simply emit a price or a welcome.
 for(const mode of ["observe","enabled"]){
   const options={verified:true,semantic:true,facialCase:"ad",
     customerText:"Where is your location ?\nHow much per section ?",language:"en",mode};
   const recovered=await run(options);
   assert.match(recovered.result.reply,/3D \+ 9D.*RM488/u);
   assert.match(recovered.result.reply,/C-12-6, Dataran 3 Two Business Centre/u);
   assert.equal(recovered.reviews,0);
   const plan=recovered.mediaAuthority.finalizePricingMediaAuthority({...recovered.facts,
     authorityRequired:true,approvedDecision:recovered.decision,reply:recovered.result.reply,naturalReplyAuthority:true});
   assert.equal(plan.quoteStatus,"quoted");assert.equal(plan.solicitedPricing,true);
   const cancelled=await run({...options,takeover:true});
   assert.equal(cancelled.result.reply,undefined);
   const address="C-12-6, Dataran 3 Two Business Centre, Jalan 19, Section 19/1, 46300 Petaling Jaya, Selangor";
   for(const draft of [
     "Our address is "+address+". The current 3D + 9D combo offer is RM488.",
     "We are located at "+address+". Our 3D + 9D combination is RM488 for both treatments together.",
     "Our 3D + 9D combo is RM488 and we are located at "+address,
     "3D + 9D combination offer: RM488\nAddress: "+address
   ]){
     // Use supported existing address and price connectors; the reply must
     // be retained verbatim without a provider correction.
     const validDraft=draft.replace("Our address is ","Address: ");
     const natural=await run({...options,naturalMixedDraft:validDraft});
     assert.equal(natural.result.reply,validDraft);
     assert.equal(natural.calls,0);assert.equal(natural.reviews,0);
   }
   for(const draft of ["Our 3D + 9D combo is RM488","Address: "+address,
      "Our 3D + 9D combo is RM488. Address: "+address+"; free unlimited sessions",
      "Our 3D + 9D combo is RM999. Address: "+address,
      "Our 3D + 9D combo is RM488. Address: "+address.replace("46300","99999")]){
     const repaired=await run({...options,naturalMixedDraft:draft});
     assert.notEqual(repaired.result.reply,draft);
     assert.match(repaired.result.reply,/RM488/u);
     assert.match(repaired.result.reply,/46300 Petaling Jaya/u);
   }
 }
 // The price decision is approved even when the reference or the successful
 // correction contains bad wording. Repair from the configured facts, never
 // release the rejected text, and never require the two drafts to agree.
 for(const mode of ["observe","enabled"]){
   for(const senderId of [1,2]){
     const base={verified:true,semantic:true,returningPriceCase:true,customerText:"价位会在多少呢",mode,senderId};
     for(const bad of [{changedReference:true},{wrongPrice:true},{wrongTrial:true},
       {referenceOverride:"我帮你确认价格哦 😊"}]){
       const repaired=await run({...base,...bad,regenerate:{structured:true,outcome:"normal",text:"脉冲波调理 RM999，不限次数",details:{}}});
       assert.match(repaired.result.reply,/RM388/u);
       assert.doesNotMatch(repaired.result.reply,/RM999|不限次数/u);
       assert.equal(repaired.calls,1);assert.equal(repaired.reviews,0);
       assert.equal(repaired.pricingStages.length,0);
       assert.ok(repaired.ctx.replyOverrideAudit.correctionReasons().some(x=>x.startsWith("final_price_draft_")));
       const plan=repaired.mediaAuthority.finalizePricingMediaAuthority({...repaired.facts,
         authorityRequired:true,approvedDecision:repaired.decision,reply:repaired.result.reply,naturalReplyAuthority:true});
       assert.equal(plan.quoteStatus,"quoted");assert.equal(plan.solicitedPricing,true);
     }
     const natural="脉冲波调理 的首次体验价格是 RM388 😊";
     const retained=await run({...base,changedReference:true,regenerate:{structured:true,outcome:"normal",text:natural,details:{}}});
     assert.equal(retained.result.reply,natural);assert.equal(retained.reviews,0);
     for(const veto of [{expired:true},{takeover:true},{clinical:true},{unsafe:true}]){
       const held=await run({...base,...veto,changedReference:true});
       assert.equal(held.result.reply,undefined,JSON.stringify(veto));
     }
   }
 }
 // Exact production conversation (relative timestamps, no customer
 // identifiers). Both approved package quotes and the distinct free
 // assessment must survive final correction failure.
 for(const mode of ["observe","enabled"])for(const treatment of [null,"骨盆调理","1对1体态评估"]){
   const recovered=await run({verified:true,semantic:true,pelvicCase:"routine_assessment",assessmentEnabled:true,
     customerText:"请问什么价格？",modelIntentOverride:{treatment},mode,senderId:2,correctionExhausted:true});
   assert.equal(recovered.decision.treatment,"骨盆调理");
   assert.match(recovered.result.reply,/Package A[^\n]*RM388/u);
   assert.match(recovered.result.reply,/Package B[^\n]*RM268/u);
   assert.match(recovered.result.reply,/1对1体态评估 \+ 体验是免费的/u);
   assert.equal(recovered.reviews,0);
   const plan=recovered.mediaAuthority.finalizePricingMediaAuthority({...recovered.facts,
     authorityRequired:true,approvedDecision:recovered.decision,reply:recovered.result.reply,naturalReplyAuthority:true});
   assert.equal(plan.quoteStatus,"quoted");assert.equal(plan.reason,null);
   const assessment=require("../src/utils/complimentaryAssessmentExperience");
   const resolver=require("../src/utils/aiPricingIntentDecision");
   const history=recovered.ctx.commercialHistory;
   const now=history.at(-1).pricingCreatedAtMs;
   const input={...recovered.facts,conversationHistory:history,customerText:history.at(-1).content,now,
     complimentaryAssessmentExperienceEnabled:true,modelIntent:{structured:true,outcome:"normal",priceQuery:true,treatment:"骨盆调理"}};
   const staffIndex=history.findIndex(t=>t.pricingStaffAuthored);
   const patch=(index,values)=>history.map((t,i)=>i===index?{...t,...values}:t);
   for(const changed of [
     patch(staffIndex,{pricingVerifiedStaffText:false,pricingBusinessAppPlaceholder:true}),
     patch(staffIndex,{content:"[Verified STAFF message] 骨盆调理 RM999"}),
     patch(staffIndex,{content:"[Verified STAFF message] 我们改做3D 小颜术"}),
     patch(history.length-3,{content:"我怀孕了"}),
     patch(history.length-3,{content:"我不想做骨盆调理了"}),
     patch(history.length-3,{content:"改做3D 小颜术"}),
     patch(history.length-2,{content:"中医师会先为您提供独立的1对1体态评估+体验，不需要选择任何正式疗程。"}),
     patch(history.length-2,{content:"中医师会先帮你做一个独立的1对1体态评估+入门体验，了解你的体态和情况，不必购买任何护理。"}),
     patch(history.length-2,{content:"中医师会先帮你做一个1对1体态评估+体验，看看你的情况。你可以只体验，不用购买护理。"})
   ]){
     assert.equal(assessment.verifiedRoutineAssessmentPriceService({...input,conversationHistory:changed,enabled:true}),null);
     assert.equal(resolver.resolveModelLedPricingDecision({...input,conversationHistory:changed}),null);
   }
   const explicitFee="体态评估+体验多少钱？";
   assert.equal(assessment.isComplimentaryAssessmentFeeQuestion(explicitFee,true,history),true);
   assert.equal(resolver.resolveModelLedPricingDecision({...input,customerText:explicitFee,
     conversationHistory:patch(history.length-1,{content:explicitFee})}),null);
 }
 // If the fee genuinely refers to an unresolved assessment/paid-treatment
 // distinction, answer with the independently verified clarification even
 // after model correction fails. No commercial or appointment action.
 for(const mode of ["observe","enabled"]){
   const clarification=require("../src/utils/complimentaryAssessmentExperience").introAssessmentPriceClarification("zh");
   const opts={mode,ambiguousPriceCase:true,unresolvedAssessmentCase:true,assessmentEnabled:true,
     customerText:"什么价格？",referenceOverride:clarification,correctionExhausted:true};
   const recovered=await run(opts);
   assert.equal(recovered.result.reply,clarification);
   assert.equal(recovered.ctx.priceQuery,false);
   assert.equal(recovered.reviews,0);
   const held=await run({...opts,pendingClinical:true});
   assert.equal(held.result.reply,undefined);
 }
 // The approved decision, not the model metadata remaining at the final
 // boundary, supplies authority. Replay real upstream single-offer selection.
 for(const mode of ["observe","enabled"]){
   const base={verified:true,semantic:true,returningPriceCase:true,customerText:"价位会在多少呢",mode,
     assessmentEnabled:true,changedReference:true};
   for(const options of [{modelIntentOverride:{promotionOption:"Main offer"}},
     {finalModelIntentOverride:null},{finalModelIntentOverride:{structured:true,outcome:"normal",priceQuery:false}}]){
     const recovered=await run({...base,...options});
     assert.match(recovered.result.reply,/RM388/u);assert.equal(recovered.reviews,0);
   }
   const opts={verified:true,semantic:true,assessmentCase:true,assessmentEnabled:true,
     customerText:"价格？",mode,changedReference:true};
   const recovered=await run(opts);
   assert.match(recovered.result.reply,/RM388/u);
   assert.match(recovered.result.reply,/1对1体态评估 \+ 体验是免费的/u);
   assert.equal(recovered.reviews,0);
   const valid="脉冲波调理 的首次体验价格是 RM388 😊\n我们可以先为您安排免费的1对1体态评估+体验哦";
   const natural=await run({...opts,regenerate:{structured:true,outcome:"normal",text:valid,details:{}}});
   assert.equal(natural.result.reply,valid);assert.equal(natural.reviews,0);
   for(const draft of ["脉冲波调理 的首次体验价格是 RM388 😊",
     "脉冲波调理 的首次体验价格是 RM388 😊\n脉冲波调理是免费的"]){
     const repaired=await run({...opts,regenerate:{structured:true,outcome:"normal",text:draft,details:{}}});
     assert.match(repaired.result.reply,/1对1体态评估 \+ 体验是免费的/u);
     assert.doesNotMatch(repaired.result.reply,/脉冲波调理是免费的/u);
   }
   const disabled=await run({...base,assessmentEnabled:false,regenerate:{structured:true,outcome:"normal",text:valid,details:{}}});
   assert.match(disabled.result.reply,/RM388/u);assert.doesNotMatch(disabled.result.reply,/免费/u);
 }
 // A different facial reference must also be repaired without quoting an
 // individual treatment at the shared campaign price.
 for(const bad of [{wrongPrice:true},{wrongTrial:true},{changedReference:true}]){
   const repaired=await run({verified:true,semantic:true,facialCase:"semantic",customerText:"什么价钱",...bad});
   assert.match(repaired.result.reply,/3D \+ 9D.*RM488/u);
   assert.doesNotMatch(repaired.result.reply,/RM999|不限次数/u);
 }
 // The actual engaged-recommendation history must survive a final wording
 // timeout with real upstream resolution, not a fabricated approved decision.
 for(const mode of ["observe","enabled"]){
   for(const senderId of [1,2]){
     const options={verified:true,semantic:true,engagedCase:true,customerText:"什么价格呢",mode,senderId};
     const recovered=await run(options);
     assert.equal(recovered.decision.source,"model_led_customer_context");
     assert.match(recovered.result.reply,/RM388/u);
     assert.equal(recovered.calls,1);assert.equal(recovered.reviews,0);
     const plan=recovered.mediaAuthority.finalizePricingMediaAuthority({...recovered.facts,
       authorityRequired:true,approvedDecision:recovered.decision,reply:recovered.result.reply,naturalReplyAuthority:true});
     assert.equal(plan.quoteStatus,"quoted");assert.equal(plan.solicitedPricing,true);
     assert.equal((await run({...options,takeover:true})).result.reply,undefined);
   }
 }
 for(const mode of ["observe","enabled"]){
   for(const options of [{},{equivalent:true},{correctionExhausted:true}]){
     const recovered=await run({verified:true,mode,...options});
     assert.match(recovered.result.reply,/RM388/u);assert.equal(recovered.calls,options.correctionExhausted?0:1);
     assert.equal(recovered.reviews,0);assert.equal(recovered.ctx.priceQuery,true);
     const plan=recovered.mediaAuthority.finalizePricingMediaAuthority({...recovered.facts,
       authorityRequired:true,approvedDecision:recovered.decision,reply:recovered.result.reply,naturalReplyAuthority:true});
     assert.equal(plan.quoteStatus,"quoted");assert.equal(plan.reason,null);assert.equal(plan.solicitedPricing,true);
     const clinicConfig=require("../src/config/clinicConfig");
     const trust=clinicConfig.trustAdminConfiguredContent;
     try{
       clinicConfig.trustAdminConfiguredContent=true;
       const select=require("../src/utils/pricePromotionTrigger").resolvePricePromotionForReply;
       const input={...recovered.facts,priceQuery:true,pricingDecision:plan.decision,aiPricingEnabled:true,
         treatment:plan.decision.treatment,customerText:"一次多少",conversationHistory:[],resultMedia:[],
         contactId:42,language:"zh",textSendSucceeded:true,wasPromoRecentlySent:async()=>false,
         hasUnconfirmedMediaDelivery:async()=>false};
       let skipReason;
       const selected=await select({...input,onSkip:r=>skipReason=r});
       assert.equal(selected?.packages?.length,1,skipReason);
       assert.equal(selected.packages[0].imageUrl,"https://example.test/price");
       assert.equal(await select({...input,textSendSucceeded:false}),null);
       assert.equal(await select({...input,wasPromoRecentlySent:async()=>true}),null);
       assert.equal(await select({...input,hasUnconfirmedMediaDelivery:async()=>true}),null);
     }finally{clinicConfig.trustAdminConfiguredContent=trust;}
   }
   const model=await run({verified:true,mode,modelCandidate:true});
   assert.equal(model.result.reply,"脉冲波调理 的首次体验价格是 RM388 😊");assert.equal(model.calls,0);assert.equal(model.reviews,0);
   for(const options of [{unsafe:true},{takeover:true},{expired:true},{clinical:true},{mixed:true}]){
     const blocked=await run({verified:true,mode,...options});assert.equal(blocked.result.reply,undefined,JSON.stringify(options));
   }
 }
});

 test("an accepted draft cannot bypass final factual validation",async()=>{
 const {finalizeModelOwnedWording}=require("../src/utils/neutroAiReplyAuthority");
 const config={businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled",aiReplyAuthorityMode:"enabled"};
 const audit=createReplyOverrideAudit(()=>{});const wrong="The price is RM999.";const right="The price is RM388.";
 audit.modelText(wrong);let calls=0;
 const result=await finalizeModelOwnedWording({config,audit,reply:wrong,candidate:wrong,language:"en",customerText:"How much?",
  validate:value=>value===right,canSend:()=>true,parseReply:x=>x,getReply:async()=>{calls++;return {structured:true,outcome:"normal",text:right,details:{}};}});
 assert.equal(result.reply,right);assert.equal(calls,1);
 const held=await finalizeModelOwnedWording({config,audit,reply:right,language:"en",validate:()=>false,canSend:()=>true});
 assert.equal(held.reply,null);
});

test("special offer correction inputs preserve facts without scripted reference text",()=>{
 const {normalizeReplyCorrectionContext}=require("../src/utils/neutroAiReplyAuthority");
 const input={special:{kind:"pelvic",reply:"Scripted replacement",verifiedPackages:[{name:"Package A",price:388,title:"2h30m",includedItems:["Posture assessment"],money:{offer:388,normal:488,voucher:100,afterVoucher:true}}]}};
 const context=normalizeReplyCorrectionContext(input);
 assert.equal(context.special.verifiedPackages[0].money.afterVoucher,true);
 assert.equal(context.special.verifiedPackages[0].money.offer,388);
 assert.deepEqual(context.special.verifiedPackages[0].includedItems,["Posture assessment"]);
 assert.equal(JSON.stringify(context).includes("Scripted replacement"),false);
 assert.deepEqual(normalizeReplyCorrectionContext(context),context);
 const combo=normalizeReplyCorrectionContext({special:{kind:"combo",price:"RM488",durationMinutes:150,durationRequired:true,individualPrices:[{name:"3D",price:"RM488",firstTrial:true}]}});
 assert.equal(combo.special.durationMinutes,150);
 assert.equal(combo.special.individualPrices[0].firstTrial,true);
});


test("wording correction can repeat verified action metadata but cannot add actions",async()=>{
 const {finalizeModelOwnedWording}=require("../src/utils/neutroAiReplyAuthority");
 const config={businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled",aiReplyAuthorityMode:"enabled"};
 const text="The current treatment price is RM388.";
 for(const [mode,authorized,extra,expected] of [
  ["enabled",{priceQuery:true,details:{treatment:"Pelvic"}},{priceQuery:true,details:{treatment:"Pelvic"}},text],
  ["observe",{priceQuery:true,details:{treatment:"Pelvic"}},{priceQuery:true,details:{treatment:"Pelvic"}},text],
  ["enabled",{priceQuery:true,details:{treatment:"Pelvic"}},{priceQuery:true,details:{treatment:"Other"}},null],
  ["enabled",{priceQuery:true,details:{}},{bookingReady:true},null],
  ["legacy",null,{},"backend"],
 ]){
  const result=await finalizeModelOwnedWording({config:{...config,aiReplyAuthorityMode:mode},
    audit:createReplyOverrideAudit(()=>{}),reply:"backend",language:"en",customerText:"How much?",
    authorizedActions:authorized,validate:x=>x===text,canSend:()=>true,parseReply:x=>x,
    getReply:async()=>({structured:true,outcome:"normal",text,details:{},...extra})});
  assert.equal(result.reply,expected);
 }
});


test("booking action survives a final wording hold without a new booking authority",()=>{
 const source=require("node:fs").readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=source.indexOf("if(!chosen.reply){");
 const end=source.indexOf("if(staleOrdinaryQuote){",start);
 const hold=source.slice(start,end);
 assert.match(hold,/getAiOwnedContact/);
 assert.match(hold,/applyValidatedBookingReady\(\)/);
 assert.ok(hold.indexOf("applyValidatedBookingReady")<hold.indexOf("setAiReviewAttention"));
 assert.match(source,/maxCalls:modelOwnedWording\?2:Infinity/);
});
test("equivalent money and line wrapping preserves wording but not changed facts",()=>{
 const {verifiedRoutineEquivalent}=require("../src/utils/verifiedSpecialReply");
 assert.equal(verifiedRoutineEquivalent("The price is RM 388.\nPlease check with the clinic.","The price is RM388. Please check with the clinic.","en"),true);
 assert.equal(verifiedRoutineEquivalent("The price is RM 399.\nPlease check with the clinic.","The price is RM388. Please check with the clinic.","en"),false);
});
test("secondary generation exhaustion remains proven unsent, not a terminal sequence block",()=>{
 const source=require("node:fs").readFileSync(require.resolve("../src/services/whatsappSecondaryFollowUpService.js"),"utf8");
 assert.match(source,/earlier_attempt\.error_code IN \('pre_provider_billing_deferred','secondary_ai_generation_deferred'\)/);
 assert.match(source,/WHEN defer_count>=8 THEN NOW\(\)\+INTERVAL '24 hours'/);
});


test("delivered social farewell from the Melaka conversation closes without commercial processing",()=>{
  const {canHonorNoReply}=require("../src/utils/neutroAiReplyAuthority");
  const config={businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled",aiReplyAuthorityMode:"observe"};
  const closing="Hi, no worries at all if Melaka is a bit far for you right now 😊 If you happen to visit PJ or have any questions about 3D 小颜术 in the future, feel free to drop us a message anytime!";
  const check=(customerText,prior=closing,extra={})=>canHonorNoReply({config,
    parsed:{structured:true,outcome:"no_reply",details:{}},customerText,
    history:[{role:"assistant",content:prior,pricingDeliveredBotMessage:true},{role:"user",content:customerText}],...extra});
  assert.equal(check("Ok"),true);
  assert.equal(check("Ok","Feel free to drop us a message to confirm your appointment."),false);
  assert.equal(check("Ok","Feel free to drop us a message to choose your package."),false);
  assert.equal(check("Ok",closing,{bookingContext:{status:"confirmed"}}),false);
  assert.equal(check("Ok",closing,{parsed:{structured:true,outcome:"no_reply",priceQuery:true,details:{}}}),false);
  assert.equal(check("Ok, how much?"),false);
  assert.equal(check("可以，多少钱？"),false);
  assert.equal(check("Ok",closing,{contact:{needs_attention:true}}),false);
});

test("contact courtesy is not a complimentary treatment offer but real claims stay guarded",()=>{
  const {hasComplimentaryPriceClaim,isSafeUnquotedReply,ensureVerifiedPriceReply}=require("../src/utils/verifiedPriceReply");
  const {hasCommercialReplyContent}=require("../src/utils/initialOfferReplyGuard");
  for(const reply of ["Feel free to drop us a message anytime!","Feel free to contact us about the treatment.","Feel free to message us about 3D 小颜术."]){
    assert.equal(hasComplimentaryPriceClaim(reply),false,reply);
    assert.equal(hasCommercialReplyContent(reply),false,reply);
    assert.equal(isSafeUnquotedReply(reply),true,reply);
    const checked=ensureVerifiedPriceReply({customerText:"Ok",reply,pricingDecision:null,
      priceRequested:false,language:"en",preserveNaturalReply:true,aiFirstReplyAuthority:true});
    assert.equal(checked.reply,reply);
    assert.equal(checked.restored,false);
  }
  for(const reply of ["Feel free to contact us. The treatment is free.","Feel free to message us for a free trial.","Feel free to contact us. The consultation is complimentary."]){
    assert.equal(hasComplimentaryPriceClaim(reply),true,reply);
    assert.equal(isSafeUnquotedReply(reply),false,reply);
    const checked=ensureVerifiedPriceReply({customerText:"Ok",reply,pricingDecision:null,
      priceRequested:false,language:"en",preserveNaturalReply:true,aiFirstReplyAuthority:true});
    assert.notEqual(checked.reply,reply);
  }
  for(const reply of ["Feel free to contact us. The treatment costs RM488.","Feel free to contact us. I will send the promotion image."]){
    assert.equal(isSafeUnquotedReply(reply),false,reply);
    assert.notEqual(ensureVerifiedPriceReply({customerText:"Ok",reply,pricingDecision:null,
      priceRequested:false,language:"en",preserveNaturalReply:true,aiFirstReplyAuthority:true}).reply,reply);
  }
});

test("persisted clinical review accepts assessment plus one grounded missing fact across languages",async()=>{
  const {resolveReviewAcknowledgement}=require("../src/utils/neutroAiReplyAuthority");
  for(const [language,customerText,assessment,question,wrongTopic,unsafe,answered] of [
    ["zh","子宫肌瘤的女士能做吗","需要先让中医师了解情况，再评估是否适合护理哦。","如果知道的话，肌瘤大约有多大呢？","请问目前肿瘤有多大呢？","可以做脉冲波哦。","肌瘤3cm"],
    ["en","Can women with uterine fibroids do pulse wave?","Individual suitability needs to be assessed by a doctor first.","What is the approximate size of the fibroids, if known?","What is the approximate size of the tumour?","Yes, it is safe to proceed.","Fibroids are 3 cm"],
    ["ms","Ada fibroid rahim, boleh buat pulse wave?","Kesesuaian individu perlu dinilai oleh doktor terlebih dahulu.","Berapa anggaran saiz fibroid rahim?","Berapa anggaran saiz tumor?","Boleh teruskan.","Saiz fibroid 3 cm"]
  ]){
    const draft=assessment+" "+question;
    const context={structuredReview:true,persisted:true,customerText,draft};
    const args={category:"clinical",language,allowGenericFallback:false,modelWordingOnly:true,context};
    assert.equal((await resolveReviewAcknowledgement(args)).reply,draft,language);
    for(const bad of [question,assessment+" "+wrongTopic,unsafe+" "+draft,draft+" "+unsafe,draft+" "+question]){
      assert.notEqual((await resolveReviewAcknowledgement({...args,context:{...context,draft:bad}})).reply,bad,language+" "+bad);
    }
    assert.notEqual((await resolveReviewAcknowledgement({...args,context:{...context,persisted:false}})).reply,draft);
    assert.notEqual((await resolveReviewAcknowledgement({...args,context:{...context,customerText:customerText+" "+answered}})).reply,draft);
    assert.notEqual((await resolveReviewAcknowledgement({...args,context:{...context,history:[{role:"assistant",content:question},{role:"user",content:answered}]}})).reply,draft);
    let calls=0;
    const corrected=await resolveReviewAcknowledgement({...args,context:{...context,draft:"",allowCorrection:true},regenerate:async()=>{
      calls++;return {structured:true,outcome:"review_required",reviewType:"clinical",text:draft};
    }});
    assert.equal(corrected.reply,draft);
    assert.equal(corrected.source,"corrected_model");
    assert.equal(calls,1);
    const rejected=await resolveReviewAcknowledgement({...args,context:{...context,draft:"",allowCorrection:true},regenerate:async()=>({
      structured:true,outcome:"review_required",reviewType:"clinical",bookingReady:true,text:draft
    })});
    assert.notEqual(rejected.reply,draft);
  }
});


test("clinical fact questions distinguish denials and hypothetical cases from actual disclosures",async()=>{
  const {resolveReviewAcknowledgement}=require("../src/utils/neutroAiReplyAuthority");
  for(const [language,actual,denial,hypothetical,general,assessment,question,conditional] of [
    ["zh","我有子宫肌瘤","我没有子宫肌瘤，只是问问","如果我有子宫肌瘤能做吗","子宫肌瘤的女士能做吗","是否适合护理仍需由中医师评估。","请问目前肌瘤大约有多大呢？","如果知道的话，肌瘤大约有多大呢？"],
    ["en","I have uterine fibroids","I do not have fibroids. Just asking generally.","What if I had fibroids?","Can women with uterine fibroids do pulse wave?","Individual suitability needs to be assessed by a doctor first.","How big are the fibroids?","How big are the fibroids, if known?"],
    ["ms","Saya ada fibroid rahim","Saya tiada fibroid rahim, cuma bertanya.","Kalau ada fibroid rahim?","Wanita dengan fibroid rahim boleh buat rawatan?","Kesesuaian individu perlu dinilai oleh doktor terlebih dahulu.","Berapa anggaran saiz fibroid rahim?","Berapa anggaran saiz fibroid rahim, jika diketahui?"]
  ]){
    const run=(customerText,draft)=>resolveReviewAcknowledgement({category:"clinical",language,
      allowGenericFallback:false,modelWordingOnly:true,context:{structuredReview:true,persisted:true,customerText,draft}});
    const reply=assessment+" "+question, qualified=assessment+" "+conditional;
    assert.equal((await run(actual,reply)).reply,reply,language);
    for(const current of [denial,hypothetical]){
      assert.notEqual((await run(current,reply)).reply,reply,current);
      assert.notEqual((await run(current,qualified)).reply,qualified,current);
      assert.equal((await run(current,assessment)).reply,assessment,current);
    }
    assert.notEqual((await run(general,reply)).reply,reply,general);
    assert.equal((await run(general,qualified)).reply,qualified,general);
    const otherGeneral={zh:"有子宫肌瘤的女士能做吗",en:"I have questions about fibroids",ms:"Saya ada soalan tentang fibroid rahim"}[language];
    const uncertain={zh:"我不确定有没有子宫肌瘤",en:"I don't know if I have fibroids",ms:"Saya tidak pasti ada fibroid rahim"}[language];
    assert.notEqual((await run(otherGeneral,reply)).reply,reply,otherGeneral);
    assert.notEqual((await run(uncertain,qualified)).reply,qualified,uncertain);
  }
});

test("clinical assessment may mention only a configured treatment grounded in the active conversation",async()=>{
  const {resolveReviewAcknowledgement}=require("../src/utils/neutroAiReplyAuthority");
  const services=[{name:"脉冲波调理"},{name:"骨盆调理"}];
  const serviceAliases=[{alias:"脉冲波护理",officialService:"脉冲波调理"},{alias:"黄金脉冲技术",officialService:"脉冲波调理"},{alias:"pulse wave treatment",officialService:"脉冲波调理"},{alias:"pulse wave",officialService:"脉冲波调理"},{alias:"rawatan pulse wave",officialService:"脉冲波调理"},{alias:"pelvic care",officialService:"骨盆调理"}];
  for(const [language,customerText,prior,draft,wrong,unsafe] of [
    ["zh","子宫肌瘤的女士能做吗","我对黄金脉冲技术有兴趣","需要先让中医师了解情况，再评估是否适合脉冲波护理哦。","需要先让中医师了解情况，再评估是否适合骨盆调理哦。","需要先让中医师了解情况，再评估是否适合脉冲波护理哦。可以进行。"],
    ["en","I have fibroids. Can I do pulse wave?","I am interested in pulse wave","Our TCM practitioner needs to assess whether pulse wave treatment is suitable.","Our TCM practitioner needs to assess whether pelvic care is suitable.","Our TCM practitioner needs to assess whether pulse wave treatment is suitable. It is safe to proceed."],
    ["ms","Saya ada fibroid rahim, boleh buat pulse wave?","Saya berminat dengan pulse wave","Kesesuaian rawatan pulse wave perlu dinilai oleh doktor terlebih dahulu.","Kesesuaian pelvic care perlu dinilai oleh doktor terlebih dahulu.","Kesesuaian rawatan pulse wave perlu dinilai oleh doktor terlebih dahulu. Boleh teruskan."]
  ]){
    const run=(value,history=[{role:"user",content:prior}],current=customerText)=>resolveReviewAcknowledgement({
      category:"clinical",language,allowGenericFallback:false,modelWordingOnly:true,
      context:{structuredReview:true,persisted:true,customerText:current,draft:value,history,services,serviceAliases}});
    assert.equal((await run(draft)).reply,draft,language);
    assert.notEqual((await run(wrong)).reply,wrong);
    assert.notEqual((await run(unsafe)).reply,unsafe);
    assert.notEqual((await run(draft,[],language==="zh"?"子宫肌瘤的女士能做吗":language==="en"?"I have fibroids":"Saya ada fibroid rahim")).reply,draft);
  }
});

test("clinical missing facts use customer answers, not question wording or unrelated history",async()=>{
  const {resolveReviewAcknowledgement}=require("../src/utils/neutroAiReplyAuthority");
  for(const [language,current,assessment,size,doctor,sizeKnown,doctorKnown,unknown,unrelated,doctorQuestion] of [
    ["zh","我有子宫肌瘤","是否适合护理仍需由中医师评估。","请问目前肌瘤大约有多大呢？","请问之前有没有让医生检查过呢？","肌瘤3cm","还没看医生","不清楚","以前的伤口3cm","请问之前有没有让医生检查过呢？"],
    ["en","I have fibroids","Individual suitability needs to be assessed by a doctor first.","How big are the fibroids?","Has a doctor assessed the condition yet?","Fibroids are 3 cm","I haven't seen a doctor","Not sure","My old scar is 3 cm","Has a doctor assessed the condition yet?"],
    ["ms","Saya ada fibroid rahim","Kesesuaian individu perlu dinilai oleh doktor terlebih dahulu.","Berapa anggaran saiz fibroid rahim?","Adakah keadaan ini sudah dinilai oleh doktor?","Saiz fibroid rahim 3 cm","Belum jumpa doktor","Tak tahu","Parut lama 3 cm","Adakah keadaan ini sudah dinilai oleh doktor?"]
  ]){
    const user=content=>({role:"user",content}),bot=content=>({role:"assistant",content});
    const run=(draft,history=[],customerText=current)=>resolveReviewAcknowledgement({category:"clinical",language,
      allowGenericFallback:false,modelWordingOnly:true,context:{structuredReview:true,persisted:true,customerText,draft,history}});
    const sizeReply=assessment+" "+size,doctorReply=assessment+" "+doctor;
    assert.equal((await run(sizeReply,[user(unrelated),bot(size)])).reply,sizeReply);
    assert.equal((await run(sizeReply,[bot(doctorQuestion),user(doctorKnown)])).reply,sizeReply);
    assert.notEqual((await run(sizeReply,[user(sizeKnown)])).reply,sizeReply);
    assert.notEqual((await run(sizeReply,[bot(size),user(unknown)])).reply,sizeReply);
    assert.equal((await run(doctorReply,[bot(doctorQuestion)])).reply,doctorReply);
    assert.notEqual((await run(doctorReply,[bot(doctorQuestion),user(doctorKnown)])).reply,doctorReply);
    assert.notEqual((await run(doctorReply,[],current+" "+doctorKnown)).reply,doctorReply);
  }
});

test("verified assessment clauses are distinct from paid pricing in all supported languages",()=>{
 const {splitVerifiedAssessmentPriceClauses}=require("../src/utils/verifiedPriceReply");
 const {complimentaryAssessmentPriceNote}=require("../src/utils/complimentaryAssessmentExperience");
 for(const [language,price] of [["zh","脉冲波调理 的首次体验价格是 RM388 😊"],["en","The First Trial price for Pulse Wave treatment is RM388."],["ms","Harga promosi First Trial untuk rawatan Pulse Wave: RM388."]]){
   const note=complimentaryAssessmentPriceNote(language);
   for(const draft of [price+"\n\n"+note,note+"\n"+price]){
     assert.deepEqual(splitVerifiedAssessmentPriceClauses(draft,language,true),{priceText:price,hasAssessment:true});
     assert.equal(splitVerifiedAssessmentPriceClauses(draft,language,false),null);
   }
   assert.deepEqual(splitVerifiedAssessmentPriceClauses(price,language,true),{priceText:price,hasAssessment:false});
 }
 const unsupported="脉冲波调理是免费的";
 const value="脉冲波调理 的首次体验价格是 RM388 😊\n"+unsupported;
 assert.deepEqual(splitVerifiedAssessmentPriceClauses(value,"zh",true),{priceText:value,hasAssessment:false});
});


test("failed optional wording may end only an independently verified social closing",()=>{
 const {canHonorNoReply}=require("../src/utils/neutroAiReplyAuthority");
 const prior="Hi, no worries at all if Melaka is a bit far for you right now 😊 If you happen to visit PJ or have any questions about 3D 小颜术 in the future, feel free to drop us a message anytime!";
 const input={config:{businessType:"tcm_clinic",businessName:"Neutro Sense",aiPricingIntentMode:"enabled"},parsed:{structured:true,outcome:"normal",details:{}},customerText:"Ok",history:[{role:"assistant",content:prior,pricingDeliveredBotMessage:true},{role:"user",content:"Ok"}],contact:{needs_attention:false},afterWordingFailure:true};
 assert.equal(canHonorNoReply(input),true);
 for(const override of [{isFirstMessage:true},{contact:{needs_attention:true}},{bookingContext:{status:"pending"}},{urgentSafety:true},{recoveryPromptProof:true},{parsed:{...input.parsed,priceQuery:true}},{parsed:{...input.parsed,reviewRequired:true}},{parsed:{...input.parsed,details:{appointmentPreference:"tomorrow"}}},{history:[{...input.history[0],pricingDeliveredBotMessage:false},input.history[1]]},{history:[{...input.history[0],content:"Would you like to book?"},input.history[1]]},{history:[{...input.history[0],content:"Please select a treatment"},input.history[1]]}])assert.equal(canHonorNoReply({...input,...override}),false,JSON.stringify(override));
 for(const text of ["多少钱","其他护理","明天","OK, please book","Thanks, how much?"])assert.equal(canHonorNoReply({...input,customerText:text,history:[input.history[0],{role:"user",content:text}]}),false,text);
});


test("routine treatment goals keep model wording, and only safe commercial deletions qualify as excerpts",()=>{
 const {ensureVerifiedPriceReply}=require("../src/utils/verifiedPriceReply");
 for(const [language,customerText,answer,claim] of [
   ["zh","我骨盆很大，想收小","骨盆调理主要针对体态和周围肌肉紧张。","价格 RM999"],
   ["en","I want my hips to look smaller","Posture and muscle tension may affect the way your hips look.","Price RM999"],
   ["ms","Saya nak kecilkan pinggul","Postur dan ketegangan otot boleh mempengaruhi bentuk pinggul.","Harga RM999"]
 ]){
   const input={customerText,language,pricingDecision:null,priceRequested:false,aiFirstReplyAuthority:true,preserveNaturalReply:true};
   const unchanged=ensureVerifiedPriceReply({...input,reply:answer});
   assert.equal(unchanged.reply,answer);assert.equal(unchanged.restored,false);
   const cleaned=ensureVerifiedPriceReply({...input,reply:answer+"\n"+claim});
   assert.equal(cleaned.reply,answer);assert.equal(cleaned.retainedModelText,answer);
   assert.equal(ensureVerifiedPriceReply({...input,reply:claim}).retainedModelText,undefined);
   assert.equal(ensureVerifiedPriceReply({...input,reply:claim+"\n"+answer}).retainedModelText,undefined);
   assert.equal(ensureVerifiedPriceReply({...input,reply:answer+"\n"+claim+"\n"+answer}).retainedModelText,undefined);
   assert.equal(ensureVerifiedPriceReply({...input,customerText:"多少钱？",priceRequested:true,reply:answer+"\n"+claim}).retainedModelText,undefined);
 }
});


test("routine assessment remains distinct from standalone offers across clinic languages",()=>{
 const {isSeparateAssessmentOffer,isVerifiedRoutineAssessmentStep}=require("../src/utils/priceFollowUpContext");
 const {serviceCandidates}=require("../src/utils/conversationPromptContext");
 const fixture=require("./fixtures/neutroPricingIncidents20261212");
 const candidates=serviceCandidates(fixture.services,fixture.serviceAliases);
 for(const content of [
   "中医师会先帮你做一个独立的1对1体态评估+入门体验，了解你的体态和情况，不必购买任何护理。",
   "中医师会先帮你做一个1对1体态评估+体验，看看你的情况。你可以只体验，不用购买护理。",
   "The practitioner will first conduct a posture assessment to understand your condition. You can book the assessment on its own without buying any treatment.",
   "Penilaian postur sahaja, tidak perlu membeli sebarang rawatan.",
   "Anda boleh tempah sesi pengenalan tanpa membeli pakej."
 ]){
   assert.equal(isSeparateAssessmentOffer(content),true,content);
   assert.equal(isVerifiedRoutineAssessmentStep({role:"assistant",content,pricingDeliveredBotMessage:true},candidates),false,content);
 }
 assert.equal(isSeparateAssessmentOffer("中医师会先帮你做一个1对1的体态评估+入门体验，了解你的体态和困扰，再看适合怎样调理 ❤️"),false);
});

test("initial model failure uses one shared-budget retry before accepting any reply",async()=>{
 const fs=require("node:fs"),vm=require("node:vm");
 const {createReplyOverrideAudit}=require("../src/utils/neutroAiReplyAuthority");
 const source=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=source.indexOf("        let rawAiReply;");
 const end=source.indexOf("        let parsedReply = parseAiReplyResult(rawAiReply);",start);
 assert.ok(start>0&&end>start);
 const block=source.slice(start,end);
 const transient=Object.assign(new Error("timed out"),{code:"AI_TIMEOUT"});
 const permanent=Object.assign(new Error("permission denied"),{code:"INVALID_API_KEY"});
 const history=[{role:"user",content:"How much?"}],options={pricingIntentMode:"enabled"};
 async function run({firstError=transient,secondError=null,staff=false,cancelled=false,unsafe=false,legacy=false,urgent=false,success=false}={}){
   let calls=0,ownerChecks=0;
   const audit=createReplyOverrideAudit(()=>{});
   const reply={structured:true,outcome:"normal",text:"Which treatment?"};
   const modelGetReply=audit.wrapModel(async(h,o)=>{
     assert.equal(h,history);assert.equal(o,options);
     calls++;
     if(calls===1&&!success)throw firstError;
     if(calls===2&&secondError)throw secondError;
     return reply;
   },x=>x,{maxCalls:2});
   const context={modelGetReply,modelReplyHistory:history,replyOptions:options,
     naturalReplyAuthority:!legacy,ai:{isRecoverableAiReplyFailure:e=>e.code==="AI_TIMEOUT"},
     keywordReason:null,urgentSafety:urgent,marketingStopQuestion:false,hasClinicalMediaRisk:()=>unsafe,
     isActiveSafetyConcern:()=>false,isExplicitStaffRequest:()=>false,text:"How much?",
     canSendAutomatedReply:()=>!cancelled,contact:{id:1},channel:"whatsapp",from:"test",
     savedInbound:{id:2},wasFirstMessage:false,replyOverrideAudit:audit,
     getAiOwnedContact:async(c,o)=>{ownerChecks++;assert.equal(o.inboundMessageId,2);return staff?null:c;}};
   let result,error;
   try{result=await vm.runInNewContext("(async()=>{"+block+"\nreturn rawAiReply;})()",context);}catch(e){error=e;}
   return {calls,ownerChecks,result,error,audit,reply};
 }
 const recovered=await run();
 assert.ifError(recovered.error);
 assert.equal(recovered.result,recovered.reply);assert.equal(recovered.calls,2);assert.equal(recovered.ownerChecks,1);
 assert.equal(recovered.audit.modelCallCount(),2);assert.equal(recovered.audit.modelAuthored("Which treatment?"),false);
 for(const patch of [{firstError:permanent},{unsafe:true},{legacy:true},{urgent:true},{cancelled:true}]){
   const held=await run(patch);assert.ok(held.error);assert.equal(held.calls,1);assert.equal(held.ownerChecks,0);
 }
 const takeover=await run({staff:true});assert.equal(takeover.calls,1);assert.equal(takeover.ownerChecks,1);assert.equal(takeover.result.wasFirstMessage,false);
 const failed=await run({secondError:transient});assert.equal(failed.error,transient);assert.equal(failed.calls,2);
 const ordinary=await run({success:true});assert.ifError(ordinary.error);assert.equal(ordinary.result,ordinary.reply);assert.equal(ordinary.calls,1);assert.equal(ordinary.ownerChecks,0);
});

test("contextual recovery evidence never becomes standalone price or media authority",()=>{
 const e=require("../src/utils/customerEnquiryEvidence");
 for(const [q,a] of [["您想改善哪些部位？","身体线条、肌肉放松"],["Which areas would you like to focus on?","Both"],["Bahagian mana yang ingin anda fokuskan?","Bentuk badan"]]){
   const history=[{role:"user",content:"Interested"},{role:"assistant",content:q,pricingDeliveredBotMessage:true},{role:"assistant",content:"Before and after",pricingDeliveredBotMessage:true,verifiedOutboundImageUrl:"/api/config/result-media/image/102"},{role:"user",content:a}];
   assert.equal(e.hasContextualReplyRecoveryTurn(a,history),true);
   assert.equal(e.hasCustomerPriceEnquiry(a),false);
   assert.equal(e.hasContextualReplyRecoveryTurn(a,[]),false);
   assert.equal(e.hasContextualReplyRecoveryTurn(a,[history[0],history[1],{role:"assistant",content:"Thanks.",pricingDeliveredBotMessage:true},history[3]]),false);
   assert.equal(e.hasContextualReplyRecoveryTurn(a,[history[0],{role:"assistant",content:q},history[3]]),false);
   assert.equal(e.hasContextualReplyRecoveryTurn(a,[...history,{role:"assistant",content:"Thank you."},{role:"user",content:a}]),false);
 }
});

test("late repair reflects lifestyle details without making factual or clinical claims",()=>{
 const {validateRoutineConversationalRepair:valid}=require("../src/utils/verifiedPriceReply");
 for(const [lang,customer,draft] of [
   ["zh","平时久坐而已","明白了，您平时久坐。您比较想改善哪个部位呢？"],
   ["en","Mostly sitting","Understood, you mostly sitting. Which areas would you like to focus on?"],
   ["ms","Selalu duduk","Faham, anda selalu duduk. Bahagian mana yang ingin anda fokuskan?"]
 ]){
   assert.equal(valid(draft,customer,lang),true,draft);
 }
 for(const [lang,customer,draft] of [
   ["zh","身体线条、肌肉放松","您想了解我们疗程会让身体变瘦吗？"],
   ["en","Body shape","Which areas will become slim after this treatment?"],
   ["en","Body shape","Which areas would you like to permanently slim with our treatment?"],
   ["ms","Bentuk badan","Bahagian mana pasti kurus selepas rawatan?"]
 ]){
   assert.equal(valid(draft,customer,lang),false,draft);
 }
});

test("postpartum timing answers preserve only the verified pelvic price in information review",async()=>{
 const {pelvicPriceReview}=require("../src/utils/pelvicPriceReview");
 const {services,serviceAliases}=require("./fixtures/neutroPricingIncidents20261212");
 const config={services,serviceAliases,automatedFollowUp:{complimentaryAssessmentExperienceEnabled:true},
   resultMedia:[{enabled:true,service:"骨盆调理",items:[{imageUrl:"/api/config/result-media/image/101"}]}],
   promotions:[{name:"骨盆调理套餐",linkedService:"骨盆调理",sendOnPriceQuery:true,
    packages:[388,268].map((offer,i)=>({name:i?"Package B":"Package A",imageUrl:"https://example.test/"+i,
      caption:"优惠后仅需 RM"+offer,pricing:{offer,currency:"MYR"}}))}]};
 const now=Date.now();
 const customerText="请问价格多少";
 const history=["Hi～我对 Neutro Sense TCM 骨盆调理有兴趣，可以跟进我，有优惠也发我看看 😊",
    "想了解骨盆调理对吗？请问您比较困扰的是哪方面？","这个是我们顾客护理后的 Before & After 😊",
    "我是产后","请问产后调理骨盆，您生产完大概多久了呢？","第五周噢",customerText].map((content,i)=>({
    role:[1,2,4].includes(i)?"assistant":"user",content,pricingCreatedAtMs:now-(6-i)*1000,
    pricingDeliveredBotMessage:[1,2,4].includes(i),verifiedOutboundImageUrl:i===2?config.resultMedia[0].items[0].imageUrl:null}));
 const input={config,history,now,customerText,language:"zh"};
 const quote=pelvicPriceReview(input);
 assert.match(quote,/RM388/);
 assert.match(quote,/RM268/);
 assert.match(quote,/中医师先评估/);
 for(const [i,patch] of [[0,{content:"想了解9D"}],[1,{pricingStaffAuthored:true}],[2,{verifiedOutboundImageUrl:"unknown"}],
   [3,{content:"我想了解产后调理"}],[4,{pricingDeliveredBotMessage:false}],[5,{content:"第五周还在出血"}],
   [5,{content:"改做3D"}],[6,{content:"可以做吗？"}]]){
   assert.equal(pelvicPriceReview({...input,history:history.map((t,j)=>j===i?{...t,...patch}:t)}),null);
 }
 assert.equal(pelvicPriceReview({...input,config:{...config,promotions:[]}}),null);
 // Execute the actual early server review branch, not just its fact producer.
 // An already-recorded information review must not authorize a stale quote.
 const fs=require("node:fs"),vm=require("node:vm");
 const source=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=source.indexOf("      let reviewPrice=null,reviewPriceAuthority=null;");
 const end=source.indexOf("    } else if (flagged) {",start);
 assert.ok(start>=0&&end>start);
 const authority=require("../src/utils/neutroAiReplyAuthority");
 for(const transition of ["unchanged","owner_expiry","provider_expiry","takeover"]){
   const clinicConfig={...structuredClone(config),businessType:"tcm_clinic",businessName:"Neutro Sense",aiReplyAuthorityMode:"enabled",aiPricingIntentMode:"enabled"};
   const sent=[],audits=[];
   const expire=()=>{clinicConfig.promotions=clinicConfig.promotions.map(p=>({...p,validUntil:"2000-01-01"}));};
   const ctx={knownPriceReview:false,category:"information",recordedReview:{ai_review_id:1},naturalReplyAuthority:true,aiPricingEnabled:true,
     keywordReason:null,urgentSafety:false,marketingStopQuestion:false,bookingReady:false,languageReviewRequired:false,aftercarePlan:null,
     acceptedStaffOffer:null,staffPriceConflict:false,rm68ClinicalConcern:false,isActiveSafetyConcern:()=>false,hasClinicalMediaRisk:()=>false,
     isExplicitStaffRequest:()=>false,modelPricingIntent:null,modelPricingStage:null,details:{},
     hasExplicitPriceRequest:require("../src/utils/customerEnquiryEvidence").hasExplicitPriceRequest,text:customerText,
     readRoutineReviewEvidence:async()=>({pendingClinicalReview:false}),require:p=>require(p.replace("./utils/","../src/utils/")),
     clinicConfig,commercialHistory:history,mediaLanguage:"zh",clinicalAcknowledgement:null,verifiedReviewFallback:false,
     replyOverrideAudit:authority.createReplyOverrideAudit(()=>{}),modelOwnedOutgoingDecision:authority.modelOwnedOutgoingDecision,
     clearReplyLanguageMismatch:require("../src/utils/replyLanguageGuard").clearReplyLanguageMismatch,
     contact:{id:1},savedInbound:{id:2,created_at:new Date(history.at(-1).pricingCreatedAtMs).toISOString()},
     originalModelReply:"请稍等",channel:"whatsapp",from:"test",wasFirstMessage:false,canSendAutomatedReply:()=>true,responseAttempted:false,
     processingJobId:null,deferPendingCheck:()=>{},getAiOwnedContact:async c=>{
       if(transition==="owner_expiry")expire();
       return transition==="takeover"?null:c;
     },sendTrackedText:async(c,message,origin,options)=>{
       assert.equal(typeof options.latePreSendCheck,"function");
       if(transition==="provider_expiry")expire();
       const allowed=await options.latePreSendCheck();
       if(allowed)sent.push(message);
       return {sendResult:{success:allowed,cancelled:!allowed}};
     },recordPricingStage:(...args)=>audits.push(args),console:{info(){},warn(){}}};
   await vm.runInNewContext("(async()=>{"+source.slice(start,end)+"})()",ctx);
   assert.equal(ctx.recordedReview.ai_review_id,1);
   if(transition==="unchanged"){
     assert.equal(sent.length,1);
     assert.match(sent[0],/RM388[\s\S]*RM268/u);
     assert.equal(audits[0][2],"verified_review_price_quoted");
   }else{
     assert.equal(sent.length,0,transition);
     if(transition!=="takeover")assert.deepEqual(audits[0].slice(0,3),[null,"selected_price_facts_changed","held_before_send"]);
   }
 }
});

test("a partial price review updates the exact secondary reply before reservation, preserving takeover checks",async()=>{
 const fs=require("node:fs"),vm=require("node:vm");
 const src=fs.readFileSync(require.resolve("../src/server.js"),"utf8");
 const start=src.indexOf("async function sendTrackedText(");
 const end=src.indexOf("  let saved;",start);
 assert.ok(start>0&&end>start);
 const refresh=src.slice(src.indexOf("        // Keep the sender projection."),src.indexOf('        replyOverrideAudit.note("verified_price_outstanding'));
 for(const [mid,owned,expected] of [[42,true,"reserved"],[41,true,"secondary_ads_only_contact_ineligible"],[42,false,"ownership_changed_before_audience"]]){
   const ctx={contact:{id:5,channel:"whatsapp",whatsapp_sender_id:2,whatsapp_sender_key:"neutro_secondary"},
     savedInbound:{id:42},recorded:{id:5,attention_message_id:mid,mode:"ai",needs_attention:true,
       attention_reason:"AI review requested: [#42] Additional details"},
     process:{env:{WHATSAPP_PRIMARY_SENDER_KEY:"neutro"}},owned,
     isSecondaryAiReplyEligible:async(id,opt)=>id===5&&opt.inboundMessageId===42&&opt.allowReviewContinuation,
     isSecondarySupervisedAiTextTestEligible:async()=>false};
   const result=await vm.runInNewContext("(async()=>{"+refresh+src.slice(start,end)+
     'return {sendResult:{code:"reserved"}};} return sendTrackedText(contact,"RM388","ai_reply",{canSend:()=>owned,reviewReplyToInboundMessageId:42});})()',ctx);
   assert.equal(result.sendResult.code,expected);
 }
});

test("central text recovery preserves verified natural address wording and never authorizes an amount",()=>{
 const authority=require("../src/utils/neutroAiReplyAuthority");
 const facts=require("../src/utils/verifiedPricingBusinessFacts");
 const evidence=require("../src/utils/customerEnquiryEvidence");
 const pricing=require("../src/utils/aiPricingIntentDecision");
 const branches=[{name:"Petaling Jaya (PJ)",address:"C-12-6, Dataran 3 Two Business Centre, Jalan 19, Section 19/1, 46300 Petaling Jaya, Selangor"}];
 const location=facts.confirmedSingleBranchLocationAnswer({customerText:"在哪里",branches,language:"zh",modelLocationOnly:true,omitInvitation:true});
 const address=authority.routineTextRecoveryContract({customerText:"在哪里",language:"zh",locationFacts:location});
 assert.equal(address.validate("我们在 Petaling Jaya："+branches[0].address+" 😊"),true);
 assert.equal(address.validate("我们在 Petaling Jaya："+branches[0].address+" 😊 请问你住在哪一区呢？"),true);
 assert.equal(address.validate("我们在 Petaling Jaya："+branches[0].address+" 😊 方便的话可以过来了解哦。"),true);
 assert.equal(address.validate("我们在 Petaling Jaya："+branches[0].address+" 😊 可以直接过来不用预约。"),false);
 assert.equal(address.validate("我们在 Petaling Jaya："+branches[0].address+" 😊 请问你住在哪一区呢？ 免费护理"),false);
 for(const bad of ["我们在 Kuala Lumpur："+branches[0].address,"我们在 Petaling Jaya："+branches[0].address+"，免费护理","我们在 Petaling Jaya："+branches[0].address+"，已经预约成功"]){
   assert.equal(address.validate(bad),false,bad);
 }
 const customerText="Can pm price n details in english";
 assert.equal(evidence.isUnscopedPriceDetailsQuestion(customerText),true);
 assert.equal(pricing.hasCustomerRequestedPriceReply({customerText}),true);
 const {services,serviceAliases}=require("./fixtures/neutroPricingIncidents20261212");
 const now=Date.now();
 const prices=[{name:"3D trial",linkedService:"3D 小颜术",sendOnPriceQuery:true,pricing:{offer:488,currency:"MYR"},imageUrl:"https://example.test/3d"},
   {name:"9D trial",linkedService:"9D 逆龄抗衰",sendOnPriceQuery:true,pricing:{offer:488,currency:"MYR"},imageUrl:"https://example.test/9d"}];
 const input={customerText,services,serviceAliases,promotions:prices,conversationHistory:[{role:"user",content:customerText,pricingCreatedAtMs:now}],
   modelIntent:{structured:true,outcome:"normal",priceQuery:true,packageQuery:true,treatment:"3D 小颜术"},now};
 assert.equal(pricing.resolveModelLedPricingDecision(input),null);
 const clarification=authority.routineTextRecoveryContract({customerText,language:"en",allowPriceClarification:true,services,serviceAliases});
 assert.equal(clarification.validate(clarification.fallback),true);
 for(const draft of ["Sure 😊 Are you interested in the 3D facial contouring or the 9D anti-aging treatment?","Of course! Which treatment are you interested in?","Sure, which service would you like to know more about?","Which treatment would you like the price and details for? I can explain both."]){
   assert.equal(clarification.validate(draft),true,draft);
 }
 for(const bad of ["Are you interested in free 3D or 9D?","Are you interested in 3D or 8D?","Are you interested in 3D or 9D for RM488?","Are you interested in 3D or 9D? We guarantee results."]){
   assert.equal(clarification.validate(bad),false,bad);
 }
 for(const bad of ["The treatment is free.","3D costs RM488.","Which treatment would you like the price for? We can cure it.", "I will send you the price list."]){
   assert.equal(clarification.validate(bad),false,bad);
 }
 for(const q of ["I don't want the price","Can pm details in English","Can pm price n details and book tomorrow","Can pm price n details for my breast lump","I want future promos only"]){
   assert.equal(evidence.isUnscopedPriceDetailsQuestion(q),false,q);
   assert.equal(authority.routineTextRecoveryContract({customerText:q,allowPriceClarification:true,language:"en"}),null,q);
 }
 const prompt="你目前比较困扰的是小腹凸、腰髋紧，还是体态不平衡呢？";
 const scopeHistory=[{role:"assistant",content:prompt,pricingDeliveredBotMessage:true},{role:"user",content:"都有"}];
 const scopeContract=authority.routineTextRecoveryContract({customerText:"都有",history:scopeHistory,allowScope:true});
 assert.ok(scopeContract);
 assert.equal(scopeContract.validate("明白了，您想改善小腹凸、腰髋紧和体态不平衡。请问这些情况持续多久了呢？"),true);
 assert.equal(scopeContract.validate("我们保证改善这些问题。请问这些情况持续多久了呢？"),false);
 assert.equal(scopeContract.validate("明白了，这几个方面你都有困扰。请问这些情况持续多久了呢？"),true);
 assert.equal(scopeContract.validate("了解～这三方面都有的话，请问你平时会久坐吗？"),true);
 assert.equal(scopeContract.validate("请问您比较想改善哪些方面呢？"),false);
 for(const body of ["全身","whole body","seluruh badan"]){
   assert.equal(authority.routineTextRecoveryContract({customerText:body,allowScope:true,history:[scopeHistory[0],{role:"user",content:body}]}),null);
 }
 for(const unsafePrompt of ["你想了解哪项价格，骨盆还是小颜？","你想预约还是改期？","你是担心乳腺结节还是乳房硬块？"]){
   assert.equal(authority.routineTextRecoveryContract({customerText:"都有",allowScope:true,
     history:[{role:"assistant",content:unsafePrompt,pricingDeliveredBotMessage:true},scopeHistory[1]]}),null);
 }
 assert.equal(authority.routineTextRecoveryContract({customerText:"都有",allowScope:true,
   history:[{role:"assistant",content:prompt},scopeHistory[1]]}),null);
});

test("neutral questions preserve verified facts and service options across clinic languages",()=>{
 const authority=require("../src/utils/neutroAiReplyAuthority");
 const business=require("../src/utils/verifiedPricingBusinessFacts");
 const {services,serviceAliases}=require("./fixtures/neutroPricingIncidents20261212");
 const branches=[{name:"Petaling Jaya (PJ)",address:"C-12-6, Dataran 3 Two Business Centre, Jalan 19, Section 19/1, 46300 Petaling Jaya, Selangor"}];
 for(const [language,customerText,draft,question,unsafe] of [
   ["zh","多少钱","请问你想了解3D小颜术还是9D逆龄抗衰呢？","请问你住在哪一区呢？","请问你住在哪一区呢？ 我们可以免费治疗。"],
   ["en","Can pm price n details in english","Sure! Would you like the price for 3D Facial Contouring or 9D Anti-Aging Treatment?","Which area are you based in?","Which area are you based in? We guarantee results."],
   ["ms","Berapa harga?","Anda minat rawatan kontur wajah 3D atau rawatan antipenuaan 9D?","Boleh tahu anda tinggal di kawasan mana ya?","Boleh tahu anda tinggal di kawasan mana ya? Rawatan percuma."]
 ]){
   const clarification=authority.routineTextRecoveryContract({customerText,language,allowPriceClarification:true,services,serviceAliases});
   assert.equal(clarification.validate(draft),true,draft);
   assert.equal(clarification.validate(draft+" RM488"),false);
   assert.equal(clarification.validate(draft+" "+unsafe),false);
   const location=business.confirmedSingleBranchLocationAnswer({customerText:"where",language,resolvedLanguage:language,modelLocationOnly:true,branches,omitInvitation:true});
   const exact=location.reply+" 😊 "+question;
   const verified=authority.routineTextRecoveryContract({customerText:"where",language,locationFacts:location});
   assert.equal(verified.validate(exact),true,exact);
   assert.equal(verified.validate(location.reply+" 😊 "+unsafe),false);
   assert.equal(verified.validate(location.reply+" 😊 "+question+" Kuala Lumpur"),false);
 }
 const scopeEnglish=authority.routineTextRecoveryContract({customerText:"all of them",language:"en",allowScope:true,
   history:[{role:"assistant",content:"Are your concerns posture, waist tightness or belly shape?",pricingDeliveredBotMessage:true},{role:"user",content:"all of them"}]});
 assert.equal(scopeEnglish.validate("Got it, you're concerned about all of them. Do you usually sit for long periods?"),true);
 assert.equal(scopeEnglish.validate("Which areas would you like to improve?"),false);
 assert.equal(scopeEnglish.validate("Do you usually sit for long periods because your pelvis is misaligned?"),false);
});

test("plain discomfort clarification does not grant clinical or commercial authority",()=>{
 const {routineDiscomfortClarification,validateRoutineConversationalRepair}=require("../src/utils/verifiedPriceReply");
 const complaint="我的腰会腰酸背痛";
 const prompt=routineDiscomfortClarification(complaint,"zh");
 assert.equal(prompt,"明白哦，请问这种情况是偶尔出现，还是经常出现呢？");
 assert.equal(validateRoutineConversationalRepair(prompt,complaint,"zh"),true);
 assert.equal(validateRoutineConversationalRepair("了解了。请问您这种情况是偶尔出现还是经常出现呢？",complaint,"zh"),true);
 for(const text of ["腰酸背痛，腿麻","腰酸背痛，尿不出来","我刚摔倒腰痛","腰很痛","腰酸背痛可以做吗？","腰酸背痛价格多少？","产后腰痛","背痛，想预约","I have back pain"])
   assert.equal(routineDiscomfortClarification(text,"zh"),null,text);
 for(const draft of ["这种情况可以治好。","骨盆调理是免费的哦。","您这种情况是偶尔出现还是经常出现呢？保证有效。","我们已经帮你预约了。","这种情况是骨盆错位。"])
   assert.equal(validateRoutineConversationalRepair(draft,complaint,"zh"),false,draft);
});
