(()=>{
'use strict';
const by=id=>document.getElementById(id);
const panel=by('sources'), btn=document.createElement('button');
btn.type='button';
btn.id='feeds';
btn.className='export-action';
btn.setAttribute('aria-label','GPS и LUKOIL · Источники данных');
btn.setAttribute('aria-haspopup','dialog');
btn.innerHTML='<span class="dot"></span><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85"><circle cx="12" cy="12" r="7.5"/><path d="M12 1v6m0 10v6M1 12h6m10 0h6"/><circle cx="12" cy="12" r="1.5"/></svg><small>GPS</small>';
by('fleet-export').prepend(btn);
const states={gps:{},fuel:{}}, fetcher=window.fetch.bind(window);
const GPS_INTERVAL=4000;
const money=new Intl.NumberFormat('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2});
const localPreview=['localhost','127.0.0.1'].includes(window.location?.hostname);
const localURL='http://127.0.0.1:38764/report';
by('fuel-bridge').hidden=localPreview;
by('fuel-browser').hidden=localPreview;
const fleetOrigin=window.location.origin;
const fleetOrigins=new Set(['https://dewalla-fleet-view-61894.nanazon137.chatgpt.site','http://127.0.0.1:3000']);
const acceptsVisibleReport=fleetOrigins.has(fleetOrigin);
const fmt=new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Baku',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
const date=t=>t&&Number.isFinite(Date.parse(t))?fmt.format(new Date(t)):'время неизвестно';
const gpsFmt=new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Baku',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const gpsDate=t=>Number.isFinite(Date.parse(t))?gpsFmt.format(new Date(t)):'время неизвестно';
const text=(id,t)=>{const node=by(id);if(node.textContent!==t)node.textContent=t};
const tone=(key,value)=>{by(key+'-ind').dataset.tone=by(key+'-small').dataset.tone=value};
for(const id of ['gps','day','month','fuel']){
  by('show-'+id).onclick=()=>window.fleetMonitor?.view(id);
}
function message(code,source) {
  if(code==='LOCAL')return 'Нет связи с программой на ПК. Проверь запуск и разрешение доступа к локальной сети.';
  if(code==='LUKOIL_RATE')return 'Кабинет временно ограничил запросы. Повторим позже.';
  if(code==='BUSY')return 'Данные уже обновляются.';
  if(code==='SIGN_IN'||code==='LOGIN_REQUIRED')return 'Сессия истекла. Войдите в Dewalla Fleet снова.';
  if(code==='ORIGIN')return 'Открой панель в отдельной вкладке.';
  if(code?.endsWith('_CONFIG'))return localPreview?'Подключение пропущено. Для входа перезапусти локальный сервер.':'Подключение на сервере не настроено.';
  if(code?.endsWith('_AUTH'))return 'Кабинет отклонил вход. Нужно проверить доступ.';
  if(code==='GPS_DENIED')return 'Недостаточно прав для получения координат.';
  if(code==='GPS_EXPIRED')return 'Сессия трекера истекла. Восстанавливаем соединение.';
  if(code==='GPS_RATE')return 'Трекер ограничил частоту запросов. Повторим позже.';
  if(code?.endsWith('_FORMAT')||code?.endsWith('_REPORT'))return 'Не удалось прочитать ответ кабинета.';
  if(code==='LUKOIL_SIZE')return 'Отчёт больше 5 МБ. Выбери меньший период.';
  return source==='gps'?'Нет связи с GPS-сервисом.':'Кабинет недоступен. Можно загрузить отчёт вручную.';
}
// Expose plain-language diagnostics only, never raw portal errors or response text.
const phaseNames={landing:'открытии кабинета',login:'входе в кабинет',report:'открытии отчёта',purchases:'загрузке покупок',balance:'получении баланса',registry:'загрузке списка карт',limits:'получении лимитов'};
const sourceNames={auto:'кабинет LUKOIL',pc:'с ПК',extension:'из вкладки LUKOIL',file:'из файла или таблицы'};
const reportClock=new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Baku',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
const reportDate=d=>Number.isFinite(Date.parse(d?.synced_at))?reportClock.format(new Date(d.synced_at))+' по Баку':'дата неизвестна';
function fuelMessage(f){
  if(!f.error)return '';
  const c=f.error,reason=typeof f.stage==='string'?/^step\d{1,3}_([a-z0-9]+)$/.exec(f.stage)?.[1]:'';
  const phase=Object.hasOwn(phaseNames,f.phase)?phaseNames[f.phase]:'обновлении отчёта';
  const label=f.pc?'На ПК при ':'При ';
  let detail='';
  if(c==='SIGN_IN'||c==='LOGIN_REQUIRED')detail='Сессия истекла. Войдите в Dewalla Fleet снова.';
  else if(c==='LOCAL'||c==='ORIGIN'||c==='LUKOIL_CONFIG'||c==='BUSY')detail=message(c,'fuel');
  else if(reason==='timeout'||reason==='budget'||reason==='504'||reason==='522')
    detail=label+phase+' истекло время ожидания ответа LUKOIL.';
  else if(reason==='tls')detail=label+phase+' не удалось установить защищённое соединение с LUKOIL.';
  else if(reason==='dns')detail=label+phase+' не удалось найти сервер LUKOIL.';
  else if(reason==='socket'||reason==='refused'||reason==='fetch')detail=label+phase+' прервалось соединение с LUKOIL.';
  else if(reason==='challenge')detail='Для продолжения LUKOIL запросил дополнительную проверку. Откройте кабинет в браузере.';
  else if(c==='LUKOIL_RATE'||reason==='429')detail=label+phase+' LUKOIL ограничил частоту запросов.';
  else if(reason&&/^5\d\d$/.test(reason))detail=label+phase+' сервер LUKOIL временно недоступен.';
  else if(reason==='redirect')detail=label+phase+' LUKOIL перенаправил запрос на недоступную страницу.';
  else if(reason==='403')detail=label+phase+' LUKOIL отказал в доступе. Причиной могут быть вход, региональная доступность или ограничение кабинета. Если кабинет работает только из Азербайджана, запустите Connect на компьютере с таким доступом либо передайте видимый отчёт через расширение или импорт файла.';
  else if(c==='LUKOIL_AUTH'||reason==='401')detail=label+phase+' LUKOIL не подтвердил вход. Проверьте данные и сессию кабинета.';
  else if(c==='LUKOIL_FORMAT'||c==='LUKOIL_REPORT')detail=label+phase+' не удалось прочитать ответ LUKOIL.';
  else if(c==='LUKOIL_SIZE')detail=message(c,'fuel');
  else detail=label+phase+' нет ответа от LUKOIL.';
  if(f.data?.saved_source){
    const from=Object.hasOwn(sourceNames,f.data.saved_source)?' · '+sourceNames[f.data.saved_source]:'';
    return detail+' Показана сохранённая копия от '+reportDate(f.data)+from+'.';
  }
  if(f.data)return detail+' Показан отчёт от '+reportDate(f.data)+'.';
  if(!localPreview&&!f.pc&&c!=='SIGN_IN'&&c!=='ORIGIN'&&reason!=='403')detail+=' Загрузите выписку или подключите ПК.';
  return detail;
}

// File/clipboard, extension and PC reports stay in this tab unless the owner
// explicitly presses Save for this individual report. Never forward the file,
// auth, card number, GPS data, unrelated report fields or connection metadata.
let ownerStarted=false;
const snapshot={busy:false,confirm:false,uploaded:null,exists:false};
const isSiteOwner=()=>ownerStarted&&!localPreview&&window.location?.origin===fleetOrigin;
const manualSource=f=>f.imported?(f.tab?'extension':'file'):f.pc?'pc':'';
function portableReport(d){
  const valid=(v,re)=>typeof v==='string'&&re.test(v)?v:null;
  const suffix=v=>valid(v,/^\d{4}$/),card=v=>valid(v,/^\d{1,12}$/);
  const plate=v=>valid(v,/^\d{2}-[A-Z]{2}-\d{3}$/);
  const numeric=v=>Number.isFinite(v)?v:null;
  const words=v=>typeof v==='string'&&!/(?:pass(?:word)?|пароль|secret|bearer|cookie|token|pin)\s*[:= ]/i.test(v)?
    v.replace(/\d(?:[\s._/–—-]*\d){7,}/g,'••••').slice(0,140):null;
  const at=v=>new Date(v).toISOString();
  return {synced_at:at(d.synced_at),account_balance_azn:numeric(d.account_balance_azn??d.balance),
    skipped:Number.isSafeInteger(d.skipped)?d.skipped:0,
    warnings:(d.warnings||[]).filter(w=>typeof w==='string'&&/^LUKOIL_[A-Z_]{1,28}$/.test(w)),
    refuels:d.refuels.map((t,i)=>({id:valid(t.id,/^(?!.*\d(?:[._-]?\d){12,})[\w.-]{1,40}$/)??'sale-'+i,
      vehicle_plate:plate(t.vehicle_plate),card_id:card(t.card_id),card_suffix:suffix(t.card_suffix??t.suffix),
      station:words(t.station),fuel_type:words(t.fuel_type),liters:numeric(t.liters),amount_azn:numeric(t.amount_azn),occurred_at:at(t.occurred_at)})),
    cards:(d.cards||[]).map(c=>({suffix:suffix(c.suffix),card_id:card(c.card_id),vehicle_plate:plate(c.vehicle_plate),
      vehicle_group:words(c.vehicle_group),status:words(c.status),
      limits:(c.limits||[]).map(l=>({fuel_type:words(l.fuel_type),period:valid(l.period,/^(day|week|month)Limit$/),
        unit:valid(l.unit,/^(AZN|л)$/),limit_value:numeric(l.limit_value),spent:numeric(l.spent),remaining:numeric(l.remaining),
        usage_by_period:Object.fromEntries(['day','week','month'].map(k=>[k,numeric(l.usage_by_period?.[k])]))}))}))};
}
function storageNote(message='',tone=''){
  text('fuel-storage-note',message);
  by('fuel-storage-note').dataset.tone=tone;
}
function resetStorage(){
  snapshot.confirm=false;
  snapshot.uploaded=null;
  if(!snapshot.busy)storageNote();
}
function showStorage(){
  const f=states.fuel,d=f.data,manual=manualSource(f)&&d?.refuels?.length>0;
  const has=snapshot.exists,canSave=manual&&d!==snapshot.uploaded;
  const visible=isSiteOwner()&&(manual||has||snapshot.busy||!!by('fuel-storage-note').textContent);
  by('fuel-storage').hidden=!visible;
  if(!visible)return;
  text('fuel-storage-info',canSave?
    'Сохраните эту выборку на случай сбоя LUKOIL. Она заменит предыдущую копию. На сервер уйдут покупки, маски карт, доступные лимиты и баланс. Каждый импорт сохраняется отдельно по кнопке.':
    has?'При сбое LUKOIL откроется последняя сохранённая выборка. На сервере хранится одна зашифрованная копия.':'');
  by('fuel-storage-actions').hidden=snapshot.confirm||(!canSave&&!has);
  by('fuel-forget-confirm').hidden=!snapshot.confirm;
  by('fuel-save').hidden=!canSave;
  by('fuel-forget').hidden=!has;
  by('fuel-save').disabled=by('fuel-forget').disabled=snapshot.busy||!!f.active;
  by('fuel-forget-yes').disabled=by('fuel-forget-cancel').disabled=snapshot.busy;
}
async function storeReport(forget){
  const f=states.fuel,d=f.data,source=manualSource(f);
  if(!isSiteOwner()||snapshot.busy||f.active)return;
  if(forget?(!snapshot.confirm||!snapshot.exists):(!source||!d?.refuels?.length||d===snapshot.uploaded))return;
  snapshot.busy=true;
  by('fuel-connect').disabled=by('fuel-sync').disabled=true;
  storageNote(forget?'Удаляем копию…':'Сохраняем отчёт…');
  showStorage();
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),30000);
  try{
    const body=JSON.stringify(forget?{forget:true}:{source,report:portableReport(d)});
    const r=await fetcher('/api/fuel/snapshot',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
      signal:controller.signal,headers:{'X-Fleet-View':'1','Content-Type':'application/json',Accept:'application/json'},body});
    const result=await r.json().catch(()=>({}));
    if(!r.ok||result.ok!==true){
      const error=r.status===403||r.status===401?'Сохранение доступно только владельцу. Войдите снова.':
        r.status===400&&!forget?'Сервер отклонил отчёт. Проверьте формат и дату выгрузки. Более ранняя выборка не заменит новую.':
        'Хранилище недоступно. Повторите попытку.';
      storageNote(error,'issue');return;
    }
    snapshot.exists=!forget;
    snapshot.uploaded=forget||f.data!==d?null:d;
    if(forget&&f.data===d&&d?.saved_source){
      f.data=null;apply();
    }
    storageNote(forget?'Серверная копия удалена.':'Сохранён отчёт от '+reportDate(d)+' · операций '+d.refuels.length+'.','ok');
  }catch{storageNote('Нет подтверждения от сервера. Проверьте соединение и повторите попытку.','issue')}
  finally{clearTimeout(timeout);snapshot.confirm=false;snapshot.busy=false;by('fuel-connect').disabled=by('fuel-sync').disabled=false;renderFuel(f)}
}
by('fuel-save').onclick=()=>storeReport(false);
by('fuel-forget').onclick=()=>{
  if(!isSiteOwner()||!snapshot.exists||snapshot.busy)return;
  snapshot.confirm=true;storageNote();showStorage();by('fuel-forget-cancel').focus?.();
};
by('fuel-forget-cancel').onclick=()=>{snapshot.confirm=false;showStorage();by('fuel-forget').focus?.()};
by('fuel-forget-yes').onclick=()=>storeReport(true);
panel.addEventListener('close',()=>{snapshot.confirm=false;showStorage()});

function status(s,key){
  if(key==='fuel'&&s.data?.saved_source&&s.error)return 'stale';
  return s.imported?'imported':s.error?'error':!s.data?'loading':
    (key==='gps'?s.data.vehicles?.length:s.data.refuels?.length||s.data.cards?.length)?'ok':'empty';
}
function fresh(v,now=Date.now()) {
  const age=now-Date.parse(v.position?.recorded_at);
  return !!v.position?.is_fresh&&age>=0&&age<=600000&&!states.gps.error;
}
function el(tag,label,parent){
  const node=document.createElement(tag);node.textContent=label;parent.append(node);return node;
}
let gpsRowsKey='',fuelView=[];
function render(){
  const {gps:g,fuel:f}=states, rows=g.data?.vehicles||[], now=Date.now();
  const current=rows.filter(v=>fresh(v,now)).length;
  const summary=g.error?message(g.error,'gps'):!g.data?'Запрашиваем координаты…':
    !rows.length?'В аккаунте нет доступных машин.':'Свежий сигнал у '+current+' из '+rows.length+' · Проверено '+gpsDate(g.data.synced_at);
  const c=g.error?'issue':!g.data?'':current===rows.length&&current?'ok':'old';
  btn.querySelector('.dot').dataset.tone=c;
  btn.title='Источники данных · '+summary+' · LUKOIL '+(f.error?(f.data?'устаревший отчёт':'недоступен'):f.imported?'импорт':f.data?'подключён':'обновляется');
  tone('gps',c);text('gps-status',summary+(g.data?.warnings?.includes('GPS_DENIED')?' Нет доступа к истории.':''));
  window.fleetMonitor?.tick();
  const key=JSON.stringify(rows.map(v=>[v.plate_number,v.name,v.position,fresh(v,now)]));
  if(key!==gpsRowsKey){
    gpsRowsKey=key;
    renderLocations(rows,now);
  }
  const fuelState=[f.data,f.error,f.active,f.imported,f.pc,f.tab,f.pasted,f.stage,f.phase,snapshot.uploaded];
  if(!fuelView.length || fuelState.some((item,i)=>item!==fuelView[i])){
    fuelView=fuelState;
    renderFuel(f);
  }
  for(const [key,s] of Object.entries(states)){
    const waiting=!!s.active&&!s.silent;
    by(key+'-sync').disabled=waiting||(key==='fuel'&&snapshot.busy);
    text(key+'-sync',waiting?'Обновляем…':s.imported?'К кабинету':'Обновить');
  }
}
function renderLocations(rows,now){
  by('gps-cars').replaceChildren();
  for(const car of rows) {
    const p=car.position, link=el(p?'a':'div','',by('gps-cars'));
    link.className='car';
    if(p){link.href='https://www.openstreetmap.org/?mlat='+p.latitude+'&mlon='+p.longitude+'#map=16/'+p.latitude+'/'+p.longitude;link.target='_blank';link.rel='noopener noreferrer'}
    if(!fresh(car,now))link.dataset.old='1';
    const title=el('div','',link);title.className='row';
    el('strong',car.plate_number,title);
    el('em',!p?'Нет координат':!fresh(car,now)?'Последняя точка':p.speed_kmh==null?'На связи':Math.round(p.speed_kmh)+' км/ч',title);
    if(car.name){
      const label=String(car.name).normalize('NFD').replace(/[\u0300-\u036f]/g,'');
      el('small',/sprinter/i.test(label)?'Mercedes-Benz Sprinter':/transit/i.test(label)?'Ford Transit':car.name,link);
    }
    if(p) {
      const row=el('div','',link);row.className='line';
      el('span','Сигнал '+gpsDate(p.recorded_at),row);
      el('span',p.latitude.toFixed(5)+', '+p.longitude.toFixed(5)+' ↗',row);
    }
  }
}
function renderFuel(f){
  const d=f.data, tx=d?.refuels||[];
  const issue=fuelMessage(f);
  tone('fuel',issue?d?'old':'issue':f.imported?'old':d?'ok':'');
  by('fuel-status').dataset.state=issue?d?'stale':'error':'';
  const imported=f.tab?'Таблица из кабинета':f.pasted?'Вставленная таблица':'Отчёт из файла';
  text('fuel-status',issue||(f.imported?imported+' · '+reportDate(d)+' · '+(snapshot.uploaded===d?'есть копия на сервере':'только в этой вкладке'):
    f.active&&f.pc?'Запрашиваем отчёт с ПК…':!d?'Загружаем отчёт…':(f.pc?'С ПК · ':'')+'Отчёт за 365 дней · '+reportDate(d)));
  text('fuel-connect',f.pc?'Отключить ПК':'Подключить ПК');
  if(f.pc)by('fuel-bridge').open=true;
  showStorage();
  by('fuel-overview').hidden=!d;
  if(d) {
    const total=tx.reduce((a,t)=>a+Math.round(t.amount_azn*100),0)/100;
    const unassigned=tx.filter(t=>!t.vehicle_plate&&!t.vehicle_id);
    const unlinked=unassigned.reduce((a,t)=>a+Math.round(t.amount_azn*100),0)/100;
    text('fuel-total',money.format(total)+' ₼');
    text('fuel-detail','Покупки LUKOIL · операций '+tx.length+' · '+money.format(tx.reduce((a,t)=>a+t.liters,0))+' л');
    text('fuel-notes',[d.account_balance_azn!=null?'Баланс '+money.format(d.account_balance_azn)+' ₼':'',
      d.warnings?.includes('LUKOIL_AUTH')?'Кабинет не подтвердил доступ к лимитам':'',
      unassigned.length?'Без привязки к машине '+money.format(unlinked)+' ₼':'',d.skipped?'Пропущено строк '+d.skipped:''].filter(Boolean).join(' · '));
  }
}
const monthly={revision:0,data:null,active:null,due:0,timer:null,status:'loading',ids:''};
function updateMonth(force=false){
  const m=monthly;
  if(m.active)return m.active;
  const ids=(states.gps.data?.vehicles||[]).map(row=>row.id).filter(Boolean).map(String).sort().join('/');
  if(!ids || document.hidden)return;
  if(m.ids!==ids){
    m.ids=ids;m.data=null;m.due=0;m.status='loading';
  }
  // Successful position polls must not keep re-arming the separate report.
  if(!force && m.timer!=null && m.due>Date.now())return;
  clearTimeout(m.timer);
  if(!force && m.due>Date.now()){
    if(Number.isFinite(m.due))m.timer=setTimeout(()=>updateMonth(),m.due-Date.now());
    return;
  }
  const stop=new AbortController(),timeout=setTimeout(()=>stop.abort(),86000);
  m.active=(async()=>{
    let delay=30*60*1000;
    try{
      const response=await fetcher('/api/month',{credentials:'same-origin',cache:'no-store',redirect:'error',
        signal:stop.signal,headers:{'X-Fleet-View':'1',Accept:'application/json'}});
      const data=await response.json();
      if(!response.ok||!Array.isArray(data.vehicles)){
        if(data.error==='BUSY'){delay=4500;return}
        if(['GPS_AUTH','GPS_CONFIG','GPS_DENIED','SIGN_IN'].includes(data.error)){
          delay=Infinity;
          m.data=null;
        }else delay=Math.max(3000, (Number(data.retry)||90)*1000);
        m.status=m.data?'stale':'error';
      }else{
        if(reportSignature(m.data)!==reportSignature(data))m.revision++;
        m.data=data;
        m.status=data.status;
        if(data.more||data.intervals_more)delay=1800;
        if(data.status==='stale')delay=Math.max(60000,(Number(data.retry)||90)*1000);
      }
    }catch{m.status=m.data?'stale':'error';delay=120000}
    finally{
      clearTimeout(timeout);m.active=null;m.due=Date.now()+delay;
      if(!document.hidden&&Number.isFinite(delay))m.timer=setTimeout(()=>updateMonth(),delay);
      apply();
    }
  })();
  return m.active;
}

// The history and fuel response objects are immutable between their own
// refreshes. Avoid serializing a year's worth of receipts every four seconds.
const signatures=new WeakMap();
function reportSignature(data) {
  if(!data)return '';
  if(!signatures.has(data))signatures.set(data,JSON.stringify({...data,synced_at:undefined}));
  return signatures.get(data);
}
let previous={},fuelRevision=0;
function apply(){
  const {gps:g,fuel:f}=states;
  const now=Date.now();
  const rows=(g.data?.vehicles||[]).map(v=>{
    const row={...v,position:v.position?{...v.position,is_fresh:fresh(v,now)}:null};
    if(Array.isArray(v.track))row.track=v.track.filter(point=>{
      const age=now-Date.parse(point?.recorded_at);
      return age>=0 && age<=3600000;
    });
    return row;
  });
  const flags={gps_status:status(g,'gps'),fuel_status:status(f,'fuel'),
    month_status:monthly.status==='loading'&&g.error?'error':monthly.status,month_synced_at:monthly.data?.synced_at||null,
    month_revision:monthly.revision,month_more:!!monthly.data?.more,
    month_intervals_more:!!monthly.data?.intervals_more,month_intervals_incomplete:!!monthly.data?.intervals_incomplete,
    gps_error:g.error||null,fuel_error:f.error||null,fuel_message:fuelMessage(f)};
  // Keep the actual fix timestamps, path and freshness changes. The GPS
  // request time belongs in the source panel only. Re-evaluate the rolling
  // calendar when Baku enters a new hour, even if a parked van hasn't moved.
  const key={live:JSON.stringify([rows,flags,Math.floor(now/3600000)]),
    month:reportSignature(monthly.data),fuel:reportSignature(f.data)};
  if(key.live!==previous.live || key.month!==previous.month || key.fuel!==previous.fuel){
    if(key.fuel!==previous.fuel)fuelRevision++;
    previous=key;
    const reports=new Map((monthly.data?.vehicles||[]).map(v=>[String(v.id),v]));
    const vehicles=rows.map(v=>({...v,...reports.get(String(v.id))}));
    const next={...(f.data||{}),vehicles,...flags,fuel_revision:fuelRevision};
    window.dewallaSnapshot=next;
    window.dispatchEvent(new CustomEvent('dewalla-snapshot',{detail:next}));
  }else if(window.dewallaSnapshot.synced_at!==f.data?.synced_at){
    window.dewallaSnapshot={...window.dewallaSnapshot,synced_at:f.data?.synced_at};
  }
  render();
}
function schedule(kind,delay) {
  const s=states[kind];
  clearTimeout(s.timer);
  s.due=Date.now()+delay;
  if(!document.hidden&&!s.imported)s.timer=setTimeout(()=>refresh(kind),delay);
}
async function refresh(kind,manual=false) {
  const s=states[kind];
  if(!s || s.active || (document.hidden&&(kind==='gps'||!manual)) || (!manual&&s.imported))return s?.active;
  if(kind==='fuel'&&snapshot.busy){if(!manual)schedule(kind,5000);return}
  if(kind==='fuel'){snapshot.confirm=false;by('file-result').hidden=true}
  clearTimeout(s.timer);
  const gen=s.gen=(s.gen||0)+1;
  const started=Date.now();
  s.silent=kind==='gps'&&!manual&&!!s.data;
  // Default network backoff stays separate from the successful GPS cadence.
  let delay=kind==='gps'?60000:600000;
  const stop=new AbortController(),timer=setTimeout(()=>stop.abort(),kind==='gps'?29500:(s.pc||localPreview)?190000:26000);
  s.abort=stop;
  s.active=(async()=>{
    try {
      const res=s.pc?await fetcher(localURL,{method:'GET',mode:'cors',credentials:'omit',
        redirect:'error',referrerPolicy:'no-referrer',signal:stop.signal,headers:{'X-Dewalla-Fleet':'1'}}):
        await fetcher('/api/'+kind,{credentials:'same-origin',cache:'no-store',redirect:'error',
        signal:stop.signal,headers:{'X-Fleet-View':'1',Accept:'application/json'}});
      const data=await res.json().catch(()=>({}));
      if(s.gen!==gen)return;
      if(data.error==='BUSY'&&!s.imported){delay=4500;return}
      if(kind==='fuel'){s.stage=data.stage;s.phase=data.phase}
      if(!res.ok||!Array.isArray(data[kind==='gps'?'vehicles':'refuels'])){
        s.error=data.error||(res.status===401?'SIGN_IN':'NETWORK');
        const retry=Number(data.retry);
        if(Number.isFinite(retry)&&retry>0)delay=Math.max(3000,retry*1000);
      }else{
        s.data=data;s.error=null;
        if(kind==='fuel'){
          resetStorage();
          s.imported=false;s.tab=false;s.pasted=false;
          if(!s.pc){
            const reconcileAfter=data.binding_retry_after;
            if(!data.saved_source&&data.binding_status==='pending'&&Number.isInteger(reconcileAfter)&&reconcileAfter>=60&&reconcileAfter<=120)
              delay=reconcileAfter*1000;
            snapshot.exists=!!(data.has_snapshot||data.saved_source);
            if(data.saved_source){
              s.error=data.saved_error||'LUKOIL_NETWORK';
              if(Number(data.retry)>0)delay=Math.max(3000,Number(data.retry)*1000);
            }
          }
        }
        if(kind==='gps'){
          // Aim for start + 4 s. If the response took longer than a slot,
          // skip missed slots instead of firing a series of catch-up calls.
          const elapsed=Math.max(0,Date.now()-started);
          delay=GPS_INTERVAL-(elapsed%GPS_INTERVAL);
        }
      }
    }catch{
      if(s.gen===gen){
        s.error=s.pc?'LOCAL':'NETWORK';
        if(kind==='fuel'){s.phase=null;s.stage=stop.signal.aborted?'step1_timeout':null}
      }
    }
    finally{
      clearTimeout(timer);
      if(s.gen===gen){
        s.abort=null;s.active=null;
        if((s.data?.saved_source||!s.data?.warnings?.includes('LUKOIL_AUTH')) && !['_AUTH','_CONFIG','_DENIED','SIGN_IN','LOCAL'].some(k=>s.error?.endsWith(k)))schedule(kind,delay);
        else s.due=Infinity;
        apply();
        if(kind==='gps'&&!s.error){if(s.data?.vehicles?.length)updateMonth();else{monthly.status='error';apply()}}
      }
    }
  })();
  if(!s.silent)render();
  return s.active;
}
window.dewallaRefresh=kind=>kind==='month'?updateMonth(true):kind==='fuel'&&states.fuel.imported ? (openPanel('fuel'),Promise.resolve()) :
   ['gps','fuel'].includes(kind)?refresh(kind,true):Promise.all([refresh('gps'),refresh('fuel')]);
for(const key of ['gps','fuel']) by(key+'-sync').onclick=()=>refresh(key,true);
function openPanel(view){
  render();
  if(!panel.open)panel.showModal();
  window.fleetMonitor?.open(view);
}
btn.onclick=()=>window.dewallaOpenMap?.()||openPanel('gps');
by('sources-close').onclick=()=>panel.close();
panel.addEventListener('click',e=>{if(e.target===panel){const b=panel.getBoundingClientRect();if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)panel.close()}});
panel.addEventListener('keydown',e=>e.stopPropagation());
by('fuel-connect').onclick=()=>{
  if(snapshot.busy)return;
  resetStorage();
  const f=states.fuel;
  f.stage=null;f.phase=null;
  clearTimeout(f.timer);
  f.gen=(f.gen||0)+1;
  f.abort?.abort();f.active=null;f.pc=!f.pc;
  f.data=null;f.error=null;
  f.imported=false;by('file-result').hidden=true;
  f.error=null;apply();
  return refresh('fuel',true);
};
by('fuel-open').onclick=()=>by('fuel-file').click();
by('fuel-file').onchange=e=>{
  const file=e.target.files[0];e.target.value='';
  if(file)return readFile(file,false);
};
by('apply-paste').onclick=()=>{
  const area=by('tab-separated');
  if(!area.value.trim())return area.focus();
  const file=new File([area.value],'visible.tsv',{type:'text/tab-separated-values'});
  area.value='';
  return readFile(file,true);
};
function useReport(data,mode) {
  resetStorage();
  const f=states.fuel;
  f.stage=null;f.phase=null;
  clearTimeout(f.timer);
  f.data=data;f.imported=true;f.pc=false;f.tab=mode==='tab';f.pasted=mode==='paste';
  f.error=null;f.active=null;f.gen=(f.gen||0)+1;
  by('file-result').hidden=true;apply();
}
// Only a same-window transfer on this named, private site is accepted.
// No credentials, account totals or data from another site are requested.
window.addEventListener('message',e=>{
  if(!acceptsVisibleReport || e.source!==window || e.origin!==fleetOrigin || window.location?.origin!==fleetOrigin ||
    e.data?.type!=='dewalla-visible-report'||typeof e.data.nonce!=='string')return;
  const r=e.data.report;
  let ok=false;
  try{
    if(!Array.isArray(r?.refuels)||!r.refuels.length||r.refuels.length>20000||
       !Array.isArray(r.cards)||r.cards.length>20000||!Number.isFinite(Date.parse(r.synced_at)))throw Error();
    if(r.refuels.some(t=>!Number.isFinite(t?.amount_azn)||!Number.isFinite(t?.liters)||
       t.liters<=0||t.amount_azn<0||!Number.isFinite(Date.parse(t.occurred_at))||
       (t.card_suffix&&!/^\d{4}$/.test(t.card_suffix))))throw Error();
    const refuels=r.refuels.map(t=>({id:String(t.id),vehicle_plate:t.vehicle_plate,card_suffix:t.card_suffix,
      occurred_at:t.occurred_at,station:t.station,fuel_type:t.fuel_type,liters:t.liters,amount_azn:t.amount_azn}));
    const cards=r.cards.filter(c=>/^\d{4}$/.test(c?.suffix)).map(c=>({suffix:c.suffix,vehicle_plate:c.vehicle_plate,limits:[]}));
    useReport({cards,refuels,skipped:Number(r.skipped)||0,synced_at:r.synced_at,account_balance_azn:null},'tab');
    ok=true;
  }catch{}
  window.postMessage({type:'dewalla-tab-received',nonce:e.data.nonce,ok},fleetOrigin);
});
async function readFile(file,paste) {
  by('file-result').hidden=false;text('file-result','Читаем отчёт…');by('fuel-open').disabled=true;
  let worker,timeout;
  try{
    if(file.size>5*1024*1024)throw Error('LUKOIL_SIZE');
    worker=new Worker('/report-worker.js');
    const data=await new Promise((ok,fail)=>{
      timeout=setTimeout(()=>fail(Error()),15000);
      worker.onmessage=({data})=>data.error?fail(Error(data.error)):ok(data.report);
      worker.onerror=()=>fail(Error());
      worker.postMessage(file);
    });
    if(!data.refuels.length)throw Error();
    useReport(data,paste?'paste':'file');
  }catch(err){
    text('file-result',err.message==='LUKOIL_SIZE'?'Отчёт слишком большой. Сократи период.':
      'Покупки не найдены. Проверь заголовки и формат выгрузки. Предыдущие данные сохранены.');
  }finally{clearTimeout(timeout);worker?.terminate();by('fuel-open').disabled=false}
};
function visible(){
  clearTimeout(monthly.timer);monthly.timer=null;
  if(!document.hidden){apply();if(!states.gps.error)updateMonth()}
  for(const [k,s] of Object.entries(states)){
    clearTimeout(s.timer);
    if(!document.hidden&&!s.imported&&!s.active&&s.due!==Infinity){
      if(!s.due||s.due<=Date.now())refresh(k);else schedule(k,s.due-Date.now());
    }
  }
}
function startSources(){
ownerStarted=true;
document.addEventListener('visibilitychange',visible);
window.addEventListener('online',visible);
visible();
}
if(window.dewallaAtlas)window.addEventListener('atlas-owner',startSources,{once:true});else startSources();
})();
