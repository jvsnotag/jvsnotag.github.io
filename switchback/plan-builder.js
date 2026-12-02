/* Build a goal plan against the current calendar before the editor applies it. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./planner.js"), require("./adaptive.js"));
  else root.RidePlanBuilder = factory(root.RidePlanner, root.RideAdaptive);
})(typeof window === "undefined" ? globalThis : window, function (planner, adaptive) {
  "use strict";

  const {addDays, stress} = planner;
  const goals = {gravel:"Gravel race", endurance:"Endurance event", threshold:"Improve sustained power"};
  const approaches = ["Conservative", "Moderate", "Balanced", "Demanding", "Aggressive"];
  const dayNames = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
  const rideNotes = "Steady, conversational riding on a flat route or with an easy Zwift group.";
  const longNotes = "Sustain conversational endurance on rolling terrain. Use the ride to practice your race fueling routine.";
  const dateDay = date => new Date(date + "T00:00:00Z").getUTCDay();
  const monday = date => addDays(date,-((dateDay(date) + 6) % 7));
  const distance = (a,b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  const validDate = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
  const isProtected = w => w.done || w.fixed || w.type === "race" || w.pinned ||
    w.estimated === false || !/^(?:plan|builder)-/.test(w.id);
  const sumMinutes = rows => rows.reduce((sum,row) => sum + (Number(row.minutes) || 0), 0);

  function validate(config, today) {
    if (!validDate(today) || !validDate(config.startDate) || !validDate(config.eventDate) ||
        config.startDate < today || config.eventDate < config.startDate || distance(config.startDate,config.eventDate) > 730) {
      throw Error("Choose a start date from today onward and an event within two years of the start.");
    }
    if (!Object.hasOwn(goals,config.goal) || !approaches.includes(config.approach)) throw Error("Choose a goal and training approach.");
    if (typeof config.eventName !== "string" || !config.eventName.trim() || config.eventName.length > 80) throw Error("Enter an event name up to 80 characters.");
    if (!Number.isFinite(config.weeklyHours) || config.weeklyHours < 1 || config.weeklyHours > 25) throw Error("Choose between 1 and 25 training hours per week.");
    if (!Array.isArray(config.weekdays) || !config.weekdays.length || config.weekdays.some(d=>!Number.isInteger(d) || d<0 || d>6)) throw Error("Choose at least one available riding day.");
    if (!Number.isInteger(config.eventMinutes) || config.eventMinutes < 1 || config.eventMinutes > 2880) throw Error("Enter an estimated event duration between 1 and 2,880 minutes.");
  }

  function recentWeeklyMinutes(activities,today) {
    const start = addDays(today,-28);
    const rows = activities.filter(a=>a.date >= start && a.date < today && a.sport === "cycling" && a.minutes > 0);
    return new Set(rows.map(a=>a.date)).size >= 4 ? sumMinutes(rows)/4 : null;
  }

  function defaults(state,today) {
    const saved = state.settings?.plan || {};
    const active = saved.eventDate >= today;
    const nextRace = state.workouts.filter(w=>w.type === "race" && w.date >= today)
      .sort((a,b)=>a.date.localeCompare(b.date))[0];
    const upcomingRecovery = state.workouts.some(w=>w.date >= today && w.date < addDays(monday(today),7) && w.phase === "Recovery");
    const startDate = active && saved.startDate >= today ? saved.startDate :
      upcomingRecovery && (!nextRace || nextRace.date >= addDays(monday(today),7)) ? addDays(monday(today),7) : today;
    const eventDate = active ? saved.eventDate : nextRace?.date || addDays(startDate,84);
    const race = state.workouts.find(w=>w.date === eventDate && w.type === "race");
    const hours = Math.round((recentWeeklyMinutes(state.activities,today) ?? 360) / 30)/2;
    return {goal:saved.goal || "gravel", eventName:race?.title || (active && saved.eventName) || "",
      startDate, eventDate, eventMinutes:Math.round(race?.minutes || 180),
      weekdays:saved.weekdays || [0,2,4,6], weeklyHours:saved.weeklyHours || Math.min(25,Math.max(1,hours)),
      approach:approaches.find(x=>x.toLowerCase() === String(state.settings?.adaptive?.approach).toLowerCase()) || "Balanced"};
  }

  function phaseFor(week,config,index,currentRecovery) {
    const weeksLeft = distance(week,monday(config.eventDate))/7;
    if (currentRecovery) return "Recovery";
    if (weeksLeft <= 1) return "Taper";
    if ((index + 1) % 4 === 0) return "Recovery";
    return index < (index + weeksLeft) * .4 ? "Base" : weeksLeft <= 4 ? "Race preparation" : "Build";
  }

  function session(kind,minutes,phase,goal) {
    if (kind === "rest" || minutes < 10) return {title:"Rest day",type:"rest",minutes:0,ifactor:0,notes:"A day off the bike."};
    if (kind === "quality" && minutes >= 30) {
      const isTempo = phase === "Base" || goal === "endurance";
      const power = isTempo ? "80–87" : goal === "gravel" ? "88–94" : "94–100";
      const reps = minutes >= 65 && phase !== "Base" ? 3 : 2;
      const gap = 4;
      const effort = Math.min(phase === "Race preparation" ? 14 : 12,Math.floor((minutes - 14 - gap*(reps-1))/reps));
      const title = isTempo ? "Tempo intervals" : goal === "gravel" ? "Gravel sweet spot" : "Threshold intervals";
      return {title,type:isTempo ? "tempo" : "threshold",minutes,ifactor:isTempo ? .75 : .81,
        notes:"Ride "+reps+" x "+effort+" min at "+power+"% FTP, with "+gap+" min easy between efforts."};
    }
    return {title:kind === "long" ? "Long endurance ride" : phase === "Recovery" ? "Easy endurance" : "Aerobic endurance",
      type:"endurance",minutes,ifactor:phase === "Recovery" ? .60 : .66,notes:kind === "long" ? longNotes : rideNotes};
  }

  // Prefer a weekend long ride, then put the interval day furthest from it
  // on the seven-day cycle. Adjacent-only availability yields aerobic rides.
  function roles(available) {
    const longDay = [6,0,5,4,3,2,1].find(day=>available.includes(day));
    const gap = day => Math.min(Math.abs(day-longDay),7-Math.abs(day-longDay));
    const qualityDay = [...available].sort((a,b)=>gap(b)-gap(a) || a-b).find(d=>gap(d)>=2);
    return {longDay,qualityDay};
  }

  function build(state,config,today) {
    validate(config,today);
    const {startDate,eventDate,goal,approach,weeklyHours} = config;
    const weekdays = [...new Set(config.weekdays)].sort((a,b)=>a-b);
    const {longDay,qualityDay} = roles(weekdays);
    const matches = adaptive.matchPlannedRides(state.workouts,state.activities);
    const matchedIds = new Set(Array.from(matches.values(), a=>a.id));
    const datedActivities = state.activities.map(a=>matchedIds.has(a.id) ? {...a,date:adaptive.recordedRideStart(a)?.date || a.date} : a);
    const actualDates = new Set(datedActivities.map(a=>a.date));
    const unlinkedDates = new Set(datedActivities.filter(a=>!matchedIds.has(a.id)).map(a=>a.date));
    const retained = state.workouts.filter(w=>w.date<startDate || w.date>eventDate || isProtected(w) || actualDates.has(w.date));
    const protectedDates = new Set(retained.map(w=>w.date));
    const existingEvent = retained.find(w=>w.date === eventDate && w.type === "race");
    if (!existingEvent && (actualDates.has(eventDate) || protectedDates.has(eventDate))) throw Error("The event date already has a protected workout or recorded ride. Choose another event date.");
    if (existingEvent && existingEvent.title !== config.eventName.trim()) throw Error("The fixed event on that date is "+existingEvent.title+". Use that name or choose another event date.");
    const reserved = new Map();
    const reservedPlans = retained.filter(w=>w!==existingEvent && (w.date>=today || w.done) &&
      (w.plannedRide ? !matches.has(w.id) : !unlinkedDates.has(w.date)));
    for (const row of [...datedActivities,...reservedPlans]) {
      const key = monday(row.date);
      reserved.set(key,(reserved.get(key) || 0) + (row.minutes || 0));
    }
    const ids = new Set(retained.map(w=>w.id));
    const generated = [];
    function append(date,phase,workout) {
      const base = "builder-"+date;
      let id = base;
      for (let suffix=2; ids.has(id); suffix++) id = base+"-"+suffix;
      ids.add(id);
      generated.push({id,date,phase,estimated:true,...workout});
    }
    const approachIndex = approaches.indexOf(approach);
    const baseline = recentWeeklyMinutes(state.activities,today);
    const hoursCap = weeklyHours*60;
    const first = monday(startDate);
    const currentRecovery = state.workouts.some(w=>monday(w.date)===monday(today) && w.phase==="Recovery");
    const weeklyWeight = weekdays.reduce((sum,d)=>sum+(d===longDay ? 1.8 : 1),0);
    for (let week=first,index=0; week<=eventDate; week=addDays(week,7),index++) {
      const phase = phaseFor(week,config,index,week===monday(today) && currentRecovery);
      const weekScale = phase==="Recovery" ? .58 : phase==="Taper" ? (week===monday(eventDate) ? .35 : .66) : [.84,.92,1][index%4];
      // A fourth week can be taper or recovery, and both have their own scales.
      const recentCap = baseline == null ? hoursCap : Math.min(hoursCap,Math.max(60,baseline) * (1.08 + .02*approachIndex) ** (1+index));
      const target = Math.min(hoursCap,Math.floor(recentCap * weekScale * (.90 + .05*approachIndex)));
      const dates = Array.from({length:7},(_,index)=>addDays(week,index)).filter(d=>d>=startDate && d<eventDate && !protectedDates.has(d) && !actualDates.has(d));
      const weight = d => !weekdays.includes(dateDay(d)) ? 0 : dateDay(d)===longDay ? 1.8 : 1;
      const expected = dates.reduce((sum,d)=>sum + target*weight(d)/weeklyWeight,0);
      const allowance = Math.max(0,target-(reserved.get(week)||0));
      const adjustment = expected ? Math.min(1,allowance/expected) : 0;
      for (const date of dates) {
        const day = dateDay(date);
        let kind = !weekdays.includes(day) ? "rest" : day === longDay ? "long" :
          day === qualityDay && !["Recovery","Taper"].includes(phase) ? "quality" : "aerobic";
        if (kind==="long" && distance(date,eventDate)<=2) kind="aerobic";
        const cap = kind==="long" ? 360 : kind==="quality" ? 100 : 150;
        const minutes = Math.min(cap,5*Math.floor(target*weight(date)/weeklyWeight*adjustment/5));
        append(date,phase,session(kind,minutes,phase,goal));
      }
    }
    if (!existingEvent) append(eventDate,"Race day",{title:config.eventName.trim(),type:"race",fixed:true,
      minutes:config.eventMinutes,ifactor:.72,notes:"Goal event. Duration and training stress are planning estimates."});
    const workouts = [...retained,...generated].sort((a,b)=>a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    const plan = {startDate,eventDate,goal,eventName:config.eventName.trim(),weekdays,weeklyHours};
    return {workouts, plan, replaced:state.workouts.length-retained.length,
      protectedCount:retained.filter(w=>w.date>=startDate && w.date<=eventDate).length};
  }

  function weekRows(workouts,start,end) {
    const weeks = new Map();
    for (const w of workouts) {
      if (w.date < start || w.date > end) continue;
      const date = monday(w.date);
      if (!weeks.has(date)) weeks.set(date,{date,phase:"",minutes:0,load:0});
      const row = weeks.get(date);
      if (w.phase) row.phase = w.phase;
      row.minutes += w.minutes;
      row.load += stress(w);
    }
    return [...weeks.values()].sort((a,b)=>a.date.localeCompare(b.date));
  }

  function open(state,api) {
    if (!api.canEdit()) return;
    const esc = api.escape;
    const display = date => new Date(date+"T12:00:00Z").toLocaleDateString("en-US",{month:"short",day:"numeric",year:"numeric",timeZone:"UTC"});
    const options = (values,value) => Object.entries(values).map(([k,v])=>'<option value="'+esc(k)+'"'+(k===value?' selected':'')+'>'+esc(v)+'</option>').join("");
    function form(config) {
      const days = [1,2,3,4,5,6,0].map(d=>'<label><input type="checkbox" name="weekdays" value="'+d+'"'+(config.weekdays.includes(d)?' checked':'')+'><span>'+dayNames[d].slice(0,3)+'</span></label>').join("");
      api.modal(api.modalHead("Training calendar","Build a plan")+'<form id="plan-builder-form" class="dialog-body">'+
        '<label class="field">Training goal<select name="goal">'+options(goals,config.goal)+'</select></label>'+
        '<label class="field">Goal event<input name="eventName" maxlength="80" required value="'+esc(config.eventName)+'"></label>'+
        '<div class="field-grid"><label class="field">Start date<input name="startDate" type="date" min="'+api.today+'" required value="'+esc(config.startDate)+'"></label>'+
        '<label class="field">Event date<input name="eventDate" type="date" min="'+api.today+'" required value="'+esc(config.eventDate)+'"></label></div>'+
        '<div class="field-grid"><label class="field">Weekly training hours<input name="weeklyHours" type="number" required min="1" max="25" step="0.25" value="'+esc(config.weeklyHours)+'"></label>'+
        '<label class="field">Event duration (min)<input name="eventMinutes" type="number" min="1" max="2880" step="1" required value="'+esc(config.eventMinutes)+'"></label></div>'+
        '<fieldset class="builder-days"><legend>Available riding days</legend>'+days+'</fieldset>'+
        '<label class="field">Training approach<select name="approach">'+options(Object.fromEntries(approaches.map(a=>[a,a])),config.approach)+'</select></label>'+
        '<p class="builder-error" role="alert" hidden></p><div class="dialog-actions"><button class="button" data-close type="button">Cancel</button><button class="button primary" type="submit">Preview plan</button></div></form>');
      const el = document.getElementById("plan-builder-form");
      function existingRace() {
        const race = state.workouts.find(w=>w.type==="race" && w.date===el.elements.eventDate.value);
        el.elements.eventName.readOnly = !!race;
        el.elements.eventMinutes.readOnly = !!race;
        if (race) { el.elements.eventName.value = race.title; el.elements.eventMinutes.value = Math.round(race.minutes); }
      }
      el.elements.eventDate.addEventListener("change",existingRace);
      existingRace();
      el.addEventListener("submit",e=>{
        e.preventDefault();
        if (!api.canEdit()) return;
        const input = new FormData(el);
        const config = Object.fromEntries(input);
        config.weekdays = input.getAll("weekdays").map(Number);
        config.weeklyHours = Number(config.weeklyHours);
        config.eventMinutes = Number(config.eventMinutes);
        try { preview(config); }
        catch(error) { const message=el.querySelector(".builder-error"); message.textContent=error.message; message.hidden=false; }
      });
    }
    function preview(config) {
      const expectedWorkouts = state.workouts, expectedActivities = state.activities, expectedWellness = state.wellness;
      const originalSettings = JSON.stringify(state.settings);
      const result = build(state,config,api.today);
      const pinnedIds = result.workouts.filter(w=>w.date<config.startDate || w.date>config.eventDate || isProtected(w)).map(w=>w.id);
      const projection = api.replan(result.workouts,{approach:config.approach,weeklyHours:config.weeklyHours,pinnedIds});
      // Creating a plan edits only the chosen window; the background planner
      // can subsequently project the rest of the calendar as new rides arrive.
      const projected = new Map(projection.workouts.map(w=>[w.id,w]));
      const workouts = result.workouts.map(w=>w.date>=config.startDate && w.date<=config.eventDate && !isProtected(w) ? projected.get(w.id) || w : w);
      const weeks = weekRows(workouts,config.startDate,config.eventDate);
      const sessionsByWeek = new Map(weeks.map(row=>[row.date,[]]));
      for (const w of workouts) if (w.date>=config.startDate && w.date<=config.eventDate) sessionsByWeek.get(monday(w.date)).push(w);
      const summary = weeks.map(row=>{
        const id = "builder-week-"+row.date;
        const sessions = sessionsByWeek.get(row.date).map(w=>'<li><span>'+dayNames[dateDay(w.date)].slice(0,3)+'</span><b>'+esc(w.title)+'</b><span>'+(w.minutes ? esc(api.duration(w.minutes)) : "Rest")+'</span></li>').join("");
        return '<tr><th scope="row"><button class="builder-week" type="button" aria-expanded="false" aria-controls="'+id+'" aria-label="Workouts for the week of '+display(row.date)+'">'+display(row.date)+'</button></th><td>'+esc(row.phase||"Scheduled")+'</td><td>'+esc(api.duration(row.minutes))+'</td><td>'+Math.round(row.load)+'</td></tr>'+
          '<tr id="'+id+'" hidden><td colspan="4"><ul class="builder-sessions">'+sessions+'</ul></td></tr>';
      }).join("");
      api.modal(api.modalHead("Plan preview",config.eventName)+'<section id="builder-preview" class="dialog-body">'+
        '<p>'+esc(goals[config.goal])+' · '+esc(config.approach)+' · '+esc(config.weeklyHours)+' h/week available</p>'+
        '<p>Apply this plan from <b>'+display(config.startDate)+'</b> through <b>'+display(config.eventDate)+'</b> to replace '+result.replaced+' scheduled entries. '+result.protectedCount+' protected '+(result.protectedCount===1?'entry stays':'entries stay')+' in place.</p>'+
        '<div class="builder-scroll" tabindex="0" aria-label="Weekly plan preview"><table><thead><tr><th scope="col">Week of</th><th scope="col">Phase</th><th scope="col">Time</th><th scope="col">Est. TSS</th></tr></thead><tbody>'+summary+'</tbody></table></div>'+
        '<div class="dialog-actions"><button class="button" data-builder-back type="button">Edit plan</button><button class="button primary" data-builder-apply type="button">Apply to calendar</button></div></section>');
      const el = document.getElementById("builder-preview");
      el.querySelector(".builder-scroll").addEventListener("click",e=>{
        const button = e.target.closest("button[aria-controls]");
        if (!button) return;
        const details = document.getElementById(button.getAttribute("aria-controls"));
        details.hidden = !details.hidden;
        button.setAttribute("aria-expanded",String(!details.hidden));
      });
      el.querySelector("[data-builder-back]").addEventListener("click",()=>{if(api.canEdit()) form(config);});
      el.querySelector("[data-builder-apply]").addEventListener("click",()=>{
        if (!api.canEdit()) return;
        if (state.workouts !== expectedWorkouts || state.activities !== expectedActivities || state.wellness !== expectedWellness || JSON.stringify(state.settings)!==originalSettings) {
          form(config);
          api.notify("The calendar changed. Preview your plan again.");
          return;
        }
        const settings = {plan:result.plan,adaptive:{...state.settings?.adaptive,approach:config.approach}};
        if (api.applyPlan({workouts,settings,expectedWorkouts,expectedActivities,expectedWellness})) {api.close();api.notify("Training plan applied.");}
      });
    }
    form(defaults(state,api.today));
  }

  return {open,build,defaults,weekRows};
});
