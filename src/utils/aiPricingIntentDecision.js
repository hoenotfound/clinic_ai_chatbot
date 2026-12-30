"use strict";

// Existing AI intent flags classify the customer's request. Treatment identity
// must come from customer evidence or an unambiguous verified Meta acquisition
// context; all quoted prices must come from active configured offers.
const { safeServiceFromCustomer, hasTreatmentPriceContent, hasCommercialReplyContent } = require("./initialOfferReplyGuard");
const { serviceCandidates, findServicesInText } = require("./conversationPromptContext");
const { isTreatmentScopeAnswer, isTreatmentScopeQuestion, isGenericEnglishAmountQuestion, isGenericChineseFeeQuestion, isFirstTrialAmountQuestion, stripFutureFollowUpPermission, hasExplicitPriceRequest, hasExplicitPackageOptionsRequest, hasDeclinedCommercialEnquiry, hasFuturePromotionPermissionWithoutPrice, isStandalonePriceQuestion, isContextualAdServiceEnquiry, LOCAL_WHATSAPP_PRICE } = require("./customerEnquiryEvidence");
const { isComplimentaryAssessmentFeeQuestion, unresolvedIntroAssessmentPriceReference } = require("./complimentaryAssessmentExperience");
const { hasClinicalMediaRisk } = require("./aiReviewPolicy");
const { isGreetingOrLanguageOnly } = require("./chatLanguage");
const { resolveClarifiedPriceService } = require("./priceClarificationContext");
const { isContinuedTreatmentPriceQuestion, resolveContinuedTreatmentPriceService,
  resolveAnsweredConcernPriceService, resolveAnsweredConcernBothContinuation,
  isRecentPricingThread, isVerifiedStaffTurn, pricingMessageText,
  assistantIntroducesCompetingPaidService, isVerifiedRoutineAssessmentStep, isSeparateAssessmentOffer, isContextualPriceReference,
} = require("./priceFollowUpContext");
const { verifiedPricesForService, staffQuoteMatchesConfiguredPrice } = require("./verifiedPriceReply");
const { getActivePromotions, promotionPackages, findMentionedPromotionPackages } = require("./activePromotion");
const { matchingMetaAdCreativeServices } = require("../services/metaAdReplyContextService");
const { resolveIndependentRefusalPriceRequest, hasCustomerRefusedPriceQuote, hasScopedServiceCorrection } = require("./independentRefusalPriceRequest");
const { resolveEstablishedTreatmentPrice } = require("./priceConversationRecovery");
const { resolveStaffResultPriceContext } = require("./neutroStaffResultPriceContext");
const { resolveCurrentOfferService, isCurrentOfferEnquiry, currentOfferRequestText, isGenericCurrentPromotionQuestion, isGenericCurrentCommercialQuestion, isBroadCommercialQuestion, resolveClarifiedCurrentOfferService, resolveReturningCurrentOfferDecision } = require("./currentOfferEnquiry");

const RESET = /(?:换个|換個|改聊|另外想|先不聊|不聊这个|不聊這個|其他话题|其他話題|不要这个|不要這個|不想了解|\b(?:instead|rather|switch|different treatment|another treatment|not interested|stop|unsubscribe)\b)/iu;
const REFUSAL = /(?:不要(?:报价|報價|价格|價格|價錢|价钱|优惠|優惠|促销|促銷)|不想(?:了解|知道|问|問|看)?(?:一下)?(?:报价|報價|价格|價格|價錢|价钱|优惠|優惠)|不用(?:报价|報價|价格|價格)|不需要(?:报价|報價|价格|價格|價錢|价钱)|别(?:报|報)价|\b(?:do not|don't|no)\s+(?:send|want|need)\b.{0,35}\b(?:price|promo|offer)\b)/iu;
const STAFF_PREFIX = /^\[Verified STAFF message\]/u;
const UNRELATED = /(?:停车|停車|营业|營業|开门|開門|几点|幾點|在哪|地址|分行|预约|預約|退款|取消|\b(?:parking|hours|location|address|branch|booking|appointment|refund|cancel)\b)/iu;
// Obvious non-monetary questions must not become a price enquiry just
// because a provider mistakenly sets priceQuery=true. A separate monetary
// question in the same message still qualifies.
const NON_MONETARY_ONLY = /(?:多久|多長|多长|幾分鐘|几分钟|幾小時|几小时|多少(?:时间|時間|次|回|疗程|療程|人|(?:个|個)?部位|(?:个|個)?人)|(?:什么|什麼)价值|(?:什么|什麼)價值|幾次|几次|要做幾次|要做几次|\b(?:how\s+long|how\s+much\s+time|how\s+many\s+(?:sessions?|times?|treatments?|people|areas?)|berapa\s+(?:lama|masa|kali|sesi|jam|minit|orang))\b)/iu;
const DEFINITE_MONEY = /(?:多少[钱錢]|[价價](?:格|钱|錢|位)|费[用]?|費用|幾[钱錢]|几[钱錢]|\b(?:price|pricing|cost|fee|harga|bayaran|rm|myr|ringgit)\b)/iu;
const STALE_SERVICE_PRICE = /(?:\b(?:old|former|previous|expired|past|promotion|promo|special|offer|discount|trial|sale|campaign|voucher)\b|旧|舊|原价|原價|優惠|优惠|折扣|特价|特價|促销|促銷|限时|限時|过期|過期|活动|活動|曾经|曾經)/iu;
const SINGLE_STANDING_PRICE = /^(?:(?:normal|regular|standard)\s+(?:price\s*)?[:：]?\s*)?(?:RM|MYR)\s*[1-9]\d{1,5}(?:\.\d{2})?(?:\s*(?:per\s+(?:session|treatment)|\/\s*(?:session|treatment)|每次|一次))?$/iu;

// Complaints about a quoted price, affordability and a customer's budget are
// not requests for another promotional graphic. A separate direct price
// question in the same message is still a current enquiry.
const PRICE_OBJECTION = /(?:[价價](?:格|錢|钱|位).{0,28}(?:太[贵貴高]|偏高|好[贵貴]|很[贵貴]|有点[贵貴]|有點[貴贵]|贵了|貴了|超出(?:我的)?[预預]算|不便宜|负担不起|負擔不起|接受不了)|(?:太[贵貴高]|好[贵貴]|很[贵貴]|贵了|貴了|超出(?:我的)?[预預]算|负担不起|負擔不起).{0,28}[价價](?:格|錢|钱|位)|[预預]算(?:是|只有|大概|大约|大約|在|不到)?\s*(?:RM|MYR)?\s*\d{2,}|(?:\b(?:price|pricing|cost|fee|harga)\b.{0,35}\b(?:too\s+(?:expensive|high)|expensive|costly|mahal|out\s+of\s+(?:my\s+)?budget|can't\s+afford|cannot\s+afford)\b)|(?:\b(?:too\s+(?:expensive|high)|expensive|costly|mahal|can't\s+afford|cannot\s+afford)\b.{0,35}\b(?:price|pricing|cost|harga)\b)|\b(?:my|our)\s+budget\b|\bbudget\s+(?:is|around|about|of|only|rm|myr)\b|(?:harga\s+mahal|mahal\s+sangat|tak\s+mampu|tidak\s+mampu|太[贵貴]|很[贵貴]|有[点點][贵貴]|[贵貴]了|超出[预預]算|too\s+expensive|too\s+costly))/iu;
const CLEAR_PRICE_QUESTION = /(?:多少[钱錢]|[几幾](?:多)?[钱錢]|[价價](?:格|錢|钱|位)\s*(?:是|多少|几多|幾多)?\s*[?？]|(?:做|来|來)?(?:一(?:次|回|趟|个|個)|1\s*(?:次|回))\s*(?:是|要|需要|收费|收費|花)?\s*(?:多少|几多|幾多)\s*[?？]?(?!\s*(?:[分钟鐘]|小时|小時|时间|時間|次|回|疗程|療程|天|日|周|週))|\bhow\s+much\b(?!\s+(?:time|long|pain|hurt|duration|recovery|sessions?))|\b(?:what(?:'s| is)?|tell\s+me|send\s+me|share|show\s+me)\b.{0,35}\b(?:price|cost|fee|harga)\b|\b(?:price|harga|berapa\s+(?:harga|bayar|ringgit|rm))\s*[?？]|\b(?:berapa\s+(?:harga|bayar|nak\s+bayar|untuk\s+(?:satu|1)\s+sesi))\b|(?:目前|现在|現在|current|latest|today).{0,20}(?:[价價](?:格|錢|钱)|多少钱|多少錢|price|cost|harga))/iu;

function isPurePriceObjection(customerText) {
  const current = String(customerText || "").trim();
  return PRICE_OBJECTION.test(current) && !CLEAR_PRICE_QUESTION.test(current);
}

// An AI flag is a classification hint, not customer permission to quote or
// automatically send media. Independently require a CURRENT request for the
// actual monetary amount (not an opinion about results, duration or value).
// The natural Malaysian Chinese/Malay forms were absent from the older
// keyword checker; retain them explicitly without accepting any 'price' noun.
const CURRENT_PRICE_AMOUNT_REQUEST =
  /(?:多少[钱錢]|[几幾](?:多)?[钱錢]|[价價](?:格|錢|钱|位)\s*(?:(?:是|要|多少|[几幾]多)\s*)?[?？]|(?:做|来|來|上)?(?:一\s*(?:次|回|趟|个|個)|1\s*(?:次|回))\s*(?:(?:要|收|花|需|是|收费|收費|费用|費用)\s*)?(?:多少|[几幾]多)(?!\s*(?:[分钟鐘]|小时|小時|时间|時間|次|回|疗程|療程|天|日|周|週))|(?:[价價](?:格|錢|钱|位)|费用|費用|收费|收費)\s*(?:是\s*)?(?:多少|[几幾]多)|(?:怎么|怎麼|如何|怎样|怎樣)\s*(?:收[费費]|算(?:[价價]|钱|錢))|\bhow\s+much\b(?!\s+(?:time|long|pain|hurt|duration|recovery|sessions?|swelling|water|weight|difference|improvement|does|do|will|would|should|can|could|must|need)\b)|\b(?:what(?:'s| is)?|tell\s+me|show\s+me|send\s+me|share|could\s+you|can\s+you)\b.{0,45}\b(?:price|cost|fee|rates?|harga|bayaran)\b|\b(?:price|pricing|cost|fees?|harga)\s*[?？]?\s*$|\b(?:berapa\s+(?:harga|nak\s+bayar|bayar|ringgit|rm|kos|caj|satu\s+sesi|sekali|untuk\s+(?:satu|1)\s+sesi)|harga\s+berapa|berapa\s+ya\s+harga)\b)/iu;
const TOPIC_SWITCH_TO_NEW_SERVICE =
  /(?:换个|換個|改聊|另外想|(?:现在|現在|这次|這次)\s*(?:想了解|想问|想問)|\b(?:instead|rather|switch|another\s+treatment|different\s+treatment)\b|\b(?:nak|mahu)\b.{0,18}\b(?:rawatan|servis)\b.{0,12}\blain\b)/iu;

// An explicitly interrogative price clause may be the second half of a
// compound Malaysian-Chinese question: "做几次呢？价钱呢？". Requiring
// the question to be ONLY an amount phrase loses an otherwise verified
// service and causes the final reply guard to contradict model intent.
// Adjectival comments ("价钱太贵了") and mere price mentions do not match.
const PRICE_QUESTION_CLAUSE =
  /(?:[价價](?:格|钱|錢|位)|收[费費]|费[用]?|費用)\s*(?:(?:是|要|大约|大概|约|約|先|呢|吗|嗎|呀|啊|多少|几多|幾多|什么|什麼|多少呢)\s*){0,5}[?？]/iu;

// An explicit request to see today's price can be phrased as "想了解价钱看看"
// without "多少钱" or a final question mark. An unrelated price opinion
// cannot pass the independent explicit-price and objection checks.
const DIRECT_PRICE_LOOKUP =
  /(?:想(?:要|先)?(?:了解|知道|问|問|看看|看)|(?:可以|能|请|請)?(?:告诉|告訴|报|報|发|發)(?:我)?|麻烦|麻煩)\s*.{0,12}(?:[价價](?:格|钱|錢|位)|收[费費]|费[用]?|費用)(?=\s*(?:多少|大概|一下|看看|看|先|呢|呀|啊|吗|嗎|[?？!！。]|$))/iu;

function hasCurrentPriceAmountRequest(customerText) {
  const current = String(customerText || "").trim();
  // A directly separable business question may use a compact keyboard
  // separator. Do not treat its administrative clause as treatment intent.
  if (/[?,，？。;；\n]|地址[iI]/u.test(current)) {
    const business=require("./verifiedPricingBusinessFacts");
    const mixed=business.splitPriceBusinessQuestion(current);
    if(mixed)return hasExplicitPriceRequest(mixed.priceText);
  }
  // This shared customer-evidence gate prevents an AI priceQuery hint from
  // turning "一次多少人/部位" or benefit questions into a paid quote.
  return hasExplicitPriceRequest(current) && (
    isGenericEnglishAmountQuestion(current) ||
    CURRENT_PRICE_AMOUNT_REQUEST.test(current) ||
    PRICE_QUESTION_CLAUSE.test(current) || DIRECT_PRICE_LOOKUP.test(current) ||
    isFirstTrialAmountQuestion(current) ||
    isGenericChineseFeeQuestion(current) ||
    LOCAL_WHATSAPP_PRICE.test(current)
  );
}

const BRIDGE = /(?:这个|這個|那个|那個|效果|有效|多久|时间|時間|包括|包含|套餐|配套|护理|護理|疗程|療程|调理|調理|\b(?:this|that|it|results?|effective|duration|long|include|package|session|treatment|details?|pakej|rawatan)\b)/iu;
// A customer asking for the clinic's address/hours has not switched away
// from the treatment they explicitly chose. Only a short, standalone
// administrative question can bridge ONE customer turn. Refunds, deposits,
// cancellations and different treatment topics remain hard stops.
const SHORT_LOCATION_HOURS = /^(?:(?:请问|請問|想问|想問|请发|請發|你们|你們|你家|你那边|你那邊|在哪里|在哪裡|在那|where\s+(?:are\s+you|is\s+(?:the\s+)?(?:clinic|centre|center))|what(?:'s| is)\s+(?:your|the))\s*){0,2}(?:地址|地点|地點|位置|在哪里|在哪裡|在哪|营业时间|營業時間|几点开门|幾點開門|开门时间|開門時間|几点关门|幾點關門|branch|location|address|opening\s+hours|business\s+hours|working\s+hours|hours|alamat|lokasi|waktu\s+operasi|jam\s+buka)(?:\s*(?:在哪里|在哪裡|在哪|是|呢|呀|啊|几点|幾點|多少|多少点|多少點|please|ya|ah))?[\s?？。!！]*$/iu;
const SHORT_LOCATION_QUESTION = /^(?:(?:where\s+are\s+you(?:\s+located)?|where\s+is\s+(?:your|the)\s+(?:clinic|centre|center)|what(?:'s| is)\s+your\s+(?:address|location)|where\s+to\s+find\s+you|(?:你们|你們|诊所|診所)\s*(?:在)?(?:哪里|哪裡|哪里啊|哪裡啊|在哪|在哪里|在哪裡)|在哪里|在哪裡|alamat\s+(?:di\s+mana|mana)|kat\s+mana))[\s?？。!！]*$/iu;
function isBriefLocationHoursQuestion(text) {
  const value = String(text || "").normalize("NFKC").trim();
  return value.length > 0 && value.length <= 55 &&
    !SPECIFIC_ADMIN_FEE.test(value) &&
    (SHORT_LOCATION_HOURS.test(value) || SHORT_LOCATION_QUESTION.test(value));
}

function verifiedServiceAnchor({
  customerText, conversationHistory, services, serviceAliases, modelTreatment,
}) {
  const current = String(customerText || "").trim();
  const candidates = serviceCandidates(services, serviceAliases);
  const mentions = [...new Set(findServicesInText(current, candidates))];
  const currentService = safeServiceFromCustomer(current, services, serviceAliases);
  if (mentions.length > 1 || (mentions.length && !currentService)) return null;
  if (currentService) {
    // Customer-authored, unambiguous service evidence outranks an unsupported
    // model label. The model cannot veto or invent a treatment at this boundary.
    return { treatment: currentService.name, source: "current_customer" };
  }

  // Never carry a treatment from a CRM label, an ad, or a bot suggestion.
  // Read at most two previous customer turns. A single short clinic
  // address/hours question may interrupt a customer-named service enquiry;
  // this does not authorize an ad-only or model-only treatment.
  if (current.length > 115) return null;
  const history = Array.isArray(conversationHistory) ? conversationHistory : [];
  // The customer may describe their symptoms over two replies before
  // asking "这种调理...想了解价钱看看". Reuse ONLY a recent, explicitly
  // customer-named treatment, never symptoms, ads or the model's guess.
  // Keep the existing topic-change and staff boundaries.
  if (/(?:这种|這種|这个|這個|这项|這項|this|that)\s*(?:调理|調理|疗程|療程|护理|護理|治疗|治療|treatment|care)/iu.test(current)) {
    const prior = history.filter(turn => turn?.role === "user" &&
      String(turn.content || "").trim() !== current).slice(-3);
    const concerned = /(?:腰|背|小腹|臀|屁股|骨头|骨頭|久坐|躺|床|酸|痛|紧|緊|体态|體態|姿势|姿勢|posture|back|hip|pain|aching|sitting)/iu;
    const first = prior[0];
    const firstText = String(first?.content || "").trim();
    const selected = safeServiceFromCustomer(firstText, services, serviceAliases);
    const selectedAt = Number(first?.pricingCreatedAtMs);
    if (prior.length >= 2 && selected &&
        Number.isFinite(selectedAt) && selectedAt <= Date.now() + 60_000 &&
        Date.now() - selectedAt <= 3 * 60 * 60 * 1000 &&
        findServicesInText(firstText, candidates).length === 1 &&
        !history.some(turn => turn?.role === "assistant" &&
          STAFF_PREFIX.test(String(turn.content || "").trim())) &&
        prior.slice(1).every(turn => {
          const answer = String(turn.content || "").trim();
          return answer.length > 0 && answer.length <= 150 &&
            concerned.test(answer) && !RESET.test(answer) &&
            !REFUSAL.test(answer) && !AD_BROAD_TOPIC.test(answer) &&
            !hasClinicalMediaRisk(answer) &&
            findServicesInText(answer, candidates).length === 0;
        }) &&
        !history.some(turn => turn?.role === "assistant" &&
          findServicesInText(String(turn.content || ""), candidates)
            .some(name => name !== selected.name))) {
      return { treatment: selected.name, source: "recent_customer" };
    }
  }
  let currentSkipped = false, customerTurns = 0, bridge = false;
  for (let i = history.length - 1; i >= 0 && customerTurns < 2; i -= 1) {
    const entry = history[i];
    if (entry?.role === "assistant") {
      if (STAFF_PREFIX.test(String(entry.content || "").trim())) return null;
      continue;
    }
    if (entry?.role !== "user") continue;
    const text = String(entry.content || "").trim();
    if (!currentSkipped && text === current) { currentSkipped = true; continue; }
    if (!text || RESET.test(text) || REFUSAL.test(text) ||
        AD_NEGATED_TOPIC.test(text) || AD_BROAD_TOPIC.test(text)) return null;
    customerTurns += 1;
    const found = [...new Set(findServicesInText(text, candidates))];
    const named = safeServiceFromCustomer(text, services, serviceAliases);
    if (found.length > 1 || (found.length && !named)) return null;
    if (named) {
      // Latest independent customer choice wins, including a switch from the
      // original ad treatment; a conflicting model label is not proof.
      return { treatment: named.name, source: "recent_customer" };
    }
    if (bridge || (!BRIDGE.test(text) && !isBriefLocationHoursQuestion(text)) ||
        (UNRELATED.test(text) && !isBriefLocationHoursQuestion(text))) return null;
    bridge = true;
  }

  return null;
}


// A first-touch Meta ad can establish the initial service, but only when its
// locally verified creative or ad name identifies exactly one configured
// treatment. Do not use a CRM treatment label, free-form AI guess or stale ad
// attribution after the customer has changed or broadened the conversation.
const AD_BROAD_TOPIC = /(?:所有|全部|全套|整份|列出|价目表|價目表|还有什么|有什么(?:疗程|療程|服务|服務)|其他(?:疗程|療程|服务|服務)|\b(?:all\s+(?:the\s+)?(?:prices|treatments|services)|(?:price|pricing|cost)\s*list|which\s+(?:treatments|services)|other\s+(?:treatments|services)|senarai\s+harga)\b)/iu;

const AD_NEGATED_TOPIC = /(?:不要|不想|不考虑|不考慮|不需要|不做|不是|没兴趣|沒興趣|not interested|don.t want|do not want|tak nak|tidak mahu)/iu;
// The original ad is an acquisition hint only. After seven days a standalone
// price question needs a fresh service confirmation from the customer.
const META_AD_PRICE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const AD_UNRELATED_FEE = /(?:订金|訂金|定金|按金|押金|预付|預付|手续费|手續費|挂号|掛號|诊金|診金|注册|註冊|报名|報名|停车|停車|运费|運費|邮费|郵費|配送|送货|送貨|会员费|會員費|咨[询詢]|评估|評估|面诊|面診|预约|預約|取消费|取消費|\b(?:deposit|down[\s-]?payment|booking|reservation|registration|consultation|assessment|evaluation|parking|delivery|shipping|membership|cancellation|admin(?:istration)?|processing)\b)/iu;
// Keep the ad-only fallback narrow. Other price requests still follow the
// existing customer-authored service verification path.
// A customer can ask about a paid treatment and its appointment in one
// message. Do not suppress that legitimate quote just because "booking"
// appears, but still block a question about a separate administrative charge.
const SPECIFIC_ADMIN_FEE = /(?:订金|訂金|定金|按金|押金|手续费|手續費|挂号费|掛號費|诊金|診金|注册费|註冊費|报名费|報名費|停车费|停車費|运费|運費|邮费|郵費|配送费|送货费|送貨費|会员费|會員費|预约金|預約金|预约费|預約費|(?:咨询|諮詢|评估|評估|面诊|面診)(?:的)?(?:费|費|多少钱|多少錢|收费|收費)|\b(?:deposit|down[\s-]?payment|booking\s+fee|reservation\s+fee|registration\s+fee|consultation\s+fee|assessment\s+fee|evaluation\s+fee|parking\s+fee|delivery\s+fee|shipping\s+fee|membership\s+fee|cancellation\s+fee|admin(?:istration)?\s+fee|processing\s+fee)\b)/iu;
const AD_TREATMENT_PRICE_QUESTION = /^(?:(?:请问|請問|想问|想問)\s*)?(?:(?:这个|這個|这项|這項|这种|這種)\s*)?(?:做\s*)?(?:一|1)\s*(?:次|回|趟)\s*(?:(?:要|是|大概|大约|大約|收费|收費|花)\s*)?(?:多少(?:钱|錢)?|[几幾]多(?:钱|錢)?)[\s?？。!！]*$/iu;
const AD_ENGLISH_SESSION_PRICE = /^(?:how much\s+(?:is it\s+)?(?:per|for)\s+(?:(?:one|a|1)\s+)?(?:session|treatment)|(?:what(?:'s| is)?|how much is)\s+(?:the\s+)?(?:price|cost|fee)\s+(?:for|per)\s+(?:(?:one|a|1)\s+)?(?:session|treatment))[\s?？.!！]*$/iu;
const AD_MALAY_SESSION_PRICE = /^(?:berapa\s+(?:harga\s+)?(?:untuk\s+)?(?:satu|1)\s+sesi|harga\s+(?:untuk\s+)?(?:satu|1)\s+sesi\s+berapa|berapa\s+(?:untuk\s+)?sekali\s+rawatan)[\s?？.!！]*$/iu;
// Natural WhatsApp wording such as "通常一个疗程多少钱呢" and
// "请问整骨价钱是怎么算呢" can refer to the verified advertised service.
const AD_NATURAL_TREATMENT_FEE = /(?:通常|一般|大概|请问|請問|想问|想問|hello|halo|hi|这个|這個|广告|廣告|(?:一|1)\s*(?:个|個|次)?)?.{0,20}(?:整骨|徒手|调理|調理|护理|護理|疗程|療程|session|treatment).{0,25}(?:多少钱|多少錢|几多钱|幾多錢|价钱|價錢|价格|價格|费用|費用|怎么\s*(?:算|收费|收費)|怎麼\s*(?:算|收費))\s*(?:呢|吗|嗎|[?？])?/iu;

function isShortAdTreatmentPriceQuestion(text, { allowNaturalFee = false } = {}) {
  const current = String(text || "").normalize("NFKC").trim();
  if (!current || current.length > 80 || AD_BROAD_TOPIC.test(current) ||
      AD_UNRELATED_FEE.test(current)) return false;
  // Use the same strict monetary intent evidence as the final decision.
  // Otherwise "什么价钱呢？" can be priced from a verified customer service,
  // but not from the equally verified current ad for that service.
  // A price objection, free assessment fee or broad catalogue enquiry does
  // not become a treatment-price question merely by mentioning "价钱".
  return isStandalonePriceQuestion(current) ||
    (allowNaturalFee === true && isGenericChineseFeeQuestion(current)) ||
    (allowNaturalFee === true && AD_NATURAL_TREATMENT_FEE.test(current) &&
      hasExplicitPriceRequest(current) && !isPurePriceObjection(current)) ||
    AD_TREATMENT_PRICE_QUESTION.test(current) ||
    AD_ENGLISH_SESSION_PRICE.test(current) ||
    AD_MALAY_SESSION_PRICE.test(current) ||
    (hasCurrentPriceAmountRequest(current) &&
      hasExplicitPriceRequest(current) &&
      !isPurePriceObjection(current) && !REFUSAL.test(current) &&
      !RESET.test(current));
}

// Keep the established ad-only price path unchanged for other clients.
// Neutro's generic creative-headline exception is a separate opt-in below.
function legacyMetaAdPriceAnchor({
  customerText, conversationHistory, services = [], serviceAliases = [],
  metaAdContext, now = Date.now(),
} = {}) {
  if (!metaAdContext ||
      !["creative", "ad_name"].includes(metaAdContext.serviceHintSource)) return null;
  const adService = services.filter(s =>
    String(s?.name || "").trim() === metaAdContext.serviceHint);
  if (adService.length !== 1) return null;
  const name = adService[0].name;
  const attributedAtMs = Date.parse(String(metaAdContext.attributedAt || ""));
  if (!Number.isFinite(attributedAtMs) || !Number.isFinite(now) ||
      attributedAtMs > now || now - attributedAtMs > META_AD_PRICE_MAX_AGE_MS) return null;
  const current = String(customerText || "").trim();
  const candidates = serviceCandidates(services, serviceAliases);
  if (!isShortAdTreatmentPriceQuestion(current) ||
      UNRELATED.test(current) ||
      findServicesInText(current, candidates).length > 0) return null;
  const history = Array.isArray(conversationHistory) ? conversationHistory : [];
  let skippedCurrent = false, previousCustomerTurns = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    if (entry?.role === "assistant") {
      if (STAFF_PREFIX.test(String(entry.content || "").trim())) return null;
      continue;
    }
    if (entry?.role !== "user") continue;
    const prior = String(entry.content || "").trim();
    if (!skippedCurrent && prior === current) {
      skippedCurrent = true;
      continue;
    }
    previousCustomerTurns += 1;
    if (previousCustomerTurns > 4 || !prior || RESET.test(prior) ||
        REFUSAL.test(prior) || AD_BROAD_TOPIC.test(prior) ||
        AD_NEGATED_TOPIC.test(prior)) return null;
    const mentions = [...new Set(findServicesInText(prior, candidates))];
    if (mentions.length > 1 ||
        (mentions.length === 1 && mentions[0] !== name)) return null;
    if (mentions.length &&
        !safeServiceFromCustomer(prior, services, serviceAliases)) return null;
  }
  return { treatment: name, source: "meta_ad" };
}

function verifiedMetaAdPriceAnchor({
  customerText, conversationHistory, services = [], serviceAliases = [],
  promotions = [], metaAdContext, allowCreativeEcho = false,
  now = Date.now(),
} = {}) {
  if (allowCreativeEcho !== true) {
    return legacyMetaAdPriceAnchor({
      customerText, conversationHistory, services, serviceAliases,
      metaAdContext, now,
    });
  }
  if (!metaAdContext) return null;
  // A first inbound may independently request the address and the advertised
  // price. Scope only the exact price clause to the existing ad proof; the
  // complete customer message must still pass safety and ownership checks.
  const mixed=require("./verifiedPricingBusinessFacts").splitPriceLocationQuestion(customerText);
  if(mixed){
    const turns=Array.isArray(conversationHistory)?conversationHistory:[];
    if(turns.length!==1||turns[0]?.role!=="user"||
       String(turns[0].content||"").trim()!==String(customerText||"").trim()||
       hasClinicalMediaRisk(customerText)||SPECIFIC_ADMIN_FEE.test(customerText)||
       REFUSAL.test(customerText)||RESET.test(customerText))return null;
    return verifiedMetaAdPriceAnchor({customerText:mixed.priceText,
      conversationHistory:[{...turns[0],content:mixed.priceText}],services,serviceAliases,
      promotions,metaAdContext,allowCreativeEcho,now});
  }
  const hasHint = ["creative", "ad_name"].includes(metaAdContext.serviceHintSource);
  if (metaAdContext.serviceHintSource && !hasHint) return null;
  const activeNames = new Set(getActivePromotions(promotions, new Date(now))
    .filter(p => p?.sendOnPriceQuery === true).map(p => p.linkedService));
  let hint = hasHint ? metaAdContext.serviceHint : null;
  const headlineServices = matchingMetaAdCreativeServices(
    {headline:metaAdContext.headline},services,serviceAliases);
  let recoveredOffer = false;
  // Recover the advertised primary offer from its explicit introduction,
  // not from formatting, lead labels or the model's guess. A unique priced
  // mention somewhere in a generic educational ad is not sufficient.
  // The existing current enquiry and timestamped thread checks below still
  // apply to every language and every customer turn.
  if (!hint || (services.some(s => s?.name === hint) &&
      !activeNames.has(hint) && headlineServices.includes(hint))) {
    const body = String(metaAdContext.body || "");
    const offered = [...body.matchAll(/(?:特别为[^。！？!?]{0,40}准备了?|特别准备了?|特別為[^。！？!?]{0,40}準備了?|特別準備了?|推出|主打|(?:现|現)推出|\b(?:introducing|we (?:offer|present|introduce)|our (?:featured|special) (?:offer|package|treatment)(?: is)?|kami (?:menawarkan|memperkenalkan)|pakej (?:istimewa|promosi))\b)\s*[:：]?\s*([^。！？!?；;\n]{1,100})/giu)]
      .map(m => m[1].split(/[】】✅✔️]/u)[0]);
    const named = [...new Set(offered.flatMap(title =>
      matchingMetaAdCreativeServices({body:title},services,serviceAliases)))];
    const creativePriced = matchingMetaAdCreativeServices(metaAdContext, services, serviceAliases)
      .filter(service => activeNames.has(service));
    if (named.length === 1 && creativePriced.length === 1 &&
        named[0] === creativePriced[0]) {
      hint = named[0];
      recoveredOffer = true;
    }
  }
  const adService = services.filter(s =>
    String(s?.name || "").trim() === hint);
  if (adService.length !== 1) return null;
  const name = adService[0].name;
  const attributedAtMs = Date.parse(String(metaAdContext.attributedAt || ""));
  if (!Number.isFinite(attributedAtMs) || !Number.isFinite(now) ||
      attributedAtMs > now || now - attributedAtMs > META_AD_PRICE_MAX_AGE_MS)
    return null;

  const current = String(customerText || "").trim();
  // An explicitly different body area/technique overrides an old pelvic ad,
  // even if the clinic has no separate priced package for it.
  const differentBodyService =
    /(?:筋膜|肩[颈頸膀部]|[颈頸]肩|筋膜枪|筋膜槍|\b(?:myofascial|fascia|neck|shoulder)\b)/iu;
  const pelvicMention = /(?:骨盆|盆骨|\b(?:pelvic|pelvis)\b)/iu;
  if (name === "骨盆调理" &&
      differentBodyService.test(current) && !pelvicMention.test(current)) return null;
  if (!isShortAdTreatmentPriceQuestion(current, { allowNaturalFee: true }) ||
      (recoveredOffer && /(?:第二次|下次|之后|之後|后续|後續|\b(?:next|second|subsequent|repeat)\s+(?:session|visit|treatment)|\b(?:normal|regular)\s+(?:price|rate)|\b(?:sesi|rawatan)\s+(?:kedua|seterusnya)\b)/iu.test(current)) ||
      UNRELATED.test(current) ||
      hasClinicalMediaRisk(current) || REFUSAL.test(current) ||
      RESET.test(current) || AD_BROAD_TOPIC.test(current) ||
      AD_NEGATED_TOPIC.test(current) || SPECIFIC_ADMIN_FEE.test(current))
    return null;

  const activePriced = new Set(getActivePromotions(promotions,new Date(now))
    .filter(p => p?.sendOnPriceQuery === true).map(p => p.linkedService));
  if (!activePriced.has(name)) return null;
  const creative = {
    headline: metaAdContext.headline, body: metaAdContext.body,
  };
  const matches = matchingMetaAdCreativeServices(
    creative, services, serviceAliases
  );
  // An ad name only establishes a priced offer when the current creative
  // independently mentions that same priced service. Two priced offers in
  // the same ad cannot be silently reduced to a single package.
  if (!matches.includes(name) ||
      matches.some(m => m !== name && activePriced.has(m))) return null;
  const headlineMentions = new Set(matchingMetaAdCreativeServices(
    { headline: metaAdContext.headline, body: "" }, services, serviceAliases
  ));
  const echoServices = allowCreativeEcho === true ? matches.filter(m =>
    m !== name && !activePriced.has(m) && headlineMentions.has(m)
  ) : [];
  const candidates = serviceCandidates(services, serviceAliases);
  // The customer might say "整骨" because the headline of this *same* ad
  // says "徒手整骨". This is not a new choice of a competing treatment.
  // A priced treatment or any unpriced service absent from that headline
  // still overrides the ad and must not inherit its pelvic price.
  const allowedMentions = (message) => {
    const mentions = [...new Set(findServicesInText(message, candidates))];
    if (mentions.length > 1 ||
        mentions.some(m => m !== name && !echoServices.includes(m))) return false;
    return true;
  };
  if (!allowedMentions(current)) return null;

  const history = Array.isArray(conversationHistory) ? conversationHistory : [];
  const last = history.at(-1);
  if (last?.role !== "user" ||
      String(last.content || "").trim() !== current ||
      !Number.isFinite(last.pricingCreatedAtMs) ||
      last.pricingCreatedAtMs > now + 60_000 ||
      last.pricingCreatedAtMs < now - 24 * 60 * 60 * 1000) return null;

  let previousCustomers = 0, priorTime = now + 60_000;
  for (let i = history.length - 1; i >= 0; i--) {
    const turn = history[i];
    if (turn?.role !== "assistant" && turn?.role !== "user") continue;
    const at = turn.pricingCreatedAtMs;
    if (!Number.isFinite(at) || at > priorTime ||
        at < now - 24 * 60 * 60 * 1000) return null;
    priorTime = at;
    if (turn.role === "assistant") {
      if (turn.pricingStaffAuthored === true ||
          STAFF_PREFIX.test(String(turn.content || "").trim())) return null;
      if (recoveredOffer && assistantIntroducesCompetingPaidService(turn,name,candidates)) return null;
      continue;
    }
    if (i === history.length - 1) continue;
    previousCustomers += 1;
    if (previousCustomers > 8) return null;
    const prior = String(turn.content || "").trim();
    if (!prior || RESET.test(prior) || REFUSAL.test(prior) ||
        (recoveredOffer && /(?:其他护理|其他護理|别的护理|別的護理|\b(?:other|different)\s+(?:care|service|treatment)\b)/iu.test(prior)) ||
        AD_BROAD_TOPIC.test(prior) || AD_NEGATED_TOPIC.test(prior) ||
        hasClinicalMediaRisk(prior) || !allowedMentions(prior)) return null;
    // A fascia/neck/shoulder-specific enquiry is not a pelvic selection
    // even if a pelvic advertisement also mentions general posture.
    if (/(?:筋膜|肩[颈頸膀部]|[颈頸]肩|\b(?:myofascial|fascia|neck|shoulder)\b)/iu.test(prior) &&
        !/(?:骨盆|盆骨|\b(?:pelvis|pelvic)\b)/iu.test(prior)) return null;
  }
  return { treatment: name, source: "meta_ad", creativeEchoServices: echoServices };
}

function resolveAiPricingDecision({
  priceQuery = false, packageQuery = false, treatment = null,
  customerText, conversationHistory = [], services = [],
  serviceAliases = [], promotions = [], allowOfferEnquiries = false,
  complimentaryAssessmentExperienceEnabled = false, metaAdContext = null,
  allowVerifiedAdPricing = false, allowStaffResultPriceContext = false,
  allowAdjacentCoursePrice = false, now = Date.now(), inboundAt = null,
} = {}) {
  const original = String(customerText || "").trim();
  // A different treatment's refused quotation cannot veto a clearly
  // separate customer-authored price request. Do not infer from an ad or model.
  const independentRequest = resolveIndependentRefusalPriceRequest({
    customerText: original, services, serviceAliases,
  });
  if (!independentRequest && hasScopedServiceCorrection({
    customerText: original, services, serviceAliases,
  })) return null;
  const current = independentRequest?.priceText || original;
  if (independentRequest && hasClinicalMediaRisk(original)) return null;
  const explicitAmount = hasCurrentPriceAmountRequest(current);
  const explicitOptions = hasExplicitPackageOptionsRequest(current);
  const currentNamedService = safeServiceFromCustomer(current, services, serviceAliases);
  if(allowAdjacentCoursePrice&&!independentRequest&&(priceQuery||packageQuery)){
    const adjacent=require("./reactivePricingAuthority").resolveAdjacentCoursePrice({
      customerText:current,conversationHistory,services,serviceAliases,promotions,now,inboundAt});
    if(adjacent)return adjacent;
  }
  // A new, explicitly named treatment plus a CURRENT pricing question is
  // permitted after a topic switch. A reset without that evidence still
  // invalidates any older service or package context; stop/unsubscribe and
  // treatment refusal never become pricing authorization.
  const validNewTreatmentSwitch = TOPIC_SWITCH_TO_NEW_SERVICE.test(current) &&
    Boolean(currentNamedService) && (explicitAmount || explicitOptions);
  // Deposit/consultation/booking fees are not paid treatment prices, even
  // when the customer explicitly names a treatment or a model flags pricing.
  if (!current || SPECIFIC_ADMIN_FEE.test(current) ||
      (RESET.test(current) && !validNewTreatmentSwitch) ||
      /\b(?:stop|unsubscribe)\b|退订|退訂/iu.test(current) ||
      REFUSAL.test(current) ||
      hasClinicalMediaRisk(current) ||
      isPurePriceObjection(current) ||
      hasFuturePromotionPermissionWithoutPrice(current) ||
      (NON_MONETARY_ONLY.test(current) && !DEFINITE_MONEY.test(current) &&
        !(allowOfferEnquiries && isCurrentOfferEnquiry(current,
          { modelOfferQuery: packageQuery === true }))) ||
      isComplimentaryAssessmentFeeQuestion(
        current, complimentaryAssessmentExperienceEnabled, conversationHistory
      )) return null;

  if(isGenericEnglishAmountQuestion(current) && unresolvedIntroAssessmentPriceReference({customerText:current,conversationHistory,services,serviceAliases,enabled:complimentaryAssessmentExperienceEnabled,now}))return null;

  // A delivered promotion clarification followed by the customer's exact
  // treatment selection is an independent continuation of the current request.
  // Its price is selected from the current campaign, not the earlier draft.
  if(allowOfferEnquiries===true&&resolveClarifiedCurrentOfferService({customerText:current,conversationHistory,services,serviceAliases,now})){
    return resolveReturningCurrentOfferDecision({customerText:current,conversationHistory,services,serviceAliases,promotions,allowOfferEnquiries,now});
  }

  // Same independently verified customer-selection rule in Enabled and
  // Shadow. Neither a model flag nor the human image alone grants authority.
  if (allowStaffResultPriceContext === true && !independentRequest) {
    const selected = resolveStaffResultPriceContext({
      customerText: current, conversationHistory, services, serviceAliases, now,
    });
    if (selected) {
      const prices = verifiedPricesForService(selected.name, promotions, selected.priceText,
        conversationHistory, { clarifiedPriceService: selected.name, now });
      if (prices?.length) return Object.freeze({
        type:"price", treatment:selected.name, source:"customer_staff_result_price",
        clarifiedPriceService:selected.name, prices, servicePrice:null,
      });
      return null;
    }
  }
  const concernContinuation = resolveAnsweredConcernPriceService({
    customerText: current, conversationHistory, services, serviceAliases, now,
  });
  const bothContinuation = resolveAnsweredConcernBothContinuation({
    customerText: current, conversationHistory, services, serviceAliases, now,
  });
  const clarifiedPriceService = resolveClarifiedPriceService({
    customerText: current, conversationHistory, services, serviceAliases, now,
  });
  // Model intent alone must never turn a normal treatment question into an
  // unsolicited graphic. Clear keywords retain deterministic recovery if
  // Gemini misses them; natural cost wording still works when Gemini sees it.
  const currentOfferService = allowOfferEnquiries === true
    ? resolveCurrentOfferService({
        customerText: current, conversationHistory, services, serviceAliases,
        modelOfferQuery: packageQuery === true, now,
      }) : null;
  const monetary = Boolean((currentOfferService && !explicitOptions) || clarifiedPriceService || concernContinuation || bothContinuation) ||
    (explicitAmount && (priceQuery === true || hasExplicitPriceRequest(current))) ||
    (isStandalonePriceQuestion(current) && priceQuery === true) ||
    (allowVerifiedAdPricing && hasExplicitPriceRequest(current) &&
      isShortAdTreatmentPriceQuestion(current,{allowNaturalFee:true})) ||
    (isContinuedTreatmentPriceQuestion(current) && hasExplicitPriceRequest(current));
  const type = monetary ? "price" :
    allowOfferEnquiries && explicitOptions &&
    (packageQuery === true || Boolean(currentOfferService))
      ? "package_options" : null;
  if (!type) return null;
  const stripped = stripFutureFollowUpPermission(current);
  // A separate current-offer request remains valid beside future marketing
  // permission. Never interpret future consent alone as current pricing.
  if (stripped.hasFuturePermission && !hasExplicitPriceRequest(stripped.text) &&
      !currentOfferService) return null;

  const continued = type === "price" ? resolveContinuedTreatmentPriceService({
    customerText: current, conversationHistory, services, serviceAliases, promotions,
  }) : null;
  // A verified, timestamped customer-led thread can continue through a
  // complimentary introductory assessment. This must not be treated as a
  // second paid-treatment choice or rely on a model/CRM/ad-only guess.
  const established = type === "price" && hasExplicitPriceRequest(current)
    ? resolveEstablishedTreatmentPrice({
        customerText: current, session: conversationHistory,
        services, serviceAliases, now,
      }) : null;
  const anchor = independentRequest
    ? { treatment: independentRequest.treatment, source: "current_customer" }
    : currentOfferService
    ? { treatment: currentOfferService.name, source: "customer_current_offer" }
    : continued
    ? { treatment: continued.name, source: "continued_customer" }
    : concernContinuation || bothContinuation
      ? { treatment: (concernContinuation || bothContinuation).name,
          source: bothContinuation ? "customer_concern_both" : "customer_concern_continuation" }
    : established
      ? { treatment: established.name, source: "customer_established_treatment" }
    : clarifiedPriceService && conversationHistory.at(-1)?.verifiedQuotedMessage
      ? { treatment: clarifiedPriceService, source: "customer_price_clarification" }
    : (() => {
        const customer = verifiedServiceAnchor({
          customerText: current, conversationHistory, services, serviceAliases,
          modelTreatment: treatment,
        });
        const ad = verifiedMetaAdPriceAnchor({
          customerText: current, conversationHistory, services, serviceAliases,
          promotions, metaAdContext,
          allowCreativeEcho: allowVerifiedAdPricing, now,
        });
        // A customer naming a different treatment always wins. The only
        // exception is a generic service word copied from this ad's own
        // headline, e.g. 徒手整骨 in a verified pelvic advertisement.
        return customer && (!ad ||
          !ad.creativeEchoServices?.includes(customer.treatment))
          ? customer : (ad || customer);
      })();
  if (!anchor || (clarifiedPriceService &&
      clarifiedPriceService !== anchor.treatment)) return null;

  // A single decision supplies the same package choices and amounts to both
  // the text formatter and the optional media selector. Missing/conflicting
  // prices are recorded as null and must never authorize promo media.
  const prices = verifiedPricesForService(
    anchor.treatment, promotions,
    currentOfferService ? currentOfferRequestText(current,
      { modelOfferQuery: packageQuery === true }) : current,
    conversationHistory, { clarifiedPriceService, allowTextOnlyOffers: true, now }
  );
  // Some clients configure prices directly on SERVICES without promotions.
  // Reuse that verified service text only when there is no active offer for
  // this treatment. A conflicting/uncertain active offer must fail closed.
  const activeOffer = getActivePromotions(promotions,new Date(now)).some(p => p.linkedService === anchor.treatment);
  const rawServicePrice = !activeOffer
    ? services.find(s => s.name === anchor.treatment)?.priceRange : null;
  // SERVICE.priceRange may contain expired marketing copy or ambiguous ranges.
  // Only a single explicitly standing MYR price can be quoted as a fallback.
  const servicePrice = typeof rawServicePrice === "string" &&
    rawServicePrice.trim().length <= 100 &&
    !STALE_SERVICE_PRICE.test(rawServicePrice) &&
    SINGLE_STANDING_PRICE.test(rawServicePrice.trim())
      ? rawServicePrice.trim() : null;
  return Object.freeze({
    type, treatment: anchor.treatment, source: anchor.source,
    clarifiedPriceService, prices, servicePrice,
    ...(independentRequest ? {
      scopedPriceText: independentRequest.priceText,
      scopedRefusedTreatment: independentRequest.refusedTreatment,
    } : {}),
  });
}

// Gemini classifies the current intent. Verify factual service/package evidence,
// rather than requiring another affirmative price-keyword match.
// Existing price-relative phrases are negative validation evidence only;
// they cannot independently authorize a quote or override a model selection.
function relativePackageReference(current) {
  const cheaper=/(?:较便宜|較便宜|比较便宜|比較便宜|最便宜|更便宜|\b(?:cheaper|cheapest|lowest priced|lebih murah|paling murah)\b)/iu.test(current);
  const dearer=/(?:较贵|較貴|比较贵|比較貴|最贵|最貴|更贵|更貴|\b(?:more expensive|most expensive|highest priced|lebih mahal|paling mahal)\b)/iu.test(current);
  return {cheaper,dearer};
}

// Negative evidence only: a complete, ordinary introduction to a configured
// service is not an amount request. Match the whole message around the
// configured name/alias, not individual positive pricing keywords. Any
// additional question remains for the model and existing validators.
function isPlainNamedTreatmentInterest(current, candidate) {
  if (!candidate || hasExplicitPriceRequest(current) ||
      hasExplicitPackageOptionsRequest(current)) return false;
  const key=value=>String(value||"").normalize("NFKC").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu,"");
  const text=key(current);
  for (const term of candidate.terms) {
    const name=key(term.value);
    if (!name) continue;
    const at=text.indexOf(name);
    if(at<0) continue;
    const before=text.slice(0,at), after=text.slice(at+name.length);
    if (/^(?:(?:你好|您好|hi|hello))?(?:我)?(?:也|还|還|现在|現在|这次|這次)?(?:想|要|希望)(?:了解|知道|咨询|諮詢|问问|問問|看看|做|试试|試試)$/u.test(before) &&
        /^(?:疗程|療程|护理|護理|治疗|治療|的资料|的資料|的介绍|的介紹|一下)?$/u.test(after)) return true;
    if (/^(?:(?:hi|hello))?(?:im|iam|idlike|iwouldlike|iwant)(?:also)?(?:interestedin|toknowmoreabout|tolearnmoreabout|toknowabout|tolearnabout|tofindoutabout|totry|toaskabout)(?:the|your)?$/u.test(before) &&
        /^(?:facial)?(?:treatment|care|service)?(?:please)?$/u.test(after)) return true;
    if (/^(?:(?:hi|hello))?(?:saya)?(?:juga)?(?:berminat(?:dengan|tentang|untuk)?|nak(?:tahu(?:tentang)?|cuba)|mahu(?:tahu(?:tentang)?|cuba))(?:rawatan)?$/u.test(before) &&
        /^(?:rawatan|care)?$/u.test(after)) return true;
  }
  return false;
}

// A delivered recommendation can establish a service only after the customer
// participates in that particular treatment discussion. This is not a service
// inference from symptoms, an ad, a CRM field or an isolated assistant name.
function engagedRecommendationAnchor({turns, treatment, candidates, current, now}) {
  const end=turns.length-1;
  // The structured current price intent has already passed the outer
  // negative gates. Do not require another positive price keyword.
  // Reject ordinary concern/benefit statements and unscoped admin turns
  // independently of the provider's pricing classification.
  if (/^(?:会|會|有|是|对|對|嗯|是的|yes|yep|ya|betul|ada|ok|okay|好的)[\s.!！。😊]*$/iu.test(current)) return -1;
  if (/(?:有什么作用|有什麼作用|有什么好处|有什麼好處|怎么做|怎麼做|如何做|效果如何|会有效吗|會有效嗎|\b(?:what are the benefits|how does it work|what does it do|what is it|how is it done|what are the results|can it help|apa manfaat|bagaimana ia berfungsi)\b)/iu.test(current)) return -1;
  const key=value=>String(value||"").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu,"");
  const stopWords=new Set("the and for with that this you your i me my we our it to a an is are was be am of in on at as what which where when would could can will how do does did have had want need like about please also saya awak anda yang dan untuk nak mahu ini itu boleh ada apa mana macam".split(" "));
  const terms=value=>String(value||"").normalize("NFKC").toLowerCase()
    .split(/[\s,，、。.!！?？;；:：/]+/u).map(key)
    .filter(s=>s.length>=2&&!stopWords.has(s));
  const overlaps=(answer,question)=>{
    const normalized=String(question||"").normalize("NFKC").toLowerCase();
    const words=new Set(normalized.match(/[a-z0-9]+/gu)||[]);
    return terms(answer).some(s=>/^[a-z0-9]+$/u.test(s)
      ? words.has(s) : key(normalized).includes(s));
  };
  const affirmative=/^(?:会|會|有|是|对|對|嗯|是的|yes|yep|ya|betul|ada)[\s.!！。😊]*$/iu;
  const polar=/(?:会不会|會不會|有没有|有沒有|是否|会经常|會經常|是不是|(?:吗|嗎)[?？]|\b(?:do you|are you|have you|is it|does it|adakah|ada tak|awak ada)\b)/iu;
  const meaningful=t=>t?.role==="user" && typeof t.content==="string" &&
    t.content.trim().length>0 && !isGreetingOrLanguageOnly(t.content) &&
    !RESET.test(t.content) && !REFUSAL.test(t.content) &&
    !AD_NEGATED_TOPIC.test(t.content) && !AD_BROAD_TOPIC.test(t.content) &&
    !hasClinicalMediaRisk(t.content) && !UNRELATED.test(t.content) &&
    !hasExplicitPriceRequest(t.content) &&
    !/^\s*(?:thanks?|thank you|terima kasih|谢谢|謝謝|ok(?:ay)?|好的|明白了|了解了)[\s.!！。]*$/iu.test(t.content);
  // Both *concerns* can be selected after one recommended treatment.
  // The caller already checks that the delivered prompt names no competing
  // paid service. Do not interpret "both treatments" as a single price.
  const bothConcerns=/^(?:(?:两|兩|二|2)\s*(?:种|種|个|個|方面)?\s*都(?:在意|有|想改善|是|需要)?|都在意|两方面都在意|兩方面都在意|both(?: concerns| issues)?|kedua-dua(?: masalah)?)[\s.!！。😊]*$/iu;
  const concernChoice=/(?:在意|困扰|困擾|想改善|concern|bother|masalah|risau)[^?？\n]{0,140}(?:还是|還是|或者|\bor\b|\batau\b)/iu;
  const engaged=(answer,question)=>meaningful(answer) &&
    !/[?？]/u.test(answer.content) && /[?？]/u.test(question) &&
    (overlaps(answer.content,question) || (affirmative.test(answer.content)&&polar.test(question)) ||
      (bothConcerns.test(answer.content)&&concernChoice.test(question)));
  // A literal answer to the preceding concern question is not a new
  // pricing enquiry even if the model mistakenly marks it commercial.
  if (!hasExplicitPriceRequest(current) &&
      engaged({role:"user",content:current},pricingMessageText(turns[end-1]))) return -1;
  for (let i=end-2;i>=Math.max(1,end-8);i--) {
    const t=turns[i], copy=pricingMessageText(t).trim();
    if (t?.role!=="assistant" || t.pricingDeliveredBotMessage!==true ||
        isVerifiedStaffTurn(t) || t.verifiedOutboundImageUrl ||
        !findServicesInText(copy,candidates).includes(treatment) ||
        assistantIntroducesCompetingPaidService(t,treatment,candidates) ||
        !/[?？]/u.test(copy) || !isRecentPricingThread(turns,i-1,now)) continue;
    const before=turns[i-1], answer=turns[i+1];
    // Two independent conversational links: the bot reflects the customer's
    // concern, and the customer answers a question about that recommendation.
    // A generic yes/no answer alone, or a random nonempty message, is not proof.
    if (!meaningful(before) || !engaged(answer,copy) ||
        !overlaps(before.content,copy) ||
        findServicesInText(before.content,candidates).some(name=>name!==treatment) ||
        /\b(?:RM|MYR)\s*\d/iu.test(copy)) continue;
    const safe=turns.slice(i+1,end).every((t,offset)=>{
      const value=pricingMessageText(t);
      if(t?.role==="user") {
        const preceding=turns[i+offset];
        return engaged(t,pricingMessageText(preceding)) &&
          findServicesInText(value,candidates).every(name=>name===treatment);
      }
      if(t?.role!=="assistant" || isVerifiedStaffTurn(t) ||
          t.pricingDeliveredBotMessage!==true || t.verifiedOutboundImageUrl ||
          /\b(?:RM|MYR)\s*\d/iu.test(value)) return false;
      const names=findServicesInText(value,candidates);
      if(names.length && names.every(name=>name==="1对1体态评估") &&
          /(?:免费|免費|complimentary|free|percuma)/iu.test(value)) return true;
      return !assistantIntroducesCompetingPaidService(t,treatment,candidates);
    });
    if(safe) return i;
  }
  return -1;
}

// Narrow duplicate-intent safeguard for a burst of separate customer
// messages. A recent customer-authored commercial request is required;
// old quotes, ad copy and automated reminders cannot activate this gate.
// Outside the burst, the ordinary model-led resolver remains unchanged.
const RAPID_PRICE_BURST_MS = 15_000;
function staleCommercialIntent({customerText,conversationHistory=[],services=[],
  serviceAliases=[],allowOfferEnquiries=false,modelIntent,now=Date.now()}={}) {
  if (!modelIntent?.priceQuery && !modelIntent?.packageQuery) return false;
  const current=String(customerText||"").trim();
  const turns=Array.isArray(conversationHistory)?conversationHistory:[];
  const last=turns.at(-1), at=last?.pricingCreatedAtMs;
  if (!current || last?.role!=="user" || pricingMessageText(last).trim()!==current ||
      !Number.isFinite(at) || !isRecentPricingThread(turns,turns.length-1,now)) return false;
  const requested=value=>hasExplicitPriceRequest(value) ||
    isStandalonePriceQuestion(value) || hasExplicitPackageOptionsRequest(value) ||
    (allowOfferEnquiries && isCurrentOfferEnquiry(value,
      {modelOfferQuery:modelIntent.packageQuery===true}));
  if (requested(current)) return false;
  // Independently named current selections and verified quoted references
  // retain normal model-led authorization. Never infer stale intent merely
  // from the clock when a newer treatment discussion has begun.
  const candidates=serviceCandidates(services,serviceAliases);
  if (safeServiceFromCustomer(current,services,serviceAliases)) return false;
  // Existing independently verified price clarifications and selected
  // relative package options still go through their original validators.
  if (resolveClarifiedPriceService({customerText,conversationHistory:turns,services,serviceAliases,now}) &&
      !hasTreatmentPriceContent(pricingMessageText(turns.at(-2)))) return false;
  if (modelIntent.promotionOption!=null &&
      Object.values(relativePackageReference(current)).some(Boolean)) return false;
  for(let i=turns.length-2;i>=Math.max(0,turns.length-9);i--){
    const t=turns[i], priorAt=t?.pricingCreatedAtMs;
    if(!Number.isFinite(priorAt)||priorAt>at||at-priorAt>RAPID_PRICE_BURST_MS ||
        isVerifiedStaffTurn(t)) break;
    // Require an actual earlier customer price request, not the model's
    // inherited offer flag or an isolated package mention.
    if(t.role!=="user") continue;
    const previousText=pricingMessageText(t);
    const named=[...new Set(findServicesInText(previousText,candidates))];
    if(named.length>1 || (named.length===1 && named[0]!==modelIntent.treatment)) break;
    if(hasCurrentPriceAmountRequest(previousText) || isStandalonePriceQuestion(previousText)) return true;
    // A new explicit selection separates a later genuine price paraphrase
    // from a commercial request about an earlier discussion.
    if(named.length===1) break;
  }
  return false;
}

// A standalone explicit price question can refer to the latest delivered
// single-treatment explanation. A bounded scan allows same-topic messages,
// but never treats automated copy, images or undelivered text as an anchor.
// An independent amount question after sustained, customer-led single-service
// discussion must not depend on the last assistant's booking wording or the
// model repeating the service label. Keep all pricing and clinical authority
// separate. Historical symptoms can only support a text-only factual quote.
const ENGAGED_BRIDGE = /^(?:(?:请问|請問)\s*)?(?:想了解这个|想了解這個|想了解|全身|整体|整體|全部都有|都有|全部|有|好的明白|好明白|好的|明白了?|了解了?|可以|ok(?:ay)?|yes|noted|baik|faham|(?:平日|周末|週末|weekday|weekend)(?:吧|呢|可以|方便)?|(?:可以|能)(?:先)?(?:尝试|嘗試|体验|體驗|试做|試做)(?:吗|嗎|呢)?|(?:can|could)\s+i\s+(?:try|book)(?:\s+it)?|(?:nak|boleh)\s+cuba)[\s?？。!！😊]*$/iu;
const PERIOD_HISTORY = /(?:月经|月經|经期|經期|来例假|來例假|menstruat|on (?:my|the) period|haid)/iu;
// Project only a proven two-clause administrative + monetary enquiry
// onto the existing price-context resolvers. The original inbound remains
// unchanged for approval, clinical checks, final wording and media.
function mixedPriceContext(customerText,history){
  const business=require("./verifiedPricingBusinessFacts");
  const mixed=business.splitPriceBusinessQuestion(customerText);
  if(!mixed||hasClinicalMediaRisk(customerText)||!Array.isArray(history)||
     history.at(-1)?.role!=="user"||pricingMessageText(history.at(-1)).trim()!==String(customerText||"").trim())return null;
  return {customerText:mixed.priceText,conversationHistory:[...history.slice(0,-1),{...history.at(-1),content:mixed.priceText}]};
}
function isolatedVerifiedAmountQuestion(text) {
  const value=String(text||"").normalize("NFKC").trim();
  const business=require("./verifiedPricingBusinessFacts");
  if(require("./repeatVisitPriceReply").hasExplicitSubsequentPriceEvidence(value))return false;
  if(!hasClinicalMediaRisk(value)&&business.splitPriceBusinessQuestion(value))return true;
  return Boolean(value && value.length<=70 && hasExplicitPriceRequest(value) &&
    (isGenericChineseFeeQuestion(value) || (isStandalonePriceQuestion(value) && hasCurrentPriceAmountRequest(value))));
}
function resolveEngagedSingleServiceContext({customerText,conversationHistory=[],services=[],serviceAliases=[],promotions=[],complimentaryAssessmentExperienceEnabled=false,now=Date.now()}={}) {
  const current=String(customerText||"").trim();
  const mixed=mixedPriceContext(current,conversationHistory);
  if(mixed)return resolveEngagedSingleServiceContext({...mixed,services,serviceAliases,promotions,complimentaryAssessmentExperienceEnabled,now});
  if((!isolatedVerifiedAmountQuestion(current) && !require("./neutroPriceContinuity").recoveryQuestion(current)) || hasClinicalMediaRisk(current) ||
     isPurePriceObjection(current) || REFUSAL.test(current) || RESET.test(current) ||
     SPECIFIC_ADMIN_FEE.test(current) || hasFuturePromotionPermissionWithoutPrice(current) ||
     isComplimentaryAssessmentFeeQuestion(current,complimentaryAssessmentExperienceEnabled,conversationHistory) ||
     unresolvedIntroAssessmentPriceReference({customerText:current,conversationHistory,services,serviceAliases,enabled:complimentaryAssessmentExperienceEnabled,now}))return null;
  const turns=Array.isArray(conversationHistory)?conversationHistory:[];
  if(turns.at(-1)?.role!=="user" || pricingMessageText(turns.at(-1)).trim()!==current)return null;
  const candidates=serviceCandidates(services,serviceAliases);
  const end=turns.length-1;
  const routineService=require("./complimentaryAssessmentExperience").verifiedRoutineAssessmentPriceService({
    customerText:current,conversationHistory:turns,services,serviceAliases,
    enabled:complimentaryAssessmentExperienceEnabled,now});
  const shared=require("./verifiedPriceReply").verifiedSharedFacialOffer(promotions,now);
  const contextFor=(treatment,clinicalHistory=false)=>{
    const active=getActivePromotions(promotions,new Date(now)).filter(p=>p.linkedService===treatment&&p.sendOnPriceQuery===true);
    const options=active.length===1?promotionPackages(active[0]):[];
    const recent=turns.filter(t=>Number.isFinite(t.pricingCreatedAtMs)&&t.pricingCreatedAtMs>=now-3*3600000);
    if(recent.some(t=>t.role==="user"&&(
      /(?:下次|之后每次|之後每次|第二次|后续疗程|後續療程|subsequent|next session|second session|sesi seterusnya|sesi kedua)/iu.test(pricingMessageText(t))||
      (options.length>1&&findMentionedPromotionPackages(options,pricingMessageText(t)).length>0))))return null;
    return Object.freeze({treatment,clinicalHistory,packageCount:options.length});
  };
  const delivered=require("./neutroPriceContinuity").deliveredPriceContext({
    customerText:current,conversationHistory:turns,services,serviceAliases,promotions,now});
  if(delivered)return contextFor(delivered,require("./neutroPriceContinuity").clinicalPriceHistory(turns));
  if(!isolatedVerifiedAmountQuestion(current)||findServicesInText(current,candidates).length)return null;
  if(routineService)return contextFor(routineService);
  // At most three hours and the most recent 30 trusted messages.
  const floor=Math.max(0,end-29);
  let clinicalHistory=false,engaged=false, repeatedService=null, sharedOutcomeBridgeUsed=false;
  for(let i=end-1;i>=floor;i--){
    const turn=turns[i],value=pricingMessageText(turn).trim();
    if((!value && !(turn.role==="assistant" && turn.verifiedOutboundImageUrl && turn.pricingDeliveredBotMessage===true)) || isVerifiedStaffTurn(turn) || !Number.isFinite(turn.pricingCreatedAtMs) ||
       turn.pricingCreatedAtMs<now-3*3600000 || turn.pricingCreatedAtMs>now+60000)return null;
    if(turn.role==="assistant")continue;
    if(turn.role!=="user" || typeof turn.content!=="string" || RESET.test(value)||REFUSAL.test(value)||SPECIFIC_ADMIN_FEE.test(value))return null;
    // A current or previous explicit safety/ownership request is never
    // commercial authority. Historical non-urgent suitability is text only.
    if(require("./attentionTriggers").checkKeywordTriggers(value))return null;
    const stripped=stripFutureFollowUpPermission(value);
    const source=stripped.hasFuturePermission?stripped.text:value;
    const names=[...new Set(findServicesInText(source,candidates))];
    if(names.length>1)return null;
    const selected=safeServiceFromCustomer(source,services,serviceAliases);
    if(names.length===1){
      if(!selected || selected.name!==names[0] || (repeatedService && repeatedService!==selected.name) || !engaged ||
         hasClinicalMediaRisk(source) || !isRecentPricingThread(turns,i,now))return null;
      if(sharedOutcomeBridgeUsed&&!shared?.services.includes(selected.name))return null;
      const between=turns.slice(i+1,end);
      const replies=between.filter(t=>t.role==="assistant");
      const confirmed=replies.filter(t=>t.pricingDeliveredBotMessage===true &&
        !t.verifiedOutboundImageUrl && findServicesInText(pricingMessageText(t),candidates).includes(selected.name));
      if(!confirmed.length){
        // A bare pelvic concern answer is a repetition, not a new treatment
        // choice. Require an earlier same-service customer anchor and a
        // delivered treatment explanation; never widen a conflicting topic.
        const prompt=turns[i-1];
        if(selected.name==="骨盆调理" && /^(?:骨盆|骨盆调理|骨盆調理)[\s。!！]*$/u.test(source) &&
          prompt?.role==="assistant" && prompt.pricingDeliveredBotMessage===true &&
          /(?:想改善|在意|困扰|困擾|哪一方面)/u.test(pricingMessageText(prompt)) &&
          /[?？]/u.test(pricingMessageText(prompt))){
          repeatedService=selected.name;
          engaged=true;
          continue;
        }
        return null;
      }
      for(const reply of replies){
        if(isVerifiedStaffTurn(reply))return null;
        const copy=pricingMessageText(reply);
        // Only the named pelvic explanation may contain these specific
        // descriptive overlaps. Preserve explicit competing service offers,
        // independent prices and customer-selected treatment changes.
        let descriptiveCopy=copy;
        if(selected.name==="骨盆调理"){
          descriptiveCopy=copy.split(/([。！？!?\n])/u).map(clause=>{
            if(/(?:另外|另一个|另一个疗程|另一项|其他疗程|也(?:有提供|可以做|提供)|还(?:有提供|提供)|独立|分别|套餐|配套|\b(?:another|separate|also offer)\b|\bRM\s*\d+)/iu.test(clause))return clause;
            if(/骨盆(?:调理|調理|调整|調整)/u.test(clause)&&/(?:主要针对|主要針對|属于|屬於|是).{0,80}(?:徒手调理项目|徒手調理項目)/u.test(clause))
              clause=clause.replace(/(?:徒手调理项目|徒手調理項目)/gu,"护理项目");
            clause=clause.replace(/(?:产后|產後)(?:想调理体态|想調理體態|体态(?:平衡|变化|改变)?|體態(?:平衡|變化|改變)?)/gu," ");
            return clause;
          }).join("");
        }
        let competing=findServicesInText(descriptiveCopy,candidates).filter(n=>n!==selected.name);
        // The configured free introductory assessment is not another paid
        // service; do not ignore an independently charged assessment.
        if(complimentaryAssessmentExperienceEnabled && !hasTreatmentPriceContent(copy) && !isSeparateAssessmentOffer(copy) &&
           /(?:先|评估|評估|assessment|penilaian)/iu.test(copy))
          competing=competing.filter(n=>n!=="1对1体态评估");
        const sameSharedOffer=shared?.services.includes(selected.name)&&
          competing.length>0&&competing.every(name=>shared.services.includes(name))&&
          reply.pricingDeliveredBotMessage===true&&!isVerifiedStaffTurn(reply)&&
          !hasTreatmentPriceContent(copy)&&!isSeparateAssessmentOffer(copy);
        if(competing.length && !sameSharedOffer && assistantIntroducesCompetingPaidService({...reply,content:descriptiveCopy},selected.name,candidates))return null;
      }
      const active=getActivePromotions(promotions,new Date(now)).filter(p=>p.linkedService===selected.name && p.sendOnPriceQuery===true);
      const options=active.length===1?promotionPackages(active[0]):[];
      // A generic amount question may show all packages of ONE established
      // treatment. Do not widen a previous specific package selection or
      // substitute another offer for a later-session price.
      if(options.length>1 && between.some(t=>t.role==="user" &&
        findMentionedPromotionPackages(options,pricingMessageText(t)).length>0))return null;
      if(between.some(t=>t.role==="user" &&
        /(?:下次|之后每次|之後每次|第二次|后续疗程|後續療程|subsequent|next session|second session|sesi seterusnya|sesi kedua)/iu.test(pricingMessageText(t))))return null;
      // A verified customer topic is still useful if its offer is missing or
      // ambiguous. It is NOT authorization to quote or send promotion media.
      return Object.freeze({treatment:selected.name,clinicalHistory,packageCount:options.length});
    }
    if(hasFuturePromotionPermissionWithoutPrice(value))return null;
    // A prior symptom statement is engagement only for an independent
    // amount enquiry. Do not classify the customer's current health question
    // as commercial, skip a safety/ownership trigger or permit price media.
    const historicalSymptoms=/(?:疼痛|痛|酸痛|肿胀|腫脹|浮肿|浮腫|有点肿|有點腫|麻木|走路.{0,12}疼|\b(?:pain|aching|swelling|sore|numbness|sakit|bengkak|kebas)\b)/iu.test(value)
      &&!/[?？]/u.test(value)&&!hasExplicitPriceRequest(value);
    if(hasClinicalMediaRisk(value)||PERIOD_HISTORY.test(value)||historicalSymptoms){
      if(require("./attentionTriggers").isActiveSafetyConcern(value))return null;
      clinicalHistory=true;engaged=true;continue;
    }
    if(isolatedVerifiedAmountQuestion(value))continue;
    // Ordinary answers to a delivered concern/scheduling prompt can carry
    // context without enumerating each possible answer. Independent questions
    // about another topic, commercial terms, refusal and unknown attachments
    // cannot establish continuity. Current clinical and staff gates remain.
    // Result photos are sent independently of the text reply. A customer
    // can answer the last real question after one or more delivered photos.
    // Look through only a short, verified, same-treatment result sequence;
    // a new service, unknown artwork, staff turn or actual text stops it.
    let promptIndex=i-1;
    let resultService=null;
    while(promptIndex>=floor && i-promptIndex<=4){
      const media=turns[promptIndex];
      if(media?.role!=="assistant" || media.pricingDeliveredBotMessage!==true ||
         !media.verifiedOutboundImageUrl || isVerifiedStaffTurn(media))break;
      const caption=pricingMessageText(media);
      const names=[...new Set(findServicesInText(caption,candidates))];
      if(names.length!==1 || (resultService && names[0]!==resultService) ||
         !/(?:before\s*&\s*after|before\s+and\s+after|参考图|參考圖|护理后|護理後|案例)/iu.test(caption))break;
      resultService=names[0];
      promptIndex--;
    }
    const previous=turns[promptIndex];
    const prompt=pricingMessageText(previous);
    const matchesResultPrompt=!resultService ||
      (findServicesInText(prompt,candidates).includes(resultService) &&
       !assistantIntroducesCompetingPaidService(previous,resultService,candidates));
    const promptedAnswer=matchesResultPrompt && typeof turn.content==="string" && value.length<=100 &&
      previous?.role==="assistant" && previous.pricingDeliveredBotMessage===true &&
      !previous.verifiedOutboundImageUrl && !isVerifiedStaffTurn(previous) &&
      /[?？]/u.test(prompt) &&
      /(?:在意|困扰|困擾|想改善|主要|部位|情况|情況|方便|哪天|哪一天|星期|时间|時間|concern|improve|area|symptom|convenient|weekday|weekend|masa|bahagian|masalah|sesuai)/iu.test(prompt) &&
      !/[?？]/u.test(value) && !hasExplicitPriceRequest(value) &&
      !hasExplicitPackageOptionsRequest(value) && !AD_NEGATED_TOPIC.test(value) &&
      !UNRELATED.test(value) &&
      !/(?:另外|其他|其它|改做|换|換|\b(?:another|different|instead|switch)\b|\b(?:lain|tukar)\b)/iu.test(value);
    // A question about the session count of delivered result photos is
    // still the same treatment discussion, not a request for another price.
    const resultCountQuestion=/^(?:(?:请问|請問)\s*)?(?:这|這)(?:是|个|個|些|两组|兩組)?\s*(?:多少|几|幾)次(?:的)?(?:效果|变化|變化)[\s?？。!！]*$/u.test(value);
    const priorPhoto=turns[i-1], resultAnswer=turns[i+1];
    const verifiedResultBridge=resultCountQuestion && priorPhoto?.role==="assistant" &&
      priorPhoto.pricingDeliveredBotMessage===true && Boolean(priorPhoto.verifiedOutboundImageUrl) &&
      /(?:before\s*&\s*after|护理后|護理後|参考图|參考圖)/iu.test(pricingMessageText(priorPhoto)) &&
      resultAnswer?.role==="assistant" && resultAnswer.pricingDeliveredBotMessage===true &&
      /(?:照片|图片|圖片|参考|參考).{0,30}(?:单次|單次|一次)|(?:单次|單次|一次).{0,30}(?:照片|图片|圖片|参考|參考)/u.test(pricingMessageText(resultAnswer));
    if(!ENGAGED_BRIDGE.test(value) && !isBriefLocationHoursQuestion(value) && !promptedAnswer && !verifiedResultBridge){
      if(!shared||!isTreatmentOutcomeOnly(value))return null;
      sharedOutcomeBridgeUsed=true;
    }
    // A bare "all" describes concerns only after a real delivered question.
    if(/^(?:全部|都有|全部都有)/u.test(value) &&
       !(matchesResultPrompt && previous?.role==="assistant" && previous.pricingDeliveredBotMessage===true &&
         !previous.verifiedOutboundImageUrl && /[?？]/u.test(prompt)))return null;
    engaged=true;
  }
  return null;
}

function resolveEngagedSingleServicePrice({now=Date.now(),onContext,...input}={}){
  const context=resolveEngagedSingleServiceContext({...input,now});
  // Internal caller may retain the exact context for a missing-price review.
  // It is never supplied back as authority to approve amounts or media.
  if(typeof onContext==="function")onContext(context);
  if(!context?.packageCount)return null;
  const current=String(input.customerText||"").trim();
  const turns=Array.isArray(input.conversationHistory)?input.conversationHistory:[];
  const prices=verifiedPricesForService(context.treatment,input.promotions||[],current,turns,{allowTextOnlyOffers:true,now});
  if(!prices?.length || prices.length!==context.packageCount)return null;
  return Object.freeze({type:"price",treatment:context.treatment,source:"customer_engaged_single_offer",
    prices,servicePrice:null,clinicalHistory:context.clinicalHistory,clarifiedPriceService:context.treatment});
}

function directDeliveredPriceReference({customerText,conversationHistory=[],services=[],serviceAliases=[],resultMedia=[],complimentaryAssessmentExperienceEnabled=false,now=Date.now()}={}) {
  const current=String(customerText||"").trim();
  const mixed=mixedPriceContext(current,conversationHistory);
  if(mixed)return directDeliveredPriceReference({...mixed,services,serviceAliases,resultMedia,complimentaryAssessmentExperienceEnabled,now});
  if (!isStandalonePriceQuestion(current) || !hasCurrentPriceAmountRequest(current) ||
      require("./repeatVisitPriceReply").hasExplicitSubsequentPriceEvidence(current) || hasClinicalMediaRisk(current) || SPECIFIC_ADMIN_FEE.test(current) ||
      REFUSAL.test(current) || RESET.test(current) || AD_BROAD_TOPIC.test(current)) return null;
  const turns=Array.isArray(conversationHistory)?conversationHistory:[];
  const end=turns.length-1, last=turns[end], floor=Math.max(0,end-10);
  if (last?.role!=="user" || pricingMessageText(last).trim()!==current) return null;
  const candidates=serviceCandidates(services,serviceAliases);
  const namesOf=t=>[...new Set(findServicesInText(pricingMessageText(t),candidates))];
  const ack=value=>/^(?:谢谢|謝謝|嗯|哦|好(?:的)?|明白了|了解了|thanks?|thank you|ok(?:ay)?|noted|baik|terima kasih)[\s.!！。😊🙏]*$/iu.test(value);
  const blocked=value=>RESET.test(value)||REFUSAL.test(value)||AD_NEGATED_TOPIC.test(value)||
    AD_BROAD_TOPIC.test(value)||SPECIFIC_ADMIN_FEE.test(value)||
    hasFuturePromotionPermissionWithoutPrice(value);
  // Verified, readable staff participation can preserve an existing topic.
  // It cannot establish a treatment on its own or authorize a price.
  const safeStaffBridge=t=>isVerifiedStaffTurn(t) && t.pricingVerifiedStaffText===true &&
    !t.pricingBusinessAppPlaceholder && !t.verifiedOutboundImageUrl &&
    Boolean(pricingMessageText(t).trim()) &&
    !/\[unsupported|message deleted/iu.test(pricingMessageText(t)) &&
    !hasClinicalMediaRisk(pricingMessageText(t)) && !blocked(pricingMessageText(t)) &&
    !hasCommercialReplyContent(pricingMessageText(t)) && !hasTreatmentPriceContent(pricingMessageText(t));
  for(let i=end-1;i>floor;i--){
    const bot=turns[i],copy=pricingMessageText(bot).trim();
    if(isVerifiedStaffTurn(bot)){if(!safeStaffBridge(bot))return null;continue;}
    if(bot?.role==="user" && (blocked(copy)||hasClinicalMediaRisk(copy))) return null;
    if(bot?.role!=="assistant" || bot.pricingDeliveredBotMessage!==true ||
       bot.verifiedOutboundImageUrl || !namesOf(bot).length) continue;
    const names=namesOf(bot);
    if(names.length===1&&names[0]==="1对1体态评估"&&complimentaryAssessmentExperienceEnabled)return null;
    if(names.length!==1 || assistantIntroducesCompetingPaidService(bot,names[0],candidates) ||
       copy.length<30 || hasTreatmentPriceContent(copy) || hasCommercialReplyContent(copy)) return null;
    const treatment=names[0];
    // Intervening neutral acknowledgements, contextual questions, delivered
    // same-service images or follow-ups do not supply new treatment authority.
    let openQuestion=isTreatmentScopeQuestion(copy);
    for(const t of turns.slice(i+1,end)){
      const value=pricingMessageText(t).trim(), mentioned=namesOf(t);
      if(!value || blocked(value)) return null;
      if(isVerifiedStaffTurn(t)){
        if(!safeStaffBridge(t)||mentioned.some(n=>n!==treatment))return null;
        continue;
      }
      if(t.role==="user"){
        if(hasClinicalMediaRisk(value)||mentioned.some(n=>n!==treatment) || isGreetingOrLanguageOnly(value) ||
           (UNRELATED.test(value)&&!isBriefLocationHoursQuestion(value)) ||
           !(ack(value)||mentioned.includes(treatment)||BRIDGE.test(value)||
             isBriefLocationHoursQuestion(value)||hasCurrentPriceAmountRequest(value)||
             (openQuestion && isTreatmentScopeAnswer(value)))) return null;
        openQuestion=false;
        continue;
      }
      if(t.role!=="assistant" || !(t.pricingDeliveredBotMessage===true ||
         t.pricingDeliveredAssessmentFollowUp===true) || hasTreatmentPriceContent(value)) return null;
      const intro=complimentaryAssessmentExperienceEnabled &&
        t.pricingDeliveredAssessmentFollowUp===true && !t.verifiedOutboundImageUrl &&
        mentioned.length===1 && mentioned[0]==="1对1体态评估" &&
        /(?:安排|先|邀请|邀請|预约|預約|体验|體驗|\b(?:arrange|book|try|assessment|penilaian|tempah)\b)/iu.test(value);
      if(!intro && (mentioned.some(n=>n!==treatment)||hasCommercialReplyContent(value))) return null;
      openQuestion=!t.verifiedOutboundImageUrl && isTreatmentScopeQuestion(value);
      // A caption can omit a service name. Bridge it ONLY using the exact
      // stored delivered image URL, uniquely owned by that enabled service.
      // The photo still cannot establish a treatment without customer/intro proof.
      if(t.verifiedOutboundImageUrl && !mentioned.includes(treatment)){
        const owners=[...new Set((Array.isArray(resultMedia)?resultMedia:[])
          .filter(group=>group?.enabled===true && Array.isArray(group.items) &&
            group.items.some(item=>item?.imageUrl===t.verifiedOutboundImageUrl))
          .map(group=>group.service).filter(Boolean))];
        if(owners.length!==1 || owners[0]!==treatment)return null;
      }
    }
    // Require real customer participation before the explanation. Skip only
    // neutral acknowledgements, and never cross opaque or conflicting staff
    // messages, a reset or a competing named service. This keeps a cold welcome or random offer from pricing.
    for(let j=i-1;j>=floor;j--){
      const prior=turns[j],rawBefore=pricingMessageText(prior).trim();
      // A named ad prefill can also grant future-contact permission. Strip
      // only that clause for historical evidence; the current-price gate is unchanged.
      const permission=stripFutureFollowUpPermission(rawBefore);
      const before=prior?.role==="user" && permission.hasFuturePermission &&
        safeServiceFromCustomer(permission.text,services,serviceAliases)?.name===treatment
        ? permission.text : rawBefore;
      if(isVerifiedStaffTurn(prior)){
        if(!safeStaffBridge(prior)||namesOf(prior).some(n=>n!==treatment))return null;
        continue;
      }
      if(prior?.role==="assistant"){
        if(namesOf(prior).some(n=>n!==treatment)) return null;
        continue;
      }
      if(prior?.role!=="user" || !before || blocked(before) || hasClinicalMediaRisk(before) ||
         isGreetingOrLanguageOnly(before) || UNRELATED.test(before) ||
         namesOf(prior).some(n=>n!==treatment)) return null;
      // A repeated price enquiry does not reset an already engaged topic.
      // Keep looking for participation; do not use the price request itself as the anchor.
      if(hasExplicitPriceRequest(before)){
        if(isStandalonePriceQuestion(before)&&hasCurrentPriceAmountRequest(before))continue;
        return null;
      }
      if(ack(before)) continue;
      if(isTreatmentScopeAnswer(before)){
        let promptIndex=j-1;
        while(promptIndex>=floor && safeStaffBridge(turns[promptIndex])){
          if(namesOf(turns[promptIndex]).some(n=>n!==treatment))return null;
          promptIndex--;
        }
        const prompt=turns[promptIndex];
        if(prompt?.role!=="assistant"||prompt.pricingDeliveredBotMessage!==true||
           isVerifiedStaffTurn(prompt)||prompt.verifiedOutboundImageUrl||
           !isTreatmentScopeQuestion(pricingMessageText(prompt))||
           !namesOf(prompt).includes(treatment)||assistantIntroducesCompetingPaidService(prompt,treatment,candidates))return null;
        // Include the earlier prompt in the established evidence, so the
        // scope reply is not an independent selection of an unknown service.
        j=promptIndex+1;
        continue;
      }
      if(!isRecentPricingThread(turns,j,now)) return null;
      return {treatment,index:j};
    }
    return null;
  }
  return null;
}

// A bare amount question immediately after a delivered result photo can refer
// to the customer's latest explicit choice even if an older bot reply compared
// several services. Neither an image alone nor an assistant guess is authority.
function ambiguousMalayAmountQuestion(text){
  return /^(?:berapa|brapa|brp)(?:\s+(?:ya|eh))?[\s?？.!！。]*$/iu.test(String(text||"").normalize("NFKC").trim());
}
function isDeliveredResultAmountQuestion(text){
  const current=String(text||"").normalize("NFKC").trim();
  const malay=/^(?:(?:berapa|brapa|brp)(?:\s+ya)?|berapa\s+(?:harga|kos)(?:\s+(?:ini|itu|nya))?|harga\s+(?:berapa|ini|itu))[\s?？.!！]*$/iu.test(current);
  return current.length<=115 && !NON_MONETARY_ONLY.test(current) &&
    (malay || (hasExplicitPriceRequest(current) &&
      (isStandalonePriceQuestion(current)||isGenericChineseFeeQuestion(current)||
       isContextualPriceReference(current)||
       /^(?:(?:想)?了解(?:一下|下)?|请问|請問)\s*(?:你们|你們|贵店|貴店)?\s*(?:收费|收費|价格|價格|价钱|價錢|费用|費用)\s*(?:如何|怎么|怎麼|怎样|怎樣|多少|呢|吗|嗎)?[\s?？.!！。]*$/u.test(current)||
       /^(?:what(?:'s| is)\s+the\s+(?:price|cost)|how\s+much\s+(?:is|for)\s+(?:this|that|it))[\s?？.!！]*$/iu.test(current))));
}

function resolveDeliveredResultPrice({customerText,conversationHistory=[],services=[],serviceAliases=[],
  promotions=[],resultMedia=[],complimentaryAssessmentExperienceEnabled=false,now=Date.now()}={}){
  const current=String(customerText||"").trim();
  const mixed=mixedPriceContext(current,conversationHistory);
  if(mixed)return resolveDeliveredResultPrice({...mixed,services,serviceAliases,promotions,resultMedia,complimentaryAssessmentExperienceEnabled,now});
  if(!isDeliveredResultAmountQuestion(current)||
     require("./repeatVisitPriceReply").hasExplicitSubsequentPriceEvidence(current)||
     hasClinicalMediaRisk(current)||SPECIFIC_ADMIN_FEE.test(current)||REFUSAL.test(current)||
     RESET.test(current)||hasFuturePromotionPermissionWithoutPrice(current)||
     unresolvedIntroAssessmentPriceReference({customerText:current,conversationHistory,services,serviceAliases,
       enabled:complimentaryAssessmentExperienceEnabled,now}))return null;
  const turns=Array.isArray(conversationHistory)?conversationHistory:[];
  const end=turns.length-1;
  if(turns[end]?.role!=="user"||pricingMessageText(turns[end]).trim()!==current)return null;
  const candidates=serviceCandidates(services,serviceAliases);
  if(findServicesInText(current,candidates).length)return null;
  const imageOwners=url=>[...new Set(resultMedia.filter(g=>g?.enabled===true&&
    Array.isArray(g.items)&&g.items.some(item=>[item?.imageUrl,
      ...Object.values(item?.mediaTranslations||{}).map(t=>t?.imageUrl)].some(u=>typeof u==="string"&&u===url)))
    .map(g=>g.service).filter(Boolean))];
  // Permit one delivered, neutral acknowledgement or invitation after the
  // result images. Do not cross a competing service, question about another
  // topic, staff turn, price, unverified message, or unknown image.
  const neutralAfterResult = t => t?.role==="assistant" &&
    t.pricingDeliveredBotMessage===true && !isVerifiedStaffTurn(t) &&
    !t.verifiedOutboundImageUrl &&
    /^(?:有任何问题(?:都)?可以(?:随时)?问我(?:哦|呀)?|有任何問題(?:都)?可以(?:隨時)?問我(?:哦|呀)?|(?:feel free to ask(?: me)?|let me know if you have (?:any )?questions)|(?:jika ada soalan,? boleh tanya(?: saya)?))[\s.!。！😊🙂💚]*$/iu.test(pricingMessageText(t).trim());
  const last=turns[neutralAfterResult(turns[end-1])?end-2:end-1];
  if(last?.role!=="assistant"||last.pricingDeliveredBotMessage!==true||
     isVerifiedStaffTurn(last)||!last.verifiedOutboundImageUrl)return null;
  const owners=imageOwners(last.verifiedOutboundImageUrl);
  if(owners.length!==1)return null;
  const treatment=owners[0];
  let anchor=-1;
  const floor=Math.max(0,end-24);
  const subsequent=/(?:下次|之后每次|之後每次|第二次|后续疗程|後續療程|\b(?:subsequent|next session|second session|sesi seterusnya|sesi kedua)\b)/iu;
  for(let i=end-2;i>=floor;i--){
    const t=turns[i],raw=pricingMessageText(t).trim();
    if(isVerifiedStaffTurn(t)||!raw)return null;
    if(t.role==="assistant")continue;
    if(t.role!=="user"||typeof t.content!=="string")return null;
    const permission=stripFutureFollowUpPermission(raw);
    const selectedText=permission.hasFuturePermission?permission.text:raw;
    if(RESET.test(selectedText)||REFUSAL.test(selectedText)||AD_NEGATED_TOPIC.test(selectedText)||
       AD_BROAD_TOPIC.test(selectedText)||hasClinicalMediaRisk(selectedText)||PERIOD_HISTORY.test(selectedText)||
       require("./attentionTriggers").checkKeywordTriggers(selectedText)||subsequent.test(selectedText)||
       SPECIFIC_ADMIN_FEE.test(selectedText)||
       require("./repeatVisitPriceReply").hasExplicitSubsequentPriceEvidence(selectedText))return null;
    const names=[...new Set(findServicesInText(selectedText,candidates))];
    if(names.length){
      if(names.length!==1||names[0]!==treatment||
         safeServiceFromCustomer(selectedText,services,serviceAliases)?.name!==treatment)return null;
      anchor=i;break;
    }
    // A short response to a delivered concern question can preserve the
    // customer's selected service. Independent questions cannot.
    const prior=turns[i-1],prompt=pricingMessageText(prior);
    if(!selectedText||selectedText.length>100||prior?.role!=="assistant"||
       prior.pricingDeliveredBotMessage!==true||prior.verifiedOutboundImageUrl||isVerifiedStaffTurn(prior)||
       !/[?？]/u.test(prompt)||!/(?:在意|困扰|困擾|想改善|部位|concern|improve|area|bahagian|masalah)/iu.test(prompt)||
       /[?？]/u.test(selectedText)||hasExplicitPriceRequest(selectedText)||
       hasExplicitPackageOptionsRequest(selectedText)||UNRELATED.test(selectedText)||
       /(?:另外|其他|其它|改做|换|換|\b(?:another|different|instead|switch|lain|tukar)\b)/iu.test(selectedText))return null;
  }
  if(anchor<0||!isRecentPricingThread(turns,anchor,now))return null;
  // Preserve a recent independently stated later-session price request for
  // the same treatment, even if a customer repeated the treatment name.
  // A different explicit service selection ends that earlier price thread.
  for(let i=anchor-1;i>=Math.max(0,anchor-12);i--){
    const t=turns[i],at=t?.pricingCreatedAtMs;
    if(!Number.isFinite(at)||at<now-3*3600000||isVerifiedStaffTurn(t))break;
    if(t.role!=="user")continue;
    const raw=pricingMessageText(t),stripped=stripFutureFollowUpPermission(raw);
    const copy=stripped.hasFuturePermission?stripped.text:raw;
    const named=findServicesInText(copy,candidates);
    if(RESET.test(copy)||named.some(name=>name!==treatment))break;
    if(require("./repeatVisitPriceReply").hasExplicitSubsequentPriceEvidence(copy))return null;
  }
  // Earlier clinical disclosures must not be bypassed by a photo.
  for(let i=anchor-1;i>=0;i--){
    const t=turns[i],at=t?.pricingCreatedAtMs;
    if(!Number.isFinite(at)||at<now-24*3600000)break;
    if((t.role==="user"||isVerifiedStaffTurn(t))&&(hasClinicalMediaRisk(pricingMessageText(t))||PERIOD_HISTORY.test(pricingMessageText(t))))return null;
  }
  // A terminal run of exact, uniquely owned images confirms the current
  // focus. Earlier delivered comparison text may mention another service;
  // no staff, unknown media, competing photo or price-bearing reply may bridge.
  let imageSeen=false;
  for(const t of turns.slice(anchor+1,end)){
    const copy=pricingMessageText(t).trim();
    if(t.role==="user"){if(imageSeen)return null;continue;}
    if(t.role!=="assistant"||isVerifiedStaffTurn(t)||t.pricingDeliveredBotMessage!==true||
       !copy||hasTreatmentPriceContent(copy))return null;
    if(t.verifiedOutboundImageUrl){
      const own=imageOwners(t.verifiedOutboundImageUrl);
      if(own.length!==1||own[0]!==treatment||
         findServicesInText(copy,candidates).some(n=>n!==treatment))return null;
      imageSeen=true;
    }else if(imageSeen && !(t===turns[end-1] && neutralAfterResult(t)))return null;
  }
  const active=getActivePromotions(promotions,new Date(now)).filter(p=>p?.linkedService===treatment&&p.sendOnPriceQuery===true);
  if(!imageSeen||active.length!==1)return null;
  const options=promotionPackages(active[0]);
  if(options.length>1 && turns.slice(anchor,end).some(t=>t.role==="user" &&
      findMentionedPromotionPackages(options,pricingMessageText(t)).length>0))return null;
  const prices=verifiedPricesForService(treatment,promotions,current,turns,
    {clarifiedPriceService:treatment,allowTextOnlyOffers:true,now});
  if(!prices?.length)return null;
  return Object.freeze({type:"price",treatment,source:"customer_delivered_result_price",
    clarifiedPriceService:treatment,prices,servicePrice:null,directDeliveredPriceReference:true});
}

// Service/outcome interest is negative commercial evidence, not a service
// classifier. Preserve explicit and natural financial questions, including
// mixed requests; no treatment names or positive price-keyword requirement.
function isTreatmentOutcomeOnly(customerText) {
  const value=String(customerText||"").normalize("NFKC").trim();
  if(!value || hasCurrentPriceAmountRequest(value) || hasExplicitPackageOptionsRequest(value) ||
     isCurrentOfferEnquiry(value) ||
     /(?:价[格钱錢位]|價[格钱錢位]|费用|費用|收费|收費|预算|預算|多少钱|多少錢|准备多少|準備多少|怎么算|怎麼算|花费|花費|配套|套餐|优惠|優惠|\b(?:price|pricing|costs?|fees?|pay(?:ing|ment)?|budget|afford|charges?|rates?|rm|myr|ringgit|package|offer|discount|harga|bayar|bayaran|kos|caj|bajet|sediakan|pakej|promosi)\b)/iu.test(value))return false;
  return /(?:想|希望|要)(?:让|讓|令)?(?:[^。！？?；;\n]{0,32})?(?:改善|收小|缩小|縮小|瘦|减脂|減脂|减掉|減掉|去掉|消除|紧致|緊致|变小|變小)|(?:可以|能|会|會)(?:[^。！？?；;\n]{0,20})?(?:改善|收小|缩小|縮小|变小|變小)|\b(?:want|would like|hope|need)\s+(?:to\s+(?:improve|reduce|slim|lose|shrink|tighten|get rid of)\b|(?:my|the)\s+[^.!?;\n]{1,55}\s+(?:to\s+)?(?:look|be|become)\s+(?:smaller|slimmer|firmer)\b)|\b(?:can|could)\s+(?:you|it|this|the treatment)\s+(?:help\s+(?:me\s+)?(?:to\s+)?)?(?:improve|reduce|slim|shrink)\b|\b(?:nak|mahu|ingin|boleh)\s+(?:kecilkan|mengecilkan|kurangkan|mengurangkan|kuruskan|memperbaiki|baiki|menegangkan)\b/iu.test(value);
}

function resolveModelLedPricingDecision({
  modelIntent, customerText, conversationHistory = [], services = [],
  serviceAliases = [], promotions = [], resultMedia = [], allowOfferEnquiries = false,
  complimentaryAssessmentExperienceEnabled = false, now = Date.now(), onContextRejected,
} = {}) {
  const rejectContext=reason=>{if(typeof onContextRejected==="function")onContextRejected(reason);return null;};
  const original = String(customerText || "").trim();
  if(isTreatmentOutcomeOnly(original))return null;
  if(unresolvedIntroAssessmentPriceReference({customerText:original,conversationHistory,services,serviceAliases,
    enabled:complimentaryAssessmentExperienceEnabled,now}))return rejectContext("assessment_reference_unresolved");
  // Recover a missing model treatment only from an independently named
  // customer selection for a current explicit monetary question. The usual
  // timestamp, staff, conflicting-treatment and package checks below still
  // apply; an invalid or contradictory model label is not replaced.
  let intent = modelIntent;
  const routineService=require("./complimentaryAssessmentExperience").verifiedRoutineAssessmentPriceService({customerText:original,conversationHistory,services,serviceAliases,enabled:complimentaryAssessmentExperienceEnabled,now});
  const directReference=directDeliveredPriceReference({
    customerText:original,conversationHistory,services,serviceAliases,resultMedia,complimentaryAssessmentExperienceEnabled,now,
  });
  // Recover missing commercial metadata only from an explicit customer
  // request and this independently verified delivered explanation. A bare
  // price question has no competing customer-named service in its own text;
  // the later customer-history, package and safety checks remain mandatory.
  if (directReference && intent?.structured===true && intent.outcome==="normal" &&
      intent.pricingStage!=="subsequent_session" && intent.promotionOption==null &&
      (intent.packageQuery!==true||isolatedVerifiedAmountQuestion(original))) {
    intent={...intent,priceQuery:true,treatment:directReference.treatment};
  }
  if(routineService&&intent?.structured===true&&intent.outcome==="normal"&&intent.priceQuery===true&&
    intent.packageQuery!==true&&intent.pricingStage!=="subsequent_session"&&intent.promotionOption==null&&
    (intent.treatment==null||intent.treatment==="1对1体态评估"))intent={...intent,treatment:routineService};
  if (intent?.structured === true && intent.outcome === "normal" &&
      intent.treatment == null && intent.pricingStage !== "subsequent_session" &&
      intent.promotionOption == null && hasCurrentPriceAmountRequest(original)) {
    const anchor = verifiedServiceAnchor({customerText:original,conversationHistory,
      services,serviceAliases});
    const established=!anchor&&isGenericEnglishAmountQuestion(original)
      ? resolveEstablishedTreatmentPrice({customerText:original,session:conversationHistory,services,serviceAliases,now}) : null;
    const candidates=serviceCandidates(services,serviceAliases);
    const recommendation=!anchor&&!established&&intent.priceQuery===true&&intent.packageQuery!==true
      ? services.filter(service=>engagedRecommendationAnchor({turns:conversationHistory,
        treatment:service.name,candidates,current:original,now})>=0) : [];
    const recoveredRecommendation=recommendation.length===1?recommendation[0]:null;
    // Recover missing metadata only from an explicit current customer-named
    // price enquiry. Contextual recovery without model intent still uses
    // directDeliveredPriceReference and its existing verified media proof.
    if ((intent.priceQuery === true && (anchor || established || recoveredRecommendation)) ||
        (intent.packageQuery !== true && anchor?.source === "current_customer"))
      intent = {...intent,priceQuery:true,treatment:anchor?.treatment||established?.name||recoveredRecommendation.name};
  }
  if (!intent || intent.structured !== true || intent.outcome !== "normal" ||
      intent.pricingStage === "subsequent_session" ||
      (intent.priceQuery !== true &&
        !(allowOfferEnquiries && intent.packageQuery === true)) ||
      !original || original.length > 600 || !Number.isFinite(now) ||
      !services.some(s => s?.name === intent.treatment)) return rejectContext("model_intent_or_treatment_unverified");
  const independent = resolveIndependentRefusalPriceRequest({
    customerText:original,services,serviceAliases,
  });
  if (independent && independent.treatment!==intent.treatment) return null;
  if (!independent && (hasCustomerRefusedPriceQuote(original) ||
      hasScopedServiceCorrection({customerText:original,services,serviceAliases}))) return null;
  const current=independent?.priceText || original;
  // Negative safety/permission gates remain independent of model output.
  // The existing refusal resolver permits a distinctly requested NEW service.
  if (isGreetingOrLanguageOnly(current) || hasClinicalMediaRisk(original) ||
      SPECIFIC_ADMIN_FEE.test(original) || REFUSAL.test(current) ||
      AD_NEGATED_TOPIC.test(current) || AD_BROAD_TOPIC.test(current) ||
      /\b(?:stop|unsubscribe)\b|退订|退訂/iu.test(original) ||
      isPurePriceObjection(current) || hasFuturePromotionPermissionWithoutPrice(current) ||
      isContextualAdServiceEnquiry(current) ||
      /^(?:谢谢(?:你|您)?|多谢|thanks?|thank you|terima kasih|tq|ok(?:ay)?|好的|好啊|明白了|了解了)[\s。.!！😊🙏]*$/iu.test(current) ||
      /^(?:一次(?:就)?(?:有)?效(?:果)?(?:吗|嗎|么|呢)?|(?:how effective|does it work|will it work|berkesan(?: ke| tak)?)\b)[\s?？。.!！]*$/iu.test(current) ||
      (UNRELATED.test(current) && !hasExplicitPriceRequest(current)) ||
      (NON_MONETARY_ONLY.test(current) && !DEFINITE_MONEY.test(current)) ||
      isComplimentaryAssessmentFeeQuestion(current,
        complimentaryAssessmentExperienceEnabled, conversationHistory)) return null;

  const turns = Array.isArray(conversationHistory) ? conversationHistory : [];
  const last = turns.at(-1);
  if (last?.role !== "user" || typeof last.content !== "string" ||
      last.content.trim() !== original ||
      !isRecentPricingThread(turns, turns.length - 1, now)) return null;
  if (staleCommercialIntent({customerText:original,conversationHistory:turns,services,
    serviceAliases,allowOfferEnquiries,modelIntent:intent,now})) return null;
  const candidates = serviceCandidates(services, serviceAliases);
  const clarified = resolveClarifiedPriceService({customerText:original,conversationHistory:turns,services,serviceAliases,now});
  if (clarified && clarified !== intent.treatment) return null;
  const direct = safeServiceFromCustomer(current, services, serviceAliases);
  const names = [...new Set(findServicesInText(current, candidates))];
  const bareKey=value=>String(value||"").normalize("NFKC").replace(/[\s?？.!！。]+/gu,"").toLowerCase();
  // A bare service name is interest, not a price request, unless a preceding
  // verified pricing clarification actually asked the customer to select it.
  const namedCandidate=direct && candidates.find(c=>c.name===direct.name);
  if (namedCandidate) {
    const bare=namedCandidate.terms.some(t=>bareKey(t.value)===bareKey(current));
    const introduction=isPlainNamedTreatmentInterest(current,namedCandidate);
    if (bare || introduction) {
      const clarified=resolveClarifiedPriceService({customerText:current,conversationHistory:turns,services,serviceAliases});
      // A plain interest statement can inherit only an unanswered price
      // clarification, not a price menu that already answered the question.
      if (!clarified || (introduction && hasTreatmentPriceContent(pricingMessageText(turns.at(-2))))) return null;
    }
  }
  if (names.length > 1 || (names.length && direct?.name !== intent.treatment) ||
      (direct && direct.name !== intent.treatment) ||
      (RESET.test(current) && !direct)) return null;
  let anchorIndex=turns.length-1;
  let usedDirectReference=directReference?.treatment===intent.treatment &&
    intent.priceQuery===true && intent.promotionOption==null;
  if (!direct) {
    // Search the bounded recent conversation for the latest genuine
    // customer-named service, allowing ordinary intermediate questions.
    // An intervening contradictory selection or an unknown topic reset
    // invalidates the older anchor. Never infer treatment solely from an ad,
    // CRM label, isolated assistant recommendation or model guess.
    anchorIndex=-1;
    const recommendationAnchor=intent.priceQuery===true&&hasCurrentPriceAmountRequest(current)
      ?engagedRecommendationAnchor({turns,treatment:intent.treatment,candidates,current,now}):-1;
    for (let i=turns.length-2;i>=0;i--) {
      const turn=turns[i], at=turn?.pricingCreatedAtMs;
      if (!Number.isFinite(at) || at>now+60_000) return null;
      if (at<now-24*3600000) break;
      if (turn.role!=="user") continue;
      if (typeof turn.content!=="string") return null;
      const rawPrior=pricingMessageText(turn).trim();
      const permission=stripFutureFollowUpPermission(rawPrior);
      const prior=permission.hasFuturePermission && safeServiceFromCustomer(permission.text,services,serviceAliases)?.name===intent.treatment
        ? permission.text : rawPrior;
      if (!prior || RESET.test(prior) || REFUSAL.test(prior) ||
          AD_NEGATED_TOPIC.test(prior) || AD_BROAD_TOPIC.test(prior) ||
          hasClinicalMediaRisk(prior)) {
        // A verified newer recommendation after a nonclinical topic reset
        // establishes a new thread. Never cross a safety concern or refusal.
        if(recommendationAnchor>i && prior && !REFUSAL.test(prior)&&!hasClinicalMediaRisk(prior))break;
        return null;
      }
      const mentioned=[...new Set(findServicesInText(prior,candidates))];
      if (!mentioned.length) continue;
      if (mentioned.length!==1 || mentioned[0]!==intent.treatment ||
          safeServiceFromCustomer(prior,services,serviceAliases)?.name!==intent.treatment) return null;
      anchorIndex=i;
      break;
    }
    const recommendationOnly=anchorIndex<0;
    if (recommendationOnly) {
      anchorIndex=recommendationAnchor>=0?recommendationAnchor:engagedRecommendationAnchor({turns,treatment:intent.treatment,candidates,current,now});
      if (anchorIndex<0 && directReference?.treatment===intent.treatment) {
        anchorIndex=directReference.index;
        usedDirectReference=true;
      }
    }
    if (anchorIndex<0 || !isRecentPricingThread(turns,anchorIndex,now)) return rejectContext("customer_treatment_anchor_unverified");
    const responses=turns.slice(anchorIndex+1,-1).filter(t=>t.role==="assistant");
    // Assistant explanations and generic safety disclaimers are not customer
    // symptoms. An older bot introduction may name several applications;
    // use the most recent explicitly named service context, while retaining
    // independent customer, staff, and current clinical/safety vetoes.
    // A delivered automated invitation for the configured complimentary
    // introductory assessment is not a new paid treatment. Ignore it only
    // when it names no other service, has no price claim, and follows a
    // real customer-selected service. Other automated offers remain visible.
    const isIntroFollowUp=t=>{
      if (!complimentaryAssessmentExperienceEnabled ||
          t.pricingDeliveredAssessmentFollowUp!==true || isVerifiedStaffTurn(t)) return false;
      const copy=pricingMessageText(t);
      const mentioned=[...new Set(findServicesInText(copy,candidates))];
      return mentioned.length===1 && mentioned[0]==="1对1体态评估" &&
        /(?:安排|先|邀请|邀請|预约|預約|体验|體驗|\b(?:arrange|book|try|assessment|penilaian|tempah)\b)/iu.test(copy) &&
        !hasTreatmentPriceContent(copy);
    };
    const latestNamedResponse=responses.findLast(t=>
      !isIntroFollowUp(t) && !isVerifiedRoutineAssessmentStep(t,candidates) &&
      findServicesInText(pricingMessageText(t),candidates).length>0);
    if (!recommendationOnly && ((!latestNamedResponse && routineService!==intent.treatment) ||
        (latestNamedResponse && (!findServicesInText(pricingMessageText(latestNamedResponse),candidates)
          .includes(intent.treatment) ||
        (assistantIntroducesCompetingPaidService(latestNamedResponse,intent.treatment,candidates)&&
          !(routineService===intent.treatment&&latestNamedResponse===turns.at(-2))))))) return rejectContext("delivered_treatment_context_conflict");
  }
  // Known readable staff assistance is conversation evidence, not a
  // takeover. Unknown/deleted echoes and unverified/conflicting staff prices
  // cannot supply a new price authorization. Live ownership is checked by
  // the existing send boundary; clinical context remains a hard veto.
  for (let i=turns.length-2;i>=0;i--) {
    const t=turns[i], at=t?.pricingCreatedAtMs;
    if (!Number.isFinite(at) || at>now+60_000) return null;
    if (at<now-24*3600000) break;
    const content=pricingMessageText(t);
    if (hasClinicalMediaRisk(content) &&
        (t.role==="user" || (i>=anchorIndex && isVerifiedStaffTurn(t)))) return null;
    if (isVerifiedStaffTurn(t) && i>=anchorIndex &&
        (!(t.pricingDeliveredStaffImage===true || t.pricingVerifiedStaffText===true) ||
         t.pricingBusinessAppPlaceholder===true || /\[unsupported|message deleted/iu.test(content) ||
         /\b(?:RM|MYR)\s*\d|[价價][钱錢格位]|\b(?:price|cost|harga)\b/iu.test(content) ||
         assistantIntroducesCompetingPaidService(t,intent.treatment,candidates))) return rejectContext("staff_context_conflict");
  }

  // Verify all configured options first, then honor Gemini's single package
  // only when supported by a customer mention or a verified preceding menu.
  const active=getActivePromotions(promotions,new Date(now))
    .filter(p=>p.linkedService===intent.treatment && p.sendOnPriceQuery===true);
  if (active.length!==1) return rejectContext("active_promotion_not_unique");
  const options=promotionPackages(active[0]);
  const all=verifiedPricesForService(intent.treatment,promotions,"",[],
    {allowTextOnlyOffers:true,now});
  if (!all?.length || all.length!==options.length) return null;
  const mentioned=findMentionedPromotionPackages(options,current);
  let prices=all;
  if (intent.promotionOption != null) {
    const selected=all.find(p=>p.name===intent.promotionOption);
    if (!selected || mentioned.length>1 ||
        (mentioned.length===1 && mentioned[0].name!==selected.name)) return null;
    // For an indirect reference, only accept a choice grounded in the same
    // customer's explicit package selection or the latest bot menu showing
    // verified current amounts. A bounded run of delivered, exact matching
    // package artwork can follow the menu without erasing its context.
    let menuIndex=turns.length-2;
    const matchingImages=new Set(options.map(p=>p.imageUrl).filter(Boolean));
    let skipped=0;
    while(menuIndex>anchorIndex && skipped<options.length){
      const t=turns[menuIndex];
      if(t?.role!=="assistant" || isVerifiedStaffTurn(t) ||
         t.pricingDeliveredBotMessage!==true ||
         !matchingImages.has(t.verifiedOutboundImageUrl)) break;
      menuIndex--;skipped++;
    }
    const previous=turns[menuIndex];
    const previousText=pricingMessageText(previous);
    const priorCustomer=turns.slice(anchorIndex,-1).findLast(t=>t.role==="user");
    const priorChoice=findMentionedPromotionPackages(options,pricingMessageText(priorCustomer));
    const listed=findMentionedPromotionPackages(options,previousText);
    const menuSupports=previous?.role==="assistant" && !isVerifiedStaffTurn(previous) &&
      (!skipped || (previous.pricingDeliveredBotMessage===true &&
        !previous.verifiedOutboundImageUrl)) &&
      !assistantIntroducesCompetingPaidService(previous,intent.treatment,candidates) &&
      findServicesInText(previousText,candidates).includes(intent.treatment) &&
      listed.length>1 && all.every(p=>{
        // Non-monetary voucher explanations may repeat the package label.
        // Only price-bearing rows supply amounts, and conflicting amounts
        // on any additional labelled monetary row still invalidate the menu.
        const lines=previousText.split(/\n+/u).filter(line=>
          /\b(?:RM|MYR)\s*[0-9]/iu.test(line) &&
          findMentionedPromotionPackages(options,line).some(o=>o.name===p.name));
        return lines.length===1 && lines.every(line=>{
          const named=findMentionedPromotionPackages(options,line);
          const amounts=[...line.matchAll(/\b(?:RM|MYR)\s*([1-9]\d{0,5})(?!\d)/giu)];
          return named.length===1 && amounts.length===1 &&
            "RM"+amounts[0][1]===p.price;
        });
      });
    if (!mentioned.length && !(priorChoice.length===1 && priorChoice[0].name===selected.name) &&
        !menuSupports && options.length!==1) return null;
    // Price-relative references must agree with the actual uniquely cheapest
    // or highest-priced option. Other semantic references rely on a grounded
    // menu and the model; do not treat ambiguous price ties as a selection.
    if (!mentioned.length && options.length>1) {
      const {cheaper,dearer}=relativePackageReference(current);
      if (cheaper || dearer) {
        if (!menuSupports || (cheaper && dearer)) return null;
        const amount=p=>Number(p.price.slice(2));
        const target=(cheaper?Math.min:Math.max)(...all.map(amount));
        const matching=all.filter(p=>amount(p)===target);
        if (matching.length!==1 || matching[0].name!==selected.name) return null;
      }
    }
    prices=[selected];
  } else if (mentioned.length===0 && options.length>1 &&
      Object.values(relativePackageReference(current)).some(Boolean)) {
    // A missing model selection is not authorization to quote every package.
    return null;
  } else if (mentioned.length===1) {
    // A specific customer choice cannot be silently widened to all packages.
    return null;
  } else if (mentioned.length>1) {
    // Explicit comparisons retain the existing text-only graphic policy.
    prices=all.filter(p=>mentioned.some(o=>o.name===p.name));
  }
  return Object.freeze({
    type:intent.priceQuery===true ? "price" : "package_options",
    treatment:intent.treatment,source:independent?"current_customer":"model_led_customer_context",
    clarifiedPriceService:intent.treatment,prices,servicePrice:null,
    ...(usedDirectReference?{directDeliveredPriceReference:true}:{}),
    ...(independent?{scopedPriceText:independent.priceText,scopedRefusedTreatment:independent.refusedTreatment}:{}),
  });
}

// A recent, conflicting staff quote is a commercial veto, not a reason
// to fall back to an older keyword-based decision. Only inspect staff
// prices relevant to the currently established treatment.
function hasConflictingStaffPrice({treatment,conversationHistory=[],services=[],
  serviceAliases=[],promotions=[],now=Date.now()}={}){
  if (!treatment || !Array.isArray(conversationHistory)) return false;
  const candidates=serviceCandidates(services,serviceAliases);
  const verified=verifiedPricesForService(treatment,promotions,"",[],{allowTextOnlyOffers:true,now});
  for(let i=conversationHistory.length-2;i>=0;i--){
    const turn=conversationHistory[i],at=turn?.pricingCreatedAtMs;
    if(!Number.isFinite(at)||at<now-24*3600000||at>now+60_000) break;
    const content=pricingMessageText(turn);
    const names=findServicesInText(content,candidates);
    if(turn.role==="user" && names.length && !names.includes(treatment)) break;
    if(!isVerifiedStaffTurn(turn) || (names.length && !names.includes(treatment))) continue;
    if (!/\b(?:RM|MYR)\s*\d/iu.test(content.normalize("NFKC"))) continue;
    const active=getActivePromotions(promotions,new Date(now))
      .filter(p=>p.linkedService===treatment && p.sendOnPriceQuery===true);
    const shared=require("./verifiedPriceReply").verifiedSharedFacialOffer(promotions,now);
    if(shared?.services.includes(treatment)&&require("./neutroComboOfferReply").matchesDeliveredSharedCampaignImage(turn,promotions,now))continue;
    if(treatment==="脉冲波调理" && names.includes(treatment)){
      const {matchingTrialImage,pulseTrial}=require("./neutroPriceContinuity");
      if(matchingTrialImage(turn,pulseTrial(promotions,now)))continue;
    }
    if (!verified?.length || active.length!==1 || names.length>1) return true;
    const options=promotionPackages(active[0]);
    const matches=(copy,option)=>{
      const price=verified.find(p=>p.name===option.name);
      return Boolean(price && staffQuoteMatchesConfiguredPrice(copy,option.pricing,price));
    };
    if (options.length===1) {
      if (!matches(content,options[0])) return true;
      continue;
    }
    // Associate labelled package blocks, including continuation lines with
    // original prices and voucher terms, before checking payable amounts.
    const groups=[];
    let group=null;
    for (const line of content.split(/\n+/u)) {
      const named=findMentionedPromotionPackages(options,line);
      if(named.length>1) return true;
      if(named.length===1) {
        if(group?.option.name!==named[0].name){
          group={option:named[0],lines:[]};groups.push(group);
        }
      }
      if(group)group.lines.push(line);
      else if(/\b(?:RM|MYR)\s*\d/iu.test(line))return true;
    }
    if(!groups.length || groups.some(g=>!matches(g.lines.join("\n"),g.option)))return true;
  }
  return false;
}

// A failed semantic package selection must not widen into an unrelated
// legacy menu. Preserve independently established special cases and direct
// customer package selections that exactly match a verified legacy quote.
function shouldBlockRejectedModelPricing({mode,modelIntent,semanticCandidate,
  semanticApproval,legacyApproval,hasSpecialDecision=false,customerText,
  promotions=[],now=Date.now()}={}){
  // Returning-treatment recovery proves the treatment, not permission to
  // widen a verified or requested package. Other protected paths stay intact.
  const returning=legacyApproval?.decision?.source==="customer_returning_treatment_price";
  const requestedPackageScope=modelIntent?.promotionOption!=null ||
    Object.values(relativePackageReference(String(customerText||""))).some(Boolean);
  if(mode!=="enabled" || (hasSpecialDecision && !(returning && requestedPackageScope)) || semanticApproval?.decision ||
    !modelIntent?.structured || modelIntent.outcome!=="normal" ||
    !(modelIntent.priceQuery===true || modelIntent.packageQuery===true))return false;
  const legacy=legacyApproval?.decision;
  if(semanticCandidate)return true; // final commercial rejection
  if(modelIntent.promotionOption!=null){
    const active=getActivePromotions(promotions,new Date(now))
      .filter(p=>p.linkedService===modelIntent.treatment && p.sendOnPriceQuery===true);
    const named=active.length===1
      ? findMentionedPromotionPackages(promotionPackages(active[0]),customerText):[];
    return !(named.length===1 && named[0].name===modelIntent.promotionOption &&
      legacy?.treatment===modelIntent.treatment && legacy.prices?.length===1 &&
      legacy.prices[0].name===named[0].name);
  }
  if (Object.values(relativePackageReference(String(customerText||""))).some(Boolean)) {
    const active=getActivePromotions(promotions,new Date(now))
      .filter(p=>p.linkedService===modelIntent.treatment && p.sendOnPriceQuery===true);
    if(active.length===1 && promotionPackages(active[0]).length>1) return true;
  }
  // An independently revalidated ad title can correct a model-only generic
  // headline label, but never override a specific package or competing service.
  if (legacy?.source==="meta_ad" && legacy.verifiedAdEchoServices?.includes(modelIntent.treatment)) return false;
  return Boolean(legacy && modelIntent.treatment && legacy.treatment!==modelIntent.treatment);
}

// Enabled prioritizes a validated Gemini decision. Final legacy rejection
// and distinct special-case authorities remain protected. A broader verified
// returning-treatment quote can yield only to an exact approved subset.
function shouldApplyModelLedPricing({mode,legacyCandidate,
  legacyApproval,semanticApproval,hasSpecialDecision=false}={}){
  const legacy=legacyApproval?.decision, semantic=semanticApproval?.decision;
  if(mode!=="enabled" || !semantic || (legacyCandidate && !legacy)) return false;
  if(!hasSpecialDecision) return true;
  // Only this broad returning-customer fallback may yield to a narrower
  // independently approved package scope. Do not change treatment, amounts,
  // or override other protected special decisions or a final rejection.
  return legacy?.source==="customer_returning_treatment_price" &&
    legacy.type==="price" && semantic.type==="price" &&
    legacy.treatment===semantic.treatment &&
    Array.isArray(legacy.prices) && Array.isArray(semantic.prices) &&
    semantic.prices.length>0 && semantic.prices.length<legacy.prices.length &&
    semantic.prices.every(p=>legacy.prices.some(old=>old.name===p.name && old.price===p.price));
}

// Use the same customer-authored evidence at the outbound text boundary as
// at the optional promotion decision. Never ask for pricing clarification just
// because a model wrongly returned priceQuery=true on a service question.
function hasCustomerRequestedPriceReply({
  customerText, pricingDecision = null, allowOfferEnquiries = false,
} = {}) {
  const current = String(customerText || "").trim();
  if(hasDeclinedCommercialEnquiry(current)&&!hasExplicitPriceRequest(current))return false;
  // Bare Malay quantity words are not a general commercial signal. Only
  // an independently approved treatment-scoped decision can authorize them.
  if(ambiguousMalayAmountQuestion(current))return Boolean(pricingDecision?.clarifiedPriceService && pricingDecision?.prices?.length);
  return Boolean(current) &&
    !hasFuturePromotionPermissionWithoutPrice(current) &&
    !isPurePriceObjection(current) &&
    ((allowOfferEnquiries===true && !hasDeclinedCommercialEnquiry(current) && (isGenericCurrentCommercialQuestion(current)||isBroadCommercialQuestion(current)||hasExplicitPackageOptionsRequest(current))) ||
      require("./customerEnquiryEvidence").isUnscopedPriceDetailsQuestion(current) ||
      hasCurrentPriceAmountRequest(current) || isDeliveredResultAmountQuestion(current) ||
      (isContinuedTreatmentPriceQuestion(current) && hasExplicitPriceRequest(current)) ||
      Boolean(pricingDecision?.clarifiedPriceService) ||
      ["customer_current_offer","customer_returning_current_offer","customer_current_offer_clarification"].includes(pricingDecision?.source) ||
      pricingDecision?.type === "package_options");
}

// Price/media authorization is separate from the conversational wording.
// Preserve a safe ordinary answer when independent current-turn evidence
// shows a noncommercial question; uncertain or contextual package requests
// still get a clarification. Never use this to approve any price or image.
function shouldRewriteRejectedPricingReply({reply,customerText,services=[],serviceAliases=[]}={}){
  if (!String(reply||"").trim() || hasCommercialReplyContent(reply) ||
      hasTreatmentPriceContent(reply)) return true;
  const current=String(customerText||"").trim();
  if (!current) return true;
  if (hasCurrentPriceAmountRequest(current) || isStandalonePriceQuestion(current) ||
      hasExplicitPackageOptionsRequest(current) ||
      isCurrentOfferEnquiry(current) ||
      Object.values(relativePackageReference(current)).some(Boolean)) return true;
  if (isPurePriceObjection(current) || isTreatmentOutcomeOnly(current)) return false;
  if (hasExplicitPriceRequest(current)) return true;
  const candidate=serviceCandidates(services,serviceAliases).find(c=>
    c.name===safeServiceFromCustomer(current,services,serviceAliases)?.name);
  return !(NON_MONETARY_ONLY.test(current) || UNRELATED.test(current) ||
    isPlainNamedTreatmentInterest(current,candidate));
}

// Compatibility alias for existing imports in downstream tests.
module.exports = { isTreatmentOutcomeOnly, isDeliveredResultAmountQuestion, resolveDeliveredResultPrice, resolveEngagedSingleServiceContext, resolveEngagedSingleServicePrice, isolatedVerifiedAmountQuestion, shouldRewriteRejectedPricingReply, staleCommercialIntent, shouldBlockRejectedModelPricing, hasConflictingStaffPrice, shouldApplyModelLedPricing, resolveModelLedPricingDecision, resolveAiPricingDecision, verifiedServiceAnchor, verifiedMetaAdPriceAnchor, isPurePriceObjection, hasCurrentPriceAmountRequest, hasCustomerRequestedPriceReply };
