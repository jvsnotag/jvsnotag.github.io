/* Personal bests from reported ride measurements. No extrapolation from
   whole-ride averages and no attempt to match provider award rules. */
(function(root,factory){
  if(typeof module==='object' && module.exports) module.exports=factory(require('./performance'),require('./ride-data'));
  else root.RideCyclingRecords=factory(root.RidePerformance,root.CyclingData);
})(globalThis,function(P,Data){
  'use strict';
  const metrics=[
    {key:'distance',label:'Longest ride',unit:'mi',read:r=>r.km/1.609344,precision:2},
    {key:'power',label:'20-minute power',unit:'W',read:r=>P.positive(r.minutes)&&r.minutes*60+1<1200?null:r.powerPeaks?.[1200]},
    {key:'split',label:'Fastest 40 km',unit:'s',lower:true,read:r=>{
      const sec=r.fastestSplitSeconds?.[40000];
      if((Number.isFinite(r.km)&&r.km<39.998)||(P.positive(r.minutes)&&sec>r.minutes*60+1))return;
      return sec;
    }},
    {key:'ascent',label:'Most climbing',unit:'ft',read:r=>r.ascent/0.3048}
  ];
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const dateFmt=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
  const date=d=>dateFmt.format(P.stamp(d));
  function format(m,v){
    if(!P.positive(v))return '—';
    if(m.unit!=='s')return v.toLocaleString('en-US',{maximumFractionDigits:m.precision||0})+' '+m.unit;
    const seconds=Math.round(v), pad=n=>String(n).padStart(2,'0');
    return Math.floor(seconds/3600)+':'+pad(Math.floor(seconds/60)%60)+':'+pad(seconds%60);
  }
  function records(rows,end,days,setting) {
    const rides=Data.selectRides(rows,end,days,setting);
    return metrics.map(metric=>{
      const history=[],ranked=[],direction=metric.lower?-1:1;
      let best;
      for(const ride of rides) {
        const value=metric.read(ride);
        if(!P.positive(value))continue;
        const improved=!best||direction*(value-best.value)>0;
        const entry={ride,value,improved};
        if(improved)history.push(best=entry);
        ranked.push(entry);
      }
      ranked.sort((a,b)=>direction*(b.value-a.value));
      return {metric,ranked,history,best,total:rides.length};
    });
  }
  function csv({ranked,metric}){
    const quote=title=>{
      const clean=String(title||'').replace(/[\r\n\t]+/g,' ');
      return '"'+(/^\s*[=+@-]/.test(clean)?"'":'')+clean.replaceAll('"','""')+'"';
    };
    return ['Rank,Date,Ride,'+metric.label+' ('+metric.unit+'),New best in range',
      ...ranked.map(({ride,value,improved},i)=>[i+1,ride.date,quote(ride.title),+value.toFixed(5),improved?'Yes':'No'].join(','))].join('\r\n');
  }
  function plot({history,metric}) {
    if(history.length<2)return '';
    const start=history[0],last=history.at(-1);
    const points=history.map(({ride,value},i)=>({
      x:8+624*i/(history.length-1),y:132-118*(value-start.value)/(last.value-start.value),
      label:[date(ride.date),ride.title,format(metric,value)].join(' · ')
    }));
    return '<div class="cr-plot"><svg viewBox="0 0 640 148" preserveAspectRatio="none" role="img" aria-label="'+metric.label+
      ' by new best" data-inspect data-points="'+esc(JSON.stringify(points))+'">'+
      '<path d="M0 14H640M0 73H640M0 132H640" stroke="var(--line)"/>'+
      '<polyline fill="none" stroke="var(--pine)" stroke-width="2" vector-effect="non-scaling-stroke" points="'+points.map(p=>p.x+','+p.y).join(' ')+'"/>'+
      points.map(p=>'<circle cx="'+p.x+'" cy="'+p.y+'" r="4" fill="var(--pine)"/>').join('')+'</svg>'+
      '<div class="cy-top"><small>'+date(start.ride.date)+' · '+format(metric,start.value)+'</small><small>'+date(last.ride.date)+' · '+format(metric,last.value)+'</small></div></div>';
  }
  function render(root,state,api){
    let end=api.today,days=365,setting='All',choice=0,request,all=state.activities,data,results,limit=10,byRank=false;
    root.innerHTML='<div class="cy-page cr-page"><div class="cy-top"><div><h2>Cycling records</h2><p>Personal bests from recorded rides in this period</p></div>'+
      '<div class="cy-filters"><label>Period<select data-cr-days><option value="84">12 weeks</option><option value="182">26 weeks</option><option value="365" selected>365 days</option><option value="0">Saved history</option></select></label>'+
      '<label>Through<input data-cr-end type="date" min="0003-01-01" value="'+end+'" max="'+end+'"></label>'+
      '<label>Setting<select data-cr-setting><option value="All">All rides</option><option>Indoor</option><option>Outdoor</option><option>Unspecified</option></select></label>'+
      '<button type="button" class="button" data-cr-export>Export CSV</button></div></div>'+
      '<p role="status" class="cy-notice"></p><div class="cy-highlights"></div>'+
      '<section class="cy-card"><div class="cy-top"><h3></h3><select aria-label="Record order" data-cr-order><option value="history">New bests</option><option value="rank">Top performances</option></select></div>'+
      '<p data-cr-info></p><div data-cr-plot></div><div data-cr-list></div><button type="button" class="button" data-cr-more>Show more</button></section>'+
      '<p>Records use the rides and measurements available here. A 40 km split or a 20-minute effort must be reported by the source. Garmin awards can differ. CSV includes every ranked ride for the selected metric.</p></div>';
    const find=s=>root.querySelector(s),shell=find('.cr-page'),status=find('.cy-notice'),cards=find('.cy-highlights');
    function list(){
      find('[data-cr-list]').innerHTML=results.slice(0,limit).map(({ride,value},i)=>
        '<button type="button" data-cr-ride="'+i+'"><span>'+(byRank?'#'+(i+1)+' · ':'')+esc(ride.title||'Ride')+'<small>'+date(ride.date)+'</small></span><b>'+format(data[choice].metric,value)+'</b></button>').join('');
      find('[data-cr-more]').hidden=limit>=results.length;
    }
    function detail(){
      const current=data[choice],{metric,ranked,history,total}=current;
      for(const el of cards.children)el.setAttribute('aria-pressed',Number(el.dataset.crCard)===choice);
      find('h3').textContent=metric.label;
      find('[data-cr-export]').disabled=!ranked.length;
      find('[data-cr-info]').textContent=ranked.length?ranked.length+' of '+total+' rides with data · '+history.length+' best'+(history.length===1?'':'s')+' in the period, including the first result.':
        total?'No qualifying '+metric.label.toLowerCase()+' readings. Try another period or setting.':'No cycling rides in this range.';
      find('[data-cr-plot]').innerHTML=plot(current);
      globalThis.SwitchbackCharts?.bind(shell);
      limit=10;
      results=byRank?ranked:[...history].reverse();
      list();
    }
    function draw(rows){
      all=rows;
      data=records(globalThis.RideLogs?.applyMetadata?.(rows,state.settings)||rows,end,days,setting);
      cards.innerHTML=data.map(({metric,best},i)=>'<button type="button" class="cy-card cy-stat" data-cr-card="'+i+'"><span>'+metric.label+'</span><strong>'+
        format(metric,best?.value)+'</strong><small>'+(best?date(best.ride.date):'No reading')+'</small></button>').join('');
      detail();
    }
    async function refresh(){
      request?.abort();
      const controller=request=new AbortController();
      draw(state.activities);
      if(!days||!api.activitySummaries){
        status.textContent='Saved rides only. Choose a period to include connected Intervals.icu rides.';
        return;
      }
      status.textContent='Checking connected rides…';
      try{
        const r=await api.activitySummaries(P.offset(end,1-days),end,controller.signal);
        if(controller.signal.aborted||!shell.isConnected)return;
        if(r.status==='unavailable')throw Error();
        if(r.activities?.length)draw(globalThis.RideTelemetry.mergeActivities(state.activities,r.activities));
        status.textContent=r.partialCurves||r.status==='partial'?'Some connected readings are unavailable. Records reflect available rides.':'';
      }catch{
        if(!controller.signal.aborted&&shell.isConnected)status.textContent='Connected rides unavailable. Showing saved rides.';
      }
    }
    find('[data-cr-days]').onchange=e=>{days=Number(e.target.value);refresh();};
    find('[data-cr-setting]').onchange=e=>{setting=e.target.value;draw(all);};
    find('[data-cr-end]').onchange=e=>{
      if(!e.target.value||!e.target.validity.valid){e.target.value=end;return;}
      end=e.target.value;refresh();
    };
    cards.onclick=e=>{
      const card=e.target.closest('[data-cr-card]');
      if(card){choice=Number(card.dataset.crCard);detail();}
    };
    find('[data-cr-order]').onchange=e=>{byRank=e.target.value==='rank';detail();};
    find('[data-cr-list]').onclick=e=>{
      const row=e.target.closest('[data-cr-ride]');
      if(row){const {ride}=results[row.dataset.crRide];api.openActivity(ride.id,ride);}
    };
    find('[data-cr-more]').onclick=()=>{limit+=20;list();};
    find('[data-cr-export]').onclick=()=>{
      const url=URL.createObjectURL(new Blob([csv(data[choice])],{type:'text/csv;charset=utf-8'}));
      const link=document.createElement('a');
      link.href=url;link.download='switchback-'+data[choice].metric.key+'-records-'+end+'.csv';link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    };
    refresh();
  }
  return {records,render,format,plot,csv};
});
