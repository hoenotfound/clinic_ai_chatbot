"use strict";
const {hasClinicalMediaRisk}=require("./aiReviewPolicy");
const {isActiveSafetyConcern,isExplicitStaffRequest,checkKeywordTriggers}=require("./attentionTriggers");
const {isDefiniteAppointmentCancellation}=require("./appointmentCancellationSafety");
const {hasExplicitPriceRequest}=require("./customerEnquiryEvidence");
const {pricingMessageText,isVerifiedStaffTurn,assistantIntroducesCompetingPaidService}=require("./priceFollowUpContext");
const {isBusinessLocationQuestion,standaloneBusinessHoursQuestion,confirmedSingleBranchLocationAnswer,confirmedBusinessHoursAnswer,verifyLocationDraft,verifyBusinessHoursDraft}=require("./verifiedPricingBusinessFacts");
const {serviceCandidates,findServicesInText}=require("./conversationPromptContext");
const {verifiedPricesForService}=require("./verifiedPriceReply");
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
function selectedRoutineService(config,history,current){
 const services=Array.isArray(config?.services)?config.services:[];
 const candidates=serviceCandidates(services,config?.serviceAliases||[]);
 const names=value=>[...new Set(findServicesInText(value,candidates))];
 const direct=names(current);
 if(direct.length)return direct.length===1?services.find(s=>s.name===direct[0]):null;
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
function routineReviewFactPlan({kind,config,customerText,history,language="zh",now=Date.now()}={}){
 if(!kind)return null;
 const service=selectedRoutineService(config,history,customerText);
 const later=wording(language,"首次体验优惠和后续收费需要分开确认。后续单次收费或配套价格目前需要门店确认哦。","The introductory offer is separate from later-session pricing. Our clinic needs to confirm the subsequent-session or package rate.","Harga percubaan pertama berbeza daripada caj sesi susulan. Pihak pusat perlu mengesahkan harga sesi susulan atau pakej.");
 if(kind==="subsequent_price")return {kind,reply:later,needsInformationReview:true};
 if(kind==="frequency"){
   const cadence=configuredRoutineCadence(service);
   const caution=wording(language,"具体护理频率仍需根据个人情况由专业人员评估后确认。","Your individual treatment frequency still needs to be assessed by a healthcare professional.","Kekerapan rawatan individu masih perlu dinilai oleh profesional kesihatan.");
   if(!cadence)return {kind,reply:caution,needsInformationReview:false};
   const {count,unit,stage}=cadence;
   const zh=unit==="week"?"每周":"每月";
   const en=unit==="week"?"week":"month";
   const ms=unit==="week"?"seminggu":"sebulan";
   const frequency=wording(language,(stage==="initial"?"一般初期护理频率为":"一般护理频率为")+zh+count+"次。",(stage==="initial"?"The general initial schedule is ":"The general clinic schedule is ")+count+" session"+(count===1?"":"s")+" per "+en+".",(stage==="initial"?"Kekerapan umum pada peringkat awal ialah ":"Kekerapan umum rawatan ialah ")+count+" kali "+ms+".");
   return {kind,reply:frequency+" "+caution,needsInformationReview:false};
 }
 if(kind==="administrative"){
   const answer=confirmedSingleBranchLocationAnswer({customerText,branches:config?.branches,language,resolvedLanguage:language,omitInvitation:true})||
     confirmedBusinessHoursAnswer({customerText,hours:config?.hours,language});
   return answer?{...answer,factKind:answer.kind,kind,needsInformationReview:false}:null;
 }
 if(kind==="price"||kind==="price_confirmation"){
   const prices=service&&verifiedPricesForService(service.name,config?.promotions||[],customerText,history,{allowTextOnlyOffers:true,now});
   if(prices?.length){
     const amount=AMOUNT_CONFIRM.exec(String(customerText||"").normalize("NFKC").trim());
     const selected=amount?prices.filter(p=>p.price==="RM"+(amount[1]||amount[2]||amount[3])):prices;
     if(selected.length&&(!amount||selected.length===1)){
       const labels=selected.map(p=>(p.name==="Main offer"?service.name:p.name)+": "+p.price+(p.afterVoucher?wording(language,"（使用优惠券后）"," (after voucher)"," (selepas baucar)"):""));
       // A package amount is not proof of a per-session or repeat-session rate.
       return {kind,reply:wording(language,"目前优惠配套：","Current offer: ","Harga promosi semasa: ")+labels.join("; ")+wording(language,"。后续收费需另行确认。",". Later-session pricing is separate and needs confirmation.",". Caj sesi susulan perlu disahkan berasingan."),needsInformationReview:false};
     }
   }
   return {kind,reply:service?wording(language,"目前的收费需要门店确认一下哦。","Our clinic needs to confirm the current price.","Pihak pusat perlu mengesahkan harga semasa."):wording(language,"你想了解的是哪一项护理的收费呢？","Which treatment would you like the price for?","Rawatan yang mana ingin anda tahu harganya?"),needsInformationReview:Boolean(service)};
 }
 return null;
}
function routineDraftMatches(parsed,plan,language){
 if(!plan||!acceptRoutineReviewCorrection(parsed,plan.kind)||clearReplyLanguageMismatch(parsed.text,language))return false;
 if(plan.factKind==="verified_location")return verifyLocationDraft(parsed.text,plan,{allowNeutralCourtesy:true})==="verified_address_only";
 if(plan.factKind==="verified_hours")return verifyBusinessHoursDraft(parsed.text,plan,{allowNeutralCourtesy:true});
 return verifiedRoutineEquivalent(parsed.text,plan.reply,language);
}
// An independent check can preserve natural paraphrases without opening a new
// pricing, clinical, or action authority. Keep all numeric facts exact and
// reject additional per-session/medical/availability claims locally.
function canIndependentlyCheckDraft(parsed,plan,language){
 if(!plan||!acceptRoutineReviewCorrection(parsed,plan.kind)||clearReplyLanguageMismatch(parsed.text,language))return false;
 if(plan.factKind)return false;
 const draft=String(parsed.text).normalize("NFKC"),reference=String(plan.reply).normalize("NFKC");
 const numbers=value=>[...(value.match(/\d+(?:\.\d+)?/gu)||[])].sort();
 if(JSON.stringify(numbers(draft))!==JSON.stringify(numbers(reference)))return false;
 if(/https?:|\b(?:book now|available slot|confirmed booking|free treatment|no need to|safe for|harmless|won't affect|will improve|will reduce|can treat|can proceed)\b|(?:预约成功|已帮你预约|保证|肯定有效|不会影响|不會影響|无需评估|無需評估|不需要评估|不用评估|无需医生|可以治疗|可以放心做|可以直接做|免费护理|免費護理)/iu.test(draft))return false;
 if(plan.kind==="price"||plan.kind==="price_confirmation"){
   if(/(?:每次|一次只需|单次只需|單次只需|\b(?:per session|per visit|each session|a session|setiap sesi)\b)/iu.test(draft))return false;
 }
 if(plan.kind==="subsequent_price"&&/\b(?:RM|MYR)\s*\d|\d+\s*(?:令吉|马币|馬幣)/iu.test(draft))return false;
 if(plan.kind==="frequency"){
   const expected=configuredRoutineCadence({frequency:reference});
   const actual=configuredRoutineCadence({frequency:draft});
   if(JSON.stringify(actual)!==JSON.stringify(expected))return false;
   if(/(?:建议(?:您|你)|建議(?:您|你)|(?:您|你)(?:应该|應該|必须|必須|需要)\s*每|\byou (?:should|must|need to) (?:come|have|do|receive)|\banda perlu menjalani)/iu.test(draft))return false;
 }
 return true;
}
async function resolveRoutineReviewReply({plan,parsed,language,regenerate}={}){
 if(!plan)return null;
 if(routineDraftMatches(parsed,plan,language))return {...plan,reply:parsed.text,source:"model"};
 if(typeof regenerate==="function"){
   try{
     const draft=await regenerate(plan);
     if(routineDraftMatches(draft,plan,language))return {...plan,reply:draft.text,source:"corrected_model"};
     if(canIndependentlyCheckDraft(draft,plan,language)){
       const checked=await regenerate(plan,draft.text);
       if(canIndependentlyCheckDraft(checked,plan,language)&&checked.text.trim()===draft.text.trim())
         return {...plan,reply:draft.text,source:"independently_checked_model"};
       if(routineDraftMatches(checked,plan,language))return {...plan,reply:checked.text,source:"corrected_model"};
     }
   }catch(error){/* verified factual reference is still available */}
 }
 return {...plan,source:"verified_facts"};
}

module.exports={routineReviewTurnKind,acceptRoutineReviewCorrection,configuredRoutineCadence,routineReviewFactPlan,resolveRoutineReviewReply,routineDraftMatches,canIndependentlyCheckDraft};
