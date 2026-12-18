'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createSplitBinding,preserveExactProof,loadPackagedStations}=require('./split-fuel-bind.cjs');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const at='2026-12-15T08:00:00.000Z',at2='2026-12-16T08:00:00.000Z',iso=n=>new Date(n).toISOString();
const clock=Date.parse('2026-12-18T16:00:00Z'),minute=60000;
const transaction=(id,occurred_at=at,over={})=>({id,occurred_at,station:'АЗС-41Ф',liters:10,amount_azn:11,card_id:'1001',fuel_type:'Diesel',...over});
const gps=(over={})=>({synced_at:iso(clock),vehicles:[
 {id:'41',plate_number:'11-AA-141',name:'Первый'},
 {id:'55',plate_number:'11-AA-155',name:'Второй'},],...over});
const base=(refuels,over={})=>({refuels,synced_at:iso(clock),purchase_window:{from:'2025-12-18',to:'2026-12-18'},...over});
const first={source:'lukoil_locator',city:'Baku',name:'АЗС №41Ф',latitude:40.42,longitude:49.75};
const stations={candidates:[first,{source:'osm',name:'Lukoil',latitude:40.5,longitude:49.85}]};
const point=(at,where=first,ext={})=>({recorded_at:at,latitude:where.latitude,longitude:where.longitude,speed_kmh:0,satellites:8,...ext});
const far={latitude:41,longitude:49};
function fixture(extra={}){
 const calls=[];let ts=clock;
 const setup=createSplitBinding({
  enabled:true,now:()=>ts,
  fetchOwner:async()=>{calls.push('owner');return {status:200,body:{role:'owner',drivers:[],shifts:[]}}},
  fetchRoster:async()=>{calls.push('roster');return {status:200,body:gps()}},
  loadStations:()=>stations,
  fetchDay:async(id,date)=>{calls.push([id,date]);return {status:200,body:{vehicle_id:id,date,track:[point(date+'T08:00:00.000Z',id==='41'?first:far)]}}},
  ...extra,
 });
 return {setup,calls,advance:n=>{ts+=n}};
}
test('pending does not hide purchases; strict exact match on second read, no coordinates or new transactions',async()=>{
 const {setup,calls}=fixture(),body=base([transaction('x')]);
 const start=setup.project(body);
 assert.equal(start.binding_status,'pending');assert.equal(start.binding_retry_after,60);
 assert.deepEqual(start.refuels,body.refuels);assert.deepEqual(setup.project(body),start);
 await setup.settled();
 const after=setup.project(body);
 assert.equal(after.binding_status,'complete');assert.equal(after.binding_retry_after,undefined);
 assert.equal(after.refuels[0].vehicle_id,'41');assert.equal(after.refuels[0].binding_source,'gps_station_code');
 assert.equal(after.refuels[0].binding_distance_m,0);assert.equal(after.refuels[0].binding_time_delta_seconds,0);
 assert.equal(after.refuels[0].amount_azn,11);assert.equal(after.refuels[0].liters,10);
 assert.doesNotMatch(JSON.stringify({after,health:setup.status()}),/latitude|longitude|track/);
 assert.deepEqual(calls,['owner','roster',['41','2026-12-15'],['55','2026-12-15']]);
});
test('one nearby vehicle is not unique if another vehicle lacks a close timestamp',async()=>{
 const {setup}=fixture({fetchDay:async(id,date)=>({status:200,body:{vehicle_id:id,date,track:id==='41'?[point(at)]:[point(at2,far)]}})});
 const body=base([transaction('x')]);setup.project(body);await setup.settled();
 const r=setup.project(body);assert.equal(r.binding_status,'partial');
 assert.equal(r.refuels[0].vehicle_id,undefined);assert.equal(r.binding_summary.split_unresolved,1);
});
test('two contenders and conflicting official branch coordinates stay unassigned',async()=>{
 const body=base([transaction('x')]);
 const same=fixture({fetchDay:async(id,date)=>({status:200,body:{vehicle_id:id,date,track:[point(at)]}})}).setup;
 same.project(body);await same.settled();assert.equal(same.project(body).refuels[0].vehicle_id,undefined);
 const {setup,calls}=fixture({loadStations:()=>({candidates:[first,{...first,latitude:41}]})});
 setup.project(body);await setup.settled();assert.equal(setup.project(body).refuels[0].vehicle_id,undefined);
 assert.deepEqual(calls,['owner','roster']);
});
test('unknown branch can prove only proximity to the verified network; unrelated station name proves nothing',async()=>{
 const {setup}=fixture(),b=base([transaction('network',at,{station:'АЗС‑73А'}),transaction('other',at,{station:'SOCAR Express'})]);
 setup.project(b);await setup.settled();const out=setup.project(b);
 assert.equal(out.refuels[0].vehicle_id,'41');assert.equal(out.refuels[0].binding_source,'gps_station_location');
 assert.equal(out.refuels[1].vehicle_id,undefined);assert.equal(out.binding_status,'partial');
});
test('no split job for disabled/single-port, imported, old, duplicate, future or boundary rows',async()=>{
 const {setup,calls}=fixture();
 const b=base([transaction('d'),transaction('d',at2),transaction('old','2026-11-30T19:59:00.000Z'),
   transaction('new','2026-12-18T15:59:00.000Z'),transaction('boundary','2026-12-09T20:01:00.000Z')]);
 assert.equal(setup.project(b).binding_retry_after,undefined);assert.deepEqual(calls,[]);
 const raw=base([transaction('x')]);
 assert.deepEqual(setup.project({...raw,saved_source:'file'}),{...raw,saved_source:'file'});
 assert.deepEqual(setup.project({...raw,synced_at:'2026-12-16T08:00:00Z'}),{...raw,synced_at:'2026-12-16T08:00:00Z'});
 assert.deepEqual(fixture({enabled:false}).setup.project(raw),raw);
 assert.deepEqual(calls,[]);
});
test('denied owner and nonunique/invalid roster do not read day data',async()=>{
 const b=base([transaction('x')]);
 const denied=fixture({fetchOwner:async()=>({status:200,body:{role:'driver',drivers:[],shifts:[]}})});
 denied.setup.project(b);await denied.setup.settled();assert.deepEqual(denied.calls,[]);
 const invalid=fixture({fetchRoster:async()=>({status:200,body:gps({vehicles:[{id:'41',plate_number:'bad'}]})})});
 invalid.setup.project(b);await invalid.setup.settled();assert.deepEqual(invalid.calls,['owner']);
});
test('one source failure stops all day reads; cooldown applies to renewed snapshots and leaves purchases intact',async()=>{
 let calls=0;const {setup,advance}=fixture({fetchDay:async()=>{calls++;return {status:429,body:{error:'GPS_RATE'}}}});
 const b=base([transaction('x'),transaction('y',at2)]);
 setup.project(b);await setup.settled();assert.equal(calls,1);
 for(let i=1;i<10;i++){
  advance(minute);const result=setup.project({...b,synced_at:iso(clock+i*minute)});
  assert.equal(result.binding_status,'partial');assert.equal(result.binding_retry_after,undefined);assert.deepEqual(result.refuels,b.refuels);
 }
 await setup.settled();assert.equal(calls,1);assert.equal(setup.status().reason,'gps_day_unavailable');
});
test('upstream retry longer than local cooldown is respected across newer snapshots',async()=>{
 let calls=0;const {setup,advance}=fixture({fetchDay:async()=>{calls++;return {status:429,body:{error:'GPS_RATE',retry:1800}}}});
 const b=base([transaction('x')]);setup.project(b);await setup.settled();
 advance(20*minute);
 assert.equal(setup.project({...b,synced_at:iso(clock+20*minute)}).binding_status,'partial');
 await setup.settled();assert.equal(calls,1);
});
test('limits history reads to 12 this job and never overlaps requests',async()=>{
 const refs=Array.from({length:9},(_,i)=>transaction(String(i+1),'2026-12-0'+(i+1)+'T08:00:00.000Z'));
 let count=0,flight=0;
 const {setup}=fixture({fetchDay:async(id,date)=>{
  assert.equal(flight++,0);count++;await new Promise(r=>setImmediate(r));flight--;
  return {status:200,body:{vehicle_id:id,date,track:[point(date+'T08:00:00.000Z',id==='41'?first:far)]}};
 }});
 const b=base(refs);setup.project(b);await setup.settled();const r=setup.project(b);
 assert.equal(count,12);assert.equal(r.binding_summary.split_matched,6);assert.equal(r.binding_summary.split_unresolved,3);
});
test('historical proof is reused only against exact unique transaction fingerprints and strong range evidence',()=>{
 const row=transaction('x'),proof={...row,vehicle_id:'41',vehicle_plate:'11-AA-141',binding_source:'gps_station_code',
  vehicle_name:'Van',binding_distance_m:20,binding_time_delta_seconds:10};
 assert.equal(preserveExactProof(base([row]),base([proof])).refuels[0].vehicle_id,'41');
 for(const prior of [[proof,proof],[{...proof,card_id:'2000'}],[{...proof,binding_distance_m:301}],[{...proof,binding_time_delta_seconds:181}]]){
  assert.deepEqual(preserveExactProof(base([row]),base(prior)).refuels,[row]);
 }
 const incoming={...row,vehicle_id:'55',vehicle_plate:'11-AA-155'};
 assert.deepEqual(preserveExactProof(base([incoming]),base([proof])).refuels,[incoming]);
});
test('catalog accepts only packaged official locator or attributed LUKOIL OSM stations',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dwl-fuel-catalog-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const city=path.join(dir,'city');fs.mkdirSync(city);
 const file=(name,candidates)=>fs.writeFileSync(path.join(city,name+'.json'),JSON.stringify({candidates}));
 const osm={name:'Lukoil',latitude:40,longitude:49,osmId:'way/123'};
 file('stations',[osm,{...osm,osmId:null},{...osm,name:'SOCAR'}]);
 file('lukoil-az-receipt-stations',[first,{...first,sourceUrl:'https://www.lukoil.az/az/Suruculere/Lokator'}]);
 assert.deepEqual(loadPackagedStations(dir).candidates.map(s=>s.source),['osm','lukoil_locator']);
});

test('a repeated scan prioritizes older undiagnosed receipts over already checked ambiguous ones',async()=>{
 const refs=Array.from({length:9},(_,i)=>transaction('round-'+i,'2026-12-0'+(i+1)+'T08:00:00.000Z'));
 const seen=[];
 const {setup,advance}=fixture({fetchDay:async(id,date)=>{
  if(id==='41')seen.push(date);
  return {status:200,body:{vehicle_id:id,date,track:[point(date+'T08:00:00.000Z')]}};
 }});
 const b=base(refs);setup.project(b);await setup.settled();
 assert.equal(seen.length,6);assert.equal(seen.includes('2026-12-01'),false);
 advance(16*minute);setup.project({...b,synced_at:iso(clock+16*minute)});await setup.settled();
 assert.equal(new Set(seen).size,9);
});
