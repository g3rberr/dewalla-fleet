'use strict';
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const {test}=require('node:test');
const src=f=>fs.readFileSync(path.join(__dirname,f),'utf8');

function fixture({store=new Map(),disabled=false,fetch}={}){
  class Element {
    constructor(){
      this.children=[];this.value='';this.attrs={};this.textContent='';this.hidden=false;this.dataset={};
    }
    append(...items){this.children.push(...items)}
    replaceChildren(...items){this.children=items}
    setAttribute(k,v){this.attrs[k]=String(v)}
    removeAttribute(k){delete this.attrs[k]}
    focus(){this.focused=true}
    click(){this.onclick()}
    submit(){let prevented=false;this.onsubmit({preventDefault:()=>{prevented=true}});assert.ok(prevented)}
  }
  const ids=new Map();
  for(const [,tag,id,extra] of src('preferences.html').matchAll(/<([a-z]+)\b[^>]*?\bid="([^"]+)"([^>]*)>/g)){
    assert.equal(ids.has(id),false,id);
    const el=new Element();
    el.tag=tag;el.hidden=/\bhidden\b/.test(extra);el.open=/\bopen\b/.test(extra);
    ids.set(id,el);
  }
  const by=k=>{const el=ids.get('pref-'+k);assert.ok(el,k);return el};
  const document={createElement:()=>new Element(),getElementById:id=>ids.get(id)};
  const host={fetch,localStorage:{
    getItem:key=>{if(disabled)throw Error('disabled');return store.get(key)??null},
    setItem:(key,value)=>{if(disabled)throw Error('disabled');store.set(key,value)}
  }};
  vm.runInNewContext(src('preferences.js'),{document,window:host},{filename:'preferences.js'});
  const changes=[],picks=[],previews=[];
  const point={latitude:40.5,longitude:49.6,secret:'not-a-setting'};
  const prefs=host.createFleetPreferences({
    onChange:(zones,rules)=>changes.push(structuredClone({zones,rules})),
    onPick:done=>picks.push(done),onPreview:p=>previews.push(structuredClone(p)),getPoint:()=>point
  });
  const put=(values)=>Object.entries(values).forEach(([k,v])=>{by(k).value=String(v);by(k).oninput?.()});
  return {prefs,store,by,point,picks,previews,changes,put};
}
test('independent zones and rule controls start with empty configuration and explicit defaults',()=>{
  const {by,prefs,changes}=fixture();
  assert.equal(prefs.zones.length,0);
  assert.deepEqual(structuredClone(prefs.rules),{speedKmh:90,idleMin:15,stopMin:45,lowVolts:11.8,workStart:'',workEnd:'',idleLph:null,priceAzn:null,refuelM:300});
  assert.ok(by('zones').hidden&&by('rules').hidden);
  prefs.openRules();
  assert.ok(!by('rules').hidden&&by('rule-panel').open&&by('zones').hidden);
  prefs.openZones();
  assert.ok(!by('zones').hidden&&by('zone-panel').open);
  assert.equal(changes.length,0);
});
test('picking has a single owner and cannot submit a stale point after cancellation',()=>{
  const {by,picks,prefs}=fixture();
  by('pick').click(); const canceled=picks[0];
  prefs.setPickingOff(); assert.equal(picks[1],null);
  by('pick').click();
  canceled({latitude:44,longitude:43});
  assert.equal(by('latitude').value,'');
  picks[2]({latitude:40.4,longitude:50.1});
  assert.equal(picks[3],null);
  assert.equal(by('latitude').value,'40.4');
  assert.equal(by('longitude').value,'50.1');
  by('pick').click();by('here').click();
  assert.equal(picks.at(-1),null);
  assert.equal(by('latitude').value,'40.5');
  by('pick').click();by('pick').click();
  assert.equal(picks.at(-1),null);
});
test('only manually saved zone data survives reload, edits keep id and deletion requires confirmation',()=>{
  const {by,prefs,store,changes,put}=fixture();
  put({name:'Двор'});by('here').click();assert.equal(store.size,0);
  by('zone-form').submit();
  const id=prefs.zones[0].id;
  assert.ok(id);assert.equal(prefs.zones[0].kind,'warehouse');
  assert.doesNotMatch([...store.values()].join(''),/secret|not-a-setting/);
  by('list').children[0].children[0].click();
  put({name:'Станция',kind:'station',station:'TEST 100',latitude:'40,503',radiusM:200});
  by('kind').onchange();assert.equal(by('station-box').hidden,false);
  by('zone-form').submit();
  assert.equal(changes.length,2);
  assert.deepEqual(changes[1].zones,[{id,name:'Станция',kind:'station',station:'TEST 100',latitude:40.503,longitude:49.6,radiusM:200}]);
  const next=fixture({store});
  assert.deepEqual(structuredClone(next.prefs.zones),changes[1].zones);
  next.by('list').children[0].children[0].click();next.by('remove').click();next.by('keep').click();
  assert.equal(next.prefs.zones.length,1);
  next.by('remove').click();next.by('delete').click();
  assert.equal(next.prefs.zones.length,0);
  assert.equal(fixture({store}).prefs.zones.length,0);
});
test('missing fixes, invalid numbers and duplicate LUKOIL labels are rejected',()=>{
  const {by,prefs,point,put}=fixture();
  delete point.latitude;by('here').click();
  assert.equal(by('latitude').value,'');
  for(const [lat,lon,r] of [['',1,1],[0,0,1],[1,190,20],[-90,13,20],[1,1,'0x10'],[1,2,-1],[1,2,1.3],[1,2,100001]]){
    put({name:'АЗС',kind:'station',station:'Station 01',latitude:lat,longitude:lon,radiusM:r});
    by('zone-form').submit();assert.equal(prefs.zones.length,0);
  }
  put({radiusM:20});by('zone-form').submit();
  assert.equal(prefs.zones.length,1);
  by('add').click();put({name:'Вторая',kind:'station',station:'Station 01',latitude:40,longitude:48});
  by('zone-form').submit();assert.equal(prefs.zones.length,1);
  assert.equal(by('station').attrs['aria-invalid'],'true');
  put({kind:'site'});by('zone-form').submit();
  assert.equal(prefs.zones.length,2);assert.equal(prefs.zones[1].station,undefined);
});
test('empty controls disable thresholds and a valid overnight shift and fuel price survive reload',()=>{
  const {prefs,changes,by,put,store}=fixture();
  put({speedKmh:'',lowVolts:'',refuelM:'',idleMin:9,stopMin:35,workStart:'22:15',idleLph:'1,5',priceAzn:'1.2'});
  by('rule-form').submit();assert.equal(changes.length,0);
  put({workEnd:'22:15'});by('rule-form').submit();assert.equal(changes.length,0);
  put({workEnd:'04:10',priceAzn:'abc'});by('rule-form').submit();assert.equal(changes.length,0);
  put({priceAzn:1.2});by('rule-form').submit();
  assert.deepEqual(changes[0].rules,{speedKmh:null,lowVolts:null,refuelM:null,idleMin:9,stopMin:35,workStart:'22:15',workEnd:'04:10',idleLph:1.5,priceAzn:1.2});
  assert.deepEqual(structuredClone(fixture({store}).prefs.rules),changes[0].rules);
  by('reset').click();assert.equal(prefs.rules.speedKmh,null);
  by('rule-form').submit();assert.equal(prefs.rules.speedKmh,90);
});
test('unavailable storage is disclosed, untrusted or corrupted records cannot become active settings',()=>{
  const {prefs,by,put}=fixture({disabled:true});
  put({name:'Test'});by('here').click();by('zone-form').submit();
  assert.equal(prefs.zones.length,1);
  assert.match(by('zone-storage').textContent,/недоступно/);
  const store=new Map([['dewalla.fleet.rules.v1','{broken'],['dewalla.fleet.zones.v1',JSON.stringify([{id:'1',kind:'__proto__',latitude:1,longitude:1,name:'bad',radiusM:12}])]]);
  const next=fixture({store});
  assert.equal(next.prefs.rules.speedKmh,90);
  assert.equal(next.prefs.zones.length,0);
});
test('OSM list loads on demand only, nearest first, with optional preview and no implicit link',async()=>{
  const requests=[];
  const data=JSON.parse(src('../../dist/client/city/stations.json'));
  assert.equal(data.candidates.length,33);
  assert.match(data.attribution,/OpenStreetMap/);
  const {by,prefs,point,put,store,previews}=fixture({fetch:async(url,options)=>{
    requests.push({url,options:structuredClone(options)});return {ok:true,json:async()=>data};
  }});
  await by('browse').onclick();
  put({kind:'station',station:'Previous name',radiusM:80});
  by('kind').onchange();
  assert.equal(requests.length,0);
  const target=data.candidates.find(z=>z.name.includes('Azadlıq 1'));
  point.latitude=target.latitude;point.longitude=target.longitude;
  await by('browse').onclick();
  assert.deepEqual(requests,[{url:'/city/stations.json',options:{mode:'same-origin',credentials:'same-origin',redirect:'error'}}]);
  const rows=by('results').children;
  assert.equal(rows.length,33);
  assert.equal(rows[0].children[0].textContent,target.name);
  assert.equal(rows[0].children[0].children[1].textContent,'0 м');
  assert.equal(by('name').value,'');
  assert.equal(by('latitude').value,'');
  rows[0].children[1].click();
  assert.deepEqual(previews,[{latitude:target.latitude,longitude:target.longitude,name:target.name,radiusM:80}]);
  assert.equal(prefs.zones.length,0);
  assert.equal(store.size,0);
  put({search:'azadliq 1'});
  assert.equal(by('results').children.length,1);
  by('results').children[0].children[0].click();
  assert.equal(by('name').value,target.name);
  assert.equal(by('station').value,'');
  assert.match(by('osm-note').textContent,/OSM.*LUKOIL/);
  assert.equal(prefs.zones.length,0);
  put({name:'Local station',station:'Exact portal name',latitude:'40.3604'});
  by('zone-form').submit();
  assert.equal(prefs.zones[0].latitude,40.3604);
  assert.equal(prefs.zones[0].station,'Exact portal name');
  by('list').children[0].children[1].click();
  assert.deepEqual(previews[1],{latitude:40.3604,longitude:target.longitude,name:'Local station',radiusM:80});
  assert.equal(requests.length,1);
  assert.doesNotMatch([...store.values()].join(''),/osmId|Previous name|Azad/);
});
test('failed or late station responses do not overwrite a manual zone',async()=>{
  let count=0,resolve;
  const {by,put,prefs}=fixture({fetch:async()=>{
    count++;
    if(count===1)return {ok:false};
    return new Promise(r=>resolve=r);
  }});
  put({kind:'station'});by('kind').onchange();
  await by('browse').onclick();
  assert.match(by('osm-note').textContent,/недоступен/);
  const pending=by('browse').onclick();
  put({kind:'parking',name:'Parking'});by('kind').onchange();
  resolve({ok:true,json:async()=>({candidates:[{name:'Station',latitude:42,longitude:48}]})});
  await pending;
  assert.equal(by('catalog').hidden,true);
  assert.equal(by('results').children.length,0);
  by('here').click();by('zone-form').submit();
  assert.equal(prefs.zones[0].kind,'parking');
});
