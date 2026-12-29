'use strict';
let shown = ''; // callsign on screen
let last = null; // its lookup result
let seq = 0;
const km = (n) => `${n.toLocaleString('en-GB')} km (${Math.round(n * 0.621371).toLocaleString('en-GB')} miles)`;
const tag = (ok) => (ok ? el('span', { class: 'conf' }, '✓ Confirmed') : el('span', { class: 'soft' }, 'Not yet'));

function workedPart(w) {
  const times = w.n === 1 ? 'once' : `${w.n} times`;
  const parts = [];
  if (w.now) {
    const t = { new: w.n ? `New on ${w.now.key}` : `Never worked. New on ${w.now.key}`, worked: `Already worked on ${w.now.key}, not confirmed`, confirmed: `Already confirmed on ${w.now.key}` }[w.now.state];
    parts.push(el('p', { class: `now ${w.now.state}` }, t));
  }
  if (w.n || !w.now) parts.push(el('h3', {}, w.n ? `Worked ${times}` : 'Not worked before'));
  if (w.n) {
    parts.push(el('table', {}, el('thead', {}, el('tr', {}, ['Band', 'QSOs', 'Modes', 'Last', 'Confirmed'].map((t) => el('th', {}, t)))),
      el('tbody', {}, w.slots.map((s) => el('tr', { class: w.now && w.now.key === s.key ? 'here' : '' }, el('td', {}, s.key), el('td', {}, String(s.n)), el('td', {}, s.modes.join(', ')), el('td', {}, niceDate(s.last)), el('td', {}, tag(s.ok)))))));
    if (w.n > 1) parts.push(el('h3', {}, 'Latest QSOs'), el('table', {}, el('tbody', {}, w.recent.map((r) => el('tr', {}, el('td', {}, niceDate(r.date)), el('td', {}, niceTime(r.time.slice(0, 4))), el('td', {}, r.where), el('td', {}, r.mode), el('td', {}, r.ok ? el('span', { class: 'conf', title: 'Confirmed' }, '✓') : ''))))));
  }
  if (w.country) parts.push(el('p', { class: 'hint', style: 'margin-top:10px' }, !w.country.n ? `New DXCC: you have not worked ${w.country.name} before.` : `${w.country.name}: ${w.country.n.toLocaleString('en-GB')} ${w.country.n === 1 ? 'QSO' : 'QSOs'}, ${w.country.ok ? 'confirmed' : 'not confirmed yet'}.`));
  if (!w.haveBook) parts.push(el('p', { class: 'hint' }, 'Only QSOs logged by this program are counted. Press Download from QRZ on the Log tab to include the rest.'));
  return el('section', { id: 'worked' }, parts);
}
function draw(r) {
  const i = r.info || {};
  const yes = (v) => (v === true ? 'Yes' : v === false ? 'No' : '');
  const rows = [['Address', [i.street, i.town, i.state, i.zip].filter(Boolean).join(', ')], ['Country', i.country], ['Locator', i.grid || r.dxGrid], ['Distance', r.path && km(r.path.km)], ['Beam heading', r.path && `${r.path.deg}°`],
    ['Zones', [i.cq && `CQ ${i.cq}`, i.itu && `ITU ${i.itu}`].filter(Boolean).join(', ')], ['IOTA', i.iota], ['LoTW', yes(i.lotw)], ['eQSL', yes(i.eqsl)], ['Paper card', yes(i.card)], ['QSL manager', i.manager], ['Email', i.email]].filter((x) => x[1]);
  const brief = [[i.town, i.country].filter(Boolean).join(', '), [i.grid || r.dxGrid, r.path && `${r.path.km.toLocaleString('en-GB')} km at ${r.path.deg}°`].filter(Boolean).join(', ')].filter(Boolean).join('. ');
  const note = r.setup ? 'Names and addresses need your QRZ login. Add it in the main window under Settings, Callsign lookup.' : r.none ? 'No callbook entry was found for this callsign.' : r.error ? `${r.error}${/[.!?]$/.test(r.error) ? '' : '.'}` : i.limited ? 'QRZ gives only basic details without a subscription.' : '';
  $('#out').replaceChildren(el('div', { class: 'who' }, el('div', {}, el('div', { class: 'cs' }, r.call), i.name ? el('div', { class: 'nm' }, i.name) : '', brief ? el('div', { class: 'soft' }, brief) : ''), el('div', { id: 'photo' })),
    ...(note ? [el('p', { class: r.error ? 'bad' : 'soft', style: 'margin-top:10px' }, note)] : []),
    ...(r.worked ? [workedPart(r.worked)] : []),
    ...(rows.length ? [el('h3', {}, 'Station'), el('dl', { style: 'margin-top:0' }, rows.flatMap(([t, v]) => [el('dt', {}, t), el('dd', {}, v)]))] : []),
    el('div', { class: 'row', style: 'margin-top:18px' }, el('button', { class: 'btn', onclick: () => call('openOnQrz', r.call) }, 'Open on QRZ.com'), i.source ? el('span', { class: 'soft' }, `Details from ${i.source}`) : ''));
}
async function look(c) {
  const mine = ++seq;
  shown = String(c || '').trim().toUpperCase();
  if (!shown) return;
  if ($('#q') !== document.activeElement) $('#q').value = shown;
  document.title = `${shown} - Callsign lookup`;
  $('#out').replaceChildren(el('div', { class: 'cs' }, shown), el('p', { class: 'soft' }, 'Looking up'));
  const r = await call('lookup', shown);
  if (mine !== seq) return; // moved on to another station
  last = r;
  draw(r);
  $('#out').scrollTop = 0;
  if (r.info && r.info.image) { const src = await call('photo', shown); if (src && mine === seq) $('#photo').append(el('img', { src, alt: `Photo from ${r.call}'s ${r.info.source} page` })); }
}
// A new QSO, a fresh download or a band change alters what counts as worked.
let again = null;
function refreshWorked() {
  clearTimeout(again);
  again = setTimeout(async () => {
    if (!last || !last.worked || last.call !== shown) return;
    const mine = seq;
    const w = await call('worked', shown, last.info && last.info.dxcc);
    if (mine !== seq || !$('#worked')) return;
    last.worked = w;
    $('#worked').replaceWith(workedPart(w));
  }, 250);
}
let where = '';
window.relay.on((kind, data) => {
  if (kind === 'lookup') look(data);
  else if (['qso', 'removed', 'book'].includes(kind)) refreshWorked();
  else if (kind === 'state') {
    const w = JSON.stringify([data.settings.activeProfile, data.radio && data.radio.dialMHz]);
    if (w !== where) { where = w; refreshWorked(); }
    $('#auto').checked = data.settings.lookupAuto; $('#top').checked = data.settings.lookupTop;
  }
});
$('#ask').addEventListener('submit', (e) => { e.preventDefault(); $('#q').blur(); look($('#q').value); });
$('#q').addEventListener('focus', () => $('#q').select());
(async () => {
  const s = await call('lookupStart');
  const box = (id, key, label, on) => el('label', { class: 'check' }, el('input', { type: 'checkbox', id, checked: on, onchange: (e) => call('saveSettings', { [key]: e.target.checked }) }), el('span', {}, label));
  $('#foot').append(box('auto', 'lookupAuto', 'Open by itself when I pick a station', s.auto), box('top', 'lookupTop', 'Keep on top', s.top));
  if (s.call) look(s.call); else { $('#out').append(el('p', { class: 'soft' }, 'Pick a station in JTDX or WSJT-X, or type a callsign above.')); $('#q').focus(); }
})();
