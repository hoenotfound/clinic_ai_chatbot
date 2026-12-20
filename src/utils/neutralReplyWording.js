"use strict";

// Questions about the customer do not assert a clinic fact. Recognize the
// question's intent independently of its greeting, punctuation or courtesy.
// Keep these bounded to neutral questions without a medical/price/booking premise.
function normalize(value){
  return String(value||"").normalize("NFKC")
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]/gu," ")
    .replace(/[～~]/gu," ").replace(/\s+/gu," ").trim().toLowerCase();
}
const courtesy={
  zh:/^(?:好的?|明白了?|了解了?|收到|可以的?|您好|你好|亲爱的|親愛的)[哦呀呢啊\s，,。.!！]*$/u,
  en:/^(?:hi|hello|sure|of course|understood|got it|okay|ok|no problem|thanks|thank you)[\s,.!]*$/iu,
  ms:/^(?:hai|helo|faham|baik|baiklah|terima kasih|boleh)[\s,.!]*$/iu
};
function stripCourtesy(value,language){
  const lang=String(language||"zh").slice(0,2);
  let text=normalize(value);
  const lead=lang==="zh"?/^(?:好的?|明白了?|了解了?|收到|可以的?|您好|你好|亲爱的|親愛的)[哦呀呢啊\s，,。.!！]+/u:
    lang==="ms"?/^(?:hai|helo|faham|baiklah|baik|terima kasih)[\s,.!]+/iu:
    /^(?:hi|hello|sure|of course|understood|got it|okay|ok|no problem|thanks|thank you)[\s,.!]+/iu;
  for(let i=0;i<3;i++){const next=text.replace(lead,"");if(next===text)break;text=next;}
  return text.trim();
}
function neutralQuestion(value,language,kind){
  const lang=String(language||"zh").slice(0,2), text=stripCourtesy(value,lang);
  if(!text.endsWith("?")||text.length>220||/[?]/u.test(text.slice(0,-1)))return false;
  const q=text.slice(0,-1).trim();
  if(kind==="location"){
    if(lang==="zh")return /^(?:请问|請問|想问下|想問下|方便问一下|方便問一下)?[，,\s]*(?:你|您)(?:目前|现在|現在|平时|平時)?(?:是)?(?:住|居住|来自|來自|在)(?:在|于|於)?(?:哪(?:一)?(?:个|個)?(?:区|區|地方|地区|地區|城市|一带|一帶)|哪里|哪裡|哪边|哪邊)[呢呀啊吗嗎]?$/u.test(q);
    if(lang==="ms")return /^(?:boleh (?:saya )?tahu[ ,]*)?(?:anda|awak) (?:tinggal|berada|berasal) (?:di |dari )?(?:mana|kawasan mana|bandar mana)(?: ya)?$/iu.test(q);
    return /^(?:(?:may i ask|may i know|could you tell me|can i ask)[, ]+)?(?:where (?:do you live|are you (?:from|based|located)|do you stay)|which (?:area|city|neighbou?rhood|part of town) (?:are you (?:from|based(?: in)?|in)|do you (?:live|stay)(?: in)?))(?: please)?$/iu.test(q);
  }
  if(kind==="concern"){
    if(lang==="zh")return /^(?:请问|請問|想问下|想問下|可以了解一下|方便问一下)?[，,\s]*(?:(?:(?:您|你)(?:的)?(?:这些|這些)?(?:情况|情況|问题|問題|困扰|困擾)?|(?:这些|這些|这几方面|這幾方面)(?:情况|情況|困扰|困擾|问题|問題)?)(?:大概|已经|已經)?(?:持续|持續|出现|出現|有|困扰|困擾)(?:了)?多久(?:了)?|(?:你|您)(?:平时|平時|平常|日常|工作时|工作時)?(?:会|會|是否|是不是|有(?:没有|沒有))?(?:比较|比較|经常|經常|长时间|長時間|容易)?(?:久坐|久站|坐着|坐著|站着|站著|运动|運動|熬夜|觉得紧绷|覺得緊繃|感到不舒服)(?:的习惯|的習慣)?)[呢呀啊吗嗎]?$/u.test(q);
    if(lang==="ms")return /^(?:boleh (?:saya )?tahu[ ,]*)?(?:sudah berapa lama (?:anda|awak) (?:mengalaminya|mengalami masalah ini)|(?:anda|awak) (?:selalu|kerap|biasa) (?:duduk lama|berdiri lama|bersenam))(?: ya)?$/iu.test(q);
    return /^(?:(?:may i ask|could you tell me|can i ask)[, ]+)?(?:how long have you (?:been (?:noticing|experiencing|dealing with)|had) (?:them|these concerns|these issues|this)|do you (?:usually|often|normally) (?:sit|stand) (?:for long periods|for a long time|a lot)|do you (?:usually|often|normally) exercise)$/iu.test(q);
  }
  return false;
}
function allConcernsAcknowledged(value,language){
  const lang=String(language||"zh").slice(0,2), text=stripCourtesy(value,lang).replace(/[.!。！]+$/u,"").trim();
  if(lang==="zh")return /^(?:(?:这|這)(?:几|幾|些|三|两|兩)?(?:个|個)?(?:方面|问题|問題|情况|情況|困扰|困擾)(?:你|您)?(?:都|也都)(?:有(?:困扰|困擾|问题|問題)?|在意|想改善)|(?:你|您)(?:这|這)(?:几|幾|些|三|两|兩)?(?:个|個)?(?:方面|问题|問題|情况|情況|困扰|困擾)(?:都|也都)(?:有(?:困扰|困擾|问题|問題)?|在意|想改善)|(?:这|這)(?:几|幾|些|三|两|兩)?(?:个|個)?方面都有(?:的话|的話)?)[哦呀呢啊\s]*$/u.test(text);
  if(lang==="ms")return /^(?:semua (?:perkara|masalah|kawasan) (?:itu|ini) (?:menjadi kebimbangan anda|merisaukan anda)|anda (?:mengalami|risau tentang) semua (?:perkara|masalah) (?:itu|ini))$/iu.test(text);
  return /^(?:all (?:of )?(?:those|these|the) (?:are |issues are |areas are |concerns are )?(?:concerns for you|a concern for you|bother you|are bothering you)|you(?:'re| are) concerned about all (?:of )?(?:them|those|these)|you (?:want|would like) to (?:work on|improve|address) all (?:of )?(?:them|those areas|these areas))$/iu.test(text);
}
function clauses(value){
  return String(value||"").trim().split(/(?<=[。！？!?])\s*|(?<=\.)\s+|\n+/u).map(v=>v.trim()).filter(Boolean);
}
// A general invitation to learn more does not confirm a visit, an available
// slot or a walk-in entitlement. Keep those factual claims on their own path.
function neutralInvitation(value,language){
  const lang=String(language||"zh").slice(0,2);
  const text=stripCourtesy(value,lang).replace(/[.!。！]+$/u,"").trim();
  if(lang==="zh")return /^(?:(?:如果)?方便的话|(?:如果)?方便的話)?[，,\s]*(?:欢迎|歡迎|可以)(?:你|您)?(?:过来|過來|来|來)(?:门店|門店)?(?:了解(?:一下|多一点|多一點)?|咨询|諮詢)[哦呀呢啊]?$/u.test(text);
  if(lang==="ms")return /^(?:jika (?:senang|sesuai)[, ]*)?(?:anda|awak) (?:dialu-alukan|boleh) (?:datang|berkunjung) untuk (?:bertanya|maklumat lanjut)$/iu.test(text);
  return /^(?:(?:if (?:it is|it's) convenient|if you like)[, ]*)?(?:you(?:'re| are) welcome to|feel welcome to) (?:come by|visit us) (?:to (?:learn more|find out more)|for more information)$/iu.test(text);
}
// Split only at possible prose boundaries. The caller still must validate
// the complete facts on one side, and the complete neutral question on the other.
function verifiedFactWithQuestion(value,language,kind,verifyFact){
  if(verifyFact(value))return true;
  const str=String(value||"").trim();
  const boundaries=[...str.matchAll(/[。.!！,，;；\n]+\s*|[\p{Extended_Pictographic}\uFE0F]+\s*|\s+(?=(?:请问|請問|想问|想問|may i ask|may i know|where |which area|boleh tahu))/giu)];
  return boundaries.some(m=>{
    const end=m.index+m[0].length;
    const fact=str.slice(0,end).trim(), question=str.slice(end).trim();
    return Boolean(fact&&question&&(neutralQuestion(question,language,kind)||kind==="location"&&neutralInvitation(question,language))&&verifyFact(fact));
  });
}
function verifiedServiceLabels(services,serviceAliases,language,localizedName){
  const configured=new Set((services||[]).map(s=>s?.name).filter(Boolean));
  const labels=[...configured].flatMap(name=>[name,localizedName(name,language)]);
  for(const a of serviceAliases||[])if(configured.has(a?.officialService)&&a?.alias)labels.push(a.alias);
  return [...new Set(labels.map(v=>normalize(v).replace(/anti[- ]?ageing/gu,"anti-aging")).filter(v=>v.length>=2))]
    .sort((a,b)=>b.length-a.length);
}
function maskVerifiedServices(value,labels){
  let text=normalize(value).replace(/anti[- ]?ageing/gu,"anti-aging");
  // A label is a complete configured identifier, never a price or new claim.
  for(const label of labels){
    const escaped=label.replace(/[.*+?^$${}()|[\]\\]/gu,"\\$&");
    const lead=/^[a-z0-9]/iu.test(label)?"(?<![a-z0-9])":"";
    const tail=/[a-z0-9]$/iu.test(label)?"(?![a-z0-9])":"";
    text=text.replace(new RegExp(lead+escaped+tail,"giu")," SERVICE ");
  }
  return text.replace(/\s+/gu," ").trim();
}
function treatmentClarification(value,language,labels,safeUnquoted){
  const lang=String(language||"zh").slice(0,2);
  let text=stripCourtesy(value,lang);
  const end=text.indexOf("?");
  if(end>=0&&end<text.length-1){
    const extra=text.slice(end+1).trim().replace(/[.!。！]+$/u,"");
    const willingness=lang==="zh"?/^(?:我可以|我很乐意|我很樂意)(?:帮|幫)?(?:你|您)?(?:简单|簡單)?(?:介绍|介紹|说明|說明)(?:一下|这两项|這兩項)?[哦呀呢]?$/u:
      lang==="ms"?/^(?:saya boleh|saya sedia) (?:terangkan|jelaskan)(?: kedua-duanya| dengan lebih lanjut)?$/iu:
      /^(?:i can|i'd be happy to|i am happy to) explain(?: both| either| in more detail| them)?$/iu;
    if(!willingness.test(extra)||!safeUnquoted(extra))return false;
    text=text.slice(0,end+1);
  }
  if(!text||!text.endsWith("?")||text.length>250||text.slice(0,-1).includes("?"))return false;
  const masked=maskVerifiedServices(text,labels.filter(label=>safeUnquoted(label))).toLowerCase().replace(/\s+/gu," ").trim();
  // Safety checks use the exact copy or copy with ONLY configured service names
  // removed (e.g. 3D / 9D are identifiers, not monetary amounts).
  if(!safeUnquoted(text)&&!safeUnquoted(masked))return false;
  const q=lang==="zh"?masked.slice(0,-1).replace(/\s+/gu,""):masked.slice(0,-1).trim();
  if(lang==="en"){
    const generic=/^(?:(?:may i ask|may i know|could you tell me|can i check|can i ask)[, ]+)?(?:which|what) (?:treatment|service|package|procedure)(?: (?:are you (?:interested in|asking about)|do you mean|(?:would|do) you (?:like|want)(?: to (?:know(?: more)? about|learn(?: more)? about|check|understand))?(?: (?:the )?(?:price|pricing|cost|details|information)(?: (?:and|&|n) (?:details|information|price|pricing))?(?: for| about)?)?))?(?: please)?$/iu;
    const options=/^(?:(?:may i ask|may i know|could you tell me|can i check)[, ]+)?(?:are you (?:interested in|asking about)|do you mean|(?:would|do) you (?:like|want)(?: to (?:know(?: more)? about|learn(?: more)? about)| (?:the )?(?:price|pricing|cost|details|information)(?: (?:and|&|n) (?:details|information|price|pricing))? (?:for|about))?|which (?:treatment|service) (?:do you mean|are you interested in|would you like)(?: to (?:know|learn) (?:more )?about)?)[ :]*(?:the )?service(?: (?:treatment|service|procedure|package))?(?:\s*(?:,|or|and|&|\/|vs\.?|versus)\s*(?:the )?service(?: (?:treatment|service|procedure|package))?){1,4}(?: or both| both)?$/iu;
    return generic.test(q)||options.test(q);
  }
  if(lang==="zh"){
    const generic=/^(?:请问|請問|想问下|想問下|方便问一下)?[，,\s]*(?:你|您)?(?:是)?(?:比较|比較)?(?:想|要|想要|希望|有兴趣了解|有興趣了解)(?:先)?(?:了解|咨询|諮詢|询问|詢問|知道|看)?(?:哪(?:一)?(?:项|項|个|個|种|種|款)|什么|什麼)(?:疗程|療程|护理|護理|项目|項目|服务|服務|配套)(?:的?(?:价格|價格|价钱|價錢|费用|費用|详情|詳情|资料|資料)(?:(?:和|及|与|與|、)(?:价格|價格|详情|詳情|费用|費用))?)?[呢呀啊吗嗎]?$/u;
    const options=/^(?:请问|請問|想问下|想問下)?[，,\s]*(?:你|您)?(?:是)?(?:比较|比較)?(?:想|要|想要|希望|有兴趣|有興趣)(?:了解|咨询|諮詢)?\s*service\s*(?:的?(?:疗程|療程|护理|護理))?(?:\s*(?:还是|還是|或|或者|和|与|與|、|,|\/|及)\s*service\s*(?:的?(?:疗程|療程|护理|護理))?){1,4}(?:都想了解|的?(?:价格|價格|详情|詳情))?[呢呀啊吗嗎]?$/u;
    return generic.test(q)||options.test(q);
  }
  return /^(?:boleh (?:saya )?tahu[ ,]*)?(?:(?:rawatan|pakej|servis) (?:yang )?mana (?:anda|awak) (?:minat|berminat|ingin tahu)|(?:anda|awak) (?:minat|berminat dengan|ingin tahu tentang) service(?:\s*(?:atau|dan|,|\/)\s*service){1,4})(?: ya)?$/iu.test(q);
}
module.exports={normalize,stripCourtesy,courtesy,neutralQuestion,allConcernsAcknowledged,clauses,verifiedFactWithQuestion,verifiedServiceLabels,treatmentClarification};
