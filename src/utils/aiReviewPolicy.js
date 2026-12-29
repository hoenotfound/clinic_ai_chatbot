const { checkKeywordTriggers } = require("./attentionTriggers");
const { pendingAcceptedAppointmentAllowedSql } = require("./pendingAcceptedAppointmentFollowUp");
const {pendingCancellationFollowupAllowedSql}=require("./appointmentCancellationSafety");
const {isSimpleGreeting}=require("./simpleGreetingReviewRecovery");

const ADMINISTRATIVE_QUESTION = /\b(price|cost|how much|fee|charges?|rate|promotion|offer|package|promo|discount|hours?|opening|closing|location|address|branch|parking|park|deposit|payment|credit card|debit card|card|cash|e-?wallet|walk-?in|receipt|invoice|appointment slot)\b|(?:价格|價錢|价钱|多少钱|多少錢|收费|收費|费用|費用|优惠|優惠|配套|营业时间|營業時間|营业|營業|地址|地点|地點|在哪里|在哪裡|在哪|店在哪|门店|門店|只有这两天|只有這兩天|只有两天|只有兩天|活动日期|活動日期|停车|付款|付钱|押金|定金|收据|发票|分行|预约时间|几点|几时)|\b(harga|berapa|bayaran|alamat|waktu|cawangan|parkir|promosi|diskaun|deposit|tunai|kad)\b/iu;
// Exact technical/model enquiries are ordinary information requests. This
// exception does not bypass the clinical/safety checks below.
const TECHNICAL_DEVICE_QUESTION =
  /^(?:(?:what|which|whose)\b.{0,65}\b(?:device|machine|equipment|instrument)\b.{0,35}|(?:用|使用|采用|採用).{0,12}(?:什么|什麼|哪[个個款种種])?.{0,8}(?:仪器|儀器|机器|機器|设备|設備)|(?:什么|什麼|哪[个個款种種]).{0,14}(?:仪器|儀器|机器|機器|设备|設備)|(?:mesin|alat)\s+(?:apa|jenis\s+apa|jenama\s+apa)|(?:apa|jenama|jenis)\s+(?:mesin|alat))[\s?!?？。.!！]*$/iu;
const CLINICAL_PROCEDURE_TIMING = /\b(after|before|recent|just had)\b.{0,40}\b(hifu|filler|botox|laser|thread|peel|injection|procedure)\b|\b(hifu|filler|botox|laser|thread|peel|injection)\b.{0,40}\b(after|before|recent|just had)\b/iu;
const CLINICAL_QUESTION = /\b(?:pregnan\w*|breastfeed\w*|postpartum|c[.-]?section\w*|surgery|surgical|procedure\w*|suitab\w*|safe to|pain\w*|hurt\w*|discomfort|uncomfortable|symptom\w*|bleed\w*|infection\w*|medicin\w*|medication\w*|diagnos\w*|uterus|incontinen\w*|prolapse\w*|allerg\w*|wound\w*|side effects?|contraindicat\w*|treatment suitability|treatment risk|after treatment|after surgery|just had|recent procedure|can i do|is it safe|can i receive)\b|(?:怀孕|懷孕|孕期|孕婦|孕妇|懷胎|怀胎|胎兒|胎儿|哺乳|餵奶|喂奶|產後|产后|術後|术后|剖腹|手術|手术|醫藥|医药|藥物|药物|藥|药|安全|適合|适合|疼痛|会不会很痛|會不會很痛|会不会痛|會不會痛|会痛吗|會痛嗎|流血|出血|尿失禁|子宮|子宫|過敏|过敏|副作用|診斷|诊断|宮頸|宫颈|醫生|医生|中醫師|中医师|整骨風險|整骨风险|坐月子)|\b(hamil|mengandung|kandungan|berbadan dua|preggy|menyusu\w*|bersalin|pembedahan|ubat|selamat|sakit|darah|alahan|sesuai|risiko|keguguran|gugur|doktor|kesan sampingan)\b/iu;


// A fresh symptom disclosure must not depend only on Gemini's classification.
// A clear denial such as "没有漏尿" is not an affirmative symptom report.
const URINARY_LEAKAGE_CONCERN =
  /(?:漏尿|尿失禁|尿漏|漏小便|憋不住尿|憋不住小便|\burinary\s+(?:leakage|incontinence)\b|\burine\s+leak(?:s|age|ing)?\b|\bleak(?:ing|age)?\s+urine\b|\bkencing\s+(?:bocor|tak\s+tahan)\b|\btak\s+tahan\s+kencing\b)/iu;
const URINARY_DENIAL = /(?:没(?:有)?|沒有|没有|並無|并无|无|無|不會|不会|从不|從不|no|not\s+having|never)\s*(?:出现|出現|发生|發生|遇到|有|会|會)?\s*(?:漏尿|尿失禁|尿漏|漏小便|urinary\s+(?:leakage|incontinence)|urine\s+leak)/iu;
function isUrinaryLeakageConcern(customerText) {
  const value = String(customerText || "").normalize("NFKC");
  if (!URINARY_LEAKAGE_CONCERN.test(value)) return false;
  // Only suppress a clear denial of the symptom on its own, not a denial
  // followed by a new positive disclosure or suitability question.
  const withoutDenial = value.replace(URINARY_DENIAL, "");
  return !URINARY_DENIAL.test(value) || URINARY_LEAKAGE_CONCERN.test(withoutDenial) ||
    /(?:可以|能|会|會|怎么|怎麼|如何|治疗|治療|改善|help|treat|cure|safe|suitable)/iu.test(value);
}

const MEDICAL_HISTORY = /\b(?:diabet(?:es|ic)|cancer|hypertension|high blood pressure|pcos|polycystic|fibroids?|adenomyosis|ha?emangiomas?|thyroid|heart disease|kidney disease|kencing manis|darah tinggi|kanser|buah pinggang|sakit jantung)\b|(?:糖尿病|高血压|高血壓|癌症|血瘤|肌腺瘤|腺肌症|肌瘤|多囊卵巢|心脏病|心臟病|肾病|腎病)/iu;

// This is a separate media-only gate. The broader AI review classifier
// includes terms such as "子宫" for cautious staff triage. An ordinary price
// enquiry for a configured "子宫套餐" is not itself a contraindication and
// must not be blocked merely because the package name sounds clinical.
const CLINICAL_MEDIA_RED_FLAGS =
  /\b(?:pregnan\w*|breastfeed\w*|c[.-]?section\w*|surgery|surgical|operation|procedure\w*|suitab\w*|safe(?:ty)?|risk\w*|pain\w*|hurt\w*|discomfort|uncomfortable|symptom\w*|bleed\w*|infection\w*|medicin\w*|medication\w*|diagnos\w*|incontinen\w*|prolapse\w*|allerg\w*|wound\w*|side effects?|contraindicat\w*|after treatment|after surgery|just had|recent procedure|can i do|can i receive)\b|(?:怀孕|懷孕|孕期|孕婦|孕妇|懷胎|怀胎|胎兒|胎儿|哺乳|餵奶|喂奶|術後|术后|剖腹|手術|手术|醫藥|医药|藥物|药物|安全|適合|适合|疼痛|会不会很痛|會不會很痛|会不会痛|會不會痛|会痛吗|會痛嗎|流血|出血|尿失禁|過敏|过敏|副作用|診斷|诊断|宮頸|宫颈|整骨風險|整骨风险|坐月子|可以做吗|可以做嗎|能做吗|能做嗎)|\b(?:hamil|mengandung|kandungan|berbadan dua|preggy|menyusu\w*|bersalin|pembedahan|ubat|selamat|sakit|darah|alahan|sesuai|risiko|keguguran|gugur|kesan sampingan)\b/iu;

// "产后" / "postpartum" is also a configured treatment name, not
// automatically a contraindication. Recent childbirth and recovery remain
// safety signals; ordinary treatment/package interest is not one.
const RECENT_POSTPARTUM_RISK =
  /(?:刚|剛|刚刚|剛剛|才|不久前)(?:.{0,8})(?:生完|生产|生產|分娩|坐完月子|剖腹)|(?:产后|產後|生产后|生產後)(?:\s*(?:不到|才|刚|剛|仅|僅|只有))?\s*(?:(?:[1-6]|[一二三四五六])\s*(?:天|周|週|星期)|(?:一|两|兩|三)\s*(?:个|個)?(?:星期|周|週))|\b(?:just|recently)\s+(?:gave\s+birth|delivered|had\s+(?:a\s+)?baby|postpartum)|\b(?:[1-6]\s*(?:days?|weeks?)\s+(?:postpartum|after\s+(?:delivery|childbirth)))\b|\b(?:baru\s+(?:lepas\s+)?bersalin|baru\s+melahirkan|selepas\s+pembedahan)\b/iu;

// Natural-language postpartum ages include "产后7天", "产后一个月",
// "1 month postpartum" and "2 minggu selepas bersalin". The original
// fast-path regex above covers a few idioms; parse stated ages separately so
// 7+ days, Chinese numerals and months are not accidentally treated as safe.
// This is a conservative optional-media rule, not a medical eligibility claim.
const POSTPARTUM_CONTEXT = /(?:产后|產後|生产后|生產後|生完|生产|生產|分娩|postpartum|postnatal|after\s+(?:giving\s+birth|childbirth|delivery)|gave\s+birth|bersalin|melahirkan)/iu;
const POSTPARTUM_DURATION = /(?<amount>\d{1,3}|[一二两兩三四五六七八九十]+|半)(?:个|個)?\s*(?<unit>个月|個月|天|日|周|週|星期|月|days?|weeks?|months?|hari|minggu|bulan)/giu;
function postpartumAmount(raw) {
  const amount = String(raw || "").trim();
  if (/^\d{1,3}$/.test(amount)) return Number(amount);
  if (amount === "半") return 0.5;
  const values = { 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (amount === "十") return 10;
  if (amount.includes("十")) {
    const [before, after] = amount.split("十");
    if (amount.split("十").length !== 2) return null;
    return (before ? values[before] : 1) * 10 + (after ? values[after] : 0);
  }
  return values[amount] ?? null;
}
function hasRecentPostpartumInterval(customerText) {
  const value = String(customerText || "");
  for (const match of value.matchAll(POSTPARTUM_DURATION)) {
    const amount = postpartumAmount(match.groups?.amount);
    if (amount === null || !Number.isFinite(amount)) continue;
    const unit = match.groups?.unit || "";
    const recent = /^(?:天|日|days?|hari)$/iu.test(unit) ? amount <= 90
      : /^(?:周|週|星期|weeks?|minggu)$/iu.test(unit) ? amount <= 12
        : amount <= 3;
    if (!recent) continue;
    // Tie the stated age to childbirth, not a "3个月疗程" duration.
    const before = value.slice(Math.max(0, match.index - 22), match.index);
    const after = value.slice(match.index + match[0].length,
      match.index + match[0].length + 28);
    // A "3个月疗程" describes the service/package duration, not the
    // customer's age since childbirth.
    if (/^\s*(?:疗程|療程|课程|課程|配套|套餐|treatment\s+course|packages?)/iu.test(after)) {
      continue;
    }
    const closeBefore = POSTPARTUM_CONTEXT.exec(before);
    if (closeBefore && !/(?:疗程|療程|套餐|配套|课程|課程|treatment\s+course|package)/iu.test(
      before.slice(closeBefore.index + closeBefore[0].length)
    )) return true;
    if (POSTPARTUM_CONTEXT.test(after)) return true;
  }
  return false;
}

// Breast lumps, nodules or tumors are clinical questions, not ordinary
// RM68 promotion qualification. Detect the concern even in mixed prefills
// without claiming diagnosis or treatment eligibility.
const BREAST_LUMP_CONCERN =
  /(?:结节|結節|乳瘤|乳房(?:有|里|內|内)?(?:肿块|腫塊|硬块|硬塊|瘤|肿瘤|腫瘤)|乳腺(?:肿块|腫塊|结节|結節|瘤)|胸(?:部|口)?(?:有|里|內|内)?(?:肿块|腫塊|硬块|硬塊|瘤|肿瘤|腫瘤)|\b(?:breast\s+)?(?:lumps?|nodules?|breast\s+cysts?|breast\s+tumou?rs?)\b)/iu;

// If AI misses a clinical outcome flag, images still fail closed here. Keep
// this separate from review categorization, which has different purposes.
// The single-character verb 用 must not match the 用 in 费用/費用. Without
// this boundary, "可以知道调理一次的费用吗？" falsely looks like a
// treatment-suitability question and blocks both its price and clarification.
const CLINICAL_MEDIA_SUITABILITY =
  /(?:可不可以|能不能|是否可以|可以|能否|适不适合|適不適合)(?:.{0,15})(?:做|(?<![费費])用|接受|进行|進行)(?:.{0,10})(?:吗|嗎|呢|\?|？)|(?:can|could|should)\s+i\s+(?:have|receive|undergo|try|do)\s+(?:(?:this|the|a|your)\s+)?(?:[\w-]+\s+){0,3}(?:treatment|procedure|therapy|rawatan)|\b(?:am i|is it)\s+(?:eligible|suitable|safe)\b|\b(?:boleh|sesuai)\s+(?:buat|cuba|jalani|rawatan|ke)\b/iu;

function isBreastLumpConcern(customerText) {
  return BREAST_LUMP_CONCERN.test(String(customerText || ""));
}
function hasClinicalMediaRisk(customerText) {
  // A standalone "operation hours" clause is business hours, not surgery.
  // Never remove the word from a medical disclosure or a longer clause.
  const value = String(customerText || "").normalize("NFKC").replace(
    /(^|[?,，？;；。\n]|\b(?:and|also|dan)\b)(\s*(?:(?:your|clinic|business)\s+)?)operation(?=\s+hours\s*(?:$|[?,，？;；。\n]|\b(?:and|also|dan)\b))/giu,
    "$1$2opening");
  return isBreastLumpConcern(value) ||
    isUrinaryLeakageConcern(value) ||
    CLINICAL_MEDIA_SUITABILITY.test(value) ||
    (hasRecentPostpartumInterval(value) || RECENT_POSTPARTUM_RISK.test(value)) ||
    CLINICAL_MEDIA_RED_FLAGS.test(value) ||
    CLINICAL_PROCEDURE_TIMING.test(value) ||
    MEDICAL_HISTORY.test(value) ||
    Boolean(checkKeywordTriggers(value));
}

// Only omit the recognised urinary phrase to check for a separate risk.
// The existing media/follow-up detector continues to recognise leakage.
function hasOtherUrinaryClinicalRisk(customerText) {
  const rest=String(customerText||"").normalize("NFKC").replace(
    new RegExp(URINARY_LEAKAGE_CONCERN.source,"giu")," ");
  return hasClinicalMediaRisk(rest) ||
    /(?:突然|新出现|新出現|麻木|无力|無力|尿不出|排尿困难|排尿困難|子宫下垂|子宮下垂|发烧|發燒|血尿|出血|\b(?:sudden|new onset|numbness|weakness|retention|unable to urinate|blood in urine|fever|prolapse|bleeding|kebas|lemah|demam|darah|tidak boleh kencing)\b)/iu.test(rest);
}

// Never trust an unsupported/unclear category as permission for unsolicited
// sales automation. Allow informational follow-ups only for clear admin queries.
function categorizeAiReview(customerText, proposedCategory,{trustStructuredInformation=false}={}) {
  // A mixed promotional price enquiry does not downgrade a breast lump,
  // tumor or nodule concern to ordinary information.
  if (isBreastLumpConcern(customerText)) return "clinical";
  // A structured information decision never downgrades independent safety
  // evidence, even when another early administrative recovery also matches.
  if (trustStructuredInformation && hasClinicalMediaRisk(customerText)) return "clinical";
  // A lone greeting cannot on its own justify a clinical label. Higher-level
  // server safeguards must separately check pending real clinical reviews.
  if (isSimpleGreeting(customerText) && !hasClinicalMediaRisk(customerText)) return "information";
  // A time-planning enquiry is administrative, not clinical merely because
  // the model labeled an unanswered question as a medical review.
  const { isSimpleVisitTimingQuestion }=require('./plainVisitSchedulingReply');
  const {isDefiniteAppointmentCancellation}=require('./appointmentCancellationSafety');
  // A cancellation with a clinical red flag still needs clinical review.
  // Do not downgrade medical concerns to an administrative appointment task.
  if(isSimpleVisitTimingQuestion(customerText)||
     (isDefiniteAppointmentCancellation(customerText)&&
      !hasClinicalMediaRisk(customerText)))return 'information';
  const text = String(customerText || "").trim();
  // A short, clearly administrative enquiry is not a medical question merely
  // because the model suggested clinical review. Preserve all clinical flags.
  // Only unambiguous short enquiry forms override an erroneous model label.
  // Do not turn arbitrary admin keywords inside clinical conversations into
  // permission to bypass review for Neutro or any other clinic.
  const SAFE_SHORT_ADMIN_QUESTION =
    /^(?:(?:请问|請問|想问|想問|请问一下|請問一下|可以问下|你好|hi)\s*)?(?:(?:价钱|價錢|价格|價格|多少钱|多少錢|收费|收費|费用|費用)(?:呢|吗|嗎|是多少|多少)?|(?:只有|就|仅有|僅有)(?:这|這)?(?:两|兩|2)(?:天|日)(?:吗|嗎)?|(?:你们|你們|你家)?(?:的)?(?:店|门店|門店|诊所|診所)?(?:是)?(?:在(?:哪里|哪裡|哪|哪儿|哪兒)|地址(?:是|在哪里|在哪裡)?|地点(?:是|在哪里|在哪裡)?|地點(?:是|在哪里|在哪裡)?))[\s?!？。!！～~]*$/iu;
  if (SAFE_SHORT_ADMIN_QUESTION.test(text) && !CLINICAL_QUESTION.test(text) &&
      !hasClinicalMediaRisk(text) && !MEDICAL_HISTORY.test(text) &&
      !checkKeywordTriggers(text)) return "information";
  // Explicitly bounded administrative question(s) cannot become a
  // clinical task because the model misunderstood "operation hours".
  const business = require("./verifiedPricingBusinessFacts");
  if (!hasClinicalMediaRisk(text) && !CLINICAL_QUESTION.test(text) &&
      !MEDICAL_HISTORY.test(text) && !checkKeywordTriggers(text) &&
      (business.standaloneBusinessHoursQuestion(text) ||
       business.splitPriceHoursQuestion(text))) return "information";
  if (proposedCategory !== "information") return "clinical";
  // Generic practitioner titles alone do not constitute a clinical concern.
  // Only accept an explicit structured information decision when independent
  // clinical checks (including the broader non-title clinical signals) agree.
  const withoutTitles=text.replace(/(?:中醫師|中医师|醫生|医生|醫師|医师|\bdoktor\b)/giu,"");
  if(trustStructuredInformation && !hasClinicalMediaRisk(text) &&
     !CLINICAL_QUESTION.test(withoutTitles) && !MEDICAL_HISTORY.test(text) &&
     !CLINICAL_PROCEDURE_TIMING.test(text) && !checkKeywordTriggers(text)) return "information";
  if ((!ADMINISTRATIVE_QUESTION.test(text) && !TECHNICAL_DEVICE_QUESTION.test(text)) ||
      CLINICAL_QUESTION.test(text) ||
      isUrinaryLeakageConcern(text) ||
      CLINICAL_PROCEDURE_TIMING.test(text) ||
      MEDICAL_HISTORY.test(text) ||
      checkKeywordTriggers(text)) return "clinical";
  return "information";
}

// Other follow-up constraints (windows, opt-outs, genuine staff takeovers,
// delivery receipts) remain unchanged; only the attention gate is narrowed.
function followUpAttentionAllowedSql(alias = "c") {
  if (!/^[a-z][a-z0-9_]*$/i.test(alias)) throw new Error("Invalid SQL contact alias");
  return `(${alias}.mode = 'ai' AND (
    ${alias}.needs_attention = false OR (
      ${alias}.mode = 'ai'
      AND ${alias}.attention_reason LIKE 'AI review requested:%'
    )
  ) AND NOT EXISTS (
    SELECT 1 FROM ai_review_items review
    WHERE review.contact_id = ${alias}.id
      AND review.status = 'pending'
      AND review.category <> 'information'
  )) AND ${pendingAcceptedAppointmentAllowedSql(alias)} AND ${pendingCancellationFollowupAllowedSql(alias)}`;
}

// Resolving/dismissing an Inbox item is not evidence that sales messages
// are appropriate in response to that clinical disclosure or an older sales anchor. A new
// inbound can establish a fresh follow-up anchor; staff can reply manually.
function clinicalFollowUpAnchorAllowedSql(alias="c", inboundAlias="inbound") {
  if (![alias,inboundAlias].every(value=>/^[a-z][a-z0-9_]*$/i.test(value))) {
    throw new Error("Invalid clinical follow-up SQL alias");
  }
  return `NOT EXISTS (
    SELECT 1 FROM ai_review_items clinical_followup_review
    WHERE clinical_followup_review.contact_id=${alias}.id
      AND clinical_followup_review.category <> 'information'
      AND (clinical_followup_review.status='pending'
        OR clinical_followup_review.inbound_message_id>=${inboundAlias}.id)
  )`;
}

module.exports = {
  isUrinaryLeakageConcern,
  isBreastLumpConcern,
  hasOtherUrinaryClinicalRisk,
  categorizeAiReview,
  hasClinicalMediaRisk,
  followUpAttentionAllowedSql,
  clinicalFollowUpAnchorAllowedSql,
};
