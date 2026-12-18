;(()=>{
'use strict';
const by=id=>document.getElementById(id);
const app=by('atlas'), {day,add,esc,money,num,recompute}=AtlasFinance;
const C=AtlasControls,access=window.AtlasAccess,local=['localhost','127.0.0.1'].includes(location.hostname);
function icon(name,size=19){return '<svg aria-hidden="true" focusable="false" width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">'+(window.atlasIcons[name]||window.atlasIcons.circle)+'</svg>'}
const pages={overview:['Обзор','layout-dashboard'],shifts:['Смены','clock-3'],cars:['Машины','car'],fuel:['Топливо','fuel'],map:['Карта','map'],reports:['Отчёты','chart-column'],settings:['Настройки','settings'],driver:['Водитель','smartphone']};
const title={overview:'Финансовый обзор',cars:'Автомобили',shifts:'Рабочие смены',fuel:'Топливо и карты',reports:'Отчёты'};
const jheaders={'X-Fleet-View':'1'};
async function api(url,body){
 const res=await fetch(url,{headers:{...jheaders,...(body?{'Content-Type':'application/json'}:{})},method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(body?40000:16000)});
 const data=await res.json().catch(()=>({}));
 if(loaded&&ctx.crew.passwordLogin){
  if(res.status===401 || (data.role&&(data.userId!==ctx.crew.userId||data.role!==ctx.crew.role))){
   access.leave();
   throw Object.assign(Error('Войдите ещё раз.'),{code:'LOGIN_REQUIRED'});
  }
  if(data.role)data.passwordLogin=true;
 }
 if(!res.ok||!data.role)throw Object.assign(Error(data.message|| (res.status===401?'Откройте сайт, выполнив вход через ChatGPT.':'Хранилище смен недоступно. Повторите попытку.')),{code:data.error||'CONNECTION'});
 return data
}
async function photo(id){
 const res=await fetch('/api/photo?id='+encodeURIComponent(id),{headers:jheaders,cache:'no-store',redirect:'error'});
 if(res.status===401&&ctx.crew.passwordLogin)access.leave();
 if(!res.ok)throw Error('Снимок недоступен');
 return res.blob()
}
function toast(text){
 let el=by('atlas-toast');
 if(!el){el=document.createElement('div');el.id='atlas-toast';el.setAttribute('role','status');document.body.appendChild(el)}
 el.textContent=text;el.hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.hidden=true,4400)
}
let queue=Promise.resolve(),version=0,cleanup,view='',loaded=false,refreshNeeded=false,lastSignature='';
function post(body){
 const work=async()=>{
  ++version;
  const crew=await api('/api/crew',body);++version;
  ctx.crew=crew;recompute(ctx);
  if(body.action==='end'&&crew.role==='owner')window.dewallaRefresh?.('month');
  return crew
 };
 const next=queue.then(work,work);queue=next.catch(()=>{});return next
}
const van=(car,hero=false)=>'<span class="a-van'+(hero?' hero':'')+'" data-vehicle-art="'+esc(car.model||car.name)+'" data-hero="'+(hero?1:0)+'"></span>';
const ctx={data:{},today:day(),params:new URLSearchParams(location.search),icon,esc,money,num,day,go,van,post,render,photo,toast,filter,crew:{drivers:[],shifts:[]}};
function period(){
 const q=ctx.params=new URLSearchParams(location.search);
 ctx.today=day();
 ctx.followMonth=C.followsMonth(q);
 const scope=C.resolveScope(q,ctx.today);
 // Keep the bare address live across month boundaries, but carry the resolved
 // dates and preset together when moving between views or picking a vehicle.
 for(const [key,value] of Object.entries(scope))q.set(key,value);
 ctx.from=scope.from;ctx.to=scope.to;ctx.carId=q.get('car')||'';
 view=q.get('view')==='gps'?'map':Object.hasOwn(pages,q.get('view'))?q.get('view'):'overview';
 if(ctx.crew.role==='driver')view='driver';
 ctx.view=view;if(!ctx.scheduleMode||ctx.scheduleMode==='auto')ctx.scheduleScenario=AtlasSchedule.defaultScenario(ctx);recompute(ctx)
}
function go(next,params={},live=ctx.followMonth){
 if(!Object.hasOwn(pages,next))return;
 const source=new URLSearchParams(location.search);
 if(next==='overview'&&!Object.keys(params).length){
  const prior=C.overviewReturn(source,history.state,day());
  if(prior){const {live:follow,...p}=prior;live=follow;params=p}
 }
 const query=C.scopeQuery(ctx,next,params,live);
 const ownerScope=C.overviewParent(ctx,source,history.state,query);
 history.replaceState({...history.state,sy:scrollY},'');
 const url=location.pathname+'?'+query;
 if(url===location.pathname+location.search){render();return}
 history.pushState({returnTo:true,sy:0,...(ownerScope?{ownerScope}:{})},'',url);
 render();scrollTo(0,0)
}
function filter(params){
 const f=Object.fromEntries(ctx.params);
 for(const k of ['receipt','shift','at','until','date','create','vehicle','driver','unassigned','calculated','origin','shiftday','shiftBackCar','shiftBackStatus','shiftBackPerson','purchase'])delete f[k];
 const live=Object.hasOwn(params,'period')?params.period==='month':ctx.followMonth;
 go(view,{...f,...params,view},live)
}
function navLink(k){
 const [name,symbol]=pages[k],on=k===view;
 return '<button data-route="'+k+'" '+(on?'aria-current="page"':'')+'>'+icon(symbol,20)+'<span>'+name+'</span></button>'
}
function head(){
 const light=document.documentElement.classList.contains('light');
 const button=(act,i,n)=>'<button class="a-action" title="'+n+'" aria-label="'+n+'" data-ui="'+act+'">'+icon(i,20)+'</button>';
 const brand='<button class="a-brand" data-route="overview"><img src="/dewalla.svg" width="32" height="32" alt="">Dewalla<span>Fleet</span></button>';
 const help=local?'<button class="a-download" data-ui="help" aria-label="Помощь" title="Помощь">'+icon('circle-help',18)+'<span>Помощь</span></button>':'';
 return '<header class="a-header"><div class="a-top">'+brand+'<nav aria-label="Основное меню">'+['overview','shifts','cars','fuel','map','reports'].map(navLink).join('')+'</nav><div class="a-actions">'+help+button('theme',light?'moon':'sun','Сменить тему')+button('prefs','settings','Настройки')+'<button class="a-driver" title="Кабинет водителя" aria-label="Кабинет водителя" data-route="driver">'+icon('user-round',19)+'</button>'+(ctx.crew.passwordLogin?access.exit(icon,'auth-top'):'')+'</div></div></header>'+
 '<nav class="a-bottom" aria-label="Разделы">'+['overview','shifts','fuel','map'].map(navLink).join('')+'<button data-ui="more" '+(['cars','reports','settings'].includes(view)?'aria-current="page"':'')+'>'+icon('ellipsis',20)+'<span>Ещё</span></button></nav>'
}
function scenarioScope(s){
 const car=s.vehicleId&&ctx.cars.find(c=>String(c.id)===s.vehicleId);
 return s.vehicleId?(car?.plate||'Выбранная машина'):'Весь парк'
}
function scheduleStrip(){
 if(ctx.crew.role!=='owner'||!['overview','cars','fuel','reports','shifts'].includes(view))return '';
 const s=ctx.scheduleScenario,invalid=ctx.crew.scheduleConfig==='invalid';
 const here=s&&!(s.from>ctx.to||s.to<ctx.from||ctx.carId&&s.vehicleId&&ctx.carId!==s.vehicleId);
 const actual=AtlasSchedule.windowAt(Date.parse(ctx.today+'T12:00:00+04:00'),ctx.carId||'__fleet__',{rules:(ctx.crew.scheduleRules||[]).filter(r=>ctx.carId||!r.vehicleId),calculateToday:false}).window;
 const title=s?(ctx.scheduleMode==='manual'?'Пробный график ':'Расчёт по обычному графику ')+s.start+'–'+s.end:'График работы';
 const detail=invalid?'Ошибка в файле правил. Автоматический расчёт недоступен.':
  s?((here?'':'Не в текущем фильтре · ')+C.range(s.from,s.to)+' · '+scenarioScope(s)+' · ежедневно на даты без правила, не исторический факт'):
  (actual&&actual.source==='confirmed'?'Подтверждено на '+ctx.today.split('-').reverse().join('.')+': '+actual.label+' · журнал смен отдельно':ctx.crew.scheduleRules?.length?'Датированные правила и журнал':'Датированный график не задан. Можно проверить рабочее окно без записи смены.');
 return '<div class="a-policy-row"><div><b>'+esc(title)+'</b><span>'+esc(detail)+'</span></div>'+
  '<button type="button" class="a-btn" data-ui="schedule">'+icon('clock-3',17)+(s?'Изменить расчёт':'Настроить расчёт')+'</button>'+(s?'<button type="button" class="a-btn" data-ui="schedule-off">Без сценария</button>':'')+'</div>'
}
function scheduleDialog(){
 if(ctx.crew.role!=='owner'||by('a-schedule-dialog'))return;
 const curr=ctx.scheduleScenario,crew=ctx.crew,invalid=crew.scheduleConfig==='invalid',rules=AtlasSchedule.datedRules(crew.scheduleRules);
 const [from,to,start,end,v]=curr?[curr.from,curr.to,curr.start,curr.end,curr.vehicleId]:[ctx.from,ctx.to,'09:00','18:00',ctx.carId||''];
 const choices=[['','Весь парк'],...ctx.cars.map(c=>[String(c.id),c.plate||c.name])];
 if(v&&!choices.some(([id])=>id===v))choices.push([v,'Выбранная машина']);
 const d=document.createElement('dialog');d.id='a-schedule-dialog';d.className='a-policy-dialog';d.setAttribute('aria-labelledby','a-schedule-title');
 const field=(name,type,label,value)=>'<label>'+label+'<input class="a-field" name="'+name+'" type="'+type+'" required value="'+esc(value)+'" '+(type==='date'?'min="2000-01-01" max="'+esc(ctx.today)+'"':'step="60"')+'></label>';
 const rawRules=rules.map(r=>'<li><b>'+esc(r.start+'–'+r.end)+'</b> · '+esc(scenarioScope(r))+' · '+esc(r.from+' → '+(r.to||'без даты окончания'))+' · '+(r.source==='confirmed'?'подтверждён':'расчётный')+'</li>').join('');
 d.innerHTML='<form><div class="a-policy-top"><div><small>Аналитика · время Баку</small><h2 id="a-schedule-title">График работы</h2></div><button type="button" class="a-btn" data-cancel aria-label="Закрыть">×</button></div>'+
  '<p>'+(invalid?'Файл правил не принят. Исправьте дату или пересечение в настройках источника. Расчёт без действующего графика недоступен.':
    'Журнал показывает, открыл ли водитель смену. График отвечает на другой вопрос: когда была покупка или поездка относительно рабочего окна.')+'</p>'+
  '<details><summary>Правила на даты · '+rules.length+'</summary>'+(rawRules?'<ul>'+rawRules+'</ul>':'<p>Нет загруженных правил. Для сегодняшнего дня 09:00–18:00 может показываться как предварительный расчёт; час окончания не подтверждён. Прошлые даты не получают этот график автоматически.</p>')+'</details>'+
  '<fieldset '+(invalid?'disabled':'')+'><legend>Пробный расчёт</legend><p>Окно повторяется каждый день выбранного диапазона, если на дату нет правила. Начало входит в окно, конец уже вне окна. Результат останется в этой вкладке: журнал, утверждённый график и данные водителей не меняются. За границей окна не означает нарушение.</p>'+
  '<div class="a-policy-fields">'+field('from','date','С даты',from)+field('to','date','По дату включительно',to)+
  field('start','time','Начало окна',start)+field('end','time','Конец окна (вариант)',end)+'</div>'+
  '<div class="a-policy-presets"><button type="button" data-use-dates>Даты с экрана</button><button type="button" data-until="18:00">Проверить до 18:00</button><button type="button" data-until="19:00">До 19:00</button></div>'+
  '<label>Применить к<select name="vehicleId">'+choices.map(([id,label])=>'<option value="'+esc(id)+'" '+(v===id?'selected':'')+'>'+esc(label)+'</option>').join('')+'</select></label></fieldset>'+
  '<p class="a-policy-error" role="alert" aria-live="polite"></p><div class="a-policy-actions">'+(ctx.scheduleMode&&ctx.scheduleMode!=='auto'&&AtlasSchedule.defaultScenario(ctx)?'<button type="button" class="a-btn" data-auto>По обычному графику</button>':'')+(curr?'<button type="button" class="a-btn" data-off>Убрать сценарий</button>':'')+
  '<button type="submit" class="a-btn" '+(invalid?'disabled':'')+'>Рассчитать за даты</button></div></form>';
 document.body.appendChild(d);const f=d.querySelector('form');
 d.addEventListener('close',()=>{d.remove();document.querySelector('[data-ui="schedule"]')?.focus({preventScroll:true})},{once:true});
 d.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;
  if(b.hasAttribute('data-cancel')){d.close();return}
  if(b.hasAttribute('data-use-dates')){f.elements.from.value=ctx.from;f.elements.to.value=ctx.to}
  if(b.dataset.until)f.elements.end.value=b.dataset.until;
  if(b.hasAttribute('data-auto')){ctx.scheduleMode='auto';d.close();render();toast('Расчёт следует выбранному периоду и машине');return}
  if(b.hasAttribute('data-off')){ctx.scheduleMode='off';ctx.scheduleScenario=null;d.close();render();toast('Пробный график выключен')}
 });
 f.addEventListener('submit',e=>{
  e.preventDefault();if(invalid||ctx.crew.role!=='owner'||ctx.crew.scheduleConfig==='invalid')return;
  const values=Object.fromEntries(new FormData(f));
  const s=AtlasSchedule.scenarioRule(values);
  if(!s||s.to>ctx.today||!choices.some(([id])=>id===s.vehicleId)){d.querySelector('[role=alert]').textContent='Проверь даты, часы и машину. Начало и конец окна должны отличаться, конечная дата не раньше начальной.';return}
  ctx.scheduleMode='manual';ctx.scheduleScenario=s;d.close();render();toast('Расчёт применён только в этой вкладке')
 });d.showModal()
}
function heading(){
 return '<div class="a-heading-shell"><div class="a-toolbar"><h1>'+esc(title[view]||pages[view][0])+'</h1>'+(view!=='settings'?'<div class="a-filters"><label class="a-select">'+icon('car',18)+'<select id="a-fleet" aria-label="Автомобиль"><option value="">Весь парк</option>'+ctx.cars.map(c=>'<option value="'+esc(c.id)+'" '+(c.id===ctx.carId?'selected':'')+'>'+esc(c.plate)+'</option>').join('')+(ctx.carId&&!ctx.current?'<option selected value="'+esc(ctx.carId)+'">Выбранная машина</option>':'')+'</select></label><button class="a-btn a-period" data-ui="calendar" aria-label="Период, Баку · '+esc(C.range(ctx.from,ctx.to))+'" title="'+esc(C.range(ctx.from,ctx.to))+'">'+icon('calendar-days',18)+'<span class="a-long-range">'+esc(C.range(ctx.from,ctx.to))+'</span><span class="a-mini-range">'+(ctx.from===ctx.to?'':ctx.from.slice(ctx.from.slice(0,4)===ctx.to.slice(0,4)?5:0).split('-').reverse().join('.')+' – ')+ctx.to.split('-').reverse().join('.')+'</span>'+icon('chevron-down',15)+'</button></div>':'')+'</div>'+scheduleStrip()+'</div>'
}
function settings(root){
 const source=(ico,name,summary,label,act)=>'<article class="a-panel a-setting"><span class="a-symbol">'+icon(ico,23)+'</span><h2>'+name+'</h2><p>'+esc(summary)+'</p><button class="a-btn" data-ui="'+act+'">'+label+'</button></article>';
 root.innerHTML='<div class="a-config">'+
 source('credit-card','LUKOIL',by('fuel-status').textContent||'Загрузка данных кабинета','Подключение и импорт','connect')+
 source('map-pin','GPS · ГЛОНАССсофт',by('gps-status').textContent||'Запрашиваем координаты','Обновить GPS','gps')+
 source('users','Водители',ctx.crew.passwordLogin?'Управляйте привязкой автомобилей и доступом водителей.':'Назначьте автомобиль, укажите почту для доступа или откройте кабинет от лица водителя.','Управление водителями','drivers')+
 source('smartphone','Dewalla Driver','Проверьте открытие смены, отправку снимков и историю. Записи попадут в рабочие отчёты.','Кабинет водителя','driver')+
 (ctx.crew.role==='owner'?source('clock-3','Графики на даты',
  ctx.crew.scheduleConfig==='ready'?'Правил загружено: '+(ctx.crew.scheduleRules?.length||0)+'.':
   ctx.crew.scheduleConfig==='invalid'?'Файл графика не принят. Проверьте формат и пересечения дат.':
   'Файл графика не задан. Без записи смены прошлые даты останутся неопределёнными.',
  'График и пробный расчёт','schedule'):'')+
 (local?source('circle-help','Помощь','Инструкция по локальному запуску и источникам данных.','Открыть инструкцию','help'):'')+
 source('layers','Классическая панель','Прежний интерфейс Flutter Web доступен отдельно. Для работы со сменами используйте новую панель.','Открыть Flutter','classic')+
 (ctx.crew.passwordLogin?source('log-out','Сеанс','Завершите работу с аккаунтом на этом устройстве.','Выйти из аккаунта','logout'):'')+
 '</div><p class="a-footnote">Даты и время показаны по Баку (UTC+4). '+(ctx.crew.passwordLogin?'Для входа водителя нужны госномер и пароль.':'Пользователям нужен доступ к закрытому сайту и назначение водителя. Локальная версия рассчитана на одного владельца.')+'</p>'
}
function render(soft=false){
 const reuse=soft===true&&view!=='driver'&&by('a-work')&&app.querySelector('.a-view-'+view);
 C.hide();clearTimeout(render.timer);refreshNeeded=false;
 if(typeof cleanup==='function')cleanup();
 cleanup=null;period();
 document.title=(title[view]||pages[view][0])+' · Dewalla Fleet';
 document.documentElement.dataset.page=view;
 if(ctx.crew.role==='pending'){app.innerHTML='<section class="a-center"><img src="/dewalla.svg" width="38" alt=""><h1>Доступ ожидает назначения</h1><p>Владелец автопарка должен привязать ваш аккаунт к автомобилю.</p><button class="a-btn" data-ui="reload">Проверить</button></section>';return}
 if(reuse){
  const toolbar=app.querySelector('.a-heading-shell');
  if(toolbar)toolbar.outerHTML=heading();
 }else app.innerHTML=(view==='driver'?'':head())+'<div class="a-wrap a-view-'+view+'">'+(['driver','map'].includes(view)?'':heading())+'<div id="a-work"></div></div>';
 const r=by('a-work');
 try{
  const module={overview:window.AtlasDash,shifts:window.AtlasShifts,reports:window.AtlasReports,driver:window.AtlasDriver,fuel:window.AtlasFuel,cars:window.AtlasDash,map:window.AtlasMap,settings:{mount:settings}}[view];
  cleanup=module.mount(r,ctx);hydrate(r)
 }catch(e){
  console.error('Dewalla view',view,e);
  r.innerHTML='<div class="a-panel a-center"><h2>Раздел не открылся</h2><button data-ui="reload" class="a-btn">Обновить</button> <button data-route="overview" class="a-btn">Обзор</button></div>'
 }
 window.dispatchEvent(new CustomEvent('atlas-view',{detail:view}))
}
function hydrate(root){
 for(const el of root.querySelectorAll('[data-vehicle-art]:not([data-painted])')){
  el.dataset.painted='1';
  const model=window.fleetModels?.resolve(el.dataset.vehicleArt).model;
  if(model)window.fleetModels.portrait(el,model,el.dataset.hero==='1');else el.innerHTML=icon('car',42)
 }
}
const vanObserver=new MutationObserver(records=>{if(records.some(r=>[...r.addedNodes].some(n=>n.nodeType===1&&(n.matches('[data-vehicle-art]')||n.querySelector('[data-vehicle-art]')))))hydrate(app)});
vanObserver.observe(app,{childList:true,subtree:true});
function action(a,b){
 switch(a){
  case 'calendar':C.picker(b,ctx);break;
  case 'schedule':scheduleDialog();break;
  case 'schedule-off':if(ctx.crew.role==='owner'){ctx.scheduleMode='off';ctx.scheduleScenario=null;render();toast('Исторический сценарий выключен')}break;
  case 'connect':window.fleetMonitor.open('fuel');break;
  case 'gps':window.dewallaRefresh('gps').then(()=>{if(view==='settings')render()});break;
  case 'driver':go('driver');break;
  case 'drivers':go('shifts',{panel:'drivers'});break;
  case 'prefs':go('settings');break;
  case 'reload':location.reload();break;
  case 'logout':access.logout(ctx,b);break;
  case 'classic':location.assign(location.pathname+'?classic=1');break;
  case 'help':location.assign('/download.html');break;
  case 'theme':{
   const light=document.documentElement.classList.toggle('light');
   try{localStorage.setItem('dewalla-fleet-theme',light?'light':'dark')}catch{}
   b.innerHTML=icon(light?'moon':'sun',20);
   app.querySelectorAll('[data-painted]').forEach(x=>x.removeAttribute('data-painted'));hydrate(app);break
  }
  case 'more':{
   const p=C.popup(b,['cars','reports','driver','settings'].map(navLink).join('')+(local?'<button data-ui="help">'+icon('circle-help')+'Помощь</button>':'')+(ctx.crew.passwordLogin?access.exit(icon,'auth-more'):''),{name:'Ещё',cls:'a-more'});
   p.onclick=e=>{const btn=e.target.closest('button');if(btn){C.hide();if(btn.dataset.route)go(btn.dataset.route);else action(btn.dataset.ui,btn)}};break
  }
 }
}
app.addEventListener('change',e=>{if(e.target.id==='a-fleet')filter({car:e.target.value})});
app.addEventListener('click',e=>{
 const b=e.target.closest('[data-route],[data-ui]');if(!b)return;
 if(b.dataset.route)go(b.dataset.route);else action(b.dataset.ui,b)
});
window.addEventListener('popstate',e=>{if(!loaded||!window.dewallaAtlas)return;render();const y=e.state?.sy||0;requestAnimationFrame(()=>scrollTo(0,y))});
let lastMonth;
function syncSnapshot(){
 const d=ctx.data=window.dewallaSnapshot||{};
 const sig=JSON.stringify([d.vehicles?.map(v=>[v.id,v.plate_number,v.name]),d.synced_at,d.fuel_revision,d.binding_status,d.fuel_status,d.fuel_error,d.fuel_message,d.gps_status,d.refuels?.length,d.cards?.length]);
 const month=[d.month_status,d.month_synced_at,d.month_revision,d.month_more,d.month_intervals_more,d.month_intervals_incomplete,d.vehicles?.map(v=>v.days?.length).join('/')].join('|');
 const same=lastSignature===sig;
 lastSignature=sig;
 if(!loaded)return;
 if(same){
  // The live map consumes the event directly. Keep underlying telemetry current
  // without re-creating charts, model canvases, forms or their focus every poll.
  for(const car of ctx.cars){
   const next=d.vehicles?.find(v=>String(v.id)===car.id);
   if(next)car.raw=next
  }
  if(month===lastMonth)return;
 }
 lastMonth=month;
 if(!same)recompute(ctx);
 // An arriving or corrected month affects MORE than the GPS footer: KPI,
 // purchase-per-km, and money/movement all depend on the same GPS snapshot.
 if(same&&!['overview','cars','reports'].includes(view))return;
 refreshNeeded=true;smartRefresh()
}
function smartRefresh(commit=false){
 if(!refreshNeeded||!loaded||['driver','map'].includes(view))return;
 if(document.querySelector('dialog[open],.a-pop')||app.querySelector('.sw-root[data-dirty],form:focus-within')||['INPUT','TEXTAREA'].includes(document.activeElement?.tagName))return;
 if(view==='shifts'&&(ctx.params.has('shift')||ctx.params.has('create')||ctx.params.has('driver')))return;
 if(view==='reports'&&app.querySelector('.rp-editor,.rp-inside'))return;
 clearTimeout(render.timer);
 if(commit===true)render(true);
 else render.timer=setTimeout(()=>smartRefresh(true),100)
}
async function checkCrew(){
 if(document.hidden||!loaded||(view==='driver'&&!ctx.crew.passwordLogin))return;
 // Re-evaluate even if upstream snapshots are unchanged while the tab sleeps
 // across midnight. Never move the user's dated drilldown or calendar selection.
 if(ctx.followMonth&&ctx.today!==day()&&['overview','cars','shifts','reports','fuel'].includes(view)){
  refreshNeeded=true;smartRefresh(true)
 }
 const current=version;
 try{
  const crew=await api('/api/crew');
  if(current!==version||view==='driver')return;
  if(JSON.stringify(crew)!==JSON.stringify(ctx.crew)){
   const newEnd=crew.shifts?.find(s=>s.end)?.end?.at;
   if(crew.role==='owner'&&newEnd&&newEnd!==ctx.crew.shifts?.find(s=>s.end)?.end?.at)window.dewallaRefresh?.('month');
   ctx.crew=crew;recompute(ctx);if(view==='map')window.AtlasMap?.crewChanged?.(crew);refreshNeeded=true;smartRefresh();
   if(ctx.crew.role==='owner')syncMileage()
  }
 }catch{}
}
function syncMileage(){
 if(typeof window.AtlasShifts?.sync!=='function')return;
 Promise.resolve(AtlasShifts.sync(ctx)).then(n=>{if(n&&['overview','cars','reports','shifts'].includes(view)){refreshNeeded=true;smartRefresh()}}).catch(()=>{})
}
function classic(){
 // The host can serve index.html and full.html directly. The query string
 // is a display preference, and only the authenticated owner reaches here.
 const boot=window.runClassic;
 if(typeof boot!=='function')return false;
 window.runClassic=null;
 window.dewallaAtlas=false;
 document.documentElement.classList.remove('atlas');
 vanObserver.disconnect();
 app.remove();
 window.startAtlasSources?.();
 if(ctx.crew.passwordLogin){
  const check=()=>{if(!document.hidden)api('/api/crew').catch(()=>{})};
  loaded=true;
  setInterval(check,60000);
  document.addEventListener('visibilitychange',check);
 }
 boot();
 return true;
}
async function start(){
 try{
  ctx.crew=await api('/api/crew');
  if(ctx.crew.passwordLogin)access.watch();
  if(ctx.crew.role==='owner'){
   if(ctx.params.get('classic')==='1'&&classic())return;
   window.startAtlasSources?.();
   ctx.data=window.dewallaSnapshot||{};
  }
  C.upgrade(icon);
  loaded=true;render();
  if(ctx.crew.role==='owner'){
   window.addEventListener('dewalla-snapshot',syncSnapshot);
   window.dispatchEvent(new Event('atlas-owner'));
   by('sources').addEventListener('close',smartRefresh);
   document.addEventListener('focusout',()=>{if(refreshNeeded)setTimeout(smartRefresh,100)});
   document.addEventListener('click',()=>{if(refreshNeeded)smartRefresh()});
   document.addEventListener('close',smartRefresh,true);
   setTimeout(syncMileage,1000);
  }
  if(ctx.crew.role==='owner'||ctx.crew.passwordLogin){
   setInterval(checkCrew,60000);
   document.addEventListener('visibilitychange',checkCrew)
  }
 }catch(e){
  if(e.code==='LOGIN_REQUIRED'){
   access.watch();access.login(app,ctx);return;
  }
  console.error(e);
  app.innerHTML='<section class="a-center"><img src="/dewalla.svg" width="38" alt=""><h1>Dewalla Fleet</h1><p>'+esc(e.code?e.message:'Не удалось загрузить данные. Проверьте подключение и повторите попытку.')+'</p><button class="a-btn primary" data-ui="reload">Попробовать снова</button> <a class="a-btn" href="/download.html">'+(local?'Помощь':'Скачать проект')+'</a></section>'
 }
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});else start();
})();
