'use strict';
// Decoder for the WSJT-X / JTDX UDP protocol (Qt QDataStream, big endian).
const { bandFor, formatMHz, modeFields } = require('./adif');

const MAGIC = 0xadbccbda;
const TYPE = { HEARTBEAT: 0, STATUS: 1, DECODE: 2, CLEAR: 3, QSO_LOGGED: 5, CLOSE: 6, LOGGED_ADIF: 12 };

class Reader {
  constructor(buf) { this.b = buf; this.o = 0; }
  need(n) { if (this.o + n > this.b.length) throw new RangeError('short message'); const p = this.o; this.o += n; return p; }
  u8() { return this.b.readUInt8(this.need(1)); }
  bool() { return this.u8() !== 0; }
  u32() { return this.b.readUInt32BE(this.need(4)); }
  i32() { return this.b.readInt32BE(this.need(4)); }
  u64() { return Number(this.b.readBigUInt64BE(this.need(8))); }
  i64() { return Number(this.b.readBigInt64BE(this.need(8))); }
  f64() { return this.b.readDoubleBE(this.need(8)); }
  str() {
    const n = this.u32();
    if (n === 0xffffffff) return '';
    const p = this.need(n);
    return this.b.toString('utf8', p, p + n);
  }
  dateTime() {
    const jd = this.i64();
    const ms = this.u32();
    const spec = this.u8();
    let t = (jd - 2440588) * 86400000 + ms;
    if (spec === 2) t -= this.i32() * 1000;
    if (spec === 0) { const l = new Date(t); t += l.getTimezoneOffset() * 60000; }
    return new Date(t);
  }
}

const isWsjtx = (buf) => buf.length >= 12 && buf.readUInt32BE(0) === MAGIC;
const adifDate = (d) => (Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10).replace(/-/g, ''));
const adifTime = (d) => (Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(11, 19).replace(/:/g, ''));

function peekType(buf) { return isWsjtx(buf) ? buf.readUInt32BE(8) : -1; }

// Returns {type, id, ...} or null when the message is not one we use.
function decode(buf) {
  if (!isWsjtx(buf)) return null;
  const r = new Reader(buf);
  r.u32(); r.u32();
  const type = r.u32();
  const id = r.str();
  if (type === TYPE.HEARTBEAT) {
    let version = '';
    try { r.u32(); version = r.str(); } catch { /* older clients omit these */ }
    return { type, id, version };
  }
  if (type === TYPE.STATUS) {
    const s = { type, id, dialHz: r.u64(), mode: r.str(), dxCall: r.str(), report: r.str(), txMode: r.str(),
      txEnabled: r.bool(), transmitting: r.bool(), decoding: r.bool(), rxDF: r.u32(), txDF: r.u32(), deCall: r.str(), deGrid: r.str(), dxGrid: '' };
    try {
      s.dxGrid = r.str();
      s.watchdog = r.bool();
      r.str(); r.bool(); // sub-mode, fast mode
      r.u8(); // JTDX ends here; WSJT-X goes on to what it is sending
      r.u32(); r.u32(); r.str();
      s.txMessage = r.str();
    } catch { /* optional */ }
    return s;
  }
  if (type === TYPE.DECODE) {
    const d = { type, id, isNew: r.bool(), timeMs: r.u32(), snr: r.i32(), dt: r.f64(), df: r.u32(), mode: r.str(), message: r.str() };
    return d;
  }
  if (type === TYPE.QSO_LOGGED) {
    const off = r.dateTime();
    const f = { CALL: r.str().toUpperCase(), GRIDSQUARE: r.str() };
    const hz = r.u64();
    const mode = r.str();
    f.RST_SENT = r.str(); f.RST_RCVD = r.str(); f.TX_PWR = r.str(); f.COMMENT = r.str(); f.NAME = r.str();
    const on = r.dateTime();
    try { f.OPERATOR = r.str(); f.STATION_CALLSIGN = r.str(); f.MY_GRIDSQUARE = r.str(); } catch { /* optional */ }
    if (hz) { f.FREQ = formatMHz(hz / 1e6); f.BAND = bandFor(hz / 1e6); }
    Object.assign(f, modeFields(mode), { QSO_DATE: adifDate(on), TIME_ON: adifTime(on), QSO_DATE_OFF: adifDate(off), TIME_OFF: adifTime(off) });
    for (const k of Object.keys(f)) if (!f[k]) delete f[k];
    return { type, id, fields: f };
  }
  if (type === TYPE.LOGGED_ADIF) return { type, id, adif: r.str() };
  return { type, id };
}

const GRID = /^[A-R]{2}\d{2}$/;
const CALL = /^(?=.*\d)(?=.*[A-Z])[A-Z0-9/]{3,}$/;
// Pulls "who sent this, and from where" out of a decoded message such as "CQ DX G4ABC IO91".
function heard(message) {
  const t = String(message).replace(/[<>;]/g, ' ').trim().split(/\s+/);
  const i = t.findIndex((w, n) => n > 0 && GRID.test(w) && w !== 'RR73');
  if (i < 1 || !CALL.test(t[i - 1])) return null;
  return { call: t[i - 1], grid: t[i], cq: t[0] === 'CQ' };
}

module.exports = { MAGIC, TYPE, decode, peekType, isWsjtx, heard };
