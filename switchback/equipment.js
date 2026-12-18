/* Equipment use is scoped to the signed-in rider's cycling records. A named
   bike, recording device and power meter are three views of the same rides. */
(function(root,factory) {
  if (typeof module==='object' && module.exports) module.exports=factory(require('./performance'),require('./cycling'));
  else root.RideEquipment=factory(root.RidePerformance,root.SwitchbackCycling);
})(globalThis,function(P,C) {
  'use strict';
  const kinds={gear:'Bikes',deviceName:'Recording devices',powerMeter:'Power meters'};
  const metrics={distance:'Distance',minutes:'Moving time',ascent:'Climbing',rides:'Rides'};
  const valid=v=>Number.isFinite(v)&&v>=0;
  const number=(v,d=0)=>v.toLocaleString('en-US',{maximumFractionDigits:d});
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const dateFmt=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
  const shortFmt=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
  const date=(d,short=false)=>(short?shortFmt:dateFmt).format(P.stamp(d));
  const range=(a,b)=>date(a,a.slice(0,4)===b.slice(0,4))+' – '+date(b);
  const rideCount=n=>number(n)+(n===1?' ride':' rides');
  const name=v=>typeof v==='string'?v.trim().replace(/\s+/g,' '):'';
  const summary=rows=>C.summarize(rows);
  const pageSize=10;
  function format(k,v) {
    if(!valid(v)) return '—';
    if(k==='minutes') {
      const min=Math.round(v);
      return min>=60?Math.floor(min/60)+'h '+min%60+'m':min+' min';
    }
    return k==='rides'?rideCount(v):number(v,k==='distance'?1:0)+({distance:' mi',ascent:' ft',maxPower:' W'}[k]||'');
  }

  // Local Gear edits are names too. Matching by name keeps custom entries
  // together with the corresponding provider label without using serial IDs.
  function groupBy(rows,key) {
    const items=new Map();
    for(const row of rows) {
      const label=name(row[key]), id=label.toLowerCase();
      if(!items.has(id)) items.set(id,{id,label:label||'Unassigned',rows:[]});
      items.get(id).rows.push(row);
    }
    const groups=[...items.values()];
    for(const g of groups) g.stats=summary(g.rows);
    groups.sort((a,b)=>Number(!a.id)-Number(!b.id) || b.rows.length-a.rows.length || a.label.localeCompare(b.label));
    return {groups,named:items.size-Number(items.has('')),assigned:rows.length-(items.get('')?.rows.length||0)};
  }
  function report(rows,end,days=365) {
    const start=P.offset(end,1-days);
    const rides=rows.filter(r=>P.isCycling(r)&&r.date>=start&&r.date<=end&&Number.isFinite(P.stamp(r.date))&&P.offset(r.date,0)===r.date)
      .sort((a,b)=>b.date.localeCompare(a.date)||String(b.startLocal||b.startTime||'').localeCompare(String(a.startLocal||a.startTime||'')));
    const byKind=Object.fromEntries(Object.keys(kinds).map(k=>[k,groupBy(rides,k)]));
    return {start,end,days,rides,byKind};
  }
  function usage(group,{start,end,days}) {
    const months=days>84,periods=[];
    for(let a=start;a<=end;) {
      const next=months?P.offset(a.slice(0,8)+'01',32).slice(0,8)+'01':P.offset(a,7);
      const b=next>end?end:P.offset(next,-1);
      const rows=group.rows.filter(r=>r.date>=a&&r.date<=b);
      periods.push({start:a,end:b,stats:summary(rows)});
      a=next;
    }
    return periods;
  }

  function chart(group,data,key) {
    const periods=usage(group,data);
    const max=Math.max(...periods.map(p=>p.stats[key].value||0));
    const step=640/periods.length, width=step*.63;
    const points=periods.map((p,i)=>{
      const {count,value}=p.stats[key], n=p.stats.rides.value;
      const y=146-124*(value||0)/(max||1);
      const info=n?format(key,value)+(key==='rides'?'':' · '+rideCount(n)):'No rides';
      const label=range(p.start,p.end)+' · '+info+(count<n?' · '+count+' with data':'');
      return {x:(i+.5)*step,y,label};
    });
    const bars=points.map(({x,y})=>'<rect x="'+(x-width/2)+'" y="'+y+'" width="'+width+'" height="'+(146-y)+'" rx="3"/>').join('');
    return '<div class="eq-axis"><span>'+metrics[key]+'</span><b>'+format(key,max)+'</b></div>'+
      '<svg class="eq-usage" viewBox="0 0 640 155" role="img" aria-label="'+metrics[key]+(data.days>84?' by month':' by week')+
      '" data-inspect data-top="18" data-bottom="146" data-points="'+esc(JSON.stringify(points))+'">'+
      '<path d="M0 22H640 M0 84H640 M0 146H640" stroke="var(--line)" vector-effect="non-scaling-stroke"/>'+bars+'</svg>'+
      '<div class="eq-axis"><span>'+date(data.start)+'</span><span>'+date(data.end)+'</span></div>';
  }
  function panel(group,data,key) {
    const records=[];
    for(const [metric,title] of [['distance','Farthest ride'],['minutes','Longest ride'],['ascent','Most climbing'],['maxPower','Peak power']]) {
      let index=-1, best=0;
      group.rows.forEach((r,i)=>{
        const v=metric==='minutes'?(P.positive(r.movingMinutes)?r.movingMinutes:r.minutes):
          metric==='distance'?r.km/1.609344:metric==='ascent'?r.ascent/.3048:r.maxPower;
        if(valid(v)&&v>best) {best=v;index=i;}
      });
      if(index<0) continue;
      const r=group.rows[index];
      records.push('<div><div><span>'+title+'</span><button type="button" class="cy-link" data-eq-ride="'+index+'">'+esc(r.title||'Ride')+
        '</button></div><div><b>'+format(metric,best)+'</b><small>'+date(r.date)+'</small></div></div>');
    }
    const options=Object.keys(metrics).filter(k=>group.stats[k].count);
    if(!options.includes(key)) key=options[0];
    return '<header class="cy-top"><div><h3>'+esc(group.label)+'</h3><p>'+rideCount(group.rows.length)+' · '+range(data.start,data.end)+'</p></div></header>'+
      '<div class="cy-pair"><section class="cy-card cy-chart"><header><h3>'+(data.days>84?'Monthly':'Weekly')+' usage</h3>'+
      '<select data-eq-measure aria-label="Usage metric">'+options.map(k=>'<option value="'+k+'"'+(key===k?' selected':'')+'>'+metrics[k]+'</option>').join('')+'</select></header>'+
      '<div data-eq-chart>'+chart(group,data,key)+'</div>'+
      '<p>Totals include only recorded values in the selected dates.</p></section>'+
      (records.length?'<section class="cy-card cy-records"><h3>Period records</h3>'+records.join('')+'</section>':'')+'</div>'+
      '<section class="cy-card" data-eq-history></section>';
  }
  function rideList(group,page) {
    const start=page*pageSize, total=group.rows.length;
    return '<header class="cy-top"><h3>Rides</h3><small>'+number(start+1)+'–'+number(Math.min(start+pageSize,total))+' of '+number(total)+'</small></header>'+
      group.rows.slice(start,start+pageSize).map((r,i)=>{
        const equipment=Object.keys(kinds).map(k=>name(r[k])).filter(Boolean);
        return '<button type="button" class="eq-row" data-eq-ride="'+(start+i)+'"><span><b>'+esc(r.title||'Ride')+'</b><small>'+date(r.date)+'</small>'+
          (equipment.length?'<small>'+esc(equipment.join(' · '))+'</small>':'')+'</span><span><b>'+format('distance',valid(r.km)?r.km/1.609344:null)+
          '</b><small>'+format('minutes',P.positive(r.movingMinutes)?r.movingMinutes:r.minutes)+'</small></span></button>';
      }).join('')+(total>pageSize?'<div class="eq-pager"><button type="button" class="button" data-eq-page="-1"'+(page?'':' disabled')+'>Previous</button>'+
        '<button type="button" class="button" data-eq-page="1"'+(start+pageSize>=total?' disabled':'')+'>Next</button></div>':'');
  }
  function csv(data,kind) {
    const list=[['Start','End','Group','Name','Rides','Distance (mi)','Moving time (min)','Climbing (ft)','Last ride']];
    for(const g of data.byKind[kind].groups) {
      const label=/^\s*[=+@-]/.test(g.label)?"'"+g.label:g.label;
      list.push([data.start,data.end,kinds[kind],label,g.rows.length,...['distance','minutes','ascent'].map(k=>{
        const v=g.stats[k].value;
        return valid(v)?Number(v.toFixed(2)):'';
      }),g.rows[0].date]);
    }
    return list.map(r=>r.map(v=>'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\r\n');
  }
  function render(root,state,api) {
    const base=api.reportActivities?.()||state.activities||[], today=api.today;
    let end=today,days=365,kind='',active,group,data,request,key='distance',page=0;
    root.innerHTML='<div class="cy-page eq-page"><header class="cy-top"><div><h2>Equipment</h2><p data-eq-period></p></div>'+
      '<div class="cy-filters"><label>Period<select data-eq-days>'+[28,84,180,365].map(d=>'<option value="'+d+'"'+(d===days?' selected':'')+'>'+d+' days</option>').join('')+
      '</select></label><label>Through<input type="date" min="0003-01-01" value="'+today+'" max="'+today+'" data-eq-end></label></div></header>'+
      '<p class="cy-notice" role="status"></p><div data-eq-body></div></div>';
    const shell=root.firstElementChild, find=s=>shell.querySelector(s), body=find('[data-eq-body]'),notice=find('.cy-notice');
    function history() {
      find('[data-eq-history]').innerHTML=rideList(group,page);
    }
    function details() {
      page=0;
      const target=find('[data-eq-details]');
      target.innerHTML=panel(group,data,key);
      globalThis.SwitchbackCharts?.bind(target);
      history();
    }
    function draw() {
      if(!data.rides.length) {
        body.innerHTML='<section class="cy-card"><h3>No recorded cycling activities</h3><p>Try a longer period or another end date.</p></section>';
        return;
      }
      const shown=kind||Object.keys(kinds).find(k=>data.byKind[k].named)||'gear';
      const {groups,assigned}=data.byKind[shown];
      group=groups.find(g=>g.id===active)||groups[0];
      const choices=Object.keys(kinds).map(k=>{
        const bucket=data.byKind[k];
        return '<button type="button" class="cy-card cy-stat" aria-pressed="'+(k===shown)+'" data-eq-kind="'+k+'"><span>'+kinds[k]+'</span>'+
          '<strong>'+number(bucket.named)+'</strong><small>'+number(bucket.assigned)+' of '+rideCount(data.rides.length)+'</small></button>';
      });
      body.innerHTML='<div class="eq-kinds">'+choices.join('')+'</div>'+
        '<section class="cy-card"><header class="cy-top"><div><h3>'+kinds[shown]+'</h3><p>Grouped by name · Choose a row to see its rides.</p></div>'+
        '<button type="button" class="button" data-eq-download="'+shown+'">Export CSV</button></header>'+
        groups.map((g,i)=>'<button type="button" data-eq-index="'+i+'" data-eq-group="'+shown+'" aria-pressed="'+(g===group)+'" class="eq-item">'+
          '<span><b>'+esc(g.label)+'</b><small>'+rideCount(g.rows.length)+' · Last used '+date(g.rows[0].date)+'</small></span>'+
          ['distance','minutes','ascent'].map(k=>'<span><small>'+metrics[k]+'</small><b>'+format(k,g.stats[k].value)+'</b></span>').join('')+'</button>').join('')+
        (assigned<data.rides.length?'<p>'+(shown==='gear'&&api.canEdit?.()?'Open a ride and choose Edit activity to assign a bike in Gear.':'Unassigned rides have no recorded equipment name in this group.')+'</p>':'')+
        '</section><div data-eq-details></div>';
      details();
    }
    function update(rows) {
      const edited=globalThis.RideLogs?.applyMetadata?.(rows,state.settings)||rows;
      data=report(edited,end,days);
      find('[data-eq-period]').textContent=rideCount(data.rides.length)+' · '+range(data.start,data.end);
      draw();
    }
    async function refresh() {
      request?.abort();
      const controller=request=new AbortController();
      notice.textContent='';
      update(base);
      if(!api.activitySummaries||!globalThis.RideTelemetry?.mergeActivities) return;
      notice.textContent='Loading connected rides…';
      try {
        const result=await api.activitySummaries(data.start,end,controller.signal);
        if(controller.signal.aborted||!shell.isConnected) return;
        notice.textContent=['partial','unavailable'].includes(result.status)?'Some connected rides could not be loaded.':'';
        if(result.activities?.length) update(globalThis.RideTelemetry.mergeActivities(base,result.activities));
      } catch {
        if(!controller.signal.aborted&&shell.isConnected) notice.textContent='Connected recordings are unavailable. Showing saved rides.';
      }
    }
    shell.onchange=e=>{
      const el=e.target;
      if(el.hasAttribute('data-eq-measure')) {
        key=el.value;
        const target=find('[data-eq-chart]');
        target.innerHTML=chart(group,data,key);
        globalThis.SwitchbackCharts?.bind(target);
        return;
      }
      if(el.hasAttribute('data-eq-days')) days=Number(el.value);
      else if(el.hasAttribute('data-eq-end')) {
        if(!el.validity.valid||!el.value||el.value>today||el.value.length!==10){el.value=end;return;}
        end=el.value;
      } else return;
      refresh();
    };
    shell.onclick=e=>{
      const b=e.target.closest('button');
      if(!b) return;
      const action=b.dataset;
      if(action.eqKind) {
        kind=action.eqKind;active=undefined;draw();
        find('[data-eq-kind="'+kind+'"]').focus({preventScroll:true});
      } else if(action.eqGroup) {
        kind=action.eqGroup;
        group=data.byKind[kind].groups[Number(action.eqIndex)];active=group.id;
        shell.querySelectorAll('[data-eq-index]').forEach(el=>el.setAttribute('aria-pressed',String(el===b)));
        details();
        find('[data-eq-details]').scrollIntoView({block:'nearest'});
      } else if(action.eqPage) {
        page+=Number(action.eqPage);history();
        const section=find('[data-eq-history]');
        section.scrollIntoView({block:'start'});
        section.querySelector('button').focus({preventScroll:true});
      } else if(action.eqRide!==undefined) {
        const row=group.rows[Number(action.eqRide)];
        if(row) api.openActivity(row.id,row);
      } else if(action.eqDownload) {
        const a=document.createElement('a');
        const url=URL.createObjectURL(new Blob([csv(data,action.eqDownload)],{type:'text/csv;charset=utf-8'}));
        a.href=url;a.download='equipment-'+action.eqDownload+'-'+data.end+'.csv';a.click();
        setTimeout(()=>URL.revokeObjectURL(url),1000);
      }
    };
    refresh();
  }
  return {render,report,usage,csv};
});
