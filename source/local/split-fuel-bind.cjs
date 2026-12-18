'use strict';
// One local owner-only job. Do not use this code for a shared/cloud viewer.
// Coordinates live only inside one invocation of the existing matcher.
// Never publish or persist locations, trajectories or unmasked receipts.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const DAY=86400000,BAKU=14400000,M=60000,WINDOW=180000,COOLDOWN=15*M,MAX_READS=12,MAX_CARS=12;
const hash=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
const date=t=>new Date(t+BAKU).toISOString().slice(0,10);
const instant=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(v)&&v.length<=40?Date.parse(v):NaN;
const isId=v=>typeof v==='string'&&/^\d{1,15}$/.test(v);
const plate=v=>typeof v==='string'&&/^\d{2}[- ]?[a-z]{2}[- ]?\d{3}$/i.test(v)?v.toUpperCase().replace(/[- ]/g,''):'';
const number=(x,max)=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=max;
const flag=v=>typeof v==='string'&&/^(?:gps_station_code|gps_station_location)$/.test(v);
const unlinked=r=>r&&!r.vehicle_id&&!r.vehicle_plate;
const bound=r=>isId(r?.vehicle_id)&&plate(r.vehicle_plate)&&flag(r.binding_source)&&
 number(r.binding_distance_m,300)&&number(r.binding_time_delta_seconds,180);
const ageOK=(v,now)=>Number.isFinite(v)&&v<=now+1000&&now-v<=45*M;
function recordKey(r){
 if(!r||typeof r.id!=='string'||!r.id.trim()||r.id.length>160||!Number.isFinite(instant(r.occurred_at))||
   typeof r.station!=='string'||!r.station.trim()||r.station.length>180||!number(r.liters,1e8)||r.liters===0||!number(r.amount_azn,1e9))return '';
 return hash([r.id,instant(r.occurred_at),r.station,r.liters,r.amount_azn,
   r.card_id??null,r.card_suffix??r.suffix??null,r.fuel_type??null]);
}
function counts(rows){
 const out=new Map();
 for(const r of rows){if(typeof r?.id==='string'&&r.id)out.set(r.id,(out.get(r.id)||0)+1)}
 return out;
}
function copyProof(sale,proof){
 if(!bound(proof)||!sale||sale.vehicle_id&&String(sale.vehicle_id)!==proof.vehicle_id||
   sale.vehicle_plate&&plate(sale.vehicle_plate)!==plate(proof.vehicle_plate))return sale;
 return {...sale,vehicle_id:proof.vehicle_id,vehicle_plate:proof.vehicle_plate,
   vehicle_name:typeof proof.vehicle_name==='string'?proof.vehicle_name.slice(0,180):null,binding_source:proof.binding_source,
   binding_distance_m:proof.binding_distance_m,binding_time_delta_seconds:proof.binding_time_delta_seconds};
}
function preserveExactProof(live,old){
 if(!Array.isArray(live?.refuels)||!Array.isArray(old?.refuels))return live;
 const a=counts(live.refuels),b=counts(old.refuels),proof=new Map();
 for(const r of old.refuels){
  if(b.get(r?.id)!==1||!bound(r))continue;
  const k=recordKey(r);if(k)proof.set(k,r);
 }
 return {...live,refuels:live.refuels.map(r=>a.get(r?.id)===1&&unlinked(r)?copyProof(r,proof.get(recordKey(r))):r)};
}
function eligibleReport(b,now){
 const t=instant(b?.synced_at),today=date(now),from=today.slice(0,7)+'-01',w=b?.purchase_window;
 if(b?.error||b?.saved_source||b?.status==='stale'||!Array.isArray(b?.refuels)||!ageOK(t,now)||date(t)!==today||
   !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(w?.from)||w.from>from||w.to!==today)return null;
 const ids=counts(b.refuels),out=[];
 for(const r of b.refuels){
  if(!unlinked(r)||ids.get(r.id)!==1)continue;
  const key=recordKey(r);if(!key)continue;
  const at=instant(r.occurred_at),d=date(at),floor=Date.parse(d+'T00:00:00+04:00');
  if(d>=from&&d<=today&&at+WINDOW<=t&&at-WINDOW>=floor&&at+WINDOW<floor+DAY)out.push({key,at,d,r});
 }
 return {from,today,out:out.sort((a,b)=>b.at-a.at)};
}
function roster(b){
 if(!Array.isArray(b?.vehicles)||b.vehicles.length<1||b.vehicles.length>MAX_CARS||b.error||b.saved_source||
   b.status==='stale'||b.warnings?.some(w=>/^GPS_(?:AUTH|DENIED|CONFIG|EXPIRED|RATE)$/.test(w)))return null;
 const cars=b.vehicles.map(v=>({id:v?.id,plate_number:plate(v?.plate_number??v?.plate),name:typeof v?.name==='string'?v.name.slice(0,180):''}));
 if(cars.some(v=>!isId(v.id)||!v.plate_number)||new Set(cars.map(v=>v.id)).size!==cars.length||
   new Set(cars.map(v=>v.plate_number)).size!==cars.length)return null;
 return cars.sort((a,b)=>a.id.localeCompare(b.id));
}
function loadPackagedStations(root){
 const folder=path.join(root,'city'),out=[];
 for(const name of ['stations.json','lukoil-az-receipt-stations.json']){
  const p=path.join(folder,name);let fd;
  try{
   const s=fs.lstatSync(p);if(!s.isFile()||s.size>1000000)continue;
   fd=fs.openSync(p,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
   const info=fs.fstatSync(fd);if(!info.isFile()||info.ino!==s.ino||info.dev!==s.dev||info.size>1000000)continue;
   const data=JSON.parse(fs.readFileSync(fd,'utf8'));
   for(const c of Array.isArray(data?.candidates)?data.candidates:[]){
    if(!c||typeof c.name!=='string'||!c.name.trim()||!Number.isFinite(c.latitude)||!Number.isFinite(c.longitude)||
       Math.abs(c.latitude)>90||Math.abs(c.longitude)>180||(!c.latitude&&!c.longitude))continue;
    const official=name.startsWith('lukoil')&&c.source==='lukoil_locator'&&
      c.sourceUrl==='https://www.lukoil.az/az/Suruculere/Lokator';
    const osm=name==='stations.json'&&(!c.source||c.source==='osm')&&/lukoil/i.test(c.name)&&/^(node|way|relation)\/\d+$/.test(c.osmId);
    if(official||osm)out.push({name:c.name,latitude:c.latitude,longitude:c.longitude,city:c.city,post_code:c.post_code,source:official?'lukoil_locator':'osm'});
   }
  }catch{}finally{if(fd!==undefined)fs.closeSync(fd)}
 }
 return {candidates:out};
}
function createSplitBinding({enabled=false,fetchOwner,fetchRoster,fetchDay,loadStations,now=Date.now,
  bind=async(...args)=>(await import('../server/fuel-bind.mjs')).bindFuelReport(...args)}={}){
 const results=new Map();
 let job=null,notBefore=0,scope=null,activeKeys=new Set(),state=null;
 function remember(key,value){
  results.set(key,value);while(results.size>3000)results.delete(results.keys().next().value);
 }
 function project(report){
  const current=now(),eligible=enabled&&eligibleReport(report,current);
  if(!eligible)return report;
  let confirmed=0;
  const currentMonth=r=>{
   const at=instant(r?.occurred_at);return Number.isFinite(at)&&date(at).slice(0,7)===eligible.from.slice(0,7)
  };
  const applied=new Map();
  for(const e of eligible.out){
   const cached=results.get(e.key);
   if(cached?.until>current&&cached.proof){confirmed++;applied.set(e.r,cached.proof)}
  }
  const projected=report.refuels.map(r=>applied.has(r)?copyProof(r,applied.get(r)):r);
  const todo=eligible.out.filter(e=>!(results.get(e.key)?.until>current))
   .sort((a,b)=>(results.get(a.key)?.attemptedAt??0)-(results.get(b.key)?.attemptedAt??0)); // Do not starve older receipts.
  if(!job&&todo.length&&notBefore<=current){
   activeKeys=new Set(todo.map(x=>x.key));
   state={status:'pending',checkedAt:new Date(current).toISOString()};
   job=run(todo,eligible,current).catch(()=>{
    state={status:'partial',reason:'binding_unavailable',checkedAt:new Date(now()).toISOString()};
   }).finally(()=>{job=null;activeKeys=new Set();notBefore=Math.max(notBefore,now()+COOLDOWN)});
  }
  const remaining=projected.filter(r=>unlinked(r)&&currentMonth(r)).length;
  if(!remaining&&!confirmed)return report;
  const pending=!!job&&todo.some(e=>activeKeys.has(e.key));
  const binding_status=remaining?(pending?'pending':'partial'):projected.some(unlinked)?'partial':'complete';
  return {...report,refuels:projected,binding_status,binding_retry_after:pending?60:undefined,
   binding_period:{from:eligible.from,to:eligible.today},
   binding_summary:{...report.binding_summary,split_matched:confirmed,split_unresolved:remaining}};
 }
 async function run(todo,eligible,started){
  const owner=await fetchOwner();
  if(owner?.status!==200||owner.body?.role!=='owner'||!Array.isArray(owner.body.drivers)||!Array.isArray(owner.body.shifts)){
   results.clear();scope=null;state={status:'partial',reason:'owner_unconfirmed',checkedAt:new Date(now()).toISOString()};return;
  }
  const gps=await fetchRoster(),cars=gps?.status===200&&roster(gps.body);
  if(!cars){results.clear();scope=null;state={status:'partial',reason:'gps_roster_unavailable',checkedAt:new Date(now()).toISOString()};return}
  const signature=hash(cars.map(v=>[v.id,v.plate_number]));
  if(scope&&scope!==signature)results.clear();scope=signature;
  const stations=await loadStations();
  if(!stations?.candidates?.length){state={status:'partial',reason:'station_catalog_unavailable',checkedAt:new Date(now()).toISOString()};return}
  const days=new Map(),limit=Math.floor(MAX_READS/cars.length);
  for(const e of todo){
   if(!days.has(e.d)&&days.size>=limit)continue;
   if(!days.has(e.d))days.set(e.d,[]);days.get(e.d).push(e);
  }
  let blocked=false,reads=0;
  const matchById=new Map(),items=[...days.values()].flat();
  const result=await bind({refuels:items.map(e=>e.r)}, {
   vehicles:cars,stations,now:started,requireAllFixes:true,strictStationEvidence:true,
   readDay:async (id,d)=>{
    // All requests stay serialized. Stop at the first upstream error so
    // provider rate limits, expired auth, and leases are never polled around.
    if(blocked||reads>=MAX_READS||now()-started>150000||!days.has(d)||!cars.some(c=>c.id===id))return null;
    reads++;
    let response;try{response=await fetchDay(id,d)}catch{response=null}
    const b=response?.body;
    if(response?.status!==200||b?.date!==d||b.vehicle_id!==id||!Array.isArray(b.track)||b.track.length>2400){
     const retry=Number(b?.retry);
     if(Number.isFinite(retry)&&retry>0)notBefore=Math.max(notBefore,now()+Math.min(retry*1000,7*DAY));
     blocked=true;return null;
    }
    const times=days.get(d).map(e=>e.at);
    const track=b.track.filter(p=>{const t=instant(p?.recorded_at);return times.some(at=>Math.abs(at-t)<=WINDOW)});
    return {track}; // discard the rest of the authorized day response
   },
  });
  for(const r of result?.refuels||[])if(bound(r))matchById.set(r.id,r);
  for(const e of items){
   const proof=matchById.get(e.r.id);
   const attemptedAt=now();
   remember(e.key,{proof:proof?copyProof({},proof):null,attemptedAt,until:attemptedAt+(proof?DAY:COOLDOWN)});
  }
  state={status:blocked||matchById.size<items.length||items.length<todo.length?'partial':'complete',
   reason:blocked?'gps_day_unavailable':matchById.size<todo.length?'incomplete_binding':'verified',checkedAt:new Date(now()).toISOString(),
   seen:items.length,matched:matchById.size,gpsVehicleDays:reads};
 }
 return {project,status:()=>state,settled:()=>job??Promise.resolve()};
}
module.exports={createSplitBinding,preserveExactProof,loadPackagedStations};
