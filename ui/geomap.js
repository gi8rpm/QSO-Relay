'use strict';
// The map underneath: OpenStreetMap pictures when there is internet, a built-in outline when there is not.
// Shared by the Map tab and the PSK Reporter page.
//
// OpenStreetMap's servers are run on donations. Their rules: ask only for what is on screen, keep what has
// been fetched (Chromium's cache does this, following the server's own dates), name the program, show the credit.
const Geo = (() => {
  const R = Math.PI / 180;
  const EDGE = 85.05112878;
  // Positions are kept as longitude, and latitude stretched the way web maps are (Mercator), both from -180 to 180.
  const my = (lat) => { const a = Math.max(-EDGE, Math.min(EDGE, lat)); return Math.log(Math.tan(Math.PI / 4 + (a * R) / 2)) / R; };
  const lat = (y) => (2 * Math.atan(Math.exp(y * R)) - Math.PI / 2) / R;
  const MAXZ = 1500; // about street-block size
  const STYLES = { dark: ['OpenStreetMap, dark', '#275a6a', '#2b3c41'], light: ['OpenStreetMap', '#aad3df', '#f2efe9'], plain: ['Built-in map', '#12313a', '#2a5f6e'] };
  let style = 'dark';
  const read = () => { try { const s = localStorage.getItem('mapStyle'); style = STYLES[s] ? s : 'dark'; } catch { /* keep the usual one */ } };
  read();

  const scale = (cv, v) => Math.max(cv.clientWidth, cv.clientHeight) / 360 * v.z;
  // Keeps the map inside its edges and gives the functions that place things on it.
  function project(cv, v) {
    const w = cv.clientWidth; const h = cv.clientHeight; const k = scale(cv, v);
    const hx = w / 2 / k; const hy = h / 2 / k;
    v.x = Math.max(-180 + hx, Math.min(180 - hx, v.x)); v.y = Math.max(-180 + hy, Math.min(180 - hy, v.y));
    return { w, h, k, X: (lon) => (lon - v.x) * k + w / 2, Y: (la) => (v.y - my(la)) * k + h / 2 };
  }
  function drag(v, from, e, k) { v.x = from[2] - (e.clientX - from[0]) / k; v.y = from[3] + (e.clientY - from[1]) / k; }
  function wheel(cv, v, e) {
    const r = cv.getBoundingClientRect(); const dx = e.clientX - r.left - r.width / 2; const dy = e.clientY - r.top - r.height / 2;
    const k0 = scale(cv, v);
    v.z = Math.min(MAXZ, Math.max(1, v.z * (e.deltaY < 0 ? 1.25 : 0.8)));
    const k1 = scale(cv, v);
    v.x += dx / k0 - dx / k1; v.y -= dy / k0 - dy / k1;
  }

  /* ---- built-in outline ---- */
  let shapes = null;
  function build() {
    const make = (rings, close) => {
      const path = new Path2D(); const b = [999, 999, -999, -999];
      for (const r of rings) {
        let x = 0; let y = 0;
        for (let i = 0; i < r.length; i += 2) { x += r[i]; y += r[i + 1]; const px = x / 100; const py = -my(y / 100); if (i) path.lineTo(px, py); else path.moveTo(px, py); b[0] = Math.min(b[0], px); b[1] = Math.min(b[1], py); b[2] = Math.max(b[2], px); b[3] = Math.max(b[3], py); }
        if (close) path.closePath();
      }
      return { path, b };
    };
    shapes = { land: window.LAND.polygons.map((p) => make(p, true)), borders: window.LAND.borders.map((l) => make([l], false)) };
  }
  function outline(c, v, p, dpr) {
    if (!shapes) build();
    const [, sea, land] = STYLES[style];
    c.setTransform(dpr, 0, 0, dpr, 0, 0); c.fillStyle = sea; c.fillRect(0, 0, p.w, p.h);
    const seen = ({ b }) => (b[2] - v.x) * p.k > -p.w / 2 && (b[0] - v.x) * p.k < p.w / 2 && (b[3] + v.y) * p.k > -p.h / 2 && (b[1] + v.y) * p.k < p.h / 2;
    c.setTransform(dpr * p.k, 0, 0, dpr * p.k, dpr * (p.w / 2 - v.x * p.k), dpr * (p.h / 2 + v.y * p.k));
    c.fillStyle = land; for (const s of shapes.land) if (seen(s)) c.fill(s.path, 'evenodd');
    if (p.k > 1.4) { c.strokeStyle = style === 'light' ? '#a58ab5' : style === 'plain' ? '#12313a' : '#56606a'; c.lineWidth = 1 / p.k; for (const s of shapes.borders) if (seen(s)) c.stroke(s.path); }
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /* ---- OpenStreetMap pictures ---- */
  const tiles = new Map(); // 'z/x/y' -> {img, dark, state, at}
  let wanted = []; let busy = 0; let settle = null; let fails = 0; let restUntil = 0; let redraw = () => {}; let queued = false; let got = false;
  const again = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; redraw(); }); };
  function pump() {
    if (Date.now() < restUntil) return;
    while (busy < 6 && wanted.length) {
      const id = wanted.shift();
      const old = tiles.get(id);
      if (old && (old.state !== 'failed' || Date.now() - old.at < 60000)) continue;
      const t = { state: 'loading', at: Date.now(), img: new Image() };
      tiles.set(id, t); busy++;
      const done = (ok) => {
        busy--; t.state = ok ? 'ready' : 'failed'; t.at = Date.now();
        if (ok) { fails = 0; got = true; } else if (++fails >= 4) { fails = 0; got = false; restUntil = Date.now() + 60000; setTimeout(again, 60500); }
        label(); again(); pump();
      };
      t.img.onload = () => done(true); t.img.onerror = () => done(false);
      t.img.src = `osm://tile/${id}.png`;
    }
    if (tiles.size > 700) for (const [id, t] of tiles) { if (tiles.size <= 500) break; if (t.state !== 'loading') tiles.delete(id); }
  }
  // The dark look is made here, once for each picture.
  function picture(t) {
    if (style !== 'dark') return t.img;
    if (!t.dark) {
      const o = document.createElement('canvas'); o.width = t.img.width; o.height = t.img.height; const x = o.getContext('2d');
      x.filter = 'invert(1) hue-rotate(180deg) brightness(1.05) contrast(.88)'; x.drawImage(t.img, 0, 0);
      x.filter = 'none'; x.globalCompositeOperation = 'screen'; x.fillStyle = '#0a222c'; x.fillRect(0, 0, o.width, o.height); // towards the colour of the program
      t.dark = o;
    }
    return t.dark;
  }
  function pictures(c, v, p, dpr) {
    const world = p.k * 360;
    const z = Math.max(0, Math.min(19, Math.round(Math.log2(world / 256) + (dpr >= 1.5 ? 0.6 : 0.15))));
    const n = 2 ** z; const size = world / n;
    const left = (v.x + 180) * p.k - p.w / 2; const top = (180 - v.y) * p.k - p.h / 2;
    const x0 = Math.max(0, Math.floor(left / size)); const x1 = Math.min(n - 1, Math.floor((left + p.w - 0.01) / size));
    const y0 = Math.max(0, Math.floor(top / size)); const y1 = Math.min(n - 1, Math.floor((top + p.h - 0.01) / size));
    const list = []; let missing = false;
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const id = `${z}/${x}/${y}`; let t = tiles.get(id); let part = null;
      if (t && t.state === 'ready') { tiles.delete(id); tiles.set(id, t); } else {
        missing = true;
        // Until it comes, stretch part of a wider picture that is already here.
        for (let up = 1; up <= 6 && z - up >= 0; up++) { const q = tiles.get(`${z - up}/${x >> up}/${y >> up}`); if (q && q.state === 'ready') { const f = 2 ** up; const s = q.img.width / f; part = [(x % f) * s, (y % f) * s, s, s]; t = q; break; } }
        if (!part) t = null;
      }
      list.push([id, x, y, t, part]);
    }
    if (missing) outline(c, v, p, dpr);
    c.setTransform(1, 0, 0, 1, 0, 0);
    for (const [, x, y, t, part] of list) {
      if (!t) continue;
      const [a, b, d, e] = [x * size - left, y * size - top, (x + 1) * size - left, (y + 1) * size - top].map((m) => Math.round(m * dpr)); // whole pixels leave no seams
      if (part) c.drawImage(picture(t), ...part, a, b, d - a, e - b); else c.drawImage(picture(t), a, b, d - a, e - b);
    }
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Ask once the map has stopped moving, nearest the middle first.
    const mid = [(x0 + x1) / 2, (y0 + y1) / 2];
    wanted = list.filter(([id]) => { const t = tiles.get(id); return !t || t.state === 'failed'; }).sort((a, b) => Math.hypot(a[1] - mid[0], a[2] - mid[1]) - Math.hypot(b[1] - mid[0], b[2] - mid[1])).map((l) => l[0]);
    clearTimeout(settle); if (wanted.length) settle = setTimeout(pump, 160);
  }

  // Sizes the canvas, draws the map and returns the placing functions with c, the drawing context.
  function paint(cv, v, repaint) {
    redraw = repaint;
    const dpr = window.devicePixelRatio || 1; const p = project(cv, v);
    if (cv.width !== Math.round(p.w * dpr) || cv.height !== Math.round(p.h * dpr)) { cv.width = Math.round(p.w * dpr); cv.height = Math.round(p.h * dpr); }
    const c = cv.getContext('2d'); c.globalAlpha = 1;
    if (style === 'plain') { wanted = []; outline(c, v, p, dpr); } else pictures(c, v, p, dpr);
    // Locator lines: fields always, squares when there is room.
    const line = style === 'light' ? '#0b2a3340' : '#ffffff26'; const thin = style === 'light' ? '#0b2a3322' : '#ffffff14';
    const lines = (dx, dy, col) => {
      c.strokeStyle = col; c.lineWidth = 1; c.beginPath();
      const w = v.x - p.w / 2 / p.k; const e = v.x + p.w / 2 / p.k; const s = lat(v.y - p.h / 2 / p.k); const n = lat(v.y + p.h / 2 / p.k);
      for (let x = Math.ceil((w + 180) / dx) * dx - 180; x <= e; x += dx) { c.moveTo(p.X(x), 0); c.lineTo(p.X(x), p.h); }
      for (let y = Math.ceil((s + 90) / dy) * dy - 90; y <= n; y += dy) { c.moveTo(0, p.Y(y)); c.lineTo(p.w, p.Y(y)); }
      c.stroke();
    };
    if (p.k >= 14) lines(2, 1, thin);
    lines(20, 10, line);
    return { ...p, c, light: style === 'light' };
  }

  /* ---- choice of map, and the credit ---- */
  let chip = null;
  function label() {
    if (!chip || !chip.isConnected) return;
    const off = style !== 'plain' && !got && Date.now() < restUntil;
    const said = `${style}${off}`;
    if (chip.dataset.said === said) return;
    chip.dataset.said = said;
    $('select', chip).value = style;
    $('.from', chip).replaceChildren(...(style === 'plain' ? ['Outline from Natural Earth'] : [...(off ? ['OpenStreetMap cannot be reached. '] : []), '© ', el('button', { class: 'link', type: 'button', onclick: () => call('openSite', 'osm') }, 'OpenStreetMap contributors')]));
  }
  function credit() {
    chip = el('div', { class: 'mapchip' }, el('select', { 'aria-label': 'Map style', onchange: (e) => { style = e.target.value; try { localStorage.setItem('mapStyle', style); } catch { /* only until the program closes */ } label(); again(); } }, Object.entries(STYLES).map(([id, [name]]) => el('option', { value: id }, name))), el('span', { class: 'from' }));
    setTimeout(label);
    return chip;
  }
  window.addEventListener('storage', (e) => { if (e.key === 'mapStyle') { read(); label(); again(); } }); // changed in the other window
  return { my, lat, scale, project, drag, wheel, paint, credit };
})();
