;((host)=>{
'use strict';
// This pure pixel analyzer also runs inside the local Web Worker and in Node tests.
// No camera frame leaves the device during recognition.
function analyze(gray,w,h){
 if(!gray || !Number.isInteger(w)||!Number.isInteger(h)||w<20||h<8||w*h!==gray.length||w*h>3600000)return [];
 const full=w*h,step=w+1,integral=new Uint32Array((h+1)*step),mask=new Uint8Array(full);
 for(let y=0;y<h;y++){
  let sum=0;
  for(let x=0;x<w;x++){
   sum+=gray[y*w+x];integral[(y+1)*step+x+1]=integral[y*step+x+1]+sum;
  }
 }
 const areas=[];
 // Compare pixels with their local surroundings; both polarities are necessary for
 // dark-on-green LCD and emissive amber or white odometers.
 function threshold(radius){
  for(let y=0;y<h;y++){
   const a=Math.max(0,y-radius),b=Math.min(h,y+radius+1),top=a*step,base=b*step;
   for(let x=0;x<w;x++){
    const l=Math.max(0,x-radius),r=Math.min(w,x+radius+1);
    const mean=(integral[base+r]-integral[top+r]-integral[base+l]+integral[top+l])/((r-l)*(b-a));
    const i=y*w+x,delta=gray[i]-mean;
    mask[i]=delta>Math.max(9,mean*.13)?1:delta<-Math.max(9,mean*.12)?2:0;
   }
  }
 }
 // Join neighboring runs across gaps within one glyph. Reuse the same row
 // spans for several scales. The work bound avoids pathological noise.
 function spans(ink){
  const rows=[];let count=0;
  for(let y=0;y<h;y++){
   let x=0;const line=[];
   while(x<w){
    while(x<w&&mask[y*w+x]!==ink)x++;
    if(x===w)break;
    const start=x++;
    while(x<w&&mask[y*w+x]===ink)x++;
    line.push(start,x-1);
    if(++count>95000)return null;
   }
   rows.push(line);
  }
  return rows;
 }
 function components(rows,gap){
  const nodes=[],prev=[];
  const root=i=>{while(nodes[i].id!==i){nodes[i].id=nodes[nodes[i].id].id;i=nodes[i].id}return i};
  for(let y=0;y<h;y++){
   const row=rows[y],list=[];
   for(let j=0;j<row.length;){
    const l=row[j++];let r=row[j++],n=r-l+1;
    while(j<row.length&&row[j]-r<=gap){n+=row[j+1]-row[j]+1;r=row[j+1];j+=2}
    const id=nodes.length;
    nodes.push({l,r,t:y,b:y,n,id});list.push({l,r,id});
   }
   for(const old of prev){
    let j=0;
    for(const run of list){
     while(j<old.length&&old[j].r+gap<run.l)j++;
     for(let k=j;k<old.length&&old[k].l<=run.r+gap;k++){
      const target=root(old[k].id),from=root(run.id);
      if(target===from)continue;
      const a=nodes[target],b=nodes[from];
      a.l=Math.min(a.l,b.l);a.r=Math.max(a.r,b.r);a.t=Math.min(a.t,b.t);a.b=Math.max(a.b,b.b);
      a.n+=b.n;b.id=target;
     }
    }
   }
   prev.push(list);if(prev.length>Math.ceil(gap*1.55))prev.shift();
  }
  const glyphs=[];
  for(let j=0;j<nodes.length;j++){
   const b=nodes[j];if(j!==b.id)continue;
   const H=b.b-b.t+1,W=b.r-b.l+1;
   if(H<Math.max(7,gap*3)||H>h*.92||W<2||W/H>1.08||W/H<.055||b.n<Math.max(8,.095*W*H))continue;
   glyphs.push({...b,x:(b.l+b.r)/2,y:(b.t+b.b)/2,H,W});
  }
  return glyphs.sort((a,b)=>a.r-b.r);
 }
 // a,b,c,d,e,f,g: top, upper right, lower right, bottom, lower left,
 // upper left, middle. Measure support along each stroke, not just its center.
 const patterns=['1111110','0110000','1101101','1111001','0110011','1011011','1011111','1110000','1111111','1111011'];
 const matrix=[
  '01110 10001 10001 10001 10001 10001 01110',
  '00100 01100 00100 00100 00100 00100 01110',
  '01110 10001 00001 00010 00100 01000 11111',
  '11110 00001 00001 01110 00001 00001 11110',
  '00010 00110 01010 10010 11111 00010 00010',
  '11111 10000 10000 11110 00001 00001 11110',
  '01110 10000 10000 11110 10001 10001 01110',
  '11111 00001 00010 00100 01000 01000 01000',
  '01110 10001 10001 01110 10001 10001 01110',
  '01110 10001 10001 01111 00001 00001 01110'
 ].map(v=>v.replace(/ /g,''));
 function classify(box,slope,ink,aspect,method){
  const {W,H,x,y}=box;
  if(W/H<Math.min(.33,aspect*.52))return [1,.93];
  const baseH=Math.max(H*.84,H-Math.abs(slope)*W*.72);
  let best=[-1,-1];
  for(const slant of [0,-.08,-slope,-slope-.09,-slope+.06]){
   const baseW=Math.max(W*.66,W-Math.abs(slant)*H*.79);
   function bit(u,v){
    const dx=u*(baseW-1),dy=v*(baseH-1);
    const px=Math.round(x+dx+slant*dy),py=Math.round(y+dy+slope*dx);
    return mask[py*w+px]===ink?1:0;
   }
   if(method==='matrix'){
    const bits=[];
    for(let i=0;i<7;i++)for(let j=0;j<5;j++){
     let n=0;for(const dx of [-.04,.04])for(const dy of [-.028,.028])n+=bit((j-2)*.21+dx,(i-3)*.146+dy);
     bits.push(n/4);
    }
    for(let d=0;d<10;d++){
     let miss=0;for(let i=0;i<35;i++)miss+=Math.abs(bits[i]-Number(matrix[d][i]));
     const score=1-miss/35;
     if(score>best[1])best=[d,score];
    }
    continue;
   }
   function stroke(u,v,vertical=false){
    let sum=0;
    for(let i=-3;i<=3;i++){
     let hit=0;
     for(let k=-2;k<=2;k++){
      if(bit(u+(vertical?k*.045:i*.068),v+(vertical?i*.033:k*.023))){hit=1;break}
     }
     sum+=hit;
    }
    return sum/7;
   }
   const bars=[stroke(0,-.441),stroke(.394,-.246,true),stroke(.394,.246,true),stroke(0,.441),stroke(-.394,.246,true),stroke(-.394,-.246,true),stroke(0,0)];
   // A solid rectangle is not an eight.
   let filled=0;for(const v of [-.23,.23])for(const u of [-.12,0,.12])filled+=bit(u,v);
   for(let d=0;d<10;d++){
    if(d===1)continue;
    let miss=0;
    for(let i=0;i<7;i++){const dif=Math.abs(bars[i]-Number(patterns[d][i]));miss+=dif*dif}
    const score=1-miss/4-filled*.064-Math.abs(slant)*.1;
    if(score>best[1])best=[d,score];
   }
  }
  return best;
 }
 function grouped(boxes,ink,radius,gap){
  if(areas.length>140||boxes.length<4||boxes.length>1800)return;
  // Follow approximately equally spaced right-hand edges. This keeps narrow
  // ones aligned with the rest of the number and handles a tilted phone.
  for(let s=0;s<boxes.length;s++){
   const a=boxes[s],H=a.W<a.H*.31?a.H*1.17:a.H;
   for(let j=s+1;j<boxes.length&&boxes[j].r-a.r<=1.21*H;j++){
    const b=boxes[j],pitch=b.r-a.r;
    if(pitch<.32*H||Math.abs(b.H-H)>.32*H||Math.abs(b.y-a.y)>.39*H||b.l<=a.r-H*.08)continue;
    const line=[a,b];let at=j;
    while(line.length<9){
     const n=line.length,last=line[n-1],px=(last.r-a.r)/(n-1),dy=(last.y-a.y)/(n-1);
     let best=.62,k=-1;
     for(let i=at+1;i<boxes.length&&boxes[i].r<=last.r+px+H*.27;i++){
      const c=boxes[i],dx=Math.abs(c.r-last.r-px),dev=Math.abs(c.y-last.y-dy);
      if(c.l<=last.r-H*.08||Math.abs(c.H-H)>.3*H||dx>.27*H||dev>.25*H)continue;
      const score=(dx+dev+Math.abs(c.H-H)*.6)/H;
      if(score<best){best=score;k=i}
     }
     if(k<0)break;
     line.push(boxes[k]);at=k;
    }
    if(line.length<4||line.length>7)continue;
    const z=line[line.length-1],dx=(z.r-a.r)/(line.length-1),dy=(z.y-a.y)/(line.length-1);
    let prefix=false;
    for(let k=s-1;k>=0&&boxes[k].r>=a.r-dx-H*.23;k--){
     const prev=boxes[k];
     if(Math.abs(prev.r-a.r+dx)<H*.22&&Math.abs(prev.y-a.y+dy)<H*.22&&Math.abs(prev.H-H)<H*.27){prefix=true;break}
    }
    if(prefix)continue;
    const widths=line.map(c=>c.W/c.H).sort((a,b)=>a-b);
    const aspect=widths[Math.floor(widths.length*.68)];
    if(aspect<.30||Math.abs(dy/dx)>.40)continue;
    const slope=dy/dx;
    const left=Math.max(0,a.r-Math.max(a.W,aspect*H)+1);
    const width=z.r-left+1,cx=(z.r+left)/2,cy=line.reduce((p,b)=>p+b.y+(cx-b.x)*slope,0)/line.length;
    const height=line.reduce((v,c)=>v+c.H,0)/line.length;
    // Look for a decimal point in the gap before the last digit.
    // The dot often touches a character after gap closing. Inspect the
    // original mask for a small, isolated mark just before the last glyph.
    const expected=z.r-dx,low=Math.floor(expected)+1,high=Math.ceil(expected+dx*.32);
    let dotRows=0;
    for(let y=0;y<height*.22;y++){
     const row=Math.round(cy+(expected-cx)*slope+height*.52-y);
     if(row<0||row>=h)continue;
     for(let x=low;x<=high;x++){
      if(mask[row*w+x]!==ink||mask[row*w+x-1]===ink)continue;
      let end=x;
      while(end<=high+H*.18&&mask[row*w+end]===ink)end++;
      if(end-x>H*.18||end-x<Math.max(1,H*.035))continue;
      const center=Math.round((x+end-1)*.5);
      if(center-expected>dx*.21)continue;
      if(mask[(row-Math.ceil(height*.21))*w+center]===ink)continue;
      dotRows++;break;
     }
    }
    const decimal=dotRows>=Math.max(1,height*.05);
    const area={cx,cy,width,height,slope,ink,decimal,len:line.length};
    for(const method of ['segments','matrix']){
     const digits=line.map(box=>classify(box,slope,ink,aspect,method));
     const mean=digits.reduce((v,d)=>v+d[1],0)/line.length,min=Math.min(...digits.map(d=>d[1]));
     const score=mean*.7+min*.3;
     const raw=digits.map(d=>d[0]).join('');
     if(score>.66&&!raw.includes('-'))areas.push({...area,method,raw,score,radius,gap});
    }
    if(areas.length>140)return;
   }
  }
 }
 for(const radius of [...new Set([Math.max(6,Math.round(Math.min(w,h)*.014)),Math.max(15,Math.round(Math.min(w,h)*.052))])]){
  threshold(radius);
  for(const ink of [1,2]){
   const lines=spans(ink);if(!lines)continue;
   for(const gap of [1,2,4,6,10,15]){
    if(gap*8>Math.min(w,h)||areas.length>140)break;
    grouped(components(lines,gap),ink,radius,gap);
   }
  }
 }
 return areas;
}

// Text parsing is deliberately conservative. Never synthesize missing digits
// from a previous reading. Keep line breaks and punctuation until after filtering.
function parse(text) {
 const result=[];
 for(let line of String(text||'').split(/[\r\n]/)){
  line=line.toLowerCase().replace(/[\u00a0\u2009\u202f]/g,' ');
  if(/\b(?:trip|avg|average|speed|mph|rpm|temp|range)\b|км\s*\/|km\s*\/|kmh|°|суточ|средн|скорост/.test(line))continue;
  line=line.replace(/\b\d{1,2}\s*:\s*\d\d(?:\s*:\s*\d\d)?\b/g,' ')
    .replace(/\d+\s*[.,]\s*\d{1,2}(?!\d)/g,' ')
    .replace(/(\d)[ .,](\d{3})[ .,](\d{3})(?!\d)/g,'$1$2$3')
    .replace(/(\d{2,3})[ .,](\d{3})(?!\d)/g,'$1$2')
    .replace(/^\s*(?:odo\s*)?((?:\d\s+){4,6}\d)(?=\s*(?:km|км|$))/,s=>s.replace(/\s+/g,''));
  for(const m of line.matchAll(/(?:^|[^\d.,:])(\d{5,7})(?![\d.,:])/g)){
   const raw=m[1],km=Number(raw);
   if(km>0)result.push({raw,km,unit:/km|км|odo/.test(line)});
  }
 }
 return result;
}
function regions(areas){
 const found=[];
 // De-duplicate repeated thresholds, prioritize a complete row over a suffix.
 const grade=a=>a.score+(a.len===6 ? .18:a.len>5 ? .10:0);
 for(const a of areas.filter(a=>a.len>=5&&!a.decimal).sort((a,b)=>grade(b)-grade(a))){
  if(!found.some(b=>Math.abs(a.cy-b.cy)<b.height*.5&&Math.abs(a.cx-b.cx)<b.width*.32))found.push(a);
  if(found.length===3)break;
 }
 return found;
}
function rank(areas=[],passes=[],last=null,cropped=false){
 const candidates=new Map(),seen=Number.isSafeInteger(last);
 function add(raw,score,method,pass,area){
  const km=Number(raw);
  if(!/^\d{5,7}$/.test(raw)||!km||(seen&&km<last))return;
  const delta=seen?km-last:null;
  if(raw.length===5&&method!=='ocr'&&!cropped&&!(seen&&delta<3000))return;
  let c=candidates.get(km);
  if(!c){
   c={km,raw,score:-1,methods:new Set(),passes:new Set(),area,delta};
   candidates.set(km,c);
  }
  if(score>c.score){c.score=score;c.area=area||c.area}
  c.methods.add(method);c.passes.add(pass);
 }
 for(const a of areas){
  if(areas.some(other=>other.decimal&&other.len>a.len&&Math.abs(other.cy-a.cy)<a.height*.28&&Math.abs(other.cx-a.cx)<a.width*.32))continue;
  if(a.decimal||a.len<5||a.score<(a.method==='segments' ? .84:.80))continue;
  add(a.raw,a.score,a.method,'threshold-'+a.radius,a);
 }
 for(let i=0;i<passes.length;i++){
  const p=passes[i];
  for(const {raw,unit} of parse(p.text)){
   const conf=Math.min(100,Math.max(0,Number(p.confidence)||0));
   add(raw,.68+conf*.0024+(unit ? .05:0),'ocr','ocr-'+i,p.area);
  }
 }
 const all=[];
 for(const c of candidates.values()){
  const {km,area,score,delta,methods,passes,raw}=c;
  const near=seen&&delta<=1500,far=seen&&delta>5000;
  const value=score+(raw.length===6 ? .09:0)+(near ? .29:far?-.27:0)+Math.min(.10,.045*(passes.size-1))+(methods.size>1 ? .09:0);
  all.push({km,area,value,repeated:passes.size>=2&&score>.87,auto:!far&&raw.length>=6&&(near&&score>.85||score>.92&&passes.size>=2||methods.size>1&&score>.87)});
 }
 all.sort((a,b)=>b.value-a.value);
 const best=all[0];
 if(best&&all[1]&&best.value-all[1].value<.10)best.auto=false;
 return all.filter(c=>c.value>=best.value-.19).slice(0,3);
}
// Run segmentation off the main thread. A CSP that prohibits blob workers
// still permits a small manual crop and the packaged Tesseract fallback.
async function locate(gray,w,h,signal){
 let url,worker,timer,cancel;
 try{
  url=URL.createObjectURL(new Blob(['self.onmessage=e=>self.postMessage(('+analyze.toString()+')(...e.data))'],{type:'text/javascript'}));
  worker=new Worker(url);
  return await new Promise((resolve,reject)=>{
   worker.onmessage=e=>resolve(e.data);worker.onerror=reject;
   cancel=()=>resolve([]);
   timer=setTimeout(cancel,4200);
   signal?.addEventListener('abort',cancel,{once:true});
   worker.postMessage([gray,w,h],[gray.buffer]);
  });
 }catch{return !signal?.aborted&&w*h<330000&&gray.length?analyze(gray,w,h):[]}
 finally{if(cancel)signal?.removeEventListener('abort',cancel);clearTimeout(timer);worker?.terminate();if(url)URL.revokeObjectURL(url)}
}
function canvas(w,h){
 const c=document.createElement('canvas');
 c.width=Math.max(1,Math.round(w));c.height=Math.max(1,Math.round(h));return c;
}
function pixels(c){
 const ctx=c.getContext('2d',{willReadFrequently:true}),img=ctx.getImageData(0,0,c.width,c.height),bytes=img.data;
 const gray=new Uint8Array(bytes.length/4);
 for(let i=0,k=0;i<bytes.length;i+=4,k++)gray[k]=(bytes[i]*78+bytes[i+1]*150+bytes[i+2]*28)>>8;
 return {ctx,img,bytes,gray};
}
// Rotate about the detected row and enlarge small dot-matrix displays before
// OCR. Apply percentile contrast stretch and normalize dark / light polarity.
function strip(src,a,line){
 const scale=Math.min(1000/a.width,line?82/a.height:2.6);
 const c=canvas(a.width*scale*(line?1.09:1),a.height*scale*(line?1.37:1));
 const ctx=c.getContext('2d',{willReadFrequently:true});
 ctx.translate(c.width/2,c.height/2);ctx.scale(scale,scale);ctx.rotate(-Math.atan(a.slope||0));ctx.translate(-a.cx,-a.cy);
 ctx.drawImage(src,0,0);
 const {img,bytes,gray}=pixels(c),hist=new Uint32Array(256);
 for(const g of gray)hist[g]++;
 let lo=0,hi=255,n=0;
 while(lo<254&&(n+=hist[lo])<gray.length*.025)lo++;
 n=0;while(hi>lo+1&&(n+=hist[hi])<gray.length*.016)hi--;
 const invert=a.ink===1||(!a.ink&&gray.reduce((n,g)=>n+g,0)/gray.length<110);
 for(let j=0,i=0;j<gray.length;j++,i+=4){
  const v=(gray[j]-lo)*255/Math.max(1,hi-lo);
  bytes[i]=bytes[i+1]=bytes[i+2]=bytes[i+3]?(invert?255-v:v):255;
  bytes[i+3]=255;
 }
 ctx.putImageData(img,0,0);return c;
}
async function runOcr(source,areas,cropped,signal,out){
 let timer,cancel,worker,closed=false;
 const width=source.width,height=source.height,portrait=height>width;
 const base=s=>new URL('ocr/'+s,document.baseURI).toString();
 const whole={cx:width/2,cy:height/2,width,height};
 const center={...whole,width:width*(portrait ? .63:.90),height:height*(portrait ? .40:.72)};
 const tasks=regions(areas).slice(0,2).map(a=>[a,true]);
 if(cropped&&width>height*1.5)tasks.unshift([whole,true]);
 if(!cropped)tasks.push([center,false]);
 tasks.push([whole,false]);
 async function perform(){
  if(!host.Tesseract){
   host.__dewallaTesseractLoad??=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src=base('tesseract.min.js');script.onload=resolve;
    script.onerror=()=>{host.__dewallaTesseractLoad=null;reject(Error('OCR_ENGINE_MISSING'))};
    document.head.appendChild(script);
   });
   await host.__dewallaTesseractLoad;
  }
  if(closed)return;
  worker=await host.Tesseract.createWorker('eng',1,{
   workerPath:base('worker.min.js'),corePath:base('').replace(/\/$/,''),langPath:base('lang'),
   gzip:true,cacheMethod:'write',logger:()=>{},errorHandler:()=>cancel()
  });
  if(closed){worker.terminate();return}
  for(const [area,line] of tasks){
   await worker.setParameters({tessedit_pageseg_mode:line?'7':'11',tessedit_char_whitelist:'0123456789.,:km/ ',user_defined_dpi:'300'});
   if(closed)return;
   const cleaned=strip(source,area,line);
   const {data}=await worker.recognize(cleaned);
   cleaned.width=1;
   if(closed)return;
   out.push({text:data.text,confidence:data.confidence,area:line?area:null});
   if(parse(data.text).some(d=>areas.some(a=>a.raw===d.raw&&!a.decimal&&a.score>.9)))break;
  }
 }
 try{
  const until=new Promise(resolve=>{
   cancel=resolve;timer=setTimeout(resolve,8700);
   signal?.addEventListener('abort',cancel,{once:true});
  });
  await Promise.race([perform(),until]);
 }finally{
  closed=true;clearTimeout(timer);signal?.removeEventListener('abort',cancel);
  worker?.terminate();
 }
}
function selection(a,w,h){
 if(!a||!a.width||!a.height||!w||!h)return null;
 const dx=a.width*.55,dy=(a.height*1.35+Math.abs(a.slope||0)*a.width)/2;
 const x=Math.max(0,(a.cx-dx)/w),y=Math.max(0,(a.cy-dy)/h);
 return {x,y,w:Math.min(1,(a.cx+dx)/w)-x,h:Math.min(1,(a.cy+dy)/h)-y};
}
async function read(data,{crop,last,signal,progress}={}){
 const img=new Image();img.src=data;await img.decode();
 if(signal?.aborted)return [];
 const region=crop||{x:0,y:0,w:1,h:1},W=img.naturalWidth,H=img.naturalHeight;
 const sw=region.w*W,sh=region.h*H;
 const scale=Math.min(crop?Math.max(1,450/sw):1,(crop?1150:1540)/Math.max(sw,sh));
 const src=canvas(sw*scale,sh*scale);
 src.getContext('2d',{willReadFrequently:true}).drawImage(img,W*region.x,H*region.y,sw,sh,0,0,src.width,src.height);
 const areas=await locate(pixels(src).gray,src.width,src.height,signal);
 if(signal?.aborted)return [];
 const passes=[];
 const results=()=>{
  // Run a second ranking without history so a meter rollback isn't silently discarded.
  const neutral=rank(areas,passes,null,!!crop),preferred=rank(areas,passes,last,!!crop);
  const mismatch=Number.isFinite(last)&&neutral[0]?.km<last;
  const list=mismatch?[neutral[0],...preferred]:preferred;
  return list.slice(0,3).map(c=>({...c,auto:!mismatch&&c.auto,selection:crop||selection(c.area,src.width,src.height)}));
 };
 const quick=results();
 // Let the driver inspect the result without waiting for OCR. Keep manual
 // correction available throughout and skip OCR for a strong segment match.
 if(!quick[0]?.auto||!quick[0]?.repeated){
  progress?.(quick);
  try{await runOcr(src,areas,!!crop,signal,passes)}catch{/* local CV and manual entry still work */}
 }
 const found=signal?.aborted?[]:results();
 src.width=1;
 return found;
}
function assess(candidate,last,at,active,estimate){
 const km=candidate?.km;
 if(!Number.isSafeInteger(km)||km<=0)return {auto:false,reason:'Выделите строку общего пробега или введите цифры вручную.'};
 const delta=last?km-last.km:null,elapsed=Date.parse(at)-Date.parse(last?.at);
 if(last&&delta<0)return {auto:false,reason:active?'Пробег ниже стартового. Проверьте фото или переснимите.':'Пробег ниже предыдущего. Проверьте цифры.'};
 if(last&&(!Number.isFinite(elapsed)||elapsed<0||delta>2+elapsed*220/3600000))return {auto:false,reason:'Слишком большой пробег за это время. Проверьте цифры.'};
 const measured=active&&last&&Number.isFinite(estimate?.gpsKm)&&estimate.gpsKm>=0&&estimate.gpsCoverage>=90&&estimate.gpsCoverage<=100;
 if(measured&&Math.abs(delta-estimate.gpsKm)>estimate.gpsKm*.03+1e-9)
  return {auto:false,reason:'За смену по фото '+delta+' км, по GPS '+estimate.gpsKm.toLocaleString('ru-RU')+' км. Проверьте пробег.'};
 if(!candidate.auto||!candidate.repeated)return {auto:false,reason:'Есть сомнение в цифрах. Сверьте с фото или переснимите.'};
 return {auto:true,reason:measured?'Пробег совпадает с GPS в пределах 3%.':active?'GPS пока не подтвердил пробег. Система повторит проверку в панели владельца.':'Общий пробег прочитан с фото.'};
}
host.AtlasOdometer=Object.freeze({read,analyze,parse,rank,regions,selection,assess});
if(typeof module!=='undefined'&&module.exports)module.exports=host.AtlasOdometer;
})(typeof window==='undefined'?globalThis:window);

