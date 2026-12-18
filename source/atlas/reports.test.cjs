'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {report,clean,matrix,workbook,paper,presets,mount,purchaseWindows}=require('./reports.js');
const local=(t)=>new Date('2026-03-'+t+':00+04:00').toISOString();
const day=t=>new Date(+new Date(t)+14400000).toISOString().slice(0,10);
function fixture(){
  const sale=(id,vehicleId,t,amount_azn,liters)=>({id,vehicleId,occurred_at:local(t),amount_azn,liters});
  const allTx=[
    sale('a','1','04T08:30',120,100),
    sale('b','2','04T09:30',24,10),
    sale('c','1','04T20:30',8.01,4),
    sale('d','','04T10:00',3.04,2),
    sale('e','3','03T23:59',12,10),
  ];
  const shift=(id,start,end,km,finish,gpsKm,gpsCoverage)=>({id:'s'+id,vehicleId:id,driverId:'d'+id,start:{at:local(start),km},end:{at:local(end),km:finish},gpsKm,gpsCoverage,status:'pending'});
  const shifts=[shift('1','04T08:00','04T16:30',2500,2680,177,95),shift('2','04T08:00','04T17:00',1500,1620,8,66),
    {...shift('1','03T08:00','03T16:30',2100,2480,375,93),id:'old'}];
  return {allTx,crew:{drivers:[{id:'d1',name:'Араз <test>'},{id:'d2',name:'=SUM(A1:A2)'}],shifts},
    data:{refuels:allTx,fuel_status:'ok',synced_at:local('05T18:00'),purchase_window:{from:'2025-03-06',to:'2026-03-05'}},cars:[{id:'1',plate:'A'},{id:'2',plate:'B'},{id:'3',plate:'C'}],
    from:'2026-03-04',to:'2026-03-04',today:'2026-03-05',day,money:String};
}
test('report keeps gross sums in cents, keeps untrusted odometers out of purchase ratios and isolates partial coverage',()=>{
  const ctx=fixture(),v=report(ctx,clean(presets[1],ctx)),t=v.total;
  assert.equal(v.rows.length,3); assert.equal(t.amount,155.05);
  assert.equal(t.price,155.05/116);assert.equal(t.per100,null);assert.equal(t.unit,null);
  assert.equal(t.work,300);assert.equal(t.closed,2);assert.equal(t.gap,20);
  assert.equal(t.gps,177);assert.equal(t.delta,3);assert.equal(t.covered,1);
  assert.equal(v.rows.find(r=>r.key==='2').gps,null);
  assert.ok(v.notes.some(n=>n.includes('1 из 2')));
});
test('driver reports exclude private-time sales and never auto-assign overlapping shifts',()=>{
  const ctx=fixture(),opts=clean({...presets[0],group:'driver'},ctx);
  let v=report(ctx,opts);
  assert.equal(v.rows.find(r=>r.key==='').amount,11.05);
  assert.equal(report(ctx,{...opts,driver:'d1'}).total.amount,120);
  ctx.crew.shifts.push({...ctx.crew.shifts[0],driverId:'d2',id:'s3'});
  v=report(ctx,opts);
  assert.equal(v.rows.find(r=>r.key==='').amount,131.05);
});
test('Baku local-date matching across midnight keeps the prior shift as a link but excludes its work',()=>{
  const ctx=fixture();ctx.crew.shifts[2].end.at=local('04T01:15');
  ctx.allTx.push({id:'mid',vehicleId:'1',occurred_at:local('04T00:45'),amount_azn:21,liters:15});
  const opts=clean({...presets[2],driver:'d1'},ctx),v=report(ctx,opts);
  assert.equal(v.total.amount,141);assert.equal(v.total.closed,1);assert.equal(v.total.work,180);
  assert.equal(v.rows.find(r=>r.key==='old').work,null);
  assert.equal(v.rows.find(r=>r.key==='old').sales[0].link.id,'old');
});
test('comparison uses equal preceding periods and accounts for cars absent in the current window',()=>{
  const ctx=fixture(),opts=clean({...presets[0],compare:true},ctx);
  const v=report(ctx,opts);
  assert.equal(v.prevFrom,'2026-03-03');assert.equal(v.prevTo,'2026-03-03');
  assert.equal(v.total.change,143.05);assert.equal(v.rows.find(r=>r.key==='3').change,-12);
  const d=report(ctx,{...opts,group:'day'});
  assert.equal(d.rows.length,1);assert.equal(d.rows[0].previous,12);
  ctx.carId='2';
  assert.equal(report(ctx,opts).rows.length,1);
  assert.equal(report(ctx,opts).total.amount,24);
});
test('missing data remains unknown, comparison with an incomplete import cannot imply zero prior expense',()=>{
  const ctx=fixture();
  ctx.data.fuel_status='imported';ctx.allTx.pop();
  let v=report(ctx,clean({...presets[0],compare:true},ctx));
  assert.equal(v.total.previous,null);assert.equal(v.total.change,null);
  ctx.allTx=[];ctx.data={};
  v=report(ctx,clean(presets[0],ctx));
  assert.equal(v.total.amount,null);assert.equal(v.total.receipts,null);assert.equal(v.total.unit,null);
  assert.equal(v.total.closed,2);
});
test('workbook is genuine OOXML, with literal text, selected columns and display-order totals',async()=>{
  const {workbookRows}=await import('../server/workbook.mjs');
  const ctx=fixture(),opts=clean({...presets[0],group:'driver'},ctx),v=report(ctx,opts);
  const payload=matrix(ctx,opts,v), file=workbook(payload);
  const rows=await workbookRows(await file.arrayBuffer());
  assert.deepEqual(rows[2],payload.headers);
  assert.equal(rows.find(r=>r[0]==='Итого')[1],'155.05');
  assert.equal(rows.find(r=>r[0]==='=SUM(A1:A2)')[1],'24');
  assert.match(paper(payload),/Араз &lt;test&gt;/);
  assert.equal(paper(payload).split('<section>').length,3);
  assert.ok(!(await file.text()).includes('<f>'));
});
test('report mounts, sorts, expands, navigates to receipts, and cleans up registered listeners',()=>{
  const ctx=fixture(),links=[],events={};
  ctx.go=(v,p)=>links.push({v,p});
  const root={addEventListener:(k,v)=>{events[k]=v},removeEventListener:k=>{delete events[k]},querySelector:()=>null,contains:()=>true};
  const click=(rp,obj={})=>events.click({target:{closest:()=>({dataset:{rp,...obj}})}});
  const cleanup=mount(root,ctx);
  assert.match(root.innerHTML,/Покупки/);
  assert.doesNotMatch(root.innerHTML,/<table/);
  click('row:0');assert.match(root.innerHTML,/rp-inside/);
  click('topic:2');assert.match(root.innerHTML,/Пробег по сменам/);
  click('topic:0');click('mode');
  click('sort:label');assert.match(root.innerHTML,/aria-sort="ascending"/);
  click('row:0');assert.match(root.innerHTML,/rp-inside/);
  click('receipt',{id:'a',at:'2026-03-04',old:'false'});
  assert.deepEqual(links,[{v:'fuel',p:{receipt:'a'}}]);
  click('columns');assert.match(root.innerHTML,/rp-checks/);
  click('compare');assert.match(root.innerHTML,/Изменение/);
  cleanup();assert.deepEqual(events,{});
});
test('current allowance snapshot is date-scoped, separated by unit and never totals overlapping limits',()=>{
  const ctx=fixture(),opts=clean({group:'quota',driver:'d1',compare:true},ctx);
  assert.equal(opts.driver,'');assert.equal(opts.compare,false);
  ctx.data.cards=[{vehicle_plate:'A',suffix:'1234',limits:[
    {fuel_type:'Diesel',unit:'AZN',period:'monthLimit',limit_value:250,spent:80,remaining:170},
    {fuel_type:'Diesel',unit:'л',period:'dayLimit',limit_value:30,spent:7,remaining:23}
  ]}];
  assert.equal(report(ctx,opts).rows.length,0);
  ctx.to='2026-03-05';
  let v=report(ctx,opts);
  assert.equal(v.rows.length,2);
  assert.equal(v.rows.find(r=>r.limitAZN).pct,32);
  assert.equal(v.rows.find(r=>r.limitL).leftL,23);
  assert.equal(v.total.limitAZN,undefined);
  assert.deepEqual(matrix(ctx,opts,v).totals,['Лимиты показаны по отдельности']);
  ctx.carId='2';assert.equal(report(ctx,opts).rows.length,0);
});
test('returns to the same expanded source row, without carrying it to an unrelated day',()=>{
  const ctx=fixture(),events={};ctx.crew.userId='signed-in';
  const create=()=>({addEventListener:(k,v)=>{events[k]=v},removeEventListener:k=>{delete events[k]},querySelector:()=>null,contains:()=>true});
  let root=create(),done=mount(root,ctx);
  events.click({target:{closest:()=>({dataset:{rp:'row:0'}})}});
  done();root=create();done=mount(root,ctx);assert.match(root.innerHTML,/rp-inside/);done();
  ctx.from='2026-03-03';root=create();done=mount(root,ctx);assert.doesNotMatch(root.innerHTML,/rp-inside/);done();
});
function gpsFixture(){
  const ctx=fixture();
  ctx.params=new URLSearchParams('report=gps');
  ctx.data.vehicles=[
    {id:1,days:[{date:ctx.from,distance_km:190,engine_seconds:7200,idle_seconds:1800,
      shift_intervals:[{started_at:local('04T08:00'),ended_at:local('04T16:30'),distance_km:175,engine_seconds:5400,idle_seconds:900}]}]},
    {id:'3',days:[{date:ctx.from,distance_km:45,engine_seconds:600,idle_seconds:null}]}
  ];
  return ctx;
}
test('GPS day report gives priority to shift windows, exports hours and preserves periods with no shifts',async()=>{
  const {workbookRows}=await import('../server/workbook.mjs');
  const ctx=gpsFixture(),opts=clean({...presets[5],driver:'d1',compare:true},ctx);
  assert.equal(opts.driver,'');assert.equal(opts.compare,false);
  const v=report(ctx,opts);
  assert.equal(v.rows.length,2);
  assert.equal(v.total.km_inside,175);assert.equal(v.total.km_outside,15);assert.equal(v.total.km_unassigned,45);
  assert.equal(v.total.km_total,235);
  assert.equal(v.total.engine_inside,1.5);assert.equal(v.total.engine_outside,0.5);
  assert.equal(v.total.idle_inside,0.25);assert.equal(v.total.idle_outside,0.25);
  assert.equal(v.rows.find(r=>r.vehicleId==='3').idle_total,null);
  const m=matrix(ctx,opts,v),rows=await workbookRows(await workbook(m).arrayBuffer());
  assert.deepEqual(rows[2],m.headers);assert.deepEqual(rows.find(r=>r[0]==='Итого').slice(1,8),['175','15','45','235','1.5','0.5','0.1667']);
  assert.match(paper(m),/Без привязки/);
  ctx.carId='1';assert.equal(report(ctx,opts).total.km_unassigned,0);
});
test('direct GPS report route honors scoped vehicle, exposes details with exact hours and links to the shift',()=>{
  const ctx=gpsFixture(),events={},go=[];
  ctx.carId='1';ctx.go=(view,p)=>go.push({view,p});
  const root={addEventListener:(k,v)=>{events[k]=v},removeEventListener:k=>{delete events[k]},querySelector:()=>null,contains:()=>true};
  const click=(rp,obj={})=>events.click({target:{closest:()=>({dataset:{rp,...obj}})}});
  const cleanup=mount(root,ctx);
  assert.match(root.innerHTML,/GPS по сменам/);
  assert.match(root.innerHTML,/rp-distribution/);
  assert.match(root.innerHTML,/rp-band-outside/);
  assert.match(root.innerHTML,/01:30:00/);
  assert.doesNotMatch(root.innerHTML,/04\.03\.2026 · C/);
  click('row:0');assert.match(root.innerHTML,/data-id="s1"/);
  click('shift',{id:'s1',at:ctx.from});
  assert.equal(go[0].view,'shifts');assert.equal(go[0].p.shift,'s1');
  assert.match(root.innerHTML,/Открыть маршрут/);
  click('route',{id:'1',at:ctx.from});
  assert.deepEqual(go[1],{view:'map',p:{vehicle:'1',car:'1',date:ctx.from}});
  cleanup();
});
test('shift reconciliation retains sign, exports severity and excludes fuel exactly at shift end',()=>{
  const ctx=fixture();
  ctx.crew.shifts[0].gpsKm=200;
  ctx.allTx.push({id:'closing',occurred_at:ctx.crew.shifts[0].end.at,vehicleId:'1',amount_azn:12,liters:5});
  const opts=clean(presets[2],ctx),v=report(ctx,opts);
  const row=v.rows.find(r=>r.key==='s1');
  assert.equal(row.delta,-20);assert.equal(row.deviation,10);assert.equal(row.level,'critical');
  assert.equal(row.amount,120);assert.equal(v.total.covered,1);
  assert.equal(v.rows.find(r=>r.key==='s2').level,'unknown');
  const m=matrix(ctx,opts,v);
  assert.ok(m.rows.find(r=>r[1]==='Критично · оценка'));
  assert.match(paper(m),/Проверить покрытие GPS/);
});
test('threshold-adjacent deviations keep the correct severity and precision in numeric export',async()=>{
  const {workbookRows}=await import('../server/workbook.mjs');
  const ctx=fixture();ctx.carId='1';ctx.crew.shifts[0].gpsKm=100;
  ctx.crew.shifts[0].end.km=2603.001;
  const opts=clean(presets[2],ctx),v=report(ctx,opts);
  assert.equal(v.rows[0].level,'attention');
  const m=matrix(ctx,opts,v),rows=await workbookRows(await workbook(m).arrayBuffer());
  assert.equal(rows[3][5],'3.001');assert.match(paper(m),/3,001/);
});
test('summary shows only the selected receipts and never treats missing imports as zero',()=>{
 const ctx=fixture(),events={};
 const root={addEventListener:(k,v)=>{events[k]=v},removeEventListener:k=>{delete events[k]},querySelector:()=>null,contains:()=>true};
 const click=rp=>events.click({target:{closest:()=>({dataset:{rp}})}});
 const done=mount(root,ctx);
 assert.match(root.innerHTML,/155,05 ₼/);
 click('unlinked');
 assert.match(root.innerHTML,/11,05 ₼/);
 assert.doesNotMatch(root.innerHTML,/155,05 ₼/);
 assert.equal(root.innerHTML.match(/class="a-panel rp-story"/g).length,2);
 click('topic:3');assert.match(root.innerHTML,/155,05 ₼/);
 click('topic:4');assert.match(root.innerHTML,/Нет данных по картам/);
 done();
 ctx.allTx=[];ctx.data={};const stop=mount(root,ctx);
 assert.match(root.innerHTML,/Ждём данные/);assert.doesNotMatch(root.innerHTML,/0,00 ₼/);stop();
});

test('owner window buckets reconcile 55 AZN across registered shift, late purchases, and unresolved vehicle',()=>{
 const ctx=fixture();
 ctx.allTx=[
  {id:'a55',vehicleId:'1',occurred_at:local('04T12:20'),amount_azn:35,liters:30},
  {id:'b55',vehicleId:'1',occurred_at:local('04T19:12'),amount_azn:15,liters:14},
  {id:'c55',vehicleId:'',occurred_at:local('04T19:44'),amount_azn:5,liters:4}
 ];
 const groups=purchaseWindows(ctx);
 assert.deepEqual(groups.map(g=>[g.bucket,g.amount,g.rows[0]?.id]),[['in',35,'a55'],['out',15,'b55'],['unknown',5,'c55']]);
 ctx.carId='1';
 assert.deepEqual(purchaseWindows(ctx).map(g=>g.amount),[35,15,0]);
});
test('work schedule fallback retains the existing 18:00 Baku end and never labels overlaps outside',()=>{
 const ctx=fixture();
 ctx.crew.shifts=[ctx.crew.shifts[0],{...ctx.crew.shifts[0],id:'ambiguous'}];
 ctx.allTx=[
  {id:'overlap',vehicleId:'1',occurred_at:local('04T12:20'),amount_azn:9,liters:8},
  {id:'inside',vehicleId:'2',occurred_at:local('04T17:59'),amount_azn:4,liters:3},
  {id:'boundary',vehicleId:'2',occurred_at:local('04T18:00'),amount_azn:5,liters:4}
 ];
 assert.deepEqual(purchaseWindows(ctx).map(g=>g.rows.map(x=>x.id)),[[],[],['overlap','inside','boundary']]);
 ctx.today='2026-03-04';
 assert.deepEqual(purchaseWindows(ctx).map(g=>g.rows.map(x=>x.id)),[['inside'],['boundary'],['overlap']]);
 ctx.today='2026-03-05';
 ctx.crew.scheduleRules=[{source:'confirmed',from:'2026-03-04',to:'2026-03-04',start:'09:00',end:'19:00'}];
 const groups=purchaseWindows(ctx);
 assert.deepEqual(groups.map(g=>g.rows.map(x=>x.id)),[['inside','boundary'],[],['overlap']]);
 assert.equal(groups[0].rows[1].link.scheduleLabel,'09:00–19:00');

});
test('confirmed GPS summary cannot be inflated by unverified odometer entries',()=>{
 const ctx=fixture();
 ctx.crew.shifts[0].status='approved';
 ctx.crew.shifts[1].end.km=51608;
 const options=clean(presets[2],ctx),v=report(ctx,options);
 assert.equal(v.total.verifiedWork,180);
 assert.equal(v.total.verifiedCount,1);
 assert.match(matrix(ctx,options,v).scope,/Баку/);
});
test('reports use the same shift classification as live fuel for end boundary and registered shift outside schedule',()=>{
 const before=global.AtlasFuel;
 try{
  require('./fuel.js');
  const fuel=global.AtlasFuel,ctx=fixture();
  ctx.crew.shifts[0].end.at=local('04T19:30');
  ctx.allTx=[
    {id:'registeredLate',vehicleId:'1',occurred_at:local('04T19:12'),amount_azn:4,liters:3},
    {id:'actualEnd',vehicleId:'1',occurred_at:local('04T19:30'),amount_azn:6,liters:5}
  ];
  const groups=purchaseWindows(ctx);
  assert.equal(fuel.shiftContext(ctx.allTx[0],ctx.crew.shifts).status,'registered');
  assert.equal(fuel.shiftContext(ctx.allTx[1],ctx.crew.shifts).status,'outActual');
  assert.deepEqual(groups.map(g=>g.rows.map(t=>t.id)),[['registeredLate'],['actualEnd'],[]]);
 }finally{global.AtlasFuel=before}
});

test('financial report reports a rate only for a matched complete ledger and the same verified closed shifts',()=>{
 const ctx=fixture();
 ctx.allTx=[ctx.allTx[0]];ctx.data.refuels=ctx.allTx;ctx.carId='1';ctx.crew.shifts=[ctx.crew.shifts[0]];
 const opts=clean({...presets[0],cols:['amount','work','unit','per100']},ctx);
 const get=()=>report(ctx,opts);
 ctx.crew.shifts[0].status='approved';
 let v=get();
 assert.equal(v.total.unit,120/180);assert.equal(v.total.per100,100/180*100);
 assert.match(v.notes.join(' '),/не расход двигателя/);
 ctx.crew.shifts[0].status='pending';assert.equal(get().total.unit,null);
 ctx.crew.shifts[0].status='approved';ctx.crew.shifts[0].end.km+=50000;assert.equal(get().total.unit,null);
 ctx.crew.shifts[0].end.km-=50000;
 ctx.data.skipped=1;assert.equal(get().total.unit,null);ctx.data.skipped=0;
 ctx.data.fuel_status='imported';assert.equal(get().total.unit,null);ctx.data.fuel_status='ok';
 ctx.data.binding_status='pending';assert.equal(get().total.unit,null);delete ctx.data.binding_status;
 ctx.allTx[0].occurred_at=local('04T22:00');assert.equal(get().total.unit,null);
 ctx.allTx[0].occurred_at=local('04T08:30');
 ctx.crew.shifts[0].end.at=local('05T02:00');assert.equal(get().total.unit,null);
 const m=matrix(ctx,opts,get());assert.ok(m.totals.slice(-2).every(x=>x==null||x==='—'));
});

test('reports distinguish empty unknown statement and suppress change for unproven coverage',()=>{
 const ctx=fixture();delete ctx.data.purchase_window;
 const v=report(ctx,clean({...presets[1],compare:true},ctx));
 assert.equal(v.total.amount,155.05);
 assert.equal(v.total.change,null);
 assert.ok(v.notes.some(n=>n.includes('Полнота выписки')));
 ctx.allTx=[];ctx.data.refuels=[];
 assert.equal(report(ctx,clean(presets[1],ctx)).total.amount,null);
});

test('clock-window finance keeps true after-hours purchases apart from factual shifts, ungated data and consumed fuel',()=>{
 const {afterHoursFuel}=require('./reports.js'),ctx=fixture();
 ctx.crew.role='owner';
 ctx.scheduleScenario={from:ctx.from,to:ctx.to,start:'09:00',end:'18:00'};
 // This vehicle operated overtime; scenario applies only to vehicle 2.
 ctx.crew.scheduleRules=[{from:ctx.from,to:ctx.to,vehicleId:'1',start:'09:00',end:'18:00',source:'confirmed'}];
 ctx.crew.shifts[0].end.at=local('04T19:30');
 const make=(id,v,t,amount_azn,liters)=>({id,vehicleId:v,occurred_at:local(t),amount_azn,liters});
 ctx.allTx=[make('morning','1','04T09:00',1.05,2.115),make('overtime','1','04T18:00',2.01,1.221),
  make('early-close','2','04T17:30',3.11,2.333),make('missing','','04T19:40',4,1.21),make('prior','2','03T19:40',99,1)];
 const a=afterHoursFuel(ctx),g=a.fleet;
 assert.equal(a.complete,true);assert.equal(a.unassignedInPeriod,true);
 assert.deepEqual([g.in.amount,g.out.amount,g.unknown.amount,g.total.amount,g.total.liters],[4.16,2.01,4,10.17,6.879]);
 assert.equal(g.in.count,2);assert.equal(g.in.provisionalCount,1); assert.equal(g.out.provisionalCount,0);
 assert.equal(g.actual.in.amount,3.06);assert.equal(g.actual.out.amount,3.11);assert.equal(g.actual.unknown.amount,4);
 assert.match(g.out.rows[0].actualLabel,/в зарегистрированной/);
 assert.match(g.in.rows[0].reasonLabel,/сценарий/);
 assert.equal(a.vehicles.find(v=>v.vehicleId==='1').out.rows[0].id,'overtime');
 assert.equal(a.vehicles.find(v=>v.vehicleId==='').unknown.count,1);
 const payload=matrix(ctx,clean(presets[0],ctx),report(ctx,clean(presets[0],ctx)));
 assert.equal(payload.totals[payload.headers.indexOf('Чеки вне графика, ₼')],2.01);
 assert.ok(payload.notes.some(n=>n.includes('09:00–18:00')&&n.includes('Сценарий')));
 ctx.carId='2';assert.equal(afterHoursFuel(ctx).fleet.total.amount,3.11);
 ctx.crew.role='driver';assert.equal(afterHoursFuel(ctx).fleet.unknown.amount,3.11);assert.equal(afterHoursFuel(ctx).assumption,null);
});
test('dated shift group renders its own label, including overnight or hypothetical shifts, never the default end hour',()=>{
 const ctx=fixture();ctx.crew.shifts=[];
 ctx.crew.scheduleRules=[{from:ctx.from,to:ctx.to,vehicleId:'2',start:'08:15',end:'19:15',source:'confirmed'}];
 const view=report(ctx,clean({...presets[2],group:'shift'},ctx));
 assert.ok(view.rows.some(r=>r.label.includes('08:15–19:15')));
 assert.equal(report(ctx,clean({...presets[2],group:'driver'},ctx)).total.amount,155.05);
});
test('reports explicitly routes an off-hours subtotal to the corresponding receipt filter',()=>{
 const ctx=fixture(),links=[],events={};ctx.go=(v,p)=>links.push([v,p]);
 const root={addEventListener:(k,v)=>events[k]=v,removeEventListener:()=>{},querySelector:()=>null,contains:()=>true};
 const stop=mount(root,ctx);
 assert.match(root.innerHTML,/Когда покупали топливо/);assert.match(root.innerHTML,/data-window="out"/);
 events.click({target:{closest:()=>({dataset:{rp:'work-window',window:'out'}})}});
 assert.deepEqual(links,[['fuel',{workWindow:'out'}]]);stop();
});

test('cash insights reconcile daily receipts, attribution shares and dated out-of-schedule purchases, not consumption',()=>{
 const {cashInsights}=require('./reports.js'),ctx=fixture();ctx.from='2026-03-02';
 ctx.crew.role='owner';ctx.crew.scheduleRules=[{from:ctx.from,to:ctx.to,vehicleId:'1',start:'09:00',end:'18:00',source:'confirmed'}];
 ctx.allTx.push({...ctx.allTx[0]}); // harmless retry of an existing receipt
 const r=cashInsights(ctx);
 assert.equal(r.observedTotal,167.05);assert.equal(r.receiptCount,5);assert.equal(r.complete,true);
 assert.deepEqual(r.days.map(d=>[d.day,d.amount,d.count]),[['2026-03-02',0,0],['2026-03-03',12,1],['2026-03-04',155.05,4]]);
 assert.equal(r.peak.day,'2026-03-04');assert.deepEqual([r.assignedAmount,r.unassignedAmount],[164.01,3.04]);
 assert.equal(r.assignedPct,98.18);assert.equal(r.unassignedPct,1.82);
 assert.deepEqual([r.outside.amount,r.outside.liters,r.outside.count,r.outside.provisionalCount],[128.01,104,2,0]);assert.equal(r.outside.complete,false);
 ctx.carId='1';const one=cashInsights(ctx);assert.equal(one.receiptCount,2);assert.equal(one.days[2].complete,false);
});
test('cash insights distinguish uncovered days, recorded partial sums, pending bindings and unclosed Baku dates',()=>{
 const {cashInsights}=require('./reports.js'),ctx=fixture();ctx.from='2026-03-02';ctx.to='2026-03-05';
 ctx.data.purchase_window.from='2026-03-04';
 let r=cashInsights(ctx);assert.deepEqual(r.days.map(d=>[d.amount,d.complete]),[[null,false],[12,false],[155.05,true],[null,false]]);
 assert.equal(r.days[3].open,true);assert.equal(r.complete,false);
 ctx.data.binding_status='pending';r=cashInsights(ctx);assert.equal(r.observedTotal,167.05);
 assert.equal(r.assignedPct,null);assert.equal(r.unassignedAmount,null);assert.equal(r.outside.amount,null);
 ctx.allTx=[];ctx.data.refuels=[];ctx.data.fuel_status='imported';
 r=cashInsights(ctx);assert.equal(r.observedTotal,null);assert.equal(r.receiptCount,null);assert.equal(r.peak,null);assert.ok(r.days.every(d=>d.count===null));
});
test('cash insights use Baku receipt times across UTC midnight and keep the first day of a tie',()=>{
 const {cashInsights}=require('./reports.js'),ctx=fixture();ctx.from='2026-03-03';
 ctx.allTx=['03','04'].map((d,i)=>({id:d,vehicleId:'2',occurred_at:local(d+'T00:05'),day:'2026-03-02',amount_azn:2.55,liters:1.125}));
 const r=cashInsights(ctx);assert.equal(r.receiptCount,2);assert.equal(r.peak.day,ctx.from);assert.equal(r.observedTotal,5.10);assert.deepEqual(r.days.map(d=>d.liters),[1.125,1.125]);
});
test('scenario-only in-hours purchases do not establish a verified zero outside the schedule',()=>{
 const {cashInsights}=require('./reports.js'),ctx=fixture();
 ctx.crew.role='owner';ctx.crew.shifts=[];ctx.scheduleScenario={from:ctx.from,to:ctx.to,start:'09:00',end:'18:00'};
 ctx.allTx=[ctx.allTx[1]];const r=cashInsights(ctx);
 assert.equal(r.receiptCount,1);assert.equal(r.outside.amount,null);assert.equal(r.outside.complete,false);
});
