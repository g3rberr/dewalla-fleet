'use strict';
// Run the release's assembled panel script with synthetic observations, a
// minimal node interface and a recording adapter at the canvas map boundary.
const {test}=require('node:test');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict');
const stage=fs.existsSync(path.resolve(__dirname,'../stage/index.html'))?'../stage':'../../dist/client';
const read=f=>fs.readFileSync(path.resolve(__dirname,stage,f),'utf8');
const page=read('index.html');
const scripts=Array.from(page.matchAll(/<script>([\s\S]*?)<\/script>/g),m=>m[1]);
const iso=offset=>new Date(Date.now()+offset).toISOString();
const fix=(delay,offset,speed)=>({latitude:40.45+offset,longitude:49.9,recorded_at:iso(delay),speed_kmh:speed,
  ignition:true,course_deg:50,voltage_mv:13040,is_fresh:true,satellites:7});
const roster=()=>['MERCEDES SPRİNTER','Ford Transit'].map((name,i)=>{
  const track=[fix(-98000,i*.01,0),fix(-65000,i*.01,0),fix(-34000,i*.01+.001,35),fix(-5000,i*.01+.004,44)];
  return {id:i+1,name,plate_number:'TEST-'+i,track,position:track.at(-1)};
});
function sample(search='',store=new Map()){
  const nodes=new Map();
  class Element extends EventTarget{
    constructor(tag,id,hidden=false){
      super();
      Object.assign(this,{tag,id,hidden,dataset:{},attrs:{},style:{setProperty(){}},children:[],textContent:'',open:false,value:'',isConnected:true});
    }
    get lastElementChild(){return this.children.at(-1)}
    append(...els){for(const e of els){e.parentElement=this;this.children.push(e)}}
    prepend(e){this.children.unshift(e);nodes.set(e.id,e)}
    remove(){this.parentElement.children=this.parentElement.children.filter(e=>e!==this)}
    replaceChildren(...els){this.children=[];this.append(...els)}
    setAttribute(k,v){this.attrs[k]=String(v)}
    getAttribute(k){return this.attrs[k]}
    removeAttribute(k){delete this.attrs[k]}
    querySelector(s){assert.equal(s,'.dot');return this.dot??=new Element('span')}
    getContext(){return new Proxy({},{get:()=>()=>{}})}
    contains(item){return item===this||this.children.some(c=>c.contains(item))}
    focus(){} scrollIntoView(){}
    click(){if(!this.disabled)return this.onclick?.()}
    showModal(){this.open=true}
    close(){this.open=false;this.dispatchEvent(new Event('close'))}
  }
  for(const [,tag,attrs,id,extra] of page.replace(/<script>[\s\S]*?<\/script>/g,'').matchAll(/<([a-z0-9]+)\b([^>]*)\sid="([^"]+)"([^>]*)>/gi)){
    assert.equal(nodes.has(id),false,'duplicate id '+id);
    nodes.set(id,new Element(tag,id,/\bhidden\b/.test(attrs+extra)));
  }
  const by=id=>{assert.ok(nodes.has(id),'Unknown id '+id);return nodes.get(id)};
  const document=Object.assign(new EventTarget(),{hidden:false,getElementById:by,createElement:t=>new Element(t),documentElement:{classList:{contains:()=>false}}});
  const requests=[];
  const fetch=(url,options)=>{
    if(url==='/city/stations.json')return Promise.resolve({ok:true,json:async()=>JSON.parse(read('city/stations.json'))});
    return new Promise(resolve=>requests.push({url,options,resolve}));
  };
  class Path2D{lineTo(){} moveTo(){} closePath(){}}
  const window=Object.assign(new EventTarget(),{fetch,document,location:{search},matchMedia:q=>({matches:q.includes('reduced-motion')}),
    sessionStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
    localStorage:{getItem(){return null},setItem(){}}});
  const context=vm.createContext({document,window,Path2D,fetch,AbortController,CustomEvent,URL,URLSearchParams,Blob,
    setTimeout(){},clearTimeout(){},setInterval(){},clearInterval(){}});
  for(const code of scripts.filter(s=>s.includes('window.dewallaSnapshot={gps_status:')||s.includes('window.fleetMonitor=Object.freeze')))
    vm.runInContext(code,context,{timeout:1500,filename:'release-monitor.js'});
  const map={center(){},pause(){this.paused=true},resize(){},fit(){},set3D(v){this.tilt=v},
    setPick(v){this.pick=v},update(v){this.last=v},preview(v){this.previewed=v}};
  window.createFleetMap=()=>map;
  function update(vehicles){
    const detail={vehicles,gps_status:'ok',fuel_status:'error',month_status:'ok',month_synced_at:iso(0)};
    window.dewallaSnapshot=detail;
    window.dispatchEvent(new CustomEvent('dewalla-snapshot',{detail}));
  }
  return {window,document,by,map,update,requests};
}
test('inline release scripts parse, including the complete panel and app startup',()=>{
  assert.ok(scripts.length>3);
  for(const [i,s] of scripts.entries())new vm.Script(s,{filename:'index-'+i+'.js'});
});
test('GPS, vehicle identity, playback, event selection, map picker and station preview work together',async()=>{
  const {by,map,update,document}=sample();
  by('feeds').click();assert.ok(by('sources').open);assert.ok(by('sl-detail').hidden);
  const cars=roster();update(cars);
  assert.equal(map.last.selectedId,'1');assert.equal(map.tilt,true);
  assert.equal(by('sl-hero').children[0].attrs['aria-label'],'Mercedes-Benz Sprinter');
  by('sl-stats').children[3].click();assert.equal(by('sl-metric').value,'power');
  assert.equal(by('sl-velocity').textContent,'13,04 В');
  by('sl-stats').children[0].click();assert.equal(by('sl-velocity').textContent,'44 км/ч');
  by('sl-3d').click();assert.equal(map.tilt,false);
  by('sl-vehicles').children[1].click();assert.equal(map.last.selectedId,'2');assert.equal(map.last.mode,'follow');
  assert.equal(by('sl-model').textContent,'Ford Transit');
  update(cars.slice().reverse());assert.equal(map.last.point,cars[1].position);
  by('sl-slider').onkeydown({key:'Home',preventDefault(){}});
  assert.equal(map.last.mode,'replay');assert.equal(map.last.point,cars[1].track[0]);
  by('sl-follow').click();assert.equal(map.last.followReplay,true);
  assert.equal(map.last.point,cars[1].track[0]);
  by('sl-now').click();assert.equal(map.last.point,cars[1].position);
  assert.equal(map.last.followReplay,false);
  by('show-day').click();assert.ok(by('sl-events').children.length);
  by('sl-events').children[0].click();assert.equal(map.last.mode,'replay');
  assert.equal(by('sl-selected-fix').hidden,false);by('sl-selected-fix').click();
  assert.equal(by('sources').dataset.view,'gps');
  by('show-day').click();by('sl-risk').click();assert.equal(by('pref-rules').hidden,false);
  by('sl-geo').click();by('pref-pick').click();assert.equal(typeof map.pick,'function');
  map.pick({longitude:49.9,latitude:40.3});assert.equal(by('pref-latitude').value,'40.3');
  by('pref-kind').value='station';by('pref-kind').onchange();
  await by('pref-browse').click();
  const results=by('pref-results').children;
  assert.ok(results.length>0);results[0].lastElementChild.click();assert.ok(map.previewed?.name);
  by('sl-unpreview').click();assert.equal(map.previewed,null);
  by('sl-fuel').click();assert.match(by('sl-explain').textContent,/недоступны/);
  document.hidden=true;document.dispatchEvent(new Event('visibilitychange'));assert.equal(map.paused,true);
  by('sources-close').click();assert.equal(by('sources').open,false);
});
test('only the current vehicle may populate an archived day, even with late responses',async()=>{
  const {by,map,update,requests}=sample();
  const cars=roster();update(cars);by('feeds').click();
  const day=by('sl-today-btn').click();by('sl-vehicles').children[1].click();
  const fetches=requests.filter(r=>r.url.startsWith('/api/day?'));
  assert.equal(fetches.length,2);
  assert.equal(fetches[0].options.signal.aborted,true);
  const respond=i=>fetches[i].resolve({ok:true,json:async()=>({date:fetches[i].url.split('date=')[1],vehicle_id:i+1,track:cars[i].track})});
  respond(1);await new Promise(r=>setImmediate(r));respond(0);await day;
  assert.equal(map.last.selectedId,'2');assert.equal(map.last.point,cars[1].track.at(-1));
  assert.equal(map.last.mode,'replay');assert.equal(by('sl-now').textContent,'К концу');
  by('sl-all').click();assert.equal(map.last.mode,'replay');
  by('sl-live').click();assert.equal(map.last.mode,'follow');
  update([{...cars[1],track:[],position:{...cars[1].position,recorded_at:iso(-7200000),is_fresh:false}}]);
  by('show-day').click();by('sl-risk').click();
  assert.match(by('sl-events').children[0].children[1].textContent,/Нет свежих/);
});

test('the private GPS URL opens the monitor independently of Flutter startup',()=>{
  const {by,document,map,update}=sample('?view=gps');
  update(roster());
  document.dispatchEvent(new Event('DOMContentLoaded'));
  assert.ok(by('sources').open);assert.equal(map.last.vehicles.length,2);
  assert.equal(by('sources').dataset.view,'gps');
});

const past=days=>new Date(Date.now()+14400000-days*86400000).toISOString().slice(0,10);
const flush=()=>new Promise(r=>setImmediate(r));
function report(){
  const cars=roster(),date=past(2);
  const track=Array.from({length:6},(_,i)=>({...fix(0,i*.001,i*10),
    recorded_at:date+'T09:0'+i+':00+04:00',address:i===1?'Отправление':i===4?'Прибытие':''}));
  const trip={id:'a',started_at:track[1].recorded_at,ended_at:track[4].recorded_at,distance_km:2.79,moving_seconds:175};
  const empty={id:'b',started_at:date+'T12:15:00+04:00',ended_at:date+'T12:28:00+04:00',distance_km:6.11};
  Object.assign(cars[0],{days:[{date,distance_km:8.9,engine_seconds:1500,idle_seconds:65}],trips:[trip,empty],
    coverage_from:past(29)+'T00:00:00+04:00',coverage_to:iso(0),trips_as_of:iso(0)});
  return {cars,date,track,trip};
}
function answer(request,track){
  const u=new URL(request.url,'https://localhost/');
  request.resolve({ok:true,json:async()=>({date:u.searchParams.get('date'),vehicle_id:u.searchParams.get('vehicle'),track})});
}
test('dated link opened before the roster never displays a live marker, even during polling',async()=>{
  const {cars,date,track}=report();
  const {by,map,update,requests,document}=sample('?view=gps&date='+date);
  document.dispatchEvent(new Event('DOMContentLoaded'));
  assert.equal(map.last.point,null);
  update(cars);assert.equal(map.last.vehicles.length,0);
  assert.equal(by('sl-date').value,date);
  assert.equal(by('sources').dataset.history,'true');
  assert.equal(by('sl-locations').hidden,true);
  assert.equal(by('sl-live').hidden,false);
  assert.equal(by('sl-list').children.length,2);
  assert.match(by('sl-today').children[0].children[1].textContent,/8,9 км/);
  const first=requests.find(r=>r.url.endsWith('date='+date));
  answer(first,track);await flush();
  assert.equal(map.last.point,track[5]);assert.equal(map.last.vehicles.length,1);
  assert.equal(map.last.vehicles[0].position,track[5]);
  assert.match(by('sl-fix').textContent,/09:05:00/);
  assert.equal(by('sl-end').textContent,'09:05:00');
  const current=roster();
  update(current.slice(1));assert.equal(map.last.point,track[5]);
  update(cars);assert.equal(map.last.point,track[5]);
  await by('sl-list').children[0].click();
  assert.equal(map.last.point,track[4]);assert.equal(map.last.track.length,4);
  assert.equal(by('sl-start').textContent,'09:01:00');
  assert.equal(by('sl-leg').children[0].children[1].textContent,'Отправление');
  assert.equal(by('sl-leg').children[1].children[1].textContent,'Прибытие');
  by('sl-leg').children[0].click();assert.equal(map.last.point,track[1]);
  by('sl-vehicles').children[0].click();assert.equal(map.last.point,track[1]);
  by('sl-all').click();assert.equal(map.last.point,track[1]);
  by('show-day').click();assert.match(by('sl-range').textContent,/09:01 – 09:04/);
  by('show-gps').click();await by('sl-whole').click();assert.equal(map.last.point,track[5]);
  await by('sl-list').children[1].click();assert.equal(map.last.point,null);
  assert.equal(map.last.track.length,0);assert.match(by('sl-map-note').textContent,/нет GPS-точек/);
  assert.equal(by('sl-place').hidden,true);
  assert.equal(requests.filter(r=>r.url.startsWith('/api/day?')).length,1);
  by('sl-live').click();assert.equal(map.last.point,cars[0].position);assert.equal(by('sources').dataset.history,'false');
});
test('3D Flutter action receives the same trip, month chart selects the same day and can jump to a trip',async()=>{
  const {cars,date,track,trip}=report();
  const {window,by,map,update,requests}=sample();
  update(cars);window.fleetMonitor.open('gps',1,{date,trip});
  const get=()=>requests.filter(r=>r.url.startsWith('/api/day?'));
  assert.equal(get().length,1);answer(get()[0],track);await flush();
  assert.equal(map.last.track.length,4);assert.equal(map.last.point,track[4]);
  by('show-month').click();
  assert.equal(by('fm-bars').children[27].attrs['aria-pressed'],'true');
  assert.equal(by('fm-events').children.length,2);
  by('fm-bars').children[26].click();assert.equal(by('sl-date').value,past(3));
  assert.equal(map.last.point,null);assert.equal(get().length,2);
  answer(get()[1],[]);await flush();
  assert.equal(map.last.point,null);assert.match(by('sl-map-note').textContent,/нет координат/);
  by('fm-next').click();await flush();
  assert.equal(by('sl-date').value,date);assert.equal(map.last.point,track[5]);
  await by('fm-events').children[1].click();
  assert.equal(by('sources').dataset.view,'gps');assert.equal(map.last.track.length,4);
  assert.equal(map.last.point,track[4]);
  by('sl-next').click();assert.equal(by('sl-date').value,past(1));
  assert.equal(by('sl-run').hidden,true);
  answer(get()[2],[cars[0].position]);await flush();
  assert.equal(map.last.point,null);assert.equal(by('sl-retry').hidden,false);
  assert.equal(by('sl-end').textContent,'—');
});
test('the Russian date picker keeps the browsed month and selection across polls, tabs and a reopen',async()=>{
  const storage=new Map(),{cars,date,track}=report();
  const {by,map,update,requests,window}=sample('',storage);
  const dayRequests=()=>requests.filter(r=>r.url.startsWith('/api/day?'));
  update(cars);by('feeds').click();by('sl-date').click();
  assert.equal(by('sl-date').tag,'button');
  assert.equal(by('sl-picker').hidden,false);
  const currentTitle=by('sl-month-title').textContent;
  assert.match(currentTitle,/^[А-Я][а-я]+ \d{4}$/);
  assert.equal(by('sl-month-next').disabled,true);
  by('sl-month-back').click();
  const title=by('sl-month-title').textContent;
  assert.notEqual(title,currentTitle);
  by('sl-month-title').click();
  assert.equal(by('sl-dates').children.length,12);
  by('sl-month-title').click();
  update(structuredClone(cars));
  assert.equal(by('sl-month-title').textContent,title);
  assert.equal(by('sl-picker').hidden,false);
  assert.equal(dayRequests().length,0);
  by('sl-month-next').click();
  if(!by('sl-dates').children.some(b=>b.value===date))by('sl-month-back').click();
  const mark=by('sl-dates').children.find(b=>b.value===date);
  assert.equal(mark.dataset.trips,'true');
  const begin=mark.click();
  assert.equal(by('sl-picker').hidden,true);
  answer(dayRequests()[0],track);await begin;
  assert.equal(by('sl-date').value,date);
  assert.equal(map.last.point,track.at(-1));
  by('sl-date').click();by('sl-dates').onkeydown({key:'ArrowLeft',stopPropagation(){},preventDefault(){}});
  assert.equal(by('sl-dates').children.find(b=>b.tabIndex===0).value,past(3));
  assert.equal(by('sl-date').value,date);
  const escape=Object.assign(new Event('keydown',{cancelable:true}),{key:'Escape'});
  by('sources').dispatchEvent(escape);
  assert.equal(escape.defaultPrevented,true);assert.ok(by('sl-picker').hidden);
  assert.ok(by('sources').open);
  by('show-month').click();by('show-gps').click();by('show-day').click();by('show-gps').click();
  update(cars);
  assert.equal(by('sl-date').value,date);
  assert.deepEqual([...storage.values()],[date]);
  by('sources-close').click();by('feeds').click();await flush();
  assert.equal(map.last.point,track.at(-1));
  const other=sample('',storage);
  other.update(cars);other.by('feeds').click();
  assert.equal(other.by('sl-date').value,date);
  assert.equal(other.map.last.point,null);
  other.by('sl-live').click();assert.equal(storage.size,0);
  assert.equal(other.map.last.point,cars[0].position);
  assert.equal(window.fleetHistory.dayOf(Date.parse(track[0].recorded_at)),date);
});
