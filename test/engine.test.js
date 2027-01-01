'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dgram = require('node:dgram');
const { Engine } = require('../src/engine');
const adif = require('../src/adif');
const profiles = require('../src/profiles');
const wsjtx = require('../src/wsjtx');
const h = require('./helpers');

let nextPort = 24000 + (process.pid % 1000);
async function rig(t, { services = {}, handlers = {}, settings = {}, gapScale = 0.001, dir, psk = 'mqtt://127.0.0.1:9' } = {}) {
  const srv = await h.mockServer(handlers);
  const d = dir || fs.mkdtempSync(path.join(os.tmpdir(), 'relay-'));
  const port = ++nextPort;
  const urls = Object.fromEntries(['qrz', 'eqsl', 'qrzcq', 'clublog', 'hrdlog', 'hamqth', 'qo100dx', 'qrzxml', 'callbook', 'clublogmany'].map((k) => [k, `${srv.base}/${k}`]));
  urls.psk = psk; // never the real feed
  const crypt = { enc: (s) => `x:${Buffer.from(s).toString('base64')}`, dec: (s) => Buffer.from(s.slice(2), 'base64').toString() };
  const mk = () => new Engine({ dataDir: path.join(d, 'data'), logDir: path.join(d, 'log'), programDir: path.join(d, 'prog'), urls, crypt, gapScale, mergeMs: 120 });
  const e = mk();
  const notices = [];
  e.on('notice', (n) => notices.push(n));
  await e.start();
  await e.saveSettings({ port, pskAuto: false, ...settings });
  for (const [id, values] of Object.entries(services)) assert.deepEqual(e.saveService(id, { enabled: true, values: { ...values, ...(id === 'wavelog' ? { base: `${srv.base}/wl` } : {}) } }).errors, []);
  const u = h.udp();
  t.after(async () => { u.close(); await e.stop(); srv.close(); });
  return { e, srv, port, u, notices, d, mk, useSat: () => e.setActive(e.settings.profiles[0].id) };
}
const adi = (body) => adif.parse(new URLSearchParams(body).get('ADIF') || new URLSearchParams(body).get('adif') || new URLSearchParams(body).get('ADIFData'))[0];
const okQrz = () => [200, 'RESULT=OK&LOGID=130877825&COUNT=1'];

test('JTDX QSO on a 70cm IF reaches QRZ as QO-100 on 13cm, once', async (t) => {
  const r = await rig(t, { services: { qrz: { key: 'K-1' } }, handlers: { '/qrz': okQrz } });
  r.useSat();
  await r.u.send(h.status(432040000), r.port);
  await r.u.send(h.logged({ call: 'DL1ABC' }), r.port);
  await r.u.send(h.loggedAdif({ call: 'DL1ABC' }), r.port);
  await r.u.send(Buffer.from(h.adifText({ call: 'DL1ABC' })), r.port); // JTDX secondary broadcast
  await h.until(() => r.e.log()[0]?.sends.qrz.state === 'sent');
  await h.sleep(300);
  assert.equal(r.e.log().length, 1);
  assert.equal(r.srv.calls.length, 1);
  const p = new URLSearchParams(r.srv.calls[0].body);
  assert.equal(p.get('KEY'), 'K-1');
  assert.equal(p.get('ACTION'), 'INSERT');
  assert.match(r.srv.calls[0].headers['user-agent'], /^QSORelay\/1\.0\.0 \(M0XYZ\)$/);
  const f = adi(r.srv.calls[0].body);
  assert.deepEqual(
    [f.CALL, f.BAND, f.FREQ, f.BAND_RX, f.FREQ_RX, f.MODE, f.PROP_MODE, f.SAT_NAME, f.SAT_MODE, f.QSO_DATE, f.TIME_ON, f.TIME_OFF, f.STATION_CALLSIGN],
    ['DL1ABC', '13cm', '2400.040', '3cm', '10489.540', 'FT8', 'SAT', 'QO-100', 'SX', '20261228', '180015', '180130', 'M0XYZ']);
  assert.ok(!r.srv.calls[0].body.includes('432'));
  const file = adif.parse(fs.readFileSync(r.e.adiFile, 'utf8'));
  assert.equal(file.length, 1);
  assert.equal(file[0].SAT_NAME, 'QO-100');
});

test('HF QSO is untouched while a satellite setup is selected', async (t) => {
  const r = await rig(t);
  r.useSat();
  await r.u.send(h.logged({ call: 'K1ABC', hz: 14074000 }), r.port);
  await h.until(() => r.e.log().length);
  const f = r.e.log()[0].fields;
  assert.equal(f.BAND, '20m'); assert.equal(f.FREQ, '14.074'); assert.equal(f.SAT_NAME, undefined); assert.equal(r.e.log()[0].setup, '');
});

test('real frequency already set in JTDX still gets satellite details', () => {
  const p = profiles.PRESETS[0];
  assert.equal(profiles.apply({ CALL: 'A', FREQ: '2400.045', BAND: '13cm' }, p).fields.FREQ_RX, '10489.545');
  const f = profiles.apply({ CALL: 'A', FREQ: '10489.545', BAND: '3cm' }, p).fields;
  assert.equal(f.FREQ, '2400.045'); assert.equal(f.BAND, '13cm'); assert.equal(f.SAT_NAME, 'QO-100');
});

test('band-only setup drops the IF frequency; mode override; end time option', () => {
  const p = { ifFrom: 430, ifTo: 440, dial: 432, name: 'x', band: '23cm', mode: 'FT4' };
  const { fields } = profiles.apply({ CALL: 'A', FREQ: '432.1', BAND: '70cm', MODE: 'FT8', QSO_DATE: '20261228', TIME_ON: '235950', QSO_DATE_OFF: '20261229', TIME_OFF: '000100' }, p, { timeOn: 'end' });
  assert.deepEqual([fields.BAND, fields.FREQ, fields.MODE, fields.SUBMODE, fields.QSO_DATE, fields.TIME_ON], ['23cm', undefined, 'MFSK', 'FT4', '20261229', '000100']);
});

test('FT4 merges across both message formats and same call later is a new QSO', async (t) => {
  const r = await rig(t);
  await r.u.send(h.logged({ call: 'F5AAA', mode: 'FT4' }), r.port);
  await r.u.send(h.loggedAdif({ call: 'F5AAA', mode: 'FT4' }), r.port);
  await h.until(() => r.e.log().length === 1);
  await r.u.send(h.loggedAdif({ call: 'F5AAA', mode: 'FT4' }), r.port); // late repeat
  await h.sleep(300);
  assert.equal(r.e.log().length, 1);
  await r.u.send(h.logged({ call: 'F5AAA', mode: 'FT4', on: '2026-12-28T19:00:00Z', off: '2026-12-28T19:01:00Z' }), r.port);
  await h.until(() => r.e.log().length === 2);
  assert.equal(r.e.log()[0].fields.SUBMODE, 'FT4');
});

test('every service: request format and success', async (t) => {
  const r = await rig(t, {
    services: { qrz: { key: 'k' }, eqsl: { user: 'M0XYZ', pass: 'p&s' }, qrzcq: { call: 'M0XYZ', key: 'q' }, clublog: { email: 'a@b.c', pass: 'ap', call: 'M0XYZ', api: 'z' }, hrdlog: { call: 'M0XYZ', code: 'c' }, hamqth: { key: 'hqk_1' }, wavelog: { key: 'w', station: '2' }, qo100dx: { key: 'c1' } },
    handlers: {
      '/qrz': okQrz,
      '/eqsl': () => [200, '<HTML>Information: Received 300 bytes<BR>Result: 1 out of 1 records added<BR></HTML>'],
      '/qrzcq': () => [200, '{"status":"OK","message":"DATA_QUEUED"}'],
      '/clublog': () => [200, 'QSO OK'], '/hrdlog': () => [200, '<?xml version="1.0"?><HrdLog><NewEntry><insert>1</insert><id>5</id></NewEntry></HrdLog>'],
      '/hamqth': () => [201, '{"call":"DL1ABC"}'], '/wl/api/qso': () => [201, '{"status":"created","messages":[]}'], '/qo100dx': () => [200, ''],
    },
  });
  r.useSat();
  await r.u.send(h.logged({ call: 'DL1ABC' }), r.port);
  await h.until(() => r.e.log()[0] && Object.values(r.e.log()[0].sends).every((s) => s.state === 'sent'));
  assert.equal(Object.keys(r.e.log()[0].sends).length, 8);
  const eq = r.srv.to('/eqsl')[0];
  assert.match(eq.headers['content-type'], /multipart\/form-data/);
  assert.match(eq.body, /name="EQSL_PSWD"\r\n\r\np&s\r\n/);
  assert.match(eq.body, /name="Filename"; filename="qso\.adi"/);
  assert.match(eq.body, /<SAT_MODE:2>SX/);
  const cq = JSON.parse(r.srv.to('/qrzcq')[0].body);
  assert.deepEqual(cq.auth, { call: 'M0XYZ', key: 'q' });
  assert.equal(adif.parse(cq.data.adif)[0].BAND, '13cm');
  const cl = new URLSearchParams(r.srv.to('/clublog')[0].body);
  assert.deepEqual([cl.get('email'), cl.get('password'), cl.get('callsign'), cl.get('api')], ['a@b.c', 'ap', 'M0XYZ', 'z']);
  assert.match(cl.get('adif'), /<EOR>$/);
  assert.equal(JSON.parse(r.srv.to('/hamqth')[0].body).qso.sat_name, 'QO-100');
  assert.equal(r.srv.to('/hamqth')[0].headers.authorization, 'Bearer hqk_1');
  assert.equal(JSON.parse(r.srv.to('/wl/api/qso')[0].body).station_profile_id, '2');
  assert.equal(r.srv.to('/qo100dx')[0].headers['x-api-key'], 'c1');
  // stored secrets are not readable in the settings file, nor sent to the window
  assert.ok(!fs.readFileSync(r.e.settingsFile, 'utf8').includes('p&s'));
  assert.ok(!JSON.stringify(r.e.state()).includes('p&s') && r.e.state().services.eqsl.has.pass);
});

test('duplicates count as done, bad records as failed', async (t) => {
  const r = await rig(t, {
    services: { qrz: { key: 'k' }, eqsl: { user: 'u', pass: 'p' }, clublog: { email: 'e', pass: 'p', call: 'c', api: 'a' } },
    handlers: { '/qrz': () => [200, 'STATUS=FAIL&RESULT=FAIL&REASON=Unable to add QSO to database: duplicate&EXTENDED='], '/eqsl': () => [200, 'Warning: Y=2026 M=12 D=28 DL1ABC 13CM FT8 Bad record: Duplicate<BR>Result: 0 out of 1 records added'], '/clublog': () => [400, 'QSO Rejected: bad date'] },
  });
  await r.u.send(h.logged({ call: 'DL1ABC' }), r.port);
  await h.until(() => r.e.log()[0] && Object.values(r.e.log()[0].sends).every((s) => !['pending', 'sending'].includes(s.state)));
  const s = r.e.log()[0].sends;
  assert.deepEqual([s.qrz.state, s.eqsl.state, s.clublog.state], ['dup', 'dup', 'failed']);
});

test('Club Log 403 stops sending until the details are saved again', async (t) => {
  let good = false;
  const r = await rig(t, { services: { clublog: { email: 'e', pass: 'p', call: 'c', api: 'a' } }, handlers: { '/clublog': () => (good ? [200, 'QSO OK'] : [403, 'Invalid login']) } });
  await r.u.send(h.logged({ call: 'DL1ABC' }), r.port);
  await r.u.send(h.logged({ call: 'DL2ABC' }), r.port);
  await h.until(() => r.e.settings.services.clublog.paused);
  await h.sleep(900);
  assert.equal(r.srv.calls.length, 1);
  assert.ok(r.notices.some((n) => /paused/.test(n.text)));
  good = true;
  r.e.saveService('clublog', { enabled: true, values: { pass: 'new' } });
  await h.until(() => r.e.log().every((q) => q.sends.clublog.state === 'sent'));
  assert.equal(r.srv.calls.length, 3);
});

test('outage is retried, and waiting QSOs survive a restart', async (t) => {
  let down = true;
  const r = await rig(t, { services: { qrz: { key: 'k' } }, handlers: { '/qrz': () => (down ? [503, 'busy'] : okQrz()) }, gapScale: 0.01 });
  await r.u.send(h.logged({ call: 'DL1ABC' }), r.port);
  await h.until(() => r.srv.calls.length >= 2);
  await r.e.stop();
  down = false;
  const e2 = r.mk();
  await e2.start();
  t.after(() => e2.stop());
  await h.until(() => e2.log()[0].sends.qrz.state === 'sent');
  assert.equal(e2.log().length, 1);
});

test('correcting a sent QSO replaces it on QRZ', async (t) => {
  const r = await rig(t, { services: { qrz: { key: 'k' } }, handlers: { '/qrz': okQrz } });
  await r.u.send(h.logged({ call: 'DL1ABC' }), r.port); // forgot to choose the satellite
  const q = await h.until(() => r.e.log()[0]?.sends.qrz.state === 'sent' && r.e.log()[0]);
  assert.equal(adi(r.srv.calls[0].body).BAND, '70cm');
  assert.deepEqual(r.e.editQso(q.id, { FREQ: '2400.04', FREQ_RX: '10489.54', SAT_NAME: 'QO-100', SAT_MODE: 'SX' }, ['qrz']).errors, []);
  await h.until(() => r.srv.calls.length === 3 && q.sends.qrz.state === 'sent');
  assert.equal(new URLSearchParams(r.srv.calls[1].body).get('ACTION'), 'DELETE');
  assert.equal(new URLSearchParams(r.srv.calls[1].body).get('LOGIDS'), '130877825');
  const f = adi(r.srv.calls[2].body);
  assert.deepEqual([f.BAND, f.BAND_RX, f.PROP_MODE, f.SAT_NAME], ['13cm', '3cm', 'SAT', 'QO-100']);
  assert.match(fs.readFileSync(r.e.adiFile, 'utf8'), /<SAT_NAME:6>QO-100/);
  assert.ok(r.e.editQso(q.id, { TIME_ON: '2561' }).errors.length);
});

test('automatic sending off holds QSOs until told', async (t) => {
  const r = await rig(t, { services: { qrz: { key: 'k' } }, handlers: { '/qrz': okQrz } });
  r.e.setAutoSend(false);
  await r.u.send(h.logged({ call: 'DL1ABC' }), r.port);
  const q = await h.until(() => r.e.log()[0]);
  await h.sleep(700);
  assert.equal(r.srv.calls.length, 0);
  r.e.resend(q.id, ['qrz']);
  await h.until(() => q.sends.qrz.state === 'sent');
});

test('QRZCQ groups QSOs into one upload', async (t) => {
  const r = await rig(t, { services: { qrzcq: { call: 'M0XYZ', key: 'q' } }, handlers: { '/qrzcq': () => [200, '{"status":"OK","message":"DATA_QUEUED"}'] }, gapScale: 0.02 });
  for (const c of ['A1AA', 'B1BB', 'C1CC']) await r.u.send(h.logged({ call: c }), r.port);
  await h.until(() => r.e.log().length === 3 && r.e.log().every((q) => q.sends.qrzcq.state === 'sent'));
  assert.ok(r.srv.calls.length <= 2);
  assert.equal(r.srv.calls.flatMap((c) => adif.parse(JSON.parse(c.body).data.adif)).length, 3);
});

test('forwarding works both ways and holds back logged QSOs', async (t) => {
  const other = dgram.createSocket('udp4');
  const got = [];
  await new Promise((d) => other.bind(0, '127.0.0.1', d));
  other.on('message', (b, from) => { got.push(wsjtx.peekType(b)); if (got.length === 1) other.send(new h.W(4).str('reply').buf(), from.port, from.address); });
  t.after(() => other.close());
  const r = await rig(t, { settings: { forward: `127.0.0.1:${other.address().port}` } });
  const back = [];
  r.u.s.on('message', (b) => back.push(wsjtx.peekType(b)));
  await r.u.send(h.status(432040000), r.port);
  await h.until(() => back.length);
  await r.u.send(h.logged({ call: 'DL1ABC' }), r.port);
  await r.u.send(h.decodeMsg('CQ DL1ABC JN48'), r.port);
  await h.until(() => got.length === 2);
  assert.deepEqual(got, [1, 2]); assert.deepEqual(back, [4]);
  assert.equal(r.e.state().heard[0].grid, 'JN48');
});

test('port clash is explained; junk packets are ignored', async (t) => {
  const r = await rig(t);
  const e2 = r.mk(); e2.dataDir = path.join(r.d, 'two');
  t.after(() => e2.stop());
  await e2.start();
  await e2.saveSettings({ port: r.port });
  assert.equal(e2.listenStatus[0].ok, false);
  assert.match(e2.listenStatus[0].error, /already using port/);
  await r.u.send(Buffer.from('hello'), r.port);
  await r.u.send(h.logged({ call: 'DL1ABC' }).subarray(0, 60), r.port);
  await r.u.send(h.logged({ call: 'DL1ABC' }), r.port);
  await h.until(() => r.e.log().length === 1);
});

test('heard() ignores RR73 and hashed calls parse', () => {
  assert.equal(wsjtx.heard('DL1ABC G4XYZ RR73'), null);
  assert.deepEqual(wsjtx.heard('CQ DX G4XYZ IO91'), { call: 'G4XYZ', grid: 'IO91', cq: true });
});

// Answers FETCH the way QRZ does: escaped markers, raw & in values, ADIF last, FAIL when nothing is left.
function qrzBook(total, { onPage } = {}) {
  return (r) => {
    const p = new URLSearchParams(r.body);
    assert.equal(p.get('ACTION'), 'FETCH');
    const after = Number(/AFTERLOGID:(\d+)/.exec(p.get('OPTION'))[1]);
    if (onPage) { const x = onPage(after); if (x) return x; }
    const ids = [];
    for (let i = 1; i <= total && ids.length < 250; i++) if (i * 10 >= after) ids.push(i * 10);
    if (!ids.length) return [200, 'RESULT=FAIL&COUNT=0'];
    const tag = (k, v) => `&lt;${k}:${Buffer.byteLength(v)}&gt;${v}`;
    const rec = (id) => `${tag('call', `DL${id}A`)}${tag('comment', 'R&R + 73')}${tag('name', 'Jörg Müßigbrödt')}${tag('gridsquare', ['JN48aa', 'IO91', 'FN42'][id % 3])}${tag('band', id % 20 ? '13cm' : '20m')}${tag('mode', 'FT8')}${tag('qso_date', '20260101')}${tag('time_on', '1200')}${id % 20 ? tag('sat_name', 'QO-100') : ''}${tag('app_qrzlog_status', id % 30 ? 'N' : 'C')}${tag('app_qrzlog_logid', String(id))}&lt;eor&gt;\n`;
    return [200, `RESULT=OK&COUNT=${ids.length}&ADIF=${ids.map(rec).join('')}`];
  };
}
test('downloads the whole QRZ logbook page by page and keeps it', async (t) => {
  for (const total of [620, 500]) {
    const r = await rig(t, { services: { qrz: { key: 'k' } }, handlers: { '/qrz': qrzBook(total) } });
    const steps = [];
    r.e.on('book-progress', (n) => steps.push(n));
    assert.deepEqual(await r.e.downloadBook(), { count: total });
    assert.equal(r.srv.calls.length, 3);
    assert.equal(steps.at(-1), total === 500 ? 500 : 620);
    const q = r.e.book.qsos[0];
    assert.deepEqual(q, { call: 'DL10A', date: '20260101', time: '1200', band: '13cm', mode: 'FT8', grids: ['IO91'], sat: 'QO-100', id: 10, name: 'Jörg Müßigbrödt', comment: 'R&R + 73' });
    assert.equal(r.e.book.qsos.filter((x) => x.ok).length, Math.floor(total / 3));
    assert.equal(r.e.log().length, 0); // never mixed into the log or queued for upload
    const e2 = r.mk(); e2.load();
    assert.equal(e2.book.qsos.length, total);
  }
});
test('a failed or refused download leaves the old copy alone', async (t) => {
  let mode = 'ok';
  const r = await rig(t, { handlers: { '/qrz': qrzBook(300, { onPage: (a) => (mode === 'refused' ? [200, 'STATUS=AUTH&RESULT=AUTH&REASON=invalid api key'] : mode === 'dies' && a > 0 ? [502, 'bad gateway'] : mode === 'empty' ? [200, 'RESULT=FAIL&COUNT=0'] : null) }) } });
  assert.equal((await r.e.downloadBook()).needKey, true);
  r.e.saveService('qrz', { enabled: false, values: { key: 'k' } });
  assert.equal((await r.e.downloadBook()).count, 300);
  const again = () => r.e.downloadBook({ everything: true });
  mode = 'refused'; assert.match((await r.e.downloadBook()).error, /invalid api key/);
  mode = 'dies'; assert.match((await again()).error, /502.*Nothing was changed/);
  mode = 'empty'; assert.match((await again()).error, /no QSOs/);
  mode = 'ok'; const p = again(); r.e.stopBook(); assert.match((await p).error, /stopped/);
  assert.equal(r.e.book.qsos.length, 300);
});

test('built-in satellites: picked by id, right bands, dial kept, other bands left alone', async (t) => {
  const r = await rig(t);
  r.e.setActive('cat:rs44');
  await r.u.send(h.logged({ call: 'EA1AA', hz: 145965000, mode: 'FT4' }), r.port); // dial on the uplink
  await r.u.send(h.logged({ call: 'EA2AA', hz: 435640000, mode: 'FT4' }), r.port); // dial on the downlink
  await r.u.send(h.logged({ call: 'EA3AA', hz: 14074000 }), r.port);
  await h.until(() => r.e.log().length === 3);
  const pick = (c) => { const f = r.e.log().find((q) => q.fields.CALL === c).fields; return [f.BAND, f.FREQ, f.BAND_RX, f.FREQ_RX, f.SAT_NAME, f.SAT_MODE]; };
  assert.deepEqual(pick('EA1AA'), ['2m', '145.965', '70cm', undefined, 'RS-44', 'VU']);
  assert.deepEqual(pick('EA2AA'), ['2m', undefined, '70cm', '435.640', 'RS-44', 'VU']);
  assert.deepEqual(pick('EA3AA'), ['20m', '14.074', undefined, undefined, undefined, undefined]);
  r.e.setActive('cat:nope'); assert.equal(r.e.profile, null);
});
test('own satellite: saved, tidied, usable, survives a restart', async (t) => {
  const r = await rig(t);
  assert.ok(r.e.saveProfile({ direct: true, propMode: 'SAT', band: '2m' }).errors.length);
  assert.ok(r.e.saveProfile({ direct: true, propMode: 'SAT', satName: 'X-1' }).errors.length);
  const a = r.e.saveProfile({ direct: true, propMode: 'SAT', satName: 'rs44', band: '2m', bandRx: '70cm' });
  const b = r.e.saveProfile({ direct: true, propMode: 'SAT', satName: 'MySat-9', name: 'New bird', band: '23cm', bandRx: '13cm', satMode: 'ls' });
  assert.deepEqual([a.errors, b.errors], [[], []]);
  assert.equal(r.e.setup(a.id).name, 'RS-44');
  r.e.setActive(b.id);
  const e2 = r.mk(); e2.load();
  assert.equal(e2.profile.satName, 'MySat-9');
  const p = r.e.preview(r.e.setup(b.id));
  assert.deepEqual([p.after.BAND, p.after.BAND_RX, p.after.SAT_NAME, p.after.SAT_MODE, p.onLotw], ['23cm', '13cm', 'MySat-9', 'LS', false]);
  assert.equal(r.e.preview({ direct: true, propMode: 'SAT', satName: 'ISS', band: '2m' }).onLotw, true);
});
test('each logbook gets its own spelling', async (t) => {
  const sats = require('../src/satellites');
  assert.deepEqual([sats.spelled('lotw', 'ISS'), sats.spelled('lotw', 'TEVEL2-3'), sats.spelled('eqsl', 'ARISS'), sats.spelled('eqsl', 'RS-44')], ['ARISS', 'TEV2-3', 'ISS', 'RS-44']);
  assert.equal(sats.tidy('tevel2'), 'TEVEL2'); assert.equal(sats.tidy('qo 100'), 'QO-100');
  for (const c of sats.CATALOG) { assert.deepEqual(profiles.validate(c), []); assert.ok(sats.modeCode(c.band, c.bandRx), c.name); assert.equal(sats.tidy(c.satName), c.satName); }
  const r = await rig(t, { services: { qrz: { key: 'k' }, eqsl: { user: 'u', pass: 'p' } }, handlers: { '/qrz': okQrz, '/eqsl': () => [200, 'Result: 1 out of 1 records added'] } });
  r.e.setActive('cat:to108');
  await r.u.send(h.logged({ call: 'EA1AA', hz: 435280000 }), r.port);
  await h.until(() => r.e.log()[0] && Object.values(r.e.log()[0].sends).every((s) => s.state === 'sent'));
  assert.match(r.srv.to('/eqsl')[0].body, /<SAT_NAME:5>CAS-6/);
  assert.equal(adi(r.srv.to('/qrz')[0].body).SAT_NAME, 'TO-108');
});

test('JTDX start time of 00:00:00 is replaced by the end time', async (t) => {
  const r = await rig(t, { services: { qrz: { key: 'k' } }, handlers: { '/qrz': okQrz } });
  r.useSat();
  const o = { call: 'F5PLS', on: '2026-12-27T00:00:00Z', off: '2026-12-27T22:20:15Z' };
  await r.u.send(h.logged(o), r.port);
  await r.u.send(h.loggedAdif({ call: 'F5PLS', date: '20261227', on: '000000', off: '222015' }), r.port);
  await h.until(() => r.e.log()[0]?.sends.qrz.state === 'sent');
  assert.equal(r.e.log().length, 1);
  assert.equal(adi(r.srv.calls[0].body).TIME_ON, '222015');
  const real = { QSO_DATE: '20261228', TIME_ON: '000000', TIME_OFF: '000115' };
  assert.equal(adif.repairStart(real), real);
  const ahead = adif.repairStart({ QSO_DATE: '20261228', TIME_ON: '000000', QSO_DATE_OFF: '20261228', TIME_OFF: '222014' }, Date.UTC(2026, 11, 28, 22, 20, 0));
  assert.equal(ahead.TIME_ON, '222000');
});
test('checking on QRZ: found, missing, and a bare OK is not trusted', async (t) => {
  let mode = 'found';
  const r = await rig(t, { services: { qrz: { key: 'k' } }, handlers: { '/qrz': (c) => {
    const p = new URLSearchParams(c.body);
    if (p.get('ACTION') === 'STATUS') return [200, 'RESULT=OK&DATA=COUNT=12&OWNER=GI8RPM&BOOK_NAME=Main log&BOOKID=9'];
    if (p.get('ACTION') === 'FETCH') { assert.equal(p.get('OPTION'), 'CALL:DL1ABC,MAX:250'); return mode === 'found' ? [200, 'RESULT=OK&COUNT=1&ADIF=&lt;call:6&gt;DL1ABC&lt;band:4&gt;70cm&lt;mode:3&gt;FT8&lt;qso_date:8&gt;20261228&lt;time_on:4&gt;1800&lt;app_qrzlog_logid:3&gt;555&lt;eor&gt;'] : [200, 'RESULT=FAIL&COUNT=0']; }
    return mode === 'bare' ? [200, 'RESULT=OK&COUNT=0'] : [200, 'RESULT=FAIL&REASON=Unable to add QSO to database: duplicate'];
  } } });
  await r.u.send(h.logged({ call: 'DL1ABC' }), r.port);
  const q = await h.until(() => r.e.log()[0]?.sends.qrz.state === 'dup' && r.e.log()[0]);
  const a = await r.e.checkQso(q.id);
  assert.equal(a.found, true); assert.match(q.sends.qrz.msg, /Main log, owner GI8RPM: 2026-12-28 at 18:00 UTC, 70cm, FT8/); assert.equal(q.sends.qrz.ref, '555');
  mode = 'gone';
  assert.equal((await r.e.checkQso(q.id)).found, false);
  assert.equal(q.sends.qrz.state, 'failed'); assert.equal(q.sends.qrz.ref, undefined);
  assert.match((await r.e.testService('qrz')).msg, /Main log/);
  mode = 'bare'; r.e.resend(q.id, ['qrz']);
  await h.until(() => /no record number/.test(q.sends.qrz.msg));
  assert.equal(q.sends.qrz.state, 'failed');
});

test('Windows clock setting ignores the times JTDX sent', async (t) => {
  const r = await rig(t, { services: { qrz: { key: 'k' } }, handlers: { '/qrz': okQrz }, settings: { timeOn: 'clock' } });
  const before = Date.now();
  const o = { call: 'F5PLS', on: '2026-12-20T00:00:00Z', off: '2026-12-20T00:00:00Z' };
  await r.u.send(h.logged(o), r.port);
  await r.u.send(h.loggedAdif({ call: 'F5PLS', date: '20261220', on: '000000', off: '000000' }), r.port);
  await h.until(() => r.e.log()[0]?.sends.qrz.state === 'sent');
  await r.u.send(h.logged(o), r.port); // a late repeat is still recognised
  await h.sleep(300);
  assert.equal(r.e.log().length, 1);
  const f = adi(r.srv.calls[0].body);
  const at = Date.parse(`${f.QSO_DATE.replace(/(....)(..)(..)/, '$1-$2-$3')}T${f.TIME_ON.replace(/(..)(..)(..)/, '$1:$2:$3')}Z`);
  assert.ok(at >= before - 1000 && at <= Date.now());
  assert.equal(f.TIME_OFF, f.TIME_ON);
});

test('log.txt lists logged and downloaded QSOs once each, beside the program', async (t) => {
  let recs = [['F5PLS', '1800', '13cm', '900', 'C'], ['EA8CD', '0912', '13cm', '901', 'N']];
  const r = await rig(t, { services: { qrz: { key: 'k' } }, handlers: { '/qrz': (c) => {
    const p = new URLSearchParams(c.body);
    if (p.get('ACTION') === 'DELETE') { recs = recs.filter((x) => x[3] !== p.get('LOGIDS')); return [200, 'RESULT=OK&COUNT=1']; }
    if (p.get('ACTION') === 'INSERT') return [200, `RESULT=OK&COUNT=1&LOGID=${/182000/.test(p.get('ADIF')) ? 902 : 900}`];
    const g = (k, v) => `&lt;${k}:${v.length}&gt;${v}`;
    return [200, `RESULT=OK&COUNT=2&ADIF=${recs.map((x) => `${g('call', x[0])}${g('qso_date', '20261228')}${g('time_on', x[1])}${g('band', x[2])}${g('band_rx', '3cm')}${g('mode', 'FT8')}${g('rst_sent', '-07')}${g('gridsquare', 'IL18ab')}${g('app_qrzlog_status', x[4])}${g('app_qrzlog_logid', x[3])}&lt;eor&gt;`).join('')}`];
  } } });
  r.useSat();
  await r.u.send(h.logged({ call: 'F5PLS' }), r.port);
  const q = await h.until(() => r.e.log()[0]?.sends.qrz.state === 'sent' && r.e.log()[0]);
  assert.equal((await r.e.downloadBook()).count, 2);
  await h.sleep(60);
  assert.equal(r.e.txtFile, path.join(r.d, 'prog', 'log.txt'));
  let txt = fs.readFileSync(r.e.txtFile, 'utf8').split('\r\n');
  assert.match(txt[0], /2 QSOs/);
  assert.match(txt[3], /^2026-12-28 {2}09:12:00 {2}EA8CD .*IL18ab.*-07.*13cm.*3cm.*FT8.*QRZ.com: downloaded$/);
  assert.match(txt[4], /^2026-12-28 {2}18:00:15 {2}F5PLS .*2400\.040.*QO-100.*QRZ.com: sent, confirmed$/);
  assert.equal(txt.length, 6);
  // a corrected QSO also replaces the downloaded copy
  r.e.editQso(q.id, { TIME_ON: '182000' }, ['qrz']);
  await h.until(() => q.sends.qrz.ref === '902' && q.sends.qrz.state === 'sent');
  r.e.writeTxt();
  txt = fs.readFileSync(r.e.txtFile, 'utf8');
  assert.equal(txt.match(/F5PLS/g).length, 1);
  assert.equal(r.e.book.qsos.length, 1);
  // a folder that cannot be written to: fall back to Documents
  r.e.programDir = path.join(r.e.txtFile, 'not-a-folder');
  r.e.writeTxt();
  assert.equal(r.e.txtFile, path.join(r.d, 'log', 'log.txt'));
  assert.ok(fs.existsSync(r.e.txtFile));
});

// Behaves like QRZ's XML service: log in for a key, then look up with it.
function qrzXml(st) {
  const wrap = (s, c = '') => [200, `<?xml version="1.0" encoding="utf-8"?>\n<QRZDatabase version="1.34" xmlns="http://xmldata.qrz.com">${c}<Session>${s}</Session></QRZDatabase>`];
  return (r) => {
    assert.equal(r.method, 'POST'); assert.ok(!r.path.includes('?'));
    const p = new URLSearchParams(r.body);
    if (p.get('username')) { st.logins++; return p.get('password') === 'p&w' ? wrap(`<Key>k${st.logins}</Key><SubExp>Wed Jan 1 12:34:03 2031</SubExp>`) : wrap('<Error>Username/password incorrect </Error>'); }
    if (p.get('s') !== `k${st.logins}` || st.expire) { st.expire = false; return wrap('<Error>Session Timeout</Error>'); }
    if (p.get('callsign') !== 'F5PLS') return wrap(`<Error>Not found: ${p.get('callsign')}</Error><Key>k${st.logins}</Key>`);
    return wrap(`<Key>k${st.logins}</Key>`, '<Callsign><call>F5PLS</call><fname>Ren&#233;</fname><name>Dupont &amp; Fils</name><addr2>Paris</addr2><country>France</country><dxcc>227</dxcc><grid>JN19aa</grid><lat>49.0</lat><lon>2.0</lon><lotw>1</lotw><eqsl>0</eqsl><image>x</image></Callsign>');
  };
}
test('lookup: one login, details, distance, worked bands and confirmations', async (t) => {
  const st = { logins: 0 };
  const g = (k, v) => `&lt;${k}:${v.length}&gt;${v}`;
  const old = (id, band, status, extra = '') => `${g('call', 'F5PLS')}${g('qso_date', '20250101')}${g('time_on', '1000')}${g('band', band)}${g('mode', 'CW')}${g('dxcc', '227')}${g('country', 'France')}${g('app_qrzlog_status', status)}${g('app_qrzlog_logid', id)}${extra}&lt;eor&gt;`;
  const r = await rig(t, { services: { qrz: { key: 'k' } }, settings: { myGrid: 'IO74', lookupUser: 'GI8RPM', lookupPass: 'p&w' }, handlers: { '/qrzxml': qrzXml(st),
    '/qrz': (c) => (/FETCH/.test(c.body) ? [200, `RESULT=OK&COUNT=2&ADIF=${old('1', '20m', 'C')}${old('2', '40m', 'N')}`] : okQrz()) } });
  assert.ok(!fs.readFileSync(r.e.settingsFile, 'utf8').includes('p&w'));
  assert.ok(!JSON.stringify(r.e.state()).includes(r.e.settings.lookupPass)); assert.equal(r.e.state().settings.lookupHasPass, true);
  await r.e.downloadBook();
  r.useSat();
  const seen = [];
  r.e.on('lookup', (c) => seen.push(c));
  for (const dx of ['F5', 'F5P', 'F5PLS', 'F5PLS']) await r.u.send(h.status(432040000, { dx, call: 'GI8RPM', grid: 'IO74' }), r.port);
  await h.until(() => seen.length); await h.sleep(150);
  assert.deepEqual(seen, ['F5PLS']); // typed letter by letter, looked up once
  const [a, b] = await Promise.all([r.e.lookup('f5pls'), r.e.lookup('ZZ9ZZZ')]);
  assert.equal(st.logins, 1);
  assert.equal(a.info.name, 'René Dupont & Fils'); assert.equal(a.info.lotw, true); assert.equal(a.info.eqsl, false);
  assert.ok(Math.abs(a.path.km - 778) < 8, String(a.path.km)); assert.ok(a.path.deg > 120 && a.path.deg < 150, String(a.path.deg));
  assert.equal(b.none, true);
  assert.deepEqual(a.worked.slots.map((s) => [s.key, s.n, s.ok]).sort(), [['20m', 1, true], ['40m', 1, false]]);
  assert.deepEqual([a.worked.now.key, a.worked.now.state], ['QO-100 13cm', 'new']);
  assert.deepEqual(a.worked.country, { name: 'France', n: 2, ok: true });
  await r.u.send(h.logged({ call: 'F5PLS/P' }), r.port); // portable counts as the same station
  await h.until(() => r.e.log().length);
  assert.equal(r.e.worked('F5PLS').now.state, 'worked');
  // an expired session logs in again by itself; portable falls back to the home call
  st.expire = true;
  assert.equal((await r.e.lookup('HB0/F5PLS/P')).info.call, 'F5PLS');
  assert.equal(st.logins, 2);
  assert.match((await r.e.lookup('hello')).error, /callsign/);
});
test('lookup: wrong password is tried once, HamQTH is the fallback', async (t) => {
  const st = { logins: 0 };
  const r = await rig(t, { settings: { lookupUser: 'GI8RPM', lookupPass: 'wrong' }, handlers: { '/qrzxml': qrzXml(st), '/callbookF5PLS?app=QSORelay': (c) => { assert.equal(c.headers.authorization, 'Bearer hqk_1'); return [200, JSON.stringify({ callsign: 'F5PLS', nick: 'Rene', qth: 'Paris', country: 'France', dxcc: 227, location: { lat: 48.8, lon: 2.3, grid: 'JN18' }, qsl: { lotw: true }, email: null })]; } } });
  assert.match((await r.e.lookup('F5PLS')).error, /did not accept your username/);
  await r.e.lookup('F5PLS');
  assert.equal(st.logins, 1);
  assert.equal((await r.e.checkLookup()).ok, false);
  r.e.saveService('hamqth', { enabled: false, values: { key: 'hqk_1' } });
  const a = await r.e.lookup('F5PLS');
  assert.deepEqual([a.info.source, a.info.name, a.info.grid, a.info.lotw], ['HamQTH', 'Rene', 'JN18', true]);
  await r.e.saveSettings({ lookupPass: 'p&w', lookupUser: 'GI8RPM' });
  assert.equal((await r.e.lookup('F5PLS')).info.source, 'QRZ');
  await r.e.saveSettings({ lookupUser: '' });
  assert.equal(r.e.settings.lookupPass, '');
});
test('log filters: rules, dates and saving', async (t) => {
  const { makeTest, FILTER_PRESETS } = require('../ui/filters');
  const now = new Date('2026-12-29T09:00:00Z');
  const q = (id, CALL, d, x = {}, more = {}) => ({ id, sends: {}, fields: { CALL, QSO_DATE: d, TIME_ON: '1200', BAND: '20m', MODE: 'FT8', ...x }, ...more });
  const list = [q('a', 'F5PLS', '20261229', { BAND: '13cm', BAND_RX: '3cm', SAT_NAME: 'QO-100', GRIDSQUARE: 'JN19' }), q('b', 'DL1ABC', '20261223', { GRIDSQUARE: 'JO31aa' }, { book: {} }), q('c', 'GI8RPM', '20260105', { MODE: 'MFSK', SUBMODE: 'FT4' }, { sends: { qrz: { state: 'failed' } } }), q('d', 'EF5X', '20251231')];
  const copies = { b: { ok: 1, country: 'Germany' } };
  const run = (r) => list.filter(makeTest(r, (x) => copies[x.id], now)).map((x) => x.id).join('');
  const cases = [[{}, 'abcd'], [{ call: 'f5' }, 'ad'], [{ call: 'F*' }, 'a'], [{ call: '*ABC' }, 'b'], [{ grid: 'jo31' }, 'b'], [{ grid: '-' }, 'cd'], [{ band: '3cm' }, 'a'], [{ mode: 'FT4' }, 'c'], [{ sat: '*' }, 'a'], [{ sat: '-' }, 'bcd'],
    [{ country: 'germ' }, 'b'], [{ when: 'today' }, 'a'], [{ when: '7' }, 'ab'], [{ when: 'month' }, 'ab'], [{ when: 'year' }, 'abc'], [{ when: 'between', from: '2025-12-31', to: '2026-01-05' }, 'cd'], [{ confirmed: 'yes' }, 'b'], [{ confirmed: 'no', sat: '*' }, 'a'],
    [{ source: 'qrz' }, 'b'], [{ upload: 'failed' }, 'c'], [{ call: 'a(b' }, '']];
  for (const [rule, want] of cases) assert.equal(run(rule), want, JSON.stringify(rule));
  for (const f of FILTER_PRESETS) run(f.rules);
  const r = await rig(t);
  assert.ok(r.e.saveFilter({ name: '', rules: { band: '20m' } }).error); assert.ok(r.e.saveFilter({ name: 'x', rules: { junk: 'y' } }).error);
  const a = r.e.saveFilter({ name: 'Mine', rules: { band: '20m', junk: 'y', from: '2026' } });
  const b = r.e.saveFilter({ name: 'mine', rules: { band: '40m' } }); // same name replaces
  assert.equal(a.id, b.id);
  const e2 = r.mk(); e2.load();
  assert.deepEqual(e2.settings.filters, [{ id: a.id, name: 'mine', rules: { band: '40m' } }]);
  r.e.deleteFilter(a.id); assert.equal(r.e.settings.filters.length, 0);
});

test('QSO status follows a contact from call to log', async (t) => {
  const r = await rig(t, { services: { qrz: { key: 'k' } }, handlers: { '/qrz': okQrz } });
  r.useSat();
  const st = (o) => r.u.send(new h.W(1).u64(432040000).str('FT8').str(o.dx ?? 'F5PLS').str(o.rpt || '-7').str('FT8').bool(o.en !== false).bool(!!o.tx).bool(false).u32(1500).u32(1500).str('GI8RPM').str('IO74').str('').bool(false).str(null).bool(false).bool(true).buf(), r.port);
  const say = async (m) => { await r.u.send(h.decodeMsg(m), r.port); await h.sleep(30); return r.e.state().qso; };
  const now = async (o) => { await st(o); await h.sleep(30); return r.e.state().qso; };
  let q = await now({ dx: '', en: false }); assert.equal(q.text, 'No station selected');
  q = await now({ dx: '', tx: true }); assert.equal(q.text, 'Calling CQ'); assert.equal(q.tx.on, true);
  q = await now({ en: false }); assert.deepEqual([q.call, q.text], ['F5PLS', 'Selected']);
  q = await say('CQ F5PLS JN19'); assert.equal(q.text, 'They are calling CQ');
  q = await now({ tx: true }); q = await say('DL1ABC F5PLS -03'); assert.equal(q.text, 'They are working DL1ABC');
  q = await say('GI8RPM DL9XX JO31'); assert.equal(q.caller, 'DL9XX');
  q = await say('<GI8RPM> F5PLS -13'); assert.equal(q.text, 'They gave you -13'); assert.equal(q.rcvd, '-13');
  q = await now({ tx: true }); assert.equal(q.sent, '-07');
  q = await say('GI8RPM F5PLS RR73'); assert.equal(q.text, 'They sent RR73. Ready to log');
  assert.deepEqual(q.steps.map((s) => s.done), [true, true, true, false]);
  await r.u.send(h.logged({ call: 'F5PLS' }), r.port);
  await h.until(() => r.e.state().qso.logged);
  q = r.e.state().qso; assert.equal(q.id, r.e.log()[0].id); assert.ok(q.steps.every((s) => s.done));
  q = await now({ dx: 'EA8CD' }); assert.deepEqual([q.call, q.logged, q.steps[0].done], ['EA8CD', 0, false]);
});
test('DXCC: callsigns to entities, and the totals', () => {
  const d = require('../ui/dxcc');
  const name = (c, copy) => (d.ENTITY.get(d.place(c, copy).code) || {}).name;
  assert.equal(d.ENTITY.size, 340);
  for (const [c, want] of [['GI8RPM', 'Northern Ireland'], ['HB0/F5PLS', 'Liechtenstein'], ['F5PLS/P', 'France'], ['F5PLS/HB9', 'Switzerland'], ['RA3AA/9', 'Asiatic Russia'], ['KG4AB', 'Guantanamo Bay'], ['KG4ABC', 'United States of America'], ['MM0ABC/MM', undefined], ['IT9ABC', 'Italy'], ['QQ1Q', undefined]]) assert.equal(name(c), want, c);
  assert.equal(name('F5PLS', { dxcc: '260' }), 'Monaco'); // QRZ knows better than the prefix
  assert.equal(name('Y21AA', { dxcc: '229' }), undefined); // a deleted entity is not a current one
  assert.equal(d.place('K1ABC', { cqz: '5' }).cq, 5);
  const row = (call, band, ok, by, date = '20260101') => ({ call, date, band, mode: 'FT8', sat: band === '13cm' ? 'QO-100' : '', ok, by, dxcc: d.place(call).code, cq: d.place(call).cq, grids: ['JN19'] });
  const s = d.summarise([row('F5PLS', '13cm', true, 'QRZ'), row('F5PLS', '20m', false), row('F1AA', '20m', false), row('DL1ABC', '20m', true, 'LoTW', '20251231'), row('MM0ABC/MM', '20m', true)]);
  assert.deepEqual([s.n, s.ok, s.calls.size, s.dxcc.size, d.countOk(s.dxcc), s.award.size, s.grids.size, s.conts.size, s.zones.size], [5, 3, 4, 2, 2, 1, 1, 1, 1]);
  const fr = s.dxcc.get(227);
  assert.deepEqual([fr.n, fr.ok, [...fr.bands]], [3, true, [['13cm', true], ['20m', false]]]);
  assert.deepEqual([s.by.band.get('20m').n, s.by.band.get('20m').dxcc.size, d.countOk(s.by.band.get('20m').dxcc), s.by.year.get('2025').n, s.by.sat.get('QO-100').ok], [4, 2, 1, 1, 1]);
  const { makeTest } = require('../ui/filters');
  const q = { fields: { CALL: '3XA1A' }, sends: {} };
  assert.equal(makeTest({ country: '"Guinea"' }, () => null, new Date(), () => 'Guinea')(q), true);
  assert.equal(makeTest({ country: '"Guinea"' }, () => null, new Date(), () => 'Equatorial Guinea')(q), false);
});

test('updates: repository names, notes, and the prompt to install steps', async (t) => {
  const { Updater, parseRepo, plainNotes, explain } = require('../src/updater');
  for (const v of ['GI8RPM/qso-relay', 'https://github.com/GI8RPM/qso-relay', 'github.com/GI8RPM/qso-relay.git', 'https://github.com/GI8RPM/qso-relay/releases']) assert.deepEqual(parseRepo(v), { owner: 'GI8RPM', repo: 'qso-relay' }, v);
  for (const v of ['', 'qso-relay', 'a/b/c', '../x/y', 'a b/c', 'https://evil.example/a/b', 'a/..']) assert.equal(parseRepo(v), null, v);
  assert.equal(plainNotes('<p>New:</p><ul><li>Map &amp; stats</li><li><b>Fix</b></li></ul><script>x</script>'), 'New:\n• Map & stats\n• Fix\nx');
  const { EventEmitter } = require('node:events');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
  const au = new EventEmitter();
  let fate = 'new'; const did = [];
  Object.assign(au, { setFeedURL: (f) => did.push(f), checkForUpdates: async () => { if (fate === 'new') au.emit('update-available', { version: '9.0.0', releaseNotes: '<p>Hi</p>' }); else if (fate === 'same') au.emit('update-not-available', {}); else { const e = Object.assign(new Error('Unable to find latest version'), { code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' }); au.emit('error', e); throw e; } },
    downloadUpdate: async () => { au.emit('download-progress', { percent: 41.7 }); if (fate === 'bad') { const e = new Error('sha512 checksum mismatch'); au.emit('error', e); throw e; } au.emit('update-downloaded', {}); }, quitAndInstall: (...a) => did.push(a) });
  const cfg = { updateCheck: true, updateRepo: '' }; const seen = [];
  const u = new Updater({ autoUpdater: au, baked: '', settings: () => cfg, version: '1.0.0', dataDir: dir, onChange: (s) => seen.push(s.state), beforeInstall: async () => did.push('stopped') });
  assert.match((await u.check()).message, /Enter the GitHub repository/);
  cfg.updateRepo = 'GI8RPM/qso-relay';
  fate = 'none'; await u.check(false); assert.equal(u.s.state, 'idle'); // quiet in the background
  assert.match((await u.check()).message, /No release was found at GI8RPM\/qso-relay/);
  fate = 'same'; assert.match((await u.check()).message, /newest version, 1.0.0/);
  fate = 'new'; const v = await u.check(); assert.deepEqual([v.state, v.version, v.notes], ['available', '9.0.0', 'Hi']);
  fate = 'bad'; await u.download(); assert.equal(u.s.state, 'available'); assert.match(u.s.message, /did not match/);
  fate = 'new'; did.length = 0; await u.download(); await h.sleep(10);
  assert.deepEqual(did, ['stopped', [true, true]]); assert.equal(u.s.state, 'installing');
  assert.match(explain(new Error('net::ERR_INTERNET_DISCONNECTED'), {}), /internet/);
  const r = await rig(t);
  assert.ok((await r.e.saveSettings({ updateRepo: 'nonsense' })).errors.length);
  await r.e.saveSettings({ updateRepo: 'https://github.com/GI8RPM/qso-relay/' }); assert.equal(r.e.settings.updateRepo, 'GI8RPM/qso-relay');
});

test('uploading many: downloaded and logged QSOs, each logbook by its own rules', async (t) => {
  const g = (k, v) => `&lt;${k}:${v.length}&gt;${v}`;
  const rec = (id, call, x = {}) => Object.entries({ call, qso_date: '20260101', time_on: `10${String(id).padStart(2, '0')}`, band: '13cm', band_rx: '3cm', freq: '2400.040', mode: 'MFSK', submode: 'FT4', sat_name: 'QO-100', gridsquare: 'JN19', station_callsign: 'GI8RPM', my_gridsquare: 'IO74', rst_sent: '-05', app_qrzlog_logid: String(id), ...x }).map(([k, v]) => (v ? g(k, v) : '')).join('') + '&lt;eor&gt;';
  const book = [rec(1, 'DL1AA'), rec(2, 'DL2AA', { lotw_qsl_rcvd: 'Y' }), rec(3, 'K1AA', { band: '70cm', band_rx: '', freq: '432.04', sat_name: '' }), rec(4, 'F1AA', { station_callsign: 'GI8RPM/P' })];
  let eqslDup = 'DL2AA';
  const r = await rig(t, { settings: { myCall: 'GI8RPM' }, services: { qrz: { key: 'k' } }, handlers: {
    '/qrz': (c) => (/FETCH/.test(c.body) ? [200, `RESULT=OK&COUNT=4&ADIF=${book.join('\n')}`] : okQrz()),
    '/eqsl': (c) => { const n = (c.body.match(/<EOR>/g) || []).length; const d = c.body.includes(eqslDup) ? 1 : 0; return [200, `${d ? 'Warning: Y=2026 M=01 D=01 DL2AA 13CM FT4 Bad record: Duplicate<BR>' : ''}Result: ${n - d} out of ${n} records added<BR>`]; },
    '/clublogmany': () => [200, 'OK'], '/clublog': () => [200, 'QSO OK'], '/qo100dx': () => [200, ''] } });
  await r.u.send(h.logged({ call: 'EA1AA', hz: 14074000 }), r.port);
  await h.until(() => r.e.log()[0]?.sends.qrz.state === 'sent');
  for (const [id, v] of Object.entries({ eqsl: { user: 'u', pass: 'p' }, clublog: { email: 'e', pass: 'p', call: 'GI8RPM', api: 'a' }, qo100dx: { key: 'c' } })) r.e.saveService(id, { enabled: true, values: v });
  await r.e.downloadBook();
  const ids = [r.e.log()[0].id, 'qrz:1', 'qrz:2', 'qrz:3', 'qrz:4', 'qrz:999'];
  // the simulated radio logged as M0XYZ, so three callsigns are present
  const { plan } = r.e.uploadPlan({ ids });
  assert.deepEqual([plan.total, plan.chosen, plan.station, plan.stale, plan.if70], [5, 3, 'GI8RPM', false, 1]);
  assert.deepEqual(plan.stations.map((s) => s[0]).sort(), ['GI8RPM', 'GI8RPM/P', 'M0XYZ']);
  const c = (id) => [plan.services[id].todo, plan.services[id].done, plan.services[id].skip];
  assert.deepEqual([c('qrz'), c('eqsl'), c('qo100dx'), c('lotw')], [[0, 3, 0], [3, 0, 0], [2, 0, 1], [2, 1, 0]]);
  assert.equal(plan.services.lotw.ready, false);
  assert.deepEqual(r.e.uploadStart({ ids, services: ['qrz', 'eqsl', 'clublog', 'qo100dx', 'lotw'] }), { count: 8 });
  const st = (id, s) => ((r.e.bookSends.get(id) || {})[s] || {}).state;
  await h.until(() => ['qrz:1', 'qrz:2', 'qrz:3'].every((id) => ['sent', 'dup'].includes(st(id, 'eqsl')) && st(id, 'clublog') === 'sent') && st('qrz:2', 'qo100dx') === 'sent');
  assert.deepEqual([st('qrz:1', 'eqsl'), st('qrz:2', 'eqsl'), st('qrz:3', 'eqsl'), st('qrz:3', 'qo100dx'), st('qrz:4', 'eqsl')], ['sent', 'dup', 'sent', undefined, undefined]);
  assert.equal(r.srv.to('/eqsl').length, 4); // one file, then one at a time because eQSL only gave a total
  assert.equal(r.srv.to('/clublogmany').length, 1); assert.equal(r.srv.to('/clublog').length, 0);
  const cl = r.srv.to('/clublogmany')[0].body;
  assert.match(cl, /name="callsign"\r\n\r\nGI8RPM/); assert.match(cl, /filename="qso-relay\.adi"/); assert.ok(!/name="clear"/.test(cl)); assert.equal((cl.match(/<EOR>/g) || []).length, 3);
  const f = adif.parse(r.srv.to('/qo100dx')[0].body)[0];
  assert.deepEqual([f.CALL, f.MODE, f.SUBMODE, f.PROP_MODE, f.SAT_NAME, f.SAT_MODE, f.STATION_CALLSIGN, f.MY_GRIDSQUARE, f.BAND_RX], ['DL1AA', 'MFSK', 'FT4', 'SAT', 'QO-100', 'SX', 'GI8RPM', 'IO74', '3cm']);
  assert.match(r.e.uploadStart({ ids, services: ['eqsl'] }).error, /nothing to upload/);
  assert.equal(r.e.log().length, 1); // downloaded QSOs stay downloaded QSOs
  r.e.writeTxt(); assert.match(fs.readFileSync(r.e.txtFile, 'utf8'), /DL1AA.*eQSL.cc: sent.*QRZ.com: downloaded/);
  const e2 = r.mk(); e2.load(); assert.equal(e2.bookSends.get('qrz:1').eqsl.state, 'sent');
});
test('uploading many: stop, old downloads, and Club Log after an outage', async (t) => {
  let down = true;
  const r = await rig(t, { gapScale: 0.02, settings: { myCall: 'M0XYZ' }, services: { clublog: { email: 'e', pass: 'p', call: 'M0XYZ', api: 'a' } }, handlers: { '/clublog': () => (down ? [503, 'busy'] : [200, 'QSO OK']), '/clublogmany': () => (down ? [503, 'busy'] : [200, 'OK']), '/qo100dx': () => [503, 'down'] } });
  for (let i = 0; i < 7; i++) await r.u.send(h.logged({ call: `DL${i}AA`, on: `2026-12-28T1${i}:00:00Z`, off: `2026-12-28T1${i}:01:00Z` }), r.port);
  await h.until(() => r.e.log().length === 7 && r.srv.calls.length);
  down = false;
  await h.until(() => r.e.log().every((q) => q.sends.clublog.state === 'sent'), 9000);
  assert.ok(r.srv.to('/clublogmany').length >= 1); // the backlog went as a file
  r.e.saveService('hrdlog', { enabled: true, values: { call: 'M0XYZ', code: 'c' } });
  const ids = r.e.log().map((q) => q.id);
  r.e.nextAt.hrdlog = Date.now() + 60000;
  assert.equal(r.e.uploadStart({ ids, services: ['hrdlog'] }).count, 7);
  assert.deepEqual(r.e.state().uploads, { hrdlog: 7 });
  r.e.uploadStop();
  assert.deepEqual(r.e.state().uploads, {}); assert.ok(r.e.log().every((q) => !q.sends.hrdlog && q.sends.clublog.state === 'sent'));
  r.e.book = { at: 1, qsos: [{ id: 5, call: 'A1A', date: '20260101', time: '1000', band: '20m', mode: 'FT8', grids: [] }] }; r.e.bookById = null;
  assert.match(r.e.uploadStart({ ids: ['qrz:5'], services: ['hrdlog'] }).error, /Download from QRZ first/);
});

const pskSpot = (sq, sc, rc, x = {}) => ({ sq, f: 14074500, md: 'FT8', rp: -12, t: Math.floor(Date.now() / 1000) - 60, sc, sl: 'IO74ab', rc, rl: 'JN48cd', sa: 265, ra: 230, b: '20m', ...x });
test('PSK Reporter: own callsign by itself, others when looked up, and back after a lost connection', async (t) => {
  const feed = await h.mockFeed();
  t.after(() => feed.close());
  const r = await rig(t, { psk: feed.url, settings: { pskAuto: true } });
  const { psk } = r.e;
  assert.equal(feed.ids.length, 0); // no callsign yet, so nothing to ask for
  await r.u.send(h.status(14074000, { call: 'GI8RPM/P', grid: 'IO74' }), r.port); // JTDX says who the user is
  await h.until(() => feed.subs.size === 2);
  assert.deepEqual([...feed.subs], ['pskr/filter/v2/+/+/GI8RPM.P/#', 'pskr/filter/v2/+/+/+/GI8RPM.P/#']);
  assert.match(feed.ids[0], /^qso-relay-GI8RPM-P-[0-9a-f]{8}$/);
  const got = []; psk.on('spots', (x) => got.push(x));
  assert.equal(feed.spot(pskSpot(1, 'GI8RPM/P', 'DL1ABC')), 1);
  feed.spot(pskSpot(2, 'K1ABC', 'GI8RPM/P', { sl: 'FN42', rl: 'IO74', sa: 291, b: '70cm', rp: null, t: 5 }));
  feed.spot(pskSpot(3, 'K1ABC', 'DL1ABC')); // someone else's
  await h.until(() => (psk.spots.get('GI8RPM/P') || new Map()).size === 2);
  const sum = psk.summary(); assert.deepEqual([sum.call, sum.state, sum.heardBy, sum.hears, sum.bands, sum.far.call], ['GI8RPM/P', 'live', 1, 1, [['20m', 1]], 'DL1ABC']); assert.ok(Math.abs(sum.far.km - 1230) < 60, String(sum.far.km));
  const [a, b] = psk.seen().spots;
  assert.deepEqual([a.tx, a.o, a.g, a.h, a.a, a.b, a.s], [true, 'DL1ABC', 'JN48cd', 'IO74ab', 230, '20m', -12]);
  assert.deepEqual([b.tx, b.o, b.g, b.a, b.b, b.s], [false, 'K1ABC', 'FN42', 291, '70cm', null]);
  assert.ok(Date.now() - b.t < 5000); // a receiver with the wrong time
  await h.until(() => got.length); assert.equal(got[0].call, 'GI8RPM/P');
  // look up someone else: one connection, both callsigns
  for (const bad of ['+', 'GI8RPM/#', 'HELLO', '12345']) assert.match(psk.watch(bad).error, /callsign/);
  assert.equal(psk.watch(' vk3abc ').call, 'VK3ABC');
  await h.until(() => feed.subs.size === 4); assert.equal(feed.clients.length, 1);
  feed.spot(pskSpot(9, 'GI8RPM/P', 'VK3ABC', { rl: 'QF22' })); // concerns both
  await h.until(() => psk.seen().spots.length === 1 && psk.spots.get('GI8RPM/P').size === 3);
  assert.equal(psk.seen().spots[0].tx, false);
  // back to the user's own
  assert.equal(psk.watch('').call, 'GI8RPM/P'); await h.until(() => feed.subs.size === 2);
  // connection lost
  feed.clients[0].destroy();
  await h.until(() => psk.state === 'live' && feed.ids.length === 2 && feed.subs.size === 2);
  assert.equal(psk.spots.get('GI8RPM/P').size, 3);
  // with no window open and collecting switched off, the program leaves
  psk.seenAt = 0; await r.e.saveSettings({ pskAuto: false });
  await h.until(() => feed.clients.length === 0); assert.equal(psk.state, 'off');
});

test('QRZ lookup login: symbols in the password, email addresses, and HamQTH without a password', async (t) => {
  const tries = []; let good = '';
  const ses = (x) => `<?xml version="1.0"?><QRZDatabase><Session>${x}</Session></QRZDatabase>`;
  const site = (c) => { const p = new URLSearchParams(c.body); if (p.has('username')) { tries.push(p.get('password')); return [200, ses(p.get('password') === good ? '<Key>K</Key>' : '<Error>Username/password incorrect </Error>')]; } return [200, ses('<Key>K</Key>').replace('<Session>', '<Callsign><call>F5PLS</call><fname>Jean</fname></Callsign><Session>')]; };
  const r = await rig(t, { settings: { lookupUser: 'GI8RPM', lookupPass: 'a%b+c' }, handlers: { '/qrzxml': site, '/callbookGI8RPM?app=QSORelay': () => [200, JSON.stringify({ callsign: 'GI8RPM', name: 'Op' })] } });
  good = 'a%b+c'; assert.equal((await r.e.checkLookup()).ok, true); assert.deepEqual(tries.splice(0), ['a%b+c']); // the normal way is tried first
  good = 'a%25b%2Bc'; assert.equal((await r.e.checkLookup()).ok, true); assert.deepEqual(tries.splice(0), ['a%b+c', 'a%25b%2Bc']);
  r.e.callbook.session = null; assert.equal((await r.e.lookup('F5PLS')).info.name, 'Jean'); assert.deepEqual(tries.splice(0), ['a%25b%2Bc']); // remembered
  good = 'nothing'; const bad = await r.e.checkLookup(); assert.equal(bad.ok, false); assert.match(bad.msg, /reply was "Username\/password incorrect"/);
  await r.e.lookup('DL1ABC'); assert.equal(tries.splice(0).length, 2); // no more attempts until the details change
  await r.e.saveSettings({ lookupUser: 'GI8RPM', lookupPass: 'plain123' }); await r.e.checkLookup(); assert.deepEqual(tries.splice(0), ['plain123']);
  assert.match((await r.e.saveSettings({ lookupUser: 'me@example.com' })).errors[0], /not your email/); assert.equal(r.e.settings.lookupUser, 'GI8RPM');
  assert.deepEqual(r.e.saveService('hamqth', { enabled: false, values: { key: 'hqk_1' } }).errors, []);
  assert.match((await r.e.checkLookup()).msg, /QRZ did not accept.*HamQTH instead/);
  await r.e.saveSettings({ lookupUser: '' }); assert.deepEqual(await r.e.checkLookup(), { ok: true, msg: 'HamQTH lookup works.' });
  assert.equal(r.e.state().services.hamqth.enabled, false);
});

test('Test login tries what is typed and saves nothing', async (t) => {
  let n = 0;
  const ses = (x) => `<?xml version="1.0"?><QRZDatabase>${/Key/.test(x) ? '<Callsign><call>GI8RPM</call></Callsign>' : ''}<Session>${x}</Session></QRZDatabase>`;
  const site = (c) => { const p = new URLSearchParams(c.body); if (p.has('username')) n++; return [200, !p.has('username') || p.get('password') === 'right1' ? ses('<Key>K</Key><SubExp>non-subscriber</SubExp>') : ses('<Error>Username/password incorrect</Error>')]; };
  const r = await rig(t, { settings: { lookupUser: 'GI8RPM', lookupPass: 'right1' }, handlers: { '/qrzxml': site, '/callbookGI8RPM?app=QSORelay': (c) => (c.headers.authorization === 'Bearer hqk_1' ? [200, '{"callsign":"GI8RPM"}'] : [401, '']) } });
  const go = async (d) => (await r.e.tryLookup(d)).map((x) => `${x.ok} ${x.msg}`).join(' | ');
  const before = JSON.stringify(r.e.settings);
  assert.match(await go({ user: 'gi8rpm' }), /^true QRZ: login works\. Without an XML/); // the saved password
  assert.equal(await go({ user: 'GI8RPM', pass: 'wrong1' }), 'false QRZ: did not accept your username and password (its reply was "Username/password incorrect").'); assert.equal(n, 2);
  assert.match(await go({ user: 'DL1ABC' }), /type your password/); // never the saved password with another username
  assert.match(await go({ user: 'a@b.c', pass: 'x' }), /not your email/); assert.match(await go({ pass: 'x' }), /callsign as the username/); assert.match(await go({}), /first\.$/);
  assert.equal(n, 2);
  assert.equal(await go({ ham: 'hqk_1' }), 'true HamQTH: the key works.');
  assert.match(await go({ user: 'GI8RPM', ham: 'bad' }), /^true QRZ.* \| false HamQTH: did not accept the API key\.$/);
  assert.equal(JSON.stringify(r.e.settings), before);
  r.e.fetchFn = () => Promise.reject(new TypeError('fetch failed')); assert.match(await go({ user: 'GI8RPM' }), /could not reach QRZ/);
});

// A QRZ logbook that can be changed between downloads. Answers the way QRZ documents: COUNT is the total that matches.
function liveBook() {
  const b = { recs: new Map(), asks: [], sent: 0, odd: null };
  const day = (n = 0) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  b.put = (id, x = {}) => b.recs.set(id, { id, ok: false, call: `DL${id}A`, lotw: '', ...b.recs.get(id), mod: day(), ...x });
  for (let i = 1; i <= 1000; i++) b.put(i, { mod: day(30), ok: i % 4 === 0 });
  b.reply = (c) => {
    const opt = new URLSearchParams(c.body).get('OPTION'); b.asks.push(opt);
    if (b.odd) { const x = b.odd(opt); if (x) return x; }
    const o = Object.fromEntries(opt.split(',').map((x) => [x.slice(0, x.indexOf(':')), x.slice(x.indexOf(':') + 1)]));
    const l = [...b.recs.values()].filter((q) => q.id >= Number(o.AFTERLOGID || 0) && (!o.MODSINCE || q.mod >= o.MODSINCE) && (o.STATUS !== 'CONFIRMED' || q.ok)).sort((x, y) => x.id - y.id);
    if (!l.length) return [200, 'RESULT=FAIL&COUNT=0'];
    if (o.TYPE === 'LOGIDS') return [200, `RESULT=OK&COUNT=${l.length}&LOGIDS=${l.map((q) => q.id).join(',')}`];
    const page = l.slice(0, o.MAX === undefined ? undefined : Number(o.MAX)); b.sent += page.length;
    const g = (k, v) => (v ? `&lt;${k}:${v.length}&gt;${v}` : '');
    return [200, `RESULT=OK&COUNT=${l.length}${page.length ? `&ADIF=${page.map((q) => `${g('call', q.call)}${g('qso_date', '20260101')}${g('time_on', '1200')}${g('band', '20m')}${g('mode', 'FT8')}${g('gridsquare', 'JN48')}${g('lotw_qsl_rcvd', q.lotw)}${g('app_qrzlog_status', q.ok ? 'C' : 'N')}${g('app_qrzlog_logid', String(q.id))}&lt;eor&gt;`).join('')}` : ''}`];
  };
  return b;
}
test('a second QRZ download fetches only the changes', async (t) => {
  const b = liveBook();
  const r = await rig(t, { services: { qrz: { key: 'k' } }, handlers: { '/qrz': b.reply } });
  const go = async (o) => { b.asks = []; b.sent = 0; return r.e.downloadBook(o); };
  const same = () => { const mine = r.e.book.qsos.map((q) => [q.id, q.call, !!q.ok]); assert.deepEqual(mine, [...b.recs.values()].sort((x, y) => x.id - y.id).map((q) => [q.id, q.call, q.ok || q.lotw === 'Y'])); };
  assert.deepEqual(await go(), { count: 1000 }); assert.equal(b.sent, 1000); same();
  // nothing new: three short questions
  assert.deepEqual(await go(), { count: 1000, added: 0, changed: 0, removed: 0 }); assert.equal(b.sent, 0); assert.equal(b.asks.length, 3); assert.match(b.asks[0], /^MODSINCE:\d{4}-\d\d-\d\d,MAX:250,AFTERLOGID:0$/);
  // new and edited
  b.put(1001); b.put(1002, { ok: true }); b.put(5, { call: 'DL5B' });
  assert.deepEqual(await go(), { count: 1002, added: 2, changed: 1, removed: 0 }); assert.equal(b.sent, 3); same();
  // deleted on the QRZ website
  b.recs.delete(7); b.recs.delete(8);
  assert.deepEqual(await go(), { count: 1000, added: 0, changed: 0, removed: 2 }); assert.ok(b.sent <= 3); same();
  // confirmed by the other station, without QRZ calling it a change
  b.recs.get(9).ok = true;
  assert.deepEqual(await go(), { count: 1000, added: 0, changed: 1, removed: 0 }); same();
  assert.deepEqual(await go(), { count: 1000, added: 0, changed: 0, removed: 0 }); assert.equal(b.asks.length, 3);
  // an old QSO that QRZ does not report as changed: found by the totals, so everything is fetched
  b.put(2000, { mod: '2020-01-01' }); assert.deepEqual(await go(), { count: 1001 }); same();
  // survives a restart
  const e2 = r.mk(); e2.load(); assert.equal(e2.book.qsos.length, 1001); assert.equal(e2.book.from, r.e.book.from); assert.ok(!JSON.stringify(e2.book).includes('"k"'));
  // QRZ not taking the filter, or giving no totals: the whole log, never a wrong one
  b.odd = (o) => (/MODSINCE/.test(o) ? [200, 'RESULT=FAIL&REASON=unknown option'] : null); assert.deepEqual(await go(), { count: 1001 });
  b.odd = (o) => (/MAX:0/.test(o) ? [200, 'RESULT=OK'] : null); assert.deepEqual(await go(), { count: 1001 }); same();
  // trouble part way leaves the copy alone
  const was = r.e.book;
  b.odd = (o) => (/MAX:0/.test(o) ? [502, ''] : null); assert.match((await go()).error, /502.*Nothing was changed/); assert.equal(r.e.book, was);
  b.odd = () => [200, 'RESULT=AUTH&REASON=invalid api key']; assert.match((await go()).error, /invalid api key/); assert.equal(r.e.book, was);
  b.odd = null;
  assert.deepEqual(await go({ everything: true }), { count: 1001 }); assert.equal(b.sent, 1001);
  // another logbook's key starts again
  r.e.saveService('qrz', { enabled: true, values: { key: 'other' } }); assert.deepEqual(await go(), { count: 1001 }); assert.equal(b.sent, 1001);
});
test('QRZ totals that never match ours do not cause a full download each time', async (t) => {
  const b = liveBook();
  const r = await rig(t, { services: { qrz: { key: 'k' } }, handlers: { '/qrz': b.reply } });
  for (let i = 1; i <= 40; i++) b.recs.get(i).lotw = 'Y';
  // it counts LoTW as well, and three QSOs that it never sends
  b.odd = (o) => (o === 'STATUS:CONFIRMED,MAX:0' ? [200, 'RESULT=OK&COUNT=280'] : o === 'MAX:0' ? [200, `RESULT=OK&COUNT=${b.recs.size + 3}`] : null);
  for (let i = 0; i < 3; i++) await r.e.downloadBook();
  b.asks = []; b.sent = 0;
  assert.equal((await r.e.downloadBook()).changed, 0); assert.deepEqual([b.asks.length, b.sent], [3, 0]);
  b.put(1001); assert.equal((await r.e.downloadBook()).added, 1);
});

test('windows go back to where they were', async () => {
  const place = require('../src/place');
  const one = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } }; const two = { workArea: { x: -1600, y: 0, width: 1600, height: 860 } };
  let screens = [one, two]; let clock = 0; let saved = null;
  const over = (r, a) => Math.max(0, Math.min(r.x + r.width, a.x + a.width) - Math.max(r.x, a.x)) * Math.max(0, Math.min(r.y + r.height, a.y + a.height) - Math.max(r.y, a.y));
  const screen = { getDisplayMatching: (r) => [...screens].sort((p, q) => over(r, q.workArea) - over(r, p.workArea))[0] };
  const mem = { screen, load: () => saved, save: (x) => { saved = x; }, now: () => clock, wait: 5 };
  const EventEmitter = require('node:events');
  const open = (wrongFirst) => { // wrongFirst: a screen with other scaling, where the size comes out wrong at first
    const w = new EventEmitter(); const o = place.options({ width: 1200, height: 780 }, mem.load, screen);
    w.b = { x: 360, y: 130, ...o }; if (wrongFirst) w.b.width += 300; w.st = '';
    Object.assign(w, { getBounds: () => ({ ...w.b }), getNormalBounds: () => ({ ...(w.normal || w.b) }), setBounds: (b) => { w.b = { ...w.b, ...b }; w.emit('move'); }, isDestroyed: () => false, isMinimized: () => w.st === 'min', isMaximized: () => w.st === 'max', isFullScreen: () => false, maximize: () => { w.normal = w.b; w.st = 'max'; w.emit('maximize'); } });
    place.keep(w, mem); w.emit('show'); clock += 5000; return w;
  };
  const shut = (w) => { w.emit('close'); };
  let w = open(); shut(w); assert.equal(saved, null); // never moved, nothing to remember
  w = open(); w.setBounds({ x: -1500, y: 40, width: 1000, height: 700 }); shut(w); // second screen, closed straight after
  assert.deepEqual(saved, { x: -1500, y: 40, width: 1000, height: 700, max: false });
  for (let i = 0; i < 5; i++) { w = open(i % 2); assert.deepEqual(w.b, { x: -1500, y: 40, width: 1000, height: 700 }); shut(w); } // no creeping
  // snapped to the left half: where it is, not where it was before
  w = open(); w.normal = { ...w.b }; w.setBounds({ x: -7, y: 0, width: 974, height: 1047 }); await h.sleep(20); assert.equal(saved.x, -7);
  w = open(); assert.deepEqual(w.b, { x: -7, y: 0, width: 974, height: 1047 });
  // minimised windows report a place far off the screen
  w.st = 'min'; w.setBounds({ x: -32000, y: -32000 }); shut(w); assert.equal(saved.x, -7);
  // maximised, and the place it goes back to
  w = open(); w.maximize(); shut(w); assert.deepEqual([saved.max, saved.width], [true, 974]); w = open(); assert.equal(w.st, 'max'); assert.equal(w.normal.width, 974);
  // the second screen is unplugged for a while, then comes back
  saved = { x: -1500, y: 40, width: 1000, height: 700, max: false }; screens = [one];
  w = open(); assert.deepEqual(w.b, { x: 360, y: 130, width: 1000, height: 700 }); shut(w);
  screens = [one, two]; w = open(); assert.equal(w.b.x, -1500);
  for (const bad of [{}, { x: 'a', y: 1, width: 1, height: 1 }]) { saved = bad; w = open(); assert.equal(w.b.width, 1200); }
});
