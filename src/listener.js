'use strict';
// UDP side: listens for JTDX/WSJT-X, and passes traffic on to other programs in both directions.
const dgram = require('node:dgram');
const { EventEmitter } = require('node:events');
const { peekType, TYPE } = require('./wsjtx');

const isMulticast = (ip) => { const a = Number(String(ip).split('.')[0]); return a >= 224 && a <= 239; };
const isLocal = (h) => /^(127\.\d+\.\d+\.\d+|localhost|0\.0\.0\.0|::1)$/i.test(h);

function parseTargets(text) {
  const targets = [];
  const bad = [];
  for (const line of String(text || '').split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean)) {
    const m = /^(?:([A-Za-z0-9.-]+):)?(\d{1,5})$/.exec(line);
    const port = m ? Number(m[2]) : 0;
    if (!m || port < 1 || port > 65535) bad.push(line);
    else targets.push({ host: m[1] || '127.0.0.1', port });
  }
  return { targets, bad };
}

class Listener extends EventEmitter {
  constructor() { super(); this.sockets = []; this.relays = new Map(); this.status = []; }

  async start(cfg) {
    await this.stop();
    this.cfg = cfg;
    this.targets = parseTargets(cfg.forward).targets;
    this.sweeper = setInterval(() => this.sweep(), 60000);
    this.sweeper.unref();
    const jobs = [this.open(Number(cfg.port), cfg)];
    if (cfg.port2 && Number(cfg.port2) !== Number(cfg.port)) jobs.push(this.open(Number(cfg.port2), { ...cfg, multicast: '' }));
    this.status = await Promise.all(jobs);
    return this.status;
  }

  open(port, cfg) {
    const group = String(cfg.multicast || '').trim();
    const multi = group && isMulticast(group);
    return new Promise((resolve) => {
      // Sharing the port only works for multicast. With ordinary UDP, Windows would hand each
      // message to just one of the programs, so a clear "port in use" is better.
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: !!multi });
      let up = false;
      sock.on('error', (err) => {
        if (!up) { try { sock.close(); } catch { /* not open */ } resolve({ port, ok: false, code: err.code, error: explain(err, port) }); }
        else if (err.code !== 'ECONNRESET') this.emit('problem', `Port ${port}: ${err.message}`);
      });
      sock.on('message', (buf, from) => this.onMessage(sock, port, buf, from));
      const host = multi || cfg.network ? '0.0.0.0' : '127.0.0.1';
      sock.bind({ port, address: host, exclusive: !multi }, () => {
        up = true;
        if (multi) {
          let joined = 0;
          for (const ip of ['127.0.0.1', undefined]) { try { sock.addMembership(group, ip); joined++; } catch { /* try the next interface */ } }
          if (!joined) { sock.close(); resolve({ port, ok: false, code: 'MULTICAST', error: `Could not join multicast group ${group}.` }); return; }
        }
        this.sockets.push(sock);
        resolve({ port, ok: true, multicast: multi ? group : '' });
      });
    });
  }

  onMessage(sock, port, buf, from) {
    this.emit('message', buf, from);
    const type = peekType(buf);
    if (type < 0) return;
    if (this.cfg.forwardHoldQsos && (type === TYPE.QSO_LOGGED || type === TYPE.LOGGED_ADIF)) return;
    for (const t of this.targets) {
      if (isLocal(t.host) && (t.port === Number(this.cfg.port) || t.port === Number(this.cfg.port2))) continue; // would loop
      const key = `${from.address}:${from.port}>${t.host}:${t.port}`;
      let r = this.relays.get(key);
      if (!r) {
        // One socket per sender and target, so replies (click to call and so on) find their way back.
        const s = dgram.createSocket('udp4');
        s.on('error', () => {});
        s.on('message', (reply, rf) => {
          if (rf.port === t.port && peekType(reply) >= 0) { try { sock.send(reply, from.port, from.address, () => {}); } catch { /* closing */ } }
        });
        r = { s, at: 0 };
        this.relays.set(key, r);
      }
      r.at = Date.now();
      r.s.send(buf, t.port, t.host, () => {});
    }
  }

  sweep() {
    for (const [k, r] of this.relays) if (Date.now() - r.at > 300000) { r.s.close(); this.relays.delete(k); }
  }

  async stop() {
    clearInterval(this.sweeper);
    for (const r of this.relays.values()) r.s.close();
    this.relays.clear();
    const open = this.sockets;
    this.sockets = [];
    await Promise.all(open.map((s) => new Promise((d) => s.close(d))));
  }
}

function explain(err, port) {
  if (err.code === 'EADDRINUSE') return `Another program is already using port ${port}. Close it, or give the two programs different ports.`;
  if (err.code === 'EACCES') return `Windows would not allow port ${port}. Choose another port.`;
  return err.message;
}

module.exports = { Listener, parseTargets };
