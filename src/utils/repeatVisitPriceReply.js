"use strict";

// This is a text-only response for repeat-visit pricing. It never licenses an
// advertised first-trial amount, a promotional image, or a booking action.
const { hasExplicitPriceRequest } = require("./customerEnquiryEvidence");
const { hasClinicalMediaRisk } = require("./aiReviewPolicy");
const { isRecentPricingThread, isVerifiedStaffTurn, pricingMessageText } = require("./priceFollowUpContext");
const { serviceCandidates, findServicesInText, NON_TREATMENT_ANCHOR_PATTERN } = require("./conversationPromptContext");

const SECOND_VISIT = /(?:第\s*[二兩两2]\s*(?:次|回)|(?:下次|下一次|再做|续做|續做|后续|後續|之后|之後|往后|往後)\s*(?:做|护理|護理|疗程|療程|收费|收費|价|價)?|(?:正常|原)[价價]|(?:单次|單次|每次|每回)(?:收[费費]|[价價]|多少钱|多少錢)?|\b(?:second|subsequent|repeat|next)\s+(?:session|visit|treatment)|\bafter\s+(?:the\s+)?(?:first\s+)?(?:session|visit|treatment|trial|promotion|promo)|\b(?:normal|regular)\s+(?:session\s+)?(?:price|rate|fee)|\b(?:per[\s-]?session|individual[\s-]?session)\s*(?:price|cost|rate|fee)?|\b(?:kali|sesi|rawatan)\s+(?:kedua|seterusnya)\b|\bselepas\s+(?:sesi\s+|rawatan\s+)?(?:percubaan|trial|pertama|promosi)\b)/iu;
const PRICE_WORDS = /(?:价钱|價錢|价格|價格|价位|價位|收费|收費|费用|費用|多少钱|多少錢|几多钱|幾多錢|\bhow\s+much\b|\b(?:price|cost|charge|fee|rate|harga|berapa)\b)/iu;
const TOPIC_RESET = /(?:换个(?:疗程|療程|护理|護理)|換個(?:療程|护理|護理)|改聊|换话题|換話題|另外想(?:了解|问|問)(?:别的|別的|其他)|不要(?:这个|這個)(?:疗程|療程|护理|護理)|(?:不要|不想做|不考虑|不考慮|没兴趣|沒興趣)\s*(?:3D|9D)(?:\s*小颜术|\s*逆龄)?|不想(?:做|了解)(?:这个|這個)(?:疗程|療程|护理|護理)|\b(?:switch\s+treatment|another\s+treatment|different\s+treatment|not\s+interested\s+in\s+this\s+treatment|stop|unsubscribe)\b)/iu;
const MAX_SESSION_AGE_MS = 3 * 60 * 60 * 1000;

// Regular price is a different question from a current promotion or a
// later-session package. Explicit customer evidence is needed even when the
// model classifies the turn as pricing.
function isExplicitNormalPriceQuestion(text) {
  const value=String(text||"").normalize("NFKC").trim();
  if(/^(?:请问)?(?:之后|之後|后续|後續)(?:的)?(?:价格|價錢|价钱|收费)(?:是)?(?:多少|多少錢|多少钱|呢)[?？。 ]*$/u.test(value))return true;
  const normal=/(?:\b(?:normal|regular|standard|original|usual)\s+(?:session\s+)?(?:price|rate|fee)\b|(?:正常|原|正)[价價](?:格)?|\bharga\s+(?:asal|biasa|normal)\b)/iu;
  // Evaluate the clause containing the regular-rate label. A question about
  // discounts elsewhere in the message does not make a price objection a
  // request for the regular rate.
  return value.split(/[,，;；。\n!！]|[?？](?=\s*\S)/u).some(clause=>{
    const match=normal.exec(clause);
    if(!match)return false;
    if(/(?:不要|不用|不想|不需要|无需|無需|别|別).{0,12}(?:原价|原價|正常价|正常價)|\b(?:don't|do not|no need to|not interested in)\b.{0,24}\b(?:normal|regular|original|standard|usual)\s+(?:price|rate|fee)/iu.test(clause))return false;
    const before=clause.slice(0,match.index);
    const after=clause.slice(match.index+match[0].length).trim();
    return /(?:\b(?:how much|what(?:'s| is| are)?|tell me|may i know|can i know|could you (?:tell|share)|berapa|nak tahu|boleh tahu)\b|请问|請問|想知道|想了解)\s*.{0,55}$/iu.test(before)||
      /^(?:(?:is|are|would be|please|多少钱|多少錢|几多钱|幾多錢|多少|呢|吗|嗎|how much|berapa)\s*)*[?？]\s*$|^(?:how much|多少钱|多少錢|几多钱|幾多錢|多少|berapa|呢|吗|嗎)\s*[?？]?\s*$/iu.test(after);
  });
}

// A standing regular rate is a service fact, not the normal/reference amount
// printed on an old offer. Accept only one explicitly labelled configured rate.
function configuredRegularRate(service) {
  const value=String(service?.priceRange||"").normalize("NFKC").trim();
  const match=/^(?:(?:normal|regular|standard|usual)\s+(?:price|rate|fee)|正常[价價](?:格)?|正[价價]|harga\s+(?:biasa|normal))\s*[:：]?\s*(?:RM|MYR)\s*([1-9]\d{0,5}|\d{1,3}(?:,\d{3})+)(?:\.00)?(?:\s*(?:per\s+(?:session|treatment)|\/\s*(?:session|treatment)|每次))?(?:\s*;\s*(?:promotional amount from active promotions|any current First Trial price or promotional gift must come from active promotions))?$/iu.exec(value);
  if(!match)return null;
  const amount=Number(match[1].replace(/,/gu,""));
  return Number.isSafeInteger(amount)&&amount>0&&amount<=999999?"RM"+amount:null;
}

// Only explicit later-session questions qualify; generic "per session" before
// a trial may still be asking about the initial offer. Never infer regular
// pricing just from the model's subsequent_session classification.
function explicitLaterUnitPriceQuestion(text){
  const value=String(text||"").normalize("NFKC").trim();
  const later=/(?:第\s*[二兩两2]\s*(?:次|回)|(?:下次|下一次|续做|續做|后续|後續|之后|之後|往后|往後)|\b(?:second|subsequent|repeat|next|later|follow-up)\s+(?:session|visit|treatment)|\bafter\s+(?:the\s+)?(?:first\s+)?(?:session|visit|treatment|trial|promotion|promo)|\b(?:kali|sesi|rawatan)\s+(?:kedua|seterusnya)|\bselepas\s+(?:sesi\s+|rawatan\s+)?(?:percubaan|trial|pertama|promosi)\b)/iu;
  return value.length<=180&&later.test(value)&&hasExplicitPriceRequest(value)&&
    !TOPIC_RESET.test(value)&&!require("./customerEnquiryEvidence").hasDeclinedCommercialEnquiry(value)&&
    !/(?:配套|套餐|组合|組合|\b(?:package|pakej|bundle|combo|discount|voucher|deposit|refund|booking fee|cancellation fee)\b|折扣|优惠券|優惠券|订金|訂金|定金|押金|退款|(?:不要|不想|不用|无需|無需).{0,15}(?:价|價|钱|錢|收费)|\b(?:don't|do not|no need to)\b.{0,30}\b(?:price|cost|fee|rate)\b)/iu.test(value)&&
    !require("./verifiedPriceReply").hasAdditionalPriceFallbackQuestion(value);
}

// Full-course pricing can disclose a configured regular unit rate without
// a trial card, provided the current or recent customer-selected service
// is independently verified and no competing treatment or quote intervenes.
// It never multiplies a unit rate into a package total.
function configuredSessionUnit(service){
  return /(?:per\s+(?:session|treatment)|\/\s*(?:session|treatment)|每次)/iu.test(String(service?.priceRange||""));
}
function fullCoursePriceQuestion(text){
  const value=String(text||"").normalize("NFKC").trim();
  return /^(?:请问|請問)?\s*(?:(?:如果|那|那么|那麼)(?:是)?)?\s*(?:平时|平時|正常|普通)?\s*(?:(?:脉冲波|脈衝波|脉冲能量波|脈衝能量波)(?:调理|調理|护理|護理)?(?:的)?\s*)?(?:整个|整個|完整|全套)(?:疗程|療程)(?:配套|套餐)?(?:的)?\s*(?:多少(?:钱|錢)|价钱多少|價格多少|价格多少|收费多少|收費多少)[?？。!！\s]*$/u.test(value)||
    /^(?:please\s+)?(?:how\s+much\s+(?:is|does)\s+|what(?:'s| is)\s+(?:the\s+)?(?:total\s+)?(?:price|cost)\s+(?:of|for)\s+)(?:the\s+|a\s+)?(?:full|complete|whole)\s+(?:pulse\s+wave\s+)?(?:course|treatment\s+package|package)(?:\s+(?:for|of)\s+pulse\s+wave)?(?:\s+cost)?[?!.\s]*$/iu.test(value)||
    /^(?:boleh\s+tahu\s+)?berapa\s+(?:harga|kos|caj)\s+(?:pakej|kursus|rawatan)\s+(?:penuh|lengkap|keseluruhan)(?:\s+(?:untuk\s+)?(?:pulse\s+wave|gelombang\s+denyutan))?[?!.\s]*$/iu.test(value);
}
function conflictingRegularStaffPrice({conversationHistory,service,candidates,rate,trial,sharedCampaignEvidence=new Map(),now}){
  const {scanMyrAmounts}=require("./myrAmountClaims");
  const {matchingTrialImage}=require("./neutroPriceContinuity");
  const amount=Number(rate.slice(2));
  for(const turn of conversationHistory){
    if(!isVerifiedStaffTurn(turn)||!Number.isFinite(turn.pricingCreatedAtMs)||
      now-turn.pricingCreatedAtMs<0||now-turn.pricingCreatedAtMs>24*3600000)continue;
    // A verified campaign card for this service is an offer, not a regular quote.
    if(sharedCampaignEvidence.get(turn)?.includes(service.name))continue;
    if(service.name==="脉冲波调理"&&configuredRegularRate(service)&&matchingTrialImage(turn,trial))continue;
    const copy=pricingMessageText(turn);
    const mentioned=findServicesInText(copy,candidates);
    if(mentioned.length&&!mentioned.includes(service.name))continue;
    if(scanMyrAmounts(copy).some(m=>m.amount!==amount))return true;
  }
  return false;
}
function pulseCourseRegularReply({customerText,conversationHistory,services,serviceAliases,promotions,staffPriceConflict,language,now}){
  if(!fullCoursePriceQuestion(customerText)||staffPriceConflict||hasClinicalMediaRisk(customerText))return null;
  const turns=Array.isArray(conversationHistory)?conversationHistory:[];
  const last=turns.at(-1);
  if(last?.role!=="user"||pricingMessageText(last).trim()!==String(customerText).trim())return null;
  const service=services.find(s=>s.name==="脉冲波调理"),rate=configuredRegularRate(service);
  const {pulseTrial,matchingTrialImage}=require("./neutroPriceContinuity");
  const trial=pulseTrial(promotions,now);
  if(!rate||!configuredSessionUnit(service))return null;
  const candidates=serviceCandidates(services,serviceAliases);
  const treatmentNames=text=>[...new Set(findServicesInText(text,candidates))].filter(n=>!NON_TREATMENT_ANCHOR_PATTERN.test(n));
  const currentNames=treatmentNames(customerText);
  if(currentNames.some(n=>n!==service.name)||
     conflictingRegularStaffPrice({conversationHistory:turns,service,candidates,rate,trial,now}))return null;
  let start=turns.length, newer=now+60000;
  while(start>0){
    const at=turns[start-1]?.pricingCreatedAtMs;
    if(!Number.isFinite(at)||at>newer)return null;
    if(at<now-MAX_SESSION_AGE_MS)break;
    newer=at;start--;
  }
  const recent=turns.slice(start);
  if(!recent.length||!isRecentPricingThread(recent,0,now))return null;
  // A fresh explicit name is stronger than an old recommendation, even
  // before the first trial is advertised. Earlier clinical evidence remains
  // a veto. A generic course question still needs a fresh customer anchor.
  const directlyNamed=currentNames.length===1&&currentNames[0]===service.name;
  let selected=directlyNamed?recent.length-1:-1;
  for(let i=recent.length-2;i>=0;i--){
    const t=recent[i],copy=pricingMessageText(t);
    if(t.role!=="user")continue;
    if(hasClinicalMediaRisk(copy)||TOPIC_RESET.test(copy)||require("./attentionTriggers").checkKeywordTriggers(copy))return null;
    const names=[...new Set(findServicesInText(copy,candidates))].filter(n=>!NON_TREATMENT_ANCHOR_PATTERN.test(n));
    if(names.length){
      if(directlyNamed&&names.every(n=>n!==service.name))break;
      if(names.length!==1||names[0]!==service.name||
         !/(?:有兴趣|有興趣|想了解|想咨询|想諮詢|想做|感兴趣|感興趣|\b(?:interested|want to know|would like to know|berminat)\b)/iu.test(copy)||
         /(?:不想|不要|不考虑|不考慮|没兴趣|沒興趣|不是|拒绝|拒絕|\b(?:not interested|don't want|do not want|no interest|tak nak|tidak mahu)\b)/iu.test(copy))return null;
      selected=i;break;
    }
    if(!/^(?:全身(?:吧|呢)?|整体|整體|都有|如果疗程的话是怎么算|如果療程的話是怎麼算)[?？。!！\s]*$/u.test(copy.trim())&&!directlyNamed)return null;
  }
  if(selected<0||recent.some(t=>t.role==="user"&&hasClinicalMediaRisk(pricingMessageText(t))))return null;
  const after=recent.slice(selected+1,-1);
  const matching=t=>matchingTrialImage(t,trial)&&(!t.verifiedOutboundImageUrl||t.verifiedOutboundImageUrl===trial.imageUrl);
  if(after.some(t=>{
    if(isVerifiedStaffTurn(t))return !matching(t);
    if(t.role!=="assistant")return false;
    const copy=pricingMessageText(t);
    const named=treatmentNames(copy);
    // An exact delivered first-trial text/caption is scope evidence, not
    // permission to reissue the trial or derive a package price.
    const trialText=trial&&t.pricingDeliveredBotMessage&&
      (require("./neutroPriceContinuity").matchesTrialCaption(copy,trial)||
       named.length===1&&named[0]===service.name&&
       /^(?:Pulse Wave(?: treatment)?|脉冲波调理)\s*(?:First[ -]*Trial|首次体验)\s*[:：]?\s*(?:RM|MYR)\s*\d+[.。!！\s]*$/iu.test(copy)&&
       require("./myrAmountClaims").scanMyrAmounts(copy).length===1&&
       require("./myrAmountClaims").scanMyrAmounts(copy)[0].amount===trial.pricing.offer);
    if(trialText&&(!t.verifiedOutboundImageUrl||t.verifiedOutboundImageUrl===trial.imageUrl))return false;
    return !t.pricingDeliveredBotMessage||named.some(n=>n!==service.name)||
      /(?:RM|MYR)\s*\d/iu.test(copy)||
      /(?:另外|其他|独立|另一个|还有|也有|配套|套餐).{0,30}(?:疗程|療程|调理|調理|护理|護理)/iu.test(copy);
  }))return null;
  const en=/^en/iu.test(language),ms=/^ms/iu.test(language);
  return {treatment:service.name,mode:"regular_quote",coursePricePending:true,reply:en?
    "The regular price for Pulse Wave is "+rate+" per session. The total price and number of sessions for a full course need to be confirmed by the clinic.":ms?
    "Harga biasa Pulse Wave ialah "+rate+" setiap sesi. Jumlah harga dan bilangan sesi untuk pakej penuh perlu disahkan oleh pihak pusat.":
    "脉冲波调理的正常单次价格是 "+rate+" 😊 完整疗程的次数和配套总价需要由门店同事确认，不能直接按单次价格推算哦。"};
}

// Reuse the existing verified treatment decision or existing customer-history
// resolver. This is text-only: a regular question never licenses trial media.
// A missing/conflicting rate is a business-information review, not takeover.
function resolveRegularPriceReply({customerText,conversationHistory=[],services=[],serviceAliases=[],
  promotions=[],approvedDecision=null,staffPriceConflict=false,draft="",language="zh",now=Date.now()}={}) {
  if(fullCoursePriceQuestion(customerText))return pulseCourseRegularReply({customerText,conversationHistory,services,serviceAliases,promotions,staffPriceConflict,language,now});
  const normalQuestion=isExplicitNormalPriceQuestion(customerText);
  const laterUnit=!normalQuestion&&explicitLaterUnitPriceQuestion(customerText);
  if((!normalQuestion&&!laterUnit)||hasClinicalMediaRisk(customerText))return null;
  // The exact trial caption names a complimentary moxa gift. It does not
  // change the customer-selected treatment into a second paid service.
  const {pulseTrial,matchesTrialCaption,matchingTrialImage}=require("./neutroPriceContinuity");
  const trial=pulseTrial(promotions,now);
  const history=trial?conversationHistory.map(t=>{
    // Project the exact verified staff trial card into context evidence only.
    // Do not change actual ownership or the original history used for conflicts.
    if(configuredRegularRate(services.find(s=>s.name==="脉冲波调理"))&&matchingTrialImage(t,trial))
      return {role:"assistant",pricingCreatedAtMs:t.pricingCreatedAtMs,pricingDeliveredBotMessage:true,content:"脉冲波调理 First Trial RM"+trial.pricing.offer};
    if(t.role!=="assistant"||!t.pricingDeliveredBotMessage||isVerifiedStaffTurn(t))return t;
    const copy=pricingMessageText(t).trim();
    if(matchesTrialCaption(copy,trial))return {...t,pricingCreatedAtMs:t.pricingCreatedAtMs,content:"脉冲波调理 First Trial RM"+trial.pricing.offer};
    // The clinic introduction lists postpartum posture as a concern.
    // Preserve separate postpartum treatment offers as conflicting evidence.
    if(copy.includes("脉冲波调理")&&copy.includes("产后体态护理及日常养生")&&!/配套|套餐|另外|RM/i.test(copy))
      return {...t,pricingCreatedAtMs:t.pricingCreatedAtMs,content:copy.replace(/产后体态护理/gu,"体态护理")};
    return t;
  }):conversationHistory;
  // Keep the authenticated staff card intact. It can confirm the topic of
  // either individual facial treatment, but cannot independently select one.
  // Reuse the same active campaign verifier as the staff conflict guard.
  const sharedCampaignEvidence=new Map();
  const shared=history.some(isVerifiedStaffTurn)?require("./verifiedPriceReply").verifiedSharedFacialOffer(promotions,now):null;
  if(shared){
    const individual=shared.services.filter(name=>name!==shared.treatment);
    const {matchesDeliveredSharedCampaignImage}=require("./neutroComboOfferReply");
    for(const turn of history){
      const at=turn?.pricingCreatedAtMs;
      if(isVerifiedStaffTurn(turn)&&Number.isFinite(at)&&at<=now&&now-at<=24*3600000&&
         matchesDeliveredSharedCampaignImage(turn,promotions,now))
        sharedCampaignEvidence.set(turn,individual);
    }
  }
  const context=resolveRepeatVisitPriceReply({customerText,conversationHistory:history,services,serviceAliases,
    language,now,modelPricingStage:"subsequent_session",allowDirectNamedService:true,sharedCampaignEvidence});
  const candidates=serviceCandidates(services,serviceAliases);
  const named=[...new Set(findServicesInText(customerText,candidates))].filter(name=>!NON_TREATMENT_ANCHOR_PATTERN.test(name));
  const sharedApproval=sharedCampaignEvidence.size&&shared.services.includes(approvedDecision?.treatment);
  const contextualTreatment=sharedCampaignEvidence.size
    ? (context?.treatment||(!sharedApproval?approvedDecision?.treatment:null))
    : (approvedDecision?.treatment||context?.treatment);
  const treatment=named.length===1?named[0]:named.length===0?(contextualTreatment||null):null;
  const service=services.find(s=>s.name===treatment);
  // Package reference prices are not standalone treatment rates; do not
  // substitute one for the other. Competing service evidence is ambiguous.
  const scoped=approvedDecision?.prices?.some(p=>p.name!=="Main offer")||
    /(?:\b(?:package|pakej|bundle|combo)\b|配套|套餐|组合|組合)/iu.test(customerText);
  // With a shared card, insist on an actual customer selection rather than
  // letting an approved promotional decision choose one of the two treatments.
  const verifiedIdentity=Boolean(service && (context?.treatment===treatment ||
    (!sharedApproval&&approvedDecision?.treatment===treatment)));
  let rate=!staffPriceConflict&&!scoped&&verifiedIdentity&&approvedDecision?.pendingClinicalContinuation!==true&&
    approvedDecision?.clinicalHistory!==true?configuredRegularRate(service):null;
  if(!laterUnit&&!rate&&!service?.priceRange&&treatment==="脉冲波调理"&&verifiedIdentity&&!staffPriceConflict&&!scoped&&
     !approvedDecision?.pendingClinicalContinuation&&!approvedDecision?.clinicalHistory){
    const normal=trial?.pricing.normal;
    if(Number.isSafeInteger(normal)&&normal>trial.pricing.offer&&normal<=999999)rate="RM"+normal;
  }
  // A recent human quote for this same treatment is authoritative evidence
  // of a potential conflict even if the model marked "subsequent_session".
  if(rate&&conflictingRegularStaffPrice({conversationHistory,service,candidates,rate,trial,sharedCampaignEvidence,now}))rate=null;
  // Keep existing unknown-rate and package-handoff behaviour for newly
  // recognized later-session wording; do not take over with a bare refusal.
  if(laterUnit&&!rate)return null;
  const locale=String(language).slice(0,2).toLowerCase();
  if(!rate) return {treatment,mode:"information_review",
    reply:locale==="en"?"The regular price needs to be confirmed by our clinic team first 😊":
      locale==="ms"?"Harga biasa perlu disahkan oleh pihak pusat dahulu ya 😊":"正常收费需要由门店同事先确认哦 😊"};
  const {localizedPriceServiceName,preserveVerifiedModelQuote}=require("./verifiedPriceReply");
  const display=localizedPriceServiceName(treatment,locale);
  if(laterUnit){
    const perSession=configuredSessionUnit(service);
    const label=locale==="en"?(perSession?" per session":""):locale==="ms"?(perSession?" setiap sesi":""):"";
    return {treatment,mode:"regular_quote",reply:locale==="en"?
      "The regular price for "+display+" is "+rate+label+". The clinic can confirm any specific follow-up or package rates.":
      locale==="ms"?"Harga biasa untuk "+display+" ialah "+rate+label+". Pihak pusat boleh mengesahkan harga sesi susulan atau pakej tertentu.":
      display+(perSession?"的正常单次价格是 ":"的正常价格是 ")+rate+" 😊 如有后续护理或配套优惠，门店可以再确认具体收费哦。"};
  }
  const perSession=configuredSessionUnit(service);
  const original=String(draft||"").trim();
  // Normalize only the explicitly regular-price label for the existing
  // bounded quote validator; keep the original wording when it validates.
  const regularLabel=/(?:\b(?:normal|regular|standard|usual)\s+(?:price|rate|fee)\b|正常[价價](?:格)?|正[价價]|\bharga\s+(?:biasa|normal)\b)/iu;
  const validation=original.replace(display,treatment).replace(regularLabel,locale==="zh"?"价格":locale==="ms"?"harga":"price");
  const natural=regularLabel.test(original)&&
    (!perSession||/(?:per\s+(?:session|treatment)|each\s+session|setiap\s+sesi|每次|单次|單次)/iu.test(original))&&
    !/(?:\b(?:promo(?:tional)?|trial|offer|voucher|discount|not|maybe|approximately)\b|首次|优惠|優惠|折扣|不是|不确定|不確定|大概|可能|[?？])/iu.test(original)&&
    preserveVerifiedModelQuote({reply:validation,treatment,prices:[{name:"Main offer",price:rate}],firstTrialQuote:false});
  return {treatment,mode:"regular_quote",reply:natural?original:
    locale==="en"?"The regular price for "+display+" is "+rate+(perSession?" per session":"")+" 😊":
    locale==="ms"?"Harga biasa untuk "+display+" ialah "+rate+(perSession?" setiap sesi":"")+" 😊":display+(perSession?" 的正常单次价格是 ":" 的正常价格是 ")+rate+" 😊"};
}

function hasExplicitSubsequentPriceEvidence(text) {
  const value=String(text||"").trim();
  return SECOND_VISIT.test(value) && PRICE_WORDS.test(value) && hasExplicitPriceRequest(value);
}

function resolveRepeatVisitPriceReply({
  customerText, conversationHistory = [], services = [], serviceAliases = [],
  language = "zh", now = Date.now(), allowDirectNamedService = false,
  modelPricingStage = null, sharedCampaignEvidence = new Map(),
} = {}) {
  const current = String(customerText || "").trim();
  // Model classification helps with natural paraphrases, but cannot authorize a
  // price or treatment. All existing customer/staff/time checks still apply.
  const laterSessionIntent = SECOND_VISIT.test(current) ||
    modelPricingStage === "subsequent_session";
  if (!current || !laterSessionIntent || !PRICE_WORDS.test(current) ||
      !hasExplicitPriceRequest(current) || TOPIC_RESET.test(current) ||
      hasClinicalMediaRisk(current)) return null;

  const turns = (Array.isArray(conversationHistory) ? conversationHistory : [])
    .filter(turn => turn?.role === "user" || turn?.role === "assistant");
  if (!turns.length || turns.at(-1)?.role !== "user" ||
      pricingMessageText(turns.at(-1)).trim() !== current ||
      !Number.isFinite(turns.at(-1)?.pricingCreatedAtMs) ||
      turns.at(-1).pricingCreatedAtMs > now + 60_000 ||
      now - turns.at(-1).pricingCreatedAtMs > MAX_SESSION_AGE_MS ||
      turns.some(turn => (isVerifiedStaffTurn(turn) && !sharedCampaignEvidence.has(turn)) ||
        (turn.role === "user" && hasClinicalMediaRisk(pricingMessageText(turn))))) return null;

  const candidates = serviceCandidates(services, serviceAliases);
  // General 1-on-1 assessment invitations are not competing paid treatments.
  const treatmentMentions = value => findServicesInText(value, candidates)
    .filter(name => !NON_TREATMENT_ANCHOR_PATTERN.test(name));
  // Only Neutro opts into direct customer-named repeat-session detection.
  // Other clinics keep their established contextual handling.
  const currentServices = [...new Set(treatmentMentions(current))];
  if (currentServices.length > 1 || (currentServices.length && !allowDirectNamedService)) return null;
  const earlier = turns.slice(0, -1);
  let selected = currentServices[0] || null;
  let selectionAt = -1;
  for (let index = selected ? -1 : earlier.length - 1; index >= 0; index--) {
    const turn = earlier[index];
    if (turn.role !== "user") continue;
    const text = pricingMessageText(turn).trim();
    if (TOPIC_RESET.test(text)) return null;
    const names = [...new Set(treatmentMentions(text))];
    if (names.length > 1) return null;
    if (names.length === 1) {
      selected = names[0];
      selectionAt = index;
      break;
    }
  }
  if (!selected || [...sharedCampaignEvidence.values()].some(names=>!names.includes(selected))) return null;
  // Contextual replies need both a recent customer-authored selection and a
  // matching accepted assistant turn. Current explicit naming is sufficient
  // on its own and does not require a previous bot to have repeated the name.
  if (selectionAt === -1) {
    const locale = String(language || "").toLowerCase();
    const reply = locale.startsWith("ms")
      ? "Saya faham, anda bertanya tentang caj sesi kedua untuk " + selected +
        " 😊 Harga percubaan pertama tidak semestinya sama dengan sesi seterusnya. Saya perlu minta staf pusat sahkan harga sebenar supaya tidak beri maklumat yang salah."
      : locale.startsWith("en")
        ? "You're asking about the second session of " + selected +
          " 😊 The first-trial offer may differ from subsequent-session pricing. I'll need our team to confirm the actual amount so I don't give you an incorrect quote."
        : "明白～你问的是" + selected +
          "第一次体验之后，第二次继续护理的收费对吗？😊\n首次体验优惠不一定适用于第二次，后续收费需要由门店同事确认，避免给你错误的价格。";
    return { treatment: selected, reply };
  }
  const selectedAt = earlier[selectionAt].pricingCreatedAtMs;
  // In real returning conversations a customer may have named the treatment
  // yesterday yet received a NEW First Trial quote minutes ago. A model
  // observation alone cannot carry that old treatment forward. Require both
  // independently timestamped customer selection and a recent assistant quote.
  const subsequent = earlier.slice(selectionAt + 1);
  const verifiedRecentTrialQuote = modelPricingStage === "subsequent_session" &&
    subsequent.some(turn => turn.role === "assistant" &&
      !sharedCampaignEvidence.has(turn) && Number.isFinite(turn.pricingCreatedAtMs) &&
      now - turn.pricingCreatedAtMs >= 0 &&
      now - turn.pricingCreatedAtMs <= MAX_SESSION_AGE_MS &&
      /(?:First[\s-]*Trial|首次体验|首次體驗|体验优惠|體驗優惠|体验价|體驗價)/iu.test(pricingMessageText(turn)) &&
      /\b(?:RM|MYR)\s*[1-9]\d+/iu.test(pricingMessageText(turn)) &&
      treatmentMentions(pricingMessageText(turn)).includes(selected));
  const extendedTimestampProof = Number.isFinite(selectedAt) &&
    selectedAt <= now + 60_000 && now - selectedAt <= 72 * 3600_000 &&
    turns.slice(selectionAt).every((turn, index, scoped) =>
      Number.isFinite(turn.pricingCreatedAtMs) &&
      turn.pricingCreatedAtMs >= selectedAt &&
      turn.pricingCreatedAtMs <= now + 60_000 &&
      (index === 0 || turn.pricingCreatedAtMs >= scoped[index - 1].pricingCreatedAtMs));
  const extendedContext = verifiedRecentTrialQuote && extendedTimestampProof;
  if (!isRecentPricingThread(turns, selectionAt, now) && !extendedContext) return null;
  if (!Number.isFinite(selectedAt) ||
      (now - selectedAt > MAX_SESSION_AGE_MS && !extendedContext)) return null;

  // Customer-authored selection AND an actual matching bot reply are required.
  // The ad name, lead CRM label and model-generated treatment label alone
  // cannot establish which repeat-visit price the customer means.
  if (!subsequent.some(turn => turn.role === "assistant" &&
      (sharedCampaignEvidence.get(turn)?.includes(selected) ||
       treatmentMentions(pricingMessageText(turn)).includes(selected)))) return null;
  if (subsequent.some(turn => turn.role === "user" &&
      treatmentMentions(pricingMessageText(turn))
        .some(name => name !== selected))) return null;
  if (subsequent.some(turn => turn.role === "assistant" && !sharedCampaignEvidence.has(turn) &&
      treatmentMentions(pricingMessageText(turn))
        .some(name => name !== selected))) return null;

  const locale = String(language || "").toLowerCase();
  const reply = locale.startsWith("ms")
    ? "Saya faham, anda bertanya tentang caj sesi kedua untuk " + selected +
      " 😊 Harga percubaan pertama tidak semestinya sama dengan sesi seterusnya. Saya perlu minta staf pusat sahkan harga sebenar supaya tidak beri maklumat yang salah."
    : locale.startsWith("en")
      ? "You're asking about the second session of " + selected +
        " 😊 The first-trial offer may differ from subsequent-session pricing. I'll need our team to confirm the actual amount so I don't give you an incorrect quote."
      : "明白～你问的是" + selected +
        "第一次体验之后，第二次继续护理的收费对吗？😊\n首次体验优惠不一定适用于第二次，后续收费需要由门店同事确认，避免给你错误的价格。";
  return { treatment: selected, reply };
}

module.exports = { fullCoursePriceQuestion, resolveRepeatVisitPriceReply, hasExplicitSubsequentPriceEvidence, isExplicitNormalPriceQuestion, configuredRegularRate, resolveRegularPriceReply };
