/* Recorded activity analytics. All elapsed times and zone durations are in seconds. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require("./ride-timeline.js"));
  else root.RideAnalysis = factory(root.RideTimeline);
})(globalThis, function (timelineView) {
  'use strict';
  const finite = Number.isFinite;
  const positive = x => finite(x) && x > 0;
  const esc = text => String(text ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const num = (x, places = 0) => finite(x) ? x.toLocaleString('en-US', {maximumFractionDigits:places}) : '—';
  const secondsLabel = s => s >= 3600 ? num(s / 3600, 1) + 'h' : s >= 60 ? num(s / 60, 1) + 'm' : num(s) + 's';
  function clock(seconds) {
    if (!finite(seconds)) return '—';
    const s = Math.round(seconds);
    return (s >= 3600 ? Math.floor(s / 3600) + ':' : '') + String(Math.floor(s % 3600 / 60)).padStart(s >= 3600 ? 2 : 1, '0') + ':' + String(s % 60).padStart(2, '0');
  }
  const sensors = {watts:['Power','W'], heartrate:['Heart rate','bpm'], cadence:['Cadence','rpm'], altitude:['Elevation','m'],velocity_smooth:['Speed','km/h'],temp:['Temperature','°C']};
  const durations = [1,2,5,10,15,20,30,60,120,180,300,600,1200,1800,3600,5400,7200,10800,18000];
  // A measurement describes the interval up to the next sample. Drop missing
  // values and pauses rather than filling holes or extending the final sample.
  function segments(streams, channel) {
    const time = streams?.time, values = streams?.[channel];
    if (!Array.isArray(time) || !Array.isArray(values) || time.length < 2) return [];
    const gaps = [];
    for (let i=1; i<time.length; i++) {
      const dt = time[i]-time[i-1];
      if (finite(time[i]) && finite(time[i-1]) && dt>0 && dt<=60) gaps.push(dt);
    }
    gaps.sort((a,b)=>a-b);
    const limit = Math.min(60,Math.max(3,3*(gaps[Math.floor(gaps.length/2)] || 1)));
    const result = [];
    for (let i=0; i<time.length-1; i++) {
      const a=time[i], b=time[i+1], value=values[i];
      if (!finite(a) || !finite(b) || a<0 || b<=a || b-a>limit || a<(result.at(-1)?.b ?? 0)) continue;
      if (!finite(value) || (!['altitude','temp'].includes(channel) && value < 0) || (channel === 'heartrate' && value === 0)) continue;
      if (streams.moving?.[i] === false || streams.moving?.[i] === 0) continue;
      result.push({a,b,v:channel==='velocity_smooth'?value*3.6:value});
    }
    return result;
  }

  // Exact time-weighted means for piecewise-constant recordings. The maximum
  // lies at a window with either edge on a signal boundary.
  function rollingPeaks(parts, windows = durations) {
    const peaks = {}, runs = [];
    for (const part of parts) {
      if (!runs.length || runs.at(-1).at(-1).b !== part.a) runs.push([]);
      runs.at(-1).push(part);
    }
    for (const run of runs) {
      const first = run[0].a, last = run.at(-1).b;
      const starts = run.map(p=>p.a).concat(last), sums = [0];
      for (const {a,b,v} of run) sums.push(sums.at(-1)+(b-a)*v);
      for (const seconds of windows) {
        if (last-first < seconds || !positive(seconds)) continue;
        // Do not label a sample average of longer duration as a shorter peak.
        if (run.some(p=>p.b-p.a>seconds)) {
          const supported=run.filter(p=>p.b-p.a<=seconds);
          if (supported.length) {
            const partial=rollingPeaks(supported,[seconds])[seconds];
            if (finite(partial)) peaks[seconds]=Math.max(peaks[seconds]||0,partial);
          }
          continue;
        }
        let best = peaks[seconds] ?? 0;
        for (const anchorStart of [true,false]) {
          let j=0;
          for (let i=0; i<starts.length; i++) {
            const target = starts[i]+(anchorStart?seconds:-seconds);
            if (target < first) continue;
            if (target > last) break;
            while (j+1<starts.length && starts[j+1]<=target) j++;
            const integral = sums[j] + (run[j]?.v || 0)*(target-starts[j]);
            best = Math.max(best,Math.abs(integral-sums[i])/seconds);
          }
        }
        peaks[seconds] = best;
      }
    }
    return peaks;
  }

  function histogram(parts, step) {
    const bins = new Map();
    for (const {a,b,v} of parts) {
      const lo = Math.floor(v/step)*step;
      bins.set(lo,(bins.get(lo)||0)+b-a);
    }
    return [...bins].sort(([a],[b])=>a-b);
  }

  function efficiency(power, heart, start, end) {
    if (!(end>start)) return {minutes:[],drift:null};
    const mid = (start+end)/2, halves = [[0,0,0],[0,0,0]], bins = new Map();
    let i=0,j=0;
    while (i<power.length && j<heart.length) {
      const w=power[i], h=heart[j];
      let a=Math.max(w.a,h.a,start);
      const b=Math.min(w.b,h.b,end);
      while (a<b) {
        const half=Number(a>=mid), index=Math.floor((a-start)/60);
        const until=Math.min(b, start+60*(index+1), half ? end : mid);
        if (until<=a) break;
        const dt=until-a, bin=bins.get(index)||[0,0,0], stats=halves[half];
        bin[0]+=dt*w.v; bin[1]+=dt*h.v; bin[2]+=dt;
        stats[0]+=dt*w.v; stats[1]+=dt*h.v; stats[2]+=dt;
        bins.set(index,bin); a=until;
      }
      if (w.b<=h.b) i++;
      if (h.b<=w.b) j++;
    }
    const minutes = [...bins].filter(([,s])=>s[2]>=30).map(([k,s])=>({x:Math.min(end,start+(k+.5)*60), w:s[0]/s[2], hr:s[1]/s[2], ratio:s[0]/s[1]}));
    const [r1,r2]=halves.map(s=>s[2]>=Math.max(60,(end-start)*.25) && s[1]>0 ? s[0]/s[1] : null);
    const drift=positive(r1) && finite(r2) ? (1-r2/r1)*100 : null;
    return {minutes,drift,r1,r2,mid};
  }

  function point(latlng) {
    return Array.isArray(latlng) && latlng.length>=2 && finite(latlng[0]) && finite(latlng[1]) && Math.abs(latlng[0])<=90 && Math.abs(latlng[1])<=180;
  }
  const radians = Math.PI/180;
  function meters(a,b) {
    const dLat=(b[0]-a[0])*radians, dLon=(b[1]-a[1])*radians;
    const d=Math.sin(dLat/2)**2+Math.cos(a[0]*radians)*Math.cos(b[0]*radians)*Math.sin(dLon/2)**2;
    return 12742000*Math.asin(Math.sqrt(Math.min(1,d)));
  }
  function routeFingerprint(path) {
    const pts = (path || []).filter(point);
    if (pts.length<3) return null;
    const ds=[0];
    for (let i=1;i<pts.length;i++) ds.push(ds.at(-1)+meters(pts[i-1],pts[i]));
    const length=ds.at(-1);
    if (length<300) return null;
    let i=1;
    const marks = Array.from({length:25},(_,k)=>{
      const at=length*k/24;
      while (i<ds.length-1 && ds[i]<at) i++;
      const f=(at-ds[i-1])/(ds[i]-ds[i-1]||1);
      return [0,1].map(j=>pts[i-1][j]+f*(pts[i][j]-pts[i-1][j]));
    });
    return {length,marks};
  }
  function sameRoute(a,b) {
    if (!a || !b || Math.abs(a.length-b.length)/a.length>.10) return false;
    return [b.marks,b.marks.slice().reverse()].some(marks=>{
      const ds=a.marks.map((p,i)=>meters(p,marks[i]));
      return ds.every(d=>d<500) && ds.reduce((s,d)=>s+d,0)/ds.length<Math.min(220,a.length*.04);
    });
  }

  function chart(title,series,options={}) {
    const points=series.flatMap(s=>s.values).filter(p=>finite(p[0]) && finite(p[1]));
    if (!points.length) return '';
    const xfun=options.log?Math.log10:x=>x, xinv=options.log?x=>10**x:x=>x;
    let xlo=Infinity,xhi=-Infinity,ylo=Infinity,yhi=-Infinity;
    for (const [x,y] of points) {const xx=xfun(x); xlo=Math.min(xlo,xx);xhi=Math.max(xhi,xx);ylo=Math.min(ylo,y);yhi=Math.max(yhi,y);}
    if (options.xBounds) [xlo,xhi]=options.xBounds.map(xfun);
    if (options.zero) ylo=Math.min(ylo,0);
    if (xhi===xlo) xhi=xlo+1;
    if (yhi===ylo) {const gap=Math.max(1,Math.abs(ylo)*.05); yhi+=gap; ylo-=gap;}
    const L=54,R=628,T=15,B=159, X=x=>L+(xfun(x)-xlo)/(xhi-xlo)*(R-L), Y=y=>B-(y-ylo)/(yhi-ylo)*(B-T);
    const xLabel=options.xLabel || num,yLabel=options.yLabel||num;
    let svg='';
    for (let i=0;i<=3;i++) {
      const y=ylo+(yhi-ylo)*i/3;
      svg+='<line class="ra-grid" x1="'+L+'" x2="'+R+'" y1="'+Y(y)+'" y2="'+Y(y)+'"/><text x="'+(L-6)+'" y="'+(Y(y)+4)+'" text-anchor="end">'+esc(yLabel(y))+'</text>';
    }
    const xticks = options.xticks || [0,.25,.5,.75,1].map(f=>xinv(xlo+(xhi-xlo)*f));
    for (const x of xticks.filter(x=>xfun(x)>=xlo && xfun(x)<=xhi)) svg+='<text x="'+X(x)+'" y="181" text-anchor="middle">'+esc(xLabel(x))+'</text>';
    series.forEach((s,k)=>{
      if (!s.values.length) return;
      let path='', pen=false;
      for (const [x,y] of s.values) {
        if (!finite(x) || !finite(y)) {pen=false;continue;}
        const xx=X(x).toFixed(2), yy=Y(y).toFixed(2);
        if (options.bars) {
          const width=Math.max(1, Math.min(30,(R-L)*options.bin/(xhi-xlo)*.9));
          svg+='<rect class="ra-fill ra-s'+k+'" x="'+(Number(xx)-width/2)+'" y="'+yy+'" width="'+width+'" height="'+Math.max(0,B-Number(yy))+'"><title>'+esc(xLabel(x)+' · '+yLabel(y))+'</title></rect>';
        } else if (options.scatter || s.values.length===1) {
          svg+='<circle class="ra-fill ra-s'+k+'" cx="'+xx+'" cy="'+yy+'" r="3.3"><title>'+esc(xLabel(x)+' · '+yLabel(y))+'</title></circle>';
        } else {path+=(pen?'L':'M')+xx+' '+yy;pen=true;}
      }
      if (path) svg+='<path class="ra-line ra-s'+k+'" d="'+path+'"/>';
    });
    return '<figure class="ra-chart"><figcaption>'+esc(title)+'</figcaption><svg viewBox="0 0 666 191" role="img" aria-label="'+esc(title)+'">'+svg+'</svg>'+
      (series.length>1?'<div class="ra-legend">'+series.map((s,k)=>'<span class="ra-s'+k+'">'+esc(s.name)+'</span>').join('')+'</div>':'')+'</figure>';
  }

  // Preserve short bursts and gap boundaries while bounding the path size.
  function trace(parts,maxBins=360) {
    if (!parts.length) return [];
    const width=Math.max(.01,(parts.at(-1).b-parts[0].a)/maxBins);
    const result=[]; let group=[],last=null,slot=null;
    function flush() {
      if (!group.length) return;
      let min=group[0],max=min;
      for (const p of group) {if (p.v<min.v) min=p;if (p.v>max.v) max=p;}
      const kept=[...new Set([group[0],min,max,group.at(-1)])].sort((a,b)=>a.a-b.a);
      result.push(...kept.map(p=>[p.a,p.v]),[group.at(-1).b,group.at(-1).v]); group=[];
    }
    for (const p of parts) {
      const bucket=Math.floor((p.a-parts[0].a)/width);
      if (p.a!==last || bucket!==slot) {flush(); if (last!==null && p.a!==last) result.push([null,null]);}
      group.push(p); last=p.b;slot=bucket;
    }
    flush();return result;
  }

  function table(headers,rows) {
    return '<div class="ra-scroll" tabindex="0" role="region" aria-label="'+esc(headers.join(', '))+'"><table><thead><tr>'+headers.map(h=>'<th scope="col">'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
  }
  function button(action,label) {return '<button class="button" type="button" data-ra="'+action+'">'+esc(label)+'</button>';}
  function csv(headers,rows,filename) {
    const quote=v=>{
      const value=typeof v==='string' && /^[\s]*[=+@-]/.test(v)?"'"+v:String(v??'');
      return '"'+value.replace(/"/g,'""')+'"';
    };
    const data=[headers,...rows].map(row=>row.map(quote).join(',')).join('\r\n');
    const url=URL.createObjectURL(new Blob([data],{type:'text/csv;charset=utf-8'}));
    const a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  const message = text => '<p class="ra-empty">'+esc(text)+'</p>';
  function missing(detail,what) {
    if (detail?.status==='unconnected') return message('Connect Intervals.icu in Settings to load '+what+' for matched activities.');
    if (detail?.status==='unmatched') return message('No matching Intervals.icu recording was found. Import a recording containing '+what+' to see this view.');
    if (detail?.status==='unavailable') return message('Activity details could not be loaded. Reopen this activity to try again.');
    return message('This recording has no '+what+'.');
  }

  function zoneRows(values) {
    return Object.entries(values||{}).filter(([key,sec])=>/^[1-9]$|^SS$/i.test(key) && finite(sec) && sec>=0)
      .sort(([a],[b])=>a==='SS'?1:b==='SS'?-1:Number(a)-Number(b));
  }
  function zoneCaps(sensor,detail,ctx) {
    const limits=sensor==='watts'?detail.powerZoneLimits:detail.hrZoneLimits;
    const ordered=Array.isArray(limits) && limits.length>1 && limits.every((v,i)=>positive(v)&&(!i||limits[i-1]<v));
    if (sensor==='watts') {
      const ftp=[detail.ftp,ctx.ftp].find(positive);
      if (!ftp) return null;
      // Intervals.icu includes the upper limit of the last zone as a sentinel.
      const percentages=ordered?limits.slice(0,-1):[55,75,90,105,120,150];
      return percentages.map(v=>ftp*v/100);
    }
    if (ordered) return limits.slice(0,-1);
    const threshold=[detail.thresholdHR,ctx.thresholdHR].find(positive);
    return threshold?[.80,.89,.93,.99,1.02,1.05].map(v=>Math.round(v*threshold)):null;
  }
  function timeInZones(parts,caps) {
    if (!parts.length || !caps?.length) return {};
    const seconds=Array(caps.length+1).fill(0);
    for (const p of parts) {
      const i=caps.findIndex(n=>p.v<=n);
      seconds[i===-1?seconds.length-1:i]+=p.b-p.a;
    }
    return Object.fromEntries(seconds.map((v,i)=>[i+1,v]));
  }
  function summarizeRecording(detail={},ctx={}) {
    const summary={};
    for (const [sensor,peakKey,zoneKey] of [['watts','powerPeaks','powerZoneSeconds'],['heartrate','hrPeaks','hrZoneSeconds']]) {
      const parts=segments(detail.streams,sensor);
      const peaks=detail[peakKey] || {};
      if (parts.length) {
        const duration=countSeconds(parts);
        const mean=parts.reduce((n,p)=>n+p.v*(p.b-p.a),0)/duration;
        summary[sensor==='watts'?'avgPower':'avgHR']=Math.round(mean*10)/10;
        if (sensor==='heartrate') summary.maxHR=parts.reduce((n,p)=>Math.max(n,p.v),0);
      }
      const computed=rollingPeaks(parts,durations.filter(s=>!positive(peaks[s])));
      if (Object.keys(computed).length || Object.keys(peaks).length) summary[peakKey]={...computed,...peaks};
      const supplied=detail[zoneKey];
      const zones=zoneRows(supplied).some(([,s])=>s>0)?supplied:timeInZones(parts,zoneCaps(sensor,detail,ctx));
      if (Object.keys(zones).length) summary[zoneKey]=zones;
    }
    return summary;
  }
  function zonePanel(model,sensor) {
    const power=sensor==='watts';
    let rows=zoneRows(power?model.activity.powerZoneSeconds:model.activity.hrZoneSeconds);
    let source='Zones reported by the recording.';
    const reported=rows.some(([,s])=>s>0);
    if (!reported) {
      rows=zoneRows(timeInZones(model.parts[sensor],zoneCaps(sensor,model.activity,model.ctx)));
      source=power?'Calculated from recorded power using '+num(model.ftp)+' W FTP.':'Calculated from recorded heart rate and heart-rate zone limits.';
    }
    const total=rows.reduce((s,[k,v])=>s+(k==='SS'?0:v),0);
    if (!total) return message(power?'Time in power zones requires recorded zone totals or a power stream and FTP.':'Time in heart-rate zones requires recorded zone totals or a heart-rate stream with zone limits.');
    const suppliedLimits=power?model.activity.powerZoneLimits:model.activity.hrZoneLimits;
    const caps=(!reported || suppliedLimits) && zoneCaps(sensor,model.activity,model.ctx), unit=power?' W':' bpm';
    const ranges=caps && caps.length+1===rows.filter(([k])=>k!=='SS').length?'<details><summary>Zone ranges</summary>'+table(['Zone','Range'],caps.concat(Infinity).map((upper,i)=>[
      'Z'+(i+1),finite(upper)?(i?num(Math.floor(caps[i-1])+1):'0')+'–'+num(Math.floor(upper))+unit:num(Math.floor(caps[i-1])+1)+'+'+unit
    ]))+'</details>':'';
    return '<section class="ra-zone"><h4>Time in '+(power?'power':'heart-rate')+' zones</h4>'+rows.map(([k,s])=>'<div><b>'+esc(k==='SS'?'Sweet spot':'Z'+k)+'</b><span class="ra-track"><span class="ra-zone-'+esc(k)+'" style="width:'+Math.min(100,s*100/total).toFixed(2)+'%"></span></span><span>'+clock(s)+'</span><small>'+num(s/total*100,1)+'%</small></div>').join('')+'<p>'+esc(source)+(rows.some(([k])=>k==='SS')?' Sweet spot overlaps the numbered zones.':'')+'</p>'+ranges+'</section>';
  }
  function countSeconds(parts) {return parts.reduce((sum,p)=>sum+p.b-p.a,0);}
  function modelFor(row,ctx) {
    const detail=ctx.detail||row.detail||{}, activity={...row};
    for (const [k,v] of Object.entries(detail)) if (v!=null) activity[k]=v;
    const streams=detail.streams || row.streams || {};
    const parts=Object.fromEntries(Object.keys(sensors).map(k=>[k,segments(streams,k)]));
    const ftp=[activity.ftp,ctx.ftp].find(positive), weight=[activity.weightKg,ctx.weightKg].find(positive);
    const m={row,detail,activity,streams,parts,ftp,weight,others:ctx.activities||[],ctx,peakCache:{}};
    m.end=Object.values(parts).reduce((n,p)=>Math.max(n,p.at(-1)?.b||0),0);
    const last=streams.time?.at(-1);
    if (finite(last) && last>=0) m.end=Math.max(m.end,last);
    return m;
  }
  function ridePeaks(m,key) {
    if (m.peakCache[key]) return m.peakCache[key];
    const recorded=key==='watts'?m.activity.powerPeaks:m.activity.hrPeaks;
    const actual = Object.fromEntries(Object.entries(recorded||{}).filter(([s,v])=>positive(Number(s))&&positive(v)));
    const computed=rollingPeaks(m.parts[key],durations.filter(s=>!(s in actual)));
    m.peakCache[key]={...computed,...actual};return m.peakCache[key];
  }
  function previousPeaks(m,key) {
    const end=Date.parse(m.row.date+'T00:00:00Z'), start=end-41*864e5;
    const reference={};
    for (const row of m.others) {
      const date=Date.parse(row.date+'T00:00:00Z');
      if (row.id===m.row.id || !finite(date) || date<start || date>end) continue;
      if (date===end && (!row.startTime || !m.row.startTime || row.startTime>=m.row.startTime)) continue;
      if (key==='watts' && m.row.sport && row.sport && row.sport!==m.row.sport &&
          !([m.row.sport,row.sport].every(v=>/cycl|bik|ride|mtb/i.test(v)))) continue;
      const stored=key==='watts'?row.powerPeaks:row.hrPeaks;
      for (const [sec,v] of Object.entries(stored||{})) if (positive(v) && (reference[sec]==null || v>reference[sec])) reference[sec]=v;
    }
    return reference;
  }
  function peakSeries(m,key) {
    const own=ridePeaks(m,key), prior=previousPeaks(m,key);
    const points=record=>Object.entries(record).filter(([s,v])=>positive(Number(s))&&positive(v)).map(([s,v])=>[Number(s),v]).sort(([a],[b])=>a-b);
    return [{name:'This activity',values:points(own)},{name:'Prior efforts · 42-day window',values:points(prior)}];
  }
  function peakPanel(m,sensor) {
    const series=peakSeries(m,sensor), unit=sensors[sensor][1];
    if (!series[0].values.length) return missing(m.detail,sensor==='watts'?'measured power efforts':'heart-rate duration data');
    const data=series.filter(s=>s.values.length);
    const rows=series[0].values.map(([s,v])=>[secondsLabel(s),num(v)+' '+unit,
      ...(unit==='W'&&m.weight?[num(v/m.weight,2)+' W/kg']:[]),
      ...(data.length>1?[num(series[1].values.find(([ss])=>ss===s)?.[1])]:[])]);
    return chart(sensor==='watts'?'Best average power by duration (W)':'Highest average heart rate by duration (bpm)',data,{log:true,xLabel:secondsLabel,xticks:[1,5,30,120,600,3600,18000]})+
      '<details><summary>Efforts and CSV</summary>'+table(['Duration','This activity',...(unit==='W'&&m.weight?['Relative power']:[]),...(data.length>1?['Prior best ('+unit+')']:[])],rows)+button('export-efforts','Download efforts CSV')+'</details>';
  }
  function distributionPanel(m,key) {
    const unit=sensors[key][1],parts=m.parts[key];
    if (!parts.length) return missing(m.detail,key==='watts'?'power samples for a distribution':'heart-rate samples for a distribution');
    const step=key==='watts'?25:5, bins=histogram(parts,step);
    const values=bins.map(([x,y])=>[x+step/2,y]);
    const charts=chart(key==='watts'?'Time by power (W)':'Time by heart rate (bpm)',[{values}],{bars:true,bin:step,zero:true,xBounds:[bins[0][0],bins.at(-1)[0]+step],xLabel:x=>num(x),yLabel:secondsLabel});
    if (key==='watts') return charts;
    let t=0;
    const cumulative=histogram(parts,1).reverse().map(([x,y])=>[x,t+=y]).reverse();
    return charts+chart('Time at or above each heart rate (bpm)',[{values:cumulative}],{zero:true,yLabel:secondsLabel});
  }
  function efficiencyPanel(m,lo,hi,lag) {
    if (!m.parts.watts.length || !m.parts.heartrate.length) return '';
    const heart=lag?m.parts.heartrate.map(p=>({a:p.a-lag,b:p.b-lag,v:p.v})):m.parts.heartrate;
    const {minutes,drift,r1,r2,mid}=efficiency(m.parts.watts,heart,lo,hi);
    const normalized=[];
    if (positive(m.ftp)) normalized.push({name:'Power / FTP',values:minutes.map(p=>[p.x,100*p.w/m.ftp])});
    const rest=m.activity.restingHR, max=m.activity.athleteMaxHR;
    if (positive(rest) && max>rest) normalized.push({name:'Heart-rate reserve',values:minutes.map(p=>[p.x,100*(p.hr-rest)/(max-rest)])});
    if (positive(r1)) {
      const rolling=[];
      for (let i=9;i<minutes.length;i++) {
        const window=minutes.slice(i-9,i+1);
        if (window.at(-1).x-window[0].x>540.01) continue;
        const watts=window.reduce((sum,p)=>sum+p.w,0),hr=window.reduce((sum,p)=>sum+p.hr,0);
        rolling.push([minutes[i].x,100*(1-watts/hr/r1)]);
      }
      if (rolling.length) normalized.push({name:'10 min decoupling',values:rolling});
    }
    const series=(xf,yf)=>[false,true].map((second,i)=>({name:i?'Second half':'First half',values:minutes.filter(p=>(p.x>=mid)===second).map(p=>[xf(p),yf(p)])}));
    return '<div class="ra-card"><h4>Aerobic decoupling</h4><p>Compare the power-to-heart-rate ratio (W/bpm) across two halves of a steady effort. Trim the warm-up and cooldown, or shift heart rate later to account for its delayed response.</p>'+
      '<div class="ra-controls"><label>From (min)<input type="number" data-ra="from" min="0" max="'+Math.ceil(m.end/60)+'" step="any" value="'+Number((lo/60).toFixed(2))+'"></label><label>To (min)<input type="number" data-ra="to" min="0" max="'+Math.ceil(m.end/60)+'" step="any" value="'+Number((hi/60).toFixed(2))+'"></label><label>HR delay (sec)<input type="number" data-ra="lag" min="0" max="60" step="1" value="'+lag+'"></label>'+button('trim','Apply range')+'</div>'+
      '<p role="status" class="ra-range-error"></p>'+
      (finite(drift)?'<div class="ra-kpi"><b>'+num(drift,1)+'%</b><span>Efficiency loss from first half to second · '+num(r1,2)+' to '+num(r2,2)+' W/bpm</span></div>':message('The selected range needs more paired power and heart-rate samples in both halves.'))+
      chart('Power / heart rate over elapsed time (W/bpm)',series(p=>p.x,p=>p.ratio),{scatter:true,xLabel:clock,yLabel:x=>num(x,1)})+
      chart('Heart rate (bpm) versus power (W)',series(p=>p.w,p=>p.hr),{scatter:true})+
      (normalized.length>1?chart('Power, heart-rate reserve and decoupling (%), where measured',normalized,{xLabel:clock}):'')+'</div>';
  }
  function trackPoint(parts,time) {
    let lo=0,hi=parts.length;
    while (lo<hi) {const mid=(lo+hi)>>>1;if (parts[mid].a<=time) lo=mid+1;else hi=mid;}
    const p=parts[lo-1];
    return p && (time<p.b || (lo===parts.length && time===p.b))?p.v:null;
  }
  function timeline(m) {
    const fields=[['Elapsed time',clock(m.activity.elapsedSeconds)],['Coasting',clock(m.activity.coastingSeconds)],
      ['Mechanical work',finite(m.activity.workKj)?num(m.activity.workKj)+' kJ':null],['Variability index',num(m.activity.variability,2)],
      ['Efficiency factor',num(m.activity.efficiency,2)],['Cycling eFTP',positive(m.activity.eftp)?num(m.activity.eftp)+' W':null],
      ['HR-based load estimate',num(m.activity.loadFromHR)],['Fitness',num(m.activity.ctl,1)],['Fatigue',num(m.activity.atl,1)],
      ['Resting heart rate',positive(m.activity.restingHR)?num(m.activity.restingHR)+' bpm':null],
      ['Threshold heart rate',positive(m.activity.thresholdHR)?num(m.activity.thresholdHR)+' bpm':null]]
      .filter(([,v])=>v && v!=='—');
    const metrics=fields.length?'<details><summary>Recording metrics</summary>'+table(['Metric','Value'],fields)+'</details>':'';
    if (!m.hasPlot) return missing(m.detail,'recorded sensor samples for a timeline')+metrics;
    return '<section class="rt-shell" aria-label="Synchronized sensor charts"></section>'+metrics;
  }
  function gpsImage(path) {
    const pts=(path||[]).filter(point);
    if (pts.length<2) return '';
    // Continuous longitudes prevent an antimeridian crossing from spanning the map.
    let prev=pts[0][1], lon=prev;
    const scale=Math.max(.0001,Math.cos(pts[0][0]*radians));
    const projected=pts.map(([lat,x])=>{lon+=(x-prev+540)%360-180;prev=x;return [lon*scale,-lat];});
    const lo=[Infinity,Infinity], hi=[-Infinity,-Infinity];
    for (const p of projected) for (let k=0;k<2;k++) {lo[k]=Math.min(lo[k],p[k]);hi[k]=Math.max(hi[k],p[k]);}
    const factor=Math.min(584/(hi[0]-lo[0]||.00001),232/(hi[1]-lo[1]||.00001));
    const xy=p=>[(p[0]-(lo[0]+hi[0])/2)*factor+320,(p[1]-(lo[1]+hi[1])/2)*factor+134];
    const stride=Math.max(1,Math.ceil(pts.length/1600));
    const d=projected.filter((p,i)=>i%stride===0||i===pts.length-1).map(p=>xy(p).map(n=>n.toFixed(1)).join(',')).join(' ');
    const a=xy(projected[0]),b=xy(projected.at(-1));
    return '<figure class="ra-chart ra-map"><figcaption>Recorded GPS track</figcaption><svg viewBox="0 0 640 268" role="img" aria-label="Recorded GPS track, north up"><path class="ra-grid" d="M0 67H640M0 134H640M0 201H640M160 0V268M320 0V268M480 0V268"/><polyline class="ra-line ra-s0" points="'+d+'"/><circle cx="'+a[0]+'" cy="'+a[1]+'" r="6" class="ra-fill ra-s1"><title>Start</title></circle><rect x="'+(b[0]-4)+'" y="'+(b[1]-4)+'" width="8" height="8" class="ra-fill ra-s0"><title>Finish</title></rect><text x="612" y="23">N ↑</text></svg><p>Circle marks the start. Square marks the finish.</p></figure>';
  }
  function routePanel(m) {
    const path=m.streams.latlng, map=gpsImage(path);
    const fingerprint=routeFingerprint(path);
    const candidates=new Map();
    for (const row of m.detail.routeMatches||[]) if (row?.id && row.id!==m.row.id && row.id!==m.activity.id && !(row.providerId && row.providerId===m.activity.providerId)) candidates.set(row.providerId || row.id,row);
    for (const row of m.others) {
      if (row.id===m.row.id || row.id===m.activity.id || (row.providerId && row.providerId===m.activity.providerId) || candidates.has(row.providerId || row.id)) continue;
      const routeId=row.routeId||row.detail?.routeId;
      const sameId=routeId && m.activity.routeId && String(routeId)===String(m.activity.routeId);
      const gps=row.detail?.streams?.latlng || row.streams?.latlng;
      if (sameId || (fingerprint && gps && sameRoute(fingerprint,routeFingerprint(gps)))) candidates.set(row.providerId || row.id,row);
    }
    if (!map && !candidates.size) return missing(m.detail,'GPS or matched route data');
    const label=m.activity.routeName?'<p>'+esc(m.activity.routeName)+'</p>':'';
    if (!candidates.size) return label+map+message('No repeat found among activities with available route IDs or GPS tracks.');
    const rows=[...candidates.values(),{...m.row,...m.activity}].sort((a,b)=>String(a.date).localeCompare(String(b.date)));
    const series=(key,fallback)=>rows.map(a=>[Date.parse(a.date+'T00:00:00Z'),finite(a[key])?a[key]:fallback?.(a)]).filter(p=>p.every(finite));
    const pace=a=>positive(a.km)&&positive(a.minutes)?a.km*60/a.minutes:null;
    const xLabel=x=>new Date(x).toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
    return label+map+'<section><h4>Rides on this route</h4>'+chart('Average speed over repeat rides (km/h)',[{values:series('speedKph',pace)}],{xLabel,scatter:true})+
      chart('Average heart rate over repeat rides (bpm)',[{values:series('avgHR')}],{xLabel,scatter:true})+
      table(['Date','Activity','Distance','Time','Average HR','NP'],rows.map(a=>[a.date,a.title,num(a.km,1)+' km',clock(a.minutes*60),finite(a.avgHR)?num(a.avgHR)+' bpm':'—',finite(a.np)?num(a.np)+' W':'—']))+'</section>';
  }
  const ivFields=[['label','Name'],['type','Type'],['start','Start'],['seconds','Duration'],['avgPower','Avg W'],['cadence','Avg rpm'],['torque','Torque (Nm)'],['avgHR','Avg bpm'],['maxHR','Max bpm'],['gradient','Grade (%)'],['intensity','Intensity (%)'],['zone','Zone']];
  function intervalRows(m,filter,selected) {
    return (m.detail.intervals||[]).map((r,index)=>({...r,index})).filter(r=>filter==='all' || (filter==='selected'?selected.has(r.index):String(r.type||'').toLowerCase()===filter));
  }
  function intervalPanel(m,filter,selected) {
    if (!m.detail.intervals?.length) return missing(m.detail,'recorded laps or detected intervals');
    const types=[...new Set(m.detail.intervals.map(i=>String(i.type||'').toLowerCase()))].filter(Boolean);
    const rows=intervalRows(m,filter,selected), fields=ivFields.filter(([k])=>k==='type'||m.detail.intervals.some(i=>i[k]!=null));
    const options=[['all','All intervals'],['selected','Selected'],...types.filter(t=>!['all','selected'].includes(t)).map(t=>[t,t[0].toUpperCase()+t.slice(1)])];
    const rowMarkup=r=>{
      const range=m.intervalByIndex.get(r.index);
      const cells=fields.map(([k])=>{
        const value=k==='seconds'||k==='start'?clock(r[k]):finite(r[k])?num(r[k],1):r[k]??'—';
        const text=k==='start' && range && m.hasPlot ? '<button type="button" class="rt-link" data-ra="inspect" data-index="'+r.index+'" aria-label="Inspect interval '+(r.index+1)+' at '+esc(value)+'">'+esc(value)+'</button>':esc(value);
        return '<td>'+text+'</td>';
      });
      return '<tr><td><input type="checkbox" data-ra-iv="'+r.index+'" aria-label="Select interval '+(r.index+1)+'"'+(selected.has(r.index)?' checked':'')+'></td>'+cells.join('')+'</tr>';
    };
    return '<div class="ra-controls"><label>Interval group<select data-ra="interval-filter">'+options.map(([v,l])=>'<option value="'+esc(v)+'"'+(v===filter?' selected':'')+'>'+esc(l)+'</option>').join('')+'</select></label>'+button('export-intervals','Download intervals CSV')+'</div>'+
      (rows.length?'<div class="ra-scroll" role="region" tabindex="0" aria-label="Recorded intervals"><table><thead><tr><th>Select</th>'+fields.map(([,l])=>'<th>'+esc(l)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(rowMarkup).join('')+'</tbody></table></div>':message('No intervals in this selection.'));
  }
  function render(container,row,ctx={}) {
    if (!container || !row) return;
    const m=modelFor(row,ctx),selected=new Set(),tabs=['Timeline','Power','Heart rate','Route','Data'];
    let tab=tabs[0],from=0,to=m.end,lag=0,group='all';
    container.classList.add('ra-detail');
    container.innerHTML='<nav class="ra-tabs view-tabs" aria-label="Activity analysis">'+tabs.map((t,i)=>'<button type="button" data-ra-tab="'+i+'" aria-pressed="'+(!i)+'">'+t+'</button>').join('')+'</nav><div class="ra-pane"></div>';
    const pane=container.querySelector('.ra-pane');
    m.parts.power30=timelineView.trailingPower(m.parts.watts);
    m.distance=segments(m.streams,'distance');
    m.ranges=timelineView.ranges(m.detail,m.end);
    m.hasPlot=m.ranges.length>0 || Object.values(m.parts).some(p=>p.length);
    m.intervalByIndex=new Map(m.ranges.filter(r=>r.kind==='interval').map(r=>[r.index,r]));
    function draw() {
      if (tab==='Timeline') pane.innerHTML=timeline(m);
      if (tab==='Power'||tab==='Heart rate') {
        const sensor=tab==='Power'?'watts':'heartrate';
        const hasSummary=sensor==='watts' ? m.activity.powerZoneSeconds || m.activity.powerPeaks : m.activity.hrZoneSeconds || m.activity.hrPeaks;
        if (!m.parts[sensor].length && !hasSummary) {
          pane.innerHTML=missing(m.detail,sensor==='watts'?'power samples or measured power efforts':'heart-rate samples or measured zones');return;
        }
        pane.innerHTML='<div class="ra-split">'+zonePanel(m,sensor)+distributionPanel(m,sensor)+'</div>'+peakPanel(m,sensor)+(sensor==='watts'?efficiencyPanel(m,from,to,lag):'');
      }
      if (tab==='Route') pane.innerHTML=routePanel(m);
      if (tab==='Data') pane.innerHTML=intervalPanel(m,group,selected);
      if (tab==='Timeline') {
        const shell=pane.querySelector('.rt-shell');
        if (shell) timelineView.mount(shell,m,{trace,trackPoint,clock,esc,num,sensors,csv});
        if (m.detail.intervals?.length) {
          const panel=document.createElement('details');
          panel.className="ra-intervals";
          panel.innerHTML='<summary>Intervals · '+m.detail.intervals.length+'</summary>'+intervalPanel(m,group,selected);
          pane.append(panel);
        }
      }
    }
    function redrawTable(){
      if(tab!=='Timeline') {draw();return;}
      const panel=pane.querySelector('.ra-intervals');
      panel.innerHTML='<summary>Intervals · '+m.detail.intervals.length+'</summary>'+intervalPanel(m,group,selected);
    }
    container.querySelector('.ra-tabs').onclick=e=>{
      const b=e.target.closest('[data-ra-tab]'); if (!b) return;
      tab=tabs[+b.dataset.raTab];
      for (const el of b.parentNode.children) el.setAttribute('aria-pressed',String(el===b));
      draw();
    };
    pane.onchange=e=>{
      if(e.target.dataset.ra==='interval-filter') {group=e.target.value;redrawTable();pane.querySelector('[data-ra=interval-filter]')?.focus();}
      const id=e.target.dataset.raIv;
      if(id!=null) {
        if(e.target.checked) selected.add(+id);else selected.delete(+id);
        if(group==='selected') {redrawTable();pane.querySelector('[data-ra-iv], [data-ra=interval-filter]')?.focus();}
      }
    };
    pane.onclick=e=>{
      const action=e.target.closest('button[data-ra]')?.dataset.ra;
      if (action==='inspect') {
        const range=m.intervalByIndex.get(Number(e.target.closest('button').dataset.index));
        if (!range) return;
        m.zoom=range;m.cursor=(range.start+range.end)/2;
        container.querySelector('[data-ra-tab="0"]').click();
        pane.querySelector('[data-ra=cursor]')?.focus({preventScroll:true});
        pane.querySelector('.rt-shell')?.scrollIntoView({block:'start'});
      }
      if (action==='trim') {
        const low=pane.querySelector('[data-ra=from]').valueAsNumber*60, high=pane.querySelector('[data-ra=to]').valueAsNumber*60;
        if (!finite(low)||!finite(high)||low<0||high>m.end+.31||high<=low) {pane.querySelector('.ra-range-error').textContent='Enter a start before the end, within the recorded activity.';return;}
        const delay=pane.querySelector('[data-ra=lag]').valueAsNumber;
        if (!Number.isInteger(delay)||delay<0||delay>60) {pane.querySelector('.ra-range-error').textContent='Choose a heart-rate delay between 0 and 60 seconds.';return;}
        from=low;to=Math.min(high,m.end);lag=delay;draw();pane.querySelector('[data-ra=trim]')?.focus();
      }
      if (action==='export-intervals') csv(ivFields.map(([,h])=>h),intervalRows(m,group,selected).map(r=>ivFields.map(([k])=>r[k])),'activity-intervals.csv');
      if (action==='export-efforts') {
        const sensor=tab==='Power'?'watts':'heartrate',[a,b]=peakSeries(m,sensor);
        const prior=new Map(b.values),unit=sensors[sensor][1];
        csv(['Seconds',unit,'Prior 42-day best ('+unit+')',...(sensor==='watts'&&m.weight?['W/kg']:[])],a.values.map(([s,v])=>[s,v,prior.get(s),...(sensor==='watts'&&m.weight?[Math.round(100*v/m.weight)/100]:[])]),'activity-efforts.csv');
      }
    };
    draw();
  }

  function renderCompare(container,activities,details=[]) {
    if (!container) return;
    container.classList.add('ra-detail');
    const models=activities.map((a,i)=>modelFor(a,{detail:details[i]||a.detail}));
    const keys=Object.keys(sensors).filter(k=>models.some(m=>m.parts[k].length));
    const chartEnd=Math.max(0,...models.map(m=>m.end));
    if (!keys.length) {
      container.innerHTML=message('Overlay timelines are available for compared activities with recorded sensor samples.');
      return;
    }
    container.innerHTML=keys.map(k=>{
      const series=models.map(m=>({name:m.row.title||'Activity',values:trace(m.parts[k])})).filter(s=>s.values.length);
      return chart(sensors[k][0]+' ('+sensors[k][1]+') by elapsed time',series,{xBounds:[0,chartEnd],xLabel:clock})+(series.length===1?'<p>'+esc(series[0].name)+'</p>':'');
    }).join('');
  }
  return {render,renderCompare,summarizeRecording,segments,rollingPeaks,histogram,efficiency,routeFingerprint,sameRoute};
});
