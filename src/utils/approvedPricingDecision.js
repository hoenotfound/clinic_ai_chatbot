"use strict";

// The single customer/pricing authorization shared by the text guard,
// verified quote formatter and optional promotional-media selector.
// Shadow's observational AI decision is intentionally NOT authorization:
// only its separately verified exception (or a previously verified numbered
// menu/scoped package continuation) can change the real customer reply.
const { hasClinicalMediaRisk } = require("./aiReviewPolicy");
const { hasFuturePromotionPermissionWithoutPrice } = require("./customerEnquiryEvidence");
const {
  relatedPricingConflict, unpricedRelatedPrimary, configuredServiceMention,
} = require("./relatedServicePolicy");
const { resolveIndependentRefusalPriceRequest } = require("./independentRefusalPriceRequest");
const { verifiedMetaAdPriceAnchor, resolveDeliveredResultPrice, isTreatmentOutcomeOnly } = require("./aiPricingIntentDecision");
const { resolveStaffResultPriceContext } = require("./neutroStaffResultPriceContext");
const { verifiedPricesForService, verifiedSharedFacialOffer } = require("./verifiedPriceReply");
const {approvedPackageTermsSnapshot}=require("./finalPricingMediaAuthority");
const {resolveReturningCurrentOfferDecision}=require("./currentOfferEnquiry");

const MAX_SESSION_AGE_MS = 24 * 60 * 60 * 1000;

// The candidate has already passed its own evidence rules. The related
// treatment guard must inspect the same CURRENT verified conversation, not
// override a fresh customer selection using an unrelated, months-old turn.
// Legacy/untimestamped histories retain their conservative full-history check.
function pricingConflictHistory({ candidate, conversationHistory, services, serviceAliases,
  now = Date.now(),
} = {}) {
  const all = Array.isArray(conversationHistory) ? conversationHistory : [];
  if (!all.length || !Number.isFinite(now)) return all;
  let start = all.length, next = now + 60_000;
  for (let i = all.length - 1; i >= 0; i--) {
    const at = all[i]?.pricingCreatedAtMs;
    if (!Number.isFinite(at) || at < now - MAX_SESSION_AGE_MS ||
        at > next) break;
    start = i;
    next = at;
  }
  if (start === all.length) return all;
  const currentSession = all.slice(start);
  // A timestamped menu has already verified "1" against its exact preceding
  // bot-issued choices. That explicit current choice supersedes the treatment
  // discussed before the newer pricing menu, even inside the same 24h.
  if (candidate?.source === "numbered_price_menu" &&
      currentSession.length >= 3 &&
      currentSession.at(-1)?.role === "user" &&
      currentSession.at(-2)?.role === "assistant" &&
      currentSession.at(-3)?.role === "user") {
    // The selected digit supersedes the prior pricing topic. That earlier
    // question was validated by the menu resolver, including fee exclusions.
    return currentSession.slice(-2);
  }
  // The newest explicitly customer-named approved treatment supersedes older
  // topics. A current new incompatible treatment is never hidden: it is
  // necessarily later in this slice and relatedPricingConflict still checks it.
  for (let i = currentSession.length - 1; i >= 0; i--) {
    if (currentSession[i]?.role !== "user") continue;
    if (configuredServiceMention(currentSession[i].content, services, serviceAliases) ===
        candidate?.treatment) return currentSession.slice(i);
  }
  return currentSession;
}

function resolveApprovedPricingAssessment({
  mode = "off", aiDecision = null, shadowException = null,
  scopedPackageDecision = null, numberedMenuDecision = null,
  customerText = "", conversationHistory = [], services = [],
  serviceAliases = [], resultMedia = [], flagged = false,
  bookingReady = false, keywordReason = null,
  marketingStopQuestion = false, allowOfferEnquiries = false,
  allowVerifiedAdPricing = false, metaAdContext = null, promotions = [],
  complimentaryAssessmentExperienceEnabled = false,
  now = Date.now(), inboundAt = null,
} = {}) {
  const rejected = reason => ({ decision: null, reason });
  if (!["shadow", "enabled"].includes(mode)) return rejected("mode_off");
  if (marketingStopQuestion) return rejected("marketing_opt_out");
  if (hasFuturePromotionPermissionWithoutPrice(customerText)) return rejected("future_offer_permission_only");
  if (flagged || bookingReady || keywordReason) return rejected("review_or_booking");
  if (hasClinicalMediaRisk(customerText)) return rejected("clinical_safety");

  // An observed Shadow AI decision cannot become real authorization.
  const candidate = numberedMenuDecision || scopedPackageDecision ||
    (mode === "enabled" ? aiDecision : shadowException);
  if (!candidate) return rejected("no_verified_candidate");
  // A model-only commercial classification cannot turn a treatment goal
  // into permission to quote. Independently verified menu/price continuations
  // retain their own authorization contracts.
  if(candidate.source==="model_led_customer_context" && isTreatmentOutcomeOnly(customerText))
    return rejected("noncommercial_treatment_outcome");
  if (!["price", "package_options"].includes(candidate.type) ||
      typeof candidate.treatment !== "string" || !candidate.treatment.trim() ||
      !(services || []).some(service => service?.name === candidate.treatment)) {
    return rejected("invalid_treatment_or_intent");
  }
  const approvedShadowOptions = mode === "shadow" &&
    allowOfferEnquiries === true &&
    candidate.source === "direct_customer_package_request" &&
    candidate.type === "package_options";
  if (mode !== "enabled" && candidate.type !== "price" && !approvedShadowOptions) {
    return rejected("shadow_package_intent_unverified");
  }

  const prices = Array.isArray(candidate.prices) ? candidate.prices : [];
  const validPrices = prices.length > 0 && prices.length <= 4 &&
    prices.every(item => item && typeof item.name === "string" && item.name.trim() &&
      /^RM[1-9]\d{0,5}$/u.test(String(item.price || ""))) &&
    new Set(prices.map(item => item.name)).size === prices.length;
  const textOnly = mode === "enabled" && prices.length === 0 &&
    /^RM[1-9]\d{0,5}$/u.test(String(candidate.servicePrice || ""));
  if (!validPrices && !textOnly) return rejected("active_price_unverified");

  // An independently verified new price question may follow a refusal of a
  // DIFFERENT named treatment. Validate the exact two clauses again at the
  // final commercial boundary before excluding the negated topic from conflict
  // checks. The clinical, booking, human takeover and opt-out gates above
  // continue to examine the full original message.
  let verifiedAdEchoServices = [];
  let effectiveText = customerText;
  let effectiveHistory = pricingConflictHistory({
    candidate, conversationHistory, services, serviceAliases, now,
  });
  if (candidate.scopedPriceText || candidate.scopedRefusedTreatment) {
    const scoped = resolveIndependentRefusalPriceRequest({
      customerText, services, serviceAliases,
    });
    if (!scoped || candidate.source !== "current_customer" ||
        candidate.type !== "price" || scoped.treatment !== candidate.treatment ||
        scoped.priceText !== candidate.scopedPriceText ||
        scoped.refusedTreatment !== candidate.scopedRefusedTreatment) {
      return rejected("mixed_price_scope_unverified");
    }
    effectiveText = scoped.priceText;
    effectiveHistory = effectiveHistory.map((turn) =>
      turn?.role === "user" && turn?.content === customerText
        ? { ...turn, content: scoped.priceText } : turn
    );
  }
  // Recheck the exact staff-image evidence and the current configured
  // price/package selection at the final text/media authorization boundary.
  if(candidate.source==="customer_adjacent_course_price"){
    const proof=mode==="enabled"&&require("./reactivePricingAuthority").resolveAdjacentCoursePrice({
      customerText,conversationHistory,services,serviceAliases,promotions,now,inboundAt});
    if(!proof||proof.treatment!==candidate.treatment||candidate.type!==proof.type||
       JSON.stringify(proof.prices)!==JSON.stringify(prices))
      return rejected("adjacent_course_price_context_unverified");
  }
  if (candidate.source === "customer_staff_result_price") {
    const proof = resolveStaffResultPriceContext({
      customerText, conversationHistory, services, serviceAliases, now,
    });
    const confirmed = proof && verifiedPricesForService(proof.name, promotions,
      proof.priceText, conversationHistory, {clarifiedPriceService:proof.name,now});
    if (!proof || proof.name!==candidate.treatment ||
        candidate.clarifiedPriceService!==proof.name || !confirmed?.length ||
        confirmed.length!==prices.length ||
        confirmed.some((option,i)=>option.name!==prices[i]?.name || option.price!==prices[i]?.price))
      return rejected("staff_result_price_context_unverified");
  }
  if(["customer_returning_current_offer","customer_current_offer_clarification"].includes(candidate.source)){
    const proof=mode==="enabled"&&resolveReturningCurrentOfferDecision({customerText,conversationHistory,
      services,serviceAliases,promotions,allowOfferEnquiries,now});
    if(!proof||candidate.source!==proof.source||candidate.clarifiedPriceService!==proof.clarifiedPriceService||candidate.type!==proof.type||candidate.treatment!==proof.treatment||
       JSON.stringify(prices)!==JSON.stringify(proof.prices))return rejected("returning_current_offer_unverified");
  }
  if(candidate.sharedConfirmation===true){
    const proof=require("./shadowPriceException").resolvePreviouslyQuotedSessionPrice({
      customerText,conversationHistory,services,serviceAliases,promotions,now});
    if(candidate.source!=="confirmed_prior_quote"||!proof?.sharedConfirmation||
       proof.treatment!==candidate.treatment||JSON.stringify(proof.prices)!==JSON.stringify(prices))
      return rejected("shared_confirmation_unverified");
  }
  if (candidate.source === "customer_delivered_result_price") {
    const proof=resolveDeliveredResultPrice({customerText,conversationHistory,services,serviceAliases,promotions,resultMedia,complimentaryAssessmentExperienceEnabled,now});
    if(!proof || proof.treatment!==candidate.treatment || candidate.clarifiedPriceService!==proof.treatment ||
       JSON.stringify(proof.prices)!==JSON.stringify(prices))return rejected("delivered_result_price_context_unverified");
  }
  // A verified pelvic creative may call its offer "徒手整骨". Resolve that
  // exact generic phrase against the same current-lead ad at the final price
  // boundary. Do not override customer-named other treatments, clinical
  // concerns or the existing staff/booking/opt-out checks above.
  if (candidate.source === "meta_ad" && allowVerifiedAdPricing === true) {
    const ad = verifiedMetaAdPriceAnchor({
      customerText, conversationHistory, services, serviceAliases,
      promotions, metaAdContext, allowCreativeEcho: true, now,
    });
    if (!ad || ad.treatment !== candidate.treatment)
      return rejected("meta_ad_price_context_unverified");
    const generic = new Set(ad.creativeEchoServices || []);
    verifiedAdEchoServices = [...generic];
    if (generic.size) {
      effectiveHistory = effectiveHistory.filter(turn =>
        turn?.role !== "user" ||
        !generic.has(configuredServiceMention(
          turn.content, services, serviceAliases
        ))
      );
      if (generic.has(configuredServiceMention(
        effectiveText, services, serviceAliases
      ))) effectiveText = "";
    }
  }
  if (relatedPricingConflict({
    customerText: effectiveText, treatment: candidate.treatment,
    conversationHistory: effectiveHistory,
    services, serviceAliases, resultMedia,
  })) return rejected("related_treatment_conflict");
  if (unpricedRelatedPrimary({
    customerText: effectiveText, conversationHistory: effectiveHistory,
    services, serviceAliases, resultMedia,
  })) return rejected("unpriced_primary_treatment");

  const packageTermsSnapshot=approvedPackageTermsSnapshot(candidate,promotions,now);
  const shared=packageTermsSnapshot && /"sharedOfferKey":"[^"]+"/u.test(packageTermsSnapshot)
    ? verifiedSharedFacialOffer(promotions,now):null;
  return {
    decision: Object.freeze({
      ...candidate,
      ...(verifiedAdEchoServices.length ? {verifiedAdEchoServices:Object.freeze(verifiedAdEchoServices)} : {}),
      ...(packageTermsSnapshot?{packageTermsSnapshot}:{}),
      ...(shared?{sharedOfferKey:shared.key}:{}),
      prices: Object.freeze(prices.map(p=>Object.freeze({...p}))),
    }),
    reason: "approved",
  };
}

function resolveApprovedPricingDecision(options = {}) {
  return resolveApprovedPricingAssessment(options).decision;
}

module.exports = { resolveApprovedPricingDecision, resolveApprovedPricingAssessment, pricingConflictHistory };
