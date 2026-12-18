/* Calendar weeks, Monday through Sunday in the rider's calendar time zone.
   Historical load uses recorded cycling only. Planned targets stay separate. */
(function(root,factory) {
  if (typeof module==='object' && module.exports) module.exports=factory(require('./performance'),require('./adaptive'),require('./planner'),require('./workout-library'),require('./training-totals'),require('./cycling'));
  else root.RideWeeks=factory(root.RidePerformance,root.RideAdaptive,root.RidePlanner,root.RideWorkoutLibrary,root.TrainingTotals,root.SwitchbackCycling);
})(globalThis,function(P,adaptive,planner,library,T,C){
  'use strict';
  const valid=v=>Number.isFinite(v)&&v>=0;
  const realDay=d=>/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(P.stamp(d))&&P.offset(d,0)===d;
  const monday=d=>P.offset(d,-((new Date(P.stamp(d)).getUTCDay()+6)%7));
  const moving=r=>P.positive(r.movingSeconds)?r.movingSeconds/60:P.positive(r.movingMinutes)?r.movingMinutes:r.minutes;
  const eligible=w=>P.positive(w.minutes)&&(Object.hasOwn(library.reviewFocuses,w.type)||w.type==='race');
  const target=w=>valid(w.tss)||P.positive(w.ifactor)?planner.stress(w):null;
  const pct=(n,d)=>valid(n)&&d>0?100*n/d:null;
  const order=(a,b)=>a.date.localeCompare(b.date)||String(a.startLocal||a.startTime||a.plannedRide?.startTime||'').localeCompare(String(b.startLocal||b.startTime||b.plannedRide?.startTime||''));
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const dayFormat=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
  const date=d=>dayFormat.format(P.stamp(d));
  const range=w=>date(w.start)+(w.start.slice(0,4)!==w.end.slice(0,4)?', '+w.start.slice(0,4):'')+' – '+date(w.end)+', '+w.end.slice(0,4);
  const num=(v,n=0)=>v.toLocaleString('en-US',{maximumFractionDigits:n});
  const clock=s=>{
    const seconds=Math.round(s),h=Math.floor(seconds/3600),m=Math.floor(seconds/60)%60,r=seconds%60;
    return h?h+'h '+String(m).padStart(2,'0')+'m':m?m+'m'+(r?' '+r+'s':''):r+'s';
  };
  const showPct=(n,d=0)=>Number.isFinite(n)?num(n,d)+'%':'—';
  const metrics={minutes:'Moving time',tss:'Training load',rides:'Rides',distance:'Distance',ascent:'Climbing',kcal:'Energy',
    fitness:'Fitness (CTL)',fatigue:'Fatigue (ATL)',form:'Form',ramp:'7-day ramp'};
  const units={tss:' TSS',distance:' mi',ascent:' ft',kcal:' kcal'};
  const hasPlan=k=>['minutes','tss','rides'].includes(k);
  function format(k,n){
    if(!Number.isFinite(n))return '—';
    if(k==='minutes')return n>0?clock(n<1?n*60:Math.round(n)*60):'0 min';
    return ((k==='form'||k==='ramp')&&n>=.05?'+':'')+num(n,['minutes','ascent','rides','kcal','tss'].includes(k)?0:1)+(units[k]||'');
  }
  function isoWeek(start){
    const thursday=P.offset(start,3),year=thursday.slice(0,4);
    return 1+Math.floor((P.stamp(thursday)-P.stamp(year+'-01-01'))/(7*P.dayMs));
  }
  function power(rows){
    const z=T.powerZoneGroups(rows);
    const [low,mid,high]=z.bands;
    // Preserve provider-specific zone schemes when applying the same three
    // intensity bands as Totals & zones. Sweet spot overlaps numbered zones.
    const mix=T.intensityMix([low,0,mid,0,high]);
    return {...z,total:low+mid+high,mix};
  }
  function totals(w){
    const stats=C.summarize(w.rides), missing=w.plans.filter(p=>target(p)==null).length;
    const planned={rides:w.plans.length,minutes:w.plans.reduce((n,p)=>n+p.minutes,0),
      tss:missing===w.plans.length&&missing?null:w.plans.reduce((n,p)=>n+(target(p)??0),0)};
    const actual={},percent={};
    for(const key of ['minutes','tss','rides','distance','ascent','kcal']){
      actual[key]=!w.through?null:w.rides.length?stats[key].value:0;
      if(hasPlan(key))percent[key]=stats[key].count<w.rides.length||key==='tss'&&missing?null:pct(actual[key],planned[key]);
    }
    const estimates=w.rides.filter(r=>/estimat|reconstruct/i.test(r.tssSource||'')).length;
    return {actual,planned,percent,stats,missing,estimates,zones:power(w.rides)};
  }
  function report({today,anchor=today,weeks=8,activities=[],workouts=[],ftp}){
    const start=P.offset(monday(anchor),7*(1-weeks)),end=P.offset(start,7*weeks-1);
    const through=today<end?today:end;
    const blocks=Array.from({length:weeks},(_,i)=>{
      const a=P.offset(start,7*i),b=P.offset(a,6);
      return {start:a,end:b,number:isoWeek(a),through:today<a?null:today<b?today:b,rides:[],plans:[]};
    });
    const block=d=>blocks[Math.floor((P.stamp(d)-P.stamp(start))/(7*P.dayMs))];
    const loads=[];
    for(const row of activities){
      if(!P.isCycling(row)||row.date>through||!realDay(row.date))continue;
      const ride=adaptive.withPowerLoad(row,ftp);
      if(valid(ride.tss)||P.positive(ride.minutes)){
        // The board and connected summaries have already resolved the date.
        // Passing only date and load avoids a second time zone conversion.
        loads.push({date:ride.date,tss:adaptive.activityLoad(ride,ftp)});
      }
      if(ride.date>=start)block(ride.date).rides.push({...ride,movingMinutes:moving(ride)});
    }
    for(const w of workouts)if(eligible(w)&&w.date>=start&&w.date<=end&&realDay(w.date))block(w.date).plans.push(w);
    const history=new Map(P.fitnessHistory(loads,P.offset(start,-7),through,ftp,adaptive).map(d=>[d.date,d]));
    for(const w of blocks){
      w.rides.sort(order);w.plans.sort(order);
      Object.assign(w,totals(w));
      const last=history.get(w.through),prior=last&&history.get(P.offset(w.through,-7));
      Object.assign(w.actual,{fitness:last?.fitness??null,fatigue:last?.fatigue??null,form:last?.form??null,ramp:prior?last.fitness-prior.fitness:null});
    }
    return {start,end,through,blocks};
  }
  function csvText(data){
    const columns=['Week start','Week end','ISO week','Recorded through','Rides','Planned rides','Moving min','Planned min','Time %','TSS','Planned TSS','TSS %','Rides with time','Rides with TSS','Estimated TSS rides','Plans with TSS','Distance mi','Rides with distance','Climbing ft','Rides with climbing','Energy kcal','Rides with energy','Cycling CTL','Cycling ATL','Form','7-day ramp','Power zone rides','Distribution'];
    const count=Math.max(...data.blocks.map(w=>w.zones.seconds.length));
    const series=Array.from({length:count},(_,i)=>'Z'+(i+1)).concat('S1','S2','S3','Sweet spot');
    columns.push(...series.flatMap(k=>[k+' seconds',k+' %']),'Sweet spot rides');
    const rows=data.blocks.map(w=>{
      const {actual:a,planned:p,percent,stats:s,zones:z}=w;
      const times=Array.from({length:count},(_,i)=>z.seconds[i]??0).concat(z.bands);
      const recorded=n=>w.through?n:null;
      return [w.start,w.end,w.number,w.through,a.rides,p.rides,a.minutes,p.minutes,percent.minutes,a.tss,p.tss,percent.tss,
        recorded(s.minutes.count),recorded(s.tss.count),recorded(w.estimates),p.rides-w.missing,
        a.distance,recorded(s.distance.count),a.ascent,recorded(s.ascent.count),a.kcal,recorded(s.kcal.count),
        a.fitness,a.fatigue,a.form,a.ramp,recorded(z.count),z.mix?.label,
        ...times.flatMap(t=>[z.total?t:null,pct(t,z.total)]),z.ssCount?z.ss:null,pct(z.ss,z.ssTotal),recorded(z.ssCount)];
    });
    // Only numeric values, date keys and fixed labels are exported.
    return [columns,...rows].map(r=>r.map(n=>Number.isFinite(n)?+n.toFixed(3):n).join(',')).join('\r\n');
  }
  function chart(data,key){
    const compare=hasPlan(key);
    const values=data.blocks.map(w=>compare?[w.planned[key],w.actual[key]]:[w.actual[key]]);
    const all=values.flat().filter(Number.isFinite),low=Math.min(0,...all),high=Math.max(0,...all);
    const y=v=>100*(v-low)/(high-low||1);
    const bars=values.map(row=>'<span>'+row.map(v=>Number.isFinite(v)&&v!==0?
      '<i style="bottom:'+y(Math.min(v,0))+'%;height:'+Math.abs(y(v)-y(0))+'%"></i>':'<i hidden></i>').join('')+'</span>').join('');
    return '<div class="cy-legend">'+(compare?'<span>Recorded</span><span>Planned</span>':'<span>'+metrics[key]+'</span>')+'</div>'+
      '<div class="cy-figure"><div class="cy-axis"><span style="bottom:100%">'+format(key,high)+'</span><span style="bottom:0">'+(high!==low?format(key,low):'')+'</span></div>'+
      '<div class="cy-bars cw-plot" role="slider" tabindex="0" aria-label="Inspect week by '+metrics[key]+'" aria-valuemin="1" aria-valuemax="'+data.blocks.length+'" style="--cw-zero:'+y(0)+'%">'+bars+'</div>'+
      '<div class="cy-ticks"><span>'+date(data.start)+'</span><span>'+date(data.blocks.at(-1).start)+'</span></div></div>';
  }
  function summary(w){
    const stat=k=>{
      const partial=w.stats[k]&&w.stats[k].count<w.rides.length;
      const notes=[];
      if(hasPlan(k)&&w.plans.length){
        const p=w.planned[k];
        notes.push(format(k,p)+' planned'+(k==='tss'&&w.missing?'*':''));
        if(w.percent[k]!=null)notes.push(showPct(w.percent[k])+' of plan');
      }
      if(partial)notes.push(w.stats[k].count+' of '+w.rides.length+' rides');
      if(k==='tss'&&w.estimates)notes.push(w.estimates+' estimated');
      return '<div><dt>'+metrics[k]+'</dt><dd>'+format(k,w.actual[k])+'</dd><small>'+notes.join(' · ')+'</small></div>';
    };
    return '<h3>'+range(w)+'</h3><dl class="cw-volume">'+['minutes','tss','rides','distance','ascent','kcal'].map(stat).join('')+'</dl>'+
      (w.missing?'<p>* '+w.missing+' planned rides lack a load target. Only known values are included.</p>':'')+
      (w.through?'<dl class="cw-balance">'+['fitness','fatigue','form','ramp'].map(stat).join('')+'</dl>'+
      '<p>Switchback uses 42-day fitness and 7-day fatigue from recorded cycling through '+date(w.through)+'. Form is fitness minus fatigue. Ramp is the change in fitness over seven days. Missing load is estimated for this model using power or duration. Short histories can understate fitness.</p>':'');
  }
  function table(data){
    const columns=['Week beginning','Moving time','Planned','Time %','TSS','Target','TSS %','Distance','Climbing','Energy','CTL','ATL','Form','Ramp'];
    const rows=data.blocks.map((w,i)=>{
      const recorded=k=>format(k,w.actual[k])+(w.stats[k]?.count<w.rides.length?'*':'');
      const cells=[recorded('minutes'),format('minutes',w.planned.minutes),showPct(w.percent.minutes),
        recorded('tss'),format('tss',w.planned.tss)+(w.missing?'*':''),showPct(w.percent.tss),
        ...['distance','ascent','kcal','fitness','fatigue','form','ramp'].map(recorded)];
      return '<tr><td><button type="button" class="cy-link" data-cw-jump="'+i+'">'+date(w.start)+', '+w.start.slice(0,4)+'</button></td>'+
        cells.map((n,j)=>'<td><small>'+columns[j+1]+'</small>'+n+'</td>').join('')+'</tr>';
    });
    return '<p>* Some readings are missing. Percentages use complete weeks of planned targets and the available recording days.</p>'+
      '<table aria-label="Weekly cycling totals"><thead><tr>'+columns.map(k=>'<th scope="col">'+k+'</th>').join('')+
      '</tr></thead><tbody>'+rows.reverse().join('')+'</tbody></table>';
  }
  function zones(w){
    const z=w.zones;
    if(!z.count)return '<h3>Power zones</h3><p>No recorded power zone times for this week.</p>';
    const row=(name,n,total,color)=>'<div class="cw-zone"><b>'+name+'</b><span aria-hidden="true"><i style="background:var(--zone-'+color+');width:'+pct(n,total)+'%"></i></span><span>'+clock(n)+'</span><small>'+showPct(pct(n,total),1)+'</small></div>';
    return '<header class="cy-top"><h3>Power zones</h3><strong>'+z.mix.label+'</strong></header>'+
      '<p>'+clock(z.total)+' · '+z.count+' of '+w.rides.length+' rides</p>'+
      '<div class="cw-zones">'+z.seconds.map((n,i)=>row('Z'+(i+1),n,z.total,Math.min(7,i+1))).join('')+
      (z.ssCount?row('SS',z.ss,z.ssTotal,4):'')+'</div>'+
      '<div class="cw-zones">'+z.bands.map((n,i)=>row('S'+(i+1),n,z.total,[2,4,5][i])).join('')+'</div>'+
      '<p>S1 groups Z1–2, S2 groups Z3–4 and S3 groups Z5 and above. For systems with four or fewer zones, groups start at Z1, Z2 and Z3.'+
      (z.ssCount?' Sweet spot overlaps the numbered zones and uses '+z.ssCount+' rides with that reading.':'')+'</p>';
  }
  function schedule(w){
    const entry=(r,i,planned)=>{
      const stats=[format('minutes',planned?r.minutes:moving(r)),format('tss',planned?target(r):r.tss)].filter(s=>s!=='—');
      const title=esc(r.title||(planned?'Workout':'Ride'));
      return '<div>'+(planned?'<b>'+title+'</b>':'<button type="button" class="cy-link" data-cw-ride="'+i+'">'+title+'</button>')+
        '<small>'+[planned?'Planned':'Recorded',...stats].join(' · ')+'</small></div>';
    };
    return '<header class="cy-top"><h3>Daily rides</h3><a class="cy-link" href="#calendar" data-nav="calendar" data-plan-week="'+w.start+'">Open calendar</a></header>'+
      Array.from({length:7},(_,i)=>{
        const d=P.offset(w.start,i),items=[];
        w.rides.forEach((r,n)=>{if(d===r.date)items.push(entry(r,n,false));});
        w.plans.forEach((r,n)=>{if(d===r.date)items.push(entry(r,n,true));});
        return '<div class="cw-day"><time datetime="'+d+'">'+['Mon','Tue','Wed','Thu','Fri','Sat','Sun'][i]+' '+Number(d.slice(-2))+'</time>'+
          '<div>'+(items.join('')||'<small>No rides</small>')+'</div></div>';
      }).join('');
  }
  function render(root,state,api){
    const today=api.today,max=P.offset(today,365),base=state.activities||[];
    let anchor=today,weeks=8,key='tss',index=weeks-1,data,request;
    root.innerHTML='<div class="cy-page cw-page"><header class="cy-top"><div><h2>Weekly stats</h2><p>Monday to Sunday · Cycling only</p></div>'+
      '<div class="cy-filters"><label>Period<select data-cw-period>'+[4,8,12,26].map(n=>'<option value="'+n+'"'+(n===weeks?' selected':'')+'>'+n+' weeks</option>').join('')+'</select></label>'+
      '<label>Week containing<input data-cw-end type="date" value="'+today+'" min="0003-01-01" max="'+max+'"></label>'+
      '<button type="button" data-cw-export class="button">Export CSV</button></div></header>'+
      '<p class="cy-notice" role="status"></p>'+
      '<section class="cy-card cy-chart"><header class="cy-top"><h3>Weekly comparison</h3>'+
      '<select data-cw-key aria-label="Weekly metric">'+Object.entries(metrics).map(([k,name])=>'<option value="'+k+'"'+(key===k?' selected':'')+'>'+name+'</option>').join('')+'</select></header>'+
      '<div data-cw-chart></div><div class="cw-picker"><select data-cw-week aria-label="Inspect week"></select><strong data-cw-label></strong></div></section>'+
      '<section class="cy-card cw-summary" aria-label="Selected week"></section>'+
      '<div class="cy-pair"><section class="cy-card cw-days"></section><section class="cy-card cw-distribution"></section></div>'+
      '<details class="cy-card cy-details cw-weeks"><summary>Compare all weeks</summary><div class="cy-scroll"></div></details></div>';
    const shell=root.firstElementChild,find=sel=>shell.querySelector(sel),picker=find('[data-cw-week]'),plot=find('[data-cw-chart]');
    function inspect(i){
      index=Math.min(weeks-1,Math.max(0,i));
      const w=data.blocks[index],bars=find('.cw-plot');
      picker.value=String(index);
      bars.querySelector('.is-current')?.classList.remove('is-current');
      bars.children[index].classList.add('is-current');
      const label=[format(key,w.actual[key]),hasPlan(key)&&w.plans.length?format(key,w.planned[key])+' planned':'',
        w.percent[key]==null?'':showPct(w.percent[key])+' of plan',w.through==null?'Upcoming':w.through<w.end?'Through '+date(w.through):''].filter(Boolean).join(' · ');
      find('[data-cw-label]').textContent=label;
      bars.setAttribute('aria-valuenow',String(index+1));
      bars.setAttribute('aria-valuetext',range(w)+' · '+label);
      find('.cw-summary').innerHTML=summary(w);
      find('.cw-days').innerHTML=schedule(w);
      find('.cw-distribution').innerHTML=zones(w);
    }
    function draw(){
      plot.innerHTML=chart(data,key);
      const bars=find('.cw-plot');
      function pointer(e){
        if(e.type==='pointermove'&&(e.pointerType==='touch'||e.isPrimary===false))return;
        const {left,width}=bars.getBoundingClientRect();
        const i=Math.floor((e.clientX-left)*weeks/width);
        if(width>0&&index!==i)inspect(i);
      }
      bars.onpointermove=bars.onclick=pointer;
      bars.onkeydown=e=>{
        const next={Home:0,End:weeks-1,ArrowLeft:index-1,ArrowDown:index-1,ArrowRight:index+1,ArrowUp:index+1}[e.key];
        if(Number.isFinite(next)){e.preventDefault();inspect(next);}
      };
      inspect(index);
    }
    function update(rows){
      const focused=document.activeElement===find('.cw-plot');
      data=report({today,anchor,weeks,activities:rows,workouts:state.workouts,ftp:state.settings?.ftp});
      picker.innerHTML=data.blocks.map((w,i)=>'<option value="'+i+'">Week '+w.number+' · '+range(w)+'</option>').reverse().join('');
      find('.cw-weeks .cy-scroll').innerHTML=table(data);
      draw();
      if(focused)find('.cw-plot').focus({preventScroll:true});
    }
    async function refresh(){
      request?.abort();
      const ctrl=request=new AbortController(),notice=find('.cy-notice');
      notice.textContent='';
      index=weeks-1;
      update(base);
      if(data.start>today||!api.activitySummaries||!globalThis.RideTelemetry?.mergeActivities)return;
      notice.textContent='Loading connected rides…';
      try{
        // Keep a stable lookback for the fitness baseline regardless of period.
        const result=await api.activitySummaries(P.offset(data.through,-364),data.through,ctrl.signal);
        if(ctrl.signal.aborted||!shell.isConnected)return;
        if(result.activities?.length){
          const rows=globalThis.RideTelemetry.mergeActivities(base,result.activities,{preferPowerZones:true});
          update(globalThis.RideLogs?.applyMetadata?.(rows,state.settings)||rows);
        }
        notice.textContent=['partial','unavailable'].includes(result.status)?'Some connected rides could not be loaded. Totals reflect available recordings.':'';
      }catch{
        if(!ctrl.signal.aborted&&shell.isConnected)notice.textContent='Connected data is unavailable. Showing saved rides.';
      }
    }
    picker.onchange=()=>inspect(Number(picker.value));
    find('.cw-weeks').onclick=e=>{
      const b=e.target.closest('[data-cw-jump]');
      if(!b)return;
      inspect(Number(b.dataset.cwJump));
      picker.focus({preventScroll:true});
      picker.scrollIntoView({block:'center'});
    };
    find('[data-cw-key]').onchange=e=>{key=e.target.value;draw();};
    find('[data-cw-period]').onchange=e=>{weeks=Number(e.target.value);refresh();};
    find('[data-cw-end]').onchange=e=>{
      const d=e.target.value;
      if(!realDay(d)||!e.target.validity.valid||d>max||d<'0003-01-01'){e.target.value=anchor;return;}
      anchor=d;refresh();
    };
    find('.cw-days').onclick=e=>{
      const button=e.target.closest('[data-cw-ride]');
      if(!button)return;
      const ride=data.blocks[index].rides[Number(button.dataset.cwRide)];
      if(ride)api.openActivity(ride.id,ride);
    };
    find('[data-cw-export]').onclick=()=>{
      const link=document.createElement('a');
      link.download='switchback-weeks-'+data.end+'.csv';
      link.href=URL.createObjectURL(new Blob([csvText(data)],{type:'text/csv;charset=utf-8'}));
      link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);
    };
    refresh();
  }
  return {monday,isoWeek,report,csvText,render};
});
