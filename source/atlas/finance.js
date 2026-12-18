;((host)=>{
'use strict';
const DAY=86400000;
function day(value=Date.now()){
 const t=+new Date(value);
 return value!==null&&Number.isFinite(t)?new Date(t+14400000).toISOString().slice(0,10):'';
}
function valid(value){return /^\d{4}-\d\d-\d\d$/.test(value)&&value>='2000-01-01'&&day(value)===value}
const add=(date,n)=>new Date(Date.parse(date)+n*DAY).toISOString().slice(0,10);
const span=(from,to)=>1+Math.round((Date.parse(to)-Date.parse(from))/DAY);
const plate=p=>String(p||'').trim().toUpperCase().replace(/[\s-]/g,'');
const esc=s=>String(s??'').replace(/[<>"'&]/g,k=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[k]);
const formats=[0,1,2,3].map(d=>new Intl.NumberFormat('ru-RU',{minimumFractionDigits:d,maximumFractionDigits:d}));
const num=(n,d=0)=>Number.isFinite(n)?(formats[d]||formats[2]).format(n):'—';
const money=n=>Number.isFinite(n)?num(n,2)+' ₼':'—';
const inRange=(t,from,to)=>t>=from&&t<=to;
function recompute(ctx){
 const {data,crew,carId,from,to}=ctx;
 const cars=new Map();
 function car(id,number,model,raw={}){
  if(id==null||id===''||cars.has(String(id)))return;
  const title=host.fleetModels?.resolve(model).title||model||'Автомобиль';
  cars.set(String(id),{id:String(id),plate:String(number||'Без номера'),model:title,raw});
 }
 for(const v of data.vehicles||[])car(v.id,v.plate_number,v.name||v.model,v);
 for(const d of crew.drivers||[])car(d.vehicleId,d.plate,d.model);
 const modelKey=value=>String(value||'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/ı/g,'i').replace(/[^a-z0-9]/g,'');
 const modelCars=new Map();
 for(const v of cars.values())if(v.raw?.id!=null){
  for(const key of new Set([v.model,v.raw.name,v.raw.model,v.raw.modelName].map(modelKey).filter(Boolean))){
   if(!modelCars.has(key))modelCars.set(key,v.id);
   else if(modelCars.get(key)!==v.id)modelCars.set(key,null)
  }
 }
 const cardVehicles=new Map();
 for(const c of data.cards||[]){
  const id=String(c.card_id??'');
  if(!/^\d{1,12}$/.test(id))continue;
  const vehicle=modelCars.get(modelKey(c.vehicle_group))||null;
  cardVehicles.set(id,cardVehicles.has(id)?null:vehicle);
 }
 ctx.cardModelBindings=cardVehicles;
 const plates=new Map();
 for(const v of cars.values()){
  const p=plate(v.plate);
  if(p&&v.plate!=='Без номера')plates.set(p,plates.has(p)?null:v.id);
 }
 for(const d of [...(data.cards||[]),...(data.refuels||[])]){
  const p=plate(d.vehicle_plate);
  if(p&&!plates.has(p)&&!cars.has(String(d.vehicle_id))){
    const key='plate-'+p;car(key,d.vehicle_plate,d.vehicle_name);plates.set(p,key)
  }
 }
 ctx.cars=[...cars.values()];
 const seen=new Set(), tx=[];
 for(const raw of data.refuels||[]){
  const at=day(raw.occurred_at);
  if(!at||!(raw.liters>0)||!Number.isFinite(raw.amount_azn)||raw.amount_azn<0)continue;
  const id=String(raw.id??'row-'+tx.length);
  if(seen.has(id))continue;
  seen.add(id);
  const a=cars.get(String(raw.vehicle_id))?.id,b=plates.get(plate(raw.vehicle_plate));
  const explicit=[...new Set([a,b].filter(Boolean))];
  const manual=!a&&!b?host.AtlasFuel?.bindingContext?.(raw,ctx.cars,crew.userId):null;
  // Current card group is suitable for presenting the registry, not assigning a historical sale.
  const conflict=explicit.length>1||!!manual?.conflict||
    (!explicit.length&&plates.get(plate(raw.vehicle_plate))===null);
  const bound=conflict?'':explicit[0]||manual?.vehicleId||'';
  const vehicleAttribution=conflict?'conflict':explicit.length?
    (['gps_station_code','gps_station_location'].includes(raw.binding_source)?'gps':'provider'):
    manual?.vehicleId?'local':'unassigned';
  tx.push({...raw,id,vehicleId:bound,vehicleAttribution,day:at})
 }
 ctx.allTx=tx.sort((a,b)=>Date.parse(b.occurred_at)-Date.parse(a.occurred_at));
 const scope=x=>!carId||String(x.vehicleId)===carId;
 ctx.tx=tx.filter(t=>scope(t)&&inRange(t.day,from,to));
 ctx.shifts=crew.shifts.filter(s=>scope(s)&&inRange(day(s.start.at),from,to)).sort((a,b)=>Date.parse(b.start.at)-Date.parse(a.start.at));
 ctx.previousFrom=add(from,-span(from,to));ctx.previousTo=add(from,-1);
 ctx.prevTx=tx.filter(t=>scope(t)&&inRange(t.day,ctx.previousFrom,ctx.previousTo));
 ctx.hasFuel=Array.isArray(data.refuels);
 ctx.current=ctx.cars.find(c=>c.id===carId);
 return ctx
}
function totals(rows){
 let cents=0,ml=0;
 for(const r of rows){cents+=Math.round(r.amount_azn*100);ml+=Math.round(r.liters*1000)}
 return {amount:cents/100,liters:ml/1000,count:rows.length,price:ml?cents*10/ml:null}
}
function factors(now,prior){
 if(!prior.liters||!now.liters)return null;
 const delta=Math.round((now.amount-prior.amount)*100);
 const volume=Math.round((now.liters-prior.liters)*prior.price*100);
 return {delta:delta/100,volume:volume/100,price:(delta-volume)/100}
}
function shiftStats(shifts){
 let km=0,gps=0,gpsCount=0,count=0,open=0,ready=0,control=0;
 for(const x of shifts){
  if(!x.end){open++;continue}
  count++;km+=x.end.km-x.start.km;
  if(Number.isFinite(x.gpsKm)&&x.gpsCoverage>=90){gps+=x.gpsKm;gpsCount++}
  if(['approved','explained'].includes(x.status))ready++;else control++;
 }
 return {km:count?km:null,gps:gpsCount?gps:null,gpsCount,count,open,ready,control}
}
function buckets(from,to,rows){
 const days=span(from,to),block=days<=62?1:days<=220?7:Math.ceil(days/48);
 const bins=Array.from({length:Math.ceil(days/block)},(_,i)=>({from:add(from,i*block),to:add(from,Math.min(days-1,i*block+block-1)),rows:[]}));
 for(const row of rows)bins[Math.floor((Date.parse(row.day)-Date.parse(from))/DAY/block)]?.rows.push(row);
 return bins.map(b=>({...b,...totals(b.rows)}))
}
host.AtlasFinance={day,add,valid,span,num,money,esc,plate,recompute,totals,factors,shiftStats,buckets};
})(typeof window==='undefined'?globalThis:window);
