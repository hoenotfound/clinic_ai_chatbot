"use strict";

// One outbound fact contract. Resolvers propose facts, never permission to
// send. Keep the most specific existing answer ahead of an ordinary price;
// the same selected contract is used for final wording and media.
const {hasClinicalMediaRisk}=require("./aiReviewPolicy");
const {isStandalonePriceQuestion,hasExplicitPriceRequest}=require("./customerEnquiryEvidence");
const {isVerifiedStaffTurn,pricingMessageText,pricingContextAt}=require("./priceFollowUpContext");
const {safeServiceFromCustomer}=require("./initialOfferReplyGuard");
const {serviceCandidates,findServicesInText}=require("./conversationPromptContext");
const {getActivePromotions}=require("./activePromotion");
const {verifiedPricesForService,ensureVerifiedPriceReply,asksComboDuration,
  revalidateEngagedPriceDecision}=require("./verifiedPriceReply");
const {approvedPackagePricesCurrent,finalApprovedQuoteStatus}=require("./finalPricingMediaAuthority");
const {comboDraftMatches,packageComparisonMatches,subsequentDraftMatches}=require("./verifiedSpecialReply");

function selectReactivePricingAuthority({approvedDecision,comboOfferDecision,twoTreatmentQuote,
  pelvicPackageComparison,repeatVisitPriceReply}={}){
  if(repeatVisitPriceReply)return Object.freeze({kind:"subsequent",decision:repeatVisitPriceReply});
  if(pelvicPackageComparison)return Object.freeze({kind:"pelvic",decision:pelvicPackageComparison});
  if(comboOfferDecision&&["direct","contextual"].includes(comboOfferDecision.mode))
    return Object.freeze({kind:"combo",decision:comboOfferDecision});
  if(twoTreatmentQuote)return Object.freeze({kind:"two_treatments",decision:twoTreatmentQuote});
  if(approvedDecision?.prices?.length)return Object.freeze({kind:"ordinary",decision:approvedDecision});
  return null;
}

// Adjacent customer messages can arrive while the first is still being
// processed. A model-classified course-fee question with an exact new
// customer-selected service must not inherit an older delivered staff quote.
// Only a bounded generic course fee question and an actual active first
// trial are eligible. Never quote an unconfigured multi-session price.
function contextualCourseFeeQuestion(text){
  return /^(?:请问|請問)?\s*(?:如果|那|那么|那麼)?\s*(?:做)?(?:疗程|療程)(?:的话|的話)?\s*(?:是)?\s*(?:怎么|怎麼|怎样|怎樣|如何)\s*(?:算|计算|計算)[\s?？。!！呢呀啊]*$/u.test(String(text||"").normalize("NFKC").trim());
}
function resolveAdjacentCoursePrice({customerText,conversationHistory=[],services=[],serviceAliases=[],
  promotions=[],now=Date.now(),inboundAt=null}={}){
  if(!contextualCourseFeeQuestion(customerText)||hasClinicalMediaRisk(customerText))return null;
  const last=conversationHistory.at(-1),prior=conversationHistory.at(-2);
  // Match the persisted inbound, not the time a worker happens to run.
  // An untrusted/missing anchor retains the original short freshness window.
  const received=pricingContextAt({customerText,conversationHistory,inboundAt,now});
  if(!Number.isFinite(received)||received>now+60000)return null;
  if(last?.role!=="user"||prior?.role!=="user"||isVerifiedStaffTurn(last)||isVerifiedStaffTurn(prior)||
     pricingMessageText(last).trim()!==String(customerText).trim()||
     !Number.isFinite(last.pricingCreatedAtMs)||!Number.isFinite(prior.pricingCreatedAtMs)||
     last.pricingCreatedAtMs<prior.pricingCreatedAtMs||last.pricingCreatedAtMs-prior.pricingCreatedAtMs>120000||
     received-last.pricingCreatedAtMs>(inboundAt==null?300000:60000)||last.pricingCreatedAtMs>received+60000)return null;
  const anchor=require("./customerEnquiryEvidence").stripFutureFollowUpPermission(pricingMessageText(prior)).text;
  if(hasClinicalMediaRisk(anchor)||require("./attentionTriggers").checkKeywordTriggers(anchor)||
     /(?:不想|不要|不考虑|不考慮|没兴趣|沒興趣|没有兴趣|沒有興趣|不是|不需要|拒绝|拒絕|\b(?:not interested|don't want|do not want|no interest|tak nak|tidak mahu|tidak berminat)\b)/iu.test(anchor))return null;
  const names=[...new Set(findServicesInText(anchor,serviceCandidates(services,serviceAliases)))];
  const selected=safeServiceFromCustomer(anchor,services,serviceAliases);
  if(names.length!==1||selected?.name!==names[0])return null;
  // The original named customer message must actually express interest.
  if(!/(?:有兴趣|有興趣|想了解|想咨询|想諮詢|想做|感兴趣|感興趣|\b(?:interested|want to know|would like to know|nak tahu|berminat)\b)/iu.test(anchor))return null;
  const active=getActivePromotions(promotions,new Date(now)).filter(p=>p.linkedService===selected.name&&p.sendOnPriceQuery===true);
  if(active.length!==1||!/(?:首次体验|首次體驗|初次体验|初次體驗|first[\s-]*trial|percubaan pertama)/iu.test([active[0].name,active[0].caption].join(" ")))return null;
  const prices=verifiedPricesForService(selected.name,promotions,customerText,conversationHistory,
    {clarifiedPriceService:selected.name,allowTextOnlyOffers:true,now});
  if(prices?.length!==1||prices[0].name!=="Main offer"||prices[0].afterVoucher||prices[0].sessionsIncluded>1)return null;
  return Object.freeze({type:"price",treatment:selected.name,source:"customer_adjacent_course_price",
    clarifiedPriceService:selected.name,prices,servicePrice:null});
}

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
// Decompose only the answer obligations of an ALREADY selected special
// quote. This cannot select a treatment, authorize a price, or reinterpret
// an unknown extra enquiry as a verified fact.
function splitSelectedSpecialQuestions(text,{allowTiming=false}={}){
  const priceFacts=require("./verifiedPriceReply"),business=require("./verifiedPricingBusinessFacts");
  const value=String(text||"").normalize("NFKC").trim();
  if(!value||value.length>240)return null;
  const conditionalPrice=/^(?:如果|假如)(?:选择|選擇)?(?:购买|購買|买|買)\s*(?:这|這)?\s*3\s*d\s*[+＋]\s*9\s*d\s*(?:配套|套餐|组合|組合)[,，]\s*(?:所有消费|所有消費|总共|總共|总价|總價|一共)\s*(?:只需|只要|是|需要)\s*(?:RM|MYR)\s*\d{2,6}$/iu;
  const clean=q=>q.trim().replace(/^(?:and\b|also\b|dan\b|juga\b|还有|還有|另外|以及)\s*/iu,"").trim();
  const classify=raw=>{
    const q=clean(raw);
    if(!q)return null;
    if(allowTiming&&priceFacts.isBoundedComboTimingQuestion(q))
      return {kind:priceFacts.asksComboScheduling(q+"?")?"scheduling":"duration",text:q};
    if(business.standaloneBusinessHoursQuestion(q))return {kind:"hours",text:q};
    if(business.standaloneLocationQuestion(q))return {kind:"location",text:q};
    if(!hasExplicitPriceRequest(q+"?")||require("./customerEnquiryEvidence").hasDeclinedCommercialEnquiry(q))return null;
    if(conditionalPrice.test(q))return {kind:"price",text:q};
    // A conjunction linking the two known facial codes is not a second
    // question. Everything else must be independently classified.
    const scoped=q.replace(/(?:3\s*d\s*(?:and|dan|和|与|與|&|、)\s*9\s*d|9\s*d\s*(?:and|dan|和|与|與|&|、)\s*3\s*d)/giu,"3D + 9D");
    if(/(?<!\d),|,(?!\d)|(?:然后|然後|以及|还有|還有|另外|并且|並且)|\b(?:and|dan|also|then|but|or|atau|juga)\b/iu.test(scoped)||
       priceFacts.hasAdditionalPriceFallbackQuestion(scoped+"?"))return null;
    return {kind:"price",text:q};
  };
  const memo=new Map();
  function decompose(part,depth=0){
    if(depth>4)return null;
    const key=depth+":"+part;
    if(memo.has(key))return memo.get(key);
    const single=classify(part);
    if(single){const result=[single];memo.set(key,result);return result;}
    const boundaries=[...part.matchAll(/(?<!\d),|,(?!\d)|(?:然后|然後|以及|还有|還有|另外|并且|並且)|\b(?:and|dan|also|then|juga)\b/giu)];
    if(boundaries.length<=8)for(const boundary of boundaries){
      const before=part.slice(0,boundary.index),after=part.slice(boundary.index+boundary[0].length);
      if(!before.trim()||!after.trim())continue;
      const left=decompose(before,depth+1),right=decompose(after,depth+1);
      if(left&&right){const result=[...left,...right];memo.set(key,result);return result;}
    }
    memo.set(key,null);return null;
  }
  const parts=value.split(/[?？。;；!！\n]+/u).map(q=>q.trim()).filter(Boolean);
  if(parts.length>5)return null;
  const classified=parts.map(part=>decompose(part));
  if(classified.some(q=>!q))return null;
  const obligations=classified.flat();
  if(obligations.length<2||obligations.length>5||
     new Set(obligations.map(q=>q.kind)).size!==obligations.length||
     !obligations.some(q=>q.kind==="price"))return null;
  return Object.freeze(Object.fromEntries(obligations.map(q=>[q.kind,q.text])));
}
function isComboTimingOnlyRemainder(text){
  const questions=splitSelectedSpecialQuestions(text,{allowTiming:true});
  return Boolean(questions&&(questions.duration||questions.scheduling)&&!questions.hours&&!questions.location);
}
function specialBusinessFacts({questions,branches=[],hours,language="zh"}={}){
  const b=require("./verifiedPricingBusinessFacts");
  const location=questions?.location?b.confirmedSingleBranchLocationAnswer({
    customerText:questions.location,branches,language,resolvedLanguage:language,omitInvitation:true}):null;
  const schedule=questions?.hours?b.confirmedBusinessHoursAnswer({customerText:questions.hours,hours,language}):null;
  if(questions?.location&&!location||questions?.hours&&!schedule)return null;
  return {location,schedule,reply:[location?.reply,schedule?.reply].filter(Boolean).join("\n\n")};
}

// Revalidate the already-selected special offer independently of whether
// fallback wording is eligible. Null is never permission to send a stale
// price. Reuse the original resolvers, including the facial-menu sources.
function currentSpecialPricingDecision({authority,customerText,conversationHistory=[],services=[],
  serviceAliases=[],promotions=[],language="zh",approvedRegularDecision=null,now=Date.now(),inboundAt=null}={}){
  if(!authority)return null;
  const {kind,decision}=authority;
  const inputs={customerText,conversationHistory,services,serviceAliases,promotions,language,now,inboundAt};
  const contextAt=pricingContextAt({customerText,conversationHistory,inboundAt,now});
  const session=(at=now)=>require("./shadowPriceException").recentVerifiedPricingSession(conversationHistory,customerText,at);
  let fresh=null;
  if(kind==="combo"){
    const resolver=require("./neutroComboOfferReply");
    fresh=decision.mode==="direct"?resolver.resolveNeutroComboOfferReply({...inputs,session:session(contextAt)}):
      resolver.resolveContextualNeutroComboQuestion({...inputs,history:conversationHistory});
  }else if(kind==="pelvic"){
    fresh=require("./neutroPelvicPackageComparison").resolveNeutroPelvicPackageComparison(inputs);
  }else if(kind==="two_treatments"){
    const resolver=require("./priceConversationRecovery");
    const options={...inputs,session:session()};
    if(decision.source==="verified_discussed_treatment_price_options")
      fresh=require("./neutroPostpartumBudgetQuote").resolveNeutroPostpartumBudgetQuote(options);
    else if(decision.source==="verified_two_separate_treatments")
      fresh=resolver.resolveTwoTreatmentPriceReply(options);
    else if(decision.source==="verified_facial_category_two_offers")
      fresh=resolver.resolveFacialCategoryPriceReply(options);
    else if(decision.source==="verified_staff_facial_menu_two_offers")
      fresh=resolver.resolveVerifiedStaffFacialPriceReply(inputs);
    else if(decision.source==="verified_shared_facial_offer")
      fresh=resolver.resolveFacialCategoryPriceReply(options)||resolver.resolveVerifiedStaffFacialPriceReply(inputs)||
        resolver.resolveTwoTreatmentPriceReply(options);
  }else if(kind==="subsequent"){
    if(decision.mode==="regular_quote")
      fresh=require("./repeatVisitPriceReply").resolveRegularPriceReply({...inputs,approvedDecision:approvedRegularDecision,draft:decision.reply});
    else if(decision.mode==="trial_scope")
      fresh=require("./neutroPriceContinuity").trialQuantityReply(inputs);
  }
  return fresh&&(kind==="subsequent"?fresh.mode===decision.mode&&fresh.treatment===decision.treatment&&fresh.reply===decision.reply:same(fresh,decision))?fresh:null;
}
function selectedSpecialPriceCurrent(inputs){
  const {authority}=inputs;
  if(!authority||authority.kind==="ordinary")return true;
  if(authority.kind==="subsequent"&&!["regular_quote","trial_scope"].includes(authority.decision.mode))return true;
  return Boolean(currentSpecialPricingDecision(inputs));
}

// One validity gate for all monetary delivery routes, including a durable
// information-review text reply. An ordinary amount-free acknowledgement
// is allowed only when the caller has independently validated that wording.
function selectedPricingFactsCurrent({authority,promotions=[],now=Date.now(),...inputs}={}){
  if(authority?.kind==="ordinary")return approvedPackagePricesCurrent(authority.decision,promotions,now);
  return selectedSpecialPriceCurrent({authority,promotions,now,...inputs});
}

// Recheck the selected contract against the current facts. It is never
// reconstructed from arbitrary model wording or a previously rejected draft.
// Current clinical/staff/booking/ownership vetoes are enforced by the caller
// before this function is invoked and again at the final send.
function verifiedProtectedPricingReply({authority,customerText,conversationHistory=[],services=[],
  serviceAliases=[],promotions=[],language="zh",approvedRegularDecision=null,
  engagementHistory=conversationHistory,additionalQuestion=false,resultMedia=[],
  assessmentEnabled=false,now=Date.now(),inboundAt=null,branches=[],hours}={}){
  if(!authority||hasClinicalMediaRisk(customerText))return null;
  const {kind,decision}=authority;
  const inputs={customerText,conversationHistory,services,serviceAliases,promotions,language,now,inboundAt};
  const questions=kind!=="ordinary"?splitSelectedSpecialQuestions(customerText,{allowTiming:kind==="combo"}):null;
  if(additionalQuestion&&!questions)return null;
  const business=specialBusinessFacts({questions,branches,hours,language});
  if(!business)return null;
  const compose=quote=>[quote,business.reply].filter(Boolean).join("\n\n");
  // A classified extra timing question must actually be answered by the
  // selected quote, not merely recognized by the parser.
  if(questions?.duration&&!decision.durationRequired&&!decision.durationConfirmationRequired||
     questions?.scheduling&&!decision.timingConfirmationRequired)return null;
  if(kind==="combo"||kind==="pelvic"||kind==="two_treatments"){
    // Keep the prior fallback scope; other facial-menu cases still use
    // their existing wording rules, but all special quotes recheck facts.
    if(kind==="two_treatments"&&!questions&&!["verified_discussed_treatment_price_options","verified_two_separate_treatments"].includes(decision.source))return null;
    const fresh=currentSpecialPricingDecision({...inputs,authority});
    if(fresh&&(kind==="combo"?comboDraftMatches(fresh.reply,fresh):
      kind==="pelvic"?packageComparisonMatches(fresh.reply,fresh):true))return compose(fresh.reply);
  }else if(kind==="subsequent"){
    if(["before_promo","suggest_package"].includes(decision.mode)&&
      require("./repeatVisitPriceReply").hasExplicitSubsequentPriceEvidence(customerText)){
      const canonical=require("../services/neutroSubsequentPricingService").textForStage(decision.treatment,language,decision.mode);
      if(canonical===decision.reply&&!questions)return canonical;
    }
    if(decision.mode==="regular_quote"||decision.mode==="trial_scope"&&questions){
      const fresh=currentSpecialPricingDecision({...inputs,authority,approvedRegularDecision});
      if(fresh)return compose(fresh.reply);
    }
  }else if(kind==="ordinary"&&decision.prices?.length&&approvedPackagePricesCurrent(decision,promotions,now)){
    const course=decision.source==="customer_adjacent_course_price";
    const clinical=decision.source==="customer_engaged_single_offer"&&decision.clinicalHistory===true&&
      !decision.pendingClinicalContinuation&&isStandalonePriceQuestion(customerText);
    if(!course&&!clinical)return null;
    if(course){
      const fresh=resolveAdjacentCoursePrice(inputs);
      if(!fresh||fresh.treatment!==decision.treatment||!same(fresh.prices,decision.prices))return null;
    }else{
      if(!revalidateEngagedPriceDecision({decision,promotions,customerText,conversationHistory:engagementHistory,now}))return null;
      const proof=require("./aiPricingIntentDecision").resolveEngagedSingleServicePrice({...inputs,
        conversationHistory:engagementHistory,complimentaryAssessmentExperienceEnabled:assessmentEnabled});
      if(!proof?.clinicalHistory||proof.treatment!==decision.treatment||!same(proof.prices,decision.prices))return null;
    }
    const quote=course?(/^en/iu.test(language)?`The first trial for ${require("./verifiedPriceReply").localizedPriceServiceName(decision.treatment,language)} is ${decision.prices[0].price}.`:
      /^ms/iu.test(language)?`Harga percubaan pertama ${require("./verifiedPriceReply").localizedPriceServiceName(decision.treatment,language)} ialah ${decision.prices[0].price}.`:
      `${decision.treatment}首次体验价是 ${decision.prices[0].price} 😊`):ensureVerifiedPriceReply({...inputs,conversationHistory:engagementHistory,resultMedia,
      customerText:course?"多少钱":customerText,reply:decision.treatment,treatment:decision.treatment,
      pricingDecision:decision,priceRequested:true,priceOnlyResponse:true,aiFirstReplyAuthority:true,
      complimentaryAssessmentExperienceEnabled:assessmentEnabled}).reply;
    const en=/^en/iu.test(language),ms=/^ms/iu.test(language);
    const note=course?(en?"This is the first-trial price. The clinic needs to confirm the price of a full course.":ms?
      "Ini harga percubaan pertama. Harga keseluruhan pakej perlu disahkan oleh pihak pusat.":"以上是首次体验价，完整疗程或后续配套的收费需由门店确认哦。"):
      (en?"This is the price only. The practitioner still needs to assess whether the treatment is suitable for you.":ms?
      "Harga ini bukan pengesahan kesesuaian rawatan. Pihak pusat perlu menilai kesesuaian dahulu.":"以上只是疗程收费，是否适合进行护理仍需由中医师评估哦。");
    const reply=[quote,note].filter(Boolean).join("\n\n");
    if(finalApprovedQuoteStatus(reply,decision,{promotions,services,serviceAliases,now})==="quoted")return reply;
  }
  return null;
}

// Keep an independently validated natural model draft when it answers the
// same contract completely. Clinical-history and course-price replies need
// their additional qualification; timing-sensitive combo replies cannot omit
// the unknown scheduling detail.
function specialPricingDraftMatches({authority,draft,customerText,conversationHistory,
  services,serviceAliases,promotions,branches=[],hours,language="zh"}={}){
  if(!authority)return false;
  const {kind,decision}=authority;
  const questions=splitSelectedSpecialQuestions(customerText,{allowTiming:kind==="combo"});
  const business=specialBusinessFacts({questions,branches,hours,language});
  if(!business)return false;
  if(questions?.duration&&!decision.durationRequired&&!decision.durationConfirmationRequired||
     questions?.scheduling&&!decision.timingConfirmationRequired)return false;
  const validatePrice=value=>{
    if(kind==="combo")return comboDraftMatches(value,decision);
    if(kind==="pelvic")return packageComparisonMatches(value,decision);
    if(kind==="subsequent")return subsequentDraftMatches(value,decision)||value===decision.reply;
    if(kind==="two_treatments")return value===decision.reply||require("./verifiedPriceReply").preserveVerifiedTwoTreatmentDraft({
      reply:value,quote:decision,customerText,conversationHistory,services,serviceAliases,promotions});
    return false;
  };
  const b=require("./verifiedPricingBusinessFacts");
  let validate=validatePrice;
  if(business.location){
    const remaining=validate;
    validate=value=>b.verifyMixedPriceAdditionalDraft(value,part=>b.verifyLocationDraft(part,business.location,{allowNeutralCourtesy:true})==="verified_address_only",remaining);
  }
  if(business.schedule){
    const remaining=validate;
    validate=value=>b.verifyMixedPriceAdditionalDraft(value,part=>b.verifyBusinessHoursDraft(part,business.schedule,{allowNeutralCourtesy:true}),remaining);
  }
  return Boolean(validate(draft));
}
function protectedPricingDraftMatches({authority,draft,canonical,...inputs}={}){
  if(!authority||!canonical)return false;
  return draft===canonical||specialPricingDraftMatches({authority,draft,...inputs});
}
module.exports={selectReactivePricingAuthority,contextualCourseFeeQuestion,resolveAdjacentCoursePrice,
  isComboTimingOnlyRemainder,splitSelectedSpecialQuestions,selectedSpecialPriceCurrent,selectedPricingFactsCurrent,verifiedProtectedPricingReply,protectedPricingDraftMatches,specialPricingDraftMatches};
