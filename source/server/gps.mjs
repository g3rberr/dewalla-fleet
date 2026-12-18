// Public API v3, bound to this installation. No arbitrary URLs, devices, time windows or
// authentication data supplied by the browser are forwarded to the provider.
const BASE = 'https://baku.gps.az/api/v3/';
const HOUR = 3600000;
const HISTORY_REFRESH = 60000;
const HISTORY_DENIED_PAUSE = 5 * 60_000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function rejectGPS(code) { throw new Error('GPS_' + code); }
function number(n) {
  return typeof n === 'number' && Number.isFinite(n) ? n :
    typeof n === 'string' && n.trim() && Number.isFinite(+n) ? +n : null;
}
function timestamp(v) {
  if(typeof v!=='string'|| !/(Z|[+-]\d\d:?\d\d)$/i.test(v))return NaN;
  return Date.parse(v);
}

// Include only documented, physically bounded fields. Preserve 0 and false.
function telemetry(row) {
  const values={};
  // This installation's protocol 61 maps Teltonika IO 239 to Digital 0.
  // Never reuse another protocol's input number or infer from movement.
  const input=row.parameters?.io_239;
  if(row.protocolType===61 && [0,1,'0','1'].includes(input))values.ignition=input===1||input==='1';
  const course=number(row.course), altitude=number(row.altitude);
  const satellites=number(row.satellites), voltage=number(row.voltage);
  if(course!==null&&course>=0&&course<=360)values.course_deg=course;
  if(altitude!==null&&altitude>=-12000&&altitude<=100000)values.altitude_m=altitude;
  if(Number.isInteger(satellites)&&satellites>=0&&satellites<=255)values.satellites=satellites;
  if(voltage!==null&&voltage>=0&&voltage<=100000)values.voltage_mv=voltage;
  const received=timestamp(row.receiveTime??row.serverTime);
  if(Number.isFinite(received))values.received_at=new Date(received).toISOString();
  if(typeof row.lbsCorrectedCoords==='boolean')values.lbs_corrected=row.lbsCorrectedCoords;
  return values;
}

function plain(value,limit) {
  if(typeof value!=='string')return '';
  return value.slice(0,2048)
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ')
    .replace(/<[^<>]*>|&(?:nbsp|lt|gt|#160);|[<>\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gi,' ')
    .replace(/&amp;/gi,'&').replace(/&quot;/gi,'"')
    .replace(/(?:https?:\/\/|www\.)\S+|\S+@\S+|\+?\d(?:[\s()-]*\d){7,}/gi,' ')
    .replace(/\s+/g,' ').trim().slice(0,limit);
}

// Device labels can include driver names, SIMs and custom fields. Accept only
// known categories and measured values, never IDs, rawValue or intervalText.
const sensorName=/^(?:зажигание|ignition|alışma|power|(?:внешнее |бортовое )?питание|(?:напряжение|вольтаж)(?: питания| бортовой сети)?|(?:external |supply |battery )?voltage|температура(?: двигателя| воздуха| топлива| охлаждающей жидкости)?|(?:engine |fuel |air )?temperature|temperatur|(?:уровень |расход )?топлив[оа]|ДУТ|fuel(?: level| consumption)?|yanacaq(?: səviyyəsi)?)(?:\s*(?:[№#]?\d{1,2}|\(\d{1,2}\)))?$/iu;
const sensorValue=/^(?:[+-]?\d{1,6}(?:[.,]\d{1,5})?\s*(?:%|[mм]?[vв]|[lл](?:\/[hч])?|°\s*[cсf]?|[cс]|литр(?:а|ов)?)?|(?:on|off|yes|no|true|false|active|inactive|да|нет|есть|вкл(?:ючено)?|выкл(?:ючено)?|отключено|подключено|açıq|bağlı)\.?(?:\s*\([01]\))?)$/iu;
function currentDetails(row,position) {
  const state=number(row.state);
  if(Number.isInteger(state)&&state>=0&&state<=4) {
    position.state=state;
    if(state<=1)position.is_fresh=false;
  }
  const address=plain(row.address,200);
  if(address)position.address=address;
  const zones=new Set();
  if(Array.isArray(row.geozones))for(const zone of row.geozones) {
    const name=plain(zone?.name,80);
    if(name)zones.add(name);
    if(zones.size>=12)break;
  }
  if(zones.size)position.geozones=[...zones];
  const sensors=[];
  if(Array.isArray(row.sensors))for(const sensor of row.sensors) {
    if(sensor?.isValid!==true)continue;
    const name=plain(sensor.name,64);
    const value=plain(typeof sensor.displayValue==='number'?String(sensor.displayValue):sensor.displayValue,48);
    if(sensorName.test(name)&&sensorValue.test(value))sensors.push({name,value});
    if(sensors.length>=12)break;
  }
  if(sensors.length)position.sensors=sensors;
  // No inference from battery voltage, motion, engine hours or a raw input.
  const ignition=sensors.filter(s=>/^Зажигание\s*\(0\)$/iu.test(s.name));
  if(ignition.length===1 && /^(?:Вкл|Выкл)\.?$/iu.test(ignition[0].value)){
    position.ignition=/^Вкл/iu.test(ignition[0].value);
  }
}

function readSamples(samples,reply,from,to,vehicle) {
  const events=Array.isArray(reply) ? reply : [reply];
  for(const event of events) {
    if(!Array.isArray(event?.messages))rejectGPS('FORMAT');
    if(vehicle && event.vehicleId!=null && String(event.vehicleId)!==vehicle)continue;
    for(const row of event.messages) {
      if(vehicle && row?.vehicleId!=null && String(row.vehicleId)!==vehicle)continue;
      const lat=number(row?.latitude), lon=number(row?.longitude), speed=number(row?.speed);
      if(lat===null||lon===null||Math.abs(lat)>90||Math.abs(lon)>180||(!lat&&!lon))continue;
      let t=timestamp(row.deviceTime);
      if(!Number.isFinite(t))t=timestamp(row.serverTime);
      if(!Number.isFinite(t)||t>to||t<from)continue;
      samples.set(t,{latitude:lat,longitude:lon,speed_kmh:speed!==null&&speed>=0?speed:null,
        recorded_at:new Date(t).toISOString(),...telemetry(row)});
    }
  }
}

export function trackOf(reply, now, hours=1) {
  const samples=new Map();
  readSamples(samples,reply,now-hours*HOUR,now+120000);
  const times=[...samples.keys()].sort((a,b)=>a-b);
  if(!times.length)return {position:null,track:[]};
  const newest=times.at(-1), age=now-newest;
  let start=times.length-1;
  // Do not connect disconnected fragments into a fictitious trip.
  while(start>0 && times[start-1]>=now-HOUR && times[start]-times[start-1]<=600000)start--;
  const recent=times.slice(start);
  const selected=recent.length>260?Array.from({length:260},(_,i)=>recent[Math.round(i*(recent.length-1)/259)]):recent;
  return {position:{...samples.get(newest), is_fresh:age>=0&&age<=600000},
    track:age>HOUR ? [] : selected.map(t=>samples.get(t))};
}


// Return points actually reported by the terminal. Always retain both sides
// of long gaps and regular anchors, then prioritize ignition, stops and turns.
function dayTrack(samples) {
  const times=[...samples.keys()].sort((a,b)=>a-b);
  if(!times.length)return [];
  const keep=new Set([0,times.length-1]), ignition=[], motion=[], turns=[];
  let anchor=times[0];
  for(let i=1;i<times.length;i++){
    const a=samples.get(times[i-1]), b=samples.get(times[i]);
    if(times[i]-times[i-1]>600000)b.gap_before=true;
    if(times[i]-anchor>=300000){
      keep.add(i-1);keep.add(i);anchor=times[i];
    }
    if(b.gap_before)continue;
    if(a.ignition!=null&&b.ignition!=null&&a.ignition!==b.ignition)ignition.push(i-1,i);
    if(a.speed_kmh!=null&&b.speed_kmh!=null&&(a.speed_kmh>2)!==(b.speed_kmh>2))motion.push(i-1,i);
    if(a.course_deg!=null&&b.course_deg!=null&&b.speed_kmh>2){
      const diff=Math.abs(a.course_deg-b.course_deg);
      if(Math.min(diff,360-diff)>=35)turns.push(i);
    }
  }
  function include(indices) {
    const room=2400-keep.size;
    if(room<=0)return;
    const available=[...new Set(indices)].filter(i=>!keep.has(i));
    if(available.length<=room)for(const i of available)keep.add(i);
    else for(let j=0;j<room;j++)keep.add(available[Math.floor((j+.5)*available.length/room)]);
  }
  if(times.length<=2400)return times.map(t=>samples.get(t));
  include(ignition);include(motion);include(turns);include(times.keys());
  return [...keep].sort((a,b)=>a-b).map(i=>samples.get(times[i]));
}

// Use the zone's calendar rules for historical dates too, including the
// years when Azerbaijan observed daylight saving time.
function midnightBaku(utcDate) {
  const guess=utcDate-4*HOUR;
  const local=new Intl.DateTimeFormat('en-GB',{
    timeZone:'Asia/Baku',hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'
  }).format(guess).split(':').map(Number);
  let offset=local[0]*3600+local[1]*60+local[2];
  if(offset>43200)offset-=86400;
  return guess-offset*1000;
}

async function dayReport({date,vehicle,probe},items,post,clock) {
  const car=probe===true&&vehicle==='first'?items[0]:items.find(v=>v.id===vehicle);
  if(!car || !/^\d{1,15}$/.test(car.id))rejectGPS('VEHICLE');
  const utc=Date.parse(date+'T00:00:00Z');
  if(!Number.isFinite(utc)||new Date(utc).toISOString().slice(0,10)!==date)rejectGPS('DATE');
  const from=midnightBaku(utc), end=Math.min(clock(),midnightBaku(utc+24*HOUR)-1);
  if(from>end)rejectGPS('DATE');
  const samples=new Map();
  // Small sequential windows limit peak response size. Overlap the boundary
  // instant and deduplicate by device time regardless of end inclusivity.
  for(let start=from;start<=end;start+=6*HOUR){
    const to=Math.min(start+6*HOUR,end);
    const reply=await post('terminalMessages',{vehicleId:Number(car.id),
      from:new Date(start).toISOString(),to:new Date(to).toISOString()});
    readSamples(samples,reply,start,to,car.id);
    if(to===end)break;
  }
  return {date,vehicle_id:car.id,track:dayTrack(samples),synced_at:new Date(clock()).toISOString()};
}

// A terminal history can end before getlastdata. Preserve actual batch fixes
// newer than its end, without stitching across a ten-minute telemetry gap.
function combineTrack(track, cached) {
  if(!cached?.length)return track;
  if(!track.length)return cached;
  const last=track.at(-1).recorded_at;
  const tail=cached.filter(p=>p.recorded_at>last);
  if(!tail.length)return track;
  if(Date.parse(tail[0].recorded_at)-Date.parse(last)>600000)return tail;
  return [...track,...tail].slice(-260);
}

export function makeGPS(fetcher=(...args)=>globalThis.fetch(...args), pause=sleep, clock=Date.now) {
  let session=null, lastCall=0;
  let roster=null, preparing=null;
  let historyBlockedUntil=0;
  const histories=new Map();
  const previous=new Map();
  return async function gps({login,password,cache,report,day}) {
    if(!login?.trim()||!password)rejectGPS('CONFIG');
    const signal=AbortSignal.timeout(report||day?80000:24000);
    async function post(path,body,auth=null) {
      // A monthly report may wake at the same time as the live poll. Only
      // one of them can take a slot. The other waits for the next one.
      let seen;
      do {
        seen=lastCall;
        const delay=650-(clock()-seen);
        if(delay>0)await pause(delay);
      } while(seen!==lastCall);
      if(signal.aborted)rejectGPS('NETWORK');
      lastCall=clock();
      const stage=path.split('/').at(-1).toLowerCase();
      function network(detail){
        throw Object.assign(new Error('GPS_NETWORK'),{stage:stage+'_'+detail});
      }
      let response;
      try{
        response=await fetcher(BASE+path,{method:'POST',redirect:'manual',signal,
          headers:{Accept:'application/json','Content-Type':'application/json',...(auth?{'X-Auth':auth}:{})},
          body:JSON.stringify(body)});
      }catch(e){network(signal.aborted?'timeout':/ssl|tls|certific/i.test(e?.message)?'tls':/dns/i.test(e?.message)?'dns':/illegal invocation/i.test(e?.message)?'receiver':/redirect/i.test(e?.message)?'redirect':/disallowed|not allowed|blocked/i.test(e?.message)?'access':/connect/i.test(e?.message)?'connect':/internal/i.test(e?.message)?'internal':'fetch')}
      // Workers accept manual or follow. Never relay an auth body or token via 3xx.
      if(response.status>=300 && response.status<400)network(response.status);
      if(response.status===401) {
        session=null;
        await cache?.save(null);
        if(!auth)rejectGPS('AUTH');
        rejectGPS('EXPIRED');
      }
      if(response.status===403)rejectGPS('DENIED');
      if(response.status===429)rejectGPS('RATE');
      if(!response.ok)network(response.status);
      let json;
      try{json=await response.json()}catch{rejectGPS('FORMAT')}
      if(!json)rejectGPS('FORMAT');
      return json;
    }
    async function prepare(){
      if (!session)session=await cache?.read();
      if(!session || session.login!==login || session.until<clock()){
        if(session?.login!==login){roster=null;previous.clear();histories.clear();historyBlockedUntil=0}
        const result=await post('auth/login',{login:login.trim(),password});
        const token=(Array.isArray(result)?result[0]:result)?.AuthId;
        if(typeof token!=='string'||!token.trim())rejectGPS('AUTH');
        session={login,token:token.trim(),until:clock()+3600000};
        await cache?.save(session);
      }
      const token=session.token;
      if(!roster||roster.until<clock()){
        const raw=await post('vehicles/find',{vehicleId:null,name:null,imei:null,sim:null,
          deviceTypeId:null,parentId:null,unitId:null},token);
        const rows=Array.isArray(raw)?raw:raw.vehicles??raw.items??raw.data;
        if(!Array.isArray(rows))rejectGPS('FORMAT');
        const items=new Map();
        for(const row of rows){
          const id=String(row?.vehicleId??''), name=String(row?.name??'').trim();
          if(!id||!name)continue;
          const plate=name.toUpperCase().match(/(?:^|[^0-9])([0-9]{2})[- ]?([A-Z]{2})[- ]?([0-9]{3})(?:$|[^0-9])/);
          items.set(id,{id,gps_object_id:id,plate_number:plate?plate.slice(1).join('-'):name.slice(0,40),
            name: String(row.modelName||'Автомобиль').slice(0,65)});
        }
        if(rows.length&&!items.size)rejectGPS('FORMAT');
        for(const key of previous.keys())if(!items.has(key))previous.delete(key);
        for(const key of histories.keys())if(!items.has(key))histories.delete(key);
        roster={items:[...items.values()].sort((a,b)=>a.plate_number.localeCompare(b.plate_number)),until:clock()+300000};
      }
    }
    // Only bootstrap is shared. History pages never hold up a live batch.
    if(!preparing||preparing.until<=clock())preparing={job:prepare(),until:clock()+85000};
    const task=preparing;
    try{await task.job}finally{if(preparing===task)preparing=null}
    if(!session||session.login!==login)rejectGPS('EXPIRED');
    const token=session.token;
    if(day){
      if(clock()<historyBlockedUntil)rejectGPS('DENIED');
      try{return await dayReport(day,roster.items,(path,body)=>post(path,body,token),clock)}
      catch(e){
        if(e.message==='GPS_DENIED')historyBlockedUntil=clock()+HISTORY_DENIED_PAUSE;
        throw e;
      }
    }
    if(report)return report({items:roster.items,post:(path,body)=>post(path,body,token),now:clock()});
    const vehicles=[],warnings=new Set();
    const latest=new Map(), latestTime=clock();
    if(roster.items.length)try{
      const latestRows=await post('vehicles/getlastdata',{
        vehiclesIds:roster.items.map(car=>number(car.id)??car.id),includeSensors:true
      },token);
      if(!Array.isArray(latestRows))rejectGPS('FORMAT');
      for(const row of latestRows){
        if(row?.vehicleId==null)continue;
        const id=String(row.vehicleId);
        const {position}=trackOf({messages:[{...row,deviceTime:row.recordTime}]},clock(),Infinity);
        if(!position || latest.get(id)?.recorded_at>position.recorded_at)continue;
        currentDetails(row,position);
        latest.set(id,position);
      }
    }catch(e){
      if(!['GPS_NETWORK','GPS_FORMAT','GPS_DENIED'].includes(e.message))throw e;
      warnings.add('GPS_LAST');
    }
    for(const car of roster.items){
      const now=clock(), old=previous.get(car.id);
      let position=latest.get(car.id), history=histories.get(car.id);
      // History is a separate permission. Keep the fleet snapshot available
      // while backing off instead of repeating a denied call for every car.
      if(now<historyBlockedUntil)warnings.add('GPS_DENIED');
      else if((!history || !position || (now-history.fetched>=HISTORY_REFRESH && history.at!==position.recorded_at)) && !signal.aborted &&
          now-latestTime<15500 && (!position || now-Date.parse(position.recorded_at)<=HOUR)) {
        try{
          const reply=await post('terminalMessages',{
            vehicleId:number(car.id)??car.id,from:new Date(now-HOUR).toISOString(),
            to:new Date(now).toISOString()
          },token);
          const rec=trackOf(reply,now);
          if(rec.position&&(!position||rec.position.recorded_at>position.recorded_at))position=rec.position;
          if(!old || position?.recorded_at>=old.recorded_at){
            history={at:position?.recorded_at,fetched:now,track:combineTrack(rec.track,history?.track)};
            histories.set(car.id,history);
          }
        }catch(e){
          if(!['GPS_NETWORK','GPS_FORMAT','GPS_DENIED'].includes(e.message))throw e;
          if(e.message==='GPS_DENIED')historyBlockedUntil=clock()+HISTORY_DENIED_PAUSE;
          warnings.add(e.message);
        }
      }
      // A batch fix and its terminal message describe the same sample only
      // at an identical UTC instant. Batch coordinates and state take priority.
      const sample=history?.track.at(-1);
      if(sample && sample.recorded_at===position?.recorded_at){
        position={...sample,...position,speed_kmh:position.speed_kmh??sample.speed_kmh};
      }
      // An out-of-order response cannot confirm the last cached fix as live.
      if(old && (!position || old.recorded_at>position.recorded_at))position={...old,is_fresh:false};
      else if(position)previous.set(car.id,position);
      let track=history?.track.filter(p=>Date.parse(p.recorded_at)>=now-HOUR)||[];
      if(!position || now-Date.parse(position.recorded_at)>HOUR)track=[];
      else if(!track.length||track.at(-1).recorded_at<=position.recorded_at){
        if(track.at(-1)?.recorded_at===position.recorded_at)track.pop();
        if(track.length && Date.parse(position.recorded_at)-Date.parse(track.at(-1).recorded_at)>600000)track=[];
        const {is_fresh,address,geozones,state,sensors,...point}=position;
        track=[...track.slice(-259),point];
      }
      // Accumulate actual fixes between history refreshes. Do not lose one
      // moving vehicle's last point on the next batch or invent a route.
      if(history)history.track=track;
      vehicles.push({...car,position:position||null,track});
    }
    if(session&&session.until<clock()+1800000){session.until=clock()+3600000;await cache?.save(session)}
    return {vehicles,warnings:[...warnings],synced_at:new Date(clock()).toISOString()};
  };
}
