const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const vm=require('node:vm');
const test=require('node:test');
const src=fs.readFileSync(join(__dirname,'access.js'),'utf8');
const env={window:{},SVGElement:class{}};
vm.runInNewContext(src.replace('window.AtlasAccess=','window.frames={north,south,routeFrames};window.AtlasAccess='),env);
const {north,south,routeFrames}=env.window.frames;
// Flatten the M C S curves for a JS implementation of the two relevant
// SVG DOM methods. All samples use the actual paths in the login document.
function routes(w){
 const traces=new WeakMap();
 function sample(el){
  if(traces.has(el))return traces.get(el);
  const a=el.getAttribute('d').match(/-?[\d.]+/g).map(Number);
  const out=[{x:a[0],y:a[1],d:0}];
  function curve(x1,y1,x2,y2,x3,y3){
   const {x:x0,y:y0}=out.at(-1);
   for(let i=1;i<=200;i++){
    const t=i/200,k=1-t;
    const x=k**3*x0+3*k*k*t*x1+3*k*t*t*x2+t**3*x3;
    const y=k**3*y0+3*k*k*t*y1+3*k*t*t*y2+t**3*y3;
    const p=out.at(-1);
    out.push({x,y,d:p.d+Math.hypot(p.x-x,p.y-y)});
   }
  }
  curve(...a.slice(2,8));curve(2*a[6]-a[4],2*a[7]-a[5],...a.slice(8));
  traces.set(el,out);return out;
 }
 w.SVGElement.prototype.getTotalLength=function(){return sample(this).at(-1).d};
 w.SVGElement.prototype.getPointAtLength=function(d){
  const points=sample(this);
  let i=1;
  while(i<points.length-1&&points[i].d<d)i++;
  const a=points[i-1],b=points[i],t=(d-a.d)/(b.d-a.d);
  return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t}
 }
}
routes(env);
for(const [w,h] of [[472,508],[366,190],[315,92]]){
 test('login lights follow their paths at a constant projected speed on '+w+'×'+h,()=>{
  for(const [d,reverse] of [[north,false],[south,true]]){
   const path=new env.SVGElement();path.getAttribute=()=>d;
   const frames=routeFrames(path,reverse,w,h),head=frames[2];
   assert.equal(head[0].offset,0);
   assert.equal(head.at(-1).offset,1);
   const p=head.map(f=>f.transform.match(/(-?[\d.]+)px/g).map(parseFloat));
   const speeds=[];
   for(let i=0;i<head.length;i++){
    const t=i/(head.length-1);
    const pt=path.getPointAtLength(path.getTotalLength()*(reverse?1-t:t));
    assert(Math.abs(pt.x*w/480-p[i][0])<.01);
    assert(Math.abs(pt.y*h/500-p[i][1])<.01);
    for(const strand of frames){
     assert.equal(strand[i].offset,head[i].offset);
     assert.doesNotMatch(strand[i].transform,/NaN|Infinity|undefined/);
    }
    if(!i)continue;
    const dt=head[i].offset-head[i-1].offset;
    assert(dt>0);
    speeds.push(Math.hypot(p[i][0]-p[i-1][0],p[i][1]-p[i-1][1])/dt);
   }
   assert(Math.max(...speeds)/Math.min(...speeds)<1.02);
  }
 })
}
