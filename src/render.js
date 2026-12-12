// Drawing a frame of the project (used for the preview and for titles in the export)
import { fadeAt, lookById, kenBurnsZoom } from './model.js';

export function textFont(t, scale = 1) {
  return `${t.italic ? 'italic ' : ''}${t.bold ? '700' : '400'} ${Math.max(1, t.size * scale)}px ${JSON.stringify(t.font || 'Arial')}, sans-serif`;
}

/** Draw a title in project coordinates (ctx already scaled so 1 unit = 1 project pixel). */
export function drawText(ctx, t, W, H) {
  const lines = String(t.value || '').split('\n');
  ctx.save();
  ctx.font = textFont(t);
  ctx.textBaseline = 'middle';
  const lh = t.size * 1.2;
  const widths = lines.map((l) => ctx.measureText(l).width);
  const bw = Math.max(1, ...widths), bh = lh * lines.length;
  const ax = t.x * W, ay = t.y * H;
  let left = t.align === 'center' ? ax - bw / 2 : t.align === 'right' ? ax - bw : ax;
  const top = ay - bh / 2;
  if (t.box) {
    const pad = t.size * 0.35;
    ctx.globalAlpha = t.boxOpacity ?? 0.6;
    ctx.fillStyle = t.boxColor || '#000';
    ctx.beginPath();
    ctx.roundRect(left - pad, top - pad * 0.6, bw + pad * 2, bh + pad * 1.2, t.size * 0.18);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  ctx.fillStyle = t.color || '#fff';
  if (t.shadow && !t.box) { ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = t.size * 0.12; ctx.shadowOffsetY = t.size * 0.04; }
  lines.forEach((l, i) => {
    const w = widths[i];
    const x = t.align === 'center' ? left + (bw - w) / 2 : t.align === 'right' ? left + bw - w : left;
    ctx.fillText(l, x, top + lh * (i + 0.5));
  });
  ctx.restore();
  return { x: left, y: top, w: bw, h: bh };
}

/** Draw one visual clip. `source` is a video/img element (or null for titles and colours). */
export function drawClip(ctx, p, c, source, t) {
  const W = p.width, H = p.height;
  const alpha = (c.opacity ?? 1) * fadeAt(c, t);
  if (alpha <= 0.001) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  if (c.kind === 'color') {
    ctx.fillStyle = c.color || '#000';
    ctx.fillRect(0, 0, W, H);
  } else if (c.kind === 'text') {
    if (c.text) drawText(ctx, c.text, W, H);
  } else if (source) {
    const sw = source.videoWidth || source.naturalWidth || source.width, sh = source.videoHeight || source.naturalHeight || source.height;
    if (sw && sh) {
      const fit = Math.min(W / sw, H / sh) * (c.scale || 1);
      const w = sw * fit, h = sh * fit;
      ctx.translate(W / 2 + (c.x || 0), H / 2 + (c.y || 0));
      if (c.rotation) ctx.rotate((c.rotation * Math.PI) / 180);
      const f = [];
      if (c.brightness) f.push(`brightness(${1 + c.brightness / 100})`);
      if (c.contrast) f.push(`contrast(${1 + c.contrast / 100})`);
      if (c.saturation) f.push(`saturate(${1 + c.saturation / 100})`);
      const look = lookById(c.look).css;
      if (look) f.push(look);
      if (f.length) ctx.filter = f.join(' ');
      ctx.imageSmoothingQuality = 'high';
      const z = kenBurnsZoom(c, t);
      if (z !== 1) { ctx.beginPath(); ctx.rect(-w / 2, -h / 2, w, h); ctx.clip(); }
      ctx.drawImage(source, (-w * z) / 2, (-h * z) / 2, w * z, h * z);
    }
  }
  ctx.restore();
}

/** Render a title or colour clip as a full-frame PNG for ffmpeg. */
export async function overlayPng(p, c) {
  const cv = document.createElement('canvas');
  cv.width = p.width;
  cv.height = p.height;
  const ctx = cv.getContext('2d');
  if (c.kind === 'color') { ctx.fillStyle = c.color || '#000'; ctx.fillRect(0, 0, p.width, p.height); }
  else if (c.text) drawText(ctx, c.text, p.width, p.height);
  const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}
