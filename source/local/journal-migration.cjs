'use strict';
// Offline local-only cutover; no network requests and no writes to the old project.
const fs=require('node:fs'), path=require('node:path'), net=require('node:net');
const {createHash}=require('node:crypto');
const PRIV='.dewalla-private', OWNER='crew-v1-owner', REC='crew-v1-records', PHOTO='crew-v1-photos-';
const hash=b=>createHash('sha256').update(b).digest('hex');
function must(ok,message){if(!ok)throw Error(message)}
const fail=(text)=>{throw Error(text)};
const stat=p=>fs.lstatSync(p,{throwIfNoEntry:false});
function project(p){
  const base=fs.realpathSync(p);
  must(fs.statSync(base).isDirectory() && stat(path.join(base,'source','local','start.cjs'))?.isFile() && stat(path.join(base,'source','server','crew.mjs'))?.isFile(),'Укажите корневую папку полного проекта Fleet.');
  return base;
}
function read(folder,name){
  const file=path.join(folder,name);
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
    const st=fs.fstatSync(fd);
    must(st.isFile() && st.nlink===1 && st.size>0,'Приватная запись не является обычным отдельным файлом.');
    const limit=name===OWNER?1024:name===REC?128*1024*1024:1572864;
    must(st.size<=limit,'Размер записи не поддерживается: перенос остановлен.');
    return fs.readFileSync(fd);
  }finally{fs.closeSync(fd)}
}
function scan(folder,copyTo=null){
  must(stat(folder)?.isDirectory(),'Нет обычной папки локального журнала.');
  const names=fs.readdirSync(folder).sort();
  must(names.includes(OWNER)&&names.includes(REC),'Нужен журнал с владельцем и записями смен.');
  const hashes=new Map(),photos=new Set();let ledger;
  for(const n of names){
    must(n===OWNER||n===REC||/^crew-v1-photos-[a-f0-9]{64}$/.test(n),'Неизвестный файл в журнале: не перенесено ничего.');
    const b=read(folder,n),digest=hash(b);
    if(n===OWNER)must(b.toString()==='local','Это не журнал локального режима.');
    else if(n===REC){try{ledger=JSON.parse(b)}catch{fail('Журнал повреждён: неверный JSON.')}}
    else {must(n===PHOTO+digest,'Контрольная сумма фото не совпадает.');photos.add(digest);}
    hashes.set(n,digest);
    if(copyTo)fs.writeFileSync(path.join(copyTo,n),b,{flag:'wx',mode:0o600});
  }
  must(ledger&&['shifts','drivers','assignments'].every(k=>Array.isArray(ledger[k])),'Неизвестная структура журнала.');
  const refs=new Set();
  for(const s of ledger.shifts){
    must(s?.start && typeof s.start==='object','У смены нет исходной записи.');
    for(const point of [s.start,s.end].filter(x=>x!=null)){
      must(typeof point.photo==='string'&&photos.has(point.photo),'Для показания не найден соответствующий снимок.');
      refs.add(point.photo);
    }
  }
  return {hashes,counts:{drivers:ledger.drivers.length,shifts:ledger.shifts.length,assignments:ledger.assignments.length,photos:photos.size,unreferencedPhotos:photos.size-refs.size}};
}
function equal(a,b){return a.hashes.size===b.hashes.size&&[...a.hashes].every(([k,v])=>b.hashes.get(k)===v)}
function emptyDestination(p){
  const st=stat(p);
  must(!st || (st.isDirectory() && fs.readdirSync(p).length===0),'В целевой папке уже есть данные или ссылка. Выберите свежую распаковку; не удаляйте старые записи.');
}
async function reservePorts(ports){
  const servers=[];
  try{
    for(const port of new Set(ports)){
      must(Number.isInteger(port)&&port>=1024&&port<=65535,'Недопустимый локальный порт.');
      const s=net.createServer(socket=>socket.destroy());
      await new Promise((resolve,reject)=>{s.once('error',()=>reject(Error('Порт Fleet занят или недоступен. Для переноса остановите оба локальных сервера.')));s.listen({port,host:'127.0.0.1',exclusive:true},resolve)});
      servers.push(s);
    }
    return servers;
  }catch(e){servers.forEach(s=>s.close());throw e}
}
async function migrate({from,to,apply=false,stopped=false,ports=[3000,3047]}){
  const roots=[project(from),project(to)];
  must(!roots.some((a,i)=>roots[1-i]===a||roots[1-i].startsWith(a+path.sep)),'Нужны две независимые папки проектов, не вложенные друг в друга.');
  const [src,dst]=roots.map(r=>path.join(r,PRIV));
  must(!apply||stopped,'Перед применением подтвердите остановку всех записывающих экземпляров: --stopped.');
  if(!apply){emptyDestination(dst);return {mode:'check',...scan(src).counts}}
  const servers=await reservePorts(ports);let stage;
  try{
    emptyDestination(dst);
    const before=scan(src);
    // Only stage inside the project root, never inside the public dist directory.
    stage=fs.mkdtempSync(path.join(roots[1],'.dewalla-migration-'));
    const during=scan(src,stage),copied=scan(stage),last=scan(src);
    must(equal(before,during)&&equal(during,copied)&&equal(copied,last),'Журнал изменился при копировании; перенос отменён.');
    emptyDestination(dst);
    // POSIX rename cannot replace a nonempty directory. Neither project may be
    // restarted on alternate ports until completion; callers hold their configured ports.
    fs.renameSync(stage,dst);stage=null;
    return {mode:'applied',...copied.counts};
  }finally{
    try{if(stage)fs.rmSync(stage,{recursive:true,force:true});}finally{servers.forEach(s=>s.close())}
  }
}
function args(argv){
  const o={ports:[3000,3047]};const seen=new Set();
  for(let i=0;i<argv.length;i++){
    const a=argv[i];must(!seen.has(a),'Повторён параметр.');seen.add(a);
    if(a==='--apply')o.apply=true;
    else if(a==='--stopped')o.stopped=true;
    else if(a==='--from'||a==='--to'){must(argv[i+1]&&!argv[i+1].startsWith('--'),'Не указана папка.');o[a.slice(2)]=argv[++i]}
    else if(a==='--ports'){const v=argv[++i]||'';must(/^\d{4,5}(,\d{4,5})*$/.test(v),'Укажите номера портов через запятую.');o.ports.push(...v.split(',').map(Number));}
    else fail('Неизвестный параметр.');
  }
  must(o.from&&o.to,'Укажите --from СТАРЫЙ_ПРОЕКТ --to НОВЫЙ_ПРОЕКТ. По умолчанию только проверка.');
  return o;
}
if(require.main===module){
  (async()=>{const r=await migrate(args(process.argv.slice(2)));console.log((r.mode==='applied'?'Скопировано и сверено.':'Только проверка, ничего не записано.')+' Водителей: '+r.drivers+', смен: '+r.shifts+', назначений: '+r.assignments+', фото: '+r.photos+' (вне текущих показаний: '+r.unreferencedPhotos+').')})()
  .catch(e=>{console.error(e.code?'Ошибка файловой системы ('+e.code+'); проверьте пути, разрешения и состояние папок.':e.message);process.exitCode=1});
}
module.exports={migrate,args};
