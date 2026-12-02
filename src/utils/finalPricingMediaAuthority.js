"use strict";

const {verifiedPricesForService,isSafeUnquotedReply,verifiedSharedFacialOffer,hasSharedFacialOfferMarker}=require("./verifiedPriceReply");
const {monetaryClaims}=require("./myrAmountClaims");

// Recheck the selected package identities, amounts and known terms against
// current settings, without making a new customer intent decision. Text-only
// and legacy service-price paths do not gain media permission.
function approvedPackagePricesCurrent(decision,promotions,now=Date.now()){
  if(!decision?.treatment || !Array.isArray(decision.prices) || !decision.prices.length)return false;
  if(["3D 小颜术","9D 逆龄抗衰","3D + 9D 组合"].includes(decision.treatment) &&
     (decision.sharedOfferKey || hasSharedFacialOfferMarker(promotions,now))){
    const shared=verifiedSharedFacialOffer(promotions,now);
    if(!shared || (decision.sharedOfferKey && shared.key!==decision.sharedOfferKey) ||
       decision.prices.length!==1 || decision.prices[0].price!==shared.price)return false;
  }
  const current=verifiedPricesForService(decision.treatment,promotions,"",[],{
    allowTextOnlyOffers:true,now,
  });
  return Boolean(current?.length && decision.prices.every(p=>current.some(q=>
    q.name===p.name && q.price===p.price &&
    (p.afterVoucher===undefined || q.afterVoucher===p.afterVoucher) &&
    (p.sessionsIncluded===undefined || q.sessionsIncluded===p.sessionsIncluded) &&
    (p.title===undefined || String(q.title||"")===String(p.title||"")))));
}

// A voucher, original price or negated amount cannot stand in for a payable
// price. For multiple named packages the price must belong to that package,
// not merely occur somewhere in the reply.
function finalApprovedQuoteStatus(reply,decision){
  if(!Array.isArray(decision?.prices)||!decision.prices.length)return "not_applicable";
  const claims=monetaryClaims(reply);
  if(!claims.length)return isSafeUnquotedReply(reply)?"safe_unquoted":"unverified";
  const expected=decision.prices.map(p=>Number(String(p.price).slice(2)));
  if(expected.some(n=>!Number.isSafeInteger(n)||n<=0))return "unverified";
  const offers=claims.filter(c=>c.role==="offer"&&!c.negated&&c.amount!==null);
  if(claims.some(c=>c.negated||c.amount===null||c.role==="unknown") ||
     offers.some(c=>!expected.includes(c.amount)) ||
     !expected.every(n=>offers.some(c=>c.amount===n)))return "unverified";
  if(decision.prices.length>1){
    const lines=String(reply||"").normalize("NFKC").split(/\r?\n|[;；，]|(?<!\d),(?!\d)/u);
    for(const p of decision.prices){
      if(p.name==="Main offer")return "unverified";
      const matches=lines.filter(line=>line.toLowerCase().includes(p.name.normalize("NFKC").toLowerCase()));
      if(matches.length!==1 || decision.prices.filter(other=>matches[0].toLowerCase().includes(other.name.normalize("NFKC").toLowerCase())).length!==1 ||
         !monetaryClaims(matches[0]).some(c=>c.role==="offer"&&!c.negated&&c.amount===Number(p.price.slice(2))))return "unverified";
    }
  }
  return "quoted";
}

// Produce one final immutable plan after all conversational rewrites. The
// caller supplies independently verified special cases; this function never
// infers a new treatment, authorizes a new quote, or performs a send.
function finalizePricingMediaAuthority({authorityRequired=false,approvedDecision=null,
  comboOfferDecision=null,comboMediaDecision=null,twoTreatmentQuote=null,
  repeatVisitPriceReply=null,reply="",promotions=[],naturalReplyAuthority=false,
  textOnlyReason=null,now=Date.now()}={}){
  const decision=comboMediaDecision||approvedDecision;
  const base={decision:null,authorityRequired:authorityRequired||Boolean(comboOfferDecision),
    quoteStatus:"not_applicable",solicitedPricing:false,verifiedSubsequentTrialService:null};
  const finish=(values)=>Object.freeze({...base,...values});
  if(textOnlyReason)return finish({reason:textOnlyReason});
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
  if(!approvedPackagePricesCurrent(decision,promotions,now))
    return finish({reason:"approved_package_price_changed",quoteStatus:"stale"});
  // The combo resolver already checked its exact final text and active shared
  // offer, including suggestion blocks which may also quote individual care.
  const quoteStatus=comboMediaDecision?"quoted":finalApprovedQuoteStatus(reply,decision);
  if(quoteStatus!=="quoted" && !(naturalReplyAuthority && quoteStatus==="safe_unquoted"))
    return finish({reason:"approved_text_quote_changed",quoteStatus});
  return finish({reason:null,decision,quoteStatus,
    solicitedPricing:!comboOfferDecision||comboOfferDecision.mode==="direct"});
}
module.exports={approvedPackagePricesCurrent,finalApprovedQuoteStatus,finalizePricingMediaAuthority};
