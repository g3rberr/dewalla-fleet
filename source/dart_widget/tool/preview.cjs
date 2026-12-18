'use strict';
// Run with Node from the site root. No Flutter SDK or network required.
// node source/dart_widget/tool/preview.cjs vans.svg
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
if (!process.argv[2]) throw Error('Expected output path for the SVG');
const src = fs.readFileSync(path.join(__dirname, '../../vehicle.js'), 'utf8');
const start = src.indexOf('const fleetVanData =');
const end = src.indexOf('// End of shared van drawings.');
if (start < 0 || end < start) throw Error('Missing van geometry');
const {colors, frames} = vm.runInNewContext(src.slice(start, end) + 'fleetVanData', {}, {timeout: 1000});
const logo = 'M16 0 L24 0 L24 17 C24 22.52 19.52 27 14 27 C8.48 27 4 22.52 4 17 C4 11.48 8.48 7 14 7 L15 7 L15 15 L14 15 C12.9 15 12 15.9 12 17 C12 18.1 12.9 19 14 19 C15.1 19 16 18.1 16 17 Z';
const round = value => +value.toFixed(3);
function body(model, width, variant) {
  const shape = frames[model], unit = width / 64, flat = width < 90;
  const a = (flat ? 0 : -22) * Math.PI / 180;
  const b = (flat ? 0 : -8) * Math.PI / 180;
  const color = key => '#' + colors[key][variant].toString(16).slice(2);
  // Same Y, X and perspective transforms as the two Flutter painters.
  function project(x, y, z) {
    x -= 32;
    y -= 16;
    z *= flat ? 0 : shape.depth;
    const rx = Math.cos(a) * x + Math.sin(a) * z;
    const rz = -Math.sin(a) * x + Math.cos(a) * z;
    const ry = Math.cos(b) * y - Math.sin(b) * rz;
    const ro = Math.sin(b) * y + Math.cos(b) * rz;
    const w = flat ? 1 : 1 + .0012 * unit * ro;
    return [rx/w, ry/w];
  }
  const point = (...args) => project(...args).map(round).join(' ');
  function side(d, z, ox = 0, oy = 0, r = 1) {
    return d.replace(/(-?[\d.]+) (-?[\d.]+)/g, (_,x,y) => point(+x*r+ox, +y*r+oy, z));
  }
  const out = [];
  function layers(rows, z) {
    for (const [ink, alpha, stroke, d, min = 0] of rows) {
      if (width < min) continue;
      let s = '';
      if (typeof d === 'string') s = side(d, z);
      else {
        for (let i=0; i<d.length; i+=3) s += (i?'L':'M') + point(d[i], d[i+1], d[i+2]);
        if (!stroke) s += 'Z';
      }
      const style = stroke
        ? 'fill="none" stroke="'+color(ink)+'" stroke-width="'+round(Math.max(stroke, .75/unit))+'"'
        : 'fill="'+color(ink)+'"';
      out.push('<path d="'+s+'" opacity="'+alpha+'" '+style+'/>');
    }
  }
  function wheels(z) {
    const [x0, x1, y, radius] = shape.wheels;
    for (const x of [x0,x1]) {
      // A single basis for all circles on a wheel keeps the hub concentric.
      const [cx, cy] = project(x, y, z);
      const [ux, uy] = project(x+radius, y, z);
      const [vx, vy] = project(x, y+radius, z);
      const basis = [ux-cx, uy-cy, vx-cx, vy-cy, cx, cy].map(round).join(' ');
      out.push('<g transform="matrix('+basis+')">');
      out.push('<circle r="1" fill="'+color('tire')+'" opacity="'+(z===1?1:.85)+'"/>');
      if (z === 1) {
        out.push('<circle r=".62" fill="'+color('alloy')+'"/>');
        if (width >= 90) out.push('<circle r=".2" fill="'+color('hub')+'"/>');
        if (width >= 125) {
          for (let i=0; i<6; i++)
            out.push('<circle transform="rotate('+(i*60)+')" cx=".41" r=".088" fill="'+color('hub')+'"/>');
        }
      }
      out.push('</g>');
    }
  }
  if (!flat) {
    out.push('<ellipse cx="0" cy="12.8" rx="37.76" ry="3.96" fill="url(#shadow)" opacity="'+(variant%2?.32:.115)+'"/>');
    layers(shape.far,-1);
    wheels(-1);
    layers(shape.faces);
  }
  layers(shape.near,1);
  wheels(1);
  const [x,y,size] = shape.logo;
  if (width >= 58) out.push('<path fill="#ed0000" d="'+side(logo,1,x,y,size/28)+'"/>');
  return out.join('');
}

const svg = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="664" viewBox="0 0 1000 664" stroke-linejoin="round" stroke-linecap="round" role="img">',
  '<title>Фургоны Dewalla Fleet</title>',
  '<desc>Mercedes-Benz Sprinter и Ford Transit в светлой и тёмной темах. Внизу показаны миниатюры и приглушённый цвет стоящих автомобилей.</desc>',
  '<defs><radialGradient id="shadow"><stop stop-color="#000"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient></defs>',
  '<rect width="1000" height="664" fill="#faf8f5"/>',
  '<rect y="270" width="1000" height="270" fill="#26221e"/>',
];
for (const [i,name] of ['sprinter','transit'].entries()) {
  const x = 250+500*i;
  for (const j of [0,1]) {
    const y = 270*j;
    const label = i ? 'Ford Transit' : 'Mercedes-Benz Sprinter';
    svg.push('<text x="'+(x-184)+'" y="'+(y+32)+'" font-family="system-ui, DejaVu Sans, sans-serif" font-size="16" font-weight="600" fill="'+(j?'#e7e2db':'#352f2b')+'">'+label+'</text>');
    svg.push('<g transform="translate('+x+' '+(y+149)+') scale(6.25)">'+body(name,224,j)+'</g>');
  }
  for (const [k,size] of [44,70,120,180].entries()) {
    const xx = x+[-195,-119,-15,137][k];
    svg.push('<g transform="translate('+xx+' 601) scale('+(size/64)+')">'+body(name,size,k%2?2:0)+'</g>');
  }
}
svg.push('</svg>');
fs.writeFileSync(process.argv[2], svg.join('\n'));
