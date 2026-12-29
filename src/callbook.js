'use strict';
// Callsign lookup: QRZ's XML service first, then HamQTH if a key for it is saved.
const QRZ_XML = 'https://xmldata.qrz.com/xml/current/';
const HAMQTH = 'https://www.hamqth.com/api/v2/callbook/';
const DAY = 86400000;

const VALID = /^(?=.*\d)(?=.*[A-Z])[A-Z0-9/]{3,16}$/;
// F/GI8RPM/P -> GI8RPM
function baseCall(call) {
  const parts = String(call || '').toUpperCase().split('/').filter((p) => /\d/.test(p) && /[A-Z]/.test(p));
  return parts.sort((a, b) => b.length - a.length)[0] || String(call || '').toUpperCase();
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] !== '#') return ENT[e.toLowerCase()] ?? m;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
});
function section(xml, tag) {
  const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(xml);
  if (!m) return null;
  const o = {};
  for (const x of m[1].matchAll(/<([A-Za-z_][\w]*)\b[^>]*>([^<]*)<\/\1>/g)) o[x[1].toLowerCase()] = unescapeXml(x[2]).trim();
  return o;
}

const txt = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
const flag = (v) => (v === true || /^(1|y|yes)$/i.test(txt(v)) ? true : v === false || /^(0|n|no)$/i.test(txt(v)) ? false : null);

function fromQrz(c) {
  return { call: c.call, name: c.name_fmt || [c.fname, c.name].filter(Boolean).join(' '), street: c.addr1, town: c.addr2, state: c.state, zip: c.zip, country: c.country || c.land, dxcc: c.dxcc, grid: c.grid, lat: c.lat, lon: c.lon,
    cq: c.cqzone, itu: c.ituzone, iota: c.iota, email: c.email, manager: c.qslmgr, licence: c.class, lotw: flag(c.lotw), eqsl: flag(c.eqsl), card: flag(c.mqsl), image: c.image, source: 'QRZ' };
}
function fromHamqth(j) {
  const c = j && typeof j.callbook === 'object' && j.callbook ? j.callbook : j || {};
  const l = c.location || {}; const q = c.qsl || {}; const a = c.address && typeof c.address === 'object' ? c.address : {};
  return { call: txt(c.callsign).toUpperCase(), name: txt(c.name) || txt(a.name) || txt(c.nick), street: txt(a.street1) || txt(a.street), town: txt(c.qth) || txt(a.city), zip: txt(a.zip), country: txt(c.country), dxcc: txt(c.dxcc) || txt(c.dxcc && c.dxcc.id), grid: txt(l.grid), lat: txt(l.lat), lon: txt(l.lon),
    cq: txt(c.cq), itu: txt(c.itu), iota: txt(c.iota), email: txt(c.email), manager: txt(q.via), lotw: flag(q.lotw), eqsl: flag(q.eqsl), card: flag(q.bureau) || flag(q.direct), image: txt(c.picture) || txt(c.picture && c.picture.url), source: 'HamQTH' };
}
function tidyInfo(i) {
  const o = {};
  for (const [k, v] of Object.entries(i)) if (v !== '' && v !== undefined && v !== null) o[k] = v;
  if (o.grid && !/^[A-R]{2}\d{2}/i.test(o.grid)) delete o.grid;
  return o;
}

function gridPoint(g) {
  const u = String(g || '').toUpperCase();
  if (!/^[A-R]{2}\d{2}/.test(u)) return null;
  let lon = (u.charCodeAt(0) - 65) * 20 - 180 + Number(u[2]) * 2;
  let lat = (u.charCodeAt(1) - 65) * 10 - 90 + Number(u[3]);
  if (/^.{4}[A-X]{2}/.test(u)) { lon += (u.charCodeAt(4) - 65) / 12 + 1 / 24; lat += (u.charCodeAt(5) - 65) / 24 + 1 / 48; } else { lon += 1; lat += 0.5; }
  return [lat, lon];
}
function path(from, to) {
  if (!from || !to) return null;
  const r = Math.PI / 180;
  const [a, b, c, d] = [from[0] * r, from[1] * r, to[0] * r, to[1] * r];
  const h = Math.sin((c - a) / 2) ** 2 + Math.cos(a) * Math.cos(c) * Math.sin((d - b) / 2) ** 2;
  const km = 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
  const deg = (Math.atan2(Math.sin(d - b) * Math.cos(c), Math.cos(a) * Math.sin(c) - Math.sin(a) * Math.cos(c) * Math.cos(d - b)) / r + 360) % 360;
  return { km: Math.round(km), deg: Math.round(deg) % 360 };
}

class Callbook {
  // conf() returns {user, pass, hamqth}; it is read each time so changed settings apply at once.
  constructor({ fetch, conf, agent, urls = {} }) { Object.assign(this, { fetch, conf, agent, urls }); this.cache = new Map(); this.reset(); }
  reset() { this.twice = false; this.session = null; this.loginJob = null; this.stop = null; this.cache.clear(); }

  async get(url, opts = {}) {
    const res = await this.fetch(url, { ...opts, headers: { 'User-Agent': this.agent(), ...(opts.headers || {}) }, signal: AbortSignal.timeout(15000) });
    const buf = await res.arrayBuffer();
    let text = new TextDecoder().decode(buf);
    const enc = /^<\?xml[^>]*encoding="([^"]+)"/i.exec(text);
    if (enc && !/^utf-?8$/i.test(enc[1])) { try { text = new TextDecoder(enc[1]).decode(buf); } catch { /* keep the first reading */ } }
    return { status: res.status, text };
  }
  async xml(params) {
    const { status, text } = await this.get(this.urls.qrzxml || QRZ_XML, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() });
    if (status !== 200) throw new Error(`QRZ replied with error ${status}`);
    const session = section(text, 'Session');
    if (!session) throw new Error('QRZ sent a reply that could not be read');
    return { session, call: section(text, 'Callsign') };
  }
  // QRZ asks programs to log in once and keep the key, so everything shares one login.
  login() {
    if (!this.loginJob) {
      this.loginJob = (async () => {
        const c = this.conf();
        const wrong = (s) => !s.key && /password|username/i.test(s.error || '');
        const enter = async (twice) => (await this.xml({ username: c.user, password: twice ? encodeURIComponent(c.pass) : c.pass, agent: this.agent() })).session;
        let session = await enter(this.twice);
        // QRZ's lookup service is reported to decode passwords twice, which spoils ones with symbols such as %
        // or +. Try once more in that form. Never more than that: QRZ blocks programs that keep failing.
        if (wrong(session) && !this.twice && encodeURIComponent(c.pass) !== c.pass) { session = await enter(true); this.twice = !!session.key; }
        if (!session.key) {
          const why = session.error || 'no reason given';
          this.stop = { until: Date.now() + (/refused/i.test(why) ? DAY : 10 * 365 * DAY), why: /password|username/i.test(why) ? `QRZ did not accept your username and password (its reply was "${why}"). See Callsign lookup in Settings for what to try` : `QRZ refused the login: ${why}` };
          throw new Error(this.stop.why);
        }
        this.session = session;
      })().finally(() => { this.loginJob = null; });
    }
    return this.loginJob;
  }
  async qrz(call) {
    if (this.stop && Date.now() < this.stop.until) throw new Error(this.stop.why);
    for (let round = 0; round < 2; round++) {
      if (!this.session) await this.login();
      const { session, call: c } = await this.xml({ s: this.session.key, callsign: call });
      if (c && c.call) return { ...tidyInfo(fromQrz(c)), limited: /subscription is required/i.test(session.message || '') || undefined };
      if (/not found/i.test(session.error || '')) return null;
      if (/session|key/i.test(session.error || '') || !session.key) { this.session = null; continue; }
      throw new Error(session.error ? `QRZ: ${session.error}` : 'QRZ sent no details');
    }
    throw new Error('QRZ kept ending the session');
  }
  async hamqth(call) {
    const { status, text } = await this.get(`${this.urls.callbook || HAMQTH}${encodeURIComponent(call)}?app=QSORelay`, { headers: { Authorization: `Bearer ${this.conf().hamqth}`, Accept: 'application/json' } });
    if (status === 404) return null;
    if (status === 401 || status === 403) throw new Error('HamQTH did not accept the API key');
    if (status !== 200) throw new Error(`HamQTH replied with error ${status}`);
    const i = tidyInfo(fromHamqth(JSON.parse(text)));
    return i.call ? i : null;
  }

  // Returns {info} or {error} or {none:true} or {setup:true}
  async lookup(raw) {
    const call = String(raw || '').trim().toUpperCase();
    const c = this.conf();
    const order = [c.user && c.pass && 'qrz', c.hamqth && 'hamqth'].filter(Boolean);
    if (!order.length) return { setup: true };
    const hit = this.cache.get(call);
    if (hit && Date.now() - hit.at < DAY) return hit.r;
    const problems = [];
    for (const who of order) {
      try {
        let info = await this[who](call);
        if (!info && baseCall(call) !== call) info = await this[who](baseCall(call));
        if (info) {
          const r = { info };
          this.cache.set(call, { at: Date.now(), r });
          if (this.cache.size > 500) this.cache.delete(this.cache.keys().next().value);
          return r;
        }
      } catch (e) { problems.push(e.name === 'TimeoutError' ? `${who === 'qrz' ? 'QRZ' : 'HamQTH'} took too long to reply` : e.message); }
    }
    return problems.length ? { error: problems.join('. ') } : { none: true };
  }

  // Station photo as a data address, so the window itself never contacts another site.
  async photo(url) {
    if (!/^https:\/\//i.test(url || '') && !this.urls.qrzxml) return '';
    try {
      const res = await this.fetch(url, { headers: { 'User-Agent': this.agent() }, signal: AbortSignal.timeout(15000) });
      const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!res.ok || !/^image\/(jpeg|png|gif|webp)$/.test(type) || Number(res.headers.get('content-length') || 0) > 6e6) return '';
      const buf = Buffer.from(await res.arrayBuffer());
      return buf.length > 6e6 ? '' : `data:${type};base64,${buf.toString('base64')}`;
    } catch { return ''; }
  }
}

module.exports = { Callbook, baseCall, VALID, gridPoint, path, section };
