"use strict";

const { getActivePromotions, promotionPackages, findAmbiguousPromotionPackageTerm, findMentionedPromotionPackages } = require("./activePromotion");
const { hasExplicitPriceRequest, isStandalonePriceQuestion, hasExplicitPackageOptionsRequest, hasCustomerServiceEnquiry, stripFutureFollowUpPermission, hasFuturePromotionPermissionWithoutPrice } = require("./customerEnquiryEvidence");
const { isContextualPriceReference, resolveContinuedTreatmentPriceService, resolveRecentFirstTreatmentPriceService } = require("./priceFollowUpContext");
const { hasTreatmentPriceContent, hasCommercialReplyContent, stripContactCourtesy, safeServiceFromCustomer } = require("./initialOfferReplyGuard");
const { hasClinicalMediaRisk } = require("./aiReviewPolicy");
const { relatedPricingConflict, unpricedRelatedPrimary } = require("./relatedServicePolicy");
const clinicConfig = require("../config/clinicConfig");
const {normalizeMoneyText,scanMyrAmounts,monetaryClaims,configuredPackageMoney,verifyPackageMoney}=require("./myrAmountClaims");
const {serviceCandidates,findServicesInText}=require("./conversationPromptContext");
const { isComplimentaryAssessmentFeeQuestion, complimentaryAssessmentFeeReply, verifiedRoutineAssessmentPriceService, complimentaryAssessmentPriceNote } = require("./complimentaryAssessmentExperience");

// A voucher, discount, original price or bare amount is never a sale price.
// "After voucher" has priority over a separate pre-voucher promo price.
const FINAL_SALE = /(?:优惠后(?:仅需|只需)?|優惠後(?:僅需|只需)?|after\s+(?:the\s+)?voucher(?:,?\s*only)?|selepas\s+baucar(?:,?\s*hanya)?)\s*[:：]?\s*(?:RM|MYR)\s*([1-9]\d{1,4})(?!\d)/giu;
const DIRECT_SALE = /(?:现在只需|現在只需|现在仅需|現在僅需|只需要|只需|仅需|僅需|优惠价|優惠價|现价|現價|特价|特價|促销价|促銷價|组合体验价(?:只需)?|組合體驗價(?:只需)?|组合限时优惠|組合限時優惠|limited[\s-]*time\s+combo\s+offer|promosi\s+kombo[^\n:：]{0,60}|first[\s-]*trial(?:\s+price)?|trial\s+price|(?:current\s+)?(?:promo|promotional|special|offer|sale)\s+price|now\s+only|harga\s+promosi|harga\s+tawaran|sekarang\s+hanya)\s*[:：]?\s*(?:RM|MYR)\s*([1-9]\d{1,4})(?!\d)/giu;
const MONEY = /\b(?:RM|MYR)\s*\d{2,5}\b/giu;
const BARE_SALE = /^[ \t]*(?:💎[ \t]*)?(?:RM|MYR)[ \t]*([1-9]\d{1,4})[ \t]*(?:[.!。！])?$/gmi;
const ORIGINAL = /(?:原价(?:优惠)?|原價(?:優惠)?|original\s+price|harga\s+asal|normal\s+price)\s*[:：]?\s*(?:RM|MYR)\s*(?:\d{1,3},)?\d{2,5}\b/giu;
const VOUCHER_AFTER = /(?:RM|MYR)\s*\d{2,5}\b\s*(?:voucher|coupon|off|discount|baucar|优惠券|優惠券|折扣券|抵用券|折扣)/giu;
const VOUCHER_BEFORE = /(?:voucher|coupon|baucar|优惠券|優惠券|折扣券|抵用券|折扣)\s*(?:worth\s*)?(?:RM|MYR)\s*\d{2,5}\b/giu;

function priceEvidence(copy) {
  const normalized = String(copy || "").normalize("NFKC").replace(/[\uFE0F\u20E3]/gu, "");
  const originalPrices = [...normalized.matchAll(ORIGINAL)]
    .map((match) => Number(match[0].match(/(?:RM|MYR)\s*([\d,]+)/iu)?.[1]?.replace(/,/g, "")))
    .filter((amount) => Number.isSafeInteger(amount) && amount > 0);
  const finalMatches = [...normalized.matchAll(FINAL_SALE)];
  const directMatches = [...normalized.matchAll(DIRECT_SALE)];
  const bareMatches = /(?:限时优惠|限時優惠|limited[\s-]*time\s+offer|promosi\s+masa\s+terhad)/iu.test(normalized)
    ? [...normalized.matchAll(BARE_SALE)] : [];
  const preferred = finalMatches.length ? finalMatches : (directMatches.length ? directMatches : bareMatches);
  const distinct = [...new Set(preferred.map((m) => m[1]))];
  if (distinct.length !== 1) {
    const unlabeled = normalized.replace(ORIGINAL, " ").replace(VOUCHER_AFTER, " ").replace(VOUCHER_BEFORE, " ");
    return { price: null, originalPrices,
      ambiguous: preferred.length > 0 || Boolean(unlabeled.match(MONEY)) };
  }
  let remaining = normalized;
  const claims = [...finalMatches, ...directMatches, ...bareMatches].sort((a, b) => b.index - a.index);
  // Overlapping phrases may produce nested matches. Blank them from right
  // to left without shifting source offsets.
  const covered = new Set();
  for (const match of claims) {
    const start = match.index, finish = start + match[0].length;
    for (let i = start; i < finish; i++) covered.add(i);
  }
  remaining = normalized.split("").map((char, i) => covered.has(i) ? " " : char).join("");
  remaining = remaining.replace(ORIGINAL, " ").replace(VOUCHER_AFTER, " ").replace(VOUCHER_BEFORE, " ");
  if (remaining.match(MONEY)) return { price: null, originalPrices, ambiguous: true };
  return { price: "RM" + distinct[0], originalPrices, ambiguous: false };
}

function configuredOfferPrice(copy) {
  return priceEvidence(copy).price;
}

// Existing Neutro copy includes emoji digits such as "RM 4️⃣8️⃣8️⃣" in
// translations. When a structured MYR amount is configured, a price without a
// "now only" label can still be checked: every unlabelled monetary amount must
// match the configured offer, and any stated original price must match normal.
// Without structured pricing the older strict evidence rule remains in place.
function ambiguousCopyMatchesStructuredPrice(copy, structured) {
  if (structured?.currency !== "MYR" ||
      !Number.isSafeInteger(structured.offer) || structured.offer <= 0) return false;
  const source = String(copy || "").normalize("NFKC")
    .replace(/[\uFE0F\u20E3]/gu, "");
  const originals = [...source.matchAll(ORIGINAL)].map((match) =>
    Number(match[0].match(/(?:RM|MYR)\s*([\d,]+)/iu)?.[1]?.replace(/,/g, ""))
  );
  if (originals.length && (!Number.isSafeInteger(structured.normal) ||
      originals.some((amount) => amount !== structured.normal))) return false;
  const withoutLabels = source.replace(ORIGINAL, " ")
    .replace(VOUCHER_AFTER, " ").replace(VOUCHER_BEFORE, " ");
  const amounts = [...withoutLabels.matchAll(MONEY)].map((match) =>
    Number(match[0].match(/\d+/u)?.[0])
  );
  return amounts.length > 0 && amounts.every((amount) => amount === structured.offer);
}

// Check a staff quote against the configured option without confusing labelled
// normal prices and vouchers with its payable price. Ambiguity fails closed.
function staffQuoteMatchesConfiguredPrice(copy,structured,verified){
  const source=String(copy||"").normalize("NFKC").replace(/[\uFE0F\u20E3]/gu,"");
  if(!verified?.price)return false;
  const evidence=priceEvidence(source);
  if(evidence.originalPrices.some(n=>!Number.isSafeInteger(structured?.normal) ||
      n!==structured.normal))return false;
  const vouchers=[...source.matchAll(VOUCHER_AFTER),...source.matchAll(VOUCHER_BEFORE)];
  if(vouchers.some(m=>{
    const n=Number(m[0].match(/\d+/u)?.[0]);
    return !verified.afterVoucher || !Number.isSafeInteger(structured?.normal) ||
      !Number.isSafeInteger(structured?.offer) || n!==structured.normal-structured.offer;
  }))return false;
  const payable=source.replace(ORIGINAL," ").replace(VOUCHER_AFTER," ").replace(VOUCHER_BEFORE," ");
  const amounts=[...payable.matchAll(/\b(?:RM|MYR)\s*([1-9]\d{0,5})(?![\d.,])/giu)];
  if(!amounts.length)return false;
  if(evidence.price && evidence.price!==verified.price)return false;
  if(evidence.ambiguous && structured && !ambiguousCopyMatchesStructuredPrice(source,structured))return false;
  return amounts.every(m=>"RM"+m[1]===verified.price);
}

// Resolve package choices once for both the customer-facing text and any
// optional promotional images. Multiple explicitly named packages are valid.
// Carry a package from history only for a standalone price follow-up; a new
// treatment-price question must not inherit an older package preference.
function requestedPricePackages(packages, customerText, conversationHistory = [], {
  clarifiedPriceService = null, treatment = null,
} = {}) {
  const candidates = Array.isArray(packages) ? packages : [];
  const direct = findMentionedPromotionPackages(candidates, customerText);
  if (direct.length) return direct;

  // "Package B price?" -> "Which treatment?" -> "骨盆" remains one
  // explicit price request. Only a separately verified immediate clarification
  // can carry the package choice over to a service-only customer answer.
  if (clarifiedPriceService && clarifiedPriceService === treatment) {
    const turns = (Array.isArray(conversationHistory) ? conversationHistory : [])
      .filter((entry) => entry?.role === "user" || entry?.role === "assistant");
    const earlier = turns.at(-3);
    if (earlier?.role === "user" &&
        hasExplicitPriceRequest(earlier.content) &&
        turns.at(-2)?.role === "assistant" &&
        turns.at(-1)?.role === "user" &&
        String(turns.at(-1)?.content || "").trim() === String(customerText || "").trim()) {
      const selected = findMentionedPromotionPackages(candidates, earlier.content);
      if (selected.length) return selected;
    }
  }

  if (!isStandalonePriceQuestion(customerText) &&
      !isContextualPriceReference(customerText)) return candidates;

  const history = Array.isArray(conversationHistory) ? conversationHistory : [];
  const current = String(customerText || "").trim();
  let skippedCurrent = false;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const entry = history[i];
    if (entry?.role !== "user") continue;
    if (!skippedCurrent && typeof entry.content === "string" &&
        entry.content.trim() === current) {
      skippedCurrent = true;
      continue;
    }
    // An intervening photo or unsupported message never grants a stale
    // package selection. Only the immediately previous customer text counts.
    if (typeof entry.content !== "string") return candidates;
    const previous = findMentionedPromotionPackages(candidates, entry.content);
    return previous.length ? previous : candidates;
  }
  return candidates;
}

function verifiedPricesForService(treatment, promotions, customerText = "", conversationHistory = [], {
  clarifiedPriceService = null, allowTextOnlyOffers = false, approvedPackageNames = null, now = Date.now(),
} = {}) {
  const related = getActivePromotions(promotions,new Date(now)).filter((promotion) =>
    String(promotion.linkedService || "").trim() === treatment
  );
  const automatic = related.filter((promotion) => promotion.sendOnPriceQuery === true);
  // One automatic campaign owns the actual image. An overlapping text-only
  // campaign must not hide an otherwise unambiguous graphic if its price is
  // the same, but contradictory current pricing must still fail closed.
  const matching = automatic.length
    ? automatic
    : allowTextOnlyOffers ? related : [];
  if (matching.length !== 1 || findAmbiguousPromotionPackageTerm(matching[0])) return null;
  const options = promotionPackages(matching[0]);
  if (!options.length || options.length > 4) return null;
  // Revalidation of an already approved selection is not a new intent
  // decision. An unrelated unselected package must not change that scope.
  const selected = Array.isArray(approvedPackageNames)
    ? options.filter(option=>approvedPackageNames.includes(option.name))
    : requestedPricePackages(options, customerText, conversationHistory, {
        clarifiedPriceService, treatment,
      });
  if(Array.isArray(approvedPackageNames) && (!approvedPackageNames.length ||
      new Set(approvedPackageNames).size!==approvedPackageNames.length ||
      selected.length!==approvedPackageNames.length))return null;
  const result = [];
  for (const option of selected) {
    if (!String(option.name || "").trim()) return null;
    const translations = Object.values(option.mediaTranslations || {})
      .map((item) => typeof item === "string" ? item : item?.caption);
    const followUpTranslations = Object.values(option.followUpTranslations || {})
      .map((item) => typeof item === "string" ? item : item?.message);
    const sources = [option.caption, option.followUpMessage, ...translations, ...followUpTranslations]
      .filter((source) => String(source || "").trim());
    const evidence = sources.map(priceEvidence);
    const structured = option.pricing;
    const configured = structured?.currency === "MYR" &&
      Number.isSafeInteger(structured.offer) && structured.offer > 0 &&
      (structured.normal == null || structured.normal >= structured.offer)
      ? "RM" + structured.offer : null;
    // Structured prices are authoritative only if no readable sales amount in
    // any translated caption conflicts. Unverified legacy copy stays closed.
    if (evidence.some((entry, index) => entry.ambiguous &&
      !ambiguousCopyMatchesStructuredPrice(sources[index], structured))) return null;
    const unique = [...new Set(evidence.map((entry) => entry.price).filter(Boolean))];
    const originals = [...new Set(evidence.flatMap(entry => entry.originalPrices))];
    if (configured && unique.some((price) => price !== configured)) return null;
    if (!configured && unique.length !== 1) return null;
    // Do not allow translated caption RM999 to contradict a configured
    // RM888 normal price while the RM488 trial price happens to match.
    if (originals.length > 1 || (structured?.normal != null &&
      originals.some(normal => normal !== structured.normal))) return null;
    const localizedCaptions = [option.caption, ...translations]
      .filter((value) => typeof value === "string" && value.trim());
    // Structured offers use the same voucher contract as final validation
    // and the media plan, including an independently verified face value.
    const afterVoucher = configuredPackageMoney(option)?.afterVoucher ??
      localizedCaptions.some((copy) =>
        /(?:优惠后|優惠後|after\s+(?:the\s+)?voucher|selepas\s+baucar)/iu.test(copy) &&
        /(?:优惠券|優惠券|voucher|baucar)/iu.test(copy));
    result.push({
      name: String(option.name).trim(), title: String(option.title || "").trim(),
      price: configured || unique[0], afterVoucher,
      // Optional explicit package unit evidence. "First Trial" or the model's
      // words do not prove that the amount covers exactly one session.
      ...(Number.isSafeInteger(structured?.sessionsIncluded) &&
        structured.sessionsIncluded >= 1 && structured.sessionsIncluded <= 20
        ? { sessionsIncluded: structured.sessionsIncluded } : {}),
    });
  }
  if (automatic.length === 1 && allowTextOnlyOffers) {
    const approved = new Set(result.map((item) => item.price));
    for (const other of related.filter(p => p !== matching[0])) {
      const otherOptions = promotionPackages(other);
      const hasPriceEvidence = otherOptions.some((option) =>
        Boolean(option.pricing?.offer) ||
        [option.caption, option.followUpMessage,
          ...Object.values(option.mediaTranslations || {}).map(x => x?.caption || x),
          ...Object.values(option.followUpTranslations || {}).map(x => x?.message || x)]
          .some(copy => /(?:RM|MYR)\s*\d{2,5}/iu.test(
            String(copy || "").normalize("NFKC").replace(/[\uFE0F\u20E3]/gu, "")
          ))
      );
      if (!hasPriceEvidence) continue;
      const otherPrices = verifiedPricesForService(
        treatment, [other], customerText, conversationHistory,
        { clarifiedPriceService, allowTextOnlyOffers: true, now }
      );
      if (!otherPrices?.length ||
          otherPrices.some(item => !approved.has(item.price))) return null;
    }
  }
  return result;
}

// A price should never replace a customer’s question about pain, safety or
// suitability. Use a short, deterministic acknowledgement instead of
// repeating unverified clinical assurances from the model draft.
// Shared campaign entries are routing aliases, not independently purchasable
// offers. Equal amounts alone never prove this: require an explicit common
// key, all three active service records, identical artwork/copy and independently
// verified structured prices. No new database or model call is needed.
const SHARED_FACIAL_SERVICES = ["3D 小颜术", "9D 逆龄抗衰", "3D + 9D 组合"];
function hasSharedFacialOfferMarker(promotions, now = Date.now()) {
  return getActivePromotions(promotions, new Date(now)).some(p =>
    SHARED_FACIAL_SERVICES.includes(p?.linkedService) &&
    typeof p.sharedOfferKey === "string" && p.sharedOfferKey.trim());
}
function verifiedSharedFacialOffer(promotions, now = Date.now()) {
  const active = getActivePromotions(promotions, new Date(now));
  const matches = SHARED_FACIAL_SERVICES.map(name =>
    active.filter(p => p?.linkedService === name && p.sendOnPriceQuery === true));
  if (matches.some(list => list.length !== 1)) return null;
  const rows = matches.map(list => list[0]);
  const base = rows[2];
  const key = typeof base.sharedOfferKey === "string" && base.sharedOfferKey.trim();
  if (!key || !base.imageUrl || !base.caption || rows.some(p =>
    p.sharedOfferKey !== key || p.imageUrl !== base.imageUrl ||
    p.caption !== base.caption || p.validFrom !== base.validFrom ||
    p.validUntil !== base.validUntil || p.automaticMediaHold === true ||
    (Array.isArray(p.packages) && p.packages.length) ||
    p.pricing?.currency !== "MYR" || p.pricing?.offer !== base.pricing?.offer ||
    p.pricing?.normal !== base.pricing?.normal)) return null;
  const verified = SHARED_FACIAL_SERVICES.map(name =>
    verifiedPricesForService(name, promotions, "", [], {allowTextOnlyOffers:true,now}));
  if (verified.some(v => v?.length !== 1 || v[0].afterVoucher ||
      v[0].sessionsIncluded > 1 || v[0].price !== "RM" + base.pricing?.offer)) return null;
  const durationMinutes=verifiedComboDurationMinutes(base);
  return {key, treatment:base.linkedService, price:verified[2][0].price,
    imageUrl:base.imageUrl, services:SHARED_FACIAL_SERVICES.slice(),
    ...(durationMinutes ? {durationMinutes} : {})};
}
// Call only with an independently verified active combo promotion. The
// explicit total in its canonical caption is authoritative, not the sum of
// the two standalone service durations or a stale service description.
function verifiedComboDurationMinutes(promotion) {
  const lines=String(promotion?.caption||"").normalize("NFKC").split(/\r?\n/u);
  const claims=lines.filter(line=>/两项护理总时长|兩項護理總時長/u.test(line));
  if(claims.length!==1)return null;
  const m=claims[0].trim().match(/^(?:⏰\s*)?(?:两项护理总时长|兩項護理總時長)\s*(?:约|約)?\s*(\d{1,2})\s*(?:小时|小時)(?:\s*(\d{1,2})\s*(?:分钟|分鐘))?\s*[。.]?$/u);
  if(!m)return null;
  const h=Number(m[1]),min=Number(m[2]||0);
  return h<=12&&min<60&&h*60+min>0?h*60+min:null;
}
// These bounded clauses classify answer obligations, not price intent.
function isBoundedComboTimingQuestion(text) {
  const q=String(text||"").normalize("NFKC").trim().replace(/[?？。.!！]+$/u,"").trim();
  return /^(?:(?:然后|然後|那|请问|請問|还有|還有)\s*)?(?:两项|兩項|两个|兩個|两种|兩種|整个|整個)?\s*(?:护理|護理|疗程|療程|项目|項目|组合|組合)?\s*(?:(?:同一时间|同一時間|同时|同時|一起|同一天)\s*(?:做|进行|進行|安排)(?:吗|嗎|呢)?|(?:总共|總共|一起做)?\s*(?:大概|大约|大約|约|約)?\s*(?:做|需要|要|需|花)?\s*(?:多久|多长时间|多長時間|多少时间|多少時間|几小时|幾小時|多少小时|多少小時)(?:才能)?(?:完成|做完|结束|結束)?(?:呢|啊|哦)?)$/u.test(q)||
    /^(?:(?:and|also|then|approximately)\s+)?(?:how long(?: (?:does|will|would) (?:it|the (?:combo|session|treatment|procedure)|(?:both|the two) treatments|they) take| (?:do|will) (?:both treatments|they) take| (?:is|will be) the (?:combo|session|treatment|procedure)| is (?:it|the combined session))?|how many (?:hours|minutes)(?: (?:does|will) it take)?|(?:are|can|will) (?:both|the two) treatments (?:be )?(?:done|performed|scheduled)(?: together| at the same time| on the same day| in (?:the )?(?:same|one) (?:visit|session))|can (?:i|we) do both (?:together|at the same time|in one visit|on the same day))$/iu.test(q)||
    /^(?:(?:dan|juga|kemudian)\s+)?(?:berapa (?:lama|jam|minit)(?: (?:rawatan|pakej|sesi|keseluruhan|masa rawatan|rawatan ini|sesi rawatan(?: ini)?|masa diperlukan))?|(?:adakah|bolehkah) kedua-dua rawatan (?:dibuat|dilakukan|dijalankan|dijadualkan) (?:bersama|serentak|pada masa yang sama|pada hari yang sama|dalam satu sesi))$/iu.test(q);
}
function asksComboScheduling(customerText) {
  const q=String(customerText||"").normalize("NFKC");
  // Distinguish scheduling from duration; never infer simultaneous delivery
  // or a same-day appointment from the confirmed total elapsed time.
  return /(?:同一时间|同一時間|同时|同時)\s*(?:做|进行|進行|安排)|(?:一起|同一天)\s*(?:做|进行|進行|安排)\s*(?:吗|嗎|呢|[?？])|\b(?:at the same time|on the same day|in (?:the )?(?:same|one) (?:visit|session)|(?:done|performed|scheduled) together|do both together|serentak|pada masa yang sama|pada hari yang sama|dalam satu sesi|(?:dibuat|dilakukan|dijalankan) bersama)\b/iu.test(q);
}
function asksComboDuration(customerText) {
  const q=String(customerText||"");
  return (asksComboScheduling(q)||/(?:多久|多少时间|多少時間|多长时间|多長時間|几小时|幾小時|多少小时|多少小時|疗程时间|療程時間|护理时间|護理時間|(?:同一时间|同一時間|同时|同時)\s*(?:做|进行|進行|安排)|\b(?:at the same time|how long|duration|how many (?:hours|minutes)|berapa lama|berapa jam|berapa minit|tempoh rawatan)\b)/iu.test(q))&&
    !/(?:恢复|恢復|多久见效|多久見效|downtime|recover|results?|pemulihan)/iu.test(q);
}
function separateDurationQuestion(customerText) {
  return /(?:分别|分別|各自|单独|單獨|分开|分開|\b(?:separately|individually|each|standalone|asing[- ]asing)\b)/iu.test(String(customerText||""));
}
function comboDurationAnswer(minutes,language="zh") {
  if(!Number.isInteger(minutes)||minutes<=0||minutes>779)return "";
  const h=Math.floor(minutes/60),m=minutes%60;
  const locale=String(language).toLowerCase();
  const en=[h?h+" hour"+(h===1?"":"s"):"",m?m+" minutes":""].filter(Boolean).join(" ");
  const ms=[h?h+" jam":"",m?m+" minit":""].filter(Boolean).join(" ");
  const zh=(h?h+"小时":"")+(m?m+"分钟":"");
  return locale.startsWith("en")?"Both treatments take about "+en+" in total."
    :locale.startsWith("ms")?"Jumlah tempoh kedua-dua rawatan kira-kira "+ms+"."
    :"两项护理总时长约"+zh+"哦。";
}
function comboTimingAnswers(offer,language="zh",customerText=""){
  const locale=String(language).toLowerCase();
  if(!asksComboDuration(customerText)||separateDurationQuestion(customerText))return [];
  const duration=comboDurationAnswer(offer.durationMinutes,language)||
    (locale.startsWith("en")?"The clinic needs to confirm the total combined session duration.":locale.startsWith("ms")?
      "Pihak pusat perlu mengesahkan jumlah tempoh kedua-dua rawatan.":"两项护理的实际总时长还需要门店确认哦。");
  const timing=asksComboScheduling(customerText)?(locale.startsWith("en")?"The clinic needs to confirm how the two treatments are scheduled.":locale.startsWith("ms")?
    "Pihak pusat perlu mengesahkan bagaimana kedua-dua rawatan dijadualkan.":"具体两项护理的安排方式还需要门店确认哦。"):"";
  return [duration,timing].filter(Boolean);
}
function sharedFacialOfferReply(offer, language = "zh", customerText = "") {
  const locale = String(language).toLowerCase();
  const quote = locale.startsWith("en")
    ? `The current 3D + 9D combination offer is ${offer.price} for both treatments together 😊`
    : locale.startsWith("ms")
      ? `Harga promosi gabungan 3D + 9D ialah ${offer.price} untuk kedua-dua rawatan bersama 😊`
      : `目前 3D + 9D 组合优惠价是 ${offer.price}，包含两项护理哦 😊`;
  return [quote,...comboTimingAnswers(offer,language,customerText)].join("\n\n");
}

function clinicalPricingAcknowledgement(customerText, language = "zh") {
  if (!hasClinicalMediaRisk(customerText)) return "";
  const pain = /(?:会不会很痛|會不會很痛|会不会痛|會不會痛|会痛吗|會痛嗎|痛不痛|疼不疼|疼痛|\b(?:pain\w*|hurt\w*|discomfort|uncomfortable|sakit)\b)/iu.test(
    String(customerText || "")
  );
  const locale = String(language || "").toLowerCase();
  if (locale.startsWith("ms")) {
    return pain
      ? "Tentang rasa sakit, pengalaman setiap orang berbeza. Pihak pusat boleh semak kesesuaian dan tahap keselesaan bersama anda dahulu; kami tidak boleh menjanjikan rawatan ini bebas sakit."
      : "Tentang keadaan dan kesesuaian rawatan, pihak pusat perlu menilai situasi anda dahulu sebelum memberi nasihat khusus.";
  }
  if (locale.startsWith("en")) {
    return pain
      ? "Regarding pain or discomfort, experiences vary. Our practitioner can discuss comfort and suitability after learning about your situation; we cannot guarantee a pain-free treatment."
      : "Regarding your health or treatment-suitability concern, our practitioner needs to understand your situation before giving individual guidance.";
  }
  return pain
    ? "至于会不会痛，每个人的感受都可能不同哦。建议先让中医师了解你的情况、评估是否适合，再向你说明护理过程，不能保证完全无痛。"
    : "关于你提到的身体情况或是否适合，建议先让中医师了解实际情况再评估，不能单凭聊天直接保证安全或效果哦。";
}

// An AI draft cannot commit the system to sending a graphic. Actual image
// permission is decided separately after the text is accepted, and may fail
// even when a promotion price is verified.
const MEDIA_SEND_PROMISE = /(?:我|我们|我們).{0,15}(?:发|發|传|傳|分享).{0,50}(?:图片|圖片|图|圖|照片|优惠|優惠|促销|促銷|资料|資料|详情|詳情)|(?:\b(?:i(?:'ll| will| can)?|we(?:'ll| will| can)?|sending)\b.{0,30}\b(?:send|share|forward|over)\b.{0,55}\b(?:image|photo|picture|promo|promotion|offer|graphic|details)\b)|(?:\b(?:saya|kami)\b.{0,20}\b(?:hantar|kongsikan)\b.{0,55}\b(?:gambar|promosi|tawaran)\b)/iu;
// A missing commercial candidate may restrict amounts and media without
// dictating conversational wording. Neutral price/fee terminology is not a
// price claim. Keep the existing numeric, offer, voucher and delivery vetoes.
// Zero-cost wording is a financial claim, even without an RM amount.
function hasComplimentaryPriceClaim(reply) {
  return /(?:免费|免費|免收费|免收費|不收(?:取)?(?:费用|費用|费|費|钱|錢)|(?:无|無|无需|無需|不用|不必|不需要|不需|免)(?:任何)?(?:付费|付費|付款|费用|費用|收费|收費|钱|錢)|(?:收费|收費|费用|費用|价钱|價錢|价格|價格)(?:为|為|是|等于|等於|:|：)?\s*(?:零|0)(?!\d)|零(?:费用|費用|收费|收費)|\b(?:free|complimentary|gratis|no\s+(?:additional\s+)?(?:charge|cost|fee|payment)s?|at\s+no\s+cost|zero\s+(?:charge|cost|fee)s?|without\s+(?:any\s+)?(?:charge|cost|fee|payment)|(?:do not|don't|does not|doesn't|need not|no need to)\s+(?:need to\s+|have to\s+)?pay|percuma|tanpa\s+(?:sebarang\s+)?(?:caj|bayaran|kos)|(?:tidak|tak)\s+(?:perlu\s+)?(?:bayar|dikenakan\s+caj)|(?:caj|bayaran|kos)\s*(?:sifar|kosong|0))\b)/iu.test(stripContactCourtesy(normalizeMoneyText(reply)));
}
function hasUnsupportedOutcomePromise(reply) {
  return /(?:保证|保證|一定.{0,12}(?:见效|見效|有效|治好)|包治|零恢复期|零恢復期|无需恢复|無需恢復|\b(?:guarantee[ds]?|cure[ds]?|zero downtime|no downtime|guaranteed results?|pasti sembuh|dijamin|tiada masa pemulihan)\b)/iu.test(String(reply||""));
}
function isSafeUnquotedReply(reply) {
  const text=String(reply||"").trim();
  if(!text || scanMyrAmounts(text).length ||
      MEDIA_SEND_PROMISE.test(text) ||
      hasComplimentaryPriceClaim(text)) return false;
  // Unprefixed small amounts and spelled-out monetary claims are not
  // automatically neutral merely because they lack RM. A price discussion
  // containing quantities stays on the existing verification path.
  const priceTerms=/(?:[价價][钱錢格位]|收[费費]|[费費]用|\b(?:price|pricing|costs?|fees?|charges?|rates?|harga|bayaran|caj|kos)\b)/iu;
  // Malay "yang mana satu" means "which one", not a monetary quantity.
  // Normalize only this exact interrogative idiom; all other numbers stay guarded.
  const quantityText=text.replace(/\byang\s+mana\s+satu\b/giu,"yang mana");
  if(priceTerms.test(text) && /(?:\p{N}|[零一二三四五六七八九十两兩百千万萬亿億]{2,}|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|satu|dua|tiga|empat|lima|enam|tujuh|lapan|sembilan|sepuluh|puluh|ratus|ribu)\b)/iu.test(quantityText))return false;
  // Do not use this eligibility check to release an unsupported clinical
  // promise or an unverified payment/booking claim.
  if (hasClinicalMediaRisk(text) || hasUnsupportedOutcomePromise(text)) return false;
  const neutral=text.replace(/(?:[价價][钱錢格位]|收[费費]|[费費]用|\b(?:price|pricing|costs?|fees?|charges?|rates?|harga|bayaran|caj|kos)\b)/giu," ");
  // A neutral mention of cost is not a quotation (e.g. "the price is a concern").
  // Retain amount, voucher, offer, free, media and safety checks on the remainder.
  if(hasTreatmentPriceContent(neutral)||hasCommercialReplyContent(neutral)||checkUnfulfilledPriceQuote(text).changed)return false;
  return !require("./unconfirmedMediaPromiseGuard").guardUnconfirmedMediaPromise(text).changed;
}
// Strictly scoped to the configured introductory offer. Permit natural
// wording/courtesy, but fail closed for any other service or factual clause.
function verifiedComplimentaryAssessmentDraft(reply,language="zh"){
  const text=String(reply||"").normalize("NFKC").trim();
  if(!text || scanMyrAmounts(text).length || MEDIA_SEND_PROMISE.test(text))return false;
  const clean=text.replace(/[\p{P}\p{S}\s]/gu," ").replace(/\s+/gu," ").trim();
  const zh=/^(?:(?:亲爱的|親愛的|您好|你好|是的|对的|對的|可以的|我们|我們|的)\s*)*(?:1\s*对\s*1|1\s*對\s*1|一对一|一對一)\s*(?:的\s*)?(?:体态评估|體態評估)\s*(?:加|和|及|与|與)?\s*(?:体验|體驗)\s*(?:是|都是|属于|屬於)?\s*(?:免费|免費|不收费|不收費)\s*(?:的|哦|呀|呢|啦|谢谢|謝謝)*$/u;
  const en=/^(?:(?:hi|hello|yes|of course|our|the|it is)\s+)*(?:1 on 1|one on one|1 to 1|one to one)\s+posture assessment\s+(?:and|plus|with)\s+(?:an?\s+)?(?:introductory\s+)?experience\s+(?:is|are)\s+(?:free|complimentary|at no cost|at no charge)(?:\s+(?:thank you|thanks))?$/iu;
  const ms=/^(?:(?:hai|ya|betul|kami)\s+)*penilaian postur\s+(?:1 ke 1|1 dengan 1|satu dengan satu)\s+(?:bersama|dan|dengan)\s+(?:sesi\s+)?(?:pengalaman\s+)?pengenalan\s+(?:adalah\s+)?(?:percuma|tanpa caj)(?:\s+ya)?$/iu;
  return (String(language).startsWith("en")?en:String(language).startsWith("ms")?ms:zh).test(clean);
}
// A configured complimentary offer can be mentioned without a fee question.
// Accept only a complete, scoped invitation or statement; do not infer
// that any paid treatment, trial package, scan or booking is also free.
function verifiedComplimentaryAssessmentInvitation(reply,language="zh"){
  if(verifiedComplimentaryAssessmentDraft(reply,language))return true;
  const text=String(reply||"").normalize("NFKC").trim();
  if(!text||scanMyrAmounts(text).length||MEDIA_SEND_PROMISE.test(text)||
     hasUnsupportedOutcomePromise(text)||hasClinicalMediaRisk(text))return false;
  const clean=text.replace(/[😊☺️🙂💕❤️💚]/gu,"").replace(/[+＋]/gu," ").replace(/[-‐‑–]/gu," ").replace(/\s+/gu," ").trim().replace(/[。.!！]+$/u,"").trim();
  const zh=/^(?:(?:亲爱的|親愛的|您好|你好|好的|可以的)[，,\s]*)?(?:我们|我們)?(?:可以|也可以|能)?(?:先)?(?:帮|幫|为|為)?(?:你|您)?(?:安排|提供|做)(?:一个|一個)?(?:免费|免費)(?:的)?\s*(?:1\s*[对對]\s*1|一[对對]一)(?:的)?\s*(?:体态评估|體態評估)\s*(?:加|和|及|与|與)?\s*(?:体验|體驗)(?:哦|呀|呢|啦|的)?$/u;
  const en=/^(?:(?:hi|hello|sure|of course)[, ]+)?(?:we|i)\s+(?:can|could|would be happy to)\s+(?:help\s+you\s+)?(?:arrange|offer|provide)\s+(?:(?:you\s+)?an?\s+)?(?:free|complimentary)\s+(?:1 on 1|one on one|1 to 1|one to one)\s+posture assessment\s*(?:and|plus|with)?\s*(?:an?\s+)?(?:introductory\s+)?experience(?:\s+for you)?$/iu;
  const ms=/^(?:(?:hai|baik|boleh)[, ]+)?(?:kami|saya)\s+(?:boleh|dapat)\s+(?:membantu\s+anda\s+)?(?:aturkan|mengatur|menawarkan|sediakan)\s+penilaian postur\s+(?:1 ke 1|1 dengan 1|satu dengan satu)\s+(?:dan|bersama|dengan)\s+(?:sesi\s+)?(?:pengalaman\s+)?pengenalan\s+percuma(?:\s+ya)?$/iu;
  return (String(language).startsWith("en")?en:String(language).startsWith("ms")?ms:zh).test(clean);
}
function hasOnlyVerifiedComplimentaryAssessmentClaims(reply,language,enabled){
  if(enabled!==true||!hasComplimentaryPriceClaim(reply))return false;
  const clauses=String(reply||"").split(/\n+|(?<=[。！？!?])\s*|(?<=\.)\s+/u).map(s=>s.trim()).filter(Boolean);
  const claims=clauses.filter(hasComplimentaryPriceClaim);
  return claims.length>0 && claims.every(clause=>verifiedComplimentaryAssessmentInvitation(clause,language)) &&
    clauses.filter(clause=>!hasComplimentaryPriceClaim(clause)).every(clause=>isSafeUnquotedReply(clause));
}
// Extract only complete, independently verified assessment statements.
 // Leave every other clause in the paid quote for its existing validator
 // (including shared BUY 1 FREE 1 terms). No money-bearing clause is stripped.
function splitVerifiedAssessmentPriceClauses(reply,language,enabled){
  const original=String(reply||"").trim();
  const clauses=original.split(/\n+|(?<=[。！？!?])\s*|(?<=\.)\s+/u).map(s=>s.trim()).filter(Boolean);
  // The configured note uses "+" in all locales. Recognize that exact
  // fact as well as already supported natural assessment wording.
  const normalize=value=>String(value||"").normalize("NFKC").replace(/\s+/gu," ").trim().replace(/[。.!！]+$/u,"");
  const note=normalize(complimentaryAssessmentPriceNote(language));
  const assessment=clauses.filter(clause=>normalize(clause)===note||verifiedComplimentaryAssessmentInvitation(clause,language));
  if(assessment.length&&enabled!==true)return null;
  const priceText=assessment.length?clauses.filter(clause=>!assessment.includes(clause)).join("\n"):original;
  return priceText?{priceText,hasAssessment:assessment.length>0}:null;
}
// An accepted neutral reply need not repeat all approved prices before the
// already-authorized artwork can be selected. Never bypass mismatch for
// an actual monetary, free, offer or unconfirmed-delivery claim.
function allowsApprovedPromotionWithoutTextQuote({reply,decision}={}){
  return decision?.source==="model_led_customer_context" &&
    ["price","package_options"].includes(decision.type) &&
    Array.isArray(decision.prices) && decision.prices.length>0 &&
    isSafeUnquotedReply(reply);
}
function nonPriceExplanation(reply,{strictClaims=false,repairPriceOnly=false}={}) {
  const clauses = String(reply || "").split(strictClaims
    ? /\n+|(?<=[。！？!?])\s*|(?<=\.)\s+/u
    : /\n+|(?<=[。！？!?])\s*/u);
  const kept = clauses.map(line=>line.trim()).filter(line=>{
    if(!line||MEDIA_SEND_PROMISE.test(line))return false;
    // A replacement quote already supplies the monetary answer. Avoid
    // orphaned list headings/items, a second greeting, and optional questions.
    // Keep independently safe, self-contained explanations.
    if(repairPriceOnly&&(
      /^(?:hi|hello|hey|dear|sure|of course|你好|您好|亲爱的|親愛的|hai|baik|ya)[\s\p{P}\p{S}\uFE0F]*$/iu.test(line)||
      /[:：]\s*$/u.test(line)||
      /^(?:[•✅✔*-]\s*)?(?:includes?\b|including\b|包含|包括|termasuk\b)/iu.test(line)||
      /[?？][\s\p{S}\uFE0F]*$/u.test(line)))return false;
    if(strictClaims){
      // Preserve safe conversational wording about cost, assessment or care.
      // A pricing rejection does not by itself invalidate the whole sentence.
      if(isSafeUnquotedReply(line))return true;
      if(hasComplimentaryPriceClaim(line)||hasUnsupportedOutcomePromise(line)||
        hasClinicalMediaRisk(line)||scanMyrAmounts(line).length||
        require("./unconfirmedMediaPromiseGuard").claimsMediaWasOrWillBeSent(line))return false;
    }
    return !hasCommercialReplyContent(line)&&!hasTreatmentPriceContent(line)&&
      !/(?:[价價][钱錢格位]|收费|收費|费用|費用|原价|原價|优惠|優惠|折扣|voucher|discount|\b(?:price|pricing|cost|harga|promosi)\b)/iu.test(line);
  });
  // Only remove a dangling menu introduction AFTER commercial cleanup.
  // A heading followed by retained inclusions (e.g. Package A 包含：) is
  // meaningful context, not an empty price heading. Leave legacy unchanged.
  const emptyMenuHeading = /^(?:[^:\n：]{0,90})(?:(?:套餐|配套)(?:有|如下|包括以下)|(?:packages|offers)\s+(?:are|include the following)|(?:pakej|tawaran)\s+(?:(?:kami|kita|ini|semasa|terkini)\s+){0,2}(?:adalah|seperti berikut))\s*[:：]$/iu;
  if(strictClaims)while(kept.length&&emptyMenuHeading.test(kept.at(-1)))kept.pop();
  // The AI-first formatter removes unsupported claims, not valid information.
  // Every retained clause has passed the same checks; a fixed three-line or
  // character limit can silently remove verified package inclusions or cut
  // a sentence in half. Keep the complete sanitized draft in AI-first mode.
  return (strictClaims ? kept.join("\n") : kept.slice(0, 3).join("\n").slice(0, 340)).trim();
}

// Compound price + session/duration questions must not retain model-authored
// session counts or guaranteed treatment outcomes (e.g. "三次一定见效").
// Offer deterministic, individualized assessment guidance instead.
// Recovery/downtime is a separate customer question even when a verified
// price must replace Gemini's original reply. Never promise zero downtime or
// prescribe an individual recovery period from a marketing conversation.
const RECOVERY_OR_DOWNTIME_QUESTION =
  /(?:修复期|修復期|恢复期|恢復期|康复期|康復期|修复时间|修復時間|恢复时间|恢復時間|(?:需要|需|要|是否需要)\s*休息\s*(?:多久|多长|多長|(?:几|幾|多少)\s*天|几日|幾日)?|\bdowntime\b|\brecovery\s*(?:time|period)?\b|\bhealing\s*(?:time|period)\b|\baftercare\b|\btime\s+to\s+recover\b|\b(?:masa|tempoh)\s+pemulihan\b|\bpemulihan\b)/iu;

function recoveryPeriodGuidance(customerText, language = "zh") {
  if (!RECOVERY_OR_DOWNTIME_QUESTION.test(String(customerText || ""))) return "";
  const locale = String(language || "zh").toLowerCase();
  if (locale.startsWith("ms")) {
    return "Tentang tempoh pemulihan, reaksi selepas rawatan berbeza mengikut individu. Kami tidak boleh menjamin tiada masa pemulihan. Pengamal boleh menilai kesesuaian serta terangkan penjagaan selepas rawatan dahulu.";
  }
  if (locale.startsWith("en")) {
    return "Regarding downtime or recovery, reactions vary by person and we cannot guarantee zero downtime. Our practitioner can assess your suitability and explain aftercare before treatment.";
  }
  return "至于修复期／恢复时间，每个人护理后的反应可能不同，不能保证完全没有恢复期哦。中医师会先评估是否适合，再说明护理后的注意事项。";
}

const SESSION_OR_DURATION_QUESTION =
  /(?:[几幾多]\s*(?:次|回|个疗程|個療程)|多少\s*(?:次|个疗程|個療程)|(?:要|需要)\s*做\s*(?:几|幾|多少)\s*次|(?:做|只做|护理|護理|调理|調理)\s*(?:一|1)\s*(?:次|回)\s*(?:就|可以|能|会)?\s*(?:行|好|够|夠|有效)(?:了|吗|嗎|呢|[?？])*|\b(?:is|will|would)\s+(?:one|1|a\s+single)\s+(?:session|treatment)\s+(?:be\s+)?(?:enough|sufficient)\b|多久|多长|多長|\bhow\s+many\s+sessions?\b|\bhow\s+long\b|\bberapa\s+(?:kali|sesi|lama)\b)/iu;

// A simple price quote cannot by itself answer a separately stated question.
// Reuse current enquiry classifiers rather than another treatment keyword list.
function hasSeparateNonPriceEnquiry(customerText){
  const current=stripFutureFollowUpPermission(String(customerText||"")).text;
  const clauses=(current.match(/[^?？。;；\n]+[?？。;；\n]*/gu)||[]).map(s=>s.trim()).filter(Boolean);
  // A customer can request price and treatment process in the same
  // sentence without punctuation. This preserves non-price explanatory
  // text; it is not a new source of commercial authorization.
  if(hasExplicitPriceRequest(current)&&
    /(?:了解.{0,18}(?:过程|過程|流程)|(?:过程|過程|流程).{0,10}(?:价格|價格|价钱|價錢)|怎么做|怎麼做|如何进行|如何進行|\b(?:how (?:does it work|is it done)|treatment process|procedure details|proses rawatan|cara rawatan)\b)/iu.test(current))return true;
  if(clauses.length<2)return false;
  const {isCurrentOfferEnquiry}=require("./currentOfferEnquiry");
  const commercial=part=>hasExplicitPriceRequest(part)||isStandalonePriceQuestion(part)||
    hasExplicitPackageOptionsRequest(part)||isCurrentOfferEnquiry(part);
  return clauses.some(commercial)&&clauses.some(part=>!commercial(part)&&
    (/[?？]/u.test(part)||hasCustomerServiceEnquiry(part)));
}

// At the final price-only fallback boundary, a duration, session-count or
// recovery enquiry must also retain its independent answer requirements.
function hasAdditionalPriceFallbackQuestion(customerText){
  const text=String(customerText||"");
  const business=require("./verifiedPricingBusinessFacts");
  if(business.splitPriceBusinessQuestion(text))return true;
  // Standalone hours appearing in another price question still require an
  // answer even if the full set of clauses cannot be independently approved.
  if(hasExplicitPriceRequest(text)&&text.normalize("NFKC").split(/[?？。;；\n，,]+|\b(?:and|dan|also)\b/iu).some(business.standaloneBusinessHoursQuestion))return true;
  // Reuse the existing clause classifier for comma-separated questions too.
  // Leave the general explanation path unchanged and preserve commas inside
  // monetary amounts (e.g. RM1,288). A courtesy prefix/suffix is not an enquiry.
  const clauses=text.normalize("NFKC").replace(/(?<!\d),|,(?!\d)/gu,";")
    .split(";").filter(part=>!/^\s*(?:请问|請問|谢谢(?:你|您)?|謝謝(?:你|您)?|please|pls|thanks?|thank you|terima kasih|tolong)[\s.!?。！？，😊🙏]*$/iu.test(part)).join(";");
  // Recognize independently bounded commercial questions followed by any
  // other clause, including an unfamiliar question with no price keywords.
  // This is only an answer-obligation detector, not price authorization.
  const offer=require("./currentOfferEnquiry");
  const parts=text.normalize("NFKC").split(/[?？。;；!！\n]+|(?<!\d),|,(?!\d)|(?:以及|还有|還有)|\b(?:and|dan|also)\b/iu)
    .map(x=>x.trim()).filter(x=>x&&!/^(?:hi|hello|hai|你好|您好|请问|請問|please|pls|谢谢(?:你|您)?|謝謝(?:你|您)?|thanks?|thank you|terima kasih|tolong)[\s.!?。！？，😊🙏~]*$/iu.test(x));
  const commercial=x=>isStandalonePriceQuestion(x)||offer.isGenericCurrentCommercialQuestion(x);
  const independentOther=parts.some(commercial)&&parts.some(x=>!commercial(x));
  return independentOther||hasSeparateNonPriceEnquiry(clauses)||SESSION_OR_DURATION_QUESTION.test(text)||
    RECOVERY_OR_DOWNTIME_QUESTION.test(text);
}

// Normalize only explicit elapsed-time tokens. A number alone is never
// duration evidence; leave ranges, recovery promises and extra claims for
// the existing factual validator. Do not normalize monetary amounts.
function durationTokens(value){
  const text=String(value||"").normalize("NFKC");
  const pattern=/(?:[两兩二一三四五六七八九十]个?半小时|半小时|\d{1,2}(?:[.,]5)?\s*(?:小时|小時|hours?|hrs?|h|jam)(?:\s*(?:半|and a half|setengah|\d{1,2}\s*(?:分钟|分鐘|minutes?|mins?|minit|m)))?|\d{1,3}\s*(?:分钟|分鐘|(?:minutes?|mins?|minit|m)(?![\p{L}])))/giu;
  return [...text.matchAll(pattern)].map(m=>{
    const raw=m[0];let minutes;
    const zh=raw.match(/^([两兩二一三四五六七八九十])?个?半小时$/u);
    if(zh){const nums={两:2,兩:2,二:2,一:1,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10};minutes=(nums[zh[1]]||0)*60+30;}
    else{
      const h=raw.match(/^(\d{1,2}(?:[.,]5)?)\s*(?:小时|小時|hours?|hrs?|h|jam)(.*)$/iu);
      if(h){const tail=h[2].trim();minutes=Number(h[1].replace(",","."))*60+(tail?/^(?:半|and a half|setengah)$/iu.test(tail)?30:Number(tail.match(/^\d+/u)?.[0]):0);}
      else minutes=Number(raw.match(/^\d+/u)?.[0]);
    }
    return {raw,index:m.index,minutes};
  });
}
// Check the duration against its own approved option, then normalize only
// that fact for the existing strict money/claim validator. No title or
// unrelated content is supplied by this transformation.
function normalizeVerifiedDurationDraft(value,context){
  if(!context)return null;
  let text=String(value||"").normalize("NFKC");
  if(context.requiredTitles?.length){
    const seen=new Set();
    const pieces=text.split(/(\r?\n|[;；。])/u);
    for(let i=0;i<pieces.length;i+=2){
      const line=pieces[i],tokens=durationTokens(line);
      if(!tokens.length)continue;
      const named=context.requiredTitles.filter(p=>line.toLowerCase().includes(p.name.toLowerCase()));
      if(named.length!==1||tokens.length!==1||seen.has(named[0].name))return null;
      const expected=durationTokens(named[0].title);
      if(expected.length!==1||tokens[0].minutes!==expected[0].minutes)return null;
      seen.add(named[0].name);
      pieces[i]=line.replace(tokens[0].raw,expected[0].raw);
    }
    return seen.size===context.requiredTitles.length?pieces.join(""):null;
  }
  if(context.durationAnswer){
    const expected=durationTokens(context.durationAnswer),actual=durationTokens(text);
    if(expected.length!==1||actual.length!==1||actual[0].minutes!==expected[0].minutes)return null;
    return text.replace(actual[0].raw,expected[0].raw);
  }
  return null;
}

// Both treatment recovery and final wording must agree on the two clauses.
function splitPriceDurationQuestion(customerText,treatment=null,serviceAliases=[],language="zh"){
  const courtesy=/^(?:hi|hello|hey|hai|helo|嗨|哈咯|您好|你好|请问|請問|please|pls|thanks?|thank you|谢谢(?:你|您)?|謝謝(?:你|您)?|terima kasih|tolong)[\s.!?。！？，😊🙏~～]*$/iu;
  const clauses=String(customerText||"").normalize("NFKC")
    .split(/[，,;；。?？!！\n]+|(?:和|以及)|\b(?:and|dan)\b/iu).map(x=>x.trim()).filter(x=>x&&!courtesy.test(x));
  if(clauses.length!==2)return null;
  const enquiry=require("./customerEnquiryEvidence");
  const priceOnly=x=>/^(?:请问)?多少钱呢$/u.test(x)||/^(?:请问|請問)?(?:每个|每個|每次|一次|单次|單次)(?:疗程|療程|护理|護理)(?:大概|大约|大約)?(?:多少钱|多少錢|收费多少|收費多少)$/u.test(x)||enquiry.isStandalonePriceQuestion(x)||enquiry.isGenericChineseFeeQuestion(x)||
    enquiry.isGenericEnglishAmountQuestion(x)||/^(?:berapa|brapa|brp)\s+(?:caj|harga|kos)(?:\s+ya)?$/iu.test(x);
  const labels=treatment?[treatment,localizedPriceServiceName(treatment,language),
    ...serviceAliases.filter(a=>a?.officialService===treatment).map(a=>a.alias)]
    .filter(Boolean).map(x=>String(x).normalize("NFKC").toLowerCase().replace(/\s+/gu,"")):[];
  const knownLabel=x=>labels.includes(x.trim().toLowerCase().replace(/\s+/gu,""));
  const durationOnly=x=>{
    if(/^(?:how\s+long(?:\s+(?:does\s+it\s+take|is\s+(?:the\s+)?(?:treatment|session)))?|(?:what\s+is\s+the\s+)?(?:treatment|session)\s+duration|berapa\s+lama(?:\s+(?:rawatan|sesi))?|tempoh\s+rawatan)$/iu.test(x))return true;
    if(/^(?:大概|大约|大約)?(?:需要|要)?(?:多少时间|多少時間|多久|多长时间|多長時間)(?:完成)?$/u.test(x))return true;
    const match=x.match(/^(.*?)(?:多久(?:时间|時間)?|多长时间|多長時間)$/u);
    if(!match)return false;
    const prefix=match[1].trim().replace(/^(?:请问|請問|想问|想問|想了解|了解一下)\s*/u,"")
      .replace(/(?:大概|大约|大約|会|會|需要|要|需)+$/u,"").trim();
    if(!prefix||/^(?:做|护理|護理|疗程|療程|调理|調理|一次|单次|單次)$/u.test(prefix))return true;
    return knownLabel(prefix)||knownLabel(prefix.replace(/^(?:进行|進行|做|调|調)/u,""));
  };
  const priceText=clauses.find(priceOnly),durationText=clauses.find(durationOnly);
  if(!priceText||!durationText||priceText===durationText)return null;
  return {priceText,durationText};
}

// A verified quote can also answer a duration question when the selected
// offer has exact duration facts. Classify only a price + duration turn;
// any third question or unclear time-to-results / recovery question stays
// on the ordinary model correction and durable recovery path.
function verifiedPriceDurationContext({customerText,decision,promotions=[],services=[],serviceAliases=[],language="zh"}={}){
  const prices=decision?.prices;
  if(!decision?.treatment||!Array.isArray(prices)||!prices.length||
    !hasExplicitPriceRequest(customerText,{treatment:decision.treatment})||
    hasClinicalMediaRisk(customerText)||RECOVERY_OR_DOWNTIME_QUESTION.test(String(customerText||"")))return null;
  const question=splitPriceDurationQuestion(customerText,decision.treatment,serviceAliases,language);
  if(!question)return null;
  const {priceText}=question;
  const shared=verifiedSharedFacialOffer(promotions);
  if(shared?.services.includes(decision.treatment)&&prices.length===1&&prices[0].price===shared.price){
    const durationAnswer=comboDurationAnswer(shared.durationMinutes,language);
    return durationAnswer?{priceText,durationAnswer,requiredTitles:[]}:null;
  }
  const named=prices.every(p=>p.name!=="Main offer");
  if(named){
    // Exact current configured titles already carry the package-specific
    // duration; do not substitute a service's shorter standalone duration.
    if(!prices.every(p=>{const tokens=durationTokens(p.title);return tokens.length===1&&Number.isSafeInteger(tokens[0].minutes)&&tokens[0].minutes>0&&tokens[0].minutes<=720;}))return null;
    return {priceText,durationAnswer:null,requiredTitles:prices.map(p=>({name:p.name,title:localizedPricePackageTitle(p.title,String(language).toLowerCase())}))};
  }
  const durationAnswer=configuredDurationAnswer("疗程多久",services.find(s=>s.name===decision.treatment),language,prices);
  return durationAnswer?{priceText,durationAnswer,requiredTitles:[]}:null;
}

// A media/process question must not invalidate an independently approved quote.
// Recognize every clause before using the bounded configured-facts fallback.
// No promise of video delivery or invented procedure is made here.
function verifiedPriceMediaProcessContext({customerText,decision,services=[],language="zh",automatedFollowUp}={}){
  const text=String(customerText||"").normalize("NFKC").trim();
  if(!decision?.treatment||!decision.prices?.length||text.length>450||hasClinicalMediaRisk(text)||
    RECOVERY_OR_DOWNTIME_QUESTION.test(text))return null;
  const enquiry=require("./customerEnquiryEvidence");
  const offer=require("./currentOfferEnquiry");
  const clauses=text.split(/[，,;；。?？!！\n]+|(?:以及)|\b(?:and|dan)\b/iu).map(x=>x.trim()).filter(Boolean);
  const price=x=>enquiry.isStandalonePriceQuestion(x)||enquiry.isGenericChineseFeeQuestion(x)||
    enquiry.isGenericEnglishAmountQuestion(x)||offer.isGenericCurrentCommercialQuestion(x);
  const video=/^(?:(?:请问|請問|想问|想問|想看|我想看)\s*)?(?:有(?:没有|沒有)?(?:疗程|療程|护理|護理|过程|過程)?(?:视频|影片|視頻|短片)(?:吗|嗎|呢)?|(?:可以|能否|能不能)(?:看|发|發|分享)(?:一下|个|個)?(?:视频|視頻|影片)(?:吗|嗎)?|(?:do you have|is there|can i see|can you share|could you send) (?:a |the |any )?(?:treatment |procedure )?videos?|(?:ada|boleh tengok|boleh kongsi) video(?: rawatan)?)$/iu;
  const process=/^(?:(?:我)?想(?:先)?了解|请问|請問)?\s*(?:护理|護理|疗程|療程|调理|調理)?(?:过程|過程|流程)(?:是)?(?:怎样|怎樣|怎么样|怎麼樣|如何)(?:的|呢|吗|嗎)?$|^(?:怎么做|怎麼做|如何进行|如何進行|how (?:does it work|is it done)|what is the (?:treatment |procedure )?process|(?:bagaimana|apa) (?:cara|proses) rawatan)$/iu;
  const duration=/^(?:(?:请问|請問|大概|一般|做|护理|護理|疗程|療程|一次|需要|要|需)\s*){0,4}(?:多久|多长时间|多長時間)$|^(?:how long(?: does it take)?|(?:what is the )?(?:treatment|session) duration|berapa lama(?: rawatan| sesi)?|tempoh rawatan)$/iu;
  const priceParts=clauses.filter(price),videoParts=clauses.filter(x=>video.test(x)),processParts=clauses.filter(x=>process.test(x)),durationParts=clauses.filter(x=>duration.test(x));
  if(priceParts.length!==1||videoParts.length!==1||processParts.length>1||durationParts.length>1||
    priceParts.length+videoParts.length+processParts.length+durationParts.length!==clauses.length||
    clauses.length<2)return null;
  const locale=String(language||"zh").toLowerCase(),en=locale.startsWith("en"),ms=locale.startsWith("ms");
  const service=services.find(s=>s.name===decision.treatment);
  if(!service)return null;
  const answers=[];
  if(processParts.length)answers.push(en?"The practitioner can explain the specific treatment steps after assessing your needs.":ms?"Pengamal boleh menerangkan langkah penjagaan khusus selepas menilai keperluan anda.":"具体护理步骤需由中医师根据你的情况评估后说明。");
  if(durationParts.length){
    let answer=configuredDurationAnswer("疗程多久",service,language,decision.prices);
    // A trusted Chinese duration may include scope qualifications. Preserve
    // the complete configured value, not just its first elapsed-time token.
    const raw=String(service.duration||"").trim();
    if(!answer&&!en&&!ms&&decision.prices.length===1&&decision.prices[0].name==="Main offer"&&
      /^(?:约|約)?(?:\d{1,2}\s*(?:小时|小時))?(?:\d{1,2}\s*(?:分钟|分鐘))?[（(][^（）()\r\n]{1,120}[）)]$/u.test(raw)&&
      durationTokens(raw).length===1&&durationTokens(raw)[0].index<12&&durationTokens(raw)[0].minutes>0&&durationTokens(raw)[0].minutes<=720&&
      !/(?:RM|MYR|免费|免費|保证|保證|\d+次)/iu.test(raw))answer="目前配置的护理时间："+raw+"。";
    if(!answer)answer=en?"The exact duration needs confirmation from the centre.":ms?"Tempoh tepat perlu disahkan oleh pihak pusat.":"具体时长需由门店确认。";
    answers.push(answer);
  }
  // A service-specific follow-up asset is evidence of configured content,
  // not proof that it shows the actual procedure or is authorized for an
  // immediate send. Never substitute a general/default video.
  const hasVideo=[automatedFollowUp,...(Array.isArray(automatedFollowUp?.additionalSteps)?automatedFollowUp.additionalSteps:[])]
    .some(step=>Array.isArray(step?.serviceOverrides)&&step.serviceOverrides.some(entry=>
      entry?.serviceName===decision.treatment&&typeof entry.videoKey==="string"&&Boolean(entry.videoKey.trim())));
  answers.push(hasVideo
    ?en?"There is a treatment-related video configured for follow-up, but I cannot confirm it shows the full procedure."
      :ms?"Ada video berkaitan rawatan untuk susulan, tetapi saya tidak dapat mengesahkan ia menunjukkan keseluruhan proses."
      :"目前有相关护理视频供后续参考，但暂时无法确认是否包含完整护理流程哦。"
    :en?"I cannot confirm whether a treatment video is available at the moment.":ms?"Buat masa ini saya tidak dapat mengesahkan sama ada video rawatan tersedia.":"目前无法确认是否有可提供的疗程视频哦。");
  return {priceText:priceParts[0],answer:answers.join("\n\n")};
}

// Reuse the approved price scope; only split a complete, independently
// recognizable second question. Do not infer any clinical or sales authority.
function verifiedPriceGuidanceContext(customerText,language="zh"){
  const text=String(customerText||"").normalize("NFKC");
  if(hasClinicalMediaRisk(text))return null;
  const clauses=text.split(/[，,;；。?？!！\n]+|(?:和|以及)|\b(?:and|dan)\b/iu).map(x=>x.trim()).filter(Boolean);
  if(clauses.length!==2)return null;
  const evidence=require("./customerEnquiryEvidence");
  const priceOnly=x=>evidence.isStandalonePriceQuestion(x)||evidence.isGenericChineseFeeQuestion(x)||
    evidence.isGenericEnglishAmountQuestion(x)||/^(?:berapa|brapa|brp)\s+(?:caj|harga|kos)$/iu.test(x);
  const priceText=clauses.find(priceOnly),other=clauses.find(x=>x!==priceText);
  if(!priceText||!other)return null;
  const session=/^(?:(?:要|需要|通常|大概|一般)*\s*(?:做)?\s*(?:几|幾|多少)\s*次(?:呢|呀|吗|嗎)?|how many (?:sessions|treatments)(?: (?:do i need|are needed))?|berapa (?:kali|sesi)(?: perlu)?)$/iu;
  const effectiveness=/^(?:效果(?:好不好|好吗|好嗎|如何|怎么样|怎麼樣)|(?:真的)?有效(?:吗|嗎)?|is it effective|does it work|how effective is it|berkesan tak|adakah ia berkesan)$/iu;
  if(session.test(other))return {priceText,answer:safeNonPriceExplanation(other,"",language)};
  if(effectiveness.test(other)){
    const locale=String(language).toLowerCase();
    return {priceText,answer:locale.startsWith("en")?"Results vary by individual; the practitioner can assess suitability and explain realistic expectations.":locale.startsWith("ms")?"Hasil berbeza mengikut individu; pengamal boleh menilai kesesuaian dan menerangkan jangkaan yang realistik.":"效果因人而异，中医师可以先评估是否适合，再说明合理的护理预期。"};
  }
  return null;
}

// Match complete MYR amounts, not a substring of another amount. This only
// identifies a quoted fact AFTER independent commercial authorization.
// Recheck the exact approved amounts and package conditions using the
// currently loaded configuration. No I/O and no new pricing authority.
function revalidateEngagedPriceDecision({decision,promotions,customerText,conversationHistory,now=Date.now()}={}){
  if(decision?.source!=="customer_engaged_single_offer" || !decision.prices?.length)return false;
  const active=getActivePromotions(promotions,new Date(now)).filter(p=>
    p.linkedService===decision.treatment && p.sendOnPriceQuery===true);
  if(active.length!==1)return false;
  const latest=verifiedPricesForService(decision.treatment,promotions,customerText,conversationHistory,{
    clarifiedPriceService:decision.clarifiedPriceService||decision.treatment,allowTextOnlyOffers:true,now});
  if(!latest || latest.length!==decision.prices.length)return false;
  return decision.prices.every(p=>latest.some(q=>q.name===p.name && q.price===p.price &&
    q.afterVoucher===p.afterVoucher && q.sessionsIncluded===p.sessionsIncluded &&
    String(q.title||"")===String(p.title||"")));
}

function containsApprovedPriceAmount(reply,decision){
  if(!decision)return false;
  const amounts=new Set([...(Array.isArray(decision.prices)?decision.prices:[]).map(item=>item?.price),
    decision.servicePrice].filter(value=>/^RM[1-9]\d{0,5}$/u.test(String(value||""))).map(value=>Number(value.slice(2))));
  return scanMyrAmounts(reply).some(claim=>amounts.has(claim.amount));
}

function configuredDurationAnswer(customerText,service,language,prices){
 const q=String(customerText||"");
 if(!/(?:疗程多久|療程多久|护理多久|護理多久|做多久|一次多久|需要多久|需要多长时间|需要多長時間|疗程时间|療程時間|\b(?:how long|duration|berapa lama|tempoh rawatan)\b)/iu.test(q)||
   /(?:恢复|恢復|修复|修復|多久见效|多久見效|downtime|recover|results?|pemulihan)/iu.test(q)||
   !service||!Array.isArray(prices)||prices.some(p=>p.name!=="Main offer"))return "";
 // Only exact, unqualified configured durations can be localized here.
 // Package-specific, promotional or qualified durations stay on their
 // existing verified copy path rather than being reinterpreted.
 const raw=String(service.duration||"").trim();
 // Preserve the complete, specifically configured first-trial scope. Do
 // not silently convert a package duration to a standalone treatment time.
 const qualified=raw.match(/^(约|約)?(\d{1,2})小时(\d{1,2})分钟[（(]仅当前首次体验整套预约，包含赠送的艾灸桶护理；非单独[^（）()\r\n]{1,30}疗程时长[）)]$/u);
 if(qualified&&prices.length===1&&Number(qualified[2])<=12&&Number(qualified[3])<60){
   const hr=Number(qualified[2]),min=Number(qualified[3]);
   if(hr*60+min>0&&hr*60+min<=720){
     if(String(language).startsWith("en"))return "The current first-trial appointment takes "+(qualified[1]?"about ":"")+hr+" hour"+(hr!==1?"s":"")+" "+min+" minutes, including the complimentary moxibustion barrel care; this is not the standalone treatment duration.";
     if(String(language).startsWith("ms"))return "Keseluruhan temu janji percubaan pertama semasa mengambil masa "+(qualified[1]?"kira-kira ":"")+hr+" jam "+min+" minit, termasuk penjagaan tong moksibusi percuma; ini bukan tempoh rawatan tunggal.";
     return "这项护理的时间"+raw+"。";
   }
 }
 const m=raw.match(/^(约|約)?(?:(\d{1,2})\s*(?:小时|小時))?(?:(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?\s*(?:分钟|分鐘))?$/u);
 if(!m||(!m[2]&&!m[3])||m[4]&&m[2])return "";
 const hr=Number(m[2]||0),min=Number(m[3]||0),end=m[4]?Number(m[4]):null;
 if(hr>12||min>180||end!==null&&(end<min||end>180))return "";
 const en=String(language).startsWith("en"),ms=String(language).startsWith("ms");
 const amount=en?[hr?hr+" hour"+(hr!==1?"s":""):"",min?(end!==null?min+"–"+end:min)+" minutes":""].filter(Boolean).join(" "):
  ms?[hr?hr+" jam":"",min?(end!==null?min+"–"+end:min)+" minit":""].filter(Boolean).join(" "):raw;
 return en?"The configured treatment duration is "+(m[1]?"about ":"")+amount+".":ms?"Tempoh rawatan "+(m[1]?"kira-kira ":"ialah ")+amount+".":"这项护理的时间"+amount+"。";
}
// A narrow social fallback, not an intent or silence rule. Use only when a
// mandatory commercial cleanup left no useful text. Never infer agreement
// to book/pay, reopen sales, opt in, or suppress a legitimate enquiry.
function acknowledgementAfterCommercialCleanup(customerText,language="zh"){
  const text=String(customerText||"").normalize("NFKC").trim();
  if(!/^(?:哦+|噢+|嗯+|好(?:的|哦)?|明白了|了解了|谢谢|謝謝|ok(?:ay)?|noted|i see|got it|thanks|thank you|baik|faham|terima kasih)[。.!！~～\s😊☺️👍🙏]*$/iu.test(text))return "";
  const locale=String(language||"zh").toLowerCase();
  return locale.startsWith("ms")?"Baik 😊":locale.startsWith("en")?"Of course 😊":"好的哦 😊";
}
function safeNonPriceExplanation(customerText, original, language, service=null,prices=[],strictClaims=false,repairPriceOnly=false) {
  const recovery = recoveryPeriodGuidance(customerText, language);
  if (recovery) return recovery;
  const duration=configuredDurationAnswer(customerText,service,language,prices);
  if(duration)return duration;
  if (!SESSION_OR_DURATION_QUESTION.test(String(customerText || ""))) {
    return nonPriceExplanation(original,{strictClaims,repairPriceOnly});
  }
  const locale = String(language || "zh").toLowerCase();
  if (locale.startsWith("ms")) {
    return "Bilangan sesi atau tempoh rawatan bergantung pada keadaan individu dan perlu dinilai oleh pengamal terlebih dahulu.";
  }
  if (locale.startsWith("en")) {
    return "The number of sessions or treatment duration depends on your individual needs and should be assessed by the practitioner.";
  }
  return "具体做几次需要中医师评估后确认，护理时间也会根据个人情况而有所不同。";
}

// Preserve a complete, simple AI-authored quote when all its commercial
// claims can be verified locally. More elaborate wording, additional terms,
// unsupported clinical claims or missing conditions use the existing formatter.
// This is a text validation step, not another intent classifier.
// An explicit number of quoted options must match the approved list.
function hasMismatchedPackageQuantity(reply,prices){
  const count=Array.isArray(prices)?prices.length:0;
  const value=String(reply||"").normalize("NFKC").toLowerCase();
  const words={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,both:2,
    satu:1,dua:2,tiga:3,empat:4,lima:5,enam:6,tujuh:7,lapan:8,sembilan:9,sepuluh:10,
    一:1,两:2,兩:2,二:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10};
  const patterns=[
    /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|both)\s+(?:(?:available|current|different|promotional)\s+)?(?:packages?|options?)\b/gu,
    /\b(\d+|satu|dua|tiga|empat|lima|enam|tujuh|lapan|sembilan|sepuluh)\s+(?:pakej|pilihan)\b/gu,
    /(\d+|[一两兩二三四五六七八九十])\s*(?:个|個|项|項|种|種|款|套)?\s*(?:配套|套餐|选项|選項)/gu
  ];
  return patterns.some(pattern=>[...value.matchAll(pattern)].some(match=>{
    const word=match[1];
    return (Object.hasOwn(words,word)?words[word]:Number(word))!==count;
  }));
}
const VERIFIED_QUOTE_CONNECTORS=/(?:亲爱的|親愛的|您好|你好|是的|好的|我们|我們|目前|现在|現在|首次体验|首次體驗|初次体验|初次體驗|体验优惠价|體驗優惠價|体验价|體驗價|优惠价|優惠價|价格|價格|价钱|價錢|只需|仅需|僅需|以下|有两个|有兩個|两个|兩個|配套|套餐|优惠|優惠|的|是|为|為|哦|呀|呢|啦|哈|first\s*trial|percubaan pertama|\b(?:hi|hello|dear|yes|of course|currently|now|our|the|for|is|are|at|only|price|prices|package|packages|options|promotional|promo|harga|promosi|pakej|pilihan|untuk|ialah|adalah|semasa|hanya|ya|awak|anda|kami)\b)/giu;
function preserveVerifiedModelQuote({reply,treatment,prices,firstTrialQuote}={}) {
  const original=String(reply||"").trim();
  if (!original || original.length>400 || !prices?.length ||
      hasClinicalMediaRisk(original) || MEDIA_SEND_PROMISE.test(original) ||
      hasMismatchedPackageQuantity(original,prices)) return null;
  const normalized=normalizeMoneyText(original);
  const amounts=scanMyrAmounts(normalized);
  if(amounts.length!==prices.length ||
     !normalized.includes(treatment.normalize("NFKC"))) return null;
  let residual=normalized.replace(treatment.normalize("NFKC")," ");
  // A package quotation must name each approved option next to its exact
  // amount. Do not retain a menu just because the numeric set matches.
  if(prices.length===1 && prices[0].name==="Main offer"){
    if(amounts[0].amount===null || "RM"+amounts[0].amount!==prices[0].price || prices[0].afterVoucher)return null;
    residual=residual.replace(amounts[0].raw," ");
  }else{
    if(prices.some(p=>p.name==="Main offer" || p.afterVoucher))return null;
    const lines=normalized.split(/\n+/u);
    for(const p of prices){
      const name=p.name.normalize("NFKC");
      const matches=lines.filter(line=>line.includes(name));
      if(matches.length!==1)return null;
      const line=matches[0];
      if(prices.filter(other=>line.includes(other.name.normalize("NFKC"))).length!==1)return null;
      const money=scanMyrAmounts(line);
      if(money.length!==1 || money[0].amount===null || "RM"+money[0].amount!==p.price)return null;
      residual=residual.replace(name," ").replace(money[0].raw," ");
    }
  }
  // Preserve natural connectors around verified facts. Unverified gifts,
  // deadlines, session counts, efficacy claims and voucher terms fall back
  // to the configured formatter rather than being released unchecked.
  const trial=/(?:first\s*trial|首次体验|首次體驗|初次体验|初次體驗|体验优惠价|體驗優惠價|percubaan pertama)/iu.test(normalized);
  if(firstTrialQuote!==trial) return null;
  residual=residual.replace(/[\p{P}\p{S}\s]/gu," ").replace(VERIFIED_QUOTE_CONNECTORS,"").trim();
  if(residual)return null;
  return original;
}

// Customer clinical risk is evaluated separately and never relaxed. For
// outgoing quotes, this exact neutral choice clause makes no suitability
// assertion about any treatment or customer.
const neutralPackageChoiceLine=/^(?:你可以看看哪个配套比较适合你|您可以看看哪个配套比较适合您|you can see which package suits you|anda boleh lihat pakej yang sesuai)[\s\p{P}\p{S}]*$/iu;
// A named-package quote may paraphrase verified facts, not introduce new
// promises. Reuse the money parser and configured package identities; do not
// compare the entire reply to the formatter or authorize a new package.
function preserveVerifiedPackageQuote({reply,decision,promotions=[],language="zh",firstTrialQuote=false,now=Date.now(),durationContext=null}={}){
  const original=String(reply||"").trim(),prices=decision?.prices||[];
  if(!original||original.length>600||!prices.length||prices.length>4||
    prices.some(p=>p.name==="Main offer"||p.sessionsIncluded!=null)||
    MEDIA_SEND_PROMISE.test(original)||hasUnsupportedOutcomePromise(original)||
    hasComplimentaryPriceClaim(original)||
    hasMismatchedPackageQuantity(original,prices)||/[?？]/u.test(original))return null;
  const substantive=original.split(/\r?\n|[;；。]/u).map(x=>x.trim())
    .filter(line=>!neutralPackageChoiceLine.test(line)).join("\n");
  if(hasClinicalMediaRisk(substantive))return null;
  const campaigns=getActivePromotions(promotions,new Date(now)).filter(p=>p.linkedService===decision.treatment&&p.sendOnPriceQuery===true);
  if(campaigns.length!==1)return null;
  const options=promotionPackages(campaigns[0]);
  const text=normalizeMoneyText(original),display=localizedPriceServiceName(decision.treatment,language);
  if(!text.includes(normalizeMoneyText(display))&&!text.includes(normalizeMoneyText(decision.treatment)))return null;
  const trial=/(?:first\s*trial|首次体验|首次體驗|初次体验|初次體驗|体验优惠价|體驗優惠價|percubaan pertama)/iu.test(text);
  if(Boolean(firstTrialQuote)!==trial)return null;
  const lines=text.split(/\r?\n|[;；。]/u).map(x=>x.trim()).filter(Boolean);
  const seen=new Set();
  for(const line of lines){
    const claims=monetaryClaims(line);
    const named=prices.filter(p=>line.includes(normalizeMoneyText(p.name)));
    let residual=line;
    if(claims.length){
      if(named.length!==1||seen.has(named[0].name))return null;
      const p=named[0],option=options.find(q=>q.name===p.name),facts=configuredPackageMoney(option);
      if(!facts||"RM"+facts.offer!==p.price||facts.afterVoucher!==Boolean(p.afterVoucher)||
        !verifyPackageMoney(line,facts))return null;
      const paid=claims.filter(c=>c.role==="offer");
      if(paid.length!==1||paid[0].afterVoucher!==facts.afterVoucher||
        new Set(claims.map(c=>c.role)).size!==claims.length)return null;
      const title=normalizeMoneyText(localizedPricePackageTitle(p.title||"",String(language).toLowerCase()));
      const originalTitle=normalizeMoneyText(p.title||"");
      const titleMatch=[title,originalTitle].find(v=>v&&line.includes(v));
      // A price+duration answer may state the independently verified duration
      // without repeating a marketing title. Explicit package menus still
      // require their configured descriptions.
      if(p.title&&(decision.type==="package_options"||decision.source==="numbered_price_menu")&&!titleMatch)return null;
      if(titleMatch)residual=residual.replace(titleMatch," ");
      else if(durationContext?.requiredTitles?.length){
        const expected=durationContext.requiredTitles.find(q=>q.name===p.name),tokens=durationTokens(line);
        if(!expected||tokens.length!==1||tokens[0].minutes!==durationTokens(expected.title)[0]?.minutes)return null;
        residual=residual.replace(tokens[0].raw," ");
      }
      residual=residual.replace(normalizeMoneyText(p.name)," ");
      for(const claim of claims)residual=residual.replace(claim.raw," ");
      // Remove role labels only on a verified priced line. Unknown claims,
      // gifts, eligibility, expiry, duration or quantities remain residual.
      residual=residual.replace(/(?:使用|用了|扣除|优惠券后|優惠券後|优惠后|優惠後|优惠券|優惠券|折扣券|抵用券|原价|原價|正常价|正常價|之后|之後|后|後|\b(?:after|applying|using|the|voucher|coupon|original|normal|regular|discount|baucar|selepas|guna|asal|biasa)\b)/giu," ");
      seen.add(p.name);
    }else if(named.length)return null;
    residual=residual.replaceAll(normalizeMoneyText(display)," ").replaceAll(normalizeMoneyText(decision.treatment)," ");
    // Existing quote connectors and a narrowly bounded neutral closing
    // invite are wording only, not a promise of suitability or availability.
    if(neutralPackageChoiceLine.test(residual.trim()))continue;
    if(residual.replace(/[\p{P}\p{S}\s]/gu," ").replace(VERIFIED_QUOTE_CONNECTORS,"").trim())return null;
  }
  return seen.size===prices.length?original:null;
}

// Preserve a bounded multi-service quote only when every line independently
// passes the same fact validator as a single quote. No inferred price, voucher
// condition, combined package or treatment identity can be added by the model.
function preserveVerifiedTwoTreatmentDraft({reply,quote,customerText,promotions,conversationHistory,services=[],serviceAliases=[],now=Date.now()}={}){
  if(quote?.source!=="verified_two_separate_treatments" ||
     !Array.isArray(quote.prices) || quote.prices.length!==2 ||
     new Set(quote.prices.map(p=>p.treatment)).size!==2 ||
     hasSeparateNonPriceEnquiry(customerText) || hasClinicalMediaRisk(customerText))return null;
  const value=String(reply||"");
  if(!value.trim() || value.length>400)return null;
  const normalized=normalizeMoneyText(value);
  if(scanMyrAmounts(normalized).length!==2)return null;
  // Only split at genuine clause separators, not decimal points or grouped
  // monetary commas. Each price must remain paired with one configured service.
  const candidates=serviceCandidates(services.length?services:quote.prices.map(p=>({name:p.treatment})),serviceAliases);
  const parts=normalized.split(/\r?\n|[;；。！!?？]|(?<!\d)[,，]|[,，](?!\d)|\b(?:and|dan)\b|以及|还有|還有|而|(?<=\d)\.(?!\d)/giu)
    .map(part=>part.trim()).filter(Boolean);
  const monetary=parts.filter(part=>scanMyrAmounts(part).length);
  if(monetary.length!==2)return null;
  const nonFact=/^(?:(?:hi|hello|dear|yes|of course|sure|here are (?:the )?(?:prices|offers)(?: for (?:both|the two) (?:separate )?treatments)?|these are (?:separate|individual) (?:prices|offers|treatment offers)|both prices are separate|not a (?:combo|combination) (?:package|offer)|hai|baik|boleh|harga (?:untuk )?(?:kedua-dua )?rawatan(?: berasingan)?|ini harga (?:rawatan )?berasingan|bukan pakej gabungan|您好|你好|亲爱的|親愛的|好的|可以的|当然可以|當然可以|两项(?:护理|療程|疗程|護理)?(?:分开|分開|各自)的?价格|兩項(?:護理|療程)?(?:分開|各自)的?價格|以上是(?:两项|兩項)?(?:分开|分開|各自)的?优惠|不是组合配套|不是組合配套)[\s\p{P}\p{S}]*|[\s\p{P}\p{S}]+)$/iu;
  if(parts.some(part=>!scanMyrAmounts(part).length&&!nonFact.test(part)))return null;
  const used=new Set();
  for(const entry of quote.prices){
    if(!["first_trial","current_offer"].includes(entry.label))return null;
    const verified=verifiedPricesForService(entry.treatment,promotions,customerText,conversationHistory,
      {allowTextOnlyOffers:true,now});
    if(verified?.length!==1 || verified[0].afterVoucher ||
       verified[0].price!==entry.amount || verified[0].sessionsIncluded>1)return null;
    const candidate=candidates.find(item=>item.name===entry.treatment);
    if(!candidate)return null;
    const matches=monetary.filter(part=>{
      const names=findServicesInText(part,candidates);
      return names.length===1&&names[0]===entry.treatment;
    });
    if(matches.length!==1||used.has(matches[0]))return null;
    // Replace a single unambiguous configured alias only for validation;
    // return the untouched original wording if all facts are approved.
    const part=matches[0];
    const terms=candidate.terms.map(item=>item.value.normalize("NFKC")).sort((a,b)=>b.length-a.length);
    let canonical=null;
    for(const term of terms){
      const escaped=term.replace(/[.*+?^$(){}|[\]\\]/gu,"\\$&");
      const pattern=new RegExp((/^[a-z0-9]/iu.test(term)?"(?<![a-z0-9])":"")+escaped+
        (/[a-z0-9]$/iu.test(term)?"(?![a-z0-9])":""),"iu");
      if(pattern.test(part)){
        canonical=part.replace(pattern,()=>entry.treatment);
        break;
      }
    }
    if(!canonical || !preserveVerifiedModelQuote({reply:canonical,treatment:entry.treatment,
      prices:[{name:"Main offer",price:entry.amount}],firstTrialQuote:entry.label==="first_trial"}))return null;
    used.add(part);
  }
  return value;
}

// If Gemini ignores an already verified price question, reply using active
// configured package prices. Do not depend on optional images being sent: the
// WhatsApp RM0 gate may suppress media while still allowing the text answer.
// Display labels only: canonical service identifiers remain unchanged for
// promotion lookup, quote validation, and media authorization.
function localizedPriceServiceName(name,locale){
  const lang=String(locale||"").toLowerCase();
  const names={
    "骨盆调理":["Pelvic treatment","rawatan pelvis"],
    "脉冲波调理":["Pulse Wave treatment","rawatan Pulse Wave"],
    "3D 小颜术":["3D Facial Contouring","rawatan kontur wajah 3D"],
    "9D 逆龄抗衰":["9D Anti-Ageing Treatment","rawatan antipenuaan 9D"],
    "3D + 9D 组合":["3D + 9D combination","gabungan 3D + 9D"],
    "徒手体态调理":["manual posture treatment","rawatan postur manual"],
    "产后调理":["postnatal care","penjagaan selepas bersalin"],
  };
  return names[name]?.[lang.startsWith("en")?0:lang.startsWith("ms")?1:-1] || name;
}
function localizedPricePackageTitle(title,locale){
  const value=String(title||"");
  if(!/^(?:en|ms)/i.test(locale))return value;
  const ms=locale.startsWith("ms");
  return value
    .replace(/尊享护理配套/g,ms?"Pakej penjagaan premium":"Premium Care Package")
    .replace(/女性护理配套/g,ms?"Pakej penjagaan wanita":"Women's Care Package")
    .replace(/(\d+)小时(\d+)分钟/g,(_,h,m)=>ms?h+" jam "+m+" minit":h+"h "+m+"min")
    .replace(/(\d+)小时/g,(_,h)=>ms?h+" jam":h+"h")
    .replace(/(\d+)分钟/g,(_,m)=>ms?m+" minit":m+"min");
}
function verifiedPendingPriceAcknowledgment(reply,treatment,language="zh"){
  const text=String(reply||"").trim();
  if(!treatment||!isSafeUnquotedReply(text)||text.length>240||/[?？]/u.test(text))return false;
  const display=localizedPriceServiceName(treatment,language);
  const service=[treatment,display].find(name=>text.includes(name));
  if(!service)return false;
  const rest=text.replace(service," ").replace(/[😊🙂🙏☺️]/gu,"").trim();
  // Only a bounded pending-price acknowledgment, not an arbitrary draft
  // containing the words "price" and "confirm".
  const patterns=[
    /^(?:的)?(?:最新|目前的|当前的)?(?:价格|價格|价钱|價錢|收费|收費)(?:我(?:会|會|可以|先)?帮你(?:跟|向)?门店|需要(?:由)?门店(?:帮你)?|还需要(?:跟|由)?门店)(?:再)?(?:确认|確認|核实|核實|核对|核對)(?:一下)?(?:哦|呀|呢|喔|的)?[。！!]?$/u,
    /^(?:the\s+)?(?:current\s+)?(?:price|cost)\s+(?:for\s+)?(?:still\s+)?(?:needs?\s+to\s+be\s+(?:checked|confirmed)|(?:will|must)\s+be\s+(?:checked|confirmed))(?:\s+(?:with|by)\s+(?:our\s+|the\s+)?(?:clinic|centre|center|team))?[.!]?$/iu,
    /^(?:harga\s+(?:terkini\s+)?(?:untuk\s+)?)?(?:perlu|masih perlu)\s+(?:disemak|disahkan)\s+(?:oleh|dengan)\s+pihak\s+pusat(?:\s+dahulu)?(?:\s+ya)?[.!]?$/iu,
    /^(?:i|we)\s*(?:'ll|will|can|need to|would need to)\s+(?:check|confirm|verify)\s+(?:the\s+)?(?:current\s+)?(?:price|cost)\s*(?:for|of)?\s*(?:with\s+(?:our\s+|the\s+)?(?:clinic|centre|center|team))?(?:\s+(?:first|for you))?[.!]?$/iu,
    /^(?:saya|kami)\s+(?:akan|boleh|perlu)\s+(?:semak|sahkan)\s+(?:harga|kos)(?:\s+terkini)?(?:\s+untuk)?\s*(?:dengan\s+pihak\s+pusat)?(?:\s+(?:dahulu|ya))?[.!]?$/iu
  ];
  return patterns.some(pattern=>pattern.test(rest.replace(/\s+/gu," ").trim()));
}

function ensureVerifiedPriceReply({
  customerText, reply, treatment, clarifiedPriceService = null,
  verifiedNumberedSelection = null, verifiedShadowPriceService = null,
  pricingDecision = undefined,
  priceRequested = false, priceOnlyResponse = false,
  services = [], serviceAliases = [], promotions = [],
  resultMedia = [], conversationHistory = [], language = "zh",
  allowContinuedPriceContext = false, preserveNaturalReply = false,
  verifiedTwoTreatmentQuote = null, aiFirstReplyAuthority = false, now = Date.now(),
  complimentaryAssessmentExperienceEnabled = clinicConfig.automatedFollowUp?.complimentaryAssessmentExperienceEnabled === true,
  allowOfferEnquiries = false, establishedPricingContext = undefined,
} = {}) {
  const original = String(reply || "").trim();
  // The final formatter must honor the same future-consent veto as approval,
  // even if an earlier model flag or stale candidate reaches this boundary.
  if ((aiFirstReplyAuthority || pricingDecision !== undefined) && hasFuturePromotionPermissionWithoutPrice(customerText)) {
    pricingDecision=null;
    priceRequested=false;
    verifiedNumberedSelection=null;
    verifiedShadowPriceService=null;
    verifiedTwoTreatmentQuote=null;
  }
  // The clinic explicitly offers the introductory assessment + experience
  // free of charge. A normal service price fallback must never turn this
  // administrative question into a "please confirm the fee" response.
  if (isComplimentaryAssessmentFeeQuestion(
    customerText,
    complimentaryAssessmentExperienceEnabled,
    conversationHistory
  )) {
    const verifiedFee = complimentaryAssessmentFeeReply(language);
    // Only preserve a bounded affirmative assessment-only statement: no
    // extra claims about paid treatment, sessions, offers or booking.
    if(aiFirstReplyAuthority && verifiedComplimentaryAssessmentDraft(original,language))
      return {reply:original,restored:false};
    return { reply: verifiedFee, restored: !preserveNaturalReply || original !== verifiedFee };
  }
  if(preserveNaturalReply && verifiedTwoTreatmentQuote?.source==="verified_two_separate_treatments"){
    const natural=preserveVerifiedTwoTreatmentDraft({reply,quote:verifiedTwoTreatmentQuote,
      customerText,promotions,conversationHistory,services,serviceAliases,now});
    const localized=verifiedTwoTreatmentQuote.prices.reduce((value,item)=>value.replaceAll(item.treatment,localizedPriceServiceName(item.treatment,language)),natural ?? verifiedTwoTreatmentQuote.reply);
    return {reply:localized,
      restored:natural===null,verifiedQuote:true};
  }
  const aiLed = pricingDecision !== undefined;
  // In enabled mode the same independently verified decision drives text and
  // images. No price decision must not leave an invented quote or a promise to
  // send promotion media in the AI text.
  if (aiLed && (!pricingDecision || pricingDecision.treatment !== treatment)) {
    // The numbered menu itself verifies a treatment, but a missing or
    // conflicting active price must never leave a placeholder unfulfilled or
    // ask which treatment the customer chose again.
    const knownContext=aiFirstReplyAuthority && allowContinuedPriceContext &&
      priceRequested && !pricingDecision
      ? establishedPricingContext===undefined
        ? require("./aiPricingIntentDecision").resolveEngagedSingleServiceContext({
          customerText,conversationHistory,services,serviceAliases,promotions,
          complimentaryAssessmentExperienceEnabled,now,
        }) : establishedPricingContext
      : null;
    const numbered=verifiedNumberedSelection && verifiedNumberedSelection===treatment;
    const knownTreatment=numbered ? treatment
      : knownContext && !knownContext.clinicalHistory ? knownContext.treatment : null;
    if (knownTreatment) {
      const locale = String(language || "").toLowerCase();
      const display=localizedPriceServiceName(knownTreatment,locale);
      const fallback=locale.startsWith("ms")
          ? `Harga terkini untuk ${display} perlu disahkan oleh pihak pusat dahulu ya 😊`
          : locale.startsWith("en")
            ? `Our centre needs to confirm the current price for ${display} 😊`
            : `${knownTreatment} 的最新价格需要由门店帮你确认哦 😊`;
      // Acknowledgment of missing information is not evidence staff already
      // checked it. Preserve only an explicitly pending, safe acknowledgment.
      const pending=!numbered && preserveNaturalReply &&
        verifiedPendingPriceAcknowledgment(original,knownTreatment,locale);
      return {reply:pending?original:fallback,restored:!pending,
        ...(!numbered?{unresolvedPriceTreatment:knownTreatment}:{})};
    }
    // Non-price service replies must remain intact. Only remove a genuinely
    // unsolicited numeric price or a promise of promotional media that may
    // never pass the provider's separate delivery checks.
    const mediaPromise = MEDIA_SEND_PROMISE.test(original);
    const unsolicitedAmount = hasTreatmentPriceContent(original) && !(aiFirstReplyAuthority && isSafeUnquotedReply(original));
    const verifiedFreeInvitation = aiFirstReplyAuthority &&
      hasOnlyVerifiedComplimentaryAssessmentClaims(original,language,
        complimentaryAssessmentExperienceEnabled===true);
    const unverifiedFree = aiFirstReplyAuthority && hasComplimentaryPriceClaim(original) && !verifiedFreeInvitation;
    if (!priceRequested && !mediaPromise && !unsolicitedAmount && !unverifiedFree) {
      return { reply: original, restored: false };
    }
    const needsFactualCorrection = Boolean(recoveryPeriodGuidance(customerText,language)) ||
      SESSION_OR_DURATION_QUESTION.test(String(customerText||"")) ||
      hasClinicalMediaRisk(customerText) || hasClinicalMediaRisk(original) || hasUnsupportedOutcomePromise(original);
    // Do not retain unsupported complimentary claims in the fallback prose.
    // A standalone price question needs a price or a focused clarification,
    // not an unrelated booking invitation salvaged from the AI draft.
    const promotionQuestion=allowOfferEnquiries===true&&priceRequested&&
      require("./currentOfferEnquiry").isGenericCurrentPromotionQuestion(customerText);
    const commercialClarification=allowOfferEnquiries===true&&priceRequested&&
      (require("./currentOfferEnquiry").isGenericCurrentCommercialQuestion(customerText)||
       require("./currentOfferEnquiry").isBroadCommercialQuestion(customerText)||
       require("./currentOfferEnquiry").isMultipleTreatmentCommercialQuestion({customerText,services,serviceAliases}));
    const standalonePrice = commercialClarification || (priceRequested && isStandalonePriceQuestion(customerText) &&
      hasExplicitPriceRequest(customerText));
    // Preserve a bounded, already relevant clarification in AI-first mode.
    // Do not classify a booking invitation or a mixed sales pitch as optional.
    const focusedClarification = standalonePrice && !commercialClarification && /^(?:请问|請問|想问|想問|想了解|你想|您想|which|what|harga|rawatan|pakej)[^\n。！？!?]{0,100}[?？](?:\s*(?:我(?:可以)?帮你确认|我(?:可以)?幫你確認|I can help (?:you )?check|Saya boleh bantu semak))?[\s😊☺️。.!！]*$/iu.test(original) &&
      /(?:哪(?:一)?(?:项|項|种|種|个|個)?|什么|什麼|which|what|mana|apa)/iu.test(original) &&
      /(?:护理|護理|疗程|療程|配套|套餐|treatment|package|rawatan|pakej)/iu.test(original) &&
      !/(?:预约|預約|周末|週末|平时|平時|过来|過來|几时|幾時|booking|appointment|weekdays?|weekends?|book|temujanji|hujung minggu|tempah)/iu.test(original);
    if(commercialClarification&&aiFirstReplyAuthority&&!needsFactualCorrection&&!unverifiedFree&&!mediaPromise&&!unsolicitedAmount&&
      require("./currentOfferEnquiry").isCurrentPromotionClarification(original)&&isSafeUnquotedReply(original))
      return {reply:original,restored:false};
    const safeText = safeNonPriceExplanation(customerText, standalonePrice ? "" : original, language,null,[],aiFirstReplyAuthority);
    // Only independently generated recovery/session guidance may survive a
    // later rejected-price fallback. Never reinsert arbitrary model prose.
    const verifiedNonPriceGuidance = aiFirstReplyAuthority &&
      (recoveryPeriodGuidance(customerText,language) ||
        (SESSION_OR_DURATION_QUESTION.test(String(customerText||"")) &&
          safeNonPriceExplanation(customerText,"",language,null,[],true))) || "";
    const locale = String(language || "").toLowerCase();
    if (!priceRequested) {
      const fallback = locale.startsWith("ms") ? "Boleh saya bantu terangkan rawatan ini 😊"
        : locale.startsWith("en") ? "I can help explain this treatment 😊"
          : "我可以先帮你介绍这项疗程哦 😊";
      const acknowledgement = aiFirstReplyAuthority &&
        acknowledgementAfterCommercialCleanup(customerText,language);
      // A commercial cleanup may retain a complete, independently safe excerpt
      // of the model's own answer. This is deletion only, not new scripted
      // wording. Never mark generated factual guidance or a fallback as authored.
      const retainedModelText = aiFirstReplyAuthority && !needsFactualCorrection &&
        !verifiedNonPriceGuidance && !hasExplicitPriceRequest(customerText) &&
        !require("./customerEnquiryEvidence").hasExplicitPackageOptionsRequest(customerText) &&
        !require("./currentOfferEnquiry").isCurrentOfferEnquiry(customerText) &&
        safeText && safeText !== original && isSafeUnquotedReply(safeText) &&
        safeText === nonPriceExplanation(original,{strictClaims:true}) &&
        // Keep only a complete unchanged prefix and drop self-contained
        // trailing commercial clauses. Never stitch text across a deleted
        // condition, or turn an incomplete dependent fragment into an answer.
        original.startsWith(safeText) && original.length>safeText.length &&
        (original.slice(safeText.length).startsWith("\n") ||
          /[。！？!?]$/u.test(safeText) || /\.\s/u.test(original.slice(safeText.length-1,safeText.length+1))) &&
        /[。.!！？?][\s\p{S}\uFE0F]*$/u.test(safeText) &&
        !/^(?:因此|所以|不过|不過|但是|这样|這樣|以上|这个|這個|that is why|therefore|however|but|so|this means|for this offer|jadi|oleh itu|namun|tetapi)\b/iu.test(safeText) &&
        original.slice(safeText.length).split(/\n+|(?<=[。！？!?])\s*|(?<=\.)\s+/u).map(line=>line.trim()).filter(Boolean).every(line=>
          (hasTreatmentPriceContent(line)||hasComplimentaryPriceClaim(line)||MEDIA_SEND_PROMISE.test(line)) &&
          !hasClinicalMediaRisk(line)&&!hasUnsupportedOutcomePromise(line));
      return { reply: safeText || acknowledgement || fallback, restored: true, verifiedNonPriceGuidance,
        // Diagnostic codes only, never retain customer/model text in logs.
        commercialCleanupReasons:[
          ...(mediaPromise?["media_promise"]:[]),
          ...(unsolicitedAmount?["unsolicited_amount"]:[]),
          ...(unverifiedFree?["unverified_free_claim"]:[]),
        ],
        ...(retainedModelText ? {retainedModelText:safeText} : {}) };
    }
    const question = (promotionQuestion || (commercialClarification && require("./currentOfferEnquiry").isBroadCommercialQuestion(customerText))) ? (locale.startsWith("ms")
      ? "Promosi rawatan yang mana satu anda ingin tahu ya? 😊"
      : locale.startsWith("en") ? "Which treatment would you like to know the current promotion for? 😊"
      : "你想了解哪项护理目前的优惠呢？😊") : locale.startsWith("ms")
      ? "Harga untuk rawatan yang mana satu ya? Saya boleh bantu semak 😊"
      : locale.startsWith("en")
        ? "Which treatment would you like the price for? I can help check 😊"
        : "请问你想了解哪项疗程的价格呢？我帮你确认 😊";
    return { reply: [safeText, question].filter(Boolean).join("\n\n"), restored: true, verifiedNonPriceGuidance,
      // Mark only a genuinely optional clarification. The caller cannot
      // restore a draft after a factual/safety correction.
      optionalClarification: (!standalonePrice || focusedClarification) && !needsFactualCorrection && !unverifiedFree &&
        !mediaPromise && !unsolicitedAmount && isSafeUnquotedReply(original) };
  }
  // A verified customer-selected pelvic treatment remains the pricing
  // anchor through a short postpartum *concern* answer. The generic
  // related-treatment guard otherwise mistakes "产后体态" for a request to
  // switch to the separate, unpriced 产后调理 service.
  const verifiedContinuedService =
    (aiLed && pricingDecision?.treatment === treatment) ||
    verifiedNumberedSelection === treatment ||
    verifiedShadowPriceService === treatment ||
    resolveRecentFirstTreatmentPriceService({
      customerText, conversationHistory, services, serviceAliases, promotions,
    })?.name === treatment ||
    (allowContinuedPriceContext === true &&
      resolveContinuedTreatmentPriceService({
        customerText, conversationHistory, services, serviceAliases, promotions,
      })?.name === treatment);
  if (!original || !treatment ||
      !(aiLed ||
        hasExplicitPriceRequest(customerText, { treatment }) ||
        clarifiedPriceService === treatment) ||
      (!verifiedContinuedService && relatedPricingConflict({
        customerText, treatment, conversationHistory, services, serviceAliases,
        resultMedia,
      })) ||
      (!verifiedContinuedService && unpricedRelatedPrimary({
        customerText, conversationHistory, services, serviceAliases, resultMedia,
      }))) return { reply: original, restored: false };

  const prices = aiLed
    ? pricingDecision.prices
    : verifiedPricesForService(treatment, promotions, customerText, conversationHistory, {
        clarifiedPriceService, now,
      });
  const locale = String(language || "").toLowerCase();
  const displayTreatment = localizedPriceServiceName(treatment,locale);
  if (!Array.isArray(prices) || prices.length === 0) {
    // Text-only service prices remain valid when the clinic has not configured
    // a promotion. This fallback can never authorize a promotional graphic.
    if (aiLed && pricingDecision.servicePrice) {
      const locale = String(language || "").toLowerCase();
      const text = locale.startsWith("ms")
        ? `Harga untuk ${displayTreatment}: ${pricingDecision.servicePrice} 😊`
        : locale.startsWith("en")
          ? `The price for ${displayTreatment} is ${pricingDecision.servicePrice} 😊`
          : `${treatment} 的价格是 ${pricingDecision.servicePrice} 😊`;
      const recovery = recoveryPeriodGuidance(customerText, language);
      // A simple exact configured service-price answer can retain model wording.
      const preserved = preserveNaturalReply && !recovery && !hasClinicalMediaRisk(customerText) &&
        !hasSeparateNonPriceEnquiry(customerText) &&
        !SESSION_OR_DURATION_QUESTION.test(String(customerText || ""))
        ? preserveVerifiedModelQuote({reply:original,treatment,prices:[{name:"Main offer",price:pricingDecision.servicePrice}],firstTrialQuote:false})
        : null;
      if(preserved) return {reply:preserved.replaceAll(treatment,displayTreatment),restored:false,verifiedQuote:true};
      const otherAnswer=preserveNaturalReply && !hasClinicalMediaRisk(customerText) &&
        (hasSeparateNonPriceEnquiry(customerText)||SESSION_OR_DURATION_QUESTION.test(String(customerText||"")))
        ? safeNonPriceExplanation(customerText,original,language,services.find(s=>s.name===treatment),[],aiFirstReplyAuthority) : "";
      return { reply: [text, recovery||otherAnswer].filter(Boolean).join("\n\n"), restored: true };
    }
    const safeInfo = recoveryPeriodGuidance(customerText, language) ||
      (hasClinicalMediaRisk(customerText) ? "" : safeNonPriceExplanation(customerText, original, language,null,[],aiFirstReplyAuthority));
    const confirm = locale.startsWith("ms")
      ? "Harga rawatan ini perlu disahkan oleh pihak pusat ya."
      : locale.startsWith("en")
        ? "Our centre needs to confirm the current treatment price."
        : "这项疗程的最新价格需要由门店帮你确认哦。";
    const acknowledgement = clinicalPricingAcknowledgement(customerText, language);
    const parts = [safeInfo, confirm, acknowledgement].filter(Boolean);
    return { reply: parts.join("\n\n"), restored: true };
  }
  // A verified shared campaign amount belongs to the entire bundle. Do not
  // preserve a numerically correct model draft that assigns it to one member.
  if (SHARED_FACIAL_SERVICES.includes(treatment) && hasSharedFacialOfferMarker(promotions, now)) {
    const shared = verifiedSharedFacialOffer(promotions, now);
    if (!shared || prices.length !== 1 || prices[0].price !== shared.price) {
      const confirm = locale.startsWith("en") ? "Our centre needs to confirm the current facial promotion."
        : locale.startsWith("ms") ? "Pihak pusat perlu mengesahkan promosi wajah semasa."
        : "目前脸部护理优惠需要由门店帮你确认哦。";
      return {reply: [confirm, clinicalPricingAcknowledgement(customerText,language)].filter(Boolean).join("\n\n"), restored:true};
    }
    const totalDuration=asksComboDuration(customerText)&&!separateDurationQuestion(customerText)
      ?comboDurationAnswer(shared.durationMinutes,language):"";
    if(totalDuration&&!hasClinicalMediaRisk(customerText)){
      const fallback=sharedFacialOfferReply(shared,language,customerText);
      const decision={...shared,mode:"direct",durationRequired:true,reply:fallback};
      const chosen=preserveNaturalReply
        ?require("./verifiedSpecialReply").selectVerifiedSpecialReply({draft:original,decision,language,kind:"combo"})
        :fallback;
      return {reply:chosen,restored:chosen!==original,verifiedQuote:true};
    }
    const guidance = recoveryPeriodGuidance(customerText,language) ||
      (SESSION_OR_DURATION_QUESTION.test(String(customerText||"")) ||
       hasSeparateNonPriceEnquiry(customerText)
        ? safeNonPriceExplanation(customerText,"",language,services.find(s=>s.name===treatment),prices,true) : "");
    return {reply:[sharedFacialOfferReply(shared,language),guidance,
      clinicalPricingAcknowledgement(customerText,language)].filter(Boolean).join("\n\n"),restored:true,verifiedQuote:true};
  }
  // The active configuration, not the AI draft, names Neutro's 3D/9D
  // promotional price as a First Trial. A one-off trial must not be labelled
  // as a recurring package or a subsequent-session rate.
  const firstTrialQuote = prices.length === 1 && getActivePromotions(promotions,new Date(now)).some(p => {
    if(p?.linkedService!==treatment||p?.sendOnPriceQuery!==true)return false;
    // Preserve the existing explicit campaign name authority. Otherwise
    // require the selected offer's own configured caption to label the exact
    // approved amount as First Trial, not an unrelated mention of a trial.
    if(/\bfirst[\s-]*trial\b/iu.test(String(p.name||"")))return true;
    const option=promotionPackages(p).find(o=>o.name===prices[0].name);
    if(!option||prices[0].afterVoucher)return false;
    const copy=[option.caption,...Object.values(option.mediaTranslations||{}).map(t=>typeof t==="string"?t:t?.caption)];
    return copy.some(value=>{
      const normalized=normalizeMoneyText(String(value||""));
      return [...normalized.matchAll(/(?:\bfirst[\s-]*trial(?:\s+(?:promotional\s+)?price)?|首次[体验體驗]+|初次[体验體驗]+|percubaan pertama)\s*(?:优惠价|優惠價|[:：])?\s*(?:RM|MYR)\s*([1-9]\d{0,5})(?!\d)/giu)]
        .some(match=>"RM"+match[1]===prices[0].price)&&
        (configuredOfferPrice(value)===prices[0].price||ambiguousCopyMatchesStructuredPrice(value,option.pricing));
    });
  });
  // "RM488 for one time?" follows a previously sent, verified offer.
  // Answer the customer's session-price confirmation directly instead of
  // producing another generic price menu or promising to resend an image.
  if (aiLed && pricingDecision.source === "confirmed_prior_quote" &&
      prices.length === 1) {
    const item = prices[0];
    const amount = item.price;
    const namedPackage = item.name !== "Main offer" ? ` ${item.name}` : "";
    const offerName = `${displayTreatment}${namedPackage}`;
    const asksForOneSession = /(?:for|per|is\s+for)\s*(?:one|1|a)\s*(?:time|session|treatment|visit)|(?:一|1)次(?:护理|護理|疗程|療程)?/iu
      .test(String(customerText || ""));
    // Never infer per-session billing from a confirmed amount. A configured
    // sessionsIncluded value is the only supported quantity authority.
    const verifiedSessions = Number.isSafeInteger(item.sessionsIncluded)
      ? item.sessionsIncluded : null;
    const unitNote = !asksForOneSession ? ""
      : verifiedSessions === 1
        ? locale.startsWith("ms") ? " Pakej ini merangkumi satu sesi."
          : locale.startsWith("en") ? " This package covers one session."
            : " 这个配套包含一次护理。"
        : verifiedSessions !== null
          ? locale.startsWith("ms") ? ` Pakej ini merangkumi ${verifiedSessions} sesi.`
            : locale.startsWith("en") ? ` This package covers ${verifiedSessions} sessions.`
              : ` 这个配套包含 ${verifiedSessions} 次护理。`
          : locale.startsWith("ms")
            ? " Pihak pusat boleh sahkan bilangan sesi yang termasuk dalam pakej ini."
            : locale.startsWith("en")
              ? " Our centre can confirm how many sessions are included in this package."
              : " 这个配套包含几次护理，需要由门店确认哦。";
    const voucherNote = item.afterVoucher
      ? locale.startsWith("ms")
        ? ` Harga ${item.name === "Main offer" ? displayTreatment : item.name} adalah selepas baucar.`
        : locale.startsWith("en")
          ? ` The listed ${item.name === "Main offer" ? displayTreatment : item.name} price is after applying the voucher.`
          : ` ${item.name === "Main offer" ? displayTreatment : item.name} 的上述价格为使用优惠券后的价格。`
      : "";
    const answer = firstTrialQuote
      ? (locale.startsWith("ms")
        ? `Ya, harga promosi First Trial untuk ${displayTreatment} ialah ${amount} 😊${unitNote}${voucherNote}`
        : locale.startsWith("en")
          ? `Yes, the First Trial promotional price for ${displayTreatment} is ${amount} 😊${unitNote}${voucherNote}`
          : `是的，${displayTreatment} 的 First Trial 体验优惠价是 ${amount} 😊${unitNote}${voucherNote}`)
      : locale.startsWith("ms")
        ? `Ya, harga promosi semasa untuk ${offerName} ialah ${amount} 😊${unitNote}${voucherNote}`
        : locale.startsWith("en")
          ? `Yes, the current ${offerName} package offer is ${amount} 😊${unitNote}${voucherNote}`
          : `是的，${offerName} 目前的配套优惠价是 ${amount} 😊${unitNote}${voucherNote}`;
    // A verified earlier amount answers the price only. Preserve a fresh
    // recovery question without inferring a fixed downtime or session count.
    const recovery = recoveryPeriodGuidance(customerText, language);
    return { reply: [answer, recovery].filter(Boolean).join("\n\n"), restored: true };
  }
  const entries = prices.map((item) =>
    `• ${item.name === "Main offer" ? displayTreatment : item.name}${item.title && item.name !== "Main offer" ? `（${localizedPricePackageTitle(item.title,locale)}）` : ""}：${item.price}`
  ).join("\n");
  const voucherPackages = prices.filter((price) => price.afterVoucher)
    .map((price) => price.name === "Main offer" ? displayTreatment : price.name);
  const voucherNames = voucherPackages.join(", ");
  const voucherNote = voucherPackages.length
    ? (locale.startsWith("ms")
      ? `Harga ${voucherNames} adalah selepas baucar`
      : locale.startsWith("en")
        ? `The listed price for ${voucherNames} is after applying the voucher`
        : `${voucherNames} 的上述价格为使用优惠券后的价格`)
    : "";
  const otherQuestion=preserveNaturalReply && hasSeparateNonPriceEnquiry(customerText);
  const canPreserveCompleteQuote=!preserveNaturalReply || (!otherQuestion &&
    !hasClinicalMediaRisk(customerText) && !recoveryPeriodGuidance(customerText,language) &&
    !SESSION_OR_DURATION_QUESTION.test(String(customerText||"")));
  const directPriceOnly = aiLed && pricingDecision.directDeliveredPriceReference === true &&
    isStandalonePriceQuestion(customerText);
  // A numbered menu must retain the package descriptions and conditions
  // that the configured formatter presents. Do not approve a bare amount
  // as equivalent when any of those facts cannot be independently parsed.
  const completeNumberedTerms=!["numbered_price_menu","customer_engaged_single_offer"].includes(pricingDecision?.source) ||
    prices.every(p=>(!p.title || (pricingDecision.source==="customer_engaged_single_offer" && p.name==="Main offer"))&&
      !p.afterVoucher&&p.sessionsIncluded==null);
  const preservedModelQuote = aiLed && canPreserveCompleteQuote && completeNumberedTerms &&
    (pricingDecision.source === "model_led_customer_context" ||
      (preserveNaturalReply && ["customer_current_offer","current_customer",
        "recent_customer","continued_customer","customer_established_treatment",
        "customer_price_clarification","numbered_price_menu","customer_engaged_single_offer"].includes(pricingDecision.source)))
    ? preserveVerifiedModelQuote({reply:pricingDecision.source==="customer_engaged_single_offer" && displayTreatment!==treatment
        ? original.replaceAll(displayTreatment,treatment):original,treatment,prices,firstTrialQuote})
    : null;
  const separateAssessmentNote=aiLed && preserveNaturalReply && pricingDecision.type==="price" &&
    verifiedRoutineAssessmentPriceService({customerText,conversationHistory,services,serviceAliases,
      enabled:complimentaryAssessmentExperienceEnabled,now})===treatment
    ? complimentaryAssessmentPriceNote(language):"";
  if (preservedModelQuote) return {reply:[preservedModelQuote.replaceAll(treatment,displayTreatment),separateAssessmentNote].filter(Boolean).join("\n\n"),restored:Boolean(separateAssessmentNote),...(preserveNaturalReply?{verifiedQuote:true}:{})};
  const quote = firstTrialQuote && prices[0].name === "Main offer"
    ? (locale.startsWith("ms")
      ? `Harga promosi First Trial untuk ${displayTreatment}: ${prices[0].price} 😊`
      : locale.startsWith("en")
        ? `The First Trial promotional price for ${displayTreatment} is ${prices[0].price} 😊`
        : `${displayTreatment} 的 First Trial 体验优惠价是 ${prices[0].price} 😊`) + (voucherNote ? "\n\n"+voucherNote : "")
    : locale.startsWith("ms")
      ? `Untuk ${displayTreatment}, harga promosi ${firstTrialQuote?"First Trial":"terkini"} ialah:\n${entries}${voucherNote ? "\n\n" + voucherNote : ""} 😊`
      : locale.startsWith("en")
        ? `The current ${displayTreatment} ${firstTrialQuote?"First Trial ":""}package prices are:\n${entries}${voucherNote ? "\n\n" + voucherNote : ""} 😊`
        : `${displayTreatment}目前的${firstTrialQuote?"First Trial 体验":""}配套价格是：\n${entries}${voucherNote ? "\n\n" + voucherNote : ""} 😊`;
  // A clinical/suitability question may need staff input. Do not reproduce
  // potentially unsafe model claims about pain, pregnancy or eligibility;
  // quote verified prices independently without authorizing marketing media.
  // For an ad-anchored short price question, discard a model-generated
  // "which treatment?" clarification. The verified quote already answers it.
  // A verified, customer-selected package-list continuation must not
  // re-append Gemini's unrelated clinic-wide service catalog.
  // Preserve the second question using deterministic clinical guidance,
  // not an unchecked model efficacy or fixed-session promise.
  const recoveryGuidance = recoveryPeriodGuidance(customerText, language);
  const independentServiceQuestion =
    SESSION_OR_DURATION_QUESTION.test(String(customerText || "")) ||
    Boolean(recoveryGuidance) || otherQuestion;
  const explanation = recoveryGuidance ||
    (hasClinicalMediaRisk(customerText) ||
      ((priceOnlyResponse === true || directPriceOnly ||
        (aiLed && ["meta_ad", "customer_current_offer"].includes(pricingDecision.source))) && !independentServiceQuestion)
      ? "" : safeNonPriceExplanation(customerText, original, language,preserveNaturalReply?services.find(s=>s.name===treatment):null,prices,aiFirstReplyAuthority,
        aiFirstReplyAuthority&&aiLed&&priceRequested&&!independentServiceQuestion));
  const bothQuestion = aiLed && pricingDecision.source === "customer_concern_both"
    ? (locale.startsWith("ms")
      ? "Saya boleh sahkan harga rawatan ini dahulu. Bila sebut kedua-dua, adakah anda maksudkan dua rawatan berbeza atau dua bahagian yang ingin diperbaiki?"
      : locale.startsWith("en")
        ? "I can confirm this treatment's price first. By both, did you mean two different treatments or two concerns within this treatment?"
        : "先给你这项疗程的核实价格 😊 你说的两项是指两种不同疗程，还是想改善的两个部位呢？")
    : "";
  const acknowledgement = clinicalPricingAcknowledgement(customerText, language);
  // An independently approved current promotion request deserves a clear
  // answer and one next-step invitation, not the earlier generic AI fallback.
  const offerInvitation = aiLed && pricingDecision.source === "customer_current_offer" &&
    !preserveNaturalReply && !independentServiceQuestion
    ? locale.startsWith("ms")
      ? "Nak tahu apa yang termasuk, atau mahu saya bantu semak masa untuk penilaian? 😊"
      : locale.startsWith("en")
        ? "Would you like to know what's included, or shall I help you arrange an assessment? 😊"
        : "想了解优惠包含什么，还是我帮你看看方便安排评估的时间呢？😊"
    : "";
  // When a general service word in the ad (e.g. 徒手整骨) anchors a
  // specifically advertised pelvic promotion, make that scope explicit.
  // This is price context, NOT a claim that the treatment fits symptoms.
  const adScope = aiLed && pricingDecision.source === "meta_ad" &&
    safeServiceFromCustomer(customerText, services, serviceAliases)?.name !== treatment
    ? locale.startsWith("ms")
      ? `Jika awak maksudkan rawatan ${displayTreatment} dalam iklan kami, ini harga pakej yang ditawarkan 😊`
      : locale.startsWith("en")
        ? `If you're asking about ${displayTreatment} in our advertisement, these are its current package prices 😊`
        : `如果你问的是我们广告里的${displayTreatment}，目前有这些配套可以参考哦 😊`
    : "";
  // For model-led pricing, answer the requested price first, then retain
  // safe non-commercial wording from the same Gemini draft. Configured
  // amounts, trial labels and voucher conditions never come from free text.
  const parts = aiLed && pricingDecision.source === "model_led_customer_context"
    ? [quote, separateAssessmentNote, explanation, acknowledgement]
    : [adScope, explanation, quote, separateAssessmentNote, bothQuestion, acknowledgement, offerInvitation];
  return { reply: parts.filter(Boolean).join("\n\n"), restored: true };
}

// A model draft can claim "Here are the regular prices:" yet contain no
// actual price. A rejected pricing decision must not leak an unfinished quote
// to a customer. This guard never supplies unverified numeric amounts.
const UNFULFILLED_PRICE_HEADING =
  /(?:给你|給你|供你|参考|參考|提供|以下|如下|here\s+are|these\s+are|current|regular|standard|normal).{0,65}(?:价钱|價錢|价格|價格|收费|收費|regular\s+price|prices?|harga).{0,24}[:：]/iu;
// The model may output a bare service-specific heading ("9D 的价格是：")
// with no number. It must not escape the guard merely because it omitted
// "here are" / "给你参考". Restrict to a real heading ending in a colon.
const DIRECT_EMPTY_PRICE_HEADING =
  /(?:^|[\n。；;!?！？])\s*[^\n:：]{0,75}?(?:价钱|價錢|价格|價格|收费|收費|费用|費用|(?:the\s+)?prices?(?:\s+(?:for|of)\s+[^\n:：]{1,45})?|(?:regular|normal|first[\s-]?trial)\s+price|harga(?:\s+[^\n:：]{0,35})?)\s*(?:是|为|為|如下|is|are)?\s*[:：]/iu;
const UNFULFILLED_MULTIPLE_PRICES =
  /(?:两|兩|2)\s*(?:项|項|个|個|种|種)|\b(?:both|two\s+(?:treatments?|packages?|prices?))\b/iu;

// A price heading is not fulfilled by a voucher face value or the price of
// an unrelated treatment later in the draft. Evaluate EACH heading and its
// adjacent price section instead of accepting any RM amount anywhere.
const VISIBLE_MONETARY_AMOUNT =
  /\b(?:RM|MYR)\s*[1-9]\d{1,5}(?:\.\d{2})?\b|(?:[价價](?:格|钱|錢)|收费|收費|费用|費用|harga|prices?|cost|fee)\s*(?:是|为|為|is|are)?\s*[:：]?\s*[1-9]\d{2,5}(?!\d)/giu;
const VOUCHER_PREFIX = /(?:优惠券|優惠券|折扣券|抵用券|voucher|coupon|baucar)\s*(?:面额|面額|价值|價值|worth|of)?\s*[:：]?\s*$/iu;
const VOUCHER_SUFFIX = /^\s*(?:的)?\s*(?:优惠券|優惠券|折扣券|抵用券|voucher|coupon|baucar|off\b)/iu;
const NAMED_PRICE_TREATMENT = /(?:3D|9D|骨盆(?:调理|調理)?)/giu;
const PRICE_HEADING_PATTERN = new RegExp(
  "(?:" + UNFULFILLED_PRICE_HEADING.source + ")|(?:" +
  DIRECT_EMPTY_PRICE_HEADING.source + ")", "giu"
);
function hasVerifiedAmountForHeading(section, heading) {
  const matches = [...section.matchAll(VISIBLE_MONETARY_AMOUNT)];
  const headedServices = [...new Set([...heading.matchAll(NAMED_PRICE_TREATMENT)]
    .map(m => m[0].toLowerCase()))];
  return matches.some(match => {
    const before = section.slice(Math.max(0, match.index - 30), match.index);
    const after = section.slice(match.index + match[0].length,
      match.index + match[0].length + 30);
    // The label immediately before/after a voucher amount disqualifies it,
    // including "RM100 优惠券" and "voucher RM100".
    const localBefore = before.split(/\n/u).at(-1);
    const localAfter = after.split(/\n/u)[0];
    if (VOUCHER_PREFIX.test(localBefore) || VOUCHER_SUFFIX.test(localAfter)) return false;
    if (headedServices.length === 1) {
      // "9D price: 3D RM488" does NOT answer the 9D enquiry.
      const line = section.slice(section.lastIndexOf("\n", match.index - 1) + 1,
        section.indexOf("\n", match.index) < 0 ? section.length : section.indexOf("\n", match.index));
      const quotedServices = [...new Set([...line.matchAll(NAMED_PRICE_TREATMENT)]
        .map(m => m[0].toLowerCase()))];
      if (quotedServices.some(name => name !== headedServices[0])) return false;
    }
    return true;
  });
}
function checkUnfulfilledPriceQuote(reply, language = "zh") {
  const original = String(reply || "").trim();
  const headings = [...original.matchAll(PRICE_HEADING_PATTERN)];
  if (!headings.length) return { reply: original, changed: false };
  const isUnfulfilled = headings.some((heading, index) => {
    const sectionStart = heading.index + heading[0].length;
    const nextHeading = headings[index + 1]?.index ?? original.length;
    // A remote quote or a footnote does not fulfill an earlier empty heading.
    const section = original.slice(sectionStart, Math.min(nextHeading, sectionStart + 280));
    return !hasVerifiedAmountForHeading(section, heading[0]);
  });
  if (!isUnfulfilled) return { reply: original, changed: false };
  const locale = String(language || "").toLowerCase();
  const comparingTwo = UNFULFILLED_MULTIPLE_PRICES.test(original);
  // Never fabricate an amount. Ambiguity about "both" is a separate case:
  // do not ask about two treatments when the customer never mentioned two.
  const safe = locale.startsWith("ms")
    ? (comparingTwo
      ? "Saya faham anda mahu tahu kedua-dua harga 😊 Jumlah yang sah belum dapat disahkan. Adakah anda maksudkan dua rawatan atau dua masalah dalam satu rawatan?"
      : "Saya faham anda mahu tahu harga 😊 Jumlah yang sah belum dapat disahkan, jadi saya tak mahu beri angka yang salah. Rawatan yang mana satu anda ingin semak?")
    : locale.startsWith("en")
      ? (comparingTwo
        ? "I understand you'd like both prices 😊 I don't have a verified amount to quote. Are you comparing two treatments or two concerns within one treatment?"
        : "I understand you'd like the price 😊 I don't have a verified amount to quote, so I don't want to give you the wrong figure. Which treatment would you like me to check?")
      : (comparingTwo
        ? "明白，你想先了解价钱 😊 目前还没有核对好的金额，我不想给错报价。你说的两项，是想比较两种疗程，还是同一疗程针对两个部位呢？"
        : "明白，你想了解价钱 😊 目前还没有核对好的金额，我不想给错报价。你想查询哪项疗程的价格呢？");
  return { reply: safe, changed: true };
}

// Neutro's commercial output boundary runs the existing delivery-claim and
// empty-quote checks together, in their established order. Separate audit
// reasons are retained; legacy clients keep the original two call sites.
function guardUnfulfilledPriceQuote(reply,language="zh",{validateMediaPromise=false}={}){
  if(!validateMediaPromise)return checkUnfulfilledPriceQuote(reply,language);
  const {guardUnconfirmedMediaPromise}=require("./unconfirmedMediaPromiseGuard");
  const media=guardUnconfirmedMediaPromise(reply,language);
  const afterMediaReply=media.changed?media.reply:reply;
  const quote=checkUnfulfilledPriceQuote(afterMediaReply,language);
  return {...quote,mediaChanged:media.changed,afterMediaReply};
}

// Late conversational repairs must not introduce factual assertions that
// bypass the earlier treatment, location, hours, and booking validators.
// Permit model-written reflection of the customer's own words and neutral
// questions about their needs; other factual answers use the existing
// independently verified price/business/guidance contracts.
// A simple self-reported waist/back discomfort statement can receive a
// neutral frequency question after commercial wording is rejected. This
// supplies no diagnosis, suitability, price, appointment or media authority.
// Do not match mixed concerns or questions. The caller must still verify
// clinical review, history, ownership and all action vetoes.
function routineDiscomfortClarification(customerText,language="zh"){
  if (!String(language).toLowerCase().startsWith("zh")) return null;
  const value=String(customerText||"").normalize("NFKC").trim();
  if(hasClinicalMediaRisk(value))return null;
  return /^(?:我(?:的)?\s*)?(?:腰(?:部)?(?:会|會|有点|有點|有时|有時|偶尔|偶爾|常常)?(?:腰酸背痛|腰痠背痛|酸痛|痠痛|酸|痠|痛|紧|緊)|腰酸背痛|腰痠背痛|背(?:部)?(?:会|會|有点|有點|有时|有時|偶尔|偶爾)?(?:酸痛|痠痛|酸|痠|痛))[\s。.!！～~]*$/u.test(value)
    ? "明白哦，请问这种情况是偶尔出现，还是经常出现呢？" : null;
}

function validateRoutineConversationalRepair(reply,customerText,language="zh"){
  const text=String(reply||"").normalize("NFKC").trim();
  const current=String(customerText||"").normalize("NFKC").toLowerCase();
  if(!text||text.length>600||!current||!isSafeUnquotedReply(text)||
     require("./aiSilentReviewPolicy").isUnanswerableCustomerReply(text,customerText)||
     require("./appointmentHoursGuard").claimsConfirmedAppointment(text))return false;
  const lang=String(language).slice(0,2);
  // Numbers, opening hours, time, addresses, medical outcomes and factual
  // suitability must never be introduced by this limited repair.
  if(/[\p{N}]|(?:星期|周[一二三四五六日天]|週[一二三四五六日天]|营业|營業|地址|分钟|分鐘|小时|小時|公斤|千克|厘米|公分|见效|見效|疗效|療效|治愈|治癒|保证|保證|预约|預約|\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|hours?|minutes?|kilograms?|kgs?|centimetres?|address|located|opening|appointment|booking|available|availability|cure|guarantee|results?|isnin|selasa|rabu|khamis|jumaat|sabtu|ahad|minit|jam|alamat|temujanji|tempahan|sembuh)\b)/iu.test(text))return false;
  const normalized=text.replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]/gu,"").trim();
  const clauses=normalized.split(/(?<=[。！？!?])\s*|(?<=\.)\s+|\n+/u).map(v=>v.trim()).filter(Boolean);
  if(!clauses.length||clauses.length>5)return false;
  const zh=lang==="zh",ms=lang==="ms";
  const courtesy=zh?/^(?:明白了?|了解了?|好的?|收到|谢谢|謝謝|亲爱的|親愛的|您好|你好)[哦呀呢～\s，,。.!！]*$/u:
    ms?/^(?:faham|saya faham|baik|baiklah|terima kasih)[\s,.!]*$/iu:
    /^(?:understood|got it|i understand|okay|ok|sure|thank you|thanks)[\s,.!]*$/iu;
  // Reflect only a customer-provided goal, not a diagnosis or a new claim.
  const reflect=zh?/^(?:(?:明白了?|了解了?|好的?)[，,\s～]*)?(?:您|你)(?:目前|主要|比较|比較)?(?:想|希望|比较在意|比較在意)(.+?)[。.!！]?$/u:
    ms?/^(?:(?:faham|baik|saya faham)[,\s]*)?anda\s+(?:ingin|mahu|nak|berminat dengan)\s+(.+?)[.!]?$/iu:
    /^(?:(?:understood|got it|i understand|okay|sure)[,\s]*)?you(?:'d| would)?\s+(?:like to|want to|are interested in|want|would like)\s+(.+?)[.!]?$/iu;
  const cleanGoal=v=>String(v||"").toLowerCase().replace(zh?/(?:改善|管理|放松|放鬆|和|与|與|及|以及|的|想|希望|比较|比較|主要|目前)/gu:
    ms?/\b(?:menjaga|merehatkan|relaksasi|meningkatkan|memperbaiki|dan|atau|untuk|ingin|mahu|nak|dengan)\b/giu:
    /\b(?:work on|improve|relax|manage|focus on|and|or|your|the|to|on)\b/giu," ").replace(/[^\p{L}\p{N}]+/gu,zh?"":" ").trim();
  const goal=cleanGoal(current);
  const grounded=v=>{
    const wanted=cleanGoal(v);
    if(!wanted)return false;
    return zh?[...wanted].every(c=>goal.includes(c)):wanted.split(/\s+/u).every(w=>goal.split(/\s+/u).includes(w));
  };
  // Questions are bounded to the customer's concerns/areas/goals. Do not
  // treat a question mark as permission to introduce a factual premise.
  // Only user-directed questions are valid here. A new factual assertion
  // disguised as a question ("which areas will shrink after treatment?")
  // must not bypass the ordinary factual validators.
  const question=zh?/^(?:请问|請問|想问下|想問下)?[，,\s]*(?:您|你)(?:目前|主要|比较|比較|平时|平時|最|会|會|更|都){0,4}(?:想|希望|在意|困扰|困擾|关注|關注|哪里|哪裡|哪些|哪个|哪個|什么|什麼)(?:[\p{L}\s、，,～]{1,65})[?？]$/u:
    ms?/^(?:boleh saya tahu[,\s]*)?(?:bahagian|kawasan|aspek|perkara|apa)(?:\s+[\p{L}]+){0,5}\s+(?:yang\s+)?(?:ingin anda|anda ingin|anda mahu|anda nak|anda paling|yang anda)(?:\s+[\p{L}]+){1,9}\?$/iu:
    /^(?:(?:may i ask|could you tell me)[,\s]+)?(?:which|what)\s+(?:areas?|parts?|body parts?|concerns?|goals?|aspects?|details?)(?:\s+of\s+your\s+body)?\s+(?:(?:would|do)\s+you\s+(?:like|want|prefer)\s+to|are\s+you\s+(?:most\s+)?(?:concerned|interested))[\p{L}\s,'-]{0,75}\?$/iu;
  // Lifestyle or other self-reported details are also valid reflections,
  // not only goals. Strip the courtesy/subject, then require the remaining
  // exact normalized words to occur in the customer's own turn.
  const personalReflection=zh?/^(?:(?:明白了?|了解了?|好的?)[，,\s～]*)?(?:您|你)(.+?)[。.!！]?$/u:
    ms?/^(?:(?:faham|baik|saya faham)[,\s]*)?anda\s+(.+?)[.!]?$/iu:
    /^(?:(?:understood|got it|i understand|okay|sure)[,\s]*)?you(?:'re| are)?\s+(.+?)[.!]?$/iu;
  const exactReflection=value=>{
    const clean=v=>String(v||"").toLowerCase().replace(/[^\p{L}\p{N}]+/gu,zh?"":" ").trim();
    const actual=clean(value),given=clean(current);
    return actual.length>=2&&(zh?given.includes(actual):(" "+given+" ").includes(" "+actual+" "));
  };
  const discomfortQuestion=routineDiscomfortClarification(customerText,language)
    ? /^(?:(?:明白了?|了解了?|好的?)[哦呀呢～\s]*[，,]\s*)?(?:请问|請問|想问下|想問下)?[，,\s]*(?:您|你)?(?:这种|這種|这个|這個)?(?:情况|情況|不适|不適)?(?:是)?(?:偶尔|偶爾|有时|有時)(?:出现|出現|发生|發生|才会|才會)?[，,\s]*(?:还是|還是)(?:经常|經常|长期|長期)(?:出现|出現|发生|發生|都会|都會)?(?:吗|嗎|呢)?[?？]$/u : null;
  let meaningful=false;
  for(const clause of clauses){
    if(courtesy.test(clause))continue;
    if(discomfortQuestion?.test(clause)){meaningful=true;continue;}
    const match=reflect.exec(clause);
    if(match&&grounded(match[1])){meaningful=true;continue;}
    const personal=personalReflection.exec(clause);
    if(!/[?？]/u.test(clause)&&personal&&exactReflection(personal[1])){meaningful=true;continue;}
    if(question.test(clause)&&!/(?:已经|已經|一定|可以治|有效|能够|能夠|我们|我們|疗程会|療程會|\b(?:will|can|guaranteed|permanently|always|after treatment|our|we)\b|\b(?:pasti|dijamin|selepas rawatan|kami)\b)/iu.test(clause)){meaningful=true;continue;}
    return false;
  }
  return meaningful;
}

module.exports = { hasUnsupportedOutcomePromise, splitPriceDurationQuestion, routineDiscomfortClarification, validateRoutineConversationalRepair, verifiedPendingPriceAcknowledgment, verifiedComboDurationMinutes, asksComboDuration, asksComboScheduling, isBoundedComboTimingQuestion, comboTimingAnswers, separateDurationQuestion, comboDurationAnswer, hasMismatchedPackageQuantity, verifiedSharedFacialOffer, hasSharedFacialOfferMarker, sharedFacialOfferReply, revalidateEngagedPriceDecision, localizedPriceServiceName, localizedPricePackageTitle, verifiedComplimentaryAssessmentInvitation, hasOnlyVerifiedComplimentaryAssessmentClaims, splitVerifiedAssessmentPriceClauses, hasComplimentaryPriceClaim, verifiedComplimentaryAssessmentDraft, allowsApprovedPromotionWithoutTextQuote, isSafeUnquotedReply, configuredDurationAnswer, preserveVerifiedTwoTreatmentDraft, containsApprovedPriceAmount, hasSeparateNonPriceEnquiry, hasAdditionalPriceFallbackQuestion, verifiedPriceDurationContext, normalizeVerifiedDurationDraft, verifiedPriceGuidanceContext, verifiedPriceMediaProcessContext, staffQuoteMatchesConfiguredPrice, preserveVerifiedModelQuote, preserveVerifiedPackageQuote, configuredOfferPrice, requestedPricePackages, verifiedPricesForService, nonPriceExplanation, clinicalPricingAcknowledgement, ensureVerifiedPriceReply, guardUnfulfilledPriceQuote };

