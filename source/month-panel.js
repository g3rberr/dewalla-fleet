;(()=>{
'use strict';
const by=id=>document.getElementById('fm-'+id);
const DAY=86400000,BAKU=4*3600000;
const dateOnly=time=>new Date(time).toISOString().slice(0,10);
const stamp=value=>typeof value==='string' && /(?:Z|[+-]\d\d:?\d\d)$/i.test(value) ? Date.parse(value) : NaN;
const dayOf=time=>dateOnly(time+BAKU);
const clock=time=>new Date(time+BAKU).toISOString().slice(11,16);
const short=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',timeZone:'UTC'});
const full=new Intl.DateTimeFormat('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric',timeZone:'UTC'});
const rangeText=(a,b)=>full.format(a)+' – '+full.format(b);
const long=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',weekday:'short',timeZone:'UTC'});
const km=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:1});
const fields=['distance_km','engine_seconds','idle_seconds'];
const switches=['km','engine','idle'];
const names=['Пробег, км','Моточасы, ч и мин','Холостой ход, ч и мин'];
const val=v=>(typeof v==='number'||typeof v==='string'&&v.trim()) && Number.isFinite(+v) && +v>=0 ? +v : null;
const hours=n=>{const m=Math.round(n/60);return Math.floor(m/60)+':'+String(m%60).padStart(2,'0')};
const value=(n,m,unit=false)=>n===null?'—':m?hours(n):km.format(n)+(unit?' км':'');
function add(parent,tag,text){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  parent.append(node);return node;
}
function identity(v){
  const name=String(v.name||'').trim();
  return name.replace(/İ/g,'I').toUpperCase()==='MERCEDES SPRINTER'?'Mercedes-Benz Sprinter':
         name.replace(/İ/g,'I').toUpperCase()==='FORD TRANSIT'?'Ford Transit':name;
}
const bars=[],metrics=switches.map(by),picker=by('vehicles');
let targetDay='',targetCar='',dragged=false;
let dataKey=null,choice='*',metric=0,index=29,roster=[],series=[],buttons=[],status='',range='',busy=false;
function setStatus(message){
  by('status').textContent=message;
  by('ind').dataset.tone=status==='ok'?'ok':status==='error'?'issue':status==='loading'?'':'old';
  by('refresh').disabled=busy||status==='loading';
  by('refresh').textContent=busy?'Обновляем…':status==='error'?'Повторить':'Обновить';
}
function normalize(v){
  const byDate=new Map(),events=new Map(),seen=new Set();
  const id=String(v.id??v.plate_number),plate=String(v.plate_number||v.name||id);
  const from=stamp(v.coverage_from),to=stamp(v.coverage_to);
  for(const d of Array.isArray(v.days)?v.days:[]){
    if(!d||!/^\d{4}-\d\d-\d\d$/.test(d.date))continue;
    byDate.set(d.date,byDate.has(d.date)?null:fields.map(k=>val(d[k])));
  }
  for(const trip of Array.isArray(v.trips)?v.trips:[]){
    const start=stamp(trip?.started_at),end=stamp(trip?.ended_at);
    if(!Number.isFinite(start)||!Number.isFinite(end)||end<start||start<from||start>to)continue;
    const key=String(trip.id??[start,end].join('/'));
    if(seen.has(key))continue;
    seen.add(key);
    const day=dayOf(start);
    if(!events.has(day))events.set(day,[]);
    events.get(day).push({start,end,plate,id,record:trip,distance:val(trip.distance_km)});
  }
  const eventCutoff=v.trips_as_of===undefined?to:stamp(v.trips_as_of);
  return {id,plate,name:identity(v),byDate,events,from,to,eventCutoff,
    history:Array.isArray(v.trips) && Number.isFinite(from) && Number.isFinite(to) && Number.isFinite(eventCutoff) && from<=eventCutoff && eventCutoff<=to};
}
function daily(time,vehicles){
  const day=dateOnly(time),points=[0,0,0],count=[0,0,0],events=[];
  let history=0,incomplete=false;
  for(const v of vehicles){
    const row=v.byDate.get(day);
    if(row)row.forEach((value,i)=>{if(value!==null){points[i]+=value;count[i]++}});
    if(v.history && time+DAY-BAKU>v.from && time-BAKU<v.eventCutoff){
      history++;
      if(v.from>time-BAKU || v.eventCutoff<Math.min(time+DAY-BAKU,v.to))incomplete=true;
    }
    if(v.events.has(day))events.push(...v.events.get(day));
  }
  events.sort((a,b)=>b.start-a.start);
  return {time,day,values:points.map((v,i)=>count[i]?v:null),partial:count.map(c=>c<vehicles.length),
    events,history,historyPartial:incomplete||history<vehicles.length};
}
const current=()=>series[index]||(series.length&&targetDay?daily(Date.parse(targetDay),[]):null);
function dayDetails(){
  const d=current();
  if(!d)return;
  by('back').disabled=d.time<=series[0].time;by('next').disabled=d.time>=series[29].time;
  by('date').textContent=long.format(d.time);
  by('outside').hidden=index>=0;
  if(index<0)by('outside').textContent='За '+full.format(d.time)+' нет суточной сводки в этом снимке. Окно запроса: '+rangeText(series[0].time,series[29].time)+' · Баку. Можно отдельно запросить трек за день; его наличие зависит от источника.';
  by('open-track').textContent=choice==='*'?'Открыть день парка':'Открыть маршрут за день';
  window.AtlasMap?.daySplit?.(by('breakdown'),d.day,choice);
  ['kd','ed','id'].forEach((key,i)=>{
    by(key).textContent=value(d.values[i],i,true)+(d.partial[i]&&d.values[i]!==null?'*':'');
  });
  const list=by('events');
  list.replaceChildren();
  by('count').textContent=d.history ? String(d.events.length)+(d.historyPartial?'*':'') : '—';
  if(!d.events.length)add(list,'p',!d.history?'История движения не передана.':d.historyPartial?'В полученной части истории поездки не найдены.':'В доступной истории за этот день поездки не найдены.');
  for(const event of d.events){
    const item=add(list,'button');
    item.type='button';item.title='Открыть поездку на карте';
    item.onclick=()=>window.fleetMonitor?.day(d.day,event.id,event.record);
    item.className='fm-item';
    add(item,'span',clock(event.start)+'–'+clock(event.end)+(dayOf(event.end)!==d.day?' +1':''));
    add(item,'span',event.plate);
    add(item,'span',value(event.distance,0,true));
  }
}
function browse(){
  const d=current();
  if(!d)return;
  targetDay=d.day;targetCar=choice;
  return window.fleetMonitor?.browse(targetDay,choice==='*'?null:choice);
}
function selectDay(next,focus=false,notify=true){
  if(!series.length)return;
  index=next===-1&&!notify?-1:Math.max(0,Math.min(29,next));
  const anchor=index<0?(targetDay<series[0].day?0:29):index;
  for(const [i,{btn}] of bars.entries()){
    btn.setAttribute('aria-pressed',String(i===index));btn.tabIndex=i===anchor?0:-1;
  }
  if(focus)bars[index].btn.focus({preventScroll:true});
  dayDetails();
  if(notify)return browse();
}
function graph(){
  const values=series.map(d=>d.values[metric]),max=Math.max(...values.map(n=>n??0));
  const has=values.some(n=>n!==null);
  const caption=names[metric];
  by('metric').textContent=caption;
  by('max').textContent=has?'Пик · '+value(max,metric,true):'Нет данных';
  metrics.forEach((button,i)=>button.setAttribute('aria-pressed',String(i===metric)));
  for(const [i,{btn,fill}] of bars.entries()){
    const n=values[i],d=series[i];
    const label=long.format(d.time)+' · '+caption+' · '+(n===null?'нет данных':value(n,metric,true)+(d.partial[metric]?' (частично)':''));
    btn.title=label;
    btn.setAttribute('aria-label',label);
    btn.dataset.kind=n===null?'empty':d.partial[metric]?'partial':'full';
    fill.style.transform='scaleY('+(n===null ? .07 : n===0 ? .018 : Math.max(.034,n/max))+')';
  }
}
function render(){
  const cars=roster.filter(v=>choice==='*'||v.id===choice);
  buttons.forEach(({btn,id})=>btn.setAttribute('aria-pressed',String(id===choice)));
  series=Array.from({length:30},(_,i)=>daily(range-(29-i)*DAY,cars));
  ['kt','et','it'].forEach((key,i)=>{
    const points=series.map(d=>d.values[i]).filter(n=>n!==null);
    const total=points.length?points.reduce((a,b)=>a+b,0):null;
    const part=series.some(d=>d.partial[i])&&points.length;
    by(key).textContent=value(total,i)+(part?'*':'');
    metrics[i].title=names[i]+' · '+(total===null?'нет данных':value(total,i,true)+(part?' (частично)':''));
  });
  ['first','middle','last'].forEach((key,i)=>by(key).textContent=short.format(series[[0,14,29][i]].time));
  const number=series.reduce((n,d)=>n+d.events.length,0);
  const gaps=series.some(d=>d.partial.some(Boolean)||d.historyPartial);
  const events=series.some(d=>d.history)?'Событий движения за период — '+number+(series.some(d=>d.historyPartial)?'*':'')+'.':'История движения не передана.';
  by('note').textContent=events+(gaps?' * Учтены только полученные данные. Штриховка показывает пропуски.':'');
  index=targetDay&&Number.isFinite(Date.parse(targetDay))?series.findIndex(d=>d.day===targetDay):29;
  graph();selectDay(index,false,false);
}
function pick(id){
  if(id===choice)return;
  targetCar=choice=id;render();browse();
}
function rosterControls(){
  buttons=[];picker.replaceChildren();
  for(const car of [{id:'*',plate:'Весь парк'},...roster]){
    const btn=add(picker,'button',car.plate);
    btn.type='button';
    if(car.name)btn.title=car.name+' · '+car.plate;
    btn.onclick=()=>pick(car.id);
    buttons.push({btn,id:car.id});
  }
  if(targetCar&&buttons.some(b=>b.id===targetCar))choice=targetCar;
  if(!buttons.some(b=>b.id===choice))choice='*';
}
for(let i=0;i<30;i++){
  const btn=add(by('bars'),'button');
  btn.type='button';
  btn.onclick=event=>{
    if(!event?.detail)return selectDay(i);
    const box=by('bars').getBoundingClientRect();
    selectDay(box.width?Math.floor(30*(event.clientX-box.left)/box.width):i);
  };
  btn.onkeydown=event=>{
    const step={ArrowLeft:i-1,ArrowRight:i+1,Home:0,End:29}[event.key];
    if(step==null)return;
    event.preventDefault();selectDay(step,true);
  };
  bars.push({btn,fill:add(btn,'i')});
}
by('bars').onpointermove=event=>{
  if(event.buttons!==1 || !series.length)return;
  const box=by('bars').getBoundingClientRect();
  const n=Math.floor(30*(event.clientX-box.left)/box.width);
  if(n!==index&&n>=0&&n<30){dragged=true;targetDay=series[n].day;selectDay(n,false,false)}
};
// Scrub locally. Request only the last day, never a request per crossed bar.
by('bars').onpointerup=by('bars').onpointercancel=by('bars').onpointerleave=()=>{
  if(dragged){dragged=false;browse()}
};
metrics.forEach((button,i)=>button.onclick=()=>{if(metric!==i&&series.length){metric=i;graph()}});
by('back').onclick=()=>selectDay(index<0?29:index-1);
by('next').onclick=()=>selectDay(index+1);
function update(snapshot){
  if(window.AtlasMap?.monthData)snapshot=window.AtlasMap.monthData(snapshot);
  const v=Array.isArray(snapshot?.vehicles)?snapshot.vehicles.filter(Boolean):[];
  const state=snapshot?.month_status||'loading';
  const synced=stamp(snapshot?.month_synced_at);
  const next=JSON.stringify([state,synced,v.map(c=>[c.id,c.plate_number,c.name,c.coverage_from,c.coverage_to,c.trips_as_of,c.days,c.trips])]);
  if(dataKey===next)return;
  dataKey=next;status=state;
  roster=v.map(normalize);
  const has=roster.some(c=>c.byDate.size||c.events.size);
  by('body').hidden=!has;
  const at=Number.isFinite(synced)?synced:Date.now();
  range=Math.floor((at+BAKU)/DAY)*DAY;
  const span='Окно суточной сводки GPS: '+rangeText(range-29*DAY,range)+' · Баку';
  const age=Number.isFinite(synced)?' · '+clock(synced)+' Баку':'';
  const message=status==='loading'?'Загружаем отчёт GPS…':
    status==='error'?'Не удалось обновить отчёт.':status==='stale'?'Последний сохранённый отчёт.':
    status==='partial'?'Отчёт получен частично.':!has?'Источник не передал суточные итоги. Пробег неизвестен.':'';
  setStatus([message,has?span+age:''].filter(Boolean).join(' '));
  if(!has){series=[];return}
  rosterControls();render();
}
by('refresh').onclick=async()=>{
  if(busy)return;
  busy=true;setStatus(by('status').textContent);
  try{await window.dewallaRefresh('month')}
  catch{status='error';setStatus('Не удалось получить отчёт. Повторите запрос.')}
  finally{busy=false;setStatus(by('status').textContent)}
};
window.fleetMonthRange=()=>series.length?{from:series[0].day,to:series[29].day,car:choice==='*'?'':choice}:null;
window.fleetMonthPick=(id,date)=>{
  targetDay=date||'';targetCar=id==null?'*':String(id);
  if(!series.length)return;
  if(targetCar==='*'||roster.some(v=>v.id===targetCar))choice=targetCar;
  render();
};
if(by('open-track'))by('open-track').onclick=()=>{
  const d=current();
  if(d)return window.fleetMonitor?.day(d.day,choice==='*'?null:choice);
};
window.fleetMonthScopeRefresh=()=>{dataKey=null;update(window.dewallaSnapshot)};
window.addEventListener('dewalla-snapshot',event=>update(event.detail));
update(window.dewallaSnapshot);
})();
