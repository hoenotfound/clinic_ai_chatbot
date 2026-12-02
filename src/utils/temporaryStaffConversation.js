"use strict";
const {verifiedStaffReplySql}=require("./verifiedStaffReplySql");
// Reused by live reply handling and every sender's follow-up send checks.
// Brief staff-led appointment coordination is not the same as a broadcast
// greeting, promotion, media upload or historical staff chat.
function temporaryStaffConversationSql(contact="c",inbound="inbound",{appointmentOnly=false}={}){
 for(const alias of [contact,inbound]){
  if(!/^[a-z][a-z0-9_]*$/iu.test(alias))throw new TypeError("Invalid SQL alias");
 }
 // The durable, verified staff reminder signal also covers natural messages
 // that do not contain the literal words "appointment" or "booking".
 const persistedReminder = `EXISTS (
   SELECT 1 FROM lead_activities reminder
   JOIN leads reminder_lead ON reminder_lead.id=reminder.lead_id
   WHERE reminder_lead.contact_id=staff.contact_id
     AND reminder.metadata->>'outcome'='staff_appointment_reminder'
     AND reminder.metadata->>'staffMessageId'=staff.id::text
     AND NOT EXISTS (
       SELECT 1 FROM lead_activities resolved
       WHERE resolved.lead_id=reminder.lead_id
         AND resolved.metadata->>'outcome'='booking_hold_resolved'
         AND resolved.id>reminder.id
     )
     AND NOT EXISTS (
       SELECT 1 FROM lead_activities invalidated
       WHERE invalidated.lead_id=reminder.lead_id
         AND invalidated.metadata->>'outcome'='staff_reminder_invalidated'
         AND invalidated.metadata->>'staffMessageId'=staff.id::text
         AND invalidated.id>reminder.id
     )
 )`;
 // The ordinary staff-question hold remains a sales follow-up safeguard,
 // but never silently suppress the next direct AI answer. Direct replies only
 // pause for a verified reminder or an active, explicitly booking-related
 // exchange between this customer and authenticated staff.
 // Natural appointment coordination rarely repeats the word "booking".
 // Require two-party booking evidence plus a concrete day AND time,
 // including terse offers such as "Tomorrow 3pm?" or "周六下午3点?".
 const naturalStaffTimeOffer = `(
   COALESCE(staff.content,'') ~* '(tomorrow|tmr|today|this[[:space:]]+(mon|tue|wed|thu|fri|sat|sun)|next[[:space:]]+(mon|tue|wed|thu|fri|sat|sun)|monday|tuesday|wednesday|thursday|friday|saturday|sunday|esok|hari[[:space:]]+ini|isnin|selasa|rabu|khamis|jumaat|sabtu|ahad|明天|后天|後天|星期[一二三四五六日天]|[这這本下]?[周週][一二三四五六日天]|[0-9]{1,2}[/-][0-9]{1,2})'
   AND COALESCE(staff.content,'') ~* '(([01]?[0-9]|2[0-3])[:.][0-5][0-9]|(0?[1-9]|1[0-2])[[:space:]]*(am|pm)|(?:上午|下午|早上|晚上|傍晚)[[:space:]]*[0-9一二三四五六七八九十]{1,3}[点點]|[0-9一二三四五六七八九十]{1,3}[点點]|pukul[[:space:]]*[0-9]{1,2}(?:[:.][0-5][0-9])?|at[[:space:]]+[0-9]{1,2})'
   AND COALESCE(staff.content,'') !~* '(promo|promotion|promosi|discount|diskaun|voucher|coupon|sale|offer[[:space:]]+(starts?|ends?|expires?|valid)|trial[[:space:]]+price|closing|closes?|opening[[:space:]]+hours|operating[[:space:]]+hours|business[[:space:]]+hours|call[[:space:]]+me|phone[[:space:]]+me|contact[[:space:]]+me|schedule[[:space:]]+a[[:space:]]+call|促销|促銷|优惠|優惠|折扣|营业|營業|关门|關門|打烊|截止|到期|打电话|打電話)'
   AND (
     COALESCE(staff.content,'') ~* '(can[[:space:]]+(you|u)[[:space:]]+(come|visit|make[[:space:]]+it)|could[[:space:]]+(you|u)[[:space:]]+(come|visit)|are[[:space:]]+you[[:space:]]+(free|available)|would[[:space:]]+.{0,35}(work|suit)|does[[:space:]]+.{0,35}[[:space:]]+work|how[[:space:]]+about|boleh[[:space:]]+datang|boleh[[:space:]]+jumpa|boleh[[:space:]]+pukul|jumpa[[:space:]]+esok|可以吗|可以嗎|方便吗|方便嗎|可以过来|可以過來|能过来|能過來|方便过来|方便過來|能来|能來|约在|約在|安排在)'
     OR (
       CHAR_LENGTH(TRIM(COALESCE(staff.content,''))) <= 55
       AND TRIM(COALESCE(staff.content,'')) ~* '^(tomorrow|tmr|today|this[[:space:]]+(mon|tue|wed|thu|fri|sat|sun)|next[[:space:]]+(mon|tue|wed|thu|fri|sat|sun)|monday|tuesday|wednesday|thursday|friday|saturday|sunday|esok|hari[[:space:]]+ini|isnin|selasa|rabu|khamis|jumaat|sabtu|ahad|明天|后天|後天|星期[一二三四五六日天]|[这這本下]?[周週][一二三四五六日天]|[0-9]{1,2}[/-][0-9]{1,2}).{0,45}[?？][[:space:]]*$'
     )
   )
 )`;
 // A newer, explicitly unrelated service question releases only the
 // direct-reply hold. It cannot resolve an actual booking or schedule.
 // A short, standalone price/location/hours question can be answered by
 // AI without changing the existing booking. Deposit, slot, cancellation
 // and mixed booking questions still stay with staff.
 const newTreatmentTopic = `(
   COALESCE(${inbound}.content,'') ~* '((^|[^[:alnum:]])(3[[:space:]]*d|9[[:space:]]*d|facial|face[[:space:]]*care|pelvic|posture|pulse[[:space:]]*wave|device|machine|treatment|treatments|services|rawatan|mesin|alat)([^[:alnum:]]|$)|小颜|小顏|逆龄|逆齡|骨盆|脉冲|脈衝|脸部|臉部|仪器|儀器|疗程|療程|护理|護理)'
   AND COALESCE(${inbound}.content,'') ~* '((^|[^[:alpha:]])(what|which|why|how|price|pricing|cost|fee|info|information|details|explain|difference|describe|discuss|tell|know|understand|interested|offer|available|berapa|harga|apa|maklumat|jelaskan)([^[:alpha:]]|$)|想了解|想知道|想问|想問|请问|請問|介绍|介紹|是什么|是什麼|怎样|怎樣|怎么|怎麼|多少钱|多少錢|价钱|價錢|价格|價格|费用|費用|效果|怎么样|怎麼樣|有什么|有什麼)'
   AND COALESCE(${inbound}.content,'') !~* '((^|[^[:alpha:]])(book|booking|booked|appointment|appointments|slot|reschedul(e|ing)|schedule|reserve|visit|come|arrive|tomorrow|tmr|cancel|temujanji|janji[[:space:]]*temu|esok|monday|tuesday|wednesday|thursday|friday|saturday|sunday)([^[:alpha:]]|$)|预约|預約|订位|訂位|明天|后天|後天|周[一二三四五六日天]|週[一二三四五六日天]|星期[一二三四五六日天]|改期|取消|时段|時段|到店|过来|過來)'
   AND COALESCE(${inbound}.content,'') !~* '((^|[^[:alpha:]])(deposit|deposits|down[[:space:]-]?payment|booking[[:space:]]+fee|reservation[[:space:]]+fee|appointment[[:space:]]+fee|booking[[:space:]]+time|appointment[[:space:]]+time|session[[:space:]]+time|booking[[:space:]]+date|appointment[[:space:]]+date|confirmation|confirmed[[:space:]]+slot|check[[:space:]]*in|my[[:space:]]+(3[[:space:]]*d|9[[:space:]]*d|facial|pelvic)?[[:space:]]*(session|slot|booking|appointment)|our[[:space:]]+(session|slot|booking|appointment)|the[[:space:]]+(session|slot|booking|appointment)|when[[:space:]]+is[[:space:]]+my|where[[:space:]]+is[[:space:]]+my|masa[[:space:]]+temujanji|waktu[[:space:]]+temujanji|bayaran[[:space:]]+tempahan|wang[[:space:]]+pendahuluan)([^[:alpha:]]|$)|订金|訂金|定金|按金|押金|预约时间|預約時間|预约几点|預約幾點|预约日期|預約日期|我的预约|我的預約|确认时间|確認時間|确认日期|確認日期|预约费用|預約費用|订位费用|訂位費用)'
 )`;
 // Exact administrative questions do not need a named treatment in the
 // same turn. The existing pricing authority must still verify the context
 // before quoting. These expressions are whole-turn, not broad keyword hits.
 const independentQuestion = `(
   BTRIM(COALESCE(${inbound}.content,'')) ~* '^(?:(?:please[[:space:]]+|may[[:space:]]+i[[:space:]]+ask[[:space:]]+|can[[:space:]]+i[[:space:]]+know[[:space:]]+)?(?:how[[:space:]]+much(?:[[:space:]]+is[[:space:]]+(?:it|this|the[[:space:]]+treatment))?|(?:what[[:space:]]+is[[:space:]]+the[[:space:]]+)?(?:price|pricing|cost|fee|charges?)(?:[[:space:]]+please)?|where[[:space:]]+(?:are[[:space:]]+you[[:space:]]+located|is[[:space:]]+(?:your[[:space:]]+)?(?:clinic|centre|center|shop))|(?:your[[:space:]]+)?(?:address|location|opening[[:space:]]+hours|business[[:space:]]+hours|operating[[:space:]]+hours)|what[[:space:]]+are[[:space:]]+your[[:space:]]+opening[[:space:]]+hours)|(?:请问|請問|想问|想問|想了解|想知道)?[[:space:]]*(?:(?:一次|这个|這個|疗程|療程|护理|護理)?[[:space:]]*(?:多少钱|多少錢|几多钱|幾多錢|收费(?:多少|如何)?|收費(?:多少|如何)?|价格(?:多少|如何)?|價格(?:多少|如何)?|价钱(?:多少|如何)?|價錢(?:多少|如何)?|费用(?:多少|如何)?|費用(?:多少|如何)?)|(?:你们|你們|门店|門店|店)?[[:space:]]*(?:在哪里|在哪裡|在哪儿|在哪兒|地址|地点|地點|营业时间|營業時間|几点开门|幾點開門))|(?:berapa[[:space:]]+(?:harga|kos|caj)(?:[[:space:]]+(?:rawatan|ini))?|harga[[:space:]]+berapa|alamat|lokasi|di[[:space:]]+mana[[:space:]]+(?:klinik|pusat)|waktu[[:space:]]+operasi))[[:space:]?？。.!！]*
   COALESCE(staff.content,'') !~* '(promo|promotion|promosi|discount|diskaun|voucher|coupon|sale|offer[[:space:]]+(starts?|ends?|expires?|valid)|trial[[:space:]]+price|closing|closes?|opening[[:space:]]+hours|operating[[:space:]]+hours|business[[:space:]]+hours|call[[:space:]]+me|phone[[:space:]]+me|contact[[:space:]]+me|schedule[[:space:]]+a[[:space:]]+call|促销|促銷|优惠|優惠|折扣|营业|營業|关门|關門|打烊|截止|到期|打电话|打電話)'
   AND    (COALESCE(staff.content,'') ~* '((^|[^[:alpha:]])(appointment|appointments|booking|booked|reschedule|rescheduling|time[[:space:]]+slot|temujanji|janji[[:space:]]+temu)([^[:alpha:]]|$)|预约|預約|约时间|約時間|改期|改约|改約|时段|時段)' OR ${naturalStaffTimeOffer})
   AND EXISTS (
     SELECT 1 FROM messages previous_customer
     WHERE previous_customer.contact_id=staff.contact_id
       AND previous_customer.role='user'
       AND (previous_customer.created_at,previous_customer.id)<(staff.created_at,staff.id)
       AND previous_customer.created_at>=staff.created_at-INTERVAL '30 minutes'
       AND COALESCE(previous_customer.content,'') ~* '((^|[^[:alpha:]])(book|booking|appointment|appointments|slot|schedule|reschedule|availability|available|visit|tomorrow|can[[:space:]]+i[[:space:]]+come|temujanji|janji[[:space:]]+temu|boleh[[:space:]]+datang)([^[:alpha:]]|$)|预约|預約|约时间|約時間|改期|改约|改約|明天|后天|後天|可以过来|可以過來|来店|來店|到店)'
   )
 )`;
 // An AI answer to an independent information turn does not take the
 // appointment away from staff. The same protection applies to sales
 // follow-ups if this is an actual booking/reminder.
 const priorIndependentQuestion = (newTreatmentTopic+" OR "+independentQuestion)
   .replaceAll(inbound+".content","prior_question.content");
 const preserveBookingAfterInformation = `AND NOT (
   (${persistedReminder} OR ${activeBookingExchange})
   AND EXISTS (
     SELECT 1 FROM (
       SELECT q.content FROM messages q
       WHERE q.contact_id=ai.contact_id AND q.role='user'
         AND (q.created_at,q.id)>(staff.created_at,staff.id)
         AND (q.created_at,q.id)<(ai.created_at,ai.id)
       ORDER BY q.created_at DESC,q.id DESC LIMIT 1
     ) prior_question
     WHERE (${priorIndependentQuestion})
   )
 )`;
 const conversationEvidence = appointmentOnly
   ? `((${persistedReminder} OR ${activeBookingExchange}) AND NOT (${newTreatmentTopic} OR ${independentQuestion}))`
   : `(
      COALESCE(staff.content,'') ~ '[?？]'
      OR COALESCE(staff.content,'') ~* '(confirm|comfirm|confirmed|booked|booking|appointment|预约|預約|确认|確認|已安排|slot|时段|時段|can[[:space:]]+[0-9]{1,2}([:.][0-9]{2})?[[:space:]]*(am|pm))'
      OR ${persistedReminder}
    )`;
 return `EXISTS (
  SELECT 1 FROM messages staff
  WHERE staff.contact_id=${contact}.id
    AND staff.role='assistant'
    AND staff.sent_by_username IS NOT NULL
    AND staff.sent_by_username<>'Follow-up automation'
    AND staff.whatsapp_message_id IS NOT NULL
    AND staff.is_automated_follow_up IS DISTINCT FROM TRUE
    AND COALESCE((to_jsonb(staff)->>'is_forwarded')::boolean,FALSE)=FALSE
    AND staff.delivery_status IS DISTINCT FROM 'failed'
    AND ${verifiedStaffReplySql("staff")}
    AND (staff.created_at,staff.id)<(${inbound}.created_at,${inbound}.id)
    AND staff.created_at>=${inbound}.created_at-INTERVAL '2 hours'
    AND (staff.media_mime_type IS NULL OR staff.media_mime_type NOT LIKE 'image/%')
    AND COALESCE(staff.content,'') !~* '(happy[[:space:]]+birthday|birthday|生日快乐|生日快樂|complimentary[[:space:]]+treat|本月限时优惠|本月限時優惠)'
    AND ${conversationEvidence}
    AND (
      EXISTS (
        SELECT 1 FROM messages previous_customer
        WHERE previous_customer.contact_id=staff.contact_id
          AND previous_customer.role='user'
          AND (previous_customer.created_at,previous_customer.id)<(staff.created_at,staff.id)
          AND previous_customer.created_at>=staff.created_at-INTERVAL '30 minutes'
      )
      OR ${persistedReminder}
    )
    AND NOT EXISTS (
      SELECT 1 FROM messages ai
      WHERE ai.contact_id=staff.contact_id AND ai.role='assistant'
        AND ai.sent_by_username IS NULL
        AND ai.is_automated_follow_up IS DISTINCT FROM TRUE
        AND (ai.created_at,ai.id)>(staff.created_at,staff.id)
        AND (ai.created_at,ai.id)<(${inbound}.created_at,${inbound}.id)
        ${preserveBookingAfterInformation}
    )
 )`;
}
module.exports={temporaryStaffConversationSql};

 )`;
 const activeBookingExchange = `(
   COALESCE(staff.content,'') !~* '(promo|promotion|promosi|discount|diskaun|voucher|coupon|sale|offer[[:space:]]+(starts?|ends?|expires?|valid)|trial[[:space:]]+price|closing|closes?|opening[[:space:]]+hours|operating[[:space:]]+hours|business[[:space:]]+hours|call[[:space:]]+me|phone[[:space:]]+me|contact[[:space:]]+me|schedule[[:space:]]+a[[:space:]]+call|促销|促銷|优惠|優惠|折扣|营业|營業|关门|關門|打烊|截止|到期|打电话|打電話)'
   AND    (COALESCE(staff.content,'') ~* '((^|[^[:alpha:]])(appointment|appointments|booking|booked|reschedule|rescheduling|time[[:space:]]+slot|temujanji|janji[[:space:]]+temu)([^[:alpha:]]|$)|预约|預約|约时间|約時間|改期|改约|改約|时段|時段)' OR ${naturalStaffTimeOffer})
   AND EXISTS (
     SELECT 1 FROM messages previous_customer
     WHERE previous_customer.contact_id=staff.contact_id
       AND previous_customer.role='user'
       AND (previous_customer.created_at,previous_customer.id)<(staff.created_at,staff.id)
       AND previous_customer.created_at>=staff.created_at-INTERVAL '30 minutes'
       AND COALESCE(previous_customer.content,'') ~* '((^|[^[:alpha:]])(book|booking|appointment|appointments|slot|schedule|reschedule|availability|available|visit|tomorrow|can[[:space:]]+i[[:space:]]+come|temujanji|janji[[:space:]]+temu|boleh[[:space:]]+datang)([^[:alpha:]]|$)|预约|預約|约时间|約時間|改期|改约|改約|明天|后天|後天|可以过来|可以過來|来店|來店|到店)'
   )
 )`;
 const conversationEvidence = appointmentOnly
   ? `((${persistedReminder} OR ${activeBookingExchange}) AND NOT ${newTreatmentTopic})`
   : `(
      COALESCE(staff.content,'') ~ '[?？]'
      OR COALESCE(staff.content,'') ~* '(confirm|comfirm|confirmed|booked|booking|appointment|预约|預約|确认|確認|已安排|slot|时段|時段|can[[:space:]]+[0-9]{1,2}([:.][0-9]{2})?[[:space:]]*(am|pm))'
      OR ${persistedReminder}
    )`;
 return `EXISTS (
  SELECT 1 FROM messages staff
  WHERE staff.contact_id=${contact}.id
    AND staff.role='assistant'
    AND staff.sent_by_username IS NOT NULL
    AND staff.sent_by_username<>'Follow-up automation'
    AND staff.whatsapp_message_id IS NOT NULL
    AND staff.is_automated_follow_up IS DISTINCT FROM TRUE
    AND COALESCE((to_jsonb(staff)->>'is_forwarded')::boolean,FALSE)=FALSE
    AND staff.delivery_status IS DISTINCT FROM 'failed'
    AND ${verifiedStaffReplySql("staff")}
    AND (staff.created_at,staff.id)<(${inbound}.created_at,${inbound}.id)
    AND staff.created_at>=${inbound}.created_at-INTERVAL '2 hours'
    AND (staff.media_mime_type IS NULL OR staff.media_mime_type NOT LIKE 'image/%')
    AND COALESCE(staff.content,'') !~* '(happy[[:space:]]+birthday|birthday|生日快乐|生日快樂|complimentary[[:space:]]+treat|本月限时优惠|本月限時優惠)'
    AND ${conversationEvidence}
    AND (
      EXISTS (
        SELECT 1 FROM messages previous_customer
        WHERE previous_customer.contact_id=staff.contact_id
          AND previous_customer.role='user'
          AND (previous_customer.created_at,previous_customer.id)<(staff.created_at,staff.id)
          AND previous_customer.created_at>=staff.created_at-INTERVAL '30 minutes'
      )
      OR ${persistedReminder}
    )
    AND NOT EXISTS (
      SELECT 1 FROM messages ai
      WHERE ai.contact_id=staff.contact_id AND ai.role='assistant'
        AND ai.sent_by_username IS NULL
        AND ai.is_automated_follow_up IS DISTINCT FROM TRUE
        AND (ai.created_at,ai.id)>(staff.created_at,staff.id)
        AND (ai.created_at,ai.id)<(${inbound}.created_at,${inbound}.id)
    )
 )`;
}
module.exports={temporaryStaffConversationSql};
