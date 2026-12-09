/* Administrative activity and credential tools. Requests are authorized independently by the service. */
(function (root) {
  "use strict";
  const categories = [
    ["","All events"], ["authentication","Sign-ins and access"], ["passwords","Passwords and recovery"],
    ["adaptations","Workout adaptations"], ["training","Calendar and workouts"], ["integrations","Connections and sync"], ["operations","Service operations"]
  ];
  const names = {
    sign_in:"Sign-in", sign_out:"Sign-out", owner_recovery_code_issued:"Rider reset code",
    admin_password_issued:"Temporary admin password", workout_adaptation:"Workout adaptation", owner_audit_view:"Audit log opened",
    calendar_access:"Calendar opened", calendar_change:"Calendar saved", zwift_push:"Push to Zwift",
    garmin_refresh:"Garmin refresh", audit_export:"Audit archive", integration_access:"Connection status checked"
  };
  const reasons = {
    incorrect_password:"The username was recognized and the password check failed.",
    unknown_account:"The supplied username did not match an active account.",
    session_expired:"The session reached its expiry time.",
    session_credential_changed:"The account credentials changed after sign-in.",
    recovery_code_expired:"The recovery code expired before use.",
    recovery_code_invalid_or_used:"The code could not be verified or was already used.",
    rate_limited:"The account service is limiting repeat requests.",
    service_error:"The service encountered an unexpected error."
  };
  function friendly(value) {
    const words=String(value || "").replaceAll("_"," ");
    return words.slice(0,1).toUpperCase()+words.slice(1);
  }
  function make(tag,text,className) {
    const el=document.createElement(tag);
    if (text!==undefined) el.textContent=text;
    if (className) el.className=className;
    return el;
  }
  function mount(section,{request,signal,owner,mustChangePassword,changePassword,resetRider}) {
    if (mustChangePassword) {
      section.innerHTML='<article class="workspace-card admin-setup"><h2>Choose your admin password</h2><p>Replace your temporary password to access the audit log and rider account tools. You’ll sign in again after saving.</p><button class="button primary" type="button">Change password</button></article>';
      section.querySelector("button").onclick=changePassword;
      return;
    }
    section.innerHTML=`<nav class="admin-tabs" aria-label="Admin tools">
      <button type="button" data-tab="accounts">Account access</button>
      <button type="button" data-tab="log">Activity log</button>
      <button type="button" data-tab="signin">Sign-ins</button>
      <button type="button" data-tab="adaptations">Workout adaptations</button></nav>
      <section data-log class="workspace-card admin-card">
        <header><h2>Activity and sign-in log</h2><p>Filter account events or look up the support reference from an error message.</p></header>
        <form id="audit-filters" class="admin-filters">
          <label class="field">Event category<select name="group"></select></label>
          <label class="field">Outcome<select name="outcome"><option value="">All outcomes</option><option value="error">Failed</option><option value="ok">Successful</option></select></label>
          <label class="field">Time range<select name="period"><option value="1">Last 24 hours</option><option selected value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="">All time</option></select></label>
          <label class="field">Actor<input name="actor" list="audit-account-names" maxlength="80" autocomplete="off" placeholder="Type or select a name"></label>
          <label class="field">Related account<input name="rider" list="audit-account-names" maxlength="80" autocomplete="off" placeholder="Exact name"></label>
          <datalist id="audit-account-names"></datalist>
          <label class="field admin-ref">Support reference<input name="request" maxlength="36" spellcheck="false" autocomplete="off" placeholder="Request ID"></label>
          <div class="admin-filter-actions"><button type="submit" class="button primary">Apply filters</button><button type="reset" class="button">Clear</button></div>
        </form>
        <div class="admin-results-head"><h3>Events</h3>
          <label class="admin-page-size">Show <select name="page-size" form="audit-filters">
            ${Array.from({length:10},(_,i)=>'<option>'+(i+1)*50+'</option>').join("")}<option value="all">All matching events</option>
          </select></label><button type="button" class="button" data-refresh>Refresh</button>
          <button type="button" class="button" data-download hidden disabled>Download JSON</button></div>
        <p class="admin-status" data-status role="status"></p><div class="admin-events"></div>
        <nav class="admin-pages" aria-label="Event pages"><button class="button" data-prev type="button">Newer</button><span data-page></span><button class="button" data-next type="button">Older</button></nav>
      </section>
      <section class="workspace-card admin-card" data-accounts hidden><h2>Account access</h2>
        <div class="admin-access-row"><div><h3>Rider password reset</h3><p>Generate a 24-hour recovery code for one rider or all eligible riders. Give each rider their own code.</p></div>
        <button type="button" class="button" data-reset>Reset rider passwords</button></div>

      </section>`;
    const get=q=>section.querySelector(q);
    const log=get("[data-log]"), accounts=get("[data-accounts]"), form=get("form");
    const rows=get(".admin-events"), status=get("[data-status]"), prev=get("[data-prev]"), next=get("[data-next]");
    for (const [value,label] of categories) form.elements.group.add(new Option(label,value));
    get("[data-reset]").onclick=resetRider;
    const download=get("[data-download]");
    let loaded=[];
    download.onclick=()=>{
      const blob=new Blob([JSON.stringify(loaded,null,2)],{type:"application/json"});
      const url=URL.createObjectURL(blob);
      const link=make("a");
      link.href=url;
      link.download="switchback-workout-adaptations.json";
      link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    };
    const tabs=section.querySelectorAll("[data-tab]");
    function openTab(tab) {
      currentTab=tab.dataset.tab;
      log.hidden=currentTab==="accounts"; accounts.hidden=!log.hidden;
      if (!log.hidden) {
        form.elements.group.closest("label").hidden=currentTab!=="log";
        download.hidden=currentTab!=="adaptations";
        log.querySelector("h2").textContent=currentTab==="signin" ? "Sign-in history" :
          currentTab==="adaptations" ? "Workout adaptations" : "Activity and sign-in log";
        log.querySelector("header p").textContent=currentTab==="adaptations"
          ? "Review saved workout changes and download the loaded events."
          : "Filter account events or look up the support reference from an error message.";
        firstPage();
      }
      tabs.forEach(item=>item.setAttribute("aria-pressed",String(item===tab)));
      if (log.hidden) sequence++;
    }
    for (const tab of tabs) tab.onclick=()=>openTab(tab);
    let currentTab, cursors=[null], following=null, filters, sequence=0;
    const size=form.elements["page-size"];
    const choices=get("#audit-account-names");
    function readFilters() {
      const result=new URLSearchParams();
      for (const name of ["group","outcome","actor","rider","request"]) {
        const value=form.elements[name].value.trim();
        if (value) result.set(name,value);
      }
      if (currentTab==="signin") result.set("group","signin");
      if (currentTab==="adaptations") result.set("group","adaptations");
      if (form.elements.period.value) result.set("since",new Date(Date.now()-Number(form.elements.period.value)*86400000).toISOString());
      return result;
    }
    function showEvent(event,format) {
      const [action,reason]=event.event.split(":");
      const wrap=make("details",undefined,"admin-event");
      const summary=make("summary");
      const outcome=event.status<400 ? "Success" : "Failed";
      const change=event.details ? JSON.parse(event.details) : null;
      const label=change ? change.date+" · "+change.after.title : names[action] || friendly(action);
      summary.append(make("span",label,"admin-action"),
        make("span",event.actor || event.subject || "Unidentified","admin-actor"),
        make("time",format.format(new Date(event.occurred_at)),"admin-time"),
        make("span",outcome,"admin-outcome "+(event.status<400 ? "ok" : "failed")));
      const detail=make("dl",undefined,"admin-detail");
      for (const [label,value] of [["Actor",event.actor],["Affected account",event.subject],["HTTP status",String(event.status)],
          ["Recorded at (UTC)",event.occurred_at],["Support reference",event.request_id],["Event",event.event],
          ["Actor role",event.actor_role],["Method",event.method],["Route",event.route],
          ["Response time",Number.isFinite(event.duration_ms) ? event.duration_ms+" ms" : null],
          ["Source IP",event.client_ip],["IP country",event.country],["Network ASN",event.asn],
          ["Cloudflare Ray ID",event.edge_request_id],["User agent",event.user_agent],
          ["Affected accounts",event.targets ? JSON.parse(event.targets).join(", ") : null]]) {
        detail.append(make("dt",label),make("dd",value || "—"));
      }
      if (change) {
        const dose=row=>row ? [row.title, row.minutes+" min", row.ifactor==null ? null : "IF "+row.ifactor.toFixed(2),
          row.tss==null ? null : row.tss+" TSS"].filter(Boolean).join(" · ") : "—";
        for (const [label,value] of [["Workout date",change.date],["Change",friendly(change.change)],
            ["Before",dose(change.before)],["After",dose(change.after)],["Planner reason",change.reason],
            ["Calendar revision",String(change.revision)],["Workout ID",change.workoutId]]) {
          detail.append(make("dt",label),make("dd",value || "—"));
        }
      }
      wrap.append(summary);
      if (reason) wrap.append(make("p",reasons[reason] || friendly(reason)+".","admin-reason"));
      wrap.append(detail);
      const actions=make("div",undefined,"admin-event-actions");
      if (event.subject || event.actor) {
        const filter=make("button","Filter by account","button"); filter.type="button";
        filter.onclick=()=>{
          form.elements.actor.value="";
          form.elements.rider.value=event.subject || event.actor;
          form.elements.request.value="";
          firstPage(); form.elements.rider.focus();
        };
        actions.append(filter);
      }
      if (root.navigator.clipboard?.writeText) {
        const copy=make("button","Copy support reference","button"); copy.type="button";
        copy.onclick=async()=>{
          try {await root.navigator.clipboard.writeText(event.request_id);copy.textContent="Reference copied";}
          catch {copy.textContent="Select the reference above to copy";}
        };
        actions.append(copy);
      }
      wrap.append(actions); rows.append(wrap);
    }
    async function load() {
      const version=++sequence;
      const query=new URLSearchParams(filters);
      if (cursors.at(-1)) query.set("before",String(cursors.at(-1)));
      const showAll=size.value==="all";
      query.set("limit",showAll ? "250" : size.value);
      loaded=[];
      download.disabled=true;
      prev.disabled=next.disabled=true;
      following=null; rows.replaceChildren();
      status.textContent="Loading events…"; get("[data-page]").textContent="";
      try {

        const zone=root.RidePlanner?.clock?.zone() || Intl.DateTimeFormat().resolvedOptions().timeZone;
        const format=new Intl.DateTimeFormat(undefined,{timeZone:zone,month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit",second:"2-digit"});
        let total=0;
        do {
          const {events,next:cursor,actors}=await request("owner/audit?"+query,{signal});
          if (signal.aborted || sequence!==version) return;
          if (actors) choices.replaceChildren(...actors.map(actor=>new Option(actor)));
          for (const event of events) showEvent(event,format);
          if (currentTab==="adaptations") {
            for (const {id,occurred_at,event,actor,subject,request_id,route,details} of events)
              loaded.push({id,occurred_at,event,actor,subject,request_id,route,details:JSON.parse(details)});
            download.disabled=!loaded.length;
          }
          total+=events.length;
          following=cursor;
          if (cursor) query.set("before",String(cursor));
          status.textContent=showAll && cursor ? "Loaded "+total+" events. Loading more…" :
            total ? total+" events · "+zone+" · Select an event for details." : "No events match these filters.";
        } while (showAll && following);
        get("[data-page]").textContent=showAll ? "All matching events" : "Page "+cursors.length;
      } catch (error) {
        if (signal.aborted || sequence!==version) return;
        status.textContent=error.message+(error.requestId ? " Support reference "+error.requestId : "");
      } finally {
        if (!signal.aborted && sequence===version) {
          prev.disabled=cursors.length<2; next.disabled=!following;
        }
      }
    }
    function firstPage() {cursors=[null]; filters=readFilters(); load();}
    prev.onclick=()=>{if (cursors.length>1) {cursors.pop();load();}};
    next.onclick=()=>{if (following) {cursors.push(following);load();}};
    form.onsubmit=e=>{e.preventDefault();firstPage();};
    form.onreset=()=>queueMicrotask(firstPage);
    get("[data-refresh]").onclick=firstPage;
    size.onchange=firstPage;
    openTab(tabs[0]);
  }
  root.SwitchbackAdmin={mount};
})(window);
