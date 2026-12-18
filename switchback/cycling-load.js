/* Rolling weekly sums and a four-week reference use recorded cycling only.
   Source-reported Garmin status and load metrics remain separate. */
(function(root, factory) {
  if(typeof module==='object' && module.exports) module.exports=factory(require('./performance'),require('./adaptive'));
  else root.RideCyclingLoad=factory(root.RidePerformance,root.RideAdaptive);
})(globalThis,function(P,A) {
  'use strict';
  const loads={garminLoad:'Garmin exercise load',tss:'Training stress (TSS)'};
  const valid=v=>Number.isFinite(v)&&v>=0;
  const num=(v,d=0)=>valid(v)?v.toLocaleString('en-US',{maximumFractionDigits:d}):'—';
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const fmt=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
  const date=d=>fmt.format(P.stamp(d));
  const dayOK=d=>typeof d==='string'&&/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(P.stamp(d))&&P.offset(d,0)===d;
  const mean=values=>values.length?values.reduce((a,b)=>a+b,0)/values.length:null;
  const estimated=r=>/estimat|reconstruct/i.test(r.tssSource||'');
  function benefitName(value) {
    if(typeof value!=='string'||!value.trim()||value==='UNKNOWN') return '';
    return value.trim().toLowerCase().replaceAll('_',' ').replace(/^./,c=>c.toUpperCase()).replace(/vo2/g,'VO₂');
  }

  function report({activities=[],wellness=[],end,days=28,key,ftp}) {
    const start=P.offset(end,1-days),since=P.offset(start,-27),month=P.offset(end,-27);
    const health=new Map(wellness.filter(w=>w.date>=since&&w.date<=end&&dayOK(w.date)).map(w=>[w.date,w]));
    const first={};
    const seen=[];
    for(const row of activities) {
      if(row.date>end || !P.isCycling(row) || !dayOK(row.date)) continue;
      const ride=A.withPowerLoad(row,ftp);
      for(const k of Object.keys(loads)) {
        if(valid(ride[k])&&(!first[k]||first[k]>ride.date)) first[k]=ride.date;
      }
      if(row.date>=since) seen.push(ride);
    }
    const rides=seen.filter(r=>r.date>=month).sort((a,b)=>b.date.localeCompare(a.date)||String(b.startLocal||'').localeCompare(String(a.startLocal||'')));
    // Keep one unit for an entire series, even when a source misses rides.
    if (!Object.hasOwn(loads,key)) {
      const count=k=>rides.filter(r=>valid(r[k])).length;
      key=count('garminLoad')>=count('tss')&&first.garminLoad?'garminLoad':'tss';
    }
    const bins=Array.from({length:days+27},(_,i)=>{
      const d=P.offset(since,i);
      return {date:d,health:health.get(d)||{},sum:0,count:0,gaps:0,estimates:0};
    });
    for (const r of seen) {
      const bin=bins[(P.stamp(r.date)-P.stamp(since))/P.dayMs];
      if(valid(r[key])) {
        bin.sum+=r[key];bin.count++;
        if(key==='tss'&&estimated(r)) bin.estimates++;
      } else bin.gaps++;
    }
    function windowAt(index,n) {
      const firstIndex=index+1-n;
      const block=bins.slice(firstIndex,index+1);
      const total=field=>block.reduce((sum,b)=>sum+b[field],0);
      const covered=Boolean(first[key]&&first[key]<=block[0].date);
      const count=total('count'),gaps=total('gaps');
      return {count,gaps,estimates:total('estimates'),covered,
        sum:count||covered&&!gaps?total('sum'):null,complete:covered&&!gaps};
    }
    const points=bins.slice(27).map((bin,i)=>{
      const j=i+27,week=windowAt(j,7),four=windowAt(j,28);
      const avg=four.complete?four.sum/4:null;
      const hrv=bins.slice(j-6,j+1).map(d=>d.health.hrv).filter(P.positive);
      return {date:bin.date,week,four,avg,weekly:week.complete?week.sum:null,
        ratio:avg>0?week.sum/avg:null,overnight:P.positive(bin.health.hrv)?bin.health.hrv:null,
        hrv:mean(hrv),nights:hrv.length,health:bin.health};
    });
    const groups=new Map();
    rides.forEach((r,i)=>{
      const label=benefitName(r.trainingEffectLabel)||'Unclassified';
      if(!groups.has(label)) groups.set(label,{label,indices:[],sum:0,count:0});
      const g=groups.get(label);
      g.indices.push(i);
      if(valid(r[key])) {g.sum+=r[key];g.count++;}
    });
    const benefits=[...groups.values()].sort((a,b)=>b.sum-a.sum||b.count-a.count);
    return {key,start,end,month,points,latest:points.at(-1),previous:windowAt(bins.length-8,7),benefits,rides};
  }

  const series={
    load:{title:'Weekly cycling load',fields:[['weekly','7-day total'],['avg','28-day weekly average']]},
    ratio:{title:'Cycling load ratio',fields:[['ratio','7 days ÷ weekly average']],digits:2},
    hrv:{title:'Overnight HRV',fields:[['overnight','Overnight (ms)'],['hrv','7-night average (ms)']],digits:1}
  };
  function plot(data,metric) {
    const {fields,digits=0,title}=series[metric];
    const values=data.points.flatMap(p=>fields.map(([key])=>p[key])).filter(valid);
    if(!values.length) {
      return '<p class="cl-empty">'+(metric==='hrv'?'No overnight HRV readings for this period.':
        metric==='ratio'?'The ratio needs a full 28 days of history with a positive average and load for every recorded ride.':
        'Weekly totals need at least seven days of history and a load value for every ride in the week.')+'</p>';
    }
    const top=Math.max(...values,1)*1.05;
    const x=i=>700*i/(data.points.length-1),y=v=>160*(1-v/top);
    const points=[];
    let paths='';
    fields.forEach(([key,name],s)=>{
      let path='',dots='',active=false;
      data.points.forEach((p,i)=>{
        const value=p[key];
        if(!valid(value)){active=false;return;}
        const X=+x(i).toFixed(2),Y=+y(value).toFixed(2);
        path+=(active?' L':'M')+X+' '+Y;active=true;
        const suffix=key==='hrv'?' ('+p.nights+'/7 nights)':key==='weekly'&&p.week.estimates?' (includes estimates)':'';
        points.push({x:X,y:Y,label:(!s||!valid(p[fields[0][0]])?date(p.date)+' · ':'')+name+' '+num(value,digits)+suffix});
        if(!valid(data.points[i-1]?.[key])&&!valid(data.points[i+1]?.[key])) dots+='<circle cx="'+X+'" cy="'+Y+'" r="4"/>';
      });
      paths+='<g class="cl-series-'+s+'"><path d="'+path+'" stroke="currentColor" fill="none" stroke-width="2.3" vector-effect="non-scaling-stroke"/>'+dots+'</g>';
    });
    const reference=metric==='ratio'?'<path d="M0 '+y(1)+' H700" stroke="var(--muted)" stroke-dasharray="5 4" vector-effect="non-scaling-stroke"/>':'';
    return '<div class="cy-legend cl-legend">'+fields.map(([,label])=>'<span>'+label+'</span>').join('')+'</div>'+
      '<div class="cl-grid"><div class="cl-axis">'+[top,top/2,0].map(n=>'<span>'+num(n,digits)+'</span>').join('')+'</div>'+
      '<svg data-inspect data-top="0" data-bottom="160" aria-label="'+title+'" role="img" preserveAspectRatio="none" viewBox="0 0 700 160" data-points="'+esc(JSON.stringify(points))+'">'+reference+paths+'</svg></div>'+
      '<div class="cl-dates"><span>'+date(data.start)+'</span><span>'+date(data.end)+'</span></div></div>';
  }

  function summaries({latest,previous,key}) {
    const {week,four,avg,ratio,hrv,nights}=latest;
    const change=week.complete&&previous.complete?week.sum-previous.sum:null;
    const unit=key==='tss'?' TSS':' pts';
    const show=n=>valid(n)?num(n,1)+unit:'—';
    const compare=change===null?'Previous week incomplete':Math.abs(change)<.05?'Same as prior week':
      (change>0?'+':'−')+num(Math.abs(change),1)+' vs prior week';
    const cards=[
      ['7-day total',show(week.sum),week.complete?compare:week.gaps?'Partial · '+week.count+' of '+(week.count+week.gaps)+' rides':'Less than 7 days of history'],
      ['Weekly average',show(avg),four.complete?'Last 28 days':four.gaps?'Missing ride loads':'Requires 28 days of history'],
      ['Load ratio',valid(ratio)?num(ratio,2)+'×':'—',avg===0?'No load in the last 28 days':'7 days ÷ weekly average'],
      ['Overnight HRV',valid(hrv)?num(hrv,1)+' ms':'—',nights+' of 7 nights recorded']
    ];
    return '<div class="cy-highlights">'+cards.map(([label,value,note])=>'<div class="cy-card cy-stat"><span>'+label+'</span><strong>'+value+'</strong><small>'+note+'</small></div>').join('')+'</div>';
  }

  function garminSummary(data) {
    const latest=data.points.slice(-7).reverse();
    const rows=[];
    function add(label,field,reading) {
      const found=latest.find(p=>valid(p.health[field])||field==='hrvStatus'&&benefitName(p.health[field]));
      if(!found) return;
      const [main,detail]=reading(found.health);
      rows.push('<div><dt>'+label+'</dt><dd>'+esc(main)+'</dd><small>'+esc([date(found.date),detail].filter(Boolean).join(' · '))+'</small></div>');
    }
    add('HRV status','hrvStatus',w=>[benefitName(w.hrvStatus),valid(w.hrvBalancedLow)&&valid(w.hrvBalancedHigh)?num(w.hrvBalancedLow)+'–'+num(w.hrvBalancedHigh)+' ms baseline':'']);
    add('Weekly HRV','hrvWeeklyAvg',w=>[num(w.hrvWeeklyAvg,1)+' ms',valid(w.hrv5MinHigh)?num(w.hrv5MinHigh)+' ms 5-min high':'']);
    add('Body Battery','bodyBattery',w=>[num(w.bodyBattery),[valid(w.bodyBatteryCharged)?'+'+num(w.bodyBatteryCharged)+' charged':'',valid(w.bodyBatteryDrained)?'−'+num(w.bodyBatteryDrained)+' drained':''].filter(Boolean).join(' · ')]);
    add('Sleep score','sleepScore',w=>[num(w.sleepScore),valid(w.sleepMinutes)?Math.floor(w.sleepMinutes/60)+'h '+Math.floor(w.sleepMinutes%60)+'m':'']);
    add('Average stress','stressAvg',w=>[num(w.stressAvg)]);
    return rows.length?'<section class="cy-card"><header class="cy-top"><h3>Garmin recovery</h3><a class="cy-link" data-nav="health" href="#health">Health trends</a></header>'+
      '<p>Latest Garmin readings from the last seven days.</p><dl class="cl-recovery">'+rows.join('')+'</dl></section>':'';
  }

  function effects(data) {
    const {rides,benefits,key,latest}=data;
    if(!rides.length) return '<section class="cy-card"><h3>Training effect</h3><p>No cycling activities recorded in the last 28 days.</p></section>';
    const total=latest.four.sum;
    const effect=(r,k)=>valid(r[k])&&r[k]<=5?num(r[k],1):'—';
    const score=r=>num(r[key],1)+(key==='tss'&&valid(r.tss)&&estimated(r)?' est.':'');
    function rideLine(index) {
      const r=rides[index];
      return '<div class="cl-event"><div><button class="cy-link" type="button" data-cl-ride="'+index+'">'+esc(r.title||'Ride')+'</button><small>'+
        esc([date(r.date),r.aerobicBenefit,r.anaerobicBenefit].filter(Boolean).join(' · '))+'</small></div>'+
        '<div><b>'+score(r)+'</b><small>Aerobic '+effect(r,'trainingEffect')+' · Anaerobic '+effect(r,'anaerobicEffect')+'</small></div></div>';
    }
    return '<section class="cy-card"><header class="cy-top"><h3>Training effect by primary benefit</h3><small>'+date(data.month)+' – '+date(data.end)+'</small></header>'+
      '<p>'+loads[key]+' grouped by the primary benefit on each recording. Expand a group to see the aerobic and anaerobic scores for each ride.</p>'+
      benefits.map(g=>{
        const share=total>0&&g.count?g.sum/total*100:null;
        const count=g.indices.length;
        return '<details class="cl-group"'+(benefits.length===1?' open':'')+'><summary><span>'+esc(g.label)+'<small>'+count+(count===1?' ride':' rides')+
          (count>g.count?' · '+(count-g.count)+' missing load':'')+'</small></span>'+
          '<span class="cl-track"><i style="width:'+(share||0)+'%"></i></span>'+
          '<span>'+num(g.count?g.sum:null,1)+'<small>'+(share===null?'—':num(share,1)+'%')+'</small></span></summary>'+
          g.indices.map(rideLine).join('')+'</details>';
      }).join('')+'</section>';
  }

  function explanation(data,metric) {
    if(metric==='hrv') return 'Each average uses available overnight measurements over seven nights. A device may calculate its own weekly value differently.';
    const {count,gaps,estimates}=data.latest.four;
    const all=count+gaps;
    const coverage=all?count+' of '+all+' rides have load in the last 28 days. ':'No rides recorded in the last 28 days. ';
    return coverage+(estimates?estimates+(estimates===1?' score is':' scores are')+' estimated. ':'')+
      'Switchback compares a 7-day cycling total with the last 28 days divided by four. Empty dates count as rest. Gaps mark short histories or rides without load. '+
      (metric==='ratio'?'The dashed line marks equal load. A zero average leaves the ratio blank. ':'')+
      'Garmin’s own training status and load ratio use a different calculation.';
  }

  // These user-entered fields are never passed to report() or the training engine.
  const groups=[
    ['Training status and load',[
      ['status','Training status',['Productive','Maintaining','Recovery','Peaking','Unproductive','Overreaching','Strained','Detraining','No status']],
      ['acute','Acute load',100000],['chronic','Chronic load',100000],['ratio','Load ratio',100]
    ]],
    ['Load focus · 4 weeks',[
      ['focus','Load focus',['Balanced','Low aerobic shortage','High aerobic shortage','Anaerobic shortage','Low aerobic focus','High aerobic focus','Anaerobic focus']],
      ['lowAerobic','Low aerobic',100000],['highAerobic','High aerobic',100000],['anaerobic','Anaerobic',100000]
    ]],
    ['Cycling ability · 0–100',[
      ['aerobicEndurance','Aerobic endurance',100],['aerobicCapacity','Aerobic capacity',100],['anaerobicCapacity','Anaerobic capacity',100]
    ]]
  ];
  const manualFields=groups.flatMap(([,fields])=>fields);
  function readingFor(day,values,today) {
    if(!dayOK(day)||day>today) throw Error('Choose a valid date through today.');
    const row={date:day};
    for(const [key,label,limit] of manualFields) {
      const raw=String(values[key]??'').trim();
      if(!raw) continue;
      if(Array.isArray(limit)) {
        if(raw.length>64||/[\x00-\x1f\x7f]/.test(raw)) throw Error('Use up to 64 characters for '+label.toLowerCase()+'.');
        row[key]=raw;
      } else {
        const value=Number(raw);
        if(!valid(value)||value>limit) throw Error('Enter '+label.toLowerCase()+' between 0 and '+limit+'.');
        row[key]=value;
      }
    }
    if(Object.keys(row).length===1) throw Error('Enter at least one Garmin reading.');
    return row;
  }

  function manualLabel(row) {
    if(!row) return 'Manual entry · Optional';
    const details=manualFields.filter(([k])=>row[k]!=null).map(([k,name])=>k==='status'||k==='focus'?row[k]:name+' '+row[k]);
    return [row.date,...details.slice(0,4)].join(' · ');
  }
  function editorMarkup(today,editable) {
    const field=([k,name,limit])=>{
      const choices=Array.isArray(limit);
      return '<label>'+name+'<input name="'+k+'" '+(choices?'maxlength="64" list="cl-'+k+'"':'type="number" step="any" min="0" max="'+limit+'"')+'>'+
        (choices?'<datalist id="cl-'+k+'">'+limit.map(value=>'<option value="'+esc(value)+'"></option>').join('')+'</datalist>':'')+'</label>';
    };
    return '<details class="cy-card cl-manual"><summary>Garmin readings · Manual<small data-cl-latest></small></summary>'+
      '<p>Optional. Copy any values shown in Garmin Connect for one date. Switchback keeps your entries separate from its automatic reports and training calculations.</p>'+
      '<form autocomplete="off"><div class="cl-manual-grid"><label>Reading date<input type="date" name="date" max="'+esc(today)+'" required></label>'+
      '<label>Saved dates<select data-cl-history></select></label></div>'+
      groups.map(([title,fields])=>'<fieldset'+(editable?'':' disabled')+'><legend>'+title+'</legend><div class="cl-manual-grid">'+fields.map(field).join('')+'</div></fieldset>').join('')+
      '<p role="status" data-cl-message></p>'+
      (editable?'<div class="cl-actions"><button type="button" class="button danger" data-cl-clear>Remove reading</button><button type="submit" class="button primary" data-cl-save></button></div>'+
       '<div class="cl-actions" data-cl-confirm hidden><span></span><button type="button" class="button" data-cl-cancel>Cancel</button>'+
       '<button type="button" class="button danger" data-cl-remove>Confirm removal</button></div>':'')+'</form></details>';
  }
  function manualReadings(mount,state,api) {
    const editable=Boolean(api.saveGarminReading)&&api.canEdit?.()!==false;
    const readings=new Map((state.settings?.garminReadings||[]).filter(r=>dayOK(r?.date)&&r.date<=api.today).map(r=>[r.date,r]));
    if(!editable&&!readings.size) return;
    mount.hidden=false;
    mount.innerHTML=editorMarkup(api.today,editable);
    const find=s=>mount.querySelector(s),form=find('form'),inputs=form.elements;
    const history=find('[data-cl-history]'),msg=find('[data-cl-message]'),confirm=find('[data-cl-confirm]');
    const save=find('[data-cl-save]'),clear=find('[data-cl-clear]');
    let day;
    function dates() {
      const saved=[...readings.keys()].sort().reverse();
      find('[data-cl-latest]').textContent=manualLabel(readings.get(saved[0]));
      history.innerHTML='<option value="">'+(editable?'Today':'Choose a date')+'</option>'+saved.map(d=>'<option>'+d+'</option>').join('');
      history.disabled=!saved.length;
      return saved;
    }
    function toggle(ask) {
      confirm.hidden=!ask;
      find('.cl-actions').hidden=ask;
      if(ask) {
        find('[data-cl-confirm] span').textContent='Remove the manual Garmin reading for '+day+'?';
        find('[data-cl-cancel]').focus();
      }
    }
    function select(d) {
      day=d;
      const row=readings.get(d);
      inputs.date.value=d;
      history.value=row?d:'';
      msg.textContent='';
      for(const [k] of manualFields) inputs[k].value=row?.[k]??'';
      if(editable) {
        toggle(false);
        save.textContent=row?'Update reading':'Save reading';
        clear.hidden=!row;
      } else if(!row) msg.textContent='No saved reading for this date.';
    }
    history.onchange=()=>select(history.value||api.today);
    inputs.date.onchange=()=>{
      const d=inputs.date.value;
      if(dayOK(d)&&d<=api.today&&d!==day) select(d);
      else if(editable) toggle(false);
    };
    const saved=dates();
    select(editable?api.today:saved[0]);
    form.onsubmit=e=>{e.preventDefault();};
    if(!editable) return;
    function commit(remove) {
      if(inputs.date.value!==day) {msg.textContent='Choose a valid reading date.';return;}
      try {
        const row=remove?null:readingFor(day,Object.fromEntries(manualFields.map(([k])=>[k,inputs[k].value])),api.today);
        if(!api.saveGarminReading(day,row)) {msg.textContent='Could not save the change. Check your entries and try again.';return;}
        if(remove) readings.delete(day); else readings.set(day,row);
        dates();select(day);
        msg.textContent=(remove?'Removed':'Saved')+' the manual reading for '+day+'.';
        save.focus({preventScroll:true});
      } catch(error) {msg.textContent=error.message;}
    }
    form.onsubmit=e=>{e.preventDefault();if(confirm.hidden) commit(false);};
    clear.onclick=()=>toggle(true);
    find('[data-cl-cancel]').onclick=()=>{toggle(false);clear.focus();};
    find('[data-cl-remove]').onclick=()=>{if(!confirm.hidden&&readings.has(day)) commit(true);};
  }

  function render(root,state,api) {
    let end=api.today,days=28,key='',metric='load',request,data;
    const base=state.activities||[],wellness=api.reportWellness?.()||state.wellness||[];
    root.innerHTML='<div class="cy-page cl-page"><header class="cy-top"><div><h2>Training load</h2><p>Switchback · Recorded cycling</p></div>'+
      '<div class="cy-filters"><label>Load source<select data-cl-source>'+Object.entries(loads).map(([k,label])=>'<option value="'+k+'">'+label+'</option>').join('')+'</select></label>'+
      '<label>History<select data-cl-days>'+[28,56,84,168].map(n=>'<option value="'+n+'">'+n+' days</option>').join('')+'</select></label>'+
      '<label>Through<input type="date" data-cl-end min="0003-01-01" max="'+end+'" value="'+end+'"></label></div></header>'+
      '<p class="cy-notice" role="status"></p><div data-cl-summary></div>'+
      '<section class="cy-card cy-chart"><header class="cy-top"><h3 data-cl-title></h3>'+
      '<select data-cl-trend aria-label="Trend">'+Object.entries(series).map(([k,m])=>'<option value="'+k+'">'+m.title+'</option>').join('')+
      '</select></header><div data-cl-plot></div><p data-cl-note></p></section><div class="cl-breakdown"></div><div data-cl-manual hidden></div></div>';
    const shell=root.firstElementChild,find=s=>shell.querySelector(s),notice=find('.cy-notice');
    manualReadings(find('[data-cl-manual]'),state,api);
    let rows=base;
    function chart() {
      const target=find('[data-cl-plot]');
      find('[data-cl-title]').textContent=metric==='hrv'?'Recovery history':loads[data.key];
      target.innerHTML=plot(data,metric);
      find('[data-cl-note]').textContent=explanation(data,metric);
      globalThis.SwitchbackCharts?.bind(target);
    }
    function draw() {
      data=report({activities:rows,wellness,end,days,key,ftp:state.settings?.ftp});
      find('[data-cl-source]').value=data.key;
      find('[data-cl-summary]').innerHTML=summaries(data);
      find('.cl-breakdown').innerHTML=garminSummary(data)+effects(data);
      chart();
    }
    async function refresh() {
      request?.abort();
      const controller=request=new AbortController();
      rows=base;
      notice.textContent='';
      draw();
      if(!api.activitySummaries||!globalThis.RideTelemetry?.mergeActivities) return;
      notice.textContent='Loading connected rides…';
      try {
        const result=await api.activitySummaries(P.offset(end,-days-26),end,controller.signal);
        if(controller.signal.aborted||!shell.isConnected) return;
        if(result.status==='unavailable') throw Error('Unavailable');
        notice.textContent=result.status==='partial'?'Some rides could not be loaded. Totals use available recordings.':'';
        if(result.activities?.length) {
          const merged=globalThis.RideTelemetry.mergeActivities(base,result.activities);
          rows=globalThis.RideLogs?.applyMetadata?.(merged,state.settings)||merged;
          draw();
        }
      } catch {
        if(!controller.signal.aborted&&shell.isConnected) notice.textContent='Connected rides could not be loaded. Showing saved rides.';
      }
    }
    find('[data-cl-source]').onchange=e=>{key=e.target.value;draw();};
    find('[data-cl-trend]').onchange=e=>{metric=e.target.value;chart();};
    find('[data-cl-days]').onchange=e=>{days=Number(e.target.value);refresh();};
    find('[data-cl-end]').onchange=e=>{
      const d=e.target.value;
      if(!e.target.validity.valid||!dayOK(d)||d>api.today) {e.target.value=end;return;}
      end=d;refresh();
    };
    shell.onclick=e=>{
      const target=e.target.closest('[data-cl-ride]');
      if(!target) return;
      const ride=data.rides[Number(target.dataset.clRide)];
      if(ride) api.openActivity(ride.id,ride);
    };
    refresh();
  }

  return {report,render,plot,garminSummary,effects,manualReadings,readingFor};
});
