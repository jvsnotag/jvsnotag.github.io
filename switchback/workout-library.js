/* An editable workout is an ordered list of FTP-relative steps. Calendar rides
   keep their own copy so that changing a template cannot change a scheduled ride. */
(function(root,factory) {
  if (typeof module==="object" && module.exports) module.exports=factory();
  else root.RideWorkoutLibrary=factory();
})(typeof globalThis==="undefined" ? this : globalThis,function() {
  "use strict";
  const focuses=Object.freeze({recovery:"Recovery",endurance:"Endurance",tempo:"Tempo",sweetSpot:"Sweet spot",
    threshold:"Threshold",overUnder:"Over-unders",vo2:"VO₂ max",anaerobic:"Anaerobic",sprint:"Sprint",climbing:"Climbing"});
  const zones=Object.freeze({recovery:"recovery",endurance:"endurance",tempo:"tempo",sweetSpot:"threshold",threshold:"threshold",
    overUnder:"threshold",vo2:"vo2",anaerobic:"vo2",sprint:"vo2",climbing:"threshold"});
  const kinds=["warmup","cooldown","ramp","steady","recovery","repeat"];
  const maxSeconds=6*60*60;
  const integer=(n,min,max)=>Number.isInteger(n) && n>=min && n<=max;
  const object=value=>value!==null && typeof value==="object" && !Array.isArray(value);
  const validPower=n=>typeof n==="number" && Number.isFinite(n) && n>=20 && n<=250 && round(n,3)===n;
  const validId=id=>typeof id==="string" && /^[a-zA-Z0-9_-]{1,100}$/.test(id);
  const text=(value,max)=>typeof value==="string" && value.length<=max && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value);
  const round=(n,precision)=>Number(n.toFixed(precision));
  const stepSeconds=step=>step.kind==="repeat" ? step.count*(step.onSeconds+step.offSeconds) : step.seconds;
  const duration=steps=>steps.reduce((n,step)=>n+stepSeconds(step),0);

  function validateSteps(raw) {
    if (!Array.isArray(raw) || !raw.length || raw.length>80) throw Error("Use between 1 and 80 workout steps.");
    const steps=raw.map((step,i)=>{
      const prefix="Step "+(i+1);
      if (!object(step) || !kinds.includes(step.kind)) throw Error(prefix+" needs a valid step type.");
      const result={kind:step.kind};
      if (step.label!==undefined && !text(step.label,80)) throw Error(prefix+" needs a label under 81 characters.");
      if (step.label?.trim()) result.label=step.label.trim();
      const repeated=step.kind==="repeat";
      if (repeated) {
        if (!integer(step.count,1,50)) throw Error(prefix+" must repeat between 1 and 50 times.");
        result.count=step.count;
      }
      for (const key of repeated ? ["onSeconds","offSeconds"] : ["seconds"]) {
        if (!integer(step[key],1,maxSeconds)) throw Error(prefix+" needs a duration between one second and six hours.");
        result[key]=step[key];
      }
      const targets=repeated ? ["onPower","offPower"] : ["steady","recovery"].includes(step.kind) ? ["power"] : ["from","to"];
      for (const key of targets) {
        if (!validPower(step[key])) throw Error(prefix+" needs power targets from 20 to 250% FTP, with up to three decimal places.");
        result[key]=step[key];
      }
      return result;
    });
    if (duration(steps)>maxSeconds) throw Error("A workout can be up to six hours long.");
    return steps;
  }

  function validateTemplate(input) {
    if (!object(input) || !validId(input.id)) throw Error("The workout needs a valid identifier.");
    if (!text(input.name,80) || !input.name.trim()) throw Error("Name your workout using up to 80 characters.");
    if (!text(input.description ?? "",1000)) throw Error("Keep the workout description within 1,000 characters.");
    if (typeof input.focus!=="string" || !Object.hasOwn(focuses,input.focus)) throw Error("Choose a workout focus.");
    return {id:input.id,name:input.name.trim(),description:(input.description||"").trim(),
      focus:input.focus,steps:validateSteps(input.steps)};
  }

  function validateStructure(raw) {
    if (!object(raw) || !validId(raw.templateId) || typeof raw.focus!=="string" || !Object.hasOwn(focuses,raw.focus)) throw Error("Invalid scheduled workout structure.");
    return {templateId:raw.templateId,focus:raw.focus,steps:validateSteps(raw.steps)};
  }

  function expand(steps) {
    const result=[];
    for (const s of steps) {
      if (s.kind==="repeat") {
        for (let i=0;i<s.count;i++) {
          result.push({kind:"steady",seconds:s.onSeconds,from:s.onPower,to:s.onPower,label:s.label},
            {kind:"recovery",seconds:s.offSeconds,from:s.offPower,to:s.offPower});
        }
      } else {
        result.push({kind:s.kind,seconds:s.seconds,from:s.power ?? s.from,to:s.power ?? s.to,label:s.label});
      }
    }
    return result;
  }
  function blocks(template) { return expand(validateSteps(template?.steps)); }

  // Estimate normalized power from the planned one-second FTP targets. Use a
  // trailing 30-second mean before fourth-power weighting so short surges and
  // recoveries contribute to the estimate in the order the rider performs them.
  function metrics(template) {
    const segments=blocks(template);
    const seconds=segments.reduce((n,s)=>n+s.seconds,0);
    const window=new Float64Array(Math.min(seconds,30));
    let elapsed=0, sum=0, fourth=0, count=0;
    for (const s of segments) {
      // Once a continuous target fills the window, each remaining second has
      // the same rolling power. Long steady ERG blocks need just one update.
      const sampled=s.from===s.to ? Math.min(window.length,s.seconds) : s.seconds;
      for (let i=0;i<sampled;i++) {
        const power=(s.from+(s.to-s.from)*(i+.5)/s.seconds)/100;
        const slot=elapsed%window.length;
        sum+=power-window[slot];
        window[slot]=power;
        if (++elapsed>=window.length) {fourth+=(sum/window.length)**4; count++;}
      }
      const constant=s.seconds-sampled;
      if (constant) {
        const power=s.from/100;
        sum=power*window.length;
        elapsed+=constant;
        count+=constant;
        fourth+=constant*power**4;
      }
    }
    const intensity=(fourth/count)**.25;
    return {seconds,minutes:seconds/60,ifactor:round(intensity,3),tss:round(seconds/3600*intensity**2*100,1)};
  }

  function prescription(raw) {
    const t=validateTemplate(raw), {minutes,ifactor,tss}=metrics(t);
    return {title:t.name,type:zones[t.focus],notes:t.description,minutes,ifactor,tss,
      structure:{templateId:t.id,focus:t.focus,steps:t.steps}};
  }

  // Retiming keeps repeats intact and accounts for whole-second ERG blocks.
  // Any fractional remainder is assigned to a single non-repeated segment.
  function fitDuration(input,minutes) {
    const t=validateTemplate(input), target=Math.round(minutes*60);
    if (!Number.isFinite(minutes) || !integer(target,1,maxSeconds)) throw Error("Choose a workout length between one second and six hours.");
    const original=duration(t.steps);
    if (original===target) return t;
    const fields=[];
    for (const step of t.steps) {
      for (const field of step.kind==="repeat" ? ["onSeconds","offSeconds"] : ["seconds"])
        fields.push({step,field,weight:step.kind==="repeat" ? step.count : 1,initial:step[field]});
    }
    const minimum=fields.reduce((n,f)=>n+f.weight,0);
    if (target<minimum) throw Error("This duration is too short to keep every effort and recovery.");
    const scale=original===minimum ? 0 : (target-minimum)/(original-minimum);
    for (const f of fields) {
      const ideal=original===minimum ? target/original : 1+(f.initial-1)*scale;
      f.step[f.field]=Math.floor(ideal);
      f.fraction=ideal-f.step[f.field];
    }
    let remaining=target-duration(t.steps);
    for (const f of fields.sort((a,b)=>b.fraction-a.fraction)) {
      if (remaining>=f.weight) {f.step[f.field]++; remaining-=f.weight;}
    }
    if (remaining) {
      const single=fields.find(f=>f.weight===1);
      if (single) single.step[single.field]+=remaining;
      else {
        if (t.steps.length>=80) throw Error("This duration needs an extra recovery step. Choose another duration or simplify the workout.");
        const last=t.steps.at(-1);
        t.steps.push({kind:"recovery",seconds:remaining,power:last.offPower});
      }
    }
    return t;
  }

  const warm=(seconds=600,from=45,to=75)=>({kind:"warmup",seconds,from,to});
  const cool=(seconds=300,from=65,to=45)=>({kind:"cooldown",seconds,from,to});
  const steady=(seconds,power)=>({kind:"steady",seconds,power});
  const easy=(seconds,power=52)=>({kind:"recovery",seconds,power});
  const ramp=(seconds,from,to)=>({kind:"ramp",seconds,from,to});
  const repeat=(count,onSeconds,onPower,offSeconds,offPower)=>({kind:"repeat",count,onSeconds,onPower,offSeconds,offPower});
  function entry(id,name,focus,description,...steps) {
    const template=validateTemplate({id:"sb-"+id,name,focus,description,steps});
    template.steps.forEach(Object.freeze);
    Object.freeze(template.steps);
    return Object.freeze(template);
  }
  const catalog=Object.freeze([
    entry("gentle-spin","Gentle spin","recovery","An easy spin with a gradual start and finish.",warm(300,40,52),steady(1200,52),cool(300,52,40)),
    entry("easy-cadence","Cadence reset","recovery","Use the short lifts to spin a little faster, keeping pedal pressure light.",warm(300,40,50),repeat(5,60,60,120,48),steady(300,50),cool(300,50,40)),
    entry("aerobic-hour","Aerobic hour","endurance","Settle into a steady rhythm for a continuous endurance block.",warm(600,45,66),steady(2400,68),cool(600,66,45)),
    entry("endurance-steps","Endurance steps","endurance","Build through three aerobic levels, then return to an easier finish.",warm(480,45,62),steady(720,65),steady(720,70),steady(480,74),cool(300,62,45)),
    entry("gravel-long","Long gravel endurance","endurance","Practice pacing and fueling during a longer ride with rolling terrain.",warm(600),repeat(4,1080,71,180,60),steady(1200,68),cool(360)),
    entry("rolling-tempo","Rolling tempo","tempo","Three sustained tempo blocks with enough recovery to settle back into rhythm.",warm(600),repeat(3,600,83,180,58),cool(360)),
    entry("tempo-ladder","Tempo ladder","tempo","Lengthen the first three tempo efforts while bringing power up a few points.",warm(480),steady(300,80),easy(120),steady(480,84),easy(180),steady(600,87),cool(300)),
    entry("sweet-spot-pairs","Sweet spot pairs","sweetSpot","Two sustained efforts just below threshold, separated by an easy spin.",warm(600),steady(900,90),easy(300),steady(900,92),cool(300)),
    entry("sweet-spot-progress","Sweet spot progression","sweetSpot","Ride a steady start, then build power gradually through two longer efforts.",warm(600),ramp(720,86,93),easy(240),ramp(720,88,94),cool(360)),
    entry("threshold-triples","Threshold triples","threshold","Accumulate time around FTP in three evenly paced intervals.",warm(720),repeat(3,480,99,240,55),cool(360)),
    entry("over-unders","Over-under crossings","overUnder","Alternate one minute above FTP with two minutes just below, in two sets.",warm(600),repeat(3,60,105,120,92),easy(300),repeat(3,60,105,120,92),cool(360)),
    entry("upper-aerobic","Three-minute VO₂ repeats","vo2","Hold each three-minute effort at the same power and recover fully between repetitions.",warm(720),repeat(5,180,115,180,52),cool(480)),
    entry("short-on-off","Thirty-second on-offs","vo2","Two sets of short efforts with brief recoveries and an easy spin between sets.",warm(600),repeat(10,30,122,30,55),easy(300),repeat(10,30,122,30,55),cool(360)),
    entry("one-minute","One-minute attacks","anaerobic","Use the long recovery after each attack to repeat the effort with good form.",warm(720),repeat(6,60,135,180,50),cool(480)),
    entry("sprint-reset","Sprint and reset","sprint","Brief high-power accelerations with plenty of easy riding between them.",warm(720),repeat(6,15,175,195,52),cool(300)),
    entry("climbing-steps","Climbing steps","climbing","Progress through sustained climbing efforts at a controlled power target.",warm(600),ramp(480,80,94),easy(180),ramp(600,82,96),easy(240),steady(360,97),cool(360))
  ]);
  const builtInIds=new Set(catalog.map(t=>t.id));

  function library(raw) {
    if (raw==null) return {templates:[],favorites:[]};
    if (!object(raw) || !Array.isArray(raw.templates) || raw.templates.length>150 || !Array.isArray(raw.favorites) || raw.favorites.length>200)
      throw Error("A workout library can hold 150 custom workouts and 200 favorites.");
    const templates=raw.templates.map(validateTemplate);
    const known=new Set(builtInIds);
    for (const t of templates) {
      if (known.has(t.id)) throw Error("Two workouts share an identifier.");
      known.add(t.id);
    }
    if (raw.favorites.some(id=>!known.has(id)) || new Set(raw.favorites).size!==raw.favorites.length)
      throw Error("Choose each favorite from the workout library.");
    return {templates,favorites:[...raw.favorites]};
  }

  function newId() { return "custom-"+globalThis.crypto.randomUUID(); }
  function copyTemplate(raw) {
    const t=validateTemplate(raw);
    return {...t,id:newId(),name:t.name.slice(0,73)+" (copy)"};
  }
  function saveTemplate(raw,input) {
    const result=library(raw), t=validateTemplate(input);
    if (builtInIds.has(t.id)) throw Error("Make a copy before editing a Switchback workout.");
    const index=result.templates.findIndex(item=>item.id===t.id);
    if (index<0) result.templates.push(t); else result.templates[index]=t;
    return library(result);
  }
  function removeTemplate(raw,id) {
    const result=library(raw);
    if (!result.templates.some(t=>t.id===id)) throw Error("Choose a custom workout to delete.");
    return {templates:result.templates.filter(t=>t.id!==id),favorites:result.favorites.filter(key=>key!==id)};
  }
  function toggleFavorite(raw,id) {
    const result=library(raw);
    result.favorites=result.favorites.includes(id) ? result.favorites.filter(key=>key!==id) : result.favorites.concat(id);
    return library(result);
  }
  const reviewFocuses = {endurance:"Endurance", threshold:"Threshold", vo2:"VO₂ max", recovery:"Recovery", tempo:"Tempo"};
  const outcomes = {completed:"Completed as planned", shortened:"Shortened or changed", unstructured:"Free ride or group ride"};
  const ratings = {easy:"Easy", moderate:"Moderate", hard:"Hard", maximal:"Maximal"};
  const reasons = {time:"Time or route", equipment:"Equipment", recovery:"Fatigue, sleep or fueling", targets:"Power targets were too hard", other:"Other"};

  function reviews(raw = []) {
    if (!Array.isArray(raw) || raw.length > 600) throw Error("Invalid ride reviews.");
    const ids = new Set();
    return raw.map(row => {
      const {activityId,date,focus,outcome,rating,reason,minutes,workSeconds} = row || {};
      if (typeof activityId !== "string" || !activityId.trim() || activityId.length > 240 || ids.has(activityId) ||
          typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
          !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date ||
          !Object.hasOwn(reviewFocuses,focus) || !Object.hasOwn(outcomes,outcome) ||
          !Object.hasOwn(ratings,rating) || (reason && !Object.hasOwn(reasons,reason)) ||
          !integer(minutes,1,1440) || (workSeconds !== undefined && !integer(workSeconds,1,21600))) throw Error("Invalid ride review.");
      ids.add(activityId);
      return {activityId,date,focus,outcome,rating,reason:reason || "",minutes,...(workSeconds ? {workSeconds} : {})};
    }).sort((a,b)=>a.date.localeCompare(b.date) || a.activityId.localeCompare(b.activityId));
  }

  function progression(rows,focus,asOf) {
    const first = Date.parse(asOf) - 42*86400000;
    const comparable = reviews(rows).filter(row => row.focus===focus && row.date<=asOf &&
      Date.parse(row.date)>=first && row.outcome!=="unstructured" &&
      (focus==="endurance" || row.workSeconds) &&
      (!row.reason || row.reason==="targets"));
    const latest = comparable.at(-1);
    if (!latest) return {direction:0, explanation:"Start with a baseline. Review a comparable ride to personalize the next one."};
    const direction = latest.reason==="targets" || latest.rating==="maximal" ? -1 :
      latest.outcome==="completed" && ["easy","moderate"].includes(latest.rating) ? 1 : 0;
    return {direction, latest, explanation:direction<0 ? "Your last comparable ride was too demanding. Start with less work." :
      direction>0 ? "You handled your last comparable ride well. A small progression is available if time and recovery allow." :
      "Repeat a comparable dose based on your last reviewed ride."};
  }

  function generate({focus,minutes,effort=1,progress}) {
    if (!Object.hasOwn(focuses,focus) || !integer(minutes,15,360) || !integer(effort,0,2)) throw Error("Choose a focus and 15 to 360 minutes.");
    const catalogWorkout = catalog.find(row=>row.focus===focus);
    const total = minutes*60;
    const latest = progress?.latest;
    const direction = latest ? progress.direction : 0;
    if (["recovery","endurance"].includes(focus)) {
      const power = focus==="recovery" ? [45,50,55][effort] : [60,65,70][effort];
      const length = focus==="endurance" && latest && effort!==2 ?
        Math.min(minutes,Math.max(15,latest.minutes+(direction>0?10:direction<0?-10:0)-(effort===0?10:0)))*60 : total;
      return validateTemplate({id:"generated-"+focus,name:focuses[focus]+" ride",focus,
        description:"Keep the effort steady through the main block.",
        steps:[warm(300,40,power),steady(length-600,power),cool(300,power,40)]});
    }
    const protocols = {tempo:[480,83,120],sweetSpot:[480,90,180],threshold:[360,97,180],overUnder:[60,105,120,92],
      vo2:[180,112,180],anaerobic:[60,130,180],sprint:[15,165,165],climbing:[360,91,180]};
    const [work,power,recovery,under] = protocols[focus];
    const warmSeconds = Math.min(600, Math.floor(total/3));
    const coolSeconds = Math.min(300, Math.floor(total/5));
    const budget = total-warmSeconds-coolSeconds;
    const segment = Math.min(work, Math.max(30, budget-recovery));
    const maxRepeats = Math.max(1, Math.floor(budget/(segment+recovery)));
    const baseline = latest?.workSeconds ? Math.round(latest.workSeconds/segment) : focus==="sprint" ? 6 : 4;
    const count = Math.min(12,maxRepeats,Math.max(1,baseline+direction+effort-1));
    const recoverySeconds = Math.min(recovery,budget-segment);
    const filler = budget-count*(segment+recoverySeconds);
    return validateTemplate({id:"generated-"+focus,name:focuses[focus]+" · "+count+" × "+(segment%60===0?segment/60+" min":segment+" sec"),
      focus,description:catalogWorkout.description,steps:[warm(warmSeconds),repeat(count,segment,power,recoverySeconds,under || 53),
        ...(filler ? [steady(filler,62)] : []),cool(coolSeconds)]});
  }

  function request(input) {
    const value = String(input).toLowerCase().replace(/₂/g,"2");
    const hours = /(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/.exec(value);
    const time = /(\d+)\s*(?:minutes?|mins?|m)\b/.exec(value);
    const minutes = hours || time ? Math.round(Number(hours?.[1] || 0)*60 + Number(time?.[1] || 0)) : undefined;
    const patterns = {recovery:/recovery|easy|fresh|before.*group/,vo2:/vo2/,sweetSpot:/sweet spot/,
      overUnder:/over[ -]under/,threshold:/threshold/,tempo:/tempo/,endurance:/endurance|aerobic|zone 2/,
      anaerobic:/anaerobic/,sprint:/sprint/,climbing:/climb/};
    const focus = Object.keys(patterns).find(key=>patterns[key].test(value));
    if (minutes!==undefined && !integer(minutes,20,360)) throw Error("Choose 20 to 360 minutes.");
    if (!minutes && !focus) throw Error("Include a duration or workout focus, such as 45 minutes endurance.");
    return {minutes,focus};
  }

  function intervalWork(structure) {
    if (!structure || !["threshold","vo2"].includes(structure.focus)) return undefined;
    const min = structure.focus==="vo2" ? 105 : 92;
    return blocks(structure).filter(step=>Math.min(step.from,step.to)>=min).reduce((sum,step)=>sum+step.seconds,0) || undefined;
  }

  return {reviewFocuses,outcomes,ratings,reasons,reviews,progression,generate,request,intervalWork,focuses,zones,catalog,validateTemplate,validateStructure,validateSteps,blocks,metrics,prescription,fitDuration,
    library,newId,copyTemplate,saveTemplate,removeTemplate,toggleFavorite};
});
