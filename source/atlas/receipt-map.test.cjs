'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const src=n=>fs.readFileSync(path.join(__dirname,n),'utf8');
const at='2026-11-03T22:10:30Z',ts=Date.parse(at),date='2026-11-04';
const spot=(seconds=0,longitude=49.88)=>({latitude:40.4,longitude,recorded_at:new Date(ts+seconds*1000).toISOString()});
class Node {
 constructor(tag){this.tag=tag;this.children=[];this.textContent='';this.attrs={}}
 append(...nodes){this.children.push(...nodes)}
 replaceChildren(...nodes){this.children=nodes}
 setAttribute(k,v){this.attrs[k]=v}
 querySelector(){return null}
 text(){return this.textContent+' '+this.children.map(c=>c.text()).join(' ')}
}
function boot({privateCar=false,points=[spot(8)],station=true,pending,readyCrew=true,retained=null,checkedAt=null}={}){
 const events=new Map(),reads=[],updates=[],markers=[],destroyed=[],nav=[];
 const window={AtlasControls:{},addEventListener:(k,f)=>events.set(k,f),removeEventListener:k=>events.delete(k),
  fleetHistory:{read:(v,d,opts)=>{reads.push([v,d,opts.signal]);return pending||Promise.resolve({vehicle_id:7,date,track:points})}},
  createFleetMap:()=>({update:p=>updates.push(p),fit(){},preview:(s,paired)=>markers.push([s,paired]),destroy:()=>destroyed.push(1)}),
  AtlasReceiptEvidence:{loadCatalog:async()=>[],describe:()=>({gps:retained,place:{status:station?'matched':'unmatched',label:station?'Совпадение в справочнике':'Нет точной станции',station:station?{name:'Test fuel',latitude:40.41,longitude:49.88,attribution:'OpenStreetMap',checkedAt}:null}})}};
 const sandbox={window,Intl,Date,URLSearchParams,queueMicrotask,AbortController,document:{createElement:t=>new Node(t)}};
 vm.runInNewContext(src('finance.js'),sandbox);vm.runInNewContext(src('map.js'),sandbox);vm.runInNewContext(src('journey.js'),sandbox);vm.runInNewContext(src('shifts.js'),sandbox);
 const tx={id:'sale-test',vehicleId:'7',vehicleAttribution:'provider',occurred_at:at,amount_azn:22,day:date,station:'АЗС из выписки'};
 const crew=readyCrew?{role:'owner',drivers:privateCar?[{vehicleId:7}]:[],shifts:[]}:{};
 const c={go:(...p)=>nav.push(p),crew,params:new URLSearchParams('receipt=sale-test&origin=receipt-evidence&at=2004-01-01&latitude=14&longitude=12&vehicle=911&date=2040-01-01'),
   day:t=>new Date(+new Date(t)+14400000).toISOString().slice(0,10),money:v=>v+' ₼',from:'2026-11-01',to:'2026-11-30',allTx:[tx],
   data:{refuels:[tx]},cars:[{id:'7',model:'Test fleet',plate:'TEST FLEET',raw:{id:7}}]};
 const root=new Node('root');
 return {window,helpers:window.AtlasMap,root,c,tx,reads,updates,markers,destroyed,nav,events,mount:()=>window.AtlasMap.mount(root,c)};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));
test('resolves exact unique receipt only in the selected financial scope',()=>{
 const b=boot(),get=()=>b.helpers.receiptSelection(b.c,'sale-test');
 assert.equal(get().allowGPS,true);assert(!b.helpers.receiptSelection(b.c,'another').tx);
 b.c.data.refuels.push({...b.tx});assert(!get().tx);b.c.data.refuels.pop();
 b.c.carId='8';assert(!get().tx);b.c.carId='';b.c.to='2026-11-03';assert(!get().tx);
});
test('no invented point for missing / expired / ambiguous fixes; coordinates must be finite',()=>{
 const {helpers:h}=boot();assert.equal(h.receiptPoint([spot(181)],ts),null);
 assert.equal(h.receiptPoint([spot(-10),spot(10,49.89)],ts),null);
 assert.equal(h.receiptPoint([{...spot(),longitude:null}],ts),null);
 assert.equal(h.receiptPoint([spot(179)],ts).recorded_at,spot(179).recorded_at);
 assert.equal(h.receiptMeters(spot(),spot()),0);
});
test('historic link ignores URL overrides, uses Baku day and displays two different evidentiary markers with no trajectory',async()=>{
 const b=boot(),off=b.mount();await settle();
 assert.deepEqual(b.reads.map(a=>a.slice(0,2)),[['7',date]]);
 const last=b.updates.at(-1),pin=b.markers.at(-1);
 assert.equal(last.vehicles.length,1);assert.equal(last.track.length,0);assert.equal(last.point.recorded_at,spot(8).recorded_at);
 assert.equal(pin[0].latitude,40.41);assert.equal(pin[1],true);
 assert.match(b.root.text(),/8 с после покупки/);assert.match(b.root.text(),/Между точками/);off();assert.equal(b.destroyed.length,1);
});
test('restricted vehicle: public station only; no archive request, position, or preloaded track',async()=>{
 const b=boot({privateCar:true});b.c.cars[0].raw.position=spot();b.c.cars[0].raw.track=[spot()];
 const off=b.mount();await settle();assert.equal(b.reads.length,0);assert.equal(b.updates.at(-1).vehicles.length,0);assert.equal(b.markers.at(-1)[1],false);
 assert.match(b.root.text(),/Трек не запрашивается/);off();
});
test('station mismatch is not replaced by guessed coordinates; no qualifying fix leaves honest empty state',async()=>{
 const b=boot({points:[spot(1000)],station:false});const off=b.mount();await settle();
 assert.equal(b.markers.length,0);assert.equal(b.updates.length,0);assert.match(b.root.text(),/Нет подтверждённых координат/);off();
});
test('revoking access while archive is in flight aborts first request and discards stale reply',async()=>{
 let release;const pending=new Promise(r=>release=r),b=boot({pending});
 const off=b.mount();await settle();b.helpers.crewChanged({role:'owner',drivers:[{vehicleId:7}],shifts:[]});await settle();
 assert.equal(b.reads[0][2].aborted,true);release({vehicle_id:7,date,track:[spot()]});await settle();
 assert(!b.updates.some(x=>x.point));off();
});
test('denied sessions never fetch a station, archive, or map through receipt-only deep link',async()=>{
 const b=boot({readyCrew:false});b.c.params.delete('origin');const off=b.mount();await settle();assert.equal(b.reads.length,0);assert.equal(b.updates.length,0);assert.match(b.root.text(),/только владельцу/);off();
});
test('retained network match stays separate from a public branch and a private vehicle marker',async()=>{
 const b=boot({privateCar:true,retained:{status:'near_network',distanceM:11,timeDeltaSeconds:7},checkedAt:'2026-12-18'});
 Object.assign(b.tx,{fuel_type:'Дизель',liters:61.25});
 const off=b.mount();await settle();const body=b.root.text();
 assert.match(body,/22 ₼ · Дизель · 61,25 л/);
 assert.match(body,/Дата сверки каталога\s+18\.12\.2026/);
 assert.match(body,/11 м от АЗС сети · разница по времени 7 с\. Не установлено, что это станция на карте/);
 assert.doesNotMatch(body,/11 м от АЗС из чека/);
 assert.match(body,/Трек не запрашивается/);assert.equal(b.reads.length,0);assert(!b.updates.some(v=>v.point));off();
});
test('missing product, catalog date and binding are not invented; corrected receipt shows on refresh',async()=>{
 const b=boot({privateCar:true,retained:{status:'unverified',distanceM:null,timeDeltaSeconds:null}});
 const off=b.mount();await settle();assert.match(b.root.text(),/Товар не указан/);
 assert.doesNotMatch(b.root.text(),/Дата сверки каталога|Сохранённая сверка чека|0 л/);
 Object.assign(b.tx,{fuel_type:'Иной товар',liters:null,amount_azn:7.5});b.events.get('dewalla-snapshot')();await settle();
 assert.match(b.root.text(),/7\.5 ₼ · Иной товар/);assert.doesNotMatch(b.root.text(),/22 ₼|0 л/);off();
});
test('code-level retained match is explicitly labelled and not a refueling claim',async()=>{
 const b=boot({privateCar:true,retained:{status:'at_station',distanceM:0,timeDeltaSeconds:0}});
 const off=b.mount();await settle();
 assert.match(b.root.text(),/0 м от АЗС из чека · разница по времени 0 с\. Не подтверждает заправку/);
 assert.equal(b.reads.length,0);off();
});
function atlasFixture(options={}){
 const b=boot(options); const second={...b.tx,id:'earlier',station:'Second station',amount_azn:19,liters:17};
 b.c.params=new URLSearchParams('origin=off-hours-fuel');
 b.c.allTx=[b.tx,second];b.c.data.refuels=[b.tx,second];
 b.window.AtlasReports={afterHoursFuel:()=>({complete:true,pending:false,fleet:{out:{amount:41,count:2,rows:[b.tx,second]}}})};
 b.episode={from:new Date(ts-60000).toISOString(),to:new Date(ts+60000).toISOString(),km:1.2,routeAllowed:true};
 b.episodes=[b.episode];
 b.window.AtlasJourney={...b.window.AtlasJourney,afterHoursSummary:()=>({rows:[{id:'7',episodes:b.episodes}]})};
 b.window.AtlasReceiptEvidence.describe=(t)=>({gps:options.retained,place:{status:'matched',label:'verified',station:{name:t.station,latitude:40.4,longitude:t.id===second.id?49.9:49.88,source:'lukoil_locator'}}});
 b.walk=fn=>{const q=[b.root];while(q.length){const n=q.shift();if(fn(n))return n;q.push(...n.children)}};
 return b;
}
test('map-first outside-hours aggregate draws actual station pins without a vehicle request and never connects them',async()=>{
 const b=atlasFixture(),off=b.mount();await settle();
 assert.equal(b.reads.length,0);let payload=b.updates.at(-1);
 assert.deepEqual(Array.from(payload.receiptPins,p=>p.id),['sale-test','earlier']);
 assert.equal(payload.track.length,0);assert.equal(payload.point,null);assert.equal(payload.vehicles.length,0);
 assert.match(b.root.text(),/41 ₼/);assert.match(b.root.text(),/01.11.2026 — 30.11.2026/);
 const event=b.walk(n=>n.attrs['data-receipt-event']==='sale-test');event.onclick();await settle();payload=b.updates.at(-1);
 assert.equal(b.reads.length,1);assert.equal(event.attrs['aria-pressed'],'true');assert.equal(payload.point.recorded_at,spot(8).recorded_at);
 assert.equal(payload.receiptPins.filter(p=>p.active).length,1);assert.equal(payload.track.length,0);
 assert.match(b.root.text(),/Длительность стоянки неизвестна/);assert.match(b.root.text(),/Время оплаты попало в интервал/);
 b.walk(n=>n.className==='am-atlas-fit').onclick();await settle();assert.equal(b.updates.at(-1).point,null);off();
});
test('off-hours deep link does not reveal other-scope receipt and restricted selection never requests a track',async()=>{
 const b=atlasFixture({privateCar:true});b.c.params.set('receipt','outside-scope');
 const off=b.mount();await settle();assert.equal(b.reads.length,0);assert.match(b.root.text(),/не входит/);assert(!b.updates.at(-1).receiptPins.some(p=>p.active));
 b.walk(n=>n.attrs['data-receipt-event']==='sale-test').onclick();await settle();
 assert.equal(b.reads.length,0);assert.match(b.root.text(),/Точная позиция закрыта/);assert.equal(b.updates.at(-1).vehicles.length,0);off();
});
test('valid requested receipt survives an initially pending role and binding state without requesting private history',async()=>{
 const b=atlasFixture({privateCar:true});const owner=b.c.crew;b.c.crew={};b.c.params.set('receipt','sale-test');
 const off=b.mount();await settle();assert(!b.updates.length);assert(!b.reads.length);assert.doesNotMatch(b.root.text(),/Test fleet/);
 b.helpers.crewChanged(owner);await settle();assert(b.updates.at(-1).receiptPins.find(p=>p.id==='sale-test').active);assert(!b.reads.length);off();
});
test('unmapped selected receipt is not located at another station; other legitimate pins still visible',async()=>{
 const b=atlasFixture({privateCar:true}),describe=b.window.AtlasReceiptEvidence.describe;
 b.window.AtlasReceiptEvidence.describe=t=>t.id==='sale-test'?{place:{status:'unmatched',label:'Нет точного совпадения'}}:describe(t);
 const off=b.mount();await settle();b.walk(n=>n.attrs['data-receipt-event']==='sale-test').onclick();await settle();
 const payload=b.updates.at(-1);assert.deepEqual(Array.from(payload.receiptPins,p=>p.id),['earlier']);assert(!payload.receiptPins[0].active);
 assert(!payload.point);assert(!b.reads.length);assert.match(b.root.text(),/Нет точного совпадения/);off();
});
test('changing selected event aborts an in-flight authorized fix; no stale point after clearing selection',async()=>{
 let finish;const b=atlasFixture({pending:new Promise(r=>finish=r)}),off=b.mount();await settle();
 b.walk(n=>n.attrs['data-receipt-event']==='sale-test').onclick();await settle();b.walk(n=>n.className==='am-atlas-fit').onclick();
 assert(b.reads[0][2].aborted);finish({vehicle_id:7,date,track:[spot(8)]});await settle();
 assert(!b.updates.some(p=>p.point));off();
});
function replayQuery(b){
 return new URLSearchParams({view:'map',origin:'off-hours-replay',purchase:b.tx.id,vehicle:'7',date,
  at:b.episode.from,until:b.episode.to,from:b.c.from,to:b.c.to,period:'previous-month'});
}
test('authorized CTA opens exact provider trip without replacing the existing period/vehicle scope',async()=>{
 const b=atlasFixture(),off=b.mount();await settle();
 assert(!b.walk(n=>n.className==='a-btn am-atlas-replay'));assert.equal(b.reads.length,0);
 b.walk(n=>n.attrs['data-receipt-event']==='sale-test').onclick();await settle();
 const play=b.walk(n=>n.className==='a-btn am-atlas-replay');assert.equal(play.textContent,'Маршрут на момент покупки');
 play.onclick();
 const [view,params]=b.nav[0];assert.equal(view,'map');
 assert.deepEqual({...params},{origin:'off-hours-replay',purchase:'sale-test',vehicle:'7',date,at:b.episode.from,until:b.episode.to});
 b.c.params=replayQuery(b);const resolved=b.helpers.replaySelection(b.c);
 assert.equal(resolved.id,'7');assert.equal(resolved.date,date);assert.equal(resolved.at,ts);
 assert.deepEqual({...resolved.trip},{started_at:b.episode.from,ended_at:b.episode.to});
 assert.notEqual(resolved.at,resolved.from);assert.notEqual(resolved.at,resolved.to);off();
});
test('restricted purchase explains missing route on card and direct link without entering player/reading GPS',async()=>{
 const b=atlasFixture({privateCar:true}),off=b.mount();await settle();
 b.walk(n=>n.attrs['data-receipt-event']==='sale-test').onclick();await settle();
 assert(!b.walk(n=>n.className==='a-btn am-atlas-replay'));
 assert.match(b.walk(n=>n.className==='am-atlas-replay-note').text(),/вне смены закрыт/);off();
 b.c.params=replayQuery(b);
 b.window.fleetMonitor={attach:()=>assert.fail('private replay attached')};
 const cleanup=b.mount();assert.match(b.root.text(),/вне смены закрыт/);assert.equal(b.reads.length,0);
 b.walk(n=>n.className==='a-btn am-atlas-back').onclick();
 const [view,params]=b.nav[0];assert.equal(view,'map');assert.deepEqual({...params},{origin:'off-hours-fuel',receipt:'sale-test'});
 cleanup();
});
test('tampered replay link, stale click, ambiguous interval or gap cannot open a plausible route',async()=>{
 const b=atlasFixture(),off=b.mount();await settle();
 b.walk(n=>n.attrs['data-receipt-event']==='sale-test').onclick();await settle();
 const play=b.walk(n=>n.className==='a-btn am-atlas-replay');
 b.episodes.push({...b.episode,to:new Date(ts+90000).toISOString()});play.onclick();await settle();
 assert.equal(b.nav.length,0);assert.match(b.walk(n=>n.className==='am-atlas-replay-note').text(),/несколько поездок/);
 b.episodes=[{...b.episode,to:at}];b.events.get('dewalla-snapshot')();await settle();
 assert.match(b.walk(n=>n.className==='am-atlas-replay-note').text(),/Ближайшую поездку не подставляем/);off();
 b.episodes=[b.episode];
 b.window.fleetMonitor={attach:()=>assert.fail('replay with altered bounds attached')};
 for(const [param,value] of [['until',new Date(ts+3600000).toISOString()],['vehicle','8'],['date','2026-11-05'],['purchase','unknown']]){
  b.c.params=replayQuery(b);b.c.params.set(param,value);
  const stop=b.mount();assert.match(b.root.text(),/не совпадает|не входит/);stop();
 }
});
test('cold replay waits for statement and GPS, and re-checks membership before activation',async()=>{
 const b=atlasFixture(),crew=b.c.crew;b.c.crew={};b.c.data.fuel_status='loading';b.c.params=replayQuery(b);
 b.window.fleetMonitor={attach:()=>assert.fail('unauthorized replay attached')};
 const stop=b.mount();assert.match(b.root.text(),/Сверяем выписку/);
 b.helpers.crewChanged(crew);assert.match(b.root.text(),/Сверяем выписку/);
 b.c.data.fuel_status='ok';b.c.data.month_status='loading';b.episodes=[];
 b.events.get('dewalla-snapshot')();await settle();assert.match(b.root.text(),/Сверяем время покупки/);
 b.helpers.crewChanged({...crew,drivers:[{vehicleId:'7'}]});assert.match(b.root.text(),/вне смены закрыт/);
 assert.equal(b.reads.length,0);stop();
});

test('archiving the only crew shift keeps its receipt and outside-hours routes private, by ID or plate',async()=>{
 for(const mark of [{vehicleId:'7'},{plate:'test-fLEET'}]){
  const b=boot();assert.equal(b.helpers.receiptSelection(b.c,'sale-test').allowGPS,true);
  b.c.crew.archivedPrivacyVehicles=[mark];
  assert.equal(b.window.AtlasJourney.mayOpenRoute(b.c.crew,b.c.cars[0]),false);
  assert.equal(b.helpers.receiptSelection(b.c,'sale-test').allowGPS,false);
  const off=b.mount();await settle();
  assert.equal(b.reads.length,0);assert.equal(b.updates.at(-1).vehicles.length,0);
  assert(!b.updates.some(p=>p.point));off();
 }
});
test('a tombstone does not create a shift window; other vehicles, real shifts and explicit owner day archive keep their policy',()=>{
 const b=boot();const track=[spot(-20),spot(),spot(20)],car={id:7,plate_number:'Test Fleet',position:track[1],track,
   trips:[{started_at:track[0].recorded_at,ended_at:track[2].recorded_at}]};
 const vehicles=[car,{id:8,plate_number:'unrelated',position:track[1],track}];
 for(const identity of [{vehicleId:7},{plate:'test-fleet'}]){
  const marker={...identity,start:{at:track[0].recorded_at},end:{at:track[2].recorded_at}};
  const crew={role:'owner',drivers:[],shifts:[],archivedPrivacyVehicles:[marker]};
  const mode={mode:'shifts'},mask=b.helpers.membership(crew,mode),masked=()=>mask.scope({vehicles}).vehicles;
  const [restricted,other]=masked();assert.equal(restricted.position,null);assert.equal(restricted.track.length,0);
  assert.equal(restricted.shiftRestricted,true);assert.equal(restricted.trips.length,0);assert.equal(other.position,track[1]);
  assert.equal(mask.restricted(7),true);assert.equal(mask.restricted(8),false);assert.equal(mask.includeDate(7,date),false);
  assert.equal(mask.clip(7,track).length,0);
  mode.mode='all';assert.equal(masked()[0].position,null);assert.equal(masked()[0].track.length,0);
  assert.equal(mask.includeDate(7,date),true);assert.equal(mask.clip(7,track),track); // pre-existing archive-only owner option
  const actual=b.helpers.membership({...crew,shifts:[{vehicleId:7,start:{at:at},end:{at:at}}]},{mode:'shifts'});
  actual.scope({vehicles});assert.equal(actual.clip(7,track).length,1);assert.equal(actual.clip(7,track)[0],track[1]);
 }
 // Absent extension in the cloud is exactly the previous live policy.
 const cloud=b.helpers.membership({role:'owner',drivers:[],shifts:[]});
 assert.equal(cloud.scope({vehicles}).vehicles[0],car);assert.equal(cloud.restricted(7),false);
});
test('archive restriction arriving during a receipt request cancels it and ignores the stale reply',async()=>{
 let release;const b=boot({pending:new Promise(r=>release=r)}),off=b.mount();await settle();
 b.helpers.crewChanged({role:'owner',drivers:[],shifts:[],archivedPrivacyVehicles:[{plate:'TEST-FLEET'}]});await settle();
 assert.equal(b.reads[0][2].aborted,true);release({vehicle_id:7,date,track:[spot()]});await settle();
 assert(!b.updates.some(v=>v.point));off();
});

function dayFixture(opts={}){
 const b=boot(opts),id='calculated:7:'+date;
 const row={id,day:date,vehicleId:'7',plannedStart:'09:00',plannedEnd:'18:00',timezone:'Asia/Baku',source:'gps_daily',inferred:true,observedDayKm:42};
 Object.assign(b.c.crew,{calculatedShifts:[row]});
 b.c.params=new URLSearchParams({origin:'shift-day',date,vehicle:'7',shiftday:id,shiftBackCar:'*'});
 b.c.today='2026-11-30';
 return {...b,id,row};
}
test('day archive resolves exactly one persistent calculation in the owner’s period and vehicle; no manufactured IDs or windows',()=>{
 const mutate=[
  b=>b.c.params.set('vehicle','8'),b=>b.c.params.set('date','2026-11-03'),b=>b.c.to='2026-11-03',b=>b.c.from='2026-11-05',
  b=>b.c.crew.role='driver',b=>b.c.crew.drivers=null,b=>b.c.crew.calculatedShifts.push({...b.row}),b=>b.row.inferred=false,
  b=>b.row.timezone='UTC',b=>b.row.source='form',b=>b.row.id='fake',b=>b.c.carId='8',b=>b.c.params.set('shiftBackCar','8'),
  b=>b.c.cars[0].raw.id=8,b=>b.c.today='2026-11-02',b=>b.c.params.set('at',at),b=>{b.c.params.set('at',at);b.c.params.set('until','2026-11-04T19:00:00Z')}
 ];
 const ok=dayFixture();assert.equal(ok.helpers.shiftDaySelection(ok.c).row,ok.row);
 for(const change of mutate){const b=dayFixture();change(b);assert.ok(b.helpers.shiftDaySelection(b.c).reason,change.toString());}
});
test('day archive is explicit owner-only history for ONE car and Baku date even with archive marker; no live data, previous day, off-hours receipt access or adjacent day',()=>{
 const b=dayFixture({privateCar:true}),v={id:7,position:spot(),track:[spot()],days:[{date},{date:'2026-11-05'}],
 trips:[{started_at:at,ended_at:spot(60).recorded_at},{started_at:at,ended_at:'2026-11-06T00:00:00Z'}]};
 b.c.crew.archivedPrivacyVehicles=[{vehicleId:'7'}];
 const selected=b.helpers.shiftDaySelection(b.c),scope=b.helpers.shiftDayPolicy(b.c,selected);
 assert.equal(selected.id,'7');assert.equal(b.window.AtlasJourney.mayOpenRoute(b.c.crew,b.c.cars[0]),false);
 assert.equal(scope.includeDate(7,date),true);assert.equal(scope.includeDate(7,'2026-11-05'),false);assert.equal(scope.includeDate(8,date),false);
 const out=scope.scope({vehicles:[v,{...v,id:8}],refuels:[b.tx]});assert.equal(out.vehicles.length,1);const car=out.vehicles[0];
 assert.equal(car.position,null);assert.equal(car.track.length,0);assert.equal(car.days.length,1);assert.equal(car.trips.length,1);
 const fixes=[{recorded_at:'2026-11-03T19:59:59.999Z'},{recorded_at:'2026-11-03T20:00:00.000Z'},spot(),{recorded_at:'2026-11-04T20:00:00.000Z'}];
 assert.equal(scope.clip(7,fixes).length,2);assert.equal(scope.clip(8,fixes).length,0);
 b.c.crew.calculatedShifts=[];assert.equal(scope.clip(7,fixes).length,0);assert.equal(scope.includeDate(7,date),false);assert.equal(scope.scope({vehicles:[v]}).vehicles.length,0);
});
test('day map warm/cold return link preserves selection and only the accepted status without widening finance scope',async()=>{
 const b=dayFixture();b.c.carId='7';b.c.params.set('shiftBackCar','7');b.c.params.set('shiftBackStatus','gps');const expected=b.row;
 const crew=b.c.crew;b.c.crew={};const close=b.mount();assert.match(b.root.text(),/Проверяем доступ/);assert.equal(b.reads.length,0);
 b.helpers.crewChanged(crew);assert.match(b.root.text(),/Карта дня · 04\.11\.2026/);assert.match(b.root.text(),/По графику 09:00–18:00/);
 const button=b.root.children[0].children.at(-1);button.onclick();assert.equal(b.nav.at(-1)[0],'shifts');
 assert.equal(b.nav.at(-1)[1].calculated,expected.id);assert.equal(b.nav.at(-1)[1].status,'gps');assert.equal(b.c.carId,'7');
 b.c.params.set('shiftBackStatus','malformed');button.onclick();assert.equal(b.nav.at(-1)[1].status,undefined);
 b.helpers.crewChanged({...crew,role:'driver'});assert.match(b.root.text(),/только владельцу/);assert.doesNotMatch(b.root.text(),/Test fleet/);close();
});
test('day map Back restores only the explicit known driver filter still linked to the selected vehicle',()=>{
 const b=dayFixture(),driver={id:'driver-id-648',vehicleId:'7',name:'00-XX-001'};
 b.c.carId='7';b.c.params.set('shiftBackCar','7');b.c.crew.drivers=[driver];
 const close=b.mount(),back=()=>{b.root.children[0].children.at(-1).onclick();return b.nav.at(-1)[1]};
 assert.equal(back().person,undefined); // Reaching this vehicle cannot select a driver by itself.
 b.c.params.set('shiftBackPerson','00-XX-001');assert.equal(back().person,undefined);
 b.c.params.set('shiftBackPerson',driver.id);assert.equal(back().person,driver.id);
 driver.vehicleId='8';assert.equal(back().person,undefined);
 driver.vehicleId='7';b.c.crew.drivers.push({...driver});assert.equal(back().person,undefined);
 b.c.crew.drivers=[driver];b.c.crew.role='driver';assert.equal(back().person,undefined);
 assert.equal(back().calculated,undefined);close();
});
test('exact trip from selected day resolves; URL coordinates, epochs and alternative vehicles are never trusted',()=>{
 const b=dayFixture(),end=spot(60).recorded_at;
 b.window.AtlasJourney.dayEvidence=()=>({episodes:[{from:at,to:end,km:1}]});
 b.c.params.set('at',new Date(ts).toISOString());b.c.params.set('until',end);b.c.params.set('latitude','44.4');
 let s=b.helpers.shiftDaySelection(b.c);assert.equal(s.trip.started_at,at);assert.equal(s.trip.ended_at,end);
 b.c.params.set('until',spot(61).recorded_at);assert.ok(b.helpers.shiftDaySelection(b.c).reason);
});
