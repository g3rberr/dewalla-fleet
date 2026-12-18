'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {classifySource:check,checkSourceHealth}=require('./source-health.cjs');
const t=Date.parse('2026-12-18T15:00:00Z'),stamp=new Date(t).toISOString(),minute=60_000;
const gps={synced_at:stamp,vehicles:[{id:'secret-vehicle',position:{is_fresh:true,recorded_at:stamp,lat:99}}]};
const days=Array.from({length:30},(_,n)=>({date:new Date(t-n*24*60*minute).toISOString().slice(0,10),distance_km:0}));
const month={synced_at:stamp,vehicles:[{days}],status:'ok'};
const fuel={synced_at:stamp,purchase_window:{from:'2025-12-18',to:'2026-12-18'},cards:['secret-card'],refuels:[{id:'secret-receipt'}],account_balance_azn:0,binding_status:'complete'};
test('known HTTP, provider, and session failure states ignore arbitrary text',()=>{
 for(const [http,code,expected] of [[503,'BUSY','busy'],[503,'GPS_AUTH','auth_required'],[503,'GPS_EXPIRED','session_expired'],[503,'GPS_CONFIG','not_configured'],[503,'GPS_DENIED','restricted'],[429,'','rate_limited'],[403,'','restricted'],[503,'secret-receipt','unavailable']]){
   const s=check('gps',http,{error:code,retry:120},t);assert.equal(s.state,expected);assert.ok(!JSON.stringify(s).includes('secret'));
   if(['auth_required','not_configured','restricted','session_expired'].includes(expected))assert.equal(s.nextCheckAt,null);
   else assert.ok(Date.parse(s.nextCheckAt)-t>=120_000);
 }
});
test('2xx is not automatically healthy, even with cached data or warnings',()=>{
 for(const [k,b,expected] of [['gps',{...gps,vehicles:[]},'empty'],['gps',{...gps,synced_at:null},'partial'],['gps',{...gps,vehicles:[{position:null}]},'partial'],
 ['gps',{...gps,vehicles:[{position:{recorded_at:stamp,is_fresh:false}}]},'stale'],['gps',{...gps,warnings:['GPS_DENIED']},'partial'],
 ['month',{...month,more:true},'partial'],['month',{...month,intervals_incomplete:true},'partial'],['month',{...month,status:'stale',error:'GPS_NETWORK'},'stale'],
 ['fuel',{...fuel,cards:[]},'partial'],['fuel',{...fuel,refuels:[]},'empty'],['fuel',{...fuel,binding_status:'pending'},'partial'],['fuel',{...fuel,purchase_window:null},'partial'],
 ['fuel',{...fuel,saved_source:'pc',saved_error:'LUKOIL_AUTH'},'stale'],['fuel',{...fuel,warnings:['LUKOIL_RATE']},'partial'],
 ['fuel',{...fuel,synced_at:new Date(t-31*minute).toISOString()},'stale']]){
   assert.equal(check(k,200,b,t).state,expected,k+' '+JSON.stringify(b).slice(0,80));
 }
 const saved=check('fuel',200,{...fuel,saved_source:'pc',saved_error:'LUKOIL_AUTH'},t);
 assert.equal(saved.issue,'auth_required');assert.equal(saved.nextCheckAt,null);
 assert.equal(check('month',200,{...month,vehicles:[{days:days.map(()=>days[0])}]},t).completeVehicleDays,1);
});
test('zero confirmed metrics are valid; local GETs only and no row data escapes',async()=>{
 const bodies={gps,month,fuel},calls=[];
 const fetchImpl=async(url,opts)=>{
   assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');
   assert.equal(opts.headers['X-Fleet-View'],'1');assert.equal(new URL(url).hostname,'127.0.0.1');
   calls.push(url);return Response.json(bodies[url.split('/').pop()]);
 };
 const result=await checkSourceHealth({fetchImpl,now:t});
 assert.equal(calls.length,3);assert.equal(result.overall,'ok');assert.ok(!JSON.stringify(result).includes('secret'));
 assert.deepEqual(Object.keys(result.sources),['gps','month','fuel']);assert.equal(result.sources.month.completeVehicleDays,30);
});
test('caller can reuse previous envelope: no relogin on auth, busy retry delayed, malformed input quarantined',async()=>{
 const first=await checkSourceHealth({now:t,fetchImpl:async url=>url.endsWith('gps')?Response.json({error:'GPS_EXPIRED'},{status:503}):url.endsWith('month')?Response.json({error:'BUSY',retry:300},{status:503}):Response.json(fuel)});
 let calls=[];
 const second=await checkSourceHealth({now:t+minute,previous:first,fetchImpl:async url=>{calls.push(url);return Response.json(fuel)}});
 assert.equal(second.sources.gps.nextCheckAt,null);assert.deepEqual(calls,[]);assert.deepEqual(second.sources.fuel,first.sources.fuel);
 await checkSourceHealth({now:t+6*minute,previous:second,fetchImpl:async url=>{calls.push(url);return Response.json(month)}});
 assert.deepEqual(calls,['http://127.0.0.1:3049/api/month']);
 const garbage=await checkSourceHealth({now:t,fetchImpl:async()=>new Response('<html>private</html>',{status:200})});
 assert.equal(garbage.overall,'unavailable');assert.ok(!JSON.stringify(garbage).includes('private'));
});
test('no retries/implicit new host on connection failure; bounded payload and loopback configuration',async()=>{
 let count=0;const result=await checkSourceHealth({fetchImpl:async()=>{count++;throw new Error('secret DNS')},now:t});
 assert.equal(count,3);assert.equal(result.overall,'unavailable');assert.ok(!JSON.stringify(result).includes('secret'));
 const oversized=await checkSourceHealth({now:t,fetchImpl:async()=>new Response('{}',{headers:{'content-type':'application/json','content-length':'100000000'}})});
 assert.equal(oversized.overall,'unavailable');await assert.rejects(checkSourceHealth({port:'example.com'}));
});

test('a complete rolling window can miss the first Baku day on a 31-day month; zero is evidence',()=>{
 const clock=Date.parse('2026-12-30T20:05:00Z');
 const latest=Array.from({length:30},(_,i)=>({date:'2026-12-'+String(31-i).padStart(2,'0'),distance_km:0}));
 const base={...month,synced_at:new Date(clock).toISOString()};
 const missing=check('month',200,{...base,vehicles:[{days:latest}]},clock);
 assert.equal(missing.completeVehicleDays,30);
 assert.equal(missing.completeCalendarVehicleDays,29);
 assert.equal(missing.expectedCalendarVehicleDays,30);
 assert.equal(missing.reason,'incomplete_calendar_month');
 const full=check('month',200,{...base,vehicles:[{days:[...latest,{date:'2026-12-01',distance_km:0}]}]},clock);
 assert.equal(full.state,'ok');
 assert.equal(full.completeCalendarVehicleDays,30);
 const rollover=check('month',200,{...base,vehicles:[{days:latest}]},Date.parse('2026-12-31T20:01:00Z'));
 assert.equal(rollover.state,'stale');
 const shift=check('month',200,{...base,synced_at:'2026-12-31T19:59:00Z',vehicles:[{days:latest}]},Date.parse('2026-12-31T20:01:00Z'));
 assert.equal(shift.expectedCalendarVehicleDays,0);
});
test('fresh fuel with a truncated statement is not full-month coverage',()=>{
 assert.equal(check('fuel',200,{...fuel,purchase_window:{from:'2026-12-02',to:'2026-12-18'}},t).reason,'incomplete_calendar_statement');
});
