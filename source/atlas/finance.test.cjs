const test=require('node:test');
const assert=require('node:assert/strict');
require('./finance.js');
const {totals,buckets,recompute,day,factors,shiftStats}=global.AtlasFinance;
test('price and volume decomposition equals change to one qəpik',()=>{
 const a=totals([{liters:1200,amount_azn:1380}]),b=totals([{liters:1000,amount_azn:1100}]);
 assert.deepEqual(factors(a,b),{price:60,volume:220,delta:280});
 assert.equal(factors(a,totals([])),null);
 assert.equal(totals([{liters:1,amount_azn:1.10},{liters:2,amount_azn:2.20}]).amount,3.3);
});
test('Baku boundary, selected car, exact match, duplicate receipt and missing report',()=>{
 const sale={id:'a',liters:40,amount_azn:48,occurred_at:'2026-03-01T20:01:00Z',vehicle_plate:'90 AA 120'};
 assert.equal(day(sale.occurred_at),'2026-03-02');
 const ctx={crew:{drivers:[],shifts:[]},from:'2026-03-02',to:'2026-03-02',carId:'11',data:{vehicles:[{id:11,plate_number:'90-AA-120'}]}};
 recompute(ctx);assert.equal(ctx.hasFuel,false);
 ctx.data.refuels=[sale,sale,{...sale,id:'b',vehicle_plate:null},{...sale,id:'c',occurred_at:'2026-03-01T19:58:00Z'}];
 recompute(ctx);assert.equal(ctx.tx.length,1);assert.equal(ctx.prevTx.length,1);
 ctx.carId='';recompute(ctx);assert.equal(ctx.tx.length,2);
 assert.equal(buckets(ctx.from,ctx.to,ctx.tx)[0].amount,96)
});
test('open shifts and insufficient GPS coverage are not counted as completed mileage',()=>{
 const stats=shiftStats([{start:{km:0}},{start:{km:10},end:{km:110},gpsKm:68,gpsCoverage:76,status:'pending'}]);
 assert.equal(stats.gps,null);assert.equal(stats.km,100);assert.equal(stats.open,1);
});

test('binding evidence is explicit, conflicts stay unassigned, and a current model group never allocates historical sales',()=>{
 const tx={liters:10,amount_azn:11,occurred_at:'2026-12-17T10:00:00Z'};
 const data={vehicles:[{id:1,plate_number:'F',name:'Ford'},{id:2,plate_number:'S',name:'Sprinter'}],
  cards:[{card_id:'12',vehicle_group:'Ford'},{card_id:'13',vehicle_group:'Ford'},{card_id:'13',vehicle_group:'Ford'}],
  refuels:[
   {...tx,id:'provider',vehicle_plate:'F'}, {...tx,id:'gps',vehicle_id:1,binding_source:'gps_station_code'},
   {...tx,id:'model',card_id:'12'}, {...tx,id:'bad',vehicle_id:1,vehicle_plate:'S',card_id:'12'},
   {...tx,id:'dup-card',card_id:'13'}
  ]};
 const ctx=recompute({data,crew:{drivers:[],shifts:[]},carId:'',from:'2026-12-17',to:'2026-12-17'});
 assert.deepEqual(Object.fromEntries(ctx.tx.map(x=>[x.id,[x.vehicleId,x.vehicleAttribution]])),
  {provider:['1','provider'],gps:['1','gps'],model:['','unassigned'],bad:['','conflict'],'dup-card':['','unassigned']});
 assert.equal(totals(ctx.tx).amount,55);
 ctx.carId='1';recompute(ctx);assert.equal(totals(ctx.tx).amount,22);
 ctx.carId='2';recompute(ctx);assert.equal(totals(ctx.tx).amount,0);
});
