"use strict";

// A model's semantic intent is not price or media authority. This narrow
// text-only contract applies to an immediately preceding, delivered, simple
// first-trial offer. Ambiguous/multi-option/voucher offers can still be
// discussed without amounts; a new enquiry uses the ordinary price pipeline.
const {getActivePromotions,promotionPackages}=require("./activePromotion");
const {monetaryClaims,configuredPackageMoney,verifyPackageMoney}=require("./myrAmountClaims");
const {pricingMessageText,isVerifiedStaffTurn}=require("./priceFollowUpContext");
const {serviceCandidates,findServicesInText}=require("./conversationPromptContext");
const {hasClinicalMediaRisk}=require("./aiReviewPolicy");
const {isActiveSafetyConcern,isExplicitStaffRequest,checkKeywordTriggers}=require("./attentionTriggers");
const {hasExplicitPriceRequest,hasExplicitPackageOptionsRequest,hasFuturePromotionPermissionWithoutPrice,hasDeclinedCommercialEnquiry}=require("./customerEnquiryEvidence");
const {isCurrentOfferEnquiry}=require("./currentOfferEnquiry");

const TRIAL=/(?:首次体验|首次體驗|初次体验|初次體驗|第一次体验|第一次體驗|first[\s-]*trial|first[\s-]*session|percubaan pertama|sesi pertama)/iu;
const normalize=value=>String(value||"").normalize("NFKC").trim().replace(/\r\n/gu,"\n");
function clinical(value){
  return hasClinicalMediaRisk(value)||isActiveSafetyConcern(value)||isExplicitStaffRequest(value)||Boolean(checkKeywordTriggers(value));
}

function resolveContextualPriceDiscussion({config,history,customerText,parsed,now=Date.now()}={}){
  if(config?.businessType!=="tcm_clinic"||!/^neutro\s+sense\b/iu.test(config.businessName||config.clinicName||"")||
    config.aiPricingIntentMode!=="enabled"||!["observe","enabled"].includes(config.aiReplyAuthorityMode)||
    parsed?.structured!==true||parsed.outcome!=="normal"||parsed.priceDiscussion!==true||
    parsed.flagged||parsed.reviewRequired||parsed.bookingReady||parsed.priceQuery||parsed.packageQuery||parsed.serviceQuery||
    parsed.pricingStage||parsed.promotionOption||parsed.details?.salesFollowUpIntent||
    parsed.details?.appointmentScheduling||parsed.details?.appointmentProposal||parsed.details?.appointmentPreference||
    parsed.details?.appointmentIntent||parsed.details?.businessLocationOnly)return null;
  const current=normalize(customerText);
  // Existing evidence detectors revoke authority; no objection phrase list.
  if(!current||clinical(current)||hasExplicitPriceRequest(current)||hasExplicitPackageOptionsRequest(current)||
    isCurrentOfferEnquiry(current)||hasFuturePromotionPermissionWithoutPrice(current)||hasDeclinedCommercialEnquiry(current)||
    require("./appointmentCancellationSafety").isDefiniteAppointmentCancellation(current))return null;
  const turns=Array.isArray(history)?history:[];
  const latest=turns.at(-1),anchor=turns.at(-2);
  if(latest?.role!=="user"||normalize(pricingMessageText(latest))!==current||
    anchor?.role!=="assistant"||!Number.isFinite(latest.pricingCreatedAtMs)||
    !Number.isFinite(anchor.pricingCreatedAtMs)||anchor.pricingCreatedAtMs>latest.pricingCreatedAtMs||
    latest.pricingCreatedAtMs>now+60000||now-anchor.pricingCreatedAtMs>3*3600000)return null;
  if(turns.some(t=>t.role==="user"&&clinical(pricingMessageText(t))))return null;
  const staff=isVerifiedStaffTurn(anchor);
  if(staff?!(anchor.pricingVerifiedStaffText||anchor.pricingDeliveredStaffImage):anchor.pricingDeliveredBotMessage!==true)return null;
  const name=parsed.details?.treatment;
  const service=config.services?.find(s=>s.name===name);
  if(!service)return null;
  const candidates=serviceCandidates(config.services,config.serviceAliases);
  const names=value=>findServicesInText(value,candidates);
  if(names(current).some(n=>n!==name))return null;
  const promotions=getActivePromotions(config.promotions,new Date(now)).filter(p=>p.linkedService===name);
  if(promotions.length!==1)return null;
  const promotion=promotions[0];
  const options=promotionPackages(promotion);
  if(options.length!==1||options[0].name!=="Main offer"||promotion.sharedOfferKey||promotion.automaticMediaHold)return null;
  const option=options[0],facts=configuredPackageMoney(option);
  const price=require("./verifiedPriceReply").verifiedPricesForService(name,config.promotions,"",[],{now,allowTextOnlyOffers:true});
  if(!facts||facts.afterVoucher||facts.voucher!==null||price?.length!==1||price[0].price!=="RM"+facts.offer||
    price[0].afterVoucher||price[0].sessionsIncluded>1||!TRIAL.test(option.caption+" "+option.title))return null;
  const copy=normalize(pricingMessageText(anchor)).replace(/^\[Verified STAFF message\]\s*/u,"");
  const captions=[option.caption,...Object.values(option.mediaTranslations||{}).map(t=>typeof t==="string"?t:t?.caption)].map(normalize);
  const exactCaption=captions.includes(copy);
  const exactImage=anchor.verifiedOutboundImageUrl&&[option.imageUrl,...Object.values(option.mediaTranslations||{}).map(t=>t?.imageUrl)].includes(anchor.verifiedOutboundImageUrl);
  // A verified single-service text quote or exact configured caption is proof;
  // a media URL or an ad alone does not establish a delivered monetary amount.
  const priorAmounts=monetaryClaims(copy);
  const priorOffer=priorAmounts.some(c=>c.role==="offer"&&!c.negated&&c.amount===facts.offer);
  if(!priorOffer||!TRIAL.test(copy)||priorAmounts.some(c=>c.negated||c.amount==null||facts[c.role]!==c.amount))return null;
  if(anchor.verifiedOutboundImageUrl&&!exactImage)return null;
  if(!exactCaption&&(!names(copy).includes(name)||names(copy).some(n=>n!==name)||!verifyPackageMoney(copy,facts)))return null;
  // Only use a regular comparison when SERVICES independently confirms it;
  // otherwise the existing delivered offer amount is the only monetary fact.
  const regularClaims=monetaryClaims(service.priceRange||"");
  const normal=facts.normal!==null&&regularClaims.some(c=>c.role==="normal"&&c.amount===facts.normal&&!c.negated)&&
    regularClaims.every(c=>c.amount===facts.normal&&!c.negated)?facts.normal:null;
  return Object.freeze({treatment:name,offer:facts.offer,normal,anchorAt:anchor.pricingCreatedAtMs});
}

function validateContextualPriceDiscussion(reply,proof,config){
  const text=normalize(reply);
  if(!proof||!text||text.length>600||clinical(text))return false;
  const {hasUnsupportedOutcomePromise,hasComplimentaryPriceClaim,hasMismatchedPackageQuantity,guardUnfulfilledPriceQuote}=require("./verifiedPriceReply");
  if(hasUnsupportedOutcomePromise(text)||hasComplimentaryPriceClaim(text)||
    hasMismatchedPackageQuantity(text,[{name:"Main offer",price:"RM"+proof.offer}]))return false;
  const guard=guardUnfulfilledPriceQuote(text,"zh",{validateMediaPromise:true});
  if(guard.changed||guard.mediaChanged)return false;
  const candidates=serviceCandidates(config.services,config.serviceAliases);
  if(findServicesInText(text,candidates).some(n=>n!==proof.treatment))return false;
  const amounts=monetaryClaims(text);
  if(!amounts.length||!TRIAL.test(text)||amounts.some(c=>c.negated||c.afterVoucher||c.amount==null||
    !["normal","offer"].includes(c.role)||c.amount!==proof[c.role])||
    !amounts.some(c=>c.role==="offer")||new Set(amounts.map(c=>c.role)).size!==amounts.length)return false;
  const offer=amounts.find(c=>c.role==="offer");
  const prefix=text.slice(0,offer.index).split(/[，,。.!！？?;；\n]/u).at(-1);
  if(!TRIAL.test(prefix)||prefix.length-prefix.search(TRIAL)>65)return false;
  // Retain the existing monetary parser's rejection of speculative amounts,
  // questions on the same price sentence, vouchers and malformed arithmetic.
  if(!verifyPackageMoney(text,{offer:proof.offer,normal:proof.normal,voucher:null,afterVoucher:false}))return false;
  // No additional numerical claims (discounts, instalments, sessions or
  // quantified results) are authorized by a simple price-discussion proof.
  let residual=text;
  for(const claim of amounts)residual=residual.replace(claim.raw," ");
  const service=config.services.find(s=>s.name===proof.treatment);
  for(const term of [service.name,...(config.serviceAliases||[]).filter(a=>a.officialService===service.name).map(a=>a.alias)]){
    if(term)residual=residual.replaceAll(term," ");
  }
  if(/\p{N}/u.test(residual))return false;
  return true;
}

module.exports={resolveContextualPriceDiscussion,validateContextualPriceDiscussion};
