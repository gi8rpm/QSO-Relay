'use strict';
// Downloads a QRZ logbook, and later only what changed in it. Read only: nothing is changed on QRZ.
const adif = require('./adif');

const PAGE = 250; // the page size QRZ recommends

// QRZ sends RESULT=..&COUNT=..&ADIF=<everything else>. The ADIF part has escaped < and > but raw & signs,
// so it must not be split up like an ordinary form reply.
function parseReply(body) {
  const m = /(?:^|&)ADIF=/i.exec(body);
  const head = new URLSearchParams((m ? body.slice(0, m.index) : body).trim());
  let text = m ? body.slice(m.index + m[0].length) : '';
  if (text && !/<|&lt;/i.test(text) && /%3C/i.test(text)) { try { text = decodeURIComponent(text.replace(/\+/g, ' ')); } catch { /* leave as it is */ } }
  text = text.replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');
  return { result: (head.get('RESULT') || '').toUpperCase(), reason: head.get('REASON') || '', count: head.get('COUNT'), ids: (head.get('LOGIDS') || '').split(/\D+/).filter(Boolean).map(Number), records: adif.parse(text) };
}

const GRID = /^[A-R]{2}\d{2}/i;
const yes = (v) => /^[YV]$/i.test(v || '');
function compact(r) {
  const grids = [...new Set([r.GRIDSQUARE, ...String(r.VUCC_GRIDS || '').split(',')].map((g) => String(g || '').trim()).filter((g) => GRID.test(g)).map((g) => g.slice(0, 4).toUpperCase()))];
  const o = { call: (r.CALL || '').toUpperCase(), date: r.QSO_DATE || '', time: r.TIME_ON || '', band: (r.BAND || adif.bandFor(r.FREQ)).toLowerCase(), mode: (r.SUBMODE || r.MODE || '').toUpperCase(), grids };
  if (r.SAT_NAME) o.sat = r.SAT_NAME.toUpperCase();
  // Left out when empty or the same as something above, to keep big logbooks small on disk.
  const more = { id: Number(r.APP_QRZLOG_LOGID) || '', off: r.TIME_OFF, bandRx: (r.BAND_RX || '').toLowerCase(), freq: r.FREQ, freqRx: r.FREQ_RX, sent: r.RST_SENT, rcvd: r.RST_RCVD, satMode: r.SAT_MODE, name: r.NAME, comment: r.COMMENT, country: r.COUNTRY, dxcc: r.DXCC, cqz: r.CQZ,
    me: (r.STATION_CALLSIGN || '').toUpperCase(), myGrid: r.MY_GRIDSQUARE, prop: r.PROP_MODE };
  if (r.GRIDSQUARE && r.GRIDSQUARE.length > 4) more.grid = r.GRIDSQUARE;
  if (more.bandRx === o.band) { delete more.bandRx; delete more.freqRx; }
  for (const [k, v] of Object.entries(more)) if (v) o[k] = v;
  const by = [/^C$/i.test(r.APP_QRZLOG_STATUS || '') && 'QRZ', yes(r.LOTW_QSL_RCVD) && 'LoTW', yes(r.QSL_RCVD) && 'card'].filter(Boolean);
  if (by.length) { o.ok = 1; o.by = by.join(', '); }
  return o;
}

const STOPPED = { error: 'Download stopped. Nothing was changed.' };
// One request, tried up to three times. Returns the reply as parsed, or {error}.
async function ask({ fetch, url, key, userAgent, cancelled = () => false, retryMs = 3000 }, option) {
  let trouble = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    if (cancelled()) return STOPPED;
    if (attempt) await new Promise((d) => setTimeout(d, retryMs * attempt));
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': userAgent, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ KEY: key, ACTION: 'FETCH', OPTION: option }).toString(),
        signal: AbortSignal.timeout(90000),
      });
      const body = await res.text();
      if (res.status !== 200) { trouble = `QRZ replied with error ${res.status}`; continue; }
      const p = parseReply(body);
      if (p.result) return cancelled() ? STOPPED : p;
      trouble = 'QRZ sent a reply that could not be read';
    } catch (e) { trouble = e.name === 'TimeoutError' ? 'QRZ took too long to reply' : `Could not reach QRZ: ${(e.cause && e.cause.code) || e.message}`; }
  }
  return { error: `${trouble}. Nothing was changed.` };
}

// Fetches every QSO that matches, a page at a time. Returns {seen: Map} or {error, auth}, or {refused} when
// QRZ would not take the filter.
async function pages(o, filter = '') {
  const seen = new Map();
  let cursor = 0;
  for (let page = 0; ; page++) {
    const r = await ask(o, `${filter}MAX:${PAGE},AFTERLOGID:${cursor}`);
    if (r.error) return r;
    if (r.result !== 'OK') {
      // QRZ also answers FAIL when there is simply nothing more to send.
      if (Number(r.count || 0) === 0 && (!r.reason || /no (record|match|result|qso|data)|not found/i.test(r.reason))) break;
      if (filter && r.result !== 'AUTH' && !/key|auth|subscri|denied|privilege/i.test(r.reason)) return { refused: true };
      return { error: `QRZ refused the download: ${r.reason || r.result}`, auth: true };
    }
    let top = cursor - 1;
    for (const rec of r.records) {
      const id = Number(rec.APP_QRZLOG_LOGID) || 0;
      if (id > top) top = id;
      if (rec.CALL) seen.set(id || `${rec.CALL}${rec.QSO_DATE}${rec.TIME_ON}${rec.BAND}`, compact(rec));
    }
    (o.onPage || (() => {}))(seen.size);
    if (r.records.length < PAGE) break;
    if (top < cursor) return { error: 'QRZ did not say where the next page starts. Nothing was changed.' };
    cursor = top + 1;
    await new Promise((d) => setTimeout(d, o.waitMs ?? 300));
  }
  return { seen };
}

// The whole logbook. Returns {qsos} or {error, auth}. onPage(total) reports progress; cancelled() stops it.
async function download(o) {
  const r = await pages(o);
  if (r.error) return r;
  if (!r.seen.size) return { error: 'QRZ sent no QSOs. Check that the logbook has QSOs and that your QRZ subscription is active.' };
  return { qsos: [...r.seen.values()] };
}

const byQrz = (list) => list.filter((q) => /QRZ/.test(q.by || '')).length;
// Brings an earlier download up to date by asking only for what changed, then checks the totals, because QRZ
// does not mention deleted QSOs. have: {at, qsos, gap, okGap}. The gaps are how far QRZ's own totals are from
// ours after a good check. Returns {qsos, gap, okGap, added, changed, removed}, {full: why} when the whole
// logbook is needed after all, or {error, auth}.
async function update(o, have) {
  const mine = new Map(have.qsos.map((q) => [q.id, q]));
  if (mine.size !== have.qsos.length || mine.has(undefined)) return { full: 'some QSOs have no QRZ number' };
  const out = { gap: have.gap || 0, okGap: have.okGap || 0, added: 0, changed: 0, removed: 0 };
  const put = (seen) => { for (const [id, q] of seen) { const old = mine.get(id); if (!old) out.added++; else if (JSON.stringify(old) !== JSON.stringify(q)) out.changed++; mine.set(id, q); } };
  // Two days early, to allow for time zones and a clock that is a little out.
  const since = new Date(have.at - 2 * 86400000).toISOString().slice(0, 10);
  const r = await pages(o, `MODSINCE:${since},`);
  if (r.error) return r;
  if (r.refused) return { full: 'QRZ would not list changes' };
  put(r.seen);
  const total = async (filter) => { const c = await ask(o, `${filter}MAX:0`); if (c.error) return c; const n = Number(c.count); return { n: c.count !== null && c.count !== '' && n > 0 ? n : null }; };

  const all = await total('');
  if (all.error) return all;
  if (all.n === null) return { full: 'QRZ gave no total to check against' };
  if (all.n - out.gap !== mine.size) {
    const l = await ask(o, 'TYPE:LOGIDS');
    if (l.error) return l;
    const ids = new Set(l.ids);
    if (l.result !== 'OK' || ids.size !== all.n) return { full: 'the totals differ', total: all.n };
    for (const id of [...mine.keys()]) if (!ids.has(id)) { mine.delete(id); out.removed++; }
    if (mine.size < ids.size) return { full: 'some QSOs are missing', total: all.n };
    out.gap = 0;
  }
  // A QSO can become confirmed without counting as changed.
  const ok = await total('STATUS:CONFIRMED,');
  if (ok.error) return ok;
  if (ok.n !== null && ok.n - out.okGap !== byQrz([...mine.values()])) {
    const c = await pages(o, 'STATUS:CONFIRMED,');
    if (c.error) return c;
    if (c.seen) { put(new Map([...c.seen].filter(([id]) => mine.has(id)))); out.okGap = ok.n - byQrz([...mine.values()]); }
  }
  return { ...out, qsos: [...mine.values()].sort((a, b) => a.id - b.id) };
}

module.exports = { download, update, parseReply, compact };
