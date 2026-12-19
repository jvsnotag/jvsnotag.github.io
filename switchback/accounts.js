/* Switchback account sessions and calendar access. */
(function (root) {
  "use strict";
  const storageKey = "switchback.rider.session.v1";
  const demoAccounts = new Set(["test"]);
  const demoKey = "switchback.demo.board.v1";
  const previewKey = "switchback.demo.preview.v1";
  function supportMessage(error) {
    return error.message+(error.requestId ? " Support reference: "+error.requestId : "");
  }

  function create({modal, modalHead, close, refreshBoard, demoToday, onSessionEnd = () => {}, allowAccounts = true}) {
    const configured = allowAccounts && root.SwitchbackAccountConfig?.api;
    const endpoint = configured && new URL(configured);
    const base = endpoint?.protocol === "https:" ? endpoint.href.replace(/\/$/, "") : null;
    let token = "";
    let username = "";
    let role = "", mustChangePassword = false;
    const canAdmin=()=>role === "owner-viewer" || role === "admin";
    let demoSeed;
    const telemetryCache = new Map();
    let telemetryEpoch = 0;
    function clearTelemetry() { telemetryCache.clear(); telemetryEpoch++; }
    // Preview sessions never hold account credentials. A real session always takes priority.
    let preview = false;
    try {
      if (allowAccounts) token = root.sessionStorage.getItem(storageKey) || "";
      preview = !token && Boolean(root.sessionStorage.getItem(previewKey));
    } catch {}

    function clearSession() {
      token = username = role = "";
      mustChangePassword=false;
      clearTelemetry();
      try {
        if (!preview) { root.sessionStorage.removeItem(storageKey); root.sessionStorage.removeItem(demoKey); }
        root.sessionStorage.removeItem(previewKey);
      } catch {}
      preview = false;
      onSessionEnd();
    }
    async function request(path, {method = "GET", body, authenticated = true, signal} = {}) {
      if (preview) throw new Error("Exit the demo to use your rider account.");
      if (!base) throw new Error("Rider sign-in is awaiting service setup.");
      if (authenticated && !token) throw new Error("Sign in to view your rider account.");
      const headers = {Accept:"application/json"};
      if (authenticated) headers.Authorization = "Bearer " + token;
      if (body) headers["Content-Type"] = "application/json";
      const manual = path.startsWith("manual/");
      const timeout = AbortSignal.timeout(manual ? 210000 : 20000);
      let res;
      try {
        res = await root.fetch(base + "/v1/" + path, {method, headers, credentials:"omit", redirect:"error",
          referrerPolicy:"no-referrer", cache:"no-store", body:body && JSON.stringify(body),
          signal:signal ? AbortSignal.any([signal,timeout]) : timeout});
      } catch {
        throw new Error("The rider account service is unreachable. Try again.");
      }
      const requestId=res.headers.get("X-Request-ID");
      const requestError=message=>Object.assign(new Error(message),{
        status:res.status,requestId:/^[a-f0-9-]{36}$/i.test(requestId || "") ? requestId : null
      });
      if (res.status === 401 && authenticated) {
        clearSession();
        root.location.reload();
        throw new Error("Your session expired. Sign in again.");
      }
      if (manual && !res.ok) {
        const failure=await res.json().catch(()=>null);
        const error=requestError(typeof failure?.error==="string" && failure.error.trim()
          ? failure.error : "Sync could not finish. Try again.");
        error.message=supportMessage(error);
        throw error;
      }
      if (path.startsWith("owner/") && [400,403,409].includes(res.status)) {
        const details=await res.json().catch(()=>null);
        throw requestError(typeof details?.error === "string" ? details.error : "The admin request could not be completed.");
      }
      if (res.status === 401 || res.status === 403) throw requestError("Sign-in or access was denied.");
      if (res.status === 429) throw requestError("Too many attempts. Try again later.");
      if (!res.ok) throw requestError(res.status === 400 ? "Check your entries and try again." :
        "The account service could not complete the request. Try again.");
      if (res.status === 204) return null;
      try { return await res.json(); }
      catch { throw new Error("The account service returned an unreadable response. Try again."); }
    }
    function validAccount(result) {
      if (typeof result?.username !== "string") return false;
      if (demoAccounts.has(result.username)) return result.role === "demo";
      if (result.username === "notag-admin") return result.role === "admin";
      return result.username === "notag" ? result.role === "owner-viewer" : result.role === "member";
    }
    async function restore() {
      if (preview) {
        username = "test";
        role = "demo";
        return;
      }
      if (!token) return;
      const result = await request("me");
      if (!validAccount(result))
        throw new Error("The service did not identify a rider account. Sign out and try again.");
      username = result.username;
      role = result.role;
      mustChangePassword = result.mustChangePassword === true;
    }
    async function logout() {
      const revoke=preview ? null : request("logout",{method:"POST"});
      clearSession();
      try { await revoke; }
      finally { root.location.reload(); }
    }
    let dismissPanel;
    function panel(title, inside, kicker = "Rider account") {
      // Login, reset and recovery reuse an open dialog. Replacing its contents
      // does not fire "close", so cancel the old form before mounting the next.
      dismissPanel?.();
      modal(modalHead(kicker,title) + '<div class="dialog-body" id="account-panel">' + inside +
        '<p class="notice" role="status" data-account-message hidden></p></div>');
      const section = root.document.getElementById("account-panel");
      const dialog = section.closest("dialog");
      const controller = new AbortController();
      function dismiss() {
        dismissPanel = undefined;
        controller.abort();
        section.querySelectorAll("input[type=password], [data-recovery-output] input, [data-reset-code] textarea")
          .forEach(input => { input.value = ""; });
      }
      dismissPanel = dismiss;
      dialog.addEventListener("close", () => {
        // A queued close from a previous opening must not cancel a new form.
        if (!dialog.open || !section.isConnected) dismiss();
      },{signal:controller.signal});
      const message = text => {
        const el = section.querySelector("[data-account-message]");
        el.hidden = !text; el.textContent = text;
      };
      return {section, message, signal:controller.signal};
    }
    function openLogin(notice = "") {
      const {section,message,signal} = panel("Sign in to Switchback", `
        <form id="rider-login">
          <label class="field">Username<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus></label>
          <label class="field">Password<input name="password" type="password" autocomplete="current-password" required></label>
          <div class="dialog-actions"><button type="submit" class="button primary">Sign in</button>
            <button type="button" class="button" data-forgot-password>Forgot password?</button></div>
        </form>`);
      const form = section.querySelector("form");
      section.querySelector("[data-forgot-password]").onclick = openPasswordReset;
      message(notice);
      form.onsubmit = async event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        const button = form.querySelector("button");
        if (button.disabled) return;
        button.disabled = true;
        message("Signing in…");
        try {
          const result = await request("login",{method:"POST",authenticated:false,signal,
            body:{username:form.elements.username.value.trim(),password:form.elements.password.value}});
          form.elements.password.value = "";
          if (signal.aborted || section.isConnected === false || section.closest("dialog")?.open === false) return;
          if (!result?.token || !validAccount(result))
            throw new Error("The account service returned an invalid session.");
          try { root.sessionStorage.setItem(storageKey,result.token); root.sessionStorage.removeItem(demoKey); }
          catch { throw new Error("Allow session storage in this tab to sign in."); }
          root.location.reload();
        } catch (failure) {
          form.elements.password.value = "";
          if (!signal.aborted) message(supportMessage(failure));
        } finally { button.disabled = false; }
      };
    }

    const passwordField = '<label class="field">New password<input name="newPassword" type="password" autocomplete="new-password" minlength="12" maxlength="256" aria-describedby="password-hint" required></label>'+
      '<small id="password-hint">Use 12–256 characters. Choose a password different from your username.</small>';
    const currentField = '<label class="field">Current password<input name="currentPassword" type="password" autocomplete="current-password" required></label>';
    function submitPassword(form, action, message, signal) {
      form.onsubmit = async event => {
        event.preventDefault();
        const button = form.querySelector('button[type="submit"]');
        if (button.disabled || !form.reportValidity()) return;
        button.disabled = true;
        try {
          const body = Object.fromEntries(new FormData(form));
          form.querySelectorAll('input[type="password"]').forEach(input => { input.value = ""; });
          await action(body);
        } catch (err) {
          if (!signal.aborted) message(supportMessage(err));
        } finally { button.disabled = false; }
      };
    }
    function openPasswordReset() {
      const {section,message,signal} = panel("Reset password", `
        <p>Enter your saved recovery code or the one-time code your Switchback administrator gave you.</p>
        <form><label class="field">Username<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus></label>
          <label class="field">Recovery code<input name="code" type="password" autocomplete="off" required></label>
          ${passwordField}
          <div class="dialog-actions"><button class="button primary" type="submit">Reset password</button>
            <button class="button" type="button" data-back>Back to sign in</button></div></form>`);
      section.querySelector("[data-back]").onclick = () => openLogin();
      submitPassword(section.querySelector("form"), async body => {
        try { await request("password/reset",{method:"POST",body,authenticated:false,signal}); }
        catch (err) {
          if (err.status === 403) err.message="Check your username and recovery code.";
          throw err;
        }
        if (!signal.aborted) openLogin("Password reset. Sign in with your new password.");
      },message,signal);
    }
    function openPasswordSettings(back = () => openMember()) {
      const {section,message,signal} = panel("Password and recovery", `
        <form id="change-password">${currentField}${passwordField}
          <div class="dialog-actions"><button class="button primary" type="submit">Change password</button></div></form>
        <div data-self-recovery><hr>
        <p>Save a one-time recovery code in your password manager. Each new code replaces the previous one and expires after 90 days.</p>
        <form id="generate-recovery">${currentField}
          <div class="dialog-actions"><button class="button" type="submit">Generate recovery code</button></div></form>
        <label class="field" data-recovery-output hidden>Recovery code<input type="text" readonly autocomplete="off"></label></div>
        <div class="dialog-actions"><button type="button" class="button" data-back>Back to account</button></div>`);
      section.querySelector("[data-back]").onclick = back;
      if (role === "admin") section.querySelector("[data-self-recovery]").hidden = true;
      async function send(path,body) {
        try { return await request(path,{method:"POST",body,signal}); }
        catch (err) { throw new Error(err.message === "Sign-in or access was denied." ? "Check your current password." : err.message); }
      }
      submitPassword(section.querySelector("#change-password"),async body => {
        await send("password",body);
        clearSession();
        root.location.reload();
      },message,signal);
      submitPassword(section.querySelector("#generate-recovery"),async body => {
        const result = await send("password/recovery",body);
        if (signal.aborted) return;
        const output = section.querySelector("[data-recovery-output]");
        output.hidden = false;
        output.querySelector("input").value = result.code;
        output.querySelector("input").select();
        message("Save this code somewhere private. It appears only here.");
      },message,signal);
    }
    async function openRiderReset() {
      const {section,message,signal}=panel("Reset a rider’s password", `
        <p>Each code expires in 24 hours and replaces any earlier recovery code for that rider. Current passwords work until riders use their codes.</p>
        <form>
          <label class="field">Rider<select name="username" required><option value="">Select a rider</option></select></label>
          ${currentField}
          <div class="dialog-actions"><button type="submit" class="button primary" disabled>Generate reset code</button></div>
        </form>
        <label class="field" data-reset-code hidden>Reset codes<textarea readonly rows="2" wrap="off"></textarea></label>
      `, "Admin");
      const form=section.querySelector("form"), picker=form.elements.username;
      const output=section.querySelector("[data-reset-code]"), code=output.querySelector("textarea");
      const clearCode=()=>{ code.value=""; output.hidden=true; };
      picker.onchange=()=>{clearCode();message("");};
      try {
        const {riders}=await request("owner/rider-reset",{signal});
        if (signal.aborted) return;
        if (riders.length) picker.add(new Option("All rider accounts","*"));
        for (const rider of riders) picker.add(new Option(rider,rider));
        form.querySelector("button").disabled=false;
      } catch (error) {
        if (!signal.aborted) message(error.message);
        return;
      }
      submitPassword(form,async body=>{
        clearCode();
        const bulk=body.username==="*";
        picker.disabled=true;
        try {
          const payload=bulk ? {all:true,currentPassword:body.currentPassword} : body;
          const result=await request("owner/rider-reset",{method:"POST",body:payload,signal});
          if (signal.aborted) return;
          output.hidden=false;
          code.rows=bulk ? Math.min(10,result.codes.length+1) : 2;
          code.value=bulk ? ["Username\tReset code",...result.codes.map(r=>r.username+"\t"+r.code)].join("\n") : result.code;
          code.focus();
          code.select();
          message(bulk ? result.codes.length+" codes generated. Give each rider only their own code and ask them to choose Forgot password? at sign-in." :
            "Give "+result.username+" this code and ask them to choose Forgot password? on the sign-in screen.");
        } finally { picker.disabled=false; }
      },message,signal);
    }
    function renderAdmin(section,signal) {
      if (!canAdmin()) return;
      if (!root.SwitchbackAdmin) {
        section.textContent="Admin tools could not load. Reload Switchback and try again.";
        return;
      }
      root.SwitchbackAdmin.mount(section,{request,signal,owner:role==="owner-viewer",mustChangePassword,
        resetRider:openRiderReset, changePassword:()=>openPasswordSettings(close)});
    }
    const providers = {garmin:"Garmin Connect",intervals:"Intervals.icu"};
    const providerHelp = {
      garmin:'<a href="https://developer.garmin.com/gc-developer-program/personal/personal-api/" target="_blank" rel="noopener noreferrer">Create a Garmin Personal API key</a> to import activities and wellness automatically.',
      intervals:'Read your activity summaries, sensor recordings and GPS routes for analysis. Get your key in <a href="https://intervals.icu/settings" target="_blank" rel="noopener noreferrer">Intervals.icu Developer Settings</a>. Connect Garmin Connect or Zwift there to receive planned workouts.'
    };
    function accountPage(section, html, signal) {
      section.innerHTML='<h2></h2>'+html+'<p class="notice" role="status" data-account-message hidden></p>';
      section.querySelector("h2").textContent=username;
      const output=section.querySelector("[data-account-message]");
      return {section,signal,message:text=>{output.textContent=text;output.hidden=!text;}};
    }

    function openMember(target, pageSignal) {
      const cards = Object.entries(providers).map(([id,label]) => `
        <fieldset class="account-provider" data-provider="${id}" disabled>
          <legend>${label}</legend><p>${providerHelp[id]}</p><p data-status>Checking connection…</p>
          <label class="field">API key<input name="${id}" type="password" autocomplete="off" spellcheck="false" autocapitalize="none"></label>
          <label data-remove hidden><input type="checkbox"> Disconnect ${label}</label>
        </fieldset>`).join("");
      const owner = username === "notag";
      const demo = demoAccounts.has(username);
      const content = (owner ? '<p>Manage owner connections in the private repository under <strong>Settings → Secrets and variables → Actions</strong>. Garmin imports and Intervals.icu workout delivery use separate secrets.</p>' :
          role === "admin" ? '<p>Use Admin to review account activity and manage rider access.</p>' :
          demo ? '<p>This sample calendar uses synthetic rides and no provider keys. Changes stay in this browser tab until you sign out.</p>' :
          username ? '<form>'+cards+'<div class="dialog-actions"><button class="button primary" type="submit" disabled>Save connections</button>'+
            '<button class="button" type="button" data-retry-connections hidden>Check connections again</button></div></form>' : "") +
        '<div class="dialog-actions">'+(username && !demo ? '<button class="button" data-password-settings>Password &amp; recovery</button>' : '')+
        '<button class="button" data-account-logout>Sign out</button></div>';
      const {section,message,signal} = target ? accountPage(target,content,pageSignal) :
        panel(username && !owner && !demo ? "Account connections" : "Rider account",content,username || "Switchback");
      section.querySelector("[data-account-logout]").onclick = async event => {
        event.currentTarget.disabled = true;
        await logout().catch(() => {});
      };
      if (username && !demo) section.querySelector("[data-password-settings]").onclick = () => openPasswordSettings(target ? close : undefined);
      if (owner || demo || role === "admin") return;
      if (!username) return message("Your session could not be loaded. Retry the dashboard, or sign out.");
      const form = section.querySelector("form");
      const submit = form.querySelector('[type="submit"]');
      const retry = form.querySelector("[data-retry-connections]");
      const fields = [...form.querySelectorAll("[data-provider]")];
      function busy(pending) {
        form.setAttribute("aria-busy",String(pending));
        submit.disabled = pending;
        fields.forEach(card=>{ card.disabled=pending; });
      }
      function showConnections(values) {
        if (Object.keys(providers).some(id=>typeof values?.[id]!=="boolean")) throw new Error("Connection status is unavailable.");
        for (const [id,label] of Object.entries(providers)) {
          const card = form.querySelector('[data-provider="'+id+'"]');
          card.querySelector("[data-status]").textContent = values[id] ? "Key saved" : "No key saved";
          const remove = card.querySelector("[data-remove]");
          remove.hidden = !values[id];
          const check = remove.querySelector("input");
          check.checked = false;
          const input = form.elements[id];
          input.disabled = false;
          input.placeholder = values[id] ? "Enter a replacement key" : label + " API key";
          check.onchange = () => { input.disabled = check.checked; if (check.checked) input.value = ""; };
        }
        busy(false);
      }
      async function checkConnections() {
        if (retry.disabled) return;
        retry.disabled=true;
        busy(true);
        fields.forEach(card=>{card.querySelector("[data-status]").textContent="Checking connection…";});
        message("");
        try {
          const values=await request("connections",{signal});
          if (signal.aborted) return;
          showConnections(values);
          if (!retry.hidden) {
            retry.hidden=true;
            form.elements.garmin.focus();
          }
        } catch (error) {
          if (signal.aborted) return;
          form.setAttribute("aria-busy","false");
          fields.forEach(card=>{card.querySelector("[data-status]").textContent="Status unavailable";});
          retry.disabled=retry.hidden=false;
          message(supportMessage(error));
        }
      }
      retry.onclick=checkConnections;
      checkConnections();
      form.onsubmit = async event => {
        event.preventDefault();
        if (submit.disabled) return;
        const changes = {};
        for (const id of Object.keys(providers)) {
          const input = form.elements[id], card = input.closest("fieldset");
          if (card.querySelector("[data-remove] input").checked) changes[id] = null;
          else if (input.value.trim()) changes[id] = input.value.trim();
          input.value = "";
        }
        if (!Object.keys(changes).length) return message("Enter a key or select a connection to disconnect.");
        busy(true);
        message("Saving connections…");
        retry.hidden=true;
        try {
          const result = await request("connections",{method:"PUT",body:changes,signal});
          if (signal.aborted) return;
          showConnections(result);
          message("Connections saved. Your next sync will use these settings.");
        } catch (err) {
          if (!signal.aborted) {
            busy(false);
            retry.disabled=retry.hidden=false;
            for (const id of Object.keys(changes)) {
              form.elements[id].closest("fieldset").querySelector("[data-status]").textContent="Save unconfirmed";
            }
            message(supportMessage(err)+(Object.values(changes).some(Boolean) ? " Re-enter any new keys to retry." : ""));
          }
          return;
        } finally {
          // A lost response can still mean a key was replaced or disconnected.
          clearTelemetry();
          if (Object.hasOwn(changes,"intervals")) root.RideLogs?.clearProviderData?.();
        }
        refreshBoard();
      };
    }
    async function cachedTelemetry(query, signal) {
      if (signal?.aborted) throw new DOMException("Aborted","AbortError");
      const path = "activity-telemetry?" + new URLSearchParams(query).toString();
      const entry = telemetryCache.get(path);
      if (entry && entry.until > Date.now()) return entry.value;
      const generation = telemetryEpoch;
      const value = await request(path,{signal});
      if (generation === telemetryEpoch && value.status !== "unavailable" && !value.partialCurves && !value.segmentsUnavailable && value.status !== "partial") {
        telemetryCache.delete(path);
        const kind = query.id ? "detail" : "summaries";
        const same = [...telemetryCache.entries()].filter(([,v])=>v.kind === kind);
        if (same.length >= (query.id ? 4 : 8)) telemetryCache.delete(same[0][0]);
        telemetryCache.set(path,{kind,until:Date.now()+5*60000,value});
      }
      return value;
    }
    async function activitySummaries(oldest,newest,signal) {
      if (!username || demoAccounts.has(username)) return {activities:[],status:"unconnected"};
      return cachedTelemetry({oldest,newest,timeZone:root.RidePlanner.clock.zone()},signal);
    }
    async function garminRide(id) {
      if (!username || demoAccounts.has(username) || !/^garmin-\d+$/.test(id)) return {status:"unmatched"};
      return request("garmin-ride?"+new URLSearchParams({id}));
    }
    async function activityDetail(activity,signal) {
      const empty = {streams:{},intervals:[]};
      if (!username || demoAccounts.has(username)) return {...empty,status:"unconnected"};
      let id = activity.providerId, date = activity.providerDate || activity.date;
      if (!id) {
        const result = await activitySummaries(activity.date,activity.date,signal);
        if (!["ok","partial"].includes(result.status)) return {...empty,status:result.status};
        const matched=root.RideTelemetry.mergeActivities([activity],result.activities)[0];
        id=matched.providerId;
        date=matched.providerDate || date;
        if (!id && result.status==="partial") return {...empty,status:"partial"};
      }
      return id ? cachedTelemetry({id,date},signal) : {...empty,status:"unmatched"};
    }
    function getDemoSeed(date) {
      if (demoSeed?.date !== date) {
        demoSeed = {date,...root.SwitchbackDemo.create(date, root.RidePlanner.addDays)};
      }
      return demoSeed;
    }
    function seedDemo(key) {
      const date = demoToday();
      const {state} = getDemoSeed(date);
      const initial = {date,board:root.RidePublicBoard.fromState(state),revision:0};
      root.sessionStorage.setItem(key,JSON.stringify(initial));
      return initial;
    }
    function startDemo() {
      if (token || preview || root.sessionStorage.getItem(storageKey)) return false;
      seedDemo(previewKey);
      preview = true;
      return true;
    }
    function readDemo() {
      const key = preview ? previewKey : demoKey;
      const saved = JSON.parse(root.sessionStorage.getItem(key) || "null");
      return saved?.board ? saved : seedDemo(key);
    }
    const community = {
      list(before, query, mine) {
        const params = new URLSearchParams();
        if (before) params.set("before",before);
        if (query) params.set("q",query);
        if (mine) params.set("mine","1");
        return request("community/workouts?" + params);
      },
      publish(recipe) {
        const {id,name,focus,description,steps} = recipe;
        return request("community/workouts",{method:"PUT",body:{id,name,focus,description,steps}});
      },
      unshare(id) { return request("community/workouts",{method:"POST",body:{unshare:id}}); }
    };
    return {community, renderAdmin, canAdmin, isDedicatedAdmin:()=>role === "admin", restore, logout, startDemo, openLogin, openMember, activitySummaries, activityDetail, garminRide, manual:action=>request("manual/"+action,{method:"POST"}), hasSession:()=>preview || Boolean(token), username:()=>username, isDemo:()=>preview || demoAccounts.has(username),
      async readEditableBoard() {
        const result = preview ? null : await request("editable-board");
        if (!demoAccounts.has(username)) return result;
        const {date,board,revision} = readDemo();
        return {board,revision,reports:date ? getDemoSeed(date).reports : undefined};
      },
      async writeBoard(revision,board) {
        if (!demoAccounts.has(username)) return request("editable-board",{method:"PUT",body:{revision,board}});
        const current = readDemo();
        if ((!token && !preview) || revision !== current.revision) throw Object.assign(new Error("The demo calendar changed."),{status:409});
        root.sessionStorage.setItem(preview ? previewKey : demoKey,JSON.stringify({...current,board,revision:revision+1}));
        return {revision:revision+1};
      }};
  }
  root.SwitchbackAccounts = {create};
})(window);
