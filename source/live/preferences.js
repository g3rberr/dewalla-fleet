;((host)=>{
'use strict';
const kinds={warehouse:'Склад',site:'Стройка',station:'АЗС',service:'Сервис',parking:'Парковка'};
const initial={speedKmh:90,idleMin:15,stopMin:45,lowVolts:11.8,workStart:'',workEnd:'',idleLph:null,priceAzn:null,refuelM:300};
const limits={speedKmh:220,idleMin:1440,stopMin:1440,lowVolts:100,idleLph:1000,priceAzn:1000,refuelM:100000};
const clock=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
const keys={zone:'dewalla.fleet.zones.v1',rule:'dewalla.fleet.rules.v1'};
const by=k=>document.getElementById('pref-'+k);
const number=value=>{
  const v=typeof value==='string'?value.trim().replace(',','.'):value;
  return Number.isFinite(v)?v:typeof v==='string' && /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(v) && Number.isFinite(+v)?+v:null;
};
const clean=(value,n)=>typeof value==='string'?value.replace(/[<>\u0000-\u001f]/g,' ').trim().slice(0,n):'';
const latitude=v=>Number.isFinite(v)&&Math.abs(v)<85.05113;
const longitude=v=>Number.isFinite(v)&&Math.abs(v)<=180;
function zoneOf(src){
  if(!src||!Object.hasOwn(kinds,src.kind))return null;
  const id=clean(src.id,80),name=clean(src.name,80),lat=number(src.latitude),lon=number(src.longitude),r=number(src.radiusM);
  if(!id||!name||!latitude(lat)||!longitude(lon)||(!lat&&!lon)||!Number.isInteger(r)||r<1||r>100000)return null;
  const value={id,name,kind:src.kind,latitude:lat,longitude:lon,radiusM:r};
  const station=clean(src.station,160);
  if(src.kind==='station'&&station)value.station=station;
  return Object.freeze(value);
}
function rulesOf(src){
  if(!src||typeof src!=='object'||Array.isArray(src))return null;
  const obj={...initial};
  for(const [key,max] of Object.entries(limits)){
    if(!Object.hasOwn(src,key))continue;
    if(src[key]===null || src[key]===''){obj[key]=null;continue}
    const n=number(src[key]);
    if(n===null||n<=0||n>max)return null;
    obj[key]=n;
  }
  if(src.workStart||src.workEnd){
    if(!clock.test(src.workStart)||!clock.test(src.workEnd)||src.workStart===src.workEnd)return null;
    obj.workStart=src.workStart;obj.workEnd=src.workEnd;
  }
  return Object.freeze(obj);
}
function listOf(items){
  if(!Array.isArray(items))return null;
  const ids=new Set(),zones=[];
  for(const item of items){
    const value=zoneOf(item);
    if(!value||ids.has(value.id))continue;
    ids.add(value.id);zones.push(value);
  }
  return Object.freeze(zones);
}
host.createFleetPreferences=function({onChange=()=>{},onPick=()=>{},onPreview=()=>{},getPoint=()=>null}={}){
  const note=(key,text,tone='')=>{
    const node=by(key+'-note');
    node.textContent=text;node.dataset.tone=tone;
  };
  function storage(key,ok){
    by(key+'-storage').textContent=ok?'Хранится только в этом браузере на устройстве.':'Хранилище недоступно. Изменения действуют до обновления страницы.';
  }
  const corrupt=[];
  function read(key,parse,fallback){
    try{
      const data=host.localStorage.getItem(keys[key]);
      storage(key,true);
      if(data===null)return fallback;
      const result=parse(JSON.parse(data));
      if(result)return result;
    }catch(error){
      if(error.name!=='SyntaxError'){storage(key,false);return fallback}
      storage(key,true);
    }
    corrupt.push(key);
    return fallback;
  }
  let zones=read('zone',listOf,Object.freeze([])),rules=read('rule',rulesOf,Object.freeze({...initial}));
  let editing='',picker=null;
  function changed(key,text){
    try{
      host.localStorage.setItem(keys[key],JSON.stringify(key==='zone'?zones:rules));
      storage(key,true);note(key,text);
    }catch{
      storage(key,false);note(key,'Изменения применены только в этой вкладке.','alert');
    }
    onChange(zones,rules);
  }
  function invalid(group,key,text){
    note(group,text,'alert');
    const el=by(key);
    el.setAttribute('aria-invalid','true');
    el.setAttribute('aria-describedby','pref-'+group+'-note');
    el.focus();
    return false;
  }
  const zoneKeys=['kind','name','station','latitude','longitude','radiusM'];
  const clearError=k=>{
    by(k).removeAttribute('aria-invalid');by(k).removeAttribute('aria-describedby');
  };
  for(const key of [...zoneKeys,...Object.keys(initial)])by(key).oninput=()=>clearError(key);
  function setPickingOff(){
    const active=picker;
    picker=null;
    by('pick').setAttribute('aria-pressed','false');
    by('pick').textContent='Выбрать точку';
    if(active){note('zone','');onPick(null)}
  }
  function locate(p){
    const lat=number(p?.latitude),lon=number(p?.longitude);
    if(!latitude(lat)||!longitude(lon)||(!lat&&!lon)){
      note('zone','Нет доступных координат. Выбери точку на карте или укажи её вручную.','alert');return;
    }
    by('latitude').value=String(+lat.toFixed(7));
    by('longitude').value=String(+lon.toFixed(7));
    clearError('latitude');clearError('longitude');
    note('zone','Координаты выбраны. Сохрани зону для расчётов.','info');
  }
  by('pick').onclick=()=>{
    if(picker)return setPickingOff();
    by('pick').setAttribute('aria-pressed','true');
    by('pick').textContent='Отменить выбор';
    note('zone','Нажми на карту, чтобы поставить центр зоны.','info');
    const done=p=>{
      if(picker!==done)return;
      setPickingOff();
      if(p)locate(p);
    };
    picker=done;
    onPick(done);
  };
  by('here').onclick=()=>{setPickingOff();locate(getPoint())};
  by('zone-panel').ontoggle=()=>{if(!by('zone-panel').open)setPickingOff()};
  by('kind').onchange=()=>{
    by('station-box').hidden=by('kind').value!=='station';
    closeCatalog();osmNote('');
  };
  function item(tag,text,parent){
    const node=document.createElement(tag);node.textContent=text;parent.append(node);return node;
  }
  let catalog=null,loading=null,request=0;
  function osmNote(text,tone='info'){
    const node=by('osm-note');node.textContent=text;node.dataset.tone=tone;node.hidden=!text;
  }
  function closeCatalog(){
    request++;
    by('browse').textContent='Выбрать АЗС из OpenStreetMap';
    by('browse').setAttribute('aria-expanded','false');
    by('catalog').hidden=true;
    by('search').value='';by('results').replaceChildren();
  }
  function distance(a,b){
    const lat=number(a?.latitude),lon=number(a?.longitude),r=Math.PI/180;
    if(!latitude(lat)||!longitude(lon)||(!lat&&!lon))return null;
    const h=Math.sin((b.latitude-lat)*r/2)**2+
      Math.cos(lat*r)*Math.cos(b.latitude*r)*Math.sin((b.longitude-lon)*r/2)**2;
    return 12742017.6*Math.asin(Math.sqrt(Math.max(0,Math.min(1,h))));
  }
  function preview(row,point){
    const button=item('button','На карте',row);
    button.type='button';button.className='fp-preview';
    button.setAttribute('aria-label','Показать на карте · '+point.name);
    button.onclick=()=>{
      setPickingOff();
      const r=number(by('radiusM').value);
      const radiusM=point.radiusM||(Number.isInteger(r)&&r>0&&r<=100000?r:100);
      onPreview({name:point.name,latitude:point.latitude,longitude:point.longitude,radiusM});
    };
  }
  const normalized=s=>s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/gu,'').replace(/ı/g,'i').replace(/ə/g,'e');
  function options(){
    const filter=normalized(by('search').value.trim()),origin=getPoint();
    const rows=catalog.filter(z=>normalized(z.name).includes(filter))
      .map(z=>({...z,metres:distance(origin,z)}))
      .sort((a,b)=>(a.metres-b.metres)||a.name.localeCompare(b.name));
    const hostList=by('results');hostList.replaceChildren();
    by('order').textContent=!rows.length?'Совпадений нет. Измени запрос.':
      'Найдено '+rows.length+'. '+(rows[0].metres==null?'По названию.':'По прямой от выбранной точки авто.');
    for(const z of rows){
      const row=item('div','',hostList);row.className='fp-choice';
      const choose=item('button',z.name,row);choose.type='button';
      item('small',z.latitude.toFixed(5)+', '+z.longitude.toFixed(5),choose);
      const d=z.metres;
      if(d!==null)item('b',d<1000?Math.round(d)+' м':(d/1000).toFixed(1).replace('.',',')+' км',choose);
      choose.onclick=()=>{
        if(by('kind').value!=='station'||by('catalog').hidden)return;
        setPickingOff();closeCatalog();
        by('name').value=z.name;clearError('name');
        by('station').value='';clearError('station');
        locate(z);
        osmNote('Точка и название взяты из OSM. Уточни координаты и впиши точное название из отчёта LUKOIL.');
        by('station').focus();
      };
      preview(row,z);
    }
  }
  by('search').oninput=()=>{if(catalog)options()};
  by('search').onkeydown=event=>{if(event.key==='Enter')event.preventDefault()};
  async function stations(){
    const result=await host.fetch('/city/stations.json',{mode:'same-origin',credentials:'same-origin',redirect:'error'});
    if(!result.ok)throw Error('catalog');
    const data=await result.json();
    if(!Array.isArray(data?.candidates))throw Error('format');
    const valid=data.candidates.slice(0,100).map(row=>({
      name:clean(row?.name,80),latitude:number(row?.latitude),longitude:number(row?.longitude)
    })).filter(z=>z.name&&latitude(z.latitude)&&longitude(z.longitude)&&(z.latitude||z.longitude));
    if(!valid.length)throw Error('empty');
    return valid;
  }
  by('browse').onclick=async()=>{
    if(by('kind').value!=='station')return;
    if(!by('catalog').hidden){closeCatalog();osmNote('');return}
    const serial=++request;
    by('catalog').hidden=false;by('browse').textContent='Скрыть список АЗС';
    by('browse').setAttribute('aria-expanded','true');
    by('order').textContent='Загружаем справочник…';
    osmNote('Это точки OSM. Выбери станцию вручную и сверь точное название в LUKOIL.');
    try{
      if(!catalog)catalog=await (loading??=stations().finally(()=>{loading=null}));
    }catch{
      if(serial===request){closeCatalog();osmNote('Справочник недоступен. Введи координаты или укажи место на карте.','alert')}
      return;
    }
    if(serial===request)options();
  };
  function renderList(){
    const list=by('list');list.replaceChildren();
    by('count').textContent=String(zones.length);
    for(const z of zones){
      const row=item('div','',list);row.className='fp-choice';
      const button=item('button','',row);button.type='button';
      button.setAttribute('aria-pressed',String(z.id===editing));
      const name=item('span',z.name,button);
      item('small',kinds[z.kind]+' · '+z.radiusM+' м',name);
      item('b','Изменить',button);
      button.onclick=()=>editor(z);
      preview(row,z);
    }
  }
  function editor(z=null,open=true,scroll=true){
    setPickingOff();note('zone','');
    editing=z?.id||'';
    const values=z||{kind:'warehouse',radiusM:100};
    for(const k of zoneKeys){by(k).value=String(values[k]??'');clearError(k)}
    by('kind').onchange();
    by('title').textContent=z?'Изменить геозону':'Новая геозона';
    by('save-zone').textContent=z?'Сохранить изменения':'Сохранить зону';
    by('zone-form').hidden=!open;
    by('add').hidden=open&&!editing;
    by('new').hidden=!zones.length;
    by('remove').hidden=!editing;
    by('confirm').hidden=true;
    renderList();
    if(open&&scroll)by('zone-form').scrollIntoView?.({block:'nearest'});
  }
  by('add').onclick=()=>editor();
  by('new').onclick=()=>editor(null,!zones.length);
  by('remove').onclick=()=>{
    setPickingOff();by('remove').hidden=true;by('confirm').hidden=false;by('keep').focus();
  };
  by('keep').onclick=()=>{by('confirm').hidden=true;by('remove').hidden=false;by('remove').focus()};
  by('delete').onclick=()=>{
    if(!editing||by('confirm').hidden)return;
    zones=Object.freeze(zones.filter(z=>z.id!==editing));
    editor(null,!zones.length);changed('zone','Геозона удалена.');
  };
  by('zone-form').onsubmit=e=>{
    e.preventDefault();setPickingOff();
    const raw=Object.fromEntries(zoneKeys.map(k=>[k,by(k).value.trim()]));
    if(!clean(raw.name,80))return invalid('zone','name','Укажи название зоны.');
    const radius=number(raw.radiusM),lat=number(raw.latitude),lon=number(raw.longitude);
    if(!Number.isInteger(radius)||radius<1||radius>100000)return invalid('zone','radiusM','Радиус должен быть целым числом от 1 до 100 000 м.');
    if(!latitude(lat))return invalid('zone','latitude','Введи широту от −85,05 до 85,05°.');
    if(!longitude(lon)||(!lat&&!lon))return invalid('zone','longitude','Проверь координаты. Долгота должна быть от −180 до 180°.');
    const id=editing||host.crypto?.randomUUID?.()||'z-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
    const zone=zoneOf({...raw,id});
    if(!zone)return invalid('zone','kind','Проверь тип зоны.');
    if(zone.kind==='station'&&zones.some(z=>z.id!==id&&z.kind==='station'&&(z.station||z.name)===(zone.station||zone.name))){
      return invalid('zone','station','Такая АЗС уже есть. Для сверки у каждой станции должно быть уникальное название в отчёте.');
    }
    zones=Object.freeze(editing?zones.map(z=>z.id===id?zone:z):[...zones,zone]);
    editor(null,false);changed('zone','Геозона сохранена.');
  };
  function drawRules(values){
    for(const k of Object.keys(initial)){
      by(k).value=String(values[k]??'').replace('.',',');clearError(k);
    }
  }
  by('reset').onclick=()=>{
    drawRules(initial);
    note('rule','Проверь исходные пороги и нажми «Сохранить правила».','info');
  };
  by('rule-form').onsubmit=e=>{
    e.preventDefault();
    const draft={};
    for(const [key,max] of Object.entries(limits)){
      const raw=by(key).value.trim();
      const n=number(raw);
      if(raw&&(n===null||n<=0||n>max))return invalid('rule',key,'Введи положительное число до '+max+' или очисти поле.');
      draft[key]=n;
    }
    const start=by('workStart').value,end=by('workEnd').value;
    if(start||end){
      if(!clock.test(start)||!clock.test(end))return invalid('rule',!clock.test(start)?'workStart':'workEnd','Для графика укажи и начало, и конец смены.');
      if(start===end)return invalid('rule','workEnd','Начало и конец смены должны различаться.');
    }
    rules=rulesOf({...draft,workStart:start,workEnd:end});
    drawRules(rules);changed('rule','Правила применены ко всему парку.');
  };
  editor(null,!zones.length,false);drawRules(rules);
  for(const key of corrupt)note(key,'Не удалось восстановить сохранённые значения.','alert');
  function open(group){
    if(group==='rule')setPickingOff();
    const container=by(group==='zone'?'zones':'rules');
    container.hidden=false;by(group+'-panel').open=true;
    container.scrollIntoView?.({block:'nearest'});
  }
  return {
    get zones(){return zones},get rules(){return rules},
    openZones:()=>open('zone'),openRules:()=>open('rule'),setPickingOff,
  };
};
})(window);
