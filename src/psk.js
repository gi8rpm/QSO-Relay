'use strict';
// Live reception reports from PSK Reporter, over its MQTT feed (mqtt.pskreporter.info).
// The feed's rules: one connection per user, ask only for the callsigns needed, name the program in
// the client id, reconnect gently, and credit PSK Reporter and the feed. It sends new spots only, so
// the program keeps what it has received for a day.
const net = require('node:net');
const tls = require('node:tls');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const HOURS = 24;
const MOST = 20000; // spots kept for one callsign
const SERVERS = ['mqtts://mqtt.pskreporter.info:1884', 'mqtt://mqtt.pskreporter.info:1883'];
const WAITS = [5, 10, 20, 40, 80, 120];
const CALL = /^(?=.*\d)(?=.*[A-Z])[A-Z0-9/]{3,16}$/;
const cleanCall = (c) => { const v = String(c || '').trim().toUpperCase(); return CALL.test(v) ? v : ''; };
// A slash separates the parts of a topic, so the feed writes callsigns with a full stop instead.
const topics = (c) => { const t = c.replace(/\//g, '.'); return [`pskr/filter/v2/+/+/${t}/#`, `pskr/filter/v2/+/+/+/${t}/#`]; };

/* ---- the little of MQTT 3.1.1 that listening needs ---- */
const str = (s) => { const b = Buffer.from(s); const n = Buffer.alloc(2); n.writeUInt16BE(b.length); return Buffer.concat([n, b]); };
function packet(first, ...parts) {
  const body = Buffer.concat(parts);
  const len = [];
  let n = body.length;
  do { let d = n % 128; n = Math.floor(n / 128); if (n) d |= 128; len.push(d); } while (n);
  return Buffer.concat([Buffer.from([first, ...len]), body]);
}
const connectPacket = (id, keep) => packet(0x10, str('MQTT'), Buffer.from([4, 2, keep >> 8, keep & 255]), str(id));
const subPacket = (pid, list) => packet(0x82, Buffer.from([pid >> 8, pid & 255]), ...list.flatMap((t) => [str(t), Buffer.from([0])]));
const unsubPacket = (pid, list) => packet(0xa2, Buffer.from([pid >> 8, pid & 255]), ...list.map(str));
// Splits the incoming stream into packets.
class Reader {
  constructor(onPacket) { this.buf = Buffer.alloc(0); this.onPacket = onPacket; }
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      let len = 0; let mul = 1; let i = 1; let more = true;
      while (more) {
        if (i >= this.buf.length) return;
        if (i > 4) throw new Error('unreadable reply');
        len += (this.buf[i] & 127) * mul; mul *= 128; more = this.buf[i++] > 127;
      }
      if (len > 262144) throw new Error('unreadable reply');
      if (this.buf.length < i + len) return;
      const first = this.buf[0]; const body = this.buf.subarray(i, i + len);
      this.buf = this.buf.subarray(i + len);
      this.onPacket(first, body);
    }
  }
}

const GRID = /^[A-R]{2}\d{2}([A-X]{2}(\d{2})?)?/i;
// Distance between two locators, from the middle of each.
function km(a, b) {
  const at = (g) => { const u = g.toUpperCase(); const c = (i) => u.charCodeAt(i) - 65; const fine = u.length >= 6;
    return [(c(1) * 10 - 90 + Number(u[3]) + (fine ? c(5) / 24 + 1 / 48 : 0.5)), (c(0) * 20 - 180 + Number(u[2]) * 2 + (fine ? c(4) / 12 + 1 / 24 : 1))].map((x) => (x * Math.PI) / 180); };
  const [p, x] = at(a); const [q, y] = at(b);
  return Math.round(Math.acos(Math.max(-1, Math.min(1, Math.sin(p) * Math.sin(q) + Math.cos(p) * Math.cos(q) * Math.cos(x - y)))) * 6371);
}
// One report in short form, as seen from the callsign being watched. tx: the other station heard it.
function toSpot(j, call, now = Date.now()) {
  const up = (v) => String(v || '').toUpperCase().slice(0, 16);
  const tx = up(j.sc) === call;
  if (!tx && up(j.rc) !== call) return null;
  const loc = (v) => { const m = GRID.exec(String(v || '')); return m ? m[0] : ''; };
  const [other, theirs, ours, code] = tx ? [up(j.rc), j.rl, j.sl, j.ra] : [up(j.sc), j.sl, j.rl, j.sa];
  const g = loc(theirs);
  if (!g || !/^[A-Z0-9/.-]{2,16}$/.test(other)) return null;
  const at = Number(j.t_tx || j.t) * 1000;
  const n = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
  return { id: `${j.sq}${tx ? 't' : 'r'}`, tx, o: other, g, h: loc(ours), a: n(code) || 0, b: String(j.b || '').toLowerCase().slice(0, 8), m: up(j.md).slice(0, 10), f: n(j.f), s: n(j.rp),
    t: at > now - 3600000 && at < now ? at : now }; // some receivers have the wrong time
}

class Psk extends EventEmitter {
  constructor({ servers = SERVERS, own, auto, waitScale = 1, quiet = 180000 }) {
    super();
    Object.assign(this, { servers, own, auto, waitScale, quiet });
    this.watched = ''; // a callsign other than the user's, or nothing for the user's own
    this.seenAt = 0; // when a window last had the spots on screen
    this.spots = new Map(); // callsign -> Map of spots
    this.on_ = new Set(); // callsigns asked for on this connection
    this.state = 'off'; this.error = '';
    this.server = 0; this.tries = 0; this.pid = 0;
    this.fresh = new Map();
    this.running = false;
    this.id = crypto.randomBytes(4).toString('hex');
  }
  get call() { return this.watched || cleanCall(this.own()); }
  start() { this.running = true; this.timer = setInterval(() => this.tick(), 15000); this.sync(); }
  stop() { this.running = false; clearInterval(this.timer); clearTimeout(this.again); clearTimeout(this.flushing); this.flushing = null; this.close(); }
  view() { return { call: this.call, own: cleanCall(this.own()), state: this.state, error: this.error, blocked: !this.everLive && this.tries > 3 }; }
  // A window is showing the spots. Repeated every minute while it is open.
  seen() { this.seenAt = Date.now(); this.sync(); return { ...this.view(), spots: [...(this.spots.get(this.call) || new Map()).values()] }; }
  // The last hour for the user's own callsign, for the Home tab. It asks the feed for nothing.
  summary(mins = 60) {
    const call = cleanCall(this.own());
    const from = Date.now() - mins * 60000;
    const tx = new Set(); const rx = new Set(); const bands = new Map(); let far = null;
    for (const s of (this.spots.get(call) || new Map()).values()) {
      if (s.t < from) continue;
      (s.tx ? tx : rx).add(s.o);
      if (!s.tx) continue;
      if (!bands.has(s.b)) bands.set(s.b, new Set());
      bands.get(s.b).add(s.o);
      const d = s.h ? km(s.h, s.g) : 0;
      if (d && (!far || d > far.km)) far = { call: s.o, km: d };
    }
    return { call, state: this.state, heardBy: tx.size, hears: rx.size, far, bands: [...bands].map(([b, x]) => [b, x.size]).sort((a, b) => b[1] - a[1]) };
  }
  watch(text) {
    const c = cleanCall(text);
    if (text && !c) return { error: 'That does not look like a callsign. Use letters, numbers and / only.' };
    this.watched = c === cleanCall(this.own()) ? '' : c;
    this.seenAt = Date.now();
    this.sync();
    this.tell();
    return this.seen();
  }
  tell() { this.emit('state', this.view()); }
  set(state, error = '') { if (this.state !== state || this.error !== error) { this.state = state; this.error = error; this.tell(); } }

  wanted() {
    const looking = Date.now() - this.seenAt < this.quiet;
    const own = cleanCall(this.own());
    return new Set([(this.auto() || looking) && own, looking && this.watched].filter(Boolean));
  }
  // Brings the connection into line with what is wanted. Safe to call at any time.
  sync() {
    if (!this.running) return;
    const own = cleanCall(this.own());
    if (own !== this.lastOwn) { this.lastOwn = own; if (this.watched === own) this.watched = ''; this.tell(); }
    const want = this.wanted();
    for (const c of this.spots.keys()) if (c !== own && c !== this.watched) this.spots.delete(c);
    if (!want.size) { clearTimeout(this.again); this.again = null; this.close(); this.set('off'); return; }
    if (!this.sock) { if (!this.again) this.open(); return; }
    if (!this.ready) return;
    const drop = [...this.on_].filter((c) => !want.has(c)); const add = [...want].filter((c) => !this.on_.has(c));
    if (drop.length) this.write(unsubPacket(this.nextPid(), drop.flatMap(topics)));
    if (add.length) this.write(subPacket(this.nextPid(), add.flatMap(topics)));
    this.on_ = want;
  }
  nextPid() { this.pid = (this.pid % 65535) + 1; return this.pid; }
  write(b) { if (this.sock) this.sock.write(b); }

  open() {
    const u = new URL(this.servers[this.server % this.servers.length]);
    const host = u.hostname; const port = Number(u.port);
    this.set(this.tries ? 'retrying' : 'connecting', this.error);
    const s = u.protocol === 'mqtts:' ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    this.sock = s; this.ready = false; this.on_ = new Set(); this.heardAt = Date.now();
    const lost = (why) => { if (this.sock !== s) return; this.close(); this.later(why); };
    const reader = new Reader((first, body) => this.onPacket(first, body, lost));
    s.setNoDelay(true);
    s.on(u.protocol === 'mqtts:' ? 'secureConnect' : 'connect', () => {
      const name = (cleanCall(this.own()) || this.watched).replace(/\//g, '-');
      s.write(connectPacket(`qso-relay-${name}-${this.id}`, 60));
    });
    s.on('data', (d) => { if (this.sock !== s) return; this.heardAt = Date.now(); try { reader.push(d); } catch (e) { lost(e.message); } });
    s.on('error', (e) => lost(e.code || e.message));
    s.on('close', () => lost('the connection closed'));
    clearTimeout(this.opening);
    this.opening = setTimeout(() => { if (this.sock === s && !this.ready) lost('no answer'); }, 20000);
  }
  close() {
    const s = this.sock;
    this.sock = null; this.ready = false; this.on_ = new Set(); clearTimeout(this.opening);
    if (s) { if (s.writable) s.end(Buffer.from([0xe0, 0])); setTimeout(() => s.destroy(), 200).unref(); }
  }
  later(why) {
    if (!this.running) return;
    if (this.liveAt && Date.now() - this.liveAt > 60000) this.tries = 0; else if (!this.liveAt) this.server++; // try the other port
    this.liveAt = 0;
    const wait = WAITS[Math.min(this.tries++, WAITS.length - 1)] * (0.8 + Math.random() * 0.4);
    this.set('retrying', String(why || ''));
    clearTimeout(this.again);
    this.again = setTimeout(() => { this.again = null; this.sync(); }, wait * 1000 * this.waitScale);
  }
  onPacket(first, body, lost) {
    const kind = first >> 4;
    if (kind === 2) {
      if (body[1] !== 0) { lost(`refused, code ${body[1]}`); return; }
      this.ready = true; this.everLive = true; this.liveAt = Date.now(); clearTimeout(this.opening);
      this.set('live');
      this.sync();
    } else if (kind === 9) {
      if (body.subarray(2).some((x) => x === 0x80)) lost('the request was refused');
    } else if (kind === 3) {
      const n = body.readUInt16BE(0);
      let at = 2 + n;
      if ((first >> 1) & 3) at += 2;
      let j;
      try { j = JSON.parse(body.subarray(at).toString()); } catch { return; }
      if (j && typeof j === 'object') this.take(j);
    }
  }
  take(j) {
    for (const c of this.on_) {
      const s = toSpot(j, c);
      if (!s) continue;
      let m = this.spots.get(c);
      if (!m) this.spots.set(c, m = new Map());
      if (m.has(s.id)) continue;
      m.set(s.id, s);
      if (m.size > MOST) m.delete(m.keys().next().value);
      if (!this.fresh.has(c)) this.fresh.set(c, []);
      this.fresh.get(c).push(s);
    }
    if (this.fresh.size && !this.flushing) this.flushing = setTimeout(() => { this.flushing = null; for (const [call, list] of this.fresh) this.emit('spots', { call, list }); this.fresh.clear(); }, 400);
  }
  tick() {
    const old = Date.now() - HOURS * 3600000;
    for (const m of this.spots.values()) for (const [id, s] of m) if (s.t < old) m.delete(id);
    if (this.sock && this.ready) {
      const idle = Date.now() - this.heardAt;
      if (idle > 100000) { this.close(); this.later('no answer'); } else if (idle > 25000) this.write(Buffer.from([0xc0, 0]));
    }
    this.sync();
  }
}
module.exports = { Psk, toSpot, topics, cleanCall, Reader, packet };
