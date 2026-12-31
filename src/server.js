require("dotenv").config();

const aiReplyCancellation = require("./services/aiReplyCancellationService");
const metaMessaging = require("./services/metaMessagingService");
const channelMessaging = require("./services/channelMessagingService");
const {resolveContactPricingMode}=require("./utils/pricingTestContact");
const ai = require("./services/aiService");
const { transcribeAudio } = require("./services/transcriptionService");
const { convertToMp3 } = require("./services/audioConvertService");
const { getAiOwnedContact } = require("./services/automaticReplyGuard");
const { automatedRepliesEnabled } = require("./services/automaticReplyControl");
const {
  loadMetaAdReplyContext,
  resolveMetaAdCreativeService,
} = require("./services/metaAdReplyContextService");
const {
  getPendingAiHandoffContact,
  getRecoverableAiHandoff,
  pauseAiForHumanHandoff,
} = require("./services/aiHandoffService");
const {
  claimIncomingMessage,
  prepareIncomingClaim,
  storeIncomingMessage,
} = require("./services/inboundMessageClaimService");
const {
  processClaimedBatch, preserveBlockedRecoveredSecondaryReply,
} = require("./services/inboundProcessingService");
const { markBookingReadyForContact } = require("./services/bookingReadyOutcomeService");
const { guardAppointmentReply, guardAiAppointmentReply, resolveStaffReminderAcceptance, durationMinutesForPackage, canRecoverBookingReady, isVerifiedSchedulingPrompt, unsupportedSlotLimitClaim, buildAppointmentTurnContext, appointmentTurnFacts, naturalAppointmentReplyConflict, validateNaturalAppointmentAction } = require("./utils/appointmentHoursGuard");
const { recordStaffAppointmentAcceptance } = require("./services/staffAppointmentAcceptanceService");
const {resolveModelAppointmentEvidence,appointmentRecognitionEnabled}=require("./utils/aiLedAppointmentEvidence");
const {recordModelConfirmationHold}=require("./services/staffBookingConfirmationService");
const conversationStore = require("./utils/conversationStore");
const { resolvePricePromotionForReply, selectPromoDuplicateCheck } = require("./utils/pricePromotionTrigger");
const {optionalInviteParts,supersededOptionalInvite}=require("./utils/appointmentInviteContinuity");
const { isTreatmentOutcomeOnly, resolveDeliveredResultPrice, resolveEngagedSingleServicePrice, isolatedVerifiedAmountQuestion, resolveAiPricingDecision, resolveModelLedPricingDecision, shouldApplyModelLedPricing, shouldBlockRejectedModelPricing, shouldRewriteRejectedPricingReply, hasConflictingStaffPrice, hasCustomerRequestedPriceReply, staleCommercialIntent } = require("./utils/aiPricingIntentDecision");
const { resolveScopedPackagePriceContinuation,
  resolveCurrentThreadPackageRequest } = require("./utils/scopedPackagePriceContinuation");
const { resolveClarifiedPriceService } = require("./utils/priceClarificationContext");
const { resolveNumberedPricingMenuSelection } = require("./utils/numberedPricingMenuSelection");
const { resolveShadowPriceException, recentVerifiedPricingSession } = require("./utils/shadowPriceException");
const { clarifyFreeAssessmentAndPaidTrial } = require("./utils/returningTrialPriceContext");
const {isGenericCurrentCommercialQuestion,isGenericCurrentPromotionQuestion,isUnansweredOfferCallback,resolveReturningCurrentOfferDecision}=require("./utils/currentOfferEnquiry");
const { resolveTwoTreatmentPriceReply, resolveFacialCategoryPriceReply,
  resolveVerifiedStaffFacialPriceReply, canRecoverTwoPriceInformationReview } = require("./utils/priceConversationRecovery");
const { resolveNeutroPostpartumBudgetQuote } = require("./utils/neutroPostpartumBudgetQuote");
const { resolveNeutroComboOfferReply, resolveContextualNeutroComboQuestion, resolveNeutroComboMediaPricingDecision } = require("./utils/neutroComboOfferReply");
const { resolveApprovedPricingAssessment } = require("./utils/approvedPricingDecision");
const {finalizePricingMediaAuthority,approvedPackagePricesCurrent,finalApprovedQuoteStatus}=require("./utils/finalPricingMediaAuthority");
const { resolveVerifiedPriceFollowUpService } = require("./utils/priceFollowUpContext");
const { ensureVerifiedPriceReply, verifiedPricesForService, guardUnfulfilledPriceQuote, containsApprovedPriceAmount, revalidateEngagedPriceDecision, preserveVerifiedModelQuote, isSafeUnquotedReply, verifiedPendingPriceAcknowledgment, verifiedComplimentaryAssessmentDraft, localizedPriceServiceName } = require("./utils/verifiedPriceReply");
const { guardUnconfirmedMediaPromise } = require("./utils/unconfirmedMediaPromiseGuard");
const { needsUnverifiedPulseDepthReview } = require("./utils/neutroUnverifiedPulseDepth");
const { improveRepeatedPriceClarification } = require("./utils/repeatedPriceClarification");
const { resolveNeutroPelvicPackageComparison } = require("./utils/neutroPelvicPackageComparison");
const { resolveNeutroSubsequentPricing } = require("./services/neutroSubsequentPricingService");
const {selectVerifiedSpecialReply,packageComparisonMatches,comboDraftMatches,subsequentDraftMatches}=require("./utils/verifiedSpecialReply");
const { resolveRepeatVisitPriceReply, resolveRegularPriceReply } = require("./utils/repeatVisitPriceReply");
const { appendRequestedBusinessFacts,correctUnsupportedBranchReply,
  confirmedSingleBranchLocationAnswer, verifyLocationDraft, isBusinessLocationQuestion, confirmedBusinessHoursAnswer, verifyBusinessHoursDraft } =
  require("./utils/verifiedPricingBusinessFacts");
const { administrativeReviewReply,
  isStandalonePriceQuestion: isStandaloneNeutroPriceQuestion } =
  require("./utils/neutroAdministrativeReviewReply");
const {isSimpleVisitTimingQuestion,safeVisitTimingReply}=require("./utils/plainVisitSchedulingReply");
const {isDefiniteAppointmentCancellation,cancellationReviewAcknowledgement}=require("./utils/appointmentCancellationSafety");
const { planInformationPriceRecovery } = require("./utils/informationPriceReviewRecovery");
const { setTimeout: pauseBeforeResultMedia } = require("node:timers/promises");
const {
  RESULT_MEDIA_SEND_SPACING_MS,
  planPromotionMediaPacing,
  planResultMediaPacing,
} = require("./utils/resultMediaPacing");
const resultMediaDecisionRepo = require("./db/resultMediaDecisionRepo");
const promoImagesRepo = require("./db/promoImagesRepo");
const pricingDecisionAuditRepo = require("./db/pricingDecisionAuditRepo");
const whatsappResultMediaQueue = require("./services/whatsappResultMediaQueue");
const secondaryAiMediaQueue = require("./services/whatsappSecondaryAiMediaQueue");
const secondaryFollowUpTreatmentRepo = require("./db/whatsappSecondaryFollowUpTreatmentRepo");
const {requestsNextDayContact}=require("./services/whatsappSecondaryFollowUpDecision");
const neutroRm68InterestRepo = require("./db/neutroRm68InterestRepo");
const {isRm68ClinicalConcern,isExplicitRm68Interest}=
  require("./utils/neutroRm68InterestEvidence");
const {sanitizeRm68BookingReadyDetails}=require("./utils/neutroRm68BookingSafety");
const whatsappZeroCostGuard = require("./services/whatsappZeroCostGuard");
const { resultMediaAuditOutcome } = require("./utils/resultMediaAudit");
const { categorizeAiReview, hasClinicalMediaRisk, isUrinaryLeakageConcern,
  isBreastLumpConcern } =
  require("./utils/aiReviewPolicy");
const { isComplimentaryAssessmentFeeQuestion, complimentaryAssessmentFeeReply, ambiguousAssessmentOrTreatmentFeeReply, unresolvedIntroAssessmentPriceReference, introAssessmentPriceClarification } = require("./utils/complimentaryAssessmentExperience");
const { isUnanswerableCustomerReply, isIncompleteAnswer } = require("./utils/aiSilentReviewPolicy");
const {recoverVerifiedRoutineLanguageReply,selectVerifiedRoutineReply,resolveAiReplyAuthorityMode,suppressConversationalRewrite,deferAssessmentPricingRewrite,routineReviewTextOnlyState,routineReviewRecoveryEligible,usesNaturalReplyAuthority,recordedReviewAcknowledgement,safeReviewFailureReply,resolveReviewAcknowledgement,canHonorNoReply,salesFollowUpIntent,persistSalesFollowUpIntent,createReplyOverrideAudit,createClinicalReviewEvidenceReader,modelOwnedOutgoingDecision,finalizeModelOwnedWording}=require("./utils/neutroAiReplyAuthority");
const { resolveNeutroFacialDeviceReview } = require("./utils/neutroFacialDeviceReview");
const { isSimpleGreeting, safeGreetingReply } = require("./utils/simpleGreetingReviewRecovery");
const { planNeutroReviewContinuation, canDiscussUrinaryCare } =
  require("./utils/neutroReviewContinuation");
const {
  resolveResultMediaForReply,
  isEarlyContextualAdEnquiry, isContextualResultOutcomeQuestion, hasIndependentResultRequest,
} = require("./utils/resultMediaTrigger");
const { isContextualAdServiceEnquiry, hasExplicitPriceRequest } = require("./utils/customerEnquiryEvidence");
const { resolveFixedAdFirstReply, refreshVerifiedAdOpening } = require("./utils/fixedAdFirstReply");
const recoveryContinuationQueue = require("./services/whatsapp131060ContinuationQueue");
const { campaignContextReply, guardCampaignPriceConflicts, screeningAcknowledgement, alternativeDateRequest, campaignDateScope, campaignDay,
  recoveryBreastOfferInvitation, recoveryBreastCampaignOpening,
  configuredFirstReplyImage, isCampaignAvailabilityQuestion,
  hasCampaignConversation,stillDiscussingCampaign,campaignContinuationPolicy,campaignHasVerifiedNewService,refreshCampaignOpening } =
  require("./utils/neutroBreastRm68Campaign");
const firstAdProofRepo = require("./db/whatsapp131060FirstAdRepo");
const { parseAiReplyResult } = require("./utils/aiReplyResult");
const { correctReplyLanguage, clearReplyLanguageMismatch, finalReplyLanguageFallback } = require("./utils/replyLanguageGuard");
const { priceCheckingReply } = require("./utils/priceCheckingReply");
const { fallbackHandoffReply } = require("./utils/handoffReply");
const {
  detectConversationLanguage,
  detectReplyConversationLanguage,
  detectExplicitLanguagePreference,
  languageRequestCandidate,
  verifiedModelLanguageRequest,
  latestExplicitLanguageTurn,
  isGreetingOrLanguageOnly,
  shouldGenerateLocalizedIntro,
} = require("./utils/chatLanguage");
const { preserveOriginalIntroFacts, selectConfiguredIntroduction } = require("./utils/localizedIntroGuard");
const { personalizeNeutralReply } = require("./utils/neutralConversationalReply");
const {independentRoutinePriceQuestion,routineReviewTurnKind,routineReviewFactPlan,resolveRoutineReviewReply,routinePricingCandidate,acceptRoutineReviewCorrection}=require("./utils/neutroRoutineReviewTurn");
const {personalizeVerifiedCopy}=require("./utils/verifiedCopyPersonalization");
const { guardFutureOfferIntroductionReply, guardAssessmentFirstPricingReply, ensureFirstAssessmentInvitation, safeServiceFromCustomer, hasCommercialReplyContent, safeIntroReply } = require("./utils/initialOfferReplyGuard");
const { isStandalonePriceQuestion } = require("./utils/customerEnquiryEvidence");
const { bareServiceName, isStandaloneSpinalConcern, planTcmReviewReply } = require("./utils/tcmServiceReviewReply");
const whatsappPolicy = require("./services/whatsappPolicyService");
const clinicConfig = require("./config/clinicConfig");
const { secondaryUsesPrimaryClinicContent } = require("./services/whatsappSenderActivationGate");
const { isSecondaryAiReplyEligible } = require("./services/whatsappSecondaryAdsOnlyEligibility");
const { isSecondarySupervisedAiTextTestEligible } = require("./services/whatsappSecondarySupervisedAiTextTest");
const { manualOnlySecondaryAttention } = require("./utils/manualOnlySecondaryAttention");
const {isNeutroAttentionScope,silentNeutro131060}=require("./utils/neutroAttentionPolicy");
const { getOperationalLabels } = require("./utils/businessTerminology");
const { formatUnsupportedReview } = require("./utils/unsupportedWhatsAppReview");
const {
  RECOVERY_DELAY_MS, is131060Message, recoveryActivation,
  build131060RecoveryReply, canSend131060Recovery,
  recoveryTreatmentGroups, isOtherRecoverySelection, scopeRecoveryCommercialHistory,
  priorRecoveryClinicalContext,
  validRecoveryTreatmentButtons, readableHistoryForRecoverySelection,
  getVerifiedRecoveryHistoryProof,
} = require("./services/whatsapp131060Recovery");
const {
  deliveryErrorForSend,
  publicDeliveryError,
} = require("./utils/socialDeliveryError");
const messagesRepo = require("./db/messagesRepo");
const inboundProcessingRepo = require("./db/inboundProcessingRepo");
const whatsappOutboundRetry = require("./services/whatsappOutboundRetryService");
const { isProvenPreProviderBlock } = require("./services/whatsappSecondaryPreSendDeferral");
const { sendSecondaryStaffText } = require("./services/whatsappSecondaryStaffDispatch");
const outboundMessageEvidenceRepo = require("./db/outboundMessageEvidenceRepo");
const contactsRepo = require("./db/contactsRepo");
const pipelineRepo = require("./db/pipelineRepo");
const {
  URGENT_SAFETY_REASON,
  checkKeywordTriggers,
  isUrgentSafetyMessage,
  isActiveSafetyConcern,
  isExplicitStaffRequest,
} = require("./utils/attentionTriggers");
const realtimeEvents = require("./utils/realtimeEvents");
const {
  enqueueConversation,
  enqueueConversationBurst,
} = require("./utils/conversationQueue");
const {
  reviewLeadTemperatureForMessage,
} = require("./services/leadTemperatureAutomation");
const { createApp } = require("./createApp");
const { startApplication } = require("./services/applicationStartup");

const { scopeForPersistedContact } = require("./utils/verifiedWhatsAppEventScope");

const WHATSAPP_SEND_REJECTED_ERROR =
  "WhatsApp did not accept this message. Check the reply window or connection and try again.";

function publishDeliveryStatus(message, eventScope = {}) {
  if (!message) return;
  realtimeEvents.publish("conversation_changed", {
    ...eventScope,
    contactId: message.contact_id,
    messageId: message.id,
    whatsappMessageId: message.whatsapp_message_id,
    deliveryStatus: message.delivery_status,
    deliveryError: message.delivery_error,
    reason: "delivery_status",
  });
}

async function persistSendOutcome(
  savedMessage,
  sendResult,
  errorText = WHATSAPP_SEND_REJECTED_ERROR,
  channel = "whatsapp",
  eventScope = {}
) {
  let updated = null;
  if (sendResult.wamid) {
    updated = await messagesRepo.setWhatsappMessageId(savedMessage.id, sendResult.wamid, {
      preserveVerifiedSecondaryReceipt: sendResult.secondarySender === true,
    });
  } else if (sendResult.externalMessageId && channel !== "whatsapp") {
    updated = await messagesRepo.setSocialProviderMessageId(
      savedMessage.id,
      `${channel}:${sendResult.externalMessageId}`,
      null
    );
  } else if (!sendResult.success) {
    updated = await messagesRepo.setDeliveryStatusById(
      savedMessage.id,
      sendResult.ambiguous ? "unknown" : "failed",
      errorText
    );
  }
  publishDeliveryStatus(updated, eventScope);
  return updated || savedMessage;
}

function providerMessageId(sendResult) {
  return sendResult?.wamid || sendResult?.externalMessageId || null;
}

async function recordReadinessSendEvidence(savedMessage, contact, sendResult, origin) {
  if (!savedMessage?.id || !contact?.id) return;
  if (!["ai_reply", "system_fallback"].includes(origin)) return;

  const providerId = providerMessageId(sendResult);
  const accepted = sendResult?.success === true && Boolean(providerId);
  try {
    await outboundMessageEvidenceRepo.recordOutcome({
      messageId: savedMessage.id,
      contactId: contact.id,
      channel: contact.channel || "whatsapp",
      origin,
      accepted,
      providerMessageId: accepted ? providerId : null,
    });
  } catch (err) {
    // Readiness telemetry must never become a dependency of customer delivery.
    // Fail closed for go-live verification by leaving the evidence absent.
    console.error(
      `Failed to record ${contact.channel || "whatsapp"} ${origin} readiness evidence for message ${savedMessage.id}:`,
      err
    );
  }
}

async function sendTrackedText(
  contact,
  text,
  origin = "ai_reply",
  { canSend = null, processingJobId = null, latePreSendCheck = null,
    interactiveButtons = null, recoveryContinuationButtons = null, reviewReplyToInboundMessageId = null,
    deferPendingCheck = null, replyBatchPrefixJobIds = [], onAudienceExcluded = null } = {}
) {
  const guarded = typeof canSend === "function";

  if (guarded && canSend() !== true) {
    if(deferPendingCheck)deferPendingCheck();
    return {
      finalMessage: null,
      sendResult: { success: false, wamid: null, cancelled: true, error: null, code:"ownership_changed_before_audience" },
    };
  }

  // Recheck the sender's current AI-reply audience BEFORE reserving any
  // assistant message or outbound attempt. No prior inbound is replayed.
  // The send path independently checks sender, takeover, consent and billing.
  const secondaryAutomatedText = contact.channel === "whatsapp" &&
    contact.whatsapp_sender_id != null &&
    contact.whatsapp_sender_key !== process.env.WHATSAPP_PRIMARY_SENDER_KEY &&
    ["ai_reply", "system_fallback"].includes(origin);
  // Only a fresh, verified inbound AI text reply may continue while a
  // specific non-urgent AI review is pending. Marketing and fallback messages
  // never inherit this narrow exception.
  // Every direct AI reply needs its actual inbound anchor, including a
  // distinct new enquiry after an uncertain secondary follow-up. Eligibility
  // still decides whether any review exception is appropriate.
  const directReplyAnchor = origin === "ai_reply" &&
    Number.isSafeInteger(Number(reviewReplyToInboundMessageId)) &&
    Number(reviewReplyToInboundMessageId) > 0
      ? Number(reviewReplyToInboundMessageId) : null;
  const reviewContinuationAnchor = contact.needs_attention === true &&
    String(contact.attention_reason || "").startsWith("AI review requested:")
      ? directReplyAnchor : null;
  // Only the signed Meta 131060 recovery path may bypass an old contact's
  // ordinary AI audience, and only to send the one fixed treatment menu.
  const recoveryAnchor=origin==="system_fallback" &&
    interactiveButtons != null &&
    validRecoveryTreatmentButtons(interactiveButtons) &&
    Number.isSafeInteger(Number(reviewReplyToInboundMessageId)) &&
    Number(reviewReplyToInboundMessageId)>0
      ? Number(reviewReplyToInboundMessageId) : null;
  if (secondaryAutomatedText) {
    const recoveredMenuAllowed=recoveryAnchor!=null &&
      await canSend131060Recovery({
        contactId:contact.id,inboundMessageId:recoveryAnchor,
        throwOnUnavailable: Boolean(processingJobId),
      });
    const audienceEligible = recoveredMenuAllowed || await isSecondaryAiReplyEligible(contact.id,
      directReplyAnchor == null ? undefined : {
        inboundMessageId: directReplyAnchor,
        allowReviewContinuation: reviewContinuationAnchor != null,
        allowAutomaticFreshReply: true,
        throwOnUnavailable:Boolean(processingJobId),
      }) ||
      (origin === "ai_reply" &&
       await isSecondarySupervisedAiTextTestEligible(contact.id));
    if (!audienceEligible) {
      if(onAudienceExcluded)await onAudienceExcluded(contact);
      return {
        finalMessage: null,
        sendResult: {
          success: false, wamid: null, cancelled: true, error: null,
          code: "secondary_ads_only_contact_ineligible",
        },
      };
    }
  }

  // The eligibility read above can yield to a staff echo. Check again before
  // reserving any outbound row; never defer after reservation.
  if(guarded && canSend()!==true){
    if(deferPendingCheck)deferPendingCheck();
    return {finalMessage:null,sendResult:{success:false,wamid:null,cancelled:true,error:null,code:"ownership_changed_before_reservation"}};
  }
  // For durable inbound work, reserve the assistant row and the outbound-attempt
  // marker in one database transaction before calling Meta. A restart after
  // this point is therefore reconciled as accepted/rejected/ambiguous instead
  // of blindly generating and sending the same turn again.
  let saved;
  let durableOutboundReserved = false;
  if (processingJobId) {
    const reservation = await inboundProcessingRepo.reserveOutboundAttempt({
      processingJobId,
      contactId: contact.id,
      content: text,
      origin,
      interactiveButtons, recoveryContinuationButtons,
      ...(replyBatchPrefixJobIds.length ? {replyBatchPrefixJobIds} : {}),
    });
    if (reservation.alreadyStarted) {
      const err = new Error(
        `Inbound processing job ${processingJobId} already has an outbound attempt.`
      );
      err.code = "INBOUND_OUTBOUND_ALREADY_STARTED";
      throw err;
    }
    saved = reservation.message;
    durableOutboundReserved = true;
    if (!guarded) {
      realtimeEvents.publish("conversation_changed", {
        ...scopeForPersistedContact(contact),
        contactId: saved.contact_id,
        messageId: saved.id,
        reason: "message",
      });
    }
  } else {
    // Compatibility path for callers that are not backed by a durable inbound
    // processing job.
    saved = await conversationStore.appendMessageForContact(
      contact.id,
      "assistant",
      text,
      null,
      null,
      null,
      null,
      { ...(guarded ? { publish: false } : {}), eventScope: scopeForPersistedContact(contact) }
    );
  }

  if (recoveryContinuationButtons && processingJobId) recoveryContinuationQueue.wake();
  const socialProviderRecorder = messagesRepo.socialProviderAliasRecorder(
    saved.id,
    contact.channel
  );

  // Retain the in-memory cancellation token and re-read persisted staff
  // ownership at the provider boundary. No additional polling or AI call.
  let preSendReason=null;
  const vetoSend=code=>{preSendReason=code;return false;};
  const trackedPreSendCheck = guarded || directReplyAnchor != null || typeof latePreSendCheck === "function"
    ? async () => {
      if (guarded && canSend() !== true) return vetoSend("reply_token_revoked");
      try {
        if(directReplyAnchor!=null&&!automatedRepliesEnabled())return vetoSend("automation_paused");
        if (directReplyAnchor != null && !await messagesRepo.canSendTrackedAiReply(
              contact.id,directReplyAnchor,{handoff:contact.mode==="human" && contact.takeover_by==="AI handoff"}))return vetoSend("ownership_or_staff_reply_changed");
        if (typeof latePreSendCheck === "function" && !await latePreSendCheck(saved.id))return vetoSend("late_check_rejected");
        return !guarded || canSend() === true || vetoSend("reply_token_revoked");
      } catch (error) {
        console.warn("[AI final ownership] Could not verify ownership",error?.code||"unknown");
        return vetoSend("ownership_check_unavailable");
      }
    } : null;
  let sendResult;
  try {
    const verifiedContact = contact.channel === "whatsapp" &&
      contact.whatsapp_sender_id != null && !contact.whatsapp_sender_key
      ? await contactsRepo.getContactById(contact.id) : contact;
    if (verifiedContact?.whatsapp_sender_id != null &&
        (!verifiedContact.whatsapp_sender_key ||
         !verifiedContact.whatsapp_sender_phone_number_id ||
         !verifiedContact.whatsapp_sender_account_id)) {
      throw new Error("Cannot verify persisted WhatsApp sender before AI dispatch.");
    }
    const secondaryAi = verifiedContact.channel === "whatsapp" &&
      verifiedContact.whatsapp_sender_id != null &&
      verifiedContact.whatsapp_sender_key !== process.env.WHATSAPP_PRIMARY_SENDER_KEY;
    sendResult = secondaryAi
      ? await sendSecondaryStaffText({
          contact: verifiedContact, messageId: saved.id, text, origin,
          interactiveButtons, anchorMessageId: directReplyAnchor || recoveryAnchor,
          preSendCheck: trackedPreSendCheck,
        })
      : await channelMessaging.sendText(
          contact,
          text,
          {
            ...(trackedPreSendCheck ? { preSendCheck: trackedPreSendCheck } : {}),
            currentMessageId: saved.id,
            ...(socialProviderRecorder
              ? { onProviderMessageId: socialProviderRecorder }
              : {}),
          }
        );
  } catch (err) {
    if (durableOutboundReserved) {
      const ambiguousReason =
        "Delivery could not be confirmed because the messaging request was interrupted. Check the customer chat before replying to avoid sending it twice.";
      try {
        const ambiguous = await inboundProcessingRepo.markOutboundAttemptAmbiguous(
          processingJobId,
          ambiguousReason
        );
        if (ambiguous?.message) {
          publishDeliveryStatus(ambiguous.message, scopeForPersistedContact(contact));
        }
      } catch (markErr) {
        console.error(
          `Failed to mark interrupted outbound attempt for inbound job ${processingJobId}:`,
          markErr
        );
      }
      err.outboundDeliveryAmbiguous = true;
    }
    throw err;
  }

  if (sendResult.cancelled) {
    if (durableOutboundReserved) {
      const cancelledAttempt = await inboundProcessingRepo.cancelOutboundAttempt(
        processingJobId
      );
      if (!cancelledAttempt?.cancelled) {
        const err = new Error(
          `Inbound processing job ${processingJobId} could not be durably cancelled.`
        );
        err.code = "INBOUND_OUTBOUND_CANCEL_NOT_SAFE";
        throw err;
      }
    } else {
      await messagesRepo.deleteUnsentAssistantMessage(saved.id);
    }
    return { finalMessage: null, sendResult:preSendReason?{...sendResult,code:preSendReason}:sendResult };
  }

  if (guarded) {
    realtimeEvents.publish("conversation_changed", {
      ...scopeForPersistedContact(contact),
      contactId: saved.contact_id,
      messageId: saved.id,
      reason: "message",
    });
  }

  const errorText = sendResult.error || channelMessaging.rejectedError(contact.channel);
  const finalMessage = await persistSendOutcome(
    saved,
    sendResult,
    errorText,
    contact.channel || "whatsapp",
    scopeForPersistedContact(contact)
  );
  if (durableOutboundReserved) {
    await inboundProcessingRepo.finalizeOutboundAttempt(
      processingJobId,
      {
        outcome: sendResult.success
          ? "accepted"
          : sendResult.ambiguous
            ? "ambiguous"
            : "rejected",
        providerMessageId: providerMessageId(sendResult),
        errorText: sendResult.success ? null : errorText,
      }
    ).catch((err) => {
      // The provider outcome is already reflected on the message row. Recovery
      // can reconcile from that row if this bookkeeping write is interrupted.
      console.error(
        `Failed to finalize outbound attempt for inbound job ${processingJobId}:`,
        err
      );
    });
  }
  if (!sendResult.success) {
    let retryQueued = false;

    // This exact secondary billing-gate refusal happened before any Meta
    // request or billing reservation. Reuse the durable outbound retry queue,
    // but never admit unknown/ambiguous outcomes or recovery-button messages.
    const provenSecondaryPreProviderBlock =
      secondaryAutomatedText && origin === "ai_reply" &&
      interactiveButtons == null && isProvenPreProviderBlock(sendResult);

    if (
      provenSecondaryPreProviderBlock || (
      contact.channel === "whatsapp" &&
      // Generic retries use primary Cloud API credentials. A secondary
      // sender must never enter that queue, even on a transient failure.
      (contact.whatsapp_sender_id == null ||
        (contact.whatsapp_sender_key === process.env.WHATSAPP_PRIMARY_SENDER_KEY &&
         contact.whatsapp_sender_phone_number_id === process.env.WHATSAPP_PHONE_NUMBER_ID &&
         contact.whatsapp_sender_account_id === process.env.WHATSAPP_WABA_ID)) &&
      sendResult.retryable === true &&
      sendResult.ambiguous !== true &&
      ["ai_reply", "system_fallback"].includes(origin)
      )
    ) {
      try {
        const queued = await whatsappOutboundRetry.queueTextRetry({
          messageId: saved.id,
          contactId: contact.id,
          recipient: contact.whatsapp_number,
          origin,
          sendResult,
          secondaryPreProviderCode: provenSecondaryPreProviderBlock
            ? sendResult.code : null,
        });
        retryQueued = Boolean(queued);
        if (retryQueued) {
          console.warn(
            `Queued transient WhatsApp send failure for message ${saved.id} for automatic retry.`
          );
        }
      } catch (retryQueueErr) {
        console.error(
          `Failed to queue WhatsApp retry for message ${saved.id}:`,
          retryQueueErr
        );
      }
    }

    if (!retryQueued) {
      await contactsRepo.setDeliveryAttention(
        contact.id,
        sendResult.ambiguous
          ? `Delivery unconfirmed: ${errorText}`
          : `Delivery failed: ${errorText}`,
        saved.id
      );

      // Do not extend the customer-delivery path for readiness telemetry.
      // A queued transient retry deliberately skips the initial rejected
      // evidence so a late async write cannot overwrite a later successful
      // retry's accepted evidence.
      recordReadinessSendEvidence(saved, contact, sendResult, origin);
    }
  } else {
    if (recoveryAnchor != null) {
      await recordReadinessSendEvidence(saved, contact, sendResult, origin);
      if (recoveryContinuationButtons) recoveryContinuationQueue.wake();
    }
    else recordReadinessSendEvidence(saved, contact, sendResult, origin);
  }

  return { finalMessage, sendResult };
}

function unwrapIncoming(item) {
  return item?.incoming || item;
}

function dedupeIncomingBatch(items) {
  const seen = new Set();
  const result = [];
  for (const item of items || []) {
    const incoming = unwrapIncoming(item);
    const channel = incoming?.channel || "whatsapp";
    const id = incoming?.id;
    const key = id ? `${channel}:${id}` : `${channel}:${incoming?.from}:${result.length}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

function canGenerateAutomatedReplyForIncoming(item) {
  const incoming = unwrapIncoming(item);
  // Stickers and captionless videos are real customer turns for unread/follow-up
  // semantics, but the bot must not invent meaning from media it does not
  // interpret. If either lands at the end of a typing burst, reply to the last
  // text/voice/photo/captioned-video turn instead.
  if (incoming?.unsupportedType) return false;
  if (incoming?.mediaType === "sticker") return false;
  if (incoming?.mediaType === "video" && !String(incoming?.text || "").trim()) {
    return false;
  }
  return true;
}

async function processIncomingBatch(items, { onItemProcessed = () => {}, isRecovery = false } = {}) {
  const batch = dedupeIncomingBatch(items);
  if (!batch.length) return;

  // A provider mutation cancels the original job, not the rest of the burst.
  // Check durable state in one small per-contact read before selecting a
  // reply target; the queued payload may predate the revoke/edit.
  const invalidated = new Set();
  const whatsappGroups = new Map();
  for (const item of batch) {
    const inbound = item?.savedInbound;
    const contactId = Number(item?.contact?.id);
    if (!inbound?.id || !contactId || (unwrapIncoming(item)?.channel || "whatsapp") !== "whatsapp") continue;
    if (inbound.whatsapp_customer_mutation) invalidated.add(item);
    if (batch.length > 1) {
      const group = whatsappGroups.get(contactId) || [];
      group.push(item);
      whatsappGroups.set(contactId, group);
    }
  }
  for (const [contactId, group] of whatsappGroups) {
    const rows = await messagesRepo.getInboundMutationStatesForContact(contactId, group.map(item => item.savedInbound.id));
    const changed = new Set(rows.filter(row => row.whatsapp_customer_mutation).map(row => Number(row.id)));
    for (const item of group) if (changed.has(Number(item.savedInbound.id))) invalidated.add(item);
  }
  const isInvalidated = item => invalidated.has(item) ||
    (item?.savedInbound?.id != null &&
     !aiReplyCancellation.inboundMessageCanSend(item.savedInbound.id));

  let firstMessageWasSuppressed = false;
  let inheritedKeywordReason = null;
  let replyTargetIndex = -1;
  let replyTargetProcessed = false;
  const suppressed = [];
  let targetInvalidated = false;
  const canReply = item => !isInvalidated(item) &&
    !item?.replyBatchRecovery?.replyTargetProcessed &&
    canGenerateAutomatedReplyForIncoming(item);
  // Safety incidents and explicit staff requests take priority over other
  // messages in a burst; normal later questions remain staff-visible.
  const selectReplyTarget = (startIndex = 0) => {
    for (let index = batch.length - 1; index >= startIndex; index -= 1) {
      const incoming = unwrapIncoming(batch[index]);
      const message = String(incoming?.text || "");
      if (canReply(batch[index]) && Boolean(checkKeywordTriggers(message))) {
        replyTargetIndex = index;
        return;
      }
    }
    for (let index = batch.length - 1; index >= startIndex; index -= 1) {
      if (canReply(batch[index])) {
        replyTargetIndex = index;
        return;
      }
    }
    replyTargetIndex = -1;
  };
  selectReplyTarget();

  for (let index = 0; index < batch.length; index += 1) {
    const item = batch[index];
    const recovered = item?.replyBatchRecovery;
    const isReplyTarget = index === replyTargetIndex;
    const result = isInvalidated(item)
      ? { wasFirstMessage: Boolean(item.wasFirstMessage), replyTargetInvalidated: true }
      : await processIncomingMessage(item, {
          suppressAutoReply: !isReplyTarget,
          isRecovery,
          forceFirstMessage: isReplyTarget && (firstMessageWasSuppressed || recovered?.firstMessageWasSuppressed === true),
          inheritedKeywordReason: recovered?.urgentSafety === true ? URGENT_SAFETY_REASON : inheritedKeywordReason,
          replyBatchPrefixJobIds: isRecovery ? [] : batch.slice(0,index).map(prior=>prior.processingJobId).filter(Boolean),
        });

    if (result?.wasFirstMessage || recovered?.firstMessageWasSuppressed === true) firstMessageWasSuppressed = true;
    if (result?.replyWasSuppressedForBatch && canReply(item)) suppressed.push(item);
    if (!result?.replyTargetInvalidated &&
        (result?.keywordReason === URGENT_SAFETY_REASON || recovered?.urgentSafety === true)) {
      inheritedKeywordReason = URGENT_SAFETY_REASON;
    }
    if (isReplyTarget) {
      if (result?.replyTargetInvalidated) {
        // An invalidation after selection must not count as a completed reply.
        // Only a not-yet-processed later turn can safely become the new target.
        targetInvalidated = true;
        selectReplyTarget(index + 1);
      } else {
        replyTargetProcessed = true;
      }
    }
    onItemProcessed(item, {
      firstMessageWasSuppressed,
      urgentSafety: inheritedKeywordReason === URGENT_SAFETY_REASON,
      replyTargetProcessed,
    });
  }
  if (targetInvalidated && !replyTargetProcessed && suppressed.length) {
    // Earlier turns have already performed their bookkeeping. Re-running them
    // could repeat side effects; preserve the still-readable enquiry for staff.
    // Recheck its live identity and mutation state before creating a review.
    for (let i = 0; i < suppressed.length; i++) {
      const item = suppressed[i];
      if (isInvalidated(item)) continue;
      const contactId = item.contact.id;
      const inboundId = item.savedInbound.id;
      try {
        const [row] = await messagesRepo.getInboundMutationStatesForContact(contactId, [inboundId]);
        if (!row || row.whatsapp_customer_mutation || isInvalidated(item)) continue;
        const text = String(unwrapIncoming(item)?.text || "");
        const category = hasClinicalMediaRisk(text) || isActiveSafetyConcern(text) ||
          isUrgentSafetyMessage(text) ? "clinical" : "information";
        await contactsRepo.setAiReviewAttention(contactId, inboundId,
          "A later message was deleted or edited before the reply. Staff should check this unanswered customer enquiry.",
          category, { unansweredOnly: true, readableUnansweredOnly: true });
      } catch (error) {
        // The affected prefix job must remain recoverable if staff review
        // cannot be saved. Never mark it complete just because the target vanished.
        const retryError = new Error("Could not preserve unanswered burst enquiry for review.", { cause: error });
        retryError.retrySuppressedJobIds = suppressed.slice(i).map(prior => prior.processingJobId).filter(Boolean);
        throw retryError;
      }
    }
  }
}

/**
 * Store only the durable webhook state. This runs on the short per-contact
 * claim queue and is safe to await before returning HTTP 200 to Meta because
 * it does no media download, transcription or AI work.
 */
async function durablyClaimIncoming(queueKey, incoming) {
  return enqueueConversation(
    queueKey,
    () => storeIncomingMessage(incoming)
  );
}

/**
 * After the webhook has been acknowledged, lease the durable job, complete the
 * normal bookkeeping and feed it into the existing typing-burst processor.
 */
async function scheduleDurableClaim(queueKey, durableClaim) {
  // Even with a durable inbound claim, the isolated provider rehearsal is
  // receive-only. Do not lease or process a customer turn in staging.
  if (process.env.PR395_STAGING_MODE === "true") return null;
  if (!durableClaim) return null;
  try {
    const prepared = await enqueueConversation(
      queueKey,
      () => prepareIncomingClaim(durableClaim)
    );
    if (!prepared) return null;

    return await enqueueConversationBurst(
      queueKey,
      prepared,
      (items) => processClaimedBatch(items, processIncomingBatch)
    );
  } catch (err) {
    const incoming = durableClaim.incoming || {};
    console.error(
      `Failed to prepare/queue incoming ${incoming.channel || "whatsapp"} message ${incoming.id || "without id"}:`,
      err
    );
    return null;
  }
}

/** Compatibility helper for resolved Meta edit events and internal callers. */
async function queueIncomingForReply(queueKey, incoming) {
  try {
    const durableClaim = await durablyClaimIncoming(queueKey, incoming);
    if (!durableClaim) {
      console.log(
        `Skipping duplicate/retried ${incoming.channel || "whatsapp"} message ${incoming.id}`
      );
      return null;
    }
    return scheduleDurableClaim(queueKey, durableClaim);
  } catch (err) {
    console.error(
      `Failed to durably claim incoming ${incoming.channel || "whatsapp"} message ${incoming.id || "without id"}:`,
      err
    );
    return null;
  }
}

async function processIncomingMessage(
  item,
  {
    suppressAutoReply = false,
    isRecovery = false,
    forceFirstMessage = false,
    inheritedKeywordReason = null,
    replyBatchPrefixJobIds = [],
  } = {}
) {
  const preclaimed = item?.incoming && item?.contact && item?.savedInbound
    ? item
    : null;
  const incoming = preclaimed?.incoming || item;
  const {
    id,
    from,
    mediaType,
    unsupportedType,
  } = incoming;
  const channel = incoming.channel || "whatsapp";
  let aiCancellationKey = null;
  let aiCancellationToken = 0;
  let canSendAutomatedReply = null;
  const deferPendingCheck=()=>{
    if(processingJobId && aiReplyCancellation.pendingEchoNeedsRetry(aiCancellationKey,aiCancellationToken,savedInbound.id))
      throw aiReplyCancellation.deferredReplyError("AI_REPLY_PENDING_STAFF_ECHO");
  };

  const { customerLabel, customerSingular } = getOperationalLabels(clinicConfig);
  let contact = preclaimed?.contact || null;
  let savedInbound = preclaimed?.savedInbound || null;
  let processingJobId = preclaimed?.processingJobId || null;
  let responseAttempted = false;
  let failureReviewText = String(incoming.text || "");
  // Track the sender's verified manual-only ownership across the outer
  // handler catch. A failed R2 upload must not become an AI-review alert.
  let secondaryInboxOnly = false;
  let persistingManualAttention = false;
  let wasFirstMessage = Boolean(preclaimed?.wasFirstMessage);
  let keywordReason = inheritedKeywordReason;

  try {
    // Keep a direct-call fallback for internal/tests, but normal webhook flow
    // arrives here already durably claimed before the reply debounce starts.
    if (!preclaimed) {
      const claimed = await claimIncomingMessage(incoming);
      if (!claimed) {
        console.log(`Skipping duplicate/retried ${channel} message ${id}`);
        return { wasFirstMessage: false, keywordReason };
      }
      contact = claimed.contact;
      savedInbound = claimed.savedInbound;
      processingJobId = claimed.processingJobId || null;
      wasFirstMessage = Boolean(claimed.wasFirstMessage);
    }

    // A verified edit/revoke invalidates the original job, including any
    // already-queued copy of the payload. Do not interpret the stale message.
    if (savedInbound.whatsapp_customer_mutation ||
        !aiReplyCancellation.inboundMessageCanSend(savedInbound.id)) {
      return { wasFirstMessage, keywordReason: null, replyTargetInvalidated: true };
    }

    const senderScoped = channel === "whatsapp" &&
      process.env.WHATSAPP_SENDER_SCOPED_INGRESS_ENABLED === "true";
    if (senderScoped && !contact?.whatsapp_sender_key) {
      throw new Error("Sender-scoped AI reply cannot resolve a verified sender key.");
    }
    // Sender identity is already verified on the persisted contact. Do not
    // let a disabled ingress flag accidentally bypass the ads-only audience.
    // A secondary message must stay manual regardless of the inbound mode.
    const secondaryContact = channel === "whatsapp" &&
      contact?.whatsapp_sender_id != null &&
      Boolean(process.env.WHATSAPP_PRIMARY_SENDER_KEY) &&
      contact.whatsapp_sender_key !== process.env.WHATSAPP_PRIMARY_SENDER_KEY;
    // Under all-contact reply mode, a sender-verified message after activation
    // may enter AI even for imported/older contacts, unless staff has taken over.
    // Check the no-send gates first. Avoid even calling the eligibility
    // helper on every incoming manual chat when secondary AI is OFF.
    const secondaryAiReady = secondaryContact &&
      process.env.WHATSAPP_SECONDARY_SENDER_KEY === "neutro_secondary" &&
      contact.whatsapp_sender_key === process.env.WHATSAPP_SECONDARY_SENDER_KEY &&
      process.env.WHATSAPP_PAID_SECONDARY_AUTOMATION_MODE_ENABLED === "true" &&
      process.env.WHATSAPP_SECONDARY_AI_SEND_ENABLED === "true" &&
      secondaryUsesPrimaryClinicContent(process.env);
    // A separate activation timestamp restricts all-contact AI to NEW inbound
    // messages. Old received messages and unfinished jobs are not replayed.
    const secondaryAudienceEligible = secondaryAiReady
      ? (await isSecondaryAiReplyEligible(contact.id, {
          inboundMessageId: savedInbound.id,
          throwOnUnavailable:Boolean(processingJobId),
          // Unrelated new text may continue while a clinical question awaits
          // staff. The same permission never applies to unsupported/media
          // messages, history replay, follow-ups or marketing automation.
          allowReviewContinuation: !mediaType && !unsupportedType &&
            typeof incoming.text === "string" && incoming.text.trim().length > 0,
          allowAutomaticFreshReply: !mediaType && !unsupportedType &&
            typeof incoming.text === "string" && incoming.text.trim().length > 0,
        }) ||
        (!mediaType && !unsupportedType &&
         typeof incoming.text === "string" && incoming.text.trim().length > 0 &&
         await isSecondarySupervisedAiTextTestEligible(contact.id))) : false;
    // A genuine current 131060 webhook contains no readable text. Give only
    // its fixed recovery menu, even to an old contact otherwise staff-managed.
    // This check does NOT authorize AI inference or a follow-up from the
    // unreadable placeholder; the patient must first respond.
    const secondary131060RecoveryEligible = secondaryAiReady &&
      incoming.unsupportedType === "unsupported" &&
      Array.isArray(incoming.unsupportedErrors) &&
      incoming.unsupportedErrors.some(error => Number(error?.code)===131060) &&
      is131060Message(incoming) && Boolean(recoveryActivation(process.env)) &&
      await canSend131060Recovery({
        contactId:contact.id,inboundMessageId:savedInbound.id,
        throwOnUnavailable: Boolean(processingJobId),
      });
    const secondaryAiConversation = secondaryAiReady &&
      (secondaryAudienceEligible || secondary131060RecoveryEligible);
    // Ineligible or staff-owned secondary conversations stay manual even if
    // the global AI setting is enabled.
    secondaryInboxOnly = secondaryContact && !secondaryAiConversation;
    const preserveBlockedRecovery = async (owner,finalBoundary=false)=>{
      if(!secondaryAiReady||mediaType||unsupportedType||suppressAutoReply||!isRecovery)return false;
      try {
        return await preserveBlockedRecoveredSecondaryReply({isRecovery,contact:owner,inbound:savedInbound,
          text:incoming.text,jobId:processingJobId,inheritedUrgency:keywordReason===URGENT_SAFETY_REASON,
          eligible:false,finalBoundary});
      } catch(error){
        // Do not complete a recovery job until the unanswered review is durable.
        const retryError=new Error("Could not record blocked secondary recovery",{cause:error});
        retryError.code="AI_REPLY_RECOVERY_REVIEW_UNAVAILABLE";
        throw retryError;
      }
    };
    aiCancellationKey = channel === "whatsapp"
      ? aiReplyCancellation.keyForWhatsAppNumber(
          from, senderScoped ? contact.whatsapp_sender_key : null
        )
      : (channel === "facebook" || channel === "instagram")
        ? aiReplyCancellation.keyForChannelContact(channel, from)
        : null;
    aiCancellationToken = aiReplyCancellation.snapshot(aiCancellationKey);
    canSendAutomatedReply = aiCancellationKey
      ? () => aiReplyCancellation.safeToSend(aiCancellationKey, aiCancellationToken) &&
        aiReplyCancellation.inboundMessageCanSend(savedInbound.id)
      : null;

    // A durable pending acknowledgement is separate from ordinary AI work.
    // Never reopen the synthetic handoff or bypass the secondary sender gate.
    if (processingJobId && incoming.__pendingAiHandoff && !secondaryContact) {
      const pending = await getRecoverableAiHandoff(contact.id,processingJobId,savedInbound.id);
      if (!pending || !pending.pending_handoff_text || !automatedRepliesEnabled()) return {wasFirstMessage,keywordReason};
      if (canSendAutomatedReply && !canSendAutomatedReply()) {
        deferPendingCheck();
        return {wasFirstMessage,keywordReason};
      }
      responseAttempted = true;
      await sendTrackedText(pending,pending.pending_handoff_text,"ai_reply",{
        processingJobId,canSend:canSendAutomatedReply,deferPendingCheck,
        reviewReplyToInboundMessageId:savedInbound.id,
        latePreSendCheck:async()=>Boolean(await getRecoverableAiHandoff(contact.id,processingJobId,savedInbound.id)),
      });
      return {wasFirstMessage,keywordReason};
    }

    // A customer's own explicit RM68 enquiry may classify the lead even
    // when secondary conversation AI is disabled. No outbound action or
    // permission is implied. Clinical and sender safety gates stay intact.
    if(channel==="whatsapp" && !mediaType && !unsupportedType &&
       typeof incoming.text==="string" && incoming.text.trim()){
      try {
        await neutroRm68InterestRepo.recordRm68CustomerInterest({
          contactId:contact.id,messageId:savedInbound.id,
          text:incoming.text,clinicConfig,
        });
      } catch(error){
        console.warn("[RM68 lead interest] categorization unavailable:",error?.message);
      }
    }

    // Staff-managed secondary chats must also preserve an authenticated
    // staff appointment acceptance. Record only a pending preference: no
    // AI reply, billing permission, attention alert or booking confirmation.
    if(secondaryInboxOnly&&!mediaType&&!unsupportedType&&
      ["aesthetic_clinic","tcm_clinic"].includes(clinicConfig.businessType)&&
      require("./services/staffAppointmentAcceptanceService").isBriefAcceptance(incoming.text)){
      persistingManualAttention=true;
      await recordStaffAppointmentAcceptance(contact.id,savedInbound.id,incoming.text,{recordOnly:true});
      persistingManualAttention=false;
    }

    // Skip ordinary excluded text before lead scoring, model generation,
    // pricing/media selection and assistant draft creation. The inbound
    // remains saved and unread for staff in the secondary Inbox.
    if (secondaryInboxOnly && !mediaType && !unsupportedType) {
      // Non-ad staff-managed chats remain unread, but routine inbound text
      // must not create Attention or Telegram review noise. Preserve verified
      // and unverified ad origins, urgent safety and blocked recovery.
      persistingManualAttention=true;
      if(await preserveBlockedRecovery(contact)){
        persistingManualAttention=false;
        return {wasFirstMessage,keywordReason};
      }
      const actionable=manualOnlySecondaryAttention(incoming.text,{receivedAt:savedInbound.created_at||Date.now()});
      let staffDisposition="no_actionable_enquiry";
      if(actionable && (["urgent","active_safety"].includes(actionable.kind) ||
          incoming.attribution?.source==="meta_ads" ||
          await contactsRepo.hasManualAttentionAdEvidence(contact.id))){
        if(await messagesRepo.hasStaffReplyAfter(contact.id,savedInbound.id)){
          staffDisposition="staff_already_replied";
        } else {
          // Account questions need an independent record even when a prior
          // clinical concern already owns the attention banner.
          if((actionable.kind==="health" || actionable.kind==="active_safety" || actionable.kind==="account") && contact.mode==="ai"){
            await contactsRepo.setAiReviewAttention(
              contact.id,savedInbound.id,
              String(incoming.text||"").trim().slice(0,350),
              actionable.kind==="account"?"information":"clinical",
              {unansweredOnly:true});
            staffDisposition="review_checked";
          } else if(!contact.needs_attention){
            const updated=await contactsRepo.setAttention(contact.id,true,actionable.reason,
              {unansweredInboundId:savedInbound.id});
            staffDisposition=updated?"attention_set":"attention_already_owned_or_answered";
          } else {
            staffDisposition="existing_attention";
          }
        }
      } else if(actionable) {
        staffDisposition="non_ad_attention_suppressed";
      }
      // Do not log customer content or phone numbers. A failed durable write
      // must propagate to inbound processing retry rather than silently mark
      // an unanswered actionable turn completed.
      persistingManualAttention=false;
      console.log("[Secondary manual-only inbound] contact="+contact.id+
        " inbound="+savedInbound.id+" reason=ai_audience_excluded"+
        " kind="+(actionable?.kind||"none")+" staff="+staffDisposition);
      return { wasFirstMessage, keywordReason };
    }

    if (unsupportedType) {
      // Unsupported provider payloads are already durable/unread in Inbox.
      // A manual-only secondary contact must not enter the AI-review pipeline:
      // that path also emits a Telegram AI-review notification.
      const silent131060 = silentNeutro131060(incoming,contact,clinicConfig,process.env);
      if (!secondaryInboxOnly && !silent131060) {
        const label = channelMessaging.labelForChannel(channel);
        await contactsRepo.setAiReviewAttention(
          contact.id,
          savedInbound.id,
          formatUnsupportedReview({
            channelLabel: label,
            unsupportedType,
            detail: incoming.unsupportedErrors?.[0] || {},
          }),
          "information"
        );
      }
      // Meta 131060 on the Coexistence number contains no customer text.
      // Only an explicit post-activation option may send ONE natural treatment
      // selection menu. Never manufacture advertising referral, service intent,
      // pricing response, image or follow-up from the unavailable message.
      // The delay allows a readable first message or staff Business App echo
      // to arrive, and both checks fail closed if another turn has appeared.
      if (secondaryAiConversation && is131060Message(incoming) &&
          recoveryActivation(process.env)) {
        try {
          await new Promise(resolve => setTimeout(resolve, RECOVERY_DELAY_MS));
          const recoveryAllowed = await canSend131060Recovery({
            contactId: contact.id, inboundMessageId: savedInbound.id,
            throwOnUnavailable: Boolean(processingJobId),
          });
          if (recoveryAllowed && canSendAutomatedReply && !canSendAutomatedReply()) deferPendingCheck();
          if (recoveryAllowed && (!canSendAutomatedReply ||
              canSendAutomatedReply() === true)) {
            const [firstButtons,secondButtons]=recoveryTreatmentGroups(clinicConfig);
            await sendTrackedText(
              contact, build131060RecoveryReply(incoming, clinicConfig, true),
              "system_fallback",
              {
                canSend: canSendAutomatedReply,
                processingJobId,
                deferPendingCheck,
                interactiveButtons: firstButtons,
                recoveryContinuationButtons: secondButtons,
                reviewReplyToInboundMessageId: savedInbound.id,
                latePreSendCheck: (reservedMessageId) =>
                  canSend131060Recovery({
                    contactId: contact.id,
                    inboundMessageId: savedInbound.id,
                    ignoreOutboundMessageId: reservedMessageId,
                  }),
              }
            );
          }
        } catch (recoveryErr) {
          if (processingJobId && ["AI_REPLY_ELIGIBILITY_UNAVAILABLE", "AI_REPLY_PENDING_STAFF_ECHO"].includes(recoveryErr?.code)) throw recoveryErr;
          // A real outbound delivery failure remains independently actionable;
          // the unavailable inbound itself does not create a review.
          console.error("[Meta 131060 recovery] Treatment menu failed:", recoveryErr);
        }
      }
      return { wasFirstMessage, keywordReason };
    }

    let text = incoming.text || "";
    let mediaAttachment = null;

    if (mediaType === "audio") {
      const media = await channelMessaging.downloadIncomingMedia(incoming);
      const [transcript, mp3] = media
        ? await Promise.all([
            secondaryInboxOnly ? null : transcribeAudio(media.buffer, media.mimeType, { contactId: contact.id }),
            convertToMp3(media.buffer),
          ])
        : [null, null];

      if (media) {
        mediaAttachment = mp3
          ? { mimeType: mp3.mimeType, buffer: mp3.buffer }
          : {
              mimeType: media.mimeType.split(";")[0].trim(),
              buffer: media.buffer,
            };
      }

      if (secondaryInboxOnly) {
        await conversationStore.updateInboundMessage(
          contact.id, savedInbound.id, "🎤 [Voice message for staff]",
          mediaAttachment
        );
        // Manual-only secondary contacts must never overwrite this with a
        // null transcript or proceed into any AI/lead-scoring path.
        return { wasFirstMessage, keywordReason };
      } else if (!transcript) {
        await conversationStore.updateInboundMessage(
          contact.id,
          savedInbound.id,
          "🎤 [Voice message could not be transcribed]",
          mediaAttachment
        );
        await contactsRepo.setAiReviewAttention(
          contact.id, savedInbound.id,
          `A ${customerSingular} voice message could not be transcribed. Listen in Inbox if needed.`,
          "information"
        );

        // Keep this unreadable attachment for staff; no automatic apology.
        return { wasFirstMessage, keywordReason };
      }

      text = `🎤 ${transcript}`;
      failureReviewText=text;
      await conversationStore.updateInboundMessage(
        contact.id,
        savedInbound.id,
        text,
        mediaAttachment
      );
    }

    if (mediaType === "image") {
      const media = await channelMessaging.downloadIncomingMedia(incoming);
      if (!media) {
        // Manual chats keep the inbound media placeholder and stay unread,
        // without generating AI-review alerts or Telegram notifications.
        if (!secondaryInboxOnly) {
          await contactsRepo.setAiReviewAttention(
            contact.id, savedInbound.id,
            `A ${customerSingular} photo could not be downloaded.`,
            "information"
          );
        }
        // A photo can have a valid text caption. Staff reviews the missing
        // picture, but the caption must still be handled as an ordinary
        // customer question, not silently discarded.
        if (!String(incoming.text || "").trim()) {
          return { wasFirstMessage, keywordReason };
        }
      } else {
        mediaAttachment = { mimeType: media.mimeType, buffer: media.buffer };
      }

      text = incoming.text ? `📷 ${incoming.text}` : `📷 [${customerLabel} sent a photo]`;
      try {
        await conversationStore.updateInboundMessage(
          contact.id, savedInbound.id, text, mediaAttachment
        );
      } catch (imageStorageErr) {
        // The inbound was committed before this optional R2 upload.
        // Manual-only secondary chats retain the original unread placeholder,
        // with no AI review, takeover, Telegram alert or automatic reply.
        if (!secondaryInboxOnly) throw imageStorageErr;
        console.error(
          `Failed to store WhatsApp photo media for ${channel}:${from}; keeping the durable Inbox placeholder:`,
          imageStorageErr
        );
        mediaAttachment = null;
      }
    }

    if (mediaType === "video") {
      const media = await channelMessaging.downloadIncomingMedia(incoming);
      text = incoming.text
        ? `🎥 ${incoming.text}`
        : `🎥 [${customerLabel} sent a video]`;

      if (media) {
        const downloadedMime = String(media.mimeType || "")
          .split(";")[0]
          .trim()
          .toLowerCase();
        mediaAttachment = {
          mimeType: downloadedMime.startsWith("video/")
            ? downloadedMime
            : "video/mp4",
          buffer: media.buffer,
        };

        try {
          await conversationStore.updateInboundMessage(
            contact.id,
            savedInbound.id,
            text,
            mediaAttachment
          );
        } catch (videoStorageErr) {
          // The durable inbound placeholder is already visible in the Inbox.
          // Storage failure should not trigger a misleading AI/system reply.
          console.error(
            `Failed to store WhatsApp video media for ${channel}:${from}; keeping the durable placeholder:`,
            videoStorageErr
          );
          if (!secondaryInboxOnly) {
            await contactsRepo.setAiReviewAttention(
              contact.id, savedInbound.id,
              `A ${customerSingular} video could not be stored.`,
              "information"
            );
          }
          mediaAttachment = null;
        }
      } else {
        console.warn(
          `Could not download WhatsApp video ${incoming.mediaId || id || "without media id"} for ${from}; keeping the durable placeholder.`
        );
        if (!secondaryInboxOnly) {
          await contactsRepo.setAiReviewAttention(
            contact.id, savedInbound.id,
            `A ${customerSingular} video could not be downloaded.`,
            "information"
          );
        }
      }
    }

    if (mediaType === "sticker") {
      const media = await channelMessaging.downloadIncomingMedia(incoming);
      text = `🙂 [${customerLabel} sent a sticker]`;

      if (media) {
        const downloadedMime = String(media.mimeType || "")
          .split(";")[0]
          .trim()
          .toLowerCase();
        mediaAttachment = {
          // WhatsApp stickers are WebP media. Keep a defensive image fallback
          // so a missing/odd provider MIME does not make the Inbox download
          // render as an arbitrary binary attachment.
          mimeType: downloadedMime.startsWith("image/")
            ? downloadedMime
            : "image/webp",
          buffer: media.buffer,
        };
      } else {
        console.warn(
          `Could not download WhatsApp sticker ${incoming.mediaId || id || "without media id"} for ${from}; keeping the customer turn as a text placeholder.`
        );
      }

      try {
        await conversationStore.updateInboundMessage(
          contact.id,
          savedInbound.id,
          text,
          mediaAttachment
        );
      } catch (stickerStorageErr) {
        // The durable inbound claim already contains the neutral sticker
        // placeholder. Sticker artwork is optional UI media, so an R2/storage
        // problem must not trigger the generic customer-facing error reply or
        // hand the conversation to staff. A later customer turn should continue
        // normally even if this sticker could not be attached.
        console.error(
          `Failed to store WhatsApp sticker media for ${channel}:${from}; keeping the durable placeholder without changing ownership:`,
          stickerStorageErr
        );
        mediaAttachment = null;
      }
    }

    // Preserve incoming secondary media before handing the turn to staff.
    // Do not enter any AI response, promotion, or auto-follow-up path.
    if (secondaryInboxOnly) {
      // The inbound preparation already marked the message unread. Do not
      // manufacture a human-intervention/AI-review flag for ordinary manual
      // Business App conversations: setAttention also sends Telegram alerts.
      return { wasFirstMessage, keywordReason };
    }

    // Only sender-verified customer decisions may persist; never overwrite
    // staff-managed CRM or treat this as permission to send marketing.
    if (secondaryAiConversation && !mediaType && !unsupportedType &&
        typeof text==="string" && text.trim()) {
      try {
        await secondaryFollowUpTreatmentRepo.recordFromInbound({
          contactId:contact.id,messageId:savedInbound.id,
          senderKey:contact.whatsapp_sender_key,text,clinicConfig,
        });
      } catch (_) {
        console.warn("[Secondary follow-up] treatment evidence write unavailable.");
      }
    }

    // Photos/videos without captions and stickers contain no textual intent
    // that can safely support a sales-temperature decision.
    const temperatureReviewEligible = Boolean(text.trim()) && !(
      (mediaType === "image" && !incoming.text) ||
      (mediaType === "video" && !incoming.text) ||
      mediaType === "sticker"
    );

    if (temperatureReviewEligible) {
      try {
        await reviewLeadTemperatureForMessage(contact.id, savedInbound.id, text);
      } catch (temperatureErr) {
        // Lead categorization must never prevent or replace a customer reply.
        console.error(
          `Failed to apply lead temperature rules for contact ${contact.id}:`,
          temperatureErr
        );
      }
    }

    // Persist an explicit personal callback before AI generation and before
    // any follow-up worker can substitute a sales video. A callback is a
    // sales hold, not consent, a confirmed appointment or an outbound send.
    if (!mediaType && !unsupportedType && clinicConfig.businessType==="tcm_clinic" &&
        /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName||clinicConfig.clinicName||"")) &&
        requestsNextDayContact(text) && !isUrgentSafetyMessage(text) &&
        !isActiveSafetyConcern(text) && !hasClinicalMediaRisk(text)) {
      try {
        const nextDay=new Date(new Date(savedInbound.created_at).getTime()+86400000);
        if(Number.isFinite(nextDay.getTime())){
          const parts=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kuala_Lumpur",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(nextDay).map(x=>[x.type,x.value]));
          const requestedCallbackDate=parts.year+"-"+parts.month+"-"+parts.day;
          const recorded=await persistSalesFollowUpIntent({contactId:contact.id,inboundId:savedInbound.id,customerText:text,intent:"deferred",requestedCallbackDate});
          const owner=await contactsRepo.getContactById(contact.id);
          if(recorded && owner && !owner.needs_attention)await contactsRepo.setAttention(contact.id,true,
            "Customer requested a personal follow-up on "+requestedCallbackDate+". Check the latest conversation and contact them on that date.",{notifyWebPush:false,unansweredInboundId:savedInbound.id});
        }
      } catch(error){console.warn("[Customer callback] Could not record requested follow-up",error?.code||"unknown");}
    }

    // Preserve a real customer acceptance of the latest verified STAFF offer
    // before calling the model. It is a pending preference, NOT a booking.
    let acceptedStaffOffer = null;
    if (["aesthetic_clinic", "tcm_clinic"].includes(clinicConfig.businessType)) {
      try {
        acceptedStaffOffer = await recordStaffAppointmentAcceptance(contact.id, savedInbound.id, text);
      } catch (agreementError) {
        console.error(`Could not record staff appointment acceptance for contact ${contact.id}:`, agreementError);
      }
    }

    const hasInterpretableText =
      mediaType !== "sticker" &&
      !(mediaType === "video" && !String(incoming.text || "").trim());
    const currentKeywordReason =
      hasInterpretableText ? checkKeywordTriggers(text) : null;
    const urgentSafety =
      hasInterpretableText &&
      (isUrgentSafetyMessage(text) || inheritedKeywordReason === URGENT_SAFETY_REASON);
    keywordReason = urgentSafety
      ? URGENT_SAFETY_REASON
      : currentKeywordReason;

    // Re-read ownership after media processing. Staff may have taken over
    // while a download or transcription was running.
    const currentContact = await contactsRepo.getContactById(contact.id);
    if (!currentContact) throw new Error(`Contact ${contact.id} disappeared during processing.`);
    contact = currentContact;

    if (contact.mode === "human") {
      // Ordinary direct WhatsApp chats are already visible/unread for staff.
      // Preserve safety and existing explicit staff tasks; never change mode.
      if(channel==="whatsapp" && isNeutroAttentionScope(contact,clinicConfig,process.env) &&
          !urgentSafety && !isActiveSafetyConcern(text) &&
          incoming.attribution?.source!=="meta_ads" &&
          !await contactsRepo.hasManualAttentionAdEvidence(contact.id)) {
        return {wasFirstMessage,keywordReason};
      }
      await contactsRepo.setAttention(
        contact.id,
        true,
        keywordReason || "New message — conversation is staff-owned.",
        {
          // Routine inbound messages in an already staff-owned conversation
          // should update Inbox attention without becoming phone push spam.
          // Deterministic keyword/safety escalations remain high priority.
          notifyWebPush: Boolean(keywordReason),
        }
      );
      console.log(`Skipping AI reply for ${channel}:${from} — conversation is in human mode.`);
      return { wasFirstMessage, keywordReason };
    }

    if (mediaType === "video" && !String(incoming.text || "").trim()) {
      // The Inbox can play the stored video, but the AI does not inspect video
      // frames or audio. Keep captionless videos as genuine inbound turns
      // without inventing a response from media content it cannot interpret.
      // Surface the turn to staff while leaving AI ownership unchanged so the
      // next normal customer message can still be handled automatically.
      await contactsRepo.setAiReviewAttention(
        contact.id, savedInbound.id,
        `${customerLabel} sent a video without a caption. Review frames in Inbox.`,
        "information"
      );
      console.log(
        `Stored WhatsApp video for ${channel}:${from} without generating an AI reply.`
      );
      return { wasFirstMessage, keywordReason };
    }

    if (mediaType === "sticker") {
      // Stickers deliberately stop here. They remain genuine inbound customer
      // turns (unread + follow-up boundary), but no AI interpretation or
      // customer-facing fallback is generated from the artwork.
      console.log(
        `Stored WhatsApp sticker for ${channel}:${from} without generating an AI reply.`
      );
      return { wasFirstMessage, keywordReason };
    }

    const staffAlreadyReplied = await messagesRepo.hasStaffReplyAfter(
      contact.id,
      savedInbound.id
    );
    if (staffAlreadyReplied) {
      // A live staff assist answers this turn without permanently taking over.
      // Avoid a duplicate customer reply. Urgent safety still locks ownership
      // until staff explicitly releases it, even when staff answered quickly.
      if (keywordReason === URGENT_SAFETY_REASON) {
        await pauseAiForHumanHandoff(contact.id, keywordReason);
      }
      console.log(
        `Skipping AI reply for ${channel}:${from} — staff already answered this customer turn.`
      );
      return { wasFirstMessage, keywordReason };
    }

    // A routine staff greeting or treatment question does not pause AI on the
    // next customer turn. Only independently verified appointment coordination
    // may temporarily remain with staff. Same-turn staff replies and explicit
    // Human-mode/clinical safeguards are checked separately.
    if(channel==="whatsapp"&&clinicConfig.businessType==="tcm_clinic"&&
       /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName||clinicConfig.clinicName||""))&&
       !keywordReason&&!urgentSafety&&!isActiveSafetyConcern(text)&&
       !hasClinicalMediaRisk(text)&&
       !isExplicitStaffRequest(text)&&!whatsappPolicy.classifyOptOutText(text)&&
       await messagesRepo.hasActiveStaffBookingConversation(contact.id,savedInbound.id)){
      // A cancellation arriving while staff is handling the booking must
      // reach the staff review queue; suppress the bot's competing reply.
      if(isDefiniteAppointmentCancellation(text)){
        await contactsRepo.setAiReviewAttention(
          contact.id,savedInbound.id,String(text).slice(0,350),
          hasClinicalMediaRisk(text)?"clinical":"information");
      }
      console.info("Skipping Neutro AI response: verified active staff appointment coordination.");
      return {wasFirstMessage,keywordReason};
    }

    // Earlier messages in the same typing burst are fully saved/transcribed and
    // included in history, but only the last one gets an AI response. This is
    // what turns three short chat bubbles into one coherent assistant reply.
    if (suppressAutoReply) {
      // A prior non-urgent issue in the burst must still be visible to staff
      // even when the final text is the only customer-facing AI answer.
      if (keywordReason && keywordReason !== URGENT_SAFETY_REASON) {
        await contactsRepo.setAiReviewAttention(
          contact.id, savedInbound.id, String(text).slice(0, 350), "clinical"
        );
      }
      return { wasFirstMessage, keywordReason, replyWasSuppressedForBatch: automatedRepliesEnabled() };
    }

    if (!automatedRepliesEnabled()) {
      // Even with replies globally disabled, every deterministic safety,
      // complaint and human-request keyword must alert staff. Use the legacy
      // recovery reason only for nonmedical takeovers (PR #304).
      if (keywordReason) {
        const medicalConcern = keywordReason === URGENT_SAFETY_REASON ||
          isActiveSafetyConcern(text);
        const pausedContact = await pauseAiForHumanHandoff(
          contact.id,
          medicalConcern ? keywordReason : "AI handed off this conversation."
        );
        if (pausedContact) contact = pausedContact;
      }
      console.log(`Skipping AI reply for ${channel}:${from} — automated replies are globally paused.`);
      return { wasFirstMessage, keywordReason };
    }

    const history = await conversationStore.getHistoryForContact(contact.id, {
      throughMessageId: savedInbound.id,
    });
    // A customer may delete their message during the typing debounce or
    // while the job is starting. The history loader deliberately excludes
    // revoked/unreadable turns; never reply to an older message in their place.
    const currentTurn = history.at(-1);
    if (currentTurn?.role !== "user" ||
        Number(currentTurn.contextMessageId) !== Number(savedInbound.id)) {
      // The history filter also excludes other unreadable data. A missing
      // turn alone is not proof of a customer deletion; check the exact row.
      const [liveInbound] = await messagesRepo.getInboundMutationStatesForContact(contact.id, [savedInbound.id]);
      if (liveInbound?.whatsapp_customer_mutation ||
          !aiReplyCancellation.inboundMessageCanSend(savedInbound.id)) {
        console.info("[AI reply] Skipping generation: current inbound was invalidated.");
        return { wasFirstMessage, keywordReason: null, replyTargetInvalidated: true };
      }
      // Use the existing durable internal review path for unexpected gaps.
      // Do not replay a preceding message or send an error to the customer.
      const error = new Error("Current inbound unexpectedly absent from readable AI history.");
      error.code = "AI_REPLY_HISTORY_MISSING";
      // If even the persisted row is gone, no message-scoped review can be
      // written safely. Let the durable recovery path reconcile that job.
      error.missingPersistedInbound = !liveInbound;
      throw error;
    }
    // A genuine 131060 first inbound can be followed by an accepted menu
    // before Meta delivers a readable, verified CTWA referral. Do not use
    // history.length === 2 as the proof boundary: the durable ad proof
    // verifies both provider payloads and excludes unrelated intervening
    // staff/customer messages. A button tap is not ad attribution.
    const hasUnreadablePlaceholder = secondaryAiConversation &&
      history.some(entry => entry?.role === "user" &&
        /^📎 \[[^\]]{1,100} sent a WhatsApp message that could not be displayed\]$/u
          .test(String(entry.content || "")));
    const hasFirstUnreadablePlaceholder = hasUnreadablePlaceholder &&
      history.length >= 2 && history[0]?.role === "user" &&
      /^📎 \[[^\]]{1,100} sent a WhatsApp message that could not be displayed\]$/u
        .test(String(history[0]?.content || ""));
    const isVerifiedAdInbound = hasFirstUnreadablePlaceholder &&
      incoming?.attribution?.source === "meta_ads" &&
      String(incoming.attribution?.sourceType || "").toLowerCase() === "ad";
    let verifiedFirstReadableAd = isVerifiedAdInbound &&
      preclaimed?.verifiedUnavailableFirstAd === true;
    if (!verifiedFirstReadableAd && isVerifiedAdInbound &&
        preclaimed?.verifiedUnavailableFirstAd !== true) {
      try {
        verifiedFirstReadableAd = Boolean(await firstAdProofRepo.getVerifiedFirstAdMessage(
          contact.id,savedInbound.id
        ));
      } catch (err) {
        console.warn("[Secondary 131060 first reply] Durable proof lookup unavailable:",
          err?.message);
      }
    }
    // An accepted, sender-bound recovery menu permits ONLY removing the
    // original unreadable placeholder from the model's prompt. The customer
    // may choose a button or type a treatment, and later turns still work.
    // Never change staff-visible history or infer a missing advertisement.
    const recoveryPromptProof = hasUnreadablePlaceholder &&
      history.length >= 3
      ? await getVerifiedRecoveryHistoryProof({
          contactId: contact.id, inboundMessageId: savedInbound.id,
        }) : null;
    const readableRecoveryHistory = readableHistoryForRecoverySelection(
      history, recoveryPromptProof
    );
    // Resolve only the recovered informational review, never a clinical,
    // booking, opt-out, or delivery review. Accept configured bare service names
    // and ordinary unambiguous enquiries as well as the exact menu titles.
    if (recoveryPromptProof && !keywordReason && !urgentSafety &&
      (isOtherRecoverySelection(text) || bareServiceName(text,clinicConfig.services,clinicConfig.serviceAliases) ||
       recoveryTreatmentGroups(clinicConfig).flat().filter(button=>button.id!=="neutro_131060_other").some(button =>
        button.title.normalize("NFKC").replace(/\s+/g,"").toLowerCase() ===
        String(text||"").normalize("NFKC").replace(/\s+/g,"").toLowerCase()))) {
      try {
        await contactsRepo.resolveRecovered131060Review(
          contact.id,recoveryPromptProof.unavailable_message_id);
      } catch (err) {
        console.warn("[Meta 131060 recovery] Review resolution unavailable:",err?.message);
      }
    }
    const explicitReplyLanguage = detectExplicitLanguagePreference(text);
    const newerLanguageTurn=explicitReplyLanguage
      ? {id:savedInbound.id,language:explicitReplyLanguage}
      : latestExplicitLanguageTurn(readableRecoveryHistory,contact.reply_language_message_id);
    const currentSavedPreference=newerLanguageTurn?.language || contact.reply_language_preference;
    if (newerLanguageTurn && typeof contactsRepo.saveReplyLanguagePreference === "function") {
      try {
        await contactsRepo.saveReplyLanguagePreference(contact.id,newerLanguageTurn.id,newerLanguageTurn.language);
      } catch (error) {
        console.warn("[Reply language] preference persistence unavailable contact=" + contact.id, error?.code || "unknown");
      }
    }
    const staffReminderAcceptance = appointmentRecognitionEnabled(clinicConfig) && resolveStaffReminderAcceptance({
      history,inboundId:savedInbound.id,customerText:text,receivedAt:savedInbound.created_at,now:new Date(),
    });
    let mediaLanguage = explicitReplyLanguage || detectReplyConversationLanguage(
      readableRecoveryHistory
        .slice()
        .reverse()
        .filter((message) => message?.role === "user")
        .map((message) => message.content), "en", currentSavedPreference || staffReminderAcceptance?.language,{history:readableRecoveryHistory}
    );
    const marketingStopQuestion = whatsappPolicy.extractQuestionAfterMarketingOptOut(text);
    const commercialHistory = secondaryAiConversation ? scopeRecoveryCommercialHistory(history) : history;
    const recoveryOther = Boolean(recoveryPromptProof && isOtherRecoverySelection(text));
    const recoveryTopicReset = commercialHistory !== history;
    // Keep the actual customer message intact in Neon. Only the model's
    // current-turn context is narrowed to the separately asked service question
    // so it cannot interpret the marketing refusal as a request for a deal.
    const modelContextHistory = recoveryTopicReset ? scopeRecoveryCommercialHistory(readableRecoveryHistory) : readableRecoveryHistory;
    const priorClinicalContext = recoveryTopicReset ? priorRecoveryClinicalContext(readableRecoveryHistory,hasClinicalMediaRisk) : [];
    const replyHistory = marketingStopQuestion
      ? modelContextHistory.map((entry, index) =>
          index === modelContextHistory.length - 1 && entry?.role === "user"
            ? { ...entry, content: marketingStopQuestion } : entry)
      : modelContextHistory;
    // Filtered/bounded model history is not proof that this is a new lead.
    // Preserve genuine first-ad and suppressed-first-reply recovery, but do
    // not reintroduce the clinic for an existing lead requesting a language.
    const continuingLanguageRequest = Boolean(detectExplicitLanguagePreference(text)) &&
      !verifiedFirstReadableAd && (history.some(message => message?.role === "assistant") ||
        (!wasFirstMessage && !forceFirstMessage));
    const isFirstMessage = !continuingLanguageRequest &&
      (forceFirstMessage || history.length === 1 || verifiedFirstReadableAd);
    const customerMessages = readableRecoveryHistory.filter((message) => message?.role === "user");
    const newestCustomerText = customerMessages.at(-1)?.content || text;
    const generateFirstIntro = isFirstMessage && shouldGenerateLocalizedIntro(
      newestCustomerText,
      clinicConfig.introMessage
    );

    // High-confidence urgent safety phrases must not depend on an AI provider.
    // Bypass model generation completely so outages/capacity failures cannot
    // replace immediate-care guidance with the generic processing-error reply.
    // Snapshot the operator-approved pricing mode once for this inbound.
    // Use exactly the same mode in prompt construction, language correction
    // and the final text/media authorization; never mutate clinicConfig.
    const aiPricingMode=resolveContactPricingMode({
      baseMode:clinicConfig.aiPricingIntentMode,contactId:contact.id,channel,
    });
    if(aiPricingMode==="enabled" && clinicConfig.aiPricingIntentMode==="shadow"){
      console.info("[Pricing test contact] contact="+contact.id+" inbound="+savedInbound.id+" mode=enabled");
    }
    let aiReply;
    const naturalReplyAuthority=usesNaturalReplyAuthority(clinicConfig);
    const replyOverrideAudit=createReplyOverrideAudit();
    const modelOwnedWording=resolveAiReplyAuthorityMode(clinicConfig)!=="legacy";
    const modelGetReply=replyOverrideAudit.wrapModel(ai.getReply,parseAiReplyResult,{maxCalls:modelOwnedWording?2:Infinity});
    const readRoutineReviewEvidence=createClinicalReviewEvidenceReader(
      ()=>contactsRepo.getTcmReviewEvidence(contact.id,savedInbound.id),
      {reuseVeto:naturalReplyAuthority}
    );
    let originalModelReply = null;
    let optionalClosedTurn = false;
    let acceptedSalesDecision = null;
    let languageCheckedModelReply = null;
    let reviewCorrectionInput = null;
    let languageReviewRequired = false;
    let modelLocationOnly = false;
    let flagged = false;
    let reviewRequired = false;
    let reviewType = null;
    let clinicalAcknowledgement = null;
    let rm68ClinicalConcern = false;
    let reviewContinuationTextOnly = false;
    let bookingReady = false;
    let verifiedBookingForHours = null;
    let appointmentTurnContext = null;
    let serviceQuery = false;
    let serviceQuerySource = null;
    let metaAdContext = null;
    let metaAdCreativeService = null;
    let priceQuery = false;
    let packageQuery = false;
    let modelPricingStage = null;
    let modelPricingIntent = null;
    let details = null;
    let fixedAdFirstReply = null;
    let verifiedAdOpeningUnavailable = false;
    // Treat a digit as a pricing choice only when it answers a recent,
    // assistant-authored numbered service menu in an active price thread.
    // This avoids Gemini timeout/fallback and spurious clinical reviews for "1".
    const numberedPricingSelection = !keywordReason && !marketingStopQuestion &&
      clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true
      ? resolveNumberedPricingMenuSelection({
          customerText: text, conversationHistory: commercialHistory,
          services: clinicConfig.services, serviceAliases: clinicConfig.serviceAliases,
        }) : null;

    if (urgentSafety || isActiveSafetyConcern(text)) {
      flagged = true;
      replyOverrideAudit.note("urgentSafetyHandoff");
      aiReply = fallbackHandoffReply(
        text,
        clinicConfig.escalation.handoffMessage,
        { urgent: true, language: mediaLanguage }
      );
    } else if (isExplicitStaffRequest(text)) {
      flagged = true;
      replyOverrideAudit.note("explicitStaffHandoff");
      aiReply = fallbackHandoffReply(text, clinicConfig.escalation.handoffMessage, { language: mediaLanguage });
    } else {
      try {
        // This is a local Postgres lookup only. Meta enrichment stays
        // fire-and-forget, so a Graph API delay/failure can never block the
        // customer reply. Creative copy takes priority. Internal ad names may
        // contribute only a canonical configured service, not raw metadata.
        metaAdContext = recoveryTopicReset ? null : await loadMetaAdReplyContext(contact.id, {
          services: clinicConfig.services,
          aliases: clinicConfig.serviceAliases,
          promotions: clinicConfig.promotions,
        });
        if(!isFirstMessage && metaAdContext){
          mediaLanguage=explicitReplyLanguage||detectReplyConversationLanguage(
            readableRecoveryHistory.slice().reverse().filter(row=>row?.role==="user").map(row=>row.content),
            "en",currentSavedPreference || staffReminderAcceptance?.language,{history:readableRecoveryHistory,metaAdContext});
        }
        metaAdCreativeService = resolveMetaAdCreativeService(
          metaAdContext,
          clinicConfig.services,
          clinicConfig.serviceAliases
        );
      } catch (contextErr) {
        console.error(
          `Failed to load Meta ad reply context for contact ${contact.id}:`,
          contextErr
        );
      }

      // The CRM booking status is separate from chat text. Give the model the
      // verified status so an accepted staff offer does not become a fabricated
      // reservation, and a confirmed booking does not request confirmation again.
      let bookingContext = null;
      let priorNonCustomer=false;
      try {
        const lead = await pipelineRepo.getActiveLeadForContact(contact.id,undefined,{includeSalesState:usesNaturalReplyAuthority(clinicConfig)});
        priorNonCustomer=lead?.sales_followup_state==="non_customer";
        if (lead) {
          bookingContext = {
            status: lead.appointment_status,
            appointmentAt: lead.appointment_at,
            ...(acceptedStaffOffer ? { acceptedStaffOffer: acceptedStaffOffer.agreedTimeText } : {}),
          };
          verifiedBookingForHours = bookingContext;
        }
      } catch (bookingContextErr) {
        console.warn(`Failed to load appointment state for contact ${contact.id}:`, bookingContextErr);
      }
      fixedAdFirstReply = !keywordReason && !marketingStopQuestion
        ? resolveFixedAdFirstReply({
            config: clinicConfig.adFirstReply,
            // Use the durable all-message first-turn evidence. The AI context
            // filters failed/sticker rows and is not a reliable uniqueness test.
            isFirstMessage: wasFirstMessage === true || verifiedFirstReadableAd,
            conversationHistory: verifiedFirstReadableAd ? history.slice(-1) : history,
            customerText: text,
            language: mediaLanguage,
            metaAdContext,
            metaAdCreativeService,
            // This fresh, signed Meta webhook may carry a new ad click even
            // when an older lead has no saved current-ad attribution.
            currentAdReferral: channel === "whatsapp" ? incoming?.attribution : null,
            keywordReason,
            isTextMessage: !mediaType || mediaType === "text",
            hasExistingBooking: Boolean(acceptedStaffOffer ||
              bookingContext?.appointmentAt ||
              bookingContext?.acceptedStaffOffer ||
              /^(?:booked|confirmed|scheduled)$/iu.test(String(bookingContext?.status || ""))),
            services: clinicConfig.services,
            serviceAliases: clinicConfig.serviceAliases,
            businessName: clinicConfig.businessName,
            onSkip: (reason) => {
              if (metaAdContext) console.info(
                "[Fixed ad first reply] decision=ai_fallback contact=" + contact.id +
                " inbound=" + savedInbound.id + " reason=" + reason
              );
            },
          }) : null;
      if (!fixedAdFirstReply && recoveryPromptProof && !keywordReason && !marketingStopQuestion &&
          !hasClinicalMediaRisk(text) && !isRm68ClinicalConcern(text) &&
          !acceptedStaffOffer && !bookingContext?.appointmentAt &&
          !/^(?:booked|confirmed|scheduled)$/iu.test(String(bookingContext?.status || ""))) {
        fixedAdFirstReply = recoveryBreastCampaignOpening({history:commercialHistory,customerText:text,config:clinicConfig,language:mediaLanguage});
      }
      if (recoveryOther && !keywordReason && !marketingStopQuestion) {
        replyOverrideAudit.note("recoveryOtherOpening");
        const recoveryFallback=mediaLanguage==="zh"
          ? "好的 😊 请问您想改善什么情况，或想了解哪方面的护理呢？我可以为您介绍适合的护理。"
          : safeGreetingReply(mediaLanguage);
        const selected=resolveAiReplyAuthorityMode(clinicConfig)!=="legacy" ? await personalizeNeutralReply({
          config:clinicConfig,kind:"recovery_other",history:replyHistory,customerText:text,
          language:mediaLanguage,channel,contactId:contact.id,fallback:recoveryFallback,
          getReply:modelGetReply,parseReply:parseAiReplyResult,priorClinicalContext,
        }) : {reply:recoveryFallback,source:"fallback"};
        aiReply=selected.reply;
        if(selected.source==="model"){
          originalModelReply=aiReply;languageCheckedModelReply=aiReply;replyOverrideAudit.acceptGeneratedText(aiReply);
          replyOverrideAudit.note("model_recovery_other");
        }
      } else if (numberedPricingSelection) {
        // This is an independently verified customer choice, not an inferred
        // model outcome. Price and media remain subject to downstream guards.
        replyOverrideAudit.note("numberedPricingMenu");
        aiReply = priceCheckingReply("latest_package", mediaLanguage);
        priceQuery = true;
        details = { treatment: numberedPricingSelection.treatment };
        if(resolveAiReplyAuthorityMode(clinicConfig)!=="legacy" &&
           (!canSendAutomatedReply||canSendAutomatedReply())){
          const selectedTreatment=numberedPricingSelection.treatment;
          const currentPrices=verifiedPricesForService(selectedTreatment,clinicConfig.promotions,text,commercialHistory,
            {clarifiedPriceService:selectedTreatment});
          // The quote validator cannot paraphrase arbitrary package titles,
          // voucher conditions or explicit session counts. Avoid spending an
          // AI call where the deterministic formatter is required anyway.
          if(currentPrices?.length && currentPrices.every(p=>!p.title&&!p.afterVoucher&&p.sessionsIncluded==null)){
            const candidate={type:"price",source:"numbered_price_menu",treatment:selectedTreatment,
              clarifiedPriceService:selectedTreatment,prices:currentPrices,servicePrice:null};
            const decision=resolveApprovedPricingAssessment({mode:aiPricingMode,numberedMenuDecision:candidate,
              customerText:text,conversationHistory:commercialHistory,services:clinicConfig.services,
              serviceAliases:clinicConfig.serviceAliases,resultMedia:clinicConfig.resultMedia,promotions:clinicConfig.promotions,
              flagged,bookingReady,keywordReason,marketingStopQuestion}).decision;
            if(decision && !decision.sharedOfferKey){
              const quoteInput={customerText:text,treatment:selectedTreatment,clarifiedPriceService:selectedTreatment,
                verifiedNumberedSelection:selectedTreatment,pricingDecision:decision,priceRequested:true,
                services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,promotions:clinicConfig.promotions,
                conversationHistory:commercialHistory,language:mediaLanguage,preserveNaturalReply:true,aiFirstReplyAuthority:true};
              const reference=ensureVerifiedPriceReply({...quoteInput,reply:aiReply}).reply;
              const selected=await personalizeVerifiedCopy({config:clinicConfig,kind:"numbered_price",
                reference,history:replyHistory,customerText:text,language:mediaLanguage,channel,contactId:contact.id,
                getReply:modelGetReply,parseReply:parseAiReplyResult,priorClinicalContext,canSend:canSendAutomatedReply,
                isCurrent:()=>approvedPackagePricesCurrent(decision,clinicConfig.promotions,Date.now()),
                validate:draft=>{
                  const checked=ensureVerifiedPriceReply({...quoteInput,reply:draft});
                  return checked.verifiedQuote===true&&checked.restored===false&&
                    finalApprovedQuoteStatus(draft,decision,{promotions:clinicConfig.promotions,
                      services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases})==="quoted";
                }});
              // Only a validated changed model draft replaces the placeholder.
              // The later independent approval and live formatter still run.
              if(selected.source==="model"){
                aiReply=selected.reply;
                originalModelReply=aiReply;languageCheckedModelReply=aiReply;replyOverrideAudit.acceptGeneratedText(aiReply);
                replyOverrideAudit.note("model_numbered_price_wording");
              }else if(selected.source==="unchanged")replyOverrideAudit.note("numbered_price_wording_unchanged");
            }
          }
        }
      } else if (fixedAdFirstReply) {
        replyOverrideAudit.note("configuredAdOpening");
        aiReply = fixedAdFirstReply.reply;
        // Exact dated event copy is an operator-approved offer. Do not pay
        // for generation that cannot materially improve those fixed facts.
        if(resolveAiReplyAuthorityMode(clinicConfig)!=="legacy" && !fixedAdFirstReply.campaignKey){
          const reference=fixedAdFirstReply.reply;
          const selected=await personalizeVerifiedCopy({config:clinicConfig,kind:"ad_opening",reference,
            history:replyHistory,customerText:text,language:mediaLanguage,channel,contactId:contact.id,
            getReply:modelGetReply,parseReply:parseAiReplyResult,priorClinicalContext,canSend:canSendAutomatedReply,
            isCurrent:()=>refreshVerifiedAdOpening({opening:fixedAdFirstReply,config:clinicConfig.adFirstReply,
              services:clinicConfig.services,language:mediaLanguage}).status==="unchanged"});
          if(selected.source==="model"){
            aiReply=selected.reply;
            originalModelReply=aiReply;languageCheckedModelReply=aiReply;replyOverrideAudit.acceptGeneratedText(aiReply);
            replyOverrideAudit.note("model_verified_ad_wording");
          }else if(selected.source==="unchanged")replyOverrideAudit.note("verified_ad_wording_unchanged");
        }
        if(!fixedAdFirstReply.campaignKey){
          const refreshed=refreshVerifiedAdOpening({opening:fixedAdFirstReply,config:clinicConfig.adFirstReply,
            services:clinicConfig.services,language:mediaLanguage});
          if(refreshed.status==="unavailable"){
            verifiedAdOpeningUnavailable=true;
            aiReply=safeGreetingReply(mediaLanguage);
            fixedAdFirstReply={...fixedAdFirstReply,reply:aiReply,treatment:null,serviceQuery:false,serviceQuerySource:null};
            reviewContinuationTextOnly=true;
            originalModelReply=null;languageCheckedModelReply=null;
            replyOverrideAudit.note("verified_ad_opening_unavailable");
          }else if(refreshed.status==="updated"){
            fixedAdFirstReply=refreshed.opening;
            aiReply=fixedAdFirstReply.reply;
            originalModelReply=null;languageCheckedModelReply=null;
            replyOverrideAudit.note("verified_ad_opening_updated");
          }
        }
        serviceQuery = fixedAdFirstReply.serviceQuery;
        serviceQuerySource = fixedAdFirstReply.serviceQuerySource;
        details = { treatment: fixedAdFirstReply.treatment };
        console.info("[Fixed ad first reply] contact=" + contact.id +
          " inbound=" + savedInbound.id + " treatment=" + fixedAdFirstReply.treatment);
      } else if (isGreetingOrLanguageOnly(text) && detectExplicitLanguagePreference(text) &&
          !replyHistory.some(message => message?.role === "assistant")) {
        // A language-only request is an administrative preference, not a
        // clinical question or a reason to send images or transfer to staff.
        // Keep existing urgent safety and explicit staff-request guards above.
        const requested = detectExplicitLanguagePreference(text);
        replyOverrideAudit.note("explicitLanguagePreference");
        aiReply = requested === "en"
          ? "Of course 😊 I'll reply in English from now on. What would you like to know about our treatments?"
          : requested === "ms"
            ? "Boleh 😊 Selepas ini saya akan balas dalam Bahasa Malaysia. Apa yang anda ingin tahu tentang rawatan kami?"
            : "好的 😊 接下来我会用中文回复您。您想进一步了解哪项护理呢？";
        if(resolveAiReplyAuthorityMode(clinicConfig)!=="legacy"){
          const selected=await personalizeNeutralReply({
            config:clinicConfig,kind:"language_preference",history:replyHistory,customerText:text,
            language:mediaLanguage,channel,contactId:contact.id,fallback:aiReply,
            getReply:modelGetReply,parseReply:parseAiReplyResult,priorClinicalContext,
          });
          aiReply=selected.reply;
          if(selected.source==="model"){
            originalModelReply=aiReply;languageCheckedModelReply=aiReply;replyOverrideAudit.acceptGeneratedText(aiReply);
            replyOverrideAudit.note("model_language_preference");
          }
        }
        console.info("[Reply language] preference acknowledged without AI handoff contact=" + contact.id);
      } else {
        const modelReplyHistory = verifiedFirstReadableAd
          ? replyHistory.slice(-1) : replyHistory;
        if(naturalReplyAuthority){
          const confirmed=Boolean(bookingContext?.appointmentAt&&bookingContext.status==="set"&&
            !acceptedStaffOffer&&!/(?:改期|改时间|改時間|重新预约|重新預約|reschedul|move my appointment|change my appointment)/iu.test(text));
          appointmentTurnContext=buildAppointmentTurnContext({history,inboundId:savedInbound.id,customerText:text,
            hours:clinicConfig.hours,receivedAt:savedInbound.created_at||new Date(),now:new Date(),
            staffReminderAcceptance,verifiedExistingBooking:confirmed});
        }
        const replyOptions = {
          bookingContext,
          appointmentTurnFacts:appointmentTurnFacts(appointmentTurnContext),
          ...(priorClinicalContext.length ? {priorClinicalContext} : {}),
          contactId: contact.id,
          pricingIntentMode: aiPricingMode,
          isFirstMessage,
          generateFirstIntro,
          channel,
          metaAdContext,
          replyLanguage: mediaLanguage,
          // Let the existing model call interpret ambiguous language mentions
          // only in continuing chats, where no first-intro locale is at stake.
          languageRequestCandidate: !isFirstMessage && !explicitReplyLanguage
            ? languageRequestCandidate(text) : null,
          rm68CampaignDay: clinicConfig.businessType === "tcm_clinic" &&
            /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName || clinicConfig.clinicName || "")) &&
            hasCampaignConversation(commercialHistory) && stillDiscussingCampaign(commercialHistory,text) &&
            !campaignHasVerifiedNewService({history:commercialHistory,customerText:text,services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,resolveService:safeServiceFromCustomer}) ? campaignDay() : null,
        };
        let rawAiReply;
        try {
          rawAiReply = await modelGetReply(modelReplyHistory, replyOptions);
        } catch (generationError) {
          // Recover once before any send reservation, using the original
          // history and the existing per-turn model call limit. Never replay
          // a send or retry a clinical/staff escalation as an ordinary turn.
          if(!naturalReplyAuthority||!ai.isRecoverableAiReplyFailure(generationError)||
            keywordReason||urgentSafety||marketingStopQuestion||hasClinicalMediaRisk(text)||
            isActiveSafetyConcern(text)||isExplicitStaffRequest(text)||
            (canSendAutomatedReply&&!canSendAutomatedReply()))throw generationError;
          const owner=await getAiOwnedContact(contact,{channel,from,reason:"initial generation recovery",inboundMessageId:savedInbound.id});
          if(!owner||(canSendAutomatedReply&&!canSendAutomatedReply()))return {wasFirstMessage,keywordReason};
          replyOverrideAudit.note("initial_model_generation_recovery");
          rawAiReply=await modelGetReply(modelReplyHistory,replyOptions);
        }
        let parsedReply = parseAiReplyResult(rawAiReply);
        // One bounded regeneration of an unusable normal draft. Keep the
        // same trusted history and full downstream validation; never retry
        // an explicit clinical/staff/booking outcome as a normal reply.
        if(naturalReplyAuthority && parsedReply.outcome==="normal" &&
          !keywordReason&&!urgentSafety&&!marketingStopQuestion&&!hasClinicalMediaRisk(text)&&
          !isActiveSafetyConcern(text)&&!isExplicitStaffRequest(text)&&
          isIncompleteAnswer(parsedReply.text,text)&&(!canSendAutomatedReply||canSendAutomatedReply())){
          try{
            const retry=parseAiReplyResult(await modelGetReply(modelReplyHistory,{...replyOptions,incompleteAnswerRecovery:true}));
            if(retry.structured===true&&!isIncompleteAnswer(retry.text,text)){
              parsedReply=retry;
              replyOverrideAudit.note("incompleteModelAnswerRegenerated");
            }
          }catch(error){console.warn("[AI reply] incomplete-answer retry failed",error?.code||"unknown");}
        }
        // Correct objective scheduling conflicts once, before accepting any
        // model intent or executing downstream pricing/booking decisions.
        if(naturalReplyAuthority&&appointmentTurnContext&&
          ["normal","booking_ready"].includes(parsedReply.outcome)&&
          !keywordReason&&!urgentSafety&&!marketingStopQuestion&&!hasClinicalMediaRisk(text)&&
          !isActiveSafetyConcern(text)&&!isExplicitStaffRequest(text)){
          const conflict=naturalAppointmentReplyConflict(parsedReply.text,appointmentTurnContext,parsedReply.details||{});
          if(conflict&&(!canSendAutomatedReply||canSendAutomatedReply())){
            try{
              const retry=parseAiReplyResult(await modelGetReply(modelReplyHistory,{
                ...replyOptions,appointmentReplyCorrection:true,generateFirstIntro:false
              }));
              if(retry.structured===true&&retry.text&&
                !naturalAppointmentReplyConflict(retry.text,appointmentTurnContext,retry.details||{})){
                parsedReply=retry;
                replyOverrideAudit.note("appointment_model_regenerated_"+conflict);
              }
            }catch(error){console.warn("[Appointment reply] regeneration failed",error?.code||"unknown");}
          }
        }
        const modelLanguage = verifiedModelLanguageRequest(text,replyOptions.languageRequestCandidate,parsedReply.details);
        if (modelLanguage) {
          mediaLanguage=modelLanguage;
          replyOptions.replyLanguage=modelLanguage;
          try {
            await contactsRepo.saveReplyLanguagePreference(contact.id,savedInbound.id,modelLanguage);
          } catch (error) {
            console.warn("[Reply language] model preference persistence unavailable contact="+contact.id,error?.code||"unknown");
          }
        }
        // Correction retries must follow the resolved language, not re-decide it.
        replyOptions.languageRequestCandidate=null;
        originalModelReply = parsedReply.text; // Before language, pricing, location or other rewrites.
        const salesState = salesFollowUpIntent({config:clinicConfig,parsed:parsedReply,customerText:text,keywordReason,urgentSafety,marketingStopQuestion});
        if(salesState){
          try{
            await persistSalesFollowUpIntent({contactId:contact.id,inboundId:savedInbound.id,customerText:text,intent:salesState});
          }catch(error){console.warn("[Sales follow-up] unable to record current customer preference contact="+contact.id,error?.code||"unknown");}
        }
        if(canHonorNoReply({config:clinicConfig,parsed:parsedReply,customerText:text,
          history:commercialHistory,contact,isFirstMessage,keywordReason,marketingStopQuestion,
          bookingContext,recoveryPromptProof,urgentSafety})){
          replyOverrideAudit.note("model_no_reply");
          replyOverrideAudit.flush({contactId:contact.id,inboundId:savedInbound.id,
            original:originalModelReply,outcome:"no_reply"});
          return { wasFirstMessage, keywordReason };
        }
        // A rejected no_reply decision uses the model's normal fallback and
        // flows through the same safety, review and authorization checks.
        if(parsedReply.outcome==="no_reply")parsedReply.outcome="normal";
        // Preserve the latest 131060 first-ad history boundary and all
        // downstream booking, clinical, pricing and takeover safeguards.
        const languageCheckedReply = await correctReplyLanguage(
          parsedReply, modelReplyHistory, {...replyOptions,preserveNaturalReply:naturalReplyAuthority}, {
            getReply: modelGetReply,
            parseReply: parseAiReplyResult,
            onCorrectionError: (error) => console.warn(
              "[Reply language] correction rejected contact=" + contact.id +
              " code=" + String(error?.code || "unknown")
            ),
          }
        );
        languageCheckedModelReply = languageCheckedReply.languageCorrectionFailed ? null : languageCheckedReply.text;
        if(naturalReplyAuthority && !languageCheckedReply.languageCorrectionFailed){
          reviewCorrectionInput={history:modelReplyHistory,options:{...replyOptions,replyLanguage:mediaLanguage,languageRequestCandidate:null,generateFirstIntro:false,isFirstMessage:false}};
        }
        acceptedSalesDecision={...languageCheckedReply,priorNonCustomer};
        optionalClosedTurn=!languageCheckedReply.languageCorrectionFailed&&canHonorNoReply({
          config:clinicConfig,parsed:languageCheckedReply,customerText:text,history:commercialHistory,
          contact,isFirstMessage,keywordReason,marketingStopQuestion,bookingContext,recoveryPromptProof,urgentSafety,
          afterWordingFailure:true});
        if(languageCheckedReply.structured===true&&!languageCheckedReply.languageCorrectionFailed&&
          ["normal","booking_ready"].includes(languageCheckedReply.outcome))
          replyOverrideAudit.acceptGeneratedText(languageCheckedModelReply);
        // Use the existing model call to understand natural appointment
        // agreement. Only verified staff source messages can authorize a
        // hold; the model itself cannot mark a booking as confirmed.
        if(appointmentRecognitionEnabled(clinicConfig)&&!staffReminderAcceptance&&!keywordReason&&!urgentSafety&&!marketingStopQuestion&&
          !isActiveSafetyConcern(text)&&!hasClinicalMediaRisk(text)&&!isExplicitStaffRequest(text)){
          const appointmentEvidence=resolveModelAppointmentEvidence({
            config:clinicConfig,history,parsed:languageCheckedReply,customerText:text,
            inboundId:savedInbound.id,bookingContext:verifiedBookingForHours,
          });
          if(appointmentEvidence){
            try{
              if(appointmentEvidence.kind==="accepted"&&!acceptedStaffOffer){
                acceptedStaffOffer=await recordStaffAppointmentAcceptance(contact.id,savedInbound.id,text,
                  {modelStaffEvidence:appointmentEvidence});
                if(acceptedStaffOffer&&verifiedBookingForHours)
                  verifiedBookingForHours.acceptedStaffOffer=acceptedStaffOffer.agreedTimeText;
              }else if(appointmentEvidence.kind==="confirmed"){
                await recordModelConfirmationHold(contact.id,savedInbound.id,appointmentEvidence);
              }
            }catch(error){
              console.warn("[AI appointment evidence] Unable to persist verified hold contact="+contact.id,error?.message);
            }
          }
        }
        replyOverrideAudit.change("correctReplyLanguage",originalModelReply,languageCheckedReply.text);
        languageReviewRequired = naturalReplyAuthority &&
          languageCheckedReply.languageCorrectionFailed === true &&
          languageCheckedReply.reviewRequired === true &&
          languageCheckedReply.reviewType === "information";
        // Only the accepted response may provide intent. A language
        // fallback explicitly clears pricing authority, not just its text.
        modelLocationOnly = !languageCheckedReply.languageCorrectionFailed &&
          languageCheckedReply.structured === true && languageCheckedReply.outcome === "normal" &&
          languageCheckedReply.details?.businessLocationOnly === true &&
          !languageCheckedReply.serviceQuery && !languageCheckedReply.priceQuery && !languageCheckedReply.packageQuery &&
          languageCheckedReply.details?.appointmentScheduling !== true;
        modelPricingStage = languageCheckedReply.languageCorrectionFailed
          ? null : languageCheckedReply.pricingStage || null;
        modelPricingIntent = languageCheckedReply.languageCorrectionFailed
          ? null : {
            structured:languageCheckedReply.structured, outcome:languageCheckedReply.outcome,
            reviewType:languageCheckedReply.reviewType,
            priceQuery:languageCheckedReply.priceQuery, packageQuery:languageCheckedReply.packageQuery,
            serviceQuery:languageCheckedReply.serviceQuery,
            treatment:languageCheckedReply.details?.treatment || null,
            pricingStage:modelPricingStage, promotionOption:languageCheckedReply.promotionOption || null,
          };
        ({
          text: aiReply,
          flagged,
          reviewRequired,
          reviewType,
          bookingReady,
          serviceQuery,
          serviceQuerySource,
          priceQuery,
          packageQuery,
          details,
        } = languageCheckedReply);
      }

      // The RM68 thread itself can establish breast-health context even when
      // the customer's next answer is only "硬块就不懂", pain or fever.
      // Keep the clinical decision independent of model intent.
      rm68ClinicalConcern=isRm68ClinicalConcern(text) &&
        (isExplicitRm68Interest(text) ||
         (hasCampaignConversation(history)&&stillDiscussingCampaign(history)));
      // A model may mistakenly mark a combined RM68 price/clinical enquiry
      // informational. A breast lump, nodule or tumor requires staff review.
      if (clinicConfig.businessType === "tcm_clinic" &&
          /^neutro\s+sense\b/iu.test(
            String(clinicConfig.businessName || clinicConfig.clinicName || "")) &&
          (isBreastLumpConcern(text) || rm68ClinicalConcern) &&
          !keywordReason && !urgentSafety &&
          !isActiveSafetyConcern(text) && !isExplicitStaffRequest(text) &&
          (!flagged || reviewRequired)) {
        flagged = true;
        reviewRequired = true;
        reviewType = "clinical";
        bookingReady = false;
        priceQuery = false;
        packageQuery = false;
        serviceQuery = false;
        serviceQuerySource = null;
        details = null;
        clinicalAcknowledgement = null;
      }

      // Urinary leakage is a consultation concern, not automatic clearance
      // or a reason to replace the model's wording. A safe general discussion
      // is text-only; genuine clinical uncertainty still needs review.
      if (clinicConfig.businessType === "tcm_clinic" &&
          isUrinaryLeakageConcern(text) && !keywordReason && !urgentSafety &&
          !isActiveSafetyConcern(text) && !isExplicitStaffRequest(text) &&
          (!flagged || reviewRequired)) {
        const ordinaryDiscussion = naturalReplyAuthority && !flagged && !reviewRequired &&
          modelPricingIntent?.structured === true && modelPricingIntent.outcome === "normal" &&
          !bookingReady && !priceQuery && !packageQuery &&
          !details?.appointmentScheduling && !details?.appointmentProposal && !details?.appointmentPreference &&
          canDiscussUrinaryCare({customerText:text,reply:aiReply,language:mediaLanguage});
        if (!ordinaryDiscussion) {
          flagged = true;
          reviewRequired = true;
          reviewType = "clinical";
          bookingReady = false;
          priceQuery = false;
          packageQuery = false;
          clinicalAcknowledgement = null;
        } else {
          // A general symptom discussion never authorises media or actions.
          reviewContinuationTextOnly = true;
        }
        serviceQuery = false;
        serviceQuerySource = null;
        details = null;
      }

      // A model can miss a clear complaint, refund or legal escalation.
      // These need staff ownership, unlike a single unknown FAQ.
      if (keywordReason && (!flagged || reviewRequired)) {
        flagged = true;
        reviewRequired = false;
        reviewType = null;
        bookingReady = false;
        replyOverrideAudit.note("keywordStaffHandoff");
        aiReply = fallbackHandoffReply(text, clinicConfig.escalation.handoffMessage, { language: mediaLanguage });
      }
      // Resolve exact TCM treatment names using verified current config, the
      // recent conversation, and durable unresolved clinical reviews. Do not
      // downgrade clinical concerns simply because the latest message names a
      // service. A narrowly safe acknowledgment can accompany a staff review,
      // but never enables promotional images, follow-ups or booking actions.
      if (!keywordReason && !bookingReady && (!flagged || reviewRequired) &&
          clinicConfig.businessType === "tcm_clinic" &&
          (bareServiceName(text, clinicConfig.services, clinicConfig.serviceAliases) ||
           isStandaloneSpinalConcern(text))) {
        const verifiedEvidence = await readRoutineReviewEvidence();
        if (verifiedEvidence) {
          const plan = planTcmReviewReply({
            businessType: clinicConfig.businessType,
            customerText: text,
            language: mediaLanguage,
            services: clinicConfig.services,
            serviceAliases: clinicConfig.serviceAliases,
            conversationHistory: history,
            ...verifiedEvidence,
          });
          if (plan?.preserveReview) {
            flagged = true;
            reviewRequired = true;
            reviewType = "clinical";
            clinicalAcknowledgement = plan.reply;
            bookingReady = false;
            serviceQuery = false;
            serviceQuerySource = null;
            priceQuery = false;
            packageQuery = false;
            details = null;
          } else if (plan?.reply && reviewRequired) {
            // Isolated, unpriced service name with no unresolved clinical issue.
            replyOverrideAudit.change("planTcmReviewReply",aiReply,plan.reply);
            aiReply = plan.reply;
            flagged = false;
            reviewRequired = false;
            reviewType = null;
            bookingReady = false;
            serviceQuery = false;
            serviceQuerySource = null;
            priceQuery = false;
            packageQuery = false;
            details = null;
          }
          // An unflagged ordinary treatment reply is model-owned. Missing
          // optional treatment metadata can restrict media authorization but
          // must not replace useful conversational text. Clinical/review
          // recovery above remains authoritative.
        } else {
          // A failed clinical-review lookup must not permit recovery.
          flagged = true;
          reviewRequired = true;
          reviewType = "clinical";
          bookingReady = false;
        }
      }

      // The clinic has already verified this administrative fee: the
      // introductory posture assessment + experience is free. Do not escalate
      // a model's stale "centre needs to confirm" answer to staff. Preserve
      // all clinical/safety and explicit human-request handoffs.
      const verifiedFreeIntroFee = isComplimentaryAssessmentFeeQuestion(
        text,
        clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled === true,
        commercialHistory
      ) && !urgentSafety && !isActiveSafetyConcern(text) &&
        !isExplicitStaffRequest(text) && !hasClinicalMediaRisk(text);
      // A fee enquiry does not itself authorize a booking or paid promotion.
      // Retain the previous booking-state boundary when formatting is deferred.
      if (naturalReplyAuthority && verifiedFreeIntroFee && !flagged) {
        bookingReady = false;
        if (details) details={...details,appointmentPreference:null,appointmentProposal:null,appointmentScheduling:false};
        priceQuery=false;
        packageQuery=false;
      }
      // In natural-authority mode the final verified-price formatter owns
      // routine fee answers. Recover an INFORMATION review only after checking
      // that no independent clinical review is pending.
      if (verifiedFreeIntroFee &&
          (!flagged || (reviewRequired && reviewType === "information")) &&
          (!naturalReplyAuthority || ((flagged || isUnanswerableCustomerReply(aiReply, text)) &&
            (await readRoutineReviewEvidence())?.pendingClinicalReview === false))) {
        aiReply = replyOverrideAudit.change("complimentaryAssessmentFeeReply",aiReply,complimentaryAssessmentFeeReply(mediaLanguage));
        flagged = false;
        reviewRequired = false;
        reviewType = null;
        bookingReady = false;
      }
      // Do not permit a model to smuggle an inability-to-answer apology
      // through a nominally normal outcome.
      if (!flagged && isUnanswerableCustomerReply(aiReply, text)) {
        flagged = true;
        reviewRequired = true;
        reviewType = "information";
        bookingReady = false;
      }
    }

    // A plain greeting is not a clinical review. Check durable clinical
    // evidence before repairing a model misclassification; never clear an
    // actual ongoing clinical concern or a real human takeover.
    if (flagged && reviewRequired && !keywordReason && !urgentSafety &&
        !isActiveSafetyConcern(text) && !bookingReady &&
        !isExplicitStaffRequest(text) && !marketingStopQuestion &&
        clinicConfig.businessType === "tcm_clinic" &&
        /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName || clinicConfig.clinicName || "")) &&
        isSimpleGreeting(text)) {
      const greetingEvidence = await readRoutineReviewEvidence();
      if (greetingEvidence?.pendingClinicalReview === false) {
        flagged = false;
        reviewRequired = false;
        reviewType = null;
        bookingReady = false;
        clinicalAcknowledgement = null;
        const greetingFallback=safeGreetingReply(mediaLanguage);
        const greeting=resolveAiReplyAuthorityMode(clinicConfig)!=="legacy" ? await personalizeNeutralReply({
          config:clinicConfig,kind:"greeting",history:replyHistory,customerText:text,
          language:mediaLanguage,channel,contactId:contact.id,fallback:greetingFallback,
          getReply:modelGetReply,parseReply:parseAiReplyResult,priorClinicalContext,
        }) : {reply:greetingFallback,source:"fallback"};
        aiReply = replyOverrideAudit.change("safeGreetingReply",aiReply,greeting.reply);
        if(greeting.source==="model"){
          languageCheckedModelReply=aiReply;replyOverrideAudit.acceptGeneratedText(aiReply);
          replyOverrideAudit.note("model_greeting_recovery");
        }
        serviceQuery = false;
        priceQuery = false;
        packageQuery = false;
        details = null;
        console.info("[Greeting review recovery] contact=" + contact.id + " inbound=" + savedInbound.id);
      }
    }

    // A verified, straightforward question about the 9D device brand/model
    // needs a useful acknowledgement and staff verification, not a silent
    // clinical review. Preserve safety flags, human handoffs, and staff turns.
    if (!keywordReason && !urgentSafety && !isActiveSafetyConcern(text) &&
        !hasClinicalMediaRisk(text) && !isExplicitStaffRequest(text) &&
        !marketingStopQuestion && !bookingReady && (!flagged || reviewRequired) &&
        clinicConfig.businessType === "tcm_clinic" &&
        /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName || clinicConfig.clinicName || ""))) {
      const deviceReview = resolveNeutroFacialDeviceReview({
        customerText: text, conversationHistory: commercialHistory,
        services: clinicConfig.services, language: mediaLanguage,
      });
      const deviceEvidence = deviceReview
        ? await readRoutineReviewEvidence() : null;
      if (deviceReview && deviceEvidence?.pendingClinicalReview === false) {
        flagged = true;
        reviewRequired = true;
        reviewType = deviceReview.reviewType;
        clinicalAcknowledgement = deviceReview.reply;
        replyOverrideAudit.change("resolveNeutroFacialDeviceReview",aiReply,deviceReview.reply);
        aiReply = deviceReview.reply;
        bookingReady = false;
        serviceQuery = false;
        priceQuery = false;
        packageQuery = false;
        details = null;
        console.info("[Device information review] contact=" + contact.id +
          " inbound=" + savedInbound.id + " reason=" + deviceReview.reason);
      }
    }

    // A bare visit-planning question after Chinese New Year is not a
    // diagnosis, suitability check or confirmed booking. If the model
    // incorrectly chooses a staff review, answer cautiously and normally.
    if(flagged&&reviewRequired&&!keywordReason&&!urgentSafety&&
       !bookingReady&&isSimpleVisitTimingQuestion(text)&&
       (!naturalReplyAuthority || (!isActiveSafetyConcern(text) &&
         !hasClinicalMediaRisk(text) && !isExplicitStaffRequest(text) &&
         !marketingStopQuestion && !isDefiniteAppointmentCancellation(text) &&
         (await readRoutineReviewEvidence())?.pendingClinicalReview === false))){
      aiReply = replyOverrideAudit.change("safeVisitTimingReply",aiReply,selectVerifiedRoutineReply({
        config:clinicConfig,answer:{kind:"verified_visit_timing",reply:safeVisitTimingReply(mediaLanguage)},
        draft:languageCheckedModelReply,language:mediaLanguage,
      }));
      flagged=false;reviewRequired=false;reviewType=null;
      clinicalAcknowledgement=null;
      serviceQuery=false;priceQuery=false;packageQuery=false;
      details=null;
    }

    // A requested cancellation does not change a confirmed CRM booking by
    // itself. Never let a model promise an unperformed cancellation or
    // quietly close the contact. Put the request in the staff Inbox and
    // send only a non-committal acknowledgement through the normal guarded
    // outbound path. Booking state changes remain staff/provider verified.
    if(!keywordReason&&!urgentSafety&&!isActiveSafetyConcern(text)&&
       !hasClinicalMediaRisk(text)&&isDefiniteAppointmentCancellation(text)){
      flagged=true;reviewRequired=true;reviewType="information";
      bookingReady=false;serviceQuery=false;priceQuery=false;packageQuery=false;
      details=null;
      aiReply = replyOverrideAudit.change("cancellationReviewAcknowledgement",aiReply,selectVerifiedRoutineReply({
        config:clinicConfig,answer:{kind:"verified_cancellation_pending",reply:cancellationReviewAcknowledgement(mediaLanguage)},
        draft:languageCheckedModelReply,language:mediaLanguage,
      }));
      clinicalAcknowledgement=aiReply;
    }

    // Full multi-turn information-review recovery remains Enabled-only.
    // In Shadow, only a separate independently verified early-treatment or
    // current-Meta-ad pricing exception may use the legacy reply path.

    const aiPricingEnabled = aiPricingMode === "enabled";
    // Normalize a model-only clinical label BEFORE price selection. A late
    // review category correction cannot recover a quote that was never given
    // permission to enter the pricing pipeline. Only bounded administrative
    // questions with confirmed absence of an earlier clinical review qualify.
    const businessPriceReviewFacts=require("./utils/verifiedPricingBusinessFacts");
    if(aiPricingEnabled&&flagged&&reviewRequired&&reviewType==="clinical"&&
        modelPricingIntent?.structured===true&&modelPricingIntent.outcome==="review_required"&&
        modelPricingIntent.reviewType==="clinical"&&!languageReviewRequired&&
        !acceptedStaffOffer&&!contact.needs_attention&&contact.mode==="ai"&&
        !keywordReason&&!urgentSafety&&!marketingStopQuestion&&!bookingReady&&
        !isActiveSafetyConcern(text)&&!isExplicitStaffRequest(text)&&!hasClinicalMediaRisk(text)&&
        !rm68ClinicalConcern&&!needsUnverifiedPulseDepthReview(clinicConfig,text)&&
        clinicConfig.businessType==="tcm_clinic"&&
        /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName||clinicConfig.clinicName||""))&&
        (businessPriceReviewFacts.splitPriceBusinessQuestion(text)||businessPriceReviewFacts.splitUnverifiedOfferLocationQuestion(text)||businessPriceReviewFacts.standaloneBusinessHoursQuestion(text))&&
        categorizeAiReview(text,reviewType)==="information"&&
        (!canSendAutomatedReply||canSendAutomatedReply())&&
        (await readRoutineReviewEvidence())?.pendingClinicalReview===false){
      // A model may have supplied an acknowledgement along with its mistaken
      // label. Discard it only for a fully verified mixed price/business
      // question, never for a clinical or unverified administrative response.
      const mixed=businessPriceReviewFacts.splitPriceBusinessQuestion(text);
      const proof=clinicalAcknowledgement&&mixed&&!commercialHistory.some(turn=>turn.role==="user"&&
        hasClinicalMediaRisk(require("./utils/priceFollowUpContext").pricingMessageText(turn)))
        ? resolveDeliveredResultPrice({customerText:text,conversationHistory:commercialHistory,
            services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,promotions:clinicConfig.promotions,
            resultMedia:clinicConfig.resultMedia,
            complimentaryAssessmentExperienceEnabled:clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled===true}):null;
      if(!clinicalAcknowledgement||proof&&resolveApprovedPricingAssessment({mode:"enabled",aiDecision:proof,
        customerText:text,conversationHistory:commercialHistory,services:clinicConfig.services,
        serviceAliases:clinicConfig.serviceAliases,promotions:clinicConfig.promotions,resultMedia:clinicConfig.resultMedia,
        complimentaryAssessmentExperienceEnabled:clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled===true}).decision&&
        !hasConflictingStaffPrice({treatment:proof.treatment,conversationHistory:commercialHistory,
          services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,promotions:clinicConfig.promotions})){
        clinicalAcknowledgement=null;
        reviewType="information";
        modelPricingIntent={...modelPricingIntent,reviewType:"information"};
        replyOverrideAudit.note("verified_administrative_review_reclassified");
      }
    }

    // This explicit clinic opt-in lets a verified current Meta creative
    // anchor an asked-for treatment price. It never inherits unrelated ads,
    // staff/CRM guesses or clinical suitability claims.
    const allowVerifiedAdPricing = clinicConfig.businessType === "tcm_clinic" &&
      /^neutro\s+sense\b/iu.test(String(
        clinicConfig.businessName || clinicConfig.clinicName || ""
      )) && clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true;
    // One bounded pricing evidence read. The 30-day promotion window is
    // separate from ordinary 7-day recovery; the AI prompt stays at 20 turns.
    const currentPromotionEnquiry=aiPricingEnabled && clinicConfig.aiPricingOfferEnquiriesEnabled===true &&
      (!flagged||(reviewRequired&&reviewType==="information"&&!languageReviewRequired&&!clinicalAcknowledgement))&&
      !keywordReason&&!urgentSafety&&!marketingStopQuestion&&!hasClinicalMediaRisk(text)&&
      !isActiveSafetyConcern(text)&&!isExplicitStaffRequest(text)&&
      (isGenericCurrentCommercialQuestion(text)||isUnansweredOfferCallback(text));
    let returningPricingHistory = null;
    let returningCurrentOfferHistory = null;
    if (["shadow","enabled"].includes(aiPricingMode) &&
        clinicConfig.businessType === "tcm_clinic" &&
        /^neutro\s+sense\b/iu.test(String(
          clinicConfig.businessName || clinicConfig.clinicName || ""
        )) && (hasExplicitPriceRequest(text)||currentPromotionEnquiry) &&
        typeof conversationStore.getPricingHistoryForContact === "function") {
      try {
        const histories = await conversationStore.getPricingHistoryForContact(
          contact.id, { throughMessageId: savedInbound.id, ...(currentPromotionEnquiry
            ? {currentPromotionEnquiry:true,includeOrdinaryHistory:true} : {}) }
        );
        const scopePricingHistory = history => {
          if (!Array.isArray(history)) return null;
          if (secondaryAiConversation) {
            const scoped = scopeRecoveryCommercialHistory(history);
            return recoveryTopicReset && scoped === history ? null : scoped;
          }
          return recoveryTopicReset ? null : history;
        };
        returningPricingHistory = scopePricingHistory(currentPromotionEnquiry
          ? (hasExplicitPriceRequest(text) ? histories?.ordinaryHistory : null) : histories);
        returningCurrentOfferHistory = currentPromotionEnquiry
          ? scopePricingHistory(histories?.currentPromotionHistory) : null;
      } catch (err) {
        console.warn("[Pricing] Returning-price evidence lookup unavailable:", err?.message);
      }
    }
    let shadowPriceException = ["shadow","enabled"].includes(aiPricingMode) &&
      clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true &&
      !keywordReason && !urgentSafety && !isActiveSafetyConcern(text) &&
      !isExplicitStaffRequest(text) && !marketingStopQuestion
      ? resolveShadowPriceException({
          customerText: text, conversationHistory: commercialHistory, metaAdContext,
          returningPricingHistory,
          services: clinicConfig.services, serviceAliases: clinicConfig.serviceAliases,
          promotions: clinicConfig.promotions,
          allowOfferEnquiries: clinicConfig.aiPricingOfferEnquiriesEnabled === true,
          // The AI may recognise natural promotion questions. Its classification
          // is only a hint; customer request, treatment and price are still
          // independently verified before text or artwork is authorised.
          modelOfferQuery: packageQuery === true,
          allowStaffResultPriceContext: allowVerifiedAdPricing,
          allowVerifiedAdPricing,
          // Only Neutro's Shadow client can carry a customer-confirmed
          // first-trial price across its own scheduled follow-ups.
          allowReturningTrialPrice: clinicConfig.businessType === "tcm_clinic" &&
            /^neutro\s+sense\b/iu.test(String(
              clinicConfig.businessName || clinicConfig.clinicName || ""
            )),
          complimentaryAssessmentExperienceEnabled:
            clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled === true,
        }) : null;
    // A pending clinical review is not a new price decision. If this
    // exact customer turn independently proves pricing, use the existing
    // approval/quote/media pipeline. Never create monetary text here.
    if(naturalReplyAuthority && aiPricingEnabled && flagged && reviewRequired &&
        !clinicalAcknowledgement && !keywordReason && !urgentSafety &&
        !marketingStopQuestion && !isFirstMessage && !acceptedStaffOffer &&
        !fixedAdFirstReply && !languageReviewRequired && !rm68ClinicalConcern &&
        !needsUnverifiedPulseDepthReview(clinicConfig,text) &&
        (!canSendAutomatedReply||canSendAutomatedReply())){
      const kind=routineReviewTurnKind({customerText:text,history:commercialHistory});
      if(["price","price_confirmation"].includes(kind) &&
          (kind!=="price"||independentRoutinePriceQuestion({customerText:text,history:commercialHistory,
            now:Date.parse(savedInbound.created_at)||Date.now()})) &&
          (await readRoutineReviewEvidence())?.pendingClinicalReview===true){
        const candidate=routinePricingCandidate({kind,config:clinicConfig,customerText:text,history:commercialHistory});
        const proof=candidate && resolveApprovedPricingAssessment({mode:"enabled",aiDecision:candidate,
          customerText:text,conversationHistory:commercialHistory,services:clinicConfig.services,
          serviceAliases:clinicConfig.serviceAliases,promotions:clinicConfig.promotions,resultMedia:clinicConfig.resultMedia,
          complimentaryAssessmentExperienceEnabled:clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled===true});
        if(proof?.decision && approvedPackagePricesCurrent(proof.decision,clinicConfig.promotions) &&
            !unresolvedIntroAssessmentPriceReference({customerText:text,conversationHistory:commercialHistory,
              services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,
              enabled:clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled===true}) &&
            !hasConflictingStaffPrice({treatment:proof.decision.treatment,conversationHistory:commercialHistory,
              services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,promotions:clinicConfig.promotions})){
          shadowPriceException=Object.freeze({...proof.decision,pendingClinicalContinuation:true});
          flagged=false;reviewRequired=false;reviewType=null;bookingReady=false;
          priceQuery=true;packageQuery=false;serviceQuery=false;serviceQuerySource=null;
          acceptedSalesDecision=null;modelPricingIntent=null;modelPricingStage=null;
          details={treatment:proof.decision.treatment};
          // The rejected medical draft cannot become the outgoing price.
          aiReply=proof.decision.treatment;
          replyOverrideAudit.note("verified_pending_clinical_price_recovery");
        }
      }
    }
    // Recover an unambiguous, customer-authored price question early enough
    // for the EXISTING verified pricing decision and media selector to run.
    // Do not derive treatment from Meta, AI guesses or CRM labels. A verified
    // RM68 campaign keeps its dedicated campaign path instead.
    if (flagged && reviewRequired && !keywordReason && !urgentSafety &&
        !bookingReady && !isActiveSafetyConcern(text) &&
        !hasClinicalMediaRisk(text) && !isExplicitStaffRequest(text) &&
        !marketingStopQuestion && !isDefiniteAppointmentCancellation(text) &&
        (aiPricingEnabled || aiPricingMode === "shadow") &&
        clinicConfig.businessType === "tcm_clinic" &&
        /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName || clinicConfig.clinicName || "")) &&
        isStandaloneNeutroPriceQuestion(text) && hasExplicitPriceRequest(text) &&
        categorizeAiReview(text, reviewType) === "information" &&
        !campaignContextReply({ history:commercialHistory, customerText: text })) {
      const selectedFromPricingContext = resolveVerifiedPriceFollowUpService({
        customerText: text, conversationHistory: commercialHistory,
        services: clinicConfig.services, serviceAliases: clinicConfig.serviceAliases,
        promotions: clinicConfig.promotions,
        allowContinuedPriceContext: aiPricingEnabled,
      });
      const continuity = selectedFromPricingContext ? null
        : planNeutroReviewContinuation({
            customerText: text, conversationHistory: commercialHistory,
            language: mediaLanguage, services: clinicConfig.services,
            serviceAliases: clinicConfig.serviceAliases,
            promotions: clinicConfig.promotions,
          });
      const chosen = selectedFromPricingContext ||
        (continuity?.kind === "verified_price"
          ? (clinicConfig.services || []).find(item =>
              item.name === continuity.treatment) : null);
      const prices = chosen?.name
        ? verifiedPricesForService(chosen.name, clinicConfig.promotions, text, commercialHistory)
        : null;
      if (prices?.length && prices.every(item =>
          /^RM[1-9]\d{1,4}$/u.test(String(item.price || "")))) {
        const evidence = await contactsRepo.getTcmReviewEvidence(
          contact.id, savedInbound.id
        );
        if (evidence?.pendingClinicalReview === false) {
          flagged = false;
          reviewRequired = false;
          reviewType = null;
          bookingReady = false;
          priceQuery = true;
          packageQuery = false;
          details = { ...details, treatment: chosen.name };
          replyOverrideAudit.note("verifiedPriceReviewRecovery");
          aiReply = priceCheckingReply("treatment", mediaLanguage);
          console.info("[Pricing] Recovered verified Neutro price question " +
            "contact=" + contact.id + " inbound=" + savedInbound.id);
        }
      }
    }

    const verifiedQuotedPriceClarification = aiPricingEnabled &&
      flagged && reviewRequired && !keywordReason && !urgentSafety &&
      !bookingReady && !isActiveSafetyConcern(text) && !hasClinicalMediaRisk(text) &&
      !isExplicitStaffRequest(text) && !marketingStopQuestion &&
      commercialHistory.at(-1)?.verifiedQuotedMessage
      ? resolveClarifiedPriceService({customerText:text,conversationHistory:commercialHistory,
          services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases}) : null;
    // A quoted reply to a verified open monetary clarification is commercial
    // information, not clinical suitability. Existing durable review evidence
    // still decides whether recovery is permitted.
    if (verifiedQuotedPriceClarification && shadowPriceException?.treatment === verifiedQuotedPriceClarification)
      reviewType = "information";

    if (aiPricingEnabled &&
        flagged && reviewRequired && reviewType === "information" &&
        clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true &&
        !keywordReason && !urgentSafety && !isActiveSafetyConcern(text) &&
        !isExplicitStaffRequest(text) && !marketingStopQuestion) {
      const reviewEvidence = await contactsRepo.getTcmReviewEvidence(
        contact.id, savedInbound.id
      );
      const recovered = planInformationPriceRecovery({
        enabled: true, flagged, reviewRequired, reviewType,
        customerText: text, conversationHistory: commercialHistory,
        services: clinicConfig.services, serviceAliases: clinicConfig.serviceAliases,
        promotions: clinicConfig.promotions, resultMedia: clinicConfig.resultMedia,
        language: mediaLanguage, hasKeywordAlert: Boolean(keywordReason),
        urgentSafety, activeSafety: isActiveSafetyConcern(text),
        explicitStaffRequest: isExplicitStaffRequest(text),
        marketingStop: Boolean(marketingStopQuestion),
        pendingClinicalReview: reviewEvidence?.pendingClinicalReview,
        modelIntent: modelPricingIntent,
        allowOfferEnquiries: clinicConfig.aiPricingOfferEnquiriesEnabled === true,
        complimentaryAssessmentExperienceEnabled:
          clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled === true,
      });
      if (recovered) {
        replyOverrideAudit.change("planInformationPriceRecovery",aiReply,recovered.reply);
        aiReply = recovered.reply;
        // The same verified semantic intent proceeds through the normal
        // commercial boundary. It is not direct authorization to send.
        if (recovered.modelIntent) {
          modelPricingIntent = recovered.modelIntent;
          modelPricingStage = recovered.modelIntent.pricingStage || null;
        }
        flagged = false;
        reviewRequired = false;
        reviewType = null;
        bookingReady = false;
        priceQuery = recovered.modelIntent ? recovered.modelIntent.priceQuery === true : true;
        packageQuery = recovered.modelIntent?.packageQuery === true;
        details = { ...details, treatment: recovered.treatment };
        console.info(
          "[Pricing] Recovered verified informational review for " +
          "contact=" + contact.id + " inbound=" + savedInbound.id
        );
      }
    }

    // Recover narrowly verified Shadow price questions ONLY if the AI
    // classified them as informational review and Neon confirms that no
    // clinical review is pending. Clinical, safety and staff handoffs never
    // enter this path. No extension of general AI-led pricing is enabled.
    if (shadowPriceException && flagged && reviewRequired &&
        reviewType === "information") {
      const reviewEvidence = await contactsRepo.getTcmReviewEvidence(
        contact.id, savedInbound.id
      );
      if (reviewEvidence?.pendingClinicalReview === false) {
        flagged = false;
        reviewRequired = false;
        reviewType = null;
        bookingReady = false;
        priceQuery = true;
        packageQuery = false;
        details = { ...details, treatment: shadowPriceException.treatment };
        replyOverrideAudit.note("shadowPriceReviewRecovery");
        aiReply = priceCheckingReply("treatment", mediaLanguage);
        console.info("[Pricing] Recovered narrow Shadow price information review " +
          "contact=" + contact.id + " inbound=" + savedInbound.id);
      }
    }

    // A model can classify an objectively answerable TWO-treatment price
    // question as an INFORMATION review. Resolve the two independently
    // verified offers first; only a fresh Neon check confirming NO pending
    // clinical review may clear that specific information flag.
    // Keep clinical, staff, safety, consent and billing controls unchanged.
    const recoverableTwoPriceReview = flagged && reviewRequired &&
      reviewType === "information";
    let twoTreatmentQuote = ["shadow","enabled"].includes(aiPricingMode) &&
      clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true &&
      (!flagged || recoverableTwoPriceReview) &&
      !bookingReady && !keywordReason && !urgentSafety &&
      !isActiveSafetyConcern(text) && !isExplicitStaffRequest(text) &&
      !marketingStopQuestion
      ? (resolveTwoTreatmentPriceReply({
          customerText: text,
          session: recentVerifiedPricingSession(commercialHistory, text),
          services: clinicConfig.services,
          serviceAliases: clinicConfig.serviceAliases,
          promotions: clinicConfig.promotions,
          language: mediaLanguage,
        }) || (clinicConfig.businessType === "tcm_clinic" &&
          /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName || clinicConfig.clinicName || "")) &&
          // An independently approved customer-selected service takes the
          // normal single-price route, preserving its eligible pricing graphic.
          // This text-only recovery is for ambiguous multi-service discussions
          // and for single-service questions the usual authority rejected.
          !(shadowPriceException &&
            safeServiceFromCustomer(text, clinicConfig.services,
              clinicConfig.serviceAliases)?.name === shadowPriceException.treatment)
          ? resolveNeutroPostpartumBudgetQuote({
              customerText: text,
              session: recentVerifiedPricingSession(commercialHistory, text),
              services: clinicConfig.services,
              serviceAliases: clinicConfig.serviceAliases,
              promotions: clinicConfig.promotions,
              language: mediaLanguage,
            }) : null) || resolveFacialCategoryPriceReply({
          customerText: text,
          session: recentVerifiedPricingSession(commercialHistory, text),
          services: clinicConfig.services,
          serviceAliases: clinicConfig.serviceAliases,
          promotions: clinicConfig.promotions,
          language: mediaLanguage,
        }) || resolveVerifiedStaffFacialPriceReply({
          customerText: text,
          conversationHistory: commercialHistory,
          services: clinicConfig.services,
          serviceAliases: clinicConfig.serviceAliases,
          promotions: clinicConfig.promotions,
          language: mediaLanguage,
        })) : null;
    if (twoTreatmentQuote && recoverableTwoPriceReview) {
      const reviewEvidence = await contactsRepo.getTcmReviewEvidence(
        contact.id, savedInbound.id
      );
      if (canRecoverTwoPriceInformationReview({
        quote: twoTreatmentQuote, flagged, reviewRequired, reviewType,
        pendingClinicalReview: reviewEvidence?.pendingClinicalReview,
      })) {
        flagged = false;
        reviewRequired = false;
        reviewType = null;
        bookingReady = false;
        priceQuery = true;
        packageQuery = false;
        replyOverrideAudit.note("twoTreatmentReviewRecovery");
        aiReply = priceCheckingReply("two_treatments", mediaLanguage);
        console.info("[Pricing] Recovered verified two-price information review " +
          "contact=" + contact.id + " inbound=" + savedInbound.id);
      } else {
        twoTreatmentQuote = null;
      }
    }

    // A customer-confirmed ad treatment can scope "all of them" to the
    // packages of THAT treatment only when the previous user asked about
    // price and the bot just asked "which treatment's price?".
    // This is a narrow legacy price-correction as well as a new AI-pricing
    // decision; it never turns on general AI-Led Pricing in Shadow mode.
    const scopedReviewCandidate = flagged && reviewRequired &&
      reviewType === "information";
    let scopedPackagePrice = (!flagged || scopedReviewCandidate) &&
      !keywordReason && !urgentSafety && !isActiveSafetyConcern(text) &&
      !isExplicitStaffRequest(text) && !marketingStopQuestion
      ? resolveScopedPackagePriceContinuation({
          customerText: text, conversationHistory: commercialHistory, metaAdContext,
          services: clinicConfig.services, serviceAliases: clinicConfig.serviceAliases,
          promotions: clinicConfig.promotions,
        }) : null;
    // A customer who directly accepts the bot's ONE service-specific
    // package offer is authorizing that current offer, not all clinic prices.
    // This independently verifies the current thread before Shadow-mode
    // approval, without trusting the ad label or model's treatment guess.
    // It never replays an earlier inbound or bypasses clinical/staff gates.
    if (!scopedPackagePrice && (!flagged || scopedReviewCandidate) &&
        !keywordReason && !urgentSafety && !isActiveSafetyConcern(text) &&
        !isExplicitStaffRequest(text) && !marketingStopQuestion) {
      scopedPackagePrice = resolveCurrentThreadPackageRequest({
        customerText: text, conversationHistory: commercialHistory,
        services: clinicConfig.services, serviceAliases: clinicConfig.serviceAliases,
        promotions: clinicConfig.promotions,
      });
    }
    if (scopedPackagePrice && scopedReviewCandidate) {
      // A verified amount request is answerable without staffing a generic
      // INFORMATION review. Clinical/safety reviews never enter this branch.
      // The DB may have newer unresolved clinical evidence than the current
      // Gemini result; any unavailable evidence must fail closed.
      const reviewEvidence = await contactsRepo.getTcmReviewEvidence(
        contact.id, savedInbound.id
      );
      if (reviewEvidence?.pendingClinicalReview === false) {
        flagged = false;
        reviewRequired = false;
        reviewType = null;
        bookingReady = false;
        priceQuery = true;
        packageQuery = false;
        details = { ...details, treatment: scopedPackagePrice.treatment };
        // The price-only formatter replaces this safe placeholder with
        // currently configured and independently verified package amounts.
        replyOverrideAudit.note("scopedPackageReviewRecovery");
        aiReply = priceCheckingReply("two_packages", mediaLanguage);
        console.info("[Pricing] Resolved verified scoped-package information review " +
          "contact=" + contact.id + " inbound=" + savedInbound.id);
      } else {
        scopedPackagePrice = null;
      }
    }

    // Customer-selected treatment remains authoritative. In enabled mode,
    // an unambiguous current-lead Meta ad can anchor an early short pricing
    // enquiry, but cannot override a later customer treatment switch.
    // The model already returns priceQuery/packageQuery and treatment. Resolve
    // one verified decision for reply text and optional promotional media.
    const numberedPrices = numberedPricingSelection
      ? verifiedPricesForService(
          numberedPricingSelection.treatment, clinicConfig.promotions,
          text, commercialHistory, { clarifiedPriceService: numberedPricingSelection.treatment }
        ) : null;
    const numberedPricingDecision = numberedPrices?.length
      ? {
          type: "price", treatment: numberedPricingSelection.treatment,
          source: "numbered_price_menu",
          clarifiedPriceService: numberedPricingSelection.treatment,
          prices: numberedPrices, servicePrice: null,
        } : null;
    // Only on a real standalone price enquiry, reuse existing bounded pricing
    // history if the regular AI window no longer includes the original choice.
    // No extra model call, background scan or change to staff/clinical ownership.
    let engagedPriceHistory = commercialHistory;
    let engagedPriceCandidate = null;
    let engagedPriceContext = null;
    const engagedInformationReview = flagged && reviewRequired && reviewType==="information" &&
      modelPricingIntent?.structured===true && modelPricingIntent.outcome==="review_required" &&
      modelPricingIntent.reviewType==="information" && !languageReviewRequired && !clinicalAcknowledgement;
    const continuity=aiPricingEnabled && require("./utils/neutroPriceContinuity");
    const modelOnlyPriceHandoff=aiPricingEnabled&&flagged&&!reviewRequired&&!clinicalAcknowledgement&&!acceptedStaffOffer&&
      !languageReviewRequired&&!contact.needs_attention&&contact.mode==="ai"&&modelPricingIntent?.structured===true&&
      modelPricingIntent.outcome==="needs_human"&&continuity.barePriceQuestion(text)&&
      !continuity.clinicalPriceHistory(commercialHistory)&&
      commercialHistory.some(t=>t.pricingDeliveredAssessmentFollowUp===true);
    const engagedPriceEligible = aiPricingEnabled && clinicConfig.businessType === "tcm_clinic" &&
      /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName || clinicConfig.clinicName || "")) &&
      (!flagged || engagedInformationReview || modelOnlyPriceHandoff) && !bookingReady && !keywordReason && !urgentSafety && !marketingStopQuestion &&
      !isActiveSafetyConcern(text) && !isExplicitStaffRequest(text) && !hasClinicalMediaRisk(text) &&
      !fixedAdFirstReply && !numberedPricingSelection && !scopedPackagePrice &&
      // repeatVisitPriceReply is resolved later; only the current isolated
      // amount request and explicit model stage are evaluated here. The
      // final price/media boundary still excludes repeat-visit pricing.
      !twoTreatmentQuote && modelPricingStage !== "subsequent_session" &&
      modelPricingIntent?.promotionOption == null && (isolatedVerifiedAmountQuestion(text)||continuity.recoveryQuestion(text));
    if (engagedPriceEligible) {
      const recover = history => resolveEngagedSingleServicePrice({
        customerText:text,conversationHistory:history,services:clinicConfig.services,
        serviceAliases:clinicConfig.serviceAliases,promotions:clinicConfig.promotions,
        complimentaryAssessmentExperienceEnabled:clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled===true,
        onContext:context=>{engagedPriceContext=context;},
      });
      engagedPriceCandidate = recover(commercialHistory);
      if (!engagedPriceCandidate && commercialHistory.length>=18 && Array.isArray(returningPricingHistory)) {
        engagedPriceHistory=returningPricingHistory;
        engagedPriceCandidate=recover(engagedPriceHistory);
      }
    }
    // A structured informational review of an isolated, independently
    // verified commercial question is not clinical clearance or staff
    // takeover. Verify durable review evidence before recovering THIS turn.
    // Existing clinical items remain pending and continue to veto media.
    if (engagedPriceCandidate && (engagedInformationReview||modelOnlyPriceHandoff)) {
      const evidence=await readRoutineReviewEvidence();
      const proof=resolveApprovedPricingAssessment({mode:"enabled",aiDecision:engagedPriceCandidate,
        customerText:text,conversationHistory:engagedPriceHistory,services:clinicConfig.services,
        serviceAliases:clinicConfig.serviceAliases,promotions:clinicConfig.promotions,resultMedia:clinicConfig.resultMedia,
        complimentaryAssessmentExperienceEnabled:clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled===true});
      if (typeof evidence?.pendingClinicalReview==="boolean" && proof.decision &&
          (!modelOnlyPriceHandoff||(!evidence.pendingClinicalReview&&!proof.decision.clinicalHistory&&continuity.deliveredPriceContext({
            customerText:text,conversationHistory:engagedPriceHistory,services:clinicConfig.services,
            serviceAliases:clinicConfig.serviceAliases,promotions:clinicConfig.promotions,now:Date.now()})===proof.decision.treatment)) &&
          !hasConflictingStaffPrice({treatment:proof.decision.treatment,conversationHistory:engagedPriceHistory,
            services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,promotions:clinicConfig.promotions})) {
        engagedPriceCandidate=Object.freeze({...proof.decision,
          clinicalHistory:proof.decision.clinicalHistory===true || evidence.pendingClinicalReview});
        flagged=false;reviewRequired=false;reviewType=null;
        bookingReady=false;serviceQuery=false;serviceQuerySource=null;clinicalAcknowledgement=null;
        priceQuery=true;packageQuery=false;
        details={...details,treatment:engagedPriceCandidate.treatment};
        replyOverrideAudit.note("verifiedEngagedInformationReviewRecovery");
      } else engagedPriceCandidate=null;
    }
    // Recover only independently established, isolated price enquiries.
    const deliveredResultInformationReview = flagged && reviewRequired && reviewType==="information" &&
      !languageReviewRequired && !clinicalAcknowledgement;
    let deliveredResultPriceHistory=commercialHistory;
    const recoverDeliveredResultPrice=history=>resolveDeliveredResultPrice({customerText:text,conversationHistory:history,
          services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,promotions:clinicConfig.promotions,
          resultMedia:clinicConfig.resultMedia,complimentaryAssessmentExperienceEnabled:clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled===true});
    const deliveredResultEligible = aiPricingEnabled && (!flagged || deliveredResultInformationReview) &&
      !urgentSafety && !keywordReason && !marketingStopQuestion && !isActiveSafetyConcern(text) &&
      !hasClinicalMediaRisk(text) && !isExplicitStaffRequest(text) && !fixedAdFirstReply &&
      !verifiedFirstReadableAd && !twoTreatmentQuote && !numberedPricingSelection && !scopedPackagePrice &&
      !acceptedStaffOffer;
    let deliveredResultPriceCandidate=deliveredResultEligible?recoverDeliveredResultPrice(commercialHistory):null;
    if(deliveredResultEligible && !deliveredResultPriceCandidate && commercialHistory.length>=18 && Array.isArray(returningPricingHistory)){
      deliveredResultPriceHistory=returningPricingHistory;
      deliveredResultPriceCandidate=recoverDeliveredResultPrice(deliveredResultPriceHistory);
    }
    if(deliveredResultPriceCandidate && (deliveredResultInformationReview || bookingReady || modelPricingStage==="subsequent_session")){
      const evidence=await readRoutineReviewEvidence();
      const proof=resolveApprovedPricingAssessment({mode:"enabled",aiDecision:deliveredResultPriceCandidate,
        customerText:text,conversationHistory:deliveredResultPriceHistory,services:clinicConfig.services,
        serviceAliases:clinicConfig.serviceAliases,promotions:clinicConfig.promotions,resultMedia:clinicConfig.resultMedia,
        complimentaryAssessmentExperienceEnabled:clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled===true});
      if(evidence?.pendingClinicalReview===false && proof.decision && !acceptedStaffOffer &&
          !hasConflictingStaffPrice({treatment:deliveredResultPriceCandidate.treatment,
            conversationHistory:deliveredResultPriceHistory,services:clinicConfig.services,
            serviceAliases:clinicConfig.serviceAliases,promotions:clinicConfig.promotions})){
        flagged=false;reviewRequired=false;reviewType=null;bookingReady=false;
        serviceQuery=false;serviceQuerySource=null;priceQuery=true;packageQuery=false;
        details={...details,treatment:deliveredResultPriceCandidate.treatment,
          appointmentPreference:null,appointmentProposal:null,appointmentScheduling:false};
        // The independently approved current enquiry supersedes only an
        // unsupported model stage. The later-session resolver still checks
        // real customer wording and accepted package suggestions downstream.
        if(modelPricingStage==="subsequent_session")modelPricingStage=null;
        replyOverrideAudit.note("verifiedDeliveredResultPriceRecovery");
      }else deliveredResultPriceCandidate=null;
    }
    let returningCurrentOfferCandidate=currentPromotionEnquiry&&Array.isArray(returningCurrentOfferHistory)&&
      !fixedAdFirstReply&&!verifiedFirstReadableAd&&!twoTreatmentQuote&&!numberedPricingSelection&&!scopedPackagePrice&&
      !acceptedStaffOffer &&
      // Do not turn a possibly real repeat-visit price request into a new
      // first-trial promotion. Only explicit current promo intent overrides it.
      (modelPricingStage!=="subsequent_session"||isGenericCurrentPromotionQuestion(text)||isUnansweredOfferCallback(text))
      ? resolveReturningCurrentOfferDecision({customerText:text,conversationHistory:returningCurrentOfferHistory,
        services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,promotions:clinicConfig.promotions,
        allowOfferEnquiries:true}) : null;
    // A verified, isolated current commercial enquiry can correct model-only
    // review/booking/stage flags, never an actual clinical or ownership veto.
    if(returningCurrentOfferCandidate&&(flagged||bookingReady||modelPricingStage==="subsequent_session")){
      const evidence=await readRoutineReviewEvidence();
      const proof=resolveApprovedPricingAssessment({mode:"enabled",aiDecision:returningCurrentOfferCandidate,
        customerText:text,conversationHistory:returningCurrentOfferHistory,services:clinicConfig.services,
        serviceAliases:clinicConfig.serviceAliases,promotions:clinicConfig.promotions,resultMedia:clinicConfig.resultMedia,
        allowOfferEnquiries:true});
      if(evidence?.pendingClinicalReview===false&&proof.decision&&!acceptedStaffOffer&&
        (!flagged||(reviewRequired&&reviewType==="information"&&!languageReviewRequired&&!clinicalAcknowledgement))&&
        !hasConflictingStaffPrice({treatment:proof.decision.treatment,conversationHistory:returningCurrentOfferHistory,
          services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,promotions:clinicConfig.promotions})){
        flagged=false;reviewRequired=false;reviewType=null;bookingReady=false;
        serviceQuery=false;serviceQuerySource=null;priceQuery=true;packageQuery=false;
        details={...details,treatment:proof.decision.treatment,appointmentPreference:null,appointmentProposal:null,appointmentScheduling:false};
        modelPricingStage=null;
        replyOverrideAudit.note("verifiedReturningCommercialIntentRecovery");
      }else returningCurrentOfferCandidate=null;
    }
    const pricingDecision = ["shadow", "enabled"].includes(aiPricingMode) && !flagged
      ? (numberedPricingSelection ? numberedPricingDecision : scopedPackagePrice || deliveredResultPriceCandidate || returningCurrentOfferCandidate || resolveAiPricingDecision({
          priceQuery, packageQuery, treatment: details?.treatment || null,
          customerText: text, conversationHistory: commercialHistory,
          services: clinicConfig.services, serviceAliases: clinicConfig.serviceAliases,
          promotions: clinicConfig.promotions,
          allowOfferEnquiries: clinicConfig.aiPricingOfferEnquiriesEnabled === true,
          complimentaryAssessmentExperienceEnabled:
            clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled === true,
          metaAdContext,
          allowVerifiedAdPricing: aiPricingEnabled && allowVerifiedAdPricing,
          allowStaffResultPriceContext: allowVerifiedAdPricing,
          inboundAt:savedInbound.created_at,
          allowAdjacentCoursePrice: aiPricingEnabled && modelPricingStage!=="subsequent_session" &&
            modelPricingIntent?.promotionOption==null && clinicConfig.businessType==="tcm_clinic" &&
            /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName||clinicConfig.clinicName||"")),
        }) || engagedPriceCandidate)
      : null;
    if (aiPricingMode === "shadow") {
      console.info("[AI pricing shadow] contact=" + contact.id +
        " priceQuery=" + priceQuery + " packageQuery=" + packageQuery +
        " verified=" + Boolean(pricingDecision) +
        " amountVerified=" + Boolean(pricingDecision?.prices?.length));
    }
    // One approved result is shared by the outbound guard, verified text and
    // optional promo-media selector. Shadow observations never authorize sales;
    // only narrowly verified Shadow exceptions or explicit menu continuations do.
    const protectedLegacyPrice = Boolean(shadowPriceException &&
      (shadowPriceException.pendingClinicalContinuation===true || ["customer_returning_treatment_price","confirmed_prior_quote",
        "customer_staff_result_price","customer_concern_both"].includes(shadowPriceException.source)));
    // An independently verified engaged-thread quote must not lose its
    // protection simply because the older resolver returned the same offer.
    // Never replace a distinct package selection or different paid treatment.
    const equivalentEngagedQuote=Boolean(engagedPriceCandidate&&pricingDecision&&
      pricingDecision.type==="price"&&pricingDecision.treatment===engagedPriceCandidate.treatment&&
      JSON.stringify(pricingDecision.prices?.map(p=>[p.name,p.price]))===
        JSON.stringify(engagedPriceCandidate.prices?.map(p=>[p.name,p.price])));
    const legacyPricingCandidate = aiPricingEnabled
      ? (protectedLegacyPrice ? shadowPriceException :
        engagedPriceCandidate && (engagedInformationReview || engagedPriceCandidate.clinicalHistory===true ||
          equivalentEngagedQuote || !pricingDecision || pricingDecision.source==="customer_engaged_single_offer") ? engagedPriceCandidate :
        pricingDecision || shadowPriceException)
      : pricingDecision;
    const protectedEngagedPrice = legacyPricingCandidate?.source==="customer_engaged_single_offer";
    const protectedAdjacentCoursePrice = legacyPricingCandidate?.source==="customer_adjacent_course_price";
    const protectedDeliveredResultPrice = legacyPricingCandidate?.source==="customer_delivered_result_price";
    const protectedReturningOffer=legacyPricingCandidate?.source==="customer_returning_current_offer";
    const protectedOfferClarification=legacyPricingCandidate?.source==="customer_current_offer_clarification";
    const legacyPricingApproval = resolveApprovedPricingAssessment({
      mode: aiPricingMode, aiDecision: legacyPricingCandidate,inboundAt:savedInbound.created_at,
      shadowException: shadowPriceException,
      scopedPackageDecision: scopedPackagePrice,
      numberedMenuDecision: numberedPricingDecision,
      customerText: text, conversationHistory: protectedEngagedPrice ? engagedPriceHistory : protectedDeliveredResultPrice ? deliveredResultPriceHistory : protectedReturningOffer ? returningCurrentOfferHistory : commercialHistory,
      services: clinicConfig.services, serviceAliases: clinicConfig.serviceAliases,
      resultMedia: clinicConfig.resultMedia,
      flagged, bookingReady, keywordReason, marketingStopQuestion,
      allowOfferEnquiries: clinicConfig.aiPricingOfferEnquiriesEnabled === true,
      allowVerifiedAdPricing, metaAdContext,
      promotions: clinicConfig.promotions,
      complimentaryAssessmentExperienceEnabled:clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled===true,
    });
    // Off leaves the current code path unchanged. Shadow compares the
    // same existing provider result without altering a reply or sending media.
    // Enabled prioritizes verified model decisions; independently proven
    // special cases and final safety rejections keep precedence.
    let semanticPricingApproval = null;
    let rejectedModelPricing = false;
    let staleModelPricing = false;
    if (["shadow","enabled"].includes(aiPricingMode) &&
        !flagged && !bookingReady && !keywordReason && !urgentSafety &&
        !marketingStopQuestion && !isActiveSafetyConcern(text) &&
        !isExplicitStaffRequest(text) && !verifiedFirstReadableAd &&
        !fixedAdFirstReply && !twoTreatmentQuote &&
        !numberedPricingSelection && !scopedPackagePrice && modelPricingIntent &&
        (modelPricingIntent.priceQuery || modelPricingIntent.packageQuery || legacyPricingApproval.decision ||
          hasCustomerRequestedPriceReply({customerText:text,allowOfferEnquiries:clinicConfig.aiPricingOfferEnquiriesEnabled===true}))) {
      try {
        const staleIntent = staleCommercialIntent({customerText:text,conversationHistory:commercialHistory,
          services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,
          allowOfferEnquiries:clinicConfig.aiPricingOfferEnquiriesEnabled===true,modelIntent:modelPricingIntent});
        // Preserve independently approved legacy/explicit menu continuations.
        // Shadow observes but never changes customer replies.
        staleModelPricing = aiPricingEnabled && staleIntent && !legacyPricingApproval.decision;
        let semanticContextRejection=null;
        const semanticCandidate = resolveModelLedPricingDecision({
          onContextRejected:reason=>{semanticContextRejection=reason;},
          modelIntent:modelPricingIntent,customerText:text,conversationHistory: commercialHistory,
          services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,
          promotions:clinicConfig.promotions,resultMedia:clinicConfig.resultMedia,
          allowOfferEnquiries:clinicConfig.aiPricingOfferEnquiriesEnabled===true,
          complimentaryAssessmentExperienceEnabled:
            clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled===true,
        });
        const semanticApproval = resolveApprovedPricingAssessment({
          mode:"enabled",aiDecision:semanticCandidate,customerText:text,inboundAt:savedInbound.created_at,
          conversationHistory: commercialHistory,services:clinicConfig.services,
          serviceAliases:clinicConfig.serviceAliases,resultMedia:clinicConfig.resultMedia,
          promotions:clinicConfig.promotions,flagged,bookingReady,keywordReason,
          marketingStopQuestion,allowOfferEnquiries:clinicConfig.aiPricingOfferEnquiriesEnabled===true,
        });
        const old=legacyPricingApproval.decision, next=semanticApproval.decision;
        const signature=d=>d ? JSON.stringify([d.type,d.treatment,
          (d.prices||[]).map(p=>[p.name,p.price]),d.servicePrice||null]) : null;
        // Compare exact treatment and package amounts, not only a boolean.
        // No raw message content, extra provider calls or new DB writes.
        const apply = shouldApplyModelLedPricing({
          mode:aiPricingMode,legacyCandidate:legacyPricingCandidate,
          legacyApproval:legacyPricingApproval,semanticApproval,
          hasSpecialDecision:protectedLegacyPrice || protectedEngagedPrice || protectedAdjacentCoursePrice || protectedDeliveredResultPrice || protectedReturningOffer || protectedOfferClarification,
        });
        console.info("[Semantic pricing] "+JSON.stringify({
          contact:contact.id,inbound:savedInbound.id,mode:aiPricingMode,
          modelPriceQuery:modelPricingIntent.priceQuery===true,
          modelPackageQuery:modelPricingIntent.packageQuery===true,
          legacyApproved:Boolean(old),semanticApproved:Boolean(next),
          agreement:signature(old)===signature(next),reason:staleIntent && !semanticApproval.decision ? "stale_current_intent" : semanticApproval.reason,
          ...(!next&&semanticContextRejection?{contextRejection:semanticContextRejection}:{}),
          legacyTreatment:old?.treatment||null,semanticTreatment:next?.treatment||null,
          legacyPackages:old?.prices?.map(p=>p.name)||[],
          semanticPackages:next?.prices?.map(p=>p.name)||[],
          applied:apply,
        }));
        if (apply) semanticPricingApproval=semanticApproval;
        rejectedModelPricing = !staleModelPricing && shouldBlockRejectedModelPricing({
          mode:aiPricingMode,modelIntent:modelPricingIntent,semanticCandidate,
          semanticApproval,legacyApproval:legacyPricingApproval,
          hasSpecialDecision:protectedLegacyPrice || protectedEngagedPrice || protectedAdjacentCoursePrice || protectedDeliveredResultPrice || protectedReturningOffer || protectedOfferClarification,customerText:text,
          promotions:clinicConfig.promotions,
        });
      } catch (error) {
        // Shadow diagnostics must not disrupt customer replies; Enabled also
        // retains the original decision if semantic evaluation fails.
        console.warn("[Semantic pricing] evaluation failed",error?.code || error?.name || "unknown");
      }
    }
    // Both legacy and model-led pricing must respect the same unresolved
    // reference to the free assessment. Do not authorize a paid quote or
    // artwork merely because the previous topic happened to be paid care.
    const unresolvedAssessmentPrice = aiPricingEnabled && !flagged && !bookingReady &&
      !keywordReason && !marketingStopQuestion && !urgentSafety &&
      !isActiveSafetyConcern(text) && !hasClinicalMediaRisk(text) &&
      !isExplicitStaffRequest(text) && !fixedAdFirstReply && !twoTreatmentQuote &&
      !numberedPricingSelection && !scopedPackagePrice &&
      modelPricingStage !== "subsequent_session" &&
      unresolvedIntroAssessmentPriceReference({
        customerText:text,conversationHistory:commercialHistory,
        services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,
        enabled:clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled===true,
      });
    const futureOfferPermissionOnly = aiPricingEnabled &&
      require("./utils/customerEnquiryEvidence").hasFuturePromotionPermissionWithoutPrice(text);
    const ordinaryOutcomeWithoutPrice = aiPricingEnabled && isTreatmentOutcomeOnly(text) &&
      !legacyPricingApproval.decision && !semanticPricingApproval?.decision && !twoTreatmentQuote;
    const declinedCommercialOnly=aiPricingEnabled&&require("./utils/customerEnquiryEvidence").hasDeclinedCommercialEnquiry(text)&&
      !hasExplicitPriceRequest(text);
    if(ordinaryOutcomeWithoutPrice || futureOfferPermissionOnly || declinedCommercialOnly){
      // A rejected commercial hint must not change conversational or media
      // intent, nor manufacture a conflicting-staff-price fallback.
      priceQuery=false;packageQuery=false;modelPricingStage=null;
      if(modelPricingIntent)modelPricingIntent={...modelPricingIntent,priceQuery:false,packageQuery:false,pricingStage:null,promotionOption:null};
      rejectedModelPricing=false;
    }
    if(futureOfferPermissionOnly||declinedCommercialOnly){
      // A future marketing opt-in is not a current quote or package request.
      // Keep independent treatment/result intent, not rejected commercial actions.
      twoTreatmentQuote=null;
    }
    const selectedPricingApproval = futureOfferPermissionOnly||declinedCommercialOnly
      ? {decision:null,reason:declinedCommercialOnly?"customer_declined_commercial":"future_offer_permission_only"}
      : unresolvedAssessmentPrice
      ? {decision:null,reason:"assessment_or_treatment_fee_ambiguous"}
      : staleModelPricing
      ? {decision:null,reason:"stale_current_intent"}
      : rejectedModelPricing
      ? {decision:null,reason:"model_price_scope_unverified"}
      : semanticPricingApproval || legacyPricingApproval;
    // Conflicting human quotes must not be overridden by either pricing path.
    // Shadow remains observational; the existing special cases retain scope.
    const conflictTreatment = selectedPricingApproval.decision?.treatment ||
      (!staleModelPricing && (modelPricingIntent?.priceQuery || modelPricingIntent?.packageQuery)
        ? modelPricingIntent.treatment : null);
    const staffPriceConflict = aiPricingEnabled && !flagged && !bookingReady &&
      !keywordReason && !marketingStopQuestion && !urgentSafety &&
      !isActiveSafetyConcern(text) && !fixedAdFirstReply && !twoTreatmentQuote &&
      !isExplicitStaffRequest(text) && modelPricingStage !== "subsequent_session" &&
      Boolean(conflictTreatment) && hasConflictingStaffPrice({
        treatment:conflictTreatment,conversationHistory: protectedEngagedPrice ? engagedPriceHistory : protectedDeliveredResultPrice ? deliveredResultPriceHistory : protectedReturningOffer ? returningCurrentOfferHistory : commercialHistory,
        services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,
        promotions:clinicConfig.promotions,
      });
    // Explicit regular-price questions use the standing service facts, not
    // promotional authorization. Keep the same text-only reply/review path
    // for all treatments and channels; do not weaken clinical or ownership gates.
    const regularPriceEligible = naturalReplyAuthority && !bookingReady &&
      !keywordReason && !urgentSafety && !marketingStopQuestion && !fixedAdFirstReply &&
      !isActiveSafetyConcern(text) && !hasClinicalMediaRisk(text) && !isExplicitStaffRequest(text) &&
      !isDefiniteAppointmentCancellation(text);
    // A structured, model-only INFORMATION review must not veto a known
    // regular rate. Reuse the same resolver, not a separate quote authority.
    // Never clear an existing staff task, clinical review or another question.
    const regularPriceReviewEligible = flagged && reviewRequired && reviewType==="information" &&
      aiPricingEnabled && contact.mode==="ai" && !contact.needs_attention &&
      modelPricingIntent?.structured===true && modelPricingIntent.outcome==="review_required" &&
      modelPricingIntent.reviewType==="information" && !modelPricingIntent.currentRoutineClinicalVeto &&
      modelPricingIntent.promotionOption==null && !languageReviewRequired && !acceptedStaffOffer &&
      !rm68ClinicalConcern && !details?.appointmentScheduling && !details?.appointmentProposal &&
      !details?.appointmentPreference && (!canSendAutomatedReply || canSendAutomatedReply()) &&
      !require("./utils/verifiedPriceReply").hasAdditionalPriceFallbackQuestion(text);
    const regularPriceCandidate = regularPriceEligible && (!flagged || regularPriceReviewEligible)
      ? resolveRegularPriceReply({customerText:text,conversationHistory:commercialHistory,
          services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,
          promotions:clinicConfig.promotions,approvedDecision:selectedPricingApproval.decision,staffPriceConflict,
          draft:languageCheckedModelReply,language:mediaLanguage}) : null;
    if(regularPriceReviewEligible&&regularPriceCandidate?.mode==="regular_quote"&&
       !regularPriceCandidate.coursePricePending && (await readRoutineReviewEvidence())?.pendingClinicalReview===false &&
       (!canSendAutomatedReply || canSendAutomatedReply())){
      flagged=false;reviewRequired=false;reviewType=null;clinicalAcknowledgement=null;
      modelPricingIntent=null;
      replyOverrideAudit.note("verified_regular_price_information_review_recovery");
    }
    const regularPriceReply = regularPriceEligible && !flagged
      ? regularPriceCandidate ||
        (aiPricingEnabled&&!staffPriceConflict&&!selectedPricingApproval.decision&&!twoTreatmentQuote&&
          continuity.trialQuantityReply({customerText:text,conversationHistory:commercialHistory,
            services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,promotions:clinicConfig.promotions}))
      : null;
    if(regularPriceReply)twoTreatmentQuote=null;
    const pricingApproval = staffPriceConflict
      ? {decision:null,reason:"conflicting_staff_quote"} : regularPriceReply
      ? {decision:null,reason:"regular_price_text_only"} : selectedPricingApproval;
    const approvedPricingDecision = pricingApproval.decision;
    // Only a fully approved recovery may correct the turn's treatment.
    // Downstream duration, booking guard and result-media selection consume
    // the same verified identity; no new booking or service intent is created.
    if (aiPricingEnabled && (approvedPricingDecision?.directDeliveredPriceReference === true || approvedPricingDecision?.source === "customer_engaged_single_offer" || approvedPricingDecision?.source === "customer_returning_current_offer" || approvedPricingDecision?.source === "customer_current_offer_clarification" || approvedPricingDecision?.source === "customer_adjacent_course_price")) {
      details = {...details,treatment:approvedPricingDecision.treatment};
      priceQuery = true;
      packageQuery = false;
    }
    if (staleModelPricing) {
      // Do not propagate the rejected model flags into later pricing/media
      // helpers. Keep treatment, service and all non-commercial intent intact.
      priceQuery = false;
      packageQuery = false;
      modelPricingStage = null;
    }
    // A customer who ALREADY received both configured pelvic package prices
    // may ask for a comparison. This is information about an existing quote,
    // NOT an independent request for new pricing or promotional graphics.
    // Only the active configured offers and a trusted customer-led, quoted
    // history can authorize this reply.
    let pelvicPackageComparison = clinicConfig.businessType === "tcm_clinic" &&
      /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName || clinicConfig.clinicName || "")) &&
      (!flagged || (flagged && reviewRequired && reviewType === "information")) &&
      !bookingReady && !keywordReason && !urgentSafety && !isActiveSafetyConcern(text) &&
      !isExplicitStaffRequest(text) && !marketingStopQuestion
      ? resolveNeutroPelvicPackageComparison({
          customerText: text, conversationHistory: commercialHistory,
          services: clinicConfig.services, serviceAliases: clinicConfig.serviceAliases,
          promotions: clinicConfig.promotions, language: mediaLanguage,
        }) : null;
    if (pelvicPackageComparison && flagged && reviewRequired && reviewType === "information") {
      // Model uncertainty about already-quoted package contents is not a
      // clinical incident, but an actual unresolved clinical review still
      // blocks this otherwise independently verified commercial answer.
      const reviewEvidence = await contactsRepo.getTcmReviewEvidence(contact.id, savedInbound.id);
      if (reviewEvidence?.pendingClinicalReview === false) {
        flagged = false;
        reviewRequired = false;
        reviewType = null;
        bookingReady = false;
      } else {
        pelvicPackageComparison = null;
      }
    }
    if (staleModelPricing || priceQuery || packageQuery || pricingDecision || approvedPricingDecision ||
        twoTreatmentQuote || shadowPriceException || numberedPricingSelection || scopedPackagePrice) {
      console.info("[Pricing authority] contact=" + contact.id +
        " inbound=" + savedInbound.id +
        " mode=" + aiPricingMode +
        " observed=" + Boolean(pricingDecision) +
        " authorized=" + Boolean(approvedPricingDecision || twoTreatmentQuote) +
        " reason=" + (twoTreatmentQuote ? "two_treatments_verified" : pricingApproval.reason) +
        " source=" + (twoTreatmentQuote?.source || approvedPricingDecision?.source || "none") +
        " treatment=" + (twoTreatmentQuote
          ? twoTreatmentQuote.prices.map(item => item.treatment).join(" / ")
          : approvedPricingDecision?.treatment || "none"));
    }
    // Enabled and independently verified Shadow exceptions MUST use the
    // approved decision exclusively. A rejected candidate cannot re-enter the
    // formatter/graphic selector through the former model/legacy fallbacks.
    // Ordinary Shadow and Off enquiries retain their original legacy route.
    const exceptionalPricingCandidate = Boolean(
      shadowPriceException || numberedPricingSelection || scopedPackagePrice
    );
    const pricingAuthorityRequired = aiPricingEnabled || (
      aiPricingMode === "shadow" && exceptionalPricingCandidate
    );
    const authorizedPricingInput = pricingAuthorityRequired
      ? approvedPricingDecision : undefined;
    const verifiedPriceService = pricingAuthorityRequired
      ? (clinicConfig.services || []).find(
          service => service.name === approvedPricingDecision?.treatment
        ) || null
      : aiPricingMode === "off" && (scopedPackagePrice || numberedPricingSelection)
        ? (clinicConfig.services || []).find(s =>
            s.name === (scopedPackagePrice?.treatment || numberedPricingSelection?.treatment)
          ) || null
      : clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true
        ? safeServiceFromCustomer(text, clinicConfig.services, clinicConfig.serviceAliases) ||
          resolveVerifiedPriceFollowUpService({
            customerText: text, conversationHistory: commercialHistory,
            services: clinicConfig.services, serviceAliases: clinicConfig.serviceAliases,
            promotions: clinicConfig.promotions,
            allowContinuedPriceContext: false,
          })
        : null;
    const clarifiedPriceService = pricingAuthorityRequired
      ? approvedPricingDecision?.clarifiedPriceService || null
      : scopedPackagePrice?.clarifiedPriceService ||
        numberedPricingSelection?.treatment ||
        (clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true
          ? resolveClarifiedPriceService({
              customerText: text, conversationHistory: commercialHistory,
              services: clinicConfig.services, serviceAliases: clinicConfig.serviceAliases,
            }) : null);

    let reply = !naturalReplyAuthority && isFirstMessage && !flagged && !generateFirstIntro && !fixedAdFirstReply
      ? selectConfiguredIntroduction({configuredIntro:clinicConfig.introMessage,reply:aiReply,
          businessName:clinicConfig.businessName||clinicConfig.clinicName,preserveNaturalReply:resolveAiReplyAuthorityMode(clinicConfig)!=="legacy",allowOmitSimpleWelcome:resolveAiReplyAuthorityMode(clinicConfig)!=="legacy"})
      : aiReply;
    replyOverrideAudit.change("configuredIntroduction",aiReply,reply);
    if (!naturalReplyAuthority && isFirstMessage && !flagged && generateFirstIntro && !fixedAdFirstReply) {
      const guardedIntro = preserveOriginalIntroFacts(clinicConfig.introMessage, aiReply,
        naturalReplyAuthority ? {language:mediaLanguage} : {});
      replyOverrideAudit.change("preserveOriginalIntroFacts",reply,guardedIntro.reply);
      reply = guardedIntro.reply;
      if (guardedIntro.usedOriginalFallback) {
        console.warn(
          `Localized first intro omitted ${guardedIntro.missingCount} protected details; ` +
          "appended configured source intro to avoid silently losing clinic information."
        );
      }
    }

    // A verified two-service quote is independently authorized even though
    // the single-treatment decision may be absent. Preserve a bounded draft
    // only after the shared price validator proves both treatment/amount pairs.
    const naturalTwoTreatmentQuote = naturalReplyAuthority && !flagged &&
      !marketingStopQuestion && !fixedAdFirstReply && !isFirstMessage &&
      twoTreatmentQuote?.source === "verified_two_separate_treatments"
      ? ensureVerifiedPriceReply({
          customerText:text, reply, promotions:clinicConfig.promotions,
          services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,
          conversationHistory:commercialHistory, language:mediaLanguage,
          preserveNaturalReply:true, verifiedTwoTreatmentQuote:twoTreatmentQuote,
        }) : null;
    const preserveTwoTreatmentDraft = naturalTwoTreatmentQuote?.verifiedQuote === true &&
      naturalTwoTreatmentQuote.restored === false &&
      naturalTwoTreatmentQuote.reply === reply;

    // Last assembled-text boundary before Meta/Neon outbound reservation.
    // An unrelated treatment refusal or ambiguous future marketing consent
    // must NEVER allow unsolicited first-contact prices to slip through.
    // Actual current price enquiries still bypass the guard. Preserve all AI
    // intent fields, clinical escalation and Before & After media eligibility.
    const verifiedPriceFormatterWillRun = !flagged && !marketingStopQuestion &&
      !preserveTwoTreatmentDraft &&
      fixedAdFirstReply?.campaignKey !== "neutro_breast_rm68_2026" &&
      (aiPricingEnabled || clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled===true);
    const deferToVerifiedPriceFormatter=deferAssessmentPricingRewrite({
      config:clinicConfig,audit:replyOverrideAudit,pricingAuthorityRequired,
      marketingStopQuestion,formatterWillRun:verifiedPriceFormatterWillRun,
    });
    // Where the independently authorized formatter owns the same checks,
    // do not run the older assessment-first wording replacement at all.
    if (!deferToVerifiedPriceFormatter && !flagged && !preserveTwoTreatmentDraft && fixedAdFirstReply?.campaignKey !== "neutro_breast_rm68_2026") {
      const finalOfferGuard = clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true
        ? guardAssessmentFirstPricingReply({
            channel, customerText: text, reply, flagged, language: mediaLanguage,
            services: clinicConfig.services, serviceAliases: clinicConfig.serviceAliases,
            treatment: verifiedPriceService?.name || null,
            clarifiedPriceService,
            verifiedPricingIntent: Boolean(approvedPricingDecision),
            requireVerifiedTreatment: true,
            resultMedia: clinicConfig.resultMedia, conversationHistory: commercialHistory,
            promotions: clinicConfig.promotions,
            allowContinuedPriceContext: aiPricingEnabled,
            isFirstMessage,
            preserveNaturalReply:naturalReplyAuthority,
          })
        : guardFutureOfferIntroductionReply({
            channel, isFirstMessage, customerText: text, reply, flagged,
            language: mediaLanguage, services: clinicConfig.services,
            serviceAliases: clinicConfig.serviceAliases,
          });
      if (finalOfferGuard.replaced) {
        console.warn("[Reply guard] Replaced unsolicited treatment price before sending.");
        replyOverrideAudit.change("guardAssessmentFirstPricingReply",reply,finalOfferGuard.reply);
        reply = finalOfferGuard.reply;
      }
    }

    const discussionPolicy=require("./utils/contextualPriceDiscussion");
    let contextualPriceDiscussion=null;
    // Only a normal, AI-authored current objection with no other commercial
    // or safety authority can enter this separate text-only contract.
    if(verifiedPriceFormatterWillRun&&modelOwnedWording&&naturalReplyAuthority&&!flagged&&!reviewRequired&&!bookingReady&&
      !urgentSafety&&!keywordReason&&!marketingStopQuestion&&!whatsappPolicy.classifyOptOutText(text)&&!isFirstMessage&&!fixedAdFirstReply&&
      !approvedPricingDecision&&!twoTreatmentQuote&&!regularPriceReply&&!pelvicPackageComparison&&
      !staffPriceConflict&&!unresolvedAssessmentPrice&&!priceQuery&&!packageQuery&&!serviceQuery&&
      acceptedSalesDecision?.priceDiscussion===true&&reply===languageCheckedModelReply&&
      !hasClinicalMediaRisk(text)&&!isActiveSafetyConcern(text)&&!isExplicitStaffRequest(text)){
      const proof=discussionPolicy.resolveContextualPriceDiscussion({
        config:clinicConfig,history:commercialHistory,customerText:text,parsed:acceptedSalesDecision});
      // Unknown or pending clinical review is never treated as clearance.
      if(proof&&discussionPolicy.validateContextualPriceDiscussion(reply,proof,clinicConfig)&&
        (await readRoutineReviewEvidence())?.pendingClinicalReview===false){
        contextualPriceDiscussion=proof;
        reviewContinuationTextOnly=true;
        replyOverrideAudit.note("verified_contextual_price_discussion");
      }
    }

    let verifiedPricingNonPriceGuidance = "";
    let verifiedPricingModelExcerpt = null;
    let verifiedUnquotedPricingReply = null;
    let unresolvedKnownPrice = null;
    let verifiedEngagedPricingReply = null;
    // A real price question must receive an amount even when the model tries
    // to move straight to the assessment. Use only this verified treatment's
    // active configured packages, never a guessed amount or stacked voucher.
    if (verifiedPriceFormatterWillRun) {
      const priceReplyInput = {
        customerText: text, reply, treatment: verifiedPriceService?.name || null,
        clarifiedPriceService,
        priceOnlyResponse: pricingAuthorityRequired
          ? Boolean(approvedPricingDecision && (exceptionalPricingCandidate || protectedDeliveredResultPrice))
          : false,
        verifiedNumberedSelection: pricingAuthorityRequired
          ? (approvedPricingDecision?.source === "numbered_price_menu"
              ? approvedPricingDecision.treatment : null)
          : numberedPricingSelection?.treatment || null,
        verifiedShadowPriceService: pricingAuthorityRequired
          ? (approvedPricingDecision && shadowPriceException
              ? approvedPricingDecision.treatment : null)
          : null,
        pricingDecision: authorizedPricingInput,
        // Only customer-authored pricing evidence (not model flags) can
        // trigger a fallback clarification on the outbound text path.
        priceRequested: pricingAuthorityRequired &&
          hasCustomerRequestedPriceReply({
            customerText: text, pricingDecision: approvedPricingDecision,
            allowOfferEnquiries:clinicConfig.aiPricingOfferEnquiriesEnabled===true,
          }),
        allowOfferEnquiries:clinicConfig.aiPricingOfferEnquiriesEnabled===true,
        complimentaryAssessmentExperienceEnabled:clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled===true,
        services: clinicConfig.services,
        serviceAliases: clinicConfig.serviceAliases, promotions: clinicConfig.promotions,
        resultMedia: clinicConfig.resultMedia, conversationHistory: commercialHistory,
        language: mediaLanguage,
        allowContinuedPriceContext: aiPricingEnabled || Boolean(approvedPricingDecision),
        preserveNaturalReply: naturalReplyAuthority,
        aiFirstReplyAuthority: resolveAiReplyAuthorityMode(clinicConfig)!=="legacy",
      };
      // Reuse the context already established during price resolution.
      // It is independent of permission to quote and cannot authorize media.
      if(naturalReplyAuthority && !approvedPricingDecision && priceReplyInput.priceRequested &&
         !bookingReady&&!urgentSafety&&!keywordReason&&!isActiveSafetyConcern(text)&&
         !isExplicitStaffRequest(text)&&!hasClinicalMediaRisk(text)&&!staffPriceConflict&&
         !unresolvedAssessmentPrice&&!fixedAdFirstReply&&!twoTreatmentQuote&&!regularPriceReply){
        priceReplyInput.establishedPricingContext=engagedPriceContext;
      }else priceReplyInput.establishedPricingContext=null;
      let priced = contextualPriceDiscussion
        ? {reply:priceReplyInput.reply,restored:false}
        : ensureVerifiedPriceReply(priceReplyInput);
      if(priced.unresolvedPriceTreatment)unresolvedKnownPrice={treatment:priced.unresolvedPriceTreatment,reply:priced.reply};
      // Keep the verified reference for the shared final model correction.
      // No separate regeneration or independent correction budget here.
      if(naturalReplyAuthority && approvedPricingDecision?.source==="customer_engaged_single_offer" &&
         !approvedPricingDecision.clinicalHistory && priced.verifiedQuote===true &&
         (!priced.restored || priced.reply!==priceReplyInput.reply) &&
         finalApprovedQuoteStatus(priced.reply,approvedPricingDecision,{promotions:clinicConfig.promotions,
           services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases})==="quoted")
        verifiedEngagedPricingReply=priced.reply;
      // If there is no approved commercial decision, preserve an already
      // safe non-quote instead of generating another treatment question.
      // Never skip a verified quote, a numbered selection, the configured
      // complimentary fee fact or an independently verified price recovery.
      if (priced.restored && priced.optionalClarification === true && pricingAuthorityRequired && !approvedPricingDecision &&
          !numberedPricingSelection && !shadowPriceException && !scopedPackagePrice &&
          !twoTreatmentQuote && !staffPriceConflict && !verifiedPriceService &&
          !isComplimentaryAssessmentFeeQuestion(text,
            clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled===true,
            commercialHistory) && isSafeUnquotedReply(reply) &&
          suppressConversationalRewrite(clinicConfig,replyOverrideAudit,"unapprovedPriceClarification")) {
        priced={reply,restored:false};
      }
      if (priced.restored) {
        // This formatter also removes unsolicited claims; do not report
        // every text change as an independently verified price request.
        console.info("[Pricing validation] "+JSON.stringify({
          contactId:contact.id,inboundId:savedInbound.id,
          priceRequested:priceReplyInput.priceRequested===true,
          approvedPrice:Boolean(approvedPricingDecision),
          ...(priced.commercialCleanupReasons?.length?{cleanupReasons:priced.commercialCleanupReasons}:{}),
          outcome:priced.retainedModelText?"model_excerpt":
            priced.verifiedQuote?"verified_quote":"claim_or_clarification_correction",
        }));
      }
      if(naturalReplyAuthority && !priceReplyInput.priceRequested &&
         !approvedPricingDecision && priced.retainedModelText===priced.reply &&
         priceReplyInput.reply===languageCheckedModelReply &&
         replyOverrideAudit.modelAuthored(priceReplyInput.reply))
        verifiedPricingModelExcerpt=priced.retainedModelText;
      replyOverrideAudit.change("ensureVerifiedPriceReply",reply,priced.reply);
      reply = priced.reply;
      verifiedPricingNonPriceGuidance = priced.verifiedNonPriceGuidance || "";
      if (approvedPricingDecision && isSafeUnquotedReply(reply))
        verifiedUnquotedPricingReply=reply;

      if (priced.restored && approvedPricingDecision?.source ===
          "customer_returning_treatment_price") {
        const beforeFeeClarification=reply;
        reply = clarifyFreeAssessmentAndPaidTrial({
          customerText: text, conversationHistory: returningPricingHistory || commercialHistory,
          treatment: approvedPricingDecision.treatment, reply,
          complimentaryAssessmentExperienceEnabled:
            clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled === true,
          language: mediaLanguage,
        });
        replyOverrideAudit.change("clarifyFreeAssessmentAndPaidTrial",beforeFeeClarification,reply);
      }
      // The verified price formatter intentionally replaces model-authored
      // text. Recover independently configured branch/hours details when the
      // same customer turn also asks for them (e.g. location + RM488).
      // Never append administrative facts to rejected/unverified pricing.
      const approvedPriceQuoted = Boolean(approvedPricingDecision &&
        (priced.restored || (naturalReplyAuthority && priced.verifiedQuote === true)) &&
        containsApprovedPriceAmount(reply,approvedPricingDecision));
      if (approvedPriceQuoted) {
        const beforeBusinessFacts=reply;
        reply = appendRequestedBusinessFacts({
          customerText: text, reply, language: mediaLanguage,
          branches: clinicConfig.branches, hours: clinicConfig.hours,
          preserveVerifiedSchedule:naturalReplyAuthority,
        });
        replyOverrideAudit.change("appendRequestedBusinessFacts",beforeBusinessFacts,reply);
      }
    }

    // "How much?" after discussion of the complimentary intro AND separate
    // body treatment is ambiguous. When no treatment price is independently
    // verified, clarify the two fees rather than claiming all care is free.
    if (!flagged && !marketingStopQuestion && !shadowPriceException &&
        clinicConfig.businessType === "tcm_clinic" &&
        clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled === true &&
        !approvedPricingDecision?.prices?.length &&
        !pricingDecision?.prices?.length && !verifiedPriceService) {
      const feeClarification = ambiguousAssessmentOrTreatmentFeeReply(
        text, commercialHistory, mediaLanguage
      );
      if (feeClarification) {
        const corrected = [feeClarification,verifiedPricingNonPriceGuidance].filter(Boolean).join("\n\n");
        const verifiedFeeReply=selectVerifiedRoutineReply({config:clinicConfig,
          answer:{kind:"verified_assessment_fee_clarification",reply:corrected},draft:reply,language:mediaLanguage});
        reply = replyOverrideAudit.change("ambiguousAssessmentOrTreatmentFeeReply",reply,verifiedFeeReply);
      }
    }

    if (twoTreatmentQuote) {
      // A verified multi-treatment request is not approval for promotional
      // graphics. Existing WhatsApp send/billing controls still apply.
      if (!preserveTwoTreatmentDraft || reply !== naturalTwoTreatmentQuote.reply) {
        replyOverrideAudit.change("resolveTwoTreatmentPriceReply",reply,twoTreatmentQuote.reply);
        reply = twoTreatmentQuote.reply;
      }
      console.info("[Pricing] Verified two separate text-only prices contact=" +
        contact.id + " inbound=" + savedInbound.id);
    }

    // Only a verified current price request may surface the separate 3D + 9D
    // combo. Reuse the SAME trusted, timestamped customer session as the
    // existing two-treatment resolver. No new pricing graphics are authorized.
    let comboOfferDecision = !regularPriceReply && !flagged && !bookingReady &&
      !marketingStopQuestion && clinicConfig.businessType === "tcm_clinic" &&
      clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true
      ? resolveNeutroComboOfferReply({
          customerText: text,
          inboundAt:savedInbound.created_at,
          conversationHistory:commercialHistory,
          session: recentVerifiedPricingSession(commercialHistory,text,
            require("./utils/priceFollowUpContext").pricingContextAt({customerText:text,conversationHistory:commercialHistory,inboundAt:savedInbound.created_at})),
          services: clinicConfig.services,
          serviceAliases: clinicConfig.serviceAliases,
          promotions: clinicConfig.promotions,
          language: mediaLanguage,
          verifiedIndividualQuote: Boolean(twoTreatmentQuote) ||
            Boolean(approvedPricingDecision?.prices?.some(item =>
              item.price && containsApprovedPriceAmount(reply,{prices:[item]}))),
        }) || resolveContextualNeutroComboQuestion({
          customerText:text,history:commercialHistory,inboundAt:savedInbound.created_at,
          services:clinicConfig.services,
          serviceAliases:clinicConfig.serviceAliases,
          promotions:clinicConfig.promotions,
          language:mediaLanguage,
        }) : null;
    // An unsolicited combo upsell is a sales decision, not fact repair.
    // Suppress both the appended pitch and its associated media authority.
    if (comboOfferDecision?.mode==="suggestion" &&
        suppressConversationalRewrite(clinicConfig,replyOverrideAudit,"optionalComboUpsell"))
      comboOfferDecision=null;
    if (comboOfferDecision) {
      const beforeCombo=reply;
      reply = ["direct","contextual"].includes(comboOfferDecision.mode)
        ? naturalReplyAuthority && !fixedAdFirstReply && !isFirstMessage
          ? selectVerifiedSpecialReply({draft:languageCheckedModelReply,decision:comboOfferDecision,language:mediaLanguage,kind:"combo"})
          : comboOfferDecision.reply
        : reply + "\n\n" + comboOfferDecision.reply;
      replyOverrideAudit.change("resolveNeutroComboOfferReply",beforeCombo,reply);
      console.info("[Pricing] Verified Neutro combo " + comboOfferDecision.mode +
        " contact=" + contact.id + " inbound=" + savedInbound.id);
    }

    // Images are optional and sent only AFTER Meta accepts this text.
    // A later delivery failure must never turn an AI promise into a lie.
    // Even when a verified price is quoted, do not claim graphics are sent
    // before the separate media selector and provider confirm acceptance.
    if (!flagged && !marketingStopQuestion && !naturalReplyAuthority) {
      const mediaPromise = guardUnconfirmedMediaPromise(reply, mediaLanguage);
      if (mediaPromise.changed) {
        console.warn("[Reply guard] Removed unconfirmed outbound media claim.");
        replyOverrideAudit.change("guardUnconfirmedMediaPromise",reply,mediaPromise.reply);
        reply = mediaPromise.reply;
      }
    }

    // Preserve the useful original service explanation. If an eligible first
    // treatment enquiry omits an assessment invitation, append just one
    // invitation without replacing the answer or altering result-media intent.
    if (!flagged && !marketingStopQuestion &&
        clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true &&
        !fixedAdFirstReply &&
        !/^neutro\s+sense\b/iu.test(String(clinicConfig.businessName || clinicConfig.clinicName || ""))) {
      // Neutro's AI owns the decision to invite; preserve legacy clients.
      // A fixed reply is a staff-authored complete message; do not append a
      // second sales question. Price/safety/billing guards still run normally.
      const invited = ensureFirstAssessmentInvitation({
        isFirstMessage, customerText: text, reply, flagged, language: mediaLanguage,
        serviceQuery, treatment: details?.treatment,
        verifiedAdService: serviceQuerySource === "meta_ad" ? metaAdCreativeService : null,
        services: clinicConfig.services, serviceAliases: clinicConfig.serviceAliases,
      });
      replyOverrideAudit.change("ensureFirstAssessmentInvitation",reply,invited.reply);
      reply = invited.reply;
    }

    // Never send a draft that offers a price list but omits all amounts.
    // Only a separately approved pricing decision may supply a monetary quote.
    if (!flagged && !marketingStopQuestion) {
      const completeQuote = guardUnfulfilledPriceQuote(reply, mediaLanguage,
        {validateMediaPromise:naturalReplyAuthority});
      if (completeQuote.mediaChanged) {
        replyOverrideAudit.change("guardUnconfirmedMediaPromise",reply,completeQuote.afterMediaReply);
        reply = completeQuote.afterMediaReply;
      }
      if (completeQuote.changed) {
        console.warn("[Reply guard] Replaced unfulfilled price-list promise.");
        replyOverrideAudit.change("guardUnfulfilledPriceQuote",reply,completeQuote.reply);
        reply = completeQuote.reply;
      }
    }

    // Restore only the independently verified, current configured package
    // comparison AFTER all model price-heading and repeated-clarification
    // guards have run. It must not license any fresh promo-media selection.
    if (pelvicPackageComparison && !flagged && !bookingReady) {
      const comparisonReply=naturalReplyAuthority&&!fixedAdFirstReply&&!isFirstMessage
        ? selectVerifiedSpecialReply({draft:languageCheckedModelReply,decision:pelvicPackageComparison,language:mediaLanguage,kind:"pelvic"})
        : pelvicPackageComparison.reply;
      replyOverrideAudit.change("resolveNeutroPelvicPackageComparison",reply,comparisonReply);
      reply = comparisonReply;
      console.info("[Package comparison] contact=" + contact.id +
        " inbound=" + savedInbound.id + " decision=verified_text_only");
    }

    // A first-trial image must be provider-accepted for this same treatment
    // before we suggest later-session packages. If the customer then repeats
    // their later-session price request AFTER an accepted package suggestion,
    // staff takes over. This text-only path never licenses RM488 trial media
    // or the configured standing normal price as an automated reply.
    // The model can correctly report an unknown later-session rate as an
    // INFORMATION review. Recover only the independently verified staff
    // handoff, never a quote, trial graphic or a clinical/safety review.
    const repeatVisitInfoReview = flagged && reviewRequired &&
      reviewType === "information" && modelPricingStage === "subsequent_session";
    let repeatVisitPriceReply = regularPriceReply || (!pelvicPackageComparison &&
      (!flagged || repeatVisitInfoReview) && !bookingReady &&
      !keywordReason && !marketingStopQuestion &&
      clinicConfig.businessType === "tcm_clinic" &&
      clinicConfig.automatedFollowUp?.assessmentFirstPricingEnabled === true
      ? channel === "whatsapp" && /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName || clinicConfig.clinicName || ""))
        ? await resolveNeutroSubsequentPricing({
            contactId: contact.id, inboundMessageId: savedInbound.id,
            customerText: text, conversationHistory: commercialHistory,
            services: clinicConfig.services, serviceAliases: clinicConfig.serviceAliases,
            promotions: clinicConfig.promotions, language: mediaLanguage,
            modelPricingStage,
          })
        : resolveRepeatVisitPriceReply({
            customerText: text, conversationHistory: commercialHistory,
            services: clinicConfig.services, serviceAliases: clinicConfig.serviceAliases,
            language: mediaLanguage, modelPricingStage,
          })
      : null);
    if (repeatVisitInfoReview && repeatVisitPriceReply) {
      const evidence = await contactsRepo.getTcmReviewEvidence(
        contact.id, savedInbound.id
      );
      if (repeatVisitPriceReply.mode !== "staff_handoff" ||
          evidence?.pendingClinicalReview !== false) {
        repeatVisitPriceReply = null;
      }
    }
    if (repeatVisitPriceReply) {
      const subsequentReply=regularPriceReply ? regularPriceReply.reply : naturalReplyAuthority&&!fixedAdFirstReply&&!isFirstMessage&&!flagged
        ? selectVerifiedSpecialReply({draft:languageCheckedModelReply,decision:repeatVisitPriceReply,language:mediaLanguage,kind:"subsequent"})
        : repeatVisitPriceReply.reply;
      replyOverrideAudit.change("resolveRepeatVisitPriceReply",reply,subsequentReply);
      reply = subsequentReply;
      if (naturalReplyAuthority && (["information_review","staff_handoff"].includes(repeatVisitPriceReply.mode)||repeatVisitPriceReply.coursePricePending===true)) {
        // Unknown commercial facts need an inbox task, not an indefinite AI pause.
        flagged=true;reviewRequired=true;reviewType="information";
        clinicalAcknowledgement=reply;
        modelPricingIntent={structured:true,outcome:"review_required",reviewType:"information"};
        reviewContinuationTextOnly=true;
      } else if (repeatVisitPriceReply.mode === "staff_handoff" || !repeatVisitPriceReply.mode) {
        flagged = true;
        reviewRequired = false;
        reviewType = null;
      }
      if(regularPriceReply){details=null;serviceQuery=false;serviceQuerySource=null;reviewContinuationTextOnly=true;}
      priceQuery = false;
      packageQuery = false;
      console.info("[Pricing] Neutro subsequent-session contact=" +
        contact.id + " inbound=" + savedInbound.id +
        " stage=" + (repeatVisitPriceReply.mode || "legacy_staff_confirmation") +
        " treatment=" + repeatVisitPriceReply.treatment);
    }

    // If a verified amount still cannot be quoted, never ask the same
    // treatment-clarification question repeatedly after the customer already
    // specified the service. This is a text-only acknowledgement, not
    // authorization for a price or optional graphic.
    if (!naturalReplyAuthority && !flagged && !marketingStopQuestion && !twoTreatmentQuote && !repeatVisitPriceReply && !pelvicPackageComparison &&
        (resolveAiReplyAuthorityMode(clinicConfig)==="legacy" || (!approvedPricingDecision && !bookingReady && !urgentSafety &&
          !keywordReason && !fixedAdFirstReply && !staffPriceConflict && !rejectedModelPricing &&
          !comboOfferDecision &&
          !isContextualResultOutcomeQuestion(text) && !hasIndependentResultRequest(text) &&
          !isActiveSafetyConcern(text) && !hasClinicalMediaRisk(text) && !isExplicitStaffRequest(text)))) {
      const repeated = improveRepeatedPriceClarification({
        customerText: text, reply, conversationHistory: commercialHistory,
        services: clinicConfig.services,
        serviceAliases: clinicConfig.serviceAliases,
        language: mediaLanguage,
        verifiedContextOnly:resolveAiReplyAuthorityMode(clinicConfig)!=="legacy",
        allowFirstContext: clinicConfig.businessType === "tcm_clinic" &&
          /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName || clinicConfig.clinicName || "")),
      });
      // Repair only a redundant question with independently verified context.
      // This text-only correction never grants new pricing or media actions.
      if (repeated.changed && (resolveAiReplyAuthorityMode(clinicConfig)!=="legacy" ||
          !suppressConversationalRewrite(clinicConfig,replyOverrideAudit,"improveRepeatedPriceClarification"))) {
        console.warn("[Reply guard] Avoided repeated pricing clarification.");
        replyOverrideAudit.change("improveRepeatedPriceClarification",reply,repeated.reply);
        reply = repeated.reply;
        if(resolveAiReplyAuthorityMode(clinicConfig)!=="legacy"){
          // The unresolved quote fallback cannot carry stale model media flags.
          // Independent result enquiries never enter this correction above.
          priceQuery=false;packageQuery=false;serviceQuery=false;serviceQuerySource=null;
          reviewContinuationTextOnly=true;
        }
      }
    }

    // A marketing STOP must not become a price/promotion reply even if the
    // model adds unsolicited commercial copy. Preserve useful service answers.
    if (marketingStopQuestion && hasCommercialReplyContent(reply) && !flagged) {
      const beforeStopReply=reply;
      reply = safeIntroReply({
        customerText: marketingStopQuestion,
        language: mediaLanguage,
        services: clinicConfig.services,
        serviceAliases: clinicConfig.serviceAliases,
      });
      replyOverrideAudit.change("marketingStopReply",beforeStopReply,reply);
    }

    // Correct only an objectively false multi-branch claim against the
    // clinic's single configured address. Never invent a second branch.
    if(!flagged&&!marketingStopQuestion&&
       clinicConfig.businessType==="tcm_clinic"){
      const locationCorrection=correctUnsupportedBranchReply({
        customerText:text,reply,branches:clinicConfig.branches,language:mediaLanguage,
      });
      if(locationCorrection.changed){
        replyOverrideAudit.change("correctUnsupportedBranchReply",reply,locationCorrection.reply);
        reply=locationCorrection.reply;
      }
    }

    // Recover only narrow, non-clinical continuations wrongly escalated by
    // the model. The previous question and fresh Neon clinical-review evidence
    // are verified; no medical decision, pricing or optional media is inferred.
    if (!repeatVisitPriceReply && routineReviewRecoveryEligible({config:clinicConfig,naturalReplyAuthority,flagged,reviewRequired,reviewType,
      keywordReason,urgentSafety,marketingStopQuestion,customerText:text,bookingReady,channel})) {
      const continuity = planNeutroReviewContinuation({
        customerText: text, conversationHistory: commercialHistory, language: mediaLanguage,
        services: clinicConfig.services, serviceAliases: clinicConfig.serviceAliases,
        promotions: clinicConfig.promotions,
      });
      if (continuity) {
        const verified = (naturalReplyAuthority ? await readRoutineReviewEvidence() : await contactsRepo.getTcmReviewEvidence(contact.id, savedInbound.id));
        const recovered=routineReviewTextOnlyState(verified,selectVerifiedRoutineReply({config:clinicConfig,answer:continuity,draft:languageCheckedModelReply,language:mediaLanguage}));
        if(recovered){
          replyOverrideAudit.change("planNeutroReviewContinuation",reply,recovered.reply);
          ({reply,flagged,reviewRequired,reviewType,bookingReady,serviceQuery,serviceQuerySource,priceQuery,packageQuery,details,clinicalAcknowledgement,reviewContinuationTextOnly}=recovered);
          console.info("[Neutro review continuity] contact=" + contact.id +
            " inbound=" + savedInbound.id + " kind=" + continuity.kind);
        }
      }
    }

    // An RM68 campaign slot enquiry is answerable without confirming a slot.
    // Recover only an INFORMATION review anchored to a verified prior
    // campaign opener, and only if the database has no unresolved clinical
    // review. Never silently clear a cancellation, complaint or safety issue.
    if (!repeatVisitPriceReply && routineReviewRecoveryEligible({config:clinicConfig,naturalReplyAuthority,flagged,reviewRequired,reviewType,
      keywordReason,urgentSafety,marketingStopQuestion,customerText:text,bookingReady,channel,whatsappOnly:true,informationOnly:true,requireNoBooking:true}) &&
        isCampaignAvailabilityQuestion(text) &&
        (!naturalReplyAuthority || String(text||"").trim().length>150)) {
      const rm68AvailabilityAnswer = campaignContextReply({ history:commercialHistory, customerText: text, language: mediaLanguage,
        preserveNaturalReply:resolveAiReplyAuthorityMode(clinicConfig)!=="legacy",
      });
      if (rm68AvailabilityAnswer) {
        const reviewEvidence = (naturalReplyAuthority ? await readRoutineReviewEvidence() : await contactsRepo.getTcmReviewEvidence(contact.id, savedInbound.id));
        const recovered=routineReviewTextOnlyState(reviewEvidence,selectVerifiedRoutineReply({config:clinicConfig,answer:{kind:"verified_rm68_campaign",reply:rm68AvailabilityAnswer},draft:languageCheckedModelReply,language:mediaLanguage}));
        if(recovered){
          replyOverrideAudit.change("rm68AvailabilityAnswer",reply,recovered.reply);
          ({reply,flagged,reviewRequired,reviewType,bookingReady,serviceQuery,serviceQuerySource,priceQuery,packageQuery,details,clinicalAcknowledgement,reviewContinuationTextOnly}=recovered);
          console.info("[RM68 availability review recovery] contact=" +
            contact.id + " inbound=" + savedInbound.id);
        }
      }
    }

    // Recover routine location, verified campaign/date, and unscoped price
    // questions. Verify there is no unresolved clinical review on this contact
    // before bypassing an erroneous model review. This path sends text only,
    // and does not clear staff reviews, override ownership or trigger media.
    if (!repeatVisitPriceReply && routineReviewRecoveryEligible({config:clinicConfig,naturalReplyAuthority,flagged,reviewRequired,reviewType,
      keywordReason,urgentSafety,marketingStopQuestion,customerText:text,bookingReady,channel,whatsappOnly:true,requireNoBooking:true})) {
      const adminAnswer = administrativeReviewReply({
        customerText: text, history: commercialHistory, branches: clinicConfig.branches,
        language: mediaLanguage, services: clinicConfig.services,
        serviceAliases: clinicConfig.serviceAliases,
        promotions: clinicConfig.promotions, omitInvitation:naturalReplyAuthority,
      });
      if (adminAnswer) {
        const evidence = (naturalReplyAuthority ? await readRoutineReviewEvidence() : await contactsRepo.getTcmReviewEvidence(contact.id, savedInbound.id));
        const administrativeReply=resolveAiReplyAuthorityMode(clinicConfig)!=="legacy"
          ? selectVerifiedRoutineReply({config:clinicConfig,answer:adminAnswer,draft:languageCheckedModelReply,language:mediaLanguage})
          : naturalReplyAuthority&&adminAnswer.kind==="verified_location"&&
            verifyLocationDraft(languageCheckedModelReply,adminAnswer,{allowNeutralCourtesy:true})==="verified_address_only"
            ? languageCheckedModelReply : adminAnswer.reply;
        const recovered=routineReviewTextOnlyState(evidence,administrativeReply);
        if(recovered){
          replyOverrideAudit.change("administrativeReviewReply",reply,recovered.reply);
          ({reply,flagged,reviewRequired,reviewType,bookingReady,serviceQuery,serviceQuerySource,priceQuery,packageQuery,details,clinicalAcknowledgement,reviewContinuationTextOnly}=recovered);
          console.info("[Neutro administrative review recovery] contact=" +
            contact.id + " inbound=" + savedInbound.id +
            " kind=" + adminAnswer.kind);
        }
      }
    }

    // A non-urgent urinary symptom merits one staff review when clinical
    // uncertainty remains; use the shared model-owned acknowledgement path.
    // The existing breast-specific safety acknowledgement is unchanged.
    if (flagged && reviewRequired && reviewType === "clinical" &&
        !clinicalAcknowledgement && !keywordReason && !urgentSafety &&
        !isActiveSafetyConcern(text) && !isExplicitStaffRequest(text) &&
        clinicConfig.businessType === "tcm_clinic" &&
        /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName || clinicConfig.clinicName || ""))) {
      clinicalAcknowledgement = (isBreastLumpConcern(text) || rm68ClinicalConcern)
        ? (mediaLanguage === "ms"
          ? "Jika ada ketulan atau nodul pada payudara, kesesuaian rawatan RM68 tidak boleh dipastikan melalui chat. Sila dapatkan pemeriksaan doktor dahulu. Kami akan minta staf semak pertanyaan anda. 💚"
          : mediaLanguage === "en"
            ? "For a breast lump or nodule, we cannot confirm whether the RM68 care is suitable through chat. Please seek a medical evaluation first. Our staff will review your enquiry. 💚"
            : "关于乳房结节或肿块，我们不能仅通过聊天判断是否适合 RM68 护理。建议先由医生检查，我们也会请工作人员跟进您的咨询。💚")
        : null;
    }

    // An unverified screening capability requires a staff answer. Send a
    // non-diagnostic acknowledgement via the existing durable review path,
    // not a silent review or a promotional reply. Never release a handoff.
    if ((!flagged || reviewRequired) && !keywordReason && !urgentSafety &&
        !isActiveSafetyConcern(text) && !isExplicitStaffRequest(text) &&
        !marketingStopQuestion && !isDefiniteAppointmentCancellation(text) &&
        clinicConfig.businessType === "tcm_clinic" &&
        /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName || clinicConfig.clinicName || ""))) {
      const screeningAnswer = screeningAcknowledgement({history:commercialHistory,customerText:text,language:mediaLanguage});
      if (screeningAnswer && !clinicalAcknowledgement) {
        if (!flagged) reviewType = "information";
        flagged = true;
        reviewRequired = true;
        bookingReady = false;
        priceQuery = false;
        packageQuery = false;
        serviceQuery = false;
        serviceQuerySource = null;
        clinicalAcknowledgement = screeningAnswer;
      }
    }

    // Coexistence staff can reply from the phone while generation is in flight.
    // Give the echo webhook a brief chance to arrive, then abort this AI turn
    // if that staff action changed the cancellation epoch.
    if (
      aiCancellationKey &&
      !(await aiReplyCancellation.settleBeforeSend(
        aiCancellationKey,
        aiCancellationToken
      ))
    ) {
      if(processingJobId && !responseAttempted && aiReplyCancellation.pendingEchoNeedsRetry(aiCancellationKey,aiCancellationToken,savedInbound.id)){
        console.info("[AI reply deferred] contact="+contact.id+" inbound="+savedInbound.id+" reason=pending_staff_echo");
        throw aiReplyCancellation.deferredReplyError("AI_REPLY_PENDING_STAFF_ECHO");
      }
      console.log(
        `Skipping AI reply for ${channel}:${from} — staff replied before the AI send.`
      );
      return !responseAttempted && !aiReplyCancellation.inboundMessageCanSend(savedInbound.id)
        ? { wasFirstMessage, keywordReason: null, replyTargetInvalidated: true }
        : { wasFirstMessage, keywordReason };
    }

    // An alternative date needs actual staff confirmation of ordinary charges
    // and availability. Keep earlier clinical reviews intact, record this
    // separate inbound as an information review, and acknowledge safely.
    if ((!flagged || (reviewRequired && reviewType === "information")) &&
        !clinicalAcknowledgement && !keywordReason && !urgentSafety && !marketingStopQuestion &&
        !isActiveSafetyConcern(text) && !hasClinicalMediaRisk(text) &&
        !isExplicitStaffRequest(text) && !isDefiniteAppointmentCancellation(text) &&
        !fixedAdFirstReply && !staffPriceConflict &&
        clinicConfig.businessType === "tcm_clinic" &&
        /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName || clinicConfig.clinicName || "")) &&
        hasCampaignConversation(commercialHistory) && stillDiscussingCampaign(commercialHistory,text) &&
        !campaignHasVerifiedNewService({history:commercialHistory,customerText:text,services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,resolveService:safeServiceFromCustomer}) &&
        campaignDateScope(commercialHistory,text,Date.parse(savedInbound.created_at)||Date.now())==="ordinary" &&
        (alternativeDateRequest(text,Date.parse(savedInbound.created_at)||Date.now()) || hasExplicitPriceRequest(text) || bookingReady)) {
      const ordinaryReply=campaignContextReply({history:commercialHistory,customerText:text,language:mediaLanguage,now:Date.parse(savedInbound.created_at)||Date.now()});
      if (ordinaryReply) {
        flagged = true;
        reviewRequired = true;
        reviewType = "information";
        clinicalAcknowledgement = selectVerifiedRoutineReply({config:clinicConfig,answer:{kind:"verified_rm68_campaign",reply:ordinaryReply},draft:reply,language:mediaLanguage});
        bookingReady = false;
        serviceQuery = false;
        serviceQuerySource = null;
        priceQuery = false;
        packageQuery = false;
        details = null;
      }
    }

    // Final clinical safety backstop: do not let a normal sales draft, price
    // recovery, or optional media bypass an explicitly unverified technical fact.
    // Preserve genuine urgent/human takeover outcomes.
    if ((!flagged || reviewRequired) && needsUnverifiedPulseDepthReview(clinicConfig, text)) {
      flagged = true;
      reviewRequired = true;
      reviewType = "clinical";
      bookingReady = false;
      serviceQuery = false;
      serviceQuerySource = null;
      priceQuery = false;
      packageQuery = false;
      clinicalAcknowledgement = null;
      replyOverrideAudit.change("needsUnverifiedPulseDepthReview",reply,"Staff review requested");
      reply = "Staff review requested";
    }

    // Intent metadata is informational, never permission to send sales media
    // during unresolved clinical review or human takeover. Apply only after
    // existing narrow administrative review recoveries have completed.
    if (flagged && (!reviewRequired || reviewType === "clinical")) {
      serviceQuery = false;
      serviceQuerySource = null;
      priceQuery = false;
      packageQuery = false;
      bookingReady = false;
    }

    // AI generation can take long enough for staff to take over after the
    // earlier ownership check. Re-check immediately before any AI-owned state
    // change or outbound send.
    const aiReplyContact = await getAiOwnedContact(contact, {
      channel,
      from,
      reason: "AI reply",
      inboundMessageId: savedInbound.id,
    });
    if (!aiReplyContact) return { wasFirstMessage, keywordReason };
    contact = aiReplyContact;

    // Recover non-monetary answers through the existing review/normal send
    // boundaries. Unverified prices become information reviews, not quotes.
    if (naturalReplyAuthority && flagged && reviewRequired &&
        !clinicalAcknowledgement && !keywordReason && !urgentSafety &&
        !marketingStopQuestion && !isFirstMessage && !acceptedStaffOffer &&
        !staffPriceConflict && !rm68ClinicalConcern &&
        !needsUnverifiedPulseDepthReview(clinicConfig,text) &&
        (!canSendAutomatedReply || canSendAutomatedReply())) {
      const kind=routineReviewTurnKind({customerText:text,history:commercialHistory,
        now:Date.parse(savedInbound.created_at)||Date.now()});
      const independentPriceReview=kind==="price"&&independentRoutinePriceQuestion({customerText:text,
        history:commercialHistory,now:Date.parse(savedInbound.created_at)||Date.now()});
      if(kind && (kind!=="price"||independentPriceReview) &&
          (await readRoutineReviewEvidence())?.pendingClinicalReview===true){
        // Verified quotes have already had the shared approval path above.
        // An unresolved commercial fact is not a second medical review.
        const plan=routineReviewFactPlan({kind,config:clinicConfig,customerText:text,
          history:commercialHistory,language:mediaLanguage,independentPriceReview,
          now:Date.parse(savedInbound.created_at)||Date.now()});
        const recovered=await resolveRoutineReviewReply({plan,parsed:acceptedSalesDecision,language:mediaLanguage,
          modelWordingOnly:modelOwnedWording&&independentPriceReview,
          regenerate:reviewCorrectionInput ? async(facts)=>parseAiReplyResult(await modelGetReply(
            reviewCorrectionInput.history,{...reviewCorrectionInput.options,routineReviewCorrection:kind,
              replyCorrectionContext:{reasons:["routine_review_"+kind],routine:facts.verifiedFacts,
                requiresInformationReview:facts.needsInformationReview}})) : null});
        if(independentPriceReview && recovered &&
            !recovered.veto){
          // Keep the earlier clinical item pending. No price, booking, or
          // media is authorized by this classification. If the correction
          // cannot produce a validated answer, staff owns the missing fact.
          reply=recovered.reply;
          if(["model","corrected_model"].includes(recovered.source))replyOverrideAudit.acceptGeneratedText(reply);
          clinicalAcknowledgement=reply;
          flagged=true;reviewRequired=true;reviewType="information";
          modelPricingIntent={structured:true,outcome:"review_required",reviewType:"information",currentRoutinePriceReview:true};
          languageCheckedModelReply=reply;
          reviewCorrectionInput=null;acceptedSalesDecision=null;
          bookingReady=false;priceQuery=false;packageQuery=false;
          serviceQuery=false;serviceQuerySource=null;details=null;
          reviewContinuationTextOnly=true;
          replyOverrideAudit.note("routine_price_information_review_"+(recovered.veto?"held":recovered.source));
        }else if(recovered?.veto){
          // A fresh clinical/handoff decision must not fall through to a
          // preselected routine answer. Keep the usual staff review path.
          const corrected=recovered.parsed;
          flagged=true;reviewRequired=corrected.outcome!=="needs_human";
          reviewType=reviewRequired?"clinical":null;
          languageCheckedModelReply=corrected.text;
          modelPricingIntent={structured:true,outcome:corrected.outcome,reviewType,currentRoutineClinicalVeto:reviewRequired};
          reply=reviewRequired?corrected.text:fallbackHandoffReply(text,null,{language:mediaLanguage});
          bookingReady=false;priceQuery=false;packageQuery=false;
          serviceQuery=false;serviceQuerySource=null;details=null;
          acceptedSalesDecision=null;reviewCorrectionInput=null;
          replyOverrideAudit.note("routine_reconsideration_safety_veto");
        }else if(recovered){
          // Unknown prices are reviewed as business information. Verified
          // non-commercial answers proceed to the existing final send.
          reply=recovered.reply;
          replyOverrideAudit.note("routine_pending_clinical_"+kind+"_"+recovered.source);
          if(["model","corrected_model"].includes(recovered.source))replyOverrideAudit.acceptGeneratedText(recovered.reply);
          flagged=recovered.needsInformationReview===true;
          reviewRequired=flagged;reviewType=flagged?"information":null;
          clinicalAcknowledgement=flagged?reply:null;
          modelPricingIntent=flagged?{structured:true,outcome:"review_required",reviewType:"information"}:null;
          languageCheckedModelReply=reply;
          reviewCorrectionInput=null;acceptedSalesDecision=null;
          bookingReady=false;priceQuery=false;packageQuery=false;
          serviceQuery=false;serviceQuerySource=null;details=null;
          reviewContinuationTextOnly=true;
        }
      }
    }
    // A bounded mixed enquiry with no verified quote still deserves its
    // confirmed business facts and one safe clarification. Do not turn a
    // missing monetary fact into a clinical review, or preempt a verified
    // special/regular price, staff conflict or unresolved known-price review.
    if(naturalReplyAuthority&&aiPricingEnabled&&flagged&&reviewRequired&&reviewType==="information"&&
        !languageReviewRequired&&!clinicalAcknowledgement&&!approvedPricingDecision&&!staffPriceConflict&&
        !unresolvedAssessmentPrice&&!unresolvedKnownPrice&&!fixedAdFirstReply&&!twoTreatmentQuote&&!comboOfferDecision&&
        !repeatVisitPriceReply&&!pelvicPackageComparison&&!regularPriceReply&&!bookingReady&&!acceptedStaffOffer&&
        !keywordReason&&!urgentSafety&&!marketingStopQuestion&&!rm68ClinicalConcern&&
        !isActiveSafetyConcern(text)&&!hasClinicalMediaRisk(text)&&!isExplicitStaffRequest(text)&&
        !needsUnverifiedPulseDepthReview(clinicConfig,text)&&!contact.needs_attention&&contact.mode==="ai"&&
        clinicConfig.businessType==="tcm_clinic"&&/^neutro\s+sense\b/iu.test(String(clinicConfig.businessName||clinicConfig.clinicName||""))&&
        (!canSendAutomatedReply||canSendAutomatedReply())&&
        !(commercialHistory||[]).filter(t=>t?.role==="user").slice(-6).some(t=>
          hasClinicalMediaRisk(t.content)||isActiveSafetyConcern(t.content)||isExplicitStaffRequest(t.content))){
      const mixed=businessPriceReviewFacts.splitPriceBusinessQuestion(text)||businessPriceReviewFacts.splitUnverifiedOfferLocationQuestion(text);
      const hoursOnly=businessPriceReviewFacts.standaloneBusinessHoursQuestion(text);
      if(mixed||hoursOnly){
        const locationFacts=mixed?.locationText?confirmedSingleBranchLocationAnswer({customerText:mixed.locationText,
          branches:clinicConfig.branches,language:mediaLanguage,resolvedLanguage:mediaLanguage,omitInvitation:true}):null;
        const hoursFacts=(mixed?.hoursText||hoursOnly)?confirmedBusinessHoursAnswer({customerText:mixed?.hoursText||text,
          hours:clinicConfig.hours,language:mediaLanguage}):null;
        const clarification=require("./utils/neutroAiReplyAuthority").routineTextRecoveryContract({
          customerText:text,history:commercialHistory,language:mediaLanguage,services:clinicConfig.services,
          serviceAliases:clinicConfig.serviceAliases,locationFacts,hoursFacts,allowPriceClarification:true});
        if(clarification&&(await readRoutineReviewEvidence())?.pendingClinicalReview===false){
          reply=replyOverrideAudit.change("verifiedMixedBusinessClarification",reply,clarification.fallback);
          flagged=false;reviewRequired=false;reviewType=null;bookingReady=false;
          priceQuery=false;packageQuery=false;serviceQuery=false;serviceQuerySource=null;details=null;
          modelPricingIntent=null;modelPricingStage=null;clinicalAcknowledgement=null;
          replyOverrideAudit.note("verified_mixed_business_review_recovery");
        }
      }
    }
    // Only a still-unresolved, independently established price needs an
    // information review. Let all special price/assessment and clinical
    // branches above complete first; never take over a staff-managed chat.
    const knownPriceReview=Boolean(unresolvedKnownPrice && !flagged&&!bookingReady&&!urgentSafety&&!keywordReason&&
       !marketingStopQuestion&&!isActiveSafetyConcern(text)&&!isExplicitStaffRequest(text)&&
       !hasClinicalMediaRisk(text)&&!approvedPricingDecision&&!staffPriceConflict&&
       !unresolvedAssessmentPrice&&!fixedAdFirstReply&&!twoTreatmentQuote&&!comboOfferDecision&&
       !repeatVisitPriceReply&&!pelvicPackageComparison&&!regularPriceReply);
    if(knownPriceReview){
      flagged=true;reviewRequired=true;reviewType="information";
      // Review the unresolved question even when an intermediate formatter
      // altered its wording. Never send a later unchecked price/booking claim.
      clinicalAcknowledgement=verifiedPendingPriceAcknowledgment(languageCheckedModelReply,unresolvedKnownPrice.treatment,mediaLanguage)
        ? languageCheckedModelReply : modelOwnedWording ? null : unresolvedKnownPrice.reply;
      modelPricingIntent={structured:true,outcome:"review_required",reviewType:"information"};
      reviewContinuationTextOnly=true;
      priceQuery=false;packageQuery=false;serviceQuery=false;serviceQuerySource=null;
      replyOverrideAudit.note("known_price_information_review");
    }
    const aftercarePlan=naturalReplyAuthority&&clinicConfig.businessType==="tcm_clinic"&&
      (!flagged||reviewRequired&&reviewType==="information")&&!bookingReady&&!approvedPricingDecision&&!keywordReason&&!urgentSafety&&
      !marketingStopQuestion&&!isActiveSafetyConcern(text)&&!hasClinicalMediaRisk(text)&&!isExplicitStaffRequest(text)
      ?require("./utils/verifiedAftercare").aftercareReviewPlan({customerText:text,faqs:clinicConfig.faqs,language:mediaLanguage}):null;
    if(aftercarePlan){
      flagged=true;reviewRequired=true;reviewType="information";clinicalAcknowledgement=null;
      modelPricingIntent={structured:true,outcome:"review_required",reviewType:"information"};
      priceQuery=false;packageQuery=false;serviceQuery=false;serviceQuerySource=null;details=null;reviewContinuationTextOnly=true;
      replyOverrideAudit.note("unconfigured_aftercare_information_review");
    }
    if (flagged && reviewRequired) {
      // The structured model category may clarify administrative intent,
      // but independently detected clinical concerns still take precedence.
      const category=modelPricingIntent?.currentRoutineClinicalVeto===true?"clinical":categorizeAiReview(text,reviewType,{trustStructuredInformation:
        naturalReplyAuthority && ((modelPricingIntent?.structured===true &&
        modelPricingIntent.outcome==="review_required" && modelPricingIntent.reviewType==="information") ||
        (languageReviewRequired && reviewType==="information"))});
      const recordedReview=await contactsRepo.setAiReviewAttention(
        contact.id, savedInbound.id,
        (knownPriceReview ? unresolvedKnownPrice.treatment + ": " + String(text||"") :
          String((category==="clinical"&&String(savedInbound.content||incoming.text||"").trim())||text||"Unanswered customer question")).slice(0,350),
        category,
        {unansweredOnly:true,reusePending:true,adAttentionOnly:category==="information" &&
          isNeutroAttentionScope(contact,clinicConfig,process.env) && !urgentSafety && !keywordReason && !isActiveSafetyConcern(text) && !isExplicitStaffRequest(text)}
      );
      // A verified pending-price acknowledgment needs no second rewrite.
      // Register the accepted provider draft only after the review is recorded.
      if(knownPriceReview && modelOwnedWording && recordedReview?.ai_review_id){
        if(!clinicalAcknowledgement && reviewCorrectionInput && replyOverrideAudit.modelCallCount()<2 &&
          (!canSendAutomatedReply||canSendAutomatedReply())){
          // The review is durable. Give the model its remaining correction
          // opportunity using only the known treatment and missing fee fact.
          try{
            const corrected=parseAiReplyResult(await modelGetReply(reviewCorrectionInput.history,{
              ...reviewCorrectionInput.options,routineReviewCorrection:"price",
              replyCorrectionContext:{reasons:["unknown_current_price"],
                routine:{priceStatus:"unknown",treatment:unresolvedKnownPrice.treatment},
                requiresInformationReview:true}
            }));
            if(acceptRoutineReviewCorrection(corrected,"price")&&
              verifiedPendingPriceAcknowledgment(corrected.text,unresolvedKnownPrice.treatment,mediaLanguage))
              clinicalAcknowledgement=corrected.text;
          }catch(error){/* No scripted fallback. The durable task stays open. */}
        }
        if(clinicalAcknowledgement)replyOverrideAudit.acceptGeneratedText(clinicalAcknowledgement);
      }
      // The durable review and fresh ownership check still precede delivery.
      if(!aftercarePlan && !knownPriceReview && !modelPricingIntent?.currentRoutinePriceReview && naturalReplyAuthority && recordedReview?.ai_review_id && !keywordReason && !urgentSafety &&
         !isActiveSafetyConcern(text) && !isExplicitStaffRequest(text) &&
         !marketingStopQuestion && !isDefiniteAppointmentCancellation(text)){
        const structuredReview=modelPricingIntent?.structured===true &&
          modelPricingIntent.outcome==="review_required" &&
          modelPricingIntent.reviewType===category && !languageReviewRequired;
        const specialtySafety=category==="clinical" &&
          (isBreastLumpConcern(text) || rm68ClinicalConcern);
        // An ordinary information review is not mandatory safety copy.
        // Do not prepend a scripted acknowledgement to a valid model reply.
        const requiredSafetyText=(specialtySafety||(!modelOwnedWording&&category==="information"))?clinicalAcknowledgement:null;
        const selected=await resolveReviewAcknowledgement({
          category,language:mediaLanguage,requireContext:!modelOwnedWording,allowGenericFallback:false,preferNaturalWording:true,modelWordingOnly:modelOwnedWording,
          context:{structuredReview,persisted:true,draft:languageCheckedModelReply,
            modelNormalDraft:acceptedSalesDecision?.structured===true&&acceptedSalesDecision.outcome==="normal"&&
              !acceptedSalesDecision.bookingReady&&!acceptedSalesDecision.priceQuery&&!acceptedSalesDecision.packageQuery&&
              !acceptedSalesDecision.serviceQuery&&!acceptedSalesDecision.details?.appointmentScheduling&&
              !acceptedSalesDecision.details?.appointmentPreference&&!acceptedSalesDecision.details?.appointmentProposal&&!languageReviewRequired,
            customerText:text,history:commercialHistory,allowCorrection:Boolean(reviewCorrectionInput),confirmedClinical:modelPricingIntent?.currentRoutineClinicalVeto===true},
          fallback:specialtySafety||!modelOwnedWording?clinicalAcknowledgement:null,requiredSafetyText,
          regenerate:reviewCorrectionInput && (!canSendAutomatedReply || canSendAutomatedReply())
            ? async()=>{
              const correctedRaw=await modelGetReply(reviewCorrectionInput.history,{
                ...reviewCorrectionInput.options,reviewReplyCorrection:category,
                reviewDraftCandidate:languageCheckedModelReply||null,
              });
              return parseAiReplyResult(correctedRaw);
            } : null,
        });
        clinicalAcknowledgement=selected.reply;
        if(["model","verified_model","corrected_model","corrected_neutral_model","neutral_model"].includes(selected.source))replyOverrideAudit.acceptGeneratedText(selected.reply);
        replyOverrideAudit.note("review_acknowledgement_"+selected.source);
      }
      if((knownPriceReview || modelPricingIntent?.currentRoutinePriceReview) && !recordedReview?.ai_review_id)
        clinicalAcknowledgement=null;
      // A durable review of one unknown fact must not suppress verified
      // independent administrative facts. Keep this text-only, with no
      // inferred appointment, price, diagnosis, or promise of media.
      let verifiedReviewFallback=false;
      if(naturalReplyAuthority&&recordedReview?.ai_review_id&&!keywordReason&&!urgentSafety&&!marketingStopQuestion&&
        !isActiveSafetyConcern(text)&&!isExplicitStaffRequest(text)&&!isDefiniteAppointmentCancellation(text)){
        const facts=require("./utils/verifiedPricingBusinessFacts").independentReviewBusinessFacts({
          customerText:text,branches:clinicConfig.branches,hours:clinicConfig.hours,language:mediaLanguage});
        const clinical=category==="clinical";
        const unclearAbbreviation=clinical&&/(?:^|\s|是|有|患)([A-Z]{3,8})(?:[。.!？?\s]|$)/u.test(String(savedInbound.content||incoming.text||text||""));
        const subsequentPriceQuestion=!clinical&&/(?:first\s*trial|首次体验|首次體驗|初次体验|初次體驗|后续|後續|之后|之後|subsequent|after|seterusnya|selepas)/iu.test(text)&&
          require("./utils/customerEnquiryEvidence").hasExplicitPriceRequest(text);
        const fallback=clinical?(unclearAbbreviation
          ?(mediaLanguage==="en"?"Could you clarify what that abbreviation means? A practitioner will need to assess suitability first.":mediaLanguage==="ms"?"Boleh jelaskan maksud singkatan itu? Kesesuaian perlu dinilai oleh pengamal terlebih dahulu.":"请问你提到的英文缩写具体指什么呢？是否适合护理需要由中医师先评估。")
          :(mediaLanguage==="en"?"Your suitability needs to be assessed by a practitioner before treatment.":mediaLanguage==="ms"?"Kesesuaian anda perlu dinilai oleh pengamal sebelum rawatan.":"是否适合护理需要由中医师先了解你的情况并评估哦。"))
          :subsequentPriceQuestion?(mediaLanguage==="en"?"The subsequent treatment package price needs confirmation from the centre.":mediaLanguage==="ms"?"Harga pakej rawatan selepas percubaan pertama perlu disahkan oleh pihak pusat.":"首次体验之后的疗程配套价格需要门店进一步确认哦。")
          :(mediaLanguage==="en"?"The remaining details need confirmation from the centre.":mediaLanguage==="ms"?"Butiran yang lain perlu disahkan oleh pihak pusat.":"其他细节需要门店进一步确认哦。");
        const specialtyClinical=clinical&&(isBreastLumpConcern(text)||rm68ClinicalConcern);
        if(aftercarePlan||(!specialtyClinical&&(facts.reply||unclearAbbreviation||
          !clinicalAcknowledgement&&subsequentPriceQuestion))){
          const originalAcknowledgement=clinicalAcknowledgement;
          const approvedAcknowledgement=replyOverrideAudit.modelAuthored(clinicalAcknowledgement||"")?clinicalAcknowledgement:null;
          const clarifiesAbbreviation=unclearAbbreviation&&/(?:缩写|縮寫|具体指|具體指|什么意思|什麼意思|abbreviation|stand for|singkatan)/iu.test(approvedAcknowledgement||"");
          const partialUnknownPrice=aftercarePlan&&require("./utils/customerEnquiryEvidence").hasExplicitPriceRequest(text)
            ?(mediaLanguage==="en"?"The price also needs confirmation from the centre.":mediaLanguage==="ms"?"Harga juga perlu disahkan oleh pihak pusat.":"收费也需要门店进一步确认哦。"):null;
          clinicalAcknowledgement=require("./utils/verifiedPricingBusinessFacts").composeIndependentReviewReply({
            candidate:approvedAcknowledgement,facts,
            fallback:[aftercarePlan?.reply||fallback,partialUnknownPrice].filter(Boolean).join("\n\n"),
            forceFallback:Boolean(aftercarePlan||unclearAbbreviation&&!clarifiesAbbreviation)});
          verifiedReviewFallback=clinicalAcknowledgement!==originalAcknowledgement;
          replyOverrideAudit.note("verified_independent_review_facts");
        }
      }
      let reviewPrice=null,reviewPriceAuthority=null;
      const fullCourseReview=naturalReplyAuthority&&category==="information"&&
        require("./utils/repeatVisitPriceReply").fullCoursePriceQuestion(text);
      if(!knownPriceReview&&category==="information"&&recordedReview?.ai_review_id&&naturalReplyAuthority&&aiPricingEnabled&&
         !keywordReason&&!urgentSafety&&!marketingStopQuestion&&!bookingReady&&!languageReviewRequired&&
         !aftercarePlan&&!acceptedStaffOffer&&!staffPriceConflict&&!rm68ClinicalConcern&&
         !isActiveSafetyConcern(text)&&!hasClinicalMediaRisk(text)&&!isExplicitStaffRequest(text)&&
         !modelPricingIntent?.currentRoutineClinicalVeto&&(modelPricingStage!=="subsequent_session"||fullCourseReview)&&
         modelPricingIntent?.promotionOption==null&&!details?.appointmentScheduling&&
         !details?.appointmentProposal&&!details?.appointmentPreference&&hasExplicitPriceRequest(text)&&
         (await readRoutineReviewEvidence())?.pendingClinicalReview===false){
        // A full-course amount is unknown even when its regular per-session
        // price is configured. Retain the durable information review and
        // send only the independently verified unit rate and qualification.
        const course=fullCourseReview&&clinicConfig.businessType==="tcm_clinic"&&
          /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName||clinicConfig.clinicName||""))
          ? resolveRegularPriceReply({customerText:text,conversationHistory:commercialHistory,
              services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,
              promotions:clinicConfig.promotions,language:mediaLanguage}):null;
        const reviewPricePlan=course?.coursePricePending
          ? {reply:course.reply,authority:require("./utils/reactivePricingAuthority").selectReactivePricingAuthority({repeatVisitPriceReply:course})}
          : require("./utils/pelvicPriceReview").resolvePelvicPriceReviewPlan({
              config:clinicConfig,history:commercialHistory,customerText:text,language:mediaLanguage});
        reviewPrice=reviewPricePlan?.reply||null;
        reviewPriceAuthority=reviewPricePlan?.authority||null;
        if(reviewPrice){
          clinicalAcknowledgement=reviewPrice;
          verifiedReviewFallback=true;
          replyOverrideAudit.note(course?.coursePricePending?"verified_course_regular_unit_review":"verified_pelvic_price_review_text_only");
        }
      }
      replyOverrideAudit.note("staff_review_"+category);
      // Only model-authored ordinary acknowledgments reach the provider.
      // Required specialty clinical guidance is deliberately retained.
      if(naturalReplyAuthority && clinicalAcknowledgement &&
        modelOwnedOutgoingDecision({config:clinicConfig,audit:replyOverrideAudit,reply:clinicalAcknowledgement,
          language:mediaLanguage,exception:Boolean(verifiedReviewFallback||urgentSafety||keywordReason||isActiveSafetyConcern(text)||
            (category==="clinical"&&(isBreastLumpConcern(text)||rm68ClinicalConcern)))})==="hold"){
        clinicalAcknowledgement=null;
        replyOverrideAudit.note("review_non_model_wording_held");
      }
      if (clinicalAcknowledgement) {
        if (clearReplyLanguageMismatch(clinicalAcknowledgement,mediaLanguage)) {
          clinicalAcknowledgement = urgentSafety
            ? fallbackHandoffReply(text, null, {urgent:true,language:mediaLanguage})
            : naturalReplyAuthority ? safeReviewFailureReply(category,mediaLanguage,{customerText:text,confirmedClinical:modelPricingIntent?.currentRoutineClinicalVeto===true}) : recordedReviewAcknowledgement(category,mediaLanguage);
        }
        if(!clinicalAcknowledgement){
          replyOverrideAudit.flush({contactId:contact.id,inboundId:savedInbound.id,original:originalModelReply,outcome:"review_required"});
          return { wasFirstMessage, keywordReason };
        }
        replyOverrideAudit.flush({contactId:contact.id,inboundId:savedInbound.id,
          original:originalModelReply,final:clinicalAcknowledgement,outcome:"review_required"});
        // A narrow, non-diagnostic acknowledgement can be sent without
        // resolving the clinical review. Re-check staff ownership after the
        // review write, then use the same guarded provider send as normal.
        const reviewOwner = await getAiOwnedContact(contact, {
          channel, from,
          reason: "TCM clinical review acknowledgment",
          inboundMessageId: savedInbound.id,
        });
        if (!reviewOwner || (canSendAutomatedReply && !canSendAutomatedReply())) {
          replyOverrideAudit.note(reviewOwner?"review_reply_cancelled_pre_send":"review_reply_owner_unavailable");
          replyOverrideAudit.flush({contactId:contact.id,inboundId:savedInbound.id,original:originalModelReply,outcome:"review_required"});
          if(reviewOwner)deferPendingCheck();
          return { wasFirstMessage, keywordReason };
        }
        const selectedReviewQuote=Boolean(reviewPrice&&clinicalAcknowledgement===reviewPrice);
        const reviewPriceCurrent=()=>Boolean(reviewPriceAuthority&&require("./utils/reactivePricingAuthority").selectedPricingFactsCurrent({
          authority:reviewPriceAuthority,promotions:clinicConfig.promotions,customerText:text,
          conversationHistory:commercialHistory,services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,
          language:mediaLanguage,inboundAt:savedInbound.created_at}));
        // The existing information review remains open if the selected
        // offer changes during the ownership or provider reservation checks.
        if(selectedReviewQuote&&!reviewPriceCurrent()){
          recordPricingStage(null,"selected_price_facts_changed","held_before_send",reviewPriceAuthority);
          replyOverrideAudit.note("selected_review_price_facts_changed");
          replyOverrideAudit.flush({contactId:contact.id,inboundId:savedInbound.id,original:originalModelReply,outcome:"review_required"});
          return {wasFirstMessage,keywordReason};
        }
        let reviewPriceChanged=false;
        responseAttempted = true;
        const reviewSend=await sendTrackedText(
          reviewOwner, clinicalAcknowledgement, "ai_reply",
          { canSend: canSendAutomatedReply, processingJobId,deferPendingCheck,
            reviewReplyToInboundMessageId: savedInbound.id,
            latePreSendCheck:selectedReviewQuote?()=>{
              reviewPriceChanged=!reviewPriceCurrent();
              return !reviewPriceChanged;
            }:null,
            onAudienceExcluded:owner=>preserveBlockedRecovery(owner,true) }
        );
        const reviewSendResult=reviewSend?.sendResult;
        if(selectedReviewQuote){
          recordPricingStage(null,reviewPriceChanged?"selected_price_facts_changed":"review_continuation_text_only",
            reviewPriceChanged?"held_before_send":reviewSendResult?.success?"verified_review_price_quoted":"text_not_accepted",reviewPriceAuthority);
          if(reviewPriceChanged)replyOverrideAudit.note("selected_review_price_facts_changed");
        }
        console.info("[Review reply delivery]",JSON.stringify({contactId:contact.id,inboundId:savedInbound.id,
          outcome:reviewSendResult?.success===true?"accepted":reviewSendResult?.cancelled?"cancelled":"not_accepted",
          reason:reviewSendResult?.code||null}));
      }
      if(!clinicalAcknowledgement && hasExplicitPriceRequest(text)){
        recordPricingStage(null,recordedReview?.ai_review_id?"staff_review_"+category:"review_unavailable","held_before_send");
      }
      if(!clinicalAcknowledgement)replyOverrideAudit.flush({contactId:contact.id,inboundId:savedInbound.id,
        original:originalModelReply,outcome:"review_required"});
      return { wasFirstMessage, keywordReason };
    } else if (flagged) {
      // Genuine takeover/safety events keep the existing strict staff pause.
      // PR #304 can safely clear this exact legacy handoff reason only after
      // an accepted staff reply and explicit Return to AI. Keep medical/safety
      // cases distinct so the normal handoff recovery never clears them.
      const handoffReason = urgentSafety || isActiveSafetyConcern(text)
        ? (keywordReason || "Medical safety concern requires staff attention.")
        : repeatVisitPriceReply?.mode === "staff_handoff"
          ? repeatVisitPriceReply.staffReason
          : "AI handed off this conversation.";
      const pausedContact = await pauseAiForHumanHandoff(
        contact.id,
        handoffReason,
        processingJobId && !secondaryContact ? {jobId:processingJobId,inboundId:savedInbound.id,
          text:fallbackHandoffReply(text,null,{urgent:urgentSafety||isActiveSafetyConcern(text),language:mediaLanguage})} : null
      );
      if (!pausedContact) return { wasFirstMessage, keywordReason };

      const pendingHandoff = await getPendingAiHandoffContact(pausedContact.id);
      if (!pendingHandoff) return { wasFirstMessage, keywordReason };
      contact = pendingHandoff;
    }

    // Explicit staff requests, complaints and safety incidents use a true
    // handoff acknowledgement. Unanswered one-off questions return above.
    const finalSendContact = flagged && !reviewRequired
      ? await getPendingAiHandoffContact(contact.id)
      : await getAiOwnedContact(contact, {
          channel,
          from,
          reason: "AI provider send",
          inboundMessageId: savedInbound.id,
        });
    if (!finalSendContact) return { wasFirstMessage, keywordReason };
    contact = finalSendContact;

    // Optional automatic pictures need a fresh clinical-review and ownership
    // check at the provider's final pre-send boundary. A new clinical review,
    // human takeover, staff reply or cancellation must stop delayed media.
    const allowOptionalMediaSend = async () => {
      if (canSendAutomatedReply && canSendAutomatedReply() !== true) return false;
      const liveOwner = await getAiOwnedContact(contact, {
        channel,
        from,
        reason: "optional automated picture",
        inboundMessageId: savedInbound.id,
      });
      return liveOwner
        ? contactsRepo.canSendAutomaticReviewMedia(liveOwner.id)
        : false;
    };

    // Run this after the final ownership read, as close as possible to the
    // tracked provider send. A native/inbox staff action marks its cancellation state
    // synchronously before any DB work, so a slow echo transaction also blocks
    // the AI instead of allowing a competing reply.
    if (
      aiCancellationKey &&
      (!aiReplyCancellation.safeToSend(aiCancellationKey, aiCancellationToken) ||
       !aiReplyCancellation.inboundMessageCanSend(savedInbound.id))
    ) {
      if(processingJobId && !responseAttempted && aiReplyCancellation.pendingEchoNeedsRetry(aiCancellationKey,aiCancellationToken,savedInbound.id)){
        throw aiReplyCancellation.deferredReplyError("AI_REPLY_PENDING_STAFF_ECHO");
      }
      console.log(
        `Skipping AI reply for ${channel}:${from} — staff activity is pending or confirmed.`
      );
      return !responseAttempted && !aiReplyCancellation.inboundMessageCanSend(savedInbound.id)
        ? { wasFirstMessage, keywordReason: null, replyTargetInvalidated: true }
        : { wasFirstMessage, keywordReason };
    }

    // Validate event scope even if the model classified this as booking-ready.
    // Independent customer service evidence, not the old campaign or an AI
    // label alone, permits an ordinary treatment to resume its own media path.
    let rm68CampaignContinuationTextOnly = false;
    let rm68RecoveredOpening = null;
    let rm68RecoveredEventCopy = null;
    let rm68BlocksBooking = false;
    if (!flagged && !marketingStopQuestion && !keywordReason && !urgentSafety &&
        !isActiveSafetyConcern(text) && !hasClinicalMediaRisk(text) &&
        !isExplicitStaffRequest(text) && !isDefiniteAppointmentCancellation(text) &&
        !fixedAdFirstReply && !staffPriceConflict &&
        clinicConfig.businessType === "tcm_clinic" &&
        /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName || clinicConfig.clinicName || ""))) {
      const verifiedNewService = campaignHasVerifiedNewService({
        history:commercialHistory,customerText:text,services:clinicConfig.services,
        serviceAliases:clinicConfig.serviceAliases,resolveService:safeServiceFromCustomer,
      });
      const campaign = campaignContinuationPolicy({
        history:commercialHistory,customerText:text,reply,verifiedNewService,language:mediaLanguage,
        branches:clinicConfig.branches,hours:clinicConfig.hours,preserveNaturalReply:resolveAiReplyAuthorityMode(clinicConfig)!=="legacy",
      });
      if (campaign) {
        replyOverrideAudit.change("campaignContinuationPolicy",reply,campaign.reply);
        reply = campaign.reply;
        rm68CampaignContinuationTextOnly=campaign.textOnly;
        if(campaign.recoveredCampaignOpening){
          rm68RecoveredOpening=campaign.reply;
          rm68RecoveredEventCopy=campaign.recoveredCampaignEventCopy;
        }
        rm68BlocksBooking=campaign.blocksBooking;
        if (rm68BlocksBooking) {
          bookingReady=false;
          if (details) details={...details,appointmentPreference:null};
        }
        if (rm68CampaignContinuationTextOnly) {
          priceQuery=false;
          packageQuery=false;
          serviceQuery=false;
          serviceQuerySource=null;
        }
      }
    }

    // Final exact-copy boundary for the single authorised, dated Meta campaign.
    // Do not let unrelated downstream text polishers rewrite its verified
    // staff-provided offer, while retaining ALL staff, safety and billing gates.
    if (!flagged && fixedAdFirstReply?.campaignKey === "neutro_breast_rm68_2026") {
      replyOverrideAudit.change("fixedAdFirstReply",reply,fixedAdFirstReply.reply);
      reply = fixedAdFirstReply.reply;
    }

    // A location-only enquiry must never depend on the model's invented
    // branch or city. Both WhatsApp senders and social channels use the
    // currently loaded single branch from Settings at the final text send.
    if (!flagged && !bookingReady && !keywordReason && !marketingStopQuestion &&
        !urgentSafety && !isActiveSafetyConcern(text) &&
        !hasClinicalMediaRisk(text) && !isExplicitStaffRequest(text) &&
        !priceQuery && !packageQuery && !serviceQuery && !fixedAdFirstReply &&
        !rm68CampaignContinuationTextOnly && !approvedPricingDecision && !rejectedModelPricing && !staffPriceConflict &&
        clinicConfig.businessType === "tcm_clinic" &&
        /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName || clinicConfig.clinicName || ""))) {
      const verifiedLocation = confirmedSingleBranchLocationAnswer({
        customerText: text, branches: clinicConfig.branches,
        language: mediaLanguage,
        resolvedLanguage: mediaLanguage,
        modelLocationOnly,
        // In Neutro's AI-led mode a factual fallback must not introduce
        // a new sales question the model did not decide to ask.
        omitInvitation: clinicConfig.aiPricingIntentMode === "enabled",
      });
      if (verifiedLocation) {
        const locationValidationOptions={allowNeutralCourtesy:naturalReplyAuthority,allowNeutralFollowUp:naturalReplyAuthority};
        const originalStatus = verifyLocationDraft(originalModelReply, verifiedLocation, locationValidationOptions);
        const finalStatus = verifyLocationDraft(reply, verifiedLocation, locationValidationOptions);
        // Preserve an independently verified final location answer, including
        // a legitimate language correction. Original draft accuracy is logged separately.
        const preserveModelLocation = finalStatus === "verified_address_only";
        console.info("[Location facts] contact=" + contact.id +
          " original=" + originalStatus + " final=" + finalStatus +
          " decision=" + (preserveModelLocation ? "preserve" : "fallback"));
        if (!preserveModelLocation){
          replyOverrideAudit.change("verifyLocationDraft",reply,verifiedLocation.reply);
          reply = verifiedLocation.reply;
        }
        reviewContinuationTextOnly = true;
        priceQuery = false;
        packageQuery = false;
        serviceQuery = false;
        serviceQuerySource = null;
      }
    }

    // For mixed price + location enquiries without an approved ordinary
    // pricing decision, reply with verified business facts and either the
    // strictly verified campaign price or a treatment clarification. Keep
    // normal approved prices on the original media-capable pricing path.
    if (!flagged && !bookingReady && !keywordReason && !marketingStopQuestion &&
        !urgentSafety && !isActiveSafetyConcern(text) &&
        !hasClinicalMediaRisk(text) && !isExplicitStaffRequest(text) &&
        clinicConfig.businessType === "tcm_clinic" &&
        /^neutro\s+sense\b/iu.test(String(clinicConfig.businessName || clinicConfig.clinicName || "")) &&
        isBusinessLocationQuestion(text) && hasExplicitPriceRequest(text) &&
        !approvedPricingDecision) {
      const verifiedMixed = administrativeReviewReply({
        customerText: text, history: commercialHistory, branches: clinicConfig.branches,
        language: mediaLanguage, services: clinicConfig.services,
        serviceAliases: clinicConfig.serviceAliases,
        promotions: clinicConfig.promotions, omitInvitation:resolveAiReplyAuthorityMode(clinicConfig)!=="legacy",
      });
      if (verifiedMixed &&
          /(?:mixed_price_location_clarification|verified_rm68_campaign|explicit_verified_price|explicit_price_needs_confirmation)/u.test(verifiedMixed.kind)) {
        const mixedReply=selectVerifiedRoutineReply({config:clinicConfig,answer:verifiedMixed,draft:reply,language:mediaLanguage});
        replyOverrideAudit.change("mixedPriceLocation",reply,mixedReply);
        reply = mixedReply;
        reviewContinuationTextOnly = true;
        priceQuery = false;
        packageQuery = false;
        serviceQuery = false;
        serviceQuerySource = null;
      }
    }

    let bookingDurationMinutes = 0;
    let appointmentCustomerHistory = [];
    let appointmentStaffHistory = [];
    let previousVerifiedSchedulingPrompt = null;
    const verifiedExistingBooking = Boolean(
      verifiedBookingForHours?.acceptedStaffOffer ||
      (verifiedBookingForHours?.appointmentAt &&
       /^(?:set|visited|booked|confirmed|scheduled)$/iu.test(
         String(verifiedBookingForHours.status || "")))
    );
    const explicitRescheduleForHours =
      /(?:改期|改时间|改時間|换到|換到|重新预约|重新預約|reschedul|move my appointment|change my appointment)/iu
        .test(String(text || ""));
    // Correct an invalid day before the Meta send AND before booking_ready.
    // Never contradict a provider/staff-verified appointment or override
    // the staff's accepted offer unless the customer asks to reschedule.
    if (staffReminderAcceptance && !flagged && !keywordReason && !urgentSafety &&
        !isActiveSafetyConcern(text) && !hasClinicalMediaRisk(text) &&
        !isExplicitStaffRequest(text) && !marketingStopQuestion) {
      // An authenticated reminder is acknowledgement-only even when CRM
      // already has a booking. Model intent flags cannot turn it into a sale.
      // Neutro AI receives the authenticated reminder before generation.
      // Legacy callers alone use a scripted acknowledgement.
      if (!naturalReplyAuthority) {
        const checked=guardAiAppointmentReply({reply,language:mediaLanguage,
          staffReminderAcceptance,receivedAt:savedInbound.created_at,now:new Date()});
        replyOverrideAudit.change("guardAiAppointmentReply",reply,checked.reply);
        reply=checked.reply;
      }
      bookingReady=false;
      priceQuery=false;packageQuery=false;serviceQuery=false;serviceQuerySource=null;
      if(details)details={...details,appointmentPreference:null,appointmentProposal:null};
    } else if (!flagged && !keywordReason && !urgentSafety &&
        !isActiveSafetyConcern(text) && !hasClinicalMediaRisk(text) &&
        !isExplicitStaffRequest(text) && !marketingStopQuestion &&
        clinicConfig.hours?.weekly &&
        (!verifiedExistingBooking || explicitRescheduleForHours)) {
      // Reuse the bounded AI snapshot: no additional Neon read or model call.
      const priorAppointmentHistory = (Array.isArray(history) ? history : [])
        .filter(item => item?.contextMessageId !== Number(savedInbound.id));
      const trustedSchedulingPrompt = (item, customerAt) => {
        const at=item?.pricingCreatedAtMs;
        const content=String(item?.content||"").replace(/^\[Verified STAFF message\] /u,"");
        return item?.role==="assistant" &&
          (item.pricingDeliveredBotMessage===true||item.pricingVerifiedStaffText===true) &&
          !item.verifiedOutboundImageUrl && Number.isFinite(at) && Number.isFinite(customerAt) &&
          at<=customerAt && customerAt-at<=36*3600000 && isVerifiedSchedulingPrompt(content)
          ? content : null;
      };
      const inboundAt = new Date(savedInbound.created_at || Date.now()).getTime();
      previousVerifiedSchedulingPrompt=trustedSchedulingPrompt(priorAppointmentHistory.at(-1),inboundAt);
      appointmentCustomerHistory = priorAppointmentHistory
        .filter(item => item?.role === "user")
        .slice(-20)
        .reverse()
        .map(item => ({
          content: typeof item.content === "string" ? item.content : "",
          // conversationStore attaches this metadata from PostgreSQL
          // non-enumerably; it never reaches the AI model.
          createdAt: item.pricingCreatedAtMs ?? null,
          verifiedSchedulingPrompt: Boolean(trustedSchedulingPrompt(priorAppointmentHistory[priorAppointmentHistory.indexOf(item)-1],item.pricingCreatedAtMs)),
        }))
        .filter(item => item.content && item.createdAt);
      appointmentStaffHistory = priorAppointmentHistory
        .filter(item => item?.role === "assistant" && item.pricingVerifiedStaffText === true)
        .slice(-20).reverse().map(item => ({
          content: String(item.content || "").replace(/^\[Verified STAFF message\] /u,""),
          createdAt: item.pricingCreatedAtMs ?? null,
        })).filter(item => item.content && item.createdAt);
      bookingDurationMinutes = durationMinutesForPackage({
        config: clinicConfig,
        customerTexts: [text, ...appointmentCustomerHistory.map(item => item.content)],
        treatment: details?.treatment || "",
      });
      const appointmentMode = ["aesthetic_clinic", "tcm_clinic"].includes(clinicConfig.businessType);
      const checkAppointment = naturalReplyAuthority ? validateNaturalAppointmentAction : appointmentMode ? guardAiAppointmentReply : guardAppointmentReply;
      const checked = checkAppointment({
        hours: clinicConfig.hours, reply, customerText: text,
        appointmentScheduling: details?.appointmentScheduling,
        preserveNaturalReply:resolveAiReplyAuthorityMode(clinicConfig)!=="legacy",
        previousVerifiedSchedulingPrompt: !priceQuery && !packageQuery && !serviceQuery ? previousVerifiedSchedulingPrompt : null,
        appointmentProposal: details?.appointmentProposal,
        recentCustomerMessages: appointmentCustomerHistory,
          recentStaffMessages: appointmentStaffHistory,
        appointmentPreference: details?.appointmentPreference || "",
        receivedAt: savedInbound.created_at || new Date(),
        now: new Date(), language: mediaLanguage,
        durationMinutes: bookingDurationMinutes,
        requireValidPreference: bookingReady,
      });
      // Validation controls booking actions, not Neutro's customer-facing
      // wording. A rejected CRM action is not a reason to ask for a date again.
      if (!naturalReplyAuthority) {
        replyOverrideAudit.change("guardAiAppointmentReply",reply,checked.reply);
        reply = checked.reply;
      }
      if (!checked.blocked && (checked.repairedPreference||checked.recoveredPreference) && !bookingReady && !rm68BlocksBooking &&
          ["aesthetic_clinic", "tcm_clinic"].includes(clinicConfig.businessType) &&
          !contact.needs_attention && !priceQuery && !packageQuery && !serviceQuery &&
          !isDefiniteAppointmentCancellation(text)) {
        const previousAssistant = (Array.isArray(history) ? history : [])
          .slice().reverse().find(item => item?.role === "assistant");
        if (canRecoverBookingReady({customerText:text,
          previousAssistantText:previousVerifiedSchedulingPrompt || (previousAssistant?.pricingDeliveredBotMessage===true && !previousAssistant.verifiedOutboundImageUrl ? previousAssistant.content : null),issue:checked.issue})) {
          bookingReady = true;
        }
      }
      if (checked.blocked) {
        bookingReady = false;
        if (details && ["closed","past","outside_hours","invalid_date","invalid_time","not_appointment","unverified_confirmation"].includes(checked.issue?.status)) {
          details = {...details, appointmentPreference:null};
        }
        console.info("[Appointment hours] blocked invalid booking or confirmation contact=" +
          contact.id + " inbound=" + savedInbound.id + " reason=" + checked.issue?.status);
      }
    }

    if ((staffPriceConflict || rejectedModelPricing) && !flagged && !bookingReady &&
        !rm68CampaignContinuationTextOnly && !repeatVisitPriceReply &&
        !marketingStopQuestion && !reviewContinuationTextOnly) {
      const beforeRejectedPricing = reply;
      // A rejected commercial action remains text-only. It need not replace
      // a safe answer to a demonstrably noncommercial question.
      if ((!naturalReplyAuthority || shouldRewriteRejectedPricingReply({
        reply, customerText: text, services: clinicConfig.services,
        serviceAliases: clinicConfig.serviceAliases,
      })) && (staffPriceConflict || !isSafeUnquotedReply(reply) ||
        !suppressConversationalRewrite(clinicConfig,replyOverrideAudit,"rejectedModelPricingClarification"))) {
        reply = staffPriceConflict
        ? (mediaLanguage === "ms"
          ? "Harga yang dikongsi sebelum ini perlu kami semak dengan pihak pusat dahulu supaya tidak beri harga yang salah ya 😊"
          : mediaLanguage === "en"
            ? "Let me check the price previously shared with our team so we don't give you the wrong amount 😊"
            : "之前同事提供的价格需要再跟门店核对一下，避免给您不准确的报价哦 😊")
        : (mediaLanguage === "ms"
          ? "Pakej atau rawatan yang mana satu anda maksudkan ya? Saya boleh semak harga yang betul 😊"
          : mediaLanguage === "en"
            ? "Which package or treatment do you mean? I can check the correct price for you 😊"
            : "请问你指的是哪一个配套或疗程呢？我帮你确认正确的价格哦 😊");
        replyOverrideAudit.change(staffPriceConflict ? "conflictingStaffPriceFallback" : "rejectedModelPricingFallback",
          beforeRejectedPricing, reply);
      }
      // Preserve only independently generated non-price guidance even when
      // another earlier guard removed it and this fallback was suppressed.
      // Never reinsert the original model draft or grant media permission.
      if (verifiedPricingNonPriceGuidance && !reply.includes(verifiedPricingNonPriceGuidance)) {
        const beforeGuidance=reply;
        reply += "\n\n"+verifiedPricingNonPriceGuidance;
        replyOverrideAudit.change("restoreVerifiedNonPriceGuidance",beforeGuidance,reply);
      }
      // Rejected pricing never authorizes stale package or result media,
      // even when the model's safe noncommercial wording is preserved.
      reviewContinuationTextOnly = true;
    }

    // A generic recovery choice is not a price request, campaign opt-in or
    // consent. Keep the current turn neutral and do not attach old media.
    if (!flagged && !bookingReady && !keywordReason && !marketingStopQuestion &&
        !urgentSafety && !isActiveSafetyConcern(text) && !hasClinicalMediaRisk(text)) {
      const breastInvitation = recoveryPromptProof && !fixedAdFirstReply
        ? recoveryBreastOfferInvitation({customerText:text,config:clinicConfig}) : null;
      if (recoveryOther || breastInvitation) {
        const beforeRecoveryReply=reply;
        reply = recoveryOther
          ? (resolveAiReplyAuthorityMode(clinicConfig)!=="legacy" && languageCheckedModelReply && reply===languageCheckedModelReply
              ? reply
              : mediaLanguage==="zh"
                ? "好的 😊 请问您想改善什么情况，或想了解哪方面的护理呢？我可以为您介绍适合的护理。"
                : safeGreetingReply(mediaLanguage))
          : breastInvitation;
        replyOverrideAudit.change(recoveryOther?"recoveryOtherFinal":"recoveryBreastOfferInvitation",beforeRecoveryReply,reply);
        reviewContinuationTextOnly=true;
        priceQuery=false;packageQuery=false;serviceQuery=false;serviceQuerySource=null;
      }
    }
    // A delivered introductory offer may have made the referent ambiguous.
    // Keep the final answer text-only and distinguish the verified free
    // assessment from paid care, without overriding a real safety/booking
    // outcome or a separately verified campaign/special price.
    if (unresolvedAssessmentPrice && !flagged && !bookingReady && !keywordReason &&
        !marketingStopQuestion && !urgentSafety && !isActiveSafetyConcern(text) &&
        !isExplicitStaffRequest(text) && !staffPriceConflict && !rm68CampaignContinuationTextOnly &&
        !repeatVisitPriceReply && !pelvicPackageComparison && !comboOfferDecision) {
      const verifiedFeeReply=selectVerifiedRoutineReply({config:clinicConfig,
        answer:{kind:"verified_assessment_fee_clarification",reply:introAssessmentPriceClarification(mediaLanguage)},
        draft:reply,language:mediaLanguage});
      reply=replyOverrideAudit.change("assessmentOrTreatmentFeeClarification",reply,verifiedFeeReply);
      reviewContinuationTextOnly = true;
      priceQuery = false;
      packageQuery = false;
      serviceQuery = false;
      serviceQuerySource = null;
    }
    // Campaign-specific final language validation, including downstream overrides.
    if (!flagged && !bookingReady && (rm68CampaignContinuationTextOnly || reviewContinuationTextOnly || fixedAdFirstReply?.campaignKey === "neutro_breast_rm68_2026") &&
        clearReplyLanguageMismatch(reply,mediaLanguage)) {
      const beforeFinalLanguage=reply;
      const verifiedRoutineLanguage=resolveAiReplyAuthorityMode(clinicConfig)!=="legacy" ?
        recoverVerifiedRoutineLanguageReply({config:clinicConfig,customerText:text,language:mediaLanguage,
          flagged,bookingReady,keywordReason,urgentSafety,marketingStopQuestion,fixedAdFirstReply,
          allowMixedPrice:!staffPriceConflict&&!rejectedModelPricing&&!unresolvedAssessmentPrice&&!repeatVisitPriceReply&&
            !pelvicPackageComparison&&!twoTreatmentQuote&&!comboOfferDecision&&!rm68CampaignContinuationTextOnly,
          approvedPricingDecision,conversationHistory:commercialHistory}) : null;
      reply = (fixedAdFirstReply?.campaignKey === "neutro_breast_rm68_2026" ? fixedAdFirstReply.reply : null) ||
        campaignContextReply({history:commercialHistory,customerText:text,language:mediaLanguage,preserveNaturalReply:resolveAiReplyAuthorityMode(clinicConfig)!=="legacy"}) ||
        verifiedRoutineLanguage?.reply ||
        (mediaLanguage==="ms" ? "Pihak pusat perlu mengesahkan maklumat ini dahulu 😊" :
          mediaLanguage==="zh" ? "这项资料需要由门店确认哦 😊" : "The clinic needs to confirm this first 😊");
      if(verifiedRoutineLanguage?.needsReview && reply===verifiedRoutineLanguage.reply){
        try{await contactsRepo.setAiReviewAttention(contact.id,savedInbound.id,String(text||"").slice(0,350),"information",{unansweredOnly:true,adAttentionOnly:isNeutroAttentionScope(contact,clinicConfig,process.env)&&!urgentSafety&&!keywordReason&&!isActiveSafetyConcern(text)&&!isExplicitStaffRequest(text)});}
        catch(error){console.warn("[Reply language] mixed enquiry review unavailable",error?.code||"unknown");}
      }
      replyOverrideAudit.change("finalLanguageFallback",beforeFinalLanguage,reply);
    }
    // A verified isolated amount request must not be replaced by a later
    // appointment reminder. Clinical history never grants permission to send
    // sales artwork; the existing pending-review media checks remain intact.
    if (approvedPricingDecision?.source === "customer_engaged_single_offer" &&
        !flagged && !bookingReady && !urgentSafety && !keywordReason && !marketingStopQuestion &&
        !isActiveSafetyConcern(text) && !isExplicitStaffRequest(text) && !hasClinicalMediaRisk(text) &&
        !staffPriceConflict && !rejectedModelPricing && !unresolvedAssessmentPrice &&
        !rm68CampaignContinuationTextOnly && !fixedAdFirstReply && !repeatVisitPriceReply &&
        !pelvicPackageComparison && !twoTreatmentQuote && !comboOfferDecision && !recoveryOther) {
      const clinicalHistory=approvedPricingDecision.clinicalHistory===true;
      const currentPriceValid=revalidateEngagedPriceDecision({decision:approvedPricingDecision,
        promotions:clinicConfig.promotions,customerText:text,conversationHistory:engagedPriceHistory});
      if(!currentPriceValid){
        const before=reply;
        reply=mediaLanguage==="ms" ? "Harga promosi terkini perlu disahkan oleh pihak pusat dahulu ya 😊" :
          mediaLanguage==="en" ? "Our centre needs to confirm the current promotional price first 😊" :
          "目前的优惠价格需要由门店重新确认哦 😊";
        if(clinicalHistory)reply+=mediaLanguage==="ms" ? "\n\nKesesuaian rawatan masih perlu dinilai oleh pengamal." :
          mediaLanguage==="en" ? "\n\nTreatment suitability still needs to be assessed by the practitioner." :
          "\n\n是否适合进行护理仍需由中医师评估哦。";
        reviewContinuationTextOnly=true;
        priceQuery=false;packageQuery=false;serviceQuery=false;serviceQuerySource=null;
        replyOverrideAudit.change("verifiedEngagedPriceExpiredOrChanged",before,reply);
      } else {
      const firstTrialQuote=approvedPricingDecision.prices.length===1 &&
        clinicConfig.promotions.some(p=>p.linkedService===approvedPricingDecision.treatment &&
          p.sendOnPriceQuery===true && /\bfirst[\s-]*trial\b/iu.test(p.name||""));
      const completeQuote=Boolean((verifiedEngagedPricingReply===reply ||
        preserveVerifiedModelQuote({reply,treatment:approvedPricingDecision.treatment,
          prices:approvedPricingDecision.prices,firstTrialQuote})) &&
        finalApprovedQuoteStatus(reply,approvedPricingDecision,{promotions:clinicConfig.promotions,
          services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases})==="quoted");
      // Text-only delivery restricts media, not the wording of an already
      // verified quote. Do not reconstruct that quote just because media
      // was suppressed. Required clinical qualifications still take priority.
      if (clinicalHistory || (!naturalReplyAuthority && reviewContinuationTextOnly) || !completeQuote) {
        const checked=ensureVerifiedPriceReply({customerText:text,reply:" "+approvedPricingDecision.treatment,
          treatment:approvedPricingDecision.treatment,pricingDecision:approvedPricingDecision,
          priceRequested:true,priceOnlyResponse:true,services:clinicConfig.services,
          serviceAliases:clinicConfig.serviceAliases,promotions:clinicConfig.promotions,
          resultMedia:clinicConfig.resultMedia,conversationHistory:engagedPriceHistory,language:mediaLanguage});
        const before=reply;
        reply=checked.reply;
        if(clinicalHistory) {
          reply += mediaLanguage==="ms" ? "\n\nHarga ini bukan pengesahan kesesuaian rawatan. Pihak pusat perlu menilai kesesuaian dahulu." :
            mediaLanguage==="en" ? "\n\nThis is the price only. The practitioner still needs to assess whether the treatment is suitable for you." :
            "\n\n以上只是疗程收费，是否适合进行护理仍需由中医师评估哦。";
          reviewContinuationTextOnly=true;
        }
        replyOverrideAudit.change("verifiedEngagedPriceContinuity",before,reply);
      }
      // Distinguish the configured complimentary introduction from the
      // verified paid care amounts when the last message mentioned it.
      const lastOffer = engagedPriceHistory.at(-2);
      if(clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled===true &&
          lastOffer?.role==="assistant" && lastOffer.pricingDeliveredBotMessage===true &&
          /(?:体态评估|體態評估|posture assessment|penilaian postur)/iu.test(String(lastOffer.content||"")) &&
          /(?:体验|體驗|experience|pengenalan)/iu.test(String(lastOffer.content||"")) &&
          !/(?:免费|免費|\bfree\b|complimentary|percuma)/iu.test(reply) &&
          approvedPricingDecision.prices.every(p=>containsApprovedPriceAmount(reply,{prices:[p]}))){
        reply += mediaLanguage==="ms" ? "\n\nPenilaian postur 1-ke-1 + sesi pengenalan adalah percuma; harga di atas adalah untuk pakej rawatan berbayar." :
          mediaLanguage==="en" ? "\n\nThe 1-on-1 posture assessment + introductory experience is complimentary; the prices above are for the paid treatment packages." :
          "\n\n1对1体态评估 + 体验是免费的哦，以上是正式付费护理配套的价格。";
      }
      // Restore only the commercial action for the verified price answer.
      // The live ownership, pending-review, text acceptance, duplicate and
      // provider gates still run. Do not restore optional result pictures.
      if (!clinicalHistory && approvedPricingDecision.prices.every(p=>containsApprovedPriceAmount(reply,{prices:[p]})) &&
          !clearReplyLanguageMismatch(reply,mediaLanguage)) {
        reviewContinuationTextOnly=false;
        priceQuery=true;packageQuery=false;serviceQuery=false;serviceQuerySource=null;
      }
      }
    }
    // Restore the verified result-image price if a later formatter replaced it.
    // Returning current offers and delivered clarification selections share
    // the same final protection; only an already approved, current quote
    // may supersede an unrelated conversational formatter.
    if(["customer_delivered_result_price","customer_returning_current_offer",
        "customer_current_offer_clarification"].includes(approvedPricingDecision?.source) &&
       !flagged&&!reviewRequired&&!bookingReady&&!urgentSafety&&!keywordReason&&!marketingStopQuestion&&
       !isActiveSafetyConcern(text)&&!hasClinicalMediaRisk(text)&&!isExplicitStaffRequest(text)&&
       !staffPriceConflict&&!rejectedModelPricing&&!unresolvedAssessmentPrice&&!rm68CampaignContinuationTextOnly&&
       !fixedAdFirstReply&&!repeatVisitPriceReply&&!pelvicPackageComparison&&!twoTreatmentQuote&&!comboOfferDecision&&!recoveryOther){
      const before=reply, at=Date.now();
      const opts={promotions:clinicConfig.promotions,services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,now:at};
      if(approvedPackagePricesCurrent(approvedPricingDecision,clinicConfig.promotions,at)){
        if(finalApprovedQuoteStatus(reply,approvedPricingDecision,opts)!=="quoted"){
          reply=ensureVerifiedPriceReply({...opts,customerText:text,reply:approvedPricingDecision.treatment,
            treatment:approvedPricingDecision.treatment,pricingDecision:approvedPricingDecision,
            priceRequested:true,priceOnlyResponse:true,resultMedia:clinicConfig.resultMedia,
            conversationHistory:commercialHistory,language:mediaLanguage}).reply;
        }
        if(finalApprovedQuoteStatus(reply,approvedPricingDecision,opts)==="quoted"&&!clearReplyLanguageMismatch(reply,mediaLanguage)){
          reviewContinuationTextOnly=false;priceQuery=true;packageQuery=false;serviceQuery=false;serviceQuerySource=null;
        }else reviewContinuationTextOnly=true;
      }else{
        reply=mediaLanguage==="ms"?"Harga promosi terkini perlu disahkan oleh pihak pusat dahulu ya 😊":
          mediaLanguage==="en"?"Our centre needs to confirm the current promotional price first 😊":"目前的优惠价格需要由门店重新确认哦 😊";
        reviewContinuationTextOnly=true;priceQuery=false;packageQuery=false;
      }
      replyOverrideAudit.change(approvedPricingDecision.source==="customer_delivered_result_price"
        ? "verifiedDeliveredResultPriceContinuity" : "verifiedCurrentOfferPriceContinuity",before,reply);
    }
    // Final append-only recovery: a later verified price formatter may have
    // discarded an earlier address or hours answer. Do not alter commercial
    // authorization, clinical review, exact campaign openings or bookings.
    if(naturalReplyAuthority&&approvedPricingDecision&&containsApprovedPriceAmount(reply,approvedPricingDecision)&&
      !flagged&&!bookingReady&&!keywordReason&&!urgentSafety&&!marketingStopQuestion&&
      !isActiveSafetyConcern(text)&&!hasClinicalMediaRisk(text)&&!isExplicitStaffRequest(text)&&
      !staffPriceConflict&&!rejectedModelPricing&&!rm68CampaignContinuationTextOnly&&!reviewContinuationTextOnly&&!fixedAdFirstReply){
      const beforeFacts=reply;
      reply=appendRequestedBusinessFacts({customerText:text,reply,language:mediaLanguage,branches:clinicConfig.branches,hours:clinicConfig.hours,preserveVerifiedSchedule:naturalReplyAuthority});
      replyOverrideAudit.change("finalRequestedBusinessFacts",beforeFacts,reply);
    }
    let validatedOrdinaryQuote=null;
    // Check final commercial text before any provider submission. Do not
    // reselect intent or override independently authorized special replies.
    if (approvedPricingDecision?.prices?.length && pricingAuthorityRequired &&
        !flagged && !bookingReady && !urgentSafety && !keywordReason && !marketingStopQuestion &&
        !isActiveSafetyConcern(text) && !hasClinicalMediaRisk(text) && !isExplicitStaffRequest(text) &&
        !staffPriceConflict && !rejectedModelPricing && !unresolvedAssessmentPrice &&
        !reviewContinuationTextOnly && !rm68CampaignContinuationTextOnly && !fixedAdFirstReply &&
        !repeatVisitPriceReply && !pelvicPackageComparison && !twoTreatmentQuote && !comboOfferDecision) {
      const before=reply;
      const quoteContext={promotions:clinicConfig.promotions,services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases};
      const at=Date.now();
      const current=approvedPackagePricesCurrent(approvedPricingDecision,clinicConfig.promotions,at);
      const status=current?finalApprovedQuoteStatus(reply,approvedPricingDecision,{...quoteContext,now:at}):"stale";
      validatedOrdinaryQuote={decision:approvedPricingDecision,promotions:clinicConfig.promotions,reply,current,status,at};
      if (!current || status==="unverified") {
        const safeText=mediaLanguage==="ms" ? "Harga promosi terkini perlu disahkan oleh pihak pusat dahulu ya 😊" :
          mediaLanguage==="en" ? "Our centre needs to confirm the current promotional price first 😊" :
          "目前的优惠价格需要由门店重新确认哦 😊";
        // Repair only the verified commercial answer. Never restore the
        // original unverified model draft after downstream safety checks.
        const repaired=current?ensureVerifiedPriceReply({
          customerText:text,reply:approvedPricingDecision.treatment,treatment:approvedPricingDecision.treatment,
          pricingDecision:approvedPricingDecision,priceRequested:true,priceOnlyResponse:true,
          services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,
          promotions:clinicConfig.promotions,resultMedia:clinicConfig.resultMedia,
          conversationHistory:commercialHistory,language:mediaLanguage,aiFirstReplyAuthority:true,
        }).reply:null;
        const repairedValid=repaired && finalApprovedQuoteStatus(repaired,approvedPricingDecision,quoteContext)==="quoted";
        reply=appendRequestedBusinessFacts({customerText:text,
          reply:[repairedValid?repaired:safeText,verifiedPricingNonPriceGuidance].filter(Boolean).join("\n\n"),
          language:mediaLanguage,branches:clinicConfig.branches,hours:clinicConfig.hours,preserveVerifiedSchedule:naturalReplyAuthority});
        if(!repairedValid){
          reviewContinuationTextOnly=true;
          priceQuery=false;packageQuery=false;serviceQuery=false;serviceQuerySource=null;
        }
        replyOverrideAudit.change(current?"finalApprovedQuoteCorrection":"finalApprovedPackageChanged",before,reply);
      }
    }
    // Check the text after all transformations. An earlier draft may contain
    // rejected commercial or clinical claims, so never restore it wholesale.
    if (clearReplyLanguageMismatch(reply, mediaLanguage)) {
      const beforeFinalLanguage = reply;
      let preserveRecoveredPricingMedia=false;
      if (flagged) {
        reply = fallbackHandoffReply(text, null, {urgent:urgentSafety || isActiveSafetyConcern(text),language:mediaLanguage});
      } else {
        const verifiedRoutineLanguage = resolveAiReplyAuthorityMode(clinicConfig)!=="legacy" ? recoverVerifiedRoutineLanguageReply({config:clinicConfig,
          customerText:text,language:mediaLanguage,flagged,bookingReady,keywordReason,urgentSafety,marketingStopQuestion,fixedAdFirstReply,
          allowMixedPrice:!staffPriceConflict&&!rejectedModelPricing&&!unresolvedAssessmentPrice&&!repeatVisitPriceReply&&
            !pelvicPackageComparison&&!twoTreatmentQuote&&!comboOfferDecision&&!rm68CampaignContinuationTextOnly,
          approvedPricingDecision,conversationHistory:commercialHistory}) : null;
        reply = verifiedRoutineLanguage?.reply || finalReplyLanguageFallback(mediaLanguage, {bookingReady});
        // Preserve a pre-existing media-capable commercial turn only when
        // the fully localized reconstructed quote passes the same final
        // authority. Never clear an earlier review or special-case veto.
        preserveRecoveredPricingMedia=Boolean(verifiedRoutineLanguage?.verifiedQuote &&
          !verifiedRoutineLanguage.needsReview && pricingAuthorityRequired && approvedPricingDecision &&
          !reviewContinuationTextOnly && !rm68CampaignContinuationTextOnly && !reviewRequired &&
          !bookingReady && !flagged && !keywordReason && !urgentSafety && !marketingStopQuestion &&
          !staffPriceConflict && !rejectedModelPricing && !unresolvedAssessmentPrice && !fixedAdFirstReply &&
          !repeatVisitPriceReply && !pelvicPackageComparison && !twoTreatmentQuote && !comboOfferDecision &&
          finalizePricingMediaAuthority({authorityRequired:true,approvedDecision:approvedPricingDecision,
            reply,promotions:clinicConfig.promotions,services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases}).reason===null);
        if (!bookingReady && (verifiedRoutineLanguage?.needsReview ||
             (!verifiedRoutineLanguage && resolveAiReplyAuthorityMode(clinicConfig)==="legacy"))) {
          try {
            await contactsRepo.setAiReviewAttention(contact.id,savedInbound.id,
              String(text || "Reply language mismatch").slice(0,350),"information",{unansweredOnly:true,adAttentionOnly:isNeutroAttentionScope(contact,clinicConfig,process.env)&&!urgentSafety&&!keywordReason&&!isActiveSafetyConcern(text)&&!isExplicitStaffRequest(text)});
          } catch (error) {
            console.warn("[Reply language] final mismatch review unavailable contact=" + contact.id,error?.code || "unknown");
          }
        }
      }
      priceQuery=preserveRecoveredPricingMedia;packageQuery=false;serviceQuery=false;serviceQuerySource=null;
      if(!preserveRecoveredPricingMedia)reviewContinuationTextOnly=true;
      replyOverrideAudit.change("finalOutgoingLanguageMismatch",beforeFinalLanguage,reply);
    }
    if(!flagged&&!reviewRequired&&!bookingReady&&!urgentSafety&&!keywordReason&&!marketingStopQuestion){
      if(fixedAdFirstReply&&!fixedAdFirstReply.campaignKey){
        const refreshed=verifiedAdOpeningUnavailable?{status:"unavailable"}:
          refreshVerifiedAdOpening({opening:fixedAdFirstReply,config:clinicConfig.adFirstReply,
            services:clinicConfig.services,language:mediaLanguage});
        if(refreshed.status==="unavailable"){
          reply=replyOverrideAudit.change("currentAdOpeningUnavailable",reply,safeGreetingReply(mediaLanguage));
          verifiedAdOpeningUnavailable=true;
          reviewContinuationTextOnly=true;
          priceQuery=false;packageQuery=false;serviceQuery=false;serviceQuerySource=null;
          details={...details,treatment:null};
        }else if(refreshed.status==="updated"){
          reply=replyOverrideAudit.change("currentAdOpeningUpdated",reply,refreshed.opening.reply);
          fixedAdFirstReply=refreshed.opening;
          priceQuery=false;packageQuery=false;
        }
      }
      const previousEventCopy=fixedAdFirstReply?.campaignKey==="neutro_breast_rm68_2026"
        ?fixedAdFirstReply.reply:rm68RecoveredEventCopy;
      if(previousEventCopy){
        const refreshed=refreshCampaignOpening({reply,previousEventCopy,now:Date.now(),language:mediaLanguage});
        if(refreshed.changed){
          const recovered=reply===rm68RecoveredOpening;
          reply=replyOverrideAudit.change("currentCampaignOpening",reply,refreshed.reply);
          if(fixedAdFirstReply?.campaignKey==="neutro_breast_rm68_2026")
            fixedAdFirstReply={...fixedAdFirstReply,reply:refreshed.eventCopy};
          if(recovered)rm68RecoveredOpening=reply;
          if(refreshed.expired){
            reviewContinuationTextOnly=true;
            priceQuery=false;packageQuery=false;serviceQuery=false;serviceQuerySource=null;
          }
        }
      }
    }
    // Validate the final text after any other processing. A failed model
    // correction is held for staff, not replaced with a scripted response.
    if(naturalReplyAuthority&&resolveAiReplyAuthorityMode(clinicConfig)==="legacy"&&!flagged&&!keywordReason&&!urgentSafety&&!marketingStopQuestion&&
      (naturalAppointmentReplyConflict(reply,appointmentTurnContext,details||{})||
      unsupportedSlotLimitClaim(reply,text,(Array.isArray(history)?history:[]).filter(item=>item?.role==="assistant"&&item.pricingVerifiedStaffText===true),new Date(savedInbound.created_at||Date.now())))){
      const recorded=await contactsRepo.setAiReviewAttention(contact.id,savedInbound.id,String(text||"").slice(0,350),"information",{unansweredOnly:true,adAttentionOnly:true});
      // A database failure propagates to the normal inbound recovery path.
      // A null review ID may also mean staff took over or already answered.
      replyOverrideAudit.note(recorded?.ai_review_id?"appointment_claim_held_for_staff":"appointment_claim_review_not_created");
      replyOverrideAudit.flush({contactId:contact.id,inboundId:savedInbound.id,original:originalModelReply,outcome:"review_required"});
      return {wasFirstMessage,keywordReason};
    }
    // Do not ask for a booking after a newer explicit price question.
    // Restrict the lookup to a normal scope-selection reply with an optional
    // final invitation. Preserve any preceding facts; the newer durable
    // inbound will be answered independently by the existing reply queue.
    if(naturalReplyAuthority&&!flagged&&!reviewRequired&&!bookingReady&&!keywordReason&&!urgentSafety&&
      !marketingStopQuestion&&!approvedPricingDecision&&!priceQuery&&!packageQuery&&!serviceQuery&&!fixedAdFirstReply&&
      !require("./utils/customerEnquiryEvidence").hasExplicitPriceRequest(text)&&
      !require("./utils/currentOfferEnquiry").isCurrentOfferEnquiry(text)&&
      !reviewContinuationTextOnly&&!wasFirstMessage&&!details?.appointmentScheduling&&
      !details?.appointmentProposal&&!details?.appointmentPreference&&!hasClinicalMediaRisk(text)){
      const parts=optionalInviteParts({reply,customerText:text,history:commercialHistory});
      if(parts){
        let newerText=null;
        try{newerText=await messagesRepo.getNewerCustomerText(contact.id,savedInbound.id);}
        catch(error){console.warn("[Optional invite] newer inbound unavailable",error?.code||"unknown");}
        const superseded=supersededOptionalInvite({parts,newerText});
        if(superseded){
          reply=replyOverrideAudit.change("supersededOptionalAppointmentInvite",reply,superseded.reply);
          if(!reply){
            replyOverrideAudit.flush({contactId:contact.id,inboundId:savedInbound.id,original:originalModelReply,final:reply,outcome:"no_reply"});
            return {wasFirstMessage,keywordReason};
          }
        }
      }
    }
    // A delayed acknowledgement must not interrupt a newer pricing enquiry.
    if(naturalReplyAuthority&&typeof reply==="string"&&typeof text==="string"&&!flagged&&!bookingReady&&!reviewRequired&&!priceQuery&&!packageQuery&&!keywordReason&&!urgentSafety&&
       /^(?:ok(?:ay)?|thanks?|谢谢)[.!。！ ]*$/iu.test(text.trim())&&
       /^(?:no problem|you.re welcome|ok(?:ay)?|不客气|好的)[.!。！ 😊]*$/iu.test(reply.trim())){
      const newer=await messagesRepo.getNewerCustomerText(contact.id,savedInbound.id).catch(error=>{
        console.warn("[Pricing] Unable to check for a newer question",error?.code||"unknown");
        return null;
      });
      if(newer&&require("./utils/customerEnquiryEvidence").hasExplicitPriceRequest(newer)){
        replyOverrideAudit.note("acknowledgement_superseded_by_price");
        return {wasFirstMessage,keywordReason};
      }
    }
    // A later text cleanup can remove the substance of an otherwise valid
    // draft. Do not send an emoji or empty heading as a completed answer.
    if(naturalReplyAuthority&&resolveAiReplyAuthorityMode(clinicConfig)==="legacy"&&!flagged&&!reviewRequired&&!bookingReady&&!keywordReason&&!urgentSafety&&!marketingStopQuestion&&
      isIncompleteAnswer(reply,text)){
      await contactsRepo.setAiReviewAttention(contact.id,savedInbound.id,String(text||"").slice(0,350),"information",{unansweredOnly:true,adAttentionOnly:true});
      replyOverrideAudit.note("incompleteFinalAnswerStaffReview");
      replyOverrideAudit.flush({contactId:contact.id,inboundId:savedInbound.id,original:originalModelReply,outcome:"review_required"});
      return {wasFirstMessage,keywordReason};
    }
    async function applyValidatedBookingReady(){
      if(!bookingReady)return null;
      try {
        return await markBookingReadyForContact(contact.id, savedInbound.id, {
          details:sanitizeRm68BookingReadyDetails({
            details,customerText:text,history,channel,clinicConfig,
          }),
          // A genuinely new request to move an existing booking must still
          // reach staff even when the CRM records the old slot as confirmed.
          customerText: text,
          receivedAt: savedInbound.created_at || new Date(),
          durationMinutes: bookingDurationMinutes,
          recentCustomerMessages: appointmentCustomerHistory,
          recentStaffMessages: appointmentStaffHistory,
          previousVerifiedSchedulingPrompt: !priceQuery && !packageQuery && !serviceQuery ? previousVerifiedSchedulingPrompt : null,
          allowReschedule: /(?:改期|改时间|改時間|换去|换到|換去|換到|重新预约|重新預約|调整时间|調整時間|reschedul|change\s+(?:my\s+)?(?:appointment|date|time|slot)|move\s+(?:my\s+)?appointment|ubah\s+(?:temujanji|masa)|tukar\s+(?:temujanji|masa))/iu.test(String(text || "")),
        });
      } catch (bookingOutcomeErr) {
        console.error(
          `Failed to apply booking-ready outcome for contact ${contact.id}:`,
          bookingOutcomeErr
        );
        return null;
      }
    }

    // One final authorship check, after existing factual/action guards.
    // Never restore a draft rejected by those guards. An operator-approved
    // opening, genuine handoff or mandatory opt-out message is not an AI
    // conversation rewrite. All other changed wording is model-owned.
    const reactivePricing=require("./utils/reactivePricingAuthority");
    var reactivePricingAuthority=naturalReplyAuthority?reactivePricing.selectReactivePricingAuthority({
      approvedDecision:approvedPricingDecision,comboOfferDecision,twoTreatmentQuote,
      pelvicPackageComparison,repeatVisitPriceReply}):null;
    // Offer validity and fallback eligibility are different questions.
    // An unavailable fallback never authorizes the original stale text.
    const currentPricingInputs=()=>({
      authority:reactivePricingAuthority,customerText:text,conversationHistory:commercialHistory,
      services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,
      promotions:clinicConfig.promotions,language:mediaLanguage,inboundAt:savedInbound.created_at,
      approvedRegularDecision:typeof selectedPricingApproval!=="undefined"?selectedPricingApproval.decision:null});
    const currentSelectedPriceFacts=()=>reactivePricing.selectedSpecialPriceCurrent(currentPricingInputs());
    const contextualDiscussionCurrent=outbound=>{
      if(typeof contextualPriceDiscussion==="undefined"||!contextualPriceDiscussion)return true;
      const fresh=discussionPolicy.resolveContextualPriceDiscussion({
        config:clinicConfig,history:commercialHistory,customerText:text,parsed:acceptedSalesDecision});
      // Re-check the exact current offered amount and regular-rate authority
      // (including expiry) immediately before provider reservation.
      return Boolean(fresh&&fresh.treatment===contextualPriceDiscussion.treatment&&
        fresh.offer===contextualPriceDiscussion.offer&&fresh.normal===contextualPriceDiscussion.normal&&
        discussionPolicy.validateContextualPriceDiscussion(outbound,fresh,clinicConfig));
    };
    const currentOutboundPriceFacts=outbound=>{
      // The existing stale ordinary-offer acknowledgement is allowed, but
      // no currency claim may escape if its approved terms have changed.
      const factsCurrent=reactivePricing.selectedPricingFactsCurrent(currentPricingInputs())||
        (reactivePricingAuthority?.kind==="ordinary"&&!require("./utils/myrAmountClaims").monetaryClaims(outbound).length);
      return contextualDiscussionCurrent(outbound)&&factsCurrent&&(!currentOrdinaryBusinessFacts||currentOrdinaryBusinessFacts())&&(!specialBusinessReply||reactivePricing.specialPricingDraftMatches({
        ...currentPricingInputs(),draft:outbound,branches:clinicConfig.branches,hours:clinicConfig.hours}));
    };
    const holdChangedPrice=async()=>{
      if(canSendAutomatedReply&&!canSendAutomatedReply())return;
      recordPricingStage(null,"selected_price_facts_changed","held_before_send");
      await contactsRepo.setAiReviewAttention(contact.id,savedInbound.id,String(text||"").slice(0,350),
        "information",{unansweredOnly:true,adAttentionOnly:true});
      replyOverrideAudit.note("selected_price_facts_changed");
      replyOverrideAudit.flush({contactId:contact.id,inboundId:savedInbound.id,original:originalModelReply,outcome:"review_required"});
    };
    if(naturalReplyAuthority&&!flagged&&!urgentSafety&&!keywordReason&&!marketingStopQuestion){
      if(!currentSelectedPriceFacts()){
        await holdChangedPrice();
        return {wasFirstMessage,keywordReason};
      }
      const reference=reply;
      const quoteContext={promotions:clinicConfig.promotions,services:clinicConfig.services,
        serviceAliases:clinicConfig.serviceAliases};
      const priceDecision=reactivePricingAuthority?.kind==="ordinary"?reactivePricingAuthority.decision:null;
      const expectedQuote=priceDecision?finalApprovedQuoteStatus(reference,priceDecision,quoteContext):null;
      const livePrice=priceDecision&&approvedPackagePricesCurrent(priceDecision,clinicConfig.promotions,Date.now());
      const businessFacts=require("./utils/verifiedPricingBusinessFacts");
      // The selected verified price already establishes the treatment.
      // Resolve all requested administrative facts once against that scope;
      // a generic-only phrase parser must not veto a named AI-approved quote.
      const mixedBusiness=businessFacts.splitPriceBusinessQuestion(text,priceDecision?{
        approvedTreatment:priceDecision.treatment,services:clinicConfig.services,
        serviceAliases:clinicConfig.serviceAliases}:undefined);
      const mixedPriceLocation=mixedBusiness?.locationText?mixedBusiness:null;
      const mixedPriceHours=mixedBusiness?.hoursText?mixedBusiness:null;
      // Extending the existing fallback to a named question is not clearance
      // of an unresolved clinical task. Only read evidence for the new scope.
      const namedBusinessReviewClear=!mixedBusiness?.approvedNamed||
        (typeof readRoutineReviewEvidence==="function"&&(await readRoutineReviewEvidence())?.pendingClinicalReview===false);
      var currentOrdinaryBusinessFacts;
      const unverifiedOfferLocation=!priceDecision?businessFacts.splitUnverifiedOfferLocationQuestion(text):null;
      const locationFacts=confirmedSingleBranchLocationAnswer({customerText:mixedPriceLocation?.locationText||unverifiedOfferLocation?.locationText||text,branches:clinicConfig.branches,
        language:mediaLanguage,resolvedLanguage:mediaLanguage,omitInvitation:true,
        modelLocationOnly:!priceDecision&&((typeof modelLocationOnly!=="undefined"&&modelLocationOnly)||
          replyOverrideAudit.correctionReasons().includes("verifyLocationDraft"))});
      const hoursFacts=confirmedBusinessHoursAnswer({customerText:mixedPriceHours?.hoursText||text,hours:clinicConfig.hours,language:mediaLanguage});
      // A changed offer is not permission to quote the old price, but the
      // model may independently acknowledge that the current fee is unknown.
      // Keep mixed, clinical and special-offer turns on their stricter path.
      const staleOrdinaryQuote=Boolean(priceDecision&&!livePrice&&!bookingReady&&
        !priceDecision.clinicalHistory&&!priceDecision.pendingClinicalContinuation&&
        !twoTreatmentQuote&&!comboOfferDecision&&!pelvicPackageComparison&&!repeatVisitPriceReply&&
        !fixedAdFirstReply&&!verifiedPricingNonPriceGuidance&&!locationFacts&&!hoursFacts&&
        !isBusinessLocationQuestion(text)&&!require("./utils/verifiedPricingBusinessFacts").standaloneBusinessHoursQuestion(text)&&
        !hasClinicalMediaRisk(text)&&!isActiveSafetyConcern(text)&&!isExplicitStaffRequest(text));
      // Only the upstream approved current-turn price decision supplies
      // commercial authority. The live priceQuery flag can still revoke
      // permission after approval (review, booking or other later veto).
      // Do not re-read the model's raw package, treatment or intent fields.
      const approvedPriceIntent=Boolean(priceDecision&&
        (["price","package_options"].includes(priceDecision.type)&&(priceQuery||packageQuery)));
      const approvedOrdinaryRequest=Boolean(aiPricingMode==="enabled"&&approvedPriceIntent&&
        !["customer_concern_both","confirmed_prior_quote"].includes(priceDecision.source));
      // An independently approved price enquiry does not become a booking
      // just because the model carried forward appointment metadata. Actual
      // customer scheduling evidence and the final appointment guard still win.
      const currentAppointmentFacts=require("./utils/appointmentHoursGuard").appointmentTurnFacts(appointmentTurnContext);
      const currentPriceEvidence=require("./utils/customerEnquiryEvidence");
      const additionalPriceQuestion=require("./utils/verifiedPriceReply").hasAdditionalPriceFallbackQuestion(text);
      const selectedSpecialKind=reactivePricingAuthority?.kind;
      const specialQuestions=(["combo","pelvic","two_treatments"].includes(selectedSpecialKind)||
        selectedSpecialKind==="subsequent"&&["regular_quote","trial_scope"].includes(reactivePricingAuthority.decision.mode))
        ?reactivePricing.splitSelectedSpecialQuestions(text,{allowTiming:selectedSpecialKind==="combo"}):null;
      var specialBusinessReply=Boolean(specialQuestions?.location||specialQuestions?.hours);
      // Only a single bounded enquiry qualifies. A compound turn must keep all its answer obligations.
      const singleFallbackQuestion=String(text||"").normalize("NFKC").trim().replace(/[?？!！。\.]+$/u,"");
      const standaloneFallbackQuestion=Boolean(singleFallbackQuestion&&!/[?？。.!！;；,，、\n\r]/u.test(singleFallbackQuestion)&&
        !/(?:\b(?:and|or|also|plus|but|then|dan|atau|juga|serta|tetapi|kemudian)\b|还有|還有|以及|并且|並且|而且|另外|或者|还是|還是|同时|同時)/iu.test(singleFallbackQuestion));
      const currentCommercialEvidence=Boolean(currentPriceEvidence.hasExplicitPriceRequest(text,{treatment:priceDecision?.treatment})||
        currentPriceEvidence.isStandalonePriceQuestion(text)||
        currentPriceEvidence.hasExplicitPackageOptionsRequest(text)||mixedPriceLocation||mixedPriceHours||
        require("./utils/currentOfferEnquiry").isCurrentOfferEnquiry(text)||
        priceDecision?.source==="customer_adjacent_course_price");
      const appointmentGuard=require("./utils/appointmentHoursGuard");
      const appointmentAnchor=appointmentGuard.localParts(new Date(savedInbound.created_at||Date.now()))?.date;
      const independentCommercialTurn=Boolean(approvedOrdinaryRequest&&!flagged&&!currentAppointmentFacts&&
        currentCommercialEvidence&&!appointmentGuard.schedulingEvidence(text,appointmentAnchor));
      const independentPriceOnly=Boolean(independentCommercialTurn&&
        (standaloneFallbackQuestion||currentPriceEvidence.isGenericEnglishAmountQuestion(text))&&
        !additionalPriceQuestion&&!locationFacts&&!hoursFacts&&!isBusinessLocationQuestion(text)&&
        !require("./utils/verifiedPricingBusinessFacts").standaloneBusinessHoursQuestion(text));
      const assessmentEnabled=clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled===true;
      const assessmentUtil=require("./utils/complimentaryAssessmentExperience");
      const requiredAssessment=Boolean(priceDecision&&assessmentEnabled&&
        assessmentUtil.verifiedRoutineAssessmentPriceService({customerText:text,conversationHistory:commercialHistory,
          services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,enabled:true})===priceDecision.treatment);
      // The approved current-turn decision is the fact contract. The prior
      // draft is evidence of neither the price nor the wording required to
      // recover it. Record bounded reason codes, never customer/model text.
      const priceReject=reason=>{
        if(priceDecision)replyOverrideAudit.note("final_price_"+reason);
        return false;
      };
      const durationContext=approvedOrdinaryRequest&&livePrice?require("./utils/verifiedPriceReply").verifiedPriceDurationContext({
        customerText:text,decision:priceDecision,promotions:clinicConfig.promotions,services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,language:mediaLanguage}):null;
      const mediaProcessContext=independentCommercialTurn&&livePrice?require("./utils/verifiedPriceReply").verifiedPriceMediaProcessContext({
        customerText:text,decision:priceDecision,services:clinicConfig.services,language:mediaLanguage,automatedFollowUp:clinicConfig.automatedFollowUp}):null;
      const guidanceContext=mediaProcessContext||(approvedOrdinaryRequest&&livePrice?require("./utils/verifiedPriceReply").verifiedPriceGuidanceContext(text,mediaLanguage):null);
      const mixedAftercarePlan=independentCommercialTurn&&livePrice&&clinicConfig.businessType==="tcm_clinic"
        ?require("./utils/verifiedAftercare").aftercareReviewPlan({customerText:text,faqs:clinicConfig.faqs,language:mediaLanguage}):null;
      const areaDiscount=independentCommercialTurn&&livePrice&&
        /^(?:请问|請問)?(?:如果)?(?:一起)?做(?:这|這)?(?:两|兩|2|多)个?部位(?:的话|的話)?[，, ]*(?:有|有没有|还有|還有)(?:额外|額外)?(?:优惠|優惠|折扣)(?:吗|嗎|呢)?[?？。!！]*$/u.test(String(text).trim());
      const partialCommercialRecovery=Boolean(independentCommercialTurn&&livePrice&&
        (areaDiscount||mixedAftercarePlan||(typeof isRecovery!=="undefined"&&isRecovery&&additionalPriceQuestion))&&
        !priceDecision?.clinicalHistory&&!priceDecision?.pendingClinicalContinuation);
      const partialBusinessFacts=partialCommercialRecovery?businessFacts.independentReviewBusinessFacts({
        customerText:text,branches:clinicConfig.branches,hours:clinicConfig.hours,language:mediaLanguage}):null;
      const ignoreInheritedAppointment=Boolean(independentCommercialTurn&&
        (independentPriceOnly||mediaProcessContext||durationContext||guidanceContext||partialCommercialRecovery||mixedPriceLocation&&locationFacts||mixedPriceHours&&hoursFacts||
         currentPriceEvidence.isStandalonePriceQuestion(text)||currentPriceEvidence.isGenericChineseFeeQuestion(text)));
      const finalAppointmentDetails=ignoreInheritedAppointment||(!priceDecision&&!currentAppointmentFacts&&
        (locationFacts||hoursFacts)&&!bookingReady&&!reviewRequired&&!priceQuery&&!packageQuery)?{}:details||{};
      const configuredOrdinaryPrice=()=>{
        const mixed=Boolean(mixedPriceLocation&&locationFacts&&approvedOrdinaryRequest);
        const mixedHours=Boolean(mixedPriceHours&&hoursFacts&&approvedOrdinaryRequest);
        const guidance=guidanceContext?.answer?guidanceContext:null;
        if(!priceDecision)return null;
        const unavailable=reason=>{priceReject(reason);return null;};
        if(!namedBusinessReviewClear)return unavailable("clinical_evidence_missing");
        if(priceDecision.source==="customer_adjacent_course_price")return unavailable("course_terms_require_complete_contract");
        if(!livePrice||!approvedPackagePricesCurrent(priceDecision,clinicConfig.promotions,Date.now()))
          return unavailable("offer_changed");
        // The upstream approval already fixes the selected package identities.
        // Support the same bounded set (one to four), including named and
        // voucher offers. Do not infer extra packages or re-enable vetoed intent.
        const prices=priceDecision.prices;
        const named=prices.some(p=>p.name!=="Main offer");
        if(!approvedPriceIntent||prices.length>4||
          new Set(prices.map(p=>p.name)).size!==prices.length||
          (named&&prices.some(p=>p.name==="Main offer"))||
          (priceDecision.type==="package_options"&&!named&&
           !require("./utils/verifiedPriceReply").verifiedSharedFacialOffer(clinicConfig.promotions)?.services.includes(priceDecision.treatment))||
          prices.some(p=>p.sessionsIncluded!=null&&(!Number.isSafeInteger(p.sessionsIncluded)||p.sessionsIncluded<1||p.sessionsIncluded>20)))
          return unavailable("scope_not_ordinary");
        // Named or voucher quotes need the configured terms, not just an
        // independently matched set of numbers. Keep the stricter comparator.
        const packageScope=named||prices.some(p=>p.afterVoucher);
        const fullPackageTerms=prices.some(p=>p.afterVoucher||p.sessionsIncluded!=null||p.name!=="Main offer"&&p.title);
        if(packageScope&&aiPricingMode!=="enabled")return unavailable("scope_not_ordinary");
        if(priceDecision.clinicalHistory||priceDecision.pendingClinicalContinuation||reviewRequired||reviewContinuationTextOnly||
          hasClinicalMediaRisk(text)||isActiveSafetyConcern(text)||isExplicitStaffRequest(text))
          return unavailable("review_or_safety");
        const protectedReason=bookingReady?"booking_ready":twoTreatmentQuote?"two_treatment_quote":
          comboOfferDecision?"combo_offer":pelvicPackageComparison?"package_comparison":repeatVisitPriceReply?"repeat_visit":
          fixedAdFirstReply?"fixed_ad_reply":rm68CampaignContinuationTextOnly?"campaign_continuation":
          staffPriceConflict?"staff_price_conflict":rejectedModelPricing?"rejected_model_pricing":
          unresolvedAssessmentPrice?"unresolved_assessment":currentAppointmentFacts?"current_appointment_facts":
          (!ignoreInheritedAppointment&&(details?.appointmentScheduling||details?.appointmentProposal||details?.appointmentPreference))?"appointment_metadata":
          (!independentCommercialTurn&&replyOverrideAudit.correctionReasons().includes("supersededOptionalAppointmentInvite"))?"superseded_invitation":null;
        if(protectedReason){
          priceReject("protected_"+protectedReason);
          return unavailable("protected_action_or_quote");
        }
        // Preserve the prior legacy standalone path, but never broaden
        // ambiguous concern/previous-quote special decisions here.
        if(["customer_concern_both","confirmed_prior_quote"].includes(priceDecision.source)||
          (!approvedOrdinaryRequest&&!require("./utils/customerEnquiryEvidence").isStandalonePriceQuestion(text)))
          return unavailable("request_not_verified");
        if((mixedPriceLocation&&!locationFacts)||(mixedPriceHours&&!hoursFacts))
          return unavailable("additional_business_fact_unconfigured");
        const partial=Boolean(partialCommercialRecovery&&(areaDiscount||mixedAftercarePlan||!mixed&&!mixedHours&&!guidance&&!durationContext));
        if((verifiedPricingNonPriceGuidance&&verifiedPricingNonPriceGuidance!==guidance?.answer&&!mediaProcessContext&&!partial)||(!mixed&&locationFacts&&!partial)||(!mixedHours&&hoursFacts&&!partial)||
          (!mixed&&!mixedHours&&!guidance&&!durationContext&&!partial&&require("./utils/verifiedPriceReply").hasAdditionalPriceFallbackQuestion(text))||
          (!mixed&&!partial&&isBusinessLocationQuestion(text))||require("./utils/verifiedPricingBusinessFacts").standaloneBusinessHoursQuestion(text))
          return unavailable("additional_answer_required");
        // Preserve confirmed commercial facts after one bounded recovery.
        // Explicitly acknowledge any remaining question without inventing facts.
        const partialAnswer=partial?[!mixed?partialBusinessFacts?.location?.reply:null,!mixedHours?partialBusinessFacts?.schedule?.reply:null,
          (areaDiscount?(mediaLanguage==="en"?"The centre needs to confirm whether an extra discount applies to multiple areas.":mediaLanguage==="ms"?"Pihak pusat perlu mengesahkan sama ada terdapat diskaun tambahan untuk beberapa bahagian.":"一起做多个部位是否有额外优惠，还需要门店确认哦。"):mixedAftercarePlan?.reply)||(mediaLanguage==="en"?"The other details you asked about still need confirmation from the centre.":mediaLanguage==="ms"?"Butiran lain yang anda tanya masih perlu disahkan oleh pihak pusat.":"你询问的其他细节目前还需要门店进一步确认哦。")].filter(Boolean).join("\n\n"):null;
        const configured=ensureVerifiedPriceReply({...quoteContext,customerText:mixed?mixedPriceLocation.priceText:mixedHours?mixedPriceHours.priceText:guidance?.priceText||durationContext?.priceText||(partial?"多少钱":text),
          reply:priceDecision.treatment,treatment:priceDecision.treatment,pricingDecision:priceDecision,
          priceRequested:true,priceOnlyResponse:true,resultMedia:clinicConfig.resultMedia,
          conversationHistory:commercialHistory,language:mediaLanguage,aiFirstReplyAuthority:true,
          complimentaryAssessmentExperienceEnabled:assessmentEnabled}).reply;
        const complete=[configured,requiredAssessment?assessmentUtil.complimentaryAssessmentPriceNote(mediaLanguage):null,durationContext?.durationAnswer].filter(Boolean).join("\n\n");
        if(finalApprovedQuoteStatus(complete,priceDecision,quoteContext)!=="quoted")
          return unavailable("configured_quote_invalid");
        return {configured:complete,mixed,mixedHours,guidance,fullPackageTerms,durationContext,partialAnswer};
      };
      // The price formatter independently supplies bounded, non-commercial
      // session/duration/recovery guidance when removing an unsolicited quote.
      // Do not require a second model to reproduce these verified facts. This
      // is not permission to send arbitrary backend replacements, omit another
      // question, or turn a genuine clinical/booking review into a normal reply.
      const verifiedRoutineGuidance=(
        !priceDecision&&!priceQuery&&!packageQuery&&!flagged&&!reviewRequired&&!reviewContinuationTextOnly&&
        !bookingReady&&!staffPriceConflict&&!rejectedModelPricing&&!unresolvedAssessmentPrice&&
        !unresolvedKnownPrice&&!fixedAdFirstReply&&!rm68CampaignContinuationTextOnly&&
        !twoTreatmentQuote&&!comboOfferDecision&&!pelvicPackageComparison&&!repeatVisitPriceReply&&
        !currentAppointmentFacts&&!details?.appointmentProposal&&!details?.appointmentPreference&&
        !details?.appointmentScheduling&&!details?.appointmentIntent&&
        !locationFacts&&!hoursFacts&&!isBusinessLocationQuestion(text)&&
        !require("./utils/verifiedPricingBusinessFacts").standaloneBusinessHoursQuestion(text)&&
        !currentPriceEvidence.hasExplicitPriceRequest(text)&&
        !currentPriceEvidence.hasExplicitPackageOptionsRequest(text)&&
        !require("./utils/currentOfferEnquiry").isCurrentOfferEnquiry(text)&&
        additionalPriceQuestion&&standaloneFallbackQuestion&&
        !isActiveSafetyConcern(text)&&!hasClinicalMediaRisk(text)&&!isExplicitStaffRequest(text)&&
        replyOverrideAudit.textChangeReasons().includes("ensureVerifiedPriceReply")&&
        replyOverrideAudit.textChangeReasons().every(reason=>reason==="ensureVerifiedPriceReply")&&
        verifiedPricingNonPriceGuidance&&isSafeUnquotedReply(verifiedPricingNonPriceGuidance)
      )?verifiedPricingNonPriceGuidance:null;
      const verifiedPriceFallback=()=>{
        const verified=configuredOrdinaryPrice();
        if(!verified)return null;
        return [verified.configured,verified.mixed?locationFacts.reply:null,verified.mixedHours?hoursFacts.reply:null,verified.guidance?.answer,verified.partialAnswer].filter(Boolean).join("\n\n");
      };
      // Reuse the same independent price contract for an authored draft,
      // a successful correction and the configured last resort.
      const matchesOrdinaryPrice=(value,configured,fullPackageTerms=false,duration=null)=>{
        if(finalApprovedQuoteStatus(value,priceDecision,quoteContext)!=="quoted")return false;
        const {verifiedRoutineEquivalent,comboDraftMatches}=require("./utils/verifiedSpecialReply");
        if(verifiedRoutineEquivalent(value,configured,mediaLanguage))return true;
        if(duration){
          const normalized=require("./utils/verifiedPriceReply").normalizeVerifiedDurationDraft(value,duration);
          if(!normalized)return false;
          value=normalized;
          if(duration.durationAnswer){
            if(!value.includes(duration.durationAnswer))return false;
            value=value.replace(duration.durationAnswer,"").trim();
            configured=configured.replace(duration.durationAnswer,"").trim();
          }
        }
        // Separate verified assessment sentences from the paid quote. This
        // does not make the paid treatment free or authorize a new action.
        const priceUtil=require("./utils/verifiedPriceReply");
        const split=value=>priceUtil.splitVerifiedAssessmentPriceClauses(value,mediaLanguage,assessmentEnabled);
        const actual=split(value),expected=split(configured);
        if(!actual||!expected||(requiredAssessment&&!actual.hasAssessment))return false;
        value=actual.priceText;configured=expected.priceText;
        if(verifiedRoutineEquivalent(value,configured,mediaLanguage))return true;
        // The lightweight amount-only paraphrase validator cannot prove
        // named package titles, voucher conditions or additional terms.
        // Retain the complete independently formatted quote instead.
        if(fullPackageTerms)return Boolean(priceUtil.preserveVerifiedPackageQuote({
          reply:value,decision:priceDecision,promotions:clinicConfig.promotions,language:mediaLanguage,durationContext:duration,
          firstTrialQuote:/(?:first\s*trial|首次体验|首次體驗|初次体验|初次體驗|体验优惠价|體驗優惠價|percubaan pertama)/iu.test(configured)
        }));
        const shared=require("./utils/verifiedPriceReply").verifiedSharedFacialOffer(clinicConfig.promotions);
        if(shared&&shared.services.includes(priceDecision.treatment))
          return comboDraftMatches(value,{...shared,mode:"direct",reply:configured});
        const trial=/(?:first\s*trial|首次体验|首次體驗|初次体验|初次體驗|体验优惠价|體驗優惠價|percubaan pertama)/iu.test(configured);
        const name=localizedPriceServiceName(priceDecision.treatment,mediaLanguage);
        return Boolean(preserveVerifiedModelQuote({
          reply:name&&name!==priceDecision.treatment?value.replace(name,priceDecision.treatment):value,
          treatment:priceDecision.treatment,prices:priceDecision.prices,firstTrialQuote:trial}));
      };
      // A verified closed social turn has no answer obligation. Keep all
      // final validators and prefer acceptable model wording, but do not
      // spend a correction call solely to replace an optional acknowledgement.
      const canCloseOptionalTurn=optionalClosedTurn&&!approvedPricingDecision&&!flagged&&!reviewRequired&&!bookingReady&&
        !priceQuery&&!packageQuery&&!serviceQuery&&!reviewContinuationTextOnly&&!fixedAdFirstReply&&!rm68CampaignContinuationTextOnly&&
        !details?.appointmentScheduling&&!details?.appointmentProposal&&!details?.appointmentPreference&&!details?.appointmentIntent&&
        !contact.needs_attention&&!hasClinicalMediaRisk(text)&&!isActiveSafetyConcern(text)&&!isExplicitStaffRequest(text);
      // Do not require a second model call merely to rephrase a safe part of
      // the original model response. Any other edit or protected fact/action
      // invalidates this narrow provenance exception. All final validators
      // and downstream delivery/media/ownership checks still run.
      const excerptChanges=replyOverrideAudit.textChangeReasons();
      const canRetainModelExcerpt=Boolean(verifiedPricingModelExcerpt&&reference===verifiedPricingModelExcerpt&&
        excerptChanges.includes("ensureVerifiedPriceReply")&&
        excerptChanges.every(reason=>reason==="ensureVerifiedPriceReply")&&
        !priceDecision&&!priceQuery&&!packageQuery&&!flagged&&!reviewRequired&&!bookingReady&&
        !reviewContinuationTextOnly&&!staffPriceConflict&&!rejectedModelPricing&&!unresolvedAssessmentPrice&&
        !unresolvedKnownPrice&&!verifiedPricingNonPriceGuidance&&!fixedAdFirstReply&&!locationFacts&&!hoursFacts&&
        !twoTreatmentQuote&&!comboOfferDecision&&!pelvicPackageComparison&&!repeatVisitPriceReply&&
        !details?.appointmentScheduling&&!details?.appointmentProposal&&!details?.appointmentPreference&&!details?.appointmentIntent&&
        !isActiveSafetyConcern(text)&&!hasClinicalMediaRisk(text)&&!isExplicitStaffRequest(text)&&
        isSafeUnquotedReply(reference));
      // If wording regeneration fails, recover only independently verified
      // administrative facts or a complete, amount-free clarification.
      // This does not create pricing, appointment, media or sales authority.
      const verifiedAdministrativeReply=Boolean(!priceDecision&&!priceQuery&&!packageQuery&&!reviewRequired&&!bookingReady&&
        !currentAppointmentFacts&&!hasClinicalMediaRisk(text)&&!isActiveSafetyConcern(text)&&!isExplicitStaffRequest(text)&&
        !fixedAdFirstReply&&!rm68CampaignContinuationTextOnly&&!staffPriceConflict&&!rejectedModelPricing&&!unresolvedAssessmentPrice&&
        !unresolvedKnownPrice&&!verifiedPricingNonPriceGuidance&&!twoTreatmentQuote&&!comboOfferDecision&&!pelvicPackageComparison&&!repeatVisitPriceReply&&
        (locationFacts&&!hoursFacts||hoursFacts&&!locationFacts));
      // An independent text contract is not a new pricing or booking decision.
      // A rejected commercial flag, stale model metadata or verified admin
      // text-only marker must not make a valid ordinary reply impossible.
      const ordinaryCleanupReasons=replyOverrideAudit.textChangeReasons();
      const commercialCleanup=ordinaryCleanupReasons.length>0&&ordinaryCleanupReasons.every(reason=>
        ["ensureVerifiedPriceReply","guardAssessmentFirstPricingReply","guardUnconfirmedMediaPromise",
          "guardUnfulfilledPriceQuote","correctReplyLanguage","rejectedModelPricingFallback"].includes(reason));
      const ordinaryTextEligible=Boolean((typeof contextualPriceDiscussion==="undefined"||!contextualPriceDiscussion)&&!approvedPricingDecision&&!priceDecision&&!flagged&&!reviewRequired&&!bookingReady&&
        !currentAppointmentFacts&&!appointmentGuard.schedulingEvidence(text,appointmentAnchor)&&
        !fixedAdFirstReply&&!rm68CampaignContinuationTextOnly&&!staffPriceConflict&&!unresolvedAssessmentPrice&&
        !unresolvedKnownPrice&&!verifiedPricingNonPriceGuidance&&!twoTreatmentQuote&&!comboOfferDecision&&
        !pelvicPackageComparison&&!repeatVisitPriceReply&&!hasClinicalMediaRisk(text)&&
        !isActiveSafetyConcern(text)&&!isExplicitStaffRequest(text)&&
        !replyOverrideAudit.correctionReasons().includes("supersededOptionalAppointmentInvite"));
      const pureAdministrative=ordinaryTextEligible&&Boolean(locationFacts&&!hoursFacts||hoursFacts&&!locationFacts)&&
        !currentCommercialEvidence&&!currentPriceEvidence.hasExplicitPackageOptionsRequest(text);
      const ordinaryTextCandidate=ordinaryTextEligible?require("./utils/neutroAiReplyAuthority").routineTextRecoveryContract({
        customerText:text,history:commercialHistory,language:mediaLanguage,
        services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,
        locationFacts:pureAdministrative||mixedPriceLocation||unverifiedOfferLocation?locationFacts:null,
        hoursFacts:pureAdministrative||mixedPriceHours?hoursFacts:null,
        allowScope:commercialCleanup&&!currentCommercialEvidence&&!currentPriceEvidence.hasCustomerPriceEnquiry(text)&&
          !locationFacts&&!hoursFacts&&!contact.needs_attention&&
          !(commercialHistory||[]).filter(t=>t?.role==="user").slice(-6).some(t=>
            hasClinicalMediaRisk(t.content)||isActiveSafetyConcern(t.content)||isExplicitStaffRequest(t.content)),
        allowPriceClarification:(commercialCleanup||rejectedModelPricing||currentPriceEvidence.isUnscopedPriceDetailsQuestion(text)||
          currentPriceEvidence.isGenericChineseFeeQuestion(text)||currentPriceEvidence.hasExplicitPackageOptionsRequest(text)||mixedPriceLocation||mixedPriceHours||unverifiedOfferLocation)&&
          (!locationFacts&&!hoursFacts||mixedPriceLocation||mixedPriceHours||unverifiedOfferLocation)&&!contact.needs_attention&&
          !(commercialHistory||[]).filter(t=>t?.role==="user").slice(-6).some(t=>
            hasClinicalMediaRisk(t.content)||isActiveSafetyConcern(t.content)||isExplicitStaffRequest(t.content))
      }):null;
      // Do not mistake missing clinical evidence for clearance. Administrative
      // facts have their independent contract; commercial/concern repairs
      // must also prove no existing unresolved clinical review.
      const assessmentClarificationCandidate=Boolean(unresolvedAssessmentPrice&&assessmentEnabled&&
        !priceDecision&&!approvedPricingDecision&&!flagged&&!reviewRequired&&!bookingReady&&
        !staffPriceConflict&&!fixedAdFirstReply&&!rm68CampaignContinuationTextOnly&&
        !twoTreatmentQuote&&!comboOfferDecision&&!pelvicPackageComparison&&!repeatVisitPriceReply&&
        !currentAppointmentFacts&&!appointmentGuard.schedulingEvidence(text,appointmentAnchor)&&
        !hasClinicalMediaRisk(text)&&!isActiveSafetyConcern(text)&&!isExplicitStaffRequest(text)&&
        !marketingStopQuestion&&!urgentSafety&&!keywordReason);
      const assessmentClarificationContract=assessmentClarificationCandidate?{
        kind:"assessment_fee_clarification",fallback:introAssessmentPriceClarification(mediaLanguage),
        validate:value=>require("./utils/verifiedSpecialReply").verifiedRoutineEquivalent(
          value,introAssessmentPriceClarification(mediaLanguage),mediaLanguage),
      }:null;
      const verifiedRate=["regular_quote","trial_scope"].includes(repeatVisitPriceReply?.mode)&&!staffPriceConflict&&!bookingReady&&
        !reviewRequired&&!priceDecision&&reference===repeatVisitPriceReply.reply ? {
          kind:"regular_price",fallback:reference,validate:value=>value===reference,
        }:null;
      const textCandidate=verifiedRate||ordinaryTextCandidate||assessmentClarificationContract;
      const ordinaryTextContract=textCandidate&&(pureAdministrative||
        (typeof readRoutineReviewEvidence==="function"&&(await readRoutineReviewEvidence())?.pendingClinicalReview===false))
        ?textCandidate:null;
      if(ordinaryTextContract)replyOverrideAudit.note("ordinary_text_contract_"+ordinaryTextContract.kind);
      // Re-resolve independently verified text-only quotes rather than
      // comparing them against an unrelated single-treatment price decision.
      // These are existing domain decisions, not new price/booking authority.
      // A fully classified opening-hours clause is not appointment intent.
      // Keep the guard on every other clause and the actual appointment facts.
      const protectedAppointmentText=specialQuestions?.hours
        ?Object.entries(specialQuestions).filter(([kind])=>kind!=="hours").map(([,value])=>value).join("？"):text;
      const protectedPriceCandidate=()=>{
        if(reviewRequired||bookingReady||staffPriceConflict||rejectedModelPricing||
           unresolvedAssessmentPrice||fixedAdFirstReply||rm68CampaignContinuationTextOnly||
           currentAppointmentFacts||appointmentGuard.schedulingEvidence(protectedAppointmentText,appointmentAnchor)||
           hasClinicalMediaRisk(text)||isActiveSafetyConcern(text)||isExplicitStaffRequest(text)||
           (!specialQuestions&&(mixedPriceLocation||mixedPriceHours||locationFacts||hoursFacts))||
           verifiedPricingNonPriceGuidance)return null;
        return reactivePricing.verifiedProtectedPricingReply({
          authority:reactivePricingAuthority,customerText:text,conversationHistory:commercialHistory,
          services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,
          promotions:clinicConfig.promotions,language:mediaLanguage,resultMedia:clinicConfig.resultMedia,
          engagementHistory:typeof engagedPriceHistory!=="undefined"?engagedPriceHistory:commercialHistory,
          approvedRegularDecision:typeof selectedPricingApproval!=="undefined"?selectedPricingApproval.decision:null,
          assessmentEnabled,additionalQuestion:additionalPriceQuestion,inboundAt:savedInbound.created_at,
          branches:clinicConfig.branches,hours:clinicConfig.hours});
      };
      const protectedPriceReference=protectedPriceCandidate();
      const protectedPriceFallback=protectedPriceReference&&
        typeof readRoutineReviewEvidence==="function"&&
        (await readRoutineReviewEvidence())?.pendingClinicalReview===false?protectedPriceReference:null;
      const verifiedRoutineFallback=()=>{
        if(protectedPriceFallback)return protectedPriceFallback;
        if(ordinaryTextContract)return ordinaryTextContract.fallback;
        if(verifiedAdministrativeReply)return locationFacts?.reply||hoursFacts?.reply;
        if(verifiedRoutineGuidance)return verifiedRoutineGuidance;
        if(verifiedRoutineDiscomfortPrompt)return verifiedRoutineDiscomfortPrompt;
        const quoted=verifiedPriceFallback();
        if(quoted)return quoted;
        if(hasClinicalMediaRisk(text)||isActiveSafetyConcern(text)||isExplicitStaffRequest(text)||
          priceDecision||reviewRequired||reviewContinuationTextOnly||bookingReady||
          fixedAdFirstReply||rm68CampaignContinuationTextOnly||staffPriceConflict||
          rejectedModelPricing||unresolvedAssessmentPrice||unresolvedKnownPrice||
          verifiedPricingNonPriceGuidance||twoTreatmentQuote||comboOfferDecision||
          pelvicPackageComparison||repeatVisitPriceReply||
          details?.appointmentScheduling||details?.appointmentProposal||
          details?.appointmentPreference||details?.appointmentIntent||
          replyOverrideAudit.correctionReasons().includes("supersededOptionalAppointmentInvite"))
          return null;
        const enquiry=require("./utils/customerEnquiryEvidence");
        if(!enquiry.hasCustomerPriceEnquiry(text)&&!priceQuery&&!packageQuery){
          if(locationFacts&&!hoursFacts)return locationFacts.reply;
          if(hoursFacts&&!locationFacts)return hoursFacts.reply;
        }
        if(enquiry.isStandalonePriceQuestion(text)&&!locationFacts&&!hoursFacts&&
          require("./utils/repeatedPriceClarification").isPriceClarification(reference,true)&&
          isSafeUnquotedReply(reference))return reference;
        return null;
      };
      // A noncommercial model correction is not a paraphrase of a rejected
      // pricing formatter fallback. Use the existing model as wording authority
      // only for routine turns; verified prices, protected facts and actions
      // still use their stricter contracts below.
      const contextualTurn=currentPriceEvidence.hasContextualReplyRecoveryTurn(text,commercialHistory);
      // A plain concern is independently conversational even if image
      // captions obscure the preceding question in recovery history.
      // This signal is text-only, not a service or price enquiry.
      const routineDiscomfortPrompt=require("./utils/verifiedPriceReply").routineDiscomfortClarification(text,mediaLanguage);
      // Recovery is based on whether unresolved edits are only commercial
      // cleanup, not on a single formatter being the sole writer.
      const routineCleanupOnly=excerptChanges.length>0&&excerptChanges.every(reason=>
        ["ensureVerifiedPriceReply","guardAssessmentFirstPricingReply","guardUnconfirmedMediaPromise",
          "guardUnfulfilledPriceQuote","correctReplyLanguage"].includes(reason));
      const routineNoncommercialCandidate=Boolean(
        !priceDecision&&!priceQuery&&!packageQuery&&!flagged&&!reviewRequired&&!bookingReady&&
        !reviewContinuationTextOnly&&!staffPriceConflict&&!unresolvedAssessmentPrice&&!unresolvedKnownPrice&&
        !fixedAdFirstReply&&!rm68CampaignContinuationTextOnly&&!verifiedPricingNonPriceGuidance&&
        !twoTreatmentQuote&&!comboOfferDecision&&!pelvicPackageComparison&&!repeatVisitPriceReply&&
        !currentAppointmentFacts&&!details?.appointmentScheduling&&!details?.appointmentProposal&&
        !details?.appointmentPreference&&!details?.appointmentIntent&&!locationFacts&&!hoursFacts&&
        !isBusinessLocationQuestion(text)&&!businessFacts.standaloneBusinessHoursQuestion(text)&&
        !currentPriceEvidence.hasCustomerPriceEnquiry(text)&&!currentPriceEvidence.hasExplicitPackageOptionsRequest(text)&&
        !require("./utils/currentOfferEnquiry").isCurrentOfferEnquiry(text)&&
        !isActiveSafetyConcern(text)&&!hasClinicalMediaRisk(text)&&!isExplicitStaffRequest(text)&&
        !canCloseOptionalTurn&&!contact.needs_attention&&
        !(commercialHistory||[]).filter(t=>t?.role==="user").slice(-6).some(t=>
          hasClinicalMediaRisk(t.content)||isActiveSafetyConcern(t.content)||isExplicitStaffRequest(t.content))&&
        (contextualTurn||routineDiscomfortPrompt||currentPriceEvidence.hasCustomerServiceEnquiry(text))&&
        routineCleanupOnly
      );
      // A missing evidence read is not proof of clinical clearance. Read
      // only for candidates that would otherwise use the relaxed repair.
      const routineNoncommercialCorrection=routineNoncommercialCandidate&&
        typeof readRoutineReviewEvidence==="function"&&
        (await readRoutineReviewEvidence())?.pendingClinicalReview===false;
      if(routineNoncommercialCorrection)replyOverrideAudit.note("noncommercial_contextual_correction");
      // Prefer regenerated model wording. If it cannot be safely validated,
      // ask one verified, fact-free question rather than create a review.
      // No clinical evidence read or pending clinical veto may be bypassed.
      const verifiedRoutineDiscomfortPrompt=routineNoncommercialCorrection&&
        excerptChanges.includes("ensureVerifiedPriceReply")?routineDiscomfortPrompt:null;
      // An already approved business/price answer needs only text validation
      // on correction. Ignore unused model metadata here; the original
      // action decision remains unchanged and every factual/send guard runs.
      const verifiedMixedWording=Boolean(priceDecision&&(mixedPriceLocation||mixedPriceHours)&&
        !bookingReady&&!reviewRequired&&!staffPriceConflict&&!currentAppointmentFacts&&
        !priceDecision.clinicalHistory&&!priceDecision.pendingClinicalContinuation&&
        independentCommercialTurn&&configuredOrdinaryPrice());
      if(verifiedMixedWording){
        replyOverrideAudit.note("verified_price_business_contract");
        // Snapshot just the configured facts required by the accepted
        // contract. Recheck at the same late provider boundary as prices.
        currentOrdinaryBusinessFacts=()=>{
          const location=mixedPriceLocation?confirmedSingleBranchLocationAnswer({
            customerText:mixedPriceLocation.locationText,branches:clinicConfig.branches,
            language:mediaLanguage,resolvedLanguage:mediaLanguage,omitInvitation:true}):null;
          const schedule=mixedPriceHours?confirmedBusinessHoursAnswer({
            customerText:mixedPriceHours.hoursText,hours:clinicConfig.hours,language:mediaLanguage}):null;
          return (!mixedPriceLocation||Boolean(location&&location.reply===locationFacts?.reply))&&
            (!mixedPriceHours||Boolean(schedule&&schedule.reply===hoursFacts?.reply));
        };
      }
      const chosen=await finalizeModelOwnedWording({config:clinicConfig,audit:replyOverrideAudit,
        verifiedModelExcerpt:value=>canRetainModelExcerpt&&value===verifiedPricingModelExcerpt,
        optionalReply:canCloseOptionalTurn,verifiedFallback:verifiedRoutineFallback,
        textOnlyCorrection:Boolean(ordinaryTextContract||verifiedMixedWording),
        reply:reference,language:mediaLanguage,exception:Boolean(fixedAdFirstReply&&!verifiedAdOpeningUnavailable&&
          reference===fixedAdFirstReply.reply),
        candidate:languageCheckedModelReply,canSend:canSendAutomatedReply,getReply:modelGetReply,parseReply:parseAiReplyResult,
        customerText:text,channel,contactId:contact.id,
        history:reviewCorrectionInput?.history||commercialHistory,
        replyOptions:reviewCorrectionInput?.options,
        authorizedActions:{bookingReady,priceQuery,packageQuery,serviceQuery,serviceQuerySource,
          promotionOption:typeof modelPricingIntent==="undefined"?null:modelPricingIntent?.promotionOption||null,
          pricingStage:typeof modelPricingStage==="undefined"?null:modelPricingStage,details},
        correctionContext:{reasons:replyOverrideAudit.correctionReasons(),
          pricing:priceDecision?{treatment:priceDecision.treatment,status:livePrice?(durationContext||guidanceContext||mixedPriceLocation&&locationFacts||mixedPriceHours&&hoursFacts?"quoted":expectedQuote):"stale",
            packages:livePrice?priceDecision.prices:[]}:null,
          location:locationFacts,routine:staleOrdinaryQuote?{priceStatus:"unknown",treatment:priceDecision.treatment}:
            ordinaryTextContract?.kind==="price_clarification"?{priceStatus:"ambiguous_treatment"}:
            ordinaryTextContract?.kind==="assessment_fee_clarification"?{priceStatus:"ambiguous_treatment"}:
            hoursFacts?{weeklyHours:clinicConfig.hours?.weekly}:null,
          special:reactivePricingAuthority&&reactivePricingAuthority.kind!=="ordinary"?
            {kind:reactivePricingAuthority.kind,...reactivePricingAuthority.decision}:null,
          requiresInformationReview:staleOrdinaryQuote},
        validate:(draft,origin)=>{
          // Validate the actual outgoing text, not its authorship marker.
          if(!currentSelectedPriceFacts())return priceReject("special_offer_changed");
          if(isUrinaryLeakageConcern(text)&&!canDiscussUrinaryCare({customerText:text,reply:draft,language:mediaLanguage}))
            return priceReject("draft_urinary_clinical_boundary");
          if(require("./utils/aiSilentReviewPolicy").isIncompleteAnswer(draft,text))return priceReject("draft_incomplete");
          if(naturalAppointmentReplyConflict(draft,appointmentTurnContext,ordinaryTextContract?{}:finalAppointmentDetails)||
            unsupportedSlotLimitClaim(draft,text,(Array.isArray(history)?history:[]).filter(item=>item?.role==="assistant"&&item.pricingVerifiedStaffText===true),new Date(savedInbound.created_at||Date.now())))return priceReject("draft_appointment_conflict");
          if(staleOrdinaryQuote)
            return verifiedPendingPriceAcknowledgment(draft,priceDecision.treatment,mediaLanguage);
          // All ordinary candidates pass the existing appointment, price and
          // delivery-claim checks. For unchanged text, upstream validators
          // have already reviewed the actual answer; no wording comparison.
          const quoteGuard=guardUnfulfilledPriceQuote(draft,mediaLanguage,{validateMediaPromise:true});
          if(quoteGuard.changed||quoteGuard.mediaChanged)return priceReject("draft_unfulfilled_quote_or_media");
          // This checks the exact outgoing reply, including AI-authored
          // candidates, against a complete independent text contract.
          if(protectedPriceReference&&!protectedPriceFallback)
            return priceReject("protected_price_review_pending");
          if(specialQuestions&&!protectedPriceFallback)
            return priceReject("special_mixed_contract_unavailable");
          if(priceDecision?.source==="customer_adjacent_course_price"&&!protectedPriceFallback)
            return priceReject("course_terms_contract_unavailable");
          if(protectedPriceFallback){
            // A selected, revalidated special or constrained price has one
            // complete fact contract. No neutral acknowledgement or unrelated
            // ordinary quote can satisfy it.
            return reactivePricing.protectedPricingDraftMatches({authority:reactivePricingAuthority,draft,
              canonical:protectedPriceCandidate(),customerText:text,conversationHistory:commercialHistory,
              services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,
              promotions:clinicConfig.promotions,language:mediaLanguage,branches:clinicConfig.branches,hours:clinicConfig.hours});
          }
          if(typeof contextualPriceDiscussion!=="undefined"&&contextualPriceDiscussion)return draft===reference&&contextualDiscussionCurrent(draft);
          if(ordinaryTextContract)return ordinaryTextContract.validate(draft);
          if(verifiedRoutineGuidance&&draft===verifiedRoutineGuidance)return true;
          if(verifiedRoutineDiscomfortPrompt&&draft===verifiedRoutineDiscomfortPrompt)
            return require("./utils/verifiedPriceReply").validateRoutineConversationalRepair(draft,text,mediaLanguage);
          if(priceDecision&&!approvedPackagePricesCurrent(priceDecision,clinicConfig.promotions,Date.now()))
            return priceReject("offer_changed");
          const ordinary=priceDecision?configuredOrdinaryPrice():null;
          if(ordinary){
            const configuredReply=verifiedPriceFallback();
            if(configuredReply&&draft===configuredReply&&finalApprovedQuoteStatus(draft,priceDecision,quoteContext)==="quoted")return true;
            // Keep a genuinely authored, unchanged quote that already passed
            // the upstream fact/action guards. Independent recovery must not
            // impose a new wording whitelist on normal accepted replies.
            if(!ordinary.partialAnswer&&!ordinary.mixed&&!ordinary.mixedHours&&!ordinary.guidance&&!ordinary.fullPackageTerms&&!ordinary.durationContext&&draft===reference&&expectedQuote==="quoted"&&
              replyOverrideAudit.modelAuthored(draft)&&
              (!requiredAssessment||require("./utils/verifiedPriceReply").splitVerifiedAssessmentPriceClauses(draft,mediaLanguage,assessmentEnabled)?.hasAssessment))return true;
            const validatePrice=value=>matchesOrdinaryPrice(value,ordinary.configured,ordinary.fullPackageTerms,ordinary.durationContext);
            if(ordinary.partialAnswer||mediaProcessContext&&ordinary.guidance===mediaProcessContext){
              const composed=[ordinary.configured,ordinary.mixed?locationFacts.reply:null,ordinary.mixedHours?hoursFacts.reply:null,
                ordinary.guidance?.answer,ordinary.partialAnswer].filter(Boolean).join("\n\n");
              if(draft===composed&&finalApprovedQuoteStatus(draft,priceDecision,quoteContext)==="quoted")return true;
              if(ordinary.partialAnswer)return priceReject("draft_unresolved_question_not_acknowledged");
            }
            const valid=ordinary.mixed&&ordinary.mixedHours
              ?businessFacts.verifyMixedPriceAdditionalDraft(draft,value=>businessFacts.verifyLocationDraft(value,locationFacts,{allowNeutralCourtesy:true})==="verified_address_only",
                remainder=>businessFacts.verifyMixedPriceAdditionalDraft(remainder,value=>verifyBusinessHoursDraft(value,hoursFacts,{allowNeutralCourtesy:true}),validatePrice))
              :ordinary.mixed
              ?businessFacts.verifyMixedPriceLocationDraft(draft,locationFacts,validatePrice)
              :ordinary.mixedHours?businessFacts.verifyMixedPriceAdditionalDraft(draft,value=>verifyBusinessHoursDraft(value,hoursFacts,{allowNeutralCourtesy:true}),validatePrice)
              :ordinary.guidance?businessFacts.verifyMixedPriceAdditionalDraft(draft,value=>require("./utils/verifiedSpecialReply").verifiedRoutineEquivalent(value,ordinary.guidance.answer,mediaLanguage),validatePrice)
              :validatePrice(draft);
            return valid||priceReject(ordinary.mixed?"draft_price_location_mismatch":"draft_price_claim_mismatch");
          }
          // Non-ordinary quotes and mixed requests without a complete
          // independent contract retain their existing stricter behavior.
          if(priceDecision && (finalApprovedQuoteStatus(draft,priceDecision,quoteContext)!==expectedQuote||
              expectedQuote==="unverified"))return priceReject("draft_quote_status_mismatch");
          if(priceDecision&&(mixedPriceLocation&&locationFacts||mixedPriceHours&&hoursFacts))return priceReject("mixed_contract_unavailable");
          if(routineNoncommercialCorrection&&(origin==="regenerated"||replyOverrideAudit.modelAuthored(draft))){
            // A fresh, structured text-only model answer has no new action
            // authority. Do not compare it to a pricing-cleanup placeholder.
            // The price/media and appointment checks above still apply.
            const safe=require("./utils/verifiedPriceReply").validateRoutineConversationalRepair(draft,text,mediaLanguage);
            if(!safe)replyOverrideAudit.note("contextual_correction_unsafe");
            return safe;
          }
          if(draft===reference)return true;
          if(replyOverrideAudit.correctionReasons().includes("supersededOptionalAppointmentInvite"))return false;
          const simpleQuote=priceDecision?.prices?.length &&
            priceDecision.prices.every(p=>!p.afterVoucher&&p.sessionsIncluded==null&&(!p.title||p.name==="Main offer"))&&
            expectedQuote==="quoted"&&
            !verifiedPricingNonPriceGuidance&&
            !require("./utils/verifiedPricingBusinessFacts").isBusinessLocationQuestion(text)&&
            !require("./utils/verifiedPricingBusinessFacts").standaloneBusinessHoursQuestion(text);
          // Both texts must independently pass the price-only validator.
          // It checks amounts, service, trial scope and unsupported claims.
          const trial=/(?:first\s*trial|首次体验|首次體驗|初次体验|初次體驗|体验优惠价|體驗優惠價|percubaan pertama)/iu.test(reference);
          const canonicalQuote=value=>{
            const name=localizedPriceServiceName(priceDecision?.treatment,mediaLanguage);
            return preserveVerifiedModelQuote({reply:name&&name!==priceDecision.treatment?value.replace(name,priceDecision.treatment):value,
              treatment:priceDecision.treatment,prices:priceDecision.prices,firstTrialQuote:trial});
          };
          const claimEquivalent=Boolean(simpleQuote&&canonicalQuote(reference)&&canonicalQuote(draft));
          // Reuse the existing domain validators for independently approved
          // special offers. Both texts must pass; no missing clinical
          // qualification or extra administrative fact may be discarded.
          const specialMatch=value=>reactivePricing.specialPricingDraftMatches({
            authority:reactivePricingAuthority,draft:value,customerText:text,conversationHistory:commercialHistory,
            promotions:clinicConfig.promotions,services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,
            branches:clinicConfig.branches,hours:clinicConfig.hours,language:mediaLanguage});
          const specialEquivalent=Boolean(!reviewContinuationTextOnly&&!verifiedPricingNonPriceGuidance&&
            !isBusinessLocationQuestion(text)&&!hoursFacts&&specialMatch(reference)&&specialMatch(draft));
          const assessmentEquivalent=Boolean(!priceDecision&&!reviewContinuationTextOnly&&
            clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled===true&&
            verifiedComplimentaryAssessmentDraft(reference,mediaLanguage)&&verifiedComplimentaryAssessmentDraft(draft,mediaLanguage));
          // The existing resolvers establish a standalone administrative
          // question; its answer is validated directly against clinic facts,
          // not the rejected conversational wording.
          const locationValid=Boolean(locationFacts&&!priceDecision&&
            verifyLocationDraft(draft,locationFacts,{allowNeutralCourtesy:true,allowNeutralFollowUp:true})==="verified_address_only");
          const hoursValid=Boolean(hoursFacts&&!priceDecision&&
            verifyBusinessHoursDraft(draft,hoursFacts,{allowNeutralCourtesy:true,allowNeutralFollowUp:true}));
          if(claimEquivalent||locationValid||hoursValid||specialEquivalent||assessmentEquivalent)return true;
          // A changed mixed or otherwise unsupported answer has no complete
          // independent fact contract yet. Fail closed on extra claims.
          return require("./utils/verifiedSpecialReply").verifiedRoutineEquivalent(draft,reference,mediaLanguage)||
            priceReject("draft_reference_mismatch");
        }});
      if(!chosen.reply){
        if(canSendAutomatedReply&& !canSendAutomatedReply())return {wasFirstMessage,keywordReason};
        if(!currentSelectedPriceFacts()){
          await holdChangedPrice();
          return {wasFirstMessage,keywordReason};
        }
        if(!priceDecision&&!currentCommercialEvidence&&
          (replyOverrideAudit.correctionReasons().includes("supersededOptionalAppointmentInvite")||canCloseOptionalTurn)){
          if(canCloseOptionalTurn)replyOverrideAudit.note("verified_social_closure_after_wording_hold");
          replyOverrideAudit.flush({contactId:contact.id,inboundId:savedInbound.id,original:originalModelReply,outcome:"no_reply"});
          return {wasFirstMessage,keywordReason};
        }
        if(bookingReady){
          const owner=await getAiOwnedContact(contact,{channel,from,reason:"validated booking after wording hold",inboundMessageId:savedInbound.id});
          if(!owner||(canSendAutomatedReply&&!canSendAutomatedReply()))return {wasFirstMessage,keywordReason};
          const booking=await applyValidatedBookingReady();
          if(booking?.contactUpdated){
            replyOverrideAudit.note("verified_booking_preserved_after_wording_hold");
            replyOverrideAudit.flush({contactId:contact.id,inboundId:savedInbound.id,original:originalModelReply,outcome:"booking_ready"});
            return {wasFirstMessage,keywordReason};
          }
        }
        // A pre-send wording rejection is not a completed answer. Reuse the
        // durable inbound recovery worker for eligible ordinary enquiries.
        // No provider reservation has been made and all normal ownership,
        // expiry, safety and billing checks will run again on recovery.
        if(typeof processingJobId!=="undefined"&&processingJobId&&!responseAttempted&&
          !(typeof isRecovery!=="undefined"&&isRecovery)&&
          !reviewRequired&&!reviewContinuationTextOnly&&!bookingReady&&!staffPriceConflict&&
          !hasClinicalMediaRisk(text)&&!isActiveSafetyConcern(text)&&!isExplicitStaffRequest(text)&&
          !priceDecision?.clinicalHistory&&!priceDecision?.pendingClinicalContinuation&&
          (independentCommercialTurn||ordinaryTextCandidate||!details?.appointmentScheduling&&!details?.appointmentProposal&&!details?.appointmentPreference)&&
          (ordinaryTextCandidate||approvedOrdinaryRequest&&livePrice&&independentCommercialTurn||!priceDecision&&!priceQuery&&!packageQuery&&
            (locationFacts||hoursFacts||routineNoncommercialCorrection||require("./utils/customerEnquiryEvidence").hasCustomerServiceEnquiry(text)))){
          recordPricingStage(null,"final_reply_recovery_pending","retry_pending");
          replyOverrideAudit.note("final_reply_recovery_pending");
          replyOverrideAudit.flush({contactId:contact.id,inboundId:savedInbound.id,original:originalModelReply,outcome:"retry_pending"});
          const retryError=new Error("Final reply wording could not be safely verified before send");
          retryError.code="AI_REPLY_FINAL_WORDING_RETRY";
          throw retryError;
        }
        if(routineNoncommercialCorrection)replyOverrideAudit.note("contextual_correction_exhausted");
        recordPricingStage(null,"final_non_model_wording_held","held_before_send");
        // A second final wording failure is an explicit, durable review,
        // not another cycle of model calls. Preserve the original inbound
        // anchor and the existing Neutro non-ad notification policy.
        const holdCategory=reviewRequired||hasClinicalMediaRisk(text)||isActiveSafetyConcern(text)?"clinical":"information";
        if((routineNoncommercialCorrection||ordinaryTextCandidate)&&holdCategory==="information"){
          // This is an internal reply failure, not a question for the clinic.
          // Preserve Unreplied and the existing non-ad attention policy.
          await contactsRepo.setAiReplyValidationAttention(contact.id,savedInbound.id,{adAttentionOnly:true});
        }else if(!routineNoncommercialCandidate||holdCategory==="clinical"){
          await contactsRepo.setAiReviewAttention(contact.id,savedInbound.id,String(text||"").slice(0,350),holdCategory,{unansweredOnly:true,adAttentionOnly:holdCategory==="information"&&!isExplicitStaffRequest(text)});
        }else{
          // Do not erase a pending clinical task or invent a new clinical
          // question when evidence could not be read.
          await contactsRepo.setAiReplyValidationAttention(contact.id,savedInbound.id,{adAttentionOnly:true});
        }
        replyOverrideAudit.note("final_non_model_wording_held");
        replyOverrideAudit.flush({contactId:contact.id,inboundId:savedInbound.id,original:originalModelReply,outcome:"review_required"});
        return {wasFirstMessage,keywordReason};
      }
      if(ordinaryTextContract){
        // No recovery wording may revive rejected model action flags.
        // Retain all provider/ownership/consent checks below; no separate send.
        reviewContinuationTextOnly=true;
        priceQuery=false;packageQuery=false;serviceQuery=false;serviceQuerySource=null;
        replyOverrideAudit.note("ordinary_text_contract_accepted_"+ordinaryTextContract.kind);
      }
      if(staleOrdinaryQuote){
        // Record the missing business fact before acknowledging it. No stale
        // promotion, appointment or follow-up media may be authorized.
        const recorded=await contactsRepo.setAiReviewAttention(contact.id,savedInbound.id,
          (priceDecision.treatment+": "+String(text||"")).slice(0,350),"information",{unansweredOnly:true,adAttentionOnly:true});
        if(!recorded?.ai_review_id)return {wasFirstMessage,keywordReason};
        reviewContinuationTextOnly=true;
        priceQuery=false;packageQuery=false;serviceQuery=false;serviceQuerySource=null;
        replyOverrideAudit.note("expired_offer_information_review");
      }
      // Persist an outstanding question before releasing a partial answer.
      // No new quote or media authorization is created by the review.
      const selectedContract=priceDecision?configuredOrdinaryPrice():null;
      // Only independently complete ordinary price or price+business replies
      // may resolve an earlier exact unanswered pricing review. Partial,
      // clinical, special, booking and corrected unknown-fee answers cannot.
      var repeatedVerifiedPriceReviewTreatment=selectedContract&&
        (independentPriceOnly||verifiedMixedWording)&&
        !selectedContract.partialAnswer&&!selectedContract.guidance&&!selectedContract.durationContext&&
        !ordinaryTextContract&&!reviewRequired&&!bookingReady&&!reviewContinuationTextOnly
        ?priceDecision?.treatment||null:null;
      if(selectedContract&&(selectedContract.partialAnswer||mediaProcessContext&&selectedContract.guidance===mediaProcessContext)&&
        chosen.reply===verifiedPriceFallback()){
        const recorded=await contactsRepo.setAiReviewAttention(contact.id,savedInbound.id,
          ("Verified price; outstanding customer details: "+String(text||"")).slice(0,350),"information",
          {unansweredOnly:true,adAttentionOnly:true,reusePending:true});
        if(!recorded?.ai_review_id){
          replyOverrideAudit.note("partial_reply_review_unavailable");
          replyOverrideAudit.flush({contactId:contact.id,inboundId:savedInbound.id,original:originalModelReply,outcome:"review_required"});
          return {wasFirstMessage,keywordReason};
        }
        // Keep the sender projection. Only the attention state written for
        // this exact turn may enable the existing guarded review reply.
        if(String(recorded.id)===String(contact.id)&&
           String(recorded.attention_message_id)===String(savedInbound.id)&&
           recorded.mode==="ai"&&!recorded.takeover_by&&recorded.needs_attention===true&&
           recorded.attention_reason?.startsWith("AI review requested:")){
          contact={...contact,needs_attention:true,attention_reason:recorded.attention_reason};
        }
        replyOverrideAudit.note("verified_price_outstanding_information_recorded");
      }
      // A recovered clarification is text-only; an inherited service flag
      // must not dispatch new result pictures on this ordinary symptom turn.
      if(verifiedRoutineDiscomfortPrompt&&["model_regenerated","verified_configured_facts"].includes(chosen.source)){
        serviceQuery=false;serviceQuerySource=null;
      }
      replyOverrideAudit.note("final_reply_selected_"+chosen.source);
      if(chosen.source==="model_excerpt")replyOverrideAudit.note("verified_model_excerpt_preserved");
      if(chosen.source==="verified_configured_facts"){
        replyOverrideAudit.note(verifiedRoutineDiscomfortPrompt&&chosen.reply===verifiedRoutineDiscomfortPrompt
          ?"verified_discomfort_clarification_after_wording_hold":verifiedRoutineGuidance&&chosen.reply===verifiedRoutineGuidance
          ?"verified_routine_guidance_preserved_after_wording_hold":priceDecision?"verified_price_preserved_after_wording_hold":"verified_routine_reply_preserved_after_wording_hold");
      }
      if(chosen.reply!==reply){
        reply=chosen.reply;
        // Force fresh final media validation against the exact sent text.
        validatedOrdinaryQuote=null;
        if(verifiedUnquotedPricingReply===reference)verifiedUnquotedPricingReply=reply;
        if(chosen.source==="model_regenerated")replyOverrideAudit.note("final_model_wording_regenerated");
      }
    }
    if(naturalReplyAuthority&&!flagged&&!urgentSafety&&!keywordReason&&!marketingStopQuestion&&!currentOutboundPriceFacts(reply)){
      await holdChangedPrice();
      return {wasFirstMessage,keywordReason};
    }
    // The normal final quote validator has run. Existing unresolved clinical
    // review remains a text-only constraint, not a price authorization.
    if(approvedPricingDecision?.pendingClinicalContinuation===true)reviewContinuationTextOnly=true;
    replyOverrideAudit.flush({contactId:contact.id,inboundId:savedInbound.id,
      original:originalModelReply,final:reply,outcome:flagged?"needs_human":bookingReady?"booking_ready":"normal"});
    // Freeze the same final text/media authority before submission. The
    // selector rechecks live configured package facts once after acceptance.
    const comboMediaPricingDecision = comboOfferDecision ? resolveNeutroComboMediaPricingDecision({
      comboOfferDecision,promotions:clinicConfig.promotions,customerText:text,
      session:recentVerifiedPricingSession(commercialHistory,text),reply,
    }) : null;
    const finalPricingPlan = finalizePricingMediaAuthority({
      authorityRequired:pricingAuthorityRequired,approvedDecision:approvedPricingDecision,
      comboOfferDecision,comboMediaDecision:comboMediaPricingDecision,twoTreatmentQuote,
      repeatVisitPriceReply,replyAuthority:reactivePricingAuthority,reply,promotions:clinicConfig.promotions,
      services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,
      naturalReplyAuthority:resolveAiReplyAuthorityMode(clinicConfig)!=="legacy",
      verifiedUnquotedReply:verifiedUnquotedPricingReply,validatedOrdinaryQuote,
      textOnlyReason:typeof contextualPriceDiscussion!=="undefined"&&contextualPriceDiscussion?"verified_contextual_price_discussion":reactivePricingAuthority?.decision?.source==="customer_adjacent_course_price"?"course_price_text_only":
        specialBusinessReply?"special_price_business_text_only":
        reviewContinuationTextOnly||rm68CampaignContinuationTextOnly?"review_continuation_text_only":
        flagged||bookingReady||urgentSafety||keywordReason||marketingStopQuestion?"safety_or_booking":null,
    });
    responseAttempted = true;
    let latePriceFactsChanged=false;
    const sendOutcome = await sendTrackedText(
      contact,
      reply,
      "ai_reply",
      { canSend: canSendAutomatedReply, processingJobId,deferPendingCheck,
        // The provider may await ownership/reservation checks before dispatch.
        // Recheck the same selected facts at that final boundary as well.
        latePreSendCheck:(reactivePricingAuthority||typeof contextualPriceDiscussion!=="undefined"&&contextualPriceDiscussion)&&!flagged&&!bookingReady&&!urgentSafety&&!keywordReason&&!marketingStopQuestion?()=>{
          latePriceFactsChanged=!currentOutboundPriceFacts(reply);
          return !latePriceFactsChanged;
        }:null,
        replyBatchPrefixJobIds, reviewReplyToInboundMessageId: savedInbound.id,
         onAudienceExcluded:owner=>preserveBlockedRecovery(owner,true) }
    );
    if (sendOutcome.sendResult.cancelled) {
      if(latePriceFactsChanged){
        await holdChangedPrice();
        return {wasFirstMessage,keywordReason};
      }
      recordPricingStage(null,"cancelled_before_send");
      const code=sendOutcome.sendResult.code;
      const reason=typeof code==="string"&&/^[a-z_]{2,64}$/i.test(code)?code:"dispatch_cancelled";
      console.log("[AI reply cancelled]",JSON.stringify({contactId:contact.id,inboundId:savedInbound.id,reason}));
      if (!aiReplyCancellation.inboundMessageCanSend(savedInbound.id)) {
        return { wasFirstMessage, keywordReason: null, replyTargetInvalidated: true };
      }
      // The persisted send boundary also rejects mutations received by another
      // process. A cancelled (never submitted) send may safely retarget.
      if (code === "ownership_or_staff_reply_changed") {
        const [row] = await messagesRepo.getInboundMutationStatesForContact(contact.id, [savedInbound.id]);
        if (row?.whatsapp_customer_mutation) {
          return { wasFirstMessage, keywordReason: null, replyTargetInvalidated: true };
        }
      }
      return { wasFirstMessage, keywordReason };
    }

    // Reopening sales is a positive action: use the independently approved
    // pricing decision or an explicit customer-named current service enquiry.
    // Never reopen on an unverified model service/price flag, or on review.
    if(sendOutcome.sendResult.success && (acceptedSalesDecision?.details?.salesFollowUpIntent==="reopened"||
        (acceptedSalesDecision?.priorNonCustomer===true&&acceptedSalesDecision?.details?.salesFollowUpIntent==null))&&
      !flagged&&!reviewRequired&&!bookingReady&&!reviewContinuationTextOnly&&!rm68CampaignContinuationTextOnly&&
      !staffPriceConflict&&!rejectedModelPricing&&(!canSendAutomatedReply||canSendAutomatedReply())){
      const namedService=safeServiceFromCustomer(text,clinicConfig.services,clinicConfig.serviceAliases);
      const verifiedReopen=Boolean(approvedPricingDecision||twoTreatmentQuote||
        (serviceQuery&&serviceQuerySource==="customer_message"&&namedService?.name&&
          namedService.name===details?.treatment&&require("./utils/customerEnquiryEvidence").hasCustomerServiceEnquiry(text)));
      if(salesFollowUpIntent({config:clinicConfig,parsed:acceptedSalesDecision,customerText:text,
        keywordReason,urgentSafety,marketingStopQuestion,verifiedReopen,priorNonCustomer:acceptedSalesDecision.priorNonCustomer})==="reopened"){
        try{await persistSalesFollowUpIntent({contactId:contact.id,inboundId:savedInbound.id,customerText:text,intent:"reopened",onlyNonCustomer:acceptedSalesDecision.details?.salesFollowUpIntent!=="reopened"});}
        catch(error){console.warn("[Sales follow-up] unable to reopen customer preference contact="+contact.id,error?.code||"unknown");}
      }
    }

    // If this turn recovered from a temporary provider outage, clear only
    // that exact attention flag after the customer-facing AI reply was
    // accepted. Keep every newer or higher-priority attention reason intact.
    if (!flagged && sendOutcome.sendResult.success) {
      try {
        const recoveredContact = await contactsRepo.clearTemporaryAiAttention(
          contact.id, savedInbound.id
        );
        if (recoveredContact) contact = recoveredContact;
      } catch (attentionErr) {
        console.error(
          `Failed to clear temporary AI attention for contact ${contact.id}:`,
          attentionErr
        );
      }
      // The current reply has been accepted and the exact final quote is
      // verified. The repository independently verifies the persisted
      // outbound and the sole older matching informational hold.
      if(typeof repeatedVerifiedPriceReviewTreatment!=="undefined"&&repeatedVerifiedPriceReviewTreatment&&finalPricingPlan.quoteStatus==="quoted"&&
         sendOutcome.finalMessage?.id&&!reviewRequired&&!bookingReady&&!reviewContinuationTextOnly&&
         (!canSendAutomatedReply||canSendAutomatedReply())){
        try{
          const resolved=await contactsRepo.resolveRepeatedVerifiedPriceReview({
            contactId:contact.id,inboundId:savedInbound.id,outboundId:sendOutcome.finalMessage.id,
            treatment:repeatedVerifiedPriceReviewTreatment,customerText:text,reply});
          if(resolved)contact={...contact,needs_attention:resolved.needs_attention,
            attention_reason:resolved.attention_reason,updated_at:resolved.updated_at};
        }catch(error){console.warn("[AI review] Unable to reconcile previous verified price review",error?.code||"unknown");}
      }
      // A receipt-race rejection was blocked BEFORE Meta and has no provider
      // message ID. Once this NEW AI reply is accepted, the existing guarded
      // cleanup may retire its stale delivery-attention flag. Match the exact
      // reason at UPDATE time so a concurrent clinical review, newer failure,
      // or other staff task cannot be hidden. Failed media remains actionable.
      const resolvedReceiptRaceReason =
        "Delivery failed: The previous WhatsApp message is still being confirmed. Check its delivery before another send.";
      if (contact.channel === "whatsapp" &&
          contact.whatsapp_sender_id != null &&
          contact.whatsapp_sender_key !== process.env.WHATSAPP_PRIMARY_SENDER_KEY &&
          contact.attention_reason === resolvedReceiptRaceReason) {
        try {
          const cleared = await contactsRepo.clearDeliveryAttentionIfNoFailedMessages(
            contact.id, resolvedReceiptRaceReason
          );
          if (cleared) contact = cleared;
        } catch (attentionErr) {
          console.error(
            `Failed to reconcile resolved secondary receipt-race attention for contact ${contact.id}:`,
            attentionErr
          );
        }
      }
    }

    // Apply conversion-ready state only after this AI turn was not suppressed
    // by a staff phone reply. Provider rejection still keeps the existing
    // behavior of surfacing Booking Ready for staff follow-up.
    if (bookingReady) await applyValidatedBookingReady();

    // Honor the just-recorded marketing opt-out on this turn. The separate
    // service question is answerable; pricing audits include early media exits.
    // Function declaration and var are hoisted so the earlier cancellation
    // exit can record the same stage without a second write or a resend.
    var pricingStageRecorded;
    function recordPricingStage(promoBundle,pricingMediaSkipReason,replyStatusOverride=null,reviewPriceAuthority=null){
      if(pricingStageRecorded)return;
      pricingStageRecorded=true;
      const selected=reviewPriceAuthority||(typeof reactivePricingAuthority!=="undefined"?reactivePricingAuthority:null);
      const selectedDecision=selected?.decision;
      const selectedKind=selected?.kind;
      const selectedKnownPrice=Boolean(selectedKind==="ordinary"||selectedKind==="combo"||selectedKind==="two_treatments"||
        selectedKind==="pelvic"||selectedKind==="subsequent"&&selectedDecision?.mode==="regular_quote");
      // Store a stage summary only for pricing-related inbound turns.
      // Record the known text outcome, including a final pre-send wording
      // hold. Early calls must not read the not-yet-initialized send/plan.
      if (hasCustomerRequestedPriceReply({customerText:text,allowOfferEnquiries:clinicConfig.aiPricingOfferEnquiriesEnabled===true}) || staleModelPricing || priceQuery || packageQuery || pricingDecision || approvedPricingDecision ||
          twoTreatmentQuote || comboOfferDecision?.mode === "direct" || selected ||
          shadowPriceException || scopedPackagePrice || numberedPricingSelection) {
        const quotedApprovedPrices = !replyStatusOverride && finalPricingPlan.quoteStatus==="quoted";
        // Fire-and-catch the optional audit: Neon latency must never hold
        // up a WhatsApp/media send or delay an otherwise valid reply.
        void pricingDecisionAuditRepo.recordDecision({
            contactId: contact.id,
            inboundMessageId: savedInbound.id,
            mode: aiPricingMode,
            observed: Boolean(pricingDecision),
            approved: selected?selectedKnownPrice:Boolean(approvedPricingDecision || twoTreatmentQuote ||
              comboOfferDecision?.mode === "direct"),
            approvalReason: selectedKind==="pelvic"?"verified_package_comparison":
              selectedKind==="subsequent"?"verified_"+selectedDecision.mode:
              selectedKind==="combo"?"verified_combo_text_only":
              selectedKind==="two_treatments"?"two_treatments_verified_text_only":
              reviewPriceAuthority?"verified_review_price_text_only":
              selectedKind==="ordinary"?pricingApproval.reason:
              twoTreatmentQuote ? "two_treatments_verified_text_only"
              : comboOfferDecision?.mode === "direct" ? "verified_combo_text_only" : pricingApproval.reason,
            treatment: selectedKind==="two_treatments"?selectedDecision.prices.map(item=>item.treatment).join(" / "):
              selectedDecision?.treatment||(twoTreatmentQuote
                ? twoTreatmentQuote.prices.map(item => item.treatment).join(" / ")
                : comboOfferDecision?.mode === "direct" ? comboOfferDecision.treatment : approvedPricingDecision?.treatment || null),
            decisionSource: selectedKind==="combo"?"verified_combo_current_request":
              selectedKind==="pelvic"?"verified_package_comparison":
              selectedKind==="subsequent"?"verified_"+selectedDecision.mode:
              selectedDecision?.source||(comboOfferDecision?.mode === "direct"
                ? "verified_combo_current_request" : twoTreatmentQuote?.source || approvedPricingDecision?.source || null),
            replyStatus: replyStatusOverride || (sendOutcome.sendResult.cancelled ? "cancelled_before_send"
              : !sendOutcome.sendResult.success ? "text_not_accepted"
              : selectedKind&&selectedKind!=="ordinary"?
                (selectedKnownPrice&&(reply===selectedDecision.reply||require("./utils/reactivePricingAuthority").specialPricingDraftMatches({
                  authority:selected,draft:reply,customerText:text,conversationHistory:commercialHistory,
                  promotions:clinicConfig.promotions,services:clinicConfig.services,serviceAliases:clinicConfig.serviceAliases,
                  branches:clinicConfig.branches,hours:clinicConfig.hours,language:mediaLanguage}))
                    ?selectedKind==="combo"?"verified_combo_price_quoted":
                      selectedKind==="two_treatments"?"verified_two_treatment_prices_quoted":
                      selectedKind==="subsequent"?"approved_service_price_quoted":"approved_price_quoted"
                    :selectedKnownPrice?"approved_quote_not_found":"legacy_or_no_approved_price")
              : !selected&&twoTreatmentQuote ? "verified_two_treatment_prices_quoted"
              : !selected&&comboOfferDecision?.mode === "direct" ? "verified_combo_price_quoted"
              : approvedPricingDecision ? (quotedApprovedPrices ? "approved_price_quoted"
                : finalPricingPlan.quoteStatus==="safe_unquoted" ? "approved_price_neutral_reply"
                : finalPricingPlan.quoteStatus==="stale" ? "approved_price_changed"
                : approvedPricingDecision.servicePrice && reply.includes(approvedPricingDecision.servicePrice)
                  ? "approved_service_price_quoted" : "approved_quote_not_found")
                : "legacy_or_no_approved_price"),
            mediaStatus: promoBundle ? "selected" : "skipped",
            mediaReason: promoBundle ? null : pricingMediaSkipReason,
            mediaPackagesSelected: Math.min(3, promoBundle?.packages?.length || 0),
          }).catch(auditError => {
            console.warn("[Pricing audit] Optional stage recording failed:", auditError);
          });
      }
    }
    // No optional promotional or results media with an explicit refusal of marketing.
    if (marketingStopQuestion) {
      recordPricingStage(null,"marketing_opt_out_turn");
      try {
        await resultMediaDecisionRepo.recordDecision({
          contactId: contact.id,
          inboundMessageId: savedInbound.id,
          status: "skipped",
          reason: "marketing_opt_out_turn",
        });
      } catch (auditError) {
        console.warn("[Result media] marketing opt-out audit failed:", auditError);
      }
      return { wasFirstMessage, keywordReason };
    }

    // secondary WhatsApp shares approved clinic CONTENT, but its optional images must
    // use only its separate durable media queue and billing/Graph transport.
    // An inactive media flag must never reach the primary image-sending path.

    // Promotional media is reactive, not a first-message blast. Only follow a
    // successful normal AI reply when the customer explicitly asked about the
    // price or available packages for one known configured service. Existing
    // safety/ownership gates remain unchanged.
    let automaticPromoMediaSent = 0;
    let queuedPromotionCount = 0;
    let promotionImagesTruncated = false;
    // Promo sends can stop the post-reply sequence before the optional result
    // block is reached. Keep those exit reasons in the same staff-only audit.
    const auditResultMediaEarlyExit = async (reason) => {
      recordPricingStage(null,reason);
      try {
        await resultMediaDecisionRepo.recordDecision({
          contactId: contact.id,
          inboundMessageId: savedInbound.id,
          status: "skipped",
          reason,
          promotionCount: Math.max(0, automaticPromoMediaSent - queuedPromotionCount),
        });
      } catch (auditError) {
        console.warn(`[Result media] early audit failed for contact ${contact.id}:`, auditError);
      }
      console.info(`[Result media] contact=${contact.id} inbound=${savedInbound.id} decision=skipped reason=${reason}`);
    };
    // This campaign has its own optional operator-uploaded graphic. Always
    // send the fixed welcome text first, then use the sender-specific durable
    // WhatsApp image queue. Do not reuse the generic RM388 promo selector or
    // bypass billing/receipt, ownership, opt-out, or staff takeover checks.
    if (!reviewContinuationTextOnly && !flagged && !bookingReady && !urgentSafety &&
        (fixedAdFirstReply?.campaignKey === "neutro_breast_rm68_2026" ||
         (rm68RecoveredOpening && reply===rm68RecoveredOpening))) {
      const graphic = configuredFirstReplyImage({
        config: clinicConfig,
        businessName: clinicConfig.businessName,
      });
      let mediaReason = "neutro_breast_rm68_campaign_text_only";
      if (graphic && channel === "whatsapp" && sendOutcome.sendResult.success) {
        try {
          const imageId = Number(graphic.split("/").pop());
          const metadata = await promoImagesRepo.getPublicImageMetadata(imageId);
          if (metadata) {
            const duplicate = await messagesRepo.wasMediaRecentlySent(contact.id,graphic,168) ||
              await messagesRepo.hasUnconfirmedMediaDelivery(contact.id,graphic);
            const senderQueue = secondaryAiConversation
              ? secondaryAiMediaQueue
              : whatsappZeroCostGuard.enabled() ? whatsappResultMediaQueue : null;
            if (duplicate) {
              mediaReason = "neutro_breast_rm68_campaign_graphic_already_sent_or_pending";
            } else if (senderQueue) {
              const queued = await senderQueue.enqueue({
                contactId: contact.id,
                inboundMessageId: savedInbound.id,
                kind: "promotion",
                campaignImageDedup: true,
                items: [{
                  imageUrl: graphic,
                  caption: "",
                }],
              });
              mediaReason = queued === "duplicate"
                ? "neutro_breast_rm68_campaign_graphic_already_sent_or_pending"
                : queued === true
                  ? "neutro_breast_rm68_campaign_graphic_queued"
                  : "neutro_breast_rm68_campaign_media_not_enabled";
            } else {
              mediaReason = "neutro_breast_rm68_campaign_media_queue_unavailable";
            }
          } else {
            mediaReason = "neutro_breast_rm68_campaign_image_missing";
          }
        } catch (campaignImageError) {
          // The already-accepted welcome text MUST NOT be replayed, and a
          // single failed image plan cannot trigger a second customer send.
          console.error("[RM68 campaign] Could not enqueue welcome image:",
            campaignImageError);
          mediaReason = "neutro_breast_rm68_campaign_graphic_enqueue_failed";
          await contactsRepo.setDeliveryAttention(contact.id,
            "RM68 welcome text was sent, but its campaign graphic could not be queued. Please inspect the Inbox."
          ).catch(() => {});
        }
      }
      await auditResultMediaEarlyExit(mediaReason);
      return { wasFirstMessage, keywordReason };
    }
    if (rm68CampaignContinuationTextOnly) {
      await auditResultMediaEarlyExit("neutro_breast_rm68_continuation_text_only");
      return { wasFirstMessage, keywordReason };
    }
    if (reviewContinuationTextOnly) {
      await auditResultMediaEarlyExit("review_continuation_text_only");
      return { wasFirstMessage, keywordReason };
    }
    if (repeatVisitPriceReply && repeatVisitPriceReply.mode !== "before_promo") {
      // A later-session question cannot re-enter ordinary First Trial graphics
      // through an earlier approved promotional-pricing decision.
      await auditResultMediaEarlyExit("subsequent_session_text_only");
      return { wasFirstMessage, keywordReason };
    }
    if (pelvicPackageComparison) {
      // Comparison answers are text-only, even if the model set packageQuery.
      // Never resend recently delivered Package A/B graphics or Before/After.
      await auditResultMediaEarlyExit("verified_package_comparison_text_only");
      return { wasFirstMessage, keywordReason };
    }
    if (twoTreatmentQuote) {
      // Keep independent quotes text-only. Only the explicitly shared offer
      // may proceed to the existing independent combo-media authorization.
      if (!(twoTreatmentQuote.source === "verified_shared_facial_offer" &&
          comboOfferDecision?.sharedOfferKey && comboOfferDecision.mediaAllowed === true)) {
        await auditResultMediaEarlyExit("two_treatments_text_only");
        return { wasFirstMessage, keywordReason };
      }
    }
    {
      let pricingMediaSkipReason=finalPricingPlan.reason||"not_evaluated";
      const promoBundle = finalPricingPlan.reason ? null : await resolvePricePromotionForReply({
        priceQuery,
        packageQuery,
        pricingDecision: finalPricingPlan.decision,
        aiPricingEnabled: finalPricingPlan.authorityRequired,
        metaAdContext,
        verifiedSubsequentTrialService: finalPricingPlan.verifiedSubsequentTrialService,
        treatment: finalPricingPlan.verifiedSubsequentTrialService ||
          finalPricingPlan.decision?.treatment || verifiedPriceService?.name ||
          (pricingAuthorityRequired ? null : details?.treatment),
        verifiedServiceFromText: finalPricingPlan.verifiedSubsequentTrialService ||
          finalPricingPlan.decision?.treatment || verifiedPriceService?.name || null,
        verifiedNumberedSelection: pricingAuthorityRequired
          ? (approvedPricingDecision?.source === "numbered_price_menu"
              ? approvedPricingDecision.treatment : null)
          : numberedPricingSelection?.treatment || null,
        verifiedShadowPriceService: pricingAuthorityRequired
          ? (approvedPricingDecision && shadowPriceException
              ? approvedPricingDecision.treatment : null)
          : shadowPriceException?.treatment || null,
        customerText: text,
        conversationHistory: commercialHistory,
        flagged,
        bookingReady,
        keywordReason,
        needsAttention: !(await contactsRepo.canSendAutomaticReviewMedia(contact.id)),
        textSendSucceeded: sendOutcome.sendResult.success,
        onSkip: (reason) => { pricingMediaSkipReason = reason; },
        promotions: clinicConfig.promotions,
        services: clinicConfig.services,
        serviceAliases: clinicConfig.serviceAliases,
        resultMedia: clinicConfig.resultMedia,
        language: mediaLanguage,
        contactId: contact.id,
        // Preserve PR #528's stronger 7-day, URL-only duplicate protection
        // for repeat-session First Trial images, without changing the normal
        // 24-hour promotion policy for ordinary price enquiries.
        duplicateWindowHours: repeatVisitPriceReply?.mode === "before_promo" ? 168 : 24,
        // The verified pricing paths must not resend manually delivered images
        // when staff used an older caption than the current promotion copy.
        // Unverified legacy behaviour retains its existing matching rules.
        wasPromoRecentlySent: selectPromoDuplicateCheck({
          aiPricingEnabled: finalPricingPlan.authorityRequired ||
            Boolean(finalPricingPlan.verifiedSubsequentTrialService),
          numberedPricingSelection: pricingAuthorityRequired
            ? (approvedPricingDecision?.source === "numbered_price_menu"
                ? numberedPricingSelection : null)
            : numberedPricingSelection,
          shadowPriceException: pricingAuthorityRequired
            ? (approvedPricingDecision ? shadowPriceException : null)
            : shadowPriceException,
          scopedPackagePrice: pricingAuthorityRequired
            ? (approvedPricingDecision ? scopedPackagePrice : null)
            : scopedPackagePrice,
          messagesRepo,
        }),
        hasUnconfirmedMediaDelivery: messagesRepo.hasUnconfirmedMediaDelivery,
      });
      recordPricingStage(promoBundle,pricingMediaSkipReason);
      if (promoBundle) {
        const pacedPromotions = planPromotionMediaPacing(promoBundle.packages);
        promotionImagesTruncated = !!pacedPromotions.reason;
        const queuedPromotions = channel === "whatsapp" &&
          (secondaryAiConversation || whatsappZeroCostGuard.enabled()) &&
          pacedPromotions.items.length > 0 && sendOutcome.sendResult.success;
        if (queuedPromotions) {
          try {
            const queue = secondaryAiConversation ? secondaryAiMediaQueue : whatsappResultMediaQueue;
            const enqueued = await queue.enqueue({
              contactId:contact.id,
              inboundMessageId:savedInbound.id,
              items:pacedPromotions.items,
              kind:"promotion",
              // Only an independently approved customer price decision can
              // exempt this specific artwork from secondary quiet hours.
              solicitedPricing:Boolean(secondaryAiConversation && finalPricingPlan.solicitedPricing),
              sequenceOffset:0,
            });
            if (secondaryAiConversation && !enqueued) {
              await auditResultMediaEarlyExit("secondary_media_not_enabled");
              return { wasFirstMessage, keywordReason };
            }
          } catch (queueError) {
            // Optional media failures must not invalidate the already accepted
            // AI text or cause a durable inbound job to replay that reply.
            console.error("[Result queue] Could not schedule price graphics:",queueError);
            await contactsRepo.setDeliveryAttention(contact.id,
              "Automatic price image could not be queued. Please review this chat."
            ).catch(()=>{});
            await auditResultMediaEarlyExit("promotion_media_enqueue_failed");
            return { wasFirstMessage, keywordReason };
          }
          queuedPromotionCount = pacedPromotions.items.length;
          // The pacing limit counts planned graphics, not only images already
          // delivered. The audit separately counts actual Meta acceptance.
          automaticPromoMediaSent += queuedPromotionCount;
        }
        for (const promoPackage of (queuedPromotions || secondaryAiConversation ? [] : pacedPromotions.items)) {
          const promoContact = await getAiOwnedContact(contact, {
            channel,
            from,
            reason: `automatic promo package ${promoPackage.name || "image"}`,
            inboundMessageId: savedInbound.id,
          });
          // Re-check ownership and attention before every package so a staff
          // takeover between Package A and B stops the remaining automation.
          if (!promoContact || !(await contactsRepo.canSendAutomaticReviewMedia(promoContact.id))) {
            await auditResultMediaEarlyExit("staff_review_or_takeover");
            return { wasFirstMessage, keywordReason };
          }
          contact = promoContact;

          if (canSendAutomatedReply && canSendAutomatedReply() !== true) {
            await auditResultMediaEarlyExit("reply_window_or_staff_cancellation");
            return { wasFirstMessage, keywordReason };
          }

          const guardedPromo = typeof canSendAutomatedReply === "function";
          const savedPromo = await conversationStore.appendMessageForContact(
            contact.id,
            "assistant",
            promoPackage.caption || "",
            null,
            null,
            promoPackage.imageUrl,
            null,
            { ...(guardedPromo ? { publish: false } : {}), eventScope: scopeForPersistedContact(contact) }
          );
          const promoProviderRecorder = messagesRepo.socialProviderAliasRecorder(
            savedPromo.id,
            contact.channel
          );
          const promoResult = await channelMessaging.sendImageByUrl(
            contact,
            promoPackage.imageUrl,
            promoPackage.caption,
            {
              preSendCheck: allowOptionalMediaSend,
              ...(promoProviderRecorder
                ? { onProviderMessageId: promoProviderRecorder }
                : {}),
            }
          );

          if (promoResult.cancelled) {
            await messagesRepo.deleteUnsentAssistantMessage(savedPromo.id);
            await auditResultMediaEarlyExit("reply_window_or_staff_cancellation");
            return { wasFirstMessage, keywordReason };
          }

          if (guardedPromo) {
            realtimeEvents.publish("conversation_changed", {
              ...scopeForPersistedContact(contact),
              contactId: savedPromo.contact_id,
              messageId: savedPromo.id,
              reason: "message",
            });
          }

          const promoError = deliveryErrorForSend(
            promoResult,
            promoResult.error || channelMessaging.rejectedError(contact.channel)
          );
          await persistSendOutcome(
            savedPromo,
            promoResult,
            promoError,
            contact.channel || "whatsapp",
            scopeForPersistedContact(contact)
          );
          if (!promoResult.success) {
            console.warn(
              `Promo package ${promoPackage.name || "image"} failed to send to ${channel}:${from}; stopping the remaining package sequence.`
            );
            await contactsRepo.setDeliveryAttention(
              contact.id,
              `Delivery failed: ${publicDeliveryError(promoError)}`,
              savedPromo.id
            );
            await auditResultMediaEarlyExit("promotion_delivery_failed");
            return { wasFirstMessage, keywordReason };
          }
          automaticPromoMediaSent += 1;
        }
      }
    }
    if (repeatVisitPriceReply?.mode === "before_promo") {
      await auditResultMediaEarlyExit("subsequent_session_first_trial_promo_checked");
      return { wasFirstMessage, keywordReason };
    }

    if (approvedPricingDecision?.source==="customer_engaged_single_offer") {
      await auditResultMediaEarlyExit("verified_engaged_price_no_result_media");
      return { wasFirstMessage, keywordReason };
    }
    // Result examples are optional social proof. Independently evaluate them
    // even after two promotion images; a separate pacing policy limits volume.
    // Keep errors isolated from the core AI reply path and never expose the
    // internal skip reason in customer-facing messages.
    {
      let pendingResultMessage = null;
      let pendingResultSend = null;
      let pendingResultError = null;
      let auditReason = "not_evaluated";
      let auditSelected = 0;
      let auditSent = 0;
      // The single finally block records every outcome, including early returns
      // after a staff takeover, provider failure or a partially sent sequence.
      try {
        // A Meta ad may be enriched while the AI composes/sends its text reply.
        // Refresh the local Neon attribution only AFTER the text was accepted,
        // so this optional evidence read never delays the customer's answer.
        // If the second read fails or creative remains ambiguous, fail closed
        // rather than relying on an earlier stale/ad-name-only service hint.
        let resultMediaCreativeService = metaAdCreativeService;
        let verifiedPriorCustomerTexts = null;
        if (!recoveryTopicReset && sendOutcome.sendResult.success && isContextualAdServiceEnquiry(text)) {
          try {
            // Query earliest persisted conversation messages, NOT the AI
            // snapshot. A fifth prior message is an ineligible sentinel,
            // including automated and staff replies.
            verifiedPriorCustomerTexts = await messagesRepo.getPriorCustomerTextsForAdEnquiry(
              contact.id,
              savedInbound.id
            );
          } catch (historyErr) {
            console.warn(
              `[Result media] inbound-history verification failed for contact ${contact.id}; skipping contextual ad media:`,
              historyErr
            );
          }

          if (isEarlyContextualAdEnquiry({
            customerText: text,
            // A verified 131060 placeholder is neither a greeting nor an
          // actual customer enquiry. Only discount this exact first turn,
          // and only if the full persisted-history lookup succeeded.
          priorCustomerTexts: verifiedFirstReadableAd &&
            Array.isArray(verifiedPriorCustomerTexts) &&
            verifiedPriorCustomerTexts.length === 1
              ? [] : verifiedPriorCustomerTexts,
          })) {
            try {
              const refreshedMetaAdContext = await loadMetaAdReplyContext(contact.id, {
                services: clinicConfig.services,
                aliases: clinicConfig.serviceAliases,
                promotions: clinicConfig.promotions,
              });
              resultMediaCreativeService = resolveMetaAdCreativeService(
                refreshedMetaAdContext,
                clinicConfig.services,
                clinicConfig.serviceAliases
              );
            } catch (refreshErr) {
              resultMediaCreativeService = null;
              console.warn(
                `[Result media] local Meta attribution refresh failed for contact ${contact.id}; skipping unverified ad media:`,
                refreshErr
              );
            }
          } else {
            resultMediaCreativeService = null;
          }
        }

        // This lookup is called ONLY after the original Before & After trigger
        // has skipped for missing enquiry evidence, not for guarded failures.
        const loadPriorResultContext = async () => {
          try {
            return await messagesRepo.getRecentResultProofContext(
              contact.id, savedInbound.id
            );
          } catch (contextError) {
            console.warn(
              `[Result media] Recent customer-treatment context unavailable for contact ${contact.id}; original skip preserved:`,
              contextError
            );
            return null;
          }
        };

        const resultBundle = await resolveResultMediaForReply({
          serviceQuery,
          serviceQuerySource,
          metaAdCreativeService: resultMediaCreativeService,
          customerText: text,
          priorCustomerTexts: verifiedFirstReadableAd &&
            Array.isArray(verifiedPriorCustomerTexts) &&
            verifiedPriorCustomerTexts.length === 1
              ? [] : verifiedPriorCustomerTexts,
          loadPriorResultContext,
          onSkip: (reason) => { auditReason = reason; },
          priceQuery,
          packageQuery,
          treatment: details?.treatment,
          flagged,
          bookingReady,
          keywordReason,
          needsAttention: !(await contactsRepo.canSendAutomaticReviewMedia(contact.id)),
          textSendSucceeded: sendOutcome.sendResult.success,
          resultMedia: clinicConfig.resultMedia,
          serviceAliases: clinicConfig.serviceAliases,
          services: clinicConfig.services,
          language: mediaLanguage,
          contactId: contact.id,
          wasMediaRecentlySent: messagesRepo.wasMediaRecentlySent,
          hasUnconfirmedMediaDelivery: messagesRepo.hasUnconfirmedMediaDelivery,
          getMostRecentlySentMediaUrl: messagesRepo.getMostRecentlySentMediaUrl,
        });

        if (resultBundle) {
          const paced = planResultMediaPacing({
            customerText: text,
            promotionCount: automaticPromoMediaSent,
            items: resultBundle.items,
            allowRelatedPriceProof: resultBundle.allowRelatedPriceProof === true,
            completedPriceClarification: Boolean(clarifiedPriceService),
          });
          auditSelected = paced.items.length;
          auditReason = paced.reason;
          if (paced.items.length) {
            console.info(
              `Automatic result media eligible for ${resultBundle.service} via ${resultBundle.serviceQuerySource || resultBundle.triggerMode}; ${paced.items.length} result images after ${automaticPromoMediaSent} promo images.`
            );
          }
          // Under Strict RM0, provider billing arrives asynchronously. Queue the
          // optional images after the text reply instead of racing the account
          // gate and generating a false delivery failure/Telegram alert.
          // The durable worker rechecks AI ownership, safety, billing and
          // duplicate protection before every actual provider send.
          let queuedForBilling = false;
          if (channel === "whatsapp" &&
              (secondaryAiConversation || whatsappZeroCostGuard.enabled()) &&
              paced.items.length && sendOutcome.sendResult.success) {
            queuedForBilling = await (secondaryAiConversation
              ? secondaryAiMediaQueue : whatsappResultMediaQueue).enqueue({
              contactId: contact.id,
              inboundMessageId: savedInbound.id,
              items: paced.items,
              kind: "result",
              sequenceOffset: queuedPromotionCount,
            });
            if (queuedForBilling) auditReason = "awaiting_sender_billing_receipt";
            if (secondaryAiConversation && !queuedForBilling) {
              auditReason = "secondary_media_not_enabled";
              return { wasFirstMessage, keywordReason };
            }
          }
          let resultImageIndex = 0;
          for (const resultItem of (queuedForBilling || secondaryAiConversation ? [] : paced.items)) {
            // Allow the customer to absorb a promotion before its optional
            // result example. We recheck ownership, safety and reply-window
            // conditions AFTER the gap, immediately before each provider send.
            if (automaticPromoMediaSent > 0 || resultImageIndex > 0) {
              await pauseBeforeResultMedia(RESULT_MEDIA_SEND_SPACING_MS);
            }
            resultImageIndex += 1;
            const resultContact = await getAiOwnedContact(contact, {
              channel,
              from,
              reason: `automatic result media for ${resultBundle.service || "service"}`,
              inboundMessageId: savedInbound.id,
            });
            if (!resultContact || !(await contactsRepo.canSendAutomaticReviewMedia(resultContact.id))) {
              auditReason = "staff_review_or_takeover";
              return { wasFirstMessage, keywordReason };
            }
            contact = resultContact;

            if (canSendAutomatedReply && canSendAutomatedReply() !== true) {
              auditReason = "reply_window_or_staff_cancellation";
              return { wasFirstMessage, keywordReason };
            }

            const guardedResult = typeof canSendAutomatedReply === "function";
            const savedResult = await conversationStore.appendMessageForContact(
              contact.id,
              "assistant",
              resultItem.caption,
              null,
              null,
              resultItem.imageUrl,
              null,
              { ...(guardedResult ? { publish: false } : {}), eventScope: scopeForPersistedContact(contact) }
            );
            pendingResultMessage = savedResult;
            const resultProviderRecorder = messagesRepo.socialProviderAliasRecorder(
              savedResult.id,
              contact.channel
            );
            const resultSend = await channelMessaging.sendImageByUrl(
              contact,
              resultItem.imageUrl,
              resultItem.caption,
              {
                preSendCheck: allowOptionalMediaSend,
                ...(resultProviderRecorder
                  ? { onProviderMessageId: resultProviderRecorder }
                  : {}),
              }
            );
            pendingResultSend = resultSend;

            if (resultSend.success) auditSent += 1;
            if (resultSend.cancelled) {
              auditReason = "reply_window_or_staff_cancellation";
              await messagesRepo.deleteUnsentAssistantMessage(savedResult.id);
              pendingResultMessage = null;
              pendingResultSend = null;
              return { wasFirstMessage, keywordReason };
            }

            if (guardedResult) {
              realtimeEvents.publish("conversation_changed", {
                ...scopeForPersistedContact(contact),
                contactId: savedResult.contact_id,
                messageId: savedResult.id,
                reason: "message",
              });
            }

            const resultError = deliveryErrorForSend(
              resultSend,
              resultSend.error || channelMessaging.rejectedError(contact.channel)
            );
            pendingResultError = resultError;
            await persistSendOutcome(
              savedResult,
              resultSend,
              resultError,
              contact.channel || "whatsapp",
              scopeForPersistedContact(contact)
            );
            pendingResultMessage = null;
            pendingResultSend = null;
            pendingResultError = null;

            if (!resultSend.success) {
              auditReason = "provider_send_failed";
              console.warn(
                `Result media failed to send to ${channel}:${from}; stopping the remaining result sequence.`
              );
              await contactsRepo.setDeliveryAttention(
                contact.id,
                `Delivery failed: ${publicDeliveryError(resultError)}`,
                savedResult.id
              );
              return { wasFirstMessage, keywordReason };
            }
          }
        }
      } catch (resultMediaErr) {
        auditReason = "result_media_exception";
        console.error(
          `Optional result media failed for ${channel}:${from}; keeping AI ownership unchanged:`,
          resultMediaErr
        );

        // If the provider returned an outcome but persisting it threw, retry
        // that idempotent persistence first. This preserves a known provider ID
        // instead of accidentally downgrading an accepted send to "unknown".
        if (pendingResultMessage?.id && pendingResultSend) {
          try {
            await persistSendOutcome(
              pendingResultMessage,
              pendingResultSend,
              pendingResultError ||
                deliveryErrorForSend(
                  pendingResultSend,
                  pendingResultSend.error ||
                    channelMessaging.rejectedError(contact.channel)
                ),
              contact.channel || "whatsapp",
              scopeForPersistedContact(contact)
            );

            if (!pendingResultSend.success) {
              await contactsRepo.setDeliveryAttention(
                contact.id,
                `Delivery failed: ${publicDeliveryError(
                  pendingResultError || pendingResultSend.error
                )}`,
                pendingResultMessage.id
              );
            }
            pendingResultMessage = null;
          } catch (recoveryErr) {
            console.error(
              `Failed to recover result media delivery state for message ${pendingResultMessage.id}:`,
              recoveryErr
            );
          }
        }

        // If no provider outcome was available, or persistence is still
        // unavailable, keep the row visible as unconfirmed. This changes only
        // message delivery state and never changes the conversation owner.
        if (pendingResultMessage?.id) {
          try {
            const unknown = await messagesRepo.setDeliveryStatusById(
              pendingResultMessage.id,
              "unknown",
              "Result media delivery could not be confirmed."
            );
            publishDeliveryStatus(unknown);
          } catch (cleanupErr) {
            console.error(
              `Failed to mark interrupted result media ${pendingResultMessage.id} as unconfirmed:`,
              cleanupErr
            );
          }
        }
      } finally {
        const { status: auditStatus, reason: finalAuditReason } =
          resultMediaAuditOutcome({
            reason: auditReason,
            sentCount: auditSent,
            promotionImagesTruncated,
          });
        // Do not let audit availability affect messaging, billing or handoff.
        try {
          await resultMediaDecisionRepo.recordDecision({
            contactId: contact.id,
            inboundMessageId: savedInbound.id,
            status: auditStatus,
            reason: finalAuditReason,
            promotionCount: Math.max(0,automaticPromoMediaSent - queuedPromotionCount),
            selectedCount: auditSelected,
            sentCount: auditSent,
          });
        } catch (auditError) {
          console.warn(`[Result media] audit persistence failed for contact ${contact.id}:`, auditError);
        }
        if (finalAuditReason) {
          console.info(`[Result media] contact=${contact.id} inbound=${savedInbound.id} decision=${auditStatus} reason=${finalAuditReason} promos=${automaticPromoMediaSent} results=${auditSent}/${auditSelected}`);
        }
      }
    }

    return { wasFirstMessage, keywordReason };
  } catch (err) {
    console.error(`Error handling incoming ${channel} message ${id || "without id"}:`, err);

    // These explicitly pre-reservation failures remain durable retry work.
    // Do not retry ambiguous provider attempts, genuine staff cancellation,
    // or ordinary manual-only contacts through this path.
    // The eligibility helper can throw this specific error only when called
    // before an outbound reservation. The pre-send echo deferral is earlier.
    if(processingJobId && ["AI_REPLY_ELIGIBILITY_UNAVAILABLE","AI_REPLY_PENDING_STAFF_ECHO","AI_REPLY_RECOVERY_REVIEW_UNAVAILABLE","AI_REPLY_FINAL_WORDING_RETRY"].includes(err?.code))throw err;
    if (processingJobId && err?.code === "AI_REPLY_HISTORY_MISSING" && err.missingPersistedInbound) throw err;
    // A mutation can complete the job on another instance before reservation.
    // This error is raised before a provider submission, so only a confirmed
    // invalidation may release the original target.
    if (err?.code === "INBOUND_JOB_NOT_SENDABLE" && contact && savedInbound) {
      const [row] = await messagesRepo.getInboundMutationStatesForContact(contact.id, [savedInbound.id]);
      if (row?.whatsapp_customer_mutation) {
        return { wasFirstMessage, keywordReason: null, replyTargetInvalidated: true };
      }
    }

    // A manual secondary message may fail at any Inbox-media/storage stage,
    // including voice, image, video or an unexpected persistence error.
    // It was durably stored and marked unread by the inbound claim. Never
    // turn those storage failures into AI review/Telegram notifications.
    if (secondaryInboxOnly && persistingManualAttention && processingJobId) throw err;
    if (secondaryInboxOnly) return { wasFirstMessage, keywordReason };

    // Retain durable retry behavior without creating a review from an
    // unavailable message. Independent tracked outbound failures are unchanged.
    if (unsupportedType && contact && silentNeutro131060(incoming,contact,clinicConfig,process.env)) {
      if (processingJobId) throw err;
      return {wasFirstMessage,keywordReason};
    }
    if (contact && savedInbound) {
      try {
        // Save an internal review, not a customer-facing error message.
        // A later customer message may still be handled by the AI normally.
        // A technical failure is not a clinical finding. Preserve real
        // safety evidence from the current text, including transcribed audio.
        const failureCategory = hasClinicalMediaRisk(failureReviewText) ||
          isActiveSafetyConcern(failureReviewText) || isUrgentSafetyMessage(failureReviewText) ||
          keywordReason===URGENT_SAFETY_REASON ? "clinical" : "information";
        if (ai.isRecoverableAiReplyFailure(err) && failureCategory==="information") {
          await contactsRepo.setTemporaryAiAttention(contact.id,{unansweredInboundId:savedInbound.id});
        } else {
          await contactsRepo.setAiReviewAttention(
            contact.id,
            savedInbound.id,
            "Automated message processing failed. Staff should inspect this customer turn.",
            failureCategory,{unansweredOnly:true,
              ...(err?.code === "AI_REPLY_HISTORY_MISSING" ? { readableUnansweredOnly: true } : {})}
          );
        }
      } catch (attentionErr) {
        console.error("Failed to flag the conversation after processing failure:", attentionErr);
        // The durable outbound fence is reconciled before any recovery replay.
        // Without a recorded review or a send, do not complete the inbound job.
        if (processingJobId) throw attentionErr;
      }
    }
    return { wasFirstMessage, keywordReason };
  }
}

// Runtime secret checks stay in the entry point so a misconfigured production
// deployment still fails before the Express application is constructed.
// Staging also fails before Express is constructed if secrets, access
// controls, QA database isolation or outbound guards are missing.
try {
  require("./services/pr395StagingSafety").assertPr395StagingSafety(process.env);
} catch (error) {
  console.error("[PR395 staging] Unsafe runtime configuration:", error.message);
  process.exit(1);
}

// Existing production runtime secret checks remain after the staging gate.
if (!process.env.WHATSAPP_APP_SECRET && process.env.NODE_ENV === "production") {
  console.error(
    "❌ WHATSAPP_APP_SECRET is not set. Refusing to start, since without it " +
      "the webhook cannot verify incoming requests actually came from Meta. " +
      "Set WHATSAPP_APP_SECRET (see .env.example) and restart."
  );
  process.exit(1);
}

const socialMessagingConfigured =
  metaMessaging.configured("facebook") || metaMessaging.configured("instagram");
if (
  socialMessagingConfigured &&
  !process.env.META_APP_SECRET &&
  process.env.NODE_ENV === "production"
) {
  console.error(
    "❌ META_APP_SECRET is not set. Refusing to start with Facebook/Instagram messaging enabled, " +
      "since the social webhook cannot verify requests from Meta."
  );
  process.exit(1);
}

const SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET) {
  console.error(
    "❌ SESSION_SECRET is not set. Refusing to start, since a missing/default " +
      "session secret would let anyone forge a valid staff login cookie. Set " +
      "SESSION_SECRET (see .env.example) and restart."
  );
  process.exit(1);
}

const PORT = process.env.PORT || 3000;
const app = createApp({
  sessionSecret: SESSION_SECRET,
  durablyClaimIncoming,
  scheduleDurableClaim,
  queueIncomingForReply,
});

startApplication({
  app,
  port: PORT,
  processIncomingBatch,
}).catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});

