"use strict";

const {hasMismatchedPackageQuantity,verifiedPricesForService,isSafeUnquotedReply,verifiedSharedFacialOffer,hasSharedFacialOfferMarker,localizedPriceServiceName}=require("./verifiedPriceReply");
const {monetaryClaims,normalizeMoneyText,configuredPackageMoney}=require("./myrAmountClaims");
const {getActivePromotions,promotionPackages}=require("./activePromotion");
const {serviceCandidates,findServicesInText}=require("./conversationPromptContext");

// Recheck the selected package identities, amounts and known terms against
// current settings, without making a new customer intent decision. Text-only
// and legacy service-price paths do not gain media permission.
// Capture the commercial terms at approval time without changing the
// customer-intent result. A settings edit with the same payable amount but
// different original price, voucher, session unit or shared campaign is
// still a changed offer.
function approvedPackageTermsSnapshot(decision,promotions,now=Date.now()){
  if(!decision?.prices?.length)return null;
  const active=getActivePromotions(promotions,new Date(now));
  const related=active.filter(p=>p.linkedService===decision.treatment);
  const automatic=related.filter(p=>p.sendOnPriceQuery===true);
  const campaigns=automatic.length?automatic:related;
  if(campaigns.length!==1)return null;
  const campaign=campaigns[0];
  const packages=promotionPackages(campaign);
  const terms=decision.prices.map(p=>{
    const option=packages.find(q=>q.name===p.name);
    if(!option)return null;
    const money=configuredPackageMoney(option);
    return {name:p.name,normal:money?.normal??null,voucher:money?.voucher??null,
      afterVoucher:money?.afterVoucher??null,sessionsIncluded:option.pricing?.sessionsIncluded??null,
      title:option.title||"",sharedOfferKey:campaign.sharedOfferKey||null};
  });
  return terms.every(Boolean)?JSON.stringify(terms):null;
}

function approvedPackagePricesCurrent(decision,promotions,now=Date.now()){
  if(!decision?.treatment || !Array.isArray(decision.prices) || !decision.prices.length)return false;
  if(["3D 小颜术","9D 逆龄抗衰","3D + 9D 组合"].includes(decision.treatment) &&
     (decision.sharedOfferKey || hasSharedFacialOfferMarker(promotions,now))){
    const shared=verifiedSharedFacialOffer(promotions,now);
    if(!shared || (decision.sharedOfferKey && shared.key!==decision.sharedOfferKey) ||
       decision.prices.length!==1 || decision.prices[0].price!==shared.price)return false;
  }
  if(decision.packageTermsSnapshot && decision.packageTermsSnapshot!==approvedPackageTermsSnapshot(decision,promotions,now))return false;
  const current=verifiedPricesForService(decision.treatment,promotions,"",[],{
    allowTextOnlyOffers:true,approvedPackageNames:decision.prices.map(p=>p.name),now,
  });
  return Boolean(current?.length && decision.prices.every(p=>current.some(q=>
    q.name===p.name && q.price===p.price &&
    (p.afterVoucher===undefined || q.afterVoucher===p.afterVoucher) &&
    (p.sessionsIncluded===undefined || q.sessionsIncluded===p.sessionsIncluded) &&
    (p.title===undefined || String(q.title||"")===String(p.title||"")))));
}

// The configured formatter may state the voucher condition in a separate
// sentence. Match only a complete, scoped condition for approved packages,
// never an arbitrary mention of a voucher elsewhere in the answer.
function scopedVoucherConditions(text,facts,treatment){
  const required=facts.filter(p=>p.afterVoucher);
  const covered=new Set();
  if(!required.length)return covered;
  const normalize=value=>normalizeMoneyText(value).toLowerCase().replace(/\s+/gu," ").trim()
    .replace(/[\s\p{P}\p{S}]+$/gu,"").trim();
  const clauses=text.split(/\n+|[。！？!?;；]|\.(?!\d)|[😊🙂☺️]/u).map(normalize).filter(Boolean);
  // At most four options are authorized. A footer can cover the full
  // menu or any explicit subset, including an individually chosen option.
  for(const language of ["zh","en","ms"]){
    for(let mask=1;mask<(1<<required.length);mask++){
      const items=required.filter((_,i)=>mask&(1<<i));
      const names=items.map(p=>p.name==="Main offer"?localizedPriceServiceName(treatment,language):p.name).join(", ");
      const notes=language==="zh"?[names+" 的上述价格为使用优惠券后的价格"]:
        language==="en"?["The listed price for "+names+" is after applying the voucher","The listed "+names+" price is after applying the voucher"]:
        ["Harga "+names+" adalah selepas baucar"];
      if(notes.some(note=>clauses.includes(normalize(note))))for(const item of items)covered.add(item.name);
    }
  }
  return covered;
}

// Validate only monetary clauses, not repeated package names in explanatory
// paragraphs. Every amount must have a verified role and package association.
// Configured service aliases and localized names prevent cross-treatment quotes.
function finalApprovedQuoteStatus(reply,decision,{promotions=[],services=[],serviceAliases=[],now=Date.now()}={}){
  if(!Array.isArray(decision?.prices)||!decision.prices.length)return "not_applicable";
  if(decision.source==="numbered_price_menu" && hasMismatchedPackageQuantity(reply,decision.prices))return "unverified";
  const claims=monetaryClaims(reply);
  if(!claims.length)return isSafeUnquotedReply(reply)?"safe_unquoted":"unverified";
  const text=normalizeMoneyText(reply);
  const active=getActivePromotions(promotions,new Date(now));
  const applicable=active.filter(p=>p.linkedService===decision.treatment);
  const automatic=applicable.filter(p=>p.sendOnPriceQuery===true);
  const campaign=(automatic.length?automatic:applicable);
  const options=campaign.length===1?promotionPackages(campaign[0]):[];
  const facts=decision.prices.map(p=>{
    const option=options.find(q=>q.name===p.name);
    const offer=Number(String(p.price).slice(2));
    const configured=configuredPackageMoney(option);
    return {name:p.name,offer,sessionsIncluded:p.sessionsIncluded,normal:configured?.normal??null,
      voucher:configured?.voucher??null,afterVoucher:configured?.afterVoucher??p.afterVoucher??false};
  });
  if(facts.some(p=>!Number.isSafeInteger(p.offer)||p.offer<=0))return "unverified";
  const facial=["3D 小颜术","9D 逆龄抗衰","3D + 9D 组合"];
  const shared=facial.includes(decision.treatment)&&(decision.sharedOfferKey||hasSharedFacialOfferMarker(promotions,now));
  const candidates=serviceCandidates(services.length?services:[...new Set([decision.treatment,...active.map(p=>p.linkedService).filter(Boolean)])].map(name=>({name})),
    [...serviceAliases,...services.flatMap(s=>["en","ms"].map(lang=>({officialService:s.name,alias:localizedPriceServiceName(s.name,lang)})))]);
  const names=value=>findServicesInText(value,candidates);
  const otherNamed=value=>names(value).some(n=>n!==decision.treatment);
  const lines=text.split(/\r?\n|[;；，。]|,(?!\d)/u).map(s=>s.trim()).filter(Boolean);
  const paid=new Set();
  const conditioned=scopedVoucherConditions(text,facts,decision.treatment);
  let previousPackage=null;
  for(const line of lines){
    const money=monetaryClaims(line);
    const mentioned=facts.filter(p=>p.name!=="Main offer"&&line.toLowerCase().includes(p.name.normalize("NFKC").toLowerCase()));
    const unapprovedPackage=options.some(p=>p.name!=="Main offer"&&!facts.some(f=>f.name===p.name)&&line.toLowerCase().includes(p.name.normalize("NFKC").toLowerCase()));
    if(mentioned.length===1)previousPackage=mentioned[0];
    else if(mentioned.length>1)previousPackage=null;
    if(!money.length)continue;
    if(unapprovedPackage)return "unverified";
    if(/[?？❌🚫⛔]/u.test(line)||/(?:\b(?:maybe|perhaps|possibly|unconfirmed|estimated|tentative|mungkin|anggaran)\b|可能|大概|估计|估計|尚未确认|尚未確認|待确认|待確認)/iu.test(line))return "unverified";
    if(shared){
      if(!/(?:3\s*d\s*(?:[+＋&]|and|dan|和|与|與|及)\s*9\s*d|9\s*d\s*(?:[+＋&]|and|dan|和|与|與|及)\s*3\s*d)/iu.test(line)||
         !/(?:combo|combination|combined|together|bundle|gabungan|kombo|bersama|组合|組合|一起|搭配)/iu.test(line)||
         /(?:separately|individually|each|asing[- ]asing|分别|分別|各自|单独|單獨|每项|每項)/iu.test(line))return "unverified";
    }else if(otherNamed(line)||(!names(line).length&&otherNamed(text)&&!names(text).includes(decision.treatment)))return "unverified";
    const pkg=facts.length===1?facts[0]:mentioned.length===1?mentioned[0]:
      mentioned.length===0?previousPackage:null;
    if(!pkg)return "unverified";
    if(facts.length===1 && pkg.name!=="Main offer" && money.some(m=>m.role==="offer") && mentioned.length!==1 && previousPackage!==pkg)return "unverified";
    // An explicit payable price must name its own option in a multi-package
    // menu. A following original/voucher-only line can inherit that heading.
    if(facts.length>1&&money.some(m=>m.role==="offer")&&mentioned.length!==1)return "unverified";
    const unit=/\b(?:per|each)\s+(?:session|visit|treatment)\b|每(?:次|回)|单次|單次|setiap\s+sesi/iu.test(line);
    const count=line.match(/(?:\b(?:covers?|includes?)\s+(\d+)\s+(?:sessions?|visits?)\b|包含\s*(\d+)\s*次|merangkumi\s+(\d+)\s+sesi)/iu);
    if((unit && pkg.sessionsIncluded!==1)||(count&&Number(count[1]||count[2]||count[3])!==pkg.sessionsIncluded))return "unverified";
    for(const claim of money){
      if(claim.negated||claim.amount===null||claim.role==="unknown"||
         pkg[claim.role]!==claim.amount||(claim.afterVoucher&&!pkg.afterVoucher))return "unverified";
      if(claim.role==="offer"){
        paid.add(pkg.name);
        if(claim.afterVoucher)conditioned.add(pkg.name);
      }
    }
  }
  return facts.every(p=>paid.has(p.name)&&(!p.afterVoucher||conditioned.has(p.name)))?"quoted":"unverified";
}

// Produce one final immutable plan after all conversational rewrites. The
// caller supplies independently verified special cases; this function never
// infers a new treatment, authorizes a new quote, or performs a send.
function finalizePricingMediaAuthority({authorityRequired=false,approvedDecision=null,
  comboOfferDecision=null,comboMediaDecision=null,twoTreatmentQuote=null,
  repeatVisitPriceReply=null,replyAuthority=null,reply="",promotions=[],naturalReplyAuthority=false,
  textOnlyReason=null,verifiedUnquotedReply=null,validatedOrdinaryQuote=null,services=[],serviceAliases=[],now=Date.now()}={}){
  // The selected reactive answer is the only source of price/media authority.
  // Older clients without this contract keep their existing precedence.
  if(replyAuthority){
    if(replyAuthority.kind!=="ordinary")approvedDecision=null;
    if(replyAuthority.kind!=="combo"){comboOfferDecision=null;comboMediaDecision=null;}
    if(replyAuthority.kind!=="two_treatments")twoTreatmentQuote=null;
    if(replyAuthority.kind!=="subsequent")repeatVisitPriceReply=null;
  }
  const decision=comboMediaDecision||approvedDecision;
  const base={decision:null,authorityRequired:authorityRequired||Boolean(comboOfferDecision),
    quoteStatus:"not_applicable",solicitedPricing:false,verifiedSubsequentTrialService:null};
  const finish=(values)=>Object.freeze({...base,...values});
  if(textOnlyReason)return finish({reason:textOnlyReason,
    quoteStatus:["course_price_text_only","review_continuation_text_only"].includes(textOnlyReason)&&
      replyAuthority?.kind==="ordinary"&&decision?.prices?.length&&
      approvedPackagePricesCurrent(decision,promotions,now)
      ?finalApprovedQuoteStatus(reply,decision,{promotions,services,serviceAliases,now}):"not_applicable"});
  if(replyAuthority?.kind==="pelvic")return finish({reason:"package_comparison_text_only"});
  if(comboOfferDecision && !comboMediaDecision)return finish({reason:"verified_combo_media_not_authorized"});
  if(twoTreatmentQuote && !(twoTreatmentQuote.source==="verified_shared_facial_offer" &&
    comboOfferDecision?.sharedOfferKey && comboMediaDecision))return finish({reason:"two_treatments_text_only"});
  if(repeatVisitPriceReply && repeatVisitPriceReply.mode!=="before_promo")return finish({reason:"subsequent_session_text_only"});
  if(repeatVisitPriceReply?.mode==="before_promo")return finish({
    reason:null,decision:null,verifiedSubsequentTrialService:repeatVisitPriceReply.treatment,
  });
  if(!base.authorityRequired)return finish({reason:null});
  if(!decision?.prices?.length || !["price","package_options"].includes(decision.type))
    return finish({reason:"no_approved_pricing_decision"});
  if(decision.clinicalHistory===true || decision.source==="customer_concern_both" || decision.source==="confirmed_prior_quote")
    return finish({reason:decision.clinicalHistory===true?"clinical_history_price_text_only":decision.source==="customer_concern_both"?"ambiguous_both_concerns_text_only":"price_confirmation_no_new_graphic"});
  const reused=!comboMediaDecision && validatedOrdinaryQuote?.decision===decision &&
    validatedOrdinaryQuote.promotions===promotions && validatedOrdinaryQuote.reply===reply &&
    now>=validatedOrdinaryQuote.at && now-validatedOrdinaryQuote.at<=1000;
  if(!(reused?validatedOrdinaryQuote.current:approvedPackagePricesCurrent(decision,promotions,now)))
    return finish({reason:"approved_package_price_changed",quoteStatus:"stale"});
  // The combo resolver already checked its exact final text and active shared
  // offer, including suggestion blocks which may also quote individual care.
  const quoteStatus=comboMediaDecision?"quoted":reused?validatedOrdinaryQuote.status:finalApprovedQuoteStatus(reply,decision,{promotions,services,serviceAliases,now});
  if(quoteStatus!=="quoted" && !(naturalReplyAuthority && quoteStatus==="safe_unquoted" && verifiedUnquotedReply===reply))
    return finish({reason:"approved_text_quote_changed",quoteStatus});
  return finish({reason:null,decision,quoteStatus,
    solicitedPricing:!comboOfferDecision||comboOfferDecision.mode==="direct"});
}
module.exports={approvedPackageTermsSnapshot,approvedPackagePricesCurrent,finalApprovedQuoteStatus,finalizePricingMediaAuthority};
