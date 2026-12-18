// Private R2 store, conditional writes and immutable first owner key.
const base='crew/v1/', OWNER=base+'owner', LEDGER=base+'records', owners=new WeakMap();
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
  'Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer'};
const reply=(x,status=200)=>Response.json(x,{status,headers});
const iso=n=>new Date(n).toISOString();
const internalOwner='fleet:owner';
const plateLogin=v=>String(v||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
const norm=v=>String(v||'').toUpperCase().replace(/[-\s]/g,'');
class Notice extends Error {
  constructor(code,message,status){super(message);this.code=code;this.status=status;}
}
function check(ok,code,message,status=400){if(!ok)throw new Notice(code,message,status);}
function word(v,max=100,optional=false){
  const value=typeof v==='string'?v.trim():'';
  check((optional||value)&&value.length<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value),'FIELD','Проверьте длину и формат полей.');
  return value;
}
function amount(x,max,integer=false){
  check(Number.isFinite(x)&&x>=0&&x<=max&&(!integer||Number.isInteger(x)),'VALUE','Проверьте числовое значение.');
  return x;
}
const odo=v=>amount(v,9999999,true);
async function commit(bucket,key,value,onlyIf){
  for(let n=0;;n++)try{return await bucket.put(key,value,{onlyIf});}
  catch(e){
    if(n>=2||!(e?.status===429||/429|rate limit|too many requests/i.test(e?.message||'')))throw e;
    await new Promise(resolve=>setTimeout(resolve,1100*(n+1)));
  }
}
async function ownerId(bucket,bootstrap){
  if(owners.has(bucket))return owners.get(bucket);
  let row=await bucket.get(OWNER);
  if(!row&&(bucket.head?await bucket.head(LEDGER):await bucket.get(LEDGER))){
    row=await bucket.get(OWNER);
    if(!row)throw Error('Owner unavailable');
  }
  if(!row&&bootstrap){
    // Bootstrap on owner's first authenticated visit before the private Site is shared.
    const written=await commit(bucket,OWNER,bootstrap,{etagDoesNotMatch:'*'});
    if(written){owners.set(bucket,bootstrap);return bootstrap;}
    row=await bucket.get(OWNER);
    if(!row)throw Error('Owner unavailable');
  }
  if(!row)return null;
  const id=await row.text();
  if(!id)throw Error('Owner unavailable');
  owners.set(bucket,id);return id;
}
export async function fleetAccess(request,env,actor){
  // The trusted actor is passed by the server, never taken from HTTP metadata.
  if(actor!=null)return actor.role==='owner';
  const uid=request.headers.get('oai-authenticated-user-id');
  if(env.FLEET_LOCAL===true)return uid==='local';
  if(!env.BUCKET)return !env.ASSETS;
  try{const id=await ownerId(env.BUCKET);return !id||(id!==internalOwner&&uid===id);}catch{return false;}
}
async function body(request){
  check(/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||''),'CONTENT_TYPE','Ожидается JSON.',415);
  const large=()=>new Notice('TOO_LARGE','Уменьшите снимок до 1,5 МБ.',413);
  if(+request.headers.get('content-length')>2250000)throw large();
  const stream=request.body?.getReader(),decode=new TextDecoder();
  let text='',bytes=0;
  if(stream)while(true){
    const {value,done}=await stream.read();if(done)break;
    bytes+=value.length;
    if(bytes>2250000){await stream.cancel();throw large();}
    text+=decode.decode(value,{stream:true});
  }
  let obj;
  try{obj=JSON.parse(text+decode.decode());}catch{}
  check(obj&&typeof obj==='object'&&!Array.isArray(obj),'JSON','Проверьте данные отправки.');
  return obj;
}
// Validate and strip application/EXIF segments before storing camera frames.
async function image(uri){
  const valid=x=>check(x,'PHOTO','Выберите фотографию одометра в формате JPEG до 1,5 МБ.');
  const prefix='data:image/jpeg;base64,';
  valid(typeof uri==='string'&&uri.startsWith(prefix));
  let raw;
  try{raw=atob(uri.slice(prefix.length));}catch{valid(false);}
  valid(raw.length>60&&raw.length<=1572864);
  const bytes=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
  const u=i=>bytes[i]*256+bytes[i+1];
  valid(u(0)===0xffd8&&u(bytes.length-2)===0xffd9);
  let frame=false,scan=false,offset=2,used=2;
  while(offset+4<bytes.length){
    valid(bytes[offset]===255);
    const kind=bytes[offset+1],len=u(offset+2);
    valid(len>=2&&offset+2+len<=bytes.length);
    if([0xc0,0xc1,0xc2].includes(kind)){
      const w=u(offset+7),h=u(offset+5);
      valid(len>=8&&w>=16&&h>=16&&w*h<=20000000);
      frame=true;
    }
    if(kind===0xda){
      valid(frame);bytes.copyWithin(used,offset);used+=bytes.length-offset;scan=true;break;
    }
    if(!(kind>=0xe0&&kind<=0xef||kind===0xfe)){
      bytes.copyWithin(used,offset,offset+len+2);used+=len+2;
    }
    offset+=len+2;
  }
  valid(scan);
  const content=bytes.subarray(0,used);
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',content));
  return {id:Array.from(digest,x=>x.toString(16).padStart(2,'0')).join(''),content};
}
function scope(records,id,email,owner,actor){
  if(actor?.role==='driver'){
    const account=activeAccounts(records).find(a=>a&&a.driverId===actor.driverId&&a.login===actor.login&&a.vehicleId===actor.vehicleId);
    check(account,'FORBIDDEN','Доступ водителя отозван или машина изменилась.',403);
    const drivers=records.drivers.filter(d=>d.id===account.driverId);
    const shifts=records.shifts.filter(s=>s.driverId===account.driverId&&s.vehicleId===account.vehicleId&&plateLogin(s.plate)===account.login);
    return {role:'driver',passwordLogin:true,userId:id,drivers,shifts};
  }
  const admin=actor?.role==='owner'||(owner!==internalOwner&&id===owner);
  const accounts=actor&&admin?activeAccounts(records):[];
  const drivers=admin?(actor?records.drivers.map(d=>({...d,plateAccount:accounts.some(a=>a?.driverId===d.id)})):records.drivers):records.drivers.filter(d=>!d.disabled&&email&&d.email===email);
  const selected=new Set(drivers.map(d=>d.id));
  const shifts=admin?records.shifts:records.shifts.filter(s=>selected.has(s.driverId));
  return {role:admin?'owner':drivers.length?'driver':'pending',userId:id,drivers,shifts,...(actor?{passwordLogin:true}:{})};
}
// Quotas belong to the card provider. The crew ledger is never a quota source.
function quotaOf(d,report){
  const at=report?.synced_at;
  if(!Array.isArray(report?.cards)||typeof at!=='string'||!Number.isFinite(Date.parse(at)))return null;
  const origin=report.saved_source;
  // A file or pasted table can provide receipts, but no verified card limit.
  if(origin!=null&&!['auto','pc'].includes(origin))return null;
  const plate=norm(d.plate);
  if(!plate)return null;
  const cards=report.cards.filter(c=>norm(c?.vehicle_plate)===plate);
  if(cards.length!==1||!Array.isArray(cards[0].limits))return null;
  for(const period of ['monthLimit','weekLimit','dayLimit']){
    const matches=cards[0].limits.filter(q=>q?.period===period);
    if(!matches.length)continue;
    if(matches.length>1)return null;
    const {limit_value:limit,remaining,unit,spent}=matches[0];
    if(!Number.isFinite(limit)||limit<=0||!Number.isFinite(remaining)||remaining>limit||
       !['AZN','л'].includes(unit)||spent!=null&&(!Number.isFinite(spent)||spent<0||Math.abs(limit-spent-remaining)>.0001))continue;
    return {limit,remaining,unit:unit==='AZN'?'₼':'л',period,at,source:'LUKOIL',saved:!!(origin||report.saved_error)};
  }
  return null;
}
function view(data,report){
  const reading=e=>e?{at:e.at,km:e.km,fuel:e.fuel,photo:e.photo,receivedAt:e.receivedAt,...(e.scan?{scan:e.scan}:{}),...(e.note?{note:e.note}:{})}:null;
  // Whitelist the public driver shape: old per-profile overrides remain private.
  const profile=d=>({id:d.id,name:d.name,plate:d.plate,vehicleId:d.vehicleId,model:d.model,
    disabled:d.disabled,email:d.email,updatedAt:d.updatedAt,plateAccount:d.plateAccount,routeGoals:d.routeGoals||null,quota:quotaOf(d,report)});
  return {...data,...(data.role==='pending'?{}:{driverEventVersion:1}),drivers:data.drivers.map(profile),shifts:data.shifts.map(s=>({...s,start:reading(s.start),end:reading(s.end)}))};
}
function editDriver(records,input,stamp){
  const prev=input.id?records.drivers.find(d=>d.id===input.id):null;
  check(!input.id||prev,'DRIVER','Водитель не найден.',404);
  const info={...prev,...input};
  const vehicleId=word(String(info.vehicleId??''),96);
  check(/^[A-Za-z0-9._:-]+$/.test(vehicleId),'VEHICLE','Проверьте идентификатор машины.');
  const plate=word(info.plate,32);
  check(norm(plate).length>0,'PLATE','Укажите номер машины.');
  const email=word(info.email,254,true).toLowerCase();
  check(!email||/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),'EMAIL','Проверьте адрес электронной почты.');
  check(!email||!records.drivers.some(d=>d.id!==prev?.id&&d.email===email),'DUPLICATE_EMAIL','Этот адрес уже связан с водителем.',409);
  const changed=prev&&(vehicleId!==prev.vehicleId||norm(plate)!==norm(prev.plate));
  check(!changed||!records.shifts.some(s=>s.driverId===prev.id&&!s.end),'OPEN_SHIFT','Сначала закройте смену, затем смените автомобиль.',409);
  // Older clients submit null on all profile updates. Accept that as a no-op.
  check(input.quota==null&&input.manualQuota==null,'QUOTA_READONLY','Лимиты поступают только из LUKOIL.');
  if('disabled' in input)check(typeof input.disabled==='boolean','DISABLED','Проверьте состояние доступа.');
  let routeGoals=prev?.routeGoals||null;
  if('routeGoals' in input){
    const g=input.routeGoals;
    check(g===null||(g&&typeof g==='object'&&!Array.isArray(g)&&Object.keys(g).every(k=>['points','clients'].includes(k))),
      'ROUTE_GOALS','Проверьте цели по точкам и клиентам.');
    const target=v=>v==null?null:(check(Number.isSafeInteger(v)&&v>=1&&v<=100,'ROUTE_GOALS','Цель должна быть от 1 до 100.'),v);
    routeGoals=g?{points:target(g.points),clients:target(g.clients)}:null;
    if(routeGoals&&routeGoals.points===null&&routeGoals.clients===null)routeGoals=null;
  }
  const driver={...prev,id:prev?.id||crypto.randomUUID(),vehicleId,plate,email,name:word(info.name,90),model:word(info.model,90),disabled:info.disabled===true,updatedAt:stamp,routeGoals};
  if(prev){
    records.assignments.push({at:stamp,before:prev});
    records.drivers[records.drivers.indexOf(prev)]=driver;
  }else records.drivers.push(driver);
}
const summary=s=>({status:s.status,startKm:s.start.km,endKm:s.end?.km??null,note:s.note,gpsKm:s.gpsKm??null,gpsCoverage:s.gpsCoverage??null});
function history(s,action,role,stamp,previous){
  s.history.push({action,role,at:stamp,...summary(s),...(action==='start'&&s.start.note?{note:s.start.note}:{}),previous});
}
function capture(records,data,input,pic,now){
  const {action,driverId,requestId}=input;
  const driver=data.drivers.find(d=>d.id===driverId);
  check(driver,'FORBIDDEN','Нет доступа к профилю водителя.',403);
  check(typeof requestId==='string'&&/^[a-zA-Z0-9_.:-]{6,120}$/.test(requestId),'REQUEST_ID','Нужен уникальный идентификатор отправки.');
  const km=odo(input.km),fuel=input.fuel==null?null:amount(input.fuel,100);
  const note=action==='start'?word(input.note,1000,true):'';
  const row=records.shifts.find(s=>s.driverId===driverId&&(s.start.requestId===requestId||s.end?.requestId===requestId));
  if(row){
    const prev=row[action];
    check(prev?.requestId===requestId&&prev.photo===pic.id&&Date.parse(prev.at)===Date.parse(input.at)&&prev.originalKm===km&&prev.fuel===fuel&&(prev.note||'')===note,
      'REQUEST_CONFLICT','Идентификатор отправки уже использован.',409);
    return false;
  }
  check(input.vehicleId==null||String(input.vehicleId)===driver.vehicleId,'ASSIGNMENT','Назначение машины изменилось. Обратитесь к владельцу.',409);
  const n=Date.parse(input.at);
  check(typeof input.at==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(input.at)&&Number.isFinite(n)&&
    iso(Date.parse(input.at.slice(0,10))).slice(0,10)===input.at.slice(0,10)&&n<=now+300000&&n>=now-30*86400000,
    'TIME','Проверьте время устройства. Снимок должен быть не старше 30 дней.');
  const at=iso(n),stamp=iso(now),point={at,receivedAt:stamp,km,originalKm:km,fuel,photo:pic.id,requestId};
  // Device observations are for comparison only. Never grant approval from client metadata.
  if(input.scan&&Number.isSafeInteger(input.scan.km)&&input.scan.km>0&&input.scan.km<=9999999){
    point.scan={km:input.scan.km,automatic:input.scan.automatic===true&&km===input.scan.km};
  }
  check(!records.shifts.some(s=>s.start.photo===pic.id||s.end?.photo===pic.id),'DUPLICATE_PHOTO','Этот снимок уже использован. Сфотографируйте одометр ещё раз.',409);
  if(action==='start'){
    check(!driver.disabled,'DISABLED','Профиль водителя отключён.',403);
    let previous=null;
    for(const s of records.shifts){
      const sameCar=s.vehicleId===driver.vehicleId||norm(s.plate)===norm(driver.plate);
      if(s.driverId!==driver.id&&!sameCar)continue;
      check(s.end,'OPEN_SHIFT','У водителя или машины уже открыта смена.',409);
      check(s.end.at<=at,'OVERLAP','Время пересекается с предыдущей сменой.',409);
      if(sameCar&&(!previous||s.end.at>previous.at))previous=s.end;
    }
    // A replacement meter can legitimately restart at a lower value. Keep
    // the explanation with the photograph, separate from the owner's decision.
    check(!previous||km>=previous.km||note,'ODOMETER',
      'Пробег ниже предыдущего показания этой машины. Проверьте снимок или укажите причину.',409);
    if(note)point.note=note;
    const s={id:crypto.randomUUID(),driverId,vehicleId:driver.vehicleId,plate:driver.plate,model:driver.model,
      driverName:driver.name,start:point,end:null,status:'open',note:'',history:[],routeGoals:driver.routeGoals||null};
    history(s,action,data.role,stamp,null);records.shifts.unshift(s);
  }else{
    const s=records.shifts.find(s=>s.driverId===driverId&&!s.end);
    check(s&&(!input.id||input.id===s.id),'NO_OPEN_SHIFT','Открытая смена не найдена.',409);
    check(at>s.start.at,'END_BEFORE_START','Завершение должно быть позже начала смены.',409);
    check(km>=s.start.km,'ODOMETER','Пробег в конце смены меньше начального.',409);
    const prev=summary(s);s.end=point;s.status='pending';history(s,action,data.role,stamp,prev);
  }
  return true;
}
// Reports from the driver are not independent GPS or delivery verification.
// Persist only an explicit action, time and optional position in that shift.
function driverEvent(records,data,input,now){
  const {driverId,shiftId,requestId,eventType,placeType}=input;
  const driver=data.drivers.find(d=>d.id===driverId&&!d.disabled);
  check(driver,'FORBIDDEN','Нет доступа к профилю водителя.',403);
  const visible=data.shifts.find(s=>s.id===shiftId&&s.driverId===driverId);
  check(visible,'SHIFT','Смена не найдена.',404);
  const shift=records.shifts.find(s=>s.id===visible.id);
  check(shift&&shift.vehicleId===driver.vehicleId,'ASSIGNMENT','Назначение машины изменилось.',409);
  const validId=x=>typeof x==='string'&&/^[a-zA-Z0-9_.:-]{6,120}$/.test(x);
  check(validId(requestId),'REQUEST_ID','Нужен уникальный идентификатор отправки.');
  check(['arrival','delivery'].includes(eventType)&&['warehouse','client'].includes(placeType)&&
    (eventType!=='delivery'||placeType==='client'),
    'EVENT_TYPE','Проверьте тип отметки и места.');
  const placeLabel=word(input.placeLabel,100);
  const n=Date.parse(input.at);
  check(typeof input.at==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(input.at)&&
    Number.isFinite(n)&&iso(Date.parse(input.at.slice(0,10))).slice(0,10)===input.at.slice(0,10)&&
    n<=now+300000&&n>=now-30*86400000,
    'TIME','Проверьте время устройства.');
  check(n>=Date.parse(shift.start.at)&&(!shift.end||n<=Date.parse(shift.end.at)),
    'EVENT_WINDOW','Время отметки должно попадать в смену.',409);
  let location=null;
  if(input.location!=null){
    check(data.role==='driver','LOCATION_ROLE','Геопозиция может быть приложена только водителем.',403);
    const {latitude,longitude,accuracy}=input.location;
    check(Number.isFinite(latitude)&&Math.abs(latitude)<=90&&Number.isFinite(longitude)&&Math.abs(longitude)<=180&&
      (latitude!==0||longitude!==0),'LOCATION','Не удалось проверить формат геопозиции.');
    location={latitude:Math.round(latitude*100000)/100000,longitude:Math.round(longitude*100000)/100000,
      accuracy:accuracy==null?null:amount(accuracy,100000)};
  }
  const arrivalId=eventType==='delivery'?input.arrivalId:null;
  if(eventType==='delivery')check(validId(arrivalId),'ARRIVAL_REQUIRED','Сначала отметьте прибытие к клиенту.',409);
  const event={requestId,eventType,placeType,placeLabel,at:iso(n),arrivalId,location};
  // A delayed retry can be accepted once within its own shift, without an
  // additional event when the earlier response was lost.
  const events=shift.driverEvents??=[];
  const old=events.find(e=>e.requestId===requestId);
  if(old){
    const oldComparable=Object.fromEntries(Object.keys(event).map(key=>[key,old[key]]));
    check(JSON.stringify(oldComparable)===JSON.stringify(event),'REQUEST_CONFLICT','Идентификатор отправки уже использован.',409);
    return false;
  }
  if(eventType==='delivery'){
    const arrival=events.find(e=>e.requestId===arrivalId&&e.eventType==='arrival'&&e.placeType==='client');
    check(arrival&&arrival.placeLabel===placeLabel&&Date.parse(arrival.at)<=n,
      'ARRIVAL_REQUIRED','Сначала отметьте прибытие к этому клиенту.',409);
    check(!events.some(e=>e.eventType==='delivery'&&e.arrivalId===arrivalId),
      'DELIVERY_EXISTS','Результат для этого посещения уже отмечен.',409);
  }
  check(events.length<240,'EVENT_LIMIT','Лимит отметок за смену достигнут.',409);
  events.push({...event,receivedAt:iso(now),source:data.role==='owner'?'owner_statement':'driver_statement',state:'accepted'});
  return true;
}
function revise(records,input,stamp){
  const s=records.shifts.find(s=>s.id===input.id);
  check(s,'SHIFT','Смена не найдена.',404);
  const prev=summary(s);
  if(input.action==='correct'){
    const a=odo(input.startKm),b=s.end?odo(input.endKm):null;
    check(b==null||b>=a,'ODOMETER','Пробег в конце смены меньше начального.');
    s.start.km=a;
    if(s.end){s.end.km=b;s.status='pending';}
    s.note=word(input.note,1000);
  }else if(input.action==='review'){
    check(s.end,'OPEN_SHIFT','Смена ещё открыта.',409);
    check(['pending','approved','check','explained','violation','unknown'].includes(input.status),'STATUS','Неизвестный статус проверки.');
    s.status=input.status;s.note=word(input.note,1000,true);
    check(s.status!=='violation'||s.note,'NOTE','Для подтверждения нарушения укажите основание.');
  }else{
    check(s.end,'OPEN_SHIFT','Смена ещё открыта.',409);
    s.gpsKm=amount(input.gpsKm,1e7);s.gpsCoverage=amount(input.gpsCoverage,100);
    if(s.gpsKm===prev.gpsKm&&s.gpsCoverage===prev.gpsCoverage)return false;
    s.gpsAt=stamp;
  }
  history(s,input.action,'owner',stamp,prev);return true;
}
// Slot numbers are persistent. Each password stays bound to its original driver,
// vehicle and plate. A revoked or reassigned account leaves a hole in the list.
function setup(ok){
  check(ok,'DRIVER_SETUP','Для входа водителей нужны две однозначно привязанные машины GPS.',409);
}
function activeAccounts(records){
  const slots=records.plateAccounts;
  if(slots==null)return [];
  setup(Array.isArray(slots)&&slots.length===2);
  return slots.map(a=>{
    const d=records.drivers.find(d=>d.id===a?.driverId);
    return d&&!d.disabled&&d.vehicleId===a.vehicleId&&plateLogin(d.plate)===a.login
      ?{login:a.login,driverId:a.driverId,vehicleId:a.vehicleId}:null;
  });
}
function roster(vehicles){
  setup(Array.isArray(vehicles)&&vehicles.length===2);
  const rows=vehicles.map(v=>{
    const vehicleId=String(v?.id??''),plate=String(v?.plate_number??'').trim();
    const login=plateLogin(plate);
    setup(/^\d{1,15}$/.test(vehicleId)&&/^\d{2}[A-Z]{2}\d{3}$/.test(login)&&plate.length<=32);
    return {vehicleId,login,plate,model:String(v.name||v.model||'Автомобиль').trim().slice(0,90)||'Автомобиль'};
  }).sort((a,b)=>a.login<b.login?-1:a.login>b.login?1:0);
  setup(rows[0].vehicleId!==rows[1].vehicleId&&rows[0].login!==rows[1].login);
  return rows;
}
// Called with GPS vehicles only by the authenticated owner preparation route.
// The no-argument lookup never creates a key, profile or account.
export async function prepareDrivers(env,vehicles){
  const store=env.BUCKET;
  check(store,'STORAGE','Хранилище смен недоступно.',503);
  const rows=vehicles===undefined?null:roster(vehicles);
  if(!await ownerId(store,rows?internalOwner:null))return [];
  for(let n=0;n<6;n++){
    const current=await store.get(LEDGER);
    const records=current?await current.json():{drivers:[],assignments:[],shifts:[]};
    if(!rows)return activeAccounts(records);
    if(records.plateAccounts!=null){
      const active=activeAccounts(records);
      setup(records.plateAccounts.every((slot,i)=>slot?.login===rows[i].login&&slot?.vehicleId===rows[i].vehicleId));
      return active;
    }
    const stamp=iso(Date.now());
    records.plateAccounts=rows.map(({login,vehicleId,plate,model})=>{
      const matches=records.drivers.filter(d=>d.vehicleId===vehicleId||plateLogin(d.plate)===login);
      setup(matches.length<=1);
      let driver=matches[0];
      if(!driver){
        editDriver(records,{name:'Водитель '+plate,vehicleId,plate,model},stamp);
        driver=records.drivers.at(-1);
      }
      setup(driver.vehicleId===vehicleId&&plateLogin(driver.plate)===login);
      return {login,driverId:driver.id,vehicleId};
    });
    const onlyIf=current?{etagMatches:current.etag}:{etagDoesNotMatch:'*'};
    if(await commit(store,LEDGER,JSON.stringify(records),onlyIf))return activeAccounts(records);
  }
  throw new Notice('BUSY','Данные изменились. Повторите отправку.',409);
}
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
// Drivers can request a distance, never a track or another car's location.
// The ledger fixes the start and the vehicle. The end cannot be in the future.
async function distance(data,url,now,readDay){
  const driverId=url.searchParams.get('driverId');
  check(data.drivers.some(d=>d.id===driverId),'FORBIDDEN','Нет доступа к профилю.',403);
  const s=data.shifts.find(row=>row.driverId===driverId&&!row.end);
  if(!s||!readDay||!/^\d{1,15}$/.test(s.vehicleId))return reply({estimate:null});
  const end=Math.min(now,Date.parse(url.searchParams.get('at')||iso(now))),start=Date.parse(s.start.at);
  if(!Number.isFinite(end)||end<=start||now-end>300000||end-start>86400000)return reply({estimate:null});
  const points=[],day=t=>Math.floor((t+14400000)/86400000);
  for(let d=day(start);d<=day(end);d++){
    const track=await readDay(s.vehicleId,iso(d*86400000).slice(0,10));
    if(!Array.isArray(track))return reply({estimate:null});
    points.push(...track);
  }
  return reply({startAt:s.start.at,estimate:mileage(points,{start:s.start,end:{at:iso(end)}})});
}
export async function crewRequest(request,env,clock,loadFuel,report,actor,readDay){
  const url=new URL(request.url),path=url.pathname,store=env.BUCKET;
  try{
    check(store,'STORAGE','Хранилище смен недоступно.',503);
    check(actor==null||actor.role==='owner'||actor.role==='driver','SIGN_IN','Войдите в аккаунт.',401);
    const signed=actor==null?request.headers.get('oai-authenticated-user-id'):null;
    check(actor||(signed&&signed!==internalOwner),'SIGN_IN','Войдите в аккаунт.',401);
    const email=actor?'':(request.headers.get('oai-authenticated-user-email')||'').trim().toLowerCase();
    const owner=await ownerId(store,actor?.role==='owner'?internalOwner:
      path==='/api/crew'&&request.method==='GET'?signed:null);
    const uid=actor?.role==='owner'?owner:actor?'fleet:driver:'+actor.driverId:signed;
    check(owner,'NOT_READY','Сначала откройте панель владельца.',409);
    let input,pic,uploaded=false;
    for(let n=0;n<6;n++){
      const current=await store.get(LEDGER);
      const records=current?await current.json():{drivers:[],assignments:[],shifts:[]};
      const data=scope(records,uid,email,owner,actor);
      if(path==='/api/photo'){
        const id=url.searchParams.get('id');
        check(id&&/^[a-f0-9]{64}$/.test(id)&&data.shifts.some(s=>s.start.photo===id||s.end?.photo===id),
          'PHOTO_NOT_FOUND','Фотография не найдена.',404);
        const file=await store.get(base+'photos/'+id);
        check(file,'PHOTO_NOT_FOUND','Фотография не найдена.',404);
        return new Response(file.body,{headers:{...headers,'Content-Type':'image/jpeg','Content-Security-Policy':"default-src 'none'; sandbox"}});
      }
      if(path==='/api/shift-distance')return await distance(data,url,clock(),readDay);
      if(path==='/api/quota'){
        const driver=data.drivers.find(d=>d.id===url.searchParams.get('driverId'));
        check(driver,'FORBIDDEN','Нет доступа к профилю.',403);
        const result=await loadFuel();
        return reply({quota:quotaOf(driver,result?.data)});
      }
      if(request.method==='GET')return reply(view(data,report));
      check(data.role!=='pending','FORBIDDEN','Попросите владельца привязать профиль.',403);
      input??=await body(request);
      check(input.viewerId==null||input.viewerId===uid,'ACCOUNT','Войдите в аккаунт, в котором сделан снимок.',403);
      const stamp=iso(clock());
      if(input.action==='start'||input.action==='end'){
        check(data.drivers.some(d=>d.id===input.driverId),'FORBIDDEN','Нет доступа к профилю.',403);
        pic??=await image(input.photo);
        if(!capture(records,data,input,pic,clock()))return reply(view(data,report));
        if(!uploaded){await commit(store,base+'photos/'+pic.id,pic.content,{etagDoesNotMatch:'*'});uploaded=true;}
      }else if(input.action==='driverEvent'){
        if(!driverEvent(records,data,input,clock()))return reply(view(data,report));
      }else{
        check(data.role==='owner','FORBIDDEN','Это действие доступно только владельцу.',403);
        if(input.action==='driver')editDriver(records,input,stamp);
        else if(['gps','review','correct'].includes(input.action)){
          if(!revise(records,input,stamp))return reply(view(data,report));
        }else throw new Notice('ACTION','Неизвестное действие.',400);
      }
      const onlyIf=current?{etagMatches:current.etag}:{etagDoesNotMatch:'*'};
      if(await commit(store,LEDGER,JSON.stringify(records),onlyIf))return reply(view(scope(records,uid,email,owner,actor),report));
    }
    return reply({error:'BUSY',message:'Данные изменились. Повторите отправку.'},409);
  }catch(e){
    if(e instanceof Notice)return reply({error:e.code,message:e.message},e.status);
    return reply({error:'STORAGE',message:'Не удалось получить или сохранить данные. Повторите позже.'},503);
  }
}
