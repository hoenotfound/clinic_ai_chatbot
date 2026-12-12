"use strict";

const { hasClinicalMediaRisk, isUrinaryLeakageConcern, hasOtherUrinaryClinicalRisk } = require("./aiReviewPolicy");
const { hasExplicitPriceRequest } = require("./customerEnquiryEvidence");
const { safeServiceFromCustomer } = require("./initialOfferReplyGuard");
const { resolveVerifiedPriceFollowUpService } = require("./priceFollowUpContext");
const { verifiedPricesForService } = require("./verifiedPriceReply");

// Conservative, text-only continuity for Neutro's clinical-review workflow.
// These replies clarify the patient's intent; none diagnose a symptom,
// establish suitability, quote an unverified price, or approve marketing.
const AFFIRMATIVE = /^(?:是的|对|對|对的|對的|嗯|嗯对|嗯對|是啊|对啊|對啊|yes|yep|yeah|ya|betul)[\s.,!?？。！～~😊🙂👍]*$/iu;
const PRICE_FIRST = /^(?:(?:我)?想(?:先)?(?:了解|知道|问问|問問|看)(?:一下)?(?:价格|價錢|价钱|收費|收费)(?:先)?|(?:请问|請問)?(?:价格|價錢|价钱|收费|收費)(?:先)?|(?:can i (?:know|ask) (?:the )?price(?: first)?|price first|how much first|berapa harga(?: dulu)?))[\s.,!?？。！～~]*$/iu;
// A normal full-treatment price question can be uncertain about WHICH
// configured treatment the customer wants. Recover an ordinary clarification
// instead of leaving an information review pending. This never chooses pelvis
// from an ad label, symptoms, or an assistant's guessed service.
const NATURAL_SHORT_PRICE = /^(?:(?:请问|請問|想问|想問|那|那么)\s*)?(?:价钱|價錢|价格|價格|多少钱|多少錢|收费|收費|费用|費用)(?:呢|吗|嗎|呀)?[\s?？。!！]*$/iu;
const GENERIC_SESSION_PRICE = /^(?:(?:通常|一般|大概|请问|請問|想问|想問)\s*)?(?:做\s*)?(?:一|1|每)\s*(?:个|個|次|回)?\s*(?:疗程|療程|调理|調理|护理|護理)\s*(?:大概|通常|一般|是|要|收费|收費|费用|費用)?\s*(?:多少钱|多少錢|几多钱|幾多錢|价格|價格|价钱|價錢|费用|費用)(?:呢|吗|嗎)?[\s?？.!！。]*$|^(?:(?:usually|normally|generally)\s+)?(?:how\s+much\s+(?:is|for|does)\s+)?(?:a|one|each)\s+(?:session|treatment)\s+(?:cost|price|fee|(?:costs?\s+)?how\s+much)[\s?!.]*$|^(?:berapa\s+(?:harga|kos)\s+(?:untuk\s+)?(?:satu|setiap)\s+(?:sesi|rawatan))[?!. ]*$/iu;
const OFFICE_QUESTION = /(?:久坐|坐办公室|坐辦公室|长时间.{0,8}坐|長時間.{0,8}坐|sit(?:ting)? (?:at (?:the )?office|for long)|duduk lama)/iu;
const SMALL_BELLY = /(?:久坐|小腹|office|sitting|duduk lama)/iu;

function lastAssistant(history) {
  if (!Array.isArray(history)) return "";
  for (let index = history.length - 1; index >= 0; index -= 1) {
    if (history[index]?.role === "assistant") return String(history[index].content || "");
  }
  return "";
}

function verifiedReviewPriceQuote({
  message, conversationHistory, language, services, serviceAliases, promotions,
} = {}) {
  if (!(PRICE_FIRST.test(String(message || "")) ||
        NATURAL_SHORT_PRICE.test(String(message || "")) ||
        GENERIC_SESSION_PRICE.test(String(message || ""))) ||
      !hasExplicitPriceRequest(message) || hasClinicalMediaRisk(message)) return null;
  const turns = Array.isArray(conversationHistory) ? conversationHistory : [];
  const activeServices = Array.isArray(services) ? services : [];
  const activePromotions = Array.isArray(promotions) ? promotions : [];
  // First try the same verified customer-led pricing context used by the
  // ordinary sales path. Do not borrow treatment names from ads or AI guesses.
  let selected = resolveVerifiedPriceFollowUpService({
    customerText: message, conversationHistory: turns, services: activeServices,
    serviceAliases, promotions: activePromotions, allowContinuedPriceContext: true,
  });
  if (!selected) {
    const earlier = turns.at(-1)?.role === "user" &&
      String(turns.at(-1).content || "").trim() === String(message).trim()
      ? turns.slice(0, -1) : turns;
    const lastCustomerIndex = earlier.findLastIndex(x => x?.role === "user");
    const lastCustomer = earlier[lastCustomerIndex];
    const choice = String(lastCustomer?.content || "").trim();
    // The exact previous customer selection is sufficient only when no
    // different topic/staff turn intervened. "3D or 9D?" is not a selection.
    if (!choice || hasClinicalMediaRisk(choice) ||
        !/(?:想了解|想知道|有兴趣|有興趣|感兴趣|感興趣|想问|想問|interested|berminat|nak\s+tahu)/iu.test(choice)) {
      return null;
    }
    if (earlier.slice(lastCustomerIndex + 1).some(x =>
      x?.role === "assistant" &&
      (x.pricingStaffAuthored === true || x.sent_by_username ||
        /^\[Verified STAFF message\]/u.test(String(x.content || ""))))) return null;
    selected = safeServiceFromCustomer(choice, activeServices, serviceAliases);
  }
  if (!selected?.name || !activeServices.some(s => s?.name === selected.name)) return null;
  const prices = verifiedPricesForService(
    selected.name, activePromotions, message, turns, { allowTextOnlyOffers: true }
  );
  if (!Array.isArray(prices) || !prices.length ||
      prices.some(p => !/^RM[1-9]\d{1,4}$/u.test(String(p.price || "")))) return null;
  const locale = String(language || "").toLowerCase();
  const labels = prices.map(p => [p.name === "Main offer" ? "" : p.name, p.price]
    .filter(Boolean).join(": ")).join(locale.startsWith("zh") ? "；" : "; ");
  const voucherPackages = prices.filter(p => p.afterVoucher)
    .map(p => p.name === "Main offer" ? selected.name : p.name);
  const voucherNames = voucherPackages.join(locale.startsWith("zh") ? "、" : ", ");
  const voucher = voucherPackages.length
    ? (locale.startsWith("ms")
      ? ` Harga ${voucherNames} adalah selepas baucar 😊`
      : locale.startsWith("en")
        ? ` The listed price for ${voucherNames} is after applying the voucher 😊`
        : ` ${voucherNames} 的上述价格为使用优惠券后的价格 😊`) : "";
  return {
    treatment: selected.name,
    reply: locale.startsWith("ms")
      ? "Boleh 😊 Harga promosi semasa untuk " + selected.name + ": " + labels + "." + voucher
      : locale.startsWith("en")
        ? "Of course 😊 The current verified offer for " + selected.name + ": " + labels + "." + voucher
        : "可以的～😊 " + selected.name + " 目前的优惠价：" + labels + "。" + voucher,
  };
}

function planNeutroReviewContinuation({
  customerText, conversationHistory, language, services, serviceAliases, promotions,
} = {}) {
  const message = String(customerText || "").trim();
  if (message.length > 100) return null;
  const locale = String(language || "").toLowerCase();
  const malay = locale.startsWith("ms");
  const english = locale.startsWith("en");
  const recentCustomers = (Array.isArray(conversationHistory) ? conversationHistory : [])
    .filter(item => item?.role === "user").slice(-7)
    .map(item => String(item.content || ""));
  if (AFFIRMATIVE.test(message)) {
    const previousQuestion = lastAssistant(conversationHistory);
    if (!OFFICE_QUESTION.test(previousQuestion) ||
        !/[吗嗎?？]/u.test(previousQuestion) ||
        !recentCustomers.some(value => SMALL_BELLY.test(value))) return null;
    const priorLeakage = recentCustomers.some(value => isUrinaryLeakageConcern(value));
    const leakageNote = malay
      ? " Untuk masalah kebocoran air kencing yang disebut tadi, sebaiknya dapatkan pemeriksaan doktor."
      : english
        ? " Your earlier urine leakage concern needs a doctor's assessment, as its cause cannot be confirmed in chat."
        : " 你之前提到的漏尿问题则建议让医生评估原因，不能单凭聊天判断。";
    return {
      kind: "lifestyle_confirmation",
      reply: malay
        ? "Faham 😊 Kita boleh bincangkan tabiat duduk dan postur terlebih dahulu." +
          (priorLeakage ? leakageNote : "") +
          " Nak tahu tentang penilaian postur atau harga rawatan dahulu?"
        : english
          ? "Got it 😊 We can first discuss your posture and sitting habits." +
            (priorLeakage ? leakageNote : "") +
            " Would you prefer to know about the posture assessment or treatment prices first?"
          : "明白哦～长期久坐的话，可以先了解一下你的体态情况😊" +
            (priorLeakage ? leakageNote : "") +
            " 你想先了解体态评估，还是项目收费呢？",
    };
  }
  if ((PRICE_FIRST.test(message) || NATURAL_SHORT_PRICE.test(message) ||
       GENERIC_SESSION_PRICE.test(message)) &&
      hasExplicitPriceRequest(message) && !hasClinicalMediaRisk(message)) {
    const verified = verifiedReviewPriceQuote({
      message, conversationHistory, language, services, serviceAliases, promotions,
    });
    if (verified) return { kind: "verified_price", reply: verified.reply,
      treatment: verified.treatment };
    // The patient's latest stated concern, not an older ad or an unrelated
    // service in the history, determines which clarification choices to show.
    const latestConcern = recentCustomers.slice(-4).reverse()
      .find(value => /(?:身体|身體|骨盆|盆骨|小腹|3\s*d|9\s*d|小颜|小顏|逆龄|逆齡|脉冲|脈衝|pelvic|facial|pulse wave)/iu.test(value)) || "";
    const body = /(?:身体|身體|骨盆|盆骨|小腹|pelvic)/iu.test(latestConcern) &&
      !/(?:3\s*d|9\s*d|小颜|小顏|逆龄|逆齡|facial)/iu.test(latestConcern);
    const choices = body
      ? (malay
        ? "Awak nak tahu harga rawatan manual badan/pelvis atau Pulse Wave dahulu?"
        : english
          ? "Would you like the price for manual body/pelvic care or Pulse Wave first?"
          : "你想先了解身体徒手／骨盆调理，还是脉冲波的收费呢？")
      : (malay
        ? "Rawatan yang mana awak nak tahu harganya dahulu?"
        : english
          ? "Which treatment would you like the price for first?"
          : "你想先了解哪一项护理的收费呢？");
    return {
      kind: "unscoped_price_clarification",
      reply: (malay ? "Boleh 😊 " : english ? "Of course 😊 " : "可以的～😊 ") + choices,
    };
  }
  return null;
}

// Permit an ordinary, model-authored, non-promotional discussion only when
// independent evidence does not require clinical review. This gate never
// generates or replaces the customer's reply.
function canDiscussUrinaryCare({customerText, reply, language} = {}) {
  const question=String(customerText||"");
  const draft=String(reply||"").trim();
  if(!isUrinaryLeakageConcern(question)||hasOtherUrinaryClinicalRisk(question)||
    !draft||draft.length>700||
    require("./replyLanguageGuard").clearReplyLanguageMismatch(draft,language))return false;
  // Personal diagnosis, clearance or a package to treat incontinence needs review.
  if(/(?:为什么|為什麼|什么原因|甚麼原因|怎么治|怎麼治|如何治疗|如何治療|是不是|是否患|适合我|適合我|我.{0,12}(?:能不能|可不可以|能做|可以做|适合做|適合做)|配套|套餐|\b(?:what causes|why am i|diagnos\w*|can i (?:do|have|receive)|am i suitable|which package|treat my|cure my|kenapa|punca saya|saya sesuai|boleh saya buat|pakej)\b)/iu.test(question))return false;
  // No efficacy, causal/structural claims, personal clearance, prices or
  // booking. Allow conditional supportive care and medical evaluation.
  if(/(?:改善|缓解|緩解|治愈|治癒|治好|治疗漏尿|治療漏尿|有效|保证|保證|根治|修复盆底|修復盆底|强化盆底|強化盆底|骨盆(?:前倾|前傾|错位|錯位|歪斜)|导致|導致|因为|因為|无需|無需|不用|不必|没问题|沒問題|适合你做|適合你做|可以做疗程|可以做療程|预约|預約|优惠|優惠|配套|套餐|价格|價錢|收费|收費|\b(?:cur(?:e|es|ed|ing)|treat(?:s|ed|ing)?|improv\w*|reliev\w*|reduc\w*|prevent\w*|strengthen\w*|fix\w*|guarantee\w*|effective|caused by|due to|misalign\w*|no need|not necessary|safe|suitable for you|book\w*|appointment|price|promo\w*|package|rm\s*\d+|sembuh|merawat|mengurangkan|memulihkan|berkesan|dijamin|disebabkan|tidak perlu|selamat|tempahan|temujanji|harga|promosi|pakej)\b)/iu.test(draft))return false;
  return /(?:医生|醫生).{0,24}(?:评估|評估|检查|檢查|诊查|診查)|(?:就医|就醫)|\b(?:doctor|physician|doktor)\b.{0,85}\b(?:assess\w*|evaluat\w*|check\w*|examin\w*|menilai|periksa|pemeriksaan)\b|\b(?:see|consult|visit|jumpa|berjumpa|rujuk)\b.{0,45}\b(?:doctor|physician|doktor)\b|\b(?:assessment|evaluation|examination|pemeriksaan)\b.{0,45}\b(?:doctor|physician|doktor)\b/iu.test(draft);
}

module.exports = { planNeutroReviewContinuation, canDiscussUrinaryCare };
