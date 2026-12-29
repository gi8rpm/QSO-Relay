'use strict';
const dgram = require('node:dgram');
const http = require('node:http');

// Builds messages the way Qt's QDataStream does, following NetworkMessage.hpp in the JTDX source.
class W {
  constructor(type, id = 'JTDX', schema = 3) { this.p = []; this.u32(0xadbccbda).u32(schema).u32(type).str(id); }
  add(n, fn) { const b = Buffer.alloc(n); fn(b); this.p.push(b); return this; }
  u8(v) { return this.add(1, (b) => b.writeUInt8(v)); }
  bool(v) { return this.u8(v ? 1 : 0); }
  u32(v) { return this.add(4, (b) => b.writeUInt32BE(v)); }
  i32(v) { return this.add(4, (b) => b.writeInt32BE(v)); }
  u64(v) { return this.add(8, (b) => b.writeBigUInt64BE(BigInt(v))); }
  f64(v) { return this.add(8, (b) => b.writeDoubleBE(v)); }
  str(s) { if (s === null) return this.u32(0xffffffff); const b = Buffer.from(s); this.u32(b.length); this.p.push(b); return this; }
  dt(iso) { const t = Date.parse(iso); const day = Math.floor(t / 86400000); this.add(8, (b) => b.writeBigInt64BE(BigInt(day + 2440588))); return this.u32(t - day * 86400000).u8(1); }
  buf() { return Buffer.concat(this.p); }
}
const status = (hz, { mode = 'FT8', call = 'M0XYZ', grid = 'IO91WM', dx = '' } = {}) => new W(1).u64(hz).str(mode).str(dx).str('-10').str(mode)
  .bool(false).bool(false).bool(false).u32(1500).u32(1500).str(call).str(grid).str('').bool(false).str(null).bool(false).bool(true).buf();
const decodeMsg = (text, snr = -8) => new W(2).bool(true).u32(3600000).i32(snr).f64(0.2).u32(1200).str('~').str(text).bool(false).bool(false).buf();
const logged = ({ call, grid = 'JN48', hz = 432040000, mode = 'FT8', on = '2026-12-28T18:00:15Z', off = '2026-12-28T18:01:30Z' }) => new W(5).dt(off).str(call).str(grid).u64(hz)
  .str(mode).str('-05').str('-11').str('5').str('').str('').dt(on).str('').str('M0XYZ').str('IO91WM').buf();
const f = (k, v) => `<${k}:${v.length}>${v} `;
const adifText = ({ call, grid = 'JN48', mhz = '432.040000', band = '70cm', mode = 'FT8', date = '20261228', on = '180015', off = '180130' }) => `\n<adif_ver:5>3.0.7\n<programid:4>JTDX\n<EOH>\n${f('call', call)}${f('gridsquare', grid)}${mode === 'FT4' ? '<mode:4>MFSK <submode:3>FT4 ' : f('mode', mode)}${f('rst_sent', '-05')}${f('rst_rcvd', '-11')}${f('qso_date', date)}${f('time_on', on)}${f('qso_date_off', date)}${f('time_off', off)}${f('band', band)}${f('freq', mhz)}${f('station_callsign', 'M0XYZ')}${f('my_gridsquare', 'IO91WM')}<eor>`;
const loggedAdif = (o) => new W(12).str(adifText(o)).buf();

const udp = () => { const s = dgram.createSocket('udp4'); return { s, send: (b, port, host = '127.0.0.1') => new Promise((d) => s.send(b, port, host, d)), close: () => s.close() }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 6000) { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(20); } throw new Error('timed out waiting'); }

// A stand-in for the logbook sites. handlers[path](req) returns [status, body].
async function mockServer(handlers) {
  const calls = [];
  const srv = http.createServer((req, res) => {
    const c = [];
    req.on('data', (d) => c.push(d));
    req.on('end', () => {
      const r = { path: req.url, method: req.method, headers: req.headers, body: Buffer.concat(c).toString() };
      calls.push(r);
      const [code, body] = (handlers[req.url] || (() => [404, 'nope']))(r);
      res.writeHead(code); res.end(body);
    });
  });
  await new Promise((d) => srv.listen(0, '127.0.0.1', d));
  return { calls, base: `http://127.0.0.1:${srv.address().port}`, close: () => { srv.closeAllConnections(); srv.close(); }, handlers, to: (p) => calls.filter((c) => c.path === p) };
}
// A stand-in for the PSK Reporter feed: enough MQTT to accept a listener and send it matching spots.
async function mockFeed() {
  const { Reader, packet } = require('../src/psk');
  const net = require('node:net');
  let line = Promise.resolve();
  const out = { clients: [], ids: [], subs: new Set(), refuse: false };
  const fits = (t, topic) => { const a = t.split('/'); const b = topic.split('/'); return a.every((x, i) => x === '#' || x === '+' || x === b[i]); };
  const strings = (b, i, extra) => { const r = []; while (i < b.length) { const n = b.readUInt16BE(i); r.push(b.toString('utf8', i + 2, i + 2 + n)); i += 2 + n + extra; } return r; };
  const srv = net.createServer((s) => {
    out.clients.push(s); s.on('error', () => {}); s.on('close', () => { out.clients = out.clients.filter((x) => x !== s); if (!out.clients.length) out.subs.clear(); });
    const rd = new Reader((first, b) => {
      if (first === 0x10) { out.ids.push(strings(b, 10, 0)[0]); s.write(packet(0x20, Buffer.from([0, out.refuse ? 5 : 0]))); }
      if (first === 0x82) { const l = strings(b, 2, 1); l.forEach((t) => out.subs.add(t)); s.write(packet(0x90, b.subarray(0, 2), Buffer.alloc(l.length))); }
      if (first === 0xa2) { strings(b, 2, 0).forEach((t) => out.subs.delete(t)); s.write(packet(0xb0, b.subarray(0, 2))); }
      if (first === 0xc0) s.write(packet(0xd0));
    });
    s.on('data', (d) => rd.push(d));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  out.url = `mqtt://127.0.0.1:${srv.address().port}`;
  // Sent in two pieces, as can happen on a real network.
  out.spot = (j) => { const dot = (c) => c.replace(/\//g, '.'); const topic = `pskr/filter/v2/${j.b}/${j.md}/${dot(j.sc)}/${dot(j.rc)}/${j.sl.slice(0, 4)}/${j.rl.slice(0, 4)}/${j.sa}/${j.ra}`;
    const n = [...out.subs].filter((t) => fits(t, topic)).length; const t = Buffer.from(topic); const l = Buffer.alloc(2); l.writeUInt16BE(t.length);
    const p = packet(0x30, l, t, Buffer.from(JSON.stringify(j)));
    for (let i = 0; i < n; i++) for (const c of out.clients) line = line.then(() => { c.write(p.subarray(0, 40)); return sleep(5); }).then(() => c.write(p.subarray(40)));
    return n; };
  out.close = () => { out.clients.forEach((c) => c.destroy()); srv.close(); };
  return out;
}

module.exports = { W, status, decodeMsg, logged, loggedAdif, adifText, udp, sleep, until, mockServer, mockFeed };
