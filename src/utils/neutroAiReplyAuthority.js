"use strict";
const {hasClinicalMediaRisk}=require("./aiReviewPolicy");
const {isDefiniteAppointmentCancellation}=require("./appointmentCancellationSafety");
const {hasExplicitPriceRequest}=require("./customerEnquiryEvidence");
const {detectExplicitLanguagePreference}=require("./chatLanguage");
const {checkKeywordTriggers,isActiveSafetyConcern,isExplicitStaffRequest}=require("./attentionTriggers");
function usesNaturalReplyAuthority(config) {
  return config?.businessType === "tcm_clinic" &&
    /^neutro\s+sense\b/iu.test(String(config.businessName || config.clinicName || "")) &&
    config.aiPricingIntentMode === "enabled";
}
// Keep the existing AI-led action and review policy independent of the
// conversational rewrite rollout. Legacy means the current deployed behavior,
// not disabling verified pricing, appointment or sales state safeguards.
function resolveAiReplyAuthorityMode(config) {
  if (!usesNaturalReplyAuthority(config)) return "legacy";
  return ["observe","enabled"].includes(config.aiReplyAuthorityMode)
    ? config.aiReplyAuthorityMode : "legacy";
}
// Only explicitly classified optional rewrites use this boundary. Never call
// it for factual correction, safety, consent, language or action validation.
const OPTIONAL_CONVERSATIONAL_REWRITES=new Set([
  "unapprovedPriceClarification","improveRepeatedPriceClarification",
  "rejectedModelPricingClarification","optionalComboUpsell",
]);
function suppressConversationalRewrite(config,audit,reason) {
  if(!OPTIONAL_CONVERSATIONAL_REWRITES.has(reason))return false;
  const mode=resolveAiReplyAuthorityMode(config);
  if(mode==="legacy") return false;
  if(mode==="observe") audit?.suppressed?.(reason);
  return true;
}
// The assessment-first price guard is redundant only when the exact same
// turn will pass the independently approved price formatter immediately
// afterward. This is a transfer of factual validation, not a bypass.
function deferAssessmentPricingRewrite({config,audit,pricingAuthorityRequired,
  formatterWillRun,marketingStopQuestion}={}) {
  const mode=resolveAiReplyAuthorityMode(config);
  if(mode==="legacy" || pricingAuthorityRequired!==true ||
      formatterWillRun!==true || marketingStopQuestion ||
      config?.automatedFollowUp?.assessmentFirstPricingEnabled!==true)return false;
  if(mode==="observe")audit?.suppressed?.("assessmentFirstPriceRewriteDeferred");
  return true;
}
// A review-required draft is not normal treatment advice. Permit only bounded
// acknowledgement sentences and a clear review/uncertainty statement. This
// is deliberately fail-closed: arbitrary medical, commercial or appointment
// claims are not accepted merely because the model classified them as review.
function selectReviewDraft(category, language, context={}) {
  if(context.structuredReview!==true||context.persisted!==true||
      !["clinical","information"].includes(category))return null;
  const draft=typeof context.draft==="string"?context.draft.trim():"";
  if(!draft||draft.length>360||/[\r\n<>[\]{}:;；：?？\d]/u.test(draft))return null;
  const lang=String(language).toLowerCase().slice(0,2);
  const source=(Array.isArray(context.history)?context.history:[])
    .filter(turn=>turn?.role==="user"&&typeof turn.content==="string")
    .slice(-12).map(turn=>turn.content).concat(String(context.customerText||"")).join(" ");
  const topics=[
    {e:/(?=[\s\S]*(?:\bpacemaker\b|起搏器|perentak jantung))(?=[\s\S]*(?:\bchest\b|胸(?:部|口)|dada))/iu,en:/^pressure (?:on|around) (?:your )?chest because of (?:your )?pacemaker$/iu,zh:/^(?:心脏|心臟)?起搏器周围的胸部压力$/u,ms:/^tekanan pada dada kerana perentak jantung(?: anda)?$/iu},
    {e:/\bpacemaker\b|起搏器|心脏节律器|心臟節律器|perentak jantung/iu, en:/^(?:your )?pacemaker$/iu,zh:/^(?:您的?|你的?)?(?:心脏|心臟)?起搏器$/u,ms:/^(?:alat )?perentak jantung(?: anda)?$/iu},
    {e:/\bchest\b|胸(?:部|口)|dada/iu,en:/^(?:pressure (?:on|around) (?:your )?chest|your chest|chest pressure|pressure around the chest area)$/iu,zh:/^(?:胸部|胸口)(?:的)?(?:压力|壓力|受压|受壓)?$/u,ms:/^(?:tekanan (?:pada|di sekitar) dada(?: anda)?|dada anda)$/iu},
    {e:/\b(?:surgery|operation)\b|手术|手術|pembedahan/iu,en:/^(?:your )?(?:surgery|recent surgery|operation)$/iu,zh:/^(?:您的?|你的?)?(?:手术|手術|术后情况|術後情況)$/u,ms:/^pembedahan(?: anda)?$/iu},
    {e:/\bpregnan\w*|怀孕|懷孕|hamil|kehamilan/iu,en:/^(?:your )?pregnancy$/iu,zh:/^(?:您的?|你的?)?(?:怀孕|懷孕|孕期情况|孕期情況)$/u,ms:/^kehamilan(?: anda)?$/iu},
    {e:/\b(?:breastfeed\w*|postpartum)\b|哺乳|产后|產後|menyusu|bersalin/iu,en:/^(?:your )?(?:postpartum recovery|breastfeeding)$/iu,zh:/^(?:您的?|你的?)?(?:产后情况|產後情況|哺乳情况|哺乳情況)$/u,ms:/^(?:penyusuan|pemulihan selepas bersalin)(?: anda)?$/iu}
  ];
  const courtesy={
    en:/^(?:thank you for (?:sharing|letting us know|explaining)|thanks for (?:sharing|letting us know|explaining)|i understand|i understand your concern|i hear your concern|i appreciate you telling us)$/iu,
    zh:/^(?:明白了|理解您的顾虑|理解您的顧慮|谢谢您告诉我们|謝謝您告訴我們|谢谢您的补充|謝謝您的補充|我明白您的担心|我明白您的擔心)(?:哦|呀)?$/u,
    ms:/^(?:terima kasih kerana berkongsi|terima kasih kerana memberitahu kami|saya faham|saya faham kebimbangan anda)$/iu
  };
  const concern={
    en:/^(?:i understand|we understand|i hear) (?:your concern|your concerns) (?:about|regarding) (.+)$/iu,
    zh:/^(?:我|我们|我們)?(?:理解|明白)(?:您|你)(?:对|對)(.+)(?:的顾虑|的顧慮|的担心|的擔心)$/u,
    ms:/^(?:saya|kami) faham kebimbangan anda tentang (.+)$/iu
  };
  const clinical={
    en:/^(?:(?:our|the|your) (?:practitioner|doctor|medical team) (?:will need to|needs to|must) (?:review your concern|assess your situation|confirm whether (?:the|this) treatment is suitable)(?: before (?:treatment|proceeding))?|(?:we|i) (?:cannot|can't) (?:confirm|determine|assess) (?:treatment suitability|whether (?:the|this) treatment is suitable) (?:through|over|via) chat|(?:i|we) (?:will|can) (?:flag|highlight|share|pass on) (?:your concern|this concern|this information) (?:to|with|for) (?:our|the) (?:practitioner|clinic team)(?: to review)?|(?:your doctor|your medical team) (?:needs to|must) confirm whether (?:the|this) treatment is suitable before proceeding)$/iu,
    zh:/^(?:是否适合护理仍需由中医师评估|是否適合護理仍需由中醫師評估|需要先由您的医生评估是否适合护理|需要先由您的醫生評估是否適合護理|我会将您的顾虑交给中医师评估|我會將您的顧慮交給中醫師評估|无法通过聊天确认是否适合护理|無法透過聊天確認是否適合護理)(?:哦|呀)?$/u,
    ms:/^(?:pengamal kami perlu menilai keadaan anda|doktor anda perlu mengesahkan kesesuaian rawatan sebelum diteruskan|kami tidak dapat mengesahkan kesesuaian rawatan melalui chat|saya akan maklumkan kebimbangan anda kepada pengamal kami)$/iu
  };
  const information={
    en:/^(?:(?:i|we) (?:will|can) (?:check|confirm) (?:this|that|your question|the details) with (?:our|the) (?:clinic team|centre|center|staff)|(?:our|the) (?:clinic team|centre|center|staff) (?:needs to|will need to) (?:check|confirm|review) (?:this|that|your question|the details)|(?:i|we) (?:do not|don't) have (?:that|this) confirmed information yet)$/iu,
    zh:/^(?:这个问题需要门店同事确认|這個問題需要門店同事確認|我会帮您向门店确认|我會幫您向門店確認|目前还需要门店确认|目前還需要門店確認)(?:哦|呀)?$/u,
    ms:/^(?:saya akan semak perkara ini dengan pihak pusat|pihak pusat perlu mengesahkan perkara ini|kami belum dapat mengesahkan maklumat ini)$/iu
  };
  if(!courtesy[lang])return null;
  const sentences=draft.split(/[.!。！]+/u).map(x=>x.replace(/[😊🙂💚❤️🙏]/gu,"").trim()).filter(Boolean);
  if(!sentences.length||sentences.length>4)return null;
  let review=false;
  for(const sentence of sentences){
    if(courtesy[lang].test(sentence))continue;
    const match=concern[lang].exec(sentence);
    if(category==="clinical"&&match&&topics.some(t=>t.e.test(source)&&t[lang].test(match[1])))continue;
    if((category==="clinical"?clinical:information)[lang].test(sentence)){review=true;continue;}
    return null;
  }
  return review?draft:null;
}
// Use only after a new review has actually been persisted.
function recordedReviewAcknowledgement(category, language="zh", context) {
  const modelDraft=selectReviewDraft(category,language,context);
  if(modelDraft)return modelDraft;
  const lang=String(language).toLowerCase().slice(0,2);
  if(category==="clinical")return lang==="en"?"Thank you for sharing. I've recorded your question for our practitioner to review. We can't determine suitability through chat.":lang==="ms"?"Terima kasih atas maklumat tersebut. Soalan anda telah direkodkan untuk semakan pengamal. Kesesuaian tidak dapat ditentukan melalui chat.":"谢谢您告诉我们哦，您的问题已记录并交由中医师进一步评估，是否适合护理需要专业确认。";
  return lang==="en"?"I've recorded your question for our centre to check 😊":lang==="ms"?"Soalan anda telah direkodkan untuk pihak pusat semak 😊":"您的问题已记录，让门店同事帮您确认一下哦 😊";
}
// Only a genuinely completed social turn permits an ambiguous "OK" or
// smile. A bare factual answer, active question, slot or payment is not closure.
function explicitSocialClosing(value){
  const text=String(value||"").trim();
  if(!text||/[?？]/u.test(text)||
    /(?:请问|請問|方便吗|方便嗎|想不想|要不要|是否|几时|幾時|几点|幾點|which|what|when|would you|can you|do you|boleh tak|bila|berapa)/iu.test(text)||
    /(?:\b(?:payment|deposit|confirm(?:ed)?|slot)\b|付款|订金|訂金|押金|已确认|已確認|\d{1,2}\s*(?:am|pm)|\d{1,2}[:：]\d{2}|\d{1,2}[/-]\d{1,2})/iu.test(text))return false;
  return /(?:祝(?:你|您)|祝福|随时(?:再)?(?:联系|找|欢迎)|隨時(?:再)?(?:聯繫|找|歡迎)|随时欢迎|隨時歡迎|有(?:过|過)来随时|有(?:过|過)來隨時|welcome (?:back|anytime)|have a (?:nice|good|great|lovely) day|take care|feel free to (?:contact|reach out|message)|selamat maju jaya|hubungi kami bila-bila)/iu.test(text);
}
// An unfinished question without punctuation is still an unfinished question.
// Do not turn a response to an open service/price/scheduling prompt into silence.
function hasOpenCustomerPrompt(value){
 const text=String(value||"").normalize("NFKC");
 // Selection requests and invitations can be open even without punctuation.
 if (/(?:\b(?:reply|respond|choose|select|pick|type|tap|click|press|indicate|tell us|tell me|send us|send me|let us know|confirm|vote)\b|\b(?:balas|jawab|pilih|tekan|taip|beritahu|sahkan|nyatakan)\b|回复|回覆|选择|選擇|选一个|選一個|点击|點擊|输入|輸入|告诉我|告訴我|告诉我们|告訴我們|确认一下|確認一下|有兴趣吗|有興趣嗎|想了解|想知道)/iu.test(text)) return true;
 if (/(?:\b(?:[a-z]|[1-9])\s*(?:or|atau|\/|\|)\s*(?:[a-z]|[1-9])\b|(?:[a-z1-9]|一|二)\s*(?:或|还是|還是|或者)\s*(?:[a-z1-9]|一|二))/iu.test(text)) return true;
 return /(?:请问|請問|方便吗|方便嗎|想不想|要不要|是否|几时|幾時|几点|幾點|哪(?:一)?(?:个|個|项|項|种|種|天|日)|什么|甚麼|\b(?:which|what|when|would you|can you|could you|do you|may i know|let me know|please (?:tell|confirm|choose|select)|boleh tak|bila|berapa|yang mana|nak tahu)\b)/iu.test(text);
}
// The model selects closure. Independent evidence only limits unsafe silence.
function canHonorNoReply({config,parsed,customerText,history=[],contact,isFirstMessage,
  keywordReason,marketingStopQuestion,bookingContext,recoveryPromptProof,urgentSafety}={}){
  if(!usesNaturalReplyAuthority(config)||parsed?.structured!==true||
     parsed.outcome!=="no_reply"||parsed.flagged||parsed.bookingReady||
     parsed.serviceQuery||parsed.priceQuery||parsed.packageQuery||
     parsed.details?.appointmentScheduling||parsed.details?.appointmentProposal||
     parsed.details?.appointmentPreference||parsed.details?.businessLocationOnly||
     isFirstMessage||contact?.needs_attention||keywordReason||marketingStopQuestion||
     urgentSafety||recoveryPromptProof||bookingContext?.appointmentAt||
     /^(?:booked|confirmed|scheduled|pending|booking_ready)$/iu.test(String(bookingContext?.status||"")))return false;
  const text=String(customerText||"").trim();
  if(!text||text.length>80||/[?？]/u.test(text)||
     hasClinicalMediaRisk(text)||isActiveSafetyConcern(text)||isExplicitStaffRequest(text)||
     checkKeywordTriggers(text)||isDefiniteAppointmentCancellation(text)||
     hasExplicitPriceRequest(text)||detectExplicitLanguagePreference(text))return false;
  const turns=Array.isArray(history)?history:[];
  const last=turns.at(-1);
  // No-reply deliberately leaves no assistant row. A second social
  // acknowledgement may follow the first one; look back through at most
  // two such user turns, never through a substantive enquiry.
  let priorIndex=turns.length-2;
  const closingAck=value=>/^(?:ok(?:ay)?|baik|好的?|嗯|thanks|thank you|谢谢|謝謝|(?:[👍👌🙏❤💚😊☺🙂😄😁😃😀🤗](?:\uFE0F|\p{Emoji_Modifier})?\s*)+)[.!。！\s]*$/iu.test(String(value||"").trim());
  while(priorIndex>=0&&turns.length-2-priorIndex<2&&turns[priorIndex]?.role==="user"&&closingAck(turns[priorIndex].content))priorIndex--;
  const previous=turns[priorIndex];
  if(last?.role!=="user"||String(last.content||"").trim()!==text||
     previous?.role!=="assistant"||previous.pricingDeliveredBotMessage!==true||
     previous.pricingStaffAuthored===true||/[?？]/u.test(String(previous.content||""))||
     hasOpenCustomerPrompt(previous.content))return false;
  const closing=explicitSocialClosing(previous.content);
  if(priorIndex!==turns.length-2&&!closing)return false;
  // A broad emoji/OK is safe only after a verified, explicit social ending.
  // Preserve the older strict acceptance boundary for all other turns.
  // Even without a question mark a prior scheduling or payment invitation
  // may make an emoji an acceptance rather than a social closing.
  if (/(?:预约|預約|安排|确认空档|確認空檔|付款|订金|訂金|押金|\b(?:book(?:ing)?|appointment|slot|payment|deposit|temujanji|janji temu|bayaran)\b)/iu.test(String(previous.content||"")))return false;
  if(closing && closingAck(text))return true;
  // Require a short social closing, not arbitrary message content. This is
  // a restrictive safety boundary, never a standalone keyword ignore rule.
  return /^(?:thanks|thank you|terima kasih|谢谢|謝謝|多谢|多謝|tq|thx)(?:\s*(?:very much|so much|很多|您|你|ya))?[.!。！\s]*$/iu.test(text);
}
// One eligibility boundary for late routine review recovery. A positive
// result is NOT clinical clearance or authorization to perform an action.
// Callers still require fresh independent Neon evidence before clearing review.
function routineReviewRecoveryEligible({config,naturalReplyAuthority,flagged,reviewRequired,reviewType,
  keywordReason,urgentSafety,marketingStopQuestion,customerText,bookingReady,channel,
  whatsappOnly=false,informationOnly=false,requireNoBooking=false}={}){
  return Boolean(flagged&&reviewRequired&&
    (!(naturalReplyAuthority||informationOnly)||reviewType==="information")&&
    !keywordReason&&!urgentSafety&&!marketingStopQuestion&&
    !isActiveSafetyConcern(customerText)&&!hasClinicalMediaRisk(customerText)&&
    !isExplicitStaffRequest(customerText)&&!isDefiniteAppointmentCancellation(customerText)&&
    (!(requireNoBooking||naturalReplyAuthority)||!bookingReady)&&
    (!whatsappOnly||channel==="whatsapp")&&
    config?.businessType==="tcm_clinic"&&
    /^neutro\s+sense\b/iu.test(String(config.businessName||config.clinicName||"")));
}
// Late recovery is text-only. Keep the actual state transition centralized
// and require affirmative evidence; pending or unknown is never clearance.
// Routine information recovery may clear a model's mistaken review only
// after the caller independently verifies the facts and fresh clinical
// evidence. Preserve a verified draft where possible; never restore an
// unchecked review draft or alter the review state here.
function selectVerifiedRoutineReply({config,answer,draft,language}={}){
  const fallback=answer?.reply;
  if(resolveAiReplyAuthorityMode(config)==="legacy" || !fallback || typeof draft!=="string" || !draft.trim())return fallback;
  const {verifyLocationDraft,verifyBusinessHoursDraft}=require("./verifiedPricingBusinessFacts");
  if(answer.kind==="verified_location")return verifyLocationDraft(draft,answer,{allowNeutralCourtesy:true})==="verified_address_only"?draft:fallback;
  if(answer.kind==="verified_hours")return verifyBusinessHoursDraft(draft,answer,{allowNeutralCourtesy:true})?draft:fallback;
  if(require("./replyLanguageGuard").clearReplyLanguageMismatch(draft,language))return fallback;
  if(require("./verifiedSpecialReply").verifiedEquivalentReply(draft,fallback,{strictCourtesy:true}))return draft;
  // Do not approve additional unverified facts. A model can use different
  // greeting/courtesy around the same verified factual or recovery text.
  const norm=v=>String(v||"").normalize("NFKC").replace(/[😊☺️🙂💕]/gu,"").replace(/\s+/gu," ").trim().toLowerCase();
  const expected=norm(fallback), value=norm(draft);
  if(expected && value===expected)return draft;
  const index=value.indexOf(expected);
  if(!expected || index<0 || value.indexOf(expected,index+expected.length)>=0)return fallback;
  const clean=v=>v.replace(/[,.!！。:：，]+/gu," ").replace(/\s+/gu," ").trim();
  const prefix=value.slice(0,index),suffix=value.slice(index+expected.length);
  if(/[✅✔☑👍👌]/u.test(prefix+suffix))return fallback;
  const before=clean(prefix),after=clean(suffix);
  const lang=String(language||"zh").slice(0,2);
  const prefixes={zh:["","您好","你好","亲爱的"],en:["","hi","hello"],ms:["","hai","helo"]};
  const suffixes={zh:["","哦","呀","谢谢","谢谢您"],en:["","thanks","thank you"],ms:["","terima kasih"]};
  return (prefixes[lang]||[]).includes(before)&&(suffixes[lang]||[]).includes(after)?draft:fallback;
}
// Recover only a complete, independently configured administrative answer
// after a late language error. Never recover a rejected model draft, new
// price authorization, booking confirmation, marketing action or clinical claim.
function recoverVerifiedRoutineLanguageReply({config,customerText,language,flagged,bookingReady,
  keywordReason,urgentSafety,marketingStopQuestion,fixedAdFirstReply,allowMixedPrice=false,
  approvedPricingDecision=null,conversationHistory=[],now=Date.now()}={}){
  if(resolveAiReplyAuthorityMode(config)==="legacy"||flagged||bookingReady||keywordReason||
    urgentSafety||marketingStopQuestion||fixedAdFirstReply||
    isActiveSafetyConcern(customerText)||hasClinicalMediaRisk(customerText)||
    isExplicitStaffRequest(customerText)||isDefiniteAppointmentCancellation(customerText))return null;
  const {confirmedSingleBranchLocationAnswer,confirmedBusinessHoursAnswer,isBusinessLocationQuestion,singleBranchLocationFacts,appendRequestedBusinessFacts}=require("./verifiedPricingBusinessFacts");
  const answer=confirmedSingleBranchLocationAnswer({customerText,branches:config.branches,
    language,resolvedLanguage:language,omitInvitation:true})||
    confirmedBusinessHoursAnswer({customerText,hours:config.hours,language});
  const mismatch=require("./replyLanguageGuard").clearReplyLanguageMismatch;
  if(answer)return !mismatch(answer.reply,language)?answer:null;
  // Only rebuild mixed pricing/location answers from configured facts, never
  // from a rejected translation. Any unresolved price still needs review.
  if(!allowMixedPrice||!isBusinessLocationQuestion(customerText)||!hasExplicitPriceRequest(customerText)||
      !singleBranchLocationFacts(config.branches,language)||approvedPricingDecision?.clinicalHistory)return null;
  let quote=null;
  const {approvedPackagePricesCurrent,finalApprovedQuoteStatus}=require("./finalPricingMediaAuthority");
  const promotions=config.promotions||[],services=config.services||[],serviceAliases=config.serviceAliases||[];
  if(approvedPricingDecision?.prices?.length && ["price","package_options"].includes(approvedPricingDecision.type)&&
      approvedPackagePricesCurrent(approvedPricingDecision,promotions,now)){
    const {ensureVerifiedPriceReply}=require("./verifiedPriceReply");
    const candidate=ensureVerifiedPriceReply({customerText,reply:approvedPricingDecision.treatment,
      treatment:approvedPricingDecision.treatment,pricingDecision:approvedPricingDecision,priceRequested:true,priceOnlyResponse:true,
      promotions,services,serviceAliases,resultMedia:config.resultMedia||[],conversationHistory,language,aiFirstReplyAuthority:true,now}).reply;
    if(finalApprovedQuoteStatus(candidate,approvedPricingDecision,{promotions,services,serviceAliases,now})==="quoted")quote=candidate;
  }
  const base=quote||(language==="ms"?"Harga semasa perlu disahkan oleh pihak pusat.":language==="en"?"The current price needs to be confirmed by the clinic.":"目前的收费需要由门店确认。");
  const combined=appendRequestedBusinessFacts({customerText,reply:base,branches:config.branches,hours:config.hours,language});
  const verifiedQuote=Boolean(quote && finalApprovedQuoteStatus(combined,approvedPricingDecision,{promotions,services,serviceAliases,now})==="quoted");
  // Verify the entire reconstructed reply too, not only the price paragraph.
  const finalReply=quote&&!verifiedQuote?appendRequestedBusinessFacts({customerText,reply:language==="ms"?"Harga semasa perlu disahkan oleh pihak pusat.":language==="en"?"The current price needs to be confirmed by the clinic.":"目前的收费需要由门店确认。",branches:config.branches,hours:config.hours,language}):combined;
  return !mismatch(finalReply,language)?{kind:"verified_mixed_price_location",reply:finalReply,needsReview:!verifiedQuote,verifiedQuote}:null;
}
function routineReviewTextOnlyState(evidence,reply){
  if(evidence?.pendingClinicalReview!==false||typeof reply!=="string"||!reply.trim())return null;
  return {reply,flagged:false,reviewRequired:false,reviewType:null,bookingReady:false,
    serviceQuery:false,serviceQuerySource:null,priceQuery:false,packageQuery:false,
    details:null,clinicalAcknowledgement:null,reviewContinuationTextOnly:true};
}
function createReplyOverrideAudit(log=console.info) {
  const reasons=new Set(), suppressed=new Set();
  return {
    suppressed(reason){suppressed.add(reason);},
    change(reason,before,after){if(typeof before==="string"&&typeof after==="string"&&before!==after)reasons.add(reason);return after;},
    note(reason){reasons.add(reason);},
    flush({contactId,inboundId,original,final,outcome}={}){
      const changed=typeof original==="string"&&typeof final==="string"?original!==final:null;
      if(!reasons.size&&!suppressed.size&&!changed)return;
      if(!reasons.size&&changed)reasons.add("unattributed");
      log("[Reply authority] "+JSON.stringify({contactId,inboundId,reasons:[...reasons],...(suppressed.size?{suppressed:[...suppressed]}:{}),changed,outcome}));
    }
  };
}
// Reuse a confirmed clinical-review veto only for this inbound turn.
// Never cache clearance or an unavailable read.
function createClinicalReviewEvidenceReader(read,{reuseVeto=false}={}){
  let pending=null;
  return async()=>{
    if(reuseVeto&&pending)return pending;
    const evidence=await read();
    if(reuseVeto&&evidence?.pendingClinicalReview===true)pending=evidence;
    return evidence;
  };
}
// Model intent changes sales eligibility only. It cannot change consent,
 // ownership, appointments or delivery permission. Source evidence is the
 // exact current inbound, and reopened interest must be a real new enquiry.
const {isDistanceOnlyTurn}=require("./neutroRemoteLeadContext");
function salesFollowUpIntent({config,parsed,customerText,keywordReason,urgentSafety,marketingStopQuestion,verifiedReopen=false}={}){
  if(!usesNaturalReplyAuthority(config)||parsed?.structured!==true||parsed.flagged||
    parsed.reviewRequired||parsed.languageCorrectionFailed||
    !["normal","no_reply"].includes(parsed.outcome)||keywordReason||urgentSafety||marketingStopQuestion)return null;
  const text=String(customerText||"").trim();
  const intent=parsed.details?.salesFollowUpIntent;
  if(!text||text.length>500||parsed.details?.salesFollowUpEvidence!==text||
    hasClinicalMediaRisk(text)||isActiveSafetyConcern(text)||isExplicitStaffRequest(text)||
    isDefiniteAppointmentCancellation(text)||detectExplicitLanguagePreference(text))return null;
  if(intent==="declined"||intent==="deferred"){
    if(parsed.serviceQuery||parsed.priceQuery||parsed.packageQuery||parsed.bookingReady||
      parsed.details?.appointmentScheduling||/[?？]/u.test(text))return null;
    if(isDistanceOnlyTurn(text))return null;
    // Acknowledgements are not independent evidence of a decline.
    if(/^(?:ok(?:ay)?|yes|no|can|sure|thanks|thank you|好的?|嗯|可以|谢谢|謝謝|boleh|baik|ya|[\p{Extended_Pictographic}\uFE0F\u200D\s]+)[.!。！\s]*$/iu.test(text))return null;
    return intent;
  }
  if(intent==="reopened"&&verifiedReopen&&(parsed.serviceQuery||parsed.priceQuery||parsed.packageQuery))return intent;
  return null;
}
const SALES_STATE_INSERT_SQL=`
  INSERT INTO lead_activities(lead_id,activity_type,description,actor,metadata)
  SELECT lead.id,'updated','Customer sales follow-up preference recorded.','Automation',
    jsonb_build_object('outcome','customer_sales_followup_state','inboundMessageId',inbound.id,'state',$4::text)
  FROM messages inbound
  JOIN LATERAL (SELECT l.id,l.created_at FROM leads l WHERE l.contact_id=inbound.contact_id
    AND l.is_closed=false ORDER BY l.created_at DESC,l.id DESC LIMIT 1) lead ON true
  WHERE inbound.id=$2 AND inbound.contact_id=$1 AND inbound.role='user'
    AND BTRIM(inbound.content)=BTRIM($3)
    AND inbound.whatsapp_customer_mutation IS NULL AND inbound.is_forwarded IS DISTINCT FROM TRUE
    AND inbound.created_at>=lead.created_at-INTERVAL '30 minutes'
    AND NOT EXISTS(SELECT 1 FROM lead_activities existing WHERE existing.lead_id=lead.id
      AND existing.metadata->>'outcome'='customer_sales_followup_state' AND existing.metadata->>'inboundMessageId'=inbound.id::text)
    AND $4::text IN ('declined','deferred','reopened')
  RETURNING id`;
async function persistSalesFollowUpIntent({contactId,inboundId,customerText,intent,database}={}){
  if(!["declined","deferred","reopened"].includes(intent)||
    ![contactId,inboundId].every(id=>Number.isSafeInteger(Number(id))&&Number(id)>0))return false;
  const db=database||require("../db/db").pool;
  const client=await db.connect();
  try{
    await client.query("BEGIN");
    await require("../db/conversationLock").lockConversation(client,contactId);
    const result=await client.query(SALES_STATE_INSERT_SQL,[contactId,inboundId,String(customerText).trim(),intent]);
    await client.query("COMMIT");
    return Boolean(result.rows?.length);
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{client.release();}
}
module.exports={recoverVerifiedRoutineLanguageReply,selectVerifiedRoutineReply,resolveAiReplyAuthorityMode,suppressConversationalRewrite,deferAssessmentPricingRewrite,salesFollowUpIntent,persistSalesFollowUpIntent,SALES_STATE_INSERT_SQL,routineReviewTextOnlyState,routineReviewRecoveryEligible,usesNaturalReplyAuthority,recordedReviewAcknowledgement,selectReviewDraft,canHonorNoReply,createReplyOverrideAudit,createClinicalReviewEvidenceReader};
