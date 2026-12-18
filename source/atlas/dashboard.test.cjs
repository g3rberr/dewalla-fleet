'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
global.window=globalThis;
global.atlasIcons={};
require('./finance.js');require('./controls.js');require('./metrics.js');require('./reports.js');require('./dashboard.js');
require('./fuel.js');require('./journey.js');
global.AtlasFuel={...global.AtlasFuel,wire(){},card(){return '<span>Баланс сейчас</span>'}};
global.AtlasJourney={monthLoadState:AtlasJourney.monthLoadState,html(ctx){return '<div>GPS '+ctx.from+' → '+ctx.to+'</div>'}};
global.document={querySelector(){return null}};
function fixture(){
 const go=[],events={},today='2026-12-18',from='2026-12-01';
 const tx=(id,amount,hour,vehicleId)=>({id,vehicleId,day:today,occurred_at:today+'T'+hour+':00+04:00',amount_azn:amount,liters:amount,station:'АЗС '+id});
 const allTx=[tx('a',35,'12:20','1'),tx('b',15,'19:12','1'),tx('c',5,'19:40','')];
 const car={id:'1',model:'Ford',plate:'Тест',raw:{id:1,days:[{date:today,distance_km:10}]}};
 const root={addEventListener:(k,v)=>{events[k]=v},removeEventListener:k=>{delete events[k]},querySelector:()=>null};
 return {root,events,go,ctx:{view:'overview',today,from,to:today,day:AtlasFinance.day,params:new URLSearchParams(),allTx,tx:allTx,
 carId:'',cars:[car],crew:{drivers:[],shifts:[]},shifts:[],data:{fuel_status:'ok',gps_status:'ready',month_status:'ok',month_synced_at:today+'T21:00:00+04:00',synced_at:today+'T21:00+04:00',refuels:allTx,purchase_window:{from,to:today}},
 hasFuel:true,go:(view,p)=>go.push({view,p}),filter:()=>{},van:()=>''}};
}
test('overview passes the current GPS scope, shows actual window sums and preserves receipt scope on navigation',()=>{
 const {root,events,go,ctx}=fixture();
 const stop=AtlasDash.mount(root,ctx);
 assert.match(root.innerHTML,/55,00 ₼/);
 const receiptB=root.innerHTML.match(/<button data-receipt="b" class="db-order">[\s\S]*?<\/button>/)?.[0];
 assert.match(receiptB,/<b>15,00 ₼<\/b>/);
 for(const amount of ['35,00','15,00','5,00'])assert.match(root.innerHTML,new RegExp(amount+' ₼'));
 assert.match(root.innerHTML,/GPS 2026-12-01 → 2026-12-18/);
 const section={outerHTML:''};
 events.click({target:{closest:()=>({dataset:{dbWindow:'out'},closest:()=>section})}});
 assert.match(section.outerHTML,/data-receipt="b"/);
 assert.doesNotMatch(section.outerHTML,/data-receipt="a"/);
 assert.match(section.outerHTML,/aria-pressed="true"/);
 events.click({target:{closest:()=>({dataset:{receipt:'b'}})}});
 assert.deepEqual(go,[{view:'fuel',p:{receipt:'b'}}]);
 assert.equal(ctx.from,'2026-12-01');assert.equal(ctx.to,'2026-12-18');
 stop();
});
test('overview does not publish transient unbound purchases while GPS bindings are loading',()=>{
 const {root,ctx}=fixture();ctx.data.binding_status='pending';
 const stop=AtlasDash.mount(root,ctx);
 assert.match(root.innerHTML,/(?:Сверяем|Сопоставляем) покупки и автомобили/);
 assert.doesNotMatch(root.innerHTML,/Покупки без машины <b>/);
 stop();
});

function gpsPanel(ctx,root){
 const stop=AtlasDash.mount(root,ctx);const panel=root.innerHTML.match(/<section class="a-panel db-section db-gf">[\s\S]*?<\/section>/)?.[0];
 stop();assert.ok(panel);return panel;
}
test('overview: 2 of 36 vehicle-days never become a fleet or per-vehicle per-100 KPI',()=>{
 const {ctx,root}=fixture();
 ctx.cars.push({id:'2',plate:'B',raw:{id:2,days:[{date:ctx.to,distance_km:0}]}});
 const panel=gpsPanel(ctx,root);
 assert.match(panel,/2 из 36 машино-дней/);
 assert.equal((panel.match(/<b>Не рассчитано<\/b>/g)||[]).length,3);
 assert.match(panel,/в дни с GPS не вошло: 5,00 ₼/);assert.match(panel,/закупки, не расход двигателя/);
});
test('overview: complete closed fleet-days show a weighted purchase intensity, not the mean of vehicle ratios',()=>{
 const {ctx,root}=fixture();ctx.from=ctx.to;ctx.today='2026-12-19';ctx.data.synced_at='2026-12-19T02:00+04:00';ctx.data.month_status='ok';
 ctx.tx=ctx.allTx=ctx.tx.slice(0,2);ctx.tx[1].vehicleId='2';
 ctx.cars.push({id:'2',plate:'B',raw:{id:2,days:[{date:ctx.to,distance_km:90}]}});
 const panel=gpsPanel(ctx,root);
 assert.match(panel,/2 из 2 машино-дней/);assert.match(panel,/Покупки на 100 GPS-км<\/small><b>50,00 ₼<\/b>/);
 assert.match(panel,/350,00 ₼/);assert.match(panel,/16,67 ₼/);
});
test('vehicle: pending, partial, ambiguous or unclosed sources cannot yield a per-100 KPI',()=>{
 for(const state of ['unassigned','imported','partial','open','pending','skipped','duplicate','zero','midday-fuel-snapshot']){
  const {ctx,root}=fixture();ctx.view='cars';ctx.current=ctx.cars[0];ctx.carId='1';ctx.from=ctx.to;
  ctx.today='2026-12-19';ctx.data.synced_at='2026-12-19T02:00+04:00';ctx.data.month_status='ok';ctx.tx=ctx.tx.slice(0,2);
  if(state!=='unassigned')ctx.allTx=ctx.tx;
  if(state==='imported')ctx.data.fuel_status='imported';
  if(state==='partial')ctx.data.month_status='partial';
  if(state==='open')ctx.today=ctx.to;
  if(state==='midday-fuel-snapshot')ctx.data.synced_at=ctx.to+'T14:00+04:00';
  if(state==='pending')ctx.data.binding_status='pending';
  if(state==='skipped')ctx.data.warnings=['LUKOIL_SKIPPED'];
  if(state==='duplicate')ctx.current.raw.days.push({date:ctx.to,distance_km:22});
  if(state==='zero')ctx.current.raw.days[0].distance_km=0;
  const panel=gpsPanel(ctx,root);assert.match(panel,/Покупки на 100 GPS-км<\/small><b>Не рассчитано/,state);
  if(state==='unassigned')assert.match(panel,/Не все чеки привязаны к машине/);
  if(state==='duplicate')assert.match(panel,/0 из 1 машино-дней/);
  if(state==='zero')assert.match(panel,/пробег равен нулю/);
 }
});
test('fleet coverage includes vehicles without telemetry and counts identical daily reports only once',()=>{
 const {ctx,root}=fixture();ctx.from=ctx.to;ctx.today='2026-12-19';ctx.data.synced_at='2026-12-19T02:00+04:00';ctx.data.month_status='ok';
 ctx.tx=ctx.allTx=ctx.tx.slice(0,1);ctx.cars[0].raw.days.push({...ctx.cars[0].raw.days[0]});
 ctx.cars.push({id:'2',plate:'B',raw:{}});
 const panel=gpsPanel(ctx,root);
 assert.match(panel,/1 из 2 машино-дней/);assert.match(panel,/Не за все дни есть GPS/);assert.doesNotMatch(panel,/20 км/);
});

test('overview never treats an empty partial statement as zero purchases',()=>{
 const {ctx,root}=fixture();
 ctx.tx=ctx.allTx=[];ctx.data.refuels=[];delete ctx.data.purchase_window;
 const stop=AtlasDash.mount(root,ctx);
 assert.match(root.innerHTML,/Отчёт за период может быть неполным/);
 assert.doesNotMatch(root.innerHTML,/<strong>0,00 ₼<\/strong>/);
 stop();
});

test('after-hours dashboard presents exact observed purchases, separate actual shifts, and GPS unknown without a zero',()=>{
 const {ctx,root}=fixture();
 const old=AtlasReports.afterHoursFuel, previous=AtlasJourney.afterHoursSummary;
 const a={amount:15,liters:13.64,count:1,rows:[]}, empty={amount:0,liters:0,count:0,rows:[]};
 const f={vehicleId:'1',in:empty,out:a,unknown:empty,actual:{in:empty,out:empty,unknown:a}};
 AtlasReports.afterHoursFuel=()=>({complete:false,pending:false,vehicles:[f],fleet:f,assumption:{start:'09:00',end:'18:00'}});
 AtlasJourney.afterHoursSummary=()=>({rows:[{id:'1',km:null,reason:'Нет данных для интервала'}]});
 try {
  const stop=AtlasDash.mount(root,ctx);
  const card=afterCard(root.innerHTML);
  assert.match(card,/Движение и покупки вне графика/);
  assert.match(card,/Сценарий 09:00–18:00/);
  assert.match(afterKey(card,'out'),/15,00 ₼/);
  assert.match(card,/Нет данных для интервала/);
  assert.doesNotMatch(card,/<[^>]+class="[^"]*\bdb-after-vehbar\b/);
  assert.match(card,/По фактическим сменам отдельно/);
  assert.match(card,/доли от суммы полученных чеков, а не от расхода двигателя/);
  stop();
 } finally {
  if(old)AtlasReports.afterHoursFuel=old;else delete AtlasReports.afterHoursFuel;
  if(previous)AtlasJourney.afterHoursSummary=previous;else delete AtlasJourney.afterHoursSummary;
 }
});

/* Exercise the dashboard's presentation and wiring, independently of the GPS and
 * ledger classifiers (which have their own dated-rule/coverage fixture suites).
 * The same receipts are classified by two axes; adding the second axis is wrong. */
function afterCard(html){
 const begin=html.indexOf('<section class="a-panel db-section db-after"');
 assert.notEqual(begin,-1,'owner after-hours panel is mounted');
 const tail=html.slice(begin);let depth=0;
 for(const match of tail.matchAll(/<\/?section\b[^>]*>/g)){
  depth+=match[0].startsWith('</')?-1:1;
  if(!depth)return tail.slice(0,match.index+match[0].length);
 }
 assert.fail('unclosed after-hours panel');
}
function afterKey(card,bucket){
 const button=[...card.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map(m=>m[0]).find(b=>b.includes('data-after-car="*"')&&b.includes('data-after-bucket="'+bucket+'"'));
 assert.ok(button,'keyboard-usable fleet button: '+bucket);
 return button;
}
function textOf(html){return html.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim()}
function ringCenter(card){
 const inner=card.match(/class="[^"]*\bdb-after-ringcenter\b[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1];
 assert.ok(inner,'accessible text equivalent of the donut total');
 return textOf(inner);
}
function ringSegments(card){
 return [...card.matchAll(/<path\b[^>]*>/g)].map(m=>m[0]).filter(el=>/\bdb-after-ring-segment\b/.test(el)).map(el=>el.match(/data-kind="([^"]+)"/)?.[1]).sort();
}
function mockAfter(opts,fn){
 const {ctx,root,events,go}=fixture(), names=['in','out','unknown'];
 root.querySelectorAll=()=>[];
 const rows=ctx.tx, group=rs=>({rows:rs,amount:rs.reduce((n,r)=>n+r.amount_azn,0),liters:rs.reduce((n,r)=>n+r.liters,0),count:rs.length,provisionalCount:0});
 const buckets=opts.buckets??[[rows[0]],[rows[1]],[rows[2]]];
 const schedule=Object.fromEntries(names.map((key,i)=>[key,group(buckets[i])]));
 const actual={in:group([]),out:group([]),unknown:group(buckets.flat())};
 const scope={...schedule,actual,total:group(buckets.flat()),vehicleId:'1'};
 const priorFuel=AtlasReports.afterHoursFuel, priorGps=AtlasJourney.afterHoursSummary;
 ctx.cars=(opts.gps||[{id:'1'}]).map((g)=>({id:g.id,plate:'Тест '+g.id,model:'Модель '+g.id,raw:{days:[{date:ctx.to,distance_km:10}]}}));
 const gps=(opts.gps||[{id:'1',km:null,reason:'Нет интервалов GPS'}]).map(g=>({...g,gpsDays:1,periodDays:18,observedTrips:1}));
 if(opts.car){ctx.carId=ctx.cars[0].id;ctx.current=ctx.cars[0]}
 if(opts.view)ctx.view=opts.view;
 if(opts.data)Object.assign(ctx.data,opts.data);
 if(opts.hasFuel!==undefined)ctx.hasFuel=opts.hasFuel;
 if(opts.car&&opts.unassigned){ctx.tx=[];ctx.allTx=ctx.allTx.map(t=>({...t,vehicleId:''}))}
 if(opts.single)ctx.from=ctx.to;
 AtlasReports.afterHoursFuel=()=>({complete:opts.complete??false,pending:opts.pending??false,unassignedInPeriod:!!opts.unassigned,vehicles:[scope],fleet:scope,assumption:{start:'09:00',end:'18:00'}});
 AtlasJourney.afterHoursSummary=()=>({rows:gps});
 const stop=AtlasDash.mount(root,ctx);
 try {return fn(afterCard(root.innerHTML),{root,ctx,events,go})}
 finally {
  stop();AtlasReports.afterHoursFuel=priorFuel;
  if(priorGps)AtlasJourney.afterHoursSummary=priorGps;else delete AtlasJourney.afterHoursSummary;
 }
}
test('each partial slice has its own bisector and an unmoving continuous hit path, never an offset of the whole chart',()=>{
 mockAfter({},card=>{
  const slices=[...card.matchAll(/<g class="db-after-ring-slice"[^>]*data-kind="([^"]+)"[^>]*--af-lift-x:([-\d.]+)px;--af-lift-y:([-\d.]+)px[^>]*><path class="db-after-ring-hit" d="([^"]+)"\/><path class="db-after-ring-segment[^"]*"[^>]*d="(M[^"]+)"\/>/g)];
  assert.equal(slices.length,3);
  const money=[35,15,5];let start=0;
  for(const [i,m] of slices.entries()){
   const a=(start+money[i]/2)/55*2*Math.PI-Math.PI/2;start+=money[i];
   assert.ok(Math.abs(Number(m[2])-7.2*Math.cos(a))<.0001&&Math.abs(Number(m[3])-7.2*Math.sin(a))<.0001);
   assert.notEqual(m[4],m[5],'stable hit extends across visual separator');
  }
 });
 const tx=fixture().ctx.tx[0];
 mockAfter({buckets:[[tx],[],[]]},card=>{
  assert.match(card,/--af-lift-x:-?0\.0000px;--af-lift-y:-?0\.0000px/);
  assert.match(card,/A53 53 0 1 1 [\d. ]+ A53 53 0 1 1 [\d. ]+ Z/);
 });
});
test('business donut counts each received receipt once, not again under actual shifts; shares, amounts and unknown have textual drilldowns',()=>{
 mockAfter({},card=>{
  assert.deepEqual(ringSegments(card),['in','out','unknown']);
  const center=ringCenter(card);
  assert.match(center,/55,00 ₼/);assert.doesNotMatch(center,/110,00/);
  for(const [k,value,share] of [['in','35,00','63,6'],['out','15,00','27,3'],['unknown','5,00','9,1']]){
   const key=afterKey(card,k),txt=textOf(key);
   assert.match(key,/\bdb-after-key\b/);assert.match(txt,new RegExp(value+' ₼'));assert.match(txt,new RegExp(share+'\\s*%'));
  }
  assert.match(textOf(afterKey(card,'unknown')),/не распределено|не определено/i);
  assert.match(card,/фактическ[а-яё]* смен/i);
 });
});
test('empty confirmed purchases differ from missing purchases; neither state erases a known GPS distance',()=>{
 const gps=[{id:'1',km:18,reason:'Тестовые поездки'}];
 for(const complete of [true,false]){
  mockAfter({gps,complete,buckets:[[],[],[]]},card=>{
   assert.deepEqual(ringSegments(card),[]);
   if(complete)assert.match(ringCenter(card),/0,00 ₼/);
   else assert.doesNotMatch(ringCenter(card),/0,00 ₼/);
   const preview=afterKey(card,'out');
   assert.match(preview,complete?/data-preview-amount="0,00 ₼"/:/data-preview-amount="—"/);
   assert.match(preview,/data-preview-share="—"/);
   if(!complete)assert.match(preview,/не доказанный ноль/);
   assert.match(textOf(card),/18(?:,0)? км/);
   assert.match(card,/\bdb-after-vehbar\b/);
   assert.doesNotMatch(card,/NaN|Infinity/);
  });
 }
});
test('known GPS distances rank descending, unknown coverage never draws a distance bar; GPS button preserves the existing drilldown',()=>{
 const gps=[{id:'1',km:null,reason:'Тест: нет интервалов'},{id:'2',km:8},{id:'3',km:32}];
 mockAfter({gps},(card,{events,go,ctx})=>{
  const order=[...card.matchAll(/<button\b[^>]*data-after-gps="([^"]+)"/g)].map(m=>m[1]);
  assert.deepEqual(order,['3','2','1']);
  assert.equal([...card.matchAll(/class="[^"]*\bdb-after-vehbar\b[^"]*"/g)].length,2);
  assert.match(card,/Тест: нет интервалов/);
  events.click({target:{closest:()=>({dataset:{afterGps:'3'}})}});
  assert.deepEqual(go,[{view:'cars',p:{car:'3',afterGps:'1'}}]);
  assert.equal(ctx.from,'2026-12-01');assert.equal(ctx.to,'2026-12-18');
 });
});
test('after-hours legend filters exactly one bucket and keeps selected period to the receipt; a change of period clears old details',()=>{
 mockAfter({},(card,{root,events,go,ctx})=>{
  assert.match(afterKey(card,'out'),/aria-pressed="false"/);
  const section={outerHTML:''};
  events.click({target:{closest:()=>({dataset:{afterBucket:'out',afterCar:'*'},closest:()=>section})}});
  assert.match(afterKey(section.outerHTML,'out'),/aria-pressed="true"/);
  assert.match(section.outerHTML,/data-receipt="b"/);
  assert.doesNotMatch(section.outerHTML,/data-receipt="[ac]"/);
  events.click({target:{closest:()=>({dataset:{receipt:'b'}})}});
  assert.deepEqual(go,[{view:'fuel',p:{receipt:'b'}}]);assert.equal(ctx.from,'2026-12-01');assert.equal(ctx.to,'2026-12-18');
  ctx.from='2026-12-02';const unmount=AtlasDash.mount(root,ctx);
  const next=afterCard(root.innerHTML);
  assert.match(afterKey(next,'out'),/aria-pressed="false"/);assert.doesNotMatch(next,/data-receipt="b"/);unmount();
 });
});
test('pending reconciliation never paints provisional classifications even if receipt rows already arrived',()=>{
 mockAfter({pending:true,gps:[{id:'1',km:6.75}]},card=>{
  assert.deepEqual(ringSegments(card),[]);
  assert.match(ringCenter(card),/₼.*сверяем привязку/s);
  assert.match(card,/роль|Сопоставляем|Сверяем/);
  for(const k of ['in','out','unknown'])assert.doesNotMatch(textOf(afterKey(card,k)),/₼|[\d][\d,]*%/);
  assert.equal((card.match(/class="db-after-vehbar"/g)||[]).length,1);
 });
});
test('rounding reconciles the three one-third labels to 100% without changing the underlying cents',()=>{
 const tx=fixture().ctx.tx.map(t=>({...t,amount_azn:.01}));
 mockAfter({buckets:tx.map(t=>[t])},card=>{
  const shares=['in','out','unknown'].map(k=>{
   const t=textOf(afterKey(card,k));assert.match(t,/0,01 ₼/);
   const part=t.match(/(\d+)(?:,(\d))?\s*%/);assert.ok(part,'each positive amount has a percentage');
   return Number(part[1])*10+Number(part[2]||0);
  });
  assert.equal(shares.reduce((n,x)=>n+x,0),1000);
  assert.match(ringCenter(card),/0,03 ₼/);
 });
});
test('GPS strips use a single relative scale even when the entire fleet moved less than a kilometre',()=>{
 const gps=[{id:'1',km:.4},{id:'2',km:.1},{id:'3',km:null,reason:'Нет точек'}];
 mockAfter({gps},card=>{
  const widths=[...card.matchAll(/--observed-width:\s*([\d.]+)%/g)].map(m=>Number(m[1]));
  assert.deepEqual(widths,[100,25]);
 });
});

// The same delegated listeners run on the persistent dashboard root after a receipt pin re-renders the section.
function previewHarness(){
 const listeners=new Map(),tag=n=>({textContent:n}),field=['По графику','35,00 ₼','1 чек'].map(tag);
 const info={...tag('Подсказка'),dataset:{defaultText:'Подсказка'},attrs:{},setAttribute(k,v){this.attrs[k]=v},removeAttribute(k){delete this.attrs[k]}};
 const section={dataset:{},contains(el){return keys.includes(el)||arcs.includes(el)},
   querySelector(sel){return sel==='.db-after-preview-copy'?info:field[['small','b','span'].indexOf(sel.split(' ').pop())]},
   querySelectorAll(sel){return sel==='.db-after-key'?keys:[...keys,...arcs]}};
 function el(kind,legend,data={}){
  const cls=new Set([legend?'db-after-key':'db-after-ring-segment']);
  return {dataset:{kind,...data},classList:{contains:s=>cls.has(s),toggle(s,v){if(v)cls.add(s);else cls.delete(s)}},
   closest(sel){return sel==='.db-after'?section:/db-after-ring-segment|db-after-key/.test(sel)?this:null}};
 }
 const keys=[el('in',true,{previewLabel:'По графику',previewAmount:'35,00 ₼',previewShare:'70%',previewNote:'1 чек'}),el('out',true,{previewLabel:'Вне графика',previewAmount:'15,00 ₼',previewShare:'30%',previewNote:'10 л · 1 чек · 30% от полученной суммы'}),el('unknown',true,{previewLabel:'Без привязки',previewAmount:'—',previewShare:'—',previewNote:'Нет подтверждённых данных по этой категории.'})];
 const arcs=[el('in',false),el('out',false)];
 const fire=(type,target,props={})=>listeners.get(type)?.({target,relatedTarget:null,...props});
 const stop=AtlasDash.bindAfterPreview({addEventListener:(k,fn)=>listeners.set(k,fn),removeEventListener:(k,fn)=>{if(listeners.get(k)===fn)listeners.delete(k)}});
 return {keys,arcs,section,info,listeners,fire,stop,center:()=>field.map(x=>x.textContent)};
}
test('hovering an arc previews its numeric legend immediately, without clicking, then restores the pinned summary',()=>{
 const h=previewHarness(),pin=h.center();
 h.fire('pointerover',h.arcs[1],{pointerType:'mouse'});
 assert.deepEqual(h.center(),['Вне графика','15,00 ₼','30%']);
 assert.equal(h.info.textContent,'10 л · 1 чек · 30% от полученной суммы');
 assert.ok(h.keys[1].classList.contains('is-preview'));assert.ok(h.arcs[1].classList.contains('is-preview'));
 assert.ok(!h.listeners.has('click'));assert.equal(h.keys[0].dataset.kind,'in');
 h.fire('pointerout',h.arcs[1],{pointerType:'mouse'});assert.deepEqual(h.center(),pin);
 assert.ok(!h.arcs[1].classList.contains('is-preview'));assert.equal(h.info.textContent,'Подсказка');
 h.stop();assert.equal(h.listeners.size,0);
});
test('focus previews unknown as missing, mouse departure falls back to focus, Escape restores pinned summary',()=>{
 const h=previewHarness(),pin=h.center();
 h.fire('focusin',h.keys[2]);assert.deepEqual(h.center(),['Без привязки','—','—']);
 assert.match(h.info.textContent,/Нет подтверждённых/);assert.equal(h.info.attrs['aria-live'],'polite');
 h.fire('pointerover',h.arcs[1],{pointerType:'mouse'});assert.equal(h.center()[1],'15,00 ₼');
 h.fire('pointerout',h.arcs[1],{pointerType:'mouse'});assert.equal(h.center()[1],'—');
 h.fire('keydown',h.keys[2],{key:'Escape'});assert.deepEqual(h.center(),pin);
 h.fire('focusin',h.keys[0]);h.fire('focusout',h.keys[0]);assert.deepEqual(h.center(),pin);h.stop();
});
test('touch pointer entry and exit do not create or clear a synthetic mouse preview',()=>{
 const h=previewHarness(),pin=h.center();h.fire('pointerover',h.arcs[1],{pointerType:'touch'});
 assert.deepEqual(h.center(),pin);h.fire('pointerout',h.arcs[1],{pointerType:'touch'});
 assert.deepEqual(h.center(),pin);h.stop();
});

test('owner out sector and per-vehicle shortcut route directly to the map without broadening dates, fleet or vehicle scope',()=>{
 mockAfter({},(_, {ctx,events,go,root})=>{
  ctx.crew.role='owner';ctx.params=new URLSearchParams('period=month');ctx.view='overview';
  const unmount=AtlasDash.mount(root,ctx);
  try {
   assert.match(afterKey(afterCard(root.innerHTML),'out'),/Покупки вне графика на карте/);
   assert.doesNotMatch(afterKey(afterCard(root.innerHTML),'out'),/aria-pressed=/);
   function tap(bucket,car){events.click({target:{closest:()=>({dataset:{afterBucket:bucket,afterCar:car},closest:()=>({outerHTML:''})})}})}
   tap('out','*');tap('out','1');
   assert.deepEqual(go,[{view:'map',p:{origin:'off-hours-fuel'}},{view:'map',p:{origin:'off-hours-fuel',car:'1'}}]);
   ctx.carId='1';ctx.current=ctx.cars[0];tap('out','*');tap('out','2');tap('out','not-in-registry');
   assert.equal(go.length,3);assert.deepEqual(go[2],{view:'map',p:{origin:'off-hours-fuel'}});
   assert.deepEqual([ctx.carId,ctx.from,ctx.to,ctx.params.get('period')],['1','2026-12-01','2026-12-18','month']);
   tap('in','*');assert.equal(ctx.dbAfter.bucket,'in');assert.equal(go.length,3);
   ctx.data.binding_status='pending';tap('out','*');assert.equal(go.length,3);
  }finally{unmount()}
 });
});
test('car summary shows last measured trip separately from the receipt action, with both dates across Baku midnight',()=>{
 const ep={from:'2026-12-16T19:55:00Z',to:'2026-12-16T20:15:00Z'};
 mockAfter({gps:[{id:'1',km:5,episodes:[ep]}]},card=>{
   assert.match(card,/Последняя поездка/);assert.match(card,/16 дек[^<]*23:55/);
   assert.match(card,/17 дек[^<]*00:15/);assert.match(card,/Чеки вне графика/);
   assert.doesNotMatch(card,/class="db-after-sitegrid"/);
 });
 mockAfter({gps:[{id:'1',km:null}]},card=>assert.doesNotMatch(card,/Последняя поездка/));
});

test('collapsed mileage breakdown keeps other measured kilometres separate from excluded observations',()=>{
 mockAfter({gps:[{id:'1',km:25,beforeKm:10,afterKm:11,otherOutsideKm:4,unclassifiedTrips:2}]},card=>{
  assert.match(card,/Прочие интервалы вне графика<\/dt><dd>4(?:,0)? км/);
  assert.match(card,/Не вошли в пробег: 2 эпиз/);
 });
});

test('unbound fleet purchases are not a zero or spend of the chosen vehicle; day chart has a month shortcut preserving car',()=>{
 mockAfter({car:true,complete:true,unassigned:true,single:true,buckets:[[],[],[]]},(card,{root,ctx,events,go})=>{
  assert.match(ringCenter(card),/Нет привязанных чеков/);
  assert.doesNotMatch(ringCenter(card),/0,00 ₼|55,00 ₼|0 чеков/);
  for(const key of ['in','out','unknown'])assert.match(afterKey(card,key),/data-preview-amount="—"/);
  const hero=root.innerHTML.match(/<section class="a-panel db-main"[\s\S]*?<\/section>/)?.[0]||'';
  assert.match(hero,/Нет привязанных чеков/);assert.doesNotMatch(hero,/db-amount"><strong>0,00/);
  assert.match(hero,/data-db="show-fleet">Показать весь парк/);
  assert.match(card,/data-db="show-fleet">Показать весь парк/);
  events.click({target:{closest:()=>({dataset:{db:'show-fleet'}})}});
  // Clicking either copy drives the same handler; only the vehicle resets.
  assert.deepEqual(go,[{view:'overview',p:{car:''}}]);
  assert.deepEqual([ctx.carId,ctx.from,ctx.to],['1','2026-12-18','2026-12-18']);
  assert.match(card,/Один день: 18 декабря/);assert.match(card,/data-quick-period="month"/);
  let filter;ctx.filter=p=>filter=p;events.click({target:{closest:()=>({dataset:{quickPeriod:'month'}})}});
  assert.deepEqual(filter,{from:'2026-12-01',to:ctx.today,period:'month'});assert.equal(ctx.carId,'1');
 });
});
test('unavailable and pending LUKOIL are not a true zero; GPS loader does not prematurely report no movement',()=>{
 for(const [data,label] of [[{fuel_status:'loading',month_status:'loading'},/Загружаем выписку/],[{fuel_error:'SOURCE',month_status:'loading'},/Нет связи с LUKOIL/]]){
  mockAfter({data,hasFuel:false,buckets:[[],[],[]]},card=>{
   assert.match(ringCenter(card),label);assert.doesNotMatch(ringCenter(card),/0,00 ₼/);
   assert.match(card,/Загружаем поездки GPS за выбранные даты/);
   assert.match(card,/Загружаем интервалы для этой машины/);
   assert.doesNotMatch(card,/Нет интервалов GPS/);
   assert.doesNotMatch(card,/Нет подтверждённого пробега вне графика/);
  });
 }
});

test('unbound purchases never display as zero at closed vehicle-day or per-car fleet card scope; real zeros survive',()=>{
 for(const unbound of [true,false]){
  const {ctx,root}=fixture();
  ctx.view='overview';ctx.today='2026-12-19';ctx.from=ctx.to;
  ctx.data.synced_at='2026-12-19T10:00+04:00';ctx.data.month_status='ok';
  const [t]=ctx.allTx;
  ctx.tx=ctx.allTx=unbound?[{...t,vehicleId:''}]:[];
  const section=gpsPanel(ctx,root);
  const purchaseMatch=unbound?/Покупки в дни с GPS<\/small><b>—<\/b>/g:/Покупки в дни с GPS<\/small><b>0,0 л<\/b>/g;
  assert.equal((section.match(purchaseMatch)||[]).length,2);
  assert.match(root.innerHTML,unbound?/db-csum"><b>—<\/b><small>Нет привязанных чеков/:/db-csum"><b>0,00 ₼/);
  const car=ctx.cars[0];ctx.current=car;ctx.carId=car.id;ctx.view='cars';ctx.tx=[];
  const unmount=AtlasDash.mount(root,ctx);
  assert.match(root.innerHTML,unbound?/Покупки<b>—<\/b>/:/Покупки<b>0,00 ₼<\/b>/);
  unmount();
 }
});
test('fleet recovery from a vehicle card goes to financial overview with the same selected month',()=>{
 mockAfter({car:true,unassigned:true,complete:true,view:'cars',buckets:[[],[],[]]},(card,{ctx,go,events})=>{
  assert.match(card,/data-db="show-fleet">Показать весь парк/);
  events.click({target:{closest:()=>({dataset:{db:'show-fleet'}})}});
  assert.deepEqual(go,[{view:'overview',p:{car:''}}]);
  assert.deepEqual([ctx.from,ctx.to],['2026-12-01','2026-12-18']);
 });
});

test('first dashboard paint without a monthly snapshot displays loading before showing absence',()=>{
 for(const month_status of [undefined,null,'pending','requesting','ok']){
  mockAfter({car:true,data:{month_status,month_synced_at:undefined},gps:[{id:'1',km:null,reason:'GPS не вернул поездок'}]},card=>{
   assert.match(card,/Загружаем поездки GPS за выбранные даты/);
   assert.match(card,/Загружаем интервалы для этой машины/);
   assert.doesNotMatch(card,/GPS не вернул поездок|Нет подтверждённого пробега вне графика/);
  });
 }
 mockAfter({car:true,data:{month_status:'stale',month_synced_at:undefined},gps:[{id:'1',km:null,reason:'GPS не вернул поездок'}]},card=>{
  assert.match(card,/Источник GPS не подтвердил список поездок/);
  assert.match(card,/Источник не подтвердил поездки этой машины/);
  assert.doesNotMatch(card,/Загружаем|GPS не вернул поездок/);
 });
});
