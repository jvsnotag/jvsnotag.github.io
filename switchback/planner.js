(function (root, factory) {
  const planner = factory();
  if (typeof module === "object" && module.exports) module.exports = planner;
  if (root) root.RidePlanner = planner;
})(typeof window === "undefined" ? undefined : window, function () {
  "use strict";

  const DAY = 86400000;
  const isoPattern = /^\d{4}-\d{2}-\d{2}$/;

  // Workouts and wellness readings are civil dates. Only an actual instant crosses zones.
  const legacyZone = "America/New_York";
  const zoneFormats = new Map();
  let deviceZone, lastDetection = -Infinity;
  function detectZone(now = Date.now()) {
    if (now < lastDetection || now - lastDetection >= 60000) {
      deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      lastDetection = now;
    }
    return deviceZone;
  }
  function canonicalZone(value) {
    if (typeof value !== "string" || value.length > 80 ||
        !/^(?:UTC|GMT|[A-Za-z_]+(?:\/[A-Za-z0-9_+.-]+)+)$/.test(value)) return false;
    try { return new Intl.DateTimeFormat("en", {timeZone:value}).resolvedOptions().timeZone; }
    catch { return false; }
  }
  const validZone = value => Boolean(canonicalZone(value));
  function zone(settings) {
    if (typeof window !== "undefined") {
      settings ??= window.RideTrainingHost?.getState()?.settings;
      return settings?.timeZoneMode === "fixed" ? settings.timeZone : detectZone();
    }
    // Old boards have no zone until their first visit in the updated dashboard.
    return settings?.timeZone || legacyZone;
  }
  function wall(instant = Date.now(), timeZone = zone()) {
    if (!zoneFormats.has(timeZone)) {
      const format = new Intl.DateTimeFormat("en-US", {timeZone, year:"numeric", month:"2-digit", day:"2-digit",
        hour:"2-digit", minute:"2-digit", hourCycle:"h23", timeZoneName:"short"});
      if (zoneFormats.size >= 100) zoneFormats.clear();
      zoneFormats.set(timeZone, format);
    }
    const parts = Object.fromEntries(zoneFormats.get(timeZone).formatToParts(instant).map(p => [p.type, p.value]));
    return {date:parts.year+"-"+parts.month+"-"+parts.day, time:parts.hour+":"+parts.minute, label:parts.timeZoneName};
  }
  const zoneLabels = new Map();
  function label(timeZone = zone()) {
    if (!zoneLabels.has(timeZone)) {
      const display = new Intl.DateTimeFormat("en-US", {timeZone, timeZoneName:"shortGeneric"});
      zoneLabels.set(timeZone, display.formatToParts().find(p => p.type === "timeZoneName").value);
    }
    return zoneLabels.get(timeZone);
  }
  const clock = {validZone, canonicalZone, detectZone, zone, wall, label, day:(now, timeZone)=>wall(now, timeZone).date};

  function isDate(value) {
    if (typeof value !== "string" || !isoPattern.test(value)) return false;
    const date = new Date(value + "T00:00:00Z");
    return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
  }

  function stamp(date) { return Date.parse(date + "T00:00:00Z"); }
  function addDays(date, n) { return new Date(stamp(date) + n * DAY).toISOString().slice(0, 10); }
  function daysBetween(a, b) { return Math.round((stamp(b) - stamp(a)) / DAY); }
  function monday(date) { return addDays(date, -((new Date(stamp(date)).getUTCDay() + 6) % 7)); }

  // The builder and account service use the same limits when reading a saved target plan.
  function targetSettings(raw, start, end) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error("Invalid plan targets.");
    const settings = {};
    function copyRange(source, target, key, min, max, whole = false) {
      const value = source[key];
      if (value === undefined) return;
      if (!Number.isFinite(value) || value < min || value > max || (whole && !Number.isInteger(value)))
        throw Error("Plan target " + key + " must be between " + min + " and " + max + ".");
      target[key] = value;
    }
    copyRange(raw, settings, "recoveryEvery", 2, 8, true);
    copyRange(raw, settings, "buildStep", 0, 20);
    copyRange(raw, settings, "recoveryCut", 10, 70);
    copyRange(raw, settings, "speedKmh", 3, 80);
    if (raw.sports !== undefined) {
      if (!Array.isArray(raw.sports) || raw.sports.length > 4) throw Error("Choose up to four cross-training sports.");
      const used = new Set();
      settings.sports = raw.sports.map(row => {
        if (!row || !["run","swim","walk","strength"].includes(row.sport) || used.has(row.sport) ||
            !Number.isInteger(row.day) || row.day < 0 || row.day > 6)
          throw Error("Choose one target day for each cross-training sport.");
        used.add(row.sport);
        const item = {sport:row.sport,day:row.day};
        copyRange(row,item,"minutes",0,1500,true);
        copyRange(row,item,"load",0,3000);
        copyRange(row,item,"km",0,1000);
        if (!item.minutes && !item.load && !item.km) throw Error("Enter a weekly cross-training target.");
        return item;
      });
    }
    if (raw.weeks !== undefined) {
      if (!Array.isArray(raw.weeks) || raw.weeks.length > 106) throw Error("Too many weekly targets.");
      const seen = new Set();
      settings.weeks = raw.weeks.map(row => {
        if (!row || !isDate(row.week) || monday(row.week) !== row.week || row.week < monday(start) ||
            row.week > end || seen.has(row.week)) throw Error("Choose a different plan week for each custom target.");
        seen.add(row.week);
        const item = {week:row.week};
        if (row.phase !== undefined) {
          if (!["Base","Build","Race preparation","Recovery","Taper"].includes(row.phase)) throw Error("Choose a valid weekly phase.");
          item.phase = row.phase;
        }
        copyRange(row, item, "minutes", 0, 1500, true);
        copyRange(row, item, "load", 0, 3000);
        copyRange(row, item, "km", 0, 2000);
        if (Object.keys(item).length === 1) throw Error("Set a phase or at least one target for the selected week.");
        return item;
      }).sort((a,b) => a.week.localeCompare(b.week));
    }
    return settings;
  }

  function stress(workout) {
    if (Number.isFinite(workout.tss) && workout.tss >= 0) return workout.tss;
    if (workout.type === "rest" || !(workout.minutes > 0) || !(workout.ifactor > 0)) return 0;
    return Math.round(workout.minutes / 60 * workout.ifactor ** 2 * 1000) / 10;
  }

  // Each timed ride keeps its specific discipline and a broader training zone for load planning.
  // Factors estimate the entire session, including recoveries. Riders can adjust the estimate.
  const rideTypes = {
    recovery:  {label:"Recovery spin", zone:"recovery", factor:.50, group:"Steady rides"},
    endurance: {label:"Endurance (Zone 2)", zone:"endurance", factor:.65, group:"Steady rides"},
    tempo:     {label:"Tempo", zone:"tempo", factor:.80, group:"Steady rides"},
    sweetSpot: {label:"Sweet spot", zone:"threshold", factor:.84, group:"Interval workouts"},
    threshold: {label:"Threshold", zone:"threshold", factor:.90, group:"Interval workouts"},
    overUnder: {label:"Over-unders", zone:"threshold", factor:.88, group:"Interval workouts"},
    vo2:       {label:"VO₂ max intervals", zone:"vo2", factor:.88, group:"Interval workouts"},
    intervals: {label:"Mixed intervals", zone:"threshold", factor:.82, group:"Interval workouts"},
    anaerobic: {label:"Anaerobic repeats", zone:"vo2", factor:.86, group:"Interval workouts"},
    sprint:    {label:"Sprint intervals", zone:"vo2", factor:.78, group:"Interval workouts"},
    climbing:  {label:"Hill repeats", zone:"threshold", factor:.84, group:"Interval workouts"},
    cadence:   {label:"Cadence drills", zone:"endurance", factor:.64, group:"Skills and events"},
    groupRide: {label:"Group ride", zone:"endurance", factor:.70, group:"Skills and events"},
    raceSim:   {label:"Race simulation", zone:"threshold", factor:.90, group:"Skills and events"},
    timeTrial: {label:"Time trial", zone:"threshold", factor:.91, group:"Skills and events"},
    openers:   {label:"Race openers", zone:"tempo", factor:.68, group:"Skills and events"},
    strengthEndurance: {label:"Strength endurance", zone:"tempo", factor:.78, group:"Interval workouts"},
    microbursts: {label:"Microbursts", zone:"vo2", factor:.86, group:"Interval workouts"},
    durability: {label:"Durability", zone:"endurance", factor:.72, group:"Steady rides"},
    ftpTest:   {label:"FTP test", zone:"threshold", factor:.87, group:"Skills and events"}
  };

  function session(title, type, minutes, ifactor, notes) {
    return {title, type, minutes, ifactor, notes};
  }

  const rest = () => session("Rest day", "rest", 0, 0, "A day off the bike. Leave the time open for recovery.");
  const easy = (minutes) => session("Recovery spin", "recovery", minutes, 0.50, "Keep the pedals turning easily and skip the surges. Full rest is an option.");
  const aerobic = (minutes, intensity = 0.65) => session("Aerobic endurance", "endurance", minutes, intensity, "Steady, conversational riding on a flat route or with an easy Zwift group.");

  function proposedWeek(week) {
    if (week === 19) {
      return [
        rest(), session("Race tune-up", "tempo", 50, 0.74, "After warming up, ride 2 × 6 min at tempo with easy pedaling between efforts."),
        aerobic(50), rest(), session("Pre-race openers", "endurance", 30, 0.60, "Spin easily with three short, relaxed accelerations, allowing full recovery."),
        session("Gravel century", "race", 360, 0.70, "Example goal event. Duration and training load are planning estimates."),
        rest()
      ];
    }
    if (week === 18) {
      return [
        rest(), session("Threshold tune-up", "threshold", 60, 0.80, "Ride 2 × 8 min around threshold with 5 min easy between efforts."),
        aerobic(65), session("Tempo intervals", "tempo", 60, 0.76, "Ride 2 × 12 min at tempo. Keep the remainder easy."),
        easy(30), session("Weekend endurance", "endurance", 125, 0.67, "Ride steady endurance, keeping climbs controlled."), aerobic(60)
      ];
    }
    if (week % 4 === 3) {
      return [rest(), aerobic(65), easy(40), session("Steady tempo", "tempo", 65, 0.73, "Two short tempo efforts within a mostly easy ride."), rest(), aerobic(115, 0.66), aerobic(65)];
    }
    const cycle = week % 4;
    const stage = week < 8 ? 0 : week < 16 ? 1 : 2;
    const tuesday = stage === 0
      ? session("Sweet spot intervals", "threshold", 80 + cycle * 5, 0.82, "Start with 3 × 10 min at 88–92% FTP, with 5 min easy between efforts. Keep the warm-up and cool-down easy.")
      : stage === 1 && cycle === 1
        ? session("VO₂ max intervals", "vo2", 75, 0.84, "Ride 5 × 3 min at 110–115% FTP with 3 min easy between efforts. Warm up and cool down gradually.")
        : session("Threshold intervals", "threshold", 85, 0.84, "Ride 3 × 10 min at 95–100% FTP, with 5 min easy between efforts.");
    const thursday = stage === 2
      ? session("Gravel tempo", "tempo", 85, 0.80, "Ride 3 × 15 min at tempo on rolling terrain with 6 min easy between efforts.")
      : session("Tempo intervals", "tempo", 80 + cycle * 5, 0.78, "Ride 2 × 18 min at 80–88% FTP. Pedal easily for 6 min between efforts.");
    const longMinutes = 180 + cycle * 15 + stage * 15;
    const long = session("Long endurance ride", "endurance", longMinutes, 0.68, "Sustain conversational endurance on rolling terrain. Use the ride to practice your race fueling routine.");
    return [rest(), tuesday, aerobic(95, 0.67), thursday, easy(40), long, aerobic(85, 0.65)];
  }

  // The local starter is a generic 20-week Monday-to-Sunday schedule.
  // Existing signed-in calendars come from the rider's authenticated board.
  function generatePlan(start = monday(clock.day()), end, race = {}) {
    if (!isDate(start)) return [];
    const first = monday(start);
    const raceDay = addDays(first, 19 * 7 + 5);
    const finalDay = addDays(raceDay, 1);
    if (end === undefined) end = finalDay;
    if (!isDate(end) || end < start) return [];
    const workouts = [];
    const last = end < finalDay ? end : finalDay;
    let cachedWeek = -1;
    let sessions;
    for (let date = start; date <= last; date = addDays(date, 1)) {
      const index = daysBetween(first, date);
      const week = Math.floor(index / 7);
      if (week !== cachedWeek) { sessions = proposedWeek(week); cachedWeek = week; }
      const phase = week >= 18 ? "Taper" : week % 4 === 3 ? "Recovery" : week < 8 ? "Base" : week < 16 ? "Build" : "Race preparation";
      const workout = {...sessions[index % 7], id: "plan-" + date, date, phase, fixed: date === raceDay, estimated: true};
      if (date === raceDay && race) {
        for (const key of ["title", "notes", "venue", "goalTime"]) {
          if (typeof race[key] === "string" && race[key]) workout[key] = race[key];
        }
        for (const key of ["minutes", "ifactor"]) {
          if (Number.isFinite(race[key]) && race[key] >= 0) workout[key] = race[key];
        }
      }
      workouts.push(workout);
    }
    return workouts;
  }

  // Rest and short recovery spins end a run of training days. Long endurance,
  // strength and quality intervals each need a lighter day before the next one.
  function kind(item) {
    if (!item) return "empty";
    if (item.type === "rest" || (item.type === "recovery" && item.minutes <= 60)) return "rest";
    if (["race", "strength", "vo2", "threshold", "tempo"].includes(item.type) ||
      item.minutes >= 150 || item.ifactor >= 0.80) return "hard";
    return "easy";
  }

  function canReschedule(workout, today, matches) {
    return !!workout && workout.date >= today && !workout.done && workout.type !== "race" &&
      !(workout.type==="rest" && workout.phase==="Time off") &&
      workout.followUp?.choice !== "replace" && (!workout.fixed || !!workout.plannedRide) && !matches?.has(workout.id);
  }

  // A date change leaves the dose adaptive unless the rider keeps a prescription pinned.
  function reschedule(workouts, id, targetDate, today, options = {}) {
    const fail = error => ({workouts, changes: [], error});
    if (!Array.isArray(workouts) || !isDate(targetDate) || !isDate(today)) return fail("Choose a valid calendar date.");
    const selected = workouts.find(item => item.id === id);
    if (!selected) return fail("This workout is no longer on the calendar.");
    if (!canReschedule(selected, today, options.matches) || options.recordedWorkouts?.some(w => w.id === id)) return fail("This session is complete, in the past, or fixed on the calendar.");
    if (targetDate < today) return fail("Choose today or a future date.");
    if ((options.startDate && targetDate < options.startDate) || (options.endDate && targetDate > options.endDate)) return fail("Choose a date within the plan.");
    if (selected.date === targetDate) return {workouts, changes: []};
    if (workouts.some(w=>w.date===targetDate && w.type==="rest" && w.phase==="Time off"))
      return fail("This date is reserved for time off. Choose another day or edit your break.");
    const blocked = new Set(options.blockedDates);
    if (blocked.has(targetDate) || blocked.has(selected.date)) return fail("One of these dates is unavailable.");
    const races = workouts.filter(item => item.type === "race");
    if (races.some(race => selected.date < race.date ? targetDate >= race.date : targetDate <= race.date)) {
      return fail("Keep this workout on the same side of race day.");
    }
    if (selected.plannedRide && workouts.some(w => w.date === targetDate && w.plannedRide?.startTime === selected.plannedRide.startTime)) {
      return fail("A planned ride already starts at this time. Edit the ride to choose another start time.");
    }
    const nearRace = options.preRace ?? races.some(race => {
      const windowDays = race.eventPriority === "C" ? 0 : race.eventPriority === "B" ? 1 : 2;
      return race.date > targetDate && daysBetween(targetDate,race.date) <= windowDays;
    });
    const pinPrescription = options.pinPrescription ?? Boolean(selected.pinned);
    const plannedDose = pinPrescription ? selected : selected.adaptive?.base || selected;
    if (kind(plannedDose) === "hard" && nearRace) {
      return fail("Keep this pre-race day open for easy riding and rest.");
    }
    const changes = [{id, from:selected.date, to:targetDate, reason:"Moved by you"}];
    const moved = {...selected, date:targetDate};
    delete moved.followUp;
    if (!moved.plannedRide && options.additionalTo?.length) {
      moved.followUp = {choice:"keep", activityIds:[...new Set(options.additionalTo)].sort()};
    }
    if (pinPrescription) moved.pinned = true;
    else delete moved.pinned;
    const revised = workouts.map(w => w.id === id ? moved : w)
      .sort((a,b) => a.date.localeCompare(b.date));
    return {workouts:revised, changes};
  }

  return {clock, defaultRecoveryCut:42, addDays, stress, targetSettings, generatePlan, canReschedule, reschedule, rideTypes};
});
