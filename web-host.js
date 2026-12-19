// Frameline without Electron: the same editor in a browser, on Android and on iPhone.
// It gives the page the `host` functions the desktop app normally provides.
// Video work (reading files, exporting) uses ffmpeg compiled to WebAssembly (ffmpeg/ folder),
// so it runs on the device itself. Big or long videos are slower than in the desktop app.
(function () {
  if (window.host) return; // desktop app: Electron already provides it

  var KEY = 'frameline.settings';
  var files = {};   // path -> File picked in this session
  var texts = {};   // path -> text of an opened project
  var urls = {};    // path -> object URL for previews
  var count = 0;
  var progressCb = null;
  var ffmpeg = null, loading = null, mounted = {};
  var phone = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

  // ---------------------------------------------------------------- small screens
  var css = document.createElement('style');
  css.textContent = 'video,canvas{touch-action:none}';
  document.head.appendChild(css);

  // ---------------------------------------------------------------- helpers
  function load() { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { return {}; } }
  function store(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { } }
  function nameOf(p) { return String(p).split(/[\\/]/).pop(); }
  function add(file) {
    var p = 'web/' + (++count) + '/' + file.name;
    files[p] = file;
    return p;
  }
  function urlOf(p) {
    if (!files[p]) return '';
    if (!urls[p]) urls[p] = URL.createObjectURL(files[p]);
    return urls[p];
  }

  function pick(accept, multiple) {
    return new Promise(function (resolve) {
      var inp = document.createElement('input');
      inp.type = 'file'; inp.accept = accept; inp.multiple = !!multiple; inp.style.display = 'none';
      var done = false;
      inp.onchange = function () { done = true; resolve(Array.prototype.slice.call(inp.files || [])); inp.remove(); };
      window.addEventListener('focus', function once() {
        window.removeEventListener('focus', once);
        setTimeout(function () { if (!done) { resolve([]); inp.remove(); } }, 1500);
      });
      document.body.appendChild(inp);
      inp.click();
    });
  }

  var MIME = { mp4: 'video/mp4', gif: 'image/gif', mp3: 'audio/mpeg', png: 'image/png', frameline: 'application/json' };
  function save(name, data) {
    var ext = (name.split('.').pop() || '').toLowerCase();
    var blob = data instanceof Blob ? data : new Blob([data], { type: MIME[ext] || 'application/octet-stream' });
    var file = null;
    try { file = new File([blob], name, { type: blob.type }); } catch (e) { }
    if (phone && file && navigator.canShare && navigator.canShare({ files: [file] })) {
      return navigator.share({ files: [file], title: name }).then(function () { return true; }, function () { return download(blob, name); });
    }
    return Promise.resolve(download(blob, name));
  }
  function download(blob, name) {
    var u = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = u; a.download = name; a.style.display = 'none';
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(u); a.remove(); }, 8000);
    return true;
  }

  // ---------------------------------------------------------------- ffmpeg (WebAssembly)
  function here(rel) { return new URL(rel, location.href).href; }
  function getFFmpeg() {
    if (ffmpeg) return Promise.resolve(ffmpeg);
    if (loading) return loading;
    loading = new Promise(function (resolve, reject) {
      function start() {
        var ff = new window.FFmpegWASM.FFmpeg();
        ff.on('log', function (e) {
          if (ff._logSink) ff._logSink(e.message);
        });
        ff.load({ coreURL: here('ffmpeg/ffmpeg-core.js'), wasmURL: here('ffmpeg/ffmpeg-core.wasm') })
          .then(function () { ffmpeg = ff; mounted = {}; loading = null; resolve(ff); }, function (e) { loading = null; reject(e); });
      }
      if (window.FFmpegWASM) return start();
      var s = document.createElement('script');
      s.src = here('ffmpeg/ffmpeg.js');
      s.onload = start;
      s.onerror = function () { loading = null; reject(new Error('Could not load the video engine')); };
      document.head.appendChild(s);
    });
    return loading;
  }
  // Makes a picked file readable by ffmpeg without copying it (WORKERFS); returns its path inside ffmpeg
  function mount(ff, p) {
    if (mounted[p]) return Promise.resolve(mounted[p]);
    var dir = '/in' + Object.keys(mounted).length;
    return ff.createDir(dir).catch(function () { }).then(function () {
      return ff.mount('WORKERFS', { files: [files[p]] }, dir);
    }).then(function () { mounted[p] = dir + '/' + files[p].name; return mounted[p]; });
  }
  function run(ff, args, onLine) {
    var log = '';
    ff._logSink = function (line) { log += line + '\n'; if (log.length > 2e6) log = log.slice(-1e6); if (onLine) onLine(line); };
    return ff.exec(args).then(function (code) { ff._logSink = null; return { code: code, err: log }; },
      function (e) { ff._logSink = null; return { code: -1, err: log + '\n' + e }; });
  }

  // ---------------------------------------------------------------- waveform peaks without ffmpeg
  function peaks(p, perSecond) {
    var f = files[p];
    if (!f || !(window.AudioContext || window.webkitAudioContext)) return Promise.resolve([]);
    return f.arrayBuffer().then(function (buf) {
      var Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      var ctx = new Ctx(1, 1, 44100);
      return new Promise(function (res, rej) { ctx.decodeAudioData(buf, res, rej); });
    }).then(function (audio) {
      var data = audio.getChannelData(0), step = Math.max(1, Math.floor(audio.sampleRate / perSecond)), out = [];
      for (var i = 0; i < data.length; i += step) {
        var m = 0;
        for (var j = i; j < i + step && j < data.length; j += 4) { var v = Math.abs(data[j]); if (v > m) m = v; }
        out.push(Math.min(255, Math.round(m * 255)));
      }
      return out;
    }).catch(function () { return []; });
  }

  // ---------------------------------------------------------------- the host API
  window.host = {
    web: true,
    pickMedia: function () {
      return pick('video/*,audio/*,image/*,.mkv,.mts,.m2ts,.flac,.opus', true).then(function (l) { return l.map(add); });
    },
    pathOf: function (file) { return file ? add(file) : ''; },
    probe: function (p) {
      var f = files[p];
      var base = { path: p, name: nameOf(p), url: urlOf(p), size: f ? f.size : 0 };
      if (!f) return Promise.resolve(Object.assign(base, { duration: 0, width: 0, height: 0, fps: 0, hasVideo: false, hasAudio: false, isImage: false }));
      return getFFmpeg().then(function (ff) {
        return mount(ff, p).then(function (inside) { return run(ff, ['-hide_banner', '-i', inside]); });
      }).then(function (r) { return Object.assign(base, window.FFCore.parseProbe(r.err, f.name)); });
    },
    proxy: function (p) { return Promise.resolve(urlOf(p) || null); },
    peaks: function (p, perSecond) { return peaks(p, perSecond || 50); },
    fileUrl: function (p) { return Promise.resolve(urlOf(p)); },
    exists: function (p) { return Promise.resolve(!!files[p]); },

    exportPick: function (name) { return Promise.resolve(name); },
    writeBytes: function (p, bytes) { return save(nameOf(p), bytes); },
    exportRun: function (plan) {
      var outName = nameOf(plan.out);
      return getFFmpeg().then(function (ff) {
        var copy = JSON.parse(JSON.stringify(Object.assign({}, plan, { overlays: [] })));
        var jobs = (plan.overlays || []).map(function (o) {
          return ff.writeFile('/ov_' + o.id + '.png', new Uint8Array(o.png));
        });
        copy.clips.forEach(function (c) {
          if (c.path && files[c.path]) jobs.push(mount(ff, c.path).then(function (inside) { c.path = inside; }));
        });
        return Promise.all(jobs).then(function () {
          var png = {};
          (plan.overlays || []).forEach(function (o) { png[o.id] = '/ov_' + o.id + '.png'; });
          copy.out = '/out_' + outName.replace(/[^\w.-]/g, '_');
          var args = window.FFCore.buildFfmpegArgs(copy, png);
          for (var i = 0; i < args.length; i++) if (args[i] === '-preset') args[i + 1] = 'veryfast';
          var total = plan.duration || 1;
          return run(ff, args, function (line) {
            var m = line.match(/time=(\d+):(\d+):([\d.]+)/);
            if (m && progressCb) progressCb(Math.min(1, (+m[1] * 3600 + +m[2] * 60 + +m[3]) / total));
          }).then(function (r) {
            (plan.overlays || []).forEach(function (o) { ff.deleteFile(png[o.id]).catch(function () { }); });
            if (r.code !== 0) return { ok: false, cancelled: false, error: r.err.split('\n').filter(Boolean).slice(-4).join('\n') };
            return ff.readFile(copy.out).then(function (data) {
              ff.deleteFile(copy.out).catch(function () { });
              return save(outName, data).then(function () { return { ok: true, out: outName }; });
            });
          });
        });
      }).catch(function (e) { return { ok: false, error: String(e && e.message || e) }; });
    },
    exportCancel: function () {
      if (ffmpeg) { try { ffmpeg.terminate(); } catch (e) { } ffmpeg = null; mounted = {}; }
      return Promise.resolve();
    },
    onExportProgress: function (cb) { progressCb = cb; },

    openSrt: function () {
      return pick('.srt,text/plain', false).then(function (l) {
        if (!l[0]) return null;
        return l[0].text().then(function (t) { return { path: l[0].name, text: t }; });
      });
    },
    openProject: function () {
      return pick('.frameline,application/json', false).then(function (l) {
        if (!l[0]) return null;
        return l[0].text().then(function (t) { texts[l[0].name] = t; return { path: l[0].name, text: t }; });
      });
    },
    readProject: function (p) { return texts[p] != null ? Promise.resolve({ path: p, text: texts[p] }) : Promise.reject(new Error('Open the project again with Open…')); },
    saveProjectAs: function (name) { return Promise.resolve(name + '.frameline'); },
    writeProject: function (p, text) { texts[p] = text; return save(nameOf(p), new Blob([text], { type: 'application/json' })); },

    recent: function () { return Promise.resolve([]); },
    getSettings: function () {
      var s = load();
      return Promise.resolve({ language: s.language || 'auto', locale: navigator.language || 'en', version: window.FRAMELINE_VERSION || '', platform: 'web' });
    },
    setSettings: function (patch) { store(Object.assign(load(), patch || {})); return Promise.resolve(true); },
    checkUpdates: function () { return Promise.resolve(null); },
    close: function () { return Promise.resolve(); },
    setTitle: function (t) { document.title = t; return Promise.resolve(); },
    showInFolder: function () { return Promise.resolve(); },
    openExternal: function (u) { window.open(u, '_blank', 'noopener'); return Promise.resolve(); },
    onOpenProject: function () { },
    onCloseRequest: function () { },
    selftestFlag: function () { return Promise.resolve(false); },
    selftestPrepare: function () { return Promise.resolve(null); },
    selftestFrame: function () { return Promise.resolve(null); },
    selftestDone: function () { return Promise.resolve(); }
  };
})();
