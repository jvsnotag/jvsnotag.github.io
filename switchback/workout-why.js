/* Describe the saved prescription. Only live previews have the inputs to
   explain a particular budget or review. Opening a ride never replans it. */
(function(root,factory) {
  if (typeof module==="object" && module.exports) module.exports=factory(require("./planner.js"),
    require("./plan-builder.js"),require("./ride-profile.js"),require("./workout-library.js"));
  else root.RideWorkoutWhy=factory(root.RidePlanner,root.RidePlanBuilder,root.RideProfile,root.RideWorkoutLibrary);
})(globalThis,function(planner,builder,profile,library) {
  "use strict";
  const purpose={
    recovery:"A light spin keeps your legs moving while adding little training stress.",
    endurance:"Steady riding builds the ability to hold a comfortable pace for longer.",
    tempo:"Tempo builds the ability to sustain a brisk pace below threshold.",
    sweetSpot:"Sweet spot intervals let you accumulate sustained work just below threshold.",
    threshold:"Repeats close to your threshold help you practice holding a strong, even pace.",
    overUnder:"Alternating above and below threshold lets you practice settling back into pace after a surge.",
    vo2:"Short efforts above threshold target aerobic power. The easier gaps let you repeat the effort.",
    anaerobic:"Short, hard repeats train your ability to respond to repeated attacks.",
    sprint:"Brief sprints target peak power. Easy riding between efforts helps keep each sprint sharp.",
    climbing:"Sustained climbing efforts train you to pace a long ascent.",
    cadence:"Changes in cadence let you practice smooth pedaling at different leg speeds.",
    strengthEndurance:"Low-cadence efforts practice pushing a bigger gear at a controlled power.",
    timeTrial:"Long, steady efforts let you practice even pacing in your time trial position.",
    raceSim:"Changes of pace simulate the demands of a race, including surges and settling back in.",
    openers:"Short accelerations rehearse race pace with little sustained hard work.",
    microbursts:"Rapid changes in power train your ability to repeat short surges with limited recovery.",
    durability:"Work later in the ride lets you practice holding power as fatigue builds.",
    race:"A Zwift race supplies the hard effort. The pace and training stress will depend on the group."
  };
  const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
  const round=n=>Number(n.toFixed(1));
  const time=s=>s%60===0 ? s/60+" min" : s<60 ? s+" sec" : Math.floor(s/60)+" min "+s%60+" sec";
  function focusOf(base) {
    if (base.structure) return base.structure.focus;
    if (base.title==="Zwift race") return "race";
    if (/sweet spot/i.test(base.title)) return "sweetSpot";
    if (/openers/i.test(base.title)) return "openers";
    return base.type;
  }

  function describeDose(w) {
    const load=w.type==="rest" || Number.isFinite(w.tss) || w.ifactor>0 ? " · "+round(planner.stress(w))+" TSS" : "";
    return library.displayTitle(w)+" · "+time(Math.round(w.minutes*60))+load;
  }

  function impact(w,base) {
    if (w.type==="rest") return "The full session has been set aside for recovery.";
    const from=planner.stress(base),to=planner.stress(w);
    if (!(from>0 && to>0) || from===to) return "";
    const percent=Math.round(Math.abs(to-from)/from*100);
    if (!percent) return "";
    const change=to<from ? "lower" : "higher";
    const consistent=base.structure?.steps.find(step=>step.kind==="repeat");
    const next=w.structure?.steps.find(step=>step.kind==="repeat");
    const kept=consistent && next && consistent.onPower===next.onPower && consistent.onSeconds===next.onSeconds;
    return "Estimated training stress is "+percent+"% "+change+"."+
      (kept && consistent.count>next.count ? " Fewer repeats keep the same work interval length and power." : "");
  }

  function blocks(model,intervals) {
    if (!model || model.parts.some(p=>p.free)) return "";
    // Use the same targets as the graph and export. Don't infer intervals
    // from the workout title, average power or the intensity factor.
    const steady=model.parts.filter(p=>p.from===p.to);
    const peak=steady.reduce((best,p)=>Math.max(best,p.from),0);
    const top=steady.filter(p=>p.from===peak);
    if (!top.length) return "";
    const target=peak+"% FTP"+(model.ftp ? " ("+Math.round(peak*model.ftp/100)+" W at your current FTP)" : "");
    const cadences=[...new Set(top.map(p=>p.cadence).filter(Boolean))];
    if (cadences.length===2 && top.length===steady.length)
      return "Switch between "+cadences.join(" and ")+" rpm while holding "+target+".";
    const seconds=top.reduce((n,p)=>n+p.seconds,0);
    if (seconds===model.end) return "Hold "+target+" for "+time(seconds)+".";
    if (top.length===1) return "The highest steady block lasts "+time(seconds)+" at "+target+".";
    const same=top.every(p=>p.seconds===top[0].seconds);
    const gap=top[1].a-top[0].b;
    const spacing=gap>0 && top.every((p,i)=>!i || p.a-top[i-1].b===gap);
    const split=top.length+(same ? " × "+time(top[0].seconds) : " efforts");
    const detail=intervals && intervals.reps===top.length ?
      (intervals.cap===intervals.effort ? " Each effort is capped at "+intervals.cap+" min." : "")+
        " This leaves room for a warm-up, "+intervals.gap+" min between efforts and a cool-down." :
      spacing ? " You have "+time(gap)+" between efforts to settle back into rhythm." : "";
    return "Splitting the work into "+split+" gives you "+time(seconds)+" at "+target+"."+detail;
  }

  function timing(decision) {
    const {slot,weekBudget,share,scale,limit,minutes}=decision;
    return "Of the week's "+Math.round(weekBudget)+" min, this "+slot+" min slot gets a share of "+round(share)+" min."+
      (scale<1 ? " The training cycle uses "+Math.round(100*scale)+"% of that share." : "")+
      (limit ? " The remaining weekly "+limit+" budget reduces it further." : "")+
      " Rounding down to five-minute blocks gives "+minutes+" min.";
  }

  function plannedTime(slot,base) {
    const {weeklyHours,minutes,scale,upper}=slot;
    const budget=weeklyHours+" "+(weeklyHours===1?"hour":"hours");
    return "You have "+minutes+" min available within a weekly budget of "+budget+". "+
      (scale<1 ? "The training cycle uses "+Math.round(100*scale)+"% of this day's share. " : "")+
      (base.minutes===upper ? "That allows "+upper+" min in five-minute blocks." :
        "This ride uses "+base.minutes+" min of the "+upper+" min limit. Recent riding and other commitments can reduce that limit.");
  }

  function explain(w,{plan,ftp,preview,decision}={}) {
    if (!w || w.plannedRide || w.fixed || w.type==="race" || w.type==="strength" || w.followUp?.choice==="replace") return null;
    const change=w.adaptive,base=change?.base || w;
    // Legacy interval plans may predate plan IDs. A supported power profile
    // lets us explain their targets without attributing them to a schedule.
    const model=profile.targets(base,ftp);
    const generated=base.structure ? base.structure.templateId==="generated-"+base.structure.focus :
      w.estimated!==false && (/^(builder|plan|demo-workout)-/.test(w.id) ||
        (model?.parts.length>1 && ["tempo","threshold","vo2"].includes(base.type)));
    if (!change && !generated && !preview) return null;
    const focus=focusOf(base);
    if (!Object.hasOwn(purpose,focus) || !(base.minutes>0)) return null;
    const slot=generated && builder.explainSlot(w,plan);
    const choice=preview?.focusReason || slot?.choice;
    const summary=change?.reason || choice || purpose[focus];
    const rows=[];
    function add(label,value) {
      if (value && value!==summary) rows.push([label,value]);
    }
    if (change) {
      add("Original",describeDose(base));
      add("Now",describeDose(w));
      add("Effect",impact(w,base));
      add("Original focus",choice || (generated && purpose[focus]));
    }
    if (generated || preview) {
      if (!slot && !preview && w.phase) {
        const phase=/^recovery/i.test(w.phase) ? "The emphasis is on absorbing the previous training block." :
          /^taper/i.test(w.phase) ? "The aim is to arrive fresh for the event." :
          /^base/i.test(w.phase) ? "The aim is to build an aerobic foundation for harder training." :
          /^build/i.test(w.phase) ? "This block develops the power you can sustain as the plan progresses." :
          /^(race prep|specialty)/i.test(w.phase) ? "This block practices the demands of your event." : "";
        if (phase) add("Plan phase",w.phase+" · "+phase);
      }
      const duration=decision ? timing(decision) : preview?.durationNote || (slot ? plannedTime(slot,base) : "");
      add(change ? "Original time" : "Time available",duration);
      add("Ride reviews",preview?.progressNote || decision?.progressNote);
      if (choice && !slot) add(change ? "Original goal" : "Training goal",purpose[focus]);
      const target=blocks(model,slot?.intervals);
      add(change ? "Original targets" : "Power targets",target);
      if (!target && !choice && !rows.length) add("Training time",describeDose(base));
    }
    if (w.pinned) add("Pinned version","This workout stays as selected until you allow automatic changes again.");
    return {title:change ? "Why this changed" : "Why this workout?",summary,rows};
  }

  function render(w,options) {
    const why=explain(w,options);
    if (!why) return "";
    const intro='<span class="why-intro">'+esc(why.summary)+'</span>';
    const compact=options?.compact;
    return '<details class="workout-why"><summary><strong>'+why.title+'</strong>'+(compact?"":intro)+'</summary>'+
      (compact?intro:"")+'<dl>'+why.rows.map(([label,value])=>'<div><dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd></div>').join("")+
      '</dl></details>';
  }
  return {explain,render};
});
