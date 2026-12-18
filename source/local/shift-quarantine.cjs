// A reversible, local-only exclusion for an explicitly owner-nominated shift.
// No mutation to the crew source; no drop/delete of records or photos. No HTTP routes.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const HEX = /^[0-9a-f]{64}$/;
const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const id = s=>typeof s === 'string' && ID.test(s);
const err = msg=>{ throw new Error(msg); };
const photoRef = s=>typeof s === 'string' && /^[0-9a-f]{64}$/i.test(s);
function eligible(s) {
  const valid = r=>r && typeof r.at==='string' && Number.isFinite(Date.parse(r.at)) &&
    Number.isSafeInteger(r.km) && r.km>=0 && photoRef(r.photo);
  return Boolean(s && id(s.id) && typeof s.driverId==='string' && s.driverId.length &&
    typeof s.vehicleId==='string' && s.vehicleId.length && s.status==='pending' &&
    valid(s.start) && valid(s.end) && Date.parse(s.end.at)>=Date.parse(s.start.at));
}
function canonical(v) {
  if(Array.isArray(v))return v.map(canonical);
  if(v && typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));
  return v;
}
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Fingerprint only a nominated pending, closed row in an owner-provided snapshot.
// New tombstones cover every JSON field; key insertion order does not affect replay.
function archiveFingerprint({caseId,shift}) {
  return id(caseId) && eligible(shift) ? hash([2,caseId,canonical(shift)]) : null;
}
function legacySig(caseId,s) {
  if(!eligible(s))return null;
  // v1 layout is immutable: users may keep an approved local tombstone across updates.
  const sample = r=>[r.at,r.km,r.photo,r.receivedAt??null,r.fuel??null,r.note??null];
  return hash([caseId,s.id,s.driverId,s.vehicleId,s.plate,s.status,s.note??null,sample(s.start),sample(s.end),
    Array.isArray(s.history)?s.history.map(h=>[h?.action,h?.at,h?.role,h?.startKm,h?.endKm,h?.status]):null,
    Array.isArray(s.driverEvents)?s.driverEvents.map(e=>[e?.requestId,e?.receivedAt]):null]);
}
function cleanReason(reason) {
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 300 || /[\u0000-\u001f]/.test(reason)) err('Invalid archive reason');
  return reason.trim();
}
function stamp(now) {
  const d = new Date(typeof now === 'function' ? now() : now ?? Date.now());
  if (!Number.isFinite(d.getTime())) err('Invalid archive date');
  return d.toISOString();
}
function ledger(file) {
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch(e) { if (e.code === 'ENOENT') return null; throw e; }
  try {
    const stat = fs.fstatSync(fd);
    if(!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > 8192) err('Unsafe quarantine ledger');
    const o = JSON.parse(fs.readFileSync(fd,'utf8'));
    if (![1,2].includes(o.v) || !id(o.case) || !['active','restored'].includes(o.state) || typeof o.id!=='string' || !ID.test(o.id)
        || typeof o.digest!=='string' || !HEX.test(o.digest) || !Number.isFinite(Date.parse(o.archivedAt))
        || cleanReason(o.reason)!==o.reason || (o.state==='restored' && (!Number.isFinite(Date.parse(o.restoredAt)) || cleanReason(o.restoreReason)!==o.restoreReason))) err('Invalid quarantine ledger');
    return o;
  } finally { fs.closeSync(fd); }
}
function locked(file, fn) {
  if (!path.isAbsolute(file)) err('Use an absolute local path for quarantine ledger');
  const lock = file + '.lock';
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const fd = fs.openSync(lock, 'wx', 0o600);
  try { return fn(); } finally { try { fs.closeSync(fd); } finally { fs.unlinkSync(lock); } }
}
function put(file, payload) {
  const tmp=file+'.'+randomUUID()+'.tmp';
  const fd=fs.openSync(tmp,'wx',0o600);
  try {
    try { fs.writeFileSync(fd,JSON.stringify(payload)+'\n','utf8');fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(tmp,file);
  } finally { try { fs.unlinkSync(tmp); } catch(e) { if(e.code!=='ENOENT')throw e; } }
}
function compare(l,crew) {
  if(!l) return {status:'absent',matchedId:null};
  if(l.state==='restored') return {status:'restored',matchedId:null};
  if (!Array.isArray(crew?.shifts)) return {status:'not-found',matchedId:null};
  const rows=crew.shifts.filter(s=>s?.id===l.id);
  if(!rows.length) return {status:'not-found',matchedId:null};
  if(rows.length!==1 || (l.v===1?legacySig(l.case,rows[0]):archiveFingerprint({caseId:l.case,shift:rows[0]}))!==l.digest) return {status:'conflict',matchedId:null};
  return {status:'matched',matchedId:l.id};
}
// The returned ID is for the server projection only; do not serialize it or tombstone to the UI.
function archiveSummary({ledgerPath,crew}) { return compare(ledger(ledgerPath),crew); }
function archiveAnomaly({ledgerPath,crew,caseId,shiftId,expectedFingerprint,reason,now}) {
  if(crew?.role!=='owner') err('Archive requires owner crew snapshot');
  if(!id(caseId)||!id(shiftId)||typeof expectedFingerprint!=='string'||!HEX.test(expectedFingerprint))
    err('Archive requires an explicit case, shift ID and reviewed fingerprint');
  const why=cleanReason(reason);
  return locked(ledgerPath,()=>{
    const old=ledger(ledgerPath);
    if(old){
      if(old.case!==caseId||old.id!==shiftId||old.digest!==expectedFingerprint)
        return {status:'conflict',matchedId:null};
      return compare(old,crew); // Never reactivate a restored record.
    }
    const rows=(Array.isArray(crew.shifts)?crew.shifts:[]).filter(s=>s?.id===shiftId);
    if(!rows.length)return {status:'not-found',matchedId:null};
    if(rows.length!==1 || archiveFingerprint({caseId,shift:rows[0]})!==expectedFingerprint)
      return {status:'conflict',matchedId:null};
    const l={v:2,case:caseId,id:shiftId,digest:expectedFingerprint,state:'active',reason:why,archivedAt:stamp(now)};
    put(ledgerPath,l);
    return compare(l,crew);
  });
}
function restoreQuarantine({ledgerPath,reason='Восстановлено владельцем.',now}) {
  return locked(ledgerPath,()=>{
    const l=ledger(ledgerPath);
    if(!l || l.state==='restored') return {status:l?'restored':'absent',matchedId:null};
    put(ledgerPath,{...l,state:'restored',restoredAt:stamp(now),restoreReason:cleanReason(reason)});
    return {status:'restored',matchedId:null};
  });
}
module.exports={archiveFingerprint,archiveAnomaly,archiveSummary,restoreQuarantine};
