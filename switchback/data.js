/* Garmin activity and wellness files are parsed entirely on the device. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require("./planner.js").clock);
  else root.RideData = factory(root.RidePlanner.clock);
})(typeof globalThis === 'undefined' ? this : globalThis, function (clock) {
  'use strict';

  const powerDurations = [1,2,5,10,20,30,60,120,300,600,1200,1800,3600,7200,18000];
  // A time gap, missing watt reading, or track boundary starts a fresh rolling window.
  function trackPeaks(tracks) {
    const peaks = {};
    for (const track of tracks) {
      let prefix = [0], previous;
      for (const point of children(track,'Trackpoint')) {
        const time = Date.parse(childText(point,'Time'));
        const text = point.getElementsByTagNameNS('*','Watts')[0]?.textContent?.trim();
        const watts = text ? Number(text) : NaN;
        if (time - previous !== 1000) prefix = [0];
        previous = time;
        if (!Number.isFinite(time) || !Number.isFinite(watts) || watts < 0 || watts >= 65535) {
          prefix = [0];
          continue;
        }
        const n = prefix.length;
        prefix.push(prefix[n-1] + watts);
        for (const sec of powerDurations) {
          if (sec > n) break;
          const avg = (prefix[n] - prefix[n-sec]) / sec;
          if (avg > (peaks[sec] || 0)) peaks[sec] = round(avg);
        }
      }
    }
    return peaks;
  }
  const lbToKg = 0.45359237;
  const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
  const result = () => ({ activities: [], wellness: [], warnings: [], errors: [] });
  const plain = value => String(value ?? '').trim();
  const slug = value => plain(value).toLowerCase().replace(/[^a-z0-9]/g, '');
  const pad = value => String(value).padStart(2, '0');
  const round = value => Math.round(value * 1000000) / 1000000;

  function validDate(year, month, day) {
    const value = new Date(Date.UTC(year, month - 1, day));
    if (year < 1900 || year > 2200 || value.getUTCMonth() + 1 !== month || value.getUTCDate() !== day) return '';
    return year + '-' + pad(month) + '-' + pad(day);
  }

  // The Garmin activities export uses device-local dates. Never derive these from midnight UTC.
  function calendarDate(input) {
    const raw = plain(input);
    let match = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?=$|[ T,])/);
    if (match) return validDate(+match[1], +match[2], +match[3]);
    match = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?=$|[ T,])/);
    if (match) return validDate(+match[3], +match[1], +match[2]);
    match = raw.match(/^(?:[A-Za-z]+,\s*)?([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/);
    return match ? validDate(+match[3], months.indexOf(match[1].slice(0, 3).toLowerCase()) + 1, +match[2]) : '';
  }

  function localClock(raw) {
    const match = plain(raw).match(/(?:^|[ T,])(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?(?:\s*$|Z|[+-]\d{2}:?\d{2}|\.\d+)/i);
    if (!match) return '';
    let hour = +match[1];
    if (+match[2] > 59 || +(match[3] || 0) > 59 || hour > 23) return '';
    if (match[4]) {
      if (hour < 1 || hour > 12) return '';
      hour = hour % 12 + (match[4].toUpperCase() === 'PM' ? 12 : 0);
    }
    return pad(hour) + ':' + match[2] + ':' + (match[3] || '00');
  }

  function numeric(input) {
    const token = plain(input).match(/^[+-]?(?:\d[\d.,\s]*|\.\d+)/)?.[0]?.trim().replace(/\s/g, '');
    if (!token) return undefined;
    const normalized = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(token) ? token.replace(/,/g, '') : token.replace(',', '.');
    const value = Number(normalized);
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  }

  function elapsedMinutes(value) {
    const raw = plain(value);
    if (!raw) return undefined;
    const clock = raw.match(/^(?:(\d+):)?(\d+):(\d{2}(?:[.,]\d+)?)$/);
    if (clock) {
      const seconds = Number(clock[3].replace(',', '.'));
      if (seconds >= 60 || (clock[1] && +clock[2] >= 60)) return undefined;
      return +(clock[1] || 0) * 60 + +clock[2] + seconds / 60;
    }
    const units = raw.match(/^(?:(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?\s*)?(?:(\d+(?:\.\d+)?)\s*m(?:in(?:ute)?s?)?\s*)?(?:(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?\s*)?$/i);
    if (units) return +(units[1] || 0) * 60 + +(units[2] || 0) + +(units[3] || 0) / 60;
    return /^\d+(?:[.,]\d+)?$/.test(raw) ? Number(raw.replace(',', '.')) : undefined;
  }

  function sportKey(value) {
    const sport = slug(value);
    if (/motorcycl|motorbik/.test(sport)) return sport;
    if (/bike|biking|bicycl|cycling|cyclocross|bmx|mtb|velodrome/.test(sport) ||
        /^(?:indoor|outdoor|virtual|road|gravel|mountain)?ride$/.test(sport)) return 'cycling';
    if (/running|run$/.test(sport)) return 'running';
    if (/walking|walk$/.test(sport)) return 'walking';
    if (/swim/.test(sport)) return 'swimming';
    return sport || 'other';
  }

  function csvRows(text) {
    let source = String(text).replace(/^\uFEFF/, '').trim();
    const excel = source.match(/^sep=(.)\r?\n/i);
    if (excel) source = source.slice(excel[0].length);
    const header = source.split(/\r?\n/).find(line => /[,;\t]/.test(line)) || '';
    const separator = excel?.[1] || [',', ';', '\t'].sort((a, b) => header.split(b).length - header.split(a).length)[0];
    const rows = [];
    let row = [], cell = '', quoted = false;
    for (let i = 0; i < source.length; i++) {
      const char = source[i];
      if (char === '"') {
        if (quoted && source[i + 1] === '"') { cell += '"'; i++; }
        else quoted = !quoted;
      } else if (!quoted && char === separator) {
        row.push(cell.trim());
        cell = '';
      } else if (!quoted && (char === '\r' || char === '\n')) {
        row.push(cell.trim());
        if (row.some(Boolean)) rows.push(row);
        row = [];
        cell = '';
        if (char === '\r' && source[i + 1] === '\n') i++;
      } else cell += char;
    }
    if (quoted) throw new Error('A quoted CSV field is missing its closing quote.');
    row.push(cell.trim());
    if (row.some(Boolean)) rows.push(row);
    return rows;
  }

  const columns = {
    date: /^(?:date|localdate|startdate(?:local)?|startlocal|starttime|calendardate|weightdate)$/,
    moving: /^movingtime$/,
    time: /^time$/, sport: /^(?:activitytype|sport|type)$/, id: /^(?:activityid|garminid|id)$/,
    title: /^(?:activityname|activitytitle|name|title)$/,
    minutes: /^(?:minutes|durationminutes|durationmin)$/, duration: /^(?:duration|totaltime)$/, elapsed: /^elapsedtime$/,
    km: /^(?:km|distance|distancekm|distancemi|distancemiles?|distancekilometers?)$/,
    kcal: /^(?:kcal|calories|calorieskcal|activitycalories)$/,
    activeKcal: /^(?:activityactivecalories|activecalories|activekcal)(?:kcal)?$/,
    avgPower: /^(?:(?:avg|average)power(?:w|watts)?)$/, np: /^(?:np|npw|normalizedpower.*)$/,
    tss: /^(?:tss|trainingstressscore.*)$/,
    weight: /^(?:weight(?:kg|kilograms?|lb|lbs|pounds?)?|bodyweight(?:kg|lbs?)?)$/,
    rhr: /^(?:restinghr(?:bpm)?|restingheartrate(?:bpm)?|rhr)$/,
    hrv: /^(?:hrv(?:ms|lastnight)?|overnighthrv(?:ms)?|lastnightavg)$/,
    sleep: /^(?:sleepminutes|sleepmin|sleephours|sleepduration(?:minutes|hours)?|sleeptime)$/,
  };

  function metadata(headers) {
    const keys = headers.map(slug);
    return Object.fromEntries(Object.entries(columns).map(([name, pattern]) => [name, keys.findIndex(key => pattern.test(key))]));
  }

  function addNumber(record, field, value, multiplier = 1, allowZero = false) {
    const number = numeric(value);
    if (number !== undefined && (allowZero || number > 0)) record[field] = round(number * multiplier);
  }

  function activityId(activity, occurrence) {
    // A wall clock can occur twice on the same date when daylight saving ends.
    const identity = [activity.date, activity.startTime || activity.startLocal || '', sportKey(activity.sport), activity.title, activity.minutes];
    return 'file:' + identity.map(value => encodeURIComponent(String(value))).join(':') + ':' + occurrence;
  }

  function readCsv(text, options, output) {
    const rows = csvRows(text);
    const index = rows.findIndex(row => row.length > 1 && (metadata(row).date >= 0 || metadata(row).time >= 0));
    if (index < 0) throw new Error('Missing CSV header. Include a Date column or the Garmin Weight export header.');
    const headers = rows[index], col = metadata(headers);
    const health = [col.weight, col.rhr, col.hrv, col.sleep].some(position => position >= 0);
    const ride = [col.minutes,col.duration,col.elapsed,col.moving].some(i=>i>=0) || (col.sport >= 0 && col.time >= 0);
    if (!ride && !health) throw new Error('This CSV has no recognized activity duration or wellness fields.');
    let groupedDate = '', skipped = 0;
    const counts = new Map();
    for (const row of rows.slice(index + 1)) {
      const field = name => row[col[name]];
      // Garmin's Weight export prints a date heading followed by one or more time-of-day rows.
      if (col.date < 0 && health && !plain(field('weight')) && !plain(field('rhr')) && !plain(field('hrv')) && !plain(field('sleep'))) {
        groupedDate = calendarDate(field('time'));
        if (!groupedDate) skipped++;
        continue;
      }
      const date = col.date < 0 ? groupedDate : calendarDate(field('date'));
      if (!date) { skipped++; continue; }
      let accepted = false;
      if (ride) {
        // In a Garmin activities file, Time is the activity duration, Moving/Elapsed Time are alternate metrics.
        const minutes = elapsedMinutes(field('minutes') || (col.sport >= 0 && field('time')) ||
          field('duration') || field('elapsed') || field('moving'));
        if (minutes > 0 && Number.isFinite(round(minutes))) {
          const title = plain(field('title') || field('sport') || 'Imported activity');
          const activity = { date, title, minutes: round(minutes), sport: sportKey(field('sport')), source: 'CSV' };
          const movingMinutes = elapsedMinutes(field('moving'));
          if (movingMinutes >= 0 && movingMinutes <= minutes) activity.movingMinutes = round(movingMinutes);
          if (activity.sport === 'cycling' && field('sport')) activity.activityType = plain(field('sport'));
          const clock = localClock(field('date'));
          if (clock) activity.startLocal = date + 'T' + clock;
          const instant=absoluteTime(field('date'));
          if (Number.isFinite(instant)) activity.startTime=new Date(instant).toISOString();
          const distance = plain(field('km'));
          const declaredUnit = /km|kilometer|mi(?:les?)?/i.exec(headers[col.km] || '')?.[0];
          const unit = /(?:^|[^a-z])(km|kilometers?|mi|miles?)\b/i.exec(distance)?.[1] || declaredUnit || options.distanceUnit;
          addNumber(activity, 'km', distance, /^mi/i.test(unit) ? 1.609344 : 1, true);
          if (activity.sport === 'cycling') {
            const peaks = {};
            headers.forEach((header,i) => {
              const key = slug(header);
              const sec = Number(/^maxavgpower(\d+)$/.exec(key)?.[1]) ||
                (/^max(?:imum)?20min(?:ute)?avgpower(?:w)?$/.test(key) ? 1200 : 0);
              if (powerDurations.includes(sec) && sec <= minutes*60+1) addNumber(peaks,sec,row[i]);
            });
            if (Object.keys(peaks).length) activity.powerPeaks = peaks;
          }
          addNumber(activity, 'np', field('np'));
          addNumber(activity, 'avgPower', field('avgPower'), 1, true);
          addNumber(activity, 'tss', field('tss')); // Missing power-based scores sometimes export as zero.
          if (activity.tss !== undefined) activity.tssSource = 'Recorded in CSV';
          addNumber(activity, 'kcal', field('kcal'));
          addNumber(activity, 'activeKcal', field('activeKcal'), 1, true);
          const foreignId = plain(field('id'));
          const baseId = activityId(activity, 0);
          const occurrence = counts.get(baseId) || 0;
          counts.set(baseId, occurrence + 1);
          activity.id = foreignId ? (/^\d+$/.test(foreignId) ? 'garmin-' + foreignId : foreignId) : activityId(activity, occurrence);
          output.activities.push(activity);
          accepted = true;
        }
      }
      if (health) {
        const day = { date };
        const weight = plain(field('weight'));
        const unit = /(?:^|[^a-z])(kg|kilograms?|lbs?|pounds?)\b/i.exec(weight)?.[1] || /(kg|kilograms?|lbs?|pounds?)/i.exec(headers[col.weight])?.[1] || options.weightUnit;
        addNumber(day, 'weightKg', weight, /lb|pound/i.test(unit) ? lbToKg : 1);
        addNumber(day, 'restingHR', field('rhr'));
        addNumber(day, 'hrv', field('hrv'));
        if (col.sleep >= 0) {
          const rawSleep = plain(field('sleep'));
          const isClock = /^(\d{1,2}):(\d{2})$/.exec(rawSleep);
          const minutes = isClock ? +isClock[1] * 60 + +isClock[2] : elapsedMinutes(rawSleep);
          const isHours = /^\d+([.,]\d+)?$/.test(rawSleep) && /hour/i.test(headers[col.sleep]);
          if (minutes > 0 && (!isClock || +isClock[2] < 60)) day.sleepMinutes = round(minutes * (isHours ? 60 : 1));
        }
        if (Object.keys(day).length > 1) {
          const clock = localClock(field('date')) || localClock(field('time'));
          if (clock && day.weightKg) day.weightTime = date + 'T' + clock;
          output.wellness.push(day);
          accepted = true;
        }
      }
      if (!accepted) skipped++;
    }
    if (skipped) output.warnings.push('Skipped ' + skipped + ' row' + (skipped === 1 ? '' : 's') + ' with missing or invalid dates, duration, or measurements.');
  }

  const children = (element, name) => Array.from(element?.children || []).filter(child => child.localName === name);
  const childText = (element, name) => plain(children(element, name)[0]?.textContent);

  function readTcx(filename, text, output, zone) {
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('TCX files with custom XML definitions are unsupported.');
    if (typeof DOMParser === 'undefined') throw new Error('Open the dashboard in a web browser to import TCX files.');
    const document = new DOMParser().parseFromString(text, 'application/xml');
    if (document.documentElement.localName !== 'TrainingCenterDatabase' || document.getElementsByTagNameNS('*', 'parsererror').length) {
      throw new Error('This file is not a valid Garmin Training Center XML document.');
    }
    const entries = children(children(document.documentElement, 'Activities')[0], 'Activity');
    for (const entry of entries) {
      const laps = children(entry, 'Lap');
      const stamp = childText(entry, 'Id') || laps[0]?.getAttribute('StartTime');
      const absolute = /(?:Z|[+-]\d\d:?\d\d)$/i.test(stamp || "");
      const instant = absolute ? Date.parse(stamp) : NaN;
      const local = /^(\d{4})-(\d\d)-(\d\d)[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?$/.exec(stamp || "");
      const date = Number.isFinite(instant) ? clock.day(instant,zone) : local && validDate(+local[1],+local[2],+local[3]);
      const sum = tag => {
        const values = laps.map(lap => numeric(childText(lap, tag)));
        return values.length && values.every(v => v !== undefined) ? values.reduce((a, b) => a + b, 0) : undefined;
      };
      const seconds = sum('TotalTimeSeconds');
      if (!date || !(seconds > 0)) {
        output.warnings.push('Skipped a TCX activity without a valid start time or complete lap durations.');
        continue;
      }
      const sport = sportKey(entry.getAttribute('Sport'));
      const basename = filename.replace(/^.*[/\\]/, '').replace(/\.tcx$/i, '');
      const title = childText(entry, 'Name') || (entries.length === 1 && !/^(?:activity[_-]?)?\d+$/i.test(basename) ? basename : 'Garmin ' + sport);
      const timestamp = absolute ? new Date(instant).toISOString() : stamp;
      const activity = { id: 'tcx:' + sport + ':' + timestamp, date, [absolute ? 'startTime' : 'startLocal']:timestamp, title, sport, minutes: round(seconds / 60), source: 'TCX' };
      if (sport === 'cycling') {
        const peaks = trackPeaks(laps.flatMap(lap => children(lap,'Track')));
        if (Object.keys(peaks).length) activity.powerPeaks = peaks;
      }
      const meters = sum('DistanceMeters'), calories = sum('Calories');
      if (meters !== undefined) activity.km = round(meters / 1000);
      if (calories > 0) activity.kcal = calories;
      output.activities.push(activity);
    }
    if (!entries.length) throw new Error('This TCX contains no recorded activities. Export a completed activity from Garmin Connect.');
  }

  function parseFile(filename, text, options = {}) {
    const output = result();
    try {
      if (!plain(text)) throw new Error('The file is empty.');
      if (/\.tcx$/i.test(filename)) readTcx(filename, text, output, options.timeZone);
      else if (/\.csv$/i.test(filename)) readCsv(text, options, output);
      else throw new Error('Choose a Garmin activities CSV, weight or wellness CSV, or activity TCX.');
      if (!output.activities.length && !output.wellness.length) throw new Error('No usable records found in this file.');
      output.wellness = merge({}, { wellness: output.wellness }).wellness;
    } catch (error) {
      output.errors.push(error.message);
    }
    return output;
  }

  // Compare unqualified recorder times as wall clocks, independent of the host's zone.
  const absoluteTime = stamp => typeof stamp === 'string' && /(?:Z|[+-]\d\d:?\d\d)$/i.test(stamp) ? Date.parse(stamp) : NaN;
  function wallMillis(stamp, zone) {
    if (!stamp) return NaN;
    const instant = absoluteTime(stamp);
    if (!Number.isFinite(instant)) return Date.parse(stamp+'Z');
    const local = clock.wall(instant,zone);
    return Date.parse(local.date+'T'+local.time+':00Z') + instant % 60000;
  }
  function startMillis(activity, zone) {
    return wallMillis(activity.startTime || activity.startLocal,zone);
  }

  function sameSession(previous, incoming, zone) {
    if (sportKey(previous.sport) !== sportKey(incoming.sport)) return false;
    // Distinct Garmin IDs denote distinct activities even when the user did them back-to-back.
    if ([previous.id, incoming.id].every(id => /^garmin-\d+$/.test(id))) return false;
    const delta = absoluteTime(previous.startTime) - absoluteTime(incoming.startTime);
    if (Number.isFinite(delta)) return Math.abs(delta) < 2000;
    const a = startMillis(previous,zone), b = startMillis(incoming,zone);
    if (Number.isFinite(a) && Number.isFinite(b)) return Math.abs(a - b) < 2000;
    if (previous.date!==incoming.date || (previous.source === 'CSV' && incoming.source === 'CSV')) return false;
    const durationDelta = Math.abs(previous.minutes - incoming.minutes);
    if (durationDelta > 0.51) return false;
    const agrees = (field, tolerance) => Number.isFinite(previous[field]) && Number.isFinite(incoming[field]) && Math.abs(previous[field] - incoming[field]) <= tolerance;
    return slug(previous.title) === slug(incoming.title) || agrees('km', 0.075) || agrees('np', 1.5) || agrees('kcal', 3);
  }

  const definedFields = object => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== null && value !== ''));

  function merge(existing = {}, incoming = {}, zone = clock.zone()) {
    const activities = (existing.activities || []).map(activity => ({ ...activity }));
    const byId = new Map(), byDate = new Map();
    const datesOf = activity => {
      const instant=absoluteTime(activity.startTime);
      return Number.isFinite(instant) ? new Set([activity.date,clock.day(instant,zone)]) : [activity.date];
    };
    const indexRecord = (activity, index) => {
      for (const id of [activity.id, ...(activity.aliases || [])]) if (id) byId.set(String(id), index);
      for (const date of datesOf(activity)) {
        const bucket = byDate.get(date) || new Set();
        bucket.add(index);
        byDate.set(date, bucket);
      }
    };
    activities.forEach(indexRecord);
    for (const incomingActivity of incoming.activities || []) {
      if (!calendarDate(incomingActivity.date) || !Number.isFinite(incomingActivity.minutes) || incomingActivity.minutes <= 0 || !incomingActivity.id) continue;
      const activity = definedFields(incomingActivity);
      // Garmin summaries use zero as a placeholder for missing scores. Preserve
      // explicitly sourced scores and measured zero watts in other imports.
      const garmin = activity.source === 'Garmin Connect' || (!activity.source && /^garmin-\d+$/.test(activity.id));
      if (activity.tss === 0 && (activity.tssSource ? activity.tssSource === 'Garmin Connect' : garmin)) delete activity.tss;
      if (garmin && activity.avgPower === 0) delete activity.avgPower;
      if (activity.np === 0) delete activity.np;
      let index = byId.get(String(activity.id));
      if (index === undefined) {
        const bucket = new Set();
        for (const date of datesOf(activity)) for (const i of byDate.get(date) || []) bucket.add(i);
        const candidates = [...bucket].filter(i => sameSession(activities[i], activity, zone));
        if (candidates.length === 1) index = candidates[0];
      }
      if (index === undefined) {
        indexRecord(activity, activities.length);
        activities.push(activity);
      } else {
        const prior = activities[index];
        const aliases = [...new Set([prior.id, ...(prior.aliases || []), activity.id, ...(activity.aliases || [])])];
        // Prefer the connected Garmin fields to duplicate manual exports, retaining additional import metrics.
        const isGarmin = record => /^garmin-\d+$/.test(record.id);
        const keepPrior = (isGarmin(prior) && !isGarmin(activity)) || (activity.source === 'TCX' && prior.source && prior.source !== 'TCX');
        const primary = keepPrior ? prior : activity;
        const secondary = keepPrior ? activity : prior;
        const combined = { ...secondary, ...primary };
        if (primary.powerPeaks || secondary.powerPeaks) combined.powerPeaks = {...secondary.powerPeaks,...primary.powerPeaks};
        // A new score can replace an earlier reconstruction. Keep the provenance of the chosen value.
        const scored = primary.tss != null ? primary : secondary;
        if (scored.tss != null) combined.tssSource = scored.tssSource || (isGarmin(scored) ? 'Garmin Connect' : scored.source || 'Recorded');
        combined.id = isGarmin(activity) ? activity.id : prior.id;
        const secondaryIds = aliases.filter(id => id !== combined.id);
        if (secondaryIds.length) combined.aliases = secondaryIds;
        activities[index] = combined;
        indexRecord(combined, index);
      }
    }
    const days = new Map();
    for (const row of [...(existing.wellness || []), ...(incoming.wellness || [])]) {
      if (!calendarDate(row.date)) continue;
      const prior = days.get(row.date) || {};
      const merged = { ...prior, ...definedFields(row) };
      const earlier = prior.weightTime && (!row.weightTime || wallMillis(row.weightTime,zone) < wallMillis(prior.weightTime,zone));
      if (prior.weightKg != null && row.weightKg != null && earlier) {
        merged.weightTime = prior.weightTime;
        merged.weightKg = prior.weightKg;
      }
      days.set(row.date, merged);
    }
    activities.sort((a, b) => a.date.localeCompare(b.date) || ((startMillis(a,zone) || 0) - (startMillis(b,zone) || 0)) || String(a.id).localeCompare(String(b.id)));
    return { activities, wellness: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)) };
  }

  const initial = seed => merge({}, seed);
  return { initial, parseFile, merge };
});
