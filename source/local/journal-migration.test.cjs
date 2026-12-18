'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),p=require('node:path'),os=require('node:os'),net=require('node:net'),crypto=require('node:crypto');
const {migrate,args}=require('./journal-migration.cjs');
function sample(t) {
  const root=fs.mkdtempSync(p.join(os.tmpdir(),'dewalla-journal-fixture-'));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  const from=p.join(root,'copy-a'),to=p.join(root,'copy-b');
  for(const dir of [from,to])for(const name of ['source/local/start.cjs','source/server/crew.mjs']){
    const f=p.join(dir,name);fs.mkdirSync(p.dirname(f),{recursive:true});fs.writeFileSync(f,'// fixture');
  }
  const s=p.join(from,'.dewalla-private'),d=p.join(to,'.dewalla-private');
  fs.mkdirSync(s,{mode:0o700});
  const bytes=Buffer.from('synthetic photo data for store checksum only');
  const photo=crypto.createHash('sha256').update(bytes).digest('hex'),photoFile='crew-v1-photos-'+photo;
  const records={shifts:[{start:{photo},end:null}],drivers:[{}],assignments:[]};
  const owner=p.join(s,'crew-v1-owner'),rec=p.join(s,'crew-v1-records');
  fs.writeFileSync(owner,'local');
  fs.writeFileSync(rec,JSON.stringify(records));
  fs.writeFileSync(p.join(s,photoFile),bytes);
  return {from,to,s,d,owner,rec,photoFile,records,ports:[]};
}
test('default is read only, copies nothing and exposes aggregate counts only',async t=>{
  const i=sample(t);a.deepEqual(await migrate(i),{mode:'check',drivers:1,shifts:1,assignments:0,photos:1,unreferencedPhotos:0});a.ok(!fs.existsSync(i.d));
});
test('requires explicit offline confirmation and rejects same root',async t=>{
  const i=sample(t);
  await a.rejects(migrate({...i,apply:true}),/остановку/);
  await a.rejects(migrate({...i,to:i.from}),/независимые/);
});
test('preserves source; independent bytes including photo; never overwrites an existing populated ledger',async t=>{
  const i=sample(t);fs.mkdirSync(i.d);
  const r=await migrate({...i,apply:true,stopped:true});
  a.equal(r.mode,'applied');
  for(const n of fs.readdirSync(i.s)){
    a.deepEqual(fs.readFileSync(p.join(i.d,n)),fs.readFileSync(p.join(i.s,n)));
    a.notEqual(fs.statSync(p.join(i.d,n)).ino,fs.statSync(p.join(i.s,n)).ino);
    a.equal(fs.statSync(p.join(i.d,n)).mode&0o777,0o600);
  }
  await a.rejects(migrate({...i,apply:true,stopped:true}),/уже есть/);
});
test('missing and corrupted photos reject entire candidate',async t=>{
  const i=sample(t),pic=p.join(i.s,i.photoFile);fs.writeFileSync(pic,'wrong');
  await a.rejects(migrate({...i,apply:true,stopped:true}),/Контрольная/);
  fs.unlinkSync(pic);await a.rejects(migrate(i),/снимок/);a.ok(!fs.existsSync(i.d));
});
test('reject unknown entries, platform owner, and directory symlinks',async t=>{
  const i=sample(t),extra=p.join(i.s,'unexpected');fs.writeFileSync(extra,'none');
  await a.rejects(migrate(i),/Неизвестный файл/);fs.unlinkSync(extra);
  fs.writeFileSync(i.owner,'not-a-local-owner');await a.rejects(migrate(i),/локального режима/);
  fs.symlinkSync(i.s,i.d,'dir');await a.rejects(migrate(i),/уже есть/);
});
test('rejects an active listener rather than copying a live writer',async t=>{
  const i=sample(t),listener=net.createServer();
  await new Promise(r=>listener.listen(0,'127.0.0.1',r));t.after(()=>listener.close());
  await a.rejects(migrate({...i,apply:true,stopped:true,ports:[listener.address().port]}),/Порт/);
  a.ok(!fs.existsSync(i.d));
});
test('CLI additive custom ports keep both default ports; no ambiguous flags',()=>{
  a.deepEqual(args(['--from','a','--to','b','--ports','3333','--apply','--stopped']),{from:'a',to:'b',ports:[3000,3047,3333],apply:true,stopped:true});
  a.throws(()=>args(['--from','x','--from','y']),/Повторён/);
});
