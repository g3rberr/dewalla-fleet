from pathlib import Path
import subprocess,os
os.chdir(Path(__file__).parent)
source=Path('base.js').read_text()
def one(old,new):
    global source
    assert source.count(old)==1,old[:55]
    source=source.replace(old,new,1)
def method(start,stop,code):
    first=source.index(start)
    last=source.index(stop,first)
    one(source[first:last],code)
module=Path('vehicle.js').read_text()
method('A.a4e.prototype={\naw(c2,c3){','\ncZ(a){', module+'\nA.a4e.prototype={\naw:fleetVehicle.paint,')
method('A.ayT.prototype={\n$2(a,b){','\n$S:157}', 'A.ayT.prototype={\n$2:fleetVehicle.stage,')
one('B.QM=new A.aR(67e4)','B.QM=new A.aR(8e5)')
one('B.QL=new A.aR(64e5)','B.QL=new A.aR(4e6)')
one('q=o.w?0:255','q=o.w?0:300')
one('s=A.am(s,B.T,t.l).w.ax\nr.w=s\nif(r.r)','s=A.am(s,B.T,t.l).w.ax||window.matchMedia("(prefers-reduced-motion: reduce)").matches\nr.w=s\nif(r.r)')
one('PO(){var s,r,q,p,o,n=this\nn.aDV()', 'PO(enterVehicle=false){var s,r,q,p,o,n=this\nif(enterVehicle)n.a02();else n.aDV()')
method('a_F(){var s,r,q,p,o,n=this,m=n.af','r2(a){return this.El(a,null)}', '''a_F(){
 const history=this.af;
 if(!history.length){this.fG(this.f);return}
 this.OG(true);
 const last=history.pop();
 this.tz();
 if(this.c!=null)this.S(new A.aEB(this,last));
 this.DM(last.a[3]);
},
El(car,anchor){
 if(this.y===car.a)return;
 this.PO(true);
 if(this.c!=null)this.S(new A.aEK(this,car));
 this.DM(0);
},
''')
code=next(line for line in source.splitlines() if 'A.aBA(h,e,f)' in line)
one(code,code.replace('return A.jW(a,','return fleetTurningCard(A.jW(a,').replace('12,i,430)},','12,i,430),new A.aBC(h,e,f))},'))
one('A.aBC.prototype={\n$0(){return this.b.El(this.c,this.a.a)},', 'A.aBC.prototype={\n$0:fleetBeginTurn,')
one('tz(){var s=this.cR','tz(){this.turningPlate=null;var s=this.cR')
one('$0(){return this.a.cy=this.b}', '$0(){this.a.turningPlate=null;return this.a.cy=this.b}')
one('$0(){return this.a.dx=this.b}', '$0(){this.a.turningPlate=null;return this.a.dx=this.b}')
method('aaj(a,b,c,d){var s=null,r=A.cb(10)', '\ndQ(a,b,c,d)', '''aaj(context,ratio,ink,height){
 const theme=t.G.a(A.m(context).c.h(0,A.K(t.n)));
 const immediate=A.am(context,B.T,t.l).w.ax||window.matchMedia("(prefers-reduced-motion: reduce)").matches;
 const width=Number.isFinite(ratio)?Math.max(0,Math.min(1,ratio)):0;
 const round=A.cb(height/2), nil=null;
 const background=theme.d.bh(0.085);
 const fill=A.c2(nil,nil,B.q,nil,nil,new A.bf(ink.bh(.95),nil,nil,round,nil,nil,B.M),nil,height,nil,nil,nil,nil,nil,nil);
 const tween=A.iZ(new A.aR_(),fill,new A.d0(.25,.05,.22,1),A.ca(0,0,immediate?0:430,0),
   nil,nil,new A.ah(immediate?width:0,width,t._),t.i);
 return A.k5(round,A.qY(tween,background,true),B.aK)
},''')
method('A.a7u.prototype={','A.aOo.prototype={','''A.a7u.prototype={
J(context){
 const n=null, value=this.c;
 const text=A.c3(B.y,A.N(value,n,n,n,A.ag(24,this.d,true,6),n,n),B.E);
 return A.jW(context,text,0,4,new A.bC(value,t.d),220)
}}
''')
one('jW(a,b,c,d,e,f){if(A.am(a,B.T,t.l).w.ax)return b','jW(a,b,c,d,e,f){if(A.am(a,B.T,t.l).w.ax||window.matchMedia("(prefers-reduced-motion: reduce)").matches)return b\nc=Math.min(c,90);d=Math.min(d,8);f=Math.min(f,330)')
one('if(A.am(q,B.T,t.l).w.ax||n.bw)return','if(A.am(q,B.T,t.l).w.ax||n.bw||window.matchMedia("(prefers-reduced-motion: reduce)").matches)return')
one('A.ca(0,0,r.bw?210:325,0)','A.ca(0,0,r.bw?215:285,0)')
one('new A.J4(p.a+"/"+d,A.ba(l,8),!0,h)','A.jW(a0,A.ba(l,8),0,5,new A.bC(p.a+"/"+d,t.d),235)')
if Path('rings/transform.py').exists():
 from rings.transform import apply
 source=apply(source)
if Path('plot/transform.py').exists():
 from plot.transform import apply
 source=apply(source)
from perf import apply as apply_perf
from bind import apply as apply_bind
source=apply_bind(apply_perf(source))
Path('stage/main.dart.js').write_text(source)
subprocess.run(['node','--check','stage/main.dart.js'],check=True)
print('OK', len(source))
