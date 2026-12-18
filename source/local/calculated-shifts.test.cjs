'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {syncCalculatedShifts:sync,listCalculatedShifts:list}=require('./calculated-shifts.cjs');
const {DatabaseSync}=require('node:sqlite');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dewalla-plan-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const dbPath=path.join(dir,'windows.sqlite');
 const date='2026-12-17',d=(day=date,km=12,sec=100)=>({date:day,distance_km:km,engine_seconds:sec});
 const args=(days,opts={})=>({dbPath,today:'2026-12-20',month:{synced_at:'2026-12-18T12:00:00Z',vehicles:[{id:'v1',days}]},...opts});
 return {dbPath,dir,date,d,args};
}
test('GPS-derived planned windows have no attendance, odometer, photos, trip geometry, names or receipt; unique on repeat; DB private',t=>{
 const {dbPath,d,args}=fixture(t),input=args([d(),d()]);
 input.month.vehicles[0].days[0].latitude=40;
 input.month.vehicles[0].plate_number='NOT-PERSIST';
 input.crew={shifts:[{id:'actual',photo:'NOT-PERSIST'}]};
 a.equal(sync(input).inserted,1);
 a.equal(sync(input).updated,0); a.equal(sync(input).total,1);
 a.deepEqual(list({dbPath}),[{id:'calculated:v1:2026-12-17',vehicleId:'v1',day:'2026-12-17',plannedStart:'09:00',plannedEnd:'18:00',timezone:'Asia/Baku',inferred:true,source:'gps_daily',scheduleSource:'owner_retrospective',observedDayKm:12,observedEngineSeconds:100,observedIdleSeconds:null}]);
 a.equal((fs.statSync(dbPath).mode&0o077),0);
 a.equal(fs.readFileSync(dbPath).includes('NOT-PERSIST'),false);
 a.equal(input.crew.shifts[0].id,'actual');
});
test('no row for no GPS, explicit zeros, unknowns, arbitrary dates, conflicts, money-only, or future day; actual positive engine can establish activity',t=>{
 const {dbPath,d,args}=fixture(t);
 const input=args([d('2026-12-11',null,0),d('2026-12-12',0,0),d('2026-12-13',null,321),d('2026-12-14',10),d('2026-12-14',9),d('2026-02-31'),{date:'2026-12-15',money:22},d('2026-12-19'),d('2026-12-16','44',-1)]);
 a.equal(sync(input).conflicts,1);
 a.deepEqual(list({dbPath}).map(r=>[r.day,r.observedDayKm]),[['2026-12-13',null]]);
});
test('newer explicit correction hides and can restore one day; omissions and stale replay cannot undo newer evidence',t=>{
 const {dbPath,d,args}=fixture(t);
 const first=args([d(),d('2026-12-16')]);sync(first);
 const missing=args([d('2026-12-17',0,null)]);missing.month.synced_at='2026-12-18T13:00:00Z';sync(missing);
 a.equal(list({dbPath}).length,2);
 const correction=args([d('2026-12-17',0,0)]);correction.month.synced_at='2026-12-18T14:00:00Z';a.equal(sync(correction).retracted,1);
 a.equal(sync(first).total,1);
 const restored=args([d('2026-12-17',3,26)]);restored.month.synced_at='2026-12-18T15:00:00Z';a.equal(sync(restored).total,2);
 a.equal(list({dbPath,from:'2026-12-17',to:'2026-12-17',vehicleId:'v1'})[0].observedDayKm,3);
});
test('vehicle-specific policy wins; confirmed and calculated policies keep effective dates; policy refresh applies to archived days; invalid/missing never demotes',t=>{
 const {dbPath,d,args}=fixture(t);
 const input=args([d(),d('2026-12-16'),d('2026-12-18')]);
 input.month.vehicles.push({id:'v2',days:[d()]});
 sync(input);
 const rule={from:'2026-12-17',to:null,start:'08:30',end:'17:30',source:'confirmed'};
 const personal={...rule,from:'2026-12-18',start:'22:00',end:'06:00',source:'calculated',vehicleId:'v1'};
 const next=args([],{scheduleRules:[rule,personal]});
 a.equal(sync(next).policiesUpdated,3);
 const rows=list({dbPath,vehicleId:'v1'});a.deepEqual(rows.map(r=>[r.day,r.plannedStart,r.scheduleSource]),[['2026-12-18','22:00','calculated'],['2026-12-17','08:30','confirmed'],['2026-12-16','09:00','owner_retrospective']]);
 sync(args([],{scheduleConfig:'missing'}));a.deepEqual(list({dbPath,vehicleId:'v1'}),rows);
 a.throws(()=>sync({...next,scheduleConfig:'invalid'}),/CALC_POLICY/);
 a.throws(()=>sync({...next,scheduleRules:[rule,rule]}),/CALC_POLICY/);
 a.deepEqual(list({dbPath,vehicleId:'v1'}),rows);
});
test('Baku day rollover uses provider as-of, not UTC date or current client date; partial slice does not purge history',t=>{
 const {dbPath,d,args}=fixture(t);const input=args([d('2026-12-19')]);input.month.synced_at='2026-12-18T20:01:00Z';
 a.equal(sync(input).total,1);const later=args([]);later.month.synced_at='2026-12-20T01:00:00Z';a.equal(sync(later).total,1);
 a.equal(list({dbPath})[0].day,'2026-12-19');
});
test('read absent DB is side-effect free; rejects non-project DB, hard links, symlinks, invalid read filters and snapshots',t=>{
 const {dbPath,dir,args}=fixture(t);
 a.deepEqual(list({dbPath}),[]);a.ok(!fs.existsSync(dbPath));
 a.throws(()=>list({dbPath,from:'2026-02-31'}),/CALC_FILTER/);a.throws(()=>sync({dbPath,month:{vehicles:[]}}),/CALC_SNAPSHOT/);
 fs.closeSync(fs.openSync(dbPath,'wx',0o600));const db=new DatabaseSync(dbPath);db.exec('CREATE TABLE important(k); INSERT INTO important VALUES(99)');db.close();
 a.throws(()=>sync(args([])),/CALC_DATABASE/);
 const db2=new DatabaseSync(dbPath);a.equal(db2.prepare('SELECT k FROM important').get().k,99);db2.close();
 const link=path.join(dir,'link');fs.symlinkSync(dbPath,link);a.throws(()=>sync({...args([]),dbPath:link}),/CALC_PATH/);
});

test('day preview validates independent engine duration, explicit idle zero and idle <= engine without manufacturing fields',t=>{
 const {dbPath,d,args}=fixture(t);
 const stats=(day,km,engine,idle)=>({...d(day,km,engine),idle_seconds:idle});
 sync(args([
  stats('2026-12-11',42,86400,86400),
  stats('2026-12-12',21,23,0),
  stats('2026-12-13',7,90,91),
  stats('2026-12-14',8,86401,86400),
  stats('2026-12-15',8,null,0),
  stats('2026-12-16',0,60,-1),
  stats('2026-12-17',1,0,'0'),
  stats('2026-12-18',0,86401,1),
 ]));
 a.deepEqual(list({dbPath}).map(r=>[r.day,r.observedEngineSeconds,r.observedIdleSeconds]),[
  ['2026-12-17',0,null],['2026-12-16',60,null],['2026-12-15',null,null],
  ['2026-12-14',null,null],['2026-12-13',90,null],['2026-12-12',23,0],
  ['2026-12-11',86400,86400],
 ]);
});
test('existing v1 is readable without mutation; additive first-write upgrade preserves old policy and rows',t=>{
 const {dbPath,d,args}=fixture(t);
 fs.closeSync(fs.openSync(dbPath,'wx',0o600));
 const initial=new DatabaseSync(dbPath);
 initial.exec(`CREATE TABLE day_window (
   vehicle TEXT NOT NULL, day TEXT NOT NULL, starts TEXT NOT NULL, ends TEXT NOT NULL,
   rule TEXT NOT NULL CHECK(rule IN ('confirmed','calculated','owner_retrospective')),
   km REAL, engine REAL, asof INTEGER NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)),
   PRIMARY KEY(vehicle,day)) WITHOUT ROWID;
   CREATE INDEX by_day ON day_window(day,vehicle);
   PRAGMA application_id=0x44575331; PRAGMA user_version=1;`);
 const insert=initial.prepare('INSERT INTO day_window VALUES(?,?,?,?,?,?,?,?,?)');
 insert.run('v1','2026-12-17','08:00','17:00','confirmed',12,100,Date.parse('2026-12-18T12:00:00Z'),1);
 insert.run('v1','2026-12-16','09:00','18:00','owner_retrospective',3,86401,Date.parse('2026-12-18T12:00:00Z'),1);
 initial.close();
 const version=()=>{const db=new DatabaseSync(dbPath,{readOnly:true});try{return db.prepare('PRAGMA user_version').get().user_version}finally{db.close()}};
 const before=list({dbPath});
 a.deepEqual(before.map(x=>[x.plannedStart,x.observedEngineSeconds,x.observedIdleSeconds]),[['08:00',100,null],['09:00',null,null]]);
 a.equal(version(),1);
 const report=args([{...d(),idle_seconds:37}],{scheduleConfig:'missing'});
 a.equal(sync(report).updated,1); a.equal(version(),2);
 const after=list({dbPath});a.deepEqual(after,[{...before[0],observedIdleSeconds:37},before[1]]);
 a.equal(sync(report).updated,0);
 a.equal(sync(args([{...d(),idle_seconds:100}],{scheduleConfig:'missing'})).updated,0);
 const newer=args([d()],{scheduleConfig:'missing'});newer.month.synced_at='2026-12-18T13:00:00Z';
 a.equal(sync(newer).updated,1);a.deepEqual(list({dbPath}),before);
 a.equal(sync(report).updated,0);a.deepEqual(list({dbPath}),before);
});
