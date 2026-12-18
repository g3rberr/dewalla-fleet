import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,pbkdf2Sync,createHash} from 'node:crypto';
import {makeHandler} from '../worker.mjs';
const origin='https://fleet.invalid';
const passwords=Array.from({length:3},()=>randomBytes(16).toString('hex'));
const keys=JSON.stringify(passwords.map(p=>{
 const salt=randomBytes(16).toString('hex');
 return {salt,hash:pbkdf2Sync(p,salt,100000,32,'sha256').toString('hex')};
}));
function sample(){
 const files=new Map();let now=Date.now(),rev=0;
 const BUCKET={get:async k=>files.get(k),delete:async k=>files.delete(k),async put(k,value,{onlyIf:c}={}){
   if(c?.etagMatches&&files.get(k)?.etag!==c.etagMatches||c?.etagDoesNotMatch==='*'&&files.has(k))return null;
   const f={etag:String(++rev),json:async()=>JSON.parse(value),text:async()=>value,arrayBuffer:async()=>value};
   files.set(k,f);return f;
 }};
 const env={BUCKET,FLEET_ACCESS:keys,LUKOIL_LOGIN:'example',GPS_CACHE_KEY:'sample',ASSETS:{fetch:async()=>new Response('asset')}};
 const fn=makeHandler(()=>({vehicles:[{id:2,plate_number:'90-TT-007'},{id:1,plate_number:'10-AA-123'}]}),
  ()=>{throw Object.assign(Error('LUKOIL_NETWORK'),{stage:'step1_timeout',phase:'landing'})},()=>now,true);
 function call(path,cookie='',data,headers={}){
  return fn(new Request(origin+path,{method:data?'POST':'GET',headers:{origin,'x-fleet-view':'1',cookie,'content-type':'application/json',...headers},body:data&&JSON.stringify(data)}),env);
 }
 const login=async(name,i)=>{
   const response=await call('/api/auth/login','',{login:name,password:passwords[i]});
   assert.equal(response.status,200);
   const h=response.headers.get('set-cookie');
   assert.match(h,/HttpOnly; Secure; SameSite=Lax/);
   assert.equal((await response.json()).role,i?'driver':'owner');
   return h.split(';')[0];
 };
 return {call,login,env,expire(){now+=86400_000}};
}
test('only app shell before password, no trusted role from headers, logout and rotation revoke grants',async()=>{
 const {env,call,login,expire}=sample();
 assert.equal((await call('/')).status,200);
 for(const path of ['/Dewalla-Fleet.zip','/fleet-zip/3.bin','/Dewalla-Fleet.html','/download','/api/gps','/api/photo','/api/crew','/api/month','/api/quota','/api/fuel']){
  assert.equal((await call(path,'',undefined,{'oai-authenticated-user-id':'owner','x-role':'owner'})).status,401,path);
 }
 assert.equal((await call('/?classic=1')).status,303);
 assert.equal((await call('/api/auth/login','',{login:'admin',password:passwords[0]},{origin:'https://example.invalid'})).status,403);
 assert.equal((await call('/api/auth/login','',{login:'wrong',password:passwords[0]})).status,401);
 let owner=await login('ADMIN',0);
 assert.equal((await call('/api/auth/logout',owner,{})).status,200);
 assert.equal((await call('/api/crew',owner)).status,401);
 owner=await login('admin',0);
 expire();assert.equal((await call('/api/crew',owner)).status,401);
 owner=await login('admin',0);
 env.FLEET_ACCESS=JSON.stringify(JSON.parse(keys).reverse());
 assert.equal((await call('/api/crew',owner)).status,401);
 delete env.FLEET_ACCESS;
 assert.equal((await call('/api/crew','',null,{'oai-authenticated-user-id':'owner'})).status,401);
});
test('two actual assignments, no cross-access, hidden downloads, same-origin owner can retain and remove imported fuel',async()=>{
 const {call,login}=sample();
 const owner=await login('admin',0);
 assert.deepEqual((await (await call('/api/auth/prepare',owner,{})).json()).logins,['10AA123','90TT007']);
 const all=await (await call('/api/crew',owner)).json();
 assert.equal(all.role,'owner');assert.equal(all.passwordLogin,true);assert.equal(all.drivers.length,2);
 const a=await login('10 aa 123',1),b=await login('90-TT-007',2);
 assert.equal((await call('/api/auth/login','',{login:'10AA123',password:passwords[2]})).status,401);
 for(const [cookie,i] of [[a,0],[b,1]]){
   const data=await (await call('/api/crew',cookie)).json();
   assert.equal(data.role,'driver');assert.equal(data.drivers.length,1);assert.equal(data.drivers[0].id,all.drivers[i].id);
   for(const path of ['/api/gps','/api/fuel','/api/month','/api/day','/Dewalla-Fleet.zip','/fleet-zip/0.bin','/api/quota?driverId='+all.drivers[1-i].id])assert.equal((await call(path,cookie)).status,403,path);
   assert.equal((await call('/api/auth/prepare',cookie,{})).status,403);
   assert.equal((await call('/api/crew',cookie,{action:'driver'})).status,403);
   assert.equal((await call('/api/fuel/snapshot',cookie,{forget:true})).status,403);
 }
 assert.equal((await call('/Dewalla-Fleet.zip',owner)).status,200);
 const snapshot='/api/fuel/snapshot';
 const first=await (await call('/api/fuel',owner)).json();
 assert.equal(first.stage,'step1_timeout');assert.equal(first.phase,'landing');
 assert.equal((await call(snapshot,owner,{source:'file',report:{cards:[],refuels:[{liters:5,amount_azn:12,occurred_at:new Date().toISOString()}],synced_at:new Date().toISOString()}})).status,200);
 const fuel=await (await call('/api/fuel',owner)).json();
 assert.equal(fuel.saved_source,'file');assert.equal(fuel.saved_error,'LUKOIL_NETWORK');assert.equal(fuel.refuels[0].liters,5);
 assert.equal((await call(snapshot,owner,{forget:true})).status,200);
 assert.equal((await call('/api/fuel',owner)).status,503);
});
test('limits login requests before checking further passwords',async()=>{
 const {call,expire,login}=sample();
 for(let i=0;i<16;i++){
  const r=await call('/api/auth/login','',{login:'admin',password:passwords[2]});
  assert.equal(r.status,i===15?429:401);
 }
 expire();await login('admin',0);
});
test('a short-lived publish grant is restricted to POST of manifest parts',async()=>{
 const {env,call,expire}=sample();
 const token=randomBytes(32).toString('hex'),hdr={'x-fleet-release':token};
 const post=(headers=hdr)=>call('/api/release?file=unknown&part=0','',{bytes:1},headers);
 assert.equal((await post()).status,403);
 env.FLEET_RELEASE_WRITE=(Date.now()+600000)+':'+createHash('sha256').update(token).digest('hex');
 assert.equal((await post({'x-fleet-release':'0'.repeat(64)})).status,403);
 // Only a valid publisher gets as far as the immutable manifest lookup.
 assert.equal((await post()).status,404);
 for(const path of ['/api/release','/Dewalla-Fleet.zip','/api/crew','/api/photo','/api/gps','/api/shift-distance']){
  assert.equal((await call(path,'',undefined,hdr)).status,401,path);
 }
 assert.equal((await call('/api/crew','',{action:'end'},hdr)).status,401);
 expire();assert.equal((await post()).status,403);
});
