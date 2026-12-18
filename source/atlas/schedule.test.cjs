'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {shiftContext}=require('./schedule.js');
const clock=Date.parse('2026-12-18T23:00:00+04:00');
const time=(d,hh)=>'2026-12-'+d+'T'+hh+':00+04:00';
const tx=(d,at,v='1')=>({vehicleId:v,occurred_at:time(d,at)});
const rule=(from,to,start,end,extra={})=>({from:'2026-12-'+from,to:to?'2026-12-'+to:null,start,end,source:'confirmed',...extra});
const get=(d,h,rules=[],shifts=[],v='1',options={})=>shiftContext(tx(d,h,v),shifts,clock,{rules,...options});

test('calculated 09–18 is for today only; old unmatched checks retain unknown',()=>{
 for(const [d,h,status] of [['18','08:59','outside'],['18','09:00','schedule'],['18','17:59','schedule'],['18','18:00','outside'],['17','09:30','unknown'],['17','19:30','unknown']]){
  const x=get(d,h);
  assert.equal(x.status,status,d+' '+h);
  if(d==='18')assert.equal(x.window.source,'calculated_today');
  else assert.equal(x.reason,'no_dated_schedule');
 }
 assert.equal(get('18','14:00',[],[],'1',{calculateToday:false}).status,'unknown');
});

test('uses the policy effective on the purchase day, including Baku UTC past-midnight rollover',()=>{
 const rules=[rule('02','10','09:00','18:00'),rule('11',null,'10:00','19:00')];
 assert.equal(get('01','10:00',rules).status,'unknown');
 assert.equal(get('10','18:00',rules).status,'outside');
 assert.equal(get('11','09:59',rules).status,'outside');
 assert.equal(get('11','18:00',rules).shift.scheduleLabel,'10:00–19:00');
 const midnight=shiftContext({vehicleId:'1',occurred_at:'2026-12-10T20:00:00.000Z'},[],clock,{rules});
 assert.equal(midnight.window.day,'2026-12-11');
});

test('vehicle rule outranks fleet; ambiguous schedules stay unknown rather than defaulting',()=>{
 const fleet=rule('01','18','09:00','18:00');
 const personal=rule('04','10','10:00','19:00',{vehicleId:'1'});
 assert.equal(get('05','09:30',[fleet,personal]).status,'outside');
 assert.equal(get('05','09:30',[fleet,personal],[],'2').status,'schedule');
 assert.equal(get('05','09:30',[fleet,personal,personal]).reason,'schedule_conflict');
 assert.equal(get('18','11:00',[fleet,fleet]).reason,'schedule_conflict');
});

test('overnight schedule belongs to prior date while its window is open',()=>{
 const night=rule('06','06','22:00','06:00');
 const morning=rule('07','07','09:00','18:00');
 assert.equal(get('07','05:59',[night,morning]).shift.day,'2026-12-06');
 assert.equal(get('07','06:00',[night,morning]).status,'outside');
 assert.equal(get('07','10:00',[night,morning]).shift.day,'2026-12-07');
 assert.equal(get('07','05:59',[night,rule('07','07','04:00','18:00')]).reason,'schedule_conflict');
 assert.equal(get('07','05:59',[night,rule('06','06','04:00','18:00'),morning]).reason,'schedule_conflict');
});

test('registered time outranks schedule; end is excluded and overlapping records are unresolved',()=>{
 const old=rule('05','05','09:00','18:00');
 const actual={id:'real',vehicleId:'1',start:{at:time('05','18:20')},end:{at:time('05','19:00')}};
 const checked=get('05','18:39',[old],[actual]);
 assert.strictEqual(checked.shift,actual);assert.equal(checked.inWindow,false);assert.equal(checked.late,true);
 assert.equal(get('05','19:00',[old],[actual]).status,'outActual');
 assert.equal(get('05','18:39',[old],[actual,{...actual,id:'another'}]).reason,'shift_conflict');
 assert.equal(get('05','18:39',[old],[actual],'').status,'unassigned');
 const overnight={...actual,start:{at:time('04','23:00')},end:{at:time('05','02:00')}};
 assert.equal(get('05','01:59',[],[overnight]).status,'registered');
 assert.equal(get('05','01:59',[],[{...overnight,end:null}]).status,'unknown');
});

test('invalid timestamps and invalid or unconfirmed configuration never imply shift classification',()=>{
 for(const at of ['2026-12-18','2026-12-18T10:00:00','invalid']){
  assert.equal(shiftContext({vehicleId:'1',occurred_at:at},[],clock).reason,'time_unknown');
 }
 for(const r of [rule('32',null,'09:00','18:00'),rule('04','03','09:00','18:00'),rule('01','17','25:00','18:00'),rule('01','17','18:00','18:00'),rule('01','17','09:00','18:00',{source:undefined})]){
  assert.equal(get('05','12:00',[r]).reason,'no_dated_schedule');
 }
});

const {options,scenarioRule,windowAt,defaultScenario}=require('./schedule.js');
const scenario={from:'2026-12-01',to:'2026-12-17',start:'09:00',end:'18:00',vehicleId:''};
test('owner scenario classifies exact historical Baku boundaries, incl. report dates; historical evidence still takes precedence',()=>{
 const crew={role:'owner',scheduleRules:[]},ctx={today:'2026-12-18',crew,scheduleScenario:scenario};
 for(const [h,expected] of [['08:59','outside'],['09:00','schedule'],['17:59','schedule'],['18:00','outside']]){
  const v=shiftContext(tx('01',h),[],clock,options(ctx));assert.equal(v.status,expected);assert.equal(v.window.source,'scenario');
 }
 const old=rule('01','02','09:00','19:00');
 assert.equal(get('01','18:30',[old],[],'1',{scenario}).window.source,'confirmed');
 assert.equal(get('01','18:30',[old],[],'1',{scenario}).status,'schedule');
 assert.equal(get('01','18:30',[old,old],[],'1',{scenario}).reason,'schedule_conflict');
 assert.equal(get('01','18:30',[],[],'',{scenario}).status,'unassigned');
 assert.equal(get('01','18:30',[],[],'2',{scenario:{...scenario,vehicleId:'1'}}).status,'unknown');
 const registered={vehicleId:'1',start:{at:time('01','19:00')},end:{at:time('01','19:55')}};
 const v=get('01','19:20',[],[registered],'1',{scenario});
 assert.equal(v.status,'registered');assert.equal(v.inWindow,false);assert.strictEqual(v.shift,registered);
 assert.equal(shiftContext(tx('01','10:00'),[],clock,options({...ctx,crew:{role:'driver'}})).status,'unknown');
 assert.equal(shiftContext(tx('01','10:00'),[],clock,options({...ctx,crew:{role:'owner',scheduleConfig:'invalid'}})).reason,'schedule_invalid');
 assert.deepEqual(crew,{role:'owner',scheduleRules:[]});
});
test('scenario never passes as a policy; dates, scope and overnight checked',()=>{
 const {datedRules}=require('./schedule.js');const s=scenarioRule(scenario);
 assert.equal(s.source,'scenario');assert.deepEqual(datedRules([s]),[]);
 for(const bad of [{from:'2026-02-30'},{start:'18:00'},{end:'24:00'},{to:'2025-12-03'},{vehicleId:{}}])assert.equal(scenarioRule({...scenario,...bad}),null);
 const night={...scenario,start:'22:00',end:'06:00'};
 const at=Date.parse(time('02','05:59')),w=windowAt(at,'1',{scenario:night,calculateToday:false}).window;
 assert.equal(w.day,'2026-12-01');assert.equal(w.source,'scenario');assert.ok(at>=w.begin&&at<w.finish);
 const confirmed=windowAt(at,'1',{scenario:night,rules:[rule('02','02','09:00','18:00')]}).window;
 assert.equal(confirmed.source,'confirmed');assert.ok(at<confirmed.begin);
});
test('whole current report seeds only a confirmed usual schedule, retains date-appropriate evidence and never assumes a mixed fleet',()=>{
 const today=rule('18',null,'09:00','18:00');
 const ctx={from:'2026-12-01',to:'2026-12-18',today:'2026-12-18',carId:'',crew:{role:'owner',scheduleRules:[today]}};
 const s=defaultScenario(ctx);assert.deepEqual(s,{...scenario,to:ctx.to,source:'scenario'});
 assert.equal(defaultScenario({...ctx,from:ctx.today}),null);
 assert.equal(defaultScenario({...ctx,crew:{role:'owner',scheduleRules:[]}}),null);
 const shift=hh=>get('17',hh,ctx.crew.scheduleRules,[],'1',{scenario:s});
 assert.equal(shift('18:30').status,'outside');assert.equal(shift('14:00').window.source,'scenario');
 assert.equal(get('18','14:00',ctx.crew.scheduleRules,[],'1',{scenario:s}).window.source,'confirmed');
 const personal={...today,vehicleId:'2',end:'19:00'},crew={...ctx.crew,scheduleRules:[today,personal]};
 assert.equal(defaultScenario({...ctx,crew}),null);
 assert.equal(defaultScenario({...ctx,crew,carId:'2'}).end,'19:00');
 assert.equal(defaultScenario({...ctx,crew,carId:'1'}).end,'18:00');
 assert.equal(defaultScenario({...ctx,crew:{...crew,scheduleRules:[{...today,source:'calculated'}]}}),null);
 assert.equal(defaultScenario({...ctx,crew:{...crew,scheduleRules:[{...today,from:'2026-01-01'}]}}),null);
 assert.equal(defaultScenario({...ctx,crew:{...crew,role:'driver'}}),null);
});
