/* Plan coverage is separate from the volume of all recorded rides. Only
   calendar matches, rider decisions and completion flags link a workout. */
(function(root,factory) {
  if (typeof module==="object" && module.exports) module.exports=factory(require("./planner"),require("./adaptive"),require("./workout-library"));
  else root.SwitchbackProgress=factory(root.RidePlanner,root.RideAdaptive,root.RideWorkoutLibrary);
})(globalThis,function(planner,adaptive,library) {
  "use strict";
  const {addDays}=planner;
  const finite=Number.isFinite;
  const positive=n=>finite(n) && n>0;
  const dateFormat=new Intl.DateTimeFormat("en-US",{timeZone:"UTC",month:"short",day:"numeric"});
  const date=d=>dateFormat.format(new Date(d+"T00:00:00Z"));
  const range=b=>date(b.start)+(b.start.slice(0,4)!==b.end.slice(0,4)?", "+b.start.slice(0,4):"")+" – "+date(b.end)+", "+b.end.slice(0,4);
  const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const minutes=n=>{
    if (!finite(n)) return "—";
    const m=Math.round(n);
    return m>=60 ? Math.floor(m/60)+"h "+String(m%60).padStart(2,"0")+"m" : m+" min";
  };
  const number=n=>Math.round(n).toLocaleString("en-US");
  const tss=n=>finite(n)?number(n)+" TSS":"—";
  const rideMinutes=r=>positive(r.movingMinutes)?r.movingMinutes:r.minutes;
  const rideLoad=r=>finite(r.tss) && r.tss>=0 ? r.tss : null;
  const planLoad=w=>finite(w.tss) && w.tss>=0 || positive(w.ifactor)?planner.stress(w):null;
  const focusName=w=>library.focuses[w.structure?.focus] || planner.rideTypes[w.plannedRide?.kind]?.label || library.focuses[w.type] || "Race";
  const eligible=w=>positive(w.minutes) && (Object.hasOwn(library.reviewFocuses,w.type) || w.type==="race");
  const forPeriod=(rows,start,end)=>rows.filter(r=>r.date>=start && r.date<=end);
  const chronological=(a,b)=>a.date.localeCompare(b.date) || String(a.startTime||a.startLocal||"").localeCompare(String(b.startTime||b.startLocal||""));
  function aggregate(rows,read) {
    const values=rows.map(read).filter(finite);
    return {value:rows.length && !values.length?null:values.reduce((a,b)=>a+b,0),missing:rows.length-values.length};
  }
  function totals(plans,rides) {
    const planned=aggregate(plans,planLoad), recorded=aggregate(rides,rideLoad);
    const duration=aggregate(rides,r=>positive(rideMinutes(r))?rideMinutes(r):null);
    return {
      time:[aggregate(plans,w=>w.minutes).value,duration.value],
      load:[planned.value,recorded.value],count:[plans.length,rides.length],
      missingTime:duration.missing,missingPlan:planned.missing,missingLoad:recorded.missing,
      estimated:rides.filter(r=>/estimat|reconstruct/i.test(r.tssSource || "")).length
    };
  }
  function report({workouts=[],activities=[],matches=new Map(),ftp,end,weeks=4}) {
    const start=addDays(end,1-weeks*7), previousStart=addDays(start,-weeks*7);
    const plans=forPeriod(workouts,previousStart,end).filter(eligible).sort(chronological);
    const all=activities.filter(adaptive.isRecordedRide);
    const ids=new Map();
    for (const a of all) for (const id of [a.id,...(a.aliases||[])]) if (id!=null) ids.set(String(id),a);
    const rides=forPeriod(all,previousStart,end).sort(chronological).map(a=>adaptive.withPowerLoad(a,ftp));
    // A timed ride may cross midnight. Count its volume once on the recorded day.
    const reserved=new Set(Array.from(matches.values(),a=>String(a.id)));
    const sessions=plans.map(w=>{
      const timed=matches.get(w.id);
      const replaced=w.followUp?.choice==="replace";
      let ride=timed && (ids.get(String(timed.id)) || timed);
      if (!ride && replaced) {
        const chosen=w.followUp.activityIds?.map(id=>ids.get(String(id))).find(a=>a && a.date===w.date && !reserved.has(String(a.id)));
        if (chosen) {ride=chosen;reserved.add(String(ride.id));}
      }
      const status=timed?"Timed match":ride?"Replacement":w.done?"Marked done":replaced?"Recording unavailable":"No link";
      return {w,ride,status,covered:Boolean(ride || w.done),focus:focusName(w)};
    });
    function block(a,b) {
      const hereRides=forPeriod(rides,a,b), herePlans=forPeriod(plans,a,b), here=sessions.filter(s=>s.w.date>=a && s.w.date<=b);
      const byFocus=new Map(), ftpRows=hereRides.filter(r=>positive(r.ftp));
      for (const s of here) {
        const f=byFocus.get(s.focus) || {name:s.focus,total:0,covered:0,minutes:0};
        f.total++;f.minutes+=s.w.minutes;
        if (s.covered) f.covered++;
        byFocus.set(s.focus,f);
      }
      const covered=here.filter(s=>s.covered).length;
      const blocks=[];
      for(let i=0;i<weeks;i++) {
        const from=addDays(a,7*i),to=addDays(from,6);
        blocks.push({start:from,end:to,...totals(forPeriod(herePlans,from,to),forPeriod(hereRides,from,to))});
      }
      return {start:a,end:b,blocks,rides:hereRides,sessions:here,covered,
        percent:here.length?Math.round(100*covered/here.length):null,
        focuses:[...byFocus.values()].sort((a,b)=>b.minutes-a.minutes),
        ftp:ftpRows.length ? [ftpRows[0],ftpRows.at(-1)] : null,
        ...totals(herePlans,hereRides)};
    }
    return {current:block(start,end),previous:block(previousStart,addDays(start,-1))};
  }

  const measures={time:["Moving time",minutes],load:["Training load",tss],count:["Rides",String]};
  function comparison(current,previous) {
    const pct=b=>b.percent==null?"—":b.percent+"%";
    const stat=(label,value,line,prior)=>'<div><dt>'+label+'</dt><dd>'+value+'</dd><small>'+line+'</small><small>Prior · '+prior+'</small></div>';
    const metric=key=>{
      const [name,fmt]=measures[key];
      const display=(b,i)=>{
        const partial=key==="load"?(i?b.missingLoad:b.missingPlan):key==="time" && i && b.missingTime;
        return fmt(b[key][i])+(partial && finite(b[key][i])?"*":"");
      };
      return stat(name,display(current,1),display(current,0)+" planned",display(previous,1));
    };
    return '<dl class="pg-stats">'+stat("Plan coverage",pct(current),current.covered+" of "+current.sessions.length+" sessions",pct(previous))+
      metric("time")+metric("load")+metric("count")+'</dl>';
  }

  function chart(current,previous,metric) {
    const blocks=[...previous.blocks,...current.blocks], [name,fmt]=measures[metric];
    const max=Math.max(1,...blocks.flatMap(b=>b[metric])), width=800, height=155;
    const points=[];
    const y=n=>height-145*n/max;
    const contents=blocks.map((b,i)=>{
      const cell=width/blocks.length,x=(i+.5)*cell, values=b[metric];
      const partial=metric==="load" && (b.missingPlan || b.missingLoad) || metric==="time" && b.missingTime;
      points.push({x,y:y(Math.max(...values)),label:date(b.start)+" – "+date(b.end)+" · Planned "+fmt(values[0])+" · Recorded "+fmt(values[1])+(partial?" · Partial data":"")});
      return values.map((n,j)=>n>0?'<rect class="pg-bar-'+j+'" x="'+(x+cell*(j?.02:-.34))+'" y="'+y(n)+'" width="'+(.32*cell)+'" height="'+(height-y(n))+'" rx="2"/>':"").join("");
    }).join("");
    return '<div class="pg-caption"><span>'+fmt(max)+'</span><span class="pg-key">Planned</span><span class="pg-key pg-actual">Recorded</span></div>'+
      '<svg class="pg-plot" viewBox="0 0 800 160" preserveAspectRatio="none" role="img" aria-label="Weekly '+name.toLowerCase()+
      ', previous and selected periods" data-inspect data-top="5" data-bottom="155" data-points="'+esc(JSON.stringify(points))+'">'+
      '<path d="M0 10H800M0 82H800M0 155H800" fill="none" stroke="var(--line)"/><path d="M400 4V155" stroke="var(--outline)" stroke-dasharray="4 4"/>'+contents+'</svg>'+
      '<div class="pg-axis"><span>'+date(previous.start)+'</span><span>'+date(current.start)+'</span><span>'+date(current.end)+'</span></div>';
  }

  function focusPanel(b) {
    const rows=b.focuses.map(f=>'<div><div class="pg-row"><span>'+esc(f.name)+'</span><small>'+minutes(f.minutes)+' planned</small></div>'+
      '<div class="pg-row"><progress value="'+f.covered+'" max="'+f.total+'" aria-label="'+esc(f.name)+' sessions covered"></progress><strong>'+f.covered+' / '+f.total+'</strong></div></div>').join("");
    return '<section class="cy-card pg-focus"><h3>Coverage by focus</h3>'+
      (rows || '<p>No cycling workouts were scheduled in this period. <a href="#training-plans" data-nav="plans">Open Training Plans</a></p>')+
      (rows?'<p>Includes marked sessions, timed matches and linked replacements. A link alone cannot verify interval completion.</p>':'')+'</section>';
  }
  function progression(reviews,end) {
    return ["endurance","threshold","vo2"].map(focus=>({focus,...library.progression(reviews,focus,end)})).filter(p=>p.latest);
  }
  function guidance(b,reviews) {
    const suggestions=progression(reviews,b.end);
    const rows=suggestions.map(({focus,direction,latest,explanation})=>{
      const dose=focus==="endurance"?minutes(latest.minutes):minutes(latest.workSeconds/60)+" planned work";
      return '<div><div class="pg-row"><strong>'+library.focuses[focus]+'</strong><span class="pg-signal">'+(direction>0?"Progress":direction<0?"Reduce":"Repeat")+'</span></div>'+
        '<p>'+date(latest.date)+' · '+dose+' · '+library.ratings[latest.rating]+'</p><p>'+esc(explanation)+'</p></div>';
    }).join("");
    let ftp="";
    if (b.ftp) {
      const [first,last]=b.ftp;
      ftp='<div><strong>Recorded FTP</strong><p>'+(first!==last?date(first.date)+' · '+number(first.ftp)+' W → ':'')+date(last.date)+' · '+number(last.ftp)+' W</p></div>';
    }
    return '<section class="cy-card pg-guidance"><h3>Workout progression</h3>'+
      (rows?'<p>Based on comparable reviews in the six weeks through '+date(b.end)+'.</p>'+rows:
        '<p>Open a ride and select <strong>Review effort</strong>. Switchback uses comparable endurance, threshold and VO₂ max reviews to adjust future workouts.</p>')+
      ftp+'<a href="#activities" data-nav="activities">View activities</a></section>';
  }
  function coverage(b,previous) {
    const parts=[];
    if ([b,previous].some(v=>v.missingPlan || v.missingLoad || v.missingTime)) {
      parts.push("* Totals with missing values use only available data. A dash means no values were available.");
    }
    if (b.missingLoad) parts.push("Load available for "+(b.rides.length-b.missingLoad)+" of "+b.rides.length+" rides.");
    if (b.estimated || previous.estimated) parts.push("Includes estimated TSS.");
    return parts.join(" ");
  }

  function render(root,state,api) {
    const latest=addDays(api.today,-1), base=api.reportActivities?.() || state.activities || [];
    const workouts=state.workouts || [];
    let weeks=4,end=latest,metric="time",filter="all",request,data;
    root.innerHTML='<div class="cy-page pg-page"><header class="cy-top"><div><h2>Plan progress</h2><p data-pg-dates></p></div>'+
      '<div class="cy-filters"><label>Period<select data-pg-weeks><option value="4">4 weeks</option><option value="8">8 weeks</option><option value="12">12 weeks</option></select></label>'+
      '<label>Through<input type="date" data-pg-end value="'+latest+'" max="'+latest+'"></label></div></header>'+
      '<p class="cy-notice" role="status"></p><div class="pg-body"></div></div>';
    const shell=root.firstElementChild, find=selector=>shell.querySelector(selector);
    const drawChart=()=>{
      const panel=find("[data-pg-plot]");
      panel.innerHTML=chart(data.current,data.previous,metric);
      globalThis.SwitchbackCharts?.bind(panel);
    };
    function sessionList() {
      const sessions=[...data.current.sessions].reverse().filter(s=>filter==="all" || s.covered===(filter==="covered"));
      const entries=sessions.map(({w,ride,status,focus})=>'<li><small>'+date(w.date)+'</small><div><button type="button" class="pg-link" data-workout="'+esc(w.id)+'">'+esc(w.title || focus)+'</button>'+
          '<small>'+esc(focus)+' · '+minutes(w.minutes)+' planned</small></div><div><strong>'+status+'</strong>'+
          (ride?'<button type="button" class="pg-link" data-pg-ride="'+esc(ride.id)+'">'+esc(ride.title || "Open ride")+' · '+minutes(rideMinutes(ride))+'</button>':'')+'</div></li>').join("");
      find("[data-pg-rows]").innerHTML=entries || '<li>No sessions match this filter.</li>';
    }
    function draw(rows) {
      const matches=api.plannedMatches?.() || new Map();
      data=report({workouts,activities:rows,matches,ftp:state.settings?.ftp,end,weeks});
      const {current:b,previous}=data;
      const note=coverage(b,previous);
      find("[data-pg-dates]").textContent=range(b)+" · Prior "+range(previous);
      find(".pg-body").innerHTML='<section class="cy-card"><div class="pg-row"><h3>Planned vs recorded</h3><select aria-label="Weekly metric" data-pg-metric>'+
        Object.entries(measures).map(([key,[label]])=>'<option value="'+key+'"'+(metric===key?' selected':'')+'>'+label+'</option>').join("")+'</select></div>'+
        comparison(b,previous)+'<div data-pg-plot></div><p>Recorded totals include all cycling, including extra rides. The dashed line marks the start of the selected period.</p>'+
        (note?'<p>'+note+'</p>':'')+'</section><div class="pg-pair">'+focusPanel(b)+guidance(b,state.settings?.rideReviews)+'</div>'+
        (b.sessions.length?'<section class="cy-card"><div class="pg-row"><h3>Scheduled sessions</h3><select aria-label="Show scheduled sessions" data-pg-filter>'+
          '<option value="all">All sessions</option><option value="covered">Covered</option><option value="open">Unconfirmed</option></select></div>'+
          '<p>Open a planned workout to review a possible replacement. An unlinked session may still have been completed.</p><ul class="pg-list" data-pg-rows></ul></section>':'');
      drawChart();
      if (b.sessions.length) {find("[data-pg-filter]").value=filter;sessionList();}
    }
    async function refresh() {
      request?.abort();
      const notice=find(".cy-notice");
      notice.textContent="";
      filter="all";
      draw(base);
      if (!api.activitySummaries || !globalThis.RideTelemetry?.mergeActivities) return;
      request=new AbortController();
      const {signal}=request;
      notice.textContent="Loading connected rides…";
      try {
        const result=await api.activitySummaries(data.previous.start,end,signal);
        if (signal.aborted || !shell.isConnected) return;
        notice.textContent=["partial","unavailable"].includes(result.status)?"Some connected rides could not be loaded.":"";
        if (result.activities?.length) draw(globalThis.RideTelemetry.mergeActivities(base,result.activities));
      } catch {
        if (!signal.aborted && shell.isConnected) notice.textContent="Showing saved rides. Connected rides could not be loaded.";
      }
    }
    shell.onchange=e=>{
      const el=e.target;
      if (el.hasAttribute("data-pg-metric")) {metric=el.value;drawChart();}
      if (el.hasAttribute("data-pg-filter")) {filter=el.value;sessionList();}
      if (el.hasAttribute("data-pg-weeks")) {weeks=Number(el.value);refresh();}
      if (el.hasAttribute("data-pg-end")) {
        if (!el.value || !el.validity.valid || el.value>latest) {el.value=end;return;}
        end=el.value;refresh();
      }
    };
    shell.onclick=e=>{
      const id=e.target.closest("[data-pg-ride]")?.dataset.pgRide;
      if (!id) return;
      const row=data.current.sessions.find(s=>String(s.ride?.id)===id)?.ride;
      if (row) api.openActivity(row.id,row);
    };
    refresh();
  }
  return {render,report,progression};
});
