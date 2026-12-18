;(()=>{
'use strict';
const {esc,day,add,money,num,totals,factors,shiftStats,buckets,plate}=AtlasFinance;
const {fmt,range,scopeHtml,applyQuick,comparison}=AtlasControls;
const I=(k,s=18)=>'<svg width="'+s+'" height="'+s+'" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">'+(window.atlasIcons[k]||'')+'</svg>';
const time=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Baku'});
const units=(n,u,d=0)=>Number.isFinite(n)?num(n,d)+' '+u:'—';
const rowButton=(act,title)=>'<button class="db-link" data-db="'+act+'">'+title+' '+I('chevron-right',16)+'</button>';
const showFleet=(button='db-link')=>'<button type="button" class="'+button+' db-fleet-restore" data-db="show-fleet">Показать весь парк '+I('chevron-right',15)+'</button>';
function unassignedIn(ctx,from=ctx.from,to=ctx.to){
 return (ctx.allTx||[]).some(t=>{
  const d=day(t.occurred_at);return !t.vehicleId&&d&&d>=from&&d<=to
 })
}
function unresolvedCar(ctx,from=ctx.from,to=ctx.to){
 return !!ctx.carId&&unassignedIn(ctx,from,to)
}
function available(ctx,from,to=ctx.to){
 return ctx.hasFuel&&!!window.AtlasFuel?.reportState&&!window.AtlasFuel.reportState(ctx.data,from,to).incomplete
}
function knownAmount(ctx,from,to=ctx.to){
 return (!ctx.carId||ctx.data?.binding_status!=='pending')&&!unresolvedCar(ctx,from,to)&&available(ctx,from,to)
}
function sum(ctx,rows){return ctx.hasFuel&&(!ctx.carId||ctx.data?.binding_status!=='pending')&&(rows.length||knownAmount(ctx,ctx.from))?totals(rows):{}}
function note(ctx){
 const d=ctx.data;
 if(!ctx.hasFuel)return d.fuel_status==='loading'?'Запрашиваем отчёт LUKOIL…':'Нет связи с кабинетом LUKOIL';
 if(ctx.carId&&d.binding_status==='pending')return 'Сопоставляем покупки с машинами';
 if(unresolvedCar(ctx))return ctx.tx.length?'Только привязанные чеки · распределение по машинам неполное':'Нет привязанных чеков · часть покупок парка ещё не распределена';
 if(d.fuel_error)return d.synced_at?'Последний сохранённый отчёт · '+fmt(day(d.synced_at)):'Последний сохранённый отчёт · время обновления неизвестно';
 if(d.fuel_status==='imported')return 'Импорт · только загруженные операции';
 if(!knownAmount(ctx,ctx.from))return 'Отчёт за период может быть неполным';
 return 'Покупки LUKOIL · без возвратов'
}
const previous=ctx=>{const p=comparison(ctx);return {...p,tx:(ctx.allTx||[]).filter(t=>(!ctx.carId||t.vehicleId===ctx.carId)&&t.day>=p.from&&t.day<=p.to)}};

function fuelHero(ctx,metric){
 const earlier=previous(ctx),now=sum(ctx,ctx.tx),prev=ctx.hasFuel&&earlier.tx.length?totals(earlier.tx):{},moneyMode=metric==='amount';
 const v=now[metric],old=prev[metric];
 const delta=old>0&&knownAmount(ctx,ctx.from)&&knownAmount(ctx,earlier.from,earlier.to)?100*(v-old)/old:null;
 const display=moneyMode?money(v):units(v,'л',1);
 const good=delta!==null&&delta<0;
 const fleetRecovery=unresolvedCar(ctx)&&ctx.data.binding_status!=='pending';
 return '<section class="a-panel db-main"><div class="db-top"><div class="db-kicker">'+I(moneyMode?'wallet':'droplets',19)+(moneyMode?'Покупки топлива':'Куплено топлива')+'</div>'+
 '<div class="db-switch">'+['amount','liters'].map(k=>'<button data-metric="'+k+'" aria-pressed="'+(k===metric)+'">'+(k==='amount'?'Манаты':'Литры')+'</button>').join('')+'</div></div>'+
 '<div class="db-amount"><strong>'+display+'</strong>'+(delta!==null?'<button title="Сравнение: '+esc(range(earlier.from,earlier.to))+'" class="db-diff '+(good?'good':'')+'" data-db="compare">'+I(delta<0?'trending-down':'trending-up',16)+' '+(delta>0?'+':'')+num(delta,1)+'%</button>':'')+'</div>'+
 '<div class="db-caption">'+esc(note(ctx))+(fleetRecovery?showFleet():'')+(knownAmount(ctx,ctx.from)&&knownAmount(ctx,earlier.from,earlier.to)?'<button data-db="compare">Сравнить периоды '+I('chevron-right',14)+'</button>':'')+'</div>'+
 '<div class="db-plot" id="db-plot"></div></section>'
}
function plot(ctx,root,metric){
 const el=root.querySelector('#db-plot');if(!el)return;
 const earlier=previous(ctx),m=metric==='amount',unit=m?'₼':'л',now=buckets(ctx.from,ctx.to,ctx.tx),prev=buckets(earlier.from,earlier.to,earlier.tx);
 if(!ctx.hasFuel){
  const wait=ctx.data.fuel_status==='loading';
  el.innerHTML='<div class="db-off"><div>'+I(wait?'refresh-cw':'file-up',26)+'</div><div><b>'+(wait?'Получаем покупки':'Загрузите выписку для анализа')+'</b><p>'+(wait?'Можно продолжить работу с автопарком.':'Подойдут XLSX, CSV или таблица из кабинета.')+'</p></div><button class="a-btn" data-ui="connect">'+(wait?'Источники':'Импорт')+'</button></div>';
  return
 }
 const comparison=knownAmount(ctx,ctx.from)&&knownAmount(ctx,earlier.from,earlier.to)&&earlier.tx.length>0;
 if(ctx.carId&&ctx.data.binding_status==='pending'){
  el.innerHTML='<div class="db-off" role="status">'+I('refresh-cw',24)+'<div><b>Сопоставляем чеки с машинами…</b></div></div>';return
 }
 if(!ctx.tx.length&&!comparison){
  if(unresolvedCar(ctx)){
   el.innerHTML='<div class="db-off">'+I('credit-card',24)+'<div><b>Нет привязанных чеков</b><p>В выписке есть покупки за эти даты без подтверждённой машины.</p></div></div>';return
  }
  el.innerHTML='<div class="db-off">'+I('calendar-days',24)+'<div><b>'+(knownAmount(ctx,ctx.from)?'В отчёте нет покупок':'Полнота выписки не подтверждена')+'</b><p>Попробуйте другой период или автомобиль.</p></div><button class="a-btn" data-ui="calendar">Период</button></div>';return
 }
 const peak=Math.max(1,...[...now,...(comparison?prev:[])].map(b=>b[metric])),step=10**Math.floor(Math.log10(peak/4)),max=4*step*Math.ceil(peak/(step*4));
 const n=now.length,w=720,h=119,x=i=>(i+.5)*w/n,y=t=>h-t/max*112;
 const bar=Math.max(2,Math.min(32,w/n*.57));
 const grid=[0,1,2,3,4].map(i=>'<line x1="0" x2="'+w+'" y1="'+y(max*i/4)+'" y2="'+y(max*i/4)+'" stroke="var(--line)" stroke-dasharray="4 5"/>').join('');
 const ticks=Math.min(n,matchMedia('(max-width:620px)').matches?4:6);
 const points=Array.from({length:ticks},(_,i)=>Math.round(i*(n-1)/Math.max(ticks-1,1)));
 const rect=(val,i,wBar,c,opacity)=>'<rect x="'+(x(i)-wBar/2)+'" y="'+(val?y(val):h-1)+'" width="'+wBar+'" height="'+Math.max(1,h-y(val))+'" rx="'+Math.min(wBar/2,4)+'" fill="'+c+'" opacity="'+opacity+'"/>';
 const bars=now.map((b,i)=>(comparison&&prev[i]?rect(prev[i][metric],i,bar*1.4,'var(--muted)',.48):'')+(b.rows.length||knownAmount(ctx,b.from,b.to)?rect(b[metric],i,bar,'var(--accent)',.9):'')).join('');
 el.innerHTML='<div class="db-graph"><svg preserveAspectRatio="none" viewBox="0 0 720 125" width="100%" height="100%" aria-hidden="true">'+grid+bars+'</svg>'+
 '<div class="db-points">'+now.map((a,i)=>'<button style="left:'+x(i)/w*100+'%;top:'+Math.min(110,y(a[metric]))/125*100+'%" data-bin="'+i+'" aria-label="'+fmt(a.from)+' · '+units(a.rows.length||knownAmount(ctx,a.from,a.to)?a[metric]:null,unit,2)+'"></button>').join('')+'</div><output hidden></output></div>'+
 '<div class="db-ticks">'+points.map(i=>'<span>'+fmt(now[i].from)+'</span>').join('')+'</div>'+
 '<div class="db-plot-note"><span>'+unit+' · '+num(max,1)+' верхняя шкала</span>'+(comparison?'<span>Серым: '+esc(range(earlier.from,earlier.to))+(prev.length!==now.length?' · видны сопоставимые точки':'')+'</span>':'')+'</div>';
 const graph=el.firstChild,tip=graph.lastElementChild;
 let focus=-1;
 function show(j){
  if(j===focus)return;
  graph.querySelector('.active')?.classList.remove('active');focus=j;
  if(j<0){tip.hidden=true;return}
  graph.querySelector('[data-bin="'+j+'"]').classList.add('active');
  const a=now[j];tip.hidden=false;
  tip.innerHTML='<span>'+fmt(a.from)+(a.to!==a.from?' – '+fmt(a.to):'')+'</span><b>'+units(a.rows.length||knownAmount(ctx,a.from,a.to)?a[metric]:null,unit,2)+'</b>'+(comparison&&prev[j]?'<small>'+fmt(prev[j].from)+' · '+units(prev[j][metric],unit,2)+'</small>':'');
  tip.style.left=Math.max(0,Math.min(graph.offsetWidth-tip.offsetWidth,x(j)/w*graph.offsetWidth-tip.offsetWidth/2))+'px'
 }
 function index(e){const r=graph.getBoundingClientRect();return Math.max(0,Math.min(n-1,Math.floor((e.clientX-r.left)/r.width*n)))}
 graph.onpointermove=e=>show(index(e));graph.onpointerleave=()=>show(-1);
 graph.onfocusin=e=>show(Number(e.target.dataset.bin));graph.onfocusout=()=>show(-1);
 graph.onclick=e=>{const b=now[e.target.dataset.bin??index(e)];if(b)ctx.go('fuel',{from:b.from,to:b.to,period:'custom'})}
}
function overviewCar(ctx,c,more=false){
 const rows=ctx.tx.filter(t=>t.vehicleId===c.id),s=shiftStats(ctx.shifts.filter(x=>x.vehicleId===c.id));
 const attributionKnown=ctx.data.binding_status!=='pending'&&!unassignedIn(ctx);
 const t=rows.length&&ctx.data.binding_status!=='pending'?totals(rows):attributionKnown?sum(ctx,rows):{};
 const total=sum(ctx,ctx.tx).amount;
 const pct=total>0&&Number.isFinite(t.amount)?100*t.amount/total:null;
 const driver=ctx.crew.drivers.find(d=>!d.disabled&&String(d.vehicleId)===c.id);
 return '<button class="db-car '+(more?'large a-panel':'')+'" data-car="'+esc(c.id)+'">'+(more?'<div class="db-stage">'+ctx.van(c,true)+'</div>':ctx.van(c))+
 '<span class="db-cmodel"><strong>'+esc(c.model)+'</strong><span class="db-tag">'+esc(c.plate)+'</span>'+(more&&driver?'<small>'+esc(driver.name)+'</small>':'')+'</span>'+
 '<span class="db-csum"><b>'+money(t.amount)+'</b><small>'+(Number.isFinite(t.liters)?units(t.liters,'л',1):s.count?'По одометру '+units(s.km,'км'):!attributionKnown?'Нет привязанных чеков':'Покупки')+'</small></span>'+
 (pct!==null?'<span class="db-bar"><i style="width:'+Math.min(100,pct)+'%"></i></span>':'')+
 (more?'<span class="db-ctail">'+(s.count?num(s.count)+' смен · '+units(s.km,'км'):'Карточка машины')+' '+I('chevron-right')+'</span>':'')+'</button>'
}
function kpis(ctx){
 const t=sum(ctx,ctx.tx),s=shiftStats(ctx.shifts),m=AtlasJourney.mileageEvidence?.(ctx);
 const ok=Number.isFinite(m?.verifiedKm);
 const value=ok?units(m.verifiedKm,'км'):'Не подтверждён';
 const reason=m?.reason||(s.count?'Нет сверенных смен':'Нет закрытых смен за период');
 const gps=Number.isFinite(m?.gpsKm)?'По GPS '+units(m.gpsKm,'км',1)+' · '+m.gpsDays+'/'+m.possibleDays+' машино-дн.':'';
 return '<section class="a-panel db-metrics">'+[
  ['droplets','Куплено топлива',units(t.liters,'л',1),'fuel',''],
  ['coins','Средняя цена',units(t.price,'₼/л',2),'fuel',''],
  ['route','Подтверждённый пробег',ok?value:'<em>Не подтверждён</em>','shifts','<small class="db-mileage-reason">'+esc(reason)+'</small>'],
  ['clipboard-check','Закрыто смен',num(m?.closedCount??s.count),'shifts',gps?'<small class="db-mileage-reason">'+esc(gps)+'</small>':'']
 ].map(([ico,label,n,k,note])=>'<button data-route="'+k+'"><span class="a-symbol">'+I(ico,21)+'</span><span><small>'+label+'</small><b>'+n+'</b>'+note+'</span></button>').join('')+'</section>'
}
function spendSignals(ctx){
 const v=window.AtlasReports?.cashInsights?.(ctx);
 if(!v||v.pending||!Number.isFinite(v.observedTotal))return '';
 const best=v.peak, hasLinked=!ctx.carId&&Number.isFinite(v.assignedAmount)&&Number.isFinite(v.assignedPct);
 const days=(v.days||[]).filter(d=>d.count>0).length;
 const bits=[];
 if(best&&Number.isFinite(best.amount))bits.push('<button type="button" class="db-after-signal db-link" data-spend-day="'+esc(best.day)+'"><small>Пиковый день по чекам</small><b>'+fmt(best.day)+' · '+money(best.amount)+'</b><span>'+num(best.count)+' опер. · открыть день '+I('chevron-right',13)+'</span></button>');
 if(hasLinked)bits.push('<div class="db-after-signal"><small>Доля суммы с привязкой к машине</small><b>'+money(v.assignedAmount)+' · '+num(v.assignedPct,1)+'%</b><span>'+(Number.isFinite(v.unassignedAmount)?'Без привязки '+money(v.unassignedAmount):'Остаток неизвестен')+'</span></div>');
 if(days)bits.push('<div class="db-after-signal"><small>Дней с покупками</small><b>'+num(days)+'</b><span>'+num(v.receiptCount)+' опер. · '+(v.complete?'по выписке':'по полученным чекам')+'</span></div>');
 return bits.length?'<div class="db-after-signals" role="group" aria-label="Закупки в цифрах">'+bits.join('')+'</div>':'';
}
function gpsFuel(ctx){
 const cars=ctx.carId?(ctx.current?[ctx.current]:[]):ctx.cars;
 if(!cars.length)return '';
 const expected=window.AtlasFinance.span(ctx.from,ctx.to),validDay=window.AtlasFinance.valid;
 const d=ctx.data, imported=d.fuel_status==='imported'||['file','extension'].includes(d.saved_source);
 const source=imported?'Импортированная выгрузка LUKOIL':d.fuel_error||d.fuel_status==='stale'?'Сохранённая выгрузка LUKOIL':'Отчёт LUKOIL';
 const fuelComplete=available(ctx,ctx.from)&&ctx.to<day(d.synced_at)&&['ok','empty'].includes(d.fuel_status)&&!d.warnings?.includes('LUKOIL_SKIPPED');
 const pending=d.binding_status==='pending'||d.gps_status==='loading'||d.fuel_status==='loading';
 // In vehicle scope, a still-unassigned cheque may belong to the selected car.
 const unknown=(ctx.allTx||ctx.tx).some(t=>!t.vehicleId&&t.day>=ctx.from&&t.day<=ctx.to);
 const rows=cars.map(car=>{
  const dates=new Map();
  for(const v of car.raw?.days||[]){
   if(!validDay(v.date)||v.date<ctx.from||v.date>ctx.to||!Number.isFinite(v.distance_km)||v.distance_km<0)continue;
   // Two inconsistent source rows are not a verified vehicle-day.
   if(!dates.has(v.date))dates.set(v.date,v.distance_km);
   else if(dates.get(v.date)!==v.distance_km)dates.set(v.date,null);
  }
  for(const [date,km] of dates)if(km===null)dates.delete(date);
  const tx=ctx.tx.filter(t=>t.vehicleId===car.id&&dates.has(t.day));
  const purchases=totals(tx);
  return {car,dates,days:dates.size,km:[...dates.values()].reduce((a,b)=>a+b,0),...purchases};
 });
 const withGps=rows.filter(r=>r.days>0),km=withGps.reduce((n,r)=>n+r.km,0);
 const gpsDays=rows.reduce((n,r)=>n+r.days,0),expectedDays=rows.length*expected;
 const excluded=totals(ctx.tx.filter(t=>!withGps.some(r=>r.car.id===t.vehicleId&&r.dates.has(t.day))));
 const total=totals(ctx.tx.filter(t=>withGps.some(r=>r.car.id===t.vehicleId&&r.dates.has(t.day))));
 const totalSource={km,days:gpsDays,...total};
 const unmatched=ctx.tx.some(t=>!rows.some(r=>r.car.id===t.vehicleId));
 function reason(r,days,ambiguous){
  if(pending)return 'Сверяем источники';
  if(!r.days||r.days<days)return 'Не за все дни есть GPS';
  if(ctx.to>=ctx.today)return 'Период ещё не завершён';
  if(!ctx.hasFuel||!fuelComplete)return 'Выписка LUKOIL неполна';
  if(d.month_status!=='ok'||d.month_more)return 'Полнота отчёта GPS не подтверждена';
  if(ambiguous)return 'Не все чеки привязаны к машине';
  return r.km>0?'':'Подтверждённый пробег равен нулю';
 }
 function indicator(r,days,ambiguous){
  const why=reason(r,days,ambiguous);
  return why?'<small>Покупки на 100 GPS-км</small><b>Не рассчитано</b><small>'+why+'</small>':
   '<small>Покупки на 100 GPS-км</small><b>'+units(r.amount*100/r.km,'₼',2)+'</b><small>'+units(r.liters*100/r.km,'л',1)+' на 100 км</small>';
 }
 function purchased(r){return ctx.hasFuel&&!pending&&r.days&&(r.count||(fuelComplete&&!unknown))}
 const line=rows.map(r=>'<button class="db-gf-row" data-car="'+esc(r.car.id)+'"><span class="db-gf-car"><b>'+esc(r.car.plate)+'</b><small>GPS · '+r.days+' из '+expected+' дней</small></span><span><small>По GPS</small><b>'+units(r.days?r.km:null,'км',0)+'</b></span><span><small>Покупки в дни с GPS</small><b>'+units(purchased(r)?r.liters:null,'л',1)+'</b><small>'+ (purchased(r)?money(r.amount):'—')+'</small></span><span>'+indicator(r,expected,unknown)+'</span></button>').join('');
 return '<section class="a-panel db-section db-gf"><div class="db-top"><div><h2>Покупки и пробег · '+esc(range(ctx.from,ctx.to))+'</h2><p class="db-gf-sub">'+esc(ctx.current?.plate||'Весь парк')+' · '+(ctx.hasFuel?source:'нет отчёта LUKOIL')+'</p></div><button class="db-link" data-route="reports">Отчёты '+I('chevron-right',16)+'</button></div>'+
  '<div class="db-gf-totals"><div><small>Пробег по полученным GPS-отчётам</small><b>'+units(gpsDays?km:null,'км')+'</b><small>'+gpsDays+' из '+expectedDays+' машино-дней</small></div><div><small>Покупки в дни с GPS</small><b>'+units(purchased(totalSource)?total.liters:null,'л',1)+'</b><small>'+(purchased(totalSource)?money(total.amount):'Сумма не подтверждена')+'</small></div><div>'+indicator(totalSource,expectedDays,unknown||unmatched)+'</div></div>'+
  '<div class="db-gf-list">'+line+'</div><details class="db-gf-note"><summary>Как сверяются покупки и пробег</summary>Числитель: чеки LUKOIL за выбранные даты по этим машинам. Знаменатель: сумма суточных GPS-пробегов за те же даты и машины. Итог на 100 км показываем только за завершённый период с полной выпиской, привязкой покупок и GPS-итогами за каждый машино-день. Это закупки, не расход двигателя.'+
  (!pending&&excluded.count?' В сумму покупок в дни с GPS не вошло: '+money(excluded.amount)+' ('+units(excluded.liters,'л',1)+').':'')+'</details></section>'
}
function checks(ctx){
 const s=shiftStats(ctx.shifts);
 const all=s.open+s.count,pending=ctx.tx.filter(t=>!t.vehicleId);
 const matching=ctx.data.binding_status==='pending'||ctx.data.gps_status==='loading'||ctx.data.fuel_status==='loading';
 const matched=ctx.shifts.filter(x=>window.AtlasShifts?.matchedWithoutAlert?.(x,ctx)).length;
 const parts=[['Согласовано',s.ready,'var(--good)'],['На проверке',s.control-matched,'var(--accent)'],['В работе',s.open,'var(--warn)'],...(matched?[['Пробег совпал',matched,'var(--muted)']]:[])];
 let offset=0;
 const ring=parts.map(([label,n,c])=>{
  const l=all?n/all*100:0,pos=offset;offset+=l;
  return n?'<circle cx="64" cy="64" r="52" stroke="'+c+'" pathLength="100" stroke-dasharray="'+Math.max(l-(l<100?1.6:0),.5)+' 100" stroke-dashoffset="-'+pos+'" />':''
 }).join('');
 return '<section class="a-panel db-section"><div class="db-top"><h2>Сверка пробега</h2>'+rowButton('checks','Проверить')+'</div><p class="aj-hint">Сопоставляем разницу показаний на двух фото с пробегом GPS за ту же смену.</p>'+
 '<div class="db-status"><button class="db-ring" data-route="shifts"><svg viewBox="0 0 128 128" stroke-width="12" fill="none"><circle cx="64" cy="64" r="52" stroke="var(--line)"/>'+ring+'</svg><strong>'+num(all)+'</strong><small>Смены</small></button>'+
 '<div class="db-legend">'+parts.map(([k,n,c],i)=>'<button data-db="'+(i===1?'checks':'shifts')+'"><i style="background:'+c+'"></i>'+k+'<b>'+num(n)+'</b></button>').join('')+'</div></div>'+
 (matching?'<p class="db-gf-note" role="status">Сверяем операции…</p>':pending.length?'<button class="db-bottom" data-db="unlinked">Покупки без машины <b>'+money(totals(pending).amount)+'</b></button>':!all?'<button class="db-bottom" data-db="'+(ctx.crew.drivers.length?'driver':'new')+'">'+(ctx.crew.drivers.length?'Открыть кабинет водителя':'Добавить водителя')+I('plus',17)+'</button>':'<button class="db-bottom" data-route="reports">Сверено по GPS <b>'+s.gpsCount+' из '+s.count+'</b></button>')+'</section>'
}
function receipts(ctx){
 if(!ctx.tx.length)return '';
 return '<section class="a-panel db-section"><div class="db-top"><h2>Последние заправки</h2>'+rowButton('fuel','Все операции')+'</div>'+ctx.tx.slice(0,5).map(t=>'<button data-receipt="'+esc(t.id)+'" class="db-order"><span class="a-symbol">'+I('fuel')+'</span><span><b>'+esc(t.station||'АЗС не указана')+'</b><small>'+fmt(t.day)+' · '+time.format(new Date(t.occurred_at))+'</small></span><span>'+esc(ctx.cars.find(c=>c.id===t.vehicleId)?.plate||'Без машины')+'</span><span>'+units(t.liters,'л',2)+'</span><b>'+money(t.amount_azn)+'</b></button>').join('')+'</section>'
}
function validQuota({limit_value:limit,unit,remaining,spent}){
 return Number.isFinite(limit)&&limit>0&&['AZN','л'].includes(unit)&&Number.isFinite(remaining)&&remaining<=limit&&
  (spent==null||Number.isFinite(spent)&&spent>=0&&Math.abs(limit-spent-remaining)<.0001)
}
function confirmedCards({data}){
 const verified=data.fuel_status!=='imported'&&(!data.saved_source||['pc','auto'].includes(data.saved_source))&&Number.isFinite(Date.parse(data.synced_at));
 return verified?data.cards||[]:[]
}
function moneyRing(ctx){
 const groups=[['in','В рабочем окне','var(--good)'],['out','Вне рабочего окна','var(--accent)'],['unknown','Не определено','var(--muted)']];
 if(ctx.data.binding_status==='pending'||ctx.data.fuel_status==='loading'||ctx.data.gps_status==='loading')return '<section class="a-panel db-section"><h2>Закупки и рабочее окно</h2><p role="status" class="db-gf-note">Сверяем покупки и автомобили…</p></section>';
 const windowFuel=window.AtlasReports?.afterHoursFuel?.(ctx);
 const model=windowFuel?.fleet?['in','out','unknown'].map(bucket=>({bucket,...windowFuel.fleet[bucket]})):window.AtlasReports?.purchaseWindows(ctx)||[];
 const total=model.reduce((n,r)=>n+Math.round(r.amount*100),0),scope=[ctx.view,ctx.carId,ctx.from,ctx.to].join('|');
 const selected=ctx.dbRing?.scope===scope?ctx.dbRing.bucket:'';
 if(!ctx.hasFuel||!total)return '<section class="a-panel db-section"><h2>Закупки и рабочее окно</h2><p class="db-gf-note">'+
 (ctx.hasFuel?'Нет положительных закупок в этом периоде.':'Нет данных LUKOIL; сумма неизвестна.')+'</p></section>';
 const points=model.reduce((n,r)=>n+r.rows.length,0);
 let edge=0;
 const stops=groups.map(([id,,color])=>{const amount=model.find(x=>x.bucket===id)?.amount||0, next=edge+amount*10000/total;const stop=color+' '+edge+'% '+next+'%';edge=next;return stop});
 const rows=model.find(x=>x.bucket===selected)?.rows||[],limit=ctx.dbRing?.scope===scope?ctx.dbRing.limit||20:20;
 return '<section class="a-panel db-section db-money-window"><div class="db-top"><div><h2>Закупки и рабочее окно</h2><p class="db-gf-sub">'+esc(range(ctx.from,ctx.to))+' · Баку</p></div>'+rowButton('fuel','Все операции')+'</div>'+
 '<div class="db-money-grid"><div class="db-money-ring" aria-hidden="true" style="--ring:'+stops.join(',')+'"><div><b>'+money(total/100)+'</b><small>'+points+' операций</small></div></div>'+
 '<div class="db-money-legend">'+groups.map(([id,label,color])=>{const r=model.find(x=>x.bucket===id),a=r?.amount||0;return '<button class="db-window-choice" data-db-window="'+id+'" aria-pressed="'+(selected===id)+'"><i style="background:'+color+'"></i><span>'+label+'</span><b>'+money(a)+'</b><small>'+num(a*10000/total,1)+'%</small></button>'}).join('')+'</div></div>'+
 (selected?'<div class="db-window-results"><p>'+rows.length+' операций в выбранном сегменте.</p>'+rows.slice(0,limit).map(t=>'<button class="db-bottom" data-receipt="'+esc(t.id)+'"><span>'+esc(t.station||'АЗС не указана')+' · '+fmt(t.day)+' · '+time.format(new Date(t.occurred_at))+'</span><b>'+money(t.amount_azn)+'</b></button>').join('')+
 (rows.length>limit?'<button class="db-bottom" data-db-window-more>Показать ещё операций</button>':'')+'</div>':'')+
 '<p class="db-gf-note">График на дату. Фактические смены считаются отдельно. Вне окна не означает нарушение.</p></section>'
}
function bindAfterPreview(root){
 let hover=null,focus=null,section=null,display=null,base=null;
 function target(node){
  return node?.closest?.('.db-after-ring-slice, .db-after-key')||null;
 }
 function paint(){
  if(!section||!display||!base)return;
  const active=hover&&section.contains(hover)?hover:focus&&section.contains(focus)?focus:null;
  const k=active?.dataset.kind||'';
  // Keyboard and touch can reveal the same data without inheriting a mouse lift.
  section.dataset.previewPointer=hover&&active===hover?'true':'false';
  if((section.dataset.previewKind||'')===k)return;
  section.dataset.previewKind=k;
  for(const el of section.querySelectorAll('.db-after-key,.db-after-ring-segment'))
   el.classList.toggle('is-preview',!!k&&el.dataset.kind===k);
  const data=active?.classList.contains('db-after-key')?active:
    Array.from(section.querySelectorAll('.db-after-key')).find(el=>el.dataset.kind===k);
  const parts=data?[data.dataset.previewLabel,data.dataset.previewAmount,data.dataset.previewShare]:base;
  display.forEach((el,i)=>{el.textContent=parts[i]});
  const info=section.querySelector('.db-after-preview-copy');
  if(info){
   info.textContent=data?data.dataset.previewNote:info.dataset.defaultText;
   if(focus&&!hover)info.setAttribute('aria-live','polite');else info.removeAttribute('aria-live');
  }
 }
 function relate(t,kind){
  const next=t?.closest('.db-after');
  if(next&&next!==section){
   section=next;hover=null;focus=null;
   display=['small','b','span'].map(k=>section.querySelector('.db-after-ringcenter '+k));
   if(display.every(Boolean))base=display.map(el=>el.textContent);else{display=null;base=null}
  }
  if(kind==='pointer')hover=t;else focus=t;
  paint();
 }
 const ove=e=>{if(e.pointerType==='touch')return;const t=target(e.target);if(t&&target(e.relatedTarget)!==t)relate(t,'pointer');};
 const out=e=>{if(e.pointerType==='touch')return;const t=target(e.target),next=target(e.relatedTarget);if(t&&t!==next)relate(next,'pointer');};
 const fin=e=>{const t=target(e.target);if(t)relate(t,'focus');};
 const fout=e=>{const t=target(e.target),next=target(e.relatedTarget);if(t&&t!==next)relate(next,'focus');};
 const keyboard=e=>{if(e.key==='Escape'&&section?.dataset.previewKind){hover=null;focus=null;paint();}};
 const update=e=>{
  const next=e.target.closest?.('.db-after');if(!next)return;
  if(section!==next)return;
  base=display?.map(el=>el.textContent)||null;
  delete section.dataset.previewKind;paint();
 };
 const events=[['db-after-baseline',update],['pointerover',ove],['pointerout',out],['focusin',fin],['focusout',fout],['keydown',keyboard]];
 for(const [name,fn] of events)root.addEventListener(name,fn);
 return ()=>{for(const [name,fn] of events)root.removeEventListener(name,fn);};
}
// Routing keeps the active date range, preset and scenario in the app router.
function openOutsideMap(ctx,car='*'){
 if(ctx.crew?.role!=='owner'||!car)return false;
 // Refuse stale or forged vehicle buttons; never reset a scoped view to fleet.
 if(car!=='*'&&((ctx.carId&&String(ctx.carId)!==String(car))||!ctx.cars.some(c=>String(c.id)===String(car))))return false;
 ctx.go('map',car==='*'?{origin:'off-hours-fuel'}:{origin:'off-hours-fuel',car:String(car)});return true;
}
function patchAfterSection(section,html,animate,ctx){
 // Keep the pointer's target and keyboard focus in the same ring/legend.
 const doc=section?.ownerDocument;
 if(!doc?.createElement){if(section)section.outerHTML=html;return;}
 const template=doc.createElement('template');template.innerHTML=html;
 const next=template.content.firstElementChild;
 if(!next)return;
 const curDetail=section.querySelector('.db-after-detail'),nextDetail=next.querySelector('.db-after-detail');
 if(nextDetail&&animate)nextDetail.setAttribute('data-after-enter','receipt');
 if(curDetail&&nextDetail)curDetail.replaceWith(nextDetail);
 else if(curDetail)curDetail.remove();
 else if(nextDetail)section.querySelector('.db-after-disclosure')?.before(nextDetail);
 const controls=next.querySelectorAll('.db-after-key,.db-after-minilink');
 for(const el of section.querySelectorAll('.db-after-key,.db-after-minilink')){
  const analogue=[...controls].find(x=>el.dataset.afterCar===x.dataset.afterCar&&el.dataset.afterBucket===x.dataset.afterBucket);
  if(analogue?.hasAttribute('aria-pressed'))el.setAttribute('aria-pressed',analogue.getAttribute('aria-pressed'));else el.removeAttribute('aria-pressed');
 }
 for(const el of section.querySelectorAll('.db-after-ring-segment')){
  const analogue=[...next.querySelectorAll('.db-after-ring-segment')].find(x=>el.dataset.kind===x.dataset.kind);
  el.classList.toggle('is-selected',!!analogue?.classList.contains('is-selected'));
 }
 const center=section.querySelector('.db-after-ringcenter'),updated=next.querySelector('.db-after-ringcenter');
 if(center&&updated){
  for(const k of ['small','b','span'])center.querySelector(k).textContent=updated.querySelector(k).textContent;
  section.dispatchEvent(new CustomEvent('db-after-baseline',{bubbles:true}));
 }

}
// Clockwise percentages start at twelve o'clock. Use the unrounded monetary share
// for both the visible path and its outward normal; UI rounding never shifts an arc.
function spendArc(start,span,gap){
 const theta=t=>t*Math.PI/50-Math.PI/2;
 const point=t=>{const a=theta(t);return (66+53*Math.cos(a)).toFixed(5)+' '+(66+53*Math.sin(a)).toFixed(5)};
 function path(a,length){
  if(length>=100)return 'M'+point(a)+' A53 53 0 1 1 '+point(a+50)+' A53 53 0 1 1 '+point(a)+' Z';
  return 'M'+point(a)+' A53 53 0 '+(length>50?1:0)+' 1 '+point(a+length);
 }
 const direction=theta(start+span/2),lift=span>=100?0:7.2;
 return {visual:path(start+gap/2,span-gap),hit:path(start,span),
  x:(lift*Math.cos(direction)).toFixed(4),y:(lift*Math.sin(direction)).toFixed(4)};
}
function afterHours(ctx){
 const fuel=window.AtlasReports?.afterHoursFuel?.(ctx);
 const gps=window.AtlasJourney?.afterHoursSummary?.(ctx);
 if(!fuel&&!gps)return '';
 const assumption=fuel?.assumption||ctx.scheduleScenario;
 const monthMatch=ctx.from===ctx.today.slice(0,7)+'-01'&&ctx.to===ctx.today;
 const dateText=(monthMatch?'С начала месяца: ':ctx.from===ctx.to?'Один день: ':'Период: ')+range(ctx.from,ctx.to);
 const monthScope=monthMatch?'':'<button type="button" class="db-link" data-quick-period="month" title="Показать текущий календарный месяц для выбранной машины или парка">С начала месяца '+I('calendar-days',15)+'</button>';
 const mapReady=ctx.crew?.role==='owner'&&!fuel?.pending;
 const fuelLoading=!ctx.hasFuel&&ctx.data?.fuel_status==='loading'&&!fuel?.fleet?.total?.count;
 const fuelUnavailable=!ctx.hasFuel&&!!ctx.data?.fuel_error&&!fuel?.fleet?.total?.count;
 const noBound=!!(ctx.carId&&fuel?.unassignedInPeriod&&!fuel.fleet?.total?.count);
 const gpsStatus=gps?.loadState||window.AtlasJourney?.monthLoadState?.(ctx.data);
 const gpsLoading=gpsStatus==='loading';
 const gpsError=gpsStatus==='unavailable';
 const current=ctx.dbAfter?.scope===[ctx.carId,ctx.from,ctx.to,assumption?.start,assumption?.end].join('|')?ctx.dbAfter:null;
 const labels={in:'По графику',out:'Вне графика',unknown:'Не распределено'};
 const amounts=(group,metric)=>{
  if(!group||fuelLoading||fuelUnavailable||fuel?.pending||(!group.count&&(!fuel?.complete||fuel.unassignedInPeriod)))return '—';
  return metric==='amount'?money(group.amount):units(group.liters,'л',2);
 };
 const fleet=fuel?.fleet;
 const keys=['in','out','unknown'];
 const basis=keys.map(k=>Math.max(0,Math.round((fleet?.[k]?.amount||0)*100)));
 const total=basis.reduce((n,v)=>n+v,0);
 const raw=basis.map(x=>total?1000*x/total:0);
 const tenths=raw.map(Math.floor);
 if(total){
  let rest=1000-tenths.reduce((a,b)=>a+b,0);
  for(const i of keys.map((_,i)=>i).sort((i,j)=>(raw[j]-tenths[j])-(raw[i]-tenths[i])))if(rest-->0)tenths[i]++;
 }
 const point=tenths.map(x=>num(x/10,1)+'%');
 let offset=0;
 const arcs=keys.map((k,i)=>{
  const span=total?100*basis[i]/total:0,start=offset;offset+=span;
  if(!span||fuel?.pending)return '';
  const gap=basis.filter(x=>x>0).length>1?Math.min(1.05,span*.28):0;
  const arc=spendArc(start,span,gap);
  return '<g class="db-after-ring-slice" data-kind="'+k+'" data-after-chart="1" data-after-bucket="'+k+'" data-after-car="*" style="--af-lift-x:'+arc.x+'px;--af-lift-y:'+arc.y+'px">'+
   '<path class="db-after-ring-hit" d="'+arc.hit+'"/><path class="db-after-ring-segment'+(current?.car==='*'&&current.bucket===k?' is-selected':'')+'" data-kind="'+k+'" d="'+arc.visual+'"/></g>';
 }).join('');
 const count=fleet?.total?.count||0;
 const receiptWord=n=>n%100>=11&&n%100<=14?'чеков':n%10===1?'чек':n%10>=2&&n%10<=4?'чека':'чеков';
 const fleetTotalPending=!!(!ctx.carId&&fuel?.pending&&count&&!fuelLoading&&!fuelUnavailable);
 const summary=fleetTotalPending||!!(fleet&&!fuelLoading&&!fuelUnavailable&&!fuel?.pending&&(count||(fuel?.complete&&!noBound)));
 const focused=!fuel?.pending&&current?.car==='*'&&current.bucket?fleet?.[current.bucket]:null;
 const cent=focused?amounts(focused,'amount'):summary?money(total/100):'—';
 const chart='<div class="db-after-ringwrap"><div class="db-after-ring">'+
 '<svg viewBox="0 0 132 132" aria-hidden="true" focusable="false">'+(arcs||'<circle class="db-after-ring-track" cx="66" cy="66" r="53"/>')+'</svg>'+
 '<div class="db-after-ringcenter" aria-live="polite"><small>'+esc(focused?(current.bucket==='unknown'?'Без привязки':labels[current.bucket]):'Всего по чекам')+'</small><b>'+cent+'</b><span>'+
 (fleetTotalPending?num(count)+' '+receiptWord(count)+' · сверяем привязку':fuel?.pending?'Сверяем чеки':fuelLoading?'Загружаем выписку':fuelUnavailable?'Нет связи с LUKOIL':noBound?'Нет привязанных чеков':summary?(focused?num(focused.count):num(count))+' '+receiptWord(focused?.count??count):'Нет суммы')+'</span></div></div>'+
 '<div class="db-after-legend db-after-stats">'+keys.map((k,i)=>{
  const g=fleet?.[k], on=current?.car==='*'&&current.bucket===k;
  const val=amounts(g,'amount'),valueLiters=amounts(g,'liters');
  const percent=total&&val!=='—'&&!fuel?.pending?point[i]:'—';
  const detail=val==='—'?(fuel?.pending?'Идёт сверка выписки.':k==='unknown'?'Нет подтверждённых данных по этой категории.':'Нет подтверждённых чеков. Это не доказанный ноль.'):
   valueLiters+' · '+num(g.count)+' '+receiptWord(g.count)+' · '+(percent==='—'?'доля не рассчитана':percent+' от полученной суммы');
  const mapLink=k==='out'&&mapReady;
  return '<button type="button" class="db-after-key" data-kind="'+k+'" data-after-bucket="'+k+'" data-after-car="*" data-preview-label="'+esc(k==='unknown'?'Без привязки':labels[k])+'" data-preview-amount="'+esc(val)+'" data-preview-share="'+esc(percent)+'" data-preview-note="'+esc(detail)+'" '+(mapLink?'title="Покупки вне графика на карте"':'aria-pressed="'+Boolean(on)+'"')+'><i aria-hidden="true"></i><span><b>'+esc(labels[k])+(mapLink?' '+I('map-pin',13):'')+'</b><small>'+
    (val!=='—'?valueLiters:(!fuel||fuel.pending?'Нет данных':'Нет подтверждённых чеков'))+'</small></span><span><strong>'+val+'</strong><small>'+percent+'</small></span></button>';
 }).join('')+'</div></div>'+
 '<p class="db-after-preview-copy" data-default-text="'+(mapReady?'Вне графика → карта покупок':'Наведи на сектор или подпись · клик открывает чеки')+'">'+(mapReady?'Вне графика → карта покупок':'Наведи на сектор или подпись · клик открывает чеки')+'</p>';
 const cars=ctx.current?[ctx.current]:ctx.cars;
 const gpsRows=gps?.rows||[];
 const kmByCar=c=>gpsRows.find(x=>String(x.id??x.vehicleId)===String(c.id));
 const measured=cars.map(kmByCar).filter(x=>Number.isFinite(x?.km));
 const totalKm=measured.length?measured.reduce((n,x)=>n+x.km,0):null;
 const maxKm=Math.max(0,...measured.map(x=>x.km))||1;
 const phase=key=>{
  const values=measured.map(x=>x[key]).filter(Number.isFinite);
  return values.length?values.reduce((a,b)=>a+b,0):null;
 };
 const other=phase('otherOutsideKm'),excluded=gpsRows.reduce((n,x)=>n+(x.unclassifiedTrips||0),0);
 const gpsStats=measured.length?'<dl class="db-after-gps-stats"><div><dt>До начала</dt><dd>'+units(phase('beforeKm'),'км',1)+'</dd></div><div><dt>После окончания</dt><dd>'+units(phase('afterKm'),'км',1)+'</dd></div>'+
  (other!==null?'<div><dt>Прочие интервалы вне графика</dt><dd>'+units(other,'км',1)+'</dd></div>':'')+'</dl>'+
  (excluded?'<p class="db-after-caption">Не вошли в пробег: '+num(excluded)+' эпиз. без надёжной разбивки.</p>':''):'';
 const carLine=c=>{
  const f=fuel?.vehicles?.find(x=>x.vehicleId===c.id),g=kmByCar(c);
  const km=g?.km, known=Number.isFinite(km);
  const hint=known?('Поездок: '+num(g.observedTrips)+' · GPS '+g.gpsDays+'/'+g.periodDays+' дн.'+(g.provisional?' · по расчётному графику':'')):
    gpsLoading?'Загружаем интервалы для этой машины':gpsError?'Источник не подтвердил поездки этой машины':g?.reason||'Нет GPS-разбивки по рабочему окну';
  // Observed trips are independent of purchases. A receipt or missing GPS never supplies a trip endpoint.
  const ep=g?.episodes?.[0],start=Date.parse(ep?.from),end=Date.parse(ep?.to);
  const latest=known&&Number.isFinite(start)&&Number.isFinite(end)&&start<end?
   '<p class="db-after-lasttrip"><span>Последняя поездка</span> <time datetime="'+esc(ep.from)+'">'+esc(fmt(day(ep.from))+' · '+time.format(start))+'</time>–<time datetime="'+esc(ep.to)+'">'+esc((day(ep.to)!==day(ep.from)?fmt(day(ep.to))+' · ':'')+time.format(end))+'</time></p>':'';
  const carCash=amounts(f?.out,'amount');
  return '<article class="db-after-vehicle"><button type="button" class="db-after-veh-head" data-after-gps="'+esc(c.id)+'"><span><strong>'+esc(c.model||c.plate)+'</strong><small>'+esc(c.plate)+'</small></span><b>'+units(km,'км',1)+'</b>'+I('chevron-right',15)+'</button>'+
  (known?'<div class="db-after-vehbar" aria-hidden="true"><i style="--observed-width:'+Math.min(100,Math.max(0,100*km/maxKm)).toFixed(2)+'%"></i></div>':'')+
  latest+'<div class="db-after-veh-actions"><small>'+esc(hint)+'</small>'+
  (f?.out?.count&&!fuel?.pending?'<button type="button" class="db-after-minilink" data-after-bucket="out" data-after-car="'+esc(c.id)+'" '+(mapReady?'title="Открыть на карте покупки этой машины"':'aria-pressed="'+Boolean(current?.car===c.id&&current.bucket==='out')+'"')+'>'+I('map-pin',14)+' Чеки вне графика <b>'+carCash+'</b></button>':'')+'</div></article>';
 };
 const gpsEvidence=window.AtlasJourney?.mileageEvidence?.(ctx);
 const motionTime=x=>Number.isFinite(x)?num(Math.round(x/3600*10)/10,1)+' ч':'—';
 const engineStats=gpsEvidence&&(Number.isFinite(gpsEvidence.engineSeconds)||Number.isFinite(gpsEvidence.idleSeconds))?
  '<p class="db-after-engine"><span>Моточасы за период: <b>'+motionTime(gpsEvidence.engineSeconds)+'</b></span>'+
  '<span>Холостой ход: <b>'+motionTime(gpsEvidence.idleSeconds)+'</b></span>'+
  '<small>Холостой ход уже входит в моточасы · GPS '+gpsEvidence.engineDays+'/'+gpsEvidence.possibleDays+' машино-дн.</small></p>':'';
 const ranked=cars.slice().sort((a,b)=>(kmByCar(b)?.km??-1)-(kmByCar(a)?.km??-1));
 const src=current?.car==='*'?fleet:fuel?.vehicles?.find(x=>x.vehicleId===current?.car);
 const selected=src?.[current?.bucket], selectedName=current?.car==='*'?(ctx.current?.plate||'Весь парк'):cars.find(c=>c.id===current?.car)?.plate||'Выбранная машина';
 const more=current?.limit||10;
 const receipts=selected&&!fuel?.pending?'<div class="db-after-detail"><h3>'+esc(selectedName)+' · '+esc(labels[current.bucket])+'</h3>'+
 (selected.rows.length?selected.rows.slice(0,more).map(t=>{
  const line='<button type="button" class="db-bottom" data-receipt="'+esc(t.id)+'"><span>'+esc(t.station||'АЗС не указана')+' · <time datetime="'+esc(t.occurred_at)+'">'+fmt(t.day||day(t.occurred_at))+' · '+time.format(new Date(t.occurred_at))+'</time><small>'+esc([t.reasonLabel,t.actualLabel].filter(Boolean).join(' · '))+'</small></span><b>'+money(t.amount_azn)+'</b></button>';
  return line;
 }).join(''):
  '<p>'+(!fuel.complete||fuel.unassignedInPeriod?'Чеков в доступной части выписки не найдено.':'В этой выборке покупок нет.')+'</p>')+
 (selected.rows.length>more?'<button type="button" class="db-link" data-after-more>Показать ещё чеки</button>':'')+
 '</div>':'';
 return '<section class="a-panel db-section db-after" aria-label="Движение и покупки вне графика"><header class="db-after-head"><div><h2>Деньги и движение</h2><p>'+esc(dateText)+' · Баку</p></div>'+
 '<div class="db-after-meta">'+monthScope+(assumption?'<span>История: расчёт '+esc(assumption.start)+'–'+esc(assumption.end)+'</span>':'<span>График на дату</span>')+
 '<button type="button" class="db-link" data-after-report>Отчёт по GPS '+I('chevron-right',16)+'</button></div></header>'+
 '<div class="db-after-layout"><div class="db-after-spend"><div class="db-after-tilehead"><h3>Закупки топлива</h3><span>LUKOIL</span></div>'+chart+
 (fuel?.pending?'<p class="db-after-caption" role="status">Сопоставляем покупки и автомобили.</p>':fuelLoading?'<p class="db-after-caption" role="status">Получаем выписку LUKOIL.</p>':fuelUnavailable?'<p class="db-after-caption">Выписка LUKOIL недоступна.</p>':fuel?.unassignedInPeriod?(ctx.carId?
  '<div class="db-after-unlinked"><p class="db-after-caption">В выписке есть покупки без подтверждённой машины. Здесь учитываются только чеки выбранной машины.</p>'+showFleet()+'</div>':
  '<p class="db-after-caption">Нераспределённые чеки остались в сумме парка.</p>'):fuel&&!fuel.complete?'<p class="db-after-caption">Полнота выписки не подтверждена.</p>':'')+'</div>'+
 '<div class="db-after-gps"><div class="db-after-tilehead"><h3>Движение вне графика</h3><span>GPS</span></div>'+
 '<div class="db-after-km"><b>'+units(totalKm,'км',1)+'</b><span>'+(measured.length?'По доступным поездкам · машин с данными: '+measured.length+' из '+cars.length:gpsLoading?'Загружаем поездки GPS за выбранные даты':gpsError?'Источник GPS не подтвердил список поездок':gpsStatus==='partial'?'Получена только часть отчёта GPS':'Нет подтверждённого пробега вне графика')+'</span></div>'+
 (ranked.length?ranked.map(carLine).join(''):'<p class="db-after-caption">В этой выборке нет машин.</p>')+
 (gpsStats||engineStats?'<details class="db-after-disclosure"><summary>Разбивка пробега и моточасы</summary>'+gpsStats+engineStats+'</details>':'')+'</div></div>'+
 spendSignals(ctx)+receipts+
 '<details class="db-after-disclosure"><summary>Как читать графики</summary><p>Кольцо показывает доли от суммы полученных чеков, а не от расхода двигателя. Полосы сравнивают километры только по доступным поездкам; длина полосы не обозначает порог или квоту. Движение вне графика не означает нарушение. Личный маршрут не раскрывается.</p>'+
 (fleet?.actual&&!fuel.pending?'<p>По фактическим сменам отдельно: в смене '+amounts(fleet.actual.in,'amount')+' · вне зарегистрированной смены '+amounts(fleet.actual.out,'amount')+' · без подтверждения '+amounts(fleet.actual.unknown,'amount')+'.</p>':'')+
 (assumption?'<p>Сценарий '+esc(assumption.start)+'–'+esc(assumption.end)+' применяется к прошлым датам без утверждённого правила и не создаёт смену.</p>':'')+'</details></section>';
}
function overview(ctx){
 const cars=ctx.current?[ctx.current]:ctx.cars;
 const sorted=cars.map(c=>({car:c,amount:totals(ctx.tx.filter(t=>t.vehicleId===c.id)).amount})).sort((a,b)=>b.amount-a.amount);
 const ready=ctx.hasFuel&&!ctx.data.fuel_error;
 const quotas=confirmedCards(ctx).filter(c=>!ctx.current||plate(c.vehicle_plate)===plate(ctx.current.plate)).flatMap(c=>(c.limits||[]).filter(q=>validQuota(q)));
 const q=quotas.length===1?quotas[0]:null;
 const label=q?(q.remaining<0?'Сверх квоты · ':'Остаток квоты · ')+units(Math.abs(q.remaining),q.unit==='AZN'?'₼':'л',2):'Карты и лимиты';
 return '<div class="db-stack">'+scopeHtml(ctx)+'<div class="db-hero">'+fuelHero(ctx,ctx.dbMetric||'amount')+
 '<div class="db-wallet">'+AtlasFuel.card(ctx)+'<button class="db-access" '+(ready?'data-route="fuel"':'data-ui="connect"')+'>'+I(ready?'credit-card':'file-up')+'<span>'+(ready?label:'Подключить LUKOIL')+'</span>'+I('chevron-right',17)+'</button></div></div>'+
 kpis(ctx)+(afterHours(ctx)||moneyRing(ctx))+checks(ctx)+gpsFuel(ctx)+'<div class="db-split db-split-last"><section class="a-panel db-section"><div class="db-top"><h2>Расходы по машинам</h2>'+rowButton('allcars','Все машины')+'</div>'+ 
 (cars.length?sorted.slice(0,4).map(({car})=>overviewCar(ctx,car)).join(''):emptyCars(ctx))+
 '</section>'+receipts(ctx)+'</div>'+AtlasJourney.html(ctx)+'</div>'
}
function emptyCars(ctx){
 return '<div class="db-empty">'+I('car',32)+'<span>'+(ctx.data.gps_status==='loading'?'Запрашиваем автомобили…':'Нет подключённых машин')+'</span><button class="a-btn" data-route="settings">Источники</button></div>'
}
function compare(ctx){
 const earlier=previous(ctx),a=totals(ctx.tx),b=totals(earlier.tx),f=factors(a,b),diff=a.amount-b.amount;
 const signed=n=>(n>0?'+':'')+money(n);
 const modal=document.createElement('dialog');
 modal.className='db-modal a-panel';
 modal.innerHTML='<div class="db-top"><h2>Изменение покупок</h2><button aria-label="Закрыть" data-close>'+I('x',22)+'</button></div><div class="db-amount"><strong>'+signed(diff)+'</strong></div>'+
 [[ctx.from,ctx.to,a],[earlier.from,earlier.to,b]].map(([from,to,t])=>'<button class="db-recap" data-from="'+from+'" data-to="'+to+'"><span>'+range(from,to)+'<small>'+units(t.liters,'л',2)+' · '+units(t.price,'₼/л',2)+'</small></span><b>'+money(t.amount)+'</b></button>').join('')+
 (f?'<h3>Из чего сложилась разница</h3>'+[['Изменение объёма',f.volume],['Изменение средней цены и состава',f.price]].map(([title,n])=>'<div class="db-factor"><span>'+title+'</span><b>'+signed(n)+'</b><span class="db-bar"><i style="width:'+100*Math.abs(n)/(Math.abs(f.volume)+Math.abs(f.price)||1)+'%;background:'+(n<0?'var(--good)':'var(--accent)')+'"></i></span></div>').join('')+
 '<p>Объём: разница литров × прежняя цена. Цена: текущие литры × разница средних цен. Других строк в этой разбивке нет: учтены чеки с объёмом.</p>':'<p>Для разбивки нужны чеки с объёмом в обоих периодах. Не разложено: '+signed(diff)+'.</p>')+
 '<button class="a-btn primary" data-report>Сравнить машины</button>';
 document.body.append(modal);
 modal.onclick=e=>{const b=e.target.closest('button');if(!b)return;modal.close();if(b.hasAttribute('data-report'))ctx.go('reports');if(b.dataset.from)ctx.go('fuel',{from:b.dataset.from,to:b.dataset.to,period:'custom'})};
 modal.onclose=()=>modal.remove();modal.showModal()
}
function fleet(ctx){
 if(!ctx.current)return ctx.cars.length?'<div class="db-stack">'+scopeHtml(ctx)+'<div class="db-grid">'+ctx.cars.map(c=>overviewCar(ctx,c,true)).join('')+'</div>'+AtlasJourney.html(ctx)+'</div>':scopeHtml(ctx)+emptyCars(ctx);
 const c=ctx.current,s=shiftStats(ctx.shifts),d=ctx.crew.drivers.find(x=>!x.disabled&&x.vehicleId===c.id),t=sum(ctx,ctx.tx);
 const trail=ctx.crew.shifts.filter(x=>x.vehicleId===c.id).sort((a,b)=>Date.parse(a.start.at)-Date.parse(b.start.at));
 let gap=0,between=0;
 for(let i=1;i<trail.length;i++){
  const prev=trail[i-1].end,cur=trail[i].start;
  if(prev&&day(cur.at)>=ctx.from&&day(cur.at)<=ctx.to&&cur.km>=prev.km){gap+=cur.km-prev.km;between++}
 }
 const owned=confirmedCards(ctx).filter(card=>card.vehicle_plate&&plate(card.vehicle_plate)===plate(c.plate))||[];
 const quotas=owned.flatMap(card=>(card.limits||[]).filter(l=>validQuota(l)).map(l=>'•••• '+esc(card.suffix)+' · '+({dayLimit:'день',weekLimit:'неделя',monthLimit:'месяц'}[l.period]||'лимит')+(l.remaining<0?' · сверх лимита ':' · ')+units(Math.abs(l.remaining),l.unit==='AZN'?'₼':'л',2)));
 const ready=/^\d+$/.test(c.id);
 return '<div class="db-stack">'+scopeHtml(ctx)+'<div class="a-panel db-vehicle"><div class="db-stage">'+ctx.van(c,true)+'</div><div><button data-db="allcars" class="db-link">'+I('chevron-left',16)+' Все машины</button><h2>'+esc(c.model)+'</h2><div class="db-ident"><span class="db-tag">'+esc(c.plate)+'</span><span>'+esc(d?.name||'Водитель не назначен')+'</span></div><div class="db-controls">'+(ready?'<button class="a-btn primary" data-route="map">'+I('map')+' Карта</button>':'')+'<button class="a-btn" data-route="shifts">Смены и фото</button><button class="a-btn" data-route="fuel">Заправки</button><button class="a-btn" data-db="assign">'+(d?'Профиль водителя':'Назначить водителя')+'</button></div></div></div>'+
 kpis(ctx)+(afterHours(ctx)||moneyRing(ctx))+gpsFuel(ctx)+'<div class="db-split">'+fuelHero(ctx,ctx.dbMetric||'amount')+'<section class="a-panel db-section"><h2>Показания за период</h2>'+ 
 [['Покупки',money(t.amount)],['Пробег по одометру',units(s.km,'км')],['GPS · смен с данными '+s.gpsCount+' из '+s.count,units(s.gps,'км',1)],['Между сменами',between?units(gap,'км'):'—'],['В среднем за смену',s.count?units(s.km/s.count,'км',1):'—']].map(([k,v])=>'<button class="db-bottom" data-route="reports">'+k+'<b>'+v+'</b></button>').join('')+
 (quotas.length?'<button class="db-bottom" data-route="fuel">Квоты LUKOIL <b>'+quotas.join('<br>')+'</b></button>':'')+'</section></div>'+receipts(ctx)+AtlasJourney.html(ctx)+'</div>'
}
function mount(root,ctx){
 root.innerHTML=ctx.view==='overview'?overview(ctx):fleet(ctx);
 const unwire=AtlasFuel.wire(root,ctx),unpreview=bindAfterPreview(root);plot(ctx,root,ctx.dbMetric||'amount');
 if(ctx.view==='cars'&&ctx.params?.get('afterGps')==='1'&&ctx.dbGpsScope!==ctx.carId+'|'+ctx.from+'|'+ctx.to){
  const gps=root.querySelector('.aj-outside');
  if(gps){ctx.dbGpsScope=ctx.carId+'|'+ctx.from+'|'+ctx.to;window.requestAnimationFrame?.(()=>{const details=gps.querySelector('details');if(details)details.open=true;gps.scrollIntoView({block:'start'});gps.querySelector('summary,button')?.focus({preventScroll:true})});}
 }
 const click=e=>{
  const btn=e.target.closest('button,[data-after-chart]');if(!btn)return;
  if(btn.dataset.quickPeriod)return applyQuick(ctx,btn.dataset.quickPeriod);
  if(btn.hasAttribute?.('data-db-window-more')){
   ctx.dbRing.limit=(ctx.dbRing.limit||20)+20;const previous=btn.parentElement.querySelectorAll('[data-receipt]').length;
   btn.closest('.db-money-window').outerHTML=moneyRing(ctx);
   root.querySelectorAll('.db-window-results [data-receipt]')[previous]?.focus({preventScroll:true});return
  }
  if(btn.dataset.dbWindow==='out'&&ctx.data.binding_status!=='pending'&&openOutsideMap(ctx))return;
  if(btn.dataset.dbWindow){
   const scope=[ctx.view,ctx.carId,ctx.from,ctx.to].join('|'),selected=btn.dataset.dbWindow;
   ctx.dbRing={scope,bucket:ctx.dbRing?.scope===scope&&ctx.dbRing.bucket===selected?'':selected};
   const section=btn.closest('.db-money-window');section.outerHTML=moneyRing(ctx);
   root.querySelector('[data-db-window="'+selected+'"]')?.focus({preventScroll:true});return
  }
  if(btn.dataset.spendDay)return ctx.go('fuel',{from:btn.dataset.spendDay,to:btn.dataset.spendDay,period:'custom'});
  if(btn.hasAttribute?.('data-after-report'))return ctx.go('reports',{report:'gps'});
  if(btn.dataset.afterGps){
   const summary=window.AtlasJourney?.afterHoursSummary?.(ctx);
   const g=summary?.rows?.find(x=>String(x.id??x.vehicleId)===btn.dataset.afterGps);
   const route=g?.link;
   if(route)return ctx.go(route.view,route.params);
   if(ctx.view==='cars'&&ctx.carId===btn.dataset.afterGps){const el=root.querySelector('.aj-outside');if(el){const details=el.querySelector('details');if(details)details.open=true;el.scrollIntoView({block:'start'});el.querySelector('summary,button')?.focus({preventScroll:true});return;}}
   return ctx.go('cars',{car:btn.dataset.afterGps,afterGps:'1'});
  }
  if(btn.dataset.afterBucket||btn.hasAttribute?.('data-after-more')){
   if(btn.dataset.afterBucket==='out'&&ctx.crew?.role==='owner'){
    if(ctx.data.binding_status!=='pending')openOutsideMap(ctx,btn.dataset.afterCar);
    return;
   }
   const a=window.AtlasReports?.afterHoursFuel?.(ctx)?.assumption||ctx.scheduleScenario;
   const scope=[ctx.carId,ctx.from,ctx.to,a?.start,a?.end].join('|');
   const b=btn.dataset.afterBucket,c=btn.dataset.afterCar;
   if(b){ctx.dbAfter=ctx.dbAfter?.scope===scope&&ctx.dbAfter.bucket===b&&ctx.dbAfter.car===c?null:{scope,bucket:b,car:c};}
   else if(ctx.dbAfter){ctx.dbAfter.limit=(ctx.dbAfter.limit||10)+10;}
   patchAfterSection(btn.closest('.db-after'),afterHours(ctx),!!b&&e.detail>0,ctx);
   const same=Array.from(root.querySelectorAll('button[data-after-bucket]')).find(x=>x.dataset.afterBucket===b&&x.dataset.afterCar===c);
   if(same)same.focus({preventScroll:true});
   else root.querySelector('.db-after-detail [data-after-more], .db-after-detail [data-receipt]:last-of-type')?.focus({preventScroll:true});
   return;
  }
  if(btn.dataset.journey)return AtlasJourney.open(root,ctx,btn);
  const {db,metric,car,receipt}=btn.dataset;
  if(metric){
   ctx.dbMetric=metric;const el=root.querySelector('.db-main');el.outerHTML=fuelHero(ctx,metric);plot(ctx,root,metric);root.querySelector('[data-metric="'+metric+'"]')?.focus({preventScroll:true});return
  }
  if(car)return ctx.go('cars',{car});
  if(receipt)return ctx.go('fuel',{receipt});
  if(db==='new')ctx.go('shifts',{panel:'drivers',create:1});
  if(db==='show-fleet'&&ctx.carId)return ctx.go('overview',{car:''});
  if(db==='allcars')ctx.go('cars',{car:''});
  if(db==='checks')ctx.go('shifts',{panel:'checks'});
  if(db==='unlinked')ctx.go('fuel',{unassigned:1,car:''});
  if(db==='assign'){
   const d=ctx.crew.drivers.find(x=>!x.disabled&&x.vehicleId===ctx.carId);
   ctx.go('shifts',d?{panel:'drivers',driver:d.id}:{panel:'drivers',create:1})
  }
  if(db==='compare')compare(ctx);
  if(['cars','driver','fuel','shifts'].includes(db))ctx.go(db)
 };
 root.addEventListener('click',click);
 return ()=>{root.removeEventListener('click',click);unpreview();unwire?.();document.querySelector('.db-modal')?.remove()}
}
window.AtlasDash={mount,bindAfterPreview}
})();
