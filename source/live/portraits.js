;(()=>{
'use strict';
// This constant is shared with the Flutter painter, not a second set of profiles.
/*@@GEOMETRY@@*/
const {frames,colors}=fleetVanData;
const label={sprinter:'Mercedes-Benz Sprinter',transit:'Ford Transit'};
function resolve(name) {
  const clean=String(name||'').trim();
  const normalized=clean.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/[-_–—]+/g,' ').replace(/\s+/g,' ');
  const model=/^(?:(?:MERCEDES(?: BENZ)?|MB) )?SPRINTER(?:\s|$)/.test(normalized)?'sprinter':
              /^(?:FORD )?TRANSIT(?:\s|$)/.test(normalized)?'transit':'';
  return {model,title:label[model]||clean||'Автомобиль'};
}
const shapes=new Map();
function prepare(key) {
  if(shapes.has(key))return shapes.get(key);
  const van=frames[key];
  const layers=rows=>rows.map(([color,opacity,stroke,data,min=0])=>
    [color,opacity,stroke,typeof data==='string'?new Path2D(data):data,min]);
  const logo=new Path2D('M16 0 L24 0 L24 17 C24 22.52 19.52 27 14 27 C8.48 27 4 22.52 4 17 C4 11.48 8.48 7 14 7 L15 7 L15 15 L14 15 C12.9 15 12 15.9 12 17 C12 18.1 12.9 19 14 19 C15.1 19 16 18.1 16 17 Z');
  const model={...van,logoPath:logo,near:layers(van.near),far:layers(van.far),faces:layers(van.faces)};
  shapes.set(key,model);
  return model;
}
const inks=[0,1,2,3].map(i=>Object.fromEntries(Object.entries(colors).map(([k,v])=>[k,'#'+v[i].toString(16).slice(2)])));
// Turn both side panels and reconstruct the roof, windscreen and nose between
// them. The 64 x 32 frame and logo position match the dashboard illustrations.
function draw(canvas,key,variant,hero,yaw,pitch){
  const ctx=canvas.getContext('2d');
  if(!ctx)return;
  const van=prepare(key), c=inks[variant], u=canvas.width/66;
  const a=yaw*Math.PI/180, b=pitch*Math.PI/180;
  const ca=Math.cos(a),sa=Math.sin(a),cb=Math.cos(b),sb=Math.sin(b);
  ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,canvas.width,canvas.height);
  ctx.setTransform(u,0,0,u,canvas.width/2,canvas.height/2);
  ctx.lineJoin=ctx.lineCap='round';
  function paint(rows) {
    for(const [color,opacity,stroke,raw,min] of rows){
      if(min>(hero?180:104))continue;
      let path=raw;
      if(Array.isArray(raw)){
        path=new Path2D();
        for(let i=0;i<raw.length;i+=3){
          const x=raw[i]-32,y=raw[i+1]-16,z=raw[i+2]*van.depth;
          const px=ca*x+sa*z,py=sa*sb*x+cb*y-ca*sb*z;
          if(i)path.lineTo(px,py);else path.moveTo(px,py);
        }
        if(!stroke)path.closePath();
      }
      ctx.globalAlpha=opacity;
      if(stroke){ctx.lineWidth=Math.max(stroke,hero ? .28 : .59);ctx.strokeStyle=c[color];ctx.stroke(path)}
      else{ctx.fillStyle=c[color];ctx.fill(path)}
    }
    ctx.globalAlpha=1;
  }
  function disk(x,y,r,ink){
    ctx.fillStyle=ink;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();
  }
  function profile(near){
    ctx.save();
    const z=van.depth*(near?1:-1);
    ctx.transform(ca,sa*sb,0,cb,sa*z,-ca*sb*z);
    ctx.translate(-32,-16);
    paint(near?van.near:van.far);
    const [left,right,y,r]=van.wheels;
    for(const x of [left,right]){
      disk(x,y,r,c.tire);
      if(!near)continue;
      disk(x,y,r*.62,c.alloy);disk(x,y,r*.2,c.hub);
      if(hero)for(let k=0;k<6;k++)disk(x+r*.41*Math.cos(k*Math.PI/3),y+r*.41*Math.sin(k*Math.PI/3),r*.088,c.hub);
    }
    if(near){
      const [x,y,size]=van.logo;
      ctx.translate(x,y);ctx.scale(size/28,size/28);ctx.fillStyle='#ed0000';ctx.fill(van.logoPath);
    }
    ctx.restore();
  }
  profile(false);paint(van.faces);profile(true);
}
function portrait(host,model,hero=false){
  host.replaceChildren();
  if(!Object.hasOwn(frames,model)||typeof Path2D!=='function'){
    host.hidden=true;
    return {refresh(){},pause(){}};
  }
  host.hidden=false;
  const canvas=document.createElement('canvas'),dpr=Math.max(1,Math.min(window.devicePixelRatio||1,2.5));
  // Use the CSS slot's maximum rather than reading layout while mounting
  // a grid of cards. The large dashboard van spans 360 CSS px. Keep the
  // small map portraits light even on a high-density phone.
  const width=hero?(host.id==='sl-hero'?188:360):(host.classList?.contains?.('sl-art')?78:106);
  canvas.width=Math.round(width*dpr);
  canvas.height=Math.round(canvas.width*.56);
  canvas.setAttribute('role','img');canvas.setAttribute('aria-label',label[model]);
  host.append(canvas);
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const target=hero?-24:-17;
  let yaw=hero&&!reduced?-5:target,pitch=hero?-9:-6,goal=target,tilt=pitch;
  let raf=null,timestamp=0,muted=false,last='';
  function render(){
    const variant=(document.documentElement.classList.contains('light')?0:1)+(muted?2:0);
    const key=[variant,yaw,pitch].join(',');
    if(last!==key){draw(canvas,model,variant,hero,yaw,pitch);last=key}
  }
  function tick(now){
    raf=null;
    if(document.hidden||!canvas.isConnected)return;
    const k=1-Math.exp(-Math.min(50,timestamp?now-timestamp:16)/82);
    timestamp=now;
    yaw+=(goal-yaw)*k;pitch+=(tilt-pitch)*k;
    if(Math.abs(yaw-goal)+Math.abs(pitch-tilt)>.07)raf=requestAnimationFrame(tick);
    else{yaw=goal;pitch=tilt;timestamp=0}
    render();
  }
  function aim(a,b){
    goal=a;tilt=b;
    if(raf===null)raf=requestAnimationFrame(tick);
  }
  if(hero&&!reduced){
    canvas.onpointermove=e=>{
      if(e.pointerType==='touch')return;
      const rect=canvas.getBoundingClientRect();
      aim(-42+34*(e.clientX-rect.left)/rect.width,-15+13*(e.clientY-rect.top)/rect.height);
    };
    canvas.onpointerleave=canvas.onpointerup=()=>aim(target,-9);
    canvas.onpointerdown=()=>aim(-40,-14);
    aim(target,-9);
  }
  render();
  return {
    refresh(quiet=false){muted=!!quiet;render()},
    pause(){if(raf!==null)cancelAnimationFrame(raf);raf=null;timestamp=0;yaw=goal=target;pitch=tilt=hero?-9:-6}
  };
}
window.fleetModels=Object.freeze({resolve,portrait});
})();
