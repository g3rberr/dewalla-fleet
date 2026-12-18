;(()=>{
'use strict';
const doc=document, el=id=>doc.getElementById(id), by=id=>el('sl-'+id);
const dialog=el('sources'),models=window.fleetModels;
const txt=(n,v)=>{const s=String(v);if(n.textContent!==s)n.textContent=s};
const label=(id,v)=>txt(by(id),v);
const pressed=(n,b)=>n.setAttribute('aria-pressed',String(!!b));
const add=(parent,tag,value,cls)=>{const item=doc.createElement(tag);if(cls)item.className=cls;if(value!=null)item.textContent=value;parent.append(item);return item};
const small=window.matchMedia('(max-width:860px),(max-height:480px)');
const short=new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Baku',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const timestamp=t=>Number.isFinite(Date.parse(t))?short.format(new Date(t)):'—';
const clock=t=>timestamp(t).slice(-8);
const historyData=window.fleetHistory;
const today=()=>historyData.dayOf(Date.now());
const dateLabel=new Intl.DateTimeFormat('ru-RU',{timeZone:'UTC',day:'numeric',month:'short'});
const dayText=date=>dateLabel.format(Date.parse(date));
const interval=leg=>clock(leg.started_at).slice(0,5)+' – '+clock(leg.ended_at).slice(0,5)+(leg.partial||leg.overnight?' +1':'');
const distance=km=>value(km,'км',2);
const number=(n,d=1)=>Number.isFinite(n)?Number(n.toFixed(d)).toLocaleString('ru-RU',{maximumFractionDigits:d}):'—';
const value=(n,unit,d=1)=>Number.isFinite(n)?number(n,d)+' '+unit:'—';
const duration=s=>!Number.isFinite(s)?'—':s>=3600?Math.floor(s/3600)+' ч '+Math.floor(s%3600/60)+' мин':s>=60?Math.floor(s/60)+' мин':Math.round(s)+' с';
const traces=['speed','course','ignition','power','sat','altitude'];
let activeTrace='speed';
function highlightTrace(axis){
  activeTrace=axis;
  for(const btn of by('stats').children)if(btn.dataset.axis)pressed(btn,btn.dataset.axis===axis);
}
function stats(host,entries){
  const key=JSON.stringify(entries);
  if(host._data===key)return;
  host._data=key;
  while(host.children.length>entries.length)host.lastElementChild.remove();
  entries.forEach(([name,v],i)=>{
    const axis=host===by('stats')&&traces[i];
    const cell=host.children[i]||add(host,axis?'button':'span');
    if(!cell.children.length){
      add(cell,'span');add(cell,'b');
      if(axis){
        cell.type='button';cell.dataset.axis=axis;cell.title='На графике · '+name.toLowerCase();
        pressed(cell,axis===activeTrace);
        cell.onclick=()=>{
          player.setMetric(axis);
          if(small.matches)by('timeline').scrollIntoView({block:'center'});
        };
      }
    }
    txt(cell.children[0],name);txt(cell.children[1],v);
  });
}
let vehicles=[],chosen='',car=null,mode='fleet',layer3d=true,selection='',archive=null,flight=0,controller=null;
let span=null,scopeTrack=[],endpoints=[],pending=null,journeyKey='',streetRequested=false,needsFit=false;
let map=null,hero=null,vehicleKey='',rosterKey='',pills=[],fingerprint='',trace=[],summary=null,reviewIndex=-1;
let reviewPoint=null,manual=false,requestError='',loading=false,ageTimer,copyTimer,tab='gps',filter='log',page=25;
let replayCam=false,previewing=false,work=null,events=[],sources={},statsKey='',segments=[],previousPlate='',pick=false,workKey='',windowData=null;
// The dashboard reuses this single map instance as an embedded workspace.
// Modal callers (old Flutter, import panel) keep their original interaction.
let inline=null,retryNote='';
const calendar=window.createFleetCalendar({dialog,change:date=>requestDay(date)});
// Only the calendar day is saved in this tab. The selected vehicle, trip and
// coordinates stay in memory, and explicit links always win over the saved day.
const dateKey='dewalla.gps.date.v1';
let remembered='',changedRange=false;
try{
  const saved=window.sessionStorage?.getItem(dateKey);
  if(historyData.calendar(saved))remembered=saved;
}catch{}
function remember(day){
  remembered=day;
  try{
    if(day)window.sessionStorage?.setItem(dateKey,day);
    else window.sessionStorage?.removeItem(dateKey);
  }catch{}
  try{
    if(!window.history||!window.location?.href)return;
    const url=new URL(window.location.href);
    if(url.searchParams.get('view')!=='gps')return;
    if(day)url.searchParams.set('date',day);else url.searchParams.delete('date');
    if(url.href!==window.location.href)window.history.replaceState(window.history.state,'',url.href);
  }catch{}
}
let selectedWindow=null;
const player=window.createFleetPlayer({onPoint:inspect,onMetric:highlightTrace,onWindow(window){
  selectedWindow=window;
  if(window&&(!reviewPoint||!withinWindow(reviewPoint))){reviewPoint=null;reviewIndex=-1;}
  updateCsvAvailability();
  paintMap(true);
}});
function withinWindow(p){const t=Date.parse(p.recorded_at);return !selectedWindow||selectedWindow.from<=t&&t<=selectedWindow.to}
function visibleTrace(){return selectedWindow?trace.filter(withinWindow):trace}
function updateCsvAvailability(){
  const button=by('csv');
  button.disabled=!visibleTrace().length;
  button.title=selectedWindow?'Скачать точки выбранного участка':'Скачать точки текущего трека';
}
const prefs=window.createFleetPreferences({onPreview:previewPlace,onChange(){clearPlace();workKey=journeyKey='';journeys();telemetry();refreshWork();paintMap()},
  getPoint:()=>point(),onPick:chooseZoneCenter});
const isHistory=()=>!!selection||reviewIndex>=0;
const point=()=>reviewPoint||(selection?visibleTrace().at(-1):car?.position)||null;
const mapVisible=()=>dialog.open&&!doc.hidden&&(!small.matches||tab==='day'||tab==='gps');
function clearPlace(){
  if(!previewing)return;
  previewing=false;map?.preview(null);
  by('unpreview').hidden=true;
}
function previewPlace(place){
  turnOffPick();player.pause();
  mode='fleet';replayCam=false;manual=true;paintMap();
  if(!map)return;
  previewing=true;map.preview(place);
  by('unpreview').hidden=false;
  if(small.matches)by('map-shell').scrollIntoView({block:'center'});
}
function returnToPoint(){
  clearPlace();turnOffPick();
  if(point())map?.center();else map?.fit();
}
by('unpreview').onclick=returnToPoint;
by('selected-fix').onclick=()=>{
  view('gps');
  if(small.matches)by('detail').scrollIntoView({block:'center'});
};
function turnOffPick(){
  if(!pick)return;
  prefs.setPickingOff();
  chooseZoneCenter(null);
}
function chooseZoneCenter(callback){
  pick=typeof callback==='function';
  by('picking').hidden=!pick;
  if(!pick){map?.setPick(null);return}
  clearPlace();player.pause();replayCam=false;mode='fleet';manual=true;paintMap();
  map?.setPick(p=>{
    chooseZoneCenter(null);callback(p);
    if(small.matches)el('pref-zones').scrollIntoView({block:'center'});
  });
  if(small.matches)by('map-shell').scrollIntoView({block:'center'});
}
by('cancel').onclick=turnOffPick;
function ensureMap(){
  if(map || !mapVisible())return;
  try{
    map=window.createFleetMap(by('map'),{select:id=>selectVehicle(String(id)),seek:eventAt,interact(){
      manual=true;
      if(replayCam||mode==='follow'&&!isHistory()){replayCam=false;mode='fleet';paintMap()}
      pressed(by('all'),false);
    }});
    map.set3D(layer3d);
  }catch{by('map-note').hidden=false;label('map-note','Карта недоступна. Координаты есть в карточке.')}
}
function paintMap(fit=false){
  if(!mapVisible()){map?.pause();return}
  ensureMap();
  if(!map)return;
  if(inline?.group.active){
    inline.group.paint(map,fit||needsFit,prefs.zones);
    needsFit=false;
    pressed(by('3d'),layer3d);
    return;
  }
  const replay=isHistory(),pt=point();
  const viewMode=replay?'replay':mode;
  const shown=visibleTrace();
  const selectedEndpoints=selectedWindow&&shown.length>1?[0,shown.length-1].map((index,i)=>({
    index,text:(i?'B · ':'A · ')+clock(shown[index].recorded_at).slice(0,5)
  })):selectedWindow?[]:endpoints;
  const visibleCars=replay?(pt&&car?[{...car,position:pt,track:shown}]:[]):vehicles;
  map.update({vehicles:visibleCars,selectedId:chosen,point:pt,track:shown,endpoints:selectedEndpoints,mode:viewMode,followReplay:replay&&replayCam,zones:prefs.zones});
  if(fit||needsFit){map.fit();needsFit=false}
  label('all',replay?'Весь трек':'Весь парк');
  by('all').title=replay?'Показать весь выбранный трек':'Показать все машины';
  pressed(by('all'),(replay?!replayCam:viewMode==='fleet')&&!manual);
  pressed(by('follow'),replay?replayCam:viewMode==='follow');
  by('follow').title=replay?(replayCam?'Показать весь трек':'Следить при воспроизведении'):'Следить за машиной';
  pressed(by('3d'),layer3d);
  by('center').disabled=!pt;by('follow').disabled=replay?!pt:!car?.position;
  const note=loading?(retryNote||(inline&&selection?'Загружаем маршрут · '+dayText(selection):'Запрашиваем трек за день…')):requestError?'Трек не получен':
    selection&&!trace.length?span?'В интервале поездки нет GPS-точек':'За эту дату нет координат':!vehicles.length?sources.gps_status==='loading'?'Запрашиваем GPS…':'Нет данных GPS':
    !vehicles.some(v=>v.position)&&!pt?'Трекер не передал координаты':'';
  const notice=inline?.notice({car,selection,trace,loading,requestError,span,vehicles})||note;
  by('map-note').hidden=!notice;label('map-note',notice);
}
function view(next){
  if(!['gps','month','fuel','day'].includes(next))return;
  calendar.close();
  if(next!=='day'){turnOffPick();if(previewing)returnToPoint()}
  const prior=tab;
  tab=next;
  if(tab==='month')window.fleetMonthPick?.(inline?.group.active?null:chosen,selection||today());
  dialog.dataset.view=tab;
  inline?.tabChanged?.(tab,prior);
  for(const name of ['gps','month','fuel','day'])pressed(el('show-'+name),tab===name);
  by('rail').scrollTop=0;dialog.scrollTop=0;
  if(!mapVisible()){player.pause();inline?.group.pause()}
  if(dialog.open){
    paintMap();
    if(tab==='day')refreshWork();
    if(mapVisible())map?.resize();
  }
}
function selectVehicle(id){
  if(inline?.group.active){
    const time=inline.group.time;
    inline.group.reset();
    chosen=id;view('gps');return requestDay(selection,null,{seekAt:time});
  }
  if(!vehicles.some(c=>c.id===id))return;
  if(chosen===id&&isHistory()){
    if(tab!=='day')view('gps');
    returnToPoint();return;
  }
  clearPlace();turnOffPick();replayCam=false;player.stop();reviewIndex=-1;reviewPoint=null;
  const prev=chosen;chosen=id;mode='follow';manual=false;changedRange=true;
  by('rail').scrollTop=0;
  if(selection&&id!==prev)requestDay(selection);else sync(snapshot());
  if(tab!=='day'&&tab!=='gps')view('gps');
  if(!selection||id===prev)map?.center();
}
function snapshot(){return window.dewallaSnapshot||{}}
function state(p,replay=false){
  if(!p)return 'Нет координат';
  if(!replay&&!p.is_fresh)return 'Нет связи';
  const flags=['Нет данных','Отключена','Остановка','Стоянка','В движении'];
  return flags[p.state]||(p.speed_kmh==null?'На связи':p.speed_kmh>2?'В движении':'Без движения');
}
function roster(){
  const key=JSON.stringify(vehicles.map(v=>[v.id,v.plate_number,v.model,v.title]));
  if(key!==rosterKey){
    rosterKey=key;by('vehicles').replaceChildren();
    pills=vehicles.map(v=>{
      const btn=add(by('vehicles'),'button');btn.type='button';
      const art=models.portrait(add(btn,'div',null,'sl-art'),v.model);
      const info=add(btn,'div',null,'sl-identity');
      add(info,'b',v.plate_number);
      const detail=add(info,'span');
      btn.title=v.title;btn.onclick=()=>selectVehicle(v.id);
      return {btn,art,detail};
    });
  }
  vehicles.forEach((v,i)=>{
    const {btn,art,detail}=pills[i];
    const p=v.position,selected=v.id===chosen;
    const km=selection?v.days?.find(d=>d.date===selection)?.distance_km:null;
    const desc=selection?dayText(selection)+(Number.isFinite(km)?' · '+value(km,'км'):''):
      p?.is_fresh&&p.speed_kmh>2?value(p.speed_kmh,'км/ч',0):state(p);
    pressed(btn,!inline?.group.active&&selected);txt(detail,inline?.group.active?dayText(selection):v.offShift&&!selection?'Вне смены':desc);
    btn.setAttribute('aria-label',[v.plate_number,v.title,desc].join(' · '));
    art.refresh(!selected);
  });
  const next=car?car.id+'/'+car.model:'';
  if(next!==vehicleKey){
    hero?.pause();vehicleKey=next;hero=car?models.portrait(by('hero'),car.model,true):null;
  }
  hero?.refresh(false);
  by('detail').hidden=!car;
  by('no-data').hidden=!!car;
  label('no-data',sources.gps_status==='loading'?'Ждём данные GPS…':'Нет доступных машин. Проверь подключение GPS.');
  if(car){label('plate',car.plate_number);label('model',car.title)}
}
function tick(){
  if(!dialog.open||doc.hidden||!car)return;
  const p=point();
  const age=Math.floor((Date.now()-Date.parse(p?.recorded_at))/1000);
  label('age',isHistory()?'Запись':age<0?'Проверь время':age>86400?'Более суток':Number.isFinite(age)?duration(age)+' назад':'');
  if(!selection&&by('date').value!==today())period();
}
function telemetry(){
  by('selected-fix').hidden=!car||!reviewPoint;
  if(!car)return;
  const p=point(),replay=isHistory();
  const estimated=reviewPoint?summary?.estimates?.[reviewIndex]:null;
  const s=Number.isFinite(estimated)?'Движение по оценке':state(p,replay);
  label('state',car.offShift&&!replay?'Вне смены':loading?'Загружаем трек…':requestError?'Трек недоступен':replay?'История · '+s:s);
  by('state').dataset.tone=replay?'replay':p?.is_fresh?'ok':'old';
  by('place').hidden=!p;
  if(!p){stats(by('stats'),[]);return}
  const coords=p.latitude.toFixed(5)+', '+p.longitude.toFixed(5);
  const speedText=Number.isFinite(estimated)?'≈ '+value(estimated,'км/ч',0):value(p.speed_kmh,'км/ч',0);
  if(reviewPoint)label('reading',clock(p.recorded_at)+' · '+speedText+'\n'+coords);
  label('address',window.fleetPlaces?.nearby(p,prefs.zones)||p.address||(replay?'Точка трека':'Последние координаты'));
  label('zones',(p.geozones||[]).join(' · '));by('zones').hidden=!p.geozones?.length;
  label('location',coords);
  by('location').href='https://www.openstreetmap.org/?mlat='+p.latitude+'&mlon='+p.longitude+'#map=17/'+p.latitude+'/'+p.longitude;
  label('fix',(replay?'Точка ':'Сигнал ')+timestamp(p.recorded_at)+(!replay&&p.received_at?' · Приём '+clock(p.received_at):'')+(p.lbs_corrected?' · LBS':''));
  if(previousPlate!==coords){previousPlate=coords;label('notice','')}
  tick();
  const heading=p.course_deg;
  const azimuth=['С','СВ','В','ЮВ','Ю','ЮЗ','З','СЗ'][Math.round(heading/45)%8];
  const voltage=p.sensors?.find(s=>/power|питание|voltage/i.test(s.name));
  const order=[['Скорость',speedText],
    ['Курс',Number.isFinite(heading)?Math.round(heading)+'° '+azimuth:'—'],
    ['Зажигание',p.ignition===true?'Вкл.':p.ignition===false?'Выкл.':'—'],
    ['Питание',voltage?.value?.replace('.',',')??value(p.voltage_mv==null?null:p.voltage_mv/1000,'В',2)],
    ['Спутники',number(p.satellites,0)],['Высота',value(p.altitude_m,'м',0)]];
  for(const sensor of p.sensors||[])if(!/power|питание|voltage|зажигание|ignition/i.test(sensor.name))order.push([sensor.name,sensor.value]);
  stats(by('stats'),order);
  const speedCell=by('stats').children[0];
  if(speedCell)speedCell.title=Number.isFinite(estimated)?
    'Оценка по соседним точкам. '+(p.speed_kmh==null?'Трекер не передал скорость.':'Трекер передал 0 км/ч.'):'На графике · скорость';
}
function daily(){
  const day=selection||today(),d=car?.days?.find(d=>d.date===day);
  by('day').hidden=!d;
  label('day-title',day===today()?'Сегодня':day.split('-').reverse().join('.'));
  if(!d)return;
  stats(by('today'),[['Пробег',value(d.distance_km,'км',2)],['Моточасы',duration(d.engine_seconds)],['Холостой ход',duration(d.idle_seconds)]]);
  label('asof',(car?.shiftRestricted?'Итоги GPS за сутки, включая время вне смен':'Пробег и холостой ход из отчёта GPS')+(day===today()?' · день не завершён':''));
}
function journeys(){
  const date=selection||today(),legs=historyData.trips(car,date);
  const known=Array.isArray(car?.trips)&&car.trips_as_of!==null&&
    (!car.coverage_from||date>=historyData.dayOf(Date.parse(car.coverage_from)))&&
    (!car.trips_as_of||date<=historyData.dayOf(Date.parse(car.trips_as_of)));
  const previous=!selection&&!legs.length&&known?car.trips.at(-1):null;
  const key=JSON.stringify([chosen,date,selection,span?.from,span?.to,loading,requestError,known,legs,previous,archive?.synced_at]);
  if(key===journeyKey)return;
  journeyKey=key;
  const list=by('list'),leg=by('leg');
  list.replaceChildren();leg.replaceChildren();
  by('run').hidden=!span;
  by('trips').hidden=!car||(!known&&!legs.length);
  by('show-date').hidden=!!selection&&!span;
  label('trip-title','Поездки · '+legs.length);
  if(archive?.track.length&&!streetRequested&&window.fleetPlaces){
    streetRequested=true;
    window.fleetPlaces.load().then(cells=>{
      if(!cells)return;
      journeyKey='';
      if(dialog.open&&!doc.hidden){journeys();telemetry()}
    });
  }
  const place=p=>window.fleetPlaces?.nearby(p,prefs.zones)||p?.address||'';
  if(span){
    label('run-title',(inline?.shiftSpan(span)?'Смена':'Поездка')+' · '+interval(span));
    const total=Number.isFinite(span.distance_km)?distance(span.distance_km)+' · ':'';
    label('leg-note',total+duration((span.to-span.from)/1000)+(span.partial?' · часть дней недоступна':
      trace.length?' · первая и последняя точки GPS':''));
    if(trace.length)for(const idx of [0,trace.length-1]){
      const p=trace[idx],btn=add(leg,'button');
      const name=place(p)||p.latitude.toFixed(5)+', '+p.longitude.toFixed(5);
      btn.type='button';btn.title=(idx?'Последняя точка':'Первая точка')+' · '+name;
      add(btn,'time',clock(p.recorded_at));add(btn,'span',name);
      btn.onclick=()=>eventAt(idx);
    }
  }
  let approx=false;
  for(const item of legs){
    const row=add(list,'button'),desc=add(row,'div');
    pressed(row,span?.from===item.from&&span?.to===item.to);
    row.type='button';row.title='Открыть поездку на карте';
    add(desc,'time',interval(item));
    const samples=archive?historyData.portion(archive.track,item):[];
    const a=place(samples[0]),b=place(samples.at(-1));
    approx||=a.startsWith('≈')||b.startsWith('≈');
    const hint=a&&b&&a!==b?a+' → '+b:a||b;
    add(desc,'small',archive&&!samples.length?'Нет точек за интервал':
      [duration((item.to-item.from)/1000),hint].filter(Boolean).join(' · '));
    add(row,'b',distance(item.distance_km));
    row.onclick=()=>day(date,chosen,item);
  }
  if(previous){
    const stamp=historyData.dayOf(Date.parse(previous.started_at));
    const last=historyData.trip(stamp,previous);
    if(last&&historyData.calendar(stamp)&&stamp<date){
      const row=add(list,'button'),desc=add(row,'div');
      row.type='button';row.title='Перейти к последней поездке';
      add(desc,'time','Последняя поездка');
      add(desc,'small',dayText(stamp)+' · '+interval(last));
      add(row,'b',distance(last.distance_km));
      row.onclick=()=>day(stamp,chosen,last);
    }
  }
  label('trip-note',legs.length?(approx?'≈ обозначает ближайший ориентир на карте.':'Выбери поездку, чтобы увидеть её на карте.'):'Поездок в отчёте за этот день нет.');
}
function segmentTitle(kind){return kind==='move'?'Движение':kind==='stop'?'Остановка':'Нет замера'}
function eventAt(idx){
  if(!Number.isInteger(idx)||!trace[idx])return;
  manual=true;player.seek(idx);map?.center();
  if(small.matches)by('map-shell').scrollIntoView({block:'center'});
}
function reportParts(summary){return (summary?.parts||[]).filter(p=>!p.shortGap)}
function estimateNote(summary){
  if(!summary?.estimatedSec)return '';
  return ' Знак ≈ у скорости означает оценку по соседним замерам за интервал до 8 с. Суммарно '+duration(summary.estimatedSec)+'.';
}
function overview(){
  label('hour-title',span?'Трек поездки':selection?'Трек за день':'Трек за час');
  updateCsvAvailability();
  stats(by('summary'),selection?[
    ['Начало',trace.length?clock(trace[0].recorded_at):'—'],['Конец',trace.length?clock(trace.at(-1).recorded_at):'—'],
    ['Максимум',value(summary.maxSpeed,'км/ч',0)]]:
    [['По точкам ≈',trace.length>1?distance(summary.distanceKm):'—'],['Максимум',value(summary.maxSpeed,'км/ч',0)],['В движении',trace.length>1?duration(summary.movingSec):'—']]);
  by('parts').replaceChildren();segments=[];
  const visible=reportParts(summary);
  for(const part of visible.slice(-8)){
    const row=add(by('parts'),'button');row.type='button';
    add(row,'span',clock(trace[part.from].recorded_at).slice(0,5)+' – '+clock(trace[part.to].recorded_at).slice(0,5));
    add(row,'b',segmentTitle(part.kind)+(part.estimatedSec?' ≈':''));add(row,'span',duration(part.durationSec));
    row.onclick=()=>eventAt(part.from);
    segments.push({row,part});
  }
  label('hint',trace.length>1?'Участки рассчитаны по соседним точкам.'+estimateNote(summary)+(visible.length>8?' Последние 8 участков.':''):'Для расчёта движения нужны две точки или больше.');
}
function period(){
  const active=!!selection,day=selection||today();
  dialog.dataset.history=String(active);
  if(inline)dialog.dataset.loading=String(loading);
  by('locations').hidden=active;by('live').hidden=!active;
  label('heading',inline?'Карта':active?'История · '+dayText(day):'Мониторинг');
  const calendarCar=inline?.group.active?{trips:vehicles.flatMap(v=>v.trips||[])}:car;
  calendar.update(day,calendarCar);
  inline?.period({date:selection,id:chosen,loading,span});
  by('date').dataset.active=String(active);
  const report=inline&&tab==='month';
  pressed(by('hourly'),!active&&!report);pressed(by('today-btn'),inline?active&&!report:selection===today()&&!span);
  by('next').disabled=day>=today();
  by('retry').hidden=!(requestError||active&&!loading);
  label('retry',requestError?'Повторить':'Обновить');
  by('message').dataset.error=String(!!requestError);
  label('message',inline?.group.active?inline.group.message:loading?(retryNote||'Загружаем историю…'):requestError||(selection?trace.length?
    (span?(inline?.shiftSpan(span)?'Смена':'Поездка')+' · '+interval(span):inline?'Точки GPS · '+trace.length.toLocaleString('ru-RU')+' · Баку':'Весь день · Баку'):span?'Нет точек поездки':'Нет точек за день':'Опрос GPS каждые 4 с'));
}
function inspect(p,index){
  clearPlace();
  const wasReplay=isHistory();
  reviewPoint=p;reviewIndex=p?index:-1;
  if(!p&&!selection){replayCam=false;sync(snapshot());if(wasReplay&&mode==='fleet'&&!manual)map?.fit();return}
  for(const {row,part} of segments)pressed(row,reviewIndex>=part.from&&reviewIndex<part.to);
  telemetry();paintMap();
}
function resetTrace(){
  retryNote='';selectedWindow=null;player.stop();replayCam=false;reviewPoint=null;reviewIndex=-1;fingerprint='';endpoints=[];
  statsKey='';workKey='';journeyKey='';events=[];page=25;
}
function clearRange(){
  inline?.group.reset();
  clearPlace();turnOffPick();flight++;controller?.abort();controller=null;
  archive=null;span=null;scopeTrack=[];pending=null;needsFit=false;selection='';requestError='';loading=false;manual=false;
  resetTrace();
}
function setMode(next){
  inline?.resetFocus();
  changedRange=true;remember('');clearRange();mode=next;sync(snapshot());
  if(tab==='month')window.fleetMonthPick?.(chosen,today());
  if(mode==='fleet')map?.fit();else map?.center();
}
function sync(data){
  if(!dialog.open||doc.hidden)return;
  if(inline)data=inline.scope(data);
  sources=data;
  const before=chosen;
  vehicles=(data.vehicles||[]).map(v=>({...v,id:String(v.id),...models.resolve(v.name)}));
  // A transient GPS roster change cannot redirect a past trip to another car.
  const preserve=!!(chosen&&(selection||inline&&sources.gps_status==='loading'));
  car=vehicles.find(c=>c.id===chosen)||(preserve?(car?.id===chosen?car:null):
    vehicles.find(c=>c.position)||vehicles[0]||null);
  if(car||!preserve)chosen=car?.id||'';
  if(before!==chosen&&!pending&&!inline?.group.active)clearRange();
  roster();
  if(pending&&!car&&sources.gps_status!=='loading'){
    loading=false;
    requestError='Нет связи с выбранным трекером.';
  }
  if(pending&&car){
    const target=pending;pending=null;
    if(inline&&target.group)return groupDay(target.date);
    return requestDay(target.date,target.trip,{initial:target.initial,seekAt:target.seekAt,receipt:target.receipt});
  }
  const rows=selection?scopeTrack:car?.track||[];
  const key=reviewIndex>=0||(selection&&rows===trace&&fingerprint)?fingerprint:JSON.stringify([chosen,selection,rows]);
  if(key!==fingerprint&&reviewIndex===-1){
    fingerprint=key;selectedWindow=null;trace=rows;summary=window.fleetTrip.analyze(trace);
    player.setTrack(trace,{day:!!selection,summary});overview();workKey='';
    if(span)by('now').title='К последней точке поездки';
  }
  period();telemetry();daily();journeys();paintMap();refreshWork();
}
async function requestDay(date,trip=null,{force=false,fromMonth=false,initial=false,seekAt=null,receipt=null}={}){
  if(inline?.group.active&&!trip&&!receipt&&seekAt===null)return groupDay(date,force);
  inline?.group.reset();
  if(!historyData.calendar(date)){
    by('date').value=selection||today();
    label('message','Укажи прошедшую дату или сегодня');return;
  }
  const next=trip?historyData.trip(date,trip):null;
  if(!initial&&!force)changedRange=true;
  remember(date);
  inline?.resetFocus();
  const id=chosen,gen=++flight;
  clearPlace();turnOffPick();manual=false;
  controller?.abort();controller=null;pending=null;
  if(!fromMonth&&tab==='month')window.fleetMonthPick?.(id,date);
  const prior=!force&&archive?.date===date&&String(archive.vehicle_id)===id?archive:null;
  resetTrace();archive=null;selection=date;span=next;scopeTrack=[];loading=true;requestError='';
  if(trip&&!next){
    loading=false;requestError='Проверь время поездки.';sync(snapshot());return;
  }
  if(!id||!vehicles.some(v=>v.id===id)&&!car){
    pending={date,trip,initial,seekAt,receipt};sync(snapshot());return;
  }
  const abort=controller=new AbortController();
  if(!prior)sync(snapshot());
  const onRetry=seconds=>{
    if(gen!==flight||chosen!==id||!loading)return;
    retryNote=seconds?'GPS занят. Повторим запрос через '+seconds+' с.':'';
    if(dialog.open&&!doc.hidden){period();paintMap()}
  };
  try{
    const restricted=inline&&!inline.includeDate(id,date);
    const data=prior||(restricted?{track:[],vehicle_id:id,date}:await historyData.read(id,date,{signal:abort.signal,force,onRetry}));
    if(gen!==flight||chosen!==id)return;
    archive=inline?{...data,track:inline.clip(id,data.track)}:data;
    scopeTrack=historyData.portion(archive.track,span);
    if(inline && span?.partial){
      // A late shift can continue across Baku midnight. Fetch each following
      // day in sequence and never fill holes with current observations.
      const last=historyData.dayOf(span.to);
      const extras=[];
      for(let d=Date.parse(date)+86400000;d<=Date.parse(last)&&extras.length<2;d+=86400000){
        const nextDate=new Date(d).toISOString().slice(0,10);
        if(!historyData.calendar(nextDate)||!inline.includeDate(id,nextDate))break;
        try{
          const part=await historyData.read(id,nextDate,{signal:abort.signal,force,onRetry});
          if(gen!==flight||chosen!==id)return;
          extras.push(historyData.portion(inline.clip(id,part.track),span));
          if(nextDate===last)span={...span,partial:false,overnight:true};
        }catch{break}
      }
      if(gen!==flight||chosen!==id)return;
      scopeTrack=scopeTrack.concat(...extras);
    }
    if(scopeTrack.length>1)endpoints=[0,scopeTrack.length-1].map((index,i)=>({
      index,text:(i?'Конец ':'Начало ')+clock(scopeTrack[index].recorded_at).slice(0,5)
    }));
  }catch(error){if(gen===flight)requestError=historyData.reason(error.message)}
  finally{
    if(gen===flight){
      controller=null;loading=false;needsFit=true;journeyKey='';sync(snapshot());
      if(inline&&receipt){
        view('day');filterView('fuel');focusReceipt(receipt,seekAt);
      }else if(Number.isFinite(seekAt)){
        const index=trace.reduce((best,p,i)=>Math.abs(Date.parse(p.recorded_at)-seekAt)<(best<0?180001:Math.abs(Date.parse(trace[best].recorded_at)-seekAt))?i:best,-1);
        if(index!==-1)eventAt(index);
      }
    }
  }
}
function focusReceipt(receipt,seekAt){
  if(!inline||!car||!selection||loading)return;
  const sale=inline.receipt(receipt,seekAt,car);
  const row=window.fleetReview.analyze({track:trace,car,zones:prefs.zones,rules:prefs.rules,refuels:sale?[sale]:[]}).refills[0];
  const sample=trace[row?.index];
  if(sample)eventAt(row.index);
  inline.focus(sale,sample,row);
  const station=row?.zoneId?prefs.zones.find(z=>z.id===row.zoneId):sale;
  if(sample&&station&&Number.isFinite(station.latitude)&&Number.isFinite(station.longitude)&&(station.latitude||station.longitude)){
    previewing=true;
    map?.preview({latitude:station.latitude,longitude:station.longitude,name:station.name||sale?.station||'АЗС'},true);
    by('unpreview').hidden=false;
  }
}
async function groupDay(date,force=false){
  if(!inline||!historyData.calendar(date))return;
  clearRange();
  changedRange=true;remember(date);
  selection=date;loading=true;
  const gen=flight;
  const abort=controller=new AbortController();
  inline.resetFocus();
  inline.group.begin(date);
  if(tab==='month')window.fleetMonthPick?.(null,date);
  sync(snapshot());
  try{
    await inline.group.read(vehicles,{force,signal:abort.signal});
  }finally{
    if(gen===flight&&inline){
      controller=null;loading=false;needsFit=true;sync(snapshot());
    }
  }
}
function open(next='gps',id,context){
  changedRange=false;
  if(next==='gps'&&context===undefined&&remembered)context={date:remembered};
  if(!dialog.open){if(inline)dialog.open=true;else dialog.showModal()}
  clearRange();
  if(id!=null)chosen=String(id);else if(inline)chosen='';
  tab=next;dialog.dataset.view=next;mode=id!=null?'follow':'fleet';
  if(context?.date&&historyData.calendar(context.date)){
    pending={...context,initial:true};selection=context.date;loading=true;
  }
  sync(snapshot());view(next);
  if(!selection){if(mode==='fleet')map?.fit();else map?.center()}
  clearInterval(ageTimer);ageTimer=setInterval(tick,5000);
}
function browse(date,id){
  const reset=inline?.openMonthDay?.();
  if(reset){archive=null;journeyKey=''}
  if(inline&&id==null){
    if(!reset&&inline.group.active&&date===selection)return;
    return groupDay(date);
  }
  const wasGroup=inline?.group.active;
  inline?.group.reset();
  if(!wasGroup&&date===selection&&!span&&(id==null||String(id)===chosen)&&(loading||archive))return;
  if(id!=null&&vehicles.some(c=>c.id===String(id)))chosen=String(id);
  return requestDay(date,null,{fromMonth:true});
}
function day(date,id,trip=null){
  const reset=tab==='month'&&inline?.openMonthDay?.();
  if(reset){archive=null;journeyKey=''}
  if(inline&&id==null){
    view('gps');
    if(!reset&&inline.group.active&&date===selection)return;
    return groupDay(date);
  }
  inline?.group.reset();
  if(!dialog.open)return open('gps',id,{date,trip});
  if(id!=null)chosen=String(id);
  const req=requestDay(date,trip,{fromMonth:true});
  view('gps');return req;
}
function step(n){
  const next=new Date(Date.parse(selection||today())+n*86400000).toISOString().slice(0,10);
  return requestDay(next);
}
by('prev').onclick=()=>step(-1);
by('next').onclick=()=>step(1);
by('hourly').onclick=()=>{
  if(inline&&tab==='month')view('gps');
  return setMode('fleet');
};
by('live').onclick=()=>{setMode('follow');view('gps')};
by('today-btn').onclick=()=>{
  if(inline&&tab==='month'){
    view('gps');
    if(selection)return;
  }
  return inline&&selection?calendar.show():requestDay(today());
};
by('retry').onclick=()=>requestDay(selection,span,{force:true});
by('show-date').onclick=by('whole').onclick=()=>day(selection||today(),chosen);
by('days').onclick=()=>view('month');
by('log-link').onclick=()=>{view('day');filterView('log')};
by('all').onclick=()=>{
  if(!isHistory())return setMode('fleet');
  turnOffPick();clearPlace();replayCam=false;manual=false;paintMap(true);
};
by('follow').onclick=()=>{
  if(!isHistory())return setMode('follow');
  turnOffPick();clearPlace();replayCam=!replayCam;paintMap();
  if(replayCam)map?.center();else map?.fit();
};
by('center').onclick=returnToPoint;
by('3d').onclick=()=>{layer3d=!layer3d;map?.set3D(layer3d);pressed(by('3d'),layer3d)};
by('left').onclick=()=>map?.rotate(-30);
by('right').onclick=()=>map?.rotate(30);
by('in').onclick=()=>map?.zoom(1);
by('out').onclick=()=>map?.zoom(-1);
by('copy').onclick=async()=>{
  const text=by('location').textContent;
  try{await navigator.clipboard.writeText(text);label('notice','Скопировано')}
  catch{
    const range=doc.createRange();range.selectNodeContents(by('location'));
    const current=window.getSelection();current.removeAllRanges();current.addRange(range);
    label('notice','Выделено');
  }
  clearTimeout(copyTimer);copyTimer=setTimeout(()=>label('notice',''),2000);
};
by('csv').onclick=()=>{
  const shown=visibleTrace();
  if(!shown.length)return;
  const a=doc.createElement('a'),blob=new Blob([window.fleetTrip.csv(shown)],{type:'text/csv;charset=utf-8'});
  a.href=URL.createObjectURL(blob);
  a.download='GPS-'+String(car.plate_number).replace(/[^a-z0-9-]/gi,'')+'-'+(selection||today()+'-hour')+(selectedWindow?'-AB':span?'-'+clock(span.started_at).replace(/:/g,''):'')+'.csv';
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
};
function suspend(){
  inline?.group.pause();map?.pause();hero?.pause();player.pause();clearInterval(ageTimer);clearTimeout(copyTimer);
}
dialog.addEventListener('close',()=>{
  if(dialog.open)return;
  clearPlace();suspend();turnOffPick();flight++;controller?.abort();controller=null;reviewPoint=null;reviewIndex=-1;
  if(changedRange)window.dewallaGpsSelected?.(selection,chosen,span);
});
doc.addEventListener('visibilitychange',()=>{
  if(doc.hidden)suspend();
  else if(dialog.open){sync(snapshot());clearInterval(ageTimer);ageTimer=setInterval(tick,5000)}
});
small.addEventListener?.('change',()=>{if(dialog.open)paintMap()});
if(typeof MutationObserver!=='undefined')new MutationObserver(()=>{if(dialog.open)roster()}).observe(doc.documentElement,{attributes:true,attributeFilter:['class']});
window.addEventListener('dewalla-snapshot',e=>sync(e.detail));
function attach(config,id,context){
  if(dialog.open)dialog.open=false;
  suspend();
  inline=config;
  open('gps',id,context);
  return {
    all:()=>{view('gps');return groupDay(selection||today())},
    redraw:()=>paintMap(),
    period,
    goToCar:selectVehicle,
    focusReceipt,
    refreshScope(whole=false){
      if(inline!==config)return;
      if(inline.group.active)return groupDay(selection);
      if(selection){archive=null;return requestDay(selection,whole?null:span)}
      resetTrace();sync(snapshot());
    },
    detach(){
      if(inline!==config)return;
      calendar.close();suspend();clearRange();
      inline=null;dialog.open=false;rosterKey=vehicleKey='';car=null;
      dialog.dataset.history='false';delete dialog.dataset.loading;
    }
  };
}
window.fleetMonitor=Object.freeze({view,open,day,browse,tick,attach});
// Enter dispatch directly without waiting for the Flutter canvas to paint.
if(window.location?.search && new URLSearchParams(window.location.search).get('view')==='gps'){
  const date=new URLSearchParams(window.location.search).get('date');
  doc.addEventListener('DOMContentLoaded',()=>{if(!dialog.open&&!doc.querySelector?.('#atlas'))open('gps',undefined,date?{date}:undefined)},{once:true});
}
function filterView(name){
  if(name!=='geo'){turnOffPick();if(previewing)returnToPoint()}
  page=25;filter=name;
  refreshWork();
}
function renderEvents(){
  by('events').replaceChildren();
  by('more').hidden=page>=events.length;
  for(const item of events.slice(0,page)){
    const click=Number.isInteger(item.index)&&!!trace[item.index];
    const row=add(by('events'),click?'button':'div',null,'sl-event');
    row.dataset.kind=item.kind==='refuel'&&item.status!=='far'?'fuel':filter==='risk'||item.status==='far'?'risk':'normal';
    if(click){
      row.type='button';row.title='Найти точку на карте';
      row.onclick=()=>{
        if(row.parentElement)for(const n of row.parentElement.children)pressed(n,n===row);
        eventAt(item.index);
      };
    }
    const at=add(row,'time',clock(item.at));at.dateTime=item.at;
    const desc=add(row,'span',item.title);
    const amount=item.kind==='refuel'?[value(item.liters,'л',2),value(item.amountAzn,'₼',2)].join(' · ')+' · ':'';
    add(desc,'small',amount+item.detail);
  }
  if(!events.length){
    const noData=loading?'Загружаем точки…':requestError||(!car?'Машина не выбрана.':
      !trace.length&&filter!=='fuel'?'Нет GPS-точек за этот период.':filter==='fuel'?'Нет привязанных покупок за выбранное время.':
      filter==='geo'?'Нет зафиксированных посещений.':filter==='risk'?'По доступным измерениям отклонений не найдено.':'Нет событий за это время.');
    add(by('events'),'p',noData);
  }
}
function refreshWork(){
  if(!dialog.open||tab!=='day')return;
  for(const k of ['log','risk','geo','fuel'])pressed(by(k),k===filter);
  el('pref-zones').hidden=filter!=='geo';el('pref-rules').hidden=filter!=='risk';
  const midnight=selection?Date.parse(selection+'T00:00:00+04:00'):null;
  const since=span?span.from:selection?midnight:Date.now()-3600000;
  const until=selection?(span?.overnight?span.to+1:Math.min(midnight+86400000,span?span.to+1:Infinity)):Date.now()+1;
  const key=JSON.stringify([chosen,selection,!!loading,requestError,sources.fuel_status,sources.synced_at,
    selection?null:Math.floor(since/60000),car?.position?.is_fresh]);
  if(key!==workKey||sources.refuels!==windowData||!work){
    workKey=key;windowData=sources.refuels;
    const sales=(inline?.sales(car)||windowData||[]).filter(s=>{const t=Date.parse(s.occurred_at);return t>=since&&t<until});
    work=window.fleetReview.analyze({track:trace,live:!selection,car,zones:prefs.zones,rules:prefs.rules,refuels:sales});
    statsKey='';
  }
  if(statsKey===filter)return;
  statsKey=filter;
  label('for',car?.plate_number||'Разбор');
  label('range',span?dayText(selection)+' · '+interval(span):selection?selection.split('-').reverse().join('.'):'Последний час');
  const {alerts,visits,refills,ignitions,idleSec,idleLiters,idleAmount}=work;
  const base=[['В движении',duration(summary?.movingSec)],['Остановки',duration(summary?.stoppedSec)],['Проверить',alerts.length]];
  let totals=base,explain='';
  if(filter==='risk'){
    events=alerts;
    totals=[['Простой с зажиганием',duration(idleSec)],['Оценка, л',number(idleLiters,2)],['Оценка, ₼',number(idleAmount,2)]];
    explain='Простой — время, когда машина стоит с включённым зажиганием. Само зажигание не подтверждает работу двигателя.';
    if(prefs.rules.idleMin)explain+=' Предупреждение от '+number(prefs.rules.idleMin)+' мин подряд. В итог входят и короткие остановки.';
    if(idleAmount!=null)explain+=' Оценка по норме '+number(prefs.rules.idleLph,2)+' л/ч и цене '+value(prefs.rules.priceAzn,'₼/л',3)+'.';
    else explain+=idleSec==null?' Недостаточно показаний датчика.':' Для оценки укажи расход в час и цену литра.';
    if(!prefs.rules.workStart)explain+=' Рабочий график не задан.';
  }else if(filter==='geo'){
    events=visits;
    const inside=visits.filter(v=>v.durationSec!=null);
    totals=[['Зоны',prefs.zones.length],['Посещения',visits.length],['В зонах',inside.length?duration(inside.reduce((s,v)=>s+v.durationSec,0)):'—']];
    explain='Время считается между точками внутри каждой зоны. При пересечении зон интервалы могут совпадать.';
  }else if(filter==='fuel'){
    events=refills;
    totals=[['Заправки',refills.length],['Рядом с АЗС',refills.filter(r=>r.status==='near').length],['Проверить',refills.filter(r=>r.status==='far').length]];
    const fuelOff=!windowData;
    if(fuelOff)totals=totals.map(([title])=>[title,'—']);
    explain=(fuelOff?'Операции LUKOIL недоступны. Подключи кабинет или загрузи отчёт в разделе LUKOIL. ':
      sources.fuel_status==='error'?'Показан последний полученный отчёт. ':'')+
      'Для сверки нужны машина, GPS-точка в пределах 3 минут и координаты АЗС или зона с тем же названием. Расхождение требует проверки.';
  }else{
    const movement=(summary?.parts||[]).filter(part=>!part.omitFromLog).map(part=>{
      const from=trace[part.from],to=trace[part.to];
      const details=[duration(part.durationSec)];
      if(part.kind==='move')details.push('≈ '+value(part.distanceKm,'км',2),'до '+value(part.maxSpeed,'км/ч',0));
      if(part.estimatedSec)details.push('оценка скорости за '+duration(part.estimatedSec));
      if(part.kind==='gap')details.push('не учтено в пробеге');
      return {at:from.recorded_at,index:part.from,kind:part.kind,title:segmentTitle(part.kind)+' до '+clock(to.recorded_at),detail:details.join(' · ')};
    });
    const zones=[];
    for(const visit of visits){
      zones.push({...visit,title:'В зоне «'+visit.title+'»'});
      if(visit.durationSec){
        const t=Date.parse(visit.at)+visit.durationSec*1000;
        const index=trace.findIndex((p,i)=>i>visit.index&&Date.parse(p.recorded_at)>=t);
        if(index!==-1)zones.push({at:trace[index].recorded_at,title:'Последняя отметка в зоне',index,kind:'visit',detail:visit.title});
      }
    }
    events=[...movement,...ignitions,...zones,...refills].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
    explain='Нажми на событие, чтобы найти его на карте. Время Баку.'+estimateNote(summary)+
      (summary?.unknownSec?' Время без достоверных замеров — '+duration(summary.unknownSec)+'.':'')+
      (summary?.hiddenSec?' Пропуски до 8 с скрыты в журнале.':'');
  }
  stats(by('total'),totals);label('explain',explain);renderEvents();
}
for(const k of ['log','risk','geo','fuel'])by(k).onclick=()=>filterView(k);
by('more').onclick=()=>{page+=30;renderEvents()};
})();
