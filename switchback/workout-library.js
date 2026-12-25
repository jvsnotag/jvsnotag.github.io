/* An editable workout is an ordered list of FTP-relative steps. Calendar rides
   keep their own copy so that changing a template cannot change a scheduled ride. */
(function(root,factory) {
  if (typeof module==="object" && module.exports) module.exports=factory();
  else root.RideWorkoutLibrary=factory();
})(typeof globalThis==="undefined" ? this : globalThis,function() {
  "use strict";
  const focuses=Object.freeze({recovery:"Recovery",endurance:"Endurance",tempo:"Tempo",sweetSpot:"Sweet spot",
    threshold:"Threshold",overUnder:"Over-unders",vo2:"VO₂ max",anaerobic:"Anaerobic",sprint:"Sprint",climbing:"Climbing",
    cadence:"Cadence drills",strengthEndurance:"Strength endurance",timeTrial:"Time trial",raceSim:"Race simulation",
    openers:"Race openers",microbursts:"Microbursts",durability:"Durability"});
  const zones=Object.freeze({recovery:"recovery",endurance:"endurance",tempo:"tempo",sweetSpot:"threshold",threshold:"threshold",
    overUnder:"threshold",vo2:"vo2",anaerobic:"vo2",sprint:"vo2",climbing:"threshold",
    cadence:"endurance",strengthEndurance:"tempo",timeTrial:"threshold",raceSim:"threshold",openers:"tempo",microbursts:"vo2",durability:"endurance"});
  const kinds=["warmup","cooldown","ramp","steady","recovery","repeat"];
  const maxSteps=80;
  const maxSeconds=6*60*60;
  const integer=(n,min,max)=>Number.isInteger(n) && n>=min && n<=max;
  const object=value=>value!==null && typeof value==="object" && !Array.isArray(value);
  const validPower=n=>typeof n==="number" && Number.isFinite(n) && n>=20 && n<=250 && round(n,3)===n;
  const validId=id=>typeof id==="string" && /^[a-zA-Z0-9_-]{1,100}$/.test(id);
  const text=(value,max)=>typeof value==="string" && value.length<=max && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value);
  const round=(n,precision)=>Number(n.toFixed(precision));
  const stepSeconds=step=>step.kind==="repeat" ? step.count*(step.onSeconds+step.offSeconds) : step.seconds;
  const duration=steps=>steps.reduce((n,step)=>n+stepSeconds(step),0);
  // Calendar and Library searches should both match "VO2" to "VO₂".
  const searchable=value=>String(value).normalize("NFKD").toLowerCase().replace(/\p{Mark}/gu,"")
    .replace(/(\d)\s*[x×]\s*(?=\d)/gu,"$1 x ")
    .replace(/[^\p{Letter}\p{Number}]+/gu," ").trim();
  function matchesSearch(template, query, labels=focuses) {
    return !query || searchable([template.name,template.description,labels[template.focus]].join(" ")).includes(searchable(query));
  }

  function validateSteps(raw) {
    if (!Array.isArray(raw) || !raw.length || raw.length>maxSteps) throw Error("Use between 1 and 80 workout steps.");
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
      for (const key of repeated ? ["onCadence","offCadence"] : ["cadence"]) {
        if (step[key]==null) continue;
        if (!integer(step[key],30,200)) throw Error(prefix+" needs cadence between 30 and 200 rpm.");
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
          result.push({kind:"steady",seconds:s.onSeconds,from:s.onPower,to:s.onPower,label:s.label,cadence:s.onCadence},
            {kind:"recovery",seconds:s.offSeconds,from:s.offPower,to:s.offPower,cadence:s.offCadence});
        }
      } else {
        result.push({kind:s.kind,seconds:s.seconds,from:s.power ?? s.from,to:s.power ?? s.to,label:s.label,cadence:s.cadence});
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
  // Assign leftover seconds to a single segment or add a short recovery.
  function fitDuration(input,minutes,allowShorterRepeatSet=false) {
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
      else if (t.steps.length===maxSteps && allowShorterRepeatSet) {
        // A full, repeat-only recipe has no room for an extra recovery step.
        // Keep one effort in the smallest set and use its remaining time to spin easy.
        const set=t.steps.reduce((smallest,step)=>step.count < smallest.count ? step : smallest);
        set.offSeconds=stepSeconds(set)+remaining-set.onSeconds;
        set.count=1;
      } else {
        if (t.steps.length>=maxSteps) throw Error("This duration needs an extra recovery step. Choose another duration or simplify the workout.");
        const last=t.steps.at(-1);
        t.steps.push({kind:"recovery",seconds:remaining,power:last.offPower});
      }
    }
    return t;
  }

  function durationLimits(input) {
    const steps=validateSteps(input?.steps);
    // Preserve every authored step, with at least one effort and one recovery in each set.
    const minimum=steps.reduce((seconds,step)=>seconds+(step.kind==="repeat" ? 2 : 1),0);
    return {min:Math.ceil(minimum/60),max:maxSeconds/60};
  }

  function resizeDuration(input,minutes) {
    const t=validateTemplate(input), {min,max}=durationLimits(t);
    if (!integer(minutes,min,max)) throw Error(`Choose a whole number from ${min} to ${max} minutes.`);
    const target=minutes*60, difference=target-duration(t.steps);
    if (!difference) return t;

    const isSteady=step=>step.kind==="steady" || step.kind==="recovery";
    const isBookend=step=>step.kind==="warmup" || step.kind==="cooldown";
    const body=t.steps.filter(isSteady);
    const steadyRide=["recovery","endurance"].includes(t.focus) && body.length &&
      t.steps.every(step=>isSteady(step) || isBookend(step));
    const bodySeconds=duration(body)+difference;
    if (steadyRide && bodySeconds>=body.length) {
      const resized=fitDuration({...t,steps:body},bodySeconds/60).steps;
      let i=0;
      return {...t,steps:t.steps.map(step=>isSteady(step) ? resized[i++] : step)};
    }

    if (difference>0) {
      // Longer interval sessions get easy riding, with the original efforts intact.
      const filler=t.steps.findLast(step=>isSteady(step) && step.power<=70);
      if (filler) {
        filler.seconds+=difference;
        return t;
      }
      if (t.steps.length<maxSteps) {
        let slot=t.steps.length;
        while (t.steps[slot-1]?.kind==="cooldown") slot--;
        const power=t.focus==="recovery" ? 50 : t.focus==="endurance" ? 65 : 55;
        t.steps.splice(slot,0,{kind:"steady",seconds:difference,power});
        return t;
      }
    } else if (t.steps.length<maxSteps && t.steps.some(step=>step.kind==="repeat")) {
      const shorter=shortenIntervals(t,minutes);
      if (shorter) return shorter;
    }

    // In tight time windows, first make room for one-second steps. Then retime
    // proportionally so all the original steps and their power targets still fit.
    const repeats=t.steps.filter(step=>step.kind==="repeat");
    const floor=t.steps.length+repeats.length;
    const full=t.steps.length-repeats.length+2*repeats.reduce((count,step)=>count+step.count,0);
    if (target<full) {
      const scale=(target-floor)/(full-floor);
      for (const step of repeats) step.count=1+Math.floor((step.count-1)*scale);
    }
    return fitDuration(t,minutes,true);
  }

  const warm=(seconds=600,from=45,to=75)=>({kind:"warmup",seconds,from,to});
  const cool=(seconds=300,from=65,to=45)=>({kind:"cooldown",seconds,from,to});
  const steady=(seconds,power,cadence)=>({kind:"steady",seconds,power,cadence});
  const easy=(seconds,power=52)=>({kind:"recovery",seconds,power});
  const ramp=(seconds,from,to)=>({kind:"ramp",seconds,from,to});
  const repeat=(count,onSeconds,onPower,offSeconds,offPower)=>({kind:"repeat",count,onSeconds,onPower,offSeconds,offPower});
  function entry(id,name,focus,description,...steps) {
    const template=validateTemplate({id:"sb-"+id,name,focus,description,steps});
    template.steps.forEach(Object.freeze);
    Object.freeze(template.steps);
    return Object.freeze(template);
  }
  // The Zwift camp gives exact times, powers and cadences. Moonen’s event
  // gives the times and zone ranges, so its ERG percentages are an adaptation.
  const campUrl="https://whatsonzwift.com/workouts/pro-training-camp/";
  const sources=new Map();
  function teamSession(id,name,focus,description,team,url,steps) {
    const recipe=entry(id,name,focus,team+" · "+description,...steps);
    sources.set(recipe.id,Object.freeze({team,url}));
    return recipe;
  }
  function jumbo(id,name,focus,description,sourcePage,...steps) {
    return teamSession(id,name,focus,description,"Jumbo-Visma",campUrl+sourcePage,steps);
  }
  const cadenceLadder=()=>Array.from({length:6},(_,i)=>steady(40,72+2*i,95+5*i));
  // Original Switchback sessions. Every row specifies its own dose and targets.
  const min=n=>n*60;
  const pace=(m,p,c)=>steady(min(m),p,c);
  const rest=(m,p=52)=>easy(min(m),p);
  const build=(m,a,b)=>ramp(min(m),a,b);
  const rounds=(n,set,gap=[])=>Array.from({length:n},(_,i)=>[...set,...(i<n-1?gap:[])]).flat();
  const session=(id,name,focus,description,steps,up=10,down=5)=>
    entry(id,name,focus,description,warm(min(up),45,focus==="recovery"?50:65),
      ...steps,cool(min(down)+(60-duration(steps)%60)%60,focus==="recovery"?50:60,40));
  // Separate efforts with recovery only between them. No extra recovery after the last effort.
  const series=(focus,rows,up=10,down=5)=>rows.map(([id,name,n,m,p,r,description,cadence])=>
    session(id,name,focus,description,rounds(n,[pace(m,p,cadence)],[rest(r)]),up,down));
  const expandedCatalog=[
    ...[
      ["recovery-15","15-minute loosener",5,45,"A short light spin when your legs feel heavy."],
      ["recovery-25","25-minute flush",15,48,"Keep pressure low and breathing comfortable."],
      ["recovery-40","40-minute easy spin",30,50,"Settle into a relaxed, comfortable cadence."],
      ["recovery-50","50-minute recovery",40,48,"A longer easy spin for riders comfortable with the extra time."],
      ["recovery-60","60-minute recovery",50,50,"Keep the effort genuinely light. Shorten it if fatigue rises."]
    ].map(([id,name,m,p,d])=>session(id,name,"recovery",d,[pace(m,p)],5,5)),
    session("recovery-cadence","Light cadence alternations","recovery","Change cadence at the same low power.",rounds(4,[pace(3,48,85),pace(2,48,95)]),5,5),
    session("recovery-waves","Easy power waves","recovery","Small resistance changes keep the ride easy.",rounds(3,[pace(5,45),pace(5,53)]),5,5),
    session("recovery-descending","Descending recovery","recovery","Ease off progressively throughout the ride.",[pace(12,54),pace(12,49),pace(6,44)],5,5),
    ...[
      ["endurance-45","45-minute aerobic ride",30,62,"A compact lower-endurance ride."],
      ["endurance-75","75-minute aerobic ride",60,68,"Hold a steady conversational rhythm for the main hour."],
      ["endurance-90","90-minute steady endurance",75,70,"Practice consistent output across a longer main block."],
      ["endurance-2h","Two-hour steady endurance",105,67,"Build aerobic volume and practice regular fueling."]
    ].map(([id,name,m,p,d])=>session(id,name,"endurance",d,[pace(m,p)])),
    session("endurance-3h","Three-hour endurance","endurance","A longer aerobic ride for riders accustomed to this duration.",[pace(65,65),pace(50,69),pace(50,66)]),
    session("endurance-waves","Aerobic rolling terrain","endurance","Alternate lower and upper endurance without crossing into tempo.",rounds(5,[pace(8,72),pace(4,60)])),
    ...series("tempo",[
      ["tempo-2x20","Tempo 2 × 20 min",2,20,82,5,"Two steady twenty-minute efforts at 82% FTP, with five minutes easy between."],
      ["tempo-3x8","Tempo 3 × 8 min",3,8,78,3,"An introductory tempo session with manageable intervals."],
      ["tempo-2x15","Tempo 2 × 15 min",2,15,80,4,"Practice uninterrupted aerobic pressure."],
      ["tempo-3x12","Tempo 3 × 12 min",3,12,83,4,"Accumulate 36 minutes at moderate tempo."],
      ["tempo-2x30","Tempo 2 × 30 min",2,30,80,6,"A long sustained tempo dose for experienced riders."]
    ]),
    session("tempo-continuous","Continuous 40-minute tempo","tempo","Hold 80% FTP continuously and avoid surges.",[pace(40,80)]),
    session("tempo-negative","Progressive tempo 45 min","tempo","Build from lower to upper tempo in three contiguous blocks.",[pace(15,77),pace(15,82),pace(15,86)]),
    session("tempo-waves","Tempo waves","tempo","Alternate lower and upper tempo while staying below FTP.",rounds(4,[pace(6,79),pace(4,86)],[rest(2,60)])),
    ...series("sweetSpot",[
      ["ss-3x8","Sweet spot 3 × 8 min",3,8,88,3,"An entry-level session with short manageable blocks."],
      ["ss-2x12","Sweet spot 2 × 12 min",2,12,90,4,"Focus on even pressure in two sustained efforts."],
      ["ss-3x12","Sweet spot 3 × 12 min",3,12,90,4,"Progress toward longer sustained efforts."],
      ["ss-2x20","Sweet spot 2 × 20 min",2,20,90,5,"Accumulate forty minutes of controlled subthreshold work."],
      ["ss-3x15","Sweet spot 3 × 15 min",3,15,91,5,"Build forty-five minutes of sustained muscular endurance."],
      ["ss-2x30","Sweet spot 2 × 30 min",2,30,88,6,"Advanced sustained work with a full hour near sweet spot."],
      ["ss-4x10","Sweet spot 4 × 10 min",4,10,93,4,"Shorter upper sweet spot blocks with clear recovery periods."]
    ]),
    session("ss-continuous","Continuous 30-minute sweet spot","sweetSpot","A gradual uninterrupted increase from 88% to 92% FTP.",[build(30,88,92)]),
    ...series("threshold",[
      ["threshold-4x5","Threshold 4 × 5 min",4,5,95,3,"A modest introduction to sustained threshold work."],
      ["threshold-3x10","Threshold 3 × 10 min",3,10,98,5,"Hold even power through three sustained efforts."],
      ["threshold-2x12","Threshold 2 × 12 min",2,12,100,5,"Practice stable power at FTP."],
      ["threshold-2x15","Threshold 2 × 15 min",2,15,98,5,"Build thirty minutes of threshold work."],
      ["threshold-2x20","Threshold 2 × 20 min",2,20,96,6,"A demanding sustained session for riders with established threshold capacity."],
      ["threshold-4x8","Threshold 4 × 8 min",4,8,101,4,"Four upper-threshold efforts with controlled pacing."],
      ["threshold-5x4","Threshold 5 × 4 min",5,4,103,3,"Shorter upper-threshold intervals with clear recovery."]
    ],12,8),
    session("threshold-progressive","Progressive threshold 24 min","threshold","Build continuously from below FTP toward FTP.",[pace(8,94),pace(8,97),pace(8,100)],12,8),
    ...[
      ["ou-intro","Over-unders 3 × 6 min",3,2,2,1,90,102,4,"Gentle threshold crossings introduce the format."],
      ["ou-3x9","Over-unders 3 × 9 min",3,3,2,1,94,105,5,"Two minutes below FTP followed by one minute above."],
      ["ou-4x8","Over-unders 4 × 8 min",4,2,3,1,93,108,4,"Longer under segments train settling after surges."],
      ["ou-2x12","Over-unders 2 × 12 min",2,4,2,1,93,106,6,"Sustained sets demand controlled recovery below FTP."],
      ["ou-3x12","Over-unders 3 × 12 min",3,4,2,1,94,105,5,"Advanced accumulated threshold load with repeated crossings."],
      ["ou-2x15","Over-unders 2 × 15 min",2,5,2,1,92,105,6,"Extended sets train sustained power continuity."],
      ["ou-even","Over-unders 4 × 6 min",4,3,1,1,90,105,4,"Equal work periods above and below FTP."],
      ["ou-short-surges","Over-unders with short surges",3,4,1.5,.5,95,112,4,"Thirty-second surges alternate with ninety seconds just below FTP."],
      ["ou-long-under","Long under / short over",2,3,4,1,92,108,5,"Four-minute under segments emphasize controlled settling."]
    ].map(([id,name,n,cycles,under,over,p,q,r,d])=>session(id,name,"overUnder",d,
      rounds(n,rounds(cycles,[pace(under,p),pace(over,q)]),[rest(r)]),12,8)),
    ...series("vo2",[
      ["vo2-6x1","VO₂ max 6 × 1 min",6,1,120,2,"Short introductory aerobic-power efforts."],
      ["vo2-5x2","VO₂ max 5 × 2 min",5,2,117,3,"Repeat strong efforts without sprinting the start."],
      ["vo2-6x2","VO₂ max 6 × 2 min",6,2,115,2.5,"Accumulate twelve minutes at high aerobic intensity."],
      ["vo2-4x4","VO₂ max 4 × 4 min",4,4,110,4,"Classic long aerobic-power repetitions."],
      ["vo2-5x4","VO₂ max 5 × 4 min",5,4,108,4,"Advanced aerobic-power volume across five long efforts."],
      ["vo2-3x5","VO₂ max 3 × 5 min",3,5,106,5,"Long aerobic-power efforts with generous recovery."],
      ["vo2-4x3","VO₂ max 4 × 3 min",4,3,112,3,"A moderate-dose three-minute repeat session."]
    ],12,8),
    ...[
      ["ana-6x20",6,20,155,3,"Short controlled attacks with generous resets."],
      ["ana-6x30",6,30,150,3,"Build repeatable short anaerobic efforts."],
      ["ana-8x30",8,30,145,3,"Increase repetitions at slightly lower power."],
      ["ana-5x45",5,45,140,4,"Train sustained acceleration without an all-out start."],
      ["ana-8x45",8,45,135,3.5,"Higher-volume anaerobic work for experienced riders."],
      ["ana-4x75",4,75,130,5,"Longer severe efforts with ample easy riding."],
      ["ana-5x90",5,90,125,4,"Long anaerobic-capacity efforts at a controlled relative target."],
      ["ana-4x120",4,120,122,5,"Advanced mixed anaerobic and aerobic-power efforts."]
    ].map(([id,n,sec,p,r,d])=>session(id,"Anaerobic "+n+" × "+sec+" sec","anaerobic",d,rounds(n,[steady(sec,p)],[rest(r)]),12,8)),
    session("ana-pyramid","Anaerobic attack pyramid","anaerobic","Short, long, then short attacks with full resets.",[steady(20,155),rest(3),steady(40,140),rest(4),steady(60,130),rest(5),steady(40,140),rest(4),steady(20,155)],12,8),
    ...[
      ["sprint-4x6",4,6,160,3,"Introductory smooth accelerations with full recovery."],
      ["sprint-6x8",6,8,180,3,"Practice fast acceleration while remaining in control."],
      ["sprint-8x10",8,10,190,3,"Repeat brief high-power efforts with generous resets."],
      ["sprint-5x12",5,12,185,4,"Maintain technique across short high-power efforts."],
      ["sprint-4x15",4,15,180,4,"Lower-count sprint work with long recovery."],
      ["sprint-6x20",6,20,165,4,"Longer speed-endurance accelerations; avoid grinding."],
      ["sprint-rolling",6,10,155,2.5,"Accelerate from a rolling cadence at a modest sprint target."]
    ].map(([id,n,sec,p,r,d])=>session(id,(id==="sprint-rolling"?"Rolling accelerations":"Sprint")+" "+n+" × "+sec+" sec","sprint",d,rounds(n,[steady(sec,p)],[rest(r)]),12,8)),
    session("sprint-pairs","Sprint pairs","sprint","Two brief accelerations per set, separated by easy riding.",rounds(3,[steady(8,190),rest(2),steady(8,175)],[rest(5)]),12,8),
    ...series("climbing",[
      ["climb-4x4","Climbing 4 × 4 min",4,4,88,3,"Short climbing blocks at controlled pressure.",80],
      ["climb-3x6","Climbing 3 × 6 min",3,6,92,3,"Practice even pacing on moderate climbs.",80],
      ["climb-3x10","Climbing 3 × 10 min",3,10,90,4,"Sustain climbing rhythm across longer efforts.",80],
      ["climb-2x15","Climbing 2 × 15 min",2,15,92,5,"Train prolonged steady climbing without early surges.",80],
      ["climb-2x20","Climbing 2 × 20 min",2,20,88,6,"Extended climbs at controlled subthreshold effort.",80],
      ["climb-5x3","Climbing 5 × 3 min",5,3,100,3,"Rehearse repeated short steep climbs.",85],
      ["climb-4x5","Climbing 4 × 5 min",4,5,97,4,"Sustained near-threshold climbs.",85]
    ]),
    session("climb-progressive","Progressive 25-minute climb","climbing","Build steadily across a continuous climb.",[pace(10,83,85),pace(10,90,80),pace(5,96,80)]),
    session("climb-rolling","Rolling hills and summits","climbing","Lift power briefly near each summit.",rounds(4,[pace(5,85),pace(1,103)],[rest(3)])),
    session("cadence-fast","Fast-leg drills","cadence","Brief seated fast pedaling at easy aerobic power.",rounds(8,[steady(30,60,105),pace(2,60,85)])),
    session("cadence-90-100","90 to 100 rpm switches","cadence","Build comfort at different cadences without changing power.",rounds(5,[pace(3,65,90),pace(3,65,100)])),
    session("cadence-85-105","Cadence range practice","cadence","Alternate comfortable and quicker cadences.",rounds(4,[pace(3,65,85),pace(2,65,105)])),
    session("cadence-holds","Endurance cadence holds","cadence","Practice longer aerobic blocks at different leg speeds.",[pace(10,68,85),pace(10,68,95),pace(10,68,100)]),
    session("cadence-wave","Cadence wave","cadence","Change leg speed in short aerobic blocks.",rounds(3,[pace(2,65,80),pace(2,65,90),pace(2,65,100),pace(2,65,90)])),
    session("cadence-efficiency","Smooth pedaling resets","cadence","Relax your upper body as cadence increases.",rounds(6,[pace(1,58,100),pace(4,62,85)])),
    ...series("strengthEndurance",[
      ["torque-3x4","Seated tempo 3 × 4 min",3,4,76,3,"Introductory seated resistance work. Raise cadence if uncomfortable.",75],
      ["torque-4x5","Seated tempo 4 × 5 min",4,5,80,3,"Steady seated pedal pressure without straining.",70],
      ["torque-3x8","Seated tempo 3 × 8 min",3,8,80,4,"Build muscular endurance at controlled tempo.",70],
      ["torque-2x12","Seated tempo 2 × 12 min",2,12,78,5,"Longer seated efforts with comfortable resistance.",75],
      ["torque-5x4","Seated tempo 5 × 4 min",5,4,85,3,"Short upper-tempo resistance blocks.",70],
      ["torque-3x10","Seated tempo 3 × 10 min",3,10,82,5,"Extended seated tempo for experienced riders.",75]
    ]),
    session("torque-spin","Torque to spin transitions","strengthEndurance","Keep tempo watts constant while changing cadence.",rounds(4,[pace(4,80,70),pace(3,80,90)],[rest(3)])),
    session("torque-progressive","Progressive seated tempo","strengthEndurance","Build power gently with a comfortable seated cadence.",rounds(3,[pace(4,76,75),pace(4,84,75)],[rest(4)])),
    ...series("timeTrial",[
      ["tt-3x8","Time trial 3 × 8 min",3,8,92,4,"Practice holding your chosen position for repeatable blocks."],
      ["tt-2x12","Time trial 2 × 12 min",2,12,95,5,"Steady pacing with one position reset."],
      ["tt-2x20","Time trial 2 × 20 min",2,20,93,6,"Train sustained subthreshold race pacing."],
      ["tt-3x15","Time trial 3 × 15 min",3,15,95,5,"Build extended time in position at controlled effort."],
      ["tt-4x6","Time trial 4 × 6 min",4,6,100,4,"Shorter threshold blocks in your chosen position."]
    ],12,8),
    session("tt-steady","30-minute steady time trial","timeTrial","Hold a repeatable sustained race effort.",[pace(30,94)],12,8),
    session("tt-start-settle","Start and settle time trial","timeTrial","Rehearse a controlled start then settle into race pace.",[steady(30,120),pace(2,100),pace(20,94),pace(5,97)],12,8),
    session("race-road","Rolling road race","raceSim","Tempo stretches, threshold climbs and short accelerations.",rounds(3,[pace(8,82),pace(3,98),steady(20,135)],[rest(4)]),12,8),
    session("race-gravel-start","Fast start and settle","raceSim","A strong start followed by sustained tempo and a late lift.",[pace(2,110),pace(12,83),pace(3,100),pace(12,83),pace(2,105),pace(10,75)],12,8),
    session("race-breakaway","Breakaway rotation","raceSim","Alternate hard pulls with controlled sitting-in efforts.",rounds(3,rounds(4,[steady(45,112),steady(75,82)]),[rest(5)]),12,8),
    session("race-climbs","Race climbs and descents","raceSim","Repeated race-paced climbs and easy descent simulations.",rounds(5,[pace(3,103)],[rest(4,55)]),12,8),
    session("race-crit","Criterium rhythm","raceSim","Repeated accelerations from steady race pace.",rounds(3,rounds(6,[steady(10,145),steady(50,83)]),[rest(5)]),12,8),
    session("race-chase","Chase and hold","raceSim","Bridge to a group and then maintain high aerobic power.",rounds(3,[pace(2,115),pace(6,87)],[rest(5)]),12,8),
    session("race-finish","Race finish rehearsal","raceSim","Build from aerobic riding to a short late acceleration.",[pace(25,70),pace(15,82),pace(5,95),steady(30,135),rest(3)],12,8),
    session("race-bunch","Surges in the bunch","raceSim","Changing pace within a mostly aerobic ride.",rounds(6,[pace(5,70),steady(30,120),pace(2,86)],[rest(2,60)]),12,8),
    session("op-light","20-minute light primer","openers","Short low-volume primer with two tempo builds.",[pace(4,65),pace(2,84),rest(2),pace(2,84)],5,5),
    session("op-30","30-minute race opener","openers","Two threshold lifts and easy riding to finish fresh.",[...rounds(2,[pace(2,100),rest(3)]),pace(5,60)]),
    session("op-sprint","Short speed primer","openers","Three brief accelerations with full resets.",rounds(3,[steady(8,160),rest(3)])),
    session("op-aerobic","Aerobic-power primer","openers","Two brief high aerobic efforts with long recoveries.",rounds(2,[pace(1,110),rest(4)])),
    session("op-climb","Climbing race primer","openers","One short near-threshold climb and two brief lifts.",[pace(3,95),rest(4),steady(20,125),rest(3),steady(20,125)]),
    session("op-gravel","Gravel race primer","openers","One tempo segment and two light accelerations.",[pace(5,80),rest(4),...rounds(2,[steady(10,145),rest(3)])]),
    session("op-tt","Sustained race primer","openers","A progressive tempo block and one threshold exposure.",[build(6,70,88),rest(3),pace(2,98),rest(4)]),
    session("op-mixed","Mixed short openers","openers","One threshold effort and two short accelerations with ample rest.",[pace(1,100),rest(4),...rounds(2,[steady(10,150),rest(3)])]),
    ...[
      ["mb-20-40","20/40 introductory bursts",2,6,20,118,40,50,4,"Short efforts with longer easy transitions."],
      ["mb-30-30","30/30 aerobic bursts",2,8,30,115,30,50,4,"Equal work and recovery across two sets."],
      ["mb-30-30-long","30/30 extended sets",3,10,30,112,30,50,5,"More accumulated work at moderated power."],
      ["mb-40-20","40/20 extended sets",3,6,40,112,20,55,5,"Longer work periods and brief resets."],
      ["mb-15-15","15/15 quick transitions",3,12,15,125,15,50,4,"Frequent changes without full sprints."],
      ["mb-45-15","45/15 aerobic repeats",2,6,45,110,15,55,5,"Sustained bursts with short relief."],
      ["mb-20-20","20/20 microburst sets",3,9,20,120,20,50,4,"Three six-minute sets of frequent changes."],
      ["mb-60-30","60/30 longer bursts",2,5,60,110,30,55,5,"Bridge toward longer aerobic-power intervals."]
    ].map(([id,name,n,count,on,p,off,q,r,d])=>session(id,name,"microbursts",d,rounds(n,[repeat(count,on,p,off,q)],[rest(r)]),12,8)),
    session("dur-75","75-minute endurance with tempo finish","durability","Introductory late tempo following an aerobic base.",[pace(45,65),pace(15,80)]),
    session("dur-90","90-minute steady strong finish","durability","Build pressure gently in the final twenty minutes.",[pace(55,65),pace(10,76),pace(10,83)]),
    session("dur-2h","Two-hour endurance with late tempo","durability","Ride steadily before twenty minutes of tempo.",[pace(85,67),pace(20,82)]),
    session("dur-2h30","Two and a half hours with late efforts","durability","Long aerobic lead-in followed by two twelve-minute tempo blocks.",[pace(106,66),pace(12,83),rest(5,60),pace(12,83)]),
    session("dur-3h","Three-hour gravel durability","durability","Practice fueling and pacing before a controlled tempo finish.",[pace(135,65),pace(15,79),pace(15,83)]),
    session("dur-3h30","Three and a half-hour endurance build","durability","Advanced long ride with a sustained upper-aerobic finish.",[pace(155,66),pace(20,72),pace(20,80)]),
    session("dur-4h","Four-hour endurance with late tempo","durability","Experienced long-distance riders: steady endurance before two tempo blocks.",[pace(180,65),pace(20,80),rest(5,60),pace(20,82)]),
    session("dur-5h","Five-hour event-specific durability","durability","Long event preparation for riders accustomed to this duration.",[pace(220,65),pace(25,72),pace(20,80),rest(5,60),pace(15,80)])
  ];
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
    entry("climbing-steps","Climbing steps","climbing","Progress through sustained climbing efforts at a controlled power target.",warm(600),ramp(480,80,94),easy(180),ramp(600,82,96),easy(240),steady(360,97),cool(360)),
    entry("cadence-switch","Cadence switches","cadence","Change leg speed while holding the same endurance power.",
      warm(480),{...repeat(8,60,68,120,68),onCadence:100,offCadence:80},cool(360)),
    entry("cadence-stairs","Cadence staircase","cadence","Keep a light gear through three increasing cadence ladders.",
      warm(480),...Array.from({length:3},()=>[steady(90,65,85),steady(90,65,95),steady(90,65,105),easy(90)]).flat(),cool(300)),
    entry("seated-torque","Seated climbing gears","strengthEndurance","Hold a comfortable seated position through four low-cadence tempo efforts.",
      warm(600),{...repeat(4,360,84,180,55),onCadence:65},cool(360)),
    entry("changing-gears","Changing gears","strengthEndurance","Ride each tempo block first in a bigger gear, then spin up at the same power.",
      warm(600),...Array.from({length:3},()=>[steady(240,82,65),steady(180,82,90),easy(180)]).flat(),cool(360)),
    entry("tt-negative-split","Negative-split time trial","timeTrial","Build through three uninterrupted blocks in your time-trial position.",
      warm(720),steady(480,93),steady(480,96),steady(480,99),cool(480)),
    entry("tt-cruise","Time-trial cruise intervals","timeTrial","Use the recoveries to reset your position before each sustained effort.",
      warm(600),repeat(3,720,96,240,55),cool(480)),
    entry("bridge-and-settle","Bridge and settle","raceSim","Accelerate to close a gap, then hold the wheel at threshold.",
      warm(600),...Array.from({length:4},()=>[steady(30,135),steady(240,95),easy(210)]).flat(),cool(420)),
    entry("corner-exits","Criterium corner exits","raceSim","Practice repeated accelerations out of corners with short spells in the wheels.",
      warm(720),repeat(8,15,155,45,85),easy(360),repeat(8,15,155,45,85),cool(480)),
    entry("start-line","Start-line openers","openers","Lift to race pace briefly and spin easily between efforts.",
      warm(600),repeat(3,60,109,180,53),repeat(3,10,150,110,52),cool(300)),
    entry("tt-primer","Time-trial primer","openers","Progress from tempo to threshold, then finish with two short accelerations.",
      warm(420),steady(240,80),steady(120,98),easy(180),repeat(2,20,135,100,52),cool(240)),
    entry("forty-twenties","Forty-twenties","microbursts","Two five-minute sets alternate forty seconds of work with twenty seconds easy.",
      warm(600),repeat(5,40,120,20,50),easy(300),repeat(5,40,120,20,50),cool(420)),
    entry("microburst-thirties","Thirty-fifteens","microbursts","Ride three sets of six short efforts. Take a longer spin between sets.",
      warm(600),repeat(6,30,120,15,50),easy(240),repeat(6,30,120,15,50),easy(240),repeat(6,30,120,15,50),cool(420)),
    entry("late-tempo","Late tempo","durability","Start with an hour of aerobic riding, then lift to tempo near the end.",
      warm(600,45,68),steady(3000,68),steady(900,84),cool(600)),
    entry("long-finish","Long ride with a fast finish","durability","Follow a long endurance block with two sustained tempo efforts.",
      warm(900,45,68),steady(4500,68),steady(720,85),easy(300),steady(720,86),cool(600)),
    jumbo("labecki-sprint","Coryn Labecki sprint session","sprint","Five 20-second accelerations at 250% FTP, each followed by 4:20 easy.",
      "coryn-labecki-sprint-workout",steady(300,55),ramp(300,60,80),easy(300,55),repeat(5,20,250,260,55),easy(420,55)),
    jumbo("vos-tt","Marianne Vos time-trial intervals","timeTrial","A ten-second jump precedes four four-minute efforts at 107% FTP.",
      "marianne-vos-tt-workout",steady(300,55),steady(180,75),easy(120,55),steady(180,85),easy(120,55),repeat(1,10,150,290,55),repeat(4,240,107,120,50),cool(360,50,40)),
    jumbo("van-aert-vo2","Wout van Aert VO₂ intervals","vo2","After three openers and a rising effort, complete two sets of three two-minute efforts at 120% FTP.",
      "wout-van-aert-vo2-max-training",warm(480,50,65),repeat(3,10,125,180,55),steady(240,85),steady(180,100),steady(60,115),easy(120,55),
      repeat(3,120,120,120,50),easy(120,55),repeat(3,120,120,120,50),cool(180,65,55)),
    jumbo("kuss-cadence","Sepp Kuss cadence efforts","cadence","Alternate seated 60 rpm efforts with 100 rpm lifts. Finish with two fast-leg ladders.",
      "sepp-kuss-cadence-efforts",warm(480,50,65),repeat(3,10,125,50,55),steady(240,85),steady(180,100),steady(60,115),easy(120,55),
      ...Array.from({length:4},()=>[steady(240,85,60),steady(60,100,100),easy(120,55)]).flat(),
      ...[100,110,120,100,110,120].map(rpm=>steady(60,80,rpm)),cool(180,65,50)),
    jumbo("team-endurance","Men’s team endurance session","endurance","Three short sprints lead into two ten-minute endurance blocks at 95 rpm.",
      "mens-team-workout",warm(540,50,65),ramp(180,94,100),easy(150,55),repeat(3,20,150,240,55),{...repeat(2,600,75,300,55),onCadence:95,offCadence:95},cool(150,55,50)),
    jumbo("team-recovery","Women’s team recovery ride","cadence","Alternate 40-second cadence steps with six-minute blocks at 70 rpm.",
      "womens-team-recovery-ride",warm(180,55,65),{...repeat(4,30,72,30,65),onCadence:105,offCadence:90},
      ...Array.from({length:2},()=>[...cadenceLadder(),...cadenceLadder(),...cadenceLadder(),steady(360,74,70)]).flat(),cool(120,65,55)),
    teamSession("moonen-progressive","Puck Moonen threshold progression","threshold",
      "Four five-minute blocks progressively trade tempo for threshold. Block times follow the event. Switchback estimates the FTP targets from its published zones.",
      "Lotto–Soudal Ladies","https://www.zwift.com/events/view/36607",
      [steady(300,50),steady(300,65),steady(300,80),easy(300,50),steady(900,83),easy(300,50),
        ...[1,2,3,4].flatMap(n=>[steady(n*60,101),steady((5-n)*60,89),...(n<4?[easy(180,50)]:[])]),cool(600,55,45)]),
    ...expandedCatalog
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
      const {activityId,date,focus,outcome,rating,reason,minutes,workSeconds,interval} = row || {};
      if (typeof activityId !== "string" || !activityId.trim() || activityId.length > 240 || ids.has(activityId) ||
          typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
          !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date ||
          !Object.hasOwn(reviewFocuses,focus) || !Object.hasOwn(outcomes,outcome) ||
          !Object.hasOwn(ratings,rating) || (reason && !Object.hasOwn(reasons,reason)) ||
          !integer(minutes,1,1440) || (workSeconds !== undefined && !integer(workSeconds,1,21600))) throw Error("Invalid ride review.");
      if (interval !== undefined && (!object(interval) || !workSeconds || !integer(interval.seconds,30,1800) ||
          !integer(interval.recovery,15,900) || !validPower(interval.power))) throw Error("Invalid reviewed interval.");
      ids.add(activityId);
      return {activityId,date,focus,outcome,rating,reason:reason || "",minutes,...(workSeconds ? {workSeconds} : {}),
        ...(interval ? {interval:{seconds:interval.seconds,recovery:interval.recovery,power:interval.power}} : {})};
    }).sort((a,b)=>a.date.localeCompare(b.date) || a.activityId.localeCompare(b.activityId));
  }

  const span=s=>s<60 ? s+" sec" : Math.floor(s/60)+" min"+(s%60 ? " "+s%60+" sec" : "");
  const age=days=>days===0 ? "today" : days===1 ? "1 day ago" : days+" days ago";
  const reviewWindow=42, repeatWindow=21, advanceWindow=14;
  function progression(rows,focus,asOf) {
    const recent = reviews(rows).filter(row => row.focus===focus && row.date<=asOf &&
      Date.parse(row.date)>=Date.parse(asOf)-reviewWindow*86400000 && (row.outcome==="completed" || (row.outcome==="shortened" && row.reason==="targets")) &&
      (focus==="endurance" || row.workSeconds) &&
      (!row.reason || row.reason==="targets"));
    const latest = recent.at(-1);
    if (!latest) return {direction:0, explanation:`No qualifying review in the last ${reviewWindow} days. Review a comparable ride to personalize the next one.`};
    const elapsed=row=>(Date.parse(asOf)-Date.parse(row.date))/86400000;
    const daysSince=elapsed(latest);
    const comfortable = row=>row.outcome==="completed" && !row.reason && ["easy","moderate"].includes(row.rating);
    const dose = row=>focus==="endurance" ? row.minutes : row.workSeconds;
    const comparable = row=>dose(row)>=dose(latest)*0.8 &&
      (!row.interval || !latest.interval || (Math.abs(row.interval.power-latest.interval.power)<=3 &&
        Math.abs(row.interval.seconds-latest.interval.seconds)<=latest.interval.seconds*0.25 &&
        Math.abs(row.interval.recovery-latest.interval.recovery)<=latest.interval.recovery*0.25));
    const prior = recent.slice(0,-1).findLast(row=>row.date!==latest.date && comparable(row) &&
      elapsed(row)<=repeatWindow);
    const direction = latest.reason==="targets" || latest.rating==="maximal" || daysSince>repeatWindow ? -1 :
      daysSince<=advanceWindow && comfortable(latest) && prior && comfortable(prior) ? 1 : 0;
    const volume=row=>focus==="endurance" ? row.minutes+" min" : span(row.workSeconds)+" of planned work";
    const describe=row=>`${volume(row)} (${ratings[row.rating]}, ${age(elapsed(row))})`;
    // The progress report can end on a historical date. Relative times are
    // reserved for live recommendations calculated as of today.
    const evidence=daysSince>repeatWindow ?
      `Your last comparable review was ${daysSince} days ago. After ${repeatWindow} days the plan eases back in.` :
      direction<0 ? `Your review ${age(daysSince)} flagged ${latest.reason==="targets"?"targets that felt too hard":"a maximal effort"} for ${volume(latest)}. This calls for less work.` :
      direction>0 ? `${describe(latest)} and ${describe(prior)} qualify for a step up. Both were easy or moderate within ${repeatWindow} days, the latest within ${advanceWindow}.` :
      `Keep a similar workload after ${describe(latest)}. An increase takes 2 comparable easy or moderate rides in ${repeatWindow} days, the latest within ${advanceWindow}.`;
    const explanation = daysSince>repeatWindow ? "It has been over three weeks since a comparable review. Resume with less work." :
      direction<0 ? "Your last comparable ride was too demanding. Start with less work." :
      direction>0 ? "Two recent comparable rides felt manageable. A small progression is available if time and recovery allow." :
      "Repeat a comparable dose. Two recent manageable rides can support a progression.";
    return {direction, latest, explanation, evidence};
  }

  // Generated sets change length and count. Catalog cues can describe a
  // different number of efforts, including after an automatic reduction.
  const generatedCues={
    tempo:"Keep the tempo efforts smooth and use the easier riding to settle your breathing.",
    sweetSpot:"Hold a steady effort just below threshold. Avoid surging at the start of each block.",
    threshold:"Pace the work evenly around FTP and spin easily during recovery.",
    overUnder:"Alternate above and below FTP. Keep pressure on the pedals through the lower target.",
    vo2:"Aim for consistent power on the hard efforts and use the easy riding to recover.",
    microbursts:"Alternate short bursts with brief recoveries. Use the longer break to reset between sets.",
    durability:"Start at an aerobic pace and lift to tempo near the end of the ride.",
    strengthEndurance:"Stay seated and maintain a controlled cadence during the low-cadence tempo efforts."
  };
  function coachingNote(w) {
    const focus=w.structure?.focus;
    if (w.structure?.templateId==="generated-"+focus && Object.hasOwn(generatedCues,focus) &&
        w.notes===catalog.find(row=>row.focus===focus)?.description) return generatedCues[focus];
    return w.notes || "";
  }
  function displayTitle(w) {
    const focus=w.structure?.focus;
    if (!focus || w.structure.templateId!=="generated-"+focus ||
        !w.title?.startsWith(focuses[focus]+" · ") || !/ · \d+ × \d+ (min|sec)$/.test(w.title)) return w.title;
    const sets=w.structure.steps.filter(step=>step.kind==="repeat");
    if (sets.length!==1) return w.title;
    const {count,onSeconds}=sets[0];
    return focuses[focus]+" · "+count+" × "+(onSeconds%60===0 ? onSeconds/60+" min" : onSeconds+" sec");
  }

  // The saved structure is available after a sync. Never infer the rider's
  // reviews, requested difficulty or available time from the resulting steps.
  function savedDecisionRows(base) {
    const raw=base?.structure;
    if (!raw || raw.templateId!=="generated-"+raw.focus) return [];
    let steps;
    try {steps=validateStructure(raw).steps;} catch {return [];}
    const total=duration(steps);
    if (Math.round(base.minutes*60)!==total) return [];
    const ends=duration(steps.filter(s=>s.kind==="warmup" || s.kind==="cooldown"));
    const sets=steps.filter(s=>s.kind==="repeat");
    const work=sets.reduce((n,s)=>n+s.count*s.onSeconds,0);
    const lower=duration(sets)-work;
    const remaining=total-ends-work-lower;
    const text=ends ? `The warm-up and cool-down take ${span(ends)} of ${span(total)}, leaving ${span(total-ends)}.` : `The session lasts ${span(total)}.`;
    const target=key=>sets.every(s=>s[key]===sets[0][key]) ? " at "+sets[0][key]+"% FTP" : "";
    const breakdown=sets.length ? ` The repeats use ${span(work)}${target("onPower")} and ${span(lower)}${target("offPower")}.`+
      (remaining ? ` Other blocks fill ${span(remaining)}.` : "") : "";
    return [["Time breakdown",text+breakdown]];
  }

  // The optional explanation lives only in the preview. Keep it alongside
  // the decisions so the numbers come from the same calculations as the ride.
  function generate({focus,minutes,effort=1,progress,decisionRows}) {
    if (!Object.hasOwn(focuses,focus) || !integer(minutes,15,360) || !integer(effort,0,2)) throw Error("Choose a focus and 15 to 360 minutes.");
    const catalogWorkout = catalog.find(row=>row.focus===focus);
    const total = minutes*60;
    const latest = progress?.latest;
    const direction = latest ? progress.direction : 0;
    const setting=["Easier","Standard","Harder"][effort];
    if (progress?.explanation && ["endurance","threshold","vo2"].includes(focus))
      decisionRows?.push(["Ride reviews",progress.evidence || progress.explanation]);
    if (["recovery","endurance"].includes(focus)) {
      const power = focus==="recovery" ? [45,50,55][effort] : [60,65,70][effort];
      const target = latest && latest.minutes + Math.round(latest.minutes *
        (direction>0?0.1:direction<0?-0.15:0));
      const length = focus==="endurance" && latest ?
        Math.min(minutes,Math.max(15,target-(effort===0?10:0)))*60 : total;
      if (decisionRows) {
        if (focus==="endurance" && latest) {
          const adjusted=target-(effort===0?10:0);
          const trend=direction>0 ? "Adding 10% to" : direction<0 ? "Taking 15% off" : "Repeating";
          const constraint=adjusted>minutes ? ` Only ${minutes} min are available.` : adjusted<15 ? " The minimum ride is 15 min." : "";
          decisionRows.push(["Ride length",`${trend} ${latest.minutes} min gives ${target} min.`+
            (effort===0 ? " Easier subtracts 10 min." : "")+constraint]);
        }
        decisionRows.push(["Steady effort",`${setting} ${focus} sets the target at ${power}% FTP. A 5 min warm-up and 5 min cool-down leave ${length/60-10} min at that target.`]);
      }
      return validateTemplate({id:"generated-"+focus,name:focuses[focus]+" ride",focus,
        description:"Keep the effort steady through the main block.",
        steps:[warm(300,40,power),steady(length-600,power),cool(300,power,40)]});
    }
    // These sessions use changes of cadence, interval length, or position that
    // cannot be represented by a single repeated work/recovery pair.
    if (["cadence","strengthEndurance","timeTrial","raceSim","openers","microbursts","durability"].includes(focus)) {
      const fitted=fitDuration(catalogWorkout,minutes);
      const adjustment=[-4,0,2][effort];
      for (const step of fitted.steps) {
        if (step.kind==="repeat") step.onPower+=adjustment;
        if (step.kind==="steady") step.power+=adjustment;
      }
      if (decisionRows) {
        const original=duration(catalogWorkout.steps);
        const fitting=original===total ? `The original ${minutes} min session fits your time.` :
          `The plan scales the ${span(original)} session to ${minutes} min and keeps the same sequence.`;
        const target=adjustment ? `${setting} shifts work targets by ${adjustment>0?"+":""}${adjustment} percentage points of FTP.` : "Standard keeps the original power targets.";
        decisionRows.push(["Workout fit",fitting+" "+target]);
      }
      return validateTemplate({...fitted,id:"generated-"+focus,description:generatedCues[focus] || fitted.description});
    }
    const protocols = {tempo:[480,83,120],sweetSpot:[480,90,180],threshold:[360,97,180],overUnder:[60,105,120,92],
      vo2:[180,112,180],anaerobic:[60,130,180],sprint:[15,165,165],climbing:[360,91,180]};
    const [work,power,recovery,under] = protocols[focus];
    const previous = latest?.interval;
    // Retain established interval format when it belongs to the requested zone.
    const keepFormat = previous && ((focus==="threshold" && previous.power>=92 && previous.power<=105) ||
      (focus==="vo2" && previous.power>=105 && previous.power<=125));
    const warmSeconds = Math.min(600, Math.floor(total/3));
    const coolSeconds = Math.min(300, Math.floor(total/5));
    const budget = total-warmSeconds-coolSeconds;
    const recoverySeconds = Math.min(keepFormat ? previous.recovery : recovery, Math.floor(budget/2));
    const workSeconds = latest?.workSeconds;
    const interval = keepFormat ? previous.seconds : work;
    const baseRepeats = workSeconds ? Math.max(1,Math.round(workSeconds/interval)) : focus==="sprint" ? 6 : 4;
    const taper = direction<0 || effort===0;
    const advance = direction>0 && effort!==0;
    const plannedRepeats = taper ? Math.max(1, baseRepeats-1) : workSeconds ? baseRepeats : baseRepeats+effort-1;
    const adjustedLength = workSeconds ? Math.min(interval,
      Math.floor(workSeconds*(taper?0.85:1)/plannedRepeats)) : interval;
    const bump = advance ? Math.min(60,Math.floor(adjustedLength*0.10)) : 0;
    const maxSegment = Math.max(1,budget-recoverySeconds);
    const segment = Math.min(maxSegment,Math.max(15,adjustedLength+bump));
    const maxRepeats = Math.max(1, Math.floor(budget/(segment+recoverySeconds)));
    const count = Math.min(12,maxRepeats,plannedRepeats);
    const targetPower = keepFormat ? previous.power : power;
    const filler = budget-count*(segment+recoverySeconds);
    if (decisionRows) {
      const source=workSeconds ? `${span(workSeconds)} of planned work ÷ ${span(interval)} per effort gives a starting count of ${baseRepeats}.` :
        `Standard ${focuses[focus]} starts at ${baseRepeats} × ${span(interval)} at ${power}% FTP.`;
      const change=taper ? ` ${effort===0?"Easier":"Your review"} sets a target of ${plannedRepeats} ${plannedRepeats===1?"repeat":"repeats"}${workSeconds?" using an 85% work budget":""}.` :
        advance ? ` Your reviews allow 10% longer efforts, up to 60 sec extra each (+${bump} sec).` :
        plannedRepeats>baseRepeats ? ` ${setting} adds one repeat.` : "";
      const preserved=keepFormat ? ` Your reviewed ${previous.power}% FTP falls within ${focus==="threshold"?"92–105":"105–125"}%, so the power stays the same.` : "";
      decisionRows.push(["Repeat choice",source+change+preserved]);
      const space=`${minutes} min − ${span(warmSeconds)} warm-up − ${span(coolSeconds)} cool-down = ${span(budget)}.`;
      const limit=count<plannedRepeats && maxRepeats>12 ? " The plan caps sets at 12 repeats." :
        count<plannedRepeats ? ` Only ${count} of ${plannedRepeats} repeats fit.` :
        segment<adjustedLength+bump ? " The effort is shortened to fit." : "";
      const fit=` ${count} × (${span(segment)} work + ${span(recoverySeconds)} at ${under || 53}% FTP) uses ${span(budget-filler)}${filler?", leaving "+span(filler)+" at 62% FTP":""}.`;
      decisionRows.push(["Time check",space+limit+fit]);
    }
    return validateTemplate({id:"generated-"+focus,name:focuses[focus]+" · "+count+" × "+(segment%60===0?segment/60+" min":segment+" sec"),
      focus,description:generatedCues[focus] || catalogWorkout.description,steps:[warm(warmSeconds),repeat(count,segment,targetPower,recoverySeconds,under || 53),
        ...(filler ? [steady(filler,62)] : []),cool(coolSeconds)]});
  }

  function request(input) {
    const value = String(input).toLowerCase().replace(/₂/g,"2");
    const hours = /(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/.exec(value);
    const time = /(\d+)\s*(?:minutes?|mins?|m)\b/.exec(value);
    const minutes = hours || time ? Math.round(Number(hours?.[1] || 0)*60 + Number(time?.[1] || 0)) : undefined;
    const patterns = {openers:/opener|primer/,microbursts:/micro[ -]?burst/,timeTrial:/time[ -]trial/,
      durability:/durability|fast finish/,strengthEndurance:/strength endurance|low[ -]cadence|torque/,
      cadence:/cadence/,raceSim:/race sim|criterium/,anaerobic:/anaerobic/,recovery:/recovery|easy|fresh|before.*group/,vo2:/vo2/,sweetSpot:/sweet spot/,
      overUnder:/over[ -]under/,threshold:/threshold/,tempo:/tempo/,endurance:/endurance|aerobic|zone 2/,
      sprint:/sprint/,climbing:/climb/};
    const focus = Object.keys(patterns).find(key=>patterns[key].test(value));
    if (minutes!==undefined && !integer(minutes,20,360)) throw Error("Choose 20 to 360 minutes.");
    if (!minutes && !focus) throw Error("Include a duration or workout focus, such as 45 minutes endurance.");
    return {minutes,focus};
  }

  function reviewedInterval(structure) {
    if (!structure || !["threshold","vo2"].includes(structure.focus)) return undefined;
    const min = structure.focus==="vo2" ? 105 : 92;
    const sets = structure.steps.filter(step=>step.kind==="repeat" && step.onPower>=min &&
      step.onSeconds>=30 && step.onSeconds<=1800 && step.offSeconds>=15 && step.offSeconds<=900);
    if (sets.length!==1) return undefined;
    const set = sets[0];
    return {seconds:set.onSeconds,recovery:set.offSeconds,power:set.onPower};
  }

  function shortenIntervals(input,minutes,sizing) {
    const template = validateTemplate(input);
    const target = Math.round(minutes*60);
    let excess = duration(template.steps)-target;
    if (excess<=0) return template;
    const repeats = template.steps.filter(step=>step.kind==="repeat");
    if (!repeats.length) return null;
    // Cut easy filler first, then whole repeats. Keep the power, work, and
    // recovery of each retained repeat intact, as well as the warm-up/cool-down.
    for (const step of template.steps) {
      if (step.kind!=="steady" || step.power>70) continue;
      const cut = Math.min(excess,step.seconds);
      step.seconds-=cut;
      excess-=cut;
    }
    const shortfall=excess;
    let removed=0;
    while (excess>0) {
      const set = repeats.filter(step=>step.count>1).sort((a,b)=>b.count-a.count)[0];
      if (!set) return null;
      set.count--;
      removed++;
      excess-=set.onSeconds+set.offSeconds;
    }
    const steps=template.steps.filter(step=>step.kind==="repeat" || step.seconds!==0);
    if (excess<0) steps.splice(Math.max(0,steps.length-1),0,steady(-excess,55));
    const result=validateTemplate({...template,steps});
    if (sizing) sizing.intervalFit={shortfall,removed,added:-excess};
    return result;
  }

  function intervalWork(structure) {
    if (!structure || !["threshold","vo2"].includes(structure.focus)) return undefined;
    const min = structure.focus==="vo2" ? 105 : 92;
    return blocks(structure).filter(step=>Math.min(step.from,step.to)>=min).reduce((sum,step)=>sum+step.seconds,0) || undefined;
  }

  return {reviewFocuses,outcomes,ratings,reasons,reviews,progression,generate,request,intervalWork,reviewedInterval,shortenIntervals,focuses,zones,catalog,sourceFor:id=>sources.get(id),validateTemplate,validateStructure,validateSteps,blocks,metrics,prescription,fitDuration,resizeDuration,durationLimits,
    library,matchesSearch,newId,copyTemplate,saveTemplate,removeTemplate,toggleFavorite,coachingNote,displayTitle,savedDecisionRows};
});
