/* Rider-selected town forecasts. Configuration is scoped to this rider and browser. */
(function (root,factory) {
  if (typeof module==="object" && module.exports) module.exports=factory();
  else root.RideCalendarWeather=factory();
})(globalThis,function () {
  "use strict";
  const esc=value=>String(value ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
  const finite=Number.isFinite;
  const statuses={0:"Clear",1:"Mostly clear",2:"Partly cloudy",3:"Overcast",45:"Fog",48:"Freezing fog",
    51:"Light drizzle",53:"Drizzle",55:"Heavy drizzle",56:"Freezing drizzle",57:"Freezing drizzle",
    61:"Light rain",63:"Rain",65:"Heavy rain",66:"Freezing rain",67:"Freezing rain",71:"Light snow",73:"Snow",75:"Heavy snow",
    77:"Snow grains",80:"Rain showers",81:"Rain showers",82:"Heavy showers",85:"Snow showers",86:"Heavy snow showers",
    95:"Thunderstorms",96:"Thunderstorms with hail",99:"Thunderstorms with hail"};
  const forecastFields=["weather_code","temperature_2m_min","temperature_2m_max","wind_speed_10m_max","wind_direction_10m_dominant"];
  let key="",town=null,cache=null,request=null,geosearch=null,view=null,settingsRoot=null;
  const validTown=t=>Boolean(t && typeof t.name==="string" && t.name.length && t.name.length<=180 &&
    finite(t.lat) && Math.abs(t.lat)<=90 && finite(t.lon) && Math.abs(t.lon)<=180 && ["us","metric"].includes(t.units));

  function clearRequests() {
    request?.abort();geosearch?.abort();request=null;geosearch=null;cache=null;
  }
  function setRider(scope) {
    const next=scope?"switchback-calendar-weather-"+scope:"";
    if (key===next) return;
    clearRequests();
    key=next;town=null;view=null;
    settingsRoot?.remove();settingsRoot=null;
    if (!key) return;
    try {
      const saved=JSON.parse(localStorage.getItem(key));
      if (validTown(saved)) town=saved;
    } catch { /* Storage can be disabled. Forecasts remain off until selected. */ }
  }
  function configure(chosen) {
    try {
      if (chosen) localStorage.setItem(key,JSON.stringify(chosen)); else localStorage.removeItem(key);
    } catch { return false; }
    clearRequests();town=chosen;return true;
  }
  async function json(url,controller) {
    const timeout=setTimeout(()=>controller.abort(),12000);
    try {
      const res=await fetch(url,{signal:controller.signal,credentials:"omit",referrerPolicy:"no-referrer"});
      if (!res.ok) throw Error();
      return await res.json();
    } finally {clearTimeout(timeout);}
  }
  function parseDays(data,units) {
    const d=data?.daily,days=new Map();
    if (!Array.isArray(d?.time)) return days;
    d.time.slice(0,16).forEach((date,i)=>{
      const [code,lo,hi,speed,angle]=forecastFields.map(field=>d[field]?.[i]);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !finite(lo) || !finite(hi)) return;
      const condition=statuses[code] || "Forecast",deg=units==="us"?"°F":"°C";
      const wind=finite(speed)?Math.round(speed)+(units==="us"?" mph":" km/h"):"";
      const direction=finite(angle)?["N","NE","E","SE","S","SW","W","NW"][Math.round((angle%360+360)%360/45)%8]:"";
      days.set(date,{condition,temp:Math.round(lo)+"–"+Math.round(hi)+deg,wind:wind+(wind && direction?" "+direction:"")});
    });
    return days;
  }
  function draw() {
    if (!view || !town) return;
    const {grid,start,end,selected}=view;
    grid.querySelectorAll(".forecast-day").forEach(el=>el.remove());
    // On phones the forecast belongs with the selected day below the dates.
    const sessions=grid.querySelector(".selected-sessions");
    let caption=grid.parentNode.querySelector(".forecast-credit");
    if (!caption) {
      caption=document.createElement("div");caption.className="forecast-credit";
      (sessions || grid).before(caption);
    } else if (sessions && caption.parentNode!==grid) sessions.before(caption);
    const source='<a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo</a>';
    if (!cache?.days) {
      caption.innerHTML='<span>'+esc(town.name)+' · '+(cache?.error?'Weather unavailable':'Loading forecast…')+'</span>'+
        (cache?.error?'<button type="button" class="button" data-weather-retry>Retry</button>':'')+source;
      const retry=caption.querySelector("[data-weather-retry]");
      if (retry) retry.onclick=()=>{cache=null;calendar(grid,view);};
      return;
    }
    let visible=0;
    for (const [date,day] of cache.days) {
      if (date<start || date>end) continue;
      const head=grid.querySelector('[data-date="'+date+'"] .day-head');
      if (!head) continue;
      const chip=document.createElement("small");chip.className="forecast-day";
      chip.dataset.temperature=day.temp;
      const wind=day.wind?" · Wind up to "+day.wind:"";
      chip.title=town.name+" · "+day.condition+" · "+day.temp+wind;
      chip.innerHTML='<span>'+esc(day.condition)+' · '+esc(day.temp)+'</span>'+(day.wind?'<span>Wind up to '+esc(day.wind)+'</span>':'');
      head.append(chip);visible++;
    }
    const active=cache.days.get(selected);
    caption.innerHTML='<span>'+esc(town.name)+(visible?' forecast':' · No forecast for this period')+'</span>'+source+
      (active?'<span class="forecast-selected">'+esc(selected+' · '+active.condition+' · '+active.temp+(active.wind?' · Wind up to '+active.wind:''))+'</span>':'');
  }
  function calendar(grid,range) {
    view={...range,grid};
    if (!town || range.end<range.today || range.start>window.RidePlanner.addDays(range.today,15)) {
      grid.parentNode.querySelector(".forecast-credit")?.remove();
      return;
    }
    if (cache && cache.today===range.today && Date.now()-cache.fetched<(cache.error?60000:1800000)) {draw();return;}
    if (request) {draw();return;}
    cache=null;
    const active=new AbortController(),configured=town,day=range.today;
    request=active;draw();
    const url=new URL("https://api.open-meteo.com/v1/forecast");
    url.search=new URLSearchParams({latitude:town.lat,longitude:town.lon,daily:forecastFields.join(","),
      forecast_days:16,timezone:"auto",temperature_unit:town.units==="us"?"fahrenheit":"celsius",
      wind_speed_unit:town.units==="us"?"mph":"kmh"}).toString();
    json(url,active).then(data=>{
      if (active!==request || configured!==town) return;
      const days=parseDays(data,configured.units);
      cache={today:day,fetched:Date.now(),days};
      if (!days.size) throw Error();
    }).catch(()=>{if (active===request) cache={error:true,today:day,fetched:Date.now()};}).finally(()=>{
      if (active!==request) return;
      request=null;
      if (view && town && view.end>=view.today && view.start<=window.RidePlanner.addDays(view.today,15)) draw();
    });
  }

  function settings(container) {
    if (!key || settingsRoot?.parentNode===container) return;
    settingsRoot=document.createElement("section");
    settingsRoot.className="sl-box workspace-card weather-settings";container.append(settingsRoot);
    function render() {
      const root=settingsRoot;
      root.innerHTML='<h2>Calendar weather</h2><p>'+(town?'Forecasts for <strong>'+esc(town.name)+'</strong> on this browser.':'Show a town’s forecast on upcoming calendar days.')+'</p>'+
        '<form data-weather-search><label class="field">Forecast town<input type="search" name="town" required minlength="2" maxlength="80" autocomplete="off" placeholder="City or town"></label>'+
        '<button type="submit" class="button">Find town</button></form>'+
        '<small>Searching sends the town name to Open-Meteo. Enabling forecasts uses the selected town’s coordinates.</small>'+
        '<div data-weather-results></div><p class="weather-status" role="status"></p>'+
        '<div class="weather-actions"><label class="field">Weather units<select data-weather-unit><option value="us">°F and mph</option><option value="metric">°C and km/h</option></select></label>'+
        (town?'<button type="button" class="button" data-weather-off>Turn off weather</button>':'')+'</div>'+
        '<small>Weather by <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo</a>. Locations by <a href="https://www.geonames.org/" target="_blank" rel="noopener noreferrer">GeoNames</a>.</small>';
      const units=root.querySelector("[data-weather-unit]"),status=root.querySelector(".weather-status"),results=root.querySelector("[data-weather-results]");
      units.value=town?.units || "us";
      units.onchange=()=>{
        if (town && !configure({...town,units:units.value})) {units.value=town.units;status.textContent="Unable to save weather units in this browser.";}
      };
      const off=root.querySelector("[data-weather-off]");
      if (off) off.onclick=()=>{
        if (!configure(null)) {status.textContent="Unable to remove this browser’s weather setting.";return;}
        render();root.querySelector('[name="town"]').focus();
      };
      root.querySelector("form").onsubmit=async event=>{
        event.preventDefault();
        const q=event.currentTarget.elements.town.value.trim();
        if (q.length<2) return;
        geosearch?.abort();
        const active=new AbortController();geosearch=active;
        results.replaceChildren();status.textContent="Finding matching towns…";
        const url=new URL("https://geocoding-api.open-meteo.com/v1/search");
        url.search=new URLSearchParams({name:q,count:8,language:"en",format:"json"}).toString();
        try {
          const data=await json(url,active);
          if (active!==geosearch) return;
          const choices=(data.results || []).filter(r=>!r.feature_code || r.feature_code.startsWith("PPL")).map(r=>({
            name:[r.name,r.admin1,r.country].filter(Boolean).join(", "),lat:r.latitude,lon:r.longitude,units:units.value
          })).filter(validTown);
          status.textContent=choices.length?"Choose a town to enable its forecast.":"No towns found. Try a nearby city.";
          if (!choices.length) return;
          results.innerHTML='<label class="field">Matching towns<select>'+choices.map((c,i)=>'<option value="'+i+'">'+esc(c.name)+'</option>').join("")+
            '</select></label><button type="button" class="button primary">Enable forecast</button>';
          const select=results.querySelector("select");select.focus();
          results.querySelector("button").onclick=()=>{
            if (!configure({...choices[Number(select.value)],units:units.value})) {status.textContent="Unable to save a forecast town in this browser.";return;}
            render();root.querySelector("[data-weather-off]").focus();
          };
        } catch {if (active===geosearch) status.textContent="Town search is unavailable. Try again.";}
      };
    }
    render();
  }
  return {setRider,calendar,settings,parseDays};
});
