'use strict';
const fs=require('node:fs');
const vm=require('node:vm');
const assert=require('node:assert/strict');

const source=fs.readFileSync(require.resolve('./analysis.js'),'utf8');
const sandbox={window:{}};
vm.runInNewContext(source,sandbox,{filename:'analysis.js',timeout:1000});
const {analyze,csv}=sandbox.window.fleetTrip;
const start=Date.parse('2026-12-31T19:58:00Z');
const fix=(sec,lon,speed,extra={})=>({
  latitude:0,longitude:10+lon,speed_kmh:speed,
  course_deg:90,recorded_at:new Date(start+sec*1000).toISOString(),...extra
});
const check=track=>structuredClone(analyze(track));
const near=(x,y,tolerance=0.00001)=>assert.ok(Math.abs(x-y)<=tolerance,x+' != '+y);

const none={distanceKm:null,maxSpeed:null,movingSec:null,stoppedSec:null,unknownSec:null,parts:[]};
assert.deepEqual(check([]),none);
assert.deepEqual(check(null),none);
assert.deepEqual(check([fix(0,0,null)]),none);
assert.deepEqual(check([fix(0,0,0)]),{...none,maxSpeed:0});
assert.deepEqual(check([null,null]).parts,[{kind:'gap',from:0,to:1,durationSec:null,distanceKm:null,maxSpeed:null}]);

const sample=[
  fix(0,0,0),fix(20,0.0001,1),fix(60,-0.00002,0), // parked fixes drift
  fix(80,0.002,35),fix(100,0.004,40),fix(120,0.005,0),
  fix(180,0.005,0),fix(500,0.006,0), // time gap
  fix(501,1,25),fix(502,0.006,27), // jump out and back
  fix(532,0.007,22)
];
const original=structuredClone(sample);
const result=check(sample);
assert.deepEqual(sample,original);
assert.equal(result.maxSpeed,40);
assert.equal(result.movingSec,90);
assert.equal(result.stoppedSec,120);
assert.equal(result.unknownSec,322);
near(result.distanceKm,0.00602*111.19508);
assert.deepEqual(result.parts.map(p=>[p.kind,p.from,p.to,p.durationSec,p.maxSpeed]),[
  ['stop',0,2,60,1],['move',2,5,60,40],['stop',5,6,60,0],['gap',6,9,322,27],['move',9,10,30,27]
]);
assert.equal(result.parts[0].distanceKm,0);
assert.equal(result.parts[3].distanceKm,null);
assert.equal(result.parts.reduce((n,p)=>n+p.durationSec,0),532);
assert.equal(result.movingSec+result.stoppedSec+result.unknownSec,532);
console.log('PASS movement, drift, stop, gaps, spikes, original shared endpoints and duration accounting');

const poor=check([fix(0,0,null),fix(300,0,null)]);
assert.equal(poor.maxSpeed,null);
assert.equal(poor.distanceKm,null);
assert.equal(poor.movingSec,null);
assert.equal(poor.stoppedSec,null);
assert.equal(poor.unknownSec,300);
assert.equal(poor.parts[0].kind,'gap');
const stationary=check([fix(0,0,0),fix(300,0.0001,0)]);
assert.equal(stationary.maxSpeed,0);
assert.equal(stationary.movingSec,0);
assert.equal(stationary.stoppedSec,300);
assert.equal(stationary.distanceKm,0);
assert.equal(stationary.unknownSec,0);
const missing=check([fix(0,0,null),fix(30,0.001,null)]);
near(missing.distanceKm,0.111195);
assert.equal(missing.maxSpeed,null);
assert.equal(missing.movingSec,30);
assert.equal(check([fix(0,0,0),fix(0,0,0)]).unknownSec,null);
assert.equal(check([fix(0,0,0),fix(300.001,0,0)]).unknownSec,300.001);
assert.equal(check([fix(0,0,0),fix(30,0.002,0)]).unknownSec,30);
assert.equal(check([fix(1,0,0),fix(0,0,0)]).parts[0].kind,'gap');
assert.equal(check([fix(0,0,20),fix(7,0.001,10,{latitude:91}),fix(30,0.002,10)]).unknownSec,30);
const across=check([fix(0,0,20,{longitude:179.999}),fix(45,0,20,{longitude:-179.999})]);
near(across.distanceKm,0.22239);
console.log('PASS zero vs missing speeds, 5-minute boundary, malformed fixes, antimeridian and no fake mileage');

const rows=csv([
  fix(0,0.1234567,0,{course_deg:0,ignition:true,voltage_mv:13440,altitude_m:-22.75,satellites:10}),
  fix(120,-0.5,null,{latitude:-1.125,course_deg:null,ignition:false,voltage_mv:0,altitude_m:0,satellites:0}),
  fix(180,0,12.25,{recorded_at:'2027-01-01T00:01:00+04:00',course_deg:360}),
  fix(250,0,'=1+1',{course_deg:'@SUM(A1:A5)',ignition:'=3',voltage_mv:'-1;=0',altitude_m:'+1',satellites:'@A'}),
  fix(300,0,-1,{course_deg:361,ignition:1,voltage_mv:-1,altitude_m:Infinity,satellites:3.5}),
  fix(400,0,47,{latitude:'-3;=1+1'}),
  fix(500,0,1,{longitude:'1\r\n=BAD'}),
  fix(600,0,55,{recorded_at:'=NOW()'}),
  fix(700,0,66,{recorded_at:'2026-02-29T01:00:00Z'}),
  fix(800,0,77,{recorded_at:'2026-10-10T01:00:00'}),
  fix(900,0,88,{longitude:Infinity}),
  fix(1000,0,99,{longitude:0})
]);
assert.equal(rows.charCodeAt(0),0xFEFF);
assert.ok(!/[=@]/.test(rows));
assert.deepEqual(rows.split('\r\n').slice(1),[
  '2026-12-31 23:58:00;0;10,1234567;0;0;1;13440;-22,75;10',
  '2027-01-01 00:00:00;-1,125;9,5;;;0;0;0;0',
  '2027-01-01 00:01:00;0;10;12,25;0;;;;',
  '2027-01-01 00:02:10;0;10;;;;;;',
  '2027-01-01 00:03:00;0;10;;;;;;',
  ''
]);
for(const line of rows.trim().split('\r\n'))assert.equal(line.split(';').length,9);
assert.match(csv([fix(0,0,10,{latitude:0.0000001})]),/;0,0000001;10;10;90/);
const full=Array.from({length:2400},(_,i)=>fix(36*i,i*0.0001,10,{
  ignition:i%2===0,voltage_mv:12000+i,altitude_m:-7,satellites:8
}));
const day=check(full);
assert.equal(day.parts.length,1);
assert.equal(day.parts[0].to,2399);
assert.equal(day.movingSec,2399*36);
const dayRows=csv(full).split('\r\n');
assert.equal(dayRows.length,2402);
for(let i=0;i<2400;i++){
  assert.ok(dayRows[i+1].endsWith(';' + (i%2===0?1:0) + ';' + (12000+i) + ';-7;8'));
}
assert.deepEqual(check([...full,full[0]]),none);
assert.equal(csv([...full,full[0]]).split('\r\n').length,2403);
console.log('PASS BOM, Baku rollover and offset, decimal comma, missing fields, injection rejection, all 2400 fixes and sensors');

// About 18 km/h eastward along the equator. A sensor value is distinct
// from a GPS location and the source arrays must remain identical.
const drive=(t,speed=18,extra={})=>fix(t,t*5/111195.08,speed,{ignition:true,satellites:11,...extra});
const smooth=[drive(0),drive(1),drive(3,null),drive(6,null),drive(9,22),drive(10,22)];
const untouched=structuredClone(smooth);
const guessed=check(smooth);
assert.deepEqual(smooth,untouched);
assert.equal(guessed.estimatedSec,8);
assert.equal(guessed.estimates[2],19);
assert.equal(guessed.estimates[3],20.5);
assert.equal(guessed.maxSpeed,22);
assert.equal(guessed.parts.length,1);
assert.equal(guessed.parts[0].estimatedSec,8);
assert.equal(guessed.movingSec,10);
assert.equal(guessed.unknownSec,0);
near(guessed.distanceKm,.05);
assert.equal(csv(smooth),csv(untouched));
assert.equal(csv(smooth).split('\r\n')[3].split(';')[3],'');
const literal=analyze(smooth,{estimate:false});
assert.equal(literal.estimates,undefined);
assert.equal(literal.movingSec,2);
assert.equal(literal.unknownSec,8);
assert.equal(literal.hiddenSec,8);
const slowGap=check([drive(0),drive(1),drive(4,null),drive(7,null),drive(9.001)]);
assert.equal(slowGap.estimatedSec,undefined);
assert.equal(slowGap.unknownSec,8.001);
assert.equal(slowGap.hiddenSec,undefined);
const drop=[drive(0),drive(1),drive(2,0),drive(3),drive(4)];
const beforeDrop=structuredClone(drop);
const continued=check(drop);
assert.deepEqual(drop,beforeDrop);
assert.equal(continued.estimates[2],18);
assert.equal(continued.estimatedSec,2);
assert.equal(continued.parts.length,1);
assert.equal(continued.movingSec,4);
near(continued.distanceKm,.020);
assert.equal(csv(drop).split('\r\n')[3].split(';')[3],'0');
assert.equal(analyze(drop,{estimate:false}).unknownSec,2);
const withChange=(i,patch)=>drop.map((row,j)=>j===i?{...row,...patch}:row);
for(const track of [
  drop.slice(1),drop.slice(0,-1),withChange(0,{speed_kmh:0}),withChange(4,{speed_kmh:0}),
  withChange(2,{ignition:false}),withChange(2,{state:3}),withChange(2,{satellites:0}),
  withChange(2,{lbs_corrected:true}),withChange(2,{gap_before:true}),withChange(3,{gap_before:true}),
  withChange(1,{course_deg:355}),withChange(2,{latitude:.00004}),withChange(2,{longitude:drop[1].longitude}),
  withChange(3,{speed_kmh:76}),withChange(3,{speed_kmh:0}),
  [drive(0),drive(1),drive(5,0),drive(9.001),drive(10)],
  [drive(0,0),drive(1),drive(2,null),drive(3)],
  [drive(0),drive(1),drive(2,null),drive(3,0)],
  [drive(0),drive(1),drive(2,null,{gap_before:true}),drive(3)],
  [drive(0),drive(1),drive(2,null,{longitude:55}),drive(3)],
  [drive(0),drive(1),drive(2,null,{latitude:NaN}),drive(3)],
  [drive(0),drive(1),drive(2,450),drive(3)],
  [drive(0),drive(1),drive(2,null)],
  [drive(0),drive(1),drive(2,null,{recorded_at:drive(1).recorded_at}),drive(3)],
  [drive(0),drive(1),drive(2,null,{ignition:false}),drive(3)],
  [drive(0),drive(1),drive(2,null,{satellites:0}),drive(3)]
])assert.equal(check(track).estimates,undefined);
for(const transition of [[drive(0),drive(1,0)],[drive(0,0),drive(1)]]){
  const t=check(transition);
  assert.equal(t.parts[0].shortGap,true);
  assert.equal(t.hiddenSec,1);
  assert.equal(t.unknownSec,1);
  assert.equal(t.movingSec,null);
  assert.equal(t.stoppedSec,null);
}
for(const track of [
  [drive(0),drive(1,0,{gap_before:true})],[drive(0),drive(1,0,{longitude:50})],
  [drive(0),drive(1,0,{latitude:92})],[drive(0),drive(1,0,{recorded_at:drive(0).recorded_at})]
]){
  const t=check(track);
  assert.equal(t.parts[0].kind,'gap');
  assert.equal(t.parts[0].shortGap,undefined);
  assert.equal(t.estimatedSec,undefined);
  assert.equal(t.hiddenSec,t.unknownSec===1?1:undefined);
  assert.equal(t.parts[0].omitFromLog,t.unknownSec===1?true:undefined);
}
console.log('PASS 8-second speed brackets, isolated zero, hard gaps, departures, stops and raw CSV');

const frozen=[drive(0,70),drive(1,70),drive(5,null,{longitude:drive(1).longitude+.000005}),
  drive(9,70,{longitude:drive(1).longitude+.00001})];
assert.equal(check(frozen).estimates,undefined);
assert.equal(check(frozen).hiddenSec,8);
const jumpAt=(t)=>check([drive(0),drive(t,18,{longitude:50})]);
assert.equal(jumpAt(8).parts[0].kind,'gap');
assert.equal(jumpAt(8).parts[0].omitFromLog,true);
assert.equal(jumpAt(8).parts[0].shortGap,undefined);
assert.equal(jumpAt(8).distanceKm,null);
assert.equal(jumpAt(8).unknownSec,8);
assert.equal(jumpAt(8.001).parts[0].omitFromLog,undefined);
console.log('PASS short GPS jumps stay gaps and larger gaps remain in the journal');
