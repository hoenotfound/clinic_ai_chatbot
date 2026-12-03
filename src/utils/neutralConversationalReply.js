"use strict";
const {resolveAiReplyAuthorityMode}=require("./neutroAiReplyAuthority");
const {isSafeUnquotedReply}=require("./verifiedPriceReply");
const {hasCommercialReplyContent}=require("./initialOfferReplyGuard");
const {hasClinicalMediaRisk}=require("./aiReviewPolicy");
const {clearReplyLanguageMismatch}=require("./replyLanguageGuard");
const {isUnanswerableCustomerReply}=require("./aiSilentReviewPolicy");
const {isActiveSafetyConcern,isExplicitStaffRequest,checkKeywordTriggers}=require("./attentionTriggers");
const {isDefiniteAppointmentCancellation}=require("./appointmentCancellationSafety");

// This route changes wording only. The original neutral turn has no authority
// for pricing, treatment selection, booking, promotion or media actions.
// A neutral turn needs only a greeting, acknowledgement, or an invitation
// to ask a question. Use bounded speech acts, not an open-ended blacklist.
// Other factual responses must go through the ordinary validated AI path.
const speechActs={
 en:{
   greeting:/^(?:hi|hello|hey|good (?:morning|afternoon|evening))(?: there)?$/iu,
   courtesy:/^(?:sure|of course|certainly|absolutely|okay|ok|alright|understood|got it|no problem|thank you|thanks|happy to help|glad to help)$/iu,
   language:/^(?:(?:i|we) (?:can|will|'ll|would be happy to) (?:reply|respond|speak|continue|chat|assist|help)(?: with you)? in english(?: from now on)?|english is fine|english it is|we can continue in english)$/iu,
   help:/^(?:(?:how|what) (?:can|may|could) (?:i|we) (?:help|assist)(?: you)?(?: with)?(?: today)?|what (?:would|do) you (?:like|want) to (?:know|ask|learn|discuss)(?: about (?:our )?(?:treatments|services))?|(?:which|what) (?:treatment|service) would you like to (?:know|learn) (?:more )?about|(?:please )?(?:tell|let) (?:me|us) (?:know )?(?:what you(?:'d| would) like to know|how (?:i|we) can help(?: you)?)|is there anything (?:i|we) can help you with)$/iu,
 },
 zh:{
   greeting:/^(?:你好|您好|嗨|哈喽|哈囉|早安|午安|早上好|晚上好)$/u,
   courtesy:/^(?:好的?|好呀|明白了?|了解了?|没问题|沒問題|当然可以|當然可以|可以呀?|收到|谢谢|謝謝|不客气|不客氣)(?:哦|呀|呢)?$/u,
   language:/^(?:(?:我|我们|我們)(?:可以|会|會|将|將)(?:继续|繼續)?(?:用|以)(?:中文|华语|華語|普通话|普通話)(?:回复|回覆|回答|沟通|溝通|聊天)(?:您|你)?|(?:接下来|接下來)(?:我|我们|我們)?(?:会|會)?用(?:中文|华语|華語)(?:回复|回覆)(?:您|你)?)(?:哦|呀|呢)?$/u,
   help:/^(?:请问|請問)?(?:您|你)?(?:(?:想|希望)(?:了解|咨询|諮詢|问|問)(?:什么|什麼|哪(?:一)?(?:方面|项|項|种|種|个|個))(?:(?:的)?(?:护理|護理|疗程|療程|服务|服務|问题|問題))?|(?:有什么|有什麼)(?:我|我们|我們)?(?:可以|能)?(?:帮|幫)(?:到)?(?:您|你)(?:的)?|(?:我|我们|我們)(?:可以|能)(?:怎么|怎麼|如何)(?:帮|幫)(?:到)?(?:您|你))(?:吗|嗎|呢|呀|哦)?$/u,
 },
 ms:{
   greeting:/^(?:hai|helo|hello|salam|assalamualaikum|selamat (?:pagi|petang|malam))$/iu,
   courtesy:/^(?:baik|baiklah|boleh|tentu|sudah tentu|tiada masalah|faham|saya faham|terima kasih)$/iu,
   language:/^(?:(?:saya|kami) (?:boleh|akan) (?:balas|membalas|jawab|menjawab|berkomunikasi|berbual)(?: kepada anda)? dalam bahasa (?:malaysia|melayu)(?: selepas ini)?|selepas ini (?:saya|kami) akan balas dalam bahasa (?:malaysia|melayu))$/iu,
   help:/^(?:(?:apa|bagaimana) yang boleh (?:saya|kami) bantu(?: anda)?|bagaimana (?:saya|kami) boleh bantu(?: anda)?|apa yang anda ingin tahu(?: tentang rawatan kami)?|rawatan yang mana anda ingin tahu(?: lebih lanjut)?|apa yang boleh (?:saya|kami) bantu(?: anda)?|ada apa apa yang boleh (?:saya|kami) bantu)$/iu,
 }
};
function neutralSpeechActAllowed(text,language,kind){
 const rules=speechActs[String(language||"").toLowerCase().slice(0,2)];
 if(!rules)return false;
 // Split only punctuation/approved greeting emoji; don't discard arbitrary
 // symbols or punctuation that could change the meaning of a clause.
 const clauses=text.normalize("NFKC").replace(/[😊🙂☺️👋🙏❤️💚]/gu,"。")
  .split(/[.!?。！？,，;；]+/u).map(v=>v.trim().replace(/\s+/gu," ")).filter(Boolean);
 if(!clauses.length||clauses.length>5)return false;
 let languageAck=false,help=false,greeting=false,courtesy=false;
 for(const clause of clauses){
   if(rules.language.test(clause)){languageAck=true;continue;}
   if(rules.help.test(clause)){help=true;continue;}
   if(rules.greeting.test(clause)){greeting=true;continue;}
   if(rules.courtesy.test(clause)){courtesy=true;continue;}
   return false;
 }
 if(kind==="language_preference")return languageAck;
 if(kind==="recovery_other")return help;
 if(kind==="greeting")return greeting||help;
 return help||languageAck||greeting||courtesy;
}
function eligibleNeutralDraft(parsed,language,customerText,kind){
  const text=typeof parsed?.text==="string"?parsed.text.trim():"";
  const details=parsed?.details||{};
  if(!text||text.length>240||parsed?.structured!==true||parsed.outcome!=="normal"||
     parsed.flagged||parsed.reviewRequired||parsed.bookingReady||parsed.serviceQuery||
     parsed.priceQuery||parsed.packageQuery||details.appointmentScheduling||
     details.appointmentPreference||details.appointmentProposal||
     details.appointmentIntent||details.businessLocationOnly||details.salesFollowUpIntent||
     details.treatment||details.staffSummary)return false;
  if(/[\p{N}<>{}\[\]]|https?:|www\.|(?:\b(?:confirm(?:ed|ation)?|reserve[ds]?|available|availability|book(?:ed|ing)?|appointment|open(?:ing)? hours|address|located|guarantee\w*|cure\w*|diagnos\w*)\b|确认预约|確認預約|已确认|已確認|已预约|已預約|地址|营业时间|營業時間|保证|保證|诊断|診斷|(?:tempahan|temujanji|alamat|dijamin|disahkan)\b)/iu.test(text))return false;
  return neutralSpeechActAllowed(text,language,kind)&&!clearReplyLanguageMismatch(text,language)&&isSafeUnquotedReply(text)&&
    !hasCommercialReplyContent(text)&&!isUnanswerableCustomerReply(text,customerText)&&
    !hasClinicalMediaRisk(text)&&!isActiveSafetyConcern(text)&&!isExplicitStaffRequest(text);
}

async function personalizeNeutralReply({config,kind,history,customerText,language,channel,contactId,
  fallback,getReply,parseReply,priorClinicalContext=[]}={}){
  const value=String(customerText||"").trim();
  if(resolveAiReplyAuthorityMode(config)==="legacy"||!["recovery_other","language_preference","greeting"].includes(kind)||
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
    if(eligibleNeutralDraft(result,language,value,kind))return {reply:result.text.trim(),source:"model"};
  }catch(error){/* A provider failure must not suppress the existing reply. */}
  return {reply:fallback,source:"fallback"};
}
module.exports={eligibleNeutralDraft,personalizeNeutralReply,neutralSpeechActAllowed};
