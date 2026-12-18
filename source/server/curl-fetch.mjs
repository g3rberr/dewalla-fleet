import {spawn} from 'node:child_process';

const MAX_RESPONSE = 5 * 1024 * 1024 + 64 * 1024;
const ORIGIN = 'https://cabinet.lukoil.az';
const LOCATOR_ORIGIN = 'https://lukoil.az';

function quote(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    .replace(/\r/g, '\\r').replace(/\n/g, '\\n') + '"';
}

function headerBlock(bytes) {
  const text = bytes.toString('latin1');
  let offset = 0, final = null;
  while (offset < text.length) {
    const end = text.indexOf('\r\n\r\n', offset);
    if (end < 0) break;
    const lines = text.slice(offset, end).split('\r\n');
    const status = /^HTTP\/\d(?:\.\d)?\s+(\d{3})(?:\s+(.*))?$/i.exec(lines.shift() || '');
    if (!status) break;
    const headers = new Headers();
    for (const line of lines) {
      const i = line.indexOf(':');
      if (i > 0) headers.append(line.slice(0, i).trim(), line.slice(i + 1).trim());
    }
    final = {status:Number(status[1]),statusText:status[2]||'',headers,bodyOffset:end+4};
    offset = end + 4;
    if (final.status < 100 || final.status >= 200) return final;
  }
  return final;
}

/** Use the OS TLS trust store for this fixed origin. Cookies and request bodies
 * travel over stdin to curl, never through process arguments or temporary files.
 */
export function systemFetch(input, init = {}) {
  let url;
  try { url = new URL(typeof input === 'string' ? input : input?.url); }
  catch { return Promise.reject(new TypeError('fetch failed')); }
  const accountRequest = url.origin === ORIGIN && url.pathname.startsWith('/lk/lk_pages/');
  const locatorRequest = url.origin === LOCATOR_ORIGIN && url.pathname === '/api/cartography/GetSearchObjects' &&
    url.searchParams.size === 1 && url.searchParams.get('form') === 'gasStation';
  if ((!accountRequest && !locatorRequest) || url.username || url.password)
    return Promise.reject(new TypeError('fetch failed'));
  if (init.signal?.aborted) return Promise.reject(init.signal.reason || new DOMException('Aborted','AbortError'));
  const method = String(init.method || 'GET').toUpperCase();
  if (!/^(?:GET|POST)$/.test(method)) return Promise.reject(new TypeError('fetch failed'));
  if (locatorRequest && method !== 'GET') return Promise.reject(new TypeError('fetch failed'));
  const headers = new Headers(init.headers || {});
  const config = [
    'silent', 'show-error', 'include', 'header = "Expect:"',
    'max-time = 45', 'proto = "=https"',
    'url = ' + quote(url.href), 'request = ' + quote(method),
    ...[...headers].map(([name,value]) => 'header = ' + quote(name + ': ' + value)),
    ...(init.body == null ? [] : ['data-binary = ' + quote(String(init.body))]),
  ].join('\n') + '\n';

  return new Promise((resolve,reject)=>{
    let child;
    try { child=spawn('curl',['-q','--config','-'],{stdio:['pipe','pipe','pipe'],windowsHide:true}); }
    catch { reject(new TypeError('fetch failed'));return; }
    const output=[],errors=[];
    let size=0,settled=false;
    const finishError=error=>{
      if(settled)return;
      settled=true;
      init.signal?.removeEventListener('abort',abort);
      reject(error);
    };
    const abort=()=>{child.kill();finishError(init.signal?.reason||new DOMException('Aborted','AbortError'))};
    init.signal?.addEventListener('abort',abort,{once:true});
    child.stdout.on('data',chunk=>{
      size+=chunk.length;
      if(size>MAX_RESPONSE){child.kill();finishError(new Error('LUKOIL_SIZE'));return;}
      output.push(chunk);
    });
    child.stderr.on('data',chunk=>{if(errors.reduce((n,x)=>n+x.length,0)<4096)errors.push(chunk)});
    child.on('error',()=>finishError(new TypeError('fetch failed')));
    child.on('close',code=>{
      if(settled)return;
      init.signal?.removeEventListener('abort',abort);
      if(code!==0){
        const hint=Buffer.concat(errors).toString('utf8');
        const certificate=/certificate|SSL connect|TLS/i.test(hint);
        const error=new TypeError(certificate?'TLS certificate verification failed':'fetch failed');
        error.cause={code:certificate?'CERTIFICATE_VERIFY_FAILED':'CURL_FETCH_FAILED'};
        finishError(error);return;
      }
      const bytes=Buffer.concat(output),response=headerBlock(bytes);
      if(!response){finishError(new Error('LUKOIL_FORMAT'));return;}
      const body=bytes.subarray(response.bodyOffset);
      settled=true;
      resolve(new Response([204,304].includes(response.status)?null:body,
        {status:response.status,statusText:response.statusText,headers:response.headers}));
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(config);
  });
}

