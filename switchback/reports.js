/* Signed-in report views. Filters contain display preferences only. */
(() => {
  "use strict";
  const P = window.RidePerformance;
  const ranges = [[28,"4 weeks"],[182,"6 months"],[365,"1 year"],[0,"All time"]];
  const preferences = {power:0, health:28, unit:"W"};
  const guide = "https://support.trainerroad.com/hc/trainerroad-support/articles/33888909138459-power-rankings-and-rider-types-explained";
  const dateText = d => new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",year:"numeric",timeZone:"UTC"}).format(P.stamp(d));
  const fmt = (v,d=0) => v.toLocaleString("en-US",{maximumFractionDigits:d});
  const esc = value => String(value ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
  const panel = (title,body,id) => '<section class="sl-box rp-card"'+(id?' id="'+id+'" tabindex="-1"':'')+'><h2>'+esc(title)+'</h2>'+body+'</section>';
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
          const last=latestReading(wellness,key,api.today);
          const note=last ? 'Latest '+fmt(last[key]/scale,d)+' '+unit+' · '+dateText(last.date)+' · ' : '';
          return panel(title,trend(readings,api.today,days,r=>r[key]/scale,title,unit,d)+'<p class="rp-caption">'+note+readings.length+' recorded days in this period</p>',"health-"+key);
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
  function power(root,rides,wellness,reports,ftp,api) {
    const all=P.periodRows(rides,api.today,0);
    const vo2=latestReading([...wellness,...all],"vo2",api.today);
    const weight=latestReading(P.periodRows(wellness,api.today,30),"weightKg",api.today);
    const thresholds='<div class="rp-two">'+panel("Cycling FTP",'<strong class="rp-measure">'+(ftp?fmt(ftp)+' W':'—')+'</strong><p class="rp-caption">'+
      (ftp && weight?fmt(ftp/weight.weightKg,2)+' W/kg using weight from '+dateText(weight.date)+'. ':'')+'The planner uses your working threshold to set workout targets.</p>',"power-ftp")+
      panel("Cycling VO₂ max",'<strong class="rp-measure">'+(vo2?fmt(vo2.vo2,1)+' <small>ml/kg/min</small>':'—')+'</strong><p class="rp-caption">'+
        (vo2?'Latest cycling estimate · '+dateText(vo2.date):'No cycling estimate has been imported.')+'</p>',"power-vo2")+'</div>';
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
        thresholds+panel("Power curve",curve+'<p class="rp-caption">Best recorded average at each duration. The time axis uses a logarithmic scale.'+(unit==="W/kg"?' Each effort uses a weigh-in from the preceding 30 days, including the ride date.':'')+'</p>')+
        panel("All-time power records",'<div class="sl-scroll"><table class="sl-table"><thead><tr><th>Duration</th><th>Watts</th><th>W/kg at watt PR</th><th>Source ride</th></tr></thead><tbody>'+recordTable+'</tbody></table></div>')+
        '<details class="sl-box rp-card"><summary>How Switchback estimates your profile</summary><p>Only timed cycling peaks enter the curve. Switchback divides 5 sec, 1 min, 5 min, 20 min, 1 hr and 2 hr watts by 3.5, 1.7, 1.18, 1, 0.91 and 0.80 respectively, then indexes them to your median. These are Switchback reference ratios. The indices measure the shape of your own curve.</p><p>Sprint, surge, sustained and two-hour indices suggest specialties. The climbing estimate also uses measured 5 min and 20 min W/kg against model anchors of 4.8 and 4.0. A leading score below 110 or a lead under three points gives All-Rounder. Pro parallels describe racing style. TrainerRoad athlete percentiles are unavailable here.</p>'+
        '<p>'+esc(reports.demo?'You are viewing synthetic demo rides.':reports.complete?'Garmin history scan complete.':'Garmin records appear as account sync scans available history.')+'</p></details>'+typeGuide(api)+'</div>';
      bindRange(root,"power",draw);
      root.querySelector('[data-units]').onchange=event=>{preferences.unit=event.target.value;draw();root.querySelector('[data-units]').focus();};
    };
    draw();
  }

  const badge=(name,value,unit="")=>'<div class="rp-stat"><span>'+esc(name)+'</span><strong>'+esc(value)+' <small>'+esc(unit)+'</small></strong></div>';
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
  function latestReading(rows,key,today) {
    return rows.reduce((best,r)=>r.date<=today && P.positive(r[key]) && (!best || r.date>best.date)?r:best,null);
  }
  function trainingStatus(activities,wellness,today,ftp) {
    // Compare four complete weeks so a partial day cannot make today's load look low.
    const end=P.offset(today,-1), weeks=[0,0,0,0], activeDays=new Set();
    for (const row of P.periodRows(activities,end,28)) {
      const load=window.RideAdaptive.activityLoad(row,ftp);
      if (!P.positive(load)) continue;
      const age=(P.stamp(end)-P.stamp(row.date))/P.dayMs;
      weeks[Math.floor(age/7)]+=load;
      activeDays.add(row.date);
    }
    if (activeDays.size<6 || weeks.some(load=>load===0)) {
      return {label:"Insufficient history",reason:"The estimate needs six recorded training days across the last four complete weeks, with activity in each week."};
    }
    const baseline=(weeks[1]+weeks[2]+weeks[3])/3, ratio=weeks[0]/baseline;
    const vo2Rows=[...wellness,...activities.filter(P.isCycling)];
    const newest=latestReading(P.periodRows(vo2Rows,today,7),"vo2",today);
    const priorEnd=P.offset(today,-14);
    const prior=latestReading(P.periodRows(vo2Rows,priorEnd,21),"vo2",priorEnd);
    const delta=newest && prior ? newest.vo2-prior.vo2 : null;
    const flags=window.RideAdaptive.wellnessSignals(wellness,today).filter(s=>s.flag).length;
    const loadNote="Your last seven complete days totaled "+fmt(weeks[0])+" load points. Your previous three weeks averaged "+fmt(baseline)+".";
    if (ratio>=1.5 && flags>=2) return {label:"Overreaching",reason:loadNote+" At least two recovery readings are outside your usual range."};
    if (ratio<.75) return delta!==null && delta<=-1 ?
      {label:"Detraining",reason:loadNote+" Cycling VO₂ max also fell by "+fmt(-delta,1)+" ml/kg/min."} :
      {label:"Recovery",reason:loadNote+" Recent training volume or intensity is lower."};
    if (ratio>=1.5) return {label:"High load",reason:loadNote};
    if (delta!==null && delta>=1) return {label:"Productive",reason:loadNote+" Cycling VO₂ max rose by "+fmt(delta,1)+" ml/kg/min."};
    if (delta!==null && delta<=-1) return {label:"Unproductive",reason:loadNote+" Cycling VO₂ max fell by "+fmt(-delta,1)+" ml/kg/min."};
    return {label:"Maintaining",reason:loadNote};
  }
  function readinessSummary(state,api) {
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
    return {today,forecast,signal,signals,enabled,usable,hasLoad,assessment,explanation};
  }
  function readiness(root,state,status,api) {
    const {today,forecast,signal,signals,enabled,usable,hasLoad,assessment,explanation}=readinessSummary(state,api);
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
    root.innerHTML='<div class="sl-page"><div class="rp-two"><article class="sl-box rp-card rp-hero" id="readiness-status" tabindex="-1"><span class="rp-kicker">Training status · Switchback estimate</span><h2>'+esc(status.label)+'</h2><p>'+esc(status.reason)+'</p>'+
      '<h3>Today’s workout</h3><p><strong>'+esc(assessment)+'</strong> · '+esc(explanation)+'</p>' +
      '<div class="rp-readiness-scale">'+Object.entries({rest:"Rest",easy:"Easy",reduce:"Reduce",normal:"As planned"}).map(([key,text])=>'<span'+(enabled && usable && key===signal.level?' class="rp-current"':'')+'>'+text+'</span>').join("")+'</div></article>'+
      panel("Training load",'<div class="rp-stats rp-pair">'+badge("Recent · 7 days",hasLoad?fmt(signal.acute,1):"—")+badge("Long term · 42 days",hasLoad?fmt(signal.chronic,1):"—")+'</div><p class="rp-caption">Weighted load points per day entering today. Recorded cross-training contributes to both averages.</p>',"readiness-load")+'</div>'+
      panel("Today’s recovery factors",'<div class="rp-factors">'+factors+'</div><p class="rp-caption">The calendar compares today with your previous 28 days. At least seven readings establish each personal baseline.</p>')+
      panel("Next seven days",forecastList?'<ul class="rp-forecast">'+forecastList+'</ul><p class="rp-caption">Difficulty estimates use planned intensity and duration. Adapted sessions show the original prescription.</p>':empty("No upcoming sessions in the next seven days."))+
      panel("Recorded exercise load",trend(loadSeries,today,28,r=>r.value,"Recorded daily exercise load","load points",0)+'<p class="rp-caption">Recorded stress is used when available. Other sessions use the calendar’s load estimate.</p>')+'</div>';
  }
  function home(root,state,activities,wellness,status,api) {
    const {today,signal,hasLoad} = readinessSummary(state,api);
    const yesterday=P.offset(today,-1);
    const activityDate = row => window.RideAdaptive.recordedRideStart(row)?.date || row.date;
    const recorded=activities.map(row=>({...row,date:activityDate(row)})).filter(row=>row.date<=today)
      .sort((a,b)=>b.date.localeCompare(a.date) || (b.startLocal || b.startTime || "").localeCompare(a.startLocal || a.startTime || ""));
    const recent=P.periodRows(recorded,today,7);
    const cycling=recent.filter(P.isCycling);
    const matches=window.RideAdaptive.matchPlannedRides(state.workouts,state.activities);
    const scheduled=state.workouts.filter(w=>w.date===today && !w.done && w.followUp?.choice!=="replace" && !matches.has(w.id))
      .sort((a,b)=>(a.plannedRide?.startTime || "").localeCompare(b.plannedRide?.startTime || ""));
    const dateLabel=date=>date===today?"Today":date===yesterday?"Yesterday":dateText(date);
    const link=(tab,label,attrs="")=>'<button class="home-link" data-nav="'+tab+'" '+attrs+'>'+esc(label)+' '+api.icon("chevron-right")+'</button>';
    const sectionLink=(tab,section,label)=>'<a class="home-link" href="#'+section+'" data-nav="'+tab+'" data-section="'+section+'">'+esc(label)+' '+api.icon("chevron-right")+'</a>';
    const detail=(kind,id,title,meta)=>'<button class="home-detail" data-'+kind+'="'+esc(id)+'"><span><strong>'+esc(title)+
      '</strong><small>'+esc(meta)+'</small></span>'+api.icon("chevron-right")+'</button>';
    const activityMeta=a=>[api.duration(a.minutes),Number.isFinite(a.km)?fmt(a.km*.621371,1)+" mi":null,
      P.positive(a.avgPower)?fmt(a.avgPower)+" W avg":null].filter(Boolean).join(" · ");
    const todayList=scheduled.map(w=>detail("workout",w.id,w.title,[w.plannedRide?.startTime && w.plannedRide.startTime+" ET",
      w.type==="rest"?"Rest day":api.duration(w.minutes),w.minutes>0?fmt(window.RidePlanner.stress(w))+" planned TSS":null].filter(Boolean).join(" · ")))
      .concat(recent.filter(a=>a.date===today).map(a=>detail("activity",a.id,a.title,"Recorded · "+activityMeta(a))));
    const todayCard='<article class="sl-box home-card home-today"><h3>Today’s sessions</h3>'+
      (todayList.length?todayList.join(""):'<p>No sessions on the calendar today.</p>')+link("calendar","Open today in Calendar","data-home-today")+'</article>';
    const statusCard='<article class="sl-box home-card"><h3>Training status</h3><strong class="home-feature">'+esc(status.label)+'</strong><small>Switchback estimate</small><p>'+
      esc(status.reason)+'</p>'+sectionLink("readiness","readiness-status","View training readiness")+'</article>';

    const kmRows=cycling.filter(r=>Number.isFinite(r.km));
    const miles=kmRows.reduce((sum,r)=>sum+r.km*.621371,0);
    const minutes=cycling.reduce((sum,r)=>sum+r.minutes,0);
    const distance=cycling.length && !kmRows.length?"—":fmt(miles,1);
    const days=Array.from({length:7},(_,i)=>{
      const date=P.offset(today,i-6);
      return {date,minutes:cycling.filter(r=>r.date===date).reduce((total,r)=>total+r.minutes,0)};
    });
    const peak=Math.max(1,...days.map(d=>d.minutes));
    const bars=days.map(d=>{
      const day=new Intl.DateTimeFormat("en-US",{weekday:"short",timeZone:"UTC"}).format(P.stamp(d.date));
      const label=day+" · "+api.duration(d.minutes);
      return '<li aria-label="'+esc(label)+'" title="'+esc(label)+'"><span><i style="height:'+Math.round(d.minutes/peak*100)+'%"></i></span><small aria-hidden="true">'+esc(day)+'</small></li>';
    }).join("");
    const bikeCard='<article class="sl-box home-card"><h3>Cycling · last 7 days</h3><strong class="home-feature">'+distance+' <small>mi</small></strong>'+
      '<p>'+cycling.length+(cycling.length===1?' ride':' rides')+' · '+esc(api.duration(minutes))+(kmRows.length<cycling.length?' · partial distance':'')+'</p>'+
      '<ul class="home-bars" aria-label="Daily cycling time">'+bars+'</ul>'+sectionLink("activities","activity-list","View activity log")+'</article>';

    const readings=wellness.filter(r=>r.date<=today);
    function tile(label,value,note,tab,section) {
      return '<a class="sl-box home-tile" href="#'+section+'" data-nav="'+tab+'" data-section="'+section+'"><h3>'+esc(label)+' '+api.icon("chevron-right")+
        '</h3><strong>'+esc(value)+'</strong><small>'+esc(note)+'</small></a>';
    }
    function measure(label,key,format,unit) {
      const last=latestReading(readings,key,today);
      if (!last) return tile(label,"—","No readings yet","health","health-"+key);
      const sample=P.periodRows(readings,today,7).filter(r=>P.positive(r[key]));
      const mean=sample.length?sample.reduce((sum,r)=>sum+r[key],0)/sample.length:null;
      const note=[dateLabel(last.date),mean===null?null:"7d avg "+format(mean)+unit].filter(Boolean).join(" · ");
      return tile(label,format(last[key])+unit,note,"health","health-"+key);
    }
    const vo2=latestReading([...readings,...activities.filter(P.isCycling)],"vo2",today);
    const weight=latestReading(P.periodRows(readings,today,30),"weightKg",today);
    const ftp=state.settings.ftp;
    const glance=[
      measure("Resting heart rate","restingHR",n=>fmt(n)," bpm"),
      measure("Overnight HRV","hrv",n=>fmt(n)," ms"),
      measure("Sleep duration","sleepMinutes",api.duration,""),
      tile("Cycling FTP",ftp?fmt(ftp)+" W":"—",ftp && weight?fmt(ftp/weight.weightKg,2)+" W/kg · weight "+dateLabel(weight.date):"Working threshold power","power","power-ftp"),
      tile("Cycling VO₂ max",vo2?fmt(vo2.vo2,1):"—",vo2?"ml/kg/min · "+dateLabel(vo2.date):"No readings yet","power","power-vo2"),
      tile("Training load",hasLoad?fmt(signal.acute)+" / "+fmt(signal.chronic):"—","7d / 42d weighted TSS per day entering today","readiness","readiness-load")
    ].join("");
    const recentList=recorded.slice(0,4).map(a=>detail("activity",a.id,a.title,dateLabel(a.date)+" · "+activityMeta(a))).join("");
    const next=api.goalEvent(true);
    const countdown=next?Math.round((P.stamp(next.date)-P.stamp(today))/P.dayMs):0;
    const eventCard='<article class="sl-box home-card"><h2>Goal event</h2>'+
      (next?detail("workout",next.id,next.title,[dateText(next.date),countdown===1?"Tomorrow":countdown?"In "+countdown+" days":"Today",next.venue].filter(Boolean).join(" · ")):
        '<p>No upcoming goal event.</p>')+link("calendar","View calendar")+'</article>';
    root.innerHTML='<div class="sl-page home-page"><section><h2>Training overview</h2><div class="home-focus">'+todayCard+statusCard+bikeCard+
      '</div></section><section><h2>Rider metrics</h2><div class="home-glance">'+glance+'</div></section>'+
      '<div class="home-bottom"><section class="sl-box home-card"><h2>Recent activities</h2>'+
      (recentList || '<p>Your recorded activities will appear here.</p>')+link("activities","Open activity log")+'</section>'+eventCard+'</div></div>';
  }

  function render(view,root,state,activities,reports,api) {
    const wellness=api.reportWellness();
    const all=window.RideData.merge({activities},{activities:reports.rides || []}).activities;
    if (view==="power") {
      power(root,all.filter(P.isCycling),wellness,reports,state.settings.ftp,api);
      return;
    }
    const status=trainingStatus(all,wellness,api.today,state.settings.ftp);
    if (view==="readiness") readiness(root,state,status,api);
    if (view==="home") home(root,state,all,wellness,status,api);
  }
  window.RideReports={render,healthTrends};
})();
