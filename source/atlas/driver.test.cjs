'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {routeKey,routeItems,markRoute,shiftMileage,routeMarkup}=require('./driver.js');
const time='2026-12-17T05:00:00.000Z';
const later='2026-12-17T05:05:00.000Z';
const arrive={id:'a',action:'arrive',place:'client',code:'  10 42 ',at:time};
const warehouse={id:'w',action:'arrive',place:'warehouse',at:time};
const delivered={id:'d',pointId:'a',action:'deliver',at:later};

test('only the same viewer, driver, vehicle and shift sees existing device notes',()=>{
 const driver={id:'d',vehicleId:'v'};
 const key=routeKey('owner',driver,time);
 assert.equal(key,routeKey('owner',driver,'2026-12-17T09:00:00+04:00'));
 assert.notEqual(key,routeKey('driver',driver,time));
 assert.notEqual(key,routeKey('owner',{...driver,vehicleId:'second'},time));
 assert.notEqual(key,routeKey('owner',driver,later));
 assert.equal(routeKey(null,driver,time),null);
 const records=new Map([[key,JSON.stringify(markRoute([],arrive))]]);
 const storage={getItem:k=>records.get(k)??null};
 assert.equal(routeItems(storage,key)[0].id,'a');
 assert.deepEqual(routeItems(storage,routeKey('driver',driver,time)),[]);
});

test('arriving and delivering are independent, retries do not multiply local marks',()=>{
 const rows=markRoute([],arrive);
 assert.equal(rows[0].deliveredAt,null);
 assert.equal(rows[0].code,'10 42');
 assert.equal(markRoute(rows,arrive),rows);
 assert.throws(()=>markRoute(rows,{...arrive,id:'a2'}),/уже отмечена/);
 assert.throws(()=>markRoute([],delivered),/Сначала отметьте прибытие/);
 const complete=markRoute(rows,delivered);
 assert.equal(complete.length,1);
 assert.equal(complete[0].deliveredAt,later);
 assert.equal(markRoute(complete,delivered),complete);
});

test('warehouse never creates a delivery and a consecutive retry does not add a visit',()=>{
 const rows=markRoute([],warehouse);
 assert.equal(markRoute(rows,{...warehouse,id:'w2'}),rows);
 assert.throws(()=>markRoute(rows,{...delivered,pointId:'w'}),/Сначала отметьте прибытие/);
 assert.equal(markRoute(markRoute(rows,arrive),{...warehouse,id:'w3'}).length,3);
});

test('driver route UI reports local-only status, not server or geographic confirmation',()=>{
 const rows=markRoute([], {...arrive,code:'<script>x</script>'});
 const available=routeMarkup(rows,true,false);
 assert.match(available,/Только на устройстве/);
 assert.match(available,/не подтверждают геопозицию/);
 assert.match(available,/Я на складе/);
 assert.match(available,/Я у клиента/);
 assert.match(available,/>Доставлено</);
 assert.match(available,/Точка &lt;script&gt;x&lt;\/script&gt;/);
 assert.doesNotMatch(available,/<script>/);
 assert.doesNotMatch(routeMarkup(rows,false,false),/data-route-(arrival|delivery)=/);
});

test('monthly confirmed odometer excludes pending and impossible mileage',()=>{
 const sample=(km,status)=>({status,start:{at:time,km:100},end:{at:later,km}});
 assert.deepEqual(shiftMileage([sample(50208,'approved'),sample(102,'pending')]),{km:null,excluded:2});
 assert.deepEqual(shiftMileage([sample(100,'approved')]),{km:0,excluded:0});
 assert.deepEqual(shiftMileage([sample(102,'approved'),sample(302,'pending')]),{km:2,excluded:1});
});

test('invalid local storage fails explicitly rather than silently overwriting notes',()=>{
 assert.throws(()=>routeItems({getItem:()=>'{broken'},'test'),SyntaxError);
 assert.throws(()=>routeItems({getItem:()=>'[{"id":"bad"}]'},'test'),/Не удалось прочитать/);
});

const {mergeRoute,routePayloads,routeAck,validFix,setRouteState}=require('./driver.js');
function mockAccepted({requestId,eventType,placeType,placeLabel,at,arrivalId,location}){
 return {requestId,eventType,placeType,placeLabel,at,arrivalId:arrivalId||null,location:location||null,source:'driver_statement',state:'accepted'};
}
test('new API queues separate arrival and delivery in dependency order without confirming either',()=>{
 const pending=markRoute(markRoute([],{...arrive,state:'pending'}),{...delivered,state:'pending'});
 const inputs=routePayloads(pending,'d','s');
 assert.deepEqual(inputs.map(e=>[e.requestId,e.eventType,e.arrivalId]),[
  ['a','arrival',undefined],['d','delivery','a']
 ]);
 assert.ok(inputs.every(e=>e.action==='driverEvent'&&e.placeLabel==='10 42'&&e.driverId==='d'&&e.shiftId==='s'));
 assert.doesNotMatch(routeMarkup(pending,true,false,true),/Принято в журнал/);
 assert.match(routeMarkup(pending,true,false,true),/В журнале: 0 прибытий · 0 доставок · Ждут отправки: 2/);
 assert.equal(routePayloads(markRoute([],arrive),'d','s').length,0);
});

test('only an exact server acceptance clears the request; remote arrival preserves locally queued delivery',()=>{
 const pending=markRoute(markRoute([],{...arrive,state:'pending'}),{...delivered,state:'pending'});
 const [a,b]=routePayloads(pending,'d','s'),remoteA=mockAccepted(a),remoteB=mockAccepted(b);
 assert.equal(routeAck([remoteA],a),true);
 assert.equal(routeAck([{...remoteA,state:'pending'}],a),false);
 assert.equal(routeAck([{...remoteA,placeLabel:'другая точка'}],a),false);
 assert.equal(routeAck([{...remoteB,arrivalId:'wrong'}],b),false);
 const merged=mergeRoute(pending,[remoteA]);
 assert.equal(merged.length,1);
 assert.equal(merged[0].arrivalState,'accepted');
 assert.equal(merged[0].deliveryState,'pending');
 assert.match(routeMarkup(merged,true,false,true),/В журнале: 1 прибытий · 0 доставок/);
 const acceptedAll=mergeRoute(pending,[remoteB,remoteA]);
 assert.equal(acceptedAll[0].deliveryState,'accepted');
 assert.match(routeMarkup(acceptedAll,true,false,true),/В журнале: 1 прибытий · 1 доставок/);
});

test('rejected arrival blocks dependent delivery rather than retrying it or claiming it',()=>{
 const rows=markRoute(markRoute([],{...arrive,state:'pending'}),{...delivered,state:'pending'});
 const [a]=routePayloads(rows,'d','s');
 const rejected=setRouteState(rows,a,'rejected');
 assert.equal(rejected[0].deliveryState,'rejected');
 assert.equal(routePayloads(rejected,'d','s').length,0);
 assert.match(routeMarkup(rejected,true,false,true),/Не принято · нужна проверка/);
});

test('opt-in location can be absent, stale, or shown as an accuracy value rather than proof',()=>{
 const fix={timestamp:1000,coords:{latitude:40.3,longitude:49.8,accuracy:175}};
 assert.deepEqual(validFix(fix,2000),fix.coords);
 assert.equal(validFix(fix,15000),null);
 assert.equal(validFix({...fix,coords:{latitude:0,longitude:0,accuracy:20}},1000),null);
 assert.equal(validFix(null,1000),null);
 const queued=markRoute([],{...arrive,state:'pending',location:fix.coords});
 const [payload]=routePayloads(queued,'d','s');
 assert.deepEqual(payload.location,fix.coords);
 assert.doesNotMatch(routeMarkup(queued,true,false,true),/40\.3|49\.8/);
 assert.match(routeMarkup(queued,true,false,true),/GPS ±175 м/);
});
