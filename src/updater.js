'use strict';
// Looks for a newer release on GitHub, and installs it when the person says so.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CACHE = 'qso-relay-updater';
const HOURS = 3600000;

// Accepts GI8RPM/qso-relay or a full GitHub address.
function parseRepo(text) {
  const t = String(text || '').trim().replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '').replace(/\/+$/, '');
  const m = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?(?:\/(?:releases|tree|blob)\b.*)?$/.exec(t);
  return m && !/^\.+$/.test(m[2]) ? { owner: m[1], repo: m[2] } : null;
}

// Release notes arrive from GitHub as HTML. Only plain text is ever shown.
function plainNotes(notes) {
  const html = Array.isArray(notes) ? notes.map((n) => n.note || '').join('\n') : String(notes || '');
  return html.replace(/<li[^>]*>/gi, '\n• ').replace(/<(?:br|\/p|\/h\d|\/ul|\/ol|\/div)[^>]*>/gi, '\n').replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n').replace(/\n\s*\n+(?=•)/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 4000);
}

function explain(e, repo) {
  const t = `${(e && e.code) || ''} ${(e && e.message) || e}`;
  if (/NO_PUBLISHED|LATEST_VERSION_NOT_FOUND|\b404\b.*(releases|atom)|(releases|atom).*\b404\b|HTTP_ERROR_404/i.test(t) && !/latest\.yml/i.test(t.split('\n')[0])) return `No release was found at ${repo.owner}/${repo.repo}. The repository must be public and have a published release.`;
  if (/CHANNEL_FILE_NOT_FOUND|latest\.yml/i.test(t)) return 'The newest release has no latest.yml file, so the app cannot update from it.';
  if (/sha512|checksum/i.test(t)) return 'The download did not match the release, so it was thrown away. Try again.';
  if (/ENOTFOUND|ERR_INTERNET|ERR_NAME|ERR_CONNECTION|ERR_NETWORK|ECONN|ETIMEDOUT|EAI_AGAIN|ERR_TIMED_OUT|ERR_PROXY/i.test(t)) return 'GitHub could not be reached. Check your internet connection.';
  return `The update failed: ${String((e && e.message) || e).split('\n')[0].slice(0, 200)}`;
}

class Updater {
  // baked is the repository set when the installer was built; beforeInstall closes things down tidily.
  constructor({ autoUpdater, baked, settings, version, dataDir, onChange, beforeInstall, recover, feed }) {
    Object.assign(this, { au: autoUpdater, baked: parseRepo(baked), settings, version, dataDir, onChange, beforeInstall, recover, feed });
    this.s = { state: 'idle', version: '', notes: '', percent: 0, message: '', manual: false };
    if (!this.au) return;
    this.au.autoDownload = false;
    this.au.autoInstallOnAppQuit = false;
    this.au.allowPrerelease = false;
    this.au.allowDowngrade = false;
    this.au.disableDifferentialDownload = true;
    this.au.logger = null;
    this.au.on('update-available', (i) => this.set({ state: 'available', version: i.version, notes: plainNotes(i.releaseNotes) }));
    this.au.on('update-not-available', () => this.set({ state: 'none', message: `You have the newest version, ${this.version}.` }));
    this.au.on('download-progress', (p) => { const n = Math.floor(p.percent || 0); if (n !== this.s.percent) this.set({ state: 'downloading', percent: n }); });
    this.au.on('update-downloaded', () => this.install());
    this.au.on('error', (e) => this.fail(e));
  }
  get repo() { return this.baked || parseRepo(this.settings().updateRepo); }
  view() { return { ...this.s, repo: this.repo ? `${this.repo.owner}/${this.repo.repo}` : '', baked: !!this.baked, supported: !!this.au }; }
  set(x) { Object.assign(this.s, x); this.onChange(this.view()); }
  fail(e) {
    if (this.s.state === 'installing' && this.recover) this.recover(); // logging was stopped for the install
    const during = ['downloading', 'installing'].includes(this.s.state);
    const message = explain(e, this.repo || { owner: '?', repo: '?' });
    // A routine background check that fails is not worth interrupting anyone for.
    if (during) this.set({ state: 'available', message, failed: true }); else this.set({ state: this.s.manual ? 'error' : 'idle', message });
  }

  start() {
    if (!this.au) return;
    setTimeout(() => this.background(), 10000);
    this.timer = setInterval(() => this.background(), 6 * HOURS);
    setTimeout(() => this.tidy(), 60000);
  }
  background() { if (this.settings().updateCheck && this.repo && ['idle', 'none', 'error'].includes(this.s.state)) this.check(false); }

  async check(manual = true) {
    if (!this.au) return this.view();
    if (['checking', 'downloading', 'installing'].includes(this.s.state)) return this.view();
    if (!this.repo) { this.set({ state: 'error', manual, message: 'Enter the GitHub repository first, such as GI8RPM/qso-relay.' }); return this.view(); }
    this.set({ state: 'checking', manual, message: '', failed: false });
    try {
      // The updater reads its settings from a file, so write one for the repository in use.
      const file = path.join(this.dataDir, 'app-update.yml');
      fs.writeFileSync(file, `updaterCacheDirName: ${CACHE}\n`);
      this.au.updateConfigPath = file;
      this.au.setFeedURL(this.feed || { provider: 'github', ...this.repo });
      await this.au.checkForUpdates();
    } catch (e) { if (this.s.state === 'checking') this.fail(e); }
    if (this.s.state === 'checking') this.set({ state: 'idle' });
    return this.view();
  }
  async download() {
    if (!this.au || this.s.state !== 'available') return;
    this.set({ state: 'downloading', percent: 0, message: '', failed: false });
    try { await this.au.downloadUpdate(); } catch (e) { if (this.s.state === 'downloading') this.fail(e); }
  }
  async install() {
    if (this.s.state === 'installing') return;
    this.set({ state: 'installing', percent: 100 });
    try { await this.beforeInstall(); this.au.quitAndInstall(true, true); } catch (e) { this.fail(e); }
  }
  // The installer that was just used is about 100 MB and no longer needed.
  tidy() {
    if (['downloading', 'installing'].includes(this.s.state)) return;
    const base = process.env.LOCALAPPDATA || (process.platform === 'win32' ? path.join(os.homedir(), 'AppData', 'Local') : '');
    if (base) { try { fs.rmSync(path.join(base, CACHE), { recursive: true, force: true }); } catch { /* still in use; next time */ } }
  }
}

module.exports = { Updater, parseRepo, plainNotes, explain };
