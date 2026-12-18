/* Dashboard timeline and vehicle time buckets. Reuse the native hit regions. */
const fleetPlot = (() => {
  const reduced=typeof matchMedia!=="undefined"&&matchMedia("(prefers-reduced-motion: reduce)");
  const motionOff=()=>Boolean(reduced&&reduced.matches);
  const clamp=x=>Math.max(0,Math.min(1,x));
  const mix=(a,b,t)=>a+(b-a)*t;
  const smooth=x=>x*x*(3-2*x);
  const point=(x,y)=>new A.f(x,y);
  const path=()=>new A.bq($.X().r,B.I,null,null,A.b([],t.v));
  const move=(p,x,y)=>p.ad(new A.cB(x,y));
  const line=(p,x,y)=>p.ad(new A.b5(x,y));
  function paint(color,width=0){
    const p=A.aP();
    p.r=color.gp();
    if(width>0){p.b=B.aD;p.c=width;p.d=B.d_;p.e=B.eE}
    return p;
  }
  function disk(canvas,p,r,color){
    if(r>0)canvas.f7(point(p.x,p.y),r,paint(color));
  }
  function axis(canvas,w,h,isDark){
    const ink=A.bv(isDark?0xffe6dcd7:0xff413125);
    for(let i=0;i<4;i++){
      const y=h*i/3;
      canvas.h4(point(0,y),point(w,y),paint(ink.bh(i===3?.17:.105),.8));
    }
  }
  // Split cubic segments at the head so the fill and line always agree.
  function trace(points,phase,bend){
    const stroke=path(),head={...points[0]};
    move(stroke,head.x,head.y);
    const cursor=clamp(phase)*(points.length-1);
    for(let i=0;i<cursor;i++){
      const a=points[i],b=points[i+1],t=Math.min(1,cursor-i);
      if(a.y===b.y){
        head.x=mix(a.x,b.x,t);head.y=b.y;line(stroke,head.x,head.y);continue;
      }
      const c1=mix(a.x,b.x,bend),c2=mix(a.x,b.x,1-bend);
      const x1=mix(a.x,c1,t),x2=mix(c1,c2,t),x3=mix(c2,b.x,t);
      const x12=mix(x1,x2,t),x23=mix(x2,x3,t);
      head.x=mix(x12,x23,t);head.y=mix(a.y,b.y,smooth(t));
      stroke.ad(new A.mg(x1,a.y,x12,mix(a.y,b.y,t*t),head.x,head.y));
    }
    return {stroke,head,cursor};
  }
  // One batched path for dashed comparison. Preserve the rhythm across joins.
  function comparison(canvas,points,color,phase,bend){
    if(points.length<2||phase<=0)return;
    const dashes=path();
    let x=points[0].x,y=points[0].y,offset=0;
    const period=8.5,on=3.7;
    const cursor=phase*(points.length-1);
    for(let i=0;i<cursor;i++){
      const a=points[i],b=points[i+1];
      const count=a.y===b.y?1:Math.max(8,Math.min(36,Math.ceil(Math.abs(b.y-a.y)*.45)));
      const limit=Math.min(1,cursor-i);
      for(let j=1;j<=count;j++){
        const t=Math.min(limit,j/count);
        const ratio=a.y===b.y?t:smooth(t)+3*bend*t*(1-t)*(1-2*t);
        const x1=mix(a.x,b.x,ratio),y1=mix(a.y,b.y,smooth(t));
        const length=Math.hypot(x1-x,y1-y);
        for(let l=0;l<length-.00001;){
          const visible=offset<on;
          const segment=Math.min(length-l,(visible?on:period)-offset);
          if(visible){
            move(dashes,mix(x,x1,l/length),mix(y,y1,l/length));
            line(dashes,mix(x,x1,(l+segment)/length),mix(y,y1,(l+segment)/length));
          }
          l+=segment;
          offset+=segment;
          if(offset>=period-.00001)offset=0;
          else if(Math.abs(offset-on)<.00001)offset=on;
        }
        x=x1;y=y1;
        if(t===limit)break;
      }
    }
    canvas.dz(dashes,paint(color.bh(.9),1.35));
  }
  function series(canvas,w,h,points,phase,bend,focus,color,surface,leading){
    const {stroke,head,cursor}=trace(points,phase,bend);
    const fill=A.aUp(stroke);
    line(fill,head.x,h);line(fill,points[0].x,h);fill.ad(new A.hS());
    const gradient=A.aP();
    gradient.skF(A.S0(B.h,point(0,h),A.b([color.bh(.27),color.bh(.012)],t.t_),null,B.bX,null));
    canvas.dz(fill,gradient);
    canvas.dz(stroke,paint(color,leading?2.45:2.1));
    for(let i=leading?1:0;i<=cursor;i++){
      const p=points[i],active=i===focus,last=i===points.length-1;
      const changed=p.y!==h&&(!i||points[i-1].y!==p.y);
      if(active||changed)canvas.h4(point(p.x,active?0:p.y),point(p.x,h),paint(color.bh(active?.48:.23),.9));
      if(!active&&!last&&!changed&&(leading||points.length>16))continue;
      if(active||last)disk(canvas,p,active?8:6.7,color.bh(active?.23:.17));
      disk(canvas,p,active?4.7:last?3.9:changed?3.45:2.65,color);
      disk(canvas,p,active?2.55:last?2.1:changed?1.8:1.26,surface);
    }
    if(phase<1&&phase>0&&points.length>1){
      disk(canvas,head,5.9,color.bh(.15));disk(canvas,head,2.4,color);
    }
  }
  function cumulative(canvas,size,model){
    $.X();
    const w=size.a,h=size.b,dark=model.f,data=model.b;
    if(!(w>0&&h>0&&data.length&&data[0].length))return;
    axis(canvas,w,h,dark);
    const phase=motionOff()?1:clamp(model.d),top=Math.max(model.c,1);
    const project=values=>[{x:0,y:h},...values.map((v,i)=>({x:w*(i+1)/values.length,y:h-v*h/top}))];
    if(data.length>1)comparison(canvas,project(data[1]),A.bv(dark?4287541216:4281951385),phase,.43);
    series(canvas,w,h,project(data[0]),phase,.43,model.e==null?-1:model.e+1,A.bv(dark?4294925901:4291970346),A.bv(dark?4280820512:4294967295),true);
  }
  function buckets(canvas,size,model){
    $.X();
    const w=size.a,h=size.b,data=model.b;
    if(!(w>0&&h>0&&data.length))return;
    const top=Math.max(1,B.b.jH(data,B.d7));
    const pts=data.map((v,i)=>({x:w*i/Math.max(1,data.length-1),y:h-v*h/top}));
    series(canvas,w,h,pts,motionOff()?1:clamp(model.e),.42,model.f,model.c,model.d,false);
  }
  function barLabel(context,width,height,metric,value,lit){
    if(!value||width<26||height<23)return null;
    const amount=A.aB(value,metric===2?0:2);
    if(amount.length*5.9>width-4)return null;
    return A.N(amount,null,null,null,A.ag(10.5,B.t.bh(lit?.85:.62),true,7),null,null);
  }
  function growColumn(builder,b,child){
    const fraction=motionOff()?1:A.zG(b,.22*builder.a/builder.b.length,1,B.ci);
    const column=A.aVR(B.dt,child,null,fraction);
    if(!builder.caption||fraction<.84)return column;
    const label=A.mM(builder.caption,clamp((fraction-.84)/.16));
    return A.dk(B.dt,A.b([column,new A.ez(0,4,0,null,null,null,new A.bX(B.H,null,null,label,null),null)],t.p),B.F,B.aw,null);
  }
  return {motionOff,buckets,cumulative,barLabel,growColumn};
})();
