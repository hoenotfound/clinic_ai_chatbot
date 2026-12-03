"use strict";
const {hasClinicalMediaRisk}=require("./aiReviewPolicy");
const {isActiveSafetyConcern,isExplicitStaffRequest,checkKeywordTriggers}=require("./attentionTriggers");
const {isDefiniteAppointmentCancellation}=require("./appointmentCancellationSafety");
const {hasExplicitPriceRequest}=require("./customerEnquiryEvidence");
const {pricingMessageText,isVerifiedStaffTurn}=require("./priceFollowUpContext");
const {isBusinessLocationQuestion}=require("./verifiedPricingBusinessFacts");

// These are current-turn boundaries, not reply scripts or price authority.
// Do not infer personal suitability from a prior medical disclosure.
const CONDITION=/(?:血瘤|肌腺瘤|腺肌症|肌瘤|肿瘤|腫瘤|\b(?:fibroids?|adenomyosis|ha?emangiomas?|tumou?rs?)\b)/iu;
const AMOUNT_CONFIRM=/^(?:(?:一|1|每)次\s*(?:是|要)?\s*(?:RM|MYR)?\s*(\d{2,5})|(?:RM|MYR)\s*(\d{2,5})\s*(?:per|a|each)\s*(?:session|visit)|(?:RM|MYR)\s*(\d{2,5})\s*(?:satu|setiap)\s*sesi)[\s?？。!！]*$/iu;
const AFTER=/^(?:过后呢|過後呢|之后呢|之後呢|然后呢|然後呢|那之后呢|what about after(?: that)?|and after(?: that)?|selepas itu bagaimana|lepas tu macam mana)[\s?？。!！]*$/iu;
const FREQUENCY=/^(?:(?:一般|通常|大概|请问|請問)?\s*(?:(?:多久|隔多久|几久|幾久)(?:做|护理|護理|调理|調理)?一次|(?:一|每|1)(?:个|個)?(?:月|星期|周|週)(?:做|护理|護理|调理|調理)?(?:一|1)次|(?:一|每|1)(?:个|個)?(?:月|星期|周|週)(?:做|护理|護理|调理|調理)?几次)(?:[?？,， ]*(?:还是如何|還是如何|还是怎样|還是怎樣|还是怎么安排|還是怎麼安排|吗|嗎|呢))?|how often(?: is (?:it|the treatment)| do (?:people|customers) (?:usually )?(?:come|have treatment))?|(?:once a (?:month|week))(?: or how often)?|berapa kerap(?: rawatan)?|sebulan sekali(?: atau macam mana)?)[\s?？。!！]*$/iu;
const HOURS=/^(?:营业时间|營業時間|几点开门|幾點開門|几点关门|幾點關門|opening hours|business hours|what time (?:do you open|do you close)|waktu operasi|pukul berapa buka)[\s?？。!！]*$/iu;
function recentPriceAnchor(history, current, now){
  const turns=Array.isArray(history)?history.slice(-14):[];
  if(turns.at(-1)?.role==="user"&&pricingMessageText(turns.at(-1)).trim()===current)turns.pop();
  // Do not carry an old quote across staff ownership or an unrelated topic.
  for(let i=turns.length-1;i>=0;i--){
    const turn=turns[i],value=pricingMessageText(turn).trim();
    if(isVerifiedStaffTurn(turn))return null;
    if(turn.role==="assistant"&&turn.pricingDeliveredBotMessage===true&&!turn.verifiedOutboundImageUrl&&
      Number.isFinite(turn.pricingCreatedAtMs)&&now-turn.pricingCreatedAtMs>=0&&now-turn.pricingCreatedAtMs<=3600000&&
      /\b(?:RM|MYR)\s*\d{2,5}\b/iu.test(value)&&
      /(?:配套|优惠|優惠|体验|體驗|package|trial|promo|pakej)/iu.test(value))return value;
    if(turn.role==="user"&&!AMOUNT_CONFIRM.test(value)&&!hasExplicitPriceRequest(value)&&!hasClinicalMediaRisk(value)&&!CONDITION.test(value))return null;
  }
  return null;
}
function routineReviewTurnKind({customerText,history,now=Date.now()}={}){
  const current=String(customerText||"").normalize("NFKC").trim();
  if(!current||current.length>150||CONDITION.test(current)||hasClinicalMediaRisk(current)||
    checkKeywordTriggers(current)||isActiveSafetyConcern(current)||isExplicitStaffRequest(current)||
    isDefiniteAppointmentCancellation(current))return null;
  if(FREQUENCY.test(current))return "frequency";
  if(HOURS.test(current)||isBusinessLocationQuestion(current))return "administrative";
  const amount=AMOUNT_CONFIRM.exec(current);
  if(amount||AFTER.test(current)){
    if(!amount){
      const previous=(Array.isArray(history)?history:[]).filter(turn=>turn?.role==="user");
      if(pricingMessageText(previous.at(-1)).trim()===current)previous.pop();
      const last=pricingMessageText(previous.at(-1)).trim();
      if(!AMOUNT_CONFIRM.test(last)&&!hasExplicitPriceRequest(last))return null;
    }
    const anchor=recentPriceAnchor(history,current,now);
    if(!anchor)return null;
    if(amount&&!new RegExp("\\b(?:RM|MYR)\\s*"+(amount[1]||amount[2]||amount[3])+"\\b","iu").test(anchor))return null;
    return amount?"price_confirmation":"subsequent_price";
  }
  if(hasExplicitPriceRequest(current))return "price";
  return null;
}

// The corrected model still enters the usual factual/price verification
// pipeline. No new booking, service-image, or sales-state authority.
function acceptRoutineReviewCorrection(parsed,kind){
  if(!kind||parsed?.structured!==true||!["normal","review_required"].includes(parsed.outcome)||
    (parsed.outcome==="review_required"&&parsed.reviewType!=="information")||
    parsed.bookingReady||parsed.serviceQuery||parsed.details?.appointmentScheduling||
    parsed.details?.appointmentPreference||parsed.details?.appointmentProposal||
    parsed.details?.appointmentIntent||parsed.details?.salesFollowUpIntent)return false;
  if((kind==="frequency"||kind==="administrative")&&(parsed.priceQuery||parsed.packageQuery))return false;
  const reply=String(parsed.text||"").trim();
  if(!reply||reply.length>800||/Staff review requested|您的问题已记录并交由中医师进一步评估/iu.test(reply))return false;
  // This extra correction cannot authorize a personal regimen or medical
  // clearance. The ordinary current-turn safeguards also run afterwards.
  if(/(?:保证|保證|根治|一定有效|绝对安全|絕對安全|没有风险|沒有風險|可以放心|你(?:的情况)?(?:很适合|很適合|可以做|适合做|適合做|应该做|應該做|需要每|建议你每)|(?:建议|建議)(?:您|你).{0,12}(?:每|次|星期|周|週)|\b(?:guaranteed|no risk|safe for you|you can safely|you are suitable|you should (?:come|have|do|receive)|you need (?:weekly|monthly)|cure|selamat untuk anda|anda perlu menjalani|anda sesuai|dijamin|sembuh)\b)/iu.test(reply))return false;
  if(kind==="frequency"&&/(?:\b(?:RM|MYR)\s*\d|优惠|優惠|促销|促銷|\b(?:promo|discount|diskaun)\b)/iu.test(reply))return false;
  return true;
}
module.exports={routineReviewTurnKind,acceptRoutineReviewCorrection};
