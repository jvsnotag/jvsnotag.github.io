/* A RoboPacer is a timed commitment, not an interval file. Keep the same
   calendar ID and plan association so a sync can only count the slot once. */
(function(root,factory) {
  if (typeof module==="object" && module.exports) module.exports=factory(require("./adaptive.js"),require("./planner.js"));
  else root.RideRoboPacer=factory(root.RideAdaptive,root.RidePlanner);
})(typeof window==="undefined"?undefined:window,function(A,P) {
  "use strict";

  // Group labels only. The rider's watts come from their own recordings.
  // https://support.zwift.com/robopacer-faq-ryiF4hdWw
  const paces=Object.freeze({Sofia:.8,Taylor:1,Cruz:1.2,Mochi:1.4,Bernie:1.6,Miguel:1.8,Dani:2,
    Maria:2.2,Betty:2.4,Coco:2.6,Yumi:2.9,Jacques:3.2,Genie:3.7,Constance:4.2});
  const minimum=20;
  const minute=time=>Number(time.slice(0,2))*60+Number(time.slice(3));
  const originalFields=["title","minutes","type","ifactor","tss","notes","structure"];
  const originalDose=w=>Object.fromEntries(originalFields.filter(k=>w[k]!=null).map(k=>[k,w[k]]));
  const options=(state,today)=>({plan:state.settings.plan,plans:state.settings.plans,
    weeklyHours:state.settings.plans?.length ? undefined : state.settings.plan?.weeklyHours,...state.settings.adaptive,
    today,activities:state.activities,wellness:state.wellness || [],ftp:state.settings.ftp,
    rideReviews:state.settings.rideReviews,timeZone:P.clock.zone(state.settings)});

  function recorded(state,w) {
    const zone=P.clock.zone(state.settings);
    return state.activities.some(a=>A.isRecordedRide(a) && A.recordedDay(a,zone)===w.date);
  }
  function openSlot(state,w,today) {
    if (!w || w.date<today || w.done || w.followUp || w.pinned || w.estimated===false || w.eventId ||
        !state.workouts.includes(w) || recorded(state,w)) return false;
    const plans=A.seasonPlans(state.settings);
    if (A.isAway(state.workouts,plans,w.date) || plans.some(p=>p.events?.some(e=>e.date===w.date))) return false;
    return !state.workouts.some(r=>r!==w && r.date===w.date && r.type!=="rest" && !r.plannedRide &&
      r.followUp?.choice!=="replace");
  }
  function currentEvidence(state,w,today) {
    const explanations=new WeakMap();
    const result=A.replan(state.workouts,{...options(state,today),explanations});
    return explanations.get(result.workouts.find(row=>row.id===w.id));
  }

  function offer(state,w,today,evidence,availableMinutes=360) {
    if (!Number.isInteger(availableMinutes) || availableMinutes<minimum) return null;
    if (!w || w.type!=="endurance" || w.plannedRide || w.fixed || w.adaptive && w.adaptive.level!=="extend" ||
        w.rideMode && w.rideMode!=="indoor" || w.structure && w.structure.templateId!=="generated-endurance" ||
        w.date>P.addDays(today,6) || !(w.minutes>=minimum && w.ifactor>=.55 && w.ifactor<=.75) ||
        !Number.isFinite(state.settings.ftp) || state.settings.ftp<=0 || !openSlot(state,w,today)) return null;
    // Use the same exact day, load and eligibility decision as Why this workout.
    // Re-evaluate from the current board at the point of replacement.
    const live=evidence===undefined ? currentEvidence(state,w,today) : evidence;
    const p=live?.pacer;
    if (!p || !Object.hasOwn(paces,p.name) || !["normal","extend"].includes(live.level) ||
        live.intenseDays>=3 || !Number.isFinite(p.medianNP)) return null;
    const plan=A.planForDate(A.seasonPlans(state.settings),w.date);
    const available=A.dayAvailability(plan,w.date);
    const factor=Math.round(100*p.medianNP/state.settings.ftp)/100;
    if (factor<.55 || factor>.75) return null;
    // An otherwise good group can cost more stress per minute. Trim time
    // instead of silently increasing the planned stress or lowering its watts.
    const budget=P.stress(w);
    const limit=Math.min(360,availableMinutes,w.minutes,w.maxMinutes??Infinity,available?.minutes??Infinity);
    let maxMinutes=Math.floor(limit);
    if (P.stress({type:"endurance",ifactor:factor,minutes:maxMinutes})>budget)
      maxMinutes=5*Math.floor((budget*.6/factor**2+1e-8)/5);
    if (maxMinutes<minimum || P.stress({type:"endurance",ifactor:factor,minutes:maxMinutes})>budget) return null;
    const shorter=Math.max(minimum,5*Math.ceil(.75*maxMinutes/5));
    return {...p,wkg:paces[p.name],ifactor:factor,maxMinutes,shorter,budget};
  }

  function overlap(workouts,w,startTime,minutes) {
    const start=minute(startTime),end=start+minutes;
    const prior=P.addDays(w.date,-1);
    if (end>1440) return "Finish by midnight so the whole ride fits on this date.";
    for (const row of workouts) {
      if (row===w || !row.plannedRide || (row.date!==w.date && row.date!==prior)) continue;
      const other=minute(row.plannedRide.startTime)-(row.date===prior ? 1440 : 0);
      if (start<other+row.minutes && other<end) return "That time overlaps another planned ride. Choose a different start or duration.";
    }
    return "";
  }

  function replacement(state,w,today,{startTime,minutes,leadIn=0},availableMinutes) {
    const p=offer(state,w,today,undefined,availableMinutes);
    if (!p) throw Error("This workout no longer has a matching RoboPacer. Review the calendar again.");
    if (typeof startTime!=="string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime))
      throw Error("Enter a start time for the full ride.");
    if (!Number.isInteger(minutes) || minutes<minimum || minutes>p.maxMinutes)
      throw Error("Choose a total duration between "+minimum+" and "+p.maxMinutes+" minutes.");
    if (!Number.isInteger(leadIn) || leadIn<0 || leadIn>minutes-minimum)
      throw Error("Leave at least "+minimum+" minutes with "+p.name+" after the free ride.");
    const conflict=overlap(state.workouts,w,startTime,minutes);
    if (conflict) throw Error(conflict);
    const {adaptive,structure,notes,tss,workoutHistory=[],...slot}=w;
    const first={dose:originalDose(w),...(adaptive?{adaptive}:{})};
    const next={...slot,type:"endurance",title:"Zwift · RoboPacer "+p.name+" ("+p.wkg.toFixed(1)+" W/kg)",
      minutes,ifactor:p.ifactor,fixed:true,estimated:true,plannedRide:{startTime,kind:"endurance"},
      workoutHistory:[first,...workoutHistory].slice(0,12)};
    if (leadIn) next.notes=leadIn+" min free ride, then "+(minutes-leadIn)+" min with "+p.name+". Record as one ride.";
    next.tss=P.stress(next);
    const matches=A.matchPlannedRides([...state.workouts.filter(row=>row!==w),next],state.activities,P.clock.zone(state.settings));
    if (matches.has(w.id)) throw Error("A recording already matches this time. Review the calendar before replacing this workout.");
    return next;
  }

  // Ordinary timed rides do not carry a previous prescription. Keep the
  // restoration available when a rider edits the pacer's title or start time.
  function hasOriginal(w) {
    return !!w?.plannedRide && w.fixed===true && w.workoutHistory?.[0]?.dose?.type==="endurance";
  }
  function canRestore(state,w,today) {
    return hasOriginal(w) && openSlot(state,w,today) &&
      !A.matchPlannedRides(state.workouts,state.activities,P.clock.zone(state.settings)).has(w.id);
  }
  function restore(state,w,today) {
    if (!canRestore(state,w,today)) throw Error("This ride can no longer be restored. Review its date and recordings.");
    const {plannedRide,fixed,workoutHistory,...slot}=w;
    for (const k of originalFields) delete slot[k];
    const [first,...history]=workoutHistory;
    return {...slot,...first.dose,...(first.adaptive?{adaptive:first.adaptive}:{}),
      ...(history.length?{workoutHistory:history}:{})};
  }
  return {offer,replace:replacement,restore,hasOriginal,canRestore,minimum};
});
