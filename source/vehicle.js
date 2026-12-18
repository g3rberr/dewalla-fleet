// Geometry in a 64 × 32 local frame. Both projections use the same paths.
// A face is a polygon in (x,y,z) with z normalised to the half-width.
// Each instruction contains ink, opacity, stroke (zero fills), geometry,
// and optionally the smallest rendered vehicle width that shows the detail.
const fleetVanData = (() => {
  // Light, dark, parked in light theme, parked in dark theme.
  const colors = {
    skin:    [0xfffff2ec, 0xff4a302c, 0xfff0ebe6, 0xff3d3733],
    enamel:  [0xfffffcf9, 0xff8e5147, 0xfffefcf9, 0xff615b56],
    seam:    [0xffc6574d, 0xffff8977, 0xff978c83, 0xffa49a91],
    cab:     [0xffdc3838, 0xffff6052, 0xff968b84, 0xff968981],
    top:     [0xffff826c, 0xffff9a7f, 0xffbeb4ac, 0xffb5ada4],
    shade:   [0xff982930, 0xffb33736, 0xff675e5c, 0xff686059],
    tint:    [0xffffcfc0, 0xff723e35, 0xffddd6ce, 0xff514b46],
    glass:   [0xff373331, 0xff302e2c, 0xff504e4b, 0xff302f2e],
    sky:     [0xffa99f93, 0xffb7ada0, 0xffb7b0aa, 0xffa59d96],
    highlight:[0xfffff9ef,0xfffffbef, 0xfffff9f0, 0xfff9f6ec],
    tire:    [0xff29272a, 0xff1a191b, 0xff443f3e, 0xff1e1d1d],
    hub:     [0xff56555a, 0xff514e51, 0xff666162, 0xff535052],
    alloy:   [0xffd5d0ca, 0xffddd7d2, 0xffd1c9c2, 0xffc5bfb9],
    lamp:    [0xfffbe3ab, 0xffffdda1, 0xfff6e5cb, 0xffe6d5bd],
    tail:    [0xffbf282c, 0xffff6655, 0xffb16d66, 0xffc18173],
  };
  const band = (x,y,u,v,d=1) => [x,y,-d,u,v,-d,u,v,d,x,y,d];
  const sprinter = 'M2.4 20.7 L2.8 5.8 C2.85 4.1 3.7 3.4 5.4 3.3 L38 3.3 C42.4 3.3 44.3 3.7 46 5.4 L53.8 13.1 L59 15.1 C60.4 15.65 61 16.9 61.1 18.4 L61.1 22.8 L56 23.8 C55.5 17.7 46 17.7 45.6 23.8 L18.1 23.8 C17.7 17.7 8.2 17.7 7.7 23.8 L2.7 23.3 Z';
  const transit = 'M5.2 22.9 L5.55 9.1 C5.7 7.5 6.7 6.55 8.75 6.45 L31.8 5.8 C35.25 5.75 38.3 5.85 40.1 6.6 L49.4 13 L55.5 13.9 C57.3 14.1 58.6 15.5 58.65 17.4 L58.9 22.8 L53.8 23.9 C53.5 17.5 43.8 17.5 43.4 23.9 L20.3 23.9 C19.9 17.5 10.1 17.5 9.9 23.9 Z';
  const frames = {
    sprinter:{
      depth:5.25,wheels:[12.9,50.8,24.15,4.05],logo:[17,8.35,7.55],
      far:[['tint',.48,0,sprinter],['seam',.52,.42,sprinter]],
      faces:[
        ['hub',.72,0,band(3,22.75,60.9,22.75)],
        ['tint',.98,0,band(4,3.55,42.1,3.5)],
        ['enamel',.9,.45,[5,3.42,-.75,39.4,3.42,-.75],115],
        ['seam',.27,.28,[5,3.42,.4,39.4,3.42,.4],140],
        ['top',1,0,band(39.2,3.4,46,5.4)],
        ['cab',1,0,band(45,4.65,54.1,13.55)],
        ['glass',1,0,[46.15,5.55,-.84,53.7,13.05,-.91,53.7,13.05,.91,46.15,5.55,.84]],
        ['sky',.62,0,[46.55,5.9,-.77,51.25,10.6,-.84,49.05,8.35,.78,46.55,5.9,.77],100],
        ['highlight',.75,.28,[46.9,6.27,-.67,48.7,8.04,-.72],128],
        ['top',1,0,band(53.75,13.08,59.15,15.2)],
        ['cab',1,0,band(59,15.1,61.1,18.35)],
        ['shade',1,0,band(61.1,18.3,61.1,22.95)],
        ['tire',.97,0,[59.6,15.9,-.77,59.6,15.9,.77,61.1,20.5,.57,61.1,20.5,-.57]],
        ['alloy',.9,.35,[60.08,17.4,-.68,60.08,17.4,.68],116],
        ['alloy',.72,.32,[60.56,18.9,-.62,60.56,18.9,.62],116],
        ['lamp',1,0,[59.5,15.9,-1,59.5,15.9,-.73,61.1,18.35,-.67,61.1,18.35,-1]],
        ['lamp',1,0,[59.5,15.9,1,59.5,15.9,.73,61.1,18.35,.67,61.1,18.35,1]],
        ['tire',.99,0,band(61.1,20.45,61.1,22.95)],
        ['alloy',1,0,band(61.2,20.77,61.2,21.8,.33),130],
      ],
      near:[
        ['skin',.86,0,sprinter],
        ['enamel',.53,0,'M3.3 6 C3.45 4.4 4.25 4.1 5.7 4.05 L38.9 4.05 L38.9 7.35 L3.25 10 Z',96],
        ['tint',.44,0,'M3 16.6 L39 13.45 L39 22.7 L18.6 22.7 C17 16.5 9.1 16.5 7.25 22.5 L3 22.1 Z',95],
        ['seam',.55,.32,'M5 6.6 L35.7 6.6 C36.8 6.6 37 7 37 8 L37 15.8 C37 16.8 36.3 17.25 35.4 17.25 L5 17.25',128],
        ['seam',.46,.36,'M28.5 6.65 L28.5 21.5 M6 18.65 L25 18.65',128],
        ['highlight',.36,.32,'M5.7 7.2 L35.8 7.2 M6 18.95 L25 18.95',128],
        ['cab',1,0,'M39.3 3.4 C42.6 3.45 44.4 3.9 46 5.4 L53.8 13.1 L59 15.1 C60.4 15.65 61 16.9 61.1 18.4 L61.1 22.8 L56 23.8 C55.5 17.7 46 17.7 45.6 23.8 L39.25 23.8 Z'],
        ['shade',.54,0,'M39.28 16.45 L59.9 14.95 L55.6 18.15 L39.3 20.7 Z',90],
        ['seam',.94,.52,sprinter],
        ['glass',1,0,'M40.85 6.7 L44.9 6.7 L51.94 13.44 L41 14.05 Z'],
        ['sky',.67,0,'M41.4 7.3 L44.65 7.3 L49.6 12.05 L41.45 10.45 Z',86],
        ['highlight',.75,.33,'M41.65 7.55 L44.4 7.55 L46.25 9.35',112],
        ['shade',.85,.35,'M53.25 14.3 L52.65 18.3 M39.4 4.1 L39.4 22.2',100],
        ['top',.88,.37,'M39.95 14.8 L53.42 13.92 L58.45 15.5',102],
        ['tire',1,.67,'M41.2 15.82 L43 15.82 M33.65 15.82 L35.45 15.82',126],
        ['tire',.96,0,'M50.1 11.6 L51.7 11.3 L52.45 14.1 L50.85 14.75 Z',90],
        ['lamp',1,0,'M56.25 15.97 L59.5 15.95 L61 18.25 L58 17.7 Z'],
        ['highlight',.95,.36,'M57.6 16.5 L59.45 16.65',124],
        ['tail',1,0,'M2.44 13.5 L4.04 13.6 L3.95 19.65 L2.4 19.45 Z'],
        ['highlight',.93,.53,'M2.97 16.8 L3.62 16.8',115],
        ['tire',.94,0,'M2.3 20.5 L8.3 20.65 L7.2 23.54 L2.25 23.4 Z M17.4 20.75 L46.3 20.75 L45.6 23.85 L18 23.85 Z M55.5 20.7 L61.45 20.4 L61.45 22.95 L56 23.85 Z'],
        ['hub',1,.55,'M19 21.5 L38.9 21.5 M40.8 22.85 L44.5 22.85',110],
        ['tire',1,1.26,'M7.85 23.55 C8.6 17.95 17.2 17.95 17.95 23.55 M45.75 23.55 C46.45 17.95 55.1 17.95 55.85 23.55'],
        ['lamp',1,.53,'M20.2 21.87 L21.2 21.87 M35 21.87 L36 21.87',133],
      ]
    },
    transit:{
      depth:5.1,wheels:[15.1,48.6,24.12,4.15],logo:[16.35,9.85,6.32],
      far:[['tint',.53,0,transit],['seam',.55,.45,transit]],
      faces:[
        ['hub',.71,0,band(5.3,22.7,58.8,22.7)],
        ['tint',1,0,band(7.7,6.55,35.8,5.72)],
        ['enamel',.84,.45,[9,6.45,-.58,34,5.8,-.58],118],
        ['top',1,0,band(34.85,5.8,40.18,6.63)],
        ['cab',1,0,band(39.92,6.57,49.52,13.26)],
        ['glass',1,0,[40.8,7.05,-.86,49.4,13.08,-.92,49.4,13.08,.92,40.8,7.05,.86]],
        ['sky',.57,0,[41.35,7.45,-.76,47.5,11.72,-.83,44.1,9.32,.76,41.35,7.45,.76],94],
        ['highlight',.86,.28,[41.45,7.49,-.65,43.25,8.71,-.68],130],
        ['top',1,0,band(49.25,12.95,55.55,13.92)],
        ['cab',1,0,band(55.45,13.9,58.7,16.9)],
        ['shade',1,0,band(58.62,16.83,58.9,23)],
        ['tire',1,0,[57.81,16.03,-.52,57.81,16.03,.52,58.68,17.45,.79,58.8,20.23,.56,58.8,20.23,-.56,58.68,17.45,-.79]],
        ['alloy',.85,.3,[58.64,17.35,-.65,58.64,17.35,.65],125],
        ['alloy',.68,.3,[58.74,18.75,-.6,58.74,18.75,.6],125],
        ['lamp',1,0,[56.1,14.58,-1,56.1,14.58,-.54,58.77,17.8,-.76,58.77,17.8,-1]],
        ['lamp',1,0,[56.1,14.58,1,56.1,14.58,.54,58.77,17.8,.76,58.77,17.8,1]],
        ['tire',1,0,band(58.8,20.18,58.95,22.88)],
        ['alloy',1,0,band(58.85,20.62,58.85,21.7,.35),130],
      ],
      near:[
        ['skin',.86,0,transit],
        ['tint',.56,0,'M5.8 17.9 L35.85 13.3 L35.85 22.1 L20.15 22.6 C18.8 17.2 11.95 17.2 9.6 22.15 L5.8 22.1 Z',91],
        ['enamel',.57,0,'M6.1 10.1 C6.2 8.23 7.13 7.43 9.65 7.33 L35.15 6.55 L35.2 8.96 L6 11.65 Z',94],
        ['seam',.58,.32,'M8 9 L32.8 8.15 C33.6 8.15 33.65 8.6 33.75 9.8 L34.2 14 C34.25 15.2 33.7 15.7 32.5 15.9 L8 17.7',118],
        ['seam',.46,.35,'M25.4 8.36 L26.3 21.25 M8.1 18.6 L25 17.32',124],
        ['highlight',.39,.33,'M8.2 9.44 L32.35 8.66 M8.2 19 L25 17.78',125],
        ['cab',1,0,'M34.22 5.92 C36.7 5.8 38.8 6.05 40.1 6.6 L49.4 13 L55.5 13.9 C57.3 14.1 58.6 15.5 58.65 17.4 L58.9 22.8 L53.8 23.9 C53.5 17.5 43.8 17.5 43.4 23.9 L35.9 23.9 Z'],
        ['shade',.55,0,'M35.3 15.7 L51.5 13.57 L54.75 15.75 L35.72 20.83 Z',90],
        ['seam',.93,.52,transit],
        ['glass',1,0,'M36.1 7.55 L39.25 7.55 L47.7 13.15 L37.15 14.42 Z'],
        ['sky',.7,0,'M36.94 8.2 L39.02 8.2 L45.1 12.25 L37.5 11.3 Z',85],
        ['highlight',.78,.32,'M37.31 8.43 L38.95 8.38 L41.3 9.92',120],
        ['shade',.9,.33,'M47.7 14.8 L47.3 18.7 M34.25 6.7 L35.8 21.2',115],
        ['top',.96,.4,'M36.5 15 L49.25 13.45 L54.8 14.32',104],
        ['tire',1,.7,'M37.13 16.5 L38.9 16.31 M30.9 16.92 L32.7 16.8',130],
        ['tire',.97,0,'M45.35 11.55 L47.1 11.27 L47.86 14.14 L46.05 14.76 Z',92],
        ['lamp',1,0,'M51.05 14.55 L56.23 14.56 L58.69 17.8 L55.23 17.05 Z'],
        ['highlight',.92,.36,'M53.4 15.05 L55.52 15.15 L57 16.3',125],
        ['tail',1,0,'M5.4 12.95 L7.48 13.45 L6.91 18.22 L5.25 18.7 Z'],
        ['highlight',.94,.59,'M5.82 15.84 L6.79 15.73',118],
        ['tire',.94,0,'M5.03 20.77 L10.6 20.63 L9.63 23.85 L4.97 23 Z M19.35 20.82 L44 20.82 L43.38 23.9 L20 23.9 Z M53.12 20.54 L59.16 20.07 L59.15 22.95 L53.8 23.9 Z'],
        ['hub',1,.54,'M21 21.65 L35.75 21.45 M37 22.8 L42.4 22.8',114],
        ['tire',1,1.19,'M10.06 23.57 C10.52 17.92 19.35 17.92 20.07 23.57 M43.55 23.57 C44.07 17.92 53.1 17.92 53.6 23.57'],
        ['lamp',1,.5,'M21.87 21.91 L22.92 21.91',130],
      ]
    }
  };
  return {colors,frames};
})();
// End of shared van drawings.
const fleetVehicle = (() => {
  const rad = Math.PI / 180;
  const planes = [[-14,.55],[-7,.55],[0,1],[7,.55],[14,1]];
  const flat = [[0,1]];
  let ease, geometry;
  const vans=new Map();
  function path(){
    return new A.bq($.X().r,B.I,null,null,A.b([],t.v));
  }
  function sidePath(d){
    const shape=path(), tokens=d.match(/[MLCZ]|-?\d*\.?\d+/g);
    for(let i=0;i<tokens.length;){
      switch(tokens[i++]){
        case 'M': shape.ad(new A.cB(+tokens[i++],+tokens[i++]));break;
        case 'L': shape.ad(new A.b5(+tokens[i++],+tokens[i++]));break;
        case 'C': shape.ad(new A.mg(+tokens[i++],+tokens[i++],+tokens[i++],
          +tokens[i++],+tokens[i++],+tokens[i++]));break;
        case 'Z': shape.ad(new A.hS());break;
        default: throw Error('Invalid van outline');
      }
    }
    return shape;
  }
  function prepareVan(model){
    const {colors,frames}=fleetVanData, van=frames[model];
    const paints=(key,opacity)=>colors[key].map(c=>A.bv(c).bh(opacity).gp());
    const layer=([key,alpha,stroke,data,min=0])=>({
      paint:paints(key,alpha),stroke,min,data,shape:typeof data==='string'?sidePath(data):null
    });
    const [left,right,y,r]=van.wheels;
    const ready={
      far:van.far.map(layer),faces:van.faces.map(layer),near:van.near.map(layer),
      depth:van.depth,logo:van.logo,axles:[new A.f(left,y),new A.f(right,y)],r,
      tire:paints('tire',1),rear:paints('tire',.85),hub:paints('hub',1),alloy:paints('alloy',1),
      vents:[left,right].flatMap(x=>Array.from({length:6},(_,i)=>{
        const angle=i*Math.PI/3;
        return new A.f(x+Math.cos(angle)*r*.41,y+Math.sin(angle)*r*.41);
      })),
    };
    vans.set(model,ready);
    return ready;
  }
  function projectFace(face,m,depth){
    const shape=path(), points=face.data;
    for(let i=0;i<points.length;i+=3){
      const x=points[i]-32,y=points[i+1]-16,z=points[i+2]*depth;
      const w=m[3]*x+m[7]*y+m[11]*z+m[15];
      const u=(m[0]*x+m[4]*y+m[8]*z+m[12])/w;
      const v=(m[1]*x+m[5]*y+m[9]*z+m[13])/w;
      shape.ad(i?new A.b5(u,v):new A.cB(u,v));
    }
    if(!face.stroke)shape.ad(new A.hS());
    return shape;
  }
  function drawVan(canvas,model,scale,pitch,yaw,hero,variant,fill,rim){
    const van=vans.get(model)||prepareVan(model);
    const raw=canvas.c, detail=hero&&scale>=90, unit=scale/64;
    // Keep the side profiles immutable. Reproject only the interconnecting
    // surfaces when the pointer or the entry animation changes the angle.
    if(detail&&(van.pitch!==pitch||van.yaw!==yaw||van.scale!==scale)){
      const matrix=()=>{const m=A.dM();m.a[11]=.0012*unit;m.EW(pitch);m.OF(yaw);return m};
      const side=z=>{
        const m=matrix();m.d4(-32,-16,z,1);
        return A.aTm(A.uT(m.a));
      };
      van.back=side(-van.depth);
      van.front=side(van.depth);
      const m=matrix().a;
      for(const face of van.faces)if(scale>=face.min)face.shape=projectFace(face,m,van.depth);
      van.pitch=pitch;van.yaw=yaw;van.scale=scale;
    }
    function layers(list){
      for(const layer of list){
        if(scale<layer.min)continue;
        const paint=layer.stroke?rim:fill;
        if(layer.stroke)rim.c=Math.max(layer.stroke,.75/unit);
        paint.r=layer.paint[variant];
        canvas.dz(layer.shape,paint);
      }
    }
    function side(front){
      J.aH(raw.save());
      try{
        if(detail)raw.concat(front?van.front:van.back);
        else raw.translate(-32,-16);
        layers(front?van.near:van.far);
        for(const center of van.axles){
          fill.r=(front?van.tire:van.rear)[variant];canvas.f7(center,van.r,fill);
          if(!front)continue;
          fill.r=van.alloy[variant];canvas.f7(center,van.r*.62,fill);
          if(scale>=90){fill.r=van.hub[variant];canvas.f7(center,van.r*.2,fill)}
        }
        if(front&&scale>=125){
          fill.r=van.hub[variant];
          for(const pt of van.vents)canvas.f7(pt,van.r*.088,fill);
        }
        if(front&&scale>=58){
          const [x,y,size]=van.logo;
          raw.translate(x,y);
          B.ro.aw(canvas,new A.D(size,size));
        }
      }finally{raw.restore()}
    }
    if(detail){side(false);layers(van.faces)}
    side(true);
  }
  function syncMotion() {
    // Rm runs for both dependency changes and ordinary widget rebuilds.
    // A completed controller must stay quiet until another vehicle enters.
    const idle=this.gtT();
    if(this.w){
      this.fleetMotionId=undefined;
      if(idle.x!==0||idle.gjx())idle.sp(0);
      return;
    }
    if(A.aV4(this.c)===false){
      if(idle.gjx())idle.sp(1);
      return;
    }
    const id=this.a.c.a;
    if(this.fleetMotionId===id)return;
    this.fleetMotionId=id;
    idle.jt(0); // AnimationController.forward(from: 0)
  }
  function makeGeometry(){
    // Resolve CanvasKit lazily and reuse the immutable shapes across frames.
    const cabin=new A.bq($.X().r,B.I,null,null,A.b([],t.v));
    cabin.ad(new A.cB(38,10));cabin.ad(new A.b5(50,10));cabin.ad(new A.b5(58,17));
    cabin.ad(new A.b5(58,22));cabin.ad(new A.b5(38,22));cabin.ad(new A.hS());
    return {
      cabin, box:A.hB(B.IE,B.dP), glass:A.hB(B.aay,B.oN),
      axles:[new A.f(14,24),new A.f(48,24)]
    };
  }
  function paint(canvas, size) {
    if (size.ga5(0)) return;
    const dark=this.c, muted=this.b.f!==B.fU, hero=this.d;
    const w=size.a, h=size.b;
    const scale=hero ? Math.min(w*.71, h*1.48, this.e?224:h<172?192:236) : Math.min(w,h*1.65,192);
    if (!(scale>0)) return;
    const unit=scale/64, controller=this.y;
    const phase=controller ? controller.x : 0;
    const lift=hero&&phase<1?Math.sin(phase*Math.PI*2)*Math.min(6,h*.045):0;
    const cx=w/2+this.r, cy=h/2+lift;
    const pitch=hero?(-8-8*this.x.b)*rad:0;
    const yaw=hero?(-22+25*this.x.a+this.w)*rad:0;
    const model=this.b.dewallaModel;
    const van=model==='sprinter'||model==='transit';
    const raw=canvas.c, fill=A.aP(), rim=A.aP();
    rim.b=B.aD; rim.c=Math.min(.95, (hero?2:1.55)/unit); rim.d=B.d_; rim.e=B.eE;
    J.aH(raw.save());
    try {
      raw.clipRect(A.dp(new A.p(0,0,w,h)),$.ix()[1],true);
      if(hero){
        const radius=scale*.59;
        const ink=A.b([B.t.bh(dark?.32:.115),B.D],t.t_);
        A.b4l(ink,null);
        const shade=A.aP();
        shade.skF(new A.agi(B.h,radius,ink,null,B.bX,null,null,0));
        J.aH(raw.save());
        raw.translate(w/2,h/2+Math.min(h*.409,unit*(van?12.8:20.8)));
        raw.scale(1,van?.105:.17);
        canvas.f7(B.h,radius,shade);
        raw.restore();
      }
      raw.translate(cx,cy);
      raw.scale(unit,unit);
      if(van)return drawVan(canvas,model,scale,pitch,yaw,hero,(muted?2:0)+(dark?1:0),fill,rim);
      const accent=A.bv(muted?(dark?0xff78716c:0xffa8a29e):(dark?0xffff6250:0xffd9383a));
      const surface=A.bv(dark?0xff26221e:0xffffffff);
      const wheels=A.bv(dark?0xffefece6:0xff373432);
      const body=A.bv(dark?0xff3b2823:0xfffaece8);
      const shell=muted?A.B(body,surface,.4):body;
      const nose=muted?A.bv(0xff847b75):accent;
      geometry ||= makeGeometry();
      const {cabin,box,glass,axles}=geometry;
      for(const [z,alpha] of hero?planes:flat){
        J.aH(raw.save());
        if(hero){
          const m=A.dM();
          m.a[11]=.0012*unit;
          m.EW(pitch); m.OF(yaw); m.d4(0,0,z/unit,1);
          raw.concat(A.aTm(A.uT(m.a)));
        }
        raw.translate(hero?-32:-30,-16);
        fill.r=shell.bh(alpha*(muted?.4:1)).gp();
        canvas.dK(box,fill);
        rim.r=accent.bh(alpha*(muted?.2:.4)).gp();
        canvas.dK(box,rim);
        fill.r=nose.bh(alpha).gp();
        canvas.dz(cabin,fill);
        fill.r=surface.bh(alpha).gp();
        canvas.dK(glass,fill);
        for(const wheel of axles){
          fill.r=wheels.bh(alpha).gp();
          canvas.f7(wheel,4,fill);
          fill.r=surface.bh(alpha).gp();
          canvas.f7(wheel,1.5,fill);
        }
        if((!hero||z===14)&&scale>=78){
          raw.translate(15.65,9.65);
          B.ro.aw(canvas,new A.D(8.7,8.7));
        }
        raw.restore();
      }
    } finally {raw.restore()}
  }
  function stage(context,child){
    const state=this.a, options=state.a, time=state.gpI().x;
    const first=state.f==null, dir=first?1:options.f;
    ease ||= new A.d0(.2,.7,.2,1);
    const progress=first?ease.ai(time):A.zG(time,.16,.91,ease);
    const remaining=1-progress;
    const next=A.a4f(options.c,this.b,state.gtT(),-dir*30*remaining,options.e,true,this.c,progress,
      -dir*(first?35:24)*remaining);
    const layers=A.b([],t.p);
    if(!first&&time<.25){
      const f=A.zG(time,0,.25,B.PN);
      const old=A.a4f(state.f,this.b,state.gtT(),dir*28*f,options.e,true,B.h,1-f,dir*18*f);
      layers.push(A.mM(A.dG(null,null,null,old,B.L),1-f));
    }
    layers.push(A.mM(A.dG(null,null,null,next,B.L),progress));
    return A.dk(B.as,layers,B.F,B.eD,null);
  }
  return {paint,stage,syncMotion};
})();
function fleetTurningCard(card, action) {
  const state=action.b;
  const active=state.turningPlate===action.c.a;
  const builder=new A.aOo();
  builder.$3=(context,turn,content)=>{
    const m=A.dM();
    m.a[11]=.00062;
    m.OF(Math.PI*.5*turn);
    const scale=1+.06*turn;
    for(const i of [0,1,2,3,4,5,6,7]) m.a[i]*=scale;
    return A.mM(A.np(B.H,content,null,m,true),1-.8*turn);
  };
  action.complete=true;
  return new A.dL(active,A.iZ(builder,card,new A.d0(.5,0,.75,0),A.ca(0,0,360,0),
    new A.bC(action.c.a,t.d),active?action:null,new A.ah(0,active?360/380:0,t._),t.i),null);
}
function fleetBeginTurn(){
  const state=this.b, plate=this.c.a;
  if(!state.c)return;
  if(this.complete){
    if(state.turningPlate===plate)state.El(this.c,this.a.a);
    return;
  }
  if(A.am(state.c,B.T,t.l).w.ax||window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    return state.El(this.c,this.a.a);
  state.S({$0(){state.turningPlate=plate}});
}
