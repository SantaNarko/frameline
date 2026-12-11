// Automatic test: builds a small film with real media, exports it with FFmpeg and checks the result.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function runSelfTest(ctx) {
  const { M, host } = ctx;
  const log = [];
  let ok = true;
  const check = (name, cond, extra = '') => { log.push(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' (' + extra + ')' : ''}`); if (!cond) ok = false; };
  try {
    const prep = await host.selftestPrepare();
    const [red, blue, tone, pic] = prep.files;
    const media = await ctx.importPaths([red, blue, tone, pic]);
    check('import 4 files', media.length === 4);
    const [mr, mb, mt, mp] = media;
    check('probe video', mr.hasVideo && mr.hasAudio && Math.abs(mr.duration - 4) < 0.2 && mr.width === 640, `${mr.width}x${mr.height} ${mr.duration}s`);
    check('probe sound', !mt.hasVideo && mt.hasAudio && Math.abs(mt.duration - 6) < 0.2);
    check('probe picture', mp.isImage && mp.width === 400);
    const P = () => ctx.P;
    const v1 = P().tracks.find((t) => t.name === 'V1').id;
    const a1 = P().tracks.find((t) => t.name === 'A1').id;
    const c1 = ctx.addMediaToTimeline(mr, v1, 0);
    const c2 = ctx.addMediaToTimeline(mb, v1);
    check('clips placed one after another', Math.abs(c2.start - 4) < 1e-3);
    ctx.seek(6);
    ctx.setSelected([c2.id]);
    ctx.splitAtPlayhead();
    const blues = P().clips.filter((c) => c.mediaId === mb.id);
    check('split makes two clips', blues.length === 2 && blues.some((c) => Math.abs(c.start - 6) < 1e-3 && Math.abs(c.in - 2) < 1e-3));
    ctx.undo();
    check('undo split', P().clips.filter((c) => c.mediaId === mb.id).length === 1);
    ctx.redo();
    check('redo split', P().clips.filter((c) => c.mediaId === mb.id).length === 2);
    const c3 = ctx.addMediaToTimeline(mp, v1, 8);
    check('picture clip is 5 s', Math.abs(c3.duration - 5) < 1e-3);
    ctx.addMediaToTimeline(mt, a1, 0);
    // overwrite: drop the red clip again over the middle of the blue ones
    const before = P().clips.length;
    ctx.seek(1);
    ctx.addTitle('title');
    check('title added on top track', P().clips.length === before + 1 && P().clips.some((c) => c.kind === 'text'));
    const dur = M.projectDuration(P());
    check('project length 13 s', Math.abs(dur - 13) < 1e-3, dur.toFixed(2));

    // preview draws something
    ctx.seek(5);
    await sleep(800);
    ctx.drawFrame();
    const px = ctx.pv.getContext('2d').getImageData(Math.floor(ctx.pv.width / 2), Math.floor(ctx.pv.height / 2), 1, 1).data;
    check('preview shows the blue clip', px[2] > 150 && px[0] < 80, Array.from(px).join(','));

    // save and reopen the project
    const text = ctx.serialize();
    await host.writeProject(prep.dir + '/test.frameline', text);
    await ctx.loadProject(text, prep.dir + '/test.frameline');
    check('project reopens', P().clips.length === before + 1 && P().media.length === 4);

    // export
    const out = prep.dir + '/export.mp4';
    const plan = await ctx.buildPlan(out, 'small');
    const t0 = performance.now();
    const res = await host.exportRun(plan);
    check('export runs', res.ok, res.ok ? `${((performance.now() - t0) / 1000).toFixed(1)} s` : res.error);
    if (res.ok) {
      const info = await host.probe(out);
      check('export length', Math.abs(info.duration - 13) < 0.15, info.duration.toFixed(2));
      check('export size and sound', info.width === 1920 && info.height === 1080 && info.hasAudio);
      const at = async (tt) => { const d = await host.selftestFrame(out, tt); const i = (45 * 160 + 80) * 3; return [d[i], d[i + 1], d[i + 2]]; };
      const r = await at(0.3), b = await at(6.5), g = await at(10), tx = await host.selftestFrame(out, 3);
      check('red at 0.3 s', r[0] > 180 && r[1] < 60 && r[2] < 60, r.join(','));
      check('blue at 6.5 s', b[2] > 180 && b[0] < 60, b.join(','));
      check('picture (green) at 10 s', g[1] > 100 && g[0] < 60 && g[2] < 60, g.join(','));
      let white = 0;
      for (let i = 0; i < tx.length; i += 3) if (tx[i] > 200 && tx[i + 1] > 200 && tx[i + 2] > 200) white++;
      check('title text visible at 3 s', white > 0, `${white} white pixels`);
    }
  } catch (e) {
    check('no errors: ' + (e && e.stack ? e.stack : e), false);
  }
  await host.selftestDone(ok, log.join('\n'));
}
