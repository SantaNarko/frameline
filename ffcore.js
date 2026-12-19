// Shared by the desktop app (main.js) and the browser / phone version (web-host.js):
// turns an export plan into ffmpeg arguments, and reads what `ffmpeg -i` says about a file.
(function (root) {
const num = (v) => Number(v).toFixed(4).replace(/\.?0+$/, '') || '0';

function atempoChain(speed) {
  const parts = [];
  let s = speed;
  while (s > 2) { parts.push('atempo=2'); s /= 2; }
  while (s < 0.5) { parts.push('atempo=0.5'); s /= 0.5; }
  if (Math.abs(s - 1) > 1e-3) parts.push(`atempo=${num(s)}`);
  return parts;
}

function buildFfmpegArgs(plan, pngPaths) {
  const { width: W, height: H, fps, duration } = plan;
  const args = ['-y', '-hide_banner', '-nostdin'];
  const filters = [];
  const audioLabels = [];
  let inputIndex = 0;
  filters.push(`color=c=black:s=${W}x${H}:r=${fps}:d=${num(duration)},format=yuv420p[base0]`);
  let base = 'base0';
  let n = 0;
  for (const c of plan.clips) {
    const speed = c.speed || 1;
    const srcDur = c.duration * speed;
    if (c.kind === 'text' || c.kind === 'image' || c.kind === 'color') {
      const file = c.kind === 'image' ? c.path : pngPaths[c.overlayId];
      args.push('-loop', '1', '-framerate', String(fps), '-t', num(c.duration), '-i', file);
    } else {
      args.push('-ss', num(c.in), '-t', num(srcDur), '-i', c.path);
    }
    const idx = inputIndex++;
    if (c.visual) {
      const v = [];
      v.push(`[${idx}:v]`);
      const chain = [];
      if (c.kind === 'video') chain.push(`setpts=(PTS-STARTPTS)/${num(speed)}`);
      else chain.push('setpts=PTS-STARTPTS');
      chain.push(`fps=${fps}`);
      if (c.kind === 'text' || c.kind === 'color') {
        chain.push('format=rgba');
      } else {
        // fit inside the frame, then apply the clip's own scale
        const fit = Math.min(W / c.srcWidth, H / c.srcHeight) * (c.scale || 1);
        const w = Math.max(2, Math.round((c.srcWidth * fit) / 2) * 2), h = Math.max(2, Math.round((c.srcHeight * fit) / 2) * 2);
        if (c.kenBurns && c.kenBurns !== 'none') {
          // zoom inside the clip's own frame; scaled up 2x first so the slow zoom does not wobble
          const a = num(c.kbAmount ?? 0.2), N = Math.max(1, Math.round(c.duration * fps) - 1);
          const z = c.kenBurns === 'in' ? `1+${a}*on/${N}` : `1+${a}-${a}*on/${N}`;
          chain.push(`scale=${w * 2}:${h * 2}:flags=lanczos`, `zoompan=z='${z}':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${w}x${h}:fps=${fps}`, 'setsar=1', 'format=rgba');
        } else chain.push(`scale=${w}:${h}:flags=lanczos`, 'setsar=1', 'format=rgba');
        if (c.lookFf) chain.push(c.lookFf, 'format=rgba');
        if (c.brightness || c.contrast || c.saturation) {
          const b = 1 + (c.brightness || 0) / 100;
          if (Math.abs(b - 1) > 1e-3) chain.push(`colorchannelmixer=rr=${num(b)}:gg=${num(b)}:bb=${num(b)}`);
          chain.push(`eq=contrast=${num(1 + (c.contrast || 0) / 100)}:saturation=${num(1 + (c.saturation || 0) / 100)}`);
        }
        if (c.rotation) chain.push(`rotate=${num((c.rotation * Math.PI) / 180)}:c=none:ow=rotw(${num((c.rotation * Math.PI) / 180)}):oh=roth(${num((c.rotation * Math.PI) / 180)})`);
      }
      if ((c.opacity ?? 1) < 1) chain.push(`colorchannelmixer=aa=${num(c.opacity)}`);
      if (c.fadeIn > 0) chain.push(`fade=t=in:st=0:d=${num(c.fadeIn)}:alpha=1`);
      if (c.fadeOut > 0) chain.push(`fade=t=out:st=${num(Math.max(0, c.duration - c.fadeOut))}:d=${num(c.fadeOut)}:alpha=1`);
      chain.push(`trim=duration=${num(c.duration)}`);
      chain.push(`setpts=PTS+${num(c.start)}/TB`);
      const lbl = `v${n}`;
      filters.push(`${v.join('')}${chain.join(',')}[${lbl}]`);
      const x = c.kind === 'text' || c.kind === 'color' ? '0' : `(W-w)/2+${num(c.x || 0)}`;
      const y = c.kind === 'text' || c.kind === 'color' ? '0' : `(H-h)/2+${num(c.y || 0)}`;
      const out = `base${n + 1}`;
      filters.push(`[${base}][${lbl}]overlay=x=${x}:y=${y}:eof_action=pass:enable='between(t,${num(c.start)},${num(c.start + c.duration)})'[${out}]`);
      base = out;
      n++;
    }
    if (c.audio && (c.volume ?? 1) > 0) {
      const chain = ['asetpts=PTS-STARTPTS', ...atempoChain(speed), `volume=${num(c.volume ?? 1)}`];
      if (c.audioFadeIn > 0) chain.push(`afade=t=in:st=0:d=${num(c.audioFadeIn)}`);
      if (c.audioFadeOut > 0) chain.push(`afade=t=out:st=${num(Math.max(0, c.duration - c.audioFadeOut))}:d=${num(c.audioFadeOut)}`);
      chain.push(`atrim=duration=${num(c.duration)}`);
      const ms = Math.round(c.start * 1000);
      chain.push(`adelay=${ms}:all=1`, 'aformat=sample_rates=48000:channel_layouts=stereo');
      const lbl = `a${audioLabels.length}`;
      filters.push(`[${idx}:a]${chain.join(',')}[${lbl}]`);
      audioLabels.push(lbl);
    }
  }
  const tg = plan.target;
  let fit = '';
  if (tg && (tg.w !== W || tg.h !== H)) {
    fit = tg.mode === 'fill'
      ? `scale=${tg.w}:${tg.h}:force_original_aspect_ratio=increase:flags=lanczos,crop=${tg.w}:${tg.h},`
      : `scale=${tg.w}:${tg.h}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${tg.w}:${tg.h}:(ow-iw)/2:(oh-ih)/2:color=black,`;
  }
  filters.push(`[${base}]${fit}format=yuv420p[vout]`);
  if (audioLabels.length) filters.push(`${audioLabels.map((l) => `[${l}]`).join('')}amix=inputs=${audioLabels.length}:normalize=0:dropout_transition=0,atrim=duration=${num(duration)},apad=whole_dur=${num(duration)}[aout]`);
  else filters.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${num(duration)}[aout]`);
  const kind = plan.format || 'mp4';
  if (kind === 'gif') {
    const gw = plan.gifWidth || 480, gfps = plan.gifFps || 15;
    filters.push(`[vout]fps=${gfps},scale=${gw}:-2:flags=lanczos,split[g1][g2]`, '[g1]palettegen=stats_mode=diff[gp]', '[g2][gp]paletteuse=dither=bayer:bayer_scale=4[gout]', '[aout]anullsink');
    args.push('-filter_complex', filters.join(';'), '-map', '[gout]', '-loop', '0', '-t', num(duration), plan.out);
    return args;
  }
  if (kind === 'mp3') {
    filters.push('[vout]nullsink');
    args.push('-filter_complex', filters.join(';'), '-map', '[aout]', '-c:a', 'libmp3lame', '-b:a', '192k', '-t', num(duration), plan.out);
    return args;
  }
  const crf = { high: '18', medium: '22', small: '27' }[plan.quality] || '20';
  args.push('-filter_complex', filters.join(';'), '-map', '[vout]', '-map', '[aout]',
    '-c:v', 'libx264', '-preset', plan.quality === 'high' ? 'slow' : 'medium', '-crf', crf, '-pix_fmt', 'yuv420p', '-r', String(fps),
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-t', num(duration), plan.out);
  return args;
}

// What `ffmpeg -i <file>` printed -> duration, size, frame rate, video / audio
function parseProbe(err, file) {
  const info = { duration: 0, width: 0, height: 0, fps: 0, hasVideo: false, hasAudio: false, isImage: false };
  const dur = err.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
  if (dur) info.duration = +dur[1] * 3600 + +dur[2] * 60 + +dur[3];
  const v = err.match(/Stream #[^\n]*Video:[^\n]*?(\d{2,5})x(\d{2,5})[^\n]*/);
  if (v) {
    info.hasVideo = true; info.width = +v[1]; info.height = +v[2];
    const f = v[0].match(/([\d.]+) fps/); if (f) info.fps = +f[1];
    const rot = err.match(/rotate\s*:\s*(-?\d+)|rotation of (-?[\d.]+)/);
    if (rot) { const r = Math.abs(Math.round(+(rot[1] || rot[2]))); if (r === 90 || r === 270) { info.width = +v[2]; info.height = +v[1]; } }
  }
  info.hasAudio = /Stream #[^\n]*Audio:/.test(err);
  info.isImage = /\.(png|jpe?g|webp|bmp|gif)$/i.test(file) && !(/\.gif$/i.test(file) && info.duration > 0.2);
  if (info.isImage) info.duration = 0;
  return info;
}

const api = { num, atempoChain, buildFfmpegArgs, parseProbe };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.FFCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
