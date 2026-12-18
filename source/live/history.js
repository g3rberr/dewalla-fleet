;((host)=>{
'use strict';
// The Flutter cards and the interactive map share one in-memory archive.
// Neither the rolling hour nor a current position is a substitute for a day.
const dates=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Baku',year:'numeric',month:'2-digit',day:'2-digit'});
const dayOf=t=>Number.isFinite(t)?dates.format(t):'';
const calendar=date=>typeof date==='string'&&/^\d{4}-\d\d-\d\d$/.test(date)&&
  Number.isFinite(Date.parse(date))&&new Date(date).toISOString().slice(0,10)===date&&date<=dayOf(Date.now());
const stamp=s=>typeof s==='string'&&/(?:Z|[+-]\d\d:?\d\d)$/i.test(s)?Date.parse(s):NaN;
const pending=new Map(),stored=new Map(), intervals=new WeakMap();
const reason=code=>({
  GPS_RATE:'Лимит GPS. Повтори позже.',GPS_DENIED:'Нет доступа к истории.',GPS_DATE:'Проверь дату поездки.',
  BUSY:'Сервис занят. Повтори позже.',SIGN_IN:'Сессия истекла. Открой панель заново.'
})[code]||'Не удалось получить трек.';
function trip(day,record){
  const from=stamp(record?.started_at),to=stamp(record?.ended_at);
  if(!Number.isFinite(to)||from>to||dayOf(from)!==day)return null;
  return {date:day,from,to,started_at:record.started_at,ended_at:record.ended_at,
    distance_km:record.distance_km,moving_seconds:record.moving_seconds,partial:dayOf(to)!==day};
}
function trips(car,day){
  const source=car?.trips;
  if(!Array.isArray(source))return [];
  if(!intervals.has(source)){
    const map=new Map();
    for(const row of source){
      const key=dayOf(stamp(row?.started_at));
      if(!key)continue;
      const item=trip(key,row);
      if(!item)continue;
      if(!map.has(key))map.set(key,[]);
      map.get(key).push(item);
    }
    for(const rows of map.values())rows.sort((a,b)=>a.from-b.from);
    intervals.set(source,map);
  }
  return intervals.get(source).get(day)||[];
}
function portion(track,span){
  if(!span)return track;
  let lo=0,hi=track.length;
  while(lo<hi){
    const mid=(lo+hi)>>1;
    if(stamp(track[mid].recorded_at)<span.from)lo=mid+1;else hi=mid;
  }
  hi=lo;
  while(hi<track.length&&stamp(track[hi].recorded_at)<=span.to)hi++;
  return track.slice(lo,hi);
}
function retryDelay(signal,ms){
  return new Promise((resolve,reject)=>{
    const cancel=()=>{clearTimeout(timer);reject(Error('ABORT'))};
    const timer=setTimeout(()=>{signal.removeEventListener('abort',cancel);resolve()},ms);
    if(signal.aborted)cancel();
    else signal.addEventListener('abort',cancel,{once:true});
  });
}
async function download(id,date,signal,subscribers){
  const url='/api/day?vehicle='+encodeURIComponent(id)+'&date='+date;
  for(let i=0;;i++){
    const res=await host.fetch(url,{headers:{'X-Fleet-View':'1',Accept:'application/json'},cache:'no-store',credentials:'same-origin',redirect:'error',signal});
    const data=await res.json();
    if(signal.aborted)throw Error('ABORT');
    // The provider may still be completing a previous selection.
    if(data.error==='BUSY'&&i<28){
      // A cancelled HTTP request may leave the server finishing the old
      // day. Respect the lease and cancel the wait on the next selection.
      const seconds=Number(data.retry??res.headers?.get?.('Retry-After'));
      const delay=seconds>0&&seconds<=85?Math.ceil(seconds):3;
      for(const listener of subscribers)listener(delay);
      await retryDelay(signal,delay*1000);
      if(signal.aborted)throw Error('ABORT');
      for(const listener of subscribers)listener(0);
      continue;
    }
    if(!res.ok||data.date!==date||String(data.vehicle_id)!==id||!Array.isArray(data.track)||data.track.length>2400)
      throw Error(data.error||'FORMAT');
    let prior=-Infinity;
    for(const row of data.track){
      const time=stamp(row?.recorded_at);
      if(dayOf(time)!==date||time<=prior||!Number.isFinite(row.latitude)||!Number.isFinite(row.longitude)||
        Math.abs(row.latitude)>90||Math.abs(row.longitude)>180||(!row.latitude&&!row.longitude))throw Error('FORMAT');
      prior=time;
    }
    return data;
  }
}
function read(vehicle,date,{signal,force=false,onRetry}={}){
  const id=String(vehicle),key=id+'/'+date;
  if(!calendar(date)||!id||signal?.aborted)return Promise.reject(Error('GPS_DATE'));
  const ready=stored.get(key);
  if(!force&&ready?.until>Date.now())return Promise.resolve(ready.data);
  let job=pending.get(key);
  if(!job||job.abort.signal.aborted){
    const abort=new AbortController(),timeout=setTimeout(()=>abort.abort(),86000);
    job={abort,users:0,subscribers:new Set()};
    pending.set(key,job);
    job.task=download(id,date,abort.signal,job.subscribers).then(data=>{
      if(!abort.signal.aborted){
        stored.delete(key);
        stored.set(key,{data,until:Date.now()+(date===dayOf(Date.now())?40000:220000)});
        while(stored.size>6)stored.delete(stored.keys().next().value);
      }
      return data;
    }).finally(()=>{
      clearTimeout(timeout);
      if(pending.get(key)===job)pending.delete(key);
    });
  }
  job.users++;
  if(onRetry)job.subscribers.add(onRetry);
  let detached=false;
  const detach=()=>{
    if(detached)return;
    detached=true;signal?.removeEventListener('abort',detach);
    job.users--;job.subscribers.delete(onRetry);
    if(!job.users&&pending.get(key)===job)job.abort.abort();
  };
  signal?.addEventListener('abort',detach,{once:true});
  return job.task.finally(detach);
}
host.fleetHistory=Object.freeze({read,trip,trips,portion,dayOf,calendar,reason});
})(window);
