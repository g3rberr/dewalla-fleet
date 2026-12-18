'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const root = process.argv[2] || __dirname;
const src = p => fs.readFileSync(path.join(root,p),'utf8');
const panel = src('panel.html').replace('@@FEEDS@@',()=>src('feeds.js'));
const parser = src('stage/report-worker.js');
const scripts = [...panel.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]);
assert.equal(scripts.length,2);
assert.match(panel,/baku\.gps\.az/);
assert.match(panel,/cabinet\.lukoil\.az/);
const markup = panel.split('<script>')[0];
let clock=Date.UTC(2026,1,1,12,30,0);
const iso = (delta=0)=>new Date(clock+delta).toISOString();
class Clock extends Date {
  constructor(...args){ super(...(args.length?args:[clock])); }
  static now(){return clock;}
}
class Dom extends EventTarget {
  constructor(tag,id,hidden=false) {
    super();
    Object.assign(this,{tag,id,hidden,open:false,dataset:{},children:[],textContent:'',disabled:false});
  }
  setAttribute(name,val){this[name]=val;}
  prepend(el){this.children.unshift(el);if(el.id) nodes.set(el.id,el);}
  append(el){this.children.push(el);}
  replaceChildren(...els){this.children=els;}
  querySelector(sel){assert.equal(sel,'.dot');return this.dot??=new Dom('span');}
  showModal(){this.open=true;}
  close(){this.open=false;}
  click(){if(!this.disabled)return this.onclick?.();}
}
const nodes = new Map([...markup.matchAll(/<([a-z0-9]+)\b([^>]*)\bid="([^"]+)"([^>]*)>/g)].map(m=>[m[3],new Dom(m[1],m[3],/\bhidden\b/.test(m[2]+m[4]))]));
nodes.set('fleet-export',new Dom('nav','fleet-export'));
const by = id => {assert.ok(nodes.has(id),'Unknown element '+id);return nodes.get(id)};
const document = Object.assign(new EventTarget(),{hidden:false,getElementById:by,createElement:t=>new Dom(t)});
const events=[], requests=[], pending=[], timers=new Map();
let tid=0,workers=0;
function fakeFetch(url,opts){
  if(url.startsWith('http:')){
    assert.equal(url,'http://127.0.0.1:38764/report');
    assert.equal(opts.headers['X-Dewalla-Fleet'],'1');
    assert.equal(opts.credentials,'omit');assert.equal(opts.mode,'cors');
    assert.equal(opts.referrerPolicy,'no-referrer');
  }else{
    assert.match(url,/^\/api\/(gps|fuel|month|fuel\/snapshot)$/);
    if(url==='/api/fuel/snapshot'){
      assert.equal(opts.headers['Content-Type'],'application/json');
      assert.equal(opts.method,'POST');
    }
    assert.equal(opts.headers['X-Fleet-View'],'1');
    assert.equal(opts.credentials,'same-origin');assert.equal(opts.cache,'no-store');
  }
  assert.equal(opts.redirect,'error');
  requests.push(url);
  return new Promise((resolve,reject)=>{
    const task={url,resolve,reject,body:opts.body};
    pending.push(task);
    opts.signal.addEventListener('abort',()=>{pending.splice(pending.indexOf(task),1);reject(Error('aborted'))});
  });
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
async function answer(key,data,status=200){
  const i=pending.findIndex(x=>x.url===(key==='local'?'http://127.0.0.1:38764/report':'/api/'+key));
  assert.ok(i>=0,'missing '+key+' request');
  const req=pending.splice(i,1)[0];
  req.resolve({status,ok:status===200,json:async()=>structuredClone(data)});
  await flush();
}
class ReportWorker{
  constructor(url){
    assert.equal(url,'/report-worker.js');
    this.scope={TextDecoder,TextEncoder,Date:Clock};
    this.scope.self=this.scope;
    this.scope.postMessage=data=>this.onmessage({data:structuredClone(data)});
    vm.runInNewContext(parser,this.scope,{timeout:1000,filename:'report-worker.js'});
    workers++;
  }
  postMessage(file){this.scope.onmessage({data:file}).catch(e=>{console.error(e);this.onerror?.(e)})}
  terminate(){workers--;}
}
const host={document,CustomEvent,Date:Clock,AbortController,Worker:ReportWorker};
const window=Object.assign(new EventTarget(),{fetch:fakeFetch,location:new URL('https://dewalla-fleet-view-61894.nanazon137.chatgpt.site/')});
window.addEventListener('dewalla-snapshot',e=>events.push(structuredClone(e.detail)));
host.window=window;
host.setTimeout=(fn,delay)=>{timers.set(++tid,{fn,delay,at:clock+delay});return tid};
host.clearTimeout=id=>timers.delete(id);
const ctx=vm.createContext(host);
for(const script of scripts) vm.runInContext(script,ctx,{timeout:1000,filename:'panel.html'});
const current=()=>window.dewallaSnapshot;
const delays=()=>[...timers.values()].map(x=>x.delay).sort((a,b)=>a-b);
async function advance(ms){
  const to=clock+ms;
  for(let i=0;;i++){
    assert.ok(i<100,'timer storm');
    const due=[...timers.entries()].filter(([,t])=>t.at<=to).sort((a,b)=>a[1].at-b[1].at)[0];
    if(!due)break;
    const [id,t]=due;timers.delete(id);
    clock=Math.max(clock,t.at);
    t.fn();await flush();
  }
  clock=to;
}
const visibility=hidden=>{document.hidden=hidden;document.dispatchEvent(new Event('visibilitychange'))};
const select=(content,size=Buffer.byteLength(content))=>by('fuel-file').onchange({target:{files:[{size,name:'sample.csv',text:async()=>content}]}});
const gps={synced_at:iso(),vehicles:[
 {plate_number:'T-01',position:{is_fresh:true,recorded_at:iso(-5000),latitude:20,longitude:10,speed_kmh:37.5}},
 {plate_number:'T-02',position:{is_fresh:true,recorded_at:iso(-660000),latitude:21,longitude:11,speed_kmh:0}},
 {plate_number:'T-03',position:null},
]};
const fuel={synced_at:iso(),account_balance_azn:21.97,skipped:1,refuels:[
 {vehicle_plate:'T-01',liters:1.75,amount_azn:1.01},
 {vehicle_id:null,vehicle_plate:null,liters:2.5,amount_azn:3.26},
 {vehicle_id:'V-2',liters:0.25,amount_azn:0.12},
]};
async function main(){
  assert.deepEqual(requests,['/api/gps','/api/fuel']);
  assert.equal(current().gps_status,'loading');assert.equal(current().fuel_status,'loading');
  assert.equal(events.length,1);
  assert.equal(by('fuel-overview').hidden,true);
  assert.equal(by('fuel-sync').disabled,true);assert.equal(by('gps-sync').disabled,true);
  by('feeds').click();assert.ok(by('sources').open);by('sources-close').click();assert.ok(!by('sources').open);
  console.log('PASS initial loading, parallel same-origin requests, open/close panel');
  await answer('fuel',fuel);
  assert.equal(current().gps_status,'loading');assert.equal(current().fuel_status,'ok');
  assert.equal(by('fuel-total').textContent,'4,39 ₼');
  assert.match(by('fuel-detail').textContent,/операций 3 · 4,50 л/);
  assert.match(by('fuel-notes').textContent,/Баланс 21,97 ₼ · Без привязки к машине 3,26 ₼ · Пропущено строк 1/);
  await answer('gps',gps);
  assert.equal(current().gps_status,'ok');
  assert.equal(events.length,3);
  assert.equal(by('gps-ind').dataset.tone,'old');
  assert.match(by('gps-status').textContent,/1 из 3.*16:30/);
  const rows=by('gps-cars').children;
  assert.equal(rows.length,3); assert.ok(rows[0].href.includes('mlat=20&mlon=10'));
  assert.equal(rows[0].children[0].children[1].textContent,'38 км/ч');
  assert.equal(rows[1].dataset.old,'1');assert.equal(current().vehicles[1].position.is_fresh,false);
  assert.equal(rows[2].href,undefined);assert.equal(rows[2].children[0].children[1].textContent,'Нет координат');
  assert.deepEqual(delays(),[4000,600000]);
  console.log('PASS Baku clock, fresh and stale signal, missing location, financial totals, unassigned amount and skipped rows');

  const both=window.dewallaRefresh();
  const concurrent=window.dewallaRefresh();
  assert.equal(pending.length,2);
  clock+=10000;
  await answer('gps',{...gps,synced_at:iso()});await answer('fuel',{...fuel,synced_at:iso()});await both;await concurrent;
  assert.equal(events.length,3);
  console.log('PASS simultaneous refreshes coalesce, unchanged payloads with new sync timestamps dispatch no events');
  const one=by('gps-sync').click();
  await answer('gps',{error:'GPS_NETWORK',retry:55},503);await one;
  assert.equal(current().gps_status,'error');assert.equal(current().vehicles[0].position.is_fresh,false);
  assert.equal(current().fuel_status,'ok');assert.equal(by('fuel-total').textContent,'4,39 ₼');assert.equal(by('gps-ind').dataset.tone,'issue');
  assert.deepEqual(delays(),[55000,600000]);
  const recovery=by('gps-sync').click();
  await answer('gps',{vehicles:[gps.vehicles[0]],synced_at:iso()});await recovery;
  assert.equal(by('gps-ind').dataset.tone,'ok');
  const failed=window.dewallaRefresh('fuel');
  await answer('fuel',{error:'LUKOIL_AUTH'},503);await failed;
  assert.equal(current().fuel_status,'error');assert.equal(current().gps_status,'ok');assert.equal(current().vehicles[0].position.is_fresh,true);
  assert.match(by('fuel-status').textContent,/Показан отчёт от/);assert.equal(by('fuel-total').textContent,'4,39 ₼');assert.deepEqual(delays(),[4000]);
  console.log('PASS isolated GPS failure, retry and recovery, LUKOIL failure with last known totals and no auth retry');
  visibility(true);assert.deepEqual(delays(),[]);clock+=11*60000;visibility(false);
  assert.equal(current().vehicles[0].position.is_fresh,false);assert.equal(pending.length,1);
  await answer('gps',{vehicles:[{plate_number:'NEW',position:{...gps.vehicles[0].position,recorded_at:iso()}}],synced_at:iso()});
  assert.equal(current().vehicles[0].position.is_fresh,true);
  console.log('PASS hidden tab pauses timers, stale signal re-evaluated on return, fresh position recovered');

  const staleFetch=by('fuel-sync').click();
  const csv=['Номер карты;АЗС;Товар;Номер транзакции;Дата и время;Количество;Сумма продажи',
    '0000000000001234;АЗС-1;Diesel;87001;01-02-2026 09:15;27,2727;30'].join('\n');
  await select(csv);
  assert.equal(workers,0);
  assert.equal(current().fuel_status,'imported',by('file-result').textContent);
  assert.equal(by('fuel-total').textContent,'30,00 ₼');assert.equal(current().refuels.length,1);
  assert.ok(!JSON.stringify(current()).includes('0000000000001234'));
  const before=events.length;
  await answer('fuel',fuel);await staleFetch;assert.equal(events.length,before);
  assert.equal(current().fuel_status,'imported');assert.equal(by('fuel-total').textContent,'30,00 ₼');
  await select('invalid');assert.match(by('file-result').textContent,/сохранены/);
  assert.equal(by('fuel-total').textContent,'30,00 ₼');
  await select('over',5242881);assert.match(by('file-result').textContent,/слишком большой/);assert.equal(events.length,before);
  assert.equal(workers,0);assert.deepEqual(delays(),[4000]);
  await window.dewallaRefresh('fuel');assert.equal(pending.length,0);assert.ok(by('sources').open);
  const back=by('fuel-sync').click();await answer('fuel',{refuels:[],cards:[],account_balance_azn:0,synced_at:iso()});await back;
  assert.equal(current().fuel_status,'empty');assert.equal(by('fuel-total').textContent,'0,00 ₼');assert.equal(by('fuel-notes').textContent,'Баланс 0,00 ₼');
  assert.deepEqual(delays(),[4000,600000]);
  console.log('PASS real browser worker parser in VM, CSV import, late response isolation, invalid and oversized files, return to account and zero balance');
  const gpsUpdate=window.dewallaRefresh('gps');
  const named={...gps,vehicles:gps.vehicles.slice(0,2).map((v,i)=>({...v,id:String(i+50),name:i?'FORD TRANSİT':'MERCEDES SPRİNTER'}))};
  await answer('gps',named);await gpsUpdate;
  assert.equal(pending.length,1);assert.equal(pending[0].url,'/api/month');
  const month={vehicles:[{id:'51',days:[{date:'2026-02-01',distance_km:12}],trips:[]}],status:'partial',more:true,synced_at:iso()};
  await answer('month',month);
  assert.equal(current().month_status,'partial');
  assert.equal(current().vehicles[0].days,undefined);
  assert.equal(current().vehicles[1].days[0].distance_km,12);
  assert.ok(delays().includes(1800));
  const refreshMonth=window.dewallaRefresh('month');
  await answer('month',{...month,status:'ok',more:false});await refreshMonth;
  assert.equal(current().month_status,'ok');
  assert.ok(delays().includes(1800000));
  const otherTimers=[...timers.entries()].filter(([,t])=>[600000,1800000].includes(t.delay));
  assert.equal(otherTimers.length,2);
  const pollCount=events.length,initialRows=by('gps-cars').children,starts=clock;
  await advance(3999);assert.equal(pending.length,0);
  await advance(1);assert.equal(pending.length,1);assert.equal(pending[0].url,'/api/gps');
  assert.equal(by('gps-sync').textContent,'Обновить');
  const sameRequest=window.dewallaRefresh('gps');
  assert.equal(pending.length,1);
  await advance(725);
  await answer('gps',{...named,synced_at:iso()});await sameRequest;
  assert.ok(delays().includes(3275));
  assert.equal(events.length,pollCount);
  assert.equal(by('gps-cars').children,initialRows);
  await advance(3274);assert.equal(pending.length,0);
  await advance(1);assert.equal(clock-starts,8000);assert.equal(pending.length,1);
  await advance(9500);assert.equal(pending.length,1);
  await answer('gps',{...named,synced_at:iso()});
  assert.ok(delays().includes(2500));
  assert.equal(events.length,pollCount);
  await advance(2499);assert.equal(pending.length,0);
  await advance(1);assert.equal(clock-starts,20000);assert.equal(pending.length,1);
  assert.ok(otherTimers.every(([id,t])=>timers.get(id)===t));
  console.log('PASS 4 s GPS start cadence, coalescing, long responses skip missed slots, monthly/fuel timers untouched');

  const sample=structuredClone(named);
  sample.vehicles[0].position.recorded_at=iso(-599500);
  await answer('gps',sample);assert.equal(current().vehicles[0].position.is_fresh,true);
  assert.equal(events.length,pollCount+1);
  await advance(4000);
  await answer('gps',sample);assert.equal(current().vehicles[0].position.is_fresh,false);
  assert.equal(events.length,pollCount+2);
  sample.vehicles[0].position.recorded_at=iso();
  sample.vehicles[0].track=[{latitude:10,longitude:10,recorded_at:iso(-3595000)}];
  await advance(4000);await answer('gps',sample);
  assert.equal(current().vehicles[0].track.length,1);
  assert.equal(events.length,pollCount+3);
  assert.equal(current().vehicles[1].days[0].distance_km,12);
  await advance(4000);await answer('gps',sample);
  assert.equal(current().vehicles[0].track.length,0);
  assert.equal(events.length,pollCount+4);
  sample.vehicles[0].position.recorded_at=iso();
  await advance(4000);await answer('gps',sample);
  assert.equal(events.length,pollCount+5);
  assert.equal(current().vehicles[0].position.recorded_at,sample.vehicles[0].position.recorded_at);
  assert.match(by('gps-cars').children[0].children.at(-1).children[0].textContent,/\d+:\d+:\d+/);
  const unchanged=by('gps-cars').children;
  sample.vehicles[0].track.push({latitude:11,longitude:11,recorded_at:iso()});
  await advance(4000);await answer('gps',sample);
  assert.equal(events.length,pollCount+6);
  assert.equal(by('gps-cars').children,unchanged);
  await advance(4000);await answer('gps',sample);
  assert.equal(events.length,pollCount+6);
  assert.ok(otherTimers.every(([id,t])=>timers.get(id)===t));
  console.log('PASS exact fix timestamps, fresh/stale boundary and one-hour track expiry, unchanged DOM and Flutter preserved');

  await advance(4000);await answer('gps',{error:'BUSY'},503);
  assert.ok(delays().includes(4500));
  await advance(4499);assert.equal(pending.length,0);await advance(1);
  await advance(800);await answer('gps',{error:'GPS_RATE',retry:180},503);
  await advance(179999);assert.equal(pending.length,0);
  await advance(1);assert.equal(pending.length,1);
  await answer('gps',{error:'GPS_NETWORK'},503);
  await advance(59999);assert.equal(pending.length,0);await advance(1);
  assert.equal(pending.length,1);
  visibility(true);
  await answer('gps',sample);
  assert.deepEqual(delays(),[]);
  await advance(10000);await window.dewallaRefresh('gps');
  assert.equal(pending.length,0);
  visibility(false);
  assert.equal(pending.length,1);
  await answer('gps',sample);
  visibility(true);await advance(8100);visibility(false);visibility(false);
  assert.equal(pending.length,1);
  await answer('gps',{error:'GPS_AUTH'},503);
  await advance(30000);assert.equal(pending.length,0);
  const resume=window.dewallaRefresh('gps');
  await answer('gps',sample);await resume;
  assert.ok(delays().includes(4000));
  assert.equal(current().month_status,'ok');
  assert.equal(current().fuel_status,'empty');
  console.log('PASS BUSY and rate/network backoff, no GPS auth loop, muted hidden-tab requests, one refresh after resume');
  const pc=by('fuel-connect').click();
  assert.equal(pending.length,1);await answer('local',fuel);await pc;
  assert.equal(current().refuels.length,3);assert.match(by('fuel-status').textContent,/С ПК/);
  const remote=by('fuel-connect').click();
  await answer('fuel',{error:'LUKOIL_NETWORK'},503);await remote;
  assert.equal(current().fuel_status,'error');assert.equal(current().refuels,undefined);
  assert.equal(current().vehicles[1].days[0].distance_km,12);
  console.log('PASS month data merged by id, partial load and renewal; PC connection toggles independently');

  const domain='https://dewalla-fleet-view-61894.nanazon137.chatgpt.site';
  window.location={origin:domain};
  let got;
  window.postMessage=(m,origin)=>{assert.equal(origin,domain);got=m};
  function deliver(origin,source,refuels){
    const e=new Event('message');
    Object.assign(e,{source,origin,data:{nonce:'receipt',type:'dewalla-visible-report',report:{synced_at:iso(),cards:[],refuels}}});
    window.dispatchEvent(e);
  }
  const valid=[{id:'42',station:'Fixture',liters:7.1,amount_azn:12.34,occurred_at:iso(),card_suffix:'9876'}];
  deliver('https://else.invalid',window,valid);deliver(domain,{},valid);
  assert.equal(got,undefined);
  deliver(domain,window,[{...valid[0],card_suffix:'0123456789012345'}]);
  assert.equal(got.ok,false);
  deliver(domain,window,valid);
  assert.equal(got.ok,true);assert.equal(current().fuel_status,'imported');
  assert.equal(current().refuels[0].amount_azn,12.34);assert.equal(current().account_balance_azn,null);
  assert.equal(current().vehicles[1].days[0].distance_km,12);
  assert.match(by('fuel-status').textContent,/из кабинета/);
  console.log('PASS Fleet receives approved same-window masked reports and rejects foreign and malformed transfers');

  const snapshotURL='/api/fuel/snapshot';
  const saves=()=>requests.filter(u=>u===snapshotURL).length;
  const snapshotBody=()=>JSON.parse(pending.find(r=>r.url===snapshotURL).body);
  const postResult=async(action,status=200)=>{
    await answer('fuel/snapshot',{ok:status===200},status);
    await action;
  };
  assert.equal(saves(),0,'Previously imported CSV, PC and tab data remain local by default');
  assert.equal(by('fuel-save').hidden,false);
  const firstSave=by('fuel-save').click();
  assert.equal(snapshotBody().source,'extension');
  assert.equal(snapshotBody().report.refuels[0].card_suffix,'9876');
  assert.equal(snapshotBody().report.account_balance_azn,null);
  assert.equal(snapshotBody().report.vehicles,undefined);
  by('fuel-save').click();assert.equal(saves(),1);
  await postResult(firstSave);
  assert.equal(by('fuel-save').hidden,true);
  assert.equal(by('fuel-forget').hidden,false);
  assert.match(by('fuel-status').textContent,/копия на сервере/);
  by('fuel-forget-yes').click();
  assert.equal(saves(),1,'Cannot remove without confirmation');
  by('fuel-forget').click();
  assert.equal(by('fuel-forget-confirm').hidden,false);
  by('fuel-forget-cancel').click();
  assert.equal(by('fuel-forget-confirm').hidden,true);
  assert.equal(saves(),1);
  by('fuel-forget').click();
  const forget=by('fuel-forget-yes').click();
  assert.deepEqual(snapshotBody(),{forget:true});
  await postResult(forget);
  assert.equal(current().fuel_status,'imported');
  assert.equal(by('fuel-save').hidden,false);
  assert.match(by('fuel-status').textContent,/этой вкладке/);
  console.log('PASS explicit extension snapshot, double-click guard, two-step removal and local selection retention');

  await select(csv);
  assert.equal(saves(),2);
  const refused=by('fuel-save').click();
  assert.equal(snapshotBody().source,'file');
  assert.equal(snapshotBody().report.refuels[0].amount_azn,30);
  assert.ok(!JSON.stringify(snapshotBody()).includes('0000000000001234'));
  await postResult(refused,400);
  assert.match(by('fuel-storage-note').textContent,/дату выгрузки/);
  assert.equal(by('fuel-save').disabled,false);
  await postResult(by('fuel-save').click(),503);
  assert.match(by('fuel-storage-note').textContent,/Хранилище/);
  assert.equal(current().fuel_status,'imported');
  const manual=by('fuel-sync').click();
  await answer('fuel',{error:'LUKOIL_NETWORK',stage:'step1_tls',phase:'landing'},503);await manual;
  assert.equal(current().fuel_status,'imported');
  assert.equal(current().refuels[0].amount_azn,30);
  assert.match(current().fuel_message,/открытии кабинета.+защищённое соединение/);
  assert.doesNotMatch(current().fuel_message,/парол|step|tls/i);

  const localRead=by('fuel-connect').click();
  const raw={...fuel,cards:[],refuels:[{...valid[0],card_number:'0000000000009876'}],secret:'PRIVATE_Z',password:'PRIVATE_X'};
  await answer('local',raw);await localRead;
  assert.equal(saves(),4);
  const storePC=by('fuel-save').click();
  assert.equal(snapshotBody().source,'pc');
  assert.doesNotMatch(JSON.stringify(snapshotBody()),/PRIVATE_|0000000000009876|card_number/);
  await postResult(storePC);
  assert.equal(current().fuel_status,'ok');
  console.log('PASS opt-in file/PC snapshots, no raw card or unknown fields, failure diagnostics without losing an import');

  const remoteRead=by('fuel-connect').click();
  await answer('fuel',{error:'LUKOIL_NETWORK',retry:120,stage:'step1_503',phase:'landing'},503);await remoteRead;
  assert.equal(current().fuel_status,'error');
  assert.match(by('fuel-status').textContent,/открытии кабинета.+временно недоступен/);
  assert.doesNotMatch(by('fuel-status').textContent,/парол|step|503/i);
  const stale={...fuel,refuels:valid,saved_source:'pc',saved_error:'LUKOIL_NETWORK',stage:'step5_timeout',phase:'purchases',has_snapshot:true,retry:120};
  const retry=by('fuel-sync').click();await answer('fuel',stale);await retry;
  assert.equal(current().fuel_status,'stale');assert.equal(current().fuel_error,'LUKOIL_NETWORK');
  assert.match(current().fuel_message,/загрузке покупок.+истекло время.+копия от 01.02.2026.+по Баку.+с ПК/i);
  assert.equal(by('fuel-ind').dataset.tone,'old');assert.equal(by('fuel-total').textContent,'12,34 ₼');
  assert.equal(by('fuel-save').hidden,true);
  assert.equal(by('fuel-forget').hidden,false);
  assert.ok(delays().includes(120000));
  for(const [phase,label] of [['limits','лимитов'],['registry','списка карт'],['report','открытии отчёта'],['login','входе'],['balance','баланса']]){
    const x=by('fuel-sync').click();
    await answer('fuel',{...stale,saved_source:'auto',phase,stage:'step2_timeout'});await x;
    assert.match(current().fuel_message,new RegExp(label));
    assert.doesNotMatch(current().fuel_message,/парол|доступ отклонен|step|timeout/i);
  }
  by('fuel-forget').click();await postResult(by('fuel-forget-yes').click());
  assert.equal(current().fuel_status,'error');
  assert.equal(current().refuels,undefined);
  assert.equal(by('fuel-overview').hidden,true);
  const freshRead=by('fuel-sync').click();await answer('fuel',{...fuel,has_snapshot:true});await freshRead;
  assert.equal(current().fuel_status,'ok');
  assert.equal(current().fuel_error,null);
  assert.equal(current().fuel_message,'');
  assert.equal(by('fuel-forget').hidden,false);
  assert.equal(by('fuel-save').hidden,true);
  console.log('PASS stale dates and reasons for all portal phases, removal, fresh restore, no raw stage or false password diagnosis');

  // Binding changes must invalidate the Atlas snapshot even if the source
  // timestamp and number of transactions do not change.
  const pendingBinding=by('fuel-sync').click();
  await answer('fuel',{...fuel,binding_status:'pending',binding_retry_after:60});await pendingBinding;
  assert.ok(delays().includes(60000));
  const v=current().fuel_revision;
  const completedBinding=by('fuel-sync').click();
  await answer('fuel',{...fuel,binding_status:'complete'});await completedBinding;
  assert.equal(current().binding_status,'complete');assert.ok(current().fuel_revision>v);
  const invalidBinding=by('fuel-sync').click();
  await answer('fuel',{...fuel,binding_status:'pending',binding_retry_after:1});await invalidBinding;
  assert.ok(delays().includes(600000)); assert.ok(!delays().includes(1000));
  console.log('PASS binding state advances the feed revision without a count or timestamp change');

  // A local, preview or unauthorized tab must never post an imported report.
  const beforeLocal=saves();
  window.location={origin:'http://127.0.0.1:3000',hostname:'127.0.0.1'};
  await select(csv);
  assert.equal(by('fuel-storage').hidden,true);
  by('fuel-save').click();
  by('fuel-forget').click();by('fuel-forget-yes').click();
  assert.equal(saves(),beforeLocal);
  console.log('PASS no manual cloud snapshot on an unrecognized origin');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
