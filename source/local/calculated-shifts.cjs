'use strict';
// Derived owner ledger, NEVER the driver journal. No driver identity, locations,
// trip paths, credentials, uploads, odometer values or purchase details here.
const fs=require('node:fs'),path=require('node:path');
const {datedRules}=require('../atlas/schedule.js');
const TZ='Asia/Baku', ID=0x44575331, VERSION=2, DAY_SECONDS=86400;
const dayFmt=new Intl.DateTimeFormat('en-CA',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit'});
const validDate=d=>typeof d==='string'&&/^\d{4}-\d\d-\d\d$/.test(d)&&d>='2000-01-01'&&Number.isFinite(Date.parse(d))&&new Date(Date.parse(d)).toISOString().slice(0,10)===d;
const validId=s=>(typeof s==='string'||(typeof s==='number'&&Number.isSafeInteger(s)))&&/^[a-zA-Z0-9._:-]{1,96}$/.test(String(s));
const metric=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0?n:null;
const seconds=n=>metric(n)!==null&&n<=DAY_SECONDS?n:null;
const idleSeconds=(n,engine)=>seconds(n)!==null&&engine!==null&&n<=engine?n:null;
function checkedRules(input){
  if(!Array.isArray(input))throw Error('CALC_POLICY');
  const rules=datedRules(input);
  if(rules.length!==input.length||rules.some(r=>r.vehicleId&&!validId(r.vehicleId)))throw Error('CALC_POLICY');
  const groups=new Map();
  for(const rule of rules){if(!groups.has(rule.vehicleId))groups.set(rule.vehicleId,[]);groups.get(rule.vehicleId).push(rule)}
  for(const list of groups.values()){
    list.sort((a,b)=>a.from.localeCompare(b.from));
    for(let i=1;i<list.length;i++)if(!list[i-1].to||list[i-1].to>=list[i].from)throw Error('CALC_POLICY');
  }
  return groups;
}
function policy(groups,id,day){
  for(const key of [id,'']){
    const rule=groups.get(key)?.find(r=>r.from<=day&&(!r.to||day<=r.to));
    if(rule)return [rule.start,rule.end,rule.source];
  }
  return ['09:00','18:00','owner_retrospective'];
}
function dbOpen(file,writing){
  if(typeof file!=='string'||!path.isAbsolute(file))throw Error('CALC_PATH');
  const dir=path.dirname(file);
  if(!fs.existsSync(dir)&&!writing)return null;
  const base=fs.lstatSync(dir);
  if(!base.isDirectory()||base.isSymbolicLink()||
      (typeof process.getuid==='function'&&(base.uid!==process.getuid()||(base.mode&0o022)!==0)))throw Error('CALC_PATH');
  try{
    const ent=fs.lstatSync(file);
    if(!ent.isFile()||ent.nlink!==1||typeof process.getuid==='function'&&
      (ent.uid!==process.getuid()||(ent.mode&0o077)!==0))throw Error('CALC_PATH');
    // Native SQLite opens these alongside its main file. Never follow a
    // pre-existing link when recovering a prior interrupted transaction.
    for(const ext of ['-journal','-wal','-shm']){
      let side;try{side=fs.lstatSync(file+ext)}catch(e){if(e.code==='ENOENT')continue;throw e}
      if(!side.isFile()||side.nlink!==1||typeof process.getuid==='function'&&side.uid!==process.getuid())throw Error('CALC_PATH');
    }
  }catch(e){
    if(e.code!=='ENOENT')throw e;
    if(!writing)return null;
    for(const ext of ['-journal','-wal','-shm']){try{fs.lstatSync(file+ext);throw Error('CALC_PATH')}catch(err){if(err.code!=='ENOENT')throw err}}
    try{const fd=fs.openSync(file,'wx',0o600);fs.closeSync(fd)}catch(err){if(err.code==='EEXIST')return dbOpen(file,writing);throw err}
  }
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync(file,{readOnly:!writing});
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=2000');
    const dbId=()=>db.prepare('PRAGMA application_id').get().application_id;
    const dbVersion=()=>db.prepare('PRAGMA user_version').get().user_version;
    // Existing v1 ledgers remain readable even if a provider is offline and
    // the application cannot run a projection. Reading never migrates a file.
    const app=dbId(),version=dbVersion();
    if(app===ID&&(version===VERSION||version===1&&!writing))return {db,version};
    if(!writing)throw Error('CALC_DATABASE');
    db.exec('BEGIN IMMEDIATE');
    const lockedApp=dbId(),lockedVersion=dbVersion();
    if(lockedApp===ID&&lockedVersion===1){
      db.exec(`ALTER TABLE day_window ADD COLUMN idle REAL;
        PRAGMA user_version=${VERSION}; COMMIT;`);
      return {db,version:VERSION};
    }
    // A second process may have migrated while this one waited for the lock.
    if(lockedApp===ID&&lockedVersion===VERSION){db.exec('COMMIT');return {db,version:VERSION}}
    if(lockedApp!==0||lockedVersion!==0||db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get())throw Error('CALC_DATABASE');
    db.exec(`
        CREATE TABLE IF NOT EXISTS day_window (
          vehicle TEXT NOT NULL, day TEXT NOT NULL, starts TEXT NOT NULL, ends TEXT NOT NULL,
          rule TEXT NOT NULL CHECK(rule IN ('confirmed','calculated','owner_retrospective')),
          km REAL, engine REAL, asof INTEGER NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)), idle REAL,
          PRIMARY KEY(vehicle,day)) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS by_day ON day_window(day,vehicle);
        PRAGMA application_id=${ID}; PRAGMA user_version=${VERSION}; COMMIT;`);
    return {db,version:VERSION};
  }catch(e){try{db.exec('ROLLBACK')}catch{}db.close();throw e}
}
function syncCalculatedShifts({dbPath,month,scheduleRules=[],scheduleConfig='ready',today=dayFmt.format(new Date())}={}){
  if(!['ready','missing'].includes(scheduleConfig))throw Error('CALC_POLICY');
  if(!validDate(today)||!month||!Array.isArray(month.vehicles)||typeof month.synced_at!=='string'||
    !/T.*(?:Z|[+-]\d\d:?\d\d)$/i.test(month.synced_at))throw Error('CALC_SNAPSHOT');
  const asof=Date.parse(month.synced_at);
  if(!Number.isFinite(asof))throw Error('CALC_SNAPSHOT');
  const through=[today,dayFmt.format(new Date(asof))].sort()[0],groups=checkedRules(scheduleRules);
  if(scheduleConfig==='missing'&&scheduleRules.length)throw Error('CALC_POLICY');
  const entries=new Map(),conflict=new Set();
  for(const v of month.vehicles){
    if(!validId(v?.id)||!Array.isArray(v.days))continue;
    for(const r of v.days){
      const day=r?.date;if(!validDate(day)||day>through)continue;
      const id=String(v.id),km=metric(r.distance_km),engine=seconds(r.engine_seconds),idle=idleSeconds(r.idle_seconds,engine);
      if(km===null&&engine===null)continue;
      const active=Number(km>0||engine>0);
      // A partial/no-data line never retracts a previously observed day.
      if(!active&&(km!==0||engine!==0))continue;
      const key=day+'|'+id,old=entries.get(key);
      if(old&&(old.km!==km||old.engine!==engine||old.idle!==idle)){conflict.add(key);continue}
      entries.set(key,{id,day,km,engine,idle,active});
    }
  }
  const {db}=dbOpen(dbPath,true);
  try{
    db.exec('BEGIN IMMEDIATE');
    const old=db.prepare('SELECT * FROM day_window WHERE vehicle=? AND day=?');
    const ins=db.prepare('INSERT INTO day_window(vehicle,day,starts,ends,rule,km,engine,idle,asof,active) VALUES(?,?,?,?,?,?,?,?,?,?)');
    const upd=db.prepare('UPDATE day_window SET km=?,engine=?,idle=?,asof=?,active=? WHERE vehicle=? AND day=?');
    const enrich=db.prepare('UPDATE day_window SET idle=? WHERE vehicle=? AND day=?');
    const adjusted=db.prepare('UPDATE day_window SET starts=?, ends=?, rule=? WHERE vehicle=? AND day=?');
    let inserted=0,updated=0,retracted=0,policiesUpdated=0;
    for(const [k,r] of entries){
      if(conflict.has(k))continue;
      const prev=old.get(r.id,r.day);
      if(!prev){
        if(!r.active)continue;
        ins.run(r.id,r.day,...policy(groups,r.id,r.day),r.km,r.engine,r.idle,asof,r.active);inserted++;continue;
      }
      if(asof===prev.asof){
        // Replaying the same v1 snapshot can fill the newly added optional
        // field, but cannot contradict earlier observations or add activity.
        if(prev.active===r.active&&prev.km===r.km&&prev.engine===r.engine&&prev.idle===null&&r.idle!==null){
          enrich.run(r.idle,r.id,r.day);updated++;
        }
        continue;
      }
      if(asof<prev.asof)continue;
      // Keep a watermark even for equal readings so an older snapshot can't
      // overwrite them later. Explicit newer zero corrections hide a row but
      // cannot delete the source or allow an old snapshot to resurrect it.
      const changed=prev.km!==r.km||prev.engine!==r.engine||prev.idle!==r.idle||prev.active!==r.active;
      upd.run(r.km,r.engine,r.idle,asof,r.active,r.id,r.day);
      if(changed){updated++;if(prev.active&&!r.active)retracted++}
    }
    // A complete dated policy file may reclassify even dates outside a new
    // 30-day window. A missing configuration never demotes a known policy.
    if(scheduleConfig==='ready'){
      const rows=db.prepare('SELECT vehicle,day,starts,ends,rule FROM day_window').all();
      for(const row of rows){
        const p=policy(groups,row.vehicle,row.day);
        if(row.starts===p[0]&&row.ends===p[1]&&row.rule===p[2])continue;
        adjusted.run(...p,row.vehicle,row.day);policiesUpdated++;
      }
    }
    db.exec('COMMIT');
    return {inserted,updated,retracted,policiesUpdated,conflicts:conflict.size,total:db.prepare('SELECT count(*) AS n FROM day_window WHERE active=1').get().n};
  }catch(e){try{db.exec('ROLLBACK')}catch{}throw e}finally{db.close()}
}
function listCalculatedShifts({dbPath,from,to,vehicleId}={}){
  if(from!=null&&!validDate(from)||to!=null&&!validDate(to)||from&&to&&from>to||vehicleId!=null&&!validId(vehicleId))throw Error('CALC_FILTER');
  const opened=dbOpen(dbPath,false);if(!opened)return [];
  const {db,version}=opened;
  try{
    const where=['active=1'],args=[];
    for(const [clause,value] of [['day>=?',from],['day<=?',to],['vehicle=?',vehicleId]])if(value!=null){where.push(clause);args.push(String(value))}
    const query='SELECT vehicle,day,starts,ends,rule,km,engine,'+(version===1?'NULL AS idle':'idle')+' FROM day_window WHERE '+where.join(' AND ')+' ORDER BY day DESC,vehicle';
    return db.prepare(query).all(...args).map(r=>{
      const engine=seconds(r.engine);
      return {
        id:'calculated:'+r.vehicle+':'+r.day,vehicleId:r.vehicle,day:r.day,plannedStart:r.starts,plannedEnd:r.ends,
        timezone:TZ,inferred:true,source:'gps_daily',scheduleSource:r.rule,observedDayKm:r.km,
        observedEngineSeconds:engine,observedIdleSeconds:idleSeconds(r.idle,engine)
      };
    });
  }finally{db.close()}
}
module.exports={syncCalculatedShifts,listCalculatedShifts};
