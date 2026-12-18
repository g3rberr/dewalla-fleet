'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Path2D {
  constructor(svg) { this.svg = svg; }
}
const window = {};
vm.runInNewContext(fs.readFileSync(require.resolve('./markers.js'), 'utf8'),
  {window, Path2D}, {filename: 'markers.js', timeout: 1000});

function draw(model, course, extra = {}) {
  const transforms = [['scale', 2, 2]], stack = [], angles = [], shapes = [], logos = [];
  const ctx = {
    save() { stack.push([transforms.length, this.fillStyle, this.strokeStyle]); },
    restore() { [transforms.length, this.fillStyle, this.strokeStyle] = stack.pop(); },
    translate(x, y) { transforms.push(['translate', x, y]); },
    scale(x, y) { transforms.push(['scale', x, y]); },
    rotate(angle) { transforms.push(['rotate', angle]); angles.push(angle); },
    createLinearGradient() { return {addColorStop() {}}; },
    fill(path) {
      if (path?.svg) shapes.push(path.svg);
      if (String(this.fillStyle).toLowerCase() === '#ed0000') logos.push(path?.svg);
    },
    stroke(path) { if (path?.svg) shapes.push(path.svg); },
    beginPath() {}, closePath() {},
  };
  for (const name of ['arc', 'roundRect', 'fillRect', 'moveTo', 'lineTo']) {
    ctx[name] = (...args) => shapes.push([name, ...args]);
  }
  window.fleetMarkers.draw(ctx, {
    model, course, x: 120, y: 80, size: 44, active: true, parked: false, stale: false, light: false, ...extra,
  });
  assert.equal(stack.length, 0, 'unbalanced canvas state');
  assert.deepEqual(transforms, [['scale', 2, 2]], 'marker changed the caller transform');
  assert.ok(shapes.length, 'marker drew nothing');
  return {angles, shapes, logos};
}

test('Sprinter and Transit have distinct silhouettes and the same red Dewalla logo', () => {
  for (const light of [false, true]) {
    for (const course of [null, 90]) {
      const a = draw('sprinter', course, {light});
      const b = draw('transit', course, {light});
      assert.notDeepEqual(a.shapes[0], b.shapes[0]);
      assert.ok(a.logos[0]?.length, 'missing red logo path');
      assert.deepEqual(a.logos, b.logos);
    }
  }
});

test('missing or invalid headings keep the side view without rotation', () => {
  for (const model of ['sprinter', 'transit', '']) {
    const side = draw(model, null, {parked: true});
    for (const course of [null, undefined, NaN, -1, 361]) {
      const current = draw(model, course, {parked: true});
      assert.deepEqual(current.angles, []);
      assert.deepEqual(current.shapes, side.shapes);
    }
  }
});

test('a known heading rotates the overhead view clockwise from north', () => {
  for (const model of ['sprinter', 'transit', '']) {
    for (const course of [0, 30, 90, 180, 270, 360]) {
      const {angles} = draw(model, course);
      assert.equal(angles.length, 1);
      assert.ok(Math.abs(angles[0] - course * Math.PI / 180) < 1e-10);
    }
  }
});
