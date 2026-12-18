;(() => {
  'use strict';
  // Paths use a 64-unit local frame. North is the nose of a van with a
  // measured course. A van without a course is a side portrait on a pin.
  const RAD = Math.PI / 180;
  const paths = new Map();
  function shape(d) {
    if (!paths.has(d)) paths.set(d, new Path2D(d));
    return paths.get(d);
  }
  const sprinter = {
    shell: 'M-12 28L-12 -14Q-12 -21 -10 -27Q-9 -31 -5 -31.4L5 -31.4Q9 -31 10 -27Q12 -21 12 -14L12 28Q12 31 9 31L-9 31Q-12 31 -12 28Z',
    window: 'M-10.4 -11L-8.8 -19Q0 -22.3 8.8 -19L10.4 -11Q0 -13.1 -10.4 -11Z',
    roof: 'M-10.4 -7.5Q-10.4 -11.2 -7 -11.6Q0 -12.4 7 -11.6Q10.4 -11.2 10.4 -7.5L10.4 26Q10.4 28 8 28L-8 28Q-10.4 28 -10.4 26Z',
    grille: 'M-6.2 -30.8L6.2 -30.8L4.8 -27.6L-4.8 -27.6Z',
    lamps: 'M-9.9 -24.4L-9.2 -28.3L-6.6 -30L-6.1 -27.8Z M9.9 -24.4L9.2 -28.3L6.6 -30L6.1 -27.8Z',
    side: 'M-30 6L-29.4 -10Q-29 -13 -26 -13L9 -13Q13 -13 15 -10L22 -3L28 -1Q30 0 30 4L30 8L-30 8Z',
    cab: 'M8 -13Q12.7 -13 15 -10L22 -3L28 -1Q30 0 30 4L30 8L8 8Z',
    sideWindow:'M10 -10L13 -10L20 -2L10 -2Z',
    axle: 19, width: 12, length: 31, mirror: 16,
  };
  const transit = {
    shell: 'M-14.9 21L-14.9 -8L-13.4 -19Q-13 -23 -9 -25L-5 -26.4L5 -26.4L9 -25Q13 -23 13.4 -19L14.9 -8L14.9 21Q14.7 25 10 26L-10 26Q-14.7 25 -14.9 21Z',
    window: 'M-12.65 -6.2L-11 -15Q0 -18.3 11 -15L12.65 -6.2L7.8 -7.7L-7.8 -7.7Z',
    roof: 'M-11.2 -2.6L-8.6 -6.3L8.6 -6.3L11.2 -2.6L11.2 18.5L8.6 21L-8.6 21L-11.2 18.5Z',
    grille: 'M-8 -24.15L-5.8 -26.3L5.8 -26.3L8 -24.15L6 -21.2L-6 -21.2Z',
    lamps: 'M-13 -17.9L-11.65 -22.3L-8.7 -24.3L-7.5 -21.4Z M13 -17.9L11.65 -22.3L8.7 -24.3L7.5 -21.4Z',
    side: 'M-27 6L-26 -7Q-25 -10 -23 -10L5 -11Q8 -11 10 -9L17 -4L24 -3Q27 -2 27 3L27 8L-27 8Z',
    cab: 'M2 -11Q8 -11 10 -9L17 -4L24 -3Q27 -2 27 3L27 8L4 8Z',
    sideWindow: 'M4.6 -9L8 -9L15 -3L5.4 -2Z',
    axle: 16.7, width: 15, length: 26.4, mirror: 18.5,
  };
  const badge = 'M16 0L24 0L24 17C24 22.52 19.52 27 14 27C8.48 27 4 22.52 4 17C4 11.48 8.48 7 14 7L15 7L15 15L14 15C12.9 15 12 15.9 12 17C12 18.1 12.9 19 14 19C15.1 19 16 18.1 16 17Z';
  const van = model => model==='sprinter'?sprinter:model==='transit'?transit:null;
  const directed = course => Number.isFinite(course)&&course>=0&&course<=360;
  function bounds({model,course,size}) {
    const v=van(model);
    if(!v)return {rx:13,ry:13};
    const s=size/64;
    if(!directed(course))return {rx:32*s+1,ry:14*s+2};
    const a=Math.abs(Math.sin(course*RAD)), b=Math.abs(Math.cos(course*RAD));
    return {
      rx:Math.max(v.length*a+v.width*b,v.mirror*b+15*a)*s+2,
      ry:Math.max(v.length*b+v.width*a,v.mirror*a+15*b)*s+2,
    };
  }
  function draw(ctx,{model,x,y,size=54,course,active=false,parked=false,stale=false,light=false}){
    const vanShape=van(model), long=vanShape===sprinter;
    const frame=active?'#ff735e':light?'#5c534c':'#f6eadf';
    const dark='#282421', glass='#34312f';
    const primary=stale?'#9d968e':parked?'#b65249':'#e83e38';
    const shade=stale?'#726d67':parked?'#85413c':'#af282b';
    const ridge=stale?'#b2aaa1':'#dcbfb5';
    const roof=stale?'#dedbd6':parked?'#f4ede6':'#fff6ee';
    function paint(d,fill,edge,width=1){
      const path=shape(d);
      if(edge){ctx.strokeStyle=edge;ctx.lineWidth=width;ctx.stroke(path)}
      if(fill){ctx.fillStyle=fill;ctx.fill(path)}
    }
    function disk(x,y,r,ink){
      ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fillStyle=ink;ctx.fill();
    }
    function logo(cx,cy,width){
      ctx.save();ctx.translate(cx-width/2,cy-width/2);ctx.scale(width/28,width/28);
      paint(badge,'#ed0000');ctx.restore();
    }
    function casing(path,fill){
      // The plate carries selection. Use just a soft offset shadow at the body.
      ctx.save();
      ctx.translate(0,1.45);
      paint(path,'#1c15124a','#2119152e',3.3);
      ctx.restore();
      paint(path,fill,light?'#493b34':'#e8d8ca',1.45);
    }
    ctx.save();
    try {
      ctx.translate(x,y);
      ctx.lineCap=ctx.lineJoin='round';
      if(!vanShape){
        disk(0,0,12,light?'#ffffff':'#211e1b');disk(0,0,10,frame);
        const ink=active?'#391c17':light?'#fff':'#211e1b';
        if(directed(course)){
          ctx.rotate(course*RAD);
          paint('M0 -7L5 5L0 2.8L-5 5Z',ink);
        }else disk(0,0,3,ink);
        return;
      }
      const v=vanShape;
      ctx.scale(size/64,size/64);
      if(!directed(course)){
        casing(v.side,roof);
        paint(v.cab,primary);
        paint(v.sideWindow,glass);
        paint(long?'M10.8 -9L12.8 -9L16.3 -5L10.8 -6Z':'M5.8 -8L8 -8L11.5 -5L6 -5.8Z','#b4a99e');
        paint(long?'M-28 -10.2L5 -10.2M-28 3L5 3':'M-24 -8.45L0 -9M-24 2.8L1 2.1',null,ridge,.9);
        paint(long?'M-30 6H30':'M-27 6H27',null,dark,2.4);
        paint(long?'M25 0L29 .5L30 3L27 2Z':'M20 -2L25 -1L26 1.6L23 .8Z','#ffe7b0');
        for(const x of [-v.axle,v.axle]){
          disk(x,8,4.7,dark);disk(x,8,2.7,'#e1dcd6');disk(x,8,1.02,'#5d5754');
        }
        logo(long?-10:-11,long?-3.5:-3,long?10:8.6);
        return;
      }
      ctx.rotate(course*RAD);
      casing(v.shell,long?roof:primary);
      // A contrasting short bonnet and broader grille identify Transit even
      // at small sizes. Sprinter has a taller, narrow ribbed roof.
      if(long)paint('M-12 -7L-12 -14Q-12 -21 -10 -27Q-9 -31 -5 -31.4H5Q9 -31 10 -27Q12 -21 12 -14L12 -7Z',primary);
      paint(long?'M-12 -10L-12 29L-9 30L-8 -10Z M12 -10L12 29L9 30L8 -10Z':'M-15 -7L-15 20L-12 24L-10 -6Z M15 -7L15 20L12 24L10 -6Z',long?ridge:shade);
      paint(long?'M-9 -22L-6 -26L6 -26L9 -22Q0 -24 -9 -22Z':'M-10 -17L-6 -20H6L10 -17Q0 -18.5 -10 -17Z',stale?'#bcb5ab':'#ff8b76');
      paint(v.grille,dark,'#e7d5c7',.85);
      paint(long?'M-4.2 -29.5H4.2':'M-5 -24.5H5M-4 -22.8H4',null,'#bdb5af',.72);
      paint(v.lamps,'#fff2c4');
      paint(v.window,glass,'#231d1c',.85);
      paint(long?'M-8.7 -18Q0 -20.6 8.4 -18L-8.9 -14.4Z':'M-10.1 -14Q0 -16.8 10 -14L-8.4 -10Z','#ab9e92');
      paint(long?'M-11.4 -14L-15.5 -16L-15 -12L-11 -11Z M11.4 -14L15.5 -16L15 -12L11 -11Z':'M-14 -8L-18 -10L-18 -7L-14 -5Z M14 -8L18 -10L18 -7L14 -5Z',dark,'#d7cabe',.9);
      const lacquer=ctx.createLinearGradient(-11,-3,11,0);
      lacquer.addColorStop(0,ridge);lacquer.addColorStop(.14,roof);
      lacquer.addColorStop(.58,stale?'#eeeae5':'#fffdf9');lacquer.addColorStop(.88,roof);
      lacquer.addColorStop(1,ridge);
      paint(v.roof,lacquer,ridge,.94);
      paint(long?'M-8.5 -6V24M8.5 -6V24M-5.6 -6V-1M5.6 -6V-1M-5.6 18V24M5.6 18V24':'M-8 -2H8M-8 17H8M-8 1V14M8 1V14',null,ridge,1.18);
      paint(long?'M-7 29.5H7':'M-8.2 23H8.2L7 25H-7Z',long?null:dark,long?dark:null,2);
      paint(long?'M-11 26L-10.5 30H-8.1L-8.4 26Z M11 26L10.5 30H8.1L8.4 26Z':'M-14 19L-12.8 24H-10L-11.4 19Z M14 19L12.8 24H10L11.4 19Z','#b41e29','#fff0d9',.64);
      logo(0,long?8.7:7.6,long?15.6:14);
    } finally {ctx.restore()}
  }
  window.fleetMarkers=Object.freeze({draw,bounds,directed});
})();
