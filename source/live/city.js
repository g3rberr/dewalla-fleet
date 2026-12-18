;(() => {
  'use strict';

  // Buildings share the integer world coordinates of the packaged road map.
  // An absent height is represented by a low, uniform mass, never storeys.
  const DEFAULT_HEIGHT = 5;
  const MIN_ZOOM = .16;
  const palettes = [{
    shadow: 'rgba(8,6,6,.34)', roof: '#574f49', high: '#70645a', low: '#504842',
    faces: ['#302b29', '#37312d', '#403832', '#493f37', '#56483b'],
    foot: ['#262324', '#2c2726', '#322c2a', '#39302c', '#44382f'],
    seam: 'rgba(32,26,22,.58)', glint: 'rgba(255,224,190,.45)',
    base: 'rgba(13,10,9,.29)', rim: 'rgba(255,226,194,.13)',
  }, {
    shadow: 'rgba(66,49,32,.16)', roof: '#f5f0e9', high: '#fffdf8', low: '#eae2d7',
    faces: ['#aaa097', '#b9ada1', '#c4b8aa', '#d2c5b5', '#e3d6c6'],
    foot: ['#948b83', '#a19489', '#afa398', '#b9ac9f', '#c7baa9'],
    seam: 'rgba(106,83,60,.41)', glint: 'rgba(255,255,255,.95)',
    base: 'rgba(77,59,45,.16)', rim: 'rgba(139,109,77,.16)',
  }];

  async function decode(buffer) {
    const bytes = new Uint8Array(buffer);
    // Browsers may already have removed Content-Encoding: gzip.
    if (bytes[0] === 31 && bytes[1] === 139 && bytes[2] === 8) {
      const stream = new Response(bytes).body.pipeThrough(new DecompressionStream('gzip'));
      buffer = await new Response(stream).arrayBuffer();
    }
    const data = new DataView(buffer);
    const tiles = new Map();
    let offset = 0, count = 0;
    while (offset < data.byteLength) {
      const height = data.getUint8(offset) || DEFAULT_HEIGHT;
      const n = data.getUint16(offset + 1, true);
      offset += 3;
      if (n < 3 || offset + 4 * n > data.byteLength) throw Error('Invalid building footprint');
      const start = offset;
      let l = 65535, r = 0, t = 65535, b = 0, area = 0;
      let x0 = data.getUint16(start + 4 * (n - 1), true);
      let y0 = data.getUint16(start + 4 * (n - 1) + 2, true);
      for (let i = 0; i < n; i++, offset += 4) {
        const x = data.getUint16(offset, true), y = data.getUint16(offset + 2, true);
        l = Math.min(l, x); r = Math.max(r, x);
        t = Math.min(t, y); b = Math.max(b, y);
        area += x0 * y - y0 * x;
        x0 = x; y0 = y;
      }
      if (!area) continue;
      // Store each ring once. The tile bounds extend beyond the cell when a
      // building straddles its boundary, including the tallest possible roof.
      const key = ((l + r) >> 10) + (((t + b) >> 10) << 7);
      let tile = tiles.get(key);
      if (!tile) {
        tile = {l, r, t, b, height, rings: []};
        tiles.set(key, tile);
      }
      tile.l = Math.min(tile.l, l); tile.r = Math.max(tile.r, r);
      tile.t = Math.min(tile.t, t); tile.b = Math.max(tile.b, b);
      tile.height = Math.max(tile.height, height);
      tile.rings.push({l, r, t, b, start, n, height, reversed: area < 0, area: Math.abs(area) / 2});
      // Yield between batches on slower devices, only during initial decode.
      if (++count % 8192 === 0 && typeof setTimeout === 'function')
        await new Promise(resolve => setTimeout(resolve, 0));
    }
    if (!count) throw Error('Empty building data');
    for (const tile of tiles.values()) tile.rings.sort((a, b) => b.area - a.area);
    return {data, tiles: [...tiles.values()]};
  }

  let pending;
  async function read() {
    const response = await window.fetch('city/baku.bin', {
      mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
    });
    if (!response.ok) throw Error('Building data unavailable');
    return decode(await response.arrayBuffer());
  }

  // Reuse the projected coordinate buffers across camera changes. Only the
  // current view is retained. Changing the colour theme needs no reprojection.
  function project(city, view, pool) {
    const {matrix: [a, b, c, d, e, f], k, tilt, metersPerUnit, width, height, moving} = view;
    const determinant = a * d - b * c;
    const rise = k * Math.sin(tilt) / metersPerUnit;
    const pixels = Math.abs(determinant);
    const minArea = (moving ? 36 : 12) / pixels;
    const budget = Math.min(moving ? 300 : 1450,
      Math.max(90, Math.ceil(width * height / (moving ? 2900 : 585))));
    const aa = Math.abs(a), ab = Math.abs(b), ac = Math.abs(c), ad = Math.abs(d);
    function visible(rect) {
      const x = (rect.l + rect.r) / 2, y = (rect.t + rect.b) / 2;
      const u = (rect.r - rect.l) / 2, v = (rect.b - rect.t) / 2;
      const cx = a * x + c * y + e, rx = aa * u + ac * v;
      const cy = b * x + d * y + f, ry = ab * u + ad * v;
      const lift = rise * rect.height;
      return cx + rx + lift * .6 >= -2 && cx - rx <= width + 2 &&
        cy + ry + lift * .3 >= -2 && cy - ry - lift <= height + 2;
    }

    const rings = [];
    for (const tile of city.tiles) {
      if (!visible(tile)) continue;
      for (const ring of tile.rings) {
        if (ring.area < minArea) break;
        if (visible(ring)) rings.push(ring);
      }
    }
    if (rings.length > budget) {
      rings.sort((u, v) => v.area - u.area);
      rings.length = budget;
    }
    const scene = [];
    for (let i = 0; i < rings.length; i++) {
      const {start, n, height, reversed, area} = rings[i];
      const item = pool[i] ??= {xy: new Float32Array(16)};
      if (item.xy.length < n * 2) item.xy = new Float32Array(n * 2);
      const xy = item.xy;
      const flip = reversed !== (determinant < 0);
      let top = Infinity, bottom = -Infinity;
      for (let j = 0; j < n; j++) {
        const pos = start + (flip ? n - 1 - j : j) * 4;
        const x = city.data.getUint16(pos, true), y = city.data.getUint16(pos + 2, true);
        xy[2 * j] = a * x + c * y + e;
        const sy = xy[2 * j + 1] = b * x + d * y + f;
        top = Math.min(top, sy); bottom = Math.max(bottom, sy);
      }
      item.n = n * 2; item.lift = height * rise;
      item.top = top; item.bottom = bottom; item.area = area * pixels;
      scene.push(item);
    }
    // Ground depth controls occlusion even for towers protruding above the view.
    return scene.sort((u, v) => u.bottom - v.bottom);
  }

  // A single composite path prevents shadows getting darker at every overlap.
  function shadows(ctx, scene, color) {
    ctx.beginPath();
    for (const {xy, n, lift, area} of scene) {
      if (area < 65 || lift < 1) continue;
      const dx = lift * .56, dy = lift * .27;
      for (let j = 0, i = n - 2; j < n; i = j, j += 2) {
        const x = xy[i], y = xy[i + 1], u = xy[j], v = xy[j + 1];
        const shade = (v - y) * dx > (u - x) * dy;
        const ox = shade ? dx : 0, oy = shade ? dy : 0;
        if (!j) ctx.moveTo(x + ox, y + oy);
        else ctx.lineTo(x + ox, y + oy);
        ctx.lineTo(u + ox, v + oy);
      }
      ctx.closePath();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }

  function building(ctx, shape, palette, moving) {
    const {xy, n, lift, top, bottom, area} = shape;
    const detail = !moving && area >= 860;
    const simple = moving || area < 96;
    if (lift > .35) {
      // Clockwise screen rings expose only edges running right-to-left.
      if (simple) ctx.beginPath();
      for (let j = 0, i = n - 2; j < n; i = j, j += 2) {
        const x = xy[i], y = xy[i + 1], u = xy[j], v = xy[j + 1];
        const dx = u - x, dy = v - y;
        if (dx >= 0) continue;
        if (!simple) ctx.beginPath();
        ctx.moveTo(x, y); ctx.lineTo(u, v);
        ctx.lineTo(u, v - lift); ctx.lineTo(x, y - lift); ctx.closePath();
        if (simple) continue;
        // A grazing light from the upper left gives neighbouring walls
        // different values according to the projected outward normal.
        const tone = Math.round(2 - 2 * dy / Math.hypot(dx, dy));
        if (detail && lift > 10 && dx < -5) {
          // Project the vertical rise onto the facade normal, so the colour
          // stops stay parallel to an oblique roofline during rotation.
          const factor = lift * dx / (dx * dx + dy * dy);
          const wall = ctx.createLinearGradient(x, y, x + factor * dy, y - factor * dx);
          wall.addColorStop(0, palette.foot[tone]);
          wall.addColorStop(.9, palette.faces[tone]);
          wall.addColorStop(1, palette.foot[tone]);
          ctx.fillStyle = wall;
        } else ctx.fillStyle = palette.faces[tone];
        ctx.fill();
        if (detail && lift > 5) {
          ctx.strokeStyle = palette.base; ctx.lineWidth = .85;
          ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(u, v); ctx.stroke();
        }
      }
      if (simple) { ctx.fillStyle = palette.faces[1]; ctx.fill(); }
    }

    ctx.beginPath();
    ctx.moveTo(xy[0], xy[1] - lift);
    for (let i = 2; i < n; i += 2) ctx.lineTo(xy[i], xy[i + 1] - lift);
    ctx.closePath();
    if (detail) {
      const roof = ctx.createLinearGradient(0, top - lift, 0, bottom - lift);
      roof.addColorStop(0, palette.high); roof.addColorStop(1, palette.low);
      ctx.fillStyle = roof;
    } else ctx.fillStyle = palette.roof;
    ctx.fill();
    if (simple) return;
    if (detail) {
      ctx.lineWidth = 2.4; ctx.strokeStyle = palette.rim; ctx.stroke();
    }
    ctx.lineWidth = .7; ctx.strokeStyle = palette.seam; ctx.stroke();
    if (!detail) return;
    // Catch the light only along the exposed roof edges. No inferred windows,
    // rooftop equipment or floor counts are drawn.
    ctx.beginPath();
    for (let j = 0, i = n - 2; j < n; i = j, j += 2) {
      if (xy[j] - xy[i] <= xy[j + 1] - xy[i + 1]) continue;
      ctx.moveTo(xy[i], xy[i + 1] - lift); ctx.lineTo(xy[j], xy[j + 1] - lift);
    }
    ctx.lineWidth = .95; ctx.strokeStyle = palette.glint; ctx.stroke();
  }

  function create(onLoaded = () => {}) {
    let city, loading, key, scene;
    const pool = [];
    function load() {
      pending ??= read().catch(() => null);
      return loading ??= pending.then(data => {
        if (!data) return false;
        city = data;
        onLoaded();
        return true;
      });
    }
    function draw(ctx, params) {
      if (!city) return;
      const {matrix, width, height, tilt, metersPerUnit, k, moving, light} = params;
      if (!(width > 0 && height > 0 && k >= MIN_ZOOM && tilt > 0 && metersPerUnit > 0) ||
          ![width,height,k,tilt,metersPerUnit].every(Number.isFinite) ||
          !matrix || matrix.length !== 6 || !matrix.every(Number.isFinite)) return;
      const next = [width, height, tilt, metersPerUnit, k, !!moving, ...matrix].join('/');
      if (next !== key) {
        scene = project(city, params, pool);
        key = next;
      }
      if (!scene.length) return;
      const palette = palettes[+!!light];
      ctx.save();
      try {
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        if (!moving) shadows(ctx, scene, palette.shadow);
        for (const shape of scene) building(ctx, shape, palette, moving);
      } finally { ctx.restore(); }
    }
    return {load, draw};
  }

  window.fleetCity = Object.freeze({create});
})();
