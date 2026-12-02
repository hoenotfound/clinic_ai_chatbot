"use strict";

// A location statement is not evidence of an opt-out. Deliberately match
// whole turns only: a real refusal or request to stop must never be erased.
const remotePlace="(?:ipoh|怡保|penang|槟城|檳城|johor(?:\\s+bahru)?|jb|新山|柔佛|melaka|malacca|马六甲|馬六甲|kuantan|关丹|關丹|sabah|沙巴|sarawak|砂拉越|kuching|古晋|古晉|miri|美里)";
const politePrefix="(?:(?:哦|噢|啊|嗯|oh|ok(?:ay)?|sorry|不好意思|谢谢(?:你)?|謝謝(?:你)?|thanks|thank\\s+you)[，,、.!！。\\s😊🙏]*){0,5}";
const residence=new RegExp("^"+politePrefix+"(?:(?:我(?:是|在|住在|住|来自|來自|stay\\s*)?|i(?:'m| am)\\s+(?:in|from|based in)\\s+|i\\s+(?:live|stay)\\s+in\\s+|saya\\s+(?:tinggal|berada)\\s+di\\s+)\\s*)?"+remotePlace+"(?:的|哦|啊|呢|啦|咯|呀|了)?[。.!！\\s😊🙏]*$","iu");
const distance=new RegExp("^"+politePrefix+"(?:(?:太|很|好)(?:远|遠)(?:了|啦|咯|啊)?|(?:(?:it(?:'s| is)|that(?:'s| is))\\s+)?(?:too|quite|a bit|very)\\s+far(?:\\s+(?:away|for\\s+me))?|(?:ur|your)\\s+place\\s+is\\s+(?:too|a bit|quite)\\s+far(?:\\s+for\\s+me)?|terlalu\\s+jauh|jauh\\s+(?:sangat|lah|la))[。.!！\\s😊🙏]*$","iu");
function isDistanceOnlyTurn(text){
 const value=String(text||"").normalize("NFKC").trim();
 return residence.test(value)||distance.test(value);
}
const bookingTail={
 zh:/^(?:请问|請問)?(?:你|您)?(?:平日|工作日|周日|週日).{0,12}(?:周末|週末|星期六日).{0,18}(?:方便|有空)[呢吗嗎？?。！!😊❤️💚\s]*$/u,
 en:/^(?:may i ask[,]?\s*|would\s+|are\s+)?(?:you\s+)?(?:prefer\s+|more\s+available\s+on\s+)?weekdays?\s+or\s+weekends?\s*(?:work better for you|be better|be more convenient|better for you)?[?.!\s😊❤️]*$/iu,
 ms:/^(?:awak|anda)?\s*(?:lebih\s+)?(?:selesa|senang|lapang)\s+(?:pada\s+)?hari\s+biasa\s+atau\s+hujung\s+minggu[?.!\s😊❤️]*$/iu,
};
const softInvitation={
 zh:"下次有来雪隆或 PJ 一带时，欢迎提前联系我们了解及安排体验哦 ❤️",
 en:"If you are visiting the PJ or KL area in future, feel free to contact us ahead of time to arrange a visit 😊",
 ms:"Jika anda berkunjung ke kawasan PJ atau KL nanti, boleh hubungi kami terlebih dahulu untuk merancang kunjungan 😊",
};
function personalizePricingCaption(caption,customerTexts,language="zh"){
 if(!Array.isArray(customerTexts)||!customerTexts.some(isDistanceOnlyTurn))return caption;
 const locale=bookingTail[language]?language:"zh";
 const lines=String(caption||"").split("\n");
 // Only replace a verified, standalone booking question at the end of an
 // approved caption, optionally followed by its generic availability offer.
 // Preserve price, inclusions, terms, dates and all other approved wording.
 let last=lines.length-1;
 while(last>=0&&!lines[last].trim())last--;
 let question=last;
 if(locale==="zh"&&/^我们可以先帮你查看预约日期和时间喔[❤️😊💕\s]*$/u.test(lines[last]?.trim()||"")){
   question=last-1;
   while(question>=0&&!lines[question].trim())question--;
 }
 if(question<0||!bookingTail[locale].test(lines[question].trim()))return caption;
 return [...lines.slice(0,question),softInvitation[locale]].join("\n");
}
module.exports={isDistanceOnlyTurn,personalizePricingCaption};
