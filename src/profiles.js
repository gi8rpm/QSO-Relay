'use strict';
// Turns what the radio reported into what was really on the air.
const { bandFor, bandRange, formatMHz, modeFields } = require('./adif');
const { tidy, modeCode } = require('./satellites');

const num = (v) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));

const PRESETS = [
  { name: 'QO-100, 70cm IF', ifFrom: 430, ifTo: 440, dial: 432.04, tx: 2400.04, rx: 10489.54, band: '13cm', bandRx: '3cm', propMode: 'SAT', satName: 'QO-100', satMode: '', mode: '', comment: '' },
  { name: 'QO-100, 2m IF', ifFrom: 144, ifTo: 146, dial: 144.04, tx: 2400.04, rx: 10489.54, band: '13cm', bandRx: '3cm', propMode: 'SAT', satName: 'QO-100', satMode: '', mode: '', comment: '' },
  { name: '23cm, 2m IF', ifFrom: 144, ifTo: 146, dial: 144.174, tx: 1296.174, rx: 1296.174, band: '23cm', bandRx: '23cm', propMode: '', satName: '', satMode: '', mode: '', comment: '' },
  { name: '13cm, 70cm IF', ifFrom: 430, ifTo: 440, dial: 432.174, tx: 2320.174, rx: 2320.174, band: '13cm', bandRx: '13cm', propMode: '', satName: '', satMode: '', mode: '', comment: '' },
  { name: '3cm, 70cm IF', ifFrom: 430, ifTo: 440, dial: 432.174, tx: 10368.174, rx: 10368.174, band: '3cm', bandRx: '3cm', propMode: '', satName: '', satMode: '', mode: '', comment: '' },
];

// Works out the on-air frequencies for a dial reading. null means the profile does not apply.
function translate(profile, dialMHz, reportedBand) {
  if (!profile) return null;
  if (profile.direct) { // no transverter: the radio is on the satellite's own bands
    const up = profile.band;
    const down = profile.bandRx || up;
    const d = num(dialMHz);
    const on = d === null ? String(reportedBand || '').toLowerCase() : bandFor(d);
    if (!on || (on !== up && on !== down)) return null;
    return { band: up, bandRx: down, tx: on === up ? d : null, rx: on === up ? null : d };
  }
  const lo = num(profile.ifFrom) ?? 0;
  const hi = num(profile.ifTo) ?? Infinity;
  const pd = num(profile.dial);
  const pt = num(profile.tx);
  const pr = num(profile.rx);
  const band = pt !== null ? bandFor(pt) : (profile.band || '');
  const bandRx = pr !== null ? bandFor(pr) : (profile.bandRx || '');
  const dial = num(dialMHz);
  const out = { band, bandRx, tx: null, rx: null };

  if (dial === null) {
    const r = bandRange(reportedBand);
    return r && r[1] <= hi && r[2] >= lo ? out : null;
  }
  if (dial >= lo && dial <= hi) {
    if (pd !== null && pt !== null) out.tx = pt + (dial - pd);
    if (pd !== null && pr !== null) out.rx = pr + (dial - pd);
  } else if (band && bandFor(dial) === band) {
    // JTDX/WSJT-X already has the transverter offset set, so the dial is the real frequency.
    out.tx = dial;
    if (pt !== null && pr !== null) out.rx = dial + (pr - pt);
  } else if (bandRx && bandFor(dial) === bandRx) {
    out.rx = dial;
    if (pt !== null && pr !== null) out.tx = dial - (pr - pt);
  } else {
    return null;
  }
  if (out.tx !== null) out.band = bandFor(out.tx) || band;
  if (out.rx !== null) out.bandRx = bandFor(out.rx) || bandRx;
  return out;
}

// raw: ADIF fields as received. Returns {fields, applied}.
function apply(raw, profile, opts = {}) {
  const f = { ...raw };
  if (opts.timeOn === 'clock' && opts.clock) { // this PC's clock, in UTC because every logbook expects UTC
    const iso = new Date(opts.clock).toISOString();
    f.QSO_DATE = f.QSO_DATE_OFF = iso.slice(0, 10).replace(/-/g, '');
    f.TIME_ON = f.TIME_OFF = iso.slice(11, 19).replace(/:/g, '');
  } else if (opts.timeOn === 'end' && f.TIME_OFF) {
    f.TIME_ON = f.TIME_OFF;
    f.QSO_DATE = f.QSO_DATE_OFF || f.QSO_DATE;
  }
  if (!f.STATION_CALLSIGN && opts.myCall) f.STATION_CALLSIGN = opts.myCall;
  if (!f.MY_GRIDSQUARE && opts.myGrid) f.MY_GRIDSQUARE = opts.myGrid;
  if (!f.BAND && f.FREQ) f.BAND = bandFor(f.FREQ);
  const t = translate(profile, f.FREQ, f.BAND);
  if (t) {
    // Never leave the IF frequency behind: logbooks trust FREQ over BAND.
    for (const k of ['FREQ', 'FREQ_RX', 'BAND', 'BAND_RX']) delete f[k];
    if (t.band) f.BAND = t.band;
    if (t.tx !== null) f.FREQ = formatMHz(t.tx);
    if (t.bandRx && t.bandRx !== t.band) {
      f.BAND_RX = t.bandRx;
      if (t.rx !== null) f.FREQ_RX = formatMHz(t.rx);
    }
    if (profile.propMode) f.PROP_MODE = profile.propMode;
    if (profile.propMode === 'SAT') {
      if (profile.satName) f.SAT_NAME = profile.satName;
      const code = profile.satMode || modeCode(f.BAND, f.BAND_RX);
      if (code) f.SAT_MODE = code; else delete f.SAT_MODE;
    }
    if (profile.mode) Object.assign(f, modeFields(profile.mode));
    if (profile.comment) f.COMMENT = profile.comment;
  }
  for (const k of Object.keys(f)) if (f[k] === '' || f[k] === undefined || f[k] === null) delete f[k];
  return { fields: f, applied: !!t };
}

function validate(p) {
  const e = [];
  if (p.propMode === 'SAT' && !String(p.satName || '').trim()) e.push('Enter the satellite name.');
  else if (!String(p.name || '').trim() && p.propMode !== 'SAT') e.push('Give the setup a name.');
  if (p.direct) {
    if (!p.band) e.push('Choose the band you transmit on.');
    return e;
  }
  if (num(p.ifFrom) === null || num(p.ifTo) === null || Number(p.ifFrom) >= Number(p.ifTo)) e.push('The radio range needs a lower and a higher frequency in MHz.');
  if (num(p.tx) !== null && num(p.dial) === null) e.push('Enter the radio dial frequency that goes with your transmit frequency.');
  if (num(p.rx) !== null && num(p.dial) === null) e.push('Enter the radio dial frequency that goes with your receive frequency.');
  if (num(p.tx) !== null && !bandFor(p.tx)) e.push('The transmit frequency is not inside an amateur band.');
  if (num(p.rx) !== null && !bandFor(p.rx)) e.push('The receive frequency is not inside an amateur band.');
  if (num(p.tx) === null && !p.band) e.push('Enter a transmit frequency or choose a transmit band.');
  return e;
}

// Every value a saved setup holds.
const KEYS = ['name', 'direct', 'ifFrom', 'ifTo', 'dial', 'tx', 'rx', 'band', 'bandRx', 'propMode', 'satName', 'satMode', 'mode', 'comment'];
function clean(p) {
  const c = {};
  for (const k of KEYS) c[k] = p[k] ?? '';
  c.direct = !!p.direct;
  c.satName = tidy(c.satName);
  c.name = String(c.name).trim() || c.satName;
  c.satMode = String(c.satMode).trim().toUpperCase();
  return c;
}

module.exports = { clean, PRESETS, translate, apply, validate };
