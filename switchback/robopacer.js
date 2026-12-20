/* A RoboPacer is a timed commitment, not an interval file. Keep the same
   calendar ID and plan association so a sync can only count the slot once. */
(function(root,factory) {
  if (typeof module==="object" && module.exports) module.exports=factory(require("./adaptive.js"),require("./planner.js"),require("./ride-profile.js"),require("./robopacer-rotation.js"));
  else root.RideRoboPacer=factory(root.RideAdaptive,root.RidePlanner,root.RideProfile,root.RidePacerRotation);
})(typeof window==="undefined"?undefined:window,function(A,P,profile,rotation) {
  "use strict";

  // Group labels only. The rider's watts come from their own recordings.
  // https://support.zwift.com/robopacer-faq-ryiF4hdWw
  const paces=Object.freeze({Sofia:.8,Taylor:1,Cruz:1.2,Mochi:1.4,Bernie:1.6,Miguel:1.8,Dani:2,
    Maria:2.2,Betty:2.4,Coco:2.6,Yumi:2.9,Jacques:3.2,Genie:3.7,Constance:4.2});
  const minimum=20;
  const accept=name=>Object.hasOwn(paces,name);
  const structured=reason=>({mode:"structured",reason});
  const watts=(percent,ftp)=>Math.round(percent*ftp/100)+" W";

  // Evaluate the actual exported targets. A session with sprints can have
  // the same overall IF as an uninterrupted endurance ride.
  function assess(w,ftp,match) {
    if (!(Number.isFinite(ftp) && ftp>0 && w.minutes>0)) return null;
    const focus=w.structure?.focus || w.type;
    if (!["recovery","endurance","tempo","sweetSpot","threshold"].includes(focus))
      return structured("These efforts need precise timing, cadence or power changes that a group cannot reproduce.");
    const model=profile.targets(w,ftp);
    const legacy=w.type==="endurance" && !w.structure && (!w.notes || /^Recovery week endurance: \d+ W NP target\./.test(w.notes));
    if (!model && !legacy)
      return structured("There are no reliable, timed power targets to match to a group.");
    const parts=model?.parts || [{a:0,b:w.minutes*60,seconds:w.minutes*60,from:w.ifactor*100,to:w.ifactor*100,kind:"steady"}];
    if (parts.some(p=>p.free || p.cadence))
      return structured("Stay with the original cadence cues or efforts by feel.");
    const main=parts.filter((p,i)=>!(i===0 && p.kind==="warmup") && !(i===parts.length-1 && p.kind==="cooldown"));
    if (!main.length || main.some(p=>p.from!==p.to) || parts.some(p=>Math.max(p.from,p.to)>94))
      return structured("Ramps inside the work set or efforts near and above threshold need closer power control.");
    const peak=Math.max(...main.map(p=>p.from));
    const flat=main.every(p=>p.from===peak);
    if (flat && w.type==="endurance" && peak>=55 && peak<=75 && w.minutes>=minimum &&
        parts.every(p=>Math.max(p.from,p.to)<=peak+2)) {
      const group=match(w.minutes,peak/100,{accept});
      if (group && group.medianNP/ftp<=.75 && group.medianNP/ftp>=.55)
        return {mode:"steady",match:group,target:peak};
    }
    // A practical minimum for group changes, not a Zwift cooldown. Short
    // recoveries are better spent riding than locating another group.
    const work=main.filter(p=>peak-p.from<=4);
    const first=work[0],last=work.at(-1);
    const gaps=main.filter(p=>p.a>first.a && p.a<last.a && !work.includes(p));
    if (work.length>4 || work.some(p=>p.seconds<480) || gaps.length!==work.length-1 ||
        work.slice(1).some((p,i)=>p.a-work[i].b<180) ||
        main.some(p=>!work.includes(p) && (p.from>62 || peak-p.from<8)))
      return structured("Group switches work best for up to four steady efforts of at least 8 minutes with 3 minutes or more to recover.");
    const target=work.reduce((s,p)=>s+p.from,0)/work.length;
    const workMatch=match(Math.max(...work.map(p=>p.seconds))/60,target/100,{block:true,accept});
    const close=(group,p)=>group && Math.abs(group.medianNP/ftp-p.from/100)<=.035 &&
      Math.abs(group.avgPower/ftp-p.from/100)<=.035;
    if (!work.every(p=>close(workMatch,p)) || (focus==="recovery" && workMatch.medianNP>ftp*target/100))
      return structured("No group has three consistent recordings close to "+watts(target,ftp)+
        " with enough time at this effort. Use your workout targets.");
    const easy=gaps.length && match(Math.max(...gaps.map(p=>p.seconds))/60,
      Math.min(...gaps.map(p=>p.from))/100,{block:true,accept});
    // If a recovery match is missing or too strong, drop out and free spin.
    // Never choose a harder group to complete a pair.
    const easyMatch=easy && easy.name!==workMatch.name && easy.medianNP<workMatch.medianNP &&
      gaps.every(p=>close(easy,p) && easy.medianNP<=ftp*p.from/100) ? easy : null;
    const groups=[workMatch,...(easyMatch?[easyMatch]:[])].map(g=>({...g,wkg:paces[g.name]}));
    const steps=parts.map(p=>({start:p.a,seconds:p.seconds,from:p.from,to:p.to,
      role:work.includes(p)?"work":gaps.includes(p)?"recovery":p.kind==="warmup"?"warm-up":p.kind==="cooldown"?"cool-down":"easy",
      name:work.includes(p)?workMatch.name:gaps.includes(p) && easyMatch?easyMatch.name:null}));
    return {mode:"guide",groups,steps,reps:work.length};
  }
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
    const result=A.replan(state.workouts,{...options(state,today),explanations,pacerAdvisor:assess});
    return explanations.get(result.workouts.find(row=>row.id===w.id));
  }

  function recommendation(state,w,today,evidence,availableMinutes=360) {
    if (!Number.isInteger(availableMinutes) || availableMinutes<minimum) return null;
    if (!w || w.plannedRide || w.fixed || w.adaptive && w.adaptive.level!=="extend" ||
        w.rideMode && w.rideMode!=="indoor" || w.date>P.addDays(today,6) ||
        !Number.isFinite(state.settings.ftp) || state.settings.ftp<=0 || !openSlot(state,w,today)) return null;
    // Use the same exact day, load and eligibility decision as Why this workout.
    // Re-evaluate from the current board at the point of replacement.
    const live=evidence===undefined ? currentEvidence(state,w,today) : evidence;
    if (!live?.pacing || !["normal","extend"].includes(live.level) || live.intenseDays>=3) return null;
    const plan=A.planForDate(A.seasonPlans(state.settings),w.date);
    const available=A.dayAvailability(plan,w.date);
    const limit=Math.min(360,availableMinutes,w.minutes,w.maxMinutes??Infinity,available?.minutes??Infinity);
    if (live.pacing.mode!=="steady") return limit>=w.minutes ? live.pacing : null;
    const p=live.pacing.match;
    if (w.type!=="endurance" || !(w.ifactor>=.55 && w.ifactor<=.75) ||
        !p || !accept(p.name) || !Number.isFinite(p.medianNP)) return null;
    const factor=Math.round(100*p.medianNP/state.settings.ftp)/100;
    if (factor<.55 || factor>.75) return null;
    // An otherwise good group can cost more stress per minute. Trim time
    // instead of silently increasing the planned stress or lowering its watts.
    const budget=P.stress(w);
    let maxMinutes=Math.floor(limit);
    if (P.stress({type:"endurance",ifactor:factor,minutes:maxMinutes})>budget)
      maxMinutes=5*Math.floor((budget*.6/factor**2+1e-8)/5);
    if (maxMinutes<minimum || P.stress({type:"endurance",ifactor:factor,minutes:maxMinutes})>budget) return null;
    const shorter=Math.max(minimum,5*Math.ceil(.75*maxMinutes/5));
    return {mode:"steady",...p,target:live.pacing.target,wkg:paces[p.name],ifactor:factor,maxMinutes,shorter,budget};
  }
  function offer(state,w,today,evidence,availableMinutes) {
    const result=recommendation(state,w,today,evidence,availableMinutes);
    return result?.mode==="steady" ? result : null;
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
    const schedule=rotation.lookup(w.date,startTime,P.clock.zone(state.settings),minutes,[p.name]);
    if (["boundary","invalid"].includes(schedule.status)) throw Error(schedule.reason);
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
  return {assess,recommendation,offer,replace:replacement,restore,hasOriginal,canRestore,minimum};
});
