/* Read-only comparison of recorded rides. Only named scalar readings enter the
   browser's comparison and CSV. Streams and GPS require the ride detail view. */
(function(root,build) {
  if(typeof module==='object' && module.exports) module.exports=build(require('./performance'),require('./training-totals'));
  else root.CyclingData=build(root.RidePerformance,root.TrainingTotals);
})(globalThis,function(P,T){
  'use strict';
  const valid=Number.isFinite;
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const dateFmt=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
  const date=d=>dateFmt.format(P.stamp(d));
  const number=new Intl.NumberFormat('en-US',{maximumFractionDigits:2});
  const definitions=[];
  function add(group,key,name,unit='',read=r=>r[key]) {
    definitions.push({group,key,name,unit,read});
  }
  function family(group,unit,keys,convert=v=>v){
    for(const [key,name] of Object.entries(keys)) add(group,key,name,unit,r=>valid(r[key])?convert(r[key]):null);
  }
  const duration=r=>r.movingSeconds>0?r.movingSeconds/60:r.movingMinutes>0?r.movingMinutes:r.minutes;
  const mph=v=>v*3.6/1.609344,feet=v=>v/.3048,fahrenheit=v=>v*1.8+32;
  const ratio=(a,b)=>valid(a)&&b>0?a/b:null;
  add('Ride','minutes','Moving time','min',duration);
  add('Ride','km','Distance','mi',r=>valid(r.km)?r.km/1.609344:null);
  add('Ride','speed','Average speed','mph',r=>valid(r.speed)?mph(r.speed):valid(r.km)&&duration(r)>0?r.km*60/duration(r)/1.609344:null);
  family('Ride','mph',{maxSpeed:'Max speed',targetAverageSpeed:'Target speed'},mph);
  family('Ride','s',{elapsedSeconds:'Elapsed time',timerSeconds:'Timer',recordingSeconds:'Recording time',warmupSeconds:'Warmup',cooldownSeconds:'Cooldown',coastingSeconds:'Coasting',shortestLapSeconds:'Shortest lap',targetDuration:'Target duration'});
  family('Ride','mi',{targetDistance:'Target distance'},v=>v/1609.344);
  family('Ride','',{lapCount:'Laps',frontShifts:'Front shifts',rearShifts:'Rear shifts'});
  family('Ride','%',{directWorkoutComplianceScore:'Workout compliance',avgEbikeAssistLevelPercent:'Average e-bike assist',eBikeBatteryUsage:'E-bike battery used',eBikeBatteryRemaining:'E-bike battery remaining'});
  add('Power','avgPower','Average power','W',r=>r.avgPower??r.avgWatts);
  family('Power','W',{np:'Normalized power',maxPower:'Max power',minPower:'Min power',ftp:'Ride FTP',maxFtp:'Max FTP',eftp:'Rolling eFTP',eftpDelta:'Change in rolling eFTP',rideEftp:'Ride eFTP',criticalPower:'Rolling critical power',rideCriticalPower:'Ride critical power',modeledMaxPower:'Rolling modeled max',rideMaxPower:'Ride modeled max',eftpEffortPower:'eFTP effort power'});
  family('Power','s',{eftpEffortSeconds:'eFTP effort duration'});
  family('Power','kg',{weightKg:'Rider weight'});
  add('Power','powerKg','Average W/kg','W/kg',r=>ratio(r.avgPower??r.avgWatts,r.weightKg));
  add('Power','npKg','Normalized W/kg','W/kg',r=>ratio(r.np,r.weightKg));
  family('Power','kJ',{workKj:'Mechanical work',workAboveFtpKj:'Work above FTP'});
  family('Power','kJ',{wPrime:'W′',rollingWPrime:'Rolling W′',rideWPrime:'Ride W′',maxWbalDepletion:'Peak W′ depletion'},v=>v/1000);
  add('Training','tss','Training load','TSS');
  add('Training','intensity','Intensity','% FTP',r=>100*(r.intensityFactor??r.ifactor??ratio(r.np,r.ftp)??NaN));
  add('Training','efficiency','Efficiency factor','W/bpm',r=>r.efficiency??ratio(r.np,r.avgHR));
  add('Training','variability','Variability index','',r=>r.variability??ratio(r.np,r.avgPower??r.avgWatts));
  family('Training','',{garminLoad:'Garmin exercise load',trainingEffect:'Aerobic training effect',anaerobicEffect:'Anaerobic training effect',trainingLoadPeak:'Peak training load',rpe:'Perceived effort',sessionRPE:'Session RPE load',trimp:'TRIMP',strainScore:'Strain score',loadFromHR:'HR load',loadFromPower:'Power load',ctl:'Fitness (CTL)',atl:'Fatigue (ATL)',polarizationIndex:'Polarization index',bodyBatteryChange:'Body Battery change'});
  family('Training','min',{moderateMinutes:'Moderate intensity',vigorousMinutes:'Vigorous intensity'});
  family('Training','%',{beginPotentialStamina:'Starting potential stamina',endPotentialStamina:'Ending potential stamina',minAvailableStamina:'Minimum available stamina',decoupling:'Decoupling'});
  family('Heart & breathing','bpm',{avgHR:'Average heart rate',maxHR:'Max heart rate',minHR:'Min heart rate',thresholdHR:'Threshold HR',restingHR:'Resting HR',athleteMaxHR:'Rider max HR',hrr:'HR recovery drop',recoveryHeartRate:'Recovery heart rate'});
  family('Heart & breathing','s',{hrrSeconds:'Recovery duration'});
  family('Heart & breathing','br/min',{avgRespirationRate:'Average breathing rate',maxRespirationRate:'Max breathing rate',minRespirationRate:'Min breathing rate'});
  family('Heart & breathing','ml/kg/min',{vo2:'Cycling VO₂ max'});
  family('Heart & breathing','%',{avgSmo2:'Average muscle oxygen'});
  add('Heart & breathing','powerHR','Power / HR','W/bpm',r=>r.powerHR??ratio(r.avgPower??r.avgWatts,r.avgHR));
  family('Heart & breathing','W/bpm',{powerHRZ2:'Zone 2 power / HR'});
  family('Heart & breathing','min',{powerHRZ2Minutes:'Zone 2 samples'});
  family('Pedaling','rpm',{cadence:'Average cadence',maxCadence:'Max cadence',cadenceZ2:'Zone 2 cadence',avgStandingCadence:'Standing cadence',avgSeatedCadence:'Seated cadence',maxStandingCadence:'Max standing cadence',maxSeatedCadence:'Max seated cadence'});
  family('Pedaling','W',{avgSeatedPower:'Seated power',avgStandingPower:'Standing power',maxSeatedPower:'Max seated power',maxStandingPower:'Max standing power'});
  family('Pedaling','N',{avgForce:'Average force',maxForce:'Max force',normalizedForce:'Normalized force'});
  family('Pedaling','s',{standingSeconds:'Standing time',seatedSeconds:'Seated time'});
  family('Pedaling','',{standingCount:'Standing efforts'});
  family('Pedaling','%',{avgLeftBalance:'Left pedal balance'});
  family('Pedaling','mm',{crankLength:'Crank length'});
  for(const side of ['left','right']){
    add('Pedaling',side+'PlatformCenterOffset','Platform center offset · '+side,'mm');
    add('Pedaling',side+'TorqueEffectiveness','Torque effectiveness · '+side,'%');
    add('Pedaling',side+'PedalSmoothness','Pedal smoothness · '+side,'%');
    for(const peak of ['','Peak']) for(const [suffix,name] of Object.entries({Start:'start',End:'end',ArcLength:'arc length',ArcCenter:'arc center'})) {
      add('Pedaling',side+'PowerPhase'+peak+suffix,(peak?'Peak power phase ':'Power phase ')+name+' · '+side,'°');
    }
  }
  family('Terrain','ft',{ascent:'Climbing',descent:'Descent',minAltitude:'Lowest elevation',avgAltitude:'Average elevation',maxAltitude:'Highest elevation'},feet);
  family('Terrain','m/s',{avgVerticalSpeed:'Average vertical speed',maxVerticalSpeed:'Max vertical speed'});
  family('Terrain','%',{avgGrade:'Average grade',maxPosGrade:'Steepest ascent',maxNegGrade:'Steepest descent',surfaceTypeUnpavedPercentage:'Unpaved surface'});
  family('Terrain','',{grit:'Grit',flow:'Flow',avgGrit:'Average grit',avgFlow:'Average flow',jumpCount:'Jumps'});
  family('Energy & hydration','kcal',{kcal:'Energy burned',activeKcal:'Active energy',bmrKcal:'Resting energy',caloriesEstimated:'Estimated energy',caloriesConsumed:'Energy consumed'});
  family('Energy & hydration','g',{carbsUsed:'Carbohydrates used',carbsIngested:'Carbohydrates consumed'});
  family('Energy & hydration','ml',{waterEstimated:'Estimated sweat loss',waterConsumed:'Fluid consumed'});
  family('Conditions','°F',{avgTemp:'Average device temperature',minTemp:'Lowest device temperature',maxTemp:'Highest device temperature',avgCoreTemp:'Average core temperature',minCoreTemp:'Min core temperature',maxCoreTemp:'Max core temperature',weatherTemp:'Average air temperature',minWeatherTemp:'Lowest air temperature',maxWeatherTemp:'Highest air temperature',feelsLike:'Feels like'},fahrenheit);
  family('Conditions','mph',{windSpeed:'Wind speed',windGust:'Wind gust'},mph);
  family('Conditions','°',{windDirection:'Wind direction'});
  family('Conditions','%',{headwindPercent:'Headwind',tailwindPercent:'Tailwind',cloudCover:'Cloud cover'});
  for(const [type,group] of [['power','Power zones'],['hr','Heart rate zones']]) {
    for(let i=1;i<=9;i++) add(group,type+'Zone'+i,(type==='power'?'Power':'HR')+' zone '+i,'s',r=>r[type+'ZoneSeconds']?.[i]);
    if(type==='power') add(group,'sweetSpot','Sweet spot (overlapping)','s',r=>r.powerZoneSeconds?.SS);
  }
  function fieldsFor(rows) {
    const list=definitions.slice();
    for(const [key,label,unit] of [['powerPeaks','Best power','W'],['hrPeaks','Best heart rate','bpm'],['fastestSplitSeconds','Fastest split','s']]) {
      const durations=new Set();
      for(const r of rows) for(const k of Object.keys(r[key]||{})) if(/^\d{1,6}$/.test(k)&&+k>0)durations.add(+k);
      for(const n of [...durations].sort((a,b)=>a-b).slice(0,64)) {
        const span=key==='fastestSplitSeconds'?n+' m':n%60?n+' sec':P.label(n);
        list.push({group:label,key:key+n,name:label+' · '+span,unit,read:r=>r[key]?.[n]});
      }
    }
    return list.map(f=>{
      let count=0;
      const values=rows.map(row=>{
        const v=f.read(row);
        if(!valid(v))return null;
        count++;
        return v;
      });
      return {...f,count,values};
    }).filter(f=>f.count>0);
  }
  function selectRides(rows,end,days,setting='All') {
    const first=days?P.offset(end,1-days):'';
    return rows.filter(r=>P.isCycling(r)&&r.date>=first&&r.date<=end&&valid(P.stamp(r.date))&&P.offset(r.date,0)===r.date&&
      (setting==='All'||T.environment(r)===setting)).sort((a,b)=>a.date.localeCompare(b.date)||String(a.startLocal||a.startTime||'').localeCompare(String(b.startLocal||b.startTime||'')));
  }
  function withWeights(rows,wellness) {
    const weights=wellness.filter(w=>P.positive(w.weightKg) && valid(P.stamp(w.date))).sort((a,b)=>a.date.localeCompare(b.date));
    return rows.map(row=>{
      if(P.positive(row.weightKg)) return row;
      const kg=P.weightAt(weights,row.date);
      return kg?{...row,weightKg:kg,weightSource:'Weigh-in within 30 days'}:row;
    });
  }
  function startLabel(row) {
    const time=stamp=>String(stamp||'').match(/[T ](\d\d:\d\d)/)?.[1];
    const local=time(row.startLocal),utc=time(row.startTime);
    return local || (utc?utc+' UTC':'');
  }
  const metadata={date:'Date',startLocal:'Start (local)',startTime:'Start (UTC)',title:'Ride',weightSource:'Weight source',activityType:'Activity type',subtype:'Subtype',source:'Source',recordingSource:'File',gear:'Bike',deviceName:'Device',manufacturer:'Manufacturer',powerMeter:'Power meter',powerMeterBattery:'Meter battery',trainingEffectLabel:'Primary benefit',aerobicBenefit:'Aerobic benefit',anaerobicBenefit:'Anaerobic benefit',tssSource:'Training load source',hrLoadType:'HR load method',tags:'Tags',accessories:'Accessories',personalRecord:'Personal record',elevationCorrected:'Elevation corrected',trainer:'Trainer',race:'Race',commute:'Commute'};
  function attribute(row,k) {
    const v=row[k];
    if((k==='tags'||k==='accessories') && Array.isArray(v))return v.join(', ');
    if(k==='trainingEffectLabel' && typeof v==='string')return v.replaceAll('_',' ').toLowerCase();
    if(k==='source')return v || (/^garmin-/.test(row.id)?'Garmin Connect':'Imported ride');
    if (typeof v==='boolean') return v?'Yes':'No';
    return typeof v==='string'?v:'';
  }
  function csv(rows,measurements=fieldsFor(rows)) {
    const cols=Object.keys(metadata).filter(k=>rows.some(r=>attribute(r,k)));
    const quote=v=>{
      if (valid(v)) return String(+v.toFixed(5));
      const value=String(v??'').replace(/[\r\n\t]+/g,' ');
      return '"'+(/^\s*[=+@-]/.test(value)?"'":'')+value.replaceAll('"','""')+'"';
    };
    const line=r=>r.map(quote).join(',');
    return [line([...cols.map(k=>metadata[k]),...measurements.map(f=>f.name+(f.unit?' ('+f.unit+')':''))]),
      ...rows.map((r,i)=>line([...cols.map(k=>attribute(r,k)),...measurements.map(f=>f.values[i])]))].join('\r\n');
  }

  function defaults(fields,total) {
    // Prefer power and heart rate if they have enough samples to compare.
    const priority=['avgPower','avgHR','tss','km','minutes','np','ascent','speed','cadence'];
    const rank=f=>priority.includes(f.key)?priority.indexOf(f.key):priority.length;
    const usable=f=>f.count>=Math.min(total,Math.max(2,Math.ceil(total/2)));
    return [...fields].sort((a,b)=>Number(usable(b))-Number(usable(a))||rank(a)-rank(b)||b.count-a.count)
      .slice(0,2).map(f=>f.key);
  }
  function lane(field,count) {
    const samples=field.values.filter(valid);
    const low=Math.min(...samples),high=Math.max(...samples);
    let path='',connected=false,dots='';
    const positions=field.values.map((v,i)=>{
      if(v===null){connected=false;return null;}
      const x=count===1?50:100*i/(count-1);
      const y=low===high?50:90-80*(v-low)/(high-low);
      path+=(connected?'L':'M')+x.toFixed(3)+' '+y.toFixed(2);
      connected=true;
      if(count<90 || samples.length<90 || !valid(field.values[i-1]) && !valid(field.values[i+1])) {
        dots+='<i style="left:'+x+'%;top:'+y+'%"></i>';
      }
      return y;
    });
    return {positions,html:'<div class="rd-lane" aria-hidden="true">'+
      '<span class="rd-high">'+number.format(high)+'</span><span class="rd-low">'+(high===low?'':number.format(low))+'</span>'+
      '<svg viewBox="0 0 100 100" preserveAspectRatio="none"><path d="'+path+'" vector-effect="non-scaling-stroke"/></svg>'+dots+
      '<i class="rd-focus"></i></div>'};
  }
  const format=(f,i)=>f.values[i]===null?'—':number.format(f.values[i])+(f.unit?' '+f.unit:'');
  function render(root,state,api) {
    let end=api.today,days=84,setting='All',request,rows=[],fields=[],active=[],custom=false,index=0;
    const update=api.reportBundle?.().cyclingUpdate;
    root.innerHTML='<div class="cy-page rd-page"><header class="cy-top"><div><h2>Ride data</h2><p data-rd-count></p></div>'+
      '<div class="cy-filters"><label>Period<select data-rd-days><option value="28">4 weeks</option><option value="84" selected>12 weeks</option><option value="182">26 weeks</option><option value="365">365 days</option><option value="0">Saved history</option></select></label>'+
      '<label>Through<input type="date" max="'+end+'" value="'+end+'" data-rd-end></label>'+
      '<label>Setting<select data-rd-setting><option value="All">All rides</option><option>Indoor</option><option>Outdoor</option><option>Unspecified</option></select></label>'+
      '<button class="button" type="button" data-rd-export>Export CSV</button></div></header>'+
      (update?'<p>'+(update==='paused'?'Garmin history update paused. Earlier rides may have fewer readings.':'Garmin is updating older recordings in batches.')+'</p>':'')+
      '<p role="status" class="cy-notice" data-rd-status></p><div class="rd-content"></div></div>';
    const shell=root.firstElementChild, find=s=>shell.querySelector(s),body=find('.rd-content'),status=find('[data-rd-status]');
    const chosen=()=>active.map(key=>fields.find(f=>f.key===key)).filter(Boolean);
    function buildChart() {
      const pair=chosen(),panel=find('[data-rd-chart]');
      let options='',group;
      for(const f of fields) {
        if(group!==f.group) {
          options+=(group?'</optgroup>':'')+'<optgroup label="'+esc(f.group)+'">';
          group=f.group;
        }
        options+='<option value="'+esc(f.key)+'">'+esc(f.name)+(f.unit?' ('+esc(f.unit)+')':'')+'</option>';
      }
      options+='</optgroup>';
      const lanes=pair.map(f=>lane(f,rows.length));
      panel.innerHTML='<div class="rd-options">'+pair.map((f,i)=>
        '<div><label><span>'+(i?'Compare with':'Measure')+'</span><select data-rd-metric="'+i+'">'+options+'</select></label>'+
        '<div class="rd-value"><strong></strong><small>'+f.count+' of '+rows.length+' rides</small></div></div>').join('')+'</div>'+
        '<div class="rd-plot" tabindex="0" role="slider" aria-label="Inspect ride" aria-valuemin="1" aria-valuemax="'+rows.length+'">'+lanes.map(l=>l.html).join('')+'<span class="rd-line"></span></div>'+
        '<div class="rd-dates"><span>'+date(rows[0].date)+'</span>'+(rows.length>1?'<span>'+date(rows.at(-1).date)+'</span>':'')+'</div>'+
        '<div class="rd-ride"><div><label><span>Selected ride</span><select data-rd-selected>'+rows.map((r,i)=>'<option value="'+i+'">'+esc([date(r.date),startLabel(r),r.title || 'Ride'].filter(Boolean).join(' · '))+'</option>').reverse().join('')+'</select></label><small data-rd-info></small></div>'+
        '<button type="button" class="button" data-rd-open>Open ride</button></div>'+
        '<p>Each position represents one ride, oldest first. Each measure has its own scale. Gaps indicate missing readings.</p>';
      const plot=find('.rd-plot'),ride=find('[data-rd-selected]'),values=panel.querySelectorAll('.rd-value strong'),dots=plot.querySelectorAll('.rd-focus');
      const cells=Array.from(shell.querySelectorAll('[data-rd-reading]'));
      function inspect(i) {
        index=Math.max(0,Math.min(rows.length-1,i));
        const row=rows[index];
        ride.value=String(index);
        const x=rows.length===1?50:100*index/(rows.length-1);
        plot.style.setProperty('--rd-x',x+'%');
        plot.setAttribute('aria-valuenow',index+1);
        plot.setAttribute('aria-valuetext',[date(row.date),row.title,...pair.map(f=>f.name+' '+format(f,index))].join(' · '));
        find('[data-rd-info]').textContent=[attribute(row,'source'),row.providerId?'Intervals.icu':'',row.recordingSource,row.weightSource,row.gear,row.deviceName,row.trainingEffectLabel?.replaceAll('_',' '),row.tssSource].filter((v,i,a)=>v&&a.indexOf(v)===i).join(' · ');
        pair.forEach((f,n)=>{
          values[n].textContent=format(f,index);
          dots[n].hidden=lanes[n].positions[index]==null;
          dots[n].style.top=lanes[n].positions[index]+'%';
        });
        for (const [n,cell] of cells.entries()) cell.textContent=format(fields[n],index);
      }
      function pointer(e) {
        if(e.type==='pointermove' && (e.pointerType==='touch'||e.isPrimary===false))return;
        const {left,width}=plot.getBoundingClientRect();
        if(width>0) inspect(Math.round((e.clientX-left)/width*(rows.length-1)));
      }
      plot.onpointermove=plot.onclick=pointer;
      plot.onkeydown=e=>{
        const step=e.shiftKey?10:1;
        const pos={ArrowLeft:index-step,ArrowDown:index-step,ArrowRight:index+step,ArrowUp:index+step,Home:0,End:rows.length-1}[e.key];
        if(valid(pos)){e.preventDefault();inspect(pos);}
      };
      ride.onchange=()=>inspect(Number(ride.value));
      find('[data-rd-open]').onclick=()=>api.openActivity(rows[index].id,rows[index]);
      panel.querySelectorAll('[data-rd-metric]').forEach((select,n)=>{
        select.value=active[n];
        select.onchange=()=>{
          custom=true;
          if (active[1-n]===select.value) active[1-n]=active[n];
          active[n]=select.value;
          buildChart();find('[data-rd-metric="'+n+'"]').focus({preventScroll:true});
        };
      });
      inspect(index);
    }
    function draw(all,keep=false) {
      const existing=keep?rows[index]?.id:null;
      const enriched=globalThis.RideLogs?.applyMetadata?.(all,state.settings) || all;
      rows=withWeights(selectRides(enriched,end,days,setting),api.reportWellness?.() || state.wellness || []);
      fields=fieldsFor(rows);
      index=existing?rows.findIndex(r=>r.id===existing):-1;
      if(index<0)index=rows.length-1;
      find('[data-rd-count]').textContent=rows.length+(rows.length===1?' ride':' rides')+' · '+fields.length+' available measurements';
      find('[data-rd-export]').disabled=!rows.length;
      if(!fields.length) {
        body.innerHTML='<section class="cy-card"><h3>No readings to compare</h3><p>Try another period or ride setting. You can also connect a source in <a href="#settings" data-nav="settings">Settings</a>.</p></section>';
        return;
      }
      if(!custom) active=defaults(fields,rows.length);
      const available=fields.map(f=>f.key);
      if(!available.includes(active[0])) active[0]=available.find(k=>k!==active[1]) || available[0];
      if(!available.includes(active[1]) || active[0]===active[1]) active[1]=available.find(k=>k!==active[0]);
      body.innerHTML='<section class="cy-card" data-rd-chart></section><section class="cy-card"><header class="cy-top"><div><h3>All measurements</h3><p>Values for the selected ride and coverage across the period.</p></div>'+
        '<input type="search" data-rd-search placeholder="Find a measurement" aria-label="Find a measurement"></header>'+
        '<div class="rd-fields">'+fields.map((f,i)=>'<button class="rd-field" type="button" data-rd-field="'+i+'"><span><small>'+esc(f.group)+'</small>'+esc(f.name)+'</span>'+
          '<span><b data-rd-reading></b><small>'+f.count+' / '+rows.length+' rides</small></span></button>').join('')+
        '</div><p data-rd-none hidden>No matching measurements.</p><p>Select a measurement to chart it. Export CSV includes all available measurements for the filtered rides. Ride GPS points are excluded.</p></section>';
      find('[data-rd-search]').oninput=e=>{
        const phrase=e.target.value.trim().toLowerCase();
        let count=0;
        body.querySelectorAll('[data-rd-field]').forEach((button,n)=>{
          const f=fields[n];
          button.hidden=![f.group,f.name,f.unit].join(' ').toLowerCase().includes(phrase);
          if(!button.hidden)count++;
        });
        find('[data-rd-none]').hidden=count>0;
      };
      find('.rd-fields').onclick=e=>{
        const button=e.target.closest('[data-rd-field]');
        if(!button)return;
        custom=true;
        const next=fields[Number(button.dataset.rdField)].key;
        if(next===active[1]) active.reverse();
        else active[0]=next;
        buildChart();
        find('[data-rd-chart]').scrollIntoView({block:'start'});
        find('.rd-plot').focus({preventScroll:true});
      };
      buildChart();
    }
    async function refresh(){
      request?.abort();
      const controller=request=new AbortController();
      draw(state.activities);
      if(!days || !api.activitySummaries){
        status.textContent='Saved history uses rides available in Switchback. Choose a date range to include connected Intervals.icu recordings.';
        return;
      }
      status.textContent='Loading connected rides…';
      try {
        const result=await api.activitySummaries(P.offset(end,1-days),end,controller.signal);
        if(controller.signal.aborted||!shell.isConnected)return;
        if(result.status==='unavailable') throw Error('Unavailable');
        if(result.activities?.length)draw(globalThis.RideTelemetry.mergeActivities(state.activities,result.activities),true);
        status.textContent=result.partialCurves||result.status==='partial'?'Some connected readings are unavailable. Showing available measurements.':'';
      } catch {
        if(!controller.signal.aborted && shell.isConnected)status.textContent='Connected data is unavailable. Showing saved rides.';
      }
    }
    find('[data-rd-days]').onchange=e=>{days=Number(e.target.value);refresh();};
    find('[data-rd-setting]').onchange=e=>{setting=e.target.value;refresh();};
    find('[data-rd-end]').onchange=e=>{
      const d=e.target.value;
      if(!d||!e.target.validity.valid||d>api.today||d.length!==10||Number(d.slice(0,4))<3){e.target.value=end;return;}
      end=d;refresh();
    };
    find('[data-rd-export]').onclick=()=>{
      if(!rows.length)return;
      const url=URL.createObjectURL(new Blob([csv(rows,fields)],{type:'text/csv;charset=utf-8'}));
      const link=document.createElement('a');link.download='switchback-rides-'+end+'.csv';link.href=url;link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    };
    refresh();
  }
  return {render,fieldsFor,selectRides,withWeights,startLabel,defaults,csv,lane};
});
