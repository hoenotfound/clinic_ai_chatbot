"use strict";

// One outbound fact contract. Resolvers propose facts, never permission to
// send. Keep the most specific existing answer ahead of an ordinary price;
// the same selected contract is used for final wording and media.
const {hasClinicalMediaRisk}=require("./aiReviewPolicy");
const {isStandalonePriceQuestion,hasExplicitPriceRequest}=require("./customerEnquiryEvidence");
const {isVerifiedStaffTurn,pricingMessageText}=require("./priceFollowUpContext");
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
  promotions=[],now=Date.now()}={}){
  if(!contextualCourseFeeQuestion(customerText)||hasClinicalMediaRisk(customerText))return null;
  const last=conversationHistory.at(-1),prior=conversationHistory.at(-2);
  if(last?.role!=="user"||prior?.role!=="user"||isVerifiedStaffTurn(last)||isVerifiedStaffTurn(prior)||
     pricingMessageText(last).trim()!==String(customerText).trim()||
     !Number.isFinite(last.pricingCreatedAtMs)||!Number.isFinite(prior.pricingCreatedAtMs)||
     last.pricingCreatedAtMs<prior.pricingCreatedAtMs||last.pricingCreatedAtMs-prior.pricingCreatedAtMs>120000||
     now-last.pricingCreatedAtMs>300000||last.pricingCreatedAtMs>now+60000)return null;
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
function isComboTimingOnlyRemainder(text){
  // Remove precisely one independently recognized timing question. Do not
  // discard additional business, safety, suitability or treatment requests.
  const parts=String(text||"").normalize("NFKC").split(/[?？。;；!！\n]+/u).map(s=>s.trim()).filter(Boolean);
  if(parts.length!==2||!hasExplicitPriceRequest(parts[0]+"？")||!asksComboDuration(parts[1]))return false;
  const pricePart=parts[0]+"？";
  // A conditional purchase confirmation may have a comma before the total.
  // All other compound price clauses need an independent complete answer.
  if(require("./verifiedPriceReply").hasAdditionalPriceFallbackQuestion(pricePart)&&
     !/^(?:如果|假如)(?:选择|選擇)?(?:购买|購買|买|買)\s*(?:这|這)?\s*3\s*d\s*[+＋]\s*9\s*d\s*(?:配套|套餐|组合|組合)[,，]\s*(?:所有消费|所有消費|总共|總共|总价|總價|一共)\s*(?:只需|只要|是|需要)\s*(?:RM|MYR)\s*\d{2,6}\s*[?？]$/iu.test(pricePart))return false;
  return /^(?:(?:然后|然後|那|请问|請問)\s*)?(?:两项|兩項|两个|兩個|两种|兩種)?\s*(?:护理|護理|疗程|療程|项目|項目)?\s*(?:(?:同一时间|同一時間|同时|同時|一起|同一天)\s*(?:做|进行|進行|安排)(?:吗|嗎|呢)?|(?:总共|總共|一起做)?\s*(?:需要|要)?\s*(?:多久|多长时间|多長時間|多少时间|多少時間|几小时|幾小時))[\s?？。!！]*$/u.test(parts[1]);
}

// Recheck the selected contract against the current facts. It is never
// reconstructed from arbitrary model wording or a previously rejected draft.
// Current clinical/staff/booking/ownership vetoes are enforced by the caller
// before this function is invoked and again at the final send.
function verifiedProtectedPricingReply({authority,customerText,conversationHistory=[],services=[],
  serviceAliases=[],promotions=[],language="zh",approvedRegularDecision=null,
  engagementHistory=conversationHistory,additionalQuestion=false,resultMedia=[],
  assessmentEnabled=false,now=Date.now()}={}){
  if(!authority||hasClinicalMediaRisk(customerText))return null;
  const {kind,decision}=authority;
  const inputs={customerText,conversationHistory,services,serviceAliases,promotions,language,now};
  if(additionalQuestion&&!(kind==="combo"&&isComboTimingOnlyRemainder(customerText)))return null;
  const session=()=>require("./shadowPriceException").recentVerifiedPricingSession(conversationHistory,customerText,now);
  if(kind==="combo"){
    const resolver=require("./neutroComboOfferReply");
    const fresh=decision.mode==="direct"?resolver.resolveNeutroComboOfferReply({...inputs,session:session()}):
      resolver.resolveContextualNeutroComboQuestion({...inputs,history:conversationHistory});
    if(fresh&&same(fresh,decision)&&comboDraftMatches(fresh.reply,fresh))return fresh.reply;
  }else if(kind==="pelvic"){
    const fresh=require("./neutroPelvicPackageComparison").resolveNeutroPelvicPackageComparison(inputs);
    if(fresh&&same(fresh,decision)&&packageComparisonMatches(fresh.reply,fresh))return fresh.reply;
  }else if(kind==="two_treatments"){
    if(!["verified_discussed_treatment_price_options","verified_two_separate_treatments"].includes(decision.source))return null;
    const fresh=decision.source==="verified_discussed_treatment_price_options"?
      require("./neutroPostpartumBudgetQuote").resolveNeutroPostpartumBudgetQuote({...inputs,session:session()}):
      require("./priceConversationRecovery").resolveTwoTreatmentPriceReply({...inputs,session:session()});
    if(fresh?.source===decision.source&&fresh.reply===decision.reply&&same(fresh.prices,decision.prices))return fresh.reply;
  }else if(kind==="subsequent"){
    if(["before_promo","suggest_package"].includes(decision.mode)&&
      require("./repeatVisitPriceReply").hasExplicitSubsequentPriceEvidence(customerText)){
      const canonical=require("../services/neutroSubsequentPricingService").textForStage(decision.treatment,language,decision.mode);
      if(canonical===decision.reply)return canonical;
    }
    if(decision.mode==="regular_quote"){
      const fresh=require("./repeatVisitPriceReply").resolveRegularPriceReply({...inputs,approvedDecision:approvedRegularDecision,draft:decision.reply});
      if(fresh?.mode===decision.mode&&fresh.treatment===decision.treatment&&fresh.reply===decision.reply)return fresh.reply;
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
  services,serviceAliases,promotions}={}){
  if(!authority)return false;
  const {kind,decision}=authority;
  if(kind==="combo")return comboDraftMatches(draft,decision);
  if(kind==="pelvic")return packageComparisonMatches(draft,decision);
  if(kind==="subsequent")return subsequentDraftMatches(draft,decision);
  if(kind==="two_treatments")return require("./verifiedPriceReply").preserveVerifiedTwoTreatmentDraft({
    reply:draft,quote:decision,customerText,conversationHistory,services,serviceAliases,promotions});
  return false;
}
function protectedPricingDraftMatches({authority,draft,canonical,...inputs}={}){
  if(!authority||!canonical)return false;
  return draft===canonical||specialPricingDraftMatches({authority,draft,...inputs});
}
module.exports={selectReactivePricingAuthority,contextualCourseFeeQuestion,resolveAdjacentCoursePrice,
  isComboTimingOnlyRemainder,verifiedProtectedPricingReply,protectedPricingDraftMatches,specialPricingDraftMatches};
