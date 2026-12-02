"use strict";
const { hasExplicitPriceRequest } = require("./customerEnquiryEvidence");
const { safeServiceFromCustomer } = require("./initialOfferReplyGuard");
// Last-resort copy correction: it never authorizes a price or media send.
const GENERIC = /^(?:请问你想了解哪(?:一)?项疗程的价格呢？(?:我可以帮你确认|我帮你确认)\s*😊?|Which treatment would you like the price for\? I can help (?:you )?check\s*😊?|Harga untuk rawatan yang mana satu ya\?.*)$/iu;
// Match complete clarification questions, not a price keyword or an
// arbitrary mixed answer. No numeric amounts, advice or image promises.
const CLARIFICATION = [
 /^(?:(?:你好|您好|亲爱的|親愛的|好的|可以的)[，,！!\s]*)?(?:请问|請問|想问|想問|可以请问|可以請問)?\s*(?:你|您)?(?:是)?(?:想|要|想要|希望)?(?:了解|查询|查詢|询问|詢問|知道|问|問)?\s*(?:哪(?:一)?(?:个|個|项|項|种|種|款)|什么|甚麼)(?:的)?(?:护理|護理|疗程|療程|治疗|治療|项目|項目|配套|套餐|服务|服務)(?:配套|套餐)?(?:的)?(?:价格|價格|价钱|價錢|收费|收費|费用|費用|多少钱|多少錢)(?:呢|呀|啊|吗|嗎)?[？?](?:\s*(?:我可以帮你确认|我可以帮您确认|我帮你确认|我帮您确认|我可以幫你確認|我幫你確認)[。！!]?)*[\s😊☺️]*$/u,
 /^(?:(?:hi|hello)[,!\s]+)?(?:(?:may i know|could you tell me|can i check)\s+)?(?:which|what)\s+(?:treatment|service|care package|package|procedure)(?:'s)?(?:\s+(?:price|cost|fee|charges))?(?:\s+(?:would you like(?: to know| to check)?|are you asking about|are you interested in|do you mean|do you want to know))?(?:\s+(?:the price|the cost|the fees?|pricing)(?:\s+for)?)?\?(?:\s*(?:i can help (?:you )?check|i can check (?:for you|with the clinic))[.!]?)?[\s😊☺️]*$/iu,
 /^(?:(?:hai|helo)[,!\s]+)?(?:boleh tahu\s+)?(?:harga|kos|caj)\s+(?:untuk\s+)?(?:rawatan|pakej|servis)\s+(?:yang\s+)?(?:mana|apa)(?:\s+ya)?\?(?:\s*(?:saya boleh (?:bantu )?semak)[.!]?)?[\s😊☺️]*$/iu
];
function isPriceClarification(value,verified=false){
 const text=String(value||"").normalize("NFKC").trim();
 return verified ? /(?:价格|價格|价钱|價錢|收费|收費|费用|費用|多少钱|多少錢|\b(?:price|cost|fees?|charges?|pricing|harga|kos|caj)\b)/iu.test(text) && CLARIFICATION.some(pattern=>pattern.test(text)) : GENERIC.test(String(value||"").trim());
}
const STAFF = /^\[Verified STAFF message\]/u;
const TWO = /\b3\s*d\b.*(?:和|与|及|、|and|&)\s*9\s*d\b|\b9\s*d\b.*(?:和|与|及|、|and|&)\s*3\s*d\b/iu;
function improveRepeatedPriceClarification({
 customerText,reply,conversationHistory=[],services=[],serviceAliases=[],language="zh",
 allowFirstContext=false, verifiedContextOnly=false, now=Date.now(),
}={}) {
 const original=String(reply||"");
 if(!isPriceClarification(original,verifiedContextOnly))return {reply:original,changed:false};
 const history=Array.isArray(conversationHistory)?conversationHistory.slice(-12):[];
 const hadPriorClarification=history.some(t=>t?.role==="assistant"&&isPriceClarification(t.content,verifiedContextOnly));
 if(!hadPriorClarification && !allowFirstContext)return {reply:original,changed:false};
 if(history.some(t=>t?.pricingStaffAuthored===true||
     (t?.role==="assistant"&&STAFF.test(String(t.content||"")))))
   return {reply:original,changed:false};
 const customerTurns=history.filter(t=>t?.role==="user").slice(-4);
 // Even the first generic clarification is wrong when the customer has
 // already selected a treatment in THIS conversation. This does not grant
 // permission to quote any amount or send promotion media.
 if(!(hasExplicitPriceRequest(customerText)||
      customerTurns.some(t=>hasExplicitPriceRequest(t.content))))
   return {reply:original,changed:false};
 let chosen=null;
 if(verifiedContextOnly){
   // Reuse independently bounded pricing context rather than a model guess.
   const {resolveClarifiedPriceService}=require("./priceClarificationContext");
   const {resolveEstablishedTreatmentPrice}=require("./priceConversationRecovery");
   const prior=history.at(-2);
   const {isRecentPricingThread}=require("./priceFollowUpContext");
   const clarified=history.length>=3 && isRecentPricingThread(history,history.length-3,now) &&
     prior?.role==="assistant" && prior.pricingDeliveredBotMessage===true &&
     prior.pricingStaffAuthored!==true
     ? resolveClarifiedPriceService({customerText,conversationHistory:history,services,serviceAliases,now}):null;
   const deliveredContext=history.every(t=>t?.role!=="assistant"||t.pricingDeliveredBotMessage===true);
   chosen=clarified?services.find(s=>s.name===clarified):deliveredContext?
     resolveEstablishedTreatmentPrice({customerText,session:history,services,serviceAliases,now}):null;
   if(!chosen)return {reply:original,changed:false};
 } else chosen=safeServiceFromCustomer(customerText,services,serviceAliases);
 if(!chosen) {
  const earlier=customerTurns.map(t=>safeServiceFromCustomer(t.content,services,serviceAliases)?.name).filter(Boolean);
  if(new Set(earlier).size===1)chosen=services.find(s=>s.name===earlier[0])||null;
 }
 // The assistant may have just explained a single named treatment after
 // a short customer "PM" or "how does it work?". Recognise the topic for
 // a safe STAFF-confirmation message only, never as pricing authorization.
 // Do not inherit a mixed 3D/9D menu, clinical review or a staff echo.
 if(!chosen && allowFirstContext && history.length>=3 && customerTurns.length>=2) {
   const explained=history.filter(t=>t?.role==="assistant"&&!GENERIC.test(String(t.content||"").trim()))
     .slice(-4).map(t=>safeServiceFromCustomer(t.content,services,serviceAliases)?.name)
     .filter(Boolean);
   if(explained.length && new Set(explained).size===1 &&
     !history.some(t=>t?.role==="assistant"&&TWO.test(String(t.content||""))))
     chosen=services.find(s=>s.name===explained[0])||null;
 }
 const two=!chosen&&TWO.test(String(customerText||""))&&
   !/(?:组合|組合|combo|combination|套餐|配套|[+＋])/iu.test(customerText);
 if(!chosen&&!two)return {reply:original,changed:false};
 if(!hadPriorClarification && !history.some(t=>t?.role==="assistant") &&
    !customerTurns.slice(0,-1).some(t=>safeServiceFromCustomer(t.content,services,serviceAliases)))
   return {reply:original,changed:false};
 const locale=String(language||"").toLowerCase();
 const label=two?"3D 小颜术和9D 逆龄抗衰":verifiedContextOnly
   ?require("./verifiedPriceReply").localizedPriceServiceName(chosen.name,locale):chosen.name;
 const message=locale.startsWith("en")
   ?"For "+label+", the centre needs to confirm the current price so we don't give you an incorrect amount."
   :locale.startsWith("ms")
     ?"Untuk "+label+", pihak pusat perlu mengesahkan harga terkini supaya jumlah yang diberikan tepat."
     :"关于"+label+"的费用，我这边暂时无法核对准确金额，需要由门店同事确认，避免给错报价。";
 return {reply:message,changed:true};
}
module.exports={improveRepeatedPriceClarification,isPriceClarification};
