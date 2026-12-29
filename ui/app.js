'use strict';
const BANDS = ['160m', '80m', '60m', '40m', '30m', '20m', '17m', '15m', '12m', '10m', '6m', '4m', '2m', '1.25m', '70cm', '33cm', '23cm', '13cm', '9cm', '6cm', '3cm', '1.25cm', '6mm', '4mm', '2.5mm', '2mm', '1mm'];
const MODES = ['FT8', 'FT4', 'FST4', 'Q65', 'JT65', 'JT9', 'JT4', 'MSK144', 'JS8', 'T10', 'CW', 'SSB', 'FM', 'RTTY', 'PSK'];
const SATMODES = [['SX', '13cm up, 3cm down'], ['VU', '2m up, 70cm down'], ['UV', '70cm up, 2m down'], ['LU', '23cm up, 70cm down'], ['LV', '23cm up, 2m down'], ['UU', '70cm up and down'], ['VV', '2m up and down'], ['A', '2m up, 10m down'], ['HU', '15m up, 70cm down'], ['AU', '10m up, 70cm down'], ['K', '15m up, 10m down'], ['T', '15m up, 2m down']];
const SHORT = { qrz: 'QRZ', eqsl: 'eQSL', qrzcq: 'QRZCQ', clublog: 'Club Log', lotw: 'LoTW', hrdlog: 'HRDLog', hamqth: 'HamQTH', wavelog: 'Wavelog', qo100dx: 'QO-100 club' };
const MARK = { sent: ['✓', 'Sent'], dup: ['=', 'Already there, nothing added'], pending: ['…', 'Waiting'], sending: ['…', 'Sending'], failed: ['✕', 'Not accepted'], skipped: ['–', 'Not sent'] };
const TABS = [['log', 'Log'], ['map', 'Map'], ['psk', 'PSK Reporter'], ['stats', 'Stats'], ['setups', 'Satellites and transverters'], ['books', 'Logbooks'], ['settings', 'Settings']];

let S = null;
const log = new Map();
let tab = 'log';
let selected = null; // QSO id
let search = '';
let setupId = null;
let draft = null;
let bookId = 'qrz';

function toast(text, kind = 'info') {
  const t = el('div', { class: `toast ${kind}`, title: 'Click to dismiss', onclick: () => t.remove() }, text);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), kind === 'error' ? 12000 : 5000);
}
const field = (label, input, hint) => el('label', { class: 'field' }, el('span', {}, label), input, hint && el('small', {}, hint));
const check = (label, checked, onchange, props = {}) => el('label', { class: 'check' }, el('input', { type: 'checkbox', checked, onchange, ...props }), el('span', {}, label));
const options = (list, value) => list.map(([v, t]) => el('option', { value: v, selected: v === value }, t));
const errs = () => el('ul', { class: 'errs', role: 'alert' });
const showErrs = (node, list) => node.replaceChildren(...list.map((e) => el('li', {}, e)));
const datalist = (id, items) => el('datalist', { id }, items.map(([v, t]) => el('option', { value: v }, t || '')));
const mhz = (n) => { if (n === null || n === undefined) return ''; const s = Number(n).toFixed(6).replace(/0+$/, ''); const [i, d = ''] = s.split('.'); return `${i}.${d.padEnd(3, '0')}`; };
const shownMode = (f) => f.SUBMODE || f.MODE || '';
const setupOf = (id) => S.settings.profiles.find((p) => p.id === id) || S.catalog.find((p) => p.id === id);
const groupsOf = (list) => [...new Set(list.map((c) => c.group))].map((g) => el('optgroup', { label: g }, list.filter((c) => c.group === g).map((c) => el('option', { value: c.id }, c.name))));
const serviceIds = () => Object.keys(S.services).filter((id) => S.services[id].enabled);

/* ---- signal path ---- */
const roughBand = (m) => (m >= 420 && m <= 450 ? '70cm' : m >= 144 && m <= 148 ? '2m' : '');
function drawPath() {
  const host = $('#path');
  const { radio, onAir, settings } = S;
  const prof = setupOf(settings.activeProfile);
  const live = !!(radio && radio.dialMHz);
  const bad = S.listen.filter((l) => !l.ok);
  const stop = (cls, cap, big, sub, on = live) => el('div', { class: `stop ${cls} ${on ? 'live' : ''}` }, el('span', { class: 'cap' }, cap), el('div', { class: 'wire' }), el('span', { class: 'big' }, big || '–'), el('span', { class: 'sub' }, sub || ''));
  let tx; let rx; let as;
  if (!live) { tx = ['', '']; rx = ['', '']; as = [prof && prof.satName ? prof.satName : '–', '']; } else if (onAir) {
    tx = [onAir.tx !== null ? mhz(onAir.tx) : onAir.band, onAir.tx !== null ? onAir.band : ''];
    const same = onAir.bandRx === onAir.band || !onAir.bandRx;
    rx = [onAir.rx !== null ? mhz(onAir.rx) : same ? tx[0] : onAir.bandRx, onAir.rx !== null ? onAir.bandRx : same ? tx[1] : ''];
    as = [prof.propMode === 'SAT' ? prof.satName : onAir.band, `${prof.mode || radio.mode || ''}${prof.propMode === 'SAT' ? `, ${onAir.band} up` : ''}`];
  } else { tx = [mhz(radio.dialMHz), roughBand(radio.dialMHz)]; rx = tx; as = ['As received', radio.mode || '']; }

  let msg;
  if (bad.length) msg = el('span', { class: 'bad' }, bad[0].error, ' ', el('button', { class: 'btn quiet', onclick: () => call('retryListen') }, 'Try again'));
  else if (!radio && S.plainOnly) msg = el('span', { class: 'soft' }, 'Receiving logged QSOs only. To see the live dial here, use this port for the primary UDP server in JTDX.');
  else if (!radio) msg = el('span', { class: 'soft' }, `Waiting for JTDX or WSJT-X on port ${S.listen.map((l) => l.port).join(' and ')}.`);
  else if (live && !prof && roughBand(radio.dialMHz)) msg = el('span', { class: 'warn' }, `QSOs will be logged as ${roughBand(radio.dialMHz)}. If you are on a transverter, choose it here first.`);
  else if (live && prof && !onAir) msg = el('span', { class: 'warn' }, `The radio is not on ${prof.direct ? 'a band' : 'the frequencies'} for ${prof.name}, so QSOs will be logged as received.`);
  else msg = el('span', { class: 'soft' }, `Connected to ${radio.id}${radio.deCall ? ` as ${radio.deCall}` : ''}.`);

  // The selector and the tick box stay in place so an open list is not closed by a status update.
  if (!host.firstChild) {
    host.append(
      el('div', { class: 'pathrow' }, el('div', { class: 'stop setup' }, el('span', { class: 'cap' }, 'Satellite or transverter'),
        el('select', { id: 'pick', 'aria-label': 'Satellite or transverter in use', onchange: (e) => { if (e.target.value === '+') { e.target.value = S.settings.activeProfile; go('setups', ownSat()); } else call('setActive', e.target.value); } })), el('div', { id: 'stops' }),
        el('div', { id: 'clock' }, el('span', { class: 'cap' }, 'UTC'), el('span', { class: 'big', id: 'utc' }), el('span', { class: 'sub', id: 'local' }))),
      el('div', { class: 'pathfoot' }, el('div', { id: 'pathmsg' }), el('div', { id: 'qso', role: 'status', 'aria-label': 'QSO status' }), check('Send to logbooks automatically', true, (e) => call('setAutoSend', e.target.checked), { id: 'auto' })));
  }
  const pick = $('#pick');
  const names = JSON.stringify([settings.activeProfile, settings.profiles.map((p) => [p.id, p.name])]);
  if (pick.dataset.names !== names) {
    pick.dataset.names = names;
    pick.replaceChildren(...options([['', 'None, log as received']], ''), settings.profiles.length ? el('optgroup', { label: 'My setups' }, options(settings.profiles.map((p) => [p.id, p.name]))) : '', ...groupsOf(S.catalog),
      el('optgroup', { label: 'Not listed?' }, el('option', { value: '+' }, 'Add my own satellite')));
    pick.value = settings.activeProfile;
  }
  $('#auto').checked = settings.autoSend;
  $('#pathmsg').replaceChildren(msg);
  drawQso();
  $('#stops').replaceChildren(stop('', 'Radio dial', live ? mhz(radio.dialMHz) : '', live ? 'MHz' : ''),
    stop('', 'You transmit on', ...tx), stop('', 'You receive on', ...rx), stop('', 'Logged as', ...as));
}

let qsoShown = '';
function drawQso() {
  const q = S.qso;
  const host = $('#qso');
  host.hidden = !q;
  if (!q) { qsoShown = ''; return; }
  const own = q.id && log.get(q.id);
  const up = own && own.sends.qrz ? { sent: 'on QRZ', dup: 'already on QRZ', failed: 'QRZ did not accept it', pending: 'waiting for QRZ', sending: 'sending to QRZ' }[own.sends.qrz.state] : '';
  const at = q.logged ? new Date(q.logged).toISOString().slice(11, 16) : '';
  const text = q.logged ? `Logged at ${at} UTC${up ? `, ${up}` : ''}` : q.text;
  const now = JSON.stringify([q.tx, q.call, text, q.sent, q.rcvd, q.caller, q.steps]);
  if (now === qsoShown) return; // status messages arrive often; leave the box alone when nothing changed
  qsoShown = now;
  const state = q.tx.on ? ['on', 'Sending'] : q.tx.enabled ? ['ready', 'Listening'] : ['off', 'Tx off'];
  const reports = [q.sent && `you sent ${q.sent}`, q.rcvd && !text.includes(q.rcvd) && `you got ${q.rcvd}`].filter(Boolean).join(', ');
  host.className = q.logged ? 'done' : '';
  host.replaceChildren(el('span', { class: `tx ${state[0]}` }, state[1]),
    el('div', { class: 'say' }, q.call ? el('b', {}, q.call) : '', el('span', {}, text), reports ? el('span', { class: 'soft' }, reports) : '', q.caller ? el('span', { class: 'warn' }, `${q.caller} is calling you`) : ''),
    ...(q.steps.length ? [el('ol', { class: 'steps' }, q.steps.map((x) => el('li', { class: x.done ? 'done' : '', title: x.done ? `${x.name}: done` : `${x.name}: not yet` }, x.name)))] : []));
}

const two = (n) => String(n).padStart(2, '0');
function tickClock() {
  const d = new Date();
  if ($('#utc')) {
    $('#utc').textContent = `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`;
    $('#local').textContent = `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}, local ${two(d.getHours())}:${two(d.getMinutes())}`;
  }
  setTimeout(tickClock, 1000 - (Date.now() % 1000) + 5);
}

/* ---- updates ---- */
let U = null;
let updateLater = ''; // version put off until the next start
let notesOpen = false;
function drawUpdate() {
  const host = $('#update');
  const show = U && (['downloading', 'installing'].includes(U.state) || (U.state === 'available' && updateLater !== U.version));
  host.hidden = !show;
  if (!show) { host.replaceChildren(); return; }
  if (U.state === 'installing') { host.replaceChildren(el('b', {}, `Installing version ${U.version}`), el('span', {}, 'The program will close and open again by itself.')); return; }
  if (U.state === 'downloading') { host.replaceChildren(el('b', {}, `Downloading version ${U.version}`), el('progress', { max: 100, value: U.percent, 'aria-label': 'Download progress' }), el('span', {}, `${U.percent}%`)); return; }
  host.replaceChildren(el('b', {}, `Version ${U.version} is available`),
    el('span', { class: 'grow' }, U.failed ? U.message : `You have ${S.version}. The program closes for a few seconds to update, so finish any QSO first.`),
    ...(U.notes ? [el('button', { class: 'btn', 'aria-expanded': String(notesOpen), onclick: () => { notesOpen = !notesOpen; drawUpdate(); } }, notesOpen ? 'Hide what is new' : 'What is new')] : []),
    el('button', { class: 'btn', onclick: () => { updateLater = U.version; drawUpdate(); } }, 'Later'), el('button', { class: 'btn main', onclick: () => call('updateNow') }, U.failed ? 'Try again' : 'Update now'),
    ...(notesOpen && U.notes ? [el('p', { class: 'notes' }, U.notes)] : []));
}
function gotUpdates(u) {
  const was = U && U.state;
  U = u;
  drawUpdate();
  if (u.manual && was === 'checking' && ['none', 'error'].includes(u.state)) toast(u.message, u.state === 'error' ? 'error' : 'info');
  if (u.manual && u.state === 'available') updateLater = '';
}

/* ---- tabs ---- */
function drawTabs() {
  $('#tabs').replaceChildren(...TABS.map(([id, name]) => el('button', { role: 'tab', 'aria-selected': String(tab === id), onclick: () => go(id) },
    id === 'setups' ? ['Satellites', el('span', { class: 'long' }, ' and transverters')] : name, id === 'books' && Object.values(S.services).some((s) => s.enabled && s.paused) ? el('span', { class: 'bad' }, ' (check)') : null)), el('button', { class: 'btn look', onclick: () => call('openLookup', (S.radio && S.radio.dxCall) || '') }, 'Callsign lookup'), el('span', { class: 'credit' }, 'Made by GI8RPM'));
}
function go(id, newDraft = null) { tab = id; draft = newDraft; if (newDraft) setupId = null; drawTabs(); drawView(); }
function drawView() { Psk.unmount(); ({ log: drawLog, map: drawMap, psk: () => Psk.mount($('#view'), false), stats: () => drawStats(), setups: drawSetups, books: drawBooks, settings: drawSettings })[tab](); }

/* ---- log ---- */
const mark = (st) => { const [c, t] = MARK[st.state]; return el('span', { class: `mk ${st.state}`, title: st.msg ? `${t}: ${st.msg}` : t, role: 'img', 'aria-label': t }, c); };
let rules = {}; // what the log list is filtered by
let filterId = ''; // the ready-made or saved filter the rules came from
let panelOpen = false;
let limit = 300;
const bookSends = new Map(); // uploads of downloaded QSOs, by row id
let merged = null; // cached list of every QSO, newest first
function allQsos() {
  if (merged) return merged;
  places.clear();
  const { match, extra } = mergeBook([...log.values()], book.qsos);
  const at = (q) => q.fields.QSO_DATE + (q.fields.TIME_ON || '').padEnd(6, '0');
  const list = [...log.values(), ...extra.map((b, i) => bookRow(b, i, bookSends.get(`qrz:${b.id}`)))].map((q) => [at(q), q]).sort((x, y) => (x[0] < y[0] ? 1 : x[0] > y[0] ? -1 : 0)).map((x) => x[1]);
  merged = { list, match, byId: new Map(list.map((q) => [q.id, q])) };
  return merged;
}
const count = (n) => `${n.toLocaleString('en-GB')} ${n === 1 ? 'QSO' : 'QSOs'}`;
function drawLog() {
  $('#view').replaceChildren(el('div', { class: 'logwrap' },
    el('div', { class: 'logbar' }, el('input', { type: 'text', id: 'find', placeholder: 'Find a callsign or locator', 'aria-label': 'Find a callsign or locator', value: search, oninput: (e) => { search = e.target.value; limit = 300; drawRows(); } }),
      el('select', { id: 'source', 'aria-label': 'Filter', onchange: (e) => useFilter(e.target.value) }),
      el('button', { class: 'btn', id: 'more', 'aria-expanded': String(panelOpen), onclick: () => { panelOpen = !panelOpen; $('#more').setAttribute('aria-expanded', panelOpen); drawPanel(); } }, 'Edit filter'),
      el('span', { class: 'soft', id: 'count' }), el('span', { class: 'grow' }), el('span', { id: 'getlog' }), el('button', { class: 'btn', id: 'upbtn', 'aria-expanded': String(upOpen), onclick: () => { upOpen = !upOpen; upPlan = null; $('#upbtn').setAttribute('aria-expanded', upOpen); drawUpload(); planUpload(0); } }, 'Upload to logbooks'), el('button', { class: 'btn', onclick: async () => { const e = await call('openTxt'); if (e) toast(`Could not open log.txt: ${e}`, 'error'); } }, 'Open log.txt'), el('button', { class: 'btn', onclick: () => call('openLogFolder') }, 'Open folder')),
    el('div', { id: 'panel' }), el('div', { id: 'upload' }), el('div', { id: 'uploads', role: 'status' }), el('div', { class: 'scroll', id: 'rows' })));
  drawFilters(); drawPanel(); drawGet(); drawRows(); drawUpload(); drawUploads();
  if (selected) drawDetails();
}
/* uploading many at once */
let listed = []; // the QSOs the filter is showing
let upOpen = false;
let upPlan = null;
let upStation = '';
const upPick = {}; // logbooks ticked or unticked by hand
let upTimer = null;
function planUpload(ms) {
  clearTimeout(upTimer);
  if (!upOpen) return;
  upTimer = setTimeout(async () => { upPlan = await call('uploadPlan', { ids: listed.map((q) => q.id), station: upStation }); drawUpload(); }, ms);
}
const howLong = (s) => (s < 90 ? 'about a minute' : s < 5400 ? `about ${Math.round(s / 60)} minutes` : `about ${Math.round(s / 3600)} hours`);
function drawUpload() {
  const host = $('#upload');
  if (!host) return;
  if (!upOpen) { host.replaceChildren(); return; }
  const p = upPlan;
  if (!p) { host.replaceChildren(el('div', { class: 'panel' }, 'Checking which QSOs each logbook still needs')); return; }
  const n = (v) => v.toLocaleString('en-GB');
  const ticked = (id) => p.services[id].ready && p.services[id].todo > 0 && upPick[id] !== false;
  const ready = Object.entries(p.services).filter(([, s]) => s.ready);
  const off = Object.entries(p.services).filter(([, s]) => !s.ready);
  const go_ = el('button', { class: 'btn main', type: 'button', onclick: async () => {
    const r = await call('uploadStart', { ids: listed.map((q) => q.id), services: ready.map(([id]) => id).filter(ticked), station: p.station });
    if (r.error) { toast(r.error, 'error'); return; }
    toast('Upload started. You can carry on using the program.');
    upOpen = false; upPlan = null; $('#upbtn').setAttribute('aria-expanded', 'false'); drawUpload();
  } });
  const refresh = () => { const some = ready.some(([id]) => ticked(id)); go_.disabled = !some || p.stale; go_.textContent = some || !ready.length ? 'Upload' : 'Nothing to upload'; };
  refresh();
  host.replaceChildren(el('div', { class: 'panel stack' }, el('h3', {}, `Upload ${p.total === 1 ? 'this QSO' : `these ${n(p.total)} QSOs`}`),
    el('p', { class: 'soft' }, 'This sends the QSOs listed below, so choose a filter first if you only want some of them. Any that a logbook already has from this program are left out.'),
    p.stale && el('div', { class: 'fix' }, el('p', {}, 'Your QRZ download is from an older version and does not say which callsign and locator you used. Download it again before uploading.'), el('button', { class: 'btn main', type: 'button', onclick: () => getBook() }, 'Download from QRZ')),
    p.stations.length > 1 && el('div', { class: 'narrow' }, field('QSOs made as', el('select', { onchange: (e) => { upStation = e.target.value; planUpload(0); } }, options(p.stations.map(([c, k]) => [c, `${c || 'Callsign not known'} (${n(k)})`]), p.station)), 'One callsign at a time, because each logbook account belongs to one callsign.')),
    p.if70 > 0 && el('p', { class: 'warn' }, `${n(p.if70)} of these ${p.if70 === 1 ? 'is' : 'are'} logged as 70cm with no satellite. If ${p.if70 === 1 ? 'it was' : 'they were'} really made through your transverter, correct ${p.if70 === 1 ? 'it' : 'them'} before uploading.`),
    ready.length ? el('div', { class: 'uplist' }, ready.map(([id, s]) => el('label', { class: 'check' }, el('input', { type: 'checkbox', 'data-up': id, checked: ticked(id), disabled: !s.todo, onchange: (e) => { upPick[id] = e.target.checked; refresh(); } }),
      el('span', {}, el('b', {}, s.name), el('span', { class: s.paused ? 'bad' : 'soft' }, s.paused ? `Paused: ${s.paused}` : [s.todo ? `${n(s.todo)} to send, ${howLong(s.seconds)}` : 'Nothing to send', s.done && `${n(s.done)} already there`, s.skip && `${n(s.skip)} not QO-100`].filter(Boolean).join('. ')))))) : el('p', {}, 'No logbooks are switched on yet.'),
    off.length > 0 && el('div', { class: 'row' }, el('span', { class: 'soft' }, 'Not set up:'), off.map(([id, s]) => el('button', { class: 'btn', type: 'button', onclick: () => { bookId = id; go('books'); } }, s.name))),
    el('div', { class: 'row' }, go_, el('button', { class: 'btn quiet', type: 'button', onclick: () => { upOpen = false; $('#upbtn').setAttribute('aria-expanded', 'false'); drawUpload(); } }, 'Close'))));
}
function drawUploads() { // progress
  const host = $('#uploads');
  if (!host) return;
  const left = Object.entries(S.uploads || {});
  host.hidden = !left.length;
  if (left.length) host.replaceChildren(el('span', {}, `Uploading. Still to go: ${left.map(([id, k]) => `${S.services[id].name} ${k.toLocaleString('en-GB')}${S.services[id].paused ? ' (paused, check Logbooks)' : ''}`).join(', ')}`), el('button', { class: 'btn', onclick: () => call('uploadStop') }, 'Stop'));
}

/* filters */
const copyOf = (q) => q.book || allQsos().match.get(q.id);
const places = new Map(); // QSO id -> its entity and zone
function placeOf(q) { let p = places.get(q.id); if (!p) places.set(q.id, p = place(q.fields.CALL, copyOf(q))); return p; }
const entityName = (q) => (ENTITY.get(placeOf(q).code) || {}).name || '';
const countryOf = (q) => [entityName(q), (copyOf(q) || {}).country].filter(Boolean).join('\n');
const filterTest = (rl) => makeTest(rl, copyOf, new Date(), countryOf);
const savedFilters = () => S.settings.filters || [];
function quickFilters() { // one per band, mode and satellite in the log
  const seen = { band: new Set(), mode: new Set(), sat: new Set() };
  for (const q of allQsos().list) { const f = q.fields; if (f.BAND) seen.band.add(f.BAND); if (shownMode(f)) seen.mode.add(shownMode(f)); if (f.SAT_NAME) seen.sat.add(f.SAT_NAME.toUpperCase()); }
  return { band: BANDS.filter((b) => seen.band.has(b)), mode: [...seen.mode].sort(), sat: [...seen.sat].sort() };
}
function filterMenu(custom) {
  const q = quickFilters();
  const own = savedFilters();
  const group = (label, list) => (list.length ? [el('optgroup', { label }, list.map(([v, t]) => el('option', { value: v }, t)))] : []);
  return [el('option', { value: '' }, 'All QSOs'), ...(custom ? [el('option', { value: 'custom' }, 'Custom filter')] : []),
    ...group('My filters', own.map((f) => [f.id, f.name])), ...group('Ready-made', FILTER_PRESETS.map((f) => [f.id, f.name])),
    ...['band', 'mode', 'sat'].flatMap((k) => group({ band: 'Band', mode: 'Mode', sat: 'Satellite' }[k], q[k].map((v) => [`${k}:${v}`, v])))];
}
function rulesFor(id) {
  const m = /^(band|mode|sat):(.*)$/.exec(id);
  const f = m ? { rules: { [m[1]]: m[2] } } : [...savedFilters(), ...FILTER_PRESETS].find((x) => x.id === id);
  return f ? { ...f.rules } : null;
}
function drawFilters() {
  const host = $('#source');
  if (!host || host === document.activeElement) return;
  host.replaceChildren(...filterMenu(filterId === 'custom'));
  host.value = filterId;
  if (host.selectedIndex < 0) { filterId = 'custom'; drawFilters(); }
}
function useFilter(id) {
  if (id !== 'custom') rules = rulesFor(id) || {};
  filterId = id; limit = 300;
  if ($('#source')) $('#source').blur();
  drawFilters(); drawPanel(); drawRows();
}
function drawPanel() {
  const host = $('#panel');
  if (!host) return;
  host.replaceChildren();
  if (!panelOpen || !allQsos().list.length) return;
  const own = savedFilters().find((f) => f.id === filterId);
  const set = (k, v) => {
    if (v) rules[k] = v; else delete rules[k];
    if (!own) filterId = Object.keys(rules).length ? 'custom' : '';
    limit = 300;
    drawFilters(); drawRows();
    dates.style.display = rules.when === 'between' ? '' : 'none';
  };
  const text = (k, ph) => el('input', { type: 'text', value: rules[k] && rules[k] !== '-' ? rules[k] : '', placeholder: ph || '', oninput: (e) => set(k, e.target.value.trim()) });
  const pick = (k, list) => el('select', { onchange: (e) => set(k, e.target.value) }, options([['', 'Any'], ...list, ...(rules[k] && !list.some((x) => x[0] === rules[k]) ? [[rules[k], rules[k]]] : [])], rules[k] || ''));
  const q = quickFilters();
  const same = (l) => l.map((x) => [x, x]);
  const date = (k) => el('input', { type: 'text', value: rules[k] || '', placeholder: 'YYYY-MM-DD', oninput: (e) => set(k, e.target.value.trim()) });
  const dates = el('div', { class: 'pair', style: rules.when === 'between' ? '' : 'display:none' }, field('From', date('from')), field('To', date('to')));
  const name = el('input', { type: 'text', value: own ? own.name : '', placeholder: 'Name, such as EU on 13cm', 'aria-label': 'Filter name' });
  const save = async () => {
    const r = await call('saveFilter', { id: own && own.id, name: name.value, rules });
    if (r.error) { toast(r.error, 'error'); return; }
    S = (await call('init')).state; filterId = r.id;
    toast(`Filter "${name.value.trim()}" saved. It is under My filters.`);
    drawFilters(); drawPanel();
  };
  host.append(el('form', { class: 'panel', onsubmit: (e) => { e.preventDefault(); save(); } },
    el('div', { class: 'fields' },
      field('Callsign', text('call', 'F* starts with F')), field('Locator', text('grid', 'JN or JN19')), field('Country', text('country', 'France')),
      field('Band', pick('band', same(q.band))), field('Mode', pick('mode', same(q.mode))), field('Satellite', pick('sat', [['*', 'Any satellite'], ['-', 'No satellite'], ...same(q.sat)])),
      field('Confirmed', pick('confirmed', [['yes', 'Confirmed'], ['no', 'Not confirmed']])), field('Date', pick('when', [['today', 'Today'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['month', 'This month'], ['year', 'This year'], ['between', 'Between two dates']])),
      field('Logged by', pick('source', [['mine', 'This program'], ['qrz', 'Only on QRZ']])), field('Upload', pick('upload', [['failed', 'Has a problem'], ['waiting', 'Waiting'], ['sent', 'Sent']])), dates),
    el('div', { class: 'row' }, el('div', { class: 'namebox' }, name), el('button', { class: 'btn main' }, own ? 'Save changes' : 'Save as my filter'),
      own && el('button', { class: 'btn quiet', type: 'button', onclick: async () => { await call('deleteFilter', own.id); S = (await call('init')).state; toast(`Filter "${own.name}" deleted.`); useFilter(''); } }, 'Delete filter'),
      el('button', { class: 'btn quiet', type: 'button', onclick: () => useFilter('') }, 'Clear'))));
}
function drawGet() {
  const host = $('#getlog');
  if (host) host.replaceChildren(progress === null ? el('button', { class: 'btn', onclick: () => getBook() }, 'Download from QRZ') : el('button', { class: 'btn', onclick: () => call('stopBook') }, progress ? `Stop download (${progress.toLocaleString('en-GB')})` : 'Checking QRZ. Stop'));
}
// Like QRZ's own log: a clear tag when confirmed, quiet when not.
function confirmedTag(b) {
  if (b && b.ok) return el('span', { class: 'conf', title: b.by ? `Confirmed by ${b.by}` : 'Confirmed' }, '✓ Confirmed');
  return el('span', { class: 'soft', title: b ? 'QRZ has it, but it is not confirmed' : 'Download from QRZ to see if it is confirmed' }, b ? 'Not yet' : '–');
}
function onQrz(q) {
  const b = copyOf(q);
  if (q.sends.qrz) return mark(q.sends.qrz);
  const t = b && (b.ok ? 'On QRZ, confirmed' : 'On QRZ');
  return b ? el('span', { class: 'mk sent', title: t, role: 'img', 'aria-label': t }, '✓') : '';
}
function drawRows() {
  const host = $('#rows');
  if (!host) return;
  const { list } = allQsos();
  for (const id of ['#find', '#source', '#more', '#upbtn']) $(id).hidden = !list.length;
  if (!list.length) { host.replaceChildren(firstRun()); $('#count').textContent = ''; return; }
  const s = search.trim().toUpperCase();
  const test = filterTest(rules);
  const all = list.filter((q) => test(q) && (!s || q.fields.CALL.includes(s) || (q.fields.GRIDSQUARE || '').toUpperCase().includes(s)));
  listed = all;
  if (upOpen) planUpload(300);
  const rows = all.slice(0, limit);
  $('#count').textContent = all.length === list.length ? count(all.length) : `${all.length.toLocaleString('en-GB')} of ${count(list.length)}`;
  const ids = Object.keys(SHORT).filter((id) => S.services[id].enabled || rows.some((q) => q.sends[id]) || (id === 'qrz' && book.qsos.length));
  host.replaceChildren(el('table', {}, el('thead', {}, el('tr', {}, ['Date', 'UTC', 'Call', 'Locator', 'Sent', 'Rcvd', 'Band', 'Mode', 'Satellite', 'Confirmed'].map((t) => el('th', {}, t)), ids.map((id) => el('th', { class: 'svc' }, SHORT[id])))),
    el('tbody', {}, rows.map((q) => {
      const f = q.fields;
      return el('tr', { class: q.id === selected ? 'sel' : '', onclick: () => { selected = q.id; drawRows(); drawDetails(); } },
        el('td', {}, niceDate(f.QSO_DATE)), el('td', {}, niceTime(f.TIME_ON || '')), el('td', { class: 'call' }, el('button', { title: 'Open this QSO' }, f.CALL)), el('td', {}, f.GRIDSQUARE || ''),
        el('td', {}, f.RST_SENT || ''), el('td', {}, f.RST_RCVD || ''), el('td', {}, f.BAND_RX ? `${f.BAND} / ${f.BAND_RX}` : f.BAND || ''), el('td', {}, shownMode(f)), el('td', {}, f.SAT_NAME || ''), el('td', {}, confirmedTag(copyOf(q))),
        ids.map((id) => el('td', { class: 'svc' }, id === 'qrz' ? onQrz(q) : q.sends[id] ? mark(q.sends[id]) : '')));
    }))), ...(all.length > limit ? [el('div', { class: 'more' }, el('button', { class: 'btn', onclick: () => { limit += 500; drawRows(); } }, `Show more. ${(all.length - limit).toLocaleString('en-GB')} older`))] : []),
    ...(all.length ? [] : [el('p', { class: 'soft', style: 'padding:20px 0' }, 'No QSOs match.')]));
}
// Downloaded QSOs live on QRZ, so they are shown but not edited here.
function bookDetails(q) {
  const f = q.fields;
  const rows = [['Date', niceDate(f.QSO_DATE)], ['Start (UTC)', niceTime(f.TIME_ON || '')], ['End (UTC)', f.TIME_OFF && niceTime(f.TIME_OFF)], ['Locator', f.GRIDSQUARE], ['Transmit', [f.BAND, f.FREQ && `${f.FREQ} MHz`].filter(Boolean).join(', ')], ['Receive', [f.BAND_RX, f.FREQ_RX && `${f.FREQ_RX} MHz`].filter(Boolean).join(', ')],
    ['Mode', f.MODE], ['Report sent', f.RST_SENT], ['Report received', f.RST_RCVD], ['Satellite', [f.SAT_NAME, f.SAT_MODE].filter(Boolean).join(', ')], ['Name', f.NAME], ['Comment', f.COMMENT], ['Country', q.book.country || entityName(q)], ['Confirmed', q.book.ok ? `Yes${q.book.by ? `, by ${q.book.by}` : ''}` : 'Not yet']].filter((x) => x[1]);
  return el('aside', { 'aria-label': 'QSO details' },
    el('div', { class: 'head' }, el('h2', {}, f.CALL), el('button', { class: 'btn quiet', onclick: () => { selected = null; drawRows(); drawDetails(); } }, 'Close')),
    el('p', { class: 'soft' }, 'Downloaded from QRZ. To change it, edit it on QRZ and download again.'),
    el('dl', {}, rows.flatMap(([t, v]) => [el('dt', {}, t), el('dd', {}, v)])), el('div', { style: 'margin-top:16px' }, lookBtn(f.CALL)), el('h3', { style: 'margin:20px 0 4px' }, 'Other logbooks'), sendList(q));
}
const lookBtn = (c) => el('button', { class: 'btn', type: 'button', onclick: () => call('openLookup', c) }, 'Look up callsign');
function firstRun() {
  return el('div', { class: 'empty' }, el('h2', {}, 'No QSOs yet'),
    el('p', {}, 'QSOs appear here as soon as you log them in JTDX or WSJT-X. Before the first one:'),
    el('ol', {},
      el('li', {}, 'Check the frequencies for your transverter, or add your own satellite.', el('button', { class: 'btn', onclick: () => go('setups') }, 'Satellites and transverters')),
      el('li', {}, 'Add your QRZ key and any other logbooks.', el('button', { class: 'btn', onclick: () => go('books') }, 'Logbooks')),
      el('li', {}, 'Choose your satellite or transverter in the box at the top left.'),
      el('li', {}, `In JTDX or WSJT-X, open Settings, Reporting. Set the UDP server to 127.0.0.1 and the port to ${S.settings.port}. Turn off logged QSO uploads in GridTracker so nothing is sent twice.`)));
}

let shownDetails = null;
function drawDetails(force = true) {
  const old = $('#view aside');
  const q = selected && (log.get(selected) || allQsos().byId.get(selected));
  if (!q || tab !== 'log') { if (old) old.remove(); shownDetails = null; return; }
  if (q.book) { if (!force && old && shownDetails === q.id) { $('.sends', old).replaceWith(sendList(q)); return; } if (force || shownDetails !== q.id) { shownDetails = q.id; const a = bookDetails(q); if (old) old.replaceWith(a); else $('#view').append(a); } return; }
  if (!force && old && shownDetails === q.id) { $('.sends', old).replaceWith(sendList(q)); return; }
  shownDetails = q.id;
  const f = q.fields;
  const inp = (name, v, p = {}) => el('input', { type: 'text', name, value: v || '', ...p });
  const band = (name, v) => el('select', { name }, options([['', '–'], ...BANDS.map((b) => [b, b])], v || ''));
  const e = errs();
  const noStart = /^0000(00)?$/.test(f.TIME_ON) && f.TIME_OFF && f.TIME_OFF.slice(0, 4) > '0010';
  const resendBox = serviceIds().some((id) => q.sends[id]) ? el('input', { type: 'checkbox', name: 'again', checked: true }) : null;
  const form = el('form', { onsubmit: async (ev) => {
    ev.preventDefault();
    const d = new FormData(form);
    const g = (k) => String(d.get(k) || '').trim();
    const ch = { CALL: g('CALL'), GRIDSQUARE: g('GRIDSQUARE'), QSO_DATE: g('date').replace(/-/g, ''), TIME_ON: g('on').replace(/:/g, ''), TIME_OFF: g('off').replace(/:/g, ''), FREQ: g('FREQ'), FREQ_RX: g('FREQ_RX'), BAND: g('BAND'), BAND_RX: g('BAND_RX'),
      SHOWN_MODE: g('mode'), RST_SENT: g('RST_SENT'), RST_RCVD: g('RST_RCVD'), SAT_NAME: g('SAT_NAME'), SAT_MODE: g('SAT_MODE'), COMMENT: g('COMMENT') };
    if (!ch.SAT_NAME && f.PROP_MODE === 'SAT') { ch.PROP_MODE = ''; ch.SAT_MODE = ''; }
    const r = await call('editQso', q.id, ch, resendBox && resendBox.checked ? serviceIds() : []);
    showErrs(e, r.errors);
    if (!r.errors.length) { toast(`${ch.CALL.toUpperCase()} saved${resendBox && resendBox.checked ? ' and queued to send' : ''}.`); shownDetails = null; drawDetails(); }
  } },
  el('div', { class: 'grid2' },
    field('Callsign', inp('CALL', f.CALL)), field('Locator', inp('GRIDSQUARE', f.GRIDSQUARE)),
    el('div', { class: 'span2' }, field('Date (UTC)', inp('date', niceDate(f.QSO_DATE), { placeholder: 'YYYY-MM-DD' }))),
    field('Start (UTC)', inp('on', niceTime(f.TIME_ON), { placeholder: 'HH:MM:SS' })), field('End (UTC)', inp('off', f.TIME_OFF ? niceTime(f.TIME_OFF) : '', { placeholder: 'HH:MM:SS' })),
    field('Transmit MHz', inp('FREQ', f.FREQ)), field('Transmit band', band('BAND', f.BAND)), field('Receive MHz', inp('FREQ_RX', f.FREQ_RX)), field('Receive band', band('BAND_RX', f.BAND_RX)),
    field('Mode', inp('mode', shownMode(f), { list: 'modes' })), field('Satellite', inp('SAT_NAME', f.SAT_NAME, { list: 'sats' })),
    field('Report sent', inp('RST_SENT', f.RST_SENT)), field('Report received', inp('RST_RCVD', f.RST_RCVD)),
    field('Satellite mode', inp('SAT_MODE', f.SAT_MODE, { list: 'satmodes' })), field('Comment', inp('COMMENT', f.COMMENT))),
  resendBox && el('div', { style: 'margin-top:14px' }, el('label', { class: 'check' }, resendBox, el('span', {}, 'Send the corrected QSO to my logbooks')),
    el('span', { class: 'hint' }, 'QRZ and HamQTH entries are replaced, which also drops any confirmation there. Other logbooks get a new entry, so delete the wrong one on their site.')),
  e, el('div', { class: 'row', style: 'margin-top:14px' }, el('button', { class: 'btn main' }, 'Save changes'),
    el('button', { class: 'btn quiet', type: 'button', onclick: async (ev) => {
      const b = ev.currentTarget;
      if (b.dataset.sure) { selected = null; await call('deleteQso', q.id); } else { b.dataset.sure = 1; b.textContent = 'Really delete from this log?'; }
    } }, 'Delete')));
  const a = el('aside', { 'aria-label': 'QSO details' },
    el('div', { class: 'head' }, el('h2', {}, f.CALL), el('button', { class: 'btn quiet', onclick: () => { selected = null; drawRows(); drawDetails(); } }, 'Close')),
    el('p', { class: 'soft', style: 'margin-bottom:12px' }, q.setup ? `Setup used: ${q.setup}. The radio showed ${q.raw.FREQ || q.raw.BAND} MHz.` : 'Logged as received, with no transverter setup.'),
    noStart && el('div', { class: 'fix' }, el('p', {}, `JTDX did not send a start time for this QSO, so it was logged as 00:00. It ended at ${niceTime(f.TIME_OFF)}.`),
      el('button', { class: 'btn main', onclick: async (ev) => {
        ev.currentTarget.disabled = true;
        // Learn the QRZ record number first, so the wrong entry is replaced and not left behind.
        if (q.sends.qrz && !q.sends.qrz.ref && ['sent', 'dup'].includes(q.sends.qrz.state)) await call('checkQso', q.id);
        form.elements.on.value = niceTime(f.TIME_OFF);
        if (f.QSO_DATE_OFF) form.elements.date.value = niceDate(f.QSO_DATE_OFF);
        form.requestSubmit();
      } }, resendBox ? 'Use the end time and send again' : 'Use the end time')),
    el('div', { style: 'margin-bottom:14px' }, lookBtn(f.CALL)), sendList(q), form);
  if (old) old.replaceWith(a); else $('#view').append(a);
}
function sendList(q) {
  const ids = Object.keys(SHORT).filter((id) => (S.services[id].enabled || q.sends[id]) && !(q.book && id === 'qrz'));
  if (!ids.length) return el('div', { class: 'sends' }, el('p', { class: 'soft', style: 'padding-top:8px' }, 'No other logbooks are switched on.'));
  return el('div', { class: 'sends' }, ids.map((id) => {
    const st = q.sends[id];
    const sv = S.services[id];
    let t = !st ? 'Not sent' : st.msg || MARK[st.state][1];
    if (st && st.state === 'pending') {
      if (sv.paused) t = `Paused: ${sv.paused}`;
      else if (!S.settings.autoSend && !st.manual) t = 'Held. Automatic sending is off';
      else if (st.next > Date.now()) t = `${st.msg || 'Waiting'}. Next try at ${new Date(st.next).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      else t = 'Waiting to send';
    }
    return el('div', { class: 's' }, st ? mark(st) : el('span', {}), el('div', {}, sv.name, el('span', { class: 'soft' }, t)),
      id === 'qrz' && st && ['sent', 'dup'].includes(st.state) ? el('button', { class: 'btn', onclick: async (ev) => { const b = ev.currentTarget; b.disabled = true; b.textContent = 'Checking'; const r = await call('checkQso', q.id); if (r.error) toast(r.error, 'error'); b.disabled = false; b.textContent = 'Check on QRZ'; } }, 'Check on QRZ') : null,
      sv.enabled && (!st || ['pending', 'failed', 'skipped'].includes(st.state)) ? el('button', { class: 'btn', onclick: () => call('resend', q.id, [id]) }, st && st.state === 'failed' ? 'Try again' : 'Send now') : null);
  }));
}

/* ---- transverters ---- */
const EMPTY = { name: '', direct: false, ifFrom: 430, ifTo: 440, dial: '', tx: '', rx: '', band: '', bandRx: '', propMode: '', satName: '', satMode: '', mode: '', comment: '' };
const ownSat = () => ({ ...EMPTY, direct: true, propMode: 'SAT', band: '2m', bandRx: '70cm' });
const ownTransverter = () => ({ ...EMPTY });
function drawSetups() {
  const list = S.settings.profiles;
  if (!draft) { const cur = list.find((p) => p.id === setupId) || list[0]; draft = cur ? { ...cur } : ownSat(); setupId = draft.id || null; }
  const start = (d) => { draft = d; setupId = null; drawSetups(); $('#setupname').focus(); };
  const copy = el('select', { 'aria-label': 'Start from a ready-made setup', onchange: (e) => { const v = e.target.value; const c = v.startsWith('p') ? S.presets[Number(v.slice(1))] : S.catalog.find((x) => x.id === v); start({ ...EMPTY, ...c, id: undefined }); } },
    el('option', { value: '', selected: true, disabled: true }, 'Start from a ready-made one'), el('optgroup', { label: 'Transverters' }, S.presets.map((p, i) => el('option', { value: `p${i}` }, p.name))), groupsOf(S.catalog));
  const about = (p) => (p.id === S.settings.activeProfile ? 'In use' : p.propMode === 'SAT' ? `${p.satName}${p.direct ? '' : ', transverter'}` : 'Transverter');
  $('#view').replaceChildren(el('div', { class: 'cols' },
    el('div', { class: 'list' }, list.map((p) => el('button', { class: 'item', 'aria-current': String(p.id === setupId), onclick: () => { setupId = p.id; draft = { ...p }; drawSetups(); } }, el('b', {}, p.name), el('span', { class: p.id === S.settings.activeProfile ? 'on' : '' }, about(p)))),
      !setupId && el('button', { class: 'item', 'aria-current': 'true' }, el('b', {}, 'New setup'), el('span', {}, 'Not saved yet')),
      el('div', { class: 'add stack' }, el('button', { class: 'btn', style: 'width:100%', onclick: () => start(ownSat()) }, 'Add my own satellite'), el('button', { class: 'btn', style: 'width:100%', onclick: () => start(ownTransverter()) }, 'Add my own transverter'), copy)),
    el('div', { class: 'pane' }, setupForm())));
}
function setupForm() {
  const d = draft;
  const e = errs();
  const prev = el('div', {});
  const lotw = el('p', { class: 'warn hint' });
  const set = (k, v) => { d[k] = v; refresh(); };
  const inp = (k, p = {}) => el('input', { type: 'text', value: d[k] ?? '', oninput: (ev) => set(k, ev.target.value.trim() === '' ? '' : ev.target.value), ...p });
  const bandSel = (k, blank) => el('select', { onchange: (ev) => set(k, ev.target.value) }, options([['', blank], ...BANDS.map((b) => [b, b])], d[k]));
  const txBand = bandSel('band', 'Choose'); const rxBand = bandSel('bandRx', 'Same as transmit');
  const upBand = bandSel('band', 'Choose'); const downBand = bandSel('bandRx', 'Same as transmit');
  const code = inp('satMode', { list: 'satmodes' });
  const way = (v, label) => el('label', { class: 'check' }, el('input', { type: 'radio', name: 'way', checked: !!d.direct === v, onchange: () => set('direct', v) }), el('span', {}, label));
  const sat = el('div', {}, el('div', { class: 'grid2', style: 'margin-top:12px' }, field('Satellite name', inp('satName', { list: 'sats', placeholder: 'RS-44' }), 'As the logbooks spell it. The app corrects small slips such as rs44.'), field('Satellite mode (optional)', code, 'Leave blank to work it out from the bands.')), lotw);
  const direct = el('div', { class: 'grid2 narrow', style: 'margin-top:14px' }, field('Transmit band', upBand), field('Receive band', downBand));
  const conv = el('div', { style: 'margin-top:14px' }, el('p', { class: 'soft' }, 'The setup is applied only while the radio is in this range, so HF QSOs are left alone.'),
    el('div', { class: 'grid2 narrow', style: 'margin:10px 0 18px' }, field('Radio from (MHz)', inp('ifFrom')), field('Radio to (MHz)', inp('ifTo'))),
    el('p', { class: 'soft', style: 'margin-bottom:10px' }, 'Enter one set of matching frequencies you know is right. Every other frequency is worked out from it. Leave transmit or receive blank to log only the band.'),
    el('div', { class: 'pairs' }, field('When the dial shows', inp('dial')), field('I transmit on', inp('tx')), field('I receive on', inp('rx')), el('span', {}), field('Transmit band', txBand), field('Receive band', rxBand)));
  const see = (node, on) => { node.style.display = on ? '' : 'none'; };
  let seq = 0;
  async function refresh() {
    const n = ++seq;
    see(sat, d.propMode === 'SAT'); see(direct, d.direct); see(conv, !d.direct);
    txBand.disabled = String(d.tx ?? '') !== ''; rxBand.disabled = String(d.rx ?? '') !== '';
    const p = await call('preview', d);
    if (n !== seq) return;
    if (!d.direct && txBand.disabled && p.after.BAND) txBand.value = p.after.BAND;
    if (!d.direct && rxBand.disabled) rxBand.value = p.after.BAND_RX || '';
    code.placeholder = p.modeCode || '';
    see(lotw, d.propMode === 'SAT' && p.onLotw === false);
    lotw.textContent = `LoTW does not list ${p.satName || 'this satellite'}, so it may refuse these QSOs. Check the spelling.`;
    const rows = [['Transmit band', 'BAND'], ['Transmit MHz', 'FREQ'], ['Receive band', 'BAND_RX'], ['Receive MHz', 'FREQ_RX'], ['Mode', 'MODE'], ['Propagation', 'PROP_MODE'], ['Satellite', 'SAT_NAME'], ['Satellite mode', 'SAT_MODE']];
    const v = (o, k) => (k === 'MODE' ? shownMode(o) : o[k]) || '–';
    prev.replaceChildren(p.applied ? el('div', { class: 'compare' }, el('span', {}), el('span', { class: 'h' }, 'From the radio'), el('span', { class: 'h' }, 'Sent to logbooks'),
      rows.flatMap(([t, k]) => [el('span', { class: 'soft' }, t), el('span', {}, v(p.before, k)), el('span', { class: v(p.before, k) !== v(p.after, k) ? 'new' : '' }, v(p.after, k))])) : el('p', { class: 'warn' }, d.direct ? 'Choose a transmit band to see an example.' : 'The example dial frequency is outside the radio range above, so this setup would not be applied.'));
  }
  const save = async (use) => {
    const r = await call('saveProfile', d);
    showErrs(e, r.errors);
    if (r.errors.length) return;
    if (use) await call('setActive', r.id);
    setupId = r.id; draft = null;
    S = (await call('init')).state;
    toast(`${setupOf(r.id).name} saved${use ? ' and in use' : ''}.`);
    drawPath(); drawSetups();
  };
  const form = el('form', { onsubmit: (ev) => { ev.preventDefault(); save(false); } },
    el('div', { class: 'narrow' }, field('Name', inp('name', { id: 'setupname' }), 'What you will see in the selector. Leave it blank to use the satellite name.')),
    el('div', { style: 'margin-top:16px' }, check('Satellite contact', d.propMode === 'SAT', (ev) => set('propMode', ev.target.checked ? 'SAT' : '')), sat),
    el('div', { class: 'group' }, el('h3', {}, 'Bands and frequencies'), el('div', { class: 'stack', style: 'margin-top:8px' }, way(true, 'My radio is on these bands directly'), way(false, 'I use a transverter, so the dial shows something else')), direct, conv),
    el('div', { class: 'group' }, el('h3', {}, 'Other details'),
      el('div', { class: 'grid2', style: 'margin-top:10px' }, field('Mode', el('select', { onchange: (ev) => set('mode', ev.target.value) }, options([['', 'As logged by JTDX or WSJT-X'], ...MODES.map((m) => [m, m])], d.mode))), field('Comment', inp('comment'), 'Replaces the comment from JTDX or WSJT-X.'))),
    el('div', { class: 'group' }, el('h3', {}, 'What changes'), prev),
    el('div', { style: 'margin-top:18px' }, e),
    el('div', { class: 'row', style: 'margin-top:14px' }, el('button', { class: 'btn main' }, 'Save setup'),
      d.id !== S.settings.activeProfile && el('button', { class: 'btn', type: 'button', onclick: () => save(true) }, 'Save and use it now'),
      d.id && el('button', { class: 'btn quiet', type: 'button', onclick: async () => { await call('deleteProfile', d.id); draft = null; setupId = null; S = (await call('init')).state; drawPath(); drawSetups(); } }, 'Delete')));
  refresh();
  return form;
}

/* ---- logbooks ---- */
function drawBooks() {
  const st = (s) => (!s.enabled ? ['', 'Off'] : s.paused ? ['bad', 'Paused, check details'] : ['on', s.waiting ? `On, ${s.waiting} waiting` : 'On']);
  $('#view').replaceChildren(el('div', { class: 'cols' },
    el('div', { class: 'list' }, Object.entries(S.services).map(([id, s]) => { const [c, t] = st(s); return el('button', { class: 'item', 'data-svc': id, 'aria-current': String(id === bookId), onclick: () => { bookId = id; drawBooks(); } }, el('b', {}, s.name), el('span', { class: c }, t)); })),
    el('div', { class: 'pane' }, bookForm(bookId))));
}
function bookForm(id) {
  const s = S.services[id];
  const e = errs();
  const result = el('p', { role: 'status' });
  const enabled = el('input', { type: 'checkbox', name: 'enabled', checked: s.enabled });
  const inputs = Object.fromEntries(s.fields.map((f) => [f.key, el('input', { type: f.secret ? 'password' : 'text', autocomplete: 'off', value: f.secret ? '' : s.values[f.key], placeholder: f.secret && s.has[f.key] ? 'Saved. Type to replace it' : f.placeholder || '' })]));
  const save = async () => {
    const r = await call('saveService', id, { enabled: enabled.checked, values: Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value])) });
    showErrs(e, r.errors);
    if (r.errors.length) return false;
    S = (await call('init')).state;
    return true;
  };
  return el('form', { class: 'stack', onsubmit: async (ev) => { ev.preventDefault(); if (await save()) { toast(`${s.name} saved.`); drawBooks(); drawTabs(); } } },
    el('h2', {}, s.name), el('p', { class: 'soft' }, s.help),
    s.paused && el('p', { class: 'bad' }, `Sending is paused: ${s.paused}. Correct the details and save to start again.`),
    el('label', { class: 'check' }, enabled, el('span', {}, 'Send new QSOs here')),
    s.fields.map((f) => el('div', { class: 'narrow' }, field(`${f.label}${f.optional ? ' (optional)' : ''}`, inputs[f.key]))),
    e, result,
    el('div', { class: 'row' }, el('button', { class: 'btn main' }, 'Save logbook'),
      s.canTest && el('button', { class: 'btn', type: 'button', onclick: async () => { if (!(await save())) return; result.className = 'soft'; result.textContent = 'Checking the key'; const r = await call('testService', id); result.className = r.ok ? '' : 'bad'; result.textContent = r.msg; } }, 'Save and check the key'),
      (s.enabled || Object.values(s.has).some(Boolean)) && el('button', { class: 'btn quiet', type: 'button', onclick: async () => { await call('forgetService', id); S = (await call('init')).state; drawBooks(); drawTabs(); } }, 'Remove my details')),
    el('p', { class: 'soft' }, 'Passwords and keys are encrypted with your Windows account and only sent to this logbook.'));
}

/* ---- settings ---- */
function drawSettings() {
  const s = S.settings;
  const e = errs();
  const t = (k, p = {}) => el('input', { type: 'text', name: k, value: s[k] ?? '', ...p });
  const c = (k, label) => check(label, s[k], undefined, { name: k });
  const form = el('form', { onsubmit: async (ev) => {
    ev.preventDefault();
    const d = new FormData(form);
    const p = {};
    for (const k of ['myCall', 'myGrid', 'port', 'port2', 'multicast', 'forward', 'timeOn', 'holdSeconds', 'lookupUser']) p[k] = String(d.get(k) || '').trim();
    p.lookupPass = String(d.get('lookupPass') || '');
    p.holdSeconds = p.holdSeconds || 0;
    for (const k of ['network', 'forwardHoldQsos', 'tray', 'startup', 'lookupAuto', 'lookupTop', 'updateCheck']) p[k] = d.has(k);
    if (d.has('updateRepo')) p.updateRepo = String(d.get('updateRepo')).trim();
    const r = await call('saveSettings', p);
    showErrs(e, r.errors);
    if (r.errors.length) return;
    const bad = r.listen.find((l) => !l.ok);
    if (bad) toast(bad.error, 'error'); else toast('Settings saved.');
    const ham = String(d.get('hamqthKey') || '').trim();
    if (ham) { const x = await call('saveService', 'hamqth', { enabled: S.services.hamqth.enabled, values: { key: ham } }); showErrs(e, x.errors); if (x.errors.length) return; }
    if (ham || (p.lookupUser && (p.lookupPass || p.lookupUser !== s.lookupUser))) { const c = await call('checkLookup'); toast(c.msg, c.ok ? 'info' : 'error'); }
    S = (await call('init')).state;
    if (form.isConnected) drawSettings();
  } },
  el('h2', {}, 'Settings'),
  el('div', { class: 'group' }, el('h3', {}, 'Station'), el('p', { class: 'soft' }, 'Only used when JTDX or WSJT-X does not send them.'), el('div', { class: 'grid2 narrow' }, field('My callsign', t('myCall')), field('My locator', t('myGrid')))),
  el('div', { class: 'group' }, el('h3', {}, 'Connection to JTDX and WSJT-X'), el('p', { class: 'soft' }, 'Use the same port as in their Reporting settings. 2237 is the usual one.'),
    el('div', { class: 'grid2' }, field('Port', t('port')), field('Second port (optional)', t('port2', { placeholder: '2333' }), 'For the JTDX secondary UDP server. Repeats are ignored.'), field('Multicast address (optional)', t('multicast', { placeholder: '224.0.0.1' }), 'Lets several programs share one port.')),
    el('div', { style: 'margin-top:12px' }, c('network', 'Accept QSOs from other computers on my network'))),
  el('div', { class: 'group' }, el('h3', {}, 'Pass messages on to other programs'), el('p', { class: 'soft' }, 'Keep GridTracker or another program running too: give it a different port and enter that here, one per line.'),
    el('div', { class: 'narrow' }, field('Addresses', el('textarea', { name: 'forward', value: s.forward, placeholder: '127.0.0.1:2238' }))),
    el('div', { style: 'margin-top:12px' }, c('forwardHoldQsos', 'Hold back logged QSOs, so the other program does not upload them with the wrong band'))),
  el('div', { class: 'group' }, el('h3', {}, 'Logging'), el('div', { class: 'grid2', style: 'margin-top:10px' },
    field('QSO time sent', el('select', { name: 'timeOn' }, options([['start', 'When the QSO started'], ['end', 'When the QSO ended'], ['clock', 'Windows clock when the QSO is logged']], s.timeOn)), 'The Windows clock time is converted to UTC, which logbooks expect.'), field('Wait before sending (seconds)', t('holdSeconds'), 'Gives you time to correct a QSO first.')),
    el('p', { class: 'hint', style: 'margin-top:12px' }, `Every QSO you log is also saved to ${S.adiFile}`), S.txtFile && el('p', { class: 'hint' }, `A plain text list of all QSOs, including those from QRZ, is kept in ${S.txtFile}`)),
  el('div', { class: 'group stack' }, el('h3', {}, 'Copy of your QRZ logbook'), el('p', { class: 'soft' }, 'Download from QRZ only fetches what has changed since last time. If your log here ever looks wrong, fetch all of it again.'), el('button', { class: 'btn', type: 'button', onclick: async (ev) => { const b = ev.target; b.disabled = true; b.textContent = 'Downloading'; await getBook(true); b.disabled = false; b.textContent = 'Download everything again'; } }, 'Download everything again')),
  el('div', { class: 'group' }, el('h3', {}, 'Callsign lookup'), el('p', { class: 'soft' }, 'Names and addresses can come from QRZ.com, HamQTH or both. QRZ is asked first. Your QRZ logbook key is separate and carries on working either way.'),
    el('div', { class: 'grid2 narrow' }, field('QRZ username', t('lookupUser', { autocomplete: 'off' }), 'Your callsign, not your email address.'), field('QRZ password', el('input', { type: 'password', name: 'lookupPass', autocomplete: 'off', placeholder: s.lookupHasPass ? 'Saved. Type to replace it' : '' }), 'Not a 2FA code. QRZ gives programs nowhere to enter one.')),
    el('p', { class: 'hint', style: 'margin-top:12px' }, 'QRZ needs an XML subscription for full details. If it will not accept the right password, try changing it on QRZ to a long one with only letters and numbers. If it still refuses with 2FA on, use HamQTH below, which is free and needs no password here.'),
    el('div', { class: 'narrow', style: 'margin-top:12px' }, field('HamQTH API key', el('input', { type: 'password', name: 'hamqthKey', autocomplete: 'off', placeholder: S.services.hamqth.has.key ? 'Saved. Type to replace it' : 'hqk_' }), 'Made in your HamQTH account. Used here for lookups only, unless you switch on HamQTH in Logbooks.')),
    el('div', { class: 'row', style: 'margin-top:14px' }, el('button', { class: 'btn', type: 'button', id: 'trylook', onclick: async (ev) => {
      const b = ev.currentTarget; const f = form.elements; const box = $('#tried', form);
      const typed = f.lookupPass.value || f.hamqthKey.value || f.lookupUser.value.trim() !== (s.lookupUser || '');
      b.disabled = true; b.textContent = 'Testing'; box.replaceChildren();
      let r;
      try { r = await call('tryLookup', { user: f.lookupUser.value, pass: f.lookupPass.value, ham: f.hamqthKey.value }); } catch { r = [{ ok: false, msg: 'The test could not be run. Try again.' }]; }
      b.disabled = false; b.textContent = 'Test login';
      box.replaceChildren(...r.map((x) => el('p', { class: x.ok ? 'conf' : 'bad' }, `${x.ok ? '✓' : '✕'} ${x.msg}`)), ...(typed && r.some((x) => x.ok) ? [el('p', {}, 'Press Save settings to keep it.')] : []));
    } }, 'Test login'), el('span', { class: 'soft' }, 'Tries what is in the boxes above. Nothing is saved.')),
    el('div', { id: 'tried', role: 'status', style: 'margin-top:8px' }),
    el('div', { class: 'stack', style: 'margin-top:12px' }, c('lookupAuto', 'Open the lookup by itself when I pick a station in JTDX or WSJT-X'), c('lookupTop', 'Keep the lookup on top of other windows'))),
  el('div', { class: 'group stack' }, el('h3', {}, 'Updates'), c('updateCheck', 'Check GitHub for a new version'),
    U && U.baked ? el('p', { class: 'soft' }, `Updates come from github.com/${U.repo}.`) : el('div', { class: 'narrow' }, field('GitHub repository', t('updateRepo', { placeholder: 'gi8rpm/QSO-Relay' }), 'Where new versions are published. It must be a public repository.')),
    el('button', { class: 'btn', type: 'button', onclick: async (ev) => {
      const box = form.elements.updateRepo;
      if (box && box.value.trim() !== S.settings.updateRepo) { const x = await call('saveSettings', { updateRepo: box.value.trim() }); showErrs(e, x.errors); if (x.errors.length) return; }
      ev.target.disabled = true;
      const u = await call('updateCheck');
      ev.target.disabled = false;
      if (!u.supported) toast('Updating only works in the installed Windows version.');
      else if (u.state === 'available') { updateLater = ''; gotUpdates(u); }
    } }, 'Check now')),
  el('div', { class: 'group stack' }, el('h3', {}, 'Windows'), c('tray', 'Keep running in the notification area when I close the window'), c('startup', 'Start when I sign in to Windows')),
  el('div', { style: 'margin-top:18px' }, e), el('div', { class: 'row', style: 'margin-top:14px' }, el('button', { class: 'btn main' }, 'Save settings'), el('span', { class: 'soft' }, `QSO Relay ${S.version}, made by GI8RPM`)));
  $('#view').replaceChildren(el('div', { class: 'pane', style: 'flex:1' }, form));
}

/* ---- map ---- */
const view = { x: 0, y: 25, z: 1.4 };
const MAPCOL = { ok: '#6fdc95', worked: '#ffb83d', heard: '#f3efe0' };
let book = { at: 0, qsos: [] }; // the downloaded QRZ logbook
let progress = null; // QSOs so far while downloading
let show = 'all';
let gridSel = null;
let entitySel = 0; // DXCC entity picked out on the map
let dxOpen = false; // the DXCC list on the map
let dxNeeded = false;
let mapSum = null;
let cells = null; // grid -> {ok, list}; rebuilt when the QSOs or the filter change
const gridBox = (g) => { const u = g.toUpperCase(); return [(u.charCodeAt(0) - 65) * 20 - 180 + Number(u[2]) * 2, (u.charCodeAt(1) - 65) * 10 - 90 + Number(u[3])]; };
const isGrid = (g) => /^[A-R]{2}\d{2}/i.test(g || '');
// Every QSO in the short form the map and the stats use.
function toRow(q) {
  const f = q.fields; const b = copyOf(q); const p = placeOf(q);
  return { call: f.CALL, date: f.QSO_DATE, time: f.TIME_ON || '', band: f.BAND, mode: shownMode(f), sat: f.SAT_NAME ? f.SAT_NAME.toUpperCase() : '', ok: !!(b && b.ok), by: b && b.by, dxcc: p.code, cq: p.cq, grids: !q.book && isGrid(f.GRIDSQUARE) ? [f.GRIDSQUARE.slice(0, 4).toUpperCase()] : b ? b.grids : [] };
}
function mapQsos() { const m = allQsos(); if (!m.rows) m.rows = m.list.map(toRow); return m.rows; }
const matches = (q) => show === 'all' || (show === 'sat' ? !!q.sat : show.startsWith('s:') ? q.sat === show.slice(2) : show === 'nosat' ? !q.sat : q.band === show.slice(2));
function buildCells() {
  cells = new Map();
  const rows = mapQsos().filter(matches);
  mapSum = summarise(rows);
  for (const q of rows) {
    for (const g of q.grids) { let c = cells.get(g); if (!c) cells.set(g, c = { ok: false, list: [], dx: new Set() }); c.list.push(q); c.dx.add(q.dxcc); if (q.ok) c.ok = true; }
  }
}
function drawMap() {
  const cv = el('canvas', { 'aria-label': 'Map of worked and heard grid squares', role: 'img' });
  const key = (style, t) => el('span', {}, el('i', { style }), t);
  $('#view').replaceChildren(el('div', { class: 'logwrap' }, el('div', { class: 'logbar', id: 'mapbar' }), el('div', { class: 'mapwrap' }, cv,
    el('div', { class: 'key' }, key(`background:${MAPCOL.ok}`, 'Confirmed'), key(`background:${MAPCOL.worked}`, 'Worked'), key(`border:2px solid ${MAPCOL.heard}`, 'Heard now'), key('background:#f3efe0;border-radius:50%', 'You')),
    el('div', { id: 'gridinfo' }), el('div', { id: 'dxlist' }))));
  drawMapBar(); drawDxList(); drawGridInfo();
  let drag = null;
  cv.onpointerdown = (e) => { drag = [e.clientX, e.clientY, view.x, view.y, false]; cv.setPointerCapture(e.pointerId); };
  cv.onpointermove = (e) => { if (!drag) return; const k = scale(cv); if (Math.hypot(e.clientX - drag[0], e.clientY - drag[1]) > 4) drag[4] = true; view.x = drag[2] - (e.clientX - drag[0]) / k; view.y = drag[3] + (e.clientY - drag[1]) / k; paintMap(); };
  cv.onpointerup = (e) => { if (drag && !drag[4]) pickGrid(cv, e); drag = null; };
  cv.onwheel = (e) => {
    e.preventDefault();
    const r = cv.getBoundingClientRect();
    const dx = e.clientX - r.left - r.width / 2; const dy = e.clientY - r.top - r.height / 2;
    const k0 = scale(cv);
    view.z = Math.min(24, Math.max(1, view.z * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
    const k1 = scale(cv);
    view.x += dx / k0 - dx / k1; view.y -= dy / k0 - dy / k1;
    paintMap();
  };
  new ResizeObserver(() => paintMap()).observe(cv);
}
function drawMapBar() {
  const bar = $('#mapbar');
  if (!bar) return;
  cells = null;
  const all = mapQsos();
  const bands = BANDS.filter((b) => all.some((q) => q.band === b));
  const sats = [...new Set(all.map((q) => q.sat).filter(Boolean))].sort();
  if (show.startsWith('b:') && !bands.includes(show.slice(2))) show = 'all';
  if (show.startsWith('s:') && !sats.includes(show.slice(2))) show = 'all';
  buildCells();
  const ok = [...cells.values()].filter((c) => c.ok).length;
  const pick = el('select', { 'aria-label': 'QSOs shown on the map', style: 'width:210px', onchange: (e) => { show = e.target.value; drawMapBar(); drawGridInfo(); drawDxList(); paintMap(); } },
    options([['all', 'All QSOs'], ...(sats.length ? [['sat', 'All satellites'], ['nosat', 'No satellites']] : [])], show),
    sats.length ? el('optgroup', { label: 'Satellite' }, options(sats.map((s) => [`s:${s}`, s]), show)) : null,
    bands.length ? el('optgroup', { label: 'Band' }, options(bands.map((b) => [`b:${b}`, b]), show)) : null);
  const n = (v) => v.toLocaleString('en-GB');
  const when = book.at ? `${n(book.qsos.length)} QSOs, up to date at ${new Date(book.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : 'Your QRZ logbook has not been downloaded yet';
  bar.replaceChildren(pick, el('button', { class: 'btn', 'aria-expanded': String(dxOpen), onclick: () => { dxOpen = !dxOpen; if (!dxOpen) entitySel = 0; gridSel = null; drawMapBar(); drawGridInfo(); drawDxList(); paintMap(); } }, `${n(mapSum.dxcc.size)} DXCC worked, ${n(countOk(mapSum.dxcc))} confirmed`),
    el('span', {}, `${n(cells.size)} ${cells.size === 1 ? 'grid' : 'grids'}, ${n(ok)} confirmed`), el('span', { class: 'grow' }),
    el('span', { class: 'soft', id: 'bookmsg', role: 'status' }, progress === null ? when : bookBusy(progress)),
    progress === null ? el('button', { class: 'btn main', onclick: () => getBook() }, 'Download from QRZ') : el('button', { class: 'btn', onclick: () => call('stopBook') }, 'Stop'));
}
const bookBusy = (n) => (n ? `Downloading, ${n.toLocaleString('en-GB')} QSOs so far` : book.at ? 'Checking QRZ for changes' : 'Downloading');
async function getBook(everything) {
  everything = everything === true;
  progress = 0; drawMapBar(); drawGet();
  const r = await call('downloadBook', { everything });
  progress = null; drawGet();
  if (r.error) { toast(r.error, r.needKey ? 'info' : 'error'); if (r.needKey) { bookId = 'qrz'; go('books'); return; } } else {
    book = await call('book'); merged = null;
    const part = (k, t) => (r[k] ? `${r[k].toLocaleString('en-GB')} ${t}` : '');
    if (r.added !== undefined) toast([r.added || r.changed || r.removed ? `Updated from QRZ: ${[part('added', 'new'), part('changed', 'changed'), part('removed', 'removed')].filter(Boolean).join(', ')}.` : 'Nothing has changed on QRZ since last time.', `${count(r.count)} in all.`].join(' '));
    else {
    const lost = book.qsos.filter((q) => !q.grids.length).length;
    toast(`${r.count.toLocaleString('en-GB')} QSOs downloaded from QRZ.${lost ? ` ${lost.toLocaleString('en-GB')} have no locator, so they are not on the map.` : ''}`);
    }
  }
  if (tab === 'stats') drawStats();
  drawFilters(); drawPanel(); drawRows(); drawMapBar(); drawGridInfo(); drawDxList(); paintMap();
}
function pickGrid(cv, e) {
  const r = cv.getBoundingClientRect(); const k = scale(cv);
  const lon = view.x + (e.clientX - r.left - r.width / 2) / k; const lat = view.y - (e.clientY - r.top - r.height / 2) / k;
  if (Math.abs(lon) >= 180 || Math.abs(lat) >= 90) return;
  let best = null; let far = 9; // small squares are easier to hit with a little tolerance, in pixels
  for (const g of cells.keys()) { const [x, y] = gridBox(g); const d = Math.hypot(Math.max(x - lon, 0, lon - x - 2) * k, Math.max(y - lat, 0, lat - y - 1) * k); if (d < far) { far = d; best = g; } }
  gridSel = best;
  if (best && dxOpen) { dxOpen = false; entitySel = 0; drawMapBar(); drawDxList(); }
  drawGridInfo(); paintMap();
}
function drawDxList() {
  const host = $('#dxlist');
  if (!host) return;
  host.hidden = !dxOpen;
  if (!dxOpen) { host.replaceChildren(); return; }
  const got = [...mapSum.dxcc.values()];
  const rows = (dxNeeded ? [...ENTITY.values()].filter((e) => !mapSum.dxcc.has(e.code)) : got).sort((a, b) => a.name.localeCompare(b.name));
  const top = $('.scrolls', host) ? $('.scrolls', host).scrollTop : 0;
  const tab_ = (v, t) => el('button', { class: 'btn', 'aria-pressed': String(dxNeeded === v), onclick: () => { dxNeeded = v; entitySel = 0; drawDxList(); paintMap(); } }, t);
  host.replaceChildren(el('div', { class: 'row', style: 'justify-content:space-between' }, el('h3', {}, 'DXCC entities'), el('button', { class: 'btn quiet', onclick: () => { dxOpen = false; entitySel = 0; drawMapBar(); drawDxList(); paintMap(); } }, 'Close')),
    el('div', { class: 'row', style: 'margin:6px 0 10px' }, tab_(false, `Worked (${got.length})`), tab_(true, `Not worked (${ENTITY.size - got.length})`)),
    el('div', { class: 'scrolls' }, rows.map((e) => el('button', { class: 'ent', 'aria-current': String(e.code === entitySel), onclick: () => showEntity(e) }, el('span', {}, e.name), el('span', { class: 'soft' }, dxNeeded ? e.prefix.split('/')[0] : e.n.toLocaleString('en-GB')), el('span', { class: 'conf', title: e.ok ? 'Confirmed' : '' }, e.ok ? '✓' : ''))),
      ...(rows.length ? [] : [el('p', { class: 'soft' }, dxNeeded ? 'You have worked them all.' : 'None worked with this filter yet.')])));
  $('.scrolls', host).scrollTop = top;
}
function showEntity(e) {
  entitySel = entitySel === e.code ? 0 : e.code;
  if (entitySel) { view.x = e.lon; view.y = e.lat; view.z = Math.max(view.z, 3.5); }
  drawDxList(); paintMap();
}
function drawGridInfo() {
  const host = $('#gridinfo');
  if (!host) return;
  const c = gridSel && cells && cells.get(gridSel);
  host.hidden = !c;
  if (!c) { gridSel = null; host.replaceChildren(); return; }
  const list = [...c.list].sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  host.replaceChildren(el('div', { class: 'row', style: 'justify-content:space-between' }, el('h3', {}, gridSel), el('button', { class: 'btn quiet', onclick: () => { gridSel = null; drawGridInfo(); paintMap(); } }, 'Close')),
    el('table', {}, el('tbody', {}, list.slice(0, 50).map((q) => el('tr', {}, el('td', { class: 'call' }, q.call), el('td', {}, q.date.length === 8 ? niceDate(q.date) : ''), el('td', {}, q.sat || q.band), el('td', {}, q.mode), el('td', { class: 'ok', title: q.ok ? 'Confirmed' : '' }, q.ok ? '✓' : ''))))),
    ...(list.length > 50 ? [el('p', { class: 'soft' }, `And ${list.length - 50} more.`)] : []));
}
const scale = (cv) => Math.max(cv.clientWidth / 360, cv.clientHeight / 180) * view.z;
function paintMap() {
  const cv = $('#view canvas');
  if (!cv || !cv.clientWidth) return;
  if (!cells) buildCells();
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth; const hgt = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(hgt * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(hgt * dpr); }
  const c = cv.getContext('2d');
  const k = scale(cv);
  const halfX = w / 2 / k; const halfY = hgt / 2 / k;
  view.x = Math.max(-180 + halfX, Math.min(180 - halfX, view.x));
  view.y = Math.max(-90 + halfY, Math.min(90 - halfY, view.y));
  const X = (lon) => (lon - view.x) * k + w / 2; const Y = (lat) => (view.y - lat) * k + hgt / 2;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.fillStyle = '#12313a'; c.fillRect(0, 0, w, hgt);
  c.fillStyle = '#2a5f6e';
  for (const ring of window.LAND) { c.beginPath(); ring.forEach(([x, y], i) => (i ? c.lineTo(X(x), Y(y)) : c.moveTo(X(x), Y(y)))); c.closePath(); c.fill(); }
  c.lineWidth = 1;
  if (k >= 14) { // close enough to show every square
    c.strokeStyle = '#ffffff10'; c.beginPath();
    for (let x = -180; x <= 180; x += 2) { c.moveTo(X(x), 0); c.lineTo(X(x), hgt); }
    for (let y = -90; y <= 90; y++) { c.moveTo(0, Y(y)); c.lineTo(w, Y(y)); }
    c.stroke();
  }
  const box = (x, y) => [X(x), Y(y + 1), Math.max(3, 2 * k), Math.max(3, k)];
  for (const [g, s] of cells) { const [x, y] = gridBox(g); c.fillStyle = s.ok ? MAPCOL.ok : MAPCOL.worked; c.globalAlpha = entitySel && !s.dx.has(entitySel) ? 0.2 : 0.88; c.fillRect(...box(x, y)); c.globalAlpha = 1; if (k >= 6) { c.strokeStyle = '#12313a'; c.strokeRect(...box(x, y)); } }
  c.strokeStyle = '#ffffff2a'; c.beginPath();
  for (let x = -180; x <= 180; x += 20) { c.moveTo(X(x), 0); c.lineTo(X(x), hgt); }
  for (let y = -90; y <= 90; y += 10) { c.moveTo(0, Y(y)); c.lineTo(w, Y(y)); }
  c.stroke();
  c.textAlign = 'center';
  if (k < 14) { c.fillStyle = '#f3efe0bb'; c.font = '500 13px "Barlow Semi Condensed", sans-serif'; c.strokeStyle = '#12313a99'; c.lineWidth = 3; for (let i = 0; i < 18; i++) for (let j = 0; j < 18; j++) { const t = String.fromCharCode(65 + i, 65 + j); c.strokeText(t, X(i * 20 - 170), Y(j * 10 - 85) + 4); c.fillText(t, X(i * 20 - 170), Y(j * 10 - 85) + 4); } } else {
    c.fillStyle = '#10272e'; c.font = '600 12px "Barlow Semi Condensed", sans-serif';
    for (const g of cells.keys()) { const [x, y] = gridBox(g); c.fillText(g, X(x + 1), Y(y + 0.5) + 4); }
  }
  const now = Date.now();
  for (const h of S.heard) { if (now - h.at > 900000) continue; const [x, y] = gridBox(h.grid); c.strokeStyle = MAPCOL.heard; c.lineWidth = 2; c.strokeRect(...box(x, y)); if (k >= 14) { c.fillStyle = MAPCOL.heard; c.font = '500 12px "Barlow Semi Condensed", sans-serif'; c.strokeStyle = '#12313a'; c.lineWidth = 4; c.strokeText(h.call, X(x + 1), Y(y) + 13); c.fillText(h.call, X(x + 1), Y(y) + 13); } }
  if (gridSel && cells.has(gridSel)) { const [x, y] = gridBox(gridSel); const [a, b, m, n] = box(x, y); c.strokeStyle = '#fff'; c.lineWidth = 3; c.strokeRect(a - 2, b - 2, m + 4, n + 4); }
  if (entitySel) { // name the entity where it is, which also helps for ones not worked yet
    const e = ENTITY.get(entitySel);
    c.font = '600 16px "Barlow Semi Condensed", sans-serif'; c.lineWidth = 4; c.strokeStyle = '#12313a'; c.fillStyle = '#fff';
    c.beginPath(); c.arc(X(e.lon), Y(e.lat), 5, 0, 7); c.stroke(); c.fill();
    c.strokeText(e.name, X(e.lon), Y(e.lat) - 12); c.fillText(e.name, X(e.lon), Y(e.lat) - 12);
  }
  const me = S.radio && isGrid(S.radio.deGrid) ? S.radio.deGrid : S.settings.myGrid;
  if (isGrid(me)) { const [x, y] = gridBox(me); c.fillStyle = '#f3efe0'; c.beginPath(); c.arc(X(x + 1), Y(y + 0.5), 5, 0, 7); c.fill(); c.strokeStyle = '#12313a'; c.lineWidth = 2; c.stroke(); }
}

/* ---- updates ---- */
let rowsQueued = false;
function queueRows() { if (rowsQueued) return; rowsQueued = true; requestAnimationFrame(() => { rowsQueued = false; if (tab === 'log') { drawFilters(); drawRows(); drawDetails(false); } if (tab === 'map') { drawMapBar(); drawGridInfo(); drawDxList(); paintMap(); } if (tab === 'stats') drawStats(); }); }
window.relay.on((kind, data) => {
  if (!S) return;
  if (kind.startsWith('psk-')) { Psk.event(kind, data); return; }
  if (kind === 'state') {
    const before = JSON.stringify(Object.values(S.services).map((s) => [s.enabled, s.paused, s.waiting]));
    const active = S.settings.activeProfile;
    S = data;
    drawPath();
    if (before !== JSON.stringify(Object.values(S.services).map((s) => [s.enabled, s.paused, s.waiting]))) {
      drawTabs();
      if (tab === 'books') document.querySelectorAll('[data-svc]').forEach((b) => { const s = S.services[b.dataset.svc]; const sp = $('span', b); sp.className = !s.enabled ? '' : s.paused ? 'bad' : 'on'; sp.textContent = !s.enabled ? 'Off' : s.paused ? 'Paused, check details' : s.waiting ? `On, ${s.waiting} waiting` : 'On'; });
      queueRows();
    }
    drawUploads();
    if (tab === 'map') paintMap();
    if (tab === 'setups' && active !== S.settings.activeProfile && draft && draft.id) { const cur = S.settings.profiles.find((p) => p.id === draft.id); if (JSON.stringify(cur) === JSON.stringify(draft)) drawSetups(); }
  } else if (kind === 'qso') { log.set(data.id, data); merged = null; queueRows(); if (S.qso && S.qso.id === data.id) drawQso(); }
  else if (kind === 'removed') { log.delete(data); merged = null; if (selected === data) selected = null; queueRows(); }
  else if (kind === 'book-progress') { progress = data; const m = $('#bookmsg'); if (m) m.textContent = bookBusy(data); drawGet(); }
  else if (kind === 'booksends') { for (const [id, x] of data) { bookSends.set(id, x); const row = merged && merged.byId.get(id); if (row) row.sends = x; } queueRows(); }
  else if (kind === 'book') { book = data; merged = null; queueRows(); }
  else if (kind === 'updates') gotUpdates(data);
  else if (kind === 'notice') toast(data.text, data.kind);
});
(async () => {
  document.body.append(datalist('modes', MODES.map((m) => [m])), datalist('satmodes', SATMODES));
  const { state, log: qsos } = await call('init');
  S = state;
  document.body.append(datalist('sats', S.satNames.map((m) => [m])));
  for (const q of qsos) log.set(q.id, q);
  book = await call('book');
  for (const [id, x] of await call('bookSends')) bookSends.set(id, x);
  if (book.running) progress = 0;
  Psk.setPopped(await call('pskPopped'));
  U = await call('updates'); drawUpdate();
  drawPath(); if (S.qso) drawQso(); tickClock(); drawTabs(); drawView();
  Promise.all([500, 600].map((w) => document.fonts.load(`${w} 13px "Barlow Semi Condensed"`))).then(paintMap);
  setInterval(async () => { S = (await call('init')).state; drawPath(); }, 20000); // notices when the radio program goes quiet
})();
