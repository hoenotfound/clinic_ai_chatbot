# Neutro Sense: AI-led reply authority review (30 December 2026)

Base: main at 2b7b527975c6e26d4471a7e1abf8249f3c7793b2 (PR #867 deployed). This audit covers live reactive replies, not changes to production prices, schedules, provider integrations or follow-up campaigns.

## Production evidence

A read-only sample of pricing audit records from the preceding 48 hours contained 15 approved price decisions: 11 quoted and four held before send, all four marked final_non_model_wording_held. Three of the four holds preceded PR #867 deployment. The post-deployment test was an ordinary named-treatment price plus opening-hours question. Both semantic and legacy candidates agreed on the pelvic treatment and both active packages. The final reply log recorded additional_answer_required, draft_quote_status_mismatch and correction_action_mismatch, followed by a hold. The original message was deleted later by the tester; no resend is appropriate.

The problem is not missing prices. The last wording boundary rejected the ordinary answer because the administrative parser accepted generic amount questions but not an independently approved named treatment. The appointment detector also classified an opening-hours question as scheduling. No exact original provider draft was retained, so tests replay the approved input, verified offer facts and failure conditions rather than claiming to reproduce the provider wording.

## Authority and overlap inventory

The server has 46 distinct explicit replyOverrideAudit.change reason labels and 20 setAiReviewAttention call sites at the reviewed base. These are counts of code labels/call sites, not independent pricing authorities or observed failures. Some are necessary, mutually exclusive safeguards.

| Stage | Existing code | Disposition |
| --- | --- | --- |
| Model comprehension and candidate intent | AI provider, system prompt, aiPricingIntentDecision, customerEnquiryEvidence | Retain model-led current intent; ensure customer evidence checks do not impose a second conversational interpreter on approved facts. Compare legacy/model disagreement before retiring fallback candidates. |
| Topic and price context | priceFollowUpContext, conversationPromptContext, shadowPriceException, priceConversationRecovery, neutroPriceContinuity, returningTrialPriceContext, numberedPricingMenuSelection, scopedPackagePriceContinuation | These establish independently verified service/package context; regular, combo, pelvic and multi-treatment resolvers are still candidate producers, not send authorities. Retire overlapping producers only after replaying representative returning, cross-topic and staff conversations. |
| Active prices, voucher terms, unit rates, offer expiry | activePromotion, approvedPricingDecision, verifiedPriceReply, repeatVisitPriceReply, reactivePricingAuthority | Keep exact configuration verification and one selected outbound price decision. Do not infer prices from keyword or model free text. Preserve regular vs trial scope, no invented package totals. |
| Hours, address and mixed questions | verifiedPricingBusinessFacts, appendRequestedBusinessFacts, final wording block, reactivePricingAuthority | Existing early generic parser stays conservative; the final ordinary reply now consumes the already approved treatment with the same amount evidence and configured service aliases. Resolve the complete admin/price obligations once rather than separately reclassifying them for location and hours. Share the same hours classifier with appointment evidence. No new independent commercial approval. |
| Appointment action | appointmentHoursGuard, appointmentInviteContinuity, bookingReadyOutcomeService | Retain genuine date/time, proposal, slot, booking and cancellation checks. Exclude only complete opening-hours questions from scheduling evidence; do not mask arbitrary time mentions or other customer clauses. |
| Model wording, language, incomplete or misleading replies | neutroAiReplyAuthority, verifiedSpecialReply, replyLanguageGuard, aiSilentReviewPolicy, final server validator | A complete verified mixed business and price answer now uses text-only correction. Correction metadata cannot create actions, and redundant metadata cannot veto independently validated text. Original price/action decision, complete fact validation, language, unresolved-clinical and ownership checks remain. Recheck selected business and price facts before provider dispatch. |
| Risk, attention and staff ownership | attentionTriggers, aiReviewPolicy, neutroReviewContinuation, contactsRepo, automaticReplyControl, inbound cancellation and identity gates | Keep mandatory review and ownership safeguards; distinguish missing information from technical failures; do not clear open clinical tasks, send under takeover, or infer clinical suitability. |
| Media, consent, delivery, follow-ups | finalPricingMediaAuthority, pricePromotionTrigger, provider ownership and retry checks, followUpService, secondary WhatsApp workers | Retain separate authorization and provider acceptance checks. Text quote approval is not proof of delivery. No changes to billing, consent, first-trial artwork or scheduled/manual sends. |

## First implementation slice

- Preserve the selected AI-approved treatment in the final mixed-question contract. Derive any named amount clause by removing only the configured treatment name and reusing the existing bounded price inquiry evidence. No per-treatment hardcoded intent list; no scope promotion from unapproved or ambiguous text.
- Do not treat a complete business-hours clause as an appointment preference. Other clauses remain available to the appointment checker.
- Prefer the original independently valid model wording, then an independently valid text-only correction, then complete verified configured facts. Correction cannot change already-authorized actions. Recheck the hours/location and current prices before dispatch; do not recover a named mixed reply during an unresolved clinical review or unavailable evidence read.
- Exact regression: named pelvic price plus hours; vary language, generic versus named, metadata contamination, unavailable corrections, true booking, additional unverified questions, incorrect service, subsequent price and clinical review. Existing current-turn and provider guards remain in place.

## Follow-on work, not silently enabled

The remaining upstream heuristic families and specialized reply producers are not removed here. Moving to fully semantic intent/obligation extraction requires a versioned structured model answer plan, independent verification of service and financial facts and action permissions, and a historical replay including refused sales, prior staff quotes, real safety disclosures, review ownership, booking and language changes. First run the semantic plan in observation mode alongside the current flow; measure correct quote/answer/owner/review outcomes plus cost. Replace old intent bridges and wording-equivalence checks by category only after agreement and safety tests. Do not replace validated financial or clinical checks with model self-attestation.

Monitor approved-but-held, approved-quoted, provider accepted/failed, review reason, and AI correction calls independently. Record unresolved information without silently manufacturing missing business facts. No production data changes, customer sends, or deployment in this PR.

## Review follow-up (same PR)

The exact report passed, but replaying five natural variants (Chinese conversational suffix, opening-hour range, local English and Malay courtesy particles, Sunday opening) initially produced a final wording hold. The recovery still requires independently bounded answer obligations; it now treats neutral courtesy and explicit weekday qualifiers as part of those obligations, without promoting an unapproved treatment or accepting an additional unknown clinical, duration, deposit or booking question. The previously approved pricing decision remains the only commercial authority. No new inference from the model's free-form price.

A separate regression was reproduced: stripping the hours clause made “Opening hours? Friday” into a bare calendar preference. Keep the original message for bare-calendar/time evidence, combine explicit weekday qualifiers with the hours question, and preserve a real booking request. Tests cover both new false preferences and genuine appointments.

Natural schedule wording is validated as a complete seven-day map of configured opening/closing times and closed days. Day ranges or lists, independent ordering, explicit 12/24-hour clocks and supported language forms can differ from the displayed template. Reject missing days, repeated days, contradictory hours, unknown exceptions, extra claims and unparseable drafts. This is a deterministic fact check, not a model self-attestation or a new intent source. The first independent approved price and safety/action gates remain unchanged.

The full semantic answer-plan migration described above remains separate: the recovery contract still uses bounded evidence for administrative obligations where model metadata does not provide a verified structured plan. Do not claim every conversational variation is supported or remove the safeguards without historical replay.
