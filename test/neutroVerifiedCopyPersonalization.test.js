"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {personalizeVerifiedCopy,verifiedCopyWithNaturalFraming,factualAdCopy,validTextOnlyCopy}=require("../src/utils/verifiedCopyPersonalization");
const {firstReply,PREFILL,hasCampaignConversation}=require("../src/utils/neutroBreastRm68Campaign");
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
 const personalized="您好！\n\n"+copy+"\n\n有什么可以帮到您？";
 assert.equal(verifiedCopyWithNaturalFraming(personalized,copy,"zh"),true);
 assert.equal(hasCampaignConversation([{role:"user",content:PREFILL},{role:"assistant",content:personalized}]),true);
 assert.equal(verifiedCopyWithNaturalFraming(personalized.replace("RM68","RM388"),copy,"zh"),false);
});
test("optional wording generation never adopts model action metadata and falls back on failure",async()=>{
 const reference="Our practitioner begins with an assessment.";
 const args={config,kind:"ad_opening",reference,customerText:"Hello",language:"en",channel:"whatsapp",history:[{role:"user",content:"Hello"}],parseReply:JSON.parse};
 let calls=0;
 const draft="Hi there!\n\n"+reference;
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
});
test("server retains independent menu, campaign and clarification authority",()=>{
 const source=fs.readFileSync(path.join(__dirname,"../src/server.js"),"utf8");
 assert.match(source,/kind:"numbered_price"/);
 assert.match(source,/kind:eventOpening\?"campaign_opening":"ad_opening"/);
 assert.match(source,/kind:"price_clarification"/);
 assert.match(source,/const numberedPricingDecision = numberedPrices\?\.length/);
 assert.match(source,/fixedAdFirstReply\?\.campaignKey === "neutro_breast_rm68_2026"/);
 assert.match(source,/priceQuery=false;packageQuery=false;serviceQuery=false;serviceQuerySource=null;/);
});
