'use strict';
// Report on the local facade, not the provider account. No cookies, credentials,
// coordinates, identifiers, raw errors, balance, or transaction data in output.
const paths = Object.freeze({gps:'/api/gps', month:'/api/month', fuel:'/api/fuel'});
const M = 60_000, DAY = 24 * 60 * M, maxBytes = 6 * 1024 * 1024;
const freshness = {gps:10*M, month:45*M, fuel:30*M};
const interval = {gps:5*M, month:30*M, fuel:10*M};
const asMs = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) ? Date.parse(value) : NaN;
const num = n=>typeof n==='number'&&Number.isFinite(n)&&n>=0;
const iso = n=>new Date(n).toISOString();
const bakuDay=n=>iso(n+4*60*M).slice(0,10);
function calendarCoverage(rows,now){
  const today=bakuDay(now),prefix=today.slice(0,7)+'-',closedDays=Number(today.slice(-2))-1;
  const counts=rows.map(v=>new Set((Array.isArray(v?.days)?v.days:[]).filter(d=>
    d?.date?.startsWith?.(prefix)&&/^\d{4}-\d{2}-\d{2}$/.test(d.date)&&
    Number(d.date.slice(-2))>=1&&d.date<today&&num(d.distance_km)).map(d=>d.date)).size);
  return {completeCalendarVehicleDays:counts.reduce((a,v)=>a+v,0),expectedCalendarVehicleDays:rows.length*closedDays};
}
function errorState(code,http) {
  if(code==='BUSY')return 'busy';
  if(http===429||['GPS_RATE','LUKOIL_RATE'].includes(code))return 'rate_limited';
  if(['GPS_EXPIRED','LUKOIL_EXPIRED','SIGN_IN','LOGIN_REQUIRED'].includes(code))return 'session_expired';
  if(http===401||['GPS_AUTH','LUKOIL_AUTH'].includes(code))return 'auth_required';
  if(http===403||['GPS_DENIED','LUKOIL_DENIED','ORIGIN','FORBIDDEN'].includes(code))return 'restricted';
  if(['GPS_CONFIG','LUKOIL_CONFIG'].includes(code))return 'not_configured';
  return 'unavailable';
}
const hardPause = new Set(['auth_required','session_expired','restricted','not_configured']);
function classifySource(kind,http,body,now=Date.now()) {
  if(!Object.hasOwn(paths,kind)||!Number.isFinite(now))throw Error('Invalid source or clock');
  const b = body && typeof body==='object' && !Array.isArray(body) ? body : {};
  const t=asMs(b.synced_at);
  // All timestamps and counts below are source metadata, never event timestamps.
  const result={state:'unavailable',checkedAt:iso(now),dataAsOf:Number.isFinite(t)&&t<=now?iso(t):null};
  const finish=(state,reason,issue=null)=>{
    result.state=state;result.reason=reason;if(issue)result.issue=issue;
    const minimum=state==='busy'?M:(state==='rate_limited'||issue==='rate_limited')?15*M:interval[kind];
    const seconds=Number(b.retry);
    const delay=Number.isFinite(seconds)&&seconds>0?Math.max(minimum,Math.min(seconds*1000,7*DAY)):minimum;
    result.nextCheckAt=hardPause.has(state)||hardPause.has(issue)?null:iso(now+delay);
    return result;
  };
  const fallback=!!b.saved_source||b.status==='stale';
  const okHttp = Number.isInteger(http)&&http>=200&&http<300;
  if(!okHttp || (b.error&&!fallback)){
    const s=errorState(b.error,http);
    return finish(s,s);
  }
  const rows = b[kind==='fuel'?'refuels':'vehicles'];
  if(!Array.isArray(rows))return finish('unavailable','invalid_response');
  const warnings=Array.isArray(b.warnings)?b.warnings:[];
  const urgent=warnings.map(w=>errorState(w,200)).find(s=>hardPause.has(s)||s==='rate_limited');
  if(fallback)return finish('stale','saved_or_stale_copy',errorState(b.saved_error||b.error,http));
  if(!result.dataAsOf)return finish('partial','unknown_source_time',urgent);
  if(now-t>freshness[kind])return finish('stale','source_too_old',urgent);
  if(kind==='gps'){
    const usable=rows.filter(v=>v?.position?.is_fresh===true&&num(now-asMs(v.position.recorded_at))&&now-asMs(v.position.recorded_at)<=freshness.gps).length;
    result.vehicles=rows.length;result.freshFixes=usable;
    if(!rows.length)return finish('empty','no_vehicles',urgent);
    if(!usable&&rows.some(v=>Number.isFinite(asMs(v?.position?.recorded_at))))return finish('stale','no_fresh_positions',urgent);
    if(usable!==rows.length)return finish('partial','missing_positions',urgent);
  }else if(kind==='month'){
    result.vehicles=rows.length;
    if(!rows.length)return finish('empty','no_vehicles',urgent);
    // Exactly the rolling report described by collectMonth, not an arbitrary
    // calendar month. Never classify 30 duplicates as 30 days of coverage.
    const end=Math.floor((t+4*60*M)/DAY);
    const keys=new Set(Array.from({length:30},(_,n)=>iso((end-n)*DAY).slice(0,10)));
    const counts=rows.map(v=>new Set((Array.isArray(v?.days)?v.days:[]).filter(d=>keys.has(d?.date)&&num(d.distance_km)).map(d=>d.date)).size);
    result.completeVehicleDays=counts.reduce((a,v)=>a+v,0);result.expectedVehicleDays=rows.length*30;
    Object.assign(result,calendarCoverage(rows,now));
    if(result.completeCalendarVehicleDays<result.expectedCalendarVehicleDays)
      return finish('partial','incomplete_calendar_month',urgent);
    if(!rows.every(v=>Array.isArray(v?.days))||counts.some(c=>c!==30)||b.status!=='ok'||b.more||b.intervals_more||b.intervals_incomplete)
      return finish('partial','incomplete_rolling_report',urgent);
  }else{
    result.receipts=rows.length;result.cards=Array.isArray(b.cards)?b.cards.length:0;
    if(!rows.length&&!result.cards&&b.account_balance_azn==null)return finish('empty','no_fuel_data',urgent);
    const windowEnd=typeof b.purchase_window?.to==='string'?b.purchase_window.to:'';
    const windowStart=typeof b.purchase_window?.from==='string'?b.purchase_window.from:'';
    if(!/^\d{4}-\d\d-\d\d$/.test(windowStart)||!/^\d{4}-\d\d-\d\d$/.test(windowEnd)||windowStart>windowEnd||
      windowEnd!==bakuDay(t))return finish('partial','unverified_statement_period',urgent);
    if(windowStart>bakuDay(now).slice(0,7)+'-01'||windowEnd<bakuDay(now))
      return finish('partial','incomplete_calendar_statement',urgent);
    if(!rows.length)return finish('empty','no_receipts_in_statement',urgent);
    if(!result.cards)return finish('partial','no_card_registry',urgent);
    if(!Number.isFinite(b.account_balance_azn))return finish('partial','no_balance_snapshot',urgent);
    if(b.skipped>0)return finish('partial','skipped_receipt_rows',urgent);
    if(b.binding_status!=='complete')return finish('partial',b.binding_status==='pending'?'binding_pending':'binding_not_confirmed',urgent);
  }
  if(warnings.length)return finish('partial','source_warnings',urgent);
  return finish('ok','verified');
}
async function limitedJSON(r) {
  if(!r.headers.get('content-type')?.toLowerCase().includes('application/json')||!r.body)return null;
  if(Number(r.headers.get('content-length'))>maxBytes){await r.body.cancel();return null}
  const reader=r.body.getReader();let n=0;const chunks=[];
  try{
    while(true){const {value,done}=await reader.read();if(done)break;if((n+=value.length)>maxBytes){await reader.cancel();return null}chunks.push(Buffer.from(value))}
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }catch{return null}finally{reader.releaseLock()}
}
async function checkSourceHealth({port=3049,fetchImpl=fetch,now=Date.now,timeoutMs=35_000,previous=null}={}) {
  if(!Number.isInteger(port)||port<1024||port>65535||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>220_000)throw Error('Invalid local configuration');
  const clock=typeof now==='function'?now:()=>now;
  const sources={};
  // No concurrent calls to two endpoints backed by the same GPS session.
  for(const [kind,path] of Object.entries(paths)){
    const last=previous?.sources?.[kind],at=clock();
    if(last&&(hardPause.has(last.state)||hardPause.has(last.issue)||asMs(last.nextCheckAt)>at)){
      // previous is an envelope from this helper, not an API response. Discard
      // anything else rather than echoing secrets passed by a caller.
      if(typeof last.checkedAt==='string'&&Number.isFinite(asMs(last.checkedAt))&&last.checkedAt<=iso(at)){
        const held={};
        for(const k of ['state','reason','issue'])if(typeof last[k]==='string'&&/^[a-z_]{1,40}$/.test(last[k]))held[k]=last[k];
        for(const k of ['checkedAt','dataAsOf','nextCheckAt'])held[k]=Number.isFinite(asMs(last[k]))?iso(asMs(last[k])):null;
        for(const k of ['vehicles','freshFixes','completeVehicleDays','expectedVehicleDays','completeCalendarVehicleDays','expectedCalendarVehicleDays','receipts','cards'])if(Number.isSafeInteger(last[k])&&last[k]>=0)held[k]=last[k];
        if(held.state==='ok'&&(!held.dataAsOf||at-asMs(held.dataAsOf)>freshness[kind])){held.state='stale';held.reason='source_too_old'}
        sources[kind]=held;continue;
      }
    }
    try{
      const res=await fetchImpl('http://127.0.0.1:'+port+path,{method:'GET',redirect:'error',credentials:'omit',
        cache:'no-store',headers:{'X-Fleet-View':'1',Accept:'application/json'},signal:AbortSignal.timeout(timeoutMs)});
      sources[kind]=classifySource(kind,res.status,await limitedJSON(res),clock());
    }catch{sources[kind]=classifySource(kind,503,{},clock())}
  }
  const reports=Object.values(sources);
  const overall=reports.every(x=>x.state==='ok')?'ok':reports.every(x=>['unavailable','auth_required','restricted','session_expired','not_configured'].includes(x.state))?'unavailable':'degraded';
  return {checkedAt:iso(clock()),overall,sources};
}
module.exports={classifySource,checkSourceHealth};
if(require.main===module){
 const args=process.argv.slice(2);
 if(args.length&&!(args.length===2&&args[0]==='--port'&&/^\d{4,5}$/.test(args[1]))){console.error('Usage: node source/local/source-health.cjs [--port 3049]');process.exitCode=2;}
 else checkSourceHealth({port:args.length?Number(args[1]):3049}).then(v=>console.log(JSON.stringify(v))).catch(()=>{console.error('Invalid local configuration');process.exitCode=2});
}
