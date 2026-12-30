"use strict";

const {pricingMessageText,isVerifiedStaffTurn}=require("./priceFollowUpContext");
const {serviceCandidates,findServicesInText}=require("./conversationPromptContext");
const {hasClinicalMediaRisk}=require("./aiReviewPolicy");
const {getActivePromotions}=require("./activePromotion");
const {isGenericEnglishAmountQuestion,isGenericChineseFeeQuestion,hasExplicitPriceRequest}=require("./customerEnquiryEvidence");
const {splitPriceDurationQuestion,verifiedSharedFacialOffer,verifiedPricesForService}=require("./verifiedPriceReply");

const facial="3D 小颜术", combo="3D + 9D 组合", pelvic="骨盆调理", pulse="脉冲波调理";
const facialSelection=/^(?:how much (?:is |for )?)?(?:3d )?manual facial contour(?:ing)?(?: price| cost)?[?!. ]*$/iu;
const treatmentAmount=/^how much per treatment[ ?.]*$/iu;
function barePriceQuestion(text){
  const value=String(text||"").normalize("NFKC").trim();
  return hasExplicitPriceRequest(value)&&(
    isGenericEnglishAmountQuestion(value)||isGenericChineseFeeQuestion(value)||
    /^(?:price|how much|(?:berapa\s+)?harga(?:\s+berapa)?|(?:请问|請問)?(?:多少钱|多少錢|价格|價錢|价钱|價格)(?:是多少|呢)?)[ ?。!]*$/iu.test(value));
}

function recoveryQuestion(text){
  const value=String(text||"").trim();
  return barePriceQuestion(value)||treatmentAmount.test(value)||
    (facialSelection.test(value)&&/\b(?:how much|price|cost)\b/iu.test(value))||
    Boolean(splitPriceDurationQuestion(value));
}

// Check the whole supplied history before a delivered menu can end the
// backwards search. Only the exact joint-session logistics question is exempt.
function clinicalPriceHistory(turns){
  return turns.some(turn=>{
    const value=pricingMessageText(turn).trim();
    return turn.role==="user"&&hasClinicalMediaRisk(value)&&!/^可以同时进行[?？ ]*$/u.test(value);
  });
}

// A customer's answer to a delivered facial menu establishes scope even if
// subsequent turns are about visiting the clinic. The shared offer itself
// must still be independently verified; a bot recommendation alone is not
// a customer selection.
function deliveredFacialMenuChoice({history,shared,services,serviceAliases,now}){
  if(!shared||history.length<4||!services.some(s=>s.name===combo))return null;
  const candidates=serviceCandidates(services,serviceAliases);
  const names=t=>[...new Set(findServicesInText(pricingMessageText(t),candidates))];
  const business=require("./verifiedPricingBusinessFacts");
  const admin=q=>business.standaloneLocationQuestion(q,true)||business.standaloneBusinessHoursQuestion(q)||
    /^(?:好的?|明白了?|了解了?|ok(?:ay)?|谢谢|thank you|(?:我|我们|我們)?(?:住|在|来自|來自)[\p{L} .'-]{1,32}|(?:会|會|要|需要)(?:比较|比較)?远吗|(?:有点|有點|很|太)远|靠近[\p{L} .'-]{1,40}|我是[\p{L} .'-]{1,32}的|(?:多|过|過|再过|再過)几天(?:就)?要回(?:去)?了|(?:星期|礼拜|禮拜)[一二三四五六日天]有开吗|周末有开吗)[ ?？。!！]*$/iu.test(q);
  let start=history.length;
  while(start>0&&Number.isFinite(history[start-1].pricingCreatedAtMs)&&history[start-1].pricingCreatedAtMs>=now-3*3600000)start--;
  if(start>0&&!Number.isFinite(history[start-1].pricingCreatedAtMs))return null;
  const recent=history.slice(start);
  if(recent.length<4||!require("./priceFollowUpContext").isRecentPricingThread(recent,0,now)||
    recent.some(t=>isVerifiedStaffTurn(t)||t.role==="user"&&
      (hasClinicalMediaRisk(pricingMessageText(t))||require("./attentionTriggers").checkKeywordTriggers(pricingMessageText(t)))))return null;
  for(let i=recent.length-2;i>=1;i--){
    const t=recent[i],q=pricingMessageText(t).trim();
    if(t.role==="assistant"){
      if(!t.pricingDeliveredBotMessage||names(t).some(n=>!shared.services.includes(n)&&n!=="1对1体态评估"))return null;
      if(/(?:RM|MYR)\s*\d/iu.test(q)&&t.verifiedOutboundImageUrl!==shared.imageUrl)return null;
      continue;
    }
    if(t.role!=="user")return null;
    const face=/^(?:脸(?:部)?轮廓|臉(?:部)?輪廓|脸型|臉型|脸型轮廓|臉型輪廓)[ ?？。!！]*$/u.test(q);
    const both=/^(?:都有|两(?:个|项|種|种)都有|兩(?:個|項|種)都有|都想了解|both)[ ?？。!！]*$/iu.test(q);
    // A named treatment is never just a location or other administrative answer.
    if(!face&&!both){if(names(t).length||!admin(q))return null;continue;}
    const menu=recent[i-1],copy=pricingMessageText(menu);
    if(menu.role!=="assistant"||!menu.pricingDeliveredBotMessage||menu.verifiedOutboundImageUrl||
       !/3\s*d.{0,60}(?:脸型|臉型|轮廓|輪廓|大小脸|大小臉)/iu.test(copy)||
       !/9\s*d/iu.test(copy)||names(menu).some(n=>!shared.services.includes(n)))return null;
    const confirmation=recent[i+1];
    if(confirmation?.role!=="assistant"||!confirmation.pricingDeliveredBotMessage)return null;
    const selected=names(confirmation);
    if(face&&selected.includes(facial)&&selected.every(n=>n===facial||n==="1对1体态评估")&&
       recent.slice(i+2,-1).every(turn=>turn.role!=="assistant"||
         names(turn).every(n=>n===facial||n==="1对1体态评估")))return facial;
    if(both&&(selected.includes(combo)||selected.includes(facial)&&selected.includes("9D 逆龄抗衰")))return combo;
    return null;
  }
  return null;
}

// Only bridge known customer questions with delivered, same-topic replies.
// A CRM label, the latest model classification or an ad ID alone is insufficient.
function deliveredPriceContext({customerText,conversationHistory:turns,services,serviceAliases,promotions,now}){
  const q=customerText.trim(),last=turns.at(-1);
  if(!recoveryQuestion(q)||last?.role!=="user"||pricingMessageText(last).trim()!==q)return null;
  const shared=verifiedSharedFacialOffer(promotions,now);
  const candidates=serviceCandidates(services,serviceAliases);
  const names=value=>[...new Set(findServicesInText(value,candidates))];
  const history=turns.slice(-20);
  const menuChoice=barePriceQuestion(q)&&deliveredFacialMenuChoice({history,shared,services,serviceAliases,now});
  if(menuChoice)return menuChoice;
  const delivered=[];
  let newer=now+60000,followUp=false;
  for(let i=history.length-1;i>=0;i--){
    const t=history[i],value=pricingMessageText(t).trim(),at=t.pricingCreatedAtMs;
    if(!Number.isFinite(at)||at>newer||now-at>86400000||isVerifiedStaffTurn(t))return null;
    newer=at;
    if(i===history.length-1)continue;
    if(t.role==="assistant"){
      if(!t.pricingDeliveredBotMessage&&!t.pricingDeliveredAssessmentFollowUp)return null;
      if(facialSelection.test(q)){
        // The customer selected an English label from the last delivered menu.
        return shared && now-at<=3*3600000 && t.pricingDeliveredBotMessage &&
          /3D\s*小颜术\s*[(（]Manual Facial Contour(?:ing)?\b/iu.test(value) &&
          !/(?:RM|MYR)\s*\d/iu.test(value) ? facial:null;
      }
      if(/(?:RM|MYR)\s*\d/iu.test(value))return null;
      followUp ||= t.pricingDeliveredAssessmentFollowUp===true;
      delivered.push(t);
      continue;
    }
    if(t.role!=="user"||typeof t.content!=="string"||!value||(hasClinicalMediaRisk(value)&&!/^可以同时进行[?？ ]*$/u.test(value))||
       /(?:不要|不想|停止|取消|换个|另外|改做|\b(?:stop|cancel|instead|switch|other|another|staff|book)\b)/iu.test(value))return null;
    const topics=names(value);
    if(!topics.length){
      const concern=/^(?:整体脸型|(?:没有发觉[，, ]*可是)?(?:以前)?(?:没有|有点|有一点)?双下巴(?:[，, ]*现在有一点了)?)[。！ ]*$/u.test(value);
      const logistical=/^(?:可以同时进行|ok(?:ay)?|where(?: is|'s) (?:the |your )?(?:outlet|clinic|location)|how long (?:is|does) (?:the |a )?session(?: take)?)[ ?？。!.]*$/iu.test(value);
      if(!concern&&!logistical)return null;
      continue;
    }
    if(!delivered.length||(!followUp&&now-at>3*3600000))return null;
    const onlyFace=shared&&topics.every(n=>shared.services.includes(n));
    const both=onlyFace&&/(?:9D.{0,5}3D|3D.{0,5}9D)/iu.test(value)&&/都有兴趣|都想了解/u.test(value);
    const target=both?combo:topics.length===1?topics[0]:null;
    if(!(onlyFace||target===pelvic)||!target||!services.some(s=>s.name===target))return null;
    if(splitPriceDurationQuestion(q)&&(!both||!shared.durationMinutes))return null;
    if(treatmentAmount.test(q)&&target!==pelvic)return null;
    if(!both&&!/^(?:hi[~～,， ]*)?(?:我对|想了解|我想了解|我有兴趣了解)/iu.test(value))return null;
    if(followUp){
      const sameTopic=delivered.some(t=>t.pricingDeliveredAssessmentFollowUp&&names(pricingMessageText(t)).includes(target));
      if(!sameTopic||!onlyFace||!barePriceQuestion(q)||history.length-i-2!==delivered.length)return null;
    }
    let confirmed=false;
    for(const reply of delivered){
      const copy=pricingMessageText(reply);
      // Manual technique in a facial explanation is not a separate posture offer.
      const descriptive=onlyFace&&/3D/iu.test(copy)&&!/另外|其他|独立|还有|也有|配套|套餐|另一个/u.test(copy)
        ?copy.replace(/(?:脸型|下颌|线条|轮廓|下半脸).{0,15}做徒手调理/gu,"脸部护理"):copy;
      const mentioned=names(descriptive);
      if(mentioned.some(n=>n!==target&&!(onlyFace&&shared.services.includes(n))&&
        !(n==="1对1体态评估"&&/(?:先|first|intro)/iu.test(copy)&&!/(?:另外|另收|separate|extra fee)/iu.test(copy))))return null;
      if(reply.pricingDeliveredBotMessage&&!reply.verifiedOutboundImageUrl&&
         (mentioned.includes(target)||(both&&/3D/iu.test(copy)&&/9D/iu.test(copy))))confirmed=true;
    }
    return confirmed?target:null;
  }
  return null;
}

// A single active Pulse Wave trial has its own normal amount. Never infer
// standing prices from combo reference values or from customer/staff text.
function pulseTrial(promotions,now){
  const active=getActivePromotions(promotions,new Date(now)).filter(p=>p.linkedService===pulse);
  const p=active[0];
  if(active.length!==1||!p.sendOnPriceQuery||p.sharedOfferKey||p.packages?.length||p.automaticMediaHold||
    p.pricing?.currency!=="MYR"||!/(?:首次体验|first trial)/iu.test(p.caption))return null;
  const prices=verifiedPricesForService(pulse,promotions,"",[],{now});
  if(prices?.length!==1||prices[0].price!=="RM"+p.pricing.offer||prices[0].sessionsIncluded>1)return null;
  return p;
}
function matchesTrialCaption(value,p){
  if(!p)return false;
  const clean=s=>String(s||"").trim().replace(/\r\n/gu,"\n");
  const copy=clean(value);
  return Boolean(copy)&&[p.caption,...Object.values(p.mediaTranslations||{}).map(x=>x?.caption||x)]
    .some(caption=>typeof caption==="string"&&clean(caption)===copy);
}
function matchingTrialImage(turn,p){
  if(!p||!turn?.pricingDeliveredStaffImage||!isVerifiedStaffTurn(turn)||
    (turn.verifiedOutboundImageUrl&&turn.verifiedOutboundImageUrl!==p.imageUrl))return false;
  return matchesTrialCaption(pricingMessageText(turn).replace(/^\[Verified STAFF message\]\s*/u,""),p);
}


// Confirm the referenced amount against a delivered price card. Keep the
// response text-only and never infer a session count from a discount.
function trialQuantityReply({customerText,conversationHistory=[],promotions=[],services,serviceAliases,now=Date.now()}){
  const text=String(customerText||"").trim();
  const match=text.match(/^(?:🎤\s*)?(?:我知道[，, ]*)*(?:现在)?(?:我想知道|请问)?(?:就是)?(?:你们)?(?:这个)?\s*(?:RM\s*)?([一二三四五六七八九零〇0-9]{2,6})\s*(?:是|可以)?(?:做|包含)?(?:多少|几)次[?？。 ]*$/iu);
  if(!match)return null;
  const p=pulseTrial(promotions,now);
  const amount=match[1].replace(/[一二三四五六七八九零〇]/gu,ch=>String("零一二三四五六七八九".indexOf(ch.replace("〇","零"))));
  if(!p||amount!==String(p.pricing.offer)||!services.some(s=>s.name===pulse))return null;
  const turns=conversationHistory.slice(-9);
  if(turns.at(-1)?.role!=="user"||pricingMessageText(turns.at(-1)).trim()!==text)return null;
  const candidates=serviceCandidates(services,serviceAliases);
  let newer=now+60000;
  for(const t of turns.reverse()){
    const at=t.pricingCreatedAtMs,copy=pricingMessageText(t);
    if(!Number.isFinite(at)||at>newer||at<now-3600000)return null;
    newer=at;
    if(matchingTrialImage(t,p)){
      const scope=p.pricing.sessionsIncluded===1?"包含一次护理":"是首次体验的收费，多次护理的配套需要另外确认";
      return {mode:"trial_scope",treatment:pulse,reply:"脉冲波调理 RM"+amount+" "+scope+"哦 😊"};
    }
    if(isVerifiedStaffTurn(t)||findServicesInText(copy,candidates).some(n=>n!==pulse)||
       (copy!==text&&/(?:RM|MYR)\s*\d/iu.test(copy))||
       (t.role==="user"&&(hasClinicalMediaRisk(copy)||/取消|不要|停止|退订|stop/iu.test(copy))))return null;
  }
  return null;
}
module.exports={matchesTrialCaption,clinicalPriceHistory,barePriceQuestion,deliveredPriceContext,recoveryQuestion,pulseTrial,matchingTrialImage,trialQuantityReply};
