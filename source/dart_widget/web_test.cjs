'use strict';

// Run from the repository root after composing this pinned Flutter web build.
// node source/dart_widget/web_test.cjs source/stage/main.dart.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

if (!process.argv[2]) {
  console.error('Usage: node source/dart_widget/web_test.cjs source/stage/main.dart.js');
  process.exit(2);
}

const script = fs.readFileSync(process.argv[2], 'utf8');
const bootstrap = script.indexOf('convertToFastObject($);(function(a)');
assert.ok(bootstrap > 0, 'Unknown Flutter bootstrap');
const listeners = new Set();
const refreshes = [];
let reduced = false;
let visible = true;

const sandbox = {
  matchMedia: () => ({matches: reduced}),
  dewallaSnapshot: {fuel_status: 'loading', gps_status: 'loading'},
  dewallaRefresh: source => refreshes.push(source),
  addEventListener(name, callback) {
    assert.equal(name, 'dewalla-snapshot');
    listeners.add(callback);
  },
  removeEventListener(name, callback) {
    assert.equal(name, 'dewalla-snapshot');
    listeners.delete(callback);
  },
};
sandbox.window = sandbox.self = sandbox;

// Load the compiled classes and integration without launching the browser.
// There is no network access, user account, or live vehicle data in this test.
const {A, B, t, $, dewallaLive} = vm.runInNewContext(
  script.slice(0, bootstrap) + 'return {A,B,t,$,dewallaLive};})()',
  sandbox,
  {timeout: 5000, filename: process.argv[2]},
);

async function checkSnapshots() {
  assert.equal(dewallaLive.active, true);
  const panel = new A.yw(null, B.F7);
  panel.a = {};
  panel.c = {};
  panel.aZ = () => {};
  panel.S = action => action.$0();
  panel.au();
  assert.equal(listeners.size, 1);
  assert.equal(panel.ok.length, 0);
  assert.equal(panel.p4, null);
  assert.equal(panel.k2, true);

  const update = detail => {
    for (const listener of listeners) listener({detail});
  };
  const time = new Date().toISOString();
  const receipt = {
    id: 'one', occurred_at: time, station: 'Test station',
    card_suffix: '1234', liters: '10,5', amount_azn: '14,25',
    vehicle_plate: 'TEST 01',
  };
  const snapshot = {
    gps_status: 'imported', fuel_status: 'imported', synced_at: time,
    vehicles: [
      {id: 'one', plate_number: 'Test-01', name: 'MERCEDES SPRİNTER', position: {
        latitude: 12, longitude: 30, recorded_at: time, speed_kmh: 20,
      }},
      {id: 'two', plate_number: 'Test-02', name: 'FORD TRANSİT', position: {
        latitude: 0, longitude: 0, recorded_at: time,
      }},
    ],
    cards: [{suffix: '1234', card_id: 'card-a'}],
    refuels: [receipt, receipt, {...receipt, id: 'invalid', amount_azn: null}],
  };
  update(snapshot);
  assert.equal(panel.k2, false);
  assert.equal(panel.ok.length, 2);
  assert.equal(panel.ok[0].dewallaModel, 'sprinter');
  assert.equal(panel.ok[1].dewallaModel, 'transit');
  assert.equal(panel.ok[0].as.a, 12);
  assert.equal(panel.ok[0].as.b, 30);
  assert.equal(panel.ok[0].f, B.fU);
  assert.equal(panel.ok[1].as, null);
  assert.equal(panel.p4.length, 1);
  assert.equal(panel.gN().length, 1);
  assert.equal(A.cU(panel.gN()), 14.25);
  assert.equal(A.hN(panel.gN()), 10.5);
  assert.equal(panel.p4[0].as, 'card-a');
  assert.equal(panel.fD(panel.p4[0]), panel.ok[0]);
  assert.equal(A.JJ(panel, panel.ok[0], null).length, 0, 'No synthetic trips');
  const gps = dewallaLive.gps().h(0, 'vehicles');
  assert.equal(gps[0].h(0, 'lat'), 12);
  assert.equal(gps[0].h(0, 'lon'), 30);
  assert.equal(gps[1].h(0, 'lat'), null);

  // The card suffix alone cannot bind a purchase to a vehicle.
  update({...snapshot, refuels: [{...receipt, vehicle_plate: null}]});
  assert.equal(panel.fD(panel.p4[0]), null);
  panel.aDj();
  new A.aJL(panel).$0();
  await Promise.resolve();
  assert.deepEqual(refreshes, ['fuel', 'gps']);

  update({gps_status: 'error', fuel_status: 'error'});
  assert.equal(panel.ry, true);
  assert.equal(panel.ok.length, 0);
  assert.equal(panel.p4, null);
  assert.equal(panel.R8, null);
  update({gps_status: 'empty', fuel_status: 'empty', refuels: []});
  assert.equal(panel.p4.length, 0);
  assert.equal(panel.R8.length, 0);
  dewallaLive.unwatch(panel);
  assert.equal(listeners.size, 0);
  update(snapshot);
  assert.equal(panel.ok.length, 0);
  console.log('PASS Flutter snapshot loading, GPS, fuel totals, assignment, refresh, errors and cleanup');
}

// Drive the real AnimationController with a manual ticker and clock.
const ticker = listener => ({
  a: null,
  rB() { this.a = null; },
  pB() { this.a = listener; },
  l() {},
});
const tick = (controller, micros) => controller.acY(new A.aR(micros));

function checkTruck() {
  assert.equal(B.QL.a, 1800000);
  assert.equal(B.QM.a, 800000);
  const state = new A.a0H(B.h, null, null);
  state.tM = ticker;
  state.a = {c: {a: 'v1'}, d: true};
  state.c = {};
  state.du = () => {};
  state.bg = () => {};
  state.bK();
  const idle = state.gtT();
  const entry = state.gpI();
  assert.ok(idle.gjx() && entry.gjx());
  for (const elapsed of [450000, 800000, 900000, 1350000, 1800000, 1816000]) {
    if (entry.gjx()) tick(entry, elapsed);
    if (idle.gjx()) tick(idle, elapsed);
    assert.ok(Math.abs(idle.x - Math.min(elapsed / 1800000, 1)) < 1e-10);
    assert.ok(Math.abs(entry.x - Math.min(elapsed / 800000, 1)) < 1e-10);
  }
  assert.ok(!idle.gjx() && !entry.gjx());
  for (let i = 0; i < 1000; i++) {
    state.bK();
    state.aU(state.a);
  }
  assert.ok(!idle.gjx() && !entry.gjx());
  const previous = state.a;
  state.a = {c: {a: 'v2'}, d: true};
  state.aU(previous);
  assert.ok(idle.gjx() && entry.gjx());
  tick(idle, 300000);
  visible = false;
  state.Rm();
  assert.ok(!idle.gjx());
  assert.equal(idle.x, 1);
  visible = true;
  state.Rm();
  assert.ok(!idle.gjx());
  reduced = true;
  state.bK();
  assert.equal(idle.x, 0);
  assert.ok(!idle.gjx() && !entry.gjx());
  reduced = false;
  state.bK();
  assert.ok(idle.gjx());
  console.log('PASS timing, no restart on 1000 rebuilds, switch, visibility and reduced motion');

  tick(idle, 1816000);
  state.S = action => action.$0();
  const hover = new A.az_(state, {b: 100, d: 100});
  hover.$1({gcA: () => new A.f(80, 40)});
  assert.equal(Math.round(state.x.a * 10), 6);
  assert.equal(Math.round(state.x.b * 10), -2);
  new A.ayZ(state).$1({});
  assert.equal(state.x, B.h);
  assert.ok(!idle.gjx());
  new A.ayX(state).$1({});
  new A.ayY(state, {b: 100}).$1({d: new A.f(10, 0)});
  assert.equal(state.x.a, .4);
  new A.ayV(state).$0();
  assert.equal(state.x, B.h);
  assert.ok(!idle.gjx());
  console.log('PASS hover, leave, drag and release after settling');
}

function checkMap() {
  const map = Object.create(A.Lx.prototype);
  const points = A.b([new A.cz(0, 1), new A.cz(1, 2), new A.cz(2, 1)], t.q_);
  assert.equal(map.a0M(points, 1), points);
  const section = map.a0M(points, .75);
  assert.equal(section.length, 3);
  assert.equal(section[2].a, 1.5);
  assert.equal(section[2].b, 1.5);
  assert.equal(A.P(section), t.q_);
  assert.equal(points[2].b, 1);
  map.f = true;
  map.c = {};
  map.tM = ticker;
  const controller = A.bL(null, B.QO, null, null, map);
  map.gtr = () => controller;
  let camera = {d: points[0], e: 14};
  map.d = {gaI: () => camera, NO(d, e) { camera = {d, e}; }};
  map.a = {c: [], d: null, e: points[0]};
  map.ME();
  assert.ok(!controller.gjx());
  assert.equal(controller.x, 1);
  map.a.e = points[1];
  map.ME();
  assert.ok(controller.gjx());
  assert.equal(controller.e.a, 500000);
  tick(controller, 500001);
  map.aCr();
  assert.equal(camera.d.a, 1);
  assert.equal(camera.d.b, 2);
  A.C5 = class { a1F() { return {d: points[0], e: 14}; } };
  map.a.c = [{f: points}];
  map.ME();
  assert.ok(controller.gjx());
  assert.equal(controller.e.a, 945000);
  map.a.d = map.a.c[0];
  map.MF(true);
  assert.ok(controller.gjx());
  assert.equal(controller.e.a, 3200000);
  tick(controller, 3201000);
  assert.equal(controller.x, 1);
  assert.ok(!controller.gjx());
  reduced = true;
  map.MF(true);
  assert.ok(!controller.gjx());
  assert.equal(controller.x, 1);
  reduced = false;
  console.log('PASS stationary location, moved point, focus, manual route playback and reduced motion');
}

function checkPaint() {
  $.X = () => ({r: null});
  $.ix = () => [0, 1];
  let saves = 0, labels = 0;
  const cabins = new Set(), boxes = new Set(), translations = [];
  const canvas = {
    c: {
      save() { return ++saves; },
      restore() { --saves; },
      clipRect() {}, translate(...coords) { translations.push(coords); },
      concat() {}, scale() {},
    },
    f7() {}, dK(box) { boxes.add(box); }, dz(cab) { cabins.add(cab); },
  };
  B.ro.aw = () => { labels++; };
  for (const x of [0, .25, .5, .75, 1, 1]) {
    const painter = A.a4f({f: B.fU}, false, {x}, 0, false, true, B.h, 1, 0);
    translations.length = 0;
    painter.aw(canvas, new A.D(480, 240));
    assert.equal(saves, 0);
    assert.equal(translations[1][1], 120 + 6 * Math.sin(x * 2 * Math.PI));
  }
  assert.equal(labels, 6);
  assert.equal(boxes.size, 2);
  assert.equal(cabins.size, 1);
  console.log('PASS geometry reuse, logo, vertical lift and canvas save/restore across 6 paints');
}

function checkVans() {
  function render(model, dark, muted, width, pointer = 0) {
    let saves = 0, logos = 0;
    const transforms = [], paths = [], wheels = [], colors = [];
    B.ro.aw = () => { logos++; };
    const canvas = {
      c: {
        save() { return ++saves; },
        restore() { --saves; },
        clipRect() {}, translate() {}, scale() {},
        concat(matrix) {
          assert.ok(matrix.every(Number.isFinite));
          transforms.push(Array.from(matrix));
        },
      },
      dz(path, paint) {
        assert.ok(path.r.length > 1);
        for (const command of path.r)
          for (const value of Object.values(command))
            if (typeof value === 'number') assert.ok(Number.isFinite(value));
        paths.push(path);
        colors.push(paint.r);
      },
      f7(center, radius) {
        if (radius < 10) wheels.push([center.a, center.b, radius]);
      },
    };
    const car = {dewallaModel: model, f: muted ? B.KH : B.fU};
    const hero = width >= 90;
    const size = new A.D(hero ? width / .71 : width, width);
    const painter = A.a4f(car, dark, {x: 1}, 0, false, hero, new A.f(pointer, 0), 1, 0);
    painter.aw(canvas, size);
    assert.equal(saves, 0);
    assert.equal(logos, width >= 58 ? 1 : 0);
    assert.equal(transforms.length, hero ? 2 : 0);
    return {transforms, paths, wheels, colors};
  }
  const outlines = [];
  for (const model of ['sprinter', 'transit']) {
    const hero = render(model, false, false, 192);
    const mini = render(model, false, false, 44);
    outlines.push(JSON.stringify(mini.paths[0].r));
    assert.ok(hero.paths.length > mini.paths.length);
    // Two distant tires, then two sets of concentric tire, rim and hub.
    assert.equal(hero.wheels.length, 2 + 2 * 3 + 12);
    for (const start of [2, 5]) {
      const center = hero.wheels[start].slice(0, 2);
      for (const circle of hero.wheels.slice(start+1, start+3))
        assert.deepEqual(circle.slice(0, 2), center);
    }
    const repeat = render(model, false, false, 192);
    hero.paths.forEach((shape, i) => assert.equal(repeat.paths[i], shape));
    for (const [dark, muted] of [[true, false], [false, true], [true, true]]) {
      const other = render(model, dark, muted, 192);
      assert.deepEqual(other.wheels, hero.wheels);
      assert.notDeepEqual(other.colors, hero.colors);
      render(model, dark, muted, 70);
    }
    const tilted = render(model, false, false, 192, -.85);
    assert.notDeepEqual(tilted.transforms, hero.transforms);
  }
  assert.notEqual(outlines[0], outlines[1]);
  console.log('PASS Sprinter and Transit payloads, silhouettes, wheels, thumbnails, themes and tilt');
}

async function main() {
  await checkSnapshots();
  A.aV4 = () => visible;
  A.am = () => ({w: {ax: false}});
  $.pt = {CZ$: {a: 0}};
  checkTruck();
  checkMap();
  checkPaint();
  checkVans();
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
