"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {isDistanceOnlyTurn,personalizePricingCaption}=require("../src/utils/neutroRemoteLeadContext");
test("remote residence and distance-only messages are not withdrawal",()=>{
 for(const value of ["我stay ipoh","我在penang的","哦 不好意思 我在槟城的","太远了","很远","哦！太远了","Penang","Sorry ur place is a bit far for me","I live in Johor Bahru","saya tinggal di Ipoh","terlalu jauh"])
   assert.equal(isDistanceOnlyTurn(value),true,value);
 for(const value of ["离我家远，所以不去了。谢谢你","不要再联系我","我考虑先。","太远了我不要了","I live in Ipoh, please stop messaging","Not interested","等确定了，我再联系你"])
   assert.equal(isDistanceOnlyTurn(value),false,value);
});
test("personalized pricing replaces only a known closing invitation",()=>{
 const facts="脉冲波调理首次体验 RM388\n赠送 RM100 优惠券，限指定日期。";
 const caption=facts+"\n\n请问你平日还是周末比较方便呢？ 😊\n\n我们可以先帮你查看预约日期和时间喔 ❤️";
 const actual=personalizePricingCaption(caption,["好的，谢谢","我stay ipoh"],"zh");
 assert.ok(actual.startsWith(facts));
 assert.match(actual,/下次有来雪隆或 PJ/);
 assert.doesNotMatch(actual,/平日还是周末/);
 assert.equal(personalizePricingCaption(caption,["我住PJ"],"zh"),caption);
 assert.equal(personalizePricingCaption("RM388\n优惠仅限周末。",["我stay ipoh"],"zh"),"RM388\n优惠仅限周末。");
 assert.match(personalizePricingCaption("Trial RM388\n\nWeekdays or weekends?",["I live in Ipoh"],"en"),/visiting the PJ or KL area/);
 assert.match(personalizePricingCaption("RM388\n\nAnda lebih selesa pada hari biasa atau hujung minggu?",["terlalu jauh"],"ms"),/berkunjung ke kawasan PJ atau KL/);
});
