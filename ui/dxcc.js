'use strict';
// Works out the DXCC entity for a callsign, and adds up what has been worked.
(function (root) {
  const D = (typeof module !== 'undefined' && module.exports ? require('./dxcc-data') : root).DXCC_DATA;
  const ENTITY = new Map(D.entities.map(([code, name, cont, lat, lon, cq, prefix]) => [code, { code, name, cont, lat, lon, cq, prefix }]));
  const CONTINENTS = { AF: 'Africa', AN: 'Antarctica', AS: 'Asia', EU: 'Europe', NA: 'North America', OC: 'Oceania', SA: 'South America' };
  const cache = new Map();

  const longest = (call) => { for (let n = call.length; n; n--) { const p = call.slice(0, n); if (Object.hasOwn(D.prefixes, p)) return D.prefixes[p]; } return null; };
  function find(raw) {
    let call = String(raw || '').toUpperCase().trim();
    if (Object.hasOwn(D.calls, call)) return D.calls[call];
    let parts = call.split('/').filter(Boolean);
    if (parts.some((p) => p === 'MM' || p === 'AM')) return null; // at sea or in the air counts for no entity
    parts = parts.filter((p, i) => !(i && /^(P|M|QRP|A|B|LH|LGT|PM|R|[A-Z]{4,})$/.test(p)));
    const area = parts.length > 1 && /^\d$/.test(parts.at(-1)) ? parts.pop() : '';
    if (parts.length > 1) {
      // In HB0/F5PLS or F5PLS/HB0 the shorter part says where the station is.
      const [a, b] = parts;
      call = b.length < a.length ? b : a;
      if (/^[A-Z]{1,3}$/.test(call) && !longest(call)) call = a;
    } else call = parts[0] || '';
    if (Object.hasOwn(D.calls, call) && !area) return D.calls[call];
    if (area) call = call.replace(/\d(?=[A-Z]*$)/, area);
    if (/^KG4/.test(call) && call.length !== 5) return 291; // only KG4 with two letters is Guantanamo Bay
    return longest(call);
  }
  function lookup(call) {
    if (!cache.has(call)) { if (cache.size > 50000) cache.clear(); const r = find(call); cache.set(call, r === null ? null : Array.isArray(r) ? { code: r[0], cq: r[1] } : { code: r, cq: (ENTITY.get(r) || {}).cq || 0 }); }
    return cache.get(call);
  }
  // copy is the QRZ record if there is one: QRZ knows where the station really was.
  function place(call, copy) {
    const own = lookup(call);
    const known = Number(copy && copy.dxcc);
    const code = ENTITY.has(known) ? known : known > 0 ? 0 : own ? own.code : 0; // a deleted entity does not count as a current one
    const zone = Number(copy && copy.cqz);
    return { code, cq: zone >= 1 && zone <= 40 ? zone : own && own.code === code ? own.cq : (ENTITY.get(code) || {}).cq || 0 };
  }

  const tally = () => ({ n: 0, ok: 0, dxcc: new Map(), grids: new Map() });
  // rows: [{call, date, band, mode, sat, ok, by, grids, dxcc, cq}]
  function summarise(rows) {
    const out = { n: 0, ok: 0, calls: new Set(), dxcc: new Map(), grids: new Map(), zones: new Map(), conts: new Map(), award: new Set(), by: { band: new Map(), mode: new Map(), year: new Map(), sat: new Map() } };
    const flag = (map, k, ok) => { if (k) map.set(k, map.get(k) || !!ok); };
    for (const q of rows) {
      out.n++; if (q.ok) out.ok++;
      out.calls.add(q.call);
      const e = ENTITY.get(q.dxcc);
      if (e) {
        const d = out.dxcc.get(e.code) || { ...e, n: 0, ok: false, bands: new Map(), last: '' };
        d.n++; d.ok = d.ok || !!q.ok; if (q.date > d.last) d.last = q.date;
        flag(d.bands, q.band, q.ok);
        out.dxcc.set(e.code, d);
        flag(out.conts, e.cont, q.ok);
        if (/LoTW|card/.test(q.by || '')) out.award.add(e.code);
      }
      flag(out.zones, q.cq, q.ok);
      for (const g of q.grids) flag(out.grids, g, q.ok);
      for (const [k, v] of [['band', q.band], ['mode', q.mode], ['year', q.date.slice(0, 4)], ['sat', q.sat]]) {
        if (!v) continue;
        if (!out.by[k].has(v)) out.by[k].set(v, tally());
        const t = out.by[k].get(v);
        t.n++; if (q.ok) t.ok++;
        flag(t.dxcc, e && e.code, q.ok);
        for (const g of q.grids) flag(t.grids, g, q.ok);
      }
    }
    return out;
  }
  const yes = (map) => { let n = 0; for (const v of map.values()) if (v === true || (v && v.ok)) n++; return n; };
  const api = { ENTITY, CONTINENTS, dxccOf: lookup, place, summarise, countOk: yes };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else Object.assign(root, api);
}(typeof window === 'undefined' ? globalThis : window));
