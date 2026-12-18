'use strict';
// Exercise the local HTTP handler with the actual client, no sockets or secrets.
const {test}=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {makeHandler}=require('../fleet-preview.cjs');
const stage=path.resolve(__dirname,'../stage');
const root=fs.existsSync(path.join(stage,'full.html'))?stage:path.resolve(__dirname,'../../dist/client');
const handle=makeHandler({root,portable:false,env:{}});
async function local(url) {
  const result={};
  await handle({method:'GET',url,socket:{remoteAddress:'127.0.0.1'},
    headers:{host:'127.0.0.1:3000','x-fleet-view':'1','sec-fetch-site':'same-origin'}},
    {writeHead(status,headers){Object.assign(result,{status,headers})},end(body){result.body=body}});
  return result;
}
test('real local entry serves the connected dashboard and every asset listed in its build',async()=>{
  const r=await local('/');
  assert.equal(r.status,200);
  const html=r.body.toString();
  for(const key of ['window.dewallaSnapshot=', 'const GPS_INTERVAL=4000;', 'const packed=false;', 'report-worker.js', '/api/month', 'gps-cars', 'fuel-section']) {
    assert.ok(html.includes(key),key);
  }
  assert.ok(!html.includes('window.offlineOcr='));
  const listed=fs.readFileSync(path.join(__dirname,'project-files.txt'),'utf8').trim().split(/\r?\n/);
  const files=listed.filter(n=>n.startsWith('dist/client/')).map(n=>n.substring('dist/client'.length));
  for (const name of [...files,'/index.html','/download.html','/LUKOIL-Connect.zip','/LUKOIL-Browser.zip']) {
    const file=await local(name+'?v=1');
    assert.equal(file.status,200,name);
    assert.ok(file.body.length,name);
  }
});
test('local API reaches the actual server modules without credentials or demo substitution', async()=>{
  for (const [endpoint,code] of [['gps','GPS_CONFIG'],['month','GPS_CONFIG'],['fuel','LUKOIL_CONFIG']]){
    const r=await local('/api/'+endpoint);
    assert.equal(r.status,503,endpoint);
    assert.equal(JSON.parse(r.body).error,code);
  }
  for(const url of ['/.env','/source/server/worker.mjs','/start.cmd'])assert.equal((await local(url)).status,404);
});
test('Help explains local launch without presenting a second runnable copy as current fleet data',()=>{
  const zipPath=path.join(root,'Dewalla-Fleet.zip');
  if(!fs.existsSync(zipPath))return; // A downloaded project cannot contain itself.
  const info=fs.readFileSync(path.join(root,'download.html'),'utf8');
  assert.match(info,/Помощь по запуску/);
  assert.match(info,/start\.cmd/);
  assert.match(info,/start\.command/);
  for(const file of ['index.html','full.html']){
    const page=fs.readFileSync(path.join(root,file),'utf8');
    assert.match(page,/aria-label="Помощь"/);
    const chunk=page.split('id="fleet-export"')[1].split('<script>')[1].split('</script>')[0];
    new (require('node:vm').Script)(chunk);
  }
});
