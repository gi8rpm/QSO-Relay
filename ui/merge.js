'use strict';
// Shared by the window and the engine: matches this program's QSOs with the downloaded QRZ copy,
// so a QSO that is in both is listed once.
(function (root) {
  const key = (call, date, time, band) => `${call}|${date}|${String(time || '').slice(0, 4)}|${String(band || '').toLowerCase()}`;
  function mergeBook(local, book) {
    const byId = new Map();
    const byKey = new Map();
    for (const b of book) { if (b.id) byId.set(String(b.id), b); byKey.set(key(b.call, b.date, b.time, b.band), b); }
    const match = new Map(); // QSO id -> its QRZ copy
    const used = new Set();
    for (const q of local) {
      const f = q.fields;
      const ref = q.sends.qrz && q.sends.qrz.ref;
      const b = (ref && byId.get(String(ref))) || byKey.get(key(f.CALL, f.QSO_DATE, f.TIME_ON, f.BAND));
      if (b) { match.set(q.id, b); used.add(b); }
    }
    return { match, extra: book.filter((b) => !used.has(b)) };
  }
  // A downloaded QSO in the same shape as a logged one.
  // sends: what this program has uploaded of it to other logbooks.
  function bookRow(b, i, sends) {
    return { id: `qrz:${b.id || i}`, book: b, sends: sends || {}, fields: { CALL: b.call, QSO_DATE: b.date, TIME_ON: b.time, TIME_OFF: b.off, BAND: b.band, BAND_RX: b.bandRx, FREQ: b.freq, FREQ_RX: b.freqRx, MODE: b.mode,
      GRIDSQUARE: b.grid || b.grids.join(', '), RST_SENT: b.sent, RST_RCVD: b.rcvd, SAT_NAME: b.sat, SAT_MODE: b.satMode, NAME: b.name, COMMENT: b.comment } };
  }
  const api = { mergeBook, bookRow };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else Object.assign(root, api);
}(typeof window === 'undefined' ? globalThis : window));
