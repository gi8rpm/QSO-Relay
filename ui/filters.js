'use strict';
// Log filters. A filter is a plain set of rules, so ready-made and saved ones work the same way.
(function (root) {
  const KEYS = ['call', 'grid', 'band', 'mode', 'sat', 'country', 'when', 'from', 'to', 'confirmed', 'source', 'upload'];
  const PRESETS = [
    ['Confirmed', { confirmed: 'yes' }], ['Not confirmed', { confirmed: 'no' }],
    ['Today', { when: 'today' }], ['Last 7 days', { when: '7' }], ['Last 30 days', { when: '30' }], ['This month', { when: 'month' }], ['This year', { when: 'year' }],
    ['All satellites', { sat: '*' }], ['Satellites not confirmed', { sat: '*', confirmed: 'no' }], ['Not satellite', { sat: '-' }],
    ['QO-100', { sat: 'QO-100' }], ['QO-100 not confirmed', { sat: 'QO-100', confirmed: 'no' }],
    ['No locator', { grid: '-' }], ['Upload problem', { upload: 'failed' }], ['Waiting to upload', { upload: 'waiting' }],
    ['Logged here', { source: 'mine' }], ['Only from QRZ', { source: 'qrz' }],
  ].map(([name, rules], i) => ({ id: `p${i}`, name, rules }));

  const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
  // F* means "starts with F"; without a star it means "contains".
  function word(pattern) {
    const p = String(pattern).trim().toUpperCase();
    const whole = /^"(.+)"$/.exec(p); // "Guinea" means exactly that
    if (whole) return (v) => v.split('\n').includes(whole[1]);
    if (!p.includes('*')) return (v) => v.includes(p);
    const re = new RegExp(`^${p.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
    return (v) => re.test(v);
  }
  function range(r, now) {
    const today = ymd(now);
    if (r.when === 'today') return [today, today];
    if (r.when === '7' || r.when === '30') return [ymd(new Date(now.getTime() - (Number(r.when) - 1) * 86400000)), today];
    if (r.when === 'month') return [`${today.slice(0, 6)}01`, today];
    if (r.when === 'year') return [`${today.slice(0, 4)}0101`, today];
    const d = (v) => String(v || '').replace(/\D/g, '').slice(0, 8);
    return r.when === 'between' ? [d(r.from), d(r.to)] : ['', ''];
  }
  // copy(q) gives the QRZ copy of a QSO, or undefined.
  // country(q) gives its names, one per line.
  function makeTest(rules, copy, now = new Date(), country = (q) => (copy(q) || {}).country || '') {
    const r = rules || {};
    const t = [];
    const f = (fn) => t.push(fn);
    if (r.call) { const w = word(r.call); f((q) => w(q.fields.CALL)); }
    if (r.grid === '-') f((q) => !q.fields.GRIDSQUARE); else if (r.grid) { const g = r.grid.trim().toUpperCase().replace(/\*$/, ''); f((q) => String(q.fields.GRIDSQUARE || '').toUpperCase().split(/,\s*/).some((x) => x.startsWith(g))); }
    if (r.band) f((q) => q.fields.BAND === r.band || q.fields.BAND_RX === r.band);
    if (r.mode) f((q) => String(q.fields.SUBMODE || q.fields.MODE || '').toUpperCase() === r.mode.toUpperCase());
    if (r.sat === '*') f((q) => !!q.fields.SAT_NAME); else if (r.sat === '-') f((q) => !q.fields.SAT_NAME); else if (r.sat) f((q) => String(q.fields.SAT_NAME || '').toUpperCase() === r.sat.toUpperCase());
    if (r.country) { const w = word(r.country); f((q) => w(String(country(q)).toUpperCase())); }
    const [a, b] = range(r, now);
    if (a) f((q) => q.fields.QSO_DATE >= a);
    if (b) f((q) => q.fields.QSO_DATE <= b);
    if (r.confirmed) f((q) => !!(copy(q) || {}).ok === (r.confirmed === 'yes'));
    if (r.source) f((q) => !!q.book === (r.source === 'qrz'));
    if (r.upload) { const want = { failed: ['failed'], waiting: ['pending', 'sending'], sent: ['sent', 'dup'] }[r.upload] || []; f((q) => Object.values(q.sends).some((s) => want.includes(s.state))); }
    return (q) => t.every((fn) => fn(q));
  }
  function cleanRules(r) {
    const o = {};
    for (const k of KEYS) { const v = String((r && r[k]) ?? '').trim().slice(0, 60); if (v) o[k] = v; }
    if (o.when !== 'between') { delete o.from; delete o.to; }
    return o;
  }
  const api = { FILTER_PRESETS: PRESETS, makeTest, cleanRules };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else Object.assign(root, api);
}(typeof window === 'undefined' ? globalThis : window));
