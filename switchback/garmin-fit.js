/* FIT Workout files for cycling head units. All encoding happens on the rider's device. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./zwift.js"));
  else root.RideGarminFit = factory(root.RideZwift);
})(typeof globalThis === "undefined" ? this : globalThis, function (cycling) {
  "use strict";

  const invalid = 0xffffffff;
  const intensities = {steady:0, warmup:2, cooldown:3, recovery:4, interval:5, ramp:0};
  const names = {steady:"Ride", warmup:"Warm up", cooldown:"Cool down", recovery:"Recover", interval:"Work", ramp:"Ramp"};

  function prescription(row) {
    if (row.rideMode && !["outdoor","indoor"].includes(row.rideMode)) throw Error("Choose an indoor or outdoor workout.");
    const {blocks} = cycling.exportPrescription(row);
    // Keep repeat groups from the original recipe. Older plans have only notes.
    if (row.structure) return row.structure.steps;
    return blocks.map(({tag,seconds,attrs,cue}) => ({
      kind:({Warmup:"warmup",Cooldown:"cooldown",Ramp:"ramp"})[tag] || "steady",
      label:cue, seconds, cadence:attrs.Cadence,
      from:100*(attrs.PowerLow ?? attrs.Power), to:100*(attrs.PowerHigh ?? attrs.Power)
    }));
  }

  function workoutSteps(row) {
    const recipe = prescription(row);
    // Use the conservative 50-step device limit. Split ramps into about one
    // minute stages, sharing any spare slots between the longest stages first.
    const parts = recipe.map(s => s.kind === "repeat" ? (s.count > 1 ? 3 : 2) : 1);
    let remaining = 50 - parts.reduce((a,b) => a+b,0);
    if (remaining < 0) throw Error("This Garmin workout exceeds 50 steps. Simplify it or split it into two workouts.");
    while (remaining-- > 0) {
      let longest = 60, index = -1;
      recipe.forEach((s,i) => {
        const span = s.seconds/parts[i];
        if (Number.isFinite(s.from) && s.from !== s.to && span > longest) {longest=span;index=i;}
      });
      if (index < 0) break;
      parts[index]++;
    }
    const steps = [];
    function timed(kind,seconds,power,label,cadence) {
      const target = Math.round(power);
      const powered = Number.isFinite(target);
      const hint = [powered ? target+"% FTP" : "", cadence ? cadence+" rpm" : ""].filter(Boolean).join(" · ");
      // Custom power in FIT is integer % FTP. A narrow range gives outdoor
      // riders room to hold the target without a constant stream of alerts.
      steps.push([steps.length,label || names[kind],0,seconds*1000,powered ? 4 : 2,0,
        powered ? Math.max(1,target-3) : invalid,powered ? target+3 : invalid,
        intensities[kind], [hint,label].filter(Boolean).join(" · "),
        cadence ? 3 : 255,cadence ? 0 : invalid,cadence ? cadence-3 : invalid,cadence ? cadence+3 : invalid]);
    }
    recipe.forEach((s,i) => {
      if (s.kind === "repeat") {
        const start = steps.length;
        timed("interval",s.onSeconds,s.onPower,s.label,s.onCadence);
        timed("recovery",s.offSeconds,s.offPower,"",s.offCadence);
        // Repeat from the first step index for count total executions.
        if (s.count > 1) steps.push([steps.length,"Repeat",6,start,2,s.count,invalid,invalid,255,"",255,invalid,invalid,invalid]);
        return;
      }
      const n = parts[i], low = s.power ?? s.from, high = s.power ?? s.to;
      for (let j=0; j<n; j++) {
        const start = Math.round(j*s.seconds/n), end = Math.round((j+1)*s.seconds/n);
        timed(s.kind,end-start,low+(high-low)*(start+end)/(2*s.seconds),s.label,s.cadence);
      }
    });
    return steps;
  }

  // Little-endian FIT definitions. Each triple is field number, byte size,
  // and FIT base type. Strings reserve their final byte for the NUL terminator.
  const fileId = [[0,1,0],[1,2,0x84],[2,2,0x84],[3,4,0x8c],[4,4,0x86]];
  const workout = [[4,1,0],[6,2,0x84],[8,48,7]];
  const step = [[254,2,0x84],[0,32,7],[1,1,0],[2,4,0x86],[3,1,0],[4,4,0x86],
    [5,4,0x86],[6,4,0x86],[7,1,0],[8,96,7],[19,1,0],[20,4,0x86],[21,4,0x86],[22,4,0x86]];

  function crc(bytes) {
    let value = 0;
    for (const b of bytes) {
      value ^= b;
      for (let i=0;i<8;i++) value = (value >>> 1) ^ (value & 1 ? 0xa001 : 0);
    }
    return value;
  }

  function buildWorkout(row,now = Date.now()) {
    const steps = workoutSteps(row);
    const title = cycling.cleanTitle(row.title);
    const encoder = new TextEncoder();
    const data = [];
    function append(bytes,value,size) {
      for (let i=0;i<size;i++) bytes.push((value >>> (8*i)) & 255);
    }
    function write(local,global,fields,records) {
      data.push(0x40 | local,0,0,global,0,fields.length,...fields.flat());
      for (const values of records) {
        data.push(local);
        fields.forEach(([,size,type],i) => {
          if (type !== 7) return append(data,values[i],size);
          const field = new Uint8Array(size);
          encoder.encodeInto(values[i].replace(/\0/g,""),field.subarray(0,size-1));
          data.push(...field);
        });
      }
    }
    let serial = 2166136261;
    for (const byte of encoder.encode([row.id,row.date,title].join("/"))) serial = Math.imul(serial ^ byte,16777619);
    // File type workout (5), development manufacturer, FIT epoch in seconds.
    write(0,0,fileId,[[5,255,1,serial || 1,Math.floor(now/1000)-631065600]]);
    write(1,26,workout,[[2,steps.length,row.date.slice(5)+" "+title]]);
    write(2,27,step,steps);
    const bytes = [14,0x20];
    append(bytes,21223,2);
    append(bytes,data.length,4);
    bytes.push(46,70,73,84);
    append(bytes,crc(bytes),2);
    bytes.push(...data);
    append(bytes,crc(bytes),2);
    // Bound UTF-8 filename length for removable storage.
    const slug = Array.from(title.toLowerCase()).slice(0,48).join("").replace(/ /g,"-");
    return {filename:"Switchback-"+row.date+"-"+slug+".fit",bytes:Uint8Array.from(bytes)};
  }

  function canDownload(row) {
    try { prescription(row); return true; } catch { return false; }
  }
  function download(row) {
    const file = buildWorkout(row);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([file.bytes],{type:"application/octet-stream"}));
    link.download = file.filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href),30000);
  }
  return {canDownload,buildWorkout,download};
});
