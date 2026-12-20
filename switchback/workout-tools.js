/* Preview single rides and replacements against the same plan used by Garmin sync. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./workout-library.js"),require("./planner.js"));
  else root.RideWorkoutTools = factory(root.RideWorkoutLibrary,root.RidePlanner);
})(typeof window === "undefined" ? undefined : window, function (library,planner) {
  "use strict";

  const zones = library.focuses;
  const difficultyNames = ["Easier", "Standard", "Harder"];
  const recoveryLoad=85, recoveryIntensity=.80, longRideMinutes=150, spacingDays=2;
  // Only the exact object accepted from a preview may reuse that rationale.
  // A replacement or a reload can have the same ID with different inputs.
  const generations=new WeakMap();
  const generationFor=workout=>generations.get(workout);
  const steadyNotes = {
    recovery:"Keep the pedals turning easily and skip the surges. Full rest is an option.",
    endurance:"Steady, conversational riding on a flat route or with an easy Zwift group."
  };
  const choices = {
    tempo:{power:[78,84,88], effort:[5,8,12], gap:3},
    threshold:{power:[90,96,100], effort:[4,6,8], gap:3},
    vo2:{power:[105,110,115], effort:[2,3,4], gap:3}
  };
  function dayOffset(day,n) {
    return new Date(Date.parse(day+'T00:00:00Z') + n*86400000).toISOString().slice(0,10);
  }
  function validDate(s) {
    return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && dayOffset(s,0) === s;
  }
  function prescription(type,minutes,difficulty,decisionRows) {
    if ((!steadyNotes[type] && !choices[type]) || !Number.isInteger(minutes) || minutes < 15 || minutes > 360 || ![0,1,2].includes(difficulty)) {
      throw new Error("Choose a cycling focus and between 15 and 360 minutes.");
    }
    if (steadyNotes[type]) {
      const ifactor = (type === "recovery" ? [.45,.50,.55] : [.60,.65,.70])[difficulty];
      decisionRows?.push(["Steady effort",`${difficultyNames[difficulty]} ${type} sets a steady target of ${Math.round(ifactor*100)}% FTP for ${minutes} min.`]);
      return {type,minutes,ifactor,title:zones[type] + (type === "recovery" ? " spin" : " ride"),notes:steadyNotes[type]};
    }
    const zone = choices[type], gap = zone.gap, power = zone.power[difficulty];
    const effort = Math.min(zone.effort[difficulty], Math.floor((minutes-8-gap)/2));
    const reps = Math.min(type === "vo2" ? 6 : 4, Math.floor((minutes-8+gap)/(effort+gap)));
    const hard = reps*effort, recovering = (reps-1)*gap;
    decisionRows?.push(["Repeat choice",`${difficultyNames[difficulty]} targets ${power}% FTP. Reserving 8 min for easier riding leaves ${minutes-8} min for ${reps} × ${effort} min of work and ${recovering} min between efforts.`]);
    // Fourth-power weighting approximates NP for the work, recoveries and aerobic filler.
    const ifactor = +Math.pow((hard*(power/100)**4 + recovering*.55**4 + (minutes-hard-recovering)*.56**4)/minutes,.25).toFixed(2);
    return {type,minutes,ifactor,title:`${zones[type]} ${reps} × ${effort} min`,
      notes:`Ride ${reps} x ${effort} min at ${power-2}-${power+2}% FTP, with ${gap} min easy between efforts.`};
  }

  function weekEvidence(activities,date,today,ftp,adaptive) {
    const end = date < today ? date : today;
    const start = dayOffset(end,-6);
    const rows = activities.filter(a=>a.date>=start && a.date<=end);
    const scored = rows.filter(a=>Number.isFinite(a.tss));
    const load = Math.round(rows.reduce((total,a)=>total+adaptive.activityLoad(a,ftp),0));
    return {start,end,count:rows.length,scored:scored.length,load};
  }
  function nextId(workouts,date) {
    const stem = 'session-'+date;
    const ids = new Set(workouts.map(w=>w.id));
    let id = stem, ordinal = 1;
    while (ids.has(id)) id = stem+'-'+ ++ordinal;
    return id;
  }
  function recommendedFocus(state,date,previous,phase,adaptive,plan,availability,commitment,decisionRows) {
    if (commitment && !previous) {
      const signals=[];
      if (commitment.tss>=recoveryLoad) signals.push(`${Math.round(commitment.tss*10)/10} estimated TSS (threshold ${recoveryLoad})`);
      if (commitment.ifactor>=recoveryIntensity) signals.push(`an intensity factor of ${Number(commitment.ifactor).toFixed(2)} (threshold ${recoveryIntensity.toFixed(2)})`);
      return {type:"recovery",focusReason:`Another ride that day has ${signals.join(" and ")}. Reaching ${signals.length===1?"that":"either"} threshold makes the extra ride a recovery spin.`};
    }
    if (previous?.type==='rest') return {type:"recovery",focusReason:"The calendar already reserves this day for rest."};
    const recent = state.activities.filter(a=>a.date>=dayOffset(date,-7) && a.date<date);
    const yesterday = dayOffset(date,-1);
    const prior=recent.filter(a=>a.date===yesterday);
    const priorLoad=prior.reduce((sum,a)=>sum + adaptive.activityLoad(a,state.settings?.ftp),0);
    if (priorLoad >= recoveryLoad) {
      const count=prior.length>1 ? ` across ${prior.length} activities` : "";
      return {type:"recovery",focusReason:`The previous day totaled ${Number(priorLoad.toFixed(1))} load points${count}. At ${recoveryLoad} or more, Switchback suggests a recovery spin.`};
    }
    const original = previous?.adaptive?.base || previous;
    if (original && Object.hasOwn(zones,original.type)) {
      const type=original.structure?.focus || original.type;
      return {type,focusReason:`This alternate keeps the original ${zones[type]} focus.`};
    }
    const quality = new Set(['race','vo2','tempo','threshold']);
    const nearSession = state.workouts.find(w=>w.date>=dayOffset(date,-spacingDays) && w.date<=dayOffset(date,spacingDays) && (quality.has(w.type)||w.minutes>=longRideMinutes));
    const rideDays = new Set(recent.filter(adaptive.isRecordedRide).map(a=>a.date));
    if (nearSession) {
      const gap=Math.round((Date.parse(nearSession.date)-Date.parse(date))/86400000);
      const session=nearSession.minutes>=longRideMinutes ? `A ${nearSession.minutes}-minute session (long rides start at ${longRideMinutes} min)` :
        nearSession.type==="race" ? "A race" : `A ${zones[nearSession.type]} workout`;
      const when=gap===0 ? "on this day" : `${Math.abs(gap)} ${Math.abs(gap)===1?"day":"days"} ${gap<0?"before":"after"} this ride`;
      return {type:"endurance",focusReason:`${session} falls ${when}. Endurance avoids adding intervals within ${spacingDays} days of it.`};
    }
    if (rideDays.size<2) return {type:"endurance",focusReason:`The seven days before this date include ${rideDays.size ? "one recorded riding day" : "no recorded rides"}. Switchback suggests endurance with fewer than two riding days on record.`};
    if (/recover|taper/i.test(phase)) return {type:"endurance",focusReason:`Your ${phase} phase calls for lighter training. Endurance keeps the effort steady.`};
    if (availability && availability.role !== 'quality') return {type:"endurance",focusReason:"Your plan leaves intervals off this day, so the suggestion stays aerobic."};
    decisionRows.push(["Spacing",`You rode on ${rideDays.size} of the previous 7 days, meeting the 2-day minimum. No hard session or ride of ${longRideMinutes} min or more falls within ${spacingDays} days.`]);
    if (availability?.role === 'quality' && plan?.goal === 'vo2') return {type:"vo2",focusReason:"Your plan sets this day aside for harder work. VO₂ max intervals match your goal of improving aerobic power."};
    if (/build/i.test(phase)) return {type:"threshold",focusReason:"Your Build phase has room for a harder session. Threshold intervals work on holding a strong, steady pace."};
    if (/race prep|specialty/i.test(phase)) return {type:"tempo",focusReason:"Tempo lets you practice sustained pacing as you prepare to race."};
    return {type:"endurance",focusReason:"Endurance is the starting point when the plan has no specific interval focus for this day."};
  }
  function preview(state,options,adaptive) {
    const zone=planner.clock.zone(state.settings);
    state={...state,activities:state.activities.map(a=>adaptive.inTimeZone(a,zone))};
    const {date,today,workoutId,focus="auto",difficulty=1,minutes=60,structured=false,rideMode} = options;
    if (!validDate(date) || !validDate(today) || date < today) throw new Error("Choose today or a future date.");
    const occupying = state.workouts.filter(w=>w.date===date);
    const timed = occupying.some(w=>w.plannedRide);
    const previous = workoutId ? occupying.find(w=>w.id===workoutId) :
      structured && (timed || occupying.length>1) ? undefined : occupying[0];
    if (workoutId && !previous) throw new Error("The selected workout moved. Reopen it on the calendar.");
    const plan = adaptive.planForDate(adaptive.seasonPlans(state.settings || {}),date);
    const availability = adaptive.dayAvailability(plan,date);
    const evidence = weekEvidence(state.activities,date,today,state.settings?.ftp,adaptive);
    if (availability?.timeOff || occupying.some(adaptive.isAwayMarker)) {
      const blocked="This date is reserved for time off. Choose another date or edit the break.";
      const workout={type:"rest",date,minutes:0,title:"Time away"};
      return {workout,previous,workouts:state.workouts,blocked,evidence,changedElsewhere:[]};
    }
    const protectedDay = previous && (previous.fixed || previous.done || previous.pinned || previous.estimated===false ||
      previous.followUp?.choice==='replace' || previous.type === 'race' || previous.type==='strength');
    const blocked = !structured && occupying.length>1 ? "This date already has multiple sessions." : protectedDay ? "This date has a protected session." :
      state.activities.some(a=>a.date===date && adaptive.isRecordedRide(a)) ? "This date already has a recorded ride." :
      previous?.type==='rest' || (!previous && availability?.minutes===0) ? "Your plan reserves this date for rest." : "";
    const phase = previous?.phase || state.workouts.filter(w=>w.date>=dayOffset(date,-6) && w.date<=date && w.phase)
      .sort((a,b)=>b.date.localeCompare(a.date))[0]?.phase || "";
    const decisionRows=[];
    const hardCommitment = occupying.find(w=>w.plannedRide && (w.tss>=recoveryLoad || w.ifactor>=recoveryIntensity));
    const {type,focusReason} = focus==='auto' ? recommendedFocus(state,date,previous,phase,adaptive,plan,availability,hardCommitment,decisionRows) :
      {type:focus,focusReason:`You selected ${zones[focus]} as the focus for this workout.`};
    const requested = Number(minutes);
    if (!Number.isInteger(requested) || requested < 15 || requested > 360) throw new Error("Choose between 15 and 360 minutes.");
    // Moving an existing ride onto a rest day is an explicit calendar edit. Its
    // own ceiling still applies if no weekly slot is available on the new day.
    const ceiling = availability?.minutes || (previous?.planId && previous.maxMinutes) || 360;
    const progress = library.progression(state.settings?.rideReviews, type, today);
    const length = Math.min(requested,ceiling);
    const recipe = structured || progress.latest || (!choices[type] && !steadyNotes[type]) ?
      library.prescription(library.generate({focus:type,minutes:length,effort:Number(difficulty),progress,decisionRows})) :
      prescription(type,length,Number(difficulty),decisionRows);
    // Replacing an alternate establishes a fresh baseline for future Garmin updates.
    const workout = {id:previous?.id || nextId(state.workouts,date),date,...recipe,maxMinutes:recipe.minutes,estimated:true};
    if (phase) workout.phase = phase;
    if (previous?.planId) workout.planId = previous.planId;
    if (rideMode && ["indoor","outdoor"].includes(rideMode)) workout.rideMode = rideMode;
    else if (previous?.rideMode) workout.rideMode = previous.rideMode;
    const list = state.workouts.filter(w=>w.id!==previous?.id).concat(workout).sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
    const explanations=new WeakMap();
    const result = adaptive.replan(list,{...state.settings?.adaptive,today,timeZone:zone,ftp:state.settings?.ftp,plan:state.settings?.plan,plans:state.settings?.plans,explanations,
      activities:state.activities,rideReviews:state.settings?.rideReviews,wellness:state.wellness || []});
    const selected = result.workouts.find(w=>w.id===workout.id);
    const changedElsewhere = result.changes.filter(change=>change.id!==workout.id);
    const timing = [];
    if (length < requested) timing.push(`You requested ${requested} minutes. ${availability?.minutes ? "Your plan for this day" : "The original workout"} allows up to ${length} minutes.`);
    if (type==="endurance" && progress.latest && recipe.minutes < length) {
      timing.push(`The ${recipe.minutes}-minute target uses your last comparable ride of ${progress.latest.minutes} minutes${Number(difficulty)===0 ? " and the Easier setting" : ""}.`);
    }
    const progressNote = type!=="recovery" && Object.hasOwn(library.reviewFocuses,type) ? progress.explanation : "";
    const generation={focusReason,durationNote:timing.join(" "),progressNote,decisionRows};
    if (!blocked) generations.set(selected,generation);
    return {workout:selected,previous,workouts:result.workouts,blocked,evidence,changedElsewhere,day:result.days[date],
      ...generation,liveEvidence:explanations.get(selected)};
  }

  function open({getState,today,canEdit,apply,workoutId,date=today,minutes=60,focus='auto',offer,pacerOption,openPacer}) {
    const initial = getState().workouts.find(w=>w.id===workoutId);
    const dialog = document.createElement('dialog');
    dialog.className = 'workout-picker';
    dialog.setAttribute('closedby', 'closerequest');
    dialog.setAttribute('aria-labelledby','workout-picker-title');
    // All interpolated options and UI markup are application-owned constants.
    dialog.innerHTML = `<div class="dialog-frame"><div class="dialog-head"><h2 id="workout-picker-title">${workoutId?'Find an alternate':'Create workout'}</h2><button class="icon-button" data-close aria-label="Close">×</button></div>
      <div class="dialog-main"><div class="dialog-scroll">
      <div class="field-grid"><label class="field">Workout date<input data-date type="date"></label>
      <label class="field">Available minutes<input data-minutes type="number" min="15" max="360" step="1"></label>
      <label class="field">Focus<select data-focus><option value="auto">Use plan and recent rides</option>${Object.entries(zones).map(([v,n])=>`<option value="${v}">${n}</option>`).join('')}</select></label>
      <label class="field">Difficulty<select data-dose>${difficultyNames.map((label,i)=>`<option value="${i}">${label}</option>`).join('')}</select></label>
      <label class="field">Ride indoors or outside<select data-mode><option value="">Keep calendar format</option><option value="indoor">Indoor · Zwift</option><option value="outdoor">Outdoor · Show power targets</option></select></label></div>
      <section class="workout-choice" aria-live="polite"><h3 data-title></h3><div data-metrics></div><p data-notes></p><div data-why></div></section>
      <div data-pacer hidden></div>
      <p data-week class="workout-context"></p><p data-impact class="workout-context"></p><p data-message role="status"></p>
      </div>
      <div class="dialog-actions"><button type="button" class="button" data-fit>Download Garmin .fit</button><button type="button" class="button" data-export>Download .zwo</button><button class="button primary" data-apply>Schedule workout</button></div></div></div>`;
    const el = key=>dialog.querySelector(`[data-${key}]`);
    el('date').min=today; el('date').value=initial?.date || date; el('date').disabled=!!workoutId;
    el('minutes').value=Math.max(15,Math.min(360,Math.round(offer==='shorter'?minutes-15:initial?.minutes || minutes)));
    el('focus').value=focus;
    el('mode').value=initial?.rideMode==='outdoor'?'outdoor':initial?.rideMode?'':'indoor';
    el('dose').value=offer==='easier'?'0':'1';
    let shown = null;
    const read = ()=>preview(getState(),{date:el('date').value,minutes:el('minutes').value,
      focus:el('focus').value,difficulty:el('dose').value,workoutId,today,structured:true,rideMode:el('mode').value},window.RideAdaptive);
    function display() {
      const alternative=el('pacer');
      alternative.hidden=true;
      alternative.replaceChildren();
      try {
        shown=read();
        const {workout,previous,evidence,day,changedElsewhere,blocked} = shown;
        const stress = Math.round(window.RidePlanner.stress(workout));
        el('title').textContent=library.displayTitle(workout);
        el('metrics').textContent=`${workout.minutes} min · ${stress} estimated TSS`;
        el('notes').textContent=workout.notes || '';
        const why=!blocked && window.RideWorkoutWhy?.render(workout,{preview:shown,ftp:getState().settings.ftp});
        if (why) el('why').innerHTML=why;
        else el('why').textContent=blocked ? "" : [shown.focusReason,shown.durationNote,shown.progressNote,workout.adaptive?.reason || day?.reason].filter(Boolean).join(' ');
        if (!blocked && previous && canEdit() && openPacer && workout.type===previous.type &&
            workout.rideMode!=="outdoor" && workout.minutes>=20 && el("dose").value==="1" &&
            ["auto",previous.structure?.focus || previous.type].includes(el("focus").value)) {
          const option=pacerOption?.(previous,workout.minutes);
          if (option) {
            alternative.innerHTML=option;
            alternative.hidden=false;
            alternative.querySelector("[data-pacer-swap]").onclick=()=>{
              dialog.close();
              openPacer(previous,{minutes:workout.minutes});
            };
          }
        }
        el('week').textContent=`${evidence.count} recorded ${evidence.count===1?'activity':'activities'} and ${evidence.load} estimated load points in the seven days through ${evidence.end}.`;
        const other = changedElsewhere.length;
        const replacement = previous ? `Replaces ${previous.title} (${previous.minutes} min).` : `Adds a workout on ${workout.date}.`;
        el('impact').textContent=blocked ? '' : `${replacement} ${other ? `${other} other ${other===1?'prescription changes':'prescriptions change'} with this schedule.`:''}`.trim();
        el('message').textContent=blocked || (canEdit() ? '' : 'Sign in as the editor to schedule this workout.');
        el('apply').textContent=previous?'Replace workout':'Schedule workout';
        el('apply').hidden=!canEdit(); el('apply').disabled=!!blocked;
        el('export').disabled=workout.type==='rest';
        el('fit').disabled=!window.RideGarminFit.canDownload(workout);
      } catch (error) {
        shown=null;
        for(const part of ['title','metrics','notes','why','week','impact']) el(part).textContent='';
        el('message').textContent=error.message;
        el('apply').disabled=el('export').disabled=el('fit').disabled=true;
      }
    }
    el('close').onclick=()=>dialog.close();
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    dialog.addEventListener('input',display);
    el('apply').onclick=()=>{
      if(!shown || !canEdit()) {display();return;}
      try {
        const latest=read();
        if (latest.blocked || JSON.stringify(latest)!==JSON.stringify(shown)) {
          display(); if (!latest.blocked) el('message').textContent='The plan changed. Review the updated workout before scheduling it.';
          return;
        }
        if (apply(latest.workouts,latest.workout.date)!==false) dialog.close();
        else el('message').textContent='The workout could not be saved. Check editor access and retry.';
      } catch (error) {el('message').textContent=error.message;}
    };
    el('fit').onclick=()=>{
      if (!shown) return;
      try {window.RideGarminFit.download(shown.workout);}
      catch (error) {el('message').textContent=error.message;}
    };
    el('export').onclick=()=>{
      if (!shown) return;
      try {
        const {xml,filename} = window.RideZwift.buildWorkout(shown.workout);
        const url=URL.createObjectURL(new Blob([xml],{type:'application/xml'}));
        const link=document.createElement('a');link.href=url;link.download=filename;link.click();
        window.setTimeout(()=>URL.revokeObjectURL(url),30000);
      } catch (error) {el('message').textContent=error.message;}
    };
    document.body.append(dialog);display();dialog.showModal();
  }
  return {open,preview,prescription,generationFor};
});
