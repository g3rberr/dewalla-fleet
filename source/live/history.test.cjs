'use strict';
const fs=require('node:fs'),vm=require('node:vm');
const assert=require('node:assert/strict');
const {test}=require('node:test');
const src=fs.readFileSync(require.resolve('./history.js'),'utf8');
const date='2026-01-13';
const pt=recorded_at=>({recorded_at,latitude:40.45,longitude:49.9});
const ordered=[pt('2026-01-12T20:00:00Z'),pt(date+'T09:00:00+04:00'),pt(date+'T19:59:59Z')];
function fixture(){
  const reqs=[];
  const window={fetch:(url,{signal})=>new Promise(resolve=>reqs.push({url,signal,reply:(track,id=1)=>resolve({ok:true,json:async()=>({date,vehicle_id:id,track})})}))};
  vm.runInNewContext(src,{window,AbortController,setTimeout,clearTimeout});
  return {api:window.fleetHistory,reqs};
}
test('UTC boundaries and trip limits are evaluated with the Baku calendar',()=>{
  const {api}=fixture();
  assert.ok(api.calendar(date));assert.ok(!api.calendar('2026-02-29'));
  const span=api.trip(date,{started_at:ordered[1].recorded_at,ended_at:date+'T20:30:00Z'});
  assert.ok(span.partial);assert.equal(api.portion(ordered,span).length,2);
  assert.equal(api.trip(date,{started_at:date+'T20:00:00Z',ended_at:date+'T20:30:00Z'}),null);
  assert.equal(api.trip(date,{started_at:'invalid',ended_at:date+'T20:30:00Z'}),null);
  assert.equal(api.trip(date,{started_at:date+'T01:00:00Z',ended_at:date+'T00:01:00Z'}),null);
  assert.equal(api.dayOf(Date.parse(ordered[0].recorded_at)),date);
  assert.equal(api.dayOf(Date.parse(date+'T20:00:00Z')),'2026-01-14');
});
test('requests shared by two maps survive one cancellation and can be refreshed',async()=>{
  const {api,reqs}=fixture(),controller=new AbortController();
  const a=api.read('1',date,{signal:controller.signal}),b=api.read(1,date);
  controller.abort();
  assert.equal(reqs.length,1);assert.equal(reqs[0].signal.aborted,false);
  reqs[0].reply(ordered);
  const data=await b;
  assert.equal(data.track,ordered);await a;
  assert.equal(await api.read('1',date),data);
  const c=api.read('1',date,{force:true});
  assert.equal(reqs.length,2);reqs[1].reply([]);
  assert.equal((await c).track.length,0);
});
test('a different vehicle, an invalid fix, unordered rows or a point from tomorrow cannot leak into a day',async()=>{
  for(const [id,rows] of [[2,ordered],[1,[pt(date+'T20:00:00Z')]],[1,[...ordered].reverse()],[1,[ordered[0],ordered[0]]],[1,[{...ordered[1],latitude:180}]]]){
    const {api,reqs}=fixture();
    const a=api.read('1',date);reqs[0].reply(rows,id);
    await assert.rejects(a,/FORMAT/);
    const b=api.read('1',date);reqs[1].reply(ordered);
    assert.equal((await b).track,ordered);
  }
});

function atlas(){
  const target={};
  const source=fs.readFileSync(require.resolve('../atlas/map.js'),'utf8');
  vm.runInNewContext(source,{window:target});
  return target.AtlasMap;
}
test('Atlas hides personal movement, off-shift signals and routes crossing work boundaries',()=>{
  const {membership}=atlas();
  const t=m=>new Date(Date.parse('2026-01-13T23:57:00+04:00')+m*60000).toISOString();
  const shift=(a,b)=>({vehicleId:'1',start:{at:t(a)},end:{at:t(b)}});
  const mask=membership({drivers:[{vehicleId:'1'},{vehicleId:'3'}],shifts:[shift(1,2),shift(4,5)]});
  const track=Array.from({length:7},(_,i)=>pt(t(i)));
  const trips=[[0,1],[1,2],[1,4],[4,5]].map(([a,b])=>({started_at:t(a),ended_at:t(b)}));
  const vehicles=[1,2,3].map(id=>({id,position:track[6],track,trips,days:[{distance_km:45}]}));
  const result=mask.scope({vehicles}).vehicles;
  assert.equal(result[0].position,null);assert.equal(result[0].offShift,true);
  assert.equal(result[0].days.length,0);assert.equal(result[0].trips.length,2);
  assert.equal(result[0].track.length,4);assert.equal(result[0].track[2].gap_before,true);
  assert.equal(result[1],vehicles[1]);
  assert.equal(result[2].track.length,0);
  assert.equal(track[4].gap_before,undefined);
  assert.equal(mask.includeDate(1,'2026-01-13'),true);assert.equal(mask.includeDate(1,'2026-01-14'),true);
  assert.equal(mask.includeDate(1,'2026-01-15'),false);assert.equal(mask.includeDate(2,'2026-01-15'),true);
  assert.equal(mask.includeDate(3,'2026-01-13'),false);
});
test('fleet replay reads real fixes only, never extrapolates across a hole or after end of track',()=>{
  const {lastObservation}=atlas();
  const start=Date.parse('2026-01-13T12:00:00+04:00');
  const points=[0,60,90,120,700].map(s=>pt(new Date(start+s*1000).toISOString()));
  points[2].gap_before=true;
  const read=s=>lastObservation(points,start+s*1000);
  assert.equal(read(-1),null);assert.equal(read(0),points[0]);assert.equal(read(55),points[0]);
  assert.equal(read(60),points[1]);assert.equal(read(80),null);assert.equal(read(91),points[2]);
  assert.equal(read(121),null);assert.equal(read(700),points[4]);assert.equal(read(701),null);
});
test('a plate-only assignment hides an unlinked tracker without guessing shift ownership',()=>{
  const {membership}=atlas();
  const mask=membership({drivers:[{vehicleId:'plate-77XX123',plate:'77-XX-123'}],shifts:[]});
  const car={id:'123',plate_number:'77 XX 123',track:ordered,position:ordered[0]};
  assert.equal(mask.scope({vehicles:[car]}).vehicles[0].position,null);
  assert.equal(mask.clip(car.id,ordered).length,0);
  assert.equal(mask.includeDate(car.id,date),false);
});
test('owner can use the full GPS archive without opening personal live locations',()=>{
  const {membership}=atlas();
  const mode={mode:'all'};
  const crew={role:'owner',drivers:[{vehicleId:'1'}],shifts:[]};
  const policy=membership(crew,mode);
  const day={date,distance_km:12,shift_intervals:[{distance_km:5}]};
  const vehicles=[{id:'1',track:ordered,position:ordered[1],days:[day],trips:[{started_at:ordered[1].recorded_at,ended_at:ordered[2].recorded_at}]}];
  const scoped=policy.scope({vehicles}).vehicles[0];
  assert.equal(scoped.position,null);
  assert.equal(scoped.track.length,0);
  assert.equal(scoped.days[0].shift_intervals,day.shift_intervals);
  assert.equal(scoped.trips.length,1);
  assert.equal(policy.includeDate('1',date),true);
  assert.equal(policy.clip('1',ordered),ordered);
  mode.mode='shifts';
  assert.equal(policy.includeDate('1',date),false);
  assert.equal(policy.includeDate('2',date),false);
  assert.equal(policy.clip('1',ordered).length,0);
  assert.equal(policy.clip('2',ordered).length,0);
  assert.equal(policy.scope({vehicles}).vehicles[0].trips.length,0);
  assert.equal(vehicles[0].position,ordered[1]);
  assert.equal(membership({...crew,role:'driver'},{mode:'all'}).clip('1',ordered).length,0);
});
test('busy day respects 503 retry, cancels cleanly on date change and retains no stale progress',async()=>{
  const timers=new Map(),progress=[],calls=[];
  const setTimeout=(run,ms)=>{const entry={run,ms};timers.set(entry,ms);return entry};
  const clearTimeout=entry=>timers.delete(entry);
  const window={fetch:async url=>{
    calls.push(url);
    const busy=calls.length!==3;
    return {ok:!busy,status:busy?503:200,json:async()=>busy?{error:'BUSY',retry:3}:{vehicle_id:2,date,track:ordered}};
  }};
  vm.runInNewContext(src,{window,AbortController,setTimeout,clearTimeout});
  const api=window.fleetHistory;
  const abort=new AbortController();
  const old=api.read('1',date,{signal:abort.signal,onRetry:n=>progress.push([1,n])});
  await new Promise(setImmediate);
  assert.deepEqual(progress,[[1,3]]);
  assert.ok([...timers.values()].includes(3000));
  abort.abort();
  await assert.rejects(old,/ABORT/);
  assert.equal(timers.size,0);
  const latest=api.read('2',date,{onRetry:n=>progress.push([2,n])});
  await new Promise(setImmediate);
  assert.equal(calls.length,2);
  const timer=[...timers.keys()].find(v=>v.ms===3000);
  timers.delete(timer);timer.run();
  assert.equal((await latest).track,ordered);
  assert.deepEqual(progress,[[1,3],[2,3],[2,0]]);
  assert.equal(calls.length,3);
  assert.equal(timers.size,0);
});
