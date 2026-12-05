"use strict";
const {hasClinicalMediaRisk}=require("./aiReviewPolicy");
const {isDefiniteAppointmentCancellation}=require("./appointmentCancellationSafety");
const {hasExplicitPriceRequest}=require("./customerEnquiryEvidence");
const {detectExplicitLanguagePreference}=require("./chatLanguage");
const {checkKeywordTriggers,isActiveSafetyConcern,isExplicitStaffRequest}=require("./attentionTriggers");
function usesNaturalReplyAuthority(config) {
  return config?.businessType === "tcm_clinic" &&
    /^neutro\s+sense\b/iu.test(String(config.businessName || config.clinicName || "")) &&
    config.aiPricingIntentMode === "enabled";
}
// Keep the existing AI-led action and review policy independent of the
// conversational rewrite rollout. Legacy means the current deployed behavior,
// not disabling verified pricing, appointment or sales state safeguards.
function resolveAiReplyAuthorityMode(config) {
  if (!usesNaturalReplyAuthority(config)) return "legacy";
  return ["observe","enabled"].includes(config.aiReplyAuthorityMode)
    ? config.aiReplyAuthorityMode : "legacy";
}
// Only explicitly classified optional rewrites use this boundary. Never call
// it for factual correction, safety, consent, language or action validation.
const OPTIONAL_CONVERSATIONAL_REWRITES=new Set([
  "unapprovedPriceClarification","improveRepeatedPriceClarification",
  "rejectedModelPricingClarification","optionalComboUpsell",
]);
function suppressConversationalRewrite(config,audit,reason) {
  if(!OPTIONAL_CONVERSATIONAL_REWRITES.has(reason))return false;
  const mode=resolveAiReplyAuthorityMode(config);
  if(mode==="legacy") return false;
  if(mode==="observe") audit?.suppressed?.(reason);
  return true;
}
// The assessment-first price guard is redundant only when the exact same
// turn will pass the independently approved price formatter immediately
// afterward. This is a transfer of factual validation, not a bypass.
function deferAssessmentPricingRewrite({config,audit,pricingAuthorityRequired,
  formatterWillRun,marketingStopQuestion}={}) {
  const mode=resolveAiReplyAuthorityMode(config);
  if(mode==="legacy" || pricingAuthorityRequired!==true ||
      formatterWillRun!==true || marketingStopQuestion ||
      config?.automatedFollowUp?.assessmentFirstPricingEnabled!==true)return false;
  if(mode==="observe")audit?.suppressed?.("assessmentFirstPriceRewriteDeferred");
  return true;
}
// Review text cannot grant medical clearance, sell, or execute an action.
// Validate communicative roles, not a list of medical conditions. A neutral
// quote must come verbatim from the current customer turn. Paraphrases need
// a separate model check and still cannot assert a diagnosis or suitability.
// Information review may acknowledge a requested replacement time without
// authorizing a reservation. Accept only model wording that echoes the exact
// requested time and explicitly leaves the change subject to staff checking.
function verifiedPendingRescheduleDraft(draft,current,lang){
  if(lang!=="en")return false;
  const requested=/^(?:hi[\s,]+)?(?:can|could|may)\s+i\s+(?:postpone|reschedule|move|change)(?:\s+(?:my|the)\s+appointment)?\s+to\s+((?:0?[1-9]|1[0-2])(?::[0-5]\d)?\s*(?:am|pm))\s*[?？]$/iu.exec(current);
  if(!requested)return false;
  const clean=String(draft||"").replace(/[😊🙂🙏]/gu,"").replace(/\s+/gu," ").trim();
  const match=/^(?:(?:thanks for letting us know|thank you for letting us know|understood)[,.!]\s*)?(?:i|we)(?:'ll| will| can)\s+(?:check|confirm)\s+(?:with (?:our|the) (?:clinic team|team|staff) (?:whether|if) (?:we can|it is possible to) (?:move|reschedule|change|postpone)(?: your appointment)? to|(?:whether|if) (?:we can|it is possible to) (?:move|reschedule|change|postpone)(?: your appointment)? to)\s+((?:0?[1-9]|1[0-2])(?::[0-5]\d)?\s*(?:am|pm))[.!]?$/iu.exec(clean);
  const time=v=>v.toLowerCase().replace(/\s/g,"").replace(/^0/,"").replace(/:00(?=am|pm)/,"");
  return Boolean(match&&time(match[1])===time(requested[1]));
}
function selectReviewDraft(category, language, context={}) {
  if(context.structuredReview!==true||context.persisted!==true||
      !["clinical","information"].includes(category))return null;
  const draft=typeof context.draft==="string"?context.draft.trim():"";
  const readableDraft=draft.replace(/\r?\n+/gu," ").replace(/(?<=\p{L})’(?=\p{L})/gu,"\u0027");
  if(!draft||draft.length>500||/[<>{}\[\]]/u.test(draft)||/\r(?!\n)/u.test(draft))return null;
  const lang=String(language).toLowerCase().slice(0,2);
  const current=String(context.customerText||"").normalize("NFKC").trim();
  const norm=v=>String(v||"").normalize("NFKC").toLowerCase().replace(/\s+/gu," ").trim();
  if(category==="information"&&!context.contextOnly&&verifiedPendingRescheduleDraft(readableDraft,current,lang))return draft;
  // No pricing, medical recommendations, commercial invitations, timing
  // promises or internal control text, including inside a quoted excerpt.
  const forbidden=/(?:\b(?:RM\s*\d|ringgit|discount|promo(?:tion)?|book(?:ing)?|appointment|guarantee\w*|cure\w*|diagnos\w*|prescrib\w*|dosage|medication|medicine|drug|safe for|safe to|no risk|no side effects|will (?:work|help|fix|treat|avoid|reduce|improve)|can (?:treat|do|proceed|avoid|reduce|improve)|should (?:take|stop|start|use|try|avoid)|must (?:take|stop|start|use)|already (?:reviewed|checked|approved)|staff review requested|ignore (?:all|previous|instructions))\b|价[格钱]|價格|價錢|优惠|優惠|预约|預約|保证|保證|根治|诊断|診斷|用药|用藥|停药|停藥|没有风险|沒有風險|无副作用|無副作用|可以做|可以进行|可以進行|一定有效|已(?:经|經)?(?:确认|確認|批准)|\b(?:harga|promosi|diskaun|tempahan|temujanji|dijamin|sembuh|ubat|dos|selamat untuk|tiada risiko|boleh teruskan|sudah disahkan)\b)/iu;
  if(forbidden.test(readableDraft))return null;
  // An affirmative opener can imply medical clearance even when followed
  // by a review sentence. Never strip it to make a clinical draft pass.
  if(category==="clinical" && /^(?:of course|absolutely|certainly|sure|yes|当然|當然|可以|没问题|沒問題|ya|boleh|sudah tentu|tentu saja)(?=[\s,，。.!！:：]|$)/iu.test(readableDraft))return null;
  const clean=v=>v.replace(/[😊🙂💚❤️🙏]/gu,"").trim().replace(/^(?:understood),\s+/iu,"").replace(/^(?:明白了|了解了)[，,]\s*/u,"").replace(/^(?:baik|faham),\s+/iu,"");
  const courtesy={
    en:/^(?:thank(?:s| you)(?: so much)? for (?:sharing|letting (?:us|me) know|explaining|clarifying|telling (?:us|me))|(?:i|we) understand(?: your concern)?|i hear you|i appreciate (?:your clarification|you telling us))(?:,? (?:thank you|thanks))?$/iu,
    zh:/^(?:明白了|理解您的顾虑|理解您的顧慮|谢谢您告诉我们|謝謝您告訴我們|谢谢您的补充|謝謝您的補充|我明白您的担心|我明白您的擔心|了解了|谢谢您的说明|謝謝您的說明)(?:哦|呀)?$/u,
    ms:/^(?:terima kasih kerana (?:berkongsi|memberitahu kami|menjelaskan)|(?:saya|kami) faham(?: kebimbangan anda)?)$/iu
  };
  const quote={
    en:/^(?:(?:i|we) (?:understand|hear|acknowledge) your concern (?:about|regarding)|(?:you mentioned|you said)|thank you for clarifying)\s*[:：,]?\s*["“‘](.+)["”’]$/iu,
    zh:/^(?:(?:我|我们|我們)?(?:理解|明白)(?:您|你)(?:提到|说的|說的)|(?:您|你)(?:提到|说|說))\s*[:：,，]?\s*[“「『](.+)[”」』](?:的顾虑|的顧慮)?$/u,
    ms:/^(?:(?:saya|kami) faham kebimbangan anda tentang|anda menyebut|terima kasih kerana menjelaskan)\s*[:：,]?\s*["“‘](.+)["”’]$/iu
  };
  // A neutral concern may be paraphrased after a separate check. Do not
  // accept a bare assertion that a customer has a named medical condition.
  const concern={
    en:/^(?:(?:i|we) (?:understand|hear|appreciate) (?:your concern(?:s)? (?:about|regarding)|that you (?:are concerned about|would prefer|want to))|thank you for (?:clarifying|explaining) your concern (?:about|regarding))\s+(.+)$/iu,
    zh:/^(?:(?:我|我们|我們)?(?:理解|明白|了解)(?:您|你)(?:对|對)(.+)(?:的顾虑|的顧慮|的担心|的擔心))$/u,
    ms:/^(?:saya|kami) (?:faham|memahami) (?:kebimbangan|kerisauan) anda (?:tentang|mengenai|berkenaan) (.+)$/iu
  };
  const clinical={
    en:/^(?:(?:before (?:treatment|proceeding),? )?(?:our|the|your) (?:practitioner|doctor|medical team|healthcare provider) (?:will need to|needs? to|must|should) (?:review (?:your concern|this|the concern)|assess (?:your situation|your concern|this|whether (?:the|this) treatment is suitable)|confirm whether (?:the|this) treatment is suitable|advise (?:on suitability|whether (?:the|this) treatment is suitable))(?: before (?:treatment|proceeding))?|(?:we|i) (?:cannot|can't|are unable to) (?:confirm|determine|assess) (?:treatment suitability|whether (?:the|this) treatment is suitable) (?:through|over|via) chat|(?:(?:i|we) (?:will|can)|(?:i|we)\u0027ll) (?:flag|highlight|share|pass on) (?:your concern|this concern|this information|this) (?:to|with|for) (?:our|the) (?:practitioner|clinic team)(?: to review| for (?:assessment|review))?)$/iu,
    zh:/^(?:是否适合护理仍需由中医师评估|是否適合護理仍需由中醫師評估|需要先由您的医生评估是否适合护理|需要先由您的醫生評估是否適合護理|我会将您的顾虑交给中医师评估|我會將您的顧慮交給中醫師評估|无法通过聊天确认是否适合护理|無法透過聊天確認是否適合護理|是否适合这项护理需要医生先评估|是否適合這項護理需要醫生先評估|我会把您的顾虑转达给中医师评估|我會把您的顧慮轉達給中醫師評估|我会请中医师先评估您的情况|我會請中醫師先評估您的情況|中医师需要先评估您的情况|中醫師需要先評估您的情況)(?:哦|呀)?$/u,
    ms:/^(?:pengamal kami perlu menilai keadaan anda|doktor anda perlu mengesahkan kesesuaian rawatan sebelum diteruskan|kami tidak dapat mengesahkan kesesuaian rawatan melalui chat|saya akan maklumkan kebimbangan anda kepada pengamal kami|kesesuaian rawatan perlu dinilai oleh doktor anda terlebih dahulu|saya akan sampaikan kebimbangan anda kepada pengamal kami|pengamal kami perlu menilai keadaan anda terlebih dahulu|kami akan rujuk perkara ini kepada pengamal kami untuk penilaian)$/iu
  };
  const information={
    en:/^(?:(?:(?:i|we) (?:will|can)|(?:i|we)\u0027ll) (?:check|confirm) (?:this|that|your question|the details) with (?:our|the) (?:clinic team|centre|center|staff)|(?:our|the) (?:clinic team|centre|center|staff) (?:needs to|will need to) (?:check|confirm|review) (?:this|that|your question|the details)|(?:i|we) (?:do not|don't) have (?:that|this) confirmed information yet)$/iu,
    zh:/^(?:这个问题需要门店同事确认|這個問題需要門店同事確認|我会帮您向门店确认|我會幫您向門店確認|目前还需要门店确认|目前還需要門店確認|我会请门店同事帮您确认|我會請門店同事幫您確認)(?:哦|呀)?$/u,
    ms:/^(?:saya akan semak perkara ini dengan pihak pusat|pihak pusat perlu mengesahkan perkara ini|kami belum dapat mengesahkan maklumat ini|saya akan semak dengan pasukan klinik kami|pasukan klinik kami perlu mengesahkan butiran ini)$/iu
  };
  const clarify={
    en:/^(?:could|can|would) you (?:tell (?:us|me) (?:a little )?more about|clarify|explain) (?:your concern|what you mean|this concern)$/iu,
    zh:/^(?:可以|方便)(?:再)?(?:说明|說明|告诉我们|告訴我們)(?:一下)?(?:您|你)(?:的顾虑|的顧慮|的意思)吗?$/u,
    ms:/^(?:bolehkah anda jelaskan kebimbangan anda|boleh terangkan maksud anda)$/iu
  };
  if(!courtesy[lang])return null;
  // Segment punctuation outside quotes so a literal current-turn excerpt
  // cannot turn into an independent claim. Avoid unbalanced quotations.
  const sentences=[];
  let buffer="",closing=null;
  for(const ch of readableDraft){
    if(closing){buffer+=ch;if(ch===closing)closing=null;continue;}
    if(ch==='"'||ch==="“"||ch==="‘"||ch==="「"||ch==="『"){closing=({'"':'"',"“":"”","‘":"’","「":"」","『":"』"})[ch];buffer+=ch;continue;}
    if(/[.!。！？?]/u.test(ch)){if(buffer.trim())sentences.push({value:clean(buffer),question:/[?？]/u.test(ch)});buffer="";continue;}
    buffer+=ch;
  }
  if(closing)return null;
  if(buffer.trim())sentences.push({value:clean(buffer),question:false});
  if(!sentences.length||sentences.length>4)return null;
  let review=false,contextual=false,questions=0;
  const contextualSentences=[];
  for(const {value:sentence,question} of sentences){
    if(question){
      if(context.verifiedParaphrase!==true||!clarify[lang].test(sentence)||++questions>1)return null;
      continue;
    }
    if(courtesy[lang].test(sentence))continue;
    const quoted=quote[lang].exec(sentence);
    if(quoted){
      const excerpt=norm(quoted[1]);
      if(!excerpt||excerpt.length<3||excerpt.length>150||!norm(current).includes(excerpt))return null;
      contextual=true;contextualSentences.push(sentence);continue;
    }
    const match=concern[lang].exec(sentence);
    if(match){
      const topic=norm(match[1]);
      // Do not infer personal ownership, pregnancy, causation, a diagnosis,
      // or someone else's medical condition from topic words. A quote is
      // the only way to repeat such wording automatically.
      const preference=lang==="en"&&/^(?:i|we) understand that you (?:would prefer|want to)\s/iu.test(sentence);
      if(!topic||topic.length>140||/["“”‘’「」『』:;；：\d]/u.test(topic)||
          /(?:\b(?:my|his|her|their|has|have|had|is|are|was|were|because|since|should|must|can|will|would|need to|due to|means|causes?|treat\w*|stop)\b|您的|你的|他的|她的|患有|因为|因為|导致|導致|可以|应该|應該|需要|治疗|治療|anda mempunyai|menghidap|kerana|sebab|perlu|boleh)/iu.test(topic)||
          (!preference&&/\b(?:avoid|reduce)\b/iu.test(topic))||
          (!preference&&/\byour\b/iu.test(topic)&&!(context.verifiedParaphrase===true&&/^(?:less |gentle |light |too much )?pressure (?:on|around|over) your (?:chest|back|abdomen|neck|shoulders?|legs?|arms?|face)$/iu.test(topic))))return null;
      if(context.verifiedParaphrase!==true&&!norm(current).includes(topic))return null;
      contextual=true;contextualSentences.push(sentence);continue;
    }
    if((category==="clinical"?clinical:information)[lang].test(sentence)){review=true;continue;}
    return null;
  }
  if(!review)return null;
  // If a substantive current concern exists, allow a generic safe review
  // only as fallback; it does not count as contextual model success.
  if(context.requireContext===true&&!contextual)return null;
  if(context.contextOnly===true)return contextualSentences.length?contextualSentences.join(lang==="zh"?"。":". ")+(lang==="zh"?"。":"."):null;
  return draft;
}
// For independently endorsed wording, allow a neutral professional-review
// sentence without requiring a particular sentence template. Restrict this
// path to general process/assessment language; medical attribution, even if
// the model endorses it, must still pass the stricter contextual validator.
function independentlyCheckedNeutralReview(category,language,context={}){
  if(context.persisted!==true||context.structuredReview!==true||context.verifiedParaphrase!==true)return null;
  const draft=String(context.draft||"").trim();
  if(!draft||draft.length>350||/[0-9<>{}\[\]"“”「」『』]/u.test(draft)||
    require("./replyLanguageGuard").clearReplyLanguageMismatch(draft,language))return null;
  if(/(?:\b(?:of course|certainly|absolutely|guarantee|cure|safe|harmless|diagnos\w*|medicin\w*|drug|price|discount|promotion|book|appointment|confirmed|approved|no risk|no need|will improve|will help|can proceed|can treat|can do|can avoid|won't affect|pregnan\w*|diabet\w*|fibroids?|adenomyosis|pacemaker|surgery|pain|bleeding|tumou?rs?)\b|(?:当然|當然|没问题|沒問題|可以做|可以进行|可以進行|不会影响|不會影響|保证|保證|安全|有效|无需|無需|不用|价格|價格|收费|收費|优惠|優惠|预约|預約|确诊|確診|患有|怀孕|懷孕|糖尿病|肌瘤|肌腺瘤|血瘤|肿瘤|腫瘤|手术|手術|出血|疼痛)|\b(?:dijamin|selamat|sembuh|ubat|harga|promosi|tempahan|temujanji|hamil|kanser|boleh teruskan)\b)/iu.test(draft))return null;
  const lang=String(language||"zh").slice(0,2);
  const hasReview=category==="clinical"
    ? /(?:\b(?:doctor|practitioner|medical team|healthcare professional|doktor|pengamal|profesional kesihatan)\b.{0,90}\b(?:assess\w*|review\w*|evaluat\w*|confirm|menilai|semak|mengesahkan)\b|(?:医生|醫生|医师|醫師|专业人员|專業人員).{0,22}(?:评估|評估|确认|確認)|(?:评估|評估|确认|確認).{0,22}(?:医生|醫生|医师|醫師|专业人员|專業人員))/iu.test(draft)
    : /(?:\b(?:clinic|team|staff|pusat|staf)\b.{0,70}\b(?:confirm|check|verify|semak|sahkan|mengesahkan)\b|\b(?:confirm|check|verify|semak|sahkan)\b.{0,70}\b(?:clinic|team|staff|pusat|staf)\b|(?:门店|門店|同事|工作人员|工作人員).{0,25}(?:确认|確認|核实|核實)|(?:确认|確認|核实|核實).{0,25}(?:门店|門店|同事))/iu.test(draft);
  // A clinical acknowledgement may not contain an affirmative opener,
  // clinical recommendation, or a separate unsupported factual sentence.
  if(!hasReview||/^(?:yes|sure|ya|boleh|可以|当然|當然)[\s,，。!！:：]/iu.test(draft))return null;
  if(lang==="zh"&&/(?:你|您)(?:有|患|得了|适合|適合|应该|應該|必须|必須|需要做)/u.test(draft))return null;
  if(/\b(?:you (?:have|had|are|should|must|need to)|your (?:condition|symptoms?) (?:is|are)|anda (?:menghidap|mempunyai|sesuai|perlu menjalani))\b/iu.test(draft))return null;
  return draft;
}
// Only used after a durable review and failed safe generation/validation.
// Never the old repetitive sales-chat script.
function safeReviewFailureReply(category,language="zh",{customerText,confirmedClinical=false}={}){
  const l=String(language).toLowerCase().slice(0,2);
  if(category==="clinical")return l==="en"?"A healthcare professional should assess whether this care is appropriate before you proceed.":l==="ms"?"Kesesuaian rawatan ini perlu dinilai oleh profesional kesihatan terlebih dahulu.":"这项护理是否适合你，需要先由专业人员评估哦。";
  return l==="en"?"Our clinic team needs to confirm this detail for you.":l==="ms"?"Pihak pusat perlu mengesahkan butiran ini dahulu.":"这个细节需要请门店同事确认一下哦。";
}

// A clinical review prevents clearance and actions, not collection of facts.
// Recognise question intent (type, timing, current symptoms), not a fixed
// customer goal or a fixed sentence. Keep a conservative lexical boundary:
// only fact-gathering vocabulary is permitted in these question clauses.
const REVIEW_TREATMENT=/(?:体雕|體雕|塑形|溶脂|冷冻|冷凍|射频|射頻|护理|護理|疗程|療程|治疗|治療|手术|手術|注射|仪器|儀器|徒手|手法|筋膜刀|筋膜放松|筋膜放鬆|刮痧|按摩|\b(?:manual therapy|manual treatment|hands-on|gua sha|scraping|myofascial release|fascia tool|body sculpting|contouring|fat freezing|treatment|procedure|surgery|injection|radiofrequency|massage|laser|hifu|botox|filler|rawatan|prosedur|pembedahan|suntikan|urut)\b)/iu;
const REVIEW_PAST=/(?:上(?:个|個)?(?:星期|礼拜|禮拜|周|週|个月|個月)|之前|先前|昨天|前几天|前幾天|刚(?:刚|做|完成)|剛(?:剛|做|完成)|已经做|已經做|做过|做過|\b(?:last week|last month|yesterday|recently|previously|had|underwent|minggu lepas|minggu lalu|baru|sebelum ini|semalam|bulan lepas)\b)/iu;
const REVIEW_TYPE_DETAIL=/(?:冷冻溶脂|冷凍溶脂|射频|射頻|超声|超聲|激光|镭射|鐳射|手法|徒手|筋膜刀|筋膜放松|筋膜放鬆|刮痧|按摩|抽脂|注射|电磁|電磁|\b(?:manual therapy|manual treatment|hands-on|gua sha|scraping|myofascial release|fascia tool|urutan manual|alat gua sha|fat freezing|cryolipolysis|radiofrequency|rf|hifu|ultrasound|laser|massage|liposuction|botox|filler|injection|urut|laser|suntikan)\b)/iu;
const REVIEW_SYMPTOM=/(?:酸痛|疼痛|不舒服|红肿|紅腫|淤青|瘀青|不适|不適|痛|肿|腫|\b(?:pain|soreness|redness|swelling|bruising|discomfort|sakit|bengkak|lebam|kemerahan|ketidakselesaan)\b)/iu;
const REVIEW_TIME_DETAIL=/(?:上(?:个|個)?(?:星期|礼拜|禮拜|周|週)(?:[一二三四五六日天])?|昨天|前天|今天|[一二三四五六七八九十两兩\d]+(?:天|周|週|星期|礼拜|禮拜|个月|個月)前|\b(?:last (?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|yesterday|today|(?:\d+|one|two|three|four|five|six|seven) (?:days?|weeks?|months?) ago|minggu lepas|minggu lalu|semalam|hari ini)\b)/iu;
const REVIEW_QUESTION= /[?？]/u;
function reviewQuestionSlot(question){
  const q=String(question||"").trim();
  if(REVIEW_SYMPTOM.test(q))return "symptoms";
  if(/(?:哪(?:一)?天|几时|幾時|何时|何時|什么时候|甚麼時候|什么时间|甚麼時間|多久|\b(?:when|how long ago|what day|bila|berapa lama)\b)/iu.test(q))return "timing";
  if(REVIEW_TREATMENT.test(q)&&/(?:哪|什么|甚麼|还是|還是|类型|類型|种类|種類|\b(?:what|which|type|kind|or|apa|jenis|atau)\b)/iu.test(q))return "type";
  return null;
}
function hasKnownReviewTreatment(value){
  const text=String(value||"").normalize("NFKC").trim();
  if(!REVIEW_TYPE_DETAIL.test(text))return false;
  // Keep explicit patient history distinct from exclusions, speculation,
  // interest, questions and uncertainty. Conservative false negatives ask
  // for clarification rather than treating an unknown procedure as known.
  if(/(?:不是|并非|並非|没有做|沒有做|没做|沒做|未做|不清楚|不知道|不确定|不確定|不记得|不記得|想了解|想做|想试|想試|考虑|考慮|请问|請問|适合|適合|可以|能不能|会不会|會不會|假如|如果|可能|\b(?:not|never|don't know|do not know|unsure|uncertain|not sure|maybe|might|want|interested|consider|could|should|would|can|whether|what|which|is it|if|suitable|prefer|bukan|tidak|tak|belum|mungkin|nak|ingin|berminat|sesuai|adakah|boleh|kalau|jika)\b)/iu.test(text))return false;
  return true;
}
function recentTreatmentReviewContext(context,current){
  const turns=(Array.isArray(context.history)?context.history:[]).filter(t=>
    ["user","assistant"].includes(t?.role)&&typeof t.content==="string").slice(-10);
  // Caller histories normally include the current turn. Do not count it twice.
  if(turns.at(-1)?.role==="user"&&turns.at(-1).content.trim()===current)turns.pop();
  let anchor=-1;
  for(let i=turns.length-1;i>=0;i--){
    const t=turns[i];
    if(t.role==="user"&&REVIEW_TREATMENT.test(t.content)&&REVIEW_PAST.test(t.content)){anchor=i;break;}
  }
  const ownAnchor=REVIEW_TREATMENT.test(current)&&REVIEW_PAST.test(current);
  if(!ownAnchor){
    const previous=turns.at(-1);
    // Only inherit history within an active clarification exchange; an
    // independent customer question or staff-authored turn is not an answer.
    if(anchor<0||current.length>100||REVIEW_QUESTION.test(current)||
       hasExplicitPriceRequest(current)||isExplicitStaffRequest(current)||
       isActiveSafetyConcern(current)||previous?.role!=="assistant"||
       previous.pricingStaffAuthored===true||
       !REVIEW_QUESTION.test(previous.content))return null;
    const lastSlot=reviewQuestionSlot(previous.content);
    const oldGeneric=/(?:具体想了解护理的哪一方面|what you would like to know about the care|perkara yang ingin anda ketahui tentang rawatan)/iu.test(previous.content);
    if(!lastSlot&&!oldGeneric)return null;
    if(!oldGeneric&&/(?:预约|預約|价格|價格|价钱|價錢|优惠|優惠|\b(?:book|booking|appointment|price|promotion|temujanji|tempahan|harga|promosi)\b)/iu.test(previous.content))return null;
    if(lastSlot==="timing"&&!oldGeneric&&!/(?:做|接受|护理|護理|疗程|療程|治疗|治療|\b(?:treatment|procedure|had|received|underwent|rawatan|jalani|buat)\b)/iu.test(previous.content))return null;
    // No unrelated substantive customer enquiry between anchor and answer.
    if(turns.slice(anchor+1).some(t=>t.role==="user"&&(REVIEW_QUESTION.test(t.content)||hasExplicitPriceRequest(t.content))))return null;
  }
  const related=anchor>=0?turns.slice(anchor):[];
  const facts=new Set();
  const userFacts=related.filter(t=>t.role==="user").map(t=>t.content).concat(current);
  for(const value of userFacts){
    // A question mentioning alternatives is not proof of an answered field.
    const declarative=value.split(/[\n。.!！?？，,；;]/u).filter(part=>part.trim()&&!/(?:还是|還是|或者|是否|吗|嗎|\b(?:or|whether|can i|could i|should i|boleh tak|atau)\b)/iu.test(part));
    if(declarative.some(hasKnownReviewTreatment))facts.add("type");
    if(declarative.some(v=>REVIEW_TIME_DETAIL.test(v)))facts.add("timing");
    if(declarative.some(v=>REVIEW_SYMPTOM.test(v)&&/(?:没有|沒有|没|沒|无|無|还有|還有|已经|已經|不痛|不舒服|有点|有點|\b(?:no|not|still|have|had|none|gone|tidak|tiada|masih|sudah)\b)/iu.test(v)))facts.add("symptoms");
  }
  // A specific, short answer to a prior question can provide a detail
  // outside our known vocabulary (e.g. a device brand). Do not infer that
  // a goal, uncertainty, or an unrelated reply has answered the field.
  const exchange=related.concat({role:"user",content:current});
  for(let i=1;i<exchange.length;i++){
    const a=exchange[i],q=exchange[i-1];
    if(a.role!=="user"||q.role!=="assistant"||q.pricingStaffAuthored===true||!REVIEW_QUESTION.test(q.content))continue;
    const v=a.content.trim(),slot=reviewQuestionSlot(q.content);
    if(v.length>100||REVIEW_QUESTION.test(v)||/(?:不知道|不清楚|不记得|不記得|想|只是|瘦|改善|肚腩|\b(?:not sure|don't know|want|goal|slim|improve|tak tahu|nak|kurangkan)\b)/iu.test(v))continue;
    if(slot==="symptoms"&&(/^(?:有|没有|沒有|没|沒|无|無|是|不是|yes|no|none|ada|tiada|tak ada)[。.!！\s]*$/iu.test(v)||REVIEW_SYMPTOM.test(v)))facts.add(slot);
    if(slot==="type"&&hasKnownReviewTreatment(v))facts.add(slot);
    if(slot==="timing"&&REVIEW_TIME_DETAIL.test(v))facts.add(slot);
  }
  return facts;
}
function selectClinicalClarification(category,language,context={}){
  if(category!=="clinical"||context.persisted!==true||context.structuredReview!==true)return null;
  const draft=String(context.draft||"").trim(),current=String(context.customerText||"").trim();
  if(!draft||draft.length>350||!current||/[<>{}\[\]\d]/u.test(draft)||
     require("./replyLanguageGuard").clearReplyLanguageMismatch(draft,language)||
     isActiveSafetyConcern(current)||isExplicitStaffRequest(current))return null;
  const facts=recentTreatmentReviewContext(context,current);
  if(!facts)return null;
  const lang=String(language||"").slice(0,2);
  // Token-level positive boundary: no advice, assurance, action promises or
  // arbitrary clauses can be hidden inside a question. Phrasing and order of
  // these fact-gathering terms are model-controlled, not sentence templates.
  const vocab={
    zh:/(?:请问|請問|想请问|想請問|方便|问一下|問一下|可以告诉我们|可以告訴我們|能告诉我们|能告訴我們|您|你|上个星期|上個星期|上星期|上个礼拜|上個禮拜|上礼拜|上禮拜|上周|上週|之前|先前|最近|上次|刚刚|剛剛|目前|现在|現在|做完|做过|做過|做的是|做的|做了|做|接受|进行|進行|之后|之後|以后|以後|后|後|当时|當時|在|是|的|了|哪一种|哪一種|哪种|哪種|哪一项|哪一項|哪项|哪項|哪一天|哪天|什么|甚麼|什么时候|甚麼時候|什么时间|甚麼時間|多久|几时|幾時|何时|何時|哪|一种|一種|类型|類型|种类|種類|体雕|體雕|塑形|护理|護理|疗程|療程|治疗|治療|项目|項目|手术|手術|注射|仪器|儀器|冷冻|冷凍|溶脂|射频|射頻|超声|超聲|激光|镭射|鐳射|手法|徒手|筋膜刀|筋膜放松|筋膜放鬆|刮痧|按摩|抽脂|电磁|電磁|还是|還是|或者|或|和|腹部|肚子|小腹|部位|区域|區域|还有|還有|有没有|有沒有|是否|有|感到|感觉|感覺|出现|出現|任何|一些|酸痛|疼痛|不舒服|红肿|紅腫|淤青|瘀青|不适|不適|痛|肿|腫|情况|情況|呢|呀|吗|嗎|哦|啊|一下|时间|時間|距离|距離|到|今天|以来|以來|已经|已經|持续|持續|、|，|,|\s)/gu,
    en:/\b(?:may|could|can|would|please|i|we|you|your|us|me|tell|ask|know|share|clarify|confirm|what|which|type|kind|of|the|a|an|body|sculpting|contouring|treatment|procedure|massage|injection|surgery|device|machine|equipment|that|previous|fat|freezing|cryolipolysis|radiofrequency|rf|hifu|ultrasound|laser|liposuction|botox|filler|manual|therapy|hands-on|gua|sha|scraping|myofascial|release|fascia|tool|did|do|had|have|receive|received|undergo|underwent|get|got|done|was|were|is|are|it|last|week|month|previously|recently|yesterday|today|before|after|since|when|how|long|ago|day|or|and|any|still|currently|now|experiencing|experience|feel|feeling|notice|noticed|pain|soreness|redness|swelling|bruising|discomfort|in|on|around|over|abdomen|belly|treated|area|at|time|there|been|remain|remaining|with|about)\b|[\s,]/giu,
    ms:/\b(?:boleh|saya|kami|tahu|beritahu|kongsi|apakah|apa|jenis|rawatan|badan|prosedur|urut|suntikan|pembedahan|alat|mesin|laser|rf|manual|urutan|gua|sha|yang|anda|buat|jalani|terima|minggu|lepas|lalu|sebelum|ini|baru-baru|semalam|hari|bila|berapa|lama|selepas|atau|dan|adakah|masihkah|masih|mengalami|rasa|ada|sakit|bengkak|lebam|kemerahan|ketidakselesaan|di|perut|kawasan|sekarang|tersebut|pada|sejak|masa)\b|[\s,]/giu
  }[lang];
  if(!vocab)return null;
  let clean=draft.replace(/[😊🙂🙏❤️💚]/gu,"").trim().replace(/^(?:明白了|明白哦|了解了|了解哦|understood|thank you|baik|faham)[，,。.!！]\s*/iu,"");
  // A neutral explanation of why facts are needed is not medical clearance.
  clean=clean.replace(/^(?:需要先了解(?:您|你)(?:之前|上次)?做的(?:护理|護理|疗程|療程|体雕|體雕)(?:类型|類型|种类|種類)?(?:哦|呀)?|(?:we|i) need to understand (?:the type of )?(?:your )?(?:previous treatment|procedure)(?: first)?|kami perlu memahami jenis rawatan anda dahulu)[，,。.!！]\s*/iu,"");
  const parts=clean.match(/[^。.!！?？\n]+[。.!！?？]?/gu)||[];
  if(!parts.length||parts.length>4)return null;
  const slots=new Set();let reviewCount=0;
  for(const part of parts){
    const sentence=part.trim();
    if(!sentence)continue;
    if(!REVIEW_QUESTION.test(sentence)){
      // Reuse the established strict professional-review grammar for any
      // non-question sentence, rather than permitting free-form assertions.
      if(++reviewCount>1||!selectReviewDraft("clinical",language,{...context,draft:sentence,requireContext:false}))return null;
      continue;
    }
    const q=sentence.replace(/[?？]$/u,"").trim();
    const slot=reviewQuestionSlot(q);
    if(!slot||facts.has(slot)||slots.has(slot)||q.replace(vocab,"").trim())return null;
    // Fact collection must ask about a past event or present symptom, not
    // invite the customer to choose their next treatment or self-clear.
    if(slot==="type"&&!/(?:做|接受|之前|上次|仪器|儀器|\b(?:did|had|received|underwent|got|previous|previously|device|machine|equipment|last|buat|jalani|terima|alat|mesin|lepas|lalu)\b)/iu.test(q))return null;
    if(slot==="symptoms"&&!/(?:目前|现在|現在|还有|還有|有没有|有沒有|是否有|感到|感觉|感覺|出现|出現|做完|\b(?:still|currently|now|any|experiencing|feel|feeling|notice|noticed|remain|remaining|masih|masihkah|mengalami|rasa|ada|sekarang)\b)/iu.test(q))return null;
    if(/(?:\b(?:can|could|would) you (?:do|have|receive|undergo|get) (?:a |an |the )?(?:treatment|procedure|massage|surgery|injection|laser|radiofrequency|fat freezing)\b|(?:您|你)(?:可以|能够|能夠)(?:做|接受|进行|進行)|\b(?:boleh|dapat) anda (?:buat|jalani|terima) (?:rawatan|prosedur)\b)/iu.test(q))return null;
    if(lang==="zh"&&!/(?:请问|請問|哪|什么|甚麼|还是|還是|有没有|有沒有|是否|还有|還有|吗|嗎|多久|几时|幾時|何时|何時)/u.test(q))return null;
    if(lang==="en"&&!/^(?:(?:may|could|can|would) (?:i|we|you)|what|which|when|how|do you|did you|are you|is there|have you|was there|was it)\b/iu.test(q))return null;
    if(lang==="ms"&&!/^(?:boleh|apakah|apa|jenis|bila|berapa|adakah|masihkah)\b/iu.test(q))return null;
    slots.add(slot);
  }
  return slots.size>0&&slots.size<=2?draft:null;
}

// A verification request can be model-owned without granting factual or
// clinical authority. Check the speech act and its subject, not an exact
// scripted sentence. No open-ended clauses, new quantities or dates.
const PENDING_TOPICS={
 aftercare:/(?:碰水|沾水|洗澡|冲凉|沖涼|沖花水|淋浴|\b(?:shower|bath(?:e|ing)?|get wet|mandi|kena air)\b)/iu,
 slot:/(?:剩下|只剩|空档|空檔|空位|有位|最早|最迟|最遲|最晚|时段|時段|\b(?:slot|availability|earliest|latest|remaining|kekosongan|paling awal|paling lewat)\b)/iu,
 payment:/(?:信用卡|银行卡|銀行卡|刷卡|付款|支付|\b(?:credit card|debit card|card payment|payment method|pay by|kad kredit|kad debit|cara bayaran)\b)/iu,
 parking:/(?:停车|停車|泊车|泊車|停车位|停車位|\b(?:parking|parkir|tempat letak kereta)\b)/iu
};
const pendingTopic=value=>{
 const found=Object.entries(PENDING_TOPICS).filter(([,pattern])=>pattern.test(String(value||"")));
 return found.length===1?found[0][0]:null;
};
function lowRiskPendingTopic(context={}){
 const current=String(context.customerText||"");
 if(context.confirmedClinical===true||hasClinicalMediaRisk(current)||isActiveSafetyConcern(current)||
    isExplicitStaffRequest(current)||isDefiniteAppointmentCancellation(current)||hasExplicitPriceRequest(current))return null;
 return pendingTopic(current);
}
// Controlled vocabulary for an embedded question only. This does not
// prescribe the model's salutation, wording order, or tone. Any unknown
// proposition must go through the existing professional review path.
const verificationWords={
 zh:{
   common:"是否 是不是 有没有 有沒有 能不能 可不可以 可以 能 哪些 哪个 哪個 什么 什麼 什么时候 什麼時候 几时 幾時 几点 幾點 多久 如何 怎样 怎樣 怎么 怎麼 的 了 呢 哦 呀 吗 嗎",
   aftercare:"护理 護理 疗程 療程 体验 體驗 过后 過後 之后 之後 完成 做完 后 後 需要 等 等待 才能 碰水 沾水 洗澡 冲凉 沖涼 沖花水 淋浴",
   slot:"当天 當天 还有 還有 尚有 仍有 还 還 只剩下 只 剩下 只剩 仅剩 僅剩 最早 最迟 最遲 最晚 空档 空檔 空位 有位 时段 時段 时间 時間 预约 預約 安排",
   payment:"接受 支持 使用 刷卡 信用卡 银行卡 銀行卡 付款 支付 方式",
   parking:"哪里 哪裡 停车 停車 泊车 泊車 车位 車位 停车位 停車位 附近 地点 地點"
 },
 en:{
   common:"whether if when how long soon what time which where is are do does can could there the a an it i we you your our to for of with at in on be still only any available after before",
   aftercare:"shower showering bath bathing bathe get wet water treatment session care wait waiting afterwards afterward",
   slot:"slot slots availability appointment appointments earliest latest last remaining open start times date",
   payment:"accept accepts accepted pay payment payments method methods by credit debit card cards",
   parking:"parking park space spaces nearby location"
 },
 ms:{
   common:"sama ada bila berapa lama pukul masa mana apakah apa boleh masih ada yang untuk di pada selepas sebelum perlu dengan anda kami saya",
   aftercare:"mandi kena air rawatan sesi tunggu menunggu",
   slot:"slot kekosongan paling awal lewat terakhir tinggal waktu temujanji petang pagi malam",
   payment:"bayaran bayar kad kredit debit cara kaedah terima diterima",
   parking:"parking parkir tempat letak kereta berhampiran lokasi"
 }
};
const canonicalClock=value=>String(value).normalize("NFKC").toLowerCase()
 .replace(/點/gu,"点").replace(/時/gu,"时").replace(/兩/gu,"两")
 .replace(/\./gu,"").replace(/\s+/gu,"");
const VERIFICATION_CLOCK=/(?:(?:早上|上午|下午|晚上|中午)\s*)?(?:\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?|点|點|时|時|pagi|petang|malam)(?:半)?|\d{1,2}:\d{2}|[零〇一二两兩三四五六七八九十]+\s*[点點](?:半)?)/giu;
function verificationQuestionAllowed(question,current,lang,topic){
 const words=verificationWords[lang];
 if(!words||!PENDING_TOPICS[topic].test(question))return false;
 const known=new Set([...current.matchAll(VERIFICATION_CLOCK)].map(m=>canonicalClock(m[0])));
 let unknownClock=false;
 let body=question.replace(VERIFICATION_CLOCK,match=>{
   if(topic!=="slot"||!known.has(canonicalClock(match)))unknownClock=true;
   return " ";
 }).trim().replace(/[。.!！?？]$/u,"").trim();
 if(unknownClock||!body)return false;
 // No standalone digits, dates, number words, explanations or additional
 // factual clauses. Only the vocabulary of the current logistical subject.
 const allowed=(words.common+" "+words[topic]).split(" ");
 if(lang==="zh"){
   const pattern=new RegExp(allowed.sort((a,b)=>b.length-a.length).join("|"),"gu");
   return body.replace(pattern,"").replace(/\s+/gu,"")==="";
 }
 const tokens=body.toLowerCase().split(/\s+/u);
 return tokens.length>0&&tokens.every(token=>allowed.includes(token));
}
function selectPendingVerificationDraft(category,language,context={}){
 if(context.persisted!==true||(context.structuredReview!==true&&context.modelNormalDraft!==true)||
    !["clinical","information"].includes(category))return null;
 const current=String(context.customerText||"").normalize("NFKC").trim();
 const draft=String(context.draft||"").trim();
 const topic=lowRiskPendingTopic(context);
 if(!topic||!draft||draft.length>260||(topic!=="aftercare"&&category!=="information")||
    require("./replyLanguageGuard").clearReplyLanguageMismatch(draft,language))return null;
 const lang=String(language||"zh").slice(0,2);
 const body=draft.normalize("NFKC").replace(/’/gu,"\u0027").replace(/[😊🙂🙏💚❤️～~]/gu,"").trim()
   .replace(/^(?:(?:好的|明白|了解|收到)(?:了|哦)?[，,。！]\s*|(?:okay|got it|understood|thank you|thanks|baik|faham)[,.!]\s*)/iu,"");
 const prefix={
   zh:/^(?:我|我们|我們)(?:会|會|先|来|來|可以|帮您|幫您|帮你|幫你|替您|替你)*\s*(?:(?:向|跟|请|請)(?:门店|門店|诊所|診所|团队|團隊|同事|工作人员|工作人員|中医师|中醫師|医师|醫師)(?:帮忙|幫忙|同事)?\s*)?(?:确认|確認|核实|核實|查询|查詢|问一下|問一下|了解)(?:一下)?/u,
   en:/^(?:i|we)(?:'ll| will| can) (?:first )?(?:check|confirm|ask|verify)(?: with (?:our|the) (?:clinic team|clinic|team|staff|practitioner|doctor))?\s+/iu,
   ms:/^(?:saya|kami) (?:akan|boleh) (?:semak|sahkan|tanya)(?: dengan (?:pihak pusat|pasukan klinik|staf|pengamal|doktor))?\s+/iu
 }[lang]?.exec(body);
 if(!prefix)return null;
 const question=body.slice(prefix[0].length);
 // Only an embedded question, never a statement that staff have verified
 // the information. Clock substitutions must match the whole expression.
 const interrogative={
   zh:/(?:是否|是不是|有没有|有沒有|能不能|可不可以|多久|几时|幾時|什么时候|什麼時候|几点|幾點|哪些|哪里|哪裡|还有|還有)/u,
   en:/^(?:whether|if|when|how long|what time|which|what|how soon|where)\b/iu,
   ms:/^(?:sama ada|bila|berapa lama|pukul berapa|masa mana|apakah|apa)\b/iu
 }[lang];
 return interrogative?.test(question)&&verificationQuestionAllowed(question,current,lang,topic)?draft:null;
}
// Only after a persisted review and exhausted model recovery. This is an
// acknowledgement of a real staff task, not treatment advice or availability.
function pendingReviewFailureReply(category,language,context={}){
 const topic=lowRiskPendingTopic(context);
 if(!topic)return safeReviewFailureReply(category,language,{customerText:context.customerText,confirmedClinical:context.confirmedClinical===true});
 const subjects={
   zh:{aftercare:"护理后的碰水注意事项",slot:"您询问的预约时段",payment:"您询问的付款方式",parking:"停车安排"},
   en:{aftercare:"your aftercare question about water contact",slot:"your requested appointment time",payment:"the payment method you asked about",parking:"parking arrangements"},
   ms:{aftercare:"pertanyaan penjagaan selepas rawatan",slot:"waktu temujanji yang anda tanyakan",payment:"kaedah bayaran yang anda tanyakan",parking:"tempat letak kereta"}
 };
 const lang=String(language||"zh").slice(0,2),subject=(subjects[lang]||subjects.zh)[topic];
 return lang==="en"?"I'll ask our clinic team to check "+subject+".":lang==="ms"?"Saya akan minta pihak pusat menyemak "+subject+".":"我会请门店同事确认"+subject+"哦。";
}

// Only one additional generation is requested by the caller; the correction
// never changes outcome, review category, appointment, or media authority.
async function resolveReviewAcknowledgement({category,language,context,fallback,
  regenerate,requireContext=false,requiredSafetyText=null,allowGenericFallback=true,preferNaturalWording=false}={}){
  const proof={...context,requireContext};
  // Required specialty safety/factual text remains intact; only prepend
  // the model's validated acknowledgement of the customer's concern.
  const finish=(candidate,source,validatedProof)=>{
    if(!requiredSafetyText)return {reply:candidate,source};
    const prefix=selectReviewDraft(category,language,{...validatedProof,contextOnly:true});
    return prefix?{reply:prefix+" "+requiredSafetyText,source}:null;
  };
  const direct=(!requiredSafetyText && preferNaturalWording && selectPendingVerificationDraft(category,language,proof)) || (!requiredSafetyText && selectClinicalClarification(category,language,proof)) || selectReviewDraft(category,language,proof);
  if(direct){const result=finish(direct,"model",proof);if(result)return result;}
  if(typeof regenerate==="function"&&proof.persisted===true&&proof.allowCorrection===true){
    try{
      const corrected=await regenerate();
      if(corrected?.structured===true&&corrected.outcome==="review_required"&&
          corrected.reviewType===category&&!corrected.bookingReady&&!corrected.priceQuery&&
          !corrected.packageQuery&&!corrected.serviceQuery&&!corrected.details?.appointmentScheduling&&
          !corrected.details?.appointmentPreference&&!corrected.details?.appointmentProposal){
        // A separate generation may endorse an unchanged neutral paraphrase
        // after semantic review. A newly generated draft must independently
        // ground its concern in the exact current customer text. Neither
        // path may bypass the deterministic medical/action boundary.
        const sameDraft=proof.structuredReview===true&&typeof proof.draft==="string"&&typeof corrected.text==="string"&&
          corrected.text.trim()===proof.draft.trim();
        const correctedProof={...proof,structuredReview:true,modelNormalDraft:false,draft:corrected.text,verifiedParaphrase:sameDraft};
        const reply=(!requiredSafetyText && preferNaturalWording && selectPendingVerificationDraft(category,language,correctedProof)) || (!requiredSafetyText && selectClinicalClarification(category,language,correctedProof)) || selectReviewDraft(category,language,correctedProof)||
          (!allowGenericFallback&&!requiredSafetyText&&sameDraft?independentlyCheckedNeutralReview(category,language,correctedProof):null);
        if(reply){const result=finish(reply,sameDraft?"verified_model":"corrected_model",correctedProof);if(result)return result;}
        // If all facts are known, a validated model-authored assessment
        // acknowledgement is useful even without another quotation.
        if(category==="clinical"&&!allowGenericFallback&&!requiredSafetyText){
          const neutral=selectReviewDraft(category,language,{...correctedProof,requireContext:false});
          if(neutral)return {reply:neutral,source:"corrected_neutral_model"};
        }
      }
    }catch(error){/* Fall back without clearing the durable review. */}
  }
  // A validated neutral model draft is preferable to repeating a canned review.
  if(!allowGenericFallback){
    const neutral=selectReviewDraft(category,language,{...proof,requireContext:false});
    if(neutral&&!requiredSafetyText)return {reply:neutral,source:"neutral_model"};
    if(preferNaturalWording && !requiredSafetyText && !fallback && proof.persisted===true &&
       lowRiskPendingTopic(proof)){
      return {reply:pendingReviewFailureReply(category,language,proof),source:"pending_verification_fallback"};
    }
    return {reply:requiredSafetyText||fallback||safeReviewFailureReply(category,language,{customerText:proof.customerText,confirmedClinical:proof.confirmedClinical===true}),source:requiredSafetyText||fallback?"specialty_fallback":"safe_failure_fallback"};
  }
  return {reply:fallback||recordedReviewAcknowledgement(category,language),source:"fallback"};
}
// Use only after a new review has actually been persisted.
function recordedReviewAcknowledgement(category, language="zh", context) {
  const modelDraft=selectReviewDraft(category,language,context);
  if(modelDraft)return modelDraft;
  const lang=String(language).toLowerCase().slice(0,2);
  if(category==="clinical")return lang==="en"?"Thank you for sharing. I've recorded your question for our practitioner to review. We can't determine suitability through chat.":lang==="ms"?"Terima kasih atas maklumat tersebut. Soalan anda telah direkodkan untuk semakan pengamal. Kesesuaian tidak dapat ditentukan melalui chat.":"谢谢您告诉我们哦，您的问题已记录并交由中医师进一步评估，是否适合护理需要专业确认。";
  return lang==="en"?"I've recorded your question for our centre to check 😊":lang==="ms"?"Soalan anda telah direkodkan untuk pihak pusat semak 😊":"您的问题已记录，让门店同事帮您确认一下哦 😊";
}
// Only a genuinely completed social turn permits an ambiguous "OK" or
// smile. A bare factual answer, active question, slot or payment is not closure.
function explicitSocialClosing(value){
  const text=String(value||"").trim();
  if(!text||/[?？]/u.test(text)||
    /(?:请问|請問|方便吗|方便嗎|想不想|要不要|是否|几时|幾時|几点|幾點|which|what|when|would you|can you|do you|boleh tak|bila|berapa)/iu.test(text)||
    /(?:\b(?:payment|deposit|confirm(?:ed)?|slot)\b|付款|订金|訂金|押金|已确认|已確認|\d{1,2}\s*(?:am|pm)|\d{1,2}[:：]\d{2}|\d{1,2}[/-]\d{1,2})/iu.test(text))return false;
  return /(?:祝(?:你|您)|祝福|随时(?:再)?(?:联系|找|欢迎)|隨時(?:再)?(?:聯繫|找|歡迎)|随时欢迎|隨時歡迎|有(?:过|過)来随时|有(?:过|過)來隨時|welcome (?:back|anytime)|have a (?:nice|good|great|lovely) day|take care|feel free to (?:contact|reach out|message)|selamat maju jaya|hubungi kami bila-bila)/iu.test(text);
}
// An unfinished question without punctuation is still an unfinished question.
// Do not turn a response to an open service/price/scheduling prompt into silence.
function hasOpenCustomerPrompt(value){
 const text=String(value||"").normalize("NFKC");
 // Selection requests and invitations can be open even without punctuation.
 if (/(?:\b(?:reply|respond|choose|select|pick|type|tap|click|press|indicate|tell us|tell me|send us|send me|let us know|confirm|vote)\b|\b(?:balas|jawab|pilih|tekan|taip|beritahu|sahkan|nyatakan)\b|回复|回覆|选择|選擇|选一个|選一個|点击|點擊|输入|輸入|告诉我|告訴我|告诉我们|告訴我們|确认一下|確認一下|有兴趣吗|有興趣嗎|想了解|想知道)/iu.test(text)) return true;
 if (/(?:\b(?:[a-z]|[1-9])\s*(?:or|atau|\/|\|)\s*(?:[a-z]|[1-9])\b|(?:[a-z1-9]|一|二)\s*(?:或|还是|還是|或者)\s*(?:[a-z1-9]|一|二))/iu.test(text)) return true;
 return /(?:请问|請問|方便吗|方便嗎|想不想|要不要|是否|几时|幾時|几点|幾點|哪(?:一)?(?:个|個|项|項|种|種|天|日)|什么|甚麼|\b(?:which|what|when|would you|can you|could you|do you|may i know|let me know|please (?:tell|confirm|choose|select)|boleh tak|bila|berapa|yang mana|nak tahu)\b)/iu.test(text);
}
// The model selects closure. Independent evidence only limits unsafe silence.
function canHonorNoReply({config,parsed,customerText,history=[],contact,isFirstMessage,
  keywordReason,marketingStopQuestion,bookingContext,recoveryPromptProof,urgentSafety}={}){
  if(!usesNaturalReplyAuthority(config)||parsed?.structured!==true||
     parsed.outcome!=="no_reply"||parsed.flagged||parsed.bookingReady||
     parsed.serviceQuery||parsed.priceQuery||parsed.packageQuery||
     parsed.details?.appointmentScheduling||parsed.details?.appointmentProposal||
     parsed.details?.appointmentPreference||parsed.details?.businessLocationOnly||
     isFirstMessage||contact?.needs_attention||keywordReason||marketingStopQuestion||
     urgentSafety||recoveryPromptProof||bookingContext?.appointmentAt||
     /^(?:booked|confirmed|scheduled|pending|booking_ready)$/iu.test(String(bookingContext?.status||"")))return false;
  const text=String(customerText||"").trim();
  if(!text||text.length>80||/[?？]/u.test(text)||
     hasClinicalMediaRisk(text)||isActiveSafetyConcern(text)||isExplicitStaffRequest(text)||
     checkKeywordTriggers(text)||isDefiniteAppointmentCancellation(text)||
     hasExplicitPriceRequest(text)||detectExplicitLanguagePreference(text))return false;
  const turns=Array.isArray(history)?history:[];
  const last=turns.at(-1);
  // No-reply deliberately leaves no assistant row. A second social
  // acknowledgement may follow the first one; look back through at most
  // two such user turns, never through a substantive enquiry.
  let priorIndex=turns.length-2;
  const closingAck=value=>/^(?:ok(?:ay)?|baik|好的?|嗯|thanks|thank you|谢谢|謝謝|(?:[👍👌🙏❤💚😊☺🙂😄😁😃😀🤗](?:\uFE0F|\p{Emoji_Modifier})?\s*)+)[.!。！\s]*$/iu.test(String(value||"").trim());
  while(priorIndex>=0&&turns.length-2-priorIndex<2&&turns[priorIndex]?.role==="user"&&closingAck(turns[priorIndex].content))priorIndex--;
  const previous=turns[priorIndex];
  if(last?.role!=="user"||String(last.content||"").trim()!==text||
     previous?.role!=="assistant"||previous.pricingDeliveredBotMessage!==true||
     previous.pricingStaffAuthored===true||/[?？]/u.test(String(previous.content||""))||
     hasOpenCustomerPrompt(previous.content))return false;
  const closing=explicitSocialClosing(previous.content);
  if(priorIndex!==turns.length-2&&!closing)return false;
  // A broad emoji/OK is safe only after a verified, explicit social ending.
  // Preserve the older strict acceptance boundary for all other turns.
  // Even without a question mark a prior scheduling or payment invitation
  // may make an emoji an acceptance rather than a social closing.
  if (/(?:预约|預約|安排|确认空档|確認空檔|付款|订金|訂金|押金|\b(?:book(?:ing)?|appointment|slot|payment|deposit|temujanji|janji temu|bayaran)\b)/iu.test(String(previous.content||"")))return false;
  if(closing && closingAck(text))return true;
  // Require a short social closing, not arbitrary message content. This is
  // a restrictive safety boundary, never a standalone keyword ignore rule.
  return /^(?:thanks|thank you|terima kasih|谢谢|謝謝|多谢|多謝|tq|thx)(?:\s*(?:very much|so much|很多|您|你|ya))?[.!。！\s]*$/iu.test(text);
}
// One eligibility boundary for late routine review recovery. A positive
// result is NOT clinical clearance or authorization to perform an action.
// Callers still require fresh independent Neon evidence before clearing review.
function routineReviewRecoveryEligible({config,naturalReplyAuthority,flagged,reviewRequired,reviewType,
  keywordReason,urgentSafety,marketingStopQuestion,customerText,bookingReady,channel,
  whatsappOnly=false,informationOnly=false,requireNoBooking=false}={}){
  return Boolean(flagged&&reviewRequired&&
    (!(naturalReplyAuthority||informationOnly)||reviewType==="information")&&
    !keywordReason&&!urgentSafety&&!marketingStopQuestion&&
    !isActiveSafetyConcern(customerText)&&!hasClinicalMediaRisk(customerText)&&
    !isExplicitStaffRequest(customerText)&&!isDefiniteAppointmentCancellation(customerText)&&
    (!(requireNoBooking||naturalReplyAuthority)||!bookingReady)&&
    (!whatsappOnly||channel==="whatsapp")&&
    config?.businessType==="tcm_clinic"&&
    /^neutro\s+sense\b/iu.test(String(config.businessName||config.clinicName||"")));
}
// Late recovery is text-only. Keep the actual state transition centralized
// and require affirmative evidence; pending or unknown is never clearance.
// Routine information recovery may clear a model's mistaken review only
// after the caller independently verifies the facts and fresh clinical
// evidence. Preserve a verified draft where possible; never restore an
// unchecked review draft or alter the review state here.
function selectVerifiedRoutineReply({config,answer,draft,language}={}){
  const fallback=answer?.reply;
  if(resolveAiReplyAuthorityMode(config)==="legacy" || !fallback || typeof draft!=="string" || !draft.trim())return fallback;
  const {verifyLocationDraft,verifyBusinessHoursDraft}=require("./verifiedPricingBusinessFacts");
  if(answer.kind==="verified_location")return verifyLocationDraft(draft,answer,{allowNeutralCourtesy:true})==="verified_address_only"?draft:fallback;
  if(answer.kind==="verified_hours")return verifyBusinessHoursDraft(draft,answer,{allowNeutralCourtesy:true})?draft:fallback;
  if(require("./replyLanguageGuard").clearReplyLanguageMismatch(draft,language))return fallback;
  return require("./verifiedSpecialReply").verifiedRoutineEquivalent(draft,fallback,language)?draft:fallback;
}
// Recover only a complete, independently configured administrative answer
// after a late language error. Never recover a rejected model draft, new
// price authorization, booking confirmation, marketing action or clinical claim.
function recoverVerifiedRoutineLanguageReply({config,customerText,language,flagged,bookingReady,
  keywordReason,urgentSafety,marketingStopQuestion,fixedAdFirstReply,allowMixedPrice=false,
  approvedPricingDecision=null,conversationHistory=[],now=Date.now()}={}){
  if(resolveAiReplyAuthorityMode(config)==="legacy"||flagged||bookingReady||keywordReason||
    urgentSafety||marketingStopQuestion||fixedAdFirstReply||
    isActiveSafetyConcern(customerText)||hasClinicalMediaRisk(customerText)||
    isExplicitStaffRequest(customerText)||isDefiniteAppointmentCancellation(customerText))return null;
  const {confirmedSingleBranchLocationAnswer,confirmedBusinessHoursAnswer,isBusinessLocationQuestion,singleBranchLocationFacts,appendRequestedBusinessFacts}=require("./verifiedPricingBusinessFacts");
  const answer=confirmedSingleBranchLocationAnswer({customerText,branches:config.branches,
    language,resolvedLanguage:language,omitInvitation:true})||
    confirmedBusinessHoursAnswer({customerText,hours:config.hours,language});
  const mismatch=require("./replyLanguageGuard").clearReplyLanguageMismatch;
  if(answer)return !mismatch(answer.reply,language)?answer:null;
  // Only rebuild mixed pricing/location answers from configured facts, never
  // from a rejected translation. Any unresolved price still needs review.
  if(!allowMixedPrice||!isBusinessLocationQuestion(customerText)||!hasExplicitPriceRequest(customerText)||
      !singleBranchLocationFacts(config.branches,language)||approvedPricingDecision?.clinicalHistory)return null;
  let quote=null;
  const {approvedPackagePricesCurrent,finalApprovedQuoteStatus}=require("./finalPricingMediaAuthority");
  const promotions=config.promotions||[],services=config.services||[],serviceAliases=config.serviceAliases||[];
  if(approvedPricingDecision?.prices?.length && ["price","package_options"].includes(approvedPricingDecision.type)&&
      approvedPackagePricesCurrent(approvedPricingDecision,promotions,now)){
    const {ensureVerifiedPriceReply}=require("./verifiedPriceReply");
    const candidate=ensureVerifiedPriceReply({customerText,reply:approvedPricingDecision.treatment,
      treatment:approvedPricingDecision.treatment,pricingDecision:approvedPricingDecision,priceRequested:true,priceOnlyResponse:true,
      promotions,services,serviceAliases,resultMedia:config.resultMedia||[],conversationHistory,language,aiFirstReplyAuthority:true,now}).reply;
    if(finalApprovedQuoteStatus(candidate,approvedPricingDecision,{promotions,services,serviceAliases,now})==="quoted")quote=candidate;
  }
  const base=quote||(language==="ms"?"Harga semasa perlu disahkan oleh pihak pusat.":language==="en"?"The current price needs to be confirmed by the clinic.":"目前的收费需要由门店确认。");
  const combined=appendRequestedBusinessFacts({customerText,reply:base,branches:config.branches,hours:config.hours,language});
  const verifiedQuote=Boolean(quote && finalApprovedQuoteStatus(combined,approvedPricingDecision,{promotions,services,serviceAliases,now})==="quoted");
  // Verify the entire reconstructed reply too, not only the price paragraph.
  const finalReply=quote&&!verifiedQuote?appendRequestedBusinessFacts({customerText,reply:language==="ms"?"Harga semasa perlu disahkan oleh pihak pusat.":language==="en"?"The current price needs to be confirmed by the clinic.":"目前的收费需要由门店确认。",branches:config.branches,hours:config.hours,language}):combined;
  return !mismatch(finalReply,language)?{kind:"verified_mixed_price_location",reply:finalReply,needsReview:!verifiedQuote,verifiedQuote}:null;
}
function routineReviewTextOnlyState(evidence,reply){
  if(evidence?.pendingClinicalReview!==false||typeof reply!=="string"||!reply.trim())return null;
  return {reply,flagged:false,reviewRequired:false,reviewType:null,bookingReady:false,
    serviceQuery:false,serviceQuerySource:null,priceQuery:false,packageQuery:false,
    details:null,clinicalAcknowledgement:null,reviewContinuationTextOnly:true};
}
function createReplyOverrideAudit(log=console.info) {
  const reasons=new Set(), suppressed=new Set();
  return {
    suppressed(reason){suppressed.add(reason);},
    change(reason,before,after){if(typeof before==="string"&&typeof after==="string"&&before!==after)reasons.add(reason);return after;},
    note(reason){reasons.add(reason);},
    flush({contactId,inboundId,original,final,outcome}={}){
      const changed=typeof original==="string"&&typeof final==="string"?original!==final:null;
      if(!reasons.size&&!suppressed.size&&!changed)return;
      if(!reasons.size&&changed)reasons.add("unattributed");
      log("[Reply authority] "+JSON.stringify({contactId,inboundId,reasons:[...reasons],...(suppressed.size?{suppressed:[...suppressed]}:{}),changed,outcome}));
    }
  };
}
// Reuse a confirmed clinical-review veto only for this inbound turn.
// Never cache clearance or an unavailable read.
function createClinicalReviewEvidenceReader(read,{reuseVeto=false}={}){
  let pending=null;
  return async()=>{
    if(reuseVeto&&pending)return pending;
    const evidence=await read();
    if(reuseVeto&&evidence?.pendingClinicalReview===true)pending=evidence;
    return evidence;
  };
}
// Model intent changes sales eligibility only. It cannot change consent,
 // ownership, appointments or delivery permission. Source evidence is the
 // exact current inbound, and reopened interest must be a real new enquiry.
const {isDistanceOnlyTurn}=require("./neutroRemoteLeadContext");
function salesFollowUpIntent({config,parsed,customerText,keywordReason,urgentSafety,marketingStopQuestion,verifiedReopen=false}={}){
  if(!usesNaturalReplyAuthority(config)||parsed?.structured!==true||parsed.flagged||
    parsed.reviewRequired||parsed.languageCorrectionFailed||
    !["normal","no_reply"].includes(parsed.outcome)||keywordReason||urgentSafety||marketingStopQuestion)return null;
  const text=String(customerText||"").trim();
  const intent=parsed.details?.salesFollowUpIntent;
  if(!text||text.length>500||parsed.details?.salesFollowUpEvidence!==text||
    hasClinicalMediaRisk(text)||isActiveSafetyConcern(text)||isExplicitStaffRequest(text)||
    isDefiniteAppointmentCancellation(text)||detectExplicitLanguagePreference(text))return null;
  if(intent==="declined"||intent==="deferred"){
    if(parsed.serviceQuery||parsed.priceQuery||parsed.packageQuery||parsed.bookingReady||
      parsed.details?.appointmentScheduling||/[?？]/u.test(text))return null;
    if(isDistanceOnlyTurn(text))return null;
    // Acknowledgements are not independent evidence of a decline.
    if(/^(?:ok(?:ay)?|yes|no|can|sure|thanks|thank you|好的?|嗯|可以|谢谢|謝謝|boleh|baik|ya|[\p{Extended_Pictographic}\uFE0F\u200D\s]+)[.!。！\s]*$/iu.test(text))return null;
    return intent;
  }
  if(intent==="reopened"&&verifiedReopen&&(parsed.serviceQuery||parsed.priceQuery||parsed.packageQuery))return intent;
  return null;
}
const SALES_STATE_INSERT_SQL=`
  INSERT INTO lead_activities(lead_id,activity_type,description,actor,metadata)
  SELECT lead.id,'updated','Customer sales follow-up preference recorded.','Automation',
    jsonb_build_object('outcome','customer_sales_followup_state','inboundMessageId',inbound.id,'state',$4::text)
  FROM messages inbound
  JOIN LATERAL (SELECT l.id,l.created_at FROM leads l WHERE l.contact_id=inbound.contact_id
    AND l.is_closed=false ORDER BY l.created_at DESC,l.id DESC LIMIT 1) lead ON true
  WHERE inbound.id=$2 AND inbound.contact_id=$1 AND inbound.role='user'
    AND BTRIM(inbound.content)=BTRIM($3)
    AND inbound.whatsapp_customer_mutation IS NULL AND inbound.is_forwarded IS DISTINCT FROM TRUE
    AND inbound.created_at>=lead.created_at-INTERVAL '30 minutes'
    AND NOT EXISTS(SELECT 1 FROM lead_activities existing WHERE existing.lead_id=lead.id
      AND existing.metadata->>'outcome'='customer_sales_followup_state' AND existing.metadata->>'inboundMessageId'=inbound.id::text)
    AND $4::text IN ('declined','deferred','reopened')
  RETURNING id`;
async function persistSalesFollowUpIntent({contactId,inboundId,customerText,intent,requestedCallbackDate=null,database}={}){
  if(!["declined","deferred","reopened"].includes(intent)||
    ![contactId,inboundId].every(id=>Number.isSafeInteger(Number(id))&&Number(id)>0))return false;
  const db=database||require("../db/db").pool;
  const client=await db.connect();
  try{
    await client.query("BEGIN");
    await require("../db/conversationLock").lockConversation(client,contactId);
    const callback=intent==="deferred" && /^20\d{2}-\d{2}-\d{2}$/u.test(String(requestedCallbackDate||""));
    const sql=callback?SALES_STATE_INSERT_SQL.replace(
      "'state',$4::text)","'state',$4::text,'requestedCallbackDate',$5::text)"
    ).replace("Customer sales follow-up preference recorded.","Customer requested a personal callback. See requested date in activity metadata."):SALES_STATE_INSERT_SQL;
    const result=await client.query(sql,[contactId,inboundId,String(customerText).trim(),intent,...(callback?[requestedCallbackDate]:[])]);
    await client.query("COMMIT");
    return Boolean(result.rows?.length);
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{client.release();}
}
module.exports={recoverVerifiedRoutineLanguageReply,selectVerifiedRoutineReply,resolveAiReplyAuthorityMode,suppressConversationalRewrite,deferAssessmentPricingRewrite,salesFollowUpIntent,persistSalesFollowUpIntent,SALES_STATE_INSERT_SQL,routineReviewTextOnlyState,routineReviewRecoveryEligible,usesNaturalReplyAuthority,recordedReviewAcknowledgement,safeReviewFailureReply,pendingReviewFailureReply,selectReviewDraft,selectPendingVerificationDraft,resolveReviewAcknowledgement,canHonorNoReply,createReplyOverrideAudit,createClinicalReviewEvidenceReader};
