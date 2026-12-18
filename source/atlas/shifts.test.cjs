'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
require('./metrics.js');
const api=require('./shifts.js');
const t0=Date.parse('2026-12-13T23:58:00+04:00');
const at=m=>new Date(t0+m*60000).toISOString();
const sample=(m,delta={})=>({latitude:40+m*.003,longitude:49,recorded_at:at(m),speed_kmh:20,...delta});
const row=(delta={})=>({id:'s',driverId:'d',vehicleId:'4',driverName:'Водитель',plate:'77-XX-001',status:'pending',
 start:{km:100,at:at(0),photo:'a'},end:{km:101,at:at(3),photo:'b'},...delta});
const sale=(m,delta={})=>({id:'t'+m,vehicleId:'4',occurred_at:at(m),liters:5,amount_azn:6,...delta});
test('GPS mileage deduplicates messages and ignores time outside shifts',()=>{
 const s=row(),track=[-1,0,1,1,2,3,4].map(t=>sample(t)).reverse();
 assert.deepEqual(api.mileage(track,s),{gpsKm:1,gpsCoverage:100});
 assert.equal(api.mileage(track,row({end:null})),null);
 assert.equal(api.mileage([],s),null);
 assert.equal(api.mileage([sample(-1),sample(4)],s),null);
 assert.deepEqual(api.mileage([sample(0,{speed_kmh:0}),sample(1,{speed_kmh:0,latitude:40.00001})],s),
   {gpsKm:0,gpsCoverage:33.3});
});
test('No extrapolation through recorded gaps, bad fixes or invalid displacement',()=>{
 const s=row(),partial={gpsKm:.67,gpsCoverage:66.6};
 assert.deepEqual(api.mileage([sample(0),sample(1),sample(2,{gap_before:true}),sample(3)],s),partial);
 assert.equal(api.mileage([sample(0),sample(1,{latitude:null}),sample(2)],s),null);
 assert.equal(api.mileage([sample(0),sample(1,{latitude:44})],s),null);
 assert.equal(api.mileage([sample(0),sample(6)],row({end:{at:at(6)}})),null);
 assert.equal(api.readings(row(partial)).delta,null);
 assert.equal(api.readings(row({gpsKm:2,gpsCoverage:89.9})).pct,null);
 assert.equal(api.readings(row({gpsKm:0,gpsCoverage:90})).pct,null);
});
test('Cross-midnight shift loads both day reports in Baku and requires matching vehicle and date',async()=>{
 const s=row(),days=['2026-12-13','2026-12-14'];
 assert.deepEqual(api.spans(s),days);
 const requests=[];
 const read=async(url,opts)=>{
   const p=new URL('https://example.test'+url).searchParams;
   const date=p.get('date');
   assert.equal(opts.headers['x-fleet-view'],'1');
   assert.equal(p.get('vehicle'),'4');
   requests.push(date);
   return Response.json({date,vehicle_id:'4',track:(date===days[0]?[0,1]:[2,3]).map(m=>sample(m))});
 };
 assert.deepEqual(await api.requestMileage(s,undefined,read),{gpsKm:1,gpsCoverage:100});
 assert.deepEqual(requests,days);
 await assert.rejects(api.requestMileage(s,null,async()=>Response.json({date:days[0],vehicle_id:'5',track:[]})),/Нет доступа/);
 await assert.rejects(api.requestMileage(s,null,async()=>Response.json({error:'BUSY'},{status:503})),/занят/);
 await assert.rejects(api.requestMileage(row({vehicleId:'manual-XYZ'}),null,read),/привяжите/);
});
test('Inter-shift mileage uses previous odometer reading',()=>{
 const s=row(), older=row({id:'older',end:{km:45,at:at(-9)}}), latest=row({id:'latest',end:{km:95,at:at(-3)}}),
 future=row({id:'future',end:{km:120,at:at(9)}}), other=row({id:'other',vehicleId:'2',plate:'11-AA-111',end:{km:200,at:at(-1)}});
 assert.equal(api.between(s,[future,s,other]),null);
 assert.deepEqual(api.between(s,[future,latest,other,s,older]),{id:'latest',at:at(-3),km:5});
});
test('Receipt ownership uses half-open shifts and excludes unassigned operations',()=>{
 const s=row(), t=[sale(-1),sale(0,{amount_azn:0}),sale(1,{vehicleId:''}),sale(2),sale(3)];
 assert.deepEqual(api.receipts(s,t),[t[1],t[3]]);
 assert.deepEqual(t.filter(api.outsideShifts([s],Date.parse(at(4)))),[t[4]]);
 assert.equal(api.outsideShifts([s,row({start:{at:at(3)},end:null})],Date.parse(at(4)))(t[4]),false);
});
test('GPS is the denominator and the percentage thresholds are inclusive, even on a short trip',()=>{
 const shift=(odo,gps=100,coverage=100)=>row({end:{at:at(3),photo:'b',km:100+odo},gpsKm:gps,gpsCoverage:coverage});
 for(const [odo,level] of [[97,'normal'],[103,'normal'],[95,'attention'],[105,'attention'],[93,'high'],[107,'high'],[108,'critical'],[92,'critical']]){
  const r=api.readings(shift(odo));
  assert.equal(r.level,level);
  assert.equal(r.delta,odo-100);
  assert.equal(r.pct,Math.abs(odo-100));
 }
 const short=shift(1,1.05);
 assert.equal(api.readings(short).level,'attention');
 assert.equal(api.notesFor(short,[short],[sale(0)]).length,2);
 assert.equal(short.status,'pending');
 assert.equal(api.notesFor(shift(103),[],[]).length,0);
 assert.equal(api.readings(shift(0,20)).pct,100);
});
test('Zero GPS, partial coverage, missing data and missing tracker render distinct explanations',()=>{
 const render=(gpsKm,gpsCoverage,params={})=>api.comparison(row({gpsKm,gpsCoverage,...params}),{icon:()=>''});
 assert.match(render(0,100),/GPS показывает 0 км/);
 assert.match(render(0,100,{end:{km:100,at:at(3)}}),/Без движения/);
 assert.doesNotMatch(render(0,100),/sw-formula|aria-current=/);
 assert.match(render(1,89.9),/Недостаточно данных/);
 assert.doesNotMatch(render(1,89.9),/aria-current=/);
 assert.match(render(1,90),/оценка/);
 assert.match(render(1,90),/Часть времени без связи/);
 assert.match(render(1.05,100),/data-grade="attention" aria-current="true"/);
 assert.match(render(1.05,100),/меньше/);
 assert.match(render(.99,100),/больше/);
 assert.match(render(null,null,{vehicleId:'manual-A'}),/нет привязанного трекера/);
 assert.doesNotMatch(render(null,null),/NaN|undefined|Infinity|aria-current=/);
});
test('Audit shows the captured readings, changes, GPS grade, actor and decision',()=>{
 const history=[
  {action:'start',role:'driver',startKm:100,status:'open',at:at(0),note:'Пояснение'},
  {action:'end',role:'driver',startKm:100,endKm:205,status:'pending',at:at(3)},
  {action:'correct',startKm:100,endKm:206,status:'pending',at:at(4),previous:{startKm:100,endKm:205},note:'По фото'},
  {action:'gps',startKm:100,endKm:206,gpsKm:100,gpsCoverage:100,status:'pending',at:at(5)},
  {action:'review',status:'approved',note:'Подтверждаю',at:at(6),previous:{status:'pending'}}
 ];
 const html=api.audit(history);
 for(const text of ['Водитель','Владелец','Пояснение','205 км → 206 км','По фото','Высокое','6%','На сверке → Согласовано','Подтверждаю'])assert.ok(html.includes(text),text);
 assert.ok(html.indexOf('Подтверждаю')<html.indexOf('Пояснение'));
});
test('Driver, station and audit text are escaped. No receipt outside the active shift appears',()=>{
 const payload='"<img onerror=alert()>', s=row({note:payload,driverName:payload,history:[{action:'review',at:at(3),note:payload}]});
 const ctx={crew:{drivers:[],shifts:[s]},cars:[],allTx:[sale(1,{station:payload}),sale(5,{station:'private'})],van:()=>'',icon:()=>'',data:{}};
 const html=api.viewShift(s,ctx);
 assert.ok(!html.includes(payload));assert.ok(!html.includes('private'));
 assert.ok(html.includes('&lt;img'));assert.ok(html.includes('6,00 ₼'));
});
test('Sync runs once per closed shift, sends aggregate values only, skips driver sessions',async()=>{
 const saved=[],s=row({id:'x-synced'});
 const ctx={crew:{role:'owner',shifts:[s]},shifts:[s],post:async data=>saved.push(data)};
 const original=global.fetch;
 global.fetch=async url=>{
   const date=new URL('https://example.test'+url).searchParams.get('date');
   return Response.json({date,vehicle_id:'4',track:(date.endsWith('13')?[0,1]:[2,3]).map(m=>sample(m))});
 };
 try{
   assert.deepEqual(await Promise.all([api.sync(ctx),api.sync(ctx)]),[1,0]);
   assert.deepEqual(saved,[{action:'gps',id:s.id,gpsKm:1,gpsCoverage:100}]);
   assert.equal(await api.sync({...ctx,crew:{role:'driver'}},s.id),0);
 }finally{global.fetch=original}
});
test('Owner journeys mount with setup and direct shift or receipt links',()=>{
  let nav=[];
  const mounted={querySelectorAll:()=>[],querySelector:()=>null};
  const root={querySelector:()=>mounted};
  const ctx={crew:{role:'owner',userId:'owner',drivers:[],shifts:[]},params:new URLSearchParams(),tx:[],allTx:[],cars:[],shifts:[],van:()=>'<span></span>',icon:()=>'',day:v=>v.slice(0,10),data:{},go(...args){nav=args}};
  const click=(sact,value='')=>mounted.onclick({target:{closest:()=>({dataset:{sact,value}})}});
  let done=global.AtlasShifts.mount(root,ctx);
  assert.match(root.innerHTML,/Первая смена/);
  assert.equal(root.innerHTML.match(/data-sact="new"/g).length,1);
  click('new');assert.deepEqual(nav,['shifts',{panel:'drivers',create:'1'}]);done();
  ctx.params=new URLSearchParams('panel=drivers&create=1');
  done=global.AtlasShifts.mount(root,ctx);
  assert.match(root.innerHTML,/data-sform="driver"/);assert.match(root.innerHTML,/Добавить вручную/);
  assert.doesNotMatch(root.innerHTML,/data-sact="new"|Ручная квота|name="limit"|name="remaining"/);done();
  const s=row({gpsKm:1,gpsCoverage:98});
  ctx.crew.shifts=ctx.shifts=[s];
  ctx.crew.drivers=[{id:'d',name:'Водитель',plate:s.plate,model:'Transit',vehicleId:'4',quota:{source:'LUKOIL',remaining:234.56,limit:500,unit:'₼'}}];
  ctx.cars=[{id:'4',plate:s.plate,model:'Transit'}];
  ctx.params=new URLSearchParams('panel=drivers&driver=d');
  done=global.AtlasShifts.mount(root,ctx);
  assert.match(root.innerHTML,/Осталось 234,56 из 500 ₼/);
  assert.doesNotMatch(root.innerHTML,/name="remaining"|name="limit"/);
  click('launch','d');assert.deepEqual(nav,['driver',{driver:'d'}]);done();
  ctx.params=new URLSearchParams('panel=checks');
  done=global.AtlasShifts.mount(root,ctx);
  assert.match(root.innerHTML,/sw-scale/);
  assert.doesNotMatch(root.innerHTML,/data-sform="rules"|name="kilometres"|name="percent"/);done();
  ctx.params=new URLSearchParams('shift=s');
  ctx.tx=ctx.allTx=[sale(0)];
  done=global.AtlasShifts.mount(root,ctx);
  assert.match(root.innerHTML,/data-sform="correct"/);assert.match(root.innerHTML,/data-sform="review"/);
  click('map','s');assert.equal(nav[0],'map');assert.equal(nav[1].shift,'s');
  click('receipt','t0');assert.equal(nav[0],'fuel');assert.equal(nav[1].receipt,'t0');done();
});
test('Only provider limits tied to this plate may appear; saved reports are identified',()=>{
 const car={id:'4',plate:'77-XX-001'};
 const driver={vehicleId:'4',plate:car.plate,quota:{remaining:23,limit:30,source:'manual',unit:'л'}};
 assert.doesNotMatch(api.liveQuota({data:{}},car,driver),/23|30/);
 const cards=[{vehicle_plate:'77xx001',suffix:'333',limits:[{period:'monthLimit',unit:'AZN',limit_value:300,remaining:0}]}];
 assert.match(api.liveQuota({data:{cards,synced_at:at(2)}},car,driver),/Осталось 0 из 300 ₼/);
 assert.doesNotMatch(api.liveQuota({data:{cards,synced_at:at(2)}},{id:'3',plate:'77-XX-003'},driver),/300/);
 for(const data of [{saved_source:'extension'},{saved_source:'file'},{fuel_status:'imported'},{cards:[...cards,...cards]}]){
  assert.doesNotMatch(api.liveQuota({data:{cards,synced_at:at(2),...data}},car,driver),/300/);
 }
 driver.quota={...driver.quota,source:'LUKOIL',saved:true,at:at(1)};
 assert.match(api.liveQuota({data:{}},car,driver),/Сохранённый отчёт/);
 assert.doesNotMatch(api.liveQuota({data:{}},{...car,id:'3'},driver),/23|30/);
});
test('Profile edits retain vehicle identification but cannot send manual quotas',()=>{
  const driver={id:'driver-id',vehicleId:'4',name:'Имя',plate:'77-XX-001',model:'Transit',manualQuota:{remaining:23,limit:30,unit:'л'}};
  const values={name:driver.name,vehicleId:'4',email:'',remaining:'23',limit:'30',unit:'л'};
  const FD=global.FormData;
  global.FormData=class {constructor(v){this.data=new Map(Object.entries(v))}get(k){return this.data.get(k)}has(k){return this.data.has(k)}};
  try{
    const p=api.driverInput(values,{cars:[]},driver);
    assert.equal(p.vehicleId,'4');assert.equal(p.id,'driver-id');assert.ok(!('quota'in p));
    assert.ok(!('quota'in api.driverInput({...values,remaining:'0'},{cars:[]},driver)));
    assert.ok(!('quota'in api.driverInput({...values,remaining:''},{cars:[]},driver)));
  }finally{global.FormData=FD}
});
test('matched shifts leave review unless there is a separate alert such as a late refuel',()=>{
 const reading=(km,t)=>({km,at:at(t),photo:'test',scan:{km,automatic:true}});
 const s={id:'a',vehicleId:'1',start:reading(300000,0),end:reading(300100,150),status:'pending',gpsKm:101,gpsCoverage:96};
 const ctx={crew:{shifts:[s]},allTx:[]};
 assert.equal(api.matchedWithoutAlert(s,ctx),true);
 ctx.allTx=[{vehicleId:'1',occurred_at:at(135)}];
 assert.equal(api.matchedWithoutAlert(s,ctx),false);
});

const windowRow=(vehicleId,day,extra={})=>({id:'calculated:'+vehicleId+':'+day,vehicleId,day,plannedStart:'09:00',plannedEnd:'18:00',timezone:'Asia/Baku',inferred:true,source:'gps_daily',scheduleSource:'owner_retrospective',observedDayKm:79.5,...extra});
test('Approved shape and car/date filters, dedup, unknown vs zero, no fake photos or shift mileage',()=>{
 const w=windowRow('4','2026-12-13'),other=windowRow('5','2026-12-13');
 const ctx={crew:{calculatedShifts:[other,w,{...w},windowRow('4','2026-11-30'),windowRow('4','2026-12-99'),windowRow('4','2026-12-15',{inferred:false}),windowRow('4','2026-12-14',{source:'unknown'})]},carId:'4',from:'2026-12-01',to:'2026-12-15',cars:[{id:'4',model:'Transit',plate:'<test>'}],icon:()=>'',van:()=>'<span data-vehicle-art="Transit"></span>'};
 assert.deepEqual(api.calculationRows(ctx),[w]);
 assert.deepEqual(api.calculationRows({...ctx,crew:{},data:{calculatedShifts:[w]}}),[w]);
 const html=api.viewDay(w,ctx);
 assert.match(html,/09:00–18:00 · по графику/);assert.match(html,/79,5 км/);assert.match(html,/ко всем календарным суткам/);
 assert.match(html,/выход водителя не подтверждён/i);assert.match(html,/&lt;test&gt;/);
 assert.match(html,/data-vehicle-art="Transit"/);
 assert.doesNotMatch(html,/data-photo|data-sform|data-sact="sync"|<test>/);
 assert.match(api.viewDay({...w,observedDayKm:null},ctx),/Пробег GPS<\/small><strong>—/);
 assert.match(api.viewDay({...w,observedDayKm:0},ctx),/Пробег GPS<\/small><strong>0 км/);
});
test('Unified owner split preserves real shift preview and selects day card on map return; map keeps originating filter',()=>{
 let nav=[],photos=0;const w=windowRow('4','2026-12-13'),real=row({gpsKm:1,gpsCoverage:99});
 const mounted={querySelectorAll:()=>[],querySelector:()=>null},root={querySelector:()=>mounted};
 const ctx={crew:{role:'owner',drivers:[],shifts:[real],calculatedShifts:[w]},from:'2026-12-01',to:'2026-12-31',params:new URLSearchParams(),tx:[],allTx:[],cars:[{id:'4',model:'Transit'}],shifts:[real],van:()=>'<span data-vehicle-art="Transit"></span>',icon:()=>'',data:{},go(...a){nav=a},photo(){photos++}};
 let done=global.AtlasShifts.mount(root,ctx);
 assert.match(root.innerHTML,/sw-grid/);assert.match(root.innerHTML,/sw-entry-art/);assert.match(root.innerHTML,/data-sform="review"/);
 assert.match(root.innerHTML,/Смены<\/button>/);assert.match(root.innerHTML,/data-sact="day" data-value="calculated:4:2026-12-13"/);
 const click=(sact,value)=>mounted.onclick({target:{closest:()=>({dataset:{sact,value}})}});
 click('day',w.id);assert.deepEqual(nav,['shifts',{calculated:w.id}]);done();
 ctx.params=new URLSearchParams({calculated:w.id});done=global.AtlasShifts.mount(root,ctx);
 assert.match(root.innerHTML,/sw-preview-day/);assert.match(root.innerHTML,/calculated:4:2026-12-13" aria-pressed="true"/);
 assert.doesNotMatch(root.innerHTML,/data-photo|data-sform="review"/);
 click('map-day',w.id);assert.deepEqual(nav,['map',{origin:'shift-day',date:w.day,vehicle:'4',shiftday:w.id,shiftBackCar:'*'}]);assert.equal(photos,0);done();
 ctx.carId='4';ctx.params=new URLSearchParams('status=gps');done=global.AtlasShifts.mount(root,ctx);
 assert.doesNotMatch(root.innerHTML,/data-sact="shift"/);click('map-day',w.id);assert.equal(nav[1].shiftBackCar,'4');assert.equal(nav[1].shiftBackStatus,'gps');done();
 ctx.carId='5';ctx.shifts=[];done=global.AtlasShifts.mount(root,ctx);
 assert.doesNotMatch(root.innerHTML,/data-sact="map-day"|data-sact="day"/);done();
});
test('Canonical day view shows source-provided episode bounds and purchases without inventing odometer or using raw private tracks',()=>{
 const w=windowRow('4','2026-12-13'),orig=global.AtlasJourney;
 const from='2026-12-13T14:00:00Z',to='2026-12-13T14:12:00Z',events=[{from,to,km:7}];
 let nav;
 const mounted={querySelectorAll:()=>[],querySelector:()=>null},root={querySelector:()=>mounted};
 const ctx={crew:{role:'owner',drivers:[],shifts:[],calculatedShifts:[w]},from:'2026-12-01',to:'2026-12-31',params:new URLSearchParams(),tx:[],allTx:[],cars:[{id:'4',model:'Transit',raw:{trips:[{started_at:'2026-12-13T16:00:00Z',ended_at:'2026-12-13T16:05:00Z',distance_km:9}]}}],shifts:[],van:()=>'',icon:()=>'',data:{},go(...args){nav=args}};
 global.AtlasJourney={dayEvidence:()=>({episodes:events,dailyKm:80,engineSeconds:3600,idleSeconds:1800,completeFuel:false,receiptAmount:55,receiptLiters:50,receiptRows:[{id:'r',station:'АЗС <evil>',occurredAt:from,amount:55,liters:50}]})};
 try{
  const done=global.AtlasShifts.mount(root,ctx);
  assert.match(root.innerHTML,/18:00–18:12/);assert.match(root.innerHTML,/80 км/);assert.match(root.innerHTML,/30 мин/);assert.match(root.innerHTML,/55,00 ₼/);assert.match(root.innerHTML,/АЗС &lt;evil&gt;/);
  assert.doesNotMatch(root.innerHTML,/20:00–20:05|<evil>|data-photo/);
  mounted.onclick({target:{closest:()=>({dataset:{sact:'trip-day',value:'0'}})}});
  assert.deepEqual(nav,['map',{origin:'shift-day',date:w.day,vehicle:'4',shiftday:w.id,shiftBackCar:'*',at:new Date(from).toISOString(),until:new Date(to).toISOString()}]);done();
 }finally{global.AtlasJourney=orig}
});
test('Current-day note comes from evidence and additional receipts are progressively disclosed',()=>{
 const w=windowRow('4','2026-12-13'),orig=global.AtlasJourney;
 const rows=Array.from({length:8},(_,i)=>({id:'r'+i,station:'АЗС '+i,amount:11,liters:10}));
 const ctx={cars:[{id:'4',model:'Transit'}],van:()=>'',icon:()=>''};
 try{
  global.AtlasJourney={dayEvidence:()=>({inProgress:true,receiptRows:rows,receiptAmount:88,receiptLiters:80})};
  const html=api.viewDay(w,ctx),index=html.indexOf('<details class="sw-fold" data-day-receipts>');
  assert.match(html,/Сегодня · день ещё идёт/);
  assert.match(html,/88,00 ₼/);
  assert.equal([...html.slice(0,index).matchAll(/data-sact="receipt"/g)].length,6);
  assert.match(html.slice(index),/<summary>Остальные чеки · 2<\/summary>/);
  assert.equal([...html.slice(index).matchAll(/data-sact="receipt"/g)].length,2);
  global.AtlasJourney={dayEvidence:()=>({inProgress:false,dailyKm:null,receiptRows:rows.slice(0,6)})};
  assert.equal(api.dayEvidence(w,ctx).km,null);
  assert.doesNotMatch(api.viewDay(w,ctx),/день ещё идёт|data-day-receipts/);
 }finally{global.AtlasJourney=orig}
});
test('Explicit day navigation restores keyboard focus once, but auto-selection or unrelated controls never get focus stolen',()=>{
 const w=windowRow('4','2026-12-13'),saved={location:global.location,requestAnimationFrame:global.requestAnimationFrame,matchMedia:global.matchMedia};
 const calls=[],frames=[],body={},other={},doc={body,activeElement:body};
 const rowEl={dataset:{sact:'day',value:w.id},parentElement:{},focus(o){calls.push(['row',o]);doc.activeElement=rowEl}};
 const title={focus(o){calls.push(['title',o]);doc.activeElement=title}};
 const card={scrollIntoView(o){calls.push(['scroll',o])}};
 const mounted={ownerDocument:doc,querySelectorAll:()=>[],querySelector:s=>s.includes('aria-pressed')?rowEl:s==='[data-day-title]'?title:s.includes('sw-card')?card:null};
 const root={querySelector:()=>mounted};
 const ctx={crew:{role:'owner',drivers:[],shifts:[],calculatedShifts:[w]},params:new URLSearchParams('view=shifts'),tx:[],allTx:[],cars:[{id:'4',model:'Transit'}],shifts:[],van:()=>'',icon:()=>'',data:{},go(v,args){ctx.params=new URLSearchParams({view:v,...args});global.location.search='?'+ctx.params}};
 const run=()=>{for(const cb of frames.splice(0))cb()};
 const desktop=v=>{global.matchMedia=()=>({matches:!v})};
 try{
  global.location={search:'?view=shifts'};global.requestAnimationFrame=cb=>frames.push(cb);desktop(true);
  let done=global.AtlasShifts.mount(root,ctx);run();assert.deepEqual(calls,[]);
  mounted.onclick({target:{closest:()=>({dataset:{sact:'day',value:w.id}})}});
  done();done=global.AtlasShifts.mount(root,ctx);run();assert.deepEqual(calls,[['row',{preventScroll:true}]]);
  doc.activeElement=other;done();done=global.AtlasShifts.mount(root,ctx);run();assert.equal(doc.activeElement,other);assert.equal(calls.length,1);
  global.location.search='?view=map';done();
  global.location.search='?'+ctx.params;doc.activeElement=body;
  done=global.AtlasShifts.mount(root,ctx);doc.activeElement=other;run();assert.equal(calls.length,1);
  global.location.search='?view=map';done();
  global.location.search='?'+ctx.params;doc.activeElement=body;
  desktop(false);done=global.AtlasShifts.mount(root,ctx);run();
  assert.deepEqual(calls.slice(1),[['title',{preventScroll:true}],['scroll',{block:'start'}]]);
  done();doc.activeElement=body;done=global.AtlasShifts.mount(root,ctx);run();
  assert.deepEqual(calls.at(-1),['title',{preventScroll:true}]);assert.equal(calls.filter(c=>c[0]==='scroll').length,1);
  done();
 }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete global[k];else global[k]=v}}
});
test('A named filter links GPS only by unique known explicit ID or exact normalized registry plate; conflicts never guess',()=>{
 const known={id:'4',plate:'00-XX-001',raw:{id:'4',plate_number:'00-XX-001'}},other={id:'5',plate:'77-QA-999',raw:{id:'5',plate_number:'77-QA-999'}};
 const link=(driver,cars=[known,other],ledger=[])=>api.driverVehicleLink({crew:{role:'owner',drivers:[{id:'d',...driver}],calculatedShifts:ledger},cars},'d');
 assert.equal(link({vehicleId:'4',plate:known.plate}), '4');
 assert.equal(link({vehicleId:'manual-00XX001',plate:'00 xx 001'}), '4');
 assert.equal(link({vehicleId:'4'},[],[windowRow('4','2026-12-18')]), '4');
 assert.equal(link({vehicleId:'4',plate:other.plate}), null);
 assert.equal(link({vehicleId:'4',plate:known.plate},[known,{...known,id:'5',raw:{...known.raw,id:'5'}}]), null);
 assert.equal(link({name:known.plate}), null);
 assert.equal(link({plate:known.plate},[{...known,raw:{}}]), null);
});
test('Day and car scopes survive driver selection; historical GPS for linked car stays visible without asserting who drove',()=>{
 let nav=[];const date='2026-12-18',second='2026-12-17',w=windowRow('4',date),other=windowRow('5',date);
 const known={id:'4',model:'Sprinter',plate:'00-XX-001',raw:{id:'4'}},knownOther={id:'5',model:'Transit',plate:'77-XX-001',raw:{id:'5'}};
 const unrelated=row({id:'unrelated',driverId:'someone-else',gpsKm:1,gpsCoverage:98,start:{at:date+'T07:00:00Z',km:100},end:{at:date+'T08:00:00Z',km:101}});
 const ctx={crew:{role:'owner',drivers:[{id:'d',name:'00-XX-001',vehicleId:'4',plate:'00-XX-001'},{id:'not-linked',name:'00-XX-001'}],shifts:[unrelated],calculatedShifts:[w,other,windowRow('4',second)]},from:date,to:date,today:date,carId:'4',params:new URLSearchParams('person=d'),tx:[],allTx:[],cars:[known,knownOther],shifts:[unrelated],icon:()=>'',van:()=>'',data:{},go(...args){nav=args}};
 const mounted={querySelectorAll:()=>[],querySelector:()=>null},root={querySelector:()=>mounted};
 const click=(sact,value='')=>mounted.onclick({target:{closest:()=>({dataset:{sact,value}})}});
 let done=global.AtlasShifts.mount(root,ctx);
 assert.match(root.innerHTML,/GPS машины; водитель не подтверждён/);
 assert.match(root.innerHTML,/Выбран автомобиль 00-XX-001 · GPS в списке: 1 машина, дней 1 из 1/);
 assert.match(root.innerHTML,/data-sact="day" data-value="calculated:4:2026-12-18"/);
 assert.doesNotMatch(root.innerHTML,/data-sact="shift"|calculated:4:2026-12-17|calculated:5:2026-12-18/);
 click('map-day',w.id);assert.equal(nav[1].shiftBackPerson,'d');
 click('month');assert.deepEqual(nav,['shifts',{person:'d',from:'2026-12-01',to:date,period:'month'}]);
 click('fleet');assert.deepEqual(nav,['shifts',{person:'d',car:''}]);
 click('clear-person');assert.deepEqual(nav,['shifts',{}]);done();
 ctx.params=new URLSearchParams('person=not-linked');done=global.AtlasShifts.mount(root,ctx);
 assert.match(root.innerHTML,/нет однозначной привязки/);assert.doesNotMatch(root.innerHTML,/data-sact="day"/);done();
 ctx.params=new URLSearchParams('person=d');ctx.carId='5';done=global.AtlasShifts.mount(root,ctx);
 assert.match(root.innerHTML,/Выбран другой автомобиль/);assert.doesNotMatch(root.innerHTML,/data-sact="day"/);done();
 ctx.params=new URLSearchParams();ctx.carId='';done=global.AtlasShifts.mount(root,ctx);
 assert.match(root.innerHTML,/Весь парк · GPS в списке: 2 машины, дней 1 из 1/);done();
});
test('History viewport retains first visible card plus partial pixel offset even when an earlier day is inserted',()=>{
 function list(ids){
  const box={scrollTop:0,getBoundingClientRect:()=>({top:100,bottom:300})};
  const rows=ids.map((id,i)=>({dataset:{sact:'day',value:id},getBoundingClientRect(){const top=100+72*i-box.scrollTop;return {top,bottom:top+68}}}));
  box.querySelectorAll=()=>rows;return {box,rows};
 }
 const ids=Array.from({length:25},(_,i)=>String(25-i)),one=list(ids);
 one.box.scrollTop=369;
 const seen=api.listPosition(one.box);assert.equal(seen.id,'20');assert.equal(seen.offset,-9);
 const unchanged=list(ids);api.restoreList(unchanged.box,seen);assert.equal(unchanged.box.scrollTop,369);
 const updated=list(['26',...ids]);api.restoreList(updated.box,seen);assert.equal(updated.box.scrollTop,441);
 const partial=list(['26','25']);api.restoreList(partial.box,seen);assert.equal(partial.box.scrollTop,369);
});
test('Deep link only reveals a card when outside the viewport and does not force a visible row to the top',()=>{
 const box={scrollTop:130,getBoundingClientRect:()=>({top:30,bottom:230})};
 const row=(top,bottom)=>({getBoundingClientRect:()=>({top,bottom})});
 api.revealIfOutside(box,row(120,171));assert.equal(box.scrollTop,130);
 api.revealIfOutside(box,row(189,240));assert.equal(box.scrollTop,140);
 api.revealIfOutside(box,row(20,52));assert.equal(box.scrollTop,130);
});
