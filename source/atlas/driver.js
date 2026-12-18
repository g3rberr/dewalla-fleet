;((host)=>{
'use strict';
const fmt=o=>new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Baku',...o});
const dayFmt=fmt({day:'numeric',month:'long'}),timeFmt=fmt({hour:'2-digit',minute:'2-digit'}),yearFmt=fmt({year:'numeric'});
const date=t=>dayFmt.format(new Date(t))+(yearFmt.format(new Date(t))===yearFmt.format(Date.now())?'':' '+yearFmt.format(new Date(t)));
const time=t=>timeFmt.format(new Date(t)),stamp=t=>date(t)+' · '+time(t);
const number=n=>Number(n).toLocaleString('ru-RU',{maximumFractionDigits:2});
const esc=s=>String(s??'').replace(/[<>"'&]/g,k=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[k]);
const status={open:'Идёт смена',pending:'На проверке',approved:'Подтверждена',check:'Есть вопрос',explained:'Есть пояснение',violation:'Нарушение',unknown:'Недостаточно данных'};
const glyph={camera:'M4 6h3l2-3h6l2 3h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z M16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0',gallery:'M4 3h16q1 0 1 1v16q0 1-1 1H4q-1 0-1-1V4q0-1 1-1zM3 17l5-5 5 5 4-4 4 4M9 8a1 1 0 1 1-2 0 1 1 0 0 1 2 0',card:'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2zM2 10h20M6 15h4',check:'M4 12l5 5L20 6',close:'M6 6l12 12M6 18 18 6',time:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 7v5l3 2',user:'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M4 21a8 7 0 0 1 16 0',scan:'M4 8V4h4m8 0h4v4m0 8v4h-4m-8 0H4v-4M3 12h18',expand:'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5'};
const icon=k=>'<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+glyph[k]+'"/></svg>';

// Acknowledge and erase only after a successful idempotent write by the same signed-in user.
function pending(user,op,item){
 return new Promise((resolve,reject)=>{
  const conn=indexedDB.open('dewalla-driver-capture',1);
  conn.onupgradeneeded=()=>conn.result.createObjectStore('outbox',{keyPath:['user','id']}).createIndex('viewer','user');
  conn.onerror=()=>reject(conn.error);
  conn.onblocked=()=>reject(Error('Хранилище занято'));
  conn.onsuccess=()=>{
   const db=conn.result;
   try{
    const tx=db.transaction('outbox',op==='list'?'readonly':'readwrite'), store=tx.objectStore('outbox');
    const req=op==='list'?store.index('viewer').getAll(user):op==='save'?store.put({user,id:item.requestId,item}):store.delete([user,item.requestId]);
    tx.oncomplete=()=>{db.close();resolve(op==='list'?req.result.map(v=>v.item).sort((a,b)=>a.at.localeCompare(b.at)):true)};
    tx.onabort=()=>{db.close();reject(tx.error)};
   }catch(e){db.close();reject(e)}
  };
 });
}
async function jpeg(file){
 if(!file||file.size>32*1024*1024)throw Error('Выберите снимок до 32 МБ.');
 const src=URL.createObjectURL(file);
 try{
  const img=new Image();img.src=src;
  await img.decode().catch(()=>{throw Error('Не удалось открыть фото. Снимите заново или выберите JPEG.')});
  const canvas=document.createElement('canvas'),s=Math.min(1,1800/Math.max(img.naturalWidth,img.naturalHeight));
  canvas.width=Math.max(1,Math.round(img.naturalWidth*s));canvas.height=Math.max(1,Math.round(img.naturalHeight*s));
  canvas.getContext('2d',{alpha:false}).drawImage(img,0,0,canvas.width,canvas.height);
  // Canvas re-encoding strips EXIF including location metadata.
  for(const q of [.89,.75,.56,.38]){
   const data=canvas.toDataURL('image/jpeg',q);
   if(data.startsWith('data:image/jpeg;base64,')&&data.length<1900000)return data;
  }
  throw Error('Снимок слишком большой. Попробуйте ещё раз.');
 }finally{URL.revokeObjectURL(src)}
}
// The selection is only an OCR hint. Keep the complete re-encoded photo in the
// submission, with its original timestamp, even after several manual crops.
function paintDetail(canvas,img,r){
 const w=img.naturalWidth,h=img.naturalHeight;
 if(!w||!h||!r)return;
 const scale=Math.min(750/(r.w*w),144/(r.h*h));
 canvas.width=Math.max(1,Math.round(r.w*w*scale));canvas.height=Math.max(1,Math.round(r.h*h*scale));
 canvas.getContext('2d').drawImage(img,r.x*w,r.y*h,r.w*w,r.h*h,0,0,canvas.width,canvas.height);
}
function selectRow(parent,src,prior,apply){
 const popup=document.createElement('dialog');
 popup.className='dr-sheet dr-cropper';popup.setAttribute('aria-label','Строка одометра');
 popup.innerHTML='<div class="dr-row dr-heading"><h2>Выделите общий пробег</h2><button type="button" class="dr-x" aria-label="Закрыть">'+icon('close')+'</button></div>'+
  '<div class="dr-body"><p>Обведите одну строку цифр. Оставьте часы, суточный пробег и надпись km за рамкой.</p>'+
  '<div class="dr-target" tabindex="0" role="group" aria-label="Область распознавания. Стрелки перемещают, Shift и стрелки меняют размер.">'+
  '<img alt="Ваше фото приборной панели" draggable="false"><div class="dr-rect">'+
  ['lt','rt','lb','rb'].map(c=>'<i data-corner="'+c+'"></i>').join('')+'</div></div>'+
  '<canvas class="dr-detail" aria-label="Увеличенный фрагмент"></canvas>'+
  '<small>Перетащите рамку за центр или углы. Сохранится полный снимок.</small>'+
  '<div class="dr-crop-actions"><button type="button" class="dr-link">Весь снимок</button>'+
  '<button type="button" class="dr-primary" disabled>'+icon('scan')+'Прочитать</button></div></div>';
 parent.append(popup);
 const find=s=>popup.querySelector(s),target=find('.dr-target'),img=find('img'),rect=find('.dr-rect'),preview=find('.dr-detail'),submit=find('.dr-primary');
 const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
 let pos=prior?{...prior}:{x:.29,y:.45,w:.42,h:.10},drag=null,frame=0;
 function paint(){
  Object.assign(rect.style,{left:pos.x*100+'%',top:pos.y*100+'%',width:pos.w*100+'%',height:pos.h*100+'%'});
  if(!frame)frame=requestAnimationFrame(()=>{frame=0;paintDetail(preview,img,pos)});
 }
 function move(x,y){pos.x=clamp(x,0,1-pos.w);pos.y=clamp(y,0,1-pos.h);paint()}
 function point(e){
  const b=target.getBoundingClientRect();
  return {x:clamp((e.clientX-b.left)/b.width,0,1),y:clamp((e.clientY-b.top)/b.height,0,1)};
 }
 target.onpointerdown=e=>{
  if(e.button!==0||drag||!img.naturalWidth)return;
  const p=point(e),corner=e.target.dataset.corner;
  const moving=e.target===rect;
  drag={id:e.pointerId,x:p.x,y:p.y,left:pos.x,top:pos.y,moving,corner};
  if(corner){
   drag.x=pos.x+(corner[0]==='l'?pos.w:0);
   drag.y=pos.y+(corner[1]==='t'?pos.h:0);
  }
  target.setPointerCapture(e.pointerId);
 };
 target.onpointermove=e=>{
  if(!drag||drag.id!==e.pointerId)return;
  const p=point(e);
  if(drag.moving){move(drag.left+p.x-drag.x,drag.top+p.y-drag.y);return}
  const w=Math.max(.04,Math.abs(p.x-drag.x)),h=Math.max(.02,Math.abs(p.y-drag.y));
  pos={x:clamp(Math.min(p.x,drag.x),0,1-w),y:clamp(Math.min(p.y,drag.y),0,1-h),w,h};paint();
 };
 target.onpointerup=e=>{
  if(!drag||drag.id!==e.pointerId)return;
  const p=point(e);
  if(!drag.moving&&!drag.corner&&Math.abs(p.x-drag.x)+Math.abs(p.y-drag.y)<.01)move(p.x-pos.w/2,p.y-pos.h/2);
  drag=null;
 };
 target.onlostpointercapture=target.onpointercancel=()=>{drag=null};
 target.onkeydown=e=>{
  const dx=e.key==='ArrowLeft'?-.01:e.key==='ArrowRight' ? .01:0,dy=e.key==='ArrowUp'?-.01:e.key==='ArrowDown' ? .01:0;
  if(!dx&&!dy)return;
  e.preventDefault();
  if(e.shiftKey){pos.w=clamp(pos.w+dx,.04,1-pos.x);pos.h=clamp(pos.h+dy,.02,1-pos.y);paint()}
  else move(pos.x+dx,pos.y+dy);
 };
 img.onload=()=>{
  if(!prior&&img.naturalHeight>img.naturalWidth)pos={x:.31,y:.47,w:.38,h:.06};
  paint();submit.disabled=false;
 };
 img.src=src;
 find('.dr-x').onclick=()=>popup.close();
 find('.dr-link').onclick=()=>{popup.close();apply(null)};
 submit.onclick=()=>{popup.close();apply({...pos})};
 popup.onclose=()=>{cancelAnimationFrame(frame);popup.remove()};popup.showModal();
}
// This queue contains user statements, not verified deliveries.
const accepted=e=>e?.state==='accepted'&&typeof e.requestId==='string';
const routeLabel={local:'Только на устройстве',pending:'Ожидает отправки',accepted:'Принято в журнал',rejected:'Не принято · нужна проверка'};
const routeReject=new Set(['EVENT_WINDOW','ARRIVAL_REQUIRED','DELIVERY_EXISTS','REQUEST_CONFLICT','ASSIGNMENT','FORBIDDEN','TIME','FIELD','LOCATION','REQUEST_ID','EVENT_TYPE','EVENT_LIMIT','SHIFT']);
const routeKey=(user,d,at)=>{
 const time=Date.parse(at);
 return user&&d?.id&&d.vehicleId&&Number.isFinite(time)?
  'dewalla-driver-route:v1:'+JSON.stringify([user,d.id,d.vehicleId,time]):null;
};
const pointCode=value=>String(value??'').trim().replace(/\s+/g,' ');
function routeItems(storage,key){
 const raw=key?storage.getItem(key):null;
 if(raw==null)return [];
 const rows=JSON.parse(raw);
 if(!Array.isArray(rows)||!rows.every(r=>r&&typeof r.id==='string'&&
   ['warehouse','client'].includes(r.place)&&typeof r.code==='string'&&
   Number.isFinite(Date.parse(r.at))&&(r.deliveredAt==null||Number.isFinite(Date.parse(r.deliveredAt)))))
  throw Error('Не удалось прочитать пометки на устройстве.');
 return rows;
}
function markRoute(rows,item){
 const {id,at,place}=item;
 if(!Number.isFinite(Date.parse(at))||!id)throw Error('Не удалось определить время пометки.');
 if(item.action==='deliver'){
  const point=rows.find(r=>r.id===item.pointId&&r.place==='client');
  if(!point)throw Error('Сначала отметьте прибытие к клиенту.');
  if(point.deliveredAt)return rows;
  if(Date.parse(at)<Date.parse(point.at))throw Error('Время доставки раньше прибытия. Проверьте часы.');
  return rows.map(r=>r===point?{...r,deliveredAt:at,deliveryId:id,deliveryState:item.state||'local',deliveryLocation:item.location||null,deliverySource:item.source}:r);
 }
 if(item.action!=='arrive'||!['warehouse','client'].includes(place))throw Error('Неизвестная пометка.');
 if(rows.some(r=>r.id===id))return rows;
 const code=place==='client'?pointCode(item.code):'';
 if(place==='client'&&(!code||code.length>48))throw Error('Введите номер точки или заказа (до 48 символов).');
 if(place==='client'&&rows.some(r=>r.place===place&&r.code.toLowerCase()===code.toLowerCase()))
  throw Error('Эта точка уже отмечена. Для другой точки укажите другой номер.');
 if(place==='warehouse'&&rows.at(-1)?.place===place)return rows;
 return [...rows,{id,place,code,at,deliveredAt:null,arrivalState:item.state||'local',arrivalLocation:item.location||null,arrivalSource:item.source}];
}
function confirmedRoute(events){
 const rows=new Map();
 for(const e of events||[]){
  if(!accepted(e)||e.eventType!=='arrival'||!['warehouse','client'].includes(e.placeType)||!Number.isFinite(Date.parse(e.at)))continue;
  rows.set(e.requestId,{id:e.requestId,place:e.placeType,code:e.placeType==='warehouse'?'':e.placeLabel,
   at:e.at,deliveredAt:null,arrivalState:'accepted',arrivalLocation:e.location,arrivalSource:e.source});
 }
 for(const e of events||[]){
  const row=rows.get(e?.arrivalId);
  if(accepted(e)&&e.eventType==='delivery'&&row?.place==='client'&&Number.isFinite(Date.parse(e.at))){
   Object.assign(row,{deliveredAt:e.at,deliveryId:e.requestId,deliveryState:'accepted',deliveryLocation:e.location,deliverySource:e.source});
  }
 }
 return [...rows.values()];
}
function mergeRoute(local,events){
 const rows=new Map(local.map(r=>[r.id,r]));
 for(const remote of confirmedRoute(events)){
  const prior=rows.get(remote.id);
  rows.set(remote.id,prior&&prior.deliveredAt&&!remote.deliveredAt?
   {...remote,deliveredAt:prior.deliveredAt,deliveryId:prior.deliveryId,deliveryState:prior.deliveryState,deliveryLocation:prior.deliveryLocation,deliverySource:prior.deliverySource}:remote);
 }
 return [...rows.values()].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
}
function routePayloads(rows,driverId,shiftId){
 const results=[];
 for(const r of rows){
  const envelope={action:'driverEvent',driverId,shiftId,placeType:r.place,placeLabel:r.place==='warehouse'?'Склад':r.code};
  const locate=value=>value?{location:value}:{};
  if(r.arrivalState==='pending')results.push({...envelope,requestId:r.id,eventType:'arrival',at:r.at,...locate(r.arrivalLocation)});
  if(r.deliveryState==='pending'&&r.deliveryId&&r.arrivalState!=='rejected')
   results.push({...envelope,requestId:r.deliveryId,eventType:'delivery',at:r.deliveredAt,arrivalId:r.id,...locate(r.deliveryLocation)});
 }
 return results;
}
function routeAck(events,item){
 return (events||[]).some(e=>accepted(e)&&e.requestId===item.requestId&&e.eventType===item.eventType&&
  e.placeType===item.placeType&&e.placeLabel===item.placeLabel&&Date.parse(e.at)===Date.parse(item.at)&&
  (e.arrivalId||null)===(item.arrivalId||null));
}
function setRouteState(rows,item,state){
 return rows.map(r=>{
  if(item.eventType==='arrival'&&r.id===item.requestId)return {...r,arrivalState:state,arrivalLocation:null,
   ...(state==='rejected'&&r.deliveryState==='pending'?{deliveryState:'rejected',deliveryLocation:null}:{})};
  if(item.eventType==='delivery'&&r.deliveryId===item.requestId)return {...r,deliveryState:state,deliveryLocation:null};
  return r;
 });
}
function validFix(position,now=Date.now()){
 const {latitude,longitude,accuracy}=position?.coords||{};
 return Number.isFinite(position?.timestamp)&&Math.abs(now-position.timestamp)<=10000&&
  [latitude,longitude,accuracy].every(Number.isFinite)&&Math.abs(latitude)<=90&&Math.abs(longitude)<=180&&(latitude!==0||longitude!==0)&&accuracy>=0&&accuracy<=100000?
  {latitude,longitude,accuracy}:null;
}
function locationOnce(){
 return new Promise(resolve=>{
  if(!navigator.geolocation){resolve(null);return}
  try{navigator.geolocation.getCurrentPosition(p=>resolve(validFix(p)),()=>resolve(null),
   {enableHighAccuracy:false,maximumAge:0,timeout:3500})}catch{resolve(null)}
 });
}
function inRouteStorage(key,action){
 return navigator.locks?.request?navigator.locks.request(key,action):Promise.resolve().then(action);
}
function shiftMileage(rows){
 let km=0,count=0;
 for(const row of rows){
  const delta=row.end?.km-row.start?.km;
  const span=Date.parse(row.end?.at)-Date.parse(row.start?.at);
  if(row.status!=='approved'||!Number.isFinite(delta)||!Number.isFinite(span)||
    span<=0||delta<0||delta>2+span*220/3600000)continue;
  count++;km+=delta;
 }
 return {km:count?km:null,excluded:rows.length-count};
}
function routeMarkup(rows,allow,unavailable,connected=false,goals=null){
 const key=r=>r.place==='warehouse'?'warehouse':'client:'+String(r.code).normalize('NFKC').trim().toLocaleLowerCase('ru');
 const unique=(state,filter)=>new Set(rows.filter(r=>r[state]==='accepted'&&filter(r)).map(key)).size;
 const goalsHtml=connected&&goals&&(goals.points||goals.clients)?'<div class="dr-row dr-goals" aria-label="Цели смены">'+
  (goals.points?'<span>Разные точки: '+unique('arrivalState',()=>true)+' / '+Number(goals.points)+'</span>':'')+
  (goals.clients?'<span>Клиенты по отметкам: '+unique('deliveryState',r=>r.place==='client')+' / '+Number(goals.clients)+'</span>':'')+'</div>':'';
 const arrivals=rows.filter(r=>r.arrivalState==='accepted').length,deliveries=rows.filter(r=>r.deliveryState==='accepted').length;
 const pending=rows.reduce((sum,r)=>sum+(r.arrivalState==='pending')+(r.deliveryState==='pending'),0);
 const local=rows.reduce((sum,r)=>sum+(!r.arrivalState||r.arrivalState==='local')+(r.deliveryState==='local'),0);
 const pendingBtn=pending&&connected?'<button class="dr-link" type="button" data-route-retry>Повторить отправку</button>':'';
 const stage=(label,at,state,location,source)=>'<small>'+label+' · '+esc(stamp(at))+' · '+(routeLabel[state]||routeLabel.local)+(source==='owner_statement'?' · Отметка владельца':'')+
  (location&&Number.isFinite(location.accuracy)?' · GPS ±'+number(location.accuracy)+' м':'')+'</small>';
 return '<section class="dr-route" aria-label="Точки смены"><div class="dr-row"><h2>Точки смены</h2><span class="dr-local">'+
  (connected?'Журнал отметок':'Только на устройстве')+'</span></div>'+goalsHtml+
  (unavailable?'<p>Локальные пометки недоступны в этом браузере.</p>':
   '<p>'+(connected?'Принятая пометка подтверждает запись в журнале, а не факт доставки или попадание в геозону.':
    'Пометки не отправляются в общий журнал и не подтверждают геопозицию.')+'</p>')+
  (!allow&&!rows.length?'<small>Откройте смену, чтобы отметить прибытие.</small>':
   (connected?'<small>В журнале: '+arrivals+' прибытий · '+deliveries+' доставок'+(pending?' · Ждут отправки: '+pending:'')+
    (local?' · Только на устройстве: '+local:'')+'</small>':
    '<small>Прибытия: '+rows.length+' · Доставки: '+rows.filter(r=>r.deliveredAt).length+'</small>'))+
  (allow&&!unavailable?'<div class="dr-route-actions"><button type="button" data-testid="driver-arrive-warehouse" data-route-arrival="warehouse">Я на складе</button>'+
    '<button type="button" data-testid="driver-arrive-client" data-route-arrival="client">Я у клиента</button></div>':'')+pendingBtn+
  (rows.length?'<details class="dr-route-history" '+(allow?'open':'')+'><summary>Пометки этой смены</summary><ul>'+
    [...rows].reverse().map(r=>'<li><span><b>'+(r.place==='warehouse'?'Склад':'Точка '+esc(r.code))+
    '</b>'+stage('Прибытие',r.at,r.arrivalState,r.arrivalLocation,r.arrivalSource)+
    (r.deliveredAt?stage('Доставка',r.deliveredAt,r.deliveryState,r.deliveryLocation,r.deliverySource):'')+'</span>'+
    (allow&&!unavailable&&r.place==='client'&&!r.deliveredAt&&r.arrivalState!=='rejected'?'<button type="button" data-testid="driver-deliver" data-route-delivery="'+esc(r.id)+'">Доставлено</button>':'')+'</li>').join('')+
  '</ul></details>':'')+'</section>';
}
function progress(shifts,queue,d){
 const rows=shifts.filter(s=>s.driverId===d.id).sort((a,b)=>Date.parse(b.start.at)-Date.parse(a.start.at));
 const local=queue.filter(p=>p.driverId===d.id),latest=rows.find(s=>!d.vehicleId||s.vehicleId===d.vehicleId);
 let active=rows.find(s=>!s.end)?.start||null,last=latest?.end||latest?.start,start=latest?.start;
 for(const p of local){
  if(last&&Date.parse(p.at)<Date.parse(last.at))continue;
  active=p.action==='start'?p:null;last=p;if(active)start=active;
 }
 return {rows,local,active,last,start};
}
function ownerQuota(data,d){
 const norm=s=>String(s||'').toUpperCase().replace(/[-\s]/g,'');
 if(!norm(d.plate)||!Number.isFinite(Date.parse(data?.synced_at))||data?.fuel_status==='imported'||
    (data?.saved_source!=null&&!['auto','pc'].includes(data.saved_source)))return null;
 const cards=(data?.cards||[]).filter(c=>norm(c.vehicle_plate)===norm(d.plate));
 if(cards.length!==1||!Array.isArray(cards[0].limits))return null;
 for(const period of ['monthLimit','weekLimit','dayLimit']){
  const rows=cards[0].limits.filter(l=>l.period===period);
  if(!rows.length)continue;
  if(rows.length>1)return null;
  const {limit_value:limit,remaining,unit,spent}=rows[0];
  if(!Number.isFinite(limit)||limit<=0||!Number.isFinite(remaining)||remaining>limit||
    !['AZN','л'].includes(unit)||spent!=null&&(!Number.isFinite(spent)||spent<0||Math.abs(limit-spent-remaining)>.0001))continue;
  return {remaining,limit,unit:unit==='AZN'?'₼':unit,at:data.synced_at,period,source:'LUKOIL',saved:!!(data.saved_source||data.saved_error)};
 }
 return null;
}
function quota(q){
 const valid=q?.source==='LUKOIL'&&Number.isFinite(q.remaining)&&Number.isFinite(Date.parse(q.at)),hasLimit=valid&&Number.isFinite(q.limit)&&q.limit>0;
 const period={monthLimit:'на месяц',weekLimit:'на неделю',dayLimit:'на день'}[q?.period]||'';
 const pct=hasLimit?Math.round(Math.min(1,Math.max(0,q.remaining/q.limit))*100):0;
 return '<div class="dr-quota"><div class="dr-row"><span>'+icon('card')+'Остаток по топливной карте</span><strong>'+(valid?number(q.remaining)+' '+esc(q.unit):'—')+'</strong></div>'+
  (hasLimit?'<div class="dr-meter"><div style="width:'+pct+'%"></div></div>':'')+
  '<small>'+(valid?[q.saved?'LUKOIL · сохранено':'LUKOIL',hasLimit?'Лимит '+number(q.limit)+' '+esc(q.unit)+' '+period:'',q.at?stamp(q.at):''].filter(Boolean).join(' · '):'LUKOIL · нет подтверждённого лимита по карте')+'</small></div>';
}
function mount(root,ctx){
 const {userId,role}=ctx.crew,owner=role==='owner',assigned=()=>ctx.crew.drivers||[];
 const chosen=ctx.params.get('driver')||assigned().find(d=>!d.disabled)?.id,current=()=>assigned().find(d=>d.id===chosen)||assigned()[0];
 const page=document.createElement('section');page.className='dr';root.replaceChildren(page);
 const signal=new AbortController(),urls=new Set(),q=s=>page.querySelector(s),quotaCache=new Map();
 function release(){for(const src of urls)URL.revokeObjectURL(src);urls.clear()}
 let stopped=false,queue=[],opened=false,syncing=false,routeSyncing=false,routeAgain=false,ready=false,blocked=false,error='',message='',showing=5;
 let portrait=null,timer=0,dialog,fixRequest,previewId=ctx.carId,directory='',lastReport;
 const head=()=>'<div class="dr-head"><div class="dr-brand"><img src="/dewalla.svg" width="22" height="22" alt="">Dewalla <span>Fleet</span></div>'+
  '<button class="dr-theme" aria-label="Сменить тему" title="Сменить тему" data-ui="theme">'+ctx.icon(document.documentElement.classList.contains('light')?'moon':'sun',19)+'</button>'+
  '<button class="dr-return" aria-label="'+(owner?'К обзору':'Обновить')+'">'+ctx.icon(owner?'layout-dashboard':'refresh-cw',18)+'<span>'+(owner?'К обзору':'Обновить')+'</span></button>'+(ctx.crew.passwordLogin?window.AtlasAccess.exit(ctx.icon,'auth-dr'):'')+'</div>';
 function bindHead(){q('.dr-return').onclick=()=>owner?ctx.go('overview'):navigator.onLine===false?ctx.toast('Устройство без связи'):location.reload()}
 function drawCar(car){
  portrait?.pause();
  const host=q('.dr-van');if(!host||!window.fleetModels)return;
  const model=window.fleetModels.resolve(car.model).model;
  if(model)portrait=window.fleetModels.portrait(host,model,true);
  else host.innerHTML='<img class="dr-logo" src="/dewalla.svg" alt="Dewalla">';
 }
 function setup(){
  const fleet=owner?ctx.cars:[];let car=fleet.find(c=>c.id===previewId)||fleet[0];
  directory=JSON.stringify(fleet.map(c=>[c.id,c.plate,c.model]));
  page.innerHTML='<div class="dr-setup">'+head()+'<div class="dr-board"><div class="dr-identity"><h2>Кабинет водителя</h2>'+icon('scan')+'</div><div class="dr-model"><div class="dr-van"></div></div>'+
   (car?'<div class="dr-row dr-caption"><strong>'+esc(car.model)+'</strong><b>'+esc(car.plate)+'</b></div>':'')+
   (fleet.length>1?'<div class="dr-options">'+fleet.map(c=>'<button aria-pressed="'+(car.id===c.id)+'">'+esc(c.plate)+'</button>').join('')+'</div>':'')+
   '<p>'+(owner?'Привяжите водителя к машине. Он сможет отправлять снимки одометра, открывать и закрывать смены и видеть остаток квоты.':'Попросите владельца привязать ваш аккаунт к машине.')+'</p>'+
   (owner?'<button class="dr-primary">'+icon('user')+'Добавить водителя</button>':'')+'</div></div>';
  bindHead();
  if(car)drawCar(car);else q('.dr-model').innerHTML='<img class="dr-logo" src="/dewalla.svg" alt="Dewalla">';
  if(owner)q('.dr-primary').onclick=()=>ctx.go('shifts',{panel:'drivers',create:'1',car:car?.id||''});
  const opts=page.querySelectorAll('.dr-options button');
  opts.forEach((b,i)=>b.onclick=()=>{
   car=fleet[i];previewId=car.id;opts.forEach(btn=>btn.setAttribute('aria-pressed',String(btn===b)));
   q('.dr-caption strong').textContent=car.model;q('.dr-caption b').textContent=car.plate;drawCar(car);
  });
 }
 function cardQuota(driver){
  const cached=quotaCache.get(driver.id);
  return cached?.value===undefined?driver.quota:cached.value;
 }
 async function updateQuota(driver){
  const imported=owner&&ownerQuota(ctx.data,driver),old=quotaCache.get(driver.id);
  lastReport=ctx.data.synced_at;
  if(!imported&&(!old||old.expires<Date.now())&&navigator.onLine!==false){
   quotaCache.set(driver.id,{value:old?.value,expires:Date.now()+60000});
   try{
    const resp=await fetch('/api/quota?driverId='+encodeURIComponent(driver.id),{headers:{'x-fleet-view':'1'},cache:'no-store',signal:signal.signal});
    if(!resp.ok)return;
    const {quota:value}=await resp.json();quotaCache.set(driver.id,{value,expires:Date.now()+120000});
   }catch{return}
  }
  if(!stopped&&current()?.id===driver.id&&q('.dr-quota'))q('.dr-quota').outerHTML=quota(imported||cardQuota(driver));
 }

 function show(){
  if(stopped||opened)return;
  if(!current()){setup();return}
  const driver=current(),mounted=q('.dr-board .dr-van canvas');
  if(mounted?.tagName==='CANVAS')page.classList.add('dr-steady');
  const {active,last,rows,local,start}=progress(ctx.crew.shifts||[],queue,driver);
  const noteKey=routeKey(userId,driver,(active||start)?.at);
  const routeShift=rows.find(row=>routeKey(userId,driver,row.start.at)===noteKey&&row.vehicleId===driver.vehicleId);
  const routeConnected=ctx.crew.driverEventVersion===1;
  let route=[],routeUnavailable=false;
  try{route=routeItems(localStorage,noteKey)}catch{routeUnavailable=true}
  route=mergeRoute(route,routeShift?.driverEvents);
  const canMark=!!(ready&&noteKey&&active&&!driver.disabled&&!routeUnavailable);
  const month=ctx.day(Date.now()).slice(0,7),n=rows.filter(s=>s.end&&ctx.day(s.start.at).slice(0,7)===month);
  const total=shiftMileage(n);
  const held=local.length>0;
  const timeText=active?(local.includes(active)?'Начало на устройстве · '+time(active.at):
    ctx.day(active.at)===ctx.day(Date.now())?'Начало в '+time(active.at):stamp(active.at)):
    local.some(p=>p.action==='end')?'Завершение ожидает отправки':'Смена не открыта';
  const selector=owner?'<div class="dr-control"><label>Режим владельца · запись в общий журнал<select aria-label="Водитель">'+
    assigned().map((d,i)=>'<option value="'+i+'"'+(d.id===driver.id?' selected':'')+'>'+esc(d.name)+' · '+esc(d.plate)+'</option>').join('')+
    '</select></label><button class="dr-link" data-profiles>Водители</button></div>':'';
  page.innerHTML=head()+selector+
   '<div class="dr-title"><div><h1>'+esc(driver.name)+'</h1><p>'+date(Date.now())+' · Баку</p></div>'+
   '<span class="dr-state'+(active?' live':'')+'">'+icon('time')+timeText+'</span></div>'+
   '<div class="dr-grid"><div class="dr-space"><div class="dr-board"><div class="dr-identity"><h2>'+esc(driver.model||'Автомобиль')+'</h2><b>'+esc(driver.plate)+'</b></div>'+
   '<div class="dr-model"><div class="dr-van"></div></div>'+
   '<div class="dr-row dr-reading"><div><small>'+(active?'Пробег на старте':'Последний пробег')+'</small><strong>'+(last?number(last.km)+' <span>км</span>':'—')+'</strong></div>'+
   '<div><small>'+(last?stamp(last.at):'Первая смена')+'</small>'+(last?.fuel!=null?'<small>Бак · '+number(last.fuel)+'%</small>':'')+'</div></div>'+
   '<div aria-live="polite" class="dr-feedback">'+(message?'<p>'+icon('check')+esc(message)+'</p>':'')+'</div>'+
   (held?'<div class="dr-saved"><b>На устройстве · '+local.length+'</b><p>'+(syncing?'Отправляем снимки…':esc(error||'Отправим, когда появится связь. Можно вернуться в кабинет позже.'))+'</p>'+
    (syncing?'':'<button class="dr-link" data-send>Отправить</button><button class="dr-link" data-pending>'+(fixRequest===local[0]?.requestId?'Исправить':'Просмотреть')+'</button>')+'</div>':'')+
   (driver.disabled&&!active?'<p>Профиль отключён</p>':'<button class="dr-primary" data-capture '+(!ready||syncing||held&&blocked?'disabled':'')+'>'+icon('camera')+(active?'Завершить смену':'Начать смену')+'</button>')+
   (!held&&(!driver.disabled||active)?'<small class="dr-guide">Снимите одометр на стоянке и подтвердите показания.</small>':'')+
   '</div>'+routeMarkup(route,canMark,routeUnavailable,routeConnected,routeShift?.routeGoals)+quota(cardQuota(driver))+'</div>'+
   '<div class="dr-space dr-history"><div class="dr-section"><h2>За этот месяц</h2><div class="dr-month"><div><small>Закрыто смен</small><strong>'+n.length+'</strong></div><div><small>Подтверждённый одометр</small><strong>'+(total.km===null?'—':number(total.km)+' <span>км</span>')+'</strong>'+
   (total.excluded?'<small>Не в итоге: '+total.excluded+'</small>':'')+'</div></div></div>'+
   '<div class="dr-section"><h2>Мои смены</h2><div class="dr-list">'+rows.slice(0,showing).map((s,i)=>
    '<button data-row="'+i+'" class="dr-event"><span><b>'+date(s.start.at)+'</b><small>'+time(s.start.at)+' – '+(s.end?(ctx.day(s.start.at)===ctx.day(s.end.at)?time(s.end.at):stamp(s.end.at)):'сейчас')+'</small></span>'+
    '<span><b>'+(s.end?number(s.end.km-s.start.km)+' км':'—')+'</b><small>'+esc(window.AtlasMetrics?.photoMatch(s)?'Пробег совпал':status[s.status]||'На проверке')+'</small></span>'+ctx.icon('chevron-right',17)+'</button>').join('')+
    (!rows.length?'<p class="dr-intro">'+icon('scan')+'<span>Сфотографируйте одометр в начале и конце смены. Здесь сохранятся снимки и пробег за каждый день.</span></p>':'')+
    (rows.length>showing?'<button data-more class="dr-link">Ещё смены</button>':'')+'</div></div></div></div>';
  bindHead();
  const bind=(sel,fn)=>{const el=q(sel);if(el)el.onclick=fn};
  bind('[data-profiles]',()=>ctx.go('shifts',{panel:'drivers'}));
  if(owner)q('select').onchange=e=>ctx.go('driver',{driver:assigned()[+e.target.value].id});
  bind('[data-capture]',()=>capture(driver,active,last));
  bind('[data-send]',()=>navigator.onLine===false?ctx.toast('Отправим, когда появится связь'):sync());
  bind('[data-pending]',()=>outbox(local));
  bind('[data-more]',()=>{showing+=20;show()});
  bind('[data-route-retry]',()=>navigator.onLine===false?ctx.toast('Пометки сохранены. Нет связи.'):syncRoute());
  for(const btn of page.querySelectorAll('[data-route-arrival]'))btn.onclick=()=>routeSheet(driver,noteKey,btn.dataset.routeArrival);
  for(const btn of page.querySelectorAll('[data-route-delivery]'))btn.onclick=()=>routeSheet(driver,noteKey,'delivery',route.find(r=>r.id===btn.dataset.routeDelivery));
  for(const btn of page.querySelectorAll('[data-row]'))btn.onclick=()=>details(rows[+btn.dataset.row]);
  if(mounted?.tagName==='CANVAS')q('.dr-van').append(mounted);else drawCar(driver);
  updateQuota(driver);
 }
 function sheet(title,refresh=false){
  opened=true;const lastFocus=document.activeElement;
  dialog=document.createElement('dialog');dialog.className='dr-sheet';dialog.setAttribute('aria-label',title);
  dialog.innerHTML='<div class="dr-row dr-heading"><h2>'+esc(title)+'</h2><button class="dr-x" aria-label="Закрыть">'+icon('close')+'</button></div><div class="dr-body"></div>';
  page.append(dialog);dialog.querySelector('.dr-x').onclick=()=>dialog.close();
  dialog.onclose=()=>{
   dialog.remove();release();opened=false;
   if(!stopped){
    if(refresh)show();
    if(lastFocus?.isConnected)lastFocus.focus({preventScroll:true});else q('[data-capture]')?.focus?.({preventScroll:true});
    if(queue.length&&!error)sync();else syncRoute();
   }
  };
  dialog.showModal();return dialog.querySelector('.dr-body');
 }
 function routeSheet(driver,key,place,point){
  const delivering=place==='delivery';
  if(delivering&&!point)return;
  const title=delivering?'Отметить доставку':place==='warehouse'?'Прибытие на склад':'Прибытие к клиенту';
  const box=sheet(title,true),popup=dialog,requestId=crypto.randomUUID();
  const connected=ctx.crew.driverEventVersion===1;
  const state=connected&&(!delivering||point.arrivalState==='accepted'||point.arrivalState==='pending')?'pending':'local';
  box.innerHTML='<form><p>'+(state==='pending'?'При отсутствии связи пометка будет ждать отправки.':
   'Пометка сохранится только в этом браузере. В общий журнал она не отправляется.')+'</p>'+
   (owner?'<p>Запись от имени владельца, не отметка водителя.</p>':'')+
   (delivering?'<p>Точка '+esc(point.code)+'</p>':
    place==='client'?'<label>Номер точки или заказа<input class="dr-input" name="pointCode" maxlength="48" autocomplete="off" required placeholder="Например, 1042"></label><small>Без имени клиента, адреса и телефона.</small>':'')+
   (state==='pending'&&!owner?'<label class="dr-verify"><input type="checkbox" name="attachLocation">Добавить текущую геопозицию (если доступна)</label>':'')+
   '<p class="dr-error" role="alert"></p><button class="dr-primary" type="submit">'+(delivering?'Сохранить доставку':'Сохранить прибытие')+'</button></form>';
  const form=box.querySelector('form'),button=form.querySelector('button'),warning=form.querySelector('[role="alert"]');
  form.onsubmit=async e=>{
   e.preventDefault();if(button.disabled||!form.reportValidity())return;
   button.disabled=true;
   const item={id:requestId,at:new Date().toISOString(),place,action:delivering?'deliver':'arrive',state,source:owner?'owner_statement':'driver_statement',
    pointId:point?.id,code:form.elements.pointCode?.value};
   const priorText=button.textContent;button.textContent='Сохраняем…';
   if(form.elements.attachLocation?.checked)item.location=await locationOnce();
   const write=()=>{
    const {active,rows:shifts}=progress(ctx.crew.shifts||[],queue,driver);
    if(stopped||!popup.isConnected||!active||key!==routeKey(userId,current(),active.at)||current()?.disabled)
     throw Error('Смена изменилась. Откройте пометку заново.');
    const shift=shifts.find(row=>routeKey(userId,driver,row.start.at)===key&&row.vehicleId===driver.vehicleId);
    const rows=routeItems(localStorage,key),merged=mergeRoute(rows,shift?.driverEvents),next=markRoute(merged,item);
    if(next!==merged){
     const changed=delivering?next.find(r=>r.id===item.pointId):next.at(-1);
     localStorage.setItem(key,JSON.stringify([...rows.filter(r=>r.id!==changed.id),changed]));
    }
   };
   try{
    await inRouteStorage(key,write);
    if(popup.isConnected)popup.close();
   }catch(ex){
    if(!popup.isConnected)return;
    warning.textContent=ex instanceof DOMException?'Не удалось сохранить на устройстве. Разрешите локальное хранение или освободите место.':ex.message;
    button.disabled=false;button.textContent=priorText;
   }
  };
 }
 function zoom(url){
  const full=document.createElement('dialog');full.className='dr-zoom';full.setAttribute('aria-label','Фото одометра');
  full.innerHTML='<button aria-label="Закрыть снимок" class="dr-x">'+icon('close')+'</button><img alt="Фото одометра" src="'+esc(url)+'">';
  dialog.append(full);full.onclick=()=>full.close();full.onclose=()=>full.remove();full.showModal();
 }
 async function thumb(host,p){
  try{
   const blob=await ctx.photo(p.photo);
   if(!host.isConnected||stopped)return;
   const url=URL.createObjectURL(blob);urls.add(url);
   host.innerHTML='<img src="'+url+'" alt="Фото одометра">'+icon('expand');host.onclick=()=>zoom(url);
  }catch{host.textContent='Не удалось загрузить фото';host.disabled=true}
 }
 function details(shift){
  const box=sheet('Смена · '+date(shift.start.at)),frames=[shift.start,shift.end].filter(Boolean);
  box.innerHTML='<div class="dr-frame">'+frames.map((p,i)=>'<div><small>'+(i?'Конец':'Начало')+' · '+stamp(p.at)+'</small><strong>'+number(p.km)+' км</strong>'+
    (p.scan?'<small>С фото · '+number(p.scan.km)+' км'+(p.scan.km!==p.km?' · исправлено':p.scan.automatic?' · авто':' · проверено')+'</small>':'')+
    (p.fuel!=null?'<small>Бак · '+number(p.fuel)+'%</small>':'')+'<button class="dr-thumb" aria-label="Увеличить фото одометра">Загрузка…</button></div>').join('')+'</div>'+
    '<p>'+esc(window.AtlasMetrics?.photoMatch(shift)?'Пробег совпал с GPS':status[shift.status]||'')+'</p>'+
    (shift.end?'<div class="dr-row"><span>По одометру</span><strong>'+number(shift.end.km-shift.start.km)+' км</strong></div>':'')+
    (Number.isFinite(shift.gpsKm)?'<div class="dr-row"><span>GPS · покрытие '+number(shift.gpsCoverage)+'%</span><strong>'+number(shift.gpsKm)+' км</strong></div>':'')+
    (shift.start.note?'<p>Пояснение к пробегу · '+esc(shift.start.note)+'</p>':'')+
    (shift.note?'<p>'+esc(shift.note)+'</p>':'')+(owner?'<button class="dr-link">Сверить смену</button>':'');
  box.querySelectorAll('.dr-thumb').forEach((el,i)=>thumb(el,frames[i]));
  const profile=current(),key=routeKey(userId,profile,shift.start.at);
  let localRoute=[];
  try{if(key&&shift.vehicleId===profile?.vehicleId)localRoute=routeItems(localStorage,key)}catch{}
  const trip=mergeRoute(localRoute,shift.driverEvents);
  if(trip.length)box.insertAdjacentHTML('beforeend',routeMarkup(trip,false,false,ctx.crew.driverEventVersion===1,shift.routeGoals));
  if(owner)box.querySelector('.dr-link').onclick=()=>ctx.go('shifts',{shift:shift.id});
 }
 function outbox(items){
  const box=sheet('Не отправлено',true);
  box.innerHTML='<p>Снимки хранятся на этом устройстве до успешной отправки.</p>'+
    items.map(p=>'<div class="dr-row"><button class="dr-thumb"><img alt="Фото одометра" src="'+esc(p.photo)+'"></button>'+
    '<div><small>'+(p.action==='start'?'Начало':'Конец')+' · '+stamp(p.at)+'</small><b>'+number(p.km)+' км</b></div></div>').join('')+
    (fixRequest===items[0]?.requestId?'<form class="dr-fix"><p>'+esc(error)+'</p><label>Пробег, км'+
    '<input class="dr-input" name="corrected" inputmode="numeric" pattern="[0-9]{1,7}" required maxlength="7" value="'+items[0].km+'"></label>'+
    (items[0].action==='start'?'<label>Причина уменьшения пробега<input class="dr-input" name="reason" maxlength="1000" placeholder="Если показания верны"></label>':'')+
    '<label class="dr-verify"><input type="checkbox" required>Показания сверены с фото</label>'+
    '<button class="dr-primary" type="submit">Сохранить и повторить</button><small role="alert"></small></form>':'')+
    '<button class="dr-link">Удалить неотправленные снимки</button>';
  box.querySelectorAll('.dr-thumb').forEach((el,i)=>el.onclick=()=>zoom(items[i].photo));
  const fix=box.querySelector('.dr-fix');
  if(fix)fix.onsubmit=async e=>{
   e.preventDefault();
   const item=items[0],km=Number(fix.elements.corrected.value),note=fix.elements.reason?.value.trim();
   const warning=fix.querySelector('small');
   if(km===item.km&&!note){warning.textContent='Исправьте пробег'+(item.action==='start'?' или укажите причину.':'.');return}
   const updated={...item,km,...(item.scan?{scan:{...item.scan,automatic:false}}:{}),...(item.action==='start'?{note}:{} )};
   const popup=dialog;fix.inert=true;discard.disabled=true;
   try{
    await pending(userId,'save',updated);
    Object.assign(item,updated);error='';blocked=false;fixRequest=null;popup.close();
   }catch{warning.textContent='Не удалось сохранить. Повторите ещё раз.';fix.inert=false;discard.disabled=false}
  };
  const discard=box.querySelector('.dr-link');
  discard.onclick=()=>{
   discard.textContent='Подтвердить удаление с устройства';
   discard.onclick=async()=>{
    discard.disabled=true;
    try{
     for(const item of items){await pending(userId,'delete',item);queue=queue.filter(row=>row.requestId!==item.requestId)}
     error='';dialog.close();
    }catch{discard.disabled=false;discard.textContent='Не удалось удалить. Повторить'}
   };
  };
 }
 async function submitReading(item){
  await ctx.post(item);
  if(owner&&item.action==='end'&&window.AtlasShifts?.sync){
   const s=ctx.crew.shifts.find(row=>row.driverId===item.driverId&&row.end?.at===item.at);
   if(s&&s.gpsKm==null&&/^\d{1,15}$/.test(s.vehicleId)){
    window.AtlasShifts.sync(ctx,s.id).then(n=>{if(n)show()}).catch(()=>{});
   }
  }
 }

 function capture(driver,active,last){
  message='';
  const box=sheet(active?'Завершить смену':'Начать смену',true);
  box.innerHTML='<form><p class="dr-info">'+esc(driver.name)+' · '+esc(driver.plate)+(owner?' · От имени владельца':'')+'</p>'+
    '<div class="dr-preview"><button type="button" class="dr-image" disabled>'+icon('scan')+'<span>Снимите одометр целиком, без бликов. В кадре должны быть видны все цифры общего пробега.</span></button></div>'+
    '<div class="dr-choices"><button type="button" data-pick="camera">'+icon('camera')+'Снять фото</button>'+
    '<button type="button" data-pick="gallery">'+icon('gallery')+'Из галереи</button></div>'+
    '<small class="dr-origin">Время смены фиксируется при выборе снимка. Снимайте приборную панель на стоянке.</small>'+
    '<input type="file" name="camera" capture="environment" accept="image/*" hidden>'+
    '<input type="file" name="gallery" accept="image/*" hidden>'+
    '<div class="dr-change" hidden><div class="dr-readout" role="status"></div>'+
    '<canvas class="dr-detail" hidden aria-label="Строка общего пробега"></canvas><div class="dr-row"><label for="dr-km">Общий пробег, км</label><small class="dr-when"></small></div>'+
    '<input class="dr-input" id="dr-km" inputmode="numeric" name="reading" placeholder="0" autocomplete="off" required maxlength="7" pattern="[0-9]{1,7}">'+
    '<small class="dr-ocr" aria-live="polite"></small><div class="dr-hits"></div><button type="button" class="dr-link dr-manual">Ввести вручную по снимку</button>'+
    (last?'<div class="dr-row dr-reference"><small>'+(active?'На старте':'Последний пробег')+' · '+number(last.km)+' км</small><b></b></div>':'')+
    (!active?'<label class="dr-reason" hidden>Пробег меньше предыдущего. Проверьте цифры или укажите причину.'+
      '<input class="dr-input" name="reason" maxlength="1000" placeholder="Причина изменения пробега"></label>':'')+
    '<button type="button" class="dr-adjust">'+icon('scan')+'Выделить строку пробега</button>'+
    '<details class="dr-extra"><summary>Указать топливо в баке</summary><label class="dr-fuel">Топливо в баке, % <small>По желанию</small>'+
    '<input class="dr-input" name="fuel" type="number" inputmode="numeric" min="0" max="100" step="1" placeholder="0 – 100"></label></details>'+
    '<label class="dr-verify"><input type="checkbox" name="ok" required>Показания сверены с фото</label>'+
    '<div class="dr-confirm"><button class="dr-primary" type="submit">'+icon('check')+(active?'Завершить смену':'Начать смену')+'</button></div></div>'+
    '<p class="dr-error" role="alert"></p></form>';
  const find=s=>box.querySelector(s),form=find('form'),{reading,fuel,ok}=form.elements,image=find('.dr-image');
  const note=find('.dr-ocr'),hits=find('.dr-hits'),err=find('.dr-error');
  const reason=form.elements.reason,detail=find('.dr-detail'),adjust=find('.dr-adjust');
  let data='',at='',submission='',revision=0,saving=false,scanner=null,crop=null,suggestedRect=null,typed=false,serverReason=false;
  const output=find('.dr-readout'),verify=find('.dr-verify'),extra=find('.dr-extra');
  let seen=null,automatic=false,gps=Promise.resolve(null),gpsTask;
  function verification(auto=false){
   find('[type=submit]').disabled=false;
   automatic=auto;verify.hidden=false;ok.required=true;ok.checked=false;
   form.classList.toggle('dr-auto',auto);
  }
  async function distance(at){
   if(!active||navigator.onLine===false)return null;
   const ctrl=new AbortController();gpsTask=ctrl;
   const timer=setTimeout(()=>ctrl.abort(),2800);
   try{
    const path='/api/shift-distance?'+new URLSearchParams({driverId:driver.id,at});
    const response=await fetch(path,{headers:{'x-fleet-view':'1'},cache:'no-store',signal:ctrl.signal});
    if(!response.ok)return null;
    const result=await response.json();
    return Date.parse(result.startAt)===Date.parse(active.at)?result.estimate:null;
   }catch{return null}finally{clearTimeout(timer)}
  }
  const cancel=()=>{scanner?.abort();scanner=null;image.classList.remove('dr-scanning')};
  dialog.addEventListener('close',()=>{cancel();gpsTask?.abort();revision++},{once:true});
  function requireNote(show){
   if(!reason)return;
   reason.required=show;find('.dr-reason').hidden=!show;
   reason.setCustomValidity(show&&!reason.value.trim()?'Укажите причину уменьшения пробега.':'');
  }
  if(reason)reason.oninput=()=>{ok.checked=false;requireNote(true)};
  function updateInfo(){
   if(!last){requireNote(serverReason);return}
   const val=reading.value,diff=val===''?null:Number(val)-last.km,b=find('.dr-reference b');
   b.textContent=!Number.isFinite(diff)?'':(diff>0?'+':'')+number(diff)+' км';
   b.classList.toggle('dr-error',diff<0);
   requireNote(serverReason||diff<0);
   reading.setCustomValidity(active&&diff<0?'Пробег меньше начального. Проверьте цифры.':'');
  }
  reading.oninput=()=>{
   typed=true;verification();cancel();serverReason=false;updateInfo();
   if(!seen)output.textContent='Ручной ввод';
   note.textContent='Сверьте общий пробег с фото.';
  };
  find('.dr-manual').onclick=()=>{
   typed=true;cancel();verification();reading.focus();reading.select();
   note.textContent='Введите цифры и подтвердите их по фото.';
  };
  ok.onchange=()=>{if(ok.checked){cancel();note.textContent='Вы подтвердили показания.'}else note.textContent='Сверьте общий пробег с фото.'};
  fuel.oninvalid=()=>{extra.open=true};image.onclick=()=>zoom(data);
  async function pick(file){
   if(!file||saving)return;
   dialog.scrollTop=0;
   const rev=++revision,alive=()=>!stopped&&rev===revision&&box.isConnected;
   cancel();gpsTask?.abort();verification();seen=null;extra.open=false;form.classList.remove('has-photo');crop=null;suggestedRect=null;typed=false;serverReason=false;detail.hidden=true;if(reason)reason.value='';
   ok.checked=false;err.textContent='';reading.value='';fuel.value='';data='';
   at=new Date().toISOString();submission=crypto.randomUUID();
   find('[data-pick=camera]').innerHTML=icon('camera')+'Снять фото';find('.dr-change').hidden=true;image.disabled=true;image.innerHTML='<span>Подготовка снимка…</span>';
   try{const encoded=await jpeg(file);if(!alive())return;data=encoded}
   catch(e){if(alive()){image.textContent='Выберите снимок';err.textContent=e.message}return}
   gps=distance(at);form.classList.add('has-photo');find('[data-pick=camera]').innerHTML=icon('camera')+'Переснять';
   image.disabled=false;
   image.innerHTML='<img alt="Ваше фото одометра" src="'+data+'">'+icon('expand');
   find('.dr-change').hidden=false;find('.dr-when').textContent=stamp(at);
   updateInfo();scan(null);
  }
  adjust.onclick=()=>selectRow(dialog,data,crop||suggestedRect,scan);
  async function scan(region){
   cancel();crop=region;suggestedRect=null;
   // Both crop and whole-image rescans supersede earlier manual edits.
   typed=false;
   verification();verify.hidden=true;find('[type=submit]').disabled=true;
   seen=null;output.textContent='Читаем одометр…';reading.value='';
   ok.checked=false;hits.replaceChildren();updateInfo();
   const control=new AbortController();scanner=control;
   const alive=()=>!stopped&&!saving&&!control.signal.aborted&&box.isConnected&&!ok.checked;
   detail.hidden=!crop;
   if(crop)paintDetail(detail,image.querySelector('img'),crop);
   note.textContent='Ищем общий пробег на устройстве…';image.classList.add('dr-scanning');
   let candidates=[];
   function showRow(candidate){
    suggestedRect=candidate?.selection;
    if(!crop&&suggestedRect){
     detail.hidden=false;paintDetail(detail,image.querySelector('img'),suggestedRect);
    }
   }
   function options(list){
    hits.replaceChildren();
    for(const c of list){
     const btn=document.createElement('button');btn.type='button';btn.textContent=number(c.km)+' км';
     btn.onclick=()=>{
      cancel();showRow(c);verification();seen=c;output.textContent='Выбрано с фото · '+number(c.km)+' км';typed=true;reading.value=String(c.km);ok.checked=false;serverReason=false;updateInfo();
      note.textContent='Сверьте выбранный вариант с фото.';
     };hits.append(btn);
    }
   }
   try{
    candidates=await window.AtlasOdometer.read(data,{crop,last:last?.km,signal:control.signal,progress:list=>{
     if(!alive())return;
     options(list);
     note.textContent=list.length?'Проверяем варианты… Можно выбрать показание или ввести своё.':'Проверяем цифры… Можно выделить строку или ввести пробег.';
    }});
   }catch{/* The full image and manual input stay available if OCR is offline. */}
   if(!alive())return;
   image.classList.remove('dr-scanning');
   const suggested=candidates[0];showRow(suggested);seen=suggested;
   output.textContent=suggested?'На фото · '+number(suggested.km)+' км':'Пробег не распознан';
   if(suggested&&!typed)reading.value=String(suggested.km);
   updateInfo();
   if(active&&suggested)note.textContent='Сравниваем с GPS…';
   const estimate=active&&suggested?await gps:null;
   if(!alive()||typed)return;
   scanner=null;
   const verdict=window.AtlasOdometer?.assess?.(suggested,last,at,active,estimate);
   verification(!!verdict?.auto);
   note.textContent=verdict?.reason||'Проверьте цифры по фото.';
   options(candidates.slice(1));
  }
  box.querySelectorAll('[data-pick]').forEach(btn=>{
   const file=form.elements[btn.dataset.pick];btn.onclick=()=>{file.value='';file.click()};file.onchange=()=>pick(file.files[0]);
  });
  if(!owner&&window.matchMedia('(pointer:coarse)').matches)form.elements.camera.click();
  form.onsubmit=async e=>{
   e.preventDefault();if(saving||!ok.checked||!form.reportValidity()||!data)return;
   saving=true;cancel();
   const item={requestId:submission,viewerId:userId,action:active?'end':'start',driverId:driver.id,vehicleId:driver.vehicleId,
    at,photo:data,km:Number(reading.value),fuel:fuel.value!==''?Number(fuel.value):null};
   if(seen)item.scan={km:seen.km,automatic};
   if(reason?.required&&reason.value.trim())item.note=reason.value.trim();
   if(active){
    const row=ctx.crew.shifts.find(s=>!s.end&&s.driverId===driver.id&&s.start.at===active.at);
    if(row)item.id=row.id;
   }
   err.textContent='';
   const popup=dialog;popup.oncancel=ev=>ev.preventDefault();popup.querySelector('.dr-x').disabled=true;form.inert=true;
   const submit=find('[type="submit"]'),saved=submit.innerHTML;
   submit.textContent='Сохраняем показания…';
   try{
    const stored=await pending(userId,'save',item).catch(()=>false);
    if(stored){
     queue.push(item);error='';
     if(navigator.onLine===false)message='Снимок сохранён на устройстве';
    }else{
     if(navigator.onLine===false||queue.some(p=>p.driverId===driver.id))throw Error('Не хватает места');
     await submitReading(item);message=active?'Смена завершена':'Смена открыта';
    }
    if(!stopped)popup.close();
   }catch(ex){
    popup.oncancel=null;popup.querySelector('.dr-x').disabled=false;form.inert=false;saving=false;submit.innerHTML=saved;
    if(ex.code==='ODOMETER'){verification();if(reason){serverReason=true;requireNote(true);reason.focus()}else reading.focus()}
    err.textContent=ex.code?ex.message:'Не удалось сохранить снимок. Проверьте подключение и свободное место. Оставьте окно открытым и повторите.';
   }
  };
 }
 async function syncRoute(){
  if(stopped||opened||syncing||!ready||ctx.crew.driverEventVersion!==1||navigator.onLine===false)return;
  if(routeSyncing){routeAgain=true;return}
  const driver=current();if(!driver||driver.disabled)return;
  routeSyncing=true;
  let attempted=false;
  try{
   for(const shift of ctx.crew.shifts||[]){
    if(stopped||shift.driverId!==driver.id||shift.vehicleId!==driver.vehicleId)continue;
    const key=routeKey(userId,driver,shift.start.at);if(!key)continue;
    let rows;try{rows=routeItems(localStorage,key)}catch{continue}
    let events=shift.driverEvents||[];
    for(const entry of routePayloads(rows,driver.id,shift.id)){
     if(stopped)break;
     if(entry.eventType==='delivery'&&!events.some(e=>accepted(e)&&e.eventType==='arrival'&&e.requestId===entry.arrivalId))continue;
     const item={...entry,viewerId:userId};
     attempted=true;
     let state;
     try{
      if(!routeAck(events,item)){
       const result=await ctx.post(item);
       events=result?.shifts?.find(row=>row.id===shift.id)?.driverEvents||[];
      }
      if(!routeAck(events,item))return;
      state='accepted';
     }catch(ex){
      if(!routeReject.has(ex.code))return;
      state='rejected';
     }
     await inRouteStorage(key,()=>{
      const latest=routeItems(localStorage,key);
      const next=setRouteState(latest,item,state).filter(r=>r.arrivalState!=='accepted'||
       (r.deliveryId&&r.deliveryState!=='accepted'));
      if(next.length)localStorage.setItem(key,JSON.stringify(next));else localStorage.removeItem(key);
     });
    }
   }
  }catch{/* Saved entries stay queued if device storage becomes unavailable. */}
  finally{
   routeSyncing=false;if(attempted)show();
   if(routeAgain){routeAgain=false;queueMicrotask(syncRoute)}
  }
 }
 async function sync(){
  if(stopped||opened||syncing||!ready||!queue.length||navigator.onLine===false)return;
  const driver=current();if(!driver)return;
  const pendingHere=queue.filter(p=>p.driverId===driver.id);if(!pendingHere.length)return;
  syncing=true;blocked=false;error='';show();
  try{
   for(const item of pendingHere){
    if(stopped)break;
    if(item.vehicleId!==driver.vehicleId)throw Object.assign(Error('В профиле другая машина. Уточните привязку у администратора.'),{code:'VEHICLE'});
    await submitReading(item);
    await pending(userId,'delete',item);queue=queue.filter(p=>p.requestId!==item.requestId);
    message=item.action==='start'?'Смена открыта':'Смена завершена';
   }
  }catch(ex){
   fixRequest=ex.code==='ODOMETER'?queue.find(p=>p.driverId===driver.id)?.requestId:null;
   blocked=!!ex.code&&!['STORAGE','BUSY','NETWORK','TIMEOUT','CONNECTION'].includes(ex.code);
   error=ex.code?ex.message:'Снимок сохранён. Не удалось связаться с сервером.';
  }finally{
   syncing=false;show();syncRoute();
   if(message){clearTimeout(timer);timer=setTimeout(()=>{message='';if(!stopped&&q('.dr-feedback'))q('.dr-feedback').textContent=''},6000)}
  }
 }
 const onResume=()=>{if(!document.hidden){if(current())updateQuota(current());if(queue.length)sync();else syncRoute()}};
 if(owner)window.addEventListener('dewalla-snapshot',()=>queueMicrotask(()=>{
  if(stopped)return;
  if(!current()){if(directory!==JSON.stringify(ctx.cars.map(c=>[c.id,c.plate,c.model])))setup()}
  else if(lastReport!==ctx.data.synced_at)updateQuota(current());
 }),{signal:signal.signal});
 window.addEventListener('online',()=>{if(queue.length)sync();else syncRoute()},{signal:signal.signal});
 window.addEventListener('storage',e=>{
  const d=current();if(!d||opened)return;
  const {active,start}=progress(ctx.crew.shifts||[],queue,d);
  if(e.key&&e.key===routeKey(userId,d,(active||start)?.at))show();
 },{signal:signal.signal});
 document.addEventListener('visibilitychange',onResume,{signal:signal.signal});
 const theme=new MutationObserver(()=>portrait?.refresh());theme.observe(document.documentElement,{attributes:true,attributeFilter:['class']});
 show();
 pending(userId,'list').then(items=>{queue=items}).catch(()=>{}).finally(()=>{
  if(stopped)return;ready=true;
  show();if(queue.some(p=>p.driverId===current()?.id))sync();else syncRoute();
 });
 return ()=>{
  stopped=true;signal.abort();theme.disconnect();clearTimeout(timer);portrait?.pause();release();dialog?.close();page.remove();
 };
}
host.AtlasDriver=Object.freeze({mount});
if(typeof module!=='undefined'&&module.exports)module.exports={routeKey,routeItems,markRoute,shiftMileage,routeMarkup,mergeRoute,routePayloads,routeAck,validFix,setRouteState};
})(typeof window==='undefined'?globalThis:window);
