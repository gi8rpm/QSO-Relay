'use strict';
// Ties everything together. Has no Electron dependency so it can be tested on its own.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const adif = require('./adif');
const wsjtx = require('./wsjtx');
const profiles = require('./profiles');
const { Listener, parseTargets } = require('./listener');
const { SERVICES, configured } = require('./services');
const qrzbook = require('./qrzbook');
const satellites = require('./satellites');
const { parseRepo } = require('./updater');
const { QsoTracker } = require('./qsostate');
const { ENTITY, place } = require('../ui/dxcc');
const { mergeBook, bookRow } = require('../ui/merge');
const { cleanRules } = require('../ui/filters');
const { Psk } = require('./psk');
const { Callbook, baseCall, VALID, gridPoint, path: greatCircle } = require('./callbook');

const BACKOFF = [60, 120, 300, 900, 1800, 3600].map((s) => s * 1000);
const DEFAULTS = {
  myCall: '', myGrid: '', port: 2237, port2: '', network: false, multicast: '',
  forward: '', forwardHoldQsos: true, timeOn: 'start', holdSeconds: 0, autoSend: true,
  activeProfile: '', tray: false, startup: false, profiles: null, services: {}, filters: [],
  lookupUser: '', lookupPass: '', lookupAuto: true, lookupTop: true, lookupBounds: null,
  updateCheck: true, updateRepo: '', pskAuto: true, pskBounds: null, winBounds: null,
};
const EDITABLE = ['CALL', 'GRIDSQUARE', 'QSO_DATE', 'TIME_ON', 'QSO_DATE_OFF', 'TIME_OFF', 'BAND', 'FREQ', 'BAND_RX', 'FREQ_RX',
  'MODE', 'SUBMODE', 'RST_SENT', 'RST_RCVD', 'PROP_MODE', 'SAT_NAME', 'SAT_MODE', 'COMMENT', 'NAME'];

function atomicWrite(file, text) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}
const seconds = (f) => {
  const d = f.QSO_DATE || '';
  const t = (f.TIME_ON || '').padEnd(6, '0');
  return Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +t.slice(0, 2), +t.slice(2, 4), +t.slice(4, 6)) / 1000;
};

class Engine extends EventEmitter {
  constructor({ dataDir, logDir, programDir = '', version = '1.0.0', fetch: f = globalThis.fetch, crypt, urls = {}, gapScale = 1, mergeMs = 1500 }) {
    super();
    Object.assign(this, { dataDir, logDir, programDir, version, fetchFn: f, urls, gapScale, mergeMs });
    this.crypt = crypt || { enc: (s) => s, dec: (s) => s };
    this.qsos = new Map();
    this.waiting = new Map(); // just logged, waiting for the second copy of the same QSO
    this.pending = Object.fromEntries(Object.keys(SERVICES).map((k) => [k, new Set()]));
    this.busy = {};
    this.nextAt = {};
    this.heard = new Map();
    this.radio = null;
    this.tracker = new QsoTracker();
    this.book = { at: 0, qsos: [] }; // copy of the QRZ logbook, for the map only
    this.bookJob = null;
    this.bookSends = new Map(); // uploads of downloaded QSOs to other logbooks, by row id
    this.bookById = null;
    this.callbook = new Callbook({ fetch: f, urls, agent: () => this.ctx().userAgent, conf: () => ({ user: this.settings.lookupUser, pass: this.settings.lookupPass ? this.crypt.dec(this.settings.lookupPass) : '', hamqth: this.settings.services.hamqth && this.settings.services.hamqth.key ? this.plainCfg('hamqth').key : '' }) });
    this.psk = new Psk({ ...(urls.psk ? { servers: [urls.psk] } : {}), waitScale: gapScale, own: () => this.settings.myCall || (this.radio && this.radio.deCall) || '', auto: () => this.settings.pskAuto });
    this.listenStatus = [];
    this.listener = new Listener();
    this.listener.on('message', (b, from) => this.onMessage(b, from));
    this.listener.on('problem', (m) => this.notice('error', m));
  }

  // ---- files ----
  get settingsFile() { return path.join(this.dataDir, 'settings.json'); }
  get logFile() { return path.join(this.dataDir, 'log.jsonl'); }
  get uploadsFile() { return path.join(this.dataDir, 'qrz-uploads.jsonl'); }
  get bookFile() { return path.join(this.dataDir, 'qrz-logbook.json'); }
  get adiFile() { return path.join(this.logDir, 'qso-relay.adi'); }

  load() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    let s = {};
    if (fs.existsSync(this.settingsFile)) {
      try { s = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')); } catch {
        fs.copyFileSync(this.settingsFile, `${this.settingsFile}.damaged`);
        this.notice('error', 'The settings file was damaged, so settings were reset. The old file was kept beside it.');
      }
    }
    this.settings = { ...DEFAULTS, ...s, services: { ...(s.services || {}) } };
    if (!Array.isArray(this.settings.profiles)) this.settings.profiles = [{ id: crypto.randomUUID(), ...profiles.PRESETS[0] }];
    if (fs.existsSync(this.bookFile)) {
      try { const b = JSON.parse(fs.readFileSync(this.bookFile, 'utf8')); if (Array.isArray(b.qsos)) this.book = b; } catch { /* can be downloaded again */ }
    }
    let lines = 0;
    if (fs.existsSync(this.logFile)) {
      for (const line of fs.readFileSync(this.logFile, 'utf8').split('\n')) {
        if (!line) continue;
        lines++;
        try {
          const q = JSON.parse(line);
          if (q.deleted) this.qsos.delete(q.id); else this.qsos.set(q.id, q);
        } catch { /* a line cut short by a crash or power loss */ }
      }
    }
    let ups = 0;
    if (fs.existsSync(this.uploadsFile)) {
      for (const line of fs.readFileSync(this.uploadsFile, 'utf8').split('\n')) {
        if (!line) continue;
        ups++;
        try { const u = JSON.parse(line); if (u.id && u.sends) this.bookSends.set(u.id, u.sends); } catch { /* cut short */ }
      }
    }
    if (ups > 500 && ups > this.bookSends.size * 3) atomicWrite(this.uploadsFile, [...this.bookSends].map(([id, sends]) => `${JSON.stringify({ id, sends })}\n`).join(''));
    for (const q of [...this.qsos.values(), ...[...this.bookSends].map(([id, sends]) => ({ id, sends }))]) {
      for (const [svc, st] of Object.entries(q.sends)) {
        if (st.state === 'sending') st.state = 'pending';
        if (st.state === 'pending' && this.pending[svc]) this.pending[svc].add(q.id);
      }
    }
    if (lines > 500 && lines > this.qsos.size * 3) atomicWrite(this.logFile, [...this.qsos.values()].map((q) => `${JSON.stringify(q)}\n`).join(''));
  }

  async start() {
    this.load();
    await this.listen();
    this.timer = setInterval(() => this.tick(), 250);
    this.psk.start();
    this.writeTxt();
  }

  async stop() {
    clearInterval(this.timer);
    clearTimeout(this.dxTimer);
    this.psk.stop();
    this.stopBook();
    for (const k of [...this.waiting.keys()]) this.commit(k);
    clearTimeout(this.txtTimer);
    this.writeTxt();
    clearTimeout(this.txtTimer);
    await this.listener.stop();
  }

  async listen() {
    this.listenStatus = await this.listener.start(this.settings);
    this.changed();
  }

  saveSettingsFile() { atomicWrite(this.settingsFile, JSON.stringify(this.settings, null, 2)); this.changed(); }
  persist(q) { fs.appendFileSync(this.logFile, `${JSON.stringify(q)}\n`); this.emit('qso', q); this.queueTxt(); }

  // A QSO by id: one logged here, or one from the QRZ download (its id starts with qrz:).
  item(id) {
    const own = this.qsos.get(id);
    if (own || !String(id).startsWith('qrz:')) return own;
    if (!this.bookById) this.bookById = new Map(this.book.qsos.filter((b) => b.id).map((b) => [`qrz:${b.id}`, b]));
    const b = this.bookById.get(id);
    if (!b) return undefined;
    if (!this.bookSends.has(id)) this.bookSends.set(id, {});
    return { id, book: b, holdUntil: 0, sends: this.bookSends.get(id), fields: this.bookFields(b) };
  }
  // The downloaded copy as a full record that another logbook can take.
  bookFields(b) {
    const f = { ...bookRow(b).fields, ...adif.modeFields(b.mode), STATION_CALLSIGN: b.me || this.settings.myCall, MY_GRIDSQUARE: b.myGrid || (!b.me || b.me === this.settings.myCall ? this.settings.myGrid : '') };
    if (b.grids.length > 1) { f.VUCC_GRIDS = b.grids.join(','); f.GRIDSQUARE = b.grid || ''; }
    if (f.SAT_NAME) { f.SAT_NAME = satellites.tidy(f.SAT_NAME); f.PROP_MODE = 'SAT'; f.SAT_MODE = f.SAT_MODE || satellites.modeCode(f.BAND, f.BAND_RX); } else f.PROP_MODE = b.prop;
    for (const k of Object.keys(f)) if (!f[k]) delete f[k];
    return f;
  }
  // Saves and announces changed QSOs of either kind.
  save(list) {
    const own = list.filter((q) => !q.book);
    const got = list.filter((q) => q.book);
    if (own.length) fs.appendFileSync(this.logFile, own.map((q) => `${JSON.stringify(q)}\n`).join(''));
    if (got.length) fs.appendFileSync(this.uploadsFile, got.map((q) => `${JSON.stringify({ id: q.id, sends: q.sends })}\n`).join(''));
    this.tell(list);
    this.queueTxt();
  }
  tell(list) {
    for (const q of list) if (!q.book) this.emit('qso', q);
    const got = list.filter((q) => q.book).map((q) => [q.id, q.sends]);
    if (got.length) this.emit('booksends', got);
  }

  appendAdi(q) {
    try {
      fs.mkdirSync(this.logDir, { recursive: true });
      if (!fs.existsSync(this.adiFile)) fs.writeFileSync(this.adiFile, adif.header(this.version));
      fs.appendFileSync(this.adiFile, `${adif.record(q.fields)}\n`);
    } catch (e) { this.notice('error', `Could not write the ADIF log file: ${e.message}`); }
  }
  rewriteAdi() {
    try {
      fs.mkdirSync(this.logDir, { recursive: true });
      atomicWrite(this.adiFile, adif.header(this.version) + [...this.qsos.values()].map((q) => `${adif.record(q.fields)}\n`).join(''));
    } catch (e) { this.notice('error', `Could not write the ADIF log file: ${e.message}`); }
  }

  // log.txt: every QSO as plain text, kept beside the program. It is rebuilt from the saved log, so
  // installing a new version over this one, which clears the program folder, does not lose anything.
  queueTxt(ms = 1500) { clearTimeout(this.txtTimer); this.txtTimer = setTimeout(() => this.writeTxt(), ms); }
  txtText() {
    const { match, extra } = mergeBook([...this.qsos.values()], this.book.qsos);
    const all = [...this.qsos.values(), ...extra.map((b, i) => bookRow(b, i, this.bookSends.get(`qrz:${b.id}`)))].sort((a, b) => seconds(a.fields) - seconds(b.fields));
    const WORD = { sent: 'sent', dup: 'already there', pending: 'waiting', sending: 'waiting', failed: 'NOT ACCEPTED', skipped: 'not sent' };
    const cols = [['Date', 10], ['UTC', 8], ['Call', 12], ['Locator', 8], ['Sent', 5], ['Rcvd', 5], ['TX band', 7], ['TX MHz', 11], ['RX band', 7], ['RX MHz', 11], ['Mode', 7], ['Satellite', 10], ['Logbooks', 0]];
    const line = (v) => v.map((x, i) => adif.ascii(x ?? '').padEnd(cols[i][1])).join('  ').trimEnd();
    const rows = all.map((q) => {
      const f = q.fields;
      const d = f.QSO_DATE || '';
      const t = (f.TIME_ON || '').padEnd(6, '0');
      const copy = q.book || match.get(q.id);
      const done = Object.entries(q.sends).map(([id, st]) => `${SERVICES[id] ? SERVICES[id].name : id}: ${WORD[st.state] || st.state}`);
      if (copy && !q.sends.qrz) done.push('QRZ.com: downloaded');
      if (copy && copy.ok) done.push('confirmed');
      return line([`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, `${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}`, f.CALL, f.GRIDSQUARE, f.RST_SENT, f.RST_RCVD, f.BAND, f.FREQ, f.BAND_RX, f.FREQ_RX, adif.shownMode(f), f.SAT_NAME, done.join(', ')]);
    });
    const title = `QSO Relay log${this.settings.myCall ? `, ${this.settings.myCall}` : ''}. ${all.length} QSOs. Times are UTC. This file is rewritten by the program, so changes made here are not kept.`;
    return [title, '', line(cols.map((c) => c[0])), ...rows, ''].join('\r\n');
  }
  writeTxt() {
    const text = this.txtText();
    for (const dir of [this.programDir, this.logDir].filter(Boolean)) {
      const file = path.join(dir, 'log.txt');
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(`${file}.tmp`, text);
      } catch { continue; } // for example Program Files, which needs administrator rights
      try {
        try { fs.renameSync(`${file}.tmp`, file); } catch { fs.writeFileSync(file, text); fs.rmSync(`${file}.tmp`, { force: true }); }
      } catch { this.queueTxt(10000); } // open in another program: try again shortly
      if (this.txtFile !== file) { this.txtFile = file; this.changed(); }
      return;
    }
  }

  notice(kind, text) { this.emit('notice', { kind, text }); }
  changed() {
    if (this.changeTimer) return;
    this.changeTimer = setTimeout(() => { this.changeTimer = null; this.emit('state', this.state()); }, 80);
  }

  // ---- incoming ----
  setup(id) { return this.settings.profiles.find((p) => p.id === id) || satellites.CATALOG.find((c) => c.id === id) || null; }
  get profile() { return this.setup(this.settings.activeProfile); }

  onMessage(buf, from) {
    let m;
    try {
      if (!wsjtx.isWsjtx(buf)) {
        const text = buf.toString('utf8');
        if (/<call:/i.test(text) && /<eor>/i.test(text)) {
          this.plainAt = Date.now();
          for (const r of adif.parse(text)) this.received(r, 'ADIF');
          this.changed();
        }
        return;
      }
      m = wsjtx.decode(buf);
    } catch (e) {
      if (!(e instanceof RangeError)) this.notice('error', `Could not read a message: ${e.message}`);
      return;
    }
    if (!m) return;
    const now = Date.now();
    if (m.type === wsjtx.TYPE.CLOSE) {
      if (this.radio && this.radio.id === m.id) { this.radio = null; this.changed(); }
      return;
    }
    this.radio = { ...(this.radio && this.radio.id === m.id ? this.radio : {}), id: m.id, at: now, from: from.address };
    if (m.type === wsjtx.TYPE.STATUS) {
      const was = this.radio.deCall;
      Object.assign(this.radio, { dialMHz: m.dialHz / 1e6, mode: m.txMode || m.mode, dxCall: m.dxCall, transmitting: m.transmitting, deCall: m.deCall, deGrid: m.deGrid, dxGrid: m.dxGrid });
      if (was !== m.deCall) this.psk.sync();
      this.follow(m.dxCall);
      this.tracker.status(m, now);
      this.changed();
    } else if (m.type === wsjtx.TYPE.DECODE) {
      const h = m.isNew ? wsjtx.heard(m.message) : null;
      if (m.isNew && this.tracker.decode(m.message, m.snr, now)) this.changed();
      if (h) {
        this.heard.delete(h.call);
        this.heard.set(h.call, { ...h, snr: m.snr, at: now });
        while (this.heard.size > 400) this.heard.delete(this.heard.keys().next().value);
        this.changed();
      }
    } else if (m.type === wsjtx.TYPE.QSO_LOGGED) this.received(m.fields, m.id);
    else if (m.type === wsjtx.TYPE.LOGGED_ADIF) for (const r of adif.parse(m.adif)) this.received(r, m.id);
    else this.changed();
  }

  // JTDX and WSJT-X announce each QSO two or three times in different formats. Collect them first.
  received(fields, source) {
    let f = {};
    for (const [k, v] of Object.entries(fields)) if (String(v ?? '').trim()) f[k] = String(v).trim();
    if (!f.CALL || !f.QSO_DATE || !f.TIME_ON) { this.notice('error', 'A logged QSO arrived without a callsign or time and was ignored.'); return; }
    f = adif.repairStart(f);
    f.CALL = f.CALL.toUpperCase();
    if (f.BAND) f.BAND = f.BAND.toLowerCase();
    if (f.MODE) { const m = f.SUBMODE ? { MODE: f.MODE.toUpperCase(), SUBMODE: f.SUBMODE.toUpperCase() } : adif.modeFields(f.MODE); f.MODE = m.MODE; if (m.SUBMODE) f.SUBMODE = m.SUBMODE; }
    for (const [key, w] of this.waiting) {
      if (this.same(w.raw, f)) { this.waiting.get(key).raw = { ...f, ...w.raw }; return; }
    }
    const key = crypto.randomUUID();
    this.waiting.set(key, { raw: f, source, clock: Date.now(), profile: this.profile, timer: setTimeout(() => this.commit(key), this.mergeMs) });
  }

  same(a, b) {
    const band = (x) => x.BAND || adif.bandFor(x.FREQ);
    return a.CALL === b.CALL && adif.shownMode(a) === adif.shownMode(b) && band(a) === band(b) && Math.abs(seconds(a) - seconds(b)) <= 60;
  }

  commit(key) {
    const w = this.waiting.get(key);
    if (!w) return;
    clearTimeout(w.timer);
    this.waiting.delete(key);
    const recent = [...this.qsos.values()].slice(-500);
    if (recent.some((q) => this.same(q.raw, w.raw))) { this.notice('info', `${w.raw.CALL} is already in the log, so the repeat was ignored.`); return; }
    const { fields, applied } = profiles.apply(w.raw, w.profile, { ...this.settings, clock: w.clock });
    const q = { id: key, at: Date.now(), source: w.source, raw: w.raw, fields, setup: applied ? w.profile.name : '', holdUntil: Date.now() + this.settings.holdSeconds * 1000, sends: {} };
    for (const id of Object.keys(SERVICES)) {
      const cfg = this.settings.services[id];
      if (cfg && cfg.enabled) { q.sends[id] = { state: 'pending', tries: 0, next: 0 }; this.pending[id].add(q.id); }
    }
    this.qsos.set(q.id, q);
    this.tracker.logged(fields.CALL, q.id);
    this.persist(q);
    this.appendAdi(q);
    this.changed();
    this.emit('logged', q);
  }

  // ---- sending ----
  plainCfg(id) {
    const cfg = { ...(this.settings.services[id] || {}) };
    for (const f of SERVICES[id].fields) if (f.secret && cfg[f.key]) cfg[f.key] = this.crypt.dec(cfg[f.key]);
    return cfg;
  }
  ctx() {
    const call = this.settings.myCall || (this.radio && this.radio.deCall) || '';
    return {
      fetch: this.fetchFn, version: this.version, tmpDir: this.dataDir,
      userAgent: `QSORelay/${this.version}${call ? ` (${adif.ascii(call)})` : ''}`,
      url: (id, other) => this.urls[id] || other || SERVICES[id].url,
    };
  }

  tick() {
    const now = Date.now();
    for (const id of Object.keys(SERVICES)) {
      if (this.busy[id] || !this.pending[id].size || now < (this.nextAt[id] || 0)) continue;
      const cfg = this.settings.services[id];
      if (!cfg || !cfg.enabled || cfg.paused) continue;
      const due = [];
      const { many } = SERVICES[id];
      for (const qid of this.pending[id]) {
        const q = this.item(qid);
        const st = q && q.sends[id];
        if (!st || st.state !== 'pending') { this.pending[id].delete(qid); continue; }
        if (!(this.settings.autoSend || st.manual) || (now < q.holdUntil && !st.manual) || now < (st.next || 0)) continue;
        due.push(q);
        if (due.length >= (many ? many.max : SERVICES[id].batch || 1)) break;
      }
      if (!due.length) continue;
      const group = many ? due.filter((q) => !q.sends[id].single) : [];
      // One file for an upload started by hand, or when enough QSOs have piled up after an outage.
      if (group.length && (group.some((q) => q.sends[id].bulk) || group.length >= (many.auto || Infinity))) this.send(id, group, many);
      else this.send(id, due.slice(0, SERVICES[id].batch || 1));
    }
  }

  async send(id, list, how = SERVICES[id]) {
    this.busy[id] = true;
    for (const q of list) q.sends[id].state = 'sending';
    this.tell(list);
    const rev = list.map((q) => q.rev || 0);
    let r;
    try {
      const cfg = this.plainCfg(id);
      r = configured(id, cfg)
        ? await how.send(this.ctx(), cfg, list.map((q) => ({ fields: q.fields, replaces: q.sends[id].replaces })))
        : { state: 'auth', msg: 'Some details are missing in Logbooks' };
    } catch (e) {
      const why = e.name === 'TimeoutError' ? 'no reply in time' : (e.cause && e.cause.code) || e.message;
      r = { state: 'retry', msg: `Could not reach ${SERVICES[id].name}: ${why}` };
    }
    const now = Date.now();
    const kept = [];
    list.forEach((q, i) => {
      if (!this.item(q.id) || !q.sends[id]) return; // deleted meanwhile
      const st = q.sends[id];
      kept.push(q);
      const edited = (q.rev || 0) !== rev[i];
      st.msg = r.msg; st.at = now;
      if (['sent', 'dup'].includes(r.state) && r.ref) st.ref = r.ref;
      if (edited && st.requeue) { // corrected while it was on its way
        Object.assign(st, { state: 'pending', next: 0, tries: 0 });
        if (SERVICES[id].corrects && st.ref) st.replaces = st.ref;
      } else if (r.state === 'single') {
        Object.assign(st, { state: 'pending', next: 0, single: true });
      } else if (r.state === 'retry' || r.state === 'auth') {
        st.state = 'pending';
        st.tries = (st.tries || 0) + 1;
        st.next = r.state === 'retry' ? now + BACKOFF[Math.min(st.tries - 1, BACKOFF.length - 1)] * this.gapScale : 0;
      } else {
        st.state = r.state;
        if (id === 'qrz' && st.replaces) this.dropFromBook(st.replaces);
        delete st.replaces; delete st.manual; delete st.bulk; delete st.single; delete st.was;
        this.pending[id].delete(q.id);
      }
      delete st.requeue;
    });
    this.save(kept);
    if (r.state === 'auth' && this.settings.services[id]) {
      this.settings.services[id].paused = r.msg || 'The login was refused';
      this.saveSettingsFile();
      this.notice('error', `${SERVICES[id].name} is paused: ${this.settings.services[id].paused}. Check it in Logbooks.`);
    }
    this.nextAt[id] = now + how.gapMs * this.gapScale;
    this.busy[id] = false;
    this.changed();
  }

  // ---- callsign lookup ----
  // Follows the DX call in JTDX. Waits a moment so a call being typed is looked up once, when complete.
  follow(call) {
    const c = String(call || '').trim().toUpperCase();
    if (c === this.dxSeen) return;
    this.dxSeen = c;
    clearTimeout(this.dxTimer);
    if (VALID.test(c)) this.dxTimer = setTimeout(() => this.emit('lookup', c), this.mergeMs / 2);
  }
  // Everything already worked with a station, by band and satellite.
  worked(call, dxcc) {
    const base = baseCall(call);
    const { match, extra } = mergeBook([...this.qsos.values()], this.book.qsos);
    const all = [...[...this.qsos.values()].map((q) => ({ f: q.fields, copy: match.get(q.id) })), ...extra.map((b) => ({ f: bookRow(b).fields, copy: b }))];
    const slot = (band, sat) => `${sat ? `${String(sat).toUpperCase()} ` : ''}${band || 'band unknown'}`;
    const slots = new Map();
    const list = all.filter((x) => baseCall(x.f.CALL) === base).sort((a, b) => seconds(b.f) - seconds(a.f));
    for (const { f, copy } of list) {
      const k = slot(f.BAND, f.SAT_NAME);
      const s = slots.get(k) || { band: f.BAND || '', sat: f.SAT_NAME || '', key: k, n: 0, last: f.QSO_DATE, modes: [], ok: false };
      s.n++; s.ok = s.ok || !!(copy && copy.ok);
      const m = adif.shownMode(f);
      if (m && !s.modes.includes(m)) s.modes.push(m);
      slots.set(k, s);
    }
    const live = this.radio && Date.now() - this.radio.at < 60000 && this.radio.dialMHz ? this.radio : null;
    let now = null;
    if (live) {
      const t = profiles.translate(this.profile, live.dialMHz);
      const band = t ? t.band : adif.bandFor(live.dialMHz);
      const sat = t && this.profile.propMode === 'SAT' ? this.profile.satName : '';
      if (band) { const key = slot(band, sat); const s = slots.get(key); now = { key, band, sat, state: !s ? 'new' : s.ok ? 'confirmed' : 'worked' }; }
    }
    let country = null;
    const entity = ENTITY.get(place(call, { dxcc }).code);
    if (entity) { const c = all.filter((x) => place(x.f.CALL, x.copy).code === entity.code); country = { name: entity.name, n: c.length, ok: c.some((x) => x.copy && x.copy.ok) }; }
    return { n: list.length, ok: list.some((x) => x.copy && x.copy.ok), slots: [...slots.values()], now, country, haveBook: !!this.book.at,
      recent: list.slice(0, 8).map(({ f, copy }) => ({ call: f.CALL, date: f.QSO_DATE, time: f.TIME_ON || '', where: slot(f.BAND, f.SAT_NAME), mode: adif.shownMode(f), ok: !!(copy && copy.ok) })) };
  }
  async lookup(input) {
    const call = String(input || '').trim().toUpperCase();
    if (!VALID.test(call)) return { call, error: 'That does not look like a callsign.' };
    const r = await this.callbook.lookup(call);
    const info = r.info || {};
    const dxGrid = this.radio && this.radio.dxCall === call ? this.radio.dxGrid : '';
    const to = Number(info.lat) || Number(info.lon) ? [Number(info.lat), Number(info.lon)] : gridPoint(info.grid || dxGrid);
    const me = (this.radio && this.radio.deGrid) || this.settings.myGrid;
    return { call, ...r, dxGrid: dxGrid || '', path: greatCircle(gridPoint(me), to), worked: this.worked(call, info.dxcc) };
  }
  async photo(call) { const hit = this.callbook.cache.get(call); return hit && hit.r.info && hit.r.info.image ? this.callbook.photo(hit.r.info.image) : ''; }
  // Tries the saved details with a real lookup, for the Settings page.
  async checkLookup() {
    this.callbook.reset();
    const r = await this.callbook.lookup(this.settings.myCall || this.settings.lookupUser || 'GI8RPM');
    if (r.setup) return { ok: false, msg: 'Enter your QRZ username and password first.' };
    if (r.error) return { ok: false, msg: `${r.error}.` };
    const s = this.callbook.session;
    if (this.callbook.stop) return { ok: false, msg: `${this.callbook.stop.why}. Lookups will use HamQTH instead, which is working.` };
    if (s && (/non/i.test(s.subexp || '') || (r.info && r.info.limited))) return { ok: true, msg: 'QRZ lookup works, but without a subscription QRZ only gives basic details.' };
    return { ok: true, msg: `${r.info ? r.info.source : 'The'} lookup works.` };
  }

  // The Test login button in Settings: tries what is typed there without saving it. An empty password or
  // key means the saved one. Each service answers for itself: {id, ok, msg}.
  async tryLookup({ user = '', pass = '', ham = '' } = {}) {
    const s = this.settings;
    user = String(user).trim(); ham = String(ham).trim();
    const same = user && user.toUpperCase() === String(s.lookupUser || '').toUpperCase();
    const c = { user, pass: String(pass) || (same && s.lookupPass ? this.crypt.dec(s.lookupPass) : ''), hamqth: ham || this.callbook.conf().hamqth };
    const out = [];
    const say = (id, ok, msg) => out.push({ id, ok, msg: `${id === 'qrz' ? 'QRZ' : 'HamQTH'}: ${msg}` });
    const book = new Callbook({ fetch: this.fetchFn, urls: this.urls, agent: () => this.ctx().userAgent, conf: () => c });
    const call = s.myCall || (VALID.test(user.toUpperCase()) ? user.toUpperCase() : 'GI8RPM');
    const run = async (id, name) => {
      try {
        const info = await book[id](call);
        if (id === 'hamqth') { say(id, true, 'the key works.'); return; }
        const basic = /non/i.test((book.session || {}).subexp || '') || (info && info.limited);
        say(id, true, basic ? 'login works. Without an XML subscription QRZ only gives basic details.' : 'login works.');
      } catch (e) {
        const why = e.name === 'TimeoutError' ? `${name} took too long to reply. Try again` : /fetch failed|net::|ENOTFOUND|ECONN/i.test(e.message) ? `could not reach ${name}. Check your internet connection` : e.message.replace(/^(QRZ|HamQTH) /, '').replace(/\. See Callsign lookup.*$/, '');
        say(id, false, `${why}.`);
      }
    };
    if (/@/.test(user)) say('qrz', false, 'use your callsign as the username, not your email address.');
    else if (user && !c.pass) say('qrz', false, 'type your password as well.');
    else if (!user && pass) say('qrz', false, 'type your callsign as the username.');
    else if (user) await run('qrz', 'QRZ');
    if (c.hamqth) await run('hamqth', 'HamQTH');
    return out.length ? out : [{ id: '', ok: false, msg: 'Type your QRZ callsign and password, or a HamQTH key, first.' }];
  }

  // ---- saved log filters ----
  saveFilter(input) {
    const name = String((input && input.name) || '').trim().slice(0, 60);
    const rules = cleanRules(input && input.rules);
    if (!name) return { error: 'Give the filter a name.' };
    if (!Object.keys(rules).length) return { error: 'Choose at least one thing to filter by.' };
    const old = this.settings.filters.find((x) => x.id === input.id) || this.settings.filters.find((x) => x.name.toLowerCase() === name.toLowerCase());
    const fl = { id: old ? old.id : crypto.randomUUID(), name, rules };
    this.settings.filters = old ? this.settings.filters.map((x) => (x === old ? fl : x)) : [...this.settings.filters, fl];
    this.saveSettingsFile();
    return { id: fl.id };
  }
  deleteFilter(id) { this.settings.filters = this.settings.filters.filter((x) => x.id !== id); this.saveSettingsFile(); }

  // ---- commands from the window ----
  state() {
    const services = {};
    for (const [id, s] of Object.entries(SERVICES)) {
      const cfg = this.settings.services[id] || {};
      const values = {};
      const has = {};
      for (const f of s.fields) { if (f.secret) has[f.key] = !!cfg[f.key]; else values[f.key] = cfg[f.key] || ''; }
      services[id] = { name: s.name, help: s.help, fields: s.fields, canTest: !!s.test, corrects: !!s.corrects, enabled: !!cfg.enabled, paused: cfg.paused || '', values, has, waiting: this.pending[id].size };
    }
    const { services: _omit, lookupPass, ...settings } = this.settings;
    settings.lookupHasPass = !!lookupPass;
    const live = this.radio && Date.now() - this.radio.at < 60000 ? this.radio : null;
    const path_ = live && live.dialMHz ? profiles.translate(this.profile, live.dialMHz) : null;
    return { version: this.version, settings, services, radio: live, qso: live ? this.tracker.view() : null, plainOnly: !live && !!this.plainAt, onAir: path_, listen: this.listenStatus, heard: [...this.heard.values()], adiFile: this.adiFile, txtFile: this.txtFile || '', uploads: this.uploadLeft(), presets: profiles.PRESETS, catalog: satellites.CATALOG, satNames: satellites.NAMES };
  }
  log() { return [...this.qsos.values()]; }

  async saveSettings(p) {
    const e = [];
    const n = {};
    for (const k of ['myCall', 'myGrid', 'port', 'port2', 'network', 'multicast', 'forward', 'forwardHoldQsos', 'timeOn', 'holdSeconds', 'tray', 'startup', 'lookupUser', 'lookupAuto', 'lookupTop', 'updateCheck', 'updateRepo', 'pskAuto']) if (k in p) n[k] = p[k];
    const port = (v) => Number.isInteger(Number(v)) && Number(v) > 0 && Number(v) < 65536;
    if ('port' in n && !port(n.port)) e.push('The port must be a number from 1 to 65535.');
    if (n.port2 && !port(n.port2)) e.push('The second port must be a number from 1 to 65535.');
    if (n.multicast && !/^2(2[4-9]|3\d)(\.\d{1,3}){3}$/.test(n.multicast.trim())) e.push('A multicast address starts with 224 to 239, for example 224.0.0.1.');
    const bad = parseTargets(n.forward).bad;
    if (bad.length) e.push(`"${bad[0]}" is not an address and port. Use a form like 127.0.0.1:2238.`);
    if ('holdSeconds' in n && !(Number(n.holdSeconds) >= 0 && Number(n.holdSeconds) <= 3600)) e.push('The wait must be between 0 and 3600 seconds.');
    if (n.myGrid && !/^[A-Ra-r]{2}\d{2}([A-Xa-x]{2}(\d{2})?)?$/.test(n.myGrid.trim())) e.push('The locator should look like IO91 or IO91wm.');
    if (n.updateRepo) { const r = parseRepo(n.updateRepo); if (r) n.updateRepo = `${r.owner}/${r.repo}`; else e.push('The GitHub repository should look like GI8RPM/qso-relay.'); }
    if (/@/.test(n.lookupUser || '')) e.push('For the QRZ username, use your callsign and not your email address. QRZ only takes email addresses on its website.');
    if (e.length) return { errors: e };
    if ('port' in n) n.port = Number(n.port);
    if ('holdSeconds' in n) n.holdSeconds = Number(n.holdSeconds);
    if (n.port2) n.port2 = Number(n.port2);
    if ('lookupUser' in n) {
      n.lookupUser = String(n.lookupUser).trim();
      if (!n.lookupUser) n.lookupPass = ''; else if (p.lookupPass) n.lookupPass = this.crypt.enc(String(p.lookupPass));
      if (n.lookupUser !== this.settings.lookupUser || p.lookupPass) this.callbook.reset();
    }
    if (n.myCall) n.myCall = n.myCall.trim().toUpperCase();
    if (n.myGrid) n.myGrid = n.myGrid.trim();
    const net = ['port', 'port2', 'network', 'multicast', 'forward', 'forwardHoldQsos'];
    const relisten = net.some((k) => k in n && n[k] !== this.settings[k]);
    Object.assign(this.settings, n);
    this.saveSettingsFile();
    this.psk.sync();
    if (relisten) await this.listen();
    return { errors: [], listen: this.listenStatus };
  }

  setAutoSend(on) { this.settings.autoSend = !!on; this.saveSettingsFile(); }
  setActive(id) { this.settings.activeProfile = this.setup(id) ? id : ''; this.saveSettingsFile(); }

  saveProfile(p) {
    const errors = profiles.validate(p);
    if (errors.length) return { errors };
    const known = this.settings.profiles.some((x) => x.id === p.id);
    const clean = { id: known ? p.id : crypto.randomUUID(), ...profiles.clean(p) };
    const i = this.settings.profiles.findIndex((x) => x.id === clean.id);
    if (i < 0) this.settings.profiles.push(clean); else this.settings.profiles[i] = clean;
    this.saveSettingsFile();
    return { errors: [], id: clean.id };
  }
  deleteProfile(id) {
    this.settings.profiles = this.settings.profiles.filter((p) => p.id !== id);
    if (this.settings.activeProfile === id) this.settings.activeProfile = '';
    this.saveSettingsFile();
  }
  preview(input) {
    const p = profiles.clean(input);
    const r = p.direct && adif.bandRange(p.band);
    if (p.direct && !r) return { before: {}, after: {}, applied: false, adif: '' };
    const dial = r ? ({ '2m': 145.95, '70cm': 435.6 })[p.band] || (r[1] + r[2]) / 2 : p.dial === '' || p.dial === null || p.dial === undefined ? (Number(p.ifFrom) + Number(p.ifTo)) / 2 : Number(p.dial);
    if (!Number.isFinite(dial)) return { before: {}, after: {}, applied: false, adif: '' };
    const raw = { CALL: 'G0ABC', FREQ: adif.formatMHz(dial), BAND: adif.bandFor(dial), MODE: 'FT8', RST_SENT: '-10', RST_RCVD: '-12' };
    const { fields, applied } = profiles.apply(raw, p);
    return { before: raw, after: fields, applied, adif: adif.record(fields), satName: p.satName, onLotw: !p.satName || satellites.onLotw(p.satName), modeCode: satellites.modeCode(fields.BAND, fields.BAND_RX) };
  }

  saveService(id, { enabled, values = {} }) {
    const s = SERVICES[id];
    const cur = { ...(this.settings.services[id] || {}) };
    for (const f of s.fields) {
      if (!(f.key in values)) continue;
      const v = String(values[f.key]).trim();
      if (f.secret) { if (v) cur[f.key] = this.crypt.enc(v); } else cur[f.key] = v;
    }
    cur.enabled = !!enabled;
    delete cur.paused;
    if (cur.enabled && !configured(id, cur)) {
      const miss = s.fields.filter((f) => !f.optional && !cur[f.key]).map((f) => f.label.toLowerCase());
      return { errors: [`Still needed: ${miss.join(', ')}.`] };
    }
    this.settings.services[id] = cur;
    this.nextAt[id] = 0;
    this.saveSettingsFile();
    return { errors: [] };
  }
  forgetService(id) {
    delete this.settings.services[id];
    const gone = [];
    for (const qid of this.pending[id]) { const q = this.item(qid); if (q && q.sends[id] && q.sends[id].state === 'pending') { delete q.sends[id]; gone.push(q); } }
    this.save(gone);
    this.pending[id].clear();
    this.saveSettingsFile();
  }
  // ---- QRZ logbook for the map ----
  // Fetches only what changed since last time where that is possible. everything: start again from nothing.
  async downloadBook({ everything = false } = {}) {
    if (this.bookJob) return { error: 'A download is already running.' };
    const key = this.plainCfg('qrz').key;
    if (!key) return { error: 'Add your QRZ logbook API key first.', needKey: true };
    const job = { stop: false, gone: new Set() };
    this.bookJob = job;
    this.emit('book-progress', 0);
    try {
      const c = this.ctx();
      const at = Date.now();
      const from = crypto.createHash('sha256').update(key).digest('hex').slice(0, 12); // which logbook this is, without keeping the key
      const o = { fetch: this.fetchFn, url: c.url('qrz'), key, userAgent: c.userAgent, waitMs: 300 * this.gapScale, retryMs: 3000 * this.gapScale, cancelled: () => job.stop, onPage: (n) => this.emit('book-progress', n) };
      const old = this.book;
      let r = { full: 'first download' };
      if (!everything && old.v === 2 && old.at && old.qsos.length && (!old.from || old.from === from)) r = await qrzbook.update(o, old);
      const whole = !!r.full;
      const { total } = r;
      if (whole) r = await qrzbook.download(o);
      if (r.error) return r;
      // Everything is here now, so a total that still differs is QRZ's way of counting. Remember by how much.
      if (whole && total) r.gap = total - r.qsos.length;
      const qsos = r.qsos.filter((q) => !job.gone.has(String(q.id)));
      this.book = { v: 2, at, from, gap: r.gap, okGap: r.okGap, qsos };
      this.bookById = null;
      atomicWrite(this.bookFile, JSON.stringify(this.book));
      this.queueTxt(0);
      this.emit('book', this.book);
      return whole ? { count: qsos.length } : { count: qsos.length, added: r.added, changed: r.changed, removed: r.removed };
    } catch (e) { return { error: `The download could not be saved: ${e.message}` }; } finally { this.bookJob = null; }
  }
  // The old record was replaced on QRZ, so the downloaded copy of it must go too.
  dropFromBook(logid) {
    if (this.bookJob) this.bookJob.gone.add(String(logid));
    const left = this.book.qsos.filter((b) => String(b.id) !== String(logid));
    if (left.length === this.book.qsos.length) return;
    this.book.qsos = left;
    this.bookById = null;
    atomicWrite(this.bookFile, JSON.stringify(this.book));
    this.emit('book', this.book);
  }
  stopBook() { if (this.bookJob) this.bookJob.stop = true; }
  async testService(id) {
    try { return await SERVICES[id].test(this.ctx(), this.plainCfg(id)); } catch (e) { return { ok: false, msg: `Could not reach ${SERVICES[id].name}: ${(e.cause && e.cause.code) || e.message}` }; }
  }

  // Asks QRZ what it really holds for one QSO.
  async checkQso(qid) {
    const q = this.qsos.get(qid);
    const st = q && q.sends.qrz;
    if (!st || ['pending', 'sending'].includes(st.state)) return { error: 'This QSO has not been sent to QRZ yet.' };
    let r;
    try { r = await SERVICES.qrz.find(this.ctx(), this.plainCfg('qrz'), q.fields, st.ref); } catch (e) { r = { error: `Could not reach QRZ: ${(e.cause && e.cause.code) || e.message}` }; }
    if (r.error) return r;
    if (q.sends.qrz !== st || ['pending', 'sending'].includes(st.state)) return r; // sent again meanwhile
    st.msg = r.msg;
    if (r.found) { if (r.ref) st.ref = r.ref; if (st.state === 'failed') st.state = 'dup'; } else { st.state = 'failed'; delete st.ref; }
    this.persist(q);
    return r;
  }

  queue(q, id) {
    const old = q.sends[id] || {};
    if (old.state === 'sending') { old.requeue = true; return; }
    const st = { state: 'pending', tries: 0, next: 0, manual: true };
    if (old.ref) { st.ref = old.ref; if (SERVICES[id].corrects) st.replaces = old.ref; }
    q.sends[id] = st;
    this.pending[id].add(q.id);
    this.nextAt[id] = Math.min(this.nextAt[id] || 0, Date.now() + SERVICES[id].gapMs * this.gapScale);
  }
  resend(qid, ids) {
    const q = this.item(qid);
    if (!q) return;
    for (const id of ids) if (SERVICES[id] && (this.settings.services[id] || {}).enabled) this.queue(q, id);
    this.save([q]);
    this.changed();
  }

  // ---- uploading many QSOs at once ----
  // Sorts the chosen QSOs into what each logbook still needs.
  uploadPlan({ ids = [], station = '' } = {}) {
    const items = ids.map((id) => this.item(id)).filter(Boolean);
    const { match } = mergeBook([...this.qsos.values()], this.book.qsos);
    const calls = new Map();
    for (const q of items) { const c = q.fields.STATION_CALLSIGN || ''; calls.set(c, (calls.get(c) || 0) + 1); }
    const main = this.settings.myCall || (this.radio && this.radio.deCall) || '';
    // QSOs that do not say which callsign was used count as the main one.
    if (calls.has('')) { const n = calls.get(''); calls.delete(''); if (main || !calls.size) calls.set(main, (calls.get(main) || 0) + n); }
    const stations = [...calls].sort((a, b) => b[1] - a[1]);
    const pick = calls.has(station) ? station : calls.has(main) ? main : (stations[0] || [''])[0];
    const chosen = items.filter((q) => (q.fields.STATION_CALLSIGN || main || pick) === pick);
    const services = {};
    const lists = {};
    for (const [id, s] of Object.entries(SERVICES)) {
      const cfg = this.settings.services[id] || {};
      const p = { name: s.name, ready: !!cfg.enabled && configured(id, cfg), paused: cfg.paused || '', todo: 0, done: 0, skip: 0, seconds: 0 };
      lists[id] = [];
      for (const q of chosen) {
        const copy = q.book || match.get(q.id);
        const st = (q.sends[id] || {}).state;
        if (['sent', 'dup', 'pending', 'sending'].includes(st) || (id === 'qrz' && copy) || (id === 'lotw' && copy && /LoTW/.test(copy.by || ''))) p.done++;
        else if (id === 'qo100dx' && q.fields.SAT_NAME !== 'QO-100') p.skip++;
        else { p.todo++; lists[id].push(q); }
      }
      const step = s.many ? [s.many.max, s.many.gapMs] : [s.batch || 1, s.gapMs + (s.batch ? 0 : 700)];
      p.seconds = Math.round((Math.max(0, Math.ceil(p.todo / step[0]) - 1) * step[1]) / 1000);
      services[id] = p;
    }
    const plan = { total: items.length, chosen: chosen.length, stations, station: pick, services,
      // Downloads made before version 1.8 did not keep the callsign and locator used.
      stale: this.book.v !== 2 && items.some((q) => q.book), if70: chosen.filter((q) => q.fields.BAND === '70cm' && !q.fields.SAT_NAME).length };
    return { plan, lists };
  }
  uploadStart({ ids, services = [], station } = {}) {
    const { plan, lists } = this.uploadPlan({ ids, station });
    if (plan.stale) return { error: 'Press Download from QRZ first, so each QSO carries your own callsign and locator.' };
    const touched = new Set();
    let n = 0;
    for (const id of services) {
      if (!plan.services[id] || !plan.services[id].ready) continue;
      for (const q of lists[id]) {
        const old = q.sends[id];
        q.sends[id] = { state: 'pending', tries: 0, next: 0, manual: true, bulk: true, ...(old ? { was: old } : {}) };
        this.pending[id].add(q.id);
        touched.add(q);
        n++;
      }
    }
    if (!n) return { error: 'There is nothing to upload. These QSOs are already in the logbooks you ticked.' };
    this.save([...touched]);
    this.changed();
    return { count: n };
  }
  uploadStop() {
    const touched = new Set();
    for (const [id, set] of Object.entries(this.pending)) {
      for (const qid of [...set]) {
        const q = this.item(qid);
        const st = q && q.sends[id];
        if (!st || !st.bulk || st.state !== 'pending') continue;
        if (st.was) q.sends[id] = st.was; else delete q.sends[id];
        set.delete(qid);
        touched.add(q);
      }
    }
    this.save([...touched]);
    this.changed();
  }
  uploadLeft() {
    const left = {};
    for (const [id, set] of Object.entries(this.pending)) { let n = 0; for (const qid of set) { const st = ((this.qsos.get(qid) || { sends: this.bookSends.get(qid) || {} }).sends)[id]; if (st && st.bulk) n++; } if (n) left[id] = n; }
    return left;
  }
  editQso(qid, changes, resendIds = []) {
    const q = this.qsos.get(qid);
    if (!q) return { errors: ['That QSO is no longer in the log.'] };
    const f = { ...q.fields };
    for (const k of EDITABLE) if (k in changes) { const v = String(changes[k] ?? '').trim(); if (v) f[k] = v; else delete f[k]; }
    if ('SHOWN_MODE' in changes) { delete f.SUBMODE; Object.assign(f, adif.modeFields(changes.SHOWN_MODE)); if (!f.SUBMODE) delete f.SUBMODE; }
    const errors = [];
    if (!f.MODE) errors.push('Enter a mode.');
    f.CALL = (f.CALL || '').toUpperCase();
    if (!f.CALL) errors.push('Enter a callsign.');
    if (!/^\d{8}$/.test(f.QSO_DATE || '') || !/^([01]\d|2[0-3])[0-5]\d([0-5]\d)?$/.test(f.TIME_ON || '') || Number.isNaN(seconds(f))) errors.push('Check the date and time.');
    if (f.TIME_OFF && !/^([01]\d|2[0-3])[0-5]\d([0-5]\d)?$/.test(f.TIME_OFF)) errors.push('Check the end time.');
    for (const [fk, bk] of [['FREQ', 'BAND'], ['FREQ_RX', 'BAND_RX']]) {
      if (f[fk] && !adif.bandFor(f[fk])) errors.push(`${f[fk]} MHz is not inside an amateur band.`);
      else if (f[fk]) f[bk] = adif.bandFor(f[fk]);
    }
    if (!f.BAND) errors.push('Enter a transmit frequency or band.');
    if (f.SAT_NAME) {
      f.SAT_NAME = satellites.tidy(f.SAT_NAME);
      f.PROP_MODE = 'SAT';
      if (!f.SAT_MODE && satellites.modeCode(f.BAND, f.BAND_RX)) f.SAT_MODE = satellites.modeCode(f.BAND, f.BAND_RX);
    }
    if (errors.length) return { errors };
    q.fields = f;
    q.rev = (q.rev || 0) + 1;
    q.edited = true;
    for (const id of resendIds) if (SERVICES[id] && (this.settings.services[id] || {}).enabled) this.queue(q, id);
    this.persist(q);
    this.rewriteAdi();
    this.changed();
    return { errors: [] };
  }
  deleteQso(qid) {
    const q = this.qsos.get(qid);
    if (!q) return;
    this.qsos.delete(qid);
    for (const s of Object.values(this.pending)) s.delete(qid);
    fs.appendFileSync(this.logFile, `${JSON.stringify({ id: qid, deleted: true })}\n`);
    this.rewriteAdi();
    this.queueTxt();
    this.emit('removed', qid);
    this.changed();
  }
}

module.exports = { Engine, DEFAULTS };
