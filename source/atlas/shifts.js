;((host)=>{
'use strict';
const DAY=86400000;
const STATUS={open:'В работе',pending:'На сверке',approved:'Согласовано',check:'Проверить',explained:'Объяснено',violation:'Нарушение подтверждено',unknown:'Мало данных'};
const decisionHints={
 pending:'Сверьте пробег, оба снимка и время заправок. Пока решение не принято, смена остаётся на сверке.',
 approved:'Смена проверена. После согласования она останется в журнале смен.',
 check:'Смена останется на сверке. Напишите водителю, какие показания нужно уточнить.',
 explained:'Опишите причину расхождения. Смена останется в журнале с вашим пояснением.',
 violation:'Укажите основание в комментарии. Одного расхождения с GPS недостаточно для подтверждения нарушения.',
 unknown:'Смена останется на сверке. Укажите, каких данных пока не хватает.'
};
const dateKey=t=>new Date(+new Date(t)+14400000).toISOString().slice(0,10);
const dayFmt=new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Baku',day:'numeric',month:'short'});
const timeFmt=new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Baku',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const day=t=>dayFmt.format(new Date(t)),time=t=>timeFmt.format(new Date(t));
const stamp=t=>day(t)+' · '+time(t);
const period=s=>stamp(s.start.at)+' – '+(s.end?(dateKey(s.start.at)!==dateKey(s.end.at)?stamp(s.end.at):time(s.end.at)):'сейчас');
const f=(v,places=1)=>Number.isFinite(v)?v.toLocaleString('ru-RU',{maximumFractionDigits:places}):'—';
const money=v=>Number.isFinite(v)?v.toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})+' ₼':'—';
const km=v=>Number.isFinite(v)?f(v)+' км':'—';
const odo=s=>s.end?s.end.km-s.start.km:null;
const plateKey=v=>String(v||'').replace(/[-\s]/g,'').toUpperCase();
function between(s,rows){
 let prev;
 for(const p of rows){
  if((p.vehicleId!==s.vehicleId&&(!plateKey(s.plate)||plateKey(s.plate)!==plateKey(p.plate)))||p.id===s.id||!p.end)continue;
  const t=Date.parse(p.end.at);
  if(t<=Date.parse(s.start.at)&&(!prev||t>Date.parse(prev.end.at)))prev=p;
 }
 return prev?{id:prev.id,at:prev.end.at,km:s.start.km-prev.end.km}:null;
}
function spans(s){
 const a=Date.parse(s.start.at),b=Date.parse(s.end?.at);
 if(!Number.isFinite(b-a)||b<a||b-a>33*DAY)return [];
 const days=[];
 for(let t=Date.parse(dateKey(a)+'T00:00:00+04:00');t<=b;t+=DAY)days.push(dateKey(t));
 return days;
}
// Never extrapolate movement through time outside the registered shift or gaps.
function mileage(track,s){
 const start=Date.parse(s.start.at),end=Date.parse(s.end?.at);
 if(!Number.isFinite(end-start)||end<=start)return null;
 const points=new Map();
 for(const p of track){
  const t=Date.parse(p?.recorded_at);
  if(t>=start&&t<=end)points.set(t,p);
 }
 let metres=0,covered=0,prev;
 const rad=Math.PI/180;
 for(const [t,p] of [...points].sort((a,b)=>a[0]-b[0])){
  const {latitude:lat,longitude:lon,speed_kmh:speed}=p;
  if(!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>90||Math.abs(lon)>180||(!lat&&!lon)){prev=null;continue}
  const a=prev;prev={t,lat,lon,speed};
  if(!a||p.gap_before||t-a.t>300000)continue;
  const dt=t-a.t,h=Math.sin((lat-a.lat)*rad/2)**2+Math.cos(a.lat*rad)*Math.cos(lat*rad)*Math.sin((lon-a.lon)*rad/2)**2;
  const d=12742017.6*Math.asin(Math.sqrt(Math.min(1,h)));
  if(d>220*dt/3600+12)continue;
  const both=[speed,a.speed].every(v=>Number.isFinite(v)&&v>=0&&v<=220);
  if(both&&speed<=2&&a.speed<=2){if(d>35)continue}
  else if((both&&(speed>2&&a.speed>2||d>=10))||(!both&&d>=50&&d*3600/dt>=3))metres+=d;
  else continue;
  covered+=dt;
 }
 return covered?{gpsKm:Math.round(metres/10)/100,gpsCoverage:Math.floor(1000*covered/(end-start))/10}:null;
}
async function requestMileage(s,signal,read=fetch){
 if(!s?.end||!/^\d{1,15}$/.test(s.vehicleId))throw Error('Для сверки привяжите трекер GPS.');
 const points=[];
 for(const date of spans(s)){
  const r=await read('/api/day?vehicle='+encodeURIComponent(s.vehicleId)+'&date='+date,{signal,headers:{'x-fleet-view':'1'},cache:'no-store'});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||String(d.vehicle_id)!==String(s.vehicleId)||d.date!==date||!Array.isArray(d.track)){
   if(['BUSY','GPS_RATE'].includes(d.error))throw Error('GPS занят. Повторите сверку позже.');
   throw Error('Нет доступа к треку за '+day(date)+'.');
  }
  points.push(...d.track);
 }
 const estimate=mileage(points,s);
 if(!estimate)throw Error('Недостаточно точек GPS за смену.');
 return estimate;
}
function readings(s){
 const o=odo(s),g=s.gpsKm,c=s.gpsCoverage;
 return {odo:o,gps:g,coverage:c,...host.AtlasMetrics.grade(o,g,c)};
}
function receipts(s,rows,now=Date.now()){
 const from=Date.parse(s.start.at),to=s.end?Date.parse(s.end.at):now+1;
 return rows.filter(r=>s.vehicleId&&r.vehicleId===s.vehicleId&&Date.parse(r.occurred_at)>=from&&Date.parse(r.occurred_at)<to);
}
function outsideShifts(rows,now=Date.now()){
 const index=new Map();
 for(const s of rows){
  if(!index.has(s.vehicleId))index.set(s.vehicleId,[]);
  index.get(s.vehicleId).push([Date.parse(s.start.at),s.end?Date.parse(s.end.at):now+1]);
 }
 for(const periods of index.values())periods.sort((a,b)=>a[0]-b[0]);
 return tx=>{
  const periods=tx.vehicleId&&index.get(tx.vehicleId),t=Date.parse(tx.occurred_at);
  if(!periods?.length||t<periods[0][0]||t>now)return false;
  let left=0,right=periods.length;
  while(left<right){const mid=Math.floor((left+right)/2);if(periods[mid][0]<=t)left=mid+1;else right=mid}
  return left>0&&periods[left-1][1]<=t;
 };
}
function notesFor(s,all,tx){
 const notes=[],gap=between(s,all);
 if(gap?.km<0)notes.push('Одометр ниже последнего показания. Проверьте фото обеих смен.');
 if(!s.start.photo||s.end&&!s.end.photo)notes.push('Не хватает фото одометра.');
 if(!s.end)return notes;
 const r=readings(s);
 if(r.coverage<90&&Number.isFinite(r.coverage))notes.push('Трек покрывает меньше 90% времени. Перед решением проверьте пропуски на карте.');
 else if(r.gps===0&&r.odo>0)notes.push('На одометре есть пробег, а GPS не зафиксировал движения. Проверьте связь с трекером.');
 else if(r.level!=='normal'&&r.pct!=null)notes.push('Разница пробега больше 3%. Сопоставьте показания на фото с маршрутом.');
 if(tx.some(t=>Date.parse(s.end.at)-Date.parse(t.occurred_at)<=1800000))
  notes.push('За последние 30 минут смены есть заправка. Сверьте чек и время закрытия.');
 return notes;
}
// One provider day request at a time. Persist aggregate metrics only.
const progress=new Map(), listeners=new Set();
let work=Promise.resolve();
function announce(id,state){
 progress.set(id,{...state,at:Date.now()});
 if(progress.size>100)progress.delete(progress.keys().next().value);
 for(const fn of listeners)fn(id);
}
function sync(ctx,forceId){
 if(ctx.crew?.role!=='owner')return Promise.resolve(0);
 const jobs=(forceId?ctx.crew.shifts:ctx.shifts||[]).filter(s=>s.end&&
  (forceId?s.id===forceId:!Number.isFinite(s.gpsKm)&&/^\d{1,15}$/.test(s.vehicleId))&&
  !progress.get(s.id)?.busy&&(forceId||!progress.has(s.id)||Date.now()-progress.get(s.id).at>300000))
  .sort((a,b)=>Date.parse(b.end.at)-Date.parse(a.end.at)).slice(0,5);
 for(const s of jobs)announce(s.id,{busy:true});
 work=work.catch(()=>0).then(async()=>{
  let count=0;
  for(const s of jobs){
   if(ctx.crew.role!=='owner'||!forceId&&host.document?.hidden){announce(s.id,{});progress.delete(s.id);continue}
   try{
    const est=await requestMileage(s,AbortSignal.timeout(100000));
    if(est.gpsKm!==s.gpsKm||est.gpsCoverage!==s.gpsCoverage){await ctx.post({action:'gps',id:s.id,...est});count++}
    announce(s.id,{ok:true});
   }catch(e){announce(s.id,{message:e.name==='TimeoutError'?'GPS не успел ответить.':e.message||'Нет ответа трекера.'})}
  }
  return count;
 });
 return work;
}
const esc=v=>String(v??'').replace(/[<>"'&]/g,c=>({'<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;','&':'&amp;'})[c]);
const opt=(id,label,picked)=>'<option value="'+esc(id)+'"'+(picked?' selected':'')+'>'+esc(label)+'</option>';
const btn=(job,label,value='',type='')=>'<button type="button" class="a-btn '+type+'" data-sact="'+job+'" data-value="'+esc(value)+'">'+label+'</button>';
const pick=(label,name,options)=>'<select class="a-field" aria-label="'+label+'" name="'+name+'">'+options+'</select>';
const badge=s=>host.AtlasMetrics.photoMatch(s)?'<span class="sw-tag" data-state="approved">Пробег совпал</span>':'<span class="sw-tag" data-state="'+esc(s.status)+'">'+esc(STATUS[s.status]||'—')+'</span>';
const input=(label,name,value,attrs='')=>'<label class="sw-field"><span>'+label+'</span><input class="a-field" name="'+name+'" value="'+esc(value)+'" '+attrs+'></label>';
const sum=tx=>money(tx.reduce((n,t)=>n+Math.round(t.amount_azn*100),0)/100);
const needsCheck=s=>['pending','check','unknown','violation'].includes(s.status);
function matchedWithoutAlert(s,ctx){
 return host.AtlasMetrics.photoMatch(s)&&!notesFor(s,ctx.crew.shifts,receipts(s,ctx.allTx)).length;
}
function liveQuota(ctx,car,driver){
 const plate=plateKey(car?.plate);
 if(!plate)return '';
 const {cards=[],synced_at,fuel_status,fuel_error,saved_source}=ctx.data;
 const period={dayLimit:'На день',weekLimit:'На неделю',monthLimit:'На месяц'};
 const trusted=fuel_status!=='imported'&&(!saved_source||['pc','auto'].includes(saved_source))&&Number.isFinite(Date.parse(synced_at));
 const matches=trusted&&Array.isArray(cards)?cards.filter(c=>plateKey(c?.vehicle_plate)===plate):[];
 const limits=[];
 if(matches.length===1&&Array.isArray(matches[0].limits)){
  const card=matches[0];
  for(const name of Object.keys(period)){
   const rows=card.limits.filter(q=>q?.period===name);
   if(rows.length!==1)continue;
   const {limit_value:limit,remaining,unit,spent}=rows[0];
   if(!Number.isFinite(limit)||limit<=0||!Number.isFinite(remaining)||remaining>limit||!['AZN','л'].includes(unit))continue;
   if(spent!=null&&(!Number.isFinite(spent)||spent<0||Math.abs(limit-spent-remaining)>.0001))continue;
   limits.push({...rows[0],limit,suffix:card.suffix});
  }
 }
 const q=driver?.quota;
 let at=synced_at,mode=saved_source||fuel_status==='stale'||fuel_error?'Сохранённый отчёт':'По отчёту';
 if(!trusted&&driver?.vehicleId===car.id&&plateKey(driver.plate)===plate&&q?.source==='LUKOIL'&&q.limit>0&&Number.isFinite(q.remaining)){
  limits.push(q);at=q.at;mode=q.saved?'Сохранённый отчёт':'По отчёту';
 }
 if(!limits.length)return '<p>Для этого автомобиля нет данных о лимите LUKOIL.</p>';
 return `<section class="sw-quota"><div class="sw-head"><strong>Лимиты LUKOIL</strong><small>${mode}${Number.isFinite(Date.parse(at))?' · '+stamp(at):''}</small></div>
 ${limits.map(q=>`<div><p>${[period[q.period]||'Период карты',q.suffix?'•• '+q.suffix:'',q.fuel_type].filter(Boolean).map(esc).join(' · ')}</p>
 <strong>${q.remaining<0?'Сверх лимита':'Осталось'} ${f(Math.abs(q.remaining),2)} ${q.remaining<0?'при лимите':'из'} ${f(q.limit,2)} ${q.unit==='AZN'?'₼':esc(q.unit)}</strong></div>`).join('')}</section>`;
}
function carPool(ctx,d){
 const pool=ctx.cars.slice();
 if(d&&!pool.some(v=>v.id===d.vehicleId))pool.unshift({id:d.vehicleId,model:d.model,plate:d.plate});
 return pool;
}
const carOptions=(pool,car)=>pool.map(v=>opt(v.id,v.plate+' · '+v.model,v.id===car?.id)).join('')+opt('','Добавить вручную',!car);
function profileForm(ctx,d){
 const pool=carPool(ctx,d);
 const car=pool.find(v=>v.id===(d?.vehicleId||ctx.carId))||pool[0];
 const live=ctx.crew.shifts.find(s=>!s.end&&s.driverId===d?.id);
 const provider=liveQuota(ctx,car,d);
 return `<form data-sform="driver" class="sw-stack">
 <header class="sw-head"><h2>${d?'Профиль водителя':'Новый водитель'}</h2>${d?btn('launch','Кабинет водителя',d.id):''}</header>
 <div class="sw-pair">
 ${input('Имя и фамилия','name',d?.name,'required maxlength="90" autocomplete="off" placeholder="Как в путевом листе"')}
 ${input(ctx.crew.passwordLogin?'Контактная почта · по желанию':'Почта для входа · по желанию','email',d?.email,'type="email" maxlength="254" autocomplete="off" placeholder="driver@company.az"')}
 </div>
 <p>${ctx.crew.passwordLogin?(d?.plateAccount?'Водитель входит по госномеру и паролю. При смене автомобиля доступ по прежнему номеру будет закрыт.':'Для этого профиля нет активного входа по номеру. Контактная почта не даёт доступ к сменам.'):'Укажите адрес аккаунта ChatGPT водителя. Доступ к закрытому сайту выдаётся отдельно. Без адреса кабинет доступен только владельцу.'}</p>
 <label class="sw-field"><span>Автомобиль</span>${pick('Автомобиль','vehicleId',carOptions(pool,car))}</label>
 <div class="sw-pair" data-manual ${car?'hidden':''}>
 ${input('Госномер','plate','','maxlength="32" placeholder="Номер автомобиля"')}
 ${input('Модель','model','','maxlength="90" placeholder="Марка и модель"')}
 </div>
 <p>${live?'Сначала закройте смену, затем смените автомобиль.':'Для сверки пробега выберите автомобиль из GPS. Привязка действует со следующей смены.'}</p>
 <div data-quota>${provider}</div>
 <div class="sw-pair">
 ${input('Цель: точки за смену','pointGoal',d?.routeGoals?.points,'type="number" min="1" max="100" step="1" placeholder="Не задано"')}
 ${input('Цель: клиенты за смену','clientGoal',d?.routeGoals?.clients,'type="number" min="1" max="100" step="1" placeholder="Не задано"')}
 </div>
 <p>Цели работы применяются со следующей смены. Это не топливные лимиты LUKOIL.</p>
 ${d?'<label class="sw-toggle"><input type="checkbox" name="disabled" '+(d.disabled?'checked':'')+'> Отключить доступ водителя</label>':''}
 <p role="alert"></p><footer class="sw-foot"><button class="a-btn primary" type="submit">${d?'Сохранить профиль':'Добавить водителя'}</button>${d?'':btn('cancel','Отмена')}</footer>
 </form>`;
}
function driverInput(form,ctx,d){
 const values=new FormData(form), val=k=>String(values.get(k)??'').trim();
 const car=carPool(ctx,d).find(c=>c.id===val('vehicleId'));
 const plate=car?.plate||val('plate'),model=car?.model||val('model');
 if(!plate||!model)throw Error('Укажите номер и модель автомобиля.');
 const known=ctx.cars.find(v=>plateKey(plate)&&plateKey(v.plate)===plateKey(plate));
 const vehicleId=car?.id||known?.id||'manual-'+(/^[A-Z0-9]+$/.test(plateKey(plate))?plateKey(plate):crypto.randomUUID());
 const goal=k=>{const v=val(k);if(!v)return null;const n=Number(v);if(!Number.isSafeInteger(n)||n<1||n>100)throw Error('Введите цель от 1 до 100.');return n};
 return {action:'driver',id:d?.id,name:val('name'),email:val('email'),vehicleId,plate,model,disabled:values.has('disabled'),
   ...(values.has('pointGoal')||values.has('clientGoal')?{routeGoals:{points:goal('pointGoal'),clients:goal('clientGoal')}}:{})};
}
function photo(p,caption){
 return `<section class="sw-photo"><div class="sw-head"><strong>${caption}</strong><span>${p?time(p.at):'—'}</span></div>
 ${p?.photo?`<button type="button" disabled data-sact="zoom" data-photo="${esc(p.photo)}" aria-label="Увеличить фото · ${caption}"><span>Загружаем фото…</span></button>`:
 '<div class="sw-nophoto">'+(p?'Нет фото':'Смена открыта')+'</div>'}
 <div class="sw-km">${km(p?.km)}</div>
 ${p?.scan?'<p>С фото · '+km(p.scan.km)+(p.km!==p.scan.km?' · исправлено':p.scan.automatic?' · авто':' · проверено')+'</p>':''}
 ${p?.fuel!=null?'<p>Указатель топлива · '+f(p.fuel)+'%</p>':''}
 ${p?.receivedAt&&Math.abs(Date.parse(p.receivedAt)-Date.parse(p.at))>300000?'<p>Получено '+stamp(p.receivedAt)+'</p>':''}</section>`;
}
// Leave exact boundary decisions to AtlasMetrics. Never round a value just over a threshold down to the threshold.
function deviation(pct){
 if(!Number.isFinite(pct))return '—';
 for(const edge of [0,3,5,7]){
  if(pct>edge&&pct-edge<0.005)return edge?'&gt;'+edge+'%':'&lt;0,01%';
 }
 return f(pct,2)+'%';
}
function gradeScale(r){
 const levels=[['normal','Норма','≤ 3%'],['attention','Внимание','> 3–5%'],['high','Высокое','> 5–7%'],['critical','Критично','> 7%']];
 return `<ol class="sw-scale" aria-label="Шкала расхождения с GPS">${levels.map(([level,label,range])=>
  `<li data-grade="${level}" ${r?.level===level&&r.pct!=null?'aria-current="true"':''}><i></i><b>${label}</b><span>${esc(range)}</span></li>`).join('')}</ol>`;
}
function comparison(s,ctx){
 const r=readings(s),{odo,gps,coverage,delta,pct,level,label}=r,state=progress.get(s.id);
 const linked=/^\d{1,15}$/.test(s.vehicleId),has=Number.isFinite(gps),hasCoverage=Number.isFinite(coverage);
 const bars=[['Одометр',odo],['Трек GPS',gps]].map(([name,v])=>
 `<div class="sw-bar"><span>${name}</span><div><i style="width:${100*(v||0)/(Math.max(odo||0,gps||0)||1)}%"></i></div><b>${Number.isFinite(v)?f(v,2)+' км':'—'}</b></div>`).join('');
 const info=!has?(linked?(state?.busy?'Получаем точки GPS за смену.':'Для расчёта нужен трек за время смены.'):'У этой смены нет привязанного трекера.'):
  !hasCoverage||coverage<90?'Недостаточно данных для оценки. Нужно покрытие GPS от 90% времени смены.':
  gps===0?(odo?'GPS показывает 0 км. Для расчёта процента нужен ненулевой пробег GPS.':'Оба источника показывают 0 км. Движения за смену не зафиксировано.'):
  delta===0?'Пробег на одометре совпадает с треком GPS.':
  'По одометру на '+f(Math.abs(delta),2)+' км '+(delta>0?'больше':'меньше')+', чем по GPS.';
 return `<div class="sw-head"><h3>Сверка пробега</h3>
 ${has?`<span class="sw-grade" data-grade="${level}">${pct!=null?'<b>'+deviation(pct)+'</b>':''}${esc(label)}</span>`:''}</div>
 ${bars}
 <p class="sw-result">${info}</p>
 ${has?gradeScale(r):''}
 ${hasCoverage?`<div class="sw-head sw-coverage"><span>Покрытие GPS · <strong>${f(coverage)}%</strong></span>${s.gpsAt?'<small>Сверено '+stamp(s.gpsAt)+'</small>':''}</div>
 ${coverage>=90&&coverage<100?'<p>Часть времени без связи. Перед решением проверьте маршрут и фото.</p>':''}`:''}
 <details class="sw-fold" data-method><summary>Как сравниваем пробег</summary>
 <p>По фото одометра вычитаем начальное показание из конечного. Для GPS суммируем участки трека только внутри смены. Разрывы дольше 5 минут пропускаем.</p>
 <p>Расхождение — модуль разницы пробегов, делённый на пробег GPS и умноженный на 100%.</p>
 ${pct!=null?`<p class="sw-formula">|${f(odo)} − ${f(gps,2)}| ÷ ${f(gps,2)} × 100% ≈ ${deviation(pct)}</p>`:''}
 <p>GPS иногда пропускает повороты, а одометр округляет километры. Разница свыше 3% требует проверки. Решение принимает владелец.</p>
 ${!has?gradeScale():''}</details>
 <div class="sw-foot">
 ${linked?`<button type="button" data-sact="sync" class="a-btn" ${state?.busy?'disabled':''}>${ctx.icon('refresh-cw',16)} ${state?.busy?'Сверяем…':has?'Обновить GPS':'Сверить GPS'}</button>`:btn('edit','Настроить GPS для новых смен',s.driverId)}
 <p role="status">${esc(state?.message||'')}</p></div>`;
}
function audit(list=[]){
 const actions={start:'Начало смены',end:'Закрытие смены',review:'Решение владельца',correct:'Исправление одометра',gps:'Сверка GPS'};
 return `<details class="sw-fold" data-audit><summary>Журнал изменений · ${list.length}</summary>${list.slice().reverse().map(h=>{
 const prev=h.previous||{},type=h.action,lines=[];
 const change=(label,key)=>{if(h[key]!=null&&h[key]!==prev[key])lines.push(label+' · '+(prev[key]!=null?km(prev[key])+' → ':'')+km(h[key]))};
 if(['start','correct'].includes(type))change('Начало','startKm');
 if(['end','correct'].includes(type))change('Конец','endKm');
 if(type==='gps'&&h.gpsKm!=null){
  const summary=v=>f(v.gpsKm,2)+' км · покрытие '+f(v.gpsCoverage)+'%';
  lines.push((prev.gpsKm!=null?summary(prev)+' → ':'')+summary(h));
  if(h.startKm!=null&&h.endKm!=null){
   const result=host.AtlasMetrics.grade(h.endKm-h.startKm,h.gpsKm,h.gpsCoverage);
   lines.push('Одометр '+km(h.endKm-h.startKm)+' · '+esc(result.label)+(result.pct!=null?' · '+deviation(result.pct):''));
  }
 }
 if(h.status&&(prev.status!==h.status||type==='review'))lines.push((prev.status&&prev.status!==h.status?esc(STATUS[prev.status])+' → ':'')+esc(STATUS[h.status]));
 if(h.note&&type!=='gps')lines.push(esc(h.note));
 if(type==='review'&&prev.note&&!h.note)lines.push('Комментарий удалён');
 return `<article><div class="sw-head"><strong>${esc(actions[type]||'Обновление')}</strong><small>${stamp(h.at)} · ${type==='gps'?'Система':h.role==='driver'?'Водитель':'Владелец'}</small></div>
 ${lines.map(v=>'<p>'+v+'</p>').join('')}</article>`;
 }).join('')||'<p>Записей пока нет.</p>'}</details>`;
}
function receiptList(tx,ctx,s){
 return tx.map(t=>{
  const late=s?.end&&Date.parse(s.end.at)-Date.parse(t.occurred_at)<=1800000;
  const plate=!s&&(t.vehicle_plate||ctx.cars.find(c=>c.id===t.vehicleId)?.plate);
  return `<button type="button" data-sact="receipt" data-value="${esc(t.id)}" class="sw-row sw-tx">
  <span><strong>${esc(t.station||'Заправка')}</strong><small>${plate?esc(plate)+' · ':''}${stamp(t.occurred_at)} · ${f(t.liters,2)} л</small>${late?'<small class="sw-late">В последние 30 минут смены</small>':''}</span><b>${money(t.amount_azn)}</b></button>`;
 }).join('');
}
function purchaseBody(tx,ctx,s){
 const {fuel_status,fuel_error,synced_at,refuels}=ctx.data;
 const stale=fuel_status==='stale'||fuel_error;
 const source=stale?'Сохранённый отчёт':fuel_status==='imported'?'Импорт':'LUKOIL';
 const total=tx.reduce((n,t)=>n+t.liters,0);
 return `<div class="sw-head"><h3>Заправки за смену</h3>${tx.length?'<strong>'+f(total,2)+' л · '+sum(tx)+'</strong>':''}</div>
 ${Number.isFinite(Date.parse(synced_at))?'<p>'+source+' · '+stamp(synced_at)+'</p>':''}
 ${tx.length?receiptList(tx,ctx,s):'<p>'+(Array.isArray(refuels)?'В доступном отчёте нет покупок по машине за этот интервал.':'Подключите LUKOIL или добавьте отчёт в разделе топлива.')+'</p>'}
 ${tx.length?'<p>Суммы покупок LUKOIL. Купленные литры могут отличаться от расхода за смену.</p>':''}`;
}
function viewShift(s,ctx){
 const driver=ctx.crew.drivers.find(d=>d.id===s.driverId);
 const car=ctx.cars.find(v=>v.id===s.vehicleId)||{model:s.model||driver?.model,plate:s.plate||driver?.plate,id:s.vehicleId};
 const tx=receipts(s,ctx.allTx),alerts=notesFor(s,ctx.crew.shifts,tx),gap=between(s,ctx.crew.shifts);
 const attrs='type="number" step="1" min="0" max="9999999" required inputmode="numeric"';
 const mins=s.end?Math.round((Date.parse(s.end.at)-Date.parse(s.start.at))/60000):0;
 return `<article class="a-panel sw-card sw-stack">
 <div class="sw-head sw-hero"><div class="sw-intro"><div>${ctx.van(car)}</div><div><h2>${esc(s.plate||car.plate)}</h2><p>${esc(car.model)}</p></div></div>
 <div class="sw-person"><strong>${esc(s.driverName||driver?.name)}</strong><p>${period(s)}</p></div></div>
 <div class="sw-head"><div class="sw-foot">${badge(s)}<p>${s.end?Math.floor(mins/60)+' ч '+mins%60+' мин':'Время Баку'}</p></div>
 ${s.end?(/^\d{1,15}$/.test(s.vehicleId)?btn('map',ctx.icon('map',17)+' Маршрут смены',s.id):''):btn('launch','Закрыть в кабинете',s.driverId,'primary')}</div>
 <div class="sw-pair">${photo(s.start,'Начало')}${photo(s.end,'Конец')}</div>
 ${s.start.note?'<div class="sw-gap sw-note"><strong>Пояснение при открытии</strong><p>'+esc(s.start.note)+'</p></div>':''}
 ${s.end?'<section class="sw-compare" data-compare>'+comparison(s,ctx)+'</section>':''}
 ${gap?`<div class="sw-head sw-gap"><div><strong>Между сменами · ${km(gap.km)}</strong>
 <p>${km(s.start.km-gap.km)} на ${stamp(gap.at)} → ${km(s.start.km)} при открытии. ${gap.km<0?'Проверьте показания.':'В рабочий пробег не входит.'}</p></div>${btn('previous','Прошлая смена',gap.id)}</div>`:''}
 <details class="sw-fold">
 <summary>Исправить показания</summary><form class="sw-stack" data-sform="correct">
 <div class="sw-pair">${input('Начало, км','startKm',s.start.km,attrs)}${s.end?input('Конец, км','endKm',s.end.km,attrs):''}</div>
 ${input('Причина изменения','note','','maxlength="1000" required')}
 <p>Исходные значения сохранятся в журнале. Закрытая смена вернётся на сверку.</p>
 <p role="alert"></p><footer class="sw-foot"><button type="submit" class="a-btn primary">Сохранить показания</button></footer>
 </form></details>
 <section class="sw-purchases">${purchaseBody(tx,ctx,s)}</section>
 <div data-notes ${alerts.length?'':'hidden'} class="sw-notes">${alerts.map(n=>'<p>'+esc(n)+'</p>').join('')}</div>
 ${s.end?`<form class="sw-stack sw-review" data-sform="review">
 <div class="sw-head"><h3>Решение владельца</h3>${pick('Статус проверки','status',Object.entries(STATUS).filter(([id])=>id!=='open').map(([id,label])=>opt(id,label,s.status===id)).join(''))}</div>
 <p data-decision role="status">${esc(decisionHints[s.status])}</p>
 <textarea class="a-field" name="note" ${s.status==='violation'?'required':''} rows="2" maxlength="1000" aria-label="Комментарий" placeholder="Комментарий виден водителю">${esc(s.note)}</textarea>
 <p role="alert"></p><footer class="sw-foot"><button type="submit" class="a-btn primary">Сохранить решение</button>${/^\d{1,15}$/.test(s.vehicleId)?btn('edit','Профиль водителя',s.driverId):''}</footer></form>`:''}
 ${audit(s.history)}</article>`;
}
// Calculated windows live in a separate server ledger. Never pass them to
// grade(), photo(), sync() or the list of driver-confirmed/start-stop shifts.
function calculationRows(ctx){
 const ledger=Array.isArray(ctx.crew?.calculatedShifts)?ctx.crew.calculatedShifts:ctx.data?.calculatedShifts;
 if(!Array.isArray(ledger))return [];
 const selected=String(ctx.carId||''),unique=new Map();
 for(const w of ledger){
  if(!w||w.inferred!==true||!w.vehicleId||typeof w.id!=='string'||!w.id||w.source!=='gps_daily'||!/^\d{4}-\d{2}-\d{2}$/.test(w.day)||!Number.isFinite(Date.parse(w.day))||new Date(w.day).toISOString().slice(0,10)!==w.day||
   ![w.plannedStart,w.plannedEnd].every(t=>/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t))||
   (w.timezone&&w.timezone!=='Asia/Baku')||(ctx.from&&w.day<ctx.from)||(ctx.to&&w.day>ctx.to)||
   (selected&&String(w.vehicleId)!==selected))continue;
  unique.set(String(w.vehicleId)+'/'+w.day,w);
 }
 return [...unique.values()].sort((a,b)=>b.day.localeCompare(a.day)||String(a.vehicleId).localeCompare(String(b.vehicleId)));
}

// Vehicle telemetry is not evidence that this driver was behind the wheel.
function driverVehicleLink(ctx,driverId){
 if(!driverId||ctx.crew?.role!=='owner')return null;
 const drivers=(ctx.crew.drivers||[]).filter(d=>d.id===driverId);
 if(drivers.length!==1)return null;
 const driver=drivers[0],explicit=String(driver.vehicleId||'');
 const ledger=Array.isArray(ctx.crew.calculatedShifts)?ctx.crew.calculatedShifts:ctx.data?.calculatedShifts;
 const ids=new Set((Array.isArray(ledger)?ledger:[]).filter(w=>w?.inferred===true&&w.source==='gps_daily'&&w.vehicleId).map(w=>String(w.vehicleId)));
 const cars=ctx.cars||[],registry=new Set(cars.filter(c=>c?.raw?.id!=null&&String(c.raw.id)===String(c.id)).map(c=>String(c.id)));
 const normalized=value=>{const p=plateKey(value);return /^[A-Z0-9]{3,32}$/.test(p)&&/[0-9]/.test(p)?p:''};
 const p=normalized(driver.plate);
 // A plate fallback must come from the GPS registry, not a synthetic car
 // row hydrated from this very driver's profile. Persisted day IDs can
 // confirm an explicit assignment even while the live registry is offline.
 const byPlate=new Set(p?cars.filter(c=>registry.has(String(c.id))&&normalized(c.raw?.plate_number||c.plate)===p).map(c=>String(c.id)):[]);
 if(byPlate.size>1)return null;
 const hit=[...byPlate][0];
 if(explicit&&(ids.has(explicit)||registry.has(explicit))){
  if(hit&&hit!==explicit)return null;
  const exact=cars.filter(c=>registry.has(String(c.id))&&String(c.id)===explicit);
  if(exact.length>1)return null;
  const number=exact.length?normalized(exact[0].raw?.plate_number||exact[0].plate):'';
  return p&&number&&p!==number?null:explicit;
 }
 return hit||null;
}
const countForm=new Intl.PluralRules('ru-RU');
const carCount=n=>n+' '+({one:'машина',few:'машины',many:'машин'}[countForm.select(n)]||'машины');
const journalDate=new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Baku',day:'numeric',month:'long',year:'numeric'});
const dateCaption=d=>journalDate.format(new Date(d+'T12:00:00+04:00'));
const duration=n=>!Number.isFinite(n)?'—':n>0&&n<60?'менее 1 мин':(n>=3600?Math.floor(n/3600)+' ч ':'')+Math.floor(n%3600/60)+' мин';
const listArray=a=>Array.isArray(a)?a:[];
const metric=n=>Number.isFinite(n)&&n>=0;
function vehicleFor(ctx,id,fallback){
 return ctx.cars.find(v=>String(v.id)===String(id))||{id,model:fallback?.model,plate:fallback?.plate};
}
function dayEvidence(w,ctx){
 const read=host.AtlasJourney?.dayEvidence,e=read?.(ctx,w);
 const toDate=v=>typeof v==='string'&&/T.*(?:Z|[+-]\d\d:?\d\d)$/i.test(v)?Date.parse(v):Number.isFinite(v)?v:NaN;
 const trips=listArray(e?.episodes).map(t=>({a:toDate(t.from),b:toDate(t.to),km:t.km,routeAllowed:t.routeAllowed!==false})).filter(t=>t.a<t.b&&metric(t.km));
 return {km:metric(e?.dailyKm)?e.dailyKm:!read&&metric(w.observedDayKm)?w.observedDayKm:null,
  engine:metric(e?.engineSeconds)?e.engineSeconds:null,idle:metric(e?.idleSeconds)?e.idleSeconds:null,trips,
  inProgress:e?.inProgress===true||(!e&&ctx.today===w.day),receiptRows:listArray(e?.receiptRows),receiptAmount:e?.receiptAmount,receiptLiters:e?.receiptLiters,completeFuel:e?.completeFuel===true};
}
const focusByContext=new WeakMap();
// A shift click changes only the preview. Remember the first visible card and
// its pixel offset, so a remount (including a new day inserted above it) does
// not move the list. Keep this in memory; a new set of filters gets a new list.
function listPosition(list){
 if(!list||!Number.isFinite(list.scrollTop))return null;
 const top=list.getBoundingClientRect?.().top;
 const anchor=Number.isFinite(top)&&Array.from(list.querySelectorAll?.('.sw-entry-card')||[])
  .find(el=>el.getBoundingClientRect().bottom>top+1);
 return {scroll:list.scrollTop,kind:anchor?.dataset.sact,id:anchor?.dataset.value,
  offset:anchor?anchor.getBoundingClientRect().top-top:null};
}
function restoreList(list,p){
 if(!list||!p)return false;
 list.scrollTop=p.scroll;
 if(p.id&&Number.isFinite(p.offset)){
  const a=Array.from(list.querySelectorAll?.('.sw-entry-card')||[])
   .find(x=>x.dataset.sact===p.kind&&x.dataset.value===p.id);
  if(a)list.scrollTop+=a.getBoundingClientRect().top-list.getBoundingClientRect().top-p.offset;
 }
 return true;
}
function revealIfOutside(list,row){
 if(!list||!row?.getBoundingClientRect||!list.getBoundingClientRect)return;
 const box=list.getBoundingClientRect(),r=row.getBoundingClientRect();
 if(r.top<box.top)list.scrollTop+=r.top-box.top;
 else if(r.bottom>box.bottom)list.scrollTop+=r.bottom-box.bottom;
}

const dayBadge='<span class="sw-tag" data-state="gps">По GPS</span>';
function viewDay(w,ctx){
 const car=vehicleFor(ctx,w.vehicleId,w),{km:dailyKm,engine,idle,trips,inProgress,receiptRows,receiptAmount,receiptLiters,completeFuel}=dayEvidence(w,ctx);
 const source={confirmed:'Утверждённый график',owner_retrospective:'График владельца для прошлых дат',calculated:'График по умолчанию'}[w.scheduleSource]||'Рабочий график';
 const figures=[['Пробег GPS',km(dailyKm)],['Моточасы',duration(engine)],['Холостой ход',duration(idle)]];
 const tripList=trips.length?`<div class="sw-day-trips">${trips.map((t,i)=>`<div class="sw-day-trip"><span>${time(t.a)}–${(dateKey(t.a)===dateKey(t.b)?time(t.b):'24:00')}</span><strong>${km(t.km)}</strong>${t.routeAllowed?btn('trip-day','На карте',i):''}</div>`).join('')}</div>`:
  '<p>Подтверждённых интервалов в доступной сводке нет. Суточная сводка не содержит координат. История на карте проверяется отдельно.</p>';
 const receiptButton=r=>`<button type="button" data-sact="receipt" data-value="${esc(r.id)}" class="sw-row sw-tx"><span><strong>${esc(r.station||'Заправка')}</strong><small>${Number.isFinite(Date.parse(r.occurredAt))?time(r.occurredAt)+' · ':''}${f(r.liters,2)} л</small></span><b>${money(r.amount)}</b></button>`;
 const receiptHTML=receiptRows.slice(0,6).map(receiptButton).join('')+(receiptRows.length>6?
  `<details class="sw-fold" data-day-receipts><summary>Остальные чеки · ${receiptRows.length-6}</summary>${receiptRows.slice(6).map(receiptButton).join('')}</details>`:'');
 return `<article class="a-panel sw-card sw-stack sw-preview-day">
 <div class="sw-head sw-hero"><div class="sw-intro"><div>${ctx.van(car)}</div><div><h2 data-day-title tabindex="-1">${esc(car.plate||car.model||'Машина '+w.vehicleId)}</h2><p>${esc(car.plate?car.model:'')}</p></div></div>
 <div class="sw-person">${dayBadge}<p>${dateCaption(w.day)}${inProgress?'<br>Сегодня · день ещё идёт':''}</p></div></div>
 <div class="sw-head sw-day-heading"><div><strong>${esc(w.plannedStart)}–${esc(w.plannedEnd)} · по графику</strong><p>${esc(source)} · время Баку. Выход водителя не подтверждён.</p></div>
 ${btn('map-day',ctx.icon('map',17)+' Маршрут за день',w.id,'primary')}</div>
 <div class="sw-day-metrics">${figures.map(([label,value])=>`<div class="sw-day-metric"><small>${label}</small><strong>${value}</strong></div>`).join('')}</div>
 <div class="sw-day-sections">
 <section class="sw-day-block"><div class="sw-head"><h3>Поездки за день</h3>${trips.length?'<small>В доступной сводке: '+trips.length+'</small>':''}</div>
 <p>Пробег и время двигателя выше относятся ко всем календарным суткам, не только к часам по графику.</p>${tripList}</section>
 <section class="sw-day-block"><div class="sw-head"><h3>Покупки LUKOIL за день</h3>${receiptRows.length?'<strong>'+money(receiptAmount)+' · '+f(receiptLiters,2)+' л</strong>':''}</div>
 ${receiptRows.length?receiptHTML:'<p>'+(completeFuel?'В доступной выписке нет привязанных к этой машине покупок за день.':'Нет подтверждённой выписки по этой машине за день.')+'</p>'}
 ${receiptRows.length?'<p>Это купленные литры, не расход топлива.'+(completeFuel?'':' Выписка может быть неполной.')+'</p>':''}</section>
 <section class="sw-day-block"><div class="sw-head"><h3>Одометр</h3></div><p>GPS не содержит показаний и снимков одометра. Они появляются в отдельно открытой водителем смене.</p></section>
 </div></article>`;
}
function mount(root,ctx){
 const {crew,icon}=ctx;
 if(!crew?.drivers||crew.role!=='owner'){
  root.innerHTML='<section class="a-panel sw-card"><h2>Нет доступа к сменам</h2><p>Проверьте вход и соединение с хранилищем.</p>'+btn('settings','Подключения')+'</section>';
  root.querySelector('button').onclick=()=>ctx.go('settings');return ()=>{};
 }
 let dead=false,dialog=null;
 const urls=[],param=k=>ctx.params.get(k)||'',current=id=>ctx.crew.shifts.find(s=>s.id===id);
 const picked=current(param('shift')),profiles=param('panel')==='drivers',checks=param('panel')==='checks';
 const drivers=crew.drivers,driver=param('create')==='1'||!drivers.length?null:drivers.find(d=>d.id===param('driver'))||drivers[0];
 const scoped=ctx.shifts, checkRows=scoped.filter(s=>needsCheck(s)&&!matchedWithoutAlert(s,ctx)),outsideRows=ctx.tx.filter(outsideShifts(crew.shifts));
 const person=param('person'),status=param('status'),selected=!person||picked?.driverId===person?picked:null;
 const driverVehicle=person&&driverVehicleLink(ctx,person);
 const rows=(checks?checkRows:scoped).filter(s=>(!person||person===s.driverId)&&(!status||status===s.status)).sort((a,b)=>Date.parse(b.start.at)-Date.parse(a.start.at));
 const planned=checks||profiles?[]:calculationRows(ctx);
 const daysForPerson=person?planned.filter(w=>driverVehicle&&String(w.vehicleId)===driverVehicle):planned;
 const visibleDays=!status||status==='gps'?daysForPerson:[];
 const daysTotal=ctx.from&&ctx.to?1+Math.round((Date.parse(ctx.to)-Date.parse(ctx.from))/DAY):0;
 const gpsDates=new Set(visibleDays.map(w=>w.day)).size,gpsCars=new Set(visibleDays.map(w=>String(w.vehicleId))).size;
 const today=typeof ctx.today==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(ctx.today)?ctx.today:null;
 const monthFrom=today&&today.slice(0,7)+'-01';
 const narrower=today&&Number.isSafeInteger(daysTotal)&&daysTotal>0&&(ctx.from!==monthFrom||ctx.to!==today);
 const history=[...rows.map(s=>({real:s,date:dateKey(s.start.at)})),...visibleDays.map(w=>({gps:w,date:w.day}))].sort((a,b)=>
  b.date.localeCompare(a.date)||Number(!!b.real)-Number(!!a.real));
 const requested=visibleDays.find(w=>w.id===param('calculated')),first=history[0];
 const focus=focusByContext.get(ctx)||{selected:null,byClick:null,restore:null};
 focusByContext.set(ctx,focus);
 const scopeKey=JSON.stringify([crew.userId??null,ctx.from,ctx.to,ctx.carId||'',person,status,param('panel')]);
 const chosenId=requested?.id||selected?.id||null;
 const clickNavigation=!!chosenId&&focus.byClick===chosenId;
 const focusNavigation=!!chosenId&&(focus.selected!==chosenId||clickNavigation);
 const restoreOwnerFocus=!!chosenId&&focus.restore===chosenId;
 focus.selected=chosenId;focus.byClick=null;focus.restore=null;
 const shift=selected||(!requested&&first?.real)||null,dayRow=!shift&&(requested||first?.gps)||null;
 const outside=selected&&!rows.includes(selected);
 const active=drivers.find(d=>!d.disabled&&(!ctx.carId||d.vehicleId===ctx.carId));
 const ready=ctx.cars.find(c=>c.id===ctx.carId)||ctx.cars[0];
 const section=(name,label,n,current)=>`<button type="button" aria-pressed="${current}" data-sact="tab" data-value="${name}">${label}${n===null?'':'<b>'+n+'</b>'}</button>`;
 const header=`<header class="sw-head sw-nav"><nav aria-label="Разделы смен">
 ${section('','Смены',null,!checks&&!profiles)}
 ${section('checks','Проверка',checkRows.length+outsideRows.length,checks)}
 ${section('drivers','Водители',drivers.length,profiles)}</nav>
 ${profiles&&driver?btn('new',icon('plus',17)+' Добавить водителя','','primary'):''}</header>`;
 function roster(){
  if(!drivers.length)return `<section class="a-panel sw-card sw-create">${profileForm(ctx,null)}</section>`;
  return `<div class="sw-grid"><aside class="a-panel sw-aside">
  <div class="sw-sub"><h3>Водители парка</h3></div>
  <div class="sw-rows">${drivers.map(d=>`<button class="sw-row" data-sact="edit" data-value="${esc(d.id)}" aria-pressed="${d===driver}">
    <span><strong>${esc(d.name)}</strong><small>${esc(d.plate)} · ${d.disabled?'Отключён':d.plateAccount?'Вход по госномеру':(!ctx.crew.passwordLogin&&d.email)?'Привязан аккаунт':'Только владелец'}</small></span>${icon('pencil',17)}</button>`).join('')}</div>
  </aside><section class="a-panel sw-card">${profileForm(ctx,driver)}</section></div>`;
 }
 function blank(){
  const onboard=!drivers.length,filtered=!!(person||status)&&!!((checks?checkRows:scoped).length||planned.length);
  const title=filtered?'Нет совпадений':checks?'Нет смен для проверки':onboard?'Первая смена':'Водители не открывали смен за этот период';
  const desc=filtered?'Попробуйте выбрать другой статус или водителя.':checks?
   'Здесь появятся смены с расхождениями, неполными данными или заправкой перед окончанием работы.':
   onboard?'Привяжите автомобиль к водителю. При открытии и закрытии смены он отправит фото одометра из своего кабинета.':
    active?'Выберите другой период или откройте смену из кабинета водителя.':'За этот период записей нет. Во вкладке «Водители» проверьте привязку к автомобилю.';
  const action=filtered?btn('reset','Сбросить фильтры'):checks?'':
   onboard?btn('new',icon('plus',17)+' Добавить водителя','','primary'):
   active?btn('launch',icon('smartphone',17)+' Кабинет водителя',active.id,'primary'):'';

  return `<section class="a-panel sw-blank">
  <div class="sw-art">${ready?ctx.van(ready,true):icon(onboard?'camera':'calendar',42)}</div>
  <div class="sw-empty-copy"><h2>${title}</h2><p>${desc}</p>
   ${checks?gradeScale():onboard?'<div class="sw-steps"><span>Два фото</span><span>Сверка GPS</span><span>Чеки LUKOIL</span></div>':''}
   ${action?'<div class="sw-foot">'+action+'</div>':''}</div></section>`;
 }
 function flag(s){
  if(!s?.end)return '';
  const r=readings(s);
  if(progress.get(s.id)?.busy&&!Number.isFinite(s.gpsKm))return 'Сверяем GPS…';
  if(progress.get(s.id)?.message&&!Number.isFinite(s.gpsKm))return esc(progress.get(s.id).message);
  return `<span data-grade="${r.level}">${esc(r.label)}${r.pct!=null?' · '+deviation(r.pct):''}</span>`;
 }
 function filterContext(){
  if(profiles||checks)return '';
  const car=ctx.carId&&ctx.cars.find(c=>String(c.id)===String(ctx.carId));
  const driverScope=person?(driverVehicle&&(!ctx.carId||String(ctx.carId)===driverVehicle)?
    'GPS машины; водитель не подтверждён.':driverVehicle?
    'Выбран другой автомобиль. GPS для этого водителя здесь не показан.':
    'У выбранного водителя нет однозначной привязки к машине GPS. Показываем только его записи смен.'):'';
  const caption=Number.isSafeInteger(daysTotal)&&daysTotal>0?
   (ctx.carId?'Выбран автомобиль '+esc(car?.plate||car?.model||ctx.carId):'Весь парк')+' · GPS в списке: '+carCount(gpsCars)+', дней '+gpsDates+' из '+daysTotal:'';
  return caption||driverScope?`<div class="sw-sub"><div class="sw-head"><p>${caption}</p><div class="sw-foot">${narrower?btn('month','Этот месяц'):''}${ctx.carId?btn('fleet','Весь парк'):''}</div></div>
  ${driverScope?'<p>'+driverScope+'</p>':''}${person?'<div class="sw-foot">'+btn('clear-person','Снять фильтр водителя')+'</div>':''}</div>`:'';
 }
 function list(){
  if(!selected&&!history.length&&(!scoped.length&&!planned.length||checks&&!checkRows.length))return filterContext()+blank();
  return `<div class="sw-grid"><aside class="a-panel sw-aside">
   <div class="sw-sub sw-filter">
   ${pick('Водитель','person',opt('','Все водители',!person)+drivers.map(d=>opt(d.id,d.name,d.id===person)).join(''))}
   ${pick('Статус смены','status',opt('','Все статусы',!status)+Object.entries(STATUS).filter(([id])=>!checks||needsCheck({status:id})).map(([id,label])=>opt(id,label,status===id)).join('')+(daysForPerson.length||status==='gps'?opt('gps','По GPS',status==='gps'):''))}
   </div>
   ${filterContext()}<div class="sw-rows" aria-label="История машин и смен">${history.map(({real:s,gps:w})=>{
    const r=s||w,c=vehicleFor(ctx,r.vehicleId,r),label=c.plate||r.plate||r.vehicleId;
    return `<button type="button" class="sw-entry sw-entry-card" data-sact="${s?'shift':'day'}" data-value="${esc(r.id)}" aria-pressed="${s?shift===s:dayRow===w}">
    <span class="sw-entry-art" aria-hidden="true">${ctx.van(c)}</span><span class="sw-entry-body">
    <span class="sw-head"><strong>${esc(label)}</strong>${s?badge(s):dayBadge}</span>
    <span>${esc(s?(s.driverName||drivers.find(d=>d.id===s.driverId)?.name||c.model):c.model)}</span>
    <small class="sw-head"><span>${s?period(s):day(w.day)+' · '+esc(w.plannedStart)+'–'+esc(w.plannedEnd)}</span><b>${s?km(odo(s)):'За сутки'}</b></small>
    ${s?'<small data-sflag>'+flag(s)+'</small>':''}</span></button>`;
   }).join('')||'<p class="sw-sub">Нет записей с этими фильтрами.</p>'}
   </div></aside>
   <div class="sw-stack">${outside?'<div class="sw-head"><p>Эта смена вне выбранного фильтра.</p>'+btn('previous','Показать день',shift.id)+'</div>':''}${shift?viewShift(shift,ctx):dayRow?viewDay(dayRow,ctx):blank()}</div>
   </div>`;
 }
 function unmatched(items,open){
  if(!items.length)return '';
  return `<details class="a-panel sw-outside" ${open?'open':''}>
  <summary class="sw-head sw-attn"><span>Заправки без записи смены · ${items.length}</span><b>${sum(items)} ${icon('chevron-down',17)}</b></summary>
  <div><p>В журнале нет открытой водителем смены в момент этих покупок. Это не означает, что покупка была вне графика.</p>${receiptList(items,ctx)}</div></details>`;
 }
 const summary=checks?`<div data-outside ${outsideRows.length?'':'hidden'}>${unmatched(outsideRows,!checkRows.length)}</div>`:'';
 root.innerHTML=`<div class="sw-root">${header}${summary}${profiles?roster():list()}</div>`;
 const wrap=root.querySelector('.sw-root'),q=k=>wrap.querySelector(k);
 async function loadPhoto(button){
  button.disabled=true;button.firstElementChild.textContent='Загружаем фото…';
  try{
   const data=await ctx.photo(button.dataset.photo);
   if(dead)return;
   const url=URL.createObjectURL(data);urls.push(url);
   const img=new Image();img.src=url;img.alt='Фотография одометра';await img.decode();
   if(dead)return;
   button.dataset.sact='zoom';button.replaceChildren(img);
  }catch{
   if(dead)return;
   button.firstElementChild.textContent='Фото указано в смене, но не загрузилось. Повторить';button.setAttribute('aria-label','Повторить загрузку фото');button.dataset.sact='retry';
  }finally{button.disabled=false}
 }
 function preview(img){
  dialog?.remove();
  const modal=document.createElement('dialog');dialog=modal;modal.className='sw-lightbox';
  modal.innerHTML='<header><strong>Фото одометра</strong>'+btn('close','Закрыть')+'</header>';
  const enlarged=img.cloneNode();enlarged.onclick=()=>enlarged.classList.toggle('sw-natural');modal.append(enlarged);
  modal.querySelector('button').onclick=()=>modal.close();
  modal.onclick=e=>{if(e.target===modal)modal.close()};modal.onclose=()=>modal.remove();
  document.body.append(modal);modal.showModal();
 }
 function filters(){
  const args={};
  for(const k of ['person','status','panel'])if(param(k))args[k]=param(k);
  return args;
 }
 function selectEntry(value,args){
  const x=host.scrollX,y=host.scrollY;focus.byClick=value;
  const result=ctx.go('shifts',args);
  // go() resets a new page. This is master/detail on the same page.
  if(!host.matchMedia?.('(max-width: 800px)').matches&&Number.isFinite(y)&&host.scrollY!==y)
   host.scrollTo?.({left:Number.isFinite(x)?x:0,top:y,behavior:'instant'});
  return result;
 }
 wrap.onclick=e=>{
  const button=e.target.closest('button[data-sact]');
  if(!button)return;
  const {sact,value}=button.dataset,go=ctx.go.bind(ctx);
  switch(sact){
   case 'tab':return go('shifts',value?{panel:value}:{});
   case 'day':
    if(!visibleDays.some(w=>w.id===value))return;
    return selectEntry(value,{...filters(),calculated:value});
   case 'map-day':
   case 'trip-day':{
    if(!dayRow||sact==='map-day'&&dayRow.id!==value)return;
    const t=sact==='trip-day'?dayEvidence(dayRow,ctx).trips[Number(value)]:null;
    if(sact==='trip-day'&&!t?.routeAllowed)return;
    return go('map',{origin:'shift-day',date:dayRow.day,vehicle:String(dayRow.vehicleId),shiftday:dayRow.id,shiftBackCar:ctx.carId||'*',
      ...(status==='gps'?{shiftBackStatus:'gps'}:{}),...(person&&driverVehicle===String(dayRow.vehicleId)?{shiftBackPerson:person}:{}),
      ...(t?{at:new Date(t.a).toISOString(),until:new Date(t.b).toISOString()}:{})});
   }
   case 'launch':return go('driver',value?{driver:value}:{});
   case 'new':return go('shifts',{panel:'drivers',create:'1'});
   case 'cancel':return go('shifts',drivers.length?{panel:'drivers'}:{});
   case 'reset':return go('shifts',checks?{panel:'checks'}:{});
   case 'clear-person':{
    const args=filters();delete args.person;return go('shifts',args);
   }
   case 'fleet':return go('shifts',{...filters(),car:''});
   case 'month':
    if(narrower)return go('shifts',{...filters(),from:monthFrom,to:today,period:'month'});return;
   case 'refresh':return ctx.render();
   case 'edit':return go('shifts',{panel:'drivers',driver:value});
   case 'shift':return rows.some(s=>s.id===value)?selectEntry(value,{...filters(),shift:value}):undefined;
   case 'previous':{
    const s=current(value);if(!s)return;
    const date=ctx.day(s.start.at);
    return go('shifts',{shift:value,from:date,to:date,car:s.vehicleId});
   }
   case 'map':return go('map',{car:shift.vehicleId,vehicle:shift.vehicleId,shift:shift.id,date:ctx.day(shift.start.at),at:shift.start.at,until:shift.end.at});
   case 'receipt':{
    const t=ctx.allTx.find(r=>r.id===value),args={receipt:value};if(!t)return;
    const date=ctx.day(t.occurred_at);
    if(date<ctx.from||date>ctx.to){args.from=date;args.to=date}
    if(ctx.carId&&t.vehicleId!==ctx.carId)args.car=t.vehicleId;
    return go('fuel',args);
   }
   case 'sync':return sync(ctx,shift.id);
   case 'retry':return loadPhoto(button);
   case 'zoom':return preview(button.querySelector('img'));
  }
 };
 wrap.oninput=e=>{if(e.target.closest('[data-sform]'))wrap.dataset.dirty='1'};
 wrap.onchange=e=>{
  const el=e.target;
  if(el.name==='vehicleId'){
   const car=carPool(ctx,driver).find(c=>c.id===el.value);
   q('[data-manual]').hidden=!!car;q('[data-quota]').innerHTML=liveQuota(ctx,car,driver);
  }
  if(el.name==='status'&&el.closest('.sw-review')){
   q('[data-decision]').textContent=decisionHints[el.value]||'';
   el.form.elements.namedItem('note').required=el.value==='violation';
  }
  if(['status','person'].includes(el.name)&&el.closest('.sw-filter')){
   const args=filters();if(el.value)args[el.name]=el.value;else delete args[el.name];
   ctx.go('shifts',args);
  }
 };
 wrap.onsubmit=async e=>{
  e.preventDefault();
  const form=e.target, action=form.dataset.sform,error=form.querySelector('[role=alert]');
  const submit=form.querySelector('button[type=submit]');
  if(!action||!submit||submit.disabled)return;
  const vals=new FormData(form),note=String(vals.get('note')||'').trim();
  submit.disabled=true;error.textContent='';
  try{
   let payload;
   if(action==='driver')payload=driverInput(form,ctx,driver);
   if(action==='review'||action==='correct'){
    const latest=current(shift.id);
    if(!latest||latest.start.km!==shift.start.km||latest.end?.km!==shift.end?.km||latest.status!==shift.status||latest.note!==shift.note){
     error.innerHTML='Смена уже изменена. Скопируйте свой комментарий и откройте последнюю версию. '+btn('refresh','Обновить смену');return;
    }
   }
   if(action==='correct'){payload={action,id:shift.id,startKm:+vals.get('startKm'),note};if(shift.end)payload.endKm=+vals.get('endKm')}
   if(action==='review'){
    if(vals.get('status')==='violation'&&!note)throw Error('Для подтверждения нарушения укажите основание.');
    payload={action,id:shift.id,status:vals.get('status'),note};
   }
   const updated=await ctx.post(payload);
   if(dead)return;
   ctx.toast(action==='driver'?'Профиль сохранён':action==='review'?'Решение сохранено':'Изменения внесены в журнал');
   if(action==='driver'){
    const id=driver?.id||updated.drivers.find(d=>!drivers.some(v=>v.id===d.id)&&d.vehicleId===payload.vehicleId)?.id;
    ctx.go('shifts',{panel:'drivers',driver:id||''});
   }else ctx.go('shifts',{...filters(),shift:shift.id});
  }catch(err){if(!dead)error.textContent=err.message||'Не удалось сохранить. Проверьте соединение.'}
  finally{submit.disabled=false}
 };
 wrap.querySelectorAll('[data-photo]').forEach(loadPhoto);
 const row=q('.sw-entry[aria-pressed=true]');
 const listEl=q('.sw-rows[aria-label]');
 const old=focus.viewport;
 const reused=old&&old.scope===scopeKey&&(clickNavigation||old.chosen===chosenId)&&restoreList(listEl,old.pos);
 if(!reused&&chosenId)revealIfOutside(listEl,row);
 const flags=new Map(Array.from(wrap.querySelectorAll('.sw-entry[data-sact=shift]'),entry=>[entry.dataset.value,entry.querySelector('[data-sflag]')]));
 const update=id=>{
  if(dead)return;
  const s=current(id);
  if(flags.has(id))flags.get(id).innerHTML=flag(s);
  if(id!==shift?.id)return;
  const target=q('[data-compare]'), notices=q('[data-notes]');
  if(!s||!target)return;
  const wasOpen=target.querySelector('[data-method]')?.open;
  target.innerHTML=comparison(s,ctx);
  if(wasOpen)target.querySelector('[data-method]').open=true;
  const journal=q('[data-audit]');
  if(journal&&progress.get(id)?.ok){const open=journal.open;journal.outerHTML=audit(s.history);q('[data-audit]').open=open}
  if(notices){
   const alerts=notesFor(s,ctx.crew.shifts,receipts(s,ctx.allTx));
   notices.hidden=!alerts.length;notices.innerHTML=alerts.map(n=>'<p>'+esc(n)+'</p>').join('');
  }
 };
 const signature=()=>JSON.stringify([ctx.cars.map(c=>[c.id,c.plate,c.model]),ctx.data.synced_at,ctx.data.fuel_status,ctx.data.refuels?.length,ctx.data.cards?.length,ctx.data.saved_source,ctx.data.month_revision]);
 let sig=signature();
 function snapshot(){
  queueMicrotask(()=>{
   if(dead)return;
   const next=signature();if(sig===next)return;sig=next;
   const items=ctx.tx.filter(outsideShifts(ctx.crew.shifts));
   const count=q('[data-sact=tab][data-value=checks] b');
   if(count)count.textContent=String(checkRows.length+items.length);
   const outside=q('[data-outside]');
   if(outside){
    const wasOpen=outside.querySelector('details')?.open??!checkRows.length;
    outside.hidden=!items.length;
    outside.innerHTML=unmatched(items,wasOpen);
   }
   if(profiles){
    const field=q('[name="vehicleId"]');if(!field)return;
    const pool=carPool(ctx,driver),prev=field.value;
    const untouched=!prev&&!field.form.elements.plate.value&&!field.form.elements.model.value;
    const car=untouched?pool.find(v=>v.id===ctx.carId)||pool[0]:pool.find(v=>v.id===prev);
    if(prev&&!car)return;
    field.innerHTML=carOptions(pool,car);q('[data-manual]').hidden=!!car;q('[data-quota]').innerHTML=liveQuota(ctx,car,driver);
   }else if(dayRow){
    const panel=q('.sw-preview-day');
    if(panel&&!panel.contains(host.document?.activeElement)){
     const expanded=panel.querySelector('[data-day-receipts]')?.open;
     panel.outerHTML=viewDay(dayRow,ctx);
     const detail=q('[data-day-receipts]');if(expanded&&detail)detail.open=true;
    }
   }else if(shift){
    const block=q('.sw-purchases');
    if(block)block.innerHTML=purchaseBody(receipts(shift,ctx.allTx),ctx,shift);
    update(shift.id);
   }
  });
 }
 host.addEventListener?.('dewalla-snapshot',snapshot);
 listeners.add(update);
 if(!profiles&&shift){
  if(shift?.end&&shift.gpsKm==null&&/^\d{1,15}$/.test(shift.vehicleId)&&!progress.has(shift.id))sync(ctx,shift.id);
  sync(ctx);
 }
 const mobile=host.matchMedia?.('(max-width: 800px)').matches;
 const scrollDetail=mobile&&(focusNavigation||param('driver')||param('create'));
 if(scrollDetail||focusNavigation||restoreOwnerFocus)host.requestAnimationFrame?.(()=>{
  if(dead)return;
  const doc=wrap.ownerDocument||host.document,active=doc?.activeElement;
  // A manual action (including focusing the toolbar) after route selection
  // wins over our queued focus. A soft refresh restores focus only if its
  // previous instance owned the selected row/title.
  if(!active||active===doc?.body||active===doc?.documentElement){
   if(focusNavigation||restoreOwnerFocus)(mobile?(q('[data-day-title]')||row):row)?.focus({preventScroll:true});
   if(scrollDetail)q('.sw-card.sw-stack, .sw-grid > .sw-card, .sw-create')?.scrollIntoView({block:'start'});
  }
 });
 return ()=>{
  const pos=listPosition(listEl);if(pos)focus.viewport={scope:scopeKey,chosen:chosenId,pos};
  const active=(wrap.ownerDocument||host.document)?.activeElement;
  const view=new URLSearchParams(host.location?.search||'').get('view');
  if(view&&view!=='shifts'){focus.selected=null;focus.byClick=null;focus.restore=null}
  else if(chosenId&&active&&(active===row||active===q('[data-day-title]')))focus.restore=chosenId;
  dead=true;listeners.delete(update);host.removeEventListener?.('dewalla-snapshot',snapshot);dialog?.remove();urls.forEach(url=>URL.revokeObjectURL(url))
 };
}
host.AtlasShifts=Object.freeze({mount,sync,matchedWithoutAlert,driverVehicleLink});
if(typeof module!=='undefined'&&module.exports)module.exports={listPosition,restoreList,revealIfOutside,driverVehicleLink,calculationRows,dayEvidence,viewDay,matchedWithoutAlert,comparison,audit,liveQuota,mileage,spans,requestMileage,between,readings,notesFor,receipts,outsideShifts,sync,viewShift,driverInput};
})(typeof window==='undefined'?globalThis:window);
