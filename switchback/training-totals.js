/* Recorded training totals and best efforts, grouped by the athlete's activity dates. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./performance'));
  else root.TrainingTotals = factory(root.RidePerformance);
})(globalThis, function (P) {
  'use strict';

  const zoneFields = {power:'powerZoneSeconds', hr:'hrZoneSeconds', pace:'paceZoneSeconds'};
  const number = (v, digits = 0) => v.toLocaleString(undefined, {maximumFractionDigits:digits});
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const valid = v => Number.isFinite(v) && v >= 0;
  const positive = P.positive;
  const pad = n => String(n).padStart(2, '0');
  const dateOK = s => /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(P.stamp(s));
  const dateFmt = new Intl.DateTimeFormat(undefined, {year:'numeric',month:'short',day:'numeric',timeZone:'UTC'});
  const dateLabel = s => dateFmt.format(P.stamp(s));
  const secLabel = sec => sec < 60 ? `${sec}s` : sec < 3600 ? `${number(sec/60,1)}m` : `${number(sec/3600,1)}h`;
  function clockTime(sec) {
    const n = Math.round(sec);
    if (n < 60) return n + 's';
    if (n < 3600) return Math.floor(n/60) + 'm' + (n % 60 ? ` ${n % 60}s` : '');
    return `${Math.floor(n/3600)}h ${pad(Math.floor(n/60)%60)}m`;
  }
  function sportGroup(row) {
    if (P.isCycling(row)) return 'Cycling';
    const kind = `${row.sport || ''} ${row.activityType || ''}`;
    if (/run|treadmill|jogg/i.test(kind)) return 'Running';
    if (/walk|hik/i.test(kind)) return 'Walking & hiking';
    if (/swim/i.test(kind)) return 'Swimming';
    if (/strength|weight|lifting/i.test(kind)) return 'Strength';
    return 'Other';
  }
  function environment(row) {
    if (typeof row.trainer === 'boolean') return row.trainer ? 'Indoor' : 'Outdoor';
    const kind = `${row.activityType || ''} ${row.sport || ''}`;
    if (/indoor|virtual|spin\b|treadmill|stationary|trainer/i.test(kind) || /^zwift\b/i.test(row.title || '')) return 'Indoor';
    if (/outdoor|road[ _]?bik|mountain|gravel|trail|open[ _]?water/i.test(kind)) return 'Outdoor';
    return 'Unspecified';
  }
  function periodBounds(prefs, today) {
    const end = dateOK(prefs.end) && prefs.end <= today ? prefs.end : today;
    const start = prefs.range === 'ytd' ? end.slice(0,4) + '-01-01' : P.offset(end, 1 - Number(prefs.range));
    const days = Math.round((P.stamp(end) - P.stamp(start)) / P.dayMs) + 1;
    return {start,end,prevStart:P.offset(start,-days),prevEnd:P.offset(start,-1)};
  }
  function inPeriod(rows, start, end) {
    return rows.filter(r => r.date >= start && r.date <= end);
  }
  function cleanZones(data) {
    if (!data || typeof data !== 'object') return null;
    const maxZone = Math.max(7,...Object.keys(data).filter(k=>/^[1-9]$/.test(k)).map(Number));
    const values = Array.from({length:maxZone}, (_,i) => valid(data[i+1]) ? data[i+1] : 0);
    return values.some(v => v > 0) ? values : null;
  }
  function zoneBreakdown(rows) {
    const results = Object.fromEntries(['combined', ...Object.keys(zoneFields)].map(k => [k,{seconds:Array(7).fill(0),count:0,ss:0,ssCount:0}]));
    function add(group, seconds, sweetSpot) {
      group.count++;
      seconds.forEach((v,i) => {group.seconds[i] = (group.seconds[i] || 0) + v;});
      if (valid(sweetSpot)) {group.ss += sweetSpot; group.ssCount++;}
    }
    for (const row of rows) {
      let included = false;
      const preferred = typeof row.zoneOrder==='string' ? row.zoneOrder.toLowerCase().split('_').filter(k=>Object.hasOwn(zoneFields,k)) : [];
      for (const key of new Set([...preferred,...Object.keys(zoneFields)])) {
        const field=zoneFields[key];
        const zones = cleanZones(row[field]);
        if (!zones) continue;
        const sweet = key === 'power' ? row[field].SS : undefined;
        add(results[key], zones, sweet);
        if (!included) {add(results.combined,zones,sweet); included = true;}
      }
    }
    return results;
  }
  function intensityMix(zones) {
    const [a,b,c,d,...upper] = zones;
    const low = a+b, mid = c+d, high = upper.reduce((sum,v)=>sum+v,0), total = low+mid+high;
    if (!total) return null;
    // Intervals.icu's published training distribution rules use three intensity bands.
    // https://forum.intervals.icu/t/weekly-classification-question/1954/16
    let label = 'Mixed';
    if (high > mid && high > .499*(mid+low)) label = 'HIIT';
    else if (high > mid && low > mid) label = 'Polarized';
    else if (low > 3.99*mid && low > 3*(mid+high)) label = 'Base';
    else if (low > 1.4*mid && mid > 1.4*high && high/total >= .05) label = 'Pyramidal';
    else if (low < 4*mid && mid > .5*high) label = 'Threshold';
    return {label,parts:[low,mid,high].map(v => 100*v/total)};
  }
  const metrics = [
    ['count','Activities',n => number(n)],['days','Active days',n => number(n)],
    ['minutes','Duration',n => clockTime(n*60)],['km','Distance',n => number(n,1)+' km'],
    ['tss','Training load',n => number(n)+' TSS'],['ascent','Climbing',n => number(n)+' m'],
    ['kcal','Energy burned',n => number(n)+' kcal'],['workKj','Work',n => number(n)+' kJ'],
    ['coastingSeconds','Coasting',clockTime],['kgLifted','Weight lifted',n=>number(n)+' kg']
  ];
  function totals(rows) {
    const values = {count:{v:rows.length,n:rows.length},days:{v:new Set(rows.map(r=>r.date)).size,n:rows.length}};
    for (const [key] of metrics.slice(2)) {
      const available = rows.filter(r => valid(r[key]));
      values[key] = {v:available.reduce((sum,row)=>sum+row[key],0),n:available.length};
    }
    return values;
  }
  function periodName(start,end) {return dateLabel(start) + ' – ' + dateLabel(end);}
  function metricValue(values, key, format) {
    return values[key].n || key === 'count' || key === 'days' ? format(values[key].v) : '—';
  }
  function zonePane(title,data,eligible) {
    const total = data.seconds.reduce((a,b)=>a+b,0);
    if (!data.count) return `<section class="tt-zone"><h3>${title}</h3><p class="tt-note">No recorded zone times in this range.</p></section>`;
    const row = (label,seconds,css) => {
      const pct=seconds*100/total;
      return `<div class="tt-zone-row"><b>${label}</b><span class="tt-track" aria-hidden="true"><i class="${css}" style="width:${Math.min(100,pct)}%"></i></span><span>${clockTime(seconds)}</span><small>${number(pct,1)}%</small></div>`;
    };
    return `<section class="tt-zone"><h3>${title}</h3><p class="tt-note">${clockTime(total)} · ${data.count} of ${eligible} activities</p>${data.seconds.map((t,i)=>row('Z'+(i+1),t,'tt-z'+(i+1))).join('')}${data.ssCount ? row('SS',data.ss,'tt-z4')+'<small>Sweet spot overlaps the power zones.</small>' : ''}</section>`;
  }
  function select(name, label, pairs, selected) {
    return `<label class="tt-control">${label}<select name="${name}" aria-label="${esc(label)}">${pairs.map(([v,label])=>`<option value="${esc(v)}"${v===selected?' selected':''}>${esc(label)}</option>`).join('')}</select></label>`;
  }
  function matchesMode(row,p) {
    return (p.sport==='All' || sportGroup(row)===p.sport) && (p.env==='All' || environment(row)===p.env) && (p.commutes || row.commute!==true);
  }
  const rangeChoices = [['7','7 days'],['28','4 weeks'],['42','42 days'],['90','90 days'],['180','6 months'],['365','1 year'],['ytd','Year to date']];
  const sports = ['Cycling','Running','Walking & hiking','Swimming','Strength','Other'];
  function controls(p,today,efforts) {
    const compare = `<label class="tt-check"><input type="checkbox" name="compare"${p.compare?' checked':''}> Compare previous period</label>`;
    const date = `<label class="tt-control">Through<input type="date" name="end" max="${today}" value="${esc(p.end)}"></label>`;
    const tools = efforts ? select('type','Effort',[['power','Cycling power'],['pace','Running pace']],p.type)+
      select('unit','Units',p.type==='pace' ? [['min/km','min/km'],['min/mi','min/mi']] : [['W','Watts'],['W/kg','Watts/kg']],p.unit) :
      select('sport','Sport',[['All','All sports'],...sports.map(s=>[s,s])],p.sport)+
      select('env','Setting',[['All','All settings'],['Indoor','Indoor'],['Outdoor','Outdoor'],['Unspecified','Unspecified']],p.env);
    return `<div class="tt-controls">${select('range','Period',rangeChoices,p.range)}${date}${tools}${compare}${efforts?'':`<label class="tt-check"><input name="commutes" type="checkbox"${p.commutes?' checked':''}> Include commutes</label>`}</div>`;
  }
  function csvFile(filename, rows) {
    const safe = value => {
      let s = String(value ?? '');
      if (/^\s*[=+@-]/.test(s) && !Number.isFinite(Number(s))) s = "'" + s;
      return '"' + s.replace(/"/g,'""') + '"';
    };
    const url = URL.createObjectURL(new Blob(['\uFEFF'+rows.map(row=>row.map(safe).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
    const link=document.createElement('a'); link.href=url; link.download=filename; link.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function totalsBody(root, all, p, bounds, workouts) {
    const {start,end,prevStart,prevEnd}=bounds;
    const filtered=all.filter(r=>matchesMode(r,p));
    const rows=inPeriod(filtered,start,end), prev=inPeriod(filtered,prevStart,prevEnd), cur=totals(rows), old=totals(prev);
    const zones=zoneBreakdown(rows), mix=intensityMix(zones.combined.seconds);
    const summary = metrics.filter(([key])=>key!=='kgLifted'||cur[key].n||p.compare&&old[key].n).map(([key,label,format])=>`<div><dt>${label}</dt><dd>${metricValue(cur,key,format)}</dd><small>${p.compare ? `Prior ${metricValue(old,key,format)}` : cur[key].n < rows.length ? `${cur[key].n} of ${rows.length} activities` : ''}</small></div>`).join('');
    const groups = [...new Set(rows.map(sportGroup))].sort().map(s=>{
      const sums=totals(rows.filter(r=>sportGroup(r)===s));
      return `<tr><th scope="row">${esc(s)}</th>${['count','minutes','km','tss'].map(k=>`<td>${metricValue(sums,k,metrics.find(x=>x[0]===k)[2])}</td>`).join('')}</tr>`;
    }).join('');
    const zonesBody=['combined','power','hr',...(zones.pace.count?['pace']:[])].map(group=>zonePane(({combined:'Combined zones',power:'Power zones',hr:'Heart rate zones',pace:'Pace zones'})[group],zones[group],rows.length)).join('');
    const intensity = mix ? `<div class="tt-intensity"><h3>${mix.label} distribution</h3><div class="tt-band" aria-hidden="true">${mix.parts.map((v,i)=>`<i class="tt-z${1+2*i}" style="width:${v}%"></i>`).join('')}</div><div class="tt-legend">${mix.parts.map((v,i)=>`<span><i class="tt-z${1+2*i}"></i>${['Z1–2','Z3–4','Z5+'][i]} <b>${number(v,1)}%</b></span>`).join('')}</div></div>` : '';
    const body = `<section class="tt-card"><header><div><h2>Training totals</h2><p>${periodName(start,end)}</p></div><button class="button" type="button" data-tt-csv>Export totals</button></header>${p.compare?`<p class="tt-note">Previous period · ${periodName(prevStart,prevEnd)}</p>`:''}<dl class="tt-metrics">${summary}</dl>${!rows.length?'<p class="tt-note">No activities match these filters.</p>':''}</section>`;
    let adherence = '';
    if (p.sport==='All' && p.env==='All' && p.commutes) {
      const due=inPeriod(workouts,start,end).filter(w=>w.type!=='rest' && w.minutes>0);
      if (due.length) {
        const matched=window.RideAdaptive?.matchPlannedRides(due,rows) || new Map();
        const completed=due.filter(w=>w.done || w.followUp?.choice==='replace' || matched.has(w.id)).length;
        const duration=due.reduce((sum,w)=>sum+w.minutes,0);
        adherence=`<details class="tt-card tt-adherence"><summary>Plan completion · ${completed} of ${due.length} sessions</summary><p>Marked complete or matched to a recording through ${esc(dateLabel(end))}.</p><progress aria-label="Completed planned sessions" value="${completed}" max="${due.length}"></progress><p>${clockTime(duration*60)} scheduled · ${metricValue(cur,'minutes',metrics[2][2])} recorded across all activities</p></details>`;
      }
    }
    root.innerHTML=body+adherence+(groups?`<section class="tt-card"><h2>By sport</h2><div class="tt-scroll"><table><thead><tr><th>Sport</th><th>Activities</th><th>Time</th><th>Distance</th><th>Load</th></tr></thead><tbody>${groups}</tbody></table></div></section>`:'')+
      `<section class="tt-card"><h2>Time in zones</h2><p class="tt-note">Each activity contributes once to combined zones. Switchback uses its recorded sensor preference, or power, heart rate, then pace. Percentages use recorded zone time.</p><div class="tt-zone-grid">${zonesBody}</div>${intensity}</section>`;
    root.querySelector('[data-tt-csv]').onclick=()=>{
      const fields=[['Period','Start','End','Metric','Value','Activities with data']];
      for (const [label,s,e,v,records] of [['Selected',start,end,cur,rows],...(p.compare?[['Previous',prevStart,prevEnd,old,prev]]:[])]) {
        metrics.forEach(([key,name])=>fields.push([label,s,e,`${name} (${key})`,v[key].n||key==='count'||key==='days'?v[key].v:'',v[key].n]));
        for (const [kind,data] of Object.entries(zoneBreakdown(records))) if(data.count) {
          data.seconds.forEach((n,i)=>fields.push([label,s,e,`${kind} Z${i+1} seconds`,n,data.count]));
          if (data.ssCount) fields.push([label,s,e,`${kind} sweet spot seconds (overlapping)`,data.ss,data.ssCount]);
        }
      }
      csvFile(`switchback-totals-${start}-${end}.csv`,fields);
    };
  }
  const distanceLabel = meters => meters<1000 ? `${number(meters)} m` : `${number(meters/1000,3)} km`;
  function bestPaces(rows,unit) {
    const best={};
    for (const row of rows) {
      if (sportGroup(row)!=='Running') continue;
      for (const [distance,time] of Object.entries(row.paceBestTimes || {})) {
        const meters=Number(distance);
        if(!positive(meters)||!positive(time)||(positive(row.km)&&meters>row.km*1000+2)) continue;
        const value=time*(unit==='min/mi'?1609.344:1000)/meters;
        if(!best[meters]||value<best[meters].value||(value===best[meters].value&&row.date<best[meters].date)) {
          best[meters]={value,time,date:row.date,id:row.id,title:row.title,source:row.source};
        }
      }
    }
    return best;
  }
  function valueLabel(value,p) {
    if(!Number.isFinite(value)) return '—';
    if(p.type==='power') return `${number(value,p.unit==='W'?0:2)} ${p.unit}`;
    const n=Math.round(value);
    return `${Math.floor(n/60)}:${pad(n%60)} ${p.unit.slice(3)}`;
  }
  function effortsBody(root,all,p,bounds,wellness,api) {
    const {start,end,prevStart,prevEnd}=bounds;
    const isPower=p.type==='power', eligible=all.filter(r=>isPower?P.isCycling(r):sportGroup(r)==='Running');
    const selected=inPeriod(eligible,start,end), previous=inPeriod(eligible,prevStart,prevEnd);
    const durations = [...new Set([...selected,...(p.compare?previous:[])].flatMap(row=>Object.keys(row.powerPeaks || {}).filter(key=>/^\d{1,6}$/.test(key)&&Number(key)>0).map(Number)))];
    const records=rows=>isPower?P.powerCurve(rows,wellness,p.unit,durations):bestPaces(rows,p.unit);
    const current=records(selected), prior=p.compare?records(previous):{};
    const anchors=[...new Set([...Object.keys(current),...Object.keys(prior)])].map(Number).sort((a,b)=>a-b);
    const keyLabel=isPower?secLabel:distanceLabel;
    const series=[{label:'Selected period',set:current},...(p.compare?[{label:'Previous period',set:prior}]:[])];
    const note=isPower?(p.unit==='W/kg'?'Each record uses the ride weight or a weigh-in from the previous 30 days.':'Each point is the best recorded average power for that duration.'):'Each point uses the fastest recorded running time over that distance.';
    const recordSource=r=>`${r.title || 'Activity'} · ${dateLabel(r.date)}${r.source?' · '+r.source:''}`;
    const recordLink=r=>r ? (api.openActivity ? `<button type="button" class="rp-link" data-tt-ride="${esc(r.id)}">${esc(r.title || 'Activity')}</button>` : esc(r.title || 'Activity'))+`<small>${esc(dateLabel(r.date))}${r.source?' · '+esc(r.source):''}</small>` : '—';
    const noEvidence = isPower?(p.unit==='W/kg'?'Timed power and a recorded weight are required for a W/kg curve.':'No timed cycling power records for this range.'):'No timed running distance efforts for this range. A running activity needs recorded distance splits.';
    const counts=`${selected.length} ${isPower?'cycling':'running'} ${selected.length===1?'activity':'activities'} · ${periodName(start,end)}`;
    const curveTitle=isPower?'Power duration curve':'Running pace curve';
    let body=`<section class="tt-card"><header><div><h2>${curveTitle}</h2><p>${counts}</p></div><button class="button" type="button" data-tt-csv${anchors.length?'':' disabled'}>Export curve</button></header>${p.compare?`<p class="tt-note">Previous period · ${periodName(prevStart,prevEnd)}</p>`:''}`;
    if (isPower) {
      const sorted=selected.slice().sort((a,b)=>b.date.localeCompare(a.date));
      const snapshot=[['ftp','Ride FTP','W',1],['eftp','Estimated FTP','W',1],['wPrime','W′','kJ',.001],['vo2','Cycling VO₂ max','ml/kg/min',1]].map(([key,label,unit,factor])=>{
        const r=sorted.find(row=>positive(row[key]));
        return r ? `<div><dt>${label}</dt><dd>${number(r[key]*factor,factor!==1||key==='vo2'?1:0)} ${unit}</dd><small>${esc(dateLabel(r.date))}</small></div>` : '';
      }).join('');
      if(snapshot) body+=`<dl class="tt-metrics tt-estimates" aria-label="Latest recorded metrics in this period">${snapshot}</dl>`;
    }
    if(anchors.length) {
      const vals=series.flatMap(s=>Object.values(s.set).map(r=>r.value));
      const lo=isPower?0:Math.min(...vals)*.95, hi=Math.max(...vals)*1.05;
      const W=640,H=205,L=69,R=615,T=14,B=159;
      const minLog=Math.log(anchors[0]), maxLog=Math.log(anchors.at(-1));
      const X=k=>maxLog===minLog?(L+R)/2:L+(Math.log(k)-minLog)*(R-L)/(maxLog-minLog);
      const Y=v=>isPower?B-(B-T)*(v-lo)/(hi-lo):T+(B-T)*(v-lo)/(hi-lo);
      const grid=[0,1,2,3].map(i=>{
        const val=lo+(hi-lo)*i/3, y=Y(val);
        const label=isPower?number(val,p.unit==='W/kg'?1:0):valueLabel(val,p).split(' ')[0];
        return `<line x1="${L}" x2="${R}" y1="${y}" y2="${y}"/><text text-anchor="end" x="${L-9}" y="${y+4}">${label}</text>`;
      }).join('');
      const ticks=[anchors[0]];
      for(const key of anchors.slice(1,-1)) if(X(key)-X(ticks.at(-1))>66 && R-X(key)>66) ticks.push(key);
      if(anchors.length>1) ticks.push(anchors.at(-1));
      const axis=ticks.map(k=>`<text text-anchor="middle" x="${X(k)}" y="${B+24}">${keyLabel(k)}</text>`).join('');
      const curves=series.map(({set},j)=>{
        const points=anchors.filter(k=>set[k]);
        const path=points.map((k,i)=>`${i?'L':'M'}${X(k).toFixed(1)} ${Y(set[k].value).toFixed(1)}`).join(' ');
        return `<g class="tt-curve tt-line${j}"><path d="${path}"/>${points.map(k=>`<circle cx="${X(k)}" cy="${Y(set[k].value)}" r="3.8"><title>${esc(keyLabel(k)+' · '+valueLabel(set[k].value,p)+' · '+recordSource(set[k]))}</title></circle>`).join('')}</g>`;
      }).join('');
      body+=`<figure class="tt-plot"><figcaption>${esc(p.unit)}</figcaption><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${curveTitle}"><g class="tt-grid">${grid}${axis}</g>${curves}<line data-tt-cursor x1="0" x2="0" y1="${T}" y2="${B}"/></svg><div class="tt-curve-key">${series.map((s,i)=>`<span class="tt-key${i}">${s.label}</span>`).join('')}</div></figure><label class="tt-scrub"><span>Inspect ${isPower?'duration':'distance'}</span><input type="range" min="0" max="${anchors.length-1}" value="0" step="1" data-tt-inspect></label><p class="tt-inspect" data-tt-readout aria-live="polite"></p>`;
      body+=`<p class="tt-note">${note}</p></section><section class="tt-card"><h2>Recorded efforts</h2><div class="tt-scroll"><table><thead><tr><th>${isPower?'Duration':'Distance'}</th><th>${isPower?'Power':'Pace'}</th>${isPower?'':'<th>Time</th>'}<th>Source activity</th>${p.compare?'<th>Previous</th><th>Previous activity</th>':''}</tr></thead><tbody>${anchors.map(k=>`<tr><th scope="row">${keyLabel(k)}</th><td>${valueLabel(current[k]?.value,p)}</td>${isPower?'':`<td>${current[k]?clockTime(current[k].time):'—'}</td>`}<td>${recordLink(current[k])}</td>${p.compare?`<td>${valueLabel(prior[k]?.value,p)}</td><td>${recordLink(prior[k])}</td>`:''}</tr>`).join('')}</tbody></table></div></section>`;
      root.innerHTML=body;
      const svg=root.querySelector('svg'), slider=root.querySelector('[data-tt-inspect]'), cursor=root.querySelector('[data-tt-cursor]'), readout=root.querySelector('[data-tt-readout]');
      function inspect(i) {
        const k=anchors[i];
        cursor.setAttribute('x1',X(k)); cursor.setAttribute('x2',X(k)); slider.value=i;
        slider.setAttribute('aria-valuetext',keyLabel(k));
        readout.textContent=keyLabel(k)+' · '+series.map(s=>s.label+' '+valueLabel(s.set[k]?.value,p)).join(' · ');
      }
      inspect(Math.max(0,anchors.indexOf(isPower ? 300 : 1000)));
      slider.oninput=()=>inspect(Number(slider.value));
      svg.onpointermove=e=>{
        if(e.pointerType==='touch') return;
        const matrix=svg.getScreenCTM(); if(!matrix) return;
        const plotX=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse()).x;
        let nearest=0;
        anchors.forEach((k,i)=>{if(Math.abs(X(k)-plotX)<Math.abs(X(anchors[nearest])-plotX)) nearest=i;});
        inspect(nearest);
      };
    } else root.innerHTML=body+`<p class="tt-empty">${noEvidence}</p></section>`;
    for(const b of root.querySelectorAll('[data-tt-ride]')) b.onclick=()=>api.openActivity(b.dataset.ttRide,all.find(r=>String(r.id)===b.dataset.ttRide));
    root.querySelector('[data-tt-csv]').onclick=()=>{
      const rows=[['Period','Start','End',isPower?'Duration (s)':'Distance (m)',p.unit==='min/km'?'Pace (s/km)':p.unit==='min/mi'?'Pace (s/mi)':p.unit,'Recorded ride','Ride date','Source']];
      for (const [i,s] of series.entries()) for(const k of anchors) {
        const r=s.set[k]; if(r) rows.push([s.label,i?prevStart:start,i?prevEnd:end,k,r.value,r.title,r.date,r.source]);
      }
      csvFile(`switchback-${p.type}-curve-${start}-${end}.csv`,rows);
    };
  }
  function mount(root,state,api,efforts) {
    const today=api.today, wellness=api.reportWellness?.() || state.wellness || [];
    const prefs={range:efforts?'42':'ytd',end:today,sport:'All',env:'All',commutes:true,compare:false,type:'power',unit:'W'};
    const base=state.activities || [];
    const editedRows=rows=>window.RideLogs?.applyMetadata ? window.RideLogs.applyMetadata(rows,state.settings) : rows;
    root.innerHTML='<div class="tt-page"><div data-tt-filter></div><div role="status" class="tt-status"></div><div class="tt-body"></div></div>';
    const shell=root.firstElementChild, form=shell.querySelector('[data-tt-filter]'), status=shell.querySelector('.tt-status'), body=shell.querySelector('.tt-body');
    let rows=editedRows(base), activeRange='', request=0;
    function draw(shouldFocus) {
      const bounds=periodBounds(prefs,today);
      form.innerHTML=controls(prefs,today,efforts);
      if(shouldFocus) form.querySelector(`[name="${shouldFocus}"]`)?.focus({preventScroll:true});
      const from=prefs.compare?bounds.prevStart:bounds.start;
      const key=from+' '+bounds.end;
      const renderBody=()=>efforts?effortsBody(body,rows,prefs,bounds,wellness,api):totalsBody(body,rows,prefs,bounds,state.workouts || []);
      if(key!==activeRange) {
        activeRange=key; rows=editedRows(base);
        const seq=++request;
        status.textContent='';
        if(api.activitySummaries && window.RideTelemetry?.mergeActivities) {
          status.textContent='Loading connected activity data…';
          const periods=[[bounds.start,bounds.end]];
          if(prefs.compare) periods.push([bounds.prevStart,bounds.prevEnd]);
          Promise.allSettled(periods.map(([first,last])=>Promise.resolve().then(()=>api.activitySummaries(first,last)))).then(results=>{
            if(seq!==request || !shell.isConnected) return;
            const supplements=results.flatMap(r=>r.value?.activities || []);
            rows=editedRows(window.RideTelemetry.mergeActivities(base,supplements));
            const unavailable=results.some(r=>r.status==='rejected'||r.value?.status==='unavailable');
            const partial=results.some(r=>r.value?.status==='partial'||efforts&&r.value?.partialCurves);
            status.textContent=unavailable?'Connected data is unavailable for part of this range. Showing available activity records.':partial?'Some connected data is unavailable for this range.':'';
            renderBody();
          }).catch(()=>{if(seq===request && shell.isConnected) status.textContent='Showing synced activities. Additional connected data is currently unavailable.';});
        }
      }
      renderBody();
      form.onchange=e=>{
        const {name,value,checked}=e.target;
        if(!(name in prefs)) return;
        if(name==='end' && (!dateOK(value) || value>today)) return;
        prefs[name]=e.target.type==='checkbox'?checked:value;
        if(name==='type') prefs.unit=value==='power'?'W':'min/km';
        draw(name);
      };
    }
    draw();
  }
  return {renderTotals:(root,state,api)=>mount(root,state,api,false),renderEfforts:(root,state,api)=>mount(root,state,api,true),
    periodBounds,zoneBreakdown,intensityMix,totals,bestPaces,sportGroup,environment};
});
