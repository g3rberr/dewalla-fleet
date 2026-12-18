;((host)=>{
'use strict';
// Use the owner-selected range. No silent fallback to unrelated rolling dates.
// Empty days remain clickable: a track may be available before the day bucket.
const {num,esc,day,add}=host.AtlasFinance;
const {fmt,range}=host.AtlasControls;
const valid=n=>Number.isFinite(n)&&n>=0;
const clock=n=>!valid(n)?'—':n<60&&n>0?'<1 мин':(n>=3600?Math.floor(n/3600)+' ч ':'')+Math.floor(n%3600/60)+' мин';
const distance=n=>valid(n)?num(n,1)+' км':'—';
const short=d=>fmt(d,{day:'numeric',month:'short'});
function summary(ctx){
 const all=ctx.cars.filter(c=>c.raw?.id!=null&&(!ctx.carId||ctx.carId===c.id));
 const car=all.find(c=>c.id===ctx.journeyCar)||all[0];
 if(!car)return null;
 const snapshotTo=day(ctx.data.month_synced_at||ctx.today)||ctx.today;
 const scoped=/^\d{4}-\d{2}-\d{2}$/.test(ctx.from||'')&&/^\d{4}-\d{2}-\d{2}$/.test(ctx.to||'')&&ctx.from<=ctx.to;
 const to=scoped?ctx.to:snapshotTo,from=scoped?ctx.from:add(to,-29);
 const rows=observedDays(car,from,to);
 const count=Math.round((Date.parse(to)-Date.parse(from))/86400000)+1;
 if(!Number.isFinite(count)||count<1)return null;
 // Do not create hundreds of empty bars. Longer views show only returned
 // dates in scope, while the header and coverage retain the full range.
 const days=(count<=92?Array.from({length:count},(_,i)=>add(from,i)):[...rows.keys()].sort())
   .map(date=>({date,km:rows.get(date)?.distance_km,engine:rows.get(date)?.engine_seconds,idle:rows.get(date)?.idle_seconds}));
 const sum=key=>{
  const ns=days.map(d=>rows.get(d.date)?.[key]).filter(valid);
  return {value:ns.length?ns.reduce((a,b)=>a+b,0):null,count:ns.length}
 };
 return {car,all,from,to,days,count,scoped,snapshotTo,km:sum('distance_km'),engine:sum('engine_seconds'),idle:sum('idle_seconds')}
}
// Owner-only movement intervals from the provider's moveStop report. Do not
// use addresses, fixes or stored personal routes to calculate this indicator.
const DAY=86400000,BAKU=14400000;
const midnight=d=>Date.parse(d+'T00:00:00+04:00');
const localClock=t=>new Date(t+BAKU).toISOString().slice(11,19);
const iso=t=>new Date(t).toISOString();
const pulse=t=>typeof t==='string'&&/T.*(?:Z|[+-]\d\d:?\d\d)$/i.test(t)?Date.parse(t):NaN;
const array=x=>Array.isArray(x)?x:[];
// Measurements are independent. Equal duplicates count once; conflicting
// readings of a field disqualify that field, not unrelated measurements.
function observedDays(car,from,to){
 const rows=new Map();
 for(const d of array(car.raw?.days)){
  if(!host.AtlasFinance.valid(d?.date)||d.date<from||d.date>to)continue;
  const bucket=rows.get(d.date)||{};
  for(const k of ['distance_km','engine_seconds','idle_seconds'])if(valid(d[k])&&(k==='distance_km'||d[k]<=DAY/1000)){
   if(!(k in bucket))bucket[k]=d[k];else if(bucket[k]!==d[k])bucket[k]=null;
  }
  rows.set(d.date,bucket);
 }
 for(const bucket of rows.values()){
  // Missing engine hours do not erase a separately observed idle duration.
  // But an impossible pair or a conflicting engine reading cannot support it.
  if(bucket.engine_seconds===null||valid(bucket.engine_seconds)&&bucket.idle_seconds>bucket.engine_seconds)bucket.idle_seconds=null;
 }
 return rows;
}
// The odometer ledger and GPS daily readings answer different questions.
// Never turn a missing ledger decision into zero or silently substitute GPS.
function mileageEvidence(ctx,vehicleId=ctx.carId){
 const out={verifiedKm:null,verifiedCount:0,closedCount:0,openCount:0,pendingCount:0,
  missingGpsCount:0,anomalyCount:0,disagreementCount:0,gpsKm:null,gpsDays:0,possibleDays:0,
  engineSeconds:null,engineDays:0,idleSeconds:null,idleDays:0,
  exampleAnomaly:null,reason:'Нет доступа к журналу владельца'};
 if(ctx.crew?.role!=='owner')return out;
 const {from,to}=ctx,F=host.AtlasFinance;
 if(!F.valid(from)||!F.valid(to)||from>to){out.reason='Не выбран период';return out}
 const begin=midnight(from),end=midnight(to)+DAY, scope=id=>!vehicleId||String(id)===String(vehicleId);
 const cars=array(ctx.cars).filter(c=>scope(c.id));
 out.possibleDays=cars.length*Math.round((end-begin)/DAY);
 const keys=[['distance_km','gpsKm','gpsDays'],['engine_seconds','engineSeconds','engineDays'],['idle_seconds','idleSeconds','idleDays']];
 for(const car of cars)for(const bucket of observedDays(car,from,to).values()){
  for(const [field,total,count] of keys)if(valid(bucket[field])){
   out[count]++;out[total]=(out[total]??0)+bucket[field];
  }
 }
 // Ledger uses the date the shift started, in Baku; an open shift never has a final odometer.
 let boundaryCount=0;
 const shifts=array(ctx.shifts??ctx.crew.shifts).filter(s=>scope(s?.vehicleId)&&s?.start?.at&&day(s.start.at)>=from&&day(s.start.at)<=to);
 for(const s of shifts){
  if(!s.end){out.openCount++;continue}
  out.closedCount++;
  const a=pulse(s.start.at),b=pulse(s.end.at);
  const km=valid(s.start.km)&&valid(s.end.km)?s.end.km-s.start.km:null;
  const reviewed=['approved','explained'].includes(s.status);
  const coverageOK=valid(s.gpsKm)&&valid(s.gpsCoverage)&&s.gpsCoverage>=90&&s.gpsCoverage<=100;
  const suspicious=!valid(km)||!(a<b)||km>220*(b-a)/3600000+.02;
  if(!reviewed)out.pendingCount++;
  if(!coverageOK)out.missingGpsCount++;
  if(suspicious){
   out.anomalyCount++;
   if(!out.exampleAnomaly&&valid(km)&&a<b)out.exampleAnomaly={km,seconds:(b-a)/1000};
  }
  const level=host.AtlasMetrics?.grade(km,s.gpsKm,s.gpsCoverage)?.level;
  if(coverageOK&&valid(km)&&level!=='normal')out.disagreementCount++;
  if(b>end){boundaryCount++;continue}
  if(reviewed&&coverageOK&&!suspicious&&level==='normal'){out.verifiedCount++;out.verifiedKm=(out.verifiedKm??0)+km}
 }
 const causes=[];
 if(out.anomalyCount)causes.push(out.exampleAnomaly?'сомнительный одометр: '+distance(out.exampleAnomaly.km)+' за '+(out.exampleAnomaly.seconds<600?num(out.exampleAnomaly.seconds)+' с':clock(out.exampleAnomaly.seconds)):'нет надёжной пары показаний: '+out.anomalyCount);
 if(out.missingGpsCount)causes.push('не хватает GPS для сверки: '+out.missingGpsCount);
 if(out.disagreementCount)causes.push('пробеги не совпали: '+out.disagreementCount);
 if(out.pendingCount)causes.push('нет согласования: '+out.pendingCount);
 if(boundaryCount)causes.push('закончились за пределами периода: '+boundaryCount);
 out.reason=out.closedCount?'Прошли сверку: '+out.verifiedCount+' из '+out.closedCount+(causes.length?' · '+causes.join(' · '):''):
  out.openCount?'Смены ещё не закрыты: '+out.openCount:'За выбранные даты нет закрытых смен';
 return out;
}
function mayOpenRoute(crew,car){
 if(crew?.role!=='owner'||!Array.isArray(crew.drivers)||!Array.isArray(crew.shifts)||car.raw?.shiftRestricted)return false;
 const clean=x=>String(x||'').replace(/[-\s]/g,'').toUpperCase();
 const id=String(car.id),plate=clean(car.plate);
 // Same bounds as the live map: an identified crew/ledger vehicle can show
 // aggregate observation but never gains an outside-work route from this link.
 const archived=Array.isArray(crew.archivedPrivacyVehicles)?crew.archivedPrivacyVehicles:[];
 return ![...crew.drivers,...crew.shifts,...archived].some(x=>x&&(String(x.vehicleId)===id||plate&&clean(x.plate)===plate));
}
// Daily story for the owner. Read only the active, authorized snapshot; never
// request a track or use the planned schedule as proof of attendance or travel.
function dayEvidence(ctx,query={}){
 const F=host.AtlasFinance,date=query?.day,id=String(query?.vehicleId??'');
 if(!ctx||ctx.crew?.role!=='owner'||!Array.isArray(ctx.crew.drivers)||!Array.isArray(ctx.crew.shifts)||
   !id||!F.valid(date)||!F.valid(ctx.from)||!F.valid(ctx.to)||date<ctx.from||date>ctx.to||
   (ctx.carId&&String(ctx.carId)!==id)||(F.valid(ctx.today)&&date>ctx.today))return null;
 const car=array(ctx.cars).find(c=>String(c?.id)===id);
 if(!car)return null;
 const raw=car.raw||{},start=midnight(date),finish=start+DAY,now=Date.now();
 const first=pulse(raw.coverage_from),last=pulse(raw.trips_as_of);
 // Even on a protected vehicle, an explicitly recorded shift permits the
 // already-returned movement interval *inside* it, never a wider observation.
 const unrestricted=mayOpenRoute(ctx.crew,car);
 const actual=ctx.crew.shifts.filter(s=>s&&!s.inferred&&String(s.vehicleId)===id).map(s=>[
   pulse(s.start?.at),s.end?pulse(s.end.at):Math.min(now,finish)
 ]).filter(([a,b])=>a<b);
 const clockOK=v=>typeof v==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
 const ledger=array(ctx.crew.calculatedShifts??ctx.data?.calculatedShifts).filter(w=>
   w&&w.inferred===true&&w.source==='gps_daily'&&w.timezone==='Asia/Baku'&&typeof w.id==='string'&&w.id&&
   String(w.vehicleId)===id&&w.day===date&&clockOK(w.plannedStart)&&clockOK(w.plannedEnd));
 const bucket=observedDays(car,date,date).get(date)||{};
 function reading(field,fallback,max){
  if(field in bucket)return valid(bucket[field])&&bucket[field]<=max?bucket[field]:null;
  const set=new Set(ledger.map(w=>w[fallback]).filter(n=>valid(n)&&n<=max));
  return set.size===1?[...set][0]:null;
 }
 const dailyKm=reading('distance_km','observedDayKm',24*220+.02);
 const engineSeconds=reading('engine_seconds','observedEngineSeconds',86400);
 const observedIdle=reading('idle_seconds','observedIdleSeconds',86400);
 const idleSeconds=engineSeconds!==null&&observedIdle!==null&&observedIdle<=engineSeconds?observedIdle:null;
 const out={day:date,vehicleId:id,inProgress:date===ctx.today,dailyKm,engineSeconds,idleSeconds,
  episodes:[],excludedTrips:0,receiptRows:[],receiptCount:null,receiptAmount:null,receiptLiters:null,completeFuel:false};
 const events=[],seen=new Set();
 for(const trip of array(raw.trips)){
  const a=pulse(trip?.started_at),b=pulse(trip?.ended_at),km=trip?.distance_km;
  if(!(a<b&&a<finish&&start<b))continue;
  if(!unrestricted&&!actual.some(([lo,hi])=>lo<=a&&b<=hi))continue;
  const key=[a,b,typeof km,km].join('/');
  if(seen.has(key))continue;
  seen.add(key);events.push({a,b,km});
 }
 events.sort((a,b)=>a.a-b.a||a.b-b.b);
 for(let i=0;i<events.length;){
  const j=i,p=events[i++];let hi=p.b;
  while(i<events.length&&events[i].a<hi)hi=Math.max(hi,events[i++].b);
  // Partial intervals have no defensible prorated distance. Overlap chains
  // invalidate every member, not just the second row or shorter segment.
  if(i-j!==1||p.a<start||p.b>finish||!Number.isFinite(first)||!Number.isFinite(last)||
    p.a<first||p.b>last||!valid(p.km)||p.km<=0||p.km>220*(p.b-p.a)/3600000+.02){
   out.excludedTrips+=i-j;continue;
  }
  out.episodes.push({from:iso(p.a),to:iso(p.b),km:p.km,routeAllowed:true});
 }
 const sameCutoff=Number.isFinite(last)&&last===pulse(raw.coverage_to);
 if(dailyKm!==null&&(!out.inProgress||sameCutoff)&&out.episodes.reduce((n,t)=>n+t.km,0)>dailyKm+.02){
  out.excludedTrips+=out.episodes.length;out.episodes=[];
 }
 // Only normalized transactions already bound to THIS vehicle. Amounts are
 // the recorded purchase subtotals, not inferred consumption or route costs.
 const data=ctx.data||{},sales=new Map();let uncertain=false;
 for(const tx of array(ctx.allTx)){
  const t=pulse(tx?.occurred_at);
  if(!Number.isFinite(t)){if(tx?.day===date||!tx?.day)uncertain=true;continue}
  if(t<start||t>=finish)continue;
  if(!tx.vehicleId||['conflict','unassigned'].includes(tx.vehicleAttribution)){uncertain=true;continue}
  if(String(tx.vehicleId)!==id)continue;
  if(tx.id==null||tx.id===''||!valid(tx.amount_azn)||!valid(tx.liters)||tx.liters<=0||
     !['provider','gps','local'].includes(tx.vehicleAttribution)){uncertain=true;continue}
  const key=String(tx.id);
  const row={id:key,occurredAt:iso(t),station:typeof tx.station==='string'?tx.station:'',amount:tx.amount_azn,liters:tx.liters};
  if(sales.has(key)){
   const old=sales.get(key);
   if(!old||old.occurredAt!==row.occurredAt||old.amount!==row.amount||old.liters!==row.liters||old.station!==row.station){
    uncertain=true;sales.set(key,null)
   }
  }else sales.set(key,row);
 }
 out.receiptRows=[...sales.values()].filter(Boolean).sort((a,b)=>a.occurredAt.localeCompare(b.occurredAt));
 const state=host.AtlasFuel?.reportState?.(data,date,date);
 out.completeFuel=!!(Array.isArray(ctx.allTx)&&Array.isArray(data.refuels)&&state?.incomplete===false&&
   !state.bindingPending&&!uncertain&&F.valid(ctx.today)&&date<ctx.today);
 if(out.receiptRows.length||out.completeFuel){
  out.receiptCount=out.receiptRows.length;
  out.receiptAmount=out.receiptRows.reduce((n,r)=>n+Math.round(r.amount*100),0)/100;
  out.receiptLiters=out.receiptRows.reduce((n,r)=>n+Math.round(r.liters*1000),0)/1000;
 }
 return out;
}
function classTrip(a,b,id,opts,shifts,now){
 const sched=host.AtlasSchedule;
 if(!sched?.windowAt||b-a>DAY*3)return {status:'unknown'};
 // Partition at calendar midnight and every observed rule boundary. Looking
 // only at the two ends would mark a trip 08:59–19:01 entirely "outside".
 const cuts=new Set([a,b]);let next=midnight(day(a))+DAY;
 while(next<b){cuts.add(next);next+=DAY}
 const mins=[...cuts].sort((x,y)=>x-y);
 for(let i=1;i<mins.length;i++)for(const t of [mins[i-1],mins[i]-1]){
  const w=sched.windowAt(t,id,opts)?.window;
  if(w)for(const v of [w.begin,w.finish])if(v>a&&v<b)cuts.add(v);
 }
 const duty=array(shifts).filter(s=>s&&!s.inferred&&String(s.vehicleId)===String(id)).map(s=>{
  const lo=pulse(s.start?.at),hi=s.end?pulse(s.end.at):Number.isFinite(lo)?Math.min(now+1,midnight(day(lo))+DAY):NaN;
  return [lo,hi];
 }).filter(([lo,hi])=>lo<hi&&lo<b&&hi>a);
 for(const bounds of duty)for(const v of bounds)if(v>a&&v<b)cuts.add(v);
 const points=[...cuts].sort((x,y)=>x-y),sides=new Set(),sources=new Set(),phases=new Set();
 for(let i=1;i<points.length;i++){
  const t=points[i-1],w=sched.windowAt(t,id,opts)?.window;
  if(duty.some(([lo,hi])=>lo<=t&&t<hi)){sides.add('inside');continue}
  if(!w){sides.add('unknown');continue}
  sources.add(w.source);sides.add(w.begin<=t&&t<w.finish?'inside':'outside');
  if(t<w.begin||t>=w.finish)phases.add(w.end<w.start?'outside':t<w.begin?'before':'after');
 }
 const source=sources.size===1?[...sources][0]:sources.size?'mixed':null;
 return {status:sides.size===1?[...sides][0]:'crossing',source,phase:phases.size===1?[...phases][0]:'outside',provisional:[...sources].some(s=>s!=='confirmed')};
}
// Crew and live position arrive before the history report. Never interpret a
// missing snapshot/status (first paint) as a completed report with zero trips.
function monthLoadState(data={}){
 const status=data.month_status;
 if(status==='stale'||status==='error')return 'unavailable';
 if(!status||['idle','pending','loading'].includes(status)||data.month_more||data.month_intervals_more)
  return 'loading';
 if(status==='partial'||data.month_intervals_incomplete)return 'partial';
 return status==='ok'&&Number.isFinite(pulse(data.month_synced_at))?'loaded':'loading';
}
function afterHoursSummary(ctx){
 const {from,to}=ctx,result={from,to,rows:[],loadState:monthLoadState(ctx.data)};
 if(ctx.crew?.role!=='owner'||!host.AtlasFinance.valid(from)||!host.AtlasFinance.valid(to)||from>to)return result;
 const schedule=host.AtlasSchedule,opts=schedule?.options?.(ctx)||{rules:ctx.crew.scheduleRules,today:ctx.today};
 const begin=midnight(from),end=midnight(to)+DAY,now=Date.now();
 for(const car of array(ctx.cars).filter(c=>!ctx.carId||String(c.id)===String(ctx.carId))){
  const raw=car.raw||{},routeAllowed=mayOpenRoute(ctx.crew,car),periodDays=(end-begin)/DAY;
  const days=new Set(array(raw.days).filter(d=>d.date>=from&&d.date<=to&&valid(d.distance_km)).map(d=>d.date));
  const coverageStart=pulse(raw.coverage_from),tripAsOf=pulse(raw.trips_as_of);
  const episodes=[],trips=[],seen=new Set(),eligible=[];
  let unclassifiedTrips=0,knownTripCount=0,insideTrips=0,provisional=false,coveredMs=0,conflictTrips=0;
  for(const t of array(raw.trips)){
   const a=pulse(t?.started_at),b=pulse(t?.ended_at);
   if(!(a<b&&a<end&&begin<b))continue;
   const sig=[a,b,t.distance_km].join('/');
   if(seen.has(sig))continue;seen.add(sig);
   trips.push({a,b,km:t.distance_km});
  }
  trips.sort((a,b)=>a.a-b.a||a.b-b.b);
  for(let i=0;i<trips.length;){
   const start=i,p=trips[i++];let through=p.b;
   while(i<trips.length&&trips[i].a<through){through=Math.max(through,trips[i++].b)}
   // Neither conflicting samples nor window-crossing trips can be apportioned
   // evenly. No "daily total minus shift km" shortcut here.
   if(i-start>1||p.a<begin||p.b>end||!valid(p.km)||p.km===0||
      (Number.isFinite(coverageStart)&&p.a<coverageStart)||(Number.isFinite(tripAsOf)&&p.b>tripAsOf)){
    unclassifiedTrips+=i-start;continue;
   }
   if(p.km>220*(p.b-p.a)/3600000+.02){unclassifiedTrips++;conflictTrips++;continue}
   eligible.push(p);
  }
  // Nonoverlapping, whole-day observations above a compatible official daily
  // total are inconsistent. Exclude the affected day instead of picking a winner.
  const daySums=new Map(),bad=new Set(),asOf=pulse(raw.coverage_to);
  for(const p of eligible){
   const key=day(p.a);if(key!==day(p.b-1))continue;
   if(Number.isFinite(asOf)&&p.b>asOf)continue;
   daySums.set(key,(daySums.get(key)||0)+p.km);
  }
  for(const d of array(raw.days))if(valid(d.distance_km)&&daySums.has(d.date)&&
   daySums.get(d.date)>d.distance_km+.02&&(d.date<ctx.today||Number.isFinite(asOf)&&asOf===tripAsOf))bad.add(d.date);
  for(const p of eligible){
   if(bad.has(day(p.a))||bad.has(day(p.b-1))){unclassifiedTrips++;conflictTrips++;continue}
   knownTripCount++;
   const k=classTrip(p.a,p.b,car.id,opts,ctx.crew.shifts,now);
   if(k.status==='inside'){insideTrips++;continue}
   if(k.status!=='outside'){unclassifiedTrips++;continue}
   provisional||=k.provisional;coveredMs+=p.b-p.a;
   episodes.push({from:iso(p.a),to:iso(p.b),km:p.km,source:k.source,phase:k.phase,provisional:k.provisional,routeAllowed:routeAllowed&&day(p.a)===day(p.b-1)});
  }
  const count=episodes.length,km=count?episodes.reduce((s,p)=>s+p.km,0):null;
  const reason=count?'Сумма только показанных поездок. Пробелы и поездки через границу не добавлены.':
   !trips.length&&result.loadState==='loading'?'Загружаем поездки GPS с временем. Суточный пробег не делим по часам.':
   !trips.length&&result.loadState==='unavailable'?'Источник GPS не подтвердил список поездок за эти даты. Отсутствие движения не установлено.':
   !trips.length&&(result.loadState==='partial'||!Array.isArray(raw.trips)||!Number.isFinite(tripAsOf)||tripAsOf<=midnight(to)||Number.isFinite(coverageStart)&&coverageStart>begin)?'Получены не все поездки с временем. Отсутствие движения не установлено.':
   !trips.length?'GPS не вернул поездок с временем для этих дат. Суточный пробег не делим по часам.':
   conflictTrips?'GPS-отчёты расходятся или пробег физически неправдоподобен. Спорные поездки не включены.':
   unclassifiedTrips?'Часть поездок нельзя отнести к графику: нет правила на дату, точного пробега или интервал пересекает границу.':
   'Все полученные поездки с пробегом относятся к рабочему времени. Полнота GPS не доказана.';
  function sumPhase(phase){const list=episodes.filter(e=>e.phase===phase);return list.length?list.reduce((n,e)=>n+e.km,0):null}
  result.rows.push({id:String(car.id),plate:car.plate,model:car.model,km,observedTrips:count,knownTripCount,insideTrips,unclassifiedTrips,
   provisional,conflictTrips,routeAllowed,periodDays,gpsDays:days.size,observedIntervalMs:coveredMs,
   beforeKm:sumPhase('before'),afterKm:sumPhase('after'),otherOutsideKm:sumPhase('outside'),episodes:episodes.reverse(),reason,
   coverageFrom:Number.isFinite(coverageStart)?iso(coverageStart):null,tripsAsOf:Number.isFinite(tripAsOf)?iso(tripAsOf):null});
 }
 return result;
}
function afterHoursHTML(ctx,vehicle){
 const result=afterHoursSummary(ctx);
 const rows=result.rows.filter(r=>vehicle==null||r.id===String(vehicle));
 if(!rows.length)return '';
 return '<div class="aj-outside"><h3>Поездки вне рабочего времени</h3><p>'+esc(range(result.from,result.to))+' · Баку · GPS. Фактическая смена учитывается даже за пределами графика.</p>'+rows.map(r=>{
  const s=r.episodes.map(e=>{
   const a=pulse(e.from),b=pulse(e.to),multi=day(a)!==day(b);
   const stamp=short(day(a))+' '+localClock(a)+' → '+(multi?short(day(b))+' ':'')+localClock(b);
   return '<li><span>'+esc(stamp)+'</span><small>'+(e.phase==='after'?'После окончания':e.phase==='before'?'До начала':'Вне окна')+'</small><b>'+esc(distance(e.km))+'</b>'+
    (e.provisional?'<small>Расчётный график</small>':'')+
    (e.routeAllowed?'<button class="db-link" data-journey="episode" data-id="'+esc(r.id)+'" data-start="'+esc(e.from)+'" data-end="'+esc(e.to)+'">Участок на карте</button>':
    '<small>'+(r.routeAllowed?'Переход через полночь · только сводка':'Только сводка · маршрут вне смены не открывается')+'</small>')+'</li>';
  }).join('');
  return '<div class="aj-vehicle"><div><strong>'+esc([r.model,r.plate].filter(Boolean).join(' · '))+'</strong><b>'+esc(r.km===null?'Не определено':distance(r.km))+'</b></div>'+
   '<p>'+esc(r.reason)+'</p>'+(r.km!==null?'<div class="aj-phase-strip">'+[
   ['До начала',r.beforeKm],['После окончания',r.afterKm],...(r.otherOutsideKm===null?[]:[['Вне окна',r.otherOutsideKm]]),
   ['В движении',clock(r.observedIntervalMs/1000)]
   ].map(([k,v])=>'<div><small>'+k+'</small><b>'+(v===null?'Не подтверждено':esc(typeof v==='number'?distance(v):v))+'</b></div>').join('')+'</div>':'')+'<p>Поездок вне рабочего времени: '+(r.km===null?'не подтверждено':r.observedTrips)+
   (r.unclassifiedTrips?' · Без распределения: '+r.unclassifiedTrips:'')+ (r.conflictTrips?' · Требует сверки пробега: '+r.conflictTrips:'')+' · Суточные итоги GPS: '+r.gpsDays+' из '+r.periodDays+' дн.'+
   (r.provisional?' · По расчётному графику, не вывод о нарушении.':'')+'</p>'+
   (s?'<details><summary>Время и пробег каждой поездки</summary><ul>'+s+'</ul></details>':'')+'</div>';
 }).join('')+'</div>';
}
function html(ctx){
 const result=summary(ctx);
 if(!result)return '';
 const {car,all,from,to,days,count,scoped,snapshotTo,km,engine,idle}=result;
 const peak=Math.max(1,...days.map(d=>valid(d.km)?d.km:0));
 const stale=ctx.data.month_status==='stale'||snapshotTo<ctx.today;
 const loading=monthLoadState(ctx.data)==='loading';
 const title=stale?'Сохранённый отчёт':loading?'Загружаем дни…':
  ctx.data.month_status==='error'?'Не удалось обновить отчёт':
  ctx.data.month_status==='partial'?'Данные получены частично':
  to===ctx.today?'Сегодняшний день ещё идёт':'';
 const tabs=all.length>1?'<div role="group" aria-label="Автомобиль в отчёте GPS" class="aj-tabs">'+all.map(c=>'<button data-journey="car" data-id="'+esc(c.id)+'" aria-pressed="'+(car===c)+'">'+esc(c.plate)+'</button>').join('')+'</div>':'';
 const cards=[['Пробег',km,distance],['Моточасы',engine,clock],['Холостой ход',idle,clock]];
 const blocks=cards.map(([label,series,format])=>'<div><span>'+label+'</span><b>'+esc(format(series.value))+'</b>'+(series.count<count?'<small>'+series.count+' из '+count+' дн.</small>':'')+'</div>').join('');
 const bars=days.map(({km,date,engine,idle},i)=>{
  const text=short(date)+' · '+(valid(km)?distance(km):'пробег не получен')+
   (valid(engine)?'\nМоточасы: '+clock(engine):'')+(valid(idle)?'\nХолостой ход: '+clock(idle):'');
  return '<button data-journey="day" data-date="'+date+'" aria-label="Маршрут за '+text+'" data-label="'+text+'" class="'+(valid(km)?km?'measured':'parked':'gap')+'" style="--pct:'+Math.max(3,valid(km)?100*km/peak:3)+'%;--lag:'+i*12+'ms"><i></i></button>'
 }).join('');
 const chart='<div class="aj-bars" style="--aj-day-count:'+Math.max(1,days.length)+'" role="group" aria-label="Пробег по дням. Откройте дату для просмотра маршрута">'+bars+'</div><div class="aj-scale">'+[...new Set([days[0]?.date,days[Math.floor((days.length-1)/2)]?.date,days.at(-1)?.date].filter(Boolean))].map(d=>'<span>'+short(d)+'</span>').join('')+'</div>';
 const empty=!km.count&&!engine.count&&!idle.count;
 const note=loading?'Запрашиваем доступные итоги GPS…':'В выбранных датах нет полученных итогов GPS. Это не 0 км.';
 return '<section class="a-panel aj-panel" aria-label="Отчёт GPS"><div class="aj-head"><div><h2>'+(scoped?'GPS · '+esc(range(from,to)):'GPS за 30 дней')+'</h2><p>'+range(from,to)+(all.length===1?' · '+esc(car.plate):'')+'</p></div>'+tabs+'</div>'+
 (empty?'<div class="aj-empty"><span>'+note+'</span>'+(loading?'':'<button class="db-link" data-journey="retry">Повторить</button>')+'</div>':
 '<div class="aj-body"><div class="aj-numbers">'+blocks+'</div><div class="aj-plot">'+chart+'</div></div>')+
 afterHoursHTML(ctx,car.id)+'<div class="aj-foot">'+(!empty?'<span>'+title+'</span>':'')+'<div><button class="db-link" data-journey="month">'+ctx.icon('map',16)+' По дням</button><button class="db-link" data-journey="report">В смене и вне смены '+ctx.icon('chevron-right',16)+'</button></div></div></section>'
}
function refresh(root,ctx){
 const el=root?.querySelector('.aj-panel');
 if(!el)return false;
 const active=el.contains(document.activeElement)?document.activeElement.dataset:null;
 el.outerHTML=html(ctx);
 if(active){
  const next=Array.from(root.querySelectorAll('[data-journey]')).find(b=>b.dataset.journey===active.journey&&b.dataset.date===active.date&&b.dataset.id===active.id);
  next?.focus({preventScroll:true})
 }
 return true
}
function open(root,ctx,b){
 const {journey,date,id}=b.dataset;
 if(journey==='episode'){
  const r=afterHoursSummary(ctx).rows.find(v=>v.id===id),e=r?.episodes.find(t=>t.from===b.dataset.start&&t.to===b.dataset.end&&t.routeAllowed);
  if(e)return ctx.go('map',{vehicle:r.id,car:r.id,date:day(e.from),at:e.from,until:e.to,origin:'outside-trip'});
  return;
 }
 if(journey==='car'){ctx.journeyCar=id;refresh(root,ctx);return}
 if(journey==='retry'){
  b.disabled=true;b.textContent='Запрашиваем…';
  Promise.resolve(host.dewallaRefresh('month')).finally(()=>{if(b.isConnected)refresh(root,ctx)});
  return
 }
 const data=summary(ctx);if(!data)return;
 const {car,from,to}=data;
 if(journey==='report')return ctx.go('reports',{car:car.id,from,to,report:'gps'});
 return ctx.go('map',{vehicle:car.id,car:car.id,...(journey==='day'?{date}:{panel:'month'})})
}
host.AtlasJourney={html,refresh,open,summary,mileageEvidence,dayEvidence,afterHoursSummary,afterHoursHTML,mayOpenRoute,monthLoadState}
})(window);
