/* Read-only calendar detail. Only the planner's own decision can explain a
   change. Records and overnight readings provide separately dated context. */
(function(root,factory) {
  if (typeof module==="object" && module.exports) module.exports=factory(require("./planner.js"),
    require("./adaptive.js"),require("./recovery.js"));
  else root.RideRestReason=factory(root.RidePlanner,root.RideAdaptive,root.RideRecovery);
})(globalThis,function(P,A,recovery) {
  "use strict";
  const esc=s=>String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
  const dateFormat=new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",timeZone:"UTC"});
  const dayFormat=new Intl.DateTimeFormat("en-US",{weekday:"long",timeZone:"UTC"});
  const date=d=>dateFormat.format(new Date(d+"T00:00:00Z"));
  const num=x=>Number(x.toFixed(2));
  const sum=(rows,key)=>rows.reduce((total,row)=>total+(row[key] || 0),0);
  const duration=minutes=>{
    const m=Math.round(minutes);
    return m<60 ? m+" min" : Math.floor(m/60)+"h"+(m%60 ? " "+m%60+"m" : "");
  };
  const name=title=>title?.length>58 ? title.slice(0,55).trimEnd()+"…" : title;
  const item=parts=>parts.filter(Boolean).join(" · ");
  const row=([label,value])=>"<div><dt>"+esc(label)+"</dt><dd>"+esc(value)+"</dd></div>";

  function schedule(w,plan) {
    const original=/^(?:builder|plan)-(\d{4}-\d{2}-\d{2})(?:-\d+)?$/.exec(w.id)?.[1];
    if (original && original!==w.date) return "This rest day moved from "+date(original)+". It keeps the recovery break on your updated calendar.";
    const linked=w.planId && w.planId===plan?.id && plan.source!=="inferred" && w.date>=plan.startDate && w.date<=plan.eventDate;
    const slot=linked && A.dayAvailability(plan,w.date);
    if (w.phase==="Time off" || slot?.timeOff) return "Your plan reserves this date for time off. No training is required.";
    const weekday=dayFormat.format(new Date(w.date+"T00:00:00Z"));
    if (original && !w.pinned && !w.fixed && slot?.minutes===0)
      return weekday+" is outside the riding days you chose for this plan. Switchback left the day open for recovery.";
    if (original && w.id.startsWith("builder-") && !w.pinned && !w.fixed && slot?.role && slot.minutes>0)
      return "Your schedule allows up to "+slot.minutes+" min on "+weekday+
        ". The plan builder leaves a rest day when fewer than 10 min fit the week’s limits.";
    if (/^recovery/i.test(w.phase)) return "Your recovery week includes this break to reduce your overall time on the bike.";
    if (/^taper/i.test(w.phase)) return "This break is part of your taper. The plan reduces training before your event.";
    return "Your "+(w.phase ? w.phase+" " : "")+"schedule already includes a recovery break on "+weekday+
      ". Recent readings are shown for context.";
  }

  function decision(w,e,today) {
    // Evidence is keyed to this exact forecast row. Historical and restored
    // prescriptions keep their saved reason, even if newer data differs.
    const change=w.adaptive;
    const saved=change.reason || "Switchback replaced the original session with rest. The original calculation is unavailable.";
    if (w.pinned || w.date<today || e?.level!==change.level || !e?.trigger) return saved;
    const t=e.trigger,prior=P.addDays(w.date,-1);
    const planned=e.priorLoad-e.priorRecorded;
    const split=planned>0.005 ? " ("+num(e.priorRecorded)+" recorded + "+num(planned)+" planned)" : "";
    if (t.kind==="rest") {
      return date(prior)+(split ? " is projected to reach " : " reached ")+num(e.priorLoad)+" load points"+split+
        ". Your full-rest threshold for this decision is "+num(t.restCutoff)+" points.";
    }
    if (t.kind==="hardPair") {
      return (e.projected ? "The forecast includes " : "You recorded ")+
        "two consecutive hard days. "+date(P.addDays(prior,-1))+" and "+date(prior)+" total "+
        num(e.twoDaysAgo+e.priorLoad)+" load points (threshold "+num(t.minPair)+"). "+
        date(prior)+" accounts for "+num(e.priorLoad)+" points"+split+" (minimum "+num(t.minPrevious)+").";
    }
    return saved;
  }

  function records(activities,zone,ftp,from,through) {
    const seen=new Set(),rows=[];
    for (const a of activities) {
      if (!a) continue;
      const day=A.recordedDay(a,zone);
      if (!day || day<from || day>through || !Number.isFinite(Date.parse(day+"T00:00:00Z"))) continue;
      const ids=[a.id,...(a.aliases || [])].filter(id=>id!=null && id!=="").map(String);
      const duplicate=ids.some(id=>seen.has(id));
      ids.forEach(id=>seen.add(id));
      if (duplicate) continue;
      const ride=A.isRecordedRide(a),display=A.withPowerLoad(a,ftp);
      const minutes=a.minutes>0 ? a.minutes : null;
      const scored=Number.isFinite(display.tss) && display.tss>=0;
      const missingZero=display.tss===0 && (display.tssSource || display.source ||
        (/^garmin-\d+$/.test(a.id) ? "Garmin Connect" : ""))==="Garmin Connect";
      const load=missingZero || (!scored && !minutes) ? null : A.activityLoad(display,ftp);
      const estimate=!scored || /estimat|reconstruct/i.test(display.tssSource || "");
      const power=a.np>0 ? Math.round(a.np)+" W normalized" : a.avgPower>0 ? Math.round(a.avgPower)+" W average" : "";
      rows.push({day,ride,minutes,load,estimate,power,title:name(a.title) || (ride?"Ride":a.sport || "Activity")});
    }
    return rows;
  }

  function loadLabel(rows,unit) {
    const scored=rows.filter(r=>r.load!=null);
    if (!scored.length) return "Load unavailable";
    return num(sum(scored,"load"))+" "+unit+(scored.length<rows.length ? " (partial)" : "")+
      (scored.some(r=>r.estimate) ? (scored.every(r=>r.estimate) ? " estimated" : " incl. estimates") : "");
  }

  function history(rows,from,end) {
    const rides=rows.filter(r=>r.ride),other=rows.filter(r=>!r.ride);
    const minutes=sum(rides,"minutes");
    const days=new Set(rides.map(r=>r.day)).size;
    const summary=rides.length ? item([rides.length+(rides.length===1?" ride":" rides")+
      (rides.length>1?" over "+days+(days===1?" day":" days"):""),
      minutes && duration(minutes)+(rides.some(r=>!r.minutes)?" recorded":""),
      loadLabel(rides,"TSS")]) : "No rides recorded in these seven days.";
    const lines=[[date(from)+" – "+date(end),summary]];
    // Show the most recent day and the largest other effort, even on a double day.
    rides.sort((a,b)=>b.day.localeCompare(a.day) || b.load-a.load);
    const latest=rides.shift(),largest=rides.sort((a,b)=>b.load-a.load)[0];
    for (const r of [latest,largest].filter(Boolean)) {
      lines.push([date(r.day),item([r.title,r.minutes && duration(r.minutes),loadLabel([r],"TSS"),r.power])]);
    }
    if (other.length) lines.push(["Other training",item([other.length+(other.length===1?" activity":" activities"),
      loadLabel(other,"load points")])]);
    return lines;
  }

  function readings(wellness,asOf) {
    const map=recovery.measurements(wellness,asOf);
    const rows=Array.from(map,([date,r])=>({date,...r}));
    const labels={sleepMinutes:"Sleep",hrv:"Overnight HRV",restingHR:"Resting HR"};
    const since=P.addDays(asOf,-2);
    const stamp=rows.filter(r=>r.date>=since && Object.keys(labels).some(key=>r[key]>0))
      .map(r=>r.date).sort().pop();
    if (!stamp) return "";
    const signals=A.wellnessSignals(rows,stamp).filter(s=>s.value!=null);
    const values=signals.map(s=>{
      const fmt=n=>s.key==="sleepMinutes" ? duration(n) : num(n)+(s.key==="hrv"?" ms":" bpm");
      return [labels[s.key],fmt(s.value)+(s.baseline ? " vs "+fmt(s.baseline)+" usual ("+s.days+" readings)" : "")];
    });
    const note=signals.some(s=>s.baseline) ? "Usual is the median of at least 7 readings in the previous 28 days." :
      "A personal comparison needs at least 7 readings in the previous 28 days.";
    return '<details class="rest-readings"><summary>Recovery readings · '+date(stamp)+
      '</summary><dl>'+values.map(row).join("")+'</dl><p>'+note+'</p></details>';
  }

  function render(w,{today,plan,ftp,zone,activities=[],workouts=[],wellness=[],evidence}={}) {
    if (w?.type!=="rest" || A.isPaused(w) || A.isAwayMarker(w) || !today || !w.date) return "";
    const asOf=w.date<today ? w.date : today;
    const end=w.date<=today ? P.addDays(w.date,-1) : today,from=P.addDays(end,-6);
    const recordsToDate=records(activities,zone,ftp,from,asOf);
    const sameDay=recordsToDate.filter(r=>r.day===w.date && r.ride);
    const prior=recordsToDate.filter(r=>r.day<=end);
    const changed=w.adaptive?.base?.minutes>0;
    const reason=changed ? decision(w,evidence,today) : schedule(w,plan);
    const lines=[];
    if (changed) {
      const base=w.adaptive.base;
      lines.push(["Replaced",item([name(base.title),duration(base.minutes),P.stress(base)>0 && P.stress(base)+" TSS planned"])]);
    }
    if (sameDay.length) lines.push(["Also recorded",item([date(w.date),loadLabel(sameDay,"TSS"),"Excluded from the prior week below"])]);
    if (w.date>=today) {
      const horizon=P.addDays(w.date,7);
      const matches=A.matchPlannedRides(workouts,activities,zone);
      const upcoming=workouts.filter(r=>r.date>=w.date && r.date<=horizon && r.minutes>0 &&
        (Object.hasOwn(P.rideTypes,r.type) || r.type==="race" || r.plannedRide) &&
        !r.done && !matches.has(r.id) && r.followUp?.choice!=="replace" && !A.isPaused(r))
        .sort((a,b)=>a.date.localeCompare(b.date));
      const next=upcoming[0];
      if (next) lines.push([next.date===w.date ? "Also scheduled" : "Next planned ride",
        item([date(next.date),name(next.title),duration(next.minutes),P.stress(next)>0 && P.stress(next)+" TSS planned"])]);
    }
    return '<section class="workout-why rest-reason" data-rest-reason><header><h3>Why this rest day?</h3><strong>'+
      (changed?"Adaptive rest":"Scheduled rest")+'</strong></header><p>'+esc(reason)+'</p>'+
      (lines.length ? "<dl>"+lines.map(row).join("")+"</dl>" : "")+
      '<h4>Recent training · recorded activities</h4><dl>'+history(prior,from,end).map(row).join("")+'</dl>'+
      readings(wellness,asOf)+'</section>';
  }
  return {render};
});
