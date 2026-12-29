"use strict";

// A customer can request a current First Trial/promotion without asking an
// explicit monetary question. This only supplies customer-led intent and a
// bounded, independently selected treatment. It never supplies prices or media.
const { stripFutureFollowUpPermission, hasExplicitPackageOptionsRequest, hasExplicitPriceRequest,
  hasFuturePromotionPermissionWithoutPrice, hasDeclinedCommercialEnquiry, isGenericEnglishAmountQuestion, isGenericChineseFeeQuestion,
  isStandalonePriceQuestion } = require("./customerEnquiryEvidence");
const { safeServiceFromCustomer } = require("./initialOfferReplyGuard");
const { serviceCandidates, findServicesInText } = require("./conversationPromptContext");
const { isVerifiedStaffTurn } = require("./priceFollowUpContext");
const { hasClinicalMediaRisk } = require("./aiReviewPolicy");

const OFFER = /(?:优惠|優惠|促销|促銷|特价|特價|折扣|体验价|體驗價|好康|\b(?:promos?|promosi|tawaran|diskaun|promotions?|offers?|discounts?|deals?|first[\s-]*(?:try|trial)|trial[\s-]*(?:offer|price))\b)/iu;
const SHORT_OFFER = /^(?:优惠|優惠|促销|促銷|特价|特價|first[\s-]*(?:try|trial)|promo|promosi|promotion|offer|discount)[\s?？!！。~]*$/iu;
const DIRECT_REQUEST = /(?:[?？]|吗|嗎|呢|(?:有|有什么|有什麼|有没有|有沒有|想|请问|請問|麻烦|麻煩|发我|發我|给我|給我).{0,65}(?:优惠|優惠|促销|促銷|特价|特價|折扣|first[\s-]*(?:try|trial))|\b(?:any|have|has|got|available|what|which|show|send|can|could|do|does|ada|boleh|nak|mahu)\b)/iu;
const FUTURE_ONLY = /(?:以后|以後|之后|之後|将来|將來|未来|未來|下个月|下個月|下次有|有优惠再|有優惠再|到时候|到時候|\b(?:next\s+(?:month|time)|later|in\s+the\s+future|when\s+(?:there(?:'s| is)|available))\b)/iu;
const DECLINE = /(?:不要|不用|不需要|不想|拒绝|拒絕|别发|別發|别给|別給).{0,28}(?:优惠|優惠|促销|促銷|折扣|特价|特價|promo|offer|first[\s-]*trial)|\b(?:no|don't|do\s+not|not)\b.{0,24}\b(?:offers?|promos?|discounts?)\b/iu;
const COMMENT_ONLY = /(?:优惠|優惠|折扣|促销|促銷).{0,14}(?:太贵|太貴|太少|不错|不錯|很好|还行|還行|已经看过|已經看過|看过了|看過了|收到了|收到啦)|(?:已经|已經|刚|剛|之前).{0,20}(?:看过|看過|收到)(?:优惠|優惠|促销|促銷)|\b(?:already\s+(?:seen|received)|too\s+expensive|looks\s+good)\b/iu;
const RESET = /(?:换个|換個|改聊|另一|另外|其他|其它|全部|所有|价目表|價目表|不同疗程|不同療程|不想了解|不要这个|不要這個|\b(?:instead|switch|different|another|other\s+treatments?|all\s+(?:the\s+)?(?:prices|treatments)|price\s+list|stop|unsubscribe)\b)/iu;
// Only the current, staff-free conversation can carry a verified selection.
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SOFT_CURRENT_OFFER = /(?:新客|新人).{0,12}(?:福利|礼遇|禮遇|體驗|体验|活动|活動|特別|特别)|(?:体验|體驗|首次|初次|首访|首訪).{0,12}(?:活动|活動|礼遇|禮遇|方案|特别|特別)|(?:最近|近期|目前|现在|現在).{0,14}(?:活动|活動|福利|礼遇|禮遇|好康)|\b(?:new[\s-]*(?:client|customer)[\s-]*(?:benefits?|perks?|specials?)|introductory[\s-]*(?:offer|deal|trial)|welcome[\s-]*offer|special[\s-]*deal)\b/iu;
const REQUEST_MARKER = /(?:有(?:什么|什麼|没有|沒有)?|有没有|有沒有|可以|能|请问|請問|想知道|想了解|什么|什麼|哪些|哪种|哪種|呢|吗|嗎|发我|發我|给我|給我|\b(?:any|what|which|do|does|have|has|available|can|could|send|show|ada|boleh|nak|mahu)\b)/iu;

// Split compound requests before evaluating current intent. In particular,
// "现在有First Trial吗？以后有优惠也发我" asks TWO different things.
// Future permission, refusals and comments never authorize today's graphic.
// Whole-clause requests only; a comment about sharing a promo is not a request.
function explicitOfferDetailsRequest(value) {
  const current=String(value||"").normalize("NFKC").trim();
  return /^(?:(?:yes|yeah|ya|okay|ok)\s*[, ]+\s*)?(?:if\s+(?:the|this|that)\s+(?:promo(?:tion)?|offer)\s+is\s+still\s+available|(?:please\s+)?(?:let me know|tell me|explain|share|show me|send me|give me)(?:\s+(?:more(?:\s+(?:details|information))?|the details|details|information))?\s+(?:about|of|on|for)\s+(?:this|that|the|your|current)\s+(?:promo(?:tion)?|offer|deal|package)(?:\s+first)?|(?:please\s+)?(?:what|which)\s+(?:is\s+)?(?:your|the|this)\s+(?:promo(?:tion)?|offer)(?:\s+that\s+(?:you|u)\s+offer)?)(?:\s+(?:please|pls|plz))?[\s?!.]*$/iu.test(current) ||
    /^(?:(?:anything|anyway)\s*[, ]+\s*)?(?:i\s+(?:want|wanted|would like)\s+to\s+know\s+)?what\s+is\s+your\s+promo(?:tion)?(?:\s+that\s+(?:you|u)\s+offer)?[\s?!.]*$/iu.test(current) ||
    /^(?:(?:请问|請問|可以|能不能|想|我想|麻烦|麻煩|先|请|請)\s*){0,3}(?:了解|知道|告诉我|告訴我|介绍|介紹)(?:一下|更多|多一点|多一點)?(?:目前|现在|現在|这个|這個|你们的|你們的)?(?:优惠|優惠|促销|促銷)(?:详情|詳情|内容|內容|细节|細節)?[\s吗嗎呢呀啊?？。！!]*$/u.test(current) ||
    /^(?:(?:boleh|nak|mahu|ingin)\s+)?(?:tahu|terangkan|kongsi)\s+(?:lebih\s+lanjut\s+(?:tentang|mengenai)\s+|detail(?:s)?\s+|butiran\s+)?(?:promo(?:si)?|tawaran)(?:\s+(?:ni|ini|tu|itu|dulu|sekarang|terkini)){0,3}[\s?!.]*$/iu.test(current);
}

function currentOfferRequestText(message, { modelOfferQuery = false } = {}) {
  const original = String(message || "").normalize("NFKC").trim();
  if (!original || original.length > 450 || hasClinicalMediaRisk(original)) return "";
  if (!FUTURE_ONLY.test(original)&&!DECLINE.test(original)&&!COMMENT_ONLY.test(original)&&!RESET.test(original)&&explicitOfferDetailsRequest(original))return original;
  if(hasDeclinedCommercialEnquiry(original))return "";
  const clauses = original.split(/[，,。.!！;；\n?？]+/u).map(s => s.trim()).filter(Boolean);
  const current = clauses.filter((clause) => {
    if (FUTURE_ONLY.test(clause) || DECLINE.test(clause) ||
        COMMENT_ONLY.test(clause)) return false;
    const text = stripFutureFollowUpPermission(clause).text.trim();
    if (!text) return false;
    return hasExplicitPackageOptionsRequest(text) ||
      (OFFER.test(text) &&
        (SHORT_OFFER.test(text) || DIRECT_REQUEST.test(text))) ||
      // The existing AI packageQuery is a useful semantic hint for natural
      // newcomer/introductory wording. It cannot invent a customer request:
      // independently require present-tense promotional language and a
      // customer-authored question/request, plus a separately verified service.
      (modelOfferQuery === true && SOFT_CURRENT_OFFER.test(text) &&
        REQUEST_MARKER.test(text));
  });
  return current.join("。");
}

function isCurrentOfferEnquiry(message, options = {}) {
  return Boolean(currentOfferRequestText(message, options));
}

// A model, old CRM service, or ad alone cannot choose a promotion. Require
// the customer to have named one configured treatment and for the bot to have
// acknowledged that treatment within this fresh, staff-free conversation.
// All timestamp and conflict checks are fail-closed.
function resolveCurrentOfferService({
  customerText, conversationHistory = [], services = [], serviceAliases = [],
  modelOfferQuery = false, now = Date.now(),
} = {}) {
  const currentRequest = currentOfferRequestText(customerText, { modelOfferQuery });
  if (!currentRequest || !Number.isFinite(now)) return null;
  const turns = Array.isArray(conversationHistory) ? conversationHistory : [];
  const last = turns.at(-1);
  if (last?.role !== "user" ||
      String(last.content || "").trim() !== String(customerText || "").trim() ||
      !Number.isFinite(last.pricingCreatedAtMs) ||
      last.pricingCreatedAtMs > now + 60_000 ||
      now - last.pricingCreatedAtMs > MAX_AGE_MS) return null;
  // Even a freshly named treatment cannot override an intervening verified
  // staff reply. A previous session outside this short window is unrelated.
  for (let i = turns.length - 2; i >= 0; i--) {
    const prior = turns[i];
    if (prior?.role !== "assistant" && prior?.role !== "user") continue;
    const at = prior.pricingCreatedAtMs;
    if (!Number.isFinite(at) || at > now + 60_000) return null;
    if (now - at > MAX_AGE_MS) break;
    if (isVerifiedStaffTurn(prior)) return null;
  }
  const candidates = serviceCandidates(services, serviceAliases);
  const current = safeServiceFromCustomer(currentRequest, services, serviceAliases);
  const currentMentions = [...new Set(findServicesInText(currentRequest, candidates))];
  if (currentMentions.length > 1 || (currentMentions.length && !current)) return null;
  if (current) return current;

  let customerTurns = 0;
  let lastTimestamp = now + 60_000;
  let sawCurrent = false;
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (turn?.role !== "assistant" && turn?.role !== "user") continue;
    const at = turn.pricingCreatedAtMs;
    if (!Number.isFinite(at) || at > lastTimestamp ||
        at > now + 60_000 || now - at > MAX_AGE_MS) return null;
    lastTimestamp = at;
    if (isVerifiedStaffTurn(turn)) return null;
    if (turn.role !== "user") continue;
    if (!sawCurrent) {
      sawCurrent = true;
      continue;
    }
    customerTurns += 1;
    if (customerTurns > 8) return null;
    const text = String(turn.content || "").trim();
    if (!text || RESET.test(text) || DECLINE.test(text) ||
        hasClinicalMediaRisk(text)) return null;
    const matches = [...new Set(findServicesInText(text, candidates))];
    const named = safeServiceFromCustomer(text, services, serviceAliases);
    if (matches.length > 1 || (matches.length && !named)) return null;
    if (!named) continue;
    const acknowledgements = turns.slice(i + 1, -1).filter(t => t?.role === "assistant");
    if (!acknowledgements.some(t =>
      findServicesInText(String(t.content || ""), candidates).includes(named.name)
    )) return null;
    return named;
  }
  return null;
}

// Reopening a dormant lead with a NEW current promotion question is not
// permission to repeat an old quote. Only the customer's topic may carry
// forward, and only across bounded, complete, trusted conversation evidence.
const RETURNING_OFFER_DAYS=30;
// This is a scope check, not another independent promotion classifier.
// Reuse the shared intent detector; only generic enquiry words may remain.
// Unknown subjects (e.g. a massage promotion), quantities, future dates,
// specific fees and explicit topic changes must not revive an older topic.
function isGenericCurrentPromotionQuestion(text){
  // Remove conversational particles only at the end, never a subject.
  const current=String(text||"").normalize("NFKC").trim()
    .replace(/\s+(?:ah|ar|lah|leh|lor|ya|x|tak|ke|pls|plz)(?=[\s?？.!！]*$)/iu,"");
  if(!current||current.length>115||FUTURE_ONLY.test(current)||DECLINE.test(current)||
     COMMENT_ONLY.test(current)||RESET.test(current)||
     /(?:\b(?:bulan depan|minggu depan|nanti|kelak|akan datang|last month|previous|expired|past|next|tomorrow|not|no|never|tak nak|tidak mahu|jangan)\b|上个月|上個月|之前|过期|過期|去年|明年|没有兴趣|沒有興趣)/iu.test(current)||
     (!OFFER.test(current)&&!explicitOfferDetailsRequest(current))||!isCurrentOfferEnquiry(current,{modelOfferQuery:true}))return false;
  if (explicitOfferDetailsRequest(current))return true;
  const genericChinese=/(?:这个月|這個月|本月|这一次|這一次|这次|這次|现在|現在|目前|近期|最近|今天|今日|还有|還有|有没有|有沒有|有什么|有什麼|什么|什麼|哪些|哪种|哪種|哪项|哪項|请问|請問|想了解|想知道|想问|想問|可以|能否|麻烦|麻煩|发给我|發給我|发我|發我|给我|給我|看看|看下|了解|最新|新的|优惠|優惠|促销|促銷|特价|特價|折扣|体验价|體驗價|配套|套餐|活动|活動|福利|好康|亲|親|您好|你好|我们|我們|你们|你們|店里|店裡|有|的|呢|吗|嗎|呀|啊|哦|啦|哈)/gu;
  const genericWords=/\b(?:hi|hello|hey|please|what|which|are|is|there|any|do|does|you|have|has|got|can|could|i|we|see|know|ask|about|show|send|tell|me|us|the|your|our|current|latest|new|special|available|now|this|month|currently|today|at|moment|promo|promos|promotion|promotions|offer|offers|discount|discounts|deal|deals|packages?|for|hai|boleh|tahu|nak|mahu|apa|ada|promosi|tawaran|diskaun|semasa|terkini|sekarang|bulan|ini|hari|tak|ke|ya|yang|lain|lagi|saya|kami|anda|pakej|masih|pic|pics|picture|pictures|image|images|photo|photos|poster|graphic|graphics|flyer|pls|plz)\b/giu;
  return !current.replace(genericChinese,"").replace(genericWords,"")
    .replace(/[\s\p{P}\p{Extended_Pictographic}\uFE0F\u200D]+/gu,"");
}
// A bounded, subject-free current amount question can reopen verified
// treatment context. Never infer a treatment from a bare quantity, a
// repeat-session price question, a budget, or a different fee.
function isGenericCurrentPriceQuestion(value){
  const text=String(value||"").normalize("NFKC").trim()
    .replace(/\s+(?:ah|ar|lah|leh|lor|ya|pls|plz)(?=[\s?？.!！]*$)/iu,"");
  if(!text||text.length>115||FUTURE_ONLY.test(text)||DECLINE.test(text)||RESET.test(text)||
    hasClinicalMediaRisk(text)||hasFuturePromotionPermissionWithoutPrice(text)||
    !hasExplicitPriceRequest(text)||
    /(?:之后|之後|过后|過後|下次|第二次|续费|續費|原价|原價|订金|訂金|押金|预算|預算|免费|免費|\b(?:after|subsequent|repeat|normal|regular|deposit|budget|free|previous|last|next|no|not|never|refund|consultation|assessment)\b)/iu.test(text))return false;
  // Generic amount helpers already enforce question scope. The additional
  // reference forms are deliberately whole-message matches.
  return isGenericEnglishAmountQuestion(text)||isGenericChineseFeeQuestion(text)||
    isStandalonePriceQuestion(text)||
    /^(?:(?:请问|請問|想问|想問|想了解|现在|現在|目前|之前那个|之前那個|这个|這個|那个|那個)\s*){0,3}(?:多少钱|多少錢|几多钱|幾多錢|几钱|幾錢|什么价|什麼價|价钱|價錢|价格|價格|收费|收費|费用|費用)(?:\s*(?:多少|如何|怎么|怎麼|呢|呀|啊|哦|吗|嗎|一下|看看))*[\s?？.!！。]*$/iu.test(text)||
    /^(?:(?:hi|hello|please|pls)\s+)?(?:how much(?:\s+(?:is|for)\s+(?:this|that|it))?|(?:can|could)\s+(?:you\s+)?(?:send|share|show)(?:\s+me)?\s+(?:the\s+)?(?:pricing|price)(?:\s+(?:pic|picture|image|graphic|poster))?|(?:price|pricing)\s+(?:pic|picture|image|graphic|poster)|(?:berapa|brp|brapa)\s+(?:harga|rm|kos|ringgit)(?:\s+(?:ini|itu))?|harga\s+(?:berapa|brp|brapa))[\s?？.!！]*$/iu.test(text);
}
// Clinic-wide lists, relative affordability questions and seasonal offers
// need selection/clarification, not an automatic quote for an old topic.
function isBroadCommercialQuestion(value){
  const text=String(value||"").normalize("NFKC").trim();
  if(!text||text.length>450||FUTURE_ONLY.test(text)||DECLINE.test(text)||COMMENT_ONLY.test(text)||
     hasClinicalMediaRisk(text)||hasFuturePromotionPermissionWithoutPrice(text)||
     /(?:不要|不用|不需要|拒绝|拒絕|退款|取消|\b(?:stop|unsubscribe|no|not|don't|do not|refund|cancel|deposit)\b)/iu.test(text))return false;
  return /(?:价目表|價目表|收费表|收費表|(?:全部|所有|其他|其它)(?:疗程|療程|护理|護理|优惠|優惠|促销|促銷).{0,25}(?:收费|收費|价格|價格|价钱|價錢|多少|优惠|優惠)|(?:有|有没有|有沒有).{0,12}(?:便宜|实惠|實惠).{0,12}(?:吗|嗎|配套|套餐|的)|(?:圣诞|聖誕|新年|农历新年|農曆新年).{0,12}(?:优惠|優惠|促销|促銷)|\b(?:price|pricing|rate)\s*list\b|\b(?:all|other)\s+(?:your\s+)?(?:promotions?|promos?|offers?|prices?|deals?)\b|\b(?:any|have|got|is there|do you have)\b.{0,25}\b(?:cheaper|more affordable|budget-friendly)\b|\b(?:any|have|got|what)\b.{0,25}\b(?:xmas|christmas|cny|new year)\b.{0,20}\b(?:deals?|promos?|promotions?|offers?)\b|\b(?:senarai\s+harga|semua\s+(?:promosi|harga)|ada\s+(?:pakej\s+)?(?:lebih\s+)?murah)\b)/iu.test(text);
}
function isGenericCurrentCommercialQuestion(text){
  return isGenericCurrentPromotionQuestion(text)||isGenericCurrentPriceQuestion(text);
}
// A seasonal or price-relative request cannot be satisfied by simply
// selecting a treatment. The requested campaign or relative option must
// still be independently verified by the ordinary package resolver.
function isUnscopedPriceListQuestion(text){
  return isBroadCommercialQuestion(text)&&
    /(?:价目表|價目表|收费表|收費表|(?:全部|所有)(?:疗程|療程|护理|護理|优惠|優惠|促销|促銷)|\b(?:price|pricing|rate)\s*list\b|\ball\s+(?:your\s+)?(?:promotions?|promos?|offers?|prices?|deals?)\b|\b(?:senarai\s+harga|semua\s+(?:promosi|harga))\b)/iu.test(String(text||""));
}
function isMultipleTreatmentCommercialQuestion({customerText,services=[],serviceAliases=[]}={}){
  const text=String(customerText||"").trim();
  if(!text||hasClinicalMediaRisk(text)||hasFuturePromotionPermissionWithoutPrice(text))return false;
  const names=new Set(findServicesInText(text,serviceCandidates(services,serviceAliases)));
  return names.size>1&&(hasExplicitPriceRequest(text)||isCurrentOfferEnquiry(text,{modelOfferQuery:true}));
}
// Only a focused promotion selection question can bridge a bare service
// answer. This is also used by the text guard to retain valid AI wording.
function isCurrentPromotionClarification(value){
  const text=String(value||"").normalize("NFKC").trim();
  if(!text||text.length>160||
     !/[?？]\s*[\p{Extended_Pictographic}\uFE0F\s]*$/u.test(text)||
     /(?:\p{N}|RM|MYR|免费|免費|赠送|贈送|预约|預約|安排时间|安排時間|周末|週末|平日|过来|過來|星期|几时|幾時|押金|订金|訂金|\b(?:free|complimentary|gift|booking|appointment|book|weekday|weekend|deposit|tempah|temujanji|percuma)\b)/iu.test(text)||
     hasClinicalMediaRisk(text))return false;
  return /^(?:请问|請問|想问|想問|想了解|你想|您想|请告诉|請告訴|which|what|may i know|could you tell me|promosi|pakej|rawatan|anda|nak|boleh)/iu.test(text)&&
    /(?:哪(?:一)?(?:项|項|种|種|个|個)?|什么|什麼|\b(?:which|what|mana|apa)\b)/iu.test(text)&&
    /(?:护理|護理|疗程|療程|配套|套餐|项目|項目|\b(?:treatments?|packages?|services?|rawatan|pakej)\b)/iu.test(text)&&
    // The immediately preceding generic promotion question supplies the
    // commercial context. A focused treatment-selection question need not
    // repeat "promotion"; booking, fees and clinical wording remain excluded.
    (OFFER.test(text)||/(?:想(?:了解|知道|选|選|问|問)|感兴趣|感興趣|\b(?:interested in|would you like|want to (?:know|learn|choose)|(?:ingin|nak|mahu)\s+(?:tahu|pilih|ketahui)|berminat)\b)/iu.test(text))&&
    !require("./initialOfferReplyGuard").hasTreatmentPriceContent(text);
}
function resolveClarifiedCurrentOfferService({customerText,conversationHistory=[],services=[],serviceAliases=[],now=Date.now()}={}){
  const turns=Array.isArray(conversationHistory)?conversationHistory:[];
  if(turns.length<3||!Number.isFinite(now))return null;
  const [earlier,question,last]=turns.slice(-3);
  const current=String(customerText||"").normalize("NFKC").trim();
  if(earlier?.role!=="user"||question?.role!=="assistant"||last?.role!=="user"||
     String(last.content||"").normalize("NFKC").trim()!==current||
     !(isGenericCurrentCommercialQuestion(earlier.content)||isUnscopedPriceListQuestion(earlier.content))||!isCurrentPromotionClarification(question.content)||
     question.pricingDeliveredBotMessage!==true||question.verifiedOutboundImageUrl||
     isVerifiedStaffTurn(question)||hasClinicalMediaRisk(current))return null;
  const times=[earlier,question,last].map(t=>t.pricingCreatedAtMs);
  if(times.some(t=>!Number.isFinite(t)||t>now+60000||t<now-MAX_AGE_MS)||
     times[0]>times[1]||times[1]>times[2]||times[2]-times[0]>MAX_AGE_MS)return null;
  // Do not bridge an active staff conversation, including one immediately
  // preceding the promotion enquiry. Older independent sessions are separate.
  for(let i=turns.length-4;i>=0;i--){
    const t=turns[i],at=t?.pricingCreatedAtMs;
    if(!Number.isFinite(at)||at>times[0])return null;
    if(at<now-MAX_AGE_MS)break;
    if(isVerifiedStaffTurn(t))return null;
  }
  const candidates=serviceCandidates(services,serviceAliases);
  const selected=safeServiceFromCustomer(current,services,serviceAliases);
  if(!selected||selected.name==="1对1体态评估"||findServicesInText(current,candidates).length!==1)return null;
  // Only a whole configured name/alias, not a clinical or new service
  // question that happens to contain a treatment name.
  const key=v=>String(v||"").normalize("NFKC").toLowerCase().replace(/[\s?？.!！。]+/gu,"");
  const named=candidates.find(c=>c.name===selected.name);
  return named?.terms.some(term=>key(term.value)===key(current))?selected:null;
}
// These turns do not select a different service or a separate paid fee.
// Keep this bounded and whole-message based; arbitrary questions and
// unsupported messages still invalidate historical pricing evidence.
function neutralReturningOfferTurn(value) {
  const t=String(value||"").normalize("NFKC").trim();
  if(!t||t.length>240)return false;
  return /^(?:where\s+(?:are\s+(?:you|u)(?:\s+located)?|is\s+(?:your|the)\s+(?:clinic|centre|center))|(?:what(?:'s| is)\s+)?(?:your\s+)?(?:address|location|opening hours|business hours)|(?:is\s+)?(?:your\s+|the\s+)?(?:shop\s*lot|clinic|centre|center|unit)\s+(?:on\s+)?(?:the\s+)?(?:ground|first|second|\d+(?:st|nd|rd|th)?)\s+floor(?:\s+or)?|(?:an?\s+)?office\s+building|(?:which|what)\s+floor|(?:is\s+there\s+)?(?:parking|lift|elevator)|(?:你们|你們|诊所|診所)?(?:在哪里|在哪裡|在哪|地址|几楼|幾樓|有停车位吗|有停車位嗎|营业时间|營業時間)|alamat(?:\s+di\s+mana)?|lokasi|tingkat\s+berapa|waktu\s+operasi)[\s?？.!！。]*$/iu.test(t) ||
    /^(?:(?:english|chinese|mandarin|malay|bahasa melayu)(?:\s+(?:info|information))?(?:\s+(?:please|pls|plz))?|(?:in|speak)\s+(?:english|chinese|mandarin|malay)|华语|華語|中文|英文|马来文|馬來文)[\s?？.!！。]*$/iu.test(t) ||
    /^(?:thank you for your message[.!]?\s+we(?:’|'| a)re unavailable right now,?\s+but rest assured,?\s+we will respond as soon as possible[!\s.\p{Extended_Pictographic}\uFE0F]*?)$/iu.test(t);
}
function isUnansweredOfferCallback(value) {
  return /^(?:(?:please|pls|plz)\s+(?:explain|answer)(?:\s+(?:it|me|my question))?|(?:i(?:['’]m| am)\s+(?:still\s+)?waiting\s+for\s+(?:your|an|the)\s+(?:explanation|answer|reply))|(?:(?:and|but)\s+)?(?:the question i asked (?:you|u) (?:didn['’]t|did not) answer|(?:you|u) (?:still |haven['’]t |have not |didn['’]t |did not )?answer(?:ed)?\s+my question|(?:you|u) are repeating yourself)|(?:请|請|麻烦|麻煩)?(?:解释|解釋|回答)(?:一下|我)?|(?:你|您)(?:还|還)?(?:没|沒|没有|沒有)回答我的问题|(?:你|您)一直重复|(?:tolong|sila)\s+(?:jelaskan|jawab)(?:\s+soalan\s+saya)?|(?:masih\s+)?belum\s+jawab\s+soalan\s+saya)[\s?？.!！。]*$/iu.test(String(value||"").normalize("NFKC").trim());
}
function pendingOfferRequestIndex(turns,now) {
  // A callback is only commercial if there is a recent, explicitly requested
  // promotion with intervening delivered replies and no monetary answer.
  let sawReply=false;
  for(let i=turns.length-2;i>=0;i--){
    const t=turns[i],raw=String(t?.content||"").trim(),at=t?.pricingCreatedAtMs;
    if(!Number.isFinite(at)||at>now+60000||now-at>MAX_AGE_MS||isVerifiedStaffTurn(t)||!raw)return -1;
    if(t.role==="assistant"){
      if(t.pricingDeliveredBotMessage!==true||t.verifiedOutboundImageUrl||/(?:\b(?:RM|MYR)\s*\d|(?:免费|免費|complimentary|free of charge|percuma))/iu.test(raw))return -1;
      sawReply=true;
    }else if(t.role==="user"){
      if(isGenericCurrentPromotionQuestion(raw))return sawReply?i:-1;
      if(!isUnansweredOfferCallback(raw))return -1;
    }else return -1;
  }
  return -1;
}
// This is a review signal, never independent authority to quote or send media.
// A new topic, staff response or actual quoted price closes the scan. A
// social farewell does not silently resolve a customer's unanswered request.
function unresolvedOfferForFollowUp(messages,now=Date.now()){
  const turns=Array.isArray(messages)?messages.slice(-20):[];
  let latestRequest=null, sawReply=false, inadequateReply=false;
  for(let i=turns.length-1;i>=0;i--){
    const t=turns[i],raw=String(t?.content||"").trim();
    const at=new Date(t?.created_at??t?.pricingCreatedAtMs??NaN).getTime();
    if(!raw||!Number.isFinite(at)||at>now+60000||now-at>MAX_AGE_MS)return null;
    if(t.role==="assistant"){
      if(t.sent_by_username||isVerifiedStaffTurn(t))return null;
      if(t.is_automated_follow_up===true)continue;
      if(!["delivered","read"].includes(t.delivery_status)&&t.pricingDeliveredBotMessage!==true)return null;
      if(/(?:\b(?:RM|MYR)\s*\d|(?:免费|免費|complimentary|free of charge|percuma))/iu.test(raw))return null;
      sawReply=true;
      inadequateReply ||= require("./aiSilentReviewPolicy").isIncompleteAnswer(raw,"Explain the promotion") ||
        /^(?:which day would be convenient|what day (?:is|would be) convenient|when (?:are you|would you be) free|你(?:什么时候|哪天)方便|bila anda lapang)[^?？]{0,100}[?？\s]*$/iu.test(raw);
      continue;
    }
    if(t.role!=="user")return null;
    if(/^(?:good night|bye|晚安|再见|再見|selamat malam|ok(?:ay)?|thanks?|thank you|谢谢|謝謝|terima kasih)[\s.!！。\p{Extended_Pictographic}\uFE0F]*$/iu.test(raw))continue;
    if(isUnansweredOfferCallback(raw)){latestRequest??=t;continue;}
    if(isGenericCurrentPromotionQuestion(raw)){
      if(!sawReply)return null;
      return latestRequest||inadequateReply ? (latestRequest||t) : null;
    }
    return null;
  }
  return null;
}
function resolveReturningCurrentOfferService({customerText,conversationHistory=[],services=[],serviceAliases=[],now=Date.now()}={}){
  const current=String(customerText||"").normalize("NFKC").trim();
  if(!Number.isFinite(now)||!(isGenericCurrentCommercialQuestion(current)||isUnansweredOfferCallback(current)))return null;
  const turns=Array.isArray(conversationHistory)?conversationHistory:[];
  if(turns.length<3||turns.length>100||turns.at(-1)?.role!=="user"||
     String(turns.at(-1).content||"").normalize("NFKC").trim()!==current)return null;
  const candidates=serviceCandidates(services,serviceAliases);
  if(findServicesInText(current,candidates).length)return null;
  let later=now+60000;
  for(let i=turns.length-1;i>=0;i--){
    const t=turns[i],at=t?.pricingCreatedAtMs;
    if(!["user","assistant"].includes(t?.role)||!Number.isFinite(at)||at>later||
       at<now-RETURNING_OFFER_DAYS*86400000)return null;
    later=at;
  }
  if(now-turns.at(-1).pricingCreatedAtMs>MAX_AGE_MS)return null;
  const pendingIndex=pendingOfferRequestIndex(turns,now);
  if(isUnansweredOfferCallback(current)&&pendingIndex<0)return null;
  const {pricingMessageText,assistantIntroducesCompetingPaidService}=require("./priceFollowUpContext");
  const {hasExplicitPriceRequest}=require("./customerEnquiryEvidence");
  const {checkKeywordTriggers,isExplicitStaffRequest,isActiveSafetyConcern}=require("./attentionTriggers");
  const before=turns.slice(0,-1);
  const genericConcernAnswer=/^(?:(?:针对|針對)(?:全部|全脸|全臉|整脸|整臉)|(?:全部|全脸|全臉|整脸|整臉)|(?:想)?了解(?:过程|過程|流程|效果|时间|時間|详情|詳情)|不确定|不確定|好的?|谢谢|謝謝|明白了|收到|not sure|all (?:areas|of them)|whole face|(?:the )?(?:process|duration|details)|ok(?:ay)?|thanks?|thank you|baik|terima kasih)[\s.!！。😊]*$/iu;
  const concernPrompt=/(?:哪一|哪块|哪塊|哪方面|部位|针对|針對|过程|過程|流程|效果|了解|which area|concern|process|details|bahagian|proses)/iu;
  let selected=null,anchor=-1,userCount=0;
  for(let i=before.length-1;i>=0;i--){
    const t=before[i],raw=pricingMessageText(t).trim();
    if(isVerifiedStaffTurn(t)||!raw)return null;
    if(t.role!=="user")continue;
    if(++userCount>100||hasClinicalMediaRisk(raw)||isExplicitStaffRequest(raw)||isActiveSafetyConcern(raw)||checkKeywordTriggers(raw))return null;
    const request=stripFutureFollowUpPermission(raw).text.trim();
    const names=[...new Set(findServicesInText(request,candidates))];
    if(names.length>1)return null;
    if(names.length===1){
      const named=safeServiceFromCustomer(request,services,serviceAliases);
      if(!named||named.name!==names[0]||named.name==="1对1体态评估"||RESET.test(request)||DECLINE.test(request))return null;
      selected=named;anchor=i;break;
    }
    // Allow the customer's actual short response to an explained concern,
    // or earlier price question without a new topic. Never carry a new
    // unconfigured treatment, administrative fee or explicit refusal.
    const bot=before[i-1];
    if(genericConcernAnswer.test(raw)&&bot?.role==="assistant"&&
       (bot.pricingDeliveredBotMessage===true||bot.pricingDeliveredAssessmentFollowUp===true)&&concernPrompt.test(pricingMessageText(bot)))continue;
    if(RESET.test(raw)||DECLINE.test(raw)||
       /(?:不要|不想|不用|退订|退訂|取消|退款|订金|訂金|押金|评估费|評估費|咨询费|諮詢費|\b(?:cancel|refund|deposit|consultation fee|assessment fee|stop|unsubscribe|not interested)\b)/iu.test(raw))return null;
    if(neutralReturningOfferTurn(raw)||isGenericCurrentPromotionQuestion(raw)||
      (isUnansweredOfferCallback(raw)&&pendingOfferRequestIndex(turns.slice(0,i+1),now)>=0))continue;
    if(/(?:停车费|停車費|挂号费|掛號費|运费|運費|会员费|會員費|\b(?:parking|registration|delivery|shipping|membership|booking|cancellation)\s+(?:fee|charge|cost|price)|\b(?:caj|bayaran)\s+(?:parkir|parking|pendaftaran)\b)/iu.test(raw))return null;
    if(!hasExplicitPriceRequest(raw)||
       /(?:按摩|皮肤|皮膚|胸部|乳房|其他|另外|疗程以外|\b(?:massage|breast|different|another|other treatment)\b)/iu.test(raw))return null;
  }
  if(!selected)return null;
  // A customer can reopen their own discussion without receiving a
  // scheduled follow-up. Require the original delivered explanation;
  // neither the old CRM label nor an advertisement can establish selection.
  const between=before.slice(anchor+1),firstUser=between.findIndex(t=>t.role==="user");
  const initial=between.slice(0,firstUser<0?between.length:firstUser);
  if(!initial.some(t=>t.role==="assistant"&&t.pricingDeliveredBotMessage===true&&
       !t.verifiedOutboundImageUrl&&findServicesInText(pricingMessageText(t),candidates).includes(selected.name)))return null;
  // Follow-ups are useful evidence but not a prerequisite for a new enquiry.
  for(const t of between){
    if(isVerifiedStaffTurn(t))return null;
    if(t.role==="assistant"&&assistantIntroducesCompetingPaidService(t,selected.name,candidates))return null;
  }
  return selected;
}
function resolveReturningCurrentOfferDecision({customerText,conversationHistory=[],services=[],serviceAliases=[],promotions=[],allowOfferEnquiries=false,now=Date.now()}={}){
  if(allowOfferEnquiries!==true)return null;
  const clarified=resolveClarifiedCurrentOfferService({customerText,conversationHistory,services,serviceAliases,now});
  const selected=clarified||resolveReturningCurrentOfferService({customerText,conversationHistory,services,serviceAliases,now});
  if(!selected)return null;
  const {verifiedPricesForService,hasSharedFacialOfferMarker,verifiedSharedFacialOffer}=require("./verifiedPriceReply");
  const {getActivePromotions}=require("./activePromotion");
  const active=getActivePromotions(promotions,new Date(now)).filter(p=>p.linkedService===selected.name&&p.sendOnPriceQuery===true);
  if(active.length!==1||active[0].automaticMediaHold===true)return null;
  // Use only the live campaign; never re-use old package names or amounts.
  if(active[0].sharedOfferKey&&(!hasSharedFacialOfferMarker(promotions,now)||!verifiedSharedFacialOffer(promotions,now)))return null;
  const prices=verifiedPricesForService(selected.name,promotions,customerText,[],{now});
  if(!prices?.length)return null;
  return Object.freeze({source:clarified?"customer_current_offer_clarification":"customer_returning_current_offer",type:"price",treatment:selected.name,prices,clarifiedPriceService:clarified?selected.name:null,servicePrice:null});
}

module.exports = { isCurrentOfferEnquiry, currentOfferRequestText, resolveCurrentOfferService,
  isGenericCurrentPromotionQuestion, isUnansweredOfferCallback, unresolvedOfferForFollowUp, neutralReturningOfferTurn, isGenericCurrentPriceQuestion, isGenericCurrentCommercialQuestion, isBroadCommercialQuestion, isMultipleTreatmentCommercialQuestion, isCurrentPromotionClarification, resolveClarifiedCurrentOfferService, resolveReturningCurrentOfferService, resolveReturningCurrentOfferDecision, RETURNING_OFFER_DAYS };
