// Fail closed when a purported normal answer is actually an inability to
// answer, without suppressing ordinary apologies or factual service limits.
const UNANSWERABLE = [
  /\b(?:sorry[,! ]*\s*)?(?:i|we)\s+(?:can(?:not|'t)|(?:am|are)\s+unable\s+to)\s+(?:answer|respond\s+to|help\s+(?:you\s+)?with|provide\s+(?:an?\s+)?answer\s+to)\b/i,
  /\b(?:as\s+an?\s+ai|as\s+a\s+(?:bot|chatbot))\b/i,
  /(?:抱歉|不好意思|对不起|對不起)?.{0,12}(?:我|我们|我們)(?:无法|無法|不能)(?:回答|解答|确认|確認|提供答案)/u,
  /\b(?:maaf[,! ]*)?(?:saya|kami)\s+(?:tak|tidak)\s+(?:boleh|dapat)\s+(?:jawab|menjawab)\b/i,
  /\b(?:i(?:'ll| will)|we(?:'ll| will))\s+(?:ask|check\s+with|refer\s+(?:this|that|your\s+question)\s+to)\s+(?:our\s+)?(?:team|staff|colleagues)\b/i,
  /(?:要|需要|让我|讓我)(?:先)?(?:问|問|找|跟)(?:同事|团队|團隊|客服)(?:确认|確認|了解)/u,
];
const IDENTITY_QUESTION = /\b(?:are\s+you|is\s+this|am\s+i\s+(?:talking|speaking)\s+to)\s+(?:an?\s+)?(?:ai|bot|chatbot|robot|human|real\s+person)\b|(?:你是|妳是|是不是)(?:AI|人工智能|机器人|機器人|真人|人工客服)|\b(?:awak|anda)\s+(?:bot|ai)\b/iu;

// A promise to explain is not an explanation. Restrict this check to
// substantive customer requests so social acknowledgements remain natural.
function isIncompleteAnswer(reply,customerText=""){
  const value=String(reply||"").trim(), current=String(customerText||"").trim();
  if(!current || /^(?:hi|hello|hey|ok(?:ay)?|thanks?|thank you|good night|bye|好的?|谢谢|謝謝|晚安|baik|terima kasih|selamat malam|[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D\s]+)[\s.!！。]*$/iu.test(current))return false;
  if(!/[\p{L}\p{N}]/u.test(value))return true;
  // A treatment goal is not an appointment request. Detect only a bare
  // availability promise that leaves the goal entirely unanswered.
  const goal=/(?:想(?:去掉|改善|减掉|瘦|消除|解决)|要(?:改善|去掉|瘦)|\b(?:want|would like) to (?:reduce|improve|lose|get rid of|slim)\b|\b(?:nak|mahu) (?:kurus|kurangkan|kecilkan)\b)/iu.test(current)&&
    /(?:肚腩|肚子|小腹|大象腿|大腿|腹部|腰围|脸型|臉型|双下巴|雙下巴|\b(?:belly|tummy|thighs?|waist|jawline|double chin|perut|paha|pinggang)\b)/iu.test(current)&&
    !/(?:预约|預約|几点|幾點|明天|星期|\b(?:book|appointment|slot|tomorrow|esok|temujanji)\b)/iu.test(current);
  const bareScheduling=/^(?:(?:好的?|明白|收到|okay|sure|got it)[，,.!\s]*)?(?:我(?:们|們)?(?:先|会|會|可以)?(?:帮|幫)(?:你|您)(?:先)?(?:看看|看一下|查一下|确认|確認)(?:预约|預約)?(?:时间|時間|空档|空檔|时段|時段)|(?:i|we)(?:'ll| will| can) (?:check|look for) (?:the |your |an? )?(?:time|slot|availability)(?: for you)?|(?:saya|kami) (?:akan|boleh) semak (?:masa|slot|kekosongan))(?:[哦呀呢～~。.!\s\p{Extended_Pictographic}\uFE0F]*)$/iu.test(value);
  if(goal&&bareScheduling)return true;
  return /^(?:i can help (?:you )?(?:explain|introduce) (?:this|the) treatment|(?:我可以先帮你介绍|我可以先幫你介紹)(?:这|這)项?疗程(?:哦)?|boleh saya bantu terangkan rawatan ini)[\s.!！。\p{Extended_Pictographic}\uFE0F]*$/iu.test(value) ||
    /(?:here are|we currently have|promotional packages|配套价格|配套價格|harga promosi)[^\n:：]{0,50}[:：]\s*$/iu.test(value);
}
function isUnanswerableCustomerReply(reply, customerText = "") {
  const value = String(reply || "").trim();
  if (!value || isIncompleteAnswer(value,customerText)) return true;
  if (IDENTITY_QUESTION.test(String(customerText || "")) &&
      /\b(?:as\s+an?\s+ai|as\s+a\s+(?:bot|chatbot))\b/i.test(value)) return false;
  return UNANSWERABLE.some((pattern) => pattern.test(value));
}

module.exports = { isUnanswerableCustomerReply, isIncompleteAnswer };
