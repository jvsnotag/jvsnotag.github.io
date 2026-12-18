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
  const clock=n=>{
    const t=Math.round(n),pad=v=>String(v).padStart(2,"0");
    return (t>=3600?Math.floor(t/3600)+":"+pad(Math.floor(t/60)%60):Math.floor(t/60))+":"+pad(t%60);
  };
  const lengthLabel=n=>n%60===0?n/60+" min":n<60?n+" s":clock(n);
  const kinds={warmup:"Warm-up",cooldown:"Cool-down",recovery:"Recovery",ramp:"Ramp",steady:"Steady"};
  const percent=n=>fixed(n)+"%";
  const watts=(p,ftp)=>Math.round(p*ftp/100)+" W";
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
      return {...block,a,b:end,free,zone:free?0:studio.zoneIndex((block.from+block.to)/2)+1};
    });
    if (!peak || end!==Math.round(w.minutes*60)) return null;
    return {kind:"target",title:"Planned power",parts,end,ftp:positive(ftp)?ftp:null,
      ceiling:Math.max(115,Math.ceil(peak*1.1/5)*5),reference:100};
  }

  function recorded(row,detail=row.detail || {}) {
    const streams=detail?.streams || row.streams;
    const result=[];
    if (!streams?.time?.length) return result;
    for (const [key,title,unit] of [["watts","Recorded power","W"],["heartrate","Recorded heart rate","bpm"]]) {
      const parts=analysis.segments(streams,key);
      if (!parts.length) continue;
      const peak=parts.reduce((n,p)=>Math.max(n,p.v),0);
      const reference=key==="watts"?[detail?.ftp,row.ftp].find(positive):null;
      const end=Math.max(parts.at(-1).b,positive(streams.time.at(-1))?streams.time.at(-1):0);
      const ceiling=Math.max(1,Math.ceil(Math.max(peak,reference || 0)*1.08/10)*10);
      result.push({kind:key,title,unit,parts,end,ceiling,reference,peak});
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

  function targetPaths(m) {
    const paths=Array(8).fill("");
    const y=p=>fixed(100-p*100/m.ceiling);
    for (const b of m.parts) {
      const left=fixed(1000*b.a/m.end),right=fixed(1000*b.b/m.end);
      paths[b.zone]+="M"+left+" 100V"+(b.free?0:y(b.from))+"L"+right+" "+(b.free?0:y(b.to))+"V100Z";
    }
    return paths.map((d,i)=>d?'<path class="ride-z'+i+'" d="'+d+'"/>':"").join("");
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
    const title=model.title+" · "+clock(model.end);
    return '<span class="ride-mini" data-profile="'+model.kind+'" title="'+title+'" aria-hidden="true">'+
      svg(plan?targetPaths(model):recordedPaths(model,48))+'</span>';
  }
  function plannedMini(w) {
    const m=targets(w);
    return m?mini(m):"";
  }
  function recordedMini(row,m=recorded(row)[0]) {
    if (m) return mini(m);
    const zones=distribution(row,row.detail);
    if (!zones) return "";
    const text=zones.values.map(v=>"Z"+v.zone+" "+clock(v.seconds)).join(" · ");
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
      return {label:"Z"+zone,value:clock(seconds)+" · "+fixed(share)+"%",share,zone};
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
  function stepName(b) {
    return b.label || (b.free?"Free ride":kinds[b.kind] || "Effort");
  }
  function blockLabels(m) {
    return m.parts.map(b=>{
      const width=100*b.seconds/m.end;
      if (width<4) return "";
      const height=b.free?100:100*Math.min(b.from,b.to)/m.ceiling;
      if (height<25) return "";
      return '<span class="ride-block ride-z'+b.zone+'" style="left:'+fixed(100*b.a/m.end)+'%;width:'+fixed(width)+
        '%;height:'+fixed(height)+'%"><b>'+lengthLabel(b.seconds)+'</b><small>'+
        (b.free?"Free":b.from===b.to?percent(Math.round(b.from*10)/10):"Ramp")+'</small></span>';
    }).join("");
  }
  function steps(m) {
    return '<details class="ride-steps"><summary>Workout steps ('+m.parts.length+')</summary><ol>'+
      m.parts.map((b,i)=>'<li><button type="button" data-step="'+i+'"><i class="ride-z'+b.zone+'"></i><span>'+
        esc(stepName(b))+'</span><b>'+lengthLabel(b.seconds)+'</b><span>'+targetLabel(b,m.ftp)+'</span></button></li>').join("")+
      '</ol></details>';
  }
  function chart(m) {
    const plan=m.kind==="target";
    const line=m.reference?'<span class="ride-reference" style="bottom:'+fixed(m.reference*100/m.ceiling)+'%"></span>':"";
    const scale=plan?(m.ftp?"FTP "+m.ftp+" W":"% of FTP"):"Peak "+Math.round(m.peak)+" "+m.unit+
      (m.reference?" · FTP "+m.reference+" W":"");
    return '<figure class="ride-profile" data-profile="'+m.kind+'"><figcaption>'+m.title+'<small>'+scale+'</small></figcaption>'+
      '<div class="ride-plot">'+svg(plan?targetPaths(m):recordedPaths(m,400))+line+(plan?blockLabels(m):"")+
      '<i class="ride-cursor" hidden></i><input type="range" min="0" max="'+m.end+'" step="1" value="0" aria-label="Inspect '+m.title.toLowerCase()+' by elapsed time"></div>'+
      '<div class="ride-axis" aria-hidden="true">'+[0,.25,.5,.75,1].map(r=>'<span>'+clock(m.end*r)+'</span>').join("")+'</div>'+
      '<div class="ride-inspection">Tap or hover over the chart to inspect '+(plan?"a target":"a reading")+'.</div>'+
      (plan?steps(m):"")+'</figure>';
  }

  function inspect(m,t) {
    const time=Math.min(m.end,Math.max(0,t));
    let lo=0,hi=m.parts.length;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (m.parts[mid].b<time || (m.parts[mid].b===time && time<m.end)) lo=mid+1;
      else hi=mid;
    }
    const b=m.parts[lo];
    if (!b || b.a>time) return clock(time)+" · No sample";
    if (m.kind!=="target") return clock(time)+" · "+Math.round(b.v)+" "+m.unit;
    return clock(b.a)+"–"+clock(b.b)+" · "+stepName(b)+" · "+targetLabel(b,m.ftp);
  }
  function bind(root,m) {
    const input=root.querySelector('input[type="range"]'),cursor=root.querySelector(".ride-cursor");
    const readout=root.querySelector(".ride-inspection");
    const show=t=>{
      const text=inspect(m,t);
      input.value=t;
      input.setAttribute("aria-valuetext",text);
      cursor.hidden=false;
      cursor.style.left=100*t/m.end+"%";
      readout.textContent=text;
    };
    input.oninput=input.onfocus=()=>show(input.valueAsNumber);
    input.onpointermove=e=>{
      if (e.pointerType!=="mouse") return;
      const bounds=input.getBoundingClientRect();
      show(Math.round(m.end*Math.max(0,Math.min(1,(e.clientX-bounds.left)/bounds.width))));
    };
    root.querySelectorAll("[data-step]").forEach(button=>button.onclick=()=>{
      const b=m.parts[Number(button.dataset.step)];
      show(Math.floor((b.a+b.b)/2));
      input.focus();
    });
  }
  function mount(root,models) {
    const select=models.length>1?'<div class="ride-channels" role="group" aria-label="Recording channel">'+
      models.map((m,i)=>'<button type="button" data-channel="'+i+'">'+(m.kind==="watts"?"Power":"Heart rate")+'</button>').join("")+'</div>':"";
    root.innerHTML=select+'<div class="ride-graph"></div>';
    const panel=root.querySelector(".ride-graph");
    const render=index=>{
      const m=models[index];
      panel.innerHTML=chart(m);
      bind(panel,m);
      root.querySelectorAll("[data-channel]").forEach(button=>button.setAttribute("aria-pressed",String(Number(button.dataset.channel)===index)));
    };
    root.querySelectorAll("[data-channel]").forEach(button=>button.onclick=()=>render(Number(button.dataset.channel)));
    render(0);
  }
  return {targets,recorded,distribution,summary,plannedMini,recordedMini,chart,inspect,mount};
});
