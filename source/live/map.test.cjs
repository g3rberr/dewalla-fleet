'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'map.js'), 'utf8');
const markers = fs.readFileSync(path.join(__dirname, 'markers.js'), 'utf8');
const asset = 'assets/assets/motion/baku.dwr';
const position = {
  latitude: 40.386, longitude: 49.846, speed_kmh: 0, course_deg: 0,
  is_fresh: true, recorded_at: '2026-03-08T11:30:00Z',
};

function fleet() {
  const vehicles = ['10-AA-001', '10-BB-002'].map((plate_number, i) => ({
    id: String(1 + i), plate_number, model: i ? 'transit' : 'sprinter',
    position: {...position, course_deg: i ? 135 : 45},
  }));
  return {vehicles, selectedId: '1', point: vehicles[0].position, track: [], mode: 'fleet'};
}

// Retain the latest painted labels and marker angles. Counting road segments
// instead of storing every stroke keeps the map fixture cheap to render.
function context2d(canvas) {
  const stack = [];
  let x = 0, y = 0, angle = 0;
  return {
    canvas, labels: [], angles: [], disks: [], ellipses: [], logos: 0, clears: 0, segments: 0, strokes: 0,
    save() { stack.push([x, y, angle, this.textAlign]); },
    restore() { [x, y, angle, this.textAlign] = stack.pop(); },
    setTransform(a, b, c, d, tx, ty) { x = tx; y = ty; angle = Math.atan2(b, a); },
    translate(dx, dy) { x += dx; y += dy; },
    rotate(radians) { angle += radians; this.angles.push(radians); },
    scale() {},
    createLinearGradient() { return {addColorStop() {}}; },
    clearRect() { this.clears++; this.labels = []; this.angles = []; this.disks = []; this.ellipses = []; this.logos = 0; },
    ellipse(cx,cy,rx,ry) { this.ellipses.push({cx,cy,rx,ry}); },
    measureText(text) { return {width: String(text).length * 7}; },
    fillText(text, tx, ty) {
      const width = this.measureText(text).width;
      const offset = this.textAlign === 'center' ? 0 : this.textAlign === 'right' ? -width / 2 : width / 2;
      this.labels.push({text, x: x + tx + offset, y: y + ty, width, angle});
    },
    stroke(path) { this.strokes++; this.segments += path?.segments ?? 0; },
    lineTo() { this.segments++; },
    fill(path) { if (path?.svg && this.fillStyle === '#ed0000') this.logos++; },
    beginPath() {}, closePath() {}, moveTo() {}, fillRect() {},
    roundRect() {}, arc(cx, cy, r) { this.disks.push({cx: x + cx, cy: y + cy, r}); }, strokeText() {},
  };
}

function fixture({reduced = false, fleetTrip, streetData} = {}) {
  const events = [], selected = [], receipts = [], requests = [], frames = new Map(), timers = new Map();
  const buildings = [];
  let time = 0, next = 0;
  class Element {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.handlers = {};
      this.style = {};
      this.clientWidth = this.width = 840;
      this.clientHeight = this.height = 520;
      if (tag === 'canvas') this.context = context2d(this);
    }
    getBoundingClientRect() { return {x: 25, y: 40, left: 25, top: 40, width: this.clientWidth, height: this.clientHeight}; }
    append(...children) { for (const child of children) { this.children.push(child); child.parentElement = this; } }
    setAttribute(name, val) { this[name] = val; }
    addEventListener(name, callback) { (this.handlers[name] ??= []).push(callback); }
    setPointerCapture() {}
    getContext(type) { assert.equal(type, '2d'); return this.context; }
  }
  const host = new Element('section');
  const document = {createElement: tag => new Element(tag), documentElement: {classList: {contains: () => false}}};
  const sandbox = {
    document, devicePixelRatio: 1, performance: {now: () => time},
    ...(streetData ? {Response, Uint8Array, DecompressionStream} : {}),
    matchMedia: () => ({matches: reduced}), fleetTrip,
    fleetCity: {create: () => ({load() {}, draw(ctx, view) { buildings.push(view); }})},
    Path2D: class {
      constructor(svg) { this.svg = svg; }
      segments = 0;
      moveTo() {}
      lineTo() { this.segments++; }
      closePath() {}
    },
    requestAnimationFrame(fn) { frames.set(++next, fn); return next; },
    cancelAnimationFrame(id) { frames.delete(id); },
    setTimeout(fn, delay) { timers.set(++next, {fn, due: time + delay}); return next; },
    clearTimeout(id) { timers.delete(id); },
    setInterval() { assert.fail('Unexpected polling loop'); },
    fetch: async (url, opts) => {
      requests.push(url);
      assert.equal(opts.mode, 'same-origin');
      if (streetData && url === 'city/streets.bin') return new Response(JSON.stringify(streetData));
      assert.equal(String(url).replace(/^\.?\//, ''), asset, 'only the packaged Baku map may load');
      const file = fs.readFileSync(path.join(__dirname, '../../dist/client', asset));
      return new Response(file);
    },
  };
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext(markers, context, {filename: 'markers.js', timeout: 1000});
  vm.runInContext(source, context, {filename: 'map.js', timeout: 1000});
  const map = sandbox.createFleetMap(host, {
    select: id => selected.push(id), selectReceipt:id=>receipts.push(id), seek:i=>events.push(i), interact: () => events.push('interaction'),
  });
  const canvas = () => host.children.filter(node => node.tagName === 'CANVAS');
  const overlay = () => canvas()[1].context;
  function fire(type, x, y, extra = {}) {
    const target = canvas()[1], rect = host.getBoundingClientRect();
    const event = {
      type, target, pointerId: 7, pointerType: 'mouse', button: 0,
      buttons: type === 'pointerup' ? 0 : 1, isPrimary: true,
      offsetX: x, offsetY: y, clientX: x + rect.left, clientY: y + rect.top,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...extra,
    };
    for (let node = target; node; node = node.parentElement) {
      event.currentTarget = node;
      for (const fn of node.handlers[type] ?? []) fn.call(node, event);
      node['on' + type]?.(event);
      if (event.stopped) break;
    }
    return event;
  }
  async function settle(onFrame) {
    await new Promise(resolve => setImmediate(resolve));
    let count = 0;
    for (; frames.size || timers.size; count++) {
      assert.ok(count < 300, 'map never returned to idle');
      time += 1000 / 60;
      for (const [id, timer] of timers) {
        if (time >= timer.due) { timers.delete(id); timer.fn(); }
      }
      const batch = [...frames.values()];
      frames.clear();
      for (const fn of batch) fn(time);
      if (batch.length) onFrame?.();
      await Promise.resolve();
    }
    return count;
  }
  function label(plate) {
    const item = overlay().labels.find(l => l.text === plate);
    assert.ok(item, 'missing painted label ' + plate);
    assert.equal(item.angle, 0, 'marker rotation leaked into plate ' + plate);
    assert.ok(item.x >= item.width / 2 && item.x <= host.clientWidth - item.width / 2);
    assert.ok(item.y > 0 && item.y < host.clientHeight);
    return item;
  }
  return {map, selected, receipts, events, requests, frames, timers, canvas, overlay, label, fire, settle, buildings};
}

test('loads only the packaged map on first update and remains idle with unchanged data', async () => {
  const f = fixture();
  f.map.resize();
  assert.equal(f.requests.length, 0);
  assert.equal(f.frames.size, 0);
  const data = fleet();
  f.map.update(data);
  await f.settle();
  assert.equal(f.requests.length, 1);
  assert.equal(f.canvas().length, 2);
  const base = f.canvas()[0].context;
  assert.ok(base.segments > 100 && base.strokes > 0, 'road geometry was not drawn');
  const counts = [base.strokes, f.overlay().clears];
  for (let i = 0; i < 10; i++) f.map.update(structuredClone(data));
  assert.equal(f.frames.size, 0);
  assert.equal(f.timers.size, 0);
  assert.deepEqual([base.strokes, f.overlay().clears], counts);
  assert.equal(f.requests.length, 1);
  f.map.zoom(1);
  assert.equal(f.frames.size, 1);
  f.map.pause();
  assert.equal(f.frames.size, 0);
  f.map.update(data);
  await f.settle();
  assert.equal(f.requests.length, 1);
  assert.ok(f.overlay().clears > counts[1]);
});

test('both plates at one parking location are visible and selectable by their labels', async () => {
  const f = fixture();
  f.map.update(fleet());
  await f.settle();
  const a = f.label('10-AA-001'), b = f.label('10-BB-002');
  assert.equal(f.overlay().logos, 2, 'both known models must be drawn as vans');
  assert.ok(Math.abs(a.x - b.x) >= a.width || Math.abs(a.y - b.y) >= 12, 'plate labels overlap');
  for (const [label, id] of [[b, '2'], [a, '1']]) {
    const {x, y} = label;
    f.fire('pointerdown', x, y);
    f.fire('pointerup', x, y);
    f.fire('click', x, y);
    await f.settle();
    assert.equal(f.selected.at(-1), id);
  }
});

test('a change of course rotates the active marker without requesting a new basemap', async () => {
  const f = fixture();
  const data = fleet();
  data.vehicles.length = 1;
  data.point.speed_kmh = 45;
  data.point.course_deg = 30;
  f.map.update(structuredClone(data));
  await f.settle();
  const initial = [...f.overlay().angles];
  f.label('10-AA-001');
  const strokes = f.canvas()[0].context.strokes;
  data.point.course_deg = 120;
  f.map.update(structuredClone(data));
  await f.settle();
  assert.ok(initial.some(angle => Math.abs(angle - Math.PI / 6) < .001));
  assert.ok(f.overlay().angles.some(angle => Math.abs(angle - 2 * Math.PI / 3) < .001));
  f.label('10-AA-001');
  data.point.course_deg = null;
  f.map.update(data);
  await f.settle();
  assert.deepEqual(f.overlay().angles, [], 'missing course treated as due north');
  f.label('10-AA-001');
  assert.equal(f.canvas()[0].context.strokes, strokes, 'course change must only redraw the overlay');
  assert.equal(f.requests.length, 1);
});

test('a parked van without a heading keeps a side view and a stale fix replaces P with a clock', async () => {
  const f = fixture();
  const data = fleet();
  data.vehicles.length = 1;
  delete data.point.course_deg;
  f.map.update(structuredClone(data));
  await f.settle();
  const parking = f.label('P');
  assert.equal(parking.y, f.label('10-AA-001').y);
  assert.deepEqual(f.overlay().angles, []);
  data.point.is_fresh = false;
  f.map.update(data);
  await f.settle();
  assert.ok(!f.overlay().labels.some(label => label.text === 'P'));
  const clock = f.overlay().disks.filter(d => d.cx === parking.x && d.cy === parking.y);
  assert.deepEqual(clock.map(d => d.r), [7, 6]);
  assert.deepEqual(f.overlay().angles, []);
  assert.equal(f.overlay().logos, 1);
});

test('wheel zoom and pointer drag change the viewport without selecting a vehicle', async () => {
  const f = fixture();
  f.map.update(fleet());
  await f.settle();
  const start = f.label('10-AA-001');
  const wheel = f.fire('wheel', 300, 180, {deltaY: -120, deltaMode: 0});
  await f.settle();
  assert.equal(wheel.defaultPrevented, true);
  const zoomed = f.label('10-AA-001');
  assert.ok(Math.hypot(start.x - zoomed.x, start.y - zoomed.y) > 2);
  f.fire('pointerdown', 70, 120);
  f.fire('pointermove', 115, 145);
  f.fire('pointerup', 115, 145);
  await f.settle();
  const dragged = f.label('10-AA-001');
  assert.ok(Math.hypot(zoomed.x - dragged.x, zoomed.y - dragged.y) > 20);
  assert.ok(f.events.length >= 2);
  assert.equal(f.selected.length, 0);
  assert.equal(f.requests.length, 1);
  f.map.center();
  f.map.fit();
  f.map.zoom(1);
  f.map.resize();
  await f.settle();
  f.map.pause();
  assert.equal(f.frames.size, 0);
  assert.equal(f.timers.size, 0);
});

test('replay uses the historical point, then follow returns to current GPS', async () => {
  const f = fixture();
  const data = fleet();
  data.vehicles.length = 1;
  data.point.speed_kmh = 34;
  data.point.course_deg = 90;
  const earlier = {
    ...data.point, longitude: 49.844, course_deg: 60, recorded_at: '2026-03-08T11:29:30Z',
  };
  const track = [earlier, {...earlier, longitude: 49.845, recorded_at: '2026-03-08T11:29:45Z'}, data.point];
  f.map.update({...data, mode: 'replay', point: earlier, track});
  await f.settle();
  assert.ok(f.overlay().angles.some(angle => Math.abs(angle - Math.PI / 3) < .001));
  f.map.update({...data, mode: 'follow'});
  await f.settle();
  assert.ok(f.overlay().angles.some(angle => Math.abs(angle - Math.PI / 2) < .001));
  assert.equal(f.requests.length, 1);
});

test('replay keeps the full route in frame and a telemetry gap is never drawn', async () => {
  const f = fixture();
  const data = fleet();
  const start = {...position, longitude: 49.819, recorded_at: '2026-03-08T11:28:00Z'};
  const playback = {...data, mode: 'replay', point: start, track: [start, position]};
  f.map.update(playback);
  await f.settle();
  const first = f.label('10-AA-001');
  const before = f.overlay().segments;
  const streets = f.canvas()[0].context.strokes;
  f.map.update({...playback, point: position});
  await f.settle();
  const last = f.label('10-AA-001');
  assert.ok(last.x > first.x + 300, 'map must not chase the historical marker');
  assert.equal(f.canvas()[0].context.strokes, streets);
  assert.ok(!f.overlay().labels.some(l => l.text === '10-BB-002'), 'no live car in replay');
  const next = f.overlay().segments;
  f.map.update({...playback, point: position, track: [
    {...start, recorded_at: '2026-03-08T11:05:00Z'}, position,
  ]});
  await f.settle();
  assert.ok(f.overlay().segments - next < next - before, 'gap must not be joined to the current position');
});

test('pinching at a parking location moves the viewport without selecting a vehicle', async () => {
  const f = fixture();
  f.map.update(fleet());
  await f.settle();
  const before = f.label('10-AA-001');
  const touch = pointerId => ({pointerId, pointerType: 'touch'});
  f.fire('pointerdown', 210, 220, touch(1));
  f.fire('pointerdown', 410, 220, touch(2));
  f.fire('pointermove', 510, 220, touch(2));
  f.fire('pointerup', 510, 220, touch(2));
  f.fire('pointerup', 210, 220, touch(1));
  await f.settle();
  assert.ok(f.label('10-AA-001').x > before.x + 60);
  assert.deepEqual(f.selected, []);
  assert.ok(f.events.length > 0);
});

test('3D tilt and rotation keep headings and buildings aligned while labels stay level', async () => {
  const f = fixture();
  const data = fleet();
  data.vehicles.length = 1;
  f.map.update(data);
  await f.settle();
  assert.equal(f.buildings.length, 0);
  f.map.set3D(true);
  assert.ok(await f.settle() > 5);
  f.map.rotate(30);
  assert.ok(await f.settle() > 5);
  const {matrix: [a,b,c,d], k, tilt, moving} = f.buildings.at(-1);
  assert.equal(moving, false, 'final frame must use the detailed building layer');
  assert.ok(f.buildings.some(v => v.moving));
  const h = Math.cos(tilt);
  assert.ok(0 < h && h < 1);
  const close = (x,y) => assert.ok(Math.abs(x-y) < 1e-6);
  close(a*d-b*c, k*k*h);
  close(-c/k, .5);
  close(b/(k*h), .5);
  const heading = 75 * Math.PI / 180;
  close(f.overlay().angles[0], Math.atan2(Math.sin(heading), Math.cos(heading)*h));
  f.label('10-AA-001');
  assert.ok(f.overlay().disks.some(d => d.cy === 81 && d.r === 15.5));
  f.map.set3D(false);
  await f.settle();
  assert.equal(f.overlay().angles.length, 1, 'north up removes the rotated compass');
  close(f.overlay().angles[0], Math.PI / 4);
  assert.equal(await f.settle(), 0);
});

test('pick mode inverts a tilted, rotated and zoomed map, including the pinch anchor', async () => {
  const f = fixture();
  const zone = {latitude:40.389, longitude:49.839, radiusM:128, name:'Склад'};
  const data = {...fleet(), zones:[zone, {...zone, radiusM:-1}]};
  f.map.set3D(true);
  f.map.rotate(-30);
  f.map.update(data);
  await f.settle();
  const points = [];
  f.map.setPick(p => points.push(p));
  assert.equal(f.canvas()[1].style.cursor, 'crosshair');
  const tap = (x,y) => { f.fire('pointerdown',x,y); f.fire('pointerup',x,y); };
  function check(x,y) {
    tap(x,y);
    assert.ok(Math.abs(points.at(-1).latitude-zone.latitude) < 1e-9);
    assert.ok(Math.abs(points.at(-1).longitude-zone.longitude) < 1e-9);
  }
  assert.equal(f.overlay().ellipses.length, 1);
  const initial = f.overlay().ellipses[0];
  assert.ok(initial.rx > initial.ry);
  check(initial.cx,initial.cy);
  f.fire('wheel',initial.cx,initial.cy,{deltaY:-240,deltaMode:0});
  await f.settle();
  assert.ok(f.overlay().ellipses[0].rx > initial.rx);
  check(initial.cx,initial.cy);
  const touch = pointerId => ({pointerId, pointerType:'touch'});
  f.fire('pointerdown',initial.cx,initial.cy,touch(1));
  f.fire('pointerdown',initial.cx+90,initial.cy,touch(2));
  f.fire('pointermove',initial.cx+110,initial.cy+52,touch(2));
  f.fire('pointerup',initial.cx+110,initial.cy+52,touch(2));
  f.fire('pointerup',initial.cx,initial.cy,touch(1));
  await f.settle();
  assert.equal(points.length, 2, 'pinching should not create a zone');
  check(initial.cx,initial.cy);
  const label = f.label('10-AA-001');
  tap(label.x,label.y);
  assert.equal(points.length, 4, 'pick mode takes priority over marker selection');
  assert.deepEqual(f.selected, []);
  f.map.setPick(null);
  tap(label.x,label.y);
  assert.deepEqual(f.selected, ['1']);
});

test('a follow camera and an observed turn settle in finite frames through north', async () => {
  const f = fixture();
  const first = {...position, speed_kmh:25, course_deg:355};
  const next = {...first, course_deg:5, longitude:49.8469, recorded_at:'2026-03-08T11:30:12Z'};
  const data = fleet();
  data.vehicles.length = 1;
  f.map.set3D(true);
  f.map.update({...data, mode:'follow', point:first});
  await f.settle();
  const start = f.label('10-AA-001');
  const length = f.buildings.length;
  const samples = [];
  f.map.update({...data, mode:'follow', point:next});
  const frames = await f.settle(() => samples.push(f.overlay().angles[0]));
  assert.ok(frames > 10 && frames < 40);
  assert.ok(samples.every(a => Math.cos(a) > .95), 'turn traversed the long way around');
  assert.ok(samples.some(a => Math.abs(Math.sin(a)) < .05));
  assert.ok(f.buildings.length > length);
  assert.ok(Math.abs(f.label('10-AA-001').x - start.x) < 1e-6);
  f.map.update({...data, mode:'follow', point:next});
  assert.equal(await f.settle(), 0);
  f.map.rotate(90);
  f.map.pause();
  assert.equal(await f.settle(), 0);
});

test('reduced motion applies camera and tracker changes in a single frame each', async () => {
  const f = fixture({reduced:true}), data = fleet();
  data.vehicles.length = 1;
  f.map.update(data);
  await f.settle();
  for (const change of [
    () => f.map.set3D(true), () => f.map.rotate(-30), () => f.map.center(),
    () => f.map.zoom(1), () => f.map.fit(),
    () => f.map.update({...data,point:{...position,course_deg:150}}),
    () => f.map.set3D(false),
  ]) {
    change();
    assert.equal(await f.settle(), 1);
  }
});

test('a day of observations is analysed once, reusing paths and avoiding gaps on replay', async () => {
  let analyses = 0;
  const f = fixture({fleetTrip:{analyze() { analyses++; return {parts:[]}; }}});
  const start = Date.parse(position.recorded_at);
  const track = Array.from({length:2400}, (_,i) => ({
    ...position, longitude:position.longitude+i*.00001, speed_kmh:6, is_fresh:false,
    recorded_at:new Date(start+i*10000).toISOString(), gap_before:i===4,
  }));
  const data = {...fleet(), mode:'replay', track};
  const visit = async i => {
    f.map.update({...data, point:track[i]});
    return f.settle();
  };
  await visit(0);
  const strokes = f.canvas()[0].context.strokes;
  assert.ok(await visit(1) > 1, 'historical fixes may animate despite their age');
  assert.equal(await visit(3), 1, 'a seek should not create movement');
  assert.equal(await visit(4), 1, 'an explicit break should not be crossed');
  await visit(2399);
  assert.equal(f.canvas()[0].context.strokes, strokes);
  assert.equal(analyses, 1);
  assert.equal(await visit(2399), 0);
});

test('temporary zone centres the map and clears without replacing saved zones or replay data', async () => {
  let analyses = 0;
  const f = fixture({fleetTrip:{analyze() { analyses++; return {parts:[]}; }}});
  const zone = {latitude:40.386, longitude:49.844, radiusM:95, name:'Склад'};
  const data = {...fleet(), zones:[zone], track:[position, {
    ...position, longitude:49.845, recorded_at:'2026-03-08T11:30:25Z',
  }]};
  f.map.set3D(true);
  f.map.update(data);
  await f.settle();
  f.map.preview({...zone, name:'АЗС'});
  assert.ok(await f.settle() > 5);
  const temporary = f.overlay().ellipses;
  assert.equal(temporary.length, 1, 'same site should not be drawn twice');
  assert.ok(Math.abs(temporary[0].cx-420) < 1e-6 && Math.abs(temporary[0].cy-260) < 1e-6);
  assert.ok(temporary[0].rx > temporary[0].ry);
  f.label('АЗС');
  f.label('10-AA-001');
  f.label('10-BB-002');
  f.map.update({...data, point:{...position, course_deg:135}});
  await f.settle();
  f.label('АЗС');
  f.map.preview(null);
  assert.equal(await f.settle(), 1);
  assert.ok(!f.overlay().labels.some(l => l.text === 'АЗС'));
  f.label('Склад');
  f.map.preview({latitude:40.384, longitude:49.847, name:'Точка'});
  await f.settle();
  f.label('Точка');
  assert.equal(f.overlay().ellipses.length, 1, 'do not invent a radius for a point');
  assert.equal(analyses, 1);
});

test('panning during a change of tilt keeps the new location and completes the requested view', async () => {
  const f = fixture();
  f.map.update({...fleet(),zones:[{...position,radiusM:100}]});
  await f.settle();
  for (const enabled of [true,false]) {
    const start = f.overlay().ellipses[0].cx;
    f.map.set3D(enabled);
    let frame = 0;
    await f.settle(() => {
      if (++frame !== 7) return;
      f.fire('pointerdown',170,130);
      f.fire('pointermove',207,145);
      f.fire('pointerup',207,145);
    });
    const {cx,rx,ry} = f.overlay().ellipses[0];
    assert.ok(cx > start+30);
    assert.ok(Math.abs(ry/rx - (enabled ? Math.cos(.91) : 1)) < 1e-8);
  }
  assert.equal(await f.settle(), 0);
});

test('street names load at street scale, avoid zones, vans and route segments, and read upright', async () => {
  const rad = Math.PI/180;
  const mercator = lat => Math.asinh(Math.tan(lat*rad))/rad;
  const row = (name,p,angle,rank=2) => [name,(p.longitude-49.3)*50000,
    (mercator(40.89)-mercator(p.latitude))*50000,angle,rank];
  const zone = {...position, radiusM:90, longitude:49.840};
  const line = {...position, latitude:40.389};
  const free = {...position, latitude:40.383, longitude:49.844};
  const f = fixture({streetData:[
    row('Near zone',zone,0), row('Near car',position,0), row('Crossing',line,0),
    row('Visible',free,.25), row('Visible',{...free,longitude:49.851},.2),
  ]});
  const data = {...fleet(),mode:'follow',zones:[zone],track:[
    {...line, longitude:49.842}, {...line,longitude:49.850,recorded_at:'2026-03-08T11:31:00Z'},
  ]};
  data.vehicles.length=1;
  f.map.update({...data,mode:'fleet',vehicles:[...data.vehicles,{
    id:'3',position:{...position, longitude:49.96},
  }]});
  await f.settle();
  assert.deepEqual(f.requests,[asset]);
  f.map.update(data);
  await f.settle();
  await f.settle();
  assert.deepEqual(f.requests,[asset,'city/streets.bin']);
  const names = () => f.overlay().labels.filter(l => l.text === 'Visible');
  assert.equal(names().length,1);
  assert.ok(Math.abs(names()[0].angle-.25)<1e-6);
  assert.ok(!f.overlay().labels.some(l => ['Near zone','Near car','Crossing'].includes(l.text)));
  f.map.rotate(180);
  let suppressed = false;
  await f.settle(() => { if (!names().length) suppressed = true; });
  assert.equal(suppressed,true,'do not lay out street text mid-flight');
  assert.equal(names().length,1);
  assert.ok(Math.abs(names()[0].angle)<Math.PI/2);
  assert.equal(f.requests.length,2);
  assert.equal(await f.settle(),0);
});

test('archive labels seek the actual first and last fix and disappear with live mode',async()=>{
  const f=fixture(),data=fleet();
  const start={...position,longitude:49.827,recorded_at:'2026-03-08T11:28:00Z'};
  const endpoints=[{index:0,text:'Начало 15:28'},{index:1,text:'Конец 15:30'}];
  f.map.update({...data,mode:'replay',point:position,track:[start,position],endpoints});
  await f.settle();
  for(const item of endpoints){
    const p=f.label(item.text);
    f.fire('pointerdown',p.x,p.y);f.fire('pointerup',p.x,p.y);
    assert.equal(f.events.at(-1),item.index);
  }
  f.map.update(data);await f.settle();
  assert.ok(!f.overlay().labels.some(l=>l.text.startsWith('Начало')));
});

const payPin=(id,name,latitude=40.395,longitude=49.827,active=false)=>({id,name,latitude,longitude,active});
test('public receipt points are independently labelled/selectable; no vehicle or stop radius is fabricated', async()=>{
  const f=fixture(),a=payPin('a','АЗС-41F'),b=payPin('b','АЗС-13',40.370,49.875);
  f.map.update({mode:'replay',vehicles:[],track:[],receiptPins:[a,b]});
  await f.settle();
  for(const pin of [a,b]){
    const l=f.label(pin.name);f.fire('pointerdown',l.x,l.y);f.fire('pointerup',l.x,l.y);
  }
  assert.deepEqual(f.receipts,['a','b']);assert.deepEqual(f.selected,[]);
  assert.equal(f.overlay().ellipses.length,0);assert.equal(f.overlay().logos,0);
  assert.deepEqual(f.requests,[asset]);
  const p=f.label(a.name);
  f.fire('pointerdown',p.x,p.y);f.fire('pointermove',p.x+12,p.y+6);f.fire('pointerup',p.x+12,p.y+6);
  f.fire('wheel',p.x,p.y,{deltaY:-25,deltaMode:0});await f.settle();assert.deepEqual(f.receipts,['a','b']);
  f.map.update({mode:'replay',vehicles:[],track:[],receiptPins:[]});
  // Even before repaint a removed receipt must not open.
  f.fire('pointerdown',p.x,p.y);f.fire('pointerup',p.x,p.y);await f.settle();
  assert.deepEqual(f.receipts,['a','b']);assert.ok(!f.overlay().labels.some(l=>l.text===a.name));
});
test('co-located public pins use active receipt; conflicting IDs or unknown coordinates do not get painted',async()=>{
  const f=fixture(),a=payPin(12,'СТАНЦИЯ'),b={...a,id:'13',active:true};
  const invalid=[payPin('bad','UNKNOWN',null,80),payPin('lat','BAD LAT',90,45),payPin('zero','ZERO',0,0),
    payPin('collision','AMBIGUOUS'),payPin('collision','AMBIGUOUS',40.4,49.8)];
  f.map.update({mode:'replay',receiptPins:[a,b,...invalid],groupBounds:[a]});await f.settle();
  let pt=f.label(a.name);assert.equal(f.overlay().labels.filter(l=>l.text===a.name).length,1);
  assert.ok(!f.overlay().labels.some(l=>['UNKNOWN','BAD LAT','ZERO','AMBIGUOUS'].includes(l.text)));
  f.fire('pointerdown',pt.x,pt.y);f.fire('pointerup',pt.x,pt.y);assert.deepEqual(f.receipts,['13']);
  f.map.update({mode:'replay',receiptPins:[{...a,active:true},{...b,active:false}],groupBounds:[a]});await f.settle();
  pt=f.label(a.name);f.fire('pointerdown',pt.x,pt.y);f.fire('pointerup',pt.x,pt.y);assert.deepEqual(f.receipts,['13','12']);
});
