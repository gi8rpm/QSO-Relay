'use strict';
const path = require('node:path');
const { app, protocol, BrowserWindow, ipcMain, Menu, Tray, dialog, safeStorage, shell, net, nativeImage, screen } = require('electron');
const { Engine } = require('./engine');
const { Updater } = require('./updater');

protocol.registerSchemesAsPrivileged([{ scheme: 'osm', privileges: { standard: true, secure: true } }]); // map pictures, see mapTiles()
app.setAppUserModelId('com.qsorelay.app');
if (!app.requestSingleInstanceLock()) app.quit();
else run();

function run() {
  let win = null;
  let lookWin = null;
  let pskWin = null;
  let lookCall = '';
  let tray = null;
  let engine = null;
  let quitting = false;
  let stopped = false;
  let updates = null;
  const icon = path.join(__dirname, '..', 'ui', 'icon.png');
  const dev = !app.isPackaged && process.env.QSO_RELAY_DEV ? JSON.parse(process.env.QSO_RELAY_DEV) : {};

  // Passwords and keys are encrypted with the Windows account (DPAPI) before they touch the disk.
  const crypt = {
    enc: (s) => (safeStorage.isEncryptionAvailable() ? `enc:${safeStorage.encryptString(s).toString('base64')}` : `raw:${Buffer.from(s).toString('base64')}`),
    dec: (s) => {
      const b = Buffer.from(String(s).slice(4), 'base64');
      if (!String(s).startsWith('enc:')) return b.toString();
      try { return safeStorage.decryptString(b); } catch { return ''; } // settings copied from another PC
    },
  };

  const post = (kind, data) => { for (const w of [win, lookWin, pskWin]) if (w && !w.isDestroyed()) w.webContents.send('relay', kind, data); };
  const web = () => ({ preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false });
  const lock = (w) => { w.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); w.webContents.on('will-navigate', (e) => e.preventDefault()); };
  const show = () => { if (!win || win.isDestroyed()) createWindow(); else { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } };

  function createWindow(hidden) {
    win = new BrowserWindow({
      width: 1200, height: 780, minWidth: 940, minHeight: 600, show: !hidden, icon, title: 'QSO Relay', backgroundColor: '#12313a', autoHideMenuBar: true,
      webPreferences: web(),
    });
    win.loadFile(path.join(__dirname, '..', 'ui', 'index.html'));
    lock(win);
    win.on('close', (e) => { if (!quitting && engine.settings.tray) { e.preventDefault(); win.hide(); } });
    win.on('closed', () => { win = null; for (const w of [lookWin, pskWin]) if (w && !w.isDestroyed()) w.close(); });
  }

  // The lookup pop-out. byItself: opened because JTDX moved to a new station, so it must not take the
  // keyboard away from JTDX.
  function openLookup(call, byItself) {
    if (call) lookCall = call;
    if (lookWin && !lookWin.isDestroyed()) {
      if (call) lookWin.webContents.send('relay', 'lookup', call);
      if (!byItself) { if (lookWin.isMinimized()) lookWin.restore(); lookWin.show(); lookWin.focus(); }
      return;
    }
    const s = engine.settings;
    let at = s.lookupBounds;
    if (at) { // the screen it was on may be unplugged
      const a = screen.getDisplayMatching(at).workArea;
      if (at.x + 80 > a.x + a.width || at.x + at.width < a.x + 80 || at.y < a.y || at.y + 60 > a.y + a.height) at = null;
    }
    lookWin = new BrowserWindow({ width: 440, height: 720, ...(at || {}), minWidth: 380, minHeight: 420, show: false, icon, title: 'Callsign lookup', backgroundColor: '#12313a', autoHideMenuBar: true, alwaysOnTop: !!s.lookupTop, webPreferences: web() });
    const w = lookWin;
    lock(w);
    w.loadFile(path.join(__dirname, '..', 'ui', 'lookup.html'));
    w.once('ready-to-show', () => { if (dev.noShow) return; if (byItself) w.showInactive(); else w.show(); });
    let later = null;
    const remember = () => { clearTimeout(later); if (!w.isDestroyed()) { engine.settings.lookupBounds = w.getNormalBounds(); engine.saveSettingsFile(); } };
    for (const ev of ['move', 'resize']) w.on(ev, () => { clearTimeout(later); later = setTimeout(remember, 600); });
    w.on('close', remember);
    w.on('closed', () => { if (lookWin === w) lookWin = null; });
  }

  // Where a pop-out was last time, unless that screen has been unplugged.
  function spot(at) {
    if (!at) return {};
    const a = screen.getDisplayMatching(at).workArea;
    return at.x + 80 > a.x + a.width || at.x + at.width < a.x + 80 || at.y < a.y || at.y + 60 > a.y + a.height ? {} : at;
  }
  function openPsk() {
    if (pskWin && !pskWin.isDestroyed()) { if (pskWin.isMinimized()) pskWin.restore(); pskWin.show(); pskWin.focus(); return; }
    const w = new BrowserWindow({ width: 1100, height: 720, ...spot(engine.settings.pskBounds), minWidth: 460, minHeight: 340, show: false, icon, title: 'PSK Reporter', backgroundColor: '#12313a', autoHideMenuBar: true, webPreferences: web() });
    pskWin = w;
    lock(w);
    w.loadFile(path.join(__dirname, '..', 'ui', 'psk.html'));
    w.once('ready-to-show', () => { if (!dev.noShow) w.show(); });
    w.on('close', () => { engine.settings.pskBounds = w.getNormalBounds(); engine.saveSettingsFile(); });
    w.on('closed', () => { if (pskWin === w) pskWin = null; post('psk-window', false); });
    post('psk-window', true);
  }

  // Map pictures come through here so that every request says which program is asking, as OpenStreetMap
  // requires. Chromium's own cache keeps them for as long as the server says, and an old one is used offline.
  function mapTiles() {
    const from = dev.urls && dev.urls.tiles ? dev.urls.tiles : 'https://tile.openstreetmap.org';
    const headers = { 'User-Agent': `QSORelay/${app.getVersion()} (+https://github.com/gi8rpm/QSO-Relay)` };
    protocol.handle('osm', async (req) => {
      const m = /^osm:\/\/tile\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.png$/.exec(req.url);
      if (!m || Number(m[1]) > 19 || Number(m[2]) >= 2 ** m[1] || Number(m[3]) >= 2 ** m[1]) return new Response('', { status: 404 });
      const get = (cache) => net.fetch(`${from}/${m[1]}/${m[2]}/${m[3]}.png`, { headers, cache, credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20000) });
      let res = null;
      try { res = await get('default'); } catch { try { res = await get('force-cache'); } catch { /* no internet and never seen */ } }
      if (!res || !res.ok || !/^image\//.test(res.headers.get('content-type') || '')) return new Response('', { status: 502 });
      return new Response(res.body, { headers: { 'content-type': 'image/png' } });
    });
  }

  function applyShell() {
    const s = engine.settings;
    if (s.tray && !tray) {
      tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 16, height: 16 }));
      tray.setToolTip('QSO Relay');
      tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open QSO Relay', click: show }, { type: 'separator' }, { label: 'Quit', click: () => app.quit() }]));
      tray.on('click', show);
    } else if (!s.tray && tray) { tray.destroy(); tray = null; }
    if (process.platform === 'win32' && app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!s.startup, args: s.tray ? ['--hidden'] : [] });
  }

  const api = {
    updates: () => updates.view(),
    updateCheck: () => updates.check(true),
    updateNow: () => updates.download(),
    openLookup: (call) => openLookup(String(call || '').toUpperCase(), false),
    pskStart: () => ({ ...engine.psk.seen(), auto: !!engine.settings.pskAuto, popped: !!(pskWin && !pskWin.isDestroyed()) }),
    pskPopped: () => !!(pskWin && !pskWin.isDestroyed()),
    pskSeen: () => { engine.psk.seen(); },
    pskWatch: (call) => engine.psk.watch(call),
    pskOpen: () => openPsk(),
    pskClose: () => { if (pskWin && !pskWin.isDestroyed()) pskWin.close(); show(); },
    openSite: (id) => { const u = { psk: 'https://pskreporter.info/', pskmqtt: 'http://mqtt.pskreporter.info/', osm: 'https://www.openstreetmap.org/copyright' }[id]; if (u) shell.openExternal(u); },
    lookupStart: () => ({ call: lookCall, auto: engine.settings.lookupAuto, top: engine.settings.lookupTop }),
    lookup: (call) => engine.lookup(call),
    worked: (call, dxcc) => engine.worked(call, dxcc),
    photo: (call) => engine.photo(call),
    tryLookup: (d) => engine.tryLookup(d),
    checkLookup: () => engine.checkLookup(),
    openOnQrz: (call) => { if (/^[A-Z0-9/]{3,16}$/.test(call)) shell.openExternal(`https://www.qrz.com/db/${call}`); },
    saveFilter: (f) => engine.saveFilter(f),
    deleteFilter: (id) => engine.deleteFilter(id),
    init: () => ({ state: engine.state(), log: engine.log() }),
    setActive: (id) => engine.setActive(id),
    setAutoSend: (on) => engine.setAutoSend(on),
    saveSettings: async (p) => { const r = await engine.saveSettings(p); if (!r.errors.length) { applyShell(); if (lookWin && !lookWin.isDestroyed()) lookWin.setAlwaysOnTop(!!engine.settings.lookupTop); } return r; },
    retryListen: () => engine.listen(),
    saveProfile: (p) => engine.saveProfile(p),
    deleteProfile: (id) => engine.deleteProfile(id),
    preview: (p) => engine.preview(p),
    saveService: (id, d) => engine.saveService(id, d),
    forgetService: (id) => engine.forgetService(id),
    checkQso: (id) => engine.checkQso(id),
    testService: (id) => engine.testService(id),
    resend: (id, svcs) => engine.resend(id, svcs),
    editQso: (id, c, svcs) => engine.editQso(id, c, svcs),
    deleteQso: (id) => engine.deleteQso(id),
    book: () => ({ ...engine.book, running: !!engine.bookJob }),
    downloadBook: (o) => engine.downloadBook(o),
    stopBook: () => engine.stopBook(),
    openTxt: () => { engine.writeTxt(); return shell.openPath(engine.txtFile); },
    bookSends: () => [...engine.bookSends],
    uploadPlan: (o) => engine.uploadPlan(o).plan,
    uploadStart: (o) => engine.uploadStart(o),
    uploadStop: () => engine.uploadStop(),
    openLogFolder: () => { if (require('node:fs').existsSync(engine.adiFile)) shell.showItemInFolder(engine.adiFile); else shell.openPath(engine.logDir); },
  };

  app.on('second-instance', show);
  app.on('window-all-closed', () => { if (!tray) app.quit(); });
  app.on('before-quit', (e) => {
    quitting = true;
    if (engine && !stopped) { e.preventDefault(); engine.stop().finally(() => { stopped = true; app.quit(); }); }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    const logDir = dev.logDir || path.join(app.getPath('documents'), 'QSO Relay');
    engine = new Engine({ dataDir: app.getPath('userData'), logDir, programDir: app.isPackaged ? path.dirname(app.getPath('exe')) : dev.programDir || '', version: app.getVersion(), crypt, urls: dev.urls || {}, fetch: (u, o) => net.fetch(u, o) });
    mapTiles();
    const early = [];
    engine.on('notice', (n) => (win ? post('notice', n) : early.push(n)));
    engine.on('state', (s) => post('state', s));
    engine.on('qso', (q) => post('qso', q));
    engine.on('booksends', (list) => post('booksends', list));
    engine.on('book', (b) => post('book', b));
    engine.on('book-progress', (n) => post('book-progress', n));
    engine.on('lookup', (call) => { if (engine.settings.lookupAuto || (lookWin && !lookWin.isDestroyed())) openLookup(call, true); else lookCall = call; });
    engine.psk.on('spots', (x) => post('psk-spots', x));
    engine.psk.on('state', (x) => post('psk-state', x));
    engine.on('removed', (id) => post('removed', id));
    updates = new Updater({
      // Only an installed Windows copy can replace itself.
      autoUpdater: app.isPackaged && process.platform === 'win32' ? require('electron-updater').autoUpdater : null,
      baked: require('../package.json').updateRepo, feed: require('../package.json').updateFeed, version: app.getVersion(), dataDir: app.getPath('userData'),
      settings: () => engine.settings, onChange: (u) => post('updates', u),
      beforeInstall: async () => { await engine.stop(); stopped = true; quitting = true; },
      recover: () => { stopped = false; quitting = false; engine.start(); },
    });
    await engine.start();
    updates.start();
    ipcMain.handle('relay', (_e, name, args) => {
      if (!Object.hasOwn(api, name)) throw new Error('Unknown command');
      return api[name](...args);
    });
    require('node:fs').mkdirSync(logDir, { recursive: true });
    applyShell();
    createWindow(process.argv.includes('--hidden') && engine.settings.tray);
    win.webContents.once('did-finish-load', () => early.forEach((n) => post('notice', n)));
  }).catch((e) => { dialog.showErrorBox('QSO Relay could not start', String(e && e.message)); app.exit(1); });
}
