'use strict';
// The legacy source rolls over 30 days. Store ONLY the *closed first day* of a
// 31-day Baku month, no fixes, photos, addresses, names or fuel transactions.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const DAY=86400000,OFFSET=4*3600000,MAX=4*1024*1024;
const iso=t=>new Date(t).toISOString(), day=t=>iso(t+OFFSET).slice(0,10);
const time=s=>typeof s==='string'&&/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(s)?Date.parse(s):NaN;
const good=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0;
const metric=(n,max=Infinity)=>good(n)&&n<=max?n:null;
const first=(d)=>d.slice(0,7)+'-01';
const midnight=s=>Date.parse(s+'T00:00:00+04:00');
const uid=()=>typeof process.getuid==='function'?process.getuid():undefined;
function trustedDir(file){
 const d=fs.lstatSync(path.dirname(file));
 if(!d.isDirectory()||d.isSymbolicLink()||uid()!=null&&(uid()!==d.uid||(d.mode&0o077)!==0))throw Error('MONTH_PRIVATE_PATH');
}
function read(file){
 trustedDir(file);let fd;
 try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);const s=fs.fstatSync(fd);
 if(!s.isFile()||s.nlink!==1||s.size>MAX||uid()!=null&&(uid()!==s.uid||(s.mode&0o077)!==0))throw Error('MONTH_PRIVATE_FILE');
 const cache=JSON.parse(fs.readFileSync(fd,'utf8'));return cache?.v===1?cache:null;
 }catch(e){if(e.code==='ENOENT')return null;throw e}finally{if(fd!==undefined)fs.closeSync(fd)}
}
function write(file,cache){
 trustedDir(file);
 const data=JSON.stringify(cache);if(Buffer.byteLength(data)>MAX)throw Error('MONTH_TOO_LARGE');
 const tmp=path.join(path.dirname(file),'.month-'+crypto.randomUUID()+'.tmp');
 let created=false,fd;
 try{fd=fs.openSync(tmp,'wx',0o600);created=true;fs.writeFileSync(fd,data);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;fs.renameSync(tmp,file);created=false}
 finally{if(fd!==undefined)fs.closeSync(fd);if(created)fs.unlinkSync(tmp)}
}
function daily(d,date){
 if(!d||d.date!==date)return null;
 const km=metric(d.distance_km),engine=metric(d.engine_seconds,86400),idle=metric(d.idle_seconds,engine??86400);
 if(km===null&&engine===null&&idle===null)return null;
 return {date,distance_km:km,engine_seconds:engine,idle_seconds:idle};
}
function sliceTrips(rows,lo,hi,asOf){
 if(!Array.isArray(rows))return null;
 const kept=[];
 for(const r of rows){
  const a=time(r?.started_at),b=time(r?.ended_at);
  if(!(a<b)||!Number.isFinite(a)||!Number.isFinite(b))return null;
  if(a<lo||a>=hi)continue;
  if(b>asOf)return null;
  kept.push({id:a+'-'+b,started_at:iso(a),ended_at:iso(b),distance_km:metric(r.distance_km),moving_seconds:metric(r.moving_seconds)});
 }
 return kept;
}
function scope(rows){
 if(!rows.length||rows.some(v=>!v||!['number','string'].includes(typeof v.id)||!/^[-a-zA-Z0-9_.:]{1,96}$/.test(String(v.id))))return null;
 const ids=rows.map(v=>String(v.id)).sort();
 if(new Set(ids).size!==ids.length)return null;
 return crypto.createHash('sha256').update(JSON.stringify(ids)).digest('hex');
}
function coverage(b,now=Date.now()){
 const end=day(now),start=first(end),rows=Array.isArray(b?.vehicles)?b.vehicles:[];
 const expected=Number(end.slice(-2))*rows.length,seen=rows.reduce((n,v)=>n+new Set((Array.isArray(v?.days)?v.days:[])
   .filter(d=>typeof d?.date==='string'&&d.date>=start&&d.date<=end&&day(midnight(d.date)||0)===d.date&&good(d.distance_km)).map(d=>d.date)).size,0);
 const asOf=time(b?.synced_at),fresh=Number.isFinite(asOf)&&asOf<=now&&now-asOf<=45*60*1000&&day(asOf)===end&&!b?.error&&b?.status!=='stale';
 return {from:start,to:end,timezone:'Asia/Baku',vehicleCount:rows.length,expectedVehicleDays:expected,observedVehicleDays:seen,
   dailyCoverage:!rows.length||!fresh?'unknown':seen<expected?'partial':'available'};
}
function integrate(b,file,now=Date.now()){
 if(!Array.isArray(b?.vehicles))return b;
 const asOf=time(b.synced_at),date=day(now),date1=first(date),lo=midnight(date1),hi=lo+DAY,
   cars=scope(b.vehicles),range=time(b.range_start);
 let out=b;
 // Never trust output from a failed read/session, another roster, another month,
 // or the incomplete opening day. Do not serve stale data on an upstream failure.
 if(cars&&Number.isFinite(asOf)&&Number.isFinite(range)&&asOf<=now&&asOf>=hi&&day(asOf).slice(0,7)===date1.slice(0,7)&&
   !b.error&&b.status!=='stale'&&day(lo+30*DAY).slice(0,7)===date1.slice(0,7)){
  const existing=read(file),prior=existing?.day===date1&&existing.scope===cars&&Array.isArray(existing.rows)?existing:null;
  if(range<=lo){
   const items=b.vehicles.map(v=>{
    const rows=(Array.isArray(v.days)?v.days:[]).filter(d=>d?.date===date1),d=rows.length===1?daily(rows[0],date1):null;
    const last=prior?.rows.find(r=>r.id===String(v.id))||{id:String(v.id)},row={...last};
    // A provider may return a partial historical batch. Only a returned daily
    // observation can supersede the earlier one; missing means unknown, not 0.
    if(d&&(!Number.isFinite(last.dayAsOf)||last.dayAsOf<=asOf)){row.d=d;row.dayAsOf=asOf}
    const t=time(v.trips_as_of),start=time(v.coverage_from),end=time(v.coverage_to);
    if(start<=lo&&t>=hi&&t<=end&&t<=asOf&&(!Number.isFinite(last.tripAsOf)||last.tripAsOf<=t)){
     const trips=sliceTrips(v.trips,lo,hi,t);if(trips!==null){row.trips=trips;row.tripAsOf=t}
    }
    return row;
   }).sort((a,b)=>a.id.localeCompare(b.id));
   const next={v:1,day:date1,scope:cars,rows:items};
   if(JSON.stringify(next)!==JSON.stringify(prior))write(file,next);
  }else if(range===hi&&date.endsWith('-31')&&prior){
   out={...b,vehicles:b.vehicles.map(v=>{
    const entry=prior.rows.find(r=>r.id===String(v.id));if(!entry)return v;
    const r={...v},d=daily(entry.d,date1);if(d&&Array.isArray(v.days)&&!v.days.some(x=>x.date===date1))r.days=[d,...v.days];
    const start=time(v.coverage_from),end=time(v.trips_as_of),old=entry.tripAsOf;
    if(start===hi&&end>=start&&end<=asOf&&Number.isFinite(old)&&old>=hi&&old<=asOf&&Array.isArray(v.trips)){
     const trips=sliceTrips(entry.trips,lo,hi,old);
     if(trips!==null){r.trips=[...trips,...v.trips];r.coverage_from=iso(lo)}
    }
    return r;
   })};
   // range_start still describes the source; per-vehicle coverage_from is
   // extended only when actual timed summaries overlap the rolling report.
  }
 }
 return {...out,calendar_month:coverage(out,now)};
}
// Drain a cold report while no browser is open. The upstream caches a page for
// one second. Stop on failure, BUSY, a repeated cursor or a bounded page count.
async function drain(load,{wait=ms=>new Promise(r=>setTimeout(r,ms)),max=8}={}){
 let previous;
 for(let i=0;i<max;i++){
  const result=await load(),b=result?.body;
  if(result?.status!==200||!b||b.error||b.status==='stale'||!b.more)return i+1;
  const mark=[b.cursor,b.synced_at].join('|');if(previous===mark)return i+1;
  previous=mark;if(i+1<max)await wait(1500);
 }
 return max;
}
module.exports={integrate,coverage,drain};
