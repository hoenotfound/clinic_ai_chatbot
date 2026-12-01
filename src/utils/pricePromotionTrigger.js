const { hasExplicitPriceRequest, hasCustomerPriceEnquiry, isContextualBarePriceQuestion, hasFuturePromotionPermissionWithoutPrice } = require("./customerEnquiryEvidence");
const {
  hasCustomerRefusedPriceQuote, resolveIndependentRefusalPriceRequest,
} = require("./independentRefusalPriceRequest");
const clinicConfig = require("../config/clinicConfig");
const { relatedPricingConflict, unpricedRelatedPrimary } = require("./relatedServicePolicy");
const { resolveContinuedTreatmentPriceService, resolveRecentFirstTreatmentPriceService } = require("./priceFollowUpContext");
const { resolveScopedPackagePriceContinuation } = require("./scopedPackagePriceContinuation");
const { verifiedPricesForService, requestedPricePackages } = require("./verifiedPriceReply");
const { hasClinicalMediaRisk } = require("./aiReviewPolicy");
const { resolveClarifiedPriceService } = require("./priceClarificationContext");
const { isComplimentaryAssessmentFeeQuestion } = require("./complimentaryAssessmentExperience");
const {
  findMentionedPromotionPackages,
  getPricePromotionBundle,
} = require("./activePromotion");
const { mediaVariants, resolveLocalizedMedia } = require("./mediaLocalization");
const { configuredPromotionCopyBlocked, isPromotionManuallyPaused } = require("./promotionClinicalCopyPolicy");

/**
 * Resolves whether the current AI reply is allowed to trigger promotional media.
 * This keeps the sales side effect fail-closed and independently testable from
 * the channel-specific delivery code in server.js.
 */
function recentCustomerPackageContext(packages, conversationHistory, currentText) {
  const history = Array.isArray(conversationHistory) ? conversationHistory : [];
  const current = String(currentText || "").trim();

  let skippedCurrentTurn = false;
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const entry = history[index];
    if (entry?.role !== "user" || typeof entry?.content !== "string") continue;
    const content = entry.content.trim();
    if (!content) continue;

    // The history snapshot normally ends with the current inbound customer
    // turn. Skip that copy because currentText was already checked directly.
    if (!skippedCurrentTurn && current && content === current) {
      skippedCurrentTurn = true;
      continue;
    }

    // Only the immediately previous meaningful customer turn may carry package
    // context into a short follow-up such as "多少钱？". Do not scan older
    // history, otherwise a stale Package B mention can narrow a later generic
    // service-price enquiry many turns after the conversation moved on.
    const matches = findMentionedPromotionPackages(packages, content);
    return {
      packages: matches.length === 1 ? matches : [],
      ambiguous: matches.length > 1,
    };
  }
  return { packages: [], ambiguous: false };
}

async function resolvePricePromotionForReply({
  priceQuery,
  packageQuery,
  pricingDecision = null,
  aiPricingEnabled = false,
  metaAdContext = null,
  treatment,
  // Independently classified 3D/9D repeat-session price enquiries may
  // still show the First Trial artwork through this one shared selector.
  // This is not permission to quote a subsequent-session rate.
  verifiedSubsequentTrialService = null,
  verifiedServiceFromText = null,
  verifiedNumberedSelection = null,
  verifiedShadowPriceService = null,
  customerText,
  conversationHistory,
  flagged,
  bookingReady,
  keywordReason,
  needsAttention,
  textSendSucceeded,
  promotions,
  services = clinicConfig.services,
  serviceAliases = clinicConfig.serviceAliases,
  resultMedia = clinicConfig.resultMedia,
  language = "en",
  contactId,
  wasPromoRecentlySent,
  hasUnconfirmedMediaDelivery,
  duplicateWindowHours = 24,
  now = new Date(),
  onSkip = null,
}) {
  const skip = (reason) => {
    if (typeof onSkip === "function") onSkip(reason);
    return null;
  };
  if (hasFuturePromotionPermissionWithoutPrice(customerText)) return skip("future_offer_permission_only");
  // The caller has already verified a CURRENT, explicit repeat-session
  // question and its single treatment. Normal price/First Trial requests
  // never set this field and retain every existing promotion rule.
  const verifiedFollowUpTrialPrice = Boolean(
    verifiedSubsequentTrialService &&
    verifiedSubsequentTrialService === treatment &&
    hasExplicitPriceRequest(customerText, { treatment })
  );
  // Questions about the separately verified FREE introductory experience
  // are not a request for paid treatment price graphics.
  if (isComplimentaryAssessmentFeeQuestion(
    customerText,
    clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled === true,
    conversationHistory
  )) return skip("intro_assessment_fee");
  // Legacy Off/Shadow sends may otherwise trust a model-selected treatment
  // after a mixed refusal: "9D不要报价了，我想问3D多少钱？".
  // A price-enquiry boolean is NOT permission to send a graphic for 9D.
  // Only an independently verified, differently named current customer
  // treatment may be selected. Ambiguous or same-treatment refusals fail
  // closed even if the model says priceQuery=true.
  if (!aiPricingEnabled && hasCustomerRefusedPriceQuote(customerText)) {
    const scoped = resolveIndependentRefusalPriceRequest({
      customerText, services, serviceAliases,
    });
    if (!scoped || scoped.treatment !== treatment) {
      return skip("refused_or_mismatched_treatment_price_graphic");
    }
  }
  // Enabled mode uses one already-verified pricing result for both text and
  // media. Leave the old keyword-backed path intact for Off/Shadow clients.
  if (aiPricingEnabled && !verifiedFollowUpTrialPrice && (
    !pricingDecision || pricingDecision.treatment !== treatment ||
    !Array.isArray(pricingDecision.prices) || !pricingDecision.prices.length ||
    !["price", "package_options"].includes(pricingDecision.type)
  )) return skip("no_approved_pricing_decision");
  // A confirmed old quote should not generate a second marketing graphic.
  if (pricingDecision?.source === "customer_engaged_single_offer" && pricingDecision.clinicalHistory===true)
    return skip("clinical_history_price_text_only");
  if (aiPricingEnabled && !verifiedFollowUpTrialPrice &&
      pricingDecision?.source === "customer_concern_both") {
    return skip("ambiguous_both_concerns_text_only");
  }
  if (aiPricingEnabled && !verifiedFollowUpTrialPrice &&
      pricingDecision?.source === "confirmed_prior_quote") {
    return skip("price_confirmation_no_new_graphic");
  }
  const clarificationService = aiPricingEnabled
    ? pricingDecision?.clarifiedPriceService || null
    : clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true
      ? resolveClarifiedPriceService({
          customerText, conversationHistory, services, serviceAliases,
        }) : null;
  // Independently verify the same customer-selected service and CURRENT
  // multi-package clarification for optional images. No ad/CRM hint alone
  // can authorize media, and the normal duplicate/RM0 gates stay in force.
  const scopedPackagePrice = resolveScopedPackagePriceContinuation({
    customerText, conversationHistory, metaAdContext,
    services, serviceAliases, promotions,
  });
  const verifiedClarification = Boolean(treatment) &&
    verifiedServiceFromText === treatment &&
    (clarificationService === treatment ||
      scopedPackagePrice?.treatment === treatment ||
      verifiedNumberedSelection === treatment ||
      verifiedShadowPriceService === treatment);
  const verifiedPriceRequest = verifiedFollowUpTrialPrice ||
    hasExplicitPriceRequest(customerText, { treatment }) ||
    verifiedClarification;
  const legacyBlocked = !aiPricingEnabled && !verifiedFollowUpTrialPrice && (
    (clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true
      ? (!treatment || !verifiedServiceFromText ||
          verifiedServiceFromText !== treatment || !verifiedPriceRequest)
      : (priceQuery !== true && packageQuery !== true)) ||
    !(hasCustomerPriceEnquiry(customerText) ||
      (clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true &&
        (isContextualBarePriceQuestion(customerText, treatment) || verifiedClarification))) ||
    (clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true &&
      !verifiedPriceRequest)
  );
  if (
    legacyBlocked ||
    hasClinicalMediaRisk(customerText) ||
    !treatment || flagged || bookingReady || keywordReason ||
    needsAttention || textSendSucceeded !== true
  ) return skip(
    flagged || keywordReason ? "safety_or_review" :
    bookingReady ? "booking_ready" :
    needsAttention ? "staff_review_or_takeover" :
    textSendSucceeded !== true ? "text_not_accepted" :
    legacyBlocked ? "price_intent_unverified" : "treatment_or_clinical_media_block"
  );

  const verifiedContinuedService =
    verifiedFollowUpTrialPrice ||
    (aiPricingEnabled === true && pricingDecision?.treatment === treatment) ||
    verifiedNumberedSelection === treatment ||
    verifiedShadowPriceService === treatment ||
    resolveRecentFirstTreatmentPriceService({
      customerText, conversationHistory, services, serviceAliases, promotions,
    })?.name === treatment ||
    (aiPricingEnabled === true &&
      resolveContinuedTreatmentPriceService({
        customerText, conversationHistory, services, serviceAliases, promotions,
      })?.name === treatment);
  if (!verifiedContinuedService && (relatedPricingConflict({
    customerText, treatment, conversationHistory, services, serviceAliases, resultMedia,
  }) || (clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true &&
    unpricedRelatedPrimary({
      customerText, conversationHistory, services, serviceAliases, resultMedia,
    })))) return skip("related_treatment_conflict");

  const genericBundle = getPricePromotionBundle(
    promotions,
    treatment,
    null,
    now
  );
  if (!genericBundle) return skip("no_active_promotion_graphic");

  let bundle;
  if (verifiedFollowUpTrialPrice) {
    // Only one current service-specific graphic is unambiguous here.
    // The normal multi-package pricing menu is deliberately unchanged.
    if (genericBundle.packages.length !== 1) return skip("ambiguous_first_trial_promotion");
    bundle = genericBundle;
  } else if (aiPricingEnabled) {
    // The decision was verified before the text reply. Do not parse prices or
    // choose package options a second time for the image path.
    const approved = new Set(pricingDecision.prices.map(option => option.name));
    if (["model_led_customer_context","customer_engaged_single_offer"].includes(pricingDecision.source)) {
      // Settings may change while the accepted reply is in flight. Do not
      // attach artwork with different configured amounts to the text quote.
      const currentPrices=verifiedPricesForService(treatment,promotions,"",[],
        {allowTextOnlyOffers:true,now});
      if (!currentPrices?.length || pricingDecision.prices.some(item =>
        !currentPrices.some(p=>p.name===item.name && p.price===item.price)))
        return skip("approved_package_price_changed");
    }
    const selected = genericBundle.packages.filter(option => approved.has(option.name));
    if (selected.length !== approved.size) return skip("approved_package_media_mismatch");
    // An explicit comparison of multiple named packages should receive text
    // only, not a large automatic image blast.
    if (findMentionedPromotionPackages(genericBundle.packages, customerText).length > 1) return skip("multi_package_comparison_text_only");
    bundle = { ...genericBundle, packages: selected };
  } else if (clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true) {
    const verified = verifiedPricesForService(
      treatment, promotions, customerText, conversationHistory,
      { clarifiedPriceService: clarificationService, now }
    );
    if (!verified?.length) return skip("active_price_unverified");
    const requested = requestedPricePackages(
      genericBundle.packages, customerText, conversationHistory,
      { clarifiedPriceService: clarificationService, treatment }
    );
    const approved = new Set(verified.map(option => option.name));
    if (approved.size !== requested.length ||
        requested.some(option => !approved.has(option.name))) return skip("package_price_mismatch");
    bundle = { ...genericBundle, packages: requested };
  } else {
    // Preserve the original fail-closed policy for clients that do not use
    // assessment-first pricing. Multiple named packages still need review.
    const mentionedPackages = findMentionedPromotionPackages(
      genericBundle.packages, customerText
    );
    if (mentionedPackages.length > 1) return skip("ambiguous_packages");
    const recentContext = mentionedPackages.length === 0
      ? recentCustomerPackageContext(
          genericBundle.packages, conversationHistory, customerText
        )
      : { packages: [], ambiguous: false };
    if (recentContext.ambiguous) return skip("ambiguous_previous_package");
    const contextualPackage =
      mentionedPackages[0] || recentContext.packages[0] || null;
    const selectedOption = contextualPackage?.name || null;
    bundle = selectedOption
      ? getPricePromotionBundle(promotions, treatment, selectedOption)
      : genericBundle;
  }
  if (!bundle) return skip("no_matching_promotion_package");

  // The administrator's explicit Pause is the only promotion-content
  // veto. Clinic-authored captions and image artwork are sent as configured;
  // service/price authority, Meta policy and duplicate delivery remain gated.
  if (configuredPromotionCopyBlocked(
    bundle.promotion, clinicConfig.trustAdminConfiguredContent === true
  )) return skip(isPromotionManuallyPaused(bundle.promotion)
    ? "promotion_manually_paused" : "unverified_clinical_promo_copy");

  // Missing verification must never mean permission to retry a possibly
  // accepted image. Keep the AI text reply independent of this optional send.
  if (typeof wasPromoRecentlySent !== "function" ||
      typeof hasUnconfirmedMediaDelivery !== "function" || !contactId) {
    return skip("delivery_verification_unavailable");
  }

  const unsentPackages = [];
  for (const packageOption of bundle.packages) {
    let recentlySent = false;
    for (const variant of mediaVariants(packageOption)) {
      // The provider may have accepted an earlier send even when no delivery
      // receipt was persisted. Check every configured language variant, not
      // just the current reply language, before the normal 24-hour cooldown.
      // An unresolved option holds the *whole* package selection so a
      // two-package offer cannot be sent as a misleading partial bundle.
      try {
        if (await hasUnconfirmedMediaDelivery(contactId, variant.imageUrl)) {
          return skip("unconfirmed_media_delivery");
        }
      } catch (error) {
        // This is optional sales media; an unavailable receipt lookup must
        // not fail the already-accepted AI text reply or permit a duplicate.
        console.warn("Skipping promotional images: delivery verification unavailable", error);
        return skip("delivery_verification_failed");
      }
      try {
        if (await wasPromoRecentlySent(
          contactId, variant.imageUrl, variant.caption, duplicateWindowHours
        )) {
          recentlySent = true;
          break;
        }
      } catch (error) {
        console.warn("Skipping promotional images: duplicate lookup unavailable", error);
        return skip("duplicate_lookup_failed");
      }
    }
    if (!recentlySent) {
      unsentPackages.push(resolveLocalizedMedia(packageOption, language));
    }
  }

  return unsentPackages.length > 0
    ? { ...bundle, packages: unsentPackages }
    : skip("all_graphics_already_sent");
}

// Verified pricing paths identify an already sent picture by its media URL,
// even if staff changed the caption. This is particularly important when
// Neutro edits promotion copy after staff has already sent the graphic.
// Other legacy uses retain their historical image+caption match.
function selectPromoDuplicateCheck({
  aiPricingEnabled = false,
  numberedPricingSelection = null,
  shadowPriceException = null,
  scopedPackagePrice = null,
  messagesRepo,
} = {}) {
  if (!messagesRepo ||
      typeof messagesRepo.wasPromoRecentlySent !== "function" ||
      typeof messagesRepo.wasMediaRecentlySent !== "function") {
    throw new Error("Promotion duplicate check requires both message lookups");
  }
  const verifiedPath = aiPricingEnabled === true ||
    Boolean(numberedPricingSelection || shadowPriceException || scopedPackagePrice);
  return verifiedPath
    ? (contactId, imageUrl, caption, hours) =>
        messagesRepo.wasMediaRecentlySent(contactId, imageUrl, hours, caption)
    : messagesRepo.wasPromoRecentlySent;
}

module.exports = {
  resolvePricePromotionForReply,
  selectPromoDuplicateCheck,
};
