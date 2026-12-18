const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const script=fs.readFileSync(process.argv[2]||'dist/client/main.dart.js','utf8');
const env={console,assert,EventTarget,CustomEvent};
const view=script.replace('var s=A.aSV\n','globalThis.test={A,B,J,t,$,dewallaLive};return;var s=A.aSV\n')
for(const mode of ['standalone','host','script-error']) {
  const ctx=vm.createContext({...env,mode});
  vm.runInContext('window = self = new EventTarget();if(mode==="host")window.dewallaSnapshot={};else if(mode==="standalone")window.offlineOcr=()=>{};',ctx)
  vm.runInContext(view,ctx);
  vm.runInContext(`

const {A,B,J,t,$,dewallaLive}=test;
let width=1440;
A.m=()=>({ax:{a:B.A},c:{h(){return B.t3}}})
A.am=()=>({w:{ax:false,a:{a:width,b:810}}})
window.matchMedia=()=>({matches:false})
function screens(){
 for(width of [1440,390]) {
   for(const method of ['bgl','bgX','bgp','bh_','bgz','bgV','bgk']) {
     try { assert.ok(A[method](state)) }
     catch(e){console.error(method,e);throw e}
   }
   for(const car of state.ok){
      assert.ok(A.bgr(state,car));
   }
 }
}

let state=A.C8.prototype.ae()
state.a={}
state.au()
let revisions=0;
state.c={cX(){revisions++}}
const emit=(data)=>window.dispatchEvent(new CustomEvent('dewalla-snapshot',{detail:data}));
if (mode==='standalone') {
  assert.equal(state.k3,B.F7);
  assert.equal(state.ok.length,2);
  assert.equal(state.gN().length,0);
  assert.equal(state.p4.length,0);
  assert.equal(state.gG3().length,0);
  assert.equal(state.p1.length,0);
  assert.equal(state.p2.length,0);
  assert.equal(A.JJ(state,state.ok[0],null).length,3);
  assert.equal(state.gnf().a,'00-XX-001');
  screens();emit({});
  assert.equal(state.ok.length,2);
  window.fleetMonitor={open(){throw Error('standalone must keep Flutter navigation')}};
  let fallback=null;
  new A.ayD({fG(tab){fallback=tab}}).$0();
  assert.equal(fallback,1);
  assert.equal(dewallaLive.marker({dewallaCar:{dewallaModel:'sprinter'}},state.c,{}),null);
  console.log(mode,'unchanged');
} else {
  assert.equal(state.k3,B.a8j);
  assert.equal(state.ok.length,0);
  assert.equal(state.gN().length,0);
  assert.equal(state.gnf(),null);
  assert.equal(state.p4,null);
  assert.equal(state.gG3().length,0);
  assert.equal(state.p1.length,0);
  assert.equal(state.p2.length,0);
  const at=new Date(Date.now()-10000).toISOString();
  const old=new Date(Date.now()-86400e3).toISOString();
  const snapshot={
    gps_status:'ok',fuel_status:'ok',
    vehicles:[
      {id:123,plate_number:'TEST-01',name:'MERCEDES SPRİNTER',position:{latitude:32,longitude:10,speed_kmh:12,recorded_at:at,is_fresh:true},tank_card_suffix:'0003'},
      {id:'234',plate_number:'TEST-02',name:'FORD TRANSİT',position:{latitude:'37',longitude:13,speed_kmh:3,recorded_at:old,is_fresh:true}},
      {id:345,plate_number:'TEST-03',name:'Other',position:{latitude:0,longitude:0,speed_kmh:3,recorded_at:at,is_fresh:true}},
      {id:'456',plate_number:'TEST-04',position:{latitude:35,longitude:15,speed_kmh:0,recorded_at:at}},
      {id:777,plate_number:'TEST-09',position:{latitude:'bad',longitude:'0',speed_kmh:'no',recorded_at:at}},
      {id:'999',plate_number:'TEST-10',position:{latitude:91,longitude:12,speed_kmh:3,recorded_at:at}},
    ],
    refuels:[
      {id:'A',vehicle_plate:'test01',card_suffix:'0003',card_id:333,station:'Station 1',occurred_at:at,liters:1.75,amount_azn:2.37},
      {id:'B',vehicle_id:234,card_suffix:'0005',station:'Station 2',occurred_at:at,liters:'2,41',amount_azn:'3.50'},
      {id:'C',station:'Unknown',occurred_at:at,liters:2,amount_azn:4.43},
      {id:'D',vehicle_plate:'TEST-05',station:'Other',occurred_at:at,liters:1,amount_azn:10},
      {id:'B',vehicle_id:234,station:'Duplicate',occurred_at:at,liters:1,amount_azn:14},
      {id:'E',station:'Bad time',occurred_at:'invalid',liters:1,amount_azn:16},
      {id:'F',station:'Bad liters',occurred_at:at,liters:null,amount_azn:1},
      {id:'G',station:'Empty amount',occurred_at:at,liters:1,amount_azn:null},
    ],
    cards:[{suffix:'0003',card_id:'333',limits:[{period:'weekLimit',fuel_type:'Dizel',unit:'л',limit_value:50,spent:3,remaining:47}]},
      {suffix:'0005',card_id:'555'}],
    synced_at:at,account_balance_azn:'23.5'
  }
  emit(snapshot);screens()
  assert.equal(revisions,1)
  assert.equal(state.ok.length,7)
  assert.equal(state.gN().length,4)
  assert.equal(state.RG,4)
  assert.equal(state.gnf().a,'TEST-01')
  assert.equal(state.ok[0].dewallaModel,'sprinter')
  assert.equal(state.ok[0].c,'Mercedes-Benz Sprinter')
  assert.equal(state.ok[1].dewallaModel,'transit')
  assert.equal(state.ok[1].c,'Ford Transit')
  assert.equal(state.ok[2].dewallaModel,'')
  assert.equal(state.ok[2].c,'Other')
  assert.equal(state.ok[3].dewallaModel,'')
  assert.equal(state.ok[3].c,'Автомобиль')
  assert.equal(state.gnf().as.a,32)
  assert.equal(state.gnf().as.b,10)
  assert.equal(state.gnf().f,B.fU)
  assert.equal(state.ok[1].f,B.pG)
  assert.equal(state.ok[2].f,B.akv)
  assert.equal(state.ok[3].f,B.KH)
  assert.equal(state.ok[4].as,null)
  assert.equal(state.ok[5].as,null)
  assert.equal(state.ok[6].f,B.akv)
  assert.equal(A.JJ(state,state.ok[0],null).length,0)
  assert.equal(A.z0(state,state.ok[0]),null)
  assert.equal(A.aB6(state).gri(),20.30)
  assert.equal(state.gG3().length,2)
  assert.equal(state.Pc('0003',state.gN()),'0003|333')
  assert.equal(state.Pc('0005',state.gN()),'0005|555')
  assert.equal(state.Qp('0003|333').h(0,'suffix'),'0003')
  assert.equal(state.a4k('0003|333').length,1)
  assert.equal(state.xr.h(0,'account_balance_azn'),23.5)
  for(const [id,plate] of Object.entries({A:'TEST-01',B:'TEST-02',C:null,D:'TEST-05'})) {
    const tx=state.gN().find(row=>row.r===id);
    assert.ok(tx)
    assert.equal(state.fD(tx)?.a||null,plate);
  }
  const gps=dewallaLive.gps()
  assert.equal(gps.h(0,'vehicles').length,6)
  assert.equal(gps.h(0,'vehicles')[0].h(0,'lat'),32)
  assert.equal(gps.h(0,'vehicles')[0].h(0,'state'),4)
  // Check that two stale GPS fixes cannot create mileage or demonstration
  // refuels. Capture the actual Flutter widgets, without a network or a GPU.
  const markers=[],maps=[],labels=[],cards=[],shortcuts=[];
  function capture(id,dest){
    A[id]=new Proxy(A[id],{construct(C,args){
      const widget=Reflect.construct(C,args);
      dest.push(widget);
      return widget;
    }})
  }
  for(const name of ['ayC','ayD','aI6'])capture(name,shortcuts);
  capture('Jt',markers);
  capture('Lw',maps);
  capture('LO',cards);
  const oldText=A.N;
  A.N=(value,...args)=>{labels.push(String(value));return oldText(value,...args)};
  screens();
  const first=state.ok[0], second=state.ok[1];
  const monitorCalls=[];
  window.fleetMonitor={open(kind,id){monitorCalls.push([kind,id])}};
  A.bg9(state,state.ok[2]);
  for(const Type of [A.ayC,A.ayD,A.aI6]){
    const action=shortcuts.find(item=>item instanceof Type);
    assert.ok(action,Type.name);
    action.$0();
  }
  assert.deepEqual(monitorCalls,[['gps','123'],['gps','345'],['gps','123']]);
  state.ax=second.a;
  const before=shortcuts.length;
  A.bgX(state);
  shortcuts.slice(before).find(item=>item instanceof A.aI6).$0();
  assert.deepEqual(monitorCalls.at(-1),['gps','234']);
  assert.equal(state.ax,second.a);
  delete window.fleetMonitor;
  let fallback=null;
  new A.ayD({fG(tab){fallback=tab}}).$0();
  assert.equal(fallback,1);
  state.ax=null;
  const pin=dewallaLive.marker(maps.at(-1),state.c,new A.cz(37,13));
  assert.equal(pin.c.c.c.e.b,second);
  assert.equal(pin.c.c.c.e.d,false);
  assert.equal(pin.c.c.c.e.y,null);
  assert.equal(pin.d,52);
  assert.equal(pin.e,32);
  assert.equal(dewallaLive.marker({dewallaCar:state.ok[2]},state.c,new A.cz(0,0)),null);
  const markerCalls=[];
  const oldMarker=dewallaLive.marker;
  dewallaLive.marker=(widget,...args)=>{markerCalls.push(widget.dewallaCar);return oldMarker(widget,...args)};
  const mini=markers.at(-1);
  new A.aIA(mini,false,B.t3,state.c).$3(null,1,null);
  assert.equal(markerCalls.at(-1),first);
  for(const list of [markers,maps,labels,cards,shortcuts])list.length=0;
  const stale={gps_status:'ok',fuel_status:'error',vehicles:[1,2].map(n=>({
    id:n,plate_number:'TEST-'+n,position:{latitude:31+n,longitude:10,speed_kmh:55,recorded_at:old,is_fresh:false}
  }))};
  emit(stale);
  screens();
  assert.equal(state.ok.length,2);
  assert.equal(state.gN().length,0);
  assert.equal(state.gG3().length,0);
  assert.equal(state.p4,null);
  assert.equal(state.ok.filter(car=>car.f===B.fU).length,0);
  assert.ok(state.ok.every(car=>car.f===B.pG && !A.JJ(state,car,null).length));
  assert.ok(markers.length && markers.every(w=>w.c.length===1 && w.d==='stale'));
  assert.ok(maps.length && maps.every(w=>w.c.length===0 && w.d===null && w.e.a===32));
  assert.ok(cards.length && cards.every(w=>w.c==='' && w.e.length===0));
  const emptyCard=cards[0].ae();
  emptyCard.a=cards[0];emptyCard.c=state.c;
  assert.ok(emptyCard.age(B.t3,false));
  assert.ok(emptyCard.aq_(B.t3,false));
  assert.ok(labels.includes("Карта не привязана"));
  assert.ok(!labels.some(v=>/[0-9].*₼|Демо|DEMO|[0-9].* км$/.test(v)));
  const fixes=[1,2,3,4].map(n=>({latitude:33+n/100,longitude:9+n/100,recorded_at:new Date(Date.now()-(5-n)*60000).toISOString()}));
  fixes.unshift({latitude:37,longitude:11,recorded_at:old});
  snapshot.vehicles[0].track=fixes;
  snapshot.vehicles[1].track=[fixes[1],fixes[1],fixes[1]];
  emit(snapshot);
  screens();
  assert.equal(dewallaLive.track(state,state.ok[0]).f.length,4);
  assert.equal(dewallaLive.track(state,state.ok[1]),null);
  assert.equal(markers.at(-1).c.length,4);
  assert.equal(maps.at(-1).d.f.length,4);
  assert.equal(maps.at(-1).c[0],maps.at(-1).d);
  const route=maps.at(-1);
  assert.equal(route.dewallaCar, state.ok[0]);
  new A.aPM({a:route,c:state.c,a0M:A.Lx.prototype.a0M},true,route.d,route.c,B.t3).$2(null,null);
  assert.equal(markerCalls.at(-1),state.ok[0]);
  const station={a:'station/test',r:{}};
  const receiptMap=dewallaLive.map(state,state.ok[0],route.c,station,false,null,null);
  assert.equal(receiptMap.dewallaCar,undefined);
  assert.equal(receiptMap.d,station);
  dewallaLive.marker=oldMarker;
  assert.equal(A.JJ(state,state.ok[0],null).length,0);
  assert.equal(A.z0(state,state.ok[0]),null);
  // Daily totals, real zeroes, missing days and a list of independent trips.
  const day=86400000,offset=14400000;
  const today=Math.floor((Date.now()+offset)/day)*day;
  const dayDate=d=>new Date(today-d*day).toISOString().slice(0,10);
  const moment=(n,h)=>new Date(today-offset-n*day+h*3600000).toISOString();
  const report=snapshot.vehicles[0];
  report.coverage_from=moment(29,0);
  report.coverage_to=new Date().toISOString();
  report.days=Array.from({length:30},(_,i)=>({date:dayDate(i),distance_km:i?12.5:0,engine_seconds:3600,idle_seconds:60}));
  report.trips=[
    {id:'older',started_at:moment(15,9),ended_at:moment(15,10),distance_km:13,moving_seconds:1300},
    {id:'recent',started_at:moment(1,13),ended_at:moment(1,13.2),distance_km:6.25,moving_seconds:410},
    {id:'missing',started_at:moment(2,5),ended_at:moment(2,6),distance_km:null,moving_seconds:null},
    {id:'recent',started_at:moment(1,13),ended_at:moment(1,13.2),distance_km:6.25,moving_seconds:410},
    {id:'invalid',started_at:moment(1,13),ended_at:moment(1,12),distance_km:21},
    {id:'outside',started_at:moment(31,13),ended_at:moment(31,14),distance_km:48}
  ];
  labels.length=0;
  emit(snapshot);
  assert.equal(state.k3,B.a8j);
  assert.equal(A.z0(state,state.ok[0]),362.5);
  new A.aEP(state,B.F7,null).$0();
  emit(snapshot);
  assert.equal(state.k3,B.F7);
  screens();
  const activeCar=state.ok[0];
  assert.equal(A.z0(state,activeCar),75);
  assert.equal(A.z0(state,state.ok[1]),null);
  assert.equal(state.p1.length,0);
  assert.equal(activeCar.d,'—');
  assert.equal(A.b2d(state,activeCar,state.gN().filter(tx=>state.fD(tx)===activeCar)),false);
  assert.equal(dewallaLive.summary(state,activeCar).engine,7*3600);
  assert.equal(dewallaLive.summary(state,activeCar).idle,7*60);
  assert.ok(labels.includes("75,0 км"));
  const events=A.JJ(state,activeCar,null);
  assert.equal(events.length,2);
  assert.equal(events[0].e,6.25);
  assert.equal(events[1].e,null);
  assert.equal(events[0].w,410);
  assert.equal(events[0].f.length,0);
  const count=maps.length;
  for (const [i,event] of events.entries()) {
    state.ay=event.a;
    assert.ok(new A.aJQ(events,state,new A.aJR(state),event).$2(state.c,i));
    assert.ok(A.bgX(state));
    assert.equal(maps.length,count); // Never show a current fix for a past journey.
    assert.ok(labels.includes("В отчёте нет координат этой поездки."));
  }
  state.ay=null;
  state.k3=B.a8j;
  assert.equal(A.z0(state,activeCar),362.5);
  assert.equal(A.JJ(state,activeCar,null).length,3);
  assert.equal(dewallaLive.summary(state,activeCar).expected,30);
  state.k3=B.a8k;
  assert.equal(A.z0(state,activeCar),null);
  assert.equal(dewallaLive.summary(state,activeCar).count,30);
  state.k3=B.F8;
  assert.equal(A.z0(state,activeCar),null);
  const asOf=A.aT9(moment(1,12));
  state.k3=B.kW;
  state.k4=new A.r2(asOf,asOf,t.hU);
  assert.equal(A.z0(state,activeCar),12.5);
  assert.equal(A.JJ(state,activeCar,null).length,1);
  state.k4=new A.r2(state.x2,state.x2,t.hU);
  assert.equal(A.z0(state,activeCar),0);
  const dateChoice=state.k4;
  emit(snapshot);
  assert.equal(state.k4,dateChoice);
  assert.equal(state.k3,B.kW);
  assert.equal(A.z0(state,state.ok[0]),0);
  state.k4=null;
  state.x2=asOf;
  assert.equal(A.z0(state,activeCar),null);
  state.k3=B.F7;
  report.days[3].distance_km=null;
  emit(snapshot);
  assert.equal(A.z0(state,state.ok[0]),null);
  assert.equal(dewallaLive.summary(state,state.ok[0]).count,6);
  report.days[3].distance_km=12.5;
  report.coverage_from=moment(6,14);
  emit(snapshot);
  assert.equal(A.z0(state,state.ok[0]),null);
  assert.equal(dewallaLive.summary(state,state.ok[0]).count,6);
  const modal=A.uI.prototype.ae()
  modal.c=state.c;
  modal.au();
  assert.equal(modal.w,false);
  assert.equal(modal.d.length,6);
  assert.ok(modal.J(modal.c));
  assert.equal(markers.at(-1).dewallaCar,state.ok[0]);
  assert.equal(typeof modal.aP,'function')
  modal.l()
  state.axg([],null);
  assert.equal(state.ok.length,7)
  emit({gps_status:'error',fuel_status:'error'});screens();
  assert.equal(state.gN().length,0)
  assert.equal(state.ok.length,0)
  assert.equal(state.gnf(),null)
  assert.equal(state.gG3().length,0)
  assert.equal(state.xr.h(0,'account_balance_azn'),null)
  assert.equal(A.aB6(state).gri(),0)
  new A.aEI(state,A.dm(state.k3,state.k4,state.x2)).$0();
  emit({gps_status:'empty',fuel_status:'empty',vehicles:[],refuels:[]});
  assert.equal(state.p4.length,0);
  assert.equal(state.R8.length,0);
  emit(null);
  assert.equal(state.p4,null);
  dewallaLive.unwatch(state);
  emit(snapshot);
  assert.equal(state.ok.length,0)
  console.log(mode,'state, six screens, GPS, track, daily totals, trips, cards, errors and teardown passed');
}
`,ctx)
}
