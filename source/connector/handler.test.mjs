import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReport } from '../server/fuel.mjs';
import { createHandler, HOST, PORT, ORIGIN } from './handler.mjs';

// No listening socket, no outbound requests. Both ends are synthetic.
const credentials = {login: 'unit-user', password: 'unit-pass-secret'};
const number = '0000000000001234';
const sample = [
  'Card number;Station;Product;Transaction ID;Date;Quantity;Sale amount;Plate',
  number + ';Station 2;Diesel;T-100;07-11-2026 09:15;27,2727;30;00-AB-234',
].join('\n');

function mock(read = () => parseReport(sample)) {
  const calls = [];
  let now = 0;
  const handler = createHandler(credentials, async args => {
    calls.push(args);
    return read();
  }, () => now);
  async function request(overrides = {}, extra = {}) {
    const headers = {origin: ORIGIN, host: HOST + ':' + PORT, 'x-dewalla-fleet': '1', ...extra};
    const req = {headers, socket: {remoteAddress: HOST}, method: 'GET', url: '/report', ...overrides};
    const result = {};
    await handler(req, {
      writeHead(status, headers) { Object.assign(result, {status, headers}); },
      end(body) { if (body) result.data = JSON.parse(body); },
    });
    return result;
  }
  return {request, calls, advance: ms => { now += ms; }};
}

const preflight = {
  'x-dewalla-fleet': undefined,
  'access-control-request-method': 'GET',
  'access-control-request-headers': 'X-Dewalla-Fleet',
  'access-control-request-private-network': 'true',
};

test('fixed origin and loopback accept a browser private-network preflight without opening the portal', async () => {
  assert.equal(ORIGIN, 'https://dewalla-fleet-view-61894.nanazon137.chatgpt.site');
  assert.equal(HOST + ':' + PORT, '127.0.0.1:38764');
  const f = mock();
  const res = await f.request({method: 'OPTIONS'}, preflight);
  assert.equal(res.status, 204);
  assert.equal(res.data, undefined);
  assert.equal(res.headers['Access-Control-Allow-Origin'], ORIGIN);
  assert.equal(res.headers['Access-Control-Allow-Private-Network'], 'true');
  assert.equal(res.headers['Access-Control-Allow-Methods'], 'GET');
  assert.equal(res.headers['Access-Control-Allow-Headers'], 'X-Dewalla-Fleet');
  assert.equal(res.headers['Access-Control-Allow-Credentials'], undefined);
  assert.equal(f.calls.length, 0);
});

test('rejects all non-panel origins, host spoofing, files, extra bodies and wrong headers before any work', async () => {
  const f = mock();
  for (const [req, headers] of [
    [{}, {origin: ORIGIN + '.invalid'}], [{}, {origin: undefined}], [{}, {origin: 'null'}],
    [{}, {host: 'localhost:38764'}], [{}, {host: 'bad.invalid:38764'}],
    [{headersDistinct: {host: ['127.0.0.1:38764', 'evil.invalid']}}],
    [{socket: {remoteAddress: '192.0.2.1'}}], [{url: '/report?url=example'}], [{url: '/start.mjs'}],
    [{url: '/../server/fuel.mjs'}], [{method: 'POST'}], [{method: 'HEAD'}],
    [{}, {'x-dewalla-fleet': undefined}], [{}, {'x-dewalla-fleet': '0'}],
    [{}, {'content-length': '1'}], [{}, {'transfer-encoding': 'chunked'}],
    [{method: 'OPTIONS'}, {...preflight, 'access-control-request-method': 'POST'}],
    [{method: 'OPTIONS'}, {...preflight, 'access-control-request-headers': 'x-dewalla-fleet, authorization'}],
    [{method: 'OPTIONS'}, {...preflight, origin: 'https://example.invalid'}],
  ]) {
    const res = await f.request(req, headers);
    assert.equal(res.status, 403);
    assert.equal(res.headers['Access-Control-Allow-Origin'], undefined);
  }
  assert.equal(f.calls.length, 0);
});

test('normalizes sales and card limits and never serializes session, PAN, cookies or credentials', async () => {
  const report = parseReport(sample);
  report.balance = report.account_balance_azn = 0;
  Object.assign(report, {password: credentials.password, headers: {cookie: 'secret-cookie'}, raw: sample});
  Object.assign(report.refuels[0], {card_number: number, login: credentials.login, pin: 'secret-pin'});
  Object.assign(report.cards[0], {number, card_id: '13', status: credentials.password});
  report.cards[0].limits.push({
    period: 'dayLimit', limit_value: 60, spent: 0, remaining: 60, unit: 'л',
    fuel_type: 'Diesel', usage_by_period: {day: 0, internal: 'secret-internal'}, url: 'secret-url',
  });
  const f = mock(() => report);
  const result = await f.request();
  assert.equal(result.status, 200);
  assert.equal(result.headers['Access-Control-Allow-Origin'], ORIGIN);
  assert.equal(result.headers['Cache-Control'], 'no-store');
  assert.deepEqual(f.calls, [{...credentials, local: true}]);
  assert.equal(result.data.account_balance_azn, 0);
  assert.equal(result.data.refuels[0].card_number, '•••• 1234');
  assert.equal(result.data.refuels[0].vehicle_plate, '00-AB-234');
  assert.equal(result.data.refuels[0].amount_azn, 30);
  assert.equal(result.data.cards[0].card_id, '13');
  assert.deepEqual(result.data.cards[0].limits[0].usage_by_period, {day: 0, week: null, month: null});
  for (const s of [number, 'secret-', credentials.password, credentials.login, 'cookie']) {
    assert.equal(JSON.stringify(result).includes(s), false);
  }
});

test('no startup reads, one request for simultaneous tabs, refresh only after ten minutes on demand', async () => {
  const f = mock();
  assert.equal(f.calls.length, 0);
  const [a, b] = await Promise.all([f.request(), f.request()]);
  assert.deepEqual(a, b);
  assert.equal(f.calls.length, 1);
  f.advance(599_999);
  await f.request();
  assert.equal(f.calls.length, 1);
  f.advance(1);
  assert.equal(f.calls.length, 1);
  await f.request();
  assert.equal(f.calls.length, 2);
});

test('auth failures stop retries until restart, even after expiry of the cache', async () => {
  const f = mock(() => { throw Object.assign(Error('LUKOIL_AUTH'), {stage: 'untrusted'}); });
  for (let i = 0; i < 3; i++) {
    const res = await f.request();
    assert.equal(res.status, 401);
    assert.deepEqual(res.data, {error: 'LUKOIL_AUTH'});
    assert.equal(res.headers['Access-Control-Allow-Origin'], ORIGIN);
    f.advance(3_600_000);
  }
  assert.equal(f.calls.length, 1);
});

test('sales survive a secondary auth failure without a new login', async () => {
  const f = mock(() => ({...parseReport(sample), warnings: ['LUKOIL_AUTH', 'untrusted']}));
  const first = await f.request();
  assert.equal(first.status, 200);
  assert.deepEqual(first.data.warnings, ['LUKOIL_AUTH']);
  assert.equal(first.data.refuels.length, 1);
  f.advance(600_000);
  assert.deepEqual((await f.request()).data, {error: 'LUKOIL_AUTH'});
  assert.equal(f.calls.length, 1);
});

test('no internal errors escape, transient failures and rate limits honor their cooldown', async () => {
  for (const [message, code, status, delay] of [
    ['private diagnostic', 'LUKOIL_NETWORK', 502, 30_000],
    ['LUKOIL_NETWORK', 'LUKOIL_NETWORK', 502, 30_000],
    ['LUKOIL_RATE', 'LUKOIL_RATE', 429, 600_000],
  ]) {
    const f = mock(() => { throw Error(message); });
    const first = await f.request();
    assert.equal(first.status, status);
    assert.deepEqual(first.data, {error: code});
    f.advance(delay - 1);
    await f.request();
    assert.equal(f.calls.length, 1);
    f.advance(1);
    await f.request();
    assert.equal(f.calls.length, 2);
  }
});

test('safe diagnosis carries only a known request step and source phase through the PC bridge',async()=>{
  for (const [meta,expected] of [
    [{stage:'step2_refused',phase:'landing'},{stage:'step2_refused',phase:'landing'}],
    [{stage:'step2_503',phase:'landing'},{stage:'step2_503',phase:'landing'}],
    [{stage:'step5_format',phase:'purchases'},{stage:'step5_format',phase:'purchases'}],
    [{stage:'step5_report',phase:credentials.password},{stage:'step5_report'}],
    [{stage:'step1_'+credentials.password,phase:'login'},{}],
    [{stage:'step1_untrusted',phase:'landing'},{}],
    [{stage:'step1_200\nlogin',phase:'login'},{}],
    [{stage:'step1_socket',phase:{name:credentials.login}},{stage:'step1_socket'}]
  ]){
    const f=mock(()=>{throw Object.assign(Error('LUKOIL_NETWORK'),meta,{cause:credentials})});
    const result=await f.request();
    assert.deepEqual(result.data,{error:'LUKOIL_NETWORK',...expected});
    assert.ok(!JSON.stringify(result).includes(credentials.password));
  }
});
