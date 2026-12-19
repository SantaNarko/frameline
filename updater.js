// Updates from GitHub Releases, the same in every Vakajank-cy desktop app.
//
//   require('./updater')({ repo: 'Vakajank-cy/prism', name: 'Prism' });
//
// - Looks for a newer release a few seconds after start (at most once a day) and when
//   the app asks (ipc 'updater:check', e.g. a "Check for updates" button).
// - Windows: downloads the new installer, installs it silently and opens the app again.
//   The portable .exe and the Linux AppImage replace themselves. Mac opens the download page.
// - Only reads public release information; nothing about the user is sent anywhere.
'use strict';
const { app, dialog, net, shell, ipcMain, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const DAY = 20 * 3600 * 1000;

function newerThan(a, b) {
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return true;
    if ((pa[i] || 0) < (pb[i] || 0)) return false;
  }
  return false;
}

/** Which file of the release this computer needs, and how it gets installed. */
function pickAsset(assets, platform = process.platform, env = process.env) {
  const find = (rx, not) => (assets || []).find((a) => rx.test(a.name) && !(not && not.test(a.name)));
  if (platform === 'win32') {
    if (env.PORTABLE_EXECUTABLE_FILE) {
      const a = find(/portable.*\.exe$/i);
      if (a) return { asset: a, how: 'portable' };
    }
    const a = find(/setup.*\.exe$/i, /server/i);
    if (a) return { asset: a, how: 'installer' };
  }
  if (platform === 'linux' && env.APPIMAGE) {
    const a = find(/\.AppImage$/i);
    if (a) return { asset: a, how: 'appimage' };
  }
  return { asset: null, how: 'page' };
}

module.exports = function setupUpdater(opts) {
  const repo = opts.repo;
  const name = opts.name || app.getName();
  const current = opts.version || process.env.UPDATER_FAKE_VERSION || app.getVersion();
  const lt = () => String(opts.lang ? opts.lang() : app.getLocale()).toLowerCase().startsWith('lt');
  const T = (l, e) => (lt() ? l : e);
  const stateFile = () => path.join(app.getPath('userData'), 'updater.json');
  const readState = () => { try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return {}; } };
  const writeState = (s) => { try { fs.writeFileSync(stateFile(), JSON.stringify({ ...readState(), ...s })); } catch {} };
  const win = () => (opts.window && opts.window()) || BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null;
  let busy = false;

  async function latestRelease() {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await net.fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': name + '-updater' }, signal: ctl.signal,
      });
      if (!r.ok) throw new Error('GitHub: HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }

  async function download(url, dest, onProgress) {
    const r = await net.fetch(url, { headers: { 'User-Agent': name + '-updater' } });
    if (!r.ok || !r.body) throw new Error('download: HTTP ' + r.status);
    const total = Number(r.headers.get('content-length')) || 0;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const out = fs.createWriteStream(dest);
    const reader = r.body.getReader();
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (!out.write(Buffer.from(value))) await new Promise((res) => out.once('drain', res));
      if (total) onProgress(got / total);
    }
    await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())));
    if (total && got !== total) throw new Error('download incomplete');
  }

  /**
   * Writes a tiny script that waits until this app has really closed, installs, and starts it again.
   * (Not `timeout`: in a hidden window it fails at once, so the installer used to start while the
   * app was still open, removed the old files and could not write the new ones.)
   */
  function runAfterExit(lines) {
    const dir = path.join(os.tmpdir(), name.replace(/\W+/g, '') + '-update');
    fs.mkdirSync(dir, { recursive: true });
    const cmd = path.join(dir, 'update.cmd');
    const exeName = path.basename(process.execPath);
    fs.writeFileSync(cmd, [
      '@echo off',
      'setlocal',
      'set n=0',
      ':wait',
      // every window and helper of the app (they share the .exe name) must be gone, at most ~40 s
      `tasklist /FI "IMAGENAME eq ${exeName}" /NH 2>nul | "%SystemRoot%\\System32\\find.exe" /I "${exeName}" >nul || goto go`,
      'set /a n+=1',
      'if %n% geq 40 taskkill /F /IM "' + exeName + '" >nul 2>&1',
      'if %n% geq 45 goto go',
      'ping -n 2 127.0.0.1 >nul',
      'goto wait',
      ':go',
      'ping -n 2 127.0.0.1 >nul',
      ...lines, '',
    ].join('\r\n'));
    spawn('cmd.exe', ['/c', cmd], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    app.exit(0);
  }

  async function install(rel, pick) {
    const w = win();
    const dir = path.join(os.tmpdir(), name.replace(/\W+/g, '') + '-update');
    const file = path.join(dir, pick.asset.name);
    const progress = (f) => { if (w && !w.isDestroyed()) w.setProgressBar(f); };
    progress(0.01);
    try {
      await download(pick.asset.browser_download_url, file, progress);
    } finally { progress(-1); }
    const exe = process.execPath;
    if (pick.how === 'installer') {
      // Nova Setup / NSIS: /S installs quietly into the folder it is already in.
      // If the quiet install did not work, open the installer window so nothing is left broken.
      runAfterExit([
        `"${file}" /S`,
        'ping -n 2 127.0.0.1 >nul',
        `if exist "${exe}" (start "" "${exe}") else (start "" "${file}")`,
      ]);
    } else if (pick.how === 'portable') {
      const target = process.env.PORTABLE_EXECUTABLE_FILE;
      runAfterExit([`move /y "${file}" "${target}" >nul`, `start "" "${target}"`]);
    } else if (pick.how === 'appimage') {
      const target = process.env.APPIMAGE;
      fs.chmodSync(file, 0o755);
      fs.renameSync(file, target);
      spawn(target, [], { detached: true, stdio: 'ignore' }).unref();
      app.exit(0);
    }
  }

  async function check(manual) {
    if (busy) return { busy: true };
    busy = true;
    try {
      const rel = await latestRelease();
      writeState({ lastCheck: Date.now() });
      const latest = String(rel.tag_name || '').replace(/^v/, '');
      const newer = newerThan(latest, current);
      if (!newer) {
        if (manual) await dialog.showMessageBox(win(), { type: 'info', title: name, message: T(`Turite naujausią versiją (${current}).`, `You have the newest version (${current}).`) });
        return { newer: false, current, latest };
      }
      if (!manual && readState().skip === latest) return { newer: true, skipped: true, current, latest };
      const pick = pickAsset(rel.assets);
      const notes = String(rel.body || '').replace(/\r/g, '').split(/\n#{1,3}\s*(Downloads?|Atsisiųsti|Files)\b/i)[0].replace(/\|[^\n]*\|/g, '').replace(/\*\*/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 700);
      const auto = pick.how !== 'page';
      const r = await dialog.showMessageBox(win(), {
        type: 'info', title: name, noLink: true, defaultId: 0, cancelId: 1,
        message: T(`Yra nauja ${name} versija: ${latest}`, `${name} ${latest} is available`),
        detail: T(`Dabar turite ${current}.`, `You have ${current}.`) + (notes ? '\n\n' + notes : '') +
          (auto ? '\n\n' + T('Atnaujinimas atsisiųs ir įsidiegs pats, tada programa atsidarys iš naujo.', 'The update downloads and installs by itself, then the app opens again.') : ''),
        buttons: [auto ? T('Atnaujinti dabar', 'Update now') : T('Atsisiųsti', 'Download'), T('Vėliau', 'Later'), T('Praleisti šią versiją', 'Skip this version')],
      });
      if (r.response === 2) { writeState({ skip: latest }); return { newer: true, current, latest }; }
      if (r.response !== 0) return { newer: true, current, latest };
      if (!auto) { shell.openExternal(rel.html_url); return { newer: true, current, latest, opened: true }; }
      await install(rel, pick);
      return { newer: true, current, latest, installing: true };
    } catch (e) {
      if (manual) dialog.showMessageBox(win(), { type: 'warning', title: name, message: T('Nepavyko patikrinti atnaujinimų.', 'Could not check for updates.'), detail: String(e.message || e) });
      return { error: String(e.message || e) };
    } finally { busy = false; }
  }

  ipcMain.handle('updater:check', () => check(true));
  ipcMain.handle('updater:version', () => current);
  app.whenReady().then(() => {
    if (opts.auto === false || process.env.UPDATER_OFF) return;
    if (Date.now() - (readState().lastCheck || 0) < DAY && !process.env.UPDATER_FAKE_VERSION) return;
    setTimeout(() => check(false), opts.delay || 8000);
  });
  return { check };
};

module.exports.newerThan = newerThan;
module.exports.pickAsset = pickAsset;
