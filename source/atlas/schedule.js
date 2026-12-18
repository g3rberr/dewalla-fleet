;((host)=>{
'use strict';
// Reconcile the time of a purchase against evidence, not a current settings
// screen. Policy dates refer to the Baku date the work window starts on.
const dayMs=86400000,bakuOffset=14400000;
const fallback=Object.freeze({start:'09:00',end:'18:00',label:'09:00–18:00',source:'calculated_today'});
const list=v=>Array.isArray(v)?v:[];
const dayAt=at=>Number.isFinite(at)&&Math.abs(at+bakuOffset)<=8640000000000000?new Date(at+bakuOffset).toISOString().slice(0,10):'';
const validDay=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&s>='2000-01-01'&&dayAt(Date.parse(s))===s;
const validTime=s=>typeof s==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s);
const instant=v=>typeof v==='string'&&/T.*(?:Z|[+-]\d\d:?\d\d)$/i.test(v)?Date.parse(v):NaN;
const startOf=day=>Date.parse(day+'T00:00:00+04:00');
const ruleSource=v=>v==='confirmed'||v==='calculated' ? v : null;
function datedRules(rules){
  return list(rules).flatMap(r=>{
    if(!r||!validDay(r.from)||(r.to!=null&&(!validDay(r.to)||r.to<r.from))||
       !validTime(r.start)||!validTime(r.end)||r.start===r.end||!ruleSource(r.source))return [];
    const vehicleId=r.vehicleId==null?'':String(r.vehicleId);
    return [{from:r.from,to:r.to||null,start:r.start,end:r.end,vehicleId,source:r.source}];
  });
}
function makeWindow(rule,day) {
  const begin=Date.parse(day+'T'+rule.start+':00+04:00');
  const finish=Date.parse(day+'T'+rule.end+':00+04:00')+(rule.end<rule.start?dayMs:0);
  return {...rule,day,begin,finish,label:rule.start+'–'+rule.end+(rule.end<rule.start?' (+1)':'')};
}
// A scenario is intentionally not a stored policy. Only an owner can apply it in
// the current tab. No caller can send a scenario through datedRules as a fact.
function scenarioRule(r){
  if(!r||!validDay(r.from)||!validDay(r.to)||r.from>r.to||!validTime(r.start)||!validTime(r.end)||r.start===r.end)return null;
  if(r.vehicleId!=null&&(typeof r.vehicleId!=='string'||r.vehicleId.length>96))return null;
  return Object.freeze({from:r.from,to:r.to,start:r.start,end:r.end,vehicleId:r.vehicleId||'',source:'scenario'});
}
// Only an actually confirmed current policy can seed a historical estimate.
// Seeding does not extend the effective dates of the underlying rule; mixed
// fleet schedules cannot supply a single fleet-wide assumption.
function defaultScenario(ctx={}){
  const {crew,today,from,to}=ctx,id=String(ctx.carId||'');
  if(!crew||crew.role!=='owner'||crew.scheduleConfig==='invalid'||!validDay(today)||
      !validDay(from)||!validDay(to)||from>to||to>today||from>=today)return null;
  const rules=datedRules(crew.scheduleRules),current=rules.filter(r=>r.from<=today&&(!r.to||today<=r.to));
  const personal=id&&current.filter(r=>r.vehicleId===id);
  const choices=personal?.length?personal:current.filter(r=>!r.vehicleId);
  if(choices.length!==1||choices[0].source!=='confirmed')return null;
  const c=choices[0];
  if(!id&&current.some(r=>r.vehicleId&&(r.source!=='confirmed'||r.start!==c.start||r.end!==c.end)))return null;
  if(c.from<=from&&(!c.to||to<=c.to))return null;
  return scenarioRule({from,to,start:c.start,end:c.end,vehicleId:id});
}
function options(ctx={}){
  const crew=ctx.crew||{},invalid=crew.scheduleConfig==='invalid';
  return {rules:invalid?[]:datedRules(crew.scheduleRules),today:ctx.today,calculateToday:!invalid,scheduleInvalid:invalid,
    scenario:!invalid&&crew.role==='owner'?scenarioRule(ctx.scheduleScenario):null};
}
function policyAt(at,vehicleId,rules,{today=dayAt(Date.now()),calculateToday=true,scenario=null,scheduleInvalid=false}={}){
  const day=dayAt(at);
  if(!validDay(day)||vehicleId==null||vehicleId==='')return {window:null,reason:'no_dated_schedule'};
  if(scheduleInvalid)return {window:null,reason:'schedule_invalid'};
  const prevDay=dayAt(at-dayMs),id=String(vehicleId),trial=scenarioRule(scenario);
  function forDay(on) {
    const active=rules.filter(r=>(!r.vehicleId||r.vehicleId===id)&&on>=r.from&&(!r.to||on<=r.to));
    const vehicle=active.filter(r=>r.vehicleId===id);
    if(active.length)return vehicle.length?vehicle:active;
    return trial&&on>=trial.from&&on<=trial.to&&(!trial.vehicleId||trial.vehicleId===id)?[trial]:[];
  }
  const here=forDay(day), prior=forDay(prevDay);
  const passing=prior.filter(r=>r.end<r.start).map(r=>makeWindow(r,prevDay)).filter(w=>at<w.finish);
  const hereWindow=here.length===1?makeWindow(here[0],day):null;
  if(here.length>1||passing.length&&prior.length>1)
    return {window:null,reason:'schedule_conflict'};
  if(passing.length===1&&hereWindow&&at>=hereWindow.begin){
    // When an overnight scenario crosses into a dated policy (or vice versa),
    // an actual dated policy always takes precedence over a what-if.
    if(passing[0].source==='scenario'&&hereWindow.source!=='scenario')return {window:hereWindow,reason:null};
    if(hereWindow.source==='scenario'&&passing[0].source!=='scenario')return {window:passing[0],reason:null};
    return {window:null,reason:'schedule_conflict'};
  }
  if(passing.length===1&&passing[0].source==='scenario'&&hereWindow&&hereWindow.source!=='scenario')
    return {window:hereWindow,reason:null};
  if(passing.length===1)return {window:passing[0],reason:null};
  if(hereWindow)return {window:hereWindow,reason:null};
  if(calculateToday&&day===today)return {window:makeWindow(fallback,day),reason:null};
  return {window:null,reason:'no_dated_schedule'};
}
function windowAt(at,vehicleId,opts={}){
  return policyAt(at,vehicleId,datedRules(opts.rules),opts);
}
function shiftContext(tx,shifts,now=Date.now(),options={}){
  const at=instant(tx?.occurred_at),day=dayAt(at),vehicleId=tx?.vehicleId;
  const result=(status,extra={})=>({status,shift:null,inWindow:null,late:false,window:null,reason:null,...extra});
  if(!validDay(day))return result('unknown',{reason:'time_unknown'});
  if(vehicleId==null||vehicleId==='')return result('unassigned',{reason:'no_vehicle'});
  const {window,reason}=windowAt(at,vehicleId,{...options,today:options.today||dayAt(now)});
  const inWindow=window?at>=window.begin&&at<window.finish:null;
  const dayStart=startOf(day);
  const actual=list(shifts).filter(s=>!s?.inferred&&String(s?.vehicleId)===String(vehicleId)).map(s=>{
    const start=instant(s.start?.at);
    // An unclosed shift cannot extend into following Baku dates.
    const end=s.end?instant(s.end.at):Math.min(now+1,startOf(dayAt(start))+dayMs);
    return {s,start,end};
  }).filter(x=>x.start<x.end&&x.start<dayStart+dayMs&&x.end>dayStart);
  const matches=actual.filter(x=>x.start<=at&&at<x.end);
  if(matches.length>1)return result('overlap',{inWindow,window,reason:'shift_conflict'});
  if(matches.length===1){
    const {s,end}=matches[0];
    return result('registered',{shift:s,inWindow,window,late:!!s.end&&end-at<=1800000});
  }
  if(actual.length)return result('outActual',{inWindow,window});
  if(!window)return result('unknown',{reason});
  if(!inWindow)return result('outside',{inWindow,window});
  const shift={id:'inferred:'+vehicleId+':'+window.day,vehicleId,day:window.day,begin:window.begin,
    finish:window.finish,through:window.finish,inferred:true,scheduleLabel:window.label,scheduleSource:window.source,
    start:{at:new Date(window.begin).toISOString()},end:{at:new Date(window.finish).toISOString()}};
  return result('schedule',{inWindow,window,shift});
}
const api=Object.freeze({fallback,datedRules,scenarioRule,defaultScenario,options,windowAt,shiftContext});
if(typeof module!=='undefined') module.exports=api;
host.AtlasSchedule=api;
})(typeof window==='undefined'?globalThis:window);
