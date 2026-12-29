'use strict';
// The PSK Reporter page. Used both as a tab in the main window and as a window of its own.
const Psk = (() => {
  // Chosen by calculation to stay as far apart as 17 colours can on this map, neighbours most of all.
  const COL = { '160m': '#edb3ff', '80m': '#f27c29', '60m': '#8c7bfb', '40m': '#70d07b', '30m': '#28b3d0', '20m': '#a4ff52', '17m': '#ff506f', '15m': '#ffaea3', '12m': '#dad124', '10m': '#e180ff', '6m': '#fe11aa', '4m': '#ffe3c2', '2m': '#d788aa', '70cm': '#f722fb', '23cm': '#b1bdcf', '13cm': '#a2ffe5', '3cm': '#47af24' };
  const OTHER = '#8aa0a6';
  const bandOf = (s) => (COL[s.b] ? s.b : 'Other');
  const colour = (b) => COL[b] || OTHER;
  const FONT = '"Barlow Semi Condensed", sans-serif';
  const num = (n) => n.toLocaleString('en-GB');
  const hhmm = (t) => new Date(t).toISOString().slice(11, 16);
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`; };
  const point = (g) => { // centre of a locator, as [longitude, latitude]
    const u = g.toUpperCase(); const c = (i) => u.charCodeAt(i) - 65;
    let x = c(0) * 20 - 180 + Number(u[2]) * 2; let y = c(1) * 10 - 90 + Number(u[3]);
    if (u.length >= 6) { x += c(4) / 12 + 1 / 24; y += c(5) / 24 + 1 / 48; } else { x += 1; y += 0.5; }
    return [x, y];
  };
  const R = Math.PI / 180;
  const vec = ([x, y]) => [Math.cos(y * R) * Math.cos(x * R), Math.cos(y * R) * Math.sin(x * R), Math.sin(y * R)];
  const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
  const km = (a, b) => Math.round(angle(vec(a), vec(b)) * 6371);
  function arc(p, q) { // points along the great circle
    const a = vec(p); const b = vec(q); const w = angle(a, b); const s = Math.sin(w);
    if (w < 0.02 || s < 1e-6) return [p, q];
    const n = Math.max(6, Math.ceil(w / 0.05)); const out = [];
    for (let i = 0; i <= n; i++) {
      const f = Math.sin((1 - i / n) * w) / s; const g = Math.sin((i / n) * w) / s;
      const [x, y, z] = [0, 1, 2].map((k) => a[k] * f + b[k] * g);
      out.push([Math.atan2(y, x) / R, Math.atan2(z, Math.hypot(x, y)) / R]);
    }
    return out;
  }

  let host = null; let alone = false;
  let info = { call: '', own: '', state: 'off', error: '' };
  let spots = new Map();
  let auto = true; let popped = false;
  let way = 'both'; let mins = 60; const only = new Set(); // bands picked in the key; none means all
  let mode = '';
  let sel = null; // place picked on the map
  let hover = null;
  let places = new Map(); let shown = [];
  const v = { x: 0, y: 25, z: 1, own: false }; // own: the user has moved the map
  let timers = []; let queued = false; let watching = null;
  const q = (s) => host && $(s, host);

  const scale = (cv) => Math.max(cv.clientWidth / 360, cv.clientHeight / 180) * v.z;
  // Applies the choices and groups what is left by place.
  function sift() {
    const from = Date.now() - mins * 60000;
    const inTime = [...spots.values()].filter((s) => s.t >= from && (way === 'both' || (way === 'tx') === s.tx));
    const modes = [...new Set(inTime.map((s) => s.m).filter(Boolean))].sort();
    if (mode && !modes.includes(mode)) modes.push(mode);
    const base = inTime.filter((s) => !mode || s.m === mode);
    const perBand = new Map();
    const each = (map, k, val) => { let x = map.get(k); if (!x) map.set(k, x = new Set()); x.add(val); };
    for (const s of base) each(perBand, bandOf(s), s.o);
    shown = base.filter((s) => !only.size || only.has(bandOf(s))).sort((a, b) => b.t - a.t);
    places = new Map();
    for (const s of shown) {
      let p = places.get(s.g);
      if (!p) places.set(s.g, p = { g: s.g, at: point(s.g), home: s.h, bands: new Map(), calls: new Map(), tx: false, rx: false, t: s.t });
      if (!p.home && s.h) p.home = s.h;
      if (!p.bands.has(bandOf(s))) p.bands.set(bandOf(s), s);
      const id = `${s.o} ${s.b} ${s.m} ${s.tx}`;
      if (!p.calls.has(id)) p.calls.set(id, s);
      if (s.tx) p.tx = true; else p.rx = true;
    }
    if (sel && !places.has(sel)) sel = null;
    return { perBand, modes };
  }
  const homeGrid = () => { const s = shown.find((x) => x.h) || [...spots.values()].find((x) => x.h); return s ? s.h : ''; };

  /* ---- page ---- */
  function mount(el_, isWindow) {
    unmount();
    host = el_; alone = isWindow;
    if (popped && !alone) {
      host.replaceChildren(el('div', { class: 'pane stack', style: 'flex:1' }, el('h2', {}, 'PSK Reporter is open in its own window'), el('div', { class: 'row' }, el('button', { class: 'btn main', onclick: () => call('pskOpen') }, 'Show the window'), el('button', { class: 'btn', onclick: () => call('pskClose') }, 'Bring it back here'))));
      return;
    }
    const cv = el('canvas', { role: 'img', 'aria-label': 'Map of reception reports. The same reports are in the list beside it.' });
    host.replaceChildren(el('div', { class: 'logwrap pskpage' },
      el('div', { class: 'logbar' },
        el('form', { class: 'row', id: 'pskask', onsubmit: (e) => { e.preventDefault(); look(q('#pskcall').value); } }, el('input', { type: 'text', id: 'pskcall', autocomplete: 'off', spellcheck: false, placeholder: 'Callsign', 'aria-label': 'Callsign to look up', onfocus: (e) => e.target.select() }), el('button', { class: 'btn main' }, 'Look up')),
        el('button', { class: 'btn', id: 'pskme', hidden: true, onclick: () => look('') }),
        el('select', { id: 'pskway', 'aria-label': 'Direction', onchange: (e) => { way = e.target.value; draw(); } }),
        el('select', { id: 'pskmins', 'aria-label': 'Time', onchange: (e) => { mins = Number(e.target.value); draw(); } }, [[15, 'Last 15 minutes'], [60, 'Last hour'], [360, 'Last 6 hours'], [1440, 'Last 24 hours']].map(([n, t]) => el('option', { value: n, selected: n === mins }, t))),
        el('select', { id: 'pskmode', 'aria-label': 'Mode', onchange: (e) => { mode = e.target.value; draw(); } }),
        el('span', { class: 'grow' }), el('button', { class: 'btn', id: 'pskfit', onclick: () => { v.own = false; paint(); } }, 'Fit map'),
        el('button', { class: 'btn', id: 'psklist', onclick: () => { size.off = !size.off; setSize(); keep(); } }, 'Hide list'),
        !alone && el('button', { class: 'btn', onclick: () => call('pskOpen') }, 'Pop out')),
      el('p', { class: 'bad pskerr', role: 'alert', hidden: true }),
      el('div', { class: 'pskmain' }, el('div', { class: 'mapwrap' }, cv, el('div', { id: 'psktip', hidden: true }), el('div', { id: 'pskempty', hidden: true })), grip(), el('div', { id: 'pskside' })),
      el('div', { id: 'pskkey', role: 'group', 'aria-label': 'Colour of each band' }),
      el('div', { class: 'pskfoot' }, el('span', { id: 'pskstate', role: 'status' }), check_(),
        el('span', { class: 'grow' }), el('span', { class: 'soft' }, 'Reports from ', link('psk', 'PSK Reporter'), ' by Philip Gladstone, N1DQ. ', link('pskmqtt', 'Live feed'), ' by Tom Fanning, M0LTE.'))));
    pointer(cv); setSize();
    watching = new ResizeObserver(() => { fitted = ''; paint(); }); watching.observe(cv);
    load();
    timers = [setInterval(() => call('pskSeen'), 60000), setInterval(draw, 30000)];
  }
  const link = (id, t) => el('button', { class: 'link', onclick: () => call('openSite', id) }, t);
  const check_ = () => el('label', { class: 'check', title: 'The feed sends new reports only. With this on, they are ready when you open this page.' }, el('input', { type: 'checkbox', id: 'pskauto', checked: auto, onchange: async (e) => { auto = e.target.checked; await call('saveSettings', { pskAuto: auto }); } }), el('span', {}, 'Collect my reports whenever the program is running'));
  function unmount() { timers.forEach(clearInterval); timers = []; if (watching) watching.disconnect(); watching = null; host = null; hover = null; }
  async function load() {
    const r = await call('pskStart');
    if (!host) return;
    auto = r.auto; if (q('#pskauto')) q('#pskauto').checked = auto;
    take(r);
  }
  function take(r) {
    info = { call: r.call, own: r.own, state: r.state, error: r.error, blocked: r.blocked };
    spots = new Map(r.spots.map((s) => [s.id, s]));
    const box = q('#pskcall');
    if (box && document.activeElement !== box) box.value = info.call;
    draw();
  }
  async function look(text) {
    const r = await call('pskWatch', text);
    const err = q('.pskerr');
    if (!err) return;
    err.hidden = !r.error; err.textContent = r.error || '';
    if (r.error) return;
    if (r.call !== info.call) { sel = null; v.own = false; only.clear(); mode = ''; way = 'both'; }
    if (document.activeElement) document.activeElement.blur();
    take(r);
  }
  function event(kind, data) {
    if (kind === 'psk-window') { popped = data; if (host && !alone) mount(host, false); return; }
    if (!host || !q('canvas')) return;
    if (kind === 'psk-spots') { if (data.call !== info.call) return; for (const s of data.list) spots.set(s.id, s); later(); }
    if (kind === 'psk-state') { if (data.call !== info.call) load(); else { info = data; draw(); } }
  }
  function later() { if (queued) return; queued = true; setTimeout(() => { queued = false; draw(); }, 250); }

  function draw() {
    if (!q('canvas')) return;
    const { perBand, modes } = sift();
    const c = info.call || 'you';
    const opts = (id, list, val) => { const s = q(id); const sig = JSON.stringify(list); if (s.dataset.sig !== sig) { s.dataset.sig = sig; s.replaceChildren(...list.map(([x, t]) => el('option', { value: x }, t))); } s.value = val; };
    opts('#pskway', [['both', 'Both ways'], ['tx', `Who hears ${c}`], ['rx', `Who ${c} hears`]], way);
    opts('#pskmode', [['', 'All modes'], ...modes.map((m) => [m, m])], mode);
    const me = q('#pskme'); me.hidden = !info.own || info.own === info.call; me.textContent = `Back to ${info.own}`;
    // Key: every band, always in the same order and colour.
    const bands = [...Object.keys(COL), ...(perBand.has('Other') || only.has('Other') ? ['Other'] : [])];
    const focus = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.band : null;
    q('#pskkey').replaceChildren(...bands.map((b) => { const n = perBand.has(b) ? perBand.get(b).size : 0; return el('button', { class: `band ${n ? '' : 'none'}`, 'data-band': b, 'aria-pressed': String(only.has(b)), title: `${n ? `${num(n)} ${n === 1 ? 'station' : 'stations'}` : 'No reports'} on ${b === 'Other' ? 'other bands' : b}. Click to show only the bands you pick.`, onclick: () => { if (only.has(b)) only.delete(b); else only.add(b); draw(); } }, el('i', { style: `background:${colour(b)}` }), b, n ? el('span', {}, num(n)) : null); }),
      only.size ? el('button', { class: 'btn quiet', onclick: () => { only.clear(); draw(); } }, 'Show all bands') : '');
    if (focus) { const b = [...q('#pskkey').children].find((x) => x.dataset.band === focus); if (b) b.focus(); }
    const say = { live: `Live. Listening for ${info.call}.`, connecting: 'Connecting to PSK Reporter', retrying: info.blocked ? 'Cannot reach PSK Reporter. A firewall may be blocking ports 1883 and 1884. Still trying.' : 'Not connected to PSK Reporter. Trying again shortly.', off: info.call ? 'Not listening' : 'No callsign chosen' }[info.state];
    const st = q('#pskstate'); if (st.textContent !== say) st.textContent = say; st.className = info.state === 'live' ? 'live' : info.state === 'retrying' ? 'bad' : 'soft'; st.title = info.error || '';
    side(); empty(); paint(); tip();
  }
  function empty() {
    const e = q('#pskempty');
    const text = shown.length ? '' : !info.call ? ['Whose reports?', 'Type a callsign above. To load yours by itself, add your callsign in Settings or start JTDX.']
      : spots.size ? ['Nothing matches', 'Try a longer time, another direction, or all bands.']
        : info.state === 'live' ? [`Listening for ${info.call}`, 'The feed sends new reports only, so the map starts empty. Reports usually reach PSK Reporter a few minutes after a transmission.'] : null;
    e.hidden = !text;
    e.replaceChildren(...(text ? [el('h3', {}, text[0]), el('p', { class: 'soft' }, text[1])] : []));
  }
  const dist = (s) => { const h = s.h || homeGrid(); return h ? km(point(h), point(s.g)) : null; };
  // Round: they heard the callsign. Square: the callsign heard them. The same shapes are on the map.
  const dir = (tx) => el('i', { class: `dir ${tx ? 'tx' : ''}`, role: 'img', 'aria-label': tx ? 'Round marker' : 'Square marker' });
  const db = (s) => (s.s === null ? '' : `${s.s > 0 ? '+' : ''}${s.s}`);
  function side() {
    const box = q('#pskside');
    const top = $('.scrolls', box) ? $('.scrolls', box).scrollTop : 0;
    const count = (list) => new Set(list.map((s) => s.o)).size;
    const tx = shown.filter((s) => s.tx); const rx = shown.filter((s) => !s.tx);
    const lands = new Set(shown.map((s) => s.a).filter(Boolean)).size;
    let far = null; let best = -1;
    for (const s of shown) { const d = dist(s); if (d !== null && d > best) { best = d; far = s; } }
    const st = (n) => `${num(n)} ${n === 1 ? 'station' : 'stations'}`;
    const head = [];
    if (way !== 'rx' && tx.length) head.push(el('p', {}, dir(true), el('b', {}, st(count(tx))), ` heard ${info.call}`));
    if (way !== 'tx' && rx.length) head.push(el('p', {}, dir(false), el('b', {}, st(count(rx))), ` heard by ${info.call}`));
    if (far) head.push(el('p', { class: 'soft' }, `${num(lands)} ${lands === 1 ? 'country' : 'countries'}. Furthest is ${far.o}, ${num(best)} km.`));
    // One line for each station, band, mode and direction, newest first.
    const seen = new Set(); const rows = [];
    for (const s of shown) { const id = `${s.o} ${s.b} ${s.m} ${s.tx}`; if (seen.has(id)) continue; seen.add(id); if ((!sel || s.g === sel)) rows.push(s); if (rows.length >= 200) break; }
    const place = sel && places.get(sel);
    box.replaceChildren(el('div', { class: 'stack2' }, ...head),
      place ? el('div', { class: 'row picked' }, el('b', {}, sel), el('span', { class: 'grow' }), el('button', { class: 'btn quiet', onclick: () => { sel = null; draw(); } }, 'Show all')) : '',
      shown.length ? el('div', { class: 'scrolls' }, el('table', {}, el('thead', {}, el('tr', {}, ['UTC', 'Call', 'Band', 'dB', 'km'].map((t, i) => el('th', { class: ['utc', '', '', 'r db', 'r km'][i] }, t)))),
        el('tbody', {}, rows.map((s) => el('tr', { title: `${s.tx ? `${s.o} heard ${info.call}` : `${info.call} heard ${s.o}`}, ${s.m || 'mode not given'}, ${ago(s.t)}`, onclick: () => { sel = sel === s.g ? null : s.g; draw(); } },
          el('td', { class: 'utc' }, hhmm(s.t)), el('td', { class: 'call' }, dir(s.tx), el('button', { title: `Show reports for ${s.o}`, onclick: (e) => { e.stopPropagation(); look(s.o); } }, s.o)), el('td', {}, el('i', { class: 'sw', style: `background:${colour(s.b)}` }), s.b || '?'), el('td', { class: 'r db' }, db(s)), el('td', { class: 'r km' }, dist(s) === null ? '' : num(dist(s)))))))) : '');
    if ($('.scrolls', box)) $('.scrolls', box).scrollTop = top;
  }

  /* ---- map ---- */
  let fitted = '';
  function fit(cv) {
    if (v.own) return;
    const pts = [...places.values()].map((p) => p.at); const h = homeGrid(); if (h) pts.push(point(h));
    const sig = `${pts.length ? [0, 1].flatMap((i) => [Math.min(...pts.map((p) => p[i])), Math.max(...pts.map((p) => p[i]))]) : ''} ${cv.clientWidth} ${cv.clientHeight}`;
    if (sig === fitted) return;
    fitted = sig;
    if (!pts.length) { v.x = 0; v.y = 25; v.z = 1; return; }
    const [x0, x1, y0, y1] = [0, 1].flatMap((i) => [Math.min(...pts.map((p) => p[i])), Math.max(...pts.map((p) => p[i]))]);
    const k = Math.min((cv.clientWidth - 90) / Math.max(x1 - x0, 50), (cv.clientHeight - 90) / Math.max(y1 - y0, 25));
    v.z = Math.max(1, Math.min(12, k / Math.max(cv.clientWidth / 360, cv.clientHeight / 180)));
    v.x = (x0 + x1) / 2; v.y = (y0 + y1) / 2;
  }
  function paint() {
    const cv = q('canvas');
    if (!cv || !cv.clientWidth) return;
    fit(cv);
    const dpr = window.devicePixelRatio || 1; const w = cv.clientWidth; const hgt = cv.clientHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(hgt * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(hgt * dpr); }
    const c = cv.getContext('2d'); const k = scale(cv);
    const halfX = w / 2 / k; const halfY = hgt / 2 / k;
    v.x = Math.max(-180 + halfX, Math.min(180 - halfX, v.x)); v.y = Math.max(-90 + halfY, Math.min(90 - halfY, v.y));
    const X = (lon) => (lon - v.x) * k + w / 2; const Y = (lat) => (v.y - lat) * k + hgt / 2;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = '#12313a'; c.fillRect(0, 0, w, hgt);
    c.fillStyle = '#25515e';
    for (const ring of window.LAND) { c.beginPath(); ring.forEach(([x, y], i) => (i ? c.lineTo(X(x), Y(y)) : c.moveTo(X(x), Y(y)))); c.closePath(); c.fill(); }
    c.strokeStyle = '#ffffff14'; c.lineWidth = 1; c.beginPath();
    for (let x = -180; x <= 180; x += 20) { c.moveTo(X(x), 0); c.lineTo(X(x), hgt); }
    for (let y = -90; y <= 90; y += 10) { c.moveTo(0, Y(y)); c.lineTo(w, Y(y)); }
    c.stroke();
    const home = homeGrid(); const from = home && point(home);
    const list = [...places.values()].sort((a, b) => a.t - b.t); // newest on top
    if (from) for (const p of list.slice(-1200)) {
      if (!p.path) p.path = arc(p.home ? point(p.home) : from, p.at);
      c.strokeStyle = colour(p.bands.keys().next().value); c.lineWidth = sel === p.g ? 2.5 : 1.3; c.globalAlpha = sel ? (sel === p.g ? 1 : 0.1) : 0.5;
      c.beginPath(); let last = null;
      for (const [x, y] of p.path) { if (last === null || Math.abs(x - last) > 180) c.moveTo(X(x), Y(y)); else c.lineTo(X(x), Y(y)); last = x; }
      c.stroke();
    }
    for (const p of list) {
      const x = X(p.at[0]); const y = Y(p.at[1]);
      if (x < -12 || y < -12 || x > w + 12 || y > hgt + 12) continue;
      const r = sel === p.g || hover === p.g ? 8 : p.bands.size > 1 ? 6.5 : 5; const cols = [...p.bands.keys()].map(colour);
      c.globalAlpha = sel && sel !== p.g ? 0.35 : 1; c.lineWidth = 1.5; c.strokeStyle = '#0c242b';
      const square = p.rx && !p.tx;
      cols.forEach((col, i) => { c.fillStyle = col; c.beginPath(); if (square) c.rect(x - r + (i * 2 * r) / cols.length, y - r, (2 * r) / cols.length, 2 * r); else { if (cols.length > 1) c.moveTo(x, y); c.arc(x, y, r, (i / cols.length) * 6.2832 - 1.5708, ((i + 1) / cols.length) * 6.2832 - 1.5708); } c.closePath(); c.fill(); });
      c.beginPath(); if (square) c.rect(x - r, y - r, 2 * r, 2 * r); else c.arc(x, y, r, 0, 7); c.stroke();
    }
    c.globalAlpha = 1; c.textAlign = 'left'; c.font = `500 13px ${FONT}`;
    // Callsigns, newest first, wherever there is room.
    const taken = []; const label = (t, x, y, strong) => {
      c.font = `${strong ? 600 : 500} ${strong ? 15 : 13}px ${FONT}`;
      const m = c.measureText(t).width; const b = [x + 9, y - 8, x + 11 + m, y + 7];
      if (!strong && (b[2] > w || b[0] < 0 || b[1] < 0 || b[3] > hgt || taken.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]))) return;
      taken.push(b); c.lineWidth = 3.5; c.strokeStyle = '#12313a'; c.fillStyle = '#f3efe0'; c.strokeText(t, b[0], y + 4.5); c.fillText(t, b[0], y + 4.5);
    };
    if (from) { const x = X(from[0]); const y = Y(from[1]); c.fillStyle = '#fff'; c.strokeStyle = '#0c242b'; c.lineWidth = 2; c.beginPath(); c.arc(x, y, 6, 0, 7); c.fill(); c.stroke(); label(info.call, x, y, true); }
    if (sel && places.has(sel)) { const p = places.get(sel); label(p.calls.values().next().value.o, X(p.at[0]), Y(p.at[1]), true); }
    if (!sel) for (const p of list.slice(-150).reverse()) label(p.calls.values().next().value.o, X(p.at[0]), Y(p.at[1]));
  }
  function nearest(cv, e) {
    const r = cv.getBoundingClientRect(); const k = scale(cv); let best = null; let far = 12;
    for (const p of places.values()) { const d = Math.hypot((p.at[0] - v.x) * k + r.width / 2 - (e.clientX - r.left), (v.y - p.at[1]) * k + r.height / 2 - (e.clientY - r.top)); if (d < far) { far = d; best = p.g; } }
    return best;
  }
  /* ---- the list's size: drag its left edge, or hide it ---- */
  const MIN = 130; const FULL = 350;
  let size = { w: FULL, off: false };
  try { const x = JSON.parse(localStorage.getItem('pskList')); if (x && x.w >= MIN && x.w < 2000) size = { w: x.w, off: !!x.off }; } catch { /* start with the usual size */ }
  const keep = () => { try { localStorage.setItem('pskList', JSON.stringify(size)); } catch { /* only for this visit then */ } };
  function setSize(w) {
    const room = q('.pskmain').clientWidth;
    if (w !== undefined) { size.off = w < MIN - 50; if (!size.off) size.w = Math.round(Math.max(MIN, Math.min(w, Math.max(MIN, room - 160)))); }
    q('.pskmain').classList.toggle('nolist', size.off);
    q('#pskside').style.width = `${size.w}px`;
    q('#pskgrip').setAttribute('aria-valuenow', size.w);
    q('#psklist').textContent = size.off ? 'Show list' : 'Hide list';
  }
  function grip() {
    const g = el('div', { id: 'pskgrip', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': 'Width of the list', 'aria-valuemin': MIN, title: 'Drag to change the width. Double-click for the usual width.' });
    let from = null;
    g.onpointerdown = (e) => { from = [e.clientX, q('#pskside').offsetWidth]; g.setPointerCapture(e.pointerId); g.classList.add('on'); e.preventDefault(); };
    g.onpointermove = (e) => { if (from) setSize(from[1] + from[0] - e.clientX); };
    g.onpointerup = g.onpointercancel = () => { if (!from) return; from = null; g.classList.remove('on'); keep(); };
    g.ondblclick = () => { setSize(FULL); keep(); };
    g.onkeydown = (e) => { const d = { ArrowLeft: 20, ArrowRight: -20 }[e.key]; if (d) { e.preventDefault(); setSize(Math.max(MIN, size.w + d)); keep(); } };
    return g;
  }
  let mouse = [0, 0];
  function tip() {
    const t = q('#psktip'); const p = hover && places.get(hover);
    t.hidden = !p;
    if (!p) return;
    const list = [...p.calls.values()]; const e = ENTITY.get(list[0].a);
    t.replaceChildren(...list.slice(0, 7).map((s) => el('div', {}, el('i', { class: 'sw', style: `background:${colour(s.b)}` }), el('b', {}, s.o), ` ${[s.b, s.m, db(s) && `${db(s)} dB`].filter(Boolean).join(', ')}`, el('span', { class: 'soft' }, ` ${ago(s.t)}`))),
      list.length > 7 ? el('div', { class: 'soft' }, `And ${list.length - 7} more.${size.off ? '' : ' Click to list them.'}`) : '',
      el('div', { class: 'soft' }, [e && e.name, p.g, dist(list[0]) !== null && `${num(dist(list[0]))} km`].filter(Boolean).join(', ')));
    const w = q('.mapwrap'); const x = mouse[0] + 16; const y = mouse[1] + 14;
    t.style.left = `${Math.max(4, x + t.offsetWidth > w.clientWidth ? mouse[0] - t.offsetWidth - 12 : x)}px`; t.style.top = `${Math.max(4, Math.min(y, w.clientHeight - t.offsetHeight - 6))}px`;
  }
  function pointer(cv) {
    let drag = null;
    cv.onpointerdown = (e) => { drag = [e.clientX, e.clientY, v.x, v.y, false]; cv.setPointerCapture(e.pointerId); };
    cv.onpointermove = (e) => {
      const r = cv.getBoundingClientRect(); mouse = [e.clientX - r.left, e.clientY - r.top];
      if (drag) { const k = scale(cv); if (Math.hypot(e.clientX - drag[0], e.clientY - drag[1]) > 4) drag[4] = true; if (!drag[4]) return; v.own = true; v.x = drag[2] - (e.clientX - drag[0]) / k; v.y = drag[3] + (e.clientY - drag[1]) / k; hover = null; paint(); tip(); return; }
      const h = nearest(cv, e); cv.style.cursor = h ? 'pointer' : ''; if (h !== hover) { hover = h; paint(); } tip();
    };
    cv.onpointerup = (e) => { if (drag && !drag[4]) { const h = nearest(cv, e); sel = h === sel ? null : h; draw(); } drag = null; };
    cv.onpointerleave = () => { hover = null; paint(); tip(); };
    cv.onwheel = (e) => {
      e.preventDefault(); const r = cv.getBoundingClientRect(); const dx = e.clientX - r.left - r.width / 2; const dy = e.clientY - r.top - r.height / 2; const k0 = scale(cv);
      v.own = true; v.z = Math.min(40, Math.max(1, v.z * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
      const k1 = scale(cv); v.x += dx / k0 - dx / k1; v.y -= dy / k0 - dy / k1; paint();
    };
  }
  return { mount, unmount, event, paint, setPopped: (p) => { popped = p; } };
})();
