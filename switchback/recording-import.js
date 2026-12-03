/* Inspect a rider-selected recording in this tab. XML is parsed without resolving external resources. */
(function(root) {
  "use strict";
  const children=(node,name)=>Array.from(node?.getElementsByTagNameNS("*",name) || []);
  const first=(node,name)=>node?.getElementsByTagNameNS("*",name)[0];
  const value=(node,name)=>first(node,name)?.textContent?.trim();
  function number(value,min,max) {
    if (value==null || String(value).trim()==="") return null;
    const n=Number(value);
    return Number.isFinite(n) && n>=min && n<=max ? n : null;
  }
  function xmlNumber(node,name,min,max) {return number(value(node,name),min,max);}
  function meters(a,b) {
    const rad=Math.PI/180, dlat=(a[0]-b[0])*rad, dlon=(a[1]-b[1])*rad;
    const h=Math.sin(dlat/2)**2+Math.cos(a[0]*rad)*Math.cos(b[0]*rad)*Math.sin(dlon/2)**2;
    return 12742000*Math.asin(Math.sqrt(Math.min(1,h)));
  }
  function parse(text,activity) {
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error("Use a TCX or GPX recording without an external document declaration.");
    const xml=new DOMParser().parseFromString(text,"application/xml");
    const type=xml.documentElement.localName,tcx=type==="TrainingCenterDatabase";
    if (first(xml,"parsererror") || (!tcx && type!=="gpx")) throw new Error("Choose a valid TCX or GPX recording.");
    const sessions=children(xml,tcx?"Activity":"trk");
    if (sessions.length!==1) throw new Error("Choose a file containing one recorded activity with timestamps.");
    const points=children(sessions[0],tcx?"Trackpoint":"trkpt");
    if (points.length>250000) throw new Error("This recording is too large to analyze in a browser tab.");
    const streams={time:[],watts:[],heartrate:[],cadence:[],altitude:[],latlng:[],distance:[],temp:[],velocity_smooth:[]};
    let start=null,lastTime=null,lastPosition=null,lastSegment=null,distance=0;
    for (const p of points) {
      const stamp=Date.parse(value(p,tcx?"Time":"time")||"");
      if (!Number.isFinite(stamp) || (lastTime!==null && stamp<=lastTime)) continue;
      if (start===null) start=stamp;
      const t=(stamp-start)/1000;
      const latitude=tcx?xmlNumber(p,"LatitudeDegrees",-90,90):number(p.getAttribute("lat"),-90,90);
      const longitude=tcx?xmlNumber(p,"LongitudeDegrees",-180,180):number(p.getAttribute("lon"),-180,180);
      const position=latitude!==null && longitude!==null ? [latitude,longitude] : null;
      const measured=tcx?xmlNumber(p,"DistanceMeters",0,1e8):null;
      if (measured!==null) distance=measured;
      else if (position && lastPosition && lastSegment===p.parentNode) distance+=meters(lastPosition,position);
      streams.distance.push(measured!==null || position?distance:null);
      streams.time.push(t);
      streams.latlng.push(position);
      streams.watts.push(xmlNumber(p,tcx?"Watts":"power",0,5000) ?? (!tcx?xmlNumber(p,"PowerInWatts",0,5000):null));
      streams.heartrate.push(tcx?xmlNumber(first(p,"HeartRateBpm"),"Value",1,300):xmlNumber(p,"hr",1,300));
      streams.cadence.push(xmlNumber(p,tcx?"Cadence":"cad",0,300));
      streams.temp.push(xmlNumber(p,tcx?"Temp":"atemp",-80,70));
      streams.velocity_smooth.push(xmlNumber(p,tcx?"Speed":"speed",0,150));
      streams.altitude.push(xmlNumber(p,tcx?"AltitudeMeters":"ele",-1000,12000));
      lastTime=stamp;lastPosition=position;lastSegment=p.parentNode;
    }
    if (streams.time.length<2) throw new Error("The recording needs at least two timestamped samples.");
    if (lastTime-start>7*86400000) throw new Error("The recording covers more than seven days. Choose a single activity file.");
    // UTC and activity-local dates can differ by one day.
    if (activity.date && Math.abs(Date.parse(activity.date+"T00:00:00Z")-Date.parse(new Date(start).toISOString().slice(0,10)+"T00:00:00Z"))>86400000)
      throw new Error("The recording date does not match this activity.");
    for (const [key,series] of Object.entries(streams)) if (series.every(v=>v===null)) delete streams[key];
    if (Object.keys(streams).length<2) throw new Error("No sensor or location readings were found in this recording.");
    const intervals=[];
    if (tcx) for (const lap of children(sessions[0],"Lap")) {
      const t=(Date.parse(lap.getAttribute("StartTime"))-start)/1000;
      const seconds=xmlNumber(lap,"TotalTimeSeconds",0,604800);
      if (!Number.isFinite(t) || !seconds) continue;
      intervals.push({type:value(lap,"Intensity")==="Resting"?"RECOVERY":"LAP",start:Math.max(0,t),end:Math.max(0,t)+seconds,seconds,
        avgPower:xmlNumber(lap,"AvgWatts",0,5000),avgHR:xmlNumber(first(lap,"AverageHeartRateBpm"),"Value",1,300),
        maxHR:xmlNumber(first(lap,"MaximumHeartRateBpm"),"Value",1,300)});
    }
    return {status:"ok",source:tcx?"TCX file":"GPX file",streams,intervals};
  }
  async function read(file,activity) {
    if (!file || !/\.(tcx|gpx)$/i.test(file.name || "")) throw new Error("Choose a TCX or GPX recording.");
    if (file.size>32*1024*1024) throw new Error("Choose a recording smaller than 32 MB.");
    return parse(await file.text(),activity);
  }
  root.RideRecordingImport={read,parse};
})(typeof window==="undefined"?globalThis:window);
