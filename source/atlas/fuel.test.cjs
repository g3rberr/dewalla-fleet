'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
require('./finance.js');
require('./fuel.js');
const {AtlasFinance:fin,AtlasFuel:fuel}=globalThis;

test('day, week, month snapshots keep liters, money, null, zero and overspend distinct',()=>{
  const at='2026-04-15T13:00:00Z';
  const empty=fuel.quota({unit:'AZN',period:'weekLimit',limit_value:100},at);
  assert.equal(empty.percent,null);
  assert.equal(empty.remaining,null);
  assert.equal(empty.unit,'₼');
  const zero=fuel.quota({unit:'л',period:'dayLimit',limit_value:120,spent:0,remaining:120},at);
  assert.equal(zero.percent,0);
  assert.equal(zero.unit,'л');
  const over=fuel.quota({unit:'AZN',period:'weekLimit',limit_value:100,spent:135,remaining:-35},at);
  assert.equal(over.percent,135);
  assert.equal(over.remaining,-35);
  assert.equal(over.until,null);
  assert.equal(fuel.quota({unit:'л',spent:20,limit_value:0},at).percent,null);
});

test('exhaustion estimate uses Baku wall time, a consistent monthly amount and at least three days',()=>{
  const q={period:'monthLimit',unit:'AZN',limit_value:250,spent:100,remaining:150};
  const at='2026-06-10T20:00:00.000Z';
  assert.equal(fuel.quota(q,at).pace,10);
  assert.equal(fuel.quota(q,at).until,'2026-06-26');
  assert.equal(fuel.quota(q,'2026-06-03T19:59:59Z').pace,null);
  for(const delta of [{remaining:null},{remaining:110},{unit:null},{period:'dayLimit'}]){
    assert.equal(fuel.quota({...q,...delta},at).pace,null);
  }
  assert.equal(fuel.quota({...q,remaining:220,spent:30},at).until,null);
});

test('same last four digits never select an ambiguous card',()=>{
  const index=fuel.indexCards([{suffix:'1111',card_id:'21'},{suffix:'1111',card_id:'23'},{suffix:'8851'}]);
  assert.equal(fuel.identify(index,{card_id:'21',card_suffix:'1111'}),0);
  assert.equal(fuel.identify(index,{card_suffix:'1111'}),-1);
  assert.equal(fuel.identify(index,{card_suffix:'8851'}),2);
  assert.equal(fuel.identify(index,{card_id:'404',card_suffix:'8851'}),-1);
  assert.equal(fuel.identify(index,{}),-1);
});

test('manual bindings are date- and owner-specific, reject ambiguous links and never override a provider association',()=>{
  const mapping={card:'55',vehicle:'demo',plate:'77-XX-001',from:'2026-06-05',to:'2026-06-07'};
  const storage=new Map([['dewalla.links.v1.owner',JSON.stringify([mapping])],['dewalla.links.v1.collision',JSON.stringify([mapping,mapping])]]);
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:key=>storage.get(key)}});
  const cars=[{id:'demo',plate:'77 XX 001'}];
  const sale={card_id:'55',occurred_at:'2026-06-04T20:00:00Z'};
  assert.equal(fuel.resolveBinding(sale,cars,'owner'),'demo');
  assert.equal(fuel.resolveBinding(sale,cars,'other'),'');
  assert.equal(fuel.resolveBinding(sale,cars,'collision'),'');
  assert.equal(fuel.resolveBinding(sale,[{id:'demo',plate:'77-XX-005'}],'owner'),'');
  for(const delta of [{vehicle_id:2},{vehicle_plate:'77-XX-002'},{card_id:null,card_suffix:'0055'},{occurred_at:'2026-06-07T20:00:00Z'}]){
    assert.equal(fuel.resolveBinding({...sale,...delta},cars,'owner'),'');
  }
  delete globalThis.localStorage;
});

test('shift interval includes start, excludes end and accepts only unique matches',()=>{
  const shift={vehicleId:'1',start:{at:'2026-06-14T23:30:00+04:00'},end:{at:'2026-06-15T08:30:00+04:00'}};
  const sale={vehicleId:'1',occurred_at:shift.start.at};
  assert.equal(fuel.linkedShift(sale,[shift]),shift);
  assert.equal(fuel.linkedShift({...sale,occurred_at:shift.end.at},[shift]),null);
  assert.equal(fuel.linkedShift({...sale,vehicleId:'2'},[shift]),null);
  assert.equal(fuel.linkedShift(sale,[shift,shift]),null);
});

test('card never silently replaces a missing balance with zero or prints a raw card number',()=>{
  const ctx={...fin,tx:[{amount_azn:21.50,liters:15}],data:{refuels:[],cards:[{suffix:'1234567890123456'}]}};
  assert.match(fuel.card(ctx),/Покупки за период<\/span><b>21,50 ₼/);
  assert.match(fuel.card(ctx),/Баланс компании<\/span><b>—/);
  assert.doesNotMatch(fuel.card(ctx),/1234567890123456/);
  ctx.data.account_balance_azn=0;
  assert.match(fuel.card(ctx),/Баланс компании<\/span><b>0,00 ₼/);
});

function node(){
  const children=new Map(), listeners={};
  return {
    children,innerHTML:'',attrs:{},open:false,contains:()=>true,
    setAttribute(k,v){this.attrs[k]=v},getAttribute(k){return this.attrs[k]},
    querySelector(k){if(!children.has(k))children.set(k,node());return children.get(k)},
    querySelectorAll(){return []},
    addEventListener(k,f){(listeners[k]??=new Set()).add(f)},
    removeEventListener(k,f){listeners[k]?.delete(f)},
    emit(k,e){for(const callback of (listeners[k]||[]))callback(e)},
    showModal(){this.open=true},close(){this.open=false}
  };
}
test('the LUKOIL account card has no circular flip ornament on either face and remains a single native button',()=>{
  const html=fuel.card({...fin,tx:[],data:{refuels:[],cards:[],account_balance_azn:154.95}});
  assert.doesNotMatch(html,/class="fu-turn"|M3 10a9 9 0 0 1 15-5/);
  assert.equal((html.match(/<button\b/g)||[]).length,1);
  assert.match(html,/<button type="button" class="fu-card"[^>]*data-fu-flip/);
  for(const value of ['fu-front','fu-reverse','154,95 ₼','Покупки за период','Карт в отчёте']){
    assert.ok(html.includes(value),value);
  }
});
test('the physical card toggles front/back access and detaches cleanly',()=>{
  const root=node(),button=node(),stop=fuel.wire(root,{});
  const event={target:{closest:()=>button}};
  root.emit('click',event);
  assert.equal(button.attrs['aria-pressed'],'true');
  assert.equal(button.querySelector('.fu-front').attrs['aria-hidden'],'true');
  root.emit('click',event);
  assert.equal(button.attrs['aria-pressed'],'false');
  stop();
  root.emit('click',event);
  assert.equal(button.attrs['aria-pressed'],'false');
});

test('ledger mount, receipt deep link, escaped station name, GPS route and search',()=>{
  const root=node(),actions=[];
  const sale={id:'123',vehicle_id:'110',liters:12,amount_azn:15,station:'<img hidden>',fuel_type:'Diesel',
    card_id:'95',card_suffix:'1234',occurred_at:'2026-06-10T20:00:00.000Z'};
  const data={refuels:[sale],vehicles:[{id:'110',plate_number:'77-XX-001'}],
    synced_at:sale.occurred_at,cards:[{suffix:'1234',card_id:'95',limits:[{
      period:'monthLimit',unit:'AZN',limit_value:250,spent:100,remaining:150
    }]}]};
  const ctx=fin.recompute({...fin,from:'2026-06-10',to:'2026-06-11',today:'2026-06-11',carId:'',
    data,crew:{drivers:[],shifts:[]},params:new URLSearchParams('receipt=123'),
    go:(view,p)=>actions.push({view,p}),icon:()=>''});
  const stop=fuel.mount(root,ctx);
  const modal=root.querySelector('.fu-modal'),list=root.querySelector('.fu-results');
  assert.equal(modal.open,true);
  assert.match(root.querySelector('.fu-box').innerHTML,/150,00 ₼/);
  assert.match(list.innerHTML,/&lt;img hidden&gt;/);
  assert.doesNotMatch(modal.innerHTML,/<img hidden>/);
  root.emit('click',{target:{closest:selector=>selector.includes('receipt')?{dataset:{fu:'map'}}:null}});
  assert.equal(actions[0].view,'map');
  assert.deepEqual(actions[0].p,{origin:'receipt-evidence',receipt:'123'});
  assert.match(modal.innerHTML,/00:00 · Баку/);
  assert.match(modal.innerHTML,/АЗС и сверка GPS/);
  const search=root.querySelector('[data-fu-search]');
  search.emit('input',{target:{matches:q=>q==='[data-fu-search]',value:'no match'}});
  assert.match(list.innerHTML,/Полнота периода не подтверждена/);
  stop();assert.equal(modal.open,false);
});
test('offline screen links directly to the real source panel without fake purchases',()=>{
  const root=node();
  const stop=fuel.mount(root,{...fin,data:{fuel_status:'error',fuel_error:'LUKOIL_NETWORK'},icon:()=>''});
  assert.match(root.innerHTML,/data-ui="connect"/);
  assert.match(root.innerHTML,/Данные о покупках недоступны/);
  assert.doesNotMatch(root.innerHTML,/0,00 ₼/);
  stop();
});
test('filter on the last 30 minutes is based on actual shift end rather than a fixed hour',()=>{
  const root=node(),sales=[4,41,58].map((minute,i)=>({id:String(i),vehicle_id:'110',liters:5,amount_azn:6,
    station:'АЗС-'+i,occurred_at:'2026-06-11T08:'+String(minute).padStart(2,'0')+':00Z'}));
  const crew={userId:'owner-b',drivers:[],shifts:[{id:'one',vehicleId:'110',start:{at:'2026-06-11T04:30:00Z'},end:{at:'2026-06-11T08:45:00Z'}}]};
  const data={refuels:sales,vehicles:[{id:'110',plate_number:'77-XX-001'}]};
  const ctx=fin.recompute({...fin,from:'2026-06-11',to:'2026-06-11',today:'2026-06-11',carId:'',data,crew,params:new URLSearchParams(),icon:()=>''});
  const stop=fuel.mount(root,ctx);
  const list=root.querySelector('.fu-results');
  root.emit('change',{target:{matches:q=>q==='[data-fu-mode]',value:'late'}});
  assert.doesNotMatch(list.innerHTML,/АЗС-0|АЗС-2/);
  assert.match(list.innerHTML,/АЗС-1/);
  assert.match(list.innerHTML,/<strong data-fu-amount>6,00 ₼<\/strong>/);
  root.emit('change',{target:{matches:q=>q==='[data-fu-mode]',value:'out'}});
  assert.match(list.innerHTML,/АЗС-2/);
  assert.doesNotMatch(list.innerHTML,/АЗС-0|АЗС-1/);
  stop();
});


test('schedule stays at 09–18, and does not replace a registered shift',()=>{
  const slot=(h)=>'2026-06-13T'+h+':00+04:00';
  const sale=(h,vehicleId='1')=>({vehicleId,occurred_at:slot(h)});
  const now=Date.parse(slot('20:00'));
  const match=(t,shifts)=>fuel.shiftContext(t,shifts,now);
  assert.equal(fuel.shiftContext(sale('09:00'),[],now+86400000).status,'unknown');
  assert.equal(fuel.workHours.label,'09:00–18:00');
  assert.equal(match(sale('09:00'),[]).status,'schedule');
  assert.equal(match(sale('17:59'),[]).status,'schedule');
  assert.equal(match(sale('18:00'),[]).status,'outside');
  const morning={id:'actual',vehicleId:'1',start:{at:slot('08:30')},end:{at:slot('12:00')}};
  const early=match(sale('08:59'),[morning]);
  assert.equal(early.status,'registered');assert.equal(early.inWindow,false);
  const afternoon=match(sale('17:59'),[morning]);
  assert.equal(afternoon.status,'outActual');assert.equal(afternoon.inWindow,true);
  assert.equal(match(sale('09:00'),[morning,morning]).status,'overlap');
  assert.equal(match(sale('09:00',''),[morning]).status,'unassigned');
});

test('report distinguishes a partial import, pending matching, explicit zero and missing balance',()=>{
  const d={refuels:[],synced_at:'2026-12-18T08:00:00+04:00',purchase_window:{from:'2026-11-01',to:'2026-12-18'},fuel_status:'ok'};
  assert.equal(fuel.reportState({...d,purchase_window:null},'2026-12-01','2026-12-18').missing(0),true);
  assert.equal(fuel.reportState(d,'2026-12-01','2026-12-18').missing(0),false);
  assert.equal(fuel.reportState(d,'2026-11-01','2026-12-31').missing(0),true);
  assert.equal(fuel.reportState({...d,fuel_status:'imported'},'2026-12-01','2026-12-18').missing(0),true);
  assert.equal(fuel.reportState({...d,binding_status:'pending'}).bindingPending,true);
  const ctx={...fin,from:'2026-11-01',to:'2026-11-30',tx:[],data:{...d,account_balance_azn:154.95}};
  assert.match(fuel.card(ctx),/Весь парк · Снимок на 18 дек\./);
  assert.match(fuel.card(ctx),/154,95 ₼/);
  assert.match(fuel.card(ctx),/Покупки за период<\/span><b data-fu-period-amount>0,00 ₼/);
});

test('all purchases remain visible until a card is selected, and a vehicle sees relevant quotas without own purchases',()=>{
  const mk=(id,station,vehicle,card,azn)=>({id,station,vehicle_id:vehicle,card_id:card,card_suffix:'00'+card,amount_azn:azn,liters:5,occurred_at:'2026-06-11T10:00:00Z'});
  const data={fuel_status:'ok',synced_at:'2026-06-12T10:00:00Z',purchase_window:{from:'2026-06-01',to:'2026-06-12'},account_balance_azn:154.95,
    vehicles:[{id:1,plate_number:'A'},{id:2,plate_number:'B'},{id:3,plate_number:'C'}],
    cards:['11','12','13'].map((id,i)=>({suffix:'00'+id,card_id:id,vehicle_plate:['A','B','C'][i],
      limits:[{period:'monthLimit',unit:'AZN',limit_value:100,spent:0,remaining:100}]})),
    refuels:[mk('a','АЗС-Форд','1','11',35),mk('b','АЗС-Спринтер','2','12',15),mk('c','АЗС-БезКарты',null,null,5)]};
  const scope=(carId,params='')=>fin.recompute({...fin,from:'2026-06-11',to:'2026-06-12',today:'2026-06-12',
    carId,data,crew:{userId:'test-cards',drivers:[],shifts:[]},params:new URLSearchParams(params),icon:()=>''});
  let root=node(),stop=fuel.mount(root,scope(''));
  const results=root.querySelector('.fu-results');
  assert.match(results.innerHTML,/55,00 ₼/);assert.match(results.innerHTML,/АЗС-БезКарты/);
  root.emit('click',{target:{closest:s=>s==='[data-fu-pick]'?{dataset:{fuPick:'id:11'}}:null}});
  assert.match(results.innerHTML,/АЗС-Форд/);assert.doesNotMatch(results.innerHTML,/АЗС-Спринтер|АЗС-БезКарты/);
  assert.match(root.innerHTML,/154,95 ₼/);stop();
  root=node();stop=fuel.mount(root,scope('3'));
  assert.match(root.innerHTML,/0013/);assert.doesNotMatch(root.innerHTML,/0011|0012/);
  assert.match(root.querySelector('.fu-box').innerHTML,/Остаток 100,00 ₼/);
  assert.match(root.querySelector('.fu-results').innerHTML,/0,00 ₼/);stop();
  root=node();stop=fuel.mount(root,scope('1','card=12'));
  assert.match(root.innerHTML,/Карта из ссылки не определилась/);
  assert.match(root.querySelector('.fu-results').innerHTML,/АЗС-Форд/);
  assert.doesNotMatch(root.querySelector('.fu-results').innerHTML,/АЗС-Спринтер/);stop();
});

test('unassigned focus does not display an interim unmatched amount during GPS binding',()=>{
  const at='2026-06-11T08:00:00Z';
  const data={synced_at:at,fuel_status:'ok',binding_status:'pending',refuels:[{id:'1',occurred_at:at,liters:5,amount_azn:6}]};
  const ctx=fin.recompute({...fin,from:'2026-06-11',to:'2026-06-11',today:'2026-06-11',
    carId:'',data,crew:{userId:'pending',drivers:[],shifts:[]},params:new URLSearchParams('unassigned=1'),icon:()=>''});
  let root=node(),stop=fuel.mount(root,ctx);
  assert.match(root.innerHTML,/Сопоставляем покупки с машинами/);
  assert.match(root.querySelector('.fu-results').innerHTML,/Связи с машинами ещё уточняются/);
  assert.doesNotMatch(root.querySelector('.fu-results').innerHTML,/6,00 ₼/);stop();
  data.binding_status='partial';root=node();stop=fuel.mount(root,ctx);
  assert.match(root.querySelector('.fu-results').innerHTML,/6,00 ₼/);stop();
});

test('workWindow links filter by Baku schedule time, not attendance; receipt names both and no consumption',()=>{
 const id='11',one=(sid,t)=>({id:sid,vehicle_id:id,liters:5,amount_azn:6,station:'ST-'+sid,occurred_at:'2026-03-04T'+t+':00+04:00'});
 const data={refuels:[one('late','18:10'),one('day','12:00')],vehicles:[{id,plate_number:'example'}],fuel_status:'ok',
   synced_at:'2026-03-05T16:00:00+04:00',purchase_window:{from:'2026-03-04',to:'2026-03-05'}};
 const ctx=fin.recompute({...fin,data,from:'2026-03-04',to:'2026-03-04',today:'2026-03-05',carId:'',
  crew:{role:'owner',drivers:[],shifts:[{id:'s',vehicleId:id,start:{at:'2026-03-04T10:00:00+04:00'},end:{at:'2026-03-04T20:00:00+04:00'}}]},
  scheduleScenario:{from:'2026-03-04',to:'2026-03-04',start:'09:00',end:'18:00'},params:new URLSearchParams('workWindow=out&receipt=late'),icon:()=>''});
 const root=node(),stop=fuel.mount(root,ctx),m=root.querySelector('.fu-modal').innerHTML,rows=root.querySelector('.fu-results').innerHTML;
 assert.match(m,/Вне графика · сценарий 09:00–18:00/);
 assert.match(m,/Журнал смен<\/dt><dd>в зарегистрированной смене/);
 assert.match(rows,/ST-late/);assert.doesNotMatch(rows,/ST-day/);stop();
});

test('receipt shows station identity and GPS offset as independent facts, with no private fix in markup or URL',()=>{
 const prior=globalThis.AtlasReceiptEvidence;
 const mk=(vehicle=true)=>{const t={id:'receipt-1',occurred_at:'2026-06-11T14:09:00Z',liters:10,amount_azn:11,
   station:'АЗС-TEST',fuel_type:'Тест-дизель',...(vehicle?{vehicle_id:'car-test'}:{})};
   const root=node(),actions=[],ctx=fin.recompute({...fin,data:{vehicles:[{id:'car-test',plate_number:'XX-TEST'}],refuels:[t]},
     from:'2026-06-11',to:'2026-06-11',today:'2026-06-11',carId:'',crew:{drivers:[],shifts:[]},
     params:new URLSearchParams('receipt=receipt-1'),icon:()=>'',go:(view,p)=>actions.push({view,p})});
   const stop=fuel.mount(root,ctx);return {root,html:root.querySelector('.fu-modal').innerHTML,actions,stop}};
 try{
   globalThis.AtlasReceiptEvidence={peekCatalog:()=>({loaded:true}),describe:()=>({
     place:{status:'matched',station:{name:'АЗС <test>',source:'osm',address:'Улица <public>',latitude:40.111222,longitude:49.333444}},
     gps:{status:'near_network',label:'Рядом с АЗС сети, код не подтверждён',distanceM:0,timeDeltaSeconds:0}})};
   const a=mk();
   assert.match(a.html,/18:09 · Баку/);assert.match(a.html,/АЗС &lt;test&gt; · OpenStreetMap/);
   assert.match(a.html,/Улица &lt;public&gt;/);assert.match(a.html,/Тест-дизель/);assert.match(a.html,/Рядом с АЗС сети, код не подтверждён/);
   assert.match(a.html,/0 м<\/dd>/);assert.match(a.html,/0 с<\/dd>/);
   assert.doesNotMatch(a.html,/40\.111222|49\.333444|АЗС <test>/);a.stop();
   const b=mk(false);assert.match(b.html,/чек не привязан к машине/);
   assert.doesNotMatch(b.html,/Рядом с АЗС сети|0 м<\/dd>|0 с<\/dd>/);
   assert.match(b.html,/АЗС и сверка GPS/);b.stop();
 }finally{if(prior)globalThis.AtlasReceiptEvidence=prior;else delete globalThis.AtlasReceiptEvidence}
});
test('catalog refresh on a dismissed receipt does not re-open it or overwrite the next view',async()=>{
 const prior=globalThis.AtlasReceiptEvidence;let resolve,reads=0;
 try{
   globalThis.AtlasReceiptEvidence={
     peekCatalog:()=>null,loadCatalog:()=>new Promise(r=>{reads++;resolve=r}),
     describe:(_,catalog)=>({place:{status:catalog?'unmatched':'unavailable',label:'Не определена'},gps:{status:'unverified',label:'Нет сверки'}})};
   const sale={id:'closing',liters:5,amount_azn:7,occurred_at:'2026-06-11T14:00:00Z'};
   const root=node(),ctx=fin.recompute({...fin,data:{refuels:[sale]},from:'2026-06-11',to:'2026-06-11',today:'2026-06-11',carId:'',
     crew:{drivers:[],shifts:[]},params:new URLSearchParams('receipt=closing'),icon:()=>''});
   const stop=fuel.mount(root,ctx),m=root.querySelector('.fu-modal'),proof=m.querySelector('[data-fu-proof]');
   assert.equal(m.open,true);assert.match(m.innerHTML,/Проверяем справочник АЗС…/);await Promise.resolve();
   stop();assert.equal(reads,1);resolve([]);await new Promise(done=>setImmediate(done));
   assert.equal(m.open,false);assert.equal(proof.innerHTML,'');
 }finally{if(prior)globalThis.AtlasReceiptEvidence=prior;else delete globalThis.AtlasReceiptEvidence}
});

test('LUKOIL company-card face and back do not show a vehicle zero while ownership is unresolved',()=>{
 const data={refuels:[],synced_at:'2026-12-18T12:00:00+04:00',purchase_window:{from:'2026-12-01',to:'2026-12-18'},fuel_status:'ok'};
 const unknown={vehicleId:'',occurred_at:'2026-12-03T18:00:00+04:00',amount_azn:80};
 const ctx={...fin,from:'2026-12-01',to:'2026-12-18',carId:'648',tx:[],allTx:[unknown],data};
 for(const d of [data,{...data,account_balance_azn:154.95}]){
  const html=fuel.card({...ctx,data:d});
  assert.match(html,/Нет привязанных чеков<\/span><b data-fu-period-amount>—/);
  assert.doesNotMatch(html,/0,00 ₼|80,00 ₼/);
  if(d.account_balance_azn)assert.match(html,/Баланс компании<\/span><b>154,95 ₼/);
 }
 assert.match(fuel.card({...ctx,allTx:[{...unknown,occurred_at:'2026-11-30T18:00:00+04:00'}]}),/Покупки за период<\/span><b data-fu-period-amount>0,00 ₼/);
});
