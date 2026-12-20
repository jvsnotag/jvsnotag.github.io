/* The calendar and the unattended planner use the same time-away rules.
   This dialog holds a preview only. Apply commits one reversible calendar edit. */
(function(root) {
  "use strict";
  const days=(a,b)=>1+Math.round((Date.parse(b)-Date.parse(a))/86400000);
  const count=(n,label)=>n+" "+label+(n===1?"":"s");
  function open({state,today,selected,editDate,modal,modalHead,applyPlan,replan,toast,undo,close,escape,fmt}) {
    const A=root.RideAdaptive, P=root.RidePlanner;
    const {workouts,activities,wellness}=state, settings=JSON.stringify(state.settings);
    const timeZone=P.clock.zone(state.settings);
    const $=selector=>document.querySelector(selector);
    const periods=A.awayPeriods(workouts).filter(p=>p.endDate>=today);
    const plans=A.seasonPlans(state.settings);
    const breaks=plans.flatMap(p=>p.timeOff || []).filter(p=>p.endDate>=today).sort((a,b)=>a.startDate.localeCompare(b.startDate));
    const initial=selected>today ? selected : today;
    const date=d=>fmt(d,{month:"short",day:"numeric",year:"numeric"});
    const range=p=>date(p.startDate)+(p.startDate===p.endDate?"":" – "+date(p.endDate));
    const note=(m,t)=>{
      const n=Math.round(m), h=Math.floor(n/60);
      return (h?h+"h"+(n%60?" "+n%60+"m":""):n+" min")+" · "+Math.round(t)+" TSS";
    };
    const dose=w=>w.type==="rest" ? "Rest" : note(w.minutes,P.stress(w));
    function stale() {
      if (workouts===state.workouts && activities===state.activities && wellness===state.wellness &&
          settings===JSON.stringify(state.settings) && timeZone===P.clock.zone(state.settings) && today===P.clock.day(Date.now(),timeZone)) return false;
      close();
      toast("Your training data or date changed. Open Time away again to review the new forecast.");
      return true;
    }
    function editor(previous,from=previous?.startDate || initial,to=previous?.endDate || from) {
      const active=previous?.startDate<today;
      const list=periods.map((p,i)=>
        '<li><span>'+escape(range(p))+'<small>'+(p.startDate<=today?"In progress · ":"")+count(days(p.startDate,p.endDate),"day")+'</small></span>'+
        '<button type="button" class="button" data-away-edit="'+i+'" aria-label="Edit '+escape(range(p))+'">Edit</button>'+
        '<button type="button" class="button danger" data-away-remove="'+i+'" aria-label="Remove '+escape(range(p))+'">Remove</button></li>'
      ).join("");
      modal(modalHead("Training calendar",previous?"Edit time away":"Time away")+
        '<form class="dialog-body away" id="away-form">'+
        '<p>Pause flexible workouts for a vacation or a break. Both dates are included. You’ll see any conflicts before saving.</p>'+
        '<div class="field-grid"><label class="field">First day away<input type="date" id="away-start" value="'+escape(from)+
        '" required '+(active?'disabled':'autofocus min="'+today+'"')+'></label>'+
        '<label class="field">Last day away<input type="date" id="away-end" value="'+escape(to)+'" required min="'+today+'"'+(active?' autofocus':'')+'></label></div>'+
        '<p class="muted" id="away-length" role="status"></p>'+
        (active?'<p>Only today and future dates can change. Remove this break to return today.</p>':'')+
        '<p role="alert" tabindex="-1" class="away-error"></p>'+
        (previous?'<button type="button" class="button danger" id="away-remove">Remove time away</button>':
          (list?'<h3>Scheduled time away</h3><ul class="away-list">'+list+'</ul>':''))+
        (breaks.length?'<h3>From training plans</h3><p class="muted">Edit these dates in Training Plans. Changing calendar breaks leaves them in place.</p>'+
          '<ul class="away-list">'+breaks.map(p=>'<li>'+escape(range(p))+'</li>').join("")+'</ul>':'')+
        '<div class="dialog-actions"><button type="button" class="button" '+(previous?'id="away-cancel">Back':'data-close>Cancel')+'</button>'+
        '<button type="submit" class="button primary" id="away-preview">Preview changes</button></div></form>');
      const start=$("#away-start"),end=$("#away-end"),form=$("#away-form");
      const error=form.querySelector(".away-error");
      function refresh() {
        error.textContent="";
        end.min=start.value>today?start.value:today;
        end.max=start.value && start.validity.valid && start.value.length===10 ? P.addDays(start.value,365) : "";
        const n=days(start.value,end.value);
        $("#away-length").textContent=Number.isInteger(n) && n>0 && end.validity.valid ?
          count(n,"day")+" away · Adjacent breaks count as one period." : "";
      }
      start.onchange=()=>{
        if (start.value && end.value<start.value) end.value=start.value;
        refresh();
      };
      end.oninput=refresh;
      refresh();
      function review(period,remove=false) {
        if (stale()) return;
        try {
          const input=remove ? {} : {from:start.value,to:end.value};
          const candidate=A.editAway(workouts,{today,...input,previous:period,activities,timeZone,plans});
          const result=replan(candidate);
          const next=A.awayPeriods(result.workouts);
          if (JSON.stringify(next.filter(p=>p.endDate>=today))===JSON.stringify(periods))
            throw Error("Those dates are already covered. Choose other dates or edit the existing break.");
          const span=remove ? period : next.find(p=>p.startDate<=input.from && p.endDate>=input.to);
          preview(result,span,remove,()=>editor(previous,start.value,end.value));
        } catch (err) {
          error.textContent=err.message;
          error.focus();
        }
      }
      form.onsubmit=e=>{e.preventDefault();review(previous);};
      if (previous) {
        $("#away-cancel").onclick=()=>editor();
        $("#away-remove").onclick=()=>review(previous,true);
      } else {
        form.querySelectorAll("[data-away-edit]").forEach(button=>button.onclick=()=>editor(periods[button.dataset.awayEdit]));
        form.querySelectorAll("[data-away-remove]").forEach(button=>button.onclick=()=>review(periods[button.dataset.awayRemove],true));
      }
    }
    function preview(result,span,remove,back) {
      const before=new Map(workouts.map(w=>[w.id,w]));
      const changed=[],nextWeek=[];
      let paused=0;
      const effective=remove ? span : A.trainingBreaks(result.workouts,plans).find(p=>
        p.startDate<=span.startDate && p.endDate>=span.endDate);
      const first=P.addDays(effective.endDate,1), through=P.addDays(first,6);
      const future=result.workouts.filter(w=>w.date>=today && !w.done && !A.isAwayMarker(w) &&
        w.followUp?.choice!=="replace").sort((a,b)=>a.date.localeCompare(b.date));
      for (const w of future) {
        const prior=before.get(w.id);
        if (prior && (w.minutes!==prior.minutes || w.type!==prior.type || P.stress(prior)!==P.stress(w))) {
          if (A.isPaused(w)) paused++;
          const label=A.isPaused(w)?"Paused":w.title;
          changed.push('<li><span><strong>'+escape(date(w.date))+'</strong><small>'+escape(prior.title)+
            (prior.title!==label?" → "+escape(label):"")+'</small></span><span>'+dose(prior)+' → '+dose(w)+'</span></li>');
        }
        if (w.date>=first && w.date<=through && w.minutes>0 && w.type!=="rest" && w.type!=="strength") nextWeek.push(w);
      }
      const total=note(nextWeek.reduce((n,w)=>n+w.minutes,0),nextWeek.reduce((n,w)=>n+P.stress(w),0));
      const ride=nextWeek[0], ongoing=span.startDate<today, length=days(effective.startDate,effective.endDate);
      const combined=effective.startDate!==span.startDate || effective.endDate!==span.endDate;
      modal(modalHead("Training calendar",remove?"Remove time away?":"Review time away")+
        '<div class="dialog-body away"><p><strong>'+escape(range(span))+'</strong> · '+count(days(span.startDate,span.endDate),"day")+'</p>'+
        (remove?'<p>Future workouts will follow the current forecast. '+(ongoing?"Past days stay unchanged.":"")+'</p>':
          (combined?'<p>Including adjacent time off in your training plan, your break spans '+escape(range(effective))+'.</p>':'')+
          (paused?'<p>'+count(paused,"workout")+' will pause. Missed workouts won’t move to other days.</p>':'')+
          (length>=3?'<p>Return adjustments can ease flexible workouts for the first '+(length>=7?'two weeks':'two days')+' after your break.</p>':'')+
          '<h3>First week back</h3><p>'+escape(range({startDate:first,endDate:through}))+' · '+total+'</p>'+
          (ride?'<p class="muted">First ride · '+escape(date(ride.date))+' · '+escape(ride.title)+' · '+dose(ride)+
            (ride.adaptive?.reason?' — '+escape(ride.adaptive.reason):"")+'</p>':'<p class="muted">No cycling is scheduled in those seven days.</p>'))+
        (changed.length?'<details'+(changed.length<=8?' open':'')+'><summary>'+count(changed.length,"workout")+
          ' affected</summary><ul class="away-list">'+changed.join("")+'</ul></details>':'<p>No workout prescriptions change.</p>')+
        '<p class="away-error" role="alert" tabindex="-1"></p>'+
        '<div class="dialog-actions"><button class="button" type="button" id="away-back">Back</button>'+
        '<button type="button" id="away-apply" class="button '+(remove?'danger">Remove time away':'primary">Save time away')+'</button></div></div>');
      $("#away-back").onclick=back;
      $("#away-apply").onclick=()=>{
        if (stale()) return;
        if (!applyPlan({workouts:result.workouts,expectedWorkouts:workouts,expectedActivities:activities,expectedWellness:wellness})) {
          const alert=$("#dialog .away-error");
          alert.textContent="Time away couldn’t be saved. Check your connection and review the dates again.";
          alert.focus();
          return;
        }
        close();
        const message=remove ? "Time away removed." : "Time away saved.";
        if (undo) undo(workouts,message);
        else toast(message);
      };
    }
    editor(periods.find(p=>p.startDate<=editDate && p.endDate>=editDate));
  }
  root.RideTimeAway={open};
})(window);
