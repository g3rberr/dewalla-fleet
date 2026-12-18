const {test}=require('node:test');
const assert=require('node:assert/strict');
global.window=global;
require('./finance.js');
require('./controls.js');
require('./journey.js');
const {html,summary,open}=AtlasJourney;
const ctx={
 today:'2024-03-01',icon:()=>'',data:{month_status:'ok',month_synced_at:'2024-02-29T21:05:00Z'},
 cars:[{id:'9',plate:'test',raw:{id:'9',days:[{date:'2024-01-31',distance_km:50},
 {date:'2024-02-28',distance_km:0,engine_seconds:0},{date:'2024-02-29',distance_km:14.25,idle_seconds:0}]}}]
};
test('GPS overview covers exactly 30 local dates, including Feb 29 and measured zero',()=>{
 const s=summary(ctx);
 assert.equal(s.to,'2024-03-01');assert.equal(s.from,'2024-02-01');
 assert.deepEqual(s.km,{count:2,value:14.25});
 assert.deepEqual(s.idle,{count:1,value:0});
 assert.equal((html(ctx).match(/data-journey="day"/g)||[]).length,30);
 assert.match(html(ctx),/class="parked"/);
 assert.equal(html({...ctx,carId:'11'}),'')
});
test('any chosen day, monthly history and shift report retain vehicle and period',()=>{
 const calls=[],go=(...params)=>calls.push(params);
 for(const journey of ['day','month','report'])open(null,{...ctx,go},{dataset:{journey,date:'2024-02-29'}});
 assert.deepEqual(calls,[
  ['map',{car:'9',vehicle:'9',date:'2024-02-29'}],
  ['map',{car:'9',vehicle:'9',panel:'month'}],
  ['reports',{car:'9',report:'gps',from:'2024-02-01',to:'2024-03-01'}]
 ])
});

test('calendar report only sums GPS days from its selected interval',()=>{
 const close={...ctx,from:'2024-02-01',to:'2024-02-28'};
 const s=summary(close);assert.equal(s.count,28);
 assert.deepEqual(s.km,{count:1,value:0});
 assert.equal(s.days.some(d=>d.date==='2024-02-29'),false);
 assert.match(html(close),/GPS · /);
 const missing={...ctx,from:'2023-11-01',to:'2023-11-30'};
 assert.equal(summary(missing).km.value,null);
 assert.match(html(missing),/Это не 0 км/);
});
require('./schedule.js');
const {afterHoursSummary,afterHoursHTML}=AtlasJourney;
const t=(s,date='2024-02-20')=>date+'T'+s+':00+04:00';
const trip=(a,b,km,fields={})=>({started_at:t(a),ended_at:t(b),distance_km:km,...fields});
const base={today:'2024-03-01',from:'2024-02-20',to:'2024-02-20',icon:()=>'',data:{},
 crew:{role:'owner',drivers:[],shifts:[],scheduleRules:[{from:'2024-02-01',source:'confirmed',start:'09:00',end:'18:00'}]}};
function report(trips,over={},raw={}){return {...base,cars:[{id:'x',model:'Transit',plate:'X',raw:{id:'x',
  coverage_from:t('00:00'),trips_as_of:t('00:00','2024-02-21'),days:[{date:'2024-02-20',distance_km:112}],trips,...raw}}],...over}}
const row=c=>afterHoursSummary(c).rows[0];
test('map trip summary: only observed, entirely contained before/after trips; crossing and overrides never charged',()=>{
 const crew={...base.crew,shifts:[{vehicleId:'x',start:{at:t('18:30')},end:{at:t('19:20')}}]};
 const c=report([trip('08:05','08:50',3),trip('09:00','10:00',40),trip('17:55','18:05',14),trip('18:00','18:10',2),trip('18:40','18:58',9),trip('19:10','19:45',1),trip('20:10','20:40',4),trip('20:10','20:40',4)],{crew});
 // One overlap conflict straddles 18:00; neither overlapping trip is charged.
 const r=row(c);assert.equal(r.km,7);assert.equal(r.beforeKm,3);assert.equal(r.afterKm,4);
 assert.equal(r.observedTrips,2);assert.equal(r.insideTrips,2);assert.equal(r.unclassifiedTrips,3);
 assert.equal(r.episodes[0].from,new Date(t('20:10')).toISOString());
 assert.equal(r.gpsDays,1);assert.equal(r.provisional,false);assert.equal(r.routeAllowed,false);
});
test('day totals, unverified GPS gaps and absent effective-dated rules do not fabricate outside mileage',()=>{
 assert.equal(row(report([])).km,null);
 const missing=report([trip('20:00','20:05',8)],{crew:{...base.crew,scheduleRules:[]}}, {track:[{latitude:41,longitude:49}]});
 assert.equal(row(missing).km,null);assert.equal(row(missing).unclassifiedTrips,1);
 assert.equal(row({...missing,scheduleScenario:{from:base.from,to:base.to,start:'09:00',end:'18:00'}}).provisional,true);
 assert.equal(row(report([trip('08:00','20:00',10)])).km,null);
 assert.equal(row(report([trip('20:00','20:05',5)],{}, {trips_as_of:t('19:30')})).km,null);
});
test('outside-work navigation enforces current owner and roster, restricts one trip and never copies GPS/address to overview',()=>{
 const c=report([trip('18:00','18:20',4,{address:'PrivateAddress'})]);
 const e=row(c).episodes[0],a={dataset:{journey:'episode',id:'x',start:e.from,end:e.to}};
 assert.equal(e.phase,'after');assert.match(afterHoursHTML(c),/Участок на карте/);
 assert.doesNotMatch(afterHoursHTML(c),/PrivateAddress/);
 const calls=[];c.go=(...args)=>calls.push(args);open(null,c,a);
 assert.deepEqual(calls,[['map',{car:'x',vehicle:'x',date:c.from,at:e.from,until:e.to,origin:'outside-trip'}]]);
 const restricted={...c,crew:{...base.crew,drivers:[{plate:'x'}]}};
 assert.doesNotMatch(afterHoursHTML(restricted),/Участок на карте/);open(null,restricted,a);assert.equal(calls.length,1);
 const driver={...c,crew:{...c.crew,role:'driver'}};open(null,driver,a);assert.deepEqual(afterHoursSummary(driver).rows,[]);assert.equal(calls.length,1);
});
test('overnight work windows and selected-period edges do not leak miles from outside selection',()=>{
 const c=report([trip('01:00','02:00',7),trip('10:00','11:00',4),
   {started_at:t('23:40','2024-02-19'),ended_at:t('00:40'),distance_km:30}],
   {crew:{...base.crew,scheduleRules:[{from:'2024-02-01',start:'22:00',end:'06:00',source:'confirmed'}]}});
 assert.equal(row(c).insideTrips,1);assert.equal(row(c).km,4);assert.equal(row(c).otherOutsideKm,4);assert.equal(row(c).unclassifiedTrips,1);
});
test('impossible speed or trip sum exceeding a compatible known daily GPS total is not mileage',()=>{
 const bad=row(report([trip('20:00','20:05',80001)]));assert.equal(bad.km,null);assert.equal(bad.conflictTrips,1);
 const contradiction=row(report([trip('19:00','20:00',6),trip('20:00','22:00',10)],{}, {days:[{date:base.from,distance_km:15}]}));
 assert.equal(contradiction.km,null);assert.equal(contradiction.conflictTrips,2);
});

require('./metrics.js');
const {mileageEvidence}=AtlasJourney;
const shift=(id='x',extra={})=>({vehicleId:id,start:{at:t('09:00'),km:1000},end:{at:t('10:00'),km:1040},status:'approved',gpsKm:40,gpsCoverage:100,...extra});
test('evidence separates normal independent GPS from unreconciled or impossible odometer km',()=>{
 const broken=shift('x',{end:{at:t('09:02'),km:81001},status:'pending',gpsKm:null,gpsCoverage:0});
 const e=mileageEvidence(report([],{shifts:[broken]}));
 assert.equal(e.verifiedKm,null);assert.equal(e.verifiedCount,0);assert.equal(e.closedCount,1);assert.equal(e.missingGpsCount,1);
 assert.equal(e.pendingCount,1);assert.equal(e.anomalyCount,1);assert.match(e.reason,/120 с/);assert.match(e.reason,/GPS/);
 assert.equal(e.gpsKm,112);assert.equal(e.gpsDays,1);
 assert.deepEqual(e.exampleAnomaly,{km:80001,seconds:120});
});
test('only measured confirmed zero is zero and rejected shifts do not pollute agreed totals',()=>{
 const ok=shift(),still=shift('x',{end:{at:t('10:00'),km:1000},gpsKm:0}),different=shift('x',{gpsKm:35});
 assert.equal(mileageEvidence(report([],{shifts:[still]})).verifiedKm,0);
 const e=mileageEvidence(report([],{shifts:[ok,different,shift('x',{status:'pending'}),shift('x',{end:null})]}));
 assert.equal(e.closedCount,3);assert.equal(e.openCount,1);assert.equal(e.verifiedCount,1);assert.equal(e.verifiedKm,40);assert.equal(e.disagreementCount,1);
 assert.equal(mileageEvidence(report([],{shifts:[shift('x',{start:{at:t('09:00'),km:null},end:{at:t('10:00'),km:0},gpsKm:0})]})).verifiedKm,null);
 assert.equal(mileageEvidence(report([],{shifts:[shift('x',{gpsCoverage:89})]})).verifiedKm,null);
 assert.equal(mileageEvidence(report([],{shifts:[shift('x',{end:{at:t('09:01'),km:1040}})]})).verifiedKm,null);
});
test('evidence obeys role, vehicle and Baku interval; no fabrication from conflicting GPS days',()=>{
 const c=report([],{shifts:[shift(),shift('other'),shift('x',{start:{at:t('09:00','2024-02-19'),km:1000}})]},
  {days:[{date:base.from,distance_km:0},{date:base.from,distance_km:0}]});
 const e=mileageEvidence(c,'x');assert.equal(e.closedCount,1);assert.equal(e.gpsKm,0);assert.equal(e.gpsDays,1);assert.equal(e.possibleDays,1);
 c.cars[0].raw.days.push({date:base.from,distance_km:7});assert.equal(mileageEvidence(c,'x').gpsKm,null);
 const other=mileageEvidence(c,'z');assert.equal(other.verifiedKm,null);assert.equal(other.gpsDays,0);assert.match(other.reason,/нет закрытых/);
 assert.equal(mileageEvidence({...c,crew:{...c.crew,role:'driver'}}).closedCount,0);
 const late=shift('x',{end:{at:t('00:02','2024-02-21'),km:1040}});
 assert.match(mileageEvidence({...c,shifts:[late]}).reason,/за пределами/);
});
test('phase strip exposes actual timed off-hours observation without claiming fuel usage',()=>{
 const c=report([trip('08:00','08:20',4),trip('20:10','20:40',7)]);
 const h=afterHoursHTML(c);assert.match(h,/До начала/);assert.match(h,/После окончания/);assert.match(h,/50 мин/);
 assert.doesNotMatch(h,/израсходовано|литров/i);assert.doesNotMatch(afterHoursHTML(report([])),/В движении/);
});
test('daily GPS bars use all selected dates in one row; hover label exposes duration without opening a route',()=>{
 const c={...ctx,from:'2024-02-01',to:'2024-02-29'},h=html(c);
 assert.match(h,/--aj-day-count:29/);
 assert.match(h,/data-date="2024-02-29"[^>]*data-label="[^"]*Холостой ход: 0 мин/);
 const d=JSON.parse(JSON.stringify(c));d.cars[0].raw.days.push({date:'2024-02-29',distance_km:75});
 assert.deepEqual(summary(d).km,{value:0,count:1});assert.deepEqual(summary(d).idle,{value:0,count:1});
});
test('time evidence adds observed engine and idle seconds across vehicle-days without inventing coverage',()=>{
 const c=report([],{}, {days:[
  {date:base.from,distance_km:12,engine_seconds:3600,idle_seconds:1200},
  {date:base.from,engine_seconds:3600,idle_seconds:1200},
  {date:'2024-02-19',engine_seconds:1000,idle_seconds:1000}
 ]});
 c.cars.push({id:'y',raw:{days:[{date:base.from,distance_km:null,engine_seconds:0,idle_seconds:0}]}});
 const fleet=mileageEvidence(c),one=mileageEvidence(c,'x');
 assert.equal(fleet.engineSeconds,3600);assert.equal(fleet.idleSeconds,1200);
 assert.equal(fleet.engineDays,2);assert.equal(fleet.idleDays,2);assert.equal(fleet.gpsDays,1);assert.equal(fleet.possibleDays,2);
 assert.equal(one.engineDays,1);assert.equal(one.idleDays,1);
 assert.equal(mileageEvidence(c,'y').idleSeconds,0);
});
test('conflicting/negative time, idle exceeding engine, and >24h cannot inflate dashboard or GPS graph',()=>{
 const c=report([],{}, {days:[
  {date:base.from,distance_km:12,engine_seconds:3600,idle_seconds:4000},
  {date:base.from,engine_seconds:3600,idle_seconds:-1},
  {date:'2024-02-21',engine_seconds:3600,idle_seconds:20},
  {date:'2024-02-21',engine_seconds:3500},
  {date:'2024-02-22',engine_seconds:3600,idle_seconds:40},
  {date:'2024-02-22',engine_seconds:3600,idle_seconds:140},
  {date:'2024-02-23',engine_seconds:86401,idle_seconds:86402},
  {date:'2024-02-24',engine_seconds:-1,idle_seconds:60}
 ]});
 c.to='2024-02-24';const e=mileageEvidence(c);
 assert.equal(e.engineSeconds,7200);assert.equal(e.engineDays,2);
 assert.equal(e.idleSeconds,60);assert.equal(e.idleDays,1);assert.equal(e.gpsKm,12);
 assert.deepEqual(summary(c).engine,{value:e.engineSeconds,count:e.engineDays});
 assert.deepEqual(summary(c).idle,{value:e.idleSeconds,count:e.idleDays});
 const none=mileageEvidence({...c,to:base.from});
 assert.equal(none.engineSeconds,3600);assert.equal(none.idleSeconds,null);assert.equal(none.idleDays,0);
});
require('./fuel.js');
const dayDetail=c=>AtlasJourney.dayEvidence(c,{vehicleId:'x',day:base.from,plannedStart:'09:00',plannedEnd:'18:00'});
const sale=(id,at='10:00',extra={})=>({id,occurred_at:t(at),vehicleId:'x',vehicleAttribution:'provider',station:'АЗС',amount_azn:55,liters:50,...extra});
const covered={refuels:[],purchase_window:{from:'2024-02-01',to:'2024-02-29'},synced_at:'2024-03-01T00:00:00Z'};
test('journal scopes selected day, vehicle, owner and trusted daily totals; ignores query metrics',()=>{
 const d={date:base.from,distance_km:24.5,engine_seconds:1500,idle_seconds:300};
 const c=report([],{},{days:[d,{...d},{date:'2024-02-19',distance_km:99}]});
 assert.equal(dayDetail(c).dailyKm,24.5);assert.equal(dayDetail(c).engineSeconds,1500);assert.equal(dayDetail(c).idleSeconds,300);
 assert.equal(dayDetail({...c,crew:{...c.crew,role:'driver'}}),null);
 assert.equal(dayDetail({...c,carId:'y'}),null);assert.equal(dayDetail({...c,from:'2024-02-21'}),null);
 assert.equal(dayDetail({...c,today:'2024-02-19'}),null);assert.equal(dayDetail({...c,cars:[]}),null);
 assert.equal(AtlasJourney.dayEvidence(c,{vehicleId:'x',day:'2024-02-30',observedDayKm:900}),null);
 assert.equal(dayDetail({...c,today:base.from}).inProgress,true);
 c.cars[0].raw.days.push({...d,distance_km:9,engine_seconds:3000});assert.equal(dayDetail(c).dailyKm,null);assert.equal(dayDetail(c).idleSeconds,null);
});
test('journal accepts only bounded complete non-overlapping observed trips, returns no location data',()=>{
 const c=report([trip('07:50','08:20',3,{lat:41,station:'Private',points:['x']}),trip('07:50','08:20',3),
  trip('09:10','09:30',2),trip('09:29','10:00',4),trip('09:59','10:40',3),trip('10:40','10:41',26),
  trip('11:45','12:00',2),{started_at:t('23:58','2024-02-19'),ended_at:t('00:10'),distance_km:2}]);
 const v=dayDetail(c);assert.equal(v.excludedTrips,5);assert.deepEqual(v.episodes.map(e=>e.km),[3,2]);
 assert.ok(v.episodes.every(e=>e.routeAllowed));assert.doesNotMatch(JSON.stringify(v),/Private|points|latitude/);
 c.cars[0].raw.trips_as_of=null;assert.equal(dayDetail(c).episodes.length,0);
 c.cars[0].raw.trips_as_of=t('10:12');assert.equal(dayDetail(c).episodes.length,1);
 c.cars[0].raw.days[0].distance_km=2;assert.equal(dayDetail(c).episodes.length,0);
});
test('protected journal vehicles disclose timed episodes only wholly inside real shifts, never from a schedule',()=>{
 const c=report([trip('08:00','08:20',2),trip('09:10','09:20',1),trip('17:55','18:03',2)],{crew:{
  ...base.crew,archivedPrivacyVehicles:[{plate:'X'}],shifts:[shift('x',{inferred:true,start:{at:t('07:00')},end:{at:t('19:00')}})]}});
 assert.equal(dayDetail(c).episodes.length,0);c.crew.shifts.push(shift('x'));
 const e=dayDetail(c);assert.equal(e.episodes.length,1);assert.equal(e.episodes[0].km,1);
 assert.equal(e.excludedTrips,0,'do not report the count of private hidden intervals');
 assert.equal(e.dailyKm,112,'daily aggregate remains explicitly per day');
});
test('historical fallback requires the selected authoritative ledger, catches collisions and never borrows another day',()=>{
 const w={id:'a-x',inferred:true,source:'gps_daily',timezone:'Asia/Baku',day:base.from,vehicleId:'x',
  plannedStart:'09:00',plannedEnd:'18:00',observedDayKm:47,observedEngineSeconds:900,observedIdleSeconds:250};
 const c=report([],{crew:{...base.crew,calculatedShifts:[w,{...w,vehicleId:'y',observedDayKm:97}]}},{days:[]});
 assert.equal(dayDetail(c).dailyKm,47);assert.equal(dayDetail(c).idleSeconds,250);
 c.crew.calculatedShifts.push({...w,id:'x2',observedDayKm:220,observedEngineSeconds:150});assert.equal(dayDetail(c).dailyKm,null);assert.equal(dayDetail(c).idleSeconds,null);
 c.crew.calculatedShifts=[{...w,source:'simulated'}];assert.equal(dayDetail(c).dailyKm,null);
});
test('receipt subtotal follows timestamp in Baku, verified car attribution, id and coverage not route; distinguishes absence from zero',()=>{
 const c=report([],{data:covered,allTx:[sale('a','00:00',{occurred_at:'2024-02-19T20:00:00Z'}),sale('a','00:00'),
  sale('y','11:00',{vehicleId:'y'}),sale('utc-next','10:00',{occurred_at:'2024-02-20T20:00:00Z'}),
  sale('b','19:10',{amount_azn:2.34,liters:1.05,vehicleAttribution:'local'})]});
 const v=dayDetail(c);assert.equal(v.receiptCount,2);assert.equal(v.receiptAmount,57.34);assert.equal(v.receiptLiters,51.05);assert.equal(v.completeFuel,true);
 assert.deepEqual(v.receiptRows.map(r=>r.id),['a','b']);assert.equal(v.receiptRows[0].occurredAt,'2024-02-19T20:00:00.000Z');
 assert.equal(dayDetail({...c,allTx:[]}).receiptAmount,0);assert.equal(dayDetail({...c,allTx:[],data:{}}).receiptCount,null);
 assert.equal(dayDetail({...c,allTx:[],today:base.from}).receiptAmount,null);
 assert.equal(dayDetail({...c,allTx:[sale('?', '11:00',{vehicleId:'',vehicleAttribution:'unassigned'})]}).receiptCount,null);
 assert.equal(dayDetail({...c,allTx:[sale('b'),sale('b','19:10')]}).receiptCount,null);
 assert.equal(dayDetail({...c,allTx:[],data:{...covered,binding_status:'pending'}}).receiptAmount,null);
});

test('GPS lifecycle: awaiting trips differs from verified absence; late timed trips replace loading without invented distance',()=>{
 const synced=t('01:00','2024-02-21');
 for(const [data,reason] of [[{},/Загружаем/],[{month_status:'pending'},/Загружаем/],[{month_status:'loading'},/Загружаем/],
  [{month_status:'ok'},/Загружаем/],[{month_status:'ok',month_synced_at:null},/Загружаем/],
  [{month_status:'ok',month_synced_at:synced,month_more:true},/Загружаем/],
  [{month_status:'ok',month_synced_at:synced,month_intervals_more:true},/Загружаем/],
  [{month_status:'error'},/не подтвердил/],[{month_status:'stale'},/не подтвердил/],
  [{month_status:'ok',month_synced_at:synced,month_intervals_incomplete:true},/не все/],
  [{month_status:'ok',month_synced_at:synced},/не вернул поездок/]]){
  const r=row(report([],{data}));assert.equal(r.km,null);assert.match(r.reason,reason);
 }
 assert.match(row(report([],{data:{month_status:'ok',month_synced_at:synced}},{trips_as_of:null})).reason,/не все/);
 assert.equal(row(report([trip('18:20','18:40',5.9)],{data:{month_status:'ok',month_synced_at:synced}})).km,5.9);
});
