/* Garmin account summaries and local file imports and backups. */
(function () {
  "use strict";

  const MAX_UPLOAD = 32 * 1024 * 1024;
  const WORKOUT_TYPES = new Set(["endurance", "threshold", "vo2", "tempo", "recovery", "rest", "race", "strength"]);
  let state, api, busy = "";
  let message = "", warnings = [], restoreData = null;
  let importUnits = { distanceUnit: "mi", weightUnit: "lb" };

  const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const finite = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
  const string = value => typeof value === "string" && value.length > 0;
  const shown = () => document.querySelector("#dialog[open] #connect-panel");
  const labelCount = (n, one, plural = one + "s") => n + " " + (n === 1 ? one : plural);

  function validDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const d = new Date(value + "T12:00:00Z");
    return Number.isFinite(d.valueOf()) && d.toISOString().slice(0, 10) === value;
  }

  function updateStatus() {
    const panel = shown();
    if (!panel) return;
    const snapshot = JSON.stringify([message, warnings, busy, Boolean(restoreData)]);
    if (panel.statusSnapshot === snapshot) return;
    panel.statusSnapshot = snapshot;
    const output = panel.querySelector("[data-feedback]");
    output.replaceChildren();
    const details = [message, ...warnings].filter(Boolean);
    output.hidden = details.length === 0;
    details.forEach(item => {
      const line = document.createElement("div");
      line.textContent = item;
      output.appendChild(line);
    });
    panel.querySelectorAll("[data-lock]").forEach(el => { el.disabled = Boolean(busy || restoreData); });
    panel.querySelector("[data-confirm-restore]").hidden = !restoreData;
    if (restoreData) {
      panel.querySelector("[data-preview]").textContent = summary(restoreData.workouts.length, restoreData.activities.length, restoreData.wellness.length);
    }
  }

  // Commit only the fields touched by this operation. Keep the previous in-memory
  // plan available if browser storage is full or disabled.
  function commit(fields, remove = [], restoring = false) {
    const keys = new Set([...Object.keys(fields), ...remove]);
    const previous = new Map([...keys].filter(key => Object.hasOwn(state, key)).map(key => [key, state[key]]));
    for (const key of remove) delete state[key];
    Object.assign(state, fields);
    try {
      const saved = restoring && api.restoreSave ? api.restoreSave() : api.save();
      if (saved === false) throw new Error("This browser could not save the changes. Free some storage and try again.");
    } catch (error) {
      for (const key of keys) {
        if (previous.has(key)) state[key] = previous.get(key);
        else delete state[key];
      }
      throw error;
    }
  }

  function summary(plan, activities, days) {
    return labelCount(plan, "planned day") + ", " + labelCount(activities, "activity", "activities") +
      " and " + labelCount(days, "health day");
  }

  function errorAt(condition, label) {
    if (!condition) throw new Error("Invalid " + label + " in this backup.");
  }

  function checkOptionalNumbers(row, keys, label) {
    keys.forEach(key => {
      if (row[key] != null) errorAt(finite(row[key]), label + " " + key);
    });
  }

  function checkRecords(list, label, verify, unique) {
    errorAt(Array.isArray(list), label + " list");
    const seen = new Set();
    list.forEach((row, index) => {
      const at = label + " #" + (index + 1);
      errorAt(plain(row) && validDate(row.date), at + " date");
      verify(row, at);
      errorAt(!seen.has(row[unique]), at + " duplicate " + unique);
      seen.add(row[unique]);
    });
  }

  function decodeBackup(raw) {
    const archive = JSON.parse(raw, (key, value) => {
      if (["__proto__", "constructor", "prototype"].includes(key)) throw new Error("Unrecognized backup field.");
      return value;
    });
    errorAt(plain(archive) && archive.format === "switchback-backup" && archive.schemaVersion === 1, "backup format or version");
    const data = archive.data;
    errorAt(plain(data) && data.version === 1, "planner version");
    checkRecords(data.workouts, "workout", (row, at) => {
      errorAt(string(row.id) && string(row.title) && WORKOUT_TYPES.has(row.type) && finite(row.minutes), at);
      if (row.plannedRide != null) errorAt(plain(row.plannedRide) && row.fixed === true && row.minutes > 0 &&
        !["rest","strength","race"].includes(row.type) && typeof row.plannedRide.startTime === "string" &&
        /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(row.plannedRide.startTime), at + " planned ride");
      window.RidePublicBoard.planWorkoutFields(row);
      if (row.structure != null) row.structure=window.RidePublicBoard.workoutStructure(row);
      if (row.adaptive?.base?.structure != null) row.adaptive.base.structure=window.RidePublicBoard.workoutStructure(row.adaptive.base);
      const kind = row.plannedRide?.kind;
      if (kind !== undefined) errorAt(typeof kind === "string" && Object.hasOwn(window.RidePlanner.rideTypes, kind) &&
        window.RidePlanner.rideTypes[kind].zone === row.type, at + " ride type");
      checkOptionalNumbers(row, ["ifactor","tss"], at);
      for (const key of ["fixed","done","estimated"]) if (row[key] != null) errorAt(typeof row[key] === "boolean", at + " " + key);
      for (const key of ["notes","phase"]) if (row[key] != null) errorAt(typeof row[key] === "string", at + " " + key);
    }, "id");
    checkRecords(data.activities, "activity", (row, at) => {
      errorAt(string(row.id) && string(row.title) && finite(row.minutes), at);
      checkOptionalNumbers(row, ["km","np","kcal","tss","activeKcal","avgPower"], at);
      for (const key of ["sport","source","startLocal","startTime","activityType"]) if (row[key] != null) errorAt(typeof row[key] === "string", at + " " + key);
      if (row.aliases != null) errorAt(Array.isArray(row.aliases) && row.aliases.every(string), at + " aliases");
    }, "id");
    checkRecords(data.wellness, "wellness", (row, at) => {
      checkOptionalNumbers(row, ["weightKg","restingHR","hrv","sleepMinutes"], at);
    }, "date");
    errorAt(plain(data.settings) && (data.settings.ftp == null ||
      (finite(data.settings.ftp) && data.settings.ftp > 0)), "FTP");
    if (data.settings.timeZone != null || data.settings.timeZoneMode != null) {
      errorAt(window.RidePlanner.clock.validZone(data.settings.timeZone) &&
        ["fixed","auto"].includes(data.settings.timeZoneMode), "rider time zone");
    }
    if (data.settings.rideReviews != null) data.settings.rideReviews=window.RideWorkoutLibrary.reviews(data.settings.rideReviews);
    if (data.settings.workoutLibrary != null) data.settings.workoutLibrary=window.RidePublicBoard.workoutLibrary(data.settings.workoutLibrary);
    if (data.settings.plan != null) data.settings.plan = window.RidePublicBoard.planSettings(data.settings.plan);
    if (data.settings.plans != null) data.settings.plans = window.RidePublicBoard.seasonPlans(data.settings.plans);
    errorAt(plain(data.nutrition) && plain(data.nutrition.days), "nutrition");
    checkOptionalNumbers(data.nutrition, ["baseKcal","weightGoalLb"], "nutrition");
    checkOptionalNumbers(data.settings, ["weightGoalLb"], "settings");
    if (data.nutrition.includeActiveCalories != null) errorAt(typeof data.nutrition.includeActiveCalories === "boolean", "calorie preference");
    for (const target of [data.nutrition, data.settings]) if (target.proteinTargetG != null) errorAt(typeof target.proteinTargetG === "string", "protein target");
    for (const [date, day] of Object.entries(data.nutrition.days)) {
      errorAt(validDate(date) && plain(day), "nutrition day");
      checkOptionalNumbers(day, ["intakeKcal","proteinG"], "nutrition day");
    }
    for (const key of ["lastSync","lastSyncAttempt"]) if (data[key] != null) errorAt(typeof data[key] === "string" && Number.isFinite(Date.parse(data[key])), key);
    if (data.syncRetrySince != null) errorAt(validDate(data.syncRetrySince), "pending sync date");
    return backupData(data);
  }

  function backupData(source) {
    const picked = {};
    for (const key of ["version","workouts","activities","wellness","nutrition","settings","lastSync","lastSyncAttempt","syncRetrySince"]) {
      if (source[key] !== undefined) picked[key] = source[key];
    }
    picked.seeded = true;
    return picked;
  }

  function downloadBackup() {
    const now = new Date();
    const archive = { format:"switchback-backup", schemaVersion:1, exportedAt:now.toISOString(), data:backupData(state) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(archive, null, 2)], {type:"application/json"}));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "switchback-" + window.RidePlanner.clock.day(now) + ".json";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function importFiles(input) {
    const files = Array.from(input.files || []);
    input.value = "";
    if (!files.length || busy || restoreData) return;
    busy = "import";
    warnings = [];
    message = "Reading selected files…";
    updateStatus();
    let count = 0;
    try {
      const imports = [];
      const notices = [];
      for (const file of files) {
        try {
          if (file.size > MAX_UPLOAD) throw new Error("Choose an export smaller than 32 MB.");
          const imported = await RideData.parseFile(file.name, await file.text(), importUnits);
          if (!Array.isArray(imported.activities) || !Array.isArray(imported.wellness)) throw new Error("Unrecognized import format.");
          for (const notice of [...(imported.errors || []), ...(imported.warnings || [])]) notices.push(file.name + " · " + notice);
          count += imported.activities.length + imported.wellness.length;
          imports.push(imported);
        } catch (error) {
          notices.push(file.name + " · " + error.message);
        }
      }
      if (count) {
        let merged = state;
        for (const batch of imports) merged = RideData.merge(merged, batch);
        commit(merged);
        api.render();
      }
      warnings = notices.slice(0, 12);
      if (notices.length > 12) warnings.push(labelCount(notices.length - 12, "additional message") + ".");
      message = count ? "Import complete. " + labelCount(count, "record") + " processed. Duplicate records were merged." : "No records were imported.";
      api.notify(message);
    } catch (error) {
      message = "Import failed. " + error.message;
      api.notify(message);
    } finally {
      busy = "";
      updateStatus();
    }
  }

  async function previewRestore(input) {
    const file = input.files && input.files[0];
    input.value = "";
    const panel = shown();
    if (!file || busy || !panel) return;
    busy = "validate";
    warnings = [];
    message = "Checking the selected backup…";
    updateStatus();
    try {
      if (file.size > MAX_UPLOAD) throw new Error("Choose a backup smaller than 32 MB.");
      const validated = decodeBackup(await file.text());
      if (shown() !== panel) return;
      restoreData = validated;
      message = "";
    } catch (error) {
      restoreData = null;
      message = "Could not open this backup. " + error.message;
    } finally { busy = ""; updateStatus(); }
  }

  function confirmRestore() {
    if (!restoreData || busy) return;
    try {
      commit(restoreData, ["lastSync","lastSyncAttempt","syncRetrySince"], true);
    } catch (error) {
      message = "Could not save the backup. " + error.message;
      updateStatus();
      return;
    }
    restoreData = null;
    api.refreshUndo();
    api.close();
    api.render();
    api.notify("Backup restored.");
  }

  function open() {
    if (api.hosted) return openCloudHistory();
    restoreData = null;
    api.modal(`<div id="connect-panel">
      <header class="dialog-head"><div><p class="eyebrow">Connections</p><h2 id="dialog-title">Garmin Connect</h2></div><button type="button" class="icon-button" aria-label="Close" data-close>${api.icon("x")}</button></header>
      <div class="dialog-body">
        <h3>Import Garmin files</h3><p>Choose activity or health CSV exports, or individual TCX activities. Select the units used for unlabeled values.</p>
        <div class="field-grid"><label class="field">Distance<select data-distance data-lock><option value="mi">Miles</option><option value="km">Kilometers</option></select></label>
        <label class="field">Weight<select data-weight data-lock><option value="lb">Pounds</option><option value="kg">Kilograms</option></select></label></div>
        <button class="button" data-import-button data-lock>${api.icon("upload")} Choose files</button><input type="file" data-import accept=".csv,.tcx,text/csv,application/xml" multiple hidden>
        <hr><details data-backup-details><summary>Portable backup</summary><p>Take your training plans, rides, and health measurements to another browser. The downloaded JSON contains your personal records.</p>
        <div style="display:flex;gap:.5rem;flex-wrap:wrap"><button class="button" data-download data-lock>Download backup</button><button class="button" data-restore-button data-lock>Restore backup</button></div>
        <input type="file" data-restore accept=".json,application/json" hidden>
        <div class="notice" data-confirm-restore hidden><p><strong>Replace this browser’s data?</strong> This backup contains <span data-preview></span>.</p>
        <button class="button primary" data-accept>Replace with backup</button> <button class="button" data-cancel>Cancel</button></div></details>
        <div class="notice" data-feedback role="status" aria-live="polite" hidden></div>
      </div></div>`);
    const panel = document.getElementById("connect-panel");
    const q = selector => panel.querySelector(selector);
    q("[data-close]").onclick = () => { restoreData = null; api.close(); };
    const dialog = document.getElementById("dialog");
    dialog.addEventListener("close", () => { restoreData = null; }, {once:true});
    q("[data-distance]").value = importUnits.distanceUnit;
    q("[data-weight]").value = importUnits.weightUnit;
    q("[data-distance]").onchange = event => { importUnits.distanceUnit = event.target.value; };
    q("[data-weight]").onchange = event => { importUnits.weightUnit = event.target.value; };
    q("[data-import-button]").onclick = () => q("[data-import]").click();
    q("[data-import]").onchange = event => importFiles(event.target);
    q("[data-download]").onclick = downloadBackup;
    q("[data-restore-button]").onclick = () => q("[data-restore]").click();
    q("[data-restore]").onchange = event => previewRestore(event.target);
    q("[data-accept]").onclick = confirmRestore;
    q("[data-cancel]").onclick = () => { restoreData = null; message = ""; updateStatus(); };
    updateStatus();
  }

  function refreshView() {
    const panel = document.querySelector("#dialog[open] #public-garmin");
    if (!panel) return;
    const {activities, wellness} = state;
    panel.querySelector("[data-public-count]").textContent =
      labelCount(activities.length, "recorded activity", "recorded activities") +
      " · " + labelCount(wellness.length, "day") + " with health records";
    const latest = [...activities, ...wellness].reduce((date, row) => row.date > date ? row.date : date, "");
    panel.querySelector("[data-public-latest]").textContent = latest ? "Most recent record · " + latest : "";
  }

  function openCloudHistory() {
    api.modal(`<div id="public-garmin"><header class="dialog-head"><div><p class="eyebrow">Garmin Connect</p>
      <h2 id="dialog-title">Your training history</h2></div><button type="button" class="icon-button" aria-label="Close" data-close>${api.icon("x")}</button></header>
      <div class="dialog-body"><strong data-public-count></strong><p class="muted" data-public-latest></p>
      <p>GitHub Actions imports Garmin activity and health summaries for this dashboard.</p>
      <a href="https://github.com/jvsnotag/switchback/actions/workflows/garmin-sync.yml" target="_blank" rel="noopener noreferrer">View Garmin sync runs</a></div></div>`);
    refreshView();
  }

  function init(sharedState, actions) {
    state = sharedState;
    api = actions;
  }

  window.RideConnect = {init, open, refreshView};
})();
