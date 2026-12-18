'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash}=require('node:crypto');
const {archiveFingerprint,archiveAnomaly,archiveSummary,restoreQuarantine}=require('./shift-quarantine.cjs');
const example=()=>({id:'test-shift-a',driverId:'test-driver',vehicleId:'test-vehicle',plate:'TEST',status:'pending',
  start:{at:'2001-04-07T09:00:00Z',km:1500,photo:'a'.repeat(64)},end:{at:'2001-04-07T16:30:00Z',km:1600,photo:'b'.repeat(64)},history:[]});
function make(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-synthetic-review-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const row=example(),caseId='case-example';return {ledgerPath:path.join(dir,'tombstone.json'),crew:{role:'owner',shifts:[row]},caseId,shiftId:row.id,
   expectedFingerprint:archiveFingerprint({caseId,shift:row}),reason:'Synthetic fixture review.'};
}
test('owner must explicitly nominate an ID, case and previously reviewed fingerprint',t=>{
 const a=make(t); for(const key of ['caseId','shiftId','expectedFingerprint','reason'])assert.throws(()=>archiveAnomaly({...a,[key]:undefined}));
 assert.throws(()=>archiveAnomaly({...a,crew:{...a.crew,role:'driver'}}),/owner/);
 assert.equal(archiveSummary(a).status,'absent');
 assert.equal(archiveAnomaly({...a,expectedFingerprint:'0'.repeat(64)}).status,'conflict');
 assert.equal(archiveAnomaly({...a,shiftId:'other-id'}).status,'not-found');
 assert.equal(fs.existsSync(a.ledgerPath),false);
});
test('exact match only; untouched source and private audit; repeat is idempotent',t=>{
 const a=make(t);a.crew.shifts.push({...example(),id:'other-demo'});const before=JSON.stringify(a.crew);
 assert.equal(archiveAnomaly(a).matchedId,a.shiftId);
 const bytes=fs.readFileSync(a.ledgerPath,'utf8');assert.equal(JSON.parse(bytes).v,2);
 assert.equal(fs.statSync(a.ledgerPath).mode&0o777,0o600);assert.ok(!bytes.includes('test-driver'));assert.ok(!bytes.includes('a'.repeat(64)));
 assert.equal(archiveAnomaly(a).status,'matched');assert.equal(fs.readFileSync(a.ledgerPath,'utf8'),bytes);assert.equal(JSON.stringify(a.crew),before);
 assert.equal(archiveAnomaly({...a,caseId:'different'}).status,'conflict');
});
test('edits, including extra event fields, duplicate ID or missing row do not hide anything',t=>{
 const a=make(t);archiveAnomaly(a);
 for(const edit of [r=>r.extra=true,r=>r.end.km++,r=>r.end.at=r.start.at,r=>r.vehicleId='other',r=>r.driverEvents=[{place:'changed'}],r=>r.status='approved',r=>r.end.photo=null]){
   const changed=example();edit(changed);assert.deepEqual(archiveSummary({...a,crew:{shifts:[changed]}}),{status:'conflict',matchedId:null});
 }
 assert.equal(archiveSummary({...a,crew:{shifts:[example(),example()]}}).status,'conflict');
 assert.equal(archiveSummary({...a,crew:{shifts:[]}}).status,'not-found');
});
test('schema v1 already-reviewed synthetic tombstone uses its stored case and original hash order',t=>{
 const a=make(t),s=example(),cs='private-arbitrary-case',sample=r=>[r.at,r.km,r.photo,null,null,null];
 const digest=createHash('sha256').update(JSON.stringify([cs,s.id,s.driverId,s.vehicleId,s.plate,s.status,null,sample(s.start),sample(s.end),[],null])).digest('hex');
 fs.writeFileSync(a.ledgerPath,JSON.stringify({v:1,case:cs,id:s.id,digest,state:'active',reason:'Reviewed.',archivedAt:'2001-04-09T00:00:00Z'}),{mode:0o600});
 assert.equal(archiveSummary(a).matchedId,s.id);
 a.crew.shifts[0].end.km++;assert.equal(archiveSummary(a).status,'conflict');
 a.crew.shifts[0]=s;assert.equal(restoreQuarantine(a).status,'restored');assert.equal(archiveSummary(a).status,'restored');
});
test('restoration is durable and cannot be implicitly undone',t=>{
 const a=make(t);archiveAnomaly(a);assert.equal(restoreQuarantine(a).status,'restored');const bytes=fs.readFileSync(a.ledgerPath,'utf8');
 assert.equal(archiveAnomaly(a).status,'restored');assert.equal(fs.readFileSync(a.ledgerPath,'utf8'),bytes);
});
test('invalid file, permissions, competing writers and duplicates fail closed',t=>{
 const a=make(t);a.crew.shifts.push(example());assert.equal(archiveAnomaly(a).status,'conflict');a.crew.shifts.pop();
 fs.writeFileSync(a.ledgerPath+'.lock','',{mode:0o600});assert.throws(()=>archiveAnomaly(a),{code:'EEXIST'});
 fs.unlinkSync(a.ledgerPath+'.lock');archiveAnomaly(a);fs.chmodSync(a.ledgerPath,0o644);assert.throws(()=>archiveSummary(a),/Unsafe/);
 fs.chmodSync(a.ledgerPath,0o600);fs.writeFileSync(a.ledgerPath,'{}');assert.throws(()=>archiveSummary(a),/Invalid quarantine/);
 const link=a.ledgerPath+'.symlink';fs.symlinkSync(a.ledgerPath,link);assert.throws(()=>archiveSummary({...a,ledgerPath:link}));
});
