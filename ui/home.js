'use strict';
// The Home tab: today, lately, and whether anything needs attention. The Stats tab has the full totals.
let homeSpan = 'days'; // what the activity chart shows
const utcDay = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
const HOME_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const homeDate = (d) => `${Number(d.slice(6, 8))} ${HOME_MONTHS[Number(d.slice(4, 6)) - 1]}${d.slice(0, 4) === utcDay(new Date()).slice(0, 4) ? '' : ` ${d.slice(0, 4)}`}`;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// Distance between the middles of two locators.
function gridKm(a, b) {
  const [[x1, y1], [x2, y2]] = [a, b].map((g) => { const [x, y] = gridBox(g); return [(x + 1) * Math.PI / 180, (y + 0.5) * Math.PI / 180]; });
  return Math.round(Math.acos(Math.max(-1, Math.min(1, Math.sin(y1) * Math.sin(y2) + Math.cos(y1) * Math.cos(y2) * Math.cos(x1 - x2)))) * 6371);
}
// Everything here that needs the whole log, worked out once each time the log changes.
function homeFacts() {
  const m = allQsos();
  const mine = S.settings.myGrid || (S.radio && S.radio.deGrid) || '';
  if (m.home && m.home.mine === mine) return m.home;
  const rows = mapQsos();
  const h = { mine, days: new Map(), months: new Map(), years: new Map(), first: new Set(), newest: null, far: null, failed: 0, sum: summarise(rows) };
  const add = (map, k) => map.set(k, (map.get(k) || 0) + 1);
  const seen = new Set();
  for (let i = rows.length - 1; i >= 0; i--) { // oldest first
    const r = rows[i]; const q = m.list[i];
    add(h.days, r.date); add(h.months, r.date.slice(0, 6)); add(h.years, r.date.slice(0, 4));
    if (r.dxcc && !seen.has(r.dxcc)) { seen.add(r.dxcc); h.first.add(q.id); h.newest = { name: ENTITY.get(r.dxcc).name, date: r.date }; }
    if (Object.values(q.sends).some((s) => s.state === 'failed')) h.failed++;
    const from = (q.book ? q.book.myGrid : q.fields.MY_GRIDSQUARE) || mine; const to = r.grids[0];
    if (to && isGrid(from)) { const km = gridKm(from, to); if (!h.far || km > h.far.km) h.far = { km, call: r.call, date: r.date }; }
  }
  m.home = h;
  return h;
}
function homeToLog(name, more) {
  const f = FILTER_PRESETS.find((p) => p.name === name);
  rules = f ? { ...f.rules } : more || {}; filterId = f ? f.id : more ? 'custom' : ''; search = ''; limit = 300; panelOpen = !!more;
  go('log');
}
const homeFig = (label, value, sub, title, onclick) => el('button', { class: 'fig', title, onclick }, el('span', { class: 'soft' }, label), el('span', { class: 'v' }, value), el('span', { class: 'sub' }, sub));

function homeChart(h) {
  const now = new Date(); const list = [];
  if (homeSpan === 'days') for (let i = 29; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86400000); const k = utcDay(d); const iso = d.toISOString().slice(0, 10);
    list.push({ n: h.days.get(k) || 0, name: `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${HOME_MONTHS[d.getUTCMonth()]}`, tick: i % 7 === 0 ? (i ? `${d.getUTCDate()} ${HOME_MONTHS[d.getUTCMonth()]}` : 'Today') : '', from: iso, to: iso });
  } else for (let i = 11; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)); const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)); const iso = (x) => x.toISOString().slice(0, 10);
    list.push({ n: h.months.get(utcDay(d).slice(0, 6)) || 0, name: `${HOME_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`, tick: HOME_MONTHS[d.getUTCMonth()], from: iso(d), to: iso(end) });
  }
  const max = Math.max(...list.map((x) => x.n)); const total = list.reduce((a, x) => a + x.n, 0);
  const best = list.find((x) => x.n === max);
  const usual = total ? `${count(total)}. Busiest: ${best.name}, ${num(max)}` : 'No QSOs in this time';
  const say = el('span', { class: 'soft', id: 'homesay' }, usual);
  return el('section', {}, el('div', { class: 'homehead' }, el('h3', {}, 'Activity'),
    el('select', { id: 'homespan', 'aria-label': 'Time shown', onchange: (e) => { homeSpan = e.target.value; e.target.blur(); drawHome(); } }, options([['days', 'Last 30 days'], ['months', 'Last 12 months']], homeSpan)), say),
  el('div', { class: `cols ${homeSpan}`, role: 'img', 'aria-label': `QSOs in the ${homeSpan === 'days' ? 'last 30 days' : 'last 12 months'}: ${usual}` },
    list.map((x) => el('button', { class: 'col', tabindex: '-1', title: x.n ? 'Show these in the log' : '', onpointerenter: () => { say.textContent = `${x.name}: ${count(x.n)}`; }, onpointerleave: () => { say.textContent = usual; }, onclick: () => { if (x.n) homeToLog('', { when: 'between', from: x.from, to: x.to }); } },
      el('span', { class: 'rise' }, x.n ? el('i', { style: `height:${Math.max(2, (x.n / max) * 100)}%` }) : ''), el('span', { class: 'tick' }, x.tick)))));
}
function homeLatest(h) {
  const today = utcDay(new Date());
  const when = (f) => (f.QSO_DATE === today && f.TIME_ON ? `${f.TIME_ON.slice(0, 2)}:${f.TIME_ON.slice(2, 4)}` : homeDate(f.QSO_DATE));
  return el('section', {}, el('div', { class: 'homehead' }, el('h3', {}, 'Latest QSOs'), el('span', { class: 'grow' }), el('button', { class: 'link', onclick: () => homeToLog('') }, 'Open the log')),
    el('table', {}, el('thead', {}, el('tr', {}, ['UTC', 'Call', 'Country', 'Band', 'Mode', 'QRZ'].map((t) => el('th', { class: t === 'QRZ' ? 'svc' : '' }, t)))),
      el('tbody', {}, allQsos().list.slice(0, 8).map((q) => { const f = q.fields; const open = () => { homeToLog(''); selected = q.id; drawRows(); drawDetails(); };
        return el('tr', { onclick: open }, el('td', {}, when(f)), el('td', { class: 'call' }, el('button', {}, f.CALL)), el('td', { class: 'where' }, entityName(q), h.first.has(q.id) ? el('span', { class: 'newone' }, 'New country') : ''), el('td', {}, f.SAT_NAME || f.BAND || ''), el('td', {}, shownMode(f)), el('td', { class: 'svc' }, onQrz(q))); }))));
}
function homeBooks(h) {
  const on = Object.entries(S.services).filter(([, s]) => s.enabled);
  return el('section', {}, el('div', { class: 'homehead' }, el('h3', {}, 'Logbooks')),
    on.length ? el('ul', { class: 'plain' }, on.map(([id, s]) => el('li', {}, el('button', { class: 'row2', onclick: () => { bookId = id; go('books'); } }, el('b', {}, s.name), el('span', { class: s.paused ? 'bad' : s.waiting ? 'warn' : 'soft' }, s.paused ? 'Paused, check details' : s.waiting ? `${num(s.waiting)} waiting` : 'Nothing waiting')))))
      : el('p', { class: 'soft' }, 'No logbooks are switched on, so QSOs are only saved on this computer.'),
    on.length ? '' : el('button', { class: 'btn', style: 'margin-top:10px', onclick: () => go('books') }, 'Set up logbooks'),
    h.failed ? el('button', { class: 'link bad', style: 'margin-top:8px', onclick: () => homeToLog('Upload problem') }, `${count(h.failed)} not accepted by a logbook`) : '');
}

let heardAt = 0; let heardTimer = null;
// Who has heard the user in the last hour. It only reads what the program has already collected.
async function homeHeard() {
  heardAt = Date.now();
  const r = await call('pskSummary');
  const host = $('#homeheard');
  if (!host) return;
  const st = (n) => `${num(n)} ${n === 1 ? 'station' : 'stations'}`;
  const body = !r.call ? [el('p', { class: 'soft' }, 'Add your callsign in Settings, or start JTDX, to see who hears you.')]
    : r.heardBy ? [el('p', { class: 'lead' }, el('b', {}, num(r.heardBy)), ` ${r.heardBy === 1 ? 'station' : 'stations'} in the last hour`),
      el('p', { class: 'soft' }, [r.far && `Furthest: ${r.far.call}, ${num(r.far.km)} km.`, r.hears && `You heard ${st(r.hears)}.`].filter(Boolean).join(' ')),
      el('div', { class: 'homebands' }, r.bands.map(([b, n]) => el('span', {}, el('i', { class: 'sw', style: `background:${Psk.colour(b)}` }), `${b} `, el('span', { class: 'soft' }, num(n)))))]
      : [el('p', { class: 'soft' }, r.state === 'off' ? 'Collecting reports is switched off. Open PSK Reporter to start.' : r.state === 'live' ? `${r.hears ? `You heard ${st(r.hears)}, but nobody` : 'Nobody'} has reported ${r.call} in the last hour. Reports take a few minutes to arrive after you transmit.` : 'Not connected to PSK Reporter at the moment.')];
  host.replaceChildren(...body);
}
function homeSpots() { // new reports can arrive many times a second
  if (tab !== 'home' || heardTimer) return;
  heardTimer = setTimeout(() => { heardTimer = null; if (tab === 'home') homeHeard(); }, Math.max(300, 4000 - (Date.now() - heardAt)));
}

function drawHome() {
  const old = $('#home'); const keep = old ? old.scrollTop : 0;
  if (old && document.activeElement && document.activeElement.id === 'homespan') return; // its list is open
  const was = $('#homeheard');
  const heard = el('section', {}, el('div', { class: 'homehead' }, el('h3', {}, 'Who is hearing you'), el('span', { class: 'grow' }), el('button', { class: 'link', onclick: () => go('psk') }, 'PSK Reporter')), was || el('div', { id: 'homeheard' }));
  const all = allQsos().list;
  const top = el('div', { class: 'row hometop' }, el('h2', {}, S.settings.myCall || (S.radio && S.radio.deCall) || 'Your station'),
    el('span', { class: 'soft grow' }, book.at ? `Including your QRZ log, up to date at ${new Date(book.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : all.length ? 'Only QSOs logged here. Download your QRZ log to count the rest.' : ''), el('span', { id: 'getlog' }));
  if (!all.length) $('#view').replaceChildren(el('div', { class: 'pane', id: 'home' }, top, el('div', { class: 'homegrid' }, firstRun(), el('div', { class: 'homeside' }, heard, homeBooks({ failed: 0 })))));
  else {
    const h = homeFacts(); const s = h.sum; const now = new Date(); const y = String(now.getUTCFullYear()); const lastY = String(y - 1);
    const today = h.days.get(utcDay(now)) || 0; const yday = h.days.get(utcDay(new Date(now.getTime() - 86400000))) || 0;
    $('#view').replaceChildren(el('div', { class: 'pane', id: 'home' }, top,
      el('div', { class: 'figs' },
        homeFig('Today', num(today), `${num(yday)} yesterday`, 'QSOs since midnight UTC. Show them in the log.', () => homeToLog('Today')),
        homeFig('This year', num(h.years.get(y) || 0), h.years.has(lastY) ? `${num(h.years.get(lastY))} in ${lastY}` : `${num(s.n)} in all`, 'Show them in the log', () => homeToLog('This year')),
        homeFig('QSOs in all', num(s.n), `${Math.round((s.ok / s.n) * 100)}% confirmed`, 'Open the log', () => homeToLog('')),
        homeFig('DXCC countries', num(s.dxcc.size), `${num(countOk(s.dxcc))} confirmed`, h.newest ? `Newest: ${h.newest.name}, ${homeDate(h.newest.date)}. Open Stats.` : 'Open Stats', () => { statFilter = ''; go('stats'); }),
        homeFig('Grid squares', num(s.grids.size), `${num(countOk(s.grids))} confirmed`, 'Open the map', () => go('map')),
        h.far ? homeFig('Furthest QSO', [num(h.far.km), el('small', {}, ' km')], `${h.far.call}, ${homeDate(h.far.date)}`, 'Show this station in the log', () => homeToLog('', { call: h.far.call })) : ''),
      el('div', { class: 'homegrid' }, el('div', { class: 'homeside' }, homeChart(h), homeLatest(h)), el('div', { class: 'homeside' }, heard, homeBooks(h),
        h.newest ? el('section', {}, el('div', { class: 'homehead' }, el('h3', {}, 'Newest country')), el('p', {}, el('b', {}, h.newest.name), el('span', { class: 'soft' }, `, first worked ${homeDate(h.newest.date)}`))) : ''))));
  }
  $('#home').scrollTop = keep;
  drawGet(); homeHeard();
}
