'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {analyze,parse,rank,regions,selection}=require('./odometer.js');
// Deterministic fixtures generated from independent segment coordinates,
// including angles, cutouts, uneven lighting and missing separators.
const glyphs=['abcdef','bc','abged','abgcd','fgbc','afgcd','afgecd','abc','abcdefg','abcdfg'];
function sample(rows,{w=460,h=230,invert=false,contrast=155,noise=0,grain=0}={}){
 const gray=new Uint8Array(w*h),bg=invert?195:24,fg=invert?bg-contrast:bg+contrast;
 let seed=127;
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  let lit=false;
  for(const [text,x0,y0,height,slope=0,shear=0] of rows){
   const yy=(y-y0-slope*(x-x0))/height,xx=(x-x0)/height-shear*(yy-.5);
   if(yy<0||yy>=1||xx<0)continue;
   const index=Math.floor(xx/.71),u=(xx%.71)/.55,v=yy;
   if(index>=text.length)continue;
   if(index===text.indexOf('.')-1&&u>1.045&&u<1.225&&v>.86){lit=true;break}
   const d=text.replace('.','')[index];if(!glyphs[d]||u>=1)continue;
   const horizontal=u>.08&&u<.92;
   const segments={
    a:horizontal&&v<.10, g:horizontal&&v>.45&&v<.55,d:horizontal&&v>.90,
    b:u>.82&&v>.11&&v<.46, f:u<.18&&v>.11&&v<.46,
    c:u>.82&&v>.54&&v<.89, e:u<.18&&v>.54&&v<.89
   };
   if(Array.from(glyphs[d]).some(s=>segments[s])){lit=true;break}
  }
  seed=(Math.imul(seed,1664525)+1013904223)>>>0;
  gray[y*w+x]=Math.max(0,Math.min(255,(lit?fg:bg)+grain*(x/w-.5)+noise*(seed/4294967296-.5)));
 }
 return {gray,w,h};
}

function raster(text,dot=4){
 const font=[[14,17,17,17,17,17,14],[4,12,4,4,4,4,14],[14,17,1,2,4,8,31],[30,1,1,14,1,1,30],[2,6,10,18,31,2,2],[31,16,16,30,1,1,30],[14,16,16,30,17,17,14],[31,1,2,4,8,8,8],[14,17,17,14,17,17,14],[14,17,17,15,1,1,14]];
 const w=260,h=120,gray=new Uint8Array(w*h).fill(98);
 [...text].forEach((d,i)=>font[Number(d)].forEach((r,j)=>{
  for(let col=0;col<5;col++)if(r>>4-col&1)for(let y=0;y<dot-1;y++)for(let x=0;x<dot-1;x++)gray[(40+j*dot+y)*w+25+i*dot*6+col*dot+x]=236;
 }));
 return {gray,w,h};
}
function identify({gray,w,h}){return analyze(gray,w,h)}
for(const [description,rows,opts] of [
 ['flat, leading one and disconnected bars',[['123456',36,120,54]],{}],
 ['dark on green, 8° tilt, trip above',[['673851',36,120,40,.14],['419.8',35,50,40,.14]],{invert:true}],
 ['low contrast, skew and uneven light',[['128094',120,90,35,-.1,-.11]],{contrast:55,noise:8,grain:20}],
 ['small LCD',[['584127',175,110,15]],{}],
 ['portrait and 16 px digits above a trip reading',[['423817',318,669,16],['2139.7',318,696,15]],{w:720,h:1280,noise:4}],
 ['large tilted close-up and unrelated 4-digit display',[['682409',118,80,146,.07],['1457',900,120,106]],{w:1280,h:720,invert:true}],
 ['inverted under noise, tilt, sloping glyphs',[['567091',75,41,62,.13,-.08]],{invert:true,noise:14,grain:54}],
 ['repeated eights and narrow ones',[['881812',53,46,53,.14]],{}],
]){
 test('read seven segments · '+description,()=>{
  const areas=identify(sample(rows,opts)),matches=rank(areas);
  assert.equal(matches[0]?.km,Number(rows[0][0]));
  assert.equal(matches[0].area.method,'segments');
  assert.ok(regions(areas).length&&regions(areas).length<=3);
 });
}
test('dot-matrix displays, independent bitmaps and varying sizes',()=>{
 for(const [text,dot] of [['245798',3],['631865',4],['683792',5]]){
  const found=rank(identify(raster(text,dot)))[0];
  assert.equal(found?.km,Number(text));assert.equal(found.area.method,'matrix');
 }
});
test('reject trip decimals and time-sized displays even in a crop',()=>{
 for(const raw of ['12345.6','1234.5','123456.7','54321.8','2359','42']){
  assert.deepEqual(rank(identify(sample([[raw,20,20,44]])),[],null,true),[]);
 }
});
test('OCR parsing retains separated odometer readings only',()=>{
 assert.deepEqual(parse('12:45\n203.2\nTrip 34567 km\nSpeed 120 km/h\n34°C\nAVG 55555\n1234567.8\n99999999\n000000'),[]);
 assert.deepEqual(parse('ODO 126 589 km\n423817km\n2 1 4 7 9 2\n1 234 567').map(x=>x.km),[126589,423817,214792,1234567]);
});
test('prefer plausible mileage and withhold auto-fill on weak or conflicting evidence',()=>{
 const passes=[{text:'281050',confidence:79},{text:'591724',confidence:97}];
 assert.equal(rank([],passes,281001)[0].km,281050);
 assert.equal(rank([],passes)[0].auto,false);
 assert.equal(rank([],passes,381000)[0].auto,false);
 assert.deepEqual(rank([],passes,600000),[]);
 assert.deepEqual(rank([],[],123456),[]);
});
test('only clear independent support permits a suggestion',()=>{
 const areas=identify(sample([['123456',36,120,54]]));
 assert.equal(rank(areas,[{text:'123456 km'}])[0].auto,true);
 assert.equal(rank(areas,[],300)[0].auto,false);
});
test('invalid images and flat surfaces have no reading',()=>{
 assert.deepEqual(analyze(null,60,90),[]);
 assert.deepEqual(analyze(new Uint8Array(30),60,90),[]);
 assert.deepEqual(analyze(new Uint8Array(640*480).fill(60),640,480),[]);
});
test('clipped, normalized crop for an angled reading',()=>{
 const r=selection({cx:28,cy:12,width:100,height:20,slope:.15},500,230);
 assert.equal(r.x,0);assert.equal(r.y,0);
 assert.ok(r.w>.13&&r.w<.2&&r.h>.1&&r.h<.2);
 assert.equal(selection(null,480,200),null);
});


test('only clear repeated readings skip verification, GPS never supplies digits',()=>{
 const {assess}=require('./odometer.js');
 const t='2026-03-16T12:00:00Z',prev={km:343951,at:'2026-03-16T10:00:00Z'};
 const scan={auto:true,repeated:true,km:344054};
 const gps={gpsKm:100,gpsCoverage:90};
 assert.equal(assess(scan,prev,t,true,gps).auto,true);
 assert.equal(assess({...scan,km:344055},prev,t,true,gps).auto,false);
 assert.equal(assess({...scan,km:343950},prev,t,false).auto,false);
 assert.equal(assess({...scan,km:343952},prev,t,true,{...gps,gpsKm:0}).auto,false);
 assert.equal(assess({...scan,km:349999},prev,t,false).auto,false);
 assert.equal(assess({...scan,repeated:false},prev,t,true,gps).auto,false);
 assert.equal(assess({...scan,auto:false},prev,t,true,gps).auto,false);
 assert.equal(assess(undefined,prev,t,true,gps).auto,false);
 assert.equal(assess(scan,null,t,false).auto,true);
 assert.match(assess(scan,prev,t,true,{...gps,gpsCoverage:89}).reason,/пока/);
});
test('synthetic display reads the total separately from the decimal trip',()=>{
 const found=rank(identify(sample([['566162',82,145,38],['1744.8',82,64,45]])));
 assert.equal(found[0].km,566162);
 assert.equal(found[0].repeated,true);
});

