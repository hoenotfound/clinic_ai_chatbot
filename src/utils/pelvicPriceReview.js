"use strict";
const {isRecentPricingThread,isVerifiedStaffTurn,pricingMessageText}=require("./priceFollowUpContext");
const {resolveDeliveredResultPrice,hasConflictingStaffPrice}=require("./aiPricingIntentDecision");
const {resolveApprovedPricingAssessment}=require("./approvedPricingDecision");
const {ensureVerifiedPriceReply}=require("./verifiedPriceReply");
const {finalApprovedQuoteStatus,approvedPackagePricesCurrent}=require("./finalPricingMediaAuthority");

// Informational review only. A postpartum status and a reply to a timing
// question do not select a new service or establish clinical suitability.
function resolvePelvicPriceReviewPlan({config,history,customerText,language,now=Date.now()}){
 if(!Array.isArray(history)||history.length<6||history.at(-1)?.role!=="user"||
    history.at(-1).content!==customerText||
    !/^(?:请问|請問)?(?:价格多少|價格多少|多少钱|多少錢|价钱多少|價錢多少)[?？。!！ ]*$/u.test(customerText))return null;
 const start=history.length-4;
 const [status,prompt,age]=history.slice(start);
 if(status.role!=="user"||!/^(?:我是|我现在是|我現在是)?(?:产后|產後)[。!！ ]*$/u.test(status.content)||
    prompt.role!=="assistant"||!prompt.pricingDeliveredBotMessage||prompt.verifiedOutboundImageUrl||
    !/骨盆/u.test(pricingMessageText(prompt))||!/(?:生产|生產|产后|產後|生完).{0,16}多久/u.test(pricingMessageText(prompt))||
    age.role!=="user"||!/^第?[一二三四五六七八九十两兩0-9]{1,3}(?:周|週|星期|个月|個月)(?:了|噢|哦|呀|啊)?[。!！ ]*$/u.test(age.content)||
    !isRecentPricingThread(history,start,now)||history.slice(start).some(isVerifiedStaffTurn))return null;
 // Recheck the customer-selected treatment and delivered pictures. Only
 // the three verified intervening turns above are excluded from that proof.
 const input={customerText,conversationHistory:[...history.slice(0,start),history.at(-1)],
   services:config.services,serviceAliases:config.serviceAliases,promotions:config.promotions,
   resultMedia:config.resultMedia,now,language,
   complimentaryAssessmentExperienceEnabled:config.automatedFollowUp?.complimentaryAssessmentExperienceEnabled===true};
 const candidate=resolveDeliveredResultPrice(input);
 if(candidate?.treatment!=="骨盆调理"||hasConflictingStaffPrice({...input,conversationHistory:history,treatment:candidate.treatment}))return null;
 const {decision}=resolveApprovedPricingAssessment({...input,mode:"enabled",aiDecision:candidate});
 if(!decision||!approvedPackagePricesCurrent(decision,input.promotions,now))return null;
 const quote=ensureVerifiedPriceReply({...input,reply:decision.treatment,treatment:decision.treatment,
   pricingDecision:decision,priceRequested:true,priceOnlyResponse:true,aiFirstReplyAuthority:true}).reply;
 if(!quote||finalApprovedQuoteStatus(quote,decision,input)!=="quoted")return null;
 const reply=quote+"\n\n"+(language==="en"?"These are prices only. A practitioner needs to assess your recovery before advising on suitability.":language==="ms"?"Ini maklumat harga sahaja. Pengamal perlu menilai pemulihan anda sebelum menentukan kesesuaian rawatan.":"以上是收费资料。是否适合进行护理，还需要中医师先评估您的产后恢复情况哦。");
 const authority=require("./reactivePricingAuthority").selectReactivePricingAuthority({approvedDecision:decision});
 return Object.freeze({authority,reply});
}
function pelvicPriceReview(options){return resolvePelvicPriceReviewPlan(options)?.reply||null;}
module.exports={pelvicPriceReview,resolvePelvicPriceReviewPlan};
