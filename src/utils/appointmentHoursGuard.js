"use strict";

// Shared appointment-preference validation. Actual slot availability is staff-owned.
// Values come from clinicConfig.hours.weekly (loaded from Neon Settings).
const ZONE = "Asia/Kuala_Lumpur";
const DAYS = ["sunday","monday","tuesday","wednesday","thursday","friday","saturday"];
const ZH_DAYS = ["星期日","星期一","星期二","星期三","星期四","星期五","星期六"];
const MS_DAYS = ["Ahad","Isnin","Selasa","Rabu","Khamis","Jumaat","Sabtu"];
const WEEK_ALIASES = [
  ["sunday","sun","ahad"],["monday","mon","isnin"],["tuesday","tue","selasa"],
  ["wednesday","wed","rabu"],["thursday","thu","khamis"],
  ["friday","fri","jumaat"],["saturday","sat","sabtu"],
];
const SCHEDULE_TURN = /(?:预约|預約|约|約|安排|时间|時間|空档|空檔|方便|今天|明天|后天|後天|星期|礼拜|禮拜|周[一二三四五六日天]|週[一二三四五六日天]|早上|上午|下午|晚上|中午|点|點|\b(?:appointment|book|booking|visit|slot|available|today|tomorrow|weekday|weekend|morning|afternoon|evening|monday|tuesday|wednesday|thursday|friday|saturday|sunday|isnin|selasa|rabu|khamis|jumaat|sabtu|ahad|temujanji|janji temu|pukul|hari ini|esok)\b)/iu;
function localParts(at = new Date()) {
  const value = new Date(at);
  if (!Number.isFinite(value.getTime())) return null;
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB",{
    timeZone:ZONE,year:"numeric",month:"2-digit",day:"2-digit",
    hour:"2-digit",minute:"2-digit",hourCycle:"h23",
  }).formatToParts(value).filter(x=>x.type!=="literal").map(x=>[x.type,+x.value]));
  const date=[p.year,String(p.month).padStart(2,"0"),String(p.day).padStart(2,"0")].join("-");
  return {date,weekday:new Date(date+"T12:00:00Z").getUTCDay(),minute:p.hour*60+p.minute};
}
function weekday(date){return new Date(date+"T12:00:00Z").getUTCDay();}
function plusDays(date,n){return new Date(Date.parse(date+"T12:00:00Z")+n*86400000).toISOString().slice(0,10);}
function validDate(y,m,d){
  const date=String(y).padStart(4,"0")+"-"+String(m).padStart(2,"0")+"-"+String(d).padStart(2,"0");
  const timestamp=Date.parse(date+"T12:00:00Z");
  return y>=2000&&y<2100&&Number.isFinite(timestamp)&&
    new Date(timestamp).toISOString().slice(0,10)===date?date:null;
}

// Calendar names used in Malaysian English and Malay.
const MONTH_NAMES=[
  ["january","jan","januari"],["february","feb","februari"],["march","mar","mac"],
  ["april","apr"],["may","mei"],["june","jun"],["july","jul","julai"],
  ["august","aug","ogos"],["september","sept","sep"],["october","oct","oktober","okt"],
  ["november","nov"],["december","dec","disember","dis"],
];
const MONTH_PATTERN=MONTH_NAMES.flat().sort((a,b)=>b.length-a.length).join("|");
const DAY_FIRST="\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?("+MONTH_PATTERN+")\\.?(?:\\s*,?\\s*(20\\d{2}))?(?!\\w)";
const MONTH_FIRST="\\b("+MONTH_PATTERN+")\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*(20\\d{2}))?(?!\\w)";
function monthNumber(name){return MONTH_NAMES.findIndex(names=>names.includes(name.toLowerCase()))+1;}
function calendarDate(year,month,day,anchorDate){
  const y=year?+year:+anchorDate.slice(0,4);
  const date=validDate(y,month,day);
  return !year&&date&&date<anchorDate&&+anchorDate.slice(5,7)>=11&&month<=2?validDate(y+1,month,day):date;
}
const DAYPART=/(?:上午|早上|中午|下午|晚上|傍晚|凌晨|\bmorning\b|\bafternoon\b|\bevening\b|\bpagi\b|\bpetang\b|\bmalam\b|\btengah hari\b)/iu;
const APPOINTMENT_HISTORY_LIMIT = 20;
const SHORT_CONTEXT_MS = 36*3600000;
const MAX_CONTEXT_MS = 30*24*3600000;
const BARE_TIME=/^(?:(?:at|pukul|jam)\s+)?(?:\d{1,2}(?:[:.：]\d{2})?\s*(?:a\.?m\.?|p\.?m\.?|pagi|petang|malam|tengah hari)|\d{1,2}[:.：]\d{2}|(?:上午|早上|中午|下午|晚上|傍晚)?[零〇一二两兩三四五六七八九十\d]{1,3}\s*(?:点|點|时|時)(?:\s*(?:半|[零〇一二两兩三四五六七八九十\d]{1,3}\s*分?))?|(?:morning|afternoon|evening|pagi|petang|malam|tengah hari|上午|早上|中午|下午|晚上|傍晚))[？?.!！。\s]*$/iu;
function preferenceText(text){
  return String(text||"").normalize("NFKC").trim()
    // Casual scheduling corrections often end in an emoji or Chinese question particle.
    // Normalize the conversational wrapper only; never remove date/time evidence.
    .replace(/(?:[\p{Extended_Pictographic}\uFE0F\s])+$/gu,"").trim()
    .replace(/(?:呢|呀|啊|哦|喔|噢|哈)(?=[。.!?！？\s]*$)/u,"")
    .replace(/^(?:sorry|抱歉|不好意思|对不起|對不起)[，,：:\s]+/iu,"")
    .replace(/^(?:yes|please|ok(?:ay)?|baik|boleh)[,\s]+/iu,"")
    // A polite availability question can be a complete date or clock answer.
    // Bare-calendar/time validators below still require the entire remainder
    // to be scheduling evidence, not a price, duration or unrelated question.
    .replace(/^is\s+(.+?)\s+(?:ok(?:ay)?|alright|fine)\s*[?？.!。]*$/iu,"$1")
    .replace(/(?:[,\s]+(?:please|pls|thanks|thank you|ya|ok(?:ay)?(?:\s+ma)?|terima kasih|boleh)|[，,\s]*(?:谢谢|謝謝|可以吗|可以嗎|可以的))[。.!?！？\s]*$/iu,"").trim();
}
// Compact HHMM is only normalized for a bare scheduling answer or a
// weekday-qualified answer, never an amount, ID, year in prose or phone number.
function compactAppointmentClock(text,{allowInvalid=false}={}){
  const value=preferenceText(text);
  const match=/^((?:(?:或者|或|還是|还是|or\s+|atau\s+)\s*)?(?:(?:下|这|這|本)?(?:星期|周|週|礼拜|禮拜)[一二三四五六日天]|(?:next\s+|this\s+)?(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?))?\s*(?:上午|早上|下午|晚上|at\s+|pukul\s+|jam\s+)?)(\d{2})(\d{2})(\s*(?:am|pm|pagi|petang)?[？?.!！。\s]*)$/iu.exec(value);
  return match && (allowInvalid || (+match[2]<=23 && +match[3]<=59))
    ? match[1].trimEnd()+" "+match[2]+":"+match[3]+match[4] : null;
}
function isBareTimePreference(text){return BARE_TIME.test(preferenceText(text));}
// Recognize an entire bare clock range, not a price, duration or arbitrary
// prose. In a scheduling thread even an invalid range is a time answer.
function isBareAppointmentRange(text){
  return /^(?:\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\s*(?:[-–—~]|to|until|至|到|hingga|sampai)\s*\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?))[。.!?！？\s]*$/iu.test(preferenceText(text));
}
function ambiguousNoonRange(text){
  // Do not reinterpret midnight as noon. Ask before using a range in CRM.
  const m=/^(\d{1,2})(?::(\d{2}))?\s*a\.?m\.?\s*(?:[-–—~]|to|until|至|到|hingga|sampai)\s*12(?::00)?\s*a\.?m\.?[。.!?！？\s]*$/iu.exec(preferenceText(text));
  if(!m||+m[1]<1||+m[1]>11||+(m[2]||0)>59)return null;
  return (m[1]+(m[2]?":"+m[2]:"")+"am");
}


// Validate only a question that explicitly contrasts noon and midnight and
// preserves the same morning start. No booking/availability claims allowed.
function noonClarificationStart(text){
  const value=String(text||"").normalize("NFKC").replace(/[😊🙂☺️🙏]/gu,"").trim();
  if(value.length>180||!/[?？]$/u.test(value)||claimsConfirmedAppointment(value))return null;
  const patterns=[
    /^(?:想确认一下|想確認一下|请问|請問|确认一下|確認一下|您是指|你是指|您的意思是|你的意思是)(?:[，,：:\s]*(?:您|你)(?:是指|指|的意思是))?\s*(\d{1,2}(?::\d{2})?\s*am)\s*(?:到|至|[-–])\s*(?:中午12点\s*\(?12pm\)?|12pm\s*(?:\(中午\))?)\s*[，,、\s]*(?:不是|而不是)\s*(?:凌晨12点\s*\(?12am\)?|12am\s*(?:\(凌晨\))?)\s*[，,\s]*(?:对吗|對嗎|是吗|是嗎|吗|嗎)?[?？]$/iu,
    /^(?:(?:just to check|just to clarify|to clarify|may i confirm)[,:\s]+)?(?:do you mean|did you mean|is that)\s+(\d{1,2}(?::\d{2})?\s*am)\s*(?:to|[-–])\s*12pm\s*(?:\(noon\))?\s*[, ]*(?:not|rather than)\s*12am\s*(?:\(midnight\))?\s*[?？]$/iu,
    /^(?:(?:untuk kepastian|sekadar memastikan)[,:\s]+)?(?:maksud anda|adakah maksud anda)\s+(\d{1,2}(?::\d{2})?\s*am)\s*(?:hingga|sampai|[-–])\s*12pm\s*(?:\(tengah hari\))?\s*[, ]*bukan\s*12am\s*(?:\(tengah malam\))?\s*[?？]$/iu
  ];
  for(const pattern of patterns){
    const match=pattern.exec(value);
    if(match){const start=match[1].replace(/\s/g,"").toLowerCase();return ambiguousNoonRange(start+"-12am");}
  }
  return null;
}
function resolvedNoonRange({customerText,previousVerifiedSchedulingPrompt,recentCustomerMessages=[],recentCustomerTexts=[],receivedAt=new Date(),now=new Date()}={}){
  const start=noonClarificationStart(previousVerifiedSchedulingPrompt);
  if(!start||rejectsPreference(customerText))return null;
  // Require the immediately preceding customer message and a matching
  // delivered clarification. Never derive a range from model/staff text.
  const history=appointmentHistory({recentCustomerMessages,recentCustomerTexts,receivedAt,now});
  const prior=history[0];
  if(!prior||ambiguousNoonRange(prior.content)!==start)return null;
  const answer=preferenceText(customerText).replace(/[。.!！\s]+$/u,"").trim();
  if(/^(?:对|對|是|是的|对的|對的|没错|沒錯|yes|correct|that's right|ya|betul|tepat|12\s*p\.?m\.?|中午12点|中午12點|12 tengah hari|noon)$/iu.test(answer))return start+"-12pm";
  const shorthand=/^(\d{1,2}(?::\d{2})?)\s*(?:[-–—~]|to|until|至|到|hingga|sampai)\s*12\s*p\.?m\.?$/iu.exec(answer);
  return shorthand&&shorthand[1]+"am"===start?start+"-12pm":null;
}

// A day number is never a date by itself; resolve only against customer evidence.
function partialCalendarDay(text){
  const match=/^(\d{1,2})\s*[号號日]\s*(?:哦|噢|喔|啊|呀|啦|呢|哈)?[。.!?！？\s]*$/u.exec(preferenceText(text));
  return match&&+match[1]>=1&&+match[1]<=31?+match[1]:null;
}
function explicitCalendarText(text){
  return /\d{1,2}[/-]\d{1,2}|\d{1,2}月\s*\d{1,2}/u.test(text)||
    new RegExp(DAY_FIRST,"iu").test(text)||new RegExp(MONTH_FIRST,"iu").test(text);
}
function customerDateEvidence(content,anchorDate){
  if(/(?:旧预约|之前的预约|上次预约|old booking|previous appointment|last appointment)/iu.test(content))return false;
  return schedulingEvidence(content,anchorDate)||
    (explicitCalendarText(content)&&
      /(?:不是说了|不是說了|已经说了|已經說了|我说了|我說了|already (?:said|told))/iu.test(content)&&
      !/(?:优惠|促销|价格|活动|promo|price|offer)/iu.test(content));
}
function rejectsPreference(text){
  return /(?:取消(?:预约|預約)?|不(?:要|想|能|可以)(?:来|來|过来|過來|预约|預約)|不能(?:了|来|來)|\b(?:cancel(?:led|ling)?|cannot (?:come|make it|attend)|can't (?:come|make it|attend)|not available|no longer interested|(?:decided|choose|chosen) not to proceed|(?:do not|don't|won't) (?:want to )?proceed|not proceeding|tak jadi|batal(?:kan)?|tak boleh datang)\b|\b(?:cannot|can't|not possible|doesn['’]t work|won['’]t work)\s*[.!?]*$|不(?:行|方便|可以)[。！？\s]*$)/iu.test(text);
}
function isBareCalendarPreference(text,anchorDate){
  const value=compactAppointmentClock(text)||preferenceText(text);
  if(!detectDate(value,anchorDate))return false;
  const rest=value.replace(new RegExp(DAY_FIRST,"giu"),"")
    .replace(new RegExp(MONTH_FIRST,"giu"),"")
    .replace(/\b(?:20\d{2}[/-]\d{1,2}[/-]\d{1,2}|\d{1,2}[/-]\d{1,2}(?:[/-]20\d{2})?)\b/gu,"")
    .replace(/(?:20\d{2}年\s*)?\d{1,2}月\s*\d{1,2}[日号號]?/gu,"")
    .replace(/(?:今天|今日|明天|后天|後天|(?:下|这|這|本)?(?:个|個)?(?:星期|周|週|礼拜|禮拜)[一二三四五六日天1-7])/gu,"")
    .replace(/\b(?:day after tomorrow|today|tomorrow|hari ini|esok|lusa)\b/giu,"")
    .replace(new RegExp("\\b(?:(?:next|this|coming|hari)\\s+)?(?:"+WEEK_ALIASES.flat().join("|")+")\\b","giu"),"")
    .replace(/^(?:或者|或|還是|还是|or\b|atau\b)\s*/iu,"")
    .replace(/^[\s,，。.!?！？-]+|[\s,，。.!?！？-]+$/gu,"").trim();
  return !rest||isBareTimePreference(rest);
}
function appointmentHistory({recentCustomerMessages,recentCustomerTexts,receivedAt,now,maxAgeMs=SHORT_CONTEXT_MS}){
  const history=recentCustomerMessages.length?recentCustomerMessages:
    recentCustomerTexts.map(content=>({content,createdAt:receivedAt}));
  const latest=new Date(receivedAt).getTime(),current=new Date(now).getTime();
  return history.map(item=>{
    const content=typeof item==="string"?item:String(item?.content||"");
    const at=typeof item==="string"?receivedAt:(item?.createdAt||item?.created_at||item?.pricingCreatedAtMs||null);
    const timestamp=at==null?NaN:new Date(at).getTime();
    return {content,timestamp,local:Number.isFinite(timestamp)?localParts(timestamp):null,verifiedSchedulingPrompt: item?.verifiedSchedulingPrompt===true};
  }).filter(item=>item.local&&item.timestamp<=latest&&item.timestamp<=current+120000&&
    current-item.timestamp<=maxAgeMs).sort((a,b)=>b.timestamp-a.timestamp).slice(0,APPOINTMENT_HISTORY_LIMIT);
}
function schedulingEvidence(content,anchorDate){
  const original=String(content||"");
  content=require("./verifiedPricingBusinessFacts").withoutStandaloneBusinessHoursQuestions(original);
  if(!content.trim())return false;
  const visit=/(?:预约|預約|安排|过来|過來|来店|來店|有空|还有位置|還有位置|有位置|有位|空位|空档|空檔|方便|可以(?:吗|嗎)|几点|幾點|几时|幾時|\b(?:appointment|booking|book|visit|slot|available|come|temujanji|janji temu)\b)/iu;
  const promo=/(?:优惠|促销|价格|价钱|活动|promotion|discount|promo|price|offer|diskaun)/iu;
  return (!promo.test(content)||/(?:预约|預約|\b(?:appointment|book|visit)\b)/iu.test(content))&&
    (visit.test(content)||isBareCalendarPreference(original,anchorDate)||isBareTimePreference(original));
}

function parseCalendar(text,anchorDate){
  const source=String(text||"").normalize("NFKC");
  if(!anchorDate || !/^\d{4}-\d{2}-\d{2}$/.test(anchorDate))return null;
  const found=new Set();
  let invalid=false;
  const add=(v)=>{if(v)found.add(v);else invalid=true;};
  for(const m of source.matchAll(/\b(20\d{2})[/-](\d{1,2})[/-](\d{1,2})\b/gu))
    add(validDate(+m[1],+m[2],+m[3]));
  for(const m of source.matchAll(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](20\d{2}))?\b/gu)){
    if(m.index>0&&/[\d/-]/u.test(source[m.index-1]))continue;
    add(calendarDate(m[3],+m[2],+m[1],anchorDate));
  }
  for(const m of source.matchAll(/(?:(20\d{2})年\s*)?(\d{1,2})月\s*(\d{1,2})[日号號]?/gu))
    add(calendarDate(m[1],+m[2],+m[3],anchorDate));
  // Match day-first expressions once, then mask their spans so "29 November
  // 3.00 PM" cannot also be misread as November 3.
  const dayFirstMatches=[...source.matchAll(new RegExp(DAY_FIRST,"giu"))];
  for(const m of dayFirstMatches)add(calendarDate(m[3],monthNumber(m[2]),+m[1],anchorDate));
  let remaining=source;
  for(const m of dayFirstMatches.slice().reverse())
    remaining=remaining.slice(0,m.index)+" ".repeat(m[0].length)+remaining.slice(m.index+m[0].length);
  for(const m of remaining.matchAll(new RegExp(MONTH_FIRST,"giu"))){
    if(/^(?:[:.]\d|\s*(?:am|pm)\b)/iu.test(remaining.slice(m.index+m[0].length)))continue;
    add(calendarDate(m[3],monthNumber(m[1]),+m[2],anchorDate));
  }
  const explicitDates=[...found];
  const weekdayDate=(day,prefix,date)=>{
    if(!prefix&&explicitDates.length===1&&weekday(explicitDates[0])===day&&
      !/(?:\bor\b|\band\b|或者|还是|還是|或|\batau\b)/iu.test(source))return;
    add(date);
  };
  for(const [pattern,offset] of [
    [/(?:今天|今日|\btoday\b|\bhari ini\b)/iu,0],
    [/(?:明天|(?<!day after )\btomorrow\b|\besok\b)/iu,1],
    [/(?:后天|後天|\bday after tomorrow\b|\blusa\b)/iu,2],
  ])if(pattern.test(source))add(plusDays(anchorDate,offset));
  for(const m of source.matchAll(/((?:下|这|這|本)(?:个|個)?(?:星期|礼拜|禮拜|周|週)|(?:星期|礼拜|禮拜|周|週))\s*([一二三四五六日天1-7])(?!\s*次)/gu)){
    const target=/^[1-7]$/u.test(m[2])?+m[2]%7:
      m[2]==="日"||m[2]==="天"?0:"一二三四五六".indexOf(m[2])+1;
    let distance=(target-weekday(anchorDate)+7)%7;
    if(m[1].startsWith("下")){
      const daysSinceMonday=(weekday(anchorDate)+6)%7;
      distance=7-daysSinceMonday+((target+6)%7);
    }
    weekdayDate(target,m[1].startsWith("下")?"next":"",plusDays(anchorDate,distance));
  }
  for(let d=0;d<WEEK_ALIASES.length;d++){
    const pattern=new RegExp("\\b(?:(next|this|coming)\\s+)?(?:"+WEEK_ALIASES[d].join("|")+")\\b","giu");
    for(const m of source.matchAll(pattern)){
      let distance=(d-weekday(anchorDate)+7)%7;
      if(m[1]?.toLowerCase()==="next")distance=7-(weekday(anchorDate)+6)%7+(d+6)%7;
      weekdayDate(d,m[1],plusDays(anchorDate,distance));
    }
  }
  const dates=[...found];
  return invalid?{invalid:true,dates}:dates.length===1?{date:dates[0],dates}:dates.length>1?{ambiguous:true,dates}:null;
}
function detectDate(text,anchorDate){
  const parsed=parseCalendar(text,anchorDate);
  return parsed?.invalid?null:parsed?.date?{date:parsed.date}:parsed?.ambiguous?{ambiguous:true}:null;
}
function toMinute(hhmm){
  if(!/^\d{1,2}:\d{2}$/u.test(String(hhmm||"")))return null;
  const [h,m]=hhmm.split(":").map(Number);
  return h<24&&m<60?h*60+m:null;
}
function intervals(hours,dayIndex){
  const weekly=hours?.weekly;
  if(!weekly||typeof weekly!=="object"||Array.isArray(weekly)||
     !Object.prototype.hasOwnProperty.call(weekly,DAYS[dayIndex]))return null;
  const raw=weekly[DAYS[dayIndex]];
  if(raw===null||raw===false||raw?.closed===true)return [];
  const slots=Array.isArray(raw)?raw:[raw];
  const times=slots.map(s=>[toMinute(s?.open),toMinute(s?.close)]);
  return times.every(([open,close])=>open!==null&&close!==null&&close>open)?times:null;
}

// Staff commonly type 1130am or 130pm. Normalize only a complete
// compact clock with an explicit meridiem, never bare numbers or prices.
function normalizeExplicitStaffClock(text){
 return String(text||"").normalize("NFKC").replace(/(?<![\d:.：])\b(\d{1,2})(\d{2})(\s*[ap]\.?m\.?)(?!\w)/giu,"$1:$2$3");
}

// Clock extraction is deliberately separate from conversational intent.
// Each clock retains its source span; a range is not a pair of alternatives.
function parseClockPreference(text){
  const value=String(text||"").normalize("NFKC");
  const tokens=[];
  const digits={"零":0,"〇":0,"一":1,"二":2,"两":2,"兩":2,"三":3,"四":4,
    "五":5,"六":6,"七":7,"八":8,"九":9,"十":10};
  function number(input){
    if(/^\d{1,2}$/.test(input))return +input;
    if(input==="十")return 10;
    if(input.startsWith("十"))return 10+(digits[input.slice(1)]||0);
    if(input.endsWith("十"))return (digits[input.slice(0,-1)]||0)*10;
    if(input.includes("十")){
      const [a,b]=input.split("十");
      return (digits[a]||0)*10+(digits[b]||0);
    }
    return Object.prototype.hasOwnProperty.call(digits,input)?digits[input]:null;
  }
  const periodPattern=/(?:下午|傍晚|晚上|\bafternoon\b|\bevening\b|\bpetang\b|\bmalam\b|上午|早上|凌晨|\bmorning\b|\bpagi\b)/giu;
  function markerFromWord(word){
    return /下午|傍晚|晚上|afternoon|evening|petang|malam/iu.test(word)?"pm":"am";
  }
  function add(m,h,min,marker="",explicit=false){
    const index=m.index, end=index+m[0].length;
    if(tokens.some(t=>index<t.end&&end>t.index))return;
    tokens.push({index,end,h,min,marker,explicit});
  }
  for(const m of value.matchAll(/([零〇一二两兩三四五六七八九十\d]{1,3})\s*(?:点|點|时|時)(?:\s*(半|[零〇一二两兩三四五六七八九十\d]{1,3})\s*分?)?/gu))
    add(m,number(m[1]),m[2]==="半"?30:m[2]?number(m[2]):0);
  for(const m of value.matchAll(/(?<!\d)(\d{1,2})[:.：](\d{2})(?:\s*(a\.?m\.?|p\.?m\.?|pagi|petang|malam|tengah hari))?(?!\d)/giu)){
    const suffix=String(m[3]||"").toLowerCase().replace(/\./g,"");
    const marker=/^(?:am|pm)$/.test(suffix)?suffix:suffix?(/petang|malam|tengah hari/.test(suffix)?"pm":"am"):"";
    add(m,+m[1],+m[2],marker,Boolean(suffix));
  }
  for(const m of value.matchAll(/(?<![\d:.：])\b(\d{1,2})\s*(a\.?m\.?|p\.?m\.?|pagi|petang|malam|tengah hari)\b/giu)){
    const suffix=m[2].toLowerCase().replace(/\./g,"");
    add(m,+m[1],0,/^(?:am|pm)$/.test(suffix)?suffix:/petang|malam|tengah hari/.test(suffix)?"pm":"am",true);
  }
  // "3 to 5pm" shares the suffix of the second endpoint. A date/price
  // numeral is never treated as a clock without a range connector.
  for(const m of value.matchAll(/(?<![\d:.])\b(\d{1,2})\s*(?=(?:to|until|[-–])\s*\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)\b)/giu))
    add(m,+m[1],0);
  tokens.sort((a,b)=>a.index-b.index);
  const periods=[...value.matchAll(periodPattern)];
  const connector=/^\s*(?:to|until|through|[-–—~]|至|到|hingga|sampai)\s*$/iu;
  const between=(a,b)=>value.slice(a.end,b.index);
  let invalid=false;
  for(let i=0;i<tokens.length;i++){
    const t=tokens[i],prior=tokens[i-1],next=tokens[i+1];
    let marker=t.marker;
    if(!marker){
      const nearby=periods.filter(p=>p.index<t.index&&p.index>=(prior?.end||0)).at(-1);
      if(nearby)marker=markerFromWord(nearby[0]);
      else if(next&&connector.test(between(t,next))&&next.marker)marker=next.marker;
      else if(prior&&/^\s*(?:to|until|through|[-–—~]|至|到|或(?:者)?|还是|還是|or|atau|hingga|sampai)\s*$/iu.test(between(prior,t))&&prior.resolvedMarker)marker=prior.resolvedMarker;
    }
    if(!Number.isInteger(t.h)||!Number.isInteger(t.min)||t.h<0||t.h>23||t.min<0||t.min>59||
      (t.explicit&&(t.h<1||t.h>12))){
      invalid=true;continue;
    }
    t.resolvedMarker=marker;
    let h=t.h;
    if(marker==="pm"&&h>0&&h<12)h+=12;
    if(marker==="am"&&h===12)h=0;
    if(!marker&&h>0&&h<8){t.ambiguous=true;continue;}
    t.minute=h*60+t.min;
    // Only local, explicit rejection counts. Complex corrections are left
    // to the model/clarification, not guessed by choosing the last number.
    const before=value.slice(prior?.end||0,t.index);
    const after=value.slice(t.end,next?.index??value.length);
    t.rejected=/(?:\bnot|\bexcept|\bno|不要|不是|不能|不选|不選|bukan|jangan)\s*$/iu.test(before)||
      /^\s*[,，]\s*(?:no[,\s]+actually|actually|sorry[,\s]+(?:i mean|make it)|更正|改成|改为|改為|换成|換成)/iu.test(after)||
      /^\s*(?:[,，]?\s*)?(?:not (?:possible|available|good|suitable|okay|ok)|doesn['’]t work|won['’]t work|cannot\b|can't\b|不行|不方便|不可以|tak boleh|tidak sesuai)/iu.test(after);
  }
  const accepted=tokens.filter(t=>Number.isInteger(t.minute)&&!t.rejected);
  const ranges=[];
  for(let i=0;i<tokens.length-1;i++){
    const a=tokens[i],b=tokens[i+1];
    if(!connector.test(between(a,b)))continue;
    if(!Number.isInteger(a.minute)||!Number.isInteger(b.minute)||a.rejected||b.rejected||a.minute>=b.minute){
      invalid=true;continue;
    }
    ranges.push([a.minute,b.minute]);
  }
  // Mixed alternatives/ranges require clarification rather than collapsing
  // distinct meanings. Keep the exact range endpoints if a single window.
  const range=ranges.length===1&&accepted.length===2?ranges[0]:null;
  if(ranges.length&&!range)invalid=true;
  return {times:[...new Set(accepted.map(t=>t.minute))],range,invalid,
    rejected:tokens.some(t=>t.rejected),hasClock:tokens.length>0};
}
function timesInText(text){return parseClockPreference(text).times;}

function durationFromText(text){
  const source=String(text||"").normalize("NFKC");
  // Ranges use the upper estimate so a booking cannot overrun closing.
  const range=/(\d+)\s*[-–~至到]\s*(\d+)\s*(?:分钟|分鐘|minutes?|mins?)/iu.exec(source);
  if(range)return Math.max(+range[1],+range[2]);
  const cn=/(\d+)\s*(?:小时|小時)\s*(?:(\d+)\s*(?:分钟|分鐘|分))?/u.exec(source);
  const en=/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|jam|h)\b\s*(?:(\d+)\s*(?:minutes?|mins?|minit|m)\b)?/iu.exec(source);
  const minutes=/(\d+)\s*(?:minutes?|mins?|minit|分钟|分鐘)/iu.exec(source);
  const length=cn?+cn[1]*60+(+cn[2]||0):en?Math.round(+en[1]*60)+(+en[2]||0):minutes?+minutes[1]:0;
  return length>0&&length<=480?length:0;
}
function durationMinutesForPackage({config,customerTexts=[],treatment=""}={}){
  const source=(Array.isArray(customerTexts)?customerTexts:[]).map(s=>String(s||"").toLowerCase());
  // The newest explicit package choice wins; old A enquiries must not
  // override a new B choice merely because both appear in bounded history.
  for(const turn of source){
    const matching=[];
    for(const promotion of config?.promotions||[]){
      if(treatment&&promotion.linkedService&&promotion.linkedService!==treatment)continue;
      for(const pkg of promotion.packages||[]){
        const names=[pkg.name,pkg.title,...(Array.isArray(pkg.aliases)?pkg.aliases:[])]
          .map(x=>String(x||"").trim().toLowerCase()).filter(Boolean);
        if(!names.some(name=>turn.includes(name)))continue;
        const duration=Number(pkg.durationMinutes)||durationFromText(
          [pkg.duration,pkg.title,pkg.caption,...Object.values(pkg.mediaTranslations||{}).map(x=>x?.caption)].join(" "));
        if(duration>0&&duration<=480)matching.push(duration);
      }
    }
    if(matching.length)return Math.max(...matching);
  }
  const service=(config?.services||[]).find(item=>
    String(item?.name||"").toLowerCase()===String(treatment||"").toLowerCase());
  if(!service)return 0;
  return Number(service.durationMinutes)||durationFromText(
    [service.duration,service.durationText,service.sessionDuration,service.description].join(" "));
}

function evaluateAppointmentHours({hours,customerText="",recentCustomerTexts=[],
  recentCustomerMessages=[],recentStaffMessages=[],appointmentPreference="",receivedAt=new Date(),now=new Date(),
  durationMinutes=0,trustPreferenceWithoutCustomer=false,previousVerifiedSchedulingPrompt=null,includeAlternatives=true}={}){
  if(!hours?.weekly)return {status:"unconfigured"};
  const anchor=localParts(receivedAt),today=localParts(now);
  if(!anchor||!today)return {status:"unknown"};
  // An isolated four-digit number needs independent recent date evidence;
  // the existing date selection and booking-ready guards still apply.
  const resolvedRange=resolvedNoonRange({customerText,previousVerifiedSchedulingPrompt,recentCustomerMessages,recentCustomerTexts,receivedAt,now});
  const originalCustomerText=customerText;
  if(resolvedRange)customerText=resolvedRange;
  const compact=compactAppointmentClock(customerText);
  const compactShape=compactAppointmentClock(customerText,{allowInvalid:true});
  const current=parseCalendar(customerText,anchor.date);
  const trustedPrompt=isVerifiedSchedulingPrompt(previousVerifiedSchedulingPrompt);
  const selfDatedCompact=Boolean(current?.date && !current.invalid && !current.ambiguous);
  // Model flags and stale dates cannot independently authorize bare digits.
  if(compactShape && !selfDatedCompact && !trustedPrompt)
    return {status:"not_appointment",hasTime:false};
  if(compactShape && !compact)return {status:"invalid_time",date:current?.date||null,hasTime:true};
  const currentClock=parseClockPreference(compact||customerText);
  const hasTime=currentClock.times.length>0||DAYPART.test(customerText);
  if(rejectsPreference(customerText)&&!(currentClock.rejected&&currentClock.times.length))return {status:"not_appointment"};
  if(current?.invalid)return {status:"invalid_date",hasTime};
  if(current?.ambiguous)return {status:"ambiguous",dates:current.dates,hasTime};
  let selected=current?.date||null;
  let selectedIndex=-1;
  const history=appointmentHistory({recentCustomerMessages,recentCustomerTexts,receivedAt,now,maxAgeMs:MAX_CONTEXT_MS});
  const boundary=history.findIndex(item=>rejectsPreference(item.content));
  const activeHistory=boundary<0?history:history.slice(0,boundary);
  const dayOnly=partialCalendarDay(customerText);
  const modelDate=parseCalendar(appointmentPreference,anchor.date)?.date;
  const continuation=isBareTimePreference(compact||customerText)||(trustedPrompt&&isBareAppointmentRange(customerText))||dayOnly!==null;
  // Authenticated staff text corroborates the thread, not customer consent.
  const staffHistory=appointmentHistory({recentCustomerMessages:recentStaffMessages,
    recentCustomerTexts:[],receivedAt,now,maxAgeMs:MAX_CONTEXT_MS});
  const staffExchange=staffHistory.find(item=>{
    const parsed=parseCalendar(item.content,item.local.date);
    return parsed&&(asksSchedulingQuestion(item.content)||
      (parseClockPreference(item.content).hasClock&&
        /(?:可以吗|可以嗎|方便|[?？]|\b(?:can|would|could|boleh)\b)/iu.test(item.content)));
  });
  const staffDate=staffExchange?parseCalendar(staffExchange.content,staffExchange.local.date)?.date:null;
  // Staff may discuss this week and next week in the same unfinished
  // exchange. A bare daypart cannot resolve conflicting offered weeks.
  // Use the customer's own named weekday only to clarify, never to book.
  if(!selected && trustedPrompt && isBareTimePreference(customerText) && DAYPART.test(customerText)){
    const weekChoices=new Set();
    for(const item of staffHistory.filter(item=>new Date(now).getTime()-item.timestamp<=72*3600000)){
      if(!/(?:方便|可以|满了|滿了|空档|空檔|预约|預約|\b(?:available|full|suit|book|slot|convenient)\b)/iu.test(item.content))continue;
      if(/(?:这星期|這星期|本星期|这周|這週|\bthis week\b)/iu.test(item.content))weekChoices.add("this");
      if(/(?:下星期|下个星期|下個星期|下周|下週|\bnext week\b)/iu.test(item.content))weekChoices.add("next");
    }
    if(weekChoices.size===2){
      const earlier=activeHistory.find(item=>customerDateEvidence(item.content,item.local.date)&&
        /(?:星期|礼拜|禮拜|周|週|\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|isnin|selasa|rabu|khamis|jumaat|sabtu|ahad)\b)/iu.test(item.content)&&parseCalendar(item.content,item.local.date)?.date);
      const date=earlier&&parseCalendar(earlier.content,earlier.local.date)?.date;
      if(date&&date>=today.date&&date<=plusDays(today.date,6))
        return {status:"ambiguous",dates:[date,plusDays(date,7)],hasTime:true,daypart:daypartInText(customerText),staffWeekConflict:true};
    }
  }
  if(!selected){
    for(let i=0;i<activeHistory.length;i++){
      const {content,local}=activeHistory[i];
      const found=parseCalendar(content,local.date);
      if(found?.invalid&&!/promotion|promo|优惠|促销/iu.test(content))return {status:"invalid_date",hasTime};
      if(!customerDateEvidence(content,local.date))continue;
      if(found?.ambiguous)return {status:"ambiguous",dates:found.dates,hasTime};
      if(found?.date&&found.date>=today.date){
        const older=new Date(now).getTime()-activeHistory[i].timestamp>SHORT_CONTEXT_MS;
        // Preserve explicit future dates across days only when the current
        // scheduling reply and model or authenticated staff corroborate them.
        if(older&&(!continuation||!explicitCalendarText(content)||
          (modelDate!==found.date&&staffDate!==found.date)))break;
        const conflictingPartial=activeHistory.slice(0,i).some(item=>{
          const day=partialCalendarDay(item.content);
          return day!==null&&day!==+found.date.slice(8);
        });
        if((dayOnly!==null&&+found.date.slice(8)!==dayOnly)||conflictingPartial)
          return {status:"unknown",hasTime};
        selected=found.date;selectedIndex=i;break;
      }
      if(found?.date&&found.date<today.date)return {status:"unknown",hasTime};
    }
  }
  if(!selected&&trustPreferenceWithoutCustomer&&dayOnly===null){
    const found=parseCalendar(appointmentPreference,anchor.date);
    if(found?.invalid)return {status:"invalid_date",hasTime};
    if(found?.ambiguous)return {status:"ambiguous",dates:found.dates,hasTime};
    selected=found?.date||null;
  }
  if(!selected)return {status:"unknown",hasTime};
  const day=weekday(selected),opening=intervals(hours,day);
  const info={date:selected,weekday:day};
  if(opening===null)return {status:"unconfigured",...info};
  if(selected<today.date)return {status:"past",...info};
  if(!opening.length)return {status:"closed",...info};
  // Never cross a superseding date or cancellation to recover an old time.
  const matchingHistory=[];
  for(let i=0;i<activeHistory.length;i++){
    const item=activeHistory[i];
    const referenced=parseCalendar(item.content,item.local.date);
    const partial=partialCalendarDay(item.content);
    if(referenced?.invalid||referenced?.ambiguous||(referenced?.date&&referenced.date!==selected)||
      (partial!==null&&partial!==+selected.slice(8)))break;
    if(referenced?.date===selected&&customerDateEvidence(item.content,item.local.date)){
      if(compactAppointmentClock(item.content,{allowInvalid:true})&&!compactAppointmentClock(item.content))break;
      matchingHistory.push({...item,content:compactAppointmentClock(item.content)||item.content});continue;
    }
    const compactHistory=compactAppointmentClock(item.content);
    // An invalid explicit time is a boundary, not permission to reuse
    // a previous preference. Bare digits require a trusted prompt.
    if(compactAppointmentClock(item.content,{allowInvalid:true}) && item.verifiedSchedulingPrompt && !compactHistory)break;
    const normalizedHistory=compactHistory && item.verifiedSchedulingPrompt ? compactHistory : item.content;
    if(!referenced&&isBareTimePreference(normalizedHistory)&&new Date(now).getTime()-item.timestamp<=SHORT_CONTEXT_MS){
      if(selectedIndex>=0&&i<selectedIndex){matchingHistory.push({...item,content:normalizedHistory});continue;}
      if(selectedIndex<0&&i===0&&isBareCalendarPreference(customerText,anchor.date)&&
        new Date(receivedAt).getTime()-item.timestamp<=5*60000&&
        !activeHistory.slice(1).some(x=>parseCalendar(x.content,x.local.date)))matchingHistory.push({...item,content:normalizedHistory});
    }
  }
  let timeText=resolvedRange||compact||originalCustomerText;
  // An answer choosing one of the dates in our immediately preceding
  // clarification retains the customer's preceding daypart. The prompt
  // must contain both dates and that same daypart; no old date/time guessing.
  const priorChoice=activeHistory[0];
  const offeredDates=trustedPrompt?parseCalendar(previousVerifiedSchedulingPrompt,anchor.date):null;
  if(current?.date===selected && isBareCalendarPreference(originalCustomerText,anchor.date) &&
      !DAYPART.test(originalCustomerText) && !currentClock.hasClock &&
      offeredDates?.ambiguous && offeredDates.dates?.length===2 &&
      offeredDates.dates.includes(selected) && priorChoice &&
      new Date(now).getTime()-priorChoice.timestamp<=SHORT_CONTEXT_MS &&
      isBareTimePreference(priorChoice.content) && daypartInText(priorChoice.content) &&
      daypartInText(priorChoice.content)===daypartInText(previousVerifiedSchedulingPrompt)){
    timeText=priorChoice.content;
  }
  const invalidClock=text=>{const clock=parseClockPreference(text);return clock.invalid||(clock.hasClock&&!clock.times.length);};
  if(invalidClock(timeText))return trustedPrompt&&isBareAppointmentRange(timeText)?{status:"invalid_time",...info,hasTime:true,ambiguousNoonStart:ambiguousNoonRange(timeText)}:{status:"valid_day",...info};
  if(!timesInText(timeText).length&&!DAYPART.test(timeText)){
    for(const {content} of matchingHistory){
      if(parseClockPreference(content).hasClock||DAYPART.test(content)){timeText=content;break;}
    }
  }
  if(!timesInText(timeText).length&&!DAYPART.test(timeText)&&trustPreferenceWithoutCustomer)
    timeText=appointmentPreference;
  if(invalidClock(timeText))return {status:"valid_day",...info};
  const clock=parseClockPreference(timeText);
  const times=clock.times;
  const length=Math.max(0,Math.min(480,Number(durationMinutes)||0));
  const fits=t=>opening.some(([open,close])=>t>=open&&t<close&&t+length<=close);
  const future=t=>selected!==today.date||t>today.minute;
  if(!times.length){
    const part=daypartInText(timeText);
    if(!part)return {status:"valid_day",...info};
    const [from,to]=DAYPART_RANGES[part];
    const canFit=opening.some(([open,close])=>Math.max(open,from)<Math.min(close,to)&&
      Math.max(open,from)+length<=Math.min(close,to));
    const canFitFuture=opening.some(([open,close])=>{
      const start=Math.max(open,from,selected===today.date?today.minute+1:0);
      return start<Math.min(close,to)&&start+length<=Math.min(close,to);
    });
    return {status:canFitFuture?"valid_preference":canFit?"past":"outside_hours",...info,daypart:part};
  }
  if(clock.range){
    const [from,to]=clock.range;
    // The range is a window of acceptable start times, not an exact slot.
    // Intersect it with opening hours and latest feasible start.
    const windows=opening.map(([open,close])=>[
      Math.max(from,open,selected===today.date?today.minute+1:0),
      Math.min(to,close-Math.max(1,length))
    ]).filter(([start,end])=>start<=end);
    if(windows.length)return {status:"valid_preference",...info,range:clock.range,validWindows:windows,...(resolvedRange?{resolvedNoonRange:true}:{})};
    const overlaps=opening.some(([open,close])=>Math.max(from,open)<=Math.min(to,close-Math.max(1,length)));
    return {status:overlaps?"past":"outside_hours",...info,range:clock.range};
  }
  const validTimes=times.filter(t=>fits(t)&&future(t));
  const result={status:validTimes.length?"valid_preference":times.some(fits)?"past":"outside_hours",...info,
    times:validTimes,requestedTimes:times};
  // Keep the immediately previous independently verified exact preference
  // only when the customer explicitly adds an alternative. A changed or
  // cancelled date, an expired slot, and a model proposal are not alternatives.
  if(includeAlternatives && result.status==="valid_preference" && current?.date &&
     /^(?:或者|或|還是|还是|or\b|atau\b)/iu.test(preferenceText(customerText)) &&
     activeHistory.length && new Date(receivedAt).getTime()-activeHistory[0].timestamp<=SHORT_CONTEXT_MS){
    const prior=activeHistory[0];
    const earlier=evaluateAppointmentHours({hours,customerText:prior.content,
      recentCustomerMessages:activeHistory.slice(1).map(x=>({content:x.content,createdAt:x.timestamp,verifiedSchedulingPrompt:x.verifiedSchedulingPrompt})),
      previousVerifiedSchedulingPrompt:prior.verifiedSchedulingPrompt?"What time is convenient for your appointment?":null,
      receivedAt:prior.timestamp,now,durationMinutes,includeAlternatives:false});
    if(earlier.status==="valid_preference" && earlier.date!==result.date && earlier.times?.length && !earlier.range)
      result.alternativePreferences=[{date:earlier.date,times:earlier.times}];
  }
  return result;
}
const DAYPART_RANGES={morning:[360,720],noon:[660,840],afternoon:[720,1080],evening:[1080,1440],overnight:[0,360]};
function daypartInText(text){
  const value=String(text||"");
  if(/凌晨/u.test(value))return "overnight";
  if(/(?:傍晚|晚上|\bevening\b|\bmalam\b)/iu.test(value))return "evening";
  if(/(?:下午|\bafternoon\b|\bpetang\b)/iu.test(value))return "afternoon";
  if(/(?:中午|\btengah hari\b)/iu.test(value))return "noon";
  if(/(?:上午|早上|\bmorning\b|\bpagi\b)/iu.test(value))return "morning";
  return null;
}
function asksSchedulingQuestion(text){
  return /(?:\b(?:which|what|preferred)\s+(?:day|date|time)|\b(?:when|what time)\s+(?:would|can|are|do|you)|\b(?:date|day|time)\b.{0,35}\b(?:prefer|suit|convenient|work for you)|weekday or weekend|哪一天|哪天|几时|幾時|几点|幾點|什么时候|甚麼時候|星期几|星期幾|hari mana|tarikh mana|pukul berapa|bila.*sesuai)/iu.test(text);
}
function claimsConfirmedAppointment(text){
  // Positive assertions only; an offer to check/confirm or an explicit
  // disclaimer is not a confirmation. Verified staff bookings bypass this guard.
  const clauses=String(text||"").split(/[。！？!?;\n]|\.(?=\s+[A-Z])/u);
  return clauses.some(clause=>{
    const value=clause.trim();
    if(/(?:\bnot (?:yet )?(?:confirmed|booked|reserved)|\b(?:once|after|when|before|until)\b.{0,25}\bconfirm|尚未|还没|還沒|确认后|確認後|belum disahkan|selepas disahkan)/iu.test(value)&&
      !/(?:\b(?:is|has been|you're|you are)\s+(?:already\s+)?confirmed|已经确认|已經確認)/iu.test(value))return false;
    return /(?:\b(?:appointment|booking|reservation|slot|visit)\b.{0,30}\b(?:is|has been|now|successfully|already)\s*(?:been\s+)?(?:confirmed|booked|reserved|secured|set)|\b(?:appointment|booking|reservation|slot)\s+(?:confirmed|booked|reserved|secured)\b|\b(?:confirmed|booked|reserved)\s+(?:your|the)\s+(?:appointment|booking|slot)\b|(?:预约成功|預約成功|预约确认成功|預約確認成功)|\b(?:you(?:'re| are) (?:all set|booked|confirmed)|(?:i|we)(?:'ve| have) (?:booked|reserved|confirmed)|see you (?:on|at|then))\b|(?:预约|預約|订位|訂位|时段|時段).{0,12}(?:已(?:经|經)?确认|已(?:经|經)?確認|确认成功|確認成功|预约成功|預約成功|安排好了)|(?:已(?:经|經)?帮您|已(?:经|經)?幫您).{0,10}(?:预约|預約|留位)|\b(?:janji temu|temujanji|tempahan|slot)\b.{0,25}\b(?:telah|sudah)\s+(?:disahkan|ditempah|ditetapkan))/iu.test(value);
  });
}
function canRecoverBookingReady({customerText,previousAssistantText,issue}={}){
  if(issue?.status!=="valid_preference"||rejectsPreference(customerText))return false;
  const prompt=String(previousAssistantText||"");
  const promptDate=parseCalendar(prompt,issue.date)?.date;
  const datedOffer=promptDate===issue.date&&parseClockPreference(prompt).times.length>0&&
    /(?:可以吗|可以嗎|方便|[?？]|\b(?:can|would|could|boleh)\b)/iu.test(prompt);
  if(issue.resolvedNoonRange===true&&issue.range&&noonClarificationStart(prompt))return true;
  if(issue.range&&isBareAppointmentRange(customerText)&&isVerifiedSchedulingPrompt(prompt))return true;
  return (asksSchedulingQuestion(prompt)||datedOffer)&&
    (isBareCalendarPreference(customerText,issue.date)||isBareTimePreference(compactAppointmentClock(customerText)||customerText)||
      partialCalendarDay(customerText)===+issue.date.slice(8));
}
function verifiedAppointmentPreference(issue){
  if(issue?.status!=="valid_preference"||!issue.date)return null;
  const clock=t=>String(Math.floor(t/60)).padStart(2,"0")+":"+String(t%60).padStart(2,"0");
  const time=issue.range?issue.range.map(clock).join("–"):issue.times?.length?issue.times.map(clock).join(" or "):issue.daypart;
  if(!time)return null;
  const alternatives=(issue.alternativePreferences||[]).filter(p=>p.date&&p.times?.length)
    .map(p=>p.date+" "+p.times.map(clock).join(" or "));
  return [...alternatives,issue.date+" "+time].join(" or ");
}

// Staff context is customer-authored and kept apart from canonical scheduling
// data. Do not repeat old dates, clocks, booking claims or model assertions.
function appointmentCustomerContext({customerText="",recentCustomerMessages=[],receivedAt=new Date(),now=new Date()}={}){
  const anchor=localParts(receivedAt);
  if(!anchor)return [];
  const history=appointmentHistory({recentCustomerMessages,recentCustomerTexts:[],receivedAt,now});
  const result=[];
  for(const {content,local} of [{content:customerText,local:anchor},...history]){
    if(rejectsPreference(content))break;
    const value=String(content||"").trim().replace(/\s+/gu," ");
    if(value.length<6||parseCalendar(value,local.date)||parseClockPreference(value).hasClock||
      DAYPART.test(value)||claimsConfirmedAppointment(value)||SCHEDULE_TURN.test(value)||
      /^(?:yes|okay|thank you|thanks|alright|可以的|好的|谢谢|baik|terima kasih)[.!。\s]*$/iu.test(value))continue;
    const excerpt=value.slice(0,180);
    if(!result.includes(excerpt))result.push(excerpt);
    if(result.length>=3)break;
  }
  return result.reverse();
}
function issueReply(issue,{hours,language="zh"}={}){
  let alternative=null;
  for(let i=1;i<=7;i++){
    const day=weekday(plusDays(issue.date,i));
    if(intervals(hours,day)?.length){alternative=day;break;}
  }
  const lang=String(language).toLowerCase().slice(0,2);
  if(lang==="en"){
    const reason=issue.status==="closed"?"we're closed on "+DAYS[issue.weekday]:
      issue.status==="past"?"that time has already passed":"that time is outside our opening hours";
    return "Sorry, "+reason+" 😊 "+(alternative!==null?"Would "+DAYS[alternative]+" suit you instead? ":"Could you suggest another day? ")+
      "Our team will check the slot before confirming.";
  }
  if(lang==="ms"){
    const reason=issue.status==="closed"?"pusat kami tutup hari "+MS_DAYS[issue.weekday]:
      issue.status==="past"?"masa itu sudah berlalu":"masa itu di luar waktu operasi kami";
    return "Maaf ya, "+reason+" 💚 "+(alternative!==null?"Hari "+MS_DAYS[alternative]+" sesuai tak? ":"Ada hari lain yang sesuai? ")+
      "Kami akan semak kekosongan sebelum mengesahkan temu janji 😊";
  }
  const reason=issue.status==="closed"?ZH_DAYS[issue.weekday]+"是休息日":
    issue.status==="past"?"这个时间已经过了":"这个时间不在营业时段内";
  return "不好意思哦～"+reason+"💚 "+(alternative!==null?ZH_DAYS[alternative]+"方便吗？":"其他日期方便吗？")+
    "我可以先帮您向诊所确认空档，预约要确认后才算哦☺️";
}

function guardAppointmentReply({hours,reply,customerText="",recentCustomerTexts=[],
  recentCustomerMessages=[],recentStaffMessages=[],appointmentPreference="",receivedAt,now=new Date(),
  language="zh",durationMinutes=0,requireValidPreference=false}={}){
  const original=String(reply||"");
  if(!hours?.weekly)return {reply:original,blocked:false,issue:{status:"unconfigured"}};
  const bookingContext=/(?:预约|預約|约时间|約時間|安排|空档|空檔|有空|方便|可以(?:吗|嗎)|几点|幾點|几时|幾時|营业|營業|休息|开门|開門|关门|關門|\b(?:appointment|book|booking|visit|slot|available|availability|open|closed|temujanji|janji temu|pukul|boleh datang|boleh book)\b)/iu;
  const shortDay=/^(?:今天|明天|后天|後天|(?:下(?:个|個)?)?(?:星期|周|週|礼拜)[一二三四五六日天]|\b(?:today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b)[？?.!！。\s]*$/iu;
  const promotional=/(?:优惠|促销|价格|价钱|折扣|活动|promotion|discount|promo|price|offer|diskaun)/iu.test(customerText);
  const explicitBooking=/(?:预约|預約|约时间|約時間|安排|空档|空檔|有空|\b(?:appointment|booking|book|visit|slot|temujanji|janji temu)\b)/iu.test(customerText);
  const promotionalOnly=promotional&&!explicitBooking;
  const inboundAppointment=!promotionalOnly&&(!rejectsPreference(customerText)||parseClockPreference(customerText).times.length>0)&&(
    bookingContext.test(customerText)||timesInText(customerText).length>0||
    (String(customerText).trim().length<=25&&shortDay.test(customerText))||
    isBareCalendarPreference(customerText,localParts(receivedAt||now)?.date)||
    isBareTimePreference(customerText)||partialCalendarDay(customerText)!==null||Boolean(parseCalendar(customerText,localParts(receivedAt||now)?.date)?.invalid));
  // A spurious model booking_ready on a pricing/promotion enquiry must not
  // replace a valid price reply with an unrelated closed-day apology.
  if(rejectsPreference(customerText)&&!(parseClockPreference(customerText).rejected&&parseClockPreference(customerText).times.length)&&!claimsConfirmedAppointment(original))return {reply:original,blocked:requireValidPreference,issue:{status:"not_appointment"}};
  if(promotionalOnly&&requireValidPreference&&!claimsConfirmedAppointment(original))
    return {reply:original,blocked:true,issue:{status:"not_appointment"}};
  const issue=inboundAppointment||requireValidPreference
    ? evaluateAppointmentHours({
        hours,customerText,recentCustomerTexts,recentCustomerMessages,recentStaffMessages,
        appointmentPreference,receivedAt,now,durationMinutes,
      })
    : {status:"unknown"};
  // The response itself is a separate scheduling proposal: a customer can
  // ask "next week?" while the AI offers an invalid Monday unprompted.
  // Exclude descriptive opening-hours statements and genuine corrections.
  const replyScheduling=/(?:预约|預約|安排|有空|空档|空檔|方便|可以.*(?:来|來|过来|過來|预约|預約)|\b(?:appointment|book|booking|slot|available|visit|come|suit|work(?:s)? for you|temujanji|janji temu|boleh datang)\b)/iu;
  const closureWords=/(?:休息|不营业|不營業|没有营业|沒有營業|\bclosed\b|\btutup\b)/iu;
  const alreadyCorrects=closureWords.test(original)&&
    !/(?:今天|today|hari ini).{0,35}(?:确认|確認|check|semak|看空档|看空檔|安排)/iu.test(original);
  let outboundIssue=null;
  const outboundDates=new Set(),outboundTimes=new Set();
  const outboundRanges=[];
  let outboundDaypart=null;
  const anchor=localParts(now)?.date;
  // Keep commas and line breaks together, since date and time commonly span
  // these boundaries. A separate genuine closure statement is not an offer.
  const segments=original.split(/[。！？?!；;]|\.(?=\s+[A-Z])/u).map(x=>x.trim()).filter(Boolean)
    .flatMap(segment=>closureWords.test(segment)?segment.split(/[,，\n]|\b(?:but|however|yet|tetapi|namun)\b|但是|不过|不過|可是/u).map(x=>x.trim()):[segment]);
  const bad=["closed","past","outside_hours"];
  for(const segment of segments){
    if(closureWords.test(segment))continue;
    const parsed=parseCalendar(segment,anchor);
    const segmentClock=parseClockPreference(segment);
    const segmentTimes=segmentClock.times;
    const scheduling=replyScheduling.test(segment)||inboundAppointment||requireValidPreference;
    if(!replyScheduling.test(segment)&&/(?:promotion|promo|discount|price|offer|优惠|促销|价格|折扣|活动|diskaun)/iu.test(segment))continue;
    // A time alone in a scheduling proposal must be checked against the
    // selected date, not treated as a new, independently valid appointment.
    if(!scheduling&&!(parsed?.date&&segmentTimes.length))continue;
    if(!parsed&&!segmentTimes.length&&!replyScheduling.test(segment))continue;
    if(parsed?.invalid){outboundIssue={status:"invalid_date"};break;}
    if(segmentClock.invalid&&scheduling){outboundIssue={status:"invalid_time"};break;}
    const dates=parsed?.dates?.length?parsed.dates:
      (segmentTimes.length&&issue.date?[issue.date]:[]);
    const part=daypartInText(segment);
    for(const date of dates){
      outboundDates.add(date);
      const check=evaluateAppointmentHours({
        hours,customerText:date,receivedAt:now,now,durationMinutes,
      });
      if(bad.includes(check.status)){outboundIssue=check;break;}
      // Check ALL proposed start times, not merely one open option.
      if(segmentClock.range){
        const format=t=>{const h=Math.floor(t/60);return (h%12||12)+":"+String(t%60).padStart(2,"0")+(h>=12?" PM":" AM");};
        const checked=evaluateAppointmentHours({hours,customerText:date+" "+format(segmentClock.range[0])+" to "+format(segmentClock.range[1]),receivedAt:now,now,durationMinutes});
        if(bad.includes(checked.status)||checked.status!=="valid_preference"){outboundIssue=bad.includes(checked.status)?checked:{status:"invalid_time"};break;}
        outboundRanges.push(segmentClock.range);
      }
      for(const t of segmentClock.range?[]:segmentTimes){
        const h=Math.floor(t/60);
        const time=(h%12||12)+":"+String(t%60).padStart(2,"0")+(h>=12?" PM":" AM");
        const inspected=evaluateAppointmentHours({hours,customerText:date+" "+time,
          receivedAt:now,now,durationMinutes});
        if(bad.includes(inspected.status)){outboundIssue=inspected;break;}
      }
      if(outboundIssue)break;
      if(!segmentTimes.length&&part){
        const inspected=evaluateAppointmentHours({hours,customerText:date+" "+part,receivedAt:now,now,durationMinutes});
        if(bad.includes(inspected.status)){outboundIssue=inspected;break;}
      }
    }
    if(outboundIssue)break;
    for(const t of segmentClock.range?[]:segmentTimes)outboundTimes.add(t);
    if(part)outboundDaypart=part;
  }
  const lang=String(language||"zh").toLowerCase().slice(0,2);
  const acknowledgement=()=>{
    const date=issue.date;
    const pref=verifiedAppointmentPreference(issue);
    const clockValues=issue.range||issue.times;
    const clock=clockValues?.length?clockValues.map(t=>{
      const h=Math.floor(t/60);
      return (h%12||12)+":"+String(t%60).padStart(2,"0")+(h>=12?" PM":" AM");
    }).join(issue.range?" – ":" / "):null;
    const parts={morning:["morning","pagi","上午"],noon:["around noon","tengah hari","中午"],
      afternoon:["afternoon","petang","下午"],evening:["evening","malam","晚上"],overnight:["overnight","awal pagi","凌晨"]};
    const time=clock||parts[issue.daypart]?.[lang==="en"?0:lang==="ms"?1:2]||"";
    if(!pref)return original;
    if(lang==="en")return "Thank you 😊 I'll check your preferred date and time ("+date+", "+time+") with the clinic and get back to you once confirmed.";
    if(lang==="ms")return "Terima kasih 😊 Kami akan semak pilihan anda ("+date+", "+time+") dengan pusat dan maklumkan selepas disahkan.";
    return "好的亲爱的 😊 我帮您向诊所确认您选择的日期和时间（"+date+" "+time+"），确认后再回复您哦。";
  };
  const redundant=asksSchedulingQuestion(original);
  const falseConfirmation=claimsConfirmedAppointment(original);
  const mismatch=issue.status==="valid_preference"&&(
    [...outboundDates].some(d=>d!==issue.date)||
    (outboundTimes.size>0&&(!issue.times?.length||[...outboundTimes].some(t=>!issue.times.includes(t))))||
    outboundRanges.some(range=>!issue.range||range[0]!==issue.range[0]||range[1]!==issue.range[1])||
    (outboundDaypart&&issue.daypart&&outboundDaypart!==issue.daypart));
  // If the customer preference is valid, do not replace it with an invalid or
  // invented model suggestion. Preserve Booking Ready and acknowledge the
  // verified preference instead. Do not override genuine closure explanations.
  if(issue.status==="valid_preference"&&(requireValidPreference||inboundAppointment)&&
    (redundant||falseConfirmation||(requireValidPreference&&(mismatch||outboundIssue))||(!outboundIssue&&mismatch))){
    return {reply:acknowledgement(),blocked:false,issue,repairedPreference:true,redundantClarification:redundant};
  }
  const invalid=["closed","past","outside_hours"];
  const conflict=invalid.includes(issue.status)?issue:
    outboundIssue&&invalid.includes(outboundIssue.status)?outboundIssue:null;
  if(conflict){
    return {reply:alreadyCorrects&&issue.status==="closed"&&!outboundIssue?original:
      issueReply(conflict,{hours,language}),blocked:true,issue:conflict};
  }
  if(falseConfirmation){
    const safe=lang==="en"?"Our team needs to check availability before confirming any appointment.":lang==="ms"?"Pihak pusat perlu semak kekosongan sebelum janji temu disahkan.":"预约需要由门店同事核实空档后才能确认哦。";
    return {reply:safe,blocked:true,issue:{status:"unverified_confirmation"}};
  }
  if(["invalid_date","invalid_time"].includes(outboundIssue?.status)&&!requireValidPreference){
    return {reply:lang==="en"?"Which date would suit you?":lang==="ms"?"Tarikh mana yang sesuai?":"请问哪一天方便呢？",blocked:true,issue:outboundIssue};
  }
  if((requireValidPreference||(inboundAppointment&&redundant))&&["unknown","ambiguous","invalid_date","unconfigured","valid_day"].includes(issue.status)){
    const lang=String(language||"zh").toLowerCase().slice(0,2);
    const needsOnlyTime=issue.status==="valid_day";
    const needsOnlyDate=["unknown","ambiguous","invalid_date"].includes(issue.status)&&issue.hasTime;
    const question=needsOnlyTime
      ? lang==="en"?"What time on that day would suit you? I can check with the clinic 😊"
        : lang==="ms"?"Pukul berapa pada hari itu yang sesuai? Kami boleh semak dengan pusat 😊"
        : "那一天大概几点方便呢？我帮您向诊所确认空档哦☺️"
      : needsOnlyDate
        ? lang==="en"?"Which date would suit you? I'll check with the clinic 😊"
          : lang==="ms"?"Tarikh mana yang sesuai? Kami boleh semak dengan pusat 😊"
          : "请问您哪一天方便呢？我帮您向诊所确认空档哦☺️"
        : lang==="en"?"Which date and time would you prefer? I'll have the clinic check availability 😊":
        lang==="ms"?"Tarikh dan masa mana yang sesuai? Kami boleh semak kekosongan dahulu 😊":
        "请问您想预约哪一天、几点呢？我帮您向诊所确认空档哦☺️";
    return {reply:question,blocked:true,issue};
  }
  return {reply:original,blocked:false,issue};
}

// AI decides whether this turn is scheduling. Do not parse ordinary medical,
// treatment-frequency, pricing or other conversational prose as calendar dates.
// Booking Ready still requires independent customer-evidence validation.
// The narrowly scoped confirmation-claim check remains a safety backstop.
// Only a trusted preceding scheduling question can recover missing model
// intent. Date evidence is independently validated by the existing guard.
function isVerifiedSchedulingPrompt(text){
  const value=String(text||"");
  if(noonClarificationStart(value))return true;
  const offeredClock= parseClockPreference(value).times.length>0&&
    /(?:方便(?:吗|嗎)|[?？]|\b(?:suit|convenient|work for you|boleh|sesuai)\b)/iu.test(value)&&
    /(?:预约|預約|诊所|診所|空档|空檔|时段|時段|星期|明天|appointment|slot|clinic|temujanji|pusat)/iu.test(value)&&
    !claimsConfirmedAppointment(value);
  const offeredDaypart=DAYPART.test(value)&&
    /(?:[?？]|方便(?:吗|嗎)|\b(?:suit|convenient|prefer|boleh|sesuai)\b)/iu.test(value)&&
    /(?:预约|預約|空档|空檔|诊所|診所|星期|明天|appointment|slot|clinic|temujanji|pusat)/iu.test(value)&&
    !claimsConfirmedAppointment(value);
  return (asksSchedulingQuestion(value)||offeredClock||offeredDaypart) &&
    !/(?:收费|收費|价格|價格|价钱|價錢|费用|費用|\b(?:price|cost|budget|fee|harga)\b)/iu.test(value) &&
    (/(?:预约|預約|空档|空檔|过来|過來|方便|当天|當天|星期|哪天|哪一天|appointment|slot|book|visit|convenient|sesuai|temujanji)/iu.test(value) ||
      /\bcheck (?:the )?availability with (?:our |the )?(?:team|clinic)\b/iu.test(value));
}
// Actual slot availability is not derived from opening hours. Check it
// once on the final reply; a dated, recent, exact staff statement is proof.
function unsupportedSlotLimitClaim(reply,customerText="",staffHistory=[],now=new Date()){
  const value=String(reply||"").normalize("NFKC");
  const claim=/(?:最早|最迟|最遲|最晚|剩下|只剩|空档|空檔|空位|有位|可(?:以)?(?:安排|预约|預約)|可以.{0,18}(?:过来|過來|来做|來做)|\b(?:earliest|latest|remaining|available|free slot|open slot|(?:we|the clinic) (?:still )?have|can (?:book|schedule|arrange|come)|ada slot|slot kosong|paling awal|paling lewat)\b)/iu;
  if(!claim.test(value))return false;
  const at=new Date(now).getTime(),date=localParts(now)?.date;
  const requested=parseCalendar(customerText,date)?.date;
  const normalize=v=>String(v||"").normalize("NFKC").replace(/\s+/gu,"").replace(/[。.!！?？]$/u,"");
  const staff=[...staffHistory].filter(t=>claim.test(t?.content||""))
    .sort((a,b)=>new Date(b.createdAt??b.pricingCreatedAtMs)-new Date(a.createdAt??a.pricingCreatedAtMs))[0];
  const staffAt=new Date(staff?.createdAt??staff?.pricingCreatedAtMs).getTime();
  const staffText=String(staff?.content||"").replace(/^\[Verified STAFF message\]\s*/u,"");
  const quoted=value.replace(/^(?:(?:门店|門店|同事|中医师|中醫師|团队|團隊)(?:说|說|告知|回复|回覆)[：:，, ]*|(?:our |the )?(?:staff|team|clinic team) (?:said|mentioned|told us)[,: ]*|(?:pihak pusat|staf) (?:memaklumkan|berkata)[,: ]*)/iu,"");
  if(requested&&requested>=date&&Number.isFinite(staffAt)&&at-staffAt>=0&&at-staffAt<=12*3600000&&
    parseCalendar(staffText,localParts(staffAt)?.date)?.date===requested&&!/[?？]/u.test(staffText)&&
    quoted!==value&&normalize(quoted)===normalize(staffText))return false;
  // Use the existing clock parser. A question or a pending check is not
  // an assertion; split separate clauses so "available; I'll check" fails.
  return (value.match(/[^\n。！？!?;；，,]+[?？]?/gu)||[]).flatMap(part=>part.split(/然后|然後|而且|但是|\b(?:and then|and(?=\s+(?:\d|we have|there is))|but|however)\b/iu)).some(part=>{
    const t=part.trim();
    if(!claim.test(t)||!parseClockPreference(t).hasClock)return false;
    // Genuine questions do not establish availability. Retain terminal punctuation.
    if(/[?？]$/u.test(t)&&/^(?:is|are|would|could|can|do|does|请问|請問|是不是|是否|有没有|有沒有|bolehkah|adakah)\b|^(?:请问|請問|是不是|是否|有没有|有沒有)/iu.test(t))return false;
    if(/(?:营业时间|營業時間|开门|開門|关门|關門|\b(?:opening hours|business hours|opens?|closes?|waktu operasi)\b)/iu.test(t)&&
       !/(?:预约|預約|空档|空檔|空位|\b(?:appointment|slot|start)\b)/iu.test(t))return false;
    return !/^(?:(?:我|我们|我們)(?:会|會|先|帮你|幫你|帮您|幫您|可以|替您|替你)*(?:(?:向|跟|请|請)(?:门店|門店|诊所|診所|团队|團隊|同事|中医师|中醫師))?(?:确认|確認|核实|核實|查询|查詢|看看|查一下)(?:一下)?(?:是否|是不是|能否|有没有|有沒有|最早|最迟|最遲|最晚|剩下|还有|還有|(?=\s*(?:\d|[一二三四五六七八九十两兩]|上午|下午|早上|晚上)))|(?:i|we)(?:['’]ll| will| can) (?:first )?(?:check|confirm|ask|verify)\b|(?:saya|kami) (?:akan|boleh) (?:semak|sahkan|tanya)\b)/iu.test(t);
  });
}
// A reminder of an existing appointment is not an offer of a new slot.
// The caller supplies authenticated staff text and its original timestamp.
function staffReminderSlot(text,staffAt,now){
  const source=String(text||"").replace(/^\[Verified STAFF message\]\s*/u,"").normalize("NFKC").trim();
  if(!/[?？]$/u.test(source)||
     /(?:\b(?:cancel\w*|reschedul\w*|not|unavailable|available|availability|tentative|pending|maybe|if|alternative|or|offer\w*|propos\w*|book you|new slot|new appointment|can arrange|can book|can (?:we|i) (?:arrange|book)|(?:can|could) you make|would you like|would (?:that|this) work|change|instead)\b|取消|改期|改时间|改時間|待确认|待確認|可能|或者|还是|還是|空档|空檔|空位|有位|可以安排|可以预约|可以預約|batal|tukar|mungkin|atau|kekosongan|slot kosong)/iu.test(source))return null;
  const en=/\breminder\b/iu.test(source)&&/\bappointment\b/iu.test(source)&&/\bconfirm(?:\s+(?:your\s+)?attendance)?\s*[?？]$/iu.test(source);
  const zh=/(?:提醒|温馨提示|溫馨提示)/u.test(source)&&/(?:预约|預約)/u.test(source)&&/(?:确认|確認)(?:一下|出席|到诊|到診)?\s*[?？]$/u.test(source);
  const ms=/\bperingatan\b/iu.test(source)&&/\b(?:temujanji|janji temu)\b/iu.test(source)&&/\b(?:sahkan|pengesahan|confirm)(?:\s+kehadiran)?\s*[?？]$/iu.test(source);
  if(!en&&!zh&&!ms)return null;
  const normalized=normalizeExplicitStaffClock(source.replace(/\b(?:tmr|tmrw|tomoro)\b/giu,"tomorrow"));
  if(staffAt==null||!Number.isFinite(new Date(now).getTime()))return null;
  const anchor=localParts(staffAt);
  if(!anchor)return null;
  const date=parseCalendar(normalized,anchor.date);
  const clock=parseClockPreference(normalized.replace(/\b20\d{2}[/-]\d{1,2}[/-]\d{1,2}\b|\b\d{1,2}[/-]\d{1,2}(?:[/-]20\d{2})?\b/gu," "));
  if(!date?.date||date.invalid||date.ambiguous||clock.invalid||clock.rejected||clock.range||clock.times.length!==1)return null;
  const minute=clock.times[0],slot=Date.parse(date.date+"T00:00:00+08:00")+minute*60000;
  if(!Number.isFinite(slot)||slot<=new Date(now).getTime())return null;
  return {date:date.date,minute,slot,language:en?"en":zh?"zh":"ms"};
}
function resolveStaffReminderAcceptance({history,inboundId,customerText,receivedAt,now=receivedAt}={}){
  const rows=Array.isArray(history)?history:[];
  const current=rows.at(-1),staff=rows.at(-2);
  if(current?.role!=="user"||current.contextMessageId!==Number(inboundId)||
     staff?.role!=="assistant"||staff.pricingVerifiedStaffText!==true||
     !Number.isSafeInteger(staff.contextMessageId)||!Number.isFinite(staff.pricingCreatedAtMs))return null;
  const at=new Date(receivedAt).getTime(),checkedAt=new Date(now).getTime();
  if(!Number.isFinite(at)||!Number.isFinite(checkedAt)||staff.pricingCreatedAtMs>at||
     at-staff.pricingCreatedAtMs>24*3600000)return null;
  const value=String(customerText||"").normalize("NFKC").trim().replace(/[.!！。～~😊🙏👍\s]+$/gu,"").trim();
  // Acceptance language is independent of the reminder's language.
  const language=/^(?:yes(?:\s*,?\s*confirm(?:ed)?)?|confirmed?|sure|alright)(?:\s+dear)?$/iu.test(value)?"en":
    /^(?:确认|確認|确定|確定|好的?|可以(?:的)?|没问题|沒問題|是的|好呀)$/u.test(value)?"zh":
    /^(?:ya|baik|boleh|sah|disahkan|ya\s+sahkan|setuju)$/iu.test(value)?"ms":null;
  if(!language&&!/^(?:ok(?:ay)?|can|fine|嗯)$/iu.test(value))return null;
  const reminder=staffReminderSlot(staff.content,staff.pricingCreatedAtMs,Math.max(at,checkedAt));
  return reminder?{...reminder,language:language||reminder.language}:null;
}
function validStaffReminderReply(original,evidence,receivedAt){
  const value=String(original||"").normalize("NFKC").trim();
  const anchor=localParts(receivedAt)?.date;
  const date=parseCalendar(value,anchor);
  const clock=parseClockPreference(normalizeExplicitStaffClock(value.replace(/\b20\d{2}[/-]\d{1,2}[/-]\d{1,2}\b|\b\d{1,2}[/-]\d{1,2}(?:[/-]20\d{2})?\b/gu," ")));
  // Preserve conversational wording. Only reject conflicting objective facts,
  // a fresh booking claim, or an attempt to reopen availability.
  const bareClock=!clock.hasClock&&/\b(?:at|pukul|jam)\s+\d{1,2}\b/iu.test(value);
  const daypart=/(?:\b(?:see you|come|visit|appointment)\b|见面|見面|到店|过来|過來|预约|預約|jumpa|datang|temujanji)/iu.test(value)?daypartInText(value):null;
  const range=daypart&&DAYPART_RANGES[daypart];
  const conflicting=date&&(date.invalid||date.ambiguous||date.date!==evidence.date)||
    clock.invalid||clock.rejected||clock.range||clock.times.some(t=>t!==evidence.minute)||
    clock.hasClock&&!clock.times.length||bareClock||
    range&&(evidence.minute<range[0]||evidence.minute>=range[1]);
  const attendanceOnly=value.replace(/\bsee you (?:on|at|then)\b/giu,"see you");
  const reopens=/(?:\b(?:availability|available|free slot|open slot|(?:check|confirm|verify) with (?:the |our )?(?:clinic|team)|(?:check|confirm|verify) (?:your |the )?(?:appointment|slot|time)|(?:clinic|team) (?:will |would )?(?:need to |must )?(?:check|confirm|verify)|(?:book|reserve|schedule) (?:you|your|a|the)|reschedul\w*)\b|空档|空檔|空位|重新预约|重新預約|改期|核实|核實|向(?:门店|門店|诊所|診所)确认|kekosongan|semak|tukar)/iu.test(value);
  return Boolean(value&&!conflicting&&!reopens&&!claimsConfirmedAppointment(attendanceOnly)&&!asksSchedulingQuestion(value));
}
function acknowledgeStaffReminder(original,language,evidence,receivedAt){
  if(validStaffReminderReply(original,evidence,receivedAt))return original;
  return language==="en"?"Thanks for confirming 😊":language==="ms"?"Terima kasih atas pengesahan 😊":"好的，谢谢您的确认 😊";
}

// Correct only a parenthesized English weekday directly attached to the
// same explicit customer date. Never reinterpret a standalone weekday or
// silently resolve a conflict in a customer's own message.
function correctDateWeekdayLabel(reply,date,anchorDate){
  if(!date||!anchorDate)return reply;
  const namedDate=new RegExp("("+DAY_FIRST+"|"+MONTH_FIRST+")\\s*\\(("+
    DAYS.join("|")+")\\)","giu");
  return reply.replace(namedDate,(match)=>{
    const label=/\((\w+)\)$/u.exec(match);
    const dateText=match.slice(0,label.index).trim();
    const parsed=parseCalendar(dateText,anchorDate);
    if(parsed?.date!==date)return match;
    const expected=DAYS[weekday(date)];
    if(label[1].toLowerCase()===expected)return match;
    return match.slice(0,label.index)+"("+expected[0].toUpperCase()+expected.slice(1)+")";
  });
}


// Natural reply mode separates trusted customer evidence from text generation.
// No additional database reads; the authenticated, already loaded history is used.
function buildAppointmentTurnContext({history=[],inboundId,customerText,hours,receivedAt,now=receivedAt,staffReminderAcceptance,verifiedExistingBooking=false}={}){
  const rows=history.filter(item=>item?.contextMessageId!==Number(inboundId));
  const trusted=(item,at)=>{
    const when=item?.pricingCreatedAtMs;
    const content=String(item?.content||"").replace(/^\[Verified STAFF message\] /u,"");
    return item?.role==="assistant"&&(item.pricingDeliveredBotMessage===true||item.pricingVerifiedStaffText===true)&&
      !item.verifiedOutboundImageUrl&&Number.isFinite(when)&&Number.isFinite(at)&&when<=at&&at-when<=SHORT_CONTEXT_MS&&isVerifiedSchedulingPrompt(content)?content:null;
  };
  const previousVerifiedSchedulingPrompt=trusted(rows.at(-1),new Date(receivedAt).getTime());
  const recentCustomerMessages=rows.filter(x=>x?.role==="user").slice(-20).reverse().map(x=>({
    content:String(x.content||""),createdAt:x.pricingCreatedAtMs,
    verifiedSchedulingPrompt:Boolean(trusted(rows[rows.indexOf(x)-1],x.pricingCreatedAtMs))
  })).filter(x=>x.content&&Number.isFinite(x.createdAt));
  const recentStaffMessages=rows.filter(x=>x?.role==="assistant"&&x.pricingVerifiedStaffText===true).slice(-20).reverse().map(x=>({
    content:String(x.content||"").replace(/^\[Verified STAFF message\] /u,""),createdAt:x.pricingCreatedAtMs
  })).filter(x=>x.content&&Number.isFinite(x.createdAt));
  const options={hours,customerText,receivedAt,now,previousVerifiedSchedulingPrompt,recentCustomerMessages,recentStaffMessages};
  const anchor=localParts(receivedAt)?.date;
  const date=parseCalendar(customerText,anchor);
  const isScheduling=Boolean(!rejectsPreference(customerText)&&((date&&schedulingEvidence(customerText,anchor))||
    (previousVerifiedSchedulingPrompt&&(isBareTimePreference(customerText)||compactAppointmentClock(customerText,{allowInvalid:true})||isBareAppointmentRange(customerText)||partialCalendarDay(customerText)!==null||schedulingEvidence(customerText,anchor)))));
  const issue=isScheduling&&!staffReminderAcceptance&&!verifiedExistingBooking?evaluateAppointmentHours(options):null;
  return {options,issue,staffReminderAcceptance,verifiedExistingBooking};
}
function appointmentTurnFacts(context){
  if(!context)return null;
  const {issue,staffReminderAcceptance}=context;
  const clock=t=>String(Math.floor(t/60)).padStart(2,"0")+":"+String(t%60).padStart(2,"0");
  if(staffReminderAcceptance)return {kind:"staff_reminder",date:staffReminderAcceptance.date,weekday:DAYS[weekday(staffReminderAcceptance.date)],time:clock(staffReminderAcceptance.minute)};
  if(!issue)return null;
  return {kind:"customer_preference",status:issue.status,date:issue.date||null,
    weekday:issue.date?DAYS[weekday(issue.date)]:null,times:(issue.times||issue.requestedTimes||[]).map(clock),
    range:issue.range?.map(clock)||null,daypart:issue.daypart||null,dates:issue.dates||null};
}
// Return a reason, never substitute a customer-facing sentence.
function naturalAppointmentReplyConflict(reply,context,{appointmentProposal,appointmentScheduling}={}){
  const value=String(reply||"");
  if(!context)return null;
  const {issue,staffReminderAcceptance,verifiedExistingBooking,options}=context;
  if(staffReminderAcceptance)return validStaffReminderReply(value,staffReminderAcceptance,options.receivedAt)?null:"staff_reminder_conflict";
  if(!verifiedExistingBooking&&claimsConfirmedAppointment(value))return "unverified_confirmation";
  if(unsupportedSlotLimitClaim(value,options.customerText,options.recentStaffMessages,options.now))return "unsupported_availability";
  if(appointmentProposal){
    const proposed=evaluateAppointmentHours({hours:options.hours,customerText:appointmentProposal,receivedAt:options.now,now:options.now});
    if(!["valid_day","valid_preference"].includes(proposed.status))return "invalid_proposal";
  }
  if(!issue)return null;
  if(issue.date&&correctDateWeekdayLabel(value,issue.date,localParts(options.receivedAt)?.date)!==value)return "weekday_conflict";
  if(["valid_day","valid_preference"].includes(issue.status)){
    const dates=parseCalendar(value,localParts(options.receivedAt)?.date);
    // A bare acknowledgement or question about a missing time is allowed.
    if(!appointmentProposal){
      // A weekday alone refers to the known appointment, not necessarily
      // the next occurrence of that weekday relative to today's date.
      if(dates?.date&&dates.date!==issue.date&&
        (explicitCalendarText(value)||weekday(dates.date)!==weekday(issue.date)))return "date_conflict";
      if(dates?.ambiguous&&dates.dates?.includes(issue.date)&&explicitCalendarText(value)&&
        !/(?:\bor\b|\band\b|或者|还是|還是|或|\batau\b)/iu.test(value))return "weekday_conflict";
    }
    const asksDate=/(?:\b(?:which|what)\s+(?:day|date)\b|哪(?:一)?天|哪(?:个|個)?日期|tarikh mana|hari apa)/iu;
    if(asksDate.test(value)&&/[?？]/u.test(value)&&!appointmentProposal)return "repeated_date_question";
    if(issue.status==="valid_preference"&&asksSchedulingQuestion(value)&&/[?？]/u.test(value)&&!appointmentProposal&&
      !issue.daypart)return "repeated_time_question";
    if(issue.status==="valid_preference"&&issue.times?.length===1&&!appointmentProposal){
      const clock=parseClockPreference(value);
      if(clock.times.length===1&&clock.times[0]!==issue.times[0]&&
        /(?:check|semak|确认|確認|预约|預約|slot|appointment)/iu.test(value))return "time_conflict";
    }
  }
  if(["closed","past","outside_hours"].includes(issue.status)&&
    !/(?:closed|not open|outside|already passed|past|too late|too early|cannot|can't|not possible|休息|不营业|不營業|超出|已经过|已經過|来不及|來不及|不适合|不適合|tutup|luar|lepas|tidak boleh)/iu.test(value))return "invalid_preference_not_explained";
  return null;
}
function validateNaturalAppointmentAction(options={}){
  const issue=evaluateAppointmentHours(options);
  const proposal=Boolean(options.appointmentProposal);
  const invalidProposal=proposal&&!["valid_day","valid_preference"].includes(evaluateAppointmentHours({
    hours:options.hours,customerText:options.appointmentProposal,receivedAt:options.now,now:options.now,durationMinutes:options.durationMinutes
  }).status);
  return {issue,blocked:Boolean(invalidProposal||options.requireValidPreference&&(proposal||issue.status!=="valid_preference")),
    recoveredPreference:!proposal&&issue.status==="valid_preference"&&Boolean(options.previousVerifiedSchedulingPrompt)};
}

function guardAiAppointmentReply(options={}){
  let original=String(options.reply||"");
  const {appointmentScheduling,requireValidPreference=false,language="zh",preserveNaturalReply=false}=options;
  if(options.staffReminderAcceptance){
    return {reply:acknowledgeStaffReminder(original,language,options.staffReminderAcceptance,options.receivedAt||options.now),blocked:true,issue:{status:"staff_reminder_acknowledged"}};
  }
  // Natural-language output is not an appointment payload. In particular,
  // opening/closing hours and service duration are not proposed start times.
  // Keep the narrow unverified confirmation backstop independently of intent.
  if(claimsConfirmedAppointment(original)){
    const lang=String(language).toLowerCase().slice(0,2);
    const safe=lang==="en"?"Our team needs to check availability before confirming any appointment.":lang==="ms"?"Pihak pusat perlu semak kekosongan sebelum janji temu disahkan.":"预约需要由门店同事核实空档后才能确认哦。";
    return {reply:safe,blocked:true,issue:{status:"unverified_confirmation"}};
  }
  const proposal=String(options.appointmentProposal||"").trim();
  const previousPrompt=options.previousVerifiedSchedulingPrompt;
  const compact=compactAppointmentClock(options.customerText);
  const compactShape=compactAppointmentClock(options.customerText,{allowInvalid:true});
  const resolvedRange=resolvedNoonRange(options);
  const anchor=localParts(options.receivedAt||options.now||new Date());
  const customerDate=anchor&&isBareCalendarPreference(options.customerText,anchor.date)&&parseCalendar(options.customerText,anchor.date);
  if(customerDate?.date&&explicitCalendarText(options.customerText))
    original=correctDateWeekdayLabel(original,customerDate.date,anchor.date);
  const choiceDates=anchor&&parseCalendar(previousPrompt,anchor.date);
  const choosingClarifiedDate=Boolean(choiceDates?.ambiguous&&choiceDates.dates?.length===2 &&
    DAYPART.test(previousPrompt||"") && isBareCalendarPreference(options.customerText,anchor.date) &&
    choiceDates.dates.includes(parseCalendar(options.customerText,anchor.date)?.date));
  const contextualTime=Boolean(previousPrompt && isVerifiedSchedulingPrompt(previousPrompt) &&
    (resolvedRange || compactShape || isBareAppointmentRange(options.customerText) || isBareTimePreference(options.customerText) || choosingClarifiedDate) &&
    (!proposal||resolvedRange||isBareAppointmentRange(options.customerText)||choosingClarifiedDate));
  const recoveredIssue=contextualTime?evaluateAppointmentHours(options):null;
  const recoveredScheduling=Boolean(recoveredIssue && (recoveredIssue.status==="invalid_time" || recoveredIssue.staffWeekConflict===true ||
    recoveredIssue.date && ["valid_preference","valid_day","closed","past","outside_hours"].includes(recoveredIssue.status)));
  if(!recoveredScheduling&&appointmentScheduling!==true&&!proposal&&!(requireValidPreference&&appointmentScheduling!==false))
    return {reply:original,blocked:requireValidPreference,issue:{status:"not_appointment"}};
  const {hours,now=new Date(),durationMinutes=0}=options;
  const issue=recoveredScheduling?recoveredIssue:appointmentScheduling===false?{status:"not_appointment"}:evaluateAppointmentHours(options);
  if(["valid_day","valid_preference"].includes(issue.status))
    original=correctDateWeekdayLabel(original,issue.date,anchor?.date);
  const lang=String(language||"zh").toLowerCase().slice(0,2);
  const askTime=()=>lang==="en"?"What time on that day would suit you? I can check with the clinic 😊":
    lang==="ms"?"Pukul berapa pada hari itu yang sesuai? Kami boleh semak dengan pusat 😊":
    "那一天大概几点方便呢？我帮您向诊所确认空档哦☺️";
  const askDate=()=>lang==="en"?"Which date would suit you? I can check with the clinic 😊":
    lang==="ms"?"Tarikh mana yang sesuai? Kami boleh semak dengan pusat 😊":
    "请问您哪一天方便呢？我帮您向诊所确认空档哦☺️";
  const askBoth=()=>lang==="en"?"Which date and time would you prefer? I can check with the clinic 😊":
    lang==="ms"?"Tarikh dan masa mana yang sesuai? Kami boleh semak kekosongan dahulu 😊":
    "请问您想预约哪一天、几点呢？我帮您向诊所确认空档哦☺️";
  if(issue.staffWeekConflict&&issue.dates?.length===2){
    const [first,second]=issue.dates;
    const fmt=date=>Number(date.slice(8))+"/"+Number(date.slice(5,7));
    // Objective date clarification; do not confirm either staff suggestion.
    const part=issue.daypart==="afternoon"?"下午":issue.daypart==="morning"?"早上":issue.daypart==="evening"?"晚上":"";
    const partEn=issue.daypart||"preferred time";
    const partMs=({afternoon:"petang",morning:"pagi",evening:"malam"})[issue.daypart]||"masa pilihan";
    const clarification=lang==="en"?"Do you mean "+fmt(first)+" or "+fmt(second)+" ("+partEn+")? I'll check with the clinic 😊":
      lang==="ms"?"Maksud anda "+fmt(first)+" atau "+fmt(second)+" ("+partMs+")? Kami akan semak dengan pusat 😊":
      "好的～请问你是指 "+fmt(first)+" 还是 "+fmt(second)+" "+part+"呢？我帮你向诊所确认空档 😊";
    return {reply:clarification,blocked:true,issue};
  }
  if(issue.status==="invalid_time"){
    if(issue.date&&issue.ambiguousNoonStart){
      const start=issue.ambiguousNoonStart;
      // Keep the literal ambiguous value visible; never confirm availability
      // or execute a booking before the customer clarifies the endpoint.
      const clarification=lang==="en"?"Just to check, do you mean "+start+" to 12pm (noon), not 12am (midnight)?":
        lang==="ms"?"Untuk kepastian, maksud anda "+start+" hingga 12pm (tengah hari), bukan 12am (tengah malam)?":
        "想确认一下，您是指 "+start+" 到中午12点（12pm），不是凌晨12点（12am），对吗？";
      const preserve=preserveNaturalReply&&noonClarificationStart(original)===start;
      return {reply:preserve?original:clarification,blocked:true,issue};
    }
    return {reply:askTime(),blocked:true,issue};
  }
  const invalid=["closed","past","outside_hours"];
  if(invalid.includes(issue.status)){
    // Correct objective customer evidence only, not words in a model draft.
    // An invalid start on an otherwise open day does not make the whole day closed.
    const sameDay=issue.date&&evaluateAppointmentHours({hours,customerText:issue.date,receivedAt:now,now,durationMinutes});
    const local=localParts(now);
    const remaining=local&&sameDay?.status==="valid_day"&&intervals(hours,sameDay.weekday)?.some(([open,close])=>{
      const start=Math.max(open,issue.date===local.date?local.minute+1:0);
      return start<close&&start+Math.max(0,Math.min(480,Number(durationMinutes)||0))<=close;
    });
    const sameDayQuestion=lang==="en"?"That time is outside the available appointment window. What other time that day suits you? I'll check with the clinic 😊":
      lang==="ms"?"Masa itu di luar waktu yang sesuai. Pukul berapa lagi pada hari itu yang sesuai? Kami akan semak dengan pusat 😊":
      "这个时间不适合安排护理哦～当天其他什么时间方便呢？我帮您向诊所确认空档☺️";
    return {reply:remaining?sameDayQuestion:issueReply(issue,{hours,language}),blocked:true,issue};
  }
  // A proposal is explicit structured model data, not inferred by scanning
  // the customer-facing reply. It can never authorize a CRM booking.
  if(proposal&&hours?.weekly){
    const checked=evaluateAppointmentHours({hours,customerText:proposal,receivedAt:now,now,durationMinutes});
    if(invalid.includes(checked.status)||!["valid_day","valid_preference"].includes(checked.status)){
      // Prefer the customer's already verified date over an invalid model proposal.
      const knownDay=["valid_day","valid_preference"].includes(issue.status);
      const fallback=knownDay?(issue.status==="valid_preference"
        ? (lang==="en"?"I'll check your preferred date and time with the clinic 😊":
          lang==="ms"?"Kami akan semak tarikh dan masa pilihan anda dengan pusat 😊":
          "我帮您向诊所确认您选择的日期和时间哦☺️"):askTime()):
        invalid.includes(checked.status)?issueReply(checked,{hours,language}):askDate();
      return {reply:fallback,blocked:true,issue:checked};
    }
  }
  // A new proposal is not customer acceptance. Never execute booking_ready
  // from an output that is simultaneously proposing a new time, even if the
  // customer had previously supplied a valid preference.
  if(requireValidPreference&&proposal)
    return {reply:original,blocked:true,issue:{status:"unaccepted_proposal"}};
  // Only executable booking-ready outcomes need independent complete evidence.
  // Ordinary enquiries remain in the model's own words, including questions
  // about a valid day with no time. The CRM boundary validates again.
  // Avoid asking for an already supplied compact time. This acknowledgement
  // requests staff availability verification, never confirms a booking.
  // A missing model intent flag is not itself a wording error. Recover the
  // independently verified preference while keeping a clean pending check.
  // Limit this exception to short, non-assertive acknowledgement clauses:
  // arbitrary medical, pricing, availability or new scheduling claims must
  // not enter this recovery path. Alternative dates still need full wording.
  if(preserveNaturalReply&&recoveredScheduling&&appointmentScheduling!==true&&
      issue.status==="valid_preference"&&!proposal&&!issue.alternativePreferences?.length&&
      !/[?？]/u.test(original)){
    const plain=original.normalize("NFKC").replace(/[😊☺️🙂💚❤️]/gu,"").trim();
    // Chinese 确认 can mean either a check or an actual confirmation.
    // Require an explicit prospective check or a check with staff, not
    // merely "I confirm the slot/time".
    const pendingChineseAction=/(?:核对|核對|查询|查詢|查看)/u.test(plain)||
      /(?:先|会|會|向(?:门店|門店|诊所|診所|同事))(?:会|會|先|可以|来|來|帮您|幫您|帮你|幫你)*\s*(?:向(?:门店|門店|诊所|診所|同事))?\s*(?:确认|確認)/u.test(plain);
    const pending=pendingChineseAction&&/^(?:好的|好|收到|明白了)?[，,\s]*(?:我|我们|我們)(?:会|會|先|可以|来|來|帮您|幫您|帮你|幫你)*\s*(?:向(?:门店|門店|诊所|診所|同事))?\s*(?:确认|確認|核对|核對|查询|查詢|查看)(?:一下)?\s*(?:您|你)?(?:选的|選的|选择的|選擇的|提到的)?(?:这个|這個|那个|那個|当天|當天|日期和时间|日期和時間)?\s*(?:时间|時間|时段|時段|空档|空檔|预约名额|預約名額|的空档|的空檔)+(?:的空档|的空檔)?[哦呀呢～~。\s]*(?:[，,。]\s*(?:确认|確認)后(?:再)?(?:通知|回复|回覆)(?:您|你)[哦呀呢～~。\s]*)?$/u.test(plain)||
      /^(?:(?:thanks|thank you|okay|got it)[,.!\s]+)?(?:i|we)(?:'ll| will| can) (?:first )?check (?:your (?:preferred )?(?:date and time|time|slot)|that (?:time|slot)|availability)(?: with (?:our |the )?(?:clinic|team))?(?: before confirming| and (?:let you know|get back to you)(?: once confirmed)?)?[.!\s]*$/iu.test(plain)||
      /^(?:baik[,.!\s]+)?(?:saya|kami) (?:akan|boleh) semak (?:masa pilihan anda|masa tersebut|tarikh dan masa pilihan anda|kekosongan)(?: dengan (?:pihak )?pusat)?(?: sebelum (?:mengesahkan temu janji|pengesahan)| dan maklumkan kepada anda)?[.!\s]*$/iu.test(plain);
    if(pending)return {reply:original,blocked:false,issue,recoveredPreference:true};
  }
  if(issue.status==="valid_preference" && (compact || recoveredScheduling || issue.alternativePreferences?.length) &&
      (asksSchedulingQuestion(original) || recoveredScheduling && appointmentScheduling!==true || issue.alternativePreferences?.length) && !proposal){
    const preference=verifiedAppointmentPreference(issue);
    const acknowledgement=lang==="en"?"I'll check "+preference+" with the clinic and let you know once confirmed 😊":
      lang==="ms"?"Kami akan semak "+preference+" dengan pusat dan maklumkan selepas disahkan 😊":
      "好的 😊 我帮您向诊所确认 "+preference+" 的空档，确认后再回复您哦。";
    return {reply:acknowledgement,blocked:false,issue,repairedPreference:true};
  }
  if(requireValidPreference&&issue.status!=="valid_preference"){
    return {reply:issue.status==="valid_day"?askTime():issue.hasTime?askDate():askBoth(),blocked:true,issue};
  }
  return {reply:original,blocked:false,issue};
}

function describeWeeklyHours(hours){
  if(!hours?.weekly)return null;
  const weekly=hours.weekly;
  const ranges=[];
  const closed=[];
  for(const d of ["monday","tuesday","wednesday","thursday","friday","saturday","sunday"]){
    const index=DAYS.indexOf(d);
    const slots=intervals(hours,index);
    if(slots===null)throw new Error("Invalid opening hours for "+d);
    if(!slots.length){closed.push(d.charAt(0).toUpperCase()+d.slice(1));continue;}
    const clock=m=>{
      const h=Math.floor(m/60),min=m%60;
      return (h%12||12)+(min?":"+String(min).padStart(2,"0"):"")+(h>=12?"pm":"am");
    };
    ranges.push(d.charAt(0).toUpperCase()+d.slice(1)+" "+slots.map(
      ([from,to])=>clock(from)+"-"+clock(to)).join(", "));
  }
  return {general:ranges.join("; "),closed:closed.length?"Closed: "+closed.join(", "):"No weekly closed days"};
}
function currentClinicDate(value=new Date()){
  const p=localParts(value);
  return p?DAYS[p.weekday]+", "+p.date+" "+
    String(Math.floor(p.minute/60)).padStart(2,"0")+":"+
    String(p.minute%60).padStart(2,"0")+" ("+ZONE+")":"Malaysia time unavailable";
}
module.exports={buildAppointmentTurnContext,appointmentTurnFacts,naturalAppointmentReplyConflict,validateNaturalAppointmentAction,normalizeExplicitStaffClock,staffReminderSlot,resolveStaffReminderAcceptance,unsupportedSlotLimitClaim,isVerifiedSchedulingPrompt,ZONE,localParts,detectDate,intervals,timesInText,
  durationMinutesForPackage,evaluateAppointmentHours,issueReply,
  guardAppointmentReply,guardAiAppointmentReply,currentClinicDate,describeWeeklyHours,durationFromText,verifiedAppointmentPreference,canRecoverBookingReady,parseClockPreference,claimsConfirmedAppointment,appointmentCustomerContext,
  rejectsPreference,isBareTimePreference,compactAppointmentClock,daypartInText,
  parseCalendar,isBareCalendarPreference,schedulingEvidence};
