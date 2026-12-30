"use strict";

const { hasExplicitPriceRequest, isStandalonePriceQuestion, isFirstTrialAmountQuestion } = require("./customerEnquiryEvidence");
const { safeServiceFromCustomer } = require("./initialOfferReplyGuard");
const { hasClinicalMediaRisk } = require("./aiReviewPolicy");
const {
  getActivePromotions, promotionPackages, findMentionedPromotionPackages,
} = require("./activePromotion");
const {
  serviceCandidates, findServicesInText,
} = require("./conversationPromptContext");

// Only explicit monetary questions can carry customer-named service context.
// A generic "packages?" or consent to future promotions is not sufficient.
// Do not treat "how much longer", "how much time", etc. as a price question.
const REFERENTIAL_PRICE_QUESTION =
  /(?:^(?:这个|這個|那个|那個|这项|這項|那项|那項|它|这套|這套|那套|那套|(?:这个|這個|那个|那個)(?:配套|套餐|疗程|療程|项目|項目|护理|護理|服务|服務))\s*(?:的)?\s*(?:多少钱|多少錢|几多钱|幾多錢|几钱|幾錢|价钱|價錢|价格|價格|费用|費用)|\b(?:how\s+much\s+(?:is|does|for|would)\s+(?:it|this|that|the\s+(?:one|package|treatment))|(?:what(?:'s| is)\s+(?:the\s+)?(?:price|cost)\s+(?:for|of)\s+(?:it|this|that))|(?:price|cost)\s+(?:of|for)\s+(?:this|that|it))\b|\b(?:berapa\s+(?:harga|kos)\s+(?:ini|itu|nya)|harga\s+(?:yang\s+)?(?:ini|itu|tersebut)\s+berapa)\b)/iu;
const TOPIC_RESET =
  /(?:换个|換個|改聊|另外想|先不聊|不聊这个|不聊這個|其他话题|其他話題|换话题|換話題|不(?:想|要|用|需要).{0,15}(?:价|價|钱|錢|配套)|别.{0,12}(?:报价|報價)|(?:stop|unsubscribe|opt\s*out)|\b(?:instead|rather|switch|another\s+treatment|different\s+treatment|not\s+interested|do\s+not\s+want|don't\s+want|tak\s+nak|tidak\s+mahu)\b)/iu;
const STAFF_MESSAGE = /^\[Verified STAFF message\]/u;
const BROAD_PRICE_QUESTION =
  /(?:所有|全部|全部疗程|全部療程|每个疗程|每個療程|每项|每項|所有配套|\b(?:all|every|full\s+list|complete\s+list|senarai\s+semua)\b)/iu;
const PACKAGE_BRIDGE =
  /(?:配套|套餐|价|價|费用|費用|多久|包括|包含|区别|區別|有什么|有什麼|这个|這個|那個|那个|\b(?:package|pakej|what|include|included|difference|detail|option|that|this)\b)/iu;

function isContextualPriceReference(customerText) {
  const value = String(customerText || "").trim();
  return value.length <= 115 &&
    hasExplicitPriceRequest(value) && REFERENTIAL_PRICE_QUESTION.test(value) &&
    !TOPIC_RESET.test(value) && !BROAD_PRICE_QUESTION.test(value);
}

function currentPricePackageOptions(treatment, promotions, now=Date.now()) {
  const active = getActivePromotions(promotions,new Date(now)).filter((promotion) =>
    promotion?.sendOnPriceQuery === true && promotion.linkedService === treatment
  );
  return active.length === 1 ? promotionPackages(active[0]) : [];
}

function currentMatchesPromotion(customerText, options, promotions, now=Date.now()) {
  const named = findMentionedPromotionPackages(options, customerText);
  if (named.length) return true;
  // A current package term that exists for some other promotion must not
  // borrow a previous service. An unqualified deictic question is different.
  const all = getActivePromotions(promotions,new Date(now)).filter((p) => p.sendOnPriceQuery === true);
  const otherPackage = all.some((p) =>
    findMentionedPromotionPackages(promotionPackages(p), customerText).length > 0
  );
  return !otherPackage;
}


// Strict extension for a short session-price question after several natural
// assessment replies. Never use the bot's guessed treatment as sole evidence.
const SESSION_AMOUNT = /^(?:(?:请问|請問)\s*)?(?:做\s*)?(?:一|1)\s*(?:次|回|趟)\s*(?:疗程|療程|护理|護理)?\s*(?:(?:要|是|花|需|收费|收費)\s*)?(?:多少钱|多少錢|几多钱|幾多錢|几钱|幾錢)[\s?？。!！]*$|^(?:(?:请问|請問)\s*)?(?:做\s*)?(?:一|1)\s*次\s*(?:收费|收費|价格|價格|价钱|價錢|费用|費用)\s*(?:是|要|大概)?\s*多少(?:钱|錢)?[\s?？。!！呢]*$/iu;
const TOPIC_CHANGE = /(?:换个|換個|改聊|不聊|另外想|不要|不想(?:了解|做)|\b(?:instead|switch|another\s+treatment|different\s+treatment|stop|unsubscribe|opt\s*out)\b|退订|退訂)/iu;
const STAFF = /^\[Verified STAFF message\]/u;
const CONTINUED_CONTEXT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function pricingMessageText(message) {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  // Inbound photos are not proof of a treatment. Assistant image captions
  // remain text, and any authenticated staff caption must break continuity.
  const parts = content.filter(p => p?.type === "text" && typeof p.text === "string");
  return parts.map(p => p.text).join("\n");
}

// A saved inbound anchors conversation freshness, not promotional validity.
// Only an exact current customer turn may use a persisted arrival timestamp.
function pricingContextAt({customerText,conversationHistory=[],inboundAt=null,now=Date.now()}={}){
  if(inboundAt==null)return now;
  const received=new Date(inboundAt).getTime(),last=conversationHistory?.at(-1);
  if(!Number.isFinite(received)||!Number.isFinite(now)||received>now+60000||
    last?.role!=="user"||pricingMessageText(last).trim()!==String(customerText||"").trim()||
    !Number.isFinite(last.pricingCreatedAtMs)||Math.abs(received-last.pricingCreatedAtMs)>60000)return null;
  return received;
}

function isVerifiedStaffTurn(turn) {
  return turn?.role === "assistant" && (
    turn.pricingStaffAuthored === true ||
    STAFF.test(pricingMessageText(turn).trim())
  );
}

// A clinic may introduce a free assessment while explaining the treatment
// the CUSTOMER selected. That is not a second paid-treatment recommendation.
// Accept this one narrow exception only when the same assistant reply also
// names the chosen treatment. A different paid service still breaks context.
// A delivered explanation of the practitioner's initial assessment is not
// a new paid-service recommendation. Do not treat an actual standalone
// introductory offer, quoted fee, different treatment or staff text this way.
// A separate assessment-only offer is not a step in the paid treatment.
function isSeparateAssessmentOffer(copy){
  const text=String(copy||"").normalize("NFKC");
  // Explicitly standalone assessment/experience and no-purchase language
  // have the same meaning in all supported clinic languages.
  const separateChinese=/(?:独立|獨立|单独|單獨|仅限|僅限|只(?:做|安排|提供|需要)?).{0,24}(?:评估|評估|体验|體驗)|(?:评估|評估|体验|體驗).{0,16}(?:单独|單獨|独立|獨立)|(?:不必|无需|無需|不用|不需要|不须|不須|无需承诺|無需承諾).{0,16}(?:购买|購買|选择|選擇|预约|預約|接受|做|付费|付費).{0,20}(?:护理|護理|疗程|療程|治疗|治療|配套|套餐)|(?:只|仅|僅)(?:想|要|需|须|須|做|来|來|进行|進行)?(?:体验|體驗|评估|評估)/u;
  const separateMalay=/\b(?:penilaian|sesi\s+(?:pengenalan|pengalaman)|konsultasi)\s+(?:sahaja|secara\s+berasingan|tersendiri)\b|\b(?:hanya|sekadar)\s+(?:untuk\s+)?(?:penilaian|sesi\s+(?:pengenalan|pengalaman)|konsultasi)\b|\b(?:tanpa|tidak\s+perlu|tak\s+perlu|tak\s+wajib|tidak\s+wajib)\s+(?:(?:membeli|beli|memilih|pilih|menempah|tempah|mengambil|ambil|membayar|bayar|menjalani|jalani)\s+)?(?:sebarang\s+|apa-apa\s+)?(?:rawatan|pakej)\b/iu;
  if(separateChinese.test(text)||separateMalay.test(text))return true;
  return /(?:\b(?:assessment|experience|consultation)\s+(?:only|alone|on its own|by itself|separately)\b|\b(?:only|just)\s+(?:(?:the|this|that|an?|your|our)\s+)?(?:(?:introductory|intro|posture|body|complimentary)\s+)*(?:assessment|experience|consultation)\b|\b(?:without|no obligation to|not required to|need not|don't have to|do not have to)\s+(?:book|purchase|buy|choose|take|pay for|have|undergo|commit to)?\s*(?:(?:a|the|any|full|paid)\s+)*(?:treatment|session|package)\b|\b(?:standalone|stand-alone|separate|independent)\s+(?:introductory\s+|posture\s+)?(?:assessment|experience|consultation)\b)/iu.test(text);
}
// Readable staff participation can preserve, but never independently
// establish, a customer-selected treatment. No clinical advice, commercial
// claim, competing service, unknown echo or ownership instruction is a bridge.
function isVerifiedSameServiceStaffBridge(turn,treatment,candidates){
  if(!isVerifiedStaffTurn(turn)||turn.pricingVerifiedStaffText!==true||
    turn.pricingBusinessAppPlaceholder===true||turn.verifiedOutboundImageUrl)return false;
  const copy=pricingMessageText(turn).replace(STAFF_MESSAGE,"").trim();
  // A staff question deferring suitability to assessment is not a newly
  // disclosed contraindication or a claim that treatment is safe.
  const safetyCopy=copy.replace(/(?:再|先)?评估[^。！？!?\n]{0,24}是否(?:适合|適合)(?:您|你)(?=[～~。！？!?\s]*$)/u," ");
  if(!copy||hasClinicalMediaRisk(safetyCopy)||TOPIC_RESET.test(copy)||
    /\[unsupported|message deleted|\b(?:RM|MYR)\s*\d|[价價][钱錢格位]|收费|收費|优惠|優惠|配套|套餐|\b(?:price|cost|harga|package|offer|free)\b/iu.test(copy))return false;
  const names=findServicesInText(copy,candidates);
  return names.includes(treatment)&&!assistantIntroducesCompetingPaidService(turn,treatment,candidates);
}
function isVerifiedRoutineAssessmentStep(turn,candidates){
  if(turn?.role!=="assistant"||turn.pricingDeliveredBotMessage!==true||
     turn.verifiedOutboundImageUrl||isVerifiedStaffTurn(turn))return false;
  const copy=pricingMessageText(turn);
  const names=[...new Set(findServicesInText(copy,candidates))];
  const routineEnglish =
    /\b(?:practitioner|therapist)\s+will\s+first\s+(?:do|carry out|conduct|perform|provide)\b[^.!?]{0,100}\b(?:posture|body)\s+assessment\b/iu.test(copy)&&
    /\b(?:to\s+(?:see|understand|assess|evaluate|identify|determine)|so\s+(?:we|they)\s+can)\b/iu.test(copy);
  // A routine Chinese assessment before the chosen treatment is the same
  // conversational step as the English version, not another paid service.
  // Do not classify a separately advertised free experience as this step.
  const routineChinese =
    /(?:先.{0,24}(?:中医师|中醫師|治疗师|治療師)|(?:中医师|中醫師|治疗师|治療師).{0,16}先).{0,40}(?:体态|體態|身体|身體)评估/iu.test(copy.replace(/評估/gu,"评估")) &&
    /(?:了解|评估|評估|看看).{0,32}(?:情况|情況|状态|狀態|需求|部位|适合|適合|调理|調理|体态线条|體態線條|调整|調整|放松|放鬆)/u.test(copy);
  return !isSeparateAssessmentOffer(copy)&&names.length===1&&names[0]==="1对1体态评估"&&
    (routineEnglish||routineChinese)&&
    !/(?:\b(?:RM|MYR)\s*\d|\b(?:free|complimentary|fee|fees|charges?|price|cost|separate|different treatment|another treatment|also offer|package)\b|免费|免費|收费|收費|另外|配套|正式(?:疗程|療程)|单独|單獨|只做|(?:评估|評估)\s*[+＋]\s*[体體]验(?![^。！？!?\n]{0,40}(?:了解|看看|再根据|再根據|再看|确定|確定|调整|調整)))/iu.test(copy);
}

// A delivered explanation of the customer's own named treatment may include
// the routine preliminary assessment. A separate offer or treatment menu
// is not equivalent. This establishes the topic, not the price.
function isNamedRoutineAssessmentStep(turn,candidates,customer,services,aliases){
  if(turn?.role!=="assistant"||turn.pricingDeliveredBotMessage!==true||
    turn.verifiedOutboundImageUrl||isVerifiedStaffTurn(turn)||customer?.role!=="user")return null;
  const selected=safeServiceFromCustomer(pricingMessageText(customer),services,aliases)?.name;
  if(!selected||selected==="1对1体态评估"||hasClinicalMediaRisk(pricingMessageText(customer)))return null;
  const copy=pricingMessageText(turn);
  if(isSeparateAssessmentOffer(copy)||/(?:免费|免費|另(?:外)?收[费費]|正式(?:疗程|療程)|只做|单独|單獨|独立|獨立|\b(?:free|complimentary|separately|standalone|price|fee|cost|RM|MYR)\b)/iu.test(copy))return null;
  // A final question about the customer's concerns is not a treatment menu.
  const facts=copy.replace(/[\uFE0E\uFE0F]/gu,"").replace(/(?:^|(?<=[。.!！?？])\s*|(?<=\p{Extended_Pictographic})\s+)(?:你|您)(?:目前|现在|現在)?主要(?:是)?(?:觉得|覺得|困扰|困擾|在意)[^。！？!?\n]*[?？]\s*$/u,"")
    .replace(/(?:产后|產後)(?:的)?(?:体态|體態|身材|身体|身體)(?:改变|改變|变化|變化)/gu," ");
  if(!/(?:先.{0,25}(?:体态评估|體態評估).{0,12}(?:体验|體驗).{0,25}再根据|first.{0,65}(?:posture|body) assessment.{0,35}(?:experience).{0,40}(?:to understand|to assess|to see))/iu.test(facts))return null;
  const names=findServicesInText(facts,candidates);
  return names.includes(selected)&&!names.some(name=>name!==selected&&name!=="1对1体态评估")?selected:null;
}
function assistantIntroducesCompetingPaidService(turn, chosenService, candidates) {
  if(chosenService!=="1对1体态评估"&&isVerifiedRoutineAssessmentStep(turn,candidates))return false;
  const message = pricingMessageText(turn);
  // "产后体态改变" describes a possible concern, not a customer or bot
  // selection of the separately configured "产后调理" paid treatment.
  // Strip ONLY these exact concern phrases; an actual "产后调理" mention
  // continues to block automated prices for a different service.
  let serviceMentions = message.replace(
    /(?:产后|產後)(?:的)?(?:体态|體態|身材|身体|身體)(?:改变|改變|变化|變化)/gu, " "
  );
  // A Pulse Wave explanation may describe postpartum conditioning as ONE use
  // of the customer-selected treatment. "产后调理" is also a separate
  // configured service, so an ordinary explanation must not silently erase
  // the customer's Pulse Wave price context. Only suppress that overlapping
  // name in the SAME descriptive clause, never when staff/bot presents a
  // second treatment, a choice, a package, or a distinct price.
  if (chosenService === "脉冲波调理") {
    serviceMentions = serviceMentions.split(/([。！？!?\n])/u).map(clause => {
      if (!/(?:脉冲|脈衝|pulse[\s-]*(?:energy[\s-]*)?wave)/iu.test(clause) ||
          !/(?:主要是|(?:仪器|儀器).{0,24}(?:辅助|輔助)|用于|用於|用来|用來|适用于|適用於|作为|作為|\bused\s+(?:for|in)\b)/iu.test(clause) ||
          /(?:另外|另一个|另一项|另一種|另一种|还(?:有(?!人)|提供)|也(?:有(?!人)|提供)|分开|分開|分别|分別|独立|獨立|\b(?:another|separate|alternatively|also\s+offer)\b)/iu.test(clause) ||
          /\b(?:RM|MYR)\s*[1-9]\d+/iu.test(clause)) return clause;
      return clause.replace(/(?:产后|產後)(?:调理|調理)/gu, " ");
    }).join("");
    // A delivered Pulse Wave explanation can list its applications in a
    // separate sentence, or ask which body concern the customer has. Those
    // descriptions are not new service offers. Restrict this interpretation
    // to the established service's own explanation; never erase an actual
    // alternative, standalone offer or staff message.
    if (turn?.pricingDeliveredBotMessage===true && !turn.verifiedOutboundImageUrl &&
        !isVerifiedStaffTurn(turn) &&
        findServicesInText(message,candidates).includes(chosenService)) {
      serviceMentions=serviceMentions.split(/([。！？!?\n])/u).map(clause=>{
        if (/(?:另外|另一个|另一项|另一種|另一种|分开|分開|分别|分別|独立|獨立|单独|單獨|也(?:有提供|可以做|可以选择|可以選擇)|还(?:有提供|可以做)|(?:选择|選擇|想做|想了解哪项|想了解哪項).{0,20}(?:疗程|療程|护理|護理)|\b(?:another|separate|alternatively|also\s+offer)\b|\b(?:RM|MYR)\s*\d)/iu.test(clause)) return clause;
        if (/(?:想做|要做|建议做|建議做|推荐做|推薦做|选择|選擇|预约|預約|安排).{0,12}(?:产后|產後)(?:调理|調理)/u.test(clause))return clause;
        const applicationList=/(?:常见|常見|主要|通常).{0,24}(?:像是|包括|包含|用于|用於|咨询方向|諮詢方向).{0,90}(?:线条|線條|肌肉|紧绷|緊繃|放松|放鬆|体态|體態)/u.test(clause);
        const concernQuestion=/(?:你|您).{0,18}(?:在意|困扰|困擾|想改善|想加强|想加強).{0,100}(?:肚子|腹部|腰臀|线条|線條|肌肉|紧绷|緊繃)/u.test(clause);
        return applicationList||concernQuestion ? clause.replace(/(?:产后|產後)(?:调理|調理)/gu," ") : clause;
      }).join("");
    }
  }
  const mentioned = [...new Set(findServicesInText(serviceMentions, candidates))];
  // Neutro's normal replies often say "先做1对1体态评估+体验" without
  // repeating the word "免费". This introductory assessment is not a
  // competing paid treatment if it appears alongside the selected treatment.
  // A charge, another paid-service mention, or assessment without a clear
  // introductory cue still blocks price carryover.
  const assessmentIntro = /(?:先|首先).{0,36}(?:体态评估|體態評估).{0,12}(?:体验|體驗)/iu.test(message);
  const freeAssessment = /(?:免费|免費|complimentary|free|percuma)/iu.test(message);
  const safeIntroAssessment = chosenService !== "1对1体态评估" &&
    !isSeparateAssessmentOffer(message) &&
    mentioned.includes(chosenService) && mentioned.includes("1对1体态评估") &&
    (assessmentIntro || freeAssessment) &&
    !/\b(?:RM|MYR)\s*[1-9]\d{1,5}\b/iu.test(message);
  return mentioned.some(name => name !== chosenService &&
    !(safeIntroAssessment && name === "1对1体态评估"));
}

function isRecentPricingThread(turns, startIndex, now = Date.now()) {
  if (!Number.isFinite(now) || startIndex < 0 || startIndex >= turns.length)
    return false;
  let previous = -Infinity;
  for (const turn of turns.slice(startIndex)) {
    // Only trusted DB timestamps can authorize this *extended* carryover.
    // Synthetic/legacy histories without metadata fail closed.
    const time = turn?.pricingCreatedAtMs;
    if (!Number.isFinite(time) || time < now - CONTINUED_CONTEXT_MAX_AGE_MS ||
        time > now + 60_000 || time < previous) return false;
    previous = time;
  }
  return true;
}
const CONCERN_ANSWER = /^(?:产后|產後)\s*(?:体态|體態|身材|小腹|恢复状态|恢復狀態)[\s。!！]*$/iu;
const AGE_ANSWER = /^(?:大概|约|約|差不多|已经|已經)?\s*(?:\d{1,2}|一|二|两|兩|三|四|五|六|七|八|九|十|半)\s*(?:年|个月|個月|个?月|周|週|星期|天|日)[\s。!！]*$/iu;
const FREE_ASSESSMENT = /^(?:(?:请问|請問)\s*)?(?:(?:免费|免費)\s*)?(?:体态评估|體態評估|评估|評估|1\s*[对對]\s*1\s*评估)\s*(?:\+\s*体验|体验|體驗)?\s*(?:是|有)?\s*(?:免费|免費|收费|收費|要钱|要錢|吗|嗎)?[\s?？。!！]*$/iu;
const ASK_CONCERN = /(?:在意|担心|擔心|想改善|主要|还是|還是).{0,100}(?:产后|產後)|(?:产后|產後).{0,60}(?:吗|嗎|呢|[?？])/iu;
const ASK_AGE = /(?:生完|生产|生產|分娩|产后|產後).{0,80}(?:多久|多长|多長|几年|幾年|时间|時間|了呢|了吗|了嗎|[?？])/iu;

function isContinuedTreatmentPriceQuestion(text) {
  const current = String(text || "").trim();
  return current.length > 0 && current.length <= 60 &&
    (SESSION_AMOUNT.test(current) ||
      /^(?:请问|請問)?\s*(?:疗程|療程|护理|護理|治疗|治療|rawatan|treatment|service)\s*(?:多少钱|多少錢|几多钱|幾多錢|价钱|價錢|价格|價格|收费|收費|费用|費用|price|cost|harga)[\s?？。!！]*$/iu.test(current) ||
      /^(?:(?:请问|請問|想问|想問)\s*)?(?:价钱|價錢|价格|價格|收费|收費|费用|費用)(?:呢|吗|嗎|呀)?[\s?？。!！]*$/iu.test(current) ||
      isStandalonePriceQuestion(current) || isContextualPriceReference(current) ||
      isFirstTrialAmountQuestion(current));
}

function resolveContinuedTreatmentPriceService({
  customerText, conversationHistory = [], services = [], serviceAliases = [],
  promotions = [], now = Date.now(),
} = {}) {
  const current = String(customerText || "").trim();
  if (!isContinuedTreatmentPriceQuestion(current) ||
      !hasExplicitPriceRequest(current) || hasClinicalMediaRisk(current) ||
      TOPIC_CHANGE.test(current)) return null;
  const candidates = serviceCandidates(services, serviceAliases);
  if (findServicesInText(current, candidates).length) return null;
  const turns = (Array.isArray(conversationHistory) ? conversationHistory : [])
    .filter(x => x?.role === "user" || x?.role === "assistant");
  if (turns.at(-1)?.role !== "user" ||
      typeof turns.at(-1)?.content !== "string" ||
      pricingMessageText(turns.at(-1)).trim() !== current) return null;
  const before = turns.slice(0, -1);
  const customerIndexes = before.flatMap((x, i) => x.role === "user" ? [i] : []).slice(-4);
  const lastAssistant = before.at(-1);
  if (customerIndexes.length < 1 || lastAssistant?.role !== "assistant" ||
      isVerifiedStaffTurn(lastAssistant)) return null;

  for (let pos = customerIndexes.length - 1; pos >= 0; pos--) {
    const index = customerIndexes[pos];
    const source = pricingMessageText(before[index]).trim();
    if (typeof before[index]?.content !== "string" || !source ||
        TOPIC_CHANGE.test(source)) return null;
    const named = safeServiceFromCustomer(source, services, serviceAliases);
    const mentions = findServicesInText(source, candidates);
    if (!named || mentions.length !== 1 || named.name !== mentions[0] ||
        !/(?:有兴趣|有興趣|感兴趣|感興趣|想了解|想知道|想问|想問|interested|enquir|inquir|berminat|nak\s+tahu|mahu\s+tahu)/iu.test(source)) continue;
    if (hasClinicalMediaRisk(source) || !currentPricePackageOptions(named.name, promotions, now).length ||
        !isRecentPricingThread(turns, index, now)) return null;
    // A Before & After caption may be the latest assistant turn and say only
    // "体态". Require the customer's independently named service to appear
    // in at least one assistant response in the same uninterrupted exchange.
    // Do not use an ad name, CRM field or model label as the sole anchor.
    const nextCustomerIndex = before.findIndex((turn, i) =>
      i > index && turn.role === "user");
    const assistantAfterChoice = before.slice(
      index + 1, nextCustomerIndex < 0 ? before.length : nextCustomerIndex
    );
    if (!assistantAfterChoice.length || assistantAfterChoice.length > 4 ||
        assistantAfterChoice.some(turn =>
          turn.role !== "assistant" || isVerifiedStaffTurn(turn) ||
          !pricingMessageText(turn).trim()) ||
        !assistantAfterChoice.some(turn => {
          const response = pricingMessageText(turn);
          return response.includes(named.name) ||
            (named.name === "骨盆调理" && response.includes("骨盆"));
        })) return null;
    for (let i = index + 1; i < before.length; i++) {
      const turn = before[i], value = pricingMessageText(turn).trim();
      if (!value || isVerifiedStaffTurn(turn)) return null;
      if (turn.role !== "user") continue;
      if (typeof turn.content !== "string") return null;
      if (TOPIC_CHANGE.test(value)) return null;
      // Several automatic Before & After captions may follow the previous
      // answer. A fee question can still refer to its earlier assessment
      // invitation, but must never cross a different customer or STAFF turn.
      let previousCustomer = i - 1;
      while (previousCustomer >= 0 && before[previousCustomer].role !== "user")
        previousCustomer--;
      const replies = before.slice(previousCustomer + 1, i);
      if (!replies.length || replies.length > 4 ||
          replies.some(x => x.role !== "assistant" ||
            isVerifiedStaffTurn(x) || !pricingMessageText(x).trim())) return null;
      const question = replies.map(pricingMessageText).join("\n");
      if (FREE_ASSESSMENT.test(value) && /(?:评估|評估|体验|體驗)/iu.test(question)) continue;
      if (CONCERN_ANSWER.test(value) && ASK_CONCERN.test(question)) continue;
      if (AGE_ANSWER.test(value) && ASK_AGE.test(question)) continue;
      return null;
    }
    return named;
  }
  return null;
}

// A customer can answer an automated appointment question ("weekday") AND
// ask for the treatment's price in the same message. Do not mistake that for
// a new service enquiry, but never use CRM/ad/model guesses as price authority.
//
// This path is deliberately narrower than ordinary price-context carryover:
// - real, recent customer-authored single-treatment choice + bot confirmation
// - immediate bot question about scheduling
// - current customer message both answers scheduling AND explicitly asks price
// - no staff intervention, topic switch, ambiguity or stale conversation
// - trusted conversationStore timestamps for every turn
const BOOKING_RESPONSE_WITH_PRICE =
  /(?:\b(?:weekdays?|weekends?|working\s+days?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b|平日|平时|平時|周末|週末|工作日|星期[一二三四五六日天]|礼拜[一二三四五六日天])/iu;
const BOOKING_TIME_QUESTION =
  /(?:\b(?:weekday|weekend|available|availability|which\s+day|what\s+day|when|appointment|booking|time\s+slot)\b|平日|平时|平時|周末|週末|哪天|哪一[天日]|星期几|星期幾|几时|幾時|时段|時段|什么时候|什麼時候|哪(?:个|個)?时间|哪(?:个|個)?日期|预约|預約)/iu;
const OTHER_PRICE_SUBJECT =
  /(?:其他|其它|另外|别的|別的|不(?:是|要|想)|another|other|different)\s*(?:疗程|療程|治疗|治療|护理|護理|项目|項目|package|treatment|service|rawatan)/iu;

function resolveBookingResponsePriceService({
  customerText, conversationHistory = [], services = [], serviceAliases = [],
  now = Date.now(),
} = {}) {
  const current = String(customerText || "").trim();
  if (!current || current.length > 115 || !BOOKING_RESPONSE_WITH_PRICE.test(current) ||
      !hasExplicitPriceRequest(current) || hasClinicalMediaRisk(current) ||
      TOPIC_CHANGE.test(current) || TOPIC_RESET.test(current) ||
      OTHER_PRICE_SUBJECT.test(current) || BROAD_PRICE_QUESTION.test(current) ||
      !Number.isFinite(now)) return null;

  const candidates = serviceCandidates(services, serviceAliases);
  // Current message must refer back to a treatment, never name a new one.
  if (findServicesInText(current, candidates).length) return null;

  const turns = (Array.isArray(conversationHistory) ? conversationHistory : [])
    .filter(x => x?.role === "user" || x?.role === "assistant");
  if (turns.length < 3 || turns.length > 30 ||
      turns.at(-1)?.role !== "user" ||
      typeof turns.at(-1).content !== "string" ||
      turns.at(-1).content.trim() !== current ||
      turns.at(-2)?.role !== "assistant" ||
      isVerifiedStaffTurn(turns.at(-2)) ||
      !BOOKING_TIME_QUESTION.test(pricingMessageText(turns.at(-2)))) return null;

  // Scope the search to a small, uninterrupted conversation, not the entire
  // account's earlier sales history. The most recent customer-selected
  // treatment must match any single-service anchor in the scheduling prompt.
  const latest = turns.slice(-16);
  for (let i = latest.length - 2; i >= 0; i--) {
    const turn = latest[i];
    const text = pricingMessageText(turn).trim();
    if (turn.role === "assistant") {
      if (isVerifiedStaffTurn(turn)) return null;
      continue;
    }
    if (typeof turn.content !== "string" || !text ||
        TOPIC_CHANGE.test(text) || TOPIC_RESET.test(text) ||
        OTHER_PRICE_SUBJECT.test(text) || hasClinicalMediaRisk(text)) return null;
    // "调整骨盆" contains the incidental two-character substring "整骨".
    // Both independently configured aliases can otherwise match, despite
    // the customer naming only their pelvis. Normalize ONLY this exact
    // customer-authored phrase, never a general ambiguous multi-service text.
    const plainPelvicChoice = /^(?:调整|調整)\s*骨盆[。.!！]*$/u.test(text)
      ? services.find(service => service?.name === "骨盆调理") || null : null;
    const mentions = plainPelvicChoice
      ? ["骨盆调理"] : findServicesInText(text, candidates);
    const selected = plainPelvicChoice || safeServiceFromCustomer(text, services, serviceAliases);
    if (mentions.length > 1 || (mentions.length && (!selected ||
        mentions[0] !== selected.name))) return null;
    if (!selected) {
      // The immediate booking assistant must follow a customer topic,
      // not a long chain of unrelated user messages.
      if (!hasExplicitPriceRequest(text) &&
          !/(?:\b(?:weekday|weekend)\b|平日|周末|週末|星期|时间|時間|价钱|價錢|价格|價格|费用|費用|单次|單次|price|harga|多少钱|多少錢|骨盆|小腹|体态|體態|脸|臉)/iu.test(text)) return null;
      continue;
    }
    // Real DB timestamps are mandatory to carry commercial context.
    const globalIndex = turns.length - latest.length + i;
    if (!isRecentPricingThread(turns, globalIndex, now)) return null;
    const assistantServices = findServicesInText(
      pricingMessageText(turns.at(-2)), candidates
    );
    if (assistantServices.length !== 1 ||
        assistantServices[0] !== selected.name) return null;
    return selected;
  }
  return null;
}

// Carry a customer-selected treatment across a few bot-invited concern,
// scheduling or location answers. Never rely on the ad/CRM or the model's guess.
// A trusted, staff-free continuous session is mandatory for any price quote.
const PRICE_CONCERN_BRIDGE =
  /(?:紧致|緊緻|下颚线|下顎線|轮廓|輪廓|法令纹|法令紋|咬肌|双下巴|雙下巴|脸型|臉型|小腹|腰臀|体态|體態|firmness|jawline|contour|nasolabial|pelvis|松弛|鬆弛|下垂|面颊|面頰)/iu;
const PRICE_ADMIN_BRIDGE =
  /^(?:(?:请问|請問)\s*)?(?:location|address|hours|where|地址|地点|地點|位置|在哪里|在哪裡|平日|周末|週末|weekdays?|weekends?|周[一二三四五六日]|星期[一二三四五六日]|ok|好的)[\s?!？。!！]*$/iu;
const PRICE_CUSTOMER_INTEREST =
  /(?:有兴趣|有興趣|感兴趣|感興趣|想了解|想知道|想问|想問|interested|enquir|inquir|berminat|nak\s+tahu|mahu\s+tahu)/iu;
const PRICE_BOT_CONCERN_INVITATION =
  /(?:在意|想改善|主要|哪一|哪个|哪個|哪块|哪塊|部位|方面|concern|which\s+(?:part|area)|what\s+(?:area|concern))/iu;
const PRICE_CONCERN_CONTINUATION_MAX_MS = 3 * 60 * 60 * 1000;

function resolveAnsweredConcernPriceService({
  customerText, conversationHistory = [], services = [], serviceAliases = [],
  now = Date.now(),
} = {}) {
  const current = String(customerText || "").trim();
  if (!current || current.length > 90 || !hasExplicitPriceRequest(current) ||
      hasClinicalMediaRisk(current) || TOPIC_CHANGE.test(current) ||
      TOPIC_RESET.test(current) || BROAD_PRICE_QUESTION.test(current)) return null;
  const candidates = serviceCandidates(services, serviceAliases);
  if (findServicesInText(current, candidates).length) return null;
  const turns = (Array.isArray(conversationHistory) ? conversationHistory : [])
    .filter(turn => turn?.role === "user" || turn?.role === "assistant");
  if (turns.length < 5 || turns.at(-1)?.role !== "user" ||
      pricingMessageText(turns.at(-1)).trim() !== current) return null;
  const selectedCustomerIndexes = turns.flatMap((turn, i) =>
    turn.role === "user" && i < turns.length - 1 ? [i] : []);
  // An active service selection may be several turns old, but cannot be
  // carried through arbitrary chats, missing timestamps or an intervening staff.
  for (const i of selectedCustomerIndexes.slice(-4).reverse()) {
    const choiceText = pricingMessageText(turns[i]).trim();
    const selected = safeServiceFromCustomer(choiceText, services, serviceAliases);
    if (!selected) {
      if (TOPIC_CHANGE.test(choiceText) || TOPIC_RESET.test(choiceText) ||
          hasClinicalMediaRisk(choiceText)) return null;
      continue;
    }
    if (findServicesInText(choiceText, candidates).length !== 1 ||
        !PRICE_CUSTOMER_INTEREST.test(choiceText) ||
        hasClinicalMediaRisk(choiceText) ||
        !isRecentPricingThread(turns, i, now) ||
        now - turns[i].pricingCreatedAtMs > PRICE_CONCERN_CONTINUATION_MAX_MS ||
        turns.slice(i).some(isVerifiedStaffTurn)) return null;
    const next = turns.slice(i + 1, -1);
    const customerBridges = next.filter(turn => turn.role === "user");
    if (!customerBridges.length || customerBridges.length > 3) return null;
    let confirmedByBot = false, invitedConcern = false, bridgedConcern = false;
    for (const turn of next) {
      const message = pricingMessageText(turn).trim();
      if (!message) return null;
      const mentions = [...new Set(findServicesInText(message, candidates))];
      if (turn.role === "assistant"
        ? assistantIntroducesCompetingPaidService(turn, selected.name, candidates)
        : mentions.some(name => name !== selected.name)) return null;
      if (turn.role === "assistant") {
        if (mentions.includes(selected.name)) confirmedByBot = true;
        if (PRICE_BOT_CONCERN_INVITATION.test(message)) invitedConcern = true;
      } else {
        if (hasClinicalMediaRisk(message) ||
            hasExplicitPriceRequest(message) ||
            TOPIC_CHANGE.test(message) || TOPIC_RESET.test(message) ||
            mentions.length) return null;
        if (PRICE_CONCERN_BRIDGE.test(message)) {
          if (!invitedConcern) return null;
          bridgedConcern = true;
        } else if (!PRICE_ADMIN_BRIDGE.test(message)) return null;
      }
    }
    // Last assistant must acknowledge the customer's latest exchange without
    // switching service; it need not repeat the full treatment name.
    if (next.at(-1)?.role !== "assistant" ||
        !confirmedByBot || !bridgedConcern) return null;
    return selected;
  }
  return null;
}

// "Both" can mean the two body concerns, NOT two treatments. If the bot just
// asked which treatment price, recover only the already independently verified
// treatment amount; ask which other service the customer means.
function resolveAnsweredConcernBothContinuation({
  customerText, conversationHistory = [], services = [], serviceAliases = [],
  now = Date.now(),
} = {}) {
  const current = String(customerText || "").trim();
  if (!/^(?:(?:两|兩|2)\s*(?:项|項|个|個|种|種)?\s*(?:都想要?了解|都想知道|都要了解)|both\s+(?:please|of them)?)[\s!！。?？😆]*$/iu.test(current)) return null;
  const turns = (Array.isArray(conversationHistory) ? conversationHistory : [])
    .filter(turn => turn?.role === "user" || turn?.role === "assistant");
  const question = turns.at(-2), priorPrice = turns.at(-3);
  if (question?.role !== "assistant" || priorPrice?.role !== "user" ||
      isVerifiedStaffTurn(question) ||
      !/(?:哪.{0,12}(?:疗程|療程|价钱|價錢|价格|價格)|(?:which|what).{0,45}(?:treatment|price|cost))/iu.test(pricingMessageText(question)) ||
      !hasExplicitPriceRequest(pricingMessageText(priorPrice)) ||
      !isRecentPricingThread(turns, turns.length - 3, now) ||
      hasClinicalMediaRisk(pricingMessageText(priorPrice))) return null;
  return resolveAnsweredConcernPriceService({
    customerText: pricingMessageText(priorPrice),
    conversationHistory: turns.slice(0, -2), services, serviceAliases, now,
  });
}

// Narrow legacy-safe case: the current amount question immediately follows
// the FIRST customer-authored treatment selection, with only recent automated
// assistant replies/photos between them. Unlike the extended assessment thread,
// there may be no intervening customer turns and no staff messages.
function resolveRecentFirstTreatmentPriceService(args = {}) {
  const turns = (Array.isArray(args.conversationHistory) ?
    args.conversationHistory : []).filter(x =>
    x?.role === "user" || x?.role === "assistant");
  if (turns.filter(x => x.role === "user").length !== 2 ||
      turns.at(0)?.role !== "user" ||
      turns.at(-1)?.role !== "user") return null;
  return resolveContinuedTreatmentPriceService(args);
}

function resolveVerifiedPriceFollowUpService({
  customerText, conversationHistory = [], services = [], serviceAliases = [],
  promotions = [], allowContinuedPriceContext = false, now=Date.now(),
} = {}) {
  const current = String(customerText || "").trim();
  if (!current || current.length > 115 ||
      !(hasExplicitPriceRequest(current) || isStandalonePriceQuestion(current)) ||
      TOPIC_RESET.test(current) || BROAD_PRICE_QUESTION.test(current)) return null;

  const bookingResponse = resolveBookingResponsePriceService({
    customerText: current, conversationHistory, services, serviceAliases, now,
  });
  if (bookingResponse) return bookingResponse;

  if (allowContinuedPriceContext === true) {
    const continued = resolveContinuedTreatmentPriceService({
      customerText: current, conversationHistory, services, serviceAliases, promotions, now,
    });
    if (continued) return continued;
  }
  // Applies in Off/Shadow only to the first customer-selected treatment
  // and its immediately following direct price question. This does not
  // activate the broader multi-turn assessment recovery.
  const firstPrice = resolveRecentFirstTreatmentPriceService({
    customerText: current, conversationHistory, services, serviceAliases, promotions, now,
  });
  if (firstPrice) return firstPrice;
  const candidates = serviceCandidates(services, serviceAliases);
  // A current multi-service or mixed-treatment enquiry is not a short,
  // service-free follow-up. Do not fall back to an older service.
  if (findServicesInText(current, candidates).length) return null;

  const turns = (Array.isArray(conversationHistory) ? conversationHistory : [])
    .filter((item) => item?.role === "user" || item?.role === "assistant");
  if (!turns.length) return null;

  let cursor = turns.length - 1;
  if (turns[cursor]?.role === "user" &&
      typeof turns[cursor].content === "string" &&
      turns[cursor].content.trim() === current) cursor -= 1;

  let priorCustomerTurns = 0;
  const bridging = [];
  while (cursor >= 0 && priorCustomerTurns < 2) {
    const turn = turns[cursor--];
    if (turn.role === "assistant") {
      // A staff reply breaks automatic price-context carryover, even when the
      // staff message asks a question naming a treatment.
      if (typeof turn.content !== "string" || STAFF_MESSAGE.test(turn.content.trim())) return null;
      continue;
    }
    priorCustomerTurns += 1;
    if (typeof turn.content !== "string" || !turn.content.trim()) return null;
    const text = turn.content.trim();
    if (TOPIC_RESET.test(text)) return null;

    const mentioned = findServicesInText(text, candidates);
    const named = safeServiceFromCustomer(text, services, serviceAliases);
    if (mentioned.length && !named) return null;
    if (named) {
      // Two intervening customer turns are permitted only when the newer turn
      // is a clearly related package discussion, not an unrelated subject.
      const options = currentPricePackageOptions(named.name, promotions, now);
      if (!options.length || !currentMatchesPromotion(current, options, promotions, now)) return null;
      // Only a standalone price follow-up, an explicit reference to "this/
      // that" treatment, or a named package can inherit the earlier service.
      // A new unconfigured subject ("按摩多少钱?", "massage price?") is a new
      // enquiry, not permission to quote the previous pelvic treatment.
      const namesCurrentPackage = findMentionedPromotionPackages(options, current).length > 0;
      if (!isStandalonePriceQuestion(current) &&
          !isContextualPriceReference(current) &&
          !namesCurrentPackage) return null;
      if (bridging.some((bridge) =>
        !PACKAGE_BRIDGE.test(bridge) ||
        !findMentionedPromotionPackages(options, bridge).length
      )) return null;
      // A bare "price?" requires recent customer service evidence, not an
      // assistant or advertisement that guessed the service.
      return named;
    }

    // Only a directly named package may bridge one customer turn between a
    // service name and a new question. Never use an anonymous "this" to bridge.
    if (!PACKAGE_BRIDGE.test(text)) return null;
    if (bridging.length) return null;
    bridging.push(text);
  }
  return null;
}

module.exports = {
  isContextualPriceReference, isContinuedTreatmentPriceQuestion,
  pricingMessageText, pricingContextAt, isVerifiedStaffTurn, isRecentPricingThread,
  assistantIntroducesCompetingPaidService, isVerifiedRoutineAssessmentStep, isNamedRoutineAssessmentStep, isSeparateAssessmentOffer, isVerifiedSameServiceStaffBridge,
  resolveContinuedTreatmentPriceService, resolveVerifiedPriceFollowUpService,
  resolveRecentFirstTreatmentPriceService, resolveBookingResponsePriceService,
  resolveAnsweredConcernPriceService, resolveAnsweredConcernBothContinuation,
};
