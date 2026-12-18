/* Same daily load model for calendar edits and the unattended Garmin publisher. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./workout-library.js"), require("./planner.js").clock);
  else root.RideAdaptive = factory(root.RideWorkoutLibrary, root.RidePlanner.clock);
})(typeof globalThis === "undefined" ? this : globalThis, function (library, clock) {
  "use strict";

  const DAY = 86400000;
  const DOSE = ["title", "type", "minutes", "ifactor", "tss", "notes", "structure"];
  const QUALITY = new Set(["threshold", "tempo", "vo2"]);
  const BIKE = new Set([...QUALITY, "endurance", "recovery"]);
  const ZONE_APPROACHES = new Set([...QUALITY, "endurance"]);
  const LEVELS = ["normal", "reduce", "easy", "rest"];
  const defaults = Object.freeze({approach:"Balanced", extension:true, fatigueDetection:true, workoutSwap:true, followUp:true});
  const APPROACH = {conservative: 0.84, moderate: 0.92, balanced: 1, demanding: 1.08, aggressive: 1.16};
  const STEADY = "Steady, conversational riding on a flat route or with an easy Zwift group.";
  const RECOVERY = "Keep the pedals turning easily and skip the surges. Full rest is an option.";
  const round = n => Math.round(n * 10) / 10;
  const cap = (n, min, max) => Math.max(min, Math.min(max, n));
  const positive = n => typeof n === "number" && Number.isFinite(n) && n > 0;
  const dayNumber = date => Date.parse(date + "T00:00:00Z") / DAY;
  const rideFtp = (activity, working) => positive(activity.ftp) ? activity.ftp : working;
  const hasPowerLoad = (activity, working) => positive(rideFtp(activity, working)) &&
    (positive(activity.np) || positive(activity.avgPower));

  // Report-only fields stay out of the persisted training snapshot. Join by
  // provider ID or a reconciled alias, never by date, duration or ride title.
  // Retain the source only while its enriched copy lives. A later report can
  // remove its threshold without erasing a value native to the recording.
  const ftpSources = new WeakMap();
  function withRecordedFtp(activities, rideReports) {
    if (!rideReports || !activities.length) return activities;
    const thresholds = new Map();
    for (const report of Array.isArray(rideReports) ? rideReports : Object.values(rideReports)) {
      if (report?.id && positive(report.ftp)) thresholds.set(report.id,report.ftp);
    }
    let result = activities;
    activities.forEach((row,i)=>{
      const ftp = thresholds.get(row.id) ?? thresholds.get(row.aliases?.find(id=>thresholds.has(id)));
      const source = ftpSources.get(row) || row;
      if ((ftp ?? source.ftp) === row.ftp) return;
      if (result === activities) result = activities.slice();
      if (!ftp || ftp === source.ftp) result[i] = source;
      else {
        result[i] = {...source,ftp};
        ftpSources.set(result[i], source);
      }
    });
    return result;
  }

  function powerLoadEstimate(activity, ftp) {
    if (positive(activity.tss) || !positive(activity.minutes) || !positive(ftp) || !isRecordedRide(activity)) return null;
    if (activity.tss === 0) {
      // Older Garmin records may still contain the export's missing-score zero.
      // Preserve an explicit zero from a rider or another provider.
      const source = activity.tssSource || activity.source || (/^garmin-\d+$/.test(activity.id) ? "Garmin Connect" : "");
      if (source !== "Garmin Connect") return null;
    }
    const power = positive(activity.np) ? activity.np : activity.avgPower;
    return positive(power) ? round(activity.minutes / 60 * cap(power / ftp, 0, 1.8) ** 2 * 100) : null;
  }

  // Display-only copy. Calculate after merging providers so a recorded score wins,
  // and keep the underlying activity free of estimates tied to today's working FTP.
  function withPowerLoad(activity, ftp) {
    const threshold = rideFtp(activity, ftp);
    const tss = powerLoadEstimate(activity, threshold);
    if (tss === null) return activity;
    const metric = positive(activity.np) ? "normalized power" : "average power";
    return {...activity, tss, tssSource:`Estimated from ${metric} at ${threshold} W FTP (${positive(activity.ftp) ? "recorded" : "working"})`};
  }

  function activityLoad(activity, ftp) {
    const estimate = powerLoadEstimate(activity, rideFtp(activity, ftp));
    if (estimate !== null) return estimate;
    if (Number.isFinite(activity.tss) && activity.tss >= 0) return activity.tss;
    if (!positive(activity.minutes)) return 0;
    const sport = String(activity.sport || "").toLowerCase();
    const cycling = isRecordedRide(activity);
    const effort = cycling ? 0.62 : /walk|yoga/.test(sport) ? 0.35 : /run|hiit/.test(sport) ? 0.72 : 0.55;
    // Walking timers may run through long stops. Use moving time for the estimate when available.
    const minutes = /walk|hik/.test(sport) && positive(activity.movingMinutes) ?
      Math.min(activity.movingMinutes, activity.minutes) : activity.minutes;
    return round(minutes / 60 * effort ** 2 * 100);
  }

  function dose(row) {
    const result = {};
    for (const key of DOSE) if (row[key] != null) result[key] = row[key];
    return result;
  }

  function planLoad(w) {
    if (w.type === "rest") return 0;
    if (Number.isFinite(w.tss) && w.tss >= 0) return w.tss;
    const typical = {endurance:0.65, recovery:0.5, threshold:0.82, tempo:0.78, vo2:0.84, strength:0.55, race:0.82};
    return round(w.minutes / 60 * (w.ifactor || typical[w.type] || 0.6) ** 2 * 100);
  }

  // Use distinct scheduled dates as phase evidence. Rest dates can be removed,
  // and an extra studio workout can have no phase of its own.
  function recoveryWeekStatus(dates, workouts, monday, ftp, plans) {
    let target = 0, recorded = 0, recoveryDays = 0;
    const start = new Date(monday * DAY).toISOString().slice(0,10);
    const season = planForDate(plans, start);
    const override = season?.targets?.weeks?.find(w => w.week === start);
    if (override?.phase && override.phase !== "Recovery") return null;
    const planIds = new Set();
    for (let offset = 0; offset < 7; offset++) {
      const date = new Date((monday + offset) * DAY).toISOString().slice(0,10);
      const bucket = dates.get(date);
      if (!bucket) continue;
      const scheduled = bucket.planned.map(i => workouts[i]);
      if (scheduled.some(w => w.phase && w.phase !== "Recovery" && w.phase !== "Time off")) return null;
      if (scheduled.some(w => w.phase === "Recovery")) recoveryDays++;
      for (const w of scheduled) {
        if (w.planId) planIds.add(w.planId);
        // Replanning an already-shortened ride must not shrink the budget.
        const base = w.adaptive?.base || w;
        if (BIKE.has(base.type) || base.type === "race") target += planLoad(base);
      }
      for (const a of bucket.actuals) {
        if (isRecordedRide(a) && (positive(a.tss) || hasPowerLoad(a, ftp))) {
          recorded += activityLoad(a, ftp);
        }
      }
    }
    if (recoveryDays < 2 && override?.phase !== "Recovery") return null;
    if (planIds.size > 1 || (season && planIds.size && !planIds.has(season.id))) return null;
    const budget = override?.load ?? target;
    return recorded > 0 && recorded >= budget && (budget > 0 || override?.load === 0) ? {budget, recorded} : null;
  }

  function median(values) {
    values.sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  }

  function wellnessSignals(rows, date) {
    const current = rows.find(w => w.date === date);

    const end = dayNumber(date);
    const history = rows.filter(w => {
      const age = end - dayNumber(w.date);
      return age >= 1 && age <= 28;
    });
    const signals = [];
    for (const [key, label, low, high] of [
      ["hrv", "HRV", 0.78, Infinity], ["sleepMinutes", "sleep", 0.72, Infinity],
      ["restingHR", "resting HR", 0, 1.12]
    ]) {
      const past = history.map(w => w[key]).filter(positive);
      const baseline = past.length >= 7 ? median(past) : null;
      const value = positive(current?.[key]) ? current[key] : null;
      const ratio = value && baseline ? value / baseline : null;
      signals.push({key,label,value,baseline,days:past.length,flag:ratio !== null && (ratio < low || ratio > high),
        threshold:low || high});
    }
    return signals;
  }

  function estimateDay(rows, ftp, contributions) {
    let load = 0, hard = false, measuredCycling = 0, hardCycling = false, hardSession;
    for (const row of rows) {
      const stress = activityLoad(row, ftp);
      load += stress;
      const minutes = row.minutes;
      // Inferred IF is meaningful only with explicit load or cycling power.
      const cycling = isRecordedRide(row);
      if (contributions && stress>0) {
        const threshold=rideFtp(row,ftp);
        const inferred=powerLoadEstimate(row,threshold)!==null;
        contributions.push({minutes,stress,source:inferred ? (positive(row.np) ? "normalized power" : "average power") :
          Number.isFinite(row.tss) ? "recorded" : "duration estimate",
          ...(inferred ? {watts:positive(row.np) ? row.np : row.avgPower,threshold} : {})});
      }
      const measured = Number.isFinite(row.tss) || (cycling && hasPowerLoad(row, ftp));
      if (measured && cycling) measuredCycling += stress;
      if (measured && minutes >= 35 && stress / (minutes / 60 * 100) >= 0.82 ** 2) {
        hard = true;
        hardSession ||= {kind:"measured",minutes,stress};
        if (cycling) hardCycling = true;
      }
    }
    return {load, hard, measuredCycling, hardCycling, hardSession};
  }

  function majorRecoveryOverrun(scheduled, actuals, unlinked, timedOwners, ftp) {
    const rides = actuals.filter(isRecordedRide);
    const cyclingSlots = scheduled.filter(ridePrescription);
    const slots = cyclingSlots.length ? cyclingSlots : scheduled.filter(w => w.type === "rest");
    const assignments = new Map();
    for (const ride of rides) {
      const owners = new Set(scheduled.filter(w => ride.id && w.followUp?.choice === "replace" &&
        recordingHasId(ride,id=>w.followUp.activityIds.includes(id))));
      // A timed ride can begin just across midnight from its scheduled date.
      const timed = timedOwners.get(ride.id);
      if (timed) owners.add(timed);
      let workout = owners.size === 1 ? owners.values().next().value : null;
      // Without an explicit link, infer a replacement only on an unambiguous date.
      // Timed commitments must pass the ordinary clock/duration matching rules.
      if (!owners.size && slots.length === 1 && rides.length === 1 && unlinked.includes(ride) &&
          !slots[0].plannedRide && !slots[0].followUp) workout = slots[0];
      if (!workout || workout.followUp?.choice === "keep") continue;
      const easy = workout.type === "recovery" || workout.type === "rest" ||
        (workout.type === "endurance" && positive(workout.ifactor) && workout.ifactor <= 0.60);
      if (!easy) continue;
      if (!assignments.has(workout)) assignments.set(workout, []);
      assignments.get(workout).push(ride);
    }
    let largest = null;
    for (const [workout, recordings] of assignments) {
      // Use the prescription the rider saw, including an adapted recovery spin.
      const planned = planLoad(workout);
      const {measuredCycling: load} = estimateDay(recordings, ftp);
      const excess = load - planned;
      if (load >= 90 && excess >= 75 && load >= 3 * planned && (!largest || excess > largest.excess)) {
        largest = {load, planned, excess};
      }
    }
    return largest;
  }

  function scheduleOverrunRecovery(windows, day, date, overrun, priorHardDays) {
    const prefix = `On ${date}, you recorded about ${Math.round(overrun.load)} cycling TSS against ${Math.round(overrun.planned)} prescribed. `;
    const days = [
      {level:"rest", reason:prefix + "Take a full rest day."},
      {level:"easy", reason:prefix + "Keep today to easy riding, up to 75 minutes at or below 57% of FTP."}
    ];
    if (priorHardDays>=2) days.push({level:"rest", reason:prefix +
      "You also had two demanding cycling days in the preceding six days. Leave today free for recovery."});
    days.forEach((signal, i) => {
      const target = day + i + 1;
      if (signal.level === "rest" || windows.get(target)?.level !== "rest")
        windows.set(target, {...signal,trigger:{kind:"recoveryWindow",...overrun,priorHardDays,after:i+1,date}});
    });
  }

  // Compare a scheduled ride with a recording of the same duration/intensity.
  // A group ride's "endurance" calendar category does not describe its actual pace.
  function demandingRide(w) {
    return QUALITY.has(w.type) || w.type === "race" ||
      (ridePrescription(w) && w.type !== "rest" && w.minutes >= 35 && w.ifactor >= 0.82);
  }

  function sessionEvidence(w) {
    return {kind:w.type,minutes:w.minutes,ifactor:w.ifactor,stress:planLoad(w)};
  }

  function familiarEndurancePair(history, end, firstMinutes, secondMinutes) {
    let pairs = 0;
    for (let day = end - 42; day < end - 1; day++) {
      if ((history.get(day) || 0) >= firstMinutes * 0.75 && (history.get(day + 1) || 0) >= secondMinutes) {
        pairs++;
        if (pairs === 2) return true;
        day++; // Each recording can support only one pair.
      }
    }
    return false;
  }

  function decision(history, day, approach, wellness, returning, familiarPair = false) {
    const {acute, chronic, lastHard, priorLoad, activeDays} = history;
    const hardLimit = cap(chronic * 2, 85, 125) * approach;
    const previous = history.lastDay === day - 1 ? priorLoad : 0;
    const yesterday = day - lastHard === 1 || previous >= hardLimit;
    const hardPair = yesterday && history.hardStreak >= 2 && previous >= hardLimit * 0.8 &&
      previous + history.twoDaysAgo >= 1.85 * hardLimit;
    const restCutoff=hardLimit*1.8;
    if (previous >= restCutoff || hardPair) {
      const trigger=previous>=restCutoff ? {kind:"rest",restCutoff} :
        {kind:"hardPair",minPrevious:hardLimit*0.8,minPair:1.85*hardLimit};
      return {trigger,level:"rest", reason:`The prior day carried ${Math.round(previous)} load points. Leave a full day to recover.`};
    }
    const surge={kind:"surge",factor:1.55,minGap:19*approach};
    surge.minLoad=chronic*surge.factor*approach;
    if (activeDays >= 8 && acute >= surge.minLoad && acute - chronic > surge.minGap) {
      return {trigger:surge,level:"easy", reason:`Recent load is ${Math.round(acute)} points/day against a longer-term average of ${Math.round(chronic)}. Keep the effort easy.`};
    }
    if (yesterday) {
      if (familiarPair && !wellness.length && !returning) {
        return {trigger:{kind:"familiar"},level:"reduce", reason:"The previous long ride was aerobic. Two similar pairs of recorded endurance days support a shorter endurance ride today."};
      }
      return {trigger:{kind:"previous"},level:"easy", reason:`A demanding session falls on the previous day (${Math.round(previous)} load points). Space out the harder efforts.`};
    }
    if (wellness.length >= 2) {
      return {trigger:{kind:"wellness"},level:"reduce", reason:`Today's ${wellness.join(" and ")} differ from your four-week baseline. Reduce the planned dose.`};
    }
    const rise={kind:"rise",factor:1.28,minGap:11*approach};
    rise.minLoad=chronic*rise.factor*approach;
    if (activeDays >= 8 && acute >= rise.minLoad && acute - chronic > rise.minGap) {
      return {trigger:rise,level:"reduce", reason:`The recent average is ${Math.round(acute)} load points/day versus ${Math.round(chronic)} longer term. Shorten this session.`};
    }
    if (returning) return {trigger:{kind:"break"},level:"reduce", reason:"Your recent riding history includes a break of at least a week. Ease back into the first sessions."};
    return {trigger:{kind:"normal"},level:"normal", reason:"Recent load and workout spacing allow the planned session."};
  }

  function retimeStructure(base, minutes, preserveIntervals=false, sizing) {
    const {templateId,focus,steps} = base.structure;
    const template = {id:templateId,name:base.title,description:base.notes || "",focus,steps};
    try {
      const recipe = preserveIntervals && steps.some(step=>step.kind==="repeat") ?
        library.shortenIntervals(template,minutes,sizing) : library.fitDuration(template,minutes);
      if (!recipe) return null;
      const revised = library.prescription(recipe);
      return revised.minutes>=base.minutes || revised.tss < planLoad(base) ? revised : null;
    } catch {
      // Some repeat-only workouts cannot fit this duration in whole seconds.
      // Use the easy substitute while keeping the exact original blocks in base.
      return null;
    }
  }

  function sameDose(left, right) {
    return DOSE.every(key => left[key] === right[key] ||
      (key === "structure" && JSON.stringify(left[key]) === JSON.stringify(right[key])));
  }

  function easyAfterOverrun(base, availableMinutes, maxIF, sizing) {
    if (!QUALITY.has(base.type) && !base.structure && base.minutes <= availableMinutes &&
        positive(base.ifactor) && base.ifactor <= maxIF) return null;
    const ifactor = Math.min(base.ifactor || maxIF, maxIF);
    const loadCap=Math.floor(planLoad(base) * 0.6 / ifactor ** 2 + 1e-8);
    const minutes = Math.min(base.minutes, availableMinutes, loadCap);
    if (sizing) Object.assign(sizing,{kind:"window",availableMinutes,loadCap});
    if (minutes < 1) return reducedDose(base, "rest");
    const recovery = base.type === "recovery" || ifactor <= 0.5;
    return {title:recovery ? "Recovery spin" : "Easy endurance", type:recovery ? "recovery" : "endurance",
      minutes, ifactor, notes:recovery ? RECOVERY : STEADY};
  }

  function reducedDose(base, level, sizing) {
    if (level === "rest") return {title:"Rest day", type:"rest", minutes:0, ifactor:0, tss:0, notes:"A day off the bike. Leave the time open for recovery."};
    const minutes = base.minutes;
    if (level === "easy") {
      const quality = QUALITY.has(base.type);
      // Preserve short, easy recovery prescriptions and the athlete's original cues.
      if (!quality && minutes <= 60 && base.ifactor <= 0.67) return null;
      const recovery = (base.ifactor || 0.65) <= 0.55;
      const portion=0.65,limit=recovery ? 45 : 60,maxIF=recovery ? 0.5 : 0.59;
      const length = Math.min(minutes, Math.max(10, Math.round(minutes * portion / 5) * 5), limit);
      if (sizing) Object.assign(sizing,{kind:"easy",portion,limit,length,maxIF});
      return {title:recovery ? "Recovery spin" : "Easy endurance", type:recovery ? "recovery" : "endurance",
        minutes:length, ifactor:Math.min(base.ifactor || 0.65, maxIF), notes:recovery ? RECOVERY : STEADY};
    }
    if (base.type === "recovery" || minutes <= 30) return null;
    const portion=0.80;
    const length = Math.min(minutes, Math.max(25, Math.round(minutes * portion / 5) * 5));
    if (sizing) Object.assign(sizing,{kind:"reduce",portion,length});
    if (base.structure) {
      const shortened = retimeStructure(base,length,QUALITY.has(base.type),sizing);
      if (shortened) return shortened;
      if (sizing) sizing.substitute=true;
      return {title:"Short endurance",type:"endurance",minutes:length,ifactor:Math.min(base.ifactor,0.65),notes:STEADY};
    }
    if (QUALITY.has(base.type)) {
      // Always produce intervals accepted by the Zwift exporter, including when
      // the original plan describes watt targets with typographic dashes.
      const m = /(\d+)\s*[x×]\s*(\d+)\s*min\s+(?:at|around)\s+(?:(\d+)\s*[-–]\s*(\d+)% FTP|tempo|threshold)/i.exec(base.notes || "");
      const defaultRange = {threshold:[90, 95], tempo:[78, 84], vo2:[108, 112]}[base.type];
      const low = m?.[3] ? Number(m[3]) : defaultRange[0];
      const high = m?.[4] ? Number(m[4]) : defaultRange[1];
      const reps = Math.min(5, Math.max(1, (m ? Number(m[1]) : 3) - 1));
      const gap = 3;
      const effort = Math.min(m ? Number(m[2]) : base.type === "vo2" ? 3 : 8,
        Math.floor((length - 10 - (reps - 1) * gap) / reps));
      if (effort >= 1) {
        if (sizing) sizing.intervals={reps,effort,gap,low,high};
        return {title:`Shorter ${base.type === "vo2" ? "VO2 max" : base.type} · ${reps} × ${effort} min`,
          type:base.type, minutes:length, ifactor:Math.min(base.ifactor || 0.78, 0.77),
          notes:`Ride ${reps} x ${effort} min at ${low}-${high}% FTP, with ${gap} min easy between efforts.`};
      }
    }
    return {title:"Short endurance", type:"endurance", minutes:length,
      ifactor:Math.min(base.ifactor || 0.65, 0.65), notes:STEADY};
  }

  function comparableRides(row, base, recentRides, day, history, maxMinutes) {
    if (base.type !== "endurance" || /recover|taper|race prep/i.test(row.phase || "") ||
        base.minutes < 45 || base.minutes >= Math.min(180, maxMinutes) || history.lastHard >= day - 2) return [];
    // Evidence must come from completed cycling, never another projected workout.
    return recentRides.filter(ride => day - ride.day >= 1 && day - ride.day <= 28 &&
      ride.minutes >= base.minutes + 10 && ride.effort >= 0.55 && ride.effort < 0.8);
  }

  const workoutHistoryLimit = 12;

  function workoutVersions(workout) {
    const versions = [];
    const candidates = [...(workout.workoutHistory || [])];
    if (workout.adaptive) candidates.push({dose:workout.adaptive.base});
    const current = dose(workout);
    for (const version of candidates) {
      if (sameDose(version.dose,current) || versions.some(saved=>sameDose(saved.dose,version.dose))) continue;
      versions.push(version);
    }
    return versions.slice(0,workoutHistoryLimit);
  }

  function recordWorkoutChange(previous, next) {
    const versions = workoutVersions({...next,workoutHistory:[
      {dose:dose(previous), ...(previous.adaptive ? {adaptive:previous.adaptive} : {})},
      ...workoutVersions(previous)
    ]});
    if (versions.length) next.workoutHistory=versions;
    else delete next.workoutHistory;
    return next;
  }

  function restoreWorkoutVersion(workout, version) {
    const restored = {...workout,pinned:true};
    for (const field of DOSE) delete restored[field];
    delete restored.adaptive;
    Object.assign(restored,version.dose);
    if (version.adaptive) restored.adaptive=version.adaptive;
    return recordWorkoutChange(workout,restored);
  }

  function materialize(row, base, changed, level, reason) {
    const next = {...row};
    for (const field of DOSE) delete next[field];
    delete next.adaptive;
    Object.assign(next, changed || base);
    if (changed) {
      next.tss = planLoad(changed);
      next.adaptive = {base, level, reason};
    }
    return next;
  }

  function recordingHasId(row, matches) {
    return matches(row.id) || row.aliases?.some(matches);
  }

  function matchesFollowUp(row, actuals) {
    const follow = row.followUp;
    if (follow?.choice !== "keep" || !Array.isArray(follow.activityIds)) return false;
    const eligible = ridePrescription(row) ? actuals.filter(isRecordedRide) : actuals;
    const ids = new Set(follow.activityIds);
    return eligible.length > 0 && eligible.every(a => recordingHasId(a,id=>ids.has(id)));
  }

  function localMinute(date, time) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return NaN;
    const midnight = dayNumber(date);
    if (!Number.isInteger(midnight) || new Date(midnight * DAY).toISOString().slice(0,10) !== date) return NaN;
    return midnight * 1440 + Number(time.slice(0,2)) * 60 + Number(time.slice(3));
  }
  function activityMinute(row, zone) {
    // Absolute stamps take precedence over the recorder's local date (including after travel).
    for (const stamp of [row.startTime, row.startLocal]) {
      if (typeof stamp !== "string" || !/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(stamp) ||
          !/(?:Z|[+-]\d\d:?\d\d)$/i.test(stamp)) continue;
      const instant = Date.parse(stamp);
      if (!Number.isFinite(instant)) continue;
      const parts = clock.wall(instant, zone);
      const minute = localMinute(parts.date, parts.time);
      return minute + (instant % 60000) / 60000;
    }
    const local = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::([0-5]\d(?:\.\d+)?))?$/.exec(row.startLocal || "");
    return local ? localMinute(local[1], local[2]) + Number(local[3] || 0) / 60 : NaN;
  }

  function recordedRideStart(activity, zone) {
    const minute = activityMinute(activity, zone);
    if (!Number.isFinite(minute)) return null;
    const wallClock = new Date(minute * 60000).toISOString();
    return {date:wallClock.slice(0,10), time:wallClock.slice(11,16)};
  }

  function recordedDay(row, zone) {
    return recordedRideStart(row, zone)?.date || row.date;
  }
  function inTimeZone(row, zone) {
    const date = recordedDay(row, zone);
    return date === row.date ? row : {...row, providerDate:row.providerDate || row.date, date};
  }
  function isRecordedRide(row) {
    const subtype = String(row.activityType || "").toLowerCase();
    if (/running|walking|swimming|motorcycl|motorbik|strength|yoga/.test(subtype)) return false;
    const sport = String(row.sport || "").trim();
    const label = /^(?:other|unknown|fitness|activity)?$/i.test(sport) ? row.activityType : sport;
    const type = String(label || "").toLowerCase().replace(/[^a-z]/g, "");
    return /^(?:(?:virtual|indoor|outdoor|road|gravel|mountain|track|ebike|electric|stationary|recumbent)?(?:ride|cycling|bike|biking)|bicycling|bicycle|mtb|bmx|cyclocross|velodrome|bikecommut(?:e|ing))$/.test(type);
  }

  function rideEnvironment(label) {
    const words = String(label || "").replace(/[_-]/g, " ");
    if (/zwift|indoor|virtual|rouvy|mywhoosh/i.test(words)) return "indoor";
    if (/outdoor|commut|\be ?bik|\be ?mtb|mountain ?bik|gravel (?:ride|cycl|bik)/i.test(words)) return "outdoor";
    return "";
  }

  // Match only unambiguous one-to-one pairs. Missing clocks and multiple plausible
  // candidates never consume a scheduled ride, regardless of array or sync order.
  function matchPlannedRides(workouts, activities, zone) {
    const plansByDay = new Map();
    for (const w of workouts) {
      if (!w.plannedRide || !positive(w.minutes)) continue;
      const start = localMinute(w.date, w.plannedRide.startTime);
      if (!Number.isFinite(start)) continue;
      const day = Math.floor(start / 1440);
      if (!plansByDay.has(day)) plansByDay.set(day, []);
      plansByDay.get(day).push({w, start, environment:rideEnvironment(w.title)});
    }
    if (!plansByDay.size) return new Map();
    // A rider's explicit replacement takes priority over later clock-based matches.
    const seen = claimedRecordings(activities, new Map(), workouts, zone);
    const candidates = new Map(), plansForActivity = new Map();
    for (const a of activities) {
      if (!a.id || seen.has(a.id) || !positive(a.minutes) || !isRecordedRide(a)) continue;
      const start = activityMinute(a, zone);
      if (!Number.isFinite(start)) continue;
      seen.add(a.id);
      const environment = rideEnvironment([a.activityType, a.sport, a.title].filter(Boolean).join(" "));
      const day = Math.floor(start / 1440);
      for (const nearby of [day - 1, day, day + 1]) {
        for (const plan of plansByDay.get(nearby) || []) {
          if ((environment && plan.environment && environment !== plan.environment) ||
              Math.abs(plan.start - start) > 20 ||
              Math.abs(plan.w.minutes - a.minutes) > cap(plan.w.minutes * 0.25, 10, 30)) continue;
          if (!candidates.has(plan.w.id)) candidates.set(plan.w.id, []);
          candidates.get(plan.w.id).push(a);
          plansForActivity.set(a.id, (plansForActivity.get(a.id) || 0) + 1);
        }
      }
    }
    const matches = new Map();
    for (const [id, eligible] of candidates) {
      if (eligible.length === 1 && plansForActivity.get(eligible[0].id) === 1) matches.set(id, eligible[0]);
    }
    return matches;
  }

  function ridePrescription(workout) {
    const type = workout.adaptive?.base?.type || workout.type;
    return BIKE.has(type) || type === "race";
  }

  function recordingsMayReplace(workout, rows) {
    return ridePrescription(workout) ? rows.some(isRecordedRide) : rows.length > 0;
  }

  function claimedRecordings(rows, matches, workouts, zone) {
    const ids = new Set(Array.from(matches.values(), a => a.id));
    const reviewedDates = new Map();
    for (const w of workouts) {
      if (w.followUp?.choice !== "replace") continue;
      for (const id of w.followUp.activityIds) {
        if (!reviewedDates.has(id)) reviewedDates.set(id,new Set());
        reviewedDates.get(id).add(w.date);
      }
    }
    if (reviewedDates.size) for (const a of rows) {
      if (recordingHasId(a,id=>reviewedDates.get(id)?.has(recordedDay(a, zone)))) ids.add(a.id);
    }
    return ids;
  }

  function unlinkedActivities(rows, matches, workouts = [], zone) {
    const linkedIds = claimedRecordings(rows, matches, workouts, zone);
    return rows.filter(a => !linkedIds.has(a.id));
  }

  // During a builder preview the draft takes precedence over its saved version.
  function seasonPlans(settings) {
    const plans = settings.plans || [];
    return settings.plan ? [settings.plan, ...plans.filter(p => p.id !== settings.plan.id)] : plans;
  }

  function planForDate(plans, date) {
    return plans.find(plan => plan.startDate <= date && date <= plan.eventDate);
  }

  function dayAvailability(plan, date) {
    if (plan?.timeOff?.some(span => span.startDate <= date && date <= span.endDate)) {
      return {minutes:0, timeOff:true};
    }
    if (!plan?.schedule) return null;
    const weekday = new Date(date + "T00:00:00Z").getUTCDay();
    return plan.schedule.find(slot => slot.day === weekday) || {minutes:0};
  }

  function preparationDays(workouts, plans) {
    const days = new Map();
    for (const race of workouts) {
      if (race.type !== "race") continue;
      const plan = planForDate(plans, race.date);
      const event = plan?.events?.find(e => e.id === race.eventId || e.id === race.id ||
        (e.date === race.date && e.name === race.title));
      // A legacy race without priorities is the calendar's goal. In a new plan
      // a calendar race explicitly left out of the event list gets no taper.
      const priority = event?.priority || race.eventPriority || (plan?.events ? "C" : "A");
      const recoveryDays = priority === "A" ? 2 : priority === "B" ? 1 : 0;
      const raceDay = dayNumber(race.date);
      for (let before = 1; before <= recoveryDays; before++) {
        const date = raceDay - before;
        if (!days.has(date) || days.get(date).before > before) days.set(date, {before, title:race.title});
      }
    }
    return days;
  }

  function replan(workouts, options = {}) {
    options = {...defaults, ...options};
    const {today, ftp, wellness = [], pinnedIds = [], rideReviews = [], explanations} = options;
    const activities = withRecordedFtp(options.activities || [], options.rideReports);
    const start = dayNumber(today);
    if (!Number.isInteger(start) || new Date(start * DAY).toISOString().slice(0, 10) !== today) {
      throw new Error("Adaptive planning needs a valid local calendar date.");
    }
    const pinned = new Set(pinnedIds);
    const plans = seasonPlans(options);
    const racePrep = preparationDays(workouts, plans);
    const history = {acute:0, chronic:0, lastHard:-Infinity, hardStreak:0, priorLoad:0, twoDaysAgo:0, activeDays:0, lastDay:start - 112};
    const dates = new Map();
    function on(date) {
      if (!dates.has(date)) dates.set(date, {planned:[], actuals:[], unlinked:[]});
      return dates.get(date);
    }
    on(today);
    const matches = matchPlannedRides(workouts, activities, options.timeZone);
    const fatigueReviews = new Set(rideReviews.filter(review=>review.reason==="recovery" &&
      (review.outcome==="shortened" || review.rating==="maximal")).map(review=>String(review.activityId)));
    const fatigueDates = new Set();
    // Count timestamped recordings on the same rider-local day shown in the calendar.
    const claimedIds = claimedRecordings(activities, matches, workouts, options.timeZone);
    const recentRides = [];
    const aerobicDays = new Map();
    const seen = new Set();
    for (const a of activities) {
      const date = recordedRideStart(a, options.timeZone)?.date || a.date;
      const day = dayNumber(date);
      if (day < start - 112 || day > start || !Number.isInteger(day) || (a.id && seen.has(a.id))) continue;
      if (a.id) seen.add(a.id);
      const bucket = on(date);
      bucket.actuals.push(a);
      if (fatigueReviews.size && recordingHasId(a,id=>fatigueReviews.has(String(id))) && isRecordedRide(a)) fatigueDates.add(day);
      if (!claimedIds.has(a.id)) bucket.unlinked.push(a);
      if (isRecordedRide(a) && positive(a.minutes)) {
        const measured = Number.isFinite(a.tss) || hasPowerLoad(a, ftp);
        recentRides.push({date, day, minutes:a.minutes, effort:measured ? Math.sqrt(activityLoad(a, ftp) / (a.minutes / 60 * 100)) : 0});
      }
    }
    // Only unambiguous, measured single-ride days support repeating an endurance pair.
    // Multiple sessions, fatigue feedback and duration-only estimates are excluded.
    for (const ride of recentRides) {
      if (ride.effort > 0 && ride.effort <= 0.75 && dates.get(ride.date).actuals.length === 1 && !fatigueDates.has(ride.day)) {
        aerobicDays.set(ride.day,ride.minutes);
      }
    }
    const output = workouts.slice(), changes = [], reasonChanges = [], days = {};
    workouts.forEach((w, i) => {
      if (dayNumber(w.date) >= start - 112) on(w.date).planned.push(i);
    });
    const flagged = options.fatigueDetection === false ? [] : wellnessSignals(wellness, today).filter(s => s.flag);
    const flags = flagged.map(s=>s.label);
    const rideDays = [...new Set(recentRides.map(r => r.day))].sort((a, b) => a - b);
    const lastRide = rideDays.at(-1);
    // If a ride has just ended a break, continue easing in for up to two days.
    const previousRide = rideDays.at(-2);
    const returnFromBreak = rideDays.length >= 3 && (
      start - lastRide >= 7 || (start - lastRide <= 2 && lastRide - previousRide >= 7));
    function includePrescription(w, day, unlinked) {
      if (w.followUp?.choice === "replace") return false;
      if (day < start && !w.done) return false;
      if (w.plannedRide) return !seen.has(matches.get(w.id)?.id);
      return !recordingsMayReplace(w, unlinked) || (day >= start && !w.done && matchesFollowUp(w, unlinked));
    }
    const isPinned = w => !!w.plannedRide || w.pinned || w.fixed || w.done || w.estimated === false || pinned.has(w.id) || w.type === "race";
    // Reserve fixed commitments first, then evaluate intervals before optional endurance.
    // Use the baseline so recalculating an already adapted day gives the same order.
    const priority = w => isPinned(w) ? 2 : Number(QUALITY.has(w.adaptive?.base?.type || w.type));
    // Reserve the rest of the week's planned minutes before considering an
    // extension. Completed dates use their real durations, including other sports.
    const weekOf = day => day - ((day + 3) % 7 + 7) % 7;
    const currentWeek = weekOf(start);
    const recovery = options.fatigueDetection === false ? null : recoveryWeekStatus(dates,workouts,currentWeek,ftp,plans);
    const upcomingCommitments = new Map();
    for (const [date,{planned,unlinked}] of dates) {
      if (date<=today) continue;
      const day = dayNumber(date);
      const fixed = planned.map(i=>workouts[i]).filter(row=>row.type!=="race" && isPinned(row) &&
        includePrescription(row,day,unlinked));
      const load = fixed.reduce((total,row)=>total+planLoad(row),0);
      const demanding=fixed.find(row=>row.minutes>=35 && demandingRide(row));
      if (load>0) upcomingCommitments.set(day,{load,hard:!!demanding,session:demanding && sessionEvidence(demanding)});
    }
    const weekMinutes = new Map();
    const dayMinutes = new Map();
    for (const [date, {actuals, planned, unlinked}] of dates) {
      const day = dayNumber(date), week = weekOf(day);
      let minutes = actuals.reduce((sum, a) => sum + (a.minutes || 0), 0);
      for (const i of planned) {
        const w = workouts[i];
        if (!includePrescription(w, day, unlinked)) continue;
        minutes += (isPinned(w) || day < start ? w : w.adaptive?.base || w).minutes;
      }
      dayMinutes.set(day, minutes);
      weekMinutes.set(week, (weekMinutes.get(week) || 0) + minutes);
    }
    let lastOverrun;
    const recoveryWindows = new Map();
    const timedOwners = new Map(workouts.filter(w => matches.has(w.id)).map(w => [matches.get(w.id).id, w]));
    const demandingCyclingDays = new Set();
    for (const date of [...dates.keys()].sort()) {
      const day = dayNumber(date);
      const gap = Math.max(0, day - history.lastDay - 1);
      history.acute *= (6 / 7) ** gap;
      history.chronic *= (41 / 42) ** gap;
      const {actuals, planned, unlinked} = dates.get(date);
      const plan = planForDate(plans, date);
      const approachKey = String(plan?.approach || options.approach).toLowerCase();
      const approach = Object.hasOwn(APPROACH, approachKey) ? APPROACH[approachKey] : 1;
      const hours = plan?.weeklyHours ?? (plans.length ? null : options.weeklyHours);
      const weekLimit = positive(hours) ? hours * 60 : Infinity;
      const dailyLimit = dayAvailability(plan, date)?.minutes ?? Infinity;
      const race = racePrep.get(day);
      const currentFlags = date === today ? flags : [];
      const returning = day >= start && day <= start + 2 && returnFromBreak;
      const recoveryWindow = recoveryWindows.get(day);
      const signals = options.fatigueDetection === false ? {level:"normal", reason:"Fatigue detection is turned off."} :
        decision(history, day, approach, currentFlags, returning);
      const daySignal = recoveryWindow && LEVELS.indexOf(recoveryWindow.level) >= LEVELS.indexOf(signals.level) ? recoveryWindow : signals;
      if (day >= start) days[date] = {level:daySignal.level,reason:daySignal.reason,acute:round(history.acute), chronic:round(history.chronic)};
      let dayLevel = -1;
      const contributions=explanations ? [] : null;
      let {load, hard, measuredCycling, hardCycling, hardSession} = estimateDay(actuals, ftp, contributions);
      const recordedLoad = load;
      let aerobicMinutes = aerobicDays.get(day) || 0;
      let minutes = actuals.reduce((total,row)=>total+(row.minutes || 0),0);
      let cyclingMinutes = actuals.reduce((total,row)=>total+(isRecordedRide(row) ? row.minutes || 0 : 0),0);
      let adjusted = false;
      const hardLimit = cap(history.chronic * 2, 85, 125) * approach;
      const tomorrow = upcomingCommitments.get(day+1);
      const ordered = planned.slice().sort((i, j) => priority(workouts[j]) - priority(workouts[i]) ||
        String(workouts[i].id).localeCompare(String(workouts[j].id)));
      for (const i of ordered) {
        const w = workouts[i];
        if (!includePrescription(w, day, unlinked)) continue;
        let result = w;
        const base = w.adaptive?.base || dose(w);
        if (day >= start && !isPinned(w) && BIKE.has(base.type)) {
          // Relax only the previous-day volume signal for a familiar, low-intensity pair.
          // The readiness, overrun, race, and recovery-week guards still apply.
          const familiarPair = options.fatigueDetection !== false && base.type === "endurance" &&
            base.minutes > 75 && positive(base.ifactor) && base.ifactor <= 0.70 &&
            history.lastDay === day - 1 && history.priorAerobicMinutes >= 90 &&
            !/recover|taper/i.test(w.phase || "") && !fatigueDates.has(day) && !fatigueDates.has(day-1) &&
            !recoveryWindow && !(lastOverrun && day - lastOverrun.day <= 3) &&
            familiarEndurancePair(aerobicDays,day-1,history.priorAerobicMinutes,base.minutes);
          const overall = familiarPair ? decision(history, day, approach, currentFlags, returning, true) : signals;
          let {level, reason, trigger} = overall;
          let multiplier=approach;
          const zoneKey = String(options.zoneApproaches?.[base.type] || "").toLowerCase();
          const zoneApproach = ZONE_APPROACHES.has(base.type) && Object.hasOwn(APPROACH, zoneKey) ? APPROACH[zoneKey] : approach;
          if (options.fatigueDetection !== false && zoneApproach !== approach) {
            const zone = decision(history, day, zoneApproach, currentFlags, returning, familiarPair);
            // A personal preference cannot cancel an overall easy/rest signal.
            if (LEVELS.indexOf(overall.level) < 2 || LEVELS.indexOf(zone.level) > LEVELS.indexOf(overall.level)) {
              level = zone.level;
              reason = zone.reason;
              trigger = zone.trigger;
              multiplier=zoneApproach;
            }
          }
          if (options.fatigueDetection !== false && LEVELS.indexOf(level)<2 &&
              (fatigueDates.has(day-1) || fatigueDates.has(day))) {
            level = QUALITY.has(base.type) ? "easy" : "reduce";
            trigger={kind:"review",daysAgo:fatigueDates.has(day)?0:1};
            reason = "A recent ride review reported fatigue, poor sleep or under-fueling. Leave room to recover.";
          }
          const sinceOverrun = options.fatigueDetection !== false && lastOverrun ? day - lastOverrun.day : Infinity;
          if (!recoveryWindow && sinceOverrun <= 2 && QUALITY.has(base.type) && LEVELS.indexOf(level) < 2) {
            level = "easy";
            trigger={kind:"overrun",...lastOverrun,after:sinceOverrun};
            reason = `On ${lastOverrun.date}, you recorded about ${Math.round(lastOverrun.load)} cycling TSS against ${Math.round(lastOverrun.planned)} scheduled. Keep this interval day aerobic.`;
          } else if (!recoveryWindow && sinceOverrun <= 3 && base.type === "endurance" && base.minutes > 90 && level === "normal") {
            level = "reduce";
            trigger={kind:"overrun",...lastOverrun,after:sinceOverrun};
            reason = `The ride on ${lastOverrun.date} exceeded its scheduled load. Shorten this longer endurance session while returning to plan.`;
          }
          const zoneLimit = hardLimit * Math.min(1, zoneApproach / approach);
          if (options.fatigueDetection !== false && (hard || load >= zoneLimit) && LEVELS.indexOf(level) < 2) {
            level = "easy";
            trigger={kind:"sameDay",load,recordedLoad,limit:zoneLimit,session:hardSession,parts:contributions?.slice()};
            reason = `Another session on this date already accounts for ${Math.round(load)} load points. Keep the additional ride easy.`;
          }
          if (race && options.fatigueDetection !== false && LEVELS.indexOf(level) < 2 &&
              (QUALITY.has(base.type) || base.minutes > 60)) {
            level = "easy";
            trigger={kind:"race",before:race.before};
            reason = `Keep the ride easy with ${race.title} ${race.before === 1 ? "tomorrow" : "in two days"}.`;
          }
          if (tomorrow && options.fatigueDetection !== false && LEVELS.indexOf(level)<2 &&
              (tomorrow.hard || tomorrow.load>=hardLimit) && (QUALITY.has(base.type) || planLoad(base)>=hardLimit)) {
            level = "easy";
            trigger={kind:"tomorrow",load:tomorrow.load,limit:hardLimit,session:tomorrow.session};
            reason = `Tomorrow has a fixed ride or commitment worth ${Math.round(tomorrow.load)} load points. Keep this workout easy to leave room for it.`;
          }
          // Reserve actual time and fixed commitments before allocating the easy day.
          let easyMinutes = 0, easyIF = 0.57;
          if (recoveryWindow && LEVELS.indexOf(recoveryWindow.level) >= LEVELS.indexOf(level)) {
            const otherSize=explanations ? {} : null;
            const otherEasyDose = level === "easy" && recoveryWindow.level === "easy" ? reducedDose(base,"easy",otherSize) : null;
            const available = Math.max(0, Math.floor(Math.min(75 - cyclingMinutes, dailyLimit - minutes)));
            const stricterFatigue = otherEasyDose && (otherEasyDose.minutes < Math.min(base.minutes, available) ||
              otherEasyDose.ifactor < Math.min(base.ifactor || easyIF, easyIF));
            const fatigueReason = reason;
            easyMinutes = Math.min(available, otherEasyDose?.minutes ?? available);
            easyIF = Math.min(easyIF, otherEasyDose?.ifactor ?? easyIF);
            trigger={...recoveryWindow.trigger,cyclingMinutes,available,easyMinutes,easyIF,
              remaining:dailyLimit-minutes,secondary:stricterFatigue ? trigger : null,otherSize};
            ({level, reason} = recoveryWindow);
            if (level === "easy" && !easyMinutes) {
              level = "rest";
              reason += " The time available for easy riding is already accounted for.";
            } else if (stricterFatigue) {
              reason += ` ${fatigueReason} This limits the easy ride to ${Math.min(base.minutes,easyMinutes)} minutes at or below ${Math.round(easyIF * 100)}% of FTP.`;
            }
          }
          // The budget guards only this week's adjustable sessions. Keep full
          // rest when recent load already calls for it and respect fixed rides.
          const recoveryLimit = recovery && weekOf(day) === currentWeek && w.phase !== "Time off" && level !== "rest";
          if (recoveryLimit) {
            level = recovery.budget === 0 ? "rest" : "easy";
            trigger={kind:"budget",...recovery};
            reason = `Recorded cycling accounts for about ${Math.round(recovery.recorded)} TSS against this recovery week's ${Math.round(recovery.budget)} TSS target. ` +
              (level === "rest" ? "Keep this day free." : "Keep any remaining spin short and easy.");
          }
          if (LEVELS.indexOf(level) > dayLevel) {
            days[date] = {...days[date], level, reason};
            dayLevel = LEVELS.indexOf(level);
          }
          let changed = null;
          const sizing=explanations ? {} : null;
          if (level !== "normal" && options.workoutSwap !== false) {
            changed = recoveryWindow?.level === "easy" && level === "easy" ?
              easyAfterOverrun(base, easyMinutes, easyIF, sizing) : reducedDose(base, level, sizing);
          }
          if (recoveryLimit && level === "easy" && options.workoutSwap !== false &&
              (base.minutes > 30 || !positive(base.ifactor) || base.ifactor > 0.55 || QUALITY.has(base.type))) {
            if (sizing) Object.assign(sizing,{kind:"budget",beforeCap:changed?.minutes ?? base.minutes});
            changed = {title:"Recovery spin", type:"recovery", minutes:Math.min(30,base.minutes,changed?.minutes ?? base.minutes),
              ifactor:Math.min(base.ifactor || 0.5,0.5), notes:RECOVERY};
          }
          const week = weekOf(day);
          const headroom = Math.max(0, Math.floor(Math.min(weekLimit - weekMinutes.get(week), dailyLimit - dayMinutes.get(day))));
          const maxMinutes = Math.min(180, positive(options.maxMinutes) ? options.maxMinutes : Infinity,
            positive(w.maxMinutes) ? w.maxMinutes : Infinity, base.minutes + headroom);
          const longer=!race && sinceOverrun > 3 && !changed && level === "normal" && options.extension === true ?
            comparableRides(w,base,recentRides,day,history,maxMinutes) : [];
          if (longer.length>=3) {
            const newMinutes = Math.min(base.minutes + 10, maxMinutes);
            level = "extend";
            trigger={kind:"extend",count:longer.length,maxMinutes,shortest:longer.reduce((m,r)=>Math.min(m,r.minutes),Infinity)};
            reason = "Three comparable endurance rides in the past four weeks exceeded this duration.";
            changed = base.structure ? retimeStructure(base,newMinutes) :
              {title:"Extended endurance", type:"endurance", minutes:newMinutes, ifactor:base.ifactor || 0.65, notes:STEADY};
          }
          if (changed || w.adaptive) {
            result = materialize(w, base, changed, level, reason);
            if (!sameDose(w,result)) {
              changes.push({id:w.id, date:w.date, fromTitle:w.title, toTitle:result.title, fromMinutes:w.minutes,
                toMinutes:result.minutes, reason:changed ? reason : "The current forecast allows the original prescription again."});
              output[i] = result = recordWorkoutChange(w,result);
            } else if (w.adaptive?.reason !== result.adaptive?.reason || w.adaptive?.level !== result.adaptive?.level) {
              reasonChanges.push({id:w.id,date:w.date,fromReason:w.adaptive?.reason,reason:result.adaptive?.reason});
              output[i] = result;
            }
          }
          // Private, display-only decision inputs. Keep readings out of the
          // returned forecast, saved reasons, workout exports and audit log.
          // Key by the exact result so a hypothetical move can't explain a
          // different prescription with the same workout ID.
          if (explanations && trigger && (changed || level==="normal")) {
            const previous=history.lastDay===day-1;
            // A same-dose replan keeps the existing row, not the temporary copy.
            explanations.set(output[i],{
              trigger,level,multiplier,cutoff:cap(history.chronic*2,85,125)*multiplier,
              setting:multiplier!==approach ? zoneKey : Object.hasOwn(APPROACH,approachKey) ? approachKey : "balanced",
              priorParts:previous ? history.contributions : [],projected:day>start,
              acute:history.acute,chronic:history.chronic,activeDays:history.activeDays,
              priorLoad:previous ? history.priorLoad : 0,priorRecorded:previous ? history.priorRecorded : 0,
              priorHard:previous ? history.priorHard : null,twoDaysAgo:history.twoDaysAgo,
              priorAerobicMinutes:history.priorAerobicMinutes,
              gapDays:returning ? (start-lastRide>=7 ? start-lastRide : lastRide-previousRide) : 0,
              wellness:trigger.kind==="wellness" ? flagged : [],swap:options.workoutSwap!==false,sizing
            });
          }
          const delta = result.minutes - base.minutes;
          weekMinutes.set(week, weekMinutes.get(week) + delta);
          dayMinutes.set(day, dayMinutes.get(day) + delta);
        }
        adjusted ||= !!result.adaptive && ["reduce","easy","rest"].includes(result.adaptive.level);
        const stress = planLoad(result);
        if (result.minutes > 0 && result.type !== "rest") {
          const singleAerobicRide = minutes === 0 && result.type === "endurance" && positive(result.ifactor) &&
            result.ifactor <= 0.75 && stress <= Math.round(result.minutes / 60 * 100 * 0.75 ** 2);
          aerobicMinutes = singleAerobicRide ? result.minutes : 0;
        }
        minutes += result.minutes || 0;
        if (ridePrescription(result)) cyclingMinutes += result.minutes || 0;
        load += stress;
        if (contributions && stress>0) contributions.push({minutes:result.minutes,stress,source:"planned"});
        if (!hard && (demandingRide(result) || (result.type === "strength" && result.minutes >= 45))) {
          hard = true;
          if (explanations) hardSession=sessionEvidence(result);
        }
      }
      if (options.fatigueDetection !== false && measuredCycling >= 90) {
        const overrun = majorRecoveryOverrun(planned.map(i => workouts[i]), actuals, unlinked, timedOwners, ftp);
        if (overrun) {
          let priorHardDays = 0;
          for (let prior = day - 6; prior < day; prior++) if (demandingCyclingDays.has(prior)) priorHardDays++;
          scheduleOverrunRecovery(recoveryWindows, day, date, overrun, priorHardDays);
        }
      }
      if (hardCycling || measuredCycling >= 90) demandingCyclingDays.add(day);
      // Compare only recorded cycling with the scheduled baseline. This keeps a replay of an
      // adapted calendar stable and prevents forecasts or cross-training from triggering this rule.
      if (measuredCycling >= Math.max(90, 0.85 * hardLimit)) {
        const scheduled = planned.map(i => workouts[i]).filter(ridePrescription).reduce((sum, w) =>
          sum + planLoad(isPinned(w) ? w : w.adaptive?.base || w), 0);
        if (measuredCycling - scheduled >= 0.4 * hardLimit) {
          lastOverrun = {day, date, load:measuredCycling, planned:scheduled,
            minLoad:Math.max(90,0.85*hardLimit),minExcess:0.4*hardLimit};
        }
      }
      if (day>=start) Object.assign(days[date],{load:round(load),plannedLoad:round(load-recordedLoad),minutes,adjusted});
      if (explanations) {
        history.contributions=contributions;
        history.priorRecorded=recordedLoad;
        history.priorHard=hardSession || {kind:"load",limit:load>=hardLimit ? hardLimit : 0.85*hardLimit};
      }
      hard ||= load >= hardLimit || (history.lastHard === day - 1 && load >= 0.85 * hardLimit);
      history.acute += (load - history.acute) / 7;
      history.chronic += (load - history.chronic) / 42;
      if (hard) {
        history.hardStreak = history.lastHard === day - 1 ? history.hardStreak + 1 : 1;
        history.lastHard = day;
      }
      if (actuals.length && load > 0) history.activeDays++;
      history.twoDaysAgo = gap === 0 ? history.priorLoad : 0;
      history.priorLoad = load;
      history.priorAerobicMinutes = aerobicMinutes;
      history.lastDay = day;
    }
    return {workouts:changes.length || reasonChanges.length ? output : workouts, changes, reasonChanges, days};
  }
  return {replan, workoutVersions, restoreWorkoutVersion, seasonPlans, planForDate, dayAvailability, preparationDays, matchPlannedRides, matchesFollowUp, recordingsMayReplace, unlinkedActivities, recordedRideStart, recordedDay, inTimeZone, isRecordedRide, activityLoad, withPowerLoad, withRecordedFtp, wellnessSignals, defaults};
});
