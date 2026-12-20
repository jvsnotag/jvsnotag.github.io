/* Switchback's local calendar. Workout proposals and recorded activities stay separate. */
(() => {
  "use strict";

  const P = window.RidePlanner;
  const D = window.RideData;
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
  const riderZone = () => state.settings.timeZoneMode === "fixed" ? state.settings.timeZone : P.clock.detectZone();
  const trainingDate = () => P.clock.day(Date.now(),riderZone());
  let today = trainingDate();
  let lastDeviceZone = "";
  const sectionTabs = new Map([
    ["health-restingHR","health"], ["health-hrv","health"], ["health-sleepMinutes","health"],
    ["power-ftp","power"], ["power-vo2","power"], ["readiness-load","readiness"],
    ["readiness-status","readiness"], ["activity-list","activities"], ["smart-open","settings"], ["garmin-delivery","settings"],
    ["help-start","help"], ["help-connections","help"], ["help-planning","help"], ["help-about","help"]
  ]);
  const analysisViews = new Set(["activities","compare","totals","best-efforts"]);
  const cyclingReports = {
    cycling:"SwitchbackCycling", "cycling-profile":"CyclingProfile", "plan-progress":"SwitchbackProgress",
    season:"RideSeason", equipment:"RideEquipment", "ride-data":"CyclingData",
    "weekly-stats":"RideWeeks", "cycling-load":"RideCyclingLoad", "cycling-records":"RideCyclingRecords"
  };
  const cyclingViews = new Set(Object.keys(cyclingReports));
  const dataViews = new Set(["home","power","health",...analysisViews]);
  const pagePaths = {admin:"admin",calendar:"calendar",workouts:"workouts",plans:"training-plans",account:"account",settings:"settings",
    ...Object.fromEntries([...cyclingViews].map(key=>[key,key])),
    home:"overview",activities:"activities",compare:"compare",totals:"totals","best-efforts":"best-efforts",power:"power",readiness:"readiness",health:"health",help:"help"};
  const pageTitles = {admin:"Admin",calendar:"Training calendar",readiness:"Readiness",workouts:"Workouts",plans:"Training Plans",account:"Account",settings:"Settings",help:"Help"};
  const pages = new Map(Object.entries(pagePaths).map(([page,path])=>[path,page]));
  const addressSection = () => (location.hash || "").slice(1);
  let pendingSection=sectionTabs.has(addressSection()) ? addressSection() : "";
  let view = sectionTabs.get(addressSection()) || pages.get(addressSection()) || "calendar";
  let manualAction="", manualMessage="", manualSource="", manualState="";
  let sessionGeneration=0;
  let accountPageController, adminController;
  let settingsLoaded=false;
  let period = "month";
  let listRange = "month";
  const rangeMode = () => period === "list" ? listRange : period;
  let selected = today;
  let selectedPlanId = "";
  let undoMove = null;
  let notificationTimer;
  let dragId = "";
  let savedWorkouts = state.workouts, savedActivities = state.activities;
  let devicesReady = false;
  let accounts, board;
  let boardLoaded = false, boardWritable = false, locked = false;
  const memberSession = () => accounts?.hasSession() === true;
  const signedIn = () => !locked && (!hosted || Boolean(accounts?.username()));
  const canEdit = () => signedIn() && (!hosted || ((officialSite || accounts?.isDemo()) && boardLoaded && boardWritable));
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
  // Keep transient measurements local to this calendar. Move previews and
  // draft plans can reuse workout IDs, but must never overwrite live reasons.
  let workoutEvidence=new WeakMap();
  function replan(workouts, options = {}) {
    const live=workouts===state.workouts && !Object.keys(options).length;
    if (live) workoutEvidence=new WeakMap();
    return window.RideAdaptive.replan(workouts,{
      explanations:live ? workoutEvidence : undefined,
      pacerAdvisor:live ? window.RideRoboPacer?.assess : undefined,
      ...window.RideAdaptive.defaults, plan:state.settings.plan, plans:state.settings.plans,
      weeklyHours:state.settings.plans?.length ? undefined : state.settings.plan?.weeklyHours,
      ...state.settings.adaptive, ...options,
      today, timeZone:riderZone(), activities:state.activities, wellness:state.wellness, ftp:state.settings.ftp, rideReviews:state.settings.rideReviews
    });
  }
  function save(allowRecovery = false) {
    if (hosted && !canEdit()) return false;
    updateTrainingDay();
    const beforeReplan = state.workouts;
    state.workouts = replan(state.workouts).workouts;
    if (!(hosted ? savePublic() : persist(allowRecovery === true))) {
      state.workouts = beforeReplan;
      return false;
    }
    if (hosted) return true;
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
  let profileRequest;
  function stopProfileRequest() {
    profileRequest?.abort();
    profileRequest=undefined;
  }
  $("#dialog").addEventListener("close",()=>{
    if (!$("#dialog").open) stopProfileRequest();
  });
  function modal(html) {
    stopProfileRequest();
    const d = $("#dialog");
    const content = $("#dialog-content");
    content.innerHTML = html;
    const heading = content.querySelector(".dialog-head");
    const frame = heading.parentElement;
    frame.classList.add("dialog-frame");
    let body = heading.nextElementSibling;
    if (!body?.matches(".dialog-body") || body.nextElementSibling) {
      body = document.createElement("div");
      body.className = "dialog-body";
      while (heading.nextSibling) body.append(heading.nextSibling);
      frame.append(body);
    }
    body.classList.add("dialog-main");
    const actions = body.querySelector(":scope > .dialog-actions");
    const scroll = document.createElement("div");
    scroll.className = "dialog-scroll";
    for (const node of [...body.childNodes]) {
      if (node !== actions) scroll.append(node);
    }
    body.prepend(scroll);
    if (!d.open) d.showModal();
    else {
      // Replacing a dialog step removes the focused control without re-running
      // showModal's native focus handling. Keep keyboard focus in the new step.
      const initial=content.querySelector("[autofocus]") || heading.querySelector("h2");
      if (initial?.matches("h2")) initial.tabIndex=-1;
      initial?.focus({preventScroll:true});
    }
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
    updateTrainingDay();
    state.workouts=replan(state.workouts).workouts;
    savedWorkouts=state.workouts;
    savedActivities=state.activities;
    undoMove=null;
    render();
    if(devicesReady && (planChanged || activityChanged)) window.RideDevices.refreshFolder();
  }
  function modalHead(kicker,title,workoutType) {
    // Keep the power prescription together when a narrow title wraps.
    const name=workoutType?escape(title).replace(/ · (\d+(?:[–-]\d+)? W)$/,' <span>$1</span>'):escape(title);
    const heading='<h2 id="dialog-title">'+name+'</h2>';
    const content=workoutType?'<div class="ride-heading"><span class="focus-type" data-type="'+escape(workoutType)+'">'+
      escape(typeNames[workoutType]||workoutType)+'</span>'+heading+'</div><p class="ride-subtitle">'+
      kicker.map(item=>'<span>'+escape(item)+'</span>').join(" ")+'</p>':
      '<div class="eyebrow">'+escape(kicker)+'</div>'+heading;
    return '<div class="dialog-head"><div>'+content+'</div><button class="icon-button" type="button" data-close aria-label="Close dialog">'+icon("x")+'</button></div>';
  }
  function notice(text) { return '<p class="notice" role="status">'+escape(text)+'</p>'; }
  function sum(rows,get) { return rows.reduce((total,row) => total+(Number(get(row))||0),0); }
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

  function refreshRecords() {
    const base=mergeHistoricalActivities(state.activities,historicalActivities);
    if (!riderReports.rides?.length) {visibleActivities=base;return;}
    const ids=new Set(base.map(a=>a.id));
    // Older Garmin lists and activity details used different energy units.
    // Wait for the next verified reading before showing a value in kcal.
    const archived=riderReports.rides.map(row=>{
      if (row.caloriesConsumed==null || row.garminEnergyUnit==="kcal") return row;
      const {caloriesConsumed,...verified}=row;
      return verified;
    });
    visibleActivities=D.merge({activities:base},{activities:archived}).activities.map(row=>{
      // Display records keep the board ID used for matching and opening a workout.
      const id=row.aliases?.find(alias=>ids.has(alias));
      return !ids.has(row.id) && id ? {...row,id,aliases:[row.id,...row.aliases.filter(a=>a!==id)]} : row;
    });
  }

  const importedRecordings=new Map(), garminDetails=new Map();
  function garminFor(row) {
    if (!memberSession() || accounts.isDemo() || locked || !riderReports.rides?.length) return;
    const keys=recordingKeys(row);
    const saved=riderReports.rides.find(r=>keys.includes(r.id) && /^garmin-\d+$/.test(r.id));
    if (saved) return {id:saved.id,loaded:garminDetails.has(saved.id)};
  }
  async function requestGarminRide(row) {
    const ref=garminFor(row), generation=sessionGeneration;
    if (!ref) return "unmatched";
    if (ref.loaded) return "ok";
    const result=await accounts.garminRide(ref.id);
    if (generation!==sessionGeneration || locked) return "unavailable";
    if (result.status!=="ok") return result.status;
    if(result.activity?.id!==ref.id) return "unmatched";
    garminDetails.set(ref.id,result.activity);
    return "ok";
  }
  function addGarminDetails(row) {
    const id=recordingKeys(row).find(key=>garminDetails.has(key));
    if (!id) return row;
    const {id:ignored,...values}=garminDetails.get(id);
    const merged={...row,...values,garminDetailsLoaded:true};
    for (const key of ["powerPeaks","fastestSplitSeconds"]) {
      if (values[key]) merged[key]={...row[key],...values[key]};
    }
    return merged;
  }
  const recordingKeys=row=>[row.id,...(row.aliases || [])].map(String);
  function importedFor(row) {
    for (const key of recordingKeys(row)) if (importedRecordings.has(key)) return importedRecordings.get(key);
  }
  async function importRecording(activity,file) {
    const generation=sessionGeneration;
    const detail=await window.RideRecordingImport.read(file,activity);
    if (generation!==sessionGeneration || !signedIn()) throw new Error("Sign in again to open the recording.");
    const ftp=detail.ftp || activity.ftp || state.settings.ftp;
    const {status,source,streams,intervals,segments,...fileSummary}=detail;
    for (const field of ["hrZoneLimits","powerZoneLimits","thresholdHR","restingHR","athleteMaxHR"]) {
      if (field.endsWith("ZoneLimits") && detail[field.replace("Limits","Seconds")]) continue;
      if (detail[field]==null && activity[field]!=null) detail[field]=activity[field];
    }
    const summary={...window.RideAnalysis.summarizeRecording(detail,{ftp}),...fileSummary,recordingSource:source};
    if (summary.timerSeconds>0) summary.minutes=summary.timerSeconds/60;
    if (summary.movingSeconds>0) summary.movingMinutes=summary.movingSeconds/60;
    if (summary.np>0 && summary.ftp>0) summary.intensityFactor??=summary.np/summary.ftp;
    if (summary.tss!=null) summary.tssSource=source;
    for (const key of ["powerPeaks","hrPeaks"]) {
      if (summary[key]) summary[key]={...activity[key],...summary[key]};
    }
    Object.assign(detail,summary);
    importedRecordings.delete(String(activity.id));
    let samples=detail.streams.time.length;
    for (const entry of importedRecordings.values()) samples+=entry.detail.streams.time.length;
    while (importedRecordings.size && (samples>500000 || importedRecordings.size>=12)) {
      const key=importedRecordings.keys().next().value;
      samples-=importedRecordings.get(key).detail.streams.time.length;
      importedRecordings.delete(key);
    }
    importedRecordings.set(String(activity.id),{summary,detail,activity});
    return detail;
  }
  function localRecording(row,entry) {
    const merged={...row,...entry.summary,detail:entry.detail};
    for (const zone of ["hr","power"]) {
      if (entry.summary[zone+"ZoneSeconds"] && !entry.detail[zone+"ZoneLimits"]) delete merged[zone+"ZoneLimits"];
    }
    return merged;
  }
  function recordsForView() {
    let rows = officialSite ? visibleActivities : state.activities;
    if (garminDetails.size) rows=rows.map(addGarminDetails);
    if (importedRecordings.size) {
      const used=new Set();
      rows=rows.map(row=>{
        const entry=importedFor(row);
        if (!entry) return row;
        used.add(entry);
        return localRecording(row,entry);
      });
      for (const entry of importedRecordings.values()) if (!used.has(entry)) rows.push(localRecording(entry.activity,entry));
    }
    rows=rows.map(row=>window.RideAdaptive.inTimeZone(row,riderZone()));
    return window.RideLogs?.applyMetadata && state.settings.activityMetadata?.length
      ? window.RideLogs.applyMetadata(rows,state.settings) : rows;
  }


  function canMove(w, matches) {
    return canEdit() && P.canReschedule(w,today,matches || (w?.plannedRide ? plannedMatches() : undefined));
  }
  function rideTypeLabel(w) {
    return P.rideTypes[w.plannedRide?.kind]?.label || typeNames[w.type] || w.type;
  }
  const replaced = w => w.followUp?.choice === "replace";
  const workoutTitle = w => window.RideWorkoutLibrary.displayTitle(w);
  function prescription(w) {
    const figures = w.type === "rest" ? "Rest" : duration(w.minutes)+" · "+number(P.stress(w),1)+" TSS";
    return workoutTitle(w)+" ("+figures+")";
  }
  function canRestoreWorkout(w) {
    return canMove(w) && !w.plannedRide && w.estimated!==false && w.type!=="strength";
  }
  function adaptationDetails(w,explained) {
    const versions=window.RideAdaptive.workoutVersions(w);
    if (!versions.length && !w.adaptive) return "";
    const detail=w.adaptive && !explained ? '<p>'+escape(w.adaptive.reason)+'</p>' : "";
    const canRestore=canRestoreWorkout(w);
    const entries=versions.map(({dose,adaptive},index)=>{
      const original=dose===w.adaptive?.base;
      const label=adaptive?"Adapted version":original?"Original workout":"Earlier version";
      const action=canRestore ? '<button type="button" class="button" data-restore-workout="'+escape(w.id)+
        '" data-version-index="'+index+'" data-version-key="'+escape(JSON.stringify(dose))+'">'+
        (adaptive?"Use adapted version":original?"Restore original workout":"Restore this version")+'</button>' : "";
      return '<li><strong>'+label+'</strong><p>'+escape(prescription(dose))+'</p>'+
        (adaptive?'<p>'+escape(adaptive.reason)+'</p>':"")+action+'</li>';
    }).join("");
    return '<section class="adaptation-note"><strong>Current prescription · '+escape(prescription(w))+'</strong>'+
      detail+(entries?'<details open><summary>Workout history</summary><ul class="workout-history">'+entries+'</ul></details>':"")+
      (entries && canRestore?'<p>Choosing a version keeps it in place until you allow automatic changes again.</p>':"")+'</section>';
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
  function difficulty(w) {
    if (w.type==="rest" || !w.minutes) return "Rest";
    const intensity=w.ifactor || (w.tss>0 && Math.sqrt(w.tss/(w.minutes/60*100)));
    if (!intensity) return "Unrated";
    const stress=w.tss ?? w.minutes/60*100*intensity**2;
    if (intensity>=1.05 || stress>=250) return "Maximal";
    if (intensity>=.95 || stress>=150) return "Very hard";
    if (intensity>=.82 || stress>=95) return "Hard";
    return intensity>=.68 || stress>=55 ? "Moderate" : "Easy";
  }
  function planCard(w, detailed, matches, showStatus=period==="list") {
    const mini=window.RideProfile?.plannedMini(w) || "";
    const movable=canMove(w,matches), t=typeNames[w.type]?w.type:"endurance";
    const label=(w.plannedRide ? timeLabel(w.plannedRide.startTime)+" · " : "") + (workoutTitle(w) || typeNames[t]), recorded=replaced(w)?"Replaced by recorded ride":w.done?"Completed":"Planned";
    const status=replaced(w)?"Replaced by recorded ride":w.pinned?"Pinned":w.adaptive?"Adapted":"";
    const marker=status?'<span class="adaptation-marker">'+escape(status)+'</span>':"";
    if (detailed) {
      const metrics = t==="rest" ? "" : weekMetrics([
        ["Duration",duration(w.minutes)], ["Est. stress",number(P.stress(w),1)+" TSS"],
        ["Intensity",w.ifactor>0 ? number(w.ifactor,2)+" IF" : null],
        ["Est. normalized power",w.ifactor>0 && state.settings.ftp>0 && t!=="strength" ?
          number(w.ifactor*state.settings.ftp)+" W" : null]
      ]);
      const evidence=workoutEvidence.get(w);
      const advice=evidence?.pacing && window.RideRoboPacer.recommendation(state,w,today,evidence);
      const hint=advice?.mode==="steady" ? "Zwift option · "+advice.name+"." :
        advice?.mode==="guide" ? "Zwift pacing · "+advice.groups.map(g=>g.name).join(" / ")+"." : "";
      const note = [hint,w.notes,w.adaptive?.reason].filter(Boolean).join(" ");
      return '<button class="workout'+(w.done?' is-done':'')+'" type="button" data-workout="'+escape(w.id)+
        '" data-type="'+t+'" draggable="'+movable+'"><span class="week-workout-heading"><span class="workout-title">'+
        escape(label)+'</span><span class="workout-meta">'+escape([recorded,rideTypeLabel(w),t!=="rest"?difficulty(w):"",status].filter(Boolean).join(" · "))+
        '</span></span>'+mini+metrics+(note?'<span class="week-workout-note">'+escape(note)+'</span>':'')+'</button>';
    }
    const summary = t==="rest" ? "" : [w.plannedRide?.kind && rideTypeLabel(w),duration(w.minutes),number(P.stress(w))+" TSS"].filter(Boolean).join(" · ");
    const meta=[showStatus && recorded,summary].filter(Boolean).join(" · ");
    return '<button class="workout'+(w.done?' is-done':'')+'" type="button" data-workout="'+escape(w.id)+'" data-type="'+t+'" draggable="'+movable+'" aria-label="'+escape([recorded,label,weekday(w.date),meta].filter(Boolean).join(", "))+'"><span class="workout-title">'+(t==="rest"?icon("leaf"):"")+escape(label)+'</span>'+marker+(meta?'<span class="workout-meta">'+escape(meta)+'</span>':'')+mini+'</button>';
  }
  function actualCard(a, planned, startTime, detailed, showStatus=period==="list") {
    const mini=window.RideProfile?.recordedMini(a) || "";
    const estimated = /estimat|reconstruct/i.test(a.tssSource || "");
    if (detailed) {
      const time = startTime || window.RideAdaptive.recordedRideStart(a)?.time;
      const context = ["Recorded",time && timeLabel(time)+" "+P.clock.label(riderZone()),a.source].filter(Boolean).join(" · ");
      const metrics = weekMetrics([
        ["Duration",known(a.minutes)?duration(a.minutes):null],
        ["Distance",known(a.km)?number(a.km*0.621371,1)+" mi":null],
        [estimated?"Est. training stress":"Training stress",known(a.tss)?number(a.tss,1)+" TSS":null],
        ["Avg. HR",a.avgHR>0?number(a.avgHR)+" bpm":null],
        ["Avg. power",known(a.avgPower)?number(a.avgPower)+" W":null],
        ["Normalized power",known(a.np)?number(a.np)+" W":null],
        ["Energy",known(a.kcal)?number(a.kcal)+" kcal":null]
      ]);
      return '<button class="workout is-done" data-type="activity" type="button" data-activity="'+escape(a.id)+
        '"><span class="week-workout-heading"><span class="workout-title">'+icon("check")+escape(planned?.title || a.title)+
        '</span><span class="workout-meta">'+escape(context)+'</span></span>'+mini+metrics+'</button>';
    }
    const label = planned ? timeLabel(startTime) + " · " + planned.title : a.title;
    const summary = [showStatus && "Recorded",showStatus && !planned && startTime && timeLabel(startTime),
      duration(a.minutes),known(a.tss) && number(a.tss)+(estimated?" est. TSS":" TSS")].filter(Boolean).join(" · ");
    return '<button class="workout is-done" data-type="activity" type="button" data-activity="'+escape(a.id)+'" aria-label="'+escape("Recorded: "+label+", "+duration(a.minutes))+'"><span class="workout-title">'+icon("check")+escape(label)+'</span><span class="workout-meta">'+escape(summary)+'</span>'+mini+'</button>';
  }

  function dayRecovery(row) {
    if (!row) return "";
    const items=[[row.sleepMinutes>0,"Sleep",()=>duration(row.sleepMinutes)],
      [row.restingHR>0,"Resting HR",()=>number(row.restingHR)+" bpm"],[row.hrv>0,"HRV",()=>number(row.hrv)+" ms"],
      [row.weightKg>0,"Weight",()=>number(row.weightKg*2.20462,1)+" lb"]];
    const values=items.filter(([has])=>has).map(([,name,format])=>'<div><dt>'+name+'</dt><dd>'+format()+'</dd></div>').join("");
    return values?'<dl class="calendar-day-readings" aria-label="Recovery readings">'+values+'</dl>':"";
  }
  function weekLoadChart(days) {
    const largest=Math.max(1,...days.map(d=>Math.max(d.recorded,d.planned)));
    if (!days.some(d=>d.planned>0 || d.recorded>0)) return "";
    const bars=days.map(d=>{
      const recorded=d.date<=today;
      const label=weekday(d.date)+' · '+(recorded?number(d.recorded)+' recorded TSS · ':'')+number(d.planned)+' planned TSS';
      return '<li title="'+escape(label)+'" aria-label="'+escape(label)+'"><span class="week-load-values" aria-hidden="true">'+
        '<i class="week-load-plan" style="height:'+d.planned/largest*100+'%"></i>'+
        (recorded?'<i class="week-load-recorded" style="height:'+d.recorded/largest*100+'%"></i>':'')+
        '</span><small aria-hidden="true">'+escape(fmt(d.date,{weekday:"short"}))+'</small></li>';
    }).join("");
    return '<figure class="week-load-chart"><figcaption><strong>Daily training stress</strong><span>Planned</span><span>Recorded</span></figcaption>'+
      '<ol>'+bars+'</ol></figure>';
  }
  const zoneRequests = new Map();
  let calendarZoneWeeks = new Map();
  function zoneClock(seconds) {
    const rounded=Math.round(seconds);
    const hours=Math.floor(rounded/3600), minutes=Math.floor(rounded/60)%60, remainder=rounded%60;
    return [hours && hours+"h",minutes && minutes+"m",remainder && remainder+"s"].filter(Boolean).join(" ") || "0s";
  }
  function zoneChart(title,data,eligible,planned=false) {
    const total=sum(data.seconds,value=>value);
    const row=(label,seconds,denominator,color)=>{
      const share=denominator ? Math.min(100,seconds/denominator*100) : 0;
      const percent=share>0 && share<.1 ? "<0.1" : number(share,1);
      return '<li><b>'+label+'</b><span class="zone-track" aria-hidden="true"><i class="'+color+'" style="width:'+share+'%"></i></span>'+
        '<span class="zone-time">'+zoneClock(seconds)+'</span><small>'+escape(percent)+'%</small></li>';
    };
    if (!total) return '<section><h4>'+title+'</h4><p class="zone-note">'+(planned?'No scheduled time with power targets.':'No recorded power zone time yet.')+'</p></section>';
    const sweetNote=data.ssCount < data.count ? ' Uses '+data.ssCount+' of '+data.count+' rides with sweet-spot data.' : '';
    const numbered=data.seconds.map((value,i)=>row("Z"+(i+1),value,total,"tt-z"+(i+1))).join("");
    const bands=data.bands.map((value,i)=>row("S"+(i+1),value,total,["tt-z2","tt-z4","tt-z5"][i])).join("");
    return '<section><h4>'+title+'</h4><p class="zone-note">'+zoneClock(total)+' · '+data.count+' of '+eligible+
      (planned?' scheduled sessions':' recorded rides')+'</p><ul class="zone-bars" aria-label="Power zones">'+numbered+
      (data.ssCount ? row("SS",data.ss,data.ssTotal,"tt-z4") : '')+'</ul>'+
      '<ul class="zone-bars zone-bands" aria-label="Three-zone distribution">'+bands+'</ul>'+
      (data.ssCount?'<p class="zone-note">Sweet spot'+(planned?' (84–97% FTP)':'')+' overlaps the numbered zones.'+sweetNote+'</p>':'')+'</section>';
  }
  function weekZones(start,records,workouts,matches) {
    const rides=records.filter(window.RidePerformance.isCycling);
    const upcoming=workouts.filter(w=>w.date>=today && w.minutes>0 && !w.done && w.type!=="rest" &&
      !replaced(w) && !matches.has(w.id) && !/^(run|walk|swim|strength)$/.test(w.plannedRide?.kind || w.type));
    if (!rides.length && !upcoming.length) return null;
    const targets=upcoming.flatMap(w=>{
      if (w.plannedRide || !window.RideWorkoutStudio) return [];
      try {
        const powerZoneSeconds=window.RideWorkoutStudio.workoutZoneTimes(w);
        return powerZoneSeconds ? [{powerZoneSeconds}] : [];
      } catch {return [];}
    });
    const groups=window.TrainingTotals?.powerZoneGroups;
    if (!groups) return null;
    return {
      start,rides,
      recorded:zoneChart("Recorded",groups(rides),rides.length),
      planned:upcoming.length ? zoneChart("Planned",groups(targets),upcoming.length,true) : ""
    };
  }
  function zoneButton(week) {
    if (!week) return "";
    const range=short(week.start)+" – "+short(P.addDays(week.start,6));
    return '<button type="button" class="icon-button calendar-zone-button" data-zone-week="'+week.start+
      '" aria-haspopup="dialog" aria-label="'+escape("Power zones, "+range)+'" title="Power zones">'+icon("chart")+'</button>';
  }
  function openCalendarZones(week) {
    if (!week) return;
    const through=P.addDays(week.start,6);
    const range=short(week.start)+" – "+short(through);
    modal(modalHead(range,"Power zones")+'<div class="dialog-body"><div class="zone-panels">'+
      (week.rides.length?'<div data-zone-recorded>'+week.recorded+'</div>':'')+week.planned+'</div></div>');
    const recorded=$("#dialog-content [data-zone-recorded]");
    if (recorded) fillRecordedZones(week,recorded);
  }
  async function fillRecordedZones(week,recorded) {
    if (!week.rides.length || !memberSession() || accounts.isDemo() || !window.RideTelemetry ||
        recorded.dataset.zoneLoad) return;
    recorded.dataset.zoneLoad="loading";
    const generation=sessionGeneration, zone=riderZone();
    const through=P.addDays(week.start,6);
    const end=through<today?through:today;
    const key=zone+"/"+week.start+"/"+end;
    let request=zoneRequests.get(key);
    if (!request) {
      request=api.activitySummaries(week.start,end).finally(()=>{
        if (zoneRequests.get(key)===request) zoneRequests.delete(key);
      });
      zoneRequests.set(key,request);
    }
    const active=()=>recorded.isConnected && generation===sessionGeneration &&
      view==="calendar" && zone===riderZone();
    const unavailable='<p class="zone-note" data-zone-error>Intervals.icu is unavailable. Reopen to retry.</p>';
    recorded.querySelector("[data-zone-error]")?.remove();
    recorded.setAttribute("aria-busy","true");
    try {
      const result=await request;
      if (!active()) return;
      const provider=(result.activities || []).filter(row=>row.powerZoneSeconds);
      const rows=window.RideTelemetry.mergeActivities(week.rides,provider,{matchedOnly:true,preferPowerZones:true});
      if (rows.length) recorded.innerHTML=zoneChart("Recorded",window.TrainingTotals.powerZoneGroups(rows),week.rides.length);
      if (result.status==="unavailable") recorded.insertAdjacentHTML("beforeend",unavailable);
      else if (result.status==="partial") recorded.insertAdjacentHTML("beforeend",
        '<p class="zone-note" data-zone-error>Some Intervals.icu readings are missing. Totals use available recordings. Reopen to retry.</p>');
      else recorded.dataset.zoneLoad="done";
    } catch {
      if (active()) recorded.insertAdjacentHTML("beforeend",unavailable);
    } finally {
      if (recorded.dataset.zoneLoad==="loading") delete recorded.dataset.zoneLoad;
      recorded.removeAttribute("aria-busy");
    }
  }

  function weekSummary(records,plans,totals,history,days,zones) {
    const minutes=sum(records,r=>r.minutes), target=sum(plans,w=>w.minutes);
    const range=duration(minutes)+(target>0?" of "+duration(target):"");
    const percent=target>0?number(100*minutes/target)+"% of planned time":totals.hasPlan?"Rest scheduled":"No time target";
    const stressNote=totals.hasPlan?number(totals.goal)+" TSS goal":"No stress target";
    const metric=(label,value,note="")=>'<div><dt>'+escape(label)+'</dt><dd>'+escape(value)+(note?'<small>'+escape(note)+'</small>':'')+'</dd></div>';
    const coverage=(label,field,scale,unit,digits=0)=>{
      const rows=records.filter(r=>known(r[field]) && r[field]>=0);
      return rows.length?metric(label,number(sum(rows,r=>r[field])*scale,digits)+" "+unit,rows.length<records.length?rows.length+" of "+records.length+" sessions":""):"";
    };
    const rides=records.filter(window.RidePerformance.isCycling);
    const latest=history.at(-1), prior=latest && history.find(d=>d.date===P.addDays(latest.date,-7));
    const extra=coverage("Distance","km",.621371,"mi",1)+coverage("Climbing","ascent",3.28084,"ft")+coverage("Energy","kcal",1,"kcal");
    const model=latest?'<h4>'+(latest.projected?'Projected load balance':'Load balance')+' · '+escape(short(latest.date))+'</h4><dl class="week-details-grid">'+
      metric("Fitness",number(latest.fitness,1))+metric("Fatigue",number(latest.fatigue,1))+metric("Form",number(latest.form,1))+
      (prior?metric("7-day ramp",number(latest.fitness-prior.fitness,1),"Fitness change"):"")+'</dl>':"";
    const details=extra || model?'<details class="week-more"><summary>Week details</summary>'+
      (extra?'<dl class="week-details-grid">'+extra+'</dl>':'')+model+'</details>':"";
    return '<section class="week-overview" aria-label="Week summary"><div class="calendar-week-heading"><h3>Week summary</h3>'+zones+'</div><dl class="week-primary">'+
      metric("Training time",range,percent)+metric("TSS so far",number(totals.completed),stressNote)+
      metric("Recorded sessions",String(records.length),rides.length+(rides.length===1?" ride":" rides"))+'</dl>'+
      (totals.estimated?'<small class="week-estimate">Includes estimated TSS</small>':'')+weekLoadChart(days)+details+'</section>';
  }
  function weekZoneDropdown(week,open) {
    if (!week) return "";
    return '<details class="week-zone-dropdown" data-zone-disclosure="'+week.start+'"'+(open?' open':'')+'>'+
      '<summary>Power zones</summary><div class="zone-panels">'+
      (week.rides.length?'<div data-zone-recorded>'+week.recorded+'</div>':'')+week.planned+'</div></details>';
  }
  function weekTotalsColumn(start, end, totals, zones, compact, zonesOpen) {
    const range = escape(short(start) + " – " + short(end));
    // ISO weeks belong to the calendar year of their Thursday.
    const thursday = P.addDays(start,3);
    const first = thursday.slice(0,4)+"-01-01";
    const week = 1 + Math.floor((Date.parse(thursday)-Date.parse(first))/604800000);
    const entry = (label,minutes,load,estimated=false) =>
      '<div class="week-time"><dt>'+label+'</dt><dd>'+duration(minutes)+'</dd><dd class="week-stress"'+
      (estimated?' title="Includes estimated TSS"><span class="calendar-sr-only">Estimated </span>≈':'>')+
      number(load)+' TSS</dd></div>';
    const progress=totals.goal>0 ? '<progress class="week-progress" aria-label="Recorded TSS toward weekly goal" max="'+
      totals.goal+'" value="'+Math.min(totals.completed,totals.goal)+'"></progress>' : "";
    return '<section class="calendar-week-totals" aria-label="Weekly totals, '+range+'"><div class="calendar-week-heading">'+
      '<button type="button" class="tss-week-link" data-open-week="'+start+'" title="'+range+'" aria-label="View week of '+range+'"><span>Week</span> '+week+' '+icon("chevron-right")+'</button>'+
      (compact?"":zoneButton(zones))+'</div><span class="calendar-week-dates">'+range+'</span><dl>'+
      entry("Recorded",totals.minutes,totals.completed,totals.estimated)+
      (totals.hasPlan?entry("Planned",totals.plannedMinutes,totals.goal):"")+
      '</dl>'+(compact?weekZoneDropdown(zones,zonesOpen):progress)+'</section>';
  }
  function compactWeekStats(totals) {
    const planned=!totals.minutes && !totals.completed && totals.hasPlan;
    const time=planned?totals.plannedMinutes:totals.minutes;
    const stress=planned?totals.goal:totals.completed;
    return '<div class="compact-week-stats">'+(time || stress ?
      '<span>'+(planned?"Planned":"Recorded")+'</span><strong>'+duration(time)+'</strong>'+
      '<span>'+(!planned && totals.estimated?"≈":"")+number(stress)+' TSS</span>' : '—')+'</div>';
  }
  function calendarRows() {
    const {isAwayMarker,isPaused}=window.RideAdaptive;
    const away=new Set(state.workouts.filter(isAwayMarker).map(w=>w.date));
    return state.workouts.filter(w=>!isPaused(w) && (w.type!=="rest" || !away.has(w.date) || isAwayMarker(w)));
  }
  function listSchedule(start,end,activities,recordedStarts,matches,rows) {
    const days=new Map();
    function add(date,card) {
      if (date<start || date>end) return;
      if (!days.has(date)) days.set(date,[]);
      days.get(date).push(card);
    }
    function place(date,time,minutes,card) {
      if (!time) { add(date,{html:card,minutes}); return; }
      const [hour,minute]=time.split(":").map(Number);
      let from=hour*60+minute;
      let remaining=Number.isFinite(minutes) && minutes>0 ? minutes : 0;
      do {
        const span=Math.min(remaining,1440-from);
        add(date,{html:card,from,minutes:span});
        remaining-=span;
        date=P.addDays(date,1);
        from=0;
      } while (remaining>0 && date<=end);
    }
    for (const a of activities) {
      const match=recordedStarts.get(a.id);
      const stamp=window.RideAdaptive.recordedRideStart(a,riderZone());
      place(stamp?.date || a.date,stamp?.time,a.minutes,
        actualCard(a,match?.plan,stamp?.time || "",false));
    }
    for (const w of rows) {
      if (matches.has(w.id) || replaced(w)) continue;
      place(w.date,w.plannedRide?.startTime,w.minutes,planCard(w,false,matches));
    }
    return days;
  }
  function listSessions(cards) {
    if (!cards.length) return '<span class="week-empty">No sessions</span>';
    return cards.slice().sort((a,b)=>(a.from ?? 1440)-(b.from ?? 1440)).map(card=>{
      const width=Number.isFinite(card.minutes) ? Math.max(0,card.minutes)*.2 : 0;
      return '<div class="list-session" style="--session-width:'+width+'rem">'+card.html+'</div>';
    }).join("");
  }
  function listWeek(start,end,days,zones) {
    if (!days) return "";
    const range=escape(short(start)+" – "+short(end));
    return '<section class="calendar-list-week" aria-label="'+range+'">'+
      '<header class="calendar-list-zones"><span>'+range+'</span>'+zones+'</header>'+
      '<div class="calendar-list-days">'+days+'</div></section>';
  }
  function compactMonth(grid) {
    const width=grid.parentElement.clientWidth;
    return width>0 && width<=680;
  }
  function monthMarkers(cards) {
    const dots=cards.slice(0,3).map(card=>'<i data-type="'+escape(card.type)+'"></i>').join("");
    return '<span class="day-markers" aria-hidden="true">'+dots+(cards.length>3?'+':'')+'</span>';
  }
  // The narrow calendar already lists the selected sessions below the dates.
  // Use the same matched, ordered sessions for the wide calendar shortcut.
  function dayShortcut(cards) {
    const date=(selected===today ? "Today · " : "")+weekday(selected);
    const first=cards[0], recorded=cards.filter(card=>card.type==="activity").length;
    let title="No sessions", detail="", action="";
    if (cards.length>1) {
      title=cards.length+" sessions";
      const workouts=cards.length-recorded;
      detail=[recorded && recorded+" recorded", workouts && workouts+(workouts===1?" workout":" workouts")].filter(Boolean).join(" · ");
      action="all";
    } else if (first) {
      const item=first.item;
      title=recorded ? item.title || "Activity" : workoutTitle(item) || typeNames[first.type];
      const status=recorded ? "Recorded" : item.done ? "Completed" : "Planned";
      detail=[status, item.type!=="rest" && known(item.minutes) && duration(item.minutes)].filter(Boolean).join(" · ");
      action="session";
    } else if (canEdit() && selected>=today) {
      detail="Add workout";
      action="add";
    }
    const label='<strong>'+escape(title)+'</strong>'+(detail?'<span>'+escape(detail)+'</span>':"");
    return '<span id="selection-date">'+escape(date)+'</span>'+(action ?
      '<button type="button" data-selection="'+action+'" aria-haspopup="dialog" aria-describedby="selection-date">'+label+icon("chevron-right")+'</button>' :
      '<p>'+label+'</p>');
  }
  function drawCalendar(matches, recordedStarts, activities, forecast) {
    const date=asDate(selected), first=localKey(new Date(date.getFullYear(),date.getMonth(),1));
    const mode=rangeMode();
    const detailed=period==="week";
    const list=period==="list";
    const monthGrid=!detailed && !list;
    const grid=$("#calendar-grid");
    const compact=monthGrid && compactMonth(grid);
    const zoneWeeks=new Map();
    const expandedZones=new Set(Array.from(grid.querySelectorAll("[data-zone-disclosure][open]"),el=>el.dataset.zoneDisclosure));
    const start=mode==="week" ? monday(selected) : monday(first);
    const last=localKey(new Date(date.getFullYear(),date.getMonth()+1,0));
    const end=mode==="week" ? P.addDays(start,6) : P.addDays(monday(last),6);
    const startLabel=start.slice(0,4)===end.slice(0,4) ? short(start) : fmt(start,{month:"short",day:"numeric",year:"numeric"});
    $("#calendar-period-label").textContent=mode==="week" ?
      startLabel+' – '+fmt(end,{month:"short",day:"numeric",year:"numeric"}) : fmt(selected,{month:"long",year:"numeric"});
    const days=Array.from({length:7},(_,i)=>P.addDays(start,i));
    const rows=calendarRows(), plans=byDate(rows),
      acts=byDate(activities, a => recordedStarts.get(a.id)?.date || window.RideAdaptive.recordedRideStart(a)?.date || a.date);
    const wellness=detailed?byDate(api.reportWellness()):new Map();
    const schedule=list ? listSchedule(start,end,activities,recordedStarts,matches,rows) : null;
    const daily=[];
    let weekRows="",selectedSessions="",selectedWeek="",weekCount=0;
    let html=monthGrid?'<div class="weekday calendar-stats-heading">'+(compact?"Week":"Week stats")+'</div>':"";
    if (monthGrid) html+=days.map(d=>'<div class="weekday" aria-label="'+fmt(d,{weekday:"long"})+'">'+fmt(d,{weekday:"short"})+'</div>').join("");
    let weekStart = start;
    let totals;
    for(let d=start;d<=end;d=P.addDays(d,1)){
      if (d === weekStart) totals = {completed:0,goal:0,hasPlan:false,estimated:false,minutes:0,plannedMinutes:0};
      const outside=mode==="month" && (d<first || d>last);
      const wo=plans.get(d)||[], actual=acts.get(d)||[];
      // The prescription stays in the goal when its recording arrives. Only
      // recordings contribute to progress, including rides without a plan.
      totals.hasPlan ||= wo.length > 0;
      const planned=sum(wo,P.stress), recorded=d<=today?sum(actual,a=>window.RideAdaptive.activityLoad(a,state.settings.ftp)):0;
      totals.goal += planned;
      totals.plannedMinutes += sum(wo,w=>w.minutes);
      if (detailed) daily.push({date:d,planned,recorded});
      if (d <= today) {
        totals.completed += recorded;
        totals.minutes += sum(actual,a=>a.minutes);
        totals.estimated ||= actual.some(a => !known(a.tss) || a.tss < 0 || /estimat|reconstruct/i.test(a.tssSource || ""));
      }
      const showCards=!compact || d===selected;
      const cards = list ? [] : actual.map(a => {
        const recorded = recordedStarts.get(a.id);
        const time = recorded?.time || (detailed || compact ? window.RideAdaptive.recordedRideStart(a)?.time : "");
        return {time:time || "", type:"activity", item:a, html:showCards && actualCard(a,recorded?.plan,time,detailed,compact)};
      }).concat(wo.filter(w => !matches.has(w.id) && !replaced(w)).map(w => ({
        time:w.plannedRide?.startTime || "", type:typeNames[w.type]?w.type:"endurance",
        item:w, html:showCards && planCard(w,detailed,matches,compact)
      })));
      cards.sort((a,b) => a.time.localeCompare(b.time));
      if (monthGrid && !compact && d===selected) {
        $("#calendar-selection").innerHTML=dayShortcut(cards);
        $("#calendar-selection").hidden=false;
      }
      const header = list ? '<small>'+escape(fmt(d,{weekday:"short"}))+'</small><strong>'+escape(short(d))+'</strong>' :
        escape(detailed ? weekday(d) : asDate(d).getDate());
      const sessions = list ? listSessions(schedule.get(d) || []) : showCards ? cards.map(card => card.html).join("") : "";
      const sessionList='<div class="week-sessions">'+(sessions || '<span class="week-empty">No sessions</span>')+'</div>';
      const count=monthGrid ? ', '+cards.length+(cards.length===1?' session':' sessions') : '';
      const stack=monthGrid && !compact && cards.length>1 ?
        '<button class="day-stack" type="button" data-day-sessions="'+d+'" aria-haspopup="dialog" aria-label="View all '+
        cards.length+' sessions on '+weekday(d)+'">'+cards.length+'<span> sessions</span></button>' : "";
      if (compact && d===selected) {
        selectedSessions='<section class="selected-sessions" aria-labelledby="selected-day-title">'+
          '<h3 id="selected-day-title">'+fmt(d,{weekday:"long",month:"short",day:"numeric"})+'</h3>'+sessionList+'</section>';
      }
      const dayRow='<div class="day'+(d===today?' is-today':'')+(d===selected?' is-selected':'')+
        '" data-date="'+d+'"><div class="day-head"><button type="button" class="day-number" data-select="'+d+
        '" aria-label="View '+weekday(d)+count+'" aria-pressed="'+(d===selected)+'"'+(d===today?' aria-current="date"':'')+
        (monthGrid?' tabindex="'+(d===selected?0:-1)+'" aria-describedby="calendar-keyboard"':'')+'>'+
        (compact?'<span class="day-value">'+header+'</span>'+monthMarkers(cards):header)+'</button>'+
        (detailed?dayRecovery(wellness.get(d)?.[0]):stack)+'</div>'+
        (compact ? "" : detailed || list ? sessionList : sessions)+'</div>';
      if (monthGrid && outside) weekRows+='<div class="day month-padding" aria-hidden="true"></div>';
      else if (!list || !outside) weekRows+=dayRow;
      if (d === P.addDays(weekStart,6)) {
        weekCount++;
        const dates=Array.from({length:7},(_,i)=>P.addDays(weekStart,i));
        const records=dates.filter(day=>day<=today && (!list || mode!=="month" || day>=first && day<=last)).flatMap(day=>acts.get(day) || []);
        const prescriptions=dates.filter(day=>!list || mode!=="month" || day>=first && day<=last).flatMap(day=>plans.get(day) || []);
        const zones=weekZones(weekStart,records,prescriptions,matches);
        if (zones) zoneWeeks.set(weekStart,zones);
        const power=zoneButton(zones);
        if (compact) {
          html+=compactWeekStats(totals)+weekRows;
          if (selected>=weekStart && selected<=d) selectedWeek=weekTotalsColumn(weekStart,d,totals,zones,true,expandedZones.has(weekStart));
        } else if (list) html+=listWeek(weekStart,d,weekRows,power);
        else html+=(monthGrid?weekTotalsColumn(weekStart,d,totals,zones,false):"")+weekRows;
        weekRows="";
        if (detailed) {
          const through=end<today?end:today;
          const history=window.RidePerformance.fitnessHistory(activities,P.addDays(through,-7),through,state.settings.ftp,window.RideAdaptive);
          if (end>today) {
            history.push(...window.RidePerformance.projectFitness(history.at(-1),forecast.days,today,end,P.addDays(end,-7)));
          }
          html=weekSummary(records,prescriptions,totals,history,daily,power)+html;
        }
        weekStart = P.addDays(d,1);
      }
    }
    if (compact) html+=selectedSessions+selectedWeek;
    const rangeKey=[period,start,end].join(":");
    const rangeChanged=grid.dataset.range!==rangeKey;
    grid.dataset.range=rangeKey;
    if (monthGrid) grid.style.setProperty("--month-weeks",weekCount);
    $("#calendar-view").classList.toggle("month-overview",monthGrid && !compact);
    const toggle=$("#smart-toggle");
    if (rangeChanged || toggle.dataset.date!==selected) toggle.setAttribute("aria-expanded","false");
    toggle.dataset.date=selected;
    grid.classList.toggle("month-grid",monthGrid);
    grid.classList.toggle("compact-month",compact);
    grid.classList.toggle("month-agenda",list);
    grid.classList.toggle("calendar-session-list",list);
    grid.innerHTML=html || (list ? '<p class="calendar-list-empty">No sessions scheduled or recorded this '+mode+'.</p>' : "");
    if (monthGrid && !compact) {
      grid.querySelectorAll(".workout").forEach(card=>{
        card.title=[card.getAttribute("aria-label"),card.querySelector(".adaptation-marker")?.textContent].filter(Boolean).join(" · ");
      });
    }
    grid.classList.toggle("week-view",detailed);
    if (rangeChanged) grid.parentElement.scrollTop=0;
    calendarZoneWeeks=zoneWeeks;
    grid.querySelectorAll("[data-zone-disclosure][open]").forEach(loadWeekZoneDropdown);
    window.RideCalendarWeather?.calendar(grid,{start,end,today,selected});
  }
  function goalEvent(upcomingOnly=false) {
    const races=state.workouts.filter(w=>w.type==="race" && (!upcomingOnly || w.date>=today)).sort((a,b)=>a.date.localeCompare(b.date));
    return races.find(w=>w.date===state.settings.plan?.eventDate) || races.find(w=>w.date>=today) || races.at(-1);
  }
  function renderWorkouts() {
    window.RideWorkoutWorkspace.render($("#workouts-view"),state,{...api,get today(){return today;},
      community:accounts?.username() && !accounts.isDemo() && accounts.username()!=="notag-admin" ? accounts.community : null,
      communityRider:accounts?.username() || "",
      defaultDate:selected<today ? today : selected,formatDate:weekday,rideTypeLabel,timeLabel,plannedMatches});
  }

  const fullPlanDate = date => fmt(date,{month:"short",day:"numeric",year:"numeric"});
  const daysApart = (start,end) => Math.round((Date.parse(end)-Date.parse(start))/86400000);
  const planCalendarLink = (date,label) => '<a href="#calendar" data-nav="calendar" data-plan-week="'+
    escape(date)+'">'+label+'</a>';

  function phaseWeek(row,plan,dailyMax) {
    const n=1+Math.round(daysApart(monday(plan.startDate),row.date)/7);
    const days=Array.from({length:7},(_,index)=>{
      const date=P.addDays(row.date,index);
      const inPlan=date>=plan.startDate && date<=plan.eventDate;
      const load=sum(row.rides.filter(ride=>ride.date===date),P.stress);
      const caption=inPlan ? number(load) : "–";
      const label=weekday(date)+(inPlan ? ", "+number(load)+" planned TSS" : ", outside the plan");
      return '<div class="phase-chart-day" role="listitem" aria-label="'+escape(label)+'">'+
        '<div class="phase-chart-column" aria-hidden="true" style="--bar-height:'+100*load/dailyMax+'%">'+
        '<span>'+escape(caption)+'</span><i></i></div>'+
        '<small aria-hidden="true">'+escape(fmt(date,{weekday:"short"}))+'</small></div>';
    }).join("");
    const sessions=row.rides.map(ride=>{
      const title='<span><strong>'+escape(ride.title)+'</strong><small>'+escape(weekday(ride.date))+
        (ride.adaptive?' · Adapted':'')+'</small></span>';
      const dose='<span>'+escape(duration(ride.minutes))+' · '+number(P.stress(ride))+' TSS</span>';
      return '<li><button type="button" data-workout="'+escape(ride.id)+'" data-type="'+escape(ride.type)+'">'+title+(window.RideProfile?.plannedMini(ride) || "")+dose+'</button></li>';
    }).join("");
    return '<li class="phase-week">'+planCalendarLink(row.date,'<strong>Week '+n+' · '+escape(short(row.date))+
      '</strong><span>'+escape(duration(row.minutes))+' · '+number(row.load)+' TSS '+icon("chevron-right")+'</span>')+
      '<div class="phase-week-detail"><figure class="phase-load"><figcaption>Daily planned load <small>TSS</small></figcaption>'+
      '<div class="phase-chart" role="list" aria-label="Daily planned training stress">'+days+'</div></figure>'+
      (sessions ? '<ul class="phase-sessions" aria-label="Scheduled sessions">'+sessions+'</ul>' :
        '<p class="phase-empty">No training sessions scheduled this week.</p>')+'</div></li>';
  }

  function phaseMetrics(weeks) {
    const sessions=weeks.flatMap(week=>week.rides);
    const totals=new Map();
    for (const ride of sessions) totals.set(ride.type,(totals.get(ride.type) || 0)+ride.minutes);
    const minutes=sum(sessions,ride=>ride.minutes);
    const mix=[...totals].sort((a,b)=>b[1]-a[1]);
    const totalLoad=sum(weeks,week=>week.load);
    return '<div class="phase-metrics"><dl><div><dt>Scheduled time</dt><dd>'+escape(duration(minutes))+
      '</dd></div><div><dt>Planned TSS</dt><dd>'+number(totalLoad)+'</dd></div><div><dt>Sessions</dt><dd>'+sessions.length+'</dd></div></dl>'+
      (mix.length ? '<div class="phase-mix"><strong>Time by workout type</strong><div class="phase-mix-bar" aria-hidden="true">'+
        mix.map(([type,time])=>'<i data-type="'+escape(type)+'" style="flex-grow:'+time+'"></i>').join("")+
        '</div><ul>'+mix.map(([type,time])=>'<li data-type="'+escape(type)+'"><i aria-hidden="true"></i>'+
          escape(typeNames[type] || type)+' <small>'+escape(duration(time))+'</small></li>').join("")+'</ul></div>' : '')+'</div>';
  }

  function planTimeline(weeks,plan,openPhases) {
    if (!weeks.length) return '<p class="plan-empty">No scheduled weeks in this date range.</p>';
    const dailyLoad=new Map();
    for (const week of weeks) for (const ride of week.rides)
      dailyLoad.set(ride.date,(dailyLoad.get(ride.date) || 0)+P.stress(ride));
    const dailyMax=Math.max(1,...dailyLoad.values());
    const phases=[];
    for (const week of weeks) {
      const name=week.phase || "Scheduled";
      const previous=phases.at(-1);
      if (previous && previous.name===name && P.addDays(previous.weeks.at(-1).date,7)===week.date) previous.weeks.push(week);
      else phases.push({name,weeks:[week]});
    }
    return '<ol class="plan-phases">'+phases.map(block=>{
      const first=block.weeks[0].date, last=block.weeks.at(-1).date;
      const start=first<plan.startDate ? plan.startDate : first;
      const end=P.addDays(last,6)>plan.eventDate ? plan.eventDate : P.addDays(last,6);
      const current=today>=start && today<=end;
      const dates=short(start)+' – '+short(end);
      const expanded=openPhases ? openPhases.has(first) : current;
      return '<li><details data-phase-start="'+first+'"'+(expanded?' open':'')+'><summary><strong>'+escape(block.name)+'</strong>'+
        (current?' <span class="plan-this-week">Current phase</span>':'')+
        '<small>'+escape(dates)+'</small></summary><div class="phase-expanded">'+phaseMetrics(block.weeks)+
        '<ul class="phase-week-list">'+block.weeks.map(row=>phaseWeek(row,plan,dailyMax)).join("")+'</ul></div></details></li>';
    }).join("")+'</ol>';
  }

  function planEvents(plan,rows) {
    if (!plan.events.length) return "";
    const events=[...plan.events].sort((a,b)=>a.date.localeCompare(b.date));
    return '<section class="workspace-card"><h3>Plan events</h3><ul class="plan-rows">'+events.map(event=>{
      const ride=rows.find(w=>w.type==="race" && ((w.eventId && w.eventId===event.id) || (w.date===event.date && w.title===event.name)));
      const detail=[fullPlanDate(event.date),ride?.venue,ride?.goalTime].filter(Boolean).join(" · ");
      const label='<span class="event-priority" aria-label="'+escape(event.priority)+' priority">'+escape(event.priority)+'</span>'+
        '<span class="plan-row-text"><strong>'+escape(event.name)+'</strong><small>'+escape(detail)+'</small></span>'+icon("chevron-right");
      return '<li>'+(ride ? '<button type="button" data-workout="'+escape(ride.id)+'">'+label+'</button>' :
        planCalendarLink(event.date,label))+'</li>';
    }).join("")+'</ul></section>';
  }

  function renderPlanSummary() {
    const plans=window.RidePlanBuilder.listPlans(state,today);
    const plan=plans.find(item=>item.id===selectedPlanId) || window.RidePlanBuilder.primaryPlan(plans,today);
    const summary=$("#plan-summary");
    const picker=$("#plan-picker");
    const showPicker=plans.length>1 && Boolean(plan);
    $("#plan-picker-label").hidden=!showPicker;
    if (showPicker) {
      picker.innerHTML=plans.map(item=>{
        const status=item.startDate>today ? "Upcoming" : item.eventDate<today ? "Past" : "Current";
        return '<option value="'+escape(item.id)+'">'+escape(item.name)+' · '+status+'</option>';
      }).join("");
      picker.value=plan.id;
    } else picker.replaceChildren();
    const newButton=canEdit() ? '<button type="button" id="plan-builder-new" class="button" data-plan-mode="new">Build another plan</button>' : "";
    if (!plan) {
      delete summary.dataset.timelinePlan;
      summary.innerHTML='<section class="workspace-card plan-empty-state"><h2>Build your training plan</h2>'+
        '<p>Choose an event or fitness goal, set your riding week, and preview the workouts on your calendar.</p>'+
        (canEdit()?'<button type="button" id="plan-builder-open" class="button primary" data-plan-mode="new">Build a plan</button>':'')+'</section>';
      return;
    }
    const rows=state.workouts.filter(w=>w.date>=plan.startDate && w.date<=plan.eventDate)
      .sort((a,b)=>a.date.localeCompare(b.date) || (a.plannedRide?.startTime || "").localeCompare(b.plannedRide?.startTime || "") ||
        a.id.localeCompare(b.id));
    const planRows=rows.filter(w=>w.planId===plan.id || (/^(plan|builder)-/.test(w.id) && !w.planId));
    const ridesByWeek=new Map();
    for (const row of planRows) {
      if (row.minutes<=0 || row.type==="rest" || replaced(row)) continue;
      const date=monday(row.date);
      if (!ridesByWeek.has(date)) ridesByWeek.set(date,[]);
      ridesByWeek.get(date).push(row);
    }
    const weeks=window.RidePlanBuilder.weekRows(planRows,plan.startDate,plan.eventDate).map(week=>{
      const rides=ridesByWeek.get(week.date) || [];
      return {...week,rides,minutes:sum(rides,row=>row.minutes),load:sum(rides,P.stress)};
    });
    const openPhases=summary.dataset.timelinePlan===plan.id ?
      new Set([...summary.querySelectorAll("[data-phase-start][open]")].map(row=>row.dataset.phaseStart)) : null;
    summary.dataset.timelinePlan=plan.id;
    const weekTotal=1+Math.round(daysApart(monday(plan.startDate),monday(plan.eventDate))/7);
    const weekNumber=1+Math.round(daysApart(monday(plan.startDate),monday(today))/7);
    const scheduled=today<plan.startDate, finished=today>plan.eventDate;
    const reference=scheduled ? plan.startDate : finished ? plan.eventDate : today;
    const week=weeks.find(w=>w.date===monday(reference));
    const progress=scheduled ? 'Starts '+weekday(plan.startDate) : finished ? 'Plan ended' :
      'Week '+weekNumber+' of '+weekTotal;
    const status=scheduled ? "Upcoming plan" : finished ? "Past plan" : "Current plan";
    const weekdays=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
    const days=[1,2,3,4,5,6,0].filter(d=>plan.weekdays.includes(d)).map(d=>weekdays[d]).join(", ");
    const durationLabel=plan.source==="calendar" ? "Typical riding week" : "Weekly availability";
    const goal=plan.mode==="fitness" ? '<div><dt>Training goal</dt><dd>'+escape(window.RidePlanBuilder.goals[plan.goal])+'</dd></div>' : "";
    const schedule='<dl class="plan-at-a-glance">'+goal+'<div><dt>'+durationLabel+'</dt><dd>'+escape(duration(plan.weeklyHours*60))+
      '</dd></div><div><dt>Riding days</dt><dd>'+escape(days)+'</dd></div>'+
      (plan.source==="calendar"?'':'<div><dt>Approach</dt><dd>'+escape(plan.approach)+'</dd></div>')+'</dl>';
    const editButton=canEdit() && !finished ? '<button type="button" id="plan-builder-open" data-plan-mode="edit" data-plan-id="'+
      escape(plan.id)+'" class="button primary">Edit plan</button>' : "";
    const removeButton=editButton ? '<button type="button" data-remove-plan="'+escape(plan.id)+'" class="plan-remove">Remove plan</button>' : "";
    const controls=editButton || newButton ? '<div class="page-actions">'+editButton+newButton+'</div>' : "";
    const matches=plannedMatches();
    const rides=rows.filter(w=>w.date>=today && !w.done && w.type!=="rest" && w.type!=="race" && !replaced(w) && !matches.has(w.id)).slice(0,4);
    const upcoming=rides.length ? '<ul class="plan-rows">'+rides.map(w=>{
      const info=[weekday(w.date),duration(w.minutes),w.adaptive?.reason ? "Adapted" : ""].filter(Boolean).join(" · ");
      return '<li><button type="button" data-workout="'+escape(w.id)+'"><span class="plan-workout-icon" data-type="'+escape(w.type)+'">'+icon("bike")+'</span>'+
        '<span class="plan-row-text"><strong>'+escape(workoutTitle(w))+'</strong><small>'+escape(info)+'</small></span>'+(window.RideProfile?.plannedMini(w) || "")+icon("chevron-right")+'</button></li>';
    }).join("")+'</ul>' : '<p class="plan-empty">No upcoming workouts in this plan window.</p>';
    summary.innerHTML='<section class="workspace-card plan-cover"><div class="plan-cover-head"><div><p class="plan-status">'+
      icon("layers")+status+'</p><h2 id="plan-heading">'+escape(plan.name)+'</h2><p class="plan-dates">'+
      escape(fullPlanDate(plan.startDate))+' – '+escape(fullPlanDate(plan.eventDate))+'</p></div>'+controls+'</div>'+
      '<div class="plan-progress"><strong>'+escape(progress)+'</strong>'+
      (week?.phase ? '<span>'+escape(week.phase)+'</span>' : '')+
      '<progress aria-label="Elapsed plan weeks" value="'+(scheduled?0:finished?weekTotal:weekNumber)+'" max="'+weekTotal+'"></progress></div>'+
      '<div class="plan-cover-footer">'+schedule+removeButton+'</div></section><section class="workspace-card" id="plan-annual"></section><div class="plan-dashboard-grid"><section class="workspace-card"><div class="plan-panel-head"><h3>Upcoming workouts</h3>'+
      planCalendarLink(reference,"View week")+'</div>'+upcoming+'</section>'+planEvents(plan,rows)+'</div>'+
      '<section class="workspace-card plan-timeline"><h3>Phase timeline</h3>'+planTimeline(weeks,plan,openPhases)+'</section>';
    const annual = summary.querySelector?.("#plan-annual");
    if (annual) window.RidePlanBuilder.renderAnnual(annual,state,plan,api);
  }
  function reviewPlanRemoval(planId) {
    if (!canEdit()) return;
    const plan=window.RidePlanBuilder.listPlans(state,today).find(item=>item.id===planId);
    if (!plan || plan.eventDate<today) return;
    const expectedWorkouts=state.workouts, expectedActivities=state.activities, expectedWellness=state.wellness;
    const originalSettings=JSON.stringify(state.settings), originalDate=today;
    let result;
    try { result=window.RidePlanBuilder.removalPreview(state,planId,today); }
    catch (error) { notify(error.message); return; }
    const projected=replan(result.workouts,{...result.settings,weeklyHours:result.settings.plan?.weeklyHours});
    const impact=forecastReview(projected,expectedWorkouts);
    modal(modalHead("Training plans","Remove "+plan.name+"?")+'<div class="dialog-body">'+
      '<p>Removing this plan clears its eligible scheduled workouts and rest days from today onward.</p>'+
      metricRows([["Entries to remove",result.removed],["Past or protected entries kept",result.kept],["Plan events kept",result.eventsKept]])+
      '<p class="muted">Recorded rides, past workouts, and protected sessions stay on your calendar.</p>'+
      (impact ? '<h3 class="adaptation-subtitle">Training impact</h3>'+impact : '')+
      '<div class="dialog-actions"><button type="button" data-close class="button">Cancel</button>'+
      '<button type="button" class="button danger" id="confirm-plan-removal">Remove plan</button></div></div>');
    $("#confirm-plan-removal").onclick=()=>{
      if (!canEdit()) return;
      if (trainingDate()!==originalDate || state.workouts!==expectedWorkouts || state.activities!==expectedActivities ||
          state.wellness!==expectedWellness || JSON.stringify(state.settings)!==originalSettings) {
        close(); notify("Your calendar changed. Review the removal again."); return;
      }
      if (applyPlan({workouts:projected.workouts,settings:result.settings,expectedWorkouts,expectedActivities,expectedWellness})) {
        close(); notify("Plan removed.");
      }
    };
  }
  function clearAccountPage() {
    if (!accountPageController) return;
    accountPageController.abort();
    accountPageController=undefined;
    $("#account-content").textContent="";
  }
  function clearAdminPage() {
    if (!adminController) return;
    adminController.abort();
    adminController=undefined;
    $("#admin-view").textContent="";
  }
  function render() {
    $("#calendar-selection").hidden=true;
    $("#calendar-selection").textContent="";
    $("#landing").hidden = signedIn();
    $("#app-shell").hidden = !signedIn();
    window.RideCalendarWeather?.setRider(signedIn() && !accounts?.isDemo() ? (hosted?"rider-"+accounts.username():"local") : "");
    if (!signedIn()) return;
    const adminOnly = accounts?.isDedicatedAdmin();
    if (view==="account") {
      view="settings";
      window.history?.replaceState(null,"","#settings");
    }
    if ((view==="admin" && !accounts?.canAdmin()) || (adminOnly && !["settings","admin"].includes(view))) {
      view=adminOnly ? "admin" : "calendar";
      pendingSection="";
      window.history?.replaceState(null,"","#"+pagePaths[view]);
    }
    $("#admin-link").hidden=!accounts?.canAdmin();
    const waiting = hosted && !boardLoaded;
    const calendar = view==="calendar";
    const workouts = view==="workouts";
    const data = dataViews.has(view), cycling=cyclingViews.has(view);
    const editing = canEdit();
    const syncVisible=memberSession() && (calendar || (workouts && manualSource==="zwift"));
    const demo=accounts?.isDemo();
    $("#demo-exit").hidden=!demo;
    for (const [id,action] of [["#refresh-garmin","garmin"],["#calendar-push-zwift","zwift"],["#push-zwift","zwift"]]) {
      const button=$(id);
      button.hidden=!memberSession() || demo;
      button.disabled=waiting || Boolean(manualAction);
      button.setAttribute("aria-busy",String(manualAction===action));
    }
    $("#manual-status").dataset.state=manualState;
    $("#manual-status").textContent=manualMessage;
    $("#manual-status").hidden=!syncVisible || !manualMessage;
    $("#workout-sync").hidden=!memberSession() || demo;
    $("#local-account").hidden=hosted;
    $("#rider-preferences").hidden=waiting || adminOnly;
    $("#calendar-actions").hidden=!calendar || waiting;
    $("#calendar-add-actions").hidden=!calendar || !editing;
    document.querySelectorAll(".main-nav [data-nav], #data-nav [data-nav], #cycling-nav [data-nav]").forEach(control=>{
      if (adminOnly && control.closest(".main-nav")) control.hidden=!["settings","admin"].includes(control.dataset.nav);
      const active=control.dataset.workspace==="data" ? data : control.dataset.workspace==="cycling" ? cycling : control.dataset.nav===view;
      control.classList.toggle("active",active);
      if (active) control.setAttribute("aria-current","page");
      else control.removeAttribute("aria-current");
    });
    const reportNames={power:"Power Rankings",health:"Health"};
    $("#reports-label").textContent=reportNames[view] || "More reports";
    $("#page-title").textContent=data ? "Training Data" : cycling ? "Cycling" : pageTitles[view];
    const event=calendar ? goalEvent() : null;
    const subtitle=$("#page-subtitle");
    const calendarPlan=calendar && !waiting ? window.RidePlanBuilder.currentPlan(state,today) : null;
    if (calendarPlan && calendarPlan.eventDate>=today) {
      subtitle.innerHTML='<a href="#training-plans" data-nav="plans" data-plan-id="'+escape(calendarPlan.id)+'">'+
        escape(calendarPlan.name)+'</a> · Through '+escape(fullPlanDate(calendarPlan.eventDate));
    } else subtitle.textContent=event ? event.title+" · "+fullPlanDate(event.date) : "";
    subtitle.hidden=(!calendarPlan || calendarPlan.eventDate<today) && !event;
    $("#calendar-view").hidden=waiting || !calendar;
    $("#workspace").classList.toggle("workspace-calendar",calendar);
    $("#workouts-view").hidden=waiting || !workouts;
    $("#plans-view").hidden=waiting || view!=="plans";
    if ($("#plans-view").hidden) $("#plan-picker-label").hidden=true;
    $("#admin-view").hidden=view!=="admin";
    if (view==="admin" && !adminController) {
      adminController=new AbortController();
      accounts.renderAdmin($("#admin-view"),adminController.signal);
    } else if (view!=="admin") clearAdminPage();
    $("#account-view").hidden=view!=="settings";
    const settingsForm=$("#settings-view");
    settingsForm.hidden=waiting || adminOnly || view!=="settings";
    if (settingsForm.hidden) settingsLoaded=false;
    else {
      if (!settingsLoaded) loadSettingsForm(settingsForm);
      syncSettingsForm(settingsForm,editing);
    }
    $("#data-nav").hidden=waiting || !data;
    $("#cycling-nav").hidden=waiting || !cycling;
    $("#secondary-view").hidden=waiting || (!data && !cycling && view!=="readiness");
    $("#help-view").hidden=view!=="help";
    if (view==="help") renderHelp();
    if (view==="settings" && !waiting && !adminOnly) window.RideCalendarWeather?.settings($("#weather-preferences"));
    if (view==="settings" && memberSession() && !accountPageController) {
      accountPageController=new AbortController();
      accounts.openMember($("#account-content"),accountPageController.signal);
    } else if (view!=="settings") clearAccountPage();
    if (waiting) return;
    if (workouts) renderWorkouts();
    if (view==="plans") renderPlanSummary();
    if(calendar){
      const matches=plannedMatches(), recordedStarts=new Map();
      for (const plan of state.workouts) {
        const activity=matches.get(plan.id);
        if (activity) recordedStarts.set(activity.id,{plan,...window.RideAdaptive.recordedRideStart(activity)});
      }
      const activities=recordsForView().map(row=>window.RideAdaptive.withPowerLoad(row,state.settings.ftp));
      const forecast=replan(state.workouts);
      drawCalendar(matches,recordedStarts,activities,forecast);
      window.RideSmartTraining?.render(today,selected,matches,forecast.days[selected]);
      sizeCalendar();
    }
    else if (cycling) {
      const report = window[cyclingReports[view]];
      const mount=document.createElement("div");
      $("#secondary-view").replaceChildren(mount);
      report.render(mount,{...state,activities:recordsForView()},api);
    }
    else if (analysisViews.has(view)) window.RideLogs.render(view,$("#secondary-view"),{...state, activities:recordsForView()},api);
    else if (view === "health") window.RideLogs.render(view,$("#secondary-view"),state,api);
    else if (view==="settings") window.RideSmartTraining?.renderSummary(today);
    else if (data || view==="readiness") window.RideReports.render(view,$("#secondary-view"),state,recordsForView(),riderReports,api);
    if (pendingSection) {
      const target=document.getElementById(pendingSection);
      if (target) {target.focus();pendingSection="";}
    }
  }
  function renderHelp() {
    const section = addressSection();
    const active = sectionTabs.get(section)==="help" ? section : "help-start";
    document.querySelectorAll(".help-nav [data-section]").forEach(link=>{
      const selected = link.dataset.section===active;
      if (selected) link.setAttribute("aria-current","page");
      else link.removeAttribute("aria-current");
      document.getElementById(link.dataset.section).hidden=!selected;
    });
  }
  function canRateRide(activity) {
    return canEdit() && activity.id && activity.minutes>=1 && window.RideAdaptive.isRecordedRide(activity) &&
      window.RideAdaptive.recordedDay(activity,riderZone())<=today;
  }
  function reviewableRide(activity) {
    return canRateRide(activity) && Math.round(activity.minutes)<=1440;
  }
  function rideReview(activity, timedMatch) {
    const library=window.RideWorkoutLibrary;
    const id=String(activity.id);
    const date=window.RideAdaptive.recordedDay(activity,riderZone());
    const keys=recordingKeys(activity);
    const saved=state.settings.rideReviews?.find(review=>review.activityId===id) ||
      state.settings.rideReviews?.find(review=>keys.includes(review.activityId));
    const otherReviews=()=> (state.settings.rideReviews || []).filter(row=>!keys.includes(row.activityId));
    const candidates=state.workouts.filter(w=>w.date===date &&
      Object.hasOwn(library.reviewFocuses,w.type) && !w.plannedRide && !w.fixed &&
      (!w.followUp || (replaced(w) && keys.some(key=>w.followUp.activityIds.includes(key)))));
    const linked=candidates.find(w=>w.followUp?.choice==="replace") || (candidates.length===1 && !timedMatch ? candidates[0] : null);
    const options=(values,selected)=>Object.entries(values).map(([value,label])=>
      '<option value="'+value+'"'+(selected===value?' selected':'')+'>'+escape(label)+'</option>').join("");
    const openAttr=saved ? " open" : "";
    const summary=saved ? "Ride review · "+library.ratings[saved.rating] : "Review this ride";
    const html='<details class="ride-review"'+openAttr+'><summary>'+escape(summary)+'</summary>'+
      '<form id="ride-review-form"><p>Tell Switchback how the ride went so it can adjust similar workouts.</p>'+
      (linked ? '<p>Calendar workout · <strong>'+escape(linked.title)+'</strong></p>' : '')+
      '<div class="field-grid"><label class="field">Training focus<select name="focus">'+
      options(library.reviewFocuses,saved?.focus || linked?.type || "endurance")+'</select></label>'+
      '<label class="field">What did you do?<select name="outcome">'+options({unstructured:library.outcomes.unstructured,
        completed:library.outcomes.completed,shortened:library.outcomes.shortened},saved?.outcome || "unstructured")+'</select></label>'+
      '<label class="field">How did it feel?<select name="rating" required><option value="">Choose an effort</option>'+
      options(library.ratings,saved?.rating)+'</select></label>'+
      '<label class="field">What affected the ride?<select name="reason"><option value="">Nothing to add</option>'+
      options(library.reasons,saved?.reason)+'</select></label></div>'+
      '<p class="muted">Interval completion is based on your feedback. This activity view uses ride summaries.</p>'+
      '<div class="dialog-actions"><button type="submit" class="button primary">Save ride review</button>'+
      (saved ? '<button type="button" class="button" id="remove-ride-review">Clear review</button>' : '')+'</div>'+
      '<p role="status" id="ride-review-error"></p></form></details>';
    function bind() {
      const form=$("#ride-review-form");
      form.onsubmit=event=>{
        event.preventDefault();
        if (!canEdit() || !window.RideAdaptive.isRecordedRide(activity)) return;
        if (linked && !state.workouts.includes(linked)) {$("#ride-review-error").textContent="The calendar changed. Open this ride again.";return;}
        const {focus,outcome,rating,reason}=Object.fromEntries(new FormData(form));
        let workSeconds, interval;
        if (linked?.type===focus && outcome!=="unstructured") {
          try {
            const recipe=window.RideZwift.templateFromWorkout(linked);
            workSeconds=library.intervalWork(recipe);
            interval=library.reviewedInterval(recipe);
          } catch {
            // Unstructured rides still have a useful effort review.
          }
        }
        try {
          const review={activityId:id,date,focus,outcome,rating,reason,
            minutes:Math.round(activity.minutes),...(workSeconds ? {workSeconds} : {}),...(interval ? {interval} : {})};
          const rideReviews=library.reviews([...otherReviews().slice(-599),review]);
          if (applyPlan({workouts:state.workouts,settings:{rideReviews}})) {activityDetails(id);notify("Ride review saved.");}
        } catch (error) {$("#ride-review-error").textContent=error.message;}
      };
      $("#remove-ride-review")?.addEventListener("click",()=>{
        const rideReviews=otherReviews();
        if (applyPlan({workouts:state.workouts,settings:{rideReviews}})) {activityDetails(id);notify("Ride review cleared.");}
      });
    }
    return {html,bind};
  }
  // Only request private sample streams for the ride that the rider opened.
  async function showRecording(a) {
    const profile=window.RideProfile, root=$("#dialog-content [data-ride-profile]");
    if (!profile || !root) return;
    const oldest=P.addDays(a.date,-30);
    const weight=api.reportWellness().filter(w=>w.date>=oldest && w.date<=a.date && w.weightKg>0)
      .sort((a,b)=>b.date.localeCompare(a.date))[0]?.weightKg;
    const context={weightKg:weight,ftp:state.settings.ftp,activities:recordsForView()};
    const local=profile.recorded(a);
    const load=!local.length && memberSession() && !accounts.isDemo() && !locked && !importedFor(a);
    window.RideReport.mount(root,a,a.detail,local,context,load);
    if (!load) return;
    const generation=sessionGeneration, controller=new AbortController();
    profileRequest=controller;
    let detail;
    try {
      detail=await api.activityDetail(a,controller.signal);
    } catch {
      // A missing connection or recording still leaves the activity summary available.
    }
    if (controller.signal.aborted || generation!==sessionGeneration || !root.isConnected || !$("#dialog").open) return;
    profileRequest=undefined;
    const models=profile.recorded(a,detail);
    window.RideReport.mount(root,a,detail || a.detail,models,context);
    if (!models.length) return;
    // Replace the visible summary thumbnail without writing sensor data to the board.
    for (const card of grid.querySelectorAll("[data-activity]")) {
      if (card.dataset.activity!==String(a.id)) continue;
      card.querySelector(".ride-mini")?.remove();
      const heading=card.querySelector(".week-workout-heading") || card.querySelector(".workout-meta");
      heading?.insertAdjacentHTML("afterend",profile.recordedMini(a,models[0]));
    }
  }
  function activityDetails(id) {
    const row=recordsForView().find(x=>String(x.id)===id) || riderReports.rides?.find(x=>String(x.id)===id);
    if (!row) return;
    const a=window.RideAdaptive.withPowerLoad(row,state.settings.ftp);
    const metrics=[];
    const matches=plannedMatches();
    const planned=state.workouts.find(w => matches.get(w.id)?.id === a.id);
    const recordedStart=planned && window.RideAdaptive.recordedRideStart(a);
    if (planned) metrics.unshift(["Matched planned ride",planned.title],
      ["Scheduled start",weekday(planned.date)+" · "+timeLabel(planned.plannedRide.startTime)+" "+P.clock.label(riderZone())],
      ["Recorded start",weekday(recordedStart.date)+" · "+timeLabel(recordedStart.time)+" "+P.clock.label(riderZone())]);
    const review=reviewableRide(a) ? rideReview(a,planned) : null;
    const reviewLimit=!review && canRateRide(a) ? notice("Effort reviews support rides up to 24 hours. You can still analyze the full recording.") : "";
    const ids=recordingKeys(a);
    const replacement=canEdit() && state.workouts.find(w=>replaced(w) && ids.some(key=>w.followUp.activityIds.includes(key)));
    const restore=replacement ? '<p>This recording replaced <strong>'+escape(replacement.title)+'</strong> on '+
      escape(weekday(replacement.date))+'. Restoring the workout keeps the recording.</p>'+
      '<button type="button" class="button" id="restore-replaced-workout">Restore planned workout</button>' : "";
    modal(modalHead("Recorded activity · "+weekday(recordedStart?.date || a.date),a.title)+'<div class="dialog-body">'+
      '<div data-ride-profile class="ride-report"></div>'+(metrics.length?'<div class="ride-metrics">'+metricRows(metrics)+'</div>':"")+
      '<div class="dialog-actions"><button type="button" class="button primary" data-analyze="'+escape(a.id)+'">Analyze activity</button></div>'+
      restore+(review?.html || reviewLimit)+'</div>');
    if (replacement) {
      const workouts=state.workouts;
      $("#restore-replaced-workout").onclick=()=>{
        if (!canEdit() || workouts!==state.workouts || today!==trainingDate()) {
          close();notify("Your calendar changed. Open the recording again.");return;
        }
        const {followUp,...restored}=replacement;
        if (!applyPlan({workouts:workouts.map(w=>w===replacement ? restored : w)})) return;
        close();
        scheduleUndo(workouts,"Planned workout restored. Recording kept.");
      };
    }
    showRecording(a);
    review?.bind();
  }
  function metricRows(rows) { return rows.map(([k,v])=>'<div class="info-row"><span>'+escape(k)+'</span><strong>'+escape(v)+'</strong></div>').join(""); }
  function moveForm(w,submit="") {
    const plan=workoutPlan(w);
    const start=plan?.startDate>today ? plan.startDate : today;
    const end=plan?.eventDate;
    return '<form id="move-session" data-id="'+escape(w.id)+'"><label class="field">Move to a different day<input type="date" name="target" required min="'+start+'"'+
      (end ? ' max="'+end+'"' : '')+' value="'+w.date+'"></label>'+submit+'</form>';
  }
  function outdoorWorkoutSteps(workout) {
    if (workout.rideMode!=="outdoor" || !workout.structure) return "";
    const ftp=state.settings.ftp;
    const target=power=>number(power)+"% FTP"+(ftp>0?" ("+number(power*ftp/100)+" W)":"");
    const time=seconds=>Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");
    const steps=workout.structure.steps.map(step=>{
      if (step.kind==="repeat") return step.count+" × "+time(step.onSeconds)+" at "+target(step.onPower)+
        " with "+time(step.offSeconds)+" at "+target(step.offPower);
      const power=step.power==null ? target(step.from)+" → "+target(step.to) : target(step.power);
      return time(step.seconds)+" · "+power;
    });
    return '<details class="ride-review"><summary>Outdoor workout targets</summary><ol>'+
      steps.map(step=>'<li>'+escape(step)+'</li>').join("")+'</ol></details>';
  }
  function canDeleteRide(workout) {
    if (!canEdit() || !workout || window.RideAdaptive.isPaused(workout) || workout.done || workout.estimated===false || replaced(workout) ||
        (workout.type==="rest" && !workout.adaptive) ||
        (workout.plannedRide && plannedMatches().has(workout.id))) return false;
    if (workout.type!=="race") return true;
    return !window.RidePlanBuilder.listPlans(state,today).some(plan=>plan.events.some(event=>
      event.id===workout.eventId || (event.date===workout.date && event.name===workout.title)));
  }
  function deleteRideAction(workout) {
    return canDeleteRide(workout) ? '<button type="button" class="button danger" data-delete-ride="'+
      escape(workout.id)+'">Delete planned ride</button>' : "";
  }
  function previewDeleteRide(id) {
    const workout=state.workouts.find(row=>row.id===id);
    if (!canDeleteRide(workout)) {notify("This ride is no longer available to delete.");return;}
    const workouts=state.workouts, activities=state.activities, wellness=state.wellness;
    const settings=JSON.stringify(state.settings);
    const result=replan(workouts.filter(row=>row!==workout));
    const changes=forecastReview(result,workouts);
    const original=workout.adaptive?.base || workout;
    modal(modalHead("Training calendar","Delete planned ride?")+'<div class="dialog-body"><p><strong>'+
      escape(original.title)+'</strong> · '+escape(weekday(workout.date))+'</p>'+
      '<h3 class="adaptation-subtitle">Training impact</h3>'+
      (changes || '<p class="muted">No other workout prescriptions change.</p>')+
      fourWeekForecast(workouts,result.workouts,result.days,true)+
      '<div class="dialog-actions"><button type="button" class="button" data-workout="'+escape(id)+'">Back to ride</button>'+
      '<button type="button" class="button danger" id="confirm-delete-ride">Delete ride</button></div></div>');
    $("#confirm-delete-ride").onclick=()=>{
      if (workouts!==state.workouts || settings!==JSON.stringify(state.settings) || today!==trainingDate() ||
          activities!==state.activities || wellness!==state.wellness || !canDeleteRide(workout)) {
        close();notify("Your calendar changed. Review the ride again.");return;
      }
      if (applyPlan({workouts:result.workouts,expectedWorkouts:workouts,expectedActivities:activities,expectedWellness:wellness})) {
        close();
        scheduleUndo(workouts,"Planned ride deleted.");
      }
    };
  }
  function openTimeAway(editDate) {
    window.RideTimeAway.open({state,today,selected,editDate,modal,modalHead,applyPlan,replan,
      toast:notify,undo:scheduleUndo,close,escape,fmt});
  }
  function overlapsBreak(w,date) {
    const A=window.RideAdaptive,plans=A.seasonPlans(state.settings);
    return A.isAway(state.workouts,plans,date) ||
      (A.spansMidnight(w) && A.isAway(state.workouts,plans,P.addDays(date,1)));
  }
  function pacerOption(w,minutes) {
    if (!w || !canEdit() || !window.RidePacerDialog) return "";
    const evidence=workoutEvidence.get(w);
    const p=evidence?.pacing && window.RideRoboPacer.recommendation(state,w,today,evidence,minutes);
    return window.RidePacerDialog.option(p,w,api,minutes);
  }
  function openPacer(w,options) {
    window.RidePacerDialog.open(state,w,{...api,today,trainingDate,weekday,timeLabel,
      forecastReview,fourWeekForecast,scheduleUndo},options);
  }
  function planDetails(id) {
    const w=state.workouts.find(x=>x.id===id); if(!w)return;
    if (window.RideAdaptive.isAwayMarker(w) || window.RideAdaptive.isPaused(w)) {
      if (canEdit() && w.date>=today) return openTimeAway(w.date);
      return modal(modalHead("Time away",weekday(w.date))+'<p>This date is reserved for time away.</p>');
    }
    const moveButton='<button class="button primary" type="submit" form="move-session">Preview move</button>';
    if (w.plannedRide) {
      const actual=plannedMatches().get(w.id);
      if (actual) return activityDetails(String(actual.id));
      const edit=canMove(w);
      const saved=window.RidePacerDialog?.saved(w,api,edit && window.RideRoboPacer.canRestore(state,w,today)) || "";
      const actions='<div class="dialog-actions">'+
        (edit?'<button type="button" class="button" id="planned-edit">Edit ride</button>':'')+deleteRideAction(w)+(edit?moveButton:"")+'</div>';
      modal(modalHead("Calendar-only ride",w.title)+'<div class="dialog-body"><p>'+escape(weekday(w.date))+' · '+escape(timeLabel(w.plannedRide.startTime)+' '+P.clock.label(riderZone()))+'</p>'+
        metricRows([["Planned duration",duration(w.minutes)],["Ride type",rideTypeLabel(w)],["Estimated intensity",number(w.ifactor,2)+" IF"],["Estimated stress",number(P.stress(w),1)+" TSS"]])+saved+(edit ? moveForm(w) : "")+actions+'</div>');
      if (saved && $("#pacer-restore")) $("#pacer-restore").onclick=()=>openPacer(w,{restore:true});
      if (edit) $("#planned-edit").onclick=()=>plannedRideEditor(w);
      return;
    }
    const model=window.RideProfile?.targets(w,state.settings.ftp);
    const metrics=w.type==="rest"?[]:[[model?"Duration":"Planned duration",duration(w.minutes)]];
    const rideFormats={indoor:"Indoor workout", outdoor:"Outdoor workout", solo:"Solo ride", group:"Group ride", "zwift-race":"Zwift race"};
    const format=rideFormats[w.rideMode] || w.rideMode;
    if (model) metrics.push(["Peak target",model.ftp?number(model.peak*model.ftp/100)+" W":number(model.peak,1)+"% FTP"]);
    if (w.type!=="rest") metrics.push([model?"Est. stress":"Estimated stress",number(P.stress(w),1)+" TSS"]);
    if (!model && format && w.type!=="rest") metrics.push(["Ride format",format]);
    if(w.ifactor>0 && w.type!=="race" && w.type!=="strength") {
      if(state.settings.ftp>0) metrics.push([model?"Est. normalized power":"Estimated normalized power",number(w.ifactor*state.settings.ftp)+" W"+(model?"":" · IF "+number(w.ifactor,2))]);
      else metrics.push(["Intensity factor",number(w.ifactor,2)]);
    }
    const tag=replaced(w)?"Replaced by recorded ride":w.fixed||w.type==="race"?"Fixed event":w.done?"Completed":w.phase||"Scheduled session";
    const unlock=w.pinned && canMove(w)?'<button type="button" class="button" data-unpin="'+escape(id)+'">Allow automatic changes</button>':"";
    const alternate=canMove(w) && !w.fixed && !w.pinned && ["endurance","recovery","tempo","threshold","vo2"].includes(w.type)?'<button type="button" class="button" data-alternate="'+escape(id)+'">Find an alternate</button>':"";
    const editWorkout=canEdit() && window.RideWorkoutStudio.canEditScheduled(state,w,today) ?
      '<button type="button" class="button" data-edit-session="'+escape(id)+'">Edit workout</button>' : "";
    const recorded = canReviewReplacement(w) ? replacementRides(w.date) : [];
    const review = recorded.length ?
      '<form id="replace-recorded-workout"><label class="field">Recorded ride<select name="recording">'+recorded.map(a =>
        '<option value="'+escape(a.id)+'">'+escape(a.title+' · '+duration(a.minutes))+'</option>').join("")+
      '</select></label><button class="button" type="submit">Replace with recorded ride</button></form>' : "";
    const eventPlan=w.type==="race" && w.date>=today && canEdit() &&
      window.RidePlanBuilder.listPlans(state,today).find(plan=>plan.mode==="event" &&
        w.date>=plan.startDate && w.date<=plan.eventDate);
    const included=eventPlan && eventPlan.events.some(event=>event.date===w.date && (event.name===w.title || event.id===w.eventId));
    const editEvent=eventPlan ? '<button type="button" class="button" data-plan-mode="edit" data-plan-step="events" data-plan-id="'+
      escape(eventPlan.id)+'">'+(included ? "Edit plan events" : "Include in plan")+'</button>' : "";
    const garminFile=window.RideGarminFit?.canDownload(w)
      ? '<button type="button" class="button" data-garmin-download="'+escape(id)+'">Download Garmin .fit</button>' : '';
    const download=(devicesReady || (hosted && boardLoaded)) && window.RideDevices.canDownload(id)
      ? '<button type="button" class="button" data-zwift-download="'+escape(id)+'">Download .zwo</button>' : '';
    const movable=canEdit() && !editEvent && canMove(w);
    const move=movable ? moveForm(w,model?moveButton:"") : !canEdit() || editEvent ? "" : notice(
      w.fixed||w.type==="race"?"This event is fixed on the calendar.":w.done?"This session is complete.":w.date<today?"Historical plan":"A recorded ride replaced this workout.");
    const alternative=pacerOption(w);
    const context={plan:w.planId ? workoutPlan(w) : null,ftp:state.settings.ftp,evidence:workoutEvidence.get(w)};
    const rest=w.type==="rest" ? window.RideRestReason.render(w,{...context,today,zone:riderZone(),
      activities:state.activities,workouts:state.workouts,wellness:api.reportWellness()}) : "";
    const why=alternative+rest+(window.RideWorkoutWhy?.render(w,{...context,compact:!!rest,
      preview:window.RideWorkoutTools?.generationFor?.(w)}) || "");
    const note=window.RideWorkoutLibrary.coachingNote(w);
    const standardRest=rest && ["","A day off the bike.","Take the day off the bike.",
      "A day off the bike. Leave the time open for recovery."].includes(note);
    const notes=standardRest ? "" : '<p class="session-notes">'+escape(note)+'</p>';
    const subtitle=[tag,weekday(w.date),format,model?.ftp && w.ifactor>0?"Intensity factor "+number(w.ifactor,2):""].filter(Boolean);
    const preview=model?
      modalHead(subtitle,workoutTitle(w),w.type)+'<div class="dialog-body ride-plan"><div data-ride-profile></div>'+
      '<div class="ride-metrics">'+metricRows(metrics)+'</div>'+why+'<section class="ride-structure"><h3>Workout structure</h3>'+notes+'</section>':
      modalHead(tag,workoutTitle(w))+'<div class="dialog-body"><div class="focus-type" data-type="'+escape(w.type)+'">'+escape(typeNames[w.type]||w.type)+'</div><p class="session-date">'+weekday(w.date)+'</p>'+metricRows(metrics)+why+notes;
    modal(preview+adaptationDetails(w,why)+(model?"":outdoorWorkoutSteps(w))+review+move+'<div class="dialog-actions">'+
      editWorkout+garminFile+download+alternate+unlock+editEvent+deleteRideAction(w)+(movable && !model?moveButton:"")+'</div></div>');
    const pacerButton=$("#dialog #pacer-offer, #dialog #pacer-guide");
    if (pacerButton) pacerButton.onclick=()=>openPacer(w);
    if (model) {
      const profile=$("#dialog-content [data-ride-profile]");
      window.RideProfile.mount(profile,[model]);
      $("#dialog-content .ride-structure").append(profile.querySelector(".ride-steps"));
    }
    $("#replace-recorded-workout")?.addEventListener("submit", event => {
      event.preventDefault();
      if (state.workouts.includes(w) && setFollowUp(w.id,"replace",[event.currentTarget.elements.recording.value])) close();
      else notify("Your calendar changed. Open the workout again.");
    });
  }
  function workoutPlan(w) {
    if ((w.plannedRide && !window.RideRoboPacer?.hasOriginal(w)) || (!w.planId && !/^(plan|builder)-/.test(w.id))) return null;
    const plans=window.RidePlanBuilder.listPlans(state,today);
    return plans.find(plan=>w.planId ? w.planId===plan.id : w.date>=plan.startDate && w.date<=plan.eventDate);
  }
  function applyPlan({workouts,settings={},editedPlanId,expectedWorkouts,expectedActivities,expectedWellness}) {
    if (!canEdit() || (expectedWorkouts && expectedWorkouts!==state.workouts) ||
        (expectedActivities && expectedActivities!==state.activities) ||
        (expectedWellness && expectedWellness!==state.wellness)) return false;
    const previousSettings=state.settings, previousWorkouts=state.workouts;
    state.workouts=workouts;
    state.settings={...state.settings,...settings};
    if (settings.timeZone) updateTrainingDay();
    if (!save()) {
      state.workouts=previousWorkouts;state.settings=previousSettings;
      if (settings.timeZone) updateTrainingDay();
      return false;
    }
    undoMove=null;
    if (editedPlanId) selectedPlanId=editedPlanId;
    render();
    return true;
  }
  function applySettings(adaptive) {
    if (!canEdit()) return false;
    adaptive={...state.settings.adaptive,...adaptive};
    const settings={adaptive};
    const current=state.settings.plans?.find(plan=>plan.startDate<=today && today<=plan.eventDate);
    if (current && current.approach!==adaptive.approach) {
      settings.plans=state.settings.plans.map(plan=>plan.id===current.id ? {...plan,approach:adaptive.approach} : plan);
      settings.plan={...current,approach:adaptive.approach};
    }
    return applyPlan({workouts:replan(state.workouts,{...adaptive,...settings}).workouts,settings});
  }
  function canReviewReplacement(w) {
    return canEdit() && w.date<=today && !w.done && !w.fixed && !w.plannedRide && !replaced(w) &&
      ["recovery","endurance","tempo","threshold","vo2"].includes(w.type);
  }
  function replacementRides(date, matches=plannedMatches()) {
    const adaptive=window.RideAdaptive;
    return adaptive.unlinkedActivities(recordsForView(),matches,state.workouts).filter(a =>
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
      const recorded=window.RideAdaptive.unlinkedActivities(state.activities.filter(a=>window.RideAdaptive.recordedDay(a)===today && window.RideAdaptive.isRecordedRide(a)),plannedMatches(),state.workouts);
      const actual=new Set(recorded.map(a=>String(a.id)));
      if (!ids.length || ids.length!==actual.size || ids.some(activityId=>!actual.has(activityId))) return false;
    }
    const before=state.workouts;
    const updated=before.map(w=>w===workout ? {...w,followUp:{choice,activityIds:ids}} : w);
    if (!applyPlan({workouts:updated})) return false;
    scheduleUndo(before,choice==="replace" ? "Recording linked to the planned workout." : "Workout kept on the calendar.");
    return true;
  }
  function forecastReview(result, previousRows) {
    const before=new Map(previousRows.map(w=>[w.id,w]));
    const after=new Map(result.workouts.map(w=>[w.id,w]));
    const items=[];
    for (const c of result.changes) {
      const prior=before.get(c.id), current=after.get(c.id);
      items.push('<li><time>'+escape(weekday(c.date))+'</time><strong>'+escape(prescription(current))+'</strong>'+
        (prior ? '<span>Previously '+escape(prescription(prior))+'</span>' : '')+
        (current.adaptive ? '<span>Original plan · '+escape(prescription(current.adaptive.base))+'</span>' : '')+
        '<p>'+escape(c.reason)+'</p></li>');
    }
    for (const c of result.reasonChanges) {
      const current=after.get(c.id);
      items.push('<li><time>'+escape(weekday(c.date))+'</time><strong>Still scheduled · '+escape(prescription(current))+'</strong>'+
        (current.adaptive ? '<span>Original plan · '+escape(prescription(current.adaptive.base))+'</span>' : '')+
        (c.fromReason ? '<p>Previous forecast · '+escape(c.fromReason)+'</p>' : '')+
        '<p>Updated forecast · '+escape(c.reason || 'The original prescription fits the current load.')+'</p></li>');
    }
    return items.length ? '<ul class="changes-list prescription-changes">'+items.join('')+'</ul>' : '';
  }

  function fourWeekForecastRows(forecast,baseline=forecast) {
    const dates=Array.from({length:28},(_,i)=>P.addDays(today,i));
    const totals=(projection,week)=>{
      const load=sum(week,date=>projection[date]?.load || 0);
      const minutes=sum(week,date=>projection[date]?.minutes || 0);
      return duration(minutes)+" · "+number(load)+" TSS";
    };
    return [0,7,14,21].map(i=>{
      const week=dates.slice(i,i+7);
      const prior=totals(baseline,week), next=totals(forecast,week);
      const adjusted=week.filter(date=>forecast[date]?.adjusted).length;
      const detail=adjusted ? '<small> · '+adjusted+' '+(adjusted===1?'adjusted day':'adjusted days')+'</small>' : '';
      return '<div class="info-row"><span>'+escape(short(week[0])+' – '+short(week[6]))+detail+
        '</span><strong>'+escape(prior===next?next:prior+' → '+next)+'</strong></div>';
    }).join("");
  }
  function fourWeekForecast(before,after,forecast,open=false) {
    const baseline=before===after ? forecast : replan(before).days;
    return '<details class="ride-review"'+(open?' open':'')+'><summary>Four-week forecast</summary>'+
      '<p class="muted">Recorded and planned training time and estimated load from today. A matched ride counts once.</p>'+
      fourWeekForecastRows(forecast,baseline)+'</details>';
  }
  function previewMove(id,target,pinPrescription) {
    const w=state.workouts.find(x=>x.id===id); if(!w)return;
    if(!canMove(w)){notify("This session is locked in place.");return;}
    if(target===w.date){notify("Choose a different date for this session.");return;}
    const original=state.workouts, activities=state.activities, wellness=state.wellness;
    const settings=JSON.stringify(state.settings), previewDate=today;
    const keepDose=pinPrescription ?? Boolean(w.pinned);
    const matches=plannedMatches();
    const additionalTo=window.RideAdaptive.unlinkedActivities(activities.filter(a=>window.RideAdaptive.recordedDay(a)===target && window.RideAdaptive.isRecordedRide(a)),matches,state.workouts).map(a=>String(a.id));
    const plan=workoutPlan(w);
    const prep=window.RideAdaptive.preparationDays(original,window.RideAdaptive.seasonPlans(state.settings));
    const preRace=prep.has(Date.parse(target+"T00:00:00Z")/86400000);
    const moved=overlapsBreak(w,target) ? {error:"This ride overlaps time away. Pick another date or edit your break."} :
      P.reschedule(original,id,target,today,{startDate:plan?.startDate,endDate:plan?.eventDate,preRace,
      matches,additionalTo,pinPrescription:keepDose});
    if(moved.error){modal(modalHead("Schedule adjustment","Move unavailable")+'<div class="dialog-body">'+notice(moved.error)+'<div class="dialog-actions"><button class="button" data-workout="'+escape(id)+'">Choose another date</button><button class="button primary" data-close>Close</button></div></div>');return;}
    const projected=replan(moved.workouts);
    const before=new Map(original.map(row=>[row.id,row]));
    const dates=moved.changes.map(c=>{
      return '<li><div><strong>'+escape(before.get(c.id).title)+'</strong><span>'+escape(c.reason)+'</span></div><b>'+escape(short(c.from))+' → '+escape(short(c.to))+'</b></li>';
    }).join("");
    const adjustments=forecastReview(projected,original);
    const sameDose=state.settings.adaptive?.workoutSwap===false || state.settings.adaptive?.fatigueDetection===false ?
      "Automatic fatigue-based workout swaps are off." : "The projected load and recovery spacing support the current prescriptions.";
    const explanation=adjustments || '<p class="muted">'+sameDose+'</p>';
    const arrivalMatch=w.plannedRide && window.RideAdaptive.matchPlannedRides(projected.workouts,activities).get(id);
    const matchedNote=arrivalMatch ? '<p>This ride matches the recording '+escape(arrivalMatch.title)+'.</p>' : "";
    const destination = original.filter(row => row.date === target && !replaced(row) && row.type !== "rest");
    const sameDay = destination.length ? '<p>Already scheduled for '+escape(short(target))+' · '+escape(destination.map(row => row.title).join(", "))+
      '. Eligible workouts can adapt to the combined load.</p>' : "";
    const pinControl=w.plannedRide ? '' : '<label><input type="checkbox" id="move-pin"'+(keepDose?' checked':'')+'> Keep this workout at its current prescription</label>';
    modal(modalHead("Move workout","Review training changes")+'<div class="dialog-body"><p>Move <strong>'+escape(workoutTitle(w))+'</strong> to '+escape(weekday(target))+'.</p>'+matchedNote+pinControl+sameDay+'<ul class="changes-list">'+dates+
      '</ul><h3 class="adaptation-subtitle">Training impact</h3>'+explanation+fourWeekForecast(original,projected.workouts,projected.days)+
      '<div class="dialog-actions"><button class="button" data-close>Cancel</button><button class="button primary" id="apply-move">Apply changes</button></div></div>');
    $("#move-pin")?.addEventListener("change",e=>{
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
      scheduleUndo(original,"Workout moved. "+projected.changes.length+" prescription"+
        (projected.changes.length===1?"":"s")+" changed.");
    });
  }
  function scheduleUndo(before,message) {
    undoMove={before,after:state.workouts,activities:state.activities,wellness:state.wellness,
      settings:JSON.stringify(state.settings),today};
    notify(message);
    const undo=document.createElement("button");
    undo.type="button";
    undo.textContent="Undo";
    undo.dataset.action="undo";
    $("#toast").append(undo);
    clearTimeout(notificationTimer);
    notificationTimer=setTimeout(()=>{$("#toast").hidden=true;undoMove=null;},20000);
  }
  function replaceableSessions(date) {
    return state.workouts.filter(w => w.date===date && !w.fixed && !w.plannedRide && !w.done && !w.pinned &&
      !replaced(w) && w.type!=="strength" && w.type!=="race");
  }
  function plannedRideEditor(existing, draft=existing, replacement="", repeat=1) {
    if (!canEdit()) return;
    const initialDate = draft?.date || (selected < today ? today : selected);
    const groups=new Map();
    for (const [key,preset] of Object.entries(P.rideTypes)) {
      if (!groups.has(preset.group)) groups.set(preset.group,[]);
      groups.get(preset.group).push('<option value="'+key+'">'+escape(preset.label)+'</option>');
    }
    const options=[...groups].map(([group,items])=>'<optgroup label="'+escape(group)+'">'+items.join("")+'</optgroup>').join("");
    const easy=P.rideTypes.recovery.factor, standard=P.rideTypes.groupRide.factor;
    modal(modalHead("Training calendar", existing ? "Edit planned ride" : "Plan a ride")+
      '<form id="planned-ride-form" class="dialog-body"><p class="muted">This ride stays on your calendar. Its estimated load helps Switchback adjust the workouts around it.</p>'+
      '<label class="field">Ride name<input name="rideTitle" maxlength="120" required></label>'+
      '<div class="field-grid"><label class="field">Date<input type="date" name="rideDate" min="'+today+'" required></label>'+
      '<label class="field">Start time ('+escape(P.clock.label(riderZone()))+')<input type="time" name="startTime" required></label>'+
      '<label class="field">Duration (minutes)<input type="number" name="minutes" min="1" max="1440" step="1" required></label>'+
      '<label class="field">Ride type<select name="rideKind" required><option value="">Choose ride type</option>'+options+'</select></label>'+
      '<label class="field">Estimated intensity (IF)<input name="factor" type="number" min="0.01" max="3" step="0.01" required aria-describedby="factor-help"></label></div>'+
      '<div class="field"><small class="muted" id="factor-help"></small>'+
      '<div id="group-ride-effort" role="group" aria-label="Group ride effort presets" hidden>'+
      '<button class="button" type="button" id="group-easy">Ride easy · '+easy.toFixed(2)+' IF</button>'+
      '<button class="button" type="button" id="group-standard">Standard · '+standard.toFixed(2)+' IF</button></div>'+
      '<div id="ride-estimate" role="status" aria-atomic="true"></div></div>'+
      (!existing?'<label class="field">Repeat weekly<select name="repeat"><option value="1">Just this ride</option><option value="4">4 weeks</option><option value="8">8 weeks</option><option value="12">12 weeks</option></select></label>':'')+
      '<label class="field" id="planned-replace-field">Other training that day<select name="replaceId"></select></label>'+
      '<p id="ride-error" role="status"></p><div class="dialog-actions"><button type="button" class="button" data-close>Cancel</button>'+
      '<button type="submit" class="button primary">Preview changes</button></div></form>');
    const form=$("#planned-ride-form"), fields=form.elements;
    fields.rideTitle.value=draft?.title || "";
    fields.rideDate.value=initialDate;
    fields.startTime.value=draft?.plannedRide?.startTime || "";
    fields.minutes.value=draft?.minutes ?? 60;
    fields.rideKind.value=draft?.plannedRide?.kind || draft?.type || "";
    fields.factor.value=draft?.ifactor ?? P.rideTypes[fields.rideKind.value]?.factor ?? "";
    const easyButton=$("#group-easy"), standardButton=$("#group-standard");
    function updateEstimate() {
      const kind=fields.rideKind.value, group=kind==="groupRide";
      const minutes=Number(fields.minutes.value), ifactor=Number(fields.factor.value), ftp=state.settings.ftp;
      $("#group-ride-effort").hidden=!group;
      $("#factor-help").textContent=group ?
        "Banded meetup? Choose Ride easy if you plan to spin gently, or enter your own intensity." :
        "Estimate your effort for the whole ride, including recoveries.";
      easyButton.setAttribute("aria-pressed",String(ifactor===easy));
      standardButton.setAttribute("aria-pressed",String(ifactor===standard));
      const estimate=$("#ride-estimate");
      if (!kind || !fields.minutes.validity.valid || !fields.factor.validity.valid) {
        estimate.textContent="";
        return;
      }
      const load=P.stress({type:P.rideTypes[kind].zone,minutes,ifactor});
      estimate.textContent="Estimated "+ifactor.toFixed(2)+" IF · "+
        (ftp>0 ? number(ftp*ifactor)+" W normalized power · " : "")+number(load,1)+" TSS";
    }
    function setEffort(factor) {
      fields.factor.value=factor;
      updateEstimate();
    }
    fields.rideKind.addEventListener("change",()=>{
      setEffort(P.rideTypes[fields.rideKind.value]?.factor ?? "");
    });
    easyButton.onclick=()=>setEffort(easy);
    standardButton.onclick=()=>setEffort(standard);
    fields.factor.addEventListener("input",updateEstimate);
    fields.minutes.addEventListener("input",updateEstimate);
    updateEstimate();
    function refreshReplacements() {
      const replaceable=replaceableSessions(fields.rideDate.value);
      fields.replaceId.innerHTML='<option value="">Keep scheduled workouts</option>'+replaceable.map(w =>
        '<option value="'+escape(w.id)+'">Replace '+escape(prescription(w))+'</option>').join("");
      $("#planned-replace-field").hidden=!replaceable.length;
    }
    refreshReplacements();
    if (replacement) fields.replaceId.value=replacement;
    if (fields.repeat) fields.repeat.value=repeat;
    fields.rideDate.addEventListener("change",refreshReplacements);
    form.addEventListener("submit", event => {
      event.preventDefault();
      const title=fields.rideTitle.value.trim(), date=fields.rideDate.value, startTime=fields.startTime.value;
      if (!title) {$("#ride-error").textContent="Enter a ride name.";return;}
      if (state.workouts.some(w => w.id!==existing?.id && w.date===date && w.plannedRide?.startTime===startTime)) {
        $("#ride-error").textContent="A planned ride already starts at this time.";return;
      }
      const kind=fields.rideKind.value, minutes=Number(fields.minutes.value);
      const ride={...existing,id:draft?.id || ("ride-"+crypto.randomUUID()),title,date,type:P.rideTypes[kind].zone,minutes,
        ifactor:Number(fields.factor.value),fixed:true,estimated:true,plannedRide:{startTime,kind}};
      if (window.RideRoboPacer?.hasOriginal(existing)) {
        const plan=workoutPlan(existing);
        if (date!==existing.date && plan && (date<plan.startDate || date>plan.eventDate)) {
          $("#ride-error").textContent="Choose a date within the original training plan.";return;
        }
        if (minutes!==existing.minutes || title!==existing.title || kind!==existing.plannedRide.kind) delete ride.notes;
      }
      delete ride.tss;
      ride.tss=P.stress(ride);
      if (overlapsBreak(ride,date)) {
        $("#ride-error").textContent="This ride overlaps time away. Pick another date or edit your break.";
        return;
      }
      reviewPlannedRide(existing,ride,fields.replaceId.value,Number(fields.repeat?.value || 1));
    });
  }
  function reviewPlannedRide(existing, ride, replaceId="", repeat=1) {
    if (!canEdit()) return;
    const date=ride.date;
    const workouts=state.workouts, activities=state.activities, wellness=state.wellness;
    const settings=JSON.stringify(state.settings);
    if (date<trainingDate() || (existing && (!workouts.includes(existing) || plannedMatches().has(existing.id))) ||
        (replaceId && !replaceableSessions(date).some(w=>w.id===replaceId))) {
      close();notify("Your calendar changed. Open the ride again.");return;
    }
    const removed=new Set([existing?.id,replaceId].filter(Boolean));
    const rides=[ride];
    let skipped=0;
    const originalType=workouts.find(w=>w.id===replaceId);
    const category=w=>["threshold","tempo","vo2"].includes(w.adaptive?.base?.type || w.type)?"quality":w.adaptive?.base?.type || w.type;
    for (let i=1;i<repeat;i++) {
      const day=P.addDays(date,7*i);
      if (workouts.some(w=>w.date===day && (w.plannedRide?.startTime===ride.plannedRide.startTime || w.type==="race")) ||
          overlapsBreak(ride,day)) {
        skipped++;
        continue;
      }
      if (originalType) {
        const sameRole=replaceableSessions(day).filter(w=>w.planId===originalType.planId && category(w)===category(originalType));
        if (sameRole.length===1) removed.add(sameRole[0].id);
      }
      rides.push({...ride,id:ride.id+"-"+i,date:day});
    }
    const next=workouts.filter(w=>!removed.has(w.id)).concat(rides);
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
    const previous=new Map(workouts.map(w=>[w.id,w]));
    const adjustments=forecastReview(result,workouts);
    const matched=matches.get(ride.id);
    const detail=rideTypeLabel(ride)+" · "+timeLabel(ride.plannedRide.startTime)+" "+P.clock.label(riderZone())+" · "+duration(ride.minutes)+" · "+number(ride.tss,1)+" estimated TSS";
    modal(modalHead("Calendar-only ride", ride.title)+'<div class="dialog-body"><p>'+escape(weekday(date))+
      '</p><p>'+escape(detail)+'</p>'+(replaceId ? '<p>Replaces '+escape(prescription(previous.get(replaceId)))+'.</p>' : '')+
      (repeat>1?'<p>Adds '+rides.length+' weekly rides. '+removed.size+' scheduled workouts replaced.'+
        (skipped?' '+skipped+' dates skipped due to a conflict or time off.':'')+' Open any occurrence to edit it.</p>':'')+
      (matched ? '<p>Matched to the recorded activity '+escape(matched.title)+'.</p>' : '')+
      '<p>'+commitments.length+' timed '+(commitments.length===1 ? 'ride' : 'rides')+' · '+escape(duration(minutes))+' · '+number(load,1)+' TSS for '+escape(short(date))+'.</p>'+
      '<h3 class="adaptation-subtitle">Training impact</h3>'+
      (adjustments || '<p class="muted">Your other workouts fit the projected load.</p>')+fourWeekForecast(workouts,result.workouts,result.days)+
      '<div class="dialog-actions"><button class="button" type="button" id="ride-back">Back</button>'+
      '<button class="button primary" type="button" id="ride-apply">Save ride</button></div></div>');
    $("#ride-back").onclick=()=>plannedRideEditor(existing,ride,replaceId,repeat);
    $("#ride-apply").onclick=()=>{
      if (settings!==JSON.stringify(state.settings) || today!==trainingDate() || workouts!==state.workouts ||
          activities!==state.activities || wellness!==state.wellness) {
        close();notify("Your calendar or training data changed. Review the ride again.");return;
      }
      if (applyPlan({workouts:result.workouts})) {
        selected=date;
        close();
        render();
        scheduleUndo(workouts,repeat>1 ? "Weekly rides scheduled." : "Ride scheduled.");
      }
    };
  }
  function loadSettingsForm(form) {
    const {timeZoneMode,timeZone,ftp,colorMode}=form.elements;
    const detected=P.clock.detectZone(), zone=riderZone();
    const common=["America/New_York","America/Chicago","America/Denver","America/Los_Angeles","Europe/London","Asia/Tokyo","Australia/Sydney"];
    const zones=[...new Set(["UTC",detected,zone,...(Intl.supportedValuesOf?.("timeZone") || common)])].sort();
    $("#rider-zone-options").replaceChildren(...zones.map(value=>new Option("",value)));
    timeZoneMode.options[0].textContent="Use device time zone ("+detected.replaceAll("_"," ")+")";
    timeZoneMode.value=state.settings.timeZoneMode==="fixed" ? "fixed" : "auto";
    timeZone.value=zone;
    timeZone.setCustomValidity("");
    ftp.value=state.settings.ftp>0 ? state.settings.ftp : "";
    colorMode.value=window.RideAppearance.preference;
    if (form.elements.outdoorDelivery) form.elements.outdoorDelivery.checked=state.settings.outdoorDelivery===true;
    settingsLoaded=true;
  }
  function syncSettingsForm(form,editing=canEdit()) {
    const {timeZoneMode,timeZone,ftp}=form.elements;
    const fixed=timeZoneMode.value==="fixed";
    timeZoneMode.disabled=ftp.disabled=!editing;
    if (form.elements.outdoorDelivery) {
      $("#outdoor-delivery-row").hidden=!memberSession() || accounts.isDemo();
      form.elements.outdoorDelivery.disabled=!editing;
    }
    timeZone.disabled=!editing || !fixed;
    $("#settings-zone-field").hidden=!fixed;
  }
  function applySettingsField(form,field) {
    if (!signedIn() || !settingsLoaded || form.hidden) return;
    const {timeZoneMode,timeZone,ftp,colorMode}=form.elements;
    if (field.name==="colorMode") {
      if (colorMode.value===window.RideAppearance.preference) return;
      const saved=window.RideAppearance.save(colorMode.value);
      notify(saved ? "Appearance saved." : "Appearance changed for this tab. Browser storage is unavailable.");
      return;
    }
    if (!canEdit()) return;
    if (field===form.elements.outdoorDelivery) {
      const outdoorDelivery=field.checked;
      if (applyPlan({workouts:state.workouts,settings:{outdoorDelivery}})) {
        notify(outdoorDelivery ? "Outdoor workouts included on the next sync." : "Outdoor workouts excluded on the next sync.");
      } else field.checked=state.settings.outdoorDelivery===true;
      return;
    }
    if (field===ftp) {
      if (!ftp.reportValidity()) return;
      const value=ftp.value==="" ? null : Number(ftp.value);
      if (value===(state.settings.ftp || null)) return;
      if (applyPlan({workouts:state.workouts,settings:{ftp:value}})) notify("Working FTP saved.");
      return;
    }
    if (field!==timeZoneMode && field!==timeZone) return;
    const mode=timeZoneMode.value;
    const zone=P.clock.canonicalZone(mode==="auto" ? P.clock.detectZone() : timeZone.value.trim());
    if (!zone) {
      timeZone.setCustomValidity("Choose a region and city, such as America/Los_Angeles.");
      timeZone.reportValidity();
      return;
    }
    const savedMode=state.settings.timeZoneMode==="fixed" ? "fixed" : "auto";
    if (mode===savedMode && zone===riderZone()) {
      timeZone.value=zone;
      return;
    }
    if (applyPlan({workouts:state.workouts,settings:{timeZone:zone,timeZoneMode:mode}})) {
      timeZone.value=zone;
      notify("Time zone saved.");
    }
  }
  function updateTrainingDay() {
    const day=trainingDate();
    if (selected===today) selected=day;
    today=day;
  }
  function autoZoneChanged() {
    if (state.settings.timeZoneMode === "fixed") {lastDeviceZone="";return false;}
    const detected=P.clock.detectZone();
    if (state.settings.timeZone===detected) lastDeviceZone=detected;
    return lastDeviceZone!==detected;
  }
  function useDeviceZone() {
    lastDeviceZone=P.clock.detectZone();
    state.settings.timeZone=lastDeviceZone;
    state.settings.timeZoneMode="auto";
  }
  function openConnections() {
    if (memberSession()) accounts.openMember();
    else window.RideConnect.open();
  }
  function openActivity(id,fallbackRow) {
    if (!signedIn() || !id) return;
    close();
    window.RideLogs.openActivity(String(id),fallbackRow);
    pendingSection="";
    view="activities";
    if (location.hash!=="#activities") window.history.pushState(null,"","#activities");
    render();
    $("#page-title").focus();
  }
  function saveActivityMetadata(id, patch) {
    if (!canEdit() || !patch || typeof patch!=="object") return false;
    const existing=state.settings.activityMetadata || [];
    const source=recordsForView().find(row=>row.id===id || row.aliases?.includes(id));
    const ids=new Set([String(id),...(source?.aliases || []),source?.id]);
    const rows=existing.filter(row=>!ids.has(row.activityId));
    const fields=Object.entries(patch).filter(([field])=>field!=="activityId");
    if (fields.length) {
      const changed={...existing.find(row=>ids.has(row.activityId)),activityId:source?.id || id};
      for (const [field,value] of fields) {
        if (value==null) delete changed[field];
        else changed[field]=value;
      }
      if (Object.keys(changed).length>1) rows.push(changed);
    }
    try {
      const activityMetadata=window.RidePublicBoard.activityMetadata(rows);
      return applyPlan({workouts:state.workouts,settings:{activityMetadata}});
    } catch (error) {
      notify(error.message);
      return false;
    }
  }
  // Garmin's displayed scores are a rider's reference, never a planner input.
  function saveGarminReading(day,reading) {
    if (!canEdit() || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day>today) return false;
    const before=state.settings.garminReadings;
    try {
      const rows=(before || []).filter(row=>row.date!==day);
      if (reading!==null) rows.push({...reading,date:day});
      if (rows.length) state.settings.garminReadings=window.RidePublicBoard.garminReadings(rows);
      else delete state.settings.garminReadings;
      if (hosted?savePublic():persist(false)) return true;
    } catch (error) {
      notify(error.message);
    }
    if (before===undefined) delete state.settings.garminReadings;
    else state.settings.garminReadings=before;
    return false;
  }
  const noTelemetry = () => ({status:"unconnected",activities:[],streams:{},intervals:[]});
  const api={openActivity,plannedMatches,saveActivityMetadata,saveGarminReading,importRecording,garminFor,requestGarminRide,reportActivities:recordsForView,reportBundle:()=>riderReports,
    activityDetail:(activity,signal)=>{
      const imported=importedFor(activity);
      if (imported && signedIn()) return Promise.resolve(imported.detail);
      return memberSession() && !accounts.isDemo() && !locked
        ? accounts.activityDetail(activity,signal) : Promise.resolve(noTelemetry());
    },
    activitySummaries:(oldest,newest,signal)=>memberSession() && !accounts.isDemo() && !locked
      ? accounts.activitySummaries(oldest,newest,signal) : Promise.resolve(noTelemetry()),goalEvent,reviewableRide,reportWellness:()=>D.merge({wellness:riderReports.wellness || []},{wellness:state.wellness}).wellness,save,canEdit,hosted,restoreSave:()=>save(true),render,notify,icon,escape,duration,get today(){return today;},close,modal,modalHead,replan,applyPlan,connect:openConnections,refreshUndo:()=>{undoMove=null;}};
  window.RideTrainingHost={...api,get today(){return today;},getState:()=>state,applySettings,setFollowUp,canReviewReplacement,replacementRides,canDeleteRide,previewDeleteRide};
  function openWorkoutTools(workoutId, focus, offer) {
    close();
    const workspaceDate=view==="workouts" && $("#suggestion-date").value;
    const calendarDate=selected<today ? today : selected;
    const durationField=$("#suggestion-duration");
    const minutes=view==="workouts" && durationField.validity.valid && durationField.value ? Number(durationField.value) : 60;
    window.RideWorkoutTools.open({getState:()=>state,today,canEdit,workoutId,focus,minutes,offer,pacerOption,openPacer,
      date:workspaceDate>=today ? workspaceDate : calendarDate, apply:(workouts,date)=>{
        if (!applyPlan({workouts})) return false;
        selected=date;
        if (view==="workouts") notify("Workout scheduled for "+weekday(date)+".");
        render();
        return true;
      }});
  }
  window.addEventListener("storage",receiveSaved);
  function checkTrainingDate() {
    if(document.hidden || !signedIn() || document.querySelector("dialog[open]")) return;
    const now=trainingDate();
    const changed=canEdit() && autoZoneChanged();
    if(changed) useDeviceZone();
    if(now===today && !changed) return;
    if(selected===today) selected=now;
    today=now;undoMove=null;
    if (!hosted) applyPlan({workouts:replan(state.workouts).workouts});
    else {
      state.workouts=replan(state.workouts).workouts;
      if (changed) savePublic();
      else board?.refresh();
    }
    render();
    if (devicesReady) window.RideDevices.refreshFolder();
  }
  document.addEventListener("close",checkTrainingDate,true);
  document.addEventListener("visibilitychange",checkTrainingDate);
  window.setInterval(checkTrainingDate,60000);
  async function syncProvider(action) {
    if (manualAction || !boardLoaded || !memberSession() || accounts.isDemo()) return;
    manualSource=action;
    if (board?.status?.().dirty) {
      manualState="pending";
      manualMessage="Sync paused. Save your calendar changes first, then try again.";
      render();
      return;
    }
    const generation=sessionGeneration;
    manualAction=action;
    manualState="working";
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
        manualMessage=n+" upcoming "+(n===1?"workout":"workouts")+" confirmed in Intervals.icu. "+(result.upserts||result.removals?result.upserts+" added or updated, "+result.removals+" removed.":"The calendar was already up to date.")+" Check your linked Garmin Connect calendar or Zwift workouts for delivery.";
      }
      if (generation===sessionGeneration) manualState="complete";
    } catch(error) {
      if (generation===sessionGeneration) {
        manualState="error";
        manualMessage=(action==="garmin" ? "Garmin refresh failed. " : "Workout sync failed. ")+error.message;
      }
    } finally {
      if (generation===sessionGeneration) {manualAction="";render();}
    }
  }
  const jumpPicker=$("#calendar-date-picker");
  const jumpMonth=$("#jump-month"), jumpYear=$("#jump-year"), jumpDays=$("#jump-days");
  for (let month=0;month<12;month++) {
    jumpMonth.add(new Option(new Date(2000,month,1).toLocaleDateString("en-US",{month:"long"}),month));
  }
  function drawJumpDays() {
    jumpDays.replaceChildren();
    if (!jumpYear.validity.valid) return;
    const year=jumpYear.valueAsNumber, month=Number(jumpMonth.value);
    const count=new Date(year,month+1,0).getDate();
    for (let day=1;day<=count;day++) {
      const date=new Date(year,month,day,12), key=localKey(date);
      const button=document.createElement("button");
      button.type="button";
      button.dataset.jumpDate=key;
      button.textContent=day;
      button.setAttribute("aria-label",fmt(key,{dateStyle:"full"}));
      button.setAttribute("aria-pressed",String(key===selected));
      if (key===today) button.setAttribute("aria-current","date");
      if (day===1) button.style.gridColumnStart=(date.getDay()+6)%7+1;
      jumpDays.append(button);
    }
  }
  function setJumpOpen(open) {
    jumpPicker.hidden=!open;
    $("#calendar-jump").setAttribute("aria-expanded",String(open));
    if (open) {
      const date=asDate(selected);
      jumpMonth.value=date.getMonth();
      jumpYear.value=date.getFullYear();
      drawJumpDays();
      jumpDays.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
    }
    sizeCalendar();
  }
  jumpMonth.addEventListener("change",drawJumpDays);
  jumpYear.addEventListener("input",drawJumpDays);
  jumpPicker.addEventListener("keydown",event=>{
    if (event.key==="Escape") {
      event.preventDefault();
      setJumpOpen(false);
      $("#calendar-jump").focus();
      return;
    }
    const key=event.target.dataset.jumpDate;
    const offsets={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7};
    if (!key || !(event.key in offsets)) return;
    event.preventDefault();
    const next=P.addDays(key,offsets[event.key]), date=asDate(next);
    if (date.getFullYear()<1000 || date.getFullYear()>9998) return;
    jumpYear.value=date.getFullYear();
    jumpMonth.value=date.getMonth();
    drawJumpDays();
    jumpDays.querySelector('[data-jump-date="'+next+'"]').focus();
  });
  window.addEventListener("hashchange",()=>{
    const section=addressSection();
    if (section && !sectionTabs.has(section) && !pages.has(section)) return;
    pendingSection=sectionTabs.has(section) ? section : "";
    view=sectionTabs.get(section) || pages.get(section) || "calendar";
    render();
  });
  const menu=$("#workspace-menu");
  const setMenu=open=>menu.setAttribute("aria-expanded",String(open));
  const reportsMenu=$("#data-reports");
  document.addEventListener("focusin",event=>{
    if (menu.getAttribute("aria-expanded")==="true" && !event.target.closest(".masthead")) setMenu(false);
    if (!jumpPicker.hidden && !event.target.closest("#calendar-date-picker,#calendar-jump")) setJumpOpen(false);
    if (reportsMenu.open && !reportsMenu.contains(event.target)) reportsMenu.open=false;
  });
  $("#plan-picker").addEventListener("change",event=>{
    selectedPlanId=event.target.value;
    renderPlanSummary();
  });
  document.addEventListener("keydown",event=>{
    if (event.key==="Escape" && menu.getAttribute("aria-expanded")==="true") {
      setMenu(false);
      menu.focus();
    } else if (event.key==="Escape" && reportsMenu.open) {
      reportsMenu.open=false;
      $("#reports-label").focus();
    }
  });
  function selectCalendarDay(date) {
    selected=date;
    render();
    grid.querySelector('[data-select="'+date+'"]')?.focus({preventScroll:true});
  }
  document.addEventListener("click",e=>{
    const b=e.target.closest("button,[data-nav]");
    if (!jumpPicker.hidden && !e.target.closest("#calendar-date-picker,#calendar-jump")) setJumpOpen(false);
    if (b===menu) {setMenu(menu.getAttribute("aria-expanded")!=="true");return;}
    if (!e.target.closest(".masthead")) setMenu(false);
    if (!e.target.closest("#data-reports") || b?.dataset.nav) $("#data-reports").open=false;
    if (!b) {
      const day=e.target.closest("#calendar-grid .day[data-date]");
      if (day && signedIn() && !e.defaultPrevented &&
          !e.target.closest("a,input,select,textarea,label,summary,[contenteditable],[role=button]")) {
        selectCalendarDay(day.dataset.date);
      }
      return;
    }
    if(b.hasAttribute("data-close")){b.closest("dialog[open]")?.close();return;}
    if (b.id==="landing-explore") {
      if (!hosted || locked || memberSession()) return;
      try {
        if (!accounts.startDemo()) {
          landingMessage("Sign out of your rider account before starting the demo.");
          return;
        }
      } catch {
        landingMessage("The demo needs storage in this tab. Allow storage and try again.");
        return;
      }
      view="calendar";
      pendingSection="";
      window.history?.replaceState(null,"","#calendar");
      openDashboard().then(()=>{if (signedIn()) $("#page-title").focus();});
      return;
    }
    if (b.id==="demo-exit") {
      if (accounts?.isDemo()) accounts.logout().catch(()=>{});
      return;
    }
    if (b.id==="landing-signin") {
      if (memberSession()) board?.refresh();
      else if (officialSite) accounts.openLogin();
      else location.assign("https://jvsnotag.github.io/switchback/");
      return;
    }
    if (b.id==="landing-signout") {accounts?.logout().catch(()=>{});return;}
    if (!signedIn()) return;
    if (b.hasAttribute("data-home-today")) selected=today;
    if(b.dataset.manual){syncProvider(b.dataset.manual);return;}
    if(b.dataset.nav){
      if (b.tagName==="A" && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
      e.preventDefault();
      if (b.dataset.nav==="activities") window.RideLogs.showList();
      if (b.dataset.nav==="calendar" && !b.dataset.planWeek && period==="week") {
        period="month";
      }
      if (b.dataset.planWeek) {selected=b.dataset.planWeek;period="week";}
      if (b.dataset.nav==="plans" && b.dataset.planId) selectedPlanId=b.dataset.planId;
      setMenu(false);
      const section=b.dataset.section || "";
      const hash="#"+(section || pagePaths[b.dataset.nav]);
      pendingSection=section;
      view=b.dataset.nav;
      if (hash!==location.hash) window.history.pushState(null,"",hash);
      render();
      if (!section) $("#page-title").focus();
      return;
    }
    if (b.dataset.openWeek) {
      if (monday(selected) !== b.dataset.openWeek) selected = b.dataset.openWeek;
      period="week";
      render();
      $("#calendar-jump").focus();
      return;
    }
    if(b.id==="calendar-jump"){setJumpOpen(jumpPicker.hidden);return;}
    if(b.dataset.jumpDate){
      selected=b.dataset.jumpDate;
      if (period==="list") listRange="month";
      setJumpOpen(false);
      render();
      $("#calendar-jump").focus({preventScroll:true});
      return;
    }
    if(b.id==="smart-toggle"){
      b.setAttribute("aria-expanded",String(b.getAttribute("aria-expanded")!=="true"));
      sizeCalendar();
      return;
    }
    if(b.dataset.zoneWeek){openCalendarZones(calendarZoneWeeks.get(b.dataset.zoneWeek));return;}
    if (b.dataset.selection) {
      const selector=b.dataset.selection==="all" ? "[data-day-sessions]" : ".workout";
      const target=b.dataset.selection==="add" ? $("#calendar-workout-open") : grid.querySelector(".day.is-selected "+selector);
      if (target && !target.hidden) target.click();
      return;
    }
    if(b.dataset.daySessions){
      const cards=b.closest(".day").querySelectorAll(".workout");
      modal(modalHead("All sessions",weekday(b.dataset.daySessions))+'<div class="dialog-body"><div class="week-sessions day-session-list"></div></div>');
      const list=$("#dialog-content .day-session-list");
      for (const card of cards) {
        const copy=card.cloneNode(true);
        copy.draggable=false;
        list.append(copy);
      }
      return;
    }
    if(b.dataset.select){selectCalendarDay(b.dataset.select);return;}
    if(b.dataset.workout){planDetails(b.dataset.workout);return;}
    if(b.dataset.analyze){openActivity(b.dataset.analyze);return;}
    if(b.dataset.activity){activityDetails(b.dataset.activity);return;}
    if (b.dataset.garminDownload) {
      try {window.RideGarminFit.download(state.workouts.find(w=>w.id===b.dataset.garminDownload));}
      catch (error) {notify(error.message);}
      return;
    }
    if(b.dataset.zwiftDownload && (devicesReady || (hosted && boardLoaded))){window.RideDevices.download(b.dataset.zwiftDownload);return;}
    if (b.dataset.deleteRide) {previewDeleteRide(b.dataset.deleteRide);return;}
    if (b.id==="calendar-workout-open" && canEdit()) {
      window.RideWorkoutStudio.open(state,api,{mode:"calendar",date:selected<today ? today : selected,
        onScheduled(date) {
          selectCalendarDay(date);
        }});
      return;
    }
    if (b.id==="time-away-open" && canEdit()) {openTimeAway();return;}
    if (b.id==="planned-ride-open" && canEdit()) {plannedRideEditor(null);return;}
    if (b.dataset.removePlan && canEdit()) {reviewPlanRemoval(b.dataset.removePlan);return;}
    if (b.dataset.planMode && canEdit()) {window.RidePlanBuilder.open(state,api,{mode:b.dataset.planMode,planId:b.dataset.planId,step:b.dataset.planStep});return;}
    if (b.id==="workout-tools-open" && canEdit()) {
      window.RideWorkoutStudio.open(state,api,{mode:"create",date:selected<today?today:selected});return;
    }
    if (b.dataset.editSession && canEdit()) {
      const session=state.workouts.find(row=>row.id===b.dataset.editSession);
      if (window.RideWorkoutStudio.canEditScheduled(state,session,today))
        window.RideWorkoutStudio.open(state,api,{mode:"edit",workoutId:session.id,date:session.date});
      return;
    }
    if (b.dataset.suggestedFocus) {openWorkoutTools(undefined,b.dataset.suggestedFocus,b.dataset.workoutOffer);return;}
    if (b.dataset.alternate && canEdit()) {openWorkoutTools(b.dataset.alternate);return;}
    if (b.dataset.restoreWorkout) {
      const w=state.workouts.find(row=>row.id===b.dataset.restoreWorkout);
      if (!canRestoreWorkout(w)) return;
      const adaptive=window.RideAdaptive;
      const version=adaptive.workoutVersions(w)[Number(b.dataset.versionIndex)];
      if (!version || JSON.stringify(version.dose)!==b.dataset.versionKey) {
        notify("Workout history changed. Reopen the workout to see the latest versions.");
        return;
      }
      const restored=adaptive.restoreWorkoutVersion(w,version);
      if (applyPlan({workouts:state.workouts.map(row=>row===w?restored:row)})) {
        planDetails(w.id);
        notify("Workout version selected and pinned.");
      }
      return;
    }
    if (b.dataset.unpin && canEdit()) {
      const w=state.workouts.find(row=>row.id===b.dataset.unpin);
      if (!canMove(w) || !w.pinned) return;
      const released={...w};delete released.pinned;
      const result=replan(state.workouts.map(row=>row===w?released:row));
      if (applyPlan({workouts:result.workouts})) {close();notify("This workout can adapt again.");}
      return;
    }
    if(b.dataset.action==="undo" && canEdit()){
      if (!undoMove || state.workouts!==undoMove.after || state.activities!==undoMove.activities || state.wellness!==undoMove.wellness ||
          JSON.stringify(state.settings)!==undoMove.settings || trainingDate()!==undoMove.today) {
        undoMove=null;notify("Your training data changed. Undo is unavailable.");return;
      }
      if(applyPlan({workouts:undoMove.before})) notify("Previous schedule restored.");
      return;
    }
    if (b.id==="today") {
      period="month";
      selectCalendarDay(today);
      return;
    }
    if (b.dataset.monthStep) {
      const date=asDate(selected);
      const next=new Date(date.getFullYear(),date.getMonth()+Number(b.dataset.monthStep),1,12);
      if (next.getFullYear()<1000 || next.getFullYear()>9998) return;
      selected=localKey(next);
      period="month";
      render();
      return;
    }
    if(b.id==="public-retry" && hosted){if(board)board.refresh();else location.reload();}
    if(b.id==="public-use-cloud" && canEdit())board.resolve("cloud");
    if(b.id==="public-use-local" && canEdit())board.resolve("local");
    if(b.id==="connect")openConnections();
    if(b.id==="devices" && devicesReady)window.RideDevices.open();
  });
  const settingsForm=$("#settings-view");
  settingsForm.addEventListener("input",event=>{
    if (event.target===settingsForm.elements.timeZone) event.target.setCustomValidity("");
  });
  settingsForm.addEventListener("change",event=>{
    if (event.target===settingsForm.elements.timeZoneMode) {
      settingsForm.elements.timeZone.setCustomValidity("");
      syncSettingsForm(settingsForm);
    }
    applySettingsField(settingsForm,event.target);
  });
  settingsForm.addEventListener("keydown",event=>{
    const {ftp,timeZone}=settingsForm.elements;
    if (event.key!=="Enter" || event.isComposing || (event.target!==ftp && event.target!==timeZone)) return;
    event.preventDefault();
    applySettingsField(settingsForm,event.target);
  });
  settingsForm.addEventListener("reset",event=>{
    event.preventDefault();
    loadSettingsForm(settingsForm);
    syncSettingsForm(settingsForm);
    notify("Fields restored to their saved values.");
  });
  document.addEventListener("submit",e=>{
    if(e.target===settingsForm){e.preventDefault();return;}
    if(e.target.id==="move-session"){e.preventDefault();if(canEdit())previewMove(e.target.dataset.id,e.target.elements.target.value);}
  });
  function sizeCalendar() {
    if ($("#calendar-view").hidden || $("#app-shell").hidden) return;
    const card=$(".calendar-card");
    const viewportHeight=window.visualViewport?.height ?? window.innerHeight;
    const top=card.getBoundingClientRect().top+window.scrollY;
    const bottomPadding=parseFloat(window.getComputedStyle($("#workspace")).paddingBottom);
    card.style.setProperty("--calendar-height",Math.floor(viewportHeight-top-bottomPadding)+"px");
    const toggle=$("#smart-toggle");
    const expanded=toggle.getAttribute("aria-expanded")==="true";
    const review=!$("#smart-review").hidden;
    const signal=$("#smart-load-signal");
    toggle.hidden=!$("#calendar-view").classList.contains("month-overview") ||
      (!expanded && !review && $("#smart-saved-adjustments").hidden && signal.scrollHeight<=signal.clientHeight+1);
    toggle.textContent=expanded?"Collapse":review?"Review ride":"Details";
  }
  window.addEventListener("resize",sizeCalendar);
  window.visualViewport?.addEventListener("resize",sizeCalendar);
  if (window.ResizeObserver) {
    const calendarSizing=new ResizeObserver(sizeCalendar);
    for (const selector of [".masthead",".page-header","#manual-status","#public-board-bar"]) calendarSizing.observe($(selector));
  }
  const grid=$("#calendar-grid");
  // Arrow keys move focus without selecting a date or changing the draft workout.
  grid.addEventListener("keydown",event=>{
    const date=event.target.dataset.select;
    if (!date || !grid.classList.contains("month-grid") || event.altKey || event.metaKey || event.ctrlKey) return;
    const offset=(asDate(date).getDay()+6)%7;
    const delta={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7,Home:-offset,End:6-offset}[event.key];
    if (!Number.isInteger(delta)) return;
    event.preventDefault();
    const days=grid.querySelectorAll(".day-number[data-select]");
    const index=Array.prototype.indexOf.call(days,event.target);
    const next=days[Math.min(days.length-1,Math.max(0,index+delta))];
    if (!next || index<0 || next===event.target) return;
    event.target.tabIndex=-1;
    next.tabIndex=0;
    next.focus();
  });
  if (window.ResizeObserver) {
    const monthSizing=new ResizeObserver(()=>{
      if (grid.parentElement.clientWidth && grid.classList.contains("month-grid") &&
          grid.classList.contains("compact-month")!==compactMonth(grid)) render();
    });
    monthSizing.observe(grid.parentElement);
  }
  function loadWeekZoneDropdown(disclosure) {
    const week=calendarZoneWeeks.get(disclosure.dataset.zoneDisclosure);
    const recorded=disclosure.querySelector("[data-zone-recorded]");
    if (week && recorded) fillRecordedZones(week,recorded);
  }
  grid.addEventListener("toggle",e=>{
    if (e.target.open && e.target.dataset.zoneDisclosure) loadWeekZoneDropdown(e.target);
  },true);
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
    $("#public-board-bar").dataset.state=status.state;
    const mode = accounts.isDemo() ? "Demo · This tab only" : (accounts.username() || "Rider") + " · Private";
    const issue = {pending:"Unsaved changes",conflict:"Save conflict",missing:"Calendar unavailable",error:"Calendar error"}[status.state];
    $("#public-board-status").textContent = [mode,issue,status.message].filter(Boolean).join(" · ");
    $("#public-retry").hidden = !["pending","missing","error"].includes(status.state);
    $("#public-use-cloud").hidden = !editable || status.state !== "conflict";
    $("#public-use-local").hidden = !editable || status.state !== "conflict";
  }

  function savePublic() {
    if (!hosted || !canEdit()) return false;
    // The status bar tracks network confirmation, retries and conflicts.
    // Reject invalid edits here so the editor can stay open and roll back.
    let message="This change could not be saved. Check the calendar size and try again.";
    try {
      if (board.enqueueSave(window.RidePublicBoard.fromState(state))) return true;
    } catch {
      message="This change could not be saved. Check your entries and remove any links or file paths from names.";
    }
    const body=$("#dialog").open && $("#dialog-content .dialog-main");
    if (body) {
      let error=body.querySelector("[data-save-error]");
      if (!error) {
        error=document.createElement("p");
        error.dataset.saveError="";
        error.className="notice";
        error.setAttribute("role","alert");
        body.prepend(error);
      }
      error.textContent=message;
    } else notify(message,true);
    return false;
  }

  function applyPublicData(doc) {
    if (!signedIn()) return;
    Object.assign(state,window.RidePublicBoard.toState(doc));
    // Keep calendar previews, workout editors and the sync runner on the same
    // ride-specific thresholds without writing reports into the board.
    state.activities=window.RideAdaptive.withRecordedFtp(state.activities,riderReports.rides);
    const changed=boardWritable && autoZoneChanged();
    if (changed) useDeviceZone();
    updateTrainingDay();
    // Seeded boards and earlier app versions can carry an older forecast. Show
    // the current one immediately, preserving the stored board until a rider edit.
    state.workouts=replan(state.workouts).workouts;
    refreshRecords();
    boardLoaded = true;
    undoMove = null;
    render();
    window.RideConnect.refreshView?.();
    // Persist the detected zone for background jobs even if this rider never edits a ride.
    if (changed && board?.save) board.save({...doc,settings:{...doc.settings,timeZone:riderZone(),timeZoneMode:"auto"}});
  }


  function lockWorkspace() {
    $("#calendar-selection").textContent="";
    stopProfileRequest();
    lastDeviceZone="";
    sessionGeneration++; manualAction="";manualMessage="";manualSource="";manualState=""; $("#manual-status").textContent="";
    locked=true;
    $("#app-shell").hidden=true;
    $("#landing").hidden=false;
    close();
    $(".workout-picker[open]")?.close();
    clearAccountPage();
    clearAdminPage();
    window.RideWorkoutWorkspace?.reset();
    window.RideLogs?.reset?.();
    settingsLoaded=false;
    settingsForm.elements.timeZone.value="";
    settingsForm.elements.ftp.value="";
    $("#rider-zone-options").replaceChildren();
    importedRecordings.clear();garminDetails.clear();
    zoneRequests.clear();
    calendarZoneWeeks.clear();
    delete $("#plan-summary").dataset.timelinePlan;
    setMenu(false);
    if ($("#smart-dialog").open) $("#smart-dialog").close();
    clearTimeout(notificationTimer);
    $("#toast").hidden=true;
    $("#toast").textContent="";
    historicalActivities=[]; riderReports={}; reportsRevision=null;
    for (const field of Object.keys(state)) delete state[field];
    Object.assign(state,{version:1,workouts:[],...D.initial(),settings:{ftp:null},nutrition:{days:{}}});
    visibleActivities=state.activities;
    savedWorkouts=state.workouts; savedActivities=state.activities;
    undoMove=null; boardLoaded=false; boardWritable=false; dragId=""; selectedPlanId="";
    for (const selector of ["#calendar-grid","#smart-day-label","#smart-saved-adjustments","#secondary-view","#dialog-content",
      "#smart-summary","#smart-review","#smart-load-signal","#page-subtitle","#public-board-status","#plan-summary","#plan-picker"]) {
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
    $("#landing-explore").hidden=memberSession();
    $("#landing-demo-note").hidden=memberSession();
  }
  async function openDashboard() {
    landingMessage(accounts.isDemo() ? "Opening the demo…" : "Opening your private dashboard.");
    board = openMemberBoard();
    await board.refresh();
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
        if (accounts.isDedicatedAdmin()) {
          if (!adminController) view="admin";
          if (view==="admin") window.history?.replaceState(null,"","#admin");
          $("#public-board-bar").hidden=true;
          render();
          return;
        }
        initializeTools();
        const transport = {
          canEdit:()=>signedIn(),
          async read() {
            const {board:document,revision,history,writable,reports} = await accounts.readEditableBoard();
            if (!Number.isSafeInteger(revision) || revision < 0 || !signedIn()) throw new Error("Invalid calendar revision.");
            boardWritable = writable !== false;
            if (accounts.username() === "notag" && history?.version === 1 && Array.isArray(history.activities)) {
              historicalActivities = history.activities;
            }
            if (reportsRevision !== revision) {
              reportsRevision = revision;
              riderReports = reports || {};
              if (boardLoaded) {
                // A revision can change the private report without a board edit.
                const activities=window.RideAdaptive.withRecordedFtp(state.activities,riderReports.rides || []);
                if (activities!==state.activities) {
                  state.activities=activities;
                  state.workouts=replan(state.workouts).workouts;
                  undoMove=null;
                }
              }
              refreshRecords();
              if (boardLoaded && view!=="help") render();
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
      accounts = window.SwitchbackAccounts.create({...api,allowAccounts:officialSite,onSessionEnd:lockWorkspace,demoToday:()=>today,
        refreshBoard:()=>board?.refresh()});
      if (memberSession()) {
        await openDashboard();
        return;
      }
      landingMessage("");
      return;
    }
    initializeTools();
    if (autoZoneChanged()) {useDeviceZone();persist();}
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
