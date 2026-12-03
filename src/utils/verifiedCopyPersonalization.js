"use strict";
const {resolveAiReplyAuthorityMode}=require("./neutroAiReplyAuthority");
const {neutralSpeechActAllowed}=require("./neutralConversationalReply");
const {clearReplyLanguageMismatch}=require("./replyLanguageGuard");
const {checkKeywordTriggers,isActiveSafetyConcern,isExplicitStaffRequest}=require("./attentionTriggers");
const {hasClinicalMediaRisk}=require("./aiReviewPolicy");

// Do not add affirmation, a new topic-selection question, or a promise to
// qualified availability, known-treatment or price answers. A greeting is
// decoration only; it must not alter the meaning of the verified statement.
function harmlessFraming(value,language){
 const s=String(value||"").trim();
 if(!s)return true;
 const l=String(language||"").slice(0,2);
 const clauses=s.normalize("NFKC").replace(/[😊🙂☺️👋🙏❤️💚]/gu,"。")
   .split(/[.!?。！？,，;；]+/u).map(x=>x.trim()).filter(Boolean);
 if(/[?？]/u.test(s)||!clauses.length||clauses.length>3)return false;
 const greeting={
   en:/^(?:hi|hello|hey|good (?:morning|afternoon|evening))(?: there)?$|^(?:thank you|thanks)$/iu,
   zh:/^(?:您好|你好|嗨|哈喽|早安|午安|早上好|晚上好|谢谢|謝謝|谢谢您|謝謝您)$/u,
   ms:/^(?:hai|helo|hello|salam|selamat (?:pagi|petang|malam)|terima kasih)$/iu,
 };
 return Boolean(greeting[l]&&clauses.every(x=>greeting[l].test(x))&&!clearReplyLanguageMismatch(s,language));
}
// Independently equivalent facts may be rephrased, not just copied. Use
// small semantic claim families whose subject, action and qualification
// remain fixed. Unknown factual text is preserved verbatim; do not trust
// the model to certify its own medical claims, prices or event conditions.
function canonicalAdFact(value,language){
 const v=String(value||"").normalize("NFKC").trim().replace(/[。.!！]+$/u,"").replace(/\s+/gu," ");
 const l=String(language||"").slice(0,2);
 const assessment={
   en:/^(?:(?:our|the) practitioner (?:begins|starts) with an assessment|an assessment (?:comes|is) first with (?:our|the) practitioner|(?:our|the) practitioner's first step is an assessment)$/iu,
   zh:/^(?:中医师(?:会|會)?先进行评估|中醫師(?:會)?先進行評估|先由中[医醫]师(?:进行|進行)?评估|先由中[医醫]師(?:进行|進行)?評估)$/u,
   ms:/^(?:(?:pengamal kami|pengamal) (?:akan )?memulakan dengan penilaian|penilaian ialah langkah pertama (?:pengamal kami|pengamal))$/iu,
 };
 return assessment[l]?.test(v)?"assessment_first":null;
}
function factualAdCopy(reference,language){
 const paragraphs=String(reference||"").trim().split(/\n\s*\n/u);
 const retained=paragraphs.filter(p=>!neutralSpeechActAllowed(p.trim(),language,"greeting"));
 return retained.length?retained.join("\n\n"):String(reference||"").trim();
}
function factualLines(value,language){
 return String(value||"").trim().split(/\r?\n/u).map(v=>v.trim()).filter(Boolean)
   .filter(v=>!harmlessFraming(v,language));
}
function verifiedCopyWithNaturalFraming(draft,reference,language){
 const text=String(draft||"").trim(),source=String(reference||"").trim();
 if(!source||!text||text.length>source.length+260)return false;
 if(text===source)return true;
 const i=text.indexOf(source);
 if(i<0||text.indexOf(source,i+source.length)>=0)return false;
 const prefix=text.slice(0,i),suffix=text.slice(i+source.length);
 if((prefix&&!/\n\n$/u.test(prefix))||(suffix&&!/^\n\n/u.test(suffix)))return false;
 return [prefix,suffix].every(v=>harmlessFraming(v,language));
}
function verifiedAdRephrase(draft,reference,language){
 const text=String(draft||"").trim(),source=String(reference||"").trim();
 if(!text||!source||text.length>source.length+200||clearReplyLanguageMismatch(text,language))return false;
 const expected=factualLines(source,language),actual=factualLines(text,language);
 if(expected.length!==actual.length||!expected.length)return false;
 return actual.every((line,i)=>line===expected[i] ||
    (canonicalAdFact(expected[i],language)!==null&&canonicalAdFact(line,language)===canonicalAdFact(expected[i],language)));
}
function supportsMeaningfulAdRephrase(reference,language){
 return factualLines(factualAdCopy(reference,language),language).some(line=>canonicalAdFact(line,language)!==null);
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
 getReply,parseReply,priorClinicalContext=[],validate,canSend,isCurrent}={}){
 const fallback=String(reference||"").trim(),value=String(customerText||"").trim();
 const safe={reply:fallback,source:"fallback"};
 const current=()=>typeof isCurrent!=="function"||isCurrent()===true;
 const owned=()=>typeof canSend!=="function"||canSend()===true;
 // No generation for an exact campaign or unresolved-price fallback. For
 // numbered quotes the caller must provide the independent live validator.
 if(resolveAiReplyAuthorityMode(config)==="legacy"||
   !["ad_opening","numbered_price"].includes(kind)||
   (kind==="ad_opening"&&!supportsMeaningfulAdRephrase(fallback,language))||
   (kind==="numbered_price"&&typeof validate!=="function")||
   !fallback||fallback.length>1800||!value||value.length>600||
   typeof getReply!=="function"||typeof parseReply!=="function"||
   !owned()||!current()||checkKeywordTriggers(value)||isActiveSafetyConcern(value)||isExplicitStaffRequest(value)||
   hasClinicalMediaRisk(value)||priorClinicalContext.length||
   (history||[]).filter(t=>t?.role==="user").slice(-6).some(t=>hasClinicalMediaRisk(t.content)||isActiveSafetyConcern(t.content)))return safe;
 try{
   const source=kind==="ad_opening"?factualAdCopy(fallback,language):fallback;
   const parsed=parseReply(await getReply([{role:"user",content:value}],{
     contactId,channel,replyLanguage:language,isFirstMessage:false,generateFirstIntro:false,
     verifiedCopyContext:{kind,reference:source},
   }));
   if(!owned()||!current()||!validTextOnlyCopy(parsed))return safe;
   const draft=String(parsed.text||"").trim();
   if(draft===fallback||draft===source)return {reply:fallback,source:"unchanged"};
   const normalizeFacts=text=>factualLines(text,language).join("\n");
   if(kind==="ad_opening"&&verifiedAdRephrase(draft,source,language)&&
      normalizeFacts(draft)!==normalizeFacts(source))return {reply:draft,source:"model"};
   if(kind==="numbered_price"&&validate(draft)===true&&normalizeFacts(draft)!==normalizeFacts(source))
      return {reply:draft,source:"model"};
 }catch(error){/* existing approved text remains available during outages */}
 return safe;
}
module.exports={personalizeVerifiedCopy,verifiedCopyWithNaturalFraming,verifiedAdRephrase,
 supportsMeaningfulAdRephrase,factualAdCopy,validTextOnlyCopy,harmlessFraming};
