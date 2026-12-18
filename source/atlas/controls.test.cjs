'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {datePresets,comparison,applyQuick,scopeHtml}=require('./controls.js');
const date='2026-12-18';
test('calendar presets and rolling windows are genuinely different Baku date ranges',()=>{
 const byId=Object.fromEntries(datePresets(date).map(p=>[p.id,[p.from,p.to]]));
 assert.deepEqual(byId.week,['2026-12-14','2026-12-18']);
 assert.deepEqual(byId['previous-week'],['2026-12-07','2026-12-13']);
 assert.deepEqual(byId['rolling-7'],['2026-12-12','2026-12-18']);
 assert.deepEqual(byId.month,['2026-12-01','2026-12-18']);
 assert.deepEqual(byId['previous-month'],['2026-11-01','2026-11-30']);
 assert.deepEqual(byId['rolling-30'],['2026-11-19','2026-12-18']);
});
test('month, nonmatching custom range and unequal full months compare against explicit ranges',()=>{
 const select=(today,from,to,period)=>comparison({today,from,to,params:new URLSearchParams({period})});
 assert.deepEqual(select(date,'2026-12-01',date,'month'),{from:'2026-11-01',to:'2026-11-18',label:'Предыдущий календарный месяц'});
 assert.deepEqual(select(date,'2026-11-01','2026-11-30','previous-month'),{from:'2026-10-01',to:'2026-10-31',label:'Предыдущий календарный месяц'});
 assert.deepEqual(select('2026-03-31','2026-03-01','2026-03-31','month'),{from:'2026-02-01',to:'2026-02-28',label:'Предыдущий календарный месяц'});
 assert.deepEqual(select(date,'2026-11-01','2026-11-30','custom'),{from:'2026-10-02',to:'2026-10-31',label:'Предыдущий период той же длины'});
});
test('quick controls explicitly retain their date kind and mark incomplete days',()=>{
 let result;
 const ctx={today:date,from:'2026-12-01',to:date,filter:p=>{result=p}};
 applyQuick(ctx,'previous-month');
 assert.deepEqual(result,{from:'2026-11-01',to:'2026-11-30',period:'previous-month'});
 assert.match(scopeHtml(ctx),/Баку · день идёт/);
});
const {resolveScope,periodChoice}=require('./controls.js');
const q=s=>new URLSearchParams(s);
test('a bare entry (including period-less report and car routes) starts this Baku calendar month',()=>{
 const today=globalThis.AtlasFinance.day('2027-01-31T20:05Z'); // 00:05 in Baku
 assert.equal(today,'2027-02-01');
 for(const url of ['','view=overview','view=reports&car=vehicle']) {
  assert.deepEqual(resolveScope(q(url),today),{from:today,to:today,period:'month'});
 }
 assert.deepEqual(resolveScope(q('view=overview'),date),{from:'2026-12-01',to:date,period:'month'});
});
test('named links without bounds resolve their explicit preset; malformed ranges fall back to month',()=>{
 assert.deepEqual(resolveScope(q('period=week'),date),{from:'2026-12-14',to:date,period:'week'});
 for(const source of ['period=fault','from=2026-12-14','to=tomorrow&period=week','from=2026-12-20&to=2026-12-31']) {
  assert.deepEqual(resolveScope(q(source),date),{from:'2026-12-01',to:date,period:'month'});
 }
});
test('explicit week/custom choices round-trip independently from clean month and historical snapshots stay pinned',()=>{
 const select=id=>{let next;applyQuick({today:date,filter:p=>{next=p}},id);return next};
 const week=select('week'),month=select('month');
 const search=(view,p)=>new URLSearchParams({view,...p});
 for(const view of ['overview','cars','reports','overview']){
  assert.deepEqual(resolveScope(search(view,week),date),week);
  assert.deepEqual(resolveScope(search(view,month),date),month);
 }
 assert.deepEqual(resolveScope(search('reports',week),'2027-01-02'),{from:week.from,to:week.to,period:'custom'});
 assert.deepEqual(resolveScope(search('cars',{...month,period:'custom'}),date),{...month,period:'custom'});
 assert.deepEqual(resolveScope(q('from=2026-12-05&to=2026-12-08'),date),{from:'2026-12-05',to:'2026-12-08',period:'custom'});
 // A Monday that is also the first of the month: identical dates, different intent.
 const overlap='2027-02-01';
 for(const period of ['month','week','today']){
  const scope=resolveScope(q('period='+period),overlap);
  assert.equal(periodChoice({today:overlap,...scope,params:search('cars',scope)}).id,period);
 }
 assert.match(scopeHtml({today:date,...month,params:search('overview',month)}),/Этот месяц<\/b> · 1 – 18 декабря 2026/);
});

test('implicit month stays live across Baku midnight and across month/year after vehicle and section navigation; real detail links remain pinned',()=>{
 const {scopeQuery,followsMonth}=require('./controls.js');
 const today='2026-12-31',next='2027-01-01';
 const auto={today,from:'2026-12-01',to:today,carId:'648',params:q('period=month'),followMonth:true};
 for(const view of ['overview','cars','shifts','reports','fuel']){
  const link=scopeQuery(auto,view,{});
  assert.equal(link.get('car'),'648');assert.equal(followsMonth(link),true);
  assert.deepEqual(resolveScope(link,next),{from:next,to:next,period:'month'});
 }
 for(const [view,detail] of [['map',{origin:'shift-day',date:today}],['shifts',{calculated:'observed'}],['fuel',{receipt:'receipt'}],['overview',{from:today,to:today,period:'custom'}]]){
  const link=scopeQuery(auto,view,detail);assert.ok(!followsMonth(link));
  assert.equal(resolveScope(link,next).to,today);assert.equal(link.get('car'),'648');
 }
 const dated=scopeQuery({...auto,followMonth:false},'cars',{car:'other'});
 assert.equal(followsMonth(dated),false);assert.equal(resolveScope(dated,next).from,auto.from);
 const chosen=scopeQuery({...auto,followMonth:false,from:today},'cars',{from:auto.from,to:today,period:'month'},true);
 assert.equal(followsMonth(chosen),true);
});

test('day-object → Overview restores its real parent period; deep-linked day defaults to month and explicit Today is preserved',()=>{
 const {overviewParent,overviewReturn}=require('./controls.js');
 const home=q('view=overview&period=month'),m={from:'2026-12-01',to:date,period:'month',live:true};
 const deep=q('view=map&origin=shift-day&car=648&from='+date+'&to='+date+'&date='+date);
 const context={today:date,from:m.from,to:m.to,followMonth:true,params:home};
 assert.deepEqual(overviewParent(context,home,null,deep),{live:true});
 assert.deepEqual(overviewReturn(deep,null,date),m);
 assert.deepEqual(overviewReturn(deep,{ownerScope:{live:true}},date),m);
 const picked=q('view=overview&from='+date+'&to='+date+'&period=today');
 const original=overviewParent({...context,from:date,to:date,params:picked,followMonth:false},picked,null,deep);
 assert.deepEqual(overviewReturn(deep,{ownerScope:original},date),{from:date,to:date,period:'today',live:false});
 assert.equal(overviewReturn(picked,null,date),null);
 assert.equal(overviewReturn(q(deep+'&period=today'),null,date),null);
});
