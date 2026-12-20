/* Build a goal plan against the current calendar before the editor applies it. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./planner.js"), require("./adaptive.js"), require("./workout-library.js"));
  else root.RidePlanBuilder = factory(root.RidePlanner, root.RideAdaptive, root.RideWorkoutLibrary);
})(typeof window === "undefined" ? globalThis : window, function (planner, adaptive, library) {
  "use strict";

  const {addDays, stress} = planner;
  const goals = {gravel:"Gravel race", endurance:"Build endurance", threshold:"Improve sustained power", vo2:"Improve VO₂ max", maintain:"Maintain fitness"};
  const disciplines = {road:"Road",gravel:"Gravel",mtb:"Mountain bike",cyclocross:"Cyclocross",indoor:"Indoor cycling"};
  const approaches = ["Conservative", "Moderate", "Balanced", "Demanding", "Aggressive"];
  const dayNames = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
  const modes = ["indoor","outdoor","solo","group","zwift-race"];
  const roles = ["endurance","long","quality"];
  const priorities = ["A","B","C"];
  const eventTextLimits={goalTime:80,venue:160};
  const rideNotes = "Steady, conversational riding on a flat route or with an easy Zwift group.";
  const longNotes = "Sustain conversational endurance on rolling terrain. Use the ride to practice your race fueling routine.";
  const dateDay = date => new Date(date + "T00:00:00Z").getUTCDay();
  const monday = date => addDays(date,-((dateDay(date) + 6) % 7));
  const distance = (a,b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  const validDate = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
  const within = (date,plan) => date >= plan.startDate && date <= plan.eventDate;
  const generatedId = id => /^(?:plan|builder)-/.test(id);
  const manuallyMoved = w => {
    const date=/^(?:builder|plan)-(\d{4}-\d{2}-\d{2})(?:-\d+)?$/.exec(w.id)?.[1];
    return !!date && date!==w.date;
  };
  // A paused prescription belongs to its plan. Its temporary lock prevents
  // sync or dragging from reinstating it, but the plan can still be rebuilt.
  const isProtected = w => manuallyMoved(w) || w.done || (w.fixed && !adaptive.isPaused(w)) || w.type === "race" || w.pinned || w.plannedRide || w.followUp ||
    w.estimated === false || !generatedId(w.id);
  const sumMinutes = rows => rows.reduce((sum,row) => sum + (Number(row.minutes) || 0), 0);
  const validId = value => typeof value==="string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
  const validName = name => typeof name==="string" && !!name.trim() && name.length<=80;
  const byDate = (a,b) => a.date.localeCompare(b.date);
  const median = values => {
    const sorted=[...values].sort((a,b)=>a-b), mid=Math.floor(sorted.length/2);
    return sorted.length%2 ? sorted[mid] : (sorted[mid-1]+sorted[mid])/2;
  };

  function recentVolume(activities,today,zone) {
    const start = addDays(today,-28);
    const rows = activities.map(a=>adaptive.inTimeZone(a,zone)).filter(a=>a.date >= start && a.date < today && adaptive.isRecordedRide(a) && a.minutes > 0);
    const days=new Set(rows.map(a=>a.date)).size;
    return {days,baseline:days>=4 ? sumMinutes(rows)/4 : null};
  }

  function recommendSchedule(weekdays,weeklyHours,intenseDays=1) {
    const days=[...new Set(weekdays)].sort((a,b)=>a-b);
    if (!days.length) return [];
    const longDay=[6,0,5,4,3,2,1].find(d=>days.includes(d));
    const hard=[longDay], cycleGap=(a,b)=>Math.min(Math.abs(a-b),7-Math.abs(a-b));
    for (let n=0;n<intenseDays;n++) {
      const candidates=days.map(day=>({day,gap:Math.min(...hard.map(d=>cycleGap(d,day)))})).sort((a,b)=>b.gap-a.gap);
      if (candidates[0].gap<2) break;
      hard.push(candidates[0].day);
    }
    return days.map(day=>{
      const weight=day===longDay ? 1.8 : 1;
      const minutes=Math.max(15,Math.min(600,5*Math.round(weeklyHours*60*weight/(days.length+.8)/5)));
      return {day,minutes,mode:"indoor",role:day===longDay ? "long" : hard.includes(day) ? "quality" : "endurance"};
    });
  }

  function validate(config,today) {
    if (!validDate(today) || !validDate(config.startDate) || !validDate(config.eventDate) ||
        config.eventDate < today || config.eventDate < config.startDate || distance(config.startDate,config.eventDate)>730)
      throw Error("Choose a plan ending today or later and within two years of its start.");
    if (config.targets!==undefined) planner.targetSettings(config.targets,config.startDate,config.eventDate);
    if (config.id!==undefined && !validId(config.id)) throw Error("This plan has an invalid identifier.");
    if (config.name!==undefined && !validName(config.name)) throw Error("Enter a plan name of up to 80 characters.");
    if (!Object.hasOwn(goals,config.goal) || !approaches.includes(config.approach)) throw Error("Choose a goal and training approach.");
    if (config.discipline!==undefined && !Object.hasOwn(disciplines,config.discipline)) throw Error("Choose a cycling discipline.");
    if (config.mode!==undefined && !["fitness","event"].includes(config.mode)) throw Error("Choose an event or fitness goal.");
    if (config.phase && (config.mode!=="fitness" || !["Base","Build","Specialty"].includes(config.phase))) throw Error("Choose a supported fitness phase.");
    if (!Number.isFinite(config.weeklyHours) || config.weeklyHours<1 || config.weeklyHours>25) throw Error("Choose between 1 and 25 training hours per week.");
    if (!Array.isArray(config.weekdays) || !config.weekdays.length || config.weekdays.some(d=>!Number.isInteger(d) || d<0 || d>6))
      throw Error("Choose at least one available riding day.");
    const validSchedule=rows=>Array.isArray(rows) && rows.length>0 && rows.length<=7 &&
      rows.every(s=>s && Number.isInteger(s.day) && s.day>=0 && s.day<=6 && roles.includes(s.role) &&
        modes.includes(s.mode) && Number.isInteger(s.minutes) && s.minutes>=15 && s.minutes<=600) &&
      new Set(rows.map(s=>s.day)).size===rows.length;
    if (config.schedule!==undefined && !validSchedule(config.schedule))
      throw Error("Set a duration of 15 to 600 minutes, ride setting and workout role for each available day.");
    if (config.recommendedWeek!==undefined && (!validSchedule(config.recommendedWeek?.schedule) ||
        !Number.isFinite(config.recommendedWeek.weeklyHours) || config.recommendedWeek.weeklyHours<1 || config.recommendedWeek.weeklyHours>25))
      throw Error("The saved weekly recommendation has invalid days or hours.");
    const events=config.events;
    if (events!==undefined) {
      if (!Array.isArray(events) || events.length>40 || (config.mode==="fitness" ? events.length>0 : !events.length))
        throw Error("Add at least one event to an event plan, or choose a fitness goal.");
      const ids=new Set(), dates=new Set();
      for (const e of events) {
        if (!validId(e.id) || ids.has(e.id) || !validName(e.name) || !priorities.includes(e.priority) || !validDate(e.date) ||
            !within(e.date,config) || !Number.isInteger(e.minutes) || e.minutes<1 || e.minutes>2880)
          throw Error("Each event needs a name, priority, date within the plan and duration between 1 and 2,880 minutes.");
        if (Object.entries(eventTextLimits).some(([key,max])=>e[key]!==undefined && (typeof e[key]!=="string" || e[key].length>max)))
          throw Error("Keep the result target within 80 characters and the venue within 160.");
        if (dates.has(e.date)) throw Error("Put each event or stage on its own day.");
        ids.add(e.id); dates.add(e.date);
      }
    } else if (config.mode!=="fitness") {
      if (!validName(config.eventName)) throw Error("Enter an event name up to 80 characters.");
      if (!Number.isInteger(config.eventMinutes) || config.eventMinutes<1 || config.eventMinutes>2880) throw Error("Enter an event duration between 1 and 2,880 minutes.");
    }
    if (config.timeOff!==undefined && (!Array.isArray(config.timeOff) || config.timeOff.length>40 ||
        config.timeOff.some(r=>!validDate(r.startDate) || !validDate(r.endDate) || !within(r.startDate,config) || !within(r.endDate,config) || r.endDate<r.startDate)))
      throw Error("Keep each time-off period within the plan, with its end on or after its start.");
    if (events?.some(e=>config.timeOff?.some(r=>r.startDate<=e.date && e.date<=r.endDate))) throw Error("An event falls during time off. Change the event or the time-off dates.");
  }

  function normalize(config,state) {
    const id=config.id || "season-"+config.startDate;
    const mode=config.mode || "event";
    const race=state.workouts.find(w=>w.type==="race" && w.date===config.eventDate);
    const fallback={id:race?.eventId || race?.id || "goal-"+config.eventDate,name:config.eventName || race?.title,date:config.eventDate,
      minutes:Math.round(config.eventMinutes || race?.minutes || 180),priority:"A"};
    const events=mode==="fitness" ? [] : (config.events || [fallback]).map(e=>{
      const entry={...e,name:e.name.trim()};
      const original=state.workouts.find(w=>w.type==="race" && (w.eventId || w.id)===e.id);
      for (const [key,max] of Object.entries(eventTextLimits))
        if (entry[key]===undefined && typeof original?.[key]==="string" && original[key].length<=max) entry[key]=original[key];
      return entry;
    }).sort(byDate);
    const primary=priorities.map(p=>events.filter(e=>e.priority===p).at(-1)).find(Boolean);
    const schedule=(config.schedule || recommendSchedule(config.weekdays,config.weeklyHours)).map(s=>({...s})).sort((a,b)=>a.day-b.day);
    const name=(config.name || primary?.name || goals[config.goal]).trim();
    const plan={id,name,mode,startDate:config.startDate,eventDate:config.eventDate,eventName:primary?.name || name,eventMinutes:primary?.minutes || 0,
      goal:config.goal,discipline:config.discipline || (config.goal==="gravel" ? "gravel" : "road"),
      approach:config.approach || state.settings?.adaptive?.approach || "Balanced",
      weeklyHours:config.weeklyHours,weekdays:schedule.map(s=>s.day),schedule,events,timeOff:(config.timeOff||[]).map(r=>({...r}))};
    if (config.targets!==undefined) plan.targets=planner.targetSettings(config.targets,plan.startDate,plan.eventDate);
    if (mode==="fitness" && config.phase) plan.phase=config.phase;
    if (config.recommendedWeek) plan.recommendedWeek={weeklyHours:config.recommendedWeek.weeklyHours,
      schedule:config.recommendedWeek.schedule.map(s=>({...s}))};
    return plan;
  }

  // Older rider boards stored the training block as dated calendar rows alone.
  // Anchor a contiguous, phased block at its scheduled goal; a standalone race
  // or an unrelated set of hand-entered rides is insufficient evidence.
  function inferPlans(state,saved) {
    const rows=state.workouts.filter(w=>!w.planId && generatedId(w.id) && w.phase && !saved.some(p=>within(w.date,p)))
      .map(w=>adaptive.isPaused(w) ? {...w,...w.adaptive.base} : w).sort(byDate);
    const inferred=[];
    let block=[];
    for (const w of rows) {
      if (block.length && distance(block.at(-1).date,w.date)>10) block=[];
      block.push(w);
      if (w.type!=="race") continue;
      const startDate=block[0].date;
      const rides=block.filter(x=>x.minutes>0 && x.type!=="race" && x.type!=="rest");
      if (distance(startDate,w.date)>=7 && new Set(rides.map(x=>x.date)).size>=3) {
        const fullWeeks=new Map();
        for (const r of rides) if (monday(r.date)>=startDate && addDays(monday(r.date),6)<=w.date)
          fullWeeks.set(monday(r.date),(fullWeeks.get(monday(r.date))||0)+r.minutes);
        const weekly=Math.max(1,Math.min(25,Math.round((fullWeeks.size ? median([...fullWeeks.values()]) : sumMinutes(rides)*7/(distance(startDate,w.date)+1))/15)/4));
        const rideDays=Array.from({length:7},(_,day)=>rides.filter(x=>dateDay(x.date)===day));
        const typical=rideDays.map((sessions,i)=>({i,sessions})).filter(({sessions})=>sessions.length>=Math.max(1,Math.floor(distance(startDate,w.date)/14)));
        const available=typical.length ? typical : rideDays.map((sessions,i)=>({sessions,i})).filter(x=>x.sessions.length);
        const schedule=available.map(({i,sessions})=>({day:i,mode:"indoor",minutes:Math.max(15,Math.min(600,5*Math.round(median(sessions.map(x=>x.minutes))/5))),
          role:sessions.filter(x=>["threshold","vo2","tempo"].includes(x.type)).length>=sessions.length/2 ? "quality" : "endurance"}));
        const longest=schedule.filter(s=>s.role==="endurance").sort((a,b)=>b.minutes-a.minutes)[0];
        if (longest) longest.role="long";
        const goal=/gravel|roubaix/i.test(w.title+" "+w.notes) ? "gravel" : "endurance";
        inferred.push({...normalize({id:"season-"+startDate,startDate,eventDate:w.date,eventName:w.title,eventMinutes:w.minutes,
          goal,weeklyHours:weekly,schedule,weekdays:schedule.map(x=>x.day)},state),source:"calendar"});
      }
      block=[];
    }
    return inferred;
  }

  function listPlans(state,today) {
    const configs=new Map();
    const explicit=Array.isArray(state.settings?.plans);
    for (const saved of explicit ? state.settings.plans : [state.settings?.plan]) {
      if (!saved || !validDate(saved.startDate) || !validDate(saved.eventDate) || !Array.isArray(saved.weekdays)) continue;
      const normalized=normalize(saved,state);
      if (!configs.has(normalized.id)) configs.set(normalized.id,{...normalized,source:"saved"});
    }
    const saved=[...configs.values()];
    return (explicit ? saved : [...saved,...inferPlans(state,saved)]).sort((a,b)=>a.startDate.localeCompare(b.startDate));
  }

  function primaryPlan(plans,today) {
    return plans.find(p=>within(today,p)) || plans.find(p=>p.startDate>today) || plans.at(-1) || null;
  }

  function currentPlan(state,today) { return primaryPlan(listPlans(state,today),today); }

  function defaults(state,today,options={}) {
    const plans=listPlans(state,today);
    const selected=options.planId ? plans.find(p=>p.id===options.planId) : primaryPlan(plans,today);
    if (options.mode!=="new" && selected && (selected.eventDate>=today || options.mode==="edit")) return selected;
    const recovery=state.workouts.some(w=>w.date>=today && w.date<addDays(monday(today),7) && w.phase==="Recovery");
    const afterLast=plans.length && plans.at(-1).eventDate>=today ? addDays(plans.at(-1).eventDate,1) : today;
    const startDate=recovery && afterLast<addDays(monday(today),7) ? addDays(monday(today),7) : afterLast;
    const next=state.workouts.filter(w=>w.type==="race" && w.date>=startDate).sort(byDate)[0];
    const eventDate=next?.date || addDays(startDate,84);
    const weeklyHours=Math.min(25,Math.max(1,Math.round((recentVolume(state.activities,today,planner.clock.zone(state.settings)).baseline ?? 360)/30)/2));
    const config={startDate,eventDate,goal:"gravel",weeklyHours,weekdays:[0,2,4,6],
      eventName:next?.title || "Goal event",eventMinutes:Math.round(next?.minutes || 180)};
    const draft=normalize(config,state);
    const taken=new Set(plans.map(p=>p.id));
    for (let n=2;taken.has(draft.id);n++) draft.id="season-"+startDate+"-"+n;
    // Only races actually on the calendar are preselected in the editor.
    if (!next) { draft.name=""; draft.eventName=""; draft.events=[]; }
    return draft;
  }

  function phaseChoice(date,plan,events) {
    const previous=events.filter(e=>e.priority==="A" && e.date<date).at(-1);
    const start=previous ? addDays(previous.date,1) : plan.startDate;
    const main=events.find(e=>e.priority==="A" && e.date>=date);
    const weekIndex=Math.floor(distance(monday(start),monday(date))/7);
    const weeksLeft=Math.max(0,distance(monday(date),monday(main?.date || plan.eventDate))/7);
    const days=n=>n+(n===1?" day":" days");
    if (main && distance(date,main.date)<=13)
      return ["Taper",`Your A event is ${days(distance(date,main.date))} away, inside the 13-day taper window.`];
    if (previous && distance(previous.date,date)<=7)
      return ["Recovery",`This ride falls ${days(distance(previous.date,date))} after your A event, inside the 7-day recovery window.`];
    const near=events.find(e=>e.priority==="B" && e.date>=date && distance(date,e.date)<=3);
    if (near) return ["Taper",`Your B event is ${days(distance(date,near.date))} away, inside the 3-day taper window.`];
    const cycle=plan.targets?.recoveryEvery ?? 4;
    if (weekIndex%cycle===cycle-1) return ["Recovery",`Week ${weekIndex+1} ends a ${cycle}-week cycle. The plan reserves the last week of each cycle for recovery.`];
    if (plan.phase) return [plan.phase==="Specialty" ? "Race preparation" : plan.phase,`Your fitness plan sets the phase to ${plan.phase}.`];
    if (plan.goal==="maintain") return ["Base","Your maintenance plan uses Base training between recovery weeks."];
    if (weeksLeft<=3 && weekIndex>0) return ["Race preparation",`Race preparation starts within 3 weeks of the target. ${weeksLeft===0 ? "This is the target week." : weeksLeft===1 ? "There is 1 week left." : weeksLeft+" weeks remain."}`];
    if (weeksLeft>=12 && weekIndex>=8) return [Math.floor(weekIndex/4)%2===0 ? "Build" : "Base",
      `With ${weeksLeft} weeks to the target, the plan alternates 4-week blocks of Build and Base after week 8.`];
    const baseWeeks=Math.ceil((weekIndex+weeksLeft)*.4);
    return [weekIndex<baseWeeks ? "Base" : "Build",baseWeeks ?
      `This is week ${weekIndex+1}. Base covers the first 40% of ${weekIndex+weeksLeft} weeks before the target, rounded up to ${baseWeeks}.` :
      "This block starts and ends in the same week, leaving no full week for Base."];
  }
  const macroPhase=(date,plan,events)=>phaseChoice(date,plan,events)[0];

  function cycleScale(phase,index,settings={}) {
    if (phase==="Recovery") return 1-(settings.recoveryCut ?? planner.defaultRecoveryCut)/100;
    if (phase==="Taper") return .60;
    if (settings.recoveryEvery===undefined && settings.buildStep===undefined) return [.84,.92,1,.84][index%4];
    const length=settings.recoveryEvery ?? 4;
    return Math.max(.45,1-Math.max(0,length-2-index%length)*(settings.buildStep ?? 8)/100);
  }

  function weeklyBudget(plan,{baseline=null,days}={},steps=0) {
    const approachIndex=approaches.indexOf(plan.approach);
    const growth=1.08+.02*approachIndex, factor=.90+.05*approachIndex;
    const total=sumMinutes(plan.schedule),cap=Math.min(plan.weeklyHours*60,total);
    const ramp=baseline==null ? cap : Math.min(cap,Math.max(60,baseline)*growth**steps);
    return {baseline,days,steps,growth,factor,total,cap,ramp,weekBudget:Math.min(cap,ramp*factor)};
  }

  function planSpeed(plan,activities,zone) {
    if (plan.targets?.speedKmh) return plan.targets.speedKmh;
    const start=addDays(plan.startDate,-90);
    const rides=activities.map(a=>adaptive.inTimeZone(a,zone)).filter(a=>a.date>=start && a.date<plan.startDate && adaptive.isRecordedRide(a) && a.km>0 && a.minutes>0);
    const speed=sumMinutes(rides)>0 ? rides.reduce((n,a)=>n+a.km,0)*60/sumMinutes(rides) : null;
    return speed>=3 && speed<=80 ? speed : null;
  }

  function intervalSet(vo2,minutes,phase) {
    const threshold=vo2 ? 50 : 65;
    const reps=minutes>=threshold && phase!=="Base" ? (vo2 ? 5 : 3) : 2;
    const gap=vo2 ? 3 : 4;
    const cap=vo2 ? 3 : phase==="Race preparation" ? 14 : 12;
    const reserve=14;
    const effort=Math.min(cap,Math.floor((minutes-reserve-gap*(reps-1))/reps));
    return {reps,gap,cap,effort,threshold,reserve};
  }

  function session(role,minutes,phase,plan,mode) {
    if (!role || minutes<10) return {title:"Rest day",type:"rest",minutes:0,ifactor:0,notes:"A day off the bike."};
    const easy=["Recovery","Taper"].includes(phase);
    if (mode==="zwift-race" && !easy) return {title:"Zwift race",type:"threshold",minutes,ifactor:.88,
      notes:"Join a Zwift race that fits the scheduled time. Allow time to warm up and cool down. Race effort and load are estimates."};
    if (role==="quality" && minutes>=30 && !easy) {
      const tempo=phase==="Base" || plan.goal==="maintain" || plan.goal==="endurance";
      const vo2=!tempo && (plan.goal==="vo2" || (phase==="Race preparation" && ["cyclocross","mtb"].includes(plan.discipline)));
      const sweet=!vo2 && !tempo && plan.goal==="gravel";
      const power=tempo ? "80–87" : vo2 ? "108–115" : sweet ? "88–94" : "94–100";
      const {reps,gap,effort}=intervalSet(vo2,minutes,phase);
      const title=vo2 ? "VO₂ max intervals" : tempo ? "Tempo intervals" : sweet ? "Gravel sweet spot" : "Threshold intervals";
      return {title,type:vo2 ? "vo2" : tempo ? "tempo" : "threshold",minutes,ifactor:vo2 ? .85 : tempo ? .75 : .81,
        notes:"Ride "+reps+" x "+effort+" min at "+power+"% FTP, with "+gap+" min easy between efforts."};
    }
    const title=role==="long" ? "Long endurance ride" : easy ? "Easy endurance" : "Aerobic endurance";
    return {title:mode==="group" ? "Group ride · "+title : mode==="solo" ? "Solo ride · "+title : title,
      type:"endurance",minutes,ifactor:phase==="Recovery" ? .60 : .66,notes:role==="long" ? longNotes : rideNotes};
  }

  // Use the saved prescription, never today's fitness or training history, to
  // check that the plan's current rules still describe this particular ride.
  function explainSlot(w,plan) {
    const base=w.adaptive?.base || w;
    if (!plan?.id || plan.id!==w.planId || !/^builder-/.test(w.id) || manuallyMoved(w) ||
        base.structure || !within(w.date,plan) || !w.phase || !base.minutes) return null;
    const slot=plan.schedule?.find(s=>s.day===dateDay(w.date));
    if (!slot || !Object.hasOwn(goals,plan.goal) || slot.minutes<base.minutes || !(plan.weeklyHours>0)) return null;
    const role=slot.role==="long" && w.phase==="Taper" ? "endurance" : slot.role;
    const expected=session(role,base.minutes,w.phase,plan,slot.mode);
    if (["title","type","notes","ifactor"].some(key=>expected[key]!==base[key])) return null;
    let choice;
    if (w.phase==="Recovery") choice="Recovery weeks keep rides aerobic to reduce the load between training blocks.";
    else if (w.phase==="Taper") choice="The taper replaces hard sessions and long rides with lighter riding as the event approaches.";
    else if (slot.mode==="zwift-race") choice="Your schedule reserves this session for a Zwift race. Its intensity is an estimate because the race sets the pace.";
    else if (role==="long") choice="Your long ride gives you more time to practice pacing and fueling at a sustainable effort.";
    else if (role==="endurance") choice="This is an endurance day in your schedule, so the plan keeps the effort steady.";
    else if (base.minutes<30) choice="This slot has less than the 30 minutes the plan needs for intervals, so it uses steady riding.";
    else if (base.type==="tempo") choice=w.phase==="Base" ?
      "In the Base phase, the plan uses tempo on interval days to build sustained effort below threshold." :
      "Your goal favors steady aerobic work, so interval days use tempo efforts below threshold.";
    else if (base.type==="vo2") choice=plan.goal==="vo2" ?
      "Your VO₂ max goal calls for short, hard efforts above threshold on interval days." :
      "The race preparation block uses short, hard efforts to practice surges on the course.";
    else choice=plan.goal==="gravel" ?
      "Your gravel plan uses sweet spot intervals to practice sustained power on long, fast sections." :
      "Your sustained power goal calls for repeats near threshold on interval days.";
    const intervals=role==="quality" && base.type!=="endurance" && slot.mode!=="zwift-race" ?
      intervalSet(base.type==="vo2",base.minutes,w.phase) : null;
    const index=distance(monday(plan.startDate),monday(w.date))/7;
    const scale=cycleScale(w.phase,index,plan.targets);
    const budget=weeklyBudget(plan),{weekBudget,total}=budget;
    const share=weekBudget*slot.minutes/total;
    const upper=5*Math.floor(Math.min(slot.minutes,share*scale)/5);
    if (base.minutes>upper) return null;
    return {choice,minutes:slot.minutes,weeklyHours:plan.weeklyHours,intervals,scale,upper,share,budget};
  }

  const rounded=value=>Number(value.toFixed(1));
  const percent=value=>rounded(value*100)+"%";

  function budgetText(plan,budget,live) {
    const {baseline,days,steps,growth,factor,total,cap,ramp,weekBudget}=budget;
    const parts=[total>cap ? `Your weekly limit caps the ${total} min schedule at ${rounded(cap)} min.` :
      total<plan.weeklyHours*60 ? `Your schedule allows ${total} min of the ${rounded(plan.weeklyHours*60)} min weekly goal.` :
      `Your weekly goal and schedule both allow ${total} min.`];
    if (live && baseline==null) parts.push(`Rides were recorded on ${days} of the last 28 days. The plan needs 4 riding days to limit time based on recent volume.`);
    if (live && baseline!=null && ramp<cap) {
      parts.push(`Your 28-day average is ${rounded(baseline)} min/week.`+
        (baseline<60 ? " The starting minimum is 60 min." : "")+
        ` ${plan.approach} adds ${percent(growth-1)} per week for ${steps} ${steps===1?"week":"weeks"}, reaching ${rounded(ramp)} min.`);
    }
    if (weekBudget!==ramp) parts.push(`${plan.approach} uses ${percent(factor)} of ${rounded(ramp)} min, allowing ${rounded(weekBudget)} min after the cap.`);
    return parts.join(" ");
  }

  function constraintText({constraint,limit,adjustment,skipped}) {
    const {target,used,needed,unit,speed}=constraint;
    return (used ? `With ${rounded(used)} of ${rounded(target)} ${unit} committed, the remaining weekly ${limit} budget is ${rounded(target-used)} ${unit}. ` :
      `The remaining weekly ${limit} budget is ${rounded(target)} ${unit}. `)+
      (skipped ? "Before time off, new rides need " : "New rides need ")+`${rounded(needed)} ${unit}`+(speed ? ` at ${rounded(speed)} km/h` : "")+
      `, so each keeps ${percent(adjustment)} of its time.`;
  }

  function intervalText({reps,threshold,reserve,gap,effort,cap},phase,minutes) {
    const breaks=(reps-1)*gap;
    const count=phase==="Base" ? "Base days use 2 efforts." :
      `${minutes} min is ${minutes<threshold?"below":"at or above"} the ${threshold} min cutoff, so the plan uses ${reps} efforts.`;
    return count+` Reserving ${reserve} min for warm-up and cool-down plus ${breaks} min of breaks leaves ${minutes-reserve-breaks} min. `+
      (effort===cap ? `Each effort is capped at ${cap} min.` : `That fits ${effort} whole minutes per effort.`);
  }

  // Only an applied preview can carry its exact numbers into the calendar.
  // Object identity keeps reused IDs, account switches and reloads isolated.
  const appliedAllocations=new WeakMap();
  const hasAllocation=w=>appliedAllocations.has(w);

  // For a reloaded ride, show the matching plan's ceiling without attempting
  // to reconstruct the original activity history, bookings or reviews.
  function explainAllocation(w,plan,decision) {
    if (!decision && hasAllocation(w)) return appliedAllocations.get(w);
    const base=w.adaptive?.base || w;
    const live=decision?.budget && decision.id===w.id && decision.date===w.date &&
      decision.phase===w.phase && plan?.id && w.planId===plan.id;
    const slot=explainSlot(w,plan);
    if (!slot && !(live && decision.progressNote && base.structure?.templateId==="generated-"+base.type)) return [];
    const {budget,scale,share}=live ? decision : slot;
    const minutes=live ? decision.slot : slot.minutes;
    const requested=live ? decision.requested : Math.min(minutes,share*scale);
    const override=plan.targets?.weeks?.find(r=>r.week===monday(w.date));
    const rows=[];
    const [phase,why]=phaseChoice(w.date,plan,plan.events || []);
    const phaseReason=live && decision.carryRecovery ? "The existing recovery week stays in place." :
      override?.phase===w.phase ? `Your weekly override sets this week to ${w.phase}.` :
      !override?.phase && phase===w.phase ? why : "";
    if (phaseReason) rows.push(["Plan phase",phaseReason]);
    rows.push(["Weekly budget",budgetText(plan,budget,live)]);
    const portion=share===minutes ? `This day allows ${minutes} min.` :
      `This day's ${minutes} min is ${percent(minutes/budget.total)} of your schedule, worth ${rounded(share)} min of the weekly budget.`;
    rows.push([w.adaptive?"Original time":"Time available",portion+
      (scale!==1 ? ` ${w.phase} uses ${percent(scale)} of that share, or ${rounded(requested)} min.` : "")]);
    if (live && decision.limit) rows.push(["Weekly constraint",constraintText(decision)]);
    if (live && decision.skipped) rows.push(["Time away",
      `Your break removes ${decision.skipped} min of riding this week. The remaining rides keep their original share of the week.`]);
    if (live) {
      const adjusted=requested*decision.adjustment;
      const reduction=decision.limit ? `${rounded(requested)} min × ${percent(decision.adjustment)} leaves about ${rounded(adjusted)} min. ` : "";
      rows.push([decision.progressNote ? "Time limit":"Ride length",reduction+`Rounding down to 5-minute blocks gives ${decision.minutes} min.`]);
      if (decision.decisionRows?.length) rows.push(...decision.decisionRows);
      else if (decision.progressNote) rows.push(["Ride reviews",decision.progressNote]);
    } else {
      const targets=[["minutes","min"],["load","TSS"],["km","km"]].filter(([key])=>override?.[key]!=null)
        .map(([key,unit])=>override[key]+" "+unit);
      rows.push(["Ride length",`Rounding down to 5-minute blocks allows up to ${slot.upper} min.`+
        (targets.length ? " This week's targets also include "+targets.join(" and ")+"." : "")+
        (base.minutes<slot.upper ? ` The original ride was ${base.minutes} min. The exact reason for the shorter time wasn't saved.` : "")]);
    }
    if (slot?.intervals) rows.push(["Interval count",intervalText(slot.intervals,w.phase,base.minutes)]);
    return rows;
  }

  function build(state,config,today,decisions) {
    validate(config,today);
    const plans=listPlans(state,today);
    const plan=normalize(config,state);
    const awayDates=new Set(state.workouts.filter(adaptive.isAwayMarker).map(w=>w.date));
    if (plan.events.some(e=>adaptive.isAway(state.workouts,[plan],e.date)))
      throw Error("An event falls during time off. Change its date or edit the break before building the plan.");
    const previous=plans.find(p=>p.id===plan.id);
    const otherPlans=plans.filter(p=>p!==previous);
    const overlap=otherPlans.find(p=>p.startDate<=plan.eventDate && p.eventDate>=plan.startDate);
    if (overlap) throw Error("These dates overlap "+overlap.name+". Edit that plan or choose a different date range.");
    if (otherPlans.length>=40) throw Error("This calendar already has 40 plans.");
    const zone=planner.clock.zone(state.settings);
    const activities=state.activities.map(a=>adaptive.inTimeZone(a,zone));
    const matches=adaptive.matchPlannedRides(state.workouts,activities,zone);
    const remaining=adaptive.unlinkedActivities(activities,matches,state.workouts,zone);
    const recorded=new Set(activities.map(a=>a.date));
    const unlinked=new Map();
    for (const a of remaining) {
      if (!unlinked.has(a.date)) unlinked.set(a.date,[]);
      unlinked.get(a.date).push(a);
    }
    const protectedDay=w=>w.date<today || recorded.has(w.date) || w.done || w.pinned || w.followUp || w.plannedRide;
    const prevEventIds=new Set(previous?.events.map(e=>e.id));
    const eventsById=new Map(plan.events.map(e=>[e.id,e]));
    const rowByEvent=new Map();
    const retained=[], ids=new Set();
    for (const w of state.workouts) {
      const inLegacyWindow=within(w.date,previous || plan) || (w.type==="rest" && within(w.date,plan));
      const legacy=!w.planId && generatedId(w.id) && inLegacyWindow && !otherPlans.some(p=>within(w.date,p));
      const owner=w.planId===plan.id || legacy;
      if (w.type==="race") {
        const key=w.eventId || w.id;
        const event=eventsById.get(key);
        const linked=!!event && (!w.planId || w.planId===plan.id);
        if (linked) {
          const changed=event.date!==w.date || event.name!==w.title || event.minutes!==w.minutes ||
            Object.keys(eventTextLimits).some(key=>event[key]!==undefined && event[key]!==String(w[key] || ""));
          if (changed && (!config.events || protectedDay(w))) throw Error("The fixed event "+w.title+" cannot be revised on that date.");
          if (changed && !owner && !prevEventIds.has(key)) throw Error("Include the existing event as scheduled before editing its details.");
          rowByEvent.set(key,w);
          if (!changed && (!owner || protectedDay(w) || !config.events)) { retained.push(w); ids.add(w.id); }
        } else if (!owner || protectedDay(w) || !prevEventIds.has(key)) { retained.push(w); ids.add(w.id); }
      } else if (!owner || protectedDay(w) || isProtected(w)) { retained.push(w); ids.add(w.id); }
    }
    // Past events that were deliberately moved/removed must never create a
    // second copy of completed history, even when their date is outside a shortened plan.
    if (plan.events.some(e=>e.date<today && !rowByEvent.has(e.id))) throw Error("Choose an existing calendar event for a past date.");
    const onBreak=date=>within(date,plan) && (awayDates.has(date) || plan.timeOff.some(r=>r.startDate<=date && date<=r.endDate));
    const conflict=retained.find(w=>w.date>=today && !w.done && !matches.has(w.id) && w.minutes>0 &&
      w.type!=="rest" && w.followUp?.choice!=="replace" &&
      (onBreak(w.date) || (adaptive.spansMidnight(w) && onBreak(addDays(w.date,1)))) &&
      (w.plannedRide || w.followUp || !adaptive.recordingsMayReplace(w,unlinked.get(w.date)||[])));
    if (conflict) throw Error("A protected session on "+conflict.date+" falls during time off. Move the session or change your dates.");
    const protectedDates=new Set(retained.filter(w=>!adaptive.isAwayMarker(w)).map(w=>w.date));
    const generated=[];
    function append(date,phase,workout,preferred) {
      const base=preferred || "builder-"+date;
      let id=base;
      for(let suffix=2;ids.has(id);suffix++) id=base+"-"+suffix;
      ids.add(id);
      const row={...workout,id,date,phase,planId:plan.id,estimated:true};
      // Keep the normal prescription so canceling a calendar break restores
      // the latest version of this plan, including any schedule changes.
      generated.push(awayDates.has(date) ? adaptive.pauseForAway(row) : row);
      return row;
    }
    for (const e of plan.events) {
      const prior=rowByEvent.get(e.id);
      if (prior && retained.includes(prior)) continue;
      if (prior?.date!==e.date && (protectedDates.has(e.date) || recorded.has(e.date)))
        throw Error("An event date already has a protected workout or recorded ride. Move the event or choose another day.");
      const details=Object.fromEntries(Object.keys(eventTextLimits).filter(key=>e[key]!==undefined).map(key=>[key,e[key]]));
      append(e.date,"Race day",{...prior,...details,title:e.name,type:"race",minutes:e.minutes,ifactor:prior?.ifactor ?? .72,
        notes:prior?.notes || "Goal event. Duration and training stress are planning estimates.",fixed:true,eventId:e.id,eventPriority:e.priority},prior?.id);
    }
    const eventDates=new Set(plan.events.map(e=>e.date));
    const scheduled=new Map(plan.schedule.map(s=>[s.day,s]));
    const reserved=new Map();
    const booked=retained.filter(w=>{
      if (w.date<today && !w.done || w.followUp?.choice==="replace" || w.type==="race" && eventsById.has(w.eventId || w.id)) return false;
      if (w.plannedRide) return !matches.has(w.id);
      const sameDay=unlinked.get(w.date)||[];
      return !adaptive.recordingsMayReplace(w,sameDay) || (w.date>=today && !w.done && adaptive.matchesFollowUp(w,sameDay));
    });
    const eventCommitments=plan.events.filter(e=>e.date>=today && !adaptive.recordingsMayReplace({type:"race"},unlinked.get(e.date)||[]));
    const speed=planSpeed(plan,state.activities,planner.clock.zone(state.settings));
    const overrides=new Map((plan.targets?.weeks || []).map(row=>[row.week,row]));
    if (!speed && [...overrides.values()].some(row=>row.km>0))
      throw Error("Enter a planning speed to translate your distance target into ride time.");
    const committedLoad=new Map(), committedDistance=new Map();
    const activitySet=new Set(activities), eventSet=new Set(eventCommitments);
    for (const row of [...activities,...booked,...eventCommitments]) {
      const isActivity=activitySet.has(row);
      const load=isActivity ? adaptive.activityLoad(row,state.settings?.ftp) :
        eventSet.has(row) ? stress({type:"race",minutes:row.minutes,ifactor:rowByEvent.get(row.id)?.ifactor ?? .72}) : stress(row);
      const km=isActivity ? (adaptive.isRecordedRide(row) ? row.km ?? (speed || 0)*row.minutes/60 : 0) :
        row.type==="strength" ? 0 : (speed || 0)*row.minutes/60;
      const week=monday(row.date);
      reserved.set(week,(reserved.get(week)||0)+(row.minutes||0));
      committedLoad.set(week,(committedLoad.get(week)||0)+load);
      committedDistance.set(week,(committedDistance.get(week)||0)+km);
    }
    const volume=recentVolume(activities,today,zone);
    const recoveryThisWeek=state.workouts.some(w=>monday(w.date)===monday(today) && w.phase==="Recovery" && (!w.planId || w.planId!==plan.id));
    const first=monday(plan.startDate);
    const from=today>plan.startDate ? today : plan.startDate;
    for (let week=monday(from);week<=plan.eventDate;week=addDays(week,7)) {
      const index=distance(first,week)/7, override=overrides.get(week);
      // Ramp from the rider's recent volume even when revising a plan that
      // started months ago. Absolute phase progress still follows its real start.
      const weeksAhead=distance(monday(from),week)/7;
      const budget=weeklyBudget(plan,volume,1+weeksAhead);
      const {weekBudget,total}=budget;
      const carryRecovery=recoveryThisWeek && week===monday(today);
      const available=[];
      for (let i=0;i<7;i++) {
        const date=addDays(week,i);
        if (date<from || date>plan.eventDate || eventDates.has(date) || recorded.has(date) || protectedDates.has(date)) continue;
        const off=plan.timeOff.some(r=>date>=r.startDate && date<=r.endDate);
        // Calculate each slot's normal share before removing days away. A tight
        // weekly target must not redistribute missed load to the other days.
        const phase=carryRecovery ? "Recovery" : override?.phase || macroPhase(date,plan,plan.events);
        const slot=scheduled.get(dateDay(date));
        const scale=cycleScale(phase,index,plan.targets);
        const share=slot ? weekBudget*slot.minutes/total : 0;
        const requested=slot ? Math.min(slot.minutes,share*scale) : 0;
        available.push({date,phase,slot,share,scale,requested,off});
      }
      const requested=available.reduce((sum,r)=>sum+r.requested,0);
      const allowance=Math.max(0,Math.min(weekBudget,override?.minutes ?? Infinity)-(reserved.get(week)||0));
      let adjustment=requested ? Math.min(1,allowance/requested) : 1;
      let limit="time",requestedLoad=0;
      if (requested && override?.load!==undefined) {
        requestedLoad=available.reduce((total,r)=>total+stress(session(r.slot?.role,r.requested,r.phase,plan,r.slot?.mode)),0);
        if (requestedLoad) {
          const ratio=Math.max(0,override.load-(committedLoad.get(week)||0))/requestedLoad;
          if (ratio<adjustment) {adjustment=ratio;limit="training load";}
        }
      }
      if (requested && override?.km!==undefined) {
        const ratio=Math.max(0,override.km-(committedDistance.get(week)||0))*60/((speed || 1)*requested);
        if (ratio<adjustment) {adjustment=ratio;limit="distance";}
      }
      const constraint=decisions && adjustment<1 && (limit==="training load" ?
        {target:override.load,used:committedLoad.get(week)||0,needed:requestedLoad,unit:"TSS"} :
        limit==="distance" ? {target:override.km,used:committedDistance.get(week)||0,needed:speed*requested/60,unit:"km",speed} :
        {target:Math.min(weekBudget,override?.minutes ?? Infinity),used:reserved.get(week)||0,needed:requested,unit:"min"});
      const slotMinutes=row=>5*Math.floor(row.requested*adjustment/5);
      const skipped=decisions && available.reduce((sum,row)=>{
        if (!row.off && !awayDates.has(row.date)) return sum;
        const minutes=slotMinutes(row);
        return sum+(minutes>=10 ? minutes : 0);
      },0);
      for (const row of available) {
        const {date,phase,slot}=row;
        if (row.off) {
          append(date,"Time off",session(null,0,"Time off",plan));
          continue;
        }
        const minutes=slotMinutes(row);
        const role=slot?.role==="long" && phase==="Taper" ? "endurance" : slot?.role;
        const ride=session(role,minutes,phase,plan,slot?.mode);
        if (slot && ride.minutes) {
          ride.rideMode=slot.mode==="zwift-race" && ride.type==="endurance" ? "indoor" : slot.mode;
          const capped=override && ["minutes","load","km"].some(metric=>override[metric]!==undefined);
          ride.maxMinutes=capped ? ride.minutes : slot.minutes;
        }
        const created=append(date,phase,ride);
        if (awayDates.has(date)) continue;
        // These inputs belong to this preview only. Keep them out of the
        // calendar, workout exports and sync payloads.
        if (decisions && slot && ride.minutes) decisions.set(created.id,{
          id:created.id,phase,date,budget,carryRecovery,slot:slot.minutes,weekBudget,share:row.share,scale:row.scale,
          requested:row.requested,adjustment,constraint,skipped,
          limit:adjustment<1 ? limit : null,minutes
        });
      }
    }
    const appliedFocuses=new Set();
    for (const ride of generated) {
      if (!["indoor","outdoor"].includes(ride.rideMode) || ride.minutes<30 ||
          !["endurance","threshold","vo2"].includes(ride.type) || /recovery|taper/i.test(ride.phase) ||
          appliedFocuses.has(ride.type) || (ride.type==="threshold" && /sweet spot/i.test(ride.title))) continue;
      const progress=library.progression(state.settings?.rideReviews,ride.type,today);
      if (!progress.latest) continue;
      const decision=decisions?.get(ride.id),decisionRows=decision ? [] : undefined;
      const tailored=library.prescription(library.generate({focus:ride.type,minutes:ride.minutes,progress,decisionRows}));
      if (overrides.get(monday(ride.date))?.load!==undefined && stress(tailored)>stress(ride)) continue;
      appliedFocuses.add(ride.type);
      Object.assign(ride,tailored);
      if (decision) {
        decision.progressNote=progress.explanation;
        decision.decisionRows=decisionRows;
      }
    }
    const workouts=[...retained,...generated].sort((a,b)=>byDate(a,b)||a.id.localeCompare(b.id));
    const completePlans=[...otherPlans.map(({source,...p})=>p),plan].sort((a,b)=>a.startDate.localeCompare(b.startDate));
    return {workouts,plan,plans:completePlans,primaryPlan:primaryPlan(completePlans,today),
      personalized:appliedFocuses.size,replaced:state.workouts.length-retained.length,protectedCount:retained.filter(w=>within(w.date,plan)).length};
  }

  function visibleRows(workouts) {
    const away=new Set(workouts.filter(adaptive.isAwayMarker).map(w=>w.date));
    return workouts.filter(w=>w.type!=="rest" || !away.has(w.date) || adaptive.isAwayMarker(w));
  }

  function weekRows(workouts,start,end) {
    const weeks = new Map();
    for (const w of visibleRows(workouts)) {
      if (w.date < start || w.date > end) continue;
      const date = monday(w.date);
      if (!weeks.has(date)) weeks.set(date,{date,phase:"",minutes:0,load:0,phases:new Map()});
      const row = weeks.get(date);
      if (w.phase) row.phases.set(w.phase,(row.phases.get(w.phase)||0)+1);
      row.minutes += w.minutes || 0;
      row.load += stress(w);
    }
    return [...weeks.values()].sort(byDate).map(({phases,...row})=>({...row,phase:[...phases].sort((a,b)=>b[1]-a[1])[0]?.[0] || ""}));
  }

  const measureNames={load:"Training load",minutes:"Riding time",km:"Distance"};
  const phaseNames=["Base","Build","Race preparation","Recovery","Taper"];

  const sportNames={cycling:"Cycling",run:"Running",swim:"Swimming",walk:"Walking",strength:"Strength"};
  function activitySport(row) {
    if (adaptive.isRecordedRide(row)) return "cycling";
    const label=(row.sport+" "+(row.activityType || "")).toLowerCase();
    if (/run/.test(label)) return "run";
    if (/swim/.test(label)) return "swim";
    if (/walk|hik/.test(label)) return "walk";
    if (/strength|weight|gym/.test(label)) return "strength";
    return "other";
  }

  // Keep the three series independent. Moving or adapting a prescription changes
  // scheduled load, while an upload changes recorded load exactly once.
  function annualDays(state,plan,activities=state.activities,sport="cycling") {
    const days=new Map();
    const awayDates=new Set(state.workouts.filter(adaptive.isAwayMarker).map(w=>w.date));
    const overrides=new Map((plan.targets?.weeks || []).map(row=>[row.week,row]));
    const scheduled=new Map(plan.schedule.map(row=>[row.day,row]));
    const events=new Map(plan.events.map(e=>[e.date,e]));
    const speed=planSpeed(plan,state.activities,planner.clock.zone(state.settings));
    const weeklyCap=Math.min(plan.weeklyHours*60,sumMinutes(plan.schedule));
    const zero=()=>({load:0,minutes:0,km:0});
    const owned=state.workouts.filter(w=>within(w.date,plan) && (w.planId===plan.id || (!w.planId && generatedId(w.id))));
    const original=new Map();
    if (plan.source==="calendar") for (const w of owned) {
      if (!original.has(w.date)) original.set(w.date,[]);
      original.get(w.date).push(w);
    }
    const first=monday(plan.startDate);
    for (let date=plan.startDate;date<=plan.eventDate;date=addDays(date,1)) {
      const week=monday(date), index=distance(first,week)/7;
      const event=events.get(date), slot=scheduled.get(dateDay(date));
      const legacy=original.get(date);
      const off=awayDates.has(date) || plan.timeOff.some(t=>date>=t.startDate && date<=t.endDate);
      const phase=overrides.get(week)?.phase || legacy?.find(w=>w.phase)?.phase || macroPhase(date,plan,plan.events);
      const target=zero();
      if (event) {
        target.minutes=event.minutes;
        target.load=stress({minutes:event.minutes,ifactor:.72,type:"race"});
      } else if (legacy) {
        for (const row of legacy) {
          const base=row.adaptive?.base || row;
          if (base.type==="strength" || base.type==="rest") continue;
          target.minutes+=base.minutes || 0;
          target.load+=stress(base);
        }
      } else if (slot && plan.source!=="calendar") {
        const minutes=5*Math.floor(Math.min(slot.minutes,weeklyCap*slot.minutes/sumMinutes(plan.schedule)*cycleScale(phase,index,plan.targets))/5);
        const w=session(slot.role,minutes,phase,plan,slot.mode);
        target.minutes=w.minutes;
        target.load=stress(w);
      }
      target.km=target.minutes>0 && !speed ? null : target.minutes*speed/60;
      days.set(date,{date,phase:off ? "Time off" : phase,event,target,scheduled:zero(),actual:zero()});
    }
    for (const override of overrides.values()) {
      const week=[...days.values()].filter(d=>monday(d.date)===override.week);
      for (const key of Object.keys(measureNames)) if (override[key]!==undefined && week.length) {
        const basis=week.map(day=>day.target[key] || 0);
        const total=basis.reduce((a,b)=>a+b,0);
        week.forEach((row,i)=>{row.target[key]=override[key]*(total ? basis[i]/total : 1/week.length);});
      }
    }
    // Drop the original share after allocation, even for an override week.
    // Actual recordings, including exercise while away, stay visible below.
    for (const row of days.values()) if (row.phase==="Time off") row.target=zero();
    // Supplementary sport targets recur on their chosen weekday. This keeps
    // month boundaries exact and does not turn a running goal into a bike ride.
    if (sport!=="cycling") for (const row of days.values()) {
      if (sport!=="all") row.target=zero();
      if (row.phase==="Time off") continue;
      for (const goal of plan.targets?.sports || []) if ((sport==="all" || goal.sport===sport) && dateDay(row.date)===goal.day) {
        for (const key of Object.keys(measureNames)) if (row.target[key]!==null) row.target[key]+=goal[key] || 0;
      }
    }
    const addKm=(current,km)=>current==null || km==null ? null : current+km;
    for (const w of state.workouts) {
      const category=w.type==="strength" ? "strength" : "cycling";
      if (!days.has(w.date) || w.type==="rest" || w.followUp?.choice==="replace" || !(w.minutes>0) || (sport!=="all" && sport!==category)) continue;
      const entry=days.get(w.date).scheduled;
      entry.minutes+=w.minutes;
      entry.load+=stress(w);
      entry.km=addKm(entry.km,category==="strength" ? 0 : Number.isFinite(w.km) ? w.km : speed ? w.minutes*speed/60 : null);
    }
    for (const a of activities) {
      const category=activitySport(a);
      const date=adaptive.recordedDay(a,planner.clock.zone(state.settings));
      if (!days.has(date) || (sport!=="all" && sport!==category)) continue;
      const entry=days.get(date).actual;
      entry.minutes+=a.minutes || 0;
      entry.load+=adaptive.activityLoad(a,state.settings?.ftp);
      entry.km=addKm(entry.km,category==="strength" ? 0 : Number.isFinite(a.km) ? a.km : null);
    }
    return [...days.values()];
  }

  function annualPeriods(days,group,today) {
    const periods=new Map();
    for (const row of days) {
      const key=group==="month" ? row.date.slice(0,7) : monday(row.date);
      if (!periods.has(key)) periods.set(key,{key,start:row.date,end:row.date,phases:new Map(),events:[],target:{},scheduled:{},actual:{},future:true});
      const period=periods.get(key);
      period.end=row.date;
      period.phases.set(row.phase,(period.phases.get(row.phase)||0)+1);
      if (row.event) period.events.push(row.event);
      if (row.date<=today) period.future=false;
      for (const series of ["target","scheduled","actual"]) {
        if (series==="actual" && row.date>today) continue;
        for (const metric of Object.keys(measureNames)) {
          const aggregate=period[series], value=row[series][metric];
          if (value===null || aggregate[metric]===null) aggregate[metric]=null;
          else aggregate[metric]=(aggregate[metric]||0)+value;
        }
      }
    }
    return [...periods.values()].map(p=>({...p,phase:[...p.phases].sort((a,b)=>b[1]-a[1])[0][0]}));
  }

  function renderAnnual(host,state,plan,api,options={}) {
    if (!host) return;
    const esc=api.escape, today=api.today;
    const records=api.reportActivities?.() || state.activities;
    const categories=new Set(["cycling",...(plan.targets?.sports || []).map(r=>r.sport),...records.filter(a=>within(a.date,plan)).map(activitySport)]);
    if (state.workouts.some(w=>within(w.date,plan) && w.type==="strength")) categories.add("strength");
    let sport="cycling";
    let days=annualDays(state,plan,records,sport);
    if (!days.length) return;
    let metric="load",group=days.length>230 ? "month" : "week";
    let selected=plan.startDate>today ? plan.startDate : today>plan.eventDate ? plan.eventDate : today;
    const display=(date,monthOnly=false)=>new Date(date+"T12:00:00Z").toLocaleDateString("en-US",monthOnly ?
      {month:"short",year:"numeric",timeZone:"UTC"} : {month:"short",day:"numeric",timeZone:"UTC"});
    const value=(v)=>v==null ? "—" : metric==="minutes" ? api.duration(Math.round(v)) : Math.round(v).toLocaleString("en-US")+(metric==="km" ? " km" : " TSS");
    const series=[["target","Target"],["scheduled","Scheduled"],["actual","Recorded"]];
    const phaseClass=name=>/recovery|time off/i.test(name) ? "recovery" : /build/i.test(name) ? "build" : /taper|race|special/i.test(name) ? "race" : "base";
    function show(moveFocus) {
      const periods=annualPeriods(days,group,today);
      const current=periods.find(p=>selected>=p.start && selected<=p.end) || periods[0];
      const maximum=Math.max(1,...periods.flatMap(p=>series.map(([s])=>p[s][metric] || 0)));
      const label=(p)=>group==="month" ? display(p.start,true) : display(p.start);
      const bars=periods.map((p,i)=>'<button type="button" class="annual-column" data-period-index="'+i+'" data-phase="'+phaseClass(p.phase)+
        '" aria-pressed="'+(p===current)+'" aria-label="'+esc(label(p)+", "+p.phase+", "+series.map(([s,n])=>n+" "+value(p[s][metric])).join(", "))+
        '"><span class="annual-bars">'+series.map(([s])=>'<i class="annual-'+s+'" style="height:'+((p[s][metric] || 0)*100/maximum).toFixed(2)+'%"></i>').join("")+
        '</span><span class="annual-phase-band" title="'+esc(p.phase)+'"></span><span class="annual-column-label">'+esc(label(p))+'</span>'+
        (p.events.length ? '<b class="annual-race-mark" aria-label="Goal event">'+esc(p.events.map(e=>e.priority).sort()[0])+'</b>' : '')+'</button>').join("");
      function detail(p) {
        const events=p.events.map(e=>'<li><b>'+esc(e.priority)+'</b> '+esc(e.name)+' · '+esc(display(e.date))+'</li>').join("");
        return '<div><strong>'+esc(display(p.start)+' – '+display(p.end))+'</strong><small>'+esc([...p.phases.keys()].join(" · "))+'</small></div>'+
          '<dl>'+series.map(([s,n])=>'<div><dt>'+n+'</dt><dd>'+esc(value(p[s][metric]))+'</dd></div>').join("")+'</dl>'+
          (events?'<ul class="annual-events">'+events+'</ul>':'');
      }
      const optionsList=(pairs,sel)=>pairs.map(([key,name])=>'<option value="'+key+'"'+(key===sel?' selected':'')+'>'+name+'</option>').join("");
      const speed=planSpeed(plan,state.activities,planner.clock.zone(state.settings));
      const info=metric==="km" ? (speed ? 'Scheduled distance uses '+(Math.round(speed*10)/10)+' km/h. Recorded distance comes from your rides.' :
        'Enter a planning speed in Edit targets to see distance estimates. A dash means distance is unavailable.') :
        metric==="load" ? 'TSS uses recorded load where available and a training-load estimate otherwise.' : '';
      const calendarLink=options.preview ? '' : '<a href="#calendar" data-nav="calendar" data-plan-week="'+current.start+'">Open calendar week</a>';
      host.innerHTML='<div class="annual-head"><h3>Season targets</h3><div class="annual-controls"><label>Metric<select data-annual-metric>'+
        optionsList(Object.entries(measureNames),metric)+'</select></label>'+
        (categories.size>1 ? '<label>Sport<select data-annual-sport>'+optionsList([["all","All sports"],...Object.entries(sportNames).filter(([key])=>categories.has(key)),...(categories.has("other") ? [["other","Other"]] : [])],sport)+'</select></label>' : '')+
        '<label>Group by<select data-annual-group>'+
        optionsList([["week","Week"],["month","Month"]],group)+'</select></label></div></div>'+
        '<div class="annual-legend">'+series.map(([s,n])=>'<span><i class="annual-'+s+'"></i>'+n+'</span>').join("")+'</div>'+
        '<div class="annual-axis" aria-hidden="true">'+esc(value(maximum))+'</div><div class="annual-scroll" role="group" aria-label="Training targets by '+group+
        '"><div class="annual-chart" style="--periods:'+periods.length+'">'+bars+'</div></div>'+
        '<div class="annual-detail" aria-live="polite">'+detail(current)+'</div>'+
        '<div class="annual-footer">'+calendarLink+(!options.preview && api.canEdit() && plan.eventDate>=today ? '<button type="button" class="builder-link" data-plan-mode="edit" data-plan-step="targets" data-plan-id="'+esc(plan.id)+'">Edit targets</button>' : '')+'</div>'+
        (info ? '<p class="builder-hint">'+info+'</p>' : '');
      const selectedBar=host.querySelector('.annual-column[aria-pressed="true"]'), scroll=host.querySelector(".annual-scroll");
      if (scroll && selectedBar) scroll.scrollLeft=Math.max(0,selectedBar.offsetLeft-scroll.offsetLeft-scroll.clientWidth/2+selectedBar.offsetWidth/2);
      const readout=host.querySelector(".annual-detail");
      function preview(p) {
        readout.innerHTML=detail(p);
        const link=host.querySelector(".annual-footer [data-plan-week]");
        if (link) link.dataset.planWeek=p.start;
      }
      for (const bar of host.querySelectorAll("[data-period-index]")) {
        const period=periods[Number(bar.dataset.periodIndex)];
        bar.onpointerenter=e=>{if(e.pointerType!=="touch") preview(period);};
        bar.onfocus=()=>preview(period);
        bar.onblur=()=>preview(current);
        bar.onkeydown=e=>{
          if (!["ArrowLeft","ArrowRight","Home","End"].includes(e.key)) return;
          const ix=Number(bar.dataset.periodIndex);
          const next=e.key==="Home"?0:e.key==="End"?periods.length-1:ix+(e.key==="ArrowLeft"? -1:1);
          e.preventDefault();
          host.querySelector('[data-period-index="'+next+'"]')?.focus();
        };
      }
      if(scroll) scroll.onpointerleave=()=>preview(current);
      if (moveFocus) host.querySelector(moveFocus)?.focus({preventScroll:true});
      host.onchange=e=>{
        if (e.target.matches("[data-annual-metric]")) {metric=e.target.value;show("[data-annual-metric]");}
        else if (e.target.matches("[data-annual-sport]")) {sport=e.target.value;days=annualDays(state,plan,records,sport);show("[data-annual-sport]");}
        else if (e.target.matches("[data-annual-group]")) {group=e.target.value;show("[data-annual-group]");}
      };
      host.onclick=e=>{
        const button=e.target.closest("[data-period-index]");
        if (!button) return;
        selected=periods[Number(button.dataset.periodIndex)].start;
        show('.annual-column[aria-pressed="true"]');
      };
    }
    show();
  }

  function open(state,api,options = {}) {
    if (!api.canEdit()) return;
    const esc = api.escape;
    const draft = structuredClone(defaults(state,api.today,options));
    const existing = draft.source==="saved" || draft.source==="calendar";
    const order = [1,2,3,4,5,6,0];
    const disciplineLabels = {road:"Road",gravel:"Gravel",mtb:"Mountain bike",cyclocross:"Cyclocross",indoor:"Indoor cycling"};
    const focusLabels = {endurance:"Build endurance",threshold:"Raise sustained power",vo2:"Improve high-intensity power",gravel:"Prepare for long gravel rides",maintain:"Maintain fitness"};
    const roleLabels = {endurance:"Endurance",long:"Long ride",quality:"Intervals"};
    const formatLabels = {indoor:"Indoor structured",outdoor:"Outdoor structured",solo:"Solo ride",group:"Group ride","zwift-race":"Zwift race"};
    const approachText = {
      Conservative:"Lower starting workload and a gentler progression.",
      Moderate:"A gradual build with more room for recovery.",
      Balanced:"Steady progression across work and recovery weeks.",
      Demanding:"A higher initial workload and a faster build.",
      Aggressive:"The highest starting workload and fastest progression within your availability."
    };
    const display = date => new Date(date+"T12:00:00Z").toLocaleDateString("en-US",{month:"short",day:"numeric",year:"numeric",timeZone:"UTC"});
    const choices = (labels,value) => Object.entries(labels).map(([id,label])=>
      '<option value="'+esc(id)+'"'+(String(value)===id?' selected':'')+'>'+esc(label)+'</option>').join("");
    const input = (label,attrs) => '<label class="field">'+label+'<input '+attrs+'></label>';
    const select = (label,attrs,items,value) => '<label class="field">'+label+'<select '+attrs+'>'+choices(items,value)+'</select></label>';
    const calendarRaces = state.workouts.filter(w=>w.type==="race").sort((a,b)=>a.date.localeCompare(b.date));
    const raceEvent = (race,priority) => ({id:race.eventId || race.id,name:race.title,date:race.date,minutes:Math.max(1,Math.round(race.minutes||180)),priority,
      ...(race.goalTime ? {goalTime:race.goalTime} : {}),...(race.venue ? {venue:race.venue} : {})});
    const newEvent = () => ({id:crypto.randomUUID(),name:"",date:"",minutes:180,priority:draft.events.length ? "B" : "A"});
    let fitnessEnd = draft.mode==="fitness" ? draft.eventDate : addDays(draft.startDate,83);
    let customName = existing ? draft.name : "";
    let scheduleCustomized = !!existing;
    // A calendar-only plan's first observed week is its recoverable starting schedule.
    let suggestedWeek = draft.recommendedWeek ? structuredClone(draft.recommendedWeek) :
      existing ? {weeklyHours:draft.weeklyHours,schedule:structuredClone(draft.schedule)} : null;
    let step = options.step==="targets" ? 3 : options.step==="events" && draft.mode==="event" ? 1 : 0;
    let preview;
    let draggedDay = null;
    let liveForm;
    draft.events ||= [];
    draft.timeOff ||= [];
    if (draft.mode==="event" && !draft.events.length) {
      const event = newEvent();
      draft.events.push({...event,date:draft.eventDate,name:draft.eventName||"",minutes:draft.eventMinutes||180});
    }
    function steps() { return ["Goal",draft.mode==="fitness" ? "Fitness" : "Events","Approach","Schedule","Review"]; }
    function progress() {
      return '<ol class="builder-progress" aria-label="Plan builder steps">'+steps().map((label,i)=>
        '<li'+(i===step?' aria-current="step"':'')+' class="'+(i<step?'complete':'')+'"><span>'+esc(label)+'</span></li>').join("")+'</ol>';
    }
    function suggestedIntensity() {
      const maximum = draft.schedule.length || draft.weekdays.length;
      const count = ["Demanding","Aggressive"].includes(draft.approach) ? 2 : 1;
      return Math.min(count,Math.floor((maximum+1)/2));
    }
    function goalPage() {
      const option = (id,title,description) => '<label class="builder-choice"><input type="radio" required name="mode" value="'+id+'"'+
        (draft.mode===id?' checked':'')+'><span><b>'+title+'</b><small>'+description+'</small></span></label>';
      return '<fieldset class="builder-fieldset"><legend>What are you training for?</legend><div class="builder-choice-grid">'+
        option("event","Prepare for an event","Plan your season around one or more races.")+
        option("fitness","Work on fitness","Choose a cycling goal and a training block.")+'</div></fieldset>'+
        '<div class="field-grid">'+input("Plan start date",'name="startDate" type="date" required value="'+esc(draft.startDate)+'"')+
        select("Primary discipline",'name="discipline"',disciplineLabels,draft.discipline)+'</div>'+
        '<p class="builder-hint">Already training? Enter the original start date to keep your place in the season.</p>';
    }
    function eventPage() {
      const selectedIds = new Set(draft.events.map(e=>e.id));
      const available = calendarRaces.filter(w=>!selectedIds.has(w.eventId || w.id) && w.date>=draft.startDate && (!w.planId || w.planId===draft.id));
      const rows = draft.events.map((event,i)=>'<fieldset class="builder-event" data-event-row="'+i+'"><legend>Event '+(i+1)+'</legend>'+
        '<div class="builder-event-grid">'+input("Event name",'name="eventName" maxlength="80" required value="'+esc(event.name)+'"')+
        input("Event date",'name="eventDate" type="date" min="'+esc(draft.startDate)+'" required value="'+esc(event.date)+'"')+
        select("Priority",'name="priority"',{A:"A · Season goal",B:"B · Secondary",C:"C · Practice"},event.priority)+
        input("Duration (min)",'name="eventMinutes" type="number" min="1" max="2880" required value="'+esc(event.minutes)+'"')+'</div>'+
        '<details class="builder-event-details"'+(event.goalTime || event.venue ? ' open':'')+'><summary>Finish target and venue</summary><div class="field-grid">'+
        input("Finish-time target",'name="goalTime" maxlength="80" value="'+esc(event.goalTime||"")+'"')+
        input("Venue",'name="venue" maxlength="160" value="'+esc(event.venue||"")+'"')+'</div></details>'+
        '<button type="button" class="builder-link" data-stage="'+i+'">Add next stage</button><button type="button" class="builder-link" data-remove-event="'+i+'">Remove event</button></fieldset>').join("");
      const include = available.length ? '<div class="builder-import">'+select("Races on your calendar",'data-race-choice',
        Object.fromEntries(available.map(r=>[r.id,r.title+" · "+display(r.date)])),available[0].id)+
        '<button class="button" type="button" data-include-race>Include event</button></div>' : "";
      return '<p class="builder-intro">Choose A for a target you want to peak for, B for a shorter taper, or C to treat the event as a training day.</p>'+
        include+rows+'<button type="button" class="button" data-add-event>Add event</button>';
    }
    function fitnessPage() {
      return '<div class="field-grid">'+select("Training focus",'name="goal"',focusLabels,draft.goal)+
        select("Plan structure",'name="phase"',{"":"Progress through phases",Base:"Base phase only",Build:"Build phase only",Specialty:"Specialty phase only"},draft.phase||"")+'</div>'+
        '<fieldset class="builder-fieldset builder-length"><legend>Training block</legend>'+
        [4,8,12].map(weeks=>'<button type="button" data-length="'+weeks+'" class="button" aria-pressed="'+
          (fitnessEnd===addDays(draft.startDate,7*weeks-1))+'">'+weeks+' weeks</button>').join("")+'</fieldset>'+
        input("Plan end date",'name="fitnessEnd" type="date" required min="'+esc(draft.startDate)+'" value="'+esc(fitnessEnd)+'"');
    }
    function approachPage() {
      const recent = recentVolume(state.activities,api.today,planner.clock.zone(state.settings)).baseline;
      const history = recent===null ? "Your weekly availability sets the starting point until more rides are recorded." :
        "Your recorded cycling averaged "+api.duration(Math.round(recent))+" per week over the past four weeks.";
      const opts = approaches.map((value,i)=>'<label class="builder-approach"><input type="radio" required name="approach" value="'+value+'"'+
        (draft.approach===value?' checked':'')+'><span><b>'+value+'</b><small>'+approachText[value]+'</small></span>'+
        '<span class="builder-level" aria-hidden="true">'+Array.from({length:5},(_,n)=>'<i'+(n<=i?' class="on"':'')+'></i>').join("")+'</span></label>').join("");
      return '<p class="builder-intro">'+esc(history)+'</p><fieldset class="builder-fieldset"><legend>Training approach</legend>'+opts+'</fieldset>'+
        (draft.mode==="event" ? select("Workout focus",'name="goal"',focusLabels,draft.goal) : "");
    }
    function weekPanel() {
      const rows = order.map(day=>{
        const row = draft.schedule.find(r=>r.day===day);
        const name = dayNames[day];
        const toggle = '<label class="builder-day-toggle"><input type="checkbox" data-toggle-day="'+day+'"'+(row?' checked':'')+'><span>'+name+'</span></label>';
        const moveChoices = Object.fromEntries(order.filter(d=>d!==day).map(d=>[d,dayNames[d]]));
        const fields = row ? '<label class="field"><span>Workout</span><select name="role" aria-label="'+name+' workout">'+choices(roleLabels,row.role)+'</select></label>'+
          '<label class="field"><span>Format</span><select name="rideMode" aria-label="'+name+' format">'+choices(formatLabels,row.mode)+'</select></label>'+
          '<label class="field"><span>Minutes</span><input type="number" name="minutes" min="15" max="600" required aria-label="'+name+' minutes" value="'+esc(row.minutes)+'"></label>'+
          '<label class="field"><span>Move or swap</span><select data-swap="'+day+'" aria-label="Move or swap '+name+'"><option value="">Move…</option>'+choices(moveChoices,"")+'</select></label>' :
          '<span class="builder-rest">Rest day</span>';
        return '<div class="builder-day-row" data-day="'+day+'"><div class="builder-day-name">'+toggle+
          (row?'<span class="builder-grip" draggable="true" title="Drag workout to another day" aria-hidden="true">⠿</span>':'')+'</div>'+fields+'</div>';
      }).join("");
      const qualityCount = draft.schedule.filter(r=>r.role==="quality").length;
      const counts = Object.fromEntries(Array.from({length:draft.schedule.length+1},(_,n)=>[n,String(n)]));
      return '<div class="builder-schedule-head"><div class="field-grid">'+
        input("Weekly time budget (hours)",'name="weeklyHours" type="number" min="1" max="25" step=".25" required value="'+esc(draft.weeklyHours)+'"')+
        select("Interval days per week",'name="qualityCount"',counts,qualityCount)+'</div>'+
        '<button type="button" class="builder-link" data-restore>Restore suggested week</button></div>'+
        '<p class="builder-schedule-note" role="status"></p><p class="builder-hint">Set your usual ride lengths. Recovery and taper weeks can be shorter. Drag a ride or use Move to switch days.</p>'+
        '<div class="builder-week-grid">'+rows+'</div>';
    }
    function targetsPanel() {
      const settings=draft.targets || {}, added=settings.weeks || [];
      const start=validDate(draft.startDate) ? monday(draft.startDate) : api.today;
      const end=config().eventDate;
      const weekOptions={};
      for (let week=start;week<=end && Object.keys(weekOptions).length<106;week=addDays(week,7)) weekOptions[week]=display(week);
      const limit=(field,value,min,max,step="1")=>'type="number" name="'+field+'" min="'+min+'" max="'+max+'" step="'+step+'" value="'+esc(value ?? "")+'"';
      const rows=added.map((r,i)=>{
        const choicesForWeek={...weekOptions};
        if (!choicesForWeek[r.week]) choicesForWeek[r.week]=r.week+" (outside plan)";
        return '<fieldset class="builder-event" data-target-row="'+i+'"><legend>Custom week '+(i+1)+'</legend><div class="target-fields">'+
          select("Week beginning",'name="targetWeek"',choicesForWeek,r.week)+
          select("Phase",'name="targetPhase"',{"":"Automatic",...Object.fromEntries(phaseNames.map(name=>[name,name]))},r.phase || "")+
          input("Time (min)",limit("targetMinutes",r.minutes,0,1500))+input("Load (TSS)",limit("targetLoad",r.load,0,3000,"any"))+
          input("Distance (km)",limit("targetKm",r.km,0,2000,"any"))+'</div><button type="button" class="builder-link" data-remove-target="'+i+'">Remove custom week</button></fieldset>';
      }).join("");
      return '<details class="builder-breaks builder-targets"'+(options.step==="targets" || added.length ? ' open':'')+'><summary>Season targets and recovery weeks</summary>'+
        '<div><div class="target-fields">'+input("Recovery every (weeks)",limit("recoveryEvery",settings.recoveryEvery ?? 4,2,8))+
        input("Build step (% of weekly budget)",limit("buildStep",settings.buildStep ?? 8,0,20,"any"))+
        input("Recovery volume reduction (%)",limit("recoveryCut",settings.recoveryCut ?? planner.defaultRecoveryCut,10,70,"any"))+
        input("Planning speed (km/h)",limit("speedKmh",settings.speedKmh,3,80,"any"))+'</div>'+
        '<p class="builder-hint">Build weeks step up to your weekly time budget. Distance estimates use your planning speed or the previous 90 days of cycling before the plan.</p>'+
        rows+'<button type="button" class="button" data-add-target>Add custom week</button>'+
        '<p class="builder-hint">Set a phase or a weekly time, load or distance target. A lower target limits new rides. Your booked events, availability and recovery still shape the calendar.</p></div></details>';
    }

    function sportTargetPanel() {
      const settings=draft.targets || {};
      const optional=(label,name,value,max,step)=>input(label,'name="'+name+'" type="number" min="0" max="'+max+'" step="'+step+'" value="'+esc(value ?? "")+'"');
      const sportOptions=Object.fromEntries(Object.entries(sportNames).filter(([key])=>key!=="cycling"));
      const rows=(settings.sports || []).map((row,i)=>'<fieldset class="builder-event" data-sport-target="'+i+'"><legend>Weekly cross-training target</legend><div class="target-fields">'+
        select("Sport",'name="crossSport"',sportOptions,row.sport)+select("Target day",'name="crossDay"',Object.fromEntries(dayNames.map((name,id)=>[id,name])),row.day)+
        optional("Time (min)","crossMinutes",row.minutes,1500,"1")+optional("Load (TSS)","crossLoad",row.load,3000,"any")+
        optional("Distance (km)","crossKm",row.km,1000,"any")+'</div><button type="button" class="builder-link" data-remove-sport="'+i+'">Remove sport target</button></fieldset>').join("");
      return '<details class="builder-breaks builder-targets"'+(rows ? ' open':'')+'><summary>Cross-training targets</summary><div>'+
        '<p class="builder-hint">Track weekly running, swimming, walking or strength goals alongside your cycling plan. Synced activities count toward their sport in Season targets.</p>'+
        rows+'<button type="button" class="button" data-add-sport>Add sport target</button></div></details>';
    }

    function readTargets(form) {
      const settings={};
      for (const [key,defaultValue] of [["recoveryEvery",4],["buildStep",8],["recoveryCut",planner.defaultRecoveryCut],["speedKmh",null]]) {
        const field=form.elements[key];
        if (field.value!=="" && Number(field.value)!==defaultValue) settings[key]=Number(field.value);
      }
      const weeks=[...form.querySelectorAll("[data-target-row]")].map(row=>{
        const read=key=>row.querySelector('[name="'+key+'"]').value;
        const target={week:read("targetWeek")};
        if (read("targetPhase")) target.phase=read("targetPhase");
        for (const [key,name] of [["minutes","targetMinutes"],["load","targetLoad"],["km","targetKm"]]) {
          if (read(name)!=="") target[key]=Number(read(name));
        }
        return target;
      });
      const sports=[...form.querySelectorAll("[data-sport-target]")].map(row=>{
        const read=key=>row.querySelector('[name="'+key+'"]').value;
        const goal={sport:read("crossSport"),day:Number(read("crossDay"))};
        for (const [key,name] of [["minutes","crossMinutes"],["load","crossLoad"],["km","crossKm"]])
          if (read(name)!=="") goal[key]=Number(read(name));
        return goal;
      });
      if (sports.length) settings.sports=sports;
      if (weeks.length) settings.weeks=weeks;
      if (Object.keys(settings).length) draft.targets=settings;
      else delete draft.targets;
    }

    function breaksPanel() {
      const calendar=adaptive.awayPeriods(state.workouts)
        .filter(r=>r.startDate<=draft.eventDate && r.endDate>=draft.startDate)
        .map(r=>r.startDate===r.endDate ? display(r.startDate) : display(r.startDate)+" – "+display(r.endDate));
      const breaks = draft.timeOff.map((b,i)=>'<div class="builder-time-off" data-break-row="'+i+'">'+
        input("First day off",'type="date" name="breakStart" required value="'+esc(b.startDate)+'"')+
        input("Last day off",'type="date" name="breakEnd" required value="'+esc(b.endDate)+'"')+
        '<button type="button" class="builder-link" data-remove-break="'+i+'">Remove</button></div>').join("");
      return '<details class="builder-breaks"'+(breaks || calendar.length?' open':'')+'><summary>Time off'+(breaks?' ('+draft.timeOff.length+')':'')+'</summary>'+
        (calendar.length ? '<p class="builder-hint">Your calendar already reserves '+esc(calendar.join(", "))+'. Edit these dates in Calendar → Time away.</p>' : '')+
        '<div>'+breaks+'<button type="button" class="button" data-add-break>Add time off</button></div></details>';
    }
    function readPage(form) {
      const fields = form.elements;
      if (step===0) {
        draft.mode=fields.mode.value;
        draft.startDate=fields.startDate.value;
        draft.discipline=fields.discipline.value;
      } else if (step===1 && draft.mode==="event") {
        form.querySelectorAll("[data-event-row]").forEach((row,i)=>{
          Object.assign(draft.events[i],{name:row.querySelector('[name="eventName"]').value.trim(),
            date:row.querySelector('[name="eventDate"]').value,minutes:Number(row.querySelector('[name="eventMinutes"]').value),
            priority:row.querySelector('[name="priority"]').value});
          for (const key of ["goalTime","venue"]) {
            const value=row.querySelector('[name="'+key+'"]').value.trim();
            if (value || Object.hasOwn(draft.events[i],key)) draft.events[i][key]=value;
          }
        });
      } else if (step===1) {
        fitnessEnd=fields.fitnessEnd.value;
        draft.goal=fields.goal.value;
        if (fields.phase.value) draft.phase=fields.phase.value;
        else delete draft.phase;
      } else if (step===2) {
        draft.approach=fields.approach.value;
        if (fields.goal) draft.goal=fields.goal.value;
      } else if (step===3) {
        readTargets(form);
        draft.weeklyHours=Number(fields.weeklyHours.value);
        for (const row of draft.schedule) {
          const el=form.querySelector('[data-day="'+row.day+'"]');
          row.minutes=Number(el.querySelector('[name="minutes"]').value);
          row.mode=el.querySelector('[name="rideMode"]').value;
          row.role=el.querySelector('[name="role"]').value;
        }
        form.querySelectorAll("[data-break-row]").forEach((row,i)=>{
          draft.timeOff[i]={startDate:row.querySelector('[name="breakStart"]').value,endDate:row.querySelector('[name="breakEnd"]').value};
        });
      } else if (step===4) {
        customName=fields.planName.value.trim();
      }
    }
    function scheduleNote(form) {
      const minutes=sumMinutes(draft.schedule);
      const hard = draft.schedule.filter(r=>r.role==="quality" || r.mode==="zwift-race").map(r=>r.day);
      const warnings=[];
      if (!draft.schedule.length) warnings.push("Select at least one riding day.");
      if (hard.length>3) warnings.push("This week includes more than three hard rides.");
      if (hard.some(d=>hard.includes((d+1)%7))) warnings.push("Hard rides fall on consecutive days. Switchback may reduce the second ride.");
      if (minutes>draft.weeklyHours*60) warnings.push("Ride lengths exceed your weekly budget. The plan will scale training time to fit.");
      const node=form.querySelector(".builder-schedule-note");
      node.textContent=draft.schedule.length+" riding days · "+api.duration(minutes)+" scheduled"+(warnings.length ? ". "+warnings.join(" ") : "");
      node.classList.toggle("builder-warning",warnings.length>0);
    }
    function config() {
      const events = draft.mode==="event" ? [...draft.events].sort((a,b)=>a.date.localeCompare(b.date)) : [];
      const last = events.at(-1);
      const goalEvent = [...events].reverse().find(e=>e.priority==="A") || last;
      const name = customName || goalEvent?.name || focusLabels[draft.goal];
      const c = {...draft,name,events,eventName:last?.name || name,eventDate:last?.date || fitnessEnd,
        eventMinutes:last?.minutes || 0,weekdays:draft.schedule.map(r=>r.day).sort((a,b)=>a-b)};
      if (c.mode!=="fitness") delete c.phase;
      if (suggestedWeek) c.recommendedWeek=structuredClone(suggestedWeek);
      return c;
    }
    function preparePreview() {
      const c = config();
      const decisions=new Map(),explanations=new WeakMap();
      const result = build(state,c,api.today,decisions);
      // The builder controls which rows it creates/replaces. Project the same
      // load as calendar moves and sync so the review includes downstream effects.
      const projection=api.replan(result.workouts,{plan:result.primaryPlan,plans:result.plans,explanations});
      const workouts=projection.workouts;
      const outside=projection.changes.filter(c=>!within(c.date,result.plan));
      preview={result,workouts,outside,decisions,explanations,expectedWorkouts:state.workouts,expectedActivities:state.activities,
        expectedWellness:state.wellness,originalSettings:JSON.stringify(state.settings)};
    }
    function reviewPage() {
      const {result,workouts,outside}=preview;
      const plan=result.plan;
      const weeks=weekRows(workouts,plan.startDate,plan.eventDate);
      const byWeek = new Map(weeks.map(w=>[w.date,[]]));
      for (const w of visibleRows(workouts)) {
        if (w.date>=plan.startDate && w.date<=plan.eventDate) byWeek.get(monday(w.date))?.push(w);
      }
      const rows = weeks.map(w=>{
        const list=byWeek.get(w.date).map(s=>'<li><span>'+dayNames[dateDay(s.date)].slice(0,3)+'</span><b>'+esc(library.displayTitle(s))+(globalThis.RideProfile?.plannedMini(s) || "")+'</b><span>'+
          (s.minutes ? esc(api.duration(s.minutes)) : "Rest")+'</span>'+
          (preview.decisions.has(s.id) ? globalThis.RideWorkoutWhy?.render(s,{plan,ftp:state.settings.ftp,
            decision:preview.decisions.get(s.id),evidence:preview.explanations.get(s),compact:true}) || "" : "")+'</li>').join("");
        return '<details class="builder-week-detail"><summary><span>'+display(w.date)+'</span><b>'+esc(w.phase||"Scheduled")+'</b><span>'+
          esc(api.duration(w.minutes))+' · '+Math.round(w.load)+' TSS</span></summary><ul class="builder-sessions">'+list+'</ul></details>';
      }).join("");
      const events=plan.events.length ? '<details class="builder-review-events"><summary>'+plan.events.length+' season '+(plan.events.length===1?'event':'events')+'</summary><ul>'+
        plan.events.map(e=>'<li><b>'+esc(e.priority)+'</b><span>'+esc(e.name)+'</span><span>'+esc(display(e.date))+'</span></li>').join("")+'</ul></details>' : "";
      return input("Plan name",'name="planName" maxlength="80" required value="'+esc(customName || plan.name)+'"')+
        '<p class="builder-review-meta">'+esc(display(plan.startDate))+' – '+esc(display(plan.eventDate))+' · '+esc(plan.approach)+' · '+esc(plan.weeklyHours)+' h/week</p>'+
        events+
        (outside.length ? '<details class="builder-review-events"><summary>Workouts adapting outside this plan ('+outside.length+')</summary><ul>'+
          outside.map(c=>'<li><span>'+display(c.date)+'</span><span>'+esc(c.toTitle)+' · '+esc(api.duration(c.toMinutes))+'</span></li>').join("")+'</ul></details>' : '')+
        (result.personalized ? '<p class="builder-hint">Recent ride reviews inform the first comparable session in each supported focus.</p>' : '')+
        '<div data-target-preview></div><h3>Weekly outline</h3><div id="builder-preview" class="builder-scroll" tabindex="0" aria-label="Weekly plan preview">'+rows+'</div>'+
        '<p class="builder-hint">Applying this plan replaces '+result.replaced+' scheduled '+(result.replaced===1?'entry':'entries')+
        '. '+result.protectedCount+' protected '+(result.protectedCount===1?'entry stays':'entries stay')+' in place.</p>';
    }
    function swap(from,to) {
      if (from===to) return;
      for (const row of draft.schedule) {
        if (row.day===from) row.day=to;
        else if (row.day===to) row.day=from;
      }
      scheduleCustomized=true;
      show('[data-toggle-day="'+to+'"]');
    }
    function inputError(form,message) {
      const error=form.querySelector(".builder-error");
      error.textContent=message;
      error.hidden=false;
      error.focus();
    }
    function validateStep() {
      if (step===0 && !validDate(draft.startDate)) throw Error("Choose a valid plan start date.");
      if (step===1 && draft.mode==="event") {
        if (!draft.events.length) throw Error("Add a goal event or choose a fitness plan.");
        if (new Set(draft.events.map(e=>e.date)).size!==draft.events.length) throw Error("Give each event its own date.");
      }
      if (step===1 && config().eventDate<api.today) throw Error("Choose a plan that ends today or later.");
      if (step===3 && !draft.schedule.length) throw Error("Select at least one riding day.");
    }
    function apply(form) {
      if (!api.canEdit()) return;
      if (!customName) {inputError(form,"Enter a plan name."); return;}
      const p=preview;
      if (state.workouts!==p.expectedWorkouts || state.activities!==p.expectedActivities || state.wellness!==p.expectedWellness ||
        JSON.stringify(state.settings)!==p.originalSettings) {
        step=3;
        show();
        inputError(document.getElementById("plan-builder-form"),"Your calendar changed. Review the updated plan before applying.");
        return;
      }
      const plan={...p.result.plan,name:customName};
      if (plan.mode==="fitness") plan.eventName=customName;
      const result=p.result;
      const plans=result.plans.map(other=>other.id===plan.id ? plan : other);
      const primary=result.primaryPlan.id===plan.id ? plan : result.primaryPlan;
      const settings={plan:primary,plans};
      if (typeof window !== "undefined" && window.RidePublicBoard) window.RidePublicBoard.seasonPlans(plans);
      if (api.applyPlan({workouts:p.workouts,settings,editedPlanId:plan.id,expectedWorkouts:p.expectedWorkouts,expectedActivities:p.expectedActivities,expectedWellness:p.expectedWellness})) {
        for (const w of p.workouts) {
          const decision=p.decisions.get(w.id);
          if (decision) appliedAllocations.set(w,explainAllocation(w,plan,decision));
        }
        api.close(); api.notify("Training plan saved to your calendar.");
      }
    }
    function show(focus) {
      const titles=["Choose your goal",draft.mode==="fitness"?"Set a fitness goal":"Plan your events","Set your training approach","Design your training week","Review your plan"];
      const pages=[goalPage,draft.mode==="fitness"?fitnessPage:eventPage,approachPage,()=>weekPanel()+targetsPanel()+sportTargetPanel()+breaksPanel(),reviewPage];
      // Removing the focused schedule input may dispatch a final change on the old form.
      const dialog=document.getElementById("dialog");
      const scrollTop=focus ? (dialog.querySelector(".dialog-scroll")?.scrollTop ?? 0) : 0;
      liveForm=null;
      api.modal(api.modalHead((existing?"Edit training plan":"Build a training plan")+" · "+(step+1)+" of 5",titles[step])+
        '<form id="plan-builder-form" class="dialog-body builder-form">'+progress()+pages[step]()+
        '<p class="builder-error" role="alert" tabindex="-1" hidden></p><div class="dialog-actions">'+
        (step ? '<button type="button" class="button" data-builder-back>Back</button>' : '<button type="button" class="button" data-close>Cancel</button>')+
        '<button class="button primary" type="submit"'+(step===4?' data-builder-apply':'')+'>'+
        (step===4?"Apply to calendar":step===3?"Preview plan":"Continue")+'</button></div></form>');
      const form=document.getElementById("plan-builder-form");
      liveForm=form;
      if (step===4) renderAnnual(form.querySelector("[data-target-preview]"),{...state,workouts:preview.workouts},preview.result.plan,api,{preview:true});
      if (step===3) scheduleNote(form);
      const heading=document.getElementById("dialog-title");
      heading.tabIndex=-1;
      const target=focus && form.querySelector(focus) || heading;
      dialog.querySelector(".dialog-scroll").scrollTop=scrollTop;
      target.focus({preventScroll:true});
      if (focus) target.scrollIntoView({block:"nearest"});
      form.addEventListener("input",e=>{
        if (form!==liveForm) return;
        if (step===3 && e.target.matches('[name="minutes"],[name="weeklyHours"]')) {
          readPage(form); scheduleCustomized=true; scheduleNote(form);
        }
      });
      form.addEventListener("change",e=>{
        if (form!==liveForm || !api.canEdit()) return;
        const el=e.target;
        if (step===0 && el.name==="mode") {
          const formerMode=draft.mode;
          readPage(form);
          if (formerMode!==draft.mode && !existing && draft.mode==="fitness" && draft.goal==="gravel") draft.goal="endurance";
          show('[name="mode"]:checked'); return;
        }
        if (step!==3) return;
        readPage(form);
        scheduleCustomized=true;
        if (el.matches("[data-toggle-day]")) {
          const day=Number(el.dataset.toggleDay);
          if (el.checked) {
            const days=[...draft.schedule.map(r=>r.day),day];
            const recommendation=recommendSchedule(days,draft.weeklyHours||6,suggestedIntensity());
            draft.schedule.push(recommendation.find(r=>r.day===day));
          } else draft.schedule=draft.schedule.filter(r=>r.day!==day);
          show('[data-toggle-day="'+day+'"]');
        } else if (el.matches("[data-swap]") && el.value!=="") {
          swap(Number(el.dataset.swap),Number(el.value));
        } else if (el.name==="qualityCount") {
          const requested=Number(el.value);
          const recommended=recommendSchedule(draft.schedule.map(r=>r.day),draft.weeklyHours||6,requested);
          const chosen=recommended.filter(r=>r.role==="quality").map(r=>r.day);
          // Fill explicitly requested interval slots even when ideal recovery spacing is unavailable.
          const gap=day=>chosen.length ? Math.min(...chosen.map(d=>Math.min(Math.abs(day-d),7-Math.abs(day-d)))) : 0;
          while (chosen.length<requested) {
            const next=recommended.filter(r=>!chosen.includes(r.day)).sort((a,b)=>
              gap(b.day)-gap(a.day) || Number(a.role==="long")-Number(b.role==="long") || a.day-b.day)[0];
            chosen.push(next.day);
          }
          for (const row of draft.schedule) row.role=chosen.includes(row.day) ? "quality" : recommended.find(r=>r.day===row.day).role;
          show('[name="qualityCount"]');
        } else if (el.name==="role" || el.name==="rideMode") {
          show('[data-day="'+el.closest("[data-day]").dataset.day+'"] [name="'+el.name+'"]');
        }
      });
      form.addEventListener("dragstart",e=>{
        if (!e.target.matches("[draggable=true]")) return;
        draggedDay=Number(e.target.closest("[data-day]").dataset.day);
        e.dataTransfer.effectAllowed="move";
        e.dataTransfer.setData("text/plain",String(draggedDay));
      });
      form.addEventListener("dragover",e=>{
        if (draggedDay!==null && e.target.closest("[data-day]")) e.preventDefault();
      });
      form.addEventListener("drop",e=>{
        const dest=e.target.closest("[data-day]");
        if (draggedDay===null || !dest || !api.canEdit()) return;
        e.preventDefault();
        readPage(form); swap(draggedDay,Number(dest.dataset.day)); draggedDay=null;
      });
      form.addEventListener("dragend",()=>{draggedDay=null;});
      form.addEventListener("click",e=>{
        const button=e.target.closest('button[type="button"]');
        if (!button || button.hasAttribute("data-close") || !api.canEdit()) return;
        readPage(form);
        if (button.hasAttribute("data-builder-back")) {step--; show(); return;}
        if (button.hasAttribute("data-length")) {
          fitnessEnd=addDays(draft.startDate,Number(button.dataset.length)*7-1); show('[data-length="'+button.dataset.length+'"]');
        } else if (button.hasAttribute("data-add-event") || button.hasAttribute("data-include-race")) {
          const blank=draft.events.findIndex(row=>!row.name);
          const race=button.hasAttribute("data-include-race") && calendarRaces.find(w=>w.id===form.querySelector("[data-race-choice]").value);
          const index=race && blank>=0 ? blank : draft.events.length;
          if (index>=40) {inputError(form,"A plan can include up to 40 events."); return;}
          draft.events[index]=race ? raceEvent(race,index===0?"A":"B") : newEvent();
          show('[data-event-row="'+index+'"] input');
        } else if (button.hasAttribute("data-stage")) {
          if (draft.events.length>=40) {inputError(form,"A plan can include up to 40 events."); return;}
          const base=draft.events[Number(button.dataset.stage)];
          if (!validDate(base.date) || !base.name) {inputError(form,"Enter the event name and date before adding its next stage."); return;}
          const number=Number(base.name.match(/ · Stage (\d+)$/)?.[1] || 1)+1;
          const suffix=" · Stage "+number;
          const name=base.name.replace(/ · Stage \d+$/,"").slice(0,80-suffix.length)+suffix;
          draft.events.push({...base,id:crypto.randomUUID(),name,date:addDays(base.date,1)});
          show('[data-event-row="'+(draft.events.length-1)+'"] input');
        } else if (button.hasAttribute("data-remove-event")) {
          draft.events.splice(Number(button.dataset.removeEvent),1); show("[data-add-event]");
        } else if (button.hasAttribute("data-add-sport")) {
          const targets=draft.targets ||= {}, sports=targets.sports ||= [];
          const sport=["run","swim","walk","strength"].find(key=>!sports.some(row=>row.sport===key));
          if (!sport) {inputError(form,"All four cross-training sports already have a weekly target.");return;}
          sports.push({sport,day:6,minutes:30});
          show('[data-sport-target="'+(sports.length-1)+'"] select');
        } else if (button.hasAttribute("data-remove-sport")) {
          draft.targets.sports.splice(Number(button.dataset.removeSport),1);
          show("[data-add-sport]");
        } else if (button.hasAttribute("data-add-target")) {
          const targets=draft.targets ||= {}, weeks=targets.weeks ||= [];
          const last=config().eventDate;
          let week=monday(draft.startDate>api.today ? draft.startDate : api.today);
          while (week<=last && weeks.some(row=>row.week===week)) week=addDays(week,7);
          if (week>last) {inputError(form,"Every remaining plan week already has custom targets.");return;}
          weeks.push({week});
          show('[data-target-row="'+(weeks.length-1)+'"] select');
        } else if (button.hasAttribute("data-remove-target")) {
          draft.targets?.weeks?.splice(Number(button.dataset.removeTarget),1);
          show("[data-add-target]");
        } else if (button.hasAttribute("data-add-break")) {
          if (draft.timeOff.length>=40) {inputError(form,"A plan can include up to 40 time-off periods."); return;}
          draft.timeOff.push({startDate:"",endDate:""}); show('[data-break-row="'+(draft.timeOff.length-1)+'"] input');
        } else if (button.hasAttribute("data-remove-break")) {
          draft.timeOff.splice(Number(button.dataset.removeBreak),1); show(draft.timeOff.length ? "[data-add-break]" : ".builder-breaks summary");
        } else if (button.hasAttribute("data-restore")) {
          draft.schedule=structuredClone(suggestedWeek.schedule);
          draft.weeklyHours=suggestedWeek.weeklyHours;
          show("[data-restore]");
        }
      });
      form.addEventListener("submit",e=>{
        e.preventDefault();
        if (!api.canEdit()) return;
        readPage(form);
        try {
          validateStep();
          if (step===4) {apply(form); return;}
          if (step===2 && (!suggestedWeek || !scheduleCustomized)) {
            suggestedWeek={weeklyHours:draft.weeklyHours,schedule:recommendSchedule(draft.weekdays,draft.weeklyHours,suggestedIntensity())};
            if (!scheduleCustomized) draft.schedule=structuredClone(suggestedWeek.schedule);
          }
          if (step===3) preparePreview();
          step++; show();
        } catch(error) {inputError(form,error.message);}
      });
    }
    show();
  }

  function removalPreview(state,id,today) {
    const plans=listPlans(state,today);
    const plan=plans.find(p=>p.id===id);
    if (!validDate(today) || !plan || plan.eventDate<today)
      throw Error("Choose a current or upcoming plan to remove.");
    const remaining=plans.filter(p=>p!==plan).map(({source,...p})=>p);
    const eventIds=new Set(plan.events.map(e=>e.id));
    const zone=planner.clock.zone(state.settings);
    const recorded=new Set(state.activities.map(a=>adaptive.recordedDay(a,zone)));
    let removed=0, ridesRemoved=0, kept=0, eventsKept=0;
    const workouts=[];
    for (const w of state.workouts) {
      const onLegacyPlan=!w.planId && within(w.date,plan) &&
        (generatedId(w.id) || (w.type==="race" && eventIds.has(w.eventId || w.id)));
      if (w.planId!==id && !onLegacyPlan) { workouts.push(w); continue; }
      if (w.date>=today && !recorded.has(w.date) && !isProtected(w)) {
        removed++;
        if (w.minutes>0) ridesRemoved++;
        continue;
      }
      if (w.type==="race") eventsKept++; else kept++;
      if (w.date>=today && (w.planId || w.eventId || w.eventPriority)) {
        // A protected calendar appointment keeps its ID, date and prescription.
        const {planId,eventId,eventPriority,...independent}=w;
        workouts.push(independent);
      } else workouts.push(w);
    }
    return {workouts,settings:{plans:remaining,plan:primaryPlan(remaining,today)},removed,ridesRemoved,kept,eventsKept};
  }

  return {open,annualDays,annualPeriods,renderAnnual,removalPreview,build,explainSlot,explainAllocation,hasAllocation,defaults,weekRows,currentPlan,listPlans,primaryPlan,recommendSchedule,validate,goals,disciplines};
});
