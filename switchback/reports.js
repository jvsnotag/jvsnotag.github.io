/* Signed-in report views. Filters contain display preferences only. */
(() => {
  "use strict";
  const P = window.RidePerformance;
  const ranges = [[28,"4 weeks"],[182,"6 months"],[365,"1 year"],[0,"All time"]];
  const preferences = {power:0, health:28, fitness:90, fitStart:"", fitThrough:"", fitInspect:"", stressGrouping:"daily", fitnessDays:42, fatigueDays:7, loadLines:"both", formBands:true, fitAdvanced:false, lookahead:7, loadView:"fitness", unit:"W"};
  const guide = "https://support.trainerroad.com/hc/trainerroad-support/articles/33888909138459-power-rankings-and-rider-types-explained";
  const fullDay = new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",year:"numeric",timeZone:"UTC"});
  const dateText = d => fullDay.format(P.stamp(d));
  const formats = [0,1,2].map(maximumFractionDigits=>new Intl.NumberFormat("en-US",{maximumFractionDigits}));
  const fmt = (v,d=0) => formats[d].format(v);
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
    const samples=[];
    const plots=series.map((s,i)=>{
      const path=s.points.map((p,j)=>(!j || p.x - s.points[j-1].x > gap || p.break ? "M":"L")+X(p.x).toFixed(2)+" "+Y(p.y).toFixed(2)).join(" ");
      return '<g class="rp-series rp-s'+i+'"><path d="'+path+'"/>'+s.points.map(p=>{
        const x=+X(p.x).toFixed(2),y=+Y(p.y).toFixed(2);
        samples.push({x,y,label:(series.length>1?s.name+" · ":"")+p.tip});
        return '<circle cx="'+x+'" cy="'+y+'" r="'+(s.points.length>80?2:3.8)+'"/>';
      }).join("")+'</g>';
    }).join("");
    return '<figure class="rp-plot"><figcaption>'+esc(unit)+'</figcaption><svg viewBox="0 0 '+width+' 210" role="img" aria-label="'+esc(name+' in '+unit)+'" data-inspect data-top="'+top+'" data-bottom="'+bottom+'" data-points="'+esc(JSON.stringify(samples))+'"><g class="rp-grid">'+grid+xLabels+'</g>'+plots+'</svg>'+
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
      window.SwitchbackCharts?.bind(root);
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
      (ftp && weight?fmt(ftp/weight.weightKg,2)+' W/kg using weight from '+dateText(weight.date)+'. ':'')+'The planner uses your working threshold to set workout targets.</p>'+(api.canEdit?.()?'<a class="button" href="#settings" data-nav="settings">Edit working FTP</a>':''),"power-ftp")+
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
        '<details class="sl-box rp-card"><summary>All-time power records</summary><div class="sl-scroll"><table class="sl-table"><thead><tr><th>Duration</th><th>Watts</th><th>W/kg at watt PR</th><th>Source ride</th></tr></thead><tbody>'+recordTable+'</tbody></table></div></details>'+
        '<details class="sl-box rp-card"><summary>How Switchback estimates your profile</summary><p>Only timed cycling peaks enter the curve. Switchback divides 5 sec, 1 min, 5 min, 20 min, 1 hr and 2 hr watts by 3.5, 1.7, 1.18, 1, 0.91 and 0.80 respectively, then indexes them to your median. These are Switchback reference ratios. The indices measure the shape of your own curve.</p><p>Sprint, surge, sustained and two-hour indices suggest specialties. The climbing estimate also uses measured 5 min and 20 min W/kg against model anchors of 4.8 and 4.0. A leading score below 110 or a lead under three points gives All-Rounder. Pro parallels describe racing style. TrainerRoad athlete percentiles are unavailable here.</p>'+
        '<p>'+esc(reports.demo?'You are viewing synthetic demo rides.':reports.complete?'Garmin history scan complete.':'Garmin records appear as account sync scans available history.')+'</p></details>'+typeGuide(api)+'</div>';
      bindRange(root,"power",draw);
      window.SwitchbackCharts?.bind(root);
      root.querySelector('[data-units]').onchange=event=>{preferences.unit=event.target.value;draw();root.querySelector('[data-units]').focus();};
    };
    draw();
  }

  const fitnessRanges = [[7,"7 days"],[14,"14 days"],[30,"30 days"],[42,"42 days"],[60,"60 days"],[90,"90 days"],[180,"180 days"],[365,"1 year"],[730,"2 years"],[1825,"5 years"],["ytd","Year to date"],["lifetime","Lifetime"],[0,"Custom dates"]];
  const fitnessWindows = [[21,"21 days"],[28,"28 days"],[42,"42 days"],[56,"56 days"],[84,"84 days"],[120,"120 days"]];
  const fatigueWindows = [[3,"3 days"],[5,"5 days"],[7,"7 days"],[10,"10 days"],[14,"14 days"]];
  const signed = (value,d=0) => (Number(value.toFixed(d))>0?"+":"")+fmt(value,d);
  const shortDateFormat = new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",timeZone:"UTC"});
  const monthYearFormat = new Intl.DateTimeFormat("en-US",{month:"short",year:"numeric",timeZone:"UTC"});
  const shortDay = day=>shortDateFormat.format(P.stamp(day));
  const axisDate = (day, includeYear)=>(includeYear?monthYearFormat:shortDateFormat).format(P.stamp(day));
  const dayCount = (start,end) => Math.round((P.stamp(end)-P.stamp(start))/P.dayMs)+1;
  function fitnessStart(model) {
    if (preferences.fitness==="lifetime") return model.first<=model.through ? model.first : model.through;
    if (preferences.fitness==="ytd") return model.through.slice(0,4)+"-01-01";
    if (preferences.fitness===0) return preferences.fitStart || P.offset(model.through,-89);
    return P.offset(model.through,1-preferences.fitness);
  }
  function fitnessPlot(days, isForm, loadLines=preferences.loadLines) {
    const upper = days.reduce((max,d)=>Math.max(max,isForm?d.form:
      loadLines==="both" ? Math.max(d.fitness,d.fatigue) : d[loadLines]),isForm?30:10);
    const high = Math.ceil(upper/10)*10;
    const low = isForm ? Math.floor(days.reduce((min,d)=>Math.min(min,d.form),-35)/10)*10 : 0;
    const y = v => 96 - 92*(v-low)/(high-low);
    const x = i => days.length===1?50:100*i/(days.length-1);
    const ticks = isForm ? [high,0,low] : [high,high/2,0];
    const boundary = days.findIndex(day=>day.projected);
    const path = field => {
      const segments=boundary===-1 ? [[0,days.length,false]] :
        [[0,boundary,false],[Math.max(0,boundary-1),days.length,true]];
      return segments.filter(([start,end])=>start<end).map(([start,end,projected])=>{
        const coords=days.slice(start,end).map((day,i)=>(i?"L":"M")+x(start+i).toFixed(2)+" "+y(day[field]).toFixed(2)).join(" ");
        const cls='fit-line fit-'+field+(projected?' fit-projected':'');
        if (end-start===1) return '<line class="'+cls+'" x1="'+x(start)+'" x2="'+(x(start)+.01)+'" y1="'+y(days[start][field])+'" y2="'+y(days[start][field])+'"/>';
        const area=field==="fitness" && !projected?'<path class="fit-area" d="'+coords+' L'+x(end-1)+' 96 L'+x(start)+' 96 Z"/>':'';
        return area+'<path class="'+cls+'" d="'+coords+'"/>';
      }).join("");
    };
    let bands = "";
    if (isForm && preferences.formBands) {
      let ceiling = high;
      for (const band of P.formBands) {
        const floor = Math.max(low,band.floor);
        bands += '<rect class="fit-band-'+band.tone+'" x="0" width="100" y="'+y(ceiling)+'" height="'+(y(floor)-y(ceiling))+'"/>';
        ceiling = floor;
      }
    }
    const grid = ticks.map(t=>'<line class="fit-grid" x1="0" x2="100" y1="'+y(t)+'" y2="'+y(t)+'"/>').join("");
    const split=boundary>0?'<line class="fit-split" x1="'+x(boundary-1)+'" x2="'+x(boundary-1)+'" y1="0" y2="100"/>':'';
    const fields=isForm?["form"]:loadLines==="both"?["fitness","fatigue"]:[loadLines];
    const markers=fields.map(key=>'<i class="fit-dot key-'+key+'" data-fit-dot="'+key+'"></i>').join("");
    return '<div class="fit-plot'+(isForm?' fit-form-plot':'')+'"><div class="fit-axis" aria-hidden="true">'+ticks.map(t=>'<span style="top:'+y(t)+'%">'+t+'</span>').join("")+'</div>'+
      '<div class="fit-canvas" data-fit-canvas data-low="'+low+'" data-high="'+high+'"><svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="'+(isForm?'Form over time with load balance bands':(loadLines==='both'?'Fitness and fatigue':loadLines==='fitness'?'Fitness':'Fatigue')+' in daily load points')+'">'+bands+grid+
      fields.map(path).join("")+split+'</svg><i class="fit-cursor" aria-hidden="true">'+markers+'</i></div></div>';
  }
  function inspectionLabel(day) {
    return dateText(day.date)+" · "+(day.projected?"Projected":"Recorded")+" · "+fmt(day.load,1)+" TSS";
  }
  function fitnessValues(day,period) {
    const context='<div class="fit-context"><strong>'+inspectionLabel(day)+'</strong>'+
      (period?'<span>'+period+'</span>':'<span>Hover or tap to inspect a day</span>')+'</div>';
    if (preferences.loadView==="stress") return context;
    return context+'<div class="fit-values">'+[["Fitness",fmt(day.fitness,1),preferences.fitnessDays+"-day load"],["Fatigue",fmt(day.fatigue,1),preferences.fatigueDays+"-day load"],
      ["Form",signed(day.form,1),P.formBand(day.form).name]].map(([name,value,note])=>
      '<div><span class="fit-key key-'+name.toLowerCase()+'">'+name+'</span><strong>'+value+'</strong><small>'+note+'</small></div>').join("")+'</div>';
  }
  function stressGroups(days) {
    const groups=[];
    for (const [index, day] of days.entries()) {
      const key = preferences.stressGrouping==="monthly" ? day.date.slice(0,7) : preferences.stressGrouping==="weekly" ?
        P.offset(day.date,-((new Date(P.stamp(day.date)).getUTCDay()+6)%7)) : day.date;
      const last=groups.at(-1);
      if (last?.key===key && last.projected===day.projected) {
        last.load+=day.load;
        last.count++;
      } else groups.push({key,projected:day.projected,load:day.load,index,count:1});
    }
    return groups;
  }
  function dailyStressPlot(days,groups) {
    const step=100/days.length;
    const high=Math.max(10,Math.ceil(groups.reduce((max,g)=>Math.max(max,g.load),0)/10)*10);
    const paths=["",""];
    for (const group of groups) {
      const height=92*group.load/high, width=group.count*step*.8;
      const x=(group.index*step+group.count*step*.1).toFixed(4);
      paths[Number(Boolean(group.projected))]+="M"+x+" 96v-"+height.toFixed(3)+"h"+width.toFixed(4)+"V96Z";
    }
    const bars=paths.map((path,i)=>'<path class="fit-bar'+(i?' projected-bar':'')+'" d="'+path+'"/>').join("");
    return '<div class="fit-plot"><div class="fit-axis" aria-hidden="true"><span style="top:4%">'+high+'</span><span style="top:96%">0</span></div>'+
      '<div class="fit-canvas" data-fit-canvas><svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Training stress by selected interval">'+bars+'</svg><i class="fit-cursor" aria-hidden="true"></i></div></div>';
  }
  function visibleFitness(model) {
    const start = fitnessStart(model);
    const end = model.through===model.today ? P.offset(model.today,preferences.lookahead) : model.through;
    const windows = {fitness:preferences.fitnessDays, fatigue:preferences.fatigueDays};
    const cacheKey = [start, model.through, end, windows.fitness, windows.fatigue].join("|");
    if (model.cacheKey===cacheKey) return model.days;
    const history = P.fitnessHistory(model.activities,P.offset(start,-28),model.through,model.ftp,window.RideAdaptive,windows);
    const future = end>model.today ? P.projectFitness(history.at(-1),model.forecast,model.today,end,model.today,windows) : [];
    model.cacheKey=cacheKey;
    const all=history.concat(future);
    let seven=0, fourWeeks=0;
    model.days=all.flatMap((day,i)=>{
      seven+=day.load-(all[i-7]?.load || 0);
      fourWeeks+=day.load-(all[i-28]?.load || 0);
      if (day.date<start) return [];
      const pending = day.projected && history.length ? model.pending : 0;
      const forecastAge = pending ? dayCount(model.today,day.date)-1 : Infinity;
      return [{...day,seven:seven+(forecastAge<7?pending:0),fourWeeks:fourWeeks+(forecastAge<28?pending:0),
        ramp:i>=7?day.fitness-all[i-7].fitness:null}];
    });
    return model.days;
  }
  function dayReadout(day,model) {
    const keys=day.projected?model.scheduled:model.recorded;
    const sessions=keys.get(day.date) || [];
    const cards=sessions.map(row=>'<button type="button" data-'+(day.projected?'workout':'activity')+'="'+esc(row.id)+'"><span>'+esc(row.title || row.sport || "Activity")+'</span><small>'+
      [Number.isFinite(row.minutes)?model.duration(row.minutes):"",fmt(day.projected?window.RidePlanner.stress(row):window.RideAdaptive.activityLoad(row,model.ftp))+' TSS'].filter(Boolean).join(" · ")+'</small></button>').join("");
    const pending=day.date===model.today && !day.projected && model.pending>0?' · '+fmt(model.pending,1)+' TSS still planned today':'';
    return '<div class="fit-day-label"><strong>'+esc(dateText(day.date))+'</strong><span>'+ (day.projected?'Projected':'Recorded')+' · '+fmt(day.load,1)+' TSS'+esc(pending)+'</span></div>'+
      '<div class="fit-day-trends"><span>7-day TSS <b>'+fmt(day.seven,1)+'</b></span><span>28-day TSS <b>'+fmt(day.fourWeeks,1)+'</b></span>'+
      '<span>7-day fitness change <b>'+(day.ramp===null?'—':signed(day.ramp,1))+'</b></span></div>'+
      (cards?'<div class="fit-sessions">'+cards+'</div>':'<p class="rp-caption">'+(day.projected?'No training scheduled.':'No recorded sessions.')+'</p>');
  }
  function fitnessMarkup(model) {
    const days=visibleFitness(model);
    const inspected=days.findIndex(d=>d.date===preferences.fitInspect);
    const current=inspected>=0 ? inspected : Math.max(0,days.findIndex(d=>d.date===model.through));
    const start=fitnessStart(model);
    const earliest= model.first<start ? model.first : start;
    const span=dayCount(start,model.through);
    const day=days[current];
    const fitness=preferences.loadView==="fitness";
    const tabs=[["fitness","Fitness"],["stress","Daily stress"]].map(([id,label])=>'<button type="button" role="tab" id="load-tab-'+id+'" aria-controls="load-panel" aria-selected="'+(id===preferences.loadView)+'" tabindex="'+(id===preferences.loadView?'0':'-1')+'" data-load-tab="'+id+'">'+label+'</button>').join("");
    const header='<div class="load-tabs view-tabs" role="tablist" aria-label="Training load charts">'+tabs+'</div><section class="fit-control-group" aria-label="Chart range"><h3>Chart range</h3><div class="fit-controls"><label class="rp-control">History <select data-fit-period>'+options(fitnessRanges,preferences.fitness)+'</select></label>'+
      '<label class="rp-control">From <input type="date" data-fit-start max="'+model.through+'" value="'+start+'"></label>'+
      '<label class="rp-control">Through <input type="date" data-fit-end'+(preferences.fitness===0?' min="'+start+'"':'')+' max="'+model.today+'" value="'+model.through+'"></label><label class="rp-control">Forecast <select data-fit-forecast'+(model.through!==model.today?' disabled':'')+'>'+options([[0,"Off"],[1,"1 day"],[3,"3 days"],[7,"7 days"],[14,"14 days"],[21,"21 days"],[28,"28 days"]],preferences.lookahead)+'</select></label></div>'+
      '<div class="fit-time-tools"><button type="button" class="button" data-fit-pan="-1"'+(start<=earliest?' disabled':'')+'>Previous range</button>'+
      '<button type="button" class="button" data-fit-pan="1"'+(model.through===model.today?' disabled':'')+'>Next range</button>'+
      '<button type="button" class="button" data-fit-today>Through today</button>'+
      '<span>'+esc(dateText(start))+' – '+esc(dateText(model.through))+' · '+fmt(span)+' days</span></div></section>'+
      '<details class="fit-method fit-advanced" data-fit-advanced'+(preferences.fitAdvanced?' open':'')+'><summary>Chart settings</summary><div class="fit-controls">'+
      '<label class="rp-control">Fitness window <select data-fit-fitness>'+options(fitnessWindows,preferences.fitnessDays)+'</select></label>'+
      '<label class="rp-control">Fatigue window <select data-fit-fatigue>'+options(fatigueWindows,preferences.fatigueDays)+'</select></label>'+
      '<label class="rp-control">Load lines <select data-fit-lines>'+options([["both","Fitness and fatigue"],["fitness","Fitness only"],["fatigue","Fatigue only"]],preferences.loadLines)+'</select></label>'+
      '<label class="rp-control"><input type="checkbox" data-fit-bands'+(preferences.formBands?' checked':'')+'> Show form bands</label></div>'+
      '<p>Window settings apply to these charts. The training planner uses its own settings.</p></details>';
    const pane='<div id="load-panel" role="tabpanel" aria-labelledby="load-tab-'+preferences.loadView+'">';
    if (!day) return header+pane+empty("Import a recorded activity to see fitness history. A scheduled ride in the forecast window can also start a projection.")+'</div>';
    const projected=days.some(d=>d.projected);
    const legend=fitness && preferences.formBands?'<ul class="fit-band-legend" aria-label="Form zones">'+P.formBands.map(b=>'<li><i class="tone-'+b.tone+'"></i>'+esc(b.name)+'</li>').join("")+'</ul>':'';
    const tickCount=days.length>=180?5:3;
    const dates=[...new Set(Array.from({length:tickCount},(_,i)=>Math.round((days.length-1)*i/(tickCount-1))))].map(i=>
      '<span>'+esc(axisDate(days[i].date,days.length>=365))+'</span>').join("");
    const groups=fitness?[]:stressGroups(days);
    // Use the exact buckets rendered, including partial and forecast periods.
    model.periods=new Array(days.length);
    if (preferences.stressGrouping!=="daily") {
      for (const {index,count,load} of groups) {
        const dates=shortDay(days[index].date)+(count>1?" – "+shortDay(days[index+count-1].date):"");
        model.periods.fill(dates+" · "+fmt(load,1)+" TSS total",index,index+count);
      }
    }
    const stressGroup='<label class="rp-control">Stress totals by <select data-fit-group>'+
      options([["daily","Day"],["weekly","Calendar week"],["monthly","Calendar month"]],preferences.stressGrouping)+'</select></label>';
    return header+pane+
      '<div class="fit-readout" data-fit-values>'+fitnessValues(day,model.periods[current])+'</div>'+
      '<div class="fit-figures">'+(fitness?'<h3>Training load <small>points per day</small></h3>'+fitnessPlot(days,false)+
      '<h3>Form <small>fitness minus fatigue</small></h3>'+fitnessPlot(days,true):'<div class="fit-stress-heading"><h3>Training stress <small>TSS</small></h3>'+stressGroup+'</div>'+dailyStressPlot(days,groups))+
      '<div class="fit-dates">'+dates+'</div>'+legend+
      (!fitness && preferences.stressGrouping!=="daily" ? '<p class="rp-caption">Bars total the days shown in each calendar period. The cursor still shows the selected day.</p>' : '')+'</div>'+
      (projected?'<p class="rp-caption fit-outlook">'+(fitness?'Dashed lines show projected load':'Lighter bars show projected stress')+' through '+esc(shortDay(days.at(-1).date))+'.'+(!days.some(d=>!d.projected)?' Projection starts from zero because this account has no recorded training load.':'')+'</p>':'')+
      '<section class="fit-control-group" aria-label="Selected day"><h3>Selected day</h3><label class="fit-inspect">Day <input type="range" data-fit-day min="0" max="'+(days.length-1)+'" value="'+current+'" aria-valuetext="'+dateText(day.date)+'"'+
      (days.length===1?' disabled':'')+'><output data-fit-date>'+shortDay(day.date)+'</output></label>'+
      '<div class="fit-time-tools"><label class="rp-control">Date <input type="date" data-fit-date-input min="'+days[0].date+'" max="'+days.at(-1).date+'" value="'+day.date+'"></label>'+
      '<button type="button" class="button" data-fit-step="-1" aria-label="Previous day">−1 day</button><button type="button" class="button" data-fit-step="1" aria-label="Next day">+1 day</button>'+
      '<button type="button" class="button" data-fit-zoom="7">Zoom to 7 days</button><button type="button" class="button" data-fit-zoom="30">Zoom to 30 days</button></div>'+
      '<div class="fit-day-info" data-fit-sessions>'+dayReadout(day,model)+'</div></section>'+
      '<details class="fit-method fit-data"><summary>Daily values and export</summary><button type="button" class="button fit-data-export" data-fit-export>Export daily CSV</button>'+
      '<div class="fit-data-scroll"><table><thead><tr><th scope="col">Date</th><th scope="col">Source</th><th scope="col">TSS</th><th scope="col">Fitness</th><th scope="col">Fatigue</th><th scope="col">Form</th><th scope="col">7-day TSS</th><th scope="col">28-day TSS</th><th scope="col">7-day fitness change</th></tr></thead><tbody>'+
      '</tbody></table></div><div class="fit-time-tools"><button type="button" class="button" data-fit-table-page="-1">Previous rows</button>'+
      '<span data-fit-table-status aria-live="polite"></span><button type="button" class="button" data-fit-table-page="1">Next rows</button></div></details>'+
      '<details class="fit-method"><summary>How to read these charts</summary><p>Fitness and fatigue are weighted averages of daily training load. The default windows are 42 and 7 days. Form is fitness minus fatigue. Days without training let both averages fall. Missing stress scores use Switchback’s load estimate.</p>'+
      '<p>Lifetime begins with the earliest activity available to Switchback. Days without a record contribute zero load. Forecasts include outstanding training today and the workouts on your calendar. Changing or removing a ride updates the projection.</p>'+
      '<p>Form below −30 is high strain, −30 to below −10 is building, −10 to below +5 is balanced, +5 to below +25 is fresh, and +25 or higher is transition.</p></details></div>';
  }
  function bindFitness(section,model) {
    const days=visibleFitness(model);
    function redraw(focus) {
      section.innerHTML=fitnessMarkup(model);
      bindFitness(section,model);
      section.querySelector(focus)?.focus({preventScroll:true});
    }
    const advanced=section.querySelector("[data-fit-advanced]");
    advanced.ontoggle=()=>{preferences.fitAdvanced=advanced.open;};
    for (const [selector,key] of [
      ["[data-fit-period]","fitness"], ["[data-fit-forecast]","lookahead"],
      ["[data-fit-fitness]","fitnessDays"], ["[data-fit-fatigue]","fatigueDays"],
      ["[data-fit-lines]","loadLines"], ["[data-fit-bands]","formBands"]
    ]) {
      const control=section.querySelector(selector);
      control.onchange=()=>{
        preferences.fitAdvanced=advanced.open;
        preferences[key]=control.type==="checkbox" ? control.checked : key==="loadLines" || (key==="fitness" && ["lifetime","ytd"].includes(control.value)) ? control.value : Number(control.value);
        redraw(selector);
      };
    }
    const start=section.querySelector("[data-fit-start]");
    start.onchange=()=>{
      if (!start.value || !start.validity.valid) return;
      preferences.fitness=0;
      preferences.fitStart=start.value;
      redraw("[data-fit-start]");
    };
    function setEnd(date) {
      model.through=date;
      preferences.fitThrough=date===model.today?"":date;
    }
    function setRange(start,end,focus) {
      if (end>model.today) {
        start=P.offset(model.today,1-dayCount(start,end));
        end=model.today;
      }
      preferences.fitness=0;
      preferences.fitStart=start;
      setEnd(end);
      redraw(focus);
    }
    const end=section.querySelector("[data-fit-end]");
    end.onchange=()=>{
      if (!end.value || !end.validity.valid) return;
      setEnd(end.value);
      redraw("[data-fit-end]");
    };
    section.querySelector("[data-fit-today]").onclick=()=>{
      if (preferences.fitness===0) {
        const span=dayCount(fitnessStart(model),model.through);
        setRange(P.offset(model.today,1-span),model.today,"[data-fit-today]");
      } else {
        setEnd(model.today);
        redraw("[data-fit-today]");
      }
    };
    for (const button of section.querySelectorAll("[data-fit-pan]")) button.onclick=()=>{
      const start=fitnessStart(model);
      const span=dayCount(start,model.through);
      const direction=Number(button.dataset.fitPan);
      const next=P.offset(start,direction*span);
      setRange(direction<0 && next<model.first ? model.first : next,P.offset(model.through,direction*span),
        '[data-fit-pan="'+direction+'"]');
    };
    const grouping=section.querySelector("[data-fit-group]");
    if (grouping) grouping.onchange=()=>{preferences.stressGrouping=grouping.value;redraw("[data-fit-group]");};
    const exportButton=section.querySelector("[data-fit-export]");
    if (exportButton) exportButton.onclick=()=>{
      const rows=days.map(d=>[d.date,d.projected?"Forecast":"Recorded",d.load,d.fitness,d.fatigue,d.form,d.seven,d.fourWeeks,d.ramp].map(x=>
        typeof x==="number"?x.toFixed(2):x ?? "").join(","));
      const url=URL.createObjectURL(new Blob([["Date,Source,TSS,Fitness,Fatigue,Form,7-day TSS,28-day TSS,7-day fitness change",...rows].join("\r\n")],{type:"text/csv"}));
      const link=document.createElement("a");
      link.href=url;
      link.download="switchback-fitness-"+days[0].date+"-"+days.at(-1).date+".csv";
      link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    };
    const tabs=[...section.querySelectorAll("[data-load-tab]")];
    for (const [i,tab] of tabs.entries()) {
      tab.onclick=()=>{preferences.loadView=tab.dataset.loadTab;redraw("#"+tab.id);};
      tab.onkeydown=e=>{
        if (!["ArrowRight","ArrowLeft","Home","End"].includes(e.key)) return;
        e.preventDefault();
        tabs[e.key==="Home"?0:e.key==="End"?tabs.length-1:1-i].click();
      };
    }
    if (!days.length) return;
    const range = section.querySelector("[data-fit-day]");
    const dateInput=section.querySelector("[data-fit-date-input]");
    const stepButtons=[...section.querySelectorAll("[data-fit-step]")];
    const updateSteps=()=>{stepButtons[0].disabled=current===0;stepButtons[1].disabled=current===days.length-1;};
    const canvases = section.querySelectorAll("[data-fit-canvas]");
    let current=Number(range.value);
    const dots=[];
    for (const canvas of canvases) {
      const low=Number(canvas.dataset.low), high=Number(canvas.dataset.high);
      for (const dot of canvas.querySelectorAll("[data-fit-dot]")) {
        dots.push(day=>{dot.style.top=(96-92*(day[dot.dataset.fitDot]-low)/(high-low))+"%";});
      }
    }
    updateSteps();
    const table=section.querySelector(".fit-data-scroll tbody");
    const pageButtons=[...section.querySelectorAll("[data-fit-table-page]")];
    const pageSize=100;
    let page=Math.floor(current/pageSize);
    function tablePage() {
      const offset=page*pageSize, last=Math.min(offset+pageSize,days.length);
      table.innerHTML=days.slice(offset,last).map(d=>'<tr><th scope="row">'+esc(dateText(d.date))+'</th><td>'+
        (d.projected?'Forecast':'Recorded')+'</td><td>'+fmt(d.load,1)+'</td><td>'+fmt(d.fitness,1)+'</td><td>'+
        fmt(d.fatigue,1)+'</td><td>'+signed(d.form,1)+'</td><td>'+fmt(d.seven,1)+'</td><td>'+fmt(d.fourWeeks,1)+
        '</td><td>'+(d.ramp===null?'—':signed(d.ramp,1))+'</td></tr>').join("");
      section.querySelector("[data-fit-table-status]").textContent=fmt(offset+1)+"–"+fmt(last)+" of "+fmt(days.length);
      pageButtons[0].disabled=page===0;
      pageButtons[1].disabled=last>=days.length;
    }
    tablePage();
    for (const button of pageButtons) button.onclick=()=>{page+=Number(button.dataset.fitTablePage);tablePage();};
    const cursor=index=>preferences.loadView==="stress"?(index+.5)*100/days.length:days.length===1?50:100*index/(days.length-1);
    const readout=section.querySelector("[data-fit-values]");
    const sessions=section.querySelector("[data-fit-sessions]");
    const dayOutput=section.querySelector("[data-fit-date]");
    const fitness=preferences.loadView==="fitness";
    // The two load plots share a cursor and one keyboard stop.
    const plot=canvases[0];
    if (plot) {
      plot.tabIndex=0;
      plot.setAttribute("role","slider");
      plot.setAttribute("aria-label",fitness?"Inspect training load and form":"Inspect training stress");
      plot.setAttribute("aria-valuemin","0");
      plot.setAttribute("aria-valuemax",days.length-1);
      plot.onkeydown=event=>{
        const next={ArrowLeft:current-1,ArrowDown:current-1,ArrowRight:current+1,ArrowUp:current+1,
          Home:0,End:days.length-1,PageDown:current-7,PageUp:current+7}[event.key];
        if (!Number.isInteger(next)) return;
        event.preventDefault();
        select(Math.max(0,Math.min(days.length-1,next)));
      };
    }
    function moveCursor(index) {
      const day=days[index];
      section.style.setProperty("--cursor",cursor(index)+"%");
      for (const move of dots) move(day);
      const description=inspectionLabel(day)+(fitness?
        ", fitness "+fmt(day.fitness,1)+", fatigue "+fmt(day.fatigue,1)+", form "+signed(day.form,1):
        model.periods[index]?", "+model.periods[index]:"");
      range.setAttribute("aria-valuetext",description);
      plot.setAttribute("aria-valuenow",index);
      plot.setAttribute("aria-valuetext",description);
    }
    if (canvases.length) moveCursor(current);
    function select(index) {
      if (index===current) return;
      current=index;
      const day=days[index];
      preferences.fitInspect=day.date;
      dateInput.value=day.date;
      updateSteps();
      range.value=index;
      moveCursor(index);
      readout.innerHTML=fitnessValues(day,model.periods[index]);
      sessions.innerHTML=dayReadout(day,model);
      dayOutput.textContent=shortDay(day.date);
    }
    range.oninput=()=>select(Number(range.value));
    dateInput.onchange=()=>{
      if (!dateInput.value || !dateInput.validity.valid) return;
      const index=days.findIndex(d=>d.date===dateInput.value);
      if (index>=0) select(index);
    };
    stepButtons.forEach(button=>{button.onclick=()=>select(current+Number(button.dataset.fitStep));});
    for (const button of section.querySelectorAll("[data-fit-zoom]")) button.onclick=()=>{
      const length=Number(button.dataset.fitZoom), date=days[current].date;
      const start=P.offset(date,-Math.floor((length-1)/2));
      preferences.fitInspect=date;
      setRange(start,P.offset(start,length-1),'[data-fit-zoom="'+length+'"]');
    };
    for (const canvas of canvases) {
      const inspect=event=>{
        const bounds=canvas.getBoundingClientRect();
        if (!bounds.width) return;
        const fraction=Math.max(0,Math.min(1,(event.clientX-bounds.left)/bounds.width));
        select(fitness?Math.round(fraction*(days.length-1)):Math.min(days.length-1,Math.floor(fraction*days.length)));
      };
      // A tap generates a click. Ignore touch moves so vertical scrolling never changes the day.
      canvas.onpointermove=event=>{
        if (event.pointerType!=="touch" && event.isPrimary!==false) inspect(event);
      };
      canvas.onclick=inspect;
    }
  }
  const levelNames={normal:"Follow the plan",reduce:"Shorten the session",easy:"Keep it easy",rest:"Rest"};
  function latestReading(rows,key,today) {
    return rows.reduce((best,r)=>r.date<=today && P.positive(r[key]) && (!best || r.date>best.date)?r:best,null);
  }
  const statusThresholds = {low:.75,high:1.5,vo2:1,flags:2,days:6};
  const statusRules = [
    ["Insufficient history","Under 6 training days with positive load in the 28-day window, or a previous baseline week has no recorded load."],
    ["Overreaching","Load is at least 150% of baseline and at least 2 recovery signals crossed their thresholds."],
    ["Detraining","Load is below 75% of baseline and cycling VO₂ max fell by at least 1 ml/kg/min."],
    ["Recovery","Load is below 75% of baseline without that confirmed drop in the imported estimate."],
    ["High load","Load is at least 150% of baseline and fewer than 2 recovery signals crossed their thresholds."],
    ["Productive","Load is between 75% and less than 150% of baseline, and cycling VO₂ max rose by at least 1 ml/kg/min."],
    ["Unproductive","Load is in that same range and cycling VO₂ max fell by at least 1 ml/kg/min."],
    ["Maintaining","Load is in that same range and the VO₂ max comparison is flat or unavailable."]
  ];
  const recoveryLabels={hrv:"Overnight HRV",sleepMinutes:"Sleep duration",restingHR:"Resting heart rate"};
  const statusTone=label=>({
    Productive:"positive",Maintaining:"steady",Recovery:"steady",Overreaching:"caution",
    "High load":"caution",Detraining:"caution",Unproductive:"caution"
  })[label] || "unknown";
  const estimatedLoad=(row,load)=>!Number.isFinite(row.tss) || row.tss<0 || (row.tss===0 && load>0) || /estimat|reconstruct/i.test(row.tssSource || "");

  function trainingStatus(activities,wellness,today,ftp) {
    const adaptive=window.RideAdaptive, end=P.offset(today,-1);
    const weeks=Array.from({length:4},(_,i)=>({
      start:P.offset(end,-6-i*7),end:P.offset(end,-i*7),load:0,estimated:0,sessions:0,days:new Set()
    }));
    for (const row of P.periodRows(activities,end,28)) {
      const load=adaptive.activityLoad(row,ftp);
      if (!P.positive(load)) continue;
      const age=(P.stamp(end)-P.stamp(row.date))/P.dayMs;
      const week=weeks[Math.floor(age/7)];
      week.load+=load;
      week.estimated+=Number(estimatedLoad(row,load));
      week.sessions++;
      week.days.add(row.date);
    }
    const activeDays=weeks.reduce((total,week)=>total+week.days.size,0);
    const baseline=weeks.slice(1).reduce((total,week)=>total+week.load,0)/3;
    const usable=activeDays>=statusThresholds.days && weeks.slice(1).every(week=>week.load>0);
    const ratio=usable ? weeks[0].load/baseline : null;
    const vo2Rows=[...wellness,...activities.filter(P.isCycling)];
    const newest=latestReading(P.periodRows(vo2Rows,today,7),"vo2",today);
    const priorEnd=P.offset(today,-14);
    const prior=latestReading(P.periodRows(vo2Rows,priorEnd,21),"vo2",priorEnd);
    const delta=newest && prior ? newest.vo2-prior.vo2 : null;
    const signals=adaptive.wellnessSignals(wellness,today);
    const flags=signals.filter(s=>s.flag).length;
    const measurable=signals.filter(s=>s.value!==null && s.baseline!==null).length;
    const loadNote="Your last seven complete days totaled "+fmt(weeks[0].load)+" load points. Your previous three weeks averaged "+fmt(baseline)+".";
    const result=(label,reason)=>({label,reason,weeks,activeDays,baseline,ratio,newest,prior,delta,signals,flags,measurable,today});
    const vo2Change=delta===null?"":(delta>=0?"rose":"fell")+" by "+fmt(Math.abs(delta),1)+" ml/kg/min.";
    if (!usable) return result("Insufficient history","The estimate needs six training days with positive load in the last 28 days and load in each of the previous three weeks.");
    if (ratio>=statusThresholds.high && flags>=statusThresholds.flags) return result("Overreaching",loadNote+" At least two recovery readings crossed their thresholds.");
    if (ratio<statusThresholds.low) {
      if (delta!==null && delta<=-statusThresholds.vo2) return result("Detraining",loadNote+" Cycling VO₂ max "+vo2Change);
      return result("Recovery",loadNote+" Recent training load is lower.");
    }
    if (ratio>=statusThresholds.high) return result("High load",loadNote);
    if (delta!==null && delta>=statusThresholds.vo2) return result("Productive",loadNote+" Cycling VO₂ max "+vo2Change);
    if (delta!==null && delta<=-statusThresholds.vo2) return result("Unproductive",loadNote+" Cycling VO₂ max "+vo2Change);
    return result("Maintaining",loadNote+(delta===null?" A cycling VO₂ max comparison is unavailable.":" The cycling VO₂ max change was under 1 ml/kg/min."));
  }

  function statusEvidence(status,api,expanded) {
    const {weeks,today,ratio,baseline,newest,prior,delta,signals,measurable,flags,activeDays,label}=status;
    const metric=(name,value,note)=>'<div><dt>'+esc(name)+'</dt><dd>'+esc(value)+'<small>'+esc(note)+'</small></dd></div>';
    const span=(start,end)=>shortDay(start)+" – "+shortDay(end);
    const reading=row=>row ? fmt(row.vo2,1)+" on "+dateText(row.date) : "No reading";
    const describeSignal=(signal,rule)=>{
      const {key,value,baseline,days,flag}=signal;
      const show=n=>key==="sleepMinutes"?api.duration(n):fmt(n,1)+(key==="hrv"?" ms":" bpm");
      const figure=value!==null && baseline!==null ?
        show(value)+" vs "+show(baseline)+" · "+signed((value/baseline-1)*100,1)+"%" :
        value!==null ? show(value)+" · baseline pending" : baseline!==null ? "Missing today · baseline "+show(baseline) : "Missing today";
      const assessment=value!==null && baseline!==null ? (flag?"Flagged":"Within threshold") : "Unavailable";
      return '<div><dt>'+recoveryLabels[key]+'</dt><dd>'+esc(figure)+'<small>'+esc(assessment+" · "+rule+" · "+days+" baseline readings")+'</small></dd></div>';
    };
    const outcomes={
      Productive:"The cycling estimate rose while weekly stress stayed within the comparison band. The available data supports an improving aerobic trend.",
      Maintaining:delta===null?"Your recent workload is in range. Without two well-timed cycling estimates, the model can describe load stability but cannot establish whether fitness changed.":"Your workload is in range and the cycling estimate moved less than the status threshold.",
      Recovery:"The drop in load is consistent with a lighter training week, a taper, or a break. The calendar context matters when interpreting it.",
      Detraining:"Lower recorded load and a lower cycling estimate occurred together. Check whether the period was a deliberate taper, travel, or a break in syncing before interpreting it as fitness loss.",
      Overreaching:"Higher load coincides with deviations in at least two recovery signals today. The label describes a short-term pattern and does not establish how long it will last.",
      "High load":measurable<2?"Recorded load rose sharply. Today’s recovery coverage is too thin to confirm a multi-signal change.":"Recorded load rose sharply. The available recovery readings did not meet the trigger for switching to Overreaching.",
      Unproductive:"The cycling estimate decreased while recorded load stayed in its comparison band. Look for repeated changes under comparable conditions before inferring a decline.",
      "Insufficient history":"Several competing explanations remain possible when recent activity coverage is sparse. Check the date ranges below for gaps."
    };
    const change=ratio===null?"":signed((ratio-1)*100,1)+"% vs baseline";
    const max=Math.max(1,...weeks.map(w=>w.load));
    const history=weeks.map((week,i)=>{
      const date=span(week.start,week.end);
      const coverage=week.days.size+" of 7 days · "+week.sessions+(week.sessions===1?" session":" sessions")+
        (week.estimated?" · "+week.estimated+" estimated":"");
      return '<li><div><strong>'+esc(date)+'</strong><small>'+esc((i===0?"Current · ":"")+coverage)+'</small></div>'+
        '<span class="status-track" aria-hidden="true"><i style="width:'+week.load/max*100+'%"></i></span><b>'+fmt(week.load,1)+'</b></li>';
    }).join("");
    const rules=statusRules.map(([statusName,condition])=>'<div'+(statusName===label?' class="is-triggered"':'')+'><dt>'+
      esc(statusName)+(statusName===label?' <small>Applied</small>':'')+'</dt><dd>'+esc(condition)+'</dd></div>').join("");
    return '<details id="status-evidence" class="status-evidence"'+(expanded?" open":"")+'><summary>Why this status?</summary><p>'+esc(outcomes[label])+'</p>'+
      '<div class="status-evidence-grid"><section><h3>Training load</h3><dl class="status-facts">'+
      metric("Recent 7 days",fmt(weeks[0].load,1)+" points",span(weeks[0].start,weeks[0].end))+
      metric("Previous 3 weeks",fmt(baseline,1)+" points/week",span(weeks[3].start,weeks[1].end))+
      metric("Load comparison",ratio===null?"Unavailable":fmt(ratio,2)+"× baseline",change || activeDays+" days with recorded load")+
      '</dl><ol class="status-load-history">'+history+'</ol><p>Recorded and reconstructed stress scores enter the weekly sums. When stress is missing, Switchback estimates it using duration and cycling power relative to working FTP, or the sport and duration when power is unavailable. Scheduled workouts and today’s partial load are excluded.</p></section>'+
      '<section><h3>Aerobic trend &amp; recovery</h3><dl class="status-facts">'+
      metric("Cycling VO₂ max change",delta===null?"Unavailable":signed(delta,1)+" ml/kg/min",delta===null?"Requires one reading in each window":"Change between dated device estimates")+
      metric("Recent cycling estimate",reading(newest),span(P.offset(today,-6),today))+
      metric("Earlier cycling estimate",reading(prior),span(P.offset(today,-34),P.offset(today,-14)))+
      '</dl><h4>Today’s recovery · '+measurable+' of '+signals.length+' comparable readings · '+flags+' flagged</h4>'+
      '<dl class="status-signals">'+describeSignal(signals.find(s=>s.key==="hrv"),"flags below 78% of baseline")+
      describeSignal(signals.find(s=>s.key==="sleepMinutes"),"flags below 72% of baseline")+
      describeSignal(signals.find(s=>s.key==="restingHR"),"flags above 112% of baseline")+
      '</dl><p>Each baseline is the median of available readings from the previous 28 days, with at least seven needed per metric. A missing reading remains unavailable. Load can still be assessed when VO₂ max or recovery readings are sparse.</p></section></div>'+
      '<details class="status-method"><summary>Decision rules, assumptions, and references</summary>'+
      '<p>Switchback divides the most recent seven complete days of load by the mean of the three preceding seven-day totals. The windows do not overlap. The rules below run from top to bottom and use unrounded values. The thresholds are Switchback settings, and nearby values can land in different categories.</p>'+
      '<dl class="status-rules">'+rules+'</dl>'+
      '<h4>How to interpret the evidence</h4><p>The wearable’s cycling VO₂ max is an estimate. Power and heart-rate sensor quality, effort conditions, body mass, and how often the device updates can all affect the comparison. Two samples describe change, with limited evidence about its cause. Travel, illness, and poor sleep can also affect recovery measures. Missing activity imports can mimic a lighter week.</p>'+
      '<p>The workload ratio describes a change in exposure. It has limited value as a standalone predictor of injury or performance. Fitness and fatigue below use separate 42-day and 7-day weighted series. Today’s workout recommendation also considers session spacing, recent workload and your adaptive settings, so it can differ from the trend status.</p>'+
      '<ul class="status-sources"><li><a href="https://www.garmin.com/en-US/blog/fitness/garmin-training-status-and-how-to-use-it/" target="_blank" rel="noopener noreferrer">Garmin · Training status and cycling VO₂ max</a></li>'+
      '<li><a href="https://pubmed.ncbi.nlm.nih.gov/24578692/" target="_blank" rel="noopener noreferrer">Buchheit · Heart-rate measures and training monitoring</a></li>'+
      '<li><a href="https://pubmed.ncbi.nlm.nih.gov/32502973/" target="_blank" rel="noopener noreferrer">Impellizzeri et al. · Limits of workload ratios</a></li></ul></details></details>';
  }
  function readinessSummary(state,api) {
    const today=api.today;
    const forecast=api.replan(state.workouts);
    const signal=forecast.days[today];
    const signals=window.RideAdaptive.wellnessSignals(state.wellness,today);
    const recent=P.periodRows(state.activities.map(row=>window.RideAdaptive.inTimeZone(row)),today,28);
    const evaluable=signals.filter(s=>s.value && s.baseline);
    const enabled=state.settings.adaptive?.fatigueDetection!==false;
    const hasLoad=recent.some(r=>P.positive(r.minutes) || P.positive(r.tss));
    const hasRecent=recent.some(r=>r.date>=P.offset(today,-7));
    const usable=hasRecent || evaluable.length>=2 || (hasLoad && signal.level!=="normal");
    const scheduledToday=forecast.workouts.filter(w=>w.date===today && !window.RideAdaptive.isPaused?.(w));
    const plannedRest=scheduledToday.length>0 && scheduledToday.every(w=>
      w.type==="rest" && (w.adaptive?.base?.type || w.type)==="rest");
    if (plannedRest) {
      let explanation="Your calendar schedules a full day off the bike.";
      if (!enabled) explanation+=" Fatigue detection is off.";
      else if (usable && signal.level==="rest") explanation+=" "+signal.reason;
      return {today,signals,forecast,assessment:"Full rest",explanation,level:"rest"};
    }
    const assessment=!enabled?"Fatigue detection is off":!usable?"Insufficient recent data":levelNames[signal.level];
    const explanation=!enabled?"Turn on fatigue detection under Settings → Adaptive rides to see the planner’s recommendation.":!usable?
      "A recent activity or two recovery readings with personal baselines are needed to assess today.":signal.reason;
    return {today,signals,forecast,assessment,explanation,level:enabled && usable ? signal.level : null};
  }
  function workoutGuidance({assessment,explanation,level}) {
    return '<strong>'+esc(assessment)+'</strong><p>'+esc(explanation)+'</p>'+
      '<div class="rp-readiness-scale">'+Object.entries({rest:"Rest",easy:"Easy",reduce:"Reduce",normal:"As planned"}).map(([key,text])=>
        '<span'+(key===level?' class="rp-current"':'')+'>'+text+'</span>').join("")+'</div>';
  }
  function recoveryFactors(signals,api) {
    const formatSignal=(s,v)=>v==null?"—":s.key==="sleepMinutes"?api.duration(v):fmt(v,1)+(s.key==="hrv"?" ms":" bpm");
    return signals.map(s=>'<article class="rp-factor"><h3>'+esc(recoveryLabels[s.key])+'</h3><strong>'+esc(formatSignal(s,s.value))+'</strong><p>'+
      esc(!s.value?"No reading today":!s.baseline?"Building baseline":s.flag?"Outside usual range":"Within model range")+'</p><small>'+
      esc(s.baseline?'28-day baseline '+formatSignal(s,s.baseline)+' · '+s.days+' readings':s.days+' of 7 readings needed for baseline')+'</small></article>').join("");
  }
  function readiness(root,state,status,activities,api) {
    const expanded=root.querySelector("#status-evidence")?.open;
    const summary=readinessSummary(state,api);
    const {today,signals,forecast}=summary;
    const ftp=state.settings.ftp;
    const recorded=new Map(), scheduled=new Map();
    const add=(map,date,row)=>{
      if (!map.has(date)) map.set(date,[]);
      map.get(date).push(row);
    };
    for (const row of activities) add(recorded,window.RideAdaptive.recordedRideStart(row)?.date || row.date,row);
    for (const row of forecast.workouts) {
      if (row.date>=today && row.type!=="rest" && row.followUp?.choice!=="replace") add(scheduled,row.date,row);
    }
    const first=[...recorded.keys()].reduce((earliest,date)=>date<earliest && Number.isFinite(P.stamp(date))?date:earliest,today);
    const model={today,first,through:preferences.fitThrough && preferences.fitThrough<=today ? preferences.fitThrough : today,ftp,forecast:forecast.days,activities,recorded,scheduled,duration:api.duration,pending:forecast.days[today]?.plannedLoad || 0};
    root.innerHTML='<div class="sl-page"><article class="sl-box rp-card ready-overview" id="readiness-status" tabindex="-1"><div class="rp-hero" data-status-tone="'+statusTone(status.label)+'"><span class="rp-kicker">Training status · Switchback estimate</span><h2>'+esc(status.label)+'</h2><p>'+esc(status.reason)+'</p></div>'+
      '<div><h3>Today’s workout</h3>'+workoutGuidance(summary)+'</div>'+statusEvidence(status,api,expanded)+'</article>'+
      panel("Today’s recovery factors",'<div class="rp-factors">'+recoveryFactors(signals,api)+'</div>'+
        '<div class="rp-section-head"><a class="home-link" data-nav="health" href="#health">Compare recovery and rides</a>'+
        '<a class="home-link" data-nav="cycling-load" href="#cycling-load">View cycling load</a></div>')+
      '<section class="sl-box rp-card fit-card" id="readiness-load" tabindex="-1" aria-label="Fitness and daily stress">'+fitnessMarkup(model)+'</section></div>';
    const section=root.querySelector("#readiness-load");
    bindFitness(section,model);
  }
  function home(root,state,activities,wellness,status,api) {
    const today=api.today;
    const latestLoad=P.fitnessHistory(activities,today,today,state.settings.ftp,window.RideAdaptive).at(-1);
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
    const todayList=scheduled.map(w=>detail("workout",w.id,w.title,[w.plannedRide?.startTime && w.plannedRide.startTime+" "+window.RidePlanner.clock.label(),
      w.type==="rest"?"Rest day":api.duration(w.minutes),w.minutes>0?fmt(window.RidePlanner.stress(w))+" planned TSS":null].filter(Boolean).join(" · ")))
      .concat(recent.filter(a=>a.date===today).map(a=>detail("activity",a.id,a.title,"Recorded · "+activityMeta(a))));
    const todayCard='<article class="sl-box home-card home-today"><h3>Today’s sessions</h3>'+
      (todayList.length?todayList.join(""):'<p>No sessions on the calendar today.</p>')+link("calendar","Open today in Calendar","data-home-today")+'</article>';
    const statusCard='<article class="sl-box home-card"><h3>Training status</h3><strong class="home-feature" data-status-tone="'+statusTone(status.label)+'">'+esc(status.label)+'</strong><small>Switchback estimate</small><p>'+
      esc(status.reason)+'</p>'+sectionLink("readiness","readiness-status","View readiness")+'</article>';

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
      const label=day+", "+shortDay(d.date)+" · "+api.duration(d.minutes);
      return '<li><button type="button" aria-label="'+esc(label)+'" aria-pressed="'+(d.date===today)+'"><span><i style="height:'+Math.round(d.minutes/peak*100)+'%"></i></span><small>'+esc(day)+'</small></button></li>';
    }).join("");
    const bikeCard='<article class="sl-box home-card"><h3>Cycling · last 7 days</h3><strong class="home-feature">'+distance+' <small>mi</small></strong>'+
      '<p>'+cycling.length+(cycling.length===1?' ride':' rides')+' · '+esc(api.duration(minutes))+(kmRows.length<cycling.length?' · partial distance':'')+'</p>'+
      '<ul class="home-bars" aria-label="Daily cycling time">'+bars+'</ul><small data-home-reading>Today · '+esc(api.duration(days.at(-1).minutes))+'</small>'+
      sectionLink("activities","activity-list","View activity log")+'</article>';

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
      tile("Fitness",latestLoad?fmt(latestLoad.fitness,1):"—","42-day weighted load · through today","readiness","readiness-load")
    ].join("");
    const recentList=recorded.slice(0,4).map(a=>detail("activity",a.id,a.title,dateLabel(a.date)+" · "+activityMeta(a))).join("");
    const next=api.goalEvent(true);
    const countdown=next?Math.round((P.stamp(next.date)-P.stamp(today))/P.dayMs):0;
    const eventCard='<article class="sl-box home-card"><h2>Goal event</h2>'+
      (next?detail("workout",next.id,next.title,[dateText(next.date),countdown===1?"Tomorrow":countdown?"In "+countdown+" days":"Today",next.venue].filter(Boolean).join(" · ")):
        '<p>No upcoming goal event.</p>')+link("calendar","View calendar")+'</article>';
    root.innerHTML='<div class="sl-page home-page"><section class="home-focus" aria-label="Training overview">'+todayCard+statusCard+bikeCard+
      '</section><section class="home-glance" aria-label="Rider metrics">'+glance+'</section>'+
      '<div class="home-bottom"><section class="sl-box home-card"><h2>Recent activities</h2>'+
      (recentList || '<p>Your recorded activities will appear here.</p>')+link("activities","Open activity log")+'</section>'+eventCard+'</div></div>';
    const buttons=root.querySelectorAll?.(".home-bars button") || [];
    const reading=root.querySelector("[data-home-reading]");
    for (const button of buttons) {
      const inspect=()=>{
        if (button.getAttribute("aria-pressed")==="true") return;
        for (const b of buttons) b.setAttribute("aria-pressed",b===button);
        reading.textContent=button.getAttribute("aria-label");
      };
      button.onpointerenter=event=>{if (event.pointerType!=="touch") inspect();};
      button.onfocus=button.onclick=inspect;
    }
  }

  function render(view,root,state,activities,reports,api) {
    const wellness=api.reportWellness();
    const all=activities;
    if (view==="power") {
      power(root,all.filter(P.isCycling),wellness,reports,state.settings.ftp,api);
      return;
    }
    const status=trainingStatus(all,wellness,api.today,state.settings.ftp);
    if (view==="readiness") readiness(root,state,status,all,api);
    if (view==="home") home(root,state,all,wellness,status,api);
  }
  window.RideReports={render,healthTrends};
})();
