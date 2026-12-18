;((host)=>{
'use strict';
// Receipt text, a public station directory, and a vehicle binding are three
// independent sources. Catalog requests contain no vehicle or receipt data.
// Stationary observations use only the caller’s already-authorized in-memory data.
const clean=s=>typeof s==='string'&&s.length<=260?s.trim():'';
const fold=s=>clean(s).normalize('NFKC').toLocaleLowerCase('ru').replace(/[‐‑‒–—−]/g,'-');
const nameKey=s=>fold(s).replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\s+/g,' ');
const azCity=s=>fold(s).normalize('NFD').replace(/\p{M}/gu,'').replace(/ə/g,'e').replace(/ı/g,'i').replace(/[^a-z0-9]+/g,' ').trim();
const cities='baku baki absheron abseron sumgayit sumqayit xirdalan ganja ganca gyandzha goygol yevlax barda xachmaz khachmaz tovuz qazax gazax guba quba shamakha shamakhi gabala agjabedi agdash masalli lankaran lenkoran beylagan sabirabad salyan bilasuvar seki sheki mingachevir mingecevir nakhchivan naxcivan jabrayil shusha susa zagatala balakan shamkir samukh imishli agdam agstafa goychay goycay neftchala ordubad'.split(' ');
const LOCATOR='https://www.lukoil.az/az/Suruculere/Lokator';
function isAZ(row){
 const country=clean(row.country_code||row.countryCode);
 if(country)return /^az$/i.test(country);
 return /^AZ(?:\b|[ -]|\d{4}\b)/i.test(clean(row.post_code))||
  cities.some(city=>azCity(row.city)===city||azCity(row.city).startsWith(city+' '));
}
const suffixes={'а':'a','ф':'f'};
function issuerCode(value,dir=false){
 // Do not turn a street or postal number, OSM name, or card suffix into a branch.
 const text=clean(value).toLowerCase().normalize('NFC').replace(/[‐‑‒–—−]/g,'-');
 const re=dir?/(?:^|[^\p{L}\p{N}])(?:№\s*(?:(?:азс|azs)\s*)?|(?:азс|azs)\s*(?:№|no\.?)?\s*[-:#]?\s*)(\d{1,3})\s*([afаф])?$/u:
 /^(?:азс|azs)\s*(?:[-:#№]|no\.?)?\s*(\d{1,3})\s*([afаф])?$/u;
 const m=re.exec(text);return m?m[1]+(suffixes[m[2]]||m[2]||''):'';
}
const safeOsm=s=>/^(?:node|way|relation)\/[1-9]\d{0,16}$/.test(clean(s));
const validCoords=r=>Number.isFinite(r.latitude)&&Math.abs(r.latitude)<=90&&Number.isFinite(r.longitude)&&Math.abs(r.longitude)<=180&&!!(r.latitude||r.longitude);
const ownerName=s=>/(?:^|[^\p{L}\p{N}])(?:lukoil|лукойл)(?=$|[^\p{L}\p{N}])/u.test(fold(s));
function brandOf(r){
 if(r.source==='lukoil_locator')return 'lukoil';
 const brand=clean(r.brand);
 if(brand)return ownerName(brand)?'lukoil':'other';
 if(ownerName(r.name))return 'lukoil';
 if(/^(?:lunoil|socar|azpetrol|shell|bp)(?:\s|$)/u.test(nameKey(r.name)))return 'other';
 return 'unknown';
}
function eligible(row){return row&&typeof row==='object'&&clean(row.name)&&
 (row.source==='lukoil_locator'?isAZ(row):(!row.source||row.source==='osm')&&safeOsm(row.osmId))}
function publicStation(row,cat){
 let official=row.source==='lukoil_locator';
 return {name:clean(row.name),latitude:row.latitude,longitude:row.longitude,
  source:official?'lukoil_locator':'osm',attribution:official?'Справочник АЗС LUKOIL Azerbaijan':clean(cat.attribution)||'© OpenStreetMap contributors · ODbL',
  address:clean(row.address)||null,checkedAt:official&&/^\d{4}-\d{2}-\d{2}$/.test(clean(cat.issuerCheckedAt||cat.checkedAt))?(cat.issuerCheckedAt||cat.checkedAt):null,sourceUrl:official?LOCATOR:'https://www.openstreetmap.org/'+row.osmId};
}
const missing={
 unmatched:'В справочнике нет точного совпадения с чеком.',
 ambiguous:'Под это обозначение подходят несколько АЗС. Точка не выбрана.',
 unavailable:'Справочник АЗС недоступен. Место не проверено.'
};
function no(status){return {status,brand:'unknown',label:missing[status],station:null}}
function directoryCode(r){
 const named=issuerCode(r.name,true);
 if(!clean(r.stationCode))return named;
 const explicit=issuerCode('AZS '+clean(r.stationCode));
 return !explicit||(named&&named!==explicit)?'':explicit;
}
function resolveStation(receipt,catalog){
 if(!Array.isArray(catalog?.candidates)||catalog.candidates.length===0)return no('unavailable');
 const receiptLabel=typeof receipt==='string'?receipt:receipt?.station;
 const key=nameKey(receiptLabel),code=issuerCode(receiptLabel),rows=catalog.candidates.filter(eligible);
 // A brand alone is never a branch identifier, even if this catalog has only one location.
 if(!key||/^(?:азс|azs|lukoil|лукойл|socar|shell|azpetrol|bp|lunoil)$/u.test(key))return no('unmatched');
 const matches=code?rows.filter(r=>r.source==='lukoil_locator'&&directoryCode(r)===code):
   rows.filter(r=>nameKey(r.name)===key);
 if(!matches.length){
  const partial=catalog.coverage&&(code?!catalog.coverage.issuer:(!catalog.coverage.osm||!catalog.coverage.issuer));
  return no(partial?'unavailable':'unmatched');
 }
 // Missing coordinates, conflicting brands or distinct points cannot be
 // disambiguated by taking the first result or by looking up a driver's route.
 const first=matches[0], brand=brandOf(first);
 if(!validCoords(first))return no(matches.length>1?'ambiguous':'unmatched');
 if(matches.some(r=>!validCoords(r)||r.latitude!==first.latitude||r.longitude!==first.longitude||brandOf(r)!==brand))return no('ambiguous');
 const station=publicStation(matches.find(r=>r.source==='lukoil_locator')||first,catalog);
 const src=station.source==='osm'?'OpenStreetMap':'справочнику LUKOIL';
 const labels={lukoil:'АЗС LUKOIL найдена',other:'Найдена АЗС другой сети',unknown:'Найдена АЗС, сеть не подтверждена'};
 return {status:'matched',brand,label:labels[brand]+' по '+src+'.',station}
}
const utc=value=>{
 // No local-machine timezone for ambiguous legacy wall-clock strings.
 const s=clean(value);if(!/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d{1,9})?)?(?:Z|[+-]\d\d:\d\d)$/i.test(s))return null;
 const n=Date.parse(s);return Number.isFinite(n)?new Date(n).toISOString():null;
};
function describe(receipt,catalog){
 const place=resolveStation(receipt,catalog),occurredAt=utc(receipt?.occurred_at);
 const unknown={status:'unverified',label:'Местоположение машины при покупке не подтверждено GPS.',distanceM:null,timeDeltaSeconds:null};
 const d=receipt?.binding_distance_m,t=receipt?.binding_time_delta_seconds,k=receipt?.binding_source;
 const method=k==='gps_station_code'||k==='gps_station_location';
 // Newer fleet reports may also resolve a historical disagreement between the ID and plate.
 const hasVehicle=typeof receipt?.vehicle_id==='number'?Number.isFinite(receipt.vehicle_id):!!clean(receipt?.vehicle_id)||!!clean(receipt?.vehicle_plate);
 if(!occurredAt||!method||!hasVehicle||receipt?.vehicleAttribution==='conflict'||
    !Number.isFinite(d)||d<0||d>300||!Number.isFinite(t)||t<0||t>180){
  return {occurredAt,place,gps:unknown};
 }
 const exact=k==='gps_station_code'&&place.status==='matched'&&place.brand==='lukoil';
 return {occurredAt,place,gps:{status:exact?'at_station':'near_network',distanceM:d,timeDeltaSeconds:t,
  label:exact?'GPS зафиксировал машину рядом с АЗС из чека.':
   'GPS зафиксировал машину рядом с АЗС LUKOIL; совпадение с конкретным филиалом не подтверждено.'}};
}
// A time bracket supported by local samples, NOT arrival/departure, continuous
// parking, a particular station, or an inferred driver. Never load a track here.
function stationaryNearReceipt(points,atMs){
 if(!Number.isFinite(atMs)||!Array.isArray(points)||points.length<3||points.length>7200)return null;
 const rad=Math.PI/180, windowMs=180000;
 function near(a,b){
  const dy=Math.sin((a.latitude-b.latitude)*rad/2),dx=Math.sin((a.longitude-b.longitude)*rad/2);
  const h=dy*dy+Math.cos(a.latitude*rad)*Math.cos(b.latitude*rad)*dx*dx;
  return 12742017.6*Math.asin(Math.sqrt(Math.min(1,Math.max(0,h))))<=25;
 }
 let run=[],prev=-Infinity,count=0,result=null;
 for(const p of points){
  const iso=utc(p?.recorded_at);
  // A fix without an unambiguous timestamp cannot be placed outside the bracket.
  if(!iso)return null;
  const t=Date.parse(iso);
  if(Math.abs(t-atMs)>windowMs)continue;
  // The authorized day archive is ordered. Do not silently sort or deduplicate
  // conflicts, or let repeated timestamps count as independent observations.
  if(t<=prev||++count>720)return null;
  const gap=t-prev;prev=t;
  const accuracy=p.accuracy_m;
  if(p.gap_before||!validCoords(p)||Math.abs(p.latitude)>=85.05113||
     !Number.isFinite(p.speed_kmh)||p.speed_kmh<0||p.speed_kmh>2||
     (accuracy!=null&&(!Number.isFinite(accuracy)||accuracy<0||accuracy>25))){
   run=[];continue;
  }
  if(gap>90000||run.some(old=>!near(old.point,p)))run=[];
  run.push({point:p,t});
  const start=run[0].t;
  if(run.length>=3&&start<atMs&&atMs<t&&t-start>=60000)
   result={startedAt:new Date(start).toISOString(),endedAt:iso,durationSeconds:Math.floor((t-start)/1000)};
 }
 return result;
}
let cache=null,expires=0,job=null;
function peekCatalog(){return Date.now()<expires?cache:null}
function loadCatalog(){
 if(peekCatalog())return Promise.resolve(cache);
 if(job)return job;
 if(typeof host.fetch!=='function')return Promise.resolve(null);
 const read=async path=>{
  try{
   const resp=await host.fetch(path,{mode:'same-origin',credentials:'same-origin',redirect:'error'});
   if(!resp.ok)return null;
   const data=await resp.json();
   return Array.isArray(data?.candidates)&&data.candidates.length>0&&data.candidates.length<=10000?data:null;
  }catch{return null}
 };
 job=Promise.all([read('/city/stations.json'),read('/city/lukoil-az-receipt-stations.json')]).then(([osm,issuer])=>{
  if(!osm&&!issuer)return null;
  const catalog={coverage:{osm:!!osm,issuer:!!issuer},issuerCheckedAt:clean(issuer?.checkedAt),attribution:osm?.attribution||'',candidates:[...(osm?.candidates||[]),...(issuer?.candidates||[])]};
  // A failed source may simply be offline: don't cache an incomplete result forever.
  cache=catalog;expires=Date.now()+(osm&&issuer?3600000:15000);
  return catalog;
 }).finally(()=>{job=null});
 return job;
}
const api={resolveStation,describe,loadCatalog,peekCatalog,stationaryNearReceipt};
host.AtlasReceiptEvidence=api;
if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof window==='undefined'?globalThis:window);
