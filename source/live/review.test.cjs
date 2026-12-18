'use strict';
const fs=require('node:fs');
const vm=require('node:vm');
const test=require('node:test');
const assert=require('node:assert/strict');

const epoch=Date.parse('2026-09-11T13:59:00Z'); // 17:59 Baku
const at=seconds=>new Date(epoch+seconds*1000).toISOString();
const lat=40.35,lon=49.85;
const fix=(sec,fields={})=>({latitude:lat,longitude:lon,speed_kmh:0,recorded_at:at(sec),...fields});
const stopped=(sec,ignition=true)=>fix(sec,{ignition});
const car={id:'7101',plate_number:'20-AB-203'};
const rules={speedKmh:90,idleMin:15,stopMin:45,lowVolts:11.8,workStart:'09:00',workEnd:'18:00',
  idleLph:1.2,priceAzn:1.1,refuelM:300};
const station={id:'s',name:'Station',station:'АЗС 10',kind:'station',latitude:lat,longitude:lon,radiusM:100};
const sale=(sec,extra={})=>({vehicle_plate:'20-AB-203',station:'АЗС 10',id:'tx'+sec,
  occurred_at:at(sec),liters:27.2727,amount_azn:30,...extra});
function load(withClassifier=true){
  const sandbox={window:{},Date:class extends Date{static now(){return epoch+3600_000;}}};
  vm.createContext(sandbox);
  for(const name of withClassifier?['analysis','review']:['review']){
    const code=fs.readFileSync(require.resolve('./'+name+'.js'),'utf8');
    vm.runInContext(code,sandbox,{filename:name+'.js',timeout:1000});
  }
  return (track,opts={})=>structuredClone(sandbox.window.fleetReview.analyze({track,car,rules,...opts}));
}
const check=load();
const kinds=result=>result.alerts.map(x=>x.kind);

test('empty data and absent ignition never imply a zero-cost journey',()=>{
  const empty={visits:[],alerts:[],refills:[],ignitions:[],idleSec:null,idleLiters:null,idleAmount:null};
  assert.deepEqual(check([]),empty);
  assert.deepEqual(check(null),empty);
  assert.deepEqual(check([fix(0),fix(300),fix(600),fix(900)]),empty);
  assert.deepEqual(check([fix(0,{ignition:'true'}),fix(100,{ignition:1})]),empty);
  assert.deepEqual(check([null,fix(0,{latitude:91}),fix(0,{recorded_at:'bad'}),fix(0,{longitude:NaN})]),empty);
});

test('confirmed idle, confirmed parking and explicit changes use observed intervals only',()=>{
  const track=[stopped(0),stopped(300),stopped(600),stopped(900),stopped(950,false),stopped(1250,false),
    stopped(1550,false),stopped(1850,false),stopped(2150,false),stopped(2450,false),stopped(2750,false),
    stopped(3050,false),stopped(3350,false),stopped(3650,false),stopped(3700)];
  const result=check(track);
  assert.equal(result.idleSec,900);
  assert.equal(result.idleLiters,0.3);
  assert.equal(result.idleAmount,0.33);
  assert.deepEqual(result.alerts.map(a=>[a.kind,a.index,a.durationSec]),[['idle',0,900],['stop',4,2700]]);
  assert.deepEqual(result.ignitions.map(a=>[a.kind,a.index,a.ignition]),[['ignition',4,false],['ignition',14,true]]);
  assert.equal(check([stopped(0,false),stopped(60,false)]).idleSec,0);
  assert.equal(check([stopped(0),fix(10),stopped(20,false)]).ignitions.length,0);
  assert.equal(check([stopped(0),stopped(1,false)]).idleSec,null);
});

test('missing thresholds disable alerts and either missing valuation unit suppresses both cost estimates',()=>{
  const track=[stopped(0),stopped(300),stopped(600),stopped(900)];
  for(const cfg of [{},{...rules,idleMin:'',idleLph:null},{...rules,idleMin:null,priceAzn:''},
    {...rules,idleMin:0,priceAzn:'-1'},{...rules,idleMin:100,priceAzn:'0x10'}]){
    const result=check(track,{rules:cfg});
    assert.equal(result.idleSec,900);
    assert.deepEqual(result.alerts,[]);
    assert.equal(result.idleAmount,null);
    assert.equal(result.idleLiters,null);
  }
  assert.equal(check(track,{rules:{idleLph:'1,2',priceAzn:'1,1'}}).idleAmount,0.33);
  assert.deepEqual(kinds(check([fix(0,{speed_kmh:200,voltage_mv:10000})],{rules:{speedKmh:'',lowVolts:null}})),[]);
});

test('5 minutes is a supported interval, any greater gap breaks idle, visits, ignition and after-hours segments',()=>{
  const result=check([stopped(0),stopped(300),stopped(600.001,false),stopped(900,false)],{zones:[station]});
  assert.equal(result.idleSec,300);
  assert.deepEqual(result.ignitions,[]);
  assert.deepEqual(kinds(result),['gap']);
  assert.equal(result.alerts[0].durationSec,300.001);
  assert.deepEqual(result.visits.map(v=>[v.index,v.durationSec]),[[0,300],[2,299.999]]);
  const jump=check([stopped(0),{...stopped(1),latitude:lat+1}]);
  assert.equal(jump.idleSec,null);
  assert.deepEqual(jump.alerts,[]);
  assert.deepEqual(kinds(check([fix(0,{speed_kmh:44}),fix(400,{speed_kmh:44})])),['gap']);
});

test('visits preserve point indices across reentry, single samples and unknown fixes',()=>{
  const track=[fix(0),fix(50),fix(80,{latitude:lat+0.005}),fix(110),null,fix(200)];
  const copy=structuredClone(track);
  const visits=check(track,{zones:[station,{...station,id:'ignore',radiusM:''}]}).visits;
  assert.deepEqual(visits.map(v=>[v.zoneId,v.index,v.durationSec]),[['s',0,50],['s',3,null],['s',5,null]]);
  assert.deepEqual(track,copy);
  const anti=check([fix(0,{latitude:0,longitude:179.9999})],{zones:[{...station,latitude:0,longitude:-179.9999}]});
  assert.equal(anti.visits.length,1);
});

test('speed and voltage thresholds are strict and consecutive readings form one incident each',()=>{
  const values=[[90,11800],[93,11700],[110,11400],[92,11900],[null,null],[95,null],[290,-1]];
  const result=check(values.map(([speed_kmh,voltage_mv],i)=>fix(5*i,{speed_kmh,voltage_mv})));
  assert.deepEqual(result.alerts.map(a=>[a.kind,a.index,a.durationSec]),[
    ['speed',1,10],['voltage',1,5],['speed',5,0]
  ]);
  assert.match(result.alerts[0].detail,/110/);
  assert.match(result.alerts[1].detail,/11,4/);
  assert.deepEqual(kinds(check([fix(1,{voltage_mv:0})])),['voltage']);
});

test('schedule cutoff clips moving time in Baku including overnight shifts and disabled rules',()=>{
  const track=[0,60,180,240].map(sec=>fix(sec,{speed_kmh:50,latitude:lat+sec/100000}));
  const tasks=cfg=>check(track,{rules:cfg}).alerts;
  assert.deepEqual(tasks(rules).map(a=>[a.kind,a.at,a.durationSec]),[['afterHours',at(60),180]]);
  assert.deepEqual(tasks({workStart:'18:00',workEnd:'06:00'}).map(a=>[a.at,a.durationSec]),[[at(0),60]]);
  assert.deepEqual(tasks({workStart:'18:00',workEnd:'18:00'}),[]);
  assert.deepEqual(tasks({workStart:'09:00',workEnd:''}),[]);
  const night=[0,120].map(sec=>fix(6*3600+sec,{speed_kmh:20}));
  assert.equal(check(night,{rules:{workStart:'18:00',workEnd:'06:00'}}).alerts.length,0);
  assert.equal(check(night).alerts[0].durationSec,120);
});

test('a stale warning belongs only to the same current fix, never to an unrelated historical track',()=>{
  const current=fix(2999);
  assert.deepEqual(kinds(check([current],{car:{...car,position:current}})),['stale']);
  assert.deepEqual(kinds(check([fix(3000)],{car:{...car,position:fix(3000)}})),[]);
  for(const other of [null,fix(3000),fix(2999,{longitude:lon+1}),fix(4000)]){
    assert.deepEqual(kinds(check([current],{car:{...car,position:other}})),[]);
  }
});

test('refuel identity requires matching vehicle ID or exact plate and never uses a suffix or a proximity guess',()=>{
  const refuels=[
    sale(0,{vehicle_id:7101,vehicle_plate:null}),sale(1,{vehicle_plate:'20ab203'}),
    sale(2,{vehicle_plate:'20-AB-204'}),sale(3,{vehicle_id:123}),
    sale(4,{vehicle_id:7101,vehicle_plate:'20-AB-204'}),sale(5,{vehicle_plate:null,card_suffix:'1234'}),
    sale(6,{vehicle_plate:'20-AB-2039'}),sale(7,{occurred_at:'malformed'}),sale(1)
  ];
  const result=check([fix(0)],{zones:[station],refuels});
  assert.deepEqual(result.refills.map(r=>[r.at,r.status]),[[at(0),'near'],[at(1),'near']]);
  assert.equal(result.refills[0].amountAzn,30);
  assert.equal(result.refills[0].liters,27.2727);
  assert.equal(result.refills[0].zoneId,'s');
});

test('exact stations, direct coordinates and nearest timestamps use a closed ±180 second window',()=>{
  const track=[fix(0),fix(60,{latitude:lat+0.01})];
  const refuels=[sale(241),sale(240),sale(-180),sale(58,{latitude:lat+0.01,longitude:lon}),
    sale(23,{station:'АЗС 1'}),sale(30),sale(1,{station:'Station'})];
  const result=check(track,{refuels,zones:[station]});
  assert.deepEqual(result.refills.map(r=>[r.index,r.status]),[
    [0,'near'],[0,'unknown'],[0,'unknown'],[null,'unknown'],[1,'near'],[1,'far'],[null,'unknown']
  ]);
  assert.deepEqual(kinds(result),['refuel']);
  assert.equal(result.alerts[0].at,at(240));
  assert.equal(result.alerts[0].index,1);
  assert.match(result.alerts[0].title,/Проверить/);
  assert.equal(check([fix(0,{latitude:lat+0.0032})],{zones:[station],refuels:[sale(0)]}).refills[0].status,'near');
});

test('unknown evidence is explicit and cannot produce a far alert',()=>{
  const input={zones:[station],refuels:[sale(0)]};
  for(const [track,params] of [
    [[],input],[[fix(0,{satellites:0})],input],[[fix(0,{lbs_corrected:true})],input],
    [[fix(0)],{...input,rules:{refuelM:null}}],[[fix(0)],{...input,zones:[]}],
    [[fix(0)],{...input,zones:[{...station,kind:'warehouse'}]}],
    [[fix(0)],{...input,zones:[station,{...station,id:'b'}]}],
    [[fix(0)],{...input,refuels:[sale(0,{station:'азс 10'})]}],
  ]){
    const result=check(track,params);
    assert.equal(result.refills[0].status,'unknown');
    assert.ok(result.refills[0].detail.length>10);
    assert.deepEqual(result.alerts,[]);
  }
});

test('full track, standalone mode, immutable data, chronological output and required event fields',()=>{
  const source=Object.freeze(Array.from({length:2400},(_,i)=>Object.freeze(stopped(i))));
  for(const analyze of [check,load(false)]){
    const out=analyze(source,{zones:[station],refuels:[sale(100)]});
    assert.equal(out.idleSec,2399);
    assert.equal(out.visits[0].durationSec,2399);
    for(const rows of [out.alerts,out.ignitions,out.visits,out.refills]){
      for(const row of rows){
        assert.ok(row.index===null||source[row.index]);
        for(const field of ['title','kind','detail'])assert.ok(typeof row[field]==='string'&&row[field]);
        assert.equal(new Date(row.at).toISOString(),row.at);
      }
    }
  }
});

test('out-of-order positions cannot double-count a confirmed idle interval',()=>{
  const result=check([stopped(0),stopped(300),stopped(70),stopped(310),stopped(410)]);
  assert.equal(result.idleSec,400);
  const conflict=check([fix(0),fix(0,{latitude:lat+0.01})],{zones:[station],refuels:[sale(0)]});
  assert.equal(conflict.refills[0].status,'unknown');
  assert.equal(conflict.refills[0].index,null);
  assert.deepEqual(conflict.alerts,[]);
});

test('a short inferred speed never creates or joins after-hours or speeding evidence',()=>{
  for(const missing of [null,0]){
    const track=[0,1,2,3,4].map(t=>fix(90+t,{latitude:0,longitude:10+t*5/111195.08,
      course_deg:90,ignition:true,speed_kmh:t===2?missing:18}));
    const original=structuredClone(track);
    const {alerts,idleSec}=check(track,{rules:{...rules,speedKmh:15}});
    assert.deepEqual(alerts.filter(a=>a.kind==='afterHours').map(a=>a.durationSec),[1,1]);
    assert.deepEqual(alerts.filter(a=>a.kind==='speed').map(a=>a.durationSec),[1,1]);
    assert.equal(idleSec,0);
    assert.deepEqual(track,original);
  }
});
