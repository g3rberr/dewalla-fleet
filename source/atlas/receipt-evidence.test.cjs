const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {resolveStation,describe}=require('./receipt-evidence.js');
const osm=require('../stage/city/stations.json');
const catalog=(...candidates)=>({candidates});
const az={source:'lukoil_locator',city:'Baku',name:'АЗС №41Ф',latitude:40.44,longitude:49.88};
const tx={station:'АЗС-41F',vehicle_id:'test-vehicle',occurred_at:'2026-12-01T20:06:00+04:00',binding_source:'gps_station_code',binding_distance_m:114,binding_time_delta_seconds:67};
const entry=(overrides={})=>({...az,...overrides});
test('OSM public point: exact normalized full name with attribution; similar name, brand or number alone cannot locate a receipt',()=>{
 const item=osm.candidates[0],p=resolveStation(item.name.toUpperCase(),osm);
 assert.equal(p.status,'matched');assert.equal(p.brand,'lukoil');assert.equal(p.station.latitude,item.latitude);assert.equal(p.station.source,'osm');
 assert.match(p.station.attribution,/OpenStreetMap/);assert.match(p.station.sourceUrl,/openstreetmap.org\/node\//);
 for(const label of ['Lukoil','АЗС-16','Qobustan','Lukoil 5','Lukoil · Rəcəbli',''])assert.equal(resolveStation(label,osm).station,null,label)
});
test('official source parses Azerbaijani/POS station codes exactly, recognizes normalized A and F but never equals the bare numeric code',()=>{
 const c=catalog(az,entry({name:'№ 73A'}));
 for(const label of ['АЗС‑41Ф',' AZS-41f ','АЗС №41Ф'])assert.equal(resolveStation(label,c).status,'matched',label);
 assert.equal(resolveStation('АЗС-73А',c).status,'matched');
 for(const label of ['АЗС-41','АЗС-41А','41Ф','АЗС-141Ф','road 41F','АЗС-73F'])assert.equal(resolveStation(label,c).status,'unmatched',label);
 const r=resolveStation('АЗС-41Ф',catalog(entry({address:'Baku, test 5',stationCode:'41F'})));
 assert.equal(r.station.address,'Baku, test 5');assert.match(r.station.sourceUrl,/lukoil\.az/);assert.equal(r.brand,'lukoil');
 assert.equal(resolveStation('АЗС-41Ф',catalog(entry({stationCode:'13'}))).station,null);
});
test('codes from another country, unknown provenance and ordinary text with a matching airport/street number cannot place a marker',()=>{
 for(const row of [entry({city:'Moscow'}),entry({country_code:'ru'}),entry({city:'',post_code:'RU 124'}),entry({source:'private'}),entry({name:'Проспект 41F'})])
  assert.equal(resolveStation(tx,catalog(row)).station,null);
 assert.equal(resolveStation(tx,catalog(entry({city:'',post_code:'AZ-0000'}))).status,'matched');
});
test('ambiguous or invalid coordinates never choose first result, but same exact directory entry repeated is safe',()=>{
 const p=resolveStation(tx,catalog(az,entry({latitude:40.45})));assert.equal(p.status,'ambiguous');assert.equal(p.station,null);
 assert.equal(resolveStation(tx,catalog(az,az)).status,'matched');
 for(const x of [null,undefined,NaN,91,'40.4'])assert.equal(resolveStation(tx,catalog(entry({latitude:x}))).station,null);
});
test('other brand and unknown brand are kept separate; a sale never overwrites catalog brand',()=>{
 const row={name:'Lunoil · Corat',latitude:40,longitude:49,osmId:'node/12345'};
 assert.equal(resolveStation({station:row.name,brand:'LUKOIL'},catalog(row)).brand,'other');
 assert.equal(resolveStation('Qala №17',catalog({...row,name:'Qala №17'})).brand,'unknown');
 assert.equal(resolveStation('Qala №17',catalog({...row,name:'Qala №17',brand:'Other network'})).brand,'other');
});
test('only exact code matching with pre-existing bounded GPS proof is specific; sales alone and vehicle assignments are not location evidence',()=>{
 const c=catalog(az),e=describe({...tx,gpsTrack:[{latitude:1,longitude:2}],station_report_lat:4},c);
 assert.equal(e.occurredAt,'2026-12-01T16:06:00.000Z');assert.equal(e.gps.status,'at_station');assert.equal(e.gps.distanceM,114);assert.equal(e.gps.timeDeltaSeconds,67);
 for(const r of [ {binding_source:'card'}, {vehicleAttribution:'conflict'}, {vehicle_id:''}, {binding_distance_m:301},{binding_distance_m:-1},
  {binding_time_delta_seconds:181},{binding_time_delta_seconds:-1},{binding_distance_m:'15'},{occurred_at:'2026-12-01 12:00:00'}]){
  const unverified=describe({...tx,...r},c).gps;assert.equal(unverified.status,'unverified');assert.equal(unverified.distanceM,null);assert.equal(unverified.timeDeltaSeconds,null);
 }
 assert.equal(describe({...tx,binding_time_delta_seconds:180,binding_distance_m:300},c).gps.status,'at_station');
 assert.equal(describe({...tx,binding_source:'gps_station_location'},c).gps.status,'near_network');
 assert.equal(describe(tx,catalog(entry({name:'№13'}))).gps.status,'near_network');
 assert.deepEqual(Object.keys(e.gps).sort(),['distanceM','label','status','timeDeltaSeconds']);
 assert.doesNotMatch(JSON.stringify(e),/gpsTrack|station_report_lat|vehicle_id|test-vehicle|\[\{/);
});
test('zero meters or time delta is an actual measurement; nearby network never pins the car to a specific branch',()=>{
 const e=describe({...tx,binding_source:'gps_station_location',binding_distance_m:0,binding_time_delta_seconds:0},catalog(az));
 assert.equal(e.gps.status,'near_network');assert.equal(e.gps.distanceM,0);assert.equal(e.gps.timeDeltaSeconds,0);assert.equal(e.place.status,'matched');
});
function browser(fetch){
 const window={fetch};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'receipt-evidence.js'),'utf8'),{window,Date});
 return window.AtlasReceiptEvidence;
}
test('two trusted local assets loaded once in parallel, no trackers, external calls or redirects; partial source remains useful',async()=>{
 const requests=[];const api=browser(async(path,opts)=>{
  requests.push(path);assert.equal(opts.redirect,'error');assert.equal(opts.mode,'same-origin');
  if(path==='/city/stations.json')return {ok:true,json:async()=>osm};
  assert.equal(path,'/city/lukoil-az-receipt-stations.json');
  return {ok:true,json:async()=>catalog(az)}
 });
 const [a,b]=await Promise.all([api.loadCatalog(),api.loadCatalog()]);assert.equal(a,b);assert.equal(a,api.peekCatalog());assert.equal(requests.length,2);assert.equal(api.resolveStation(tx,a).status,'matched');
 const partial=browser(async path=>{if(path.endsWith('/stations.json'))throw Error('404');return {ok:true,json:async()=>catalog(az)}});
 assert.equal(partial.resolveStation(tx,await partial.loadCatalog()).status,'matched');
 const osmOnly=browser(async path=>({ok:path.endsWith('/stations.json'),json:async()=>osm}));
 const data=await osmOnly.loadCatalog();assert.equal(osmOnly.resolveStation(tx,data).status,'unavailable');assert.equal(osmOnly.resolveStation(osm.candidates[0].name,data).status,'matched');
 const unavailable=browser(async()=>{throw Error('offline')});assert.equal(await unavailable.loadCatalog(),null);assert.equal(unavailable.describe(tx,null).place.status,'unavailable');
});

const {stationaryNearReceipt}=require('./receipt-evidence.js');
const paid=Date.parse('2024-05-07T19:17:00+04:00');
const fix=(s,fields={})=>({recorded_at:new Date(paid+s*1000).toISOString(),latitude:40.42,longitude:49.91,speed_kmh:0,...fields});
test('stationary observations bracket payment, expose observed boundaries only and never infer arrival/departure or leak locations',()=>{
 const input=[fix(-120,{speed_kmh:34}),fix(-65),fix(-24,{longitude:49.91004,speed_kmh:0.7}),fix(4,{speed_kmh:2}),fix(22),fix(61,{speed_kmh:12})];
 const expected={startedAt:fix(-65).recorded_at,endedAt:fix(22).recorded_at,durationSeconds:87};
 const api=browser(()=>{throw Error('stationaryNearReceipt must never fetch anything')});
 assert.deepEqual({...api.stationaryNearReceipt(Object.freeze(input),paid)},expected);
 assert.equal(stationaryNearReceipt([fix(-180),fix(-90),fix(0),fix(90),fix(180)],paid).durationSeconds,360);
});
test('no bracket from single, one-sided, duplicate, unordered, sparse or stale fixes',()=>{
 for(const track of [[fix(0)],[fix(-61),fix(0)],[fix(-150),fix(-80),fix(-2)],[fix(0),fix(40),fix(70)],
  [fix(-29),fix(0),fix(29)],[fix(-60),fix(0),fix(0),fix(60)],
  [fix(-60),fix(0),fix(0,{latitude:40.50}),fix(60)],[fix(-60),fix(60),fix(0)],
  [fix(-92),fix(0),fix(91)],[fix(-181),fix(-30),fix(181)]])
  assert.equal(stationaryNearReceipt(track,paid),null,JSON.stringify(track));
 assert.equal(stationaryNearReceipt([fix(-60),fix(0),fix(60)],'2024-05-07T19:17:00+04:00'),null);
});
test('bad or absent speed, poor position, GPS jump, gap, or ambiguous time interrupt stationary evidence',()=>{
 for(const fields of [{speed_kmh:null},{speed_kmh:undefined},{speed_kmh:'0'},{speed_kmh:3.1},{speed_kmh:-1},
  {accuracy_m:50},{latitude:90},{longitude:200},{latitude:NaN},{latitude:0,longitude:0},
  {longitude:49.913},{gap_before:true},{recorded_at:'2026-12-03 18:27:00'}]){
  assert.equal(stationaryNearReceipt([fix(-60),fix(0,fields),fix(60)],paid),null,JSON.stringify(fields));
 }
 // Three adjacent small drifts (less than 25 m each) are not a single stop.
 assert.equal(stationaryNearReceipt([fix(-40),fix(0,{latitude:40.42017}),fix(40,{latitude:40.42034})],paid),null);
});
