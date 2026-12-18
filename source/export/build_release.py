#!/usr/bin/env python3
"""Regenerate Flutter boot chunks and a portable Dewalla export. Python stdlib only."""
from pathlib import Path
from package_project import assemble
from atlas_shell import shell
import base64, json, zipfile, io, re, hashlib, gzip, tempfile, argparse, os
CHUNK=500000
MANIFEST=re.compile(r'const sets=(\{[^\n]*\});')
EXPORT=re.compile(r'<!-- export-start -->.*?<!-- export-end -->',re.S)
Z='Dewalla-Fleet.zip'
H='Dewalla-Fleet.html'
mime={'.js':'application/javascript','.wasm':'application/wasm','.json':'application/json','.ttf':'font/ttf','.otf':'font/otf','.png':'image/png','.gz':'application/gzip'}
def sha(data): return hashlib.sha256(data).hexdigest()
def b64(data): return base64.b64encode(data).decode('ascii')
def compact(j):return json.dumps(j,ensure_ascii=False,separators=(',',':'))
def parts(data,n):
 for i in range(0,len(data),n):yield data[i:i+n]
def read(src,path):
 p=(src/path).resolve(strict=True)
 assert p.is_relative_to(src)
 return p.read_bytes()
def bundle(src,paths):
 index={}
 out=bytearray()
 for path in paths:
  item=read(src,path)
  index[path]=[len(out),len(out)+len(item),mime.get(Path(path).suffix,'application/octet-stream')]
  out.extend(item)
 return compact([index,sha(out),b64(gzip.compress(out,compresslevel=5,mtime=0))])
def offline(src,page):
 page=page.replace('<title>Dewalla Fleet Control</title>','<title>Dewalla Fleet · Демо</title>')
 page=page.replace('<base href="/">','<base href="./">').replace('"dewalla.svg"','"data:image/svg+xml;base64,'+b64(read(src,'dewalla.svg'))+'"')
 page=page.replace('let d=w(l,"canvaskit.js")','let d=window.dewallaCanvasModule')
 page=page.replace('const packed=true;','const packed=false;')
 page=page.replace("const packed=false;",'const packed=false;')
 page=page.replace('href="/full.html?cpu=1"','href="./"')
 page=page[:page.index('  const plain=')]+'''  const plain=location.href;
  alt.remove();
  const nativeFetch=window.fetch.bind(window);
'''+page[page.index('  let timer='):]
 page=page.replace("    retry.hidden=false;alt.hidden=false;","    retry.hidden=false;label.textContent='Не удалось запустить демоверсию. Откройте распакованный HTML в новой версии Chrome или Edge.';")
 page=page.replace('retry.onclick=()=>location.replace(packed?goFast():plain+\'&retry=\'+Date.now());','retry.onclick=()=>location.reload();')
 page=page.replace('async recognize(imageUrl) {','async recognize(imageUrl) {\n      const localOcr=await window.offlineOcr();')
 page=page.replace("script.src = new URL('ocr/tesseract.min.js', document.baseURI).toString();","script.src=localOcr.api;")
 page=page[:page.index('          workerPath: new URL(')]+'''          workerPath:localOcr.worker, workerBlobURL:false,
          corePath:'https://offline.invalid/core.js',
          langPath:'https://offline.invalid/lang',
          gzip:true, cacheMethod:'none',
'''+page[page.index('          logger: () =>'):]
 app=bundle(src,['main.dart.js','canvaskit/canvaskit.js','canvaskit/canvaskit.wasm','version.json']+[p.relative_to(src).as_posix() for p in sorted((src/'assets').rglob('*')) if p.is_file()])
 ocr=bundle(src,['ocr/'+name for name in ['tesseract.min.js','worker.min.js','tesseract-core-lstm.wasm.js','lang/eng.traineddata.gz','LICENSE-tesseract-core','LICENSE-tesseract-js.md']])
 page=page[:page.index('  const memory=new Map();')]+r'''
  async function unpack([index,hash,data]){
    const raw=atob(data),bytes=new Uint8Array(raw.length);
    for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
    const buf=await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    if(window.crypto?.subtle){
      const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buf)),x=>x.toString(16).padStart(2,'0')).join('');
      if(digest!==hash)throw Error('Corrupt file');
    }
    const blob=new Blob([buf]);
    return new Map(Object.entries(index).map(([name,[a,b,type]])=>[name,blob.slice(a,b,type)]));
  }
  let ocr;
  window.offlineOcr=()=>ocr??=(async()=>{
    const files=await unpack(OCR_BUNDLE);
    const core=URL.createObjectURL(files.get('ocr/tesseract-core-lstm.wasm.js'));
    const lang=URL.createObjectURL(files.get('ocr/lang/eng.traineddata.gz'));
    const header='const originalImport=self.importScripts.bind(self), originalFetch=self.fetch.bind(self);'+
      'self.importScripts=()=>originalImport('+JSON.stringify(core)+');'+
      'self.fetch=(url,init)=>originalFetch(String(url).includes("traineddata")?'+JSON.stringify(lang)+':url,init);\n';
    const worker=new Blob([header,files.get('ocr/worker.min.js')],{type:'application/javascript'});
    return {worker:URL.createObjectURL(worker),api:URL.createObjectURL(files.get('ocr/tesseract.min.js'))};
  })();
  async function launch(){
    showStage('Подготавливаем интерфейс',25);
    options.canvasKitVariant='full';
    const files=await unpack(APP_BUNDLE);
    const assets=new Map(Array.from(files,([name,data])=>[urlOf(name),data]));
    window.fetch=(input,init)=>{
      const url=new URL(typeof input==='string'||input instanceof URL?input:input.url,document.baseURI);
      if(url.protocol==='data:'||url.protocol==='blob:')return nativeFetch(input,init);
      url.search='';url.hash='';
      const item=assets.get(url.href);
      return Promise.resolve(item?new Response(item,{headers:{'Content-Type':item.type,'Content-Length':String(item.size)}}):new Response('Offline',{status:404}));
    };
    entryUrl=URL.createObjectURL(files.get('main.dart.js'));
    window.dewallaCanvasModule=URL.createObjectURL(files.get('canvaskit/canvaskit.js'));
    _flutter.buildConfig.builds.find(x=>x.compileTarget==='dart2js').mainJsPath=entryUrl;
    showStage('Запускаем панель',80);
'''.replace('OCR_BUNDLE',ocr).replace('APP_BUNDLE',app)+page[page.index('    await _flutter.loader.load'):]
 assert 'let d=window.dewallaCanvasModule' in page and 'fleet-export' not in page and 'full.html' not in page
 return page.encode()
def source_panel(folder):
 live=folder/'live'
 def section(name):
  return (live/name).read_text(encoding='utf8')
 panel=(folder/'panel.html').read_text().replace('@@MONTH@@',(folder/'month-panel.html').read_text())
 panel=panel.replace('@@LIVE_STYLE@@','\n'.join(section(n+'.css') for n in ('monitor','portraits','preferences','calendar')))
 panel=panel.replace('@@LIVE_MAP@@',section('map-panel.html')).replace('@@LIVE_DETAIL@@',section('detail.html'))
 panel=panel.replace('@@WORK@@',section('work.html')).replace('@@PREFERENCES@@',section('preferences.html'))
 geometry=(folder/'vehicle.js').read_text().split('// End of shared van drawings.')[0]
 scripts=[(folder/'feeds.js').read_text(),(folder/'month-panel.js').read_text()]
 for module in ('history','calendar','portraits','markers','city','analysis','map','player','review','preferences','monitor'):
  scripts.append(section(module+'.js').replace('/*@@GEOMETRY@@*/',geometry))
 assert not any('</script' in code.lower() for code in scripts)
 result=panel.replace('@@FEEDS@@','\n;'.join(scripts))
 assert not re.search(r'@@[A-Z_]+@@',result)
 return result
def extension(folder):
 out=io.BytesIO()
 ext=folder/'extension'
 client=(folder/'server'/'fuel.mjs').read_text().split('function portalURL(')[0]
 client=re.sub(r'^import .*?;\n','',client,flags=re.M).replace('export ','')
 client=client.split('/** UTF-8 RU/AZ/EN')[0]
 client=re.sub(r"^const (?:BASE|REPORT) = .*?;\n","",client,flags=re.M)
 files={name:(ext/name).read_bytes() for name in ['manifest.json','README.txt','button.js','bridge.js','receive.js']}
 files['table.js']=(client+'\n'+(ext/'read-table.js').read_text()).encode()
 assert b'fetch(' not in files['table.js'] and b'workbookRows(' not in files['table.js']
 with zipfile.ZipFile(out,'w') as z:
  for path,data in files.items():
   f=zipfile.ZipInfo(path,(2026,1,1,0,0,0));f.external_attr=0o100644<<16
   z.writestr(f,data,compress_type=zipfile.ZIP_DEFLATED)
 return out.getvalue()
def connector(folder):
 out=io.BytesIO()
 files=['connector/'+name for name in ['README.md','start.cmd','start.mjs','handler.mjs','start.sh','start.command']]
 files+=['server/curl-fetch.mjs','server/fuel.mjs','server/workbook.mjs']
 with zipfile.ZipFile(out,'w') as z:
  for path in files:
   f=zipfile.ZipInfo(path,(2026,1,1,0,0,0))
   f.create_system=3
   f.external_attr=(0o100755 if path.endswith(('.command','.sh')) else 0o100644)<<16
   z.writestr(f,(folder/path).read_bytes(),compress_type=zipfile.ZIP_DEFLATED)
 return out.getvalue()
def widget(data):
 return '''<!-- export-start --><style>
#fleet-export{position:fixed;top:19px;right:136px;z-index:10020;font:600 14px/1.45 system-ui,sans-serif;letter-spacing:-.02em;color:#faf6f0;--paper:#2a2522;--edge:#4d413b;--type:#faf6f0;--tint:#ff6650;--hint:#c8bfb7;pointer-events:auto}
html.light #fleet-export{--paper:#fdfaf7;--edge:#dbd1c9;--type:#292521;--tint:#b93829;--hint:#665952}
#fleet-export .export-sheet b{font-size:17px;letter-spacing:-.03em;display:block;padding-right:24px}
#fleet-export .export-file{font:500 12px/1.45 ui-monospace,monospace;letter-spacing:0}
#fleet-export .export-help{border-top:1px solid var(--edge);margin-top:16px;padding-top:13px;display:flex;gap:12px;flex-wrap:wrap}
#fleet-export .export-help a{color:var(--tint);font-weight:600}
#fleet-export .export-help a:hover{text-decoration:underline}
#fleet-export a:focus-visible,#fleet-export button:focus-visible{outline:2px solid var(--tint);outline-offset:3px}
@media(prefers-reduced-motion:no-preference){#fleet-export .export-sheet:not([hidden]){animation:project-sheet-in .19s cubic-bezier(.2,.8,.25,1)}}
@keyframes project-sheet-in{from{opacity:0;transform:translateY(-5px)}}
#fleet-export *{box-sizing:border-box}
#fleet-export a,#fleet-export button{cursor:pointer;touch-action:manipulation;pointer-events:auto;font:inherit;letter-spacing:inherit;text-decoration:none}
#fleet-export .export-action{background:var(--paper);border:1px solid var(--edge);display:inline-flex;align-items:center;justify-content:center;gap:8px;color:var(--type);height:36px;border-radius:11px;padding:0 12px}
#fleet-export .export-action:hover{border-color:var(--tint)}
#fleet-export svg{display:block;color:var(--tint);flex-shrink:0}
#fleet-export .export-sheet{position:fixed;top:64px;right:132px;width:min(356px,calc(100vw - 24px));max-height:calc(100dvh - 76px);overflow:auto;padding:20px;border:1px solid var(--edge);color:var(--type);background:var(--paper);border-radius:16px;box-shadow:0 12px 35px #0005}
#fleet-export #export-close{position:absolute;right:8px;top:8px;color:var(--hint);border:none;background:none;width:36px;height:36px;font:400 23px/1 system-ui}
#fleet-export p{font-size:14px;font-weight:500;line-height:1.55;color:var(--hint);margin:7px 0 0}
#fleet-export progress{display:block;margin:14px 0 0;width:100%;height:6px;accent-color:var(--tint)}
#fleet-export .export-options{display:flex;align-items:center;flex-wrap:wrap;gap:8px 14px;margin-top:14px}
#fleet-export .export-options a,#fleet-export .export-options button{background:var(--type);border:none;color:var(--paper);border-radius:9px;padding:9px 14px;font-weight:750}
#fleet-export [hidden]{display:none!important}
@media(min-width:985px) and (max-width:1070px){#fleet-export .export-label{display:none}#fleet-export .export-action{padding:0 8px;gap:4px}}
@media(max-width:984px){#fleet-export{top:10px;right:96px;font-size:12px}#fleet-export .export-action{padding:0 9px;gap:6px}#fleet-export .export-sheet{top:55px;right:14px}}
@media(max-width:395px){#fleet-export .export-action{padding:0 7px;gap:4px}#fleet-export{right:92px}}
@media(max-width:379px){#fleet-export .export-label{display:none}}
@media(max-width:342px){#fleet-export .export-ext{display:none}#fleet-export .export-action{width:36px}}
</style>
<div id="fleet-export">
 <a href="Dewalla-Fleet.zip" id="export-zip" download="Dewalla-Fleet.zip" class="export-action" aria-label="Скачать проект" title="Скачать проект · ZIP · @@MB@@ МБ" aria-controls="export-sheet" aria-expanded="false">
  <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg>
  <span class="export-ext"><span class="export-label">Скачать </span>проект</span>
 </a>
 <section class="export-sheet" id="export-sheet" hidden aria-label="Загрузка Dewalla Fleet">
 <button id="export-close" type="button" aria-label="Закрыть окно загрузки">×</button>
 <b>Проект для компьютера</b>
 <p class="export-file">Dewalla-Fleet.zip · @@MB@@ МБ</p>
 <p>Панель, сервер, GPS, интеграция LUKOIL и код для пересборки. Пароли вводятся при запуске.</p>
 <p role="status" id="export-state">Загружаем проект…</p>
 <progress id="export-progress" aria-label="Подготовка ZIP" max="@@SIZE@@" value="0"></progress>
 <div class="export-options" id="export-options" hidden>
 <a id="export-save" download="Dewalla-Fleet.zip" href="Dewalla-Fleet.zip">Сохранить ZIP</a>
 <button id="export-more" hidden type="button">Поделиться</button>
 </div>
 <p class="export-help"><a href="/download.html" target="_blank" rel="noopener">Как запустить</a><a href="/Dewalla-Fleet.html" download="Dewalla-Fleet.html">Скачать демо · HTML</a></p>
 <p><a style="color:var(--hint)" href="/motion.html">Сравнить анимации</a> · <a style="color:var(--hint)" href="/vans.svg" target="_blank" rel="noopener">Sprinter и Transit</a></p>
 </section>
</div>
<script>
(()=>{
 const by=id=>document.getElementById(id);
 const root=by('fleet-export'),trigger=by('export-zip'),box=by('export-sheet');
 const status=by('export-state'),progress=by('export-progress'),options=by('export-options');
 const more=by('export-more'),save=by('export-save');
 let busy=false,file;
 const request=window.fetch.bind(window);
 const size=@@SIZE@@,partSize=500000;
 function display(open){box.hidden=!open;trigger.setAttribute('aria-expanded',String(open))}
 function close(){display(false);trigger.focus({preventScroll:true})}
 by('export-close').onclick=close;
 document.addEventListener('keydown',e=>{if(!box.hidden&&e.key==='Escape'){e.stopPropagation();close()}},true);
 document.addEventListener('pointerdown',e=>{if(!root.contains(e.target))display(false)},true);
 async function loadArchive(){
   const chunks=[];
   let next=0,loaded=0;
   async function load(){
     while(next*partSize<size){
       const i=next++;
       for(let turn=0;turn<2;turn++){
        const ctrl=new AbortController(),timeout=setTimeout(()=>ctrl.abort(),10000);
        try{
         const r=await request('fleet-zip/'+i+'.bin?v=@@HASH16@@'+(turn?'&retry=1':''),{signal:ctrl.signal,credentials:'same-origin'});
         if(!r.ok)throw Error('download');
         const bytes=await r.arrayBuffer();
         if(bytes.byteLength!==Math.min(size-i*partSize,partSize))throw Error('size');
         chunks[i]=bytes;loaded+=bytes.byteLength;progress.value=loaded;break;
        }catch(e){if(turn)throw e}finally{clearTimeout(timeout)}
       }
     }
   }
   await Promise.all(Array.from({length:5},load));
   const archive=new File(chunks,'Dewalla-Fleet.zip',{type:'application/zip'});
   if(archive.size!==size)throw Error('size');
   if(window.crypto?.subtle){
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await archive.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
    if(hash!=='@@HASH@@')throw Error('checksum');
   }
   return archive;
 }
 trigger.addEventListener('click',async event=>{
  if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
  event.preventDefault();display(true);
  if(busy)return;
  if(file){save.click();return}
  busy=true;progress.hidden=false;progress.value=0;options.hidden=true;status.textContent='Загружаем проект…';
  try{
   file=await loadArchive();
   save.href=URL.createObjectURL(file);
   progress.hidden=true;options.hidden=false;
   status.textContent='Готово. Распакуй ZIP и открой README.txt. Для запуска нужен Node.js 22 или новее.';
   if(!box.hidden)save.click();
   try{if(navigator.canShare?.({files:[file]}))more.hidden=false}catch{}
  }catch(error){
   progress.hidden=true;options.hidden=false;
   status.textContent='Не удалось собрать архив. Попробуй скачать ZIP целиком кнопкой ниже.';
  }finally{busy=false}
 });
 more.onclick=async()=>{try{await navigator.share({files:[file]})}catch(e){if(e.name!=='AbortError')status.textContent='Нажми «Сохранить ZIP».'}};
})();
</script><!-- export-end -->'''.replace('@@SIZE@@',str(len(data))).replace('@@MB@@',str(round(len(data)/1e6,1)).replace('.',',')).replace('@@HASH16@@',sha(data)[:16]).replace('@@HASH@@',sha(data))
def build(src):
 files={}
 version=sha(read(src,'main.dart.js'))[:16]
 def source(name):
  page=EXPORT.sub('',read(src,name).decode()).replace('  if(window.dewallaAtlas)return;\n','')
  for old,new in (
   ('Заправки без смены до скидок','Заправки без смены'),
   ('Покупки топлива до скидок','Покупки топлива'),
   ('Покупки до скидок · операций ','Покупки LUKOIL · операций '),
   ('Покупки до скидок','Покупки LUKOIL'),
   ('Сумма до скидок','Сумма покупки'),
   ('Суммы до скидок','Суммы покупок'),
   ('До скидок · без возвратов','Покупки LUKOIL · без возвратов'),
  ):
   page=page.replace(old,new)
  page=page.replace("const forced=true;", "const forced=query.get('cpu')==='1';")
  page=re.sub(r'"mainJsPath":"main\.dart\.js(?:\?v=[a-f0-9]+)?"','"mainJsPath":"main.dart.js?v='+version+'"',page)
  page=re.sub(r"(const plain='/full.html\?cpu=1&build=)[^']+",r'\g<1>'+version,page)
  return re.sub(r"(const base='/\?v=)[^&]+",r'\g<1>'+version,page)
 index=source('index.html').replace('const packed=false;','const packed=true;');full=source('full.html')
 groups=json.loads(MANIFEST.search(index)[1])
 assert set(groups)=={'full','common','chromium'}
 for group in groups.values():
  out=bytearray();items=[]
  for path,_,_ in group['items']:
   data=read(src,path)
   items.append([path,len(out),len(data)])
   out.extend(data)
  group.update(items=items,parts=[],hash=sha(out))
  for chunk in parts(gzip.compress(out,compresslevel=7,mtime=0),620000):
   name=sha(chunk)[:20]+'.bin'
   group['parts'].append([name,len(chunk)])
   files['boot/'+name]=chunk
 index=MANIFEST.sub(lambda _:'const sets='+compact(groups)+';',index)
 files[H]=offline(src,index)
 folder=Path(__file__).resolve().parents[1]
 files['LUKOIL-Connect.zip']=connector(folder)
 files['LUKOIL-Browser.zip']=extension(folder)
 panel=source_panel(folder)
 index=index.replace('демонстрационный интерфейс управления автопарком','управление автопарком')
 full=full.replace('демонстрационный интерфейс управления автопарком','управление автопарком')
 pages={'index.html':index,'full.html':full}
 controls=widget(b'').split('<div id="fleet-export">',1)[0]
 panel=shell(folder,pages,panel)
 files[Z]=assemble(folder,src,pages,panel,controls,files)
 tag=widget(files[Z]).replace('<!-- export-end -->',panel+'<!-- export-end -->')
 for i,piece in enumerate(parts(files[Z],CHUNK)):files[f'fleet-zip/{i}.bin']=piece
 files['download.html']=(folder/'export/download.html').read_text().replace('@@MB@@',str(round(len(files[Z])/1e6,1)).replace('.',',')).encode()
 for name,page in pages.items():
  assert '<body>' in page
  files[name]=page.replace('<body>','<body>'+tag,1).encode()
 for path,data in files.items():
  p=src/path
  assert p.resolve().is_relative_to(src)
  if p.is_file() and p.read_bytes()==data:continue
  p.parent.mkdir(parents=True,exist_ok=True)
  with tempfile.NamedTemporaryFile(dir=p.parent,delete=False) as f:f.write(data)
  os.replace(f.name,p)
def verify(src):
 groups=json.loads(MANIFEST.search(read(src,'index.html').decode())[1])
 for group in groups.values():
  raw=bytearray()
  for name,n in group['parts']:
   data=read(src,'boot/'+name)
   assert sha(data)[:20]+'.bin'==name and len(data)==n
   raw.extend(data)
  blob=gzip.decompress(raw)
  assert sha(blob)==group['hash']
  for path,i,n in group['items']:assert read(src,path)==blob[i:i+n],path
 data=read(src,Z);page=read(src,H)
 with zipfile.ZipFile(io.BytesIO(data)) as archive:
  assert archive.testzip() is None and H not in archive.namelist()
  for name in ['README.txt','start.cmd','start.command','start.sh','source/local/start.cjs',
               'source/fleet-preview.cjs','source/base.js','source/server/gps.mjs','source/server/worker.mjs',
               'source/server/fuel.mjs','source/server/month.mjs','source/build.py','dist/server/index.js']:
   assert len(archive.read(name)),name
  for name in ['start.sh','start.command']:assert (archive.getinfo(name).external_attr>>16)&0o111
  assert archive.read('dist/client/main.dart.js')==read(src,'main.dart.js')
  assert archive.read('dist/client/report-worker.js')==read(src,'report-worker.js')
  for name in ['index.html','full.html']:
   local=archive.read('dist/client/'+name).decode()
   assert 'window.dewallaSnapshot=' in local and 'const packed=false;' in local
   assert 'window.offlineOcr=' not in local and 'id="export-zip"' not in local
  assert not any('.env' in name and not name.endswith('.env.example') for name in archive.namelist())
  assert len(data)<25*1024*1024
 for i,piece in enumerate(parts(data,CHUNK)):assert read(src,f'fleet-zip/{i}.bin')==piece
 bundles=re.findall(r'const files=await unpack\((.*)\);',page.decode())
 assert len(bundles)==2
 for package in bundles:
  idx,digest,compressed=json.loads(package)
  blob=gzip.decompress(base64.b64decode(compressed,validate=True))
  assert sha(blob)==digest
  for path,(i,j,typ) in idx.items():assert read(src,path)==blob[i:j],path
 for name in ['index.html','full.html']:
  html=read(src,name).decode()
  assert sha(data) in html and len(EXPORT.findall(html))==1 and ('main.dart.js?v='+sha(read(src,'main.dart.js'))[:16]) in html
 for name in ['main.dart.js',H,Z]: print(name,len(read(src,name)),sha(read(src,name)))
 print('Verified assets, offline bundles, ZIP and all download chunks.')
if __name__=='__main__':
 parser=argparse.ArgumentParser()
 parser.add_argument('dist',type=Path)
 parser.add_argument('--verify-only',action='store_true')
 args=parser.parse_args()
 src=args.dist.resolve(strict=True)
 if not args.verify_only:build(src)
 verify(src)
