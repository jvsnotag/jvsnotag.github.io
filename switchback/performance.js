/* Power records and rider profiles use measured efforts, in elapsed seconds. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.RidePerformance = factory();
})(globalThis, function () {
  "use strict";

  const durations = [1,2,5,10,20,30,60,120,300,600,1200,1800,3600,7200,18000];
  const dayMs = 86400000;
  const stamp = day => Date.parse(day + "T00:00:00Z");
  const offset = (day, n) => new Date(stamp(day) + n * dayMs).toISOString().slice(0,10);
  const positive = n => Number.isFinite(n) && n > 0;
  const isCycling = row => /cycl|bik|ride|mtb|bmx|velodrome/i.test(row.sport || row.activityType || "");
  const periodRows = (rows, today, days) => {
    const start = days ? offset(today,1 - days) : "";
    return rows.filter(row => row.date >= start && row.date <= today && Number.isFinite(stamp(row.date)));
  };
  const label = s => s < 60 ? s + " sec" : s < 3600 ? s / 60 + " min" : s / 3600 + " hr";
  const profiles = {
    Sprinter:{icon:"zap", description:"Your best match is the finishing sprint. A brief jump in power opens a gap on fast, flat finishes.", pros:["Lorena Wiebes","Mark Cavendish"],terrain:"Bunch sprints and fast criteriums"},
    Puncheur:{icon:"mountain", description:"Short climbs and sharp accelerations suit this profile. A surge over the crest can decide a rolling race.", pros:["Lotte Kopecky","Julian Alaphilippe"],terrain:"Rolling classics and uphill finishes"},
    Rouleur:{icon:"route", description:"Long turns on the front suit a rider who can keep producing power deep into a ride.", pros:["Lucinda Brand","Wout van Aert"],terrain:"Breakaways, crosswinds and rolling roads"},
    "Time Trialist":{icon:"clock", description:"The long solo effort is your specialty. Even pacing helps turn sustained power into speed against the clock.", pros:["Chloé Dygert","Filippo Ganna"],terrain:"Time trials and long solo moves"},
    Climber:{icon:"mountain", description:"Sustained watts per kilogram give this profile an advantage as the gradient rises.", pros:["Ashleigh Moolman-Pasio","Sepp Kuss"],terrain:"Long ascents and mountain stages"},
    "All-Rounder":{icon:"layers", description:"A balanced power curve fits races that mix accelerations, climbing and sustained riding.", pros:["Demi Vollering","Tadej Pogačar"],terrain:"Mixed courses and stage races"}
  };

  // Use the most recent weigh-in on or before the ride, up to 30 days old.
  function weightAt(weights, date) {
    let lo = 0, hi = weights.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (weights[mid].date <= date) lo = mid + 1;
      else hi = mid;
    }
    const row = weights[lo - 1];
    return row && stamp(date) - stamp(row.date) <= 30 * dayMs ? row.weightKg : null;
  }
  function powerCurve(rides, wellness, unit = "W", seconds = durations) {
    const weights = wellness.filter(r => positive(r.weightKg)).slice().sort((a,b) => a.date.localeCompare(b.date));
    const records = {};
    for (const row of rides) {
      if (!isCycling(row) || !row.powerPeaks) continue;
      const kg = positive(row.weightKg) ? row.weightKg : weightAt(weights, row.date);
      for (const sec of seconds) {
        const watts = row.powerPeaks[sec];
        if (!positive(watts) || (positive(row.minutes) && sec > row.minutes * 60 + 1)) continue;
        const wkg = kg ? watts / kg : null;
        const value = unit === "W/kg" ? wkg : watts;
        if (value == null) continue;
        const best = records[sec];
        if (!best || value > best.value || (value === best.value && row.date < best.date)) {
          records[sec] = {sec, watts, wkg, value, date:row.date, id:row.id, title:row.title, source:row.source};
        }
      }
    }
    return records;
  }
  // Daily recorded stress, including rest days. Apply older history before the
  // visible range so changing the chart window never resets the baseline.
  function fitnessHistory(activities, from, through, ftp, adaptive, windows = {fitness:42, fatigue:7}) {
    const daily = new Map();
    for (const activity of activities) {
      const date = adaptive.recordedRideStart(activity)?.date || activity.date;
      if (!Number.isFinite(stamp(date)) || date > through) continue;
      if (!positive(activity.minutes) && !(Number.isFinite(activity.tss) && activity.tss >= 0)) continue;
      daily.set(date, (daily.get(date) || 0) + adaptive.activityLoad(activity, ftp));
    }
    const dates = [...daily.keys()].sort();
    if (!dates.length || from > through) return [];
    let fitness = 0, fatigue = 0, last;
    function advance(date, load) {
      const days = last ? (stamp(date) - stamp(last)) / dayMs : 1;
      fitness = fitness * (1 - 1/windows.fitness) ** days + load / windows.fitness;
      fatigue = fatigue * (1 - 1/windows.fatigue) ** days + load / windows.fatigue;
      last = date;
    }
    for (const date of dates) {
      if (date >= from) break;
      advance(date, daily.get(date));
    }
    const days = [];
    for (let date = dates[0] > from ? dates[0] : from; date <= through; date = offset(date, 1)) {
      const load = daily.get(date) || 0;
      advance(date, load);
      days.push({date, load, fitness, fatigue, form:fitness - fatigue});
    }
    return days;
  }

  // Carry recorded fitness forward with the same daily recurrence. The planner
  // identifies outstanding load even on days with several plans and recordings.
  function projectFitness(latest, forecast, today, through, from=today, windows = {fitness:42, fatigue:7}) {
    if (through < today || from > through) return [];
    const pending = forecast[today]?.plannedLoad || 0;
    if (!latest && !Object.entries(forecast).some(([date,day]) =>
      date >= today && date <= through && day.plannedLoad > 0)) return [];
    let fitness = (latest?.fitness || 0) + pending / windows.fitness;
    let fatigue = (latest?.fatigue || 0) + pending / windows.fatigue;
    let last=today;
    function advance(date,load) {
      const gap=(stamp(date)-stamp(last))/dayMs;
      fitness=fitness*(1 - 1/windows.fitness)**gap+load/windows.fitness;
      fatigue=fatigue*(1 - 1/windows.fatigue)**gap+load/windows.fatigue;
      last=date;
    }
    const days=[];
    if (!latest && from<=today) days.push({date:today,load:pending,fitness,fatigue,form:fitness-fatigue,projected:true});
    // When jumping to a distant week, decay through empty days in one step.
    const first = from>today ? from : offset(today,1);
    if (first>offset(today,1)) {
      for (const date of Object.keys(forecast).filter(date=>date>today && date<first).sort()) {
        advance(date,forecast[date].plannedLoad || 0);
      }
    }
    for (let date=first; date<=through; date=offset(date,1)) {
      const load=forecast[date]?.plannedLoad || 0;
      advance(date,load);
      days.push({date,load,fitness,fatigue,form:fitness-fatigue,projected:true});
    }
    return days;
  }

  const formBands = [
    {floor:25, name:"Transition", tone:"transition"},
    {floor:5, name:"Fresh", tone:"fresh"},
    {floor:-10, name:"Balanced", tone:"balanced"},
    {floor:-30, name:"Building", tone:"building"},
    {floor:-Infinity, name:"High strain", tone:"strain"}
  ];
  const formBand = value => formBands.find(band => value >= band.floor);

  const bands = [[5,3.5,"Sprint"],[60,1.7,"Surge"],[300,1.18,"Five-minute power"],
    [1200,1,"Twenty-minute power"],[3600,.91,"Hour power"],[7200,.8,"Two-hour power"]];
  function profileFor(records, perKg) {
    const anchors = bands.filter(([s]) => records[s]).map(([sec,factor,name]) =>
      ({sec,name,equivalent:records[sec].watts / factor}));
    if (![5,60,300,1200].every(s => records[s]) || !(records[3600] || records[7200])) {
      return {type:null, strengths:[], reason:"A profile needs measured 5 sec, 1 min, 5 min and 20 min efforts, plus a 1 hr or 2 hr effort."};
    }
    const sorted = anchors.map(a => a.equivalent).sort((a,b) => a-b);
    const median = (sorted[Math.floor((sorted.length-1)/2)] + sorted[Math.floor(sorted.length/2)]) / 2;
    const strengths = anchors.map(a => ({...a,index:Math.round(a.equivalent / median * 100)}));
    const index = Object.fromEntries(strengths.map(a => [a.sec,a.index]));
    const candidates = [["Sprinter",index[5]],["Puncheur",.7 * index[60] + .3 * index[300]]];
    if (index[3600]) candidates.push(["Time Trialist",.7 * index[3600] + .3 * index[1200]]);
    if (index[7200]) candidates.push(["Rouleur",index[7200]]);
    if (perKg[1200] && perKg[300]) {
      const climbing = Math.min(perKg[1200].value / 4, perKg[300].value / 4.8);
      candidates.push(["Climber",Math.min(1.4,climbing) * (.55 * index[300] + .45 * index[1200])]);
    }
    candidates.sort((a,b) => b[1] - a[1]);
    const type = candidates[0][1] < 110 || candidates[0][1] - candidates[1][1] < 3 ? "All-Rounder" : candidates[0][0];
    return {type,strengths};
  }
  return {fitnessHistory,projectFitness,formBands,formBand,durations,profiles,periodRows,label,positive,isCycling,powerCurve,profileFor,offset,stamp,dayMs};
});
