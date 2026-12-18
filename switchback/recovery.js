/* Compare imported daily recovery observations with recorded cycling load.
   Overnight metrics are keyed by wake date. Never interpolate missing days. */
(function(root,factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./performance.js'));
  else root.RideRecovery = factory(root.RidePerformance);
})(globalThis,function(P) {
  'use strict';

  const metrics = {
    bodyBattery:['Body Battery','',5,100],
    stressAvg:['Average stress','',0,100],
    sleepScore:['Sleep score','',0,100],
    hrv:['Overnight HRV','ms',1,1000],
    hrvWeeklyAvg:['Weekly HRV','ms',1,1000],
    hrv5MinHigh:['Peak 5-minute HRV','ms',1,1000],
    restingHR:['Resting heart rate','bpm',1,255],
    bodyBatteryMin:['Body Battery low','',5,100],
    bodyBatteryMax:['Body Battery high','',5,100],
    bodyBatteryCharged:['Body Battery charged','',0,100],
    bodyBatteryDrained:['Body Battery drained','',0,100],
    sleepMinutes:['Sleep duration','min',0,1440],
    sleepStress:['Sleep stress','',0,100],
    sleepHR:['Sleeping heart rate','bpm',1,255],
    sleepRespiration:['Sleeping respiration','breaths/min',1,120]
  };
  const keys=Object.keys(metrics);
  const stampOK = date => /^\d{4}-\d{2}-\d{2}$/.test(date) && date>='0003-01-01' &&
    Number.isFinite(P.stamp(date)) && P.offset(date,0)===date;
  const fmt = new Intl.NumberFormat('en-US',{maximumFractionDigits:1});
  const dates = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
  const label = date => dates.format(P.stamp(date));
  const valid = (value,min,max) => Number.isFinite(value) && value>=min && value<=max;

  function measurements(readings,today) {
    const map=new Map();
    for(const row of readings) {
      if(!stampOK(row?.date) || row.date>today) continue;
      const obs=map.get(row.date)||{};
      for(const [key,[,,min,max]] of Object.entries(metrics)) {
        if(valid(row[key],min,max)) obs[key]=row[key];
      }
      if(['BALANCED','UNBALANCED','LOW','POOR'].includes(row.hrvStatus)) obs.hrvStatus=row.hrvStatus;
      if(valid(row.hrvBalancedLow,1,1000) && valid(row.hrvBalancedHigh,row.hrvBalancedLow,1000)) {
        obs.hrvBalancedLow=row.hrvBalancedLow;
        obs.hrvBalancedHigh=row.hrvBalancedHigh;
      }
      if(Object.keys(obs).length) map.set(row.date,obs);
    }
    return map;
  }

  function report(map,rides,end,days,previous) {
    const loads=new Map();
    for(const ride of rides) {
      if(!ride || !P.isCycling(ride)) continue;
      const total=loads.get(ride.date)||{rides:0,tss:0,garminLoad:0,estimated:false};
      total.rides++;
      for(const key of ['tss','garminLoad']) {
        if(!valid(ride[key],0,Infinity)) total[key]=null;
        else if(total[key]!==null) total[key]+=ride[key];
      }
      if(/estimat|reconstruct/i.test(ride.tssSource||'')) total.estimated=true;
      loads.set(ride.date,total);
    }
    return Array.from({length:days},(_,i)=>{
      const date=P.offset(end,i+1-days);
      const loadDate=previous?P.offset(date,-1):date;
      const load=loads.get(loadDate);
      const sum=key=>load?.[key]==null?null:Math.round(load[key]*10)/10;
      return {date,loadDate,...map.get(date),rides:load?.rides||0,
        tss:sum('tss'),garminLoad:sum('garminLoad'),estimated:!!load?.estimated};
    });
  }

  function csv(rows) {
    // Only validated dates, numeric observations and known status names.
    const fields=['date',...keys,'hrvStatus','hrvBalancedLow','hrvBalancedHigh','loadDate','rides','tss','estimatedTSS','garminLoad'];
    return [fields.join(','),...rows.map(row=>fields.map(k=>k==='estimatedTSS'?row.estimated:row[k]).join(','))].join('\r\n');
  }

  function plot(rows,key,source='tss') {
    const garmin=source==='garminLoad';
    const loadUnit=garmin?'Garmin load':'TSS';
    const [name,unit]=metrics[key];
    const values=rows.map(row=>row[key]).filter(Number.isFinite);
    const baseline=key==='hrvWeeklyAvg'?rows.filter(r=>r[key]!=null&&r.hrvBalancedLow!=null):[];
    const low=Math.min(...values,...baseline.map(r=>r.hrvBalancedLow));
    const high=Math.max(...values,...baseline.map(r=>r.hrvBalancedHigh));
    const pad=Math.max(1,(high-low)*.1);
    const bottom=values.length?Math.max(0,Math.floor(low-pad)):0;
    const top=values.length?Math.min(metrics[key][3],Math.ceil(high+pad)):1;
    const scaleY=value=>6+98*(top-value)/(top-bottom);
    const peak=Math.max(0,...rows.map(row=>row[source]||0));
    const width=720, step=width/rows.length, bar=step*.7;
    const points=[], path=[], dots=[], bars=[], ranges=[];
    let gap=true;
    for(const [i,row] of rows.entries()) {
      const x=(i+.5)*step;
      let reading=name+' unavailable';
      if(Number.isFinite(row[key])) {
        const y=scaleY(row[key]);
        if(key==='hrvWeeklyAvg' && row.hrvBalancedLow!=null) {
          const start=scaleY(row.hrvBalancedHigh);
          ranges.push(`<rect x="${i*step}" y="${start}" width="${step}" height="${Math.max(1,scaleY(row.hrvBalancedLow)-start)}"/>`);
        }
        reading=name+' '+fmt.format(row[key])+(unit?' '+unit:'');
        path.push((gap?'M':'L')+x+' '+y);
        if(rows.length<60 || gap || rows[i+1]?.[key]==null) dots.push(`<circle cx="${x}" cy="${y}" r="3"/>`);
        points.push({x,y,label:label(row.date)+' · '+reading});
        gap=false;
      } else gap=true;
      if(key.startsWith('hrv') && !gap) {
        if(row.hrvStatus) points.at(-1).label+=' · '+row.hrvStatus.toLowerCase();
        if(row.hrvBalancedLow) points.at(-1).label+=` · baseline ${row.hrvBalancedLow}–${row.hrvBalancedHigh} ms`;
      }
      const value=row[source];
      const y=value==null?114:184-60*value/(peak||1);
      let load=row.rides?loadUnit+' incomplete':'No recorded ride';
      if(value!=null) {
        bars.push(`<rect x="${x-bar/2}" y="${y}" width="${bar}" height="${184-y}"/>`);
        load=fmt.format(value)+' '+loadUnit+(row.estimated&&!garmin?' (est.)':'');
      }
      const prefix=gap?label(row.date)+' · '+reading+' · ':'';
      const loadLabel=prefix+(row.date===row.loadDate?'':label(row.loadDate)+' ')+load;
      if(!gap && value==null) points.at(-1).label+=' · '+loadLabel;
      else points.push({x,y,label:loadLabel});
    }
    const prior=rows[0].loadDate!==rows[0].date;
    const loadName=(prior?'Previous day':'Same day')+(garmin?' Garmin exercise load':' cycling TSS');
    const attrs=JSON.stringify(points).replaceAll('"','&quot;');
    const scale=values.length?fmt.format(bottom)+'–'+fmt.format(top)+(unit?' '+unit:''):'No readings';
    return `<div class="sl-rec-legend"><span>${name} · ${scale}</span><span>${loadName}${peak?' · 0–'+fmt.format(peak):''}</span></div>
      <svg class="sl-rec-plot" data-inspect data-points="${attrs}" data-bottom="184" viewBox="0 0 720 190" preserveAspectRatio="none"
        aria-label="${name} and ${loadName}. Use left and right arrows to inspect dates.">
        <path stroke="var(--sl-line)" d="M0 6H720M0 55H720M0 104H720M0 124H720M0 184H720"/>
        <g fill="var(--sl-deep)" opacity=".15">${ranges.join('')}</g>
        <g fill="var(--sl-deep)"><path d="${path.join('')}" fill="none" stroke="var(--sl-deep)" stroke-width="2" vector-effect="non-scaling-stroke"/>${dots.join('')}</g>
        <g fill="var(--brand-amber,#bf560b)">${bars.join('')}</g>
      </svg>
      <div class="sl-rec-dates sl-foot">${[rows[0],rows[Math.floor(rows.length/2)],rows.at(-1)].map(r=>'<span>'+label(r.date)+'</span>').join('')}</div>
      <div class="sl-foot">${values.length} of ${rows.length} days measured. Gaps indicate missing readings or no complete ride load.${ranges.length?' Shading shows your Garmin HRV baseline.':''}${!garmin&&rows.some(r=>r.estimated&&r.tss!==null)?' Includes estimated TSS.':''}</div>`;
  }

  function render(root,readings,today,activities,fetchSummaries) {
    const map=measurements(readings,today);
    const options=keys.filter(key=>[...map.values()].some(row=>row[key]!=null));
    if(!options.length) return;
    let end=[...map.keys()].filter(d=>options.some(k=>map.get(d)[k]!=null)).sort().at(-1);
    const first=options.find(k=>map.get(end)[k]!=null);
    root.hidden=false;
    root.innerHTML=`<header class="sl-box-head"><div><h2>Recovery and ride load</h2>
      <p>Compare recovery with cycling on the same day or the day before.</p></div>
      <button type="button" class="button" aria-label="Export recovery and ride load CSV">Export CSV</button></header>
      <div class="sl-toolbar">
        <label>Recovery metric<select data-rec-metric>${options.map(k=>`<option value="${k}"${k===first?' selected':''}>${metrics[k][0]}</option>`).join('')}</select></label>
        <label hidden>Ride load<select data-rec-source><option value="tss">Cycling TSS</option><option value="garminLoad">Garmin exercise load</option></select></label>
        <label>Ride date<select data-rec-lag><option value="1">Previous day</option><option value="0">Same day</option></select></label>
        <label>History<select data-rec-days>${[28,90,365].map(n=>`<option value="${n}">${n} days</option>`).join('')}</select></label>
        <label>Through<input type="date" data-rec-end min="0003-01-01" max="${today}" value="${end}"></label>
      </div>
      <div class="sl-chart"><div class="sl-foot" role="status"></div><div data-rec-chart></div></div>`;
    const find=s=>root.querySelector(s);
    const chart=find('[data-rec-chart]'), status=find('[role=status]'), button=find('button');
    const source=find('[data-rec-source]');
    let rows, request=0, chosen=false;
    function draw() {
      rows=report(map,activities(),end,Number(find('[data-rec-days]').value),find('[data-rec-lag]').value==='1');
      const hasGarmin=rows.some(r=>r.garminLoad!=null);
      source.parentElement.hidden=!hasGarmin && !chosen;
      if(!chosen) source.value=hasGarmin && !rows.some(r=>r.tss!=null)?'garminLoad':'tss';
      chart.innerHTML=plot(rows,find('[data-rec-metric]').value,source.value);
      globalThis.SwitchbackCharts?.bind(chart);
    }
    async function refresh() {
      const id=++request;
      draw();
      status.textContent='Checking connected rides…';
      button.disabled=true;
      const result=await fetchSummaries(P.offset(rows[0].date,-1),end);
      if(id!==request || !root.isConnected) return;
      status.textContent=result==='unavailable'?'Connected rides unavailable. Showing saved rides.':
        result==='partial'?'Some rides could not be loaded. Totals use available recordings.':'';
      draw();
      button.disabled=false;
    }
    find('[data-rec-metric]').onchange=draw;
    source.onchange=()=>{ chosen=true; draw(); };
    find('[data-rec-lag]').onchange=draw;
    find('[data-rec-days]').onchange=refresh;
    find('[data-rec-end]').onchange=e=>{
      const input=e.target;
      if(!input.validity.valid || !stampOK(input.value) || input.value>today) { input.value=end; return; }
      end=input.value;
      refresh();
    };
    button.onclick=()=>{
      const link=document.createElement('a');
      link.href=URL.createObjectURL(new Blob([csv(rows)],{type:'text/csv;charset=utf-8'}));
      link.download='switchback-recovery-'+end+'.csv';
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),1000);
    };
    refresh();
  }
  return {render,measurements,report,plot,csv};
});
