import test from 'node:test';
import assert from 'node:assert/strict';
import {collectMonth, monthFile, recentMonth, dutyReport} from '../month.mjs';
import {makeGPS} from '../gps.mjs';
import {makeHandler} from '../worker.mjs';

// Synthetic UTC+04:00 fixture spanning leap day. The last day is open.
const DAY = 86_400_000, TTL = 30 * 60_000;
const NOW = Date.parse('2024-03-01T22:13:59.123Z');
const START = Date.parse('2024-02-01T20:00:00Z');
const OPEN = Date.parse('2024-03-01T20:00:00Z');
const MOVES = 'vehicles/moveStop', DAYS = 'vehicles/mileageAndMotohours';
const id = 6754301, items = [{id: String(id), name: 'private-model', plate_number: 'xx-only-fixture'}];
const iso = ms => new Date(ms).toISOString();
const bare = ms => iso(ms).replace(/(\.000)?Z$/, '');
const dates = Array.from({length: 30}, (_, i) => iso(Date.UTC(2024, 1, 2 + i)).slice(0, 10));

// Same eventId can describe an entire category. Only equal time ranges are
// duplicates. All response timestamps below omit Z, just like this provider.
function moves(from, to) {
  const events = Array.from({length: 188}, (_, i) => {
    const t = from + (1 + 180 * i) * 60_000;
    return {
      start: bare(t), end: bare(t + 300_000), duration: 300, mileage: 1.5, eventId: 7,
      address: 'private-address', latitude: 40.12, longitude: 48.34,
    };
  });
  return [
    ...events.reverse(), {...events[0]}, {...events[1], start: bare(from - 1)},
    {...events[2], end: bare(to + 60_000)}, {start: 'broken', end: bare(to)},
  ];
}

function periods(from, to) {
  const rows = [];
  for (let t = from; t < to; t += DAY) {
    const end = Math.min(t + DAY, to);
    rows.push({start: bare(t), end: bare(end), mileage: t === START ? 0 : end - t === DAY ? 32.5 : 2.25,
      motohours: 3100, idlingTime: t === START ? 0 : 210});
  }
  return [...rows.reverse(), {...rows[0]}];
}

function provider() {
  const calls = [];
  function post(path, body) {
    calls.push({path, ...body});
    const from = Date.parse(body.from), to = Date.parse(body.to);
    if (path === MOVES) return [{vehicleId: id, moves: moves(from, to)}];
    if (path === DAYS) return [{vehicleId: id, periods: periods(from, to)}];
    throw Error('unexpected fixture path');
  }
  return {calls, post};
}

async function build(post, first = NOW, roster = items) {
  let prior;
  for (let i = 0; i < 6; i++)
    prior = await collectMonth({items: roster, post, now: first + i * 1200}, prior);
  return prior;
}

test('six five-day windows cover 30 distinct Baku dates and 188 distinct UTC moves without Z', async t => {
  // Naive Date.parse without the provider-specific UTC normalization would fail.
  const before = process.env.TZ;
  process.env.TZ = 'America/New_York';
  t.after(() => { if (before == null) delete process.env.TZ; else process.env.TZ = before; });
  const {post, calls} = provider();
  let report;
  for (let i = 0; i < 6; i++) {
    report = await collectMonth({items, post, now: NOW + i * 1200}, report);
    assert.equal(report.range_start, iso(START));
    assert.equal(report.synced_at, iso(NOW));
    assert.equal(report.more, i !== 5);
    assert.equal(report.status, i !== 5 ? 'partial' : 'ok');
    assert.deepEqual(report.vehicles[0].days.map(d => d.date), dates.slice(-5 * (i + 1)));
    assert.equal(report.vehicles[0].trips.length, 188);
  }
  assert.equal(calls.length, 7);
  assert.deepEqual(calls[0], {path: MOVES, from: iso(START), to: iso(NOW), vehicleIds: [id],
    timezone: 0, isAddStoppings: false, addressFormat: '[City]'});
  calls.slice(1).forEach((query, i) => {
    assert.deepEqual(query, {path: DAYS, sampling: 86400, timezone: 0, vehicleIds: [id],
      from: iso(OPEN - (4 + 5 * i) * DAY), to: iso(i === 0 ? NOW : OPEN - (5 * i - 1) * DAY)});
  });
  const [v] = report.vehicles;
  assert.equal(v.coverage_from, iso(START));
  assert.equal(v.coverage_to, iso(NOW));
  assert.equal(v.trips_as_of, iso(NOW));
  assert.equal(new Set(v.trips.map(x => x.id)).size, 188);
  assert.deepEqual(v.days[0], {date:'2024-02-02',distance_km:0,engine_seconds:3100,idle_seconds:0});
  assert.equal(v.days.at(-1).distance_km, 2.25);
  assert.equal(v.days.reduce((sum,d) => sum + d.distance_km, 0), 28 * 32.5 + 2.25);
  assert.equal(v.trips[0].started_at, '2024-02-01T20:01:00.000Z');
  assert.equal(v.trips[0].ended_at, '2024-02-01T20:06:00.000Z');
  assert.equal(v.trips[0].moving_seconds, 300);
  assert.equal(v.trips[0].distance_km, 1.5);
  assert.doesNotMatch(JSON.stringify(report), /private-|latitude|longitude|plate_number|address|xx-only/);
});

test('fresh reports stay cached for 30 minutes, then only the open date and rollover dates refresh', async () => {
  const {post, calls} = provider();
  const report = await build(post);
  calls.length = 0;
  assert.equal(recentMonth(report, NOW - 1), false);
  assert.equal(recentMonth(report, NOW + TTL - 1), true);
  assert.deepEqual(await collectMonth({items, post, now: NOW + TTL - 1}, report), report);
  assert.equal(calls.length, 0);
  assert.equal(recentMonth(report, NOW + TTL), false);
  const updated = await collectMonth({items, post, now: NOW + TTL}, report);
  assert.equal(updated.status, 'ok');
  assert.deepEqual(updated.vehicles[0].days.map(d => d.date), dates);
  assert.deepEqual(calls.map(q => q.path), [MOVES,DAYS]);
  assert.equal(calls[1].from, iso(OPEN));
  assert.equal(calls[1].to, iso(NOW + TTL));
  calls.length = 0;
  const tomorrow = await collectMonth({items, post, now: NOW + DAY}, updated);
  assert.equal(tomorrow.status, 'ok');
  assert.deepEqual(tomorrow.vehicles[0].days.map(d => d.date), [...dates.slice(1), '2024-03-03']);
  assert.deepEqual(tomorrow.vehicles[0].days.slice(-2).map(d => d.distance_km), [32.5, 2.25]);
  assert.equal(calls[0].from, iso(START + DAY));
  assert.equal(calls[1].from, iso(OPEN));
  assert.equal(calls[1].to, iso(NOW + DAY));
  assert.equal(tomorrow.vehicles[0].trips[0].started_at, iso(START + DAY + 60_000));
});

test('a date change in Baku invalidates a report even if the 30-minute TTL has not elapsed', async () => {
  const {post} = provider();
  const beforeMidnight = OPEN + DAY - 10_000;
  const report = await build(post, beforeMidnight);
  assert.equal(recentMonth(report, beforeMidnight + 20_000), false);
  const next = await collectMonth({items, post, now: beforeMidnight + 20_000}, report);
  assert.equal(next.vehicles[0].days.at(-1).date, '2024-03-03');
  assert.equal(next.vehicles[0].days.length, 30);
});

test('malformed, incomplete or missing days never become distances of zero, including per-vehicle omissions', async () => {
  const {post} = provider();
  const irregular = (path, body) => {
    const answer = post(path, body);
    if (path === MOVES) return answer;
    for (const p of answer[0].periods) {
      if (p.start === bare(START + DAY)) p.mileage = -1;
      if (p.start === bare(START + 2 * DAY)) p.end = bare(START + 2 * DAY + 600_000);
      if (p.start === bare(START + 3 * DAY)) p.start = 'malformed';
      if (p.start === bare(START + 4 * DAY)) {
        p.motohours = null;
        p.idlingTime = -2;
      }
    }
    return answer;
  };
  const report = await build(irregular, NOW, [...items,{id:'v2'}]);
  assert.equal(report.status,'partial');
  const [present, absent] = report.vehicles;
  assert.equal(present.days.find(d => d.date === '2024-02-02').distance_km, 0);
  assert.equal(present.days.find(d => d.date === '2024-02-03').distance_km, null);
  assert.equal(present.days.some(d => ['2024-02-04','2024-02-05'].includes(d.date)),false);
  assert.equal(present.days.find(d => d.date === '2024-02-06').engine_seconds, null);
  assert.equal(present.days.find(d => d.date === '2024-02-06').idle_seconds, null);
  assert.deepEqual(absent.days, []);
  assert.deepEqual(absent.trips, []);
  assert.equal(absent.trips_as_of, null);
});

test('optional moves have a separate freshness stamp and a failure never fabricates trips', async () => {
  const {post} = provider();
  const noMoves = (path, body) => {
    if (path === MOVES) throw Error('GPS_DENIED');
    return post(path, body);
  };
  const first = await build(noMoves);
  assert.equal(first.status,'partial');
  assert.deepEqual(first.warnings, ['GPS_DENIED']);
  assert.deepEqual(first.vehicles[0].trips, []);
  assert.equal(first.vehicles[0].days.length, 30);
  const valid = await build(post);
  const staleTrips = await collectMonth({items, post:noMoves, now:NOW + DAY},valid);
  assert.equal(staleTrips.status,'partial');
  assert.equal(staleTrips.vehicles[0].trips_as_of,iso(NOW));
  assert.ok(staleTrips.vehicles[0].trips.length < 188 && staleTrips.vehicles[0].trips.length > 0);
  assert.ok(staleTrips.vehicles[0].trips.every(t => t.started_at >= iso(START + DAY)));
});

test('rejects auth and upstream failures or a mileage response for unrelated vehicles', async () => {
  for (const code of ['GPS_EXPIRED','GPS_RATE','GPS_AUTH']) {
    await assert.rejects(collectMonth({items, now:NOW, post:()=>{throw Error(code);}}), {message:code});
  }
  for (const invalid of [null, {}, [], [{vehicleId:999,periods:[]}], [{vehicleId:id,periods:{}}]]) {
    await assert.rejects(collectMonth({items,now:NOW,post:p => p === MOVES ? [] : invalid}), /GPS_FORMAT/);
  }
  await assert.rejects(collectMonth({items,now:NOW,post:p=>{
    if (p === DAYS) throw Error('GPS_NETWORK');
    return [];
  }}), /GPS_NETWORK/);
  const empty = await collectMonth({items:[],now:NOW,post:()=>assert.fail()});
  assert.deepEqual(empty.vehicles, []);
  assert.equal(empty.more, false);
});

// No network, R2 connection or production keys. Simulate whole-object replacement
// with independent copies so that a caller cannot mutate the persisted value.
function environment() {
  const values = new Map();
  return {
    GPS_CACHE_KEY:'unit-encryption-key', GPS_LOGIN:'fixture-user', GPS_PASSWORD:'fixture-pass',
    FLEET_PROBE_KEY:'unit-health', BUCKET:{
      values, failWrites:false,
      async get(name) {
        const bytes = values.get(name);
        return bytes ? {arrayBuffer: async () => bytes.slice().buffer} : null;
      },
      async put(name, value) {
        if (this.failWrites) throw Error('simulated outage');
        values.set(name, Uint8Array.from(value));
      },
    },
  };
}

test('R2 stores a single authenticated ciphertext, with new IVs and isolation by both key and account', async () => {
  const env = environment(), {values} = env.BUCKET;
  assert.equal(await monthFile({...env,BUCKET:null}),null);
  assert.equal(await monthFile({...env,GPS_CACHE_KEY:''}),null);
  const file = await monthFile(env);
  assert.equal(await file.read(),null);
  const report = await build(provider().post);
  await file.save(report);
  const first = [...values.values()][0];
  assert.doesNotMatch(new TextDecoder().decode(first), /vehicles|synced_at|fixture-|unit-encryption-key|6754301|2024-02/);
  assert.deepEqual(await file.read(),report);
  await file.save(report);
  assert.equal(values.size,1);
  const second = [...values.values()][0];
  assert.notDeepEqual(first.slice(0,12),second.slice(0,12));
  assert.deepEqual(await (await monthFile({...env})).read(),report);
  for (const key of ['GPS_CACHE_KEY','GPS_LOGIN','GPS_PASSWORD']) {
    const other = await monthFile({...env, [key]:'different'});
    assert.equal(await other.read().catch(()=>null),null);
  }
  second[second.length - 1] ^= 1;
  assert.equal(await file.read().catch(()=>null),null);
});

const origin = 'https://fleet.invalid';
const owner = {'oai-authenticated-user-id':'fixture-owner','x-fleet-view':'1',origin};
const probe = {'x-fleet-probe':'unit-health'};
const request = (headers = owner, method = 'GET') => new Request(origin + '/api/month',{method,headers});
const noFuel = () => { throw Error('unrelated service requested'); };

function mockGPS(clock) {
  const {post} = provider(), calls = [];
  const fetcher = async (url, init) => {
    const path = url.replace('https://baku.gps.az/api/v3/', '');
    calls.push({path, method:init.method, token:init.headers['X-Auth']});
    if (path === 'auth/login') return Response.json([{AuthId:'unit-session-token'}]);
    if (path === 'vehicles/find') return Response.json([{vehicleId:id,name:'10-AB-123',modelName:'private-model'}]);
    return Response.json(post(path,JSON.parse(init.body)));
  };
  return {calls, gps:makeGPS(fetcher,async()=>{},clock)};
}

test('anonymous, invalid probe and cross-origin clients cannot start a month collection', async () => {
  const env = environment(), {calls,gps} = mockGPS(()=>NOW);
  const run = makeHandler(gps,noFuel,()=>NOW);
  for (const [req, code] of [
    [request({}),401], [request({'x-fleet-probe':'wrong'}),401],
    [request({'oai-authenticated-user-id':'owner'}),403],
    [request({...owner,origin:'https://other.invalid'}),403],
    [request({...owner,'sec-fetch-site':'cross-site'}),403],
    [request(owner,'POST'),405],[new Request(origin + '/_private/fleet/rolling-30.v1'),404],
  ]) {
    const response = await run(req,env);
    assert.equal(response.status,code);
    assert.doesNotMatch(await response.text(),/vehicles|days|moves|fixture|session/);
  }
  assert.equal(calls.length,0);
  assert.equal(env.BUCKET.values.size,0);
});

test('Worker and GPS backfill through the private report endpoint; a cold Worker reads the completed R2 copy', async () => {
  let now = NOW;
  const clock = () => now;
  const env = environment(), {calls,gps} = mockGPS(clock);
  let run = makeHandler(gps,noFuel,clock);
  for (let i=1;i<=6;i++) {
    // Drop in-memory progress halfway. The R2 cursor must preserve the initial end.
    if (i===4) run = makeHandler(gps,noFuel,clock);
    const response = await run(request(probe),env);
    assert.equal(response.status,200);
    assert.match(response.headers.get('cache-control'),/no-store/);
    const data = await response.json();
    assert.equal(data.ok,true);
    assert.equal(data.more,i<6);
    assert.equal(data.stored,true);
    assert.equal(data.vehicles,1);
    assert.deepEqual(data.days,[5*i]);
    assert.deepEqual(data.mileageDays,[5*i]);
    assert.equal('km' in data,false);
    assert.deepEqual(data.moves,[188]);
    assert.doesNotMatch(JSON.stringify(data), /6754301|fixture|unit-|plate_number|10-AB-123|private-|2024-|started_at|distance_km|latitude|longitude/);
    const n = calls.length;
    const ownerData = await (await run(request(),env)).json();
    assert.equal(ownerData.vehicles[0].days.length,5*i);
    assert.equal(ownerData.vehicles[0].id,String(id));
    assert.equal(calls.length,n);
    now += 1500;
  }
  assert.deepEqual(calls.map(c=>c.path), ['auth/login','vehicles/find',MOVES,...Array(6).fill(DAYS)]);
  assert.ok(calls.every(c=>c.method==='POST'));
  assert.ok(calls.slice(1).every(c=>c.token==='unit-session-token'));
  let fetched = 0;
  const cold = makeHandler(()=>{fetched++;throw Error('GPS_NETWORK');},noFuel,clock);
  const restored = await (await cold(request(),env)).json();
  assert.equal(restored.status,'ok');
  assert.equal(restored.synced_at,iso(NOW));
  assert.deepEqual(restored.vehicles[0].days.map(d=>d.date),dates);
  assert.equal(fetched,0);
});

test('outage serves an explicitly stale cached report, rate limits retries, then refreshes', async () => {
  let now = NOW + TTL, calls = 0;
  const env = environment(), file = await monthFile(env);
  const valid = await build(provider().post);
  await file.save(valid);
  const run = makeHandler(async ({report}) => {
    if (++calls === 1) throw Error('GPS_NETWORK');
    return report({items,post:provider().post,now});
  },noFuel,()=>now);
  const response = await run(request(),env);
  assert.equal(response.status,200);
  const stale = await response.json();
  assert.equal(stale.status,'stale');
  assert.equal(stale.more,false);
  assert.equal(stale.error,'GPS_NETWORK');
  assert.equal(stale.synced_at,valid.synced_at);
  assert.deepEqual(stale.vehicles,valid.vehicles);
  assert.deepEqual(await file.read(),valid);
  now += stale.retry * 1000 - 1;
  assert.deepEqual(await (await run(request(),env)).json(),stale);
  assert.equal(calls,1);
  now += 1;
  const refreshed = await (await run(request(),env)).json();
  assert.equal(calls,2);
  assert.equal(refreshed.status,'ok');
  assert.equal(refreshed.synced_at,iso(now));
  assert.deepEqual(await file.read(),refreshed);
});

test('no stale report on access denial, expired fallback, or missing cache; upstream error details stay private', async () => {
  const env = environment(), file = await monthFile(env);
  await file.save(await build(provider().post));
  for (const [cause, age, context] of [
    ['GPS_AUTH',TTL,env],['GPS_DENIED',TTL,env],['GPS_NETWORK',DAY,env],['fixture-private',TTL,environment()],
  ]) {
    const run = makeHandler(()=>{throw Error(cause);},noFuel,()=>NOW+age);
    const response = await run(request(),context);
    assert.equal(response.status,503);
    const result = await response.json();
    assert.equal(result.error,cause.startsWith('GPS_')?cause:'GPS_NETWORK');
    assert.doesNotMatch(JSON.stringify(result),/vehicles|fixture|stage|synced_at|6754301/);
  }
});

test('simultaneous month requests cannot start duplicate provider calls', async () => {
  let release, calls = 0;
  const pending = new Promise(resolve=>{ release=resolve; });
  const env = environment();
  const run = makeHandler(async ({report})=>{
    calls++;
    await pending;
    return report({items,post:provider().post,now:NOW});
  }, noFuel,()=>NOW);
  const first = run(request(),env);
  const second = await run(request(),env);
  assert.equal(second.status,503);
  assert.equal((await second.json()).error,'BUSY');
  release();
  assert.equal((await first).status,200);
  assert.equal(calls,1);
});

test('a later refresh repairs one missing historical slice without replacing it with zeros on error', async () => {
  const {post,calls} = provider();
  const gap = START + 10 * DAY;
  const normal = (path, body) => {
    const rows = post(path,body);
    if (path === DAYS)
      rows[0].periods = rows[0].periods.filter(d => d.start !== bare(gap));
    return rows;
  };
  const missing = await build(normal);
  assert.equal(missing.more,false);
  assert.equal(missing.status,'partial');
  assert.equal(missing.vehicles[0].days.length,29);
  const error = (path,body) => {
    if (path === DAYS && body.from === iso(gap)) throw Error('GPS_NETWORK');
    return post(path,body);
  };
  const skipped = await collectMonth({items,post:error,now:NOW+TTL},missing);
  assert.equal(skipped.status,'partial');
  assert.ok(skipped.warnings.includes('GPS_GAP'));
  assert.equal(skipped.vehicles[0].days.length,29);
  calls.length = 0;
  const repaired = await collectMonth({items,post,now:NOW+2*TTL},skipped);
  assert.equal(repaired.status,'ok');
  assert.deepEqual(repaired.vehicles[0].days.map(d=>d.date),dates);
  assert.deepEqual(calls.map(c=>c.path),[MOVES,DAYS,DAYS]);
  assert.equal(calls[2].from,iso(gap));
  assert.equal(calls[2].to,iso(gap+5*DAY));
});

test('a failed R2 write does not rewind the in-memory cursor and the repaired copy persists', async () => {
  let now = NOW;
  const {post,calls} = provider();
  const env = environment(), file = await monthFile(env);
  const run = makeHandler(({report})=>report({items,post,now}),noFuel,()=>now);
  const read = async () => (await run(request(probe),env)).json();
  assert.deepEqual((await read()).days,[5]);
  env.BUCKET.failWrites = true;
  now += 1500;
  const pending = await read();
  assert.deepEqual(pending.days,[10]);
  assert.equal(pending.stored,false);
  assert.equal((await file.read()).vehicles[0].days.length,5);
  env.BUCKET.failWrites = false;
  now += 1500;
  const resumed = await read();
  assert.deepEqual(resumed.days,[15]);
  assert.equal(resumed.stored,true);
  assert.equal((await file.read()).vehicles[0].days.length,15);
  assert.equal(new Set(calls.filter(c=>c.path===DAYS).map(c=>c.from)).size,3);
  assert.equal(calls.filter(c=>c.path===MOVES).length,1);
  // A failure on the last write must also heal without a second full collection.
  for (let i=4;i<=6;i++) {
    now += 1500;
    env.BUCKET.failWrites = i===6;
    assert.deepEqual((await read()).days,[5*i]);
  }
  assert.equal((await file.read()).vehicles[0].days.length,25);
  env.BUCKET.failWrites = false;
  now += 61_000;
  const complete = await read();
  assert.deepEqual(complete.days,[30]);
  assert.equal(complete.stored,true);
  assert.equal((await file.read()).vehicles[0].days.length,30);
  assert.equal(calls.length,7);
});

test('empty slice before tracking started is confirmed by an overlapping request, never zero-filled',async()=>{
  const {post}=provider();
  let asked=false;
  async function partial(path,body){
    const to=Date.parse(body.to);
    if(path===DAYS&&to<=START+10*DAY)return [];
    const result=await post(path,body);
    if(path===DAYS){
      if(Date.parse(body.from)===START && to>START+10*DAY)asked=true;
      for(const row of result)for(const d of row.periods)
        if(Date.parse(d.start+'Z')<START+12*DAY)d.mileage=0;
    }
    return result;
  }
  let snapshot;
  for(let i=0;i<6;i++){
    snapshot=await collectMonth({items,post:partial,now:NOW},snapshot);
    if(!snapshot.more)break;
  }
  assert.ok(asked);
  assert.equal(snapshot.vehicles[0].days.length,30);
  assert.equal(snapshot.vehicles[0].days[0].distance_km,0);
});

const byShift=()=>({synced_at:iso(NOW),more:false,vehicles:[
 {id:String(id),coverage_to:iso(NOW),days:dates.slice(-2).map(date=>({date,distance_km:37,engine_seconds:15000,idle_seconds:1100}))}
]});
const overMidnight={vehicleId:String(id),start:{at:iso(OPEN-3600000+125)},end:{at:iso(OPEN+3600000+456)}};
test('real shift windows use Baku midnight, union overlaps and resume in batches',async()=>{
 const log=[];
 const shiftRun=cb=>cb({items,post:async (endpoint,q)=>{
  assert.equal(endpoint,DAYS);assert.deepEqual(q.vehicleIds,[id]);
  log.push([q.from,q.to]);
  return [{vehicleId:id,periods:[{start:q.from,end:q.to,mileage:17.2,motohours:3137,idlingTime:120}]}];
 }});
 const shifts=[overMidnight,{...overMidnight,start:{at:iso(OPEN-25000)}},{...overMidnight,vehicleId:'1234'}];
 const data=await dutyReport(byShift(),shifts,shiftRun,1);
 assert.equal(data.intervals_more,true);
 const full=await dutyReport(data,shifts,shiftRun,1);
 assert.equal(full.intervals_more,false);
 assert.equal(full.vehicles[0].days[0].shift_intervals[0].engine_seconds,3137);
 assert.equal(full.vehicles[0].days[1].shift_intervals[0].distance_km,17.2);
 assert.equal(await dutyReport(full,shifts,shiftRun),full);
 assert.deepEqual(log,[[iso(OPEN),iso(OPEN+3600000)],[iso(OPEN-3600000),iso(OPEN)]]);
 const reset=await dutyReport(full,[],shiftRun);
 assert.deepEqual(reset.vehicles[0].days[1].shift_intervals,[]);
});
test('daily summaries cannot masquerade as shift totals and provider errors leave daily totals intact',async()=>{
 const data=byShift();
 assert.equal(await dutyReport(data,[],()=>assert.fail()),data);
 const wrong=await dutyReport(data,[overMidnight],cb=>cb({items,post:()=>[{vehicleId:id,periods:periods(OPEN-DAY,OPEN+DAY)}]}));
 assert.equal(wrong.intervals_incomplete,true);
 assert.deepEqual(wrong.vehicles[0].days[1].shift_intervals,[]);
 const later=await dutyReport(wrong,[overMidnight],()=>{throw Error('offline')});
 assert.equal(later.vehicles[0].days[1].distance_km,37);
 assert.equal(later.intervals_more,false);
 assert.equal(later.intervals_incomplete,true);
});
test('a newly closed shift can refresh the unfinished provider day inside the normal TTL',async()=>{
 const {calls,post}=provider(),info=await build(post);
 calls.length=0;
 const now=NOW+60000;
 assert.equal(await collectMonth({items,post,now},info),info);
 const fresh=await collectMonth({items,post,now},info,true);
 assert.equal(fresh.synced_at,iso(now));
 const days=calls.filter(x=>x.path===DAYS);
 assert.equal(days.length,1);
 assert.equal(days[0].from,iso(OPEN));
 assert.equal(days[0].to,iso(now));
});

const bakuMidnight=s=>Date.parse(s+'T00:00:00+04:00');
function endMonthFixture({omitFirstMoves=false}={}){
 const calls=[],dec1=bakuMidnight('2026-12-01');
 return {calls,post(path,b){
   const a=Date.parse(b.from),z=Date.parse(b.to);
   assert.ok(z>a&&z-a<=30*DAY,'never exceed proven provider window');calls.push({path,a,z});
   if(path===DAYS) return [{vehicleId:id,periods:periods(a,z)}];
   assert.equal(path,MOVES);
   if(omitFirstMoves&&a===dec1)return [];
   const intervals=[];
   for(let i=0;i<65;i++){
     const s=dec1+i*DAY+360000,e=s+120000;
     if(s>=a&&e<=z)intervals.push({start:bare(s),end:bare(e),mileage:2,duration:120});
   }
   return [{vehicleId:id,moves:intervals}];
 }};
}
async function drainCalendar(provider,at,initial=null){
 let r=initial;
 for(let i=0;i<10;i++){r=await collectMonth({items,post:provider.post,now:at},r);if(!r.more)return r}
 assert.fail('calendar backfill did not complete');
}
test('cold Baku Dec 31 captures all 31 days, disjoint observed trips and no >30-day provider call',async()=>{
 const p=endMonthFixture(),at=bakuMidnight('2026-12-31')+12*3600000;
 const r=await drainCalendar(p,at),v=r.vehicles[0];
 assert.equal(r.status,'ok');assert.equal(v.days.length,31);
 assert.equal(v.days[0].date,'2026-12-01');assert.equal(v.days.at(-1).date,'2026-12-31');
 assert.equal(new Set(v.trips.map(x=>x.id)).size,31);assert.equal(v.trips.length,31);
 assert.equal(v.coverage_from,iso(bakuMidnight('2026-12-01')));
 assert.equal(p.calls.filter(c=>c.path===MOVES).length,2);assert.ok(recentMonth(r,at+5));
 const next=bakuMidnight('2027-01-01')+1200000;
 assert.equal(recentMonth(r,next),false);
 const after=await drainCalendar(p,next,r);assert.equal(after.status,'ok');
 assert.equal(after.vehicles[0].days.length,30);assert.equal(after.vehicles[0].days[0].date,'2026-12-03');
 assert.equal(after.vehicles[0].days.at(-1).date,'2027-01-01');
});
test('Baku 30→31 invalidates cache even with same start and retains verified day 1 without a second movements read',async()=>{
 const p=endMonthFixture(),at=bakuMidnight('2026-12-31')-120000,next=at+240000;
 const report=await drainCalendar(p,at);
 assert.equal(recentMonth(report,next),false);p.calls.length=0;
 const r=await drainCalendar(p,next,report);
 assert.equal(r.status,'ok');assert.equal(r.vehicles[0].days.length,31);
 assert.equal(r.vehicles[0].trips[0].started_at,iso(bakuMidnight('2026-12-01')+360000));
 assert.equal(p.calls.filter(c=>c.path===MOVES).length,1);
});
test('legacy day-31 cached range is not a complete calendar report; unavailable prefix never implies no trips',async()=>{
 const at=bakuMidnight('2026-12-31')+12*3600000,day2=iso(bakuMidnight('2026-12-02'));
 const p=endMonthFixture({omitFirstMoves:true}),r=await drainCalendar(p,at),v=r.vehicles[0];
 assert.equal(r.status,'partial');assert.equal(v.days.length,31);assert.equal(v.trips.length,30);
 assert.equal(v.coverage_from,day2);
 const legacy={...r,status:'ok',range_start:day2,vehicles:[{...v,days:v.days.slice(1)}]};
 assert.equal(recentMonth(legacy,at+5),false);
 const p2=endMonthFixture(),repaired=await drainCalendar(p2,at+5,legacy);
 assert.equal(repaired.vehicles[0].days.length,31);assert.equal(repaired.vehicles[0].trips.length,31);
 assert.equal(repaired.status,'ok');
});
