// An isolate keeps its current token in memory. Where a Worker cache exists,
// also retain an authenticated, encrypted session for warm-up on another
// isolate at the same edge. Never put a username or bearer token in a URL.
export async function sessionCache(origin, env, cache=globalThis.caches?.default) {
  if (!cache || !env.GPS_CACHE_KEY) return null;
  const encoder=new TextEncoder();
  const material=await crypto.subtle.digest('SHA-256',encoder.encode(
    JSON.stringify([env.GPS_CACHE_KEY,env.GPS_LOGIN,env.GPS_PASSWORD])));
  const key=await crypto.subtle.importKey('raw',material,'AES-GCM',false,['encrypt','decrypt']);
  const request=new Request(origin+'/_private/gps-session');
  return {
    async read(){
      try {
        const res=await cache.match(request); if(!res)return null;
        const bytes=new Uint8Array(await res.arrayBuffer());
        const raw=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12)},key,bytes.slice(12));
        const data=JSON.parse(new TextDecoder().decode(raw));
        if(data.login===env.GPS_LOGIN&&data.token&&data.until>Date.now())return data;
      }catch{}
      return null;
    },
    async save(session){
      try{
        if(!session){await cache.delete(request);return}
        const iv=crypto.getRandomValues(new Uint8Array(12));
        const body=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,encoder.encode(JSON.stringify(session)));
        await cache.put(request,new Response(new Blob([iv,body]),{headers:{'Cache-Control':'public, max-age=3600'}}));
      }catch{}
    }
  };
}
