/* Owner authentication and fixed-path transport for the private Switchback repository. */
(function (root) {
  "use strict";
  const owner = "jvsnotag";
  const repo = owner + "/switchback";
  const api = "https://api.github.com";
  const repository = "/repos/" + repo;
  const file = repository + "/contents/calendar.json";
  const branch = "dashboard-data";
  const limit = 8 * 1024 * 1024;
  const sha = value => typeof value === "string" && /^[\da-f]{40}$/.test(value);
  const closed = "Sign in to open your dashboard.";

  function error(message, status) { return Object.assign(new Error(message), {status}); }
  function officialPage() {
    return root.location.origin === "https://jvsnotag.github.io" &&
      /^\/switchback(?:\/|$)/.test(root.location.pathname);
  }
  function validated(doc) {
    if (root.RidePublicBoard?.validateDocument(doc) !== true)
      throw error("The dashboard could not be validated.");
    return doc;
  }
  function encode(bytes) {
    let binary = "";
    for (let i=0; i<bytes.length; i+=8192)
      binary += String.fromCharCode(...bytes.subarray(i,i+8192));
    return btoa(binary);
  }
  async function blobSha(bytes) {
    const header = new TextEncoder().encode("blob " + bytes.length + "\0");
    const all = new Uint8Array(header.length + bytes.length);
    all.set(header); all.set(bytes,header.length);
    const hash = await root.crypto.subtle.digest("SHA-1",all);
    return Array.from(new Uint8Array(hash), v => v.toString(16).padStart(2,"0")).join("");
  }

  function create({onStatus = () => {}, modal, close, hasDraft = () => false} = {}) {
    let session = null, active = false, state = "viewer", message = closed, reason = "";
    const status = () => ({state,message,reason,canEdit:active});
    const panel = () => root.document?.getElementById?.("public-editor");
    function show(kind, text, why = "") {
      state = kind; message = text; reason = why;
      const section = panel();
      if (section) {
        section.querySelector("[data-editor-message]").textContent = text;
        const form = section.querySelector("[data-editor-form]");
        form.hidden = active;
        form.querySelector("button").disabled = kind === "checking";
        const logout = section.querySelector("[data-editor-logout]");
        logout.hidden = !active;
        logout.textContent = hasDraft() ? "Sign out and discard unsaved changes" : "Sign out";
      }
      onStatus(status());
      return status();
    }
    function clear() {
      session?.controller.abort();
      session = null; active = false;
    }
    function current(c) {
      if (c && c !== session) throw error("This editor session has ended.");
    }
    function signOut() { clear(); return show("viewer",closed,"signout"); }
    function invalid(c, text) {
      if (c === session) { clear(); show("error",text,"access-lost"); }
      throw error(text,403);
    }
    async function request(c,path,{method="GET", body, accept="application/vnd.github+json"}={}) {
      if (!c || !officialPage()) throw error("Owner sign-in is required.",403);
      current(c);
      const headers = {Accept:accept,"X-GitHub-Api-Version":"2022-11-28",Authorization:"Bearer " + c.token};
      if (body) headers["Content-Type"] = "application/json";
      let res;
      try {
        res = await root.fetch(api + path, {method,headers,
          credentials:"omit",redirect:"error",cache:"no-store",referrerPolicy:"no-referrer",
          signal:c?.controller.signal,body:body && JSON.stringify(body)});
      } catch { current(c); throw error("GitHub is unreachable. Try again when connected."); }
      current(c);
      if (c && res.status === 401) invalid(c,"GitHub rejected this token. Sign in again to edit.");
      if (c && res.status === 403 && res.headers.get("X-RateLimit-Remaining") !== "0" &&
          !res.headers.get("Retry-After")) {
        invalid(c,"GitHub denied editor access. Check the token's repository selection and Contents write permission.");
      }
      return res;
    }
    function check(res) {
      if (res.ok) return;
      if ([409,412,422].includes(res.status)) throw error("The dashboard changed. Refresh its revision before saving.",res.status);
      if (res.status === 403) throw error("GitHub denied the request. Check Contents write permission or the GitHub API rate limit.",403);
      throw error("GitHub returned HTTP " + res.status + ".",res.status);
    }
    async function authorize(c) {
      const identity = await request(c,"/user");
      check(identity);
      const account = await identity.json();
      current(c);
      if (account?.login?.toLowerCase() !== owner || account.id !== 13560273)
        invalid(c,"Only the jvsnotag GitHub account can edit this dashboard.");
      const response = await request(c,repository);
      if (response.status === 404)
        invalid(c,"This token cannot access the private switchback repository. Select it when creating your token.");
      check(response);
      const project = await response.json();
      current(c);
      if (project.full_name?.toLowerCase() !== repo || project.private !== true ||
          project.permissions?.push !== true)
        invalid(c,"Owner access requires the private jvsnotag/switchback repository and Contents write permission.");
    }
    async function signIn(token, code) {
      clear();
      if (!officialPage()) return show("error","Open https://jvsnotag.github.io/switchback/ to sign in.");
      if (code !== "test") return show("error","The editor code is incorrect.");
      const value = typeof token === "string" ? token.trim() : "";
      if (!/^github_pat_[A-Za-z0-9_]+$/.test(value)) return show("error","Enter a fine-grained GitHub access token.");
      const c = {token:value,controller:new AbortController()};
      session = c;
      show("checking","Checking the GitHub owner and repository access.");
      try {
        await authorize(c);
        current(c);
        active = true;
        return show("owner","Signed in as notag. Changes are saved to your private dashboard.");
      } catch (failure) {
        if (session !== c) return status();
        clear();
        return show("error",failure.message);
      }
    }
    async function readFile(path) {
      const c = active ? session : null;
      const res = await request(c,path,{accept:"application/vnd.github.object+json"});
      if (res.status === 404) return null;
      check(res);
      const entry = await res.json();
      if (entry.type !== "file" || !sha(entry.sha) || !Number.isSafeInteger(entry.size) ||
          entry.size <= 0 || entry.size > limit)
        throw error("The private file is empty, exceeds 8 MiB, or has invalid metadata.");
      let bytes;
      if (entry.encoding === "base64" && typeof entry.content === "string" && entry.content.length <= limit * 1.5) {
        bytes = Uint8Array.from(atob(entry.content),c => c.charCodeAt(0));
      } else if (entry.encoding === "none") {
        const raw = await request(c,repository+"/git/blobs/"+entry.sha,{accept:"application/vnd.github.raw+json"});
        check(raw);
        bytes = new Uint8Array(await raw.arrayBuffer());
      } else throw error("GitHub returned an unsupported file encoding.");
      current(c);
      if (bytes.length !== entry.size || await blobSha(bytes) !== entry.sha)
        throw error("The file download was incomplete. Refresh to retry.");
      const value = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
      current(c);
      return {sha:entry.sha,value};
    }
    async function read() {
      const record = await readFile(file+"?ref="+branch);
      if (record) validated(record.value);
      return record;
    }
    async function readHistory() {
      const record = await readFile(repository+"/contents/historical-activities.json?ref=main");
      return record?.value;
    }
    async function write(expectedSha, document) {
      const c = session;
      if (!active || !c || !officialPage()) throw error("Owner sign-in is required to save changes.",403);
      if (!sha(expectedSha)) throw error("Load your latest dashboard before making changes.");
      const text = JSON.stringify(document);
      validated(JSON.parse(text));
      if (text.includes(c.token) || /github_pat_|\bgh[pousr]_[A-Za-z0-9]{16,}/i.test(text))
        throw error("Remove the GitHub token from the dashboard before saving.");
      const bytes = new TextEncoder().encode(text);
      if (!bytes.length || bytes.length > limit) throw error("The dashboard exceeds the 8 MiB limit.");
      await authorize(c);
      current(c);
      const res = await request(c,file,{method:"PUT",body:{branch,sha:expectedSha,
        message:"Update private training dashboard",content:encode(bytes)}});
      check(res);
      const nextSha = (await res.json()).content?.sha;
      current(c);
      if (!sha(nextSha) || nextSha !== await blobSha(bytes))
        throw error("GitHub did not confirm the saved dashboard. Refresh to verify the revision.");
      return nextSha;
    }
    function open() {
      if (!modal) return;
      if (!officialPage()) return show("error","Open https://jvsnotag.github.io/switchback/ to sign in.");
      modal('<section id="public-editor"><header class="dialog-head"><h2 id="dialog-title">Editor access</h2><button type="button" class="button" data-editor-close>Close</button></header>'+
        '<div class="dialog-body"><p role="status" data-editor-message></p><form data-editor-form>'+
        '<p>Use your jvsnotag GitHub account. Create a <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">fine-grained token</a> for only <strong>jvsnotag/switchback</strong> with <strong>Contents · Read and write</strong>.</p>'+
        '<label class="field">Editor code<input type="password" data-editor-code autocomplete="off" required></label>'+
        '<label class="field">GitHub token<input type="password" data-editor-token autocomplete="off" required spellcheck="false" autocapitalize="off"></label>'+
        '<p class="muted">Your token stays in this tab’s memory until you sign out or reload.</p>'+
        '<div class="dialog-actions"><button type="submit" class="button primary">Sign in</button></div></form>'+
        '<button type="button" class="button" data-editor-logout hidden>Sign out</button></div></section>');
      const section = panel(), form = section.querySelector("form");
      const token = form.querySelector("[data-editor-token]"), code = form.querySelector("[data-editor-code]");
      function wipe() { token.value = ""; code.value = ""; }
      section.closest("dialog").addEventListener("close",wipe,{once:true});
      form.onsubmit = event => {
        event.preventDefault();
        const tokenValue=token.value, codeValue=code.value;
        wipe();
        signIn(tokenValue,codeValue);
      };
      section.querySelector("[data-editor-close]").onclick = () => { wipe(); close(); };
      section.querySelector("[data-editor-logout]").onclick = signOut;
      show(state,message);
    }
    return {init:()=>show(state,message),open,signIn,signOut,canEdit:()=>active,status,read,readHistory,write};
  }
  root.RidePublicEditor = {create};
})(window);
