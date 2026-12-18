// Sites serves static assets before invoking a Worker. Distributable files must
// never be in the public asset tree. A build manifest authenticates each part.
const published=/*__FLEET_RELEASE__*/{};
const partSize=2000000;
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
const failure=status=>new Response(null,{status,headers:{'Cache-Control':'private, no-store'}});
export async function releaseRequest(request,bucket,manifest=published){
  const u=new URL(request.url);
  const upload=u.pathname==='/api/release';
  const fragment=/^\/fleet-zip\/(\d{1,4})\.bin$/.exec(u.pathname);
  const path=fragment?'Dewalla-Fleet.zip':upload?u.searchParams.get('file'):u.pathname.slice(1);
  const name=path==='download'?'download.html':path;
  if(!Object.hasOwn(manifest,name))return upload?failure(404):null;
  const {size,parts}=manifest[name];
  const key=i=>'fleet/distribution/v1/'+parts[i];
  const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'};
  if(upload){
    if(request.method!=='POST'||request.headers.get('origin')!==u.origin||
       request.headers.get('x-fleet-view')!=='1'||request.headers.get('content-type')!=='application/octet-stream')return failure(403);
    const i=Number(u.searchParams.get('part'));
    if(!Number.isInteger(i)||i<0||i>=parts.length||+request.headers.get('content-length')!==Math.min(size-i*partSize,partSize))return failure(400);
    const bytes=await request.arrayBuffer();
    if(hex(await crypto.subtle.digest('SHA-256',bytes))!==parts[i])return failure(422);
    await bucket.put(key(i),bytes);
    // Verify the stored part before reporting success, including retries.
    const stored=await bucket.get(key(i));
    if(!stored)return failure(503);
    const digest=hex(await crypto.subtle.digest('SHA-256',await stored.arrayBuffer()));
    if(digest!==parts[i])return failure(503);
    headers['X-Fleet-Part-SHA256']=digest;
    return new Response(null,{status:204,headers});
  }
  if(!['GET','HEAD'].includes(request.method))return failure(405);
  const page=name==='download.html';
  headers['Content-Type']=fragment?'application/octet-stream':name.endsWith('.html')?'text/html; charset=utf-8':'application/zip';
  if(!page&&!fragment)headers['Content-Disposition']='attachment; filename="'+name+'"';
  if(request.method==='HEAD')return new Response(null,{headers});
  if(fragment){
    const from=Number(fragment[1])*500000;
    if(from>=size)return failure(404);
    const obj=await bucket.get(key(Math.floor(from/partSize)),{range:{offset:from%partSize,length:Math.min(size-from,500000)}});
    return obj?new Response(obj.body,{headers}):failure(503);
  }
  let n=0,reader;
  const first=await bucket.get(key(0));
  if(!first)return failure(503);
  if(parts.length===1)return new Response(first.body,{headers});
  reader=first.body.getReader();
  return new Response(new ReadableStream({
    async pull(controller){
      for(;;){
        const {value,done}=await reader.read();
        if(!done){controller.enqueue(value);return}
        if(++n===parts.length){controller.close();return}
        const next=await bucket.get(key(n));
        if(!next){controller.error(Error('MISSING_PART'));return}
        reader=next.body.getReader();
      }
    },
    cancel(){return reader.cancel()}
  }),{headers});
}
