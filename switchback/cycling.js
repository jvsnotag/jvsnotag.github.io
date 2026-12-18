/* Read-only cycling trends. Align consecutive seven-day blocks to the rider's chosen end date. */
(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./performance'),require('./training-totals'),require('./adaptive'));
  else root.SwitchbackCycling = factory(root.RidePerformance,root.TrainingTotals,root.RideAdaptive);
})(globalThis, function(P,T,adaptive) {
  'use strict';
  const positive=P.positive, valid=n=>Number.isFinite(n) && n>=0;
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const number=(v,d=0)=>v.toLocaleString('en-US',{maximumFractionDigits:d});
  const dateFmt=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
  const shortFmt=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
  const label=(day,short=false)=>(short?shortFmt:dateFmt).format(P.stamp(day));
  const dates=(start,end)=>label(start,start.slice(0,4)===end.slice(0,4))+' – '+label(end);
  const duration=value=>{
    const n=Math.round(value);
    return n>=60?Math.floor(n/60)+'h '+String(n%60).padStart(2,'0')+'m':n+' min';
  };
  const moving=T.movingMinutes;
  const power=r=>r.avgPower??r.avgWatts;
  const mi=km=>km/1.609344, ft=m=>m/.3048;
  const source=r=>r.source || (/^garmin-/.test(r.id)?'Garmin Connect':'Imported recording');
  const settings=['Indoor','Outdoor','Unspecified'];
  const ranges=[4,12,26,52];
  const metrics=[
    // key, name, unit, summary, number of decimal places, reading, accept zero
    ['minutes','Moving time','min','sum',0,moving,true],
    ['distance','Distance','mi','sum',1,r=>valid(r.km)?mi(r.km):null,true],
    ['ascent','Climbing','ft','sum',0,r=>valid(r.ascent)?ft(r.ascent):null,true],
    ['tss','Training load','TSS','sum',0,null,true],
    ['rides','Rides','','count',0],
    ['speed','Average speed','mph','weighted',1,r=>valid(r.speed)?mi(3.6*r.speed):valid(r.km)&&positive(moving(r))?mi(r.km)*60/moving(r):null,true],
    ['avgPower','Average power','W','weighted',0,power,true],
    ['np','Ride normalized power','W','weighted',0,null,true],
    ['cadence','Average cadence','rpm','weighted',0,null,true],
    ['avgHR','Average heart rate','bpm','weighted',0],
    ['maxHR','Peak heart rate','bpm','max',0],
    ['intensityFactor','Intensity','% FTP','weighted',1,r=>valid(r.intensityFactor)?100*r.intensityFactor:positive(r.ftp)&&valid(r.np)?100*r.np/r.ftp:null,true],
    ['efficiency','Efficiency factor','W/bpm','weighted',2,r=>valid(r.efficiency)?r.efficiency:positive(r.avgHR)&&valid(r.np)?r.np/r.avgHR:null,true],
    ['variability','Variability index','','weighted',2,r=>valid(r.variability)?r.variability:valid(r.np)&&positive(power(r))?r.np/power(r):null,true],
    ['trainingEffect','Aerobic training effect','','average',1,null,true],
    ['anaerobicEffect','Anaerobic training effect','','average',1,null,true],
    ['rpe','Perceived effort','','average',1],
    ['workKj','Mechanical work','kJ','sum',0,null,true],
    ['workAboveFtpKj','Work above FTP','kJ','sum',0,null,true],
    ['kcal','Energy burned','kcal','sum',0,null,true],
    ['carbsUsed','Carbohydrate used','g','sum',0,null,true],
    ['carbsIngested','Carbohydrate consumed','g','sum',0,null,true],
    ['garminLoad','Garmin exercise load','','sum',0,null,true],
    ['trimp','Training impulse','TRIMP','sum',0,null,true],
    ['maxPower','Peak power','W','max',0,null,true],
    ['maxSpeed','Peak speed','mph','max',1,r=>valid(r.maxSpeed)?mi(3.6*r.maxSpeed):null,true],
    ['maxCadence','Peak cadence','rpm','max',0,null,true],
    ['avgLeftBalance','Left pedal balance','%','weighted',1,r=>r.avgLeftBalance<=100?r.avgLeftBalance:null,true],
    ['avgRespirationRate','Breathing rate','br/min','weighted',1],
    ['descent','Descending','ft','sum',0,r=>valid(r.descent)?ft(r.descent):null,true],
    ['lapCount','Laps','','sum',0,null,true],
    ['jumpCount','Jumps','','sum',0,null,true],
    ['moderateMinutes','Moderate intensity','min','sum',0,null,true],
    ['vigorousMinutes','Vigorous intensity','min','sum',0,null,true],
    ['waterEstimated','Estimated sweat loss','ml','sum',0,null,true],
    ['waterConsumed','Fluid consumed','ml','sum',0,null,true],
    ['caloriesConsumed','Energy consumed','kcal','sum',0,null,true],
    ['coastingMinutes','Coasting time','min','sum',1,r=>valid(r.coastingSeconds)?r.coastingSeconds/60:null,true],
    ['max20','Best 20-minute power','W','max',0,r=>positive(r.minutes)&&r.minutes*60+1<1200?null:r.powerPeaks?.[1200]],
    ['ftp','Recorded FTP','W','max',0]
  ].map(([key,name,unit,mode,precision,read,zero])=>({key,name,unit,mode,precision,read:read || (r=>r[key]),valid:zero?valid:positive}));
  const byKey=Object.fromEntries(metrics.map(m=>[m.key,m]));
  const modes={sum:'Total',count:'Total',weighted:'Time-weighted average',average:'Ride average',max:'Highest reading'};
  function formatted(m,v) {
    if (!valid(v)) return '—';
    if (m.key==='minutes') return duration(v);
    return number(v,m.precision)+(m.unit?' '+m.unit:'');
  }
  function change(m,cur,prev) {
    if (!valid(cur) || !valid(prev)) return '—';
    const delta=Number((cur-prev).toFixed(m.precision));
    return delta===0?'No change':(delta>0?'+':'−')+formatted(m,Math.abs(delta));
  }
  function summarize(rows) {
    const result={};
    for (const m of metrics) {
      if (m.mode==='count') {result[m.key]={value:rows.length,count:rows.length};continue;}
      let total=0,weight=0,count=0;
      for (const r of rows) {
        const v=m.read(r);
        if (!m.valid(v)) continue;
        if (m.mode==='weighted') {
          if (!positive(moving(r))) continue;
          total+=v*moving(r);weight+=moving(r);
        } else if (m.mode==='max') total=Math.max(total,v);
        else total+=v;
        count++;
      }
      result[m.key]={value:!count?null:m.mode==='weighted'?total/weight:m.mode==='average'?total/count:total,count};
    }
    return result;
  }
  function windows(end,weeks) {
    const bounds=T.periodBounds({range:String(weeks*7),end},end);
    const {start,prevStart,prevEnd}=bounds;
    // Limit each request to one year, even when comparing two full seasons.
    const requests=weeks<=26?[[prevStart,end]]:[[prevStart,prevEnd],[start,end]];
    return {...bounds,requests};
  }
  function report(rows,end,weeks=12,environment='All') {
    const bounds=windows(end,weeks);
    const rides=rows.filter(r=>P.isCycling(r) && r.date>=bounds.prevStart && r.date<=end &&
      Number.isFinite(P.stamp(r.date)) && P.offset(r.date,0)===r.date && (environment==='All' || T.environment(r)===environment))
      .sort((a,b)=>a.date.localeCompare(b.date) || String(a.startTime || a.startLocal || '').localeCompare(String(b.startTime || b.startLocal || '')));
    function period(start,through) {
      const selected=rides.filter(r=>r.date>=start && r.date<=through);
      const blocks=Array.from({length:weeks},(_,i)=>({start:P.offset(start,i*7),end:P.offset(start,i*7+6),rows:[]}));
      const origin=P.stamp(start);
      for (const row of selected) blocks[Math.floor((P.stamp(row.date)-origin)/(7*P.dayMs))].rows.push(row);
      for (const b of blocks) b.stats=summarize(b.rows);
      return {start,end:through,rows:selected,blocks,stats:summarize(selected)};
    }
    const current=period(bounds.start,end),prior=period(bounds.prevStart,bounds.prevEnd);
    const mix=settings.map(name=>({name,count:current.rows.filter(r=>T.environment(r)===name).length}));
    const activeWeeks=current.blocks.filter(b=>b.rows.length).length;
    const days=Array.from(new Set(current.rows.map(r=>r.date)));
    let longest=0,streak=0,previous;
    for (const d of days) {
      streak=previous && d===P.offset(previous,1)?streak+1:1;
      previous=d;longest=Math.max(longest,streak);
    }
    const records=[];
    for (const [key,title] of [['distance','Farthest ride'],['minutes','Longest ride'],['ascent','Most climbing'],['tss','Highest load']]) {
      const metric=byKey[key];
      let best;
      for (const row of current.rows) {
        const value=metric.read(row);
        if (positive(value) && (!best || value>best.value)) best={row,value};
      }
      if (best) records.push({...best,title,metric});
    }
    return {current,prior,mix,records,activeWeeks,days:days.length,longest};
  }
  function csvText(data) {
    const list=metrics.filter(m=>data.current.stats[m.key].count || data.prior.stats[m.key].count);
    const rows=[['Period','Start','End',...list.flatMap(m=>[m.name+(m.unit?' ('+m.unit+')':''),m.name+' coverage (rides)']),'Estimated load (rides)']];
    for (const [name,period] of [['Selected',data.current],['Previous',data.prior]]) {
      for (const b of period.blocks) rows.push([name,b.start,b.end,...list.flatMap(m=>{
        const stat=b.stats[m.key];
        return [stat.value==null?'':Number(stat.value.toFixed(3)),stat.count];
      }),b.rows.filter(estimated).length]);
    }
    // Only fixed metric names, validated dates and computed numbers enter this export.
    return rows.map(r=>r.map(v=>'"'+v+'"').join(',')).join('\r\n');
  }
  const estimated=r=>/estimat|reconstruct/i.test(r.tssSource || '');
  function exportWeeks(data) {
    const a=document.createElement('a');
    const href=URL.createObjectURL(new Blob([csvText(data)],{type:'text/csv;charset=utf-8'}));
    a.download='switchback-cycling-'+data.current.start+'-'+data.current.end+'.csv';
    a.href=href;a.click();setTimeout(()=>URL.revokeObjectURL(href),1000);
  }

  function render(root,state,api) {
    const today=api.today, base=api.reportActivities?.() || state.activities || [];
    let weeks=12,end=today,environment='All',key='minutes',index=weeks-1;
    let rows=base,data,request,revision=0;
    const options=values=>values.map(v=>'<option>'+v+'</option>').join('');
    root.innerHTML='<div class="cy-page">'+
      '<header class="cy-top"><div><h2>Cycling trends</h2><p data-cy-period></p></div>'+
      '<div class="cy-filters"><label>Period<select data-cy-filter="weeks">'+ranges.map(n=>'<option value="'+n+'"'+(n===weeks?' selected':'')+'>'+n+' weeks</option>').join('')+'</select></label>'+
      '<label>Through<input type="date" data-cy-filter="end" value="'+end+'" max="'+today+'"></label>'+
      '<label>Setting<select data-cy-filter="setting"><option value="All">All rides</option>'+options(settings)+'</select></label>'+
      '<button type="button" class="button" data-cy-export>Export CSV</button></div></header>'+
      '<p role="status" class="cy-notice"></p><div data-cy-body></div></div>';
    const shell=root.firstElementChild, find=s=>shell.querySelector(s), body=find('[data-cy-body]'), notice=find('.cy-notice');
    const rideLink=r=>'<button type="button" class="cy-link" data-cy-ride="'+esc(r.id)+'">'+esc(r.title || 'Ride')+'</button>';
    const known=m=>m.key==='rides' || data.current.stats[m.key].count || data.prior.stats[m.key].count;
    const read=(p,m)=>p.stats[m.key].value;
    const comparison=m=>{
      const {current,prior}=data;
      if (m.mode==='sum' && [current,prior].some(p=>p.stats[m.key].count<p.rows.length)) return '—';
      return change(m,read(current,m),read(prior,m));
    };
    function renderCards() {
      const {current}=data;
      const shown=metrics.filter(m=>current.stats[m.key].count).slice(0,4);
      return '<div class="cy-highlights">'+shown.map(m=>{
        const now=read(current,m);
        const note=current.stats[m.key].count<current.rows.length?current.stats[m.key].count+' of '+current.rows.length+' rides':comparison(m);
        return '<button type="button" class="cy-card cy-stat" data-cy-chart="'+m.key+'" aria-pressed="'+(m.key===key)+'"><span>'+m.name+'</span><strong>'+formatted(m,now)+'</strong><small>'+(note==='—'?'No comparison':note)+'</small></button>';
      }).join('')+'</div>';
    }
    function breakdown() {
      const {mix,current,activeWeeks,days,longest}=data;
      return '<section class="cy-card cy-summary"><h3>Consistency</h3><dl>'+[[activeWeeks+' / '+weeks,'Weeks ridden'],[days,'Riding days'],[longest+(longest===1?' day':' days'),'Longest streak']].map(([v,k])=>'<div><dt>'+k+'</dt><dd>'+v+'</dd></div>').join('')+'</dl>'+
        '<h3>Ride setting</h3><div class="cy-mix" aria-hidden="true">'+mix.map((g,i)=>'<i class="cy-tone'+i+'" style="width:'+100*g.count/current.rows.length+'%"></i>').join('')+'</div>'+
        '<ul>'+mix.map((g,i)=>'<li><span><i class="cy-tone'+i+'"></i>'+g.name+'</span><b>'+g.count+'</b><small>'+number(100*g.count/current.rows.length)+'%</small></li>').join('')+'</ul></section>';
    }
    function personal() {
      return '<section class="cy-card cy-records"><h3>Personal records</h3><p>Best single rides in the selected period · <a class="cy-link" href="#cycling-records" data-nav="cycling-records">Explore records</a></p>'+data.records.map(({title,metric,value,row})=>
        '<div><div><span>'+title+'</span>'+rideLink(row)+'</div><div><b>'+formatted(metric,value)+'</b><small>'+label(row.date)+'</small></div></div>').join('')+'</section>';
    }
    function details() {
      const {current,prior}=data;
      const names=[...new Set(current.rows.map(source))];
      const estimates=current.rows.filter(estimated).length;
      const headers=['Selected','Previous','Change','Ride coverage'];
      return '<section class="cy-card cy-details"><h3>Metric comparison</h3><p>Choose a metric to chart it by week.</p>'+
        '<div class="cy-scroll" role="region" aria-label="Cycling metric comparison" tabindex="0"><table><thead><tr><th>Metric</th>'+headers.map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+
        metrics.filter(known).map(m=>{
          const cur=read(current,m), old=read(prior,m);
          const coverage=current.stats[m.key].count+' / '+current.rows.length+' · '+prior.stats[m.key].count+' / '+prior.rows.length;
          const values=[formatted(m,cur),formatted(m,old),comparison(m),coverage];
          return '<tr><td><button type="button" class="cy-link" data-cy-chart="'+m.key+'">'+m.name+'</button><small>'+modes[m.mode]+'</small></td>'+
            values.map((v,i)=>'<td><small aria-hidden="true">'+headers[i]+'</small>'+v+'</td>').join('')+'</tr>';
        }).join('')+'</tbody></table></div>'+
        '<p>Coverage shows selected and previous rides with a reading. Partial totals omit the change. Averages use each ride’s moving time unless marked as a ride average. Efficiency is normalized power divided by average heart rate. Variability is normalized power divided by average power.</p>'+
        '<p>Sources · '+names.map(esc).join(' · ')+(current.rows.some(r=>r.providerId) && !names.some(n=>/Intervals\.icu/.test(n))?' · Intervals.icu':'')+'</p>'+
        (estimates?'<p>Includes estimated training load for '+estimates+' '+(estimates===1?'ride':'rides')+'.</p>':'')+'</section>';
    }
    function chart() {
      const {current,prior}=data,m=byKey[key];
      const rawMax=Math.max(...current.blocks.concat(prior.blocks).map(b=>read(b,m) || 0));
      const step=10**Math.floor(Math.log10((rawMax||1)/4));
      const max=Math.max(4*10**-m.precision,Math.ceil(rawMax/(step*4))*step*4);
      const ticks=Array.from({length:5},(_,i)=>'<span style="bottom:'+25*i+'%">'+(key==='minutes'?duration(i*max/4):number(i*max/4,m.precision+1))+'</span>').join('');
      function bar(b) {
        const n=read(b,m);
        return '<i '+(n==null?'hidden':'style="height:'+100*n/max+'%"')+'></i>';
      }
      const bars=current.blocks.map((b,i)=>'<span>'+bar(prior.blocks[i])+bar(b)+'</span>').join('');
      const labels=Array.from({length:Math.min(weeks,5)},(_,i)=>'<span>'+label(current.blocks[Math.round((weeks-1)*i/Math.min(weeks-1,4))].start,true)+'</span>').join('');
      const selected=find('[data-cy-plot]');
      selected.innerHTML='<header><div><h3>Weekly trend</h3><p>'+modes[m.mode]+(m.unit?' · '+m.unit:'')+'</p></div>'+
        '<select data-cy-metric aria-label="Weekly metric">'+metrics.filter(known).map(k=>'<option value="'+k.key+'"'+(key===k.key?' selected':'')+'>'+k.name+'</option>').join('')+'</select></header>'+
        '<div class="cy-legend"><span>'+dates(current.start,current.end)+'</span><span>'+dates(prior.start,prior.end)+'</span></div>'+
        '<div class="cy-figure"><div class="cy-axis" aria-hidden="true">'+ticks+'</div>'+
        '<div role="slider" tabindex="0" class="cy-bars" aria-label="'+m.name+' by week" aria-valuemin="1" aria-valuemax="'+weeks+'">'+bars+'</div>'+
        '<div class="cy-ticks" aria-hidden="true">'+labels+'</div></div>'+
        '<div class="cy-reading"><div><b data-cy-week></b><small data-cy-count></small></div><div><strong data-cy-current></strong><small data-cy-prior></small></div></div>'+
        '<details class="cy-rides"><summary>Rides this week</summary><div data-cy-week-list></div></details>';
      const plot=find('.cy-bars'),list=find('[data-cy-week-list]'),detail=find('.cy-rides');
      function weekRides() {
        const rows=current.blocks[index].rows;
        list.innerHTML=rows.map(r=>{
          const v=m.mode==='count'?1:m.read(r);
          return '<div><span>'+rideLink(r)+'<small>'+label(r.date,true)+' · '+esc(source(r))+'</small></span><b>'+formatted(m,m.valid(v)?v:null)+'</b></div>';
        }).join('');
      }
      function inspect(i) {
        i=Math.min(weeks-1,Math.max(0,i));
        if (plot.getAttribute('aria-valuenow')===String(i+1)) return;
        plot.children[index]?.classList.remove('is-current');
        index=i; plot.children[i].classList.add('is-current');
        const now=current.blocks[i], then=prior.blocks[i];
        const shown=dates(now.start,now.end),value=formatted(m,read(now,m));
        const prev=formatted(m,read(then,m)), n=now.rows.length;
        const count=n?(n===1?'1 ride':n+' rides')+(now.stats[key].count<n?' · '+now.stats[key].count+' with data':''):'No rides';
        find('[data-cy-week]').textContent=shown;
        find('[data-cy-count]').textContent=count;
        find('[data-cy-current]').textContent=value;
        find('[data-cy-prior]').textContent=dates(then.start,then.end)+' · '+prev;
        plot.setAttribute('aria-valuenow',i+1);
        plot.setAttribute('aria-valuetext',shown+', '+count+', '+value+', previous period '+prev);
        detail.hidden=!n;
        if(detail.open) weekRides();
      }
      const enter=e=>{
        if (e.type==='pointermove' && (e.isPrimary===false || e.pointerType==='touch')) return;
        const rect=plot.getBoundingClientRect();
        if (rect.width>0) inspect(Math.floor(weeks*(e.clientX-rect.left)/rect.width));
      };
      plot.onpointermove=plot.onclick=enter;
      plot.onkeydown=e=>{
        const next={ArrowRight:index+1,ArrowLeft:index-1,ArrowUp:index+1,ArrowDown:index-1,Home:0,End:weeks-1};
        if (Object.hasOwn(next,e.key)) {e.preventDefault();inspect(next[e.key]);}
      };
      detail.ontoggle=()=>{if(detail.open)weekRides();};
      inspect(index);
    }
    function draw() {
      data=report(rows,end,weeks,environment);
      const {current,prior}=data;
      const n=current.rows.length;
      find('[data-cy-period]').textContent=n+(n===1?' ride':' rides')+' · '+dates(current.start,current.end);
      find('[data-cy-export]').disabled=!n;
      if (!n) {
        body.innerHTML='<section class="cy-card"><h3>No rides in this period</h3><p>Try a longer period, change the setting or open Settings to connect a source.</p></section>';
        return;
      }
      if (!known(byKey[key])) key=metrics.find(known).key;
      const estimate=current.rows.concat(prior.rows).some(estimated);
      body.innerHTML='<p class="cy-previous">Compared with '+dates(prior.start,prior.end)+(estimate?' · Includes estimated load':'')+'</p>'+
        renderCards()+'<section class="cy-card cy-chart" data-cy-plot></section>'+
        '<div class="cy-pair">'+breakdown()+(data.records.length?personal():'')+'</div>'+details();
      chart();
    }
    function selectMetric(metric,scroll) {
      key=metric;
      shell.querySelectorAll('.cy-stat').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.cyChart===key)));
      chart();
      if (scroll) {
        find('[data-cy-plot]').scrollIntoView({block:'start'});
        find('.cy-bars').focus({preventScroll:true});
      }
    }
    function update(all) {
      const metadata=window.RideLogs?.applyMetadata ? window.RideLogs.applyMetadata(all,state.settings) : all;
      rows=metadata.map(r=>adaptive.withPowerLoad(r,state.settings?.ftp));
      draw();
    }
    async function refresh() {
      request?.abort();
      const sequence=++revision;
      index=weeks-1;
      notice.textContent='';
      update(base);
      if (!api.activitySummaries || !window.RideTelemetry?.mergeActivities) return;
      request=new AbortController();
      notice.textContent='Loading connected rides…';
      const {requests}=windows(end,weeks);
      const results=await Promise.allSettled(requests.map(async ([a,b])=>api.activitySummaries(a,b,request.signal)));
      if (sequence!==revision || !shell.isConnected) return;
      const incomplete=results.some(r=>r.status==='rejected'||['unavailable','partial'].includes(r.value?.status));
      notice.textContent=incomplete?'Some connected rides could not be loaded. Comparisons use available recordings.':'';
      const connected=results.flatMap(r=>r.value?.activities || []);
      if (connected.length) update(window.RideTelemetry.mergeActivities(base,connected));
    }
    shell.onchange=e=>{
      const el=e.target;
      if (el.hasAttribute('data-cy-metric')) {
        selectMetric(el.value,false);find('[data-cy-metric]').focus({preventScroll:true});return;
      }
      if (el.dataset.cyFilter==='setting') {environment=el.value;draw();return;}
      if (el.dataset.cyFilter==='weeks') weeks=Number(el.value);
      else if (el.dataset.cyFilter==='end') {
        if (!el.value || !el.validity.valid || el.value>today || el.value.length!==10 || Number(el.value.slice(0,4))<3) {el.value=end;return;}
        end=el.value;
      } else return;
      refresh();
    };
    shell.onclick=e=>{
      const b=e.target.closest('button');
      if (!b) return;
      if (b.dataset.cyChart) selectMetric(b.dataset.cyChart,!b.classList.contains('cy-stat'));
      if (b.hasAttribute('data-cy-export')) exportWeeks(data);
      if (b.dataset.cyRide) {
        const row=data.current.rows.find(r=>String(r.id)===b.dataset.cyRide);
        if (row) api.openActivity(row.id,row);
      }
    };
    refresh();
  }
  return {render,report,summarize,windows,csvText};
});
