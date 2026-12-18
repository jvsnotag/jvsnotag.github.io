/* Calendar-year cycling reports. A planned workout never contributes to the
   recorded totals, even if the rider links it to a completed activity. */
(function(root,factory) {
  if (typeof module==='object' && module.exports) module.exports=factory(require('./performance'),require('./adaptive'),require('./planner'),require('./workout-library'));
  else root.RideSeason=factory(root.RidePerformance,root.RideAdaptive,root.RidePlanner,root.RideWorkoutLibrary);
})(globalThis,function(P,adaptive,planner,library){
  'use strict';
  const metrics={minutes:'Moving time',miles:'Distance',feet:'Climbing',load:'Training load'};
  const finite=Number.isFinite, valid=v=>finite(v)&&v>=0;
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const num=(v,d=0)=>v.toLocaleString('en-US',{maximumFractionDigits:d});
  const pad=n=>String(n).padStart(2,'0');
  const dateFmt=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
  const label=d=>dateFmt.format(P.stamp(d));
  const monthFmt=new Intl.DateTimeFormat('en-US',{month:'long',timeZone:'UTC'});
  const months=Array.from({length:12},(_,i)=>monthFmt.format(Date.UTC(2000,i,1)));
  const monthIndex=d=>Number(d.slice(5,7))-1;
  const weekday=d=>(new Date(P.stamp(d)).getUTCDay()+6)%7;
  const moving=r=>P.positive(r.movingMinutes)?r.movingMinutes:P.positive(r.minutes)?r.minutes:null;
  const planLoad=w=>valid(w.tss)||P.positive(w.ifactor)?planner.stress(w):null;
  const eligible=w=>P.positive(w.minutes)&&(Object.hasOwn(library.reviewFocuses,w.type)||w.type==='race');
  const ordered=(a,b)=>a.date.localeCompare(b.date)||String(a.startLocal||a.startTime||a.plannedRide?.startTime||'').localeCompare(String(b.startLocal||b.startTime||b.plannedRide?.startTime||''));
  const countLabel=(n,singular)=>num(n)+' '+singular+(n===1?'':'s');
  function format(key,n) {
    if(!finite(n)) return '—';
    if(key==='minutes'||key==='planMinutes') {
      const m=Math.round(n);
      return m<60?m+' min':num(Math.floor(m/60))+'h '+pad(m%60)+'m';
    }
    return key==='miles'?num(n,1)+' mi':num(n)+(key==='feet'?' ft':' TSS');
  }
  function sameDay(year,d) {
    const date=year+d.slice(4);
    return P.offset(date,0)===date?date:year+'-02-28';
  }
  function bounds(today,year) {
    const through=year+'-12-31'<today?year+'-12-31':today;
    return [year,year-1].map(y=>[y+'-01-01',sameDay(y,through)]);
  }
  function total(rows,read) {
    let sum=0,count=0;
    for(const row of rows) {
      const v=read(row);
      if(valid(v)){sum+=v;count++;}
    }
    return {value:count?sum:null,count};
  }
  function rollup(days) {
    const rides=days.flatMap(d=>d.rides),plans=days.flatMap(d=>d.plans);
    return {rides,plans,active:days.filter(d=>d.rides.length).length,
      minutes:total(rides,moving), miles:total(rides,r=>valid(r.km)?r.km/1.609344:null),
      feet:total(rides,r=>valid(r.ascent)?r.ascent/.3048:null),load:total(rides,r=>r.tss),
      planMinutes:total(plans,w=>w.minutes),planLoad:total(plans,planLoad),
      estimates:rides.filter(r=>/estimat|reconstruct/i.test(r.tssSource||'')).length};
  }
  function report({today,year=Number(today.slice(0,4)),activities=[],workouts=[],ftp}) {
    const ranges=bounds(today,year);
    const [current,prior]=ranges.map(([start,end])=>{
      const days=[],byDate=new Map(),groups=months.map(()=>[]);
      for(let date=start;date<=start.slice(0,4)+'-12-31';date=P.offset(date,1)){
        const day={date,future:date>end,rides:[],plans:[]};
        days.push(day);byDate.set(date,day);groups[monthIndex(date)].push(day);
      }
      for(const row of activities) {
        const day=byDate.get(row.date);
        if(day && !day.future && P.isCycling(row)) day.rides.push(adaptive.withPowerLoad(row,ftp));
      }
      for(const w of workouts) if(byDate.has(w.date) && eligible(w)) byDate.get(w.date).plans.push(w);
      for(const d of days) {
        d.rides.sort(ordered);d.plans.sort(ordered);
        Object.assign(d,rollup([d]));
      }
      return {start,end,days,byDate,months:groups.map(days=>({days,...rollup(days)})),...rollup(days)};
    });
    return {year,current,prior,ranges};
  }
  function week(period,date) {
    const monday=P.offset(date,-weekday(date)),sunday=P.offset(monday,6);
    const days=period.days.filter(d=>d.date>=monday && d.date<=sunday);
    return {days,...rollup(days)};
  }
  // No free text or provider identifiers enter the daily export. A blank
  // measurement indicates no reading. The coverage columns retain true zeros.
  function csvText(data) {
    const rows=[['Date','Rides','Moving min','Rides with time','Distance mi','Rides with distance','Climbing ft','Rides with climbing','TSS','Rides with TSS','Estimated TSS rides','Planned rides','Planned min','Planned TSS','Plans with TSS']];
    const val=stat=>stat.count?Number(stat.value.toFixed(3)):'';
    for(const period of [data.current,data.prior]) {
      for(const d of period.days) {
        if(d.future && (period===data.prior || !d.plans.length)) continue;
        rows.push([d.date,d.future?'':d.rides.length,...Object.keys(metrics).flatMap(k=>[val(d[k]),d.future?'':d[k].count]),
          d.future?'':d.estimates,d.plans.length,val(d.planMinutes),val(d.planLoad),d.planLoad.count]);
      }
    }
    return rows.map(r=>r.join(',')).join('\r\n');
  }
  function render(root,state,api) {
    const today=api.today,now=Number(today.slice(0,4)),base=state.activities||[],workouts=state.workouts||[];
    let year=now,key='minutes',chosen=today,data,request;
    const years=new Set(Array.from({length:21},(_,i)=>now-i));
    for(const a of base.concat(workouts)){
      const y=Number(a.date?.slice(0,4));
      if(y>=1001 && y<=now && Number.isInteger(y)) years.add(y);
    }
    root.innerHTML='<div class="cy-page sc-page"><header class="cy-top"><div><h2>Season calendar</h2><p data-sc-range></p></div>'+
      '<div class="cy-filters"><label>Year<select data-sc-year>'+[...years].sort((a,b)=>b-a).map(y=>'<option>'+y+'</option>').join('')+
      '</select></label><button class="button" type="button" data-sc-csv>Export CSV</button></div></header>'+
      '<p class="cy-notice" role="status"></p><div class="cy-highlights"></div>'+
      '<section class="cy-card sc-card"><header class="cy-top"><div><h3 data-sc-title></h3><p data-sc-count></p></div>'+
      '<select data-sc-month aria-label="Inspect month">'+months.map((name,i)=>'<option value="'+i+'">'+name+'</option>').join('')+'</select></header>'+
      '<div class="sc-grid" role="group" aria-label="Recorded cycling by day"></div>'+
      '<div class="sc-key"></div><div class="sc-reading"></div><div class="sc-week"></div></section>'+
      '<section class="cy-card sc-compare"></section></div>';
    const shell=root.firstElementChild,find=sel=>shell.querySelector(sel),grid=find('.sc-grid'),monthSelect=find('[data-sc-month]');
    const stat=(o,k)=>format(k,o[k].value);
    function cards() {
      const {current,prior}=data;
      find('[data-sc-range]').textContent=label(current.start)+' – '+label(current.end)+', '+year+' vs. '+label(prior.start)+' – '+label(prior.end)+', '+(year-1);
      find('.cy-highlights').innerHTML=Object.entries(metrics).map(([k,name])=>{
        const cur=current[k],last=prior[k];
        const partial=cur.count<current.rides.length;
        const canCompare=!partial && last.count===prior.rides.length && last.value>0 && cur.count;
        const delta=canCompare?Math.round((cur.value/last.value-1)*100):null;
        return '<button type="button" class="cy-card cy-stat" data-sc-key="'+k+'" aria-pressed="'+(k===key)+'"><span>'+name+
          '</span><strong>'+stat(current,k)+'</strong><small>'+(year-1)+' · '+stat(prior,k)+(delta!=null?' · '+(delta>0?'+':'')+num(delta)+'%':'')+
          '</small>'+(partial?'<small>'+cur.count+' of '+current.rides.length+' rides</small>':'')+'</button>';
      }).join('');
    }
    function heatmap() {
      const {current}=data;
      find('[data-sc-title]').textContent=metrics[key]+' by day';
      find('[data-sc-count]').textContent=countLabel(current.rides.length,'recorded ride')+' · '+countLabel(current.active,'riding day')+
        (key==='load' && current.estimates?' · '+countLabel(current.estimates,'estimated load'):'');
      const max=Math.max(...current.days.map(d=>d[key].value||0));
      const cells=current.months.map(({days},i)=>{
        const buttons=days.map(d=>{
          const value=d[key].value;
          const tone=value==null?(d.rides.length?'missing':d.future?'future':'empty'):Math.max(1,Math.ceil(5*value/(max||1)));
          const description=[label(d.date),d.rides.length?(value==null?'Reading unavailable':stat(d,key)):'No recorded ride',d.plans.length?d.plans.length+' planned':''].filter(Boolean).join(', ');
          return '<button type="button" data-sc-day="'+d.date+'" aria-label="'+description+'" tabindex="-1" data-tone="'+tone+'"'+
            (d.plans.length?' class="has-plan"':'')+'><span>'+Number(d.date.slice(-2))+'</span></button>';
        }).join('');
        return '<div class="sc-month" data-sc-row="'+i+'" style="--start:'+(1+weekday(days[0].date))+'"><strong>'+months[i].slice(0,3)+'</strong>'+buttons+'</div>';
      }).join('');
      grid.innerHTML='<div class="sc-numbers" aria-hidden="true"><span></span>'+Array.from({length:31},(_,i)=>'<span>'+(i+1)+'</span>').join('')+'</div>'+
        '<div class="sc-weekdays" aria-hidden="true">'+'MTWTFSS'.split('').map(s=>'<span>'+s+'</span>').join('')+'</div>'+cells;
      find('.sc-key').innerHTML='<span>Less '+[1,2,3,4,5].map(x=>'<i data-tone="'+x+'"></i>').join('')+' '+(max?format(key,max):'More')+'</span>'+
        '<span><i data-tone="empty"></i> No ride</span><span><i class="has-plan"></i> Planned</span>'+
        (current[key].count<current.rides.length?'<span><i data-tone="missing"></i> No reading</span>':'');
    }
    function inspect(date) {
      const d=data.current.byDate.get(date),prior=data.prior.byDate.get((year-1)+date.slice(4));
      const readout=find('.sc-reading');
      readout.dataset.date=date;
      const result=d.rides.length?(d[key].count?stat(d,key):'No reading'):d.future?'Upcoming':'No recorded ride';
      const coverage=(d[key].count<d.rides.length?d[key].count+' of ':'')+countLabel(d.rides.length,'recorded ride');
      readout.innerHTML='<div><strong>'+label(d.date)+', '+year+' · '+result+'</strong><small>'+
        (d.rides.length?coverage:'')+
        (d.rides.length && d.plans.length?' · ':'')+(d.plans.length?'Planned '+stat(d,'planMinutes')+' · '+stat(d,'planLoad'):'')+'</small></div>'+
        (prior && !prior.future?'<small>'+(year-1)+' · '+(prior.rides.length?stat(prior,key):'No ride')+'</small>':'');
    }
    function detail() {
      const d=data.current.byDate.get(chosen),w=week(data.current,chosen);
      const heading=label(w.days[0].date)+' – '+label(w.days.at(-1).date);
      const volume=(r,planned)=>[planned?'Planned':'Recorded',format('minutes',planned?r.minutes:moving(r)),
        format('miles',valid(r.km)?r.km/1.609344:null),format('feet',valid(r.ascent)?r.ascent/.3048:null),
        format('load',planned?planLoad(r):r.tss)].filter(v=>v!=='—').join(' · ');
      find('.sc-week').innerHTML='<header class="cy-top"><div><h3>'+heading+'</h3><p>Recorded '+stat(w,'minutes')+' · '+stat(w,'load')+
        (w.plans.length?' &nbsp; / &nbsp; Planned '+stat(w,'planMinutes')+' · '+stat(w,'planLoad'):'')+'</p></div>'+
        '<a class="cy-link" href="#calendar" data-nav="calendar" data-plan-week="'+chosen+'">Open calendar</a></header>'+
        '<div class="sc-days">'+w.days.map(day=>'<button type="button" data-sc-go="'+day.date+'" aria-pressed="'+(day.date===chosen)+
          '"><span>'+'MTWTFSS'[weekday(day.date)]+'</span>'+Number(day.date.slice(-2))+
          (day.rides.length||day.plans.length?'<i class="'+(day.rides.length?'recorded':'planned')+'"></i>':'')+'</button>').join('')+'</div>'+
        '<div class="sc-rides"><strong>'+label(chosen)+'</strong>'+
        d.rides.map((r,i)=>'<div><button type="button" class="cy-link" data-sc-ride="'+i+'">'+esc(r.title||'Ride')+'</button><small>'+volume(r,false)+'</small></div>').join('')+
        d.plans.map(w=>'<div><b>'+esc(w.title||'Workout')+'</b><small>'+volume(w,true)+'</small></div>').join('')+
        (!d.plans.length&&!d.rides.length?'<p>No rides recorded or planned.</p>':'')+'</div>';
    }
    function select(date,focus=false) {
      if(!data.current.byDate.has(date)) return;
      chosen=date;
      const month=monthIndex(chosen);
      monthSelect.value=String(month);
      for(const el of grid.querySelectorAll('.sc-month')) el.classList.toggle('sc-open',Number(el.dataset.scRow)===month);
      const old=grid.querySelector('[aria-pressed="true"]');
      if(old){old.tabIndex=-1;old.setAttribute('aria-pressed','false');}
      const active=find('[data-sc-day="'+date+'"]');
      active.tabIndex=0;active.setAttribute('aria-pressed','true');
      inspect(chosen);detail();
      if(focus) active.focus();
    }
    function compare() {
      const {current,prior}=data;
      const max=Math.max(...[...current.months,...prior.months].map(m=>m[key].value||0),1);
      const bar=m=>'<i style="width:'+(100*(m[key].value||0)/max)+'%"></i>';
      const rows=current.months.map((m,i)=>{
        const prev=prior.months[i];
        if(m.days[0].future) return '';
        return '<button type="button" data-sc-jump="'+i+'"><b>'+months[i].slice(0,3)+'</b><span>'+bar(m)+bar(prev)+'</span><b>'+stat(m,key)+'</b><span>'+stat(prev,key)+'</span></button>';
      }).join('');
      find('.sc-compare').innerHTML='<header><h3>Monthly '+metrics[key].toLowerCase()+'</h3><p>Choose a month to inspect its rides. Totals include available readings through '+label(current.end)+'.</p></header>'+
        '<div class="sc-labels"><span>Month</span><span></span><b>'+year+'</b><b>'+(year-1)+'</b></div>'+rows;
    }
    function draw() {cards();heatmap();select(chosen);compare();}
    function openMonth(i,jump=false) {
      const month=data.current.months[i];
      const best=month.days.find(d=>d.rides.length)||month.days.find(d=>d.plans.length)||month.days[0];
      select(best.date,jump);
      if(jump) find('.sc-card').scrollIntoView({block:'start'});
    }
    function update(rows) {
      data=report({today,year,activities:rows,workouts,ftp:state.settings?.ftp});
      draw();
    }
    async function refresh(){
      request?.abort();
      const ctrl=request=new AbortController(),notice=find('.cy-notice');
      notice.textContent='';
      update(base);
      if(!api.activitySummaries||!globalThis.RideTelemetry?.mergeActivities) return;
      notice.textContent='Loading connected rides…';
      const results=await Promise.allSettled(data.ranges.map(async ([start,end])=>api.activitySummaries(start,end,ctrl.signal)));
      if(ctrl.signal.aborted||!shell.isConnected)return;
      const partial=results.some(r=>r.status==='rejected'||['partial','unavailable'].includes(r.value?.status));
      notice.textContent=partial?'Some rides could not be loaded. Totals reflect the available recordings.':'';
      const supplements=results.flatMap(r=>r.value?.activities||[]);
      if(supplements.length) update(globalThis.RideTelemetry.mergeActivities(base,supplements));
    }
    shell.onchange=e=>{
      if(e.target.hasAttribute('data-sc-year')) {
        year=Number(e.target.value);chosen=sameDay(year,chosen);refresh();
      } else if(e.target===monthSelect) openMonth(Number(monthSelect.value));
    };
    shell.onclick=e=>{
      const b=e.target.closest('button');
      if(!b)return;
      const a=b.dataset;
      if(a.scKey) {
        key=a.scKey;draw();find('[data-sc-key="'+key+'"]').focus({preventScroll:true});
      } else if(a.scDay||a.scGo) {
        select(a.scDay||a.scGo);
        if(a.scGo)find('[data-sc-go="'+chosen+'"]').focus({preventScroll:true});
      } else if(a.scRide) {
        const ride=data.current.byDate.get(chosen).rides[Number(a.scRide)];
        if(ride)api.openActivity(ride.id,ride);
      } else if(a.scJump) openMonth(Number(a.scJump),true);
      else if(b.hasAttribute('data-sc-csv')) {
        const link=document.createElement('a');
        link.download='switchback-season-'+year+'.csv';
        link.href=URL.createObjectURL(new Blob([csvText(data)],{type:'text/csv;charset=utf-8'}));
        link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);
      }
    };
    grid.onpointermove=e=>{
      if(e.pointerType==='touch') return;
      const b=e.target.closest('[data-sc-day]');
      if(b && b.dataset.scDay!==find('.sc-reading').dataset.date) inspect(b.dataset.scDay);
    };
    grid.onpointerleave=()=>inspect(chosen);
    grid.onkeydown=e=>{
      const cursor=e.target.dataset.scDay||chosen;
      const m=monthIndex(cursor),days=data.current.months[m].days,small=find('.sc-weekdays').offsetHeight>0;
      const toMonth=i=>data.current.months[i]?.days[Math.min(Number(cursor.slice(-2)),data.current.months[i].days.length)-1].date;
      const target={ArrowLeft:P.offset(cursor,-1),ArrowRight:P.offset(cursor,1),ArrowUp:small?P.offset(cursor,-7):toMonth(m-1),
        ArrowDown:small?P.offset(cursor,7):toMonth(m+1),Home:days[0].date,End:days.at(-1).date,PageUp:toMonth(m-1),PageDown:toMonth(m+1)};
      if(Object.hasOwn(target,e.key)){e.preventDefault();select(target[e.key],true);}
    };
    refresh();
  }
  return {bounds,report,week,csvText,render};
});
