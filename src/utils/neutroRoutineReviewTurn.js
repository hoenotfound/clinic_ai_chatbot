"use strict";
const {hasClinicalMediaRisk}=require("./aiReviewPolicy");
const {isActiveSafetyConcern,isExplicitStaffRequest,checkKeywordTriggers}=require("./attentionTriggers");
const {isDefiniteAppointmentCancellation}=require("./appointmentCancellationSafety");
const {hasExplicitPriceRequest}=require("./customerEnquiryEvidence");
const {pricingMessageText,isVerifiedStaffTurn,assistantIntroducesCompetingPaidService}=require("./priceFollowUpContext");
const {isBusinessLocationQuestion,standaloneBusinessHoursQuestion,confirmedSingleBranchLocationAnswer,confirmedBusinessHoursAnswer,verifyLocationDraft,verifyBusinessHoursDraft}=require("./verifiedPricingBusinessFacts");
const {serviceCandidates,findServicesInText}=require("./conversationPromptContext");
const {resolvePreviouslyQuotedSessionPrice,recentVerifiedPricingSession}=require("./shadowPriceException");
const {resolveAiPricingDecision,resolveEngagedSingleServicePrice}=require("./aiPricingIntentDecision");
const {verifiedRoutineEquivalent}=require("./verifiedSpecialReply");
const {clearReplyLanguageMismatch}=require("./replyLanguageGuard");

// These are current-turn boundaries, not reply scripts or price authority.
// Do not infer personal suitability from a prior medical disclosure.
const CONDITION=/(?:血瘤|肌腺瘤|腺肌症|肌瘤|肿瘤|腫瘤|\b(?:fibroids?|adenomyosis|ha?emangiomas?|tumou?rs?)\b)/iu;
const AMOUNT_CONFIRM=/^(?:(?:一|1|每)次\s*(?:是|要)?\s*(?:RM|MYR)?\s*(\d{2,5})|(?:RM|MYR)\s*(\d{2,5})\s*(?:per|a|each)\s*(?:session|visit)|(?:RM|MYR)\s*(\d{2,5})\s*(?:satu|setiap)\s*sesi)[\s?？。!！]*$/iu;
const AFTER=/^(?:过后呢|過後呢|之后呢|之後呢|然后呢|然後呢|那之后呢|what about after(?: that)?|and after(?: that)?|selepas itu bagaimana|lepas tu macam mana)[\s?？。!！]*$/iu;
const FREQUENCY=/^(?:(?:一般|通常|大概|请问|請問)?\s*(?:(?:多久|隔多久|几久|幾久)(?:做|护理|護理|调理|調理)?一次|(?:一|每|1)(?:个|個)?(?:月|星期|周|週)(?:做|护理|護理|调理|調理)?(?:一|1)次|(?:一|每|1)(?:个|個)?(?:月|星期|周|週)(?:做|护理|護理|调理|調理)?几次)(?:[?？,， ]*(?:还是如何|還是如何|还是怎样|還是怎樣|还是怎么安排|還是怎麼安排|吗|嗎|呢))?|how often(?: is (?:it|the treatment)| do (?:people|customers) (?:usually )?(?:come|have treatment))?|(?:once a (?:month|week))(?: or how often)?|berapa kerap(?: rawatan)?|sebulan sekali(?: atau macam mana)?)[\s?？。!！]*$/iu;
const HOURS=/^(?:营业时间|營業時間|几点开门|幾點開門|几点关门|幾點關門|opening hours|business hours|what time (?:do you open|do you close)|waktu operasi|pukul berapa buka)[\s?？。!！]*$/iu;
function recentPriceAnchor(history, current, now){
  const turns=Array.isArray(history)?history.slice(-14):[];
  if(turns.at(-1)?.role==="user"&&pricingMessageText(turns.at(-1)).normalize("NFKC").trim()===current)turns.pop();
  // Do not carry an old quote across staff ownership or an unrelated topic.
  for(let i=turns.length-1;i>=0;i--){
    const turn=turns[i],value=pricingMessageText(turn).trim();
    if(isVerifiedStaffTurn(turn))return null;
    if(turn.role==="assistant"&&turn.pricingDeliveredBotMessage===true&&!turn.verifiedOutboundImageUrl&&
      Number.isFinite(turn.pricingCreatedAtMs)&&now-turn.pricingCreatedAtMs>=0&&now-turn.pricingCreatedAtMs<=3600000&&
      /\b(?:RM|MYR)\s*\d{2,5}\b/iu.test(value)&&
      /(?:配套|优惠|優惠|体验|體驗|package|trial|promo|pakej)/iu.test(value))return value;
    if(turn.role==="user"&&!AMOUNT_CONFIRM.test(value)&&!hasExplicitPriceRequest(value)&&!hasClinicalMediaRisk(value)&&!CONDITION.test(value))return null;
  }
  return null;
}
function routineReviewTurnKind({customerText,history,now=Date.now()}={}){
  const current=String(customerText||"").normalize("NFKC").trim();
  if(!current||current.length>150||CONDITION.test(current)||hasClinicalMediaRisk(current)||
    /(?:不要|不想|不考虑|不考慮|取消|退款|押金|订金|訂金|付款|\b(?:refund|deposit|payment|cancel|unsubscribe|not interested|stop sending)\b|\b(?:bayaran deposit|batal|pulangkan)\b)/iu.test(current)||
    checkKeywordTriggers(current)||isActiveSafetyConcern(current)||isExplicitStaffRequest(current)||
    isDefiniteAppointmentCancellation(current))return null;
  if(/(?:\b(?:hz|khz|mhz|intensity|wavelength|device frequency)\b|赫兹|赫茲|波长|波長|能量|仪器频率|儀器頻率|治疗参数|治療參數)/iu.test(current))return null;
  if(FREQUENCY.test(current)||/(?:多久.{0,12}(?:做|护理|護理|调理|調理|保养|保養).{0,8}(?:次|回)|(?:每|一|几|幾|多少).{0,12}(?:周|週|星期|月).{0,12}(?:次|回)|(?:几|幾|多少)次.{0,12}(?:间隔|間隔|频率|頻率)|频率|頻率|\b(?:how often|how frequently|how many sessions per|frequency of (?:sessions|visits)|berapa kerap|berapa kali seminggu|berapa kali sebulan)\b)/iu.test(current))return "frequency";
  if(HOURS.test(current)||isBusinessLocationQuestion(current)||standaloneBusinessHoursQuestion(current))return "administrative";
  const amount=AMOUNT_CONFIRM.exec(current);
  if(amount||AFTER.test(current)){
    if(!amount){
      const previous=(Array.isArray(history)?history:[]).filter(turn=>turn?.role==="user");
      if(pricingMessageText(previous.at(-1)).normalize("NFKC").trim()===current)previous.pop();
      const last=pricingMessageText(previous.at(-1)).trim();
      if(!AMOUNT_CONFIRM.test(last)&&!hasExplicitPriceRequest(last))return null;
    }
    const anchor=recentPriceAnchor(history,current,now);
    if(!anchor)return null;
    if(amount&&!new RegExp("\\b(?:RM|MYR)\\s*"+(amount[1]||amount[2]||amount[3])+"\\b","iu").test(anchor))return null;
    return amount?"price_confirmation":"subsequent_price";
  }
  if(hasExplicitPriceRequest(current))return /(?:第二次|第2次|之后|之後|后续|後續|续做|續做|正常价|正常價|原价|原價|\b(?:subsequent|repeat|second|next|regular|normal)\b|\b(?:sesi|rawatan)\s+(?:kedua|seterusnya)\b)/iu.test(current)?"subsequent_price":"price";
  return null;
}

// Prior review is not current medical intent. This deliberately does not
// assign a treatment or authorize prices. Mixed symptom/suitability messages
// remain in the existing clinical path, including colloquial disclosures
// that do not match the optional-media risk classifier.
function independentRoutinePriceQuestion({customerText,history,now=Date.now()}={}){
  const current=String(customerText||"").normalize("NFKC").trim();
  return routineReviewTurnKind({customerText:current,history,now})==="price" &&
    !/(?:突然|不舒服|不适|不適|酸痛|痛|麻木|无力|無力|跑位|移位|受伤|受傷|跌倒|发烧|發燒|肿|腫|症状|症狀|能不能|可不可以|会不会|會不會|适不适合|適不適合|能做|可以做|治好|治愈|治癒|\b(?:suddenly|ache|numb\w*|weakness|injur\w*|fell|fever|swelling|dislocat\w*|misalign\w*|can i|will it|would it|suitable|symptoms?)\b|\b(?:kebas|lemah|cedera|jatuh|demam|bengkak|sakit|sesuai|boleh buat)\b)/iu.test(current);
}

// The corrected model still enters the usual factual/price verification
// pipeline. No new booking, service-image, or sales-state authority.
function acceptRoutineReviewCorrection(parsed,kind){
  if(!kind||parsed?.structured!==true||!["normal","review_required"].includes(parsed.outcome)||
    (parsed.outcome==="review_required"&&parsed.reviewType!=="information")||
    parsed.bookingReady||parsed.serviceQuery||parsed.details?.appointmentScheduling||
    parsed.details?.appointmentPreference||parsed.details?.appointmentProposal||
    parsed.details?.appointmentIntent||parsed.details?.salesFollowUpIntent)return false;
  if((kind==="frequency"||kind==="administrative")&&(parsed.priceQuery||parsed.packageQuery))return false;
  const reply=String(parsed.text||"").trim();
  if(!reply||reply.length>800||/Staff review requested|您的问题已记录并交由中医师进一步评估/iu.test(reply))return false;
  // This extra correction cannot authorize a personal regimen or medical
  // clearance. The ordinary current-turn safeguards also run afterwards.
  if(/(?:保证|保證|根治|一定有效|绝对安全|絕對安全|没有风险|沒有風險|可以放心|你(?:的情况)?(?:很适合|很適合|可以做|适合做|適合做|应该做|應該做|需要每|建议你每)|(?:建议|建議)(?:您|你).{0,12}(?:每|次|星期|周|週)|\b(?:guaranteed|no risk|safe for you|you can safely|you are suitable|you should (?:come|have|do|receive)|you need (?:weekly|monthly)|cure|selamat untuk anda|anda perlu menjalani|anda sesuai|dijamin|sembuh)\b)/iu.test(reply))return false;
  if(kind==="frequency"&&/(?:\b(?:RM|MYR)\s*\d|优惠|優惠|促销|促銷|\b(?:promo|discount|diskaun)\b)/iu.test(reply))return false;
  return true;
}

const locale=l=>String(l||"zh").startsWith("en")?"en":String(l||"").startsWith("ms")?"ms":"zh";
const wording=(l,zh,en,ms)=>({zh,en,ms})[locale(l)];
// Only a customer-authored configured treatment can select the fact source.
// An ambiguous choice, new staff turn or topic change never inherits a price.
function selectedRoutineService(config,history,current,now=Date.now()){
 const services=Array.isArray(config?.services)?config.services:[];
 const candidates=serviceCandidates(services,config?.serviceAliases||[]);
 const names=value=>[...new Set(findServicesInText(value,candidates))];
 const direct=names(current);
 if(direct.length)return direct.length===1?services.find(s=>s.name===direct[0]):null;
 // A verified confirmation anchors the very next routine continuations,
 // even when the delivered package captions name included care components.
 // No newer staff turn, topic change, or medical question can inherit it.
 const bounded=Array.isArray(history)?history:[];
 for(let i=bounded.length-1;i>=Math.max(0,bounded.length-12);i--){
   const turn=bounded[i];
   if(isVerifiedStaffTurn(turn))break;
   if(turn?.role!=="user")continue;
   const value=pricingMessageText(turn).normalize("NFKC").trim();
   if(value===String(current||"").normalize("NFKC").trim())continue;
   if(AMOUNT_CONFIRM.test(value)){
     const at=turn.pricingCreatedAtMs;
     if(Number.isFinite(at)&&now>=at&&now-at<=3600000){
       const earlier=bounded.slice(0,i+1);
       const session=recentVerifiedPricingSession(earlier,pricingMessageText(turn).trim(),at);
       const confirmed=session&&resolvePreviouslyQuotedSessionPrice({
         customerText:pricingMessageText(turn).trim(),conversationHistory:session,
         services,serviceAliases:config?.serviceAliases||[],promotions:config?.promotions||[],
         now:at,allowDeliveredBareConfirmation:true});
       if(confirmed)return services.find(service=>service.name===confirmed.treatment)||null;
     }
     break;
   }
   if(!AFTER.test(value)&&!FREQUENCY.test(value))break;
 }
 const newerAssistants=[];
 for(const turn of (Array.isArray(history)?history:[]).slice(-16).reverse()){
   if(isVerifiedStaffTurn(turn))return null;
   if(turn?.role==="assistant"){newerAssistants.push(turn);continue;}
   if(turn?.role!=="user")continue;
   const text=pricingMessageText(turn);
   if(/(?:换个|換個|改聊|另外想|不聊|不要做|\b(?:another treatment|different treatment|switch treatment|unsubscribe)\b)/iu.test(text))return null;
   const matched=names(text);
   if(matched.length){
     if(matched.length!==1||newerAssistants.some(turn=>assistantIntroducesCompetingPaidService(turn,matched[0],candidates)))return null;
     return services.find(s=>s.name===matched[0]);
   }
 }
 return null;
}
// Extract only an explicitly configured general cadence, not a personal
// recommendation, an interval since surgery, or a course-length number.
function configuredRoutineCadence(service){
 const raw=String(service?.frequency||service?.description||"").normalize("NFKC");
 const matches=[...raw.matchAll(/(?:每(?:个)?(星期|周|週|月)|\bper\s+(week|month)\b)\s*(?:做|进行|進行|护理|護理)?\s*([一二两兩三123])\s*(?:次|回)|([一二两兩三123])\s*(?:次|回)\s*\/\s*(周|週|星期|月)|\b(once|twice|three times|[123]\s+times)\s+(?:a|per|every)\s+(week|month)\b|\b(seminggu|sebulan)\s+(sekali|dua kali|tiga kali)\b/giu)];
 const values=matches.filter(m=>{
   const surrounding=raw.slice(Math.max(0,m.index-45),m.index+m[0].length+45);
   return !/(?:产后|產後|术后|術後|剖腹|怀孕|懷孕|禁忌|用药|用藥|medication|pregnan|postpartum|surgery|contraindication)/iu.test(surrounding);
 }).map(m=>{
   const count=m[3]||m[4]||m[6]||m[9];
   const unit=m[1]||m[2]||m[5]||m[7]||m[8];
   const stage=/(?:初期|前期|开始时|開始時|initially|initial stage|at first|peringkat awal)/iu.test(raw.slice(Math.max(0,m.index-35),m.index))?"initial":null;
   return {stage,count:({一:1,二:2,两:2,兩:2,三:3,once:1,twice:2,"three times":3,sekali:1,"dua kali":2,"tiga kali":3})[count?.toLowerCase()]||Number.parseInt(count,10),unit:/月|month|sebulan/iu.test(unit)?"month":"week"};
 });
 const distinct=[...new Set(values.map(v=>JSON.stringify(v)))];
 // If the source contains multiple or qualified stages, do not choose one.
 return distinct.length===1&&values.length===matches.length?values[0]:null;
}
function routineReviewFactPlan({kind,config,customerText,history,language="zh",now=Date.now(),independentPriceReview=false}={}){
 if(!kind)return null;
 const service=selectedRoutineService(config,history,customerText,now);
 const later=wording(language,"后续单次收费或配套价格需要门店确认，不能直接按刚才的优惠价格计算哦。","Our clinic needs to confirm the subsequent-session or package rate rather than assume the earlier promotional rate applies.","Pihak pusat perlu mengesahkan harga sesi susulan atau pakej, bukan mengandaikan harga promosi tadi masih terpakai.");
 if(kind==="subsequent_price")return {kind,reply:later,needsInformationReview:true,verifiedFacts:{priceStatus:"unknown_subsequent_price",treatment:service?.name||null}};
 if(kind==="frequency"){
   const cadence=configuredRoutineCadence(service);
   const caution=wording(language,"具体护理频率仍需根据个人情况由专业人员评估后确认。","Your individual treatment frequency still needs to be assessed by a healthcare professional.","Kekerapan rawatan individu masih perlu dinilai oleh profesional kesihatan.");
   if(!cadence)return {kind,reply:caution,needsInformationReview:false,verifiedFacts:{treatment:service?.name||null,individualAssessmentRequired:true}};
   const {count,unit,stage}=cadence;
   const zh=unit==="week"?"每周":"每月";
   const en=unit==="week"?"week":"month";
   const ms=unit==="week"?"seminggu":"sebulan";
   const frequency=wording(language,(stage==="initial"?"一般初期护理频率为":"一般护理频率为")+zh+count+"次。",(stage==="initial"?"The general initial schedule is ":"The general clinic schedule is ")+count+" session"+(count===1?"":"s")+" per "+en+".",(stage==="initial"?"Kekerapan umum pada peringkat awal ialah ":"Kekerapan umum rawatan ialah ")+count+" kali "+ms+".");
   return {kind,reply:frequency+" "+caution,needsInformationReview:false,verifiedFacts:{treatment:service?.name||null,cadence,individualAssessmentRequired:true}};
 }
 if(kind==="administrative"){
   const answer=confirmedSingleBranchLocationAnswer({customerText,branches:config?.branches,language,resolvedLanguage:language,omitInvitation:true})||
     confirmedBusinessHoursAnswer({customerText,hours:config?.hours,language});
   return answer?{...answer,factKind:answer.kind,kind,needsInformationReview:false,verifiedFacts:answer.kind==="verified_location"?{address:answer.verifiedAddress,branch:answer.verifiedName}:{weeklyHours:config?.hours?.weekly}}:null;
 }
 if(kind==="price"||kind==="price_confirmation"){
   if(independentPriceReview && kind==="price")return {kind,reply:wording(language,"刚才咨询的护理收费和配套内容需要门店确认哦。","Our clinic needs to confirm the prices and package details for the care you asked about.","Pihak pusat perlu mengesahkan harga dan butiran pakej rawatan yang anda tanyakan."),needsInformationReview:true,verifiedFacts:{priceStatus:"unknown",treatment:service?.name||null}};
   // No monetary amounts may originate here. The existing pricing authority
   // owns all quotes, including confirmation of a previously delivered offer.
   return {kind,reply:service||kind==="price_confirmation"?wording(language,"这项护理的收费需要门店确认一下哦。","Our clinic needs to confirm the price for this treatment.","Pihak pusat perlu mengesahkan harga rawatan ini."):wording(language,"你想了解的是哪一项护理的收费呢？","Which treatment would you like the price for?","Rawatan yang mana ingin anda tahu harganya?"),needsInformationReview:Boolean(service||kind==="price_confirmation"),verifiedFacts:{priceStatus:service||kind==="price_confirmation"?"unknown":"ambiguous_treatment",treatment:service?.name||null}};
 }
 return null;
}
function routineDraftMatches(parsed,plan,language){
 if(!plan||!acceptRoutineReviewCorrection(parsed,plan.kind)||clearReplyLanguageMismatch(parsed.text,language))return false;
 if(plan.factKind==="verified_location")return verifyLocationDraft(parsed.text,plan,{allowNeutralCourtesy:true})==="verified_address_only";
 if(plan.factKind==="verified_hours")return verifyBusinessHoursDraft(parsed.text,plan,{allowNeutralCourtesy:true});
 // The established treatment has no verified current price. Accept a
 // pending-check acknowledgement validated by the existing price authority,
 // even when its wording differs from the legacy fact plan.
 if(plan.verifiedFacts?.priceStatus==="unknown"&&plan.verifiedFacts.treatment&&
    require("./verifiedPriceReply").verifiedPendingPriceAcknowledgment(parsed.text,plan.verifiedFacts.treatment,language))return true;
 return verifiedRoutineEquivalent(parsed.text,plan.reply,language);
}
// A second model is not independent factual authority. The same normal
// pricing resolver and approval pipeline own every amount and package term.
function routinePricingCandidate({kind,config,customerText,history,now=Date.now()}={}){
 if(!["price","price_confirmation"].includes(kind))return null;
 const args={customerText,conversationHistory:history,services:config?.services||[],
   serviceAliases:config?.serviceAliases||[],promotions:config?.promotions||[],now,
   complimentaryAssessmentExperienceEnabled:config?.automatedFollowUp?.complimentaryAssessmentExperienceEnabled===true,
   allowOfferEnquiries:config?.aiPricingOfferEnquiriesEnabled===true};
 if(kind==="price_confirmation"){
   const session=recentVerifiedPricingSession(history,customerText,now);
   return session?resolvePreviouslyQuotedSessionPrice({...args,conversationHistory:session,allowDeliveredBareConfirmation:true}):null;
 }
 return resolveEngagedSingleServicePrice(args)||resolveAiPricingDecision({...args,priceQuery:true});
}
function reconsiderationVeto(parsed){
 return parsed?.structured===true && (parsed.outcome==="needs_human" ||
   (parsed.outcome==="review_required"&&parsed.reviewType==="clinical"));
}
async function resolveRoutineReviewReply({plan,parsed,language,regenerate,modelWordingOnly=false}={}){
 if(!plan)return null;
 if(routineDraftMatches(parsed,plan,language))return {...plan,reply:parsed.text,source:"model"};
 if(typeof regenerate==="function"){
   try{
     const draft=await regenerate(plan);
     if(reconsiderationVeto(draft))return {veto:true,parsed:draft};
     if(routineDraftMatches(draft,plan,language))return {...plan,reply:draft.text,source:"corrected_model"};
   }catch(error){/* A narrow, independently verified factual reference remains available. */}
 }
 return modelWordingOnly ? {...plan,reply:null,source:"staff_review_no_safe_model"} : {...plan,source:"verified_facts"};
}

module.exports={independentRoutinePriceQuestion,routineReviewTurnKind,acceptRoutineReviewCorrection,configuredRoutineCadence,routineReviewFactPlan,resolveRoutineReviewReply,routineDraftMatches,routinePricingCandidate,reconsiderationVeto};
