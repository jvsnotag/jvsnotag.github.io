/* Public Watopia schedule only. No rider or location data leaves the browser. */
(function(root,factory) {
  if (typeof module==="object" && module.exports) module.exports=factory(require("./planner.js"));
  else root.RidePacerRotation=factory(root.RidePlanner);
})(typeof window==="undefined"?undefined:window,function(P) {
  "use strict";
  const hour=3600000, day=24*hour;
  // https://forums.zwift.com/t/robopacer-update-sep-21-2026/671170/212
  // https://zwiftinsider.com/robopacer-schedule/
  // Each row lists explicit route indices in roster order, effective until
  // the next change. Never infer future assignments or mix in guest worlds.
  const roster=["Sofia","Taylor","Cruz","Mochi","Bernie","Miguel","Dani","Maria",
    "Betty","Coco","Yumi","Jacques","Genie","Constance"];
  const routes=["Flat Route","Sugar Cookie","Volcano Circuit","The Big Ring",
    "Two Bridges Loop","Sand and Sequoias","Watopia’s Waistband","Big Flat 8",
    "Tick Tock","Triple Flat Loops","Beach Island Loop","Watts of the Wild",
    "Tempus Fugit","Waisted 8","Ocean Lava Cliffside Loop","Volcano Flat"];
  const december=d=>Date.UTC(2026,11,d);
  const schedule=new Map([
    [december(17),        [ 0, 1, 2, 3, 4, 5, 6, 7, 8, 9,10,11,12,13]],
    [december(19),        [ 1, 2, 3, 4, 5, 6, 7, 8, 9,10,11,12,13,14]],
    [december(21),        [ 2, 3, 4, 5, 6, 7, 8, 9,10,11,12,13,14,15]],
    [december(24),        [ 3, 4, 5, 6, 7, 8, 9,10,11,12,13,14,15, 0]],
    [december(25),        [ 4, 5, 6, 7, 8, 9,10,11,12,13,14,15, 0, 1]],
    [december(26),        [ 5, 6, 7, 8, 9,10,11,12,13,14,15, 0, 1, 2]],
    [december(27),        [ 6, 7, 8, 9,10,11, 2,13,14,15, 0, 1,12, 3]],
    [december(28),        [ 7, 8, 9,10,11,12,13,14,15, 0, 1, 2, 3, 4]],
    [december(29),        [ 8, 9,10,11,12,13,14,15, 0, 1, 2, 3, 4, 5]],
    [december(30),        [ 9,10,11,12,13,14,15, 0, 1, 2, 3, 4, 5, 6]],
    [december(31),        [10,11,12,13,14,15, 0, 1, 2, 3, 4, 5, 6, 7]],
    [Date.UTC(2027,0,1),  [11,12,13,14,15, 0, 1, 2, 3, 4, 5, 6, 7, 8]]
  ]);
  const first=december(17), expires=Date.UTC(2027,0,4);

  // Resolve the rider's local date and time independently of the browser zone.
  // Round-trip the offsets on both sides of a clock change. No match is a
  // skipped time and two matches mean a repeated hour with no unique start.
  function instants(date,time,zone) {
    const wall=Date.parse(date+"T"+time+":00Z");
    if (!Number.isFinite(wall)) return [];
    const candidates=new Set();
    for (const probe of [wall-day,wall,wall+day]) {
      const local=P.clock.wall(probe,zone);
      const offset=Date.parse(local.date+"T"+local.time+":00Z")-probe;
      const instant=wall-offset;
      if (!Number.isFinite(instant)) continue;
      const match=P.clock.wall(instant,zone);
      if (match.date===date && match.time===time) candidates.add(instant);
    }
    return [...candidates];
  }

  const unavailable=(status,reason)=>({status,routes:{},reason});
  function lookup(date,startTime,zone,minutes,names) {
    if (typeof date!=="string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        typeof startTime!=="string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime) ||
        !P.clock.validZone(zone) || !Number.isFinite(minutes) || minutes<=0 || minutes>360 ||
        !Array.isArray(names) || !names.length || names.some(n=>typeof n!=="string" || !n))
      return unavailable("invalid","Check the ride date, local start time, time zone, duration and pacers.");
    const matches=instants(date,startTime,zone);
    if (!matches.length) return unavailable("invalid","This local date or time does not exist. Choose another start.");
    if (matches.length>1) return unavailable("invalid","This local time occurs twice. Choose a start outside the clock change.");
    const start=matches[0], end=start+minutes*60000;
    // The schedule cites both 07:00 UTC and midnight Pacific (08:00 UTC in
    // winter). Protect the full uncertain window, including mid-ride switches.
    // https://indoorwatts.com/robopacer-schedule/
    for (let d=Math.floor(start/day)*day;d<end;d+=day) {
      const change=d>=first && d<expires ? schedule.has(d) : d===expires || [1,4,6].includes(new Date(d).getUTCDay());
      if (change && start<d+8*hour && end>d+7*hour)
        return unavailable("boundary","This ride overlaps a possible route change. Keep the structured workout or choose another time.");
    }
    let row;
    for (const [d,ids] of schedule) if (d+8*hour<=start) row=ids;
    if (!row || end>expires+7*hour || names.some(n=>!routes[row[roster.indexOf(n)]]))
      return unavailable("unlisted","No confirmed route list for this ride. Check that every pacer is in the same world in Zwift.");
    return {status:"scheduled",world:"Watopia",routes:Object.fromEntries(names.map(n=>[n,routes[row[roster.indexOf(n)]]])),
      reason:"Scheduled in Watopia. Check the groups in Zwift before starting."};
  }
  return {lookup};
});
