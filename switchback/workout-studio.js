/* Author a reusable workout, or apply a detached copy to a specific calendar session. */
(function(root,factory) {
  if (typeof module==="object" && module.exports) module.exports=factory(require("./workout-library.js"),require("./adaptive.js"),require("./zwift.js"),require("./planner.js"));
  else root.RideWorkoutStudio=factory(root.RideWorkoutLibrary,root.RideAdaptive,root.RideZwift,root.RidePlanner);
})(typeof window==="undefined" ? globalThis : window,function(library,adaptive,zwift,planner) {
  "use strict";
  const cycling=new Set(["endurance","recovery","tempo","threshold","vo2"]);
  // A rider's explicit selection is a commitment. Automatic plan generation
  // uses the adaptive engine directly and remains flexible.
  const keepByDefault=true;
  const labels={warmup:"Warm-up",steady:"Steady effort",repeat:"Interval repeats",ramp:"Power ramp",recovery:"Recovery",cooldown:"Cool-down"};
  const zoneLimits=[55,75,90,105,120,150,Infinity];
  const zoneNames=["Recovery","Endurance","Tempo","Threshold","VO₂ max","Anaerobic","Sprint"];
  const escape=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
  const clock=seconds=>{
    const rounded=Math.round(seconds), h=Math.floor(rounded/3600), m=Math.floor((rounded%3600)/60), s=rounded%60;
    return (h ? h+":"+String(m).padStart(2,"0") : m)+":"+String(s).padStart(2,"0");
  };
  function parseClock(value) {
    const text=String(value).trim();
    if (/^\d+$/.test(text)) return Number(text)*60;
    if (!/^\d+:\d{2}(:\d{2})?$/.test(text)) return NaN;
    const parts=text.split(":").map(Number);
    if (parts.slice(1).some(n=>n>59)) return NaN;
    return parts.reduce((sum,n)=>sum*60+n,0);
  }
  const validDate=date=>typeof date==="string" && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10)===date;
  const zoneIndex=power=>zoneLimits.findIndex(limit=>power<=limit);
  const dateLabel=value=>new Date(value+"T12:00:00Z").toLocaleDateString("en-US",{weekday:"short",month:"short",day:"numeric",year:"numeric",timeZone:"UTC"});
  function zoneDurations(blocks) {
    const totals=Array(7).fill(0);
    for (const {seconds,from,to} of blocks) {
      const low=Math.min(from,to), high=Math.max(from,to);
      if (low===high) {totals[zoneIndex(low)]+=seconds;continue;}
      let start=low;
      for (let i=0;i<zoneLimits.length && start<high;i++) {
        const end=Math.min(high,zoneLimits[i]);
        if (end<=start) continue;
        totals[i]+=seconds*(end-start)/(high-low);
        start=end;
      }
    }
    return totals;
  }
  function workoutZoneTimes(workout) {
    const profile = zwift.powerProfile(workout);
    const percent = ratio => Math.round(ratio*100000)/1000;
    const blocks = profile.filter(step => Number.isFinite(step.start) && Number.isFinite(step.end))
      .map(({seconds,start,end}) => ({seconds,from:percent(start),to:percent(end)}));
    if (!blocks.length) return null;
    const seconds = zoneDurations(blocks);
    const sweetSpot = blocks.reduce((total,block) => {
      const low = Math.min(block.from,block.to), high = Math.max(block.from,block.to);
      const overlap = low === high ? Number(low >= 84 && low <= 97) :
        Math.max(0,Math.min(high,97) - Math.max(low,84)) / (high-low);
      return total + block.seconds * overlap;
    },0);
    return {...Object.fromEntries(seconds.map((value,i) => [i+1,value])),SS:sweetSpot};
  }
  function chart(template,ftp) {
    const blocks=library.blocks(template);
    const seconds=blocks.reduce((sum,b)=>sum+b.seconds,0);
    const ceiling=Math.max(125,25*Math.ceil(Math.max(...blocks.map(b=>Math.max(b.from,b.to)))/25));
    const y=p=>(100-100*p/ceiling).toFixed(2);
    const paths=Array(7).fill("");
    let elapsed=0;
    for (const b of blocks) {
      const left=(1000*elapsed/seconds).toFixed(2), right=(1000*(elapsed+b.seconds)/seconds).toFixed(2);
      paths[zoneIndex((b.from+b.to)/2)]+='M'+left+' 100V'+y(b.from)+'L'+right+' '+y(b.to)+'V100Z';
      elapsed+=b.seconds;
    }
    const svg='<svg viewBox="0 0 1000 100" preserveAspectRatio="none" role="img" aria-label="Power targets over '+clock(seconds)+'">'+
      paths.map((d,i)=>d?'<path class="studio-z'+i+'" d="'+d+'"/>':'').join("")+
      '<path class="studio-ftp-line" d="M0 '+y(100)+'H1000"/></svg>';
    return '<figure class="studio-power"><figcaption>Power profile <span>'+ceiling+'% FTP</span></figcaption>'+svg+
      '<div><span>0:00</span><span>FTP'+(ftp>0?' · '+Math.round(ftp)+' W':'')+'</span><span>'+clock(seconds)+'</span></div></figure>';
  }
  function stepText(step,ftp) {
    const power=n=>n+"%"+(ftp>0?" ("+Math.round(ftp*n/100)+" W)":"");
    const rpm=n=>n ? ", "+n+" rpm" : "";
    if (step.kind==="repeat") return step.count+" × ["+clock(step.onSeconds)+" at "+power(step.onPower)+rpm(step.onCadence)+" + "+clock(step.offSeconds)+" at "+power(step.offPower)+rpm(step.offCadence)+"]";
    return clock(step.seconds)+" at "+(step.power==null ? power(step.from)+" → "+power(step.to) : power(step.power))+rpm(step.cadence);
  }
  function summary(template,ftp,profile) {
    const metrics=library.metrics(template);
    const totals=zoneDurations(library.blocks(template));
    const peak=Math.max(...library.blocks(template).map(b=>Math.max(b.from,b.to)));
    const graphic=profile ? '<div data-power-preview aria-live="off"></div>'+
      '<p class="studio-hint">Hover, tap or drag to see your target.'+
      (profile.parts.length>1?' Use the arrows to step through short efforts.':'')+
      (profile.ftp?'':' Enter your working FTP in Settings to see watts.')+'</p>' :
      chart(template,ftp);
    return graphic+'<dl class="studio-metrics">'+
      [["Duration",clock(metrics.seconds)],["Est. TSS",Math.round(metrics.tss)],["Est. IF",metrics.ifactor.toFixed(2)],
        ["Peak target",ftp>0 ? Math.round(peak*ftp/100)+" W" : peak+"% FTP"]]
        .map(([label,value])=>'<div><dt>'+label+'</dt><dd>'+value+'</dd></div>').join("")+'</dl>'+
      '<details class="studio-zones"><summary>Time in power zones</summary><dl>'+totals.map((s,i)=>
        '<div><dt><i class="studio-z'+i+'"></i>Z'+(i+1)+' · '+zoneNames[i]+'</dt><dd>'+clock(s)+'</dd></div>').join("")+'</dl></details>';
  }
  function recordings(state,matches) {
    const zone=planner.clock.zone(state.settings);
    matches??=adaptive.matchPlannedRides(state.workouts,state.activities,zone);
    const days=new Map();
    for (const a of adaptive.unlinkedActivities(state.activities,matches,state.workouts,zone)) {
      if (!adaptive.isRecordedRide(a)) continue;
      const date=adaptive.recordedDay(a,zone);
      if (!days.has(date)) days.set(date,[]);
      days.get(date).push(a);
    }
    return days;
  }
  function canEditScheduled(state,w,today,recorded) {
    if (!w || w.date<today || w.plannedRide || w.pinned || w.fixed || w.done || w.estimated===false || w.followUp?.choice==="replace") return false;
    if (!cycling.has(w.adaptive?.base?.type || w.type)) return false;
    const actual=(recorded || recordings(state)).get(w.date) || [];
    return !actual.length || adaptive.matchesFollowUp(w,actual);
  }
  function schedulePreview(state,template,options,today) {
    const {date,replaceId,remove=false,keep=keepByDefault}=options;
    if (!validDate(date) || date<today) throw Error("Choose today or a future date.");
    if (!remove && adaptive.isAway(state.workouts,adaptive.seasonPlans(state.settings || {}),date))
      throw Error("This date is reserved for time off. Choose another date or edit the break.");
    const recorded=recordings(state);
    const previous=replaceId ? state.workouts.find(w=>w.id===replaceId) : null;
    if ((replaceId || remove) && (previous?.date!==date || !canEditScheduled(state,previous,today,recorded))) throw Error("This workout has moved or is protected. Reopen it from the calendar.");
    let workout;
    const rows=state.workouts.filter(w=>w!==previous);
    if (!remove) {
      const ids=new Set(rows.map(w=>w.id));
      let id=previous?.id || "session-"+date;
      for (let n=2;ids.has(id);n++) id="session-"+date+"-"+n;
      workout={...library.prescription(template),id,date,estimated:true};
      workout.maxMinutes=workout.minutes;
      if (previous) for (const k of ["planId","phase","rideMode","followUp"]) if (previous[k]!==undefined) workout[k]=previous[k];
      if (keep) workout.pinned=true;
      const actualIds=[...new Set((recorded.get(date)||[]).map(a=>a.id))];
      if (actualIds.length>100) throw Error("This day has too many recordings to link an additional workout.");
      if (actualIds.length) workout.followUp={choice:"keep",activityIds:actualIds};
      rows.push(workout);
    }
    rows.sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
    const pinnedIds=rows.filter(w=>w!==workout && !canEditScheduled(state,w,today,recorded)).map(w=>w.id);
    const forecast={...state.settings?.adaptive,plan:state.settings?.plan,plans:state.settings?.plans,
      today,timeZone:planner.clock.zone(state.settings),ftp:state.settings?.ftp,activities:state.activities,rideReviews:state.settings?.rideReviews,wellness:state.wellness || [],pinnedIds};
    const projection=adaptive.replan(rows,forecast);
    const selected=workout && projection.workouts.find(w=>w.id===workout.id);
    // Keep the recovery advice visible without using a hypothetical swap's
    // lower load, downstream changes or workout history in the saved plan.
    let alternative;
    if (selected?.pinned && forecast.workoutSwap!==false) {
      const flexible=rows.map(w=>w===workout ? {...w,pinned:false} : w);
      const suggested=adaptive.replan(flexible,forecast).workouts.find(w=>w.id===workout.id);
      if (suggested?.adaptive) alternative={title:suggested.title,minutes:suggested.minutes,
        tss:planner.stress(suggested),reason:suggested.adaptive.reason};
    }
    const changes=projection.changes.filter(c=>c.id!==workout?.id);
    const changed=new Set(changes.map(c=>c.id));
    const originals=new Map(state.workouts.map(w=>[w.id,w]));
    for (const projected of projection.workouts) {
      const prior=originals.get(projected.id);
      if (prior && projected.id!==workout?.id && !changed.has(projected.id) && prior.adaptive?.reason!==projected.adaptive?.reason) {
        changes.push({id:projected.id,date:projected.date,reasonOnly:true,toTitle:projected.title,
          reason:projected.adaptive?.reason || "The original workout is available again."});
      }
    }
    return {previous,selected,workouts:projection.workouts,changes,reason:selected?.adaptive?.reason,alternative};
  }
  function defaultStep(kind) {
    if (kind==="repeat") return {kind,count:4,onSeconds:120,onPower:110,offSeconds:120,offPower:55};
    if (["warmup","cooldown","ramp"].includes(kind)) {
      const targets={warmup:[45,70],cooldown:[65,40],ramp:[70,95]}[kind];
      return {kind,seconds:300,from:targets[0],to:targets[1]};
    }
    return {kind,seconds:kind==="steady"?600:180,power:kind==="steady"?70:50};
  }
  const fromWorkout=workout=>zwift.templateFromWorkout(workout);
  function calendarWorkoutGroups(custom) {
    return [["personal","My workouts",custom],...Object.entries(library.focuses).map(([key,label])=>
      [key,label,library.catalog.filter(template=>template.focus===key)])].filter(([, ,templates])=>templates.length);
  }
  function open(state,api,options={}) {
    const fromCalendar=options.mode==="calendar";
    if (fromCalendar && !api.canEdit()) return;
    const member=()=>library.library(state.settings.workoutLibrary);
    const scheduled=options.workoutId && state.workouts.find(w=>w.id===options.workoutId);
    if (options.workoutId && !scheduled) {api.notify("This workout is no longer on the calendar.");return;}
    const initialLibrary=member(), all=[...library.catalog,...initialLibrary.templates];
    const stored=options.templateId && all.find(t=>t.id===options.templateId);
    if (options.templateId && !stored && !options.recipe) {api.notify("This workout is no longer in the library.");return;}
    let target=scheduled, personal=stored && initialLibrary.templates.find(t=>t.id===stored.id);
    let fallback=false, draft;
    const seed=(focus,minutes)=>{
      const base=library.catalog.find(t=>t.focus===focus) || library.catalog.find(t=>t.focus==="endurance");
      return library.fitDuration(base,Math.min(360,Math.max(15,minutes||60)));
    };
    if (scheduled) {
      const original=scheduled.adaptive?.base || scheduled;
      try {draft=fromWorkout(original);}
      catch {
        fallback=true;
        draft={...seed(original.type,original.minutes),id:library.newId(),
          name:String(original.title).slice(0,80),description:String(original.notes||"").slice(0,1000)};
      }
    } else if (!fromCalendar) draft=options.recipe || stored || seed(options.focus,options.minutes);
    draft=structuredClone(draft);
    if (options.mode==="duplicate") {draft=library.copyTemplate(draft);personal=null;target=null;}
    if (options.mode==="create") {draft={...draft,id:library.newId(),name:"New workout"};personal=null;}
    let date=target?.date || options.date || api.today, replaceId=target?.id || "", keep=keepByDefault;
    let sourceDigest=JSON.stringify(target || personal || null);
    let durationSource=draft, scheduleBack=details;
    const selectedDate=()=>validDate(date) && date>=api.today;
    const stillCurrent=()=>{
      const current=target ? state.workouts.find(w=>w.id===target.id) : personal ? member().templates.find(t=>t.id===personal.id) : null;
      return JSON.stringify(current)===sourceDigest;
    };
    const opts=(items,selected)=>Object.entries(items).map(([id,name])=>'<option value="'+escape(id)+'"'+(id===selected?' selected':'')+'>'+escape(name)+'</option>').join("");
    const button=(action,label,primary=false)=>'<button type="button" class="button'+(primary?' primary':'')+'" data-studio="'+action+'">'+label+'</button>';
    function panel(kicker,title,body,editing=false) {
      const tag=editing?"form":"section";
      const id=editing?' id="workout-studio-editor"':"";
      api.modal(api.modalHead(kicker,title)+'<'+tag+id+' class="dialog-body workout-studio">'+body+
        '<p class="studio-error" role="alert" hidden></p></'+tag+'>');
      return document.querySelector("#dialog .workout-studio");
    }
    function error(root,err) {
      const field=root.querySelector(".studio-error[role=alert]");
      field.hidden=false;field.textContent=err.message || String(err);field.scrollIntoView({block:"nearest"});
    }
    function click(root,action,fn) {
      root.querySelector('[data-studio="'+action+'"]')?.addEventListener("click",()=>{
        try {fn();} catch(e) {error(root,e);}
      });
    }
    const downloadButtons=button("garmin","Download Garmin .fit")+button("download","Download .zwo");
    function download(template,scheduledRow,garmin=false) {
      const row=scheduledRow || {...library.prescription(template),date:selectedDate()?date:api.today,id:"preview"};
      if (garmin) return window.RideGarminFit.download(row);
      const file=zwift.buildWorkout(row);
      const url=URL.createObjectURL(new Blob([file.xml],{type:"application/xml"}));
      const a=document.createElement("a");a.href=url;a.download=file.filename;a.click();
      setTimeout(()=>URL.revokeObjectURL(url),30000);
    }
    function workSteps(template) {
      return '<ol class="studio-step-list">'+template.steps.map(s=>'<li><b>'+escape(s.label || labels[s.kind])+'</b><span>'+escape(stepText(s,state.settings.ftp))+'</span></li>').join("")+'</ol>';
    }
    function durationControl(template,resizeButton=false) {
      let limits={min:1,max:360}, seconds=0;
      try {
        limits=library.durationLimits(resizeButton ? template : durationSource);
        seconds=library.metrics(template).seconds;
      } catch (failure) {if (!resizeButton) throw failure;}
      const minutes=seconds/60;
      const bounds=limits.min+" to "+limits.max;
      return '<div class="studio-duration"><label class="field">Duration (minutes)<input type="number" inputmode="numeric" min="'+limits.min+'" max="'+limits.max+'" step="1" data-studio-duration '+
        (seconds && Number.isInteger(minutes)?'value="'+minutes+'"':seconds?'placeholder="'+clock(seconds)+' currently"':'')+
        '></label>'+(resizeButton?button("resize","Resize workout"):"")+
        '<p class="studio-hint">Choose a whole minute from '+bounds+'.</p><p class="studio-error" data-duration-error role="status" hidden></p></div>';
    }
    function bindDuration(root,onResize,actions=[],manual=false) {
      const input=root.querySelector("[data-studio-duration]");
      if (!input) return;
      const message=root.querySelector("[data-duration-error]");
      const controls=actions.map(action=>root.querySelector('[data-studio="'+action+'"]')).filter(Boolean);
      function resize() {
        let detail="";
        try {
          if (!input.value || !input.validity.valid) throw Error("Enter a whole number from "+input.min+" to "+input.max+" minutes.");
          onResize(input.valueAsNumber);
        } catch (failure) {detail=failure.message;}
        input.setAttribute("aria-invalid",String(Boolean(detail)));
        message.textContent=detail;
        message.hidden=!detail;
        for (const control of controls) control.disabled=Boolean(detail);
      }
      if (manual) click(root,"resize",resize);
      else input.addEventListener("input",resize);
      input.addEventListener("keydown",event=>{
        if (event.key==="Enter") {event.preventDefault();resize();}
      });
    }
    function setDuration(minutes) {
      draft=library.resizeDuration(durationSource,minutes);
      return draft;
    }
    function duplicate() {
      draft=library.copyTemplate(draft);durationSource=draft;target=null;personal=null;replaceId="";sourceDigest="null";fallback=false;
      if (!selectedDate()) date=api.today;
      editor();
    }
    function details() {
      const mutable=!target || canEditScheduled(state,target,api.today);
      let shown=draft;
      if (target) {
        try {shown=fromWorkout(target);} catch {shown=null;}
      }
      const desc=target?.notes || shown?.description || "";
      const source=shown && library.sourceFor(shown.id);
      const sourceLink=source ? '<p><a href="'+escape(source.url)+'" target="_blank" rel="noopener noreferrer">Published '+escape(source.team)+' workout</a></p>' : "";
      const content=shown ? summary(shown,state.settings.ftp)+workSteps(shown) :
        '<p>'+escape(api.duration(target.minutes))+' · '+escape(target.type)+'</p>'+
        (target.type==="rest" ? "" : '<p class="studio-note">This session has written instructions. Customize it to choose structured power targets.</p>');
      const root=panel(target?"Scheduled workout":personal?"My workouts":"Workout library",target?.title || draft.name,
        '<p class="studio-description">'+escape(desc)+'</p>'+sourceLink+(!target?durationControl(draft):"")+'<div data-duration-preview>'+content+'</div><div class="dialog-actions">'+
        (shown && (!target || !target.done && target.type!=="rest" && !target.plannedRide && target.followUp?.choice!=="replace")?downloadButtons:"")+
        (api.canEdit() ? (target && mutable ? button("remove","Remove from calendar") : "")+
          (mutable ? button("edit",personal||target?"Edit workout":"Customize"):"")+button("duplicate",fallback?"Create similar workout":"Duplicate")+
          (!target ? button("schedule","Add to calendar",true):"") : "")+'</div>');
      bindDuration(root,minutes=>{
        setDuration(minutes);
        root.querySelector("[data-duration-preview]").innerHTML=summary(draft,state.settings.ftp)+workSteps(draft);
      },["edit","duplicate","schedule","download","garmin"]);
      click(root,"edit",()=>editor());click(root,"duplicate",duplicate);click(root,"schedule",()=>{scheduleBack=details;schedule();});
      click(root,"garmin",()=>download(draft,target,true));
      click(root,"download",()=>download(draft,target));click(root,"remove",()=>review(true));
    }
    function stepFields(s,i) {
      const v=(key,caption,kind)=>{
        const isTime=kind==="time";
        return '<label class="field">'+caption+'<input data-value="'+key+'" '+(isTime?'type="text" required':'type="number" required min="'+(key==="count"?1:20)+'" max="'+(key==="count"?50:250)+'" step="'+(key==="count"?"1":"any")+'"')+
          ' value="'+escape(isTime&&Number.isFinite(s[key]) ? clock(s[key]) : s[key])+'"></label>';
      };
      const rpm=(key,caption)=>'<label class="field">'+caption+'<input data-cadence="'+key+'" type="number" min="30" max="200" step="1" placeholder="Optional" value="'+escape(s[key]??"")+'"></label>';
      const cadenceFields=s.kind==="repeat" ? rpm("onCadence","Work rpm")+rpm("offCadence","Recovery rpm") : rpm("cadence","Cadence (rpm)");
      const fields=s.kind==="repeat" ? v("count","Repeats")+v("onSeconds","Work (m:ss)","time")+v("onPower","Work % FTP")+
        v("offSeconds","Recovery (m:ss)","time")+v("offPower","Recovery % FTP") :
        v("seconds","Duration (m:ss)","time")+(s.power==null ? v("from","Start % FTP")+v("to","Finish % FTP") : v("power","% FTP"));
      return '<fieldset class="studio-step" data-step="'+i+'"><legend>Step '+(i+1)+'</legend><div class="studio-step-heading">'+
        '<label class="field">Step type<select data-kind>'+opts(labels,s.kind)+'</select></label>'+
        '<label class="field">Step name<input maxlength="80" data-label value="'+escape(s.label||"")+'" placeholder="'+labels[s.kind]+'"></label></div>'+
         '<div class="studio-step-inputs">'+fields+'</div><details'+(s.cadence||s.onCadence||s.offCadence?' open':'')+'><summary>Cadence targets</summary><div class="studio-step-inputs">'+cadenceFields+'</div></details><div class="studio-row-actions">'+
        [['up','Move up',i===0],['down','Move down',i+1===draft.steps.length],['remove','Remove step',false]].map(([id,label,disabled])=>
          '<button type="button" class="studio-link" data-row="'+id+'" aria-label="'+label+' '+(i+1)+'"'+(disabled?' disabled':'')+'>'+label+'</button>').join("")+'</div></fieldset>';
    }
    function editor(focus) {
      if (!api.canEdit() || (target && !canEditScheduled(state,target,api.today))) {details();return;}
      const old=document.querySelector("#dialog .dialog-scroll")?.scrollTop ?? 0;
      const form=panel("Workout creator",target?"Edit scheduled workout":personal?"Edit workout":"Create a workout",
        (target?.adaptive ? '<p class="studio-note">Editing the original '+escape(draft.name)+'. The calendar currently shows '+escape(target.title)+' ('+
          escape(api.duration(target.minutes))+'). '+escape(target.adaptive.reason)+'</p>' : '')+
        (fallback?'<p class="studio-note">The original ride has written instructions. Use these starter steps to set power targets for the new version.</p>':'')+
        '<div class="field-grid"><label class="field">Workout name<input name="name" maxlength="80" required value="'+escape(draft.name)+'"></label>'+
        '<label class="field">Training focus<select name="focus">'+opts(library.focuses,draft.focus)+'</select></label></div>'+
        '<label class="field">Description<textarea name="description" rows="2" maxlength="1000">'+escape(draft.description)+'</textarea></label>'+
        durationControl(draft,true)+'<div data-studio-profile></div><h3>Workout steps</h3><div class="studio-steps">'+draft.steps.map(stepFields).join("")+'</div>'+
        '<div class="studio-add"><label class="field">New step<select data-new-kind>'+opts(labels,"steady")+'</select></label>'+button("addStep","Add step")+'</div>'+
        '<div class="dialog-actions">'+(target?button("remove","Remove from calendar"):"")+downloadButtons+
        button("save",target?"Save as new workout":"Save workout",!target)+button("schedule",target?"Review calendar edit":"Review schedule",!!target)+'</div>',true);
      const root=form;
      function update() {
        draft.name=form.elements.name.value;draft.description=form.elements.description.value;draft.focus=form.elements.focus.value;
        for (const field of form.querySelectorAll("[data-step]")) {
          const step=draft.steps[Number(field.dataset.step)];
          const label=field.querySelector("[data-label]").value.trim();
          if (label) step.label=label;else delete step.label;
          for (const el of field.querySelectorAll("[data-cadence]")) {
            if (el.value==="") delete step[el.dataset.cadence]; else step[el.dataset.cadence]=el.valueAsNumber;
          }
          for (const el of field.querySelectorAll("[data-value]")) {
            const k=el.dataset.value;
            step[k]=k==="seconds" || k.endsWith("Seconds") ? parseClock(el.value) : Number(el.value);
          }
        }
      }
      function profile() {
        const view=form.querySelector("[data-studio-profile]");
        try {view.innerHTML=summary(library.validateTemplate(draft),state.settings.ftp);root.querySelector(".studio-error[role=alert]").hidden=true;}
        catch {view.innerHTML='<p class="studio-note">Complete the workout name and step targets to see the power profile.</p>';}
      }
      function ready() {update();if (!form.reportValidity()) return false;draft=library.validateTemplate(draft);return true;}
      profile();
      form.addEventListener("input",event=>{if (!event.target.matches("[data-studio-duration]")) {update();profile();}});
      form.addEventListener("submit",e=>e.preventDefault());
      form.addEventListener("change",e=>{
        if (!e.target.matches("[data-kind]")) return;
        update();const i=Number(e.target.closest("[data-step]").dataset.step);
        const oldLabel=draft.steps[i].label;
        draft.steps[i]=defaultStep(e.target.value);if(oldLabel)draft.steps[i].label=oldLabel;
        editor('[data-step="'+i+'"] [data-kind]');
      });
      form.addEventListener("click",e=>{
        const b=e.target.closest("[data-row]");if(!b)return;
        update();const i=Number(b.closest("[data-step]").dataset.step),op=b.dataset.row;
        let index=i;
        if (op==="remove") {draft.steps.splice(i,1);index=Math.min(i,draft.steps.length-1);}
        else {index=i+(op==="up"?-1:1);const [s]=draft.steps.splice(i,1);draft.steps.splice(index,0,s);}
        editor(index<0?"[data-new-kind]":'[data-step="'+index+'"] [data-kind]');
      });
      click(root,"addStep",()=>{update();if(draft.steps.length>=80)throw Error("A workout can contain up to 80 steps.");
        draft.steps.push(defaultStep(form.querySelector("[data-new-kind]").value));editor('[data-step="'+(draft.steps.length-1)+'"] [data-kind]');});
      bindDuration(root,minutes=>{
        if (!ready()) return;
        durationSource=draft;
        setDuration(minutes);
        editor("[data-studio-duration]");
      },[],true);
      click(root,"remove",()=>{replaceId=target.id;review(true);});
      click(root,"schedule",()=>{if(ready()){durationSource=draft;scheduleBack=editor;schedule();}});click(root,"download",()=>{if(ready())download(draft);});
      click(root,"garmin",()=>{if(ready())download(draft,null,true);});
      click(root,"save",()=>{
        if (!ready() || !api.canEdit()) return;
        if(!stillCurrent())throw Error("This workout changed. Reopen it before saving edits.");
        const custom=personal && !target ? {...draft,id:personal.id} : {...draft,id:library.newId()};
        const updated=library.saveTemplate(member(),custom);
        if(!api.applyPlan({workouts:state.workouts,settings:{workoutLibrary:updated},expectedWorkouts:state.workouts}))throw Error("The workout could not be saved.");
        api.close();api.notify("Saved "+custom.name+" to My workouts.");
      });
      if (focus) {
        form.querySelector(".dialog-scroll").scrollTop=old;
        const control=form.querySelector(focus);control?.focus({preventScroll:true});control?.scrollIntoView({block:"nearest"});
      }
    }
    let pickerSearch="", pickerCategory="";
    function chooseCalendarWorkout() {
      const groups=calendarWorkoutGroups(initialLibrary.templates);
      const templatesById=new Map(all.map(template=>[template.id,template]));
      const markup=groups.map(([key,label,templates])=>
        '<section data-picker-group="'+escape(key)+'"><h3>'+escape(label)+'</h3><div class="calendar-picker-grid">'+templates.map(template=>{
          const facts=library.metrics(template);
          return '<button type="button" class="calendar-picker-option" data-picker-template="'+escape(template.id)+'" data-type="'+
            escape(library.zones[template.focus])+'"><strong>'+escape(template.name)+'</strong><small>'+
            escape(api.duration(facts.minutes))+' · IF '+facts.ifactor.toFixed(2)+' · '+Math.round(facts.tss)+' TSS</small></button>';
        }).join("")+'</div></section>').join("");
      const root=panel("Training calendar","Choose a workout",
        '<p class="studio-description">'+escape(dateLabel(selectedDate()?date:api.today))+'</p>'+
        '<div class="calendar-picker-filters"><label class="field">Search workouts<input type="search" name="picker-search" value="'+escape(pickerSearch)+'"></label>'+
        '<label class="field">Category<select name="picker-category">'+opts(Object.fromEntries([["","All categories"],...groups.map(([key,label])=>[key,label])]),pickerCategory)+
        '</select></label></div><div class="calendar-picker-groups">'+markup+'</div>'+
        '<p data-picker-empty hidden>No workouts match those filters.</p><div class="dialog-actions">'+button("back",draft?"Back":"Cancel")+'</div>');
      const categories=root.querySelector('[name="picker-category"]');
      const search=root.querySelector('[name="picker-search"]');
      function filter() {
        pickerSearch=search.value;
        pickerCategory=categories.value;
        const query=pickerSearch.trim();
        let found=false;
        for (const group of root.querySelectorAll("[data-picker-group]")) {
          let hasMatch=false;
          for (const option of group.querySelectorAll("[data-picker-template]")) {
            option.hidden=!library.matchesSearch(templatesById.get(option.dataset.pickerTemplate),query);
            hasMatch||=!option.hidden;
          }
          group.hidden=!hasMatch || Boolean(pickerCategory && group.dataset.pickerGroup!==pickerCategory);
          found||=!group.hidden;
        }
        root.querySelector("[data-picker-empty]").hidden=found;
      }
      search.addEventListener("input",filter);
      categories.addEventListener("change",filter);
      filter();
      for (const option of root.querySelectorAll("[data-picker-template]")) option.addEventListener("click",()=>{
        const chosen=templatesById.get(option.dataset.pickerTemplate);
        if (!chosen) return;
        personal=initialLibrary.templates.find(template=>template.id===chosen.id);
        sourceDigest=JSON.stringify(personal || null);
        durationSource=draft=structuredClone(chosen);
        keep=keepByDefault;
        schedule();
        document.querySelector('#dialog [name="date"]')?.focus();
      });
      click(root,"back",draft?schedule:api.close);
      search.focus();
    }
    function keepControl(preview=false) {
      return '<label class="studio-check"><input type="checkbox" '+(preview?'data-preview-keep':'name="keep"')+
        (keep?' checked':'')+' aria-describedby="studio-keep-help">Keep workout as written</label>'+
        '<p class="studio-hint" id="studio-keep-help">Pin the duration and power targets you chose. Other flexible rides can adapt to this effort. Uncheck to let Switchback adjust this workout too.</p>';
    }
    function schedule() {
      if (!api.canEdit()) return;
      if (!stillCurrent()) {api.notify("This workout changed. Reopen it to use the current version.");return;}
      if (fromCalendar && !draft) {chooseCalendarWorkout();return;}
      const rows=state.workouts.filter(w=>w.date===date && !adaptive.isPaused(w));
      const recorded=recordings(state);
      const candidates=rows.filter(w=>canEditScheduled(state,w,api.today,recorded));
      if (!target && !candidates.some(w=>w.id===replaceId)) replaceId="";
      const options={'':rows.length?"Add another workout":"Add a workout"};
      for (const w of candidates) options[w.id]="Replace "+w.title+" · "+api.duration(w.minutes);
      const availability=adaptive.dayAvailability(adaptive.planForDate(adaptive.seasonPlans(state.settings),date),date);
      const away=availability?.timeOff || rows.some(adaptive.isAwayMarker);
      const notes=[away?"This date is reserved for time off. Choose another date or edit the break.":availability?.minutes===0?"Your plan has a rest day on this date.":"",
        (recorded.get(date)||[]).length?"This day includes a recorded ride. Adding a workout keeps it as a separate session.":""].filter(Boolean);
      const root=panel(fromCalendar?"Training calendar":"Schedule workout",draft.name,(fromCalendar?button("choose","Choose another workout"):"")+
        '<p class="studio-description">'+escape(fromCalendar?draft.description:library.focuses[draft.focus])+'</p>'+
        durationControl(draft)+
        '<div class="field-grid"><label class="field">Workout date<input name="date" type="date" min="'+api.today+'" value="'+escape(date)+'"'+(target?' disabled':'')+'></label>'+
        '<label class="field">Calendar action<select name="replace"'+(target?' disabled':'')+'>'+opts(options,replaceId)+'</select></label></div>'+
        (rows.length?'<details class="studio-scheduled"><summary>'+rows.length+' scheduled '+(rows.length===1?'entry':'entries')+'</summary><ul>'+
          rows.map(w=>'<li>'+escape(w.title)+' · '+escape(api.duration(w.minutes))+'</li>').join("")+'</ul></details>':'')+
        notes.map(n=>'<p class="studio-note">'+escape(n)+'</p>').join("")+keepControl()+
        '<div class="dialog-actions">'+button("back",fromCalendar?"Cancel":"Back")+button("review","Preview changes",true)+'</div>');
      if (fromCalendar) click(root,"choose",chooseCalendarWorkout);
      root.querySelector('[name="date"]').addEventListener("change",e=>{date=e.target.value;replaceId="";schedule();});
      root.querySelector('[name="replace"]').addEventListener("change",e=>{replaceId=e.target.value;});
      root.querySelector('[name="keep"]').addEventListener("change",e=>{keep=e.target.checked;});
      if (away) root.querySelector('[data-studio="review"]').disabled=true;
      bindDuration(root,setDuration,away ? [] : ["review"]);
      click(root,"back",fromCalendar?api.close:()=>scheduleBack());click(root,"review",()=>review(false));
    }
    function review(remove) {
      if (!api.canEdit()) return;
      function projection() {
        if (!stillCurrent()) throw Error("This workout changed. Reopen it before changing the calendar.");
        return {...schedulePreview(state,draft,{date,replaceId,keep,remove},api.today),
          expectedWorkouts:state.workouts,expectedActivities:state.activities,expectedWellness:state.wellness,
          settings:JSON.stringify(state.settings),today:api.today};
      }
      let reviewed=projection();
      function previewMarkup(result,model) {
        const chosen=result.selected;
        let body='';
        if (remove) body='<p>Remove <strong>'+escape(result.previous.title)+'</strong> from '+escape(dateLabel(date))+'?</p>';
        else {
          let visual="";
          if (chosen.type!=="rest") {
            try {visual=summary(fromWorkout(chosen),state.settings.ftp,model);}
            catch {visual='<p>'+escape(api.duration(chosen.minutes))+' · '+Math.round(planner.stress(chosen))+' estimated TSS</p>';}
          }
          let delivery;
          if (chosen.type==="rest") delivery="A rest day has no workout steps to export.";
          else if (zwift.scheduledForZwift(chosen) || (chosen.rideMode==="outdoor" && state.settings.outdoorDelivery)) {
            delivery="Intervals.icu can send this workout to Garmin Connect or Zwift once scheduled. Enable planned workout uploads for the ride type you want.";
          } else delivery="This session stays on your calendar. Download a file for your device or enable outdoor delivery in Settings.";
          const alt=result.alternative;
          const advice=alt ? '<p class="studio-note"><strong>Adaptive option · '+escape(alt.title)+
            (alt.minutes?' · '+escape(api.duration(alt.minutes))+' · '+Math.round(alt.tss)+' TSS':'')+
            '</strong><br>'+escape(alt.reason)+' Uncheck “Keep workout as written” to preview this option.</p>' :
            result.reason ? '<p class="studio-note"><strong>Adjusted from '+escape(draft.name)+'</strong><br>'+escape(result.reason)+'</p>' : '';
          body='<p class="studio-description">'+escape(dateLabel(date))+' · '+(result.previous?'Replaces '+escape(result.previous.title):'Additional calendar session')+'</p>'+
            '<h3 data-scheduled-choice>'+(chosen.pinned?'Pinned':result.reason?'Adjusted':'Flexible')+' · '+escape(chosen.title)+'</h3>'+advice+visual+
            '<p class="studio-hint">'+delivery+'</p>';
        }
        const changes=result.changes.length ? '<details class="studio-scheduled" open><summary>'+result.changes.length+' other calendar '+(result.changes.length===1?'change':'changes')+'</summary><ul>'+
          result.changes.map(c=>'<li><strong>'+escape(dateLabel(c.date))+'</strong> · '+(c.reasonOnly ? escape(c.toTitle)+' · '+escape(c.reason) :
            escape(c.fromTitle)+' ('+escape(api.duration(c.fromMinutes))+') → '+escape(c.toTitle)+' ('+escape(api.duration(c.toMinutes))+')')+'</li>').join("")+'</ul></details>' : '<p class="studio-hint">No other workout changes.</p>';
        return body+changes;
      }
      const action=remove?"Remove workout":reviewed.previous?"Replace workout":"Add workout";
      const root=panel("Calendar preview",action,(remove?"":durationControl(draft)+keepControl(true))+'<div data-duration-preview aria-live="polite" aria-relevant="additions text"></div>'+
        '<div class="dialog-actions">'+button("back","Back")+(remove?"":downloadButtons)+button("apply",action,true)+'</div>');
      function renderPreview() {
        // Inspect the same prescription as the downloads, including any adaptive replacement.
        const model=!remove && window.RideProfile?.targets(reviewed.selected,state.settings.ftp);
        const preview=root.querySelector("[data-duration-preview]");
        preview.innerHTML=previewMarkup(reviewed,model);
        const plot=preview.querySelector("[data-power-preview]");
        if (plot) window.RideProfile.mount(plot,[model]);
        for (const action of ["download","garmin"]) {
          const button=root.querySelector('[data-studio="'+action+'"]');
          if (button) button.hidden=reviewed.selected?.type==="rest";
        }
      }
      renderPreview();
      function refreshPreview() {
        reviewed=projection();
        renderPreview();
      }
      bindDuration(root,minutes=>{
        setDuration(minutes);
        refreshPreview();
      },["apply","download","garmin"]);
      const pin=root.querySelector("[data-preview-keep]");
      pin?.addEventListener("change",()=>{
        const previous=keep;
        keep=pin.checked;
        try {refreshPreview();}
        catch (failure) {keep=pin.checked=previous;error(root,failure);}
      });
      click(root,"garmin",()=>download(draft,reviewed.selected,true));
      click(root,"download",()=>download(draft,reviewed.selected));
      click(root,"back",()=>remove ? details() : schedule());click(root,"apply",()=>{
        if(!api.canEdit())return;
        if(reviewed.today!==api.today || reviewed.expectedWorkouts!==state.workouts || reviewed.expectedActivities!==state.activities ||
          reviewed.expectedWellness!==state.wellness || reviewed.settings!==JSON.stringify(state.settings)) throw Error("The calendar changed. Go back and preview again.");
        const {workouts,expectedWorkouts,expectedActivities,expectedWellness}=reviewed;
        if(!api.applyPlan({workouts,expectedWorkouts,expectedActivities,expectedWellness}))throw Error("The calendar could not be saved. Review the workout again.");
        api.close();
        if (fromCalendar) options.onScheduled?.(date);
        api.notify((remove?"Removed "+reviewed.previous.title:"Scheduled "+reviewed.selected.title)+" · "+dateLabel(date));
      });
    }
    if (fromCalendar) schedule();
    else if (["edit","create","duplicate"].includes(options.mode) && api.canEdit()) editor();
    else details();
  }
  return {open,chart,zoneIndex,zoneDurations,workoutZoneTimes,recordings,canEditScheduled,schedulePreview,parseClock};
});
