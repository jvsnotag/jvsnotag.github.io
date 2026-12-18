/* Join private provider summaries to the rider's existing activity identifiers. */
(function(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.RideTelemetry = api;
})(globalThis, function() {
  "use strict";
  const comparable = value => String(value || "").trim().toLowerCase();
  function family(row) {
    const type = comparable(row.sport || row.activityType);
    if (/cycl|bik|ride|bmx|mtb/.test(type)) return "ride";
    if (/run/.test(type)) return "run";
    if (/walk|hik/.test(type)) return "walk";
    return type;
  }
  function localMillis(value) {
    return typeof value === "string" && value.length >= 16 ? Date.parse(value.slice(0,19)+"Z") : NaN;
  }
  function instant(row) {
    for (const value of [row.startTime,row.startLocal]) {
      if (typeof value!=="string" || !/(?:Z|[+-]\d\d:?\d\d)$/i.test(value)) continue;
      const ms=Date.parse(value);
      if (Number.isFinite(ms)) return ms;
    }
    return NaN;
  }
  function matchScore(row, other) {
    const ids = [row.id,...(row.aliases || [])].filter(Boolean);
    if (ids.includes(other.id) || ids.includes(other.garminId) ||
        row.providerId && row.providerId === other.providerId) return 3;
    if (row.providerId && other.providerId) return 0;
    if (other.garminId && ids.some(id=>/^garmin-\d+$/.test(id))) return 0;
    if (!row.date || row.date !== other.date || family(row) && family(other) && family(row) !== family(other)) return 0;
    // During a fall-back transition the same local time can occur twice.
    // Absolute clocks, when both exist, resolve the ambiguity.
    const utcDelta = instant(row) - instant(other);
    if (Number.isFinite(utcDelta)) return Math.abs(utcDelta)<2000 ? 2 : 0;
    for (const field of ["startLocal","startTime"]) {
      const localDelta = localMillis(row[field]) - localMillis(other[field]);
      if (Number.isFinite(localDelta)) return Math.abs(localDelta)<2000 ? 2 : 0;
    }
    const closeDuration = Number.isFinite(row.minutes) && Number.isFinite(other.minutes) && Math.abs(row.minutes - other.minutes) <= 1;
    const sameName = comparable(row.title) && comparable(row.title) === comparable(other.title);
    // A day or distance alone cannot distinguish two separate rides.
    return closeDuration && sameName ? 1 : 0;
  }
  // Keep the zone durations and thresholds from one recording together.
  // The same workout can have five Garmin HR zones and seven Intervals.icu zones.
  function mergeZones(row,original,other,preferPowerZones=false) {
    for (const prefix of ["hr","power"]) {
      const totals=prefix+"ZoneSeconds", limits=prefix+"ZoneLimits";
      const hasTimes=source=>Object.entries(source[totals] || {}).some(([k,v])=>/^[1-9]$/.test(k) && Number.isFinite(v) && v>0);
      const primary=hasTimes(original), secondary=hasTimes(other);
      if (!primary && !secondary) continue;
      const useProvider=secondary && (!primary || (prefix==="power" && preferPowerZones) ||
        (!original[limits]?.length && other[limits]?.length));
      const source=useProvider?other:original;
      row[totals]=source[totals];
      if (source[limits]?.length) row[limits]=source[limits];
      else delete row[limits];
    }
  }
  function mergeActivities(rows = [], supplements = [], {matchedOnly=false,preferPowerZones=false} = {}) {
    if (!supplements.length) return rows.slice();
    const result = rows.map(row => ({...row})), used = new Set(), matched = new Set();
    const byDate = new Map(), byId = new Map(), byProvider = new Map();
    rows.forEach((row, i) => {
      if (!byDate.has(row.date)) byDate.set(row.date, []);
      byDate.get(row.date).push(i);
      for (const id of [row.id,...(row.aliases || [])]) if (id) byId.set(id,i);
      if (row.providerId) byProvider.set(row.providerId,i);
    });
    for (const score of [3,2,1]) {
      const candidates = new Map();
      for (const other of supplements) {
        if (matched.has(other)) continue;
        const indices = new Set(byDate.get(other.date) || []);
        for (const key of [other.garminId, other.id]) if (byId.has(key)) indices.add(byId.get(key));
        if (byProvider.has(other.providerId)) indices.add(byProvider.get(other.providerId));
        const possible = [...indices].filter(i => !used.has(i) && matchScore(rows[i],other) === score);
        if (possible.length !== 1) continue;
        const i = possible[0];
        if (!candidates.has(i)) candidates.set(i,[]);
        candidates.get(i).push(other);
      }
      for (const [i, options] of candidates) {
        if (options.length !== 1) continue;
        const other = options[0], original = rows[i];
        const row = {...other,...original,providerId:other.providerId,providerDate:other.providerDate || other.date};
        row.aliases = [...new Set([...(original.aliases || []),other.id,other.garminId].filter(id=>id && id!==row.id))];
        for (const key of ["powerPeaks","hrPeaks","paceBestTimes"]) {
          if (original[key] || other[key]) row[key] = {...other[key],...original[key]};
        }
        mergeZones(row,original,other,preferPowerZones);
        result[i] = row;
        used.add(i); matched.add(other);
      }
    }
    if (!matchedOnly) for (const other of supplements) if (!matched.has(other)) result.push(other);
    return result;
  }
  return {mergeActivities,mergeZones};
});
