// Driver grants supplement the Sites access policy. Never derive them from client-supplied identity headers.
import {prepareDrivers} from './crew.mjs';
const utf=new TextEncoder(), prefix='fleet/auth/v1/', cookie='__Host-fleet', lifetime=12*3600;
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
const digest=async s=>hex(await crypto.subtle.digest('SHA-256',utf.encode(s)));
const reply=(value,status=200,extra={})=>Response.json(value,{status,headers:{
  'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin',...extra
}});
const fail=(error,status)=>reply({error},status);
const setCookie=(value,ttl)=>({'Set-Cookie':cookie+'='+value+'; Path=/; Max-Age='+ttl+'; HttpOnly; Secure; SameSite=Lax'});
function config(env){
  const c=JSON.parse(env.FLEET_ACCESS);
  if(!env.BUCKET||!Array.isArray(c)||c.length!==3||!c.every(r=>/^[a-f0-9]{32}$/.test(r?.salt)&&/^[a-f0-9]{64}$/.test(r?.hash)))throw Error('CONFIG');
  return c;
}
async function match(pass,c){
  const key=await crypto.subtle.importKey('raw',utf.encode(pass),'PBKDF2',false,['deriveBits']);
  const hash=hex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:utf.encode(c.salt),iterations:100000},key,256));
  let delta=0;
  for(let i=0;i<64;i++)delta|=hash.charCodeAt(i)^c.hash.charCodeAt(i);
  return delta===0;
}
async function tokenKey(request){
  const raw=request.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-fleet=([a-f0-9]{64})(?:;|$)/)?.[1];
  return raw?prefix+'session/'+await digest(raw):null;
}
export async function fleetActor(request,env,clock){
  const key=await tokenKey(request);
  if(!key)return null;
  const row=await (await env.BUCKET.get(key))?.json();
  if(!row)return null;
  const c=config(env)[row.index];
  if(!c||row.until<=clock()||row.tag!==await digest(c.hash)){
    await env.BUCKET.delete(key);
    return null;
  }
  return row.index===0?{role:'owner'}:{role:'driver',login:row.login,vehicleId:row.vehicleId,driverId:row.driverId};
}
async function limit(request,env,now){
  // Bounded keyspace, conditional writes so parallel bursts cannot reset a counter.
  const remote=request.headers.get('cf-connecting-ip')||'site';
  const id=prefix+'rate/'+(await digest(remote)).slice(0,5);
  for(let i=0;i<4;i++){
    const prev=await env.BUCKET.get(id);
    let r=await prev?.json();
    if(!r||r.until<=now)r={until:now+5*60*1000,count:0};
    if(r.count>=15)return false;
    r.count++;
    const onlyIf=prev?{etagMatches:prev.etag}:{etagDoesNotMatch:'*'};
    if(await env.BUCKET.put(id,JSON.stringify(r),{onlyIf}))return true;
  }
  return false;
}
export async function readJSON(request,max){
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||'')||Number(request.headers.get('content-length'))>max)return null;
  const reader=request.body?.getReader();
  if(!reader)return null;
  let length=0; const decoder=new TextDecoder();let raw='';
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      length+=value.byteLength;
      if(length>max){await reader.cancel();return null}
      raw+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(raw+decoder.decode());
  }catch{return null}
}
export function localPost(request){
  const h=request.headers,origin=new URL(request.url).origin;
  return request.method==='POST'&&h.get('origin')===origin&&(!h.has('sec-fetch-site')||h.get('sec-fetch-site')==='same-origin')&&
    /^application\/json(?:\s*;|$)/i.test(h.get('content-type')||'');
}
export async function accessRequest(request,env,clock,fetchVehicles){
  if(!localPost(request))return fail('ORIGIN',403);
  const action=new URL(request.url).pathname;
  try{
    const old=await tokenKey(request);
    if(action==='/api/auth/logout'){
      if(old)await env.BUCKET.delete(old);
      return reply({ok:true},200,setCookie('',0));
    }
    const keys=config(env);
    if(action==='/api/auth/prepare'){
      const actor=await fleetActor(request,env,clock);
      if(actor?.role!=='owner')return fail('FORBIDDEN',403);
      const list=await prepareDrivers(env);
      if(list.length)return reply({logins:list.map(d=>d?.login||null)});
      const gps=await fetchVehicles();
      if(!gps?.data?.vehicles)return fail(gps?.error||'GPS_NETWORK',503);
      const accounts=await prepareDrivers(env,gps.data.vehicles);
      return reply({logins:accounts.map(d=>d?.login||null)});
    }
    if(action!=='/api/auth/login')return fail('UNKNOWN',404);
    const input=await readJSON(request,1024);
    if(typeof input?.login!=='string'||typeof input?.password!=='string'||!input.password||input.password.length>200||input.login.length>60)return fail('LOGIN_INVALID',401);
    if(!await limit(request,env,clock()))return fail('LOGIN_RATE',429);
    const login=input.login.toUpperCase().replace(/[\s-]/g,'');
    const slots=await prepareDrivers(env);
    const pos=slots.findIndex(d=>d&&d.login===login);
    const index=pos+1;
    const valid=await match(input.password,keys[index]);
    if(!valid||(index===0&&login!=='ADMIN'))return fail('LOGIN_INVALID',401);
    const raw=hex(crypto.getRandomValues(new Uint8Array(32)));
    const ticket={...slots[pos],index,until:clock()+lifetime*1000,tag:await digest(keys[index].hash)};
    await env.BUCKET.put(prefix+'session/'+await digest(raw),JSON.stringify(ticket));
    if(old)await env.BUCKET.delete(old);
    return reply({role:index===0?'owner':'driver'},200,setCookie(raw,lifetime));
  }catch(e){return e?.code==='DRIVER_SETUP'?fail('DRIVER_SETUP',409):fail('LOGIN_UNAVAILABLE',503)}
}
