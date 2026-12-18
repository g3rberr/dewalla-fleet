'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {gzipSync} = require('node:zlib');

const source = fs.readFileSync(require.resolve('./city.js'), 'utf8');
const baku = path.join(__dirname, '../../dist/client/city/baku.bin');
const view = {
  matrix: [1, 0, 0, 1, 0, 0], width: 640, height: 420,
  light: false, tilt: Math.PI / 6, metersPerUnit: 1, k: 1, moving: false,
};

function ring(meters, points) {
  const blob = Buffer.alloc(3 + 4 * points.length);
  blob[0] = meters;
  blob.writeUInt16LE(points.length, 1);
  points.forEach(([x, y], i) => {
    blob.writeUInt16LE(x, 3 + 4 * i);
    blob.writeUInt16LE(y, 5 + 4 * i);
  });
  return blob;
}
const block = (x, y, h = 20, w = 20) =>
  ring(h, [[x, y], [x + w, y], [x + w, y + w], [x, y + w]]);

function fixture(body) {
  const requests = [];
  const window = {
    async fetch(url, opts) {
      requests.push({url, ...opts});
      if (body instanceof Error) throw body;
      return new Response(body, {status: body ? 200 : 404});
    },
  };
  vm.runInNewContext(source, {window, Response, DecompressionStream}, {filename:'city.js', timeout: 1000});
  let notifications = 0;
  const create = () => window.fleetCity.create(() => notifications++);
  return {create, layer: create(), requests, count: () => notifications};
}

function paint(layer, options = {}) {
  const stack = [], fills = [], strokes = [];
  let points = [];
  const ctx = {
    save() { stack.push([this.fillStyle, this.strokeStyle, this.lineWidth]); },
    restore() { [this.fillStyle, this.strokeStyle, this.lineWidth] = stack.pop(); },
    moveTo(x, y) { assert.ok(Number.isFinite(x + y)); points.push([x, y]); },
    lineTo(x, y) { this.moveTo(x, y); },
    beginPath() { points = []; },
    closePath() {},
    fill() { if (points.length) fills.push({ink: this.fillStyle.colors ?? this.fillStyle, points}); },
    stroke() { strokes.push({ink: this.strokeStyle, points}); },
    createLinearGradient(...coordinates) {
      assert.ok(coordinates.every(Number.isFinite));
      const colors = [];
      return {colors, addColorStop(offset, color) { colors.push([offset, color]); }};
    },
  };
  layer.draw(ctx, {...view, ...options});
  assert.equal(stack.length, 0);
  assert.equal(ctx.fillStyle, undefined);
  return {fills, strokes};
}

test('loads only on demand and shares one gzip request across map instances', async () => {
  const f = fixture(gzipSync(block(20, 40)));
  const other = f.create();
  assert.equal(paint(f.layer).fills.length, 0);
  assert.equal(f.requests.length, 0);
  await Promise.all([f.layer.load(), other.load(), f.layer.load()]);
  await f.layer.load();
  assert.equal(f.count(), 2);
  assert.deepEqual(f.requests, [{
    url: 'city/baku.bin', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
  }]);
  assert.ok(paint(f.layer).fills.length);
  assert.deepEqual(paint(f.layer), paint(other));
});

test('raw little-endian heights are projected in metres, with a single 5 m fallback', async () => {
  const f = fixture(Buffer.concat([block(70, 120, 25), block(20, 50, 0)]));
  await f.layer.load();
  const result = paint(f.layer, {matrix: [2, 0, 0, 1.5, 6, 8], k: 2, metersPerUnit: 2});
  // Ground order is reversed in the binary. Both roof paths start eastward.
  const roofs = result.fills.filter(({points}) => points.length === 4 && points[1][0] > points[0][0]);
  assert.equal(roofs.length, 2);
  assert.deepEqual(roofs[0].points[0], [46, 80.5]);
  assert.deepEqual(roofs[1].points[0], [146, 175.5]);
  assert.ok(result.strokes.length > 0);
  assert.notDeepEqual(paint(f.layer, {light:true}).fills, paint(f.layer).fills);
});

test('a rotated building has different visible wall shades and reversed winding gives the same roof', async () => {
  const corners = [[30, 30], [65, 30], [65, 65], [30, 65]];
  const options = {matrix: [.8, .45, -.6, .6, 100, 50]};
  const a = fixture(ring(38, corners)), b = fixture(ring(38, corners.reverse()));
  await Promise.all([a.layer.load(), b.layer.load()]);
  const {fills} = paint(a.layer, options);
  assert.deepEqual(fills, paint(b.layer, options).fills);
  assert.equal(fills.length, 4);
  assert.notDeepEqual(fills[1].ink, fills[2].ink);
  assert.ok(Array.isArray(fills.at(-1).ink) && fills.at(-1).ink.length >= 2);
});

test('culling respects high roofs, crossing tiles and camera changes', async () => {
  const f = fixture(Buffer.concat([
    block(90, 460, 160), block(500, 140), block(850, 150), block(50000, 54000),
  ]));
  await f.layer.load();
  const initial = paint(f.layer);
  assert.ok(initial.fills.some(({points}) => points.some(([x,y]) => x === 90 && y === 380)));
  assert.ok(initial.fills.some(({points}) => points.some(([x]) => x === 520)));
  assert.ok(!initial.fills.some(({points}) => points.some(([x]) => x > 800)));
  const pan = paint(f.layer, {matrix: [1, 0, 0, 1, -800, 0]});
  assert.ok(pan.fills.some(({points}) => points.some(([x]) => x === 50)));
  for (const options of [{k:.04}, {width:0}, {tilt:0}, {metersPerUnit:0}]) {
    assert.equal(paint(f.layer, options).fills.length, 0);
  }
});

test('moving mode draws fewer shapes, then all static detail returns', async () => {
  const blocks = Array.from({length: 1000}, (_, i) => block(i % 40 * 15, Math.floor(i / 40) * 15, 8, 12));
  const f = fixture(Buffer.concat(blocks));
  await f.layer.load();
  const still = paint(f.layer), moving = paint(f.layer, {moving: true});
  assert.ok(moving.fills.length > 0 && moving.fills.length < still.fills.length);
  assert.ok(still.strokes.length > moving.strokes.length);
  assert.equal(paint(f.layer).fills.length, still.fills.length);
  assert.equal(f.requests.length, 1);
});

test('unavailable, truncated or corrupt data leave roads and markers intact', async () => {
  for (const invalid of [null, new Error('offline'), Buffer.alloc(0),
    Buffer.from([8, 3, 0, 7]), Buffer.from([31,139,8]), block(5, 5, 0, 0)]) {
    const f = fixture(invalid);
    await f.layer.load();
    await f.layer.load();
    assert.equal(f.count(), 0);
    assert.equal(f.requests.length, 1);
    assert.equal(paint(f.layer).fills.length, 0);
  }
});

test('packaged data renders the Baku centre at the fleet zoom', {skip: !fs.existsSync(baku)}, async () => {
  const f = fixture(fs.readFileSync(baku));
  await f.layer.load();
  const result = paint(f.layer, {
    matrix: [.38, 0, 0, .234, 320 - .38 * 27300, 210 - .234 * 33200],
    tilt: .91, k: .38, metersPerUnit: 1.69,
  });
  assert.ok(result.fills.length > 100);
});
