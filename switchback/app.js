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
  let view = "calendar";
  let period = window.matchMedia("(max-width: 680px)").matches ? "week" : "month";
  let selected = today;
  let undoMove = null;
  let notificationTimer;
  let dragId = "";
  let savedWorkouts = state.workouts, savedActivities = state.activities;
  let savedWellness = state.wellness;
  let devicesReady = false;
  let accounts, editor, board;
  let boardLoaded = false, editorActive = false, locked = false;
  const memberSession = () => accounts?.hasSession() === true;
  const signedIn = () => !locked && (!hosted || editorActive || Boolean(accounts?.username()));
  const memberCanEdit = () => !!accounts?.username() && !accounts.readOnlyOwner();
  const canEdit = () => signedIn() && (!hosted || (officialSite && boardLoaded &&
    (memberCanEdit() || (!memberSession() && editor?.canEdit() === true))));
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
  function ofWeek() {
    const a = monday(selected), b=P.addDays(a,6);
    return state.workouts.filter(w=>w.date>=a && w.date<=b && !replaced(w));
  }
  function byDate(list) {
    const map = new Map();
    for (const item of list) { if (!map.has(item.date)) map.set(item.date,[]); map.get(item.date).push(item); }
    return map;
  }
  let historicalActivities = [];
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

  async function loadHistoricalActivities() {
    if (!editor?.canEdit() || memberSession()) return;
    try {
      const history = await editor.readHistory();
      if (!signedIn() || !editor.canEdit() || history?.version !== 1 || !Array.isArray(history.activities)) return;
      const ids = new Set();
      for (const row of history.activities) {
        if (!row || !/^history-[0-9a-f]{24}$/.test(row.id) || ids.has(row.id) ||
            !/^\d{4}-\d{2}-\d{2}$/.test(row.date) || typeof row.title !== "string" ||
            typeof row.sport !== "string" || !Number.isFinite(row.minutes) || row.minutes <= 0) return;
        ids.add(row.id);
      }
      historicalActivities = history.activities;
      visibleActivities = mergeHistoricalActivities(state.activities, historicalActivities);
      render();
      window.RideConnect.refreshView?.();
    } catch {
      // The regular dashboard remains available when the separate history file cannot load.
    }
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
  function showStats() {
    const week=ofWeek(), days=Array.from({length:7},(_,i)=>P.addDays(monday(selected),i));
    const minutes=sum(week,w=>w.minutes), load=sum(week,P.stress);
    const weights=state.wellness.filter(w=>known(w.weightKg)&&w.date<=today).sort((a,b)=>b.date.localeCompare(a.date));
    const weight=weights[0];
    const hours=Math.floor(minutes/60), mins=Math.round(minutes%60);
    const volume=hours+'<small> h</small> '+mins+'<small> min</small>';
    $("#stats").innerHTML =
      metric("clock","Planned volume",volume,short(days[0])+' – '+short(days[6]),miniChart(days.map(d=>sum(week.filter(w=>w.date===d),w=>w.minutes))))+
      metric("zap","Training load",number(load)+'<small> TSS</small>',"Planned for the week",miniChart(days.map(d=>sum(week.filter(w=>w.date===d),P.stress))))+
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
  function planCard(w) {
    const movable=canMove(w), t=typeNames[w.type]?w.type:"endurance";
    const label=w.title || typeNames[t], recorded=replaced(w)?"Replaced by recorded ride":w.done?"Completed":"Planned";
    const status=replaced(w)?"Replaced by recorded ride":w.pinned?"Pinned":w.adaptive?"Adapted":"";
    const marker=status?'<span class="adaptation-marker">'+escape(status)+'</span>':"";
    const meta=t==="rest"?"":duration(w.minutes)+' · '+number(P.stress(w))+' TSS';
    return '<button class="workout'+(w.done?' is-done':'')+'" type="button" data-workout="'+escape(w.id)+'" data-type="'+t+'" draggable="'+movable+'" aria-label="'+escape([recorded,label,weekday(w.date),meta].filter(Boolean).join(", "))+'"><span class="workout-title">'+(t==="rest"?icon("leaf"):"")+escape(label)+'</span>'+marker+(meta?'<span class="workout-meta">'+meta+'</span>':'')+profile(t)+'</button>';
  }
  function actualCard(a) {
    return '<button class="workout is-done" data-type="activity" type="button" data-activity="'+escape(a.id)+'" aria-label="'+escape("Recorded: "+a.title+", "+duration(a.minutes))+'"><span class="workout-title">'+icon("check")+escape(a.title)+'</span><span class="workout-meta">'+duration(a.minutes)+(known(a.tss)?' · '+number(a.tss)+' TSS':'')+'</span></button>';
  }
  function drawCalendar() {
    const date=asDate(selected), first=localKey(new Date(date.getFullYear(),date.getMonth(),1));
    const start=period==="week"?monday(selected):monday(first);
    const last=localKey(new Date(date.getFullYear(),date.getMonth()+1,0));
    const end=period==="week"?P.addDays(start,6):P.addDays(monday(last),6);
    $("#calendar-title").textContent=period==="month"?fmt(selected,{month:"long",year:"numeric"}):short(start)+' – '+short(end)+', '+asDate(end).getFullYear();
    const days=["Mon","Tue","Wed","Thu","Fri","Sat","Sun"], plans=byDate(state.workouts), acts=byDate(recordsForView());
    let html=days.map(d=>'<div class="weekday">'+d+'</div>').join("");
    for(let d=start;d<=end;d=P.addDays(d,1)){
      const outside=period==="month" && d.slice(0,7)!==selected.slice(0,7);
      const wo=plans.get(d)||[], actual=acts.get(d)||[];
      html+='<div class="day'+(outside?' is-outside':'')+(d===today?' is-today':'')+(d===selected?' is-selected':'')+'" data-date="'+d+'"><div class="day-head"><button type="button" class="day-number" data-select="'+d+'" aria-label="View '+weekday(d)+'"'+(d===today?' aria-current="date"':'')+'>'+asDate(d).getDate()+'</button>'+(d===today?'<span class="day-tag">Today</span>':'')+'</div>'+actual.map(actualCard).join('')+wo.map(planCard).join('')+'</div>';
    }
    $("#calendar-grid").innerHTML=html;
    $("#calendar-grid").classList.toggle("week-view",period==="week");
    document.querySelectorAll("[data-period]").forEach(b=>{const on=b.dataset.period===period;b.classList.toggle("active",on);b.setAttribute("aria-pressed",on);});
  }
  function goalEvent() {
    const races=state.workouts.filter(w=>w.type==="race").sort((a,b)=>a.date.localeCompare(b.date));
    return races.find(w=>w.date===state.settings.plan?.eventDate) || races.find(w=>w.date>=today) || races.at(-1);
  }
  function rail() {
    const start=monday(selected), week=ofWeek(), cols=Array.from({length:7},(_,i)=>{
      const d=P.addDays(start,i), rows=week.filter(w=>w.date===d);
      return {d,rows,load:sum(rows,P.stress)};
    });
    const max=Math.max(1,...cols.map(c=>c.load));
    const h=cols.map(c=>'<div class="chart-day" title="'+escape(weekday(c.d)+": "+number(c.load)+" planned TSS")+'"><div class="chart-track"><i class="chart-stick" data-type="'+(c.rows[0]?.type||"rest")+'" style="height:'+Math.max(2,Math.round(c.load/max*49))+'px"></i></div><small>'+fmt(c.d,{weekday:"narrow"})+'</small></div>').join("");
    $("#week-summary").innerHTML='<div class="rail-heading"><h2>Week overview</h2>'+icon("chart")+'</div><div class="week-dates">'+weekday(start)+' – '+short(P.addDays(start,6))+'</div><div class="week-chart" aria-label="Daily planned training stress">'+h+'</div><div class="week-totals"><div><b>'+week.filter(w=>w.minutes>0).length+'</b><span>Sessions</span></div><div><b>'+duration(sum(week,w=>w.minutes))+'</b><span>Volume</span></div><div><b>'+number(sum(week,P.stress))+'</b><span>Est. TSS</span></div></div>';
    const w=state.workouts.find(x=>x.date===selected), a=recordsForView().find(x=>x.date===selected);
    const focus=$("#today-panel");
    const chosen=a||w;
    focus.innerHTML='<div class="rail-heading"><h2>'+(selected===today?"Today’s focus":"Selected day")+'</h2>'+icon("calendar")+'</div><div class="week-dates">'+weekday(selected)+'</div>'+(chosen?
      '<span class="focus-type" data-type="'+(a?'activity':escape(w.type))+'">'+(a?'Recorded':escape(typeNames[w.type]||w.type))+'</span><h3 class="focus-title">'+escape(chosen.title)+'</h3><div class="focus-meta">'+(chosen.minutes?duration(chosen.minutes):'Full rest day')+'</div><p class="focus-note">'+escape(a?'View the recorded session in your activity log.':w.notes||'Open this session to see its plan.')+'</p><button class="button focus-action" '+(a?'data-activity':'data-workout')+'="'+escape(chosen.id)+'">View '+(a?'activity':'session')+'</button>':'<p class="focus-note">No session on the calendar.</p>');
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
    $("#editor-access").textContent = editorActive ? "Account · notag" : memberSession() ? "Account · " + (accounts.username() || "Rider") : "Sign in";
    $("#connect").hidden = memberSession();
    $("#connect").disabled = hosted && !boardLoaded;
    $("#devices").hidden = hosted;
    $("#plan-builder-open").hidden = !canEdit() || view!=="calendar";
    $("#workout-tools-open").hidden = view!=="calendar" || (hosted && !boardLoaded);
    $("#calendar-instructions").textContent = canEdit() ? "Drag a session to preview the move and its effect on future workouts." : "Select a session to see the workout details.";
    document.querySelectorAll("[data-nav]").forEach(b=>{const on=b.dataset.nav===view;b.classList.toggle("active",on);if(on)b.setAttribute("aria-current","page");else b.removeAttribute("aria-current");});
    $("#page-title").textContent={calendar:"Training calendar",activities:"Activity log",health:"Health & nutrition"}[view];
    const event=goalEvent();
    $("#page-subtitle").textContent={calendar:event?event.title+" · "+event.date.slice(0,4)+" race plan":"Your scheduled workouts.",activities:"Recorded sessions from your training history.",health:"Weight, recovery, and daily fueling."}[view];
    const waiting = hosted && !boardLoaded;
    $("#stats").hidden=waiting || view!=="calendar"; $("#calendar-view").hidden=waiting || view!=="calendar"; $("#secondary-view").hidden=waiting || view==="calendar";
    if (waiting) return;
    if(view==="calendar"){showStats();drawCalendar();rail();window.RideSmartTraining?.render(today,selected);}
    else window.RideLogs.render(view,$("#secondary-view"),view==="activities" ? {...state, activities:recordsForView()} : state,api);
  }
  function activityDetails(id) {
    const a=recordsForView().find(x=>String(x.id)===id);if(!a)return;
    const metrics=[["Duration",duration(a.minutes)],["Distance",known(a.km)?number(a.km*0.621371,1)+" mi":"—"],["Normalized power",known(a.np)?number(a.np)+" W":"—"],["Training stress",known(a.tss)?number(a.tss,1)+" TSS":"—"],["Energy",known(a.kcal)?number(a.kcal)+" kcal":"—"]];
    modal(modalHead("Recorded activity",a.title)+'<div class="dialog-body"><p class="muted">'+weekday(a.date)+'</p>'+metricRows(metrics)+'</div>');
  }
  function metricRows(rows) { return rows.map(([k,v])=>'<div class="info-row"><span>'+escape(k)+'</span><strong>'+escape(v)+'</strong></div>').join(""); }
  function planDetails(id) {
    const w=state.workouts.find(x=>x.id===id); if(!w)return;
    const metrics=w.type==="rest"?[]:[["Planned duration",duration(w.minutes)],["Estimated stress",number(P.stress(w),1)+" TSS"]];
    if(w.ifactor>0 && w.type!=="race" && w.type!=="strength") {
      if(state.settings.ftp>0) metrics.push(["Estimated normalized power",number(w.ifactor*state.settings.ftp)+" W · IF "+number(w.ifactor,2)]);
      else metrics.push(["Intensity factor",number(w.ifactor,2)]);
    }
    const tag=replaced(w)?"Replaced by recorded ride":w.fixed||w.type==="race"?"Fixed event":w.done?"Completed":w.phase||"Scheduled session";
    const unlock=w.pinned && canMove(w)?'<button type="button" class="button" data-unpin="'+escape(id)+'">Allow automatic changes</button>':"";
    const alternate=canMove(w) && ["endurance","recovery","tempo","threshold","vo2"].includes(w.type)?'<button type="button" class="button" data-alternate="'+escape(id)+'">Find an alternate</button>':"";
    const lastDate=planEnd();
    const download=(devicesReady || (hosted && boardLoaded)) && window.RideDevices.canDownload(id)
      ? '<button type="button" class="button" data-zwift-download="'+escape(id)+'">Download Zwift workout (.zwo)</button>' : '';
    modal(modalHead(tag,w.title)+'<div class="dialog-body"><div class="focus-type" data-type="'+escape(w.type)+'">'+escape(typeNames[w.type]||w.type)+'</div><p class="session-date">'+weekday(w.date)+'</p>'+metricRows(metrics)+'<p class="session-notes">'+escape(w.notes||"")+'</p>'+
      adaptationDetails(w)+'<div class="prescription-actions">'+download+alternate+unlock+'</div>'+(!canEdit()?'':canMove(w)?'<form id="move-session" data-id="'+escape(id)+'"><label class="field">Move to a different day<input type="date" name="target" required min="'+today+'" max="'+lastDate+'" value="'+w.date+'"></label><div class="dialog-actions"><button class="button" data-close type="button">Close</button><button class="button primary" type="submit">Preview move</button></div></form>':notice(w.fixed||w.type==="race"?"This event is fixed on the calendar.":w.date<today?"Historical plan · "+(w.done?"completed":"completion unconfirmed"):"This day has recorded training and is locked."))+'</div>');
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
  function setFollowUp(id,choice,activityIds) {
    if (!canEdit() || !["replace","keep"].includes(choice) || !Array.isArray(activityIds) || !activityIds.length) return false;
    const workout=state.workouts.find(w=>w.id===id && w.date===today && !w.done && !w.fixed && w.type!=="race" && w.type!=="rest");
    if (!workout) return false;
    const actual=new Set(state.activities.filter(a=>a.date===today).map(a=>String(a.id)));
    const ids=[...new Set(activityIds.map(String))].sort();
    if (today!==trainingDate() || ids.length!==actual.size || ids.some(activityId=>!actual.has(activityId))) return false;
    const updated=state.workouts.map(w=>w===workout ? {...w,followUp:{choice,activityIds:ids}} : w);
    return applyPlan({workouts:replan(updated).workouts});
  }
  function previewMove(id,target) {
    const w=state.workouts.find(x=>x.id===id); if(!w)return;
    if(!canMove(w)){notify("This session is locked in place.");return;}
    if(target===w.date){notify("Choose a different date for this session.");return;}
    const original=state.workouts, activities=state.activities, wellness=state.wellness;
    const settings=JSON.stringify(state.settings), previewDate=today;
    const moved=P.reschedule(original,id,target,today,{endDate:planEnd(),blockedDates:activities.map(a=>a.date)});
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
      "Your other prescriptions fit the projected load and recovery spacing.";
    const explanation=adjustments ? '<ul class="changes-list prescription-changes">'+adjustments+'</ul>' :
      '<p class="muted">'+noChange+'</p>';
    modal(modalHead("Move workout","Review training changes")+'<div class="dialog-body"><p>Keep <strong>'+escape(w.title)+'</strong> on '+escape(weekday(target))+' at its current prescription.</p><ul class="changes-list">'+dates+
      '</ul><h3 class="adaptation-subtitle">Workout adjustments ('+projected.changes.length+')</h3>'+explanation+
      '<div class="dialog-actions"><button class="button" data-close>Cancel</button><button class="button primary" id="apply-move">Apply changes</button></div></div>');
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
  function openConnections() {
    if (memberSession()) accounts.openMember();
    else window.RideConnect.open();
  }
  const api={save,canEdit,hosted,restoreSave:()=>save(true),render,notify,icon,escape,duration,get today(){return today;},close,modal,modalHead,replan,applyPlan,connect:openConnections,refreshUndo:()=>{undoMove=null;}};
  window.RideTrainingHost={...api,get today(){return today;},getState:()=>state,applySettings,setFollowUp};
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
  function advance(amount) {
    if(period==="week") selected=P.addDays(selected,7*amount);
    else{const d=asDate(selected), max=new Date(d.getFullYear(),d.getMonth()+amount+1,0).getDate();selected=localKey(new Date(d.getFullYear(),d.getMonth()+amount,Math.min(max,d.getDate())));}
    render();
  }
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
    if(b.dataset.nav){view=b.dataset.nav;render();return;}
    if(b.dataset.period){period=b.dataset.period;render();return;}
    if(b.dataset.select){selected=b.dataset.select;render();return;}
    if(b.dataset.workout){planDetails(b.dataset.workout);return;}
    if(b.dataset.activity){activityDetails(b.dataset.activity);return;}
    if(b.dataset.zwiftDownload && (devicesReady || (hosted && boardLoaded))){window.RideDevices.download(b.dataset.zwiftDownload);return;}
    if(b.dataset.action==="ftp" && canEdit()){ftpDetails();return;}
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
      else if (editorActive) editor.open();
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
    const mode = memberSession() ? (accounts.username() || "Rider") + (accounts.readOnlyOwner() ? " · Private, read only" : " · Private") : "notag · Private";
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
    if (!signedIn() || (!editorActive && !memberCanEdit())) return;
    Object.assign(state,window.RidePublicBoard.toState(doc));
    visibleActivities = mergeHistoricalActivities(state.activities, historicalActivities);
    boardLoaded = true;
    undoMove = null;
    render();
    window.RideConnect.refreshView?.();
  }

  function onEditorStatus(status) {
    const active = officialSite && status.canEdit === true;
    if (editorActive !== active) {
      editorActive = active;
      if (!active) {
        lockWorkspace();
        board?.discard();
        location.reload();
        return;
      }
      initializeTools();
      board = window.RidePublicBoard.create({editor,onData:applyPublicData,onStatus:showBoardStatus});
      void board.init();
      void loadHistoricalActivities();
    }
    render();
    if (board) showBoardStatus(board.status());
  }

  function lockWorkspace() {
    locked=true;
    $("#app-shell").hidden=true;
    $("#landing").hidden=false;
    close();
    if ($("#smart-dialog").open) $("#smart-dialog").close();
    $("#toast").hidden=true;
    historicalActivities=[];
    for (const field of Object.keys(state)) delete state[field];
    Object.assign(state,{version:1,workouts:[],...D.initial(),settings:{ftp:null},nutrition:{days:{}}});
    visibleActivities=state.activities;
    savedWorkouts=state.workouts; savedActivities=state.activities; savedWellness=state.wellness;
    undoMove=null; boardLoaded=false; dragId="";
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
    let loading = false;
    let editable;
    async function refresh() {
      if (loading || locked || document.hidden) return;
      loading = true;
      try {
        if (!accounts.username()) {
          await accounts.restore();
          initializeTools();
        }
        if (memberCanEdit()) {
          if (editable) return editable.refresh();
          const transport = {
            canEdit:()=>signedIn() && memberCanEdit(),
            async read() {
              const {board,revision} = await accounts.readEditableBoard();
              if (!Number.isSafeInteger(revision) || revision < 0) throw new Error("Invalid calendar revision.");
              return {value:board ?? window.RidePublicBoard.fromState({
                workouts:[],activities:[],wellness:[],settings:{ftp:null},nutrition:{days:{}}
              }), sha:revision};
            },
            async write(revision,doc) {
              const saved = await accounts.writeBoard(revision,doc);
              if (!Number.isSafeInteger(saved.revision) || saved.revision <= revision) throw new Error("Calendar save was not confirmed.");
              return saved.revision;
            }
          };
          editable = window.RidePublicBoard.create({editor:transport,onData:applyPublicData,onStatus:showBoardStatus});
          board = editable;
          return editable.init();
        }
        const result = await accounts.readBoard();
        if (!signedIn()) return;
        if (!result || !Object.hasOwn(result, "board")) throw new Error("Your calendar response was incomplete.");
        const next = result.board === null ? {workouts:[],activities:[],wellness:[],settings:{ftp:null},nutrition:{days:{}}}
          : window.RidePublicBoard.toState(result.board);
        Object.assign(state,next);
        visibleActivities = accounts.readOnlyOwner() && result.history?.version === 1 && Array.isArray(result.history.activities)
          ? mergeHistoricalActivities(state.activities, result.history.activities) : state.activities;
        boardLoaded = true;
        render();
        showBoardStatus({state:"ready",message:result.board === null ?
          "Waiting for your first training sync. Manage connections in your account." : "Your training dashboard is up to date."});
      } catch (error) {
        render();
        const message=error.message || "Your private dashboard could not load.";
        if (signedIn()) showBoardStatus({state:"error",message});
        else landingMessage(message);
      } finally { loading = false; }
    }
    window.addEventListener("focus",refresh);
    window.addEventListener("online",refresh);
    document.addEventListener("visibilitychange",refresh);
    window.setInterval(refresh,60000);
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
      accounts = window.SwitchbackAccounts.create({...api,onSessionEnd:lockWorkspace,
        signInOwner:(token,code)=>editor.signIn(token,code),refreshBoard:()=>board?.refresh()});
      if (memberSession()) {
        landingMessage("Opening your private dashboard.");
        board = openMemberBoard();
        await board.refresh();
        return;
      }
      editor = window.RidePublicEditor.create({...api,onStatus:onEditorStatus,hasDraft:()=>Boolean(board?.status().dirty)});
      editor.init();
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
