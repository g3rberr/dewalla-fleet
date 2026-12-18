import {releaseRequest} from './release.mjs';
import {makeGPS} from './gps.mjs';
import {sessionCache} from './session.mjs';
import {collectMonth,monthFile,recentMonth,dutyReport} from './month.mjs';
import {fuel} from './fuel.mjs';
import {bindFuelReport} from './fuel-bind.mjs';
import {fleetActor,accessRequest,readJSON,localPost} from './access.mjs';
import {saveFuel,readFuel,forgetFuel} from './fuelstore.mjs';
import {crewRequest,fleetAccess} from './crew.mjs';

const responseJSON = (obj,status=200) => Response.json(obj,{status,headers:{
  'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
  'Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer'
}});
function cleanCode(e,kind){
  const code=e?.message;
  return /^(GPS|LUKOIL)_(AUTH|CONFIG|NETWORK|EXPIRED|DENIED|REPORT|FORMAT|SIZE|RATE)$/.test(code)
    ?code:(kind==='fuel'?'LUKOIL_NETWORK':'GPS_NETWORK');
}

function dieselQuotaReport(report) {
  if (!Array.isArray(report?.cards)) return report;
  const diesel = value => /(?:^|[^\p{L}])(?:diesel|dizel|дизель)(?:$|[^\p{L}])/iu.test(String(value ?? '').trim());
  return {...report,cards:report.cards.map(card=>({...card,
    limits:Array.isArray(card?.limits)?card.limits.filter(limit=>diesel(limit?.fuel_type)):[],
  }))};
}

// Provider cache. Only the encrypted rolling GPS report is persisted from these feeds.
// File imports and reports from the PC helper never enter this Worker.
export function makeHandler(getGPS=makeGPS(),getFuel=fuel,clock=Date.now,requireLogin=false,getStationDirectory=null) {
  const sources={gps:{},fuel:{},month:{}};
  const days=new Map();
  const fuelBindingCache=new Map();
  let stationCatalog=null,stationCatalogUntil=0,stationCatalogJob=null;
  let dayLease=0,dayGeneration=0,dayRetry=null,dayOwner=null;

  async function readStationCatalog(origin,env) {
    if(stationCatalog&&stationCatalogUntil>clock())return stationCatalog;
    if(stationCatalogJob)return stationCatalogJob;
    stationCatalogJob=(async()=>{
      try{
        const [local,official]=await Promise.all([
          (async()=>{
            const url=new URL('/city/stations.json',origin);
            const request=new Request(url);
            const response=env.ASSETS?.fetch?await env.ASSETS.fetch(request):await fetch(request,{signal:AbortSignal.timeout(8000)});
            const length=Number(response.headers.get('content-length'));
            if(!response.ok||Number.isFinite(length)&&length>1_000_000)return null;
            const bytes=await response.arrayBuffer();
            if(bytes.byteLength>1_000_000)return null;
            const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
            return Array.isArray(data?.candidates)?data:null;
          })().catch(()=>null),
          env.FLEET_LOCAL===true&&typeof getStationDirectory==='function'
            ?Promise.resolve().then(()=>getStationDirectory()).catch(()=>null):Promise.resolve(null),
        ]);
        const candidates=[...(local?.candidates||[])];
        const rows=Array.isArray(official?.GasStations)?official.GasStations:[];
        for(const row of rows){
          if(!Number.isInteger(row?.GasStationId)||typeof row?.DisplayName!=='string')continue;
          const latitude=Number(row.Latitude),longitude=Number(row.Longitude);
          if(!Number.isFinite(latitude)||Math.abs(latitude)>90||!Number.isFinite(longitude)||Math.abs(longitude)>180)continue;
          candidates.push({name:row.DisplayName,latitude,longitude,city:row.City,post_code:row.PostCode,source:'lukoil_locator'});
        }
        if(!candidates.length)return null;
        stationCatalog={...(local||{}),candidates};
        stationCatalogUntil=clock()+86400000;
        return stationCatalog;
      }catch{return null}
      finally{stationCatalogJob=null}
    })();
    return stationCatalogJob;
  }

  async function bindFuelByLocation(report,origin,env) {
    const cutoff=clock()-31*86400000;
    const needsMatch=report.refuels.some(sale=>{
      const at=Date.parse(sale?.occurred_at);
      return !sale?.vehicle_id&&!sale?.vehicle_plate&&!!sale?.station&&Number.isFinite(at)&&at>=cutoff;
    });
    if(!needsMatch)return {...report,binding_status:'complete',binding_summary:{matched:0,
      ambiguous_or_unmatched:0,gps_unavailable:0,station_unmatched:0}};
    const [gps,stations]=await Promise.all([
      load('gps',origin,env),readStationCatalog(origin,env),
    ]);
    const vehicles=gps?.data?.vehicles||[];
    return bindFuelReport(report,{
      vehicles,stations,now:clock(),cache:fuelBindingCache,
      readDay:async(vehicle,date)=>{
        const url=new URL('/api/day',origin);
        url.searchParams.set('vehicle',vehicle);url.searchParams.set('date',date);
        let result=await loadDay(url,env,false);
        if(result.error==='BUSY'){
          await new Promise(resolve=>setTimeout(resolve,Math.min(5000,(result.retry||3)*1000)));
          result=await loadDay(url,env,false);
        }
        return result.data||null;
      },
    });
  }

  async function loadDay(url,env,probe) {
    const params=url.searchParams;
    const date=params.get('date'), vehicle=params.get('vehicle');
    const now=clock(),today=new Date(now+14400000).toISOString().slice(0,10);
    if(!date||!/^(\d{4})-\d\d-\d\d$/.test(date)||date.startsWith('0000')||
       date>today||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)
      return {error:'GPS_DATE',status:400};
    if([...params].length!==2||!(/^\d{1,15}$/.test(vehicle)||(probe&&vehicle==='first')))
      return {error:'GPS_VEHICLE',status:400};
    if(!dayOwner||dayOwner.login!==env.GPS_LOGIN||dayOwner.origin!==url.origin){
      days.clear(); dayRetry=null; dayLease=0; ++dayGeneration;
      dayOwner={login:env.GPS_LOGIN,origin:url.origin};
    }
    const key=vehicle+'/'+date;
    const cached=days.get(key);
    if(cached?.until>now)return {data:cached.data};
    if(dayLease>now)return {error:'BUSY',retry:3,status:503};
    if(dayRetry?.until>now)return {error:dayRetry.error,retry:Math.ceil((dayRetry.until-now)/1000),status:429};
    const generation=++dayGeneration;
    dayLease=now+85000;
    try{
      const data=await getGPS({
        login:env.GPS_LOGIN,password:env.GPS_PASSWORD,day:{date,vehicle,probe},
        cache:await sessionCache(url.origin,env).catch(()=>null)
      });
      if(generation!==dayGeneration)return {error:'BUSY',retry:3,status:503};
      if(data?.date!==date||(!probe&&data.vehicle_id!==vehicle)||!Array.isArray(data.track))throw Error('GPS_FORMAT');
      // Bounded in-memory cache only. Never put coordinates into shared HTTP storage.
      days.delete(key);
      days.set(key,{data,until:now+(date===today?45000:240000)});
      while(days.size>8)days.delete(days.keys().next().value);
      return {data};
    }catch(e){
      if(e.message==='GPS_VEHICLE')return {error:'GPS_VEHICLE',status:404};
      if(e.message==='GPS_DATE')return {error:'GPS_DATE',status:400};
      const error=cleanCode(e,'gps');
      const retry=error==='GPS_RATE'?180:/_AUTH|_CONFIG|_DENIED/.test(error)?300:error==='GPS_EXPIRED'?3:15;
      if(generation===dayGeneration)dayRetry={error,until:clock()+retry*1000};
      return {error,retry,status:error==='GPS_RATE'?429:503};
    }finally{
      if(generation===dayGeneration)dayLease=0;
    }
  }
  async function report(origin,env,c){
    const file=await monthFile(env).catch(()=>null);
    const saved=file ? await file.read().catch(()=>null):null;
    const prior=[saved,c.valid].filter(Boolean).sort((a,b)=>
      Date.parse(b.synced_at)-Date.parse(a.synced_at) || Date.parse(a.cursor)-Date.parse(b.cursor))[0];
    if(prior)c.valid=prior;
    const run=async report=>getGPS({login:env.GPS_LOGIN,password:env.GPS_PASSWORD,
      cache:await sessionCache(origin,env).catch(()=>null),report});
    let shifts;
    if(env.BUCKET)try{
      const ledger=await env.BUCKET.get('crew/v1/records');
      shifts=(await ledger?.json())?.shifts;
    }catch{/* The day totals remain usable when the ledger is unavailable. */}
    const now=clock();
    const closedSince=prior&&!prior.more&&Array.isArray(shifts)&&shifts.some(s=>{
      const end=Date.parse(s.end?.at);
      return end>Date.parse(prior.synced_at)&&end<=now&&prior.vehicles.some(v=>String(v.id)===String(s.vehicleId));
    });
    let data=recentMonth(prior,now)&&!closedSince?prior:await run(ctx=>collectMonth(ctx,prior,closedSince));
    if(shifts&&!data.more)data=await dutyReport(data,shifts,run);
    c.valid=data;
    c.stored=!!saved&&data===saved;
    if(file&&!c.stored)try{await file.save(data);c.stored=true}catch{}
    return data;
  }
  async function load(kind,origin,env){
    const c=sources[kind];
    const now=clock();
    if(kind==='fuel'&&c.bindingJob)return c.result;
    if(c.until>now)return c.result;
    if(c.lease>now)return {error:'BUSY',retry:4};
    // A disconnected tab can cause a runtime to cancel unfinished I/O before
    // finally runs. Expire the lock even if that invocation never returns.
    const generation=c.generation=(c.generation||0)+1;
    c.lease=now+(kind==='month'?90000:kind==='fuel'&&env.FLEET_LOCAL?190000:29000);
    try{
      let data=kind==='month'?await report(origin,env,c):kind==='gps'?await getGPS({
        login:env.GPS_LOGIN,password:env.GPS_PASSWORD,cache:await sessionCache(origin,env).catch(()=>null)
      }):await getFuel({login:env.LUKOIL_LOGIN||env.LUKOIL_USERNAME,password:env.LUKOIL_PASSWORD,local:env.FLEET_LOCAL===true});
      if(c.generation!==generation)return c.result||{error:'BUSY',retry:4};
      if(kind==='fuel'&&env.FLEET_LOCAL===true)data=dieselQuotaReport(data);
      if(kind==='fuel'&&env.FLEET_LOCAL===true&&Array.isArray(data?.refuels)){
        const pending={...data,binding_status:'pending',binding_summary:{matched:0,ambiguous_or_unmatched:0,gps_unavailable:0}};
        c.result={data:pending};
        c.until=clock()+600000;
        c.bindingJob=bindFuelByLocation(data,origin,env).then(enriched=>{
          if(c.generation===generation)c.result={data:enriched};
        }).catch(()=>{
          if(c.generation===generation)c.result={data:{...data,binding_status:'partial',
            binding_summary:{matched:0,ambiguous_or_unmatched:0,gps_unavailable:data.refuels.length}}};
        }).finally(()=>{
          c.bindingJob=null;
          if(c.generation===generation)c.until=clock()+600000;
        });
        return c.result;
      }
      if(kind==='fuel' && env.FLEET_ACCESS){
        try{
          await saveFuel(env,data,'auto');
          c.result={data:{...data,has_snapshot:true}};
        }catch{c.result={data}}
      }else c.result={data};
      // Coalesce nearby tabs, but let each 4 s tick reach getlastdata even
      // when the first request had to fetch the directory and track history.
      c.until=kind==='gps'?now+2800:clock()+(kind==='month'?((data.more||data.intervals_more)?1000:60000):600000);
    }catch(e){
      if(c.generation!==generation)return c.result||{error:'BUSY',retry:4};
      const error=cleanCode(e,kind);
      const retry=/_AUTH|_CONFIG|_DENIED/.test(error)?3600:
        /_EXPIRED/.test(error)?3:/_RATE/.test(error)?180:kind==='gps'?55:120;
      c.failure=typeof e?.stage==='string' && /^[a-z0-9_]{1,32}$/.test(e.stage)?e.stage:
        ['TypeError','RangeError','TimeoutError','AbortError','ReferenceError'].includes(e?.name)?e.name:'request';
      c.phase=/^(landing|login|report|purchases|balance|registry|limits)$/.test(e?.phase)?e.phase:undefined;
      c.result=kind==='month' && c.valid && clock()-Date.parse(c.valid.synced_at)<86400000 && !/_DENIED|_AUTH/.test(error)
        ? {data:{...c.valid,more:false,status:'stale',retry,error}}:{error,retry};
      c.until=clock()+retry*1000;
    }finally{if(c.generation===generation)c.lease=0}
    return c.result;
  }
  async function fuelResult(url,env,ctx){
    const job=load('fuel',url.origin,env);
    if(!env.FLEET_ACCESS)return job;
    ctx?.waitUntil?.(job.then(()=>{},()=>{}));
    let timer;
    const cached=sources.fuel.until>clock()?null:await readFuel(env).catch(()=>null);
    const wait=cached?1600:15500;
    let live;
    try{live=await Promise.race([job,new Promise(resolve=>{timer=setTimeout(()=>resolve({error:'LUKOIL_NETWORK',stage:'step1_timeout',retry:cached?20:60}),wait)})])}
    finally{clearTimeout(timer)}
    if(!live.error)return live;
    const stage=live.stage||sources.fuel.failure,phase=live.stage?undefined:sources.fuel.phase;
    const saved=cached||await readFuel(env).catch(()=>null);
    if(!saved)return {...live,stage,phase};
    return {data:{...saved,saved_error:live.error,retry:live.retry,stage,phase,has_snapshot:true}};
  }
  async function snapshot(request,env){
    if(!localPost(request)||request.headers.get('x-fleet-view')!=='1')return responseJSON({error:'ORIGIN'},403);
    const input=await readJSON(request,5*1024*1024);
    try{
      if(input?.forget===true)await forgetFuel(env);
      else if(['extension','file','pc'].includes(input?.source))await saveFuel(env,input.report,input.source);
      else return responseJSON({error:'LUKOIL_FORMAT'},400);
      if(sources.fuel.result?.data)sources.fuel.result.data.has_snapshot=!input.forget;
      return responseJSON({ok:true});
    }catch(e){return e?.message==='LUKOIL_FORMAT'?responseJSON({error:e.message},400):responseJSON({error:'STORAGE'},503)}
  }
  // The build service has a short-lived write-only grant. It cannot create a
  // Fleet session, read any files, or publish bytes outside the deployed manifest.
  async function authorizedPublisher(request,env){
    const token=request.headers.get('x-fleet-release')||'';
    const grant=/^(\d{13}):([a-f0-9]{64})$/.exec(env.FLEET_RELEASE_WRITE||'');
    if(!grant||clock()>=Number(grant[1])||!/^[a-f0-9]{64}$/.test(token))return false;
    const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)));
    let diff=0;
    for(let i=0;i<32;i++)diff|=bytes[i]^parseInt(grant[2].slice(2*i,2*i+2),16);
    return diff===0;
  }
  return async function handler(request,env,ctx){
    const url=new URL(request.url);
    const path=url.pathname;
    if(path.startsWith('/_private/'))return new Response(null,{status:404});
    const gated=requireLogin||env.FLEET_ACCESS!==undefined;
    const isAPI=path.startsWith('/api/');
    const isProbe=['/api/fuel','/api/gps','/api/month','/api/day'].includes(path)&&
      !!env.FLEET_PROBE_KEY&&request.headers.get('x-fleet-probe')===env.FLEET_PROBE_KEY;
    let actor=null;
    // Allow only the shell, logo and regular application assets before login.
    // The full archive, file fragments, offline HTML and classic app are private.
    const shell=['/','/index','/index.html'].includes(path);
    const assets=/^\/(?:favicon\.ico|dewalla\.svg|vans\.svg|assets\/[a-zA-Z0-9._/-]+)$/.test(path);
    const classic=shell&&url.searchParams.get('classic')==='1';
    if(gated&&!isProbe){
      if(path==='/api/release'&&request.method==='POST'&&request.headers.has('x-fleet-release')){
        if(!await authorizedPublisher(request,env))return responseJSON({error:'RELEASE_GRANT'},403);
        return releaseRequest(request,env.BUCKET);
      }
      if(path.startsWith('/api/auth/'))return accessRequest(request,env,clock,()=>load('gps',url.origin,env));
      if(isAPI||classic||(!shell&&!assets)){
        try{actor=await fleetActor(request,env,clock)}
        catch{return responseJSON({error:'LOGIN_UNAVAILABLE'},503)}
        if(classic&&actor?.role!=='owner')return Response.redirect(url.origin+'/',303);
        if(!actor)return responseJSON({error:'LOGIN_REQUIRED'},401);
        const driverAsset=/^\/(?:ocr\/[\w./-]+|report-worker\.js)$/.test(path);
        if(!isAPI&&!driverAsset&&actor.role!=='owner')return responseJSON({error:'FORBIDDEN'},403);
        if(path==='/api/release'||(!isAPI&&actor.role==='owner')){
          if(actor.role!=='owner')return responseJSON({error:'FORBIDDEN'},403);
          const released=await releaseRequest(request,env.BUCKET);
          if(released)return released;
        }
        if(path==='/api/fuel/snapshot')return actor.role==='owner'?snapshot(request,env):responseJSON({error:'FORBIDDEN'},403);
      }
    }
    if(!isAPI) {
      if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405});
      if(env.ASSETS?.fetch){
        let asset=await env.ASSETS.fetch(request);
        if(gated&&!assets){
          asset=new Response(asset.body,asset);
          asset.headers.set('Cache-Control','private, no-store');
          asset.headers.set('X-Robots-Tag','noindex, nofollow');
          asset.headers.set('Referrer-Policy','same-origin');
          asset.headers.set('X-Content-Type-Options','nosniff');
        }
        if(!asset.ok || !/^\/(?:Dewalla-Fleet\.(?:zip|html)|LUKOIL-(?:Connect|Browser)\.zip)$/.test(path))return asset;
        const download=new Response(asset.body,asset);
        download.headers.set('Content-Disposition','attachment; filename="'+path.slice(1)+'"');
        download.headers.set('X-Content-Type-Options','nosniff');
        return download;
      }
      return new Response('Not found',{status:404});
    }
    const kind=path.slice(5);
    const crew=['crew','photo','quota','shift-distance'].includes(kind);
    if(!crew&&!['gps','fuel','month','day'].includes(kind))return responseJSON({error:'UNKNOWN'},404);
    if(request.method!=='GET' && !(kind==='crew'&&request.method==='POST'))return responseJSON({error:'METHOD'},405);
    const probe=isProbe;
    if(!probe&&!actor&&!request.headers.get('oai-authenticated-user-id'))return responseJSON({error:'SIGN_IN'},401);
    if(!probe && (request.headers.get('x-fleet-view')!=='1' ||
       (request.headers.has('origin') && request.headers.get('origin')!==url.origin) ||
       (request.headers.has('sec-fetch-site') && request.headers.get('sec-fetch-site')!=='same-origin')))
      return responseJSON({error:'ORIGIN'},403);
    if(crew){
      const reply=await crewRequest(request,env,clock,()=>fuelResult(url,env,ctx),
        sources.fuel.until>clock()?sources.fuel.result?.data:null,actor,async (vehicle,date)=>{
          const day=new URL('/api/day',url);
          day.searchParams.set('vehicle',vehicle);day.searchParams.set('date',date);
          return (await loadDay(day,env,false)).data?.track;
        });
      if(request.method==='POST'&&reply.ok)sources.month.until=0;
      return reply;
    }
    if(!probe&&!await fleetAccess(request,env,actor))return responseJSON({error:'FORBIDDEN'},403);
    if(kind==='day'){
      const pending=loadDay(url,env,probe);
      ctx?.waitUntil?.(pending.then(()=>{},()=>{}));
      const {data,error,retry,status}=await pending;
      if(error)return responseJSON({error,retry},status);
      if(!probe)return responseJSON(data);
      return responseJSON({ok:true,source:'day',points:data.track.length,
        gaps:data.track.filter(p=>p.gap_before).length,
        ignition:data.track.filter(p=>typeof p.ignition==='boolean').length});
    }
    const pending=kind==='fuel'&&!probe?fuelResult(url,env,ctx):load(kind,url.origin,env);
    ctx?.waitUntil?.(pending.then(()=>{},()=>{}));
    const result=await pending;
    if(result.error)return responseJSON(probe?{...result,stage:sources[kind].failure}:result,503);
    if(probe){
      const d=result.data, vehicles=d.vehicles||[];
      if(kind==='month')return responseJSON({ok:true,status:d.status,more:d.more,
        stored:!!sources.month.stored,vehicles:vehicles.length,days:vehicles.map(v=>v.days.length),
        mileageDays:vehicles.map(v=>v.days.filter(d=>d.distance_km!=null).length),
        moves:vehicles.map(v=>v.trips.length),warnings:d.warnings,error:d.error});
      return responseJSON({source:kind,ok:true,vehicles:vehicles.length,
        ...(kind==='gps'?{checked_at:d.synced_at}:{}),
        positions:vehicles.filter(x=>x.position).length,fresh:vehicles.filter(x=>x.position?.is_fresh).length,
        tracks:vehicles.filter(x=>x.track?.length>1).length,
        purchases:d.refuels?.length,cards:d.cards?.length,balance:d.account_balance_azn!=null,warnings:d.warnings});
    }
    return responseJSON(result.data);
  };
}
export default {fetch:makeHandler(makeGPS(),fuel,Date.now,true)};
