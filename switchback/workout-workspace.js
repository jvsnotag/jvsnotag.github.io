/* Discover, save and schedule workouts in the rider's own workspace. */
(function (root,factory) {
  if (typeof module==="object" && module.exports) module.exports=factory(require("./workout-library.js"));
  else root.RideWorkoutWorkspace=factory(root.RideWorkoutLibrary);
})(typeof window==="undefined" ? globalThis : window,function (library) {
  "use strict";
  const sections={library:"Workout library",adaptive:"Ride suggestions",favorites:"Favorites",custom:"My workouts",community:"Community workouts",scheduled:"Scheduled workouts"};
  const durationBand=minutes=>minutes<=45?"short":minutes<=60?"hour":minutes<=90?"long":"extended";
  function intensityBand(factor) {
    const displayed=Number(factor.toFixed(2));
    return displayed<.75 ? "low" : displayed<.85 ? "medium" : "high";
  }
  const size=9;
  let tab="library",page=0,ctx=null,libraryCache=null;
  let community=null;
  async function loadCommunity(cursors=[null]) {
    if (!ctx?.api.community) return;
    const {api,node}=ctx, form=node.querySelector("#community-filters");
    const current={cursors,items:[],next:null,busy:true,error:""};
    community=current;
    draw();
    try {
      const result=await api.community.list(cursors.at(-1),form.elements.q.value.trim(),form.elements.scope.value==="mine");
      current.items=result.items;
      current.next=result.next;
    } catch(error) { current.error=error.message; }
    current.busy=false;
    if (community===current && tab==="community") draw();
  }
  function communityCollection() {
    const {api,model}=ctx, esc=api.escape;
    setCount("");
    if (!api.community) return '<p class="workout-empty">Sign in with a rider account to browse and share community workouts.</p>';
    if (!community || community.busy) {setCount("Loading shared workouts…");return "";}
    if (community.error) return '<div class="workout-empty"><p role="alert">'+esc(community.error)+'</p>'+
      '<button type="button" class="button" data-community-action="retry">Try again</button></div>';
    const cards=community.items.map(({id,recipe,author,mine})=>{
      const saved=savedLibrary().lib.templates.some(template=>template.id==="community-copy-"+id);
      const view='<button type="button" data-community-id="'+Number(id)+'" data-community-action="preview">';
      return '<article class="library-card" data-type="'+esc(model.zones[recipe.focus])+'"><div class="library-card-copy"><div class="library-card-top"><span>'+
        esc(model.focuses[recipe.focus])+'</span></div><h3>'+view+esc(recipe.name)+'</button></h3><small class="shared-author">Shared by '+
        esc(author)+'</small><p>'+esc(recipe.description)+'</p></div>'+profile(recipe)+metricsMarkup(model.metrics(recipe),api)+
        '<div class="workout-card-foot"><button type="button" class="button" data-community-action="preview" data-community-id="'+Number(id)+'">View workout</button>'+
        (!mine && api.canEdit() ? '<button type="button" class="button" data-community-action="save" data-community-id="'+Number(id)+'"'+
          (saved?' disabled>Saved to My workouts':' >Save to My workouts')+'</button>' : '')+
        (mine?'<button type="button" class="button" data-community-action="unshare" data-community-id="'+Number(id)+'">Unshare</button>':'')+'</div></article>';
    });
    const paged=community.cursors.length>1 || community.next;
    return (cards.length?'<div class="workout-library-list">'+cards.join("")+'</div>':
      '<p class="workout-empty">No shared workouts in this collection match your search.</p>')+
      (paged?'<nav class="workout-pagination" aria-label="Community workout pages"><button type="button" class="button" data-community-action="previous"'+
        (community.cursors.length===1?' disabled':'')+'>Previous</button><span>Page '+community.cursors.length+
        '</span><button type="button" class="button" data-community-action="next"'+(community.next?'':' disabled')+'>Next</button></nav>':"");
  }
  function confirmSharing(recipe,removeId) {
    const {api,model}=ctx;
    if (!api.community || !api.canEdit()) return;
    const verb=removeId?"Unshare workout":"Share workout";
    const detail=removeId?"This removes the community listing. Riders keep copies they have already saved.":
      'Other signed-in riders can see your username, the workout name, description and interval steps. Sharing again updates this copy.';
    api.modal(api.modalHead("Community",verb)+'<section class="dialog-body"><h3>'+api.escape(recipe.name)+'</h3><p>'+
      detail+'</p>'+(removeId?"":'<p>'+api.escape(recipe.description)+'</p>'+profile(recipe)+metricsMarkup(model.metrics(recipe),api)+
      '<details><summary>Review shared steps</summary><ol>'+recipe.steps.map(step=>'<li>'+api.escape((step.label?step.label+" · ":"")+
        (step.kind==="repeat"?step.count+" × "+step.onSeconds+"s at "+step.onPower+"% / "+step.offSeconds+"s at "+step.offPower+"%":
          step.seconds+"s at "+(step.power ?? (step.from+"–"+step.to))+"%"))+'</li>').join("")+'</ol></details>')+
      '<p data-share-message role="alert"></p><div class="dialog-actions"><button type="button" class="button" data-close>Cancel</button>'+
      '<button type="button" class="button primary" id="confirm-community">'+verb+'</button></div></section>');
    const button=document.querySelector("#confirm-community");
    const sameRider=()=>ctx?.api.community===api.community && ctx?.api.communityRider===api.communityRider;
    button.onclick=async()=>{
      if (!sameRider() || !button.isConnected) return;
      button.disabled=true;
      try {
        if (removeId) await api.community.unshare(removeId);
        else await api.community.publish(recipe);
        if (!sameRider()) return;
        if (button.isConnected) api.close();
        api.notify(removeId?"Workout removed from Community.":"Workout shared to Community.");
        if (tab==="community") loadCommunity();
      } catch(error) {
        if (!sameRider() || !button.isConnected) return;
        button.closest("section").querySelector("[data-share-message]").textContent=error.status===409?
          "You can share up to 20 workouts. Unshare one before adding another.":error.message;
        button.disabled=false;
      }
    };
  }
  function matches(template,metrics,filters,labels) {
    return (!filters.focus || template.focus===filters.focus) &&
      (!filters.length || durationBand(metrics.minutes)===filters.length) &&
      (!filters.intensity || intensityBand(metrics.ifactor)===filters.intensity) &&
      library.matchesSearch(template,filters.query,labels);
  }
  function profile(recipe) {
    return '<div class="workout-chart-thumb">'+window.RideWorkoutStudio.chart(recipe,ctx.state.settings.ftp)+'</div>';
  }
  function savedLibrary() {
    const {model,state}=ctx, raw=state.settings.workoutLibrary;
    if (!libraryCache || libraryCache.raw!==raw) {
      const lib=model.library(raw);
      const first=[],more=[],seen=new Set();
      for (const recipe of model.catalog) {
        (seen.has(recipe.focus) ? more : first).push(recipe);
        seen.add(recipe.focus);
      }
      const rows=[...first,...more,...lib.templates].map((recipe,i)=>({recipe,metrics:model.metrics(recipe),custom:i>=model.catalog.length}));
      libraryCache={raw,lib,rows};
    }
    return libraryCache;
  }
  function metricsMarkup(m,api) {
    return '<dl class="workout-card-metrics"><div><dt>Duration</dt><dd>'+api.escape(api.duration(m.minutes))+
      '</dd></div><div><dt>IF</dt><dd>'+Number(m.ifactor).toFixed(2)+'</dd></div><div><dt>Est. TSS</dt><dd>'+Math.round(m.tss)+'</dd></div></dl>';
  }
  function filters() {
    const node=ctx.node;
    return {query:node.querySelector("#workout-search").value.trim(),
      focus:node.querySelector("#workout-focus").value,length:node.querySelector("#workout-length").value,
      intensity:node.querySelector("#workout-intensity").value};
  }
  function resetFilters() {
    for (const id of ["workout-search","workout-focus","workout-length","workout-intensity"])
      ctx.node.querySelector("#"+id).value="";
  }
  function card({recipe,metrics,custom},lib) {
    const {api,model}=ctx, esc=api.escape, id=esc(recipe.id), label=esc(recipe.name);
    const favorite=lib.favorites.includes(recipe.id);
    const actions=custom && api.canEdit() ? '<div class="workout-card-tools">'+
      '<button type="button" data-custom-action="edit" data-template="'+id+'" aria-label="Edit '+label+'">Edit</button>'+
      '<button type="button" data-custom-action="duplicate" data-template="'+id+'" aria-label="Duplicate '+label+'">Duplicate</button>'+
      (api.community?'<button type="button" data-share-template="'+id+'" aria-label="Share '+label+' to Community">Share</button>':'')+
      '<button type="button" data-custom-action="remove" data-template="'+id+'" aria-label="Delete '+label+'">Delete</button></div>' : "";
    const star=api.canEdit() ? '<button type="button" class="workout-star" data-favorite="'+id+'" aria-label="Favorite '+label+
      '" aria-pressed="'+favorite+'" title="'+(favorite?"Remove from favorites":"Add to favorites")+'">'+
      '<span aria-hidden="true">'+(favorite?"★":"☆")+'</span></button>' : "";
    return '<article class="library-card" data-type="'+model.zones[recipe.focus]+'"><div class="library-card-copy"><div class="library-card-top"><span>'+
      esc(model.focuses[recipe.focus])+'</span>'+star+'</div><h3><button type="button" data-preview="'+id+'">'+label+'</button></h3>'+
      '<p>'+esc(recipe.description)+'</p></div>'+profile(recipe)+metricsMarkup(metrics,api)+
      '<div class="workout-card-foot"><button type="button" class="button" data-preview="'+id+'" aria-label="View '+label+'">View workout</button>'+actions+'</div></article>';
  }
  function pageNav(total) {
    const count=Math.ceil(total/size);
    if (count<=1) return "";
    return '<nav class="workout-pagination" aria-label="Workout result pages">'+
      '<button type="button" class="button" data-workout-page="-1"'+(page===0?' disabled':'')+'>Previous</button>'+
      '<span>Page '+(page+1)+' of '+count+'</span><button type="button" class="button" data-workout-page="1"'+
      (page+1>=count?' disabled':'')+'>Next</button></nav>';
  }
  function setCount(text) {ctx.node.querySelector("#workout-result-count").textContent=text;}
  function collection(lib) {
    const {model,api}=ctx;
    const all=savedLibrary().rows;
    const list=tab==="custom"?all.filter(t=>t.custom):tab==="favorites"?all.filter(t=>lib.favorites.includes(t.recipe.id)):all;
    const criteria=filters();
    const found=list.filter(item=>matches(item.recipe,item.metrics,criteria,model.focuses));
    page=Math.min(page,Math.max(0,Math.ceil(found.length/size)-1));
    setCount(list.length ? found.length+" "+(found.length===1?"workout":"workouts") : "");
    if (!found.length) {
      if (list.length) return '<div class="workout-empty"><p>No workouts match these filters.</p>'+
        '<button class="button" type="button" data-reset-workouts>Clear filters</button></div>';
      if (tab==="favorites") return '<div class="workout-empty"><p>Star a workout in the library to find it here.</p>'+
        '<button type="button" class="button" data-workout-tab="library">Browse library</button></div>';
      return '<div class="workout-empty"><p>'+ (api.canEdit()?"Create a workout and save its steps here for another ride.":"No custom workouts saved.")+'</p></div>';
    }
    return '<div class="workout-library-list">'+found.slice(page*size,(page+1)*size).map(item=>card(item,lib)).join("")+'</div>'+pageNav(found.length);
  }
  // Only borrow an unambiguous calendar duration. A moved workout, a custom
  // template or a quality day should never imply extra time for a new recipe.
  function plannedDuration(state,date) {
    const rows=state.workouts.filter(w=>w.date===date);
    if (rows.length!==1) return null;
    const w=rows[0], base=w.adaptive?.base || w;
    const original=/^(?:builder|plan)-(\d{4}-\d{2}-\d{2})(?:-\d+)?$/.exec(w.id)?.[1];
    if (original!==date || w.fixed || w.plannedRide || w.done || w.pinned || w.followUp || w.estimated===false ||
        !["endurance","recovery"].includes(w.type) || base.type!==w.type || !(w.ifactor>0 && w.ifactor<=.75) ||
        (w.adaptive && w.adaptive.level!=="extend") ||
        (base.structure && base.structure.templateId!=="generated-"+w.type) ||
        !Number.isInteger(w.minutes) || w.minutes<20 || w.minutes>360) return null;
    const adaptive=window.RideAdaptive, zone=window.RidePlanner.clock.zone(state.settings);
    if (state.activities.some(a=>adaptive.isRecordedRide(a) && adaptive.recordedDay(a,zone)===date)) return null;
    const plan=adaptive.planForDate(adaptive.seasonPlans(state.settings),date);
    const available=adaptive.dayAvailability(plan,date);
    const minutes=Math.min(w.minutes,w.maxMinutes ?? Infinity,available?.minutes ?? Infinity);
    return minutes>=20 ? minutes : null;
  }
  function adaptiveRide() {
    const {state,api,node}=ctx;
    const date=node.querySelector("#suggestion-date"),duration=node.querySelector("#suggestion-duration");
    const focus=node.querySelector("#suggestion-focus").value;
    if (!ctx.durationSet) {
      const minutes=focus==="auto" && date.value && date.validity.valid ? plannedDuration(state,date.value) : null;
      duration.value=String(minutes ?? 60);
    }
    setCount("");
    if (!date.value || !date.validity.valid || !duration.value || !duration.validity.valid) {
      return '<p class="workout-empty">Choose today or a future date and 20 to 360 available minutes.</p>';
    }
    const requested=Number(duration.value);
    try {
      const result=window.RideWorkoutTools.preview(state,{date:date.value,today:api.today,focus,minutes:requested,difficulty:1,structured:true},window.RideAdaptive);
      const {workout,evidence,day}=result;
      const blocked=result.blocked;
      if (blocked) return '<div class="adaptive-result"><div><h3>'+ (workout.type==="rest"?"Rest day":"Calendar commitment")+'</h3>'+
        '<p>'+api.escape(blocked)+'</p><a href="#calendar" data-nav="calendar" data-plan-week="'+api.escape(date.value)+'">View this week</a></div></div>';
      const why=window.RideWorkoutWhy?.render(workout,{preview:result,ftp:state.settings.ftp});
      const reason=[result.focusReason,result.durationNote,result.progressNote,workout.adaptive?.reason || day?.reason].filter(Boolean).join(" ");
      const chart=workout.type==="rest" ? "" : profile(window.RideZwift.templateFromWorkout(workout));
      return '<div class="adaptive-result" data-type="'+api.escape(workout.type)+'"><div><h3>'+api.escape(library.displayTitle(workout))+'</h3><p>'+
        api.escape(workout.notes || "")+'</p>'+(why || (reason?'<p class="adaptive-reason">'+api.escape(reason)+'</p>':''))+
        '<p class="adaptive-evidence">'+api.escape(evidence.count+" recorded "+(evidence.count===1?"activity":"activities")+" · "+evidence.load+
          " estimated load points in the seven days through "+api.formatDate(evidence.end))+'</p>'+
        '<button class="button" type="button" data-suggested-focus="'+api.escape(focus)+'">Review suggestion</button>'+
        (workout.type!=="rest" ? '<div class="dialog-actions"><button class="button" type="button" data-workout-offer="easier" data-suggested-focus="'+api.escape(focus)+'">Easier</button>'+
        '<button class="button" type="button" data-workout-offer="shorter" data-suggested-focus="'+api.escape(focus)+'">Shorter</button></div>' : '')+'</div><div>'+
        chart+metricsMarkup({minutes:workout.minutes,ifactor:workout.ifactor||0,tss:window.RidePlanner.stress(workout)},api)+'</div></div>';
    } catch (error) {return '<p class="workout-empty">'+api.escape(error.message)+'</p>';}
  }
  function scheduled() {
    const {state,api}=ctx;
    const recorded=api.plannedMatches();
    const isRide=w=>w.minutes>0 && w.type!=="rest";
    const rides=state.workouts.filter(w=>w.date>=api.today && !window.RideAdaptive?.isPaused?.(w) && (isRide(w) || (w.adaptive?.base && isRide(w.adaptive.base))) && !w.done &&
      w.followUp?.choice!=="replace" && !recorded.has(w.id)).sort((a,b)=>a.date.localeCompare(b.date) ||
      (a.plannedRide?.startTime || "24:00").localeCompare(b.plannedRide?.startTime || "24:00") || a.id.localeCompare(b.id));
    page=Math.min(page,Math.max(0,Math.ceil(rides.length/size)-1));
    setCount(rides.length ? rides.length+" upcoming "+(rides.length===1?"session":"sessions") : "");
    if (!rides.length) return '<div class="workout-empty"><p>No upcoming workouts. Choose a workout from the library to schedule it.</p>'+
      '<button type="button" class="button" data-workout-tab="library">Browse library</button></div>';
    const canEdit=api.canEdit(), studio=window.RideWorkoutStudio;
    const byDate=canEdit ? studio.recordings(state,recorded) : null;
    return '<ul class="scheduled-workout-list">'+rides.slice(page*size,(page+1)*size).map(w=>{
      const date=api.escape(api.formatDate(w.date)), id=api.escape(w.id);
      const edit=canEdit && studio.canEditScheduled(state,w,api.today,byDate);
      const detail=w.type==="rest" && w.adaptive ? "Adapted from "+w.adaptive.base.title+" · "+api.duration(w.adaptive.base.minutes)+" originally" :
        [api.rideTypeLabel(w),api.duration(w.minutes),Math.round(window.RidePlanner.stress(w))+" TSS",w.adaptive?.reason?"Adapted":""].filter(Boolean).join(" · ");
      return '<li data-type="'+api.escape(w.type)+'"><div class="scheduled-when"><time datetime="'+api.escape(w.date)+'">'+date+'</time>'+
        (w.plannedRide?.startTime?'<small>'+api.escape(api.timeLabel(w.plannedRide.startTime)+' '+window.RidePlanner.clock.label())+'</small>':'')+'</div>'+
        '<div class="scheduled-title"><button data-workout="'+id+'" type="button">'+api.escape(library.displayTitle(w))+'</button><small>'+api.escape(detail)+'</small></div>'+
        (edit?'<button type="button" class="button" data-edit-session="'+id+'">Edit workout</button>':'<button type="button" class="button" data-workout="'+id+'">View details</button>')+
        '</li>';
    }).join("")+'</ul>'+pageNav(rides.length);
  }
  function draw() {
    if (!ctx) return;
    const {node,api}=ctx, {lib}=savedLibrary();
    node.querySelectorAll(".workout-tabs [data-workout-tab]").forEach(b=>{
      if (tab===b.dataset.workoutTab) b.setAttribute("aria-current","page");
      else b.removeAttribute("aria-current");
    });
    node.querySelector("#workout-browser-title").textContent=sections[tab];
    node.querySelector("#workout-filters").hidden=tab==="adaptive" || tab==="scheduled" || tab==="community";
    node.querySelector("#community-filters").hidden=tab!=="community" || !api.community;
    node.querySelector("#adaptive-controls").hidden=tab!=="adaptive";
    node.querySelector("#workout-request").hidden=tab!=="adaptive";
    node.querySelector("#workout-tools-open").hidden=!api.canEdit();
    node.querySelector("#workout-results").innerHTML=tab==="community" ? communityCollection() : tab==="scheduled" ? scheduled() : tab==="adaptive" ? adaptiveRide() : collection(lib);
  }
  function commitLibrary(next) {
    const {state,api}=ctx;
    return api.canEdit() && api.applyPlan({workouts:state.workouts,settings:{workoutLibrary:next}});
  }
  function removeTemplate(id) {
    const {state,api,model}=ctx;
    const lib=model.library(state.settings.workoutLibrary), saved=lib.templates.find(t=>t.id===id);
    if (!saved || !api.canEdit()) return;
    const before=JSON.stringify(state.settings.workoutLibrary);
    api.modal(api.modalHead("My workouts","Delete "+saved.name+"?")+'<div class="dialog-body"><p>This deletes the saved template. Rides already scheduled from it keep their workouts.</p>'+
      '<div class="dialog-actions"><button type="button" class="button" data-close>Cancel</button><button type="button" class="button danger" id="delete-workout-template">Delete template</button></div></div>');
    document.querySelector("#delete-workout-template").onclick=()=>{
      if (!ctx || !api.canEdit()) return;
      if (before!==JSON.stringify(state.settings.workoutLibrary)) {api.close();api.notify("Your library changed. Review the template again.");return;}
      if (commitLibrary(model.removeTemplate(lib,id))) {api.close();api.notify("Workout template deleted.");}
    };
  }
  function click(e) {
    const b=e.target.closest("button"); if (!b || !ctx) return;
    if (b.dataset.workoutTab) {
      if (tab!==b.dataset.workoutTab) {
        const fromEmptyState=!b.closest(".workout-tabs");
        tab=b.dataset.workoutTab;page=0;resetFilters();
        if (tab==="community" && ctx.api.community) loadCommunity(); else draw();
        if (fromEmptyState) ctx.node.querySelector('.workout-tabs [aria-current="page"]').focus();
      }
      return;
    }
    if (b.hasAttribute("data-reset-workouts")) {resetFilters();page=0;draw();ctx.node.querySelector("#workout-search").focus();return;}
    if (b.dataset.workoutPage) {page=Math.max(0,page+Number(b.dataset.workoutPage));draw();ctx.node.querySelector("#workout-browser-title").focus();return;}
    const {api,state,model}=ctx, {lib}=savedLibrary();
    if (b.dataset.shareTemplate) {
      const recipe=lib.templates.find(item=>item.id===b.dataset.shareTemplate);
      if (recipe) confirmSharing(model.validateTemplate(recipe));
      return;
    }
    if (b.dataset.communityAction) {
      const action=b.dataset.communityAction, item=community?.items.find(row=>row.id===Number(b.dataset.communityId));
      if (action==="preview" && item) window.RideWorkoutStudio.open(state,api,{mode:"preview",recipe:item.recipe,date:api.defaultDate});
      if (action==="save" && item && api.canEdit()) {
        try {
          const id="community-copy-"+item.id;
          if (!lib.templates.some(template=>template.id===id) && commitLibrary(model.saveTemplate(lib,{...item.recipe,id})))
            api.notify("Saved to My workouts.");
        } catch(error) {api.notify(error.message);}
      }
      if (action==="unshare" && item?.mine) confirmSharing(item.recipe,item.id);
      if (action==="next" && community?.next) loadCommunity([...community.cursors,community.next]);
      if (action==="previous" && community?.cursors.length>1) loadCommunity(community.cursors.slice(0,-1));
      if (action==="retry") loadCommunity(community?.cursors);
      return;
    }
    if (b.dataset.favorite && api.canEdit()) {
      try {
        if (commitLibrary(model.toggleFavorite(lib,b.dataset.favorite))) {
          const control=Array.from(ctx.node.querySelectorAll("[data-favorite]")).find(el=>el.dataset.favorite===b.dataset.favorite);
          (control || ctx.node.querySelector('.workout-tabs [aria-current="page"]')).focus({preventScroll:true});
        }
      } catch(error) {api.notify(error.message);}
      return;
    }
    if (b.dataset.customAction==="remove") {removeTemplate(b.dataset.template);return;}
    const id=b.dataset.preview || b.dataset.template;
    if (id) {
      const saved=lib.templates.find(t=>t.id===id);
      const recipe=saved || model.catalog.find(t=>t.id===id);
      if (recipe) window.RideWorkoutStudio.open(state,api,{mode:b.dataset.customAction || "preview",...(saved?{templateId:id}:{recipe}),date:api.defaultDate});
    }
  }
  function render(node,state,api) {
    const model=library;
    if (!node.dataset.workspaceReady) {
      node.dataset.workspaceReady="true";
      const select=node.querySelector("#workout-focus");
      const focusOptions=Object.entries(model.focuses).map(([key,label])=>
        '<option value="'+api.escape(key)+'">'+api.escape(label)+'</option>').join("");
      select.innerHTML='<option value="">All focuses</option>'+focusOptions;
      node.querySelector("#suggestion-focus").innerHTML='<option value="auto">Based on my training</option>'+focusOptions;
      node.querySelector("#workout-request").addEventListener("submit",event=>{
        event.preventDefault();
        if (ctx?.node!==node) return;
        const status=node.querySelector("#workout-request-status");
        try {
          const {minutes,focus}=window.RideWorkoutLibrary.request(event.currentTarget.elements.request.value);
          if (minutes) {
            ctx.durationSet=true;
            node.querySelector("#suggestion-duration").value=minutes;
          }
          if (focus) node.querySelector("#suggestion-focus").value=focus;
          status.textContent="Review your time and focus below.";
          draw();
        } catch (error) {status.textContent=error.message;}
      });
      const communityForm=node.querySelector("#community-filters");
      communityForm.addEventListener("submit",event=>{event.preventDefault();loadCommunity();});
      communityForm.elements.scope.addEventListener("change",()=>loadCommunity());
      node.addEventListener("click",click);
      node.addEventListener("input",e=>{
        if (ctx?.node!==node || !e.target.closest("#workout-filters,#adaptive-controls")) return;
        if (e.target===node.querySelector("#suggestion-duration")) ctx.durationSet=true;
        page=0;draw();
      });
    }
    const riderChanged=ctx?.api.communityRider!==api.communityRider;
    if (riderChanged) { community=null; node.querySelector("#community-filters").reset(); }
    const returning=ctx?.node===node && !riderChanged;
    if (ctx && riderChanged) resetSuggestions(node);
    const selectedChanged=returning && ctx.api.defaultDate!==api.defaultDate;
    ctx={node,state,api,model,durationSet:returning && ctx.durationSet};
    const date=node.querySelector("#suggestion-date");
    date.min=api.today;
    if (selectedChanged || !date.value || date.value<api.today) date.value=api.defaultDate;
    if (riderChanged && tab==="community" && api.community) loadCommunity(); else draw();
  }
  function resetSuggestions(node) {
    node.querySelector("#workout-request").reset();
    node.querySelector("#workout-request-status").textContent="";
    node.querySelector("#suggestion-date").value="";
    node.querySelector("#suggestion-duration").value="60";
    node.querySelector("#suggestion-focus").value="auto";
  }
  function reset() {
    if (ctx) {
      resetFilters();
      resetSuggestions(ctx.node);
      ctx.node.querySelector("#community-filters").reset();
      ctx.node.querySelector("#workout-results").textContent="";
      ctx.node.querySelector("#workout-result-count").textContent="";
    }
    tab="library";page=0;ctx=null;libraryCache=null;community=null;
  }
  return {render,reset,matches};
});
