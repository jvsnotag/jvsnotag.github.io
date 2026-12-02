/* Activity and health views. Data is supplied by the local planner or an import. */
(function () {
  'use strict';

  const filters = { query: '', sport: '', period: '', page: 0 };
  const perPage = 20;
  const lbsPerKg = 2.20462262185;
  const oneDay = 86400000;
  const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
  const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  const fullDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  let logDate = '';
  let expandedId = null;
  let weightPeriod = '365';

  function esc(value) {
    const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return String(value ?? '').replace(/[&<>"']/g, character => escapes[character]);
  }

  function available(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
  }

  function dateValue(iso) {
    return iso ? Date.parse(iso + 'T00:00:00Z') : NaN;
  }

  function dateLabel(iso, compact = false) {
    const stamp = dateValue(iso);
    return Number.isFinite(stamp) ? (compact ? shortDate : fullDate).format(stamp) : 'Date unavailable';
  }

  function metric(icon, label, value, unit, foot, api) {
    return `<div class="sl-metric"><div class="sl-metric-top"><span class="sl-mini-icon">${api.icon(icon)}</span>${esc(label)}</div>
      <strong>${esc(value)}${unit ? ` <small>${esc(unit)}</small>` : ''}</strong><span class="sl-foot">${esc(foot)}</span></div>`;
  }

  function sumKnown(rows, field) {
    const known = rows.filter(row => available(row[field]));
    return { count: known.length, total: known.reduce((total, row) => total + row[field], 0) };
  }

  function coverage(known, total) {
    return known === 0 ? 'No values recorded' : (known === total ? 'All listed activities' : `${known} of ${total} activities`);
  }

  function sportLabel(sport) {
    if (!sport) return 'Unspecified';
    return String(sport).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').replace(/^./, letter => letter.toUpperCase());
  }

  function sourceLabel(activity) {
    const source = activity.source;
    if (typeof source === 'string' && source.trim()) return source;
    if (String(activity.id).startsWith('garmin-')) return 'Garmin Connect';
    return 'Imported record';
  }

  function dateLimits(rows, through, period) {
    const marker = dateValue(through);
    if (!period || !Number.isFinite(marker)) return rows;
    const floor = marker - (Number(period) - 1) * oneDay;
    return rows.filter(row => dateValue(row.date) >= floor && dateValue(row.date) <= marker);
  }

  function recordedSpan(first, last) {
    return first === last ? dateLabel(first) : dateLabel(first) + ' – ' + dateLabel(last);
  }

  function activityDetails(a, api) {
    const details = [
      ['Activity type', sportLabel(a.sport)],
      ['Distance', available(a.km) ? `${number.format(a.km / 1.609344)} mi · ${number.format(a.km)} km` : null],
      ['Average power', available(a.avgPower ?? a.avgWatts) ? `${integer.format(a.avgPower ?? a.avgWatts)} W` : null],
      ['Normalized power', available(a.np) ? `${integer.format(a.np)} W` : null],
      ['Training stress', available(a.tss) ? `${number.format(a.tss)} TSS${a.tssSource ? ' · ' + a.tssSource : ''}` : null],
      ['Activity energy', available(a.kcal) ? `${integer.format(a.kcal)} kcal` : null],
      ['Active energy', available(a.activeKcal) ? `${integer.format(a.activeKcal)} kcal` : null],
      ['Duration', available(a.minutes) ? api.duration(a.minutes) : null],
      ['Source', sourceLabel(a)]
    ];
    return '<dl class="sl-detail-list">' + details.filter(([, value]) => value != null).map(([key,value]) =>
      `<div><dt>${esc(key)}</dt><dd>${esc(value)}</dd></div>`).join('') + '</dl>';
  }

  function rowsMarkup(list, api, offset) {
    return list.map((a, index) => {
      const id = a.id ?? ('row-' + (offset + index));
      const expanded = expandedId === id;
      const pane = 'sl-detail-' + (offset + index);
      const isRide = /cycl|bik|ride|zwift/i.test(a.sport ?? 'cycling');
      return `<tr class="sl-record"><td><button type="button" class="sl-record-button" data-row="${index}" aria-expanded="${expanded}" aria-controls="${pane}">
        <span class="sl-type-icon">${api.icon(isRide ? 'bike' : 'activity')}</span><span><b>${esc(a.title || 'Activity')}</b><small>${esc(sportLabel(a.sport))}</small></span>
        <span class="sl-row-mark" aria-hidden="true">${expanded ? '−' : '+'}</span></button></td><td>${esc(dateLabel(a.date))}</td>
        <td>${available(a.minutes) ? esc(api.duration(a.minutes)) : '—'}</td><td>${available(a.np) ? esc(integer.format(a.np)) + ' W' : '—'}</td>
        <td>${available(a.tss) ? number.format(a.tss) : '—'}</td><td>${available(a.kcal) ? integer.format(a.kcal) : '—'}</td><td>${esc(sourceLabel(a))}</td></tr>
        <tr class="sl-expanded" id="${pane}"${expanded ? '' : ' hidden'}><td colspan="7">${expanded ? activityDetails(a, api) : ''}</td></tr>`;
    }).join('');
  }

  function renderActivities(root, state, api) {
    const activities = Array.isArray(state.activities) ? state.activities : [];
    const sports = [...new Set(activities.map(a => a.sport || ''))].filter(Boolean)
      .sort((a, b) => sportLabel(a).localeCompare(sportLabel(b)));
    if (!sports.includes(filters.sport)) filters.sport = '';
    root.innerHTML = `<div class="sl-page"><div class="sl-kpis" id="sl-log-kpis"></div>
      <section class="sl-box" id="activity-list" tabindex="-1"><div class="sl-box-head"><div><h2>Activity history</h2><p id="sl-count" aria-live="polite"></p></div></div>
      <div class="sl-toolbar"><label class="sl-search"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8" cy="8" r="5.3"/><path d="m12 12 4 4"/></svg>
      <input type="search" placeholder="Find an activity" aria-label="Find an activity" value="${esc(filters.query)}"></label>
      <label><span class="sl-sr">Activity type</span><select id="sl-sport"><option value="">All activities</option>${sports.map(s =>
        `<option value="${esc(s)}"${s === filters.sport ? ' selected' : ''}>${esc(sportLabel(s))}</option>`).join('')}</select></label>
      <label><span class="sl-sr">Date range</span><select id="sl-period">${[['','All dates'],['7','Last 7 days'],['30','Last 30 days'],['90','Last 90 days'],['365','Last 365 days']].map(([value,label]) =>
        `<option value="${value}"${value === filters.period ? ' selected' : ''}>${label}</option>`).join('')}</select></label></div>
      <div class="sl-scroll"><table class="sl-table"><thead><tr><th scope="col">Activity</th><th scope="col">Date</th><th scope="col">Duration</th><th scope="col"><abbr title="Normalized power">NP</abbr></th>
      <th scope="col"><abbr title="Recorded or reconstructed cycling training stress">TSS</abbr></th><th scope="col">kcal</th><th scope="col">Source</th></tr></thead>
      <tbody></tbody></table></div><div class="sl-empty" hidden></div><div class="sl-pagination" hidden></div></section></div>`;
    const search = root.querySelector('input[type=search]');
    function updateList() {
      const phrase = filters.query.toLowerCase().trim();
      const filtered = dateLimits(activities, api.today, filters.period)
        .filter(a => (!filters.sport || a.sport === filters.sport) &&
          (!phrase || [a.title, a.date, sportLabel(a.sport), sourceLabel(a)].some(s => String(s || '').toLowerCase().includes(phrase))))
        .sort((a,b) => String(b.date).localeCompare(String(a.date)) || String(b.startTime || '').localeCompare(String(a.startTime || '')));
      const total = filtered.length;
      const times = sumKnown(filtered, 'minutes'), distance = sumKnown(filtered, 'km'), load = sumKnown(filtered, 'tss');
      root.querySelector('#sl-log-kpis').innerHTML =
        metric('bike','Activities',total,'',filters.period ? `Last ${filters.period} days` : 'Across selected dates', api) +
        metric('clock','Activity time',times.count ? api.duration(times.total) : '—','',coverage(times.count,total),api) +
        metric('route','Distance',distance.count ? number.format(distance.total / 1.609344) : '—',distance.count ? 'mi' : '',coverage(distance.count,total),api) +
        metric('layers','Training load',load.count ? number.format(load.total) : '—',load.count ? 'TSS' : '',coverage(load.count,total),api);
      const lastPage = Math.max(0, Math.ceil(total / perPage) - 1);
      filters.page = Math.min(filters.page, lastPage);
      const offset = filters.page * perPage, list = filtered.slice(offset, offset + perPage);
      const span = total ? ' · ' + recordedSpan(filtered.at(-1).date, filtered[0].date) : '';
      root.querySelector('#sl-count').textContent = (total < activities.length ? total + ' of ' + activities.length : total) +
        (activities.length === 1 ? ' activity' : ' activities') + span;
      const tbody = root.querySelector('tbody');
      tbody.innerHTML = rowsMarkup(list, api, offset);
      tbody.querySelectorAll('[data-row]').forEach(button => button.addEventListener('click', () => {
        const i = Number(button.dataset.row), key = list[i].id ?? ('row-' + (offset + i));
        expandedId = expandedId === key ? null : key;
        updateList();
        tbody.querySelector(`[data-row="${i}"]`)?.focus({ preventScroll: true });
      }));
      root.querySelector('.sl-scroll').hidden = !total;
      const empty = root.querySelector('.sl-empty');
      empty.hidden = Boolean(total);
      if (!total) {
        empty.innerHTML = activities.length ? '<b>No matching activities</b><p>Try a different name, sport or date range.</p><button class="button">Clear filters</button>' :
          api.hosted ? '<b>No activities have synced yet</b>' :
          '<b>Your activity log is ready</b><p>Sync Garmin Connect or import an activity file to see your rides here.</p><button class="button">Open Garmin Connect</button>';
        const action = empty.querySelector('button');
        if (action) action.onclick = activities.length ? () => {
          Object.assign(filters, {query:'', sport:'', period:'', page:0}); renderActivities(root,state,api);
        } : () => api.connect();
      }
      const pager = root.querySelector('.sl-pagination');
      pager.hidden = lastPage === 0;
      if (lastPage) {
        pager.innerHTML = `<button class="button"${!filters.page ? ' disabled' : ''}>Previous</button><span>Page ${filters.page+1} of ${lastPage+1}</span><button class="button"${filters.page === lastPage ? ' disabled' : ''}>Next</button>`;
        pager.firstElementChild.onclick = () => { filters.page--; updateList(); };
        pager.lastElementChild.onclick = () => { filters.page++; updateList(); };
      }
    }
    [['input',search,'query'],['change',root.querySelector('#sl-sport'),'sport'],['change',root.querySelector('#sl-period'),'period']].forEach(([event,element,key]) =>
      element.addEventListener(event,() => { filters[key]=element.value; filters.page=0; expandedId=null; updateList(); }));
    updateList();
  }

  function weightReadings(records) {
    const byDate = new Map();
    records.forEach(row => { if (available(row.weightKg) && row.weightKg > 0 && Number.isFinite(dateValue(row.date))) byDate.set(row.date, row); });
    return [...byDate.values()].sort((a,b) => a.date.localeCompare(b.date));
  }

  function weightChart(weights, period) {
    if (!weights.length) return '<div class="sl-chart-empty"><b>No weigh-ins recorded</b></div>';
    const latest = weights.at(-1), end = dateValue(latest.date);
    const week = dateLimits(weights, latest.date, '7');
    const average = week.reduce((sum, w) => sum + w.weightKg, 0) * lbsPerKg / week.length;
    const values = weights.map(w => w.weightKg * lbsPerKg);
    const lowest = Math.min(...values), highest = Math.max(...values);
    const minY = Math.floor(lowest - 0.5), maxY = Math.ceil(highest + 0.5);
    const first = period ? end - (Number(period) - 1) * oneDay : dateValue(weights[0].date);
    const fmtX = day => first === end ? 298 : 54 + (day - first) * 488 / (end - first);
    const fmtY = pounds => 104 - (pounds - minY) * 85 / (maxY - minY);
    const pos = weights.map((w,i) => [fmtX(dateValue(w.date)),fmtY(values[i])]);
    // Break the line wherever one or more days have no recorded measurement.
    const line = pos.map(([x,y],i) => {
      const consecutive = i && dateValue(weights[i].date) - dateValue(weights[i-1].date) === oneDay;
      return (consecutive ? 'L' : 'M') + x.toFixed(2) + ' ' + y.toFixed(2);
    }).join(' ');
    const ticks = [minY,(maxY + minY) / 2,maxY].map(value => `<line x1="50" x2="546" y1="${fmtY(value)}" y2="${fmtY(value)}"/><text x="40" y="${fmtY(value) + 4}" text-anchor="end">${number.format(value)}</text>`).join('');
    const points = pos.map(([x,y],i) => `<circle cx="${x}" cy="${y}" r="${pos.length > 35 ? 2 : 3.9}" fill="#27664e" stroke="#fff" stroke-width="1"><title>${esc(dateLabel(weights[i].date))}, ${number.format(values[i])} lb</title></circle>`).join('');
    const axisDate = new Date(first).getUTCFullYear() === new Date(end).getUTCFullYear() ? shortDate : fullDate;
    const axis = first === end ? `<text x="298" y="128" text-anchor="middle">${esc(fullDate.format(end))}</text>` :
      `<text x="53" y="128">${esc(axisDate.format(first))}</text><text text-anchor="end" x="545" y="128">${esc(axisDate.format(end))}</text>`;
    return `<div class="sl-chart-summary"><div><strong>${number.format(average)} <small>lb</small></strong><span>7-day average</span></div>
      <p>${week.length} of 7 days recorded<br>through ${esc(dateLabel(latest.date,true))}</p></div>
      <svg viewBox="0 0 562 135" role="img" aria-label="Body weight in pounds" aria-describedby="sl-weight-coverage" class="sl-weight-svg">
      <g class="sl-grid-lines">${ticks}</g><path d="${line}" fill="none" stroke="#27664e" stroke-width="2"/>${points}${axis}</svg>`;
  }

  function healthMeasures(wellness,api) {
    function latest(field) {
      return wellness.find(row => available(row[field]) && row[field] > 0);
    }
    const measures = [
      ['scale','Body weight','weightKg','lb',v => number.format(v * lbsPerKg)],
      ['heart','Resting heart rate','restingHR','bpm',v => integer.format(v)],
      ['activity','Heart rate variability','hrv','ms',v => number.format(v)],
      ['moon','Sleep duration','sleepMinutes','',v => api.duration(v)]
    ];
    return measures.map(([icon,label,key,unit,format]) => {
      const rec = latest(key);
      return metric(icon,label,rec ? format(rec[key]) : '—',rec ? unit : '',rec ? dateLabel(rec.date) : 'No measurement yet',api);
    }).join('');
  }

  function nutritionDetails(state) {
    const n = state.nutrition || {}, settings = state.settings || {};
    const goal = Object.hasOwn(n, 'weightGoalLb') ? n.weightGoalLb : settings.weightGoalLb;
    return { n, days: n.days || {}, goal, protein: n.proteinTargetG ?? settings.proteinTargetG ?? '' };
  }

  function nutritionSettings(state) {
    const {n,goal,protein} = nutritionDetails(state);
    return `<details class="sl-settings"><summary>Personal targets</summary><form class="sl-settings-form">
      <div class="sl-fields"><label>Rest-day budget <span>kcal</span><input name="base" type="number" step="1" min="1" max="25000" placeholder="Optional" value="${available(n.baseKcal) ? esc(n.baseKcal) : ''}"></label>
      <label>Goal weight <span>lb</span><input name="goal" type="number" min="1" max="2000" step="0.1" placeholder="Optional" value="${available(goal) ? esc(goal) : ''}"></label>
      <label>Protein target <span>g/day</span><input name="protein" type="text" maxlength="30" placeholder="Optional range" value="${esc(protein)}"></label></div>
      <label class="sl-check"><input name="add" type="checkbox"${n.includeActiveCalories === true ? ' checked' : ''}> Add recorded active exercise calories to my budget</label>
      <p class="sl-hint">Only entries with a separate active calorie value increase the daily estimate.</p><button class="button" type="submit">Save targets</button></form></details>`;
  }

  function publicTargets(state) {
    const {n,goal,protein} = nutritionDetails(state);
    const targets = [
      ['Rest-day budget', available(n.baseKcal) ? integer.format(n.baseKcal) + ' kcal' : ''],
      ['Goal weight', available(goal) ? number.format(goal) + ' lb' : ''],
      ['Protein target', protein ? esc(protein) + ' g/day' : '']
    ].filter(([,value]) => value);
    return targets.length ? '<details class="sl-settings"><summary>Personal targets</summary>' +
      targets.map(([label,value]) => '<div class="info-row"><span>' + label + '</span><strong>' + value + '</strong></div>').join('') + '</details>' : '';
  }

  function nutritionForm(state, api, date) {
    const {n,days,protein} = nutritionDetails(state);
    const entry = days[date] || {};
    const rides = (state.activities || []).filter(a => a.date === date);
    const active = sumKnown(rides, 'activeKcal');
    const hasBase = available(n.baseKcal) && n.baseKcal > 0, add = n.includeActiveCalories === true;
    const budget = hasBase ? n.baseKcal + (add ? active.total : 0) : null;
    const hasIntake = available(entry.intakeKcal);
    let foot = add && rides.length ? `${active.count} of ${rides.length} activities have active kcal recorded` : 'Your rest-day budget';
    if (add && active.count) foot = '+' + integer.format(active.total) + ' active kcal · ' + foot;
    const rest = hasBase && hasIntake ? budget - entry.intakeKcal : null;
    const summary = `<div class="sl-food-head"><label class="sl-date-label">Log date <input type="date" id="sl-food-date" aria-label="Food log date" value="${esc(date)}" max="${esc(api.today)}" required></label></div>
      <div class="sl-food-budget"><div><span>Estimated budget</span><strong>${hasBase ? integer.format(budget) + ' <small>kcal</small>' : '—'}</strong></div>
      <p>${hasBase ? esc(foot) : api.canEdit() ? 'Set a rest-day budget in Personal targets.' : 'No budget recorded.'}${rest !== null ? '<br>' + integer.format(Math.abs(rest)) + (rest >= 0 ? ' kcal remaining' : ' kcal above estimate') : ''}</p></div>`;
    if (!api.canEdit()) {
      return summary + (hasIntake || available(entry.proteinG) ?
        '<div class="info-row"><span>Food intake</span><strong>' + (hasIntake ? integer.format(entry.intakeKcal) + ' kcal' : '–') +
        '</strong></div><div class="info-row"><span>Protein</span><strong>' + (available(entry.proteinG) ? number.format(entry.proteinG) + ' g' : '–') + '</strong></div>'
        : '<p class="sl-hint">No food log for this day.</p>');
    }
    return summary + `<form class="sl-food-form"><div class="sl-fields"><label>Food intake <span>kcal</span><input name="kcal" aria-label="Food intake in kcal" type="number" min="0" max="100000" step="1" value="${hasIntake ? esc(entry.intakeKcal) : ''}" placeholder="Add intake"></label>
      <label>Protein <span>g</span><input name="protein" aria-label="Protein in grams" type="number" min="0" max="2000" step="0.1" placeholder="Optional" value="${available(entry.proteinG) ? esc(entry.proteinG) : ''}"></label></div>
      <div class="sl-food-actions"><button type="submit" class="button primary">Save food log</button>${protein ? '<span class="sl-hint">Protein target ' + esc(protein) + ' g/day</span>' : ''}</div></form>`;
  }

  function historyRows(rows, api) {
    if (!rows.length) return '<div class="sl-chart-empty"><b>No recovery records yet</b><p>Sync a supported wearable or import a health CSV.</p></div>';
    return `<div class="sl-scroll"><table class="sl-table"><thead><tr><th scope="col">Date</th><th scope="col">Weight</th><th scope="col">Resting HR</th><th scope="col">HRV</th><th scope="col">Sleep</th></tr></thead>
      <tbody>${rows.map(row => `<tr><td>${esc(dateLabel(row.date))}</td><td>${available(row.weightKg) && row.weightKg > 0 ? number.format(row.weightKg * lbsPerKg) + ' lb' : '—'}</td>
        <td>${available(row.restingHR) && row.restingHR > 0 ? integer.format(row.restingHR) + ' bpm' : '—'}</td><td>${available(row.hrv) && row.hrv > 0 ? number.format(row.hrv) + ' ms' : '—'}</td>
        <td>${available(row.sleepMinutes) ? esc(api.duration(row.sleepMinutes)) : '—'}</td></tr>`).join('')}</tbody></table></div>`;
  }

  function renderHealth(root,state,api) {
    const wellness = (api.reportWellness?.() || state.wellness || []).filter(row => Number.isFinite(dateValue(row.date)) &&
      (available(row.sleepMinutes) || [row.weightKg,row.restingHR,row.hrv].some(value => available(value) && value > 0)))
      .sort((a,b) => b.date.localeCompare(a.date));
    const weights = weightReadings(wellness);
    const {goal} = nutritionDetails(state);
    logDate = logDate && logDate <= api.today ? logDate : api.today;
    root.innerHTML = `<div class="sl-page"><div class="sl-kpis">${healthMeasures(wellness,api)}</div><div class="sl-health-grid">
      <section class="sl-box"><div class="sl-box-head"><div><h2>Weight trend</h2><p id="sl-weight-coverage" aria-live="polite"></p></div>
      <label class="sl-weight-range"><span class="sl-sr">Weight history date range</span><select id="sl-weight-period">${[['90','Last 90 days'],['365','Last 365 days'],['','All dates']].map(([value,label]) =>
        `<option value="${value}"${value === weightPeriod ? ' selected' : ''}>${label}</option>`).join('')}</select></label></div>
      <div class="sl-chart"></div>${available(goal) && goal > 0 ? '<p class="sl-chart-goal">' + api.icon('target') + ' Goal ' + number.format(goal) + ' lb</p>' : ''}</section>
      <section class="sl-box"><div class="sl-box-head"><div><h2>Daily nutrition</h2><p>Food intake and personal targets</p></div></div>
      <div class="sl-food" id="sl-food"></div>${api.canEdit() ? nutritionSettings(state) : publicTargets(state)}</section></div>
      <div data-health-trends></div>
      <section class="sl-box"><div class="sl-box-head"><div><h2>Measurement history</h2><p>${wellness.length} recorded ${wellness.length === 1 ? 'day' : 'days'}${wellness.length ? ' · ' + esc(recordedSpan(wellness.at(-1).date,wellness[0].date)) : ''}</p></div></div>
      ${historyRows(wellness, api)}</section></div>`;
    window.RideReports.healthTrends(root.querySelector('[data-health-trends]'),wellness,api);
    const picker = root.querySelector('#sl-weight-period');
    function drawWeight() {
      const shown = dateLimits(weights, weights.at(-1)?.date, weightPeriod);
      const count = shown.length === weights.length ? String(shown.length) : shown.length + ' of ' + weights.length;
      root.querySelector('#sl-weight-coverage').textContent = count + (weights.length === 1 ? ' weigh-in' : ' weigh-ins') +
        (shown.length ? ' · ' + recordedSpan(shown[0].date, shown.at(-1).date) : '');
      root.querySelector('.sl-chart').innerHTML = weightChart(shown, weightPeriod);
    }
    picker.onchange = () => { weightPeriod = picker.value; drawWeight(); };
    drawWeight();
    function editNutrition() {
      state.nutrition ||= {};
      state.nutrition.days ||= {};
      return state.nutrition;
    }
    function drawFood() {
      const food = root.querySelector('#sl-food');
      food.innerHTML = nutritionForm(state, api, logDate);
      const day = food.querySelector('#sl-food-date');
      day.onchange = () => {
        if (!day.checkValidity() || !day.value) return;
        logDate = day.value; drawFood();
      };
      const form = food.querySelector('form');
      if (!form) return;
      form.onsubmit = event => {
        event.preventDefault();
        if (!api.canEdit()) return;
        const inputs = event.currentTarget.elements, n = editNutrition();
        const entry = Object.assign({}, n.days[logDate]);
        if (inputs.kcal.value !== '') entry.intakeKcal = inputs.kcal.valueAsNumber;
        else delete entry.intakeKcal;
        if (inputs.protein.value !== '') entry.proteinG = inputs.protein.valueAsNumber;
        else delete entry.proteinG;
        if (Object.keys(entry).length) n.days[logDate] = entry;
        else delete n.days[logDate];
        const saved = api.save(); drawFood();
        if (saved !== false) api.notify('Food log updated for ' + dateLabel(logDate, true));
      };
    }
    const settings = root.querySelector('.sl-settings-form');
    if (settings) settings.onsubmit = event => {
      event.preventDefault();
      if (!api.canEdit()) return;
      const inputs = event.currentTarget.elements, n = editNutrition();
      n.baseKcal = inputs.base.value === '' ? null : inputs.base.valueAsNumber;
      n.weightGoalLb = inputs.goal.value === '' ? null : inputs.goal.valueAsNumber;
      n.proteinTargetG = inputs.protein.value.trim();
      n.includeActiveCalories = inputs.add.checked;
      const saved = api.save(); renderHealth(root,state,api);
      if (saved !== false) api.notify('Personal targets updated');
    };
    drawFood();
  }

  window.RideLogs = {
    render(view,root,state,api) {
      if (view === 'activities') renderActivities(root,state,api);
      else if (view === 'health') renderHealth(root,state,api);
    }
  };
})();
