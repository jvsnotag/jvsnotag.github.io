/* Post-ride report. Calculations stay in memory for the open activity. */
(function(root,factory) {
  if (typeof module==="object" && module.exports) module.exports=factory(require("./ride-analysis.js"),require("./ride-profile.js"));
  else root.RideReport=factory(root.RideAnalysis,root.RideProfile);
})(globalThis,function(analysis,profile) {
  "use strict";
  const positive=v=>Number.isFinite(v) && v>0;
  const first=(...values)=>values.find(v=>Number.isFinite(v) && v>=0);
  const scale=(v,factor)=>Number.isFinite(v) ? v*factor : undefined;
  const esc=value=>String(value).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const formats=[0,1,2].map(maximumFractionDigits=>new Intl.NumberFormat("en-US",{maximumFractionDigits}));
  const format=(n,unit,digits=0)=>Number.isFinite(n)?formats[digits].format(n)+(unit?" "+unit:""):null;
  const {elapsed}=profile;
  const cycling=row=>/ride|cycl|bik|bmx|mtb/i.test(row.sport || row.activityType || "");
  const featured=[5,60,300,1200,3600,7200];

  // Compare like durations only. Use stored prior results without requesting any other ride.
  function priorBests(row,activities) {
    const best=new Map(),day=Date.parse(row.date),ids=new Set([row.id,...(row.aliases || [])].filter(Boolean));
    if (!cycling(row) || !Number.isFinite(day)) return best;
    for (const other of activities) {
      if (!other.powerPeaks || !cycling(other) || [other.id,...(other.aliases || [])].some(id=>ids.has(id))) continue;
      const date=Date.parse(other.date);
      if (!(date>=day-365*86400000 && date<day)) continue;
      for (const [key,v] of Object.entries(other.powerPeaks)) {
        const seconds=Number(key);
        if (positive(v) && v<65535 && v>(best.get(seconds) || 0) &&
            (!positive(other.minutes) || seconds<=other.minutes*60+1)) best.set(seconds,v);
      }
    }
    return best;
  }
  function report(row,detail,models,context={}) {
    const a={...row};
    for (const [key,value] of Object.entries(detail || {})) if (value!=null) a[key]=value;
    const parts=Object.fromEntries(models.map(m=>[m.kind,m.parts]));
    const power=analysis.sensorStats(parts.watts),hr=analysis.sensorStats(parts.heartrate),cad=analysis.sensorStats(parts.cadence);
    const speed=analysis.sensorStats(analysis.segments(a.streams,"velocity_smooth"));
    const {maxPower,efforts}=analysis.sessionEfforts(row,detail,parts.watts);
    const avgPower=first(a.avgPower,a.avgWatts,power.mean);
    const weight=[a.weightKg,context.weightKg].find(positive);
    const moving=first(a.movingSeconds,scale(a.movingMinutes,60));
    const duration=[a.timerSeconds,a.minutes*60,moving,a.elapsedSeconds,models[0]?.end].find(positive);
    const speedSeconds=moving??duration;
    const avgSpeed=first(scale(a.speed,3.6),positive(speedSeconds)?scale(a.km,3600/speedSeconds):null,speed.mean);
    const maxSpeed=first(scale(a.maxSpeed,3.6),speed.max);
    const ftp=[a.ftp,(avgPower!=null || first(a.np)!=null || efforts.length)?context.ftp:null].find(positive);
    const intensity=first(a.intensityFactor,a.ifactor,first(a.np)/ftp);
    const top=[],stats=[];
    function add(label,value,main=false) {
      if (value) (main?top:stats).push([label,value]);
    }
    if (duration) add("Duration",elapsed(duration),true);
    add("Distance",format(first(a.km)/1.609344,"mi",1),true);
    add("Average power",format(avgPower,"W"),true);
    add("Max power",format(maxPower,"W"),true);
    add("Avg heart rate",format([a.avgHR,hr.mean].find(positive),"bpm"),top.length<4);
    add("Max heart rate",format([a.maxHR,hr.max].find(positive),"bpm"),top.length<4);
    add("Avg cadence",format(first(a.cadence,cad.mean),"rpm"));
    add("Max cadence",format(first(a.maxCadence,cad.max),"rpm"));
    add("Avg speed",format(avgSpeed/1.609344,"mph",1));
    add("Max speed",format(maxSpeed/1.609344,"mph",1));
    add("Elevation gain",format(first(a.ascent)/.3048,"ft"));
    add("Calories",format(a.kcal,"kcal"));
    add("Normalized power",format(a.np,"W"));
    add("Avg power per kg",format(avgPower/weight,"W/kg",2));
    add(a.ftp>0?"Ride FTP":"Current FTP",format(ftp,"W"));
    add("Intensity factor",format(intensity,"",2));
    add(/estimat|reconstruct/i.test(a.tssSource || "")?"Est. training stress":"Training stress",format(a.tss,"TSS",1));
    add(Number.isFinite(a.workKj)?"Mechanical work":"Sampled work",format(first(a.workKj,power.total/1000),"kJ",1));
    if (moving!=null) add("Moving time",elapsed(moving));
    if (positive(a.elapsedSeconds) && Math.round(a.elapsedSeconds)!==Math.round(duration)) add("Elapsed time",elapsed(a.elapsedSeconds));
    if (power.seconds && ftp) add(a.ftp>0?"Above ride FTP":"Above current FTP",elapsed(parts.watts.reduce((t,p)=>t+(p.v>ftp?p.b-p.a:0),0)));
    const zones=[];
    for (const [name,key] of [["watts","powerZoneSeconds"],["heartrate","hrZoneSeconds"]]) {
      let seconds=[detail?.[key],row[key]].find(values=>profile.distribution({[key]:values}));
      if (!seconds && parts[name]) seconds=analysis.timeInZones(parts[name],analysis.zoneCaps(name,a,{ftp}));
      if (seconds) {
        const html=profile.summary({[key]:seconds});
        if (html) zones.push(html);
      }
    }
    const prior=priorBests(row,context.activities || []);
    if (!efforts.some(e=>prior.has(e.seconds))) prior.clear();
    return {top,stats,zones,weight,efforts,parts,prior,source:a.tssSource};
  }

  function readings(pairs,cls) {
    if (!pairs.length) return "";
    return '<dl class="'+cls+'">'+pairs.map(([key,value])=>'<div><dt>'+esc(key)+'</dt> <dd>'+esc(value)+'</dd></div>').join("")+'</dl>';
  }
  function effortMarkup(e,weight,prior,largest,compact=false) {
    const interactive=Number.isFinite(e.start);
    const tag=interactive?"button":"div";
    const seconds=elapsed(e.seconds), watts=format(e.watts,"W");
    const extra=interactive?' type="button" data-effort="'+e.seconds+'" aria-pressed="false" aria-label="Show best '+seconds+
      ', '+watts+' average, starting at '+elapsed(e.start)+'"':"";
    const mark=prior.get(e.seconds);
    const relative=weight?'<small>'+format(e.watts/weight,"W/kg",2)+'</small>':"";
    const bar='<i aria-hidden="true" style="--share:'+Math.min(100,100*e.watts/Math.max(1,largest)).toFixed(2)+'%"></i>';
    const detail='<span class="effort-result"><strong>'+watts+'</strong> '+relative+'</span>';
    const time=interactive?elapsed(e.start):"Summary";
    return '<'+tag+' class="'+(compact?'effort-tile':'effort-row')+'"'+extra+'><span>'+seconds+'</span> '+detail+
      (compact?bar:bar+'<span>'+(mark?format(mark,"W"):"—")+'</span> <span>'+time+'</span>')+'</'+tag+'>';
  }
  function effortList(r) {
    if (!r.efforts.length) return "";
    const largest=r.efforts.reduce((n,e)=>Math.max(n,e.watts),0);
    const timed=r.efforts.some(e=>Number.isFinite(e.start));
    let picks=r.efforts.filter(e=>featured.includes(e.seconds));
    if (picks.length<3) {
      const extra=r.efforts.filter(e=>!picks.includes(e)).slice(0,6-picks.length);
      picks=picks.concat(extra).sort((a,b)=>a.seconds-b.seconds);
    }
    const list=(efforts,compact)=>efforts.map(e=>effortMarkup(e,r.weight,r.prior,largest,compact)).join("");
    return '<section class="ride-efforts"><h3>Best average power</h3>'+
      '<p>Your highest average for each duration on this ride.'+(timed?' Select an effort to see it on the chart.':'')+'</p>'+
      '<div class="effort-tiles">'+list(picks,true)+'</div>'+
      '<details class="effort-all"><summary>All durations ('+r.efforts.length+')</summary>'+
      (timed?'<form class="effort-custom"><label>Custom duration in seconds<input type="number" name="seconds" inputmode="numeric" step="1" min="1" max="604800" required placeholder="e.g. 45"></label>'+
        '<button class="button" type="submit">Find best</button><output role="status"></output></form>':"")+
      '<div class="effort-list'+(r.prior.size?'':' no-prior')+'"><div class="effort-row effort-head"><span>Duration</span><span>This ride</span><i></i><span>Prior best</span><span>Start time</span></div>'+
      list(r.efforts,false)+'</div><p>Start times are measured from the start of the ride.'+
      (r.prior.size?' Prior best uses saved power records from the preceding 365 days.':'')+
      (r.weight?' W/kg uses your ride weight or the most recent weight in the 30 days leading up to it.':'')+
      (r.efforts.some(e=>e.start===null)?' Summary values have no recorded start time.':'')+'</p></details></section>';
  }

  function mount(root,row,detail,models,context={},loading=false) {
    const r=report(row,detail,models,context);
    const status=loading?'<p class="muted" role="status">Loading ride recording…</p>':"";
    const fallback=profile.summary(row,detail) || (!loading && !r.efforts.length?
      '<p class="muted">No sensor timeline is available. Choose Analyze activity to open a recording file.</p>':"");
    const zones=models.length?r.zones:r.zones.slice(1);
    const prevOpen=root.querySelector(".effort-all")?.open;
    root.innerHTML=readings(r.top,"report-top")+'<div class="report-graph">'+(models.length?"":fallback)+'</div>'+status+effortList(r)+
      (r.stats.length?'<section class="report-details"><h3>Ride stats</h3>'+readings(r.stats,"report-stats")+
        (r.source?'<p>Training stress source · '+esc(r.source)+'</p>':"")+'</section>':"")+
      (zones.length?'<details class="report-zones"><summary>Time in zones</summary>'+zones.join("")+'</details>':"");
    if (prevOpen && root.querySelector(".effort-all")) root.querySelector(".effort-all").open=true;
    if (!models.length) return;
    const select=seconds=>root.querySelectorAll("[data-effort]").forEach(button=>{
      button.setAttribute("aria-pressed",String(Number(button.dataset.effort)===seconds));
    });
    const highlight=profile.mount(root.querySelector(".report-graph"),models,()=>select(null));
    const form=root.querySelector(".effort-custom");
    for (const button of root.querySelectorAll("[data-effort]")) button.onclick=()=>{
      if (form) form.querySelector("output").textContent="";
      const e=r.efforts.find(e=>e.seconds===Number(button.dataset.effort));
      const clear=button.getAttribute("aria-pressed")==="true";
      select(clear?null:e.seconds);
      highlight(clear?null:e);
    };
    if (form) form.onsubmit=event=>{
      event.preventDefault();
      const seconds=form.elements.seconds.valueAsNumber;
      const e=analysis.sessionEfforts(row,detail,r.parts.watts,[seconds]).efforts[0];
      form.querySelector("output").textContent=e?"Best "+elapsed(seconds)+" average · "+format(e.watts,"W")+
        (r.weight?" · "+format(e.watts/r.weight,"W/kg",2):""):"No uninterrupted power data for that duration.";
      select(e?.seconds);
      highlight(Number.isFinite(e?.start)?e:null);
    };
  }
  return {report,effortList,mount};
});
