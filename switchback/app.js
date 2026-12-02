/* Switchback's local calendar. Workout proposals and recorded activities stay separate. */
(() => {
  "use strict";

  const P = window.RidePlanner;
  const D = window.RideData;
  const trainingClock = new Intl.DateTimeFormat("en-US", {
    timeZone:"America/New_York", year:"numeric", month:"2-digit", day:"2-digit"
  });
  function trainingDate() {
    const parts = Object.fromEntries(trainingClock.formatToParts(new Date()).map(part => [part.type,part.value]));
    return [parts.year,parts.month,parts.day].join("-");
  }
  let today = trainingDate();
  const key = "switchback.training.v1";
  const $ = selector => document.querySelector(selector);
  const localOrigin = location.protocol === "file:" || ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const hosted = !(localOrigin && /(?:^\?|&)local=1(?:&|$)/.test(location.search || ""));
  const officialSite = location.origin === "https://jvsnotag.github.io" && /^\/switchback(?:\/|$)/.test(location.pathname);
  const storage = hosted ? {} : readSaved();
  const state = storage.value || {
    version: 1, workouts: hosted ? [] : P.generatePlan(), ...D.initial(), settings: { ftp: null },
    nutrition: { days: {} }, seeded: false
  };
  const sectionTabs = new Map([
    ["health-restingHR","health"], ["health-hrv","health"], ["health-sleepMinutes","health"],
    ["power-ftp","power"], ["power-vo2","power"], ["readiness-load","readiness"],
    ["readiness-status","readiness"], ["activity-list","activities"]
  ]);
  const addressSection = () => (location.hash || "").slice(1);
  let pendingSection=sectionTabs.has(addressSection()) ? addressSection() : "";
  let view = sectionTabs.get(pendingSection) || "home";
  let manualAction="", manualMessage="";
  let sessionGeneration=0;
  let period = "week";
  let selected = today;
  let undoMove = null;
  let notificationTimer;
  let dragId = "";
  let savedWorkouts = state.workouts, savedActivities = state.activities;
  let savedWellness = state.wellness;
  let devicesReady = false;
  let accounts, board;
  let boardLoaded = false, boardWritable = false, locked = false;
  const memberSession = () => accounts?.hasSession() === true;
  const signedIn = () => !locked && (!hosted || Boolean(accounts?.username()));
  const canEdit = () => signedIn() && (!hosted || (officialSite && boardLoaded && boardWritable));
  const typeNames = { endurance: "Endurance", threshold: "Threshold", vo2: "VO₂ max", tempo: "Tempo",
    recovery: "Recovery", rest: "Rest", race: "Race", strength: "Strength", activity: "Recorded" };

  function localKey(date) {
    return [date.getFullYear(), String(date.getMonth()+1).padStart(2,"0"), String(date.getDate()).padStart(2,"0")].join("-");
  }
  function asDate(key) { return new Date(key + "T12:00:00"); }
  function fmt(date, opts) { return asDate(date).toLocaleDateString("en-US", opts); }
  function short(date) { return fmt(date,{month:"short",day:"numeric"}); }
  function weekday(date) { return fmt(date,{weekday:"short",month:"short",day:"numeric"}); }
  function monday(date) { return P.addDays(date, -(asDate(date).getDay()+6)%7); }
  function number(n, digits=0) { return Number(n).toLocaleString("en-US", {maximumFractionDigits:digits}); }
  function known(v) { return typeof v === "number" && Number.isFinite(v); }
  function duration(minutes) {
    if (!known(minutes)) return "—";
    const total = Math.round(minutes), h = Math.floor(total/60), m = total%60;
    return h ? h+"h"+(m ? " "+m+"m" : "") : m+" min";
  }
  function escape(value) {
    return String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
  }
  function icon(name) { return '<svg class="icon" aria-hidden="true"><use href="#i-'+escape(name)+'"></use></svg>'; }
  function readSaved() {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return {};
      const obj = JSON.parse(raw);
      if (obj.version !== 1 || !Array.isArray(obj.workouts) || !Array.isArray(obj.activities) || !Array.isArray(obj.wellness) || !obj.settings || !obj.nutrition) throw Error();
      return {value:obj};
    } catch { return {error:"Saved data could not be opened. The starter plan is shown in memory. Export a backup before clearing browser storage."}; }
  }
  function persist(allowRecovery) {
    if (hosted) return false;
    try {
      if (storage.error && !allowRecovery) throw Error();
      localStorage.setItem(key,JSON.stringify(state));
      if (allowRecovery) delete storage.error;
      return true;
    } catch {
      notify(storage.error || "Browser storage is unavailable. Export a backup from Garmin Connect before closing this tab.",true);
      return false;
    }
  }
  function replan(workouts, options = {}) {
    return window.RideAdaptive.replan(workouts,{
      ...window.RideAdaptive.defaults, weeklyHours:state.settings.plan?.weeklyHours,
      ...state.settings.adaptive, ...options,
      today, activities:state.activities, wellness:state.wellness, ftp:state.settings.ftp
    });
  }
  function save(allowRecovery = false) {
    if (hosted) {
      if (!canEdit()) return false;
      savePublic();
      return true;
    }
    const beforeReplan = state.workouts;
    if (!allowRecovery && (savedActivities !== state.activities || savedWellness !== state.wellness)) {
      state.workouts = replan(state.workouts).workouts;
    }
    if (!persist(allowRecovery === true)) {
      state.workouts = beforeReplan;
      return false;
    }
    savedWellness = state.wellness;
    const planChanged = savedWorkouts !== state.workouts, activityChanged = savedActivities !== state.activities;
    savedWorkouts = state.workouts;
    savedActivities = state.activities;
    if (devicesReady && (planChanged || activityChanged)) window.RideDevices.refreshFolder();
    return true;
  }
  function notify(message, persistent=false) {
    clearTimeout(notificationTimer);
    const node = $("#toast");
    node.textContent = message;
    node.hidden = false;
    node.classList.add("show");
    if (!persistent) notificationTimer = setTimeout(() => { node.hidden=true; node.classList.remove("show"); },7500);
  }
  function modal(html) {
    const d = $("#dialog");
    $("#dialog-content").innerHTML = html;
    if (!d.open) d.showModal();
    d.scrollTop=0;
  }
  function close() { if ($("#dialog").open) $("#dialog").close(); }
  // If another tab moves a session or syncs a ride, refresh this tab's working copy.
  // Replacing the workout array also invalidates an outstanding move preview.
  function receiveSaved(event) {
    if(hosted || event.key!==key || !event.newValue) return;
    const updated=readSaved();
    if(!updated.value) return;
    const planChanged=JSON.stringify(state.workouts)!==JSON.stringify(updated.value.workouts);
    const activityChanged=JSON.stringify(state.activities)!==JSON.stringify(updated.value.activities);
    for(const optional of ["lastSync","lastSyncAttempt","syncRetrySince"]) {
      if(!(optional in updated.value)) delete state[optional];
    }
    Object.assign(state,updated.value);
    savedWorkouts=state.workouts;
    savedActivities=state.activities;
    savedWellness=state.wellness;
    undoMove=null;
    render();
    if(devicesReady && (planChanged || activityChanged)) window.RideDevices.refreshFolder();
  }
  function modalHead(kicker,title) {
    return '<div class="dialog-head"><div><div class="eyebrow">'+escape(kicker)+'</div><h2 id="dialog-title">'+escape(title)+'</h2></div><button class="icon-button" type="button" data-close aria-label="Close dialog">'+icon("x")+'</button></div>';
  }
  function notice(text) { return '<p class="notice" role="status">'+escape(text)+'</p>'; }
  function sum(rows,get) { return rows.reduce((total,row) => total+(Number(get(row))||0),0); }
  function ofWeek(matches, recordedStarts) {
    const a = monday(selected), b=P.addDays(a,6);
    const activities = new Map(recordsForView().map(activity => [String(activity.id),activity]));
    const counted = new Set(Array.from(matches.values(), activity => String(activity.id)));
    function actualWorkout(workout, activity) {
      return {...workout, date:recordedStarts.get(activity.id)?.date ||
        window.RideAdaptive.recordedRideStart(activity)?.date || activity.date,
        minutes:activity.minutes, tss:window.RideAdaptive.activityLoad(activity,state.settings.ftp)};
    }
    return state.workouts.flatMap(w => {
      if (!replaced(w)) return matches.has(w.id) ? [actualWorkout(w, matches.get(w.id))] : [w];
      return w.followUp.activityIds.flatMap(id => {
        const actual=activities.get(id);
        if (!actual || counted.has(id)) return [];
        counted.add(id);
        return [actualWorkout(w,actual)];
      });
    }).filter(w=>w.date>=a && w.date<=b);
  }
  function byDate(list, dateOf = row => row.date) {
    const map = new Map();
    for (const item of list) {
      const date=dateOf(item);
      if (!map.has(date)) map.set(date,[]);
      map.get(date).push(item);
    }
    return map;
  }
  let historicalActivities = [];
  let riderReports = {};
  let reportsRevision = null;
  let visibleActivities = state.activities;

  function activitySport(sport = "") {
    const name = sport.toLowerCase().replaceAll("_", " ");
    if (/cycl|bik|ride/.test(name)) return "cycling";
    if (/run/.test(name)) return "running";
    if (/swim/.test(name)) return "swimming";
    if (/hiit|strength|cardio|^other$/.test(name)) return "training";
    if (/ski/.test(name)) return "alpine skiing";
    if (/kayak/.test(name)) return "kayaking";
    if (/stair/.test(name)) return "stair stepper";
    return name;
  }

  function mergeHistoricalActivities(current, history) {
    const knownIds = new Set(current.flatMap(row => [row.id, ...(row.aliases || [])]));
    const sameDay = new Map();
    for (const row of current) {
      const key = row.date + ":" + activitySport(row.sport);
      if (!sameDay.has(key)) sameDay.set(key, []);
      sameDay.get(key).push(row);
    }
    const missing = history.filter(row => {
      if (knownIds.has(row.id)) return false;
      const candidates = sameDay.get(row.date + ":" + activitySport(row.sport)) || [];
      return !candidates.some(existing => {
        const minutes = Math.min(existing.minutes, row.minutes);
        const durationDelta = Math.abs(existing.minutes - row.minutes);
        if (existing.km == null || row.km == null) return durationDelta <= Math.max(1 / 3, minutes * .04);
        const km = Math.min(existing.km, row.km);
        const distanceDelta = Math.abs(existing.km - row.km);
        return (km > 0 && distanceDelta <= Math.max(.015, km * .004)) ||
          (durationDelta <= Math.max(.985, minutes * .085) && distanceDelta <= Math.max(.35, km * .075));
      });
    });
    return [...current, ...missing].sort((a, b) => a.date.localeCompare(b.date));
  }

  function recordsForView() {
    return officialSite ? visibleActivities : state.activities;
  }


  function miniChart(nums) {
    const max = Math.max(1,...nums);
    if (!nums.some(v=>v>0)) return "";
    return '<span class="metric-chart metric-visual" aria-hidden="true">'+nums.map(n=>'<i style="height:'+Math.max(5,Math.round(n/max*100))+'%"></i>').join("")+'</span>';
  }
  function metric(iconName,label,value,foot,chart="",action="") {
    const top = '<div class="metric-top"><span class="metric-icon">'+icon(iconName)+'</span><span class="metric-label">'+label+'</span></div>';
    return '<article class="metric">'+top+'<div class="metric-value">'+value+'</div><div class="metric-foot">'+foot+'</div>'+chart+(action?'<button class="metric-edit" type="button" data-action="'+action+'" aria-label="Edit working FTP" title="Edit working FTP">'+icon("settings")+'</button>':'')+'</article>';
  }
  function showStats(week) {
    const days=Array.from({length:7},(_,i)=>P.addDays(monday(selected),i));
    const minutes=sum(week,w=>w.minutes), load=sum(week,P.stress);
    const weights=state.wellness.filter(w=>known(w.weightKg)&&w.date<=today).sort((a,b)=>b.date.localeCompare(a.date));
    const weight=weights[0];
    const hours=Math.floor(minutes/60), mins=Math.round(minutes%60);
    const volume=hours+'<small> h</small> '+mins+'<small> min</small>';
    $("#stats").innerHTML =
      metric("clock","Scheduled volume",volume,short(days[0])+' – '+short(days[6]),miniChart(days.map(d=>sum(week.filter(w=>w.date===d),w=>w.minutes))))+
      metric("zap","Training load",number(load)+'<small> TSS</small>',"Scheduled and matched rides",miniChart(days.map(d=>sum(week.filter(w=>w.date===d),P.stress))))+
      metric("activity","Working FTP",state.settings.ftp>0?number(state.settings.ftp)+'<small> W</small>':'-',state.settings.ftp>0?"Used for power targets":canEdit()?"Set your power target":"No FTP recorded","",canEdit()?"ftp":"")+
      metric("scale","Latest weight",weight?number(weight.weightKg*2.20462262,1)+'<small> lb</small>':'-',weight?'Measured '+short(weight.date):'No weigh-in recorded');
  }
  // Schematic pacing cues identify the session type. Numeric targets are shown in details.
  const shapes={endurance:[2,3,4,4,4,4,4,4,4,4,3,2],threshold:[2,3,7,7,3,7,7,3,7,7,3,2],tempo:[2,3,5,5,5,3,5,5,5,5,3,2],vo2:[2,3,8,3,8,3,8,3,8,3,8,2],recovery:[2,2,3,3,3,3,3,3,3,2,2,2],strength:[3,5,3,6,3,6,3,6],race:[2,4,6,5,7,6,8,6,8,7]};
  function profile(type) {
    const arr=shapes[type]; if(!arr) return "";
    return '<span class="profile" aria-hidden="true">'+arr.map(v=>'<i style="height:'+Math.round(v/8*100)+'%"></i>').join('')+'</span>';
  }
  function canMove(w) { return canEdit() && !!w && !w.done && !w.fixed && w.type!=="race" && w.date>=today && !state.activities.some(a=>a.date===w.date); }
  const replaced = w => w.followUp?.choice === "replace";
  function prescription(w) {
    const figures = w.type === "rest" ? "Rest" : duration(w.minutes)+" · "+number(P.stress(w),1)+" TSS";
    return w.title+" ("+figures+")";
  }
  function adaptationDetails(w) {
    if (!w.adaptive?.base) return "";
    return '<section class="adaptation-note"><strong>Adapted from '+escape(prescription(w.adaptive.base))+
      '</strong><p>'+escape(w.adaptive.reason)+'</p></section>';
  }
  function timeLabel(time) {
    const [hour, minute] = time.split(":");
    return (Number(hour) % 12 || 12) + ":" + minute + (Number(hour) < 12 ? " AM" : " PM");
  }
  function plannedMatches() {
    return state.workouts.some(w => w.plannedRide) ?
      window.RideAdaptive.matchPlannedRides(state.workouts, state.activities) : new Map();
  }
  function weekMetrics(metrics) {
    const items = metrics.filter(([,value]) => value != null);
    if (!items.length) return "";
    return '<span class="week-metrics">'+items.map(([label,value]) =>
      '<span class="week-metric"><span>'+escape(label)+'</span><strong>'+escape(value)+'</strong></span>'
    ).join("")+'</span>';
  }
  function planCard(w, detailed) {
    const movable=canMove(w), t=typeNames[w.type]?w.type:"endurance";
    const label=(w.plannedRide ? timeLabel(w.plannedRide.startTime)+" · " : "") + (w.title || typeNames[t]), recorded=replaced(w)?"Replaced by recorded ride":w.done?"Completed":"Planned";
    const status=replaced(w)?"Replaced by recorded ride":w.pinned?"Pinned":w.adaptive?"Adapted":"";
    const marker=status?'<span class="adaptation-marker">'+escape(status)+'</span>':"";
    if (detailed) {
      const metrics = t==="rest" ? "" : weekMetrics([
        ["Duration",duration(w.minutes)], ["Est. stress",number(P.stress(w),1)+" TSS"],
        ["Intensity",w.ifactor>0 ? number(w.ifactor,2)+" IF" : null],
        ["Est. normalized power",w.ifactor>0 && state.settings.ftp>0 && t!=="strength" ?
          number(w.ifactor*state.settings.ftp)+" W" : null]
      ]);
      const note = [w.notes,w.adaptive?.reason].filter(Boolean).join(" ");
      return '<button class="workout'+(w.done?' is-done':'')+'" type="button" data-workout="'+escape(w.id)+
        '" data-type="'+t+'" draggable="'+movable+'"><span class="week-workout-heading"><span class="workout-title">'+
        escape(label)+'</span><span class="workout-meta">'+escape([recorded,typeNames[t],status].filter(Boolean).join(" · "))+
        '</span></span>'+metrics+(note?'<span class="week-workout-note">'+escape(note)+'</span>':'')+'</button>';
    }
    const meta=t==="rest"?"":duration(w.minutes)+' · '+number(P.stress(w))+' TSS';
    return '<button class="workout'+(w.done?' is-done':'')+'" type="button" data-workout="'+escape(w.id)+'" data-type="'+t+'" draggable="'+movable+'" aria-label="'+escape([recorded,label,weekday(w.date),meta].filter(Boolean).join(", "))+'"><span class="workout-title">'+(t==="rest"?icon("leaf"):"")+escape(label)+'</span>'+marker+(meta?'<span class="workout-meta">'+meta+'</span>':'')+profile(t)+'</button>';
  }
  function actualCard(a, planned, startTime, detailed) {
    if (detailed) {
      const time = startTime || window.RideAdaptive.recordedRideStart(a)?.time;
      const context = ["Recorded",time && timeLabel(time)+" ET",a.source].filter(Boolean).join(" · ");
      const metrics = weekMetrics([
        ["Duration",known(a.minutes)?duration(a.minutes):null],
        ["Distance",known(a.km)?number(a.km*0.621371,1)+" mi":null],
        ["Training stress",known(a.tss)?number(a.tss,1)+" TSS":null],
        ["Avg. power",known(a.avgPower)?number(a.avgPower)+" W":null],
        ["Normalized power",known(a.np)?number(a.np)+" W":null],
        ["Energy",known(a.kcal)?number(a.kcal)+" kcal":null]
      ]);
      return '<button class="workout is-done" data-type="activity" type="button" data-activity="'+escape(a.id)+
        '"><span class="week-workout-heading"><span class="workout-title">'+icon("check")+escape(planned?.title || a.title)+
        '</span><span class="workout-meta">'+escape(context)+'</span></span>'+metrics+'</button>';
    }
    const label = planned ? timeLabel(startTime) + " · " + planned.title : a.title;
    return '<button class="workout is-done" data-type="activity" type="button" data-activity="'+escape(a.id)+'" aria-label="'+escape("Recorded: "+label+", "+duration(a.minutes))+'"><span class="workout-title">'+icon("check")+escape(label)+'</span><span class="workout-meta">'+duration(a.minutes)+(known(a.tss)?' · '+number(a.tss)+' TSS':'')+'</span></button>';
  }
  function weekTssFooter(start, end, totals, detailed) {
    const range = escape(short(start) + " – " + short(end));
    const heading = detailed ? '<span class="tss-range">'+range+'</span>' :
      '<button type="button" class="tss-week-link" data-open-week="'+start+'" aria-label="View week of '+range+'">'+range+' '+icon("chevron-right")+'</button>';
    const progress = totals.goal > 0 ? '<progress aria-hidden="true" max="'+totals.goal+'" value="'+Math.min(totals.completed,totals.goal)+'"></progress>' : "";
    const estimate = totals.estimated ? '<small>Includes estimated TSS</small>' : "";
    return '<section class="week-tss" aria-label="Weekly training stress, '+range+'"><div class="week-tss-inner">'+heading+
      '<div class="tss-values"><span>TSS so far <strong>'+number(totals.completed)+'</strong></span>'+
      '<span>TSS goal <strong>'+(totals.hasPlan ? number(totals.goal) : "No plan")+'</strong></span></div>'+
      progress+estimate+'</div></section>';
  }
  function drawCalendar(matches, recordedStarts) {
    const date=asDate(selected), first=localKey(new Date(date.getFullYear(),date.getMonth(),1));
    const detailed=period==="week";
    const start=detailed?monday(selected):monday(first);
    const last=localKey(new Date(date.getFullYear(),date.getMonth()+1,0));
    const end=detailed?P.addDays(start,6):P.addDays(monday(last),6);
    $("#calendar-title").textContent=period==="month"?fmt(selected,{month:"long",year:"numeric"}):short(start)+' – '+short(end)+', '+asDate(end).getFullYear();
    const days=["Mon","Tue","Wed","Thu","Fri","Sat","Sun"], plans=byDate(state.workouts),
      acts=byDate(recordsForView(), a => recordedStarts.get(a.id)?.date || a.date);
    let html=detailed?"":days.map(d=>'<div class="weekday">'+d+'</div>').join("");
    let weekStart = start;
    let totals;
    for(let d=start;d<=end;d=P.addDays(d,1)){
      if (d === weekStart) totals = {completed:0, goal:0, hasPlan:false, estimated:false};
      const outside=period==="month" && d.slice(0,7)!==selected.slice(0,7);
      const wo=plans.get(d)||[], actual=acts.get(d)||[];
      // The prescription stays in the goal when its recording arrives. Only
      // recordings contribute to progress, including rides without a plan.
      totals.hasPlan ||= wo.length > 0;
      totals.goal += sum(wo, P.stress);
      if (d <= today) {
        totals.completed += sum(actual, a => window.RideAdaptive.activityLoad(a,state.settings.ftp));
        totals.estimated ||= actual.some(a => !known(a.tss) || a.tss < 0 || /estimat|reconstruct/i.test(a.tssSource || ""));
      }
      const cards = actual.map(a => {
        const recorded = recordedStarts.get(a.id);
        const time = recorded?.time || (detailed ? window.RideAdaptive.recordedRideStart(a)?.time : "");
        return {time:time || "", html:actualCard(a, recorded?.plan, time, detailed)};
      }).concat(wo.filter(w => !matches.has(w.id) && !replaced(w)).map(w => ({time:w.plannedRide?.startTime || "", html:planCard(w,detailed)})));
      cards.sort((a,b) => a.time.localeCompare(b.time));
      const header = detailed ? weekday(d) : asDate(d).getDate();
      const sessions = cards.map(card => card.html).join("");
      html+='<div class="day'+(outside?' is-outside':'')+(d===today?' is-today':'')+(d===selected?' is-selected':'')+
        '" data-date="'+d+'"><div class="day-head"><button type="button" class="day-number" data-select="'+d+
        '" aria-label="View '+weekday(d)+'"'+(d===today?' aria-current="date"':'')+'>'+escape(header)+'</button>'+
        (d===today?'<span class="day-tag">Today</span>':'')+'</div>'+
        (detailed ? '<div class="week-sessions">'+(sessions || '<span class="week-empty">No sessions</span>')+'</div>' : sessions)+'</div>';
      if (d === P.addDays(weekStart,6)) {
        html += weekTssFooter(weekStart,d,totals,detailed);
        weekStart = P.addDays(d,1);
      }
    }
    $("#calendar-grid").innerHTML=html;
    $("#calendar-grid").classList.toggle("week-view",period==="week");
    document.querySelectorAll("[data-period]").forEach(b=>{const on=b.dataset.period===period;b.classList.toggle("active",on);b.setAttribute("aria-pressed",on);});
  }
  function goalEvent(upcomingOnly=false) {
    const races=state.workouts.filter(w=>w.type==="race" && (!upcomingOnly || w.date>=today)).sort((a,b)=>a.date.localeCompare(b.date));
    return races.find(w=>w.date===state.settings.plan?.eventDate) || races.find(w=>w.date>=today) || races.at(-1);
  }
  function rail(week, matches, recordedStarts) {
    const start=monday(selected), cols=Array.from({length:7},(_,i)=>{
      const d=P.addDays(start,i), rows=week.filter(w=>w.date===d);
      return {d,rows,load:sum(rows,P.stress)};
    });
    const max=Math.max(1,...cols.map(c=>c.load));
    const h=cols.map(c=>'<div class="chart-day" title="'+escape(weekday(c.d)+": "+number(c.load)+" planned TSS")+'"><div class="chart-track"><i class="chart-stick" data-type="'+(c.rows[0]?.type||"rest")+'" style="height:'+Math.max(2,Math.round(c.load/max*49))+'px"></i></div><small>'+fmt(c.d,{weekday:"narrow"})+'</small></div>').join("");
    $("#week-summary").innerHTML='<div class="rail-heading"><h2>Week overview</h2>'+icon("chart")+'</div><div class="week-dates">'+weekday(start)+' – '+short(P.addDays(start,6))+'</div><div class="week-chart" aria-label="Daily planned training stress">'+h+'</div><div class="week-totals"><div><b>'+week.filter(w=>w.minutes>0).length+'</b><span>Sessions</span></div><div><b>'+duration(sum(week,w=>w.minutes))+'</b><span>Volume</span></div><div><b>'+number(sum(week,P.stress))+'</b><span>Est. TSS</span></div></div>';
    const plans=state.workouts.filter(w => w.date===selected && !matches.has(w.id) && !replaced(w));
    const timed=plans.filter(w=>w.plannedRide).sort((a,b)=>a.plannedRide.startTime.localeCompare(b.plannedRide.startTime))[0];
    const w=timed || plans[0];
    const a=!timed && recordsForView().find(row=>(recordedStarts.get(row.id)?.date || row.date)===selected);
    const focus=$("#today-panel");
    const chosen=a||w;
    focus.innerHTML='<div class="rail-heading"><h2>'+(selected===today?"Today’s focus":"Selected day")+'</h2>'+icon("calendar")+'</div><div class="week-dates">'+weekday(selected)+'</div>'+(chosen?
      '<span class="focus-type" data-type="'+(a?'activity':escape(w.type))+'">'+(a?'Recorded':escape(typeNames[w.type]||w.type))+'</span><h3 class="focus-title">'+escape(chosen.title)+'</h3><div class="focus-meta">'+(timed ? escape(timeLabel(timed.plannedRide.startTime))+' ET · ' : '')+(chosen.minutes?duration(chosen.minutes):'Full rest day')+'</div><p class="focus-note">'+escape(a?'View the recorded session in your activity log.':w.notes||'Open this session to see its plan.')+'</p><button class="button focus-action" '+(a?'data-activity':'data-workout')+'="'+escape(chosen.id)+'">View '+(a?'activity':'session')+'</button>':'<p class="focus-note">No session on the calendar.</p>');
    const race=goalEvent();
    $("#race-name").textContent=race?.title || "Goal event";
    $("#race-place").textContent=race?.venue || "";
    $("#race-date").textContent=race?fmt(race.date,{month:"short",day:"numeric",year:"numeric"}):"Unscheduled";
    $("#race-target").textContent=race?.goalTime || "";
    $("#race-target").parentElement.hidden=!race?.goalTime;
    $("#goal-days").textContent=race?Math.max(0,Math.round((asDate(race.date)-asDate(today))/86400000)):"–";
  }
  function render() {
    $("#landing").hidden = signedIn();
    $("#app-shell").hidden = !signedIn();
    if (!signedIn()) return;
    $("#editor-access").hidden = !hosted || !officialSite;
    $("#editor-access").textContent = memberSession() ? "Account · " + (accounts.username() || "Rider") : "Sign in";
    $("#connect").hidden = memberSession();
    $("#connect").disabled = hosted && !boardLoaded;
    $("#devices").hidden = hosted;
    const syncVisible=memberSession() && (view==="home" || view==="calendar");
    const demo=accounts?.username()==="test";
    for (const [id,action] of [["#refresh-garmin","garmin"],["#push-zwift","zwift"]]) {
      const button=$(id);
      button.hidden=!syncVisible;
      button.disabled=!boardLoaded || demo || Boolean(manualAction);
      button.setAttribute("aria-busy",String(manualAction===action));
    }
    $("#manual-status").textContent=demo?"The test account uses sample rides. Provider sync is available on connected rider accounts.":manualMessage;
    $("#manual-status").hidden=!syncVisible || (!demo && !manualMessage);
    $("#planned-ride-open").hidden = !canEdit() || view!=="calendar";
    $("#plan-builder-open").hidden = !canEdit() || view!=="calendar";
    $("#workout-tools-open").hidden = view!=="calendar" || (hosted && !boardLoaded);
    $("#calendar-instructions").textContent = canEdit() ? "Drag a session to preview the move and its effect on future workouts." : "Select a session to see the workout details.";
    document.querySelectorAll(".main-nav [data-nav]").forEach(b=>{const on=b.dataset.nav===view;b.classList.toggle("active",on);if(on)b.setAttribute("aria-current","page");else b.removeAttribute("aria-current");});
    $("#page-title").textContent={calendar:"Training calendar",activities:"Activity log",power:"Power Rankings",home:"Home",readiness:"Training Readiness",health:"Health & nutrition",help:"Help"}[view];
    const event=goalEvent();
    $("#page-subtitle").textContent={calendar:event?event.title+" · "+event.date.slice(0,4)+" race plan":"Your scheduled workouts.",activities:"Recorded sessions from your training history.",power:"Your power-duration curve, rider type and personal records.",home:fmt(today,{weekday:"long",month:"long",day:"numeric",year:"numeric"}),readiness:"Today’s recovery signals and the week ahead.",health:"Weight, recovery, and daily fueling.",help:"Set up Switchback and try common training workflows."}[view];
    const waiting = hosted && !boardLoaded;
    $("#stats").hidden=waiting || view!=="calendar"; $("#calendar-view").hidden=waiting || view!=="calendar"; $("#secondary-view").hidden=waiting || view==="calendar" || view==="help";
    $("#help-view").hidden=view!=="help";
    if (waiting || view==="help") return;
    if(view==="calendar"){
      const matches=plannedMatches(), recordedStarts=new Map();
      for (const plan of state.workouts) {
        const activity=matches.get(plan.id);
        if (activity) recordedStarts.set(activity.id,{plan,...window.RideAdaptive.recordedRideStart(activity)});
      }
      const week=ofWeek(matches,recordedStarts);
      showStats(week);
      drawCalendar(matches,recordedStarts);
      rail(week,matches,recordedStarts);
      window.RideSmartTraining?.render(today,selected,matches);
    }
    else if (view === "activities") window.RideLogs.render(view,$("#secondary-view"),{...state, activities:recordsForView()},api);
    else if (view === "health") window.RideLogs.render(view,$("#secondary-view"),state,api);
    else window.RideReports.render(view,$("#secondary-view"),state,recordsForView(),riderReports,api);
    if (pendingSection) {
      const target=document.getElementById(pendingSection);
      if (target) {target.focus();pendingSection="";}
    }
  }
  function activityDetails(id) {
    const a=recordsForView().find(x=>String(x.id)===id) || riderReports.rides?.find(x=>String(x.id)===id);if(!a)return;
    const metrics=[["Duration",duration(a.minutes)],["Distance",known(a.km)?number(a.km*0.621371,1)+" mi":"—"],["Normalized power",known(a.np)?number(a.np)+" W":"—"],["Training stress",known(a.tss)?number(a.tss,1)+" TSS":"—"],["Energy",known(a.kcal)?number(a.kcal)+" kcal":"—"]];
    const matches=plannedMatches();
    const planned=state.workouts.find(w => matches.get(w.id)?.id === a.id);
    const recordedStart=planned && window.RideAdaptive.recordedRideStart(a);
    if (planned) metrics.unshift(["Matched planned ride",planned.title],
      ["Scheduled start",weekday(planned.date)+" · "+timeLabel(planned.plannedRide.startTime)+" ET"],
      ["Recorded start",weekday(recordedStart.date)+" · "+timeLabel(recordedStart.time)+" ET"]);
    modal(modalHead("Recorded activity",a.title)+'<div class="dialog-body"><p class="muted">'+weekday(recordedStart?.date || a.date)+'</p>'+metricRows(metrics)+'</div>');
  }
  function metricRows(rows) { return rows.map(([k,v])=>'<div class="info-row"><span>'+escape(k)+'</span><strong>'+escape(v)+'</strong></div>').join(""); }
  function planDetails(id) {
    const w=state.workouts.find(x=>x.id===id); if(!w)return;
    if (w.plannedRide) {
      const actual=plannedMatches().get(w.id);
      if (actual) return activityDetails(String(actual.id));
      const actions=canEdit() && w.date>=today ? '<div class="dialog-actions"><button class="button" id="planned-remove">Remove ride</button><button class="button primary" id="planned-edit">Edit ride</button></div>' : "";
      modal(modalHead("Planned ride",w.title)+'<div class="dialog-body"><p>'+escape(weekday(w.date))+' · '+escape(timeLabel(w.plannedRide.startTime))+' ET</p>'+
        metricRows([["Planned duration",duration(w.minutes)],["Expected effort",typeNames[w.type]+" · "+number(w.ifactor,2)+" IF"],["Estimated stress",number(P.stress(w),1)+" TSS"]])+actions+'</div>');
      if (actions) {
        $("#planned-edit").onclick=()=>plannedRideEditor(w);
        $("#planned-remove").onclick=()=>reviewPlannedRide(w,null);
      }
      return;
    }
    const metrics=w.type==="rest"?[]:[["Planned duration",duration(w.minutes)],["Estimated stress",number(P.stress(w),1)+" TSS"]];
    if(w.ifactor>0 && w.type!=="race" && w.type!=="strength") {
      if(state.settings.ftp>0) metrics.push(["Estimated normalized power",number(w.ifactor*state.settings.ftp)+" W · IF "+number(w.ifactor,2)]);
      else metrics.push(["Intensity factor",number(w.ifactor,2)]);
    }
    const tag=replaced(w)?"Replaced by recorded ride":w.fixed||w.type==="race"?"Fixed event":w.done?"Completed":w.phase||"Scheduled session";
    const unlock=w.pinned && canMove(w)?'<button type="button" class="button" data-unpin="'+escape(id)+'">Allow automatic changes</button>':"";
    const alternate=canMove(w) && ["endurance","recovery","tempo","threshold","vo2"].includes(w.type)?'<button type="button" class="button" data-alternate="'+escape(id)+'">Find an alternate</button>':"";
    const recorded = canReviewReplacement(w) ? replacementRides(w.date) : [];
    const review = recorded.length ?
      '<form id="replace-recorded-workout"><label class="field">Recorded ride<select name="recording">'+recorded.map(a =>
        '<option value="'+escape(a.id)+'">'+escape(a.title+' · '+duration(a.minutes))+'</option>').join("")+
      '</select></label><button class="button" type="submit">Replace with recorded ride</button></form>' : "";
    const lastDate=planEnd();
    const download=(devicesReady || (hosted && boardLoaded)) && window.RideDevices.canDownload(id)
      ? '<button type="button" class="button" data-zwift-download="'+escape(id)+'">Download Zwift workout (.zwo)</button>' : '';
    modal(modalHead(tag,w.title)+'<div class="dialog-body"><div class="focus-type" data-type="'+escape(w.type)+'">'+escape(typeNames[w.type]||w.type)+'</div><p class="session-date">'+weekday(w.date)+'</p>'+metricRows(metrics)+'<p class="session-notes">'+escape(w.notes||"")+'</p>'+
      adaptationDetails(w)+'<div class="prescription-actions">'+download+alternate+unlock+'</div>'+review+(review || !canEdit()?'':canMove(w)?'<form id="move-session" data-id="'+escape(id)+'"><label class="field">Move to a different day<input type="date" name="target" required min="'+today+'" max="'+lastDate+'" value="'+w.date+'"></label><div class="dialog-actions"><button class="button" data-close type="button">Close</button><button class="button primary" type="submit">Preview move</button></div></form>':notice(w.fixed||w.type==="race"?"This event is fixed on the calendar.":w.date<today?"Historical plan · "+(w.done?"completed":"completion unconfirmed"):"This day has recorded training and is locked."))+'</div>');
    $("#replace-recorded-workout")?.addEventListener("submit", event => {
      event.preventDefault();
      if (setFollowUp(w.id,"replace",[event.currentTarget.elements.recording.value])) close();
      else notify("Your calendar changed. Open the workout again.");
    });
  }
  function planEnd() {
    return state.workouts.reduce((end,w)=>w.date > end ? w.date : end,today);
  }
  function applyPlan({workouts,settings={},expectedWorkouts,expectedActivities,expectedWellness}) {
    if (!canEdit() || (expectedWorkouts && expectedWorkouts!==state.workouts) ||
        (expectedActivities && expectedActivities!==state.activities) ||
        (expectedWellness && expectedWellness!==state.wellness)) return false;
    const previousSettings=state.settings, previousWorkouts=state.workouts;
    state.workouts=workouts;
    state.settings={...state.settings,...settings};
    if (!save()) {state.workouts=previousWorkouts;state.settings=previousSettings;return false;}
    undoMove=null;
    render();
    return true;
  }
  function applySettings(adaptive) {
    if (!canEdit()) return false;
    adaptive={...state.settings.adaptive,...adaptive};
    return applyPlan({workouts:replan(state.workouts,adaptive).workouts,settings:{adaptive}});
  }
  function canReviewReplacement(w) {
    return canEdit() && w.date<=today && !w.done && !w.fixed && !w.plannedRide && !replaced(w) &&
      ["recovery","endurance","tempo","threshold","vo2"].includes(w.type);
  }
  function replacementRides(date, matches=plannedMatches()) {
    const adaptive=window.RideAdaptive;
    return adaptive.unlinkedActivities(recordsForView(),matches).filter(a =>
      adaptive.isRecordedRide(a) && (adaptive.recordedRideStart(a)?.date || a.date)===date &&
      !state.workouts.some(w => replaced(w) && w.followUp.activityIds.includes(String(a.id))));
  }
  function setFollowUp(id,choice,activityIds) {
    if (!Array.isArray(activityIds) || !["replace","keep"].includes(choice)) return false;
    const workout=state.workouts.find(w=>w.id===id);
    if (!workout || !canReviewReplacement(workout) || today!==trainingDate()) return false;
    const ids=[...new Set(activityIds.map(String))].sort();
    if (choice==="replace") {
      if (ids.length!==1 || !replacementRides(workout.date).some(a=>String(a.id)===ids[0])) return false;
    } else {
      if (workout.date!==today) return false;
      const recorded=window.RideAdaptive.unlinkedActivities(state.activities.filter(a=>a.date===today),plannedMatches());
      const actual=new Set(recorded.map(a=>String(a.id)));
      if (!ids.length || ids.length!==actual.size || ids.some(activityId=>!actual.has(activityId))) return false;
    }
    const updated=state.workouts.map(w=>w===workout ? {...w,followUp:{choice,activityIds:ids}} : w);
    return applyPlan({workouts:replan(updated).workouts});
  }
  function previewMove(id,target,pinPrescription) {
    const w=state.workouts.find(x=>x.id===id); if(!w)return;
    if(!canMove(w)){notify("This session is locked in place.");return;}
    if(target===w.date){notify("Choose a different date for this session.");return;}
    const original=state.workouts, activities=state.activities, wellness=state.wellness;
    const settings=JSON.stringify(state.settings), previewDate=today;
    const keepDose=pinPrescription ?? Boolean(w.pinned);
    const moved=P.reschedule(original,id,target,today,{endDate:planEnd(),blockedDates:activities.map(a=>a.date),pinPrescription:keepDose});
    if(moved.error){modal(modalHead("Schedule adjustment","Move unavailable")+'<div class="dialog-body">'+notice(moved.error)+'<div class="dialog-actions"><button class="button" data-workout="'+escape(id)+'">Choose another date</button><button class="button primary" data-close>Close</button></div></div>');return;}
    const projected=replan(moved.workouts);
    const byId=new Map(projected.workouts.map(row=>[row.id,row]));
    const before=new Map(original.map(row=>[row.id,row]));
    const dates=moved.changes.map(c=>{
      return '<li><div><strong>'+escape(before.get(c.id).title)+'</strong><span>'+escape(c.reason)+'</span></div><b>'+escape(short(c.from))+' → '+escape(short(c.to))+'</b></li>';
    }).join("");
    const adjustments=projected.changes.map(c=>{
      const item=byId.get(c.id);
      return '<li><time>'+escape(weekday(item.date))+'</time><strong>'+escape(prescription(item))+'</strong><span>Previously '+escape(prescription(before.get(c.id)))+'</span><p>'+escape(c.reason)+'</p></li>';
    }).join("");
    const noChange=state.settings.adaptive?.workoutSwap===false || state.settings.adaptive?.fatigueDetection===false ?
      "No additional prescriptions changed. Automatic fatigue-based workout swaps are off." :
      "The projected load and recovery spacing allow the eligible workouts to stay as scheduled.";
    const explanation=adjustments ? '<ul class="changes-list prescription-changes">'+adjustments+'</ul>' :
      '<p class="muted">'+noChange+'</p>';
    const destination = original.filter(row => row.date === target && !replaced(row) && row.type !== "rest");
    const sameDay = destination.length ? '<p>Already scheduled for '+escape(short(target))+' · '+escape(destination.map(row => row.title).join(", "))+
      '. Eligible workouts can adapt to the combined load.</p>' : "";
    const pinControl='<label><input type="checkbox" id="move-pin"'+(keepDose?' checked':'')+'> Keep this workout at its current prescription</label>';
    modal(modalHead("Move workout","Review training changes")+'<div class="dialog-body"><p>Move <strong>'+escape(w.title)+'</strong> to '+escape(weekday(target))+'.</p>'+pinControl+sameDay+'<ul class="changes-list">'+dates+
      '</ul><h3 class="adaptation-subtitle">Workout adjustments ('+projected.changes.length+')</h3>'+explanation+
      '<div class="dialog-actions"><button class="button" data-close>Cancel</button><button class="button primary" id="apply-move">Apply changes</button></div></div>');
    $("#move-pin").addEventListener("change",e=>{
      previewMove(id,target,e.target.checked);
      $("#move-pin")?.focus();
    });
    $("#apply-move").addEventListener("click",()=>{
      if (!canEdit()) {close();return;}
      if (previewDate!==trainingDate() || settings!==JSON.stringify(state.settings) ||
          original!==state.workouts || activities!==state.activities || wellness!==state.wellness) {
        close();notify("Your calendar or training data changed. Preview the move again.");return;
      }
      if (!applyPlan({workouts:projected.workouts})) return;
      selected=target;close();render();
      undoMove={before:original,after:projected.workouts,activities:state.activities,settings:JSON.stringify(state.settings),today};
      notify("Workout moved. "+projected.changes.length+" prescription"+(projected.changes.length===1?"":"s")+" changed. ");
      const undo=document.createElement("button");undo.type="button";undo.textContent="Undo";undo.dataset.action="undo";
      $("#toast").append(undo);clearTimeout(notificationTimer);notificationTimer=setTimeout(()=>{$("#toast").hidden=true;},20000);
    });
  }
  function ftpDetails() {
    modal(modalHead("Training settings","Working FTP")+'<div class="dialog-body"><p>Enter your FTP to see estimated watt targets in session details.</p><form id="ftp-form"><label class="field">Functional threshold power (W)<input type="number" name="ftp" min="40" max="700" step="1" value="'+(state.settings.ftp>0?Number(state.settings.ftp):"")+'"></label><div class="dialog-actions"><button class="button" type="button" data-close>Cancel</button><button class="button primary">Save FTP</button></div></form></div>');
  }
  const rideEfforts = {
    recovery:{label:"Recovery", factor:0.50}, endurance:{label:"Endurance", factor:0.65},
    tempo:{label:"Tempo", factor:0.80}, threshold:{label:"Hard", factor:0.95}
  };
  function replaceableSessions(date) {
    return state.workouts.filter(w => w.date===date && !w.fixed && !w.plannedRide && !w.done && !w.pinned &&
      !replaced(w) && w.type!=="strength" && w.type!=="race");
  }
  function plannedRideEditor(existing, draft=existing, replacement="") {
    if (!canEdit()) return;
    const initialDate = draft?.date || (selected < today ? today : selected);
    const efforts=Object.entries(rideEfforts).map(([type, effort]) =>
      '<option value="'+type+'">'+effort.label+' · '+effort.factor.toFixed(2)+' IF</option>').join("");
    modal(modalHead("Training calendar", existing ? "Edit planned ride" : "Add planned ride")+
      '<form id="planned-ride-form" class="dialog-body"><label class="field">Ride name<input name="rideTitle" maxlength="120" required></label>'+
      '<div class="field-grid"><label class="field">Date<input type="date" name="rideDate" min="'+today+'" required></label>'+
      '<label class="field">Start time (Eastern)<input type="time" name="startTime" required></label>'+
      '<label class="field">Duration (minutes)<input type="number" name="minutes" min="1" max="1440" step="1" required></label>'+
      '<label class="field">Expected effort<select name="effort" required><option value="">Choose effort</option>'+efforts+'</select></label></div>'+
      '<label class="field" id="planned-replace-field">Other training that day<select name="replaceId"></select></label>'+
      '<p id="ride-error" role="status"></p><div class="dialog-actions"><button type="button" class="button" data-close>Cancel</button>'+
      '<button type="submit" class="button primary">Preview changes</button></div></form>');
    const form=$("#planned-ride-form"), fields=form.elements;
    fields.rideTitle.value=draft?.title || "";
    fields.rideDate.value=initialDate;
    fields.startTime.value=draft?.plannedRide?.startTime || "";
    fields.minutes.value=draft?.minutes ?? 60;
    fields.effort.value=draft?.type || "";
    function refreshReplacements() {
      const replaceable=replaceableSessions(fields.rideDate.value);
      fields.replaceId.innerHTML='<option value="">Keep scheduled workouts</option>'+replaceable.map(w =>
        '<option value="'+escape(w.id)+'">Replace '+escape(prescription(w))+'</option>').join("");
      $("#planned-replace-field").hidden=!replaceable.length;
    }
    refreshReplacements();
    if (replacement) fields.replaceId.value=replacement;
    fields.rideDate.addEventListener("change",refreshReplacements);
    form.addEventListener("submit", event => {
      event.preventDefault();
      const title=fields.rideTitle.value.trim(), date=fields.rideDate.value, startTime=fields.startTime.value;
      if (!title) {$("#ride-error").textContent="Enter a ride name.";return;}
      if (state.workouts.some(w => w.id!==existing?.id && w.date===date && w.plannedRide?.startTime===startTime)) {
        $("#ride-error").textContent="A planned ride already starts at this time.";return;
      }
      const type=fields.effort.value, minutes=Number(fields.minutes.value);
      const ride={id:existing?.id || ("ride-"+crypto.randomUUID()), title, date, type, minutes,
        ifactor:rideEfforts[type].factor, fixed:true, estimated:true, plannedRide:{startTime}};
      ride.tss=P.stress(ride);
      reviewPlannedRide(existing,ride,fields.replaceId.value);
    });
  }
  function reviewPlannedRide(existing, ride, replaceId="") {
    if (!canEdit()) return;
    const date=(ride || existing).date;
    const workouts=state.workouts, activities=state.activities, wellness=state.wellness;
    const settings=JSON.stringify(state.settings);
    if (date<trainingDate() || (existing && (!workouts.includes(existing) || plannedMatches().has(existing.id))) ||
        (replaceId && !replaceableSessions(date).some(w=>w.id===replaceId))) {
      close();notify("Your calendar changed. Open the ride again.");return;
    }
    const next=workouts.filter(w => w.id!==existing?.id && w.id!==replaceId);
    if (ride) next.push(ride);
    next.sort((a,b)=>a.date.localeCompare(b.date) || (a.plannedRide?.startTime || "").localeCompare(b.plannedRide?.startTime || ""));
    const result=replan(next);
    const matches=window.RideAdaptive.matchPlannedRides(result.workouts,activities);
    const commitments=result.workouts.filter(w => {
      if (!w.plannedRide) return false;
      const actual=matches.get(w.id);
      return (actual ? window.RideAdaptive.recordedRideStart(actual).date : w.date)===date;
    });
    const minutes=sum(commitments,w=>matches.get(w.id)?.minutes ?? w.minutes);
    const load=sum(commitments,w=>matches.has(w.id) ? window.RideAdaptive.activityLoad(matches.get(w.id),state.settings.ftp) : P.stress(w));
    const previous=new Map(workouts.map(w=>[w.id,w])), updated=new Map(result.workouts.map(w=>[w.id,w]));
    const adjustments=result.changes.map(c =>
      '<li><time>'+escape(weekday(c.date))+'</time><strong>'+escape(prescription(updated.get(c.id)))+'</strong><span>Previously '+
      escape(prescription(previous.get(c.id)))+'</span><p>'+escape(c.reason)+'</p></li>').join("");
    const action=ride ? "Save ride" : "Remove ride";
    const matched=ride && matches.get(ride.id);
    const detail=ride ? timeLabel(ride.plannedRide.startTime)+" ET · "+duration(ride.minutes)+" · "+number(ride.tss,1)+" estimated TSS" :
      "Remove this planned ride from "+weekday(date)+".";
    modal(modalHead(action, (ride || existing).title)+'<div class="dialog-body"><p>'+escape(weekday(date))+
      '</p><p>'+escape(detail)+'</p>'+(replaceId ? '<p>Replaces '+escape(prescription(previous.get(replaceId)))+'.</p>' : '')+
      (matched ? '<p>Matched to the recorded activity '+escape(matched.title)+'.</p>' : '')+
      '<p>'+commitments.length+' timed '+(commitments.length===1 ? 'ride' : 'rides')+' · '+escape(duration(minutes))+' · '+number(load,1)+' TSS for '+escape(short(date))+'.</p>'+
      '<h3 class="adaptation-subtitle">Workout adjustments ('+result.changes.length+')</h3>'+
      (adjustments ? '<ul class="changes-list prescription-changes">'+adjustments+'</ul>' : '<p class="muted">Your other workouts fit the projected load.</p>')+
      '<div class="dialog-actions"><button class="button" type="button" id="ride-back">'+(ride ? 'Back' : 'Cancel')+'</button>'+
      '<button class="button primary" type="button" id="ride-apply">'+action+'</button></div></div>');
    $("#ride-back").onclick=()=>ride ? plannedRideEditor(existing,ride,replaceId) : planDetails(existing.id);
    $("#ride-apply").onclick=()=>{
      if (settings!==JSON.stringify(state.settings) || today!==trainingDate() || workouts!==state.workouts ||
          activities!==state.activities || wellness!==state.wellness) {
        close();notify("Your calendar or training data changed. Review the ride again.");return;
      }
      if (applyPlan({workouts:result.workouts})) {selected=date;close();render();}
    };
  }
  function openConnections() {
    if (memberSession()) accounts.openMember();
    else window.RideConnect.open();
  }
  const api={goalEvent,reportWellness:()=>D.merge({wellness:riderReports.wellness || []},{wellness:state.wellness}).wellness,save,canEdit,hosted,restoreSave:()=>save(true),render,notify,icon,escape,duration,get today(){return today;},close,modal,modalHead,replan,applyPlan,connect:openConnections,refreshUndo:()=>{undoMove=null;}};
  window.RideTrainingHost={...api,get today(){return today;},getState:()=>state,applySettings,setFollowUp,canReviewReplacement,replacementRides};
  function openWorkoutTools(workoutId) {
    close();
    window.RideWorkoutTools.open({getState:()=>state,today,canEdit,workoutId,apply:workouts=>applyPlan({workouts})});
  }
  window.addEventListener("storage",receiveSaved);
  function checkTrainingDate() {
    if(document.hidden || !signedIn()) return;
    const now=trainingDate();
    if(now===today) return;
    if(selected===today) selected=now;
    today=now;undoMove=null;close();
    if (!hosted) applyPlan({workouts:replan(state.workouts).workouts});
    else board?.refresh();
    render();
  }
  document.addEventListener("visibilitychange",checkTrainingDate);
  window.setInterval(checkTrainingDate,60000);
  async function syncProvider(action) {
    if (manualAction || !boardLoaded || !memberSession() || accounts.username()==="test") return;
    if (board?.status?.().dirty) {
      manualMessage="Your calendar has unsaved changes. Wait for it to finish saving, then try again.";
      render();
      return;
    }
    const generation=sessionGeneration;
    manualAction=action;
    manualMessage=action==="garmin"?"Checking Garmin for rides and measurements…":"Sending saved workouts to Intervals.icu…";
    render();
    try {
      const result=await accounts.manual(action);
      if (generation!==sessionGeneration) return;
      if (action==="garmin") {
        manualMessage=result.message+(result.adapted?" Updated "+result.adapted+" workout prescriptions.":"");
        await board.refresh();
      } else {
        const n=result.scheduled;
        manualMessage=n+" upcoming "+(n===1?"workout":"workouts")+" confirmed in Intervals.icu. "+(result.upserts||result.removals?result.upserts+" added or updated, "+result.removals+" removed.":"The calendar was already up to date.")+" Zwift receives workouts through your Intervals.icu connection.";
      }
    } catch(error) {
      if (generation===sessionGeneration) manualMessage=error.message;
    } finally {
      if (generation===sessionGeneration) {manualAction="";render();}
    }
  }
  function advance(amount) {
    if(period==="week") selected=P.addDays(selected,7*amount);
    else{const d=asDate(selected), max=new Date(d.getFullYear(),d.getMonth()+amount+1,0).getDate();selected=localKey(new Date(d.getFullYear(),d.getMonth()+amount,Math.min(max,d.getDate())));}
    render();
  }
  window.addEventListener("hashchange",()=>{
    const section=addressSection();
    if (section && !sectionTabs.has(section)) return;
    pendingSection=section;
    view=sectionTabs.get(section) || window.history.state?.switchbackView || "home";
    render();
  });
  document.addEventListener("click",e=>{
    const b=e.target.closest("button,[data-nav]"); if(!b)return;
    if(b.hasAttribute("data-close")){close();return;}
    if (b.id==="landing-signin") {
      if (memberSession()) board?.refresh();
      else if (officialSite) accounts.openLogin();
      else location.assign("https://jvsnotag.github.io/switchback/");
      return;
    }
    if (b.id==="landing-signout") {accounts?.logout().catch(()=>{});return;}
    if (!signedIn()) return;
    if (b.hasAttribute("data-home-today")) {selected=today; period="week";}
    if(b.dataset.manual){syncProvider(b.dataset.manual);return;}
    if(b.dataset.nav){
      if (b.dataset.section && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
      if (b.dataset.section) e.preventDefault();
      pendingSection=b.dataset.section || "";
      view=b.dataset.nav;
      const hash=pendingSection?"#"+pendingSection:"";
      if (hash!==location.hash) {
        window.history.pushState({switchbackView:view},"",location.pathname+location.search+hash);
      } else {
        window.history.replaceState({switchbackView:view},"");
      }
      render();
      return;
    }
    if (b.dataset.openWeek) {
      if (monday(selected) !== b.dataset.openWeek) selected = b.dataset.openWeek;
      period="week";
      render();
      document.querySelector('[data-period="week"]').focus();
      return;
    }
    if(b.dataset.period){period=b.dataset.period;render();return;}
    if(b.dataset.select){selected=b.dataset.select;render();return;}
    if(b.dataset.workout){planDetails(b.dataset.workout);return;}
    if(b.dataset.activity){activityDetails(b.dataset.activity);return;}
    if(b.dataset.zwiftDownload && (devicesReady || (hosted && boardLoaded))){window.RideDevices.download(b.dataset.zwiftDownload);return;}
    if(b.dataset.action==="ftp" && canEdit()){ftpDetails();return;}
    if (b.id==="planned-ride-open" && canEdit()) {plannedRideEditor(null);return;}
    if (b.id==="plan-builder-open" && canEdit()) {window.RidePlanBuilder.open(state,api);return;}
    if (b.id==="workout-tools-open") {openWorkoutTools();return;}
    if (b.dataset.alternate && canEdit()) {openWorkoutTools(b.dataset.alternate);return;}
    if (b.dataset.unpin && canEdit()) {
      const w=state.workouts.find(row=>row.id===b.dataset.unpin);
      if (!canMove(w) || !w.pinned) return;
      const released={...w};delete released.pinned;
      const result=replan(state.workouts.map(row=>row===w?released:row));
      if (applyPlan({workouts:result.workouts})) {close();notify("This workout can adapt again.");}
      return;
    }
    if(b.dataset.action==="undo" && canEdit() && undoMove){
      if (state.workouts!==undoMove.after || state.activities!==undoMove.activities ||
          JSON.stringify(state.settings)!==undoMove.settings || trainingDate()!==undoMove.today) {
        undoMove=null;notify("Your training data changed. Undo is unavailable.");return;
      }
      if(applyPlan({workouts:undoMove.before})) notify("Previous schedule restored.");
      return;
    }
    if(b.id==="prev")advance(-1);
    if(b.id==="next")advance(1);
    if(b.id==="today"){selected=today;render();}
    if(b.id==="editor-access" && officialSite) {
      if (memberSession()) accounts.openMember();
      else accounts?.openLogin();
    }
    if(b.id==="public-retry" && hosted){if(board)board.refresh();else location.reload();}
    if(b.id==="public-use-cloud" && canEdit())board.resolve("cloud");
    if(b.id==="public-use-local" && canEdit())board.resolve("local");
    if(b.id==="connect")openConnections();
    if(b.id==="devices" && devicesReady)window.RideDevices.open();
  });
  document.addEventListener("submit",e=>{
    if(e.target.id==="move-session"){e.preventDefault();if(canEdit())previewMove(e.target.dataset.id,e.target.elements.target.value);}
    if(e.target.id==="ftp-form"){e.preventDefault();if(!canEdit())return;const old=state.settings;state.settings={...old,ftp:e.target.elements.ftp.value===""?null:Number(e.target.elements.ftp.value)};if(applyPlan({workouts:replan(state.workouts).workouts})) close();else state.settings=old;}
  });
  const grid=$("#calendar-grid");
  grid.addEventListener("dragstart",e=>{
    const b=e.target.closest('[draggable="true"][data-workout]');if(!canEdit()||!b)return;
    dragId=b.dataset.workout;e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("text/plain",dragId);b.classList.add("dragging");
  });
  grid.addEventListener("dragover",e=>{
    const day=e.target.closest("[data-date]");if(!canEdit()||!dragId||!day)return;
    e.preventDefault();e.dataTransfer.dropEffect="move";day.classList.add("drag-over");
  });
  grid.addEventListener("dragleave",e=>{const d=e.target.closest("[data-date]");if(d && !d.contains(e.relatedTarget))d.classList.remove("drag-over");});
  function finishDrag(){dragId="";grid.querySelectorAll(".drag-over,.dragging").forEach(el=>el.classList.remove("drag-over","dragging"));}
  grid.addEventListener("drop",e=>{const day=e.target.closest("[data-date]");if(!canEdit()||!day||!dragId)return;e.preventDefault();const id=dragId;finishDrag();previewMove(id,day.dataset.date);});
  grid.addEventListener("dragend",finishDrag);
  $("#dialog").addEventListener("click",e=>{if(e.target===$("#dialog")){const r=$("#dialog").getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close();}});
  function showBoardStatus(status) {
    if (!signedIn()) return;
    if (status.state === "missing" && boardLoaded && !status.dirty) {
      boardLoaded=false;
      Object.assign(state,{workouts:[],...D.initial(),settings:{ftp:null},nutrition:{days:{}}});
      visibleActivities = state.activities;
      undoMove=null;
      close();
      render();
      window.RideConnect.refreshView?.();
    }
    const editable = canEdit();
    const mode = (accounts.username() || "Rider") + " · Private";
    $("#public-board-status").textContent = mode + " · " + status.message;
    $("#public-retry").hidden = !["pending","missing","error"].includes(status.state);
    $("#public-use-cloud").hidden = !editable || status.state !== "conflict";
    $("#public-use-local").hidden = !editable || status.state !== "conflict";
  }

  async function savePublic() {
    if (!hosted || !canEdit()) return false;
    try { return await board.save(window.RidePublicBoard.fromState(state)); }
    catch {
      notify("The dashboard could not save these changes. Your draft is still open in this tab.",true);
      return false;
    }
  }

  function applyPublicData(doc) {
    if (!signedIn()) return;
    Object.assign(state,window.RidePublicBoard.toState(doc));
    visibleActivities = mergeHistoricalActivities(state.activities, historicalActivities);
    boardLoaded = true;
    undoMove = null;
    render();
    window.RideConnect.refreshView?.();
  }


  function lockWorkspace() {
    sessionGeneration++; manualAction="";manualMessage=""; $("#manual-status").textContent="";
    locked=true;
    $("#app-shell").hidden=true;
    $("#landing").hidden=false;
    close();
    if ($("#smart-dialog").open) $("#smart-dialog").close();
    $("#toast").hidden=true;
    historicalActivities=[]; riderReports={}; reportsRevision=null;
    for (const field of Object.keys(state)) delete state[field];
    Object.assign(state,{version:1,workouts:[],...D.initial(),settings:{ftp:null},nutrition:{days:{}}});
    visibleActivities=state.activities;
    savedWorkouts=state.workouts; savedActivities=state.activities; savedWellness=state.wellness;
    undoMove=null; boardLoaded=false; boardWritable=false; dragId="";
    for (const selector of ["#stats","#calendar-grid","#today-panel","#week-summary","#secondary-view","#dialog-content",
      "#race-name","#race-place","#race-date","#race-target","#goal-days","#smart-summary","#smart-review","#page-subtitle","#public-board-status"]) {
      $(selector).textContent="";
    }
  }

  // Keep browser history from restoring a previously authenticated screen.
  window.addEventListener("pagehide",()=>{if (hosted && signedIn()) lockWorkspace();});
  window.addEventListener("pageshow",event=>{if (hosted && event.persisted) location.reload();});

  function landingMessage(text) {
    const output=$("#landing-status");
    output.hidden=!text;
    output.textContent=text;
    $("#landing-signin").textContent=memberSession() ? "Retry" : "Sign in";
    $("#landing-signout").hidden=!memberSession();
  }

  function openMemberBoard() {
    let connecting = false;
    let workspace;
    async function refresh() {
      if (locked || document.hidden) return;
      if (workspace) return workspace.refresh();
      if (connecting) return;
      connecting = true;
      try {
        await accounts.restore();
        initializeTools();
        const transport = {
          canEdit:()=>signedIn(),
          async read() {
            const {board:document,revision,history,writable,reports} = await accounts.readEditableBoard();
            if (!Number.isSafeInteger(revision) || revision < 0 || !signedIn()) throw new Error("Invalid calendar revision.");
            boardWritable = writable !== false;
            if (accounts.username() === "notag" && history?.version === 1 && Array.isArray(history.activities)) {
              historicalActivities = history.activities;
              visibleActivities = mergeHistoricalActivities(state.activities, historicalActivities);
            }
            if (reportsRevision !== revision) {
              reportsRevision = revision;
              riderReports = reports || {};
              if (boardLoaded && ["power","home","readiness","health"].includes(view)) render();
            }
            return {value:document ?? window.RidePublicBoard.fromState({
              workouts:[],activities:[],wellness:[],settings:{ftp:null},nutrition:{days:{}}
            }), sha:revision};
          },
          async write(revision,doc) {
            const saved = await accounts.writeBoard(revision,doc);
            if (!Number.isSafeInteger(saved.revision) || saved.revision <= revision) throw new Error("Calendar save was not confirmed.");
            return saved.revision;
          }
        };
        workspace = window.RidePublicBoard.create({editor:transport,onData:applyPublicData,onStatus:showBoardStatus});
        board = workspace;
        await workspace.init();
      } catch (error) {
        render();
        const message = error.message || "Your private dashboard could not load.";
        if (signedIn()) showBoardStatus({state:"error",message});
        else landingMessage(message);
      } finally { connecting = false; }
    }
    return {refresh};
  }

  function initializeTools() {
    const connectionState = officialSite ? {
      get activities() { return recordsForView(); },
      get wellness() { return state.wellness; }
    } : state;
    window.RideConnect.init(connectionState,api);
    if (hosted) window.RideDevices.initDownloads(state,api);
  }
  async function init(){
    if (hosted) {
      render();
      $("#public-board-bar").hidden = false;
      if (!officialSite) return;
      accounts = window.SwitchbackAccounts.create({...api,onSessionEnd:lockWorkspace,demoToday:()=>today,
        refreshBoard:()=>board?.refresh()});
      if (memberSession()) {
        landingMessage("Opening your private dashboard.");
        board = openMemberBoard();
        await board.refresh();
        return;
      }
      landingMessage("");
      return;
    }
    initializeTools();
    const projected=replan(state.workouts);
    if (JSON.stringify(projected.workouts)!==JSON.stringify(state.workouts)) {
      state.workouts=projected.workouts;
      if (!storage.error) save();
    }
    render();
    devicesReady=true;
    window.RideDevices.init(state,api);
    if(storage.error)notify(storage.error,true);
  }
  init();
})();
