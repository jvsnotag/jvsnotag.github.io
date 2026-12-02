/* Signed-in report views. Filters contain display preferences only. */
(() => {
  "use strict";
  const P = window.RidePerformance;
  const ranges = [[28,"4 weeks"],[182,"6 months"],[365,"1 year"],[0,"All time"]];
  const preferences = {power:0, reports:28, health:28, unit:"W", metric:"minutes"};
  const guide = "https://support.trainerroad.com/hc/trainerroad-support/articles/33888909138459-power-rankings-and-rider-types-explained";
  const dateText = d => new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",year:"numeric",timeZone:"UTC"}).format(P.stamp(d));
  const fmt = (v,d=0) => v.toLocaleString("en-US",{maximumFractionDigits:d});
  const esc = value => String(value ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
  const panel = (title,body) => '<section class="sl-box rp-card"><h2>'+esc(title)+'</h2>'+body+'</section>';
  const empty = message => '<p class="rp-empty">'+esc(message)+'</p>';
  const options = (items,value) => items.map(([id,label])=>'<option value="'+esc(id)+'"'+(id===value?' selected':'')+'>'+esc(label)+'</option>').join("");
  function rangePicker(key) {
    return '<label class="rp-control">Period <select data-range="'+key+'">'+options(ranges,preferences[key])+'</select></label>';
  }
  function bindRange(root, key, redraw) {
    const select=root.querySelector('[data-range="'+key+'"]');
    select.onchange=()=>{preferences[key]=Number(select.value);redraw();root.querySelector('[data-range="'+key+'"]').focus();};
  }
  function graph(series, {name,unit,xMin,xMax,xTicks,zero=false,gap=Infinity,decimals=0}) {
    const points = series.flatMap(s=>s.points);
    if (!points.length) return empty("No recorded values in this period.");
    const width=580, left=58, right=552, top=20, bottom=177;
    let min=Infinity,max=-Infinity;
    for (const p of points) {min=Math.min(min,p.y);max=Math.max(max,p.y);}
    const pad=Math.max((max-min)*.08,decimals ? .1 : 1);
    const lo=zero?0:Math.max(0,min-pad), hi=max+pad;
    const X=x=>xMin===xMax ? (left+right)/2 : left+(x-xMin)/(xMax-xMin)*(right-left);
    const Y=y=>bottom-(y-lo)/(hi-lo)*(bottom-top);
    const grid=[0,.5,1].map(t=>{
      const y=lo+t*(hi-lo);
      return '<line x1="'+left+'" x2="'+right+'" y1="'+Y(y)+'" y2="'+Y(y)+'"/><text text-anchor="end" x="'+(left-8)+'" y="'+(Y(y)+4)+'">'+fmt(y,decimals)+'</text>';
    }).join("");
    const xLabels=xTicks.map(([x,s],i)=>'<text x="'+X(x)+'" y="201" text-anchor="'+(xTicks.length===1?'middle':i===0?'start':i===xTicks.length-1?'end':'middle')+'">'+esc(s)+'</text>').join("");
    const plots=series.map((s,i)=>{
      const path=s.points.map((p,j)=>(!j || p.x - s.points[j-1].x > gap || p.break ? "M":"L")+X(p.x).toFixed(2)+" "+Y(p.y).toFixed(2)).join(" ");
      return '<g class="rp-series rp-s'+i+'"><path d="'+path+'"/>'+s.points.map(p=>'<circle cx="'+X(p.x)+'" cy="'+Y(p.y)+'" r="'+(s.points.length>80?2:3.8)+'"><title>'+esc(p.tip)+'</title></circle>').join("")+'</g>';
    }).join("");
    return '<figure class="rp-plot"><figcaption>'+esc(unit)+'</figcaption><svg viewBox="0 0 '+width+' 210" role="img" aria-label="'+esc(name+' in '+unit)+'"><g class="rp-grid">'+grid+xLabels+'</g>'+plots+'</svg>'+
      (series.length>1?'<div class="rp-legend">'+series.map((s,i)=>'<span class="rp-l'+i+'">'+esc(s.name)+'</span>').join("")+'</div>':'')+'</figure>';
  }
  const firstDay = (rows,today,days) => days ? P.offset(today,1-days) : rows.reduce((a,r)=>r.date<a?r.date:a,today);
  function trend(rows,today,days,measure,title,unit,decimals=0) {
    const start=firstDay(rows,today,days);
    const points=rows.map(row=>({x:P.stamp(row.date),y:measure(row),date:row.date})).filter(p=>Number.isFinite(p.y)).sort((a,b)=>a.x-b.x);
    for (const p of points) p.tip=dateText(p.date)+" · "+fmt(p.y,decimals)+" "+unit;
    const ticks=start===today ? [[P.stamp(today),dateText(today)]] : [[P.stamp(start),dateText(start)],[P.stamp(today),dateText(today)]];
    return graph([{points}],{name:title,unit,xMin:P.stamp(start),xMax:P.stamp(today),xTicks:ticks,gap:P.dayMs,decimals});
  }
  function healthTrends(root,wellness,api) {
    const draw=()=>{
      const days=preferences.health, rows=P.periodRows(wellness,api.today,days);
      root.innerHTML='<div class="rp-section-head"><h2>Recovery trends</h2>'+rangePicker("health")+'</div><div class="rp-health-grid">'+
        [["Sleep duration","sleepMinutes","hours",60,1],["Resting heart rate","restingHR","bpm",1,0],["Overnight HRV","hrv","ms",1,0]].map(([title,key,unit,scale,d])=>{
          const readings=rows.filter(r=>P.positive(r[key]));
          return panel(title,trend(readings,api.today,days,r=>r[key]/scale,title,unit,d)+'<p class="rp-caption">'+readings.length+' recorded days</p>');
        }).join("")+'</div>';
      bindRange(root,"health",draw);
    };
    draw();
  }

  function powerPoints(records, decimals, unit) {
    const points=[];
    for (let index=0;index<P.durations.length;index++) {
      const sec=P.durations[index], r=records[sec];
      if (r) points.push({x:Math.log(sec),y:r.value,break:index>0 && !records[P.durations[index-1]],
        tip:P.label(sec)+" · "+fmt(r.value,decimals)+" "+unit+" · "+dateText(r.date)});
    }
    return points;
  }
  function recordLink(r) {
    const id=/^garmin-(\d+)$/.exec(r.id);
    return id ? '<a href="https://connect.garmin.com/app/activity/'+id[1]+'" target="_blank" rel="noopener noreferrer">'+esc(dateText(r.date))+'</a>' :
      '<button class="rp-link" data-activity="'+esc(r.id)+'">'+esc(dateText(r.date))+'</button>';
  }
  function typeGuide(api) {
    return '<details class="sl-box rp-card rp-guide"><summary>Explore all six rider types</summary><div class="rp-guide-grid">'+
      Object.entries(P.profiles).map(([name,p])=>'<article><h3>'+api.icon(p.icon)+esc(name)+'</h3><p>'+esc(p.description)+'</p><small>'+esc(p.pros.join(" · "))+'</small></article>').join("")+
      '</div><p><a href="'+guide+'" target="_blank" rel="noopener noreferrer">TrainerRoad rider type guide</a></p></details>';
  }
  function power(root,rides,wellness,reports,api) {
    const all=P.periodRows(rides,api.today,0);
    const allW=P.powerCurve(all,wellness), allKg=P.powerCurve(all,wellness,"W/kg");
    const draw=()=>{
      const days=preferences.power, unit=preferences.unit, decimals=unit==="W"?0:2;
      const rows=P.periodRows(all,api.today,days), w=days?P.powerCurve(rows,wellness):allW, kg=days?P.powerCurve(rows,wellness,"W/kg"):allKg;
      const profile=P.profileFor(w,kg), type=P.profiles[profile.type];
      const allCurve=unit==="W"?allW:allKg, selected=unit==="W"?w:kg;
      const series=days?[{name:"All time",points:powerPoints(allCurve,decimals,unit)},{name:"Selected period",points:powerPoints(selected,decimals,unit)}]:
        [{name:"All time",points:powerPoints(selected,decimals,unit)}];
      const curve=graph(series,{name:"Best average cycling power by duration",unit,xMin:0,xMax:Math.log(18000),zero:true,decimals,
        xTicks:[1,10,60,300,3600,18000].map(s=>[Math.log(s),P.label(s)])});
      const strengths=profile.strengths.map(s=>'<div class="rp-strength"><span>'+esc(s.name)+'</span><meter min="0" max="'+Math.max(150,...profile.strengths.map(v=>v.index))+'" value="'+s.index+'">'+s.index+'</meter><strong>'+s.index+'</strong></div>').join("");
      const rowsWithPeaks=rows.filter(r=>P.durations.some(s=>P.positive(r.powerPeaks?.[s])));
      const recordTable=P.durations.map(s=>{
        const r=allW[s];
        return '<tr><th scope="row">'+P.label(s)+'</th><td>'+(r?fmt(r.watts):'—')+'</td><td>'+(r?.wkg?fmt(r.wkg,2):'—')+'</td><td>'+(r?recordLink(r):'—')+'</td></tr>';
      }).join("");
      root.innerHTML='<div class="sl-page"><div class="rp-toolbar">'+rangePicker("power")+'<label class="rp-control">Curve units <select data-units>'+options([["W","Watts"],["W/kg","Watts/kg"]],unit)+'</select></label></div>'+
        '<div class="rp-two"><article class="sl-box rp-card rp-hero"><span class="rp-kicker">Rider phenotype</span><h2>'+api.icon(type?.icon || "bike")+esc(profile.type || "More efforts needed")+'</h2><p>'+esc(type?.description || profile.reason)+'</p>'+
        (type?'<dl class="rp-facts"><dt>Suited terrain</dt><dd>'+esc(type.terrain)+'</dd><dt>Pro rider parallels</dt><dd>'+esc(type.pros.join(" · "))+'</dd></dl>':'')+
        '<small>'+rowsWithPeaks.length+' rides with timed power in this period</small></article>'+
        panel("Power strengths",strengths?strengths+'<p class="rp-caption">Index 100 marks the middle of your own duration-adjusted efforts.</p>':empty("Strength indices appear once your curve covers sprint through sustained power."))+'</div>'+
        panel("Power curve",curve+'<p class="rp-caption">Best recorded average at each duration. The time axis uses a logarithmic scale.'+(unit==="W/kg"?' Each effort uses a weigh-in from the preceding 30 days, including the ride date.':'')+'</p>')+
        panel("All-time power records",'<div class="sl-scroll"><table class="sl-table"><thead><tr><th>Duration</th><th>Watts</th><th>W/kg at watt PR</th><th>Source ride</th></tr></thead><tbody>'+recordTable+'</tbody></table></div>')+
        '<details class="sl-box rp-card"><summary>How Switchback estimates your profile</summary><p>Only timed cycling peaks enter the curve. Switchback divides 5 sec, 1 min, 5 min, 20 min, 1 hr and 2 hr watts by 3.5, 1.7, 1.18, 1, 0.91 and 0.80 respectively, then indexes them to your median. These are Switchback reference ratios. The indices measure the shape of your own curve.</p><p>Sprint, surge, sustained and two-hour indices suggest specialties. The climbing estimate also uses measured 5 min and 20 min W/kg against model anchors of 4.8 and 4.0. A leading score below 110 or a lead under three points gives All-Rounder. Pro parallels describe racing style. TrainerRoad athlete percentiles are unavailable here.</p>'+
        '<p>'+esc(reports.demo?'You are viewing synthetic demo rides.':reports.complete?'Garmin history scan complete.':'Garmin records appear as account sync scans available history.')+' Rides with only average or normalized power contribute to Cycling Reports.</p></details>'+typeGuide(api)+'</div>';
      bindRange(root,"power",draw);
      root.querySelector('[data-units]').onchange=event=>{preferences.unit=event.target.value;draw();root.querySelector('[data-units]').focus();};
    };
    draw();
  }

  // Daily totals, peaks and duration-weighted means keep their original units.
  const metrics = [
    ["count","Activities","rides","sum",()=>1],["minutes","Activity time","hours","sum",r=>r.minutes/60],
    ["km","Total distance","mi","sum",r=>r.km*.621371],["ascent","Total ascent","ft","sum",r=>r.ascent*3.28084],
    ["kcal","Activity calories","kcal","sum",r=>r.kcal],["cadence","Average bike cadence","rpm","mean",r=>r.cadence],
    ["avgHR","Average heart rate","bpm","mean",r=>r.avgHR],["avgPower","Average power","W","mean",r=>r.avgPower],
    ["speed","Average speed","mph","mean",r=>r.speed*2.23694],["maxHR","Max heart rate","bpm","max",r=>r.maxHR],
    ["maxSpeed","Max speed","mph","max",r=>r.maxSpeed*2.23694],["p20","Max 20 min average power","W","max",r=>r.powerPeaks?.[1200]],
    ["np","Normalized power","W","max",r=>r.np],["trainingEffect","Aerobic training effect","0–5","max",r=>r.trainingEffect],
    ["anaerobicEffect","Anaerobic training effect","0–5","max",r=>r.anaerobicEffect],["tss","Training stress","TSS","sum",r=>r.tss],
    ["intensityFactor","Intensity factor","IF","max",r=>r.intensityFactor],
    ["ftp","Recorded FTP","W","latest",r=>r.ftp],["vo2","Cycling VO₂ max","ml/kg/min","latest",r=>r.vo2]
  ];
  function dailyMetric(rows,metric) {
    const [, , , mode,get]=metric, groups=new Map();
    for (const r of rows) {
      const value=get(r);
      if (!Number.isFinite(value) || value<0 || (mode==="mean" && !P.positive(r.minutes))) continue;
      const day=groups.get(r.date) || {date:r.date,sum:0,denom:0,n:0,max:-Infinity};
      const factor=mode==="mean"?r.minutes:1;
      day.sum+=value*factor; day.denom+=factor; day.n++; day.max=Math.max(day.max,value);
      day.last=value;
      groups.set(r.date,day);
    }
    return [...groups.values()].sort((a,b)=>a.date.localeCompare(b.date)).map(d=>({...d,
      value:mode==="sum"?d.sum:mode==="mean"?d.sum/d.denom:mode==="latest"?d.last:d.max}));
  }
  const badge=(name,value,unit="")=>'<div class="rp-stat"><span>'+esc(name)+'</span><strong>'+esc(value)+' <small>'+esc(unit)+'</small></strong></div>';
  function cyclingReports(root,rides,wellness,api,state) {
    const draw=()=>{
      const days=preferences.reports, rows=P.periodRows(rides,api.today,days);
      const metric=metrics.find(m=>m[0]===preferences.metric);
      let metricRows=rows;
      if (metric[0]==="vo2") metricRows=[...rows,...P.periodRows(wellness,api.today,days).filter(r=>P.positive(r.vo2))];
      const series=dailyMetric(metricRows,metric), d=metric[0]==="intensityFactor"?2:1;
      const subtitle={sum:"Daily total",mean:"Ride-duration-weighted daily average",max:"Highest recorded value per day",latest:"Latest recorded reading per day"}[metric[3]];
      const total=(key,factor=1)=>{const entries=rows.filter(r=>Number.isFinite(r[key]));return entries.length?fmt(entries.reduce((t,r)=>t+r[key]*factor,0),1):"—";};
      root.innerHTML='<div class="sl-page"><div class="rp-toolbar">'+rangePicker("reports")+'</div>'+
        '<div class="rp-stats">'+badge("Cycling activities",rows.length)+badge("Ride time",total("minutes",1/60),"h")+badge("Distance",total("km",.621371),"mi")+badge("Working FTP",state.settings.ftp||"—","W")+'</div>'+
        panel("Cycling trends",'<div class="rp-toolbar"><label class="rp-control">Metric <select data-metric>'+options(metrics.map(m=>[m[0],m[1]]),metric[0])+'</select></label></div><p class="rp-caption">'+esc(subtitle)+' · '+series.length+' recorded days</p>'+
          trend(series,api.today,days,r=>r.value,metric[1],metric[2],d)+
          (series.length?'<details><summary>Daily values</summary><div class="rp-scroll"><table class="sl-table"><thead><tr><th>Date</th><th>'+esc(metric[1])+'</th></tr></thead><tbody>'+series.slice().reverse().map(r=>'<tr><td>'+dateText(r.date)+'</td><td>'+fmt(r.value,d)+' '+esc(metric[2])+'</td></tr>').join("")+'</tbody></table></div></details>':''))+
        panel("Related reports",'<div class="rp-related"><button class="button" data-nav="power">Cycling ability &amp; power curve</button><button class="button" data-nav="readiness">Training status &amp; HRV baseline</button><button class="button" data-nav="activities">Activity log</button></div>')+'</div>';
      bindRange(root,"reports",draw);
      root.querySelector('[data-metric]').onchange=e=>{preferences.metric=e.target.value;draw();root.querySelector('[data-metric]').focus();};
    };
    draw();
  }

  const levelNames={normal:"Follow the plan",reduce:"Shorten the session",easy:"Keep it easy",rest:"Rest"};
  function difficulty(w) {
    if (w.type==="rest" || !w.minutes) return "Rest";
    const intensity=w.ifactor || (w.tss>0 && Math.sqrt(w.tss/(w.minutes/60*100)));
    if (!intensity) return "Unrated";
    const stress=w.tss ?? w.minutes/60*100*intensity**2;
    if (intensity>=1.05 || stress>=250) return "Maximal";
    if (intensity>=.95 || stress>=150) return "Very hard";
    if (intensity>=.82 || stress>=95) return "Hard";
    return intensity>=.68 || stress>=55 ? "Moderate" : "Easy";
  }
  function readiness(root,state,api) {
    const today=api.today;
    const forecast=api.replan(state.workouts);
    const signal=forecast.days[today];
    const signals=window.RideAdaptive.wellnessSignals(state.wellness,today);
    const recent=P.periodRows(state.activities,today,28);
    const evaluable=signals.filter(s=>s.value && s.baseline);
    const enabled=state.settings.adaptive?.fatigueDetection!==false;
    const hasLoad=recent.some(r=>P.positive(r.minutes) || P.positive(r.tss));
    const hasRecent=recent.some(r=>r.date>=P.offset(today,-7));
    const usable=hasRecent || evaluable.length>=2 || (hasLoad && signal.level!=="normal");
    const assessment=!enabled?"Fatigue detection is off":!usable?"Insufficient recent data":levelNames[signal.level];
    const explanation=!enabled?"Enable fatigue detection in Smart training to see the planner’s recommendation.":!usable?
      "A recent activity or two recovery readings with personal baselines are needed to assess today.":signal.reason;
    const formatSignal=(s,v)=>v==null?"—":s.key==="sleepMinutes"?api.duration(v):fmt(v,1)+(s.key==="hrv"?" ms":" bpm");
    const factors=signals.map(s=>'<article class="rp-factor"><h3>'+esc({hrv:"Overnight HRV",sleepMinutes:"Sleep duration",restingHR:"Resting heart rate"}[s.key])+'</h3><strong>'+esc(formatSignal(s,s.value))+'</strong><p>'+
      esc(!s.value?"No reading today":!s.baseline?"Building baseline":s.flag?"Outside usual range":"Within model range")+'</p><small>'+esc(s.baseline?'28-day baseline '+formatSignal(s,s.baseline)+' · '+s.days+' readings':s.days+' of 7 readings needed for baseline')+'</small></article>').join("");
    const limit=P.offset(today,6), matches=window.RideAdaptive.matchPlannedRides(state.workouts,state.activities);
    const planned=forecast.workouts.filter(w=>w.date>=today && w.date<=limit && w.followUp?.choice!=="replace" && !w.done && !matches.has(w.id))
      .sort((a,b)=>a.date.localeCompare(b.date)||(a.plannedRide?.startTime||"").localeCompare(b.plannedRide?.startTime||""));
    const loadRows=P.periodRows(state.activities,today,28);
    const loadByDate=new Map();
    for(const r of loadRows) loadByDate.set(r.date,(loadByDate.get(r.date)||0)+window.RideAdaptive.activityLoad(r,state.settings.ftp));
    const loadSeries=[...loadByDate].map(([date,value])=>({date,value}));
    const forecastList=planned.map(w=>{
      const level=forecast.days[w.date], note=w.adaptive?.reason || (enabled && level?.level!=="normal"?level?.reason:"");
      return '<li><div><small>'+dateText(w.date)+(w.plannedRide?' · '+esc(w.plannedRide.startTime)+' ET':'')+'</small><button class="rp-link" data-workout="'+esc(w.id)+'">'+esc(w.title)+'</button>'+
        (w.adaptive?'<small>Adapted from '+esc(w.adaptive.base.title)+' · '+esc(api.duration(w.adaptive.base.minutes))+'</small>':'')+(note?'<p>'+esc(note)+'</p>':'')+'</div>'+
        '<div><strong>'+esc(difficulty(w))+'</strong><small>'+esc(api.duration(w.minutes))+'</small></div></li>';
    }).join("");
    root.innerHTML='<div class="sl-page"><div class="rp-two"><article class="sl-box rp-card rp-hero"><span class="rp-kicker">Switchback readiness · '+dateText(today)+'</span><h2>'+esc(assessment)+'</h2><p>'+esc(explanation)+'</p>'+
      '<div class="rp-readiness-scale">'+Object.entries({rest:"Rest",easy:"Easy",reduce:"Reduce",normal:"As planned"}).map(([key,text])=>'<span'+(enabled && usable && key===signal.level?' class="rp-current"':'')+'>'+text+'</span>').join("")+'</div></article>'+
      panel("Training load",'<div class="rp-stats rp-pair">'+badge("Recent · 7 days",hasLoad?fmt(signal.acute,1):"—")+badge("Long term · 42 days",hasLoad?fmt(signal.chronic,1):"—")+'</div><p class="rp-caption">Weighted load points per day entering today. Recorded cross-training contributes to both averages.</p>')+'</div>'+
      panel("Today’s recovery factors",'<div class="rp-factors">'+factors+'</div><p class="rp-caption">The calendar compares today with your previous 28 days. At least seven readings establish each personal baseline.</p>')+
      panel("Next seven days",forecastList?'<ul class="rp-forecast">'+forecastList+'</ul><p class="rp-caption">Difficulty estimates use planned intensity and duration. Adapted sessions show the original prescription.</p>':empty("No upcoming sessions in the next seven days."))+
      panel("Recorded exercise load",trend(loadSeries,today,28,r=>r.value,"Recorded daily exercise load","load points",0)+'<p class="rp-caption">Recorded stress is used when available. Other sessions use the calendar’s load estimate.</p>')+'</div>';
  }
  function render(view,root,state,activities,reports,api) {
    if (view==="readiness") {readiness(root,state,api);return;}
    const wellness=api.reportWellness();
    const rides=window.RideData.merge({activities:activities.filter(P.isCycling)},{activities:reports.rides || []}).activities;
    if(view==="power") power(root,rides,wellness,reports,api);
    else cyclingReports(root,rides,wellness,api,state);
  }
  window.RideReports={render,healthTrends};
})();
