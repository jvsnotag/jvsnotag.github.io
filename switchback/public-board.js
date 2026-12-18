/* Schema and revision-aware transport for an authenticated rider dashboard. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(root, require("./zwift.js"), require("./planner.js"), require("./workout-library.js"));
  } else root.RidePublicBoard = factory(root, root.RideZwift, root.RidePlanner, root.RideWorkoutLibrary);
})(typeof window === "undefined" ? globalThis : window, function (root, zwift, planner, library) {
  "use strict";
  const LIMIT = 8 * 1024 * 1024;
  const metricFields = ["minutes","movingMinutes","km","np","avgPower","kcal","activeKcal","tss"];
  const privateText = /(?:https?:\/\/|www\.|file:\/\/|github_pat_|\bgh[pousr]_[a-z0-9]{12,}|\bGCDC_|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:Bearer|ApiKey)\s+\S{8,}|[a-z]:[\\/]|\\\\[\w.-]+\\)/i;
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const bad = what => { throw new Error("The dashboard has an invalid " + what + "."); };
  const copy = value => JSON.parse(JSON.stringify(value));
  const compare = (a,b) => a < b ? -1 : a > b ? 1 : 0;

  const types = new Set(["endurance", "threshold", "vo2", "tempo", "recovery", "rest", "race", "strength"]);

  const badPlan = () => new Error("The schedule contains an invalid workout.");

  const approaches = new Set(["Conservative","Moderate","Balanced","Demanding","Aggressive"]);
  const adaptiveFlags = ["extension","fatigueDetection","workoutSwap","followUp"];

  function safeLabel(value, limit = 240) {
    return typeof value === "string" && value.trim().length > 0 && value.length <= limit && !privateText.test(value);
  }

  function adaptiveSettings(raw) {
    if (!object(raw)) bad("smart training settings");
    const result = {};
    if (raw.approach !== undefined) {
      if (!approaches.has(raw.approach)) bad("training approach");
      result.approach = raw.approach;
    }
    if (raw.zoneApproaches != null) {
      if (!object(raw.zoneApproaches)) bad("approach by workout type");
      result.zoneApproaches = {};
      for (const [zone, approach] of Object.entries(raw.zoneApproaches)) {
        if (!["endurance","tempo","threshold","vo2"].includes(zone) || !approaches.has(approach)) bad("approach by workout type");
        result.zoneApproaches[zone] = approach;
      }
    }
    for (const flag of adaptiveFlags) if (raw[flag] !== undefined) {
      if (typeof raw[flag] !== "boolean") bad("smart training preference");
      result[flag] = raw[flag];
    }
    return result;
  }

  const rideModes = new Set(["indoor","outdoor","solo","group","zwift-race"]);
  const priorities = new Set(["A","B","C"]);
  const planKey = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value) && safeLabel(value);
  const integerIn = (value,min,max) => Number.isInteger(value) && value >= min && value <= max;

  function planWorkoutFields(raw) {
    const fields = {};
    for (const key of ["planId","eventId"]) if (raw[key] !== undefined) {
      if (!planKey(raw[key])) throw badPlan();
      fields[key] = raw[key];
    }
    if (raw.rideMode !== undefined) {
      if (!rideModes.has(raw.rideMode)) throw badPlan();
      fields.rideMode = raw.rideMode;
    }
    if (raw.eventPriority !== undefined) {
      if (!priorities.has(raw.eventPriority) || raw.type !== "race") throw badPlan();
      fields.eventPriority = raw.eventPriority;
    }
    return fields;
  }

  function weeklySchedule(schedule) {
    if (!Array.isArray(schedule) || schedule.length < 1 || schedule.length > 7) bad("weekly schedule");
    const days = new Set();
    return schedule.map(s => {
      if (!object(s) || !integerIn(s.day,0,6) || days.has(s.day) || !integerIn(s.minutes,15,600) ||
          !rideModes.has(s.mode) || !["endurance","long","quality"].includes(s.role)) bad("weekly workout");
      days.add(s.day);
      return {day:s.day,minutes:s.minutes,mode:s.mode,role:s.role};
    });
  }

  function planSettings(raw) {
    if (!object(raw) || !safeLabel(raw.eventName,80) || !["gravel","endurance","threshold","vo2","maintain"].includes(raw.goal) ||
        !number(raw.weeklyHours) || raw.weeklyHours < 1 || raw.weeklyHours > 25 ||
        !Array.isArray(raw.weekdays) || !raw.weekdays.length || raw.weekdays.length > 7 ||
        raw.weekdays.some(d => !Number.isInteger(d) || d < 0 || d > 6) ||
        new Set(raw.weekdays).size !== raw.weekdays.length) bad("training plan settings");
    const startDate = date(raw.startDate), eventDate = date(raw.eventDate);
    if (startDate > eventDate) bad("training plan dates");
    const plan = {startDate,eventDate,goal:raw.goal,eventName:raw.eventName,
      weekdays:[...raw.weekdays].sort((a,b)=>a-b),weeklyHours:raw.weeklyHours};
    // Older saved plans contain only the fields above. Keep their serialized form intact.
    if (raw.id !== undefined) {
      if (!planKey(raw.id)) bad("training plan ID");
      plan.id = raw.id;
    }
    if (raw.name !== undefined) {
      if (!safeLabel(raw.name,80)) bad("training plan name");
      plan.name = raw.name;
    }
    if (raw.mode !== undefined) {
      if (!["event","fitness"].includes(raw.mode)) bad("training plan mode");
      plan.mode = raw.mode;
    }
    if (raw.phase !== undefined) {
      if (raw.mode !== "fitness" || !["Base","Build","Specialty"].includes(raw.phase)) bad("standalone training phase");
      plan.phase = raw.phase;
    }
    if (raw.discipline !== undefined) {
      if (!["road","gravel","mtb","cyclocross","indoor"].includes(raw.discipline)) bad("training discipline");
      plan.discipline = raw.discipline;
    }
    if (raw.approach !== undefined) {
      if (!approaches.has(raw.approach)) bad("training approach");
      plan.approach = raw.approach;
    }
    if (raw.eventMinutes !== undefined) {
      if (!integerIn(raw.eventMinutes,raw.mode === "fitness" ? 0 : 1,2880)) bad("goal event duration");
      plan.eventMinutes = raw.eventMinutes;
    }
    if (raw.events !== undefined) {
      if (!Array.isArray(raw.events) || raw.events.length > 40) bad("training events");
      const ids = new Set();
      plan.events = raw.events.map(e => {
        if (!object(e) || !planKey(e.id) || ids.has(e.id) || !safeLabel(e.name,80) ||
            !priorities.has(e.priority) || !integerIn(e.minutes,1,2880)) bad("training event");
        const when = date(e.date);
        if (when < startDate || when > eventDate) bad("training event date");
        ids.add(e.id);
        const event = {id:e.id,name:e.name,date:when,minutes:e.minutes,priority:e.priority};
        for (const [key,limit] of [["goalTime",80],["venue",160]]) {
          if (e[key] === undefined) continue;
          if (e[key] !== "" && !safeLabel(e[key],limit)) bad("training event " + key);
          event[key] = e[key];
        }
        return event;
      });
    }
    if (raw.schedule !== undefined) {
      plan.schedule = weeklySchedule(raw.schedule);
      if (plan.schedule.length !== plan.weekdays.length || plan.schedule.some(s => !plan.weekdays.includes(s.day)))
        bad("available riding days");
    }
    if (raw.targets !== undefined) plan.targets = planner.targetSettings(raw.targets,startDate,eventDate);
    if (raw.recommendedWeek !== undefined) {
      const week = raw.recommendedWeek;
      if (!object(week) || !number(week.weeklyHours) || week.weeklyHours < 1 || week.weeklyHours > 25)
        bad("recommended weekly training time");
      plan.recommendedWeek = {weeklyHours:week.weeklyHours,schedule:weeklySchedule(week.schedule)};
    }
    if (raw.timeOff !== undefined) {
      if (!Array.isArray(raw.timeOff) || raw.timeOff.length > 40) bad("time off");
      plan.timeOff = raw.timeOff.map(period => {
        if (!object(period)) bad("time off");
        const from = date(period.startDate), to = date(period.endDate);
        if (from > to || from < startDate || to > eventDate) bad("time off dates");
        return {startDate:from,endDate:to};
      });
    }
    return plan;
  }

  function seasonPlans(raw) {
    if (!Array.isArray(raw) || raw.length > 40) bad("saved training plans");
    const plans = raw.map(planSettings);
    const ids = new Set();
    let previousEnd = "";
    for (const plan of [...plans].sort((a,b) => compare(a.startDate,b.startDate))) {
      if (!plan.id || ids.has(plan.id)) bad("saved training plan ID");
      if (plan.startDate <= previousEnd) bad("overlapping training plan dates");
      ids.add(plan.id);
      previousEnd = plan.eventDate;
    }
    return plans;
  }

  function screenSteps(steps) {
    if (steps.some(s=>s.label && !safeLabel(s.label,80))) bad("workout step label");
  }
  function workoutLibrary(raw) {
    const result=library.library(raw);
    for (const t of result.templates) {
      if (!safeLabel(t.id,100) || !safeLabel(t.name,80) || privateText.test(t.description)) bad("workout template");
      screenSteps(t.steps);
    }
    return result;
  }
  function workoutStructure(row) {
    const structure=library.validateStructure(row.structure);
    screenSteps(structure.steps);
    if (!planKey(structure.templateId) || library.zones[structure.focus]!==row.type || row.plannedRide) throw badPlan();
    const m=library.metrics(structure);
    if (Math.abs(row.minutes*60-m.seconds)>0.00001 || row.ifactor!==m.ifactor || row.tss!==m.tss)
      throw Error("Workout duration, intensity and load must match its steps.");
    return structure;
  }

  function prescriptionFields(base) {
    if (!object(base) || !types.has(base.type) || !safeLabel(base.title) || !number(base.minutes)) throw badPlan();
    const baseline = {type:base.type,title:base.title,minutes:base.minutes};
    for (const key of ["ifactor","tss"]) if (base[key] != null) {
      if (!number(base[key])) throw badPlan();
      baseline[key] = base[key];
    }
    if (base.notes != null) {
      if (typeof base.notes !== "string" || base.notes.length > 4000 || privateText.test(base.notes)) throw badPlan();
      baseline.notes = base.notes;
    }
    if (base.structure!=null) baseline.structure=workoutStructure(base);
    return baseline;
  }

  function adaptation(raw) {
    if (!object(raw) || !safeLabel(raw.reason,600) || !["reduce","easy","rest","extend"].includes(raw.level)) throw badPlan();
    return {base:prescriptionFields(raw.base),reason:raw.reason,level:raw.level};
  }

  function workoutHistory(raw) {
    if (!Array.isArray(raw) || raw.length>12) throw badPlan();
    return raw.map(version=>{
      if (!object(version)) throw badPlan();
      const entry={dose:prescriptionFields(version.dose)};
      if (version.adaptive!=null) entry.adaptive=adaptation(version.adaptive);
      return entry;
    });
  }

  function followUp(raw) {
    if (!object(raw) || !["replace","keep"].includes(raw.choice) || !Array.isArray(raw.activityIds) ||
        !raw.activityIds.length || raw.activityIds.length > 100 || raw.activityIds.some(id => !safeLabel(id))) throw badPlan();
    return {choice:raw.choice,activityIds:[...new Set(raw.activityIds)].sort()};
  }

  function projectWorkouts(workouts) {
    if (!Array.isArray(workouts)) throw badPlan();
    const ids = new Set();
    return workouts.map(w => {
      if (!w || typeof w.id !== "string" || !w.id || ids.has(w.id) ||
          typeof w.title !== "string" || !w.title || !types.has(w.type) ||
          typeof w.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(w.date) || !number(w.minutes)) throw badPlan();
      const date = new Date(w.date + "T00:00:00Z");
      if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== w.date) throw badPlan();
      ids.add(w.id);
      const row = {id:w.id, date:w.date, title:w.title, type:w.type, minutes:w.minutes, ...planWorkoutFields(w)};
      if (w.type === "race") {
        for (const key of ["venue", "goalTime"]) {
          if (w[key] == null) continue;
          if (typeof w[key] !== "string") throw badPlan();
          row[key] = w[key];
        }
      }
      for (const key of ["ifactor", "tss", "maxMinutes", "notes", "phase", "fixed", "done", "estimated", "pinned"]) {
        if (w[key] == null) continue;
        const valid = ["ifactor", "tss", "maxMinutes"].includes(key) ? number(w[key]) :
          ["notes", "phase"].includes(key) ? typeof w[key] === "string" : typeof w[key] === "boolean";
        if (!valid) throw badPlan();
        row[key] = w[key];
      }
      if (w.structure != null) row.structure=workoutStructure(w);
      if (w.adaptive != null) row.adaptive = adaptation(w.adaptive);
      if (w.workoutHistory != null) row.workoutHistory=workoutHistory(w.workoutHistory);
      if (w.followUp != null) row.followUp = followUp(w.followUp);
      if (w.plannedRide != null) {
        const startTime = w.plannedRide.startTime;
        if (!object(w.plannedRide) || typeof startTime !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime) ||
            w.fixed !== true || w.minutes <= 0 || ["rest","race","strength"].includes(w.type)) throw badPlan();
        row.plannedRide = {startTime};
        const kind = w.plannedRide.kind;
        if (kind !== undefined) {
          if (typeof kind !== "string" || !Object.hasOwn(planner.rideTypes, kind) || planner.rideTypes[kind].zone !== w.type) throw badPlan();
          row.plannedRide.kind = kind;
        }
      }
      return row;
    });
  }

  const strings = ["id","title","sport","activityType","source","tssSource","startLocal","startTime"];
  const metrics = metricFields;
  const measures = ["weightKg","hrv","restingHR","sleepMinutes"];
  const number = v => typeof v === "number" && Number.isFinite(v) && v >= 0;

  const badTraining = () => { throw new Error("Training history contains an unsupported record. The shared file was left intact."); };

  function string(value) {
    if (typeof value !== "string" || !value.trim() ||
        /github_pat_|\bgh[pousr]_[A-Za-z0-9]{16,}|\b(?:Bearer|ApiKey)\s+\S{12,}/i.test(value)) badTraining();
    return value;
  }
  function date(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) badTraining();
    const instant = new Date(value + "T00:00:00Z");
    if (!Number.isFinite(+instant) || instant.toISOString().slice(0,10) !== value) badTraining();
    return value;
  }
  function knownKeys(row, fields) {
    if (Object.keys(row).some(key => !fields.includes(key))) badTraining();
  }
  function activity(row, strict) {
    if (!object(row)) badTraining();
    if (strict) knownKeys(row, ["date","aliases",...strings,...metrics]);
    const result = {date:date(row.date),id:string(row.id),title:string(row.title)};
    if (!number(row.minutes)) badTraining();
    for (const key of strings) if (row[key] != null && row[key] !== "") result[key] = string(row[key]);
    for (const key of metrics) {
      const value = key === "avgPower" && !strict ? row.avgPower ?? row.avgWatts : row[key];
      if (value == null) continue;
      if (!number(value)) badTraining();
      result[key] = value;
    }
    if (row.aliases != null) {
      if (!Array.isArray(row.aliases)) badTraining();
      const aliases = [...new Set(row.aliases.map(string))].filter(id => id !== row.id).sort();
      if (aliases.length) result.aliases = aliases;
    }
    return result;
  }
  function wellness(row, strict) {
    if (!object(row)) badTraining();
    if (strict) knownKeys(row, ["date","weightTime",...measures]);
    const result = {date:date(row.date)};
    for (const key of measures) {
      if (row[key] == null) continue;
      if (!number(row[key])) badTraining();
      result[key] = row[key];
    }
    if (row.weightTime != null) {
      if (!Number.isFinite(Date.parse(string(row.weightTime)))) badTraining();
      result.weightTime = row.weightTime;
    }
    return result;
  }
  function rows(input, normalize, key, strict) {
    if (!Array.isArray(input)) badTraining();
    const ids = new Set();
    const result = input.map(raw => {
      const row = normalize(raw, strict);
      if (ids.has(row[key])) badTraining();
      ids.add(row[key]);
      return row;
    });
    return result.sort((a,b) => compare(a.date,b.date) || compare(a[key],b[key]));
  }
  function trainingSnapshot(source, strict = false) {
    if (!object(source)) badTraining();
    if (strict) {
      knownKeys(source, ["version","activities","wellness","ftp"]);
      if (source.version !== 1 || !Object.hasOwn(source, "ftp")) badTraining();
    }
    const ftp = source.ftp ?? null;
    if (ftp !== null && !(number(ftp) && ftp > 0)) badTraining();
    return {version:1, activities:rows(source.activities,activity,"id",strict),
      wellness:rows(source.wellness,wellness,"date",strict), ftp};
  }

  function fields(row, keys) {
    const result = {};
    for (const key of keys) if (Object.hasOwn(row,key)) result[key] = row[key];
    return result;
  }
  function publicText(row, required = []) {
    for (const [key,value] of Object.entries(row)) {
      if (typeof value !== "string" || !privateText.test(value)) continue;
      if (required.includes(key)) bad("public " + key);
      delete row[key];
    }
    return row;
  }
  function targets(source, keys) {
    if (!object(source)) bad("settings object");
    const result = publicText(fields(source, keys));
    for (const [key,value] of Object.entries(result)) {
      if (value === null) continue;
      if (key === "proteinTargetG") {
        if (typeof value !== "string" || value.length > 30) bad("protein target");
      } else if (key === "includeActiveCalories") {
        if (typeof value !== "boolean") bad("calorie preference");
      } else if (typeof value !== "number" || !Number.isFinite(value) || value < 0) bad("nutrition value");
    }
    return result;
  }
  function garminReadings(entries) {
    if (!Array.isArray(entries) || entries.length>3650) bad("Garmin history");
    const limits={acute:100000,chronic:100000,ratio:100,lowAerobic:100000,highAerobic:100000,
      anaerobic:100000,aerobicEndurance:100,aerobicCapacity:100,anaerobicCapacity:100};
    const seen=new Set();
    return entries.map(row=>{
      if (!object(row) || seen.has(row.date)) bad("Garmin reading");
      const result={date:date(row.date)};
      seen.add(row.date);
      for (const [key,value] of Object.entries(row)) {
        if (key==="date") continue;
        if (key==="status" || key==="focus") {
          if (!safeLabel(value,64) || /[\x00-\x1f\x7f]/.test(value)) bad("Garmin label");
          result[key]=value.trim();
        } else {
          if (!Object.hasOwn(limits,key) || !Number.isFinite(value) || value<0 || value>limits[key]) bad("Garmin metric");
          result[key]=value;
        }
      }
      if (Object.keys(result).length===1) bad("empty Garmin reading");
      return result;
    }).sort((a,b)=>compare(a.date,b.date));
  }
  function activityMetadata(entries) {
    if (!Array.isArray(entries) || entries.length>15000) bad("activity edits");
    const limits={title:160,sport:64,subtype:64,gear:100,tags:240,description:2000};
    const ids=new Set();
    const rows=entries.map(row=>{
      if (!object(row) || !safeLabel(row.activityId) || ids.has(row.activityId)) bad("activity edit");
      ids.add(row.activityId);
      const result={activityId:row.activityId};
      for (const [key,value] of Object.entries(row)) {
        if (key==="activityId") continue;
        if (key==="trainer") {
          if (typeof value!=="boolean") bad("trainer setting");
        } else {
          if (!Object.hasOwn(limits,key) || typeof value!=="string" || value.length>limits[key] ||
              ((key==="sport" || key==="title") && !value.trim())) bad("activity "+key);
        }
        result[key]=value;
      }
      return result;
    });
    return rows.sort((a,b)=>compare(a.activityId,b.activityId));
  }
  function fromState(state) {
    if (!object(state) || !Array.isArray(state.activities) || !Array.isArray(state.wellness)) bad("training record");
    const workouts = projectWorkouts(state.workouts).map(w => publicText(w, ["id","title"]));
    workouts.sort((a,b) => compare(a.date,b.date) || compare(a.id,b.id));
    const activities = state.activities.map(a => {
      if (!object(a)) bad("activity");
      return publicText(fields(a, ["date",...strings,...metricFields]), ["id","title"]);
    });
    const wellness = state.wellness.map(w => {
      if (!object(w)) bad("wellness row");
      return fields(w, ["date","weightKg","restingHR","hrv","sleepMinutes"]);
    });
    const settings = targets(state.settings || {}, ["weightGoalLb","proteinTargetG"]);
    if (state.settings?.outdoorDelivery !== undefined) {
      if (typeof state.settings.outdoorDelivery !== "boolean") bad("outdoor workout delivery");
      settings.outdoorDelivery=state.settings.outdoorDelivery;
    }
    if (state.settings?.timeZone !== undefined || state.settings?.timeZoneMode !== undefined) {
      if (!planner.clock.validZone(state.settings.timeZone) ||
          !["auto","fixed"].includes(state.settings.timeZoneMode)) bad("rider time zone");
      settings.timeZone=state.settings.timeZone;
      settings.timeZoneMode=state.settings.timeZoneMode;
    }
    if (state.settings?.garminReadings != null) settings.garminReadings=garminReadings(state.settings.garminReadings);
    if (state.settings?.activityMetadata != null) settings.activityMetadata=activityMetadata(state.settings.activityMetadata);
    if (state.settings?.rideReviews != null) {
      settings.rideReviews=library.reviews(state.settings.rideReviews);
      if (settings.rideReviews.some(review=>!safeLabel(review.activityId))) bad("ride review activity");
    }
    if (state.settings?.workoutLibrary != null) settings.workoutLibrary = workoutLibrary(state.settings.workoutLibrary);
    if (state.settings?.adaptive != null) settings.adaptive = adaptiveSettings(state.settings.adaptive);
    if (state.settings?.plan != null) settings.plan = planSettings(state.settings.plan);
    if (state.settings?.plans != null) settings.plans = seasonPlans(state.settings.plans);
    const food = state.nutrition || {};
    const nutrition = {days:{}, ...targets(food, ["baseKcal","includeActiveCalories","weightGoalLb","proteinTargetG"])};
    const days = food.days ?? {};
    if (!object(days)) bad("nutrition calendar");
    for (const date of Object.keys(days).sort()) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) bad("nutrition date");
      const day = new Date(date + "T00:00:00Z");
      if (!Number.isFinite(+day) || day.toISOString().slice(0,10) !== date) bad("nutrition date");
      nutrition.days[date] = targets(days[date], ["intakeKcal","proteinG"]);
    }
    const training = trainingSnapshot({activities,wellness,ftp:state.settings?.ftp ?? null});
    return {version:1, workouts, zwift:zwift.packagePlan(workouts), training, nutrition, settings};
  }
  function same(a,b) {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== "object" || typeof b !== "object" ||
        Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b,key) && same(a[key],b[key]));
  }
  function stateFields(doc) {
    return {workouts:doc.workouts,activities:doc.training.activities,wellness:doc.training.wellness,
      settings:{...doc.settings,ftp:doc.training.ftp},nutrition:doc.nutrition};
  }
  function canonicalDocument(doc) {
    if (!object(doc) || doc.version !== 1 || !object(doc.training) || !object(doc.settings) || !object(doc.nutrition)) bad("document");
    trainingSnapshot(doc.training, true);
    const canonical = fromState(stateFields(doc));
    if (!same(doc, canonical)) bad("field or derived workout file");
    if (new TextEncoder().encode(JSON.stringify(doc)).length > LIMIT) bad("document size");
    return canonical;
  }
  function validateDocument(doc) {
    canonicalDocument(doc);
    return true;
  }
  function toState(doc) {
    validateDocument(doc);
    return copy(stateFields(doc));
  }
  function isHosted() {
    const location = root.location;
    return location?.protocol === "https:" && location.hostname === "jvsnotag.github.io" &&
      (location.pathname === "/switchback" || location.pathname.startsWith("/switchback/"));
  }

  function create({editor, onData, onStatus = () => {}}) {
    let base = null, draft = null, conflict = null;
    let active = false, generation = 0, chain = Promise.resolve(), refreshing = null;
    let status = {state:"locked",message:"Sign in to open your dashboard.",loaded:false,dirty:false};
    const owner = () => !!editor?.canEdit();
    function show(state, message) {
      status = {state,message,loaded:!!base,dirty:!!draft};
      onStatus({...status});
    }
    function checked(value, sha = null) {
      const doc = canonicalDocument(value);
      return {doc,text:JSON.stringify(doc),sha};
    }
    function apply(record, force = false) {
      const changed = record?.text !== base?.text;
      base = record;
      draft = conflict = null;
      if (record && (force || changed)) onData(copy(record.doc));
      show(record ? "ready" : "missing", record ? "Your dashboard is up to date." : "Your dashboard is unavailable.");
    }
    async function fromApi() {
      const file = await editor.read();
      return file ? checked(file.value,file.sha) : null;
    }
    function markConflict(remote, message) {
      conflict={sha:remote?.sha ?? null, text:remote?.text ?? null, draft:draft.text};
      show("conflict", message || "Your saved dashboard changed. Choose which version to keep.");
      return false;
    }
    async function reconcile(epoch, choice) {
      if (!owner() || epoch !== generation) return false;
      const remote = await fromApi();
      if (!owner() || epoch !== generation) return false;
      if (!draft) {
        apply(remote);
        return !!base;
      }
      if (draft.text === remote?.text) { apply(remote); return true; }
      if (choice) {
        if (choice.sha !== (remote?.sha ?? null) || choice.draft !== draft.text || choice.text !== (remote?.text ?? null)) {
          return markConflict(remote,"The dashboard changed again. Review the two versions before choosing.");
        }
        if (choice.which === "cloud") { apply(remote,true); return !!base; }
      } else if (conflict) {
        show("conflict","Your saved dashboard and draft differ. Choose which version to keep.");
        return false;
      } else if (!base || remote?.text !== base.text) return markConflict(remote);

      const saving=draft;
      show("saving","Saving changes.");
      let sha;
      try { sha=await editor.write(remote?.sha ?? null, copy(saving.doc)); }
      catch (error) {
        if (!owner() || epoch !== generation) return false;
        if (![409,412,422].includes(error.status)) throw error;
        const current=await fromApi();
        if (!owner() || epoch !== generation) return false;
        if (current?.text===draft.text) {apply(current);return true;}
        return markConflict(current);
      }
      if (!owner() || epoch!==generation) return false;
      base={...saving,sha}; conflict=null;
      if (saving===draft) draft=null;
      show(draft ? "pending" : "ready",draft ? "A newer edit is waiting to save." : "Changes saved.");
      return true;
    }
    function queue(choice) {
      const epoch=generation;
      const execute=async () => {
        if(epoch!==generation) return false;
        try { return await reconcile(epoch,choice); }
        catch {
          if(epoch===generation) {
            if(draft) show("pending","Changes are waiting in this tab. Keep it open to retry saving.");
            else show("error","Could not load your dashboard. Refresh to try again.");
          }
          return false;
        }
      };
      chain=chain.then(execute,execute);
      return chain;
    }
    function refresh() {
      if (!owner()) return Promise.resolve(false);
      if (!refreshing) {
        const request=queue();
        refreshing=request;
        request.finally(()=>{if(refreshing===request)refreshing=null;});
      }
      return refreshing;
    }
    // Synchronous editors need to know whether a valid draft entered the queue.
    // Keep any earlier draft and its retry or conflict controls on rejection.
    function enqueueSave(doc) {
      if (!owner() || !base) return null;
      try { draft=checked(doc); }
      catch {
        if (!draft) show("error","This change contains unsupported data and could not be saved.");
        return null;
      }
      show(conflict?"conflict":"pending",conflict?"Choose which version to keep.":"Changes are waiting to save.");
      return queue();
    }
    function save(doc) {
      return enqueueSave(doc) ?? Promise.resolve(false);
    }
    function resolve(which) {
      if(!owner() || !conflict || !["cloud","local"].includes(which)) return Promise.resolve(false);
      return queue({...conflict,which});
    }
    function discard() {
      generation++;
      base=draft=conflict=refreshing=null;
      chain=Promise.resolve();
      if (owner()) return refresh();
      show("locked","Sign in to open your dashboard.");
      return Promise.resolve(false);
    }
    function init() {
      if(!active) {
        active=true;
        const visible=()=>{if(!root.document.hidden)return refresh();};
        root.addEventListener("focus",visible);root.addEventListener("online",visible);
        root.document.addEventListener("visibilitychange",visible);root.setInterval(visible,60000);
        show(owner() ? "loading" : "locked", owner() ? "Loading your dashboard." : "Sign in to open your dashboard.");
      }
      return refresh();
    }
    return {init,refresh,enqueueSave,save,resolve,discard,status:()=>({...status})};
  }
  return {create,isHosted,fromState,toState,validateDocument,activityMetadata,garminReadings,planSettings,seasonPlans,planWorkoutFields,workoutLibrary,workoutStructure};
});
