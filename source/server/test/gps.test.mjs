import test from 'node:test';
import assert from 'node:assert/strict';
import { makeGPS, trackOf } from '../gps.mjs';
import { sessionCache } from '../session.mjs';

const credentials = {login: 'gps-test-user', password: 'unit-password-private'};
const token = 'unit-session-private';
const epoch = Date.parse('2026-04-04T08:30:00Z');
const minute = 60_000;
const iso = t => new Date(t).toISOString();
const fix = (t, props = {}) => ({
  latitude: '40.1', longitude: '48.5', speed: '17', deviceTime: iso(t), ...props,
});
const latest = (id, t, props = {}) => ({
  vehicleId: id, latitude: '40.1', longitude: '48.5', speed: '17',
  recordTime: iso(t), receiveTime: iso(t + 3000), state: 4, ...props,
});
const car = (id = 12) => ({vehicleId: id, name: 'Auto 00 aa 123', modelName: 'Van'});
const status = code => new Response('private-provider-error-body', {status: code});

// Simulate the documented API with an injected fetch and a virtual clock.
// The test never passes data to the real fetch implementation.
function fixture(patch = {}, start = epoch) {
  let now = start;
  const calls = [];
  const handlers = {
    'auth/login': () => ({AuthId: token}),
    'vehicles/find': () => [car()],
    'vehicles/getlastdata': () => [latest(12, start - 3000)],
    terminalMessages: () => ({messages: [fix(start - 5000), fix(start - 3000)]}),
    ...patch,
  };
  const fetcher = async (url, options) => {
    const path = url.replace('https://baku.gps.az/api/v3/', '');
    const call = {
      url, path, time: now, method: options.method, redirect: options.redirect,
      headers: new Headers(options.headers), body: JSON.parse(options.body),
    };
    calls.push(call);
    const reply = await handlers[path](call);
    return reply instanceof Response ? reply : Response.json(reply);
  };
  const gps = makeGPS(fetcher, async ms => { now += ms; }, () => now);
  return {
    calls, handlers, advance: ms => { now += ms; },
    count: path => calls.filter(c => c.path === path).length,
    run: extras => gps({...credentials, ...extras}),
  };
}

test('v3 uses one signed batch with numeric roster IDs, paced requests and a one-hour history window', async () => {
  const f = fixture();
  const snapshot = await f.run();
  assert.deepEqual(f.calls.map(c => c.path),
    ['auth/login', 'vehicles/find', 'vehicles/getlastdata', 'terminalMessages']);
  for (const [i, c] of f.calls.entries()) {
    assert.equal(c.url, 'https://baku.gps.az/api/v3/' + c.path);
    assert.equal(c.method, 'POST');
    assert.equal(c.redirect, 'manual');
    assert.equal(c.headers.get('content-type'), 'application/json');
    assert.equal(c.headers.get('x-auth'), i ? token : null);
    if (i) assert.ok(c.time - f.calls[i - 1].time >= 500);
  }
  assert.deepEqual(f.calls[0].body, credentials);
  assert.deepEqual(f.calls[2].body, {vehiclesIds: [12], includeSensors: true});
  const history = f.calls[3].body;
  assert.equal(history.vehicleId, 12);
  assert.equal(Date.parse(history.to) - Date.parse(history.from), 60 * minute);
  assert.equal(snapshot.vehicles[0].track.length, 2);
  assert.equal(snapshot.vehicles[0].position.recorded_at, iso(epoch - 3000));
  assert.deepEqual(snapshot.warnings, []);
});

test('roster, login and unchanged history are reused, while live coordinates are refreshed', async () => {
  const f = fixture({'auth/login': () => [{AuthId: token}]});
  await f.run();
  f.advance(minute);
  const second = await f.run();
  assert.equal(f.count('auth/login'), 1);
  assert.equal(f.count('vehicles/find'), 1);
  assert.equal(f.count('terminalMessages'), 1);
  assert.equal(f.count('vehicles/getlastdata'), 2);
  assert.equal(second.vehicles[0].track.length, 2);
  f.advance(5 * minute);
  f.handlers['vehicles/getlastdata'] = () => [latest(12, epoch + 6 * minute)];
  const third = await f.run();
  assert.equal(f.count('vehicles/find'), 2);
  assert.equal(f.count('terminalMessages'), 2);
  assert.equal(f.count('auth/login'), 1);
  assert.equal(third.vehicles[0].track.at(-1).recorded_at, iso(epoch + 6 * minute));
  f.advance(61 * minute);
  await f.run();
  assert.equal(f.count('auth/login'), 2);
});

test('history 403 still returns current positions by ID and excludes private fields and other vehicles', async () => {
  const f = fixture({
    'vehicles/find': () => ({vehicles: [
      {...car(15), name: '00BB456', sim1: 'hidden-sim', imei: 'hidden-imei'},
      {...car('12'), parentName: 'hidden-client'}, car(12),
    ]}),
    'vehicles/getlastdata': () => [
      latest(15, epoch - minute, {latitude: 44, address: '<br/>Unit Street 4', vehicleGuid: 'hidden-guid'}),
      latest(999, epoch, {latitude: 80}),
      latest(12, epoch - 2 * minute, {vehicleNumber: '00BB456', sensors: ['hidden-sensors']}),
    ],
    terminalMessages: () => status(403),
  });
  const result = await f.run();
  assert.deepEqual(f.calls[2].body.vehiclesIds.slice().sort(), [12, 15]);
  assert.deepEqual(result.vehicles.map(c => [c.id, c.plate_number, c.position.latitude]), [
    ['12', '00-AA-123', 40.1], ['15', '00-BB-456', 44],
  ]);
  assert.equal(result.vehicles[0].position.is_fresh, true);
  assert.deepEqual(result.warnings, ['GPS_DENIED']);
  assert.equal(result.vehicles[1].position.address, 'Unit Street 4');
  assert.equal(result.vehicles[1].track[0].address, undefined);
  for (const forbidden of [token, credentials.login, credentials.password, 'hidden-', 'private-provider-error-body']) {
    assert.ok(!JSON.stringify(result).includes(forbidden));
  }
});

test('missing permission for latest positions still allows valid terminal history', async () => {
  const f = fixture({
    'vehicles/getlastdata': () => status(403),
    terminalMessages: () => [{messages: [fix(epoch - minute, {speed: 0}), fix(epoch - 2 * minute)]}],
  });
  const result = await f.run();
  assert.deepEqual(result.warnings, ['GPS_LAST']);
  assert.deepEqual(result.vehicles[0].position, {
    latitude: 40.1, longitude: 48.5, speed_kmh: 0, recorded_at: iso(epoch - minute), is_fresh: true,
  });
  assert.equal(result.vehicles[0].track.length, 2);
});

test('both reads denied: no synthetic fix, and a cached fix is marked stale', async () => {
  const f = fixture({'vehicles/getlastdata': () => status(403), terminalMessages: () => status(403)});
  const first = await f.run();
  assert.equal(first.vehicles[0].position, null);
  assert.deepEqual(first.vehicles[0].track, []);
  assert.ok(first.warnings.length);
  f.handlers['vehicles/getlastdata'] = () => [latest(12, epoch)];
  const second = await f.run();
  assert.equal(second.vehicles[0].position.is_fresh, true);
  f.handlers['vehicles/getlastdata'] = () => status(403);
  const third = await f.run();
  assert.deepEqual(third.vehicles[0].position, {...second.vehicles[0].position, is_fresh: false});
});

test('freshness uses device record time, not receive time, and respects offline states', async () => {
  for (const [age, state, expected] of [[2, 0, false], [2, 1, false], [2, 3, true], [65, 4, false]]) {
    const f = fixture({
      'vehicles/getlastdata': () => [latest(12, epoch - age * minute, {receiveTime: iso(epoch), state})],
      terminalMessages: () => ({messages: []}),
    });
    const vehicle = (await f.run()).vehicles[0];
    assert.equal(vehicle.position.is_fresh, expected);
    assert.equal(vehicle.position.recorded_at, iso(epoch - age * minute));
    if (age > 60) {
      assert.equal(f.count('terminalMessages'), 0);
      assert.deepEqual(vehicle.track, []);
    }
  }
  for (const [age, expected] of [[0, true], [10 * minute, true], [10 * minute + 1, false], [-1, false]]) {
    assert.equal(trackOf({messages: [fix(epoch - age)]}, epoch).position?.is_fresh ?? false, expected);
  }
});

test('track parser drops bad coordinates, timestamps outside the window and malformed device values', () => {
  const rows = [
    null, {}, fix(epoch, {latitude: ' '}), fix(epoch, {longitude: true}),
    fix(epoch, {latitude: 0, longitude: 0}), fix(epoch, {latitude: -90.001}),
    fix(epoch, {longitude: 180.001}), fix(epoch, {longitude: 'Infinity'}),
    fix(epoch, {deviceTime: '2026-04-04T08:25:00'}), fix(epoch, {deviceTime: 'bad'}),
    fix(epoch - 60 * minute - 1), fix(epoch + 3 * minute),
  ];
  assert.deepEqual(trackOf({messages: rows}, epoch), {position: null, track: []});
  assert.throws(() => trackOf({messages: 'invalid'}, epoch), /GPS_FORMAT/);
  const rec = trackOf({messages: [
    fix(epoch, {deviceTime: null, serverTime: '2026-04-04T12:29:00+04:00', speed: -1}),
  ]}, epoch);
  assert.equal(rec.position.recorded_at, iso(epoch - minute));
  assert.equal(rec.position.speed_kmh, null);
});

test('history is sorted, deduplicated and bounded to 260 points without stitching a long gap', () => {
  const rows = Array.from({length: 400}, (_, i) => fix(epoch - i * 1000));
  const result = trackOf([
    {messages: [fix(epoch - 20 * minute), ...rows]},
    {messages: [fix(epoch, {speed: 9})]},
  ], epoch);
  assert.equal(result.track.length, 260);
  assert.equal(result.track[0].recorded_at, iso(epoch - 399000));
  assert.equal(result.track.at(-1).recorded_at, iso(epoch));
  assert.equal(result.position.speed_kmh, 9);
  for (let i = 1; i < result.track.length; i++) {
    assert.ok(result.track[i - 1].recorded_at < result.track[i].recorded_at);
  }
});

test('empty roster makes no tracking requests and invalid inputs do not start an auth loop', async () => {
  const f = fixture({'vehicles/find': () => []});
  await assert.rejects(f.run({password: ''}), /GPS_CONFIG/);
  assert.equal(f.calls.length, 0);
  assert.deepEqual((await f.run()).vehicles, []);
  assert.equal(f.calls.length, 2);
  for (const [statusCode, error] of [[401, /GPS_AUTH/], [403, /GPS_DENIED/], [429, /GPS_RATE/]]) {
    const denied = fixture({'auth/login': () => status(statusCode)});
    await assert.rejects(denied.run(), error);
    assert.equal(denied.calls.length, 1);
  }
  const provider = fixture({'vehicles/getlastdata': () => status(429)});
  await assert.rejects(provider.run(), /GPS_RATE/);
  assert.equal(provider.count('terminalMessages'), 0);
  assert.equal(provider.count('auth/login'), 1);
});

test('an expired bearer is evicted once and a new login is deferred until the next run', async () => {
  const saves = [];
  let saved = {login: credentials.login, token, until: epoch + minute};
  const cache = {
    async read() { return saved; },
    async save(session) { saved = session; saves.push(session); },
  };
  const f = fixture({'vehicles/find': () => status(401)});
  await assert.rejects(f.run({cache}), /GPS_EXPIRED/);
  assert.deepEqual(saves, [null]);
  assert.equal(f.count('auth/login'), 0);
  f.handlers['vehicles/find'] = () => [car()];
  await f.run({cache});
  assert.equal(f.count('auth/login'), 1);
  assert.equal(saved.token, token);
});

const origin = 'https://fleet.invalid';
const env = {GPS_LOGIN: credentials.login, GPS_PASSWORD: credentials.password, GPS_CACHE_KEY: 'unit-encryption-key'};
function memoryCache() {
  const entries = new Map();
  return {
    entries,
    async put(req, res) { entries.set(req.url, res); },
    async match(req) { return entries.get(req.url)?.clone(); },
    async delete(req) { return entries.delete(req.url); },
  };
}

test('sessionCache reuses the encrypted token across instances with no plaintext in URL or body', async () => {
  const storage = memoryCache();
  assert.equal(await sessionCache(origin, {}, storage), null);
  assert.equal(await sessionCache(origin, env, null), null);
  const now = Date.now();
  await fixture({}, now).run({cache: await sessionCache(origin, env, storage)});
  assert.equal(storage.entries.size, 1);
  const [[url, response]] = storage.entries;
  assert.equal(url, origin + '/_private/gps-session');
  const bytes = await response.clone().text();
  for (const forbidden of [token, env.GPS_LOGIN, env.GPS_PASSWORD, env.GPS_CACHE_KEY]) {
    assert.ok(!bytes.includes(forbidden));
  }
  const next = fixture({}, now + minute);
  await next.run({cache: await sessionCache(origin, env, storage)});
  assert.equal(next.count('auth/login'), 0);
  assert.equal(next.calls[0].headers.get('x-auth'), token);
});

test('sessionCache treats credential rotation, expiry, tampering and cache outages as misses', async () => {
  const storage = memoryCache();
  const cache = await sessionCache(origin, env, storage);
  assert.equal(await cache.read(), null);
  const session = {login: env.GPS_LOGIN, token, until: Date.now() + 10 * minute};
  await cache.save(session);
  assert.deepEqual(await cache.read(), session);
  for (const field of Object.keys(env)) {
    const rotated = await sessionCache(origin, {...env, [field]: 'changed'}, storage);
    assert.equal(await rotated.read(), null);
  }
  const [[url, res]] = storage.entries;
  const altered = new Uint8Array(await res.clone().arrayBuffer());
  altered[altered.length - 1] ^= 1;
  storage.entries.set(url, new Response(altered));
  assert.equal(await cache.read(), null);
  await cache.save({...session, until: Date.now() - 1});
  assert.equal(await cache.read(), null);
  await cache.save(null);
  assert.equal(storage.entries.size, 0);
  const fail = async () => { throw Error('unavailable cache'); };
  const unavailable = await sessionCache(origin, env, {match: fail, put: fail, delete: fail});
  await unavailable.save(session);
  assert.equal(await unavailable.read(), null);
  await unavailable.save(null);
});

test('a large fleet keeps the batch coordinates when the history polling budget is exhausted', async () => {
  const count = 60;
  const cars = Array.from({length: count}, (_, i) => ({vehicleId: i + 1, name: 'Vehicle ' + (i + 1)}));
  const f = fixture({
    'vehicles/find': () => cars,
    'vehicles/getlastdata': () => cars.map(c => latest(c.vehicleId, epoch - minute)),
    terminalMessages: () => ({messages: []}),
  });
  const result = await f.run();
  assert.equal(result.vehicles.length, count);
  assert.ok(result.vehicles.every(car => car.position?.is_fresh));
  assert.equal(f.count('vehicles/getlastdata'), 1);
  assert.ok(f.count('terminalMessages') < count);
  assert.ok(Date.parse(result.synced_at) - epoch < 24_000);
});

test('roster and previous fixes are isolated across logins even if IDs collide', async () => {
  const f = fixture();
  await f.run();
  f.handlers['vehicles/find'] = () => [{vehicleId: 12, name: '00-AB-456'}];
  f.handlers['vehicles/getlastdata'] = () => [];
  f.handlers.terminalMessages = () => ({messages: []});
  const result = await f.run({login: 'other-unit-login'});
  assert.equal(f.count('auth/login'), 2);
  assert.equal(f.count('vehicles/find'), 2);
  assert.equal(result.vehicles[0].plate_number, '00-AB-456');
  assert.equal(result.vehicles[0].position, null);
  assert.deepEqual(result.vehicles[0].track, []);
});

test('malformed provider responses yield controlled errors or use the independent source', async () => {
  await assert.rejects(fixture({'vehicles/find': () => ({wrong: []})}).run(), /GPS_FORMAT/);
  const disconnected = fixture({'auth/login': () => { throw Error('private-provider-error-body'); }});
  await assert.rejects(disconnected.run(), {message: 'GPS_NETWORK'});
  const brokenLatest = fixture({'vehicles/getlastdata': () => new Response('broken')});
  const recovered = await brokenLatest.run();
  assert.deepEqual(recovered.warnings, ['GPS_LAST']);
  assert.equal(recovered.vehicles[0].position.recorded_at, iso(epoch - 3000));
  const brokenHistory = fixture({terminalMessages: () => [{messages: null}]});
  const snapshot = await brokenHistory.run();
  assert.ok(snapshot.warnings.includes('GPS_FORMAT'));
  assert.equal(snapshot.vehicles[0].position.is_fresh, true);
});

test('one history 403 pauses only history for five minutes and automatically retries later', async () => {
  const f = fixture({
    'vehicles/find': () => [car(12), {...car(15), name: '00-AB-456'}],
    'vehicles/getlastdata': () => [latest(12, epoch), latest(15, epoch)],
    terminalMessages: () => status(403),
  });
  const first = await f.run();
  assert.equal(f.count('terminalMessages'), 1);
  assert.deepEqual(first.warnings, ['GPS_DENIED']);
  f.advance(minute);
  f.handlers['vehicles/getlastdata'] = () => [latest(12, epoch + minute), latest(15, epoch + minute)];
  const next = await f.run();
  assert.equal(f.count('terminalMessages'), 1);
  assert.equal(f.count('vehicles/getlastdata'), 2);
  assert.deepEqual(next.warnings, ['GPS_DENIED']);
  assert.ok(next.vehicles.every(v => v.position.recorded_at === iso(epoch + minute)));
  f.advance(5 * minute);
  f.handlers.terminalMessages = () => ({messages: [fix(epoch), fix(epoch + minute)]});
  const restored = await f.run();
  assert.equal(f.count('terminalMessages'), 3);
  assert.deepEqual(restored.warnings, []);
  assert.ok(restored.vehicles.every(v => v.track.length === 2));
});

test('a history denial for one login does not suppress history for another login', async () => {
  const f = fixture({terminalMessages: () => status(403)});
  await f.run();
  f.handlers.terminalMessages = () => ({messages: [fix(epoch - 5000), fix(epoch - 3000)]});
  const second = await f.run({login: 'other-unit-login'});
  assert.equal(f.count('terminalMessages'), 2);
  assert.deepEqual(second.warnings, []);
  assert.equal(second.vehicles[0].track.length, 2);
});

test('malformed rows and stale duplicates do not hide the latest valid fix in the batch', async () => {
  const f = fixture({
    'vehicles/getlastdata': () => [
      null, {}, latest(12, epoch - minute), latest(12, epoch - 20 * minute, {latitude: 25}),
      latest(12, epoch, {longitude: 'bad'}), null,
    ],
    terminalMessages: () => status(403),
  });
  const [v] = (await f.run()).vehicles;
  assert.equal(v.position.recorded_at, iso(epoch - minute));
  assert.equal(v.position.latitude, 40.1);
  assert.equal(v.position.is_fresh, true);
});

test('late batch and history cannot replace a newer saved fix or roll its track back', async () => {
  const f = fixture();
  const [before] = (await f.run()).vehicles;
  f.advance(minute);
  f.handlers['vehicles/getlastdata'] = () => [latest(12, epoch - 20 * minute, {latitude: 25})];
  f.handlers.terminalMessages = () => ({messages: [fix(epoch - 15 * minute)]});
  const [after] = (await f.run()).vehicles;
  assert.equal(after.position.recorded_at, before.position.recorded_at);
  assert.equal(after.position.latitude, before.position.latitude);
  assert.deepEqual(after.track, before.track);
  f.advance(11 * minute);
  const [stale] = (await f.run()).vehicles;
  assert.equal(stale.position.recorded_at, before.position.recorded_at);
  assert.equal(stale.position.is_fresh, false);
  f.handlers['vehicles/getlastdata'] = () => [latest(12, epoch + 12 * minute, {latitude: 42})];
  const [recovered] = (await f.run()).vehicles;
  assert.equal(recovered.position.latitude, 42);
  assert.equal(recovered.position.is_fresh, true);
});

test('redirects never carry the login or token to another host',async()=>{
  const f=fixture({'auth/login':()=>new Response(null,{status:307,headers:{Location:'https://else.invalid/'}})});
  await assert.rejects(f.run(),/GPS_NETWORK/);
  assert.equal(f.calls.length,1);
});

test('four-second live checks append real fixes without reloading each hour-long track per tick',async()=>{
  let t=epoch;
  const f=fixture({
    'vehicles/getlastdata':()=>[latest(12,t)],
    terminalMessages:()=>({messages:[fix(epoch-10000),fix(epoch)]})
  });
  const first=await f.run();
  for(let i=1;i<=8;i++){
    f.advance(4000);t+=4000;
    const [v]=(await f.run()).vehicles;
    assert.equal(v.position.recorded_at,iso(t));
    assert.equal(v.track.length,2+i);
    assert.equal(v.track.at(-2).recorded_at,iso(t-4000));
    assert.equal(v.track.at(-1).recorded_at,v.position.recorded_at);
  }
  assert.equal(first.vehicles[0].track.length,2);
  assert.equal(f.count('vehicles/getlastdata'),9);
  assert.equal(f.count('terminalMessages'),1);
  assert.equal(f.count('auth/login'),1);
  f.advance(4000);
  assert.equal((await f.run()).vehicles[0].track.length,10);
  // A corrected point with the same timestamp replaces its prior coordinates.
  f.handlers['vehicles/getlastdata']=()=>[latest(12,t,{latitude:41})];
  f.advance(4000);
  const updated=(await f.run()).vehicles[0];
  assert.equal(updated.track.at(-1).latitude,41);
  assert.equal(updated.track.length,10);
  f.advance(minute);t+=minute;
  const lateHistory=(await f.run()).vehicles[0];
  assert.equal(f.count('terminalMessages'),2);
  assert.equal(lateHistory.track.length,11);
  assert.equal(lateHistory.track.at(-2).latitude,41);
  assert.equal(lateHistory.track.at(-1).recorded_at,iso(t));
});

test('overlapping monthly and live reads respect the provider pause',async()=>{
  const f=fixture();
  await f.run();
  await Promise.all([f.run(),f.run({report:({post})=>post('vehicles/find',{})})]);
  assert.equal(f.calls.length,6);
  for(let i=1;i<f.calls.length;i++)assert.ok(f.calls[i].time-f.calls[i-1].time>=500);
});

test('matching batch and history merge telemetry by UTC instant, preserving the batch fix, state and course', async () => {
  const f = fixture({
    'vehicles/getlastdata': () => [latest(12, epoch, {
      recordTime:'2026-04-04T12:30:00+04:00', receiveTime:iso(epoch + 1000),
      state:3, course:0, speed:0, address:'<br/>Bakı&nbsp; <b>Unit 2</b>',
      geozones:[{id:123,name:'Warehouse <br/> A'}, {name:'Warehouse A'}, null],
      sensors:[{name:'Зажигание',isValid:true,displayValue:'0'}, {name:'Power',isValid:true,displayValue:'13,14 В'}],
    })],
    terminalMessages: () => ({messages:[fix(epoch, {
      latitude:42, course:223, speed:5, serverTime:iso(epoch + 2000),
      altitude:-23.5, voltage:13141, satellites:18, lbsCorrectedCoords:false,
    })]}),
  });
  const point={
    latitude:40.1, longitude:48.5, speed_kmh:0, recorded_at:iso(epoch), course_deg:0,
    received_at:iso(epoch+1000), altitude_m:-23.5, voltage_mv:13141, satellites:18, lbs_corrected:false,
  };
  const expected={
    ...point, is_fresh:true, state:3, address:'Bakı Unit 2', geozones:['Warehouse A'],
    sensors:[{name:'Зажигание',value:'0'}, {name:'Power',value:'13,14 В'}],
  };
  for(let i=0;i<2;i++){
    const [v]=(await f.run()).vehicles;
    assert.deepEqual(v.position,expected);
    assert.deepEqual(v.track,[point]);
    f.advance(4000);
  }
  assert.equal(f.count('terminalMessages'),1);
  f.handlers['vehicles/getlastdata']=()=>[latest(12,epoch+4000,{state:4})];
  const [next]=(await f.run()).vehicles;
  assert.equal(next.track.length,2);
  assert.deepEqual(next.track[0],point);
  for(const field of ['satellites','altitude_m','course_deg','lbs_corrected','voltage_mv','address','geozones','sensors']){
    assert.ok(!(field in next.position),field);
    assert.ok(!(field in next.track.at(-1)),field);
  }
});

test('newer terminal readings have no state or sensor labels borrowed from an earlier batch',async()=>{
  const f=fixture({
    'vehicles/getlastdata':()=>[latest(12,epoch-1000,{
      state:1,address:'Old place',sensors:[{name:'Power',displayValue:'12 V',isValid:true}],
    })],
    terminalMessages:()=>({messages:[fix(epoch,{
      course:360,satellites:0,altitude:0,voltage:0,serverTime:iso(epoch),lbsCorrectedCoords:true,
      parameters:{internal:'private-field'}, photoCount:2,
    })]}),
  });
  const [v]=(await f.run()).vehicles;
  const point={latitude:40.1,longitude:48.5,speed_kmh:17,recorded_at:iso(epoch),
    course_deg:360,altitude_m:0,satellites:0,voltage_mv:0,received_at:iso(epoch),lbs_corrected:true};
  assert.deepEqual(v.track,[point]);
  assert.deepEqual(v.position,{...point,is_fresh:true});
});

test('only whitelisted valid sensor readings and bounded plain location labels leave the server',async()=>{
  const f=fixture({
    'vehicles/getlastdata':()=>[latest(12,epoch,{
      state:6,course:361,address:'<script>hidden-script</script><img src="hidden-image"> Depot '+
        'hidden@example.invalid +994555555555 '+ 'a'.repeat(500),
      geozones:[{id:'hidden-id',name:'<b>Warehouse</b>'}, {name:''}, {name:{field:'hidden-zone'}}],
      sensors:[
        {name:'Power',displayValue:'<b>13.1 V</b>',rawValue:'hidden-reading',isValid:true,unit:'hidden-unit'},
        {name:'Температура',displayValue:'-4 °C',isValid:true},
        {name:'Уровень топлива',displayValue:'82 %',isValid:true},
        {name:'Зажигание',displayValue:'1',isValid:false},
        {name:'Power',displayValue:'hidden-name',isValid:true},
        {name:'Power',displayValue:'123456789012345',isValid:true},
        {name:'Power',rawValue:5,isValid:true},
        {name:'Driver',displayValue:'hidden-driver',isValid:true},
        {name:'Power hidden-id',displayValue:'14 V',isValid:true},
        {name:'IMEI',displayValue:'123456789012345',isValid:true}, null,
      ],
    })],
    terminalMessages:()=>({messages:[fix(epoch,{
      satellites:-1,altitude:'NaN',course:-2,voltage:-1,lbsCorrectedCoords:'true',
    })]}),
  });
  const data=await f.run(), pos=data.vehicles[0].position;
  assert.deepEqual(pos.sensors,[{name:'Power',value:'13.1 V'},{name:'Температура',value:'-4 °C'},
    {name:'Уровень топлива',value:'82 %'}]);
  assert.deepEqual(pos.geozones,['Warehouse']);
  assert.ok(pos.address.startsWith('Depot') && pos.address.length<=200);
  assert.doesNotMatch(JSON.stringify(data),/hidden|123456789012345|994555555555|[<>]/);
  for(const name of ['state','satellites','altitude_m','course_deg','voltage_mv','lbs_corrected']){
    assert.ok(!(name in pos),name);
  }
});

test('ignition uses confirmed input 239 only on protocol 61, and valid live ignition takes priority', async () => {
  for (const [raw,expected] of [[0,false],['0',false],[1,true],['1',true],['on',undefined],[false,undefined],[2,undefined]]) {
    const row=fix(epoch,{protocolType:61,parameters:{io_239:raw}});
    assert.equal(trackOf({messages:[row]},epoch).position.ignition,expected);
    assert.equal(trackOf({messages:[{...row,protocolType:62}]},epoch).position.ignition,undefined);
  }
  for(const [name,value,valid,expected] of [
    ['Зажигание (0)','Выкл.',true,false],['Зажигание (0)','Вкл.',true,true],
    ['Зажигание (1)','Вкл.',true,undefined],['Power','Вкл.',true,undefined],
    ['Зажигание (0)','Вкл.',false,undefined],
  ]) {
    const f=fixture({
      'vehicles/getlastdata':()=>[latest(12,epoch,{sensors:[{name,displayValue:value,isValid:valid}]})],
      terminalMessages:()=>({messages:[fix(epoch,expected===undefined?{}:
        {protocolType:61,parameters:{io_239:expected?0:1}})]}),
    });
    const [v]=(await f.run()).vehicles;
    assert.equal(v.position.ignition,expected);
    assert.equal(v.track[0].ignition,expected);
  }
});

test('one Baku calendar day collects all fragments with exact bounds, telemetry and no invented points',async()=>{
  const from=Date.parse('2026-04-02T20:00:00Z'), end=from+86400000;
  const changes=[
    fix(from-1),fix(from,{protocolType:61,parameters:{io_239:'0',hidden:'secret'}}),
    fix(from+minute,{altitude:-15,course:0,satellites:0,voltage:13141,serverTime:iso(from+minute+2000)}),
    fix(from+3600000*6),fix(end-1,{protocolType:61,parameters:{io_239:'1'}}),fix(end),
  ];
  const f=fixture({terminalMessages:()=>[
    {vehicleId:99,messages:[fix(from+2*minute)]},
    {vehicleId:12,messages:[...changes,{...fix(from+4*minute),vehicleId:99}]},
  ]});
  const data=await f.run({day:{date:'2026-04-03',vehicle:'12'}});
  assert.equal(data.date,'2026-04-03');
  assert.equal(data.vehicle_id,'12');
  assert.ok(Number.isFinite(Date.parse(data.synced_at)));
  assert.deepEqual(data.track.map(p=>p.recorded_at),changes.slice(1,-1).map(p=>p.deviceTime));
  assert.equal(data.track[0].ignition,false);
  assert.equal(data.track.at(-1).ignition,true);
  assert.deepEqual(data.track.map(p=>!!p.gap_before),[false,false,true,true]);
  assert.deepEqual(data.track[1],{latitude:40.1,longitude:48.5,speed_kmh:17,
    altitude_m:-15,course_deg:0,satellites:0,voltage_mv:13141,recorded_at:iso(from+minute),
    received_at:iso(from+minute+2000)});
  assert.doesNotMatch(JSON.stringify(data),/secret|parameters|AuthId|address|plate|sensors/);
  const calls=f.calls.filter(c=>c.path==='terminalMessages');
  assert.equal(calls.length,4);
  assert.equal(calls[0].body.from,iso(from));
  assert.equal(calls.at(-1).body.to,iso(end-1));
  assert.equal(f.count('vehicles/getlastdata'),0);
  for(const [i,c] of calls.entries()){
    assert.equal(c.body.vehicleId,12);
    if(i)assert.ok(c.time-calls[i-1].time>=500);
  }
});

test('calendar range ends at the query time today; invalid date and unrelated IDs never request terminal data',async()=>{
  const f=fixture({terminalMessages:()=>({messages:[]})});
  for(const vehicle of ['first','999','https://invalid.invalid/']){
    await assert.rejects(f.run({day:{date:'2026-04-04',vehicle}}),/GPS_VEHICLE/);
  }
  for(const date of ['2026-04-05','2026-02-29','bad']){
    await assert.rejects(f.run({day:{date,vehicle:'12'}}),/GPS_DATE/);
  }
  assert.equal(f.count('terminalMessages'),0);
  const data=await f.run({day:{date:'2026-04-04',vehicle:'first',probe:true}});
  assert.equal(data.vehicle_id,'12');
  assert.deepEqual(data.track,[]);
  const calls=f.calls.filter(c=>c.path==='terminalMessages');
  assert.equal(calls[0].body.from,'2026-04-03T20:00:00.000Z');
  assert.ok(Date.parse(calls.at(-1).body.to)<=calls.at(-1).time);
  assert.equal(calls.length,3);
});

test('daily compression retains both sides of ignition, stop and gap while limiting a dense trace',async()=>{
  const start=Date.parse('2026-04-02T20:00:00Z');
  const times=Array.from({length:5000},(_,i)=>start+i*1000+(i>=4200?20*minute:0));
  const f=fixture({terminalMessages:({body})=>({messages:body.from!==iso(start)?[]:times.map((t,i)=>fix(t,{
    protocolType:61,parameters:{io_239:i<1234?0:1},speed:i<3187?34:0,
  }))})});
  const {track}=await f.run({day:{date:'2026-04-03',vehicle:'12'}});
  assert.equal(track.length,2400);
  const saved=new Set(track.map(p=>p.recorded_at));
  for(const i of [0,1233,1234,3186,3187,4199,4200,4999])assert.ok(saved.has(iso(times[i])),String(i));
  assert.equal(track.find(p=>p.gap_before).recorded_at,iso(times[4200]));
});

test('concurrent cold day and live polls share one login and directory and respect call spacing',async()=>{
  const f=fixture();
  const [day,live]=await Promise.all([f.run({day:{vehicle:'12',date:'2026-04-03'}}),f.run()]);
  assert.equal(f.count('auth/login'),1);
  assert.equal(f.count('vehicles/find'),1);
  assert.deepEqual(day.track,[]);
  assert.equal(live.vehicles[0].position.is_fresh,true);
  for(let i=1;i<f.calls.length;i++)assert.ok(f.calls[i].time-f.calls[i-1].time>=500);
});
