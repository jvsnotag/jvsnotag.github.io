/* Zwift workouts for download or direct export to a selected folder. */
(() => {
  "use strict";

  let state, api, folder, exportStart;
  const periodEnd = () => window.RidePlanner.addDays(exportStart, 13);
  const dateLabel = date => new Date(date + "T12:00:00").toLocaleDateString("en-US", {month:"short", day:"numeric"});
  const panel = () => document.querySelector("#dialog[open] #ride-devices");

  function exportsBetween(start, end) {
    const matches = window.RideAdaptive.matchPlannedRides(state.workouts, state.activities);
    const remaining = window.RideAdaptive.unlinkedActivities(state.activities, matches, state.workouts);
    const ridesByDate = new Map();
    for (const a of remaining.filter(window.RideAdaptive.isRecordedRide)) {
      if (!ridesByDate.has(a.date)) ridesByDate.set(a.date, []);
      ridesByDate.get(a.date).push(a);
    }
    const planned = state.workouts.filter(w => w && !w.done &&
      (!ridesByDate.has(w.date) || window.RideAdaptive.matchesFollowUp(w,ridesByDate.get(w.date))));
    return window.RideZwift.upcoming(planned, start, end);
  }

  function fileFor(id) {
    const workout = state.workouts.find(w => w.id === id);
    if (!workout || workout.done || workout.date < exportStart) return null;
    // Include the whole day so filenames match the folder export for same-title rides.
    return exportsBetween(workout.date, workout.date).files.find(file => file.id === id);
  }

  function download(id) {
    const file = fileFor(id);
    if (!file) {
      api.notify("This session has no Zwift workout to download.");
      return false;
    }
    const url = URL.createObjectURL(new Blob([file.xml], {type:"application/xml;charset=utf-8"}));
    const link = document.createElement("a");
    link.href = url;
    link.download = file.filename;
    document.body.append(link);
    try { link.click(); }
    finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return true;
  }

  function button(action, label, primary = false) {
    return '<button type="button" class="button' + (primary ? ' primary' : '') +
      '" data-device-action="' + action + '">' + label + '</button>';
  }

  function showStatus(section, label, message, kind) {
    const badge = section.querySelector(".device-state");
    badge.textContent = label;
    badge.dataset.kind = kind;
    section.querySelector(".device-message").textContent = message;
  }

  function setMarkup(element, html) {
    // Keep focus on an existing action if an unrelated update arrives.
    if (element.deviceMarkup !== html) {
      element.innerHTML = html;
      element.deviceMarkup = html;
    }
  }

  function renderFolder(status = folder.status()) {
    const section = panel()?.querySelector("#device-zwift");
    if (!section) return;
    const labels = {unsupported:"Manual download", unlinked:"No folder", permission:"Access needed",
      syncing:"Updating", ready:"Up to date", conflict:"Review files", error:"Needs attention"};
    showStatus(section, labels[status.state], status.message, status.state);
    const name = section.querySelector(".device-destination");
    name.textContent = status.folder ? "Zwift ID folder · " + status.folder : "";
    const actions = [];
    if (status.state === "permission") actions.push(button("authorize", "Allow folder access", true));
    if (status.folder && ["ready", "error", "conflict"].includes(status.state)) {
      actions.push(button("folder-sync", "Update workouts", true));
    }
    if (!["unsupported", "syncing"].includes(status.state)) {
      actions.push(button("select", status.folder ? "Change folder" : "Choose Zwift folder", !actions.length));
    }
    setMarkup(section.querySelector(".device-actions"), actions.join(""));
    const conflicts = section.querySelector(".device-conflicts");
    conflicts.hidden = !status.conflicts?.length;
    if (!conflicts.hidden) {
      setMarkup(conflicts, '<p>To keep a separate copy, rename the listed file in the Zwift folder and update the workouts again.</p><ul>' +
        status.conflicts.map(name => '<li>' + api.escape(name) + '</li>').join("") + '</ul>');
    }
  }

  function renderWorkouts() {
    const root = panel();
    if (!root) return;
    const {files, skipped} = exportsBetween(exportStart, periodEnd());
    root.querySelector(".device-window").textContent = dateLabel(exportStart) + " – " + dateLabel(periodEnd());
    root.querySelector("#device-download-count").textContent = files.length + (files.length === 1 ? " workout" : " workouts");
    const list = root.querySelector("#device-download-list");
    const rows = files.map(file =>
      '<li><div><strong>' + api.escape(file.title) + '</strong><small>' + dateLabel(file.date) + ' · ' +
      Math.round(file.durationSeconds / 60) + ' min</small></div><button type="button" class="button" data-device-download="' +
      api.escape(file.id) + '" aria-label="Download ' + api.escape(file.title + ' for ' + dateLabel(file.date)) + ' as a .zwo file">Download .zwo</button></li>');
    // Rest days, gym sessions and fixed events have no indoor file to import.
    const nonRides = new Set(state.workouts.filter(w => ["rest", "strength", "race"].includes(w.type)).map(w => w.id));
    for (const item of skipped.filter(item => !nonRides.has(item.id))) {
      rows.push('<li><div><strong>' + api.escape(item.title) + '</strong><small>' + dateLabel(item.date) + ' · ' +
        api.escape(item.reason) + '</small></div></li>');
    }
    setMarkup(list, rows.join("") || '<li>No upcoming rides are available for export in this period.</li>');
  }

  function refreshFolder() {
    if (!folder) return;
    renderWorkouts();
    return folder.sync();
  }

  function scheduleRollover() {
    const now = new Date();
    const midnight = new Date(now);
    midnight.setHours(24, 0, 0, 0);
    setTimeout(() => {
      const date = new Date(); // The timer can run late after the riding computer sleeps.
      exportStart = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0")].join("-");
      refreshFolder();
      scheduleRollover();
    }, midnight - now);
  }

  function initDownloads(appState, appApi) {
    state = appState;
    api = appApi;
    exportStart = api.today;
  }

  function init(appState, appApi) {
    initDownloads(appState, appApi);
    folder = window.RideZwiftFolder.create({
      getFiles: () => Object.fromEntries(exportsBetween(exportStart, periodEnd()).files.map(file => [file.filename, file.xml])),
      onStatus: renderFolder
    });
    scheduleRollover();
    return folder.configure();
  }

  function open() {
    api.modal('<div id="ride-devices"><div class="dialog-head"><h2 id="dialog-title">Zwift &amp; devices</h2>' +
      '<button class="icon-button" type="button" data-close aria-label="Close dialog">' + api.icon("x") + '</button></div>' +
      '<section id="device-zwift" class="device-section" aria-labelledby="device-zwift-title">' +
      '<div class="device-heading"><span class="device-symbol">' + api.icon("bike") + '</span><h3 id="device-zwift-title">Zwift workouts</h3>' +
      '<span class="device-state"></span></div><p class="device-description">Keep the next 14 days of rides ready in Zwift.</p>' +
      '<p class="device-destination"></p><p class="device-message" role="status"></p><div class="device-actions"></div>' +
      '<div class="device-conflicts" hidden></div><details class="device-details"><summary>Find your Zwift folder</summary>' +
      '<p><strong>Browser folder sync.</strong> Choose your numbered folder under Zwift Workouts and keep this page open in Edge or Chrome.</p>' +
      '<p><strong>Manual downloads on Windows.</strong> Right-click the Zwift icon in the taskbar notification area and choose <strong>Open Logs Folder</strong>. Go up to <strong>Zwift</strong>, open <strong>Workouts</strong>, then copy your .zwo file into your numbered folder.</p>' +
      '<p><strong>On Mac,</strong> select your numbered folder under <strong>Documents → Zwift → Workouts</strong> or copy your download there. Restart Zwift after importing, then open <strong>Workouts → Custom</strong>.</p>' +
      '<a href="https://support.zwift.com/en_us/-ryGOTVEPs" target="_blank" rel="noopener noreferrer">Zwift’s custom workout guide</a></details>' +
      '<details class="device-details device-downloads"><summary>Download individual workouts <span id="device-download-count"></span></summary>' +
      '<p class="device-window"></p><ul id="device-download-list"></ul></details></section></div>');
    const root = panel();
    renderFolder();
    renderWorkouts();
    if (folder.status().state === "unsupported") root.querySelector(".device-downloads").open = true;
    root.addEventListener("click", event => {
      const control = event.target.closest("button");
      if (!control) return;
      if (control.hasAttribute("data-device-download")) {
        download(control.dataset.deviceDownload);
        return;
      }
      switch (control.dataset.deviceAction) {
        case "select": folder.select(); break;
        case "authorize": folder.authorize(); break;
        case "folder-sync": folder.sync(); break;
      }
    });
  }

  window.RideDevices = {
    init, initDownloads, open, download, canDownload: id => Boolean(fileFor(id)), refreshFolder
  };
})();
