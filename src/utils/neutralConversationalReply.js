"use strict";
const {usesNaturalReplyAuthority}=require("./neutroAiReplyAuthority");
const {isSafeUnquotedReply}=require("./verifiedPriceReply");
const {hasCommercialReplyContent}=require("./initialOfferReplyGuard");
const {hasClinicalMediaRisk}=require("./aiReviewPolicy");
const {clearReplyLanguageMismatch}=require("./replyLanguageGuard");
const {isUnanswerableCustomerReply}=require("./aiSilentReviewPolicy");
const {isActiveSafetyConcern,isExplicitStaffRequest,checkKeywordTriggers}=require("./attentionTriggers");
const {isDefiniteAppointmentCancellation}=require("./appointmentCancellationSafety");

// This route changes wording only. The original neutral turn has no authority
// for pricing, treatment selection, booking, promotion or media actions.
function eligibleNeutralDraft(parsed,language,customerText){
  const text=typeof parsed?.text==="string"?parsed.text.trim():"";
  const details=parsed?.details||{};
  if(!text||text.length>240||parsed?.structured!==true||parsed.outcome!=="normal"||
     parsed.flagged||parsed.reviewRequired||parsed.bookingReady||parsed.serviceQuery||
     parsed.priceQuery||parsed.packageQuery||details.appointmentScheduling||
     details.appointmentPreference||details.appointmentProposal||
     details.appointmentIntent||details.businessLocationOnly||details.salesFollowUpIntent||
     details.treatment||details.staffSummary)return false;
  if(/[\p{N}<>{}\[\]]|https?:|www\.|(?:\b(?:confirm(?:ed|ation)?|reserve[ds]?|available|availability|book(?:ed|ing)?|appointment|open(?:ing)? hours|address|located|guarantee\w*|cure\w*|diagnos\w*)\b|确认预约|確認預約|已确认|已確認|已预约|已預約|地址|营业时间|營業時間|保证|保證|诊断|診斷|(?:tempahan|temujanji|alamat|dijamin|disahkan)\b)/iu.test(text))return false;
  return !clearReplyLanguageMismatch(text,language)&&isSafeUnquotedReply(text)&&
    !hasCommercialReplyContent(text)&&!isUnanswerableCustomerReply(text,customerText)&&
    !hasClinicalMediaRisk(text)&&!isActiveSafetyConcern(text)&&!isExplicitStaffRequest(text);
}

async function personalizeNeutralReply({config,kind,history,customerText,language,channel,contactId,
  fallback,getReply,parseReply,priorClinicalContext=[]}={}){
  const value=String(customerText||"").trim();
  if(!usesNaturalReplyAuthority(config)||!["recovery_other","language_preference","greeting"].includes(kind)||
     !value||value.length>120||typeof getReply!=="function"||typeof parseReply!=="function"||
     checkKeywordTriggers(value)||isActiveSafetyConcern(value)||hasClinicalMediaRisk(value)||
     isExplicitStaffRequest(value)||isDefiniteAppointmentCancellation(value)||
     priorClinicalContext.length||((history||[]).filter(t=>t?.role==="user").slice(-6)
       .some(t=>hasClinicalMediaRisk(t.content)||isActiveSafetyConcern(t.content))))return {reply:fallback,source:"fallback"};
  // The actual customer turn is retained. Do not expose stale sales/ad context
  // to a text-only recovery or language preference acknowledgement.
  try{
    const result=parseReply(await getReply([{role:"user",content:value}],{
      contactId,channel,replyLanguage:language,neutralReplyKind:kind,
      isFirstMessage:false,generateFirstIntro:false,
    }));
    if(eligibleNeutralDraft(result,language,value))return {reply:result.text.trim(),source:"model"};
  }catch(error){/* A provider failure must not suppress the existing reply. */}
  return {reply:fallback,source:"fallback"};
}
module.exports={eligibleNeutralDraft,personalizeNeutralReply};
