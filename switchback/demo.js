/* Synthetic sample history for the tab-local demo account. */
(function (root) {
  "use strict";

  const FTP = 150;
  const durations = [1, 2, 5, 10, 20, 30, 60, 120, 300, 600, 1200, 1800, 3600, 7200];
  const rideStyles = {
    endurance: {title:"Neighborhood endurance ride", sport:"cycling", minutes:[55, 85], factor:[.59, .71], speed:[22, 27], heart:[119, 138]},
    tempo: {title:"Rolling tempo loop", sport:"cycling", minutes:[45, 75], factor:[.75, .87], speed:[24, 31], heart:[137, 155]},
    indoor: {title:"Zwift intervals", sport:"indoor cycling", minutes:[38, 65], factor:[.77, .90], speed:[25, 33], heart:[135, 157]},
    long: {title:"Weekend café loop", sport:"cycling", minutes:[95, 150], factor:[.60, .70], speed:[21, 26], heart:[121, 140]}
  };

  function create(today, addDays) {
    // Fixed seed keeps sample rides consistent across refreshes and separates them from any real account.
    let seed = 73129;
    function random(low, high) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return low + (high - low) * seed / 4294967296;
    }
    const integer = (low, high) => Math.round(random(low, high));
    const decimal = value => Math.round(value * 10) / 10;
    const historyDays = 181;
    const dateAt = offset => addDays(today, offset);
    const historyStart = Date.parse(dateAt(-historyDays));
    const activities = [], wellness = [];
    const workouts = [
      {id:"demo-review", date:dateAt(-1), title:"Two-hour recovery ride", type:"recovery", minutes:120, ifactor:.5},
      {id:"demo-timed-ride", date:dateAt(-2), title:"Local club ride", type:"endurance", minutes:75, ifactor:.66, fixed:true, plannedRide:{startTime:"18:00"}}
    ];

    function recordRide(date, style, start, title = style.title, minutes = integer(...style.minutes)) {
      const np = integer(...style.factor.map(factor => factor * FTP));
      const avgPower = Math.round(np * random(.80, .95));
      const intensityFactor = np / FTP;
      const avgHR = integer(...style.heart);
      const speed = random(...style.speed) / 3.6;
      const isIndoor = style.sport === "indoor cycling";
      const km = decimal(speed * minutes * .06);
      const kcal = Math.round(avgPower * minutes * .06 * random(.95, 1.07));
      const improvement = .94 + .06 * (Date.parse(date) - historyStart) / (historyDays * 86400000);
      const effort = style === rideStyles.tempo || style === rideStyles.indoor;
      const watts = effort ? [610, 570, 510, 403, 315, 282, 240, 205, 179, 166, 155, 146, 135, 116] :
        [430, 390, 325, 270, 215, 195, 174, 156, 138, 127, 120, 116, 109, 101];
      const variation = random(.87, 1.05) * improvement;
      const powerPeaks = Object.fromEntries(durations.flatMap((seconds, index) => {
        if (seconds > minutes * 60) return [];
        const floor = Math.round(avgPower + (np - avgPower) * Math.max(0, 1 - seconds / (minutes * 60)));
        return [[seconds, Math.max(floor, Math.round(watts[index] * variation))]];
      }));
      const seconds = minutes * 60;
      const easyShare = effort ? .25 : .40;
      const zoneOne = Math.round(seconds * easyShare);
      const zoneTwo = Math.round(seconds * (effort ? .47 : .60));
      const zoneThree = seconds-zoneOne-zoneTwo;
      const powerZoneSeconds = {1:zoneOne,2:zoneTwo,3:zoneThree,4:0,5:0,6:0,7:0,SS:0};
      const activity = {
        id:"demo-ride-" + date, date, title, sport:style.sport, source:"Demo",
        startLocal:date + "T" + start + ":00", minutes, km, kcal, activeKcal:kcal,
        avgPower, np, tss:decimal(minutes / 60 * intensityFactor ** 2 * 100), tssSource:"Demo",
        powerPeaks, powerZoneSeconds, intensityFactor, avgHR, maxHR:avgHR + integer(9, 20),
        speed, maxSpeed:speed * random(1.3, 1.8), ascent:isIndoor ? integer(45, 190) : Math.round(km * random(4, 12)),
        cadence:integer(75, 94), trainingEffect:decimal(random(effort ? 2.8 : 1.7, effort ? 4.0 : 3.1)),
        anaerobicEffect:decimal(random(effort ? .6 : 0, effort ? 2.6 : .5)), ftp:FTP,
        vo2:integer(35, 38)
      };
      activities.push(activity);
    }

    for (let offset = -historyDays; offset <= 0; offset++) {
      const date = dateAt(offset);
      const weekday = new Date(date + "T12:00:00Z").getUTCDay();
      if (offset === -1) recordRide(date, rideStyles.indoor, "17:35", "Zwift rolling group ride", 64);
      else if (offset === -2) recordRide(date, rideStyles.endurance, "18:04", "Evening club loop", 78);
      else if (offset < -3) {
        if (weekday === 2) recordRide(date, rideStyles.indoor, "18:15");
        else if (weekday === 4) recordRide(date, random(0, 1) < .55 ? rideStyles.tempo : rideStyles.endurance, "17:30");
        else if (weekday === 6) recordRide(date, rideStyles.long, "09:10");
        else if (weekday === 0 && random(0, 1) < .32) recordRide(date, rideStyles.endurance, "10:40");
      }
      const tired = offset >= -2;
      const row = {date, sleepMinutes:integer(tired ? 365 : 400, tired ? 416 : 505),
        restingHR:integer(tired ? 59 : 52, tired ? 63 : 59), hrv:integer(tired ? 34 : 44, tired ? 43 : 62)};
      if ([1, 3, 6].includes(weekday) || offset === 0) row.weightKg = decimal(74.8 - (offset + historyDays) / 150 + random(-.5, .5));
      wellness.push(row);
    }

    const upcoming = [
      [0,"Easy spin","recovery",35,.51], [1,"Aerobic endurance","endurance",60,.65],
      [3,"Tempo intervals","tempo",55,.79], [5,"Long endurance","endurance",110,.66],
      [7,"Threshold intervals","threshold",55,.87], [9,"Easy endurance","endurance",60,.63],
      [11,"Weekend endurance","endurance",125,.65]
    ];
    const notes={
      recovery:"Keep the pedals turning easily and skip the surges. Full rest is an option.",
      endurance:"Ride steady endurance, keeping climbs controlled.",
      tempo:"Ride 3 x 8 min at 80–87% FTP, with 3 min easy between efforts.",
      threshold:"Ride 3 × 8 min at 95–100% FTP, with 3 min easy between efforts."
    };
    for (const [offset,title,type,minutes,ifactor] of upcoming) {
      workouts.push({id:"demo-workout-" + offset,date:dateAt(offset),title,type,minutes,ifactor,notes:notes[type]});
    }
    const settings = {ftp:FTP};
    const nutrition = {days:{}};
    return {state:{workouts,activities,wellness,settings,nutrition}, reports:{rides:activities,complete:true,demo:true}};
  }

  if (typeof module === "object" && module.exports) module.exports = {create};
  else root.SwitchbackDemo = {create};
})(globalThis);
