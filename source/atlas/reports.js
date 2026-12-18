;((host)=>{
'use strict';
const {grade,split,photoMatch}=host.AtlasMetrics || require('./metrics.js');
const controls=host.AtlasControls||(typeof require==='function'?require('./controls.js'):null);
const schedule=host.AtlasSchedule||(typeof require==='function'?require('./schedule.js'):null);
const fuelApi=()=>host.AtlasFuel||(typeof require==='function'?(require('./fuel.js'),host.AtlasFuel):null);
const fuelReportState=()=>fuelApi()?.reportState;
const coverageFor=(ctx,from,to)=>fuelReportState()?.(ctx.data,from,to)??{incomplete:true,partial:false};
const esc=s=>String(s??'').replace(/[<>&"']/g,k=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'})[k]);
// Ordinary ZIP, uncompressed UTF-8 OOXML. Text is always literal, never a formula.
function zip(files) {
  const utf8=new TextEncoder(), chunks=[], records=[];
  const table=Uint32Array.from({length:256},(_,c)=>{
    for(let i=0;i<8;i++) c=(c>>>1)^((c&1)?0xedb88320:0);
    return c;
  });
  const put=(size,entries)=>{
    const data=new Uint8Array(size), view=new DataView(data.buffer);
    for(const [offset,value,bits=16] of entries)view['setUint'+bits](offset,value,true);
    return data;
  };
  let start=0, size=0;
  for(const [path,xml] of Object.entries(files)) {
    const name=utf8.encode(path), data=utf8.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+xml);
    let crc=-1;
    for(const byte of data) crc=(crc>>>8)^table[(crc^byte)&255];
    const fields=[[4,20],[12,0x21],[14,~crc,32],[18,data.length,32],[22,data.length,32],[26,name.length]];
    chunks.push(put(30,[[0,0x04034b50,32],...fields]),name,data);
    records.push(put(46,[[0,0x02014b50,32],[4,20],...fields.map(([n,v,b])=>[n+2,v,b]),[42,start,32]]),name);
    start+=30+name.length+data.length;size+=46+name.length;
  }
  const n=records.length/2;
  return new Blob([...chunks,...records,put(22,[[0,0x06054b50,32],[8,n],[10,n],[12,size,32],[16,start,32]])],
    {type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}
function workbook({title,scope,headers,rows,totals,notes,decimals=[]}) {
  const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const pkg='http://schemas.openxmlformats.org/package/2006/';
  const mime='application/vnd.openxmlformats-officedocument.spreadsheetml.';
  function col(i){return (i>=26?col(Math.floor(i/26)-1):'')+String.fromCharCode(65+i%26)}
  const last=col(headers.length-1);
  function cell(v,x,i,style) {
    const num=Number.isFinite(v);
    if(num&&decimals[x-1]===4&&style>=4)style=style===7?9:8;
    if(num&&decimals[x-1]===9&&style>=4)style=style===7?11:10;
    const str=esc(String(v??'—').replace(/_x([0-9a-f]{4})_/gi,'_x005F_x$1_').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g,'').slice(0,32000));
    return '<c r="'+col(x)+i+'" s="'+style+'" '+(num?'t="n"><v>'+v+'</v>':'t="inlineStr"><is><t xml:space="preserve">'+str+'</t></is>')+'</c>';
  }
  function line(i,values,style,height=22) {
    return '<row r="'+i+'" ht="'+height+'" customHeight="1">'+values.map((v,x)=>cell(v,x,i,style+(x>0&&Number.isFinite(v)&&style>=4?1:0))).join('')+'</row>';
  }
  const end=rows.length+3;
  const merges=[1,2,...notes.map((_,i)=>end+2+i)];
  const sheet='<worksheet xmlns="'+ns+'"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>'+
    '<sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane xSplit="1" ySplit="3" topLeftCell="B4" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>'+
    '<cols>'+headers.map((h,k)=>'<col min="'+(k+1)+'" max="'+(k+1)+'" width="'+(k?Math.min(32,Math.max(h.length+3,17)):42)+'" customWidth="1"/>').join('')+'</cols>'+
    '<sheetData>'+line(1,['Dewalla Fleet   /   '+title],1,32)+line(2,[scope],2,36)+line(3,headers,3,32)+
    rows.map((r,i)=>line(i+4,r,4,36)).join('')+line(end+1,totals,6,25)+notes.map((n,i)=>line(end+2+i,[n],2,42)).join('')+
    '</sheetData><autoFilter ref="A3:'+last+end+'"/><mergeCells count="'+merges.length+'">'+merges.map(n=>'<mergeCell ref="A'+n+':'+last+n+'"/>').join('')+
    '</mergeCells><pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>';
  const styles='<styleSheet xmlns="'+ns+'"><numFmts count="2"><numFmt numFmtId="164" formatCode="0.0000"/><numFmt numFmtId="165" formatCode="0.00#######"/></numFmts><fonts count="5">'+
    [['222222',11],['FFFFFF',14,true],['57504C',10],['FFFFFF',11,true],['6D271D',11,true]].map(([c,n,b])=>'<font>'+(b?'<b/>':'')+'<sz val="'+n+'"/><color rgb="FF'+c+'"/><name val="Calibri"/></font>').join('')+
    '</fonts><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'+
    ['231F1D','453E3B','FFE3DC'].map(c=>'<fill><patternFill patternType="solid"><fgColor rgb="FF'+c+'"/><bgColor indexed="64"/></patternFill></fill>').join('')+
    '</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="12">'+
    [[0,0],[1,2],[2,0],[3,3],[0,0],[0,0,4],[4,4],[4,4,4],[0,0,164],[4,4,164],[0,0,165],[4,4,165]].map(([font,fill,fmt=0])=>'<xf fontId="'+font+'" fillId="'+fill+'" numFmtId="'+fmt+'" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>').join('')+
    '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  return zip({
    '[Content_Types].xml':'<Types xmlns="'+pkg+'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="'+mime+'sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="'+mime+'worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="'+mime+'styles+xml"/></Types>',
    '_rels/.rels':'<Relationships xmlns="'+pkg+'relationships"><Relationship Id="rId1" Type="'+rel+'/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml':'<workbook xmlns="'+ns+'" xmlns:r="'+rel+'"><sheets><sheet name="Отчёт" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':'<Relationships xmlns="'+pkg+'relationships"><Relationship Id="rId1" Type="'+rel+'/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="'+rel+'/styles" Target="styles.xml"/></Relationships>',
    'xl/styles.xml':styles,
    'xl/worksheets/sheet1.xml':sheet
  });
}
const dayMS=86400000;
const dayPlus=(date,n)=>new Date(Date.parse(date)+n*dayMS).toISOString().slice(0,10);
const short=d=>d.split('-').reverse().join('.');
const span=(from,to)=>short(from)+(from===to?'':' – '+short(to));
const timeFmt=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Baku',hourCycle:'h23'});
const clock=iso=>timeFmt.format(new Date(iso));
const finite=Number.isFinite;
const isDieselLabel=value=>{
  const label=String(value||'').normalize('NFKC').trim().toLowerCase();
  return /дизел|diesel|dizel/.test(label)||/(^|[^\p{L}\p{N}])дт($|[^\p{L}\p{N}])/u.test(label);
};
const cents=x=>Math.round(x*100);
const sum=(list,fn)=>list.reduce((s,v)=>s+fn(v),0);
const formats=[0,1,2,3,4].map(n=>new Intl.NumberFormat('ru-RU',{maximumFractionDigits:n,minimumFractionDigits:n}));
formats[9]=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:9,minimumFractionDigits:2});
const format=(v,n=2)=>finite(v)?formats[n].format(v):'—';
const statuses={open:'В работе',pending:'На сверке',approved:'Согласовано',check:'Проверить',explained:'Объяснено',violation:'Подтверждено',unknown:'Мало данных'};
const labels={telemetry:'Машина и дата',vehicle:'Автомобиль',driver:'Водитель',day:'Дата',shift:'Смена',sale:'Покупка',quota:'Карта и период'};
const groups={vehicle:'По машинам',telemetry:'По данным GPS',driver:'По водителям',day:'По дням',shift:'По сменам',sale:'По заправкам',quota:'Квоты LUKOIL'};
const limitCols={
  limitAZN:['Лимит','₼',2],usedAZN:['Списано из квоты','₼',2],leftAZN:['Остаток','₼',2],
  limitL:['Лимит','л',2],usedL:['Списано из квоты','л',2],leftL:['Остаток','л',2],pct:['Использовано','%',1]
};
const metricGroups=[
  ['km','Пробег','км',1],['engine','Моточасы','ч',4],['idle','Холостой ход','ч',4]
];
const categories=[['inside','На смене'],['outside','Вне смен'],['unassigned','Без привязки'],['total','Всего']];
const gpsCols={};
for(const [field,title,unit,n] of metricGroups){
  for(const [side,label] of categories)gpsCols[field+'_'+side]=[title+' · '+label.toLowerCase(),unit,n];
}
const levels=['normal','unknown','attention','high','critical'];
const cellsByName={grade:['Сверка GPS','',0],deviation:['Отклонение','%',2],coverage:['Покрытие GPS','%',1]};
const columns={...cellsByName,...gpsCols,
  plannedIn:['Чеки в графике','₼',2],plannedOut:['Чеки вне графика','₼',2],noPlan:['Чеки без графика','₼',2],
  amount:['Покупки','₼',2],liters:['Заправлено','л',2],price:['Цена литра','₼',2],receipts:['Заправок','',0],
  closed:['Закрыто смен','',0],work:['Заявлено по одометру','км',1],verifiedWork:['Согласовано и подтверждено по GPS','км',1],per100:['Куплено на 100 км сверенных смен','л',2],unit:['Покупки на км сверенных смен','₼',2],
  gps:['По GPS','км',1],delta:['Одометр − GPS','км',2],covered:['Сверено с GPS','смен',0],gap:['Между сменами','км',1],hours:['В сменах','ч',1],
  review:['На проверке','смен',0],unmatched:['Без смены','₼',2],previous:['Ранее','₼',2],change:['Изменение','₼',2],...limitCols
};
const presets=[
 {name:'Финансы',group:'vehicle',cols:['amount','liters','price','receipts','plannedIn','plannedOut','noPlan','closed','work','unit']},
 {name:'Пробег',group:'vehicle',cols:['closed','work','gps','delta','deviation','grade','covered','gap','hours','verifiedWork']},
 {name:'Сверка смен',group:'shift',cols:['grade','work','gps','delta','deviation','coverage','gap','amount','liters','review']},
 {name:'Заправки',group:'sale',cols:['amount','liters','price','unmatched']},
 {name:'Лимиты карт',group:'quota',cols:Object.keys(limitCols)},
 {name:'GPS по сменам',group:'telemetry',cols:Object.keys(gpsCols)}
];
const allowed=(key,group)=>group==='telemetry'?Object.hasOwn(gpsCols,key):Object.hasOwn(gpsCols,key)?false:group==='quota'?Object.hasOwn(limitCols,key):Object.hasOwn(limitCols,key)?false:group==='sale'?['amount','liters','price','unmatched','receipts'].includes(key):!['previous','change'].includes(key)||!['shift','sale'].includes(group);
const km=s=>finite(s.start.km)&&finite(s.end?.km)&&s.end.km>=s.start.km?s.end.km-s.start.km:null;
function checkShift(s){return grade(km(s),s.gpsKm,s.gpsCoverage)}
function checks(closed) {
  let worst=null,delta=0,gps=0,count=0,coverage=null;
  for(const s of closed){
    const c=checkShift(s);
    if(!worst||levels.indexOf(c.level)>levels.indexOf(worst.level)||
       c.level===worst.level&&c.pct>worst.pct)worst=c;
    if(finite(s.gpsCoverage)&&s.gpsCoverage>=0&&s.gpsCoverage<=100)coverage=Math.min(coverage??100,s.gpsCoverage);
    if(finite(c.delta)){delta+=c.delta;gps+=s.gpsKm;count++}
  }
  return {grade:worst?.label,level:worst?.level,deviation:worst?.pct??null,coverage,delta:count?delta:null,gps:count?gps:null,covered:count};
}
function metrics(row,ready,ratioScope=null) {
  const {sales,shifts}=row;
  const closed=shifts.filter(s=>s.end);
  const known=closed.filter(s=>finite(km(s))), gaps=shifts.filter(s=>finite(s.gap));
  const work=known.length?sum(known,km):null;
  const amount=ready?sum(sales,t=>cents(t.amount_azn))/100:null;
  const liters=ready?sum(sales,t=>Math.round(t.liters*1000))/1000:null;
  const verified=known.filter(s=>['approved','explained'].includes(s.status)&&checkShift(s).level==='normal');
  // Both sides must describe exactly the same verified shifts, over the whole interval.
  const ids=new Set(verified.map(s=>s.id));
  const ratio=work>0&&ready&&ratioScope?.complete&&verified.length===shifts.length&&
    verified.every(s=>s.begin>=ratioScope.from&&s.finish<=ratioScope.until)&&
    sales.every(t=>t.link&&!t.link.inferred&&ids.has(t.link.id));
  const planAmounts=Object.fromEntries([['plannedIn','in'],['plannedOut','out'],['noPlan','unknown']].map(([key,bucket])=>
    [key,ready?sum(sales.filter(s=>s.windowBucket===bucket),t=>cents(t.amount_azn))/100:null]));
  return {...planAmounts,amount,liters,price:liters>0?amount/liters:null,receipts:ready?sales.length:null,closed:closed.length,work,
    verifiedWork:verified.length?sum(verified,km):null,verifiedCount:verified.length,
    per100:ratio?liters/work*100:null,unit:ratio?amount/work:null,
    ...checks(closed),gap:gaps.length?sum(gaps,s=>s.gap):null,
    hours:closed.length?sum(closed,s=>(Date.parse(s.end.at)-Date.parse(s.start.at))/3600000):null,
    review:closed.filter(s=>['pending','check','unknown'].includes(s.status)&&(!photoMatch(s)||s.lateFuel)).length,
    unmatched:ready?sum(sales.filter(t=>!t.link),t=>cents(t.amount_azn))/100:null};
}
// Match by vehicle AND a unique time interval. No driver is inferred from a
// plate alone, including across overnight shifts or reassignments.
function ledger(ctx,group) {
  const drivers=new Map((ctx.crew?.drivers||[]).map(d=>[d.id,d.name]));
  const cars=new Map(ctx.cars.map(c=>[c.id,c]));
  const index=new Map(), shifts=[],sales=[],seen=new Set(),scheduleOptions=schedule.options(ctx);
  for(const s of [...(ctx.crew?.shifts||[])].sort((a,b)=>Date.parse(a.start.at)-Date.parse(b.start.at))){
    const id=s.vehicleId, begin=Date.parse(s.start.at), finish=s.end?Date.parse(s.end.at):Math.min(Date.now()+1,Date.parse(ctx.day(begin)+'T00:00:00+04:00')+dayMS);
    if((ctx.carId&&ctx.carId!==id)||!finite(begin)||!finite(finish))continue;
    if(!index.has(id))index.set(id,[]);
    const rows=index.get(id), prev=rows.at(-1), gap=prev?.end&&prev.finish<=begin&&s.start.km>=prev.end.km?s.start.km-prev.end.km:null;
    const item={...s,day:ctx.day(s.start.at),begin,finish,gap,through:Math.max(finish,prev?.through??0)};
    shifts.push(item);rows.push(item);
  }
  if(group!=='quota'&&group!=='telemetry')for(const t of ctx.allTx) {
    const when=Date.parse(t.occurred_at),id=t.vehicleId;
    if((ctx.carId&&ctx.carId!==id)||!finite(when)||!finite(t.amount_azn)||!finite(t.liters)||seen.has(t.id))continue;
    seen.add(t.id);
    const windows=index.get(id)||[];
    const localDay=ctx.day(when),dayStart=Date.parse(localDay+'T00:00:00+04:00');
    // Narrow to records affecting this Baku day. Prefix maxima bound the
    // backwards walk even when there are occasional overlapping shifts.
    let dayLo=0,dayHi=windows.length;
    while(dayLo<dayHi){const j=(dayLo+dayHi)>>1;if(windows[j].begin<dayStart+dayMS)dayLo=j+1;else dayHi=j}
    const dayWindows=[];
    for(let i=dayLo-1;i>=0&&windows[i].through>dayStart;i--)if(windows[i].finish>dayStart)dayWindows.push(windows[i]);
    const exact=schedule.shiftContext(t,dayWindows,Date.now(),scheduleOptions);
    const link=exact.shift;
    if(link?.end&&!link.inferred&&exact.late)link.lateFuel=true;
    const bucket=['registered','schedule'].includes(exact.status)?'in':['outActual','outside'].includes(exact.status)?'out':'unknown';
    const planned=fuelApi().windowEvidence(exact);
    sales.push({id:t.id,vehicleId:id,windowBucket:planned.bucket,provisional:planned.provisional,reasonLabel:planned.reasonLabel,actualLabel:planned.actual,vehicle_plate:t.vehicle_plate,station:t.station,occurred_at:t.occurred_at,
      amount_azn:t.amount_azn,liters:t.liters,day:t.day||ctx.day(when),link,bucket,classification:exact,driverId:link?.driverId});
  }
  const ready=Array.isArray(ctx.data.refuels)||ctx.allTx?.length>0;
  const imported=ctx.data.fuel_status==='imported'||['file','extension'].includes(ctx.data.saved_source);
  const synced=ctx.data.synced_at?ctx.day(ctx.data.synced_at):ctx.today;
  return {drivers,cars,shifts,sales,ready,imported,synced,index};
}
function purchaseWindows(ctx){
  const book=ledger(ctx,'sale');
  const sales=book.sales.filter(s=>s.day>=ctx.from&&s.day<=ctx.to);
  return ['in','out','unknown'].map(bucket=>{
    const rows=sales.filter(s=>s.bucket===bucket);
    return {bucket,rows,amount:sum(rows,s=>cents(s.amount_azn))/100}
  })
}
// Raw monetary subtotals are of recorded purchases, never estimates of fuel
// burned. Statement completeness, vehicle attribution and schedule coverage
// are independent; downstream UIs must not equate unknown ownership with zero.
function afterHoursFuel(ctx,book=ledger(ctx,'sale')){
  const empty=()=>({amount:0,liters:0,count:0,rows:[],provisionalCount:0});
  const group=vehicleId=>({vehicleId,in:empty(),out:empty(),unknown:empty(),total:empty(),actual:{in:empty(),out:empty(),unknown:empty()}});
  const vehicles=new Map(),fleet=group(null);
  for(const c of ctx.cars)if(!ctx.carId||c.id===ctx.carId)vehicles.set(c.id,group(c.id));
  function collect(g,row){
    const actual=row.classification.status==='registered'?'in':row.classification.status==='outActual'?'out':'unknown';
    for(const b of [g[row.windowBucket],g.total,g.actual[actual]]){
    b.amount+=cents(row.amount_azn);b.liters+=Math.round(row.liters*1000);b.count++;
    if(row.provisional&&b!==g.actual[actual])b.provisionalCount++;
    b.rows.push(row);
  }}
  for(const row of book.sales){
    if(row.day<ctx.from||row.day>ctx.to)continue;
    const id=row.vehicleId||'';
    if(!vehicles.has(id))vehicles.set(id,group(id));
    collect(vehicles.get(id),row);collect(fleet,row);
  }
  for(const g of [fleet,...vehicles.values()])for(const b of [g.in,g.out,g.unknown,g.total,...Object.values(g.actual)]){
    b.amount/=100;b.liters/=1000;b.rows.sort((a,b)=>Date.parse(b.occurred_at)-Date.parse(a.occurred_at));
  }
  const unassignedInPeriod=(ctx.allTx||[]).some(t=>!t.vehicleId&&finite(Date.parse(t.occurred_at))&&ctx.day(t.occurred_at)>=ctx.from&&ctx.day(t.occurred_at)<=ctx.to);
  return {vehicles:[...vehicles.values()],fleet,assumption:schedule.options(ctx).scenario,
    pending:ctx.data.binding_status==='pending',unassignedInPeriod,complete:book.ready&&!coverageFor(ctx,ctx.from,ctx.to).incomplete};
}
// Owner overview: money paid for recorded receipts, not fuel burned or a card balance.
// Local-day buckets use the transaction time, not the server's UTC day. Null marks
// unknown totals; a known subtotal on an incomplete day stays visible as such.
function cashInsights(ctx){
  const book=ledger(ctx,'sale'),pending=ctx.data.binding_status==='pending',daily=new Map();
  const unattributedDays=new Set();
  if(ctx.carId)for(const t of ctx.allTx)if(!t.vehicleId&&finite(Date.parse(t.occurred_at)))unattributedDays.add(ctx.day(t.occurred_at));
  let total=0,count=0,assigned=0,outCents=0,outMl=0,outN=0,provisionalCount=0,noPlan=0,scenarioRows=0;
  for(const r of book.sales){
    const day=ctx.day(r.occurred_at);
    if(day<ctx.from||day>ctx.to)continue;
    const c=cents(r.amount_azn),ml=Math.round(r.liters*1000);
    const d=daily.get(day)||{c:0,ml:0,n:0};
    d.c+=c;d.ml+=ml;d.n++;daily.set(day,d);
    total+=c;count++;if(r.vehicleId)assigned+=c;
    if(r.provisional)scenarioRows++;
    if(r.windowBucket==='out'){
      outCents+=c;outMl+=ml;outN++;if(r.provisional)provisionalCount++;
    }else if(r.windowBucket==='unknown')noPlan++;
  }
  const days=[],start=Date.parse(ctx.from),end=Date.parse(ctx.to);
  let peak=null;
  for(let ms=start;finite(ms)&&ms<=end;ms+=dayMS){
    const day=new Date(ms).toISOString().slice(0,10),v=daily.get(day);
    const open=!!ctx.today&&day>=ctx.today;
    const complete=Array.isArray(ctx.data.refuels)&&!coverageFor(ctx,day,day).incomplete&&!open&&
      !(ctx.carId&&(pending||unattributedDays.has(day)));
    const shown=!!v||complete;
    const d={day,amount:shown?(v?.c||0)/100:null,liters:shown?(v?.ml||0)/1000:null,
      count:shown?(v?.n||0):null,complete,open};
    days.push(d);
    if(v&&(!peak||d.amount>peak.amount))peak=d;
  }
  const complete=days.length>0&&days.every(d=>d.complete),visible=count>0||complete;
  const canAssign=visible&&!pending;
  const assignedPct=canAssign&&total>0?Math.round(assigned/total*10000)/100:null;
  const outsideComplete=complete&&!pending&&!noPlan&&!scenarioRows;
  // Do not imply that "no classified outside receipt" disproves outside purchases.
  const canShowOutside=!pending&&(outN>0||outsideComplete);
  return {days,peak,observedTotal:visible?total/100:null,receiptCount:visible?count:null,complete,pending,
    assignedAmount:canAssign?assigned/100:null,unassignedAmount:canAssign?(total-assigned)/100:null,assignedPct,
    unassignedPct:assignedPct===null?null:Math.round((100-assignedPct)*100)/100,
    outside:{amount:canShowOutside?outCents/100:null,liters:canShowOutside?outMl/1000:null,
      count:canShowOutside?outN:null,provisionalCount:pending?null:provisionalCount,complete:outsideComplete}};
}
function aggregate(ctx,book,opts,from,to) {
  const {drivers,cars}=book;
  const match=x=>x.day>=from&&x.day<=to&&(!opts.driver||x.driverId===opts.driver);
  const shifts=opts.group==='sale'?[]:book.shifts.filter(match), sales=book.sales.filter(match);
  const complete=book.ready&&!coverageFor(ctx,from,to).incomplete;
  const ready=complete||sales.length>0;
  const rows=new Map();
  function add(item,isTx) {
    const s=isTx?item.link:item;
    const id=item.vehicleId, car=cars.get(id), name=car?.plate||item.vehicle_plate||'Без машины';
    const driver=drivers.get(item.driverId)||'Без водителя';
    let key,label,sub;
    switch(opts.group){
      case 'driver':key=item.driverId||'';label=driver;sub=key?'':item.link?.inferred?'Покупка в графике '+item.link.scheduleLabel:'Нет однозначной связи со сменой';break;
      case 'day':key=item.day;label=short(item.day);sub='';break;
      case 'shift':
        key=s?.id||'';
        if(rows.has(key)){rows.get(key)[isTx?'sales':'shifts'].push(item);return}
        label=s?short(s.day)+' · '+(s.inferred?'График '+s.scheduleLabel:clock(s.start.at))+' · '+name:'Без смены';
        sub=s?.inferred?'Смена по графику · нет записи в панели':s?driver+' · '+(photoMatch(s)?'Пробег совпал':statuses[s.status]||'')+(match(s)?'':' · начата раньше'):'Покупки без привязки';break;
      case 'sale':
        key=item.id;label=short(item.day)+' · '+clock(item.occurred_at)+' · '+name;sub=item.station||'АЗС не указана';break;
      default:key=id||'';label=name;sub=car?.model||'';
    }
    if(!rows.has(key))rows.set(key,{key,label,sub,sales:[],shifts:[]});
    rows.get(key)[isTx?'sales':'shifts'].push(item);
  }
  for(const s of shifts)add(s,false);
  for(const t of sales)add(t,true);
  const unassigned=(ctx.allTx||[]).some(t=>!t.vehicleId&&ctx.day(t.occurred_at)>=from&&ctx.day(t.occurred_at)<=to);
  const scope={complete:complete&&!!ctx.data.synced_at&&to<book.synced&&to<ctx.today&&
    ['ok','empty'].includes(ctx.data.fuel_status)&&!ctx.data.fuel_error&&!ctx.data.skipped&&
    !ctx.data.warnings?.includes('LUKOIL_SKIPPED')&&ctx.data.binding_status!=='pending'&&!unassigned,
    from:Date.parse(from+'T00:00:00+04:00'),until:Date.parse(to+'T00:00:00+04:00')+dayMS};
  for(const row of rows.values())Object.assign(row,metrics(row,complete||row.sales.length>0,scope));
  const total={sales,shifts,...metrics({sales,shifts},ready,scope)};
  if(ctx.data.binding_status==='pending'){
    total.unmatched=null;for(const r of rows.values())r.unmatched=null;
  }
  return {rows,total,ready,complete};
}
function allowances(ctx,book,opts) {
  const cleanPlate=p=>String(p||'').replace(/[\s-]/g,'').toUpperCase();
  const plate=cleanPlate(book.cars.get(ctx.carId)?.plate);
  const periods={dayLimit:'День',monthLimit:'Месяц',weekLimit:'Неделя'};
  const rows=[],notes=[];
  const on=ctx.data.synced_at?book.synced:'';
  const visible=on&&on>=ctx.from&&on<=ctx.to;
  if(!on)notes.push('Нет данных о лимитах. Проверьте подключение к LUKOIL.');
  else if(!visible)notes.push('Доступны лимиты на '+short(on)+'. Включите эту дату в период отчёта.');
  else {
    notes.push('Лимиты LUKOIL на '+short(on)+' · '+clock(ctx.data.synced_at)+'. Для каждой карты действуют собственные периоды. Лимиты не суммируются.');
    for(const c of ctx.data.cards||[]){
      if(ctx.carId&&(!plate||cleanPlate(c.vehicle_plate)!==plate))continue;
      for(const q of c.limits||[]){
        if(!isDieselLabel(q.fuel_type))continue;
        const unit=q.unit==='л'?'L':q.unit==='AZN'?'AZN':'';
        if(!unit)continue;
        const label=(c.vehicle_plate||'Без машины')+' · '+(/^\d{4}$/.test(c.suffix)?'•••• '+c.suffix:'Без номера');
        rows.push({key:String(rows.length),label,sub:(periods[q.period]||'Период неизвестен')+' · Дизель',
          ['limit'+unit]:q.limit_value,['used'+unit]:q.spent,['left'+unit]:q.remaining,
          pct:q.limit_value>0&&finite(q.spent)?100*q.spent/q.limit_value:null,
          vehicleId:ctx.cars.find(v=>c.vehicle_plate&&cleanPlate(v.plate)===cleanPlate(c.vehicle_plate))?.id,
          sales:[],shifts:[]});
      }
    }
    if(!rows.length)notes.unshift('Для выбранных машин LUKOIL не передал данные о лимитах.');
    if(ctx.data.fuel_error)notes.unshift('Синхронизация LUKOIL приостановлена. Отображается предыдущий снимок.');
  }
  sortRows(rows,opts);
  return {book,rows,total:{},notes};
}
// Build only one day index for each provider collection per vehicle.
// No report rows contain track points or personal locations.
function telemetry(ctx,book,opts) {
  const {from,to}=ctx;
  const rows=[],notes=[],total={};
  let machines=0;
  const vehicles=new Map((ctx.data.vehicles||[]).map(v=>[String(v.id),v]));
  for(const c of ctx.cars)if(!vehicles.has(c.id)&&c.raw?.days)vehicles.set(c.id,c.raw);
  for(const [id,v] of vehicles){
    if(ctx.carId&&id!==ctx.carId)continue;
    machines++;
    const perDay=(items,field)=>{
      const result=new Map();
      for(const row of items||[]){
        if(!row?.[field])continue;
        const d=ctx.day(row[field]);
        if(!d||d<from||d>to)continue;
        if(!result.has(d))result.set(d,[]);
        result.get(d).push(row);
      }
      return result;
    };
    const trips=perDay(v.trips,'started_at'),track=perDay(v.track,'recorded_at');
    const shifts=book.index.get(id)||[],seen=new Set();
    for(const d of v.days||[]){
      const date=d?.date;
      if(!/^\d{4}-\d\d-\d\d$/.test(date)||date<from||date>to||seen.has(date))continue;
      seen.add(date);
      const a=Date.parse(date+'T00:00:00+04:00'), b=a+dayMS;
      const matching=shifts.filter(s=>s.begin<b&&s.finish>a);
      const data=split({...d,trips:d.trips??trips.get(date),track:d.track??track.get(date),
        coverage_to:d.coverage_to??v.coverage_to},matching,id);
      const plate=book.cars.get(id)?.plate||v.plate_number||'Без номера';
      const sub=!matching.length?'Нет смен':data.estimated?'Оценка по GPS':
        Object.values(data.unassigned).some(n=>n>0)?'Частичная разбивка':'';
      const row={key:date+'/'+id,label:short(date)+' · '+plate,sub,shifts:matching,sales:[],date,
        vehicleId:id,estimated:data.estimated};
      for(const [field] of metricGroups)for(const [side] of categories){
        const val=data[side][field],k=field+'_'+side;
        row[k]=finite(val)?val/(field==='km'?1:3600):null;
        if(finite(row[k]))total[k]=(total[k]??0)+row[k];
      }
      rows.push(row);
    }
  }
  const expected=machines*(Math.round((Date.parse(to)-Date.parse(from))/dayMS)+1);
  const count=rows.filter(r=>r.estimated).length;
  const coverage={expected};
  for(const [field] of metricGroups)for(const [side] of categories){
    const key=field+'_'+side;
    coverage[key]=rows.filter(r=>finite(r[key])).length;
  }
  const missing=metricGroups.map(([k,label])=>[label,rows.filter(r=>!finite(r[k+'_total'])).length]).filter(([,n])=>n>0);
  if(expected>rows.length)notes.push('Доступно суточных отчётов GPS по машинам — '+rows.length+' из '+expected+'. Итоги относятся только к этим дням.');
  if(ctx.data.month_status==='partial')notes.push('Отчёт GPS получен частично. Покрытие отдельных показателей показано рядом с итогами.');
  if(ctx.data.month_status==='error')notes.push('Не удалось обновить отчёт GPS. Отображаются только сохранённые данные.');
  if(missing.length)notes.push('Показатели без данных отмечены прочерком и исключены из итогов. Строк с пропусками — '+missing.map(([label,n])=>label.toLowerCase()+' '+n).join(', ')+'.');
  notes.push('Суммы включают только известные значения. Покрытие по каждому показателю показано рядом с итогом.');
  if(ctx.data.month_intervals_more||ctx.data.month_intervals_incomplete)notes.push('Часть отчётов GPS за точное время смен ещё не получена. Доступные данные могут обновиться.');
  if(ctx.data.month_status==='stale')notes.push('Используется предыдущий отчёт GPS. Данные могут быть неполными.');
  notes.push('Суточные итоги GPS по Баку за доступные дни. Строк с оценками по треку или показаниям смены — '+count+'.');
  notes.push('Приоритет у отчётов GPS за точное время смен. При неполных данных учитываются только интервалы с известными границами.');
  notes.push('Без привязки остаются периоды без смен, данные без привязки ко времени и пропуски трека. Пробег вне смен сам по себе допустим.');
  notes.push('Моточасы и холостой ход показаны в формате ЧЧ:ММ:СС, в экспорте — в десятичных часах. Одного сигнала зажигания недостаточно для подтверждения работы двигателя.');
  sortRows(rows,opts);
  return {book,rows,total,notes,coverage};
}
function report(ctx,opts) {
  const book=ledger(ctx,opts.group), {from,to}=ctx;
  if(opts.group==='quota')return allowances(ctx,book,opts);
  if(opts.group==='telemetry')return telemetry(ctx,book,opts);
  const days=Math.round((Date.parse(to)-Date.parse(from))/dayMS)+1;
  const comparison=controls?.comparison(ctx)||{from:dayPlus(from,-days),to:dayPlus(from,-1),label:'Предыдущий период той же длины'};
  const prevFrom=comparison.from,prevTo=comparison.to,offset=Math.round((Date.parse(from)-Date.parse(prevFrom))/dayMS);
  const current=aggregate(ctx,book,opts,from,to);
  const old=opts.compare?aggregate(ctx,book,opts,prevFrom,prevTo):null;
  const previousFor=r=>old?.rows.get(opts.group==='day'?(r.priorKey||dayPlus(r.key,-offset)):r.key);
  const append=(a,b)=>{
    a.previous=b?.amount??(old?.complete?0:null);
    a.change=current.complete&&old.complete&&finite(a.previous)&&finite(a.amount)?(cents(a.amount)-cents(a.previous))/100:null;
    a.earlier=b||null;
  };
  if(old){
    if(['vehicle','driver','day'].includes(opts.group)){
      for(const row of old.rows.values()){
        const date=opts.group==='day',key=date?dayPlus(row.key,offset):row.key;
        if(date&&(key<from||key>to)){
          const id='previous:'+row.key;
          current.rows.set(id,{key:id,priorKey:row.key,label:short(row.key)+' · прошлый период',sub:'Нет сопоставимой даты',
            sales:[],shifts:[],...metrics({sales:[],shifts:[]},false)});
          continue;
        }
        if(!current.rows.has(key))current.rows.set(key,{key,label:date?short(key):row.label,sub:row.sub,
          sales:[],shifts:[],...metrics({sales:[],shifts:[]},current.complete)});
      }
      for(const r of current.rows.values())append(r,previousFor(r));
    }
    append(current.total,old.total);
  }
  const notes=[];
  if(ctx.data.binding_status==='pending')notes.push('Сопоставляем чеки с автомобилями. Распределение и суммы по машинам предварительные.');
  if(!book.ready)notes.push(ctx.data.fuel_status==='loading'?'Получаем данные LUKOIL. Суммы ещё не рассчитаны.':ctx.data.fuel_error?'LUKOIL недоступен; сохранённой выгрузки нет.':'Нет отчёта LUKOIL. Суммы и объёмы топлива недоступны.');
  else {
    if(book.imported)notes.push('В расчёт вошли только строки загруженного отчёта. Полнота периода неизвестна.');
    else if(coverageFor(ctx,from,to).partial||(old&&coverageFor(ctx,prevFrom,prevTo).partial))notes.push('Выбранный период выходит за доступные даты LUKOIL. Суммы могут быть неполными.');
    else if(!current.complete||(old&&!old.complete))notes.push('Полнота выписки LUKOIL за выбранные даты не подтверждена. Показаны только доступные операции.');
    if(ctx.data.fuel_error)notes.push('LUKOIL не обновился. Показана последняя полученная выгрузка.');
    if(ctx.data.skipped>0)notes.push('Строк пропущено при чтении LUKOIL — '+ctx.data.skipped+'.');
    notes.push('Покупки LUKOIL без возвратов. Купленные литры не отражают фактический расход двигателя.');
  }
  if(opts.cols.includes('unit')||opts.cols.includes('per100'))notes.push('Покупки на км — это чеки LUKOIL, а не расход двигателя. Делим их только на пробег тех же закрытых, согласованных и сверенных с GPS смен. Прочерк означает, что период не завершён, неполна выписка, не сверены смены или есть покупки без однозначной связи.');
  if(opts.cols.some(k=>['plannedIn','plannedOut','noPlan'].includes(k))){
    notes.push('Чеки в графике и вне графика отнесены по времени покупки, а не по наличию записи смены. Чеки без графика показаны отдельно; ноль в графе означает отсутствие отнесённых чеков, а не доказанное отсутствие затрат.');
    if(current.total.sales.some(s=>s.provisional))notes.push('Часть покупок классифицирована по расчётным окнам, а не подтверждённому графику.');
    if(schedule.options(ctx).scenario)notes.push('Сценарий для неустановленных окон: '+ctx.scheduleScenario.start+'–'+ctx.scheduleScenario.end+' Баку, '+span(ctx.scheduleScenario.from,ctx.scheduleScenario.to)+'. Это не подтверждённый график.');
  }
  if(opts.group!=='sale')notes.push('Смены учтены по дате начала, покупки по дате операции в Баку. Для расчёта пробега нужны закрытые смены.');
  if(opts.cols.some(v=>['gps','delta','covered','grade','deviation','coverage'].includes(v))){
    notes.push('Одометр минус GPS. Модуль разницы делится на пробег GPS. До 3% — норма, свыше 3% — внимание, свыше 5% — высокое, свыше 7% — критично.');
    notes.push('Сверено '+current.total.covered+' из '+current.total.closed+'. При покрытии от 90% до неполных 100% результат оценочный, ниже 90% нужна проверка. Нулевой GPS не даёт процента.');
    notes.push('Для нескольких смен показаны сумма разниц со знаком, наибольшая степень расхождения и минимальное известное покрытие.');
  }
  if(opts.cols.includes('gap'))notes.push('Между сменами учитывается разница одометров при открытии следующей смены. Личный пробег допустим.');
  if(opts.group==='driver'||opts.driver||opts.cols.includes('unmatched'))notes.push('Покупка связана с водителем только при совпадении машины и времени одной смены. Без смены — связь не установлена.');
  if(old)notes.push(comparison.label+' · '+span(prevFrom,prevTo)+'.');
  const rows=[...current.rows.values()];
  sortRows(rows,opts);
  return {...current,rows,notes,book,prevFrom,prevTo};
}
function sortRows(rows,opts){
  const key=opts.sort;
  rows.sort((a,b)=>{
    if(key==='label'){
      const date=['day','telemetry'].includes(opts.group)?a.key.localeCompare(b.key):opts.group==='sale'?a.sales[0].occurred_at.localeCompare(b.sales[0].occurred_at):
        opts.group==='shift'?(a.shifts[0]?.begin||0)-(b.shifts[0]?.begin||0):a.label.localeCompare(b.label,'ru',{numeric:true});
      return opts.dir*date;
    }
    if(key==='grade')return opts.dir*(levels.indexOf(a.level)-levels.indexOf(b.level));
    if(!finite(a[key]))return finite(b[key])?1:0;
    return !finite(b[key])?-1:opts.dir*(a[key]-b[key]);
  });
}
const heading=k=>columns[k][0]+(columns[k][1]?', '+columns[k][1]:'');
const badge=s=>'<span class="rp-grade rp-'+(s.level||'unknown')+'">'+esc(s.grade||'—')+'</span>';
function duration(hours){
  if(!finite(hours))return '—';
  const s=Math.round(hours*3600);
  return [Math.floor(s/3600),Math.floor(s/60)%60,s%60].map(n=>String(n).padStart(2,'0')).join(':');
}
function displayed(row,k){
  if(k==='grade')return badge(row);
  if(columns[k][2]===4)return duration(row[k]);
  if(k==='deviation'&&finite(row[k])){
    for(const edge of [0,3,5,7])if(row[k]>edge&&row[k]-edge<0.005)return edge?'&gt;'+edge:'&lt;0,01';
  }
  return (['change','delta'].includes(k)&&row[k]>0?'+':'')+format(row[k],columns[k][2]);
}
const lineName=r=>r.label+(r.sub?' · '+r.sub:'');
function matrix(ctx,opts,view) {
  // Preserve the actual percentage at the boundaries (3.001% must not
  // become a normal-looking 3.00% in either printed or numeric exports).
  const precision=k=>k==='deviation'?9:columns[k][2];
  const values=r=>opts.cols.map(k=>k==='grade'?r.grade||null:finite(r[k])?Number(r[k].toFixed(precision(k))):null);
  const scope=[span(ctx.from,ctx.to)+' · Баку'+(ctx.to===ctx.today?' · текущий день не закрыт':''),view.book.cars.get(ctx.carId)?.plate||(ctx.carId?'Выбранная машина':'Весь парк'),...(['quota','telemetry'].includes(opts.group)?[]:[view.book.drivers.get(opts.driver)||'Все водители'])].join('   /   ');
  const exportNotes=[...view.notes];
  if(view.book.ready&&Number.isFinite(Date.parse(ctx.data.synced_at)))exportNotes.push('Отчёт LUKOIL обновлён '+ctx.day(ctx.data.synced_at)+' в '+clock(ctx.data.synced_at)+' · Баку.');
  if(opts.group==='quota')exportNotes.push('Лимиты — состояние на момент доступной выгрузки, не оборот за выбранные даты.');
  return {title:groups[opts.group],scope,headers:[labels[opts.group],...opts.cols.map(heading)],decimals:opts.cols.map(precision),
    rows:view.rows.map(r=>[lineName(r),...values(r)]),totals:opts.group==='quota'?['Лимиты показаны по отдельности']:['Итого',...values(view.total)],notes:exportNotes};
}
function paper(data){
  const parts=[];
  for(let i=1;i<data.headers.length;i+=6){
    const tr=(row,th='td')=>'<tr><'+th+'>'+esc(row[0])+'</'+th+'>'+row.slice(i,i+6).map((v,n)=>'<'+th+'>'+
      (typeof v==='string'?esc(v):format(v,data.decimals?.[i+n-1]??2))+'</'+th+'>').join('')+'</tr>';
    parts.push('<section><header><img src="/dewalla.svg" width="32" height="32" alt="">Dewalla Fleet <small>'+esc(data.scope)+'</small></header>'+
      '<h2>'+esc(data.title)+'</h2><table><thead>'+tr(data.headers,'th')+'</thead><tbody>'+data.rows.map(r=>tr(r)).join('')+
      tr(data.totals,'th')+'</tbody></table><footer>'+data.notes.map(n=>'<p>'+esc(n)+'</p>').join('')+'</footer></section>');
  }
  return parts.join('');
}
function printReport(data) {
  const node=document.createElement('article');
  node.className='rp-paper';
  node.innerHTML=paper(data);
  document.body.append(node);
  document.body.classList.add('rp-printing');
  function done(){
    document.body.classList.remove('rp-printing');
    node.remove();
    host.removeEventListener('afterprint',done);
  }
  host.addEventListener('afterprint',done);
  try{host.print()}catch(err){done();throw err}
  return done;
}
function download(data,day) {
  const el=document.createElement('a'),url=URL.createObjectURL(workbook(data));
  el.download='Dewalla-Fleet-'+day+'.xlsx';
  el.href=url;document.body.appendChild(el);
  el.click();el.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
}
function dropdown(label,key,list,selected) {
  return '<label class="rp-control"><small>'+esc(label)+'</small><select aria-label="'+esc(label)+'" data-rp-change="'+key+'">'+
    list.map(([v,l])=>'<option value="'+esc(v)+'"'+(String(v)===String(selected)?' selected':'')+'>'+esc(l)+'</option>').join('')+'</select></label>';
}
const presetBase=(p,driver='')=>({group:p.group,cols:[...p.cols],driver,compare:false,
  sort:['sale','day','shift','telemetry'].includes(p.group)?'label':p.cols[0],dir:-1});
const read=(storage,key,fallback)=>{try{return JSON.parse(host[storage].getItem(key))||fallback}catch{return fallback}};
const store=(storage,key,v)=>{try{host[storage].setItem(key,JSON.stringify(v));return true}catch{return false}};
function clean(v,ctx) {
  const group=Object.hasOwn(groups,v?.group)?v.group:'vehicle';
  const cols=[...new Set((Array.isArray(v?.cols)?v.cols:[]).filter(k=>Object.hasOwn(columns,k)&&allowed(k,group)))];
  if(!cols.length)cols.push(...(group==='quota'?Object.keys(limitCols):group==='telemetry'?Object.keys(gpsCols):['amount']));
  const compare=allowed('previous',group)&&(!!v?.compare||cols.includes('previous')||cols.includes('change'));
  if(compare)for(const k of ['previous','change'])if(!cols.includes(k))cols.push(k);
  return {group,cols,driver:!['quota','telemetry'].includes(group)&&(ctx.crew?.drivers||[]).some(d=>d.id===v?.driver)?v.driver:'',compare,
    sort:cols.includes(v?.sort)||v?.sort==='label'?v.sort:'label',dir:v?.dir===1?1:-1};
}
function spark(ctx,view,key) {
  const n=Math.round((Date.parse(ctx.to)-Date.parse(ctx.from))/dayMS)+1;
  const count=Math.max(1,Math.min(n,40));
  const slices=Array.from({length:count},()=>null);
  const sales=key==='amount'||key==='liters';
  for(const item of sales?view.total.sales:view.total.shifts){
    const v=sales?item[key==='amount'?'amount_azn':'liters']:key==='closed'?(item.end?1:null):km(item);
    const i=Math.floor((Date.parse(item.day)-Date.parse(ctx.from))/dayMS*count/n);
    if(finite(v))slices[i]=(slices[i]||0)+v;
  }
  const max=Math.max(0,...slices);
  if(!max)return '';
  return '<span class="rp-spark" aria-hidden="true">'+slices.map((v,i)=>{
    const a=dayPlus(ctx.from,Math.ceil(i*n/count)),b=dayPlus(ctx.from,Math.ceil((i+1)*n/count)-1);
    const hint=span(a,b)+' · '+format(v,columns[key][2])+' '+columns[key][1];
    return '<i title="'+esc(hint)+'" style="--v:'+(v?Math.max(4,Math.min(100,v/max*100))+'%':'0%')+'"></i>';
  }).join('')+'</span>';
}
function splitVisual(total,coverage){
  const countNote=key=>{
    const n=coverage?.[key],all=coverage?.expected;
    return Number.isFinite(n)&&Number.isFinite(all)&&all>0&&n<all?
      '<small class="rp-coverage">Данные по '+n+' из '+all+' дневных отчётов</small>':'';
  };
  return '<div class="rp-distribution a-panel">'+metricGroups.map(([field,name,unit])=>{
    const all=total[field+'_total'];
    const values=categories.slice(0,3).map(([k,label])=>({label,k,n:total[field+'_'+k]}));
    const val=v=>field==='km'?format(v,1)+(finite(v)?' км':''):duration(v);
    const bars=values.map(({n,k})=>'<i class="rp-band-'+k+'" style="width:'+(all>0&&n>0?Math.min(100,n*100/all):0)+'%"></i>').join('');
    return '<div><small>'+name+'</small><strong>'+val(all)+'</strong>'+countNote(field+'_total')+'<div class="rp-rail" aria-hidden="true">'+bars+'</div>'+
      values.map(({label,k,n})=>'<div class="rp-line-metric"><i class="rp-band-'+k+'"></i>'+label+countNote(field+'_'+k)+'<b>'+val(n)+'</b></div>').join('')+'</div>';
  }).join('')+'</div>';
}
function reconciliation(total){
  const closed=total.shifts.filter(s=>s.end);
  if(!closed.length)return '';
  const counts={normal:0,attention:0,high:0,critical:0,unknown:0};
  for(const s of closed)counts[checkShift(s).level]++;
  const grades=[['normal','Норма до 3%'],['attention','Свыше 3% до 5%'],['high','Свыше 5% до 7%'],['critical','Свыше 7%'],['unknown','Нужна проверка']];
  return '<div class="a-panel rp-levels"><div><strong>Сверка пробега</strong><small>Закрыто смен · '+closed.length+'</small></div>'+
    grades.map(([level,label])=>'<div class="rp-'+level+'"><b>'+counts[level]+'</b><small>'+label+'</small></div>').join('')+'</div>';
}
function summary(ctx,view,opts){
  if(opts.group==='telemetry')return splitVisual(view.total,view.coverage);
  const stats=(opts.group==='sale'?['amount','liters','price','receipts']:['amount','liters','work','closed']);
  return '<div class="rp-summary a-panel">'+stats.map(k=>{
    const col=columns[k],total=view.total,old=total.earlier;
    const change=opts.compare&&finite(total[k])&&finite(old?.[k])?(total[k]-old[k]):null;
    const delta=finite(change)?(change>0?'+':'')+format(change,col[2])+' '+col[1]:'—';
    const detail=opts.compare?'<small>'+esc(delta)+' к пред. периоду</small>':'';
    return '<div class="rp-stat"><span>'+esc(col[0])+'</span><strong>'+displayed(total,k)+(finite(total[k])?' <em>'+col[1]+'</em>':'')+'</strong>'+
      detail+(['price','receipts'].includes(k)?'':spark(ctx,view,k))+'</div>';
  }).join('')+'</div>'+(opts.cols.includes('grade')?reconciliation(view.total):'');
}
const pageSize=30,positions=new Map();
function mount(root,ctx) {
  const key='dw-reports-2.'+(ctx.crew?.userId||'local'), tab=key+'.current';
  const direct=ctx.params?.get?.('report');
  const keys=['expenses','distance','check','receipts','cards','gps'];
  let advanced=/^table-[02345]$/.test(direct),onlyUnlinked=direct==='unlinked',topic=advanced?Number(direct.slice(-1)):onlyUnlinked?3:Math.max(0,keys.indexOf(direct));
  let opts=clean(advanced?read('sessionStorage',tab+'.'+topic,presetBase(presets[topic])):presetBase(presets[topic]),ctx);
  let saved=read('localStorage',key,[]);
  saved=Array.isArray(saved)?saved.filter(p=>typeof p?.name==='string'&&Array.isArray(p?.cols)).slice(0,20):[];
  let page=0,expanded=null,view=null,edit='',pageRecords=25,cancelPrint=()=>{};
  let lastQuery='',lastSort='',lastOptions='';
  const scope=()=>JSON.stringify([key,advanced,onlyUnlinked,ctx.from,ctx.to,ctx.carId,opts.group,opts.driver,opts.sort,opts.dir,opts.compare]);
  let restore=positions.get(scope())||null;
  function remember(){
    if(!view?.rows.length)return;
    const k=scope();
    positions.delete(k);
    positions.set(k,{page,row:view.rows[expanded]?.key,records:pageRecords,sx:root.querySelector('.rp-scroll')?.scrollLeft||0});
    if(positions.size>24)positions.delete(positions.keys().next().value);
  }
  const icon=(name,size=18)=>ctx.icon?.(name,size)||'';
  const action=(act,label,ic,cls='',attrs='')=>'<button type="button" class="a-btn '+cls+'" data-rp="'+act+'" '+attrs+'>'+(ic?icon(ic):'')+esc(label)+'</button>';
  const allOpts=()=>[...presets,...saved];
  function active(){
    const a=allOpts();
    for(let i=a.length-1;i>=0;i--){
      const p=clean(a[i],ctx);
      if(p.group===opts.group&&p.cols.join()===opts.cols.join()&&p.compare===opts.compare)return i;
    }
    return -1;
  }
  function editor(){
    if(!edit)return '';
    const back=action('cancel','Отмена');
    if(edit==='save'){
      return '<form class="rp-editor rp-save" data-form="save"><label><span>Название отчёта</span>'+
        '<input type="text" name="name" class="a-field" maxlength="48" autocomplete="off" placeholder="Например, расходы по дням" required></label>'+
        '<span class="rp-fill">На этом устройстве сохранятся группировка, показатели и сортировка. Даты выбираются отдельно.</span>'+
        back+'<button type="submit" class="a-btn primary">Сохранить</button></form>';
    }
    if(edit==='templates'){
      return '<div class="rp-editor"><b>Мои отчёты</b>'+saved.map((s,i)=>'<div class="rp-template">'+action('apply:'+i,s.name,'bookmark')+
        action('delete:'+i,'Удалить','trash-2')+'</div>').join('')+action('cancel','Закрыть')+'</div>';
    }
    return '<form class="rp-editor" data-form="cols"><div class="rp-checks">'+Object.keys(columns).filter(k=>allowed(k,opts.group)&&!['previous','change'].includes(k)).map(k=>
      '<label><input type="checkbox" name="cols" value="'+k+'" '+(opts.cols.includes(k)?'checked':'')+'>'+heading(k)+'</label>').join('')+
      '</div><div class="rp-flex">'+action('all','Выбрать все')+'<span class="rp-fill"></span>'+back+'<button class="a-btn primary" type="submit">Применить</button></div></form>';
  }
  function toolbar(){
    const choices=allOpts().map((p,i)=>[i,p.name]),index=active();
    if(index<0)choices.unshift([-1,'Свой отчёт']);
    const drivers=[['','Все водители'],...(ctx.crew?.drivers||[]).map(d=>[d.id,d.name])];
    return '<div class="rp-config a-panel"><div class="rp-flex rp-head">'+
      dropdown('Вид отчёта','preset',choices,index)+dropdown('Показать по','group',Object.entries(groups),opts.group)+
      (opts.group==='quota'?'<span class="rp-fill">Источник · кабинет LUKOIL</span>':opts.group==='telemetry'?'<span class="rp-fill">Источник · ГЛОНАССсофт</span>':dropdown('Водитель','driver',drivers,opts.driver))+'</div><div class="rp-flex rp-actions">'+
      action('columns','Показатели · '+opts.cols.length,'columns-3','','aria-expanded="'+(edit==='cols')+'"')+
      (allowed('previous',opts.group)?action('compare','Сравнить','git-compare-arrows',opts.compare?'rp-on':'','aria-pressed="'+opts.compare+'"'):'')+
      action('save','Сохранить вид','bookmark')+(saved.length?action('templates','Мои отчёты','folder'):'')+
      '<span class="rp-fill"></span>'+action('pdf','PDF','printer','','title="Печать текущего отчёта за '+esc(span(ctx.from,ctx.to))+'" '+(view.rows.length?'':'disabled'))+
      action('xlsx','Excel','sheet','primary','title="Скачать текущий отчёт за '+esc(span(ctx.from,ctx.to))+'" '+(view.rows.length?'':'disabled'))+'</div>'+editor()+'</div>';
  }
  function detail(r,i) {
    const data=view.book;
    if(opts.group==='quota')return '<tr class="rp-expand"><td colspan="'+(opts.cols.length+1)+'"><div class="rp-inside"><div class="rp-flex"><b>'+
      esc(lineName(r))+'</b><span class="rp-fill"></span>'+action('limits','Открыть лимиты','fuel','','data-id="'+esc(r.vehicleId||'')+'"')+'</div></div></td></tr>';
    if(opts.group==='telemetry'){
      const calls=r.shifts.map(s=>action('shift',clock(s.start.at)+' · '+(data.drivers.get(s.driverId)||'Открыть смену'),'camera','','data-id="'+esc(s.id)+'" data-at="'+esc(s.day)+'"')).join('');
      return '<tr class="rp-expand"><td colspan="'+(opts.cols.length+1)+'"><div class="rp-inside"><div class="rp-flex"><b>'+esc(lineName(r))+'</b>'+
        '<span class="rp-fill"></span>'+calls+action('route','Открыть маршрут','map','','data-id="'+esc(r.vehicleId)+'" data-at="'+esc(r.date)+'"')+
        action('vehicle','Карточка машины','car','','data-id="'+esc(r.vehicleId)+'"')+
        action('row:'+i,'Свернуть','chevron-up')+'</div>'+splitVisual(r)+'</div></td></tr>';
    }
    const detailRow=(t,old)=>'<button type="button" class="rp-event" data-rp="receipt" data-id="'+esc(t.id)+'" data-at="'+esc(t.day)+'" data-old="'+old+'">'+
      icon('fuel')+'<span><b>'+esc(short(t.day)+' · '+clock(t.occurred_at)+' · '+(t.station||'АЗС не указана'))+'</b><small>'+esc((data.cars.get(t.vehicleId)?.plate||t.vehicle_plate||'Без машины')+
      ' · '+(t.link&&!t.link.inferred?(data.drivers.get(t.driverId)||'Без водителя'):host.AtlasFuel?.shiftLabel?.(t.classification)||(t.link?.inferred?'График '+t.link.scheduleLabel+' · смена не зарегистрирована':'Без смены'))+' · '+t.reasonLabel+' · '+format(t.liters)+' л')+'</small></span><strong>'+esc(ctx.money(t.amount_azn))+'</strong></button>';
    const linkShift=(s,old)=>'<button type="button" class="rp-event" data-rp="shift" data-id="'+esc(s.id)+'" data-at="'+esc(s.day)+'" data-old="'+old+'">'+
      icon('camera')+'<span><b>'+esc(short(s.day)+' · '+clock(s.start.at)+' – '+(s.end?clock(s.end.at):'сейчас')+' · '+(data.cars.get(s.vehicleId)?.plate||''))+'</b>'+
      '<small>'+esc((data.drivers.get(s.driverId)||'Без водителя')+' · '+(photoMatch(s)?'Пробег совпал':statuses[s.status]||'')+' · Фото одометра')+'</small></span>'+(s.end?badge(checks([s])):'')+'<strong>'+format(km(s),1)+' км</strong></button>';
    function events(row,old) {
      const inferred=[...new Set(row.sales.map(s=>s.link).filter(s=>s?.inferred))];
      const shifts=row.shifts.length?row.shifts:[...new Set(row.sales.map(s=>s.link).filter(s=>s&&!s.inferred))];
      const n=Math.max(shifts.length,row.sales.length);
      const list=(name,items,render)=>items.length?'<div><h4>'+name+' · '+items.length+'</h4>'+items.slice(0,pageRecords).map(t=>render(t,old)).join('')+'</div>':'';
      const schedule=inferred.length?'<p class="rp-schedule-context">График на дату: '+esc([...new Set(inferred.map(x=>x.scheduleLabel))].join(', '))+' · записи смены в панели нет.</p>':'';
      return '<div class="rp-detail-grid">'+list('Покупки',row.sales,detailRow)+list('Смены',shifts,linkShift)+'</div>'+schedule+
        (n>pageRecords?action('more','Показать ещё'):'');
    }
    return '<tr class="rp-expand"><td colspan="'+(opts.cols.length+1)+'"><div class="rp-inside">'+
      '<div class="rp-flex"><b>'+esc(lineName(r))+'</b><span class="rp-fill"></span>'+
      (opts.group==='vehicle'&&r.key?action('vehicle','Карточка машины','car','','data-id="'+esc(r.key)+'"'):'')+
      action('row:'+i,'Свернуть','chevron-up')+'</div>'+events(r,false)+
      (r.earlier?'<h4>Предыдущий период</h4>'+events(r.earlier,true):'')+
      '</div></td></tr>';
  }
  function changeMode(index,wide){
    advanced=wide;topic=index;
    const base=presetBase(presets[index]);
    opts=clean(wide?read('sessionStorage',tab+'.'+index,base):base,ctx);
    if(host.history&&host.location){
      const url=new URL(host.location.href);
      url.searchParams.set('report',wide?'table-'+index:onlyUnlinked?'unlinked':keys[index]);
      host.history.replaceState(host.history.state,'',url);
      ctx.params?.set?.('report',url.searchParams.get('report'));
    }
    lastOptions='';reset();
  }
  function modes(){
    const choices=[[0,'Расходы','wallet'],[3,'Заправки','fuel'],[2,'Пробег','gauge'],[5,'GPS','map'],[4,'Карты','credit-card']];
    return '<div class="rp-switch"><nav aria-label="Что показать">'+choices.map(([i,title,img])=>
      '<button data-rp="topic:'+i+'" aria-pressed="'+(!advanced&&topic===i)+'">'+icon(img,18)+title+'</button>').join('')+
      '</nav>'+action('mode',advanced?'К сводке':'Таблица и настройки',advanced?'chart-pie':'table-2','rp-toggle')+'</div>';
  }
  function overview(){
    const {rows,book}=view;
    const t=onlyUnlinked?metrics({sales:view.total.sales.filter(x=>!x.link),shifts:[]},book.ready):view.total;
    const value=(r,key)=>finite(r[key])?displayed(r,key)+(columns[key][1]&&columns[key][2]!==4?' '+columns[key][1]:''):'—';
    const stat=(label,v)=>'<span><small>'+label+'</small><b>'+v+'</b></span>';
    const gps=topic===5,shifts=topic===2,limits=topic===4,sales=topic===3;
    const empty=(title,text,buttons)=>'<div class="a-panel rp-empty">'+icon(gps?'route':shifts?'camera':limits?'credit-card':'fuel',32)+'<h2>'+title+'</h2><p>'+esc(text)+'</p><div class="rp-flex">'+buttons+'</div></div>';
    if(onlyUnlinked&&ctx.data.binding_status==='pending')return empty('Сверяем операции','Список чеков без смены появится после сопоставления.',action('topic:3','Все заправки','fuel'));
    if(!book.ready&&ctx.data.fuel_status==='loading'&&!gps&&!shifts&&!limits)
      return empty('Загружаем данные LUKOIL','Суммы пока не рассчитаны. Пробег можно посмотреть отдельно.',action('topic:2','Пробег','gauge'));
    if(!rows.length){
      if(onlyUnlinked)return empty(coverageFor(ctx,ctx.from,ctx.to).incomplete?'Полнота выписки не подтверждена':'Нет заправок без смены','Посмотрите все чеки за выбранный период.',action('topic:3','Все заправки','fuel'));
      if(gps)return table();
      if(limits)return empty('Нет данных по картам',view.notes[0],action('fuel','Открыть топливо','fuel'));
      if(shifts)return empty('Смен за эти даты нет','Для сравнения нужны фото в начале и конце смены. Пробег по трекеру можно посмотреть отдельно.',action('topic:5','Посмотреть GPS','map')+action('shifts','К сменам','clock'));
      return empty(!book.ready?(ctx.data.fuel_status==='loading'?'Загружаем заправки':'Ждём данные LUKOIL'):coverageFor(ctx,ctx.from,ctx.to).incomplete?'Полнота выписки не подтверждена':'Нет заправок за этот период',book.ready?'Проверьте даты и выбранную машину.':ctx.data.fuel_error?'Источник недоступен, сохранённой выгрузки нет.':'Подключите LUKOIL или загрузите выписку в разделе «Топливо».',action('fuel','Открыть топливо','fuel')+action('topic:5','Посмотреть GPS','map'));
    }
    const partial=ctx.data.binding_status==='pending'||book.imported||ctx.data.fuel_error||ctx.data.skipped>0||coverageFor(ctx,ctx.from,ctx.to).incomplete;
    function windowSummary(){
      const by=afterHoursFuel(ctx,book),g=by.fleet;
      if(by.pending)return '<p class="rp-explain">Сверяем чеки: разбивка по рабочему окну пока не готова.</p>';
      const rows=[['in','В графике'],['out','Вне графика'],['unknown','Не определено']].map(([k,label])=>{
        const x=g[k],visible=!!x.count||by.complete,amt=visible?format(x.amount)+' ₼':'—';
        return '<button type="button" class="rp-event" data-rp="work-window" data-window="'+k+'">'+icon('fuel')+
          '<span><b>'+label+'</b><small>'+(visible?x.count+' чеков · '+format(x.liters)+' л':'Полнота не подтверждена')+(x.provisionalCount?' · по расчёту: '+x.provisionalCount:'')+'</small></span><strong>'+amt+'</strong></button>';
      }).join('');
      return '<section class="a-panel rp-story"><h2>Когда покупали топливо</h2><small>'+esc(span(ctx.from,ctx.to))+' · Баку</small>'+
        (by.assumption?'<p>Сценарий '+esc(by.assumption.start+'–'+by.assumption.end)+': не подтверждённый график.</p>':'')+rows+
        '<p class="rp-explain">Это чеки LUKOIL по времени покупки, не расход двигателя. Выбери строку, чтобы увидеть чеки.'+
        (g.unknown.count?' Чеки без графика не входят в суммы в графике и вне графика.':'')+
        (by.unassignedInPeriod&&ctx.carId?' Часть покупок парка ещё не отнесена к машине.':'')+
        (!by.complete?' Выписка за период неполная.':'')+'</p></section>';
    }
    let intro='',caption='';
    if(gps){
      caption='По дням и машинам';
      intro='<h2>GPS по сменам</h2><p class="rp-explain">Пробег, моточасы и холостой ход по доступным данным GPS.</p>'+
        splitVisual(t,view.coverage)+'<small>'+esc(view.notes[0])+'</small>';
    }else if(limits){
      caption='Остатки по картам';
      intro='<p class="rp-explain">'+esc(view.notes[0])+'</p>';
    }else if(shifts){
      caption='Пробег по сменам';
      const closed=t.shifts.filter(s=>s.end),ok=closed.filter(s=>checkShift(s).level==='normal').length;
      const lack=closed.filter(s=>checkShift(s).level==='unknown').length;
      intro='<section class="a-panel rp-hero"><div><small>Согласованный пробег, подтверждённый GPS</small><strong>'+ (finite(t.verifiedWork)?format(t.verifiedWork,1)+' км':'—')+'</strong><p>Подтверждено смен: '+t.verifiedCount+' из '+closed.length+'</p></div><div class="rp-facts">'+
        stat('Заявлено по одометру',value(t,'work'))+stat('Расхождение больше 3%',closed.length-ok-lack)+stat('Мало данных',lack)+'</div></section>'+
        '<p class="rp-explain">Сравниваем пробег за каждую смену с GPS. Если трекер записал меньше 90% времени, оставляем смену для проверки.</p>';
    }else{
      caption=onlyUnlinked?'Чеки без смены':sales?'Чеки LUKOIL':'По машинам';
      intro=!book.ready?empty('Ждём данные о топливе','Пробег за смены уже доступен.',action('topic:2','Пробег','gauge')+action('fuel','К топливу','fuel')):
        '<section class="a-panel rp-hero"><div><small>'+(onlyUnlinked?'Покупки без совпадения со сменой':'Покупки топлива')+'</small><strong>'+value(t,'amount')+'</strong>'+(onlyUnlinked?'':spark(ctx,view,'amount'))+'</div><div class="rp-facts">'+
        stat('Заправлено',value(t,'liters'))+stat('Цена за литр',value(t,'price'))+stat('Заправок',value(t,'receipts'))+'</div></section>'+
        (partial?'<p class="rp-explain">'+esc(view.notes[0])+'</p>':'')+
        (!onlyUnlinked&&t.unmatched>0?'<button class="rp-unlinked" data-rp="unlinked">'+icon('circle-alert',19)+'<span><b>'+value(t,'unmatched')+' без смены</b><small>Не удалось связать чек с одной сменой. Посмотреть заправки</small></span>'+icon('chevron-right')+'</button>':'');
    }
    if(topic===0&&book.ready&&!onlyUnlinked)intro+=windowSummary();
    const list=onlyUnlinked?rows.filter(r=>r.sales.some(x=>!x.link)):rows;
    const pages=Math.ceil(list.length/pageSize);
    page=Math.min(page,Math.max(0,pages-1));
    const cards=list.slice(page*pageSize,page*pageSize+pageSize).map((r,n)=>{
      const i=onlyUnlinked?rows.indexOf(r):page*pageSize+n,on=expanded===i;
      const unit=Object.hasOwn(r,'limitAZN')?'AZN':'L';
      const title=gps?'km_total':limits?'left'+unit:shifts?'work':'amount';
      const pct=limits?r.pct:topic===0&&t.amount>0?100*r.amount/t.amount:null;
      const facts=limits?stat('Лимит',value(r,'limit'+unit))+stat('Потрачено',value(r,'used'+unit)):
        gps?stat('На смене',value(r,'km_inside'))+stat('Вне смен',value(r,'km_outside'))+stat('Без привязки',value(r,'km_unassigned')):
        shifts?stat('По GPS',value(r,'gps'))+stat('Разница',value(r,'delta'))+stat('Проверка',r.grade?badge(r):'—'):
        stat('Заправлено',value(r,'liters'))+(sales?stat('Цена за литр',value(r,'price'))+stat('Смена',r.sales[0]?.link?.inferred?'График · записи нет':r.sales[0]?.link?'Зарегистрирована':'Не найдена'):stat('Заправок',value(r,'receipts'))+stat('Подтверждённый пробег',value(r,'verifiedWork')));
      return '<article class="a-panel rp-story"><button data-rp="row:'+i+'" aria-expanded="'+on+'"><span class="rp-story-title"><span><b>'+esc(r.label)+'</b><small>'+esc(r.sub)+'</small></span><strong>'+(limits?'Осталось ':'')+value(r,title)+'</strong>'+icon(on?'chevron-up':'chevron-down')+'</span>'+
       (finite(pct)?'<span class="rp-meter"><i style="width:'+Math.max(0,Math.min(pct,100))+'%"></i></span>':'')+
       '<span class="rp-facts">'+facts+'</span></button>'+
       (on?detail(r,i).replace(/^<tr[^>]*><td[^>]*>/,'').replace(/<\/td><\/tr>$/,''):'')+'</article>';
    }).join('');
    return intro+'<div class="rp-flex"><h2>'+caption+' · '+list.length+'</h2><span class="rp-fill"></span>'+
      (onlyUnlinked?action('topic:3','Все заправки','x'):'')+'</div>'+cards+
      (pages>1?'<div class="rp-flex">'+action('prev','Назад',null,'',page?'':'disabled')+'<small>'+(page+1)+' / '+pages+'</small>'+action('next','Далее',null,'',page+1>=pages?'disabled':'')+'</div>':'')+
      (onlyUnlinked?'':'<div class="rp-flex rp-export"><small>Скачать · '+esc(span(ctx.from,ctx.to))+' · Баку</small>'+action('pdf','PDF','printer')+action('xlsx','Excel','sheet')+'</div>');
  }
  function table(){
    const {rows,total}=view;
    if(!rows.length&&opts.group==='telemetry')return '<div class="rp-empty a-panel">'+icon('clock',32)+'<h2>'+
      (ctx.data.month_status==='loading'?'Загружаем отчёты GPS':'Нет суточных отчётов GPS')+'</h2><p>Проверьте выбранные даты и подключение к ГЛОНАССсофт. История суточных показателей охватывает последние 30 дней.</p>'+
      action('settings','Подключения','settings')+'</div>';
    if(!rows.length&&ctx.data.fuel_status==='loading')return '<div class="rp-empty a-panel" role="status">'+icon('clock',32)+'<h2>Загружаем данные LUKOIL</h2></div>';
    if(!rows.length&&opts.group==='quota')return '<div class="rp-empty a-panel">'+icon('fuel',32)+'<h2>Нет снимка квот за этот период</h2>'+action('fuel','Открыть топливо','fuel')+'</div>';
    if(!rows.length)return '<div class="rp-empty a-panel">'+icon('files',32)+'<h2>Нет записей за выбранный период</h2>'+
      '<p>Измените даты или фильтры. Для расчётов нужны смены или операции LUKOIL.</p><div class="rp-flex">'+
      action('fuel','Открыть топливо','fuel')+action('shifts','Открыть смены','clock')+'</div></div>';
    const pages=Math.ceil(rows.length/pageSize);
    page=Math.min(page,pages-1);
    const headings=['label',...opts.cols].map(k=>{
      const sorted=k===opts.sort, dir=opts.dir===1?'ascending':'descending';
      const text=k==='label'?labels[opts.group]:columns[k][2]===4?columns[k][0]:heading(k);
      return '<th scope="col" aria-sort="'+(sorted?dir:'none')+'"><button type="button" data-rp="sort:'+k+'">'+esc(text)+
      (sorted?icon(opts.dir===1?'chevron-up':'chevron-down',15):'')+'</button></th>';
    }).join('');
    const max=rows.reduce((m,r)=>Math.max(m,r.amount||0),1);
    const cells=r=>opts.cols.map(k=>'<td>'+(k==='pct'&&r.pct>0?'<i style="--w:'+Math.min(100,r.pct)+'%"></i>':k==='amount'&&r.amount>0?'<i style="--w:'+(100*r.amount/max)+'%"></i>':'')+displayed(r,k)+'</td>').join('');
    const body=rows.slice(page*pageSize,page*pageSize+pageSize).map((r,n)=>{
      const i=page*pageSize+n, on=i===expanded;
      return '<tr class="rp-line" data-rp="row:'+i+'" data-active="'+on+'"><th scope="row"><button type="button" data-rp="row:'+i+'" aria-expanded="'+on+'">'+
        icon(on?'chevron-up':'chevron-down',16)+'<span>'+esc(r.label)+(r.sub?'<small>'+esc(r.sub)+'</small>':'')+'</span></button></th>'+cells(r)+'</tr>'+(on?detail(r,i):'');
    }).join('');
    return '<article class="a-panel rp-table"><div class="rp-flex rp-intro"><h2>'+groups[opts.group]+'</h2><span class="rp-fill">Строк · '+rows.length+'</span>'+
      (pages>1?action('prev','Назад',null,'',page?'':'disabled')+'<small>'+(page+1)+' / '+pages+'</small>'+action('next','Далее',null,'',page+1>=pages?'disabled':''):'')+'</div>'+
      (opts.compare?'<div class="rp-period">Сравнение с периодом '+span(view.prevFrom,view.prevTo)+'</div>':'')+
      '<div class="rp-scroll" role="region" aria-label="Таблица отчёта" tabindex="0"><table><thead><tr>'+headings+'</tr></thead><tbody>'+body+'</tbody>'+(opts.group==='quota'?'':'<tfoot><tr><th>Итого</th>'+
        opts.cols.map(k=>'<td>'+displayed(total,k)+'</td>').join('')+'</tr></tfoot>')+'</table></div></article>';
  }
  function render(focus='',preserve=false) {
    const sx=restore?.sx||(preserve?root.querySelector('.rp-scroll')?.scrollLeft:0);
    opts=clean(opts,ctx);
    const settings=JSON.stringify(opts);
    if(lastOptions!==settings){
      if(advanced)store('sessionStorage',tab+'.'+topic,opts);
      lastOptions=settings;
    }
    // A feed refresh remounts this view. Within one snapshot, opening a
    // detail, paging and sorting must not recompute the ledger or GPS fixes.
    const query=JSON.stringify([ctx.from,ctx.to,ctx.carId,opts.group,opts.driver,opts.cols,opts.compare]);
    const order=opts.sort+'/'+opts.dir;
    if(query!==lastQuery){view=report(ctx,opts);lastQuery=query}
    else if(order!==lastSort)sortRows(view.rows,opts);
    lastSort=order;
    if(restore&&view.rows.length){
      const ix=view.rows.findIndex(r=>r.key===restore.row);
      page=ix<0?restore.page:Math.floor(ix/pageSize);
      expanded=ix<0?null:ix;pageRecords=restore.records;restore=null;
    }
    const warn=ctx.data.binding_status==='pending'||opts.group==='quota'||!view.book.ready||view.book.imported||ctx.data.fuel_error||ctx.data.skipped>0||coverageFor(ctx,ctx.from,ctx.to).incomplete;
    const warnings=opts.group==='telemetry'?'<div class="rp-note rp-advice">'+icon('clock',17)+'<span>'+esc(view.notes[0])+
      ' Время показано в формате ч:мм:сс, в экспорте — в десятичных часах.</span></div>':
      warn?'<div class="rp-note">'+icon('circle-alert',17)+'<span>'+esc(view.notes[0])+'</span></div>':'';
    root.innerHTML='<section class="atlas-reports">'+(controls&&ctx.today?controls.scopeHtml(ctx):'')+modes()+(advanced?toolbar()+warnings+
      (view.rows.length&&opts.group!=='quota'?summary(ctx,view,opts):'')+table():overview())+
      '<details class="rp-how"><summary>Как рассчитаны показатели</summary>'+view.notes.map(n=>'<p>'+esc(n)+'</p>').join('')+'</details></section>';
    if(sx&&root.querySelector('.rp-scroll'))root.querySelector('.rp-scroll').scrollLeft=sx;
    if(focus)root.querySelector(focus)?.focus({preventScroll:true});
  }
  function reset(){
    restore=null;page=0;expanded=null;edit='';render();
  }
  function change(e){
    switch(e.target.dataset.rpChange) {
      case 'group':{
        if(['telemetry','quota'].includes(opts.group))opts.cols=[...presets[0].cols];
        opts.group=e.target.value;
        opts.sort=['day','shift','sale','telemetry'].includes(opts.group)?'label':opts.cols[0];opts.dir=-1;
        break;
      }
      case 'driver':opts.driver=e.target.value;break;
      case 'preset':{
        const p=allOpts()[Number(e.target.value)];if(!p)return;
        opts={...presetBase(p),...p,driver:opts.driver};
        break;
      }
      default:return;
    }
    reset();
  }
  function submit(e){
    if(!e.target.dataset.form)return;
    e.preventDefault();
    const form=new FormData(e.target);
    if(e.target.dataset.form==='cols'){
      const checked=form.getAll('cols');
      if(!checked.length){ctx.toast('Выберите хотя бы один показатель.');return}
      opts.cols=checked;
    }else{
      const name=String(form.get('name')||'').trim();
      if(!name){ctx.toast('Введите название отчёта.');return}
      if(allOpts().some(p=>p.name.toLowerCase()===name.toLowerCase())){ctx.toast('Это название занято. Выберите другое.');return}
      if(saved.length>=20){ctx.toast('Сохранено 20 отчётов. Удалите один, чтобы добавить новый.');return}
      const next=[...saved,{...opts,driver:'',name}];
      if(!store('localStorage',key,next)){ctx.toast('Браузер запретил сохранение.');return}
      saved=next;ctx.toast('Отчёт сохранён');
    }
    reset();
  }
  function click(e){
    const quick=e.target.closest('[data-quick-period]');
    if(quick&&root.contains(quick)&&ctx.filter)return controls?.applyQuick(ctx,quick.dataset.quickPeriod);
    const button=e.target.closest('[data-rp]');
    if(!button||button.disabled||!root.contains(button))return;
    const [act,k]=button.dataset.rp.split(':');
    switch(act){
      case 'mode':onlyUnlinked=false;changeMode(topic,!advanced);break;
      case 'topic':onlyUnlinked=false;changeMode(+k,false);break;
      case 'unlinked':onlyUnlinked=true;changeMode(3,false);break;
      case 'next':page++;expanded=null;render();break;
      case 'prev':page=Math.max(0,page-1);expanded=null;render();break;
      case 'work-window':ctx.go('fuel',{workWindow:button.dataset.window});break;
      case 'limits':ctx.go('fuel',{car:button.dataset.id});break;
      case 'route':ctx.go('map',{vehicle:button.dataset.id,car:button.dataset.id,date:button.dataset.at});break;
      case 'vehicle':ctx.go('cars',{car:button.dataset.id});break;
      case 'receipt':case 'shift':{
        const {id,at,old}=button.dataset;
        const params=act==='receipt'?{receipt:id}:{shift:id};
        if(old==='true'){params.from=view.prevFrom;params.to=view.prevTo}
        if(at<(params.from||ctx.from)||at>(params.to||ctx.to)){params.from=at;params.to=at}
        ctx.go(act==='receipt'?'fuel':'shifts',params);break;
      }
      case 'fuel':case 'settings':case 'shifts':ctx.go(act);break;
      case 'sort':
        restore=null;opts.dir=opts.sort===k?-opts.dir:k==='label'?1:-1;opts.sort=k;
        page=0;expanded=null;render('[data-rp="sort:'+k+'"]',true);break;
      case 'row':
        expanded=expanded===+k?null:+k;pageRecords=25;
        render('button[data-rp="row:'+k+'"]',true);break;
      case 'more':pageRecords+=50;render('',true);break;
      case 'columns':edit=edit==='cols'?'':'cols';render(edit?'.rp-editor input':'[data-rp="columns"]');break;
      case 'save':edit=edit==='save'?'':'save';render(edit?'.rp-editor input':'[data-rp="save"]');break;
      case 'templates':edit=edit==='templates'?'':'templates';render();break;
      case 'cancel':edit='';render();break;
      case 'delete':{
        const next=saved.filter((_,i)=>i!==+k);
        if(!store('localStorage',key,next)){ctx.toast('Браузер запретил изменение.');return}
        saved=next;if(!saved.length)edit='';render();break;
      }
      case 'apply':opts={...saved[+k],driver:opts.driver};reset();break;
      case 'all':for(const v of root.querySelectorAll('input[name="cols"]'))v.checked=true;break;
      case 'compare':
        opts.compare=!opts.compare;
        if(!opts.compare)opts.cols=opts.cols.filter(c=>!['previous','change'].includes(c));
        reset();break;
      case 'xlsx':case 'pdf':
        try{
          const data=matrix(ctx,opts,view);
          if(act==='xlsx')download(data,ctx.from+'_'+ctx.to);
          else{cancelPrint();cancelPrint=printReport(data)}
        }catch{ctx.toast('Не удалось создать отчёт. Попробуйте уменьшить период.')}
        break;
    }
  }
  function keydown(e){if(e.key==='Escape'&&edit){edit='';render()}}
  root.addEventListener('change',change);
  root.addEventListener('click',click);
  root.addEventListener('submit',submit);
  root.addEventListener('keydown',keydown);
  render();
  return ()=>{
    remember();cancelPrint();
    root.removeEventListener('change',change);
    root.removeEventListener('click',click);
    root.removeEventListener('submit',submit);
    root.removeEventListener('keydown',keydown);
  };
}
host.AtlasReports={mount,purchaseWindows,afterHoursFuel,cashInsights};
if(typeof module!=='undefined'&&module.exports)module.exports={ledger,purchaseWindows,afterHoursFuel,cashInsights,report,metrics,matrix,workbook,paper,presets,clean,mount};
})(typeof window==='undefined'?globalThis:window);
