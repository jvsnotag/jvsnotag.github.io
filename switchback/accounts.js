/* The account service holds rider sessions and credentials. GitHub verifies the owner separately. */
(function (root) {
  "use strict";
  const storageKey = "switchback.rider.session.v1";

  function create({modal, modalHead, close, signInOwner, refreshBoard, onSessionEnd = () => {}}) {
    const configured = root.SwitchbackAccountConfig?.api;
    const endpoint = configured && new URL(configured);
    const base = endpoint?.protocol === "https:" ? endpoint.href.replace(/\/$/, "") : null;
    let token = "";
    let username = "";
    let readOnlyOwner = false;
    try { token = root.sessionStorage.getItem(storageKey) || ""; } catch {}

    function clearSession() {
      token = username = "";
      readOnlyOwner = false;
      try { root.sessionStorage.removeItem(storageKey); } catch {}
      onSessionEnd();
    }
    async function request(path, {method = "GET", body, authenticated = true, signal} = {}) {
      if (!base) throw new Error("Rider sign-in is awaiting service setup.");
      if (authenticated && !token) throw new Error("Sign in to view your rider account.");
      const headers = {Accept:"application/json"};
      if (authenticated) headers.Authorization = "Bearer " + token;
      if (body) headers["Content-Type"] = "application/json";
      let res;
      try {
        res = await root.fetch(base + "/v1/" + path, {method, headers, credentials:"omit", redirect:"error",
          referrerPolicy:"no-referrer", cache:"no-store", body:body && JSON.stringify(body),
          signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000)});
      } catch {
        throw new Error("The rider account service is unreachable. Try again.");
      }
      if (res.status === 401 && authenticated) {
        clearSession();
        root.location.reload();
        throw new Error("Your session expired. Sign in again.");
      }
      if (res.status === 401 || res.status === 403) throw new Error("Sign-in or access was denied.");
      if (res.status === 429) throw new Error("Too many attempts. Try again later.");
      if (!res.ok) throw Object.assign(new Error(res.status === 400 ? "Check your entries and try again." :
        "The account service could not complete the request. Try again."),{status:res.status});
      if (res.status === 204) return null;
      try { return await res.json(); }
      catch { throw new Error("The account service returned an unreadable response. Try again."); }
    }
    function validAccount(result) {
      if (typeof result?.username !== "string") return false;
      return result.username === "notag" ? result.role === "owner-viewer" : result.role === "member";
    }
    async function restore() {
      if (!token) return;
      const result = await request("me");
      if (!validAccount(result))
        throw new Error("The service did not identify a rider account. Sign out and try again.");
      username = result.username;
      readOnlyOwner = result.role === "owner-viewer";
    }
    async function logout() {
      const revoke=request("logout",{method:"POST"});
      clearSession();
      try { await revoke; }
      finally { root.location.reload(); }
    }
    function panel(title, inside, kicker = "Rider account") {
      modal(modalHead(kicker,title) + '<div class="dialog-body" id="account-panel">' + inside +
        '<p class="notice" role="status" data-account-message hidden></p></div>');
      const section = root.document.getElementById("account-panel");
      const dialog = section.closest("dialog");
      const controller = new AbortController();
      dialog.addEventListener("close", () => {
        controller.abort();
        section.querySelectorAll("input[type=password]").forEach(input => { input.value = ""; });
      },{once:true});
      const message = text => {
        const el = section.querySelector("[data-account-message]");
        el.hidden = !text; el.textContent = text;
      };
      return {section, message, signal:controller.signal};
    }
    function openLogin() {
      const {section,message,signal} = panel("Sign in to Switchback", `
        <form id="rider-login">
          <label class="field">Username<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus></label>
          <label class="field"><span data-password-label>Password</span><input name="password" type="password" autocomplete="current-password" required></label>
          <div data-owner-fields hidden><label class="field">GitHub token (editing only)<input name="githubToken" type="password" autocomplete="off" spellcheck="false"></label>
            <p class="muted">Leave the token blank to use your read-only password. To edit, enter your editor code in the password field and use a <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">fine-grained token</a> with Contents read and write access to jvsnotag/switchback.</p></div>
          <div class="dialog-actions"><button type="submit" class="button primary">Sign in</button></div>
        </form>`);
      const form = section.querySelector("form");
      const owner = () => form.elements.username.value.trim().toLowerCase() === "notag";
      function update() {
        const isOwner = owner();
        form.querySelector("[data-owner-fields]").hidden = !isOwner;
        form.elements.githubToken.disabled = !isOwner;
        if (!isOwner) form.elements.githubToken.value = "";
      }
      form.elements.username.addEventListener("input",update);
      update();
      form.onsubmit = async event => {
        event.preventDefault();
        update();
        if (!form.reportValidity()) return;
        const button = form.querySelector("button");
        if (button.disabled) return;
        button.disabled = true;
        message("Signing in…");
        try {
          if (owner() && form.elements.githubToken.value.trim()) {
            const value = form.elements.githubToken.value;
            const code = form.elements.password.value;
            form.elements.githubToken.value = form.elements.password.value = "";
            const result = await signInOwner(value,code);
            if (!result.canEdit) throw new Error(result.message);
            if (!signal.aborted) close();
          } else {
            const result = await request("login",{method:"POST",authenticated:false,signal,
              body:{username:form.elements.username.value.trim(),password:form.elements.password.value}});
            form.elements.password.value = "";
            if (signal.aborted) return;
            if (!result?.token || !validAccount(result))
              throw new Error("The account service returned an invalid session.");
            try { root.sessionStorage.setItem(storageKey,result.token); }
            catch { throw new Error("Allow session storage in this tab to sign in."); }
            root.location.reload();
          }
        } catch (failure) {
          form.elements.password.value = "";
          if (!signal.aborted) message(failure.message);
        } finally { button.disabled = false; }
      };
    }
    const providers = {garmin:"Garmin Connect",intervals:"Intervals.icu"};
    function openMember() {
      const cards = Object.entries(providers).map(([id,label]) => `
        <fieldset class="account-provider" data-provider="${id}" disabled>
          <legend>${label}</legend><p data-status>Checking connection…</p>
          <label class="field">API key<input name="${id}" type="password" autocomplete="off" spellcheck="false" autocapitalize="none"></label>
          <label data-remove hidden><input type="checkbox"> Disconnect ${label}</label>
        </fieldset>`).join("");
      const {section,message,signal} = panel(username && !readOnlyOwner ? "Account connections" : "Rider account",
        (readOnlyOwner ? '<p>You’re signed in with read-only access. Sign out and use editor sign-in to make changes.</p>' :
          username ? '<form>'+cards+'<div class="dialog-actions"><button class="button primary" type="submit" disabled>Save connections</button></div></form>' : "") +
        '<div class="dialog-actions"><button class="button" data-account-logout>Sign out</button></div>',username || "Switchback");
      section.querySelector("[data-account-logout]").onclick = async event => {
        event.currentTarget.disabled = true;
        await logout().catch(() => {});
      };
      if (readOnlyOwner) return;
      if (!username) return message("Your session could not be loaded. Retry the dashboard, or sign out.");
      const form = section.querySelector("form");
      const submit = form.querySelector("button");
      function showConnections(values) {
        for (const [id,label] of Object.entries(providers)) {
          if (typeof values?.[id] !== "boolean") throw new Error("Connection status is unavailable.");
          const card = form.querySelector('[data-provider="'+id+'"]');
          card.disabled = false;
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
        submit.disabled = false;
      }
      request("connections",{signal}).then(values=>{if (!signal.aborted) showConnections(values);})
        .catch(err=>{if (!signal.aborted) message(err.message);});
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
        submit.disabled = true;
        try {
          const result = await request("connections",{method:"PUT",body:changes,signal});
          if (signal.aborted) return;
          showConnections(result);
          message("Connections saved. Your next sync will use these settings.");
          refreshBoard();
        } catch (err) {
          if (!signal.aborted) message(err.message);
        } finally { submit.disabled = false; }
      };
    }
    return {restore, logout, openLogin, openMember, hasSession:()=>Boolean(token), username:()=>username,
      readOnlyOwner:()=>readOnlyOwner, readBoard:()=>request("board"),
      readEditableBoard:()=>request("editable-board"),
      writeBoard:(revision,board)=>request("editable-board",{method:"PUT",body:{revision,board}})};
  }
  root.SwitchbackAccounts = {create};
})(window);
