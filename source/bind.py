"""Feed trusted, same-origin snapshots into this pinned Flutter web build.

The compiler elided the admin API in this particular build. Keep the existing
widgets, sort/filter code and Baku-period math. Only the data source changes.
Checks on anchors deliberately fail before publishing an incompatible build.
"""


# Runs in the Dart program closure, so the real app's typed list, JSON decoder,
# date and model constructors are available. No credentials or fetch here.
_BRIDGE = r'''
const dewallaLive = (() => {
  // The host predeclares this key before starting Flutter, even if offline or
  // fetching failed. The standalone presentation deliberately omits it.
  const active = Object.prototype.hasOwnProperty.call(window,'dewallaSnapshot') ||
    !(window.dewallaDemo===true || typeof window.offlineOcr==='function');
  const current = () => window.dewallaSnapshot || {};
  const rows = value => Array.isArray(value) ? value.filter(x => x && typeof x==='object') : [];
  const str = value => (typeof value==='string' || typeof value==='number') ? String(value).trim() : '';
  const num = value => {
    const s = str(value).replace(',','.');
    return s && Number.isFinite(Number(s)) ? Number(s) : null;
  };
  const mask = value => str(value).replace(/\D/g,'').match(/\d{4}$/)?.[0] || null;
  const plateKey = value => str(value).toUpperCase().replace(/[\s‐‑–—-]+/g,'');
  const cardID = value => A.b5d(str(value));
  const dartMap = value => B.e2.CB(JSON.stringify(value), null);
  const two = n => String(n).padStart(2,'0');
  // ISO timestamps without an offset are Baku wall time, never browser time.
  function iso(value) {
    let v=str(value).replace(' ','T');
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(v)) return null;
    if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(v)) v+='+04:00';
    const ms=Date.parse(v);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  const date = value => A.aT9(iso(value));
  function gpsName() {
    return current().gps_status==='imported' ? 'Импорт GPS' : 'baku.gps.az';
  }
  function fuelName() {
    return current().fuel_status==='imported' ? 'LUKOIL · импорт' : 'LUKOIL';
  }
  function location(v) {
    const pos=v.position || {};
    const lat=num(pos.latitude), lon=num(pos.longitude);
    if (lat===null || lon===null || Math.abs(lat)>90 || Math.abs(lon)>180 || (lat===0 && lon===0)) return null;
    const at=iso(pos.recorded_at);
    const age=at ? Date.now()-Date.parse(at) : Infinity;
    const fresh=pos.is_fresh!==false && age>=-120000 && age<=600000 && current().gps_status!=='error';
    const speed=num(pos.speed_kmh);
    return {lat,lon,at,speed,fresh};
  }
  function gpsText(pos) {
    if (!pos) return 'Нет координат';
    const d=date(pos.at);
    const when=d ? two(A.bZ(d))+'.'+two(A.bx(d))+' · '+two(A.cm(d))+':'+two(A.cM(d))+':'+two(new Date(pos.at).getUTCSeconds()) : 'Время неизвестно';
    return when+(pos.speed===null ? '' : ' · '+A.aB(pos.speed,0)+' км/ч');
  }
  // Daily totals are provider data, independent of the sampled one-hour track.
  const dayMs = 86400000;
  const dayKey = dt => Date.UTC(A.aU(dt),A.bx(dt)-1,A.bZ(dt));
  function nonnegative(value) {
    const n=num(value);
    return n!==null && n>=0 ? n : null;
  }
  function history(car,vehicle) {
    const days=new Map(), reports=new Map();
    const from=iso(vehicle.coverage_from),to=iso(vehicle.coverage_to);
    // Compare Baku wall-clock dates to the server's UTC coverage. Today is
    // an as-of total. A partially covered day in the past is never complete.
    const first=from ? Date.parse(from)+14400000 : -Infinity;
    const last=to ? Date.parse(to)+14400000 : Infinity;
    const today=Math.floor((Date.now()+14400000)/dayMs)*dayMs;
    for (const row of rows(vehicle.days)) {
      const value=str(row.date);
      if (!/^\d{4}-\d\d-\d\d$/.test(value)) continue;
      const day=Date.parse(value+'T00:00:00Z');
      if (!Number.isFinite(day) || new Date(day).toISOString().slice(0,10)!==value) continue;
      if (day<first || day>today || day>last || (day<today && last+1000<day+dayMs)) continue;
      // Do not double-count conflicting duplicate dates.
      days.set(day,days.has(day) ? null : {
        km:nonnegative(row.distance_km),engine:nonnegative(row.engine_seconds),idle:nonnegative(row.idle_seconds)
      });
    }
    for (const trip of rows(vehicle.trips)) {
      const at=iso(trip.started_at);
      if (!at || (from && at<from) || (to && at>to)) continue;
      const start=date(at), end=date(trip.ended_at);
      if (!start || !end || end.iT(start)) continue;
      const id='gps/'+car.a+'/'+(str(trip.id)||[start.a,end.a].join('-'));
      if (reports.has(id)) continue;
      const row=new A.fa(id,'Поездка',start,end,nonnegative(trip.distance_km),A.b([],t.q_),null,nonnegative(trip.moving_seconds));
      row.dewallaReport=true;
      row.dewallaWindow={started_at:at,ended_at:iso(trip.ended_at),distance_km:row.e,moving_seconds:row.w};
      reports.set(id,row);
    }
    car.dewallaUntil=date(to);
    car.dewallaDays=days;
    car.dewallaTrips=[...reports.values()].sort((a,b)=>b.c.a-a.c.a);
  }
  function summary(state,car) {
    const period=A.dm(state.k3,state.k4,state.x2);
    const start=period.a,end=period.b;
    const cache=car.dewallaTotals;
    if (cache && start.a===cache.start && end.a===cache.end) return cache;
    const result={start:start.a,end:end.a,km:null,engine:null,idle:null,count:0,expected:0};
    car.dewallaTotals=result;
    // The rolling 24-hour filter usually cuts through two calendar dates.
    if (A.cm(start)||A.cM(start)||A.cm(end)||A.cM(end)) return result;
    const first=dayKey(start),last=dayKey(end),expected=(last-first)/dayMs;
    result.expected=expected;
    if (!car.dewallaDays?.size || expected<1) return result;
    let km=0,engine=0,idle=0,nEngine=0,nIdle=0;
    for (const [day,values] of car.dewallaDays) {
      if (!values || day<first || day>=last) continue;
      if (values.km!==null) {km+=values.km;result.count++}
      if (values.engine!==null) {engine+=values.engine;nEngine++}
      if (values.idle!==null) {idle+=values.idle;nIdle++}
    }
    if (result.count===expected) result.km=Math.round(km*1000)/1000;
    if (nEngine===expected) result.engine=engine;
    if (nIdle===expected) result.idle=idle;
    return result;
  }
  function coverage(state,car) {
    const s=summary(state,car);
    if (!s.expected) return 'Нужны полные календарные дни';
    if (!s.count) return 'Нет суточных данных';
    if (s.count!==s.expected) return 'Данные за '+s.count+' из '+s.expected+' дн.';
    if (car.dewallaUntil && s.end>car.dewallaUntil.a) return 'По '+A.e6(car.dewallaUntil)+' · '+A.MP(car.dewallaUntil);
    return 'По отчёту GPS';
  }
  function ledger(state,car,shift) {
    if (shift || !car?.dewallaTrips?.length) return A.b([],t.oJ);
    const period=A.dm(state.k3,state.k4,state.x2);
    return A.b(car.dewallaTrips.filter(event=>period.MZ(event.c)),t.oJ);
  }
  const kmText = km => km==null ? '—' : A.aB(km,1)+' км';
  function timeText(seconds) {
    if (seconds==null) return '—';
    if (seconds>0 && seconds<60) return '< 1 мин';
    const minutes=Math.floor(seconds/60);
    return minutes>=60 ? Math.floor(minutes/60)+' ч '+two(minutes%60)+' мин' : minutes+' мин';
  }
  function tripPanel(context,trip) {
    const stamp=dt=>A.e6(dt)+' · '+A.MP(dt);
    const children=A.b([
      A.cG(context,'Начало',stamp(trip.c),null),
      A.cG(context,'Окончание',stamp(trip.d),null),
      A.cG(context,'Пробег',kmText(trip.e),null),
      A.cG(context,'В движении',timeText(trip.w),null),
      A.bW(context,'В отчёте нет координат этой поездки.',null,12)
    ],t.p);
    return A.ba(children,14);
  }
  function gpsBreakdown(state,car,parts) {
    const s=summary(state,car),ctx=state.c;
    parts.push(A.cG(ctx,'Пробег за период',kmText(s.km),null));
    parts.push(A.bW(ctx,coverage(state,car),null,12));
    if (s.engine!==null) parts.push(A.cG(ctx,'Работа двигателя',timeText(s.engine),null));
    if (s.idle!==null) parts.push(A.cG(ctx,'Холостой ход по отчёту GPS',timeText(s.idle),null));
  }
  // A recent trail is a map layer, not a counted trip or a mileage estimate.
  function track(state,car) {
    if (!active || !car?.dewallaTrack?.length) return null;
    const period=A.dm(state.k3,state.k4,state.x2), points=A.b([],t.q_);
    const unique=new Set();
    let first=null,last=null,prev=null;
    for (const fix of car.dewallaTrack) {
      const dt=date(fix.at);
      if (!dt || !period.MZ(dt)) continue;
      const key=fix.lat+','+fix.lon;
      if (key===prev) continue;
      prev=key;
      if (!first) first=dt;
      last=dt;
      unique.add(key);
      points.push(new A.cz(fix.lat,fix.lon));
    }
    if (unique.size<3) return null;
    return new A.fa("history/"+car.a+"/"+last.a,"Трек за последний час",first,last,0,points,null,null);
  }
  // Calendar dates in Flutter have already been projected onto Baku wall time.
  // Never apply the browser's timezone again when passing those dates to the API.
  const dayString=dt=>new Date(dayKey(dt)).toISOString().slice(0,10);
  const scopeDate=state=>state?.k4?.b ? dayString(state.k4.b) : '';
  const tabCar=state=>state.n7(state.ax)||state.gnf();
  function context(state,car,selected){
    if (!active||!car||!window.fleetHistory) return null;
    const event=selected===undefined?car.dewallaTrips?.find(e=>e.a===state?.ay):selected;
    if(event?.dewallaReport)return {date:dayString(event.c),trip:event.dewallaWindow};
    if(event?.r)return null;
    const date=scopeDate(state);
    return date?{date}:null;
  }
  function openGps(car,state,selected) {
    if (!active || typeof window.fleetMonitor?.open!=='function') return false;
    if(car&&!car.y){
      state?.pt?.('У этой машины нет привязанного трекера.');
      return true;
    }
    const target=context(state,car,selected);
    window.fleetMonitor.open('gps',car?.y??undefined,target);
    return true;
  }
  function openFromHost(state){
    const inGps=state.f===1&&state.y==null&&state.z==null;
    const car=state.n7(state.y)||(inGps?tabCar(state):state.gnf());
    if(!inGps&&!scopeDate(state))return false;
    return openGps(car,state,inGps?undefined:null);
  }
  function openEvent(state,event){
    if(!active||!window.fleetHistory||!window.fleetMonitor?.open)return false;
    const car=tabCar(state);
    if(event?.dewallaLine)return openGps(car,state);
    if(!event?.dewallaReport)return false;
    if(state.c!=null)state.S({$0:()=>{state.ay=event.a}});
    return openGps(car,state,event);
  }
  function requestHistory(state,car,day,force=false){
    const id=String(car.y||''),key=id+'/'+day;
    let entry=state.dewallaArchive;
    if(!force&&entry?.key===key)return entry;
    entry={key,day,pending:!!id,message:id?'Загружаем трек…':'Нет привязанного трекера'};
    state.dewallaArchive=entry;
    if(!id)return entry;
    const finish=(data,error)=>{
      if(state.dewallaArchive!==entry||state.c==null)return;
      state.S({$0:()=>{
        entry.data=data;entry.pending=false;entry.preview=null;
        entry.message=error?window.fleetHistory.reason(error.message):data?.track.length?'':'За эту дату нет координат';
      }});
    };
    window.fleetHistory.read(id,day,{force}).then(data=>finish(data),error=>finish(null,error));
    return entry;
  }
  function preview(state,car,selected){
    const ctx=context(state,car,selected);
    if(!ctx)return null;
    const entry=requestHistory(state,car,ctx.date);
    const key=selected?.a||ctx.date;
    if(entry.preview?.key===key)return entry.preview;
    const span=ctx.trip?window.fleetHistory.trip(ctx.date,ctx.trip):null;
    const samples=window.fleetHistory.portion(entry.data?.track||[],span);
    const result=entry.preview={key,message:entry.message,day:ctx.date,lines:A.b([],t.oJ),
      first:null,last:null,point:null,line:null,number:samples.length,span};
    if(!samples.length){
      if(span&&!result.message)result.message='В интервале поездки нет GPS-точек';
      return result;
    }
    const end=samples.at(-1),start=samples[0];
    result.first=date(start.recorded_at);
    result.last=date(end.recorded_at);
    result.point={a:end.latitude,b:end.longitude,c:end.speed_kmh,d:true,e:result.last};
    const gaps=new Set();
    for(const part of window.fleetTrip.analyze(samples).parts){
      if(part.kind==='gap')for(let i=part.from+1;i<=part.to;i++)gaps.add(i);
    }
    // Lw can draw independent polylines. Jt is a one-path thumbnail, so it
    // receives only the final continuous section, never a link across a gap.
    let segment=[],previous;
    function finish(){
      result.line=null;
      if(segment.length>=3){
        const line=new A.fa('archive/'+key+'/'+result.lines.length,'Трек за '+A.e6(result.last),
          date(segment[0].recorded_at),date(segment.at(-1).recorded_at),null,
          A.b(segment.map(p=>new A.cz(p.latitude,p.longitude)),t.q_),null,null);
        line.dewallaLine=true;
        result.lines.push(line);result.line=line;
      }
      segment=[];previous=null;
    }
    samples.forEach((p,i)=>{
      if(gaps.has(i)||p.gap_before)finish();
      if(previous&&p.latitude===previous.latitude&&p.longitude===previous.longitude)return;
      segment.push(p);previous=p;
    });
    finish();
    return result;
  }
  function refreshHistory(state){
    const car=tabCar(state);
    const current=context(state,car);
    if(!current)return false;
    requestHistory(state,car,current.date,true);
    if(state.c!=null)state.S({$0:()=>{}});
    return true;
  }
  function periodTitle(state,car,selected){
    const ctx=context(state,car,selected);
    if(!ctx)return car.e;
    const day=ctx.date.split('-').reverse().join('.');
    if(ctx.trip)return day+' · '+A.MP(selected.c)+'–'+A.MP(selected.d);
    return 'Трек за '+day;
  }
  function archiveCaption(state,car,selected){
    const info=preview(state,car,selected);
    if(!info)return car.as?gpsName()+' · '+A.bf1(car.f)+' · '+car.as.a.toFixed(5)+', '+car.as.b.toFixed(5):'Координаты не получены';
    if(info.message)return periodTitle(state,car,selected);
    return 'Баку · '+A.e6(info.last)+' · '+A.MP(info.first)+'–'+A.MP(info.last)+' · GPS-точек '+info.number;
  }
  function dayMap(state,car,info,online,handler){
    if(!info.point)return A.dQ(state.c,info.message,null,B.aH);
    const key=new A.bC(car.a+'/'+info.day+'/'+info.key,t.d);
    // Keep a separate end marker when the final segment is just a parked fix.
    const line=info.lines.length===1&&info.line?info.line:null;
    return attach(new A.Lw(info.lines,line,info.point,online,handler,key),car);
  }
  let currentCars=new Map();
  function byId(id) { return currentCars.get(str(id)); }
  function attach(widget,car) {
    if (active && car) widget.dewallaCar=car;
    return widget;
  }
  // The same static painter used on fleet cards. No ticker or DOM overlay.
  function marker(widget,context,point) {
    const car=widget?.dewallaCar;
    if (!active || !car || !['sprinter','transit'].includes(car.dewallaModel)) return null;
    const dark=A.m(context).ax.a===B.A;
    // The marker is a cutout on neutral paper. Status belongs to the text label.
    const paint=A.dG(null,null,null,A.a4f(car,dark,null,0,!1,!1,B.h,1,0),B.L);
    const box=new A.bf(A.bv(dark?0xf02a2521:0xfafffcf8),null,null,A.cb(12),
      A.b([new A.bB(6,B.W,B.t.bh(.2),B.h,9)],t.V),null,B.M);
    const icon=new A.dL(!0,A.hv(paint,box,B.bs),null);
    return A.akX(icon,32,point,52);
  }
  function map(state,car,events,selected,online,handler,key) {
    const info=preview(state,car,selected);
    if(info)return dayMap(state,car,info,online,handler);
    if (selected?.dewallaReport) return tripPanel(state.c,selected);
    // Report-only events have no coordinates and must never be treated as
    // segments of the current route or combined into invented connections.
    if (active) events=A.b(events.filter(item=>!item.dewallaReport),t.oJ);
    const line=track(state,car);
    if (line && !selected) {
      return attach(new A.Lw(A.b([line,...events],t.oJ),line,car.as,online,handler,key),car);
    }
    const widget=new A.Lw(events,selected,car.as,online,handler,key);
    return selected ? widget : attach(widget,car);
  }
  function unlinked(state,car) {
    const key='unlinked/'+car.a;
    return new A.LO("", "Нужен госномер в отчёте LUKOIL",A.b([],t.ju),new A.aCz(state),new A.bC(key,t.d));
  }
  function modelName(input) {
    if(window.fleetModels?.resolve) {
      const match=window.fleetModels.resolve(input);
      return [match.model,match.title];
    }
    // Normalize the dotted Turkish capital İ, including decomposed strings.
    const name=str(input);
    const key=name.toUpperCase().normalize('NFD').replace(/\u0307/g,'').replace(/\s+/g,' ');
    if (/^MERCEDES(?:[- ]BENZ)? SPRINTER$/.test(key)) return ['sprinter','Mercedes-Benz Sprinter'];
    if (key==='FORD TRANSIT') return ['transit','Ford Transit'];
    return ['',name||'Автомобиль'];
  }
  function vehicles(data) {
    const result=A.b([],t.KC);
    const byPlate=new Map(), byId=new Map();
    const cardLookup=new Map();
    for (const c of rows(data.cards)) {
      const key=plateKey(c.vehicle_plate);
      if (key) cardLookup.set(key,cardLookup.has(key)?null:mask(c.suffix));
    }
    function add(plate,value) {
      const key=plateKey(plate);
      if (!key || byPlate.has(key)) return;
      const pos=location(value), id=str(value.id);
      // The offline and online map widgets both use position.a, .b and .e.
      const point=pos ? {a:pos.lat,b:pos.lon,c:pos.speed,d:pos.fresh,e:date(pos.at)} : null;
      const status=!pos ? B.akv : !pos.fresh ? B.pG : pos.speed===null ? new A.y3(4,"position") : pos.speed>2 ? B.fU : B.KH;
      const [model,title]=modelName(value.name);
      const car=new A.e4(plate,plate,title,str(value.driver_name)||'—',
        gpsText(pos),status,num(value.odometer_km)||0,null,mask(value.tank_card_suffix)||cardLookup.get(key)||null,
        id||null,str(value.fuel_type)||null,str(value.gps_object_id)||null,point);
      car.dewallaModel=model;
      history(car,value);
      const now=Date.now();
      car.dewallaTrack=rows(value.track).slice(-260).map(position=>location({position}))
        .filter(p=>p?.at && now-Date.parse(p.at)<=3600000 && Date.parse(p.at)<=now)
        .sort((a,b)=>a.at.localeCompare(b.at));
      byPlate.set(key,car);
      if (id) byId.set(id,car);
      result.push(car);
    }
    for (const v of rows(data.vehicles)) add(str(v.plate_number)||str(v.name)||str(v.id),v);
    // A verified plate on a receipt is meaningful even without a GPS fix.
    for (const tx of rows(data.refuels)) {
      if (tx.vehicle_plate && !byId.has(str(tx.vehicle_id))) add(str(tx.vehicle_plate),{id:tx.vehicle_id});
    }
    for (const c of rows(data.cards)) if (c.vehicle_plate) add(str(c.vehicle_plate),{});
    return {result,byPlate,byId};
  }
  function fuel(data,fleet) {
    const txns=A.b([],t.ju), seen=new Set(), ids=new Map();
    const cards=rows(data.cards).map(c=>{
      const suffix=mask(c.suffix), id=cardID(c.card_id);
      if (suffix) ids.set(suffix,ids.has(suffix) ? null : id);
      return {suffix:suffix||'',card_id:id,status:str(c.status)||null,limits:rows(c.limits)};
    });
    let omitted=0;
    for (const tx of rows(data.refuels)) {
      const amount=num(tx.amount_azn),liters=num(tx.liters),when=date(tx.occurred_at);
      const id=str(tx.id);
      if (!when || liters===null || amount===null || (id && seen.has(id))) {
        omitted++; continue;
      }
      if (id) seen.add(id);
      // Never match a vehicle by partial card number or guess from a GPS fix.
      const byId=fleet.byId.get(str(tx.vehicle_id));
      const byPlate=fleet.byPlate.get(plateKey(tx.vehicle_plate));
      const vehicle=byId && byPlate && byPlate!==byId ? null : byPlate||byId;
      const suffix=mask(tx.card_suffix ?? tx.card_number);
      const card=cardID(tx.card_id) || ids.get(suffix) || null;
      const receipt=new A.ds(when,str(tx.station)||'АЗС не указана',str(tx.fuel_type)||'Топливо',fuelName(),
        liters,amount,id||null,vehicle?.y||null,vehicle?.a||null,suffix,str(tx.provider_transaction_id)||id||null,card,
        num(tx.latitude),num(tx.longitude),date(tx.received_at),date(tx.assigned_from),date(tx.assigned_to),false);
      // Imported rows already carry an explicit assignment, not a demo period.
      receipt.dewallaVehicle=vehicle||null;
      txns.push(receipt);
    }
    B.b.dV(txns,new A.aRY());
    const snapshot=dartMap({cards,card_count:cards.length,account_balance_azn:num(data.account_balance_azn),
      synced_at:iso(data.synced_at),purchase_report_sync:data.purchase_report_sync||null});
    return {txns,snapshot,omitted};
  }
  function read(state,data) {
    const fleet=vehicles(data);
    currentCars=fleet.byId;
    const report=fuel(data,fleet);
    state.ok=fleet.result;
    state.p1=A.b([],t.Qh);
    state.p2=A.b([],t.uC);
    state.k2=data.fuel_status==='loading';
    state.ry=data.fuel_status==='error';
    state.RG=report.omitted+(Number.isInteger(data.skipped)?data.skipped:0);
    state.xr=report.snapshot;
    const available=report.txns.length || rows(data.cards).length || data.fuel_status==='empty' ||
      (Array.isArray(data.refuels) && !state.k2 && !state.ry);
    state.p4=available ? report.txns : null;
    state.x2=A.o1(new A.bQ(Date.now(),0,false));
    state.R8=state.p4 ? A.dm(state.k3,state.k4,state.x2).MB(state.p4,true) : null;
  }
  function watch(state,callback) {
    state.dewallaNotify = event => {
      if (state.c==null) return;
      const data=event.detail || {};
      window.dewallaSnapshot=data;
      callback(data);
    };
    window.addEventListener('dewalla-snapshot',state.dewallaNotify);
  }
  function unwatch(state) {
    if (state.dewallaNotify) window.removeEventListener('dewalla-snapshot',state.dewallaNotify);
    state.dewallaNotify=null;
    if(state.dewallaOpenMap&&state.dewallaOpenMap===window.dewallaOpenMap)delete window.dewallaOpenMap;
    if(state.dewallaGpsSelected&&state.dewallaGpsSelected===window.dewallaGpsSelected)delete window.dewallaGpsSelected;
  }
  function mount(state) {
    // Default only at first mount. A refresh must respect the current filter.
    window.dewallaOpenMap=state.dewallaOpenMap=()=>openFromHost(state);
    window.dewallaGpsSelected=state.dewallaGpsSelected=(day,id,leg)=>{
      // Only carry an explicit calendar change back into a GPS or already
      // date-filtered view. Never replace an unrelated dashboard's period.
      const inGps=state.f===1&&state.y==null&&state.z==null;
      if(state.c==null||(!inGps&&!scopeDate(state)))return;
      const vehicle=byId(id);
      state.S({$0:()=>{
        if(inGps&&vehicle)state.ax=vehicle.a;
        if(day&&day!==scopeDate(state)){
          const when=date(day+'T12:00:00+04:00');
          if(when)new A.aEP(state,B.kW,new A.r2(when,when,t.hU)).$0();
        }else if(!day&&scopeDate(state)){
          new A.aEP(state,B.a8j,null).$0();
        }
        state.ay=leg&&vehicle?vehicle.dewallaTrips?.find(e=>Date.parse(e.dewallaWindow.started_at)===leg.from)?.a||null:null;
        state.R8=state.p4?A.dm(state.k3,state.k4,state.x2).MB(state.p4,true):null;
      }});
    };
    state.k3=B.a8j;
    read(state,current());
    watch(state,data=>state.S({$0:()=>read(state,data)}));
  }
  function gps() {
    const vehicles=rows(current().vehicles).map(v=>{
      const pos=location(v);
      return {id:str(v.id)||str(v.plate_number),label:str(v.plate_number)||str(v.name)||str(v.id),
        lat:pos?.lat??null,lon:pos?.lon??null,speed:pos?.speed??null,recorded_at:pos?.at??null,
        state:!pos ? 0 : !pos.fresh ? 1 : pos.speed===null ? -1 : pos.speed>2 ? 4 : 3};
    });
    return dartMap({vehicles,history:'off'});
  }
  function updateGpsModal(state) {
    const items=J.Nq(t.j.a(gps().h(0,'vehicles')),t.f);
    state.d=A.R(items,items.$ti.i('t.E'));
    state.f=state.d.length ? null : 'Нет доступных координат. Проверьте подключение GPS.';
    state.w=false;
  }
  function refresh(source) {
    return Promise.resolve().then(()=>window.dewallaRefresh?.(source)).catch(()=>{});
  }
  return {active,current,openGps,context,preview,archiveCaption,periodTitle,refreshHistory,openEvent,attach,byId,marker,gpsName,fuelName,mount,watch,unwatch,gps,refresh,updateGpsModal,track,map,unlinked,summary,coverage,ledger,kmText,gpsBreakdown};
})();
'''


def _dart(label: str) -> str:
    """Encode a literal exactly as dart2js did in this build."""
    return '"' + label.encode('unicode_escape').decode('ascii') + '"'


def apply(source: str) -> str:
    def one(old: str, new: str) -> None:
        nonlocal source
        if source.count(old) != 1:
            raise ValueError(f'Flutter snapshot binding anchor changed: {old[:110]!r}')
        source = source.replace(old, new, 1)

    def label(old: str, expression: str) -> None:
        original = _dart(old)
        one(original, '(' + 'dewallaLive.active?' + expression + ':' + original + ')')

    one('A.yw.prototype={', _BRIDGE + '\nA.yw.prototype={')
    one('q.ok=B.jW\nq.p1=A.aWP()', 'if(dewallaLive.active){dewallaLive.mount(q);return}\nq.ok=B.jW\nq.p1=A.aWP()')
    one('l(){var s=this,r=s.bo\nif(r!=null)r.l()', 'l(){var s=this,r=s.bo\ndewallaLive.unwatch(s)\nif(r!=null)r.l()')
    one('axg(a,b){var s=this\ns.a.toString', 'axg(a,b){if(dewallaLive.active)return;var s=this\ns.a.toString')
    one('fD(a){var s\nif(!a.ga_B())', 'fD(a){if(dewallaLive.active)return a.dewallaVehicle||null;var s\nif(!a.ga_B())')
    one('r=s.p4\nr.toString\nreturn s.R8=this.b.MB(r,!0)', 'r=s.p4\nreturn s.R8=r===null?null:this.b.MB(r,!0)')
    one('aDj(){this.a.toString', 'aDj(){if(dewallaLive.active){dewallaLive.refresh("fuel");return}this.a.toString')
    one('a1=A.b([],t.oJ)\na2.a.toString', 'a1=A.b([],t.oJ)\nif(dewallaLive.active)return dewallaLive.ledger(a2,a3,a4)\na2.a.toString')
    one('s.pt(' + _dart('Показаны демонстрационные треки') + ')',
        'if(dewallaLive.active)dewallaLive.refresh("gps");else s.pt(' + _dart('Показаны демонстрационные треки') + ')')

    # The GPS popup has its own lifecycle. Never post to the legacy tracker on
    # a hosted build, even on a manual refresh or when the snapshot is empty.
    one('for(;;)switch(s){case 0:l=A.y1()\nif(l.gfH()!=="https"', '''for(;;)switch(s){case 0:
if(dewallaLive.active){q=dewallaLive.gps();s=1;break}
l=A.y1()
if(l.gfH()!=="https"''')
    one('A.a7V.prototype={\nau(){this.aZ()\nthis.yC()}', '''A.a7V.prototype={
l(){dewallaLive.unwatch(this);this.aP()},
au(){this.aZ()
if(dewallaLive.active){
 dewallaLive.updateGpsModal(this)
 dewallaLive.watch(this,()=>this.S({$0:()=>dewallaLive.updateGpsModal(this)}))
 return
}
this.yC()}''')
    one('s.S(new A.aOF(s))\ns.yC()', '''s.S(new A.aOF(s))
if(dewallaLive.active){dewallaLive.refresh("gps").then(()=>{if(s.c!=null)s.S({$0:()=>dewallaLive.updateGpsModal(s)})});return}
s.yC()''')
    one('if(s==="enabled")s=', '''if(dewallaLive.active)s="На карте показана последняя полученная точка. Трек за последний час доступен в разделе GPS, если трекер передал достаточно точек."
else if(s==="enabled")s=''')
    label('baku.gps.az  ·  Только чтение', 'dewallaLive.gpsName()+" · Только чтение"')
    label('Нет доступных машин. Проверьте привязку GPS в автопарке.', '"Нет доступных координат. Проверьте подключение GPS."')
    label('Пример маршрута в Баку и окрестностях. Координаты и время условные.',
          'dewallaLive.archiveCaption(a7,a6,h)')
    one('h.push('+_dart('Демо')+')','h.push(dewallaLive.active?dewallaLive.gpsName():'+_dart('Демо')+')')
    one('r.push(A.o_(n,'+_dart('Демо')+',t.G.a', 'r.push(A.o_(n,dewallaLive.active?"Dewalla":'+_dart('Демо')+',t.G.a')
    label('Демонстрация','"Dewalla Fleet"')
    one("B.nR,"+_dart('Кабинет водителя')+",s.w", 'B.nR,dewallaLive.active?"Кабинет водителя · демо":'+_dart('Кабинет водителя')+',s.w')
    label('Учебные операции','dewallaLive.fuelName()+" · по чекам"')
    label('Демо · карта закреплена за машиной','"По данным отчёта"')
    one('o,m,'+_dart('Демо · LUKOIL')+')},','o,m,dewallaLive.active?dewallaLive.fuelName():'+_dart('Демо · LUKOIL')+')},')
    one(_dart('Демо · ')+'+l,m))','dewallaLive.active?dewallaLive.fuelName():'+_dart('Демо · ')+'+l,m))')

    # Keep controls and the flip animation, but never borrow a different
    # vehicle's receipt to fill an empty or ambiguous assignment.
    one('r=A.aCx(a,a.Pc(h.x,a.gN()),a.gN())',
        'r=A.aCx(a,a.Pc(h.x,a.gN()),dewallaLive.active?A.b(a.gN().filter(tx=>a.fD(tx)===h),t.ju):a.gN())\nelse if(dewallaLive.active&&h)r=dewallaLive.unlinked(a,h)')
    one('if(!f)h.push(A.aCx(a7,a7.Pc(g,a4),a4))', 'if(!f)h.push(A.aCx(a7,a7.Pc(g,a4),a4))\nelse if(dewallaLive.active)h.push(dewallaLive.unlinked(a7,a8))')
    one('A.N('+_dart('Покупки · ')+'+m.a.d,l,l,l', 'A.N(m.a.c===""?"Карта не привязана":'+_dart('Покупки · ')+'+m.a.d,l,l,l')
    one('if(i)j='+_dart('Нет покупок'), 'if(i)j=m.a.c===""?"Подробнее":'+_dart('Нет покупок'))
    one('A.N('+_dart('Нет покупок за период')+',k,k,k,A.ag(16,h', 'A.N(l.a.c===""?"Карта не привязана":'+_dart('Нет покупок за период')+',k,k,k,A.ag(16,h')

    # Draw the track only in the two map widgets, never in the trip ledger.
    one('if(d)s=f\nelse{r=A.JJ(a,b,f)', 'if(dewallaLive.active)s=dewallaLive.track(a,b)\nelse if(d)s=f\nelse{r=A.JJ(a,b,f)')
    one('new A.Lw(s,h,a6.as,a7.id,q,new A.bC(o,t.d))', 'dewallaLive.map(a7,a6,s,h,a7.id,q,new A.bC(o,t.d))')
    one('a=A.b(['+_dart('Офлайн')+',', '''if(dewallaLive.active&&n){
 const line=dewallaLive.track(a7,a6)
 k=(line?line.b:"Последняя точка")+" · "+o
 j=line?A.MP(line.c)+"–"+A.MP(line.d)+" · "+line.f.length+" точек":a6.e
}
a=A.b(['''+_dart('Офлайн')+',')
    one('case 3:s='+_dart('Нет GPS')+'\nbreak', 'case 3:s='+_dart('Нет GPS')+'\nbreak\ncase 4:s="На связи"\nbreak')
    # In a past period neither embedded map may fall through to car.as.
    one('if(dewallaLive.active)s=dewallaLive.track(a,b)', 'const preview=dewallaLive.preview(a,b,null)\nif(preview)s=preview.line\nelse if(dewallaLive.active)s=dewallaLive.track(a,b)')
    one(')}q=d?f:b.as\nr=q==null', ')}q=preview?preview.point:d?f:b.as\nr=q==null')
    one('else l=p!=null?'+_dart('Последняя точка'), 'else if(preview)l=preview.message||"Трек за "+A.e6(preview.last)\nelse l=p!=null?'+_dart('Последняя точка'))
    label('За выбранный период нет трека','preview?.message||"Нет координат за этот период"')
    one('c=a6.e\nc=A.cf(c,','c=dewallaLive.active?dewallaLive.periodTitle(a7,a6,h):a6.e\nc=A.cf(c,')
    one(' const line=dewallaLive.track(a7,a6)', ' const info=dewallaLive.preview(a7,a6,h)\n const line=info?info.line:dewallaLive.track(a7,a6)')
    one('j=line?A.MP(line.c)+"–"+A.MP(line.d)+" · "+line.f.length+" точек":a6.e',
        'j=line?A.MP(line.c)+"–"+A.MP(line.d)+" · "+line.f.length+" точек":a6.e\n if(info){k="Маршрут · "+o;j=dewallaLive.periodTitle(a7,a6,h)}')
    one('A.aJL.prototype={\n$0(){var s=this.a\ns.a.toString', 'A.aJL.prototype={\n$0(){var s=this.a\nif(dewallaLive.active&&dewallaLive.refreshHistory(s))return;\ns.a.toString')
    one('A.aJR.prototype={\n$1(a){var s=this.a', 'A.aJR.prototype={\n$1(a){var s=this.a\nif(dewallaLive.openEvent(s,a))return null')
    one('q2(a,b,c,d,e){var s,r,q,p=null,o=d==null', 'q2(a,b,c,d,e){if(c?.dewallaReport&&dewallaLive.openGps(b,a,c))return;var s,r,q,p=null,o=d==null')
    one('A.ayE.prototype={\n$0(){var s=this.b', 'A.ayE.prototype={\n$0(){var s=this.b\nif(dewallaLive.openGps(s,this.a,null))return;')
    # Remove the second GPS shortcut from the same overview header.
    one('k=A.ai(A.b([h,j,A.es(k,B.fb,', 'k=A.ai(A.b([h,...(dewallaLive.active?[]:[j]),A.es(k,B.fb,')
    label('Перейти к GPS','"Открыть карту"')
    one('A.d5(b,'+_dart('Мой GPS')+',new A.aI6(a,b)', 'A.d5(b,dewallaLive.active?(dewallaLive.context(a,car)?"Трек в 3D":"Карта 3D"):'+_dart('Мой GPS')+',new A.aI6(a,b)')
    one('aWc(a,b){var s=A.m(b).ax.a===B.A?B.e6:B.e8','aWc(a,b,car){var s=dewallaLive.active?t.G.a(A.m(b).c.h(0,A.K(t.n))).f:A.m(b).ax.a===B.A?B.e6:B.e8')
    one('if(i==="00-XX-002"){r.toString','if(!dewallaLive.active&&i==="00-XX-002"){r.toString')
    one('j=A.aWc(a,j)', 'j=A.aWc(a,j,b)')
    one('i=A.aWc(a7,i)', 'i=A.aWc(a7,i,a6)')
    one('new A.aI6(a,b)', 'dewallaLive.attach(new A.aI6(a,b),car)')
    one('new A.ayD(a)', 'dewallaLive.attach(new A.ayD(a),b)')
    for callback in ('aI6','ayD','ayC'):
        start='A.'+callback+'.prototype={\n$0(){'
        car='this.a' if callback=='ayC' else 'this.dewallaCar'
        owner='this.b' if callback=='ayC' else 'this.a'
        one(start, start+'if(dewallaLive.openGps('+car+','+owner+'))return;\n')
    one('new A.Jt(n,!1,!1,13,f)', 'dewallaLive.attach(new A.Jt(n,dewallaLive.active&&b?.f===B.pG?"stale":!1,!1,13,f),b)')
    popup='new A.Jt(e,d,!0,13,new A.bC(r.h(0,"id"),t.Nf))'
    one(popup, 'dewallaLive.attach('+popup+',dewallaLive.byId(r.h(0,"id")))')
    one('o.push(A.akX(A.b41(l,!0),30,k,30))',
        'o.push(dewallaLive.marker(m.a,m.d,k)||A.akX(A.b41(l,!0),30,k,30))')
    # The trail endpoint exists after playback too. Leave actual station pins,
    # route controls and the generic start dot under the original renderer.
    one('if(o!=null&&s<1){q=B.b.gaj(o)\nr.push(A.aV_(A.b([A.akX(new A.dL(!0,A.hv(B.Tq',
        'if(o!=null&&(s<1||a.a.a.dewallaCar?.dewallaModel)){q=B.b.gaj(o)\nr.push(A.aV_(A.b([dewallaLive.marker(a.a.a,a.a.c,q)||A.akX(new A.dL(!0,A.hv(B.Tq')
    one('if(l.d)l=A.m(m.d).ax.a===B.A?B.bk:B.bl', 'if(l.d==="stale")l=A.m(m.d).ax.a===B.A?B.cR:B.cT\nelse if(l.d)l=A.m(m.d).ax.a===B.A?B.bk:B.bl')
    # A gap splits a line, it is not a new trip. Do not mount a clickable
    # vehicle symbol for every disconnected fragment of the day.
    one('d=k[j]\nc=d.f\nif(c.length!==0)b=o&&d!==b2', 'd=k[j]\nif(d.dewallaLine)continue;\nc=d.f\nif(c.length!==0)b=o&&d!==b2')
    one('p=k.a\nk=k.b\nm.push(A.akX(A.YK(A.c4(B.to,A.m(b4).ax.a===B.A?B.bk:B.bl', 'p=k.a\nconst stale=dewallaLive.active&&!k.d\nk=k.b\nm.push(dewallaLive.marker(a8.a,b4,new A.cz(p,k))||A.akX(A.YK(A.c4(B.to,stale?(A.m(b4).ax.a===B.A?B.cR:B.cT):A.m(b4).ax.a===B.A?B.bk:B.bl')
    one('o=B.b.fa(a.ok,0,new A.aBd(a))',
        'o=dewallaLive.active?a.ok.filter(car=>car.as).length:B.b.fa(a.ok,0,new A.aBd(a))')
    one(_dart('GPS-поездки')+ ',""+o,' + _dart('За выбранный период'),
        'dewallaLive.active?"Точки GPS":'+_dart('GPS-поездки')+ ',""+o,dewallaLive.active?"Последние координаты":' + _dart('За выбранный период'))
    label('Маршруты не переданы', '"Нет событий за период"')

    # Feed the existing overview, vehicle details, inspection modal, list,
    # and filter controls from one consistent set of actual daily totals.
    one('z0(a,b){var s,r,q=A.dm(a.k3,a.k4,a.x2)',
        'z0(a,b){if(dewallaLive.active)return dewallaLive.summary(a,b).km;var s,r,q=A.dm(a.k3,a.k4,a.x2)')
    one('b2d(a,b,c){var s\nif(c.length===0', 'b2d(a,b,c){if(dewallaLive.active&&!(dewallaLive.summary(a,b).km>0))return false;var s\nif(c.length===0')
    one('a3=a3?'+_dart('Нет полного трека')+':'+_dart('По данным поездок'),
        'a3=dewallaLive.active?dewallaLive.coverage(a7,a8):a3?'+_dart('Нет полного трека')+':'+_dart('По данным поездок'))
    one('B.b.dV(s,new A.aJH())\nh=A.el(new A.Y(s,new A.aJI(a7)',
        'B.b.dV(s,new A.aJH())\nif(dewallaLive.active)s.reverse()\nh=A.el(new A.Y(s,new A.aJI(a7)')
    one('n=!n\nif(n){k=A.b([],b)\nj=h.r',
        'n=!n\nif(dewallaLive.active&&!n)dewallaLive.gpsBreakdown(a7,a6,o)\nif(n){k=A.b([],b)\nj=h.r')
    one('}else{i.toString\nj=A.aB(h.e,1)\na=h.c',
        '}else if(!h.dewallaReport){i.toString\nj=A.aB(h.e,1)\na=h.c')
    one('if(n&&h.r==null&&h.f.length<3)', 'if(n&&!h.dewallaReport&&h.r==null&&h.f.length<3)')
    one('o.push(A.bW(n,(dewallaLive.active?dewallaLive.archiveCaption', 'if(!h?.dewallaReport||window.fleetHistory)o.push(A.bW(n,(dewallaLive.active?dewallaLive.archiveCaption')
    one('A.aB(r.e,1)+'+_dart(' км')+'}else n=A.aB(q.f,2)', 'dewallaLive.kmText(r.e)}else n=A.aB(q.f,2)')
    label('Весь маршрут', '"Все поездки"')
    return source
