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
  let cachedForecast;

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
    const week = state.activities.filter(a => a.date >= since && a.date <= today);
    const load = week.reduce((sum, a) => sum + window.RideAdaptive.activityLoad(a, state.settings.ftp), 0);
    const mode=settings.fatigueDetection && settings.workoutSwap ? "Automatic swaps on" : "Automatic swaps off";
    byId("smart-summary").textContent = mode + " · " + settings.approach + " approach" +
      (week.length ? " · " + Math.round(load) + " TSS over 7 days" : "");
  }

  function render(today, selected = today, plannedMatches) {
    if (!host()) return;
    visibleDay = selected;
    const state = host().getState();
    const settings = effectiveSettings(state,today);
    const signal = byId("smart-load-signal");
    signal.hidden = true;
    if (selected >= today && settings.fatigueDetection) {
      const inputs = [today,state.workouts,state.activities,state.wellness,state.settings.adaptive,state.settings.ftp,state.settings.plan,state.settings.plans];
      if (!cachedForecast || !inputs.every((v,i) => v === cachedForecast.inputs[i])) {
        cachedForecast = {inputs,days:host().replan(state.workouts).days};
      }
      const day = cachedForecast.days[selected];
      if (day && day.level !== "normal") {
        const labels = {reduce:"Shorter session",easy:"Easy riding",rest:"Rest recommended"};
        const dateLabel = new Date(selected + "T12:00:00").toLocaleDateString("en-US",{month:"short",day:"numeric"});
        signal.textContent = dateLabel + " · " + labels[day.level] + ". " + day.reason;
        signal.hidden = false;
      }
    }
    const panel = byId("smart-review");
    panel.replaceChildren();
    panel.hidden = true;
    byId("smart-training").hidden = signal.hidden;
    if (!settings.followUp || !host().canEdit()) return;
    const matches = plannedMatches || window.RideAdaptive.matchPlannedRides(state.workouts,state.activities);
    const candidates = host().replacementRides(selected,matches);
    if (!candidates.length) return;
    const recorded = window.RideAdaptive.unlinkedActivities(state.activities.filter(a => a.date === selected), matches, state.workouts)
      .filter(window.RideAdaptive.isRecordedRide);
    const ids = recorded.map(a => String(a.id)).sort();
    const pending = pendingReview(state, selected, today, recorded);
    if (!pending) return;
    panel.hidden = false;
    byId("smart-training").hidden = false;
    const prompt = document.createElement("p");
    prompt.textContent = candidates.length === 1 ?
      'Did “' + candidates[0].title + '” replace “' + pending.title + '”?' :
      'Choose which recording replaced “' + pending.title + '”.';
    panel.append(prompt);
    const actions = candidates.length === 1 ?
      [["replace","It replaced the workout",[String(candidates[0].id)]]] :
      candidates.map(a => ["replace",a.title,[String(a.id)]]);
    if (selected === today && ids.length) actions.push(["keep","Still riding this workout",ids]);
    for (const [choice, label, activityIds] of actions) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "button";
      button.textContent = label;
      button.onclick = () => {
        if (visibleDay === selected && host().canEdit()) host().setFollowUp(pending.id, choice, activityIds);
      };
      panel.append(button);
    }
  }

  window.RideSmartTraining = {render,renderSummary};
})();
