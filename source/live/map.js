(() => {
  'use strict';

  // Local ODbL data and projection documented in assets/assets/motion/NOTICE.txt.
  const RAD = Math.PI / 180, STEP = 50000, LIMIT = 65535;
  const mercator = lat => Math.asinh(Math.tan(lat * RAD)) / RAD;
  const NORTH = mercator(40.89);
  const clamp = (v, a, b) => Math.max(a, Math.min(v, b));
  const project = (lat, lon) => ({x: (lon - 49.3) * STEP, y: (NORTH - mercator(lat)) * STEP});
  const number = x => typeof x === 'number' ? x : typeof x === 'string' && x.trim() ? +x : NaN;
  function location(p) {
    const lat = number(p?.latitude), lon = number(p?.longitude);
    if (!(Math.abs(lat) < 85.05113 && Math.abs(lon) <= 180) || (!lat && !lon)) return null;
    const speed=number(p.speed_kmh), course=number(p.course_deg);
    return {...project(lat, lon), parked:speed>=0&&speed<=2, course: course>=0&&course<=360?course:NaN,
      stale: p.is_fresh === false, breakBefore:p.gap_before===true,
      time: Date.parse(p.recorded_at)};
  }

  // Group adjacent features into reusable native paths. The actual bounding
  // box of each group includes any roads which cross into neighbouring cells.
  function decode(buffer) {
    const data = new DataView(buffer);
    const layers = Array.from({length: 6}, () => new Map());
    let pos = 0;
    const u16 = () => { const n = data.getUint16(pos, true); pos += 2; return n; };
    while (pos < data.byteLength) {
      const kind = data.getUint8(pos++), count = u16();
      if (kind > 5 || count < 2 || pos + count * 4 > data.byteLength)
        throw Error('Invalid road data');
      let x = u16(), y = u16();
      const cell = (x >> 11) + 32 * (y >> 11);
      let group = layers[kind].get(cell);
      if (!group) {
        group = {path: new Path2D(), l: x, r: x, t: y, b: y};
        layers[kind].set(cell, group);
      }
      group.path.moveTo(x, y);
      for (let i = 0; i < count; i++) {
        if (i) {
          x = u16(); y = u16();
          group.path.lineTo(x, y);
        }
        group.l = Math.min(x, group.l); group.r = Math.max(x, group.r);
        group.t = Math.min(y, group.t); group.b = Math.max(y, group.b);
      }
      if (!kind) group.path.closePath();
    }
    if (!layers[0].size) throw Error('No coastline');
    return layers.map(layer => Array.from(layer.values()));
  }
  let loading;
  function roads() {
    if (!loading) loading = window.fetch('assets/assets/motion/baku.dwr', {
      mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
    }).then(res => {
      if (!res.ok) throw Error('Map unavailable');
      return res.arrayBuffer();
    }).then(decode).catch(error => { loading = null; throw error; });
    return loading;
  }

  // The text layer is optional. Index its anchors once, independently of
  // the geometry, so the first frame and camera gestures never wait for it.
  let streetRequest;
  async function loadStreets(){
    const response=await window.fetch('city/streets.bin',{
      mode:'same-origin',credentials:'same-origin',redirect:'error',
    });
    if(!response.ok)throw Error('Street names unavailable');
    const bytes=new Uint8Array(await response.arrayBuffer());
    const body=bytes[0]===31&&bytes[1]===139
      ?new Response(bytes).body.pipeThrough(new DecompressionStream('gzip')):bytes;
    const cells=new Map();
    for(const [name,x,y,angle,priority] of await new Response(body).json()){
      if(typeof name!=='string'||!name||name.length>90||![x,y,angle,priority].every(Number.isFinite))continue;
      const key=(x>>9)+128*(y>>9);
      if(!cells.has(key))cells.set(key,[]);
      cells.get(key).push({name,x,y,angle,priority});
    }
    return cells;
  }

  // The anchors in this lightweight layer are labels, not building addresses.
  // Limit hints to a short walk. Prefer a named geofence when one exists.
  let loadedStreets=null;
  function streetData(){
    return streetRequest??=loadStreets().then(cells=>loadedStreets=cells).catch(()=>null);
  }
  function nearby(point,zones=[]){
    if(!point)return '';
    const p=project(point.latitude,point.longitude);
    const scale=111319.49/STEP*Math.cos(point.latitude*RAD);
    let best=Infinity,area='';
    for(const z of zones){
      const o=project(z.latitude,z.longitude),r=z.radiusM;
      if(r<best&&Math.hypot(p.x-o.x,p.y-o.y)*scale<=r){best=r;area=z.name}
    }
    if(area||point.address)return area||point.address;
    if(!loadedStreets||Math.abs(point.latitude)>80)return '';
    let hint='';
    best=180;
    for(let i=(p.x>>9)-1;i<=(p.x>>9)+1;i++){
      for(let j=(p.y>>9)-1;j<=(p.y>>9)+1;j++){
        for(const label of loadedStreets.get(i+128*j)||[]){
          const d=Math.hypot(p.x-label.x,p.y-label.y)*scale;
          if(d<best){best=d;hint='≈ '+label.name}
        }
      }
    }
    return hint;
  }
  window.fleetPlaces=Object.freeze({nearby,load:streetData});
  const palettes = [{
    ground: '#201f1e', water: '#17292d', coast: '#385054', edge: '#181716',
    roads: ['', '#323130', '#403e3b', '#514e4a', '#69635e', '#92877b'],
    text: '#faf7f4', land: '#d3cec7', sea: '#89afba', quiet: '#96918c',
    label: '#2c2a28', pin: '#f2eade', outline: '#615b55', accent: '#ff735e',
  }, {
    ground: '#e9e8e5', water: '#c6dde2', coast: '#afcfd6', edge: '#d2ceca',
    roads: ['', '#f8f8f7', '#ffffff', '#ffffff', '#fffdfa', '#fdf4e9'],
    text: '#28211e', land: '#76685d', sea: '#4d797e', quiet: '#83776d',
    label: '#fffcf8', pin: '#43382f', outline: '#cec3b7', accent: '#ff735e',
  }];
  // City and district labels describe areas, not geocoded vehicle addresses.
  const places = [
    ['БАКУ',40.386,49.844,0,.107],
    ['Сумгаит',40.5897,49.6686,0,.19],
    ['Хырдалан',40.4481,49.755,.015,.25],
    ['Каспийское море',40.31,50.14,0,.10,'sea'],
    ['Бакинская бухта',40.3484,49.851,.036,.23,'sea'],
    ['Мардакян',40.4923,50.142,.022,.2],
    ['Забрат',40.4779,49.9411,.027,.20],
    ['Бина',40.4508,50.0869,.037,.20],
    ['Ясамал',40.3895,49.805,.055,.20],
    ['Нариманов',40.403,49.872,.08,.2],
    ['Ичери-шехер',40.366,49.833,.069,.20],
    ['Аэропорт Гейдара Алиева',40.4675,50.0467,.05,.35],
    ['Девичья башня',40.3662,49.8372,.20,.75],
    ['Центр Гейдара Алиева',40.3959,49.8674,.10,.65],
    ['Бакинский вокзал',40.3808,49.8487,.105,.65],
    ['Олимпийский стадион',40.4299,49.9196,.11,.5],
  ].map(([label,lat,lon,min,max,type]) => ({label,min,max,type,...project(lat,lon)}));
  const font = '"Manrope", system-ui, -apple-system, "Segoe UI", "DejaVu Sans", sans-serif';
  const CORAL = '#ff735e';
  const collide = (a,b) => a.x < b.x+b.w+4 && a.x+a.w+4 > b.x && a.y < b.y+b.h+4 && a.y+a.h+4 > b.y;
  const sameView = (a,b) => a && a.x===b.x && a.y===b.y && a.k===b.k && a.angle===b.angle && a.tilt===b.tilt;

  window.createFleetMap = function createFleetMap(host,{select=()=>{}, interact=()=>{},seek=()=>{},selectReceipt=()=>{}}={}) {
    const layer = () => {
      const node = document.createElement('canvas');
      node.style.cssText = 'position:absolute;inset:0;display:block;width:100%;height:100%;';
      return node;
    };
    const base=layer(), canvas=layer();
    base.setAttribute('aria-hidden','true');
    base.style.pointerEvents='none';
    canvas.tabIndex=0;
    canvas.setAttribute('aria-label','Карта автопарка. Стрелки перемещают карту, плюс и минус меняют масштаб. Home показывает весь парк.');
    canvas.style.touchAction='none';
    canvas.style.cursor='grab';
    host.append(base,canvas);
    const bg=base.getContext('2d',{alpha:false}), ctx=canvas.getContext('2d');
    const light=()=>document.documentElement.classList.contains('light');
    let palette=palettes[+light()], view={...project(40.401,49.87),k:.045,tilt:0,angle:0};
    let width=0, height=0, dpr=1, refreshBase=true, frame=null, paused=true;
    let layers=null, failed=false, requested=false, ready=false, fitted=false;
    let vehicles=[], selected='', mode='fleet', track=[], target=null, signature='', hits=[];
    let endpoints=[],timeLabels=[],groupBounds=null,receiptPins=[],receiptHits=[];
    const emptyRoute=[];
    let routeSource=null, routeKey='', gaps=new Set(), routeCache=null, timeIndex=new Map();
    const pointers=new Map();
    const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const city=window.fleetCity?.create(()=>{if(view.tilt)invalidate(true)});
    let picker=null, zones=[], previewZone=null, flight=null, displayed=vehicles, autoFrame=true, desiredTilt=0;
    let streets=null, streetLayout=null, streetPending=false;
    const tweens=new Map();
    const goal=()=>flight?.to||view;
    const scaleAt=y=>111319.49/STEP/Math.cosh((NORTH-y/STEP)*RAD);
    const angleDelta=(from,to)=>Math.atan2(Math.sin(to-from),Math.cos(to-from));
    const ease=t=>t*t*(3-2*t);
    const duration=(start,end)=>clamp((end-start)/60,80,480);
    function projection(camera){
      const {x,y,k,tilt,angle}=camera;
      const c=Math.cos(angle)*k, s=Math.sin(angle)*k, h=Math.cos(tilt);
      return [c,s*h,-s,c*h,width/2-c*x+s*y,height/2-h*(s*x+c*y)];
    }
    function world(p,camera=view){
      const u=(p.x-width/2)/camera.k,v=(p.y-height/2)/(camera.k*Math.cos(camera.tilt));
      const c=Math.cos(camera.angle), s=Math.sin(camera.angle);
      return {x:camera.x+c*u+s*v,y:camera.y-s*u+c*v};
    }
    function unproject(p){
      const {x,y}=world(p);
      return {latitude:Math.atan(Math.sinh((NORTH-y/STEP)*RAD))/RAD,longitude:x/STEP+49.3};
    }
    let matrix=projection(view);
    function screen(p){
      const [a,b,c,d,e,f]=matrix;
      return {x:a*p.x+c*p.y+e,y:b*p.x+d*p.y+f};
    }
    function heading(course){
      if(!window.fleetMarkers.directed(course))return NaN;
      if(!view.angle&&!view.tilt)return course;
      const a=course*RAD+view.angle;
      return (Math.atan2(Math.sin(a),Math.cos(a)*Math.cos(view.tilt))/RAD+360)%360;
    }
    const inBounds=p=>p.x>=0&&p.x<=LIMIT&&p.y>=0&&p.y<=LIMIT;
    const clipped=(p,pad=0)=>p.x< -pad||p.y< -pad||p.x>width+pad||p.y>height+pad;
    function invalidate(baseChanged=false) {
      refreshBase ||= baseChanged;
      if (!paused && width && height && frame===null) frame=requestAnimationFrame(draw);
    }
    function load() {
      if(requested || layers || !width || !height || !ready || paused) return;
      requested=true;
      roads().then(data=>{layers=data;failed=false;invalidate(true)})
        .catch(()=>{failed=true;invalidate(true)});
    }
    function move(next,ms=0) {
      if(sameView(goal(),next))return;
      if(!ms||paused||!ready||!width||!height||reduced?.matches||sameView(view,next)){
        view=next;
        flight=null;
      }else{
        flight={from:view,to:next,start:null,ms};
      }
      invalidate(true);
    }
    function frameFor(camera) {
      const coords=groupBounds?groupBounds.slice():mode==='fleet' ? vehicles.slice() : track.filter(Boolean);
      if(!groupBounds&&receiptPins.length)coords.push(...receiptPins);
      if(target)coords.push(target);
      if(!coords.length || !width || !height)return camera;
      let l=Infinity,r=-Infinity,t=Infinity,b=-Infinity;
      const c=Math.cos(camera.angle),s=Math.sin(camera.angle),h=Math.cos(camera.tilt);
      for(const p of coords){
        const x=c*p.x-s*p.y, y=(s*p.x+c*p.y)*h;
        l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);
      }
      // Reserve space for plate badges, the mode switch, buttons and credits.
      const k=clamp(Math.min(Math.max(28,width-190)/Math.max(1,r-l),
        Math.max(28,height-188)/Math.max(1,b-t)),.00001,mode==='replay'?2.4:.38);
      const u=(l+r)/2+12/k, v=((t+b)/2-6/k)/h;
      fitted=true;
      return {...camera,x:c*u+s*v,y:-s*u+c*v,k};
    }
    function fit(){
      const ms=fitted?340:0;
      autoFrame=true;
      move(frameFor(goal()),ms);
    }
    function focusCamera(closer=true,ms=380){
      if(!target){fit();return}
      const next=goal();
      autoFrame=false;
      move({...next,x:target.x,y:target.y,k:closer?Math.max(next.k,.77):next.k},ms);
    }
    function center(){focusCamera()}
    function set3D(enabled){
      desiredTilt=enabled ? .91 : 0;
      const next={...goal(),tilt:desiredTilt};
      if(!enabled)next.angle=0;
      if(next.tilt===goal().tilt&&next.angle===goal().angle)return;
      move(autoFrame?frameFor(next):next,420);
    }
    function rotate(degrees){
      if(!Number.isFinite(degrees))return;
      const camera=goal();
      const next={...camera,angle:Math.atan2(Math.sin(camera.angle+degrees*RAD),Math.cos(camera.angle+degrees*RAD))};
      move(autoFrame?frameFor(next):next,310);
    }
    function setPick(callback){
      picker=typeof callback==='function'?callback:null;
      canvas.style.cursor=picker?'crosshair':'grab';
    }
    function zoneOf(row,allowPoint=false){
      const p=location(row),radius=number(row?.radiusM);
      if(!p)return null;
      const visibleRadius=radius>0&&radius<=100000?radius/scaleAt(p.y):0;
      if(!visibleRadius&&!allowPoint)return null;
      return {x:p.x,y:p.y,radius:visibleRadius,name:String(row.name||'').trim().slice(0,40)};
    }
    // Explicit public station evidence only. Never infer stations from a car fix,
    // group bounds, or a place name. Limit painted labels, not the event list.
    function publicPins(rows){
      if(!Array.isArray(rows)||!rows.length)return [];
      const unique=new Map(),ambiguous=new Set();
      for(const row of rows.slice(0,4000)){
        if(!row||!Number.isFinite(row.latitude)||!Number.isFinite(row.longitude))continue;
        const id=typeof row.id==='string'?row.id.trim():Number.isSafeInteger(row.id)?String(row.id):'';
        const name=typeof row.name==='string'?row.name.replace(/[\x00-\x1f\x7f]+/g,' ').trim().slice(0,60):'';
        if(!id||id.length>180||/[\x00-\x1f\x7f]/.test(id)||!name||ambiguous.has(id))continue;
        const p=location(row);
        if(!p)continue;
        const prev=unique.get(id),active=row.active===true;
        if(prev&&(prev.x!==p.x||prev.y!==p.y)){unique.delete(id);ambiguous.add(id);continue}
        if(!prev||active)unique.set(id,{id,name,x:p.x,y:p.y,active});
      }
      const sites=new Map();
      for(const p of unique.values()){
        const key=p.x+':'+p.y,old=sites.get(key);
        if(!old||(!old.active&&p.active))sites.set(key,p);
      }
      return [...sites.values()].sort((a,b)=>Number(b.active)-Number(a.active)).slice(0,240);
    }
    // A temporary landmark has no effect on the saved zones or replay data.
    function preview(row,pair=false){
      previewZone=zoneOf(row,true);
      if(previewZone){
        const {x,y,radius}=previewZone;
        const camera=goal();
        const room=Math.max(32,Math.min(width-92,(height-192)/Math.cos(camera.tilt)));
        const k=radius?clamp(room/(2*radius),.00001,1.7):1;
        autoFrame=false;
        if(pair&&target){
          const c=Math.cos(camera.angle),s=Math.sin(camera.angle);
          const dx=target.x-x,dy=target.y-y;
          const fit=Math.min(Math.max(45,width-220)/Math.max(1,Math.abs(c*dx-s*dy)),
            Math.max(50,height-205)/Math.max(1,Math.abs(s*dx+c*dy)*Math.cos(camera.tilt)));
          move({...camera,x:(target.x+x)/2,y:(target.y+y)/2,k:clamp(fit,.00001,2.4)},425);
        }else move({...camera,x,y,k},425);
      }
      invalidate();
    }
    // The marker can ease between consecutive observations. Never bridge a
    // telemetry gap, predict the next fix, or turn a seek into a fake ride.
    function prepareMotion(list,canAnimate){
      const before=new Map(vehicles.map(v=>[v.id,v]));
      const seen=new Map(displayed.map(v=>[v.id,v]));
      tweens.clear();
      if(canAnimate&&!reduced?.matches){
        for(const v of list){
          const prev=before.get(v.id);
          if(!prev || mode!=='replay'&&(v.stale || prev.stale))continue;
          const dt=v.time-prev.time;
          const span=Math.hypot(v.x-prev.x,v.y-prev.y)*scaleAt(v.y);
          const turn=Number.isFinite(v.course)&&Number.isFinite(prev.course)&&v.course!==prev.course;
          const moved=!v.breakBefore&&span>0&&dt>0&&dt<=300000&&span<=220*dt/3600+12;
          if(!moved&&!turn)continue;
          let travel=moved;
          if(v.active&&track.length){
            const i=timeIndex.get(prev.time), j=timeIndex.get(v.time);
            if(i!=null&&j!=null)travel=travel&&j===i+1&&!gaps.has(j);
          }
          if(!travel&&!turn)continue;
          const origin=seen.get(v.id)||prev;
          const from=travel?origin:v;
          const heading=turn&&Number.isFinite(origin.course)?origin.course:v.course;
          const delta=turn?angleDelta(heading*RAD,v.course*RAD)/RAD:0;
          tweens.set(v.id,{from,heading,delta,start:null,ms:mode==='replay'?duration(prev.time,v.time):440});
        }
      }
      if(!tweens.size)displayed=list;
    }
    function advance(now){
      if(flight){
        const {from,to,ms}=flight;
        flight.start??=now;
        const t=reduced?.matches?1:clamp((now-flight.start)/ms,0,1);
        const f=ease(t);
        const k=from.k*(to.k/from.k)**f;
        // Interpolate inverse scale to preserve a zoom's focal point.
        const u=Math.abs(from.k-to.k)<1e-8?f:(1/k-1/from.k)/(1/to.k-1/from.k);
        view=t>=1?to:{x:from.x+(to.x-from.x)*u,y:from.y+(to.y-from.y)*u,k,
          angle:from.angle+angleDelta(from.angle,to.angle)*f,tilt:from.tilt+(to.tilt-from.tilt)*f};
        if(t>=1)flight=null;
        refreshBase=true;
      }
      if(tweens.size)displayed=vehicles.map(v=>{
        const item=tweens.get(v.id);
        if(!item)return v;
        item.start??=now;
        const t=reduced?.matches?1:clamp((now-item.start)/item.ms,0,1);
        if(t>=1){tweens.delete(v.id);return v}
        const f=ease(t), {from,heading,delta}=item;
        return {...v,x:from.x+(v.x-from.x)*f,y:from.y+(v.y-from.y)*f,course:(heading+delta*f+360)%360};
      });
    }
    function resize(){
      const box=host.getBoundingClientRect();
      const w=Math.round(box.width), h=Math.round(box.height);
      const ratio=Math.max(1,Math.min(window.devicePixelRatio||1,2,Math.sqrt(4e6/Math.max(1,w*h))));
      const color=palettes[+light()];
      if(w===width && h===height && dpr===ratio && color===palette)return;
      width=w;height=h;dpr=ratio;palette=color;
      if(!width||!height)return;
      for(const node of [base,canvas]){
        node.width=Math.round(width*dpr);node.height=Math.round(height*dpr);
      }
      load();
      if(ready&&(!fitted||autoFrame))move(frameFor(goal()));
      invalidate(true);
    }
    function update(input={}){
      const resume=paused;
      paused=false;
      const id=String(input.selectedId??''), next=input.mode||'fleet';
      const changed=selected!==id, switched=mode!==next;
      const current=location(input.point);
      const list=[];
      let focus=current;
      for(const vehicle of input.vehicles||[]){
        const key=String(vehicle.id??''), active=key===id;
        if(!key||(!active&&next==='replay'&&!input.groupBounds))continue;
        const p=active && (current||next==='replay') ? current : location(vehicle.position);
        if(!p)continue;
        if(active)focus=p;
        const model=['sprinter','transit'].includes(vehicle.model)?vehicle.model:'';
        list.push({...p,id:key,plate:String(vehicle.plate_number||key),model,active});
      }
      groupBounds=input.groupBounds?input.groupBounds.map(location).filter(Boolean):null;
      const source=Array.isArray(input.track)?input.track:emptyRoute;
      const route=routeSource===source?routeKey:JSON.stringify(source);
      routeSource=source;
      const markers=Array.isArray(input.zones)?input.zones:[];
      endpoints=next==='replay'&&Array.isArray(input.endpoints)?input.endpoints:[];
      const pins=publicPins(input.receiptPins);
      const key=JSON.stringify([id,next,list,focus,markers,!!input.followReplay,endpoints,pins]);
      if(resume&&failed)requested=false;
      // Playback emits many updates per second. ResizeObserver owns layout
      // between transitions, so a moving marker need not force a layout read.
      if(resume||!width||!height||typeof ResizeObserver==='undefined'||palettes[+light()]!==palette)resize();
      if(!resume&&signature===key&&routeKey===route)return;
      if(routeKey!==route){
        routeKey=route;
        routeCache=null;
        track=source.map(location);
        gaps=new Set();
        timeIndex=new Map();
        for(let i=0;i<track.length;i++){
          if(track[i])timeIndex.set(track[i].time,i);
          if(source[i]?.gap_before)gaps.add(i);
        }
        // Share the timeline's gap detection, including impossible jumps.
        const analysis=window.fleetTrip?.analyze(source);
        for(const part of analysis?.parts||[]){
          if(part.kind==='gap')for(let i=part.from+1;i<=part.to;i++)gaps.add(i);
        }
      }
      zones=markers.map(row=>zoneOf(row)).filter(Boolean);
      receiptPins=pins;receiptHits=[];
      signature=key;selected=id;mode=next;
      prepareMotion(list,!resume&&!switched&&!changed);
      vehicles=list;target=focus;
      ready=true;load();
      if(!fitted || (mode==='replay'&& (switched||changed)))fit();
      if(mode==='follow'&&target&&!pointers.size)focusCamera(switched||changed,resume?0:440);
      if(mode==='replay'&&input.followReplay&&target&&!pointers.size){
        // Keep the zoom and the real-world direction chosen by the dispatcher.
        // On rapid seeks, avoid lagging behind the selected vehicle.
        focusCamera(false,resume?0:tweens.get(id)?.ms??100);
      }
      invalidate();
    }
    function pause(){
      paused=true;
      if(flight){view=flight.to;flight=null;refreshBase=true}
      if(view.tilt!==desiredTilt)set3D(desiredTilt>0);
      tweens.clear();displayed=vehicles;
      if(frame!==null)cancelAnimationFrame(frame);
      frame=null;pointers.clear();hits=[];receiptHits=[];dragging=false;
      canvas.style.cursor=picker?'crosshair':'grab';
    }

    function drawBase(){
      const {k,tilt}=view;
      bg.setTransform(dpr,0,0,dpr,0,0);
      bg.fillStyle=palette.ground;
      bg.fillRect(0,0,width,height);
      if(!layers)return;
      bg.setTransform(...matrix.map(v=>v*dpr));
      bg.lineJoin=bg.lineCap='round';
      const corners=[world({x:-10,y:-10}),world({x:width+10,y:-10}),
        world({x:-10,y:height+10}),world({x:width+10,y:height+10})];
      const xs=corners.map(v=>v.x),ys=corners.map(v=>v.y);
      const l=Math.min(...xs),r=Math.max(...xs),t=Math.min(...ys),b=Math.max(...ys);
      const visible=p=>p.l<=r&&p.r>=l&&p.t<=b&&p.b>=t;
      bg.fillStyle=palette.water;bg.strokeStyle=palette.coast;bg.lineWidth=.85/k;
      for(const shape of layers[0])if(visible(shape)){bg.fill(shape.path);bg.stroke(shape.path)}
      const factor=clamp(Math.pow(k/.075,.32),.58,2.4);
      const roadWidth=[0,.82,1.23,1.75,2.48,3.24];
      for(let kind=k<.017?3:k<.031?2:1;kind<=5;kind++){
        const shapes=layers[kind].filter(visible);
        const size=roadWidth[kind]*factor;
        if(kind>=3){
          bg.strokeStyle=palette.edge;bg.lineWidth=(size+1.6)/k;
          for(const s of shapes)bg.stroke(s.path);
        }
        bg.strokeStyle=palette.roads[kind];bg.lineWidth=size/k;
        for(const s of shapes)bg.stroke(s.path);
      }
      bg.setTransform(dpr,0,0,dpr,0,0);
      if(city&&tilt>0&&k>=.16){
        city.load();
        city.draw(bg,{matrix,width,height,light:palette===palettes[1],tilt,k,
          metersPerUnit:scaleAt(view.y),moving:!!flight||dragging});
      }
    }
    function drawPlaces(used,routeBounds){
      if(!layers)return;
      const k=view.k;
      ctx.textAlign='center';ctx.textBaseline='middle';ctx.lineJoin='round';
      for(const place of places){
        if(k<place.min||k>place.max)continue;
        const p=screen(place);
        if(clipped(p))continue;
        ctx.font=(place.label==='БАКУ'?'700 17px ':place.type?'500 13px ':'600 12px ')+font;
        const w=ctx.measureText(place.label).width;
        const box={x:p.x-w/2-5,y:p.y-9,w:w+10,h:18};
        if(box.x<5||box.x+box.w>width-5||box.y<2||box.y+box.h>height-2||
           used.some(b=>collide(b,box))||routeBounds.some(b=>collide(b,box)))continue;
        used.push(box);
        ctx.strokeStyle=place.type?palette.water:palette.ground;
        ctx.lineWidth=4;ctx.strokeText(place.label,p.x,p.y);
        ctx.fillStyle=place.type?palette.sea:palette.land;
        ctx.fillText(place.label,p.x,p.y);
      }
    }
    function streetCandidates(){
      const corners=[world({x:0,y:0}),world({x:width,y:0}),world({x:0,y:height}),world({x:width,y:height})];
      const xs=corners.map(v=>v.x>>9),ys=corners.map(v=>v.y>>9);
      const maxX=Math.min(127,Math.max(...xs)),maxY=Math.min(127,Math.max(...ys));
      const rank=view.k<.35?2:view.k<.64?3:4;
      const list=[],widths=new Map(),h=Math.cos(view.tilt);
      for(let y=Math.max(0,Math.min(...ys));y<=maxY;y++){
        for(let x=Math.max(0,Math.min(...xs));x<=maxX;x++){
          const cell=streets.get(x+128*y);
          if(!cell)continue;
          for(const row of cell){
            if(row.priority>rank)continue;
            const p=screen(row);
            if(clipped(p))continue;
            const theta=row.angle+view.angle;
            let a=Math.atan2(Math.sin(theta)*h,Math.cos(theta));
            if(a>Math.PI/2)a-=Math.PI;
            if(a< -Math.PI/2)a+=Math.PI;
            if(!widths.has(row.name))widths.set(row.name,ctx.measureText(row.name).width);
            const w=widths.get(row.name);
            if(w>Math.min(235,width*.51))continue;
            const c=Math.abs(Math.cos(a)),s=Math.abs(Math.sin(a));
            const rx=c*w*.5+s*7+6,ry=s*w*.5+c*7+6;
            if(p.x-rx<4||p.y-ry<4||p.x+rx>width-4||p.y+ry>height-4)continue;
            const box={x:p.x-rx,y:p.y-ry,w:2*rx,h:2*ry};
            // A day's track stays fixed while its marker moves. Resolve its
            // intersections once per projection instead of on each frame.
            if(routeCache?.avoid.some(b=>collide(b,box)))continue;
            list.push({name:row.name,p,a,box,
              score:row.priority+Math.abs(a)*.35+Math.hypot(p.x-width/2,p.y-height/2)/Math.max(width,height)});
          }
        }
      }
      list.sort((a,b)=>a.score-b.score);
      return {view,width,height,list,route:routeCache};
    }
    function drawStreets(used){
      if(!layers||flight||dragging||view.k<.21||typeof Response==='undefined')return;
      if(!streets){
        if(!streetPending){
          streetPending=true;
          streetData().then(cells=>{if(cells){streets=cells;invalidate()}});
        }
        return;
      }
      ctx.font='600 11px '+font;
      if(streetLayout?.view!==view||streetLayout.width!==width||streetLayout.height!==height||streetLayout.route!==routeCache)
        streetLayout=streetCandidates();
      const names=new Set(),shown=[],limit=clamp(Math.round(width*height/39000),3,18);
      const light=palette===palettes[1];
      ctx.textAlign='center';ctx.textBaseline='middle';ctx.lineJoin='round';
      ctx.strokeStyle=light?'#fdfbf8':'#23221f';ctx.lineWidth=3.5;
      ctx.fillStyle=light?'#635e58':'#d0cbc5';
      for(const {name,p,a,box} of streetLayout.list){
        if(names.has(name)||shown.some(o=>Math.hypot(o.x-p.x,o.y-p.y)<105))continue;
        if(used.some(other=>collide(box,other)))continue;
        ctx.save();ctx.translate(p.x,p.y);ctx.rotate(a);
        ctx.strokeText(name,0,0);ctx.fillText(name,0,0);ctx.restore();
        names.add(name);shown.push(p);used.push(box);
        if(names.size>=limit)break;
      }
    }

    function disk(x,y,r,ink) {
      ctx.fillStyle=ink;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();
    }
    function box(rect,r,ink,outline){
      ctx.beginPath();ctx.roundRect(rect.x,rect.y,rect.w,rect.h,r);
      ctx.fillStyle=ink;ctx.fill();
      if(outline){ctx.strokeStyle=outline;ctx.lineWidth=1;ctx.stroke()}
    }
    function projectedTrack(){
      const all=new Path2D(),points=[],avoid=[];
      let prev=null,first=null;
      for(const [index,fix] of track.entries()){
        if(!fix){prev=null;points.push(null);continue}
        const p=screen(fix);
        const gap=prev?fix.time-prev.time:Infinity;
        p.start=!prev || gaps.has(index) || gap>300000 || gap<=0 || !Number.isFinite(gap);
        if(p.start)all.moveTo(p.x,p.y);
        else{
          const a=points[index-1];
          const x=Math.min(a.x,p.x),y=Math.min(a.y,p.y);
          const w=Math.abs(a.x-p.x),h=Math.abs(a.y-p.y);
          if(x<width&&y<height&&x+w>=0&&y+h>=0)avoid.push({x,y,w,h});
          all.lineTo(p.x,p.y);
        }
        points.push(p);
        first ||= p;prev=fix;
      }
      return {view,width,height,all,first,points,avoid,drawn:-1,progress:new Path2D()};
    }
    function drawTrack(){
      if(track.length<2)return [];
      if(!routeCache||view!==routeCache.view||width!==routeCache.width||height!==routeCache.height)
        routeCache=projectedTrack();
      const cache=routeCache;
      if(!cache.first)return [];
      const {all,first,points}=cache;
      let path=all;
      if(mode==='replay'&&Number.isFinite(target?.time)){
        const last=timeIndex.get(target.time)??track.findLastIndex(p=>p&&p.time<=target.time);
        if(last<cache.drawn){cache.progress=new Path2D();cache.drawn=-1}
        // Retain the completed prefix during playback. Appending a new fix
        // does not require decoding, analysing or rebuilding the entire day.
        while(cache.drawn<last){
          const p=points[++cache.drawn];
          if(!p)continue;
          if(p.start)cache.progress.moveTo(p.x,p.y);
          else cache.progress.lineTo(p.x,p.y);
        }
        path=cache.progress;
      }
      ctx.lineJoin=ctx.lineCap='round';
      ctx.lineWidth=6;ctx.strokeStyle=palette.ground;ctx.stroke(all);
      if(path!==all){ctx.lineWidth=3.25;ctx.strokeStyle=palette.quiet;ctx.stroke(all)}
      ctx.lineWidth=3.25;ctx.strokeStyle=CORAL;ctx.stroke(path);
      disk(first.x,first.y,5.5,palette.ground);disk(first.x,first.y,3.5,CORAL);
      return cache.avoid;
    }
    function drawEnds(reserved){
      timeLabels=[];
      if(!endpoints.length||track.length<2||!routeCache)return;
      ctx.font='600 12px '+font;ctx.textAlign='center';ctx.textBaseline='middle';
      for(const {text,index} of endpoints){
        const p=routeCache.points[index];
        if(!p||clipped(p)||!text)continue;
        const w=Math.ceil(ctx.measureText(text).width)+19,h=24;
        const rect=[[-w/2,-34],[-w/2,10],[11,-12],[-w-11,-12],[-w/2,40],[-w/2,-66],[36,-12],[-w-36,-12]]
          .map(([dx,dy])=>({x:p.x+dx,y:p.y+dy,w,h}))
          .find(r=>r.x>=5&&r.y>=5&&r.x+r.w<width-5&&r.y+h<height-5&&!reserved.some(b=>collide(b,r)));
        if(!rect)continue;
        if(!reserved.some(b=>collide(b,{x:p.x-4,y:p.y-4,w:8,h:8}))){
          disk(p.x,p.y,6,palette.ground);disk(p.x,p.y,4.5,CORAL);
          if(!index)disk(p.x,p.y,2.4,palette.ground);
        }
        reserved.push(rect);timeLabels.push({rect,index});
        box(rect,8,palette.label,palette.outline);
        ctx.fillStyle=palette.text;ctx.fillText(text,rect.x+w/2,rect.y+12);
      }
    }
    function drawReceiptPins(reserved){
      receiptHits=[];
      if(!receiptPins.length)return;
      const light=palette===palettes[1],mint=light?'#176652':'#a3ebd0',paper=light?'#fffdfa':'#272e2a';
      // Keep the first active label, then fit other labels around the real
      // anchors. Nearby but distinct stations are not merged or moved.
      const visible=receiptPins.map(pin=>({...pin,...screen(pin)})).filter(p=>!clipped(p));
      for(const pin of visible)reserved.push({x:pin.x-8,y:pin.y-8,w:16,h:16});
      ctx.font='650 12px '+font;ctx.textAlign='center';ctx.textBaseline='middle';
      for(const pin of visible){
        const {id,name,x,y,active}=pin,r=active?8:6;
        const w=Math.min(166,width-12,Math.ceil(ctx.measureText(name).width)+18),h=24;
        const rect=[[0,-26],[0,27],[w/2+14,0],[-w/2-14,0]]
          .map(([dx,dy])=>({x:clamp(x+dx-w/2,4,width-w-4),y:y+dy-h/2,w,h}))
          .find(a=>a.y>=4&&a.y+h<=height-4&&!reserved.some(b=>collide(a,b)));
        if(rect){
          box(rect,7,active?mint:paper,active?palette.ground:mint);
          ctx.fillStyle=active?(light?'#fff':'#12372a'):mint;
          ctx.fillText(name,rect.x+w/2,rect.y+h/2,Math.max(1,w-12));
          reserved.push(rect);
        }
        // A discrete point, not an accuracy circle, stop radius or a van.
        disk(x,y,r+2,palette.ground);disk(x,y,r,mint);disk(x,y,active?3:2,paper);
        receiptHits.push({receiptId:id,rect,x,y});
      }
    }
    function drawZones(reserved){
      const light=palette===palettes[1];
      for(const zone of previewZone?[previewZone,...zones]:zones){
        const active=zone===previewZone;
        if(!active&&zone.x===previewZone?.x&&zone.y===previewZone.y)continue;
        const {x,y}=screen(zone);
        const r=zone.radius*view.k,h=r*Math.cos(view.tilt);
        if(x+r<0||y+h<0||x-r>width||y-h>height)continue;
        if(r){
          ctx.beginPath();
          ctx.ellipse(x,y,r,h,0,0,Math.PI*2);
          ctx.fillStyle=light?'#29867d26':'#81d6ba21';ctx.fill();
          ctx.lineWidth=active?2.5:1.5;ctx.strokeStyle=light?'#267567b8':'#a3ebd0bc';ctx.stroke();
        }
        if(active)disk(x,y,7,palette.label);
        disk(x,y,active?4.7:2.4,light?'#286b61':'#a3ebd0');
        if(!zone.name)continue;
        ctx.font='600 11px '+font;ctx.textAlign='center';ctx.textBaseline='middle';
        const w=Math.min(170,ctx.measureText(zone.name).width+14);
        const offsets=active?[y-h-33,y+h+12,y-36,y+15,y-105,y+84,y-132,y+111]:[y-h-25,y+h+4,y-27,y+6];
        const rect=offsets.map(top=>({x:x-w/2,y:top,w,h:21}))
          .find(b=>b.x>=4&&b.y>=4&&b.x+w<=width-4&&b.y+b.h<=height-4&&!reserved.some(other=>collide(other,b)));
        if(!rect)continue;
        if(active)box(rect,7,light?'#27685f':'#a3ebd0',palette.label);
        else box(rect,7,light?'#e1f3eb':'#283d36',light?'#9cc8b6':'#517c6d');
        ctx.fillStyle=active?(light?'#fafdfb':'#15362d'):(light?'#25655a':'#b9ead7');
        ctx.fillText(zone.name,x,rect.y+11,w-10);
        reserved.push(rect);
      }
    }
    function compass(){
      if(Math.abs(view.angle)<.00001)return;
      ctx.save();
      ctx.translate(width-29,81);
      disk(0,0,15.5,palette.outline);disk(0,0,14.5,palette.label);
      ctx.rotate(heading(0)*RAD);
      ctx.beginPath();ctx.moveTo(0,-11);ctx.lineTo(4,0);ctx.lineTo(-4,0);
      ctx.fillStyle=CORAL;ctx.fill();
      ctx.beginPath();ctx.moveTo(0,11);ctx.lineTo(4,0);ctx.lineTo(-4,0);
      ctx.fillStyle=palette.pin;ctx.fill();
      ctx.restore();
    }

    function drawMarkers(){
      const compact=width<500||height<310;
      const cars=displayed.map(car=>({...car,...screen(car),course:heading(car.course)})).filter(p=>!clipped(p))
        .sort((a,b)=>Number(b.active)-Number(a.active));
      const reserved=[
        {x:0,y:0,w:202,h:56},
        {x:width-140,y:0,w:140,h:54},
        {x:width-49,y:61,w:45,h:41},
        {x:width-58,y:height-156,w:58,h:156},
        {x:width-173,y:height-29,w:173,h:29},
        {x:0,y:height-40,w:115,h:40},
      ];
      hits=[];
      const markers=window.fleetMarkers;
      // Anchor all leader lines at the exact fix. In a shared parking space
      // retain each van's side of the cluster when the selection changes.
      for(const car of cars){
        const size=(compact?50:58)-(car.active?0:4);
        const {rx,ry}=markers.bounds({...car,size});
        const portrait=!!car.model&&!markers.directed(car.course);
        const close=cars.filter(other=>Math.hypot(car.x-other.x,car.y-other.y)<size+6)
          .sort((a,b)=>a.x-b.x||a.y-b.y||a.id.localeCompare(b.id));
        const clustered=close.length>1;
        const angle=Math.PI+close.indexOf(car)*Math.PI*2/close.length;
        const dx=clustered?Math.cos(angle)*58:0;
        const dy=clustered?Math.sin(angle)*58-12:portrait?-ry-14:0;
        const options=[[dx,dy],[dx,-dy],[dx,dy+64],[dx,dy-64]];
        for(let i=0;i<8;i++){
          const a=i*Math.PI/4;
          options.push([Math.cos(a)*72,Math.sin(a)*72]);
        }
        let icon;
        for(const [ox,oy] of options){
          const x=clamp(car.x+ox,rx+6,width-rx-6);
          const y=clamp(car.y+oy,ry+6,height-ry-6);
          const area={x:x-rx,y:y-ry,w:2*rx,h:2*ry};
          const candidate={x,y,area};
          icon ||= candidate;
          if(!reserved.some(b=>collide(b,area))){icon=candidate;break}
        }
        const displaced=Math.hypot(icon.x-car.x,icon.y-car.y)>3;
        const stale=car.stale&&mode!=='replay';
        const parked=!stale&&car.parked;
        reserved.push(icon.area);
        if(displaced)reserved.push({x:car.x-6,y:car.y-6,w:12,h:12});
        hits.push({car,icon,displaced,size,rx,ry,stale,parked});
      }
      ctx.font='700 12px '+font;
      for(const item of hits){
        const {car,icon:{x,y},rx,ry,stale,parked}=item;
        const extra=stale||parked?18:0;
        const w=Math.min(width-12,ctx.measureText(car.plate).width+19+extra);
        const candidates=[];
        for(let i=0;i<5;i++){
          for(const [dx,dy] of [[-w/2,-ry-33-30*i],[-w/2,ry+7+30*i],[rx+8,-13-30*i],[-w-rx-8,-13-30*i]]){
            candidates.push({x:clamp(x+dx,6,width-w-6),y:clamp(y+dy,6,height-32),w,h:26});
          }
        }
        const rect=candidates.find(r=>!reserved.some(b=>collide(b,r)))||candidates[0];
        reserved.push(rect);
        Object.assign(item,{rect,extra});
      }
      const routeBounds=drawTrack();
      drawEnds(reserved);
      if(zones.length||previewZone)drawZones(reserved);
      drawReceiptPins(reserved);
      drawPlaces(reserved,routeBounds);
      if(!flight&&!dragging){
        for(const zone of previewZone?[...zones,previewZone]:zones){
          const {x,y}=screen(zone),r=zone.radius*view.k,h=r*Math.cos(view.tilt);
          reserved.push({x:x-r,y:y-h,w:2*r,h:h*2});
        }
        drawStreets(reserved);
      }
      ctx.textAlign='center';ctx.textBaseline='middle';
      for(const {rect,car,icon,displaced} of hits){
        const {x,y}=icon;
        const line=car.active?CORAL:palette.pin;
        ctx.beginPath();
        if(displaced)ctx.moveTo(car.x,car.y);else ctx.moveTo(x,y);
        ctx.lineTo(x,y);
        ctx.lineTo(clamp(x,rect.x+3,rect.x+rect.w-3),clamp(y,rect.y,rect.y+rect.h));
        ctx.lineWidth=3.5;ctx.strokeStyle=palette.ground;ctx.stroke();
        ctx.lineWidth=1.5;ctx.strokeStyle=line;ctx.stroke();
      }
      for(let i=hits.length-1;i>=0;i--){
        const {rect,car,icon,displaced,size,stale,parked,extra}=hits[i];
        const {x,y,active,course,plate,model}=car;
        if(displaced){
          disk(x,y,5.25,palette.ground);disk(x,y,3.55,active?CORAL:palette.pin);
        }
        markers.draw(ctx,{model,x:icon.x,y:icon.y,size,course,active,parked,stale,light:palette===palettes[1]});
        box(rect,8,active?CORAL:palette.label,active?palette.ground:palette.outline);
        const ink=active?'#321c15':palette.text;
        if(extra){
          const cx=rect.x+13,cy=rect.y+13;
          if(stale){
            disk(cx,cy,7,'#664328');disk(cx,cy,6,'#ffd991');
            ctx.beginPath();ctx.moveTo(cx,cy-3);ctx.lineTo(cx,cy);ctx.lineTo(cx+2.6,cy+1.35);
            ctx.strokeStyle='#664328';ctx.lineWidth=1.4;ctx.stroke();
          }else{
            box({x:cx-7,y:cy-7,w:14,h:14},4,ink);
            ctx.font='700 10px '+font;ctx.fillStyle=active?CORAL:palette.label;
            ctx.fillText('P',cx,cy);
          }
        }
        ctx.fillStyle=ink;ctx.font='700 12px '+font;
        ctx.fillText(plate,rect.x+(rect.w+extra)/2,rect.y+13,Math.max(1,rect.w-10-extra));
      }
    }

    function scaleBar(){
      const meters=scaleAt(view.y)/view.k;
      if(!Number.isFinite(meters)||meters<1e-10)return;
      const limit=Math.min(90,width*.24)*meters;
      const order=10**Math.floor(Math.log10(limit));
      const distance=order*(limit>=5*order?5:limit>=2*order?2:1);
      const length=distance/meters;
      const label=distance>=1000?distance/1000+' км':distance+' м';
      ctx.font='600 11px '+font;ctx.textAlign='left';ctx.textBaseline='middle';
      const y=height-13;
      ctx.strokeStyle=palette.ground;ctx.lineWidth=3;
      ctx.strokeText(label,16,y-13);ctx.fillStyle=palette.text;ctx.fillText(label,16,y-13);
      ctx.beginPath();ctx.moveTo(16,y-4);ctx.lineTo(16,y);ctx.lineTo(16+length,y);ctx.lineTo(16+length,y-4);
      ctx.lineWidth=3.5;ctx.stroke();
      ctx.strokeStyle=palette.text;ctx.lineWidth=1.5;ctx.stroke();
    }
    function draw(now){
      frame=null;
      if(paused||!width||!height)return;
      advance(Number.isFinite(now)?now:performance.now());
      matrix=projection(view);
      if(refreshBase){drawBase();refreshBase=false}
      ctx.setTransform(dpr,0,0,dpr,0,0);
      ctx.clearRect(0,0,width,height);
      drawMarkers();scaleBar();compass();
      if(flight||tweens.size)invalidate();
      if(failed||!inBounds(view)){
        ctx.fillStyle=palette.land;ctx.font='500 11px '+font;ctx.textAlign='center';
        ctx.fillText(failed?'Подложка недоступна':'Вне карты Баку и Апшерона',width/2,height-51);
      }
    }

    function local(event){
      const rect=canvas.getBoundingClientRect();
      return {x:event.clientX-rect.left,y:event.clientY-rect.top};
    }
    function hit(p){
      const label=hits.find(({rect:r})=>p.x>=r.x&&p.x<=r.x+r.w&&p.y>=r.y&&p.y<=r.y+r.h);
      const pinLabel=receiptHits.find(({rect:r})=>r&&p.x>=r.x&&p.x<=r.x+r.w&&p.y>=r.y&&p.y<=r.y+r.h);
      let near=null,distance=15;
      for(const item of receiptHits){const d=Math.hypot(p.x-item.x,p.y-item.y);if(d<distance){near=item;distance=d}}
      return label||pinLabel||timeLabels.find(({rect:r})=>p.x>=r.x&&p.x<=r.x+r.w&&p.y>=r.y&&p.y<=r.y+r.h)
        ||hits.find(({icon,rx,ry})=>Math.abs(p.x-icon.x)<=rx+3&&Math.abs(p.y-icon.y)<=ry+3)
        ||near||hits.find(({car})=>Math.hypot(p.x-car.x,p.y-car.y)<=12);
    }
    function adjust(from,to,k,angle=view.angle,ms=0,camera=view){
      autoFrame=false;
      const start=world(from,camera);
      const next={...camera,k:clamp(k,.00001,7),angle};
      const end=world(to,next);
      next.x+=start.x-end.x;
      next.y+=start.y-end.y;
      move(next,ms);
    }
    function zoom(delta,point={x:width/2,y:height/2},ms=245){
      const camera=goal();
      if(Number.isFinite(delta))adjust(point,point,camera.k*2**delta,camera.angle,ms,camera);
    }
    let dragging=false;
    canvas.addEventListener('pointerdown',e=>{
      if(paused||e.button>0||pointers.size>=2)return;
      canvas.setPointerCapture?.(e.pointerId);
      pointers.set(e.pointerId,local(e));
      if(pointers.size===1)dragging=false;
      else {dragging=true;interact()}
    });
    canvas.addEventListener('pointermove',e=>{
      if(paused)return;
      const to=local(e), from=pointers.get(e.pointerId);
      if(!from){canvas.style.cursor=picker?'crosshair':hit(to)?'pointer':'grab';return}
      if(!dragging&&Math.hypot(to.x-from.x,to.y-from.y)<4)return;
      if(!dragging){dragging=true;interact()}
      canvas.style.cursor='grabbing';
      pointers.set(e.pointerId,to);
      if(pointers.size===1){adjust(from,to,view.k);return}
      const other=Array.from(pointers.values()).find(p=>p!==to);
      const mid=p=>({x:(p.x+other.x)/2,y:(p.y+other.y)/2});
      const h=Math.cos(view.tilt);
      const dist=p=>Math.max(4,Math.hypot(p.x-other.x,(p.y-other.y)/h));
      const angle=p=>Math.atan2((p.y-other.y)/h,p.x-other.x);
      const turn=view.tilt?angleDelta(angle(from),angle(to)):0;
      adjust(mid(from),mid(to),view.k*dist(to)/dist(from),view.angle+turn);
    });
    function end(e){
      if(!pointers.delete(e.pointerId))return;
      if(!dragging&&e.type==='pointerup'){
        const point=local(e);
        const button=hit(point);
        if(picker)picker(unproject(point));
        else if(button?.receiptId)selectReceipt(button.receiptId);
        else if(Number.isInteger(button?.index))seek(button.index);
        else if(button)select(button.car.id);
      }
      if(!pointers.size){
        if(dragging){
          // A pan can interrupt the camera during the 2D/3D transition.
          // Keep the new centre, then finish the requested tilt after release.
          if(!flight&&view.tilt!==desiredTilt)set3D(desiredTilt>0);
          invalidate(!!view.tilt);
        }
        dragging=false;
        canvas.style.cursor=picker?'crosshair':'grab';
      }
    }
    for(const name of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(name,end);
    canvas.addEventListener('wheel',e=>{
      if(paused)return;
      e.preventDefault();interact();
      zoom(clamp(-e.deltaY*(e.deltaMode===1?.06:.0025),-1,1),local(e),110);
    },{passive:false});
    canvas.addEventListener('dblclick',e=>{
      if(!paused&&!picker&&!hit(local(e))){interact();zoom(1,local(e))}
    });
    canvas.addEventListener('keydown',e=>{
      if(paused)return;
      const moves={ArrowLeft:[-64,0],ArrowRight:[64,0],ArrowUp:[0,-64],ArrowDown:[0,64]};
      if(!['Home','+','=','-'].includes(e.key)&&!Object.hasOwn(moves,e.key))return;
      e.preventDefault();interact();
      if(e.key==='Home')fit();
      else if(e.key in moves){
        const [dx,dy]=moves[e.key];
        const middle={x:width/2,y:height/2};
        adjust({x:middle.x+dx,y:middle.y+dy},middle,goal().k,goal().angle,160,goal());
      }else zoom(e.key==='-'?-1:1);
    });
    const ro=typeof ResizeObserver!=='undefined'?new ResizeObserver(resize):null,
      mo=typeof MutationObserver!=='undefined'?new MutationObserver(resize):null;
    ro?.observe(host);mo?.observe(document.documentElement,{attributes:true,attributeFilter:['class']});
    function destroy(){pause();ro?.disconnect();mo?.disconnect();base.remove();canvas.remove()}
    return {update,fit,zoom,center,pause,resize,set3D,rotate,setPick,preview,destroy};
  };
})();
