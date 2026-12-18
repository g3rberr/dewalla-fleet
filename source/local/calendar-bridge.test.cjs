'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {integrate,coverage,drain}=require('./calendar-bridge.cjs');
const DAY=86400000,date=d=>Date.parse(d+'T00:00:00+04:00'),iso=n=>new Date(n).toISOString();
const lo=date('2026-12-01'),hi=lo+DAY;
function file(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dwl-calendar-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return path.join(dir,'first.json')}
function snap(num,ids=['one']){
 const now=lo+(num-1)*DAY+DAY/2,rolling=lo+(num-30)*DAY;
 const days=Array.from({length:30},(_,i)=>({date:iso(rolling+i*DAY+DAY/2).slice(0,10),distance_km:0,engine_seconds:0,idle_seconds:0}));
 const t=(at,len)=>({id:'original',started_at:iso(at),ended_at:iso(at+len),moving_seconds:len/1000,distance_km:7,address:'not stored',latitude:55,longitude:-60});
 const trips=[t(lo+7200000,600000),t(hi-60000,120000),t(hi+3600000,30000)].filter(t=>Date.parse(t.started_at)>=rolling);
 return {now,b:{synced_at:iso(now),range_start:iso(rolling),status:'ok',more:false,
 vehicles:ids.map(id=>({id,coverage_from:iso(rolling),coverage_to:iso(now),trips_as_of:iso(now),days,trips,plate:'private-plate'}))}};
}
test('closed first day survives 31st after a fresh process step; true zero, timed intervals, private fields',t=>{
 const f=file(t),before=snap(18),last=snap(31);
 const a=integrate(before.b,f,before.now);
 assert.deepEqual(a.vehicles,before.b.vehicles);assert.deepEqual(a.calendar_month,{from:'2026-12-01',to:'2026-12-18',timezone:'Asia/Baku',vehicleCount:1,expectedVehicleDays:18,observedVehicleDays:18,dailyCoverage:'available'});
 const stored=fs.readFileSync(f,'utf8');assert.doesNotMatch(stored,/address|plate|not stored|latitude|longitude|original/);
 assert.equal(fs.statSync(f).mode&0o777,0o600);
 const c=integrate(last.b,f,last.now);
 assert.equal(c.calendar_month.observedVehicleDays,31);assert.equal(c.vehicles[0].days[0].distance_km,0);
 assert.equal(c.vehicles[0].trips.length,3);assert.equal(c.vehicles[0].coverage_from,iso(lo));
 assert.equal(last.b.vehicles[0].days.length,30); // original remains unchanged.
});
test('missing day, incomplete timestamp coverage, stale data, a new month or a new roster never become evidence',t=>{
 const f=file(t),early=snap(1);integrate(early.b,f,early.now);assert.equal(fs.existsSync(f),false);
 const a=snap(18);a.b.vehicles[0].days=a.b.vehicles[0].days.filter(x=>x.date!=='2026-12-01');a.b.vehicles[0].trips_as_of=null;
 integrate(a.b,f,a.now);
 const b=snap(31);let c=integrate(b.b,f,b.now);
 assert.equal(c.calendar_month.dailyCoverage,'partial');assert.equal(c.vehicles[0].days.length,30);assert.equal(c.vehicles[0].coverage_from,iso(hi));
 const valid=snap(30);integrate(valid.b,f,valid.now);
 const changed=snap(31,['another']);c=integrate(changed.b,f,changed.now);assert.equal(c.vehicles[0].days.length,30);
 const stale=integrate({...b.b,status:'stale',error:'GPS_EXPIRED'},f,b.now);
 assert.equal(stale.vehicles[0].days.length,30);assert.equal(stale.calendar_month.dailyCoverage,'unknown');
 const next=integrate(b.b,f,date('2027-01-01')+30000);
 assert.equal(next.calendar_month.dailyCoverage,'unknown');assert.equal(next.calendar_month.to,'2027-01-01');
});
test('repeated pages do not erase facts; newer explicit corrections replace old facts, including an empty validated trip list',t=>{
 const f=file(t),a=snap(18);integrate(a.b,f,a.now);
 const next=snap(19);let v=next.b.vehicles[0];v.days.find(d=>d.date==='2026-12-01').distance_km=10;v.trips=[];
 integrate(next.b,f,next.now);
 const oldAgain=snap(18);integrate(oldAgain.b,f,oldAgain.now);
 const miss=snap(20);miss.b.vehicles[0].trips_as_of=null;miss.b.vehicles[0].days=[];integrate(miss.b,f,miss.now);
 const last=snap(31);const c=integrate(last.b,f,last.now);
 assert.equal(c.vehicles[0].days[0].distance_km,10);assert.equal(c.vehicles[0].trips.length,1);
});
test('calendar status dedupes days, never assigns zero for absent metrics or invalid rows',()=>{
 const a=snap(18);a.b.vehicles[0].days=[{date:'2026-12-01',distance_km:0},{date:'2026-12-01',distance_km:0},{date:'2026-12-02',distance_km:null}];
 assert.equal(coverage(a.b,a.now).observedVehicleDays,1);assert.equal(coverage(a.b,a.now).expectedVehicleDays,18);
});
test('background backfill drains distinct pages without a browser, stays bounded, does not retry access failures',async()=>{
 const delay=[],wait=async n=>delay.push(n);let i=0;
 assert.equal(await drain(async()=>({status:200,body:{cursor:String(i++),synced_at:'s',more:i<6}}),{wait}),6);
 assert.deepEqual(delay,[1500,1500,1500,1500,1500]);
 assert.equal(await drain(async()=>({status:503,body:{error:'GPS_AUTH'}}),{wait}),1);
 assert.equal(await drain(async()=>({status:200,body:{cursor:'same',more:true}}),{wait}),2);
 assert.equal(await drain(async()=>({status:200,body:{cursor:String(i++),more:true}}),{max:4,wait}),4);
});
test('31st cold start without older accepted evidence reports 30/31, not a fake day',t=>{
 const f=file(t),a=snap(31);const b=integrate(a.b,f,a.now);assert.equal(b.calendar_month.dailyCoverage,'partial');
 assert.equal(b.calendar_month.expectedVehicleDays,31);assert.equal(b.calendar_month.observedVehicleDays,30);
 assert.equal(b.vehicles[0].days.length,30);assert.equal(fs.existsSync(f),false);
});
test('source-health detects calendar gaps on a complete rolling month and never turns stale data fresh',t=>{
 const f=file(t),a=snap(31),b=integrate(a.b,f,a.now),check=require('./source-health.cjs').classifySource;
 const status=check('month',200,b,a.now);
 assert.equal(status.state,'partial');assert.equal(status.reason,'incomplete_calendar_month');assert.equal(status.completeCalendarVehicleDays,29);
 assert.equal(coverage(b,a.now+46*60000).dailyCoverage,'unknown');
});
