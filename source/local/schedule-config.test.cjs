'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {parseSchedule,scheduleConfig}=require('./schedule-config.cjs');
const {makeHandler}=require('../fleet-preview.cjs');
const {shiftContext}=require('../atlas/schedule.js');
const current={from:'2026-12-01',to:'2026-12-17',start:'09:00',end:'18:00',source:'confirmed'};
const subsequent={from:'2026-12-18',to:null,start:'08:00',end:'19:00',source:'confirmed'};
const json=rules=>JSON.stringify({version:1,rules});
function fixture(t){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'dewalla-schedule-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const out=path.join(base,'dist'),privateRoot=path.join(base,'.dewalla-private'),file=path.join(base,'.dewalla-schedule.json');
  fs.mkdirSync(out);
  return {base,out,privateRoot,file,write:rules=>fs.writeFileSync(file,json(rules),{mode:0o600})};
}
function client({out,privateRoot},fetchAPI){
  const handle=makeHandler({root:out,privateRoot,portable:false,...(fetchAPI?{fetchAPI}:{})});
  return async (url='/api/crew',props={},patch={})=>{
    const result={};
    const headers={host:'127.0.0.1:3000','x-fleet-view':'1','sec-fetch-site':'same-origin',...patch};
    const request={headers,url,method:'GET',socket:{remoteAddress:'127.0.0.1'},...props};
    await handle(request,{writeHead(status,heads){Object.assign(result,{status,headers:heads})},end(body){result.body=body?.toString()}});
    return result;
  };
}

test('strict dates, authority and rule fields; compatible vehicle override does not conflict with fleet',()=>{
  const rules=parseSchedule(json([current,subsequent,{...current,vehicleId:'car-A',source:'calculated'}]));
  assert.equal(rules.length,3);assert.equal(rules[2].vehicleId,'car-A');
  for(const pair of [
    [{...current,to:undefined}], [{...current,to:'2026-12-00'}], [{...current,start:'24:12'}],
    [{...current,source:'inferred'}], [{...current,notes:'not part of schema'}], [{...current,vehicleId:'wrong path'}],
    [current,{...subsequent,from:current.to}], [subsequent,{...subsequent,from:'2026-12-19'}]
  ]) assert.throws(()=>parseSchedule(json(pair)));
  assert.throws(()=>parseSchedule('{"version":2,"rules":[]}'));
});

test('unknown, malformed, oversized and linked files do not produce rules',t=>{
 const f=fixture(t);
 const state=s=>assert.deepEqual(scheduleConfig(f.base),{scheduleConfig:s,scheduleRules:[]});
 state('missing');
 fs.writeFileSync(f.file,'not JSON');
 state('invalid');
 fs.writeFileSync(f.file,Buffer.alloc(66000,0x20));
 state('invalid');
 fs.unlinkSync(f.file);
 if(process.platform!=='win32'){
   const side=path.join(f.base,'not-a-config');
   fs.writeFileSync(side,json([current]));
   fs.symlinkSync(side,f.file);
   state('invalid');
   fs.unlinkSync(f.file);
   fs.linkSync(side,f.file);
   state('invalid');
 }
});

test('actual local owner endpoint loads policy without copying it; selected date uses approved band',async t=>{
 const f=fixture(t);
 f.write([current,subsequent]);
 const get=client(f), at='2026-12-17T18:30:00+04:00';
 const received=await get();
 assert.equal(received.status,200);
 const crew=JSON.parse(received.body);
 assert.equal(crew.role,'owner');
 assert.equal(crew.scheduleConfig,'ready');
 assert.equal(crew.scheduleRules.length,2);
 assert.equal(shiftContext({vehicleId:'car-A',occurred_at:at},[],Date.parse('2026-12-18T20:00:00+04:00'),
   {rules:crew.scheduleRules}).status,'outside');
 assert.equal(shiftContext({vehicleId:'car-A',occurred_at:at},[],Date.parse('2026-12-18T20:00:00+04:00')).status,'unknown');
 assert.equal((await get('/.dewalla-schedule.json')).status,404);
 assert.equal((await get('/%2edewalla-schedule.json')).status,404);
 assert.equal((await get('/api/crew',{},{'sec-fetch-site':'cross-site'})).status,403);
 // The next GET picks up the new policy; nothing is applied to the journal.
 f.write([]);
 assert.deepEqual(JSON.parse((await get()).body).scheduleRules,[]);
});

test('only a successful trusted owner crew response is enriched; driver response remains identical',async t=>{
 const f=fixture(t);f.write([current]);
 for(const [role,code] of [['owner',200],['driver',200],['pending',200],['owner',403]]){
   const model={role,drivers:[],shifts:[]};
   const get=client(f,async()=>Response.json(model,{status:code}));
   const body=JSON.parse((await get()).body);
   if(role==='owner'&&code===200)assert.equal(body.scheduleRules.length,1);
   else assert.deepEqual(body,model);
 }
});
