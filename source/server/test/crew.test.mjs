import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeHandler} from '../worker.mjs';
import {crewRequest,fleetAccess,prepareDrivers} from '../crew.mjs';
import localServer from '../../fleet-preview.cjs';

const JPEG='/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2MBERISGBUYLxoaL2NCOEJjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY//AABEIACAAIAMBEQACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEAAhEDEQA/ACgAoAKACgAoAKACgAoAKACgAoAKACgAoAKACgD/AP/Z';
const frame=(n=0)=>{
  const photo=Buffer.from(JPEG,'base64');
  photo[25]+=n;
  return 'data:image/jpeg;base64,'+photo.toString('base64');
};
const NOW=Date.parse('2026-02-20T11:56:24.914Z');
const at=(ms)=>new Date(NOW+ms).toISOString();
const driver={action:'driver',name:'Driver',vehicleId:'456',plate:'77-AA-000',model:'Transit',
  email:'driver@example.invalid'};
const second={...driver,name:'Second',vehicleId:'457',plate:'77-AA-001',email:'other@example.invalid'};
const start=driverId=>({action:'start',driverId,vehicleId:'456',km:34090,fuel:75,at:at(-4000000),photo:frame(1),requestId:'start-1'});
const end=driverId=>({action:'end',driverId,vehicleId:'456',km:34128,fuel:60,at:at(-1000),photo:frame(2),requestId:'end-02'});

function bucket(){
  const files=new Map();
  let i=0;
  return {
    files, async get(id) { return files.get(id)||null; },
    async put(id,data,{onlyIf}={}){
      assert.ok(onlyIf);
      if(onlyIf.etagDoesNotMatch==='*'&&files.has(id))return null;
      if(onlyIf.etagMatches&&files.get(id)?.etag!==onlyIf.etagMatches)return null;
      const result={etag:String(++i),body:data,text:()=>data,json:()=>JSON.parse(data)};
      files.set(id,result);
      return result;
    }
  };
}
function cleanJpeg(n) {
  const img=Buffer.from(frame(n).split(',')[1],'base64');
  // Canonical storage removes the JFIF application segment.
  return Buffer.concat([img.subarray(0,2),img.subarray(20)]).toString('base64');
}
function app(BUCKET=bucket()){
  const env={BUCKET,FLEET_PROBE_KEY:'probe'};
  let fuel=0, gps=0;
  const report={synced_at:at(0),account_balance_azn:9829,
    cards:[{vehicle_plate:'77AA000',limits:[{period:'monthLimit',unit:'AZN',limit_value:390,remaining:212}]}]};
  const run=makeHandler(()=>{gps++;return {vehicles:[]};},()=>{fuel++;return report;},()=>NOW);
  const call=(user='owner',data=null,path='crew',extra={})=>{
    const headers={'content-type':'application/json','x-fleet-view':'1','oai-authenticated-user-id':user,
      'oai-authenticated-user-email':user+'@example.invalid',...extra};
    const args=data?{method:'POST',headers,body:JSON.stringify(data)}:{headers};
    return run(new Request('https://fleet.invalid/api/'+path,args),env);
  };
  const get=async(...args)=>{
    const res=await call(...args);
    const json=await res.json();
    assert.equal(res.status,200,JSON.stringify(json));
    return json;
  };
  return {call,get,BUCKET,report,counts:()=>[gps,fuel]};
}

test('trusted private visit seeds owner once; filters every route, revoked driver, pending accounts',async()=>{
  const {call,get,BUCKET,counts}=app();
  for(const headers of [
    {'oai-authenticated-user-id':''},{origin:'https://other.invalid'},
    {'x-fleet-view':'0'},{'sec-fetch-site':'cross-site','x-fleet-probe':'probe'}
  ])assert.ok([401,403].includes((await call('guest',null,'crew',headers)).status));
  assert.equal(BUCKET.files.size,0);
  assert.equal((await get()).role,'owner');
  const {drivers:[d]}=await get('owner',driver);
  await get('owner',second);
  const wait=await get('unknown');
  assert.deepEqual(wait,{userId:'unknown',role:'pending',drivers:[],shifts:[]});
  assert.equal((await get('driver')).drivers.length,1);
  assert.equal((await get('driver')).role,'driver');
  assert.equal((await call('other',start(d.id))).status,403);
  assert.equal((await call('driver',driver)).status,403);
  for(const route of ['gps','month','fuel','day?vehicle=456&date=2026-02-20','quota?driverId='+d.id]){
    assert.equal((await call('other',null,route)).status,403);
  }
  assert.deepEqual(counts(),[0,0]);
  const {shifts:[s]}=await get('driver',start(d.id));
  assert.equal(s.status,'open');assert.equal(s.start.km,34090);
  assert.equal(s.start.receivedAt,at(0));assert.equal(s.start.requestId,undefined);
  assert.equal((await get('other')).shifts.length,0);
  const path='photo?id='+s.start.photo;
  for(const user of ['owner','driver']){
    const response=await call(user,null,path);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('content-type'),'image/jpeg');
    assert.match(response.headers.get('cache-control'),/no-store/);
    assert.equal(Buffer.from(await response.arrayBuffer()).toString('base64'),cleanJpeg(1));
  }
  assert.equal((await call('other',null,path)).status,404);
  assert.equal((await call('other',null,'photo?id=../owner')).status,404);
  assert.equal((await call('owner',{action:'driver',id:d.id,vehicleId:'899'})).status,409);
  await get('owner',{action:'driver',id:d.id,disabled:true});
  assert.equal((await get('driver')).role,'pending');
  assert.equal((await call('driver',null,path)).status,404);
  assert.equal((await call('driver',end(d.id))).status,403);
  assert.equal((await get('owner',end(d.id))).shifts[0].status,'pending');
  assert.equal((await app(BUCKET).get('other')).role,'driver');
});

test('open, close, reconcile, audit and repeat after an offline retry without a duplicate',async()=>{
  const {call,get}=app();await get();
  const {drivers:[d]}=await get('owner',driver);
  for(const [changes,code] of [
    [{photo:'data:image/jpeg;base64,aA=='},400],[{photo:'data:image/png;base64,abc'},400],
    [{km:-5},400],[{fuel:101},400],[{vehicleId:'999'},409],[{viewerId:'other'},403],
    [{at:at(400000)},400],[{at:at(-35*86400000)},400],[{requestId:''},400]
  ])assert.equal((await call('driver',{...start(d.id),...changes})).status,code);
  const pair=await Promise.all([get('driver',start(d.id)),get('driver',start(d.id))]);
  const s=pair[0].shifts[0],id=s.id;
  assert.equal(pair[1].shifts.length,1);assert.equal(pair[1].shifts[0].id,id);
  assert.equal((await call('driver',{...start(d.id),km:1})).status,409);
  assert.equal((await call('driver',{...end(d.id),km:1})).status,409);
  assert.equal((await call('driver',{...end(d.id),photo:frame(1)})).status,409);
  assert.equal((await call('driver',{...end(d.id),at:at(-5000000)})).status,409);
  await get('driver',end(d.id));
  assert.equal((await call('driver',{...start(d.id),photo:frame(3),requestId:'test-03'})).status,409);
  assert.equal((await call('driver',{action:'gps',id,gpsKm:9,gpsCoverage:99})).status,403);
  await get('owner',{action:'gps',id,gpsKm:37.28,gpsCoverage:97});
  assert.equal((await call('owner',{action:'correct',id,startKm:1,endKm:0,note:'ok'})).status,400);
  const change={action:'correct',id,startKm:34090,endKm:34127};
  assert.equal((await call('owner',change)).status,400);
  await get('owner',{...change,note:'Сверено по фото'});
  assert.equal((await call('owner',{action:'review',id,status:'violation'})).status,400);
  await get('owner',{action:'review',id,status:'approved',note:'Проверено'});
  const final=(await get('driver',end(d.id))).shifts[0];
  assert.deepEqual(final.history.map(row=>row.action),['start','end','gps','correct','review']);
  assert.equal(final.history[3].previous.endKm,34128);
  assert.equal(final.end.km,34127);assert.equal(final.gpsKm,37.28);assert.equal(final.status,'approved');
});

test('competing owners cannot enroll twice, concurrent roster updates cannot lose an assignment',async()=>{
  const {get,BUCKET}=app();
  const visits=await Promise.all([get(),app(BUCKET).get('other')]);
  const owner=visits.find(v=>v.role==='owner').userId;
  assert.equal(visits.filter(v=>v.role==='pending').length,1);
  await Promise.all([get(owner,driver),get(owner,second)]);
  assert.equal((await get(owner)).drivers.length,2);
});

test('personal live limits only when unambiguous, no exposure of fleet balance',async()=>{
  const {get,report}=app();await get();
  const d=(await get('owner',driver)).drivers[0];
  assert.equal(d.quota,null);
  const path='quota?driverId='+d.id;
  assert.deepEqual(await get('driver',null,path),{quota:{remaining:212,limit:390,unit:'₼',at:at(0),period:'monthLimit',source:'LUKOIL',saved:false}});
  assert.equal((await get('driver')).drivers[0].quota.remaining,212);
  report.cards.push(report.cards[0]);
  assert.equal((await get('driver',null,path)).quota,null);
  await get('owner',{action:'driver',id:d.id,quota:null});
  assert.deepEqual(await get('driver',null,path),{quota:null});
});

test('loopback ZIP persists real photo and shift outside publicly served files across restarts',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dewalla-crew-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const listener=()=>localServer.makeHandler({root:tmpdir(),privateRoot:dir,portable:false});
  async function local(handle,url,payload){
    const headers={host:'127.0.0.1:3000','content-type':'application/json','x-fleet-view':'1'};
    const body=payload?Buffer.from(JSON.stringify(payload)):null;
    if(body)headers['content-length']=String(body.length);
    const req={method:body?'POST':'GET',headers,url,socket:{remoteAddress:'127.0.0.1'},
      async *[Symbol.asyncIterator](){if(body)yield body;}};
    const out={};
    await handle(req,{writeHead(status,headers){Object.assign(out,{status,headers});},end(bytes){out.bytes=bytes;}});
    return out;
  }
  let server=listener();
  const result=async data=>{
    const r=await local(server,'/api/crew',data);
    assert.equal(r.status,200,String(r.bytes));
    return JSON.parse(r.bytes);
  };
  await result();
  const d=(await result(driver)).drivers[0];
  const s=(await result({...start(d.id),at:new Date().toISOString()})).shifts[0];
  server=listener();
  assert.equal((await result()).shifts[0].id,s.id);
  const img=await local(server,'/api/photo?id='+s.start.photo);
  assert.equal(img.headers['Content-Type'],'image/jpeg');
  assert.equal(img.bytes.toString('base64'),cleanJpeg(1));
  assert.equal((await local(server,'/.dewalla-private/crew-v1-owner')).status,404);
  assert.equal((await local(server,'/'+dir.slice(tmpdir().length+1)+'/crew-v1-records')).status,404);
  assert.equal((await local(server,'/'+dir.slice(tmpdir().length+1)+'/crew-v1-photos-'+s.start.photo)).status,404);
});

test('lost owner binding with existing records cannot bootstrap or expose the fleet',async()=>{
  const {BUCKET,get}=app();
  await get();await get('owner',driver);
  const damaged=bucket();
  for(const [k,v] of BUCKET.files)if(!k.endsWith('/owner'))damaged.files.set(k,v);
  const other=app(damaged);
  assert.equal((await other.call('other')).status,503);
  assert.equal((await other.call('other',null,'fuel')).status,403);
  assert.equal((await other.call('other',null,'gps')).status,403);
  assert.deepEqual(other.counts(),[0,0]);
});

const vehicles=[
  {id:457,plate_number:'77 AA 001',name:'Transit'},
  {id:'456',plate_number:'77-aa-000',name:'Sprinter'}
];
const admin={role:'owner'};
const asDriver=a=>({role:'driver',...a});
function roleCall(env,actor,input=null,path='crew',headers={}){
  const init=input?{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(input)}:{headers};
  return crewRequest(new Request('https://fleet.invalid/api/'+path,init),env,()=>NOW,()=>({}),null,actor);
}
test('password owner retains existing Sites owner, prepares two GPS accounts once and preserves driver details',async()=>{
  const {get,BUCKET}=app(),env={BUCKET};
  assert.deepEqual(await prepareDrivers(env),[]);
  assert.equal(BUCKET.files.size,0);
  await get();
  const [{id}]=(await get('owner',driver)).drivers;
  const [accounts,again]=await Promise.all([prepareDrivers(env,vehicles),prepareDrivers(env,vehicles.toReversed())]);
  assert.deepEqual(accounts,again);
  assert.deepEqual(accounts[0],{driverId:id,login:'77AA000',vehicleId:'456'});
  assert.equal(accounts[1].login,'77AA001');
  assert.equal(accounts[1].vehicleId,'457');
  const owner=await (await roleCall(env,admin)).json();
  assert.equal(owner.passwordLogin,true);
  assert.equal(owner.userId,'owner');
  assert.equal(owner.role,'owner');
  assert.equal(owner.drivers.length,2);
  assert.equal(owner.drivers[0].name,driver.name);
  assert.equal(owner.drivers[0].email,driver.email);
  assert.equal(owner.drivers[0].quota,null);
  assert.equal((await get()).role,'owner');
  assert.deepEqual(await prepareDrivers(env),accounts);
});
test('password driver roles override misleading headers and scope photos, writes and private feeds',async()=>{
  const env={BUCKET:bucket()};
  const [a,b]=await prepareDrivers(env,vehicles);
  const own=await (await roleCall(env,admin)).json();
  assert.equal(own.userId,'fleet:owner');
  const headers={'oai-authenticated-user-id':own.userId,'oai-authenticated-user-email':'driver@example.invalid'};
  const req=new Request('https://fleet.invalid/api/fuel',{headers});
  assert.equal(await fleetAccess(req,env,admin),true);
  assert.equal(await fleetAccess(req,env,asDriver(a)),false);
  assert.equal(await fleetAccess(req,env),false);
  assert.equal((await roleCall(env,null,null,'crew',headers)).status,401);
  assert.equal((await roleCall(env,{},null,'crew',headers)).status,401);
  const mine=await (await roleCall(env,asDriver(a),null,'crew',headers)).json();
  assert.equal(mine.passwordLogin,true);
  assert.equal(mine.role,'driver');
  assert.equal(mine.drivers.length,1);
  assert.equal(mine.drivers[0].id,a.driverId);
  assert.equal((await roleCall(env,asDriver(a),driver)).status,403);
  assert.equal((await roleCall(env,asDriver(b),start(a.driverId))).status,403);
  for(const forged of [{...a,driverId:b.driverId},{...a,vehicleId:b.vehicleId},{...a,login:b.login}]){
    assert.equal((await roleCall(env,asDriver(forged),null,'crew',headers)).status,403);
  }
  const submission={...start(a.driverId),viewerId:mine.userId};
  const data=await (await roleCall(env,asDriver(a),submission)).json();
  assert.equal(data.passwordLogin,true);
  assert.equal(data.shifts.length,1);
  const path='photo?id='+data.shifts[0].start.photo;
  assert.equal((await roleCall(env,asDriver(a),null,path)).status,200);
  assert.equal((await roleCall(env,admin,null,path)).status,200);
  assert.equal((await roleCall(env,asDriver(b),null,path,headers)).status,404);
  assert.equal((await roleCall(env,asDriver(b),null,'quota?driverId='+a.driverId)).status,403);
  assert.equal((await roleCall(env,asDriver(a),end(a.driverId))).status,200);
  await roleCall(env,admin,{action:'driver',id:a.driverId,disabled:true});
  assert.deepEqual(await prepareDrivers(env),[null,b]);
  assert.equal((await roleCall(env,asDriver(a),null,path)).status,403);
  await roleCall(env,admin,{action:'driver',id:b.driverId,vehicleId:'842'});
  assert.deepEqual(await prepareDrivers(env),[null,null]);
  assert.equal((await roleCall(env,asDriver(b))).status,403);
  await roleCall(env,admin,{action:'driver',id:a.driverId,disabled:false,plate:'77-AA-002'});
  assert.deepEqual(await prepareDrivers(env),[null,null]);
  assert.equal((await roleCall(env,asDriver(a))).status,403);
});
test('account preparation rejects ambiguous rosters or changed GPS vehicles and cannot silently replace a disabled account',async()=>{
  const env={BUCKET:bucket()};
  for(const invalid of [[],[vehicles[0]],[...vehicles,vehicles[0]],[vehicles[0],vehicles[0]],
    [vehicles[0],{...vehicles[1],plate_number:'77-AA-001'}],[vehicles[0],{...vehicles[1],plate_number:'Unknown'}]]) {
    await assert.rejects(prepareDrivers(env,invalid),{code:'DRIVER_SETUP'});
  }
  assert.equal(env.BUCKET.files.size,0);
  const owner=await (await roleCall(env,admin)).json();
  assert.equal(owner.userId,'fleet:owner');
  const slots=await prepareDrivers(env,vehicles);
  await assert.rejects(prepareDrivers(env,[vehicles[0],{...vehicles[1],id:'999'}]),{code:'DRIVER_SETUP'});
  assert.deepEqual(await prepareDrivers(env),slots);
  await roleCall(env,admin,{action:'driver',id:slots[1].driverId,disabled:true});
  assert.deepEqual(await prepareDrivers(env,vehicles),[slots[0],null]);
  assert.equal((await (await roleCall(env,admin)).json()).drivers.length,2);
});
test('pre-existing conflicting link blocks entire GPS preparation without partial saves',async()=>{
  const env={BUCKET:bucket()};
  await roleCall(env,admin,{...second,vehicleId:'474'});
  await assert.rejects(prepareDrivers(env,vehicles),{code:'DRIVER_SETUP'});
  assert.deepEqual(await prepareDrivers(env),[]);
  const owner=await (await roleCall(env,admin)).json();
  assert.equal(owner.drivers.length,1);
  assert.equal(owner.drivers[0].vehicleId,'474');
});

test('legacy driver overrides stay in private storage and cannot be set, echoed, or used as fallback',async()=>{
  const {call,get,BUCKET,report}=app();await get();
  const {drivers:[d]}=await get('owner',driver);
  const old={limit:620,remaining:300,unit:'₼',source:'manual'};
  const ledger='crew/v1/records';
  const previous=await BUCKET.get(ledger),records=await previous.json();
  Object.assign(records.drivers[0],{quota:old,manualQuota:old});
  await BUCKET.put(ledger,JSON.stringify(records),{onlyIf:{etagMatches:previous.etag}});
  const path='quota?driverId='+d.id;
  for(const field of ['quota','manualQuota']){
    const response=await call('owner',{action:'driver',id:d.id,[field]:old});
    assert.equal(response.status,400);
    assert.equal((await response.json()).error,'QUOTA_READONLY');
  }
  for(const user of ['owner','driver']){
    const profile=(await get(user)).drivers[0];
    assert.equal(profile.quota,null);
    assert.ok(!('manualQuota' in profile));
  }
  const edited=(await get('owner',{action:'driver',id:d.id,name:'Updated',quota:null})).drivers[0];
  assert.equal(edited.quota,null);
  assert.equal(edited.name,'Updated');
  assert.deepEqual((await (await BUCKET.get(ledger)).json()).drivers[0].quota,old);
  report.cards=[];
  assert.deepEqual(await get('driver',null,path),{quota:null});
});

test('quota snapshots are labelled by origin, unknown units, inconsistent amounts and ambiguous cards fail closed',async()=>{
  const {get,report}=app(); await get();
  const {drivers:[d]}=await get('owner',driver);
  const quota=async()=> (await get('driver',null,'quota?driverId='+d.id)).quota;
  const card=report.cards[0],limit=card.limits[0];
  report.has_snapshot=true;
  assert.equal((await quota()).saved,false);
  for(const saved_source of ['auto','pc']){
    report.saved_source=saved_source;
    assert.equal((await quota()).saved,true);
    assert.equal((await get('driver')).drivers[0].quota.saved,true);
  }
  for(const saved_source of ['file','extension','manual']){
    report.saved_source=saved_source;
    assert.equal(await quota(),null);
  }
  delete report.saved_source;
  report.saved_error='LUKOIL_NETWORK';
  assert.equal((await quota()).saved,true);
  delete report.saved_error;
  card.limits=[limit,{...limit}];
  assert.equal(await quota(),null);
  for(const patch of [{unit:'other'},{period:null},{limit_value:'bad'},{remaining:null},{remaining:391},{spent:10}]){
    card.limits=[{...limit,...patch}];
    assert.equal(await quota(),null);
  }
  card.limits=[{...limit,unit:'л',remaining:0,spent:390}];
  assert.equal((await quota()).remaining,0);
  assert.equal((await quota()).unit,'л');
  report.synced_at=undefined;
  assert.equal(await quota(),null);
});

test('odometer uses latest corrected reading per vehicle and keeps an explained meter reset through retries and review',async()=>{
  const {call,get}=app();await get();
  const {drivers:[d]}=await get('owner',driver);
  const s=(await get('driver',start(d.id))).shifts[0];
  await get('driver',end(d.id));
  await get('owner',{action:'correct',id:s.id,startKm:34090,endKm:34131,note:'Проверено по фото'});
  const next={...start(d.id),at:at(-900),photo:frame(3),requestId:'next-reading',km:34130};
  for(const note of [undefined,'   ',false]){
    const error=await call('driver',{...next,note});
    assert.equal(error.status,409);
    assert.equal((await error.json()).error,'ODOMETER');
  }
  const note='Заменён одометр';
  const reset={...next,km:15,note};
  const shift=(await get('driver',reset)).shifts[0];
  assert.equal(shift.start.note,note);
  assert.equal(shift.history[0].note,note);
  assert.equal(shift.note,'');
  assert.equal((await get('driver',reset)).shifts.length,2);
  assert.equal((await call('driver',{...reset,note:'Другое пояснение'})).status,409);
  await get('driver',{...end(d.id),at:at(-500),km:15,photo:frame(4),requestId:'next-complete'});
  const updated=await get('owner',{action:'review',id:shift.id,status:'explained',note:'Сверено'});
  assert.equal(updated.shifts[0].start.note,note);
  assert.equal(updated.shifts[0].note,'Сверено');
  // Older odometer values do not apply after the documented replacement.
  const final=await get('driver',{...next,at:at(-100),km:15,photo:frame(5),requestId:'third-reading'});
  assert.equal(final.shifts.length,3);
});

test('odometer follows the vehicle across drivers but never transfers to a different car',async()=>{
  const {call,get}=app();await get();
  const {drivers:[d]}=await get('owner',driver);
  await get('driver',start(d.id));await get('driver',end(d.id));
  const other=(await get('owner',{...second,vehicleId:d.vehicleId,plate:'77 aa 000'})).drivers[1];
  const next={...start(other.id),km:10,at:at(-500),photo:frame(3),requestId:'other-start'};
  assert.equal((await call('other',next)).status,409);
  await get('owner',{action:'driver',id:d.id,vehicleId:'900',plate:'77-AA-900'});
  const result=await get('driver',{...next,driverId:d.id,vehicleId:'900'});
  assert.equal(result.shifts[0].start.km,10);
});

test('a driver gets only mileage for the current shift, with the original on-device reading retained',async()=>{
 const {get,call,BUCKET}=app();await get();
 const {drivers:[d]}=await get('owner',driver);await get('owner',second);
 const route='shift-distance?driverId='+d.id;
 assert.equal((await call('other',null,route)).status,403);
 assert.deepEqual(await get('driver',null,route),{estimate:null});
 const a={...start(d.id),scan:{km:34090,automatic:true,extra:'discard'}};
 const s=(await get('driver',a)).shifts[0];
 assert.deepEqual(s.start.scan,{km:34090,automatic:true});
 const request=new Request('https://fleet.invalid/api/'+route+'&vehicle=457',{headers:{'oai-authenticated-user-id':'driver','oai-authenticated-user-email':driver.email}});
 const track=Array.from({length:41},(_,i)=>({latitude:40+i*.003,longitude:49,recorded_at:at((i-40)*100000),speed_kmh:12}));
 const result=await crewRequest(request,{BUCKET},()=>NOW,null,null,null,async vehicle=>{
   assert.equal(vehicle,d.vehicleId);return track;
 });
 const {mileage}=await import('../../atlas/shifts.js').then(m=>m.default);
 assert.deepEqual(await result.json(),{startAt:s.start.at,estimate:mileage(track,{start:s.start,end:{at:at(0)}})});
 const e=await get('driver',{...end(d.id),scan:{km:34127,automatic:true}});
 assert.deepEqual(e.shifts[0].end.scan,{km:34127,automatic:false});
 assert.equal(e.shifts[0].status,'pending');
 assert.deepEqual(await get('driver',null,route),{estimate:null});
});

test('driver stops are scoped to the driver, retained once, and do not prove delivery by arrival',async()=>{
  const {call,get}=app();await get();
  const {drivers:[d]}=await get('owner',driver);
  await get('owner',second);
  const {shifts:[s]}=await get('driver',start(d.id));
  const event={action:'driverEvent',driverId:d.id,shiftId:s.id,requestId:'visit-demo-1',
    eventType:'arrival',placeType:'client',placeLabel:'Тестовая точка',at:at(-60000),
    location:{latitude:40.42,longitude:49.8,accuracy:30}};
  assert.ok([403,404].includes((await call('other',event)).status));
  assert.equal((await call('driver',{...event,location:{latitude:400,longitude:49}})).status,400);
  assert.equal((await call('driver',{...event,at:at(-5000000)})).status,409);
  await get('driver',event);
  let row=(await get('driver',event)).shifts[0];
  assert.equal(row.driverEvents.length,1);
  assert.equal(row.driverEvents[0].source,'driver_statement');
  assert.equal(row.driverEvents[0].state,'accepted');
  assert.equal((await call('driver',{...event,placeLabel:'другой текст'})).status,409);
  const ends={...event,requestId:'delivery-1',eventType:'delivery',at:at(-10000)};
  assert.equal((await call('driver',{...ends,arrivalId:'absent-visit'})).status,409);
  assert.equal((await call('driver',{...ends,placeType:'warehouse',arrivalId:event.requestId})).status,400);
  await get('driver',{...ends,arrivalId:event.requestId});
  assert.equal((await call('driver',{...ends,requestId:'delivery-2',arrivalId:event.requestId})).status,409);
  row=(await get('owner')).shifts[0];
  assert.equal(row.driverEvents.length,2);
  assert.equal(row.driverEvents[1].arrivalId,event.requestId);
  assert.equal((await get('other')).shifts.length,0);
});

test('work goals are owner configured, separate from fuel and frozen at shift start',async()=>{
 const {get,call}=app();await get();
 const {drivers:[d]}=await get('owner',{...driver,routeGoals:{points:6,clients:3}});
 assert.deepEqual(d.routeGoals,{points:6,clients:3});
 assert.equal((await call('driver',{action:'driver',id:d.id,routeGoals:{points:1}})).status,403);
 const {shifts:[s]}=await get('driver',start(d.id));
 assert.deepEqual(s.routeGoals,{points:6,clients:3});
 await get('owner',{action:'driver',id:d.id,routeGoals:{points:7,clients:4}});
 assert.deepEqual((await get('driver')).shifts[0].routeGoals,{points:6,clients:3});
 assert.equal((await call('owner',{action:'driver',id:d.id,routeGoals:{points:0}})).status,400);
});
