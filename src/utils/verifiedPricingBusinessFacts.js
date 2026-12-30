"use strict";

const { detectExplicitLanguagePreference, detectMessageLanguage } = require("./chatLanguage");

// Append *configured* business facts only when the current customer message
// asks a second administrative question alongside verified treatment pricing.
// Never derive an address from Gemini, an ad, CRM labels or older chat history.
// Only an actual request for the BUSINESS location may append a branch
// address. "位置" (body position), English "located" (symptom location)
// and generic Malay "kat mana" are NOT sufficient by themselves.
const BUSINESS_LOCATION_ZH =
  /(?:地址|(?<!痛)(?<!疼)地[点點](?:\s*[?？]|.{0,8}(?:在哪(?:里|裡|儿|兒)?|哪[里裡]|位置))|(?:诊所|診所|门店|門店|中心|分行|店面|店址|店铺|店舖|贵店|貴店|你们|你們|你家|你那边|你那邊|你们那边|你們那邊).{0,16}(?:在哪(?:里|裡|儿|兒)?|哪[里裡]|位置|怎么去|怎麼去)|(?:在哪(?:里|裡|儿|兒)?|哪[里裡]).{0,16}(?:诊所|診所|门店|門店|中心|分行|店面|店址|店铺|店舖))/iu;
const BUSINESS_LOCATION_EN =
  /\b(?:address|directions|(?:your|our|clinic|centre|center|branch|outlet|shop|store|business)\s+location|where\s+(?:are\s+you(?:\s+located)?|is\s+(?:(?:your|the|this)\s+)?(?:clinic|centre|center|branch|outlet|shop|store|business)(?:\s+located)?)|where\s+can\s+i\s+find\s+you|(?:your|the)\s+(?:clinic|centre|center|branch|outlet)\s+(?:address|location)|(?:clinic|centre|center|branch|outlet)\s+near\s+me)\b/iu;
const BUSINESS_LOCATION_MS =
  /\b(?:alamat|lokasi\s+(?:klinik|pusat|cawangan|kedai|anda|awak|kamu)|(?:klinik|pusat|cawangan|kedai)\s+(?:di\s+mana|dimana|kat\s+mana)|(?:di\s+mana|dimana|kat\s+mana)\s+(?:klinik|pusat|cawangan|kedai))\b/iu;

const HOURS_QUESTION =
  /(?:营业时间|營業時間|营业到几点|營業到幾點|几点开|幾點開|几点关|幾點關|几时开|幾時開|几时关|幾時關|开门时间|開門時間|\b(?:opening hours|business hours|operating hours|operation hours|working hours|what time (?:do you )?(?:open|close)|when (?:do you )?(?:open|close)|waktu operasi|waktu buka|jam buka|masa operasi|pukul berapa (?:buka|tutup))\b)/iu;

function isBusinessLocationQuestion(customerText) {
  const value = String(customerText || "");
  // A short, complete coordinated question such as "How much n location"
  // asks about the business, not the location of pain. Do not match an
  // arbitrary occurrence of "location" in a longer clinical sentence.
  const mixedShort = /^(?:how\s+much|price|cost|harga|berapa\s+harga|价钱多少|多少钱|多少錢)\s*(?:[?,？、，]\s*|(?:and|n|&|dan|跟|和|还有|還有)\s+)(?:location|address|alamat|lokasi|地点|地點|地址)(?:\s+(?:please|ya|ah))?[\s?？.!！。]*$/iu.test(value.trim());
  // A named-treatment price followed by a separate, terminal location
  // question is also a coordinated business enquiry. Do not interpret a
  // location of pain or a treatment/body position as a business address.
  const namedMixed=/^(?:how\s+much\s+(?:is|for)|(?:what(?:'s| is)\s+the\s+)?(?:price|cost|fee)\s+(?:of|for)|berapa\s+harga|harga)\s+[\p{L}\p{N}][\p{L}\p{N}\s+()-]{0,64}?\s+(?:and|n|&|dan)\s+(?:location|address|alamat|lokasi)(?:\s+(?:please|ya|ah))?[\s?？.!！。]*$/iu.test(value.trim()) &&
    !/(?:\b(?:pain|ache|symptom|injury|swelling|lump|sakit|bengkak)\b|疼|痛|症状|症狀|肿块|腫塊)/iu.test(value);
  return mixedShort || namedMixed || BUSINESS_LOCATION_ZH.test(value) || BUSINESS_LOCATION_EN.test(value) ||
    BUSINESS_LOCATION_MS.test(value);
}

// Full-question evidence for replacing a reply, separate from the broad
// location mention detector used by append-only mixed-question handling.
// No city list. Unknown phrasing remains with the AI rather than guessing.
function standaloneLocationQuestion(customerText, modelLocationOnly = false) {
  const input=String(customerText || "").trim();
  if (!input || input.length>130) return false;
  let q=input;
  // Remove only an independently recognized leading language instruction.
  const first=q.match(/^([^.!?。！？,，:：]+)[.!?。！？,，:：]\s*(.+)$/su);
  if(first && detectExplicitLanguagePreference(first[1])) q=first[2].trim();
  q=q.replace(/[?？。.!！\s]+$/gu,"").trim();
  const zh=/^(?:请问|請問|想问|想問|你好|您好)?[\s，,]*(?:(?:你们|你們|你家|贵店|貴店|(?:你们|你們)?(?:的)?(?:诊所|診所|门店|門店|中心|分行|店面|店铺|店舖|店))?(?:的)?(?:地址|地点|地點)(?:是(?:什么|甚麼)|在哪(?:里|裡|儿|兒)?|在哪里|在哪裡|呢|在哪里呢)?|(?:你们|你們|你家|贵店|貴店|(?:你们|你們)?(?:的)?(?:诊所|診所|门店|門店|中心|分行|店面|店铺|店舖|店))(?:是)?(?:在哪(?:里|裡|儿|兒)?|哪里|哪裡|怎么去|怎麼去)(?:的|呢|呀|啊)?|(?:可以|能)(?:给|給|发|發)(?:我)?(?:你们的|你們的)?地址(?:吗|嗎)?)$/u;
  const en=/^(?:hi[, ]+|hello[, ]+)?(?:(?:please |can you |could you )?(?:share|send|give)(?: me)? (?:your |the |clinic )?address(?: please)?|(?:your |the |clinic |our )?(?:address|location)(?: please)?|where (?:are you(?: located)?|is (?:your |the |this )?(?:clinic|centre|center|branch|outlet|shop|store|business)(?: located)?|is your (?:location|address)|can i find you)(?: please)?)$/iu;
  const ms=/^(?:(?:boleh (?:tahu|share|bagi|beri|hantar) )?(?:alamat|lokasi)(?: (?:klinik|clinic|pusat|cawangan|kedai|anda|awak|kamu))?|(?:klinik|clinic|pusat|cawangan|kedai) (?:di mana|dimana|kat mana)|(?:di mana|dimana|kat mana) (?:lokasi |alamat )?(?:klinik|clinic|pusat|cawangan|kedai))$/iu;
  if(zh.test(q)||en.test(q)||ms.test(q)) return true;
  // A complete colloquial location question, not an arbitrary "where" token.
  // The short contextual forms require the caller's independent scope proof.
  if(/^(?:店|诊所|診所|门店|門店)\s*(?:在哪里|在哪裡|在哪|哪里|哪裡)(?:呢|呀|啊)?$/u.test(q))return true;
  if(modelLocationOnly&&/^(?:at where|where(?: is it)?|kat mana|di mana|dimana|在哪里|在哪裡|哪里|哪裡)(?:\s+(?:ya|ah|lah|leh))?$/iu.test(q))return true;
  // Contextual correction requires BOTH the model decision and a complete
  // business-location question. No action for a bare model flag.
  if(!modelLocationOnly) return false;
  return /^(?:你们|你們|你家|贵店|貴店|(?:你们|你們)?(?:的)?(?:店|门店|門店|诊所|診所|中心|分行))\s*(?:不是|不|是)?在\s*[\p{L}][\p{L}\p{M} .'-]{0,48}\s*(?:吗|嗎|呢)$/u.test(q)
    || /^(?:aren't|are|isn't|is)\s+(?:you|your (?:clinic|centre|center|branch|shop)|the (?:clinic|centre|center|branch|shop))\s+(?:located |based )?(?:in|at)\s+[\p{L}][\p{L}\p{M} .'-]{0,48}$/iu.test(q);
}

// Configured facts are independent of customer intent. The offline/live
// benchmark can verify a raw address claim without authorizing a reply rewrite.
// Restrict this boundary to a complete question about BUSINESS hours.
// Treatment length, event dates and booking requests remain in their own paths.
const BUSINESS_DAY_EN = "(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun|today|tomorrow|weekdays?|weekends?)";
const BUSINESS_DAY_MS = "(?:isnin|selasa|rabu|khamis|jumaat|sabtu|ahad|hari ini|esok|hujung minggu)";
const BUSINESS_DAY_ZH = "(?:(?:星期|周|週|礼拜|禮拜)[一二三四五六日天]|今天|明天|周末|週末)";
const BUSINESS_DAY = "(?:"+BUSINESS_DAY_EN+"|"+BUSINESS_DAY_MS+"|"+BUSINESS_DAY_ZH+")";
function bareBusinessDay(value){
  return new RegExp("^(?:"+BUSINESS_DAY+")[?？。.!！\\s]*$","iu").test(String(value||"").trim());
}
function standaloneBusinessHoursQuestion(value){
  const text=String(value||"").trim().replace(/[?？。.!！\s]+$/gu,"");
  if(!text||text.length>130)return false;
  // A day qualifying opening hours is not a visit preference. The full
  // weekly schedule can answer it without guessing today's date/holiday hours.
  const qualified=text.match(/^(.+?)[?？,，;；]\s*(.+)$/u);
  if(qualified&&bareBusinessDay(qualified[2])&&standaloneBusinessHoursQuestion(qualified[1]))return true;
  if(new RegExp("^(?:(?:are you |is the clinic |do you )?open(?: on)? |(?:opening|business|operating) hours (?:on )?|(?:buka|waktu operasi)(?: pada)? )"+BUSINESS_DAY+"(?: please| ya)?$","iu").test(text)||
     new RegExp("^"+BUSINESS_DAY+"(?:的)?\\s*(?:营业吗|營業嗎|开门吗|開門嗎|营业时间|營業時間|几点开门|幾點開門|几点关门|幾點關門|几点开到几点|幾點開到幾點|营业到几点|營業到幾點| opening hours| buka(?: tak)?)$","iu").test(text))return true;
  return /^(?:请问|請問|想问|想問)?[\s，,]*(?:(?:你们|你們|店|门店|門店|诊所|診所|中心)(?:的)?\s*)?(?:营业时间|營業時間|开门时间|開門時間|几点开到几点|幾點開到幾點|几点开门|幾點開門|几点关门|幾點關門|营业到几点|營業到幾點|开到几点|開到幾點|几时开门|幾時開門|几时关门|幾時關門)(?:(?:是)?(?:几点|幾點)(?:(?:到|至)(?:几点|幾點))?)?(?:呢|呀|啊|吗|嗎)?$/u.test(text)||
    /^(?:(?:hi|hello|please)[, ]+)?(?:(?:(?:what (?:are|is) )?(?:your |the clinic(?:'s)? |clinic |business )?)(?:opening|operating|operation|business|working) hours|(?:what time|when) (?:do you|does (?:the|your) (?:clinic|centre|center|shop)) (?:open|close))(?: please| ya| ah)?$/iu.test(text)||
    /^(?:boleh tahu )?(?:waktu operasi|waktu buka|masa operasi|jam buka|pukul berapa (?:buka|tutup))(?: (?:klinik|pusat|kedai))?(?: ya)?$/iu.test(text);
}
function confirmedBusinessHoursAnswer({customerText,hours,language="zh"}={}){
  if(!standaloneBusinessHoursQuestion(customerText))return null;
  const weekly=hours?.weekly;
  const days=["monday","tuesday","wednesday","thursday","friday","saturday","sunday"];
  if(!weekly||!days.every(d=>Object.prototype.hasOwnProperty.call(weekly,d)))return null;
  const valid=v=>v===null||(typeof v==="object"&&/^([01]\d|2[0-3]):[0-5]\d$/u.test(v.open)&&/^([01]\d|2[0-3]):[0-5]\d$/u.test(v.close)&&v.open<v.close);
  if(!days.every(d=>valid(weekly[d])))return null;
  const locale=String(language).startsWith("en")?"en":String(language).startsWith("ms")?"ms":"zh";
  const labels={en:["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"],ms:["Isnin","Selasa","Rabu","Khamis","Jumaat","Sabtu","Ahad"],zh:["星期一","星期二","星期三","星期四","星期五","星期六","星期日"]}[locale];
  const groups=[];
  for(let i=0;i<days.length;i++){
    const v=weekly[days[i]],key=v?v.open+"-"+v.close:"closed";
    const last=groups.at(-1);
    if(last?.key===key)last.end=i;else groups.push({key,start:i,end:i});
  }
  const rows=groups.map(({key,start,end})=>{
    const label=labels[start]+(end!==start?(locale==="zh"?"至":"–")+labels[end]:"");
    return label+": "+(key==="closed"?({en:"Closed",ms:"Tutup",zh:"休息"}[locale]):key);
  });
  const reply=({en:"Opening hours:",ms:"Waktu operasi:",zh:"营业时间："}[locale])+"\n"+rows.join("\n");
  return {kind:"verified_hours",reply,language:locale,rows,weekly:Object.fromEntries(days.map(d=>[d,weekly[d]?{open:weekly[d].open,close:weekly[d].close}:null]))};
}
// Compare the actual schedule, not the order or prose of its rows. This is
// factual validation only: nothing in the draft establishes customer intent.
// Require an explicit schedule for all seven days, each exactly once, and
// consume every word. Unknown qualifiers, claims and exceptions fail closed.
function verifiedNaturalWeeklySchedule(value,weekly){
  const days=["monday","tuesday","wednesday","thursday","friday","saturday","sunday"];
  if(!weekly||!days.every(d=>Object.prototype.hasOwnProperty.call(weekly,d)))return false;
  const labels=[
    ["monday","mon","isnin","一"],["tuesday","tue","selasa","二"],
    ["wednesday","wed","rabu","三"],["thursday","thu","khamis","四"],
    ["friday","fri","jumaat","五"],["saturday","sat","sabtu","六"],
    ["sunday","sun","ahad","日","天"]
  ];
  const index=new Map(labels.flatMap((names,i)=>names.map(name=>[name,i])));
  const normClock=(hour,minute,period)=>{
    const h=Number(hour),m=Number(minute||0);
    if(m>59||h>23||period&&(h<1||h>12))return null;
    if((period==="中午"&&h!==12&&h!==1)||(/^(?:早上|上午)$/u.test(period||"")&&h===12))return null;
    const adjusted=period==="晚上"&&h===12?0:period?h%12+(/^(?:pm|下午|晚上|中午)$/u.test(period)?12:0):h;
    return String(adjusted).padStart(2,"0")+":"+String(m).padStart(2,"0");
  };
  let text=String(value||"").normalize("NFKC").toLowerCase().replace(/[😊☺️🙂💕]/gu,"").trim();
  if(!text||text.length>1000||/[#@]/u.test(text))return false;
  text=text.replace(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun|isnin|selasa|rabu|khamis|jumaat|sabtu|ahad)s?\b/gu,(_,day)=>"#"+index.get(day)+"#")
    .replace(/(?:星期|周|週|礼拜|禮拜)([一二三四五六日天])/gu,(_,day)=>"#"+index.get(day)+"#")
    // Chinese day lists/ranges may omit the second weekday prefix.
    .replace(/(#\d#\s*(?:和|及|、|至|到)\s*)([一二三四五六日天])(?![一二三四五六日天])/gu,(_,before,day)=>before+"#"+index.get(day)+"#");
  let invalidClock=false;
  const clock=(hour,minute,period)=>{
    const result=normClock(hour,minute,period);
    if(!result){invalidClock=true;return "";}
    return "@"+result+"@";
  };
  text=text.replace(/(?<![\p{L}\p{N}:])(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/gu,(_,h,m,p)=>clock(h,m,p))
    .replace(/(上午|早上|下午|晚上|中午)\s*(\d{1,2})(?:点|點|时|時)(?:(半)|(\d{1,2})\s*分?)?/gu,(_,p,h,half,m)=>clock(h,half?"30":m,p))
    .replace(/(?<![\d@:])(\d{1,2}):(\d{2})(?![\d@:])/gu,(_,h,m)=>clock(h,m,null));
  if(invalidClock)return false;
  const group=String.raw`(#\d#(?:\s*(?:[-–—]|to\b|hingga\b|sampai\b|至|到|and\b|dan\b|和|及|、|,)\s*#\d#)*)`;
  const period=String.raw`@(\d{2}:\d{2})@\s*(?:[-–—]|to\b|until\b|hingga\b|sampai\b|至|到)\s*@(\d{2}:\d{2})@`;
  const closed=String.raw`(?:closed|tutup|休息|不营业|不營業)`;
  const openPrefix=String.raw`(?:(?:we(?:['’]re| are)?|our clinic is|the clinic is|kami|klinik kami)\s+)?(?:open(?:s)?|buka|beroperasi)(?:\s+(?:on|pada))?\s*`;
  const subject=String.raw`(?:(?:我们|我們|本店|诊所|診所|中心)\s*|(?:kami|we)\s+)?`;
  const from=String.raw`(?:\s*[:：]\s*|\s*(?:营业|營業|开门|開門|open(?:s)?|buka|beroperasi)?\s*(?:from\b|dari\b|从|從)?\s*)`;
  const rangeAfter=new RegExp("^"+subject+group+from+period,"u");
  const rangeBefore=new RegExp("^"+openPrefix+group+from+period,"u");
  const closedAfter=new RegExp("^"+subject+group+String.raw`\s*[:：]?\s*(?:is |are )?`+closed,"u");
  const closedBefore=new RegExp(String.raw`^(?:(?:we(?:['’]re| are)?|the clinic is|our clinic is|kami)\s+)?`+closed+String.raw`\s*(?:on\s+|pada\s+)?`+group,"u");
  text=text.replace(/^(?:(?:hi|hello|hai|helo)[,\s]+|您好[，,\s]*|你好[，,\s]*)/u,"")
    .replace(/^(?:(?:our )?(?:opening|business|operating|working) hours(?: are)?|waktu operasi|waktu buka|营业时间|營業時間)\s*[:：]?\s*/u,"");
  const found=new Map();
  function record(groupText,range){
    const tokens=groupText.split(/(#\d#)/u).filter(Boolean);
    let previous=null,connector=null;
    for(const token of tokens){
      const m=/^#([0-6])#$/u.exec(token);
      if(!m){connector=token.trim();continue;}
      const day=Number(m[1]);
      const span=previous!=null&&/^(?:[-–—]|to|hingga|sampai|至|到)$/u.test(connector||"");
      if(span&&previous>=day)return false;
      const first=span?previous+1:day;
      for(let i=first;i<=day;i++){
        if(found.has(i))return false;
        found.set(i,range);
      }
      previous=day;
    }
    return true;
  }
  while(text){
    const m=rangeAfter.exec(text)||rangeBefore.exec(text)||closedAfter.exec(text)||closedBefore.exec(text);
    if(!m||!record(m[1],m[2]?m[2]+"-"+m[3]:"closed"))return false;
    text=text.slice(m[0].length).trim();
    if(!text||/^(?:[,.!！。；;]*\s*)?(?:(?:thank you|thanks|terima kasih|谢谢|謝謝|哦|呀|呢|ya)[.!！。\s]*)?$/u.test(text))break;
    const boundary=/^(?:[,，;；。.!！]+\s*(?:(?:and|dan)\s+)?|(?:and|dan)\s+|另外\s*|\n+)/u.exec(text);
    if(!boundary)return false;
    text=text.slice(boundary[0].length).trim();
  }
  return found.size===7&&days.every((day,i)=>found.get(i)===(weekly[day]?weekly[day].open+"-"+weekly[day].close:"closed"));
}

function verifyBusinessHoursDraft(reply,facts,{allowNeutralCourtesy=false,allowNeutralFollowUp=false}={}){
  if(allowNeutralFollowUp&&facts&&require("./neutralReplyWording").verifiedFactWithQuestion(reply,facts.language,"location",
    value=>verifyBusinessHoursDraft(value,facts,{allowNeutralCourtesy})))return true;
  if(!facts||typeof reply!=="string")return false;
  const norm=v=>String(v).normalize("NFKC").replace(/[😊☺️🙂💕]/gu,"").replace(/\s+/gu," ").trim().toLowerCase();
  let value=norm(reply), expected=norm(facts.reply);
  if(value===expected)return true;
  if(!allowNeutralCourtesy||!expected)return false;
  if(verifiedNaturalWeeklySchedule(reply,facts.weekly))return true;
  // Compare equivalent clock/range notation, not prescribed typography.
  // The complete configured schedule must still match, including closed
  // days, every time, all day labels, and any additional text.
  const canonicalSchedule = text => text
    .replace(/(?<![\p{L}\p{N}])(?:0?[1-9]|1[0-2])(?::[0-5]\d)?\s*(?:am|pm)(?![\p{L}\p{N}:])/gu, token => {
      const match=token.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/u);
      const hour=Number(match[1])%12+(match[3]==="pm"?12:0);
      return String(hour).padStart(2,"0")+":"+(match[2]||"00");
    })
    .replace(/\s*(?:[-–—]|\bto\b|\bhingga\b|至|到)\s*/gu,"-")
    .replace(/\s*:\s*/gu,":");
  value=canonicalSchedule(value);
  expected=canonicalSchedule(expected);
  if(value===expected)return true;
  // Preserve courtesy around the complete configured schedule, not extra facts.
  const index=value.indexOf(expected);
  if(index<0||value.indexOf(expected,index+expected.length)>=0)return false;
  const clean=v=>v.replace(/[,.!！。:：，]+/gu," ").replace(/\s+/gu," ").trim();
  const before=clean(value.slice(0,index)),after=clean(value.slice(index+expected.length));
  const starts={zh:["","您好","你好","亲爱的"],en:["","hi","hello"],ms:["","hai","helo"]};
  const ends={zh:["","哦","呀","呢","谢谢","谢谢您"],en:["","thank you","thanks"],ms:["","terima kasih"]};
  return (starts[facts.language]||[]).includes(before)&&(ends[facts.language]||[]).includes(after);
}

function singleBranchLocationFacts(branches, language = "zh") {
  if (!Array.isArray(branches) || branches.length !== 1) return null;
  const branch = branches[0];
  if (typeof branch?.address !== "string" || !branch.address.trim()) return null;
  const locale = String(language || "zh").toLowerCase();
  return {
    verifiedAddress: branch.address.trim(),
    verifiedName: String(branch.name || "").trim(),
    language: locale.startsWith("ms") ? "ms" : locale.startsWith("en") ? "en" : "zh",
  };
}

// Safe, standalone business-address response from Settings. Do not use a
// treatment location ("my pain is located here") to authorize this response.
// When a question also asks for a package price, leave the combined answer to
// the normal verified pricing path.
// Split only two independently complete requests. Never discard a third
// question, clinical detail or booking request to manufacture price consent.
function stripIndependentQuestionConnector(value){
  return String(value||"").trim().replace(/^(?:(?:还有|還有|另外|以及|并且|並且|and\b|also\b|dan\b|juga\b)\s*)/iu,"").trim();
}
// Resolve all independently complete obligations together. A third clause
// is accepted only when it is the OTHER verified administrative fact;
// never discard any unrecognised question, refusal or clinical disclosure.
function splitBusinessQuestionClauses(value){
  const text=String(value||"").normalize("NFKC").trim();
  if(!text||text.length>180)return [];
  const compact=text.replace(/^(地址|地點|地点)[iI](?=(?:价钱|價錢|价格|價格)[?？\s]*$)/u,"$1，");
  const clauses=compact.split(/(?<=[?？。！!])\s*|[;；\n]+|(?<!\d)[,，]|[,，](?!\d)|\b(?:and|dan|also)\b|(?:以及|还有|還有|和)|\s+&\s+/iu)
    .map(stripIndependentQuestionConnector).filter(q=>q&&/[^?？。!！\s]/u.test(q));
  // Preserve a trailing weekday as part of its adjacent hours question,
  // never as a separate appointment or extra answer obligation.
  const grouped=[];
  for(const clause of clauses){
    if(bareBusinessDay(clause)&&standaloneBusinessHoursQuestion(grouped.at(-1))){
      grouped[grouped.length-1]=grouped.at(-1).replace(/[?？。!！\s]+$/u,"")+"? "+clause;
    }else grouped.push(clause);
  }
  return grouped;
}
// Administrative clauses are not appointment preferences. Keep every other
// clause unchanged for the existing scheduling and safety checks.
function withoutStandaloneBusinessHoursQuestions(value){
  const text=String(value||"");
  const clauses=splitBusinessQuestionClauses(text);
  return clauses.some(standaloneBusinessHoursQuestion)
    ? clauses.filter(q=>!standaloneBusinessHoursQuestion(q)).join("；") : text;
}

// A previously approved treatment lets us verify a named price clause
// without demanding that the customer restates it as a generic "price?".
// This is answer composition only: it never grants price or action approval.
function amountOnlyPriceClause(clause){
  const evidence=require("./customerEnquiryEvidence");
  // Neutral conversational particles do not add an answer obligation.
  // Never strip negation, clinical terms, timing or service qualifiers.
  clause=String(clause||"").trim().replace(/(?:\s+(?:ya|ah|lah|leh|please)|[呀啊呢啦哦喔])(?=[?？.!！。\s]*$)/iu,"").trim();
  return evidence.isStandalonePriceQuestion(clause)||
    evidence.isGenericChineseFeeQuestion(clause)||evidence.isGenericEnglishAmountQuestion(clause)||
    /^(?:berapa|brapa|brp)\s+(?:caj|harga|kos)[\s?？.!！]*$/iu.test(clause);
}
function approvedNamedPriceClause(clause,{approvedTreatment,services=[],serviceAliases=[]}={}){
  if(!approvedTreatment)return false;
  const {serviceCandidates,findServicesInText}=require("./conversationPromptContext");
  const candidates=serviceCandidates(services,serviceAliases);
  const names=[...new Set(findServicesInText(clause,candidates))];
  if(names.length!==1||names[0]!==approvedTreatment)return false;
  // Remove only the configured treatment name, not arbitrary words. Reuse the
  // existing amount-only evidence rather than a separate named-price grammar.
  // A second obligation (e.g. efficacy, duration, suitability or later fees)
  // must not disappear when the price and business facts are composed.
  const terms=candidates.find(c=>c.name===approvedTreatment)?.terms||[];
  for(const {value} of [...terms].sort((a,b)=>b.value.length-a.value.length)){
    const literal=value.normalize("NFKC").replace(/[.*+?^\${}()|[\]\\]/gu,"\\$&").replace(/\s+/gu,"\\s+");
    const pattern=new RegExp(literal,"iu");
    if(!pattern.test(clause))continue;
    const bare=clause.replace(pattern,"").trim()
      .replace(/^的\s*/u,"").replace(/\s+(?:of|for|untuk)\s*(?=[?？.!！]*$)/iu,"");
    const pronoun=clause.replace(pattern,"it").replace(/\s+/gu," ");
    if(amountOnlyPriceClause(bare)||amountOnlyPriceClause(pronoun))return true;
  }
  return false;
}
function splitPriceBusinessQuestion(value,approvedContext={}){
  const clauses=splitBusinessQuestionClauses(value).filter(q=>!/^(?:hi|hello|hai|你好|您好|请问|請問|please|pls|谢谢(?:你|您)?|謝謝(?:你|您)?|thanks?|thank you|terima kasih|tolong)[\s.!?。！？，😊🙏~]*$/iu.test(q));
  if(clauses.length<2||clauses.length>3)return null;
  const result={};
  const evidence=require("./customerEnquiryEvidence");
  for(const clause of clauses){
    if(standaloneLocationQuestion(clause)){
      if(result.locationText)return null;
      result.locationText=clause;
    }else if(standaloneBusinessHoursQuestion(clause)){
      if(result.hoursText)return null;
      result.hoursText=clause;
    }else{
      const generic=amountOnlyPriceClause(clause);
      const named=!generic&&approvedNamedPriceClause(clause,approvedContext);
      const amountOnly=generic||named;
      if(result.priceText||!amountOnly||!evidence.hasExplicitPriceRequest(clause)||
        evidence.hasDeclinedCommercialEnquiry(clause)||
        /(?:预约|預約|订金|訂金|押金|\b(?:appointment|booking|deposit|refund|cancel|parking|payment)\b)/iu.test(clause))return null;
      result.priceText=clause;
      if(named)result.approvedNamed=true;
    }
  }
  return result.priceText&&(result.locationText||result.hoursText)?result:null;
}
function splitPriceLocationQuestion(value,approvedContext){
  const mixed=splitPriceBusinessQuestion(value,approvedContext);
  return mixed?.locationText?{priceText:mixed.priceText,locationText:mixed.locationText}:null;
}

// A numbered offer reference that cannot establish a verified price may
// support clarification only. Never pass this result to a quote resolver.
function splitUnverifiedOfferLocationQuestion(value){
  const text=String(value||"").normalize("NFKC").trim();
  if(!text||text.length>130)return null;
  const clauses=text.split(/[?？。;；\n，,]+/u).map(stripIndependentQuestionConnector).filter(Boolean);
  if(clauses.length!==2)return null;
  const locations=clauses.filter(q=>standaloneLocationQuestion(q));
  if(locations.length!==1)return null;
  const priceText=clauses.find(q=>q!==locations[0]);
  if(!/^(?:\d{1,2}\s*\+\s*\d{1,2})\s*(?:什么|什麼|多少|的)?\s*(?:价格|價格|价钱|價錢|多少钱|多少錢|price|cost|harga)(?:呢|吗|嗎)?$/iu.test(priceText))return null;
  return {locationText:locations[0],priceText};
}

// A separately complete hours question may share a turn with an already
// approved price. Reuse the standalone hours and price evidence checks.
function splitPriceHoursQuestion(value,approvedContext){
  const mixed=splitPriceBusinessQuestion(value,approvedContext);
  const strip=value=>value.replace(/[?？。!！\s]+$/u,"").trim();
  return mixed?.hoursText?{priceText:strip(mixed.priceText),hoursText:strip(mixed.hoursText)}:null;
}
// Only mask the ambiguous word "operation" when the entire clause is a
// verified business-hours question. Leave every other clause untouched.
function normalizeBusinessHoursClinicalText(value){
  const text=String(value||"").normalize("NFKC");
  if(!/\boperation\s+hours\b/iu.test(text))return text;
  return text.split(/([?？。!！;；\n，,]|\b(?:and|also|dan)\b|(?:以及|还有|還有|和))/iu)
    .map(part=>standaloneBusinessHoursQuestion(part)?part.replace(/\boperation\s+hours\b/iu,"opening hours"):part).join("");
}
// Review and commercial paths share these independently bounded facts.
// Do not infer clinic location from a body-part or treatment question.
function independentReviewBusinessFacts({customerText,branches,hours,language="zh"}={}){
  const clauses=String(customerText||"").normalize("NFKC").split(/[?？。;；\n，,]+|\b(?:and|dan)\b/iu)
    .map(stripIndependentQuestionConnector).filter(Boolean);
  const location=clauses.map(customerText=>confirmedSingleBranchLocationAnswer({customerText,branches,language,resolvedLanguage:language,omitInvitation:true})).find(Boolean);
  const schedule=clauses.map(customerText=>confirmedBusinessHoursAnswer({customerText,hours,language})).find(Boolean);
  return {location,schedule,reply:[location?.reply,schedule?.reply].filter(Boolean).join("\n\n")};
}
// The caller supplies only an already validated review acknowledgement.
// Do not duplicate exact facts or keep conflicting/unchecked administrative
// claims. Preserve safe non-administrative wording whenever possible.
function composeIndependentReviewReply({candidate,facts,fallback,forceFallback=false}={}){
  const text=String(candidate||"").trim();
  if(forceFallback||!text)return [facts?.reply,fallback].filter(Boolean).join("\n\n");
  const paragraphs=text.split(/\n\s*\n/u).map(x=>x.trim()).filter(Boolean);
  const address=facts?.location,schedule=facts?.schedule;
  let foundAddress=false,foundHours=false;
  for(const part of paragraphs){
    if(address&&verifyLocationDraft(part,address,{allowNeutralCourtesy:true})==="verified_address_only"){if(foundAddress)return [facts?.reply,fallback].filter(Boolean).join("\n\n");foundAddress=true;continue;}
    if(schedule&&verifyBusinessHoursDraft(part,schedule,{allowNeutralCourtesy:true})){if(foundHours)return [facts?.reply,fallback].filter(Boolean).join("\n\n");foundHours=true;continue;}
    if((address||schedule)&&/(?:\b(?:address|located|branch|opening hours|operating hours|close[ds]? at|open[ s]*at|alamat|lokasi|waktu operasi)\b|门店地址|門店地址|我们在|我們在|位于|位於|营业时间|營業時間|开到|開到|关门|關門|\d{1,2}[:：]\d{2}|\b\d{1,2}\s*(?:am|pm)\b)/iu.test(part))
      return [facts?.reply,fallback].filter(Boolean).join("\n\n");
  }
  return [text,!foundAddress?address?.reply:null,!foundHours?schedule?.reply:null].filter(Boolean).join("\n\n");
}
function verifyMixedPriceAdditionalDraft(reply,validateAdditional,validatePrice){
  const value=String(reply||"").trim();
  if(!value||value.length>1800||typeof validateAdditional!=="function"||typeof validatePrice!=="function")return false;
  for(const boundary of value.matchAll(/[\r\n;；。！？]+|[.!?](?=\s|$)|[,，]\s*|\s+(?:and|dan|以及|另外)\s+/giu)){
    const left=value.slice(0,boundary.index).trim(),right=value.slice(boundary.index+boundary[0].length).trim();
    if(left&&right&&((validateAdditional(left)&&validatePrice(right))||(validateAdditional(right)&&validatePrice(left))))return true;
  }
  return false;
}

function confirmedSingleBranchLocationAnswer({
  customerText = "", branches = [], language = "zh", modelLocationOnly = false, resolvedLanguage = null, omitInvitation = false,
} = {}) {
  const question = String(customerText || "").trim();
  if (!question || question.length > 130 || !standaloneLocationQuestion(question, modelLocationOnly) ||
      /(?:疼|痛|不舒服|症状|症狀|部位|身体|身體|[价價][钱錢格]|多少钱|多少錢|收费|收費|费用|費用|优惠|優惠|配套|套餐|活动|活動|[预預]约|[病癌]|(?:\b(?:price|cost|fee|promo|package|treatment|pain|symptom|booking|appointment|rawatan|harga)\b))/iu.test(question)) return null;
  // Production has already resolved the language for this turn; direct
  // legacy callers can still infer it from the current message.
  const facts = singleBranchLocationFacts(branches, resolvedLanguage ||
    detectExplicitLanguagePreference(question) || detectMessageLanguage(question) || language);
  if (!facts) return null;
  const {verifiedName: name, verifiedAddress: address} = facts;
  const ms = facts.language === "ms";
  const en = facts.language === "en";
  return {
    kind: "verified_location",
    ...facts,
    reply: ms
      ? "Kami berada di " + (name || "klinik kami") + " 😊\n📍 " + address
        + (modelLocationOnly || omitInvitation ? "" : "\nBila masa yang sesuai untuk datang? Kami boleh bantu semak temujanji.")
      : en
        ? "We're located in " + (name || "our clinic") + " 😊\n📍 " + address
          + (modelLocationOnly || omitInvitation ? "" : "\nWhich day would be convenient for you? We can help check appointment arrangements.")
        : "我们位于 " + (name || "门店") + " 😊\n📍 " + address
          + (modelLocationOnly || omitInvitation ? "" : "\n请问你哪一天比较方便过来呢？我可以帮你了解预约安排 ☺️"),
  };
}

// Only authorize an unchanged, self-contained address answer. This is a
// bounded factual-output contract, not a customer-intent or city-name parser.
// Any unrecognized extra prose stays on the established safe fallback path.
// The full configured address must occur exactly once; contradictory claims,
// unsupported directions/landmarks, pricing and scheduling claims cannot pass.
function verifyLocationDraft(reply, facts, {allowNeutralCourtesy=false,allowNeutralFollowUp=false} = {}) {
  if(allowNeutralFollowUp&&facts&&require("./neutralReplyWording").verifiedFactWithQuestion(reply,facts.language,"location",
    value=>verifyLocationDraft(value,facts,{allowNeutralCourtesy})==="verified_address_only"))return "verified_address_only";
  if (typeof reply !== "string" || !reply.trim()) return "no_draft";
  if (!facts?.verifiedAddress) return "unconfigured";
  const norm = value => String(value || "").normalize("NFKC")
    .replace(/\s+/gu," ").trim().toLowerCase();
  const original = norm(reply), address = norm(facts.verifiedAddress);
  const index = original.indexOf(address);
  if (index < 0) return "address_missing";
  if (original.indexOf(address,index+address.length) >= 0) return "extra_or_unverified_text";
  const clean = value => value.replace(/[\p{P}\p{S}\p{Extended_Pictographic}\uFE0F\u200D]+/gu," ").replace(/\s+/gu," ").trim();
  let prefix=clean(original.slice(0,index)), suffix=clean(original.slice(index+address.length));
  // Optional branch name must be the exact configured name, in a location
  // statement. Do not globally erase it from arbitrary prose.
  const name=clean(norm(facts.verifiedName));
  const endings={zh:["哦","呀","呢","啦"],en:[""],ms:["ya"]};
  // A bounded, non-factual courtesy is not an invented location or booking.
  // Keep exact address verification and reject all other additional claims.
  if(allowNeutralCourtesy){
    const greetings={zh:["您好 ","你好 ","亲爱的 "],en:["hello ","hi "],ms:["hai ","helo "]};
    for(const greeting of greetings[facts.language]||[]){
      if(prefix.startsWith(greeting)){prefix=prefix.slice(greeting.length).trim();break;}
    }
    endings.zh.push("谢谢","谢谢您","谢谢你","哦 谢谢您");
    endings.en.push("thank you","thanks");
    endings.ms.push("terima kasih","ya terima kasih");
  }
  if (suffix && !(endings[facts.language]||[]).includes(suffix)) return "extra_or_unverified_text";
  const wrappers={
    zh:["","地址","我们的地址","门店地址","我们在","我们位于","我们只有一间店在","我们目前在","我们坐落在","我们的门店在","门店位于","亲爱的 我们在","您好 我们在","你好 我们在"],
    en:["","address","our address","clinic address","we re located at","we are located at","we re located in","we are located in","our clinic is located in","our clinic is located at","we re based in","we are based in","we re at","we are at","our clinic is at","you can find us at","here is our address","hi here is our address"],
    ms:["","alamat","alamat kami","alamat klinik","kami berada di","kami terletak di","klinik kami terletak di","lokasi kami di","klinik kami di","ini alamat kami"],
  };
  const allowed=wrappers[facts.language]||[];
  if (allowed.includes(prefix)) return "verified_address_only";
  if (name) {
    // The exact configured address remains mandatory. A display-name suffix
    // such as "(PJ)" is optional, not a different branch or an extra fact.
    const shortName=clean(norm(String(facts.verifiedName||"").replace(/\s*\([A-Z]{1,8}\)\s*$/u,"")));
    const names=[...new Set([name,shortName].filter(Boolean))];
    const labels=facts.language==="zh"?["","地址","哦 地址","哦"]:facts.language==="ms"?["","alamat","ya alamat"]:["","address"];
    for (const actualName of names) for (const start of allowed) for (const label of labels) {
      const joined=[start,actualName,label].filter(Boolean).join(" ");
      if (prefix===joined || (facts.language==="zh" && prefix.replace(/ /gu,"")===joined.replace(/ /gu,"")))
        return "verified_address_only";
    }
  }
  return "extra_or_unverified_text";
}

// Both facts must independently validate. Try natural sentence, line and
// conjunction boundaries; do not prescribe the order or paragraph layout.
// The address validator requires the full configured address exactly once,
// and the supplied price validator rejects any unsupported remaining claims.
function verifyMixedPriceLocationDraft(reply,facts,validatePrice){
  const value=String(reply||"").trim();
  if(!value||value.length>1800||!facts?.verifiedAddress||typeof validatePrice!=="function")return false;
  const location=part=>verifyLocationDraft(part,facts,{allowNeutralCourtesy:true})==="verified_address_only";
  for(const boundary of value.matchAll(/[\r\n;；。！？]+|[.!?](?=\s|$)|[,，]\s*|\s+(?:and|dan|以及|另外)\s+/giu)){
    const left=value.slice(0,boundary.index).trim();
    const right=value.slice(boundary.index+boundary[0].length).trim();
    if(!left||!right)continue;
    if((location(left)&&validatePrice(right))||(location(right)&&validatePrice(left)))return true;
  }
  return false;
}

// Recognize only independent operating-hours clauses, not treatment
// durations, prices, clinical information or customer appointment proposals.
// Unrecognized mixed sentences are not safe to delete wholesale.
function isHoursOnlyClause(value){
  const text=String(value||"").normalize("NFKC").trim().toLowerCase();
  if(!text||/[?？]/u.test(text))return false;
  const heading=/(?:^(?:(?:our|clinic|business)\s+)?(?:opening|operating|business)\s+hours\b|^(?:waktu operasi|waktu buka|masa operasi|jam buka)\b|^(?:营业时间|營業時間|开门时间|開門時間))/u;
  const day=/(?:\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun|weekdays?|weekends?|isnin|selasa|rabu|khamis|jumaat|sabtu|ahad|hari biasa|hujung minggu)\b|(?:星期|周|週|礼拜|禮拜)[一二三四五六日天]|周末|週末|平日)/gu;
  const clock=/(?:\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\b\d{1,2}:\d{2}\b|(?:上午|下午|晚上|早上|中午)?\s*\d{1,2}(?:点|點|时|時)(?:半|\d{1,2}分?)?)/gu;
  const state=/(?:\b(?:open|closed|opens|closes|close|buka|tutup|beroperasi|available)\b|营业|營業|开门|開門|关门|關門|休息|不营业|不營業)/u;
  if(!heading.test(text)&&!((text.match(day)||[]).length&&(state.test(text)||(text.match(clock)||[]).length))&&!(state.test(text)&&(text.match(clock)||[]).length))return false;
  const rest=text.replace(heading,"").replace(day,"").replace(clock,"")
    .replace(/\b(?:we|are|our|the|clinic|centre|center|is|also|only|on|from|to|until|and|at|every|open|closed|opens|closes|close|hours|operating|business|opening|kami|pusat|klinik|pada|dari|hingga|sampai|dan|setiap|buka|tutup|beroperasi|juga|sahaja|pukul|jam|hari|ya)\b/gu,"")
    .replace(/(?:我们|我們|本店|门店|門店|诊所|診所|中心|营业|營業|开门|開門|关门|關門|休息|不营业|不營業|每天|每逢|也|至|到|从|從|和|哦|呀|呢)/gu,"")
    .replace(/[\s\p{P}\p{S}\uFE0F\u200D]+/gu,"");
  return !rest;
}
function reconcileRequestedSchedule(source,schedule){
  const paragraphs=String(source).split(/\r?\n[ \t]*\r?\n/u);
  // Weekly hours are the source of truth. A legacy general/closed display
  // string may have drifted and cannot independently verify a schedule.
  const complete=p=>verifyBusinessHoursDraft(p,schedule,{allowNeutralCourtesy:true});
  // Preserve exactly one verified schedule if no other recognizable hours
  // claims contradict or duplicate it elsewhere.
  const good=paragraphs.map(complete);
  const fragments=line=>line.split(/(?<=[。！？!?])\s*|(?<=\.)\s+|(?<=[;；])\s*/u);
  const hasHours=p=>p.split(/\r?\n/u).some(line=>fragments(line).some(isHoursOnlyClause));
  if(good.filter(Boolean).length===1&&paragraphs.every((p,i)=>good[i]||!hasHours(p)))return source;
  // Remove recognizable hours-only clauses, including an incorrect or
  // incomplete schedule. Never discard a mixed price/service paragraph.
  const kept=paragraphs.flatMap((p,i)=>{
    if(good[i])return [];
    const lines=p.split(/\r?\n/u).map(line=>{
      if(isHoursOnlyClause(line))return "";
      const parts=fragments(line);
      if(!parts.some(isHoursOnlyClause))return line;
      return parts.filter(part=>!isHoursOnlyClause(part)).join(" ").trim();
    });
    const cleaned=lines.join("\n").trim();
    return cleaned?[cleaned]:[];
  });
  return [...kept,schedule.reply].join("\n\n");
}

function appendRequestedBusinessFacts({
  customerText = "", reply = "", branches = [], hours = null, language = "zh", preserveVerifiedSchedule=false,
} = {}) {
  const current = String(customerText || "");
  let source = String(reply || "");
  if (!current.trim() || !source.trim()) return source;

  const wantsLocation = isBusinessLocationQuestion(current);
  const wantsHours = HOURS_QUESTION.test(current)||splitBusinessQuestionClauses(current).some(standaloneBusinessHoursQuestion);
  if (!wantsLocation && !wantsHours) return source;

  const validBranches = (Array.isArray(branches) ? branches : []).filter(b =>
    b && typeof b.address === "string" && b.address.trim()
  );
  const lang = String(language || "").toLowerCase();
  const ms = lang.startsWith("ms");
  const en = lang.startsWith("en");
  let branch = validBranches.length === 1 ? validBranches[0] : null;

  // Never choose an arbitrary branch if a business has several locations.
  // A user may explicitly name the relevant configured branch.
  if (!branch && validBranches.length > 1) {
    const matching = validBranches.filter(b =>
      typeof b.name === "string" && b.name.trim().length >= 3 &&
      current.toLocaleLowerCase().includes(b.name.trim().toLocaleLowerCase())
    );
    if (matching.length === 1) branch = matching[0];
  }

  const additional = [];
  if (wantsLocation) {
    if (branch) {
      const address = branch.address.trim();
      if (!source.toLocaleLowerCase().includes(address.toLocaleLowerCase())) {
        const name = typeof branch.name === "string" ? branch.name.trim() : "";
        additional.push(
          ms ? (name ? "Kami berada di " + name + ".\n" : "") + "Alamat: " + address
            : en ? (name ? "We're located in " + name + ".\n" : "") + "Address: " + address
              : (name ? "我们在 " + name + " 哦～\n" : "") + "地址：" + address + " 😊"
        );
      }
    } else if (validBranches.length > 1) {
      additional.push(ms
        ? "Kami mempunyai beberapa cawangan. Cawangan yang mana anda ingin tahu alamatnya?"
        : en ? "We have multiple branches. Which branch's address would you like?"
          : "我们有多个分行，请问你想了解哪一家分行的地址呢？");
    }
    // Missing/invalid configuration: never invent an address.
  }

  // Shared opening hours are only safe when the branch is unambiguous.
  if (wantsHours && branch && hours && typeof hours === "object") {
    const general = typeof hours.general === "string" ? hours.general.trim() : "";
    const closed = typeof hours.closed === "string" ? hours.closed.trim() : "";
    const confirmed = [general, closed].filter(Boolean).join("；");
    // Use the same complete weekly facts as a standalone hours answer.
    // Replace recognizable contradictory schedule copy, rather than append
    // a second schedule. Preserve the existing legacy formatter otherwise.
    const schedule=preserveVerifiedSchedule?confirmedBusinessHoursAnswer({customerText:"Opening hours?",hours,language}):null;
    if(schedule){
      source=reconcileRequestedSchedule(source,schedule);
    }else if (confirmed && (!general || !source.includes(general))) {
      additional.push(ms ? "Waktu operasi: " + confirmed :
        en ? "Opening hours: " + confirmed : "营业时间：" + confirmed);
    }
  }

  return additional.length ? [source, ...additional].join("\n\n") : source;
}


// Do not tell a customer that this clinic has multiple branches when the
// configured, verified location list contains only one. This correction
// never chooses an address from an ad, AI guess or CRM text.
const FALSE_BRANCHES=/(?:多个|多間|多家|几家|幾家|好几|幾間|different|several|multiple|many|various|a\s+few|beberapa|banyak).{0,20}(?:分行|分店|门店|門店|branch|branches|outlets?|cawangan)|(?:分行|分店|门店|門店|branches|outlets?|cawangan).{0,16}(?:很多|多个|多間|多家|好几|several|multiple|many|beberapa)/iu;
// Require a complete Chinese branch-choice noun. `哪一` alone is only
// a prefix and also appears in `哪一种套餐`, which is NOT about branches.
// Keep actual `哪一家分行` / `哪个门店` correction intact.
const FALSE_BRANCH_CHOICE=/(?:最方便|最近|附近|哪(?:一家|一间|一間|一个|一個|家|间|間|个|個)|nearest|closest|which|most\s+convenient).{0,18}(?:分行|分店|门店|門店|branch|branches|outlets?|cawangan)|(?:分行|分店|门店|門店|branches|outlets?|cawangan).{0,12}(?:最方便|最近|哪(?:一家|一间|一間|一个|一個|家|间|間|个|個)|nearest|closest|which)/iu;
const UNNECESSARY_AREA=/(?:靠近哪一区|靠近哪一區|靠近哪个区|靠近哪個區|在哪一区|在哪一區|which\s+area\s+(?:are\s+you|do\s+you)|what\s+area\s+(?:are\s+you|do\s+you)|kawasan\s+mana)/iu;
function correctUnsupportedBranchReply({customerText="",reply="",branches=[],language="zh"}={}){
 const items=(Array.isArray(branches)?branches:[]).filter(b=>
   b&&typeof b.name==="string"&&b.name.trim()&&typeof b.address==="string"&&b.address.trim());
 const original=String(reply||"").trim();
 const choice=FALSE_BRANCH_CHOICE.test(original);
 const multiple=FALSE_BRANCHES.test(original);
 if(items.length!==1||!original||(!choice&&!multiple))
   return {reply:original,changed:false};
 const b=items[0],lang=String(language||"").toLowerCase();
 const fact=lang.startsWith("en")
  ?"Our currently confirmed location is "+b.name.trim()+". Address: "+b.address.trim()+". 😊"
  :lang.startsWith("ms")
   ?"Lokasi yang disahkan ialah "+b.name.trim()+". Alamat: "+b.address.trim()+". 😊"
   :"我们目前确认的门店在"+b.name.trim()+"哦 😊\n地址："+b.address.trim()+"。";
 // Work at clause boundaries, not the first false claim in a full sentence:
 // "我们有多个分行，3D First Trial RM488，你方便什么时候来？"
 // must retain the price and appointment question.
 const clauses=original.match(/[^，,；;。.!！?？\n]+[，,；;。.!！?？\n]*/gu)||[original];
 const misleadingArea=/(?:你|您).{0,12}(?:靠近哪里|靠近哪裡|想去哪家|想去哪一家|想去哪間|想去哪间|选哪家|選哪家|which branch|which outlet)|(?:which|what).{0,12}(?:branch|outlet|cawangan)/iu;
 const emptyPreamble=/^(?:我们有|我們有|我们|我們|我帮你看看|我幫你看看|帮你看看|幫你看看|我可以帮你看看|我可以幫你看看|we\s+(?:have|offer)|we|kami\s+(?:ada|mempunyai)|kami)$/iu;
 const independentInfo=/(?:RM\s*\d+|[39]\s*d|First\s+Trial|骨盆|疗程|療程|护理|護理|价钱|價錢|价格|價格|评估|評估|预约|預約|appointment|booking|treatment|rawatan|package|promo)/iu;
 const retained=clauses.map(part=>{
   if((choice||multiple)&&(UNNECESSARY_AREA.test(part)||misleadingArea.test(part)))return "";
   const bad=[FALSE_BRANCHES.exec(part),FALSE_BRANCH_CHOICE.exec(part)]
     .filter(Boolean).sort((a,b)=>a.index-b.index);
   if(!bad.length)return part;
   const first=bad[0],last=bad.at(-1);
   const before=part.slice(0,first.index).trim();
   const after=part.slice(last.index+last[0].length)
     .replace(/^[\s，,；;:：]+/u,"").trim();
   const keepBefore=before&&!emptyPreamble.test(before)?before:"";
   // A mixed clause can contain an independent price or booking statement
   // after the false claim. Retain it, but never retain dangling location
   // selection text or a bare conjunction.
   const keepAfter=after&&independentInfo.test(after)&&
     !misleadingArea.test(after)&&!FALSE_BRANCHES.test(after)&&
     !FALSE_BRANCH_CHOICE.test(after)
       ?after.replace(/^(?:但|不过|不過|and|but)\s*/iu,""):"";
   return [keepBefore,keepAfter].filter(Boolean).join(" ");
 }).join("").replace(/^[\s，,；;]+|[\s，,；;]+$/gu,"").trim();
 const final=retained&&retained.toLocaleLowerCase().includes(b.address.trim().toLocaleLowerCase())
   ?retained:[retained,fact].filter(Boolean).join("\n\n");
 return {reply:final,changed:final!==original};
}

module.exports = { composeIndependentReviewReply, independentReviewBusinessFacts, appendRequestedBusinessFacts, correctUnsupportedBranchReply,
  isBusinessLocationQuestion, withoutStandaloneBusinessHoursQuestions, splitPriceBusinessQuestion, splitPriceLocationQuestion, splitUnverifiedOfferLocationQuestion, splitPriceHoursQuestion, normalizeBusinessHoursClinicalText, verifyMixedPriceAdditionalDraft, confirmedSingleBranchLocationAnswer, verifyLocationDraft, verifyMixedPriceLocationDraft, standaloneLocationQuestion, singleBranchLocationFacts, standaloneBusinessHoursQuestion, confirmedBusinessHoursAnswer, verifyBusinessHoursDraft };
