'use strict';
// Standalone local server used by both the full project and the portable ZIP.
// No networking or credential reads occur when tests import this module.
const {createServer} = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {scheduleConfig}=require('./local/schedule-config.cjs');
const HOST = '127.0.0.1';
const PORT = 3000;
const crewPaths = new Set(['/api/crew','/api/photo','/api/quota','/api/shift-distance']);
const endpoints = new Set(['/api/gps', '/api/month', '/api/fuel', '/api/day', ...crewPaths]);
const types = {
  '.html':'text/html; charset=utf-8', '.js':'application/javascript; charset=utf-8',
  '.mjs':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
  '.woff':'font/woff','.woff2':'font/woff2','.webmanifest':'application/manifest+json',
  '.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp',
  '.wasm':'application/wasm', '.json':'application/json', '.svg':'image/svg+xml',
  '.ico':'image/x-icon', '.ttf':'font/ttf', '.otf':'font/otf', '.zip':'application/zip',
  '.png':'image/png', '.gz':'application/gzip', '.txt':'text/plain; charset=utf-8',
};
const headers = {
  'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff',
  'X-Frame-Options':'DENY', 'Cross-Origin-Resource-Policy':'same-origin',
  'Content-Security-Policy':"frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
  'Referrer-Policy':'no-referrer',
};

function credentials(env = {}) {
  return {
    GPS_LOGIN: env.GPS_LOGIN || '', GPS_PASSWORD: env.GPS_PASSWORD || '',
    LUKOIL_LOGIN: env.LUKOIL_LOGIN || env.LUKOIL_USERNAME || '',
    LUKOIL_PASSWORD: env.LUKOIL_PASSWORD || '',
  };
}

let localWorker;
async function api(request, env) {
  localWorker ??= Promise.all([import('./server/worker.mjs'),import('./server/fuel.mjs'),
    import('./server/curl-fetch.mjs')]).then(([worker,{fuel},{systemFetch}])=>
      worker.makeHandler(undefined,options=>fuel(options,systemFetch),Date.now,false,async()=>{
        const response=await systemFetch('https://lukoil.az/api/cartography/GetSearchObjects?form=gasStation');
        if(!response.ok)throw Error('LUKOIL_LOCATOR');
        return response.json();
      }));
  return (await localWorker)(request,env);
}

// The single loopback listener uses atomic local file replacement. The store
// lives outside all public assets and is deliberately absent from exports.
function privateStore(folder) {
  const {createHash,randomUUID}=require('node:crypto');
  const digest=x=>createHash('sha256').update(x).digest('hex');
  function filename(key){
    if(!/^crew\/v1\/(owner|records|photos\/[a-f0-9]{64})$/.test(key))throw Error('KEY');
    fs.mkdirSync(folder,{recursive:true,mode:0o700});
    if(fs.lstatSync(folder).isSymbolicLink())throw Error('PATH');
    const file=path.join(folder,key.replaceAll('/','-'));
    if(fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink())throw Error('PATH');
    return file;
  }
  return {
    get(key) {
      const file=filename(key);
      if(!fs.existsSync(file))return null;
      const body=fs.readFileSync(file);
      return {etag:digest(body),body,text:()=>body.toString('utf8'),json:()=>JSON.parse(body.toString('utf8'))};
    },
    put(key,bytes,{onlyIf}={}) {
      // Synchronous compare + rename within the Node event loop so two in-flight
      // uploads cannot both commit from the same ledger revision.
      const file=filename(key);
      if(onlyIf?.etagDoesNotMatch==='*'&&fs.existsSync(file))return null;
      if(onlyIf?.etagMatches && onlyIf.etagMatches!==this.get(key)?.etag)return null;
      const tmp=file+'.'+randomUUID();
      fs.writeFileSync(tmp,bytes,{flag:'wx',mode:0o600});
      try{fs.renameSync(tmp,file);}catch(e){try{fs.unlinkSync(tmp);}catch{} throw e;}
      return {etag:digest(bytes)};
    }
  };
}

function makeHandler({
  env = {}, fetchAPI = api, portable = fs.existsSync(path.join(__dirname, 'Dewalla-Fleet.html')),
  root = portable ? __dirname : path.join(__dirname, '../dist/client'),
  privateRoot = path.resolve(__dirname, portable ? '.dewalla-private' : '../.dewalla-private'),
  port = PORT,
} = {}) {
  if(!Number.isSafeInteger(port)||port<1024||port>65535)throw Error('PORT');
  const allowedHosts=new Set([HOST+':'+port,'localhost:'+port]);
  const base = fs.realpathSync(root);
  // Normalize aliases on macOS even before the private directory is created.
  // privateStore still rejects a symlink at the private directory itself.
  function canonical(p){
    try{return fs.realpathSync(p)}
    catch(e){if(e.code!=='ENOENT')throw e;const parent=path.dirname(p);if(parent===p)throw e;return path.join(canonical(parent),path.basename(p));}
  }
  const privateBase=canonical(path.resolve(privateRoot));
  const local = Object.freeze({...credentials(env), FLEET_LOCAL:true});
  const crewEnv = Object.freeze({...local,BUCKET:privateStore(privateRoot)});

  // The monthly report only needs vehicle IDs and shift boundaries.
  const monthEnv = Object.freeze({...local,BUCKET:Object.freeze({get(key){
    if(key!=='crew/v1/records')return null;
    const ledger=crewEnv.BUCKET.get(key);
    if(!ledger)return null;
    const shifts=(ledger.json()?.shifts||[]).map(s=>({
      vehicleId:s.vehicleId,start:{at:s.start?.at},end:s.end?{at:s.end.at}:null
    }));
    return {json:()=>({shifts})};
  }})});
  async function asset(name) {
    // Refuse links as well as traversal. Otherwise a file outside the public
    // bundle could be exposed through an extracted or user-created symlink.
    const file = path.join(base, name);
    if (file===privateBase || file.startsWith(privateBase+path.sep) ||
        !file.startsWith(base + path.sep) || await fs.promises.realpath(file) !== file) throw Error('PATH');
    if (!(await fs.promises.stat(file)).isFile()) throw Error('PATH');
    return fs.promises.readFile(file);
  }

  return async function handle(req, res) {
    const h = req.headers;
    const finish = (status, body, extra) => {
      res.writeHead(status, {...headers, ...extra});
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    if (req.socket.remoteAddress !== HOST || !allowedHosts.has(h.host) ||
        req.headersDistinct?.host?.length > 1) return finish(403);
    const origin = 'http://' + h.host;
    if (h.origin != null && h.origin !== origin) return finish(403);
    const post=req.method==='POST' && req.url.split('?')[0]==='/api/crew';
    if (!post&&!['GET','HEAD'].includes(req.method)) return finish(405);
    if(post&&(!/^\d+$/.test(h['content-length']||'')||+h['content-length']>2250000))return finish(413,JSON.stringify({error:'TOO_LARGE',message:'Уменьшите снимок до 1,5 МБ.'}),{'Content-Type':'application/json'});
    if (h['transfer-encoding'] != null || (!post && h['content-length'] != null && h['content-length'] !== '0')) {
      return finish(400);
    }
    let name;
    try { name = decodeURIComponent(req.url.split('?')[0]); }
    catch { return finish(400); }
    // Only filenames used by the bundled Flutter assets. Exclude dotfiles,
    // absolute URLs, hidden path segments, Windows paths and alternate streams.
    if (name !== '/' && !/^\/[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/.test(name)) return finish(404);

    if (name.startsWith('/api/')) {
      if (!endpoints.has(name)) return finish(404);
      if (req.method !== 'GET' && !post) return finish(405);
      if (h['x-fleet-view'] !== '1' || (h['sec-fetch-site'] != null && h['sec-fetch-site'] !== 'same-origin')) {
        return finish(403);
      }
      const json = {'Content-Type':'application/json; charset=utf-8'};
      try {
        const target = new URL(origin + name);
        if (name === '/api/day') {
          const query = new URL(req.url, origin).searchParams;
          for (const [k,v] of query) {
            if (!['vehicle','date'].includes(k) || target.searchParams.has(k)) {
              return finish(400, JSON.stringify({error:'GPS_VEHICLE'}), json);
            }
            target.searchParams.set(k, v);
          }
        }
        if(crewPaths.has(name)){
          const key=name==='/api/photo'?'id':(name==='/api/quota'||name==='/api/shift-distance')?'driverId':null;
          if(name==='/api/shift-distance')target.searchParams.set('at',new URL(req.url,origin).searchParams.get('at')||'');
          if(key)target.searchParams.set(key,new URL(req.url,origin).searchParams.get(key)||'');
          const opts={method:req.method,headers:{'oai-authenticated-user-id':'local','x-fleet-view':'1'}};
          if(post){
            opts.headers['content-type']=h['content-type']||'';
            const chunks=[];
            let size=0;
            for await(const b of req) {
              size+=b.length;
              if(size>2250000)return finish(413);
              chunks.push(b);
            }
            opts.body=Buffer.concat(chunks);
          }
          const response=await fetchAPI(new Request(target,opts),crewEnv);
          const body=Buffer.from(await response.arrayBuffer());
          if(name==='/api/crew'&&response.ok&&response.headers.get('content-type')?.startsWith('application/json')){
            const projected=JSON.parse(body.toString('utf8'));
            if(projected?.role==='owner')return finish(response.status,JSON.stringify({...projected,...scheduleConfig(path.dirname(privateRoot))}),json);
          }
          return finish(response.status,body,response.headers.get('content-type')==='image/jpeg'?{'Content-Type':'image/jpeg'}:json);
        }
        const response = await fetchAPI(new Request(target, {headers:{
          'oai-authenticated-user-id':'local', 'x-fleet-view':'1',
        }}), name==='/api/month'?monthEnv:local);
        return finish(response.status, Buffer.from(await response.arrayBuffer()), json);
      } catch {
        if(crewPaths.has(name))return finish(503,JSON.stringify({error:'STORAGE',message:'Хранилище смен недоступно.'}), json);
        const error = name === '/api/fuel' ? 'LUKOIL_NETWORK' : 'GPS_NETWORK';
        return finish(503, JSON.stringify({error}), json);
      }
    }

    if (portable && !['/', '/report-worker.js'].includes(name)) return finish(404);
    if (!portable && /^\/(?:server|source|_private)(\/|$)/i.test(name)) return finish(404);
    try {
      const file = name === '/' ? 'full.html' : name.slice(1);
      const extra = {'Content-Type':types[path.extname(file)] || 'application/octet-stream'};
      if (['Dewalla-Fleet.zip','Dewalla-Fleet.html'].includes(file)) {
        extra['Content-Disposition'] = 'attachment; filename="' + file + '"';
      }
      let body;
      if (portable && name === '/') {
        const page = await asset('Dewalla-Fleet.html');
        const panel = await asset('server/controls.html');
        body = Buffer.from(page.toString('utf8')
          .replace('<title>Dewalla Fleet · Демо</title>', '<title>Dewalla Fleet</title>')
          .replace('<body>', () => '<body>' + panel.toString('utf8')));
      } else body = await asset(file);
      return finish(200, body, {...extra, 'Content-Length':body.length});
    } catch { return finish(404); }
  };
}

function start(env = process.env, {port = PORT} = {}) {
  if (Number(process.versions.node.split('.')[0]) < 22) throw Error('NODE');
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw Error('TLS');
  const portable = fs.existsSync(path.join(__dirname, 'Dewalla-Fleet.html'));
  const root = portable ? __dirname : path.join(__dirname, '../dist/client');
  for (const file of ['server/worker.mjs', 'server/gps.mjs', 'server/session.mjs', 'server/fuel.mjs',
      'server/workbook.mjs', 'server/month.mjs', 'server/crew.mjs', 'server/access.mjs', 'server/fuelstore.mjs', ...(portable ? ['server/controls.html'] : [])]) {
    if (!fs.existsSync(path.join(__dirname, file))) throw Error('BUNDLE');
  }
  for (const file of ['report-worker.js', ...(portable ? [] : ['full.html', 'main.dart.js'])]) {
    if (!fs.existsSync(path.join(root, file))) throw Error('BUNDLE');
  }
  const server = createServer({headersTimeout:10_000, requestTimeout:15_000}, makeHandler({root, portable, env, port}));
  let fuelTimer=null;
  const localCredentials=credentials(env);
  async function refreshFuelHeadless(){
    if(!localCredentials.LUKOIL_LOGIN||!localCredentials.LUKOIL_PASSWORD)return;
    try{
      const response=await fetch('http://'+HOST+':'+port+'/api/fuel',{
        headers:{'X-Fleet-View':'1'},signal:AbortSignal.timeout(220_000),
      });
      await response.body?.cancel();
    }catch{/* The panel exposes a safe provider status on its next request. */}
    if(!server.listening)return;
    fuelTimer=setTimeout(refreshFuelHeadless,600_000);
    fuelTimer.unref?.();
  }
  server.once('close',()=>{if(fuelTimer)clearTimeout(fuelTimer)});
  server.on('error', e => {
    console.error(e.code === 'EADDRINUSE'
      ? 'Порт ' + port + ' занят. Используйте другой порт (--port 3047) или закройте предыдущий экземпляр.'
      : 'Не удалось запустить локальный сервер.');
    process.exitCode = 1;
  });
  return server.listen(port, HOST, () => {
    console.log('\nDewalla Fleet готова. Откройте в браузере на этом компьютере');
    console.log('http://' + HOST + ':' + port + '/');
    console.log('Оставьте окно открытым. Для остановки нажмите Ctrl+C.');
    if(localCredentials.LUKOIL_LOGIN&&localCredentials.LUKOIL_PASSWORD){
      console.log('LUKOIL · фоновое обновление отчёта каждые 10 минут.');
      void refreshFuelHeadless();
    }
  });
}

function fail(e) {
  const messages = {
    NODE:'Установите Node.js версии 22 или новее с https://nodejs.org/.',
    TLS:'Проверка TLS отключена. Включите проверку сертификатов перед запуском.',
    BUNDLE:'Распакуйте весь архив, сохранив структуру папок.',
    ENV:'Не удалось прочитать .env. Проверьте права и формат файла.',
    CANCEL:'Ввод отменён.',
    PORT:'Укажите порт от 1024 до 65535, например --port 3047.',
  };
  console.error(messages[e?.message] || 'Не удалось запустить Dewalla Fleet. Проверьте структуру архива.');
  process.exitCode = 1;
}

module.exports = {credentials, makeHandler, start, fail};
if (require.main === module) {
  try { start(); } catch (e) { fail(e); }
}
