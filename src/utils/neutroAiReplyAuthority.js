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
// A clinical review can collect a fact without assuming a diagnosis.
// Only explicit current-turn evidence and a bounded, customer-authored
// clarification exchange count. Never treat a clinician mention or an
// assistant's question as evidence that a medical fact has been answered.
const REVIEW_MASS = /(?:肌瘤|肌腺瘤|血瘤|肿瘤|腫瘤|肿块|腫塊|结节|結節|\b(?:fibroids?|tumou?rs?|lumps?|nodules?|cysts?)\b)/iu;
const REVIEW_GENERAL_CASE = /(?:假如|假设|假設|如果|只是问问|只是問問|只是想了解|一般情况|一般情況|\b(?:hypothetical|just asking|asking generally|in general|suppose|what if|if (?:i|someone|a woman|a person) (?:had|have|has|were)|sekadar bertanya|cuma bertanya|kalau|jika|andaikan)\b)/iu;
const REVIEW_DENIED_MASS = /(?:没有|沒有|并无|並無|无|無|没患|沒患|不是|未确诊|未確診|不确定|不確定|怀疑|懷疑).{0,8}(?:肌瘤|肌腺瘤|血瘤|肿瘤|腫瘤|肿块|腫塊|结节|結節)|\b(?:no|not (?:a|having|diagnosed with)|(?:do not|don't|does not|doesn't|did not|didn't) have|never had|unsure (?:if|whether)|not sure (?:if|whether)|(?:do not|don't) know (?:if|whether)|possible|suspected|tiada|tidak (?:ada|menghidap|pasti)|tak (?:ada|pasti)|bukan|disyaki)\b.{0,30}\b(?:fibroids?|tumou?rs?|lumps?|nodules?|cysts?)\b/iu;
const REVIEW_SIZE_MEASURE = /(?:\d+(?:[.,]\d+)?\s*(?:cm|mm|厘米|公分|毫米)|[一二两兩三四五六七八九十半]+(?:点[一二三四五六七八九十]+)?\s*(?:厘米|公分|毫米))/iu;
const REVIEW_SIZE_UNKNOWN = /^(?:不知道|不清楚|不记得|不記得|不确定|不確定|没量过|沒量過|not sure|unknown|i (?:do not|don't) know|no idea|tak tahu|tidak tahu|tak pasti|tidak pasti)[.。!\s]*$/iu;
const REVIEW_DOCTOR_ANSWER = /(?:已经|已經|曾经|曾經|有|刚|剛|没有|沒有|还没|還沒|没|沒|未)(?:去|看过|看過|看|让|讓|给|給)?(?:妇科|婦科)?(?:医生|醫生)(?:评估|評估|检查|檢查|看过|看過)?|(?:医生|醫生)(?:说|說|检查|檢查|评估|評估|确认|確認)(?:过|過|了)?|\b(?:have|has|had|haven't|hasn't|hadn't|never|already|not yet|did|didn't|sudah|belum|pernah|tidak pernah)\b.{0,25}\b(?:seen|consulted|visited|assessed|checked|jumpa|berjumpa|dinilai|diperiksa)\b.{0,25}\b(?:doctor|doktor|gynaecologist|gynecologist)\b|\b(?:doctor|doktor|gynaecologist|gynecologist)\b.{0,25}\b(?:said|confirmed|assessed|checked|kata|mengesahkan|menilai|memeriksa)\b/iu;
function groundedClinicalFactQuestion(sentence,lang,context,current){
  if(!hasClinicalMediaRisk(current)||isActiveSafetyConcern(current)||isExplicitStaffRequest(current)||
     REVIEW_GENERAL_CASE.test(current)||REVIEW_DENIED_MASS.test(current))return false;
  const value=String(sentence||"").trim();
  const size={
    zh:/^(?:如果知道的话[，,]\s*)?(?:想)?(?:请问|請問)?(?:如果知道的话[，,]\s*)?(?:目前|现在|現在)?\s*([\p{Script=Han}]{2,10}?)\s*(?:的)?(?:大约|大約|大概)?(?:有多大|多大|大小是多少)(?:呢|吗|嗎|呀)?$/u,
    en:/^(?:(?:may i ask|could you share|could you tell us) )?(?:(?:what is the (?:approximate )?size of|how (?:large|big) (?:is|are)) (?:the )?([\p{L} -]{2,45}?))(?:,? if known)?$/iu,
    ms:/^(?:boleh saya tahu )?(?:berapa (?:anggaran )?saiz|sebesar mana) ([\p{L} -]{2,45}?)(?:,? jika diketahui)?$/iu
  }[lang]?.exec(value);
  const doctor={
    zh:/^(?:想)?(?:请问|請問)?(?:目前|现在|現在|之前)?(?:是否|有没有|有沒有|有)?(?:让|讓|给|給)?(?:妇科|婦科)?(?:医生|醫生)(?:评估|評估|检查|檢查)(?:过|過)?(?:呢|吗|嗎|呀)?$/u,
    en:/^(?:has (?:a|the) doctor assessed (?:this|the condition)|has (?:this|the condition) been assessed by (?:a|the) doctor)(?: yet)?$/iu,
    ms:/^(?:adakah keadaan ini sudah dinilai oleh doktor|sudahkah doktor menilai keadaan ini)$/iu
  }[lang]?.test(value);
  const normalize=v=>String(v||"").normalize("NFKC").toLowerCase();
  const recent=(Array.isArray(context.history)?context.history:[]).slice(-8).filter(t=>typeof t?.content==="string");
  if(recent.at(-1)?.role==="user"&&normalize(recent.at(-1).content).trim()===normalize(current).trim())recent.pop();
  const questionText=v=>/[?？]|(?:请问|請問|想问|想問|\b(?:what|which|how|can i|could i|should i|berapa|adakah|boleh saya)\b)/iu.test(v);
  const topic=size?normalize(size[1]).trim():null;
  const sameTopic=v=>topic&&normalize(v).includes(topic);
  // A general suitability enquiry does not disclose personal history.
  // Only an explicitly conditional, impersonal size question is allowed.
  const disclosed=/(?:我|本人|妈妈|媽媽|母亲|母親|家人|朋友)(?:现在|之前|目前|已经|已經)?(?:有|患有|查出|检查出|檢查出)(?:子宫|子宮|乳房|乳腺)?(?:肌瘤|肌腺瘤|血瘤|肿瘤|腫瘤|肿块|腫塊|结节|結節)|^(?:有|患有|查出|检查出|檢查出)(?:子宫|子宮|乳房|乳腺)?(?:肌瘤|肌腺瘤|血瘤|肿瘤|腫瘤|肿块|腫塊|结节|結節)(?!的)|\b(?:i|my (?:mother|mum|mom|wife|sister|friend)|she|he) (?:have|has|was diagnosed with|have been diagnosed with) (?:a |an |some )?(?:uterine |breast )?(?:fibroids?|tumou?rs?|lumps?|nodules?|cysts?)\b|\b(?:saya|ibu saya|isteri saya|dia) (?:ada|menghidap) (?:fibroids?|tumou?rs?|lumps?|nodules?|cysts?)\b|^ada (?:fibroids?|tumou?rs?|lumps?|nodules?|cysts?)\b/iu.test(current)&&
    !/(?:的(?:女士|女性|人|患者|顾客|顧客)|\b(?:women|people|patients|customers) with\b|\bwanita (?:yang |dengan )?(?:ada|menghidap)\b)/iu.test(current);
  const conditional=/(?:如果知道的话|\bif known\b|\bjika diketahui\b)/iu.test(value);
  if(size){
    if(!hasClinicalMediaRisk(topic)||!REVIEW_MASS.test(topic)||!sameTopic(current)||(!disclosed&&!conditional))return false;
    if(REVIEW_SIZE_MEASURE.test(current)||recent.some(t=>t.role==="user"&&sameTopic(t.content)&&!questionText(t.content)&&!REVIEW_DENIED_MASS.test(t.content)&&REVIEW_SIZE_MEASURE.test(t.content)))return false;
    // A bare measurement or "not sure" counts only after a matching size
    // question, not a measurement or uncertainty about some other subject.
    for(let i=1;i<recent.length;i++){
      const q=recent[i-1],a=recent[i];
      if(q.role==="assistant"&&a.role==="user"&&sameTopic(q.content)&&/(?:多大|大小|saiz|\bsize\b|\bhow (?:large|big)\b)/iu.test(q.content)&&
         !questionText(a.content)&&(REVIEW_SIZE_MEASURE.test(a.content)||REVIEW_SIZE_UNKNOWN.test(a.content.trim())))return false;
    }
    return true;
  }
  if(doctor){
    if(!disclosed)return false;
    const mass=normalize(current.match(REVIEW_MASS)?.[0]);
    if(REVIEW_DOCTOR_ANSWER.test(current)||recent.some(t=>t.role==="user"&&mass&&normalize(t.content).includes(mass)&&!questionText(t.content)&&REVIEW_DOCTOR_ANSWER.test(t.content)))return false;
    for(let i=1;i<recent.length;i++){
      const q=recent[i-1],a=recent[i];
      if(q.role==="assistant"&&a.role==="user"&&REVIEW_DOCTOR_ANSWER.test(q.content)&&questionText(q.content)&&
         !questionText(a.content)&&(REVIEW_DOCTOR_ANSWER.test(a.content)||/^(?:yes|no|not yet|有|没有|沒有|还没|還沒|是|不是|sudah|belum|ya|tidak)[.。!\s]*$/iu.test(a.content.trim())))return false;
    }
    return true;
  }
  return false;
}
// Substitute only an exact configured service name/alias in the suitability
// slot of a complete assessment sentence. The original wording is sent,
// never the normalized copy. No new factual or medical claim is authorized.
function groundedClinicalAssessmentSentence(sentence,lang,context,current,grammar){
  const slot={
    zh:/^(.*?评估是否适合)(.+?)([哦呀]?)$/u,
    en:/^(.*?\b(?:assess|confirm|advise) whether )(.+?)( is suitable(?: before (?:treatment|proceeding))?)$/iu,
    ms:/^(kesesuaian )(.+?)( perlu dinilai oleh (?:doktor|pengamal TCM) terlebih dahulu)$/iu
  }[lang]?.exec(sentence);
  if(!slot)return false;
  const {serviceCandidates,strongServiceMatchesInText,normalizeComparable}=require("./conversationPromptContext");
  const candidates=serviceCandidates(context.services,context.serviceAliases);
  const term=String(slot[2]).normalize("NFKC").toLowerCase().trim();
  const exact=candidates.filter(c=>c.terms.some(t=>t.value.normalize("NFKC").toLowerCase().trim()===term));
  if(exact.length!==1)return false;
  const name=exact[0].name;
  const matches=strongServiceMatchesInText(current,candidates);
  const prior=(Array.isArray(context.history)?context.history:[]).slice(-8).filter(t=>t?.role==="user"&&normalizeComparable(t.content)!==normalizeComparable(current)).at(-1);
  const evidence=matches.length?matches:strongServiceMatchesInText(prior?.content||"",candidates);
  if(evidence.length!==1||evidence[0]!==name)return false;
  return grammar.test(slot[1]+({zh:"护理",en:"the treatment",ms:"individu"}[lang])+slot[3]);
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
    en:/^(?:(?:individual|personal) suitability (?:needs to|must) be assessed by (?:a|the|our) (?:doctor|practitioner|healthcare professional)(?: first)?|(?:before (?:treatment|proceeding),? )?(?:our|the|your) (?:TCM )?(?:practitioner|doctor|medical team|healthcare provider) (?:will need to|needs? to|must|should) (?:review (?:your concern|this|the concern)|assess (?:your situation|your concern|this|whether (?:the|this) treatment is suitable)|confirm whether (?:the|this) treatment is suitable|advise (?:on suitability|whether (?:the|this) treatment is suitable))(?: first| before (?:treatment|proceeding))?|(?:we|i) (?:cannot|can't|are unable to) (?:confirm|determine|assess) (?:treatment suitability|whether (?:the|this) treatment is suitable) (?:through|over|via) chat|(?:(?:i|we) (?:will|can)|(?:i|we)\u0027ll) (?:flag|highlight|share|pass on) (?:your concern|this concern|this information|this) (?:to|with|for) (?:our|the) (?:practitioner|clinic team)(?: to review| for (?:assessment|review))?)$/iu,
    zh:/^(?:(?:需要|还是需要|還是需要)先(?:让|讓|由)中医师(?:了解(?:具体|具體)?情况|了解(?:具体|具體)?情況)[，,]?(?:再)?评估是否适合(?:这项)?护理|是否适合护理仍需由中医师评估|是否適合護理仍需由中醫師評估|需要先由您的医生评估是否适合护理|需要先由您的醫生評估是否適合護理|我会将您的顾虑交给中医师评估|我會將您的顧慮交給中醫師評估|无法通过聊天确认是否适合护理|無法透過聊天確認是否適合護理|是否适合这项护理需要医生先评估|是否適合這項護理需要醫生先評估|我会把您的顾虑转达给中医师评估|我會把您的顧慮轉達給中醫師評估|我会请中医师先评估您的情况|我會請中醫師先評估您的情況|中医师需要先评估您的情况|中醫師需要先評估您的情況)(?:哦|呀)?$/u,
    ms:/^(?:kesesuaian individu perlu dinilai oleh (?:doktor|pengamal TCM) terlebih dahulu|pengamal kami perlu menilai keadaan anda|doktor anda perlu mengesahkan kesesuaian rawatan sebelum diteruskan|kami tidak dapat mengesahkan kesesuaian rawatan melalui chat|saya akan maklumkan kebimbangan anda kepada pengamal kami|kesesuaian rawatan perlu dinilai oleh doktor anda terlebih dahulu|saya akan sampaikan kebimbangan anda kepada pengamal kami|pengamal kami perlu menilai keadaan anda terlebih dahulu|kami akan rujuk perkara ini kepada pengamal kami untuk penilaian)$/iu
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
      if(++questions>1)return null;
      if(category==="clinical"&&groundedClinicalFactQuestion(sentence,lang,context,current)){
        contextual=true;continue;
      }
      if(context.verifiedParaphrase!==true||!clarify[lang].test(sentence))return null;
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
    if((category==="clinical"?clinical:information)[lang].test(sentence)||
       (category==="clinical"&&groundedClinicalAssessmentSentence(sentence,lang,context,current,clinical[lang]))){review=true;continue;}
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
function independentlyCheckedNeutralReview(category,language,context={},routineWording=false){
  const correctedInformation=category==="information"&&context.correctedInformation===true;
  if(context.persisted!==true||context.structuredReview!==true||(!routineWording&&context.verifiedParaphrase!==true))return null;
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
  // For a semantically corrected information reply, uncertainty itself is
  // enough; do not require the model to repeat a staff-check sentence.
  // This is a broad uncertainty boundary, not a customer-intent or sentence template.
  const expressesUncertainty=correctedInformation&&/(?:\b(?:not sure|uncertain|don't know|do not know|cannot confirm|can't confirm|unable to confirm|don't have|do not have|not verified|not yet verified|inaccurate|mislead\w*|unverified|tidak pasti|belum pasti|tidak tahu|tidak tepat|belum disahkan|tidak dapat mengesahkan|tak pasti)\b|不确定|不確定|不清楚|还不清楚|還不清楚|无法确认|無法確認|未核实|未核實|还没确认|還沒確認|不准确|不準確|误导|誤導)/iu.test(draft);
  if((!hasReview&&!expressesUncertainty)||/^(?:yes|sure|ya|boleh|可以|当然|當然)[\s,，。!！:：]/iu.test(draft))return null;
  if(lang==="zh"&&/(?:你|您)(?:有|患|得了|适合|適合|应该|應該|必须|必須|需要做)/u.test(draft))return null;
  if(/\b(?:you (?:have|had|should|must|need to)|your (?:condition|symptoms?) (?:is|are)|anda (?:menghidap|mempunyai|sesuai|perlu menjalani))\b/iu.test(draft)||(!correctedInformation&&/\byou are\b/iu.test(draft)))return null;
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

// The existing correction call is the semantic check for ordinary unknown
// facts. No language-specific sentence grammar or topic vocabulary. Do not
// extend this relaxation to genuine clinical suitability or treatment advice.
function routineUnknownReview(category,context={}){
  const current=String(context.customerText||"");
  return context.persisted===true&&context.confirmedClinical!==true&&
    !hasClinicalMediaRisk(current)&&!isActiveSafetyConcern(current)&&
    !isExplicitStaffRequest(current)&&!isDefiniteAppointmentCancellation(current)&&
    !hasExplicitPriceRequest(current)&&
    (category==="information"||(category==="clinical"&&
      /(?:碰水|沾水|洗澡|冲凉|沖涼|沖花水|淋浴|\b(?:shower|bath|mandi|get wet|kena air)\b)/iu.test(current)));
}
function selectRoutineReviewWording(category,language,context={}){
  if(!routineUnknownReview(category,context)||
     (context.structuredReview!==true&&context.modelNormalDraft!==true))return null;
  const draft=String(context.draft||"").trim();
  const current=String(context.customerText||"").normalize("NFKC");
  // The correction must acknowledge a pending check, not supply a fact.
  // Reuse the existing independently checked neutral-review validator and
  // ordinary pricing, medical and booking boundaries. Exact quoted clock
  // expressions are the only numeric exception; no conversion or new date.
  const clocks=/(?:(?:早上|上午|下午|晚上|中午)\s*)?(?:\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?|点|點|时|時|pagi|petang|malam)(?:半)?|\d{1,2}:\d{2}|[一二两兩三四五六七八九十]+\s*[点點](?:半)?)/giu;
  const canonical=v=>v.normalize("NFKC").toLowerCase().replace(/點/gu,"点").replace(/時/gu,"时").replace(/[.\s]/gu,"");
  const known=new Set([...current.matchAll(clocks)].map(m=>canonical(m[0])));
  let invented=false;
  const masked=draft.replace(clocks,v=>{if(!known.has(canonical(v)))invented=true;return " ";});
  if(invented||!draft||draft.length>350||/\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*(?:am|pm|hours?|minutes?)\b/iu.test(masked)||
     /(?:[零一二两兩三四五六七八九十百半]+\s*(?:个|個)?(?:小时|小時|分钟|分鐘|天)|\b(?:eliminates? toxins|detoxif\w*|heals?|treats?|removes? fat)\b|治好|排毒|治愈|治癒|可以直接|然后|然後|而且|\b(?:and then|so you can)\b)/iu.test(masked)||
     require("./appointmentHoursGuard").claimsConfirmedAppointment(draft)||
     require("./appointmentHoursGuard").unsupportedSlotLimitClaim(draft,current)||
     !require("./verifiedPriceReply").isSafeUnquotedReply(draft))return null;
  // A correction is only authorized to word a persisted staff task.
  // Preserve the exact model text, not the temporary masked copy.
  const checked={...context,draft:masked.replace(/(?:预约|預約|\b(?:appointment|temujanji)\b)/giu," "),structuredReview:true};
  return (independentlyCheckedNeutralReview("information",language,checked,true)||
    (category==="clinical"&&independentlyCheckedNeutralReview("clinical",language,checked,true)))?draft:null;
}

// Only one additional generation is requested by the caller; the correction
// never changes outcome, review category, appointment, or media authority.
async function resolveReviewAcknowledgement({category,language,context,fallback,
  regenerate,requireContext=false,requiredSafetyText=null,allowGenericFallback=true,preferNaturalWording=false,modelWordingOnly=false}={}){
  const proof={...context,requireContext};
  // Required specialty safety/factual text remains intact; only prepend
  // the model's validated acknowledgement of the customer's concern.
  const finish=(candidate,source,validatedProof)=>{
    if(!requiredSafetyText)return {reply:candidate,source};
    const prefix=selectReviewDraft(category,language,{...validatedProof,contextOnly:true});
    return prefix?{reply:prefix+" "+requiredSafetyText,source}:null;
  };
  const direct=(!requiredSafetyText && (selectClinicalClarification(category,language,proof)||
    (preferNaturalWording?selectRoutineReviewWording(category,language,proof):null))) || selectReviewDraft(category,language,proof);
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
        const correctedProof={...proof,structuredReview:true,modelNormalDraft:false,draft:corrected.text,verifiedParaphrase:sameDraft,correctedInformation:category==="information"};
        const reply=(!requiredSafetyText && selectClinicalClarification(category,language,correctedProof)) || selectReviewDraft(category,language,correctedProof)||
          (!requiredSafetyText&&preferNaturalWording?selectRoutineReviewWording(category,language,correctedProof):null)||
          (!allowGenericFallback&&!requiredSafetyText&&sameDraft?independentlyCheckedNeutralReview(category,language,{...correctedProof,correctedInformation:false}):null);
        if(reply){const result=finish(reply,sameDraft?"verified_model":"corrected_model",correctedProof);if(result)return result;}
        // A safe model-authored acknowledgement is preferable to canned text,
        // even when there is no additional concern to quote.
        if(!allowGenericFallback&&!requiredSafetyText){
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
    // In model-owned mode, keep the durable review for staff rather than
    // injecting an ordinary scripted acknowledgement after validation fails.
    // Explicitly required clinical guidance and verified specialty facts stay.
    if(modelWordingOnly && !requiredSafetyText && !fallback)
      return {reply:null,source:"staff_review_no_safe_model"};
    return {reply:requiredSafetyText||fallback||safeReviewFailureReply(preferNaturalWording&&routineUnknownReview(category,proof)?"information":category,language,{customerText:proof.customerText,confirmedClinical:proof.confirmedClinical===true}),source:requiredSafetyText||fallback?"specialty_fallback":"safe_failure_fallback"};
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
  return /(?:祝(?:你|您)|祝福|随时(?:再)?(?:联系|找|欢迎)|隨時(?:再)?(?:聯繫|找|歡迎)|随时欢迎|隨時歡迎|有(?:过|過)来随时|有(?:过|過)來隨時|welcome (?:back|anytime)|have a (?:nice|good|great|lovely) day|take care|feel free to (?:contact|reach out|message|drop (?:us|me) a (?:message|line))|selamat maju jaya|hubungi kami bila-bila)/iu.test(text);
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
  keywordReason,marketingStopQuestion,bookingContext,recoveryPromptProof,urgentSafety,afterWordingFailure=false}={}){
  if(!usesNaturalReplyAuthority(config)||parsed?.structured!==true||
     parsed.outcome!==(afterWordingFailure?"normal":"no_reply")||parsed.flagged||parsed.reviewRequired||parsed.bookingReady||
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
  // A failed optional response is not a new model no_reply decision. Only
  // a delivered explicit social ending plus an acknowledgement qualifies.
  if(afterWordingFailure)return false;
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
  if(answer.kind==="verified_location")return verifyLocationDraft(draft,answer,{allowNeutralCourtesy:true,allowNeutralFollowUp:true})==="verified_address_only"?draft:fallback;
  if(answer.kind==="verified_hours")return verifyBusinessHoursDraft(draft,answer,{allowNeutralCourtesy:true,allowNeutralFollowUp:true})?draft:fallback;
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
  const reasons=new Set(), textChanges=new Set(), suppressed=new Set(), generatedReplies=new Set();
  let modelCalls=0,acceptedModelReply=null;
  return {
    // Track actual provider-authored text for this inbound only, before
    // downstream formatters mutate it. No rejected draft is restored here.
    modelText(value){if(typeof value==="string"&&value.trim())acceptedModelReply=value.trim();},
    acceptGeneratedText(value){
      if(typeof value==="string"&&generatedReplies.has(value.trim()))acceptedModelReply=value.trim();
    },
    modelAuthored(value){return typeof value==="string"&&acceptedModelReply===value.trim();},
    wrapModel(getReply,parseReply,{maxCalls=Infinity}={}){
      return async(...args)=>{
        if(modelCalls>=maxCalls){
          const error=new Error("Shared reply correction budget exhausted");
          error.code="AI_REPLY_CORRECTION_LIMIT";
          throw error;
        }
        modelCalls++;
        // Generation alone is not approval. Track provenance separately;
        // only an explicitly accepted current candidate may be delivered.
        const raw=await getReply(...args);
        const parsed=parseReply(raw);
        if(parsed?.structured===true&&typeof parsed.text==="string"&&parsed.text.trim())
          generatedReplies.add(parsed.text.trim());
        return raw;
      };
    },
    modelCallCount(){return modelCalls;},
    correctionReasons(){return [...reasons];},
    textChangeReasons(){return [...textChanges];},
    suppressed(reason){suppressed.add(reason);},
    change(reason,before,after){if(typeof before==="string"&&typeof after==="string"&&before!==after){reasons.add(reason);textChanges.add(reason);}return after;},
    note(reason){reasons.add(reason);},
    flush({contactId,inboundId,original,final,outcome}={}){
      const changed=typeof original==="string"&&typeof final==="string"?original!==final:null;
      if(!reasons.size&&!suppressed.size&&!changed)return;
      if(!reasons.size&&changed)reasons.add("unattributed");
      log("[Reply authority] "+JSON.stringify({contactId,inboundId,reasons:[...reasons],...(suppressed.size?{suppressed:[...suppressed]}:{}),changed,outcome}));
    }
  };
}
// One outbound wording boundary. The existing handlers validate facts,
// review and actions; their references are not automatically sendable.
// Operator-authored copy and mandatory safety messages are explicit
// exceptions, not ordinary conversational overrides.
// Machine-readable correction inputs, never a proposed customer reply.
function normalizeReplyCorrectionContext(input){
  if(!input||typeof input!=="object")return null;
  const reasons=Array.isArray(input.reasons)?input.reasons.filter(x=>typeof x==="string"&&/^[A-Za-z0-9_]{1,100}$/u.test(x)).slice(0,24):[];
  const clean=(v,n=200)=>typeof v==="string"?v.trim().slice(0,n):null;
  const pricing=input.pricing && typeof input.pricing==="object"?{
    treatment:clean(input.pricing.treatment),
    status:["quoted","safe_unquoted","unquoted","unverified","stale"].includes(input.pricing.status)?input.pricing.status:null,
    packages:(Array.isArray(input.pricing.packages)?input.pricing.packages:[]).slice(0,12).map(p=>({
      name:clean(p?.name),title:clean(p?.title),price:clean(p?.price),afterVoucher:typeof p?.afterVoucher==="boolean"?p.afterVoucher:null,
      sessionsIncluded:Number.isSafeInteger(p?.sessionsIncluded)?p.sessionsIncluded:null
    }))
  }:null;
  const location=(input.location?.verifiedAddress||input.location?.address)?{
    address:clean(input.location.verifiedAddress||input.location.address,500),name:clean(input.location.verifiedName||input.location.name)
  }:null;
  const rawRoutine=input.routine;
  const routine=rawRoutine&&typeof rawRoutine==="object"?{
    treatment:clean(rawRoutine.treatment),address:clean(rawRoutine.address,500),branch:clean(rawRoutine.branch),
    priceStatus:["unknown","unknown_subsequent_price","ambiguous_treatment"].includes(rawRoutine.priceStatus)?rawRoutine.priceStatus:null,
    individualAssessmentRequired:rawRoutine.individualAssessmentRequired===true,
    cadence:rawRoutine.cadence&&Number.isSafeInteger(rawRoutine.cadence.count)?{
      count:rawRoutine.cadence.count,unit:clean(rawRoutine.cadence.unit),stage:clean(rawRoutine.cadence.stage)
    }:null,
    weeklyHours:rawRoutine.weeklyHours&&typeof rawRoutine.weeklyHours==="object"?
      Object.fromEntries(["monday","tuesday","wednesday","thursday","friday","saturday","sunday"].map(day=>{
        const entry=rawRoutine.weeklyHours[day];
        return [day,entry&&typeof entry==="object"?{open:clean(entry.open,12),close:clean(entry.close,12)}:null];
      })):null
  }:null;
  // Only verified special-offer facts; never pass the composed reply.
  const special=input.special;
  const amount=v=>Number.isSafeInteger(v)&&v>=0?v:null;
  const specialOffer=special&&["pelvic","combo","subsequent"].includes(special.kind)?{
    kind:special.kind,treatment:clean(special.treatment),mode:clean(special.mode,40),
    price:clean(special.price,40),durationMinutes:amount(special.durationMinutes),
    durationRequired:special.durationRequired===true,
    complimentaryMeridianHour:special.complimentaryMeridianHour===true,
    individualPrices:(Array.isArray(special.individualPrices)?special.individualPrices:[]).slice(0,4).map(p=>({
      name:clean(p?.name),price:clean(p?.price,40),firstTrial:p?.firstTrial===true
    })),
    verifiedPackages:(Array.isArray(special.verifiedPackages)?special.verifiedPackages:[]).slice(0,8).map(p=>({
      name:clean(p?.name),price:typeof p?.price==="number"?amount(p.price):clean(p?.price,40),
      title:clean(p?.title),includedItems:(Array.isArray(p?.includedItems)?p.includedItems:[]).slice(0,24).map(v=>clean(v,300)).filter(Boolean),
      money:p?.money?{offer:amount(p.money.offer),normal:amount(p.money.normal),voucher:amount(p.money.voucher),afterVoucher:p.money.afterVoucher===true}:null
    }))
  }:null;
  return {reasons,pricing,location,routine,special:specialOffer,requiresInformationReview:input.requiresInformationReview===true};
}
function modelOwnedOutgoingDecision({config,audit,reply,language,exception=false}={}){
  if(resolveAiReplyAuthorityMode(config)==="legacy")return "legacy";
  if(!String(reply||"").trim())return "hold";
  if(require("./replyLanguageGuard").clearReplyLanguageMismatch(reply,language))return "hold";
  if(exception)return "configured_or_required";
  return audit?.modelAuthored?.(reply)===true?"model":"hold";
}
// A correction may repeat already authorized action metadata. It cannot
// establish or modify an action; the caller ignores correction metadata.
function validWordingCorrection(parsed,authorized){
  if(require("./verifiedCopyPersonalization").validTextOnlyCopy(parsed))return true;
  if(!authorized||parsed?.structured!==true||parsed.flagged||parsed.reviewRequired||
    !["normal","booking_ready"].includes(parsed.outcome))return false;
  if(parsed.outcome==="booking_ready"&&!authorized.bookingReady)return false;
  for(const key of ["bookingReady","serviceQuery","priceQuery","packageQuery"]){
    if(parsed[key]===true&&authorized[key]!==true)return false;
  }
  for(const key of ["serviceQuerySource","promotionOption","pricingStage"]){
    if(parsed[key]!=null&&parsed[key]!==authorized[key])return false;
  }
  for(const [key,value] of Object.entries(parsed.details||{})){
    if(value==null||value===false||value==="")continue;
    if(["salesFollowUpIntent","salesFollowUpEvidence","staffSummary"].includes(key)||
      JSON.stringify(value)!==JSON.stringify(authorized.details?.[key]))return false;
  }
  return true;
}
// Recovery is a TEXT contract, never a commercial/action authority. Prefer
// the already-authored answer or a validated model correction. If neither
// is usable, these narrow factual/clarification replies still answer the
// customer instead of silently turning a routine turn into staff work.
function routineTextRecoveryContract({customerText,history,language="zh",locationFacts,hoursFacts,
  allowScope=false,allowPriceClarification=false,services=[],serviceAliases=[]}={}){
  const evidence=require("./customerEnquiryEvidence");
  const price=require("./verifiedPriceReply");
  const business=require("./verifiedPricingBusinessFacts");
  const locale=String(language).slice(0,2);
  const neutral=require("./neutralReplyWording");
  if(isActiveSafetyConcern(customerText)||hasClinicalMediaRisk(customerText)||isExplicitStaffRequest(customerText))return null;
  const unverifiedOffer=business.splitUnverifiedOfferLocationQuestion(customerText);
  const mixed=business.splitPriceBusinessQuestion(customerText)||unverifiedOffer;
  const amountText=mixed?.priceText||customerText;
  const currentVerified=Array.isArray(history)&&history.at(-1)?.role==="user"&&String(history.at(-1)?.content||"").trim()===String(customerText||"").trim();
  const genericPrice=evidence.isStandalonePriceQuestion(amountText)||evidence.isUnscopedPriceDetailsQuestion(amountText)||
    (currentVerified&&evidence.isGenericChineseFeeQuestion(amountText))||
    /^(?:berapa (?:harga|kos|caj)|(?:harga|kos|caj) berapa)(?: rawatan)?[\s?!.]*$/iu.test(String(amountText||"").normalize("NFKC").trim());
  // A broad package detector must not turn a refusal or a second unanswered
  // question into a standalone commercial clarification.
  const packageQuestion=currentVerified&&evidence.hasExplicitPackageOptionsRequest(amountText)&&
    !price.hasAdditionalPriceFallbackQuestion(amountText)&&
    !require("./conversationPromptContext").findServicesInText(amountText,
      require("./conversationPromptContext").serviceCandidates(services,serviceAliases)).length;
  const requestedAdminComplete=!mixed||Boolean((!mixed.locationText||locationFacts)&&(!mixed.hoursText||hoursFacts));
  if(allowPriceClarification&&!evidence.hasDeclinedCommercialEnquiry(customerText)&&
      !evidence.hasFuturePromotionPermissionWithoutPrice(customerText)&&
      (genericPrice&&evidence.hasExplicitPriceRequest(amountText)||packageQuestion||currentVerified&&unverifiedOffer)&&
      requestedAdminComplete&&(!locationFacts&&!hoursFacts||Boolean(mixed))) {
    const askPackage=Boolean(unverifiedOffer||packageQuestion&&!genericPrice);
    const details=evidence.isUnscopedPriceDetailsQuestion(amountText)&&/\b(?:details?|info(?:rmation)?)\b/iu.test(amountText);
    const subsequent=genericPrice&&require("./repeatVisitPriceReply").hasExplicitSubsequentPriceEvidence(amountText);
    const clarification=subsequent?(locale==="en"?"Which treatment do you mean, and are you asking about the first trial or the later-session rate?":locale==="ms"?"Rawatan yang mana satu, dan adakah anda bertanya tentang harga percubaan pertama atau sesi seterusnya?":"请问你想了解哪项疗程，以及首次体验还是之后单次的收费呢？"):locale==="en"?(askPackage?"Which treatment's package options would you like to know about?":details?"Which treatment would you like the price and details for?":"Which treatment would you like the price for?"):
      locale==="ms"?(askPackage?"Pakej untuk rawatan yang mana satu ya?":"Harga untuk rawatan yang mana satu ya?"):
      askPackage?"请问你想了解哪项疗程的配套呢？":"请问你想了解哪项疗程的价格呢？";
    const admin=[locationFacts?.reply,hoursFacts?.reply].filter(Boolean);
    const fallback=[...admin,clarification].join("\n\n");
    const labels=neutral.verifiedServiceLabels(services,serviceAliases,language,price.localizedPriceServiceName);
    const validateQuestion=value=>subsequent?value===clarification:(price.isSafeUnquotedReply(value)&&
      (value===clarification||require("./repeatedPriceClarification").isPriceClarification(value,true)))||
      neutral.treatmentClarification(value,language,labels,price.isSafeUnquotedReply);
    // Preserve natural verified treatment-selection questions in all three
    // languages. Mixed responses must also contain EVERY requested fact.
    const withHours=value=>hoursFacts?business.verifyMixedPriceAdditionalDraft(value,part=>
      business.verifyBusinessHoursDraft(part,hoursFacts,{allowNeutralCourtesy:true}),validateQuestion):validateQuestion(value);
    return {kind:"price_clarification",fallback,validate:value=>value===fallback||
      (locationFacts?business.verifyMixedPriceAdditionalDraft(value,part=>
        business.verifyLocationDraft(part,locationFacts,{allowNeutralCourtesy:true})==="verified_address_only",withHours):withHours(value))};
  }
  if(mixed)return null;
  if(locationFacts&&!hoursFacts){
    return {kind:"location",fallback:locationFacts.reply,validate:value=>
      business.verifyLocationDraft(value,locationFacts,{allowNeutralCourtesy:true,allowNeutralFollowUp:true})==="verified_address_only"};
  }
  if(hoursFacts&&!locationFacts){
    return {kind:"hours",fallback:hoursFacts.reply,validate:value=>
      business.verifyBusinessHoursDraft(value,hoursFacts,{allowNeutralCourtesy:true,allowNeutralFollowUp:true})};
  }
  if(!allowScope||!evidence.isTreatmentScopeAnswer(customerText)||locationFacts||hoursFacts||
      /^(?:whole body|full body|全身|整体|整體|seluruh badan)[\s.!！。]*$/iu.test(String(customerText||"").normalize("NFKC").trim()))return null;
  const prompt=evidence.contextualReplyRecoveryPrompt(customerText,history);
  // This must be a delivered question about concerns/goals with alternatives,
  // not "do you want both prices", a booking question, or a clinical screen.
  if(!prompt||!/(?:困扰|困擾|在意|希望|想改善|concern(?:ed|s)?|focus on|interested in|bahagian|kawasan|ingin)/iu.test(prompt)||
      !/(?:、|还是|還是|或者|\bor\b|\batau\b)/iu.test(prompt)||
      evidence.hasCustomerPriceEnquiry(prompt)||hasClinicalMediaRisk(prompt)||isActiveSafetyConcern(prompt)||
      /(?:预约|預約|付款|付费|付費|\b(?:appointment|booking|payment|pay|temujanji|bayar)\b)/iu.test(prompt))return null;
  const fallback=locale==="en"?"Understood, all of those are concerns for you. How long have you been noticing them?":
    locale==="ms"?"Faham, semua perkara itu menjadi kebimbangan anda. Sudah berapa lama anda mengalaminya?":
    "明白了，这几方面你都有困扰。请问这些情况大概持续多久了呢？";
  // Keep the AI's own safe reflection and relevant question, grounded in
  // the customer's selection plus the actual delivered alternatives.
  return {kind:"scope_answer",fallback,validate:value=>{
    if(!price.isSafeUnquotedReply(value))return false;
    if(value===fallback)return true;
    const groundedText=customerText+" "+prompt;
    // Separate the acknowledgement from the question. A neutral follow-up
    // does not need to be a paraphrase of a backend-written sentence.
    const parts=neutral.clauses(value).flatMap(part=>part.split(/[，,]\s*(?=(?:请问|請問|想问下|想問下|你平时|您平时|how long|do you|sudah berapa lama))/iu));
    if(!parts.length||parts.length>5)return false;
    let reflected=false,asked=false;
    for(const part of parts){
      const normalized=neutral.normalize(part);
      if(neutral.courtesy[locale]?.test(normalized))continue;
      // "all of them" is already an answer, never ask the same selection again.
      if(normalized.endsWith("?")){
        if(asked||!neutral.neutralQuestion(part,language,"concern"))return false;
        asked=true;continue;
      }
      if(neutral.allConcernsAcknowledged(part,language)||
        price.validateRoutineConversationalRepair(part,groundedText,language)){
        reflected=true;continue;
      }
      return false;
    }
    return reflected||asked;
  }};
}
// Only remove whole, explicitly rejected commercial clauses; no rephrasing,
// partial sentence removal, or deletion of clinical qualifications.
function minimalRoutineModelExcerpt(value,validate){
  const price=require("./verifiedPriceReply"), neutral=require("./neutralReplyWording");
  if(typeof value!=="string"||typeof validate!=="function")return null;
  // Preserve verbatim remaining text and separators by finding exact ranges.
  const parts=neutral.clauses(value);
  if(parts.length<2||parts.length>5)return null;
  const rejected=part=>!/[?？]\s*$/u.test(neutral.normalize(part))&&
    !hasClinicalMediaRisk(part)&&!isActiveSafetyConcern(part)&&!isExplicitStaffRequest(part)&&
    !/(?:如果|若|但是|不过|不過|不适合|不適合|不建议|不建議|需要评估|需要評估|\b(?:if|unless|but|however|depends|contraindicated|not suitable|not recommended|assessment required|jika|tetapi|tidak sesuai)\b)/iu.test(part)&&
    (price.hasComplimentaryPriceClaim(part)||require("./myrAmountClaims").scanMyrAmounts(part).length>0||require("./unconfirmedMediaPromiseGuard").guardUnconfirmedMediaPromise(part).changed||
      require("./verifiedPriceReply").guardUnfulfilledPriceQuote(part,"en",{validateMediaPromise:true}).changed);
  // Select a contiguous unchanged portion, not composed replacement copy.
  for(let length=parts.length-1;length>0;length--)for(let start=0;start+length<=parts.length;start++){
    if(!parts.slice(0,start).concat(parts.slice(start+length)).every(rejected))continue;
    let offset=0,first=-1,last=-1;
    for(let i=0;i<parts.length;i++){
      const index=value.indexOf(parts[i],offset);if(index<0)break;
      if(i===start)first=index;
      if(i===start+length-1){last=index+parts[i].length;break;}
      offset=index+parts[i].length;
    }
    const excerpt=first>=0&&last>first?value.slice(first,last):null;
    if(excerpt&&validate(excerpt))return excerpt;
  }
  return null;
}
async function finalizeModelOwnedWording({config,audit,reply,language,exception=false,
  candidate,canSend,getReply,parseReply,customerText,contactId,channel,validate,history,replyOptions,correctionContext,authorizedActions,verifiedFallback,verifiedModelExcerpt,optionalReply=false,textOnlyCorrection=false}={}){
  const source=modelOwnedOutgoingDecision({config,audit,reply,language,exception});
  if(source==="legacy")return {reply,source};
  if(resolveAiReplyAuthorityMode(config)==="observe")audit?.note?.("final_model_authority_observed_"+source);
  if(source==="configured_or_required"&&(!canSend||canSend()===true))return {reply,source};
  // Authorship is provenance, not permission to send. Every ordinary
  // candidate, including the unchanged first draft, uses the same validator.
  const valid=(value,origin)=>typeof validate==="function"&&
    (!canSend||canSend()===true)&&validate(value,origin)===true;
  if(source==="model"&&valid(reply))return {reply,source};
  // Only a verified deletion of unsupported commercial clauses from the
  // accepted model text may retain authorship without another provider call.
  // The caller must prove exact provenance and the absence of other edits.
  if(typeof verifiedModelExcerpt==="function"&&verifiedModelExcerpt(reply)===true&&
    !require("./replyLanguageGuard").clearReplyLanguageMismatch(reply,language)&&
    !isActiveSafetyConcern(customerText)&&!hasClinicalMediaRisk(customerText)&&
    !isExplicitStaffRequest(customerText)&&valid(reply))
    return {reply,source:"model_excerpt"};
  // Restore only an actually generated candidate that independently passes
  // the same final factual equivalence checks. Never restore arbitrary raw
  // drafts after a guard has rejected their claims or actions.
  if(candidate && audit?.modelAuthored?.(candidate)===true &&
    typeof validate==="function" && !require("./replyLanguageGuard").clearReplyLanguageMismatch(candidate,language) &&
    !isActiveSafetyConcern(customerText)&&!hasClinicalMediaRisk(customerText)&&!isExplicitStaffRequest(customerText)&&
    valid(candidate))
    return {reply:candidate,source:"model_equivalent"};
  if(textOnlyCorrection&&!isActiveSafetyConcern(customerText)&&!hasClinicalMediaRisk(customerText)&&
    !isExplicitStaffRequest(customerText)){
    const authored=[candidate,reply].find(value=>audit?.modelAuthored?.(value)===true);
    const excerpt=minimalRoutineModelExcerpt(authored,value=>
      !require("./replyLanguageGuard").clearReplyLanguageMismatch(value,language)&&valid(value));
    if(excerpt)return {reply:excerpt,source:"model_excerpt"};
  }
  // Only the caller may supply independently verified, configured facts.
  // Prefer authored wording; never release a rejected or unchecked draft.
  const noSafeModel=()=>{
    if(typeof verifiedFallback==="function"&&
      (!canSend||canSend()===true)&&!isActiveSafetyConcern(customerText)&&
      !hasClinicalMediaRisk(customerText)&&!isExplicitStaffRequest(customerText)){
      const fallback=verifiedFallback();
      if(fallback&&!require("./replyLanguageGuard").clearReplyLanguageMismatch(fallback,language)&&valid(fallback))
        return {reply:fallback,source:"verified_configured_facts"};
    }
    return {reply:null,source:"staff_review_no_safe_model"};
  };
  if(optionalReply)return noSafeModel();
  if(!usesNaturalReplyAuthority(config)||String(reply||"").length>1800||
    audit?.modelCallCount?.()>=2||typeof getReply!=="function"||
    typeof parseReply!=="function"||typeof validate!=="function"||
    (canSend&&canSend()!==true)||isActiveSafetyConcern(customerText)||
    isExplicitStaffRequest(customerText)||hasClinicalMediaRisk(customerText))
    return noSafeModel();
  // Regenerate from the real conversation and verified factual inputs.
  // The rejected backend wording is never supplied to the model.
  try{
    const context=normalizeReplyCorrectionContext(correctionContext||{reasons:audit?.correctionReasons?.()||[]});
    const parsed=parseReply(await getReply(Array.isArray(history)&&history.length?history:[{role:"user",content:String(customerText||"")}],{
      ...replyOptions,contactId,channel,replyLanguage:language,isFirstMessage:false,generateFirstIntro:false,
      verifiedCopyContext:null,replyCorrectionContext:context
    }));
    const draft=String(parsed?.text||"").trim();
    if(!canSend||canSend()===true){
      // Ordinary text contracts independently clear pricing/service actions.
      // A stale price/service flag must not invalidate a safe clarification.
      // Never reinterpret an explicit handoff or booking-ready result as normal.
      const ordinaryCopy=textOnlyCorrection&&parsed?.structured===true&&parsed.outcome==="normal"&&
        !parsed.flagged&&!parsed.reviewRequired&&!parsed.bookingReady;
      const validCorrection=textOnlyCorrection?ordinaryCopy:
        validWordingCorrection(parsed,authorizedActions)&&
          (!correctionContext?.reasons?.includes("noncommercial_contextual_correction")||
            require("./verifiedCopyPersonalization").validTextOnlyCopy(parsed));
      if(!validCorrection){
        if(correctionContext?.pricing)audit?.note?.("final_price_correction_action_mismatch");
        else if(correctionContext?.reasons?.includes("noncommercial_contextual_correction"))audit?.note?.("contextual_correction_action_mismatch");
      }else if(require("./replyLanguageGuard").clearReplyLanguageMismatch(draft,language)){
        if(correctionContext?.pricing)audit?.note?.("final_price_correction_language_mismatch");
        else if(correctionContext?.reasons?.includes("noncommercial_contextual_correction"))audit?.note?.("contextual_correction_language_mismatch");
      }else if(valid(draft,"regenerated")){
        audit?.modelText?.(draft);
        return {reply:draft,source:"model_regenerated"};
      }
    }
  }catch(error){
    // A failed wording correction cannot invalidate independently verified
    // facts. Record a bounded diagnostic without logging provider text.
    if(correctionContext?.pricing)audit?.note?.(error?.code==="AI_REPLY_CORRECTION_LIMIT"
      ?"final_price_correction_budget_exhausted":"final_price_correction_failed");
  }
  return noSafeModel();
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
function salesFollowUpIntent({config,parsed,customerText,keywordReason,urgentSafety,marketingStopQuestion,verifiedReopen=false,priorNonCustomer=false}={}){
  if(!usesNaturalReplyAuthority(config)||parsed?.structured!==true||parsed.flagged||
    parsed.reviewRequired||parsed.languageCorrectionFailed||
    !["normal","no_reply"].includes(parsed.outcome)||keywordReason||urgentSafety||marketingStopQuestion)return null;
  const text=String(customerText||"").trim();
  const intent=parsed.details?.salesFollowUpIntent;
  const implicitReopen=priorNonCustomer===true&&verifiedReopen===true&&intent==null&&parsed.outcome==="normal";
  if(!text||text.length>500||(!implicitReopen&&parsed.details?.salesFollowUpEvidence!==text)||
    hasClinicalMediaRisk(text)||isActiveSafetyConcern(text)||isExplicitStaffRequest(text)||
    isDefiniteAppointmentCancellation(text)||detectExplicitLanguagePreference(text))return null;
  // Non-customer enquiries may themselves be questions. Genuine treatment
  // or booking interest must never be suppressed by this preference.
  if(intent==="non_customer"){
    if(parsed.serviceQuery||parsed.priceQuery||parsed.packageQuery||parsed.bookingReady||
      parsed.details?.treatment||parsed.details?.appointmentScheduling||parsed.details?.appointmentPreference||
      parsed.details?.appointmentProposal||parsed.details?.appointmentIntent||isDistanceOnlyTurn(text)||
      require("./customerEnquiryEvidence").hasExplicitPriceRequest(text)||
      /^(?:hi|hello|hey|你好|您好|ok(?:ay)?|thanks|thank you|好的?|嗯|谢谢|謝謝|baik|terima kasih)[.!。！\s]*$/iu.test(text))return null;
    return intent;
  }
  if(intent==="declined"||intent==="deferred"){
    if(parsed.serviceQuery||parsed.priceQuery||parsed.packageQuery||parsed.bookingReady||
      parsed.details?.appointmentScheduling||/[?？]/u.test(text))return null;
    if(isDistanceOnlyTurn(text))return null;
    // Acknowledgements are not independent evidence of a decline.
    if(/^(?:ok(?:ay)?|yes|no|can|sure|thanks|thank you|好的?|嗯|可以|谢谢|謝謝|boleh|baik|ya|[\p{Extended_Pictographic}\uFE0F\u200D\s]+)[.!。！\s]*$/iu.test(text))return null;
    return intent;
  }
  if((intent==="reopened"||implicitReopen)&&verifiedReopen&&(parsed.serviceQuery||parsed.priceQuery||parsed.packageQuery))return "reopened";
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
    AND $4::text IN ('declined','deferred','reopened','non_customer')
  RETURNING id`;
async function persistSalesFollowUpIntent({contactId,inboundId,customerText,intent,requestedCallbackDate=null,onlyNonCustomer=false,database}={}){
  if((onlyNonCustomer&&intent!=="reopened")||!["declined","deferred","reopened","non_customer"].includes(intent)||
    ![contactId,inboundId].every(id=>Number.isSafeInteger(Number(id))&&Number(id)>0))return false;
  const db=database||require("../db/db").pool;
  const client=await db.connect();
  try{
    await client.query("BEGIN");
    await require("../db/conversationLock").lockConversation(client,contactId);
    const callback=intent==="deferred" && /^20\d{2}-\d{2}-\d{2}$/u.test(String(requestedCallbackDate||""));
    const baseSql=onlyNonCustomer?SALES_STATE_INSERT_SQL.replace("  RETURNING id",
      ()=>`    AND (${require("./pendingAcceptedAppointmentFollowUp").latestRecordedSalesStateSql("lead.id","inbound.contact_id")})='non_customer'\n  RETURNING id`):SALES_STATE_INSERT_SQL;
    const sql=callback?baseSql.replace(
      "'state',$4::text)","'state',$4::text,'requestedCallbackDate',$5::text)"
    ).replace("Customer sales follow-up preference recorded.","Customer requested a personal callback. See requested date in activity metadata."):baseSql;
    const result=await client.query(sql,[contactId,inboundId,String(customerText).trim(),intent,...(callback?[requestedCallbackDate]:[])]);
    await client.query("COMMIT");
    return Boolean(result.rows?.length);
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{client.release();}
}
module.exports = {routineTextRecoveryContract,normalizeReplyCorrectionContext,modelOwnedOutgoingDecision,finalizeModelOwnedWording,recoverVerifiedRoutineLanguageReply,selectVerifiedRoutineReply,resolveAiReplyAuthorityMode,suppressConversationalRewrite,deferAssessmentPricingRewrite,salesFollowUpIntent,persistSalesFollowUpIntent,SALES_STATE_INSERT_SQL,routineReviewTextOnlyState,routineReviewRecoveryEligible,usesNaturalReplyAuthority,recordedReviewAcknowledgement,safeReviewFailureReply,routineUnknownReview,selectReviewDraft,resolveReviewAcknowledgement,canHonorNoReply,createReplyOverrideAudit,createClinicalReviewEvidenceReader};
