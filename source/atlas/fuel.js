;((host)=>{
'use strict';
// The account balance and each card's current limits are independent snapshots.
// The ledger is a date-filtered gross purchases report, not a balance statement.
const list=value=>Array.isArray(value)?value:[];
const number=v=>Number.isFinite(v)?v:null;
const plate=v=>String(v||'').toUpperCase().replace(/[-\s]/g,'');
const cardID=v=>/^\d{1,12}$/.test(String(v||''))?String(v):'';
const four=v=>/^\d{4}$/.test(String(v||''))?String(v):'';
const mask=v=>four(v)?'•••• '+v:'Без номера';
const periods={monthLimit:'Месяц',weekLimit:'Неделя',dayLimit:'День'};
const schedule=host.AtlasSchedule||(typeof require==='function'?require('./schedule.js'):null);
const workHours=schedule.fallback;
const snapshotLabel=d=>full(d.synced_at)==='—'?'Время снимка неизвестно':'Снимок на '+full(d.synced_at)+' · Баку';
function reportState(d,from,to){
  const imported=d.fuel_status==='imported'||['file','extension'].includes(d.saved_source);
  const stale=d.fuel_status==='stale'||!!d.fuel_error;
  const loading=d.fuel_status==='loading';
  const has=Array.isArray(d.refuels),bindingPending=d.binding_status==='pending';
  const sourceDate=localDay(d.synced_at);
  const w=d.purchase_window;
  // A sync timestamp is not the range of a statement. A manual import or an
  // old saved response can contain one day of purchases and today's date.
  const hasWindow=!!(!imported&&w&&isDay(w.from)&&isDay(w.to)&&w.from<=w.to&&sourceDate&&w.to<=sourceDate);
  const partial=!!(hasWindow&&((from&&from<w.from)||(to&&to>w.to)));
  const incomplete=!hasWindow||stale||loading||partial||!!d.skipped||
    list(d.warnings).includes('LUKOIL_SKIPPED');
  return {has,hasWindow,imported,stale,loading,partial,incomplete,bindingPending,
    missing:n=>!has||(!n&&incomplete)};
}
function emptyPurchases(report,subject='В этой выборке'){
  if(report.loading)return 'Получаем покупки LUKOIL. Итог пока не рассчитан.';
  if(!report.has)return 'Отчёт с покупками ещё не загружен.';
  if(report.imported)return 'В загруженной выписке нет совпадений. Она может покрывать не весь период.';
  if(report.incomplete)return 'В доступных данных покупок не найдено. Полнота периода не подтверждена.';
  return subject+' покупок нет.';
}
const isDieselLabel=value=>{
  const label=String(value||'').normalize('NFKC').trim().toLowerCase();
  return /дизел|diesel|dizel/.test(label)||/(^|[^\p{L}\p{N}])дт($|[^\p{L}\p{N}])/u.test(label);
};
const dateFmt=new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Baku',day:'numeric',month:'short',year:'numeric'});
const timeFmt=new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Baku',hour:'2-digit',minute:'2-digit'});
const full=v=>Number.isFinite(Date.parse(v))?dateFmt.format(new Date(v))+' · '+timeFmt.format(new Date(v)):'—';
const localDay=v=>Number.isFinite(Date.parse(v))?new Date(Date.parse(v)+14400000).toISOString().slice(0,10):'';
const isDay=s=>/^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const key=uid=>'dewalla.links.v1.'+String(uid||'local');
const cached=new Map();
function readLinks(uid){
  if(cached.has(key(uid)))return cached.get(key(uid));
  let links=[];
  try{links=list(JSON.parse(host.localStorage.getItem(key(uid)))).filter(l=>cardID(l?.card)&&l.vehicle&&
    typeof l.vehicle==='string'&&l.plate&&isDay(l.from)&&isDay(l.to)&&l.from<=l.to)}catch{}
  cached.set(key(uid),links);return links;
}
function writeLinks(uid,links){
  host.localStorage.setItem(key(uid),JSON.stringify(links));
  cached.set(key(uid),links);
}
host.addEventListener?.('storage',e=>{if(!e.key)cached.clear();else cached.delete(e.key)});
function bindingContext(tx,cars,uid){
  if(!cardID(tx?.card_id)||tx.vehicle_plate||tx.vehicle_id)return {vehicleId:'',conflict:false};
  const day=localDay(tx.occurred_at);
  const links=readLinks(uid).filter(l=>l.card===String(tx.card_id)&&day>=l.from&&day<=l.to);
  if(links.length!==1)return {vehicleId:'',conflict:links.length>1};
  const link=links[0];
  const vehicleId=list(cars).find(c=>c.id===link.vehicle&&plate(c.plate)===plate(link.plate))?.id||'';
  return {vehicleId,conflict:!vehicleId};
}
function resolveBinding(tx,cars,uid){return bindingContext(tx,cars,uid).vehicleId}
function quota(raw,asOf){
  const max=number(raw.limit_value),spent=number(raw.spent),remaining=number(raw.remaining);
  const unit=raw.unit==='AZN'?'₼':raw.unit==='л'?'л':'';
  const percent=unit&&max>0&&spent!==null?spent/max*100:null;
  const at=Date.parse(asOf)+14400000;
  let pace=null,until=null;
  if(raw.period==='monthLimit'&&Number.isFinite(at)&&spent>0&&remaining>0&&percent!==null&&
      Math.abs(max-spent-remaining)<0.01){
    const stamp=new Date(at);
    const start=Date.UTC(stamp.getUTCFullYear(),stamp.getUTCMonth(),1);
    const end=Date.UTC(stamp.getUTCFullYear(),stamp.getUTCMonth()+1,1);
    const elapsed=(at-start)/86400000;
    if(elapsed>=3){
      pace=spent/elapsed;
      const atLimit=at+remaining/pace*86400000;
      if(atLimit<end)until=new Date(atLimit).toISOString().slice(0,10);
    }
  }
  return {max,spent,remaining,unit,percent,pace,until};
}
function shiftContext(tx,shifts,now=Date.now(),options={}){return schedule.shiftContext(tx,shifts,now,options)}
function linkedShift(tx,shifts){return shiftContext(tx,shifts).shift}
function shiftLabel(context){
  const {status,inWindow,late,window,reason}=context;
  const label=window?.label;
  if(status==='registered')return (late?'В конце смены':'В зарегистрированной смене')+(inWindow===false?' · вне графика':'');
  if(window?.source==='scenario'&&['schedule','outside'].includes(status))return windowEvidence(context).reasonLabel+' · смена не зарегистрирована';
  if(status==='schedule')return (window?.source==='confirmed'?'По графику ':'По расчётному графику ')+label+' · запись смены отсутствует';
  if(status==='outActual')return 'Вне зарегистрированной смены'+(inWindow?' · в рабочем окне':'');
  if(status==='overlap')return 'Пересекаются смены · нужна проверка';
  if(status==='unassigned')return 'Смена не определена: нет машины';
  if(status==='outside')return (window?.source==='confirmed'?'Вне рабочего графика':'Вне расчётного графика')+' · смена не найдена';
  if(reason==='no_dated_schedule')return 'Смена не определена: нет графика на эту дату';
  if(reason==='schedule_conflict')return 'Смена не определена: графики пересекаются';
  return 'Смена не определена: нет времени';
}
// Two independent axes. A person can finish early, or work overtime:
// neither fact changes which hours their purchase falls into on the dated plan.
function windowEvidence(context){
  const {window,inWindow,reason,status}=context;
  const unknown=status==='unassigned'?'машина не определена':reason==='schedule_conflict'?'графики пересекаются':
    reason==='time_unknown'?'неизвестно время покупки':reason==='schedule_invalid'?'настройки графика недействительны':'нет однозначного графика на эту дату';
  const actual=status==='registered'?'в зарегистрированной смене':status==='outActual'?'вне зарегистрированной смены':
    status==='overlap'?'записи смен пересекаются':'нет совпадения с зарегистрированной сменой';
  if(!window||typeof inWindow!=='boolean')return {bucket:'unknown',provisional:false,
    reasonLabel:'График не определён: '+unknown,actual};
  const source=window.source,provisional=source!=='confirmed';
  const basis=source==='scenario'?'сценарий':source==='confirmed'?'подтверждённый график':'расчётный график';
  return {bucket:inWindow?'in':'out',provisional,reasonLabel:(inWindow?'В графике':'Вне графика')+' · '+basis+' '+window.label,actual};
}
function totals(rows){
  if(host.AtlasFinance?.totals)return host.AtlasFinance.totals(rows);
  let cents=0,liters=0;
  for(const tx of rows){cents+=Math.round(tx.amount_azn*100);liters+=tx.liters}
  return {amount:cents/100,liters,price:liters>0?cents/100/liters:null};
}
function indexCards(cards){
  const byID=new Map(),bySuffix=new Map();
  const add=(map,v,i)=>{if(v)map.set(v,map.has(v)?-1:i)};
  cards.forEach((card,i)=>{add(byID,cardID(card.card_id),i);add(bySuffix,four(card.suffix),i)});
  return {byID,bySuffix};
}
function identify(index,tx){
  const id=cardID(tx.card_id);
  if(id)return index.byID.get(id)??-1;
  return index.bySuffix.get(four(tx.card_suffix||tx.suffix))??-1;
}
const logo='<span class="fu-brand"><svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true"><rect width="32" height="32" rx="6" fill="#ec182f"/><path stroke="white" stroke-width="2.15" stroke-linecap="round" stroke-linejoin="round" d="M3 23L7 9 10 23M12 9v6a2.9 2.9 0 005.8 0V9m0 6v5c0 3-2.8 4-5.8 2m10-13v14m6-14-6 7 6 7"/></svg>LUKOIL</span>';
const chip='<svg class="fu-chip" width="48" height="34" viewBox="0 0 48 34" fill="none" aria-hidden="true"><g stroke="currentColor" stroke-width=".8"><path d="M0 10h13l5 4v6l-5 4H0m48 0H35l-5-4v-6l5-4h13M10 0l8 6h12l8-6M10 34l8-6h12l8 6M18 6v8m12 0V6M18 20v8m12-8v8M0 17h18m12 0h18"/></g></svg>';
const wave='<svg aria-hidden="true" viewBox="0 0 400 230" preserveAspectRatio="none" class="fu-etch" fill="none" stroke="currentColor" stroke-width=".8">'+Array.from({length:42},(_,i)=>
  '<path d="M'+(45+i*7)+' 255 C'+(249+i*3)+' '+(215-i*2)+' '+(172+i*4)+' '+(78+i*4)+' 423 '+(-49+i*3.5)+'"/>').join('')+'</svg>';
function card(ctx){
  const d=ctx.data||{},cards=list(d.cards),balance=number(d.account_balance_azn??d.balance);
  const rows=ctx.tx||[],summary=totals(rows),report=reportState(d,ctx.from,ctx.to),has=report.has;
  const unassigned=!!ctx.carId&&list(ctx.allTx).some(t=>{
    const d=localDay(t.occurred_at);return !t.vehicleId&&d&&d>=ctx.from&&d<=ctx.to
  });
  const purchaseTitle=unassigned?(rows.length?'Привязанные покупки за период':'Нет привязанных чеков'):'Покупки за период';
  const title=balance!==null?'Баланс компании':has?purchaseTitle:'Корпоративный счёт';
  const total=report.missing(rows.length)||(ctx.carId&&(report.bindingPending||(!rows.length&&unassigned)))?'—':ctx.money(summary.amount);
  const face=balance!==null?ctx.money(balance):has?total:'Dewalla Fleet';
  const label=cards.length===1&&four(cards[0].suffix)?'•••• '+cards[0].suffix:'DEWALLA';
  const status=d.fuel_status==='stale'?'Копия · '+full(d.synced_at):d.fuel_error?'Ошибка обновления':d.fuel_status==='imported'?'Импорт покупок':
    d.synced_at?full(d.synced_at):d.fuel_status==='loading'?'Обновляем данные…':'Нет данных';
  return '<button type="button" class="fu-card" aria-pressed="false" title="Перевернуть карту LUKOIL" data-fu-flip>'+
    '<span class="fu-plastic"><span class="fu-face fu-front">'+wave+'<span class="fu-row">'+logo+
    '<span class="fu-contact">'+chip+'<svg width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true" viewBox="0 0 24 24"><path d="M5 9q2 3 0 6m4-8q3 5 0 10m4-12q5 7 0 14m4-16q6 9 0 18"/></svg></span></span>'+
    '<span class="fu-val"><span>'+title+(balance===null&&report.stale&&has?' · Копия':'')+'</span><b>'+ctx.esc(face)+'</b>'+
    (balance!==null?'<small class="fu-snapshot">'+ctx.esc('Весь парк · '+(report.imported?'Из выписки; время остатка неизвестно':snapshotLabel(d))+(report.stale?' · Копия':''))+'</small>':'')+'</span>'+
    '<span class="fu-row"><span class="fu-emboss">'+label+'</span></span></span>'+
    '<span class="fu-face fu-reverse" aria-hidden="true"><span class="fu-track"></span>'+
    '<span class="fu-row"><span>Баланс компании</span><b>'+(balance!==null?ctx.esc(ctx.money(balance)):'—')+'</b></span>'+
    '<span class="fu-row"><span>'+purchaseTitle+'</span><b data-fu-period-amount>'+ctx.esc(total)+'</b></span>'+
    '<span class="fu-row"><span>Карт в отчёте</span><b>'+(has?cards.length:'—')+'</b></span>'+
    '<span class="fu-row"><span>'+ctx.esc(status)+'</span></span></span></span></button>';
}
function wire(root,ctx){
  const click=e=>{
    const button=e.target.closest?.('[data-fu-flip]');
    if(!button||!root.contains(button))return;
    const back=button.getAttribute('aria-pressed')!=='true';
    button.setAttribute('aria-pressed',String(back));
    button.querySelector('.fu-front').setAttribute('aria-hidden',String(back));
    button.querySelector('.fu-reverse').setAttribute('aria-hidden',String(!back));
  };
  root.addEventListener('click',click);
  return ()=>root.removeEventListener('click',click);
}
function limitRow(ctx,c,l){
  const q=quota(l,ctx.data.synced_at);
  const fmt=v=>v===null||!q.unit?'—':ctx.num(v,2)+' '+q.unit;
  const label=Object.hasOwn(periods,l.period)?periods[l.period]:'Период не указан';
  const used=Object.entries({day:'День',week:'Неделя',month:'Месяц'}).flatMap(([k,name])=>{
    const v=l.usage_by_period?.[k];
    return Number.isFinite(v)&&q.unit?[name+' · '+fmt(v)]:[];
  });
  const at=q.until?dateFmt.format(new Date(q.until)):'';
  const current=localDay(ctx.data.synced_at)===ctx.today&&!ctx.data.fuel_error;
  const more=q.pace!==null&&current?'<small>В среднем '+fmt(q.pace)+' в день · '+
    (at?'при таком темпе лимит закончится примерно '+at:'по расчёту хватит до конца месяца')+'</small>':'';
  const fuel=isDieselLabel(l.fuel_type)?'Дизель':String(l.fuel_type||'Тип топлива не указан');
  return '<div class="fu-limit"><div class="fu-head"><strong>'+ctx.esc(mask(c.suffix)+' · '+fuel)+
    '</strong><span>'+ctx.esc(label)+'</span></div>'+
    (q.percent!==null?'<div class="fu-meter"><i style="width:'+Math.min(100,Math.max(0,q.percent))+'%"></i></div>':'')+
    '<div class="fu-head"><span>Использовано '+fmt(q.spent)+' из '+fmt(q.max)+'</span><b>'+
    (q.percent===null?'':ctx.num(q.percent,1)+'%')+'</b></div><div class="fu-rem">'+
    (q.remaining<0?'Сверх квоты '+fmt(-q.remaining):'Остаток '+fmt(q.remaining))+'</div>'+more+
    (used.length>1?'<details><summary>Использовано по периодам</summary><div>'+used.map(s=>'<span>'+s+'</span>').join('')+'</div></details>':'')+'</div>';
}
const selection=new Map();
function mount(root,ctx){
  const {esc,icon,money,num}=ctx,d=ctx.data||{},all=list(d.cards);
  const crew=ctx.crew||{},uid=crew.userId;
  const act=(action,label,primary=false)=>'<button type="button" class="a-btn'+(primary?' primary':'')+'" data-fu="'+action+'">'+label+'</button>';
  const disconnect=wire(root,ctx);
  const report=reportState(d,ctx.from,ctx.to);
  const loading=!d.fuel_error&&(!d.fuel_status||report.loading);
  if(!report.has&&!all.length){
    root.innerHTML='<div class="fu-page"><div class="fu-top">'+card(ctx)+
      '<section class="a-panel fu-connect"><h2>'+(loading?'Запрашиваем отчёт LUKOIL':'Данные о покупках недоступны')+'</h2>'+
      '<p>'+(loading?'После ответа кабинета здесь появятся покупки и доступные квоты.':esc(d.fuel_message||'Проверьте подключение к кабинету или загрузите выписку LUKOIL. Суммы и лимиты появятся после получения данных.'))+'</p>'+
      '<div class="fu-actions"><button type="button" class="a-btn primary" data-ui="connect">'+icon('credit-card',18)+' Подключить LUKOIL</button>'+
      act('connect',icon('settings',17)+' Настройки')+'</div></section></div></div>';
    const go=()=>ctx.go('settings'),button=root.querySelector('[data-fu=connect]');
    button.addEventListener('click',go);
    return ()=>{disconnect();button.removeEventListener('click',go)};
  }
  const param=k=>ctx.params.get(k)||'';
  const windowParam=['in','out','unknown'].includes(param('workWindow'))?param('workWindow'):'';
  const scope=JSON.stringify([uid,ctx.from,ctx.to,ctx.carId,param('shift'),param('card'),param('unassigned'),windowParam]);
  const allCars=new Map(ctx.cars.map(c=>[c.id,c]));
  const shifts=list(crew.shifts),scheduleOptions=schedule.options(ctx);
  const filterShift=shifts.find(s=>s.id===param('shift'));
  const linePlate=t=>allCars.get(t.vehicleId)?.plate||'';
  const cardIndex=indexCards(all);
  const shiftsByCar=new Map();
  for(const s of shifts){
    if(!shiftsByCar.has(s.vehicleId))shiftsByCar.set(s.vehicleId,[]);
    shiftsByCar.get(s.vehicleId).push(s);
  }
  const entries=ctx.tx.map(tx=>{
    const context=shiftContext(tx,shiftsByCar.get(tx.vehicleId),Date.now(),scheduleOptions);
    return {tx,context,idx:identify(cardIndex,tx),search:[tx.id,tx.station,tx.fuel_type,linePlate(tx),four(tx.card_suffix)].join(' ').toLowerCase()};
  }).filter(e=>!param('shift')||e.context.shift?.id===filterShift?.id&&!!filterShift).sort((a,b)=>Date.parse(b.tx.occurred_at)-Date.parse(a.tx.occurred_at));
  const observed=new Map();
  for(const tx of ctx.allTx){
    const i=identify(cardIndex,tx);
    if(i<0||!tx.vehicleId)continue;
    if(!observed.has(i))observed.set(i,new Set());
    observed.get(i).add(tx.vehicleId);
  }
  const cardLinks=readLinks(uid);
  const contextText=context=>report.bindingPending&&context.status==='unassigned'?'Связь со сменой уточняется':shiftLabel(context);
  const currentPlate=plate(ctx.current?.plate);
  const hasEvidence=(c,i)=>!ctx.carId||entries.some(e=>e.idx===i)||
    (currentPlate&&plate(c.vehicle_plate)===currentPlate)||
    ctx.cardModelBindings?.get(String(c.card_id))===ctx.carId||
    cardLinks.some(l=>l.card===cardID(c.card_id)&&l.vehicle===ctx.carId&&l.from<=ctx.to&&l.to>=ctx.from);
  const cards=all.map((c,i)=>({c,i})).filter(({c,i})=>hasEvidence(c,i));
  const unboundInRange=ctx.carId&&ctx.allTx.some(tx=>!tx.vehicleId&&localDay(tx.occurred_at)>=ctx.from&&localDay(tx.occurred_at)<=ctx.to);
  const requested=param('card');
  const requestedIndex=requested?(cardIndex.byID.has(requested)?cardIndex.byID.get(requested):cardIndex.bySuffix.get(four(requested))):-1;
  const state=selection.get(scope)||{search:'',card:'',mode:windowParam?'window-'+windowParam:param('unassigned')?'unassigned':'',count:30,
    invalidCard:!!requested&&!cards.some(({i})=>i===requestedIndex)};
  const isNew=!selection.has(scope);
  if(selection.size>15)selection.delete(selection.keys().next().value);
  selection.set(scope,state);
  const token=(c,i)=>{
    const id=cardID(c.card_id),suffix=four(c.suffix);
    if(id)return cardIndex.byID.get(id)===i?'id:'+id:'ambiguous:'+i;
    return suffix&&cardIndex.bySuffix.get(suffix)===i?'mask:'+suffix:'ambiguous:'+i;
  };
  const pick=()=>cards.find(({c,i})=>token(c,i)===state.card);
  const initial=cards.find(({i})=>i===requestedIndex);
  if(isNew&&initial&&!param('unassigned'))state.card=token(initial.c,initial.i);
  if(state.card&&!pick()){state.card='';state.invalidCard=true}
  function cardVehicle(c,i){
    const ids=observed.get(i);
    if(ids?.size>1)return 'Общая карта · несколько машин';
    const res=entries.find(e=>e.idx===i&&e.tx.vehicleId);
    return (res?linePlate(res.tx):'')||c.vehicle_plate||(ids?.size===1?allCars.get([...ids][0])?.plate:'')||'Привязка не подтверждена';
  }
  function cardPicker(){
    const options=[{choice:'',title:'Все карты',meta:ctx.current?.plate||'Весь парк',count:null},
      ...cards.map(({c,i})=>({choice:token(c,i),title:mask(c.suffix),meta:cardVehicle(c,i),
        count:entries.filter(e=>e.idx===i).length}))];
    return '<div class="fu-card-switcher" role="group" aria-label="Карты LUKOIL">'+options.map(({choice,title,meta,count})=>{
      const countLabel=count===null?'':report.missing(count)||!count&&ctx.carId&&report.bindingPending?'Покупки не подтверждены':num(count)+' покупок';
      const label=title+' · '+meta+(countLabel?', '+countLabel:'');
      return '<button type="button" class="fu-card-option" data-fu-pick="'+esc(choice)+'" aria-pressed="'+(choice===state.card)+'" aria-label="'+esc(label)+'">'+
        '<span class="fu-card-option-title">'+esc(title)+'</span><span class="fu-card-option-meta">'+esc(meta)+'</span>'+
        (countLabel?'<span class="fu-card-option-count">'+esc(countLabel)+'</span>':'')+'</button>';
    }).join('')+'</div>';
  }
  const modes=[['','Все покупки'],['window-in','В рабочее окно'],['window-out','Вне рабочего окна'],['window-unknown','График не определён'],['in','В зарегистрированной смене'],['schedule','По графику без записи смены'],
    ['late','В последние 30 минут смены'],['out','Вне записи смены или расчётной смены'],['unclear','Смена требует проверки'],
    ['unassigned','Без привязки к машине'],['unmatched-card','Без подтверждённой карты']];
  const notices=[
    unboundInRange?'Показаны только чеки с установленной машиной. В парке за эти даты есть покупки без привязки; они не включены в суммы этой машины.':'',
    report.loading?'Запрашиваем отчёт LUKOIL. Итог уточняется.':'',
    report.bindingPending?'Сопоставляем покупки с машинами. Покупки по машинам пока могут быть неполными.':'',
    report.partial?'Выборка выходит за период запроса LUKOIL: '+d.purchase_window.from+' — '+d.purchase_window.to+'. Показаны только доступные операции.':'',
    report.has&&!report.imported&&!report.hasWindow?'Период исходной выписки не подтверждён. Показаны операции из доступных строк, а не итог всего периода.':'',
    d.fuel_error?(d.fuel_message||'Не удалось обновить отчёт. Показаны последние доступные данные.'):'',
    d.skipped?'Пропущено строк в отчёте LUKOIL: '+num(d.skipped):'',
    report.imported?'Загруженная выписка содержит только операции из файла.':'',
    d.warnings?.includes('LUKOIL_AMBIGUOUS_CARD')?'Некоторые последние цифры совпали. Эти покупки не связаны с картой.':'',
    d.warnings?.some(w=>['LUKOIL_LIMITS','LUKOIL_REGISTRY','LUKOIL_AUTH'].includes(w))?'Некоторые лимиты не получены.':''
  ].filter(Boolean);
  root.innerHTML='<div class="fu-page"><div class="fu-top">'+card(ctx)+'<section class="a-panel fu-quotas">'+
    '<div class="fu-quota-title"><div><h2>Карты и лимиты LUKOIL</h2><small>Лимиты на дату снимка, не за выбранный период</small></div></div>'+
    (cards.length?cardPicker():'')+
    '<div class="fu-box"></div></section></div>'+
    '<div class="fu-meta"><span>'+(d.fuel_status==='stale'?'Сохранённая копия':d.fuel_status==='imported'?'Импорт':d.fuel_error?'Предыдущий отчёт':'Обновление')+' · '+esc(full(d.synced_at))+' · Баку</span>'+
    '<div class="fu-actions"><button type="button" class="a-btn" data-ui="connect">'+icon('credit-card',17)+' Подключение и импорт</button></div></div>'+
    (notices.length?'<p class="fu-note">'+esc(notices.join(' '))+'</p>':'')+
    (state.invalidCard?'<p class="fu-note">Карта из ссылки не определилась в этом срезе. Карточный фильтр снят; показаны все покупки выбранного среза.</p>':'')+
    '<section class="a-panel fu-ledger"><div class="fu-controls"><h2>Покупки топлива</h2>'+
    '<input aria-label="Поиск по покупкам" class="a-field" type="search" data-fu-search placeholder="АЗС, номер, топливо" value="'+esc(state.search)+'">'+
    '<select aria-label="Тип покупки" data-fu-mode>'+modes.map(([v,name])=>'<option value="'+v+'"'+(v===state.mode?' selected':'')+'>'+name+'</option>').join('')+'</select></div>'+
    (param('shift')?'<div class="fu-meta"><span>'+(filterShift?'Смена от '+esc(full(filterShift.start.at)):'Смена недоступна')+'</span>'+act('all','Снять фильтр смены')+'</div>':'')+
    '<div class="fu-scope" aria-live="polite"></div>'+
    '<div class="fu-results" aria-live="polite"></div></section><dialog class="fu-modal" aria-labelledby="fu-caption"></dialog></div>';
  const get=selector=>root.querySelector(selector);
  const modal=get('.fu-modal');
  let chosen=null,receiptView=0;
  function paintQuotas(){
    const picked=pick(),focus=picked?[picked]:cards;
    const limits=focus.flatMap(({c})=>list(c.limits).map(l=>({l,c})));
    const purchases=entries.filter(e=>!picked||e.idx===picked.i);
    const purchaseTotal=totals(purchases.map(e=>e.tx));
    const uncertainCard=picked&&token(picked.c,picked.i).startsWith('ambiguous:');
    const purchaseMissing=uncertainCard||report.missing(purchases.length)||!!ctx.carId&&report.bindingPending&&!purchases.length;
    const label=picked?cardVehicle(picked.c,picked.i):ctx.current?.plate||'Весь парк';
    const recent=purchases.slice(0,3).map(({tx,context})=>
      '<button type="button" class="fu-card-activity-row" data-fu-receipt="'+esc(tx.id)+'"><span><b>'+esc(tx.station||'АЗС не указана')+
      '</b><small>'+esc(full(tx.occurred_at))+' · '+esc(linePlate(tx)||'Машина не определена')+'</small><small>'+esc(contextText(context))+
      '</small></span><strong>'+num(tx.liters,2)+' л · '+money(tx.amount_azn)+'</strong></button>').join('');
    const mayBind=picked&&cardID(picked.c.card_id)&&cardIndex.byID.get(String(picked.c.card_id))===picked.i;
    const historical=ctx.to!==localDay(d.synced_at);
    const localLinks=mayBind?readLinks(uid).filter(l=>l.card===String(picked.c.card_id)):[];
    const history=picked?'<details class="fu-link-history"><summary>История привязок</summary>'+
      (localLinks.length?'<ul>'+localLinks.map(l=>'<li>'+esc(l.plate)+' · '+esc(l.from)+' — '+esc(l.to)+' · на этом устройстве</li>').join('')+'</ul>':
      '<p>На этом устройстве нет датированных привязок этой карты.</p>')+'</details>':'';
    get('.fu-box').innerHTML='<div class="fu-card-summary" aria-live="polite">'+
      '<div><small>Покупки за период</small><strong>'+(purchaseMissing?'—':money(purchaseTotal.amount))+'</strong></div>'+
      '<div><small>Куплено, л</small><strong>'+(purchaseMissing?'—':num(purchaseTotal.liters,2)+' л')+'</strong></div>'+
      '<div><small>Операций</small><strong>'+(purchaseMissing?'—':num(purchases.length))+'</strong></div>'+
      '<div><small>Срез</small><strong>'+esc(label)+'</strong></div></div>'+
      '<div class="fu-card-activity"><div class="fu-activity-heading"><b>'+(picked?'Последние покупки по карте':'Последние покупки среза')+'</b><small>По выбранному периоду</small></div>'+
      (recent||'<p class="fu-nothing">'+esc(uncertainCard?'Карта не идентифицирована однозначно.':report.bindingPending&&ctx.carId?'Связи с выбранной машиной ещё уточняются.':emptyPurchases(report,picked?'По этой карте':'В этом срезе'))+'</p>')+'</div>'+
      '<div class="fu-limitwrap">'+(limits.length?limits.map(({c,l})=>limitRow(ctx,c,l)).join(''):
      '<p>'+(!cards.length&&ctx.carId?'Для выбранной машины карты не найдены. Отсутствие связи не означает отсутствие лимита.':
        report.imported?'В выписке нет сведений о лимитах. Они доступны отдельно в кабинете LUKOIL.':
        report.loading?'Получаем лимиты LUKOIL.':'Для этого среза нет полученных данных о лимитах.')+'</p>')+'</div>'+
      (historical?'<p class="fu-hint">Исторический остаток по выбранному периоду не доступен. Лимиты относятся к последнему снимку.</p>':'')+
      '<div class="fu-meta"><span>'+(picked?.c.status?esc(picked.c.status)+' · ':'')+esc(snapshotLabel(d))+'</span>'+
      (mayBind?act('link','Привязка к машине'):'')+
      (!cards.length&&ctx.carId&&all.length?act('fleet','Карты всего парка'):'')+'</div>'+history;
  }
  function paintRows(){
    const selected=pick(),q=state.search.trim().toLowerCase();
    const pendingUnassigned=report.bindingPending&&['unassigned','unclear','window-in','window-out','window-unknown'].includes(state.mode);
    const filtered=entries.filter(e=>!pendingUnassigned&&(!selected||selected.i===e.idx)&&(!q||e.search.includes(q))&&(
      !state.mode||state.mode.startsWith('window-')&&state.mode==='window-'+windowEvidence(e.context).bucket||state.mode==='in'&&e.context.status==='registered'||state.mode==='schedule'&&e.context.status==='schedule'||
      state.mode==='late'&&e.context.late||state.mode==='out'&&['outside','outActual'].includes(e.context.status)||
      state.mode==='unclear'&&['unknown','unassigned','overlap'].includes(e.context.status)||
      state.mode==='unassigned'&&!e.tx.vehicleId||state.mode==='unmatched-card'&&e.idx<0));
    const sum=totals(filtered.map(e=>e.tx));
    const thresholdUnknown=!filtered.length&&['window-in','window-out'].includes(state.mode)&&(unboundInRange||entries.some(e=>(!selected||selected.i===e.idx)&&(!q||e.search.includes(q))&&windowEvidence(e.context).bucket==='unknown'));
    const missing=thresholdUnknown||report.missing(filtered.length)||!!selected&&state.card.startsWith('ambiguous:')||
      pendingUnassigned||!!ctx.carId&&report.bindingPending&&!filtered.length;
    const stats=[['Покупки',missing?'—':money(sum.amount)],['Куплено',missing?'—':num(sum.liters,2)+' л'],
      ['Средняя цена покупки',missing||sum.price===null?'—':money(sum.price)+'/л'],['Операций',missing?'—':num(filtered.length)]];
    const scopeLabel=(ctx.current?.plate||'Весь парк')+' · '+(selected?mask(selected.c.suffix):'Все карты и покупки без карты');
    get('.fu-scope').innerHTML='<span>'+esc(scopeLabel)+'</span>'+(selected?act('clear-card','Снять фильтр карты'):'');
    let lastDay='';
    const rows=filtered.slice(0,state.count).map(({tx:t,context})=>{
      const date=ctx.day(t.occurred_at);
      const group=lastDay===date?'':'<h3>'+esc(dateFmt.format(new Date(t.occurred_at)))+'</h3>';
      lastDay=date;
      const binding=t.vehicleAttribution==='gps'?' · По совпадению с GPS':
        t.vehicleAttribution==='local'?' · По локальной привязке':t.vehicleAttribution==='card_group'?' · По группе карты':'';
      return group+'<button class="fu-purchase" type="button" data-fu-receipt="'+esc(t.id)+'">'+
        '<span class="fu-pump">'+icon('fuel',21)+'</span><span><b>'+esc(t.station||'АЗС не указана')+'</b><small>'+esc(timeFmt.format(new Date(t.occurred_at)))+' · '+esc(t.fuel_type||'Топливо')+'</small></span>'+
        '<span><b>'+esc(linePlate(t)||(report.bindingPending?'Машина уточняется':'Машина не определена'))+'</b><small>'+esc(mask(t.card_suffix)+binding)+'</small></span>'+
        '<span class="fu-hint">'+esc(state.mode.startsWith('window-')?windowEvidence(context).reasonLabel:contextText(context))+'</span><span><b>'+money(t.amount_azn)+'</b><small>'+num(t.liters,2)+' л</small></span></button>';
    }).join('');
    get('.fu-results').innerHTML='<div class="fu-summary">'+stats.map(([l,v],i)=>'<div><small>'+l+'</small><strong'+(i===0?' data-fu-amount':'')+'>'+v+'</strong></div>').join('')+'</div>'+
      (rows||'<p class="fu-nothing">'+esc(selected&&state.card.startsWith('ambiguous:')?'Карта не идентифицирована однозначно.':report.bindingPending&&(pendingUnassigned||ctx.carId)?'Связи с машинами ещё уточняются.':thresholdUnknown?'Не все чеки связаны с машиной и графиком. Нулевые покупки не подтверждены.':emptyPurchases(report))+'</p>')+
      (filtered.length>state.count?act('more','Показать ещё'):'');
  }
  function forgetReceipt(){
    if(!param('receipt')||!host.location||!host.history)return;
    const url=new URL(host.location.href);
    if(url.searchParams.get('view')!=='fuel'||url.searchParams.get('receipt')!==param('receipt'))return;
    url.searchParams.delete('receipt');
    ctx.params.delete('receipt');
    host.history.replaceState(host.history.state,'',url);
  }
  function modalHead(title){
    return '<div class="fu-head"><h2 id="fu-caption">'+title+'</h2><button class="a-btn" type="button" data-fu="close" aria-label="Закрыть" autofocus>'+icon('x',19)+'</button></div>';
  }
  function showReceipt(id){
    const t=ctx.tx.find(x=>x.id===id);
    if(!t){ctx.toast('Операция не найдена в выбранном периоде и срезе машины');return}
    const car=allCars.get(t.vehicleId);
    const context=shiftContext(t,shifts,Date.now(),scheduleOptions),shift=context.shift;
    const driver=list(crew.drivers).find(x=>x.id===shift?.driverId);
    const vehicleReason=report.bindingPending&&!car?'Сопоставление ещё выполняется':{provider:'Привязка указана в данных покупки',gps:'Сопоставление АЗС и GPS',
      local:'Датированная привязка этого устройства',card_group:'По названию группы карты; не подтверждение исторической связи',
      conflict:'Данные о машине противоречат друг другу',unassigned:'Нет однозначной привязки'}[t.vehicleAttribution]||'Привязка не подтверждена';
    const source=report.imported?'Загруженная выписка LUKOIL':report.stale?'Последняя доступная выписка LUKOIL':'Отчёт LUKOIL';
    chosen=t;
    const api=host.AtlasReceiptEvidence,revision=++receiptView;
    const rows=items=>'<dl>'+items.map(([k,v])=>'<div><dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd></div>').join('')+'</dl>';
    const evidenceHTML=(catalog,loading=false)=>{
      const evidence=api?.describe(t,catalog);
      const place=evidence?.place,gps=evidence?.gps;
      const checkedPlace=place?.status==='matched'&&place.station;
      const placeLabel=checkedPlace
        ?(checkedPlace.name||'АЗС')+' · '+(place.label||(checkedPlace.source==='lukoil_locator'?'справочник LUKOIL':checkedPlace.source==='osm'?'OpenStreetMap':'справочник АЗС'))
        :loading?'Проверяем справочник АЗС…':place?.label||'Нет данных для проверки АЗС';
      // Signed receipts report purchases. Stored GPS evidence is proximity to a
      // station candidate, not the vehicle's coordinates or a continuous route.
      const checkedGPS=!!car&&['at_station','near_network'].includes(gps?.status);
      const facts=[['По справочнику',placeLabel],...(checkedPlace?.address?[['Адрес АЗС',checkedPlace.address]]:[]),['Положение машины',
        !car?'Не подтверждено: чек не привязан к машине':gps?.label||'Нет сохранённой сверки GPS']];
      if(checkedGPS){
        if(Number.isFinite(gps.distanceM)&&gps.distanceM>=0)facts.push([gps.status==='at_station'?'До АЗС по коду':'До ближайшей АЗС сети',num(gps.distanceM,0)+' м']);
        if(Number.isFinite(gps.timeDeltaSeconds)&&gps.timeDeltaSeconds>=0)facts.push(['Разница между GPS и чеком',num(gps.timeDeltaSeconds,0)+' с']);
      }
      return rows(facts);
    };
    const cached=api?.peekCatalog?.();
    // A legacy date without a UTC offset is not a known Baku transaction time.
    const receiptAt=/(?:Z|[+-]\d\d:\d\d)$/i.test(t.occurred_at||'')?t.occurred_at:null;
    const stamp=full(receiptAt),window=windowEvidence(context);
    modal.innerHTML=modalHead('Детали покупки')+
      '<div class="fu-stub">'+logo+'<strong>'+money(t.amount_azn)+'</strong><span>Сумма покупки</span>'+
      '<span class="fu-stub-stamp">'+esc(stamp==='—'?'Время покупки неизвестно':stamp+' · Баку')+'</span></div>'+
      '<section class="fu-receipt-context" aria-label="Машина и покупка">'+rows([
        ['АЗС в чеке',t.station||'Не указана в чеке'],['Куплено',num(t.liters,2)+' л · '+(t.fuel_type||'Вид топлива не указан')],
        ['Автомобиль',linePlate(t)||'Не определён'],['Рабочее окно',window.reasonLabel],['Журнал смен',window.actual]
      ])+'</section>'+
      '<section class="fu-receipt-proof" aria-label="Место покупки"><h3>Проверка места покупки</h3>'+
      '<div data-fu-proof aria-live="polite">'+evidenceHTML(cached,!cached&&!!api)+'</div>'+
      act('map',icon('map-pin',17)+' АЗС и сверка GPS',true)+'</section>'+
      '<details class="fu-fiscal"><summary>Реквизиты и привязка</summary>'+rows([
        ['Цена по операции',t.liters>0?money(t.amount_azn/t.liters)+'/л':'—'],['Источник',source],
        ['Карта',mask(t.card_suffix)],['Основание привязки',vehicleReason],...(driver?[['Водитель',driver.name]]:[])
      ])+'</details>'+
      '<div class="fu-actions">'+(shift&&!shift.inferred?act('shift','Открыть смену'):'')+
      (car?act('car','Машина'):'')+
      (!car&&cardID(t.card_id)&&cardIndex.byID.get(String(t.card_id))>=0?act('linktx','Привязка карты'):'')+'</div>';
    if(!modal.open)modal.showModal();
    // Only the local, bundled station index is read; never submit receipt or
    // vehicle data. Keep the close button, keyboard focus and scroll stable.
    if(!cached&&api?.loadCatalog){
      const update=catalog=>{
        if(!modal.open||receiptView!==revision)return;
        const target=modal.querySelector('[data-fu-proof]');
        if(target)target.innerHTML=evidenceHTML(catalog);
      };
      Promise.resolve().then(()=>api.loadCatalog()).then(update,()=>update(null));
    }
  }
  let linkFor=null;
  function showLinks(c){
    if(!cardID(c?.card_id)||!(cardIndex.byID.get(String(c.card_id))>=0))return;
    receiptView++;
    linkFor=c;
    const links=readLinks(uid);
    modal.innerHTML=modalHead('Карта '+esc(mask(c.suffix)))+
      '<p>Для покупок без номера машины. Привязка действует только в этом браузере и не меняет данные LUKOIL.</p>'+
      '<form class="fu-bind"><label>Автомобиль<select name="vehicle" required><option value="">Выберите машину</option>'+
      ctx.cars.map(car=>'<option value="'+esc(car.id)+'"'+(ctx.carId===car.id?' selected':'')+'>'+esc(car.plate+' · '+car.model)+'</option>').join('')+
      '</select></label><div><small>Период в шапке отчёта, включительно</small>'+
      '<b>'+esc(dateFmt.format(new Date(ctx.from)))+' — '+esc(dateFmt.format(new Date(ctx.to)))+'</b></div>'+
      '<p class="fu-alert" role="alert"></p>'+
      '<button class="a-btn primary" type="submit">Сохранить привязку</button></form>'+
      links.map((l,i)=>l.card===String(c.card_id)?'<div class="fu-history"><span><b>'+esc(l.plate)+'</b><small>'+esc(dateFmt.format(new Date(l.from)))+' — '+esc(dateFmt.format(new Date(l.to)))+
        '</small></span>'+act('unlink-'+i,'Удалить')+'</div>':'').join('');
    if(!modal.open)modal.showModal();
  }
  function saveLinks(links){
    try{writeLinks(uid,links)}
    catch{get('.fu-alert').textContent='Браузер не разрешил сохранение. Проверьте доступ к локальному хранилищу.';return}
    forgetReceipt();modal.close();
    state.mode='';
    ctx.render();
    ctx.toast('Привязки обновлены на этом устройстве');
  }
  function submit(e){
    if(!e.target.matches('.fu-bind'))return;
    e.preventDefault();
    const id=cardID(linkFor?.card_id),links=readLinks(uid),car=allCars.get(e.target.elements.vehicle.value);
    const from=ctx.from,to=ctx.to;
    const problem=message=>{get('.fu-alert').textContent=message};
    if(!id||!car||!car.plate||car.plate==='Без номера')return problem('Нужны номер машины и идентификатор карты.');
    if(!isDay(from)||!isDay(to)||from>to)return problem('Проверьте выбранный период.');
    if(links.some(l=>l.card===id&&l.to>=from&&l.from<=to))return problem('На эти даты уже есть привязка. Проверьте периоды ниже.');
    saveLinks([...links,{card:id,vehicle:car.id,plate:car.plate,from,to}]);
  }
  function click(e){
    if(e.target===modal){
      const b=modal.getBoundingClientRect();
      if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)modal.close();
      return;
    }
    const cardChoice=e.target.closest?.('[data-fu-pick]');
    if(cardChoice&&root.contains(cardChoice)){
      state.card=cardChoice.dataset.fuPick;state.count=30;
      root.querySelectorAll('[data-fu-pick]').forEach(option=>option.setAttribute('aria-pressed',String(option===cardChoice)));
      paintQuotas();paintRows();return;
    }
    const el=e.target.closest?.('[data-fu],[data-fu-receipt]');
    if(!el)return;
    const doIt=el.dataset.fu,id=el.dataset.fuReceipt;
    if(id)return showReceipt(id);
    if(doIt==='all')ctx.go('fuel',state.card&&pick()?{card:pick().c.card_id||pick().c.suffix}:{});
    else if(doIt==='fleet')ctx.go('fuel',{car:''});
    else if(doIt==='clear-card'){
      state.card='';state.count=30;
      root.querySelectorAll('[data-fu-pick]').forEach(option=>option.setAttribute('aria-pressed',String(!option.dataset.fuPick)));
      paintQuotas();paintRows();
    }
    else if(doIt==='more'){state.count+=30;paintRows()}
    else if(doIt==='link')showLinks(pick()?.c);
    else if(doIt==='linktx')showLinks(all.find(c=>String(c.card_id)===String(chosen.card_id)));
    else if(doIt==='close')modal.close();
    else if(doIt.startsWith('unlink-')){
      const i=Number(doIt.slice(7)),links=readLinks(uid);
      if(links[i]?.card!==String(linkFor?.card_id))return;
      if(el.dataset.confirm!=='yes'){
        el.dataset.confirm='yes';el.textContent='Подтвердить';return;
      }
      saveLinks(links.filter((_,idx)=>idx!==i));
    }else if(chosen){
      const car=chosen.vehicleId;
      if(doIt==='map')ctx.go('map',{origin:'receipt-evidence',receipt:chosen.id});
      if(doIt==='shift'){
        const shift=linkedShift(chosen,shifts);
        if(shift){
          const day=ctx.day(shift.start.at);
          ctx.go('shifts',{shift:shift.id,...(day<ctx.from||day>ctx.to?{from:day,to:day}:{})});
        }
      }
      if(doIt==='car')ctx.go('cars',{car});
    }
  }
  function filter(e){
    if(e.target.matches('[data-fu-search]'))state.search=e.target.value;
    else if(e.target.matches('[data-fu-mode]'))state.mode=e.target.value;
    else return;
    state.count=30;paintRows();
  }
  modal.addEventListener('close',forgetReceipt);
  root.addEventListener('change',filter);
  get('[data-fu-search]').addEventListener('input',filter);
  root.addEventListener('click',click);
  root.addEventListener('submit',submit);
  paintQuotas();
  paintRows();
  if(param('receipt'))showReceipt(param('receipt'));
  return ()=>{
    receiptView++;
    modal.removeEventListener('close',forgetReceipt);
    if(modal.open)modal.close();
    disconnect();root.removeEventListener('click',click);
    root.removeEventListener('submit',submit);
    root.removeEventListener('change',filter);
    get('[data-fu-search]')?.removeEventListener('input',filter);
  };
}
host.AtlasFuel=Object.freeze({mount,card,wire,quota,resolveBinding,bindingContext,indexCards,identify,totals,linkedShift,shiftContext,shiftLabel,windowEvidence,workHours,reportState,isDieselLabel});
})(typeof window==='undefined'?globalThis:window);
