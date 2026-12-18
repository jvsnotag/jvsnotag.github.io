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
  // Standard FIT activity messages, field numbers and scales from Garmin FIT
  // profile 21.223. Read only the sensor, lap and session fields used here.
  const fitEpoch=631065600, maxFileBytes=32*1024*1024, maxDuration=7*86400;
  const baseTypes=[
    [1,"getUint8",255],[1,"getInt8",127],[1,"getUint8",255],[2,"getInt16",32767],
    [2,"getUint16",65535],[4,"getInt32",2147483647],[4,"getUint32",4294967295],null,
    [4,"getFloat32"],[8,"getFloat64"],[1,"getUint8",0],[2,"getUint16",0],[4,"getUint32",0]
  ];
  function fitCrc(bytes) {
    let crc=0;
    for (const b of bytes) {
      crc^=b;
      for (let i=0;i<8;i++) crc=(crc>>>1)^((crc&1)?0xa001:0);
    }
    return crc;
  }
  function fitMessages(bytes,receive) {
    const invalid=()=>{throw new Error("Invalid or incomplete FIT file. Choose the original activity recording.");};
    if (bytes.length<14 || bytes.length>maxFileBytes || ![12,14].includes(bytes[0]) ||
        (bytes[1]>>4)>2 || String.fromCharCode(...bytes.subarray(8,12))!==".FIT") invalid();
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    let pos=bytes[0],messages=0,previous=null;
    const end=pos+view.getUint32(4,true);
    if (end+2!==bytes.length) invalid();
    if ((pos===14 && view.getUint16(12,true) && fitCrc(bytes.subarray(0,14))) || fitCrc(bytes))
      throw new Error("This FIT recording failed its checksum. Try exporting the original activity again.");
    const definitions=[];
    const need=n=>{if (pos+n>end) invalid();};
    while (pos<end) {
      if (++messages>600000) invalid();
      const header=bytes[pos++], compressed=Boolean(header&128);
      const local=compressed?(header>>5)&3:header&15;
      if (!compressed && (header&64)) {
        need(5);
        if (bytes[pos+1]>1) invalid();
        const le=bytes[pos+1]===0,id=view.getUint16(pos+2,le),count=bytes[pos+4];
        pos+=5;
        need(count*3);
        const fields=[];
        for (let i=0;i<count;i++) {
          const key=bytes[pos++],size=bytes[pos++],type=bytes[pos++]&31;
          if (!size) invalid();
          fields.push({key,size,type});
        }
        // Developer field definitions refer to app-specific namespaces. Skip
        // their exact declared widths rather than guessing units or names.
        let extra=0;
        if (header&32) {
          need(1);
          const n=bytes[pos++];
          need(n*3);
          for (let i=0;i<n;i++,pos+=3) extra+=bytes[pos+1];
        }
        definitions[local]={le,id,fields,extra};
        continue;
      }
      const def=definitions[local];
      if (!def) invalid();
      const {le,id,fields,extra}=def;
      const row=Object.create(null);
      for (const {key,size,type} of fields) {
        if (compressed && key===253) continue;
        need(size);
        const offset=pos;
        pos+=size;
        if (type===7 && ((id===142 && key===29) || (id===23 && key===27))) {
          row[key]=new TextDecoder().decode(bytes.subarray(offset,pos)).split("\0")[0].trim().slice(0,120);
          continue;
        }
        const spec=baseTypes[type];
        if (!spec || size%spec[0] || (key!==253 && ![0,7,18,19,20,21,23,142,216].includes(id))) continue;
        const [width,method,invalidValue]=spec;
        const multi=(id===18 && ([65,68,98].includes(key) || (key>=116 && key<=123))) ||
          (id===19 && key===87) || (id===216 && [2,5].includes(key));
        if (multi) row[key]=[];
        const length=multi?Math.min(size/width,10):1;
        for (let i=0;i<length;i++) {
          const value=view[method](offset+i*width,le);
          if (value===invalidValue || !Number.isFinite(value)) continue;
          if (multi) row[key][i]=value;
          else row[key]=value;
        }
      }
      need(extra);
      pos+=extra;
      if (compressed) {
        if (previous===null) invalid();
        row[253]=previous+(((header&31)-(previous&31)+32)%32);
      }
      if (Number.isInteger(row[253])) previous=row[253];
      receive(id,row);
    }
  }
  // The high bit indicates a right-side reading. Sessions and laps use
  // hundredths of a percent, whereas records use whole percentages.
  function fitLeft(value,summary=false) {
    if (!Number.isInteger(value)) return;
    const n=summary?(value&16383)/100:value&127;
    if (n<=100) return value&(summary?32768:128)?(summary?Math.round((100-n)*100)/100:100-n):n;
  }
  const valid=(n,min,max)=>Number.isFinite(n) && n>=min && n<=max;
  const reading=(n,min,max)=>valid(n,min,max)?n:null;
  function project(raw,fields) {
    const result={};
    for (const [name,field,min,max,scale=1,offset=0] of fields) {
      const keys=Array.isArray(field)?field:[field];
      for (const key of keys) {
        const v=raw[key]/scale-offset;
        if (valid(v,min,max)) {result[name]=v;break;}
      }
    }
    return result;
  }
  const sessionFields=[
    ["elapsedSeconds",7,0,maxDuration,1000],["timerSeconds",8,0,maxDuration,1000],
    ["movingSeconds",59,0,maxDuration,1000],["km",9,0,50000,100000],["kcal",11,0,65000],
    ["speed",[124,14],0,150,1000],["maxSpeed",[125,15],0,150,1000],["avgHR",16,1,300],["maxHR",17,1,300],
    ["cadence",18,0,300],["maxCadence",19,0,300],["avgPower",20,0,5000],["maxPower",21,0,5000],
    ["ascent",22,0,65534],["descent",23,0,65534],["trainingEffect",24,0,5,10],
    ["lapCount",26,1,10000],["np",34,1,5000],["tss",35,0,6553.4,10],["intensityFactor",36,.001,10,1000],
    ["ftp",45,1,2000],["workKj",48,0,100000,1000],["avgAltitude",[126,49],-499,12000,5,500],
    ["maxAltitude",[128,50],-499,12000,5,500],["minAltitude",[127,71],-499,12000,5,500],
    ["avgGrade",52,-100,100,100],["maxPosGrade",55,0,100,100],["maxNegGrade",56,-100,0,100],
    ["avgTemp",57,-80,70],["maxTemp",58,-80,70],["minTemp",150,-80,70],["minHR",64,1,300],
    ["leftTorqueEffectiveness",101,0,100,2],["rightTorqueEffectiveness",102,0,100,2],
    ["leftPedalSmoothness",103,0,100,2],["rightPedalSmoothness",104,0,100,2],
    ["frontShifts",107,0,65534],["rearShifts",108,0,65534],["standingSeconds",112,0,maxDuration,1000],
    ["standingCount",113,0,65534],["leftPlatformCenterOffset",114,-128,126],["rightPlatformCenterOffset",115,-128,126],
    ["anaerobicEffect",137,0,5,10],["trainingLoadPeak",168,0,32767,65536],
    ["avgRespirationRate",169,1,254,100],["maxRespirationRate",170,1,254,100],["minRespirationRate",180,1,254,100],
    ["grit",181,0,65534],["flow",182,0,65534],["jumpCount",183,0,65534],
    ["avgGrit",186,0,65534],["avgFlow",187,0,65534],
    ["avgCoreTemp",208,20,50,100],["minCoreTemp",209,20,50,100],["maxCoreTemp",210,20,50,100]
  ];
  const lapFields=[
    ["distanceMeters",9,0,5e7,100],["speed",[110,13],0,150,1000],["maxSpeed",[111,14],0,150,1000],
    ["avgHR",15,1,300],["maxHR",16,1,300],["cadence",17,0,300],["maxCadence",18,0,300],
    ["avgPower",19,0,5000],["maxPower",20,0,5000],["ascent",21,0,65534],["descent",22,0,65534],
    ["np",33,1,5000],["workKj",41,0,100000,1000],["gradient",45,-100,100,100],
    ["avgTemp",50,-80,70],["avgRespiration",136,1,254,100],["minHR",63,1,300],
    ["movingSeconds",52,0,maxDuration,1000],["minAltitude",[113,62],-499,12000,5,500],
    ["maxAltitude",[114,43],-499,12000,5,500]
  ];
  function fitSummary(s,targets,zones) {
    const out=project(s,sessionFields);
    const balance=fitLeft(s[37],true);
    if (balance!=null) out.avgLeftBalance=balance;
    const extra=[
      ["ftp",zones[15]??targets[3],1,2000],["athleteMaxHR",zones[11]??targets[1],1,300],
      ["thresholdHR",zones[13]??targets[2],1,300],["restingHR",zones[12],1,300],
      ["avgRespirationRate",s[147],1,254],["maxRespirationRate",s[148],1,254],["minRespirationRate",s[149],1,254],
      ["avgSeatedPower",s[120]?.[0],0,5000],["avgStandingPower",s[120]?.[1],0,5000],
      ["maxSeatedPower",s[121]?.[0],0,5000],["maxStandingPower",s[121]?.[1],0,5000],
      ["avgSeatedCadence",s[122]?.[0],0,300],["avgStandingCadence",s[122]?.[1],0,300],
      ["maxSeatedCadence",s[123]?.[0],0,300],["maxStandingCadence",s[123]?.[1],0,300],
      ["avgSmo2",s[98]?.[0]/10,0,100]
    ];
    for (const [name,v,min,max] of extra) if (valid(v,min,max)) out[name]??=v;
    // Each phase is stored as [start,end] in 1/256-turn units.
    for (const [field,key] of [[116,"leftPowerPhase"],[117,"leftPowerPhasePeak"],
      [118,"rightPowerPhase"],[119,"rightPowerPhasePeak"]]) {
      const [start,end]=s[field]||[];
      if (valid(start,0,254) && valid(end,0,254)) {
        out[key+"Start"]=start*360/256;
        out[key+"End"]=end*360/256;
      }
    }
    if (out.movingSeconds>0) out.movingMinutes=out.movingSeconds/60;
    // Element zero is time below zone one, matching Garmin's zone 0.
    for (const [key,raw] of [["hrZoneSeconds",zones[2]??s[65]],["powerZoneSeconds",zones[5]??s[68]]]) {
      if (!Array.isArray(raw)) continue;
      const durations={};
      let sum=0;
      for (let i=1;i<raw.length;i++) if (valid(raw[i],0,maxDuration*1000)) {
        durations[i]=raw[i]/1000;sum+=durations[i];
      }
      if (sum>0 && sum<=(out.elapsedSeconds??maxDuration)+raw.length) out[key]=durations;
    }
    return out;
  }
  function parseFit(input,activity={}) {
    const bytes=input instanceof Uint8Array?input:new Uint8Array(input);
    const streams={time:[]},intervals=[],segments=[],timers=[];
    let session,deviceName,targets={},zones={},activityFile=false;
    function add(key,v) {
      if (v==null) return;
      // Fill gaps only for sensors actually encountered in this recording.
      const a=streams[key]??=[];
      const index=streams.time.length-1;
      while (a.length<index) a.push(null);
      a[index]=v;
    }
    function sample(r) {
      const stamp=r[253],time=streams.time;
      if (!Number.isInteger(stamp) || stamp<0x10000000 || stamp<time.at(-1)) return;
      if (time.at(-1)!==stamp) time.push(stamp);
      if (time.length>250000) throw new Error("This recording is too large to analyze in a browser tab.");
      add("watts",reading(r[7],0,5000));
      add("heartrate",reading(r[3],1,300));
      const cad=valid(r[4],0,300)?r[4]+(reading(r[53],0,127)??0)/128:r[52]/256;
      add("cadence",reading(cad,0,300));
      add("altitude",reading((r[78]??r[2])/5-500,-499.99,12000));
      add("distance",reading(r[5]/100,0,5e7));
      add("velocity_smooth",reading((r[73]??r[6])/1000,0,150));
      add("temp",reading(r[13],-80,70));
      add("grade_smooth",reading(r[9]/100,-100,100));
      add("left_balance",fitLeft(r[30]));
      add("left_torque_effectiveness",reading(r[43]/2,0,100));
      add("right_torque_effectiveness",reading(r[44]/2,0,100));
      add("left_pedal_smoothness",reading(r[45]/2,0,100));
      add("right_pedal_smoothness",reading(r[46]/2,0,100));
      add("smo2",reading(r[57]/10,0,100));
      add("respiration",reading(r[108]/100,1,254)??reading(r[99],1,254));
      const lat=r[0]*180/2147483648,lon=r[1]*180/2147483648;
      if (valid(lat,-90,90)&&valid(lon,-180,180)) add("latlng",[lat,lon]);
    }
    fitMessages(bytes,(id,r)=>{
      if (id===0) {
        if (r[0]!==4 || activityFile) throw new Error("Choose the FIT activity saved after completing your ride.");
        activityFile=true;
      } else if (id===20) sample(r);
      else if (id===18) {
        if (session) throw new Error("Choose a FIT recording containing one activity session.");
        session=r;
      } else if (id===7) targets=r;
      else if (id===216 && r[0]===18) zones=r;
      else if (id===23 && r[0]===0 && typeof r[27]==="string" && r[27]) deviceName=r[27];
      else if (id===21 && r[0]===0 && Number.isInteger(r[253]) && [0,1,4,8,9].includes(r[1])) {
        if (timers.length>=50000) throw new Error("This recording contains too many timer changes.");
        timers.push({time:r[253],active:r[1]===0});
      } else if (id===19 || id===142) {
        const start=r[2],seconds=r[7]!=null?r[7]/1000:r[253]-start;
        if (!Number.isInteger(start) || !valid(seconds,.001,maxDuration)) return;
        if (intervals.length+segments.length>=10000) throw new Error("This recording contains too many laps or segments.");
        const range={start,end:start+seconds,seconds};
        if (id===142) {
          if (typeof r[29]==="string" && r[29]) segments.push({...range,name:r[29]});
          return;
        }
        const type=[1,4].includes(r[23])?"RECOVERY":r[23]===5?"WORK":"LAP";
        const balance=fitLeft(r[34],true);
        const lap={...range,type,...project(r,lapFields)};
        if (balance!=null) lap.avgLeftBalance=balance;
        if (valid(r[87]?.[0]/10,0,100)) lap.avgSmo2=r[87][0]/10;
        if (valid(r[87]?.[1]/10,0,100)) lap.avgSmo2Second=r[87][1]/10;
        if (valid(r[147],1,254)) lap.avgRespiration??=r[147];
        intervals.push(lap);
      }
    });
    const time=streams.time;
    if (!activityFile || time.length<2) throw new Error("Choose a FIT activity with at least two timestamped samples.");
    if (Object.keys(streams).length===1) throw new Error("No sensor or location readings were found in this recording.");
    const start=valid(session?.[2],time[0]-maxDuration,time[0])?session[2]:time[0];
    if (time.at(-1)-start>maxDuration) throw new Error("Choose a single activity file covering at most seven days.");
    const day=new Date((start+fitEpoch)*1000).toISOString().slice(0,10);
    if (activity.date && Math.abs(Date.parse(activity.date+"T00:00:00Z")-Date.parse(day+"T00:00:00Z"))>86400000)
      throw new Error("The recording date does not match this activity.");
    for (const a of Object.values(streams)) while (a.length<time.length) a.push(null);
    // Map stop/start timer events onto the intervals between samples. A
    // sample straddling a pause cannot count as continuous power.
    if (timers.length) {
      timers.sort((a,b)=>a.time-b.time);
      let active=true,index=0;
      streams.moving=time.map((t,i)=>{
        while (timers[index]?.time<=t) active=timers[index++].active;
        return active && !(timers[index]?.time<time[i+1] && !timers[index].active);
      });
    }
    for (let i=0;i<time.length;i++) time[i]-=start;
    for (const row of [...intervals,...segments]) {row.start-=start;row.end-=start;}
    const summary=fitSummary(session||{},targets,zones);
    if (intervals.length) {
      summary.lapCount??=intervals.length;
      summary.shortestLapSeconds=intervals.reduce((min,row)=>Math.min(min,row.seconds),Infinity);
    }
    if (deviceName) summary.deviceName=deviceName;
    return {status:"ok",source:"FIT file",streams,intervals,segments,...summary};
  }
  async function read(file,activity) {
    if (!file || !/\.(fit|tcx|gpx)$/i.test(file.name || "")) throw new Error("Choose a FIT, TCX or GPX recording.");
    if (file.size>maxFileBytes) throw new Error("Choose a recording smaller than 32 MB.");
    if (/\.fit$/i.test(file.name)) return parseFit(await file.arrayBuffer(),activity);
    return parse(await file.text(),activity);
  }
  root.RideRecordingImport={read,parse,parseFit};
})(typeof window==="undefined"?globalThis:window);
