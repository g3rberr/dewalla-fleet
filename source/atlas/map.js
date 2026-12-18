;((host)=>{
'use strict';
const by=id=>document.getElementById(id);
const clock=t=>new Date(t+14400000).toISOString().slice(11,19);
const stamp=p=>Date.parse(p.recorded_at);
const mid=date=>Date.parse(date+'T00:00:00+04:00');
// Full-day archive access and real-time location are distinct. Opening a
// historical date never unlocks the rolling hour or a private live position.
const privacyMarks=crew=>Array.isArray(crew?.archivedPrivacyVehicles)?crew.archivedPrivacyVehicles.filter(Boolean):[];
const membership=(crew={},options={})=>{
  const entireDay=()=>crew.role==='owner'&&options.mode==='all';
  const workOnly=()=>options.mode==='shifts';
  const windows=new Map();
  const plate=n=>String(n||'').replace(/[-\s]/g,'').toUpperCase();
  // Local archival masks retain the identity only: they restrict live data but
  // cannot make even one second of shift time eligible for playback.
  const archived=privacyMarks(crew);
  const privatePlates=new Set([...(crew.drivers||[]),...(crew.shifts||[]),...archived].map(v=>plate(v.plate)).filter(Boolean));
  for(const mark of archived)if(mark.vehicleId!=null&&String(mark.vehicleId)!=='')windows.set(String(mark.vehicleId),[]);
  for(const d of crew.drivers||[])if(d.vehicleId)windows.set(String(d.vehicleId),[]);
  for(const s of crew.shifts||[]){
    const id=String(s.vehicleId),a=Date.parse(s.start?.at),b=s.end?Date.parse(s.end.at):Infinity;
    if(!windows.has(id))windows.set(id,[]);
    if(Number.isFinite(a)&&b>=a)windows.get(id).push({a,b});
  }
  const contains=(a,t)=>a.find(w=>w.a<=t&&w.b>=t);
  const clip=(id,track)=>{
    const intervals=windows.get(String(id));
    if(!intervals)return track;
    const points=[];
    let prior=null;
    for(const p of track||[]){
      const window=contains(intervals,stamp(p));
      if(window)points.push(points.length&&window!==prior?{...p,gap_before:true}:p);
      prior=window;
    }
    return points;
  };
  function scope(data){
    if(!windows.size&&!privatePlates.size&&!workOnly())return data;
    const vehicles=(data.vehicles||[]).map(v=>{
      if(privatePlates.has(plate(v.plate_number))&&!windows.has(String(v.id)))windows.set(String(v.id),[]);
      const intervals=windows.get(String(v.id));
      if(!intervals)return workOnly()?{...v,trips:v.trips?.slice(0,0)}:v;
      const active=contains(intervals,Date.now());
      const position=active&&v.position&&contains(intervals,stamp(v.position))===active?v.position:null;
      const trips=entireDay()?v.trips:v.trips?.filter(t=>{
        const w=contains(intervals,Date.parse(t.started_at));
        return w&&Date.parse(t.ended_at)<=w.b;
      });
      const days=(v.days||[]).filter(day=>/^\d{4}-\d{2}-\d{2}$/.test(day.date))
        .map(({date,distance_km,engine_seconds,idle_seconds,shift_intervals})=>({date,distance_km,engine_seconds,idle_seconds,
          ...(crew.role==='owner'&&shift_intervals?{shift_intervals}:{})}));
      return {...v,days,position,track:clip(v.id,v.track),offShift:!active,trips,shiftRestricted:true};
    });
    return {...data,vehicles};
  }
  return {scope,clip:(id,track)=>entireDay()?track:workOnly()&&!windows.has(String(id))?[]:clip(id,track),
    restricted:id=>windows.has(String(id)),includeDate(id,date){
    if(entireDay())return true;
    const t=mid(date);
    return windows.get(String(id))?.some(w=>w.a<t+86400000&&w.b>=t)??!workOnly();
  }};
};
function lastObservation(points,time){
  let lo=0,hi=points.length;
  while(lo<hi){const m=(lo+hi)>>1;if(stamp(points[m])<=time)lo=m+1;else hi=m}
  const p=points[lo-1];
  if(!p||time-stamp(p)>180000)return null;
  if(time>stamp(p)&&(!points[lo]||points[lo].gap_before||stamp(points[lo])-stamp(p)>300000))return null;
  return p;
}
function makeGroup(flow,policy,ctx){
  const dialog=by('sources'),button=by('am-fleet'),status=by('am-count');
  const range=by('am-range'),play=by('am-play'),speed=by('am-rate');
  const note=by('sl-map-note');
  let cars=[],bounds=[],from=0,to=0,time=0,since=0,timer=null,date='',message='',playing=false;
  const syncPlay=()=>{
    play.setAttribute('aria-label',playing?'Пауза':'Воспроизвести день парка');
    play.setAttribute('aria-pressed',String(playing));
  };
  function pause(){
    playing=false;
    clearTimeout(timer);
    timer=null;
    syncPlay();
  }
  function tick(){
    if(!playing||document.hidden){pause();return}
    const current=performance.now();
    time=Math.min(to,time+(current-since)*Number(speed.value));
    since=current;
    flow.api.redraw();
    if(time>=to)pause();
    else timer=setTimeout(tick,90);
  }
  range.oninput=()=>{
    pause();time=from+(to-from)*Number(range.value)/10000;
    flow.api.redraw();
  };
  play.onclick=()=>{
    if(playing){pause();return}
    if(to<=from)return;
    if(time>=to)time=from;
    playing=true;since=performance.now();syncPlay();tick();
  };
  const makeSummary=()=>{
    const rows=by('am-rows'),graph=by('am-lines');
    rows.replaceChildren();graph.replaceChildren();
    by('am-begin').textContent=from?clock(from):'—';
    by('am-end').textContent=to?clock(to):'—';
    play.disabled=range.disabled=to<=from;
    for(const car of cars){
      const {vehicle:v,points}=car;
      const item=document.createElement('button');
      item.innerHTML='<span>'+ctx.esc(v.plate_number)+'<small>'+ctx.esc(v.title)+'</small></span><strong></strong>';
      car.info=item.lastElementChild;
      item.onclick=()=>flow.api.goToCar(v.id);
      rows.append(item);
      const lane=document.createElement('div');
      graph.append(lane);
      let path='';
      const analysis=host.fleetTrip.analyze(points);
      for(const part of analysis.parts){
        if(part.kind==='gap')continue;
        const a=stamp(points[part.from]),b=stamp(points[part.to]);
        const x=1000*(a-from)/(to-from||1),width=1000*(b-a)/(to-from||1);
        path+='<rect x="'+x+'" y="0" height="10" width="'+Math.max(1,width)+'" rx="1" opacity="'+(part.kind==='stop'?'.38':'1')+'"/>';
      }
      lane.innerHTML='<svg viewBox="0 0 1000 10" preserveAspectRatio="none" fill="currentColor">'+path+'</svg>';
      lane.title=v.plate_number;
    }
  };
  function reset(){
    pause();date='';cars=[];bounds=[];time=from=to=0;message='';
    button.setAttribute('aria-pressed','false');
    by('show-day').disabled=false;
    by('show-gps').lastChild.textContent='Машина';
    delete dialog.dataset.group;
  }
  function begin(next){
    date=next;dialog.dataset.group='true';button.setAttribute('aria-pressed','true');
    by('show-day').disabled=true;
    by('show-gps').lastChild.textContent='Парк';
    message='Запрашиваем историю парка…';
    makeSummary();
  }
  async function read(vehicles,{signal,force}){
    let denied=false;
    // Serialize all requests and stop on provider-wide access errors.
    for(const v of vehicles){
      let points=[],label='';
      if(signal.aborted)return;
      if(!policy.includeDate(v.id,date))label='Нет смен';
      else if(denied)label='Нет ответа GPS';
      else try{
        const data=await host.fleetHistory.read(v.id,date,{signal,force,onRetry:seconds=>{
          if(signal.aborted)return;
          message=seconds?'GPS занят. Повторим запрос через '+seconds+' с.':'Загружаем историю парка…';
          flow.api?.period();flow.api?.redraw();
        }});
        if(signal.aborted)return;
        points=policy.clip(v.id,data.track);
      }catch(e){
        if(signal.aborted)return;
        label='Нет ответа GPS';denied=/^(GPS_RATE|SIGN_IN|GPS_AUTH|GPS_CONFIG)$/.test(e.message);
      }
      if(points.length){
        from=Math.min(from||Infinity,stamp(points[0]));to=Math.max(to,stamp(points.at(-1)));
        for(const key of ['latitude','longitude']){
          for(const direction of [1,-1]){
            bounds.push(points.reduce((best,p)=>p[key]*direction>best[key]*direction?p:best));
          }
        }
      }
      cars.push({vehicle:v,points,label});
      message='Загружено '+cars.length+' из '+vehicles.length;
      flow.api?.period();
    }
    if(signal.aborted)return;
    message='Треки · '+cars.filter(c=>c.points.length).length+' из '+cars.length;
    time=from;
    makeSummary();
  }
  function paint(map,fit,zones){
    const vehicles=[];
    for(const c of cars){
      const position=lastObservation(c.points,time);
      if(position)vehicles.push({...c.vehicle,position,track:[]});
      if(!c.info)continue;
      c.info.textContent=position?(Number.isFinite(position.speed_kmh)?Math.round(position.speed_kmh)+' км/ч':'Точка GPS'):
        c.label||'Нет точки';
    }
    map.update({mode:'replay',vehicles,selectedId:'',track:[],groupBounds:bounds,zones});
    if(fit)map.fit();
    note.textContent=!time?message:vehicles.length?'':'В этот момент нет точек GPS';
    note.hidden=!note.textContent;
    status.textContent=vehicles.length+' из '+cars.length;
    by('am-clock').textContent=time?clock(time):'—';
    range.value=String(Math.round((time-from)/(to-from||1)*10000));
    range.setAttribute('aria-valuetext',by('am-clock').textContent+' Баку');
    by('am-scrub').style.setProperty('--pos',range.value/100+'%');
  }
  return {get active(){return !!date},get message(){return message},get time(){return time},paint,begin,read,reset,pause};
}
let monthScope=null,refreshMembership=null,drawBreakdown=null;
// Split the unfiltered GPS totals once per vehicle and day. Only aggregate
// values are copied to the report, never a point from outside the active view.
function breakdown(el,date,id,crew){
  if(!el||crew?.role!=='owner'||!host.AtlasMetrics?.split)return;
  const fleet=host.dewallaSnapshot?.vehicles||[];
  const cars=fleet.filter(v=>id==='*'||String(v.id)===String(id));
  const parts=[];
  for(const car of cars){
    const row=car.days?.find(d=>d.date===date);
    if(!row)continue;
    parts.push(host.AtlasMetrics.split({...row,trips:car.trips,track:car.track,coverage_to:car.coverage_to},crew.shifts||[],car.id));
  }
  el.hidden=!parts.length;
  if(!parts.length)return;
  const fmt=(tag,key)=>{
    const finite=parts.map(part=>part[tag]?.[key]).filter(Number.isFinite);
    const coverage=finite.length<cars.length?'<small>'+finite.length+' из '+cars.length+' машин</small>':'';
    if(!finite.length)return '<span>—</span>'+coverage;
    const n=finite.reduce((a,b)=>a+b,0);
    const value=key==='km'?n.toLocaleString('ru-RU',{maximumFractionDigits:1}):
      Math.floor(Math.round(n/60)/60)+':'+String(Math.round(n/60)%60).padStart(2,'0');
    return '<span>'+value+'</span>'+coverage;
  };
  const labels=[['inside','В зарегистрированных сменах'],['outside','Вне зарегистрированных смен'],['unassigned','Без привязки']];
  const rows=labels.map(([key,title])=>'<tr><th scope="row">'+title+'</th><td>'+fmt(key,'km')+'</td><td>'+fmt(key,'engine')+'</td><td>'+fmt(key,'idle')+'</td></tr>');
  const notes=[parts.some(p=>p.estimated)?'Разделение по сменам приблизительное.':'',
    parts.length<cars.length?'Данные есть не по всем машинам. Под итогом показано, для скольких машин он доступен.':'',
    parts.some(p=>p.unassigned?.km>0||p.unassigned?.engine>0||p.unassigned?.idle>0)?'Без привязки — не хватает данных, чтобы сопоставить время со сменой.':''].filter(Boolean).join(' ');
  const html='<table aria-label="Распределение за сутки по сменам"><thead><tr><th>За сутки</th><th>км</th><th>Моточасы</th><th>Хол. ход</th></tr></thead><tbody>'+rows.join('')+'</tbody></table>'+
    '<small>Это сверка с журналом смен, а не с рабочим графиком. Моточасы — время работы двигателя. Холостой ход входит в моточасы. Время в часах и минутах. '+notes+'</small>';
  if(el._breakdown!==html){el._breakdown=html;el.innerHTML=html}
}
// A receipt is a historical financial event, not permission to mount the live
// fleet map. Resolve everything from its immutable ID. Never accept a URL
// latitude, station, car or timestamp as evidence for a receipt.
function receiptSelection(ctx,id){
  if(ctx.crew?.role!=='owner')return {reason:'Детали чека на карте доступны только владельцу.'};
  if(!id||!Array.isArray(ctx.allTx))return {reason:'Нет загруженного чека с таким идентификатором.'};
  const matches=ctx.allTx.filter(t=>String(t.id)===String(id));
  if(matches.length!==1)return {reason:matches.length?'Несколько записей с одним ID. Нужна сверка.':'Чек не найден в доступной выписке.'};
  const tx=matches[0],raw=ctx.data?.refuels;
  if(/^row-\d+$/.test(String(id))&&!raw?.some(t=>String(t.id)===String(id)))return {reason:'В выписке нет постоянного ID операции. Точную точку открыть нельзя.'};
  if(Array.isArray(raw)&&raw.filter(t=>t.id!=null&&String(t.id)===String(id)).length>1)return {reason:'В выписке повторяется ID этой операции. Нужна сверка.'};
  if((ctx.from&&tx.day<ctx.from)||(ctx.to&&tx.day>ctx.to)||(ctx.carId&&String(ctx.carId)!==String(tx.vehicleId)))return {reason:'Этот чек не входит в выбранный период или выбор машины.'};
  const car=ctx.cars?.find(c=>String(c.id)===String(tx.vehicleId))||null;
  return {tx,car,allowGPS:!!(car?.raw?.id!=null&&['gps','provider','local'].includes(tx.vehicleAttribution)&&
      host.AtlasJourney?.mayOpenRoute?.(ctx.crew,car))};
}
const geoOK=p=>p!=null&&Number.isFinite(p.latitude)&&Number.isFinite(p.longitude)&&Math.abs(p.latitude)<85.05113&&Math.abs(p.longitude)<=180&&(p.latitude!==0||p.longitude!==0);
const historicTime=s=>typeof s==='string'&&/(?:Z|[+-]\d\d:?\d\d)$/i.test(s)?Date.parse(s):NaN;
function offHoursBucket(ctx,book){
 return ctx.carId?book?.vehicles?.find(v=>String(v.vehicleId)===String(ctx.carId))?.out:book?.fleet?.out;
}
function paymentReplay(ctx,receipt,episodes){
 const {tx,car,allowGPS}=receipt;
 if(!tx)return {reason:'Чек не входит в выбранный срез.'};
 if(!car?.raw||car.raw.id==null||!['gps','provider','local'].includes(tx.vehicleAttribution))
  return {reason:'В чеке не подтверждена точная привязка к машине.'};
 if(!allowGPS)return {reason:'Точный маршрут этой машины вне смены закрыт. Доступны время покупки и сводка поездок.'};
 const at=historicTime(tx.occurred_at),date=Number.isFinite(at)?ctx.day(at):null;
 if(!date||date!==tx.day)return {reason:'Нет однозначного времени покупки по Баку.'};
 const id=String(car.id);
 const candidates=(episodes??host.AtlasJourney?.afterHoursSummary?.(ctx)?.rows?.find(v=>String(v.id)===id)?.episodes??[]).filter(e=>{
  const a=historicTime(e.from),b=historicTime(e.to);
  return a<=at&&at<b;
 });
 if(candidates.length!==1)return {reason:candidates.length?'GPS вернул несколько поездок на время оплаты. Конкретный маршрут не подтверждён.':
  'На время оплаты не найден однозначный интервал GPS. Ближайшую поездку не подставляем.'};
 const e=candidates[0],from=historicTime(e.from),to=historicTime(e.to);
 if(ctx.day(from)!==date||ctx.day(to)!==date)return {reason:'Интервал проходит через полночь по Баку. Доступна только сводка.'};
 if(!e.routeAllowed||!Number.isFinite(e.km)||e.km<=0)return {reason:'Для этого GPS-интервала доступна только сводка.'};
 return {id,tx,car,at,date,from,to,km:e.km,trip:{started_at:e.from,ended_at:e.to}};
}
function replaySelection(ctx){
 const p=ctx.params,id=p.get('purchase');
 if(!id||ctx.crew?.role&&ctx.crew.role!=='owner')return {reason:'Маршрут покупки доступен только владельцу для чека из выбранного периода.'};
 if(!ctx.crew?.role||['fuel_status','gps_status'].some(k=>ctx.data?.[k]==='loading')||ctx.data?.binding_status==='pending')
  return {pending:true,reason:'Сверяем выписку и автомобиль…'};
 const book=host.AtlasReports?.afterHoursFuel?.(ctx);
 if(book?.pending)return {pending:true,reason:'Сверяем выписку и автомобиль…'};
 if(!offHoursBucket(ctx,book)?.rows?.some(r=>String(r.id)===id))return {reason:'Чек не входит в покупки вне графика за выбранный период.'};
 const receipt=receiptSelection(ctx,id),replay=paymentReplay(ctx,receipt);
 if(!replay.trip){
  if(ctx.data?.month_status==='loading'&&receipt.allowGPS)return {pending:true,reason:'Сверяем время покупки с отчётом GPS…'};
  return replay;
 }
 if(p.get('date')!==replay.date||p.get('vehicle')!==replay.id||p.get('at')!==replay.trip.started_at||p.get('until')!==replay.trip.ended_at)
  return {reason:'Сохранённый интервал не совпадает с GPS и выпиской. Откройте маршрут из выбранной покупки заново.'};
 return replay;
}
const backToPurchase=(ctx,id)=>ctx.go('map',{origin:'off-hours-fuel',receipt:id});
function replayHeading(root,ctx,replay){
 const el=(tag,cls,s)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(s)n.textContent=s;return n};
 const top=el('header','am-atlas-head am-atlas-replay-head'),heading=el('div','am-atlas-heading');
 const action=el('button','a-btn am-atlas-back','К покупке');
 action.type='button';action.onclick=()=>backToPurchase(ctx,ctx.params.get('purchase'));
 const meta=replay.trip?[
  [replay.car.model||replay.car.name,replay.car.plate].filter(Boolean).join(' · '),replay.tx.station,
  replay.date.split('-').reverse().join('.')+' · '+clock(replay.from)+'–'+clock(replay.to)+' по Баку',
  replay.km.toLocaleString('ru-RU',{maximumFractionDigits:2})+' км по GPS',
  'Оплата '+clock(replay.at)+' · '+ctx.money(replay.tx.amount_azn)
 ].filter(Boolean).join(' · '):replay.reason;
 heading.append(el('h1','','Маршрут на момент покупки'),el('p','am-atlas-period',meta));top.append(heading,action);
 if(replay.trip)heading.append(el('p','am-atlas-period','Показан интервал поездки. Плеер ищет ближайший записанный GPS-замер к оплате, а не рисует точку по времени чека.'));
 root.replaceChildren(top);
}
function receiptPoint(points,at){
  if(!Number.isFinite(at)||!Array.isArray(points))return null;
  const candidates=points.filter(p=>geoOK(p)&&Math.abs(historicTime(p.recorded_at)-at)<=180000)
    .map(p=>({p,delta:Math.abs(historicTime(p.recorded_at)-at)})).sort((a,b)=>a.delta-b.delta);
  const a=candidates[0],b=candidates[1];
  if(!a||(b?.delta===a.delta&&(a.p.latitude!==b.p.latitude||a.p.longitude!==b.p.longitude)))return null;
  // Return just an observed fix (not a replay trace, interpolation, or
  // implied stop); its timestamp is always displayed separately from payment.
  const {latitude,longitude,recorded_at}=a.p;
  return {latitude,longitude,recorded_at};
}
function receiptMeters(p,q){
  const rad=Math.PI/180;
  const a=Math.sin((q.latitude-p.latitude)*rad/2)**2+Math.cos(p.latitude*rad)*Math.cos(q.latitude*rad)*Math.sin((q.longitude-p.longitude)*rad/2)**2;
  return Math.round(12742000*Math.asin(Math.sqrt(Math.min(1,a))));
}
function mountReceipt(root,ctx){
  const id=ctx.params?.get('receipt'),el=(tag,cls='',s='')=>{const n=document.createElement(tag);if(cls)n.className=cls;if(s)n.textContent=s;return n};
  const baku=new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Baku',day:'2-digit',month:'long',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
  const shell=el('section','am-receipt'),head=el('header','am-receipt-head'),kicker=el('small','','ИСТОРИЯ  /  ТОПЛИВО');
  const title=el('h1','','Чек на карте'),dates=el('p','am-receipt-date'),back=el('button','a-btn','К чеку'),content=el('div','am-receipt-content');
  back.type='button';back.onclick=()=>id?ctx.go('fuel',{receipt:id}):ctx.go('fuel');
  head.append(kicker,title,dates,back);shell.append(head,content);root.append(shell);
  let closed=false,version=0,ctrl,map,lastKey='',lastCrew=null;
  function row(parent,label,value){
    const line=el('div','am-receipt-row');line.append(el('dt','',label),el('dd','',value));parent.append(line);
  }
  const link=(label,url)=>{const a=el('a','',label);a.href=url;a.target='_blank';a.rel='noopener noreferrer';return a};
  const time=t=>Number.isFinite(t)?baku.format(t)+' · Баку':'Время не указано';
  async function refresh(force=false){
    const sel=receiptSelection(ctx,id),tx=sel.tx;
    const key=JSON.stringify([sel.reason,tx?.id,tx?.occurred_at,tx?.amount_azn,tx?.fuel_type,tx?.liters,tx?.station,tx?.vehicleId,tx?.vehicleAttribution,tx?.binding_source,tx?.binding_distance_m,tx?.binding_time_delta_seconds,sel.allowGPS]);
    if(!force&&key===lastKey&&lastCrew===ctx.crew)return;
    lastKey=key;lastCrew=ctx.crew;
    const token=++version,valid=()=>!closed&&version===token;
    ctrl?.abort();ctrl=new AbortController();const signal=ctrl.signal;
    map?.destroy?.();map=null;content.replaceChildren();
    if(!tx){dates.textContent='';content.append(el('p','am-receipt-note',sel.reason));return}
    const at=historicTime(tx.occurred_at);
    const item=typeof tx.fuel_type==='string'&&tx.fuel_type.trim()?tx.fuel_type.trim():'Товар не указан';
    const volume=Number.isFinite(tx.liters)&&tx.liters>0?' · '+tx.liters.toLocaleString('ru-RU',{maximumFractionDigits:3})+' л':'';
    dates.textContent=time(at)+' · '+(Number.isFinite(tx.amount_azn)?ctx.money(tx.amount_azn):'Сумма не указана')+' · '+item+volume+(sel.car?' · '+(sel.car.model||sel.car.plate):'');
    const stage=el('div','am-receipt-stage'),placeholder=el('p','am-receipt-placeholder','Сверяем станцию и доступность точек…'),legend=el('aside','am-receipt-legend');
    const stationTitle=el('h2','','АЗС из чека'),stationInfo=el('p','','Сверяем с каталогом АЗС…'),gpsTitle=el('h2','','Машина в момент покупки'),gpsInfo=el('p','','Проверяем доступность сигнала…'),detail=el('dl','am-receipt-list');
    stationTitle.className='am-dot-station';gpsTitle.className='am-dot-vehicle';
    legend.setAttribute('aria-live','polite');legend.append(stationTitle,stationInfo,gpsTitle,gpsInfo,detail);
    const credits=el('small','am-receipt-credit');credits.append(link('О карте','/city/NOTICE.txt'),el('span','',' · '),link('© OpenStreetMap','https://www.openstreetmap.org/copyright'));
    stage.append(placeholder,credits);content.append(stage,legend);
    let station=null,binding=null,point=null,stationPending=true,gpsPending=true;
    const paint=()=>{
      if(!valid())return;
      detail.replaceChildren();row(detail,'По чеку',String(tx.station||'АЗС не указана'));
      if(station?.address)row(detail,'Адрес станции',String(station.address));
      if(station?.attribution){row(detail,'Каталог АЗС',String(station.attribution));const url=String(station.sourceUrl||'');
        if(/^(?:https:\/\/www\.openstreetmap\.org\/(?:node|way|relation)\/\d+|https:\/\/www\.lukoil\.az\/az\/Suruculere\/Lokator)$/.test(url))detail.lastElementChild?.lastElementChild?.append(el('span','',' · '),link('Проверить источник',url));}
      if(station?.checkedAt&&/^\d{4}-\d{2}-\d{2}$/.test(station.checkedAt))row(detail,'Дата сверки каталога',station.checkedAt.split('-').reverse().join('.'));
      // This is the previously stored receipt binding, not a second vehicle fix.
      // A network-level match must never become a distance to the plotted branch.
      if(binding&&['near_network','at_station'].includes(binding.status)&&Number.isFinite(binding.distanceM)&&Number.isFinite(binding.timeDeltaSeconds)){
        const distance=binding.distanceM.toLocaleString('ru-RU',{maximumFractionDigits:1})+' м';
        const delta=binding.timeDeltaSeconds.toLocaleString('ru-RU',{maximumFractionDigits:1})+' с';
        row(detail,'Сохранённая сверка чека',binding.status==='at_station'?
          distance+' от АЗС из чека · разница по времени '+delta+'. Не подтверждает заправку.':
          distance+' от АЗС сети · разница по времени '+delta+'. Не установлено, что это станция на карте.');
      }
      if(point){const pt=historicTime(point.recorded_at),seconds=Math.round((pt-at)/1000),d=Math.abs(seconds);
        row(detail,'Время GPS',time(pt));row(detail,'Относительно чека',!d?'В ту же секунду':d+' с '+(seconds<0?'до покупки':'после покупки'))}
      if(station&&point){const m=receiptMeters(station,point);row(detail,'Между точками',m<1000?m+' м':(m/1000).toLocaleString('ru-RU',{maximumFractionDigits:1})+' км')}
      if(!station&&!point){placeholder.textContent=stationPending||gpsPending?'Проверяем доступные точки…':'Нет подтверждённых координат для карты. Причины указаны рядом.';return}
      if(!map){
        try{map=host.createFleetMap?.(stage)}catch{}
        if(!map){placeholder.textContent='Не удалось открыть карту. Данные сверки приведены рядом.';return}
        placeholder.hidden=true;
        const canvas=stage.querySelector('canvas[tabindex]');
        canvas?.setAttribute('aria-label','Карта одной операции. Стрелки перемещают карту; плюс и минус меняют масштаб.');
      }
      const car=sel.car,pins=[station,point].filter(Boolean);
      map.update({mode:'replay',selectedId:point?String(car.id):'',vehicles:point?[{id:car.id,plate_number:car.plate,model:car.raw?.model,position:point}]:[],point,track:[],groupBounds:pins});
      if(station)map.preview({...station,name:'АЗС · '+station.name},!!point);else map.fit();
    };
    const stationJob=async()=>{
      try{
        const svc=host.AtlasReceiptEvidence;
        const c=await svc.loadCatalog();const e=svc.describe(tx,c);
        if(!valid())return;
        binding=e.gps;
        if(e.place?.status==='matched'&&geoOK(e.place.station))station=e.place.station;
        stationInfo.textContent=station?(station.name+' · '+(e.place.label||'Точное совпадение в каталоге.')+' Это адрес станции, не позиция машины.'):(e.place?.label||'Для станции из чека нет однозначных координат.');
      }catch{if(valid())stationInfo.textContent='Каталог АЗС недоступен. Место покупки по координатам не подтверждено.'}
      if(valid()){stationPending=false;paint()}
    };
    const gpsJob=async()=>{
      try{
        if(!sel.car)gpsInfo.textContent='Для чека не подтверждена машина. Маркер GPS не показан.';
        else if(!sel.allowGPS)gpsInfo.textContent='Для этой машины точная позиция в таком просмотре закрыта. Трек не запрашивается; станция не заменяет маркер машины.';
        else if(!Number.isFinite(at))gpsInfo.textContent='Нет времени чека с часовым поясом: выбрать сигнал нельзя.';
        else{
          gpsInfo.textContent='Загружаем архив трекера за день покупки…';
          const vehicle=String(sel.car.id),day=ctx.day(at);
          const data=await host.fleetHistory.read(vehicle,day,{signal});
          if(!valid()||!receiptSelection(ctx,id).allowGPS)return;
          if(String(data?.vehicle_id)===vehicle&&data?.date===day)point=receiptPoint(data.track.filter(p=>ctx.day(p.recorded_at)===day),at);
          gpsInfo.textContent=point?'Показан ближайший замер трекера, а не положение в точную секунду оплаты. Один замер не доказывает заправку.':'В архиве нет однозначного замера в пределах трёх минут от оплаты. Позиция неизвестна.';
        }
      }catch{if(valid())gpsInfo.textContent='Архив GPS за день чека сейчас недоступен. Текущую позицию вместо него не показываем.'}
      if(valid()){gpsPending=false;paint()}
    };
    await Promise.all([stationJob(),gpsJob()]);
  }
  const sync=()=>queueMicrotask(()=>{if(!closed)refresh()});
  refreshMembership=crew=>{ctx.crew=crew;refresh(true)};
  host.addEventListener('dewalla-snapshot',sync);refresh();
  return ()=>{closed=true;version++;ctrl?.abort();map?.destroy?.();refreshMembership=null;host.removeEventListener('dewalla-snapshot',sync)};
}

// This workspace is keyed by financial receipts, never by the last fleet fix.
// Public landmarks may be plotted together. An archive lookup requires an
// explicit selection, the matching scoped receipt, and its own route permission.
function mountPaymentAtlas(root,ctx){
 const el=(tag,cls='',s='')=>{const n=document.createElement(tag);if(cls)n.className=cls;if(s)n.textContent=s;return n};
 const btn=(cls,label,fn)=>{const b=el('button',cls,label);b.type='button';b.onclick=fn;return b};
 const dateFmt=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric',timeZone:'Asia/Baku'});
 const clockFmt=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',hour12:false,timeZone:'Asia/Baku'});
 const clk=t=>Number.isFinite(t)?clockFmt.format(t):'Время неизвестно';
 const dt=t=>Number.isFinite(t)?dateFmt.format(t):'Дата неизвестна';
 const dayLabel=d=>/^\d{4}-\d{2}-\d{2}$/.test(d||'')?String(d).split('-').reverse().join('.'):'—';
 const fraction=n=>n.toLocaleString('ru-RU',{maximumFractionDigits:3});
 const carName=c=>c?[c.model||c.name,c.plate].filter(Boolean).join(' · ')||'Автомобиль без названия':'Машина не подтверждена';
 const counts=n=>n+' '+(n%100>=11&&n%100<=14?'покупок':n%10===1?'покупка':n%10>=2&&n%10<=4?'покупки':'покупок');
 const shell=el('section','am-atlas'),header=el('header','am-atlas-head'),h=el('div','am-atlas-heading');
 const period=el('p','am-atlas-period');h.append(el('h1','','Покупки вне графика'),period);
 const back=btn('a-btn am-atlas-back','К обзору',()=>ctx.go('overview'));
 header.append(h,back);shell.append(header);root.replaceChildren(shell);
 let requested=ctx.params?.get('receipt')||'',selected='',rows=[],scope=null,lookup=new Map(),buttons=new Map(),preflight='',priorCrew;
 let tripsByCar=new Map();
 let token=0,catalogToken=0,closed=false,ctrl=null,map=null,point=null,stop=null,observedState='',catalogState='loading',lastFrame='';
 const layout=el('div','am-atlas-layout'),stage=el('div','am-atlas-stage am-receipt-stage'),empty=el('p','am-receipt-placeholder');
 const rail=el('aside','am-atlas-rail'),summary=el('div','am-atlas-summary'),list=el('div','am-atlas-events'),detail=el('article','am-atlas-case');
 const guide=el('small','am-atlas-guide');
 const tools=el('div','am-atlas-tools'),credits=el('small','am-receipt-credit');
 const link=(title,url)=>{const a=el('a','',title);a.href=url;a.target='_blank';a.rel='noopener noreferrer';return a};
 credits.append(link('© OpenStreetMap','https://www.openstreetmap.org/copyright'),el('span','',' · '),link('О карте','/city/NOTICE.txt'));
 const fit=btn('am-atlas-fit','Все точки',()=>{if(selected)choose('');else map?.fit()});
 const zoomOut=btn('am-atlas-zoom','−',()=>map?.zoom(-1)),zoomIn=btn('am-atlas-zoom','+',()=>map?.zoom(1));
 zoomOut.setAttribute('aria-label','Уменьшить масштаб');zoomIn.setAttribute('aria-label','Увеличить масштаб');
 tools.append(fit,zoomOut,zoomIn);stage.append(empty,tools,credits);
 list.setAttribute('aria-label','Покупки от новых к старым');detail.setAttribute('aria-label','Выбранная покупка');
 rail.append(summary,list,detail);layout.append(stage,rail);shell.append(layout);
 const choices=()=>rows.find(x=>x.id===selected);
 const fresh=(v)=>!closed&&token===v;
 function renderMap(){
  const sel=choices(),pins=[];
  for(const r of rows){const st=lookup.get(r.id)?.place?.station;
   if(st&&lookup.get(r.id).place.status==='matched'&&geoOK(st))pins.push({id:r.id,name:String(r.tx.station||'АЗС'),latitude:st.latitude,longitude:st.longitude,active:r.id===selected})}
  const p=sel&&sel.allowGPS?point:null;
  const active=pins.find(k=>k.active);
  const focusBounds=sel?[active,p].filter(Boolean):pins;
  const bounds=focusBounds.length?focusBounds:pins; // Keep other verified landmarks visible, not substitutes for this receipt.
  empty.hidden=false;
  if(!bounds.length){
   const msg=scope?.blocked||(!rows.length?scope?.empty:(catalogState==='loading'?'Сверяем станции с каталогом…':observedState==='loading'?'Сверяем время с GPS…':'Подтверждённых точек для этого выбора нет.'));
   empty.textContent=msg||'Нет подтверждённых точек.';map?.destroy?.();map=null;lastFrame='';
   tools.hidden=true;return;
  }
  tools.hidden=false;
  if(!map){
   try{map=host.createFleetMap?.(stage,{selectReceipt:id=>{if(rows.some(r=>r.id===id))choose(id)}})}catch{}
   if(!map){empty.textContent='Карта не загрузилась. Сведения о покупках остаются доступны.';return}
   stage.querySelector('canvas[tabindex]')?.setAttribute('aria-label','Карта покупок. Стрелки для перемещения, плюс и минус для масштаба.');
  }
  empty.hidden=true;
  const frame=JSON.stringify([selected,bounds.map(b=>[b.latitude,b.longitude])]);
  map.update({mode:'replay',selectedId:p?String(sel.car.id):'',vehicles:p?[{id:sel.car.id,plate_number:sel.car.plate,model:sel.car.raw?.model,position:p}]:[],track:[],point:p,receiptPins:pins,groupBounds:bounds});
  if(lastFrame!==frame){map.fit();lastFrame=frame}
 }
 function fact(parent,label,body){
  const box=el('div','am-atlas-fact');box.append(el('small','',label),el('p','',body));parent.append(box)
 }
 function paintCase(){
  const r=choices();
  guide.textContent=r?'Метка у покупки показывает АЗС из чека, а не позицию машины.':'Метки — АЗС из чеков. Выберите покупку, чтобы сверить машину.';
  for(const [id,b] of buttons)b.setAttribute('aria-pressed',String(id===selected));
  detail.hidden=!r;
  if(!r){detail.replaceChildren();renderMap();return}
  const previouslyOpen=detail.querySelector('.am-atlas-sources')?.open||false;
  const focusReplay=document.activeElement&&detail.querySelector('.am-atlas-replay')===document.activeElement;
  detail.replaceChildren();
  const {tx,car}=r,at=historicTime(tx.occurred_at),ev=lookup.get(r.id),st=ev?.place?.status==='matched'&&geoOK(ev.place.station)?ev.place.station:null;
  const facts=el('div','am-atlas-facts'),sources=el('details','am-atlas-sources');sources.open=previouslyOpen;
  const title=el('h2','am-atlas-case-title',String(tx.station||'Станция не указана'));
  detail.append(title,
   el('p','am-atlas-case-meta',dt(at)+' · '+clk(at)+' по Баку · '+carName(car)));
  const seen=car?tripsByCar.get(String(car.id))||[]:[];
  const replay=paymentReplay(ctx,r,seen),route=el('section','am-atlas-route');
  const routeCopy=el('div','am-atlas-route-copy');
  if(replay.trip){
   routeCopy.append(el('strong','',clk(replay.from)+'–'+clk(replay.to)+' по Баку'),el('small','','Зафиксированный интервал GPS, в который попала оплата.'));
   const play=btn('a-btn am-atlas-replay','Маршрут на момент покупки',()=>{
    const current=choices();if(closed||current?.id!==r.id)return;
    const live=paymentReplay(ctx,receiptSelection(ctx,r.id));
    const book=host.AtlasReports?.afterHoursFuel?.(ctx);
    if(!live.trip||book?.pending||!offHoursBucket(ctx,book)?.rows?.some(row=>String(row.id)===r.id)){refresh(true);return}
    ctx.go('map',{origin:'off-hours-replay',purchase:r.id,vehicle:live.id,date:live.date,at:live.trip.started_at,until:live.trip.ended_at});
   });
   route.append(routeCopy,play);
  }else{
   routeCopy.append(el('strong','','Маршрут на момент покупки'),el('small','am-atlas-replay-note',replay.reason));
   route.append(routeCopy);
  }
  detail.append(route);
  fact(facts,'Оплата',(Number.isFinite(tx.amount_azn)?ctx.money(tx.amount_azn):'Сумма неизвестна')+(tx.fuel_type?' · '+(host.AtlasFuel?.isDieselLabel?.(tx.fuel_type)?'Дизель':tx.fuel_type):' · Товар не указан')+(Number.isFinite(tx.liters)&&tx.liters>0?' · '+fraction(tx.liters)+' л':''));
  fact(facts,'АЗС по чеку',st?('Точка по справочнику '+(st.source==='lukoil_locator'?'LUKOIL':st.attribution||'АЗС')+(st.address?' · '+st.address:'')):catalogState==='loading'?'Сверяем точку станции…':ev?.place?.label||'Координаты станции не подтверждены.');
  let state=!car?'Машина не подтверждена.':!r.allowGPS?'Точная позиция закрыта вне разрешённого маршрута.':observedState==='loading'?'Сверяем время с трекером…':observedState==='error'?'Архив GPS недоступен.':point?('Замер в '+clk(historicTime(point.recorded_at))+' по Баку.'): 'Нет однозначного замера в пределах трёх минут от оплаты.';
  if(point)state+=stop?' Несколько близких GPS-замеров с '+clk(historicTime(stop.startedAt))+' до '+clk(historicTime(stop.endedAt))+'.':' Длительность стоянки неизвестна.';
  fact(facts,'Машина по GPS',state);
  const tripbox=el('section','am-atlas-trips'),tripList=el('div','am-atlas-trip-list');
  tripbox.append(el('h3','','Поездки вне графика в этот день'));
  const episodes=seen.filter(e=>ctx.day(e.from)===tx.day&&ctx.day(historicTime(e.to)-1)===tx.day);
  const tripLine=e=>{
   const a=historicTime(e.from),b=historicTime(e.to),line=el('p','am-atlas-trip');
   line.append(el('strong','',clk(a)+'–'+clk(b)),el('span','',' · '+fraction(e.km)+' км'));
   if(a<=at&&at<b)line.append(el('small','',' · Время оплаты попало в интервал; место покупки этим не подтверждено.'));
   return line;
  };
  if(!episodes.length)tripList.append(el('p','','Для этой машины в сводке нет однозначных интервалов на эту дату.'));
  else{
   const within=episodes.find(e=>historicTime(e.from)<=at&&at<historicTime(e.to));
   const ordered=within?[within,...episodes.filter(e=>e!==within)]:episodes;
   for(const e of ordered.slice(0,2))tripList.append(tripLine(e));
   if(ordered.length>2){const more=el('details','am-atlas-more-trips');more.append(el('summary','','Другие интервалы ('+(ordered.length-2)+')'));for(const e of ordered.slice(2))more.append(tripLine(e));tripList.append(more)}
  }
  tripbox.append(tripList);
  sources.append(el('summary','','Источники и точность'));
  if(ev?.gps&&['near_network','at_station'].includes(ev.gps.status)&&Number.isFinite(ev.gps.distanceM)&&Number.isFinite(ev.gps.timeDeltaSeconds)){
   const exact=ev.gps.status==='at_station';
   fact(sources,'Сохранённая сверка',fraction(ev.gps.distanceM)+' м от '+(exact?'АЗС из чека':'АЗС сети')+' · разница '+fraction(ev.gps.timeDeltaSeconds)+' с.'+(exact?' Это не подтверждает заправку.':' Совпадение именно с этой станцией не доказано.'));
  }
  if(r.row.reasonLabel)sources.append(el('p','','График: '+r.row.reasonLabel+(r.row.actualLabel?' · '+r.row.actualLabel:'')));
  if(st){
   const verified=dayLabel(st.checkedAt);
   sources.append(el('p','',(st.attribution||'Каталог станций')+(verified==='—'?'':' · проверен '+verified)));
   if(/^(?:https:\/\/www\.lukoil\.az\/az\/Suruculere\/Lokator|https:\/\/www\.openstreetmap\.org\/(?:node|way|relation)\/\d+)$/.test(String(st.sourceUrl||'')))sources.append(link('Открыть источник',st.sourceUrl));
  }
  if(point){const t=historicTime(point.recorded_at);
   sources.append(el('p','','GPS: '+new Date(t).toLocaleString('ru-RU',{timeZone:'Asia/Baku'})+' по Баку · разница '+Math.round(Math.abs(t-at)/1000)+' с'+(st?' · расстояние до точки АЗС '+receiptMeters(st,point)+' м':'')+'.'))}
  sources.append(el('p','','Время оплаты не устанавливает, сколько машина стояла. Маркер АЗС — не позиция автомобиля.'));
  detail.append(facts,tripbox,sources,btn('a-btn am-atlas-receipt','Открыть чек',()=>ctx.go('fuel',{receipt:r.id})));
  if(focusReplay)detail.querySelector('.am-atlas-replay')?.focus({preventScroll:true});
  renderMap();
 }
 function safeUrl(){
  if(!host.history?.replaceState||!host.location?.href)return;
  try{const u=new URL(host.location.href);if(u.searchParams.get('view')!=='map'||u.searchParams.get('origin')!=='off-hours-fuel')return;
   if(selected)u.searchParams.set('receipt',selected);else u.searchParams.delete('receipt');
   host.history.replaceState(host.history.state,'',u.pathname+u.search+u.hash);
   if(ctx.params){if(selected)ctx.params.set('receipt',selected);else ctx.params.delete('receipt')}
  }catch{}
 }
 function choose(id,force=false){
  if(closed||(!force&&id===selected))return;
  if(id&&!rows.some(r=>r.id===id))return;
  selected=id;if(!requested)safeUrl();point=null;stop=null;const version=++token;ctrl?.abort();ctrl=null;observedState='';
  const r=choices();if(!r||!r.allowGPS||!Number.isFinite(historicTime(r.tx.occurred_at))){paintCase();return}
  observedState='loading';paintCase();
  const controller=ctrl=new AbortController(),at=historicTime(r.tx.occurred_at),day=ctx.day(at),vehicle=String(r.car.id);
  (async()=>{
   try{
    const data=await host.fleetHistory.read(vehicle,day,{signal:controller.signal});
    if(!fresh(version)||!receiptSelection(ctx,r.id).allowGPS)return;
    if(String(data?.vehicle_id)===vehicle&&data.date===day&&Array.isArray(data.track)){
     const samples=data.track.filter(p=>ctx.day(p.recorded_at)===day);
     point=receiptPoint(samples,at);if(point)stop=host.AtlasReceiptEvidence?.stationaryNearReceipt?.(samples,at)||null;
    }
    observedState='done';
   }catch{if(fresh(version))observedState='error'}
   if(fresh(version))paintCase();
  })();
 }
 function refresh(force=false){
  if(closed)return;
  const owner=ctx.crew?.role==='owner';
  const book=owner?host.AtlasReports?.afterHoursFuel?.(ctx):null,bucket=offHoursBucket(ctx,book);
  const pending=!!book?.pending,raw=owner&&!pending&&Array.isArray(bucket?.rows)?bucket.rows:[];
  const ids=new Set(),next=[];
  for(const row of raw){
   const id=String(row.id??'');if(!id||ids.has(id))continue;ids.add(id);
   const sel=receiptSelection(ctx,id);if(!sel.tx)continue;next.push({id,row,...sel});
  }
  next.sort((a,b)=>historicTime(b.tx.occurred_at)-historicTime(a.tx.occurred_at));
  const trips=new Map();if(owner&&next.length){
   const relevant=new Set(next.filter(r=>r.car).map(r=>String(r.car.id)));
   for(const v of host.AtlasJourney?.afterHoursSummary?.(ctx)?.rows||[])if(relevant.has(String(v.id)))trips.set(String(v.id),v.episodes||[]);
  }
  const signature=JSON.stringify([[...trips].map(([id,es])=>[id,es.map(e=>[e.from,e.to,e.km,e.routeAllowed])]),owner,pending,ctx.from,ctx.to,ctx.carId,book?.complete,bucket?.amount,book?.assumption,
   next.map(({id,tx:t,row:s,allowGPS,car:c})=>[id,t.occurred_at,t.amount_azn,t.station,t.fuel_type,t.liters,t.vehicleId,t.vehicleAttribution,t.binding_source,t.binding_distance_m,t.binding_time_delta_seconds,c?.model,c?.plate,allowGPS,s.reasonLabel,s.actualLabel])]);
  if(!force&&priorCrew===ctx.crew&&preflight===signature)return;preflight=signature;priorCrew=ctx.crew;
  const load=++catalogToken;rows=next;tripsByCar=trips;buttons.clear();lookup.clear();point=null;stop=null;
  const current=ctx.cars?.find(c=>String(c.id)===String(ctx.carId));
  period.textContent=dayLabel(ctx.from)+' — '+dayLabel(ctx.to)+' · '+(ctx.carId?carName(current):'Весь парк')+' · время Баку';
  const blocked=!owner?'Карта покупок доступна только владельцу.':pending?'Сверяем чеки с машинами…':null;
  const emptyMessage=blocked||(bucket?.count&&!rows.length?'Для этих операций нет однозначных идентификаторов.':book?.complete?'Нет подтверждённых покупок вне графика за этот период.':'Нет полученных покупок вне графика. Полнота выписки не подтверждена.');
  scope={blocked,empty:emptyMessage};
  summary.replaceChildren();list.replaceChildren();
  if(blocked||!rows.length)summary.append(el('p','',emptyMessage));
  else{
   const sum=Number.isFinite(bucket?.amount)?ctx.money(bucket.amount):'Сумма неизвестна';
   if(raw.length!==rows.length)summary.append(el('small','','Часть чеков нельзя открыть однозначно.'));
   summary.append(el('strong','',sum),el('span','',counts(bucket.count||raw.length)));
   if(book.assumption?.start&&bucket.provisionalCount)summary.append(el('small','','Расчётный график '+book.assumption.start+'–'+book.assumption.end));
   summary.append(guide);
   for(const r of rows){
    const at=historicTime(r.tx.occurred_at),b=btn('am-atlas-event','',()=>choose(r.id));
    b.setAttribute('data-receipt-event',r.id);
    b.append(el('time','am-atlas-clock',dt(at)+' · '+clk(at)),el('strong','am-atlas-amount',Number.isFinite(r.tx.amount_azn)?ctx.money(r.tx.amount_azn):'—'),
      el('span','am-atlas-car',carName(r.car)),el('span','am-atlas-place',r.tx.station||'Станция не указана'));list.append(b);buttons.set(r.id,b);
   }
  }
  catalogState=rows.length?'loading':'done';
  const wanted=requested||selected;if(rows.some(r=>r.id===wanted)){selected=wanted;requested=''}else selected='';
  const receiving=!owner||pending||ctx.data?.fuel_status==='loading'||!Array.isArray(ctx.data?.refuels);
  if(rows.length||!receiving)requested='';
  if(wanted&&!selected&&owner&&!receiving)summary.append(el('small','','Выбранный чек не входит в этот срез.'));
  choose(selected,true);
  if(!rows.length)return;
  const service=host.AtlasReceiptEvidence;
  (async()=>{
   try{const cat=await service.loadCatalog();if(closed||load!==catalogToken)return;
    for(const r of rows)lookup.set(r.id,service.describe(r.tx,cat));
    catalogState='done';
   }catch{if(closed||load!==catalogToken)return;catalogState='error'}
   if(!closed&&load===catalogToken)paintCase();
  })();
 }
 const sync=()=>queueMicrotask(()=>refresh());
 const key=e=>{if(e.key==='Escape'&&selected){const id=selected;choose('');buttons.get(id)?.focus?.()}};
 host.addEventListener('dewalla-snapshot',sync);host.addEventListener('keydown',key);
 refreshMembership=crew=>{ctx.crew=crew;refresh(true)};refresh();
 return ()=>{closed=true;token++;catalogToken++;ctrl?.abort();map?.destroy?.();refreshMembership=null;host.removeEventListener('dewalla-snapshot',sync);host.removeEventListener('keydown',key)};
}

// A deliberate click on a recorded business day uses the existing owner's
// historical "Весь день" scope, not permission to inspect a live position or
// the more narrowly protected automatic off-hours receipt route.
function shiftDaySelection(ctx){
  const p=ctx.params,day=p.get('date'),id=p.get('vehicle'),key=p.get('shiftday');
  const invalid={reason:'Этот день не найден для выбранной машины и периода. Откройте его из истории смен.'};
  const validDate=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
  if(!id||!validDate(day)||key!=='calculated:'+id+':'+day||!validDate(ctx.from)||!validDate(ctx.to)||day<ctx.from||day>ctx.to||
     (ctx.today&&day>ctx.today)||(ctx.carId&&String(ctx.carId)!==id)||p.get('shiftBackCar')!==(String(ctx.carId||'*')))return invalid;
  if(!ctx.crew?.role)return {pending:true,reason:'Проверяем доступ к истории…'};
  if(ctx.crew.role!=='owner')return {reason:'История поездок доступна только владельцу.'};
  if(!Array.isArray(ctx.crew.calculatedShifts)||!Array.isArray(ctx.crew.drivers)||!Array.isArray(ctx.crew.shifts))return {reason:'История рабочих дней ещё не получена.'};
  const same=ctx.crew.calculatedShifts.filter(r=>r&&(r.id===key||(String(r.vehicleId)===id&&r.day===day)));
  if(same.length!==1)return invalid;
  const row=same[0],clockOK=t=>typeof t==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t);
  if(row.id!==key||String(row.vehicleId)!==id||row.day!==day||row.inferred!==true||row.source!=='gps_daily'||
     !clockOK(row.plannedStart)||!clockOK(row.plannedEnd)||(row.timezone&&row.timezone!=='Asia/Baku'))return invalid;
  const matches=(ctx.cars||[]).filter(c=>String(c.id)===id&&c.raw?.id!=null&&String(c.raw.id)===id);
  if(matches.length!==1)return {row,reason:ctx.data?.gps_status==='loading'?'Сверяем машину с реестром GPS…':'Машина не найдена в доступном реестре GPS. Подставлять другой трекер нельзя.'};
  if(!membership(ctx.crew,{mode:'all'}).includeDate(id,day))return invalid;
  const from=mid(day),to=from+86400000;
  let trip=null;
  if(p.has('at')||p.has('until')){
    const a=historicTime(p.get('at')),b=historicTime(p.get('until'));
    if(!Number.isFinite(a)||!Number.isFinite(b)||a<from||b>to||a>=b)return invalid;
    const episodes=host.AtlasJourney?.dayEvidence?.(ctx,row)?.episodes?.filter(t=>historicTime(t.from)===a&&historicTime(t.to)===b)||[];
    if(episodes.length!==1)return {row,reason:'В доступном отчёте GPS такой поездки нет. Выберите поездку из карточки дня.'};
    trip={started_at:episodes[0].from,ended_at:episodes[0].to,distance_km:episodes[0].km};
  }
  return {kind:'shift-day',row,id,date:day,from,to,at:null,trip,car:matches[0]};
}
function shiftDayPolicy(ctx,selected){
  const permit=()=>{const now=shiftDaySelection(ctx);return now.kind==='shift-day'&&now.id===selected.id&&now.date===selected.date};
  const {id,date,from,to}=selected;
  return {restricted:()=>true,
    includeDate:(vehicle,d)=>String(vehicle)===id&&d===date&&permit(),
    clip:(vehicle,track)=>String(vehicle)===id&&permit()?(track||[]).filter(p=>{const t=historicTime(p.recorded_at);return from<=t&&t<to}):[],
    scope:data=>{
      const vehicles=permit()?(data.vehicles||[]).filter(v=>String(v.id)===id).map(v=>({...v,position:null,track:[],
        days:(v.days||[]).filter(d=>d.date===date),trips:(v.trips||[]).filter(t=>{const a=historicTime(t.started_at),b=historicTime(t.ended_at);return from<=a&&a<b&&b<=to})
      })):[];
      return {...data,vehicles,refuels:[]};
    }
  };
}
function mountShiftDay(root,ctx){
  let detached,stop=false,previous=null,body='',hero,meta,title,numbers,back;
  const el=(tag,cls,text)=>{const node=document.createElement(tag);node.className=cls;if(text!=null)node.textContent=text;return node};
  const sync=()=>{
    if(stop)return;
    const s=shiftDaySelection(ctx),valid=s.kind==='shift-day';
    const key=valid?JSON.stringify([s.id,s.date,s.trip?.started_at,s.trip?.ended_at]):s.reason;
    if(key!==previous){
      detached?.();detached=null;previous=key;body='';
      hero=el('header','am-day-hero');const heading=el('div','am-day-lead');
      title=el('h2','am-day-title');meta=el('p','am-day-desc');meta.setAttribute('role','status');
      numbers=el('div','am-day-figures');back=el('button','a-btn am-day-back','К смене');back.type='button';
      back.onclick=()=>{
        const now=shiftDaySelection(ctx),person=ctx.params.get('shiftBackPerson');
        // Restore only the driver's explicitly selected filter while it still resolves to
        // this vehicle. Never infer a driver from a GPS day or use it to grant map access.
        const keepPerson=!!(now.row&&person&&host.AtlasShifts?.driverVehicleLink?.(ctx,person)===String(now.row.vehicleId));
        ctx.go('shifts',{...(now.row?{calculated:now.row.id}:{}),...(ctx.params.get('shiftBackStatus')==='gps'?{status:'gps'}:{}),
          ...(keepPerson?{person}:{})});
      };
      heading.append(el('span','am-day-eyebrow','ИСТОРИЯ СМЕН'),title,meta);
      hero.append(heading,numbers,back);root.replaceChildren(hero);
      if(valid)detached=mountMonitor(root,ctx,s);
    }
    // Changes to a summary or a receipt update only the heading, not playback.
    const ev=valid?host.AtlasJourney?.dayEvidence?.(ctx,s.row):null;
    const fmt=n=>Number.isFinite(n)?n.toLocaleString('ru-RU',{maximumFractionDigits:2}):null;
    const km=ev?.dailyKm;
    const figure=(value,label)=>{const n=el('div','am-day-figure');n.append(el('strong','',value),el('span','',label));return n};
    const label=(s.row?.day||'').split('-').reverse().join('.');
    const next=JSON.stringify([label,s.reason,s.car?.model,s.car?.plate,s.row?.plannedStart,s.row?.plannedEnd,km,ev?.receiptAmount,ev?.completeFuel]);
    if(body!==next){body=next;
      title.textContent=valid?'Карта дня · '+label:'Карта дня';
      meta.textContent=valid?[s.car.model,s.car.plate,'По графику '+s.row.plannedStart+'–'+s.row.plannedEnd+' · Баку'].filter(Boolean).join('  ·  '):s.reason;
      const facts=[];
      if(valid){
        if(Number.isFinite(km)&&km>=0)facts.push(figure(fmt(km)+' км','Пробег GPS за день'));
        if(Number.isFinite(ev?.receiptAmount))facts.push(figure(ctx.money(ev.receiptAmount),ev.completeFuel?'Покупки за день':'По доступным чекам'));
      }
      numbers.replaceChildren(...facts);
    }
    refreshMembership=crew=>{ctx.crew=crew;sync()};
  };
  const change=()=>queueMicrotask(sync);
  host.addEventListener('dewalla-snapshot',change);sync();
  return ()=>{stop=true;host.removeEventListener('dewalla-snapshot',change);detached?.();refreshMembership=null};
}
function mount(root,ctx){
  if(ctx.params?.get('origin')==='shift-day')return mountShiftDay(root,ctx);
  if(ctx.params?.get('origin')==='off-hours-fuel')return mountPaymentAtlas(root,ctx);
  if(ctx.params?.get('origin')==='off-hours-replay'){
    let closed=false,detached=null,key='';
    const start=()=>{
      if(closed)return;
      const replay=replaySelection(ctx),next=replay.trip?
        JSON.stringify([replay.id,replay.date,replay.from,replay.to,replay.at,replay.km,replay.tx.station,replay.tx.amount_azn]):
        replay.reason;
      if(key===next)return;key=next;detached?.();detached=null;
      replayHeading(root,ctx,replay);
      if(replay.trip)detached=mountMonitor(root,ctx,replay);
      else refreshMembership=crew=>{ctx.crew=crew;start()};
    };
    const sync=()=>queueMicrotask(start);
    // Wait for the actual statement and trip sources on a cold deep link.
    // Revoke an existing replay if its assignment, receipt or trip changes.
    host.addEventListener('dewalla-snapshot',sync);start();
    return ()=>{closed=true;host.removeEventListener('dewalla-snapshot',sync);detached?.();refreshMembership=null};
  }
  if(ctx.params?.has('receipt')||ctx.params?.get('origin')==='receipt-evidence')return mountReceipt(root,ctx);
  return mountMonitor(root,ctx);
}
function mountMonitor(root,ctx,replay=null){
  if(ctx.crew?.role&&ctx.crew.role!=='owner'){root.textContent='Доступ к маршрутам есть только у владельца.';return}
  const origin=ctx.params?.get('origin')==='outside-trip';
  const requestedCar=origin?ctx.cars?.find(c=>String(c.id)===ctx.params.get('vehicle')):null;
  if(origin&&(!requestedCar||!host.AtlasJourney?.mayOpenRoute?.(ctx.crew,requestedCar))){
    root.textContent='Доступна только сводка. Вне рабочего времени точный маршрут этой машины не открывается.';return;
  }
  if(!host.fleetMonitor?.attach){
    if(!replay)root.textContent='Не удалось запустить карту. Обновите страницу.';
    else{const n=document.createElement('p');n.textContent='Не удалось запустить плеер GPS. Обновите страницу.';root.append(n)}
    return;
  }
  const dialog=by('sources');
  const home=dialog.parentNode,after=dialog.nextSibling;
  const restore=[],flow={};
  function move(node,parent,before=null){
    const from=node.parentNode,next=node.nextSibling;
    restore.unshift(()=>from.insertBefore(node,next?.parentNode===from?next:null));
    parent.insertBefore(node,before);
  }
  function relabel(id,name){
    const text=by(id).lastChild;
    const original=text.textContent;
    restore.unshift(()=>text.textContent=original);
    text.textContent=name;
  }
  function fragment(id,html,where='beforeend'){
    const n=by(id);
    n.insertAdjacentHTML(where,html);
    const child=where==='beforeend'?n.lastElementChild:where==='afterbegin'?n.firstElementChild:n.previousElementSibling;
    restore.unshift(()=>child.remove());
    return child;
  }
  dialog.classList.add('atlas-map');
  if(replay)dialog.dataset.purchaseReplay='true';
  const isShiftDay=replay?.kind==='shift-day';
  if(isShiftDay)dialog.dataset.shiftDay='true';
  dialog.setAttribute('role','region');
  dialog.setAttribute('aria-label','Мониторинг GPS');
  root.append(dialog);
  relabel('sl-hourly','Сейчас');
  relabel('sl-today-btn','История');
  relabel('show-gps','Машина');
  const p=ctx.params;
  const saved=replay?null:host.history?.state?.atlasMap;
  const shift=replay?null:ctx.crew?.shifts?.find(s=>s.id===p.get('shift'));
  const opts={mode:replay?'all':saved?.mode||(shift||p.get('scope')==='shifts'?'shifts':'all')};
  let activeCrew=ctx.crew;
  const permitReplay=()=>isShiftDay?shiftDaySelection(ctx).kind==='shift-day':replay&&receiptSelection(ctx,p.get('purchase')).allowGPS;
  function guardedPolicy(crew){
    const base=membership(crew,opts);
    if(!replay)return base;
    if(isShiftDay)return shiftDayPolicy(ctx,replay);
    return {...base,
      scope:data=>({...data,vehicles:permitReplay()?(data.vehicles||[]).filter(v=>String(v.id)===replay.id)
        .map(v=>({...v,position:null,track:[],trips:(v.trips||[]).filter(t=>historicTime(t.started_at)===replay.from&&historicTime(t.ended_at)===replay.to)})):[]}),
      includeDate:(id,date)=>permitReplay()&&String(id)===replay.id&&date===replay.date,
      clip:(id,track)=>permitReplay()&&String(id)===replay.id?(track||[]).filter(t=>{const at=stamp(t);return at>=replay.from&&at<=replay.to}):[]
    };
  }
  const policy=guardedPolicy(activeCrew);
  drawBreakdown=(el,day,id)=>breakdown(el,day,id,activeCrew);
  const daySplit=fragment('sl-day','<div class="am-breakdown" id="am-breakdown" hidden></div>');
  const monthButton=by('show-month');
  relabel('show-month','Отчёт за 30 дней');
  move(monthButton,by('sl-period'),by('sl-calendar'));
  const filter=fragment('sl-period','<div id="am-scope" role="group" aria-label="Отрезок маршрута"><button type="button" id="am-entire" title="Все точки трекера за выбранную дату в Баку">Весь день</button><button type="button" id="am-work" title="Только точки в пределах зарегистрированных смен">По сменам</button></div>');
  const entire=by('am-entire'),work=by('am-work');
  const setScope=(mode,force=false)=>{
    if(opts.mode===mode&&!force)return;
    opts.mode=mode;
    host.fleetMonthScopeRefresh?.();
    return flow.api.refreshScope(true);
  };
  entire.onclick=()=>setScope('all',flow.span);
  work.onclick=()=>setScope('shifts',flow.span);
  const whole=by('sl-whole'),priorWhole=whole.onclick;
  whole.onclick=()=>setScope('all',true);
  restore.unshift(()=>whole.onclick=priorWhole);
  monthScope=isShiftDay?policy.scope:activeCrew?.role==='owner'?null:policy.scope;
  host.fleetMonthScopeRefresh?.();
  const bar=fragment('sl-stage','<div class="am-roster" id="am-roster"><button id="am-fleet" aria-pressed="false" title="Открыть синхронное воспроизведение дня парка">'+ctx.icon('layers',19)+'<span>День парка</span></button></div>','afterbegin');
  move(by('sl-vehicles'),bar);
  move(by('sl-period'),by('sl-head'),by('gps-status'));
  move(by('sl-message'),by('sl-head'));
  move(by('sl-retry'),by('sl-head'));
  const focus=fragment('sl-rail','<div id="am-focus" hidden></div>','afterbegin');
  const monthlyInfo=fragment('fleet-month','<p id="am-month-note" hidden>Итоги GPS включают все сутки по времени Баку. Выберите столбец, чтобы открыть день.</p>');
  const exportLink=fragment('fm-body','<button id="am-export" type="button">Сводка по сменам и экспорт</button>');
  exportLink.onclick=()=>{
    const report=host.fleetMonthRange?.();
    if(report)ctx.go('reports',{report:'gps',...report});
  };
  const privacy=fragment('sl-no-data','<p id="am-privacy" hidden>Маршруты доступны только во время смен.</p>','beforebegin');
  const expand=fragment('sl-camera','<button id="am-expand" aria-label="Развернуть карту" title="Развернуть карту">'+ctx.icon('maximize-2',17)+'</button>');
  fragment('sl-rail','<section id="am-summary"><h3>День парка</h3><p>Все машины на одной шкале времени. Насыщенная линия показывает движение, светлая — остановки.</p><div id="am-rows"></div><p>Метка показывает последнее измерение за 3 минуты. Пропуски оставлены пустыми. Выберите машину для просмотра её маршрута.</p></section>','afterbegin');
  fragment('sl-stage','<div id="am-timeline"><div class="am-line"><b id="am-clock"></b><span>Баку</span><span id="am-count"></span><select id="am-rate" aria-label="Скорость воспроизведения парка"><option value="1">1×</option><option value="10">10×</option><option value="60">60×</option><option value="120" selected>120×</option><option value="600">600×</option></select></div><div class="am-line"><button id="am-play" aria-pressed="false" aria-label="Воспроизвести день парка">'+ctx.icon('play',18)+ctx.icon('pause',18)+'</button><div id="am-scrub"><div id="am-lines"></div><input type="range" min="0" max="10000" value="0" aria-label="Момент рабочего дня" id="am-range"></div></div><div class="am-line am-scale"><span id="am-begin"></span><span id="am-end"></span></div></div>');
  const mobileBar=fragment('sl-rail','<button id="am-sheet" type="button" aria-expanded="false"><span></span>Подробнее</button>','beforebegin');
  const group=makeGroup(flow,policy,ctx);
  let large=false,wide=false,focusVehicle='',selectedDate='',wasSelected=false,receiptPending=false;
  const rows=by('sl-rail');
  const onRow=e=>{
    if(large&&e.target.closest?.('#sl-events button,#sl-list button,#fm-events button,#sl-leg button,#sl-parts button,#sl-stats button,#pref-pick,#pref-results button')){large=false;size()}
  };
  rows.addEventListener('click',onRow,true);
  function size(){
    dialog.dataset.wide=String(wide);
    dialog.dataset.large=String(large);
    mobileBar.setAttribute('aria-expanded',String(large));
    mobileBar.lastChild.textContent=large?'К карте':'Подробнее';
    expand.innerHTML=ctx.icon(wide?'minimize-2':'maximize-2',17);
    expand.title=wide?'Вернуть панель':'Развернуть карту';expand.setAttribute('aria-label',expand.title);
    requestAnimationFrame(()=>{if(dialog.open)flow.api?.redraw()});
  }
  const showDetail=state=>{
    large=state;size();
    dialog.scrollIntoView({block:'start',behavior:host.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
  };
  let touchStart=null,dragged=false;
  mobileBar.onpointerdown=e=>{
    touchStart=e.clientY;dragged=false;
    mobileBar.setPointerCapture?.(e.pointerId);
  };
  mobileBar.onpointercancel=()=>{touchStart=null};
  mobileBar.onpointerup=e=>{
    if(touchStart!==null&&Math.abs(touchStart-e.clientY)>=22){
      dragged=true;showDetail(touchStart>e.clientY);
    }
    touchStart=null;
  };
  mobileBar.onclick=e=>{if(!dragged||!e.detail)showDetail(!large);dragged=false};
  expand.onclick=()=>{wide=!wide;large=false;size()};
  const escape=e=>{
    if(e.key==='Escape'&&(wide||large)&&!e.defaultPrevented){wide=large=false;size()}
  };
  dialog.addEventListener('keydown',escape);
  const tabList=dialog.querySelector('.tabs');
  const openTab=()=>{
    if(!window.matchMedia('(max-width:860px),(max-height:480px)').matches||large)return;
    by('sl-rail').scrollIntoView({block:'nearest'});
  };
  tabList.addEventListener('click',openTab);
  const requested=replay?.id||saved?.id||shift?.vehicleId||p.get('vehicle')||p.get('car')||ctx.carId||null;
  const start=shift?.start?.at||p.get('at'),end=shift?.end?.at||p.get('until');
  const trip=start&&end?{started_at:start,ended_at:end}:null;
  const date=start?ctx.day(start):p.get('date');
  const receipt=replay?null:p.get('receipt');
  const context=replay?{date:replay.date,trip:replay.trip,seekAt:replay.at}:saved?{date:saved.date,trip:saved.trip,receipt:saved.receipt,seekAt:saved.at,group:saved.group}:date?{date,trip,seekAt:trip?null:Date.parse(start),receipt}:null;
  let previousState='';
  const updateLink=(date,id,span)=>{
    const carry=receipt&&date===ctx.day(start)&&String(id)===String(requested);
    const panel=dialog.dataset.view;
    const atlasMap={date,id,panel,mode:opts.mode,group:group.active,trip:span?{started_at:span.started_at,ended_at:span.ended_at}:null,
      receipt:carry?receipt:null,at:carry?Date.parse(start):null};
    const key=JSON.stringify(atlasMap);
    if(key===previousState)return;
    previousState=key;
    if(host.history?.replaceState)try{
      const state={...host.history.state,atlasMap};
      const url=new URL(host.location.href);
      if(!['map','gps'].includes(url.searchParams.get('view')))return;
      for(const [key,value] of Object.entries({date,vehicle:id,panel:panel==='month'?panel:'',scope:date&&opts.mode==='shifts'?'shifts':''})){
        if(value)url.searchParams.set(key,value);else url.searchParams.delete(key);
      }
      if(!span&&!carry)for(const key of ['shift','at','until','receipt'])url.searchParams.delete(key);
      host.history.replaceState(state,'',url.href);
    }catch{}
  };
  const config={
    ...policy,group,
    sales:car=>isShiftDay&&(!permitReplay()||String(car?.id)!==replay.id)?[]:ctx.allTx?.filter(r=>r.vehicleId===String(car?.id)&&(!isShiftDay||r.day===replay.date)).map(r=>({...r,vehicle_id:car.id})),
    shiftSpan:span=>shift&&Date.parse(start)===span.from&&Date.parse(end)===span.to,
    openMonthDay(){const changed=opts.mode!=='all';opts.mode='all';return changed},
    tabChanged(next,prior){
      if(next==='month'&&wide){wide=false;size()}
      if((next==='month'||prior==='month')&&large){large=false;size()}
      if(flow.api){
        flow.api.period();
        if(prior!==next&&(next==='month'||prior==='month')&&host.matchMedia('(max-width:860px),(max-height:480px)').matches)showDetail(false);
      }
    },
    period({date,id,span}){
      const inReport=dialog.dataset.view==='month',inShifts=opts.mode==='shifts';
      filter.hidden=!date||inReport;
      flow.span=!!span;
      entire.setAttribute('aria-pressed',String(!inShifts&&!span));
      work.setAttribute('aria-pressed',String(inShifts));
      privacy.hidden=!date&&!policy.restricted(id);
      const note=date?(inShifts?'На карте только точки внутри смен Fleet. Итоги GPS охватывают все сутки.':
        span?((origin?'Отрезок GPS из отчёта о поездках · ':'Выбранная поездка · ')+clock(span.from)+'–'+clock(span.to)+' по Баку. Итоги за сутки показаны отдельно.'):'На карте все точки GPS за день по времени Баку, включая поездки вне смен.'):
        'Личная машина. Текущая позиция видна только во время смены.';
      if(privacy.textContent!==note)privacy.textContent=note;
      monthlyInfo.hidden=false;
      drawBreakdown(daySplit,date||host.fleetHistory.dayOf(Date.now()),id);
      if(id&&!replay)updateLink(date,id,span);
      by('am-fleet').disabled=!(window.dewallaSnapshot?.vehicles?.length);
      by('sl-all').hidden=false;
      by('sl-vehicles').setAttribute('aria-label',date?'Машина в архиве':'Машина сейчас');
      if(group.active)by('sl-all').textContent='Весь парк';
      if(wasSelected&&(focusVehicle!==id||selectedDate!==date))focus.hidden=true;
      focusVehicle=id;selectedDate=date;wasSelected=true;
    },
    notice({car,selection,trace,loading,requestError,vehicles}){
      if(loading||requestError||!car)return '';
      if(selection&&!trace.length&&!policy.includeDate(car.id,selection))return 'Нет смен за эту дату. Выберите «Весь день», чтобы увидеть маршрут GPS.';
      if(!selection&&car.offShift&&!vehicles.some(v=>v.position))return 'Вне смены текущая позиция скрыта. В истории можно выбрать дату маршрута.';
      return '';
    },
    resetFocus(){focus.hidden=true;receiptPending=false},
    receipt(id,t,car){
      const matches=ctx.allTx.filter(s=>String(s.vehicleId)===String(car?.id)&&Date.parse(s.occurred_at)===t);
      const sale=matches.find(s=>String(s.id)===id)||(matches.length===1&&id==='1'?matches[0]:null);
      return sale?{...sale,vehicle_id:car.id}:null;
    },
    focus(sale,sample,row){
      receiptPending=!sale;
      focus.hidden=false;focus.replaceChildren();
      const title=document.createElement('strong');
      title.textContent='LUKOIL · '+(sale?clock(Date.parse(sale.occurred_at))+' · '+ctx.money(sale.amount_azn):'Операция недоступна');
      const detail=document.createElement('p');
      detail.textContent=sample?'Сигнал '+clock(stamp(sample))+' · '+row.detail:'Нет однозначной точки в пределах 3 минут от покупки. Показан доступный трек дня.';
      const back=document.createElement('button');
      back.textContent='К операции';
      back.onclick=()=>ctx.go('fuel',{receipt:receipt||sale?.id});
      focus.append(title,detail,back);
      by('sl-rail').scrollTop=0;
    }
  };
  by('am-fleet').onclick=()=>flow.api.all();
  flow.api=host.fleetMonitor.attach(config,requested,context);
  if(!replay&&(saved?.panel||p.get('panel'))==='month')host.fleetMonitor.view('month');
  else if(saved?.panel==='day'&&!group.active)host.fleetMonitor.view('day');
  const retryFocus=()=>{
    if(!receiptPending||!receipt)return;
    queueMicrotask(()=>{
      if(receiptPending&&flow.api&&config.receipt(receipt,Date.parse(start),{id:focusVehicle})){
        flow.api.focusReceipt(receipt,Date.parse(start));
      }
    });
  };
  host.addEventListener('dewalla-snapshot',retryFocus);
  const signature=crew=>JSON.stringify([crew?.role,crew?.drivers?.map(d=>[d.vehicleId,d.plate]),crew?.shifts?.map(s=>[s.vehicleId,s.plate,s.start?.at,s.end?.at,s.gpsKm,s.gpsCoverage]),privacyMarks(crew).map(v=>[v.vehicleId,v.plate])]);
  let current=signature(ctx.crew);
  refreshMembership=crew=>{
    ctx.crew=crew;
    if(replay&&!permitReplay()){
      backToPurchase(ctx,p.get('purchase'));return;
    }
    const next=signature(crew);
    if(current===next)return;
    if(origin&&!host.AtlasJourney?.mayOpenRoute?.(crew,requestedCar)){
      // A changed assignment or role must close an already-open deep link.
      ctx.go('cars',{car:requestedCar.id});return;
    }
    current=next;
    activeCrew=crew;
    Object.assign(policy,guardedPolicy(crew));
    Object.assign(config,policy);
    monthScope=isShiftDay?policy.scope:activeCrew?.role==='owner'?null:policy.scope;
    host.fleetMonthScopeRefresh?.();
    flow.api.refreshScope();
  };
  size();
  return ()=>{
    receiptPending=false;refreshMembership=null;
    rows.removeEventListener('click',onRow,true);
    host.removeEventListener('dewalla-snapshot',retryFocus);
    dialog.removeEventListener('keydown',escape);
    tabList.removeEventListener('click',openTab);
    flow.api.detach();
    monthScope=drawBreakdown=null;
    for(const f of restore)f();
    dialog.classList.remove('atlas-map');
    dialog.removeAttribute('role');dialog.removeAttribute('aria-label');
    delete dialog.dataset.wide;delete dialog.dataset.large;delete dialog.dataset.purchaseReplay;delete dialog.dataset.shiftDay;
    home.insertBefore(dialog,after?.parentNode===home?after:null);
  };
}
host.AtlasMap={mount,shiftDaySelection,shiftDayPolicy,membership,lastObservation,receiptSelection,receiptPoint,receiptMeters,replaySelection,daySplit:(...args)=>drawBreakdown?.(...args),crewChanged:crew=>refreshMembership?.(crew),monthData:data=>monthScope?monthScope(data):data};
})(window);
