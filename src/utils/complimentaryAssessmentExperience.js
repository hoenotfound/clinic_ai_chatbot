"use strict";
const {isGenericChineseFeeQuestion,isGenericEnglishAmountQuestion}=require("./customerEnquiryEvidence");

// This is an explicit per-clinic business fact, NOT an inference from the
// words "assessment" or "trial". A separate full treatment / First Trial
// session still follows the active promotion and its configured price.
const ASSESSMENT = /(?:体态评估|體態評估|身体评估|身體評估|一对一评估|一對一評估|1\s*[对對]\s*1\s*(?:的)?\s*(?:体态|體態|身体|身體)?\s*评估|評估\s*\+\s*体验|posture\s+assessment|body\s+assessment|1\s*[-–]?\s*(?:to|on)\s*[-–]?\s*1\s+assessment|penilaian\s*(?:postur|badan))/iu;
const FEE_QUESTION = /(?:收费|收費|费用|費用|多少钱|多少錢|价钱|價錢|价格|價格|要钱|要錢|要付|\b(?:no\s+charge|how\s+much|price|cost|charges?|fees?|payment|harga|bayar|berbayar)\b)/iu;
// "Book the free experience next week" is a scheduling request, not a
// question about fees. Only explicit yes/no free-cost questions use this path.
const ASK_IF_FREE = /(?:是不是|是否|会不会|會不會|有沒有|有没有)[^。!?？]{0,65}(?:免费|免費)|(?:免费|免費)(?:的)?\s*(?:吗|嗎|呢|[?？])|\b(?:is|are|was|were|does|do|would|will)\b[^.!?]{0,100}\b(?:free|complimentary)\b|\b(?:free|complimentary)\b\s*[?]|\b(?:percuma|gratis)\b\s*(?:ke|tak|kah|[?？])/iu;
const FULL_TREATMENT = /(?:\b(?:3\s*d|9\s*d|first\s*trial|full\s*(?:session|treatment|trial)|package\s*[a-c]|paid\s*(?:trial|treatment))\b|(?:正式|完整|整套|全套|整个|整個)\s*(?:疗程|療程|护理|護理|体验|體驗)|(?:配套|套餐)\s*[a-cA-C]?(?:\s*(?:价钱|价錢|价格|價格|收费|收費))?)/iu;

// A short, service-free "体验收费吗？" inherits only the *immediately prior*
// customer-named complimentary 1对1评估 + 体验. Never borrow a CRM label,
// advertisement, model inference, staff statement or an older treatment topic.
const INTRO_EXPERIENCE = /(?:体验|體驗|\b(?:introductory\s+)?experience\b|\bsesi\s+(?:pengalaman|pengenalan)\b)/iu;
const SHORT_EXPERIENCE_FEE = /^(?:(?:请问|請問|那个|那個|这个|這個|这次|這次|the|this|that)\s*){0,2}(?:体验|體驗|experience|sesi\s+(?:pengalaman|pengenalan))\s*(?:这个|這個|的|是)?\s*(?:收费|收費|费用|費用|多少钱|多少錢|价钱|價錢|价格|價格|免费|免費|要钱|要錢|要付|(?:is\s+it\s+)?(?:free|complimentary|chargeable|paid)|(?:cost|price|fee|charges?)|harga|bayar|berbayar|percuma|gratis)\s*(?:吗|嗎|呢|啊|呀|不|吗?|ke|tak|kah|[?？。!！])*\s*$/iu;
// Customers frequently ask the same fee question in spoken Chinese or English
// rather than the terse "体验收费吗？" form above. These are deliberately
// anchored fee QUESTIONS about the experience, not booking requests or
// blanket consent to receive offers. Context verification happens below.
const SHORT_CHINESE_EXPERIENCE_FEE =
  /^(?:(?:请问|請問|那|那么|那麼|所以|这个|這個|那个|那個|这次|這次)\s*){0,3}(?:体验|體驗)\s*(?:是|是不是|是否|要|需要|会|會|有|有没有|有沒有)?\s*(?:免费|免費|收费|收費|要钱|要錢|付费|付費|要付费|要付費|多少钱|多少錢|价钱|價錢|价格|價格|费用|費用)\s*(?:的)?\s*(?:吗|嗎|呢|呀|啊|不|[?？。!！])*\s*$/iu;
const SHORT_ENGLISH_EXPERIENCE_FEE =
  /^(?:(?:is|are)\s+(?:(?:the|this|that|your|our)\s+)?(?:(?:introductory|intro)\s+)?experience\s+(?:free|complimentary|chargeable|paid)|(?:does|do|will|would)\s+(?:(?:the|this|that|your|our)\s+)?(?:(?:introductory|intro)\s+)?experience\s+(?:cost\s+(?:anything|money)|(?:have|require)\s+(?:a\s+)?(?:fee|charge|payment))|(?:(?:the|this|that|your|our)\s+)?(?:(?:introductory|intro)\s+)?experience\s+(?:free|complimentary|chargeable|paid|cost\s+(?:anything|money)))\s*[?？.!！]*\s*$/iu;
const STAFF_MESSAGE = /^\[Verified STAFF message\]/u;

function recentIntroAssessmentContext(customerText, conversationHistory) {
  if (![SHORT_EXPERIENCE_FEE, SHORT_CHINESE_EXPERIENCE_FEE, SHORT_ENGLISH_EXPERIENCE_FEE]
    .some((pattern) => pattern.test(customerText))) return false;
  const turns = (Array.isArray(conversationHistory) ? conversationHistory : [])
    .filter((entry) => entry?.role === "user" || entry?.role === "assistant");
  if (!turns.length) return false;
  // Some callers include the current inbound turn; others supply prior turns.
  if (turns.at(-1)?.role === "user" &&
      String(turns.at(-1)?.content || "").normalize("NFKC").trim() === customerText) turns.pop();
  let sawAssistant = false;
  let previousAssistant = null;
  let previousUser = null;
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (turn.role === "assistant") {
      if (STAFF_MESSAGE.test(String(turn.content || "").trim()) ||
          FULL_TREATMENT.test(String(turn.content || ""))) return false;
      if (sawAssistant) return false;
      sawAssistant = true;
      previousAssistant = String(turn.content || "").normalize("NFKC").trim();
      continue;
    }
    previousUser = String(turn.content || "").normalize("NFKC").trim();
    break;
  }
  // The customer either explicitly named the combined free offer, OR the bot
  // immediately offered that exact verified introduction in reply to a real
  // customer. Never infer a free paid trial from a treatment advert, an old
  // conversation, a staff turn, or any 3D/9D/First Trial/package context.
  return Boolean(previousUser && !FULL_TREATMENT.test(previousUser) && (
    (ASSESSMENT.test(previousUser) && INTRO_EXPERIENCE.test(previousUser)) ||
    (previousAssistant && ASSESSMENT.test(previousAssistant) &&
      INTRO_EXPERIENCE.test(previousAssistant))
  ));
}

function isComplimentaryAssessmentFeeQuestion(
  customerText, enabled = false, conversationHistory = []
) {
  const text = String(customerText || "").normalize("NFKC").trim();
  if (enabled !== true || !text || FULL_TREATMENT.test(text)) return false;
  if (ASSESSMENT.test(text) && (FEE_QUESTION.test(text) || ASK_IF_FREE.test(text))) {
    return true;
  }
  return recentIntroAssessmentContext(text, conversationHistory);
}

function complimentaryAssessmentFeeReply(language = "zh") {
  const locale = String(language || "").toLowerCase();
  if (locale.startsWith("ms")) {
    return "Ya 😊 Penilaian postur 1-ke-1 bersama sesi pengalaman pengenalan adalah percuma. Jika kemudian memilih rawatan penuh atau pakej lain, harga rawatan tersebut adalah berasingan.";
  }
  if (locale.startsWith("en")) {
    return "Yes 😊 Our 1-on-1 posture assessment + introductory experience is free. A separate full treatment or paid trial package, if you choose one later, has its own price.";
  }
  return "是的～我们中医师的1对1体态评估 + 体验是免费的 😊 如果之后选择正式疗程或其他付费配套，费用才会另外计算。";
}

// Generic price paraphrases must not become a paid quote if the preceding
// message actually offered a distinct introductory experience. Do not treat
// routine assessment before an established paid treatment as a new offer.
const BARE_ASSESSMENT_PRICE = /^(?:(?:请问|請問|nak\s+tahu)\s*)?(?:how\s+much|price|cost|harga|berapa|brapa|brp|berapa\s+ya|多少钱|多少錢|几多钱|幾多錢|几钱|幾錢|价钱|價錢|价格|價格|价位|價位)[\s?？。.!！]*$/iu;
const EXTENDED_ASSESSMENT_PRICE = /^(?:(?:那样|那樣|那么|那麼|那|所以|请问|請問|想问|想問)\s*){0,3}(?:价钱|價錢|价格|價格|价位|價位|收费|收費|费用|費用)(?:\s*(?:方面|是|要|大概|多少|几多|幾多|如何|怎么|怎麼|算|呢|吗|嗎|呀|啊)){0,6}[\s?？。.!！]*$|^(?:(?:and|so|may i ask|please)\s+)?(?:what(?:'s| is)\s+(?:the\s+)?(?:price|cost|fee)|how much (?:is it|does it cost)|(?:price|cost|fee)\s+(?:please|then)|berapa\s+(?:harga|kos|bayaran)(?:nya)?|harga(?:nya)?\s+berapa)[\s?？。.!！]*$/iu;
const DISTINCT_INTRO_OFFER = /(?:免费|免費|complimentary|\bfree\b|percuma|(?:评估|評估|assessment|penilaian)\s*(?:\+|＋|加|和|与|與|及|and|bersama)\s*(?:(?:入门|入門|初步)?(?:体验|體驗)|(?:(?:introductory|intro)\s+)?experience|sesi\s+(?:pengalaman|pengenalan))|正式(?:疗程|療程|护理|護理|调理|調理)|full\s+treatment|rawatan\s+penuh|另(?:外)?收[费費]|priced separately|harga berasingan)/iu;
function extendedFeeQuestion(current){return EXTENDED_ASSESSMENT_PRICE.test(current)||isGenericChineseFeeQuestion(current)||isGenericEnglishAmountQuestion(current);}
function genericIntroPriceReference(current,answer){
  return BARE_ASSESSMENT_PRICE.test(current) ||
    (extendedFeeQuestion(current) && DISTINCT_INTRO_OFFER.test(answer));
}

// A bare price question immediately after a delivered introductory offer
// can refer to the assessment rather than to an earlier paid treatment.
// A generic automated reminder may bridge an explicitly customer-selected
// paid topic, as before; it cannot independently establish a paid topic.
// A repeated amount question after an unanswered price enquiry is still
// about the same assessment offer. Only cross delivered, neutral booking
// nudges; never cross a new service, actual quote, staff turn or topic change.
function assessmentPriceReferenceTurns(current,conversationHistory,now){
  const turns=Array.isArray(conversationHistory)?conversationHistory:[];
  if(!isGenericEnglishAmountQuestion(current))return turns;
  const {isRecentPricingThread,isVerifiedStaffTurn,pricingMessageText}=require("./priceFollowUpContext");
  let end=turns.length-1;
  for(let count=0;count<2&&end>=3;count++){
    const bot=turns[end-1],prior=turns[end-2];
    if(bot?.role!=="assistant"||bot.pricingDeliveredBotMessage!==true||
       bot.verifiedOutboundImageUrl||isVerifiedStaffTurn(bot)||
       prior?.role!=="user"||!isGenericEnglishAmountQuestion(pricingMessageText(prior))||
       !isRecentPricingThread(turns,end-2,now)||
       !/^(?:hi[!.,\s]*)?(?:would you prefer (?:checking availability for|coming on|a)|would (?:a )?(?:weekday|weekend)|which (?:day|time)|(?:are|is) (?:weekdays?|weekends?))[^.!?\n]{0,90}\?[😊\s]*$/iu.test(pricingMessageText(bot).trim()))break;
    end-=2;
  }
  return end===turns.length-1?turns:[...turns.slice(0,end),turns.at(-1)];
}
// A configured introductory assessment is distinct from a paid trial, even
// when both are discussed in one established treatment conversation.
function verifiedRoutineAssessmentPriceService({customerText,conversationHistory=[],services=[],serviceAliases=[],enabled=false,now=Date.now()}={}){
  if(!enabled||!(isGenericEnglishAmountQuestion(customerText)||isGenericChineseFeeQuestion(customerText)||BARE_ASSESSMENT_PRICE.test(String(customerText||"").trim())))return null;
  const current=String(customerText||"").normalize("NFKC").trim();
  const turns=assessmentPriceReferenceTurns(current,conversationHistory,now);
  const preceding=turns.at(-2),last=turns.at(-1);
  const {isVerifiedRoutineAssessmentStep,isNamedRoutineAssessmentStep,isVerifiedStaffTurn,pricingMessageText,assistantIntroducesCompetingPaidService,isRecentPricingThread}=require("./priceFollowUpContext");
  const {serviceCandidates,findServicesInText}=require("./conversationPromptContext");
  const candidates=serviceCandidates(services,serviceAliases);
  if(last?.role!=="user"||pricingMessageText(last).normalize("NFKC").trim()!==current||
     !ASSESSMENT.test(pricingMessageText(preceding))||!INTRO_EXPERIENCE.test(pricingMessageText(preceding)))return null;
  const namedStep=isNamedRoutineAssessmentStep(preceding,candidates,turns.at(-3),services,serviceAliases);
  if(namedStep&&isRecentPricingThread(turns,turns.length-3,now))return namedStep;
  // A preliminary assessment may mention the chosen treatment again, or
  // refer to the customer's postpartum interval. Neither is a new offer.
  // Verify the customer-selected service and today's delivered discussion
  // directly, including readable same-service staff assistance.
  if(preceding?.role!=="assistant"||preceding.pricingDeliveredBotMessage!==true||
    preceding.verifiedOutboundImageUrl||isVerifiedStaffTurn(preceding))return null;
  const answer=pricingMessageText(preceding);
  const {isSeparateAssessmentOffer,isVerifiedSameServiceStaffBridge}=require("./priceFollowUpContext");
  const {safeServiceFromCustomer,hasTreatmentPriceContent}=require("./initialOfferReplyGuard");
  const {hasClinicalMediaRisk}=require("./aiReviewPolicy");
  if(isSeparateAssessmentOffer(answer)||hasTreatmentPriceContent(answer)||
    /(?:免费|免費|另(?:外)?收[费費]|正式(?:疗程|療程)|\b(?:free|complimentary|separately|standalone)\b)/iu.test(answer))return null;
  const preliminary=/(?:中医师|中醫師|治疗师|治療師).{0,20}先.{0,35}(?:体态|體態|身体|身體)(?:评估|評估).{0,12}(?:体验|體驗)/iu.test(answer)&&
    /(?:了解|看看|再看|再根据|再根據).{0,45}(?:情况|情況|状态|狀態|体态|體態|调理|調理|适合|適合)/u.test(answer);
  if(!isVerifiedRoutineAssessmentStep(preceding,candidates)&&!preliminary)return null;
  // Only a bare time-since-childbirth statement, not "产后调理", is a concern.
  const elapsedPostpartum=/^(?:产后|產後)\s*(?:[一二两兩三四五六七八九十\d]+)\s*(?:年|个月|個月)(?:多|半|左右)?(?=$|[\s，,。.!！?？是])/u;
  const withoutElapsed=copy=>copy.replace(elapsedPostpartum," ");
  const floor=Math.max(0,turns.length-30);
  for(let i=turns.length-3;i>=floor;i--){
    const t=turns[i],copy=pricingMessageText(t).trim();
    if(!Number.isFinite(t?.pricingCreatedAtMs)||t.pricingCreatedAtMs<now-3*3600000||!copy)return null;
    if(t.role!=="user")continue;
    if(typeof t.content!=="string"||hasClinicalMediaRisk(copy)||
      /(?:不要|不想做|换个|換個|改做|退订|退訂|其他疗程|其他療程|\b(?:switch|instead|stop|unsubscribe)\b)/iu.test(copy))return null;
    // A timing statement may be interpreted as such only if an earlier
    // customer choice and delivered matching treatment establish the topic.
    if(elapsedPostpartum.test(copy)&&!findServicesInText(withoutElapsed(copy),candidates).length)continue;
    const names=findServicesInText(copy,candidates);
    if(!names.length)continue;
    const selected=safeServiceFromCustomer(copy,services,serviceAliases)?.name;
    if(!selected||selected==="1对1体态评估"||names.some(n=>n!==selected)||
      !isRecentPricingThread(turns,i,now))return null;
    const after=turns.slice(i+1,-1);
    const namesFor=copy=>findServicesInText(selected==="骨盆调理"?withoutElapsed(copy):copy,candidates);
    const lastNames=namesFor(answer);
    if(lastNames.some(n=>n!==selected&&n!=="1对1体态评估"))return null;
    if(!after.some((a,index)=>index<after.length-1&&a.role==="assistant"&&a.pricingDeliveredBotMessage===true&&
      !a.verifiedOutboundImageUrl&&!isVerifiedStaffTurn(a)&&namesFor(pricingMessageText(a)).includes(selected)))continue;
    if(after.some((a,index)=>{
      const copy=pricingMessageText(a);
      if(a.role==="user")return typeof a.content!=="string"||hasClinicalMediaRisk(copy)||
        namesFor(copy).some(n=>n!==selected)||
        /(?:不要|不想做|换个|換個|改做|退订|退訂|其他疗程|其他療程|\b(?:switch|instead|stop|unsubscribe)\b)/iu.test(copy);
      if(isVerifiedStaffTurn(a))return !isVerifiedSameServiceStaffBridge(a,selected,candidates);
      if(a.role!=="assistant"||a.pricingDeliveredBotMessage!==true)return true;
      // The latest verified routine assessment is part of the existing paid
      // treatment discussion. Other competing treatments still fail closed.
      if(index===after.length-1)return false;
      return assistantIntroducesCompetingPaidService(a,selected,candidates);
    }))return null;
    return selected;
  }
  return null;
}
function complimentaryAssessmentPriceNote(language="zh"){
  const locale=String(language||"").toLowerCase();
  return locale.startsWith("en")?"The 1-on-1 posture assessment + introductory experience is free."
    :locale.startsWith("ms")?"Penilaian postur 1-ke-1 + sesi pengenalan adalah percuma."
    :"1对1体态评估 + 体验是免费的。";
}
function unresolvedIntroAssessmentPriceReference({customerText,conversationHistory=[],services=[],serviceAliases=[],enabled=false,now=Date.now()}={}){
  if(!enabled)return false;
  const current=String(customerText||"").normalize("NFKC").trim();
  if(!BARE_ASSESSMENT_PRICE.test(current) && !extendedFeeQuestion(current))return false;
  const turns=assessmentPriceReferenceTurns(current,conversationHistory,now);
  const last=turns.at(-1), preceding=turns.at(-2);
  if(last?.role!=="user" || String(last.content||"").normalize("NFKC").trim()!==current ||
     preceding?.role!=="assistant" || preceding.pricingStaffAuthored===true ||
     STAFF_MESSAGE.test(String(preceding.content||"").trim()) || preceding.verifiedOutboundImageUrl ||
     !(preceding.pricingDeliveredBotMessage===true || preceding.pricingDeliveredAssessmentFollowUp===true))return false;
  const answer=String(preceding.content||"");
  const {isRecentPricingThread,isSeparateAssessmentOffer}=require("./priceFollowUpContext");
  if(!ASSESSMENT.test(answer)||!INTRO_EXPERIENCE.test(answer)||!isRecentPricingThread(turns,turns.length-2,now))return false;
  if(isSeparateAssessmentOffer(answer))return true;
  if(!genericIntroPriceReference(current,answer))return false;
  if(verifiedRoutineAssessmentPriceService({customerText:current,conversationHistory:turns,services,serviceAliases,enabled,now}))return false;
  // A conditional reminder after the customer postponed a visit is not a
  // new assessment enquiry. Require a recent explicit paid treatment choice,
  // a delivered matching explanation and an immediately preceding deferral.
  if(preceding.pricingDeliveredBotMessage===true &&
     /(?:如果|若|等).{0,45}(?:之后|之後|以后|以後|方便).{0,55}(?:评估|評估)/u.test(answer) &&
     !/(?:免费|免費|另(?:外)?收[费費]|正式(?:疗程|療程)|\bfree\b)/iu.test(answer)){
    const deferred=turns.at(-3),prompt=turns.at(-4);
    const defer=String(deferred?.content||"");
    if(deferred?.role==="user" && prompt?.role==="assistant" && prompt.pricingDeliveredBotMessage===true &&
       /(?:周末|週末|星期|平日|方便)/u.test(String(prompt.content||"")) &&
       /(?:目前|暂时|暫時|这|這|最近).{0,20}(?:不行|不方便|没空|沒空)/u.test(defer)){
      const {safeServiceFromCustomer}=require("./initialOfferReplyGuard");
      const {serviceCandidates,findServicesInText}=require("./conversationPromptContext");
      const candidates=serviceCandidates(services,serviceAliases);
      const floor=Math.max(0,turns.length-30);
      for(let i=turns.length-4;i>=floor;i--){
        const t=turns[i],copy=String(t?.content||"");
        if(t?.pricingStaffAuthored===true || STAFF_MESSAGE.test(copy))break;
        if(t?.role!=="user")continue;
        if(/(?:取消|不想做|不要|换|換|另外|其他|另一个)/u.test(copy))break;
        const selected=safeServiceFromCustomer(copy,services,serviceAliases);
        if(!selected)continue;
        if(ASSESSMENT.test(selected.name))break;
        if(!isRecentPricingThread(turns,i,now))break;
        if(turns.slice(i+1,-3).some(a=>a.role==="assistant" && a.pricingDeliveredBotMessage===true &&
           !a.verifiedOutboundImageUrl && findServicesInText(String(a.content||""),candidates).includes(selected.name)))return false;
      }
    }
  }
  if(preceding.pricingDeliveredAssessmentFollowUp===true){
    const {safeServiceFromCustomer}=require("./initialOfferReplyGuard");
    // An automated assessment reminder is not a conversational topic switch
    // if the latest substantive customer turn explicitly selected paid care.
    const prior=turns.slice(0,-2).filter(t=>t?.role==="user").at(-1);
    const at=prior?.pricingCreatedAtMs;
    const name=prior && safeServiceFromCustomer(prior.content,services,serviceAliases)?.name;
    if(name && Number.isFinite(at) && at>=now-24*3600000 &&
       at<=preceding.pricingCreatedAtMs &&
       !ASSESSMENT.test(name) && !ASSESSMENT.test(String(prior.content||"")))return false;
  }
  return true;
}
function introAssessmentPriceClarification(language="zh"){
  const locale=String(language||"").toLowerCase();
  return locale.startsWith("ms")
    ? "Penilaian postur 1-ke-1 + sesi pengenalan adalah percuma 😊 Rawatan penuh adalah berasingan. Awak tanya tentang penilaian atau harga rawatan penuh?"
    : locale.startsWith("en")
      ? "Our 1-on-1 posture assessment + introductory experience is free 😊 Full treatments are priced separately. Did you mean the assessment or the full treatment?"
      : "中医师的1对1体态评估 + 体验是免费的 😊 正式疗程会另外收费。你想问的是评估体验，还是正式疗程的价格呢？";
}

// "How much?" after an invitation that discusses BOTH the introductory
// assessment and paid hands-on care is ambiguous. Never quote an unrelated
// pelvic package or describe a full treatment as free.
function ambiguousAssessmentOrTreatmentFeeReply(customerText, conversationHistory = [], language = "en") {
  const current = String(customerText || "").normalize("NFKC").trim();
  const bareFee = /^(?:how\s+much|berapa|brapa|brp|多少钱|多少錢|几多钱|幾多錢|几钱|幾錢)[\s?？。!！]*$/iu.test(current);
  if (!bareFee && !extendedFeeQuestion(current)) return null;
  const turns = (Array.isArray(conversationHistory) ? conversationHistory : [])
    .filter(x => x?.role === "user" || x?.role === "assistant");
  const last = turns.at(-1), preceding = turns.at(-2);
  if (!last || last.role !== "user" || String(last.content || "").normalize("NFKC").trim() !== current ||
      !preceding || preceding.role !== "assistant" ||
      preceding.pricingStaffAuthored === true ||
      STAFF_MESSAGE.test(String(preceding.content || "").trim())) return null;
  const answer = String(preceding.content || "");
  if (!ASSESSMENT.test(answer) || !INTRO_EXPERIENCE.test(answer) ||
      (!bareFee && !DISTINCT_INTRO_OFFER.test(answer)) ||
      !/(?:调理|調理|疗程|療程|护理|護理|放松|放鬆|treatment|rawatan)/iu.test(answer)) return null;
  const stamp = last.pricingCreatedAtMs, previous = preceding.pricingCreatedAtMs;
  if (!Number.isFinite(stamp) || !Number.isFinite(previous) ||
      stamp < previous || stamp - previous > 24 * 60 * 60 * 1000) return null;
  // The current unambiguous fee question is stronger language evidence than
  // a stale conversation-language default. Malay must not be treated as
  // English merely because both use Latin characters.
  const explicitMalay = /^(?:(?:nak\s+tahu|boleh\s+tahu)\s+)?(?:berapa|brapa|brp|harga|kos|bayaran)\b/iu.test(current);
  const explicitEnglish = /^(?:(?:and|so|may i ask|please)\s+)?(?:how\s+much|what(?:'s| is)\s+(?:the\s+)?(?:price|cost|fee)|(?:price|cost|fee)(?:\s+(?:please|then))?)[\s?.!]*(?:is it|does it cost)?[\s?.!]*$/iu.test(current);
  const locale = explicitMalay ? "ms" : explicitEnglish ? "en" :
    /\p{Script=Han}/u.test(current) ? "zh" : String(language || "en").toLowerCase();
  return locale.startsWith("ms")
    ? "Penilaian postur 1-ke-1 + sesi pengenalan adalah percuma 😊 Rawatan penuh adalah berasingan dan harganya perlu disahkan. Awak tanya tentang penilaian atau rawatan penuh?"
    : locale.startsWith("en")
      ? "Our 1-on-1 posture assessment + introductory experience is free 😊 A separate full treatment has its own price, which the centre can confirm. Did you mean the assessment or the full treatment?"
      : "中医师的1对1体态评估 + 体验是免费的 😊 正式调理疗程会另外收费，价格需要门店确认。你想问的是免费评估体验，还是正式疗程的费用呢？";
}

module.exports = {
  isComplimentaryAssessmentFeeQuestion,
  complimentaryAssessmentFeeReply,
  ambiguousAssessmentOrTreatmentFeeReply,
  unresolvedIntroAssessmentPriceReference,
  verifiedRoutineAssessmentPriceService, complimentaryAssessmentPriceNote,
  introAssessmentPriceClarification,
};
