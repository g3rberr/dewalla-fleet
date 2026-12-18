const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const html=fs.readFileSync('source/month-panel.html','utf8');
const code=fs.readFileSync('source/month-panel.js','utf8');
const acc=new Map();
let writes=0,focus=null;
class Dom extends EventTarget{
  constructor(tag,id,hidden=false){
    super();
    Object.assign(this,{tag,id,hidden,text:'',dataset:{},children:[],style:{},disabled:false})
  }
  get textContent(){return this.text}
  set textContent(t){writes++;this.text=String(t)}
  setAttribute(name,val){this[name]=val;writes++}
  append(el){this.children.push(el);writes++}
  replaceChildren(...els){this.children=els;writes++}
  click(){if(!this.disabled)return this.onclick?.()}
  focus(){focus=this}
  getBoundingClientRect(){return {width:300,left:0}}
}
for(const m of html.matchAll(/<([a-z0-9]+)\b([^>]*)\bid="([^"]+)"([^>]*)>/g)){
  assert(!acc.has(m[3]));
  acc.set(m[3],new Dom(m[1],m[3],/\bhidden\b/.test(m[2]+m[4])));
}
const getElementById=id=>{assert(acc.has(id),id);return acc.get(id)};
const by=id=>getElementById('fm-'+id);
const document=Object.assign(new EventTarget(),{getElementById,createElement:t=>new Dom(t)});
const window=new EventTarget();
let refreshed=0;
window.dewallaRefresh=async kind=>{assert.equal(kind,'month');refreshed++};
vm.runInNewContext(code,{document,window},{filename:'month-panel.js'});
const update=data=>window.dispatchEvent(new CustomEvent('dewalla-snapshot',{detail:data}));
assert(by('body').hidden);
const day=86400000;
const now=Date.UTC(2026,1,1,0,0,0), offset=14400000;
const date=n=>new Date(now-n*day).toISOString().slice(0,10);
const stamp=(n,h)=>new Date(now-offset-n*day+h*3600000).toISOString();
const data={month_status:'ok',month_synced_at:stamp(0,15),
 vehicles:['MERCEDES SPRİNTER','FORD TRANSİT'].map((name,n)=>({
  id:n,plate_number:'TEST-'+n,name,coverage_from:stamp(29,0),coverage_to:stamp(0,15),
  days:Array.from({length:30},(_,i)=>({date:date(i),distance_km:i?2+n:0,engine_seconds:3600,idle_seconds:60})),
  trips:[{id:1,started_at:stamp(0,0.5),ended_at:stamp(0,1.5),distance_km:0.2,moving_seconds:800},
    {id:2,started_at:stamp(1,23.5),ended_at:stamp(0,1.3),distance_km:15.5,moving_seconds:2600},
    {id:2,started_at:stamp(1,23.5),ended_at:stamp(0,1.3),distance_km:15.5,moving_seconds:2600}]
 }))};
update(data);
assert(!by('body').hidden);
assert.equal(by('kt').text,'145');
assert.equal(by('et').text,'60:00');
assert.equal(by('it').text,'1:00');
assert.equal(by('kd').text,'0 км');
assert.equal(by('count').text,'2');
assert.match(by('status').text,/Окно суточной сводки GPS: 03\.01\.2026 – 01\.02\.2026/);
assert.equal(by('events').children.length,2);
assert.equal(by('events').children[0].children[0].text,'00:30–01:30');
assert.match(by('note').text,/4/);
assert.equal(by('vehicles').children.length,3);
assert.match(by('vehicles').children[1].title,/Mercedes-Benz/);
assert.match(by('vehicles').children[2].title,/Ford Transit/);
const before=writes;
data.vehicles[0].position={latitude:35};
data.vehicles[1].track=[1,2,3];
data.fuel_status='ok';data.refuels=[{}];
update(structuredClone(data));
assert.equal(writes,before);
const buttons=by('bars').children;
assert.equal(buttons.length,30);
buttons[28].click();
assert.equal(by('kd').text,'5 км');
assert.equal(by('events').children[1].children[0].text,'23:30–01:18 +1');
by('vehicles').children[1].click();
assert.equal(by('kt').text,'58');
assert.equal(by('kd').text,'2 км');
assert.equal(by('count').text,'1');
buttons[28].onkeydown({key:'ArrowRight',preventDefault(){}});
assert.equal(focus,buttons[29]);
assert(by('next').disabled);
buttons[29].onkeydown({key:'Home',preventDefault(){}});
assert(by('back').disabled);
by('next').click();
assert.equal(buttons[1]['aria-pressed'],'true');
by('bars').onpointermove({clientX:281,buttons:1});
assert.equal(buttons[28]['aria-pressed'],'true');
by('idle').click();
assert.equal(by('idle')['aria-pressed'],'true');
assert.match(by('max').text,/0:01/);
by('engine').click();
assert.equal(by('engine')['aria-pressed'],'true');
assert.match(by('max').text,/1:00/);
data.vehicles[0].days[1].engine_seconds=null;
data.month_status='partial';
update(data);
assert.equal(by('ed').text,'—');
assert.equal(by('et').text,'29:00*');
assert.equal(buttons[28].dataset.kind,'empty');
assert.equal(by('ind').dataset.tone,'old');
by('vehicles').children[0].click();
assert.equal(buttons[28].dataset.kind,'partial');
assert.equal(by('ed').text,'1:00*');
data.vehicles.forEach(v=>{v.trips_as_of=null;v.trips=[]});
update(data);
assert.equal(by('count').text,'—');
assert.match(by('note').text,/не передана/);
// An old date remains addressable, even when it has no corresponding
// 30-day bar. Do not silently substitute the last selected in-range day.
let route;
window.fleetMonitor={browse(){},day:(date,id)=>{route={date,id}}};
window.fleetMonthPick('1',date(44));
assert.equal(by('outside').hidden,false);
assert.match(by('outside').text,/19\.12\.2025.*03\.01\.2026 – 01\.02\.2026.*отдельно запросить трек/);
assert.equal(by('kd').text,'—');
assert(buttons.every(b=>b['aria-pressed']==='false'));
by('open-track').click();
assert.deepEqual(route,{date:date(44),id:'1'});
by('next').click();
assert.equal(by('outside').hidden,true);
assert.equal(buttons[0]['aria-pressed'],'true');
assert.equal(window.fleetMonthRange().car,'1');
assert.equal(window.fleetMonthRange().from,date(29));
assert.equal(window.fleetMonthRange().to,date(0));
// An absent or reversed coverage interval must not certify an empty history.
// The selected day remains one calendar date, rather than a rolling-day estimate.
window.fleetMonthPick('1',date(10));
for (const [start,end,until] of [[undefined,stamp(0,15),stamp(0,15)], [stamp(29,0),stamp(0,15),'invalid'], [stamp(0,15),stamp(29,0),stamp(29,0)]]) {
  Object.assign(data.vehicles[1],{coverage_from:start,coverage_to:end,trips_as_of:until,trips:[]});
  update(data);
  assert.equal(by('count').text,'—');
  assert.match(by('events').children[0].text,/не передана/);
}
Object.assign(data.vehicles[1],{coverage_from:stamp(10,12),coverage_to:stamp(0,15),trips_as_of:stamp(0,15)});
update(data);
assert.equal(by('count').text,'0*');
assert.match(by('events').children[0].text,/полученной части/);
data.month_status='stale';
update(data);assert(!by('body').hidden);
assert.match(by('status').text,/сохранён/);
data.month_status='error';data.vehicles=[];
update(data);
assert(by('body').hidden);
assert.equal(by('ind').dataset.tone,'issue');
by('refresh').click().then(()=>{assert.equal(refreshed,1);console.log('PASS 30 bars, filter, dates, details, totals, no unrelated renders, stale, errors, retry')});
