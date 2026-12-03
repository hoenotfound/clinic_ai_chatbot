"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {personalizeVerifiedCopy,verifiedCopyWithNaturalFraming,verifiedAdRephrase,supportsMeaningfulAdRephrase,factualAdCopy,validTextOnlyCopy}=require("../src/utils/verifiedCopyPersonalization");
const {firstReply,PREFILL,hasCampaignConversation,selectCampaignReply,campaignContextReply}=require("../src/utils/neutroBreastRm68Campaign");
const {ensureVerifiedPriceReply}=require("../src/utils/verifiedPriceReply");
const config={businessName:"Neutro Sense TCM Centre",businessType:"tcm_clinic",aiPricingIntentMode:"enabled",aiReplyAuthorityMode:"enabled"};
const good={structured:true,outcome:"normal",details:{}};
test("ordinary approved ad can replace a neutral greeting without removing factual clauses",()=>{
 const facts="Our practitioner begins with an assessment.\nThe offer requires a separate consultation.";
 const original="Hello!\n\n"+facts+"\n\nHow can I help you?";
 assert.equal(factualAdCopy(original,"en"),facts);
 assert.equal(verifiedCopyWithNaturalFraming("Hi there!\n\n"+facts,facts,"en"),true);
 for(const extra of ["You will recover completely.","Our clinic is open every day.","Your appointment is confirmed.","You can stop taking your medication.","RM388.","All treatments are safe."]){
   assert.equal(verifiedCopyWithNaturalFraming(facts+"\n\n"+extra,facts,"en"),false,extra);
 }
 assert.equal(verifiedCopyWithNaturalFraming(facts.replace("separate ",""),facts,"en"),false);
 assert.equal(verifiedCopyWithNaturalFraming("Hi\n\n"+facts+"\n\n"+facts,facts,"en"),false);
});
test("RM68 personalized opener preserves campaign recognition",()=>{
 const date=Date.parse("2026-11-15T01:00:00Z");
 const copy=firstReply(date,"zh");
 const personalized="您好！\n\n"+copy+"\n\n谢谢您！";
 assert.equal(verifiedCopyWithNaturalFraming(personalized,copy,"zh"),true);
 assert.equal(hasCampaignConversation([{role:"user",content:PREFILL},{role:"assistant",content:personalized}]),true);
 assert.equal(verifiedCopyWithNaturalFraming(personalized.replace("RM68","RM388"),copy,"zh"),false);
});
test("optional wording generation never adopts model action metadata and falls back on failure",async()=>{
 const reference="Our practitioner begins with an assessment.";
 const args={config,kind:"ad_opening",reference,customerText:"Hello",language:"en",channel:"whatsapp",history:[{role:"user",content:"Hello"}],parseReply:JSON.parse};
 let calls=0;
 const draft="An assessment is first with our practitioner.";
 const selected=await personalizeVerifiedCopy({...args,getReply:async(history,options)=>{
   calls++;assert.deepEqual(history,[{role:"user",content:"Hello"}]);
   assert.equal(options.verifiedCopyContext.reference,reference);
   return JSON.stringify({...good,text:draft});
 }});
 assert.equal(selected.reply,draft);assert.equal(selected.source,"model");
 for(const bad of [{bookingReady:true},{priceQuery:true},{serviceQuery:true},{promotionOption:"Package A"},{details:{treatment:"pelvic"}},{details:{appointmentPreference:"Monday"}},{outcome:"review_required"}]){
  assert.equal(validTextOnlyCopy({...good,...bad}),false);
  assert.equal((await personalizeVerifiedCopy({...args,getReply:async()=>JSON.stringify({...good,...bad,text:draft})})).source,"fallback");
 }
 const failing=async()=>{throw Error("provider unavailable")};
 assert.equal((await personalizeVerifiedCopy({...args,getReply:failing})).reply,reference);
 const noCall=async()=>{calls++;return JSON.stringify({...good,text:draft})};
 for(const change of [{config:{...config,aiReplyAuthorityMode:"legacy"}},{priorClinicalContext:["recent surgery"]},{customerText:"I have diabetes"}]){
  assert.equal((await personalizeVerifiedCopy({...args,...change,getReply:noCall})).source,"fallback");
 }
 assert.equal(calls,1);
});
test("a numbered price choice can retain a correct natural quote; swapped amounts and voucher omissions cannot",()=>{
 const treatment="骨盆调理",prices=[{name:"Package A",price:"RM388"},{name:"Package B",price:"RM268"}];
 const args={customerText:"1",treatment,verifiedNumberedSelection:treatment,clarifiedPriceService:treatment,services:[{name:treatment}],
   pricingDecision:{type:"price",source:"numbered_price_menu",treatment,prices},preserveNaturalReply:true,priceRequested:true,language:"zh"};
 const draft="您好，"+treatment+"目前有两个配套：\nPackage A：RM388\nPackage B：RM268";
 const result=ensureVerifiedPriceReply({...args,reply:draft});
 assert.equal(result.reply,draft);assert.equal(result.verifiedQuote,true);assert.equal(result.restored,false);
 const swapped=draft.replace("RM388","RM268").replace(/RM268$/,"RM388");
 assert.notEqual(ensureVerifiedPriceReply({...args,reply:swapped}).reply,swapped);
 const voucher=ensureVerifiedPriceReply({...args,pricingDecision:{...args.pricingDecision,prices:[{...prices[0],afterVoucher:true},prices[1]]},reply:draft});
 assert.equal(voucher.restored,true);
 assert.match(voucher.reply,/优惠券/);
 const titled=ensureVerifiedPriceReply({...args,pricingDecision:{...args.pricingDecision,prices:[{...prices[0],title:"2小时30分钟"},{...prices[1],title:"90分钟"}]},reply:draft});
 assert.equal(titled.restored,true);assert.match(titled.reply,/2小时30分钟/);assert.match(titled.reply,/90分钟/);
});
test("server retains independent menu, campaign and clarification authority",()=>{
 const source=fs.readFileSync(path.join(__dirname,"../src/server.js"),"utf8");
 assert.match(source,/kind:"numbered_price"/);
 assert.match(source,/kind:"ad_opening"/);
 assert.doesNotMatch(source,/kind:"price_clarification"/);
 assert.match(source,/currentCampaignOpening/);
 assert.match(source,/const numberedPricingDecision = numberedPrices\?\.length/);
 assert.match(source,/fixedAdFirstReply\?\.campaignKey === "neutro_breast_rm68_2026"/);
 assert.match(source,/priceQuery=false;packageQuery=false;serviceQuery=false;serviceQuerySource=null;/);
});

test("meaningful ad rephrasing accepts equivalent assessment facts but rejects new claims or questions",()=>{
 const ref="Our practitioner begins with an assessment.\nThe offer requires a separate consultation.";
 const improved="Our practitioner's first step is an assessment.\nThe offer requires a separate consultation.";
 assert.equal(supportsMeaningfulAdRephrase(ref,"en"),true);
 assert.equal(verifiedAdRephrase(improved,ref,"en"),true);
 for(const draft of [improved+"\nWhich treatment would you like to know about?", "Hi, of course!\n"+improved,
 improved.replace("separate ",""),improved.replace("an assessment","a free assessment"),
 improved.replace("first step","last step")])assert.equal(verifiedAdRephrase(draft,ref,"en"),false,draft);
 for(const prefix of ["Hi, of course!","您好，可以的！","Hai, boleh!"]){
  assert.equal(verifiedCopyWithNaturalFraming(prefix+"\n\n"+ref,ref,"en"),false);
 }
 assert.equal(verifiedCopyWithNaturalFraming(ref+"\n\nWhich treatment would you like to know about?",ref,"en"),false);
});
test("both sender routes discard optional model wording on ownership or price change, unchanged copy is not model success",async()=>{
 const reference="Our practitioner begins with an assessment.";
 const draft="Our practitioner's first step is an assessment.";
 for(const sender of [1,2]){
  let owned=true,current=true,calls=0;
  const args={config,kind:"ad_opening",reference,customerText:"Hello",language:"en",channel:"whatsapp",contactId:sender,
   parseReply:JSON.parse,canSend:()=>owned,isCurrent:()=>current};
  for(const change of ["ownership","price"]){
   owned=true;current=true;
   const result=await personalizeVerifiedCopy({...args,getReply:async()=>{
    calls++;if(change==="ownership")owned=false;else current=false;
    return JSON.stringify({...good,text:draft});
   }});
   assert.equal(result.source,"fallback");assert.equal(result.reply,reference);
  }
  owned=true;current=true;
  const unchanged=await personalizeVerifiedCopy({...args,getReply:async()=>{calls++;return JSON.stringify({...good,text:reference});}});
  assert.equal(unchanged.source,"unchanged");
  const blocked=await personalizeVerifiedCopy({...args,kind:"campaign_opening",getReply:async()=>{calls++;return JSON.stringify({...good,text:draft});}});
  assert.equal(blocked.source,"fallback");assert.equal(calls,3);
  const fixed=await personalizeVerifiedCopy({...args,reference:"Our offer has a separate consultation.",getReply:async()=>{calls++;return JSON.stringify({...good,text:draft});}});
  assert.equal(fixed.source,"fallback");assert.equal(calls,3);
 }
});
test("ordinary date campaign replies do not accept an affirmative prefix",()=>{
 const now=Date.parse("2026-12-03T01:00:00Z");
 const history=[{role:"user",content:PREFILL},{role:"assistant",content:firstReply(now,"en")}];
 const customerText="Can I come on December 10?";
 const fallback=campaignContextReply({history,customerText,now,language:"en",preserveNaturalReply:true});
 assert.ok(fallback);
 for(const prefix of ["Hi, of course!","Sure!","Certainly!","Absolutely!"]){
   const reply=prefix+"\n\n"+fallback;
   assert.equal(selectCampaignReply({reply,fallback,history,customerText,language:"en",now,preserveNaturalReply:true}),fallback);
 }
});
test("runtime refreshes event copy before send and retains existing final price checks",()=>{
 const source=fs.readFileSync(path.join(__dirname,"../src/server.js"),"utf8");
 const start=source.indexOf('replyOverrideAudit.change("currentCampaignOpening"');
 const end=source.indexOf("const sendOutcome = await sendTrackedText(",start);
 assert.ok(start>=0&&end>start);
 assert.match(source.slice(start,end),/finalizePricingMediaAuthority/);
 assert.match(source,/isCurrent:\(\)=>approvedPackagePricesCurrent/);
 assert.match(source,/canSend:canSendAutomatedReply/);
});

test("real package authority invalidates an in-flight numbered quote after a price change",async()=>{
 const {approvedPackagePricesCurrent,approvedPackageTermsSnapshot,finalizePricingMediaAuthority}=require("../src/utils/finalPricingMediaAuthority");
 const {verifiedPricesForService}=require("../src/utils/verifiedPriceReply");
 const treatment="骨盆调理";
 const packages=[{name:"Package A",imageUrl:"https://example.test/a.jpg",caption:"Package A RM388",pricing:{currency:"MYR",offer:388}},
 {name:"Package B",imageUrl:"https://example.test/b.jpg",caption:"Package B RM268",pricing:{currency:"MYR",offer:268}}];
 const promotions=[{name:"Pelvic",linkedService:treatment,sendOnPriceQuery:true,validFrom:"2000-01-01",validUntil:"2099-12-31",packages}];
 const prices=verifiedPricesForService(treatment,promotions,"1",[],{clarifiedPriceService:treatment});
 assert.equal(prices.length,2);
 const decision={type:"price",source:"numbered_price_menu",treatment,prices};
 decision.packageTermsSnapshot=approvedPackageTermsSnapshot(decision,promotions);
 assert.equal(approvedPackagePricesCurrent(decision,promotions),true);
 const draft="你好，目前骨盆调理的配套价格是：\nPackage A：RM388\nPackage B：RM268";
 for(const sender of ["primary","secondary"]){
   let current=promotions,owned=true;
   const result=await personalizeVerifiedCopy({config,kind:"numbered_price",reference:"骨盆调理目前的配套价格是：\nPackage A：RM388\nPackage B：RM268",
    customerText:"1",language:"zh",channel:"whatsapp",contactId:sender,parseReply:JSON.parse,
    canSend:()=>owned,isCurrent:()=>approvedPackagePricesCurrent(decision,current),
    validate:()=>true,getReply:async()=>{
      current=promotions.map(p=>({...p,packages:p.packages.map((v,i)=>i===0?{...v,caption:"Package A RM399",pricing:{currency:"MYR",offer:399}}:v)}));
      return JSON.stringify({...good,text:draft});
    }});
   assert.equal(result.source,"fallback");
   assert.equal(finalizePricingMediaAuthority({authorityRequired:true,approvedDecision:decision,reply:draft,promotions:current,naturalReplyAuthority:true}).reason,"approved_package_price_changed");
 }
});
test("actual RM68 event copy changes at both Malaysia date boundaries",()=>{
 const {campaignDay,configuredFirstReplyImage}=require("../src/utils/neutroBreastRm68Campaign");
 const early=Date.parse("2026-12-05T15:59:59Z"),lastDay=Date.parse("2026-12-05T16:00:00Z"),expired=Date.parse("2026-12-06T16:00:00Z");
 assert.equal(campaignDay(early),"both");assert.equal(campaignDay(lastDay),"dec6");assert.equal(campaignDay(expired),"expired");
 assert.notEqual(firstReply(early,"en"),firstReply(lastDay,"en"));
 assert.notEqual(firstReply(lastDay,"en"),firstReply(expired,"en"));
 assert.equal(configuredFirstReplyImage({config:{adFirstReply:{rm68ImageUrl:"/promo-images/41"}},businessName:config.businessName,now:expired}),null);
});

test("explicit package quantity must match the approved menu in both text and final authority",()=>{
 const {hasMismatchedPackageQuantity,preserveVerifiedModelQuote}=require("../src/utils/verifiedPriceReply");
 const {finalApprovedQuoteStatus}=require("../src/utils/finalPricingMediaAuthority");
 const treatment="骨盆调理",prices=[{name:"Package A",price:"RM388"}];
 const decision={source:"numbered_price_menu",type:"price",treatment,prices};
 for(const heading of ["骨盆调理目前有两个配套：","骨盆调理目前有兩個配套：","骨盆调理目前有2个配套：","Two packages for 骨盆调理:","Dua pakej untuk 骨盆调理:"]){
   const reply=heading+"\nPackage A：RM388";
   assert.equal(hasMismatchedPackageQuantity(reply,prices),true,reply);
   assert.equal(preserveVerifiedModelQuote({reply,treatment,prices,firstTrialQuote:false}),null,reply);
   assert.equal(finalApprovedQuoteStatus(reply,decision),"unverified",reply);
 }
 const reply="骨盆调理目前的配套价格是：\nPackage A：RM388";
 assert.equal(hasMismatchedPackageQuantity(reply,prices),false);
 assert.equal(finalApprovedQuoteStatus(reply,decision),"quoted");
 assert.equal(hasMismatchedPackageQuantity("目前有两个配套",[{name:"A"},{name:"B"}]),false);
 assert.equal(hasMismatchedPackageQuantity("Package A: RM388",prices),false);
});
test("refresh uses only the current unique localized configured ad for the verified treatment",()=>{
 const {refreshVerifiedAdOpening}=require("../src/utils/fixedAdFirstReply");
 const opening={reply:"Old approved copy",treatment:"骨盆调理",serviceQuery:true,serviceQuerySource:"meta_ad"};
 const args={opening,language:"en",services:[{name:"骨盆调理"}],config:{enabled:true,replies:[{service:"骨盆调理",translations:{en:"Old approved copy"}}]}};
 assert.equal(refreshVerifiedAdOpening(args).status,"unchanged");
 const updated={...args.config,replies:[{service:"骨盆调理",translations:{en:"Updated approved copy"}}]};
 const result=refreshVerifiedAdOpening({...args,config:updated});
 assert.deepEqual(result,{status:"updated",opening:{...opening,reply:"Updated approved copy"}});
 for(const config of [{...updated,enabled:false},{...updated,replies:[]},{...updated,replies:[...updated.replies,...updated.replies]},
   {...updated,replies:[{service:"脉冲波调理",translations:{en:"Other treatment"}}]},
   {...updated,replies:[{service:"骨盆调理",translations:{zh:"中文"}}]}]){
  assert.deepEqual(refreshVerifiedAdOpening({...args,config}),{status:"unavailable",opening:null});
 }
 assert.equal(refreshVerifiedAdOpening({...args,services:[]}).status,"unavailable");
});
test("recovered and direct campaign opening refresh preserves verified administrative copy",()=>{
 const {refreshCampaignOpening}=require("../src/utils/neutroBreastRm68Campaign");
 const early=Date.parse("2026-12-05T15:59:59Z"),lastDay=Date.parse("2026-12-05T16:00:00Z"),expired=Date.parse("2026-12-06T16:00:00Z");
 for(const language of ["en","zh","ms"]){
   const original=firstReply(early,language);
   for(const prefix of ["","Verified address\n\n"]){
     const last=refreshCampaignOpening({reply:prefix+original,previousEventCopy:original,now:lastDay,language});
     assert.equal(last.changed,true);assert.equal(last.reply,prefix+firstReply(lastDay,language));
     const end=refreshCampaignOpening({reply:last.reply,previousEventCopy:last.eventCopy,now:expired,language});
     assert.equal(end.expired,true);assert.equal(end.changed,true);assert.equal(end.reply,prefix+firstReply(expired,language));
   }
   assert.equal(refreshCampaignOpening({reply:"A later safety response",previousEventCopy:original,now:expired,language}).reply,"A later safety response");
 }
});
