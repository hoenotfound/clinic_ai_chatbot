"use strict";
const {quietHoursStatus,normalizeQuietHours}=require("./quietHours");

const SAFE_END_MINUTES=23*60+30;
const DUE_AFTER_HOURS=22;
const PRICING_PRIORITY_MS=45*60000;
// Only for a confirmed 20h follow-up sent at quiet-hour reopening, when
// the usual 45m gap would make an otherwise eligible pricing send expire.
const QUIET_OPEN_COLLISION_GAP_MINUTES=5;
const QUIET_OPEN_FOLLOWUP_GRACE_MINUTES=10;
const QUIET_EVENING_LEAD_MINUTES=40;

// A pricing graphic is the last service-window message, not an early offer.
// A non-quiet due time is 22 hours after the last inbound. If it lands
// during 00:00-07:00 MYT, prefer the prior 23:20 after 20 hours,
// or the next 07:00 if safe. If reopening is already too late, use
// the prior evening rather than knowingly losing the service window.
// Never extend a WhatsApp freeform window or override consent/booking rules.
function dueAt(candidate,quietHours=normalizeQuietHours()){
  const source=new Date(candidate.source_at).getTime();
  if(!Number.isFinite(source))return null;
  let due=source+DUE_AFTER_HOURS*3600000;
  const safeEnd=source+SAFE_END_MINUTES*60000;
  const quiet=quietHoursStatus(new Date(due),quietHours);
  let shiftedToOpening=false;
  if(quiet.active){
    if(!quietHours.enabled || quietHours.start!=="00:00" ||
       quietHours.end!=="07:00" || !quiet.endsAt)return null;
    // The prior 23:20 MYT offer is acceptable only once a customer has
    // already waited at least 20 hours, or reopening is beyond the safe
    // cutoff. For other morning enquiries, preserve the later 07:00 target.
    // The fallback is only for an otherwise impossible quiet-hour window.
    const opens=Date.parse(quiet.endsAt);
    if(!Number.isFinite(opens))return null;
    const previousEvening=opens-(7*60+QUIET_EVENING_LEAD_MINUTES)*60000; // 23:20 MYT
    due=previousEvening>=source+20*3600000 || opens>=safeEnd
      ?previousEvening:opens;
    shiftedToOpening=due===opens;
  }
  const last=candidate.last_automation_at?new Date(candidate.last_automation_at).getTime():NaN;
  if(Number.isFinite(last)){
    const ordinaryDue=Math.max(due,last+45*60000);
    // Restrict the shorter gap to a 20h service reminder accepted during the
    // first ten minutes after reopening, and only if the normal gap cannot
    // fit. The remaining 24h, billing, sender and promo checks are unchanged.
    const openingCollision=shiftedToOpening &&
      String(candidate.last_automation_slot_hours||"")==="20" &&
      last>=due && last<=due+QUIET_OPEN_FOLLOWUP_GRACE_MINUTES*60000 &&
      ordinaryDue>=safeEnd &&
      last+QUIET_OPEN_COLLISION_GAP_MINUTES*60000<safeEnd;
    // A late 20h nudge can also collide with the previous-evening
    // fallback. Shorten only the known final service nudge gap, only if
    // the usual gap would lose the window and the shorter gap is legal.
    const shortDue=Math.max(due,last+QUIET_OPEN_COLLISION_GAP_MINUTES*60000);
    const ordinaryQuiet=quietHoursStatus(new Date(ordinaryDue),quietHours);
    const ordinaryNext=ordinaryQuiet.active?Date.parse(ordinaryQuiet.endsAt||""):ordinaryDue;
    const eveningCollision=!shiftedToOpening &&
      String(candidate.last_automation_slot_hours||"")==="20" &&
      Number.isFinite(ordinaryNext) && ordinaryNext>=safeEnd &&
      shortDue<safeEnd && !quietHoursStatus(new Date(shortDue),quietHours).active;
    due=openingCollision||eveningCollision ?shortDue:ordinaryDue;
  }
  // A prior accepted message may push the earliest safe send into quiet
  // hours. Use only their actual next end, never a guessed earlier time.
  const afterGap=quietHoursStatus(new Date(due),quietHours);
  if(afterGap.active){
    if(!afterGap.endsAt)return null;
    due=Date.parse(afterGap.endsAt);
  }
  // The last 30 minutes are reserved for Meta latency and policy checks.
  // Equality is not safe: beforeEnd() refuses it too.
  if(!Number.isFinite(due) || due>=safeEnd ||
      quietHoursStatus(new Date(due),quietHours).active)return null;
  return new Date(due);
}
function beforeEnd(candidate,now=new Date()){
  const start=new Date(candidate.source_at).getTime();
  const at=new Date(now).getTime();
  return Number.isFinite(start)&&Number.isFinite(at)&&
    at>=start && at<start+SAFE_END_MINUTES*60000;
}

// Conservative bounds for a single conditional SQL projection. These cannot
// authorize a send. If a different timezone/schedule cannot be bounded safely,
// use the original full read. The exact per-candidate calculation remains dueAt.
function detailDiscoveryBounds(now,quietHours,reservePriority=false){
  const at=new Date(now).getTime();
  const quiet=normalizeQuietHours(quietHours);
  if(!Number.isFinite(at)||!quiet)return null;
  const horizon=at+(reservePriority?PRICING_PRIORITY_MS:0);
  let baseHorizon=horizon;
  if(quiet.enabled){
    if(quiet.start!=="00:00" || quiet.end!=="07:00")return null;
    const current=quietHoursStatus(new Date(horizon),quiet);
    // Only use the fixed Malaysia clock for the previous-evening bound.
    if(current.timeZone!=="Asia/Kuala_Lumpur")return null;
    const after=quietHoursStatus(new Date(horizon+QUIET_EVENING_LEAD_MINUTES*60000),quiet);
    // A base 22h deadline in the quiet window may move to the previous
    // 23:20, so include any such base deadline conservatively.
    for(const status of [current,after]){
      if(status.active && status.endsAt)baseHorizon=Math.max(baseHorizon,Date.parse(status.endsAt));
    }
  }
  return {
    sourceAtOrBefore:new Date(baseHorizon-DUE_AFTER_HOURS*3600000).toISOString(),
    // Every successful spacing path waits at least the 5-minute exception.
    automationAtOrBefore:new Date(horizon-QUIET_OPEN_COLLISION_GAP_MINUTES*60000).toISOString(),
    retryAtOrBefore:new Date(at).toISOString(),
    reservePriority:Boolean(reservePriority),
  };
}

function timingDecision(candidate,quietHours,now=new Date()){
  const due=dueAt(candidate,quietHours);
  if(!beforeEnd(candidate,now) || !due)
    return {allowed:false,reason:"pricing_timing_no_safe_window",nextAt:null};
  const quiet=quietHoursStatus(now,quietHours);
  const next=quiet.active ? Math.max(due.getTime(),Date.parse(quiet.endsAt||"")) : due.getTime();
  if(!Number.isFinite(next) || !beforeEnd(candidate,new Date(next)))
    return {allowed:false,reason:"pricing_timing_no_safe_window",nextAt:null};
  if(next>new Date(now).getTime())
    return {allowed:false,reason:"pricing_timing_wait",nextAt:new Date(next).toISOString()};
  return {allowed:true};
}
module.exports={dueAt,beforeEnd,timingDecision,detailDiscoveryBounds,PRICING_PRIORITY_MS};
