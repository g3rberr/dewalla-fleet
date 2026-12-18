import test from 'node:test';
import assert from 'node:assert/strict';
import {releaseRequest} from '../release.mjs';
import {createHash,randomBytes} from 'node:crypto';
test('only manifest-approved bytes are accepted and combined; chunks correspond to the same file',async()=>{
 const raw=randomBytes(2154773),files=new Map(),parts=[raw.subarray(0,2000000),raw.subarray(2000000)];
 const bucket={put:async(k,b)=>files.set(k,b),get:async(k,{range}={})=>{
   const b=files.get(k);if(!b)return null;
   return new Response(range?b.slice(range.offset,range.offset+range.length):b);
 }};
 const name='Dewalla-Fleet.zip', origin='https://fleet.invalid';
 const manifest={[name]:{size:raw.length,parts:parts.map(b=>createHash('sha256').update(b).digest('hex'))}};
 const send=(i,b)=>releaseRequest(new Request(origin+'/api/release?file='+name+'&part='+i,{method:'POST',headers:{origin,'content-type':'application/octet-stream','content-length':String(b.length),'x-fleet-view':'1'},body:b}),bucket,manifest);
 assert.equal((await send(1,Buffer.alloc(parts[1].length))).status,422);
 for(const [i,part] of parts.entries()){
   const response=await send(i,part);
   assert.equal(response.status,204);
   assert.equal(response.headers.get('x-fleet-part-sha256'),manifest[name].parts[i]);
 }
 const get=bucket.get;
 bucket.get=async()=>new Response('corrupt');
 assert.equal((await send(0,parts[0])).status,503);
 bucket.get=get;
 const read=path=>releaseRequest(new Request(origin+'/'+path),bucket,manifest);
 assert.equal(await read('other'),null);
 const full=await read(name);
 assert.match(full.headers.get('cache-control'),/no-store/);
 assert.deepEqual(Buffer.from(await full.arrayBuffer()),raw);
 for(let i=0;i<5;i++)assert.deepEqual(Buffer.from(await (await read('fleet-zip/'+i+'.bin')).arrayBuffer()),raw.subarray(i*500000,(i+1)*500000));
 assert.equal((await read('fleet-zip/5.bin')).status,404);
});
