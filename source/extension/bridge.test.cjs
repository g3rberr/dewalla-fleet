const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const src=f=>fs.readFileSync(path.join(__dirname,f),'utf8');
const site='https://dewalla-fleet-view-61894.nanazon137.chatgpt.site';
const ledger='https://cabinet.lukoil.az/lk/lk_pages/reports/cards_transactions/';
const sender={id:'unit-test',url:ledger,tab:{id:5,incognito:false}};
const message={type:'transfer-report',report:{refuels:[{id:'unit-sale'}]},targetTabId:100};
function simulate(urls,ack=true){
  let listener,received=[];
  const hook={addListener(){}};
  const chrome={runtime:{id:sender.id,onMessage:{addListener:fn=>listener=fn}},alarms:{onAlarm:hook},tabs:{onUpdated:hook,onRemoved:hook,
    query:async args=>{
      assert.equal(Object.keys(args).length,0);
      return urls.map((url,i)=>({url,id:i+100,incognito:false}));
    },
    sendMessage:async(id,data,opts)=>{
      assert.equal(opts.frameId,0);
      assert.equal(data.type,'receive-report');
      received.push({id,data});
      return {ok:ack};
    }
  }};
  vm.runInNewContext(src('bridge.js'),{chrome,URL});
  return {received,run:(msg=message,host=sender)=>new Promise(resolve=>listener(msg,host,resolve))};
}
test('extension transfers only to a selected private Fleet tab and requires an acknowledgement',async()=>{
  for(const u of ['/','/?v=123','/full','/full.html']){
    const b=simulate([site+u]);
    const reply=await b.run();assert.equal(reply.ok,true);assert.equal(reply.tabId,100);
    assert.equal(b.received.length,1);
  }
  assert.equal((await simulate([site+'/'],false).run()).error,'REFRESH');
});
test('refuses other pages, multiple tabs, switched targets or another extension',async()=>{
  for(const urls of [[],[site+'/x'],[site+'.example.org/'],['http://127.0.0.1:3047/']]){
    const b=simulate(urls);assert.ok((await b.run()).error);assert.equal(b.received.length,0);
  }
  const b=simulate([site+'/']);
  for(const url of [ledger+'login','http://cabinet.lukoil.az/','https://other.invalid/reports/cards_transactions/']){
    assert.equal((await b.run(message,{...sender,url})).error,'SOURCE');
  }
  assert.equal((await b.run(message,{...sender,id:'other'})).error,'SOURCE');
  assert.equal((await b.run({...message,targetTabId:125})).error,'TARGET');
  assert.equal(b.received.length,0);
  const multiple=simulate([site+'/',site+'/full']);
  assert.equal((await multiple.run({...message,targetTabId:101})).tabId,101);
  assert.equal(multiple.received.length,1);
  assert.equal(multiple.received[0].id,101);
});
test('Fleet receiving script validates the sender and correlates delivery receipts',async()=>{
  let listener,handler,posted,answer;
  const chrome={runtime:{id:sender.id,onMessage:{addListener:fn=>listener=fn}}};
  const window={addEventListener:(type,f)=>handler=f,removeEventListener:()=>handler=null,postMessage:(data,origin)=>{posted={data,origin}}};
  window.top=window;
  vm.runInNewContext(src('receive.js'),{window,location:{origin:site},chrome,crypto,setTimeout,clearTimeout});
  const data={...message,type:'receive-report'};
  assert.equal(listener(data,{id:'wrong'},()=>{}),false);
  assert.equal(listener(data,sender,reply=>answer=reply),true);
  assert.equal(posted.origin,site);
  const event={origin:site,source:window,data:{type:'dewalla-tab-received',nonce:posted.data.nonce,ok:true}};
  handler({...event,source:{}});
  handler({...event,origin:'https://example.org'});
  assert.equal(answer,undefined);
  handler(event);
  assert.equal(answer.ok,true);
  assert.equal(handler,null);
});
test('no account-wide grants, cookie access or external requests',()=>{
  const config=JSON.parse(src('manifest.json'));
  assert.deepEqual(config.permissions,['alarms','storage']);
  assert.deepEqual(config.host_permissions,[site+'/*','http://127.0.0.1/*','https://cabinet.lukoil.az/*']);
  assert.deepEqual(config.content_scripts[0].matches,['https://cabinet.lukoil.az/lk/lk_pages/reports/cards_transactions*']);
  assert.equal(config.content_scripts.length,2);
  for(const name of ['button.js','read-table.js','receive.js','bridge.js']){
    const code=src(name);new vm.Script(code);
    assert.doesNotMatch(code,/\bfetch\(|XMLHttpRequest|document\.cookie|chrome\.cookies|localStorage|indexedDB|\.outerHTML/);
  }
});
