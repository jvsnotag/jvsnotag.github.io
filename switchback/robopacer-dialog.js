/* The editor holds a draft. Only the confirmation step changes the calendar. */
(function(root) {
  "use strict";
  const R=root.RideRoboPacer, P=root.RidePlanner;
  const routes='<a href="https://zwiftinsider.com/robopacer-schedule/" target="_blank" rel="noopener noreferrer">Check route rotation</a>';
  const guide='<a href="https://support.zwift.com/robopacer-faq-ryiF4hdWw" target="_blank" rel="noopener noreferrer">Zwift’s RoboPacer guide</a>';
  const teleport='<a href="https://support.zwift.com/en_us/teleport-faq-Ski0pNR8h" target="_blank" rel="noopener noreferrer">How Teleport works</a>';
  const $=selector=>document.querySelector(selector);
  const title=p=>p.name+" · "+p.wkg.toFixed(1)+" W/kg";
  const estimate=(p,minutes)=>P.stress({type:"endurance",minutes,ifactor:p.ifactor});
  const tss=n=>Number(n.toFixed(1))+" TSS";
  const elapsed=n=>[Math.floor(n/60)+" min",n%60 && n%60+" sec"].filter(Boolean).join(" ");
  const names=p=>p.groups.map(g=>g.name).join(" and ");
  const planName=p=>p.reps>1?"RoboPacer intervals":"Sustained effort";
  function routeNote(schedule,name) {
    if (schedule.status==="scheduled") return name+" · "+schedule.routes[name]+", "+schedule.world+". Confirm the group in Zwift.";
    return schedule.reason;
  }
  // Recovery context stays in this view. No measurement is attached to a
  // calendar row, workout history, export, external link or sync request.
  function recovery(w,api) {
    if (w.date!==api.today || !root.RideRecovery?.measurements || !api.reportWellness) return null;
    const map=root.RideRecovery.measurements(api.reportWellness(),api.today);
    const r=map.get(api.today);
    if (!r) return null;
    const nights=[...map].filter(([date,row])=>date>=P.addDays(api.today,-13) && row.sleepMinutes>0)
      .sort(([a],[b])=>b.localeCompare(a)).slice(0,6);
    const short=nights.filter(([,row])=>row.sleepMinutes<360).length;
    const values=[r.bodyBattery!=null && "Body Battery "+r.bodyBattery,
      r.hrv && "HRV "+r.hrv+" ms",r.restingHR && "Resting HR "+r.restingHR+" bpm",
      r.sleepScore!=null && "Sleep score "+r.sleepScore,r.sleepMinutes && "Sleep "+api.duration(r.sleepMinutes)].filter(Boolean);
    if (!values.length) return null;
    const note=nights.length===6 ? " "+short+" of the last six recorded nights were under six hours." : "";
    return {text:values.join(" · ")+note,preferShort:nights.length===6 && short>=4 && r.sleepMinutes>0 && r.sleepMinutes<360};
  }
  function option(p,w,api,requested) {
    if (!p) return "";
    const {escape:esc,duration}=api;
    if (p.mode==="structured") return requested!=null ? "" :
      '<div class="pacer-option" id="pacer-keep"><div><h3>Keep the structured workout</h3><p>'+esc(p.reason)+'</p></div></div>';
    if (p.mode==="guide") {
      const control=requested==null?'id="pacer-guide"':'data-pacer-swap';
      return '<section class="pacer-option" aria-label="Zwift alternative"><div><h3>'+planName(p)+' · '+esc(names(p))+'</h3>'+
        '<p>'+esc(w.title)+' · '+esc(duration(w.minutes))+'</p><small>Check the group routes and target watts. Your scheduled workout stays in place.</small></div>'+
        '<button type="button" class="button" '+control+' aria-haspopup="dialog">View pacing guide</button></section>';
    }
    const minutes=Math.min(requested??p.maxMinutes,p.maxMinutes);
    const control=requested==null?'id="pacer-offer"':'data-pacer-swap';
    return '<section class="pacer-option" aria-label="Zwift alternative"><div><h3>Ride with '+esc(title(p))+'</h3>'+
      '<p>'+esc(duration(minutes))+' · '+Math.round(p.medianNP)+' W expected NP · '+tss(estimate(p,minutes))+'</p>'+
      '<small>Based on '+p.count+' similar rides. Replaces '+esc(w.title)+'.</small></div>'+
      '<button type="button" class="button" '+control+' aria-haspopup="dialog">Review RoboPacer ride</button></section>';
  }

  function saved(w,api,canRestore) {
    if (!R.hasOriginal(w)) return "";
    const pacing=/^Zwift · RoboPacer /.test(w.title);
    const name=pacing && /^Zwift · RoboPacer ([A-Za-z]+) \(/.exec(w.title)?.[1];
    const schedule=name && root.RidePacerRotation.lookup(w.date,w.plannedRide.startTime,P.clock.zone(),w.minutes,[name]);
    return '<section class="pacer-option"><div><h3>'+ (pacing?"Join in Zwift":"Original workout")+'</h3>'+
      (schedule?'<p>'+api.escape(routeNote(schedule,name))+'</p>':'')+
      (pacing?'<p>Open RoboPacers on Zwift Home and confirm the group and route. '+routes+'.</p>':'')+
      (w.notes?'<p>'+api.escape(w.notes)+'</p>':'')+
      '<small>Replaced '+api.escape(w.workoutHistory[0].dose.title)+'.</small></div>'+
      (canRestore?'<button type="button" class="button" id="pacer-restore">Restore workout</button>':'')+'</section>';
  }

  // This is a riding guide only. It keeps the original exercise, progression,
  // stress and downloadable steps together even if a group disappears.
  function showGuide(w,p,api,zone,ftp,fresh,stale,back) {
    const {escape:esc,modal,modalHead,weekday,duration}=api;
    const power=step=>{
      const target=x=>Math.round(x*ftp/100);
      const from=target(step.from),to=target(step.to);
      return (step.from===step.to ? from+" W · "+step.from+"% FTP" :
        from+" → "+to+" W · "+step.from+" → "+step.to+"% FTP");
    };
    const steps=p.steps.map(s=>{
      const instruction=s.name?"Join "+s.name:s.role==="recovery"?"Drop back and spin easily":
        s.role==="warm-up"?"Warm up on your own":s.role==="cool-down"?"Cool down on your own":"Ride easily on your own";
      return '<li><span>'+(s.start?"At "+elapsed(s.start):"Start")+'</span><div><strong>'+esc(instruction)+
        '</strong><span>'+esc(elapsed(s.seconds))+' · '+esc(power(s))+'</span></div></li>';
    }).join("");
    const history=p.groups.map(g=>'<p><strong>'+esc(title(g))+'</strong> · '+g.count+' rides · '+
      Math.round(g.avgPower)+' W average · '+Math.round(g.medianNP)+' W normalized</p>').join("");
    modal(modalHead(planName(p),names(p))+'<div class="dialog-body pacer">'+
      '<p><strong>'+esc(w.title)+'</strong> · '+esc(weekday(w.date))+' · '+esc(duration(w.minutes))+'</p>'+
      '<p>Use Free Ride from the warm-up. You can switch groups only within the same world. '+routes+'.</p>'+
      '<div class="field-grid"><label class="field">Start time ('+esc(P.clock.label(zone))+')'+
      '<input id="pacer-time" type="time" autofocus required></label>'+
      '<label class="field">Group availability<select id="pacer-world"><option value="">Check the schedule</option>'+
      '<option value="same">Visible in the same world</option><option value="missing">Missing or in different worlds</option></select></label></div>'+
      '<div class="pacer-summary" role="status" aria-atomic="true" id="pacer-routing"></div>'+
      '<section id="pacer-pattern" hidden><h3>Ride sequence</h3><ol class="pacer-sequence">'+steps+'</ol>'+
      '<p>Use Teleport from the action bar. Start each effort when you resume pedaling. Follow your watts if the group surges or the draft changes.</p></section>'+
      '<details class="pacer-extra"><summary>Why these groups?</summary>'+history+
      '<p>These are your median results from comparable rides in the last six weeks. The W/kg labels identify the groups. '+teleport+'.</p></details>'+
      '<p class="muted">The original workout stays on your calendar. Follow its intervals in Zwift if the groups or timing don’t fit.</p>'+
      '<div class="dialog-actions">'+back+'</div></div>');
    const start=$("#pacer-time"),selection=$("#pacer-world"),routing=$("#pacer-routing"),pattern=$("#pacer-pattern");
    function update() {
      if (!fresh()) return stale();
      pattern.hidden=true;
      if (!start.value) {routing.textContent="Enter a local start time to check the whole ride.";return;}
      const route=root.RidePacerRotation.lookup(w.date,start.value,zone,w.minutes,p.groups.map(g=>g.name));
      if (route.status==="invalid" || route.status==="boundary") {routing.textContent=route.reason;return;}
      if (selection.value==="missing") {routing.textContent="Keep the structured workout. All groups must be in one world.";return;}
      if (selection.value==="same") {
        routing.textContent="Use the groups you confirmed in one world. Stay there for the entire ride.";
      } else if (route.status==="scheduled") {
        routing.textContent=route.reason+" "+p.groups.map(g=>g.name+" · "+route.routes[g.name]).join(" / ");
      } else {
        routing.textContent=route.reason+" Confirm availability above or keep the structured workout.";
        return;
      }
      pattern.hidden=false;
    }
    start.oninput=()=>{selection.value="";update();};
    selection.onchange=update;
    update();
  }

  function open(state,w,api,{restore=false,minutes:availableMinutes}={}) {
    const {today,modal,modalHead,escape:esc,duration,weekday,trainingDate,timeLabel}=api;
    const {workouts,activities,wellness}=state;
    const settings=JSON.stringify(state.settings), zone=P.clock.zone(state.settings);
    const fresh=()=>api.canEdit() && today===trainingDate() && workouts===state.workouts &&
      activities===state.activities && wellness===state.wellness && settings===JSON.stringify(state.settings) &&
      zone===P.clock.zone(state.settings);
    const stale=()=>{api.close();api.notify("Your plan or training data changed. Reopen the workout for a new preview.");};
    if (!fresh() || !workouts.includes(w)) return stale();
    const p=restore ? null : R.recommendation(state,w,today,undefined,availableMinutes);
    if (restore ? !R.canRestore(state,w,today) : !p || p.mode==="structured") return stale();
    const back='<button type="button" class="button" data-workout="'+esc(w.id)+'">Back to ride</button>';
    if (p?.mode==="guide") return showGuide(w,p,api,zone,state.settings.ftp,fresh,stale,back);
    const context=restore?null:recovery(w,api);
    const error='<p class="pacer-error" role="alert" tabindex="-1"></p>';
    function showError(message) {
      const node=$("#dialog .pacer-error");
      node.textContent=message;
      node.focus();
    }
    function editor(draft) {
      if (!fresh()) return stale();
      const value=draft.minutes, first=draft.leadIn;
      const target=Math.round(p.target*state.settings.ftp/100);
      const capText=p.maxMinutes<w.minutes?' The original '+tss(p.budget)+' and your available time limit this option to '+p.maxMinutes+' min.':'';
      const average=p.avgPower ? ' Median average power was '+Math.round(p.avgPower)+' W.' : '';
      modal(modalHead("Zwift RoboPacer",title(p))+'<form class="dialog-body pacer" id="pacer-form">'+
        '<p>'+esc(weekday(w.date))+' · Replaces <strong>'+esc(w.title)+'</strong></p>'+
        '<div class="pacer-summary"><strong>'+Math.round(p.medianNP)+' W expected normalized power</strong>'+
        '<p>The steady block targets '+target+' W. On '+p.count+' similar rides with '+esc(p.name)+', your normalized power ranged from '+
        Math.round(p.minNP)+' to '+Math.round(p.maxNP)+' W.'+average+capText+'</p></div>'+
        '<p class="muted">Draft and terrain affect your watts. '+routes+'.</p>'+
        (context?'<details class="pacer-extra"'+(context.preferShort?' open':'')+'><summary>Today’s recovery readings</summary><p>'+
          esc(context.text)+(context.preferShort && p.shorter<p.maxMinutes?' The shorter option is suggested today.':'')+'</p></details>':'')+
        '<div class="field-grid"><label class="field">Start time ('+esc(P.clock.label(zone))+')'+
        '<input id="pacer-start" type="time" required autofocus value="'+esc(draft.startTime)+'"></label>'+
        '<label class="field">Total minutes<input id="pacer-minutes" type="number" step="1" min="'+R.minimum+'" max="'+p.maxMinutes+'" required value="'+value+'"></label></div>'+
        (p.shorter<p.maxMinutes?'<div class="pacer-lengths" role="group" aria-label="Choose total time">'+
        [p.shorter,p.maxMinutes].map(n=>'<button class="button" type="button" data-length="'+n+'">'+esc(duration(n))+'</button>').join("")+'</div>':'')+
        '<details class="pacer-extra"'+(first?' open':'')+'><summary>Start with a free ride</summary>'+
        '<label class="field">Free ride minutes<input type="number" min="0" step="1" id="pacer-lead" value="'+first+'"></label>'+
        '<p class="muted">Included in the total. Start in the pacer’s world, stay near the same effort and record both parts as one ride.</p></details>'+
        '<p id="pacer-route" role="status"></p><div class="pacer-total" role="status" aria-atomic="true"></div>'+error+
        '<div class="dialog-actions">'+back+'<button id="pacer-preview" type="submit" class="button primary">Preview replacement</button></div></form>');
      const form=$("#pacer-form"),total=$("#pacer-minutes"),lead=$("#pacer-lead"),start=$("#pacer-start");
      const input=()=>({startTime:start.value,minutes:total.valueAsNumber,leadIn:lead.value===""?0:lead.valueAsNumber});
      function refresh() {
        const {minutes,leadIn}=input();
        const result=form.querySelector(".pacer-total");
        const route=form.querySelector("#pacer-route");
        route.textContent="";
        form.querySelector(".pacer-error").textContent="";
        form.querySelectorAll("[data-length]").forEach(el=>el.setAttribute("aria-pressed",String(minutes===Number(el.dataset.length))));
        if (!total.validity.valid) {result.textContent="Choose "+R.minimum+"–"+p.maxMinutes+" minutes.";return;}
        if (start.value) route.textContent=routeNote(root.RidePacerRotation.lookup(w.date,start.value,zone,minutes,[p.name]),p.name);
        if (!Number.isInteger(leadIn) || leadIn<0 || minutes-leadIn<R.minimum) {
          result.textContent="Leave at least "+R.minimum+" minutes with the pacer.";return;
        }
        result.textContent=(leadIn?leadIn+" min free ride + ":"")+(minutes-leadIn)+" min with "+p.name+" · "+
          p.ifactor.toFixed(2)+" IF · "+tss(estimate(p,minutes));
      }
      form.querySelectorAll("[data-length]").forEach(el=>el.onclick=()=>{total.value=el.dataset.length; refresh();});
      form.oninput=refresh;
      form.onsubmit=e=>{
        e.preventDefault();
        if (!fresh()) return stale();
        const draft=input();
        try { confirm(R.replace(state,w,today,draft,availableMinutes),draft); }
        catch (e) {showError(e.message);}
      };
      refresh();
    }
    function confirm(next,draft) {
      const proposal=workouts.map(row=>row===w?next:row);
      const result=api.replan(proposal);
      const revised=result.workouts.find(row=>row.id===w.id);
      const impact=api.forecastReview({...result,changes:result.changes.filter(c=>c.id!==w.id),
        reasonChanges:result.reasonChanges.filter(c=>c.id!==w.id)},workouts);
      const summary=row=>'<strong>'+esc(row.title)+'</strong><span>'+esc(duration(row.minutes))+' · '+tss(P.stress(row))+'</span>';
      const tomorrow=result.workouts.filter(row=>row.date===P.addDays(w.date,1) && row.minutes>0 &&
        !row.done && row.followUp?.choice!=="replace");
      const following=tomorrow.length?'<p>Next day · '+tomorrow.map(row=>esc(row.title)+" · "+
        esc(duration(row.minutes))+" · "+tss(P.stress(row))).join(" / ")+'</p>':"";
      const when=esc(weekday(w.date))+(restore?"":" · "+esc(timeLabel(next.plannedRide.startTime)+" "+P.clock.label(zone)));
      modal(modalHead("Training calendar",restore?"Restore workout?":"Replace workout?")+
        '<div class="dialog-body pacer"><p>'+when+'</p><dl class="pacer-compare"><dt>Current</dt><dd>'+summary(w)+'</dd>'+
        '<dt>After</dt><dd>'+summary(revised)+'</dd></dl>'+
        (restore?'<p>Your original workout returns to this date with current training adjustments.</p>':
        (next.notes?'<p>'+esc(next.notes)+'</p>':'')+
        '<p>Keep the effort conversational, around 3/10. Try 80–95 rpm if comfortable. Switch to an easier group if the pace climbs.</p>'+
        '<p>This becomes one fixed ride. Open RoboPacers in Zwift to join. The next workout sync removes the old structured workout. '+guide+'.</p>')+
        '<h3>Training impact</h3>'+following+(impact || '<p class="muted">Your other workout targets stay the same.</p>')+
        api.fourWeekForecast(workouts,result.workouts,result.days)+error+
        '<div class="dialog-actions">'+(restore?back:'<button class="button" type="button" id="pacer-back">Back</button>')+
        '<button type="button" class="button primary" id="'+(restore?'pacer-restore-apply':'pacer-apply')+'">'+
        (restore?'Restore workout':'Replace workout')+'</button></div></div>');
      if (!restore) $("#pacer-back").onclick=()=>editor(draft);
      $(restore?"#pacer-restore-apply":"#pacer-apply").onclick=()=>{
        if (!fresh()) return stale();
        if (!api.applyPlan({workouts:result.workouts,expectedWorkouts:workouts,expectedActivities:activities,expectedWellness:wellness})) {
          showError("Couldn’t save the change. Check your connection and preview it again.");return;
        }
        api.close();
        api.scheduleUndo(workouts,restore?"Original workout restored.":"Workout replaced with "+p.name+".");
      };
    }
    if (restore) confirm(R.restore(state,w,today));
    else editor({startTime:"",minutes:context?.preferShort?p.shorter:p.maxMinutes,leadIn:0});
  }
  root.RidePacerDialog={option,open,saved};
})(window);
