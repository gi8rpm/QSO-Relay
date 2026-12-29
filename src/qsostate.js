'use strict';
// Follows one QSO from what JTDX/WSJT-X reports: who is selected, whether we are sending, and what they sent back.
const { baseCall } = require('./callbook');

const REPORT = /^(R)?([+-]\d{2})$/;
// 5 -> +05, -7 -> -07
const nice = (r) => { const m = /^([+-]?)(\d{1,2})$/.exec(String(r || '').trim()); return m ? `${m[1] || '+'}${m[2].padStart(2, '0')}` : ''; };
const clean = (m) => String(m || '').replace(/[<>;]/g, ' ').trim().split(/\s+/).filter(Boolean);

class QsoTracker {
  constructor() { this.q = null; this.me = ''; this.tx = { enabled: false, on: false, watchdog: false }; this.cq = false; this.caller = null; }

  status(m, now = Date.now()) {
    this.me = m.deCall || this.me;
    this.tx = { enabled: !!m.txEnabled, on: !!m.transmitting, watchdog: !!m.watchdog };
    const call = String(m.dxCall || '').trim().toUpperCase();
    if (!call) { if (this.q && !this.q.logged) this.q = null; } else if (!this.q || this.q.call !== call) this.q = { call, at: now, called: false, mine: '', theirs: '', their: null, phase: 0, logged: 0, id: '' };
    if (this.caller && (this.caller.call === call || now - this.caller.at > 120000)) this.caller = null;
    const msg = clean(m.txMessage); // only WSJT-X sends this
    this.cq = msg.length ? msg[0] === 'CQ' : !call;
    if (this.q && this.q.call === call && m.transmitting && !(msg.length && msg[0] === 'CQ')) {
      this.q.called = true;
      const mine = nice(m.report);
      if (mine && this.q.phase >= 1) this.q.mine = mine;
    }
  }

  decode(message, snr, now = Date.now()) {
    const [to, from, ...rest] = clean(message);
    if (!from || !this.me) return false;
    const mine = baseCall(to) === baseCall(this.me);
    const q = this.q;
    if (q && baseCall(from) === baseCall(q.call)) {
      const word = rest[0] || '';
      const r = REPORT.exec(word);
      q.heardAt = now; q.snr = snr;
      if (/^(CQ|QRZ)$/.test(to)) { q.their = { kind: 'cq' }; return true; }
      if (!mine) { q.their = { kind: 'other', to }; return true; }
      if (r) { q.theirs = r[2]; q.their = { kind: r[1] ? 'roger' : 'report' }; q.phase = Math.max(q.phase, 2); }
      else if (/^(RRR|RR73)$/.test(word)) { q.their = { kind: 'rr73', word }; q.phase = 3; }
      else if (word === '73') { q.their = { kind: '73' }; q.phase = 3; }
      else { q.their = { kind: 'answer' }; q.phase = Math.max(q.phase, 1); }
      if (q.phase >= 1) q.called = true;
      return true;
    }
    if (q && to === 'CQ' && rest.concat(from).some((w) => baseCall(w) === baseCall(q.call))) { q.their = { kind: 'cq' }; q.heardAt = now; return true; }
    if (mine && /\d/.test(from)) { this.caller = { call: from, at: now, snr }; return true; }
    return false;
  }

  logged(call, id, now = Date.now()) {
    if (!this.q || this.q.call !== call) this.q = { call, at: now, called: true, mine: '', theirs: '', their: null, phase: 3 };
    Object.assign(this.q, { logged: now, id });
  }

  view() {
    const q = this.q;
    const base = { tx: this.tx, caller: this.caller ? this.caller.call : '', call: '', text: '', steps: [] };
    if (!q) return { ...base, text: this.tx.watchdog ? 'JTDX or WSJT-X stopped sending: its Tx watchdog ran out' : this.tx.enabled || this.tx.on ? 'Calling CQ' : 'No station selected' };
    const c = q.call;
    const t = q.their && q.their.kind;
    const text = q.logged ? 'Logged'
      : t === 'rr73' || t === '73' ? `They sent ${t === '73' ? '73' : q.their.word}. Ready to log`
        : t === 'roger' ? `They have your report and gave you ${q.theirs}`
          : t === 'report' ? `They gave you ${q.theirs}`
            : t === 'answer' ? 'They answered you'
              : t === 'other' ? `They are working ${q.their.to}`
                : this.cq && this.tx.enabled ? 'Calling CQ'
                  : q.called && this.tx.enabled ? 'Calling, no reply yet'
                    : t === 'cq' ? 'They are calling CQ' : q.called ? 'Called, no reply. Tx is off' : 'Selected';
    const steps = [['Called', q.called], ['Report', q.phase >= 2], ['RR73', q.phase >= 3], ['Logged', !!q.logged]];
    // Anything skipped (a QSO logged by hand, say) is shown as done once a later step is.
    const lastDone = steps.map((s) => !!s[1]).lastIndexOf(true);
    return { ...base, call: c, text, sent: q.mine, rcvd: q.theirs, logged: q.logged, id: q.id, steps: steps.map(([name, d], i) => ({ name, done: !!d || i < lastDone })) };
  }
}

module.exports = { QsoTracker };
