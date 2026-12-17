/* Convert scheduled Switchback cycling prescriptions to Zwift workout files. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./workout-library.js"));
  else root.RideZwift = factory(root.RideWorkoutLibrary);
})(typeof globalThis === "undefined" ? this : globalThis, function (library) {
  "use strict";

  const steadyNotes = new Map([
    ["Keep the pedals turning easily and skip the surges. Full rest is an option.", "recovery"],
    ["Steady, conversational riding on a flat route or with an easy Zwift group.", "endurance"],
    ["Sustain conversational endurance on rolling terrain. Use the ride to practice your race fueling routine.", "endurance"],
    ["Ride steady endurance, keeping climbs controlled.", "endurance"]
  ]);
  const freeRideNotes = new Map([
    ["Join a Zwift race that fits the scheduled time. Allow time to warm up and cool down. Race effort and load are estimates.", "threshold"],
    ["Two short tempo efforts within a mostly easy ride.", "tempo"],
    ["Spin easily with three short, relaxed accelerations, allowing full recovery.", "endurance"]
  ]);
  const cyclingTypes = new Set(["endurance", "recovery", "tempo", "vo2", "threshold"]);
  const intervalTypes = new Set(["tempo", "vo2", "threshold"]);
  const intervalPattern = /^(?:Start with|Ride|After warming up, ride) (\d+) [x×] (\d+) min (?:at|around) (?:(\d+)[-–](\d+)% FTP|(tempo|threshold)(?: on rolling terrain)?)(.*)$/;
  const gapPattern = /^,? with (\d+) min easy between efforts\.|^\. Pedal easily for (\d+) min between efforts\./;
  const remainingNotes = new Set(["", " Keep the warm-up and cool-down easy.", " Warm up and cool down gradually."]);

  function validDate(date) {
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    const value = new Date(date + "T00:00:00Z");
    return Number.isFinite(+value) && value.toISOString().slice(0, 10) === date;
  }

  function xmlText(value) {
    return String(value).replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "")
      .replace(/[&<>"']/g, char => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;"})[char]);
  }

  function intervalDetails(notes) {
    const match = intervalPattern.exec(notes);
    if (!match) return null;
    const [, count, minutes, low, high, zone, tail] = match;
    const gap = gapPattern.exec(tail);
    let gapMinutes;
    if (gap && remainingNotes.has(tail.slice(gap[0].length))) {
      gapMinutes = Number(gap[1] || gap[2]);
    } else if (tail !== ". Keep the remainder easy." && tail !== " with easy pedaling between efforts.") {
      return null;
    }
    if (+count < 1 || +count > 120 || +minutes < 1 || gapMinutes === 0 ||
        (low && (+low < 1 || +high < +low || +high > 250))) return null;
    return {count: +count, effort: +minutes * 60, recovery: (gapMinutes ?? 3) * 60,
      defaultGap: gapMinutes === undefined, power: low ? (+low + +high) / 200 : null, zone};
  }

  const steady = (seconds, power) => ({tag: "SteadyState", seconds, attrs: {Power: power}});
  const free = (seconds, cue) => ({tag: "FreeRide", seconds, attrs: {FlatRoad: 1}, cue});
  const ramp = (tag, seconds, low, high) => ({tag, seconds, attrs: {PowerLow: low, PowerHigh: high}});

  function intervals(details, total) {
    const {count, effort, recovery, power, zone} = details;
    const spare = total - count * effort - (count - 1) * recovery;
    if (spare < 0) throw new Error("The prescribed intervals and recoveries exceed the scheduled duration.");
    const before = Math.ceil(spare / 2), after = spare - before;
    const warm = Math.min(600, before), cool = Math.min(600, after);
    const blocks = [ramp("Warmup", warm, 0.45, 0.60), steady(before - warm, 0.60)];
    for (let rep = 0; rep < count; rep++) {
      if (rep) blocks.push(steady(recovery, 0.55));
      blocks.push(power === null ? free(effort, "Ride at " + zone + " by feel.") : steady(effort, power));
    }
    blocks.push(steady(after - cool, 0.60), ramp("Cooldown", cool, 0.60, 0.45));
    const target = power === null ? "Ride the " + zone + " efforts by feel." :
      "The ERG target is the middle of the prescribed FTP range.";
    const gap = details.defaultGap ? " The export allows 3 minutes easy between efforts." : "";
    return {blocks: blocks.filter(block => block.seconds > 0), detail: target + gap +
      " Easy riding fills the remaining time at 45 to 60 percent of FTP."};
  }

  function prescription(workout, total) {
    if (workout.structure) {
      const structured=library.validateStructure(workout.structure);
      const blocks=library.blocks(structured).map(s=>{
        const tag=s.kind==="warmup" ? "Warmup" : s.kind==="cooldown" ? "Cooldown" : "Ramp";
        const block=s.from===s.to ? steady(s.seconds,s.from/100) : ramp(tag,s.seconds,s.from/100,s.to/100);
        if (s.cadence) block.attrs.Cadence=s.cadence;
        if (s.label) block.cue=s.label;
        return block;
      });
      if (blocks.reduce((sum,b)=>sum+b.seconds,0)!==total) throw Error("Workout steps must match the scheduled duration.");
      return {blocks,detail:"Power targets are percentages of FTP."};
    }
    const notes = String(workout.notes || "").trim();
    const recovery = workout.type === "recovery" &&
      /^Recovery blocks at (\d+) W FTP: ((?:\d+ min at \d+ W, )*\d+ min at \d+ W)\.(?: |$)/.exec(notes);
    if (recovery) {
      const ftp = Number(recovery[1]);
      const targets = recovery[2].split(", ").map(block => block.match(/\d+/g).map(Number));
      if (ftp < 1 || targets.some(([minutes, watts]) => minutes < 1 || watts < 1 || watts > ftp) ||
          targets.reduce((seconds, [minutes]) => seconds + minutes * 60, 0) !== total) {
        throw new Error("Recovery block targets and durations must match the scheduled ride.");
      }
      return {blocks: targets.map(([minutes, watts]) => steady(minutes * 60, +(watts / ftp).toFixed(5))),
        detail: "Use the same FTP in Zwift to preserve the watt targets. Shorten the workout if the recovery note calls for it."};
    }
    if (workout.type === "endurance" && /^Recovery week endurance: \d+ W NP target\.(?: |$)/.test(notes)) {
      return {blocks: [free(total, notes)], detail: "Ride to the effort described in the notes, keeping the power steady."};
    }
    if (steadyNotes.get(notes) === workout.type) {
      if (!Number.isFinite(workout.ifactor) || workout.ifactor <= 0 || workout.ifactor > 1) {
        throw new Error("This steady ride needs a valid planned intensity factor.");
      }
      return {blocks: [steady(total, +workout.ifactor.toFixed(5))],
        detail: "The steady target uses the scheduled intensity factor as a fraction of FTP."};
    }
    if (freeRideNotes.get(notes) === workout.type) {
      return {blocks: [free(total, notes)], detail: "Choose the timing and intensity of the efforts by feel."};
    }
    const details = intervalTypes.has(workout.type) && intervalDetails(notes);
    if (details) return intervals(details, total);
    throw new Error("The session notes do not match a supported cycling prescription.");
  }

  function powerProfile(workout) {
    return prescription(workout, Math.round(workout.minutes * 60)).blocks.map(({seconds, attrs}) => ({
      seconds,
      start: attrs.PowerLow ?? attrs.Power,
      end: attrs.PowerHigh ?? attrs.Power
    }));
  }

  function templateFromWorkout(workout) {
    if (!cyclingTypes.has(workout.type) || workout.plannedRide) throw Error("Choose a structured cycling workout.");
    if (workout.structure) return library.validateTemplate({id:workout.structure.templateId,name:workout.title,
      description:workout.notes || "",focus:workout.structure.focus,steps:workout.structure.steps});
    const {blocks}=prescription(workout,Math.round(workout.minutes*60));
    if (blocks.some(b=>b.tag==="FreeRide")) throw Error("This free ride has no prescribed power targets to copy.");
    const percent=n=>Number((n*100).toFixed(3));
    const steps=blocks.map(b=>{
      if (b.tag==="SteadyState") return {kind:"steady",seconds:b.seconds,power:percent(b.attrs.Power)};
      return {kind:b.tag==="Warmup" ? "warmup" : b.tag==="Cooldown" ? "cooldown" : "ramp",seconds:b.seconds,
        from:percent(b.attrs.PowerLow),to:percent(b.attrs.PowerHigh)};
    });
    return library.validateTemplate({id:library.newId(),name:workout.title,description:workout.notes || "",focus:workout.type,steps});
  }

  function renderBlock({tag, seconds, attrs, cue}) {
    const attributes = Object.entries(attrs).map(([key, value]) => ' ' + key + '="' + value + '"').join("");
    const start = '    <' + tag + ' Duration="' + seconds + '"' + attributes;
    return cue ? start + '>\n      <textevent timeoffset="0" message="' + xmlText(cue) + '"/>\n    </' + tag + '>' : start + '/>';
  }

  function cleanTitle(title) {
    const words = String(title || "").normalize("NFKD").replace(/\p{M}/gu, "")
      .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    return Array.from(words).slice(0, 72).join("").trim() || "Ride";
  }

  function exportPrescription(workout) {
    if (!workout || !validDate(workout.date)) throw new Error("The session needs a valid scheduled date.");
    if (workout.plannedRide) throw new Error("This scheduled ride has no structured Zwift workout.");
    if (workout.done) throw new Error("This session is already complete.");
    if (workout.followUp?.choice === "replace") throw new Error("A recorded activity replaced this session.");
    if (!cyclingTypes.has(workout.type)) throw new Error("Only planned cycling workouts can be exported.");
    const total = Math.round(workout.minutes * 60);
    if (!Number.isFinite(workout.minutes) || !Number.isSafeInteger(total) || total < 1) {
      throw new Error("The session needs a positive duration.");
    }
    return prescription(workout, total);
  }

  function makeFile(workout, usedNames) {
    const {blocks, detail} = exportPrescription(workout);
    const base = cleanTitle(workout.title);
    let title = base, ordinal = 1;
    while (usedNames.has(workout.date + title.toLowerCase())) title = base + " " + ++ordinal;
    usedNames.add(workout.date + title.toLowerCase());
    const filename = "Switchback-" + workout.date + "-" + title.toLowerCase().replace(/ /g, "-") + ".zwo";
    const zwiftName = workout.date.replace(/-/g, " ") + " " + title;
    const xml = ['<?xml version="1.0" encoding="UTF-8"?>', '<workout_file>', '  <author>Switchback</author>',
      '  <name>' + xmlText(zwiftName) + '</name>',
      '  <description>' + xmlText(workout.notes + " " + detail) + '</description>',
      '  <sportType>bike</sportType>', '  <workout>', ...blocks.map(renderBlock), '  </workout>', '</workout_file>', ''].join("\n");
    return {id: workout.id, date: workout.date, title: workout.title, filename, xml,
      durationSeconds: blocks.reduce((sum, block) => sum + block.seconds, 0)};
  }

  function buildWorkout(workout) { return makeFile(workout, new Set()); }

  function scheduledForZwift(workout) {
    return !workout.plannedRide && (workout.rideMode == null || workout.rideMode === "indoor");
  }

  function upcoming(workouts, fromDate, throughDate) {
    if (!validDate(fromDate) || (throughDate != null && (!validDate(throughDate) || throughDate < fromDate))) {
      throw new Error("Choose a valid export date range.");
    }
    const files = [], skipped = [], usedNames = new Set();
    const scheduled = workouts.filter(w => w && scheduledForZwift(w) && !w.done && w.followUp?.choice !== "replace" && typeof w.date === "string" &&
      w.date >= fromDate && (throughDate == null || w.date <= throughDate)).sort((a, b) =>
      a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));
    for (const workout of scheduled) {
      try { files.push(makeFile(workout, usedNames)); }
      catch (error) { skipped.push({id: workout.id, date: workout.date, title: workout.title, reason: error.message}); }
    }
    return {files, skipped};
  }

  // The published calendar includes workout files for the full schedule.
  function packagePlan(workouts) {
    const {files} = upcoming(workouts, "0001-01-01");
    return {version: 1, files: files.map(({id, date, filename, xml}) => ({id, date, filename, xml}))};
  }

  return {buildWorkout, exportPrescription, cleanTitle, upcoming, packagePlan, powerProfile, templateFromWorkout, scheduledForZwift};
});
