'use strict';
// Isolated read-only companion. Source ports remain unchanged.
const http=require('node:http'),path=require('node:path'),fs=require('node:fs'),{setTimeout:delay}=require('node:timers/promises');
function configuredPort(key,fallback){
 const value=process.env[key]??String(fallback), port=Number(value);
 if(!/^\d{4,5}$/.test(value)||!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid local port: '+key);
 return port;
}
const dir=path.resolve(__dirname,'../..'),port=configuredPort('DEWALLA_PREVIEW_PORT',3049);
const gpsPort=configuredPort('DEWALLA_GPS_SOURCE_PORT',3000),fuelPort=configuredPort('DEWALLA_FUEL_SOURCE_PORT',3047);
if(port===gpsPort||port===fuelPort)throw Error('The preview and source ports must be different');
const priv=path.join(dir,'.dewalla-derived'),dbPath=path.join(priv,'calculated-shifts.sqlite'),ledgerPath=path.join(priv,'shift-archive.json');
const calendar=require('./calendar-bridge.cjs'),calendarFile=path.join(priv,'calendar-first-day.json');
const ownerMode=process.env.DEWALLA_PREVIEW_ARCHIVE==='1';
const {createSplitBinding,preserveExactProof,loadPackagedStations}=require('./split-fuel-bind.cjs');
const {makeHandler}=require('../fleet-preview.cjs');
const readSchedule=require('./schedule-config.cjs').scheduleConfig;
const headers={'X-Fleet-View':'1','Sec-Fetch-Site':'same-origin'};
const allowed=new Map([['/api/gps',gpsPort],['/api/month',gpsPort],['/api/day',gpsPort],['/api/fuel',fuelPort],['/api/crew',gpsPort],['/api/photo',gpsPort]]);
const flights=new Map(), health={gps:null,month:null,fuel:null};
const json=(body,status=200)=>Response.json(body,{status});
function shared(key,fn){if(!flights.has(key))flights.set(key,fn().finally(()=>flights.delete(key)));return flights.get(key)}
const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Baku',year:'numeric',month:'2-digit',day:'2-digit'}).format(Date.now());
async function fetchSource(p,url,timeout=25000){return fetch(new URL(url,'http://127.0.0.1:'+p),{headers,redirect:'error',signal:AbortSignal.timeout(timeout)});}
const isJSON=r=>r.headers.get('content-type')?.startsWith('application/json');
async function source(p,url,name){
 const timeout=name==='fuel'?200000:['month','day','bindingDay'].includes(name)?83000:23000;
 return shared(p+url,async()=>{
  try{
   let r=await fetchSource(p,url,timeout), b=isJSON(r)?await r.json():null;
   if(name!=='fuel'&&name!=='bindingDay'&&r.status===503&&b?.error==='BUSY'){
    const sec=Number(b.retry);
    await delay(Math.min(6500,Math.max(3000,(Number.isFinite(sec)&&sec>0?sec:4)*1000+250)));
    r=await fetchSource(p,url,timeout);b=isJSON(r)?await r.json():null;
   }
   if(Object.hasOwn(health,name)){
    const latestOK=r.ok&&b;
    health[name]={checkedAt:new Date().toISOString(),http:r.status,code:typeof b?.error==='string'?b.error:null,
     lastSuccess:latestOK?(b.synced_at||new Date().toISOString()):(health[name]?.lastSuccess||null),
     saved:!!b?.saved_source,warning:typeof b?.saved_error==='string'?b.saved_error:null};
   }
   return {status:r.status,body:b??{error:'SOURCE_UNAVAILABLE'}};
  }catch{
   if(Object.hasOwn(health,name))health[name]={checkedAt:new Date().toISOString(),http:503,code:'SOURCE_UNAVAILABLE',lastSuccess:health[name]?.lastSuccess||null};
   return {status:503,body:{error:'SOURCE_UNAVAILABLE'}};
  }
 });
}
const reconciler=createSplitBinding({
 enabled:ownerMode&&gpsPort!==fuelPort,
 fetchOwner:()=>source(gpsPort,'/api/crew','crew'),
 fetchRoster:()=>source(gpsPort,'/api/gps','gps'),
 fetchDay:(id,date)=>source(gpsPort,'/api/day?'+new URLSearchParams({vehicle:id,date}),'bindingDay'),
 loadStations:()=>loadPackagedStations(path.join(dir,'dist/client')),
});
let tried=null;
function monthly(result){
 if(result.status!==200||!result.body?.synced_at||!Array.isArray(result.body.vehicles))return;
 try{
  const config=readSchedule(dir);
  // The provider keeps the same snapshot timestamp while older days arrive in
  // batches; each changed batch must be persisted, not just the first one.
  const key=JSON.stringify([result.body.synced_at,result.body.cursor,result.body.more,config,
   result.body.vehicles.map(v=>[v.id,(v.days||[]).map(d=>[d.date,d.distance_km,d.engine_seconds,d.idle_seconds])])]);
  if(tried===key)return;
  const {syncCalculatedShifts}=require('./calculated-shifts.cjs');
  syncCalculatedShifts({dbPath,month:result.body,...config,today:today()});
  tried=key;
 }catch(e){console.error('Calculated history refresh failed:',e?.code||e?.name||'ERROR')}
}
function projectCrew(crew){
 if(crew?.role!=='owner')return crew;
 const result={...crew};
 try{const db=require('./calculated-shifts.cjs');result.calculatedShifts=db.listCalculatedShifts({dbPath});}
 catch{result.calculatedShifts=[];}
 if(ownerMode){
  try{
   const {archiveSummary}=require('./shift-quarantine.cjs');
   const q=archiveSummary({ledgerPath,crew});
   if(q.status==='matched'){
    const archived=crew.shifts.find(s=>String(s.id)===String(q.matchedId));
    result.shifts=crew.shifts.filter(s=>s!==archived);
    if(archived){
     result.archivedPrivacyVehicles=[{vehicleId:archived.vehicleId,plate:archived.plate}];
     result.archivedTestShiftCount=1;
    }
   }
  }catch(e){console.error('Quarantine read failed:',e?.code||e?.name||'ERROR');}
 }
 return result;
}
const handler=makeHandler({root:path.join(dir,'dist/client'),port,env:{},fetchAPI:async req=>{
 const from=new URL(req.url),p=allowed.get(from.pathname);
 if(req.method!=='GET'||!p)return json({error:'READ_ONLY'},405);
 const route=from.pathname+from.search,name=from.pathname.split('/').pop();
 if(name==='photo'){
  const id=from.searchParams.get('id');
  if(!id||!/^[-a-zA-Z0-9_]{1,160}$/.test(id)||[...from.searchParams].length!==1)return json({error:'PHOTO_NOT_FOUND'},404);
  try{
   const r=await fetchSource(gpsPort,route,16000);
   if((r.ok&&r.headers.get('content-type')==='image/jpeg')||(!r.ok&&isJSON(r)))return r;
  }catch{}
  return json({error:'PHOTO_UNAVAILABLE'},503);
 }
 if(name==='fuel'){
  if(gpsPort===fuelPort){const result=await source(fuelPort,route,'fuel');return json(result.body,result.status)}
  const [live,old]=await Promise.all([source(fuelPort,route,'fuel'),source(gpsPort,'/api/fuel','priorFuel')]);
  const {status,body}=live;
  if(status!==200||!Array.isArray(body.refuels))return json(body,status);
  return json(reconciler.project(preserveExactProof(body,old.body)),status);
 }
 const got=name==='month'?await fetchMonth():await source(p,route,name);
 if(name==='crew'&&got.status===200)return json(projectCrew(got.body));
 return json(got.body,got.status);
}});
const server=http.createServer((req,res)=>{
 if(!['GET','HEAD'].includes(req.method)){res.writeHead(405,{'Cache-Control':'no-store'});res.end();return;}
 if(req.url==='/health/sources'&&req.headers['x-fleet-view']==='1'){
  res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
  res.end(JSON.stringify({checkedAt:new Date().toISOString(),sources:{...health,fuel:health.fuel?{...health.fuel,binding:reconciler.status()}:null}}));return;
 }
 if(req.url==='/'){
  const write=res.writeHead.bind(res),end=res.end.bind(res);let html=false;
  res.writeHead=(status,h)=>{if(status===200&&String(h?.['Content-Type']).startsWith('text/html')){html=true;delete h['Content-Length'];}return write(status,h);};
  res.end=(body,...rest)=>{if(html&&body)body=String(body).replace(/(<body[^>]*>)/i,'$1<div role="status" style="padding:8px 12px;background:#24221f;color:#fff6ed;text-align:center;font:14px system-ui">Рабочая копия · расчётная история сохраняется локально · исходная система не меняется</div>');return end(body,...rest);};
 }
 handler(req,res);
});
async function fetchMonth(){
 return shared('month-projected',async()=>{
  const got=await source(gpsPort,'/api/month','month');if(got.status!==200||!Array.isArray(got.body?.vehicles))return got;
  // Persist the original rolling snapshot, not an enriched view carrying older
  // day evidence. The derived ledger keeps each day's real source watermark.
  monthly(got);
  let body;try{body=calendar.integrate(got.body,calendarFile)}
  catch(e){console.error('Calendar history refresh failed:',e?.code||e?.name||'ERROR');
    body={...got.body,calendar_month:{...calendar.coverage(got.body),retention:'unavailable'}}}
  if(health.month)health.month.calendar=body.calendar_month;
  return {...got,body};
 });
}
function refreshInBackground(){return shared('month-refresh',()=>calendar.drain(fetchMonth)).catch(()=>{})}
fs.mkdirSync(priv,{recursive:true,mode:0o700});
server.listen(port,'127.0.0.1',()=>{
 console.log('Dewalla Fleet · working preview · http://127.0.0.1:'+port+'/');
 void refreshInBackground();
});
// LUKOIL is already refreshed by its dedicated service every ten minutes.
// Do not start another login loop or fetch daily tracks in the background.
const interval=setInterval(refreshInBackground,15*60*1000);
interval.unref();
