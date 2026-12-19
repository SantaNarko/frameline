// Frameline: a free, open-source video editor
const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { buildFfmpegArgs, parseProbe } = require('./renderer/ffcore.js');

let win = null;

// updates from GitHub Releases (Help → Check for Updates…, and once a day by itself)
require('./updater')({
  repo: 'Vakajank-cy/frameline', name: 'Frameline', window: () => win,
  lang: () => { try { const l = readSettings().language; return l && l !== 'auto' ? l : app.getLocale(); } catch { return app.getLocale(); } },
});
let forceClose = false;
let exportProc = null;

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', (_e, argv) => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
  const f = argv.find((a) => /\.frameline$/i.test(a) && fs.existsSync(a));
  if (f) win.webContents.send('open-project', f);
});

function ffmpegPath() {
  let p = require('ffmpeg-static');
  if (p && p.includes('app.asar')) p = p.replace('app.asar', 'app.asar.unpacked');
  if (p && fs.existsSync(p)) return p;
  return 'ffmpeg';
}

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const readSettings = () => { try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; } };
const writeSettings = (s) => { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2)); };
const cacheDir = () => { const d = path.join(app.getPath('userData'), 'cache'); fs.mkdirSync(d, { recursive: true }); return d; };

function createWindow() {
  const s = readSettings();
  win = new BrowserWindow({
    width: 1500, height: 920, minWidth: 1100, minHeight: 680, show: false,
    backgroundColor: '#17181b', title: 'Frameline',
    icon: path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: false, backgroundThrottling: false },
  });
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
  if (s.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.on('close', (e) => {
    const st = readSettings();
    st.maximized = win.isMaximized();
    writeSettings(st);
    if (!forceClose) { e.preventDefault(); win.webContents.send('close-request'); }
  });
  win.webContents.on('did-finish-load', () => {
    const f = process.argv.find((a) => /\.frameline$/i.test(a) && fs.existsSync(a));
    if (f) win.webContents.send('open-project', f);
  });
}

// ---------- media ----------
const MEDIA_EXT = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'mts', 'm2ts', 'wmv', 'flv', '3gp', 'mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'];

ipcMain.handle('media:pick', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Video, audio and pictures', extensions: MEDIA_EXT }, { name: 'All files', extensions: ['*'] }] });
  return r.canceled ? [] : r.filePaths;
});

function runFfmpeg(args, onStderr) {
  return new Promise((resolve) => {
    const p = spawn(ffmpegPath(), args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { const s = d.toString(); err += s; if (err.length > 2e6) err = err.slice(-1e6); onStderr && onStderr(s); });
    p.on('close', (code) => resolve({ code, err }));
    p.on('error', (e) => resolve({ code: -1, err: String(e) }));
    return p;
  });
}

ipcMain.handle('media:probe', async (_e, file) => {
  const { err } = await runFfmpeg(['-hide_banner', '-i', file]);
  const info = Object.assign({ path: file, name: path.basename(file), url: pathToFileURL(file).href, size: 0 }, parseProbe(err, file));
  try { info.size = fs.statSync(file).size; } catch {}
  return info;
});

// Make a small H.264 copy for previewing formats the built-in player cannot play
ipcMain.handle('media:proxy', async (e, file) => {
  const key = crypto.createHash('sha1').update(file + fs.statSync(file).mtimeMs).digest('hex').slice(0, 16);
  const out = path.join(cacheDir(), `proxy-${key}.mp4`);
  if (fs.existsSync(out)) return pathToFileURL(out).href;
  const tmp = out + '.part.mp4';
  const { code } = await runFfmpeg(['-y', '-hide_banner', '-i', file, '-vf', "scale='min(1280,iw)':-2", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', tmp]);
  if (code !== 0) return null;
  fs.renameSync(tmp, out);
  return pathToFileURL(out).href;
});

// Decode audio to a small peak list for waveforms
ipcMain.handle('media:peaks', async (_e, file, perSecond = 50) => {
  return new Promise((resolve) => {
    const p = spawn(ffmpegPath(), ['-hide_banner', '-i', file, '-vn', '-ac', '1', '-ar', String(perSecond * 64), '-f', 's16le', '-'], { windowsHide: true });
    const peaks = [];
    let carry = Buffer.alloc(0);
    p.stdout.on('data', (d) => {
      const buf = Buffer.concat([carry, d]);
      const n = Math.floor(buf.length / 128);
      for (let i = 0; i < n; i++) {
        let m = 0;
        for (let j = 0; j < 64; j++) { const v = Math.abs(buf.readInt16LE(i * 128 + j * 2)); if (v > m) m = v; }
        peaks.push(Math.round((m / 32768) * 255));
      }
      carry = buf.subarray(n * 128);
    });
    p.on('close', () => resolve(peaks));
    p.on('error', () => resolve([]));
  });
});

// ---------- export ----------
ipcMain.handle('export:pick', async (_e, name, kind = 'mp4') => {
  const f = { mp4: { name: 'MP4 video', extensions: ['mp4'] }, gif: { name: 'GIF animation', extensions: ['gif'] }, mp3: { name: 'MP3 sound', extensions: ['mp3'] }, png: { name: 'PNG picture', extensions: ['png'] } }[kind];
  const where = kind === 'mp3' ? app.getPath('music') : kind === 'png' ? app.getPath('pictures') : app.getPath('videos');
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(where, name), filters: [f] });
  return r.canceled ? null : r.filePath;
});

ipcMain.handle('export:run', async (_e, plan) => {
  // plan: { out, width, height, fps, duration, quality, overlays: [{id, png (Uint8Array)}], clips: [...] }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frameline-'));
  try {
    const pngPaths = {};
    for (const o of plan.overlays || []) {
      const p = path.join(tmpDir, `${o.id}.png`);
      fs.writeFileSync(p, Buffer.from(o.png));
      pngPaths[o.id] = p;
    }
    const args = buildFfmpegArgs(plan, pngPaths);
    fs.writeFileSync(path.join(tmpDir, 'command.txt'), args.join('\n'));
    const total = plan.duration;
    let lastErr = '';
    const res = await new Promise((resolve) => {
      exportProc = spawn(ffmpegPath(), args, { windowsHide: true });
      exportProc.stderr.on('data', (d) => {
        const s = d.toString();
        lastErr = (lastErr + s).slice(-6000);
        const m = s.match(/time=(\d+):(\d+):([\d.]+)/);
        if (m && win) win.webContents.send('export:progress', Math.min(1, (+m[1] * 3600 + +m[2] * 60 + +m[3]) / total));
      });
      exportProc.on('close', (code, signal) => resolve({ code, signal }));
      exportProc.on('error', (e) => resolve({ code: -1, error: String(e) }));
    });
    exportProc = null;
    if (res.code !== 0) {
      try { fs.unlinkSync(plan.out); } catch {}
      return { ok: false, cancelled: !!res.signal, error: lastErr.split('\n').filter(Boolean).slice(-4).join('\n') };
    }
    return { ok: true, out: plan.out };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

ipcMain.handle('file:writeBytes', (_e, p, bytes) => { fs.writeFileSync(p, Buffer.from(bytes)); return true; });
ipcMain.handle('srt:open', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Subtitles', extensions: ['srt'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  return { path: r.filePaths[0], text: fs.readFileSync(r.filePaths[0], 'utf8') };
});
ipcMain.handle('export:cancel', () => { if (exportProc) exportProc.kill('SIGTERM'); });

// ---------- projects ----------
ipcMain.handle('project:open', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Frameline project', extensions: ['frameline'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  return { path: r.filePaths[0], text: fs.readFileSync(r.filePaths[0], 'utf8') };
});
ipcMain.handle('project:read', (_e, p) => ({ path: p, text: fs.readFileSync(p, 'utf8') }));
ipcMain.handle('project:saveAs', async (_e, name) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('videos'), name + '.frameline'), filters: [{ name: 'Frameline project', extensions: ['frameline'] }] });
  return r.canceled ? null : r.filePath;
});
ipcMain.handle('project:write', (_e, p, text) => {
  fs.writeFileSync(p, text);
  const s = readSettings();
  s.recent = [p, ...(s.recent || []).filter((x) => x !== p)].slice(0, 8);
  writeSettings(s);
  return true;
});
ipcMain.handle('file:exists', (_e, p) => fs.existsSync(p));
ipcMain.handle('file:url', (_e, p) => pathToFileURL(p).href);
ipcMain.handle('recent:list', () => (readSettings().recent || []).filter((p) => fs.existsSync(p)));
ipcMain.handle('settings:get', () => { const s = readSettings(); return { language: s.language || 'auto', locale: app.getLocale(), version: app.getVersion(), platform: process.platform }; });
ipcMain.handle('settings:set', (_e, patch) => { writeSettings(Object.assign(readSettings(), patch)); return true; });
ipcMain.handle('app:close', () => { forceClose = true; win.close(); });
ipcMain.handle('app:title', (_e, t) => win && win.setTitle(t));
ipcMain.handle('shell:show', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('shell:open', (_e, u) => shell.openExternal(u));

// ---------- self test ----------
ipcMain.handle('selftest:prepare', async () => {
  const i = process.argv.indexOf('--selftest');
  if (i < 0) return null;
  const dir = process.argv[i + 1] && !process.argv[i + 1].startsWith('-') ? path.resolve(process.argv[i + 1]) : path.join(os.tmpdir(), 'frameline-selftest');
  fs.mkdirSync(dir, { recursive: true });
  // make test media with ffmpeg: two coloured clips with tones, and a picture
  const a = path.join(dir, 'red.mp4'), b = path.join(dir, 'blue.mp4'), m = path.join(dir, 'tone.wav'), pic = path.join(dir, 'pic.png');
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'color=c=red:s=640x360:r=30:d=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', a]);
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'color=c=blue:s=1280x720:r=30:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', b]);
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=6', m]);
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'color=c=green:s=400x400:d=1', '-frames:v', '1', pic]);
  return { dir, files: [a, b, m, pic] };
});
ipcMain.handle('selftest:frame', async (_e, file, t) => {
  // read one decoded pixel row from the export to check its colours
  const p = spawn(ffmpegPath(), ['-hide_banner', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', 'scale=160:90', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { windowsHide: true });
  const chunks = [];
  p.stdout.on('data', (d) => chunks.push(d));
  await new Promise((r) => p.on('close', r));
  return new Uint8Array(Buffer.concat(chunks));
});
ipcMain.handle('selftest:done', (_e, ok, log) => {
  console.log(log);
  console.log(ok ? 'FRAMELINE SELFTEST PASSED' : 'FRAMELINE SELFTEST FAILED');
  forceClose = true;
  app.exit(ok ? 0 : 1);
});
ipcMain.handle('selftest:flag', () => process.argv.includes('--selftest'));

app.whenReady().then(() => { app.setAppUserModelId('com.vakajank.frameline'); createWindow(); });
app.on('window-all-closed', () => app.quit());
