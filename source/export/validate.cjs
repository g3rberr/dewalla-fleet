const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const src=process.argv[2]||'test';
const read=p=>fs.readFileSync(path.join(src,p));
const html=read('Dewalla-Fleet.html').toString();
const js=Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g)).at(-1)[1];
const node={style:{},remove(){},querySelector(){return node},setAttribute(){},classList:{add(){}}};
let verified=false;
const runtime={
 navigator:{userAgent:''},URL,Uint8Array,Blob,Response,Map,URLSearchParams,crypto:globalThis.crypto,DecompressionStream,atob,WebAssembly,
 location:{search:'',href:'file:///test/Dewalla-Fleet.html'},
 document:{baseURI:'file:///test/',getElementById(){return node}},
 addEventListener(){},setTimeout(){},clearTimeout(){},
 fetch(url,...a){assert.ok(String(url).startsWith('blob:'));return fetch(url,...a)},
 _flutter:{buildConfig:{builds:[{compileTarget:'dart2js'}]},loader:{
 async load({config}){try{
 assert.equal(config.canvasKitVariant,'full');
 const check=async (url,file)=>{const bytes=await runtime.fetch(url).then(r=>r.arrayBuffer());assert.equal(Buffer.compare(Buffer.from(bytes),read(file)),0);};
 await check(runtime._flutter.buildConfig.builds[0].mainJsPath,'main.dart.js');
 await check(runtime.dewallaCanvasModule,'canvaskit/canvaskit.js');
 for(const name of ['canvaskit/canvaskit.wasm','assets/assets/motion/baku.dwr','assets/FontManifest.json','assets/assets/fonts/Manrope.ttf','version.json'])await check(new URL(name,runtime.document.baseURI),name);
 const ocr=await runtime.offlineOcr();
 await check(ocr.api,'ocr/tesseract.min.js');
 const worker=await fetch(ocr.worker).then(r=>r.text());
 new vm.Script(worker);
 const names=worker.slice(0,320).match(/blob:nodedata:[a-z0-9-]+/g);
 await check(names[0],'ocr/tesseract-core-lstm.wasm.js');
 await check(names[1],'ocr/lang/eng.traineddata.gz');
 verified=true;
 console.log('Offline loader using file: base and no HTTP passed. OCR script, engine and model restored.');
 }catch(e){console.error(e.message);process.exitCode=1;}}
 }}};
runtime.window=runtime;
process.on('beforeExit',()=>{if(!verified){console.error('Unfinished:',node.textContent);process.exitCode=1}});
vm.runInNewContext(js,runtime);
