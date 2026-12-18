// Card allocation rings. The existing Flutter widget owns amounts, labels, gestures and
// hit testing. Keep those data and repaint inside the same CustomPaint/RepaintBoundary.
function fleetFocusChange(index, metric) {
  if (index === this.d && metric === this.e) return;
  if (index !== this.d) {
    const current = this.cardFocus;
    const displayed = current ? current.displayed : [];
    this.cardFocus = {
      revision: current ? current.revision + 1 : 1,
      from: displayed, displayed, target: index
    };
  }
  this.S(new A.aNY(this, index, metric));
}

function fleetRingBuilder(context, fraction, label) {
  const focus = this.a.cardFocus;
  // A second, short native TweenAnimationBuilder lets a focus change happen while a
  // reveal is in motion. Reuse the current weights when crossing a boundary quickly.
  if (this.entry === undefined && focus && !this.instant) {
    const child = new A.aNT(this.a, this.b, this.c, this.d, this.e);
    child.entry = fraction;
    child.metric = this.metric;
    return A.iZ(child, label, B.ho, A.ca(0, 0, 155, 0),
      new A.bC("focus/"+focus.revision, t.d), null, new A.ah(0, 1, t._), t.i);
  }
  const elapsed = this.entry === undefined ? fraction : this.entry;
  const blend = this.entry === undefined ? 1 : fraction;
  const painter = new A.a6m(this.b, this.c, this.d.c, this.e, elapsed, this.a.d, null);
  painter.metric = this.metric;
  // The navigation transition can lay out an offstage page long before Flutter
  // actually paints it. Arm the shared introduction on the first visible frame.
  if (!this.instant && !this.a.cardReveal) painter.awaitingPaint = this.a;
  painter.ink = this.d.d;
  painter.blend = blend;
  if (focus) {
    const weights = this.b.map((_, i) => {
      const start = focus.from[i] || 0;
      const end = i === focus.target ? 1 : 0;
      return start + (end - start) * blend;
    });
    focus.displayed = weights;
    painter.weights = weights;
  }
  return A.dG(label, null, null, painter, B.L);
}

// Draw an annular sector with small corner fillets. Full-width rounded line caps
// would hide slivers at the seams and exaggerate the smallest card's contribution.
function fleetSector(canvas, center, radius, width, angle, sweep, color) {
  if (!(sweep > 0) || width <= 0) return;
  const paint = A.aP();
  paint.r = color.gp();
  if (sweep > 2 * Math.PI - 1e-5) {
    paint.c = width;
    paint.b = B.aD;
    canvas.M8(A.n4(center, radius), paint);
    return;
  }
  const outer = radius + width / 2;
  const inner = radius - width / 2;
  const corner = Math.min(1.95, 0.2 * width, sweep * inner * 0.28);
  const end = angle + sweep;
  const outerMargin = corner / outer, innerMargin = corner / inner;
  const at = (r, theta) => [center.a + r * Math.cos(theta), center.b + r * Math.sin(theta)];
  const path = new A.bq($.X().r, B.I, null, null, A.b([], t.v));
  const turn = (tip, next) => path.ad(new A.OL(tip[0], tip[1], next[0], next[1], Math.SQRT1_2));
  path.ad(new A.cB(...at(outer, angle + outerMargin)));
  path.ad(new A.NG(A.n4(center, outer), angle + outerMargin, sweep - 2*outerMargin, false));
  turn(at(outer, end), at(outer - corner, end));
  path.ad(new A.b5(...at(inner + corner, end)));
  turn(at(inner, end), at(inner, end - innerMargin));
  path.ad(new A.NG(A.n4(center, inner), end - innerMargin, 2*innerMargin - sweep, false));
  turn(at(inner, angle), at(inner + corner, angle));
  path.ad(new A.b5(...at(outer - corner, angle)));
  turn(at(outer, angle), at(outer, angle + outerMargin));
  path.ad(new A.hS());
  canvas.dz(path, paint);
}

function fleetPaintRing(canvas, size) {
  $.X();
  const diameter = size.gf_(), center = size.hQ(B.h);
  if (!(diameter > 0)) return;
  if (this.awaitingPaint && !this.awaitingPaint.cardReveal) {
    const owner = this.awaitingPaint;
    owner.cardReveal = "queued";
    window.requestAnimationFrame(() => {
      if (owner.c != null && owner.a != null) {
        owner.S({$0(){ owner.cardReveal = "active"; }});
      }
    });
  }
  const radius = diameter * 0.41;
  const total = this.e;
  const full = 2 * Math.PI;
  const top = -Math.PI / 2;
  if (!(total > 0)) {
    fleetSector(canvas, center, radius, diameter * 0.083, top, full, this.d);
    return;
  }
  const values = this.b;
  const split = values.filter(v => v > 0).length > 1;
  const weights = this.weights || [];
  const strength = weights.reduce((s,v) => s + v, 0);
  const unit = diameter * .102;
  // Each sector starts from its true boundary, and only its trailing tip moves.
  const t0 = Math.max(0, Math.min(1, this.f));
  const progress = t0*t0*(3-2*t0);
  if (progress < 1)
    fleetSector(canvas,center,radius,unit*.85,top,full,this.ink.bh(.085*(1-progress)));
  let start=top;
  for(let i=0;i<values.length;i++) {
    if (!(values[i] > 0)) continue;
    const portion = full * values[i] / total;
    const gap = split ? Math.min(portion*.115, 2.8/radius) : 0;
    const weight = weights[i] || 0;
    const alpha = Math.max(.39,Math.min(1,1-.6*(strength-weight)));
    const width = unit*(.8+.2*progress) + diameter*.023*weight;
    fleetSector(canvas, center, radius + weight*diameter*.006, width,
      start+gap/2, (portion-gap)*progress, this.c[i].bh(alpha));
    start += portion;
  }
}
