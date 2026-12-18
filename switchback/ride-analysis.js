/* Recorded activity analytics. All elapsed times and zone durations are in seconds. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require("./ride-timeline.js"));
  else root.RideAnalysis = factory(root.RideTimeline);
})(globalThis, function (timelineView) {
  'use strict';
  const finite = Number.isFinite;
  const positive = x => finite(x) && x > 0;
  const esc = text => String(text ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const formats = [0,1,2].map(maximumFractionDigits=>new Intl.NumberFormat('en-US',{maximumFractionDigits}));
  const num = (x, places = 0) => finite(x) ? formats[places].format(x) : '—';
  const secondsLabel = s => s >= 3600 ? num(s / 3600, 1) + 'h' : s >= 60 ? num(s / 60, 1) + 'm' : num(s) + 's';
  function clock(seconds) {
    if (!finite(seconds)) return '—';
    const s = Math.round(seconds);
    return (s >= 3600 ? Math.floor(s / 3600) + ':' : '') + String(Math.floor(s % 3600 / 60)).padStart(s >= 3600 ? 2 : 1, '0') + ':' + String(s % 60).padStart(2, '0');
  }
  // Keep the original units for calculations and convert once for display.
  const sensors = {watts:['Power','W'], heartrate:['Heart rate','bpm'], cadence:['Cadence','rpm'],
    altitude:['Elevation','ft',v=>v/.3048], velocity_smooth:['Speed','mph',v=>v/1.609344], temp:['Temperature','°F',v=>v*1.8+32],
    grade_smooth:['Grade','%'], torque:['Torque','Nm'], wbal:['W′ balance','kJ',v=>v/1000],
    respiration:['Breathing','br/min'], smo2:['SmO₂ 1','%'], smo2_2:['SmO₂ 2','%'],
    left_balance:['Left balance','%'], left_pedal_smoothness:['Smoothness L','%'], right_pedal_smoothness:['Smoothness R','%'],
    left_torque_effectiveness:['Torque eff. L','%'], right_torque_effectiveness:['Torque eff. R','%']};
  const signedChannels=new Set(['altitude','temp','grade_smooth','wbal']);
  const pedalChannels=new Set(['left_balance','left_pedal_smoothness','right_pedal_smoothness',
    'left_torque_effectiveness','right_torque_effectiveness']);
  function validReading(k,v) {
    return finite(v) && (k!=='watts' || validPower(v)) && (v>=0 || signedChannels.has(k)) &&
      (v>0 || k!=='heartrate' && k!=='respiration') && (sensors[k]?.[1]!=='%' || k==='grade_smooth' || v<=100);
  }
  function displayValue(key,value) {
    const convert=sensors[key]?.[2];
    return convert&&finite(value)?convert(value):value;
  }
  const durations = [1,2,5,10,15,20,30,60,120,180,300,600,1200,1800,3600,5400,7200,10800,18000];
  // A measurement describes the interval up to the next sample. Drop missing
  // values and pauses rather than filling holes or extending the final sample.
  function gapLimit(time) {
    const gaps = [];
    for (let i=1; i<time.length; i++) {
      const dt = time[i]-time[i-1];
      if (finite(time[i]) && finite(time[i-1]) && dt>0 && dt<=60) gaps.push(dt);
    }
    gaps.sort((a,b)=>a-b);
    return Math.min(60,Math.max(3,3*(gaps[Math.floor(gaps.length/2)] || 1)));
  }
  function segments(streams, channel, limit) {
    const time = streams?.time, values = streams?.[channel];
    if (!Array.isArray(time) || !Array.isArray(values) || time.length < 2) return [];
    limit??=gapLimit(time);
    const result = [];
    for (let i=0; i<time.length-1; i++) {
      const a=time[i], b=time[i+1], value=values[i];
      if (!finite(a) || !finite(b) || a<0 || b<=a || b-a>limit || a<(result.at(-1)?.b ?? 0)) continue;
      if (!validReading(channel,value)) continue;
      if (streams.moving?.[i] === false || streams.moving?.[i] === 0) continue;
      if (pedalChannels.has(channel) && streams.cadence?.[i]===0) continue;
      result.push({a,b,v:channel==='velocity_smooth'?value*3.6:value});
    }
    return result;
  }

  // Exact time-weighted means for piecewise-constant recordings. The maximum
  // lies at a window with either edge on a signal boundary.
  function rollingWindows(parts, windows, peaks={}) {
    if (!windows.length || !parts.length) return peaks;
    const runs = [];
    for (const part of parts) {
      if (!runs.length || runs.at(-1).at(-1).b !== part.a) runs.push([]);
      runs.at(-1).push(part);
    }
    for (const run of runs) {
      const first = run[0].a, last = run.at(-1).b;
      const starts = run.map(p=>p.a).concat(last), sums = [0];
      let longest=0;
      for (const {a,b,v} of run) {
        longest=Math.max(longest,b-a);
        sums.push(sums.at(-1)+(b-a)*v);
      }
      for (const seconds of windows) {
        if (last-first < seconds || !positive(seconds)) continue;
        // Do not label a sample average of longer duration as a shorter peak.
        if (longest>seconds) {
          const supported=run.filter(p=>p.b-p.a<=seconds);
          if (supported.length) rollingWindows(supported,[seconds],peaks);
          continue;
        }
        let best=peaks[seconds]?.mean ?? -Infinity, start=peaks[seconds]?.start;
        for (const anchorStart of [true,false]) {
          let j=0;
          for (let i=0; i<starts.length; i++) {
            const target = starts[i]+(anchorStart?seconds:-seconds);
            if (target < first) continue;
            if (target > last) break;
            while (j+1<starts.length && starts[j+1]<=target) j++;
            const integral = sums[j] + (run[j]?.v || 0)*(target-starts[j]);
            const mean=Math.abs(integral-sums[i])/seconds;
            const at=anchorStart?starts[i]:target;
            if (mean>best || (mean===best && at<start)) {best=mean;start=at;}
          }
        }
        if (finite(best)) peaks[seconds]={mean:best,start};
      }
    }
    return peaks;
  }
  function rollingPeaks(parts, windows=durations) {
    return Object.fromEntries(Object.entries(rollingWindows(parts,windows)).map(([s,p])=>[s,p.mean]));
  }

  const sessionWindows=[...durations,45,90,480,720,900,2700,14400,21600,28800,36000,43200];
  // Exclude the FIT unsigned 16-bit missing-value marker.
  const validPower=v=>finite(v) && v>=0 && v<65535;
  // Pass the chart's precomputed watts segments to reuse its exact gap boundaries.
  // When supplied, requested is the entire list of durations, in whole seconds.
  function sessionEfforts(row, detail=row?.detail, wattsParts, requested) {
    const streams=detail?.streams || row?.streams;
    const parts=Array.isArray(wattsParts)?wattsParts:segments(streams,'watts');
    const sources=[row,detail];
    // A final sample has no duration but can still set an instantaneous maximum.
    let maxPower=null;
    const observe=value=>{
      if (validPower(value) && (maxPower===null || value>maxPower)) maxPower=value;
    };
    for (const source of sources) observe(source?.maxPower);
    if (Array.isArray(streams?.time) && Array.isArray(streams.watts)) {
      let previous=-1;
      for (let i=0;i<streams.time.length;i++) {
        const t=streams.time[i];
        if (!finite(t) || t<0 || t<=previous) continue;
        previous=t;
        if (streams.moving?.[i]!==false && streams.moving?.[i]!==0) observe(streams.watts[i]);
      }
    } else for (const p of parts) observe(p.v);

    const limit=7*86400;
    const validSeconds=s=>Number.isInteger(s) && s>0 && s<=limit;
    const reported=new Map();
    // Stored minutes may have been rounded by the importer. Use the timer when
    // available and allow one second of rounding only for minute-based values.
    const cap=[row?.timerSeconds,detail?.timerSeconds,
      ...sources.map(s=>positive(s?.minutes)?s.minutes*60+1:null),
      row?.movingSeconds,detail?.movingSeconds,row?.elapsedSeconds,detail?.elapsedSeconds].find(positive) ?? limit;
    for (const source of sources) {
      const peaks=source?.powerPeaks;
      if (!peaks || typeof peaks!=='object' || Array.isArray(peaks)) continue;
      for (const [key,watts] of Object.entries(peaks)) {
        const seconds=Number(key);
        if (String(seconds)===key && validSeconds(seconds) && seconds<=cap && validPower(watts) && watts>0)
          reported.set(seconds,watts);
      }
    }
    const choices=requested ?? [...sessionWindows,...reported.keys()];
    const windows=Array.isArray(choices)?[...new Set(choices.filter(validSeconds))].sort((a,b)=>a-b):[];
    const measured=rollingWindows(parts.filter(p=>validPower(p.v)),windows);
    const efforts=[];
    for (const seconds of windows) {
      const best=measured[seconds];
      if (best) efforts.push({seconds,watts:best.mean,start:best.start});
      else if (reported.has(seconds)) efforts.push({seconds,watts:reported.get(seconds),start:null});
    }
    return {maxPower,efforts};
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

  function inspector(points,scatter,top=15,bottom=159) {
    return points.length ? ' data-inspect data-top="'+top+'" data-bottom="'+bottom+'"'+
      (scatter?' data-scatter':'')+' data-points="'+esc(JSON.stringify(points))+'"' : '';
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
    const markers=[];
    let svg='';
    for (let i=0;i<=3;i++) {
      const y=ylo+(yhi-ylo)*i/3;
      svg+='<line class="ra-grid" x1="'+L+'" x2="'+R+'" y1="'+Y(y)+'" y2="'+Y(y)+'"/><text x="'+(L-6)+'" y="'+(Y(y)+4)+'" text-anchor="end">'+esc(yLabel(y))+'</text>';
    }
    const xticks = options.xticks || [0,.25,.5,.75,1].map(f=>xinv(xlo+(xhi-xlo)*f));
    for (const x of xticks.filter(x=>xfun(x)>=xlo && xfun(x)<=xhi)) svg+='<text x="'+X(x)+'" y="181" text-anchor="'+(X(x)>R-20?'end':'middle')+'">'+esc(xLabel(x))+'</text>';
    series.forEach((s,k)=>{
      if (!s.values.length) return;
      for(const [x,y,context] of s.inspections || s.values) {
        if (!finite(x) || !finite(y)) continue;
        const label=[context,s.name,(options.readX||xLabel)(x),(options.readY||yLabel)(y)].filter(Boolean).join(' · ');
        markers.push({x:+X(x).toFixed(2),y:+Y(y).toFixed(2),label});
      }
      let path='', pen=false;
      for (const [x,y] of s.values) {
        if (!finite(x) || !finite(y)) {pen=false;continue;}
        const xx=X(x).toFixed(2), yy=Y(y).toFixed(2);
        if (options.bars) {
          const width=Math.max(1, Math.min(30,(R-L)*options.bin/(xhi-xlo)*.9));
          svg+='<rect class="ra-fill ra-s'+k+'" x="'+(Number(xx)-width/2)+'" y="'+yy+'" width="'+width+'" height="'+Math.max(0,B-Number(yy))+'"/>';
        } else if (options.scatter || s.values.length===1) {
          svg+='<circle class="ra-fill ra-s'+k+'" cx="'+xx+'" cy="'+yy+'" r="3.3"/>';
        } else {path+=(pen?'L':'M')+xx+' '+yy;pen=true;}
      }
      if (path) svg+='<path class="ra-line ra-s'+k+'" d="'+path+'"/>';
    });
    if(!options.scatter) markers.sort((a,b)=>a.x-b.x);
    return '<figure class="ra-chart"><figcaption>'+esc(title)+'</figcaption><svg viewBox="0 0 666 191" role="img" aria-label="'+esc(title)+'"'+inspector(markers,options.scatter,T,B)+'>'+svg+'</svg>'+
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
    // A long ride may have hundreds of thousands of samples. Buffer only
    // one block of serialized rows at a time, including on mobile.
    const blocks=[];
    let block=headers.map(quote).join(',');
    for (const row of rows) {
      block+='\r\n'+row.map(quote).join(',');
      if (block.length>65536) {blocks.push(block);block='';}
    }
    blocks.push(block);
    const url=URL.createObjectURL(new Blob(blocks,{type:'text/csv;charset=utf-8'}));
    const a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  // Keep every timestamp, including the last point and stopped samples.
  // Track coordinates are exported only when the rider explicitly enables them.
  function sampleExport(streams,includeGps=false) {
    const {time=[],moving,distance,latlng}=streams;
    const keys=Object.keys(sensors).filter(k=>Array.isArray(streams[k])&&streams[k].some(v=>validReading(k,v)));
    const gps=includeGps && Array.isArray(latlng) && latlng.some(point);
    const headers=['Elapsed (s)',...(moving?['Moving']:[]),...(distance?['Distance (m)']:[]),
      ...keys.map(k=>sensors[k][0]+' ('+sensors[k][1]+')'),...(gps?['Latitude','Longitude']:[])];
    function* rows() {
      for (let i=0;i<time.length;i++) {
        if (!finite(time[i]) || time[i]<0) continue;
        const row=[time[i]];
        if (moving) row.push([true,false,1,0].includes(moving[i])?Number(moving[i]):null);
        if (distance) row.push(validReading('distance',distance[i])?distance[i]:null);
        for (const k of keys) {
          const v=streams[k][i];
          row.push(validReading(k,v)?+displayValue(k,k==='velocity_smooth'?v*3.6:v).toFixed(5):null);
        }
        if (gps) row.push(...(point(latlng[i])?latlng[i].slice(0,2):[null,null]));
        yield row;
      }
    }
    return {headers,rows:rows()};
  }
  function samplePanel(m) {
    if(!m.streams.time?.length || !(Object.values(m.parts).some(parts=>parts.length) || m.streams.distance || m.streams.latlng)) return '';
    return '<section class="ra-card ra-samples"><div><h4>Recorded samples</h4>'+
      '<p>Full ride · '+num(m.streams.time.length)+' timestamps. Gaps stay blank.</p></div><div class="ra-controls">'+
      (m.streams.latlng?.some(point)?'<label><input type="checkbox" data-ra-gps> Include GPS coordinates</label>':'')+
      button('export-samples','Download samples CSV')+'</div></section>';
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
    globalThis.RideTelemetry?.mergeZones?.(activity,row,detail);
    const streams=detail.streams || row.streams || {};
    const limit=gapLimit(streams.time || []);
    const parts=Object.fromEntries(Object.keys(sensors).map(k=>[k,segments(streams,k,limit)]));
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
    return chart(sensor==='watts'?'Best average power by duration (W)':'Highest average heart rate by duration (bpm)',data,{log:true,xLabel:secondsLabel,xticks:[1,5,30,120,600,3600,18000],readY:y=>num(y)+' '+unit})+
      '<details><summary>Efforts and CSV</summary>'+table(['Duration','This activity',...(unit==='W'&&m.weight?['Relative power']:[]),...(data.length>1?['Prior best ('+unit+')']:[])],rows)+button('export-efforts','Download efforts CSV')+'</details>';
  }
  function distributionPanel(m,key) {
    const unit=sensors[key][1],parts=m.parts[key];
    if (!parts.length) return missing(m.detail,key==='watts'?'power samples for a distribution':'heart-rate samples for a distribution');
    const step=key==='watts'?25:5, bins=histogram(parts,step);
    const values=bins.map(([x,y])=>[x+step/2,y]);
    const charts=chart(key==='watts'?'Time by power (W)':'Time by heart rate (bpm)',[{values}],{bars:true,bin:step,zero:true,xBounds:[bins[0][0],bins.at(-1)[0]+step],xLabel:x=>num(x),yLabel:secondsLabel,
      readX:x=>num(x-step/2)+'–'+num(x+step/2-1)+' '+unit,readY:clock});
    if (key==='watts') return charts;
    let t=0;
    const cumulative=histogram(parts,1).reverse().map(([x,y])=>[x,t+=y]).reverse();
    return charts+chart('Time at or above each heart rate (bpm)',[{values:cumulative}],{zero:true,yLabel:secondsLabel,readX:x=>'≥ '+num(x)+' bpm',readY:clock});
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
      chart('Power / heart rate over elapsed time (W/bpm)',series(p=>p.x,p=>p.ratio),{scatter:true,xLabel:clock,yLabel:x=>num(x,1),readY:y=>num(y,2)+' W/bpm'})+
      chart('Heart rate (bpm) versus power (W)',series(p=>p.w,p=>p.hr),{scatter:true,readX:x=>num(x)+' W',readY:y=>num(y)+' bpm'})+
      (normalized.length>1?chart('Power, heart-rate reserve and decoupling (%), where measured',normalized,{xLabel:clock,readY:y=>num(y,1)+'%'}):'')+'</div>';
  }
  function trackPoint(parts,time) {
    let lo=0,hi=parts.length;
    while (lo<hi) {const mid=(lo+hi)>>>1;if (parts[mid].a<=time) lo=mid+1;else hi=mid;}
    const p=parts[lo-1];
    return p && (time<p.b || (lo===parts.length && time===p.b))?p.v:null;
  }
  // Missing samples and stopped periods contribute neither time nor work.
  function sensorStats(parts) {
    if (!parts?.length) return {};
    let seconds=0,total=0,min=Infinity,max=-Infinity;
    for (const {a,b,v} of parts) {
      const dt=b-a;
      seconds+=dt;
      total+=dt*v;
      min=Math.min(min,v);max=Math.max(max,v);
    }
    return {seconds,total,min,max,mean:total/seconds};
  }
  function recordingMetrics(a,parts={},weight=a.weightKg,ftp=a.ftp) {
    const groups=[];
    const add=(title,rows)=>{
      const values=rows.filter(([,value])=>value!=null && value!=='');
      if(values.length) groups.push({title,values});
    };
    const qty=(value,unit='',places=0)=>finite(value)?num(value,places)+(unit?' '+unit:''):null;
    const pct=value=>finite(value)?num(value,1)+'%':null;
    const elapsed=value=>finite(value) && value>=0?clock(value):null;
    const altitude=value=>qty(displayValue('altitude',value),'ft');
    const temperature=value=>qty(displayValue('temp',value),'°F',1);
    const kj=value=>qty(displayValue('wbal',value),'kJ',1);
    const mph=value=>finite(value)?qty(value*3.6/1.609344,'mph',1):null;
    const vertical=value=>finite(value)?qty(value*60/.3048,'ft/min',1):null;
    const label=value=>typeof value==='string'?value.trim():null;
    const ratio=(value,base)=>finite(value) && positive(base)?value/base:null;
    const cycling=/ride|cycl|bik|bmx|mtb/i.test(a.sport||a.activityType||'');
    const watts=sensorStats(parts.watts), hr=sensorStats(parts.heartrate), cadence=sensorStats(parts.cadence);
    const speed=sensorStats(parts.velocity_smooth), temp=sensorStats(parts.temp), height=sensorStats(parts.altitude);
    const breath=sensorStats(parts.respiration), torque=sensorStats(parts.torque), grade=sensorStats(parts.grade_smooth);
    const balance=a.avgLeftBalance??sensorStats(parts.left_balance).mean;
    const avgPower=a.avgPower??a.avgWatts??watts.mean,avgHR=a.avgHR??hr.mean;
    const maxSpeed=finite(a.maxSpeed)?a.maxSpeed*3.6:speed.max;
    const te=(value)=>finite(value)&&value>=0&&value<=5?num(value,1)+' / 5':null;
    const effect=typeof a.trainingEffectLabel==='string'?a.trainingEffectLabel.replaceAll('_',' ').toLowerCase().replace(/^./,c=>c.toUpperCase()):null;
    add('Training effect',[
      ['Primary benefit',effect],['Aerobic',te(a.trainingEffect)],['Anaerobic',te(a.anaerobicEffect)],
      ['Aerobic benefit',label(a.aerobicBenefit)],['Anaerobic benefit',label(a.anaerobicBenefit)],
      ['Garmin personal record',typeof a.personalRecord==='boolean'?(a.personalRecord?'Yes':'No'):null],
      ['Garmin exercise load',qty(a.garminLoad)],['Peak load (FIT)',qty(a.trainingLoadPeak,'',1)],['VO₂ max',qty(a.vo2,'ml/kg/min',1)],
      ['Moderate',qty(a.moderateMinutes,'min')],['Vigorous',qty(a.vigorousMinutes,'min')],
      ['Body Battery change',qty(a.bodyBatteryChange,'points')]
    ]);
    add('Power and efficiency',[
      ['Min power',qty(a.minPower??watts.min,'W')],['Max power',qty(a.maxPower??watts.max,'W')],['Average W/kg',qty(ratio(avgPower,weight),'W/kg',2)],
      ['Normalized W/kg',qty(ratio(a.np,weight),'W/kg',2)],
      ['Variability index',qty(a.variability??ratio(a.np,avgPower),'',2)],
      ['Efficiency factor',qty(a.efficiency??ratio(a.np,avgHR),'W/bpm',2)],
      ['Power / heart rate',qty(a.powerHR??ratio(avgPower,avgHR),'W/bpm',2)],
      ['Zone 2 power / HR',qty(a.powerHRZ2,'W/bpm',2)],['Reported decoupling',pct(a.decoupling)],
      ['Zone 2 samples',qty(a.powerHRZ2Minutes,'min',1)],
      ['Time above FTP',positive(ftp)&&watts.seconds?elapsed(parts.watts.reduce((n,p)=>n+(p.v>ftp?p.b-p.a:0),0)):null],
      [finite(a.workKj)?'Mechanical work':'Sampled work',qty(a.workKj??watts.total/1000,'kJ',1)],
      ['Work above FTP',qty(a.workAboveFtpKj,'kJ',1)],
      ['Peak W′ depletion',kj(a.maxWbalDepletion)],['Lowest W′ balance',kj(sensorStats(parts.wbal).min)]
    ]);
    add('Equipment',[
      ['Device',label(a.deviceName)],['Manufacturer',label(a.manufacturer)],['Power meter',label(a.powerMeter)],
      ...(Array.isArray(a.accessories)?a.accessories.map((v,i)=>['Accessory '+(i+1),label(v)]):[]),
      ['Front shifts',qty(a.frontShifts)],['Rear shifts',qty(a.rearShifts)],
      ['Avg e-bike assist',pct(a.avgEbikeAssistLevelPercent)],
      ['E-bike battery used',pct(a.eBikeBatteryUsage)],['E-bike battery remaining',pct(a.eBikeBatteryRemaining)],
      ['Power meter battery',label(a.powerMeterBattery)],['Crank length',qty(a.crankLength,'mm',1)],
      ['Power source',a.deviceWatts===true?'Device':a.deviceWatts===false&&(positive(avgPower)||watts.seconds)?'Estimated':null]
    ]);
    if(cycling) add('Pedaling',[
      ['Avg cadence',qty(a.cadence??cadence.mean,'rpm')],['Max cadence',qty(a.maxCadence??cadence.max,'rpm')],
      ['Zone 2 cadence',qty(a.cadenceZ2,'rpm')],['Coasting',elapsed(a.coastingSeconds)],
      ['Left / right balance',finite(balance)&&balance>=0&&balance<=100?pct(balance)+' / '+pct(100-balance):null],
      ['Avg torque',qty(torque.mean,'Nm',1)],['Max torque',qty(torque.max,'Nm',1)],
      ['Avg force',qty(a.avgForce,'N',1)],['Max force',qty(a.maxForce,'N',1)],['Normalized force',qty(a.normalizedForce,'N',1)],
      ['Platform center offset · L',qty(a.leftPlatformCenterOffset,'mm',1)],
      ['Platform center offset · R',qty(a.rightPlatformCenterOffset,'mm',1)],
      ['Torque effectiveness · L',pct(a.leftTorqueEffectiveness??sensorStats(parts.left_torque_effectiveness).mean)],
      ['Torque effectiveness · R',pct(a.rightTorqueEffectiveness??sensorStats(parts.right_torque_effectiveness).mean)],
      ['Pedal smoothness · L',pct(a.leftPedalSmoothness??sensorStats(parts.left_pedal_smoothness).mean)],
      ['Pedal smoothness · R',pct(a.rightPedalSmoothness??sensorStats(parts.right_pedal_smoothness).mean)]
    ]);
    if(cycling) add('Riding position',[
      ['Seated time',elapsed(a.seatedSeconds)],['Standing time',elapsed(a.standingSeconds)],['Times standing',qty(a.standingCount)],
      ['Avg seated cadence',qty(a.avgSeatedCadence,'rpm')],['Avg standing cadence',qty(a.avgStandingCadence,'rpm')],
      ['Max seated cadence',qty(a.maxSeatedCadence,'rpm')],['Max standing cadence',qty(a.maxStandingCadence,'rpm')],
      ['Avg seated power',qty(a.avgSeatedPower,'W')],['Avg standing power',qty(a.avgStandingPower,'W')],
      ['Max seated power',qty(a.maxSeatedPower,'W')],['Max standing power',qty(a.maxStandingPower,'W')]
    ]);
    if(cycling) for(const side of ['left','right']) {
      const phase=side+'PowerPhase';
      add('Power phase · '+side,['','Peak'].flatMap(prefix=>
        [['Start','start'],['End','end'],['ArcLength','arc'],['ArcCenter','center']].map(([key,name])=>
          [(prefix||'Phase')+' '+name,qty(a[phase+prefix+key],'°',1)])));
    }
    add('Heart rate and breathing',[
      ['Min HR',qty(a.minHR??hr.min,'bpm')],['Max HR',qty(a.maxHR??hr.max,'bpm')],['Resting HR',qty(a.restingHR,'bpm')],['Threshold HR',qty(a.thresholdHR,'bpm')],
      ['Rider max HR',qty(a.athleteMaxHR,'bpm')],['Recovery heart rate',qty(a.recoveryHeartRate,'bpm')],
      ['HR recovery'+(positive(a.hrrSeconds)?' · '+num(a.hrrSeconds)+'s':''),qty(a.hrr,'bpm')],
      ['Min respiration',qty(a.minRespirationRate??breath.min,'br/min',1)],
      ['Avg respiration',qty(a.avgRespirationRate??breath.mean,'br/min',1)],
      ['Max respiration',qty(a.maxRespirationRate??breath.max,'br/min',1)],
      ['Avg muscle oxygen · 1',pct(a.avgSmo2??sensorStats(parts.smo2).mean)],['Avg muscle oxygen · 2',pct(sensorStats(parts.smo2_2).mean)],
      ['Low core temperature',temperature(a.minCoreTemp)],['Avg core temperature',temperature(a.avgCoreTemp)],['High core temperature',temperature(a.maxCoreTemp)]
    ]);
    add('Load and effort',[
      ['Perceived effort',qty(a.rpe,'',1)],['Session RPE load',qty(a.sessionRPE)],['Power load',qty(a.loadFromPower,'',1)],
      ['Starting potential stamina',pct(a.beginPotentialStamina)],['Ending potential stamina',pct(a.endPotentialStamina)],
      ['Lowest available stamina',pct(a.minAvailableStamina)],
      ['HR load estimate',qty(a.loadFromHR,'',1)],['Training impulse (TRIMP)',qty(a.trimp,'',1)],
      ['HR load method',label(a.hrLoadType)],['Polarization index',qty(a.polarizationIndex,'',2)],
      ['Strain score',qty(a.strainScore,'',1)],['Fitness',qty(a.ctl,'',1)],['Fatigue',qty(a.atl,'',1)]
    ]);
    if(cycling) add('Workout targets',[
      ['Garmin execution score',finite(a.directWorkoutComplianceScore)?num(a.directWorkoutComplianceScore)+' / 100':null],
      ['Target duration',elapsed(a.targetDuration)],['Target distance',finite(a.targetDistance)?qty(a.targetDistance/1609.344,'mi',2):null],
      ['Target speed',mph(a.targetAverageSpeed)]
    ]);
    if(cycling) add('Power model',[
      ['Estimated FTP',qty(a.eftp,'W')],['Critical power',qty(a.criticalPower,'W')],['Modeled max power',qty(a.modeledMaxPower,'W')],
      ['W′',positive(a.wPrime)?kj(a.wPrime):null],['Rolling W′',kj(a.rollingWPrime)],
      ['Max FTP',qty(a.maxFtp,'W')],['Estimated FTP change',qty(a.eftpDelta,'W',1)],
      ['This ride · estimated FTP',qty(a.rideEftp,'W')],['This ride · critical power',qty(a.rideCriticalPower,'W')],
      ['This ride · modeled max',qty(a.rideMaxPower,'W')],['This ride · W′',kj(a.rideWPrime)],
      ['FTP effort power',qty(a.eftpEffortPower,'W')],['FTP effort duration',elapsed(a.eftpEffortSeconds)]
    ]);
    add('Timing',[
      ['Elapsed time',elapsed(a.elapsedSeconds)],['Moving time',elapsed(a.movingSeconds??a.movingMinutes*60)],
      ['Timer time',elapsed(a.timerSeconds)],['Recording time',elapsed(a.recordingSeconds)],
      ['Warmup',elapsed(a.warmupSeconds)],['Cooldown',elapsed(a.cooldownSeconds)],
      ['Laps',qty(a.lapCount)],['Shortest lap',elapsed(a.shortestLapSeconds)]
    ]);
    add('Speed and terrain',[
      ['Max speed',qty(displayValue('velocity_smooth',maxSpeed),'mph',1)],['Descent',altitude(a.descent)],
      ['Avg vertical speed',vertical(a.avgVerticalSpeed)],['Max vertical speed',vertical(a.maxVerticalSpeed)],
      ['Avg grade',pct(a.avgGrade)],['Min grade',pct(a.maxNegGrade??grade.min)],['Max grade',pct(a.maxPosGrade??grade.max)],
      ['Unpaved',pct(a.surfaceTypeUnpavedPercentage)],
      ['Lowest elevation',altitude(a.minAltitude??height.min)],['Avg elevation',altitude(a.avgAltitude??height.mean)],
      ['Highest elevation',altitude(a.maxAltitude??height.max)],
      ['Elevation corrected',typeof a.elevationCorrected==='boolean'?(a.elevationCorrected?'Yes':'No'):null],
      ['Low temperature',temperature(a.minTemp??temp.min)],['Avg temperature',temperature(a.avgTemp??temp.mean)],
      ['High temperature',temperature(a.maxTemp??temp.max)]
    ]);
    if(cycling && a.fastestSplitSeconds) add('Fastest splits',Object.entries(a.fastestSplitSeconds)
      .filter(([meters,seconds])=>positive(Number(meters)) && positive(seconds))
      .sort(([a],[b])=>a-b)
      .map(([meters,seconds])=>[Math.abs(Number(meters)-1609.344)<1?'1 mi':num(Number(meters)/1000,2)+' km',elapsed(seconds)]));
    add('Weather',[
      ['Air temperature',temperature(a.weatherTemp)],['Feels like',temperature(a.feelsLike)],
      ['Low',temperature(a.minWeatherTemp)],['High',temperature(a.maxWeatherTemp)],
      ['Wind speed',mph(a.windSpeed)],['Wind gust',mph(a.windGust)],['Wind direction',qty(a.windDirection,'°')],
      ['Headwind',pct(a.headwindPercent)],['Tailwind',pct(a.tailwindPercent)],['Cloud cover',pct(a.cloudCover)]
    ]);
    if(cycling && [a.grit,a.flow,a.jumpCount,a.avgGrit,a.avgFlow].some(positive)) add('Mountain biking',[
      ['Grit',positive(a.grit)?qty(a.grit,'',1):null],['Flow',positive(a.flow)?qty(a.flow,'',1):null],['Jumps',qty(a.jumpCount)],
      ['Avg grit',qty(a.avgGrit,'',1)],['Avg flow',qty(a.avgFlow,'',1)]
    ]);
    add('Energy and hydration',[
      ['Calories',qty(a.kcal,'kcal')],['Active calories',qty(a.activeKcal,'kcal')],['Resting calories',qty(a.bmrKcal,'kcal')],
      ['Estimated calories',qty(a.caloriesEstimated,'kcal')],['Calories consumed',qty(a.caloriesConsumed,'kcal')],
      ['Estimated carbs used',qty(a.carbsUsed,'g')],['Carbs consumed',qty(a.carbsIngested,'g')],
      ['Estimated sweat loss',qty(a.waterEstimated,'ml')],['Fluid consumed',qty(a.waterConsumed,'ml')]
    ]);
    return groups;
  }
  function timeline(m) {
    const groups=m.metrics;
    const count=groups.reduce((n,g)=>n+g.values.length,0);
    const search=count>12?'<input type="search" data-ra-search aria-label="Filter recording metrics" placeholder="Find a metric">'+
      '<span role="status" data-ra-count>'+count+' metrics</span>':'';
    const metrics=groups.length?'<details class="ra-card ra-recording" open><summary>Recording metrics</summary>'+
      '<div class="ra-controls">'+search+button('export-metrics','Download metrics CSV')+'</div><div class="ra-groups">'+
      groups.map(({title,values})=>'<section><h4>'+esc(title)+'</h4><dl>'+values.map(([label,value])=>
        '<div><dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd></div>').join('')+'</dl></section>').join('')+
      '</div></details>':'';
    if (!m.hasPlot) return missing(m.detail,'recorded sensor samples for a timeline')+metrics;
    return '<section class="rt-shell" aria-label="Synchronized sensor charts"></section>'+metrics;
  }
  function gpsImage(m) {
    const path=m.streams.latlng||[], indexes=[];
    // Retain the original stream index through gaps and chart downsampling.
    const pts=path.filter((p,i)=>{if(!point(p)) return false; indexes.push(i);return true;});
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
    const markers=[],polyline=[];
    for(let i=0;i<pts.length;i++) {
      if(i%stride && i!==pts.length-1) continue;
      const [x,y]=xy(projected[i]).map(v=>+v.toFixed(1));
      polyline.push(x+','+y);
      const index=indexes[i], t=m.streams.time?.[index], dist=m.streams.distance?.[index];
      const labels=[];
      if (finite(t)) labels.push(clock(t));
      if (finite(dist)) labels.push(num(dist/1609.344,2)+' mi');
      for(const key of ['watts','heartrate','cadence']) {
        const v=m.streams[key]?.[index];
        if (finite(v)) labels.push(num(v)+' '+sensors[key][1]);
      }
      const elevation=m.streams.altitude?.[index];
      if (finite(elevation)) labels.push(num(displayValue('altitude',elevation))+' ft');
      if (finite(t)) labels.push(...timelineView.atTime(m.ranges,t).filter(r=>r.kind==='segment').map(r=>r.name));
      if (labels.length) markers.push({x,y,label:labels.join(' · ')});
    }
    const a=xy(projected[0]),b=xy(projected.at(-1));
    return '<figure class="ra-chart ra-map"><figcaption>Recorded GPS track</figcaption><svg viewBox="0 0 640 268" role="img" aria-label="Recorded GPS track, north up"'+inspector(markers,true,0,268)+'><path class="ra-grid" d="M0 67H640M0 134H640M0 201H640M160 0V268M320 0V268M480 0V268"/><polyline class="ra-line ra-s0" points="'+polyline.join(' ')+'"/><circle cx="'+a[0]+'" cy="'+a[1]+'" r="6" class="ra-fill ra-s1"/><rect x="'+(b[0]-4)+'" y="'+(b[1]-4)+'" width="8" height="8" class="ra-fill ra-s0"/><text x="612" y="23">N ↑</text></svg><p>Circle marks the start. Square marks the finish.</p></figure>';
  }
  function routePanel(m) {
    const path=m.streams.latlng, map=gpsImage(m);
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
    const series=value=>rows.map(a=>[Date.parse(a.date+'T00:00:00Z'),value(a),a.title]).filter(([x,y])=>finite(x)&&finite(y));
    const pace=a=>positive(a.speed)?a.speed*3.6/1.609344:positive(a.km)&&positive(a.minutes)?a.km*60/a.minutes/1.609344:null;
    const xLabel=x=>new Date(x).toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
    const readX=x=>new Date(x).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
    return label+map+'<section class="ra-card"><h4>Rides on this route</h4>'+chart('Average speed over repeat rides (mph)',[{values:series(pace)}],{xLabel,readX,scatter:true,readY:y=>num(y,1)+' mph'})+
      chart('Average heart rate over repeat rides (bpm)',[{values:series(a=>a.avgHR)}],{xLabel,readX,scatter:true,readY:y=>num(y)+' bpm'})+
      table(['Date','Activity','Distance','Time','Average speed','Average HR','NP'],rows.map(a=>[a.date,a.title,finite(a.km)?num(a.km/1.609344,1)+' mi':'—',clock(a.minutes*60),finite(pace(a))?num(pace(a),1)+' mph':'—',finite(a.avgHR)?num(a.avgHR)+' bpm':'—',finite(a.np)?num(a.np)+' W':'—']))+'</section>';
  }
  const ivFields=[
    ['label','Name'],['type','Type'],['start','Start'],['seconds','Duration'],['avgPower','Avg W'],['cadence','Avg rpm'],
    ['torque','Torque (Nm)'],['avgHR','Avg bpm'],['maxHR','Max bpm'],['gradient','Grade (%)'],['intensity','Intensity (%)'],
    ['zone','Zone'],['np','NP (W)'],['maxPower','Max W'],['workKj','Work (kJ)'],['workAboveFtpKj','Work above FTP (kJ)'],
    ['load','Load'],['maxCadence','Max rpm'],['avgLeftBalance','Left balance (%)'],['distanceMeters','Distance (mi)',v=>v/1609.344],
    ['speed','Avg mph',v=>v*3.6/1.609344],['maxSpeed','Max mph',v=>v*3.6/1.609344],['ascent','Climbing (ft)',v=>v/.3048],
    ['descent','Descent (ft)',v=>v/.3048],
    ['avgTemp','Temperature (°F)',v=>v*1.8+32],['avgRespiration','Breaths/min'],['avgSmo2','SmO₂ (%)'],
    ['avgEPOC','EPOC'],['avgDfaA1','DFA α1'],['movingSeconds','Moving time'],['minPower','Min W'],
    ['avgPowerKg','Avg W/kg'],['maxPowerKg','Max W/kg'],['minSpeed','Min mph',v=>v*3.6/1.609344],
    ['minHR','Min bpm'],['minCadence','Min rpm'],['minTorque','Min Nm'],['maxTorque','Max Nm'],
    ['minAltitude','Min elevation (ft)',v=>v/.3048],['maxAltitude','Max elevation (ft)',v=>v/.3048],
    ['decoupling','Decoupling (%)'],['wbalStart','Start W′ balance (kJ)',v=>v/1000],['wbalEnd','End W′ balance (kJ)',v=>v/1000],
    ['zoneMinWatts','Zone min W'],['zoneMaxWatts','Zone max W'],['avgSmo2Second','SmO₂ 2 (%)'],['strainScore','Strain score'],
    ['weatherTemp','Air temperature (°F)',v=>v*1.8+32],['feelsLike','Feels like (°F)',v=>v*1.8+32],
    ['windSpeed','Wind (mph)',v=>v*3.6/1.609344],['windGust','Gust (mph)',v=>v*3.6/1.609344],
    ['windDirection','Wind direction (°)'],['headwindPercent','Headwind (%)'],['tailwindPercent','Tailwind (%)']
  ];
  const intervalTimes=new Set(['start','seconds','movingSeconds']);
  function intervalValue(row,[key,,convert]) {
    const v=row[key];
    return convert && finite(v)?convert(v):v;
  }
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
      const cells=fields.map(field=>{
        const k=field[0], v=intervalValue(r,field);
        const value=intervalTimes.has(k)?clock(v):finite(v)?num(v,['distanceMeters','avgDfaA1','avgPowerKg','maxPowerKg'].includes(k)?2:1):v??'—';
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
    m.metrics=recordingMetrics(m.activity,m.parts,m.weight,m.ftp);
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
      if (tab==='Data') pane.innerHTML=samplePanel(m)+intervalPanel(m,group,selected);
      globalThis.SwitchbackCharts?.bind(pane);
      if (tab==='Timeline') {
        const shell=pane.querySelector('.rt-shell');
        if (shell) timelineView.mount(shell,m,{trace,trackPoint,clock,esc,num,sensors,displayValue,csv});
        const search=pane.querySelector('[data-ra-search]');
        if(search) search.oninput=()=>{
          const query=search.value.trim().toLowerCase();
          let count=0;
          for(const group of pane.querySelectorAll('.ra-groups section')) {
            const all=group.querySelector('h4').textContent.toLowerCase().includes(query);
            const previous=count;
            for(const row of group.querySelectorAll('dl>div')) {
              row.hidden=!all && !row.querySelector('dt').textContent.toLowerCase().includes(query);
              if(!row.hidden) count++;
            }
            group.hidden=count===previous;
          }
          pane.querySelector('[data-ra-count]').textContent=count+' '+(count===1?'metric':'metrics');
        };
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
      if (action==='export-metrics') csv(['Group','Metric','Value'],m.metrics.flatMap(g=>g.values.map(([label,v])=>[g.title,label,v])),'activity-metrics.csv');
      if (action==='export-samples') {
        const data=sampleExport(m.streams,pane.querySelector('[data-ra-gps]')?.checked===true);
        csv(data.headers,data.rows,'activity-samples.csv');
      }
      if (action==='export-intervals') {
        const headers=ivFields.map(([k,h])=>intervalTimes.has(k)?h+' (s)':h);
        csv(headers,intervalRows(m,group,selected).map(r=>ivFields.map(field=>intervalValue(r,field))),'activity-intervals.csv');
      }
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
    // Use the same elapsed times on each series, with extra points at boundaries of short rides.
    const steps=Math.min(360,Math.ceil(chartEnd));
    const offsets=new Set(Array.from({length:steps+1},(_,i)=>i/steps*chartEnd));
    for (const m of models) for(const k of keys) {
      const parts=m.parts[k];
      if (parts.length) {offsets.add(parts[0].a);offsets.add(parts.at(-1).b);}
    }
    const times=[...offsets].sort((a,b)=>a-b);
    container.innerHTML=keys.map(k=>{
      const [caption,unit]=sensors[k];
      const series=models.filter(m=>m.parts[k].length).map(m=>({
        name:[m.row.title||'Activity',m.row.date].filter(Boolean).join(' · '),
        values:trace(m.parts[k]).map(([t,v])=>[t,displayValue(k,v)]),inspections:times.map(x=>[x,displayValue(k,trackPoint(m.parts[k],x))])
      }));
      return chart(caption+' ('+unit+') by elapsed time',series,{xBounds:[0,chartEnd],xLabel:clock,readY:y=>num(y,1)+' '+unit})+(series.length===1?'<p>'+esc(series[0].name)+'</p>':'');
    }).join('');
    globalThis.SwitchbackCharts?.bind(container);
  }
  return {render,renderCompare,recordingMetrics,summarizeRecording,sampleExport,segments,trace,sensorStats,zoneCaps,timeInZones,
    rollingPeaks,sessionEfforts,histogram,efficiency,routeFingerprint,sameRoute};
});
