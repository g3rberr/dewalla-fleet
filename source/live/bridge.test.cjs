'use strict';
// Exercise the real compiled Flutter widgets and callback objects as shipped.
const {test}=require('node:test');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict');
const stage=fs.existsSync(path.resolve(__dirname,'../stage/main.dart.js'))?'../stage':'../../dist/client';
const read=f=>fs.readFileSync(path.resolve(__dirname,f),'utf8');
test('Flutter overview, GPS tab, report, toolbar and 3D launch agree about the Baku date and trip',async()=>{
  const script=read(stage+'/main.dart.js').replace('var s=A.aSV\n','globalThis.test={A,B,t,dewallaLive};return;var s=A.aSV\n');
  const ctx=vm.createContext({console,EventTarget,CustomEvent,AbortController,assert,setTimeout,clearTimeout});
  const run=s=>vm.runInContext(s,ctx);
  run('window=self=new EventTarget();window.dewallaSnapshot={};');
  run(read('history.js'));run(read('analysis.js'));run(script);
  run(`
    const {A,B,t,dewallaLive}=test;
    A.m=()=>({ax:{a:B.A},c:{h(){return B.t3}}});
    A.am=()=>({w:{ax:false,a:{a:1440,b:810}}});
    window.matchMedia=()=>({matches:false});
    window.fleetTrip=globalThis.fleetTrip||window.fleetTrip;
    const date='2026-01-13',current='2026-01-15',day=date+'T';
    const pt=(minute,offset)=>({latitude:40.45+offset,longitude:49.9,speed_kmh:24,
      recorded_at:day+'09:0'+minute+':00+04:00'});
    const track=[pt(0,0),pt(1,.001),pt(2,.003),pt(3,.004),pt(4,.005)];
    const live={...pt(1,.75),recorded_at:current+'T19:00:00+04:00'};
    const trip={id:'13-am',started_at:track[1].recorded_at,ended_at:track[3].recorded_at,moving_seconds:120,distance_km:.82};
    const v={id:77,name:'MERCEDES SPRİNTER',plate_number:'TEST-01',position:live,track:[live],trips:[trip],
      days:[{date,distance_km:.82,engine_seconds:170,idle_seconds:50}]};
    window.dewallaSnapshot={vehicles:[v],gps_status:'ok',fuel_status:'error'};
    const calls=[],requests=[],maps=[],thumbs=[],actions=[],texts=[];
    window.fetch=async url=>{
      requests.push(url);
      return {ok:true,json:async()=>({date,vehicle_id:77,track})};
    };
    window.fleetMonitor={open(...args){calls.push(args)}};
    function capture(id,dest){
      A[id]=new Proxy(A[id],{construct(C,args){
        const widget=Reflect.construct(C,args);
        dest.push(widget);return widget;
      }});
    }
    capture('Lw',maps);capture('Jt',thumbs);capture('aI6',actions);
    const raw=A.N;
    A.N=(label,...args)=>{texts.push(String(label));return raw(label,...args)};
    const state=A.C8.prototype.ae();
    state.a={};state.au();state.c={cX(){}};state.f=1;
    const when=A.aT9(day+'11:30:00+04:00');
    state.k3=B.kW;state.k4=new A.r2(when,when,t.hU);
    const car=state.ok[0];state.ax=car.a;
    A.bgX(state);A.bg9(state,car);
    assert.equal(requests.length,1);assert.equal(requests[0],'/api/day?vehicle=77&date='+date);
    assert.equal(maps.length,0);assert.equal(thumbs.length,0);
  `);
  await new Promise(resolve=>setImmediate(resolve));
  run(`
    A.bgX(state);A.bg9(state,car);
    assert.equal(maps.at(-1).e.a,track.at(-1).latitude);
    assert.equal(thumbs.at(-1).c.at(-1).a,track.at(-1).latitude);
    assert.ok(texts.includes('Трек в 3D'));
    actions.at(-1).$0();
    assert.deepEqual(calls.at(-1),['gps','77',{date}]);
    assert.ok(window.dewallaOpenMap());
    assert.deepEqual(calls.at(-1),['gps','77',{date}]);
    const report=A.JJ(state,car,null)[0];
    assert.ok(report.dewallaReport);
    new A.aJR(state).$1(report);
    assert.equal(state.ay,report.a);
    assert.equal(calls.at(-1)[2].date,date);
    assert.equal(Date.parse(calls.at(-1)[2].trip.ended_at),Date.parse(trip.ended_at));
    A.bgX(state);
    assert.equal(maps.at(-1).e.a,track[3].latitude);
    assert.equal(maps.at(-1).c[0].f.length,3);
    actions.at(-1).$0();assert.equal(calls.at(-1)[2].trip.distance_km,.82);
    assert.equal(requests.length,1);
    window.dewallaGpsSelected('2026-01-12','77',null);
    assert.deepEqual(dewallaLive.context(state,car),{date:'2026-01-12'});
    assert.equal(state.ay,null);
    window.dewallaGpsSelected(date,'77',window.fleetHistory.trip(date,trip));
    assert.equal(state.ay,report.a);
    window.dewallaGpsSelected('','77',null);
    assert.equal(state.k4,null);assert.equal(state.ay,null);
    A.bgX(state);
    actions.at(-1).$0();
    assert.deepEqual(calls.at(-1),['gps','77',null]);
    assert.equal(maps.at(-1).e.a,live.latitude);
  `);
});
