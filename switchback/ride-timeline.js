/* One elapsed-time axis for the recording, intervals and named segment efforts. */
(function(root,factory) {
  if (typeof module==="object" && module.exports) module.exports=factory();
  else root.RideTimeline=factory();
})(globalThis,function(){
  "use strict";
  const finite=Number.isFinite;
  const safeId=value=>/^[1-9]\d{0,18}$/.test(String(value));
  const percent=(x,low,high)=>100*(x-low)/(high-low);
  const clamp=(x,lo,hi)=>Math.min(hi,Math.max(lo,x));

  // Piecewise-constant values. A pause or missing sample restarts the window.
  function trailingPower(parts,seconds=30) {
    const result=[];
    let start=0,energy=0;
    for (let i=0;i<parts.length;i++) {
      const p=parts[i];
      if (i && p.a!==parts[i-1].b) {start=i;energy=0;}
      const left=p.a-seconds;
      while (start<i && parts[start].b<=left) {
        const q=parts[start++];
        energy-=q.v*(q.b-q.a);
      }
      const q=parts[start];
      if (left>=q.a) result.push({a:p.a,b:p.b,v:(energy-(left-q.a)*q.v)/seconds});
      energy+=(p.b-p.a)*p.v;
    }
    return result;
  }
  function firstAfter(parts,t) {
    let lo=0,hi=parts.length;
    while (lo<hi) {const i=(lo+hi)>>>1;if (parts[i].b<=t) lo=i+1;else hi=i;}
    return lo;
  }
  function meanIn(parts,lo,hi) {
    let sum=0,covered=0;
    for (let i=firstAfter(parts,lo);i<parts.length && parts[i].a<hi;i++) {
      const p=parts[i],dt=Math.min(hi,p.b)-Math.max(lo,p.a);
      sum+=p.v*dt;covered+=dt;
    }
    return covered ? sum/covered : null;
  }
  function ranges(detail,end) {
    const result=[];
    function add(row,kind,index) {
      const start=row?.start,stop=finite(row?.end)?row.end:finite(row?.seconds)?start+row.seconds:null;
      if (!finite(start)||!finite(stop)||start<0||start>=end||stop<=start) return;
      const segment=kind==="segment";
      const label=segment ? row.name : row.label || ({WORK:"Work",RECOVERY:"Recovery",LAP:"Lap",REST:"Rest"})[row.type] || "Interval";
      if (!label) return;
      result.push({start,end:Math.min(stop,end),kind,index,key:kind+index,name:segment?label:label+" · "+(index+1),
        id:segment && safeId(row.segmentId)?String(row.segmentId):null,starred:segment && row.starred===true,
        recovery:!segment && /recovery|rest/i.test(row.type)});
    }
    (detail.segments||[]).forEach((r,i)=>add(r,"segment",i));
    (detail.intervals||[]).forEach((r,i)=>add(r,"interval",i));
    return result.sort((a,b)=>a.start-b.start || a.end-b.end);
  }
  function atTime(items,t) {
    return items.filter(r=>r.start<=t && r.end>t).sort((a,b)=>
      Number(b.starred)-Number(a.starred) || (a.end-a.start)-(b.end-b.start));
  }
  function clip(parts,lo,hi) {
    const result=[];
    for(let i=firstAfter(parts,lo); i<parts.length && parts[i].a<hi; i++) {
      const p=parts[i];
      result.push({a:Math.max(lo,p.a),b:Math.min(hi,p.b),v:p.v});
    }
    return result;
  }

  function mount(root,m,helpers) {
    const {trace,trackPoint,clock,esc,num,sensors,displayValue,csv}=helpers;
    const parts=m.parts, groups=m.ranges;
    const segments=groups.filter(r=>r.kind==="segment"), intervals=groups.filter(r=>r.kind==="interval");
    const zoom=m.zoom, lo=zoom?.start??0, hi=zoom?.end??m.end, span=hi-lo;
    const x=t=>percent(t,lo,hi);
    const kinds=[["segment","Segments",segments],["interval","Intervals",intervals]].filter(([, ,items])=>items.length);
    const series={watts:sensors.watts,power30:["30s power","W"],...sensors};
    const format=(k,v)=>num(displayValue(k,v),['watts','power30','cadence','altitude','heartrate'].includes(k)?0:1);
    const lanes=Object.keys(series).filter(k=>parts[k]?.length);
    // Keep the first view compact on rides with dual pedal and auxiliary sensors.
    const visibleLanes=m.visibleLanes??=new Set(lanes.slice(0,7));
    const controls=lanes.length>1?'<details class="rt-sensors"><summary>Chart sensors · <span data-rt-count></span></summary>'+
      '<div role="group" aria-label="Chart sensors">'+lanes.map(k=>'<label><input type="checkbox" data-rt-sensor="'+k+'">'+
        series[k][0]+'</label>').join('')+'</div><button type="button" class="button" data-rt-all>Show all</button> '+
      '<button type="button" class="button" data-rt-default>Reset sensors</button></details>':'';
    const show=v=>v.starred?"★ "+v.name:v.name;
    const summary=(start,end)=>{
      return ['watts','heartrate','cadence','velocity_smooth'].map(k=>{
        const avg=meanIn(parts[k],start,end);
        return finite(avg)?format(k,avg)+' '+series[k][1]:'';
      }).filter(Boolean).join(' · ');
    };
    const link=r=>r.id?'<a href="https://www.strava.com/segments/'+r.id+'" target="_blank" rel="noopener noreferrer">View on Strava ↗</a>':'';
    const options=kinds.map(([,label,items])=>'<optgroup label="'+label+'">'+items.map(r=>
      '<option value="'+r.key+'"'+(zoom===r?' selected':'')+'>'+esc(clock(r.start)+' · '+show(r))+'</option>').join('')+'</optgroup>').join('');
    const toolbar='<div class="rt-actions"><strong>Ride timeline</strong>'+
      (options?'<select aria-label="Inspect segment or interval" data-rt-jump><option value="">Full ride</option>'+
        (zoom && !zoom.key?'<option selected disabled>Selected range</option>':'')+options+'</select>':'')+
      (zoom?'<button type="button" class="button" data-rt-reset>Reset zoom</button>':'')+'</div>';
    const averages=zoom && summary(lo,hi);
    const context=zoom?'<div class="rt-summary"><b>'+esc(zoom.name)+'</b><span>'+clock(lo)+' – '+clock(hi)+' · '+clock(span)+'</span>'+
      '<span>'+esc(averages ? 'Avg '+averages : '')+'</span>'+link(zoom)+'</div>':'';

    const laneY={};
    function plot(k) {
      const visible=clip(parts[k],lo,hi);
      let bottom=Infinity,top=-Infinity;
      for(const p of visible){bottom=Math.min(bottom,p.v);top=Math.max(top,p.v);}
      if (['watts','power30','cadence','velocity_smooth'].includes(k)) bottom=0;
      if (bottom===top) {bottom--;top++;}
      laneY[k]=v=>(73-66*(v-bottom)/(top-bottom))*1.25;
      let d='',fill='',open=false,prev;
      const close=()=>{if(open) fill+='L'+prev+' 80Z';open=false;};
      for(const [t,v] of trace(visible,1350)) {
        if (t===null) {close();continue;}
        const xx=(10*x(t)).toFixed(2), yy=(laneY[k](v)*.8).toFixed(2);
        d+=(open?'L':'M')+xx+' '+yy;
        if(!open) fill+='M'+xx+' 80';
        fill+='L'+xx+' '+yy;prev=xx;open=true;
      }
      close();
      return '<div class="rt-trace rt-'+k+'" data-rt-lane="'+k+'">'+(d?'<svg viewBox="0 0 1000 80" preserveAspectRatio="none" aria-hidden="true">'+
        '<path d="'+fill+'" fill="currentColor" opacity=".09"/><path d="'+d+'" fill="none" stroke="currentColor" stroke-width="1.25" vector-effect="non-scaling-stroke"/></svg>'+
        '<i data-dot="'+k+'" hidden></i>':'<small>No samples</small>')+'</div>';
    }
    function band(list) {
      const ends=[lo,lo,lo];
      const bands=[];
      for (const r of list) {
        if (r.end<=lo || r.start>=hi) continue;
        const a=Math.max(lo,r.start),b=Math.min(hi,r.end);
        let lane=ends.findIndex(t=>t<=a);
        if(lane<0) lane=2;
        ends[lane]=Math.max(b,ends[lane]);
        const label=r.kind==='segment'?show(r):clock(r.end-r.start);
        bands.push({r,a,b,lane,label});
      }
      const n=ends[2]>lo?3:ends[1]>lo?2:1;
      return '<div class="rt-band">'+bands.map(({r,a,b,lane,label})=>
        '<span data-band="'+r.key+'" class="rt-'+r.kind+(r.recovery?' rt-easy':'')+'" style="left:'+x(a)+'%;width:'+100*(b-a)/span+'%;top:'+100*lane/n+'%;height:'+100/n+'%">'+
        (n===1 && (b-a)/span>.045?esc(label):'')+'</span>').join('')+'</div>';
    }
    const labels=kinds.map(([,label,list])=>'<div class="rt-band-label">'+label+' <small>'+list.length+'</small></div>').join('')+
      lanes.map(k=>'<div class="rt-label rt-'+k+'"><span>'+series[k][0]+'</span><b data-value="'+k+'">—</b><small>'+series[k][1]+'</small></div>').join('');
    const ticks=Array.from({length:5},(_,i)=>'<span style="left:'+25*i+'%">'+clock(lo+span*i/4)+'</span>').join('');
    const list=segments.length?'<details class="rt-list"><summary>Segments · '+segments.length+'</summary>'+
      '<div class="ra-scroll"><table><thead><tr><th>Segment</th><th>Start</th><th>Duration</th><th>Averages</th><th>Link</th></tr></thead><tbody>'+
      segments.map(r=>'<tr><td><button type="button" data-rt-select="'+r.key+'">'+esc(show(r))+'</button></td><td>'+clock(r.start)+'</td><td>'+clock(r.end-r.start)+'</td><td>'+esc(summary(r.start,r.end))+'</td><td>'+link(r)+'</td></tr>').join('')+
      '</tbody></table></div><button type="button" class="button" data-rt-csv>Download segments CSV</button></details>':'';
    root.innerHTML=toolbar+controls+context+
      '<div class="rt-live"><strong data-rt-time></strong><span data-rt-distance></span><div data-rt-now></div></div>'+
      '<div class="rt-body"><div class="rt-labels">'+labels+'</div><div class="rt-plot" aria-hidden="true">'+
      kinds.map(([, ,items])=>band(items)).join('')+lanes.map(plot).join('')+
      '<div class="rt-grid"></div><div class="rt-focus" hidden></div><div class="rt-drag" hidden></div><div class="rt-rule"></div></div>'+
      '<div class="rt-axis">'+ticks+'</div></div>'+
      '<div class="rt-scrub"><span>Inspect</span><input data-ra="cursor" aria-label="Inspect elapsed time" type="range" step="any" min="'+lo+'" max="'+hi+'"></div>'+
      '<p class="rt-tip">Hover or tap to inspect. Drag across the charts to zoom in.'+
      (m.detail.segmentsUnavailable?' Segment details are temporarily unavailable.':!segments.length?' No named segments were supplied.':'')+'</p>'+list;

    const find=s=>root.querySelector(s);
    const chart=find('.rt-plot'),cursor=find('[data-ra=cursor]'),rule=find('.rt-rule'),drag=find('.rt-drag'),focus=find('.rt-focus');
    const time=find('[data-rt-time]'),distance=find('[data-rt-distance]'),now=find('[data-rt-now]');
    const nodes=lanes.map(k=>({k,value:find('[data-value='+k+']'),dot:find('[data-dot='+k+']'),
      lane:find('[data-rt-lane='+k+']'),box:find('[data-rt-sensor='+k+']')}));
    const bands=new Map(Array.from(chart.querySelectorAll('[data-band]'),el=>[el.dataset.band,el]));
    let activeKey=null, current=[], anchor=null;
    function mark(box,start,end) {
      box.hidden=false;
      box.style.left=x(Math.max(lo,start))+'%';
      box.style.width=100*(Math.min(hi,end)-Math.max(lo,start))/span+'%';
    }
    function inspect(t) {
      t=clamp(t,lo,hi);m.cursor=t;cursor.value=t;
      const pos=x(t);
      const point=t===hi?t-Math.min(.00001,span/2):t;
      rule.style.left=pos+'%';time.textContent=clock(t);
      const meters=trackPoint(m.distance,point);
      distance.textContent=finite(meters)?num(meters/1609.344,2)+' mi':'';
      const readings=[];
      for(const {k,value,dot} of nodes) {
        if(!visibleLanes.has(k)) continue;
        const v=trackPoint(parts[k],point);
        const label=finite(v)?format(k,v):'—';
        value.textContent=label;
        if(finite(v)) readings.push(series[k][0]+' '+label+' '+series[k][1]);
        if(dot) {
          dot.hidden=!finite(v);
          if(finite(v)) {
            dot.style.left=pos+'%';
            dot.style.top=laneY[k](v)+'%';
          }
        }
      }
      const hits=atTime(segments,point).concat(atTime(intervals,point));
      const key=hits.map(r=>r.key).join(',');
      if(key!==activeKey) {
        for(const r of current) bands.get(r.key)?.classList.remove('is-current');
        current=hits;activeKey=key;
        for(const r of hits) bands.get(r.key)?.classList.add('is-current');
        const primary=hits[0];
        if(primary) mark(focus,primary.start,primary.end);else focus.hidden=true;
        now.scrollLeft=now.scrollTop=0;
        now.innerHTML=hits.map(r=>{
          const avg=r.kind==='interval' && summary(r.start,r.end);
          return '<span><b>'+esc(show(r))+'</b> · '+clock(r.end-r.start)+(avg?' · Avg '+esc(avg):'')+' '+link(r)+'</span>';
        }).join('') ||
          (kinds.length?'Between efforts':'Elapsed time');
      }
      cursor.setAttribute('aria-valuetext',[clock(t),...hits.map(show),...readings].join(', '));
    }
    function refreshChannels() {
      if(controls) {
        for(const {k,value,lane,box} of nodes) {
          box.checked=visibleLanes.has(k);
          box.disabled=box.checked && visibleLanes.size===1;
          lane.hidden=value.parentNode.hidden=!box.checked;
        }
        find('[data-rt-count]').textContent=visibleLanes.size+' of '+lanes.length;
        find('[data-rt-all]').disabled=visibleLanes.size===lanes.length;
      }
      inspect(m.cursor??lo);
    }
    for(const {k,box} of nodes) if(box) box.onchange=()=>{
      if(box.checked) visibleLanes.add(k);
      else if(visibleLanes.size>1) visibleLanes.delete(k);
      refreshChannels();
    };
    function zoomTo(r) {
      m.zoom=r||null;
      m.cursor=r?(r.start+r.end)/2:m.cursor;
      mount(root,m,helpers);
      const next=find('[data-rt-jump]') || find('[data-ra=cursor]');
      next.focus({preventScroll:true});
      if(root.getBoundingClientRect().top<0) root.scrollIntoView({block:'start'});
    }
    const jump=find('[data-rt-jump]');
    if(jump) jump.onchange=()=>zoomTo(groups.find(r=>r.key===jump.value));
    root.onclick=e=>{
      const btn=e.target.closest('button');
      if(!btn) return;
      if(btn.hasAttribute('data-rt-all')||btn.hasAttribute('data-rt-default')) {
        visibleLanes.clear();
        for (const k of btn.hasAttribute('data-rt-all')?lanes:lanes.slice(0,7)) visibleLanes.add(k);
        refreshChannels();
      }
      if(btn.hasAttribute('data-rt-reset')) zoomTo(null);
      if(btn.dataset.rtSelect) zoomTo(groups.find(r=>r.key===btn.dataset.rtSelect));
      if(btn.hasAttribute('data-rt-csv')) csv(['Segment','Start (s)','Duration (s)','Avg W','Avg HR','Avg rpm','Strava segment ID'],
        segments.map(r=>[r.name,r.start,r.end-r.start,...['watts','heartrate','cadence'].map(k=>meanIn(parts[k],r.start,r.end)),r.id]),'ride-segments.csv');
    };
    const at=e=>{
      const rect=chart.getBoundingClientRect();
      return lo+span*clamp((e.clientX-rect.left)/rect.width,0,1);
    };
    chart.onpointerdown=e=>{
      if (!e.isPrimary || e.button!==0) return;
      chart.setPointerCapture(e.pointerId);
      anchor={start:at(e),x:e.clientX,key:e.target.closest('[data-band]')?.dataset.band};
      inspect(anchor.start);
    };
    chart.onpointermove=e=>{
      if(!e.isPrimary || (e.pointerType==='touch' && !anchor))return;
      const t=at(e);
      inspect(t);
      if(anchor && Math.abs(e.clientX-anchor.x)>7) mark(drag,Math.min(t,anchor.start),Math.max(t,anchor.start));
      else drag.hidden=true;
    };
    chart.onpointerup=e=>{
      if(!anchor || !e.isPrimary)return;
      const {start,x,key}=anchor,t=at(e);
      anchor=null;drag.hidden=true;
      if(Math.abs(e.clientX-x)>7 && Math.abs(t-start)>=1) zoomTo({name:'Selected range',start:Math.min(start,t),end:Math.max(start,t)});
      else if(key) zoomTo(groups.find(r=>r.key===key));
      else inspect(t);
    };
    chart.onpointercancel=chart.onlostpointercapture=()=>{anchor=null;drag.hidden=true;};
    cursor.oninput=()=>inspect(cursor.valueAsNumber);
    cursor.onkeydown=e=>{
      const delta={ArrowRight:1,ArrowUp:1,ArrowLeft:-1,ArrowDown:-1}[e.key];
      if (!delta) return;
      e.preventDefault();inspect(m.cursor+delta*(e.shiftKey?10:1));
    };
    refreshChannels();
  }
  return {trailingPower,meanIn,ranges,atTime,mount};
});
