const {makeGPS}=(()=>{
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

function trackOf(reply, now, hours=1) {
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

function makeGPS(fetcher=(...args)=>globalThis.fetch(...args), pause=sleep, clock=Date.now) {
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

return {makeGPS}})();
const {sessionCache}=(()=>{
// An isolate keeps its current token in memory. Where a Worker cache exists,
// also retain an authenticated, encrypted session for warm-up on another
// isolate at the same edge. Never put a username or bearer token in a URL.
async function sessionCache(origin, env, cache=globalThis.caches?.default) {
  if (!cache || !env.GPS_CACHE_KEY) return null;
  const encoder=new TextEncoder();
  const material=await crypto.subtle.digest('SHA-256',encoder.encode(
    JSON.stringify([env.GPS_CACHE_KEY,env.GPS_LOGIN,env.GPS_PASSWORD])));
  const key=await crypto.subtle.importKey('raw',material,'AES-GCM',false,['encrypt','decrypt']);
  const request=new Request(origin+'/_private/gps-session');
  return {
    async read(){
      try {
        const res=await cache.match(request); if(!res)return null;
        const bytes=new Uint8Array(await res.arrayBuffer());
        const raw=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12)},key,bytes.slice(12));
        const data=JSON.parse(new TextDecoder().decode(raw));
        if(data.login===env.GPS_LOGIN&&data.token&&data.until>Date.now())return data;
      }catch{}
      return null;
    },
    async save(session){
      try{
        if(!session){await cache.delete(request);return}
        const iv=crypto.getRandomValues(new Uint8Array(12));
        const body=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,encoder.encode(JSON.stringify(session)));
        await cache.put(request,new Response(new Blob([iv,body]),{headers:{'Cache-Control':'public, max-age=3600'}}));
      }catch{}
    }
  };
}

return {sessionCache}})();
const {collectMonth,monthFile,recentMonth,dutyReport}=(()=>{
// GlonassSoft API v3. Generated reports contain no credentials, coordinates,
// names, licence plates, addresses or inferred driver shifts.
const DAY=86400000, UTC4=14400000, TTL=1800000;
const midnight=ms=>Math.floor((ms+UTC4)/DAY)*DAY-UTC4;
const iso=ms=>new Date(ms).toISOString();
const localDay=ms=>iso(ms+UTC4).slice(0,10);
// On the 31st a rolling 30-date request drops the 1st. Keep the rolling
// baseline on all other dates. Never make a provider call larger than before.
const rollingStart=ms=>midnight(ms)-29*DAY;
const reportStart=ms=>rollingStart(ms)-(localDay(ms).endsWith('-31')?DAY:0);
const metric=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;
function instant(v){
  if(typeof v!=='string'||!/^\d{4}-\d\d-\d\dT/.test(v))return NaN;
  // This installation echoes UTC request times without the trailing Z.
  return Date.parse(/(?:Z|[-+]\d\d:?\d\d)$/i.test(v)?v:v+'Z');
}
function list(rows,field){
  if(!Array.isArray(rows))throw Error('GPS_FORMAT');
  const grouped=new Map();
  for(const row of rows){
    if(row?.vehicleId==null||!Array.isArray(row[field]))continue;
    const id=String(row.vehicleId);
    grouped.set(id,grouped.has(id)?grouped.get(id).concat(row[field]):row[field]);
  }
  return grouped;
}
function moves(rows,from,to){
  const events=new Map();
  for(const row of rows||[]){
    const a=instant(row?.start),b=instant(row?.end);
    if(!(a>=from&&b>=a&&b<=to+1000))continue;
    // eventId describes an event type on some installations.
    const id=String(a)+'-'+String(b);
    events.set(id,{id,started_at:iso(a),ended_at:iso(b),distance_km:metric(row.mileage),
      moving_seconds:metric(row.duration)});
  }
  return [...events.values()].sort((a,b)=>a.started_at.localeCompare(b.started_at));
}
function periods(rows,from,to){
  const days=new Map();
  for(const row of rows||[]){
    const a=instant(row?.start),b=instant(row?.end);
    if(!(a>=from&&a<to&&b>a&&a===midnight(a)&&Math.abs(b-Math.min(to,a+DAY))<=1000))continue;
    const date=localDay(a);
    days.set(date, {date,distance_km:metric(row.mileage),
      engine_seconds:metric(row.motohours),idle_seconds:metric(row.idlingTime)});
  }
  return days;
}

// A cold start requests the newest five days first. Once all dates are
// present only the current open day and newly closed days need refreshing.
async function collectMonth({items,post,now},prior,refresh=false) {
  const end=now,start=reportStart(now),moveStart=rollingStart(now),nDays=1+(midnight(now)-start)/DAY;
  const ids=items.map(x=>String(x.id));
  const usable=prior?.vehicles?.length===ids.length &&
    prior.vehicles.every(v=>ids.includes(v.id)) && Date.parse(prior.synced_at)<=now;
  const old=usable?prior:null;
  const sameDay=!!old&&midnight(Date.parse(old.synced_at))===midnight(now);
  const building=!!(old?.more && sameDay && Date.parse(old.range_start)===start);
  const recent=old && !old.more && sameDay && Date.parse(old.range_start)===start && end-Date.parse(old.synced_at)<TTL;
  if(recent&&!refresh)return old;
  const lastEnd=old?Date.parse(old.synced_at):0;
  let to=building?Date.parse(old.cursor):end;
  let from=Math.max(start,midnight(to-1)-4*DAY);
  if(!building && old && lastEnd>=start && midnight(lastEnd)>=from && !old.more)
    from=midnight(lastEnd);
  const vehicleIds=ids.map(x=>/^\d+$/.test(x)&&Number.isSafeInteger(+x)?Number(x):x);
  // Both boundaries are already UTC instants for local midnight in Baku.
  // GlonassSoft applies timezone to the query window AND returns wall times
  // with no offset. Request UTC so moves, daily totals and terminalMessages
  // all refer to the same instants. Convert only at the UI/calendar boundary.
  const base={vehicleIds,timezone:0};
  let events=null,prefix=null,warning;
  const savedFirst=v=>v && instant(v.coverage_from)<=start && instant(v.trips_as_of)>=moveStart &&
    instant(v.trips_as_of)<=instant(v.coverage_to) && instant(v.trips_as_of)<=now && Array.isArray(v.trips);
  const getMoves=async (a,b)=>list(await post('vehicles/moveStop',{...base,from:iso(a),to:iso(b),
    isAddStoppings:false,addressFormat:'[City]'}),'moves');
  const asOf=building?lastEnd:end;
  if(!building && ids.length){
    try{
      events=await getMoves(moveStart,end);
      // Warm rollover uses an already-observed closed first day. Cold starts
      // request an overlapping prefix, never a 31-day moveStop query. The two
      // series own disjoint *start* dates; conflicting fragments fail closed.
      if(moveStart>start && ids.some(id=>events.has(id)&&!savedFirst(old?.vehicles.find(v=>v.id===id))))
        prefix=await getMoves(start,midnight(now)-DAY);
    }catch(e){
      if(!['GPS_NETWORK','GPS_DENIED','GPS_FORMAT'].includes(e.message))throw e;
      warning=e.message;
    }
  }
  async function getDays(a,b){
    return list(await post('vehicles/mileageAndMotohours',{
      ...base,sampling:86400,from:iso(a),to:iso(b)}),'periods');
  }
  let stats=ids.length?await getDays(from,to):new Map();
  // A slice entirely before the first active day can return [] instead of
  // explicit zero rows. Include the first known active day for each missing
  // vehicle, then use only dated periods actually returned by the provider.
  const absent=ids.filter(id=>!stats.get(id)?.length);
  if(building && absent.length){
    const anchors=old.vehicles.filter(v=>absent.includes(v.id))
      .map(v=>v.days.find(d=>d.distance_km>0)?.date).filter(Boolean)
      .map(date=>instant(date+'T00:00:00+04:00')+DAY);
    if(anchors.length){
      const through=Math.min(asOf,start+30*DAY,Math.max(...anchors));
      if(through>to){
        const earlier=await getDays(start,through);
        // Keep the accepted overlap untouched. A partially returned vehicle
        // is not evidence that the whole fleet was stationary.
        if(ids.every(id=>earlier.get(id)?.length)){
          stats=earlier;from=start;
        }else for(const id of absent)if(earlier.get(id)?.length)stats.set(id,earlier.get(id));
      }
    }
  }
  if(ids.length&&!ids.some(id=>stats.has(id)))throw Error('GPS_FORMAT');
  // Backfill a missing historical slice during a later refresh. Keep this
  // separate from the open date to avoid repeatedly fetching all 30 days.
  let repair=null, missing;
  if(old && !building && !old.more && from>start){
    const sets=old.vehicles.map(v=>new Set(v.days.filter(d=>d.distance_km!=null).map(d=>d.date)));
    for(let d=start;d<from;d+=DAY){
      if(sets.some(set=>!set.has(localDay(d)))){missing=d;break}
    }
    if(missing!=null)try{
      repair=list(await post('vehicles/mileageAndMotohours',{...base,sampling:86400,
        from:iso(missing),to:iso(Math.min(missing+5*DAY,from))}),'periods');
    }catch(e){if(!['GPS_NETWORK','GPS_FORMAT'].includes(e.message))throw e;warning='GPS_GAP'}
  }
  const vehicles=ids.map(id=>{
    const prev=old?.vehicles.find(row=>row.id===id);
    const days=new Map((prev?.days||[]).filter(d=>d.date>=localDay(start)&&d.date<=localDay(end) &&
      (d.date<localDay(from)||instant(d.date+'T00:00:00+04:00')>=to)).map(d=>[d.date,d]));
    for(const [key,value] of periods(stats.get(id),from,to))days.set(key,value);
    if(repair)for(const [key,value] of periods(repair.get(id),missing,Math.min(missing+5*DAY,from))){
      if(value.distance_km!=null)days.set(key,value);
    }
    let coverFrom=moveStart;
    let trips;
    if(events?.has(id)){
      trips=moves(events.get(id),moveStart,end);
      if(moveStart>start){
        const prior=savedFirst(prev)?prev.trips:(prefix?.has(id)?moves(prefix.get(id),start,midnight(now)-DAY):null);
        if(prior){
          const first=prior.filter(t=>instant(t.started_at)>=start && instant(t.started_at)<moveStart &&
            instant(t.ended_at)>=instant(t.started_at) && instant(t.ended_at)<=end);
          // A provider that clips a trip at a range boundary can return a
          // second, overlapping fragment. Don't sum it or assert full coverage.
          if(!first.some(t=>instant(t.ended_at)>moveStart && trips.some(r=>r.started_at<t.ended_at))){
            trips=[...first,...trips];coverFrom=start;
          }
        }
      }
    }else{
      const previousFrom=instant(prev?.coverage_from);
      coverFrom=Number.isFinite(previousFrom)?Math.max(start,previousFrom):moveStart;
      trips=(prev?.trips||[]).filter(t=>instant(t.started_at)>=coverFrom);
    }
    return {id,days:[...days.values()].sort((a,b)=>a.date.localeCompare(b.date)),
      trips,coverage_from:iso(coverFrom),coverage_to:iso(asOf),
      trips_as_of:events?.has(id)?iso(end):prev?.trips_as_of??null};
  });
  const more=!!ids.length && from>start && (building || !old || old.more ||
    Date.parse(old.range_start)>start || Date.parse(old.synced_at)<from);
  const incomplete=more||vehicles.some(v=>v.days.filter(d=>d.distance_km!=null).length!==nDays || v.trips_as_of!==iso(asOf) || instant(v.coverage_from)>start);
  return {vehicles,range_start:iso(start),synced_at:iso(asOf),more,cursor:iso(from),
    status:incomplete?'partial':'ok',warnings:warning?[warning]:building?old.warnings:[]};
}

// Persist a single replaceable encrypted summary in private R2. Keys are
// scoped to this installation and account, separately from session tokens.
async function monthFile(env) {
  if(!env.BUCKET||!env.GPS_CACHE_KEY)return null;
  // Older encrypted reports were generated with a second +04:00 shift.
  // Make them unreadable to this build, replacing the same object on refresh.
  const enc=new TextEncoder(), keyName='fleet/rolling-30.v1';
  const raw=await crypto.subtle.digest('SHA-256',enc.encode(JSON.stringify(
    [keyName,'utc-v2',env.GPS_CACHE_KEY,env.GPS_LOGIN,env.GPS_PASSWORD])));
  const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);
  return {
    async read(){
      const object=await env.BUCKET.get(keyName);
      if(!object)return null;
      const bytes=new Uint8Array(await object.arrayBuffer());
      const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12)},key,bytes.slice(12));
      const data=JSON.parse(new TextDecoder().decode(plain));
      return Array.isArray(data?.vehicles)&&Number.isFinite(Date.parse(data.synced_at))?data:null;
    },
    async save(data){
      const iv=crypto.getRandomValues(new Uint8Array(12));
      const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,enc.encode(JSON.stringify(data)));
      const bytes=new Uint8Array(12+cipher.byteLength);
      bytes.set(iv);bytes.set(new Uint8Array(cipher),12);
      await env.BUCKET.put(keyName,bytes);
    },
  };
}

function recentMonth(data,now){
  return data&&!data.more&&Date.parse(data.range_start)===reportStart(now)&&
    midnight(Date.parse(data.synced_at))===midnight(now)&&
    now-Date.parse(data.synced_at)<TTL && now>=Date.parse(data.synced_at);
}

// Keep daily provider totals and exact subperiods separate. Shift boundaries are
// read from the owner's ledger, never from URL parameters supplied by a viewer.
async function dutyReport(report, shifts, run, limit=5){
  if(!Array.isArray(shifts)||!report?.vehicles?.length||report.more)return report;
  const jobs=[];
  let changed=!!report.intervals_more||!!report.intervals_incomplete;
  const vehicles=report.vehicles.map(v=>{
    const rows=shifts.filter(s=>String(s.vehicleId)===String(v.id));
    const days=v.days.map(d=>{
      const from=Date.parse(d.date+'T00:00:00+04:00'),to=Math.min(from+DAY,Date.parse(v.coverage_to||report.synced_at));
      const times=rows.map(s=>[Math.max(from,Date.parse(s.start?.at)),Math.min(to,s.end?Date.parse(s.end.at):to)])
        .filter(([a,b])=>Number.isFinite(b-a)&&b-a>=1000).sort((a,b)=>a[0]-b[0]);
      const spans=[];
      for(const [a,b] of times){
        const prev=spans.at(-1);
        if(prev&&prev[1]>=a)prev[1]=Math.max(prev[1],b);
        else spans.push([a,b]);
      }
      const cached=d.shift_intervals||[];
      if(!spans.length&&!cached.length)return d;
      const result={...d,shift_intervals:[]};
      for(const [a,b] of spans){
        const start=Math.floor(a/1000)*1000,end=Math.floor(b/1000)*1000;
        const old=cached.find(x=>instant(x.started_at)===start&&instant(x.ended_at)===end);
        if(old)result.shift_intervals.push(old);
        else jobs.push({start,end,id:String(v.id),row:result});
      }
      if(result.shift_intervals.length!==cached.length)changed=true;
      return result;
    });
    return {...v,days};
  });
  jobs.sort((x,y)=>y.start-x.start);
  let interrupted=false;
  if(jobs.length){
    try{
      await run(async ({items,post})=>{
        for(const {start,end,id,row} of jobs.slice(0,limit)){
          if(!items.some(c=>String(c.id)===id)||!/^\d{1,15}$/.test(id)){interrupted=true;continue}
          const reply=await post('vehicles/mileageAndMotohours',{
            vehicleIds:[Number(id)],timezone:0,sampling:86400,from:iso(start),to:iso(end)
          });
          const data=list(reply,'periods').get(id);
          const matches=data?.filter(p=>Math.abs(instant(p?.start)-start)<=1000&&Math.abs(instant(p?.end)-end)<=1000);
          // Some devices provide whole-day buckets regardless of the query.
          // Never classify these as work time or subtract them from the day.
          if(matches?.length!==1){interrupted=true;continue}
          const [p]=matches,seconds=(end-start)/1000;
          const engine=metric(p.motohours),idle=metric(p.idlingTime),distance=metric(p.mileage);
          const safeEngine=engine!=null&&engine<=seconds+1?engine:null;
          const safeIdle=idle!=null&&idle<=(safeEngine??seconds)+1?idle:null;
          if(distance==null&&safeEngine==null&&safeIdle==null){interrupted=true;continue}
          row.shift_intervals.push({started_at:iso(start),ended_at:iso(end),distance_km:distance,
            engine_seconds:safeEngine,idle_seconds:safeIdle});
          changed=true;
        }
      });
    }catch{interrupted=true}
  }
  if(!changed&&!jobs.length)return report;
  return {...report,vehicles,intervals_more:!interrupted&&jobs.length>limit,intervals_incomplete:interrupted};
}

return {collectMonth,monthFile,recentMonth,dutyReport}})();
const {workbookRows}=(()=>{
// Small, read-only XLSX importer for the transaction report. No filesystem,
// network access, evaluation of spreadsheet formulas or external XML entities.
const MiB = 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });
function invalid() { throw new Error('LUKOIL_FORMAT'); }
function limit(condition) { if (condition) throw new Error('LUKOIL_SIZE'); }

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});

async function inflate(bytes, size) {
  // Avoid feeding an entire compressed archive into a transform in one write.
  let pos = 0;
  const source = new ReadableStream({
    pull(controller) {
      if (pos >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(pos, pos + 4096));
      pos += 4096;
    },
  });
  const reader = source.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const result = new Uint8Array(size);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      limit(offset + value.length > size);
      result.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (offset !== size) invalid();
  return result;
}

// Accept ordinary single-volume, unencrypted ZIPs. Only requested XML parts
// are read. ZIP64 and multipart archives are intentionally unsupported.
function archive(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  limit(bytes.byteLength > 5 * MiB);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = at => view.getUint16(at, true);
  const u32 = at => view.getUint32(at, true);
  let end = bytes.length - 22;
  const min = Math.max(0, end - 65535);
  while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end+20) !== bytes.length)) end--;
  if (end < min || u32(end+4) !== 0 || u16(end+8) !== u16(end+10)) invalid();
  let dir = u32(end+16), unpacked = 0;
  if (dir + u32(end+12) !== end) invalid();
  const files = new Map(), count = u16(end+10);
  limit(count > 256);
  for (let i = 0; i < count; i++) {
    if (u32(dir) !== 0x02014b50 || u16(dir+34) || (u16(dir+8) & 1)) invalid();
    const length = u16(dir+28);
    unpacked += u32(dir+24);
    limit(length > 1024 || unpacked > 12 * MiB);
    const name = utf8.decode(bytes.subarray(dir+46, dir+46+length));
    if (files.has(name)) invalid();
    files.set(name, dir);
    dir += 46 + length + u16(dir+30) + u16(dir+32);
  }
  if (dir !== end) invalid();
  return async name => {
    const entry = files.get(name);
    if (entry == null) return null;
    const local = u32(entry+42), method = u16(entry+10), size = u32(entry+24);
    const start = local + 30 + u16(local+26) + u16(local+28);
    const stop = start + u32(entry+20);
    if (u32(local) !== 0x04034b50 || u16(local+8) !== method || (u16(local+6) & 1)
        || stop > u32(end+16) || (method !== 0 && method !== 8)
        || utf8.decode(bytes.subarray(local+30, local+30+u16(local+26))) !== name) invalid();
    let data = bytes.subarray(start, stop);
    if (method === 8) data = await inflate(data, size);
    if (data.length !== size) invalid();
    let crc = -1;
    for (let i = 0; i < size; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ data[i]) & 255];
    if ((~crc >>> 0) !== u32(entry+16)) invalid();
    return utf8.decode(data);
  };
}

const named = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"' };
function decode(text) {
  if (!text.includes('&')) return text;
  return text.replace(/&(amp|lt|gt|apos|quot|#x[0-9a-fA-F]{1,6}|#\d{1,7});|&/g, (_, key) => {
    if (!key) invalid();
    return named[key] ?? String.fromCodePoint(Number(key.slice(1).replace(/^x/, '0x')));
  });
}
const attributes = new Map();
function attr(tag, key) {
  // Only called with the fixed attribute names used below.
  if (!attributes.has(key)) {
    attributes.set(key, new RegExp(`\\s${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
  }
  const value = attributes.get(key).exec(tag);
  return value ? decode(value[1] ?? value[2]) : '';
}

// A bounded XML event reader for plain SpreadsheetML, with no DTD support.
function xml(source, root, open, close, content) {
  if (!source) invalid();
  const stack = [];
  let found = false;
  for (let i = 0; i < source.length;) {
    const left = source.indexOf('<', i);
    if (left < 0) {
      if (source.slice(i).trim()) invalid();
      break;
    }
    if (left > i) {
      if (!stack.length && source.slice(i, left).trim()) invalid();
      content?.(stack.at(-1), source.slice(i, left));
    }
    if (source.startsWith('<!--', left)) {
      const end = source.indexOf('-->', left+4);
      if (end < 0) invalid();
      i = end+3;
      continue;
    }
    const right = source.indexOf('>', left+1);
    if (right < 0) invalid();
    limit(right-left > 65536 || stack.length > 64);
    const tag = source.slice(left+1, right).trim();
    i = right + 1;
    if (tag.startsWith('?')) continue;
    const name = /^\/?(?:[\w.-]+:)?([\w.-]+)(?=[\s/]|$)/.exec(tag)?.[1];
    if (!name) invalid();
    if (tag.startsWith('/')) {
      if (stack.pop() !== name) invalid();
      close?.(name);
    } else {
      if (!stack.length) {
        if (found || name !== root) invalid();
        found = true;
      }
      open(name, tag);
      if (tag.endsWith('/')) close?.(name);
      else stack.push(name);
    }
  }
  if (!found || stack.length) invalid();
}

async function firstSheet(read) {
  const book = await read('xl/workbook.xml');
  if (!book) return 'xl/worksheets/sheet1.xml';
  let id;
  xml(book, 'workbook', (name, tag) => {
    // Never silently move a 1904-system date by four years.
    if (name === 'workbookPr' && /^(1|true)$/i.test(attr(tag, 'date1904'))) invalid();
    if (name === 'sheet' && !id) id = attr(tag, 'r:id');
  });
  if (!id) invalid();
  let path;
  xml(await read('xl/_rels/workbook.xml.rels'), 'Relationships', (name, tag) => {
    if (name !== 'Relationship' || attr(tag, 'Id') !== id) return;
    path = attr(tag, 'Target').replace(/^\/xl\//, '');
    if (!/^worksheets\/[\w.-]+\.xml$/.test(path) || attr(tag, 'TargetMode') === 'External') invalid();
  });
  if (!path) invalid();
  return 'xl/' + path;
}

function strings(source) {
  const values = [];
  if (source == null) return values;
  let value = '', phonetic = false;
  xml(source, 'sst', name => {
    if (name === 'si') value = '';
    if (name === 'rPh') phonetic = true;
  }, name => {
    if (name === 'rPh') phonetic = false;
    if (name === 'si') {
      values.push(value);
      limit(values.length > 100000);
    }
  }, (name, text) => {
    if (name === 't' && !phonetic) {
      value += decode(text);
      limit(value.length > 32767);
    }
  });
  return values;
}

function sheet(source, shared) {
  const rows = [];
  let row, type, value, phonetic = false, cells = 0, chars = 0;
  xml(source, 'worksheet', (name, tag) => {
    if (name === 'row') {
      if (row) invalid();
      row = [];
    }
    if (name === 'rPh') phonetic = true;
    if (name !== 'c') return;
    if (!row || value !== undefined) invalid();
    const ref = attr(tag, 'r');
    if (ref) {
      const letters = /^([A-Z]{1,3})[1-9]\d{0,6}$/.exec(ref)?.[1];
      if (!letters) invalid();
      let column = 0;
      for (const letter of letters) column = column * 26 + letter.charCodeAt(0) - 64;
      limit(column > 256);
      if (column <= row.length) invalid();
      while (row.length < column - 1) row.push('');
    }
    type = attr(tag, 't');
    value = '';
  }, name => {
    if (name === 'rPh') phonetic = false;
    if (name === 'c') {
      if (type === 's') {
        if (!/^\d+$/.test(value.trim())) invalid();
        value = shared[Number(value)];
        if (value === undefined) invalid();
      }
      chars += value.length;
      limit(chars > 8 * MiB || row.length >= 256);
      row.push(type === 'e' ? '' : value);
      value = undefined;
    }
    if (name === 'row') {
      cells += row.length;
      if (row.some(Boolean)) rows.push(row);
      limit(cells > 300000 || rows.length > 20000);
      row = undefined;
    }
  }, (name, text) => {
    if (value !== undefined && !phonetic && name === (type === 'inlineStr' ? 't' : 'v')) {
      value += decode(text);
      limit(value.length > 32767);
    }
  });
  return rows;
}

/** Return the first worksheet as strings, including raw Excel 1900 serials.
 * The report parser knows which column contains dates and applies Baku time. */
async function workbookRows(buffer) {
  try {
    if (!(buffer instanceof ArrayBuffer || buffer instanceof Uint8Array)) invalid();
    const read = archive(buffer);
    const path = await firstSheet(read);
    const shared = strings(await read('xl/sharedStrings.xml'));
    return sheet(await read(path), shared);
  } catch (error) {
    if (error?.message === 'LUKOIL_SIZE') throw error;
    invalid();
  }
}

return {workbookRows}})();
const {fuel}=(()=>{
// Port of Dewalla's read-only lukoil_portal.py and FleetRefuel importer.
// The only writes to the portal are login and the report query. Never relay
// arbitrary requests, HTML, headers, PANs, PINs or upstream errors to the UI.

const BASE = 'https://cabinet.lukoil.az/lk/lk_pages/';
const REPORT = 'reports/cards_transactions/';
const MAX_BYTES = 5 * 1024 * 1024;
const DAY = 86400000;
const BAKU = 4 * 3600000;
const day = ms => new Date(ms + BAKU).toISOString().slice(0, 10);
const fail = name => { throw new Error('LUKOIL_' + name); };
const safe = text => String(text ?? '').replace(/[<>\u0000-\u001F]/g, ' ').replace(/\s+/gu, ' ').trim()
  .replace(/\d(?:[ -]?\d){7,}/g, '••••').slice(0, 140);
const norm = text => String(text ?? '').trim().toLowerCase()
  .replace(/i\u0307/g, 'i').replace(/ı/g, 'i').replace(/\s+/gu, ' ');
const digits = s => String(s ?? '').replace(/\D/g, '');

function plate(value) {
  const match = /^([0-9]{2})[ -]?([A-Z]{2})[ -]?([0-9]{3})$/.exec(
    String(value ?? '').trim().toUpperCase().replace(/[–—]/g, '-'));
  return match ? match.slice(1).join('-') : null;
}

function amount(value) {
  let s = String(value ?? '').trim().replace(/\s+/gu, '').replace(/(AZN|₼)$/i, '');
  if (/^[+-]?\d{1,3}(,\d{3})+\.\d+$/.test(s)) s = s.replaceAll(',', '');
  if (/^[+-]?\d{1,3}(\.\d{3})+,\d+$/.test(s)) s = s.replaceAll('.', '');
  if (!/^[+-]?\d{1,12}([,.]\d{1,8})?$/.test(s)) return null;
  return Number(s.replace(',', '.'));
}

// Local time from the portal, including Excel's numeric calendar. Baku has
// used UTC+04:00 without DST since 2016. Respect explicit offsets in ISO dates.
function occurred(value) {
  let s = String(value ?? '').trim();
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const ms = Math.round((Number(s) - 25569) * 86400) * 1000;
    s = new Date(ms).toISOString().slice(0, 19);
  }
  s = s.replace(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/,
    (_, d, m, y) => y + '-' + m.padStart(2, '0') + '-' + d.padStart(2, '0'));
  const m = /^(\d{4}-\d\d-\d\d)(?:[ T](\d{1,2}:\d\d)(:\d\d(?:\.\d+)?)?(Z|[+-]\d\d:?\d\d)?)?$/.exec(s);
  if (!m) return null;
  const local = m[1] + 'T' + (m[2] || '00:00').padStart(5, '0') + (m[3] || ':00');
  const check = Date.parse(local + 'Z');
  if (!Number.isFinite(check) || new Date(check).toISOString().slice(0, 10) !== m[1]) return null;
  const stamp = Date.parse(local + (m[4] || '+04:00'));
  return Number.isFinite(stamp) ? new Date(stamp).toISOString() : null;
}

const fields = {
  number: ['номер карты', 'карта', 'kart nömrəsi', 'card number', 'card'],
  station: ['азс', 'станция', 'yanacaqdoldurma məntəqəsi', 'ydm', 'station'],
  fuel: ['товар', 'топливо', 'вид топлива', 'məhsul', 'fuel', 'product'],
  tx: ['номер транзакции', 'номер операции', 'əməliyyat nömrəsi', 'transaction id', 'transaction number', 'id'],
  date: ['дата и время', 'дата операции', 'дата', 'tarix və vaxt', 'date', 'date and time', 'datetime'],
  liters: ['количество', 'литры', 'объем', 'miqdar', 'liters', 'quantity'],
  azn: ['сумма продажи', 'сумма', 'satış məbləği', 'amount', 'sale amount', 'amount_azn'],
  holder: ['держатель карты', 'kart sahibi', 'card holder', 'cardholder'],
  plate: ['госномер', 'номер авто', 'гос. номер', 'гос.номер', 'номер машины', 'номер автомобиля', 'dövlət nömrə nişanı', 'avtomobil nömrəsi', 'plate', 'vehicle_plate', 'license plate'],
  type: ['тип транзакции', 'əməliyyat növü', 'transaction type'],
};
const names = new Map(Object.entries(fields).flatMap(([k, values]) => values.map(v => [norm(v), k])));
const required = ['number', 'station', 'fuel', 'tx', 'date', 'liters', 'azn'];
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const unescapeText = s => s.replace(/&(amp|lt|gt|quot|apos|nbsp|#(?:\d{1,7}|x[a-f\d]{1,6}));/gi,
  (_, k) => {
    if (k[0] !== '#') return entities[k.toLowerCase()];
    const n = Number(k.slice(1).replace(/^x/i, '0x'));
    return n <= 0x10ffff ? String.fromCodePoint(n) : '';
  });
const attribute = (tag, name) => {
  const found = new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i').exec(tag);
  return found ? unescapeText(found[1] ?? found[2] ?? found[3]) : '';
};
const visible = html => unescapeText(html.replace(/<[^<>]{0,2048}>/g, ' ')).replace(/\s+/gu, ' ').trim();

// Portal responses can include other tables, totals, and page navigation.
// Only the #report table is the transaction ledger in a model.php response.
// A user's standalone HTML need not preserve the table id.
function transactionsTable(html, fromModel) {
  let start, depth = 0;
  for (const match of html.matchAll(/<\/?table\b[^<>]{0,2048}>/gi)) {
    const tag = match[0];
    if (start == null) {
      if (tag[1] !== '/' && attribute(tag, 'id') === 'report') {
        start = match.index;
        depth = 1;
      }
    } else if (tag[1] !== '/') depth++;
    else if (!--depth) return html.slice(start, match.index + tag.length);
  }
  if (fromModel || start != null) fail('FORMAT');
  return html;
}

// No DOM and no evaluation of report markup. Only the registry parser needs
// anchors. Other fields, including any card PIN column, never enter the result.
function htmlRows(html, registry = false) {
  const rows = [];
  let row, cell, count = 0;
  for (const token of html.matchAll(/<[^<>]{0,2048}>|[^<]+/g)) {
    const part = token[0];
    if (/^<tr[\s>]/i.test(part)) row = [];
    else if (!row) continue;
    else if (/^<t[dh][\s>]/i.test(part)) cell = { text: '' };
    else if (/^<\/tr\s*>/i.test(part)) {
      if (row.length) rows.push(row);
      row = cell = null;
    } else if (cell) {
      if (/^<\/t[dh]\s*>/i.test(part)) {
        if (row.length >= 100 || ++count > 200000) fail('SIZE');
        cell.text = unescapeText(cell.text).replace(/\s+/gu, ' ').trim();
        row.push(registry ? cell : cell.text);
        cell = null;
      } else if (part[0] !== '<') {
        if (cell.text.length + part.length > 4096) fail('SIZE');
        cell.text += part;
      } else if (/^<br[\s/>]/i.test(part)) cell.text += ' ';
      else if (registry && /^<a\s/i.test(part) && !cell.href) cell.href = attribute(part, 'href');
    }
  }
  return rows;
}

// Determine the delimiter from the actual heading, ignoring any title rows.
function csvRows(text) {
  const lines = text.slice(0, 16000).split(/\r?\n/, 12);
  const sep = [';', '\t', ','].find(delimiter => lines.some(line =>
    line.split(delimiter).filter(s => names.has(norm(s.replaceAll('"', '')))).length >= required.length));
  if (!sep) fail('FORMAT');
  const rows = [];
  let row = [], cell = '', quoted = false, cells = 0;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? '\n';
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; }
      else if (quoted || cell.length === 0) quoted = !quoted;
      else cell += ch;
    } else if (!quoted && (ch === sep || ch === '\n' || ch === '\r')) {
      if (++cells > 200000 || row.length >= 100) fail('SIZE');
      row.push(cell.trim());
      cell = '';
      if (ch !== sep) {
        if (row.some(Boolean)) rows.push(row);
        row = [];
      }
    } else cell += ch;
    if (cell.length > 4096) fail('SIZE');
  }
  if (quoted) fail('FORMAT');
  return rows;
}

function payload(text, field) {
  let parsed;
  try { parsed = JSON.parse(text.trim()); } catch { fail('REPORT'); }
  if (parsed?.returnCode !== 'OK' || typeof parsed[field] !== 'string') fail('REPORT');
  if(field==='rows'){
    // The connector reads a single ledger result. A cabinet that explicitly
    // announces further pages has NOT returned a complete report. Never
    // follow arbitrary links or present that first page as the whole ledger.
    const pag=parsed.pagination&&typeof parsed.pagination==='object'?parsed.pagination:parsed;
    const more=v=>v===true||v===1||v==='true'||v==='1';
    if(more(parsed.hasMore)||more(pag.hasMore)||more(pag.has_more)||
       (Number.isSafeInteger(Number(pag.totalPages))&&Number(pag.totalPages)>1)){
      fail('REPORT');
    }
  }
  return parsed[field];
}

function reportRows(input) {
  if (typeof input !== 'string') fail('FORMAT');
  if (input.length > MAX_BYTES) fail('SIZE');
  let text = input.trim();
  if (text.startsWith('{')) return htmlRows(transactionsTable(payload(text, 'rows'), true));
  return text.startsWith('<') ? htmlRows(transactionsTable(text, false)) : csvRows(text);
}

function readRows(rows) {
  let columns, header = 0;
  for (const row of rows.slice(0, 12)) {
    header++;
    const indexes = {};
    row.forEach((v, i) => {
      const field = names.get(norm(v));
      if (field) indexes[field] = i;
    });
    if (required.every(k => k in indexes)) { columns = indexes; break; }
  }
  if (!columns) fail('FORMAT');
  const sales = new Map();
  let skipped = 0;
  for (const row of rows.slice(header)) {
    const get = k => String(row[columns[k]] ?? '').trim();
    const tx = get('tx');
    if (!row.some(Boolean) || /^(итого|total|cəmi|yekun)/i.test(get('number')) ||
        /^(итого|total|cəmi|yekun)/i.test(tx)) continue;
    if (!tx && !get('date')) continue; // totals footer
    const liters = amount(get('liters')), azn = amount(get('azn'));
    const at = occurred(get('date'));
    if (!tx || !at || liters == null || azn == null) { skipped++; continue; }
    // Same ledger as FleetRefuel: gross sale amounts only. Never count a
    // refund, reversal, or discount as fuel purchased.
    if (liters <= 0 || azn < 0 || /возврат|отмен|сторно|refund|reversal|void|ləğv|qaytar/i.test(get('type'))) continue;
    const raw = get('number');
    // Never use the final digits of an Excel exponent as a card suffix.
    const card = /^\d+[.,]?\d*e[+-]?\d+$/i.test(raw) ? '' :
      /^[\d\s-]{8,32}$/.test(raw) ? digits(raw) : raw;
    const sale = {
      card, at, liters, azn,
      plate: plate(get('plate')) ?? plate(get('holder')),
      station: safe(get('station')), fuel: safe(get('fuel')) || 'Топливо',
    };
    if (sales.has(tx)) {
      if (JSON.stringify(sale) !== JSON.stringify(sales.get(tx))) fail('FORMAT');
      continue;
    }
    sales.set(tx, sale);
  }
  if (!sales.size && skipped) fail('FORMAT');
  return {sales, skipped};
}

function normalize({sales, skipped}, registry = [], balance = null, warnings = new Set()) {
  const cards = new Map(), refuels = [];
  if (skipped) warnings.add('LUKOIL_SKIPPED');
  const known = new Map();
  for (const item of registry) {
    cards.set(item.number, item);
    const suffix = item.number.slice(-4);
    known.set(suffix, known.has(suffix) ? null : item.number);
  }
  const plateSets = new Map();
  for (const sale of sales.values()) {
    if (!sale.card || digits(sale.card).length < 4) continue;
    // Some reports mask all but the suffix. Match these against the registry
    // only when the visible digits identify a single card on this account.
    if (/^[•*xX\s-]*\d{4}$/.test(sale.card)) {
      const suffix = digits(sale.card);
      if (known.has(suffix) && !known.get(suffix)) {
        warnings.add('LUKOIL_AMBIGUOUS_CARD');
        continue;
      }
      sale.card = known.get(suffix) || suffix;
    }
    if (!cards.has(sale.card)) cards.set(sale.card, {number: sale.card});
    if (sale.plate) {
      if (!plateSets.has(sale.card)) plateSets.set(sale.card, new Set());
      plateSets.get(sale.card).add(sale.plate);
    }
  }
  const suffixes = new Map();
  for (const card of cards.values()) {
    card.suffix = digits(card.number).slice(-4);
    if (suffixes.has(card.suffix)) {
      suffixes.set(card.suffix, null);
      warnings.add('LUKOIL_AMBIGUOUS_CARD');
    } else suffixes.set(card.suffix, card);
  }
  const items = [];
  for (const card of cards.values()) {
    const candidates = plateSets.get(card.number);
    const vehicle_plate = card.plate ?? (candidates?.size === 1 ? [...candidates][0] : null);
    items.push({suffix: card.suffix, card_id: card.id ?? null, vehicle_plate,
      vehicle_group: card.group ?? null, status: card.status ?? null, limits: card.limits ?? []});
  }
  for (const [tx, sale] of sales) {
    const card = cards.get(sale.card);
    const suffix = card?.suffix ?? null;
    const id = /^[\w.-]{1,40}$/.test(tx) && tx !== sale.card && !/\d(?:[.-]?\d){12,}/.test(tx)
      ? tx : 'sale-' + refuels.length;
    refuels.push({
      id, vehicle_id: null, vehicle_plate: sale.plate ?? null, vehicle_name: null,
      card_number: suffix ? '•••• ' + suffix : null, card_id: card?.id ?? null,
      card_suffix: suffix, suffix, occurred_at: sale.at, station: sale.station,
      fuel_type: sale.fuel, liters: sale.liters, amount_azn: sale.azn,
    });
  }
  refuels.sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
  return {
    refuels, cards: items, card_count: items.length, available: items.length > 0 || balance != null,
    balance, account_balance_azn: balance, synced_at: new Date().toISOString(),
    skipped, warnings: [...warnings],
  };
}

/** UTF-8 RU/AZ/EN CSV, TSV, HTML or the cabinet's JSON report. */
function parseReport(text) {
  return normalize(readRows(reportRows(text)));
}

/** First sheet of a bounded OOXML file. Dates follow the Excel 1900 system. */
async function parseWorkbook(buffer) {
  return normalize(readRows(await workbookRows(buffer)));
}

function portalURL(path, base = BASE, landing = false) {
  let url;
  try { url = new URL(path, base); } catch { fail('FORMAT'); }
  // Login may land on the host's /lk/ entry page. Never replay credentials
  // or send cookies to an HTTP endpoint or a different origin.
  const allowedLanding = landing && url.origin === new URL(BASE).origin &&
    /^\/(lk\/)?(index\.php)?$/.test(url.pathname);
  if ((!url.href.startsWith(BASE) && !allowedLanding) || url.username || url.password) fail('FORMAT');
  return url;
}

async function bodyText(response) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(response.headers.get('content-type'))?.[1];
  let decoder;
  try { decoder = new TextDecoder(charset || 'utf-8', {fatal: true}); }
  catch { fail('FORMAT'); }
  const decode = (value, stream) => {
    try { return decoder.decode(value, {stream}); }
    catch { fail('FORMAT'); }
  };
  let n = 0, text = '';
  for (;;) {
    const {value, done} = await reader.read();
    if (done) return text + decode(undefined, false);
    n += value.byteLength;
    if (n > MAX_BYTES) { await reader.cancel(); fail('SIZE'); }
    text += decode(value, true);
  }
}

function saveCookies(jar, headers) {
  const values = headers.getSetCookie?.() ?? headers.getAll?.('Set-Cookie') ??
    (headers.get('Set-Cookie') || '').split(/,(?=\s*[^;,= ]+=)/);
  for (const entry of values) {
    const first = entry.split(';', 1)[0].trim();
    const i = first.indexOf('=');
    if (i <= 0) continue;
    const name = first.slice(0, i);
    if (first.length === i + 1 || /;\s*max-age=0\b/i.test(entry)) jar.delete(name);
    else jar.set(name, first);
  }
}

const LOGIN = 'index/model.php?login';
const transient = new Set([408, 500, 502, 503, 504, 520, 521, 522, 523, 524]);
// Keep only a closed vocabulary of transport/result codes. No provider text,
// upstream URL, request field, cookie or card identifier belongs in diagnostics.
const safeStage = /^step[1-9]\d{0,2}_(?:tls|dns|timeout|refused|socket|fetch|budget|redirect|auth|challenge|report|format|size|rate|[1-5]\d\d)$/;
const stageError = (kind, step, reason) => Object.assign(new Error('LUKOIL_' + kind),
  {stage: 'step' + step + '_' + reason});
const network = (step, reason, retryable = false) => Object.assign(
  new Error('LUKOIL_NETWORK'), {stage: 'step' + step + '_' + reason, retryable});

// Node fetch wraps TLS/DNS/socket problems in a TypeError("fetch failed").
// Return only a safe diagnostic category, never its cause, URL or headers.
function transportError(error, signal, step) {
  const hint = [error?.name, error?.code, error?.message,
    error?.cause?.code, error?.cause?.message].join(' ');
  if (/UNABLE_TO_(?:VERIFY|GET_ISSUER)|SELF_SIGNED|CERT_|ERR_SSL|ERR_TLS|certificate|\bTLS\b|\bSSL\b/i.test(hint))
    return network(step, 'tls');
  if (signal.aborted || /timed?\s*out|ETIMEDOUT/i.test(hint)) return network(step, 'timeout', true);
  if (/ENOTFOUND|EAI_AGAIN/.test(hint)) return network(step, 'dns', true);
  if (/ECONNREFUSED/.test(hint)) return network(step, 'refused', true);
  if (/ECONNRESET|EPIPE|UND_ERR_SOCKET|terminated/.test(hint)) return network(step, 'socket', true);
  return network(step, 'fetch', true);
}

function challenge(text) {
  return /<input\b[^>]{0,1000}\b(?:name|id|autocomplete)\s*=\s*["']?(?:otp|captcha|sms-?code|one-time-code)\b/i.test(text) ||
    /<(?:div|iframe)\b[^>]{0,1000}\b(?:g-recaptcha|h-captcha|cf-turnstile)\b/i.test(text);
}

async function exchange(fetcher, budget, cookies, url, fields) {
  const ms = Math.min(45000, budget.deadline - Date.now());
  if (ms < 1) throw network(budget.count + 1, 'timeout');
  if (budget.count >= budget.max) throw network(budget.count, 'budget');
  const step = ++budget.count, signal = AbortSignal.timeout(ms);
  const headers = {};
  if (cookies.size) headers.cookie = [...cookies.values()].join('; ');
  if (fields) headers['content-type'] = 'application/x-www-form-urlencoded';
  let response;
  try {
    response = await fetcher(url.href, {
      method: fields ? 'POST' : 'GET', headers, redirect: 'manual', signal,
      body: fields ? new URLSearchParams(fields).toString() : undefined,
    });
    if (response.ok || response.status < 400) saveCookies(cookies, response.headers);
    if (response.ok) return {text: await bodyText(response), url};
    await response.body?.cancel();
  } catch (e) {
    if (e?.message === 'LUKOIL_FORMAT' || e?.message === 'LUKOIL_SIZE') throw e;
    throw transportError(e, signal, step);
  }
  const code = response.status;
  if (code >= 300 && code < 400) {
    const location = response.headers.get('location');
    if (!location || (fields && ![301, 302, 303].includes(code))) throw network(step, 'redirect');
    return {location};
  }
  if (code === 401 || code === 403) throw stageError('AUTH', step, code);
  if (code === 429) throw stageError('RATE', step, code);
  throw network(step, code, transient.has(code));
}

// The report updates the active page on the server. As in lukoil_portal.py,
// keep a fresh cookie jar per session. A transient read may be repeated once.
// The sign-in POST, an auth challenge and certificate errors are never retried.
async function openSession(fetcher, budget, login, password) {
  const cookies = new Map();
  async function request(path, fields) {
    budget.phase = path === 'index/index.php' ? 'landing' : path === LOGIN ? 'login' :
      path === REPORT ? 'report' : path === REPORT + 'model.php' ? 'purchases' :
      path === 'index/main_page.php' ? 'balance' :
      path === 'fuel_cards/cards/model.php?load' ? 'registry' : 'limits';
    let url = portalURL(path);
    for (let hop = 0; hop <= 4; hop++) {
      let result;
      try { result = await exchange(fetcher, budget, cookies, url, fields); }
      catch (e) {
        if (!e.retryable || path === LOGIN || !budget.retries ||
            budget.deadline - Date.now() <= 1500) throw e;
        budget.retries--;
        await new Promise(resolve => setTimeout(resolve, 300));
        result = await exchange(fetcher, budget, cookies, url, fields);
      }
      if (result.location) {
        fields = undefined;
        url = portalURL(result.location, url, path === LOGIN || path === 'index/index.php');
        continue;
      }
      if (challenge(result.text)) throw stageError('AUTH', budget.count, 'challenge');
      if (path !== 'index/index.php' && /password-input/i.test(result.text)) fail('AUTH');
      return result;
    }
    throw network(budget.count, 'redirect');
  }
  const page = await request('index/index.php');
  if (/password-input/i.test(page.text)) {
    const response = await request(LOGIN, {login: login.trim(), 'password-input': password});
    if (response.text.trimStart().startsWith('{')) {
      let value;
      try { value = JSON.parse(response.text); } catch { fail('AUTH'); }
      if (value?.captcha || value?.otpRequired) throw stageError('AUTH', budget.count, 'challenge');
      if (value?.success === false || value?.success === 'false' ||
          (value?.returnCode != null && value.returnCode !== 'OK')) fail('AUTH');
    }
  }
  return request;
}

function readRegistry(html) {
  const rows = htmlRows(html, true);
  let cols, head;
  for (head = 0; head < Math.min(rows.length, 10); head++) {
    const labels = rows[head].map(cell => norm(cell.text));
    cols = {
      number: labels.findIndex(s => /номер карты|kart nömrəsi|card number/.test(s)),
      group: labels.findIndex(s => /группа карт|карточная группа|card group|kart qrupu/.test(s)),
      status: labels.findIndex(s => /статус|status/.test(s)),
      limits: labels.findIndex(s => /лимит|limit/.test(s)),
      plate: labels.findIndex(s => names.get(s) === 'plate'),
      holder: labels.findIndex(s => names.get(s) === 'holder'),
    };
    if (cols.number >= 0) break;
  }
  if (!cols || cols.number < 0) fail('FORMAT');
  const cards = [];
  for (const row of rows.slice(head + 1)) {
    const number = digits(row[cols.number]?.text);
    if (!/^\d{8,19}$/.test(number) || /[•*xX]/.test(row[cols.number]?.text)) continue;
    const card = {
      number, status: safe(row[cols.status]?.text) || null,
      group: cols.group >= 0 ? safe(row[cols.group]?.text) || null : null,
      plate: plate(row[cols.plate]?.text) ?? plate(row[cols.holder]?.text),
    };
    cards.push(card);
    const href = row[cols.limits]?.href;
    if (!href) continue;
    try {
      const url = portalURL(href, BASE + 'fuel_cards/cards/');
      const id = url.searchParams.get('cardId');
      const pan = digits(url.searchParams.get('cardNumber') ?? number);
      const path = url.pathname;
      if (!/^\d{1,12}$/.test(id) || pan !== number || id === number ||
          !/^\/lk\/lk_pages\/(?:[\w-]+\/)*[\w-]*limit[\w-]*(?:\/[\w-]+)*(?:\/|\.php)?$/i.test(path)) continue;
      if ([...url.searchParams.keys()].some(k => !['mode', 'cardId', 'cardNumber', 'accountId'].includes(k))) continue;
      if (url.searchParams.has('mode') && url.searchParams.get('mode') !== 'one_card') continue;
      card.id = id;
      card.url = url;
    } catch { /* Missing/changed detail links must not prevent purchases loading. */ }
  }
  if (!cards.length) fail('FORMAT');
  return cards;
}

function accountTypes(html) {
  const names = new Map();
  let type = '', level = 0;
  for (const match of String(html ?? '').matchAll(/<[^<>]{0,2048}>|[^<]+/g)) {
    const s = match[0];
    if (/^<div[\s>]/i.test(s)) {
      if (level) level++;
      else if (attribute(s, 'class').split(/\s+/).includes('account-type-block')) {
        type = attribute(s, 'data-account-type-id');
        level = 1;
      }
    } else if (level && /^<\/div\s*>/i.test(s)) {
      if (!--level) type = '';
    } else if (type && s[0] !== '<' && s.trim()) {
      names.set(type, safe(unescapeText(s)));
      type = '';
    }
  }
  return names;
}

async function readLimits(request, card) {
  const detail = await request(card.url);
  const api = portalURL('model.php', detail.url);
  api.search = new URLSearchParams({
    mode: 'one_card', accountId: '', cardId: card.id, cardNumber: card.number,
  });
  const result = JSON.parse((await request(api)).text);
  if (result?.success !== true || !Array.isArray(result.limitsData)) fail('FORMAT');
  const types = accountTypes(result.accountTypes);
  const fields = new Map([['dayLimit', 'day'], ['weekLimit', 'week'], ['monthLimit', 'month']]);
  const optionalNumber = value => {
    if (value == null || value === '') return null;
    const n = amount(value);
    if (n == null) fail('FORMAT');
    return n;
  };
  return result.limitsData.filter(limit => limit && typeof limit === 'object' && !Array.isArray(limit)).map(limit => {
    const period = fields.get(limit.period);
    const usage = Object.fromEntries([...fields.values()].map(k => [k, optionalNumber(limit.chargesData?.[k])]));
    const value = optionalNumber(limit.value);
    const limit_value = value > 0 ? value : null;
    const spent = usage[period] ?? null;
    return {
      fuel_type: types.get(String(limit.accountTypeId)) ?? 'Топливо', period: period ? limit.period : null,
      unit: limit.type === 'LITERS' ? 'л' : 'AZN', limit_value, spent,
      remaining: limit_value != null && spent != null ? Number((limit_value - spent).toFixed(8)) : null,
      usage_by_period: usage,
    };
  });
}

// A failed secondary snapshot must never hide an already-read sales report.
// Stop immediately on blocked/expired sessions, even when the report succeeded.
async function snapshot(request, warnings) {
  let balance = null, registry = [];
  try {
    const home = visible((await request('index/main_page.php')).text);
    const match = /(?:баланс|balance|balans)\s*:?\s*([+-]?[\d\s.,]+)\s*(?:AZN|₼)/i.exec(home);
    if (match) balance = amount(match[1]);
  } catch (e) {
    if (e.message === 'LUKOIL_AUTH' || e.message === 'LUKOIL_RATE') throw e;
  }
  if (balance == null) warnings.add('LUKOIL_BALANCE');
  try {
    const data = await request('fuel_cards/cards/model.php?load');
    registry = readRegistry(payload(data.text, 'html'));
  } catch (e) {
    if (e.message === 'LUKOIL_AUTH' || e.message === 'LUKOIL_RATE') warnings.add(e.message);
    warnings.add('LUKOIL_REGISTRY');
  }
  // The cabinet stores active page state server-side. Keep requests sequential.
  for (const card of registry) {
    if (!card.url) { warnings.add('LUKOIL_LIMITS'); continue; }
    try { card.limits = await readLimits(request, card); }
    catch (e) {
      warnings.add('LUKOIL_LIMITS');
      if (e.message === 'LUKOIL_AUTH' || e.message === 'LUKOIL_RATE') {
        warnings.add(e.message);
        break;
      }
      if (e.message === 'LUKOIL_NETWORK') break;
    }
  }
  return {balance, registry};
}

/** Fetch one rolling year, then a separate snapshot as in the original app.
 * local:true allows 45 seconds per request and 3 minutes total. It does not
 * weaken TLS or enable any new endpoints. Cache only the normalized result. */
async function fuel({login, password, local = false, timeoutMs = local ? 180000 : 20000} = {}, fetcher = fetch) {
  if (typeof login !== 'string' || !login.trim() || typeof password !== 'string' || !password ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) fail('CONFIG');
  const budget = {deadline: Date.now() + timeoutMs, count: 0, max: local ? 240 : 40, retries: 2};
  const warnings = new Set();
  try {
    const request = await openSession(fetcher, budget, login, password);
    await request(REPORT);
    const now = Date.now();
    const purchase_window = {from:day(now - 365 * DAY), to:day(now)};
    const data = await request(REPORT + 'model.php', {
      cardId: '', posTrxType: '', siteId: '',
      dateStart: purchase_window.from, timeStart: '00:00',
      dateEnd: purchase_window.to, timeEnd: '23:59',
    });
    const parsed = readRows(htmlRows(transactionsTable(payload(data.text, 'rows'), true)));
    let balance = null, registry = [];
    try {
      const fresh = await openSession(fetcher, budget, login, password);
      ({balance, registry} = await snapshot(fresh, warnings));
    } catch (e) {
      if (e.message === 'LUKOIL_AUTH' || e.message === 'LUKOIL_RATE') warnings.add(e.message);
      warnings.add('LUKOIL_BALANCE');
      warnings.add('LUKOIL_REGISTRY');
    }
    // Snapshot dates bound the query, not the first/last transaction. A current
    // fleet card registry cannot provide a vehicle for an old transaction.
    return {...normalize(parsed, registry, balance, warnings), purchase_window};
  } catch (e) {
    if (/^LUKOIL_(AUTH|NETWORK|REPORT|FORMAT|SIZE|RATE)$/.test(e?.message)) {
      const error = new Error(e.message);
      if (safeStage.test(e.stage)) error.stage = e.stage;
      else if (budget.count && e.message !== 'LUKOIL_NETWORK')
        error.stage = 'step' + budget.count + '_' + e.message.slice(7).toLowerCase();
      if (budget.phase) error.phase = budget.phase;
      throw error;
    }
    fail('NETWORK');
  }
}

return {fuel}})();
const {crewRequest,fleetAccess,prepareDrivers}=(()=>{
// Private R2 store, conditional writes and immutable first owner key.
const base='crew/v1/', OWNER=base+'owner', LEDGER=base+'records', owners=new WeakMap();
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
  'Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer'};
const reply=(x,status=200)=>Response.json(x,{status,headers});
const iso=n=>new Date(n).toISOString();
const internalOwner='fleet:owner';
const plateLogin=v=>String(v||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
const norm=v=>String(v||'').toUpperCase().replace(/[-\s]/g,'');
class Notice extends Error {
  constructor(code,message,status){super(message);this.code=code;this.status=status;}
}
function check(ok,code,message,status=400){if(!ok)throw new Notice(code,message,status);}
function word(v,max=100,optional=false){
  const value=typeof v==='string'?v.trim():'';
  check((optional||value)&&value.length<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value),'FIELD','Проверьте длину и формат полей.');
  return value;
}
function amount(x,max,integer=false){
  check(Number.isFinite(x)&&x>=0&&x<=max&&(!integer||Number.isInteger(x)),'VALUE','Проверьте числовое значение.');
  return x;
}
const odo=v=>amount(v,9999999,true);
async function commit(bucket,key,value,onlyIf){
  for(let n=0;;n++)try{return await bucket.put(key,value,{onlyIf});}
  catch(e){
    if(n>=2||!(e?.status===429||/429|rate limit|too many requests/i.test(e?.message||'')))throw e;
    await new Promise(resolve=>setTimeout(resolve,1100*(n+1)));
  }
}
async function ownerId(bucket,bootstrap){
  if(owners.has(bucket))return owners.get(bucket);
  let row=await bucket.get(OWNER);
  if(!row&&(bucket.head?await bucket.head(LEDGER):await bucket.get(LEDGER))){
    row=await bucket.get(OWNER);
    if(!row)throw Error('Owner unavailable');
  }
  if(!row&&bootstrap){
    // Bootstrap on owner's first authenticated visit before the private Site is shared.
    const written=await commit(bucket,OWNER,bootstrap,{etagDoesNotMatch:'*'});
    if(written){owners.set(bucket,bootstrap);return bootstrap;}
    row=await bucket.get(OWNER);
    if(!row)throw Error('Owner unavailable');
  }
  if(!row)return null;
  const id=await row.text();
  if(!id)throw Error('Owner unavailable');
  owners.set(bucket,id);return id;
}
async function fleetAccess(request,env,actor){
  // The trusted actor is passed by the server, never taken from HTTP metadata.
  if(actor!=null)return actor.role==='owner';
  const uid=request.headers.get('oai-authenticated-user-id');
  if(env.FLEET_LOCAL===true)return uid==='local';
  if(!env.BUCKET)return !env.ASSETS;
  try{const id=await ownerId(env.BUCKET);return !id||(id!==internalOwner&&uid===id);}catch{return false;}
}
async function body(request){
  check(/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||''),'CONTENT_TYPE','Ожидается JSON.',415);
  const large=()=>new Notice('TOO_LARGE','Уменьшите снимок до 1,5 МБ.',413);
  if(+request.headers.get('content-length')>2250000)throw large();
  const stream=request.body?.getReader(),decode=new TextDecoder();
  let text='',bytes=0;
  if(stream)while(true){
    const {value,done}=await stream.read();if(done)break;
    bytes+=value.length;
    if(bytes>2250000){await stream.cancel();throw large();}
    text+=decode.decode(value,{stream:true});
  }
  let obj;
  try{obj=JSON.parse(text+decode.decode());}catch{}
  check(obj&&typeof obj==='object'&&!Array.isArray(obj),'JSON','Проверьте данные отправки.');
  return obj;
}
// Validate and strip application/EXIF segments before storing camera frames.
async function image(uri){
  const valid=x=>check(x,'PHOTO','Выберите фотографию одометра в формате JPEG до 1,5 МБ.');
  const prefix='data:image/jpeg;base64,';
  valid(typeof uri==='string'&&uri.startsWith(prefix));
  let raw;
  try{raw=atob(uri.slice(prefix.length));}catch{valid(false);}
  valid(raw.length>60&&raw.length<=1572864);
  const bytes=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
  const u=i=>bytes[i]*256+bytes[i+1];
  valid(u(0)===0xffd8&&u(bytes.length-2)===0xffd9);
  let frame=false,scan=false,offset=2,used=2;
  while(offset+4<bytes.length){
    valid(bytes[offset]===255);
    const kind=bytes[offset+1],len=u(offset+2);
    valid(len>=2&&offset+2+len<=bytes.length);
    if([0xc0,0xc1,0xc2].includes(kind)){
      const w=u(offset+7),h=u(offset+5);
      valid(len>=8&&w>=16&&h>=16&&w*h<=20000000);
      frame=true;
    }
    if(kind===0xda){
      valid(frame);bytes.copyWithin(used,offset);used+=bytes.length-offset;scan=true;break;
    }
    if(!(kind>=0xe0&&kind<=0xef||kind===0xfe)){
      bytes.copyWithin(used,offset,offset+len+2);used+=len+2;
    }
    offset+=len+2;
  }
  valid(scan);
  const content=bytes.subarray(0,used);
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',content));
  return {id:Array.from(digest,x=>x.toString(16).padStart(2,'0')).join(''),content};
}
function scope(records,id,email,owner,actor){
  if(actor?.role==='driver'){
    const account=activeAccounts(records).find(a=>a&&a.driverId===actor.driverId&&a.login===actor.login&&a.vehicleId===actor.vehicleId);
    check(account,'FORBIDDEN','Доступ водителя отозван или машина изменилась.',403);
    const drivers=records.drivers.filter(d=>d.id===account.driverId);
    const shifts=records.shifts.filter(s=>s.driverId===account.driverId&&s.vehicleId===account.vehicleId&&plateLogin(s.plate)===account.login);
    return {role:'driver',passwordLogin:true,userId:id,drivers,shifts};
  }
  const admin=actor?.role==='owner'||(owner!==internalOwner&&id===owner);
  const accounts=actor&&admin?activeAccounts(records):[];
  const drivers=admin?(actor?records.drivers.map(d=>({...d,plateAccount:accounts.some(a=>a?.driverId===d.id)})):records.drivers):records.drivers.filter(d=>!d.disabled&&email&&d.email===email);
  const selected=new Set(drivers.map(d=>d.id));
  const shifts=admin?records.shifts:records.shifts.filter(s=>selected.has(s.driverId));
  return {role:admin?'owner':drivers.length?'driver':'pending',userId:id,drivers,shifts,...(actor?{passwordLogin:true}:{})};
}
// Quotas belong to the card provider. The crew ledger is never a quota source.
function quotaOf(d,report){
  const at=report?.synced_at;
  if(!Array.isArray(report?.cards)||typeof at!=='string'||!Number.isFinite(Date.parse(at)))return null;
  const origin=report.saved_source;
  // A file or pasted table can provide receipts, but no verified card limit.
  if(origin!=null&&!['auto','pc'].includes(origin))return null;
  const plate=norm(d.plate);
  if(!plate)return null;
  const cards=report.cards.filter(c=>norm(c?.vehicle_plate)===plate);
  if(cards.length!==1||!Array.isArray(cards[0].limits))return null;
  for(const period of ['monthLimit','weekLimit','dayLimit']){
    const matches=cards[0].limits.filter(q=>q?.period===period);
    if(!matches.length)continue;
    if(matches.length>1)return null;
    const {limit_value:limit,remaining,unit,spent}=matches[0];
    if(!Number.isFinite(limit)||limit<=0||!Number.isFinite(remaining)||remaining>limit||
       !['AZN','л'].includes(unit)||spent!=null&&(!Number.isFinite(spent)||spent<0||Math.abs(limit-spent-remaining)>.0001))continue;
    return {limit,remaining,unit:unit==='AZN'?'₼':'л',period,at,source:'LUKOIL',saved:!!(origin||report.saved_error)};
  }
  return null;
}
function view(data,report){
  const reading=e=>e?{at:e.at,km:e.km,fuel:e.fuel,photo:e.photo,receivedAt:e.receivedAt,...(e.scan?{scan:e.scan}:{}),...(e.note?{note:e.note}:{})}:null;
  // Whitelist the public driver shape: old per-profile overrides remain private.
  const profile=d=>({id:d.id,name:d.name,plate:d.plate,vehicleId:d.vehicleId,model:d.model,
    disabled:d.disabled,email:d.email,updatedAt:d.updatedAt,plateAccount:d.plateAccount,routeGoals:d.routeGoals||null,quota:quotaOf(d,report)});
  return {...data,...(data.role==='pending'?{}:{driverEventVersion:1}),drivers:data.drivers.map(profile),shifts:data.shifts.map(s=>({...s,start:reading(s.start),end:reading(s.end)}))};
}
function editDriver(records,input,stamp){
  const prev=input.id?records.drivers.find(d=>d.id===input.id):null;
  check(!input.id||prev,'DRIVER','Водитель не найден.',404);
  const info={...prev,...input};
  const vehicleId=word(String(info.vehicleId??''),96);
  check(/^[A-Za-z0-9._:-]+$/.test(vehicleId),'VEHICLE','Проверьте идентификатор машины.');
  const plate=word(info.plate,32);
  check(norm(plate).length>0,'PLATE','Укажите номер машины.');
  const email=word(info.email,254,true).toLowerCase();
  check(!email||/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),'EMAIL','Проверьте адрес электронной почты.');
  check(!email||!records.drivers.some(d=>d.id!==prev?.id&&d.email===email),'DUPLICATE_EMAIL','Этот адрес уже связан с водителем.',409);
  const changed=prev&&(vehicleId!==prev.vehicleId||norm(plate)!==norm(prev.plate));
  check(!changed||!records.shifts.some(s=>s.driverId===prev.id&&!s.end),'OPEN_SHIFT','Сначала закройте смену, затем смените автомобиль.',409);
  // Older clients submit null on all profile updates. Accept that as a no-op.
  check(input.quota==null&&input.manualQuota==null,'QUOTA_READONLY','Лимиты поступают только из LUKOIL.');
  if('disabled' in input)check(typeof input.disabled==='boolean','DISABLED','Проверьте состояние доступа.');
  let routeGoals=prev?.routeGoals||null;
  if('routeGoals' in input){
    const g=input.routeGoals;
    check(g===null||(g&&typeof g==='object'&&!Array.isArray(g)&&Object.keys(g).every(k=>['points','clients'].includes(k))),
      'ROUTE_GOALS','Проверьте цели по точкам и клиентам.');
    const target=v=>v==null?null:(check(Number.isSafeInteger(v)&&v>=1&&v<=100,'ROUTE_GOALS','Цель должна быть от 1 до 100.'),v);
    routeGoals=g?{points:target(g.points),clients:target(g.clients)}:null;
    if(routeGoals&&routeGoals.points===null&&routeGoals.clients===null)routeGoals=null;
  }
  const driver={...prev,id:prev?.id||crypto.randomUUID(),vehicleId,plate,email,name:word(info.name,90),model:word(info.model,90),disabled:info.disabled===true,updatedAt:stamp,routeGoals};
  if(prev){
    records.assignments.push({at:stamp,before:prev});
    records.drivers[records.drivers.indexOf(prev)]=driver;
  }else records.drivers.push(driver);
}
const summary=s=>({status:s.status,startKm:s.start.km,endKm:s.end?.km??null,note:s.note,gpsKm:s.gpsKm??null,gpsCoverage:s.gpsCoverage??null});
function history(s,action,role,stamp,previous){
  s.history.push({action,role,at:stamp,...summary(s),...(action==='start'&&s.start.note?{note:s.start.note}:{}),previous});
}
function capture(records,data,input,pic,now){
  const {action,driverId,requestId}=input;
  const driver=data.drivers.find(d=>d.id===driverId);
  check(driver,'FORBIDDEN','Нет доступа к профилю водителя.',403);
  check(typeof requestId==='string'&&/^[a-zA-Z0-9_.:-]{6,120}$/.test(requestId),'REQUEST_ID','Нужен уникальный идентификатор отправки.');
  const km=odo(input.km),fuel=input.fuel==null?null:amount(input.fuel,100);
  const note=action==='start'?word(input.note,1000,true):'';
  const row=records.shifts.find(s=>s.driverId===driverId&&(s.start.requestId===requestId||s.end?.requestId===requestId));
  if(row){
    const prev=row[action];
    check(prev?.requestId===requestId&&prev.photo===pic.id&&Date.parse(prev.at)===Date.parse(input.at)&&prev.originalKm===km&&prev.fuel===fuel&&(prev.note||'')===note,
      'REQUEST_CONFLICT','Идентификатор отправки уже использован.',409);
    return false;
  }
  check(input.vehicleId==null||String(input.vehicleId)===driver.vehicleId,'ASSIGNMENT','Назначение машины изменилось. Обратитесь к владельцу.',409);
  const n=Date.parse(input.at);
  check(typeof input.at==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(input.at)&&Number.isFinite(n)&&
    iso(Date.parse(input.at.slice(0,10))).slice(0,10)===input.at.slice(0,10)&&n<=now+300000&&n>=now-30*86400000,
    'TIME','Проверьте время устройства. Снимок должен быть не старше 30 дней.');
  const at=iso(n),stamp=iso(now),point={at,receivedAt:stamp,km,originalKm:km,fuel,photo:pic.id,requestId};
  // Device observations are for comparison only. Never grant approval from client metadata.
  if(input.scan&&Number.isSafeInteger(input.scan.km)&&input.scan.km>0&&input.scan.km<=9999999){
    point.scan={km:input.scan.km,automatic:input.scan.automatic===true&&km===input.scan.km};
  }
  check(!records.shifts.some(s=>s.start.photo===pic.id||s.end?.photo===pic.id),'DUPLICATE_PHOTO','Этот снимок уже использован. Сфотографируйте одометр ещё раз.',409);
  if(action==='start'){
    check(!driver.disabled,'DISABLED','Профиль водителя отключён.',403);
    let previous=null;
    for(const s of records.shifts){
      const sameCar=s.vehicleId===driver.vehicleId||norm(s.plate)===norm(driver.plate);
      if(s.driverId!==driver.id&&!sameCar)continue;
      check(s.end,'OPEN_SHIFT','У водителя или машины уже открыта смена.',409);
      check(s.end.at<=at,'OVERLAP','Время пересекается с предыдущей сменой.',409);
      if(sameCar&&(!previous||s.end.at>previous.at))previous=s.end;
    }
    // A replacement meter can legitimately restart at a lower value. Keep
    // the explanation with the photograph, separate from the owner's decision.
    check(!previous||km>=previous.km||note,'ODOMETER',
      'Пробег ниже предыдущего показания этой машины. Проверьте снимок или укажите причину.',409);
    if(note)point.note=note;
    const s={id:crypto.randomUUID(),driverId,vehicleId:driver.vehicleId,plate:driver.plate,model:driver.model,
      driverName:driver.name,start:point,end:null,status:'open',note:'',history:[],routeGoals:driver.routeGoals||null};
    history(s,action,data.role,stamp,null);records.shifts.unshift(s);
  }else{
    const s=records.shifts.find(s=>s.driverId===driverId&&!s.end);
    check(s&&(!input.id||input.id===s.id),'NO_OPEN_SHIFT','Открытая смена не найдена.',409);
    check(at>s.start.at,'END_BEFORE_START','Завершение должно быть позже начала смены.',409);
    check(km>=s.start.km,'ODOMETER','Пробег в конце смены меньше начального.',409);
    const prev=summary(s);s.end=point;s.status='pending';history(s,action,data.role,stamp,prev);
  }
  return true;
}
// Reports from the driver are not independent GPS or delivery verification.
// Persist only an explicit action, time and optional position in that shift.
function driverEvent(records,data,input,now){
  const {driverId,shiftId,requestId,eventType,placeType}=input;
  const driver=data.drivers.find(d=>d.id===driverId&&!d.disabled);
  check(driver,'FORBIDDEN','Нет доступа к профилю водителя.',403);
  const visible=data.shifts.find(s=>s.id===shiftId&&s.driverId===driverId);
  check(visible,'SHIFT','Смена не найдена.',404);
  const shift=records.shifts.find(s=>s.id===visible.id);
  check(shift&&shift.vehicleId===driver.vehicleId,'ASSIGNMENT','Назначение машины изменилось.',409);
  const validId=x=>typeof x==='string'&&/^[a-zA-Z0-9_.:-]{6,120}$/.test(x);
  check(validId(requestId),'REQUEST_ID','Нужен уникальный идентификатор отправки.');
  check(['arrival','delivery'].includes(eventType)&&['warehouse','client'].includes(placeType)&&
    (eventType!=='delivery'||placeType==='client'),
    'EVENT_TYPE','Проверьте тип отметки и места.');
  const placeLabel=word(input.placeLabel,100);
  const n=Date.parse(input.at);
  check(typeof input.at==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(input.at)&&
    Number.isFinite(n)&&iso(Date.parse(input.at.slice(0,10))).slice(0,10)===input.at.slice(0,10)&&
    n<=now+300000&&n>=now-30*86400000,
    'TIME','Проверьте время устройства.');
  check(n>=Date.parse(shift.start.at)&&(!shift.end||n<=Date.parse(shift.end.at)),
    'EVENT_WINDOW','Время отметки должно попадать в смену.',409);
  let location=null;
  if(input.location!=null){
    check(data.role==='driver','LOCATION_ROLE','Геопозиция может быть приложена только водителем.',403);
    const {latitude,longitude,accuracy}=input.location;
    check(Number.isFinite(latitude)&&Math.abs(latitude)<=90&&Number.isFinite(longitude)&&Math.abs(longitude)<=180&&
      (latitude!==0||longitude!==0),'LOCATION','Не удалось проверить формат геопозиции.');
    location={latitude:Math.round(latitude*100000)/100000,longitude:Math.round(longitude*100000)/100000,
      accuracy:accuracy==null?null:amount(accuracy,100000)};
  }
  const arrivalId=eventType==='delivery'?input.arrivalId:null;
  if(eventType==='delivery')check(validId(arrivalId),'ARRIVAL_REQUIRED','Сначала отметьте прибытие к клиенту.',409);
  const event={requestId,eventType,placeType,placeLabel,at:iso(n),arrivalId,location};
  // A delayed retry can be accepted once within its own shift, without an
  // additional event when the earlier response was lost.
  const events=shift.driverEvents??=[];
  const old=events.find(e=>e.requestId===requestId);
  if(old){
    const oldComparable=Object.fromEntries(Object.keys(event).map(key=>[key,old[key]]));
    check(JSON.stringify(oldComparable)===JSON.stringify(event),'REQUEST_CONFLICT','Идентификатор отправки уже использован.',409);
    return false;
  }
  if(eventType==='delivery'){
    const arrival=events.find(e=>e.requestId===arrivalId&&e.eventType==='arrival'&&e.placeType==='client');
    check(arrival&&arrival.placeLabel===placeLabel&&Date.parse(arrival.at)<=n,
      'ARRIVAL_REQUIRED','Сначала отметьте прибытие к этому клиенту.',409);
    check(!events.some(e=>e.eventType==='delivery'&&e.arrivalId===arrivalId),
      'DELIVERY_EXISTS','Результат для этого посещения уже отмечен.',409);
  }
  check(events.length<240,'EVENT_LIMIT','Лимит отметок за смену достигнут.',409);
  events.push({...event,receivedAt:iso(now),source:data.role==='owner'?'owner_statement':'driver_statement',state:'accepted'});
  return true;
}
function revise(records,input,stamp){
  const s=records.shifts.find(s=>s.id===input.id);
  check(s,'SHIFT','Смена не найдена.',404);
  const prev=summary(s);
  if(input.action==='correct'){
    const a=odo(input.startKm),b=s.end?odo(input.endKm):null;
    check(b==null||b>=a,'ODOMETER','Пробег в конце смены меньше начального.');
    s.start.km=a;
    if(s.end){s.end.km=b;s.status='pending';}
    s.note=word(input.note,1000);
  }else if(input.action==='review'){
    check(s.end,'OPEN_SHIFT','Смена ещё открыта.',409);
    check(['pending','approved','check','explained','violation','unknown'].includes(input.status),'STATUS','Неизвестный статус проверки.');
    s.status=input.status;s.note=word(input.note,1000,true);
    check(s.status!=='violation'||s.note,'NOTE','Для подтверждения нарушения укажите основание.');
  }else{
    check(s.end,'OPEN_SHIFT','Смена ещё открыта.',409);
    s.gpsKm=amount(input.gpsKm,1e7);s.gpsCoverage=amount(input.gpsCoverage,100);
    if(s.gpsKm===prev.gpsKm&&s.gpsCoverage===prev.gpsCoverage)return false;
    s.gpsAt=stamp;
  }
  history(s,input.action,'owner',stamp,prev);return true;
}
// Slot numbers are persistent. Each password stays bound to its original driver,
// vehicle and plate. A revoked or reassigned account leaves a hole in the list.
function setup(ok){
  check(ok,'DRIVER_SETUP','Для входа водителей нужны две однозначно привязанные машины GPS.',409);
}
function activeAccounts(records){
  const slots=records.plateAccounts;
  if(slots==null)return [];
  setup(Array.isArray(slots)&&slots.length===2);
  return slots.map(a=>{
    const d=records.drivers.find(d=>d.id===a?.driverId);
    return d&&!d.disabled&&d.vehicleId===a.vehicleId&&plateLogin(d.plate)===a.login
      ?{login:a.login,driverId:a.driverId,vehicleId:a.vehicleId}:null;
  });
}
function roster(vehicles){
  setup(Array.isArray(vehicles)&&vehicles.length===2);
  const rows=vehicles.map(v=>{
    const vehicleId=String(v?.id??''),plate=String(v?.plate_number??'').trim();
    const login=plateLogin(plate);
    setup(/^\d{1,15}$/.test(vehicleId)&&/^\d{2}[A-Z]{2}\d{3}$/.test(login)&&plate.length<=32);
    return {vehicleId,login,plate,model:String(v.name||v.model||'Автомобиль').trim().slice(0,90)||'Автомобиль'};
  }).sort((a,b)=>a.login<b.login?-1:a.login>b.login?1:0);
  setup(rows[0].vehicleId!==rows[1].vehicleId&&rows[0].login!==rows[1].login);
  return rows;
}
// Called with GPS vehicles only by the authenticated owner preparation route.
// The no-argument lookup never creates a key, profile or account.
async function prepareDrivers(env,vehicles){
  const store=env.BUCKET;
  check(store,'STORAGE','Хранилище смен недоступно.',503);
  const rows=vehicles===undefined?null:roster(vehicles);
  if(!await ownerId(store,rows?internalOwner:null))return [];
  for(let n=0;n<6;n++){
    const current=await store.get(LEDGER);
    const records=current?await current.json():{drivers:[],assignments:[],shifts:[]};
    if(!rows)return activeAccounts(records);
    if(records.plateAccounts!=null){
      const active=activeAccounts(records);
      setup(records.plateAccounts.every((slot,i)=>slot?.login===rows[i].login&&slot?.vehicleId===rows[i].vehicleId));
      return active;
    }
    const stamp=iso(Date.now());
    records.plateAccounts=rows.map(({login,vehicleId,plate,model})=>{
      const matches=records.drivers.filter(d=>d.vehicleId===vehicleId||plateLogin(d.plate)===login);
      setup(matches.length<=1);
      let driver=matches[0];
      if(!driver){
        editDriver(records,{name:'Водитель '+plate,vehicleId,plate,model},stamp);
        driver=records.drivers.at(-1);
      }
      setup(driver.vehicleId===vehicleId&&plateLogin(driver.plate)===login);
      return {login,driverId:driver.id,vehicleId};
    });
    const onlyIf=current?{etagMatches:current.etag}:{etagDoesNotMatch:'*'};
    if(await commit(store,LEDGER,JSON.stringify(records),onlyIf))return activeAccounts(records);
  }
  throw new Notice('BUSY','Данные изменились. Повторите отправку.',409);
}
function mileage(track,s){
 const start=Date.parse(s.start.at),end=Date.parse(s.end?.at);
 if(!Number.isFinite(end-start)||end<=start)return null;
 const points=new Map();
 for(const p of track){
  const t=Date.parse(p?.recorded_at);
  if(t>=start&&t<=end)points.set(t,p);
 }
 let metres=0,covered=0,prev;
 const rad=Math.PI/180;
 for(const [t,p] of [...points].sort((a,b)=>a[0]-b[0])){
  const {latitude:lat,longitude:lon,speed_kmh:speed}=p;
  if(!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>90||Math.abs(lon)>180||(!lat&&!lon)){prev=null;continue}
  const a=prev;prev={t,lat,lon,speed};
  if(!a||p.gap_before||t-a.t>300000)continue;
  const dt=t-a.t,h=Math.sin((lat-a.lat)*rad/2)**2+Math.cos(a.lat*rad)*Math.cos(lat*rad)*Math.sin((lon-a.lon)*rad/2)**2;
  const d=12742017.6*Math.asin(Math.sqrt(Math.min(1,h)));
  if(d>220*dt/3600+12)continue;
  const both=[speed,a.speed].every(v=>Number.isFinite(v)&&v>=0&&v<=220);
  if(both&&speed<=2&&a.speed<=2){if(d>35)continue}
  else if((both&&(speed>2&&a.speed>2||d>=10))||(!both&&d>=50&&d*3600/dt>=3))metres+=d;
  else continue;
  covered+=dt;
 }
 return covered?{gpsKm:Math.round(metres/10)/100,gpsCoverage:Math.floor(1000*covered/(end-start))/10}:null;
}
// Drivers can request a distance, never a track or another car's location.
// The ledger fixes the start and the vehicle. The end cannot be in the future.
async function distance(data,url,now,readDay){
  const driverId=url.searchParams.get('driverId');
  check(data.drivers.some(d=>d.id===driverId),'FORBIDDEN','Нет доступа к профилю.',403);
  const s=data.shifts.find(row=>row.driverId===driverId&&!row.end);
  if(!s||!readDay||!/^\d{1,15}$/.test(s.vehicleId))return reply({estimate:null});
  const end=Math.min(now,Date.parse(url.searchParams.get('at')||iso(now))),start=Date.parse(s.start.at);
  if(!Number.isFinite(end)||end<=start||now-end>300000||end-start>86400000)return reply({estimate:null});
  const points=[],day=t=>Math.floor((t+14400000)/86400000);
  for(let d=day(start);d<=day(end);d++){
    const track=await readDay(s.vehicleId,iso(d*86400000).slice(0,10));
    if(!Array.isArray(track))return reply({estimate:null});
    points.push(...track);
  }
  return reply({startAt:s.start.at,estimate:mileage(points,{start:s.start,end:{at:iso(end)}})});
}
async function crewRequest(request,env,clock,loadFuel,report,actor,readDay){
  const url=new URL(request.url),path=url.pathname,store=env.BUCKET;
  try{
    check(store,'STORAGE','Хранилище смен недоступно.',503);
    check(actor==null||actor.role==='owner'||actor.role==='driver','SIGN_IN','Войдите в аккаунт.',401);
    const signed=actor==null?request.headers.get('oai-authenticated-user-id'):null;
    check(actor||(signed&&signed!==internalOwner),'SIGN_IN','Войдите в аккаунт.',401);
    const email=actor?'':(request.headers.get('oai-authenticated-user-email')||'').trim().toLowerCase();
    const owner=await ownerId(store,actor?.role==='owner'?internalOwner:
      path==='/api/crew'&&request.method==='GET'?signed:null);
    const uid=actor?.role==='owner'?owner:actor?'fleet:driver:'+actor.driverId:signed;
    check(owner,'NOT_READY','Сначала откройте панель владельца.',409);
    let input,pic,uploaded=false;
    for(let n=0;n<6;n++){
      const current=await store.get(LEDGER);
      const records=current?await current.json():{drivers:[],assignments:[],shifts:[]};
      const data=scope(records,uid,email,owner,actor);
      if(path==='/api/photo'){
        const id=url.searchParams.get('id');
        check(id&&/^[a-f0-9]{64}$/.test(id)&&data.shifts.some(s=>s.start.photo===id||s.end?.photo===id),
          'PHOTO_NOT_FOUND','Фотография не найдена.',404);
        const file=await store.get(base+'photos/'+id);
        check(file,'PHOTO_NOT_FOUND','Фотография не найдена.',404);
        return new Response(file.body,{headers:{...headers,'Content-Type':'image/jpeg','Content-Security-Policy':"default-src 'none'; sandbox"}});
      }
      if(path==='/api/shift-distance')return await distance(data,url,clock(),readDay);
      if(path==='/api/quota'){
        const driver=data.drivers.find(d=>d.id===url.searchParams.get('driverId'));
        check(driver,'FORBIDDEN','Нет доступа к профилю.',403);
        const result=await loadFuel();
        return reply({quota:quotaOf(driver,result?.data)});
      }
      if(request.method==='GET')return reply(view(data,report));
      check(data.role!=='pending','FORBIDDEN','Попросите владельца привязать профиль.',403);
      input??=await body(request);
      check(input.viewerId==null||input.viewerId===uid,'ACCOUNT','Войдите в аккаунт, в котором сделан снимок.',403);
      const stamp=iso(clock());
      if(input.action==='start'||input.action==='end'){
        check(data.drivers.some(d=>d.id===input.driverId),'FORBIDDEN','Нет доступа к профилю.',403);
        pic??=await image(input.photo);
        if(!capture(records,data,input,pic,clock()))return reply(view(data,report));
        if(!uploaded){await commit(store,base+'photos/'+pic.id,pic.content,{etagDoesNotMatch:'*'});uploaded=true;}
      }else if(input.action==='driverEvent'){
        if(!driverEvent(records,data,input,clock()))return reply(view(data,report));
      }else{
        check(data.role==='owner','FORBIDDEN','Это действие доступно только владельцу.',403);
        if(input.action==='driver')editDriver(records,input,stamp);
        else if(['gps','review','correct'].includes(input.action)){
          if(!revise(records,input,stamp))return reply(view(data,report));
        }else throw new Notice('ACTION','Неизвестное действие.',400);
      }
      const onlyIf=current?{etagMatches:current.etag}:{etagDoesNotMatch:'*'};
      if(await commit(store,LEDGER,JSON.stringify(records),onlyIf))return reply(view(scope(records,uid,email,owner,actor),report));
    }
    return reply({error:'BUSY',message:'Данные изменились. Повторите отправку.'},409);
  }catch(e){
    if(e instanceof Notice)return reply({error:e.code,message:e.message},e.status);
    return reply({error:'STORAGE',message:'Не удалось получить или сохранить данные. Повторите позже.'},503);
  }
}

return {crewRequest,fleetAccess,prepareDrivers}})();
const {fleetActor,accessRequest,readJSON,localPost}=(()=>{
// Driver grants supplement the Sites access policy. Never derive them from client-supplied identity headers.
const utf=new TextEncoder(), prefix='fleet/auth/v1/', cookie='__Host-fleet', lifetime=12*3600;
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
const digest=async s=>hex(await crypto.subtle.digest('SHA-256',utf.encode(s)));
const reply=(value,status=200,extra={})=>Response.json(value,{status,headers:{
  'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin',...extra
}});
const fail=(error,status)=>reply({error},status);
const setCookie=(value,ttl)=>({'Set-Cookie':cookie+'='+value+'; Path=/; Max-Age='+ttl+'; HttpOnly; Secure; SameSite=Lax'});
function config(env){
  const c=JSON.parse(env.FLEET_ACCESS);
  if(!env.BUCKET||!Array.isArray(c)||c.length!==3||!c.every(r=>/^[a-f0-9]{32}$/.test(r?.salt)&&/^[a-f0-9]{64}$/.test(r?.hash)))throw Error('CONFIG');
  return c;
}
async function match(pass,c){
  const key=await crypto.subtle.importKey('raw',utf.encode(pass),'PBKDF2',false,['deriveBits']);
  const hash=hex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:utf.encode(c.salt),iterations:100000},key,256));
  let delta=0;
  for(let i=0;i<64;i++)delta|=hash.charCodeAt(i)^c.hash.charCodeAt(i);
  return delta===0;
}
async function tokenKey(request){
  const raw=request.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-fleet=([a-f0-9]{64})(?:;|$)/)?.[1];
  return raw?prefix+'session/'+await digest(raw):null;
}
async function fleetActor(request,env,clock){
  const key=await tokenKey(request);
  if(!key)return null;
  const row=await (await env.BUCKET.get(key))?.json();
  if(!row)return null;
  const c=config(env)[row.index];
  if(!c||row.until<=clock()||row.tag!==await digest(c.hash)){
    await env.BUCKET.delete(key);
    return null;
  }
  return row.index===0?{role:'owner'}:{role:'driver',login:row.login,vehicleId:row.vehicleId,driverId:row.driverId};
}
async function limit(request,env,now){
  // Bounded keyspace, conditional writes so parallel bursts cannot reset a counter.
  const remote=request.headers.get('cf-connecting-ip')||'site';
  const id=prefix+'rate/'+(await digest(remote)).slice(0,5);
  for(let i=0;i<4;i++){
    const prev=await env.BUCKET.get(id);
    let r=await prev?.json();
    if(!r||r.until<=now)r={until:now+5*60*1000,count:0};
    if(r.count>=15)return false;
    r.count++;
    const onlyIf=prev?{etagMatches:prev.etag}:{etagDoesNotMatch:'*'};
    if(await env.BUCKET.put(id,JSON.stringify(r),{onlyIf}))return true;
  }
  return false;
}
async function readJSON(request,max){
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||'')||Number(request.headers.get('content-length'))>max)return null;
  const reader=request.body?.getReader();
  if(!reader)return null;
  let length=0; const decoder=new TextDecoder();let raw='';
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      length+=value.byteLength;
      if(length>max){await reader.cancel();return null}
      raw+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(raw+decoder.decode());
  }catch{return null}
}
function localPost(request){
  const h=request.headers,origin=new URL(request.url).origin;
  return request.method==='POST'&&h.get('origin')===origin&&(!h.has('sec-fetch-site')||h.get('sec-fetch-site')==='same-origin')&&
    /^application\/json(?:\s*;|$)/i.test(h.get('content-type')||'');
}
async function accessRequest(request,env,clock,fetchVehicles){
  if(!localPost(request))return fail('ORIGIN',403);
  const action=new URL(request.url).pathname;
  try{
    const old=await tokenKey(request);
    if(action==='/api/auth/logout'){
      if(old)await env.BUCKET.delete(old);
      return reply({ok:true},200,setCookie('',0));
    }
    const keys=config(env);
    if(action==='/api/auth/prepare'){
      const actor=await fleetActor(request,env,clock);
      if(actor?.role!=='owner')return fail('FORBIDDEN',403);
      const list=await prepareDrivers(env);
      if(list.length)return reply({logins:list.map(d=>d?.login||null)});
      const gps=await fetchVehicles();
      if(!gps?.data?.vehicles)return fail(gps?.error||'GPS_NETWORK',503);
      const accounts=await prepareDrivers(env,gps.data.vehicles);
      return reply({logins:accounts.map(d=>d?.login||null)});
    }
    if(action!=='/api/auth/login')return fail('UNKNOWN',404);
    const input=await readJSON(request,1024);
    if(typeof input?.login!=='string'||typeof input?.password!=='string'||!input.password||input.password.length>200||input.login.length>60)return fail('LOGIN_INVALID',401);
    if(!await limit(request,env,clock()))return fail('LOGIN_RATE',429);
    const login=input.login.toUpperCase().replace(/[\s-]/g,'');
    const slots=await prepareDrivers(env);
    const pos=slots.findIndex(d=>d&&d.login===login);
    const index=pos+1;
    const valid=await match(input.password,keys[index]);
    if(!valid||(index===0&&login!=='ADMIN'))return fail('LOGIN_INVALID',401);
    const raw=hex(crypto.getRandomValues(new Uint8Array(32)));
    const ticket={...slots[pos],index,until:clock()+lifetime*1000,tag:await digest(keys[index].hash)};
    await env.BUCKET.put(prefix+'session/'+await digest(raw),JSON.stringify(ticket));
    if(old)await env.BUCKET.delete(old);
    return reply({role:index===0?'owner':'driver'},200,setCookie(raw,lifetime));
  }catch(e){return e?.code==='DRIVER_SETUP'?fail('DRIVER_SETUP',409):fail('LOGIN_UNAVAILABLE',503)}
}

return {fleetActor,accessRequest,readJSON,localPost}})();
const {saveFuel,readFuel,forgetFuel}=(()=>{
// One replaceable, authenticated snapshot in private R2. The encrypted body
// is rebuilt from public ledger fields, never an upstream response or session.
const OBJECT = 'fleet/fuel-report.v1';
const encoder = new TextEncoder();
const purpose = encoder.encode('dewalla/fuel-report/aes-gcm/v1');
const maxBytes = 10 * 1024 * 1024;
const sources = new Set(['auto', 'pc', 'extension', 'file']);
const warningCodes = new Set(['LUKOIL_AUTH', 'LUKOIL_NETWORK', 'LUKOIL_RATE', 'LUKOIL_REPORT',
  'LUKOIL_FORMAT', 'LUKOIL_SIZE', 'LUKOIL_CONFIG', 'LUKOIL_BALANCE', 'LUKOIL_REGISTRY',
  'LUKOIL_LIMITS', 'LUKOIL_SKIPPED', 'LUKOIL_AMBIGUOUS_CARD']);
function invalid() { throw Error('LUKOIL_FORMAT'); }
function record(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value;
}
function list(value, limit = 20000) {
  if (!Array.isArray(value) || value.length > limit) invalid();
  return value;
}
function number(value, min = -1e12) {
  if (!Number.isFinite(value) || value < min || value >= 1e12) invalid();
  return value;
}
const optional = value => value == null ? null : number(value);
function field(value, pattern) {
  if (value == null) return null;
  if (typeof value !== 'string' || !pattern.test(value)) invalid();
  return value;
}
const plate = value => field(value, /^\d{2}-[A-Z]{2}-\d{3}$/);
const cardId = value => field(value, /^\d{1,12}$/);
const suffixOf = value => field(value, /^\d{4}$/);
function instant(value) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
      !Number.isFinite(Date.parse(value)) ||
      new Date(value.slice(0, 10)).toISOString().slice(0, 10) !== value.slice(0, 10)) invalid();
  return new Date(value).toISOString();
}
function normalize(env, input, source) {
  if (!sources.has(source)) invalid();
  const data = record(input);
  const synced_at = instant(data.synced_at);
  let purchase_window;
  // Direct engine fetched both boundaries itself. An imported statement or
  // user-supplied connector payload cannot promote its own scope to verified.
  if(source==='auto' && data.purchase_window!=null){
    const w=record(data.purchase_window);
    const validDay=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
    const through=new Date(Date.parse(synced_at)+14400000).toISOString().slice(0,10);
    if(!validDay(w.from)||!validDay(w.to)||w.from>w.to||w.to>through)invalid();
    purchase_window={from:w.from,to:w.to};
  }
  const secrets = [env.LUKOIL_LOGIN, env.LUKOIL_USERNAME, env.LUKOIL_PASSWORD, env.GPS_PASSWORD,
    env.GPS_CACHE_KEY].filter(s => typeof s === 'string' && s.length);
  const sensitive = s => secrets.some(secret => s === secret || secret.length >= 5 && s.includes(secret));
  function text(value) {
    if (value == null) return null;
    if (typeof value !== 'string' || value.length > 512) invalid();
    if (sensitive(value) || /(?:pass(?:word)?|пароль|secret|bearer|cookie|token|pin)\s*[:= ]/i.test(value)) return null;
    return value.normalize('NFKC').replace(/[<>\u0000-\u001f\u007f]+/g, ' ')
      .replace(/\d(?:[\s._/–—-]*\d){7,}/g, '••••').replace(/\s+/gu, ' ').trim().slice(0, 140);
  }
  let limitsLeft = 20000;
  function limit(entry) {
    const raw = record(entry);
    if (--limitsLeft < 0) invalid();
    const usages = record(raw.usage_by_period ?? {});
    const limit_value = optional(raw.limit_value), spent = optional(raw.spent), remaining = optional(raw.remaining);
    if (limit_value != null && limit_value <= 0) invalid();
    if (limit_value != null && spent != null && remaining != null && Math.abs(limit_value - spent - remaining) > .0001) invalid();
    const period = field(raw.period, /^(?:day|week|month)Limit$/);
    const unit = field(raw.unit, /^(?:л|AZN)$/);
    if (!unit) invalid();
    return {fuel_type:text(raw.fuel_type), period, unit, limit_value, spent, remaining,
      usage_by_period:{day:optional(usages.day), week:optional(usages.week), month:optional(usages.month)}};
  }
  const cards = Array.from(list(data.cards), item => {
    const c = record(item);
    return {suffix:suffixOf(c.suffix), card_id:cardId(c.card_id), vehicle_plate:plate(c.vehicle_plate),
      status:text(c.status), limits:Array.from(list(c.limits ?? [], 256), limit)};
  });
  const seen = new Set();
  const refuels = Array.from(list(data.refuels), (item, index) => {
    const sale = record(item);
    const suffix = suffixOf(sale.card_suffix ?? sale.suffix);
    if (sale.suffix != null && sale.suffix !== suffix) invalid();
    // Discard any supplied card_number and derive the display mask afresh.
    const rawId = field(sale.id, /^[\w.-]{1,40}$/);
    const id = rawId && !sensitive(rawId) && !/\d(?:[._-]?\d){12,}/.test(rawId) && rawId !== sale.card_number
      ? rawId : 'sale-' + index;
    if (seen.has(id)) invalid();
    seen.add(id);
    const liters = number(sale.liters, 0);
    if (!liters) invalid();
    return {id, vehicle_id:null, vehicle_plate:plate(sale.vehicle_plate), vehicle_name:null,
      card_number:suffix ? '•••• ' + suffix : null, card_id:cardId(sale.card_id),
      card_suffix:suffix, suffix, occurred_at:instant(sale.occurred_at), station:text(sale.station),
      fuel_type:text(sale.fuel_type), liters, amount_azn:number(sale.amount_azn, 0)};
  });
  const balance = optional(data.account_balance_azn ?? data.balance);
  if (data.balance != null && data.balance !== balance) invalid();
  const skipped = data.skipped ?? 0;
  if (!Number.isSafeInteger(skipped) || skipped < 0 || !refuels.length && (skipped || !cards.length && balance == null)) invalid();
  const warnings = [...new Set(list(data.warnings ?? [], 64).filter(w => warningCodes.has(w)))];
  if (skipped && !warnings.includes('LUKOIL_SKIPPED')) warnings.push('LUKOIL_SKIPPED');
  refuels.sort((a,b) => b.occurred_at.localeCompare(a.occurred_at));
  return {...(purchase_window?{purchase_window}:{}),refuels, cards, card_count:cards.length, available:cards.length > 0 || balance != null,
    balance, account_balance_azn:balance, synced_at, skipped, warnings, saved_source:source};
}
async function keyFor(env) {
  const account = env.LUKOIL_LOGIN || env.LUKOIL_USERNAME;
  if (!env.BUCKET || typeof env.GPS_CACHE_KEY !== 'string' || !env.GPS_CACHE_KEY.trim() ||
      typeof account !== 'string' || !account.trim()) throw Error('LUKOIL_CONFIG');
  const root = await crypto.subtle.importKey('raw', encoder.encode(env.GPS_CACHE_KEY), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({name:'HKDF', hash:'SHA-256', salt:purpose, info:encoder.encode(account.trim())},
    root, {name:'AES-GCM', length:256}, false, ['encrypt', 'decrypt']);
}
async function unpack(env, key, object) {
  if (!object || object.size > maxBytes + 28) return null;
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (bytes.length < 29 || bytes.length > maxBytes + 28) return null;
  try {
    const plain = await crypto.subtle.decrypt({name:'AES-GCM', iv:bytes.subarray(0,12), additionalData:purpose},
      key, bytes.subarray(12));
    const data = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(plain));
    return normalize(env, data, data.saved_source);
  } catch { return null; }
}
async function readFuel(env) {
  try {
    const key = await keyFor(env);
    return await unpack(env, key, await env.BUCKET.get(OBJECT));
  } catch { return null; }
}
async function saveFuel(env, report, source) {
  const data = normalize(env, report, source);
  const body = encoder.encode(JSON.stringify(data));
  if (body.length > maxBytes) invalid();
  const key = await keyFor(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({name:'AES-GCM', iv, additionalData:purpose}, key, body);
  const bytes = new Uint8Array(cipher.byteLength + iv.length);
  bytes.set(iv);bytes.set(new Uint8Array(cipher),iv.length);
  // A slow connector must not replace a later report, nor hide sales behind
  // a successful card-only response. Recheck after a concurrent R2 writer.
  for (let retry=0; retry<3; retry++) {
    const object = await env.BUCKET.get(OBJECT);
    const prior = await unpack(env, key, object);
    if (prior && (data.synced_at < prior.synced_at || prior.refuels.length && !data.refuels.length)) invalid();
    if (object && !prior && !data.refuels.length) invalid();
    const onlyIf = object ? {etagMatches:object.etag} : {etagDoesNotMatch:'*'};
    const result = await env.BUCKET.put(OBJECT, bytes, {onlyIf});
    if (result !== null) return data;
  }
  throw Error('LUKOIL_NETWORK');
}
async function forgetFuel(env) {
  if (!env.BUCKET) throw Error('LUKOIL_CONFIG');
  await env.BUCKET.delete(OBJECT);
}

return {saveFuel,readFuel,forgetFuel}})();
const {releaseRequest}=(()=>{
// Sites serves static assets before invoking a Worker. Distributable files must
// never be in the public asset tree. A build manifest authenticates each part.
const published={"Dewalla-Fleet.zip":{"size":18583600,"parts":["6a648f85aec8ed0425ab6c0537ff6c638cd2f29f6413f64c3786e6d22983245e","cfae2767061500a931be1a2f45687ecef902d5c7a7630c0b941251bc2122309a","751eeca6886fc96ba581b69035b5fed2b2c83d446f566b76c2d89fd5e165425f","3f92bcd33c946163f61b964aab3cb4c595311f67aabfe031bde8d2fcbe64fbe0","58472711306bbf09b256ced800ebca2a321af9d51bc1c8593ffe898515b01613","779c5d50124b1167fb223be25d8600771bd75c0dded6b109d8fe0ef955a67ed3","68fa4eb5000ab16b8cde00a633c46fc83dbaa5100d8970b4f41ea9bb4906bf15","874ba3d5905f630aa9a6bcebbaba34f2a12bf738069150da122dab076788fed4","41db3b36f09064b99eb52bd2d704239a7251b309a710d6c5745077f6965de80f","0f6fefde2bfd7f722513d9abd8201dc46318303fdad339900acfab3675d5fd58"]},"Dewalla-Fleet.html":{"size":13200485,"parts":["5195bc1b4fefab4d93c91c9ef47f4cc63a8748cc14409a52097ac6b116be199e","6c9228e29517fa9dc5c7016a8f9d2fe3feba3c74834f4aa5ce38cd6b19900e9a","b25e7b8138d137e88f1ce31843506c8b7aed3dae7e08e55c3020212ebf9763bf","888a087832e7fd33f552cee0c7c0e3c20aacecd458cca6b1098ad07047a4181e","0c93cacfbd874a2896e8e098e2eba48b8b757f634a9c4627b8f23062b4d7ff13","f49f34165e80bb0d56aae0e7e82ebad61edef84ce14ccba7fe2bf88ab2f208c6","c626a2cea1995cf7fbcdb5d3da0205f2fa9b5dc7af60e8e29943d4d02b69b38d"]},"LUKOIL-Connect.zip":{"size":25033,"parts":["6b3814c6ae488a8e217ca5464f0a137ee9133ffa124596f455df39f0669aa87c"]},"LUKOIL-Browser.zip":{"size":17089,"parts":["1973191320a989dd182f4038044c3faab044598a11c983a6ed6ed8cc656a658b"]},"download.html":{"size":2412,"parts":["eb79b8ad824086f8a86b70da4e49c825284594beb44ee0e990f8dc0b68a6c317"]}};
const partSize=2000000;
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
const failure=status=>new Response(null,{status,headers:{'Cache-Control':'private, no-store'}});
async function releaseRequest(request,bucket,manifest=published){
  const u=new URL(request.url);
  const upload=u.pathname==='/api/release';
  const fragment=/^\/fleet-zip\/(\d{1,4})\.bin$/.exec(u.pathname);
  const path=fragment?'Dewalla-Fleet.zip':upload?u.searchParams.get('file'):u.pathname.slice(1);
  const name=path==='download'?'download.html':path;
  if(!Object.hasOwn(manifest,name))return upload?failure(404):null;
  const {size,parts}=manifest[name];
  const key=i=>'fleet/distribution/v1/'+parts[i];
  const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'};
  if(upload){
    if(request.method!=='POST'||request.headers.get('origin')!==u.origin||
       request.headers.get('x-fleet-view')!=='1'||request.headers.get('content-type')!=='application/octet-stream')return failure(403);
    const i=Number(u.searchParams.get('part'));
    if(!Number.isInteger(i)||i<0||i>=parts.length||+request.headers.get('content-length')!==Math.min(size-i*partSize,partSize))return failure(400);
    const bytes=await request.arrayBuffer();
    if(hex(await crypto.subtle.digest('SHA-256',bytes))!==parts[i])return failure(422);
    await bucket.put(key(i),bytes);
    // Verify the stored part before reporting success, including retries.
    const stored=await bucket.get(key(i));
    if(!stored)return failure(503);
    const digest=hex(await crypto.subtle.digest('SHA-256',await stored.arrayBuffer()));
    if(digest!==parts[i])return failure(503);
    headers['X-Fleet-Part-SHA256']=digest;
    return new Response(null,{status:204,headers});
  }
  if(!['GET','HEAD'].includes(request.method))return failure(405);
  const page=name==='download.html';
  headers['Content-Type']=fragment?'application/octet-stream':name.endsWith('.html')?'text/html; charset=utf-8':'application/zip';
  if(!page&&!fragment)headers['Content-Disposition']='attachment; filename="'+name+'"';
  if(request.method==='HEAD')return new Response(null,{headers});
  if(fragment){
    const from=Number(fragment[1])*500000;
    if(from>=size)return failure(404);
    const obj=await bucket.get(key(Math.floor(from/partSize)),{range:{offset:from%partSize,length:Math.min(size-from,500000)}});
    return obj?new Response(obj.body,{headers}):failure(503);
  }
  let n=0,reader;
  const first=await bucket.get(key(0));
  if(!first)return failure(503);
  if(parts.length===1)return new Response(first.body,{headers});
  reader=first.body.getReader();
  return new Response(new ReadableStream({
    async pull(controller){
      for(;;){
        const {value,done}=await reader.read();
        if(!done){controller.enqueue(value);return}
        if(++n===parts.length){controller.close();return}
        const next=await bucket.get(key(n));
        if(!next){controller.error(Error('MISSING_PART'));return}
        reader=next.body.getReader();
      }
    },
    cancel(){return reader.cancel()}
  }),{headers});
}

return {releaseRequest}})();

const responseJSON = (obj,status=200) => Response.json(obj,{status,headers:{
  'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
  'Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer'
}});
function cleanCode(e,kind){
  const code=e?.message;
  return /^(GPS|LUKOIL)_(AUTH|CONFIG|NETWORK|EXPIRED|DENIED|REPORT|FORMAT|SIZE|RATE)$/.test(code)
    ?code:(kind==='fuel'?'LUKOIL_NETWORK':'GPS_NETWORK');
}

function dieselQuotaReport(report) {
  if (!Array.isArray(report?.cards)) return report;
  const diesel = value => /(?:^|[^\p{L}])(?:diesel|dizel|дизель)(?:$|[^\p{L}])/iu.test(String(value ?? '').trim());
  return {...report,cards:report.cards.map(card=>({...card,
    limits:Array.isArray(card?.limits)?card.limits.filter(limit=>diesel(limit?.fuel_type)):[],
  }))};
}

// Provider cache. Only the encrypted rolling GPS report is persisted from these feeds.
// File imports and reports from the PC helper never enter this Worker.
function makeHandler(getGPS=makeGPS(),getFuel=fuel,clock=Date.now,requireLogin=false,getStationDirectory=null) {
  const sources={gps:{},fuel:{},month:{}};
  const days=new Map();
  const fuelBindingCache=new Map();
  let stationCatalog=null,stationCatalogUntil=0,stationCatalogJob=null;
  let dayLease=0,dayGeneration=0,dayRetry=null,dayOwner=null;

  async function readStationCatalog(origin,env) {
    if(stationCatalog&&stationCatalogUntil>clock())return stationCatalog;
    if(stationCatalogJob)return stationCatalogJob;
    stationCatalogJob=(async()=>{
      try{
        const [local,official]=await Promise.all([
          (async()=>{
            const url=new URL('/city/stations.json',origin);
            const request=new Request(url);
            const response=env.ASSETS?.fetch?await env.ASSETS.fetch(request):await fetch(request,{signal:AbortSignal.timeout(8000)});
            const length=Number(response.headers.get('content-length'));
            if(!response.ok||Number.isFinite(length)&&length>1_000_000)return null;
            const bytes=await response.arrayBuffer();
            if(bytes.byteLength>1_000_000)return null;
            const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
            return Array.isArray(data?.candidates)?data:null;
          })().catch(()=>null),
          env.FLEET_LOCAL===true&&typeof getStationDirectory==='function'
            ?Promise.resolve().then(()=>getStationDirectory()).catch(()=>null):Promise.resolve(null),
        ]);
        const candidates=[...(local?.candidates||[])];
        const rows=Array.isArray(official?.GasStations)?official.GasStations:[];
        for(const row of rows){
          if(!Number.isInteger(row?.GasStationId)||typeof row?.DisplayName!=='string')continue;
          const latitude=Number(row.Latitude),longitude=Number(row.Longitude);
          if(!Number.isFinite(latitude)||Math.abs(latitude)>90||!Number.isFinite(longitude)||Math.abs(longitude)>180)continue;
          candidates.push({name:row.DisplayName,latitude,longitude,city:row.City,post_code:row.PostCode,source:'lukoil_locator'});
        }
        if(!candidates.length)return null;
        stationCatalog={...(local||{}),candidates};
        stationCatalogUntil=clock()+86400000;
        return stationCatalog;
      }catch{return null}
      finally{stationCatalogJob=null}
    })();
    return stationCatalogJob;
  }

  async function bindFuelByLocation(report,origin,env) {
    const cutoff=clock()-31*86400000;
    const needsMatch=report.refuels.some(sale=>{
      const at=Date.parse(sale?.occurred_at);
      return !sale?.vehicle_id&&!sale?.vehicle_plate&&!!sale?.station&&Number.isFinite(at)&&at>=cutoff;
    });
    if(!needsMatch)return {...report,binding_status:'complete',binding_summary:{matched:0,
      ambiguous_or_unmatched:0,gps_unavailable:0,station_unmatched:0}};
    const [gps,stations]=await Promise.all([
      load('gps',origin,env),readStationCatalog(origin,env),
    ]);
    const vehicles=gps?.data?.vehicles||[];
    return bindFuelReport(report,{
      vehicles,stations,now:clock(),cache:fuelBindingCache,
      readDay:async(vehicle,date)=>{
        const url=new URL('/api/day',origin);
        url.searchParams.set('vehicle',vehicle);url.searchParams.set('date',date);
        let result=await loadDay(url,env,false);
        if(result.error==='BUSY'){
          await new Promise(resolve=>setTimeout(resolve,Math.min(5000,(result.retry||3)*1000)));
          result=await loadDay(url,env,false);
        }
        return result.data||null;
      },
    });
  }

  async function loadDay(url,env,probe) {
    const params=url.searchParams;
    const date=params.get('date'), vehicle=params.get('vehicle');
    const now=clock(),today=new Date(now+14400000).toISOString().slice(0,10);
    if(!date||!/^(\d{4})-\d\d-\d\d$/.test(date)||date.startsWith('0000')||
       date>today||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)
      return {error:'GPS_DATE',status:400};
    if([...params].length!==2||!(/^\d{1,15}$/.test(vehicle)||(probe&&vehicle==='first')))
      return {error:'GPS_VEHICLE',status:400};
    if(!dayOwner||dayOwner.login!==env.GPS_LOGIN||dayOwner.origin!==url.origin){
      days.clear(); dayRetry=null; dayLease=0; ++dayGeneration;
      dayOwner={login:env.GPS_LOGIN,origin:url.origin};
    }
    const key=vehicle+'/'+date;
    const cached=days.get(key);
    if(cached?.until>now)return {data:cached.data};
    if(dayLease>now)return {error:'BUSY',retry:3,status:503};
    if(dayRetry?.until>now)return {error:dayRetry.error,retry:Math.ceil((dayRetry.until-now)/1000),status:429};
    const generation=++dayGeneration;
    dayLease=now+85000;
    try{
      const data=await getGPS({
        login:env.GPS_LOGIN,password:env.GPS_PASSWORD,day:{date,vehicle,probe},
        cache:await sessionCache(url.origin,env).catch(()=>null)
      });
      if(generation!==dayGeneration)return {error:'BUSY',retry:3,status:503};
      if(data?.date!==date||(!probe&&data.vehicle_id!==vehicle)||!Array.isArray(data.track))throw Error('GPS_FORMAT');
      // Bounded in-memory cache only. Never put coordinates into shared HTTP storage.
      days.delete(key);
      days.set(key,{data,until:now+(date===today?45000:240000)});
      while(days.size>8)days.delete(days.keys().next().value);
      return {data};
    }catch(e){
      if(e.message==='GPS_VEHICLE')return {error:'GPS_VEHICLE',status:404};
      if(e.message==='GPS_DATE')return {error:'GPS_DATE',status:400};
      const error=cleanCode(e,'gps');
      const retry=error==='GPS_RATE'?180:/_AUTH|_CONFIG|_DENIED/.test(error)?300:error==='GPS_EXPIRED'?3:15;
      if(generation===dayGeneration)dayRetry={error,until:clock()+retry*1000};
      return {error,retry,status:error==='GPS_RATE'?429:503};
    }finally{
      if(generation===dayGeneration)dayLease=0;
    }
  }
  async function report(origin,env,c){
    const file=await monthFile(env).catch(()=>null);
    const saved=file ? await file.read().catch(()=>null):null;
    const prior=[saved,c.valid].filter(Boolean).sort((a,b)=>
      Date.parse(b.synced_at)-Date.parse(a.synced_at) || Date.parse(a.cursor)-Date.parse(b.cursor))[0];
    if(prior)c.valid=prior;
    const run=async report=>getGPS({login:env.GPS_LOGIN,password:env.GPS_PASSWORD,
      cache:await sessionCache(origin,env).catch(()=>null),report});
    let shifts;
    if(env.BUCKET)try{
      const ledger=await env.BUCKET.get('crew/v1/records');
      shifts=(await ledger?.json())?.shifts;
    }catch{/* The day totals remain usable when the ledger is unavailable. */}
    const now=clock();
    const closedSince=prior&&!prior.more&&Array.isArray(shifts)&&shifts.some(s=>{
      const end=Date.parse(s.end?.at);
      return end>Date.parse(prior.synced_at)&&end<=now&&prior.vehicles.some(v=>String(v.id)===String(s.vehicleId));
    });
    let data=recentMonth(prior,now)&&!closedSince?prior:await run(ctx=>collectMonth(ctx,prior,closedSince));
    if(shifts&&!data.more)data=await dutyReport(data,shifts,run);
    c.valid=data;
    c.stored=!!saved&&data===saved;
    if(file&&!c.stored)try{await file.save(data);c.stored=true}catch{}
    return data;
  }
  async function load(kind,origin,env){
    const c=sources[kind];
    const now=clock();
    if(kind==='fuel'&&c.bindingJob)return c.result;
    if(c.until>now)return c.result;
    if(c.lease>now)return {error:'BUSY',retry:4};
    // A disconnected tab can cause a runtime to cancel unfinished I/O before
    // finally runs. Expire the lock even if that invocation never returns.
    const generation=c.generation=(c.generation||0)+1;
    c.lease=now+(kind==='month'?90000:kind==='fuel'&&env.FLEET_LOCAL?190000:29000);
    try{
      let data=kind==='month'?await report(origin,env,c):kind==='gps'?await getGPS({
        login:env.GPS_LOGIN,password:env.GPS_PASSWORD,cache:await sessionCache(origin,env).catch(()=>null)
      }):await getFuel({login:env.LUKOIL_LOGIN||env.LUKOIL_USERNAME,password:env.LUKOIL_PASSWORD,local:env.FLEET_LOCAL===true});
      if(c.generation!==generation)return c.result||{error:'BUSY',retry:4};
      if(kind==='fuel'&&env.FLEET_LOCAL===true)data=dieselQuotaReport(data);
      if(kind==='fuel'&&env.FLEET_LOCAL===true&&Array.isArray(data?.refuels)){
        const pending={...data,binding_status:'pending',binding_summary:{matched:0,ambiguous_or_unmatched:0,gps_unavailable:0}};
        c.result={data:pending};
        c.until=clock()+600000;
        c.bindingJob=bindFuelByLocation(data,origin,env).then(enriched=>{
          if(c.generation===generation)c.result={data:enriched};
        }).catch(()=>{
          if(c.generation===generation)c.result={data:{...data,binding_status:'partial',
            binding_summary:{matched:0,ambiguous_or_unmatched:0,gps_unavailable:data.refuels.length}}};
        }).finally(()=>{
          c.bindingJob=null;
          if(c.generation===generation)c.until=clock()+600000;
        });
        return c.result;
      }
      if(kind==='fuel' && env.FLEET_ACCESS){
        try{
          await saveFuel(env,data,'auto');
          c.result={data:{...data,has_snapshot:true}};
        }catch{c.result={data}}
      }else c.result={data};
      // Coalesce nearby tabs, but let each 4 s tick reach getlastdata even
      // when the first request had to fetch the directory and track history.
      c.until=kind==='gps'?now+2800:clock()+(kind==='month'?((data.more||data.intervals_more)?1000:60000):600000);
    }catch(e){
      if(c.generation!==generation)return c.result||{error:'BUSY',retry:4};
      const error=cleanCode(e,kind);
      const retry=/_AUTH|_CONFIG|_DENIED/.test(error)?3600:
        /_EXPIRED/.test(error)?3:/_RATE/.test(error)?180:kind==='gps'?55:120;
      c.failure=typeof e?.stage==='string' && /^[a-z0-9_]{1,32}$/.test(e.stage)?e.stage:
        ['TypeError','RangeError','TimeoutError','AbortError','ReferenceError'].includes(e?.name)?e.name:'request';
      c.phase=/^(landing|login|report|purchases|balance|registry|limits)$/.test(e?.phase)?e.phase:undefined;
      c.result=kind==='month' && c.valid && clock()-Date.parse(c.valid.synced_at)<86400000 && !/_DENIED|_AUTH/.test(error)
        ? {data:{...c.valid,more:false,status:'stale',retry,error}}:{error,retry};
      c.until=clock()+retry*1000;
    }finally{if(c.generation===generation)c.lease=0}
    return c.result;
  }
  async function fuelResult(url,env,ctx){
    const job=load('fuel',url.origin,env);
    if(!env.FLEET_ACCESS)return job;
    ctx?.waitUntil?.(job.then(()=>{},()=>{}));
    let timer;
    const cached=sources.fuel.until>clock()?null:await readFuel(env).catch(()=>null);
    const wait=cached?1600:15500;
    let live;
    try{live=await Promise.race([job,new Promise(resolve=>{timer=setTimeout(()=>resolve({error:'LUKOIL_NETWORK',stage:'step1_timeout',retry:cached?20:60}),wait)})])}
    finally{clearTimeout(timer)}
    if(!live.error)return live;
    const stage=live.stage||sources.fuel.failure,phase=live.stage?undefined:sources.fuel.phase;
    const saved=cached||await readFuel(env).catch(()=>null);
    if(!saved)return {...live,stage,phase};
    return {data:{...saved,saved_error:live.error,retry:live.retry,stage,phase,has_snapshot:true}};
  }
  async function snapshot(request,env){
    if(!localPost(request)||request.headers.get('x-fleet-view')!=='1')return responseJSON({error:'ORIGIN'},403);
    const input=await readJSON(request,5*1024*1024);
    try{
      if(input?.forget===true)await forgetFuel(env);
      else if(['extension','file','pc'].includes(input?.source))await saveFuel(env,input.report,input.source);
      else return responseJSON({error:'LUKOIL_FORMAT'},400);
      if(sources.fuel.result?.data)sources.fuel.result.data.has_snapshot=!input.forget;
      return responseJSON({ok:true});
    }catch(e){return e?.message==='LUKOIL_FORMAT'?responseJSON({error:e.message},400):responseJSON({error:'STORAGE'},503)}
  }
  // The build service has a short-lived write-only grant. It cannot create a
  // Fleet session, read any files, or publish bytes outside the deployed manifest.
  async function authorizedPublisher(request,env){
    const token=request.headers.get('x-fleet-release')||'';
    const grant=/^(\d{13}):([a-f0-9]{64})$/.exec(env.FLEET_RELEASE_WRITE||'');
    if(!grant||clock()>=Number(grant[1])||!/^[a-f0-9]{64}$/.test(token))return false;
    const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)));
    let diff=0;
    for(let i=0;i<32;i++)diff|=bytes[i]^parseInt(grant[2].slice(2*i,2*i+2),16);
    return diff===0;
  }
  return async function handler(request,env,ctx){
    const url=new URL(request.url);
    const path=url.pathname;
    if(path.startsWith('/_private/'))return new Response(null,{status:404});
    const gated=requireLogin||env.FLEET_ACCESS!==undefined;
    const isAPI=path.startsWith('/api/');
    const isProbe=['/api/fuel','/api/gps','/api/month','/api/day'].includes(path)&&
      !!env.FLEET_PROBE_KEY&&request.headers.get('x-fleet-probe')===env.FLEET_PROBE_KEY;
    let actor=null;
    // Allow only the shell, logo and regular application assets before login.
    // The full archive, file fragments, offline HTML and classic app are private.
    const shell=['/','/index','/index.html'].includes(path);
    const assets=/^\/(?:favicon\.ico|dewalla\.svg|vans\.svg|assets\/[a-zA-Z0-9._/-]+)$/.test(path);
    const classic=shell&&url.searchParams.get('classic')==='1';
    if(gated&&!isProbe){
      if(path==='/api/release'&&request.method==='POST'&&request.headers.has('x-fleet-release')){
        if(!await authorizedPublisher(request,env))return responseJSON({error:'RELEASE_GRANT'},403);
        return releaseRequest(request,env.BUCKET);
      }
      if(path.startsWith('/api/auth/'))return accessRequest(request,env,clock,()=>load('gps',url.origin,env));
      if(isAPI||classic||(!shell&&!assets)){
        try{actor=await fleetActor(request,env,clock)}
        catch{return responseJSON({error:'LOGIN_UNAVAILABLE'},503)}
        if(classic&&actor?.role!=='owner')return Response.redirect(url.origin+'/',303);
        if(!actor)return responseJSON({error:'LOGIN_REQUIRED'},401);
        const driverAsset=/^\/(?:ocr\/[\w./-]+|report-worker\.js)$/.test(path);
        if(!isAPI&&!driverAsset&&actor.role!=='owner')return responseJSON({error:'FORBIDDEN'},403);
        if(path==='/api/release'||(!isAPI&&actor.role==='owner')){
          if(actor.role!=='owner')return responseJSON({error:'FORBIDDEN'},403);
          const released=await releaseRequest(request,env.BUCKET);
          if(released)return released;
        }
        if(path==='/api/fuel/snapshot')return actor.role==='owner'?snapshot(request,env):responseJSON({error:'FORBIDDEN'},403);
      }
    }
    if(!isAPI) {
      if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405});
      if(env.ASSETS?.fetch){
        let asset=await env.ASSETS.fetch(request);
        if(gated&&!assets){
          asset=new Response(asset.body,asset);
          asset.headers.set('Cache-Control','private, no-store');
          asset.headers.set('X-Robots-Tag','noindex, nofollow');
          asset.headers.set('Referrer-Policy','same-origin');
          asset.headers.set('X-Content-Type-Options','nosniff');
        }
        if(!asset.ok || !/^\/(?:Dewalla-Fleet\.(?:zip|html)|LUKOIL-(?:Connect|Browser)\.zip)$/.test(path))return asset;
        const download=new Response(asset.body,asset);
        download.headers.set('Content-Disposition','attachment; filename="'+path.slice(1)+'"');
        download.headers.set('X-Content-Type-Options','nosniff');
        return download;
      }
      return new Response('Not found',{status:404});
    }
    const kind=path.slice(5);
    const crew=['crew','photo','quota','shift-distance'].includes(kind);
    if(!crew&&!['gps','fuel','month','day'].includes(kind))return responseJSON({error:'UNKNOWN'},404);
    if(request.method!=='GET' && !(kind==='crew'&&request.method==='POST'))return responseJSON({error:'METHOD'},405);
    const probe=isProbe;
    if(!probe&&!actor&&!request.headers.get('oai-authenticated-user-id'))return responseJSON({error:'SIGN_IN'},401);
    if(!probe && (request.headers.get('x-fleet-view')!=='1' ||
       (request.headers.has('origin') && request.headers.get('origin')!==url.origin) ||
       (request.headers.has('sec-fetch-site') && request.headers.get('sec-fetch-site')!=='same-origin')))
      return responseJSON({error:'ORIGIN'},403);
    if(crew){
      const reply=await crewRequest(request,env,clock,()=>fuelResult(url,env,ctx),
        sources.fuel.until>clock()?sources.fuel.result?.data:null,actor,async (vehicle,date)=>{
          const day=new URL('/api/day',url);
          day.searchParams.set('vehicle',vehicle);day.searchParams.set('date',date);
          return (await loadDay(day,env,false)).data?.track;
        });
      if(request.method==='POST'&&reply.ok)sources.month.until=0;
      return reply;
    }
    if(!probe&&!await fleetAccess(request,env,actor))return responseJSON({error:'FORBIDDEN'},403);
    if(kind==='day'){
      const pending=loadDay(url,env,probe);
      ctx?.waitUntil?.(pending.then(()=>{},()=>{}));
      const {data,error,retry,status}=await pending;
      if(error)return responseJSON({error,retry},status);
      if(!probe)return responseJSON(data);
      return responseJSON({ok:true,source:'day',points:data.track.length,
        gaps:data.track.filter(p=>p.gap_before).length,
        ignition:data.track.filter(p=>typeof p.ignition==='boolean').length});
    }
    const pending=kind==='fuel'&&!probe?fuelResult(url,env,ctx):load(kind,url.origin,env);
    ctx?.waitUntil?.(pending.then(()=>{},()=>{}));
    const result=await pending;
    if(result.error)return responseJSON(probe?{...result,stage:sources[kind].failure}:result,503);
    if(probe){
      const d=result.data, vehicles=d.vehicles||[];
      if(kind==='month')return responseJSON({ok:true,status:d.status,more:d.more,
        stored:!!sources.month.stored,vehicles:vehicles.length,days:vehicles.map(v=>v.days.length),
        mileageDays:vehicles.map(v=>v.days.filter(d=>d.distance_km!=null).length),
        moves:vehicles.map(v=>v.trips.length),warnings:d.warnings,error:d.error});
      return responseJSON({source:kind,ok:true,vehicles:vehicles.length,
        ...(kind==='gps'?{checked_at:d.synced_at}:{}),
        positions:vehicles.filter(x=>x.position).length,fresh:vehicles.filter(x=>x.position?.is_fresh).length,
        tracks:vehicles.filter(x=>x.track?.length>1).length,
        purchases:d.refuels?.length,cards:d.cards?.length,balance:d.account_balance_azn!=null,warnings:d.warnings});
    }
    return responseJSON(result.data);
  };
}
export default {fetch:makeHandler(makeGPS(),fuel,Date.now,true)};
