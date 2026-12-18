"""Install the card breakdown motion layer in the Dewalla Flutter web build."""
from pathlib import Path


def apply(source: str) -> str:
    def once(old, new):
        nonlocal source
        assert source.count(old) == 1, old[:100]
        source = source.replace(old, new, 1)
    # Use the card dropdown's complete sorted key list. Otherwise a single-card
    # result recolors every card red when the other card is filtered out.
    once("A.bho(a4,n)", "A.bho(a4,n,p)")
    once("bho(a0,a1){", "bho(a0,a1,cardOrder){")
    once("else f=d[B.f.bf(c,5)]", "else f=d[Math.max(0,cardOrder.indexOf(j[c])) % d.length]")
    module = Path(__file__).with_name('card-rings.js').read_text()
    once('A.a78.prototype={\nDz(a,b){var s=this\nif(a!=s.d||b!==s.e)s.S(new A.aNY(s,a,b))},',
         module + '\nA.a78.prototype={\nDz:fleetFocusChange,')
    once('h=430+40*j\nh=A.ca(0,0,A.am(i,B.T,t.l).w.ax?0:h,0)',
         'instant=A.am(i,B.T,t.l).w.ax||window.matchMedia("(prefers-reduced-motion: reduce)").matches,'
         'h=A.ca(0,0,instant?0:510,0)')
    once('q=p.w?25:21\nreturn A.aui(A.f3(A.i3(B.az,new A.eP(A.iZ(new A.aNT(k,m,p.f,s,n),',
         'q=p.w?23:20\nreturn A.aui(A.f3(A.i3(B.az,new A.eP(A.iZ(Object.assign(new A.aNT(k,m,p.f,s,n),{metric:j,instant}),')
    once('B.E),0.605),o,o),B.ci,h,o,o,new A.ah(0,1,t._),t.i)',
         'B.E),0.63),o,o),B.a0,h,o,o,new A.ah(instant?1:0,instant||k.cardReveal==="active"?1:0,t._),t.i)')
    once('A.aNT.prototype={\n$3(a,b,c){var s=this\nreturn A.dG(c,null,null,new A.a6m(s.b,s.c,s.d.c,s.e,b,s.a.d,null),B.L)},',
         'A.aNT.prototype={\n$3:fleetRingBuilder,')
    start = source.index('A.a6m.prototype={')
    end = source.index('A.aMX.prototype={', start)
    old = source[start:end]
    assert '0.417' in old and '0.109' in old and '0.142' in old and len(old) < 1100
    once(old, '''A.a6m.prototype={
aw:fleetPaintRing,
cZ(a){
  return a.r!==this.r || a.blend!==this.blend || a.f!==this.f || a.e!==this.e ||
    !a.d.j(0,this.d) || a.b!==this.b || a.c!==this.c || a.ink!==this.ink
}}
''')
    return source
