"use strict";
const {resolveAiReplyAuthorityMode}=require("./neutroAiReplyAuthority");
const {neutralSpeechActAllowed}=require("./neutralConversationalReply");
const {clearReplyLanguageMismatch}=require("./replyLanguageGuard");
const {checkKeywordTriggers,isActiveSafetyConcern,isExplicitStaffRequest}=require("./attentionTriggers");
const {hasClinicalMediaRisk}=require("./aiReviewPolicy");

// Keep the approved factual block intact. The model may choose its own
// non-factual greeting and help question; no newly invented fact can enter
// a verified offer or a treatment-specific ad through this route.
function verifiedCopyWithNaturalFraming(draft,reference,language){
 const text=String(draft||"").trim(),source=String(reference||"").trim();
 if(!source||!text||text.length>source.length+260)return false;
 if(text===source)return true;
 const i=text.indexOf(source);
 if(i<0||text.indexOf(source,i+source.length)>=0)return false;
 const prefix=text.slice(0,i),suffix=text.slice(i+source.length);
 if((prefix&&!/\n\n$/u.test(prefix))||(suffix&&!/^\n\n/u.test(suffix)))return false;
 for(const framing of [prefix.trim(),suffix.trim()]){
   if(framing&&(!neutralSpeechActAllowed(framing,language,"greeting")||
      clearReplyLanguageMismatch(framing,language)))return false;
 }
 return true;
}
// Only discard fully neutral paragraphs from an ordinary ad opener. Offer
// dates, qualifications, treatment benefits, instructions and clinical
// caveats remain byte-for-byte in their original order.
function factualAdCopy(reference,language){
 const paragraphs=String(reference||"").trim().split(/\n\s*\n/u);
 const retained=paragraphs.filter(p=>!neutralSpeechActAllowed(p.trim(),language,"greeting"));
 return retained.length?retained.join("\n\n"):String(reference||"").trim();
}
function validTextOnlyCopy(parsed){
 const d=parsed?.details||{};
 return parsed?.structured===true&&parsed.outcome==="normal"&&!parsed.flagged&&
  !parsed.reviewRequired&&!parsed.bookingReady&&!parsed.serviceQuery&&!parsed.priceQuery&&
  !parsed.packageQuery&&!parsed.promotionOption&&!d.treatment&&!d.appointmentPreference&&
  !d.appointmentScheduling&&!d.appointmentProposal&&!d.appointmentIntent&&
  !d.salesFollowUpIntent&&!d.staffSummary;
}
async function personalizeVerifiedCopy({config,kind,reference,history,customerText,language,channel,contactId,
 getReply,parseReply,priorClinicalContext=[],validate}={}){
 const fallback=String(reference||"").trim(),value=String(customerText||"").trim();
 const safe={reply:fallback,source:"fallback"};
 if(resolveAiReplyAuthorityMode(config)==="legacy"||
   !["ad_opening","campaign_opening","numbered_price","price_clarification"].includes(kind)||
   !fallback||fallback.length>1800||!value||value.length>600||
   typeof getReply!=="function"||typeof parseReply!=="function"||
   checkKeywordTriggers(value)||isActiveSafetyConcern(value)||isExplicitStaffRequest(value)||
   hasClinicalMediaRisk(value)||priorClinicalContext.length||
   (history||[]).filter(t=>t?.role==="user").slice(-6).some(t=>hasClinicalMediaRisk(t.content)||isActiveSafetyConcern(t.content)))return safe;
 try{
   const parsed=parseReply(await getReply([{role:"user",content:value}],{
     contactId,channel,replyLanguage:language,isFirstMessage:false,generateFirstIntro:false,
     verifiedCopyContext:{kind,reference:kind==="ad_opening"?factualAdCopy(fallback,language):fallback},
   }));
   if(!validTextOnlyCopy(parsed))return safe;
   const draft=String(parsed.text||"").trim();
   if(verifiedCopyWithNaturalFraming(draft,fallback,language)||
      (kind==="ad_opening"&&verifiedCopyWithNaturalFraming(draft,factualAdCopy(fallback,language),language))||
      (typeof validate==="function"&&validate(draft)))return {reply:draft,source:"model"};
 }catch(error){/* existing approved text remains available during outages */}
 return safe;
}
module.exports={personalizeVerifiedCopy,verifiedCopyWithNaturalFraming,factualAdCopy,validTextOnlyCopy};
