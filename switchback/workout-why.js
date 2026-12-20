/* Explain a prescription from its saved details and optional live decisions.
   Opening a ride never replans it or recalculates past readiness. */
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
    const from=planner.stress(base),to=planner.stress(w);
    if (w.type==="rest") return "The full session has been set aside for recovery."+(from ? " This removes "+round(from)+" planned TSS." : "");
    if (!(from>0 && to>0) || from===to) return "";
    const percent=Math.round(Math.abs(to-from)/from*100);
    if (!percent) return "";
    const change=to<from ? "lower" : "higher";
    const consistent=base.structure?.steps?.find(step=>step.kind==="repeat");
    const next=w.structure?.steps?.find(step=>step.kind==="repeat");
    const kept=consistent && next && consistent.onPower===next.onPower && consistent.onSeconds===next.onSeconds;
    return "Estimated stress is "+round(Math.abs(to-from))+" TSS "+change+" ("+percent+"%)."+
      (kept && consistent.count>next.count ? " Fewer repeats keep the same work interval length and power." : "")+
      (w.ifactor>0 && base.ifactor>0 && base.ifactor!==w.ifactor ?
        " The intensity factor went from "+Number(base.ifactor.toFixed(3))+" to "+Number(w.ifactor.toFixed(3))+"." : "");
  }

  function stressMath(w) {
    if (!(w.ifactor>0) || w.type==="rest") return "";
    const estimate=factor=>w.minutes/60*factor**2*100,stress=planner.stress(w);
    // Structured workouts round intensity to 3 decimals and TSS to 1.
    // Omit the formula for scores outside the resulting rounding interval.
    const error=w.structure ? 0.0005 : 0;
    if (stress<round(estimate(w.ifactor-error)) || stress>round(estimate(w.ifactor+error))) return "";
    return "Duration in hours × intensity factor squared × 100. "+
      round(w.minutes)+" min ÷ 60 × "+w.ifactor+"² × 100 ≈ "+round(stress)+" TSS."+
      (w.structure ? " The intensity factor reflects the full workout, including recovery." : "");
  }

  function blocks(model,base) {
    if (!model || model.parts.some(p=>p.free)) return "";
    // Use the same targets as the graph and export. Don't infer intervals
    // from the workout title, average power or the intensity factor.
    const steady=model.parts.filter(p=>p.from===p.to);
    const peak=steady.reduce((best,p)=>Math.max(best,p.from),0);
    const top=steady.filter(p=>p.from===peak);
    if (!top.length) return "";
    const target=peak+"% FTP"+(model.ftp ? " ("+Math.round(peak*model.ftp/100)+" W at your current FTP of "+model.ftp+" W)" : "");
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
    const band=!base.structure && /(\d+)[–-](\d+)% FTP/.exec(base.notes || "");
    const midpoint=band && (+band[1]+ +band[2])/2===peak ?
      " The target is the midpoint of "+band[1]+"–"+band[2]+"% FTP." : "";
    const detail=midpoint+(spacing ? " You have "+time(gap)+" between efforts." : "");
    return "Splitting the work into "+split+" gives you "+time(seconds)+" at "+target+"."+detail;
  }

  const num=value=>Number(value.toFixed(2));
  const point=value=>num(value)+" load points";
  const splitLoad=(total,recorded)=>num(recorded)+" recorded + "+num(total-recorded)+" planned = "+point(total);
  const days=n=>n+(n===1?" day":" days");
  function rideTime(minutes) {
    const m=Math.round(minutes),h=Math.floor(m/60);
    return h ? h+"h"+(m%60 ? " "+m%60+"m" : "") : m+" min";
  }
  function weekEvidence(week,w,add) {
    const {minutes,load,plannedMinutes,plannedLoad,baseline,next}=week;
    const change=(value,usual)=>{
      const delta=Math.round((value/usual-1)*100);
      return delta ? Math.abs(delta)+"% "+(delta<0?"less":"more") : "unchanged";
    };
    const total=(m,t)=>rideTime(m)+" · "+Math.round(t)+" TSS";
    const withRide=minutes+w.minutes,stress=load+planner.stress(w);
    add("Cycling so far",total(minutes,load)+" recorded this week. The previous four weeks averaged "+
      total(baseline.minutes,baseline.load)+". Totals include estimated stress.");
    add("With this ride",total(withRide,stress)+" if this is your only remaining ride. Riding time is "+
      change(withRide,baseline.minutes)+" and stress is "+change(stress,baseline.load)+" compared with that average.");
    if (plannedMinutes) add("Still scheduled",total(plannedMinutes,plannedLoad)+
      " is also on your calendar. Completing everything brings the week to "+total(withRide+plannedMinutes,stress+plannedLoad)+".");
    if (next) add("The following day",next.kind==="rest" ? "Rest is scheduled. Add a planned ride if you intend to join a group." :
      (next.kind==="easy" ? "Easy ride" : "Fixed ride")+" · "+total(next.minutes,next.load)+
      (next.ifactor>0 ? " at "+num(next.ifactor)+" IF." : "."));
  }
  function contributions(parts=[]) {
    if (!parts.length || (parts.length===1 && ["recorded","planned"].includes(parts[0].source))) return "";
    return parts.map(p=>{
      const source=p.watts ? round(p.watts)+" W "+p.source+" at "+round(p.threshold)+" W FTP" : p.source;
      return (p.minutes>0 ? round(p.minutes)+" min, " : "")+source+" → "+point(p.stress);
    }).join(". ")+".";
  }

  function demandingSession(s) {
    if (s.kind==="load") return "The previous day reached its own "+point(s.limit)+" cutoff.";
    if (s.kind==="measured") {
      const factor=Math.sqrt(s.stress/(s.minutes/60*100));
      return "A "+round(s.minutes)+" min recording with "+point(s.stress)+" implies an intensity factor of "+
        num(factor)+". At least 35 min at 0.82 or above counts as hard even below the load cutoff.";
    }
    if (s.kind==="strength") return round(s.minutes)+" min of strength training met the 45 min cutoff.";
    const name={tempo:"Tempo",vo2:"VO₂ max",race:"Racing",threshold:"Threshold"}[s.kind];
    return name ? name+" counts as hard even below the load cutoff ("+round(s.minutes)+" min, "+point(s.stress)+")." :
      round(s.minutes)+" min at an intensity factor of "+num(s.ifactor)+" met the 35 min and 0.82 intensity cutoffs.";
  }

  // Keep a short headline. The individual inputs, the winning rule and its
  // limits are shown separately, only for this particular live forecast.
  function trainingEvidence(e,w) {
    if (!e || e.level!==(w.adaptive?.level || "normal") || w.pinned) return [];
    const t=e.trigger,rows=[],base=w.adaptive?.base || w;
    const add=(label,text)=>rows.push([label,text]);
    const cutoff=()=>add("Daily cutoff","Twice the 42-day weighted average ("+num(e.chronic)+" points/day) is about "+
      num(2*e.chronic)+". Switchback keeps that between 85 and 125, then applies your "+e.setting+" setting (×"+
      num(e.multiplier)+") for a cutoff of "+point(e.cutoff)+".");
    const prior=()=>{
      add("Previous day",splitLoad(e.priorLoad,e.priorRecorded)+".");
      const detail=contributions(e.priorParts);
      if (detail) add("Load sources",detail);
    };
    const averages=()=>"The "+(e.projected?"projected ":"")+"7-day and 42-day weighted averages are "+num(e.acute)+" and "+num(e.chronic)+" points/day.";
    if (e.pacer) {
      const p=e.pacer;
      add("Pacer history",p.count+" rides with "+p.name+" in the last 42 days had a median normalized power of "+
        round(p.medianNP)+" W ("+round(p.minNP)+"–"+round(p.maxNP)+" W). "+
        (p.avgPower ? "Median average power was "+round(p.avgPower)+" W. " : "")+
        p.longCount+" lasted at least "+round(w.minutes*.9)+" min. Check availability and pace in Zwift.");
    }
    if (e.weekComparison) weekEvidence(e.weekComparison,w,add);
    if (t.kind==="intensity" || (e.intenseDays && t.kind==="normal" && w.type==="endurance")) {
      add("Hard riding",e.intenseDays+" of the previous 7 days included a ride of at least 35 min at an estimated intensity factor of 0.82 or higher. "+
        (t.kind==="intensity" ? "At 3 days, Switchback replaces the next flexible intervals with easy riding." :
          "At 3 days, Switchback stops adding extra endurance minutes."));
    }
    switch (t.kind) {
      case "previous":
        prior();
        if (e.priorLoad>=e.cutoff) {
          cutoff();
          add("Recovery rule",num(e.priorLoad)+" reached the "+num(e.cutoff)+" point cutoff for an easy day. A single day at "+
            num(e.cutoff*1.8)+" points would trigger full rest.");
        } else add("Recovery rule",num(e.priorLoad)+" is below the "+num(e.cutoff)+" point cutoff. "+demandingSession(e.priorHard));
        break;
      case "rest":
        prior();
        cutoff();
        add("Full rest",num(e.cutoff)+" × 1.8 = "+num(t.restCutoff)+" points. The previous day reached "+
          round(100*e.priorLoad/e.cutoff)+"% of the daily cutoff, meeting the 180% rest rule.");
        break;
      case "hardPair":
        add("Back-to-back load",num(e.twoDaysAgo)+" + "+num(e.priorLoad)+" = "+point(e.twoDaysAgo+e.priorLoad)+" over two hard days.");
        cutoff();
        add("Full rest","Both tests passed. The last day reached at least "+num(t.minPrevious)+" points (80% of the cutoff) and the pair reached at least "+num(t.minPair)+" (185%).");
        break;
      case "surge": case "rise":
        add("Training load",averages());
        add("Load increase","You have "+e.activeDays+" recorded active days (8 required). The 7-day average reached the "+
          num(t.minLoad)+" point threshold (42-day average × "+t.factor+" × "+e.multiplier+"). The gap of "+
          num(e.acute-e.chronic)+" also exceeded "+num(t.minGap)+" points/day.");
        break;
      case "wellness":
        add("Recovery check",e.wellness.length+" readings crossed their limits. Two or more trigger a shorter workout. Each baseline is the median of at least 7 readings in the previous 28 days.");
        for (const s of e.wellness) {
          const unit={hrv:" ms",sleepMinutes:" min",restingHR:" bpm"}[s.key];
          const below=s.threshold<1;
          const reading=n=>s.key==="sleepMinutes" ? Math.floor(n/60)+" h "+num(n%60)+" min" : num(n)+unit;
          add(s.key==="sleepMinutes"?"Sleep":s.label==="resting HR"?"Resting heart rate":s.label,
            reading(s.value)+" vs "+reading(s.baseline)+" across "+s.days+" readings. "+
            "That is "+num(s.value/s.baseline*100)+"% of baseline, "+(below?"below":"above")+" the "+
            round(s.threshold*100)+"% limit ("+num(s.threshold*s.baseline)+unit+").");
        }
        break;
      case "afterIntensity":
        add("Interval spacing",t.count+" hard riding days in 7 reduced the previous session from "+
          round(t.original)+" to "+round(t.revised)+" TSS. The next endurance ride keeps its 60 min ceiling.");
        break;
      case "longBeforeHard":
        add("Next day",point(t.load)+" in fixed rides. "+demandingSession(t.session)+
          " Endurance sessions over 90 min are shortened before a hard commitment.");
        break;
      case "sameDay": case "tomorrow": {
        add(t.kind==="sameDay"?"Already scheduled":"Next day", (t.kind==="sameDay" ?
          splitLoad(t.load,t.recordedLoad) : point(t.load)+" in fixed rides")+". "+
          (t.load>=t.limit ? "That meets the "+num(t.limit)+" point cutoff, so this ride stays easy." : demandingSession(t.session)));
        const detail=contributions(t.parts);
        if (detail) add("Load sources",detail);
        break;
      }
      case "review":
        add("Rider feedback","A ride marked as shortened or maximal for recovery reasons "+
          (t.daysAgo ? "the day before" : "on this date")+" triggered the adjustment. The rule covers the ride day and the following day.");
        break;
      case "break":
        add("Time away",days(e.gapDays)+" between rides or since your last ride meets the 7-day break rule. The plan eases back in over the next 3 days.");
        break;
      case "familiar":
        add("Endurance pattern","After "+round(e.priorAerobicMinutes)+" aerobic minutes, 2 pairs of rides in the past 42 days support a shorter session. Each pair had at least "+
          round(e.priorAerobicMinutes*.75)+" min on day one and "+round(base.minutes)+" min on day two.");
        break;
      case "race":
        add("Event spacing","The event is "+days(t.before)+" away. During race preparation, interval sessions and rides over 60 min are eased.");
        break;
      case "budget":
        add("Recovery week",round(t.recorded)+" cycling TSS recorded against "+round(t.budget)+" TSS planned. "+
          (t.budget>0 ? "That uses "+round(t.recorded/t.budget*100)+"% of the target." : "This week has a zero-load target."));
        break;
      case "overrun": case "recoveryWindow": {
        const major=t.kind==="recoveryWindow";
        add("Extra load",num(t.load)+" recorded − "+num(t.planned)+" planned = "+num(t.load-t.planned)+" extra cycling TSS.");
        add("Recovery rule",major ?
          "The ride met all three limits. It reached 90 TSS, added at least 75 TSS and reached at least 3 times the planned load ("+num(3*t.planned)+" TSS)."+
          (t.after===3 ? " Another "+t.priorHardDays+" hard cycling days in the previous 6 days triggered rest on day 3." :
            " Day 1 is for rest. Day 2 allows up to 75 min at 57% FTP or less.") :
          "Both thresholds were met, "+num(t.minLoad)+" cycling TSS and "+num(t.minExcess)+" extra TSS. "+
          (base.type==="endurance"?"Rides over 90 min can be shortened for 3 days.":"Interval days stay aerobic for 2 days."));
        if (major && t.after===2) {
          if (t.secondary) rows.push(...trainingEvidence({...e,trigger:t.secondary,sizing:t.otherSize},w));
          add("Time left",round(t.cyclingMinutes)+" of 75 cycling minutes already allocated. "+
            (Number.isFinite(t.remaining) ? "Your schedule has "+Math.max(0,round(t.remaining))+" min left. " : "")+
            "After these limits, you have up to "+t.easyMinutes+" min at no more than "+round(100*t.easyIF)+"% FTP.");
        }
        break;
      }
      case "extend":
        add("Ride history",t.count+" rides in 28 days lasted at least "+round(base.minutes+10)+" min at an estimated intensity factor from 0.55 to under 0.80. "+
          "The rule requires 3. The shortest qualifying ride was "+round(t.shortest)+" min.");
        add("Extra time","Add up to 10 min to "+round(base.minutes)+" min, within a "+round(t.maxMinutes)+" min limit. That gives "+round(w.minutes)+" min.");
        break;
      case "normal":
        if (e.swap && (e.priorLoad || e.acute || e.chronic)) {
          add("Recent load",averages()+" The prior day's "+point(e.priorLoad)+" stayed below the "+num(e.cutoff)+" point cutoff for easy riding."+
            (e.activeDays<8 ? " The trend check needs 8 active days on record. You have "+e.activeDays+"." : ""));
        }
        break;
    }
    const size=e.sizing;
    if (size.rollover) add("Recovery across New Year","The standard "+size.rollover+
      "% reduction applies to the original "+base.minutes+" min, rounded down to 5-minute blocks. "+
      "With all limits applied, this leaves "+w.minutes+" min at "+round(100*w.ifactor)+"% FTP.");
    if (size.kind==="easy" || size.kind==="reduce") {
      const fraction=base.minutes*size.portion;
      add("Duration rule",round(base.minutes)+" min × "+round(size.portion*100)+"% = "+num(fraction)+" min. "+
        "Rounding to 5-minute blocks"+(size.limit ? " with a "+size.limit+" min cap" : " with a 25 min minimum")+
        " gives "+size.length+" min."+(size.maxIF ? " The easy ride caps intensity at "+round(size.maxIF*100)+"% FTP." : ""));
      if (size.substitute) {
        add("Workout fit","The original blocks could not fit "+size.length+" min at a lower training load. Switchback substituted steady endurance riding.");
      } else if (size.intervalFit) {
        const {shortfall,removed,added}=size.intervalFit;
        const cut=Math.round((base.minutes-size.length)*60)-shortfall;
        const start=cut ? "Trimming "+time(cut)+" of easy riding" : "Keeping the warm-up and cool-down";
        add("Interval fit",removed ?
          start+" still left the ride "+time(shortfall)+" too long. Removing "+removed+(removed===1?" full repeat":" full repeats")+
          " including recovery freed "+time(shortfall+added)+"."+(added ? " The remaining "+time(added)+" went back in as easy riding." : "") :
          start+" kept all the repeats intact.");
      } else if (size.intervals) {
        const {reps,effort,gap,low,high}=size.intervals;
        add("Interval fit","After reserving 10 min for easier riding and "+(reps-1)*gap+" min between efforts in total, "+
          "the shorter set uses "+reps+" × "+effort+" min at "+low+"–"+high+"% FTP.");
      }
    } else if (size.kind==="budget") {
      add("Recovery cap","The remaining ride is limited to 30 min and an intensity factor of 0.50. The shorter of "+round(size.beforeCap)+" and 30 min gives "+round(w.minutes)+" min.");
    } else if (size.kind==="window" && size.loadCap<Math.min(base.minutes,size.availableMinutes)) {
      add("Stress limit","The original stress budget allows only "+size.loadCap+" min at this intensity.");
    }
    if (size.returning) {
      const r=size.returning, avg=r.baseline;
      add("Return after time away",r.length+" days off the calendar. In return week "+r.block+", "+
        r.completed+" earlier riding "+(r.completed===1?"day is":"days are")+" accounted for. "+
        "Today's cycling limit is "+r.limit+" min with "+num(r.dailyUsed)+" min already allocated. "+
        "The intensity ceiling is "+round(r.maxIF*100)+"% FTP.");
      if (avg) {
        const time=avg.minutes*r.volume, load=avg.load*r.stress;
        add("Return budget","Across four complete weeks, you averaged "+num(avg.minutes)+" min and "+num(avg.load)+
          " cycling TSS per week. The return window allows up to "+round(r.volume*100)+"% of the time ("+
          num(time)+" min) and "+round(r.stress*100)+"% of the load ("+num(load)+" TSS). "+
          "After recordings, fixed rides and earlier workouts, "+num(Math.max(0,time-r.reservedMinutes))+
          " min and "+num(Math.max(0,load-r.reservedLoad))+" TSS remain for this and later workouts.");
      } else {
        add("Limited history","The four-week comparison needs two cycling days per week and load data for each ride. "+
          "Daily limits still apply.");
      }
      if (r.block===2 && r.length<14 && r.quality) {
        add("Interval return",r.firstDays<2 ? "Fewer than two riding days in the first week keep this ride aerobic." :
          r.hard ? "A hard workout or recording has already filled the one intensity slot this week." :
          "One tempo or threshold ride can fit if it stays within 90 min, 82% intensity factor and the remaining budget.");
      }
      if (!r.early) {
        add("Long rides",r.proven ? "The second-longest recent aerobic ride was "+num(r.proven)+
          " min. The daily limit uses "+(r.rebuilding?120:85)+"% of that duration, rounded down to 5 min and bounded by the return stage." :
          "With fewer than two recent aerobic rides on separate days, the long ride limit is 90 min.");
      }
      add("Final prescription",w.minutes>0 ? round(w.minutes)+" min at "+num(w.ifactor*100)+
        "% FTP. This also respects any tighter fatigue or workout limits." : "Leave this slot free. Fewer than 10 min fit the return limits.");
    }
    return rows;
  }

  function explain(w,{plan,ftp,preview,decision,evidence}={}) {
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
    const live=evidence || preview?.liveEvidence;
    const pacer=!w.pinned && live?.level===(change?.level || "normal") && live?.pacer;
    const summary=(pacer ? "Zwift option · "+pacer.name+" for "+rideTime(w.minutes)+". " : "")+
      (change?.reason || choice || purpose[focus]);
    const rows=[];
    const checks=trainingEvidence(live,w);
    function add(label,value) {
      if (value && value!==summary) rows.push([label,value]);
    }
    if (change) {
      add("Original",describeDose(base));
      add("Now",describeDose(w));
      add("Effect",impact(w,base));
    }
    const changeEnd=rows.length;
    rows.push(...checks);
    const checkEnd=rows.length;
    if (change) {
      add("Original focus",choice || (generated && purpose[focus]));
    }
    if (generated || preview) {
      const allocation=builder.explainAllocation(w,plan,decision);
      if (!allocation.length && !preview && w.phase) {
        const phase=/^recovery/i.test(w.phase) ? "The emphasis is on absorbing the previous training block." :
          /^taper/i.test(w.phase) ? "The aim is to arrive fresh for the event." :
          /^base/i.test(w.phase) ? "The aim is to build an aerobic foundation for harder training." :
          /^build/i.test(w.phase) ? "This block develops the power you can sustain as the plan progresses." :
          /^(race prep|specialty)/i.test(w.phase) ? "This block practices the demands of your event." : "";
        if (phase) add("Plan phase",w.phase+" · "+phase);
      }
      rows.push(...allocation);
      if (preview) {
        add(change ? "Original time" : "Time available",preview.durationNote);
        if (preview.decisionRows?.length) rows.push(...preview.decisionRows);
        else add("Ride reviews",preview.progressNote);
      } else if (!allocation.length) rows.push(...library.savedDecisionRows(base));
      if (choice && !slot) add(change ? "Original goal" : "Training goal",purpose[focus]);
      const target=blocks(model,base);
      add(change ? "Original targets" : "Power targets",target);
      if (!target && !choice && !rows.length) add("Training time",describeDose(base));
    }
    if (!change) add("Estimated stress",stressMath(w));
    if (w.pinned) add("Pinned version","This workout stays as selected until you allow automatic changes again.");
    return {title:change ? "Why this changed" : "Why this workout?",summary,rows,changeEnd,checkEnd};
  }

  function render(w,options) {
    const why=explain(w,options);
    if (!why) return "";
    const intro='<span class="why-intro">'+esc(why.summary)+'</span>';
    const compact=options?.compact;
    const section=(start,end,title,kind)=>{
      if (start===end) return "";
      const items=why.rows.slice(start,end).map(([label,value])=>'<div><dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd></div>').join("");
      return (title?'<h4>'+title+'</h4>':"")+'<dl class="'+kind+'">'+items+'</dl>';
    };
    const {changeEnd,checkEnd,rows}=why;
    return '<details class="workout-why"><summary><strong>'+why.title+'</strong>'+(compact?"":intro)+'</summary>'+
      (compact?intro:"")+
      section(changeEnd,checkEnd,changeEnd?"What triggered the change":"Readiness check","why-inputs")+
      section(0,changeEnd,"What changed","why-result")+
      section(checkEnd,rows.length,changeEnd?"Original workout":"How the workout fits","why-plan")+
      '</details>';
  }
  return {explain,render};
});
