'use strict';
// ADIF reading/writing plus the band table.

// [name, lower MHz, upper MHz] from the ADIF band enumeration
const BANDS = [
  ['2190m', 0.1357, 0.1378], ['630m', 0.472, 0.479], ['160m', 1.8, 2.0], ['80m', 3.5, 4.0],
  ['60m', 5.06, 5.45], ['40m', 7.0, 7.3], ['30m', 10.1, 10.15], ['20m', 14.0, 14.35],
  ['17m', 18.068, 18.168], ['15m', 21.0, 21.45], ['12m', 24.89, 24.99], ['10m', 28.0, 29.7],
  ['8m', 40, 45], ['6m', 50, 54], ['5m', 54.000001, 69.9], ['4m', 70, 71], ['2m', 144, 148],
  ['1.25m', 222, 225], ['70cm', 420, 450], ['33cm', 902, 928], ['23cm', 1240, 1300],
  ['13cm', 2300, 2450], ['9cm', 3300, 3500], ['6cm', 5650, 5925], ['3cm', 10000, 10500],
  ['1.25cm', 24000, 24250], ['6mm', 47000, 47200], ['4mm', 75500, 81000], ['2.5mm', 119980, 123000],
  ['2mm', 134000, 149000], ['1mm', 241000, 250000],
];

function bandFor(mhz) {
  const f = Number(mhz);
  if (!Number.isFinite(f)) return '';
  const b = BANDS.find(([, lo, hi]) => f >= lo && f <= hi);
  return b ? b[0] : '';
}
const bandRange = (name) => BANDS.find(([n]) => n === String(name || '').toLowerCase());

function formatMHz(mhz) {
  const s = Number(mhz).toFixed(6).replace(/0+$/, '');
  const [i, d = ''] = s.split('.');
  return `${i}.${d.padEnd(3, '0')}`;
}

// ADIF lengths are ambiguous for non-ASCII text, so fold to ASCII.
function ascii(v) {
  return String(v).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[\r\n\t]+/g, ' ').replace(/[^\x20-\x7e]/g, '?').trim();
}

const ORDER = ['CALL', 'QSO_DATE', 'TIME_ON', 'QSO_DATE_OFF', 'TIME_OFF', 'BAND', 'FREQ', 'BAND_RX',
  'FREQ_RX', 'MODE', 'SUBMODE', 'PROP_MODE', 'SAT_NAME', 'SAT_MODE', 'RST_SENT', 'RST_RCVD',
  'GRIDSQUARE', 'STATION_CALLSIGN', 'OPERATOR', 'MY_GRIDSQUARE', 'TX_PWR', 'NAME', 'COMMENT'];

function record(fields, extra = {}) {
  const all = { ...fields, ...extra };
  const keys = [...ORDER.filter((k) => k in all), ...Object.keys(all).filter((k) => !ORDER.includes(k))];
  let out = '';
  for (const k of keys) {
    const v = ascii(all[k] ?? '');
    if (v) out += `<${k}:${v.length}>${v} `;
  }
  return `${out}<EOR>`;
}

function header(version) {
  const v = ascii(version);
  return `QSO Relay log\n<ADIF_VER:5>3.1.4 <PROGRAMID:9>QSO Relay <PROGRAMVERSION:${v.length}>${v} <EOH>\n`;
}

// Returns an array of {FIELD: value}. Tolerates a missing header and a missing final <EOR>.
function parse(text) {
  const records = [];
  let cur = {};
  const re = /<([A-Za-z0-9_]+)(?::(\d+)(?::[^>]*)?)?>/g;
  let m;
  while ((m = re.exec(text))) {
    const tag = m[1].toUpperCase();
    if (tag === 'EOH') { cur = {}; continue; }
    if (tag === 'EOR') {
      if (Object.keys(cur).length) records.push(cur);
      cur = {};
      continue;
    }
    if (m[2] === undefined) continue;
    const start = re.lastIndex;
    let raw = text.slice(start, start + Number(m[2]));
    // Some programs count bytes, not letters, so accents can make a value run into the next field.
    if (/[^\x00-\x7f]/.test(raw)) {
      const cut = raw.search(/<[A-Za-z0-9_]+(:\d+(:[A-Za-z])?)?>?/);
      if (cut >= 0) raw = raw.slice(0, cut);
    }
    const v = raw.trim();
    if (v) cur[tag] = v;
    re.lastIndex = start + raw.length;
  }
  if (cur.CALL) records.push(cur);
  return records;
}

// Modes that ADIF files under a parent mode.
const PARENT = { FT4: 'MFSK', FST4: 'MFSK', Q65: 'MFSK', JS8: 'MFSK', USB: 'SSB', LSB: 'SSB' };
function modeFields(mode) {
  const m = String(mode || '').trim().toUpperCase();
  return PARENT[m] ? { MODE: PARENT[m], SUBMODE: m } : { MODE: m, SUBMODE: '' };
}
const shownMode = (f) => f.SUBMODE || f.MODE || '';

// JTDX sends 00:00:00 as the start when it never noted one. The end time is right, so use that.
// A QSO that really began at midnight ends within a few minutes of it and is left alone.
function repairStart(f, now = Date.now()) {
  if (!/^0000(00)?$/.test(f.TIME_ON || '') || !/^\d{4}(\d{2})?$/.test(f.TIME_OFF || '') || f.TIME_OFF.slice(0, 4) <= '0010') return f;
  const d = f.QSO_DATE_OFF || f.QSO_DATE;
  const t = f.TIME_OFF.padEnd(6, '0');
  // JTDX sets the end a few seconds ahead, and a logbook may refuse a start in the future.
  const end = Math.min(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +t.slice(0, 2), +t.slice(2, 4), +t.slice(4, 6)), now);
  if (Number.isNaN(end)) return f;
  const iso = new Date(end).toISOString();
  return { ...f, QSO_DATE: iso.slice(0, 10).replace(/-/g, ''), TIME_ON: iso.slice(11, 19).replace(/:/g, '') };
}

module.exports = { repairStart, BANDS, bandFor, bandRange, formatMHz, ascii, record, header, parse, modeFields, shownMode };
