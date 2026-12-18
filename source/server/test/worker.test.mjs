import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeHandler} from '../worker.mjs';
const a='https://fleet.invalid/api/';
const env={FLEET_PROBE_KEY:'test-probe'};
const identity={'oai-authenticated-user-id':'owner','x-fleet-view':'1'};
const req=(kind,headers=identity)=>new Request(a+kind,{headers});
test('rejects anonymous, unrelated origins, writes, unknown paths',async()=>{
  let called=0;
  const call=makeHandler(()=>called++);
  assert.equal((await call(req('gps',{}),env)).status,401);
  assert.equal((await call(req('gps',{...identity,origin:'https://else.invalid'}),env)).status,403);
  assert.equal((await call(new Request(a+'gps',{method:'POST',headers:identity}),env)).status,405);
  assert.equal((await call(req('other'),env)).status,404);
  assert.equal(called,0);
});
test('diagnostic counts omit locations, payments, ids and plates. TTL differs by provider',async()=>{
  let n=0,f=0,t=0;
  const call=makeHandler(()=>{n++;return {vehicles:[{plate_number:'private',position:{latitude:10,is_fresh:true}}]}},
    ()=>{f++;return {refuels:[{id:281}],cards:[]}},()=>t);
  const check=await call(req('gps',{'x-fleet-probe':'test-probe'}),env);
  assert.doesNotMatch(await check.text(),/latitude|private|plate_number/);
  const res=await call(req('gps'),env);
  assert.match(res.headers.get('cache-control'),/no-store/);
  assert.equal((await res.json()).vehicles[0].position.latitude,10);
  await call(req('fuel'),env);
  t=60000;
  await call(req('fuel'),env);await call(req('gps'),env);
  assert.equal(n,2);assert.equal(f,1);
});
test('failed portal login cannot leak response or block GPS',async()=>{
  let calls=0;
  const call=makeHandler(()=>({vehicles:[]}),()=>{calls++;throw Error('SECRET')});
  for(let i=0;i<3;i++){
    const r=await call(req('fuel'),env);
    assert.deepEqual(await r.json(),{error:'LUKOIL_NETWORK',retry:120});
  }
  assert.equal(calls,1);
  assert.deepEqual(await (await call(req('gps'),env)).json(),{vehicles:[]});
});

test('abandoned request expires and a late reply cannot overwrite its replacement',async()=>{
  let t=1,release,attempts=0,background;
  const call=makeHandler(async()=>{
    if(++attempts===1)await new Promise(r=>release=r);
    return {vehicles:[],attempts};
  },()=>{},()=>t);
  const a=call(req('gps'),env,{waitUntil:p=>{background=p}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await (await call(req('gps'),env)).json()).error,'BUSY');
  t+=31000;
  assert.equal((await (await call(req('gps'),env)).json()).attempts,2);
  release();await a;await background;
  assert.equal((await (await call(req('gps'),env)).json()).attempts,2);
  assert.equal(attempts,2);
});

test('GPS coalesces tabs but rechecks every 4 s even after a slow first read',async()=>{
  let t=0, count=0;
  const call=makeHandler(async()=>{
    count++;
    t+=count===1?2450:260;
    return {vehicles:[],synced_at:new Date(t).toISOString()};
  },()=>{},()=>t);
  const read=async()=>await (await call(req('gps'),env)).json();
  for(let tick=0;tick<6;tick++){
    t=tick*4000;
    const fresh=await read();
    assert.equal(count,tick+1);
    assert.deepEqual(await read(),fresh);
    assert.equal(count,tick+1);
  }
});
test('four-second ticks still respect provider rate limits',async()=>{
  let t=1,count=0;
  const call=makeHandler(()=>{count++;throw Error('GPS_RATE')},()=>{},()=>t);
  for(;t<180000;t+=4000){
    const res=await call(req('gps'),env);
    assert.equal(res.status,503);
    assert.deepEqual(await res.json(),{error:'GPS_RATE',retry:180});
  }
  assert.equal(count,1);
  await call(req('gps'),env);
  assert.equal(count,2);
});

test('only known downloads get attachment headers while the site remains navigable',async()=>{
  const call=makeHandler();
  const assets={ASSETS:{fetch:async()=>new Response('payload',{headers:{'Content-Type':'application/zip'}})}};
  for(const name of ['Dewalla-Fleet.zip','Dewalla-Fleet.html','LUKOIL-Browser.zip','LUKOIL-Connect.zip']){
    const res=await call(new Request('https://fleet.invalid/'+name+'?v=1'),assets);
    assert.equal(res.headers.get('content-disposition'),'attachment; filename="'+name+'"');
    assert.equal(await res.text(),'payload');
  }
  for(const path of ['/', '/download.html', '/other.zip']){
    const res=await call(new Request('https://fleet.invalid'+path),assets);
    assert.equal(res.headers.get('content-disposition'),null);
  }
});

const dayNow=Date.parse('2026-04-04T20:01:00Z'); // April 5 in Baku
const dayQuery='day?vehicle=12&date=2026-04-04';
function dayFixture({day}) {
  return {date:day.date,vehicle_id:day.vehicle==='first'?'12':day.vehicle,
    track:[{latitude:41,longitude:49,ignition:false},{latitude:41,gap_before:true}],synced_at:new Date(dayNow).toISOString()};
}

test('day requires same-origin owner access, exact query and valid Baku date before invoking GPS',async()=>{
  let n=0;
  const call=makeHandler(args=>{n++;return dayFixture(args)},undefined,()=>dayNow);
  const read=(query,h)=>call(req(query,h),env);
  assert.equal((await read(dayQuery,{})).status,401);
  assert.equal((await read(dayQuery,{...identity,origin:'https://other.invalid'})).status,403);
  for(const query of [dayQuery+'&date=2026-04-03',dayQuery+'&url=bad',dayQuery.replace('12','first'),
      dayQuery.replace('12','-1'),dayQuery.replace('12','https://bad.invalid'),'day?vehicle=12',
      'day?date=2026-04-04','day?vehicle=12&date=2026-04-06','day?vehicle=12&date=2026-02-29']){
    assert.equal((await read(query)).status,400,query);
  }
  assert.equal(n,0);
  assert.equal((await read('day?vehicle=12&date=2026-04-05')).status,200);
  assert.equal(n,1);
});

test('day probe allows first only with the probe key; successful diagnostic contains counts only',async()=>{
  const call=makeHandler(dayFixture,undefined,()=>dayNow);
  const query=dayQuery.replace('12','first');
  const response=await call(req(query,{'x-fleet-probe':'test-probe'}),env);
  assert.deepEqual(await response.json(),{ok:true,source:'day',points:2,gaps:1,ignition:1});
  assert.equal((await call(req(query),env)).status,400);
  assert.equal((await call(req(query,{'x-fleet-probe':'bad'}),env)).status,401);
});

test('day cache separates dates and vehicles, expires current day sooner and never returns another ID',async()=>{
  let n=0,now=dayNow;
  const call=makeHandler(args=>{n++;return dayFixture(args)},undefined,()=>now);
  const read=async q=>{
    const r=await call(req(q),env);
    assert.equal(r.status,200);
    assert.match(r.headers.get('cache-control'),/no-store/);
    return r.json();
  };
  const today=dayQuery.replace('04-04','04-05');
  assert.equal((await read(dayQuery)).vehicle_id,'12');
  assert.equal((await read(dayQuery.replace('12','15'))).vehicle_id,'15');
  assert.equal((await read(today)).date,'2026-04-05');
  assert.equal((await read(dayQuery)).date,'2026-04-04');
  assert.equal(n,3);
  now+=46000;
  await read(today); await read(dayQuery);
  assert.equal(n,4);
  now+=240000;
  await read(dayQuery);
  assert.equal(n,5);
  const bad=makeHandler(args=>({...dayFixture(args),vehicle_id:'999'}),undefined,()=>now);
  const res=await bad(req(dayQuery),env);
  assert.equal(res.status,503);
  assert.equal((await res.json()).error,'GPS_FORMAT');
});

test('concurrent day requests do not start extra queries or block the live path',async()=>{
  let resume,n=0;
  const call=makeHandler(async args=>{
    if(!args.day)return {vehicles:[]};
    n++;
    await new Promise(resolve=>{resume=resolve});
    return dayFixture(args);
  },undefined,()=>dayNow);
  const first=call(req(dayQuery),env);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await (await call(req(dayQuery),env)).json()).error,'BUSY');
  assert.equal((await (await call(req(dayQuery.replace('12','13')),env)).json()).error,'BUSY');
  assert.equal(n,1);
  assert.equal((await call(req('gps'),env)).status,200);
  resume();
  assert.equal((await first).status,200);
});

test('day rate limit applies to subsequent date changes without disclosing provider errors',async()=>{
  let n=0,t=dayNow;
  const call=makeHandler(()=>{n++;throw Error('GPS_RATE')},undefined,()=>t);
  assert.equal((await call(req(dayQuery),env)).status,429);
  t+=4000;
  const retry=await call(req(dayQuery.replace('12','13')),env);
  assert.deepEqual(await retry.json(),{error:'GPS_RATE',retry:176});
  assert.equal(n,1);
  t+=180000;
  await call(req(dayQuery),env);
  assert.equal(n,2);
});
