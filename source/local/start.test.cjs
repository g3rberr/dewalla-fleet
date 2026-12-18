'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {PassThrough} = require('node:stream');
const {setImmediate: tick} = require('node:timers/promises');
const {readSettings, setup, promptSettings, launchOptions} = require('./start.cjs');
const {makeHandler, credentials} = require('../fleet-preview.cjs');

const empty = credentials({});
const fixture = {GPS_LOGIN:'test-user', GPS_PASSWORD:'test pass #1',
  LUKOIL_LOGIN:'test-fuel', LUKOIL_PASSWORD:'test-pass-2'};

function directory(t) {
  const name = fs.mkdtempSync(path.join(__dirname, '.fixture-'));
  t.after(() => fs.rmSync(name, {recursive:true, force:true}));
  return name;
}

test('root .env is optional and interpreted as data, shell pairs win without combining accounts', t => {
  const root = directory(t);
  assert.deepEqual(readSettings(root, {}), empty);
  const filename = path.join(root, '.env');
  const content = [
    'GPS_LOGIN=test-user', 'GPS_PASSWORD="test pass #1"', 'LUKOIL_LOGIN=test-fuel',
    'LUKOIL_PASSWORD=test-pass-2', 'NODE_OPTIONS=ignored', 'UNRELATED_SETTING=unused',
  ].join('\r\n');
  fs.writeFileSync(filename, content);
  assert.deepEqual(readSettings(root, {}), fixture);
  assert.deepEqual(readSettings(root, {GPS_LOGIN:'new'}), {...fixture, GPS_LOGIN:'new', GPS_PASSWORD:''});
  assert.equal(fs.readFileSync(filename, 'utf8'), content);
});

test('accepts skipped providers, non-interactive launch and preconfigured credentials', async () => {
  assert.deepEqual(await setup(empty), empty);
  const replies = [' ', '  user  ', ' password '];
  const result = await setup(empty, () => replies.shift());
  assert.deepEqual(result, {...empty, LUKOIL_LOGIN:'user', LUKOIL_PASSWORD:' password '});
  assert.deepEqual(await setup(fixture, () => assert.fail('unexpected prompt')), fixture);
  assert.deepEqual(await setup({...empty, GPS_LOGIN:'example'}, () => ''), empty);
  assert.deepEqual(await promptSettings({...empty, GPS_PASSWORD:'ignored'}, {}, {}), empty);
});

test('real readline stream masks interactive password and allows skipping a provider', async () => {
  const input = new PassThrough();
  input.isTTY = true;
  input.setRawMode = () => input;
  const output = {isTTY:true, text:'', write(s) { this.text += s; }};
  const result = promptSettings(empty, input, output);
  for (const value of ['unit-login', 'secret-must-not-be-echoed', '']) {
    await tick();
    input.write(value + '\r');
  }
  assert.deepEqual(await result, {...empty, GPS_LOGIN:'unit-login', GPS_PASSWORD:'secret-must-not-be-echoed'});
  assert.match(output.text, /пароль/);
  assert.ok(!output.text.includes('secret-must-not-be-echoed'));
  input.destroy();
});

// Call the Node listener directly. No socket, browser, account or API request.
function panel(root, extra = {}) {
  const calls = [];
  const handle = makeHandler({
    root, portable:false, env:{...fixture, FLEET_PROBE_KEY:'internal-only', UNRELATED:'private'},
    fetchAPI: async (req, env) => {
      calls.push({req, env});
      return Response.json({fixture:true}, {headers:{'Set-Cookie':'should-not-leak'}});
    }, ...extra,
  });
  const request = async (url = '/', props = {}, patch = {}) => {
    const headers = {host:'127.0.0.1:3000', 'x-fleet-view':'1', 'sec-fetch-site':'same-origin', ...patch};
    const result = {};
    await handle({headers, url, method:'GET', socket:{remoteAddress:'127.0.0.1'}, ...props}, {
      writeHead(status, headers) { Object.assign(result, {status, headers}); },
      end(body) { result.body = body?.toString(); },
    });
    return result;
  };
  return {request, calls};
}

test('full project serves the working UI, nested Flutter assets and a correctly typed worker', async t => {
  const root = directory(t);
  fs.mkdirSync(path.join(root, 'canvaskit'));
  fs.writeFileSync(path.join(root, 'canvaskit', 'kit.wasm'), 'fixture');
  fs.writeFileSync(path.join(root, 'full.html'), 'local dashboard');
  fs.writeFileSync(path.join(root, 'report-worker.js'), '// worker');
  const f = panel(root);
  const home = await f.request('/?retry=1');
  assert.equal(home.body, 'local dashboard');
  assert.equal(home.headers['X-Frame-Options'], 'DENY');
  assert.equal((await f.request('/report-worker.js')).headers['Content-Type'], 'application/javascript; charset=utf-8');
  const asset = await f.request('/canvaskit/kit.wasm', {method:'HEAD'});
  assert.equal(asset.status, 200);
  assert.equal(asset.body, undefined);
  assert.equal(asset.headers['Content-Type'], 'application/wasm');
  assert.equal(asset.headers['Content-Length'], 7);
  assert.equal(f.calls.length, 0);
});

test('old portable ZIP still injects controls and denies direct server files', async t => {
  const root = directory(t);
  fs.mkdirSync(path.join(root, 'server'));
  fs.writeFileSync(path.join(root, 'Dewalla-Fleet.html'), '<title>Dewalla Fleet · Демо</title><body>app');
  fs.writeFileSync(path.join(root, 'server', 'controls.html'), '<controls>');
  const f = panel(root, {portable:true});
  assert.equal((await f.request('/')).body, '<title>Dewalla Fleet</title><body><controls>app');
  assert.equal((await f.request('/server/controls.html')).status, 404);
  assert.equal((await f.request('/Dewalla-Fleet.html')).status, 404);
});

test('guards loopback, Host, origin, private files and decoded traversal before any worker invocation', async t => {
  const root = directory(t);
  fs.writeFileSync(path.join(root,'.env'), 'private');
  fs.mkdirSync(path.join(root,'server'));
  fs.writeFileSync(path.join(root,'server','file'), 'private');
  if (process.platform !== 'win32') fs.symlinkSync('.env', path.join(root, 'linked.txt'));
  const f = panel(root);
  for (const [url, props, h, expected] of [
    ['/api/gps', {}, {origin:'https://other.invalid'}, 403],
    ['/api/fuel', {}, {host:'other.invalid:3000'}, 403],
    ['/api/fuel', {headersDistinct:{host:['localhost:3000','other.invalid:3000']}}, {}, 403],
    ['/api/gps', {socket:{remoteAddress:'192.0.2.1'}}, {}, 403],
    ['/api/gps', {}, {'sec-fetch-site':'cross-site'}, 403],
    ['/api/gps', {}, {'x-fleet-view':undefined}, 403],
    ['/api/month', {method:'HEAD'}, {}, 405],
    ['/api/fuel', {method:'POST'}, {}, 405],
    ['/api/unknown', {}, {}, 404],
    ['/api/fuel', {}, {'transfer-encoding':'chunked'}, 400],
    ['/broken%xx', {}, {}, 400],
  ]) assert.equal((await f.request(url, props, h)).status, expected, url);
  for (const name of ['/.env', '/%2eenv', '/%2e%2e/.env', '/server/file', '/linked.txt',
      '/source/fleet-preview.cjs', '/%5Csource%5C.env', '/file.txt:ads', '/_private/data']) {
    assert.equal((await f.request(name)).status, 404, name);
  }
  assert.equal(f.calls.length, 0);
});

test('only worker routes receive allowlisted credentials and request headers, never query or cookies', async t => {
  const f = panel(directory(t));
  for (const kind of ['gps','month','fuel']) {
    const result = await f.request('/api/' + kind + '?ignored=1', {}, {
      origin:'http://127.0.0.1:3000', 'x-fleet-probe':'arbitrary', cookie:'discard', authorization:'discard',
    });
    assert.equal(result.status, 200);
    assert.deepEqual(JSON.parse(result.body), {fixture:true});
    assert.equal(result.headers['Cache-Control'], 'private, no-store');
    assert.ok(!JSON.stringify(result).includes('should-not-leak'));
    const {req, env} = f.calls.at(-1);
    assert.equal(req.url, 'http://127.0.0.1:3000/api/' + kind);
    assert.deepEqual(Object.fromEntries(req.headers), {'oai-authenticated-user-id':'local','x-fleet-view':'1'});
    if(kind==='month'){
      const {BUCKET,...config}=env;
      assert.deepEqual(config,{...fixture,FLEET_LOCAL:true});
      assert.deepEqual(Object.keys(BUCKET),['get']);
      assert.equal(BUCKET.get('crew/v1/owner'),null);
      assert.equal(BUCKET.get('crew/v1/photos/'+'d'.repeat(64)),null);
    }else assert.deepEqual(env,{...fixture,FLEET_LOCAL:true});
  }
});

test('unexpected errors return generic JSON without any server details', async t => {
  const f = panel(directory(t), {fetchAPI: async () => { throw Error('private-error'); }});
  const result = await f.request('/api/fuel');
  assert.equal(result.status, 503);
  assert.deepEqual(JSON.parse(result.body), {error:'LUKOIL_NETWORK'});
});

test('day API forwards only vehicle and date, never probe headers or arbitrary parameters', async t=>{
  const f=panel(directory(t));
  const path='/api/day?vehicle=12&date=2026-04-04';
  assert.equal((await f.request(path,{}, {'x-fleet-probe':'fake'})).status,200);
  assert.equal(f.calls[0].req.url,'http://127.0.0.1:3000'+path);
  assert.equal(f.calls[0].req.headers.has('x-fleet-probe'),false);
  assert.equal((await f.request(path+'&vehicle=13')).status,400);
  assert.equal((await f.request(path+'&url=bad')).status,400);
  assert.equal(f.calls.length,1);
});

test('alternate port is explicit, numeric and confined to the non-privileged range', () => {
  assert.deepEqual(launchOptions([]), {});
  assert.deepEqual(launchOptions(['--port','3047']), {port:3047});
  for (const args of [['--port'],['--port','80'],['--port','65536'],['--port','3e3'],['--host','0.0.0.0'],['--port','3047','--extra']]) {
    assert.throws(() => launchOptions(args), /PORT/);
  }
});

test('alternate loopback listener allows only its own port and exact origin', async t => {
  const f = panel(directory(t), {port:3047});
  const host = '127.0.0.1:3047';
  const origin = 'http://' + host;
  assert.equal((await f.request('/api/fuel', {}, {host, origin})).status, 200);
  assert.equal(f.calls[0].req.url, origin+'/api/fuel');
  assert.equal((await f.request('/api/fuel', {}, {host, origin:'http://127.0.0.1:3000'})).status, 403);
  assert.equal((await f.request('/api/fuel')).status, 403);
  assert.equal(f.calls.length, 1);
});

test('live and offline modes may be combined with a port in either order, never with each other', () => {
  assert.deepEqual(launchOptions(['--require-live']), {requireLive:true});
  assert.deepEqual(launchOptions(['--offline','--port','3047']), {offline:true,port:3047});
  assert.deepEqual(launchOptions(['--port','3047','--require-live']), {port:3047,requireLive:true});
  for (const flags of [['--offline','--require-live'],['--offline','--offline'],['--require-live','--require-live']])
    assert.throws(() => launchOptions(flags), /MODE/);
});

test('actual launcher refuses missing live pairs before opening a listener; offline ignores saved settings', t => {
  const {spawnSync} = require('node:child_process');
  const root = directory(t), dir = path.join(root,'source/local'), entry = path.join(dir,'start.cjs');
  fs.mkdirSync(dir,{recursive:true});
  fs.copyFileSync(path.join(__dirname,'start.cjs'), entry);
  fs.copyFileSync(path.join(__dirname,'../fleet-preview.cjs'), path.join(root,'source/fleet-preview.cjs'));
  fs.copyFileSync(path.join(__dirname,'schedule-config.cjs'), path.join(dir,'schedule-config.cjs'));
  fs.mkdirSync(path.join(root,'source/atlas'),{recursive:true});
  fs.copyFileSync(path.join(__dirname,'../atlas/schedule.js'),path.join(root,'source/atlas/schedule.js'));
  // Stub only the final network boundary. The rest (config, parsing, CLI status
  // and standard streams) is the real launcher, in a directory with no real data.
  fs.writeFileSync(path.join(root,'no-network.cjs'), `
    const preview = require('./source/fleet-preview.cjs');
    preview.start = (config, options) => {
      require('node:fs').writeFileSync(require('node:path').join(__dirname,'started.json'),
        JSON.stringify({gps:!!config.GPS_PASSWORD, fuel:!!config.LUKOIL_PASSWORD, ...options}));
    };
  `);
  const marker = path.join(root,'started.json');
  const run = (flags, env = {}) => spawnSync(process.execPath, ['--require',path.join(root,'no-network.cjs'),entry,...flags],
    {cwd:root, env, encoding:'utf8', timeout:5000, input:''});
  const missing = run(['--require-live','--port','3047'],{GPS_LOGIN:fixture.GPS_LOGIN,GPS_PASSWORD:fixture.GPS_PASSWORD});
  assert.equal(missing.status,1);
  assert.match(missing.stderr,/не указан вход в LUKOIL/);
  assert.ok(!fs.existsSync(marker));
  for (const secret of [fixture.GPS_LOGIN,fixture.GPS_PASSWORD]) assert.ok(!(missing.stdout + missing.stderr).includes(secret));
  const yes = run(['--require-live','--port','3047'],fixture);
  assert.equal(yes.status,0);
  assert.deepEqual(JSON.parse(fs.readFileSync(marker,'utf8')), {gps:true, fuel:true, port:3047});
  for (const secret of Object.values(fixture)) assert.ok(!(yes.stdout + yes.stderr).includes(secret));
  fs.writeFileSync(path.join(root,'.env'),'GPS_LOGIN=sample\nGPS_PASSWORD=example\n');
  const off = run(['--offline'],fixture);
  assert.equal(off.status,0);
  assert.deepEqual(JSON.parse(fs.readFileSync(marker,'utf8')), {gps:false, fuel:false});
});
