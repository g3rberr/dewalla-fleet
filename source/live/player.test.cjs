'use strict';
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const {test}=require('node:test');
const src=file=>fs.readFileSync(path.join(__dirname,file),'utf8');

function fixture(){
  class Element extends EventTarget{
    constructor(){
      super();
      this.style={setProperty(key,value){this[key]=value}};
      this.dataset={};
      this.attrs={};
    }
    getBoundingClientRect(){return {left:20,width:640}}
    setAttribute(key,value){this.attrs[key]=String(value)}
    click(){if(!this.disabled)this.onclick?.()}
    keyboard(key){let handled=false;this.onkeydown({key,preventDefault(){handled=true}});return handled}
    scrub(x){this.value=String(x);this.oninput()}
    change(x){this.value=String(x);this.onchange()}
  }
  const nodes=new Map();
  const panel=src('map-panel.html').split('<div id="sl-timeline">')[1];
  for(const [,id] of panel.matchAll(/\bid="([^"]+)"/g))nodes.set(id,new Element());
  nodes.set('sl-timeline',new Element());
  const by=id=>{assert.ok(nodes.has('sl-'+id),id);return nodes.get('sl-'+id)};
  const document=Object.assign(new EventTarget(),{hidden:false,getElementById:id=>nodes.get(id)});
  let elapsed=0,serial=0;
  const timers=new Map();
  const sandbox={document,window:{},performance:{now:()=>elapsed},clearTimeout:id=>timers.delete(id),
    setTimeout(fn,delay){
      assert.ok(Number.isFinite(delay)&&delay>=0);
      assert.equal(timers.size,0,'only one timer should run');
      timers.set(++serial,{fn,at:elapsed+delay});return serial;
    }};
  for(const file of ['analysis.js','player.js'])vm.runInNewContext(src(file),sandbox,{filename:file});
  function advance(delta,late=false){
    const target=elapsed+delta;
    while(timers.size){
      const [id,t]=timers.entries().next().value;
      if(t.at>target)break;
      timers.delete(id);
      elapsed=late?target:t.at;
      t.fn();
    }
    elapsed=target;
  }
  const calls=[];
  const player=sandbox.window.createFleetPlayer({onPoint:(p,i)=>calls.push({p,i})});
  const hover=(x,options={})=>by('graph').onpointermove({clientX:20+x,buttons:0,pointerType:'mouse',...options});
  const leave=()=>by('graph').onpointerleave();
  return {player,by,advance,calls,timers,document,hover,leave,host:sandbox.window};
}
const base=Date.parse('2026-02-27T19:59:50Z');
function point(seconds,speed=30){
  return {latitude:40.38,longitude:49.78+seconds/100000,speed_kmh:speed,
    recorded_at:new Date(base+seconds*1000).toISOString()};
}
const route=[point(0),point(6),point(30,0),point(60,40)];

test('setup, seek, time-based slider, arrows, pausing and explicit return to live',()=>{
  const {by,player,calls,timers}=fixture();
  assert.ok(by('play').disabled);
  player.setTrack(route);
  assert.equal(calls.length,0);
  assert.equal(timers.size,0);
  assert.equal(by('now').attrs['aria-pressed'],'true');
  assert.equal(by('velocity').textContent,'40 км/ч');
  assert.equal(by('start').textContent,'23:59:50');
  assert.equal(by('end').textContent,'00:00:50');
  assert.match(by('line').attrs.d,/L64 /); // 6/60 seconds, not 1/3 of the points
  assert.match(by('line').attrs.d,/L320 61/);
  player.seek(1);
  assert.equal(calls[0].p,route[1]);
  assert.equal(calls[0].i,1);
  assert.equal(by('progress').attrs.width,'64');
  assert.equal(by('cursor').style.left,'10%');
  assert.equal(by('slider').value,'1000');
  player.pause();
  assert.equal(calls.length,1);
  assert.equal(by('now').attrs['aria-pressed'],'false');
  by('slider').scrub(4850);
  assert.equal(calls.at(-1).p,route[2]);
  assert.equal(by('velocity').textContent,'0 км/ч');
  assert.equal(by('count').textContent,'3 / 4');
  assert.ok(by('slider').keyboard('ArrowLeft'));
  assert.equal(calls.at(-1).i,1);
  assert.ok(by('slider').keyboard('Home'));
  assert.equal(calls.at(-1).i,0);
  assert.ok(by('slider').keyboard('End'));
  assert.equal(calls.at(-1).i,3);
  assert.equal(by('slider').keyboard('Tab'),false);
  by('now').click();
  assert.deepEqual(calls.at(-1),{p:null,i:-1});
  assert.equal(by('now').attrs['aria-pressed'],'true');
  const count=calls.length;
  player.stop();player.seek(-1);player.seek(99);
  assert.equal(calls.length,count);
});

test('one scheduled observed point at a time, speed change and pause resume preserve phase',()=>{
  const {by,player,calls,timers,advance}=fixture();
  player.setTrack(route);
  by('play').click();
  assert.equal(calls[0].i,0);
  assert.equal(timers.size,1);
  advance(50);
  by('play').click();
  assert.equal(timers.size,0);
  assert.equal(by('play').attrs['aria-pressed'],'false');
  advance(50000);
  assert.equal(calls.length,1);
  by('play').click();
  advance(49);
  assert.equal(calls.length,1);
  advance(1);
  assert.equal(calls.at(-1).p,route[1]);
  advance(100); // 12 seconds of track
  by('rate').change(30);
  advance(599);
  assert.equal(calls.length,2);
  advance(1);
  assert.equal(calls.at(-1).p,route[2]);
  advance(1000);
  assert.equal(calls.at(-1).p,route[3]);
  assert.equal(by('play').attrs['aria-pressed'],'false');
  assert.equal(timers.size,0);
  assert.equal(by('now').attrs['aria-pressed'],'false');
  by('play').click();
  assert.equal(calls.at(-1).p,route[0]);
  advance(5000,true);
  assert.equal(calls.at(-1).p,route[3]);
  assert.equal(calls.length,6,'late timer does not spam callbacks for missed points');
  assert.equal(timers.size,0);
});

test('missing speed and jumps break the line, without creating false stops or extra positions',()=>{
  const {by,player,calls}=fixture();
  const track=[point(0,0),point(20,null),point(40,40),point(60,50),point(361,50),{...point(362),latitude:55}];
  player.setTrack(track);
  assert.equal((by('line').attrs.d.match(/M/g)||[]).length,4);
  assert.equal(by('future').attrs.d,by('line').attrs.d);
  assert.doesNotMatch(by('fill').attrs.d,/NaN|undefined|Infinity/);
  player.seek(1);
  assert.equal(by('cursor').dataset.missing,'true');
  assert.equal(by('velocity').textContent,'— км/ч');
  assert.equal(calls.at(-1).p,track[1]);
  player.setTrack([point(1,null),point(4,null)]);
  assert.equal(by('line').attrs.d,'');
  assert.equal(by('empty').textContent,'Скорость не передана');
  assert.equal(by('slider').disabled,false);
  player.setTrack([point(1),{...point(2),latitude:null},point(3)]);
  by('slider').keyboard('End');
  assert.equal(calls.at(-1).i,2);
  assert.equal((by('line').attrs.d.match(/M/g)||[]).length,2);
});

test('pause on hidden page, reset without callback, no idle timers, empty or singleton track',()=>{
  const {by,player,calls,timers,document,advance}=fixture();
  player.setTrack(route);
  by('play').click();
  document.hidden=true;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(timers.size,0);
  assert.equal(by('stamp').textContent,'23:59:50');
  document.hidden=false;
  by('play').click();
  player.stop();
  assert.equal(by('now').attrs['aria-pressed'],'true');
  assert.equal(calls.length,1);
  assert.equal(timers.size,0);
  by('play').click();
  player.setTrack([point(22,0)]);
  assert.equal(calls.length,2);
  assert.ok(by('play').disabled);
  assert.ok(by('slider').disabled);
  assert.equal(by('velocity').textContent,'0 км/ч');
  assert.equal(by('now').attrs['aria-pressed'],'true');
  advance(60000);
  assert.equal(calls.length,2);
  assert.equal(timers.size,0);
  player.setTrack([]);
  assert.ok(by('cursor').hidden);
  assert.equal(by('count').textContent,'0 точек');
  by('play').click();
  assert.equal(timers.size,0);
});

test('mouse previews restore live or a pinned selection, clicks commit and touch never previews',()=>{
  const {by,player,calls,hover,leave}=fixture();
  player.setTrack(route);
  hover(64,{pointerType:'touch'});
  hover(64,{buttons:1});
  assert.equal(calls.length,0);
  hover(64);
  hover(65);
  assert.deepEqual(calls,[{p:route[1],i:1}]);
  assert.equal(by('stamp').textContent,'23:59:56');
  leave();
  assert.deepEqual(calls.at(-1),{p:null,i:-1});
  assert.equal(by('now').attrs['aria-pressed'],'true');
  player.seek(2);
  hover(64);
  assert.equal(calls.at(-1).p,route[1]);
  leave();
  assert.equal(calls.at(-1).p,route[2]);
  hover(0);
  by('slider').click();
  leave();
  assert.equal(calls.at(-1).i,0);
  by('slider').onpointerdown({pointerType:'mouse',button:0,clientX:84});
  assert.equal(calls.at(-1).i,1);
  hover(320);
  assert.equal(calls.at(-1).i,2);
  leave();
  assert.equal(calls.at(-1).i,1);
  by('play').click();
  const count=calls.length;
  hover(320);
  leave();
  assert.equal(calls.length,count);
  player.pause();
  hover(640);
  assert.equal(calls.at(-1).p,route[3]);
  player.setTrack(route);
  leave();
  assert.equal(calls.length,count+1);
});

test('hover uses one frame at most, dropping pending previews on leave, click or track change',()=>{
  const {host,by,player,calls,hover,leave}=fixture();
  let pending=null;
  host.requestAnimationFrame=fn=>{assert.equal(pending,null);pending=fn;return 0};
  host.cancelAnimationFrame=id=>{assert.equal(id,0);pending=null};
  player.setTrack(route);
  hover(0);hover(64);hover(321);
  assert.equal(calls.length,0);
  pending();
  pending=null;
  assert.equal(calls.at(-1).i,2);
  hover(64);leave();
  assert.equal(pending,null);
  assert.equal(calls.at(-1).i,-1);
  hover(640);
  by('slider').onpointerdown({pointerType:'mouse',button:0,clientX:84});
  assert.equal(pending,null);
  assert.equal(calls.at(-1).i,1);
  hover(640);
  player.setTrack([]);
  assert.equal(pending,null);
  assert.equal(calls.length,3);
});

test('daily view exposes all 2400 original points, supports playback and returns to day end',()=>{
  const {player,by,calls,timers,advance,hover,leave}=fixture();
  const day=Array.from({length:2400},(_,i)=>point(i*36,35));
  player.setTrack(day,{day:true});
  assert.equal(calls.length,0);
  assert.equal(by('now').textContent,'К концу');
  assert.equal(by('count').textContent,'2400 точек');
  assert.equal(by('play').disabled,false);
  assert.doesNotMatch(by('line').attrs.d,/NaN|undefined|Infinity/);
  player.seek(2399);
  assert.equal(calls.at(-1).p,day[2399]);
  by('slider').scrub(9996);
  assert.equal(calls.at(-1).p,day[2398]);
  hover(640*800/2399);
  assert.equal(calls.at(-1).p,day[800]);
  leave();
  assert.equal(calls.at(-1).p,day[2398]);
  by('slider').keyboard('Home');
  by('play').click();
  advance(86400000,true);
  assert.equal(calls.at(-1).p,day.at(-1));
  assert.equal(timers.size,0);
  by('now').click();
  assert.deepEqual(calls.at(-1),{p:null,i:-1});
  player.setTrack([],{day:true});
  assert.equal(by('empty').textContent,'Недостаточно точек за день');
  assert.equal(by('stamp').textContent,'Трек за день');
  player.setTrack(route);
  assert.equal(by('now').textContent,'Сейчас');
});

test('switching a sensor retains the selected fix and playback clock, and gaps remain missing',()=>{
  const {by,player,calls,timers}=fixture();
  const data=route.map((p,i)=>({...p,altitude_m:-18,voltage_mv:i===1?undefined:13140,
    satellites:i,course_deg:i===0?359:1,ignition:i===2?false:true}));
  player.setTrack(data);player.seek(1);player.setMetric('power');
  assert.equal(by('velocity').textContent,'— В');assert.equal(by('cursor').dataset.missing,'true');
  assert.equal(by('line').attrs.d.match(/M/g).length,2);
  assert.equal(by('stamp').textContent,'23:59:56');
  player.setMetric('altitude');assert.equal(by('velocity').textContent,'-18 м');
  assert.doesNotMatch(by('line').attrs.d,/NaN|undefined|Infinity/);
  player.setMetric('course');assert.equal(by('line').attrs.d.match(/M/g).length,2);
  player.setMetric('sat');assert.equal(by('velocity').textContent,'1');
  player.setMetric('ignition');assert.match(by('line').attrs.d,/H320V61/);
  assert.equal(calls.length,1);by('play').click();
  by('metric').value='speed';by('metric').onchange();
  assert.equal(by('velocity').textContent,'30 км/ч');assert.equal(timers.size,1);
});

test('interpolated speed is marked at the original fix; other channels and raw zero remain unchanged',()=>{
  const {by,player,calls}=fixture();
  const track=[0,1,2,3,4].map(t=>({...point(t,t===2?0:18),latitude:0,longitude:10+t*5/111195.08,
    course_deg:90,ignition:true,voltage_mv:t===2?null:13000}));
  const raw=structuredClone(track);
  player.setTrack(track);
  player.seek(2);
  assert.equal(by('velocity').textContent,'≈ 18 км/ч');
  assert.match(by('slider').attrs['aria-valuetext'],/оценка/);
  assert.match(by('velocity').title,/Трекер передал 0 км/);
  assert.equal(by('count').textContent,'3 / 5');
  assert.equal(calls.at(-1).p,track[2]);
  assert.equal(calls.at(-1).p.speed_kmh,0);
  player.setMetric('power');
  assert.equal(by('velocity').textContent,'— В');
  assert.equal(by('cursor').dataset.missing,'true');
  assert.equal((by('line').attrs.d.match(/M/g)||[]).length,2);
  player.setMetric('speed');
  assert.equal(by('velocity').textContent,'≈ 18 км/ч');
  assert.equal((by('line').attrs.d.match(/M/g)||[]).length,1);
  player.seek(3);
  assert.equal(by('velocity').textContent,'18 км/ч');
  assert.deepEqual(track,raw);
});

test('selected A–B measures only observed edges and playback pauses at B',()=>{
  const {by,player,calls,advance,timers}=fixture();
  const gapped=[point(0),point(6),{...point(30),gap_before:true},point(60)];
  player.setTrack(gapped,{day:true});
  assert.equal(by('range-form').hidden,false);
  assert.ok(player.setWindow(base+6000,base+60000));
  assert.match(by('range-info').textContent,/км по треку · покрытие 56%/);
  assert.ok(Number(by('range-highlight').attrs.width)>0);
  assert.equal(calls.at(-1).i,1);
  by('play').click();
  advance(1000);
  assert.equal(calls.at(-1).i,3);
  assert.equal(timers.size,0);
  player.clearWindow();
  assert.equal(by('range-highlight').attrs.width,'0');
});
test('an unobserved interval is not a numeric zero',()=>{
  const {by,player}=fixture();
  player.setTrack([point(0),{...point(60),gap_before:true}],{day:true});
  assert.ok(player.setWindow(base+10000,base+20000));
  assert.match(by('range-info').textContent,/нет подтверждённого пробега/);
  assert.ok(by('play').disabled);
});
