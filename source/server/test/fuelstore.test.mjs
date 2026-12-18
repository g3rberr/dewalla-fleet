import test from 'node:test';
import assert from 'node:assert/strict';
import {saveFuel,readFuel,forgetFuel} from '../fuelstore.mjs';
import {parseReport} from '../fuel.mjs';

function environment() {
  const values = new Map();
  let rev = 0;
  const BUCKET = {
    values,
    async get(name) {
      const row = values.get(name);
      return row && {etag:row.etag, size:row.bytes.length, arrayBuffer:async()=>row.bytes.slice().buffer};
    },
    async put(name, value, {onlyIf}={}) {
      const old = values.get(name);
      if (onlyIf?.etagDoesNotMatch === '*' && old || onlyIf?.etagMatches && onlyIf.etagMatches !== old?.etag) return null;
      const row = {etag:String(++rev), bytes:Uint8Array.from(value)};
      values.set(name, row);
      return {etag:row.etag};
    },
    async delete(name) { values.delete(name); },
  };
  return {BUCKET,GPS_CACHE_KEY:crypto.randomUUID(),LUKOIL_LOGIN:crypto.randomUUID()};
}
function sample() {
  const record = parseReport('Номер карты;АЗС;Товар;Номер транзакции;Дата и время;Количество;Сумма продажи\n'+
    '•••• 3333;Mock station;Diesel;tx-42;07-11-2026 09:15;27,2727;30');
  record.synced_at='2026-11-07T10:00:00.000Z';
  return record;
}
const bytes=env=>[...env.BUCKET.values.values()][0].bytes;

test('all supported sources round-trip through one authenticated encrypted snapshot',async()=>{
  const env = environment(), report = sample();
  let previous;
  for (const source of ['auto','pc','file','extension','extension']) {
    const saved=await saveFuel(env,report,source);
    // Archive keeps a normalized whitelist; volatile grouping hints aren't persisted.
    const cards=report.cards.map(({vehicle_group, ...safe})=>safe);
    assert.deepEqual(saved,{...report,cards,saved_source:source});
    assert.deepEqual(await readFuel(env),saved);
    assert.equal(env.BUCKET.values.size,1);
    const payload=bytes(env);
    if(previous)assert.notDeepEqual(payload.slice(0,12),previous.slice(0,12));
    previous=payload;
    const visible=new TextDecoder().decode(payload);
    for(const s of ['Mock station','Diesel','tx-42','2026-11-07',env.GPS_CACHE_KEY,env.LUKOIL_LOGIN])assert.ok(!visible.includes(s));
  }
  assert.equal(report.saved_source,undefined);
  await forgetFuel(env);
  assert.equal(env.BUCKET.values.size,0);
  assert.equal(await readFuel(env),null);
  await forgetFuel(env);
});

test('tampering or a different account or installation cannot disclose a prior ledger',async()=>{
  const env=environment();
  await saveFuel(env,sample(),'auto');
  assert.equal(await readFuel({...env,LUKOIL_LOGIN:crypto.randomUUID()}),null);
  assert.equal(await readFuel({...env,GPS_CACHE_KEY:crypto.randomUUID()}),null);
  assert.equal(await readFuel({...env,GPS_CACHE_KEY:''}),null);
  const payload=bytes(env);
  payload[payload.length-1]^=1;
  assert.equal(await readFuel(env),null);
  await assert.rejects(saveFuel({...env,LUKOIL_LOGIN:''},sample(),'pc'),/LUKOIL_CONFIG/);
  assert.deepEqual(await saveFuel(env,sample(),'auto'),await readFuel(env));
});

test('only normalized fields survive, free text is scrubbed and card numbers are always remasked',async()=>{
  const env=environment(), report=sample(), marker=crypto.randomUUID();
  const fake='0'.repeat(12)+'3333';
  Object.assign(report,{session:marker,saved_source:'auto',warnings:[marker,'LUKOIL_SKIPPED','LUKOIL_SKIPPED']});
  Object.assign(report.refuels[0],{id:fake,card_number:fake,cookie:marker,station:'<Test> '+fake,fuel_type:env.GPS_CACHE_KEY});
  Object.assign(report.cards[0],{number:fake,pin:marker,status:env.LUKOIL_LOGIN});
  const data=await saveFuel(env,report,'file');
  assert.equal(data.refuels[0].card_number,'•••• 3333');
  assert.equal(data.refuels[0].id,'sale-0');
  assert.equal(data.refuels[0].station,'Test ••••');
  assert.equal(data.refuels[0].fuel_type,null);
  assert.equal(data.saved_source,'file');
  assert.deepEqual(data.warnings,['LUKOIL_SKIPPED']);
  for(const s of [fake,marker,env.LUKOIL_LOGIN,env.GPS_CACHE_KEY])assert.ok(!JSON.stringify(data).includes(s));
  assert.deepEqual(await readFuel(env),data);
});

test('connector details preserve zero, negative remaining allowance, and unknown fields as null',async()=>{
  const env=environment(),report=sample();
  const card=report.cards[0];
  report.account_balance_azn=0;
  card.limits=[{fuel_type:'Diesel',period:'monthLimit',unit:'AZN',limit_value:100,spent:102.01,
    remaining:-2.01,usage_by_period:{day:0,month:102.01}}];
  const saved=await saveFuel(env,report,'pc');
  const limit=saved.cards[0].limits[0];
  assert.equal(saved.balance,0);
  assert.equal(limit.remaining,-2.01);
  assert.deepEqual(limit.usage_by_period,{day:0,week:null,month:102.01});
  assert.deepEqual(await readFuel(env),saved);
});

test('invalid input, old responses and empty imports never replace purchases',async()=>{
  const env=environment(),original=await saveFuel(env,sample(),'auto');
  for(const mutate of [
    r=>r.refuels=[],r=>r.refuels.push(r.refuels[0]),r=>r.synced_at='2026-02-31T01:00:00Z',
    r=>r.synced_at='2026-10-01T04:30:00Z',r=>r.refuels[0].amount_azn=-2,
    r=>r.refuels[0].liters=0,r=>r.refuels[0].liters=Infinity,r=>r.refuels[0].amount_azn='45.00',
    r=>r.refuels[0].occurred_at='2026-13-01',r=>r.refuels[0].card_suffix='40001',r=>r.cards[0].limits=[{unit:'USD'}],
    r=>r.cards[0].vehicle_plate='INVALID',r=>r.skipped=-1,r=>r.cards={},r=>r.warnings='warning',
  ]){
    const changed=sample();mutate(changed);
    await assert.rejects(saveFuel(env,changed,'file'),{message:'LUKOIL_FORMAT'});
  }
  for(const source of ['local','auto ',null])await assert.rejects(saveFuel(env,sample(),source),{message:'LUKOIL_FORMAT'});
  assert.deepEqual(await readFuel(env),original);
});

test('extension payload supports sparse card entries and normalizes timestamps with explicit timezone',async()=>{
  const env=environment(), s=sample().refuels[0];
  const report={refuels:[{id:s.id,liters:s.liters,amount_azn:s.amount_azn,card_suffix:'3333',
    occurred_at:'2026-11-07T09:15:00+04:00'}],cards:[{suffix:'3333',limits:[]}],
    skipped:0,synced_at:'2026-11-07T14:00:00+04:00',account_balance_azn:null};
  const data=await saveFuel(env,report,'extension');
  assert.equal(data.refuels[0].occurred_at,'2026-11-07T05:15:00.000Z');
  assert.equal(data.synced_at,'2026-11-07T10:00:00.000Z');
  assert.deepEqual(await readFuel(env),data);
});

test('slow concurrent writes cannot roll back a newer result',async()=>{
  const env=environment(), old=sample(), fresh=sample();
  fresh.synced_at='2026-11-07T10:01:00.000Z';
  let release,request;
  const pending=new Promise(resolve=>release=resolve);
  const started=new Promise(resolve=>request=resolve);
  const original=env.BUCKET.put;
  let first=true;
  env.BUCKET.put=async (...args)=>{
    if(first){first=false;request();await pending;}
    return original(...args);
  };
  const writer=saveFuel(env,old,'auto');
  await started;
  const newer=await saveFuel(env,fresh,'file');
  release();
  await assert.rejects(writer,{message:'LUKOIL_FORMAT'});
  assert.deepEqual(await readFuel(env),newer);
});

test('only a direct snapshot retains validated purchase request bounds; imports do not claim a period',async()=>{
  const r=sample(),w={from:'2026-11-01',to:'2026-11-07'};
  for(const source of ['auto','file','extension','pc']){
    const env=environment();
    await saveFuel(env,{...r,purchase_window:w},source);
    assert.deepEqual((await readFuel(env)).purchase_window,source==='auto'?w:undefined);
  }
  for(const bad of [{from:'2026-02-30',to:w.to},{from:w.to,to:w.from},{from:w.from,to:'2026-11-08'}]){
    await assert.rejects(saveFuel(environment(),{...r,purchase_window:bad},'auto'), /LUKOIL_FORMAT/);
  }
});
