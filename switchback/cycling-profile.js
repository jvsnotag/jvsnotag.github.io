/* Rolling comparisons use recorded efforts only. No workout targets are
   promoted to measured peaks, or used to recreate earlier FTP readings. */
(function(root,factory) {
  if (typeof module==='object' && module.exports) module.exports=factory(require('./performance.js'));
  else root.CyclingProfile=factory(root.RidePerformance);
})(globalThis,function(P) {
  'use strict';
  const spans=[1,2,5,10,15,20,30,60,120,180,300,600,1200,1800,2700,3600,5400,7200,10800,14400,18000];
  const anchors={5:'Sprint',60:'Anaerobic',300:'Aerobic',1200:'Sustained',3600:'Hour power',7200:'Endurance'};
  const abilities=[[5,'Sprint'],[60,'Anaerobic'],[300,'Aerobic'],[3600,'Endurance']];
  const fields={
    ftp:['Recorded FTP','W','The threshold stored with each ride. A change can reflect a settings update.'],
    eftp:['Estimated FTP','W','Rolling power estimate from Intervals.icu. This does not change your workout targets.'],
    vo2:['Cycling VO₂ max','ml/kg/min','Recorded cycling estimates from your connected device.'],
    criticalPower:['Critical power','W','Rolling estimate supplied by Intervals.icu.'],
    thresholdHR:['Threshold HR','bpm','The heart rate threshold stored with your rides.'],
    powerHRZ2:['Z2 power / HR','W/bpm','Power per heartbeat in zone 2, as reported by Intervals.icu. Compare rides in similar conditions.'],
    hrr:['HR recovery','bpm','Reported fall in heart rate after an effort. Check the recovery duration on the ride before comparing.'],
    best20:['Best 20-minute power','W','Highest recorded 20-minute average on each day with a qualifying ride.'],
    rollingWPrime:['Rolling W′','kJ','Estimated work capacity above critical power, supplied by Intervals.icu.']
  };
  const num=(v,d=0)=>Number.isFinite(v)?v.toLocaleString('en-US',{maximumFractionDigits:d}):'—';
  const date=d=>new Date(P.stamp(d)).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
  const esc=v=>String(v??'').replace(/[&<>"']/g,s=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[s]);
  function zoneTotals(rows,key) {
    const seconds=Array(9).fill(0),counts=Array(9).fill(0);
    let total=0,count=0;
    for (const row of rows) {
      const z=row[key];
      if (!z) continue;
      let supplied=false;
      for(let i=0;i<seconds.length;i++) {
        const v=z[i+1];
        if (!P.positive(v)) continue;
        seconds[i]+=v;total+=v;counts[i]++;supplied=true;
      }
      if(supplied) count++;
    }
    return {seconds,counts,total,count};
  }
  function timedPeak(ride,seconds) {
    const watts=ride.powerPeaks?.[seconds];
    if(!Number.isSafeInteger(seconds)||seconds<1||!P.positive(watts)) return;
    if(P.positive(ride.minutes)&&seconds>ride.minutes*60+1) return;
    return watts;
  }
  // Compare each effort with the threshold on that ride. Today's working
  // FTP could differ from the rider's recorded threshold at the time.
  function thresholdEffort(rides) {
    let best=null,covered=0;
    for(const ride of rides) {
      if(!P.isCycling(ride)||!P.positive(ride.ftp)) continue;
      let supplied=false;
      for(const key of Object.keys(ride.powerPeaks||{})) {
        const seconds=Number(key),watts=timedPeak(ride,seconds);
        if(!watts) continue;
        supplied=true;
        if(watts<ride.ftp||best&&seconds<=best.seconds) continue;
        best={seconds,watts,ftp:ride.ftp,id:ride.id,title:ride.title,date:ride.date};
      }
      if(supplied) covered++;
    }
    return {best,covered};
  }
  function profile(rows,wellness,today,days,unit='W') {
    const start=P.offset(today,1-days),prior=P.offset(start,-days);
    const rides=rows.filter(r=>P.isCycling(r)&&r.date>=prior&&r.date<=today)
      .sort((a,b)=>a.date.localeCompare(b.date)||String(a.startLocal||a.startTime||'').localeCompare(String(b.startLocal||b.startTime||'')));
    const now=rides.filter(r=>r.date>=start),before=rides.filter(r=>r.date<start);
    const current=P.powerCurve(now,wellness,unit,spans);
    const previous=P.powerCurve(before,wellness,unit,spans);
    const ability={current:unit==='W'?current:P.powerCurve(now,wellness,'W',spans),
      previous:unit==='W'?previous:P.powerCurve(before,wellness,'W',spans)};
    const threshold={current:thresholdEffort(now),previous:thresholdEffort(before)};
    const history={},best20Rides=new Map();
    for (const key of Object.keys(fields)) {
      const daily=new Map();
      if(key==='vo2') for(const w of wellness) {
        if(w.date>=prior && w.date<=today && P.positive(w.vo2)) daily.set(w.date,w.vo2);
      }
      for(const r of rides) {
        if(key==='best20') {
          const value=timedPeak(r,1200);
          if(value>(daily.get(r.date)||0)) {
            daily.set(r.date,value);
            best20Rides.set(r.date,r);
          }
        } else if(P.positive(r[key])) daily.set(r.date,key==='rollingWPrime'?r[key]/1000:r[key]);
      }
      if (daily.size) history[key]=[...daily].sort(([a],[b])=>a.localeCompare(b));
    }
    return {current,previous,now,before,start,prior,today,history,best20Rides,ability,threshold};
  }
  function graph(data,key) {
    const rows=data.history[key];
    if(!rows) return '<p>Recorded FTP and cycling VO₂ max will appear when your device supplies them.</p>';
    const [name,unit,note]=fields[key], digits=key==='powerHRZ2'?2:1;
    const values=rows.map(r=>r[1]),min=Math.min(...values),max=Math.max(...values);
    const margin=Math.max((max-min)*.15, max*.02);
    const left=74,right=706,top=18,bottom=162;
    const X=d=>left+(right-left)*(P.stamp(d)-P.stamp(data.prior))/(P.stamp(data.today)-P.stamp(data.prior));
    const Y=v=>bottom-(v-min+margin)*(bottom-top)/(max-min+2*margin);
    const pts=rows.map(([d,v])=>{
      const title=key==='best20'&&data.best20Rides.get(d)?.title;
      return {x:X(d),y:Y(v),label:date(d)+' · '+name+' '+num(v,digits)+' '+unit+(title?' · '+title:'')};
    });
    const path=pts.map((p,i)=>(i?'L':'M')+p.x.toFixed(2)+' '+p.y.toFixed(2)).join(' ');
    const grid=[0,.5,1].map(f=>{
      const v=max+margin-f*(max-min+2*margin),y=Y(v);
      return '<path d="M'+left+' '+y+' H'+right+'"/><text x="65" y="'+(y+6)+'" text-anchor="end">'+num(v,digits)+'</text>';
    }).join('');
    return '<svg class="cp-history" viewBox="0 0 720 205" role="img" aria-label="'+esc(name)+'" data-inspect data-top="'+top+'" data-bottom="'+bottom+'" data-points="'+esc(JSON.stringify(pts))+'">'+
      '<rect fill="var(--soft)" x="'+left+'" y="'+top+'" width="'+(X(data.start)-left)+'" height="'+(bottom-top)+'"/><g class="cp-grid">'+grid+'</g>'+
      '<path d="'+path+'" fill="none" stroke="var(--pine)" stroke-width="2" vector-effect="non-scaling-stroke"/>'+
      pts.map(p=>'<circle cx="'+p.x+'" cy="'+p.y+'" r="'+(pts.length<40?3:1.7)+'" fill="var(--pine)"/>').join('')+
      [[data.prior,'start'],[data.start,'middle'],[data.today,'end']].map(([d,a])=>'<text x="'+X(d)+'" y="193" text-anchor="'+a+'">'+date(d).replace(/, (\d{4})$/, '<tspan class="cp-year">, $1</tspan>')+'</text>').join('')+
      '</svg><p>'+note+' Shading marks the previous period.'+(key==='best20'?'':' Points show the last available value each day.')+'</p>';
  }
  function zoneChart(data,sensor) {
    const isPower=sensor==='powerZoneSeconds';
    const cur=zoneTotals(data.now,sensor),prev=zoneTotals(data.before,sensor);
    if(!cur.total && !prev.total) return '<p>No recorded '+(isPower?'power':'heart rate')+' zone times for these dates.</p>';
    const time=s=>s<60?num(s)+'s':Math.floor(s/3600)?Math.floor(s/3600)+'h '+Math.floor(s%3600/60)+'m':Math.floor(s/60)+'m '+Math.round(s%60)+'s';
    const share=(s,t)=>t?num(s/t*100,1)+'%':'—';
    const lines=cur.seconds.map((s,i)=>{
      const p=prev.seconds[i];
      if(!s && !p) return '';
      return '<div class="cp-zone"><b>Z'+(i+1)+'</b><div class="cp-bars" style="--zone:var(--zone-'+Math.min(i+1,7)+')"><i style="width:'+(s*100/(cur.total||1))+'%"></i>'+
        '<i style="width:'+(p*100/(prev.total||1))+'%"></i></div><span>'+(cur.total?time(s):'—')+'<small>'+share(s,cur.total)+'</small></span><span>'+(prev.total?time(p):'—')+
        '<small>'+share(p,prev.total)+'</small></span></div>';
    }).join('');
    return '<p>'+cur.count+' of '+data.now.length+' current rides and '+prev.count+' of '+data.before.length+' previous rides supplied zone times.</p>'+
      '<div class="cp-zone cp-head"><span></span><span>Share of time</span><span>Current</span><span>Previous</span></div>'+lines+
      '<p>Zones follow the recording device or provider. Limits can vary between rides.'+(isPower?' Overlapping sweet spot time is excluded.':'')+'</p>';
  }
  function abilityPanel(data) {
    if(!abilities.some(([s])=>data.ability.current[s])) return '';
    const items=abilities.map(([seconds,name])=>{
      const current=data.ability.current[seconds],prior=data.ability.previous[seconds];
      const label='<span>'+name+' · '+P.label(seconds)+'</span>';
      if(!current) return '<div>'+label+'<small>No timed effort</small></div>';
      const change=prior?current.watts-prior.watts:null;
      const delta=change===null?'No prior effort':(change>0?'+':'')+num(change,1)+' W vs. prior';
      return '<button type="button" data-cp-ride="'+esc(current.id)+'" title="'+esc(current.title)+'">'+label+
        '<strong>'+num(current.watts)+' W</strong><small>'+(current.wkg?num(current.wkg,2)+' W/kg':'Weight unavailable')+
        '</small><small>'+delta+'</small><b>'+date(current.date)+' ›</b></button>';
    }).join('');
    return '<section class="cy-card"><h3>Cycling ability</h3>'+
      '<p>Switchback compares your best watts at four durations. Select a result to open the ride.</p>'+
      '<div class="cp-abilities">'+items+'</div>'+
      '<p>W/kg uses the weight on that ride or a weigh-in from the previous 30 days. Each comparison uses the same duration in the previous period.</p></section>';
  }
  function thresholdPanel(data) {
    const row=(group,title)=>{
      const {best,covered}=group;
      if(!best) return '<div><b>'+title+'</b><small>'+(covered?'No peak met FTP':'Missing FTP or timed power')+'</small></div>';
      const span=best.seconds%60===0&&best.seconds%3600!==0?num(best.seconds/60)+' min':
        best.seconds%3600===0?num(best.seconds/3600)+' hr':num(best.seconds)+' sec';
      return '<button type="button" data-cp-ride="'+esc(best.id)+'" title="'+esc(best.title)+'"><b>'+title+'</b>'+
        '<strong>'+span+'</strong><small>'+num(best.watts,1)+' W · FTP '+num(best.ftp,1)+' W</small><b>'+date(best.date)+' ›</b></button>';
    };
    const {current,previous}=data.threshold;
    if(!current.covered&&!previous.covered) return '';
    return '<section class="cy-card"><h3>Longest effort at FTP or above</h3>'+
      '<p>The longest recorded duration with average power at least as high as the FTP saved on that ride.</p>'+
      '<div class="cp-abilities cp-threshold">'+row(current,'Current')+row(previous,'Previous')+'</div>'+
      '<p>'+current.covered+' of '+data.now.length+' current rides and '+previous.covered+' of '+data.before.length+
      ' previous rides included both readings. Your actual limit may be longer because only the recorded durations were checked.</p></section>';
  }
  function peakTable(data,unit,expanded) {
    const fmt=record=>record?num(record.value,unit==='W'?0:2)+' '+unit:'—';
    const present=spans.filter(s=>data.current[s]||data.previous[s]);
    const main=present.filter(s=>anchors[s]);
    const toggle=present.length>8&&main.length>=3;
    const rows=(toggle&&!expanded?main:present).map(seconds=>{
      const cur=data.current[seconds],prev=data.previous[seconds];
      const name=anchors[seconds];
      const gain=cur&&prev?(cur.value/prev.value-1)*100:null;
      const delta=gain===null?'—':(gain>=.05?'+':'')+num(Math.abs(gain)<.05?0:gain,1)+'%';
      const cell=record=>record?'<button type="button" class="cp-record" data-cp-ride="'+esc(record.id)+'" title="'+esc(record.title)+'"><strong>'+fmt(record)+'</strong><small>'+date(record.date)+'</small></button>':'—';
      return '<div class="cp-effort"><div><b>'+(seconds===5400?'90 min':P.label(seconds))+'</b>'+(name?'<small>'+name+'</small>':'')+'</div><div>'+cell(cur)+'</div><div>'+cell(prev)+'</div><span>'+delta+'</span></div>';
    }).join('');
    return rows?(toggle?'<button type="button" class="cy-link cp-expand" data-cp-expand aria-expanded="'+expanded+'">'+
      (expanded?'Show key durations':'Show all '+present.length+' durations')+'</button>':'')+
      '<div class="cp-effort cp-head"><span>Duration</span><span>Current</span><span>Previous</span><span>Change</span></div>'+rows+
      '<p>Choose a power value to open its source ride. Changes reflect your best recorded efforts in each period.'+(unit==='W/kg'?' W/kg requires weight on the ride or in the preceding 30 days.':'')+'</p>':
      '<p>'+(unit==='W/kg'?'No matching weight readings. Select watts to see absolute power.':'This comparison needs timed power efforts. A ride average alone cannot supply them.')+'</p>';
  }
  function render(root,state,api) {
    const today=api.today,base=state.activities,wellness=api.reportWellness?.()||state.wellness||[];
    let days=42,key='',unit='W',sensor='',rows=base,request,expanded=false;
    root.innerHTML='<div class="cy-page cp-page"><header class="cy-top"><div><h2>Training profile</h2><p data-cp-range></p></div>'+
      '<div class="cy-filters"><label>Compare periods<select data-cp-days>'+[28,42,84,180].map(n=>'<option value="'+n+'"'+(n===days?' selected':'')+'>'+n+' days</option>').join('')+'</select></label></div></header>'+
      '<p class="cy-notice" role="status"></p><div class="cp-report"></div></div>';
    const shell=root.firstElementChild,body=shell.querySelector('.cp-report'),notice=shell.querySelector('.cy-notice');
    function paint() {
      const data=profile(rows,wellness,today,days,unit);
      shell.querySelector('[data-cp-range]').textContent=date(data.start)+' – '+date(today)+' vs. '+date(data.prior)+' – '+date(P.offset(data.start,-1));
      const keys=Object.keys(data.history);
      if (!keys.includes(key)) key=keys.find(k=>data.history[k].length>1)||keys[0];
      const activeSensor=sensor || ([...data.now,...data.before].some(r=>r.powerZoneSeconds) ? 'powerZoneSeconds' : 'hrZoneSeconds');
      const last=key?data.history[key].at(-1):null;
      const working=P.positive(state.settings?.ftp)?'Working FTP · '+num(state.settings.ftp)+' W':'Set working FTP';
      body.innerHTML=abilityPanel(data)+'<section class="cy-card"><header class="cy-top"><div><h3>Performance history</h3>'+
        (last?'<p>Latest · <strong>'+num(last[1],key==='powerHRZ2'?2:1)+' '+fields[key][1]+'</strong> on '+date(last[0])+'</p>':'')+'</div>'+
        (keys.length?'<select aria-label="Performance metric" data-cp-metric>'+keys.map(k=>'<option value="'+k+'"'+(key===k?' selected':'')+'>'+fields[k][0]+'</option>').join('')+'</select>':'')+'</header>'+
        graph(data,key)+'<a class="cp-link" href="#settings" data-nav="settings">'+working+'</a></section>'+
        '<div class="cp-columns"><section class="cy-card"><header class="cy-top"><h3>Power by duration</h3><select data-cp-unit aria-label="Power unit"><option>W</option><option'+(unit==='W/kg'?' selected':'')+'>W/kg</option></select></header>'+
        peakTable(data,unit,expanded)+'<a class="cp-link" href="#best-efforts" data-nav="best-efforts">All best efforts</a></section>'+
        '<div class="cp-secondary">'+thresholdPanel(data)+'<section class="cy-card"><header class="cy-top"><h3>Intensity distribution</h3><select data-cp-zone aria-label="Zone type"><option value="powerZoneSeconds">Power</option><option value="hrZoneSeconds"'+(activeSensor==='hrZoneSeconds'?' selected':'')+'>Heart rate</option></select></header>'+
        zoneChart(data,activeSensor)+'<a class="cp-link" href="#totals" data-nav="totals">Totals &amp; zones</a></section></div></div>';
      globalThis.SwitchbackCharts?.bind(body);
    }
    async function fetchRows() {
      request?.abort();
      const controller=request=new AbortController();
      rows=base;notice.textContent='';paint();
      if(!api.activitySummaries) return;
      notice.textContent='Loading connected rides…';
      try {
        const result=await api.activitySummaries(P.offset(today,1-2*days),today,controller.signal);
        if(controller.signal.aborted||!shell.isConnected) return;
        notice.textContent=result.partialCurves?'Connected power curves are incomplete. Showing available efforts.':'';
        if(result.status==='unavailable') throw Error('Unavailable');
        if(result.activities?.length) {
          rows=window.RideTelemetry.mergeActivities(base,result.activities);
          paint();
        }
      } catch {
        if(!controller.signal.aborted && shell.isConnected) notice.textContent='Connected recordings are unavailable. Showing saved rides.';
      }
    }
    shell.onchange=e=>{
      const el=e.target;
      if(el.hasAttribute('data-cp-days')) {days=Number(el.value);fetchRows();return;}
      if(el.hasAttribute('data-cp-metric')) key=el.value;
      else if(el.hasAttribute('data-cp-unit')) unit=el.value;
      else if(el.hasAttribute('data-cp-zone')) sensor=el.value;
      else return;
      paint();
      shell.querySelector('[aria-label="'+el.getAttribute('aria-label')+'"]')?.focus({preventScroll:true});
    };
    shell.onclick=e=>{
      if(e.target.closest('[data-cp-expand]')) {
        expanded=!expanded;paint();
        shell.querySelector('[data-cp-expand]')?.focus({preventScroll:true});
        return;
      }
      const b=e.target.closest('[data-cp-ride]');
      if (b) api.openActivity(b.dataset.cpRide,rows.find(r=>String(r.id)===b.dataset.cpRide));
    };
    fetchRows();
  }
  return {profile,zoneTotals,thresholdEffort,render};
});
