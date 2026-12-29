'use strict';
// One entry per online logbook. send() returns {state, msg, ref}:
//   sent | dup | failed (won't work as is) | retry (try later) | auth (stop until settings change) | skipped
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const adif = require('./adif');
const { spelled } = require('./satellites');
const { parseReply } = require('./qrzbook');

const EQSL_SAT_MODES = ['A', 'AU', 'B', 'HU', 'J', 'K', 'L', 'LU', 'LV', 'SX', 'T', 'UU', 'UV', 'VU', 'VV'];
const clip = (s) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
const R = (state, msg, ref) => ({ state, msg: clip(msg), ref });

async function http(ctx, url, opts, wait = 30000) {
  const res = await ctx.fetch(url, {
    ...opts,
    headers: { 'User-Agent': ctx.userAgent, ...(opts.headers || {}) },
    signal: AbortSignal.timeout(wait),
  });
  return { status: res.status, body: await res.text() };
}
const form = (o) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(o).toString(),
});
const json = (o, headers = {}, method = 'POST') => ({
  method, headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers }, body: JSON.stringify(o),
});
const busy = (s) => s === 429 || s >= 500;

function qrzReply(body) {
  const p = new URLSearchParams(body.trim());
  return { result: (p.get('RESULT') || '').toUpperCase(), reason: p.get('REASON') || '', logid: p.get('LOGID') || p.get('LOGIDS') || '', raw: p };
}

// Which logbook an API key opens. QRZ's reply mixes separators, so look for the names loosely.
function bookName(body) {
  const v = {};
  let text = body;
  try { text = decodeURIComponent(body.replace(/\+/g, ' ')); } catch { /* not encoded */ }
  for (const part of text.replace(/&amp;/gi, '&').split(/[&;\n]/)) { const m = /^\s*(?:DATA=)?([A-Z_ ]+)=(.*)$/i.exec(part); if (m) v[m[1].trim().toUpperCase().replace(/[ _]/g, '')] = m[2].trim(); }
  const bits = [v.BOOKNAME, v.OWNER || v.BOOKOWNER || v.CALLSIGN].filter(Boolean);
  return bits.length ? clip([...new Set(bits)].join(', owner ')) : '';
}

const SERVICES = {
  qrz: {
    name: 'QRZ.com', url: 'https://logbook.qrz.com/api', gapMs: 1500, corrects: true,
    help: 'Needs a QRZ XML subscription or higher. Find the key on your QRZ logbook page under Settings.',
    fields: [{ key: 'key', label: 'Logbook API key', secret: true, placeholder: 'ABCD-0A0B-1C1D-2E2F' }],
    async send(ctx, cfg, [q]) {
      if (q.replaces) {
        const d = await http(ctx, ctx.url('qrz'), form({ KEY: cfg.key, ACTION: 'DELETE', LOGIDS: q.replaces }));
        if (busy(d.status)) return R('retry', `QRZ is unavailable (${d.status})`);
      }
      const { status, body } = await http(ctx, ctx.url('qrz'), form({ KEY: cfg.key, ACTION: 'INSERT', ADIF: adif.record(q.fields) }));
      if (busy(status)) return R('retry', `QRZ is unavailable (${status})`);
      const r = qrzReply(body);
      if ((r.result === 'OK' || r.result === 'REPLACE') && r.logid && r.raw.get('COUNT') !== '0') return R('sent', `Added to QRZ as record ${r.logid}`, r.logid);
      if (r.result === 'OK' || r.result === 'REPLACE') return R('failed', `QRZ replied OK but gave no record number, so it may not have saved the QSO. ${r.reason}`);
      if (/duplicate/i.test(r.reason)) return R('dup', 'QRZ says it already has this QSO, so nothing was added');
      if (r.result === 'AUTH' || /api key|access key|subscription|not authori[sz]ed|privilege/i.test(r.reason)) return R('auth', r.reason || 'QRZ refused the API key');
      if (r.result === 'FAIL') return R('failed', r.reason || 'QRZ rejected the QSO');
      return R('retry', `Unexpected reply from QRZ (${status})`);
    },
    async test(ctx, cfg) {
      const { status, body } = await http(ctx, ctx.url('qrz'), form({ KEY: cfg.key, ACTION: 'STATUS' }));
      const r = qrzReply(body);
      const book = bookName(body);
      if (r.result === 'OK') return { ok: true, msg: `QRZ accepted the key.${book ? ` It opens the logbook ${book}.` : ''}` };
      return { ok: false, msg: clip(r.reason) || `QRZ did not accept the key (${status}).` };
    },
    // Looks the QSO up on QRZ. Returns {found, msg, ref} or {error}.
    async find(ctx, cfg, f, ref) {
      const s = await http(ctx, ctx.url('qrz'), form({ KEY: cfg.key, ACTION: 'STATUS' }));
      const book = bookName(s.body);
      const { status, body } = await http(ctx, ctx.url('qrz'), form({ KEY: cfg.key, ACTION: 'FETCH', OPTION: `CALL:${f.CALL},MAX:250` }));
      if (status !== 200) return { error: `QRZ is unavailable (${status})` };
      const p = parseReply(body);
      if (p.result !== 'OK' && (p.reason || Number(p.count || 0) > 0 || p.result !== 'FAIL')) return { error: `QRZ would not look it up: ${clip(p.reason) || p.result || 'unreadable reply'}` };
      const recs = p.records.filter((r) => (r.CALL || '').toUpperCase() === f.CALL);
      const same = (r) => r.QSO_DATE === f.QSO_DATE && (r.TIME_ON || '').slice(0, 4) === f.TIME_ON.slice(0, 4) && (r.BAND || '').toLowerCase() === f.BAND && adif.shownMode(r).toUpperCase() === adif.shownMode(f);
      const hit = recs.find((r) => ref && String(r.APP_QRZLOG_LOGID) === String(ref)) || recs.find(same);
      const where = book ? ` in the logbook ${book}` : '';
      if (hit) {
        const d = hit.QSO_DATE || '';
        const t = hit.TIME_ON || '';
        return { found: true, ref: hit.APP_QRZLOG_LOGID, msg: clip(`QRZ has it${where}: ${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)} at ${t.slice(0, 2)}:${t.slice(2, 4)} UTC, ${hit.BAND || ''}, ${adif.shownMode(hit)}${hit.SAT_NAME ? `, ${hit.SAT_NAME}` : ''}`) };
      }
      return { found: false, msg: clip(`QRZ does not have this QSO${where || ' in the logbook this key opens'}${recs.length ? `. It has ${recs.length} other${recs.length === 1 ? '' : 's'} with ${f.CALL}` : ''}`) };
    },
  },

  eqsl: {
    name: 'eQSL.cc', url: 'https://www.eqsl.cc/qslcard/ImportADIF.cfm', gapMs: 2000,
    help: 'Uses your eQSL callsign and password. The QTH nickname is only needed if you have more than one eQSL profile.',
    fields: [{ key: 'user', label: 'eQSL callsign' }, { key: 'pass', label: 'Password', secret: true },
      { key: 'nick', label: 'QTH nickname', optional: true }, { key: 'qslmsg', label: 'Message on the card', optional: true }],
    async post(ctx, cfg, qs, wait) {
      const text = qs.map((q) => {
        const f = { ...q.fields };
        // eQSL rejects the whole record when it does not know the satellite mode code.
        if (f.SAT_MODE && !EQSL_SAT_MODES.includes(f.SAT_MODE.toUpperCase())) delete f.SAT_MODE;
        if (f.SAT_NAME) f.SAT_NAME = spelled('eqsl', f.SAT_NAME);
        if (cfg.nick) f.APP_EQSL_QTH_NICKNAME = cfg.nick;
        if (cfg.qslmsg) f.QSLMSG = cfg.qslmsg;
        return adif.record(f);
      }).join('\n');
      const fd = new FormData();
      fd.set('EQSL_USER', cfg.user);
      fd.set('EQSL_PSWD', cfg.pass);
      fd.set('Filename', new Blob([adif.header(ctx.version) + text], { type: 'text/plain' }), 'qso.adi');
      return http(ctx, ctx.url('eqsl'), { method: 'POST', body: fd }, wait);
    },
    // A file of many QSOs. eQSL only gives a total, so unless every QSO went in, the group is
    // sent again one at a time to learn what happened to each. eQSL skips the ones it already has.
    many: {
      max: 100, gapMs: 5000,
      async send(ctx, cfg, qs) {
        const { status, body } = await SERVICES.eqsl.post(ctx, cfg, qs, 120000);
        if (status !== 200) return R('retry', `eQSL is unavailable (${status})`);
        if (/No match on eQSL_User|Missing eQSL_/i.test(body)) return R('auth', 'eQSL did not recognise the callsign and password');
        const m = /Result:\s*(\d+)\s+out of\s+(\d+)\s+records? added/i.exec(body);
        if (!m) return R('retry', clip(body) || 'Empty reply from eQSL');
        if (Number(m[1]) >= qs.length) return R('sent', 'Added to eQSL');
        const dups = (body.match(/Bad record: Duplicate/gi) || []).length;
        if (dups >= qs.length) return R('dup', 'Already on eQSL');
        return R('single', 'Checking one at a time');
      },
    },
    async send(ctx, cfg, [q]) {
      const { status, body } = await SERVICES.eqsl.post(ctx, cfg, [q]);
      if (status !== 200) return R('retry', `eQSL is unavailable (${status})`);
      const text = clip(body);
      const m = /Result:\s*(\d+)\s+out of\s+(\d+)\s+records? added/i.exec(body);
      const caution = /Sat_Name not found/i.test(body) ? '. eQSL does not recognise the satellite name' : '';
      if (m && Number(m[1]) > 0) return R('sent', `Added to eQSL${caution}`);
      if (/Bad record: Duplicate/i.test(body)) return R('dup', 'Already on eQSL');
      if (/No match on eQSL_User|Missing eQSL_/i.test(body)) return R('auth', 'eQSL did not recognise the callsign and password');
      const w = /(?:Warning|Error):[^<\r\n]*/i.exec(body);
      if (w && /down/i.test(w[0])) return R('retry', w[0]);
      if (w) return R('failed', w[0]);
      return R('retry', text || 'Empty reply from eQSL');
    },
  },

  qrzcq: {
    name: 'QRZCQ', url: 'https://ssl.qrzcq.com/api/logupload', gapMs: 65000, batch: 100,
    help: 'QRZCQ calls this upload an alpha service and allows one upload a minute, so QSOs go in small groups. It only confirms that the upload was queued.',
    fields: [{ key: 'call', label: 'QRZCQ callsign' }, { key: 'key', label: 'API key', secret: true }],
    async send(ctx, cfg, qs) {
      const text = adif.header(ctx.version) + qs.map((q) => adif.record(q.fields)).join('\n');
      const { status, body } = await http(ctx, ctx.url('qrzcq'), json({ auth: { call: cfg.call, key: cfg.key }, data: { adif: text } }));
      if (busy(status)) return R('retry', `QRZCQ is unavailable (${status})`);
      let j = {};
      try { j = JSON.parse(body); } catch { /* handled below */ }
      const msg = String(j.message || '');
      if (String(j.status).toUpperCase() === 'OK') return R('sent', /queue/i.test(msg) ? 'Queued at QRZCQ' : msg || 'Accepted by QRZCQ');
      if (status === 401 || status === 403 || /auth|key|login|access/i.test(msg)) return R('auth', msg || 'QRZCQ refused the callsign and key');
      return R('failed', msg || body || `QRZCQ replied ${status}`);
    },
  },

  clublog: {
    name: 'Club Log', url: 'https://clublog.org/realtime.php', gapMs: 2000,
    help: 'Use an application password from Club Log under Settings, App Passwords. Club Log also gives each program its own API key: email their helpdesk to ask for one for QSO Relay.',
    fields: [{ key: 'email', label: 'Club Log email' }, { key: 'pass', label: 'Application password', secret: true },
      { key: 'call', label: 'Club Log callsign' }, { key: 'api', label: 'Program API key', secret: true }],
    // Club Log does not allow batches on its real-time address, so groups go as one file to the other one.
    many: {
      max: 5000, gapMs: 120000, auto: 5,
      async send(ctx, cfg, qs) {
        const fd = new FormData();
        for (const [k, v] of Object.entries({ email: cfg.email, password: cfg.pass, callsign: cfg.call, api: cfg.api })) fd.set(k, v);
        fd.set('file', new Blob([adif.header(ctx.version) + qs.map((q) => adif.record(q.fields)).join('\n')], { type: 'text/plain' }), 'qso-relay.adi');
        const { status, body } = await http(ctx, ctx.url('clublogmany', 'https://clublog.org/putlogs.php'), { method: 'POST', body: fd }, 180000);
        if (status === 200) return R('sent', 'Sent to Club Log, which adds it within a minute or so');
        if (status === 403 && /already|duplicate|same (file|log)/i.test(body)) return R('dup', 'Club Log already has this upload');
        if (busy(status)) return R('retry', clip(body) || `Club Log is unavailable (${status})`);
        return R('auth', clip(body) || `Club Log refused the upload (${status})`); // it asks programs to stop on any other error
      },
    },
    async send(ctx, cfg, [q]) {
      const { status, body } = await http(ctx, ctx.url('clublog'), form({ email: cfg.email, password: cfg.pass, callsign: cfg.call, adif: adif.record(q.fields), api: cfg.api }));
      if (status === 200) return /duplicate/i.test(body) ? R('dup', 'Already in Club Log') : R('sent', clip(body) || 'Added to Club Log');
      // Club Log firewalls addresses that keep sending after a 403, so stop at once.
      if (status === 401 || status === 403) return R('auth', body || 'Club Log refused the login');
      if (status === 400) return R('failed', body || 'Club Log rejected the QSO');
      return R('retry', body || `Club Log is unavailable (${status})`);
    },
  },

  lotw: {
    name: 'LoTW', url: '', gapMs: 20000, batch: 500,
    help: 'Signs and uploads through TQSL, which must already be installed with your certificate. Enter the station location exactly as it is named in TQSL.',
    fields: [{ key: 'location', label: 'TQSL station location' },
      { key: 'tqsl', label: 'TQSL program', optional: true, placeholder: 'Found automatically' }],
    async send(ctx, cfg, qs) {
      const exe = findTqsl(cfg.tqsl);
      if (!exe) return R('auth', 'TQSL was not found. Install it, or enter where tqsl.exe is');
      const file = path.join(ctx.tmpDir, `lotw-${Date.now()}.adi`);
      fs.writeFileSync(file, adif.header(ctx.version) + qs.map((q) => adif.record(q.fields, q.fields.SAT_NAME ? { SAT_NAME: spelled('lotw', q.fields.SAT_NAME) } : {})).join('\n'));
      const code = await new Promise((done) => {
        execFile(exe, ['-a', 'compliant', '-d', '-l', cfg.location, '-u', '-x', file], { timeout: 180000, windowsHide: true },
          (err) => done(err ? (typeof err.code === 'number' ? err.code : -1) : 0));
      });
      fs.rmSync(file, { force: true });
      return tqslResult(code);
    },
  },

  hrdlog: {
    name: 'HRDLog.net', url: 'https://robot.hrdlog.net/NewEntry.aspx', gapMs: 2000,
    help: 'Uses the upload code from your HRDLog.net profile, not your password.',
    fields: [{ key: 'call', label: 'HRDLog callsign' }, { key: 'code', label: 'Upload code', secret: true }],
    async send(ctx, cfg, [q]) {
      const { status, body } = await http(ctx, ctx.url('hrdlog'), form({ Callsign: cfg.call, Code: cfg.code, App: 'QSO Relay', ADIFData: adif.record(q.fields) }));
      if (busy(status)) return R('retry', `HRDLog is unavailable (${status})`);
      const err = /<error>([^<]*)<\/error>/i.exec(body);
      if (err) return R(/unknown user|invalid token/i.test(err[1]) ? 'auth' : 'failed', err[1]);
      const ins = /<insert>(\d+)/i.exec(body);
      if (ins) return Number(ins[1]) > 0 ? R('sent', 'Added to HRDLog') : R('dup', 'Already on HRDLog');
      return R('retry', body || 'Unexpected reply from HRDLog');
    },
  },

  hamqth: {
    name: 'HamQTH', url: 'https://www.hamqth.com/api/v2/log/qso', gapMs: 1500, corrects: true,
    help: 'Uses an API key made in your HamQTH account. It starts with hqk_.',
    fields: [{ key: 'key', label: 'API key', secret: true, placeholder: 'hqk_' }],
    async send(ctx, cfg, [q]) {
      const lower = Object.fromEntries(Object.entries(q.fields).map(([k, v]) => [k.toLowerCase(), v]));
      const auth = { Authorization: `Bearer ${cfg.key}` };
      const post = () => http(ctx, ctx.url('hamqth'), json({ qso: lower }, auth));
      let r = q.replaces ? await http(ctx, ctx.url('hamqth'), json({ original: q.replaces, qso: lower }, auth, 'PUT')) : await post();
      if (q.replaces && r.status === 404) r = await post();
      const ref = Object.fromEntries(['call', 'qso_date', 'time_on', 'band', 'mode'].map((k) => [k, lower[k]]));
      if (r.status >= 200 && r.status < 300) return R('sent', 'Added to HamQTH', ref);
      if (r.status === 409) return R('dup', 'Already on HamQTH', ref);
      if (r.status === 401 || r.status === 403) return R('auth', 'HamQTH refused the API key');
      if (busy(r.status)) return R('retry', `HamQTH is unavailable (${r.status})`);
      return R('failed', r.body || `HamQTH replied ${r.status}`);
    },
  },

  wavelog: {
    name: 'Wavelog or Cloudlog', url: '', gapMs: 1000,
    help: 'For your own Wavelog or Cloudlog. The address is the one you open in your browser, including index.php if it shows there.',
    fields: [{ key: 'base', label: 'Address', placeholder: 'https://log.example.com/index.php' }, { key: 'key', label: 'API key (read and write)', secret: true },
      { key: 'station', label: 'Station location ID', placeholder: '1' }],
    async send(ctx, cfg, [q]) {
      const url = `${String(cfg.base).replace(/\/+$/, '')}/api/qso`;
      const { status, body } = await http(ctx, url, json({ key: cfg.key, station_profile_id: cfg.station, type: 'adif', string: adif.record(q.fields) }));
      if (busy(status)) return R('retry', `The server is unavailable (${status})`);
      let j = {};
      try { j = JSON.parse(body); } catch { /* handled below */ }
      const said = [j.reason, ...(Array.isArray(j.messages) ? j.messages : [])].filter(Boolean).join('. ');
      if (/duplicate/i.test(said)) return R('dup', 'Already in the log');
      if (status === 401 || /api key|unauthori/i.test(said)) return R('auth', said || 'The API key was refused');
      if (String(j.status).toLowerCase() === 'created') return R('sent', 'Added to the log');
      return R('failed', said || body || `The server replied ${status}`);
    },
  },

  qo100dx: {
    name: 'QO-100 DX Club', url: 'https://qo100dx.club/api/qso', gapMs: 1500,
    help: 'Only QSOs with the satellite name QO-100 are sent. Make the key on your club profile page.',
    fields: [{ key: 'key', label: 'API key', secret: true }],
    async send(ctx, cfg, [q]) {
      if (q.fields.SAT_NAME !== 'QO-100') return R('skipped', 'Not a QO-100 contact');
      const { status, body } = await http(ctx, ctx.url('qo100dx'), { method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-API-Key': cfg.key }, body: adif.record(q.fields) });
      if (status === 200) return R('sent', 'Added to the QO-100 DX Club log');
      if (status === 401 || status === 403) return R('auth', 'The club refused the API key');
      if (busy(status)) return R('retry', `The club site is unavailable (${status})`);
      return /duplicate|already/i.test(body) ? R('dup', 'Already in the club log') : R('failed', body || `The club replied ${status}`);
    },
  },
};

function findTqsl(custom) {
  if (custom) return fs.existsSync(custom) ? custom : null;
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean);
  return roots.map((r) => path.join(r, 'TrustedQSL', 'tqsl.exe')).find((p) => fs.existsSync(p)) || null;
}

function tqslResult(code) {
  switch (code) {
    case 0: return R('sent', 'Signed and uploaded to LoTW');
    case 8: return R('dup', 'TQSL had already uploaded this, or its date is outside your certificate');
    case 9: return R('sent', 'Uploaded to LoTW. TQSL left out QSOs it had seen before');
    case 11: case 3: return R('retry', 'LoTW could not be reached');
    case 1: return R('failed', 'The upload was cancelled in TQSL');
    case 2: return R('failed', 'LoTW rejected the upload');
    case 5: case 10: return R('auth', 'TQSL could not use that station location. Check its name');
    case -1: return R('retry', 'TQSL did not finish. Open TQSL to see if it is waiting for you');
    default: return R('failed', `TQSL reported error ${code}`);
  }
}

const configured = (id, cfg = {}) => SERVICES[id].fields.every((f) => f.optional || String(cfg[f.key] || '').trim());

module.exports = { SERVICES, configured, tqslResult, EQSL_SAT_MODES };
