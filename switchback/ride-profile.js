/* Ride thumbnails and interactive profiles. Targets and recordings have separate
   inputs so a completed ride can never inherit a planned power trace. */
(function(root,factory) {
  if (typeof module==="object" && module.exports) module.exports=factory(require("./zwift.js"),
    require("./workout-library.js"),require("./workout-studio.js"),require("./ride-analysis.js"));
  else root.RideProfile=factory(root.RideZwift,root.RideWorkoutLibrary,root.RideWorkoutStudio,root.RideAnalysis);
})(globalThis,function(zwift,library,studio,analysis) {
  "use strict";
  const finite=Number.isFinite;
  const positive=n=>finite(n) && n>0;
  const esc=text=>String(text??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const fixed=n=>Number(n.toFixed(2));
  const lengthLabel=n=>n%60===0?n/60+" min":n<60?n+" s":Math.floor(n/60)+"m "+n%60+"s";
  const kinds={warmup:"Warm-up",cooldown:"Cool-down",recovery:"Recovery",ramp:"Ramp",steady:"Steady"};
  const percent=n=>fixed(n)+"%";
  const targetWatts=(p,ftp)=>Math.round(p*ftp/100);
  const watts=(p,ftp)=>targetWatts(p,ftp)+" W";
  const range=(b,format)=>b.from===b.to?format(b.from):format(b.from)+" → "+format(b.to);
  const svg=paths=>'<svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">'+paths+'</svg>';

  function targets(w,ftp) {
    if (!positive(w?.minutes) || w.plannedRide || !["recovery","endurance","tempo","threshold","vo2"].includes(w.type)) return null;
    // Use the same validated steps and legacy interval parser as the workout export.
    let blocks;
    try {
      blocks=w.structure ? library.blocks(library.validateStructure(w.structure)) :
        zwift.powerProfile(w).map(({seconds,start,end})=>({seconds,
          from:finite(start)?fixed(start*100):null,to:finite(end)?fixed(end*100):null,
          kind:start===end?"steady":start<end?"warmup":"cooldown"}));
    } catch {return null;}
    let end=0,peak=0;
    const parts=blocks.map(block=>{
      const a=end;
      end+=block.seconds;
      const free=!finite(block.from) || !finite(block.to);
      if (!free) peak=Math.max(peak,block.from,block.to);
      const sprint=w.structure?.focus==="sprint" && block.kind==="steady" && block.from>100;
      return {...block,label:block.label || (sprint?"Sprint":undefined),a,b:end,free,zone:free?0:studio.zoneIndex((block.from+block.to)/2)+1};
    });
    if (!peak || end!==Math.round(w.minutes*60)) return null;
    return {kind:"target",title:"Planned power",parts,end,peak,ftp:positive(ftp)?ftp:null,
      ceiling:Math.max(115,Math.ceil(peak*1.1/5)*5),reference:100};
  }

  function recorded(row,detail=row.detail || {},firstOnly=false) {
    const streams=detail?.streams || row.streams;
    const result=[];
    if (!streams?.time?.length) return result;
    for (const [key,title,unit] of [["watts","Recorded power","W"],["heartrate","Recorded heart rate","bpm"],["cadence","Recorded cadence","rpm"]]) {
      const parts=analysis.segments(streams,key);
      if (!parts.length) continue;
      const peak=parts.reduce((n,p)=>Math.max(n,p.v),0);
      const reference=key==="watts"?[detail?.ftp,row.ftp].find(positive):null;
      const end=Math.max(parts.at(-1).b,positive(streams.time.at(-1))?streams.time.at(-1):0);
      const step=peak>=500?100:20;
      const ceiling=Math.max(step,Math.ceil(Math.max(peak,reference || 0)*1.05/step)*step);
      result.push({kind:key,title,unit,parts,end,ceiling,reference,peak});
      if (firstOnly) break;
    }
    return result;
  }

  // Zone durations are a distribution, never a reconstruction of elapsed time.
  function distribution(row,detail={}) {
    for (const [key,title] of [["power","Time in power zones"],["hr","Time in heart rate zones"]]) {
      for (const source of [detail,row]) {
        const values=Object.entries(source?.[key+"ZoneSeconds"] || {}).filter(([z,s])=>/^[1-9]$/.test(z) && positive(s))
          .map(([z,seconds])=>({zone:Number(z),seconds}));
        if (values.length) return {title,values,total:values.reduce((sum,v)=>sum+v.seconds,0)};
      }
    }
    return null;
  }

  // Use a subdued fill for ramps and pick out steps at or above FTP.
  // Keep the measured zone distribution independent of these visual cues.
  function targetColor(b) {
    if (b.free) return "ride-z0";
    if (b.from!==b.to || b.kind==="recovery") return "ride-z1";
    if (b.zone===4 && b.from>=100) return "ride-at-ftp";
    return "ride-z"+b.zone;
  }
  function targetPaths(m) {
    const paths=new Map();
    const y=p=>fixed(100-p*100/m.ceiling);
    for (const b of m.parts) {
      const left=fixed(1000*b.a/m.end),right=fixed(1000*b.b/m.end);
      // Paint short efforts last so the separators of the adjacent recoveries
      // cannot erase a subpixel sprint. Its time boundaries stay exact.
      const color=targetColor(b)+(right-left<10 && !b.free && b.from>=100?" ride-short":"");
      paths.set(color,(paths.get(color)||"")+"M"+left+" 100V"+(b.free?0:y(b.from))+"L"+right+" "+(b.free?0:y(b.to))+"V100Z");
    }
    return [...paths].sort(([a],[b])=>Number(a.endsWith(" ride-short"))-Number(b.endsWith(" ride-short")))
      .map(([color,d])=>'<path class="'+color+'" d="'+d+'"/>').join("");
  }

  function recordedPaths(m,bins) {
    let line="",area="",start=null;
    const finish=()=>{
      if (start!==null) area+="V100H"+start+"Z";
      start=null;
    };
    for (const [t,v] of analysis.trace(m.parts,bins)) {
      if (t===null) {finish();continue;}
      const x=fixed(1000*t/m.end),y=fixed(100-v*100/m.ceiling);
      const segment=(start===null?"M":"L")+x+" "+y;
      if (start===null) start=x;
      line+=segment;area+=segment;
    }
    finish();
    return '<path class="ride-area" d="'+area+'"/><path class="ride-line" d="'+line+'"/>';
  }

  function mini(model) {
    const plan=model.kind==="target";
    const title=model.title+" · "+elapsed(model.end);
    return '<span class="ride-mini" data-profile="'+model.kind+'" title="'+title+'" aria-hidden="true">'+
      svg(plan?targetPaths(model):recordedPaths(model,48))+'</span>';
  }
  function plannedMini(w) {
    const m=targets(w);
    return m?mini(m):"";
  }
  function recordedMini(row,m=recorded(row,row.detail,true)[0]) {
    if (m) return mini(m);
    const zones=distribution(row,row.detail);
    if (!zones) return "";
    const text=zones.values.map(v=>"Z"+v.zone+" "+elapsed(v.seconds)).join(" · ");
    return '<span class="ride-mini ride-mini-zones" aria-hidden="true" title="'+zones.title+' · '+text+'">'+
      '<small>'+(zones.title.includes("power")?"Power":"HR")+' zones</small><span>'+
      zones.values.map(v=>'<i class="ride-z'+v.zone+'" style="flex-grow:'+v.seconds+'"></i>').join("")+'</span></span>';
  }

  function summary(row,detail={}) {
    const zones=distribution(row,detail);
    const bars=(title,items)=>'<figure class="ride-profile ride-bars"><figcaption>'+title+'</figcaption>'+
      items.map(({label,value,share,zone})=>'<div><span>'+label+'</span><span class="ride-track"><i class="ride-z'+zone+
        '" style="width:'+fixed(share)+'%"></i></span><strong>'+value+'</strong></div>').join("")+'</figure>';
    if (zones) return bars(zones.title,zones.values.map(({zone,seconds})=>{
      const share=100*seconds/zones.total;
      return {label:"Z"+zone,value:elapsed(seconds)+" · "+fixed(share)+"%",share,zone};
    }));
    for (const [title,unit,keys] of [["Power summary","W",[["avgPower","Average"],["np","Normalized"],["maxPower","Maximum"]]],
      ["Heart rate summary","bpm",[["avgHR","Average"],["maxHR","Maximum"]]]]) {
      const items=keys.map(([k,label])=>({label,v:detail?.[k]??row[k]??(k==="avgPower"?row.avgWatts:null)})).filter(x=>positive(x.v));
      if (items.length<2) continue;
      const peak=Math.max(...items.map(x=>x.v));
      return bars(title,items.map(({label,v})=>({label,value:Math.round(v)+" "+unit,share:100*v/peak,zone:2})));
    }
    return "";
  }

  function targetLabel(b,ftp) {
    if (b.free) return "Ride by feel";
    return [range(b,percent)+" FTP",ftp && range(b,p=>watts(p,ftp)),b.cadence && b.cadence+" rpm"].filter(Boolean).join(" · ");
  }
  function targetAt(b,time,ftp) {
    if (b.free || b.from===b.to) return targetLabel(b,ftp);
    const power=b.from+(b.to-b.from)*(time-b.a)/b.seconds;
    return targetLabel({...b,from:power,to:power},ftp);
  }
  function stepName(b) {
    return b.label || (b.free?"Free ride":kinds[b.kind] || "Effort");
  }
  function blockLabels(m) {
    return m.parts.map(b=>{
      const width=100*b.seconds/m.end;
      if (width<4) return "";
      const height=b.free?100:100*Math.min(b.from,b.to)/m.ceiling;
      const ramp=!b.free && b.from!==b.to;
      const duration=lengthLabel(b.seconds);
      // Keep ramp direction. Round only the display, never the input to the watt calculation.
      const compact=format=>ramp?format(b.from)+"→"+format(b.to):format(b.from);
      const intensity=b.free?"Free":compact(p=>Math.round(p*10)/10)+"%";
      const power=m.ftp && !b.free?compact(p=>targetWatts(p,m.ftp))+" W":"";
      const extended=intensity.length>(ramp?8:5) || power.length>(ramp?9:5);
      return '<span aria-hidden="true" class="ride-block '+targetColor(b)+(ramp?' ride-ramp':'')+(extended?' ride-wide-label':'')+'" style="left:'+fixed(100*b.a/m.end)+'%;width:'+fixed(width)+
        '%;height:'+fixed(height)+'%"><span'+(duration.length>6?' class="ride-long-time"':'')+'><b>'+duration+'</b> <small>'+
        (b.free || ramp?"":'<em>@ </em>')+intensity+'</small>'+
        (power?' <strong>'+power+'</strong>':'')+'</span></span>';
    }).join("");
  }
  function stepControls(m) {
    const arrow=(key,label,side)=>m.parts.length<2?"":'<button type="button" data-ride-'+key+' aria-label="'+label+' step">'+
      '<svg class="icon" aria-hidden="true"><use href="#i-chevron-'+side+'"/></svg></button>';
    return '<div class="ride-step-nav">'+arrow("prev","Previous","left")+
      '<div class="ride-inspection" aria-live="polite" aria-atomic="true"></div>'+arrow("next","Next","right")+'</div>';
  }
  function steps(m) {
    return '<details class="ride-steps"><summary>Workout steps ('+m.parts.length+')</summary><ol>'+
      m.parts.map((b,i)=>'<li><button type="button" data-step="'+i+'"><i class="'+targetColor(b)+'"></i><span>'+
        esc(stepName(b))+'</span><b>'+lengthLabel(b.seconds)+'</b><span>'+targetLabel(b,m.ftp)+'</span></button></li>').join("")+
      '</ol></details>';
  }
  function elapsed(value) {
    const t=Math.round(value),h=Math.floor(t/3600),m=Math.floor(t/60)%60,s=t%60;
    return [h && h+" hr",m && m+" min",s && s+" sec"].filter(Boolean).join(" ") || "0 sec";
  }
  // Round time marks leave a clear margin at both ends. On phones keep just
  // the mark nearest the middle, regardless of the length of the recording.
  function timeAxis(end) {
    const steps=[1,2,5,10,15,20,30,60,120,180,300,600,900,1200,1800,3600,7200,10800,14400,21600,43200];
    const step=steps.find(t=>t>=end/4.5) || Math.ceil(end/14400)*3600;
    const ticks=[];
    for (let t=step;t<end*.86;t+=step) ticks.push(t);
    const middle=ticks.reduce((a,b)=>Math.abs(a-end/2)<Math.abs(b-end/2)?a:b,0);
    const marks=ticks.map(t=>'<span class="'+(t===middle?'ride-middle':'ride-tick')+'" style="left:'+fixed(100*t/end)+'%">'+
      elapsed(t)+'</span>');
    return '<div class="ride-axis" aria-hidden="true"><span>Start</span> '+marks.join(" ")+' <span>Finish</span></div>';
  }
  const channels={watts:"Power",heartrate:"Heart rate",cadence:"Cadence"};
  function chart(m) {
    const plan=m.kind==="target";
    const line=m.reference?'<span class="ride-reference" style="bottom:'+fixed(m.reference*100/m.ceiling)+'%"></span>':"";
    const scale=plan?(m.ftp?"FTP "+m.ftp+" W":"100% FTP"):(m.reference?"FTP "+m.reference+" W":"");
    const yAxis=plan?"":'<div class="ride-scale" aria-hidden="true">'+[m.ceiling,m.ceiling/2,0].map(y=>'<span>'+y+' '+m.unit+'</span>').join(" ")+'</div>';
    const guide=plan?' aria-description="Width shows time. Height shows % FTP. Use the arrow keys to change steps or Shift and an arrow to move one second."':"";
    return '<figure class="ride-profile" data-profile="'+m.kind+'"><figcaption>'+m.title+' '+
      (scale?'<small class="ride-key">'+scale+'</small>':"")+'</figcaption>'+
      '<div class="ride-timeline">'+yAxis+'<div class="ride-plot">'+svg(plan?targetPaths(m):recordedPaths(m,400))+line+(plan?blockLabels(m):"")+
      '<i class="ride-window" hidden></i><i class="ride-cursor" hidden></i><input type="range" min="0" max="'+m.end+'" step="1" value="0"'+guide+' aria-label="Inspect '+m.title.toLowerCase()+' by elapsed time"></div>'+
      timeAxis(m.end)+'</div>'+(plan?stepControls(m)+steps(m):
        '<div class="ride-inspection"><span>Elapsed time <strong>'+elapsed(m.end)+'</strong></span> <span>Tap or hover to see '+channels[m.kind].toLowerCase()+' at any point.</span></div>')+'</figure>';
  }

  function partIndex(m,t) {
    const time=Math.min(m.end,Math.max(0,t));
    let lo=0,hi=m.parts.length;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (m.parts[mid].b<time || (m.parts[mid].b===time && time<m.end)) lo=mid+1;
      else hi=mid;
    }
    return lo;
  }
  function point(m,t) {
    const time=Math.min(m.end,Math.max(0,t));
    const b=m.parts[partIndex(m,time)];
    if (!b || b.a>time) return ["Time into ride",elapsed(time),"No sample",""];
    if (m.kind!=="target") return ["Time into ride",elapsed(time),channels[m.kind],Math.round(b.v)+" "+m.unit];
    return ["Interval",elapsed(b.a)+" – "+elapsed(b.b),stepName(b),targetLabel(b,m.ftp)];
  }
  function inspect(m,t) {return point(m,t).join(" ").trim();}
  function bindSteps(root,m,input,cursor,readout) {
    const prev=root.querySelector("[data-ride-prev]"),next=root.querySelector("[data-ride-next]");
    let active=-1,lastTime;
    const select=(time,announce=false)=>{
      const i=partIndex(m,time);
      const b=m.parts[i];
      const ramp=!b.free && b.from!==b.to;
      input.value=time;
      if (active===i && (!ramp || time===lastTime)) return;
      active=i;
      lastTime=time;
      const title="Step "+(i+1)+" of "+m.parts.length+" · "+stepName(b)+" · "+elapsed(b.seconds);
      const times=ramp?"At "+elapsed(time):elapsed(b.a)+" – "+elapsed(b.b);
      const target=targetAt(b,time,m.ftp);
      input.setAttribute("aria-valuetext",[title,times,target].join(", "));
      cursor.hidden=false;
      cursor.style.left=100*(ramp?time:b.a)/m.end+"%";
      cursor.style.width=ramp?"0":100*b.seconds/m.end+"%";
      // The focused slider speaks its own value. Only announce separate button actions.
      readout.setAttribute("aria-live",announce?"polite":"off");
      readout.innerHTML='<span><b>'+esc(title)+'</b> <small>'+times+'</small></span> <strong>'+esc(target)+'</strong>';
      if (prev) prev.disabled=i===0;
      if (next) next.disabled=i===m.parts.length-1;
    };
    function jump(i,announce=false) {
      if (!m.parts[i]) return;
      select(m.parts[i].a,announce);
    }
    if (prev) prev.onclick=()=>jump(active-1,true);
    if (next) next.onclick=()=>jump(active+1,true);
    input.onkeydown=e=>{
      const delta={ArrowLeft:-1,ArrowDown:-1,ArrowRight:1,ArrowUp:1}[e.key];
      if (!delta) return;
      e.preventDefault();
      if (e.shiftKey) select(Math.max(0,Math.min(m.end,input.valueAsNumber+delta)));
      else jump(active+delta);
    };
    input.oninput=()=>select(input.valueAsNumber);
    // Use the plot for pointers. A native range thumb reserves space at either end
    // and can take over a touch drag. Keep the range for keyboard and assistive input.
    const plot=root.querySelector(".ride-plot");
    const inspectAt=e=>{
      const bounds=plot.getBoundingClientRect();
      const x=Math.max(0,Math.min(bounds.width,e.clientX-bounds.left));
      // Multiply before dividing so a pointer on the step boundary doesn't round down.
      if (bounds.width) select(Math.floor(m.end*x/bounds.width));
    };
    plot.onpointerdown=e=>{
      if (!e.isPrimary || e.button!==0) return;
      e.preventDefault();
      plot.setPointerCapture(e.pointerId);
      input.focus({preventScroll:true});
      inspectAt(e);
    };
    plot.onpointermove=e=>{if (e.isPrimary) inspectAt(e);};
    plot.onpointerup=e=>{if (e.isPrimary && e.button===0) inspectAt(e);};
    root.querySelectorAll("[data-step]").forEach(button=>button.onclick=()=>{
      jump(Number(button.dataset.step));
      input.focus();
    });
    // Surface the first peak target even when a sprint is only a pixel wide.
    jump(m.parts.findIndex(b=>!b.free && Math.max(b.from,b.to)===m.peak));
  }
  function bind(root,m,clearSelection) {
    const input=root.querySelector('input[type="range"]'),cursor=root.querySelector(".ride-cursor");
    const band=root.querySelector(".ride-window"),readout=root.querySelector(".ride-inspection");
    if (m.kind==="target") return bindSteps(root,m,input,cursor,readout);
    let selected;
    const show=t=>{
      if (selected===t && band.hidden) return;
      selected=t;
      const values=point(m,t);
      input.value=t;
      input.setAttribute("aria-valuetext",values.join(" "));
      if (!band.hidden) {band.hidden=true;clearSelection?.();}
      cursor.hidden=false;
      cursor.style.left=100*t/m.end+"%";
      readout.innerHTML='<span>'+esc(values[0])+' <strong>'+esc(values[1])+'</strong></span> <span>'+esc(values[2])+' <strong>'+esc(values[3])+'</strong></span>';
    };
    input.oninput=input.onfocus=()=>show(input.valueAsNumber);
    input.onpointermove=e=>{
      if (e.pointerType!=="mouse" || !band.hidden) return;
      const bounds=input.getBoundingClientRect();
      show(Math.round(m.end*Math.max(0,Math.min(1,(e.clientX-bounds.left)/bounds.width))));
    };
    return ({start,seconds,watts})=>{
      cursor.hidden=true;
      band.hidden=false;
      band.style.left=100*start/m.end+"%";
      band.style.width=100*seconds/m.end+"%";
      input.value=Math.round(start);
      readout.innerHTML='<span>Best '+elapsed(seconds)+' <strong>'+Math.round(watts)+' W average</strong></span> <span>Time into ride <strong>'+
        elapsed(start)+' – '+elapsed(start+seconds)+'</strong></span>';
      input.setAttribute("aria-valuetext",readout.textContent);
      root.scrollIntoView({block:"nearest"});
    };
  }
  function mount(root,models,clearSelection) {
    const select=models.length>1?'<div class="ride-channels" role="group" aria-label="Recording channel">'+
      models.map((m,i)=>'<button type="button" data-channel="'+i+'">'+channels[m.kind]+'</button>').join("")+'</div>':"";
    root.innerHTML=select+'<div class="ride-graph"></div>';
    const panel=root.querySelector(".ride-graph");
    let highlight;
    const render=index=>{
      const m=models[index];
      panel.innerHTML=chart(m);
      highlight=bind(panel,m,clearSelection);
      root.querySelectorAll("[data-channel]").forEach(button=>button.setAttribute("aria-pressed",String(Number(button.dataset.channel)===index)));
    };
    root.querySelectorAll("[data-channel]").forEach(button=>button.onclick=()=>{
      clearSelection?.();
      render(Number(button.dataset.channel));
    });
    render(0);
    return effort=>{
      const power=models.findIndex(m=>m.kind==="watts");
      if (power<0) return;
      render(power);
      if (effort) highlight(effort);
    };
  }
  return {targets,recorded,distribution,summary,plannedMini,recordedMini,elapsed,chart,inspect,mount};
});
