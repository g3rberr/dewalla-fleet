;((host)=>{
'use strict';
const DAY=86400000, ZONE=14400000;
const fields={km:'distance_km',engine:'engine_seconds',idle:'idle_seconds'};
const names={normal:'Норма',attention:'Внимание',high:'Высокое',critical:'Критично',unknown:'Нужна проверка'};
const valid=n=>Number.isFinite(n)&&n>=0;
const round=n=>Math.round(n*1e9)/1e9;
const blank=()=>({km:null,engine:null,idle:null});
const list=v=>Array.isArray(v)?v:[];
function grade(odoKm,gpsKm,coverage) {
  const unknown=label=>({level:'unknown',label,pct:null,delta:null});
  if(!valid(odoKm))return unknown('Нет показаний одометра');
  if(!valid(gpsKm))return unknown('Нет пробега GPS');
  if(!valid(coverage)||coverage>100||coverage<90)return unknown('Проверить покрытие GPS');
  const suffix=coverage<100?' · оценка':'';
  const delta=round(odoKm-gpsKm);
  if(gpsKm===0)return {level:odoKm===0?'normal':'unknown',label:(odoKm===0?'Без движения':'GPS 0 км · проверить')+suffix,pct:null,delta};
  const pct=round(Math.abs(odoKm-gpsKm)/gpsKm*100);
  if(!valid(pct)||!Number.isFinite(delta))return unknown(names.unknown);
  const level=pct<=3?'normal':pct<=5?'attention':pct<=7?'high':'critical';
  return {level,label:names[level]+suffix,pct,delta};
}
function stamp(t){
  if(Number.isFinite(t))return t;
  if(typeof t!=='string'||!/^\d{4}-\d\d-\d\d[T ]/.test(t))return NaN;
  return Date.parse(/(?:Z|[-+]\d\d:?\d\d)$/i.test(t)?t:t+'+04:00');
}
function windowsFor(shifts,id,from,to){
  const spans=[];
  for(const s of list(shifts)){
    if(String(s?.vehicleId)!==String(id))continue;
    const a=stamp(s.start?.at), b=s.end?stamp(s.end.at):Date.now();
    if(a<b&&a<to&&b>from)spans.push({a:Math.max(a,from),b:Math.min(b,to),original:a===Math.max(a,from)&&b<=to&&s.end?s:null});
  }
  spans.sort((x,y)=>x.a-y.a);
  const merged=[];
  for(const s of spans){
    const prev=merged.at(-1);
    if(prev&&prev.b>=s.a){prev.b=Math.max(prev.b,s.b);prev.original=null}
    else merged.push(s);
  }
  return merged;
}
function where(windows,a,b){
  for(const w of windows){
    if(w.a>=b)break;
    if(w.b<=a)continue;
    return a>=w.a&&b<=w.b?'inside':null;
  }
  return 'outside';
}
const rad=Math.PI/180;
function distance(p,q,seconds){
  for(const t of [p,q])if(!Number.isFinite(t.latitude)||!Number.isFinite(t.longitude)||
    Math.abs(t.latitude)>90||Math.abs(t.longitude)>180||(!t.latitude&&!t.longitude))return null;
  if(!valid(p.speed_kmh)||!valid(q.speed_kmh)||Math.min(p.speed_kmh,q.speed_kmh)<=2||Math.max(p.speed_kmh,q.speed_kmh)>220)return null;
  const h=Math.sin((p.latitude-q.latitude)*rad/2)**2+
    Math.cos(p.latitude*rad)*Math.cos(q.latitude*rad)*Math.sin((p.longitude-q.longitude)*rad/2)**2;
  const d=12742*Math.asin(Math.sqrt(Math.min(1,h)));
  return d<=220*seconds/3600+.012?d:null;
}
function trackIntervals(track,from,to,windows){
  const data=[];
  for(const p of list(track)){
    const t=stamp(p?.recorded_at);
    if(t>=from&&t<=to)data.push({t,p});
  }
  data.sort((a,b)=>a.t-b.t);
  const spans=[];
  for(let i=1;i<data.length;i++){
    const {t:a,p}=data[i-1],{t:b,p:q}=data[i];
    const dt=(b-a)/1000,side=where(windows,a,b);
    if(!side||dt<=0||dt>300||q.gap_before||data[i-2]?.t===a||data[i+1]?.t===b)continue;
    // Ignition alone does not confirm a running engine. Never convert key-on
    // duration into motohours or idle time without a positive engine signal.
    const running=v=>v.engine_running===true||valid(v.rpm)&&v.rpm>0;
    const engine=running(p)&&running(q)?dt:null;
    const idle=engine&&valid(p.speed_kmh)&&valid(q.speed_kmh)&&Math.max(p.speed_kmh,q.speed_kmh)<=2?dt:null;
    spans.push({a,b,side,km:distance(p,q,dt),engine,idle,estimated:true});
  }
  return spans;
}
function reportIntervals(day,from,to,windows){
  const spans=[],seen=new Set();
  for(const row of [...list(day.trips),...list(day.intervals)]){
    const a=stamp(row?.started_at),b=stamp(row?.ended_at);
    if(!(a>=from&&b>a&&b<=to))continue;
    const side=where(windows,a,b);
    if(!side)continue; // a trip crossing a boundary needs timed fixes
    const dt=(b-a)/1000;
    const km=valid(row.distance_km)?row.distance_km:null;
    const engine=valid(row.engine_seconds)&&row.engine_seconds<=dt?row.engine_seconds:null;
    const idle=valid(row.idle_seconds)&&row.idle_seconds<=(engine??dt)?row.idle_seconds:null;
    const signature=[a,b,km,engine,idle].join('/');
    if(!seen.has(signature))spans.push({a,b,side,km,engine,idle});
    seen.add(signature);
  }
  return spans.sort((x,y)=>x.a-y.a);
}
// Fully contained provider intervals take precedence. Drop clusters of
// ambiguous overlaps and use reliable timed fixes only in uncovered spans.
function combine(trips,segments,key){
  const intervals=trips.filter(t=>valid(t[key]));
  const clean=[];
  for(let i=0;i<intervals.length;){
    const first=intervals[i];
    let j=i+1,end=first.b;
    while(j<intervals.length&&intervals[j].a<end){end=Math.max(end,intervals[j].b);j++}
    if(j===i+1)clean.push(first);
    i=j;
  }
  const combined=clean.slice();
  let ix=0;
  for(const f of segments){
    if(!valid(f[key]))continue;
    while(ix<clean.length&&clean[ix].b<=f.a)ix++;
    if(ix===clean.length||clean[ix].a>=f.b)combined.push(f);
  }
  return combined;
}
// A provider query may use one range for adjacent shifts or several
// touching slices. Reconcile only an exact cover of today's shift union.
// At most one second of endpoint variation is tolerated for API rounding.
function official(rows,windows) {
  if(!Array.isArray(rows)||!rows.length)return null;
  const pieces=[],seen=new Set();
  for(const row of rows){
    const a=stamp(row?.started_at),b=stamp(row?.ended_at);
    if(!(a<b))return null;
    const mark=[a,b,...Object.values(fields).map(f=>row[f])].join('/');
    if(!seen.has(mark))pieces.push({a,b,row});
    seen.add(mark);
  }
  pieces.sort((x,y)=>x.a-y.a);
  let index=0;
  for(const w of windows){
    let cursor=w.a;
    do{
      const p=pieces[index++];
      if(!p||Math.abs(cursor-p.a)>1000||p.b<=cursor||p.b>w.b+1000)return null;
      cursor=p.b;
    }while(cursor<w.b-1000);
  }
  return index===pieces.length?pieces:null;
}
function confirmed(parts,key){
  if(!parts)return null;
  let value=0;
  for(const {a,b,row} of parts){
    const n=row[fields[key]];
    if(!valid(n)||key!=='km'&&n>(b-a)/1000+1)return null;
    if(key==='idle'&&valid(row.engine_seconds)&&n>row.engine_seconds+1)return null;
    value+=n;
  }
  return round(value);
}
// Inputs are one /api/month day with optional trips, track and coverage_to
// from that same vehicle. Output retains provider units (km and seconds).
// Null means unobserved, distinct from a measured zero. Never apportion
// a day's totals by duty duration, nor treat unobserved time as personal.
function split(dayRow,shifts,vehicleId) {
  const day=dayRow||{};
  const total=blank(), inside=blank(),outside=blank(),unassigned=blank();
  const result={total,inside,outside,unassigned,estimated:false};
  for(const [k,f] of Object.entries(fields)){
    const n=day[f];
    if(valid(n)&&(k==='km'||n<=86401))total[k]=unassigned[k]=n;
  }
  if(vehicleId==null||vehicleId===''||!/^\d{4}-\d\d-\d\d$/.test(day.date))return result;
  const from=Date.parse(day.date)-ZONE, until=stamp(day.coverage_to);
  if(!Number.isFinite(from)||new Date(from+ZONE).toISOString().slice(0,10)!==day.date)return result;
  const to=Math.min(from+DAY,Number.isFinite(until)?until:Infinity);
  if(to<=from)return result;
  const windows=windowsFor(shifts,vehicleId,from,to);
  if(!windows.length)return result;
  const whole=windows.length===1&&windows[0].a===from&&windows[0].b===to;
  const verified=official(day.shift_intervals,windows);
  let trips,fixes;
  for(const k in fields){
    if(total[k]===null)continue;
    if(total[k]===0){inside[k]=outside[k]=0;continue}
    const direct=confirmed(verified,k);
    if(direct!==null){
      if(round(direct-total[k])<=(k==='km'?.02:1)){
        inside[k]=Math.min(total[k],direct);
        outside[k]=round(total[k]-inside[k]);
        unassigned[k]=0;
      }
      continue;
    }
    if(whole){inside[k]=total[k];outside[k]=unassigned[k]=0;continue}
    trips??=reportIntervals(day,from,to,windows);
    fixes??=trackIntervals(day.track,from,to,windows);
    const known=combine(trips,fixes,k);
    if(k==='km')for(const w of windows){
      const s=w.original;
      if(s&&valid(s.gpsKm)&&s.gpsCoverage>=90&&s.gpsCoverage<=100&&
        !known.some(x=>x.a<w.b&&x.b>w.a))known.push({...w,side:'inside',km:s.gpsKm,estimated:true});
    }
    let a=0,b=0;
    for(const x of known)if(x.side==='inside')a+=x[k];else b+=x[k];
    if(round(a+b)>total[k])continue; // inconsistent sources: keep the full amount unallocated
    const rest=round(total[k]-a-b);
    inside[k]=a>0||rest===0?round(a):null;
    outside[k]=b>0||rest===0?round(b):null;
    unassigned[k]=rest;
    if(known.some(x=>x.estimated&&x[k]>0))result.estimated=true;
  }
  return result;
}
// Indicates a match only. The ledger decision remains under owner control.
function photoMatch(s){
 return !!(s?.status==='pending'&&!s.note&&!s.start?.note&&
  [s.start,s.end].every(p=>p?.photo&&p.scan?.automatic===true&&p.km===p.scan.km)&&
  grade(s.end.km-s.start.km,s.gpsKm,s.gpsCoverage).level==='normal');
}
host.AtlasMetrics=Object.freeze({grade,split,photoMatch});
if(typeof module!=='undefined'&&module.exports)module.exports=host.AtlasMetrics;
})(typeof window==='undefined'?globalThis:window);
