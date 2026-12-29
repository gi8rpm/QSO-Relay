'use strict';
// Downloads a whole QRZ logbook for the map. Read only: nothing is changed on QRZ.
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
  return { result: (head.get('RESULT') || '').toUpperCase(), reason: head.get('REASON') || '', count: head.get('COUNT'), records: adif.parse(text) };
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

// Returns {qsos} or {error, auth}. onPage(total) reports progress; cancelled() stops it.
async function download({ fetch, url, key, userAgent, onPage = () => {}, cancelled = () => false, waitMs = 300, retryMs = 3000 }) {
  const seen = new Map();
  let cursor = 0;
  for (let page = 0; ; page++) {
    let r = null;
    let trouble = '';
    for (let attempt = 0; attempt < 3 && !r; attempt++) {
      if (cancelled()) return { error: 'Download stopped. Nothing was changed.' };
      if (attempt) await new Promise((d) => setTimeout(d, retryMs * attempt));
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'User-Agent': userAgent, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ KEY: key, ACTION: 'FETCH', OPTION: `MAX:${PAGE},AFTERLOGID:${cursor}` }).toString(),
          signal: AbortSignal.timeout(90000),
        });
        const body = await res.text();
        if (res.status !== 200) { trouble = `QRZ replied with error ${res.status}`; continue; }
        const p = parseReply(body);
        if (p.result) r = p; else trouble = 'QRZ sent a reply that could not be read';
      } catch (e) { trouble = e.name === 'TimeoutError' ? 'QRZ took too long to reply' : `Could not reach QRZ: ${(e.cause && e.cause.code) || e.message}`; }
    }
    if (!r) return { error: `${trouble}. Nothing was changed.` };
    if (r.result !== 'OK') {
      // QRZ also answers FAIL when there is simply nothing more to send.
      const nothing = !r.reason && Number(r.count || 0) === 0;
      if (nothing && page > 0) break;
      if (nothing) return { error: 'QRZ sent no QSOs. Check that the logbook has QSOs and that your QRZ subscription is active.' };
      return { error: `QRZ refused the download: ${r.reason || r.result}`, auth: true };
    }
    let top = cursor - 1;
    for (const rec of r.records) {
      const id = Number(rec.APP_QRZLOG_LOGID) || 0;
      if (id > top) top = id;
      if (rec.CALL) seen.set(id || `${rec.CALL}${rec.QSO_DATE}${rec.TIME_ON}${rec.BAND}`, compact(rec));
    }
    onPage(seen.size);
    if (r.records.length < PAGE) break;
    if (top < cursor) return { error: 'QRZ did not say where the next page starts. Nothing was changed.' };
    cursor = top + 1;
    await new Promise((d) => setTimeout(d, waitMs));
  }
  return { qsos: [...seen.values()] };
}

module.exports = { download, parseReply, compact };
