(() => {
  "use strict";

  const defaults = window.RideAdaptive.defaults;
  const byId = id => document.getElementById(id);
  const host = () => window.RideTrainingHost;
  const form = byId("smart-form");
  const dialog = byId("smart-dialog");
  const flags = ["fatigueDetection","workoutSwap","extension","followUp"];
  const zones = {endurance:"Endurance",tempo:"Tempo",threshold:"Threshold / sweet spot",vo2:"VO₂ max"};
  for (const [zone, name] of Object.entries(zones)) {
    const label = document.createElement("label");
    label.className = "field";
    label.textContent = name;
    const select = form.elements.approach.cloneNode(true);
    select.name = "zone-" + zone;
    select.prepend(new Option("Use overall approach",""));
    label.append(select);
    byId("smart-zone-fields").append(label);
  }
  let visibleDay;
  let openedSettings;

  function effectiveSettings(state,today) {
    const active = window.RideAdaptive.planForDate(window.RideAdaptive.seasonPlans(state.settings),today);
    return {...defaults,...state.settings.adaptive,...(active?.approach ? {approach:active.approach} : {})};
  }

  function settingsSnapshot(state) {
    return JSON.stringify([state.settings.adaptive, state.settings.plan, state.settings.plans]);
  }

  function openSettings() {
    if (!host()) return;
    const state = host().getState();
    const settings = effectiveSettings(state,host().today);
    openedSettings = settingsSnapshot(state);
    form.elements.approach.value = settings.approach;
    for (const key of flags) form.elements[key].checked = settings[key];
    for (const zone of Object.keys(zones)) form.elements["zone-" + zone].value = settings.zoneApproaches?.[zone] || "";
    const editable = host().canEdit();
    byId("smart-fields").disabled = !editable;
    form.elements.workoutSwap.disabled = !settings.fatigueDetection;
    byId("smart-save").hidden = !editable;
    byId("smart-access-note").textContent = editable ? "" : "This calendar is read-only.";
    dialog.showModal();
    dialog.querySelector(".dialog-scroll").scrollTop=0;
  }

  form.elements.fatigueDetection.addEventListener("change", () => {
    form.elements.workoutSwap.disabled = !form.elements.fatigueDetection.checked;
  });
  form.addEventListener("submit", e => {
    e.preventDefault();
    if (!host()?.canEdit()) return dialog.close();
    if (openedSettings !== settingsSnapshot(host().getState())) {
      dialog.close();
      openSettings();
      byId("smart-access-note").textContent = "Preferences changed on another device. Review the current settings.";
      return;
    }
    const settings = {approach:form.elements.approach.value,zoneApproaches:{}};
    for (const key of flags) settings[key] = form.elements[key].checked;
    for (const zone of Object.keys(zones)) {
      const value = form.elements["zone-" + zone].value;
      if (value) settings.zoneApproaches[zone] = value;
    }
    if (host().applySettings(settings) !== false) dialog.close();
  });
  byId("smart-close").addEventListener("click", () => dialog.close());
  byId("smart-open").addEventListener("click", openSettings);

  function pendingReview(state, selected, today, recordings) {
    return state.workouts.find(w => {
      if (w.date !== selected || !host().canReviewReplacement(w)) return false;
      if (selected < today || w.followUp?.choice !== "keep") return true;
      return !window.RideAdaptive.matchesFollowUp(w,recordings);
    });
  }

  function renderSummary(today) {
    if (!host()) return;
    const state = host().getState();
    const settings = effectiveSettings(state,today);
    const since = window.RidePlanner.addDays(today, -6);
    const week = state.activities.filter(a => {const day=window.RideAdaptive.recordedDay(a);return day >= since && day <= today;});
    const load = week.reduce((sum, a) => sum + window.RideAdaptive.activityLoad(a, state.settings.ftp), 0);
    const mode=settings.fatigueDetection && settings.workoutSwap ? "Automatic swaps on" : "Automatic swaps off";
    byId("smart-summary").textContent = mode + " · " + settings.approach + " approach" +
      (week.length ? " · " + Math.round(load) + " TSS over 7 days" : "");
  }

  function render(today, selected, plannedMatches, forecast) {
    if (!host()) return;
    if (visibleDay !== selected) byId("smart-training").scrollTop = 0;
    visibleDay = selected;
    const state = host().getState();
    const settings = effectiveSettings(state,today);
    const dateLabel = new Date(selected + "T12:00:00").toLocaleDateString("en-US",
      {weekday:"long", month:"long", day:"numeric", year:"numeric"});
    byId("smart-day-label").textContent = selected === today ? "Today · " + dateLabel : dateLabel;
    const signal = byId("smart-load-signal");
    const sessions = state.workouts.filter(w => w.date === selected && w.followUp?.choice !== "replace");
    const planned = sessions.filter(w => !w.done && !plannedMatches?.has(w.id));
    const labels = {reduce:"Shorter session",easy:"Easy riding",rest:"Rest recommended"};
    const flagged = selected >= today && settings.fatigueDetection && Object.hasOwn(labels,forecast?.level);
    const reasons = [...new Set(sessions.map(w => w.adaptive?.reason).filter(Boolean))]
      .filter(reason => !flagged || reason !== forecast.reason);
    const saved = byId("smart-saved-adjustments");
    saved.replaceChildren(...reasons.map(reason => {
      const item = document.createElement("li");
      item.textContent = reason;
      return item;
    }));
    saved.hidden = !reasons.length;
    signal.classList.toggle("is-adjusted", flagged);
    if (selected < today) signal.textContent = reasons.length ? "Saved adjustments" : "No workout adjustments were recorded for this date.";
    else if (flagged) signal.textContent = labels[forecast.level] + ". " + forecast.reason;
    else if (!planned.length) signal.textContent = "No upcoming workout to adjust on this date.";
    else if (planned.every(w => w.type === "rest" && !w.adaptive)) signal.textContent = "No adjustment recommended.";
    else if (!settings.fatigueDetection) signal.textContent = "Automatic fatigue detection is off.";
    else if (forecast) signal.textContent = "No adjustment recommended. " + forecast.reason;
    else signal.textContent = "No adjustment forecast is available for this date.";
    const panel = byId("smart-review");
    panel.replaceChildren();
    panel.hidden = true;
    if (!settings.followUp || !host().canEdit()) return;
    const matches = plannedMatches || window.RideAdaptive.matchPlannedRides(state.workouts,state.activities);
    const candidates = host().replacementRides(selected,matches);
    if (!candidates.length) return;
    const recorded = window.RideAdaptive.unlinkedActivities(state.activities.filter(a => window.RideAdaptive.recordedDay(a) === selected), matches, state.workouts)
      .filter(window.RideAdaptive.isRecordedRide);
    const ids = recorded.map(a => String(a.id)).sort();
    const pending = pendingReview(state, selected, today, recorded);
    if (!pending) return;
    panel.hidden = false;
    const prompt = document.createElement("p");
    prompt.textContent = candidates.length === 1 ?
      'Did “' + candidates[0].title + '” replace “' + pending.title + '”?' :
      'Did any of these recordings replace “' + pending.title + '”?';
    panel.append(prompt);
    const replacements = document.createElement("div");
    replacements.className = "smart-replacement-actions";
    const alternatives = document.createElement("div");
    alternatives.className = "smart-alternative-actions";
    function addButton(container,label,action,danger=false) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = danger ? "button danger" : "button";
      button.textContent = label;
      button.onclick = () => {
        if (visibleDay === selected && host().canEdit()) action();
      };
      container.append(button);
    }
    for (const activity of candidates) {
      const label = candidates.length===1 ? "It replaced the workout" : activity.title;
      addButton(replacements,label,()=>host().setFollowUp(pending.id,"replace",[String(activity.id)]));
    }
    if (selected === today && ids.length) {
      addButton(alternatives,"Still riding this workout",()=>host().setFollowUp(pending.id,"keep",ids));
    }
    if (host().canDeleteRide(pending)) {
      addButton(alternatives,"Delete planned ride",()=>host().previewDeleteRide(pending.id),true);
    }
    panel.append(replacements,alternatives);
  }

  window.RideSmartTraining = {render,renderSummary};
})();
