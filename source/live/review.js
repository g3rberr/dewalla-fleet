;((host)=>{
'use strict';

// Calculations for the selected vehicle and time window. Sample indices always
// refer to the caller's track, even when a timestamp or coordinate is unusable.
const MAX_GAP=300000, STALE=600000, MATCH=180000, DAY=86400000, UTC4=14400000;
const rad=Math.PI/180, iso=t=>new Date(t).toISOString();
const text=v=>typeof v==='string'?v.replace(/[<>\u0000-\u001f]/g,' ').replace(/\s+/gu,' ').trim().slice(0,160):'';
const list=v=>Array.isArray(v)?v:[];
function number(v,min=0,max=Infinity){
  const n=typeof v==='string' && v.length<32 && /^-?\d+(?:[.,]\d+)?$/.test(v.trim())
    ? Number(v.trim().replace(',','.')):v;
  return Number.isFinite(n)&&n>=min&&n<=max?n:null;
}
function instant(value){
  if(typeof value!=='string'||value.length>40)return null;
  const m=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-](\d{2}):?(\d{2}))$/.exec(value);
  if(!m||+m[1]<1000||+m[2]<1||+m[2]>12||+m[3]<1||+m[3]>new Date(Date.UTC(+m[1],+m[2],0)).getUTCDate()||
     +m[4]>23||+m[5]>59||+m[6]>59||+m[7]>14||+m[8]>59||(+m[7]===14&&+m[8]!==0))return null;
  const t=Date.parse(value);
  return Number.isFinite(t)?t:null;
}
function coords(row){
  const lat=number(row?.latitude,-90,90),lon=number(row?.longitude,-180,180);
  return lat===null||lon===null||(!lat&&!lon)?null:{lat,lon};
}
function distance(a,b){
  const x=Math.sin((b.lon-a.lon)*rad/2),y=Math.sin((b.lat-a.lat)*rad/2);
  const h=y*y+Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*x*x;
  return 12742017.6*Math.asin(Math.sqrt(Math.min(1,Math.max(0,h))));
}
function point(p,index){
  const at=instant(p?.recorded_at),where=coords(p);
  if(at===null||!where)return null;
  return {...where,at,index,speed:number(p.speed_kmh,0,220),mv:number(p.voltage_mv,0,100000),
    ignition:typeof p.ignition==='boolean'?p.ignition:null,
    gps:p.lbs_corrected!==true&&number(p.satellites)!==0};
}
const event=(p,kind,title,detail,extra={})=>({index:p.index,at:iso(p.at),kind,title,detail,...extra});
const decimal=value=>String(Math.round(value*100)/100).replace('.',',');
const elapsed=seconds=>seconds>=3600?Math.floor(seconds/3600)+' ч '+Math.floor(seconds%3600/60)+' мин':
  seconds>=60?Math.floor(seconds/60)+' мин':decimal(seconds)+' с';
const key=v=>typeof v==='string'||Number.isSafeInteger(v)?String(v).trim():'';
function plate(v){
  const m=/^(\d{2})[ -]?([A-Z]{2})[ -]?(\d{3})$/.exec(key(v).toUpperCase());
  return m?m.slice(1).join(''):'';
}
function belongs(sale,car){
  // Never infer identity from the last four digits, the station, or proximity.
  const id=key(sale?.vehicle_id), raw=key(sale?.vehicle_plate);
  if(!id&&!raw)return false;
  if(id&&id!==key(car?.id))return false;
  return !raw||!!plate(raw)&&plate(raw)===plate(car?.plate_number);
}
function nearest(samples,t){
  let lo=0,hi=samples.length;
  while(lo<hi){
    const i=(lo+hi)>>1;
    if(samples[i].at<t)lo=i+1;else hi=i;
  }
  const left=samples[lo-1],right=samples[lo];
  const delta=Math.min(left?t-left.at:Infinity,right?right.at-t:Infinity);
  if(delta>MATCH)return null;
  // Conflicting fixes equally near in time are not evidence of either location.
  let found=null;
  for(let i=lo-1;i>=0&&t-samples[i].at===delta;i--){
    const sample=samples[i];
    if(found&&(found.lat!==sample.lat||found.lon!==sample.lon))return null;
    found=sample;
  }
  for(let i=lo;i<samples.length&&samples[i].at-t===delta;i++){
    const sample=samples[i];
    if(found&&(found.lat!==sample.lat||found.lon!==sample.lon))return null;
    found=sample;
  }
  return found;
}
function reconcile(refuels,car,zones,points,limit){
  if(!Array.isArray(refuels)||!refuels.length)return [];
  const samples=points.filter(p=>p?.gps).sort((a,b)=>a.at-b.at),stations=new Map();
  for(const z of zones){
    if(z.kind!=='station'||!z.station)continue;
    stations.set(z.station,stations.has(z.station)?null:z);
  }
  const rows=[],seen=new Set();
  for(const sale of list(refuels)){
    if(!belongs(sale,car))continue;
    const at=instant(sale.occurred_at),id=key(sale.id);
    if(at===null||id&&seen.has(id))continue;
    if(id)seen.add(id);
    const name=key(sale.station),fix=nearest(samples,at);
    const exact=coords(sale),zone=exact?null:stations.get(name);
    let status='unknown',title='Заправка без сверки',reason;
    if(!limit)reason='Задайте допустимое расстояние до АЗС.';
    else if(!exact&&!zone)reason=zone===null?'Несколько АЗС с таким названием.':'Нет координат или точного совпадения с зоной АЗС.';
    else if(!fix)reason='Нет однозначной точки GPS в пределах 3 мин от операции.';
    else {
      // A point anywhere inside a known station zone is on site. Beyond the
      // boundary, apply the same configurable tolerance as for a point station.
      const metres=Math.max(0,distance(fix,exact||zone)-(zone?.radius||0));
      status=metres>limit?'far':'near';
      title=status==='far'?'Проверить расстояние до АЗС':'Заправка рядом с АЗС';
      reason=Math.round(metres)+' м до '+(zone?'зоны АЗС':'АЗС')+' · порог '+decimal(limit)+
        ' м · разница во времени '+elapsed(Math.abs(at-fix.at)/1000)+'.';
    }
    const detail=(text(name)?text(name)+' · ':'')+reason;
    rows.push(event({index:fix?.index??null,at},'refuel',title,detail,{
      amountAzn:number(sale.amount_azn),liters:number(sale.liters),status,...(zone?{zoneId:zone.id}:{})
    }));
  }
  return rows;
}
function timeOfDay(value){
  const m=typeof value==='string'&&/^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  return m?(+m[1]*60 + +m[2])*60000:null;
}
// Split at schedule boundaries in Baku including shifts spanning midnight.
function outside(a,b,start,end,add){
  const day=Math.floor((a+UTC4)/DAY)*DAY-UTC4;
  const edges=[day+start,day+end,day+DAY+start,day+DAY+end]
    .filter(t=>t>a&&t<b).sort((x,y)=>x-y);
  for(const to of [...edges,b]){
    const clock=(a+UTC4)%DAY;
    const inside=start<end?clock>=start&&clock<end:clock>=start||clock<end;
    if(!inside)add(a,to);
    a=to;
  }
}

function analyze({track,car,zones,refuels,rules,live}={}){
  const source=Array.isArray(track)&&track.length<=7200?track:[];
  const raw=Array.from(source,point),visits=[],alerts=[],ignitions=[];
  // An out-of-order interval could otherwise count the same minutes twice.
  // Keep the unmodified fixes for detecting ambiguous refuel matches.
  let latest=-Infinity;
  const points=raw.map(p=>{
    if(!p||p.at<=latest)return null;
    latest=p.at;
    return p;
  });
  const cfg=rules||{},speed=number(cfg.speedKmh),volts=number(cfg.lowVolts);
  const workStart=timeOfDay(cfg.workStart),workEnd=timeOfDay(cfg.workEnd);
  const schedule=workStart!==null&&workEnd!==null&&workStart!==workEnd;
  const areas=[];
  for(const z of list(zones)){
    const pos=coords(z),radius=number(z?.radiusM);
    if(pos&&radius)areas.push({...pos,id:key(z.id),kind:z.kind,radius,
      name:text(z.name)||'Геозона',station:key(z.station)||key(z.name)});
  }

  // Reuse the player classifier. The fallback covers direct, standalone
  // loading too and requires explicit speed readings for parked intervals.
  const kinds=[];
  // Interpolation belongs only to the route display. Rules, visits, costs
  // and evidence for a refuelling check use the original observations.
  for(const part of host.fleetTrip?.analyze(source,{estimate:false}).parts||[])
    for(let i=part.from+1;i<=part.to;i++)kinds[i]=part.kind;
  let idleMs=null;
  const runs={idle:[],stop:[],afterHours:[]};
  function extend(kind,index,start,end){
    const group=runs[kind],last=group.at(-1);
    if(last&&last.end===start&&last.lastIndex===index-1){
      last.end=end;
      last.lastIndex=index;
    }else group.push({at:start,end,index,lastIndex:index});
  }
  for(let i=1;i<points.length;i++){
    const a=points[i-1],b=points[i];
    if(!a||!b||source[i]?.gap_before)continue;
    const dt=b.at-a.at;
    if(dt>MAX_GAP){
      alerts.push(event(b,'gap','Перерыв в данных GPS','Между точками '+elapsed(dt/1000)+'.',{durationSec:dt/1000}));
      continue;
    }
    if(dt<=0)continue;
    const metres=distance(a,b);
    if(metres>220*dt/3600+12)continue;
    b.connected=true;
    const mode=kinds[i]||(a.speed!==null&&b.speed!==null&&Math.max(a.speed,b.speed)<=2&&metres<=35?'stop':
      a.speed>2&&b.speed>2?'move':'gap');
    if(a.ignition!==null&&b.ignition!==null){
      if(a.ignition!==b.ignition)ignitions.push(event(b,'ignition',
        b.ignition?'Зажигание включено':'Зажигание выключено','Изменение сигнала датчика.',{ignition:b.ignition}));
      if(mode==='move'||mode==='stop'&&a.ignition===b.ignition){
        idleMs??=0;
        if(mode==='stop'){
          if(b.ignition)idleMs+=dt;
          extend(b.ignition?'idle':'stop',i-1,a.at,b.at);
        }
      }
    }
    if(mode==='move'&&schedule)
      outside(a.at,b.at,workStart,workEnd,(from,to)=>extend('afterHours',i-1,from,to));
  }

  for(const [kind,title,threshold,detail] of [
    ['idle','Простой с зажиганием',number(cfg.idleMin),'Зажигание включено'],
    ['stop','Долгая стоянка',number(cfg.stopMin),'Зажигание выключено'],
    ['afterHours','Движение вне графика',schedule?0:null,'График по Баку '+cfg.workStart+'–'+cfg.workEnd]
  ]){
    if(!threshold&&kind!=='afterHours')continue;
    for(const run of runs[kind]){
      const seconds=(run.end-run.at)/1000;
      if(seconds>=threshold*60)alerts.push(event(run,kind,title,detail+' · '+elapsed(seconds)+'.',{durationSec:seconds}));
    }
  }

  // Merge consecutive readings of the same condition into one UI entry.
  function series(match,emit){
    let start=null,last=null;
    for(const p of points){
      const inRun=p&&match(p);
      if(start&&(!inRun||!p.connected)){emit(start,last);start=null;}
      if(inRun){start??=p;last=p;}
    }
    if(start)emit(start,last);
  }
  for(const zone of areas){
    series(p=>p.gps&&distance(zone,p)<=zone.radius,(a,b)=>{
      const seconds=(b.at-a.at)/1000;
      visits.push(event(a,'visit',zone.name,seconds>0?'Между отметками в зоне '+elapsed(seconds)+'.':
        'Одна отметка в зоне. Длительность неизвестна.',{zoneId:zone.id,durationSec:seconds||null}));
    });
  }
  function limitEvents(kind,title,rule,read,violates,extreme,unit){
    if(!rule)return;
    series(p=>read(p)!==null&&violates(read(p),rule),(a,b)=>{
      let peak=read(a);
      for(let i=a.index+1;i<=b.index;i++)peak=extreme(peak,read(points[i]));
      alerts.push(event(a,kind,title,decimal(peak)+' '+unit+' · порог '+decimal(rule)+' '+unit+'.',
        {durationSec:(b.at-a.at)/1000}));
    });
  }
  limitEvents('speed','Выше лимита скорости',speed,p=>p.speed,(v,n)=>v>n,Math.max,'км/ч');
  limitEvents('voltage','Низкое напряжение',volts,p=>p.mv===null?null:p.mv/1000,(v,n)=>v<n,Math.min,'В');
  const current=point(car?.position,null),last=points.at(-1);
  const same=last&&current&&last.at===current.at&&last.lat===current.lat&&last.lon===current.lon;
  if(current&&(live??same)){
    const age=Math.floor((Date.now()-current.at)/1000);
    if(age>STALE/1000)alerts.push(event(same?last:current,'stale','Нет свежих данных GPS',
      'С последней точки прошло '+elapsed(age)+'.',{durationSec:age}));
  }
  const refills=reconcile(refuels,car,areas,raw,number(cfg.refuelM));
  for(const refill of refills)if(refill.status==='far')alerts.push({...refill});
  const idleSec=idleMs===null?null:idleMs/1000;
  const lph=number(cfg.idleLph),price=number(cfg.priceAzn);
  const costKnown=idleSec!==null&&lph>0&&price>0;
  const chronological=(a,b)=>a.at<b.at?-1:a.at>b.at?1:0;
  return {visits:visits.sort(chronological),alerts:alerts.sort(chronological),
    refills:refills.sort(chronological),ignitions:ignitions.sort(chronological),idleSec,
    idleLiters:costKnown?Math.round(idleSec*lph/3.6)/1000:null,
    idleAmount:costKnown?Math.round(idleSec*lph*price/36)/100:null};
}
host.fleetReview=Object.freeze({analyze});
})(typeof window==='undefined'?globalThis:window);
