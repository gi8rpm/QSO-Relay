'use strict';
// Makes ui/land.js, the built-in map outline, from Natural Earth data (public domain) in the world-atlas package.
// Numbers are hundredths of a degree, each point given as the step from the one before.
const fs = require('node:fs');
const path = require('node:path');
const topo = require('topojson-client');
const world = JSON.parse(fs.readFileSync(require.resolve('world-atlas/countries-50m.json')));
function steps(line) {
  const out = []; let x = 0; let y = 0;
  for (const [lon, lat] of line) { const a = Math.round(lon * 100); const b = Math.round(lat * 100); if (out.length && a === x && b === y) continue; out.push(a - x, b - y); x = a; y = b; }
  return out;
}
// A coast that crosses the date line jumps from one edge of the map to the other. Carry it on past the edge
// instead, and add a second copy a whole turn away, so both sides are filled. Antarctica goes all the way round
// and is already closed along the bottom.
function unwrap(ring) {
  const out = []; let turn = 0;
  ring.forEach(([lon, lat], i) => { if (i) { const d = lon - ring[i - 1][0]; if (d > 180) turn -= 360; else if (d < -180) turn += 360; } out.push([lon + turn, lat]); });
  return turn ? ring : out;
}
function overEdge(poly) {
  const p = poly.map(unwrap); const xs = p[0].map((q) => q[0]);
  const shift = Math.max(...xs) > 180.001 ? -360 : Math.min(...xs) < -180.001 ? 360 : 0;
  return shift ? [p, p.map((r) => r.map(([x, y]) => [x + shift, y]))] : [p];
}
const land = topo.feature(world, world.objects.land);
const polygons = (land.features || [land]).flatMap((f) => (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates)).flatMap(overEdge).map((p) => p.map(steps).filter((r) => r.length > 6)).filter((p) => p.length);
const borders = topo.mesh(world, world.objects.countries, (a, b) => a !== b).coordinates.map(steps).filter((l) => l.length > 2);
const file = path.join(__dirname, '..', 'ui', 'land.js');
fs.writeFileSync(file, `window.LAND=${JSON.stringify({ polygons, borders })};\n`);
console.log(`ui/land.js written, ${Math.round(fs.statSync(file).size / 1024)} KB`);
