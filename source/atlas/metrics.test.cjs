'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {grade,split}=require('./metrics.js');
const date='2026-03-04';
const time=(hh,day=date)=>day+'T'+hh+':00+04:00';
const shift=(start='08:00',end='16:00',vehicleId='1')=>({vehicleId,start:{at:time(start)},end:{at:time(end)}});
const leg=(start,end,distance_km)=>({started_at:time(start),ended_at:time(end),distance_km});
const day={date,distance_km:125,engine_seconds:3600,idle_seconds:240};
const blank={km:null,engine:null,idle:null};
test('grade uses GPS denominator, exact inclusive thresholds, signed km and a separate estimate flag',()=>{
  for(const [a,b,level] of [[103,100,'normal'],[103.001,100,'attention'],[95,100,'attention'],[94.99,100,'high'],
    [93,100,'high'],[92.99,100,'critical'],[1.03,1,'normal'],[0,14,'critical']]){
    const out=grade(a,b,100);
    assert.equal(out.level,level);
    assert.ok(Math.abs(out.delta-a+b)<1e-8);
    assert.ok(Math.abs(out.pct-Math.abs(a-b)/b*100)<1e-8);
  }
  assert.equal(grade(10,8,90).level,'critical');
  assert.match(grade(10,8,99.9).label,/оценка/);
  assert.doesNotMatch(grade(10,8,100).label,/оценка/);
});
test('grade separates missing data and zero GPS from a measurable discrepancy',()=>{
  for(const args of [[10,8,89.9],[10,10,101],[10,10,null],[null,10,100],[8,'7',100],[-1,0,100],[8,0,100]]){
    const out=grade(...args);assert.equal(out.level,'unknown');assert.equal(out.pct,null);
  }
  assert.equal(grade(0,0,100).level,'normal');
  assert.equal(grade(0,0,100).pct,null);
  assert.equal(grade(22,0,100).delta,22);
});
test('a day without shifts stays unassigned and missing fields never become zeros',()=>{
  const parts=split(day,[shift('08:00','16:00','2')],'1');
  assert.deepEqual(parts.total,{km:125,engine:3600,idle:240});
  assert.deepEqual(parts.total,parts.unassigned);assert.deepEqual(parts.inside,blank);assert.deepEqual(parts.outside,blank);
  assert.deepEqual(split({date},[shift()],'1').total,blank);
  const sparse=split({...day,idle_seconds:0},[shift()],'1');
  assert.equal(sparse.inside.idle,0);assert.equal(sparse.inside.engine,null);
  assert.equal(sparse.unassigned.engine,3600);assert.equal(sparse.unassigned.km,125);
});
test('whole intervals only, with duplicate suppression, unassigned crossing and no invented engine time',()=>{
  const a=leg('08:00','08:45',52),b=leg('17:00','18:00',50),cross=leg('07:30','08:10',23);
  const original=JSON.stringify([a,b,cross]);
  const parts=split({...day,trips:[a,b,cross,a]},[shift()],'1');
  assert.deepEqual(parts.inside,{km:52,engine:null,idle:null});
  assert.deepEqual(parts.outside,{km:50,engine:null,idle:null});
  assert.deepEqual(parts.unassigned,{km:23,engine:3600,idle:240});
  assert.equal(JSON.stringify([a,b,cross]),original);
});
test('Baku local midnight, overlapping shift union and current-day coverage cutoff',()=>{
  const overnight={vehicleId:1,start:{at:time('23:30','2026-03-03')},end:{at:time('03:00')}};
  const parts=split({...day,coverage_to:time('06:00')},[overnight,shift('02:00','06:00')],'1');
  assert.deepEqual(parts.inside,parts.total);
  assert.deepEqual(parts.outside,{km:0,engine:0,idle:0});
  const night=split({...day,trips:[{started_at:'2026-03-03T20:00:00Z',ended_at:'2026-03-03T20:30:00Z',distance_km:30},
    leg('04:00','04:50',18),leg('05:00','05:50',32)]},[overnight,shift('05:00','06:00')],1);
  assert.equal(night.inside.km,62);assert.equal(night.outside.km,18);
});
test('positive engine evidence only, no double count across trip and sample data, no bridging gaps',()=>{
  const fix=(stamp,lon,speed,flags={})=>({recorded_at:time(stamp),latitude:40.2,longitude:lon,speed_kmh:speed,ignition:true,...flags});
  const track=[fix('08:00',49.1,50),fix('08:02',49.11,50),fix('08:03',49.12,45),
    fix('08:04',49.13,42,{gap_before:true}),fix('08:05',49.14,40),
    fix('16:05',49.15,0),fix('16:06',49.15,0),fix('16:07',49.15,0,{rpm:800}),fix('16:08',49.15,0,{rpm:800})];
  const parts=split({...day,trips:[leg('08:00','08:03',2)],track},[shift()],'1');
  assert.ok(parts.inside.km>2.8&&parts.inside.km<2.9);
  assert.equal(parts.outside.km,null);assert.equal(parts.estimated,true);
  assert.equal(parts.outside.idle,60);assert.equal(parts.outside.engine,60);
  assert.equal(parts.unassigned.engine,3540);assert.equal(parts.unassigned.idle,180);
});
test('confirmed per-interval counters and conservative treatment of inconsistent totals',()=>{
  const data={...day,intervals:[{...leg('08:00','08:30',90),engine_seconds:1600,idle_seconds:80},
    {...leg('17:00','17:20',79),engine_seconds:990,idle_seconds:81}]};
  const out=split(data,[shift()],'1');
  assert.equal(out.unassigned.km,125);assert.equal(out.inside.km,null);
  assert.equal(out.inside.engine,1600);assert.equal(out.outside.idle,81);
  assert.equal(out.unassigned.engine,1010);assert.equal(out.unassigned.idle,79);
});
test('fallback uses completed same-day shift GPS only when no other matching evidence exists',()=>{
  const s={...shift(),gpsKm:70,gpsCoverage:96};
  const out=split(day,[s],'1');assert.equal(out.inside.km,70);assert.equal(out.estimated,true);
  assert.equal(split({...day,trips:[leg('08:00','09:00',40)]},[s],'1').inside.km,40);
  assert.equal(split(day,[{...s,gpsCoverage:70}],'1').inside.km,null);
});
test('official shift report takes priority, covers touching shifts once and leaves uncovered fields to trip evidence',()=>{
  const shifts=[shift('08:00','12:00'),shift('12:00','15:00'),shift('15:45','16:00')];
  const a={...leg('08:00','12:00',30),engine_seconds:1100,idle_seconds:80};
  const b={...leg('12:00','15:00',45),engine_seconds:1300,idle_seconds:120};
  const c={...leg('15:45','16:00',3),engine_seconds:180,idle_seconds:30};
  const input={...day,shift_intervals:[b,a,c,a],trips:[leg('09:00','09:30',12),leg('17:00','18:00',23)]};
  const value=split(input,shifts,'1');
  assert.deepEqual(value.inside,{km:78,engine:2580,idle:230});
  assert.deepEqual(value.outside,{km:47,engine:1020,idle:10});
  assert.deepEqual(value.unassigned,{km:0,engine:0,idle:0});
  assert.equal(value.estimated,false);
  const missing=split({...input,shift_intervals:[a,b,{...c,distance_km:null}]},shifts,'1');
  assert.equal(missing.inside.km,12);assert.equal(missing.outside.km,23);assert.equal(missing.unassigned.km,90);
  assert.equal(missing.outside.engine,1020);
  const stale=split({...input,shift_intervals:[a,b]},shifts,'1');
  assert.equal(stale.inside.km,12);assert.equal(stale.unassigned.engine,3600);
  assert.equal(split({...input,shift_intervals:[a,b,c,leg('12:01','12:15',4)]},shifts,'1').inside.km,12);
});
test('UTC per-day slices match Baku cross-midnight shifts within rounding tolerance',()=>{
  const overnight={vehicleId:'1',start:{at:time('23:30','2026-03-03')},end:{at:time('03:00')}};
  const q={started_at:'2026-03-03T20:00:00Z',ended_at:'2026-03-03T22:59:59Z',distance_km:125.02,engine_seconds:3601,idle_seconds:241};
  const out=split({...day,shift_intervals:[q]},[overnight],'1');
  assert.deepEqual(out.inside,dayTotals());
  assert.deepEqual(out.outside,{km:0,engine:0,idle:0});
  const bad=split({...day,shift_intervals:[{...q,distance_km:125.021,engine_seconds:3602,idle_seconds:242}]},[overnight],'1');
  assert.deepEqual(bad.unassigned,dayTotals());
  assert.deepEqual(bad.inside,blank);
  const stale=split({...day,shift_intervals:[{...q,ended_at:'2026-03-03T22:59:58Z'}]},[overnight],'1');
  assert.deepEqual(stale.unassigned,dayTotals());
  function dayTotals(){return {km:125,engine:3600,idle:240}}
});
test('coverage cutoff plus full-day duty respects actual provider reports and field-level fallbacks',()=>{
  const long={vehicleId:'1',start:{at:'2026-03-03T19:00:00Z'},end:{at:'2026-03-04T20:01:00Z'}};
  const exact={started_at:'2026-03-03T20:00:00Z',ended_at:'2026-03-04T10:00:00Z',distance_km:125,engine_seconds:3603};
  const out=split({...day,shift_intervals:[exact],coverage_to:exact.ended_at},[long],'1');
  assert.deepEqual(out.inside,{km:125,engine:null,idle:240});
  assert.deepEqual(out.unassigned,{km:0,engine:3600,idle:0});
  assert.deepEqual(out.outside,{km:0,engine:null,idle:0});
});
test('unclassified residuals never go negative or disappear across partial and duplicate trips',()=>{
  for(let n=0;n<100;n++){
    const a=leg('08:00','08:45',n*1.22),b=leg('17:00','18:00',n*.7);
    const out=split({...day,trips:[b,a,b]},[shift(),shift()],'1');
    for(const k of ['km','engine','idle']){
      const bins=[out.inside[k],out.outside[k],out.unassigned[k]];
      assert.ok(bins.every(v=>v===null||Number.isFinite(v)&&v>=0));
      assert.ok(Math.abs(out.total[k]-bins.reduce((sum,v)=>sum+(v??0),0))<1e-8);
    }
  }
});

test('a photo match is distinct from approval and cannot suppress a correction or a weak GPS record',()=>{
 const {photoMatch}=require('./metrics.js');
 const point=km=>({photo:'image',km,scan:{km,automatic:true}});
 const s={start:point(343951),end:point(344054),gpsKm:100,gpsCoverage:90,status:'pending'};
 assert.equal(photoMatch(s),true);
 assert.equal(photoMatch({...s,end:point(344055)}),false);
 assert.equal(photoMatch({...s,status:'check'}),false);
 assert.equal(photoMatch({...s,gpsCoverage:89}),false);
 assert.equal(photoMatch({...s,end:{...s.end,km:344052}}),false);
 assert.equal(photoMatch({...s,start:{...s.start,scan:null}}),false);
});
