'use strict';
// The Stats tab. Everything is worked out from the QSOs already in the log, so filters apply to all of it.
let statFilter = ''; // same choices as the Log tab
let measure = 'n'; // what the bars count
let dxShow = 'worked';
let dxFind = '';
const num = (v) => v.toLocaleString('en-GB');
const MEASURES = [['n', 'QSOs'], ['dxcc', 'DXCC'], ['grids', 'Grid squares']];
const valueOf = (t) => (measure === 'n' ? [t.n, t.ok] : [t[measure].size, countOk(t[measure])]);

function figure(label, worked, of, okText, extra) {
  return el('div', { class: 'fig' }, el('span', { class: 'soft' }, label), el('div', { class: 'v' }, num(worked), of ? el('small', {}, ` of ${of}`) : ''), el('span', {}, okText), extra ? el('span', { class: 'soft' }, extra) : '');
}
function bars(title, groups, onpick) {
  const data = groups.map(([name, t]) => [name, ...valueOf(t)]).filter((d) => d[1]);
  const max = Math.max(1, ...data.map((d) => d[1]));
  const what = MEASURES.find((m) => m[0] === measure)[1];
  return el('section', { class: 'chart' }, el('h3', {}, title), ...(data.length ? data.map(([name, n, ok]) => {
    const tip = `${name}: ${num(n)} ${n === 1 && measure === 'n' ? 'QSO' : what} worked, ${num(ok)} confirmed, ${num(n - ok)} not confirmed`;
    return el('button', { class: 'bar', title: `${tip}. Click to show them in the log.`, 'aria-label': tip, onclick: () => onpick(name) }, el('span', { class: 'nm' }, name),
      el('span', { class: 'track' }, ok ? el('i', { class: `ok${ok === n ? ' end' : ''}`, style: `width:${(ok / max) * 100}%` }) : '', n > ok ? el('i', { class: 'open end', style: `width:${((n - ok) / max) * 100}%` }) : '', el('span', { class: 'n' }, num(n))));
  }) : [el('p', { class: 'soft' }, 'Nothing here yet.')]));
}
function toLog(more) {
  const base = rulesFor(statFilter) || {};
  rules = { ...base, ...more }; filterId = 'custom'; search = ''; limit = 300; panelOpen = true;
  go('log');
}
function drawStats() {
  const old = $('#stats');
  const keep = old ? old.scrollTop : 0;
  const typing = document.activeElement && document.activeElement.id === 'dxfind';
  if (old && document.activeElement && document.activeElement.tagName === 'SELECT' && old.contains(document.activeElement)) return;
  const all = allQsos().list;
  if (!all.length) { $('#view').replaceChildren(el('div', { class: 'pane', id: 'stats', style: 'flex:1' }, el('h2', {}, 'No QSOs to count yet'), el('p', { style: 'margin:10px 0 14px' }, 'Download your QRZ logbook to see your totals straight away. QSOs you log here are added as you go.'), el('button', { class: 'btn main', onclick: getBook }, progress === null ? 'Download from QRZ' : 'Downloading'))); return; }
  const rl = rulesFor(statFilter);
  if (statFilter && !rl) statFilter = '';
  const test = rl ? filterTest(rl) : () => true;
  const s = summarise(all.filter(test).map(toRow));
  const dxOk = countOk(s.dxcc);
  const pct = s.n ? Math.round((s.ok / s.n) * 100) : 0;
  const pick = el('select', { 'aria-label': 'QSOs to count', style: 'width:220px', onchange: (e) => { statFilter = e.target.value; e.target.blur(); drawStats(); } }, filterMenu(false));
  pick.value = statFilter;
  const count = el('select', { 'aria-label': 'What the bars count', style: 'width:auto', onchange: (e) => { measure = e.target.value; e.target.blur(); drawStats(); } }, options(MEASURES, measure));
  const sorted = (m) => [...m].sort((a, b) => b[1].n - a[1].n);
  const sats = sorted(s.by.sat);
  $('#view').replaceChildren(el('div', { class: 'pane', id: 'stats', style: 'flex:1' },
    el('div', { class: 'row' }, pick, el('span', { class: 'soft' }, `${num(s.n)} ${s.n === 1 ? 'QSO' : 'QSOs'} with ${num(s.calls.size)} ${s.calls.size === 1 ? 'station' : 'stations'}`)),
    el('div', { class: 'figs' },
      figure('DXCC entities', s.dxcc.size, ENTITY.size, `${num(dxOk)} confirmed`, `${num(s.award.size)} by LoTW or card`),
      figure('Grid squares', s.grids.size, 0, `${num(countOk(s.grids))} confirmed`),
      figure('CQ zones', s.zones.size, 40, `${num(countOk(s.zones))} confirmed`),
      figure('Continents', [...s.conts.keys()].filter((c) => c !== 'AN').length, 6, `${num([...s.conts].filter(([c, ok]) => ok && c !== 'AN').length)} confirmed`),
      figure('QSOs confirmed', s.ok, 0, `${pct}% of ${num(s.n)}`)),
    el('div', { class: 'charthead' }, el('label', { class: 'row' }, el('span', {}, 'Count'), count), el('div', { class: 'legend' }, el('span', {}, el('i', { class: 'ok' }), 'Confirmed'), el('span', {}, el('i', { class: 'open' }), 'Not confirmed'))),
    el('div', { class: 'charts' },
      bars('By band', BANDS.filter((b) => s.by.band.has(b)).map((b) => [b, s.by.band.get(b)]), (v) => toLog({ band: v })),
      bars('By mode', sorted(s.by.mode), (v) => toLog({ mode: v })),
      bars('By year', [...s.by.year].sort((a, b) => b[0].localeCompare(a[0])), (v) => toLog({ when: 'between', from: `${v}-01-01`, to: `${v}-12-31` })),
      ...(sats.length ? [bars('By satellite', sats, (v) => toLog({ sat: v }))] : [])),
    dxTable(s)));
  $('#stats').scrollTop = keep;
  if (typing) { const f = $('#dxfind'); f.focus(); f.setSelectionRange(f.value.length, f.value.length); }
}
function dxTable(s) {
  const got = [...s.dxcc.values()];
  const kinds = [['worked', `Worked (${got.length})`], ['open', `Not confirmed (${got.filter((d) => !d.ok).length})`], ['ok', `Confirmed (${got.filter((d) => d.ok).length})`], ['need', `Not worked (${ENTITY.size - got.length})`]];
  const bandsUsed = BANDS.filter((b) => got.some((d) => d.bands.has(b)));
  const f = dxFind.trim().toUpperCase();
  const rows = (dxShow === 'need' ? [...ENTITY.values()].filter((e) => !s.dxcc.has(e.code)) : got.filter((d) => dxShow === 'worked' || d.ok === (dxShow === 'ok')))
    .filter((d) => !f || d.name.toUpperCase().includes(f) || d.prefix.startsWith(f) || (dxccOf(f) || {}).code === d.code).sort((a, b) => a.name.localeCompare(b.name));
  const cell = (d, b) => { const v = d.bands.get(b); return el('td', { class: 'c' }, v === undefined ? '' : el('span', { class: v ? 'conf' : 'warn', title: `${d.name} on ${b}: ${v ? 'confirmed' : 'worked, not confirmed'}` }, v ? '✓' : 'W')); };
  return el('section', { class: 'group' }, el('h3', {}, 'DXCC by band'),
    el('div', { class: 'row', style: 'margin:10px 0' }, el('select', { 'aria-label': 'Entities to list', style: 'width:auto', onchange: (e) => { dxShow = e.target.value; e.target.blur(); drawStats(); } }, options(kinds, dxShow)),
      el('input', { type: 'text', id: 'dxfind', style: 'width:240px', placeholder: 'Find a country, prefix or callsign', 'aria-label': 'Find a country, prefix or callsign', value: dxFind, oninput: (e) => { dxFind = e.target.value; drawStats(); } }),
      el('span', { class: 'soft' }, '✓ confirmed, W worked')),
    rows.length ? el('div', { class: 'wide' }, el('table', {}, el('thead', {}, el('tr', {}, ['Entity', 'Prefix', 'Continent', ...(dxShow === 'need' ? [] : ['QSOs', 'Last'])].map((t) => el('th', {}, t)), ...(dxShow === 'need' ? [] : bandsUsed.map((b) => el('th', { class: 'c' }, b))))),
      el('tbody', {}, rows.map((d) => el('tr', { title: dxShow === 'need' ? '' : 'Show these QSOs in the log', onclick: dxShow === 'need' ? undefined : () => toLog({ country: `"${d.name}"` }) },
        el('td', {}, dxShow === 'need' ? d.name : el('button', { class: 'link' }, d.name)), el('td', { class: 'soft' }, d.prefix.split('/')[0]), el('td', { class: 'soft' }, CONTINENTS[d.cont]),
        ...(dxShow === 'need' ? [] : [el('td', {}, num(d.n)), el('td', {}, niceDate(d.last)), ...bandsUsed.map((b) => cell(d, b))])))))) : el('p', { class: 'soft' }, 'No entities match.'));
}
