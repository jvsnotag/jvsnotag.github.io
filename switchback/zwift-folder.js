/* A local Zwift folder connection, scoped to this copy of the calendar. */
(function (root) {
  "use strict";

  const access = { mode: "readwrite" };
  const encoder = new TextEncoder();
  const folderCollision = Symbol("directory at the requested filename");

  function browserStorage(indexedDB, name) {
    let connection;
    function open() {
      if (!connection) {
        connection = new Promise((resolve, reject) => {
          const request = indexedDB.open(name, 1);
          request.onupgradeneeded = () => request.result.createObjectStore("connection");
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            db.onversionchange = () => { db.close(); connection = null; };
            resolve(db);
          };
        }).catch(error => { connection = null; throw error; });
      }
      return connection;
    }

    async function transaction(mode, operation) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction("connection", mode);
        const request = operation(tx.objectStore("connection"));
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error || new Error("The browser could not save the folder connection."));
      });
    }
    return {
      read: () => transaction("readonly", store => store.get("selection")),
      save: value => transaction("readwrite", store => store.put(value, "selection"))
    };
  }

  function workoutFiles(files) {
    if (Object.prototype.toString.call(files) !== "[object Object]") {
      throw new Error("The calendar could not prepare its workout files.");
    }
    const desired = new Map();
    for (const [name, content] of Object.entries(files)) {
      if (!/^[^.].*\.zwo$/i.test(name) || name.length > 255 ||
          /[<>:"/\\|?*\x00-\x1f]/.test(name) ||
          /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name) ||
          typeof content !== "string" || !content.trim()) {
        throw new Error("The calendar produced an invalid Zwift workout name or content.");
      }
      const key = name.toLowerCase();
      if (desired.has(key)) throw new Error("Two workouts have the same Windows filename.");
      desired.set(key, { name, content });
    }
    return desired;
  }

  async function lookup(directory, name) {
    try { return await directory.getFileHandle(name); }
    catch (error) {
      if (error.name === "NotFoundError") return null;
      if (error.name === "TypeMismatchError") return folderCollision;
      throw error;
    }
  }

  // Compare exact bytes. File.text() would quietly discard an added UTF-8 BOM.
  async function matches(handle, text) {
    const bytes = encoder.encode(text);
    const file = await handle.getFile();
    if (file.size !== bytes.length) return false;
    const actual = new Uint8Array(await file.arrayBuffer());
    return actual.length === bytes.length && bytes.every((byte, index) => byte === actual[index]);
  }

  async function stillOwned(directory, entry) {
    const file = await lookup(directory, entry.name);
    return file && file !== folderCollision && await file.isSameEntry(entry.handle) &&
      await matches(file, entry.text);
  }

  // Chromium stages changes until close(). Recheck the destination after writing
  // the staged copy, so an external edit observed during the write survives.
  async function replaceOwned(directory, entry, content) {
    const writer = await entry.handle.createWritable({ mode: "exclusive" });
    let closed = false;
    try {
      if (!await stillOwned(directory, entry)) return false;
      await writer.write(encoder.encode(content));
      if (!await stillOwned(directory, entry)) return false;
      await writer.close();
      closed = true;
      return true;
    } finally {
      if (!closed) await writer.abort().catch(() => {});
    }
  }

  const emptyCounts = () => ({ written: 0, removed: 0, unchanged: 0, conflicts: [] });

  function create({ getFiles, onStatus = () => {}, env = root, storage, withLock } = {}) {
    if (typeof getFiles !== "function") throw new TypeError("A workout file provider is required.");
    const scope = env.location ? new URL(".", env.location.href).pathname : "/";
    const dbName = "switchback-zwift:" + scope;
    const lock = withLock || (env.navigator?.locks && (fn => env.navigator.locks.request(dbName, fn)));
    const supported = Boolean(env.isSecureContext !== false && env.showDirectoryPicker && lock &&
      (storage || env.indexedDB));
    const store = storage || browserStorage(env.indexedDB, dbName);
    let directory = null, queue = Promise.resolve(), revision = 0;
    let current = {
      state: supported ? "unlinked" : "unsupported", folder: "", ...emptyCounts(),
      message: supported ? "Choose your numbered Zwift workouts folder." :
        "Automatic folder sync needs desktop Chrome or Edge on HTTPS or localhost."
    };

    function status() { return { ...current, conflicts: [...current.conflicts] }; }
    function publish(state, message, counts = emptyCounts()) {
      current = { state, folder: directory?.name || "", message, ...counts };
      onStatus(status());
      return status();
    }
    function failed(error, counts = emptyCounts()) {
      if (error.name === "NotAllowedError") {
        return publish("permission", "Allow read and write access to sync the Zwift folder.", counts);
      }
      return publish("error", error.message || "The Zwift folder could not be synced.", counts);
    }
    function enqueue(action) {
      const result = queue.then(() => lock(action)).catch(error => failed(error));
      queue = result;
      return result;
    }
    async function readSelection() {
      return await store.read() || { active: -1, folders: [] };
    }

    async function reconcile(selection, folder, desired, ticket, counts) {
      const entries = folder.files;
      let dirty = false;
      // The manifest stores the exact last committed bytes and any interrupted
      // write. A same-named file already on disk is never adopted.
      async function inspect(name, entry) {
        const file = await lookup(directory, name);
        if (!file) return { missing: true };
        if (file === folderCollision || !entry || !await file.isSameEntry(entry.handle)) return {};
        if (entry.pending !== undefined && await matches(file, entry.pending)) {
          entry.text = entry.pending;
          delete entry.pending;
          dirty = true;
          return { file };
        }
        if (!await matches(file, entry.text)) return {};
        if (entry.pending !== undefined) {
          delete entry.pending;
          dirty = true;
        }
        return { file };
      }

      for (const [key, workout] of desired) {
        if (ticket !== revision) return;
        let entry = entries.get(key);
        const name = entry?.name || workout.name;
        const found = await inspect(name, entry);
        if (found.missing) {
          const file = await directory.getFileHandle(name, { create: true });
          if (!await matches(file, "")) { counts.conflicts.push(name); continue; }
          entry = { name, handle: file, text: "" };
          entries.set(key, entry);
        } else if (!found.file) {
          counts.conflicts.push(name);
          continue;
        }
        if (entry.text === workout.content) { counts.unchanged++; continue; }
        entry.pending = workout.content;
        try { await store.save(selection); }
        catch (error) {
          // If quota prevents recording a new handle, avoid leaving our empty
          // placeholder behind. Never remove a file that has since been filled.
          if (found.missing && await stillOwned(directory, entry)) await directory.removeEntry(name);
          throw error;
        }
        if (!await replaceOwned(directory, entry, workout.content)) {
          counts.conflicts.push(name);
          continue;
        }
        entry.text = workout.content;
        delete entry.pending;
        dirty = true;
        counts.written++;
      }

      // Create moved sessions at their new dates before retiring the originals.
      // If a replacement collides, leave the previous export available.
      if (!counts.conflicts.length) {
        for (const [key, entry] of entries) {
          if (ticket !== revision) break;
          if (desired.has(key)) continue;
          const found = await inspect(entry.name, entry);
          if (found.missing) { entries.delete(key); dirty = true; continue; }
          if (!found.file || !await stillOwned(directory, entry)) {
            counts.conflicts.push(entry.name);
            continue;
          }
          await directory.removeEntry(entry.name);
          entries.delete(key);
          dirty = true;
          counts.removed++;
        }
      }
      if (dirty) await store.save(selection);
    }

    async function synchronize(ticket, selection) {
      if (ticket !== revision) return status();
      selection ||= await readSelection();
      const folder = selection.folders[selection.active];
      directory = folder?.handle || null;
      if (!folder) return publish("unlinked", "Choose your numbered Zwift workouts folder.");
      if (await directory.queryPermission(access) !== "granted") {
        return publish("permission", "Allow read and write access to sync the Zwift folder.");
      }
      const counts = emptyCounts();
      publish("syncing", "Checking the workouts in the selected folder.");
      try {
        const desired = workoutFiles(await getFiles());
        await reconcile(selection, folder, desired, ticket, counts);
        if (ticket !== revision) return status();
        if (counts.conflicts.length) {
          return publish("conflict", "Some filenames are in use or were edited outside Switchback. Those files were kept.", counts);
        }
        return publish("ready", counts.written + " written, " + counts.unchanged + " already current, " +
          counts.removed + " removed.", counts);
      } catch (error) { return failed(error, counts); }
    }

    function sync() {
      if (!supported) return Promise.resolve(status());
      const ticket = ++revision;
      return enqueue(() => synchronize(ticket));
    }

    async function select() {
      if (!supported) return status();
      let chosen;
      try {
        // The picker must run in the click handler before any storage or lock await.
        chosen = await env.showDirectoryPicker({ id: "switchback-zwift", mode: "readwrite" });
      } catch (error) {
        return error.name === "AbortError" ? status() : failed(error);
      }
      if (!/^\d+$/.test(chosen.name)) {
        return publish("error", "Choose the numbered folder in Documents/Switchback. To find your ID, choose Open Logs Folder in the Zwift tray menu, go up to Zwift, then open Workouts.");
      }
      const ticket = ++revision;
      return enqueue(async () => {
        const selection = await readSelection();
        let index = 0;
        for (; index < selection.folders.length; index++) {
          if (await chosen.isSameEntry(selection.folders[index].handle)) break;
        }
        if (index === selection.folders.length) selection.folders.push({ handle: chosen, files: new Map() });
        else selection.folders[index].handle = chosen;
        selection.active = index;
        await store.save(selection);
        directory = chosen;
        return synchronize(ticket, selection);
      });
    }

    async function authorize() {
      if (!supported || !directory) return status();
      try {
        // Request permission on the restored handle directly during a user gesture.
        if (await directory.requestPermission(access) !== "granted") {
          return publish("permission", "Allow read and write access to sync the Zwift folder.");
        }
        return sync();
      } catch (error) { return failed(error); }
    }
    return { configure: sync, select, authorize, sync, status };
  }

  const api = { create };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.RideZwiftFolder = api;
})(globalThis);
