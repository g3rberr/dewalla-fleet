"""Bound motion in the pinned Flutter Web build after compose.py's vehicle patch."""


def apply(source: str) -> str:
    def once(old: str, new: str) -> None:
        nonlocal source
        if source.count(old) != 1:
            raise ValueError(f"Unexpected Flutter build near {old[:70]!r}")
        source = source.replace(old, new, 1)

    # AnimationController stores its duration in microseconds. The vehicle
    # state receives Rm() on both didChangeDependencies and didUpdateWidget.
    once("B.QL=new A.aR(4e6)", "B.QL=new A.aR(18e5)")
    once("""Rm(){var s,r,q=this
if(!q.w){s=q.c
s.toString
s=A.aV4(s)
r=s!==!1}else r=!1
if(r){s=q.gtT().r
s=!(s!=null&&s.a!=null)}else s=!1
if(s)q.gtT().ER()
if(!r){s=q.gtT().r
s=s!=null&&s.a!=null}else s=!1
if(s){s=q.gtT()
s.e2()
s.sp(0)}},""", "Rm:fleetVehicle.syncMotion,")

    # A.Lx uses one controller for the camera and polyline. Position-only
    # updates need no polyline ticker. Keep the 500 ms camera movement when
    # the target shifts and the full 3.2 s user-triggered route playback.
    once("""if(A.am(q,B.T,t.l).w.ax){o.w=null
q=o.x""", """const route=o.a.d ? o.a.d.f.length>2 : o.a.c.some(track=>track.f.length>2)
const stationary=o.w.d.a===o.x.a&&o.w.d.b===o.x.b&&o.w.e===o.y
if(stationary)o.w=null
if(A.am(q,B.T,t.l).w.ax||window.matchMedia("(prefers-reduced-motion: reduce)").matches||
   (!a&&!route&&stationary)){o.w=null
q=o.x""")
    once("r.e=A.ca(0,0,a?3200:945,0)", "r.e=A.ca(0,0,a?3200:route?945:500,0)")
    once("r=A.am(b4,B.T,s).w.ax\nif(b0.length===0)",
         'r=A.am(b4,B.T,s).w.ax||window.matchMedia("(prefers-reduced-motion: reduce)").matches\nif(b0.length===0)')
    once("e.push(A.hb(a8.gtr(),new A.aPM(a8,r,b2,n,b1),a9))",
         "if(n.length)e.push(A.hb(a8.gtr(),new A.aPM(a8,r,b2,n,b1),a9))")

    # Slice the visible prefix of List<LatLng> once per frame without
    # allocating an intermediate Dart iterable. Retain the list's Dart type.
    once('p=A.R(A.e3(a,0,A.hr(p,"count",t.S),A.P(a).c),t.uj)',
         "p=A.b(a.slice(0,p),t.q_)")
    return source
