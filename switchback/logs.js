/* Activity and health views. Data is supplied by the local planner or an import. */
(function () {
  'use strict';

  const perPage = 20;
  const lbsPerKg = 2.20462262185;
  const oneDay = 86400000;
  const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
  const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  const fullDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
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
      <strong>${esc(value)}${unit ? ` <small>${esc(unit)}</small>` : ''}</strong>${foot ? `<span class="sl-foot">${esc(foot)}</span>` : ''}</div>`;
  }

  function sumKnown(rows, field) {
    const known = rows.map(row => cellValue(row,field)).filter(available);
    return { count: known.length, total: known.reduce((total, value) => total + value, 0) };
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

  const listDefaults = {query:'', sport:'', period:'42', start:'', end:'', page:0, sort:'date', desc:true};
  const listFilters = {...listDefaults};
  const comparison = new Set();
  const providerRows = new Map();
  let pendingSummary = null;
  let currentActivity = '', suppliedActivity = null, generation = 0;
  const defaultColumns = ['date','minutes','km','avgHR','np','intensity','tss'];
  const visibleColumns = new Set(defaultColumns);

  function applyMetadata(rows, settings = {}) {
    const byId = new Map((settings.activityMetadata || []).map(item => [String(item.activityId),item]));
    if (!byId.size) return rows;
    return rows.map(row => {
      const item = [row.id,...(row.aliases || []),row.providerId].map(id => byId.get(String(id))).find(Boolean);
      if (!item) return row;
      const changes = {};
      for (const key of ['title','sport','subtype','gear','trainer','tags','description']) {
        if (Object.hasOwn(item,key)) changes[key] = item[key];
      }
      if (changes.sport) changes.activityType = changes.sport;
      return {...row,...changes};
    });
  }

  const columns = [
    ['date','Date'], ['minutes','Moving time'], ['km','Distance'], ['avgHR','Avg HR'], ['np','Norm. power'],
    ['intensity','Intensity'], ['tss','Load'], ['avgPower','Avg power'], ['kcal','Energy'], ['ascent','Ascent'],
    ['ftp','Ride FTP'], ['weightKg','Weight'], ['wPrime','W′'], ['source','Source']
  ];
  function cellValue(row,key) {
    if (key === 'intensity') {
      if (available(row.intensityFactor)) return row.intensityFactor;
      if (available(row.ifactor)) return row.ifactor;
      return available(row.np) && row.ftp > 0 ? row.np / row.ftp : null;
    }
    if (key === 'minutes' || key === 'speedMph') {
      const minutes=window.TrainingTotals.movingMinutes(row);
      if (key==='minutes') return minutes;
      if (available(row.speed)) return row.speed*3.6/1.609344;
      if (available(row.km) && minutes>0) return row.km*60/minutes/1.609344;
    }
    if (key === 'source') return sourceLabel(row);
    if (key === 'avgPower') return row.avgPower ?? row.avgWatts;
    return row[key];
  }
  function cellText(row,key,api) {
    const value = cellValue(row,key);
    if (key === 'date') return dateLabel(value,value?.slice(0,4) === api.today?.slice(0,4));
    if (key === 'source' || key === 'title') return value || '—';
    if (!available(value)) return '—';
    switch (key) {
      case 'minutes': return api.duration(value);
      case 'km': return number.format(value / 1.609344) + ' mi';
      case 'speedMph': return number.format(value)+' mph';
      case 'avgHR': return integer.format(value) + ' bpm';
      case 'np': case 'avgPower': case 'ftp': return integer.format(value) + ' W';
      case 'intensity': return integer.format(value * 100) + '%';
      case 'tss': return number.format(value) + (/estimat|reconstruct/i.test(row.tssSource || '') ? ' est.' : '');
      case 'kcal': return integer.format(value) + ' kcal';
      case 'ascent': return integer.format(value / .3048) + ' ft';
      case 'weightKg': return number.format(value * lbsPerKg) + ' lb';
      case 'wPrime': return number.format(value/1000) + ' kJ';
      default: return number.format(value);
    }
  }
  function activityType(row) { return row.activityType || row.sport || ''; }
  function activityIds(row) { return [row.id,...(row.aliases || []),row.providerId].filter(id => id != null).map(String); }
  function matchesId(row,id) { return activityIds(row).includes(String(id)); }
  function collected(state) {
    const rows = state.activities || [];
    const merged = window.RideTelemetry?.mergeActivities
      ? window.RideTelemetry.mergeActivities(rows,[...providerRows.values()].map(row=>window.RideAdaptive.inTimeZone(row))) : rows;
    return applyMetadata(merged,state.settings).map(row=>window.RideAdaptive.withPowerLoad(row,state.settings.ftp));
  }
  function inclusiveStart(through, days) {
    return new Date(dateValue(through) - (days - 1) * oneDay).toISOString().slice(0,10);
  }
  function dateRange(today) {
    if (listFilters.period === 'custom') return [listFilters.start,listFilters.end];
    return [listFilters.period ? inclusiveStart(today,Number(listFilters.period)) : '',today];
  }
  function fetchSummaries(api,start,end) {
    if (!api.activitySummaries || !start || !end || end < start || dateValue(end) - dateValue(start) >= 366 * oneDay) return Promise.resolve();
    // The account client caches successful responses. Share only the current
    // in-flight request here so failed loads are retryable on the next visit.
    const key = start + '/' + end + '/' + window.RidePlanner.clock.zone();
    if (pendingSummary?.key===key) return pendingSummary.promise;
    const promise = Promise.resolve().then(() => api.activitySummaries(start,end)).then(result => {
      if (pendingSummary?.promise!==promise) return;
      if (result?.status==='unconnected') providerRows.clear();
      if (result?.status==='ok' && Array.isArray(result.activities)) {
        for (const [id,row] of providerRows) {
          const {date}=window.RideAdaptive.inTimeZone(row);
          if (date>=start && date<=end) providerRows.delete(id);
        }
      }
      if (result?.status==='ok' || result?.status==='partial')
        for (const row of result.activities || []) providerRows.set(String(row.id),row);
      return result?.status;
    }).catch(() => 'unavailable').finally(()=>{
      if (pendingSummary?.promise===promise) pendingSummary=null;
    });
    pendingSummary={key,promise};
    return promise;
  }

  function filteredRows(rows,today) {
    const [start,end] = dateRange(today);
    const phrase = listFilters.query.trim().toLowerCase();
    const key = listFilters.sort;
    return rows.filter(row => (!start || row.date >= start) && (!end || row.date <= end) &&
      (!listFilters.sport || activityType(row) === listFilters.sport) &&
      (!phrase || [row.title,row.date,activityType(row),row.gear,row.tags,row.subtype,row.description,sourceLabel(row)]
        .some(value => String(value || '').toLowerCase().includes(phrase)))).sort((a,b) => {
      const left = cellValue(a,key), right = cellValue(b,key);
      if (left == null && right != null) return 1;
      if (right == null && left != null) return -1;
      const order = typeof left === 'number' && typeof right === 'number' ? left - right : String(left ?? '').localeCompare(String(right ?? ''));
      return (listFilters.desc ? -order : order) || String(b.startLocal || b.startTime || '').localeCompare(String(a.startLocal || a.startTime || '')) || String(a.id).localeCompare(String(b.id));
    });
  }
  function listedSelections(rows) {
    const selected = rows.filter(row => activityIds(row).some(id => comparison.has(id)));
    return selected.slice(0,4);
  }
  function setSelected(row, checked) {
    for (const id of activityIds(row)) comparison.delete(id);
    if (checked) comparison.add(String(row.id));
  }
  function sortHeader(key,label) {
    const active = listFilters.sort === key;
    return '<th scope="col"'+(active?' aria-sort="'+(listFilters.desc?'descending':'ascending')+'"':'')+'><button type="button" class="sl-sort" data-sort="'+esc(key)+'">'+esc(label)+(active?' <span aria-hidden="true">'+(listFilters.desc?'↓':'↑')+'</span>':'')+'</button></th>';
  }
  function downloadCsv(rows,keys,api) {
    const labels = Object.fromEntries(columns);
    const csvCell = value => {
      const text = String(value ?? '');
      return '"' + (/^[\s]*[=+@-]/.test(text) ? "'" : '') + text.replaceAll('"','""') + '"';
    };
    const lines = [['Activity','Type',...keys.map(k => labels[k])],
      ...rows.map(row => [row.title,activityType(row),...keys.map(k => k === 'date' ? row.date : cellText(row,k,api))])];
    const url = URL.createObjectURL(new Blob(['\ufeff'+lines.map(line=>line.map(csvCell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
    const anchor = document.createElement('a');
    anchor.href=url; anchor.download='switchback-activities.csv'; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url),1000);
  }
  function beginDetails(row, root, state, api) {
    suppliedActivity = row;
    currentActivity = String(row.id);
    if (api.openActivity) api.openActivity(currentActivity, row);
    else renderActivityWorkspace('activities',root,state,api);
  }
  function renderList(root,state,api) {
    root.innerHTML = `<div class="sl-page"><div class="sl-kpis" id="sl-log-kpis"></div>
      <section class="sl-box" id="activity-list" tabindex="-1"><div class="sl-box-head"><div><h2>Activity history</h2><p id="sl-count" aria-live="polite"></p></div>
      <div class="sl-list-actions"><button type="button" class="button" data-export>Export CSV</button></div></div>
      <div class="sl-toolbar"><label class="sl-search"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8" cy="8" r="5.3"/><path d="m12 12 4 4"/></svg>
      <input type="search" placeholder="Search activities or tags" aria-label="Search activities or tags" value="${esc(listFilters.query)}"></label>
      <label><span class="sl-sr">Activity type</span><select id="sl-sport"></select></label>
      <label><span class="sl-sr">Date range</span><select id="sl-period">${[['7','Last 7 days'],['42','Last 42 days'],['90','Last 90 days'],['365','Last year'],['','All synced history'],['custom','Custom dates']].map(([value,label]) =>
        `<option value="${value}"${value === listFilters.period ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
      <details class="sl-columns"><summary>Edit columns</summary><fieldset><legend class="sl-sr">Visible columns</legend>${columns.map(([key,label])=>`<label><input type="checkbox" value="${key}"${visibleColumns.has(key)?' checked':''}> ${esc(label)}</label>`).join('')}</fieldset></details></div>
      <div class="sl-date-fields"${listFilters.period !== 'custom'?' hidden':''}><label>From<input type="date" data-date="start" value="${esc(listFilters.start)}"></label><label>Through<input type="date" data-date="end" value="${esc(listFilters.end)}"></label></div>
      <p class="sl-coverage" role="status"></p><div class="sl-selection" hidden></div><div class="sl-scroll" tabindex="0" role="region" aria-label="Activity history"><table class="sl-table sl-history"><thead></thead><tbody></tbody></table></div><div class="sl-empty" hidden></div><div class="sl-pagination" hidden></div></section></div>`;
    const panel = root.firstElementChild;
    const search = panel.querySelector('input[type=search]');
    const sport = panel.querySelector('#sl-sport');
    const dates = panel.querySelector('.sl-date-fields');
    const providerStatus = panel.querySelector('.sl-coverage');
    let ticket = 0;
    function draw() {
      const rows=collected(state);
      const sports=[...new Set(rows.map(activityType).filter(Boolean))].sort((a,b)=>sportLabel(a).localeCompare(sportLabel(b)));
      sport.innerHTML='<option value="">All activity types</option>'+sports.map(value=>'<option value="'+esc(value)+'">'+esc(sportLabel(value))+'</option>').join('');
      sport.value=listFilters.sport;
      const filtered=filteredRows(rows,api.today), total=filtered.length;
      const time=sumKnown(filtered,'minutes'), distance=sumKnown(filtered,'km'), load=sumKnown(filtered,'tss');
      panel.querySelector('#sl-log-kpis').innerHTML =
        metric('bike','Activities',total,'','',api) +
        metric('clock','Total moving time',time.count ? api.duration(time.total) : '—','','',api) +
        metric('route','Total distance',distance.count ? number.format(distance.total / 1.609344) : '—',distance.count ? 'mi' : '','',api) +
        metric('layers','Total training load',load.count ? number.format(load.total) : '—',load.count ? 'TSS' : '',
          filtered.some(row=>/estimat|reconstruct/i.test(row.tssSource || '')) ? 'Includes estimated TSS' : '',api);
      const lastPage=Math.max(0,Math.ceil(total / perPage)-1);
      listFilters.page=Math.min(listFilters.page,lastPage);
      const offset=listFilters.page * perPage, list=filtered.slice(offset,offset+perPage);
      const keys=columns.filter(([key])=>visibleColumns.has(key));
      const selected=listedSelections(rows);
      panel.querySelector('#sl-count').textContent=total ? `Showing ${offset+1}–${offset+list.length} of ${total} ${total===1?'activity':'activities'}` : '0 activities';
      const selection=panel.querySelector('.sl-selection');
      selection.hidden=!selected.length;
      selection.innerHTML='<span>'+selected.length+' selected</span><button type="button" class="button" data-nav="compare">Compare activities</button><button type="button" class="sl-text-button" data-clear>Clear</button>';
      selection.querySelector('[data-clear]').onclick=()=>{comparison.clear(); draw();};
      const table=panel.querySelector('.sl-history');
      table.tHead.innerHTML='<tr><th scope="col"><span class="sl-sr">Select for comparison</span></th>'+sortHeader('title','Activity')+keys.map(([key,label])=>sortHeader(key,label)).join('')+'</tr>';
      table.tBodies[0].innerHTML=list.map((row,i)=>{
        const checked=selected.includes(row);
        return `<tr class="sl-record"><td><input type="checkbox" data-select-index="${i}" aria-label="Select ${esc(row.title)} for comparison"${checked?' checked':''}${!checked && selected.length === 4?' disabled':''}></td><td><button class="sl-record-button" type="button" data-open-index="${i}"><span class="sl-type-icon">${api.icon(window.RidePerformance?.isCycling(row)?'bike':'activity')}</span><span><b>${esc(row.title || 'Activity')}</b><small>${esc([sportLabel(activityType(row)),row.subtype].filter(Boolean).join(' · '))}</small></span></button></td>${keys.map(([key])=>'<td>'+esc(cellText(row,key,api))+'</td>').join('')}</tr>`;
      }).join('');
      table.querySelectorAll('[data-sort]').forEach(button=>button.onclick=()=>{
        listFilters.desc = listFilters.sort === button.dataset.sort ? !listFilters.desc : !['title','source'].includes(button.dataset.sort);
        listFilters.sort=button.dataset.sort; listFilters.page=0; draw();
        table.querySelector('[data-sort="'+listFilters.sort+'"]')?.focus({preventScroll:true});
      });
      table.querySelectorAll('[data-select-index]').forEach(input=>input.onchange=()=>{
        setSelected(list[Number(input.dataset.selectIndex)],input.checked); draw();
        table.querySelector('[data-select-index="'+input.dataset.selectIndex+'"]')?.focus({preventScroll:true});
      });
      table.querySelectorAll('[data-open-index]').forEach(button=>button.onclick=()=>beginDetails(list[Number(button.dataset.openIndex)],root,state,api));
      panel.querySelector('.sl-scroll').hidden=!total;
      const empty=panel.querySelector('.sl-empty');
      empty.hidden=Boolean(total);
      empty.innerHTML=rows.length ? '<b>No matching activities</b><p>Choose another date range or clear your filters.</p><button class="button" type="button">Clear filters</button>' :
        '<b>No activities yet</b><p>Connect an activity provider in Settings or import a recording.</p>';
      if (empty.querySelector('button')) empty.querySelector('button').onclick=()=>{Object.assign(listFilters,listDefaults,{period:''});renderList(root,state,api);};
      const pager=panel.querySelector('.sl-pagination');
      pager.hidden=!lastPage;
      if(lastPage){
        pager.innerHTML=`<button class="button"${!listFilters.page?' disabled':''}>Previous</button><span>Page ${listFilters.page+1} of ${lastPage+1}</span><button class="button"${listFilters.page===lastPage?' disabled':''}>Next</button>`;
        pager.firstElementChild.onclick=()=>{listFilters.page--;draw();};
        pager.lastElementChild.onclick=()=>{listFilters.page++;draw();};
      }
      const download=panel.querySelector('[data-export]'); download.disabled=!total; download.onclick=()=>downloadCsv(filtered,keys.map(([key])=>key),api);
    }
    function refreshRange() {
      const revision=++ticket;
      draw();
      const [start,end]=dateRange(api.today);
      const valid=Boolean(end && (start || listFilters.period !== 'custom') && (!start || start <= end));
      if (!valid) { providerStatus.textContent='Choose a start and end date in chronological order.'; return; }
      if (start && dateValue(end)-dateValue(start)>=366*oneDay) {providerStatus.textContent='Showing synced history. Choose up to 366 days to include additional Intervals.icu activities.';return;}
      providerStatus.textContent='';
      if (!api.activitySummaries) return;
      fetchSummaries(api,start || inclusiveStart(end,365),end).then(status=>{
        if (revision!==ticket || !panel.isConnected) return;
        if (status==='unavailable' || status==='error') providerStatus.textContent='Intervals.icu is unavailable. Showing saved and previously loaded activities.';
        else if (status==='partial') providerStatus.textContent='Some Intervals.icu activities could not be loaded. Totals use available recordings.';
        else if (!start && providerRows.size) providerStatus.textContent='Includes synced history and the last year from Intervals.icu. Use custom dates for older Intervals.icu rides.';
        draw();
      });
    }
    search.oninput=()=>{listFilters.query=search.value;listFilters.page=0;draw();};
    sport.onchange=()=>{listFilters.sport=sport.value;listFilters.page=0;draw();};
    panel.querySelector('#sl-period').onchange=event=>{
      listFilters.period=event.target.value; listFilters.page=0;
      dates.hidden=listFilters.period !== 'custom';
      if (!dates.hidden && !listFilters.start) {
        listFilters.start=inclusiveStart(api.today,42);listFilters.end=api.today;
        dates.querySelector('[data-date=start]').value=listFilters.start;
        dates.querySelector('[data-date=end]').value=listFilters.end;
      }
      refreshRange();
    };
    dates.querySelectorAll('input').forEach(input=>input.onchange=()=>{
      listFilters[input.dataset.date]=input.value; listFilters.page=0;refreshRange();
    });
    const columnPicker=panel.querySelector('.sl-columns');
    const columnTrigger=columnPicker.querySelector('summary');
    panel.addEventListener('click',event=>{
      if (columnPicker.open && !columnPicker.contains(event.target)) columnPicker.open=false;
    });
    columnPicker.addEventListener('keydown',event=>{
      if (event.key!=='Escape' || !columnPicker.open) return;
      event.preventDefault();
      event.stopPropagation();
      columnPicker.open=false;
      columnTrigger.focus();
    });
    columnPicker.querySelectorAll('input').forEach(input=>input.onchange=()=>{
      if(input.checked) visibleColumns.add(input.value); else visibleColumns.delete(input.value);
      draw();
    });
    refreshRange();
  }
  function editActivity(row,state,api,onSaved) {
    if (!api.canEdit() || !api.saveActivityMetadata) return;
    const fields=[
      ['title','Activity name',160],['sport','Activity type',64],['subtype','Subtype',64],
      ['gear','Gear',100],['tags','Tags',240],['description','Description',2000]
    ];
    const tags=Array.isArray(row.tags) ? row.tags.join(', ') : row.tags || '';
    const defaults={title:row.title || 'Activity',sport:activityType(row) || 'cycling',subtype:row.subtype || '',gear:row.gear || '',tags,
      description:row.description || '',trainer:row.trainer ?? /virtual|indoor|trainer/i.test(activityType(row))};
    const hasEdits=(state.settings?.activityMetadata || []).some(item=>matchesId(row,item.activityId));
    api.modal(api.modalHead('Activity log','Edit activity')+'<form id="sl-edit-form" class="dialog-body"><div class="sl-editor">'+
      fields.map(([key,label,max])=>{
        const value=esc(defaults[key]);
        const control=key==='description' ? '<textarea name="description" rows="3" maxlength="2000">'+value+'</textarea>' :
          '<input name="'+key+'" maxlength="'+max+'"'+(['title','sport'].includes(key)?' required':'')+' value="'+value+'"'+(['sport','subtype','gear'].includes(key)?' list="sl-edit-'+key+'"':'')+'>';
        return '<label class="field">'+label+control+'</label>';
      }).join('')+'<label class="sl-check"><input type="checkbox" name="trainer"'+(defaults.trainer?' checked':'')+'> On a trainer</label></div>'+
      Object.entries({sport:['cycling','virtual ride','mountain biking','gravel cycling','road cycling','running','walking','swimming','strength training',...state.activities.map(activityType)],subtype:['Race','Workout','Recovery','Commute','Group ride','Long ride'],gear:state.activities.map(a=>a.gear)}).map(([key,items])=>'<datalist id="sl-edit-'+key+'">'+[...new Set(items.filter(Boolean))].map(value=>'<option value="'+esc(value)+'"></option>').join('')+'</datalist>').join('')+
      '<p class="muted">Saves these details in Switchback. Separate tags with commas.</p><div class="dialog-actions">'+(hasEdits?'<button type="button" class="button" data-reset-metadata>Restore imported details</button>':'')+'<button type="button" data-close class="button">Cancel</button><button type="submit" class="button primary">Save changes</button></div></form>');
    const form=document.getElementById('sl-edit-form');
    const restore=form.querySelector('[data-reset-metadata]');
    if (restore) restore.onclick=()=>{
      if (!api.canEdit() || api.saveActivityMetadata(String(row.id),{})===false) return;
      api.close();onSaved();api.notify('Imported activity details restored.');
    };
    form.onsubmit=event=>{
      event.preventDefault();
      if (!api.canEdit() || !form.reportValidity()) return;
      const patch={};
      for (const [key] of fields) {
        const value=form.elements[key].value.trim();
        if (!value && ['title','sport'].includes(key)) {
          form.elements[key].setCustomValidity('Enter an activity '+(key==='sport'?'type.':'name.'));
          form.elements[key].reportValidity();form.elements[key].setCustomValidity(''); return;
        }
        if (value!==defaults[key]) patch[key]=value;
      }
      if (defaults.trainer !== form.elements.trainer.checked) patch.trainer=form.elements.trainer.checked;
      if (!Object.keys(patch).length) {api.close();return;}
      if (api.saveActivityMetadata(String(row.id),patch)===false) return;
      api.close();onSaved();api.notify('Activity details saved.');
    };
  }

  function detailRequest(row,api) {
    const embedded=row.detail || (row.streams ? {streams:row.streams,intervals:row.intervals || []} : null);
    if (embedded?.streams?.time?.length || !api.activityDetail) return Promise.resolve(embedded);
    return Promise.resolve().then(()=>api.activityDetail(row)).then(detail=>detail || embedded)
      .catch(()=>embedded || {status:'unavailable'});
  }
  function detailPage(root,state,api,row) {
    const garmin=api.garminFor?.(row);
    const title=esc(row.title || 'Activity');
    const highlights=activity=>[['Moving time','minutes'],['Distance','km'],['Average speed','speedMph'],['Average power','avgPower'],['Normalized power','np'],['Average HR','avgHR'],['Intensity','intensity'],['Training load','tss'],['Elevation gain','ascent']]
      .filter(([,key])=>cellText(activity,key,api)!=='—')
      .map(([label,key])=>'<div><dt>'+label+'</dt><dd>'+esc(cellText(activity,key,api))+'</dd></div>').join('');
    root.innerHTML=`<div class="sl-page"><div class="sl-detail-back"><button type="button" class="button" data-back-list>Back to activities</button></div>
      <section class="sl-box"><div class="sl-box-head"><div><h2 tabindex="-1">${title}</h2><p>${esc([dateLabel(row.date),sportLabel(activityType(row)),row.subtype].filter(Boolean).join(' · '))}</p></div>
      <div class="sl-list-actions">${api.reviewableRide?.(row)?'<button type="button" class="button" data-activity="'+esc(row.id)+'">Review effort</button>':''}
      ${api.canEdit() && api.saveActivityMetadata?'<button type="button" class="button" data-edit>Edit activity</button>':''}
      ${garmin?(garmin.loaded?'<span class="sl-foot">Garmin details loaded</span>':'<button type="button" class="button" data-garmin-ride>Load Garmin details</button>'):''}
      ${api.importRecording?'<label class="button sl-file">Import recording<input aria-label="Import FIT, TCX or GPX recording" type="file" accept=".fit,.tcx,.gpx"></label>':''}</div></div>
      <dl class="sl-detail-list sl-metadata rt-highlights">${highlights(row)}</dl>
      <details class="rt-extra"><summary>Activity details</summary>
      <dl class="sl-detail-list sl-metadata">${[['Energy','kcal'],['FTP','ftp'],['Weight','weightKg'],['W′','wPrime'],['Source','source']].filter(([,k])=>cellText(row,k,api)!=='—').map(([label,k])=>'<div><dt>'+esc(label)+'</dt><dd>'+esc(cellText(row,k,api))+'</dd></div>').join('')}
      ${[['Stress source',row.tssSource],['Gear',row.gear],['Trainer',typeof row.trainer==='boolean' ? (row.trainer?'Yes':'No'):''],['Tags',Array.isArray(row.tags)?row.tags.join(', '):row.tags]].filter(([,v])=>v).map(([label,v])=>'<div><dt>'+label+'</dt><dd>'+esc(v)+'</dd></div>').join('')}</dl>
      ${row.description?'<p class="sl-description">'+esc(row.description)+'</p>':''}</details></section>
      <div class="sl-trace-status" role="status"></div><div data-ride-analysis></div></div>`;
    root.querySelector('[data-edit]')?.addEventListener('click',()=>editActivity(row,state,api,()=>api.render()));
    const garminButton=root.querySelector('[data-garmin-ride]');
    if (garminButton) garminButton.onclick=async()=>{
      garminButton.disabled=true;
      garminButton.textContent='Loading Garmin…';
      let result;
      try {result=await api.requestGarminRide(row);} catch {result='unavailable';}
      if (!garminButton.isConnected) return;
      if (result==='ok') {
        api.render();
        api.notify('Garmin details loaded for this tab.');
        return;
      }
      garminButton.disabled=false;
      garminButton.textContent='Load Garmin details';
      const messages={rate_limited:'Garmin is limiting requests. Try again later.',unconnected:'Connect Garmin in Settings first.',unmatched:'This recording could not be matched to your Garmin archive.'};
      api.notify(messages[result]||'Garmin details are unavailable. Your saved ride is unchanged.',true);
    };
    const fileInput=root.querySelector('.sl-file input');
    if (fileInput) fileInput.onchange=async ()=>{
      const file=fileInput.files[0]; if (!file) return;
      const epoch=generation;
      const message=root.querySelector('.sl-trace-status');
      fileInput.disabled=true;message.textContent='Reading recording…';
      try {
        await api.importRecording(row,file);
        if (epoch===generation && fileInput.isConnected) {
          api.render();
          api.notify('Recording available in this tab.');
        }
      } catch(error) {
        if (epoch===generation && fileInput.isConnected) {
          message.textContent=String(error.message || 'This recording could not be read.');
          fileInput.value=''; fileInput.disabled=false;
        }
      }
    };
    root.querySelector('[data-back-list]').onclick=()=>{
      currentActivity='';suppliedActivity=null;renderList(root,state,api);root.querySelector('#activity-list')?.focus();
    };
    const target=root.querySelector('[data-ride-analysis]');
    const status=root.querySelector('.sl-trace-status');
    const weights=(api.reportWellness?.() || state.wellness || []).filter(w=>w.date<=row.date && dateValue(row.date)-dateValue(w.date)<=30*oneDay && w.weightKg>0).sort((a,b)=>b.date.localeCompare(a.date));
    const context={activities:collected(state),ftp:row.ftp || state.settings?.ftp,weightKg:row.weightKg || weights[0]?.weightKg,
      openActivity:id=>api.openActivity?.(id),wellness:api.reportWellness?.() || state.wellness || []};
    status.textContent='Loading recording details…';
    const epoch=generation;
    Promise.all([detailRequest(row,api),fetchSummaries(api,inclusiveStart(row.date,42),row.date)]).then(([detail])=>{
      if (epoch!==generation || !target.isConnected) return;
      status.textContent=detail?.status==='unavailable'?'Recording details are temporarily unavailable.':
        detail?.status==='partial'?'Some recording details could not be loaded. Showing available readings.':'';
      context.activities=collected(state);
      const updated=context.activities.find(a=>matchesId(a,row.id)) || row;
      const metrics=root.querySelector('.rt-highlights');
      metrics.innerHTML=highlights({...detail,...updated});
      if (/^[1-9]\d{0,18}$/.test(String(detail?.stravaId))) {
        const link=document.createElement('a');
        link.href='https://www.strava.com/activities/'+detail.stravaId;
        link.target='_blank';link.rel='noopener noreferrer';link.textContent='View on Strava ↗';
        root.querySelector('.sl-list-actions').append(link);
      }
      window.RideAnalysis?.render(target,updated,{...context,detail});
    });
  }
  function comparePage(root,state,api) {
    root.innerHTML=`<div class="sl-page"><section class="sl-box"><div class="sl-box-head"><div><h2>Compare activities</h2><p>Choose up to four recordings to compare their metrics and sensor traces.</p></div></div>
      <div class="sl-compare-controls"><label class="field">Add an activity<select aria-label="Add an activity"></select></label><a href="#activities" data-nav="activities" class="button">Browse activity list</a></div>
      <div class="sl-chosen"></div><div class="sl-comparison-summary"></div></section><div data-compare-analysis></div></div>`;
    const shell=root.firstElementChild;
    const picker=shell.querySelector('select');
    const traces=shell.querySelector('[data-compare-analysis]');
    let drawId=0, graphKey='tss';
    function draw() {
      const ticket=++drawId;
      const rows=collected(state).slice().sort((a,b)=>String(b.date).localeCompare(String(a.date)));
      const chosen=listedSelections(rows);
      picker.innerHTML='<option value="">'+(chosen.length===4?'Four activities selected':'Choose a recording…')+'</option>'+
        rows.filter(row=>!chosen.includes(row)).map(row=>'<option value="'+esc(row.id)+'">'+esc(dateLabel(row.date)+' · '+row.title)+'</option>').join('');
      picker.disabled=chosen.length>=4 || !rows.length;
      picker.onchange=()=>{const added=rows.find(row=>String(row.id)===picker.value);if(added && chosen.length<4){setSelected(added,true);draw();}};
      const chips=shell.querySelector('.sl-chosen');
      chips.innerHTML=chosen.map((row,i)=>'<button type="button" data-remove="'+i+'" aria-label="Remove '+esc(row.title)+' from comparison">'+esc(row.title)+' <span aria-hidden="true">×</span></button>').join('');
      chips.querySelectorAll('[data-remove]').forEach(button=>button.onclick=()=>{setSelected(chosen[Number(button.dataset.remove)],false);draw();picker.focus();});
      const summary=shell.querySelector('.sl-comparison-summary');
      traces.replaceChildren();
      if(!chosen.length) {
        summary.innerHTML='<div class="sl-empty"><b>Choose your first activity</b><p>Select it above or check recordings in the activity list.</p></div>';
        return;
      }
      const keys=['date','minutes','km','avgPower','np','avgHR','intensity','tss','ascent','kcal'];
      summary.innerHTML='<div class="sl-scroll" tabindex="0" role="region" aria-label="Ride comparison"><table class="sl-table sl-compare-table"><thead><tr><th scope="col">Metric</th>'+chosen.map((row,i)=>'<th scope="col"><button type="button" class="sl-text-button" data-compare-open="'+i+'">'+esc(row.title)+'</button></th>').join('')+'</tr></thead><tbody>'+
        keys.filter(key=>chosen.some(row=>cellText(row,key,api)!=='—')).map(key=>'<tr><th scope="row">'+esc(columns.find(([k])=>k===key)[1])+'</th>'+chosen.map(row=>'<td>'+esc(cellText(row,key,api))+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
      const graphKeys=keys.filter(key=>key!=='date' && chosen.some(row=>available(cellValue(row,key))));
      if (graphKeys.length) {
        if (!graphKeys.includes(graphKey)) graphKey=graphKeys[0];
        const graph=document.createElement('section');
        graph.className='sl-compare-graph';
        graph.innerHTML='<label class="field">Compare by<select aria-label="Comparison metric">'+graphKeys.map(key=>'<option value="'+key+'"'+(key===graphKey?' selected':'')+'>'+esc(columns.find(([k])=>k===key)[1])+'</option>').join('')+'</select></label><div data-bars></div>';
        summary.prepend(graph);
        const drawBars=()=>{
          const max=Math.max(1,...chosen.map(row=>cellValue(row,graphKey)||0));
          graph.querySelector('[data-bars]').innerHTML=chosen.map(row=>{
            const value=cellValue(row,graphKey);
            return '<div class="sl-compare-bar"><span>'+esc(row.title)+'</span><div aria-hidden="true"><i style="width:'+(available(value)?(100*value/max).toFixed(2):0)+'%"></i></div><b>'+esc(cellText(row,graphKey,api))+'</b></div>';
          }).join('');
        };
        graph.querySelector('select').onchange=event=>{graphKey=event.target.value;drawBars();};
        drawBars();
      }
      summary.querySelectorAll('[data-compare-open]').forEach(button=>button.onclick=()=>beginDetails(chosen[Number(button.dataset.compareOpen)],root,state,api));
      traces.innerHTML='<p class="sl-trace-status" role="status">Loading recording traces…</p>';
      const epoch=generation;
      Promise.all(chosen.map(row=>detailRequest(row,api))).then(details=>{
        if (ticket!==drawId || epoch!==generation || !shell.isConnected) return;
        window.RideAnalysis?.renderCompare(traces,chosen,details);
      });
    }
    draw();
    fetchSummaries(api,inclusiveStart(api.today,42),api.today).then(()=>{if(shell.isConnected) draw();});
  }
  function renderActivityWorkspace(view,root,state,api) {
    if (view==='totals' || view==='best-efforts') {
      const render=view==='totals' ? window.TrainingTotals?.renderTotals : window.TrainingTotals?.renderEfforts;
      render?.(root,state,api);return;
    }
    if (view==='compare') {comparePage(root,state,api);return;}
    if (currentActivity) {
      const rows=collected(state);
      const row=rows.find(row=>matchesId(row,currentActivity)) || (suppliedActivity && matchesId(suppliedActivity,currentActivity) && applyMetadata([suppliedActivity],state.settings)[0]);
      if (row) {detailPage(root,state,api,row);return;}
    }
    renderList(root,state,api);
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
    const samples = pos.map(([x,y],i)=>({x,y,label:dateLabel(weights[i].date,true)+" · "+number.format(values[i])+" lb"}));
    const points = pos.map(([x,y],i) => `<circle cx="${x}" cy="${y}" r="${pos.length > 35 ? 2 : 3.9}" fill="#27664e" stroke="#fff" stroke-width="1"></circle>`).join('');
    const axisDate = new Date(first).getUTCFullYear() === new Date(end).getUTCFullYear() ? shortDate : fullDate;
    const axis = first === end ? `<text x="298" y="128" text-anchor="middle">${esc(fullDate.format(end))}</text>` :
      `<text x="53" y="128">${esc(axisDate.format(first))}</text><text text-anchor="end" x="545" y="128">${esc(axisDate.format(end))}</text>`;
    return `<div class="sl-chart-summary"><div><strong>${number.format(average)} <small>lb</small></strong><span>7-day average</span></div>
      <p>${week.length} of 7 days recorded<br>through ${esc(dateLabel(latest.date,true))}</p></div>
      <svg viewBox="0 0 562 135" role="img" aria-label="Body weight in pounds" aria-describedby="sl-weight-coverage" class="sl-weight-svg" data-inspect data-points="${esc(JSON.stringify(samples))}" data-top="19" data-bottom="104">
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

  function weightGoalControl(goal, canEdit) {
    const set = available(goal) && goal > 0;
    const label = set ? 'Weight goal · ' + number.format(goal) + ' lb' : 'Set a weight goal';
    if (!canEdit) return set ? '<p class="sl-weight-goal">' + label + '</p>' : '';
    return `<details class="sl-weight-goal"><summary>${label}</summary>
      <form><label>Goal weight (lb) <input name="goal" type="number" min="1" max="2000" step="0.1" value="${set ? esc(goal) : ''}" placeholder="Optional"></label>
      <button class="button" type="submit">Save weight goal</button></form></details>`;
  }

  function historyRows(rows, api) {
    if (!rows.length) return '<div class="sl-chart-empty"><b>No weight, resting heart rate, HRV or sleep duration recorded</b><p>Sync a supported wearable or import a health CSV.</p></div>';
    return `<div class="sl-scroll" tabindex="0" role="region" aria-label="Measurement history"><table class="sl-table"><thead><tr><th scope="col">Date</th><th scope="col">Weight</th><th scope="col">Resting HR</th><th scope="col">HRV</th><th scope="col">Sleep</th></tr></thead>
      <tbody>${rows.map(row => `<tr><td>${esc(dateLabel(row.date))}</td><td>${available(row.weightKg) && row.weightKg > 0 ? number.format(row.weightKg * lbsPerKg) + ' lb' : '—'}</td>
        <td>${available(row.restingHR) && row.restingHR > 0 ? integer.format(row.restingHR) + ' bpm' : '—'}</td><td>${available(row.hrv) && row.hrv > 0 ? number.format(row.hrv) + ' ms' : '—'}</td>
        <td>${available(row.sleepMinutes) ? esc(api.duration(row.sleepMinutes)) : '—'}</td></tr>`).join('')}</tbody></table></div>`;
  }

  function renderHealth(root,state,api) {
    const readings = api.reportWellness?.() || state.wellness || [];
    const wellness = readings.filter(row => Number.isFinite(dateValue(row.date)) &&
      (available(row.sleepMinutes) || [row.weightKg,row.restingHR,row.hrv].some(value => available(value) && value > 0)))
      .sort((a,b) => b.date.localeCompare(a.date));
    const weights = weightReadings(wellness);
    // Early boards kept this measurement target with their food log.
    const targets = Object.hasOwn(state.nutrition || {}, 'weightGoalLb') ? state.nutrition : state.settings;
    const goal = targets?.weightGoalLb;
    root.innerHTML = `<div class="sl-page"><div class="sl-kpis">${healthMeasures(wellness,api)}</div>
      <section class="sl-box sl-recovery" data-sl-recovery hidden></section>
      <section class="sl-box"><div class="sl-box-head"><div><h2>Weight trend</h2><p id="sl-weight-coverage" aria-live="polite"></p></div>
      <label class="sl-weight-range"><span class="sl-sr">Weight history date range</span><select id="sl-weight-period">${[['90','Last 90 days'],['365','Last 365 days'],['','All dates']].map(([value,label]) =>
        `<option value="${value}"${value === weightPeriod ? ' selected' : ''}>${label}</option>`).join('')}</select></label></div>
      <div class="sl-chart" data-weight-chart></div>${weightGoalControl(goal,api.canEdit())}</section>
      <div data-health-trends></div>
      <section class="sl-box"><div class="sl-box-head"><div><h2>Measurement history</h2><p>${wellness.length} recorded ${wellness.length === 1 ? 'day' : 'days'}${wellness.length ? ' · ' + esc(recordedSpan(wellness.at(-1).date,wellness[0].date)) : ''}</p></div></div>
      ${historyRows(wellness, api)}</section></div>`;
    window.RideRecovery?.render(root.querySelector('[data-sl-recovery]'), readings, api.today,
      () => collected({...state,activities:api.reportActivities?.() || state.activities}), (start,end) => fetchSummaries(api,start,end));
    window.RideReports.healthTrends(root.querySelector('[data-health-trends]'),wellness,api);
    const picker = root.querySelector('#sl-weight-period');
    function drawWeight() {
      const shown = dateLimits(weights, weights.at(-1)?.date, weightPeriod);
      const count = shown.length === weights.length ? String(shown.length) : shown.length + ' of ' + weights.length;
      root.querySelector('#sl-weight-coverage').textContent = count + (weights.length === 1 ? ' weigh-in' : ' weigh-ins') +
        (shown.length ? ' · ' + recordedSpan(shown[0].date, shown.at(-1).date) : '');
      const chart = root.querySelector('[data-weight-chart]');
      chart.innerHTML = weightChart(shown, weightPeriod);
      window.SwitchbackCharts?.bind(chart);
    }
    picker.onchange = () => { weightPeriod = picker.value; drawWeight(); };
    drawWeight();
    const form = root.querySelector('.sl-weight-goal form');
    if (form) form.onsubmit = event => {
      event.preventDefault();
      if (!api.canEdit() || !form.reportValidity()) return;
      const value = form.elements.goal;
      const destination = targets || (state.settings = {});
      const hadGoal = Object.hasOwn(destination,'weightGoalLb');
      destination.weightGoalLb = value.value === '' ? null : value.valueAsNumber;
      if (api.save() === false) {
        if (hadGoal) destination.weightGoalLb = goal;
        else delete destination.weightGoalLb;
        return;
      }
      renderHealth(root,state,api);
      api.notify('Weight goal updated.');
    };
  }

  function clearProviderData() {
    generation++;
    currentActivity=''; suppliedActivity=null;
    comparison.clear(); providerRows.clear(); pendingSummary=null;
  }
  window.RideLogs = {
    applyMetadata,
    clearProviderData,
    showList(range) {
      currentActivity=''; suppliedActivity=null;
      if (range) Object.assign(listFilters,{period:'custom',start:range.start,end:range.end,page:0});
    },
    openActivity(id,row) {
      currentActivity = String(id);
      if (row) suppliedActivity=row;
      else if (suppliedActivity && !matchesId(suppliedActivity,id)) suppliedActivity=null;
    },
    reset() {
      clearProviderData();
      Object.assign(listFilters,listDefaults);
      visibleColumns.clear();defaultColumns.forEach(key=>visibleColumns.add(key));
    },
    render(view,root,state,api) {
      if (view === 'health') renderHealth(root,state,api);
      else renderActivityWorkspace(view,root,state,api);
    }
  };
})();
