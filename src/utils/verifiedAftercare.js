"use strict";

// Only standalone routine aftercare requests. New symptoms, pricing,
// scheduling and compound medical questions stay in their existing paths.
function isRoutineAftercareQuestion(value){
  const q=String(value||"").normalize("NFKC").trim().replace(/[。.!！?？\s]+$/gu,"");
  return /^(?:(?:请问|請問|想问|想問)\s*)?(?:(?:做完了?|做了之后|做了之後|护理后|護理後|疗程后|療程後|调理后|調理後|做完(?:护理|護理|疗程|療程|调理|調理)后?)[\s,，]*)?(?:需要|要|有什么|有什麼|有(?:没有|沒有))?\s*(?:注意什么|注意什麼|注意事项|注意事項|忌口|需要注意什么|需要注意什麼|什么需要注意|什麼需要注意)(?:吗|嗎|呢)?$/u.test(q)||
    /^(?:what (?:should|do) i (?:do|avoid|take note of|watch out for) (?:after(?:wards)?|after (?:the )?(?:treatment|session))|(?:any|what are the) (?:aftercare|post-treatment instructions|precautions)(?: after (?:the )?treatment)?|aftercare(?: instructions)?)(?: please)?$/iu.test(q)||
    /^(?:apa (?:yang perlu|perlu) (?:dijaga|dielakkan|buat) selepas (?:rawatan|sesi)|penjagaan selepas rawatan|pantang selepas rawatan)$/iu.test(q);
}
function aftercareReviewPlan({customerText,faqs=[],language="zh"}={}){
  if(!isRoutineAftercareQuestion(customerText))return null;
  // A configured, exact question/answer may still be answered by the normal
  // model. Never assume a different treatment's instructions apply.
  const normalize=x=>String(x||"").normalize("NFKC").replace(/[\p{P}\s]/gu,"").toLowerCase();
  const exact=Array.isArray(faqs)&&faqs.some(f=>String(f?.a||"").trim()&&
    String(f?.q||"").split(/\s+\/\s+/u).some(q=>normalize(q)===normalize(customerText)));
  if(exact)return null;
  const locale=String(language||"zh").slice(0,2);
  return {reply:locale==="en"?"The aftercare instructions depend on the treatment you receive. The practitioner needs to confirm the specific precautions for you.":locale==="ms"?"Penjagaan selepas rawatan bergantung pada rawatan yang anda terima. Pengamal perlu mengesahkan langkah berjaga-jaga yang khusus untuk anda.":"护理后的注意事项会根据实际护理项目和个人情况而不同，具体需要由中医师确认哦。"};
}
module.exports={isRoutineAftercareQuestion,aftercareReviewPlan};
