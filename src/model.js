// Project model: media, tracks and clips, with undo and timeline editing rules
let nextId = 1;
export const uid = (p = 'c') => `${p}${Date.now().toString(36)}${(nextId++).toString(36)}`;
export const EPS = 1e-4;

export function newProject(name, width = 1920, height = 1080, fps = 30) {
  return {
    format: 'frameline', version: 1, name, width, height, fps,
    media: [],
    tracks: [
      { id: uid('t'), kind: 'video', name: 'V2', muted: false, hidden: false },
      { id: uid('t'), kind: 'video', name: 'V1', muted: false, hidden: false },
      { id: uid('t'), kind: 'audio', name: 'A1', muted: false, hidden: false },
      { id: uid('t'), kind: 'audio', name: 'A2', muted: false, hidden: false },
    ],
    clips: [],
  };
}

export function clipDefaults(kind) {
  return {
    id: uid('c'), kind, mediaId: null, track: null, start: 0, duration: 5, in: 0, speed: 1,
    volume: 1, opacity: 1, scale: 1, x: 0, y: 0, rotation: 0, fadeIn: 0, fadeOut: 0,
    audioFadeIn: 0, audioFadeOut: 0, brightness: 0, contrast: 0, saturation: 0,
    text: null, color: '#000000', name: '',
  };
}

export function textDefaults(style = 'title') {
  const base = { value: 'Your title', font: 'Arial', size: 110, color: '#ffffff', bold: true, italic: false, align: 'center', x: 0.5, y: 0.5, box: false, boxColor: '#000000', boxOpacity: 0.6, shadow: true };
  if (style === 'lower') return { ...base, value: 'Name Surname\nWhat they do', size: 56, align: 'left', x: 0.08, y: 0.8, box: true, bold: false };
  if (style === 'subtitle') return { ...base, value: 'Subtitle text', size: 54, y: 0.88, bold: false, box: true, boxOpacity: 0.55 };
  return base;
}

export const isVisualKind = (k) => k === 'video' || k === 'image' || k === 'text' || k === 'color';
export const trackKindFor = (clipKind) => (clipKind === 'audio' ? 'audio' : 'video');
export const clipEnd = (c) => c.start + c.duration;

export class History {
  constructor() { this.past = []; this.future = []; }
  snapshot(p) { return JSON.stringify({ tracks: p.tracks, clips: p.clips, width: p.width, height: p.height, fps: p.fps, name: p.name }); }
  push(p, label) { this.past.push({ label, s: this.snapshot(p) }); if (this.past.length > 150) this.past.shift(); this.future = []; }
  undo(p) { const h = this.past.pop(); if (!h) return null; this.future.push({ label: h.label, s: this.snapshot(p) }); Object.assign(p, JSON.parse(h.s)); return h.label; }
  redo(p) { const h = this.future.pop(); if (!h) return null; this.past.push({ label: h.label, s: this.snapshot(p) }); Object.assign(p, JSON.parse(h.s)); return h.label; }
}

export function projectDuration(p) {
  return p.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
}

/** Maximum length a clip can have, given its media (Infinity for pictures, titles, colours). */
export function maxSourceDuration(p, c) {
  const m = p.media.find((x) => x.id === c.mediaId);
  if (!m || m.isImage || c.kind === 'text' || c.kind === 'color') return Infinity;
  return m.duration;
}

/** Remove whatever is under [start, end) on a track (overwrite edit). */
export function clearRange(p, trackId, start, end, exceptId) {
  const out = [];
  for (const c of p.clips) {
    if (c.track !== trackId || c.id === exceptId) { out.push(c); continue; }
    const s = c.start, e = clipEnd(c);
    if (e <= start + EPS || s >= end - EPS) { out.push(c); continue; }
    if (s >= start - EPS && e <= end + EPS) continue; // fully covered
    if (s < start && e > end) { // split around the gap
      const right = { ...structuredClone(c), id: uid('c') };
      c.duration = start - s;
      const cut = end - s;
      right.start = end;
      right.in = c.in + cut * c.speed;
      right.duration = e - end;
      right.fadeIn = 0; c.fadeOut = 0;
      out.push(c, right);
      continue;
    }
    if (s < start) { c.duration = start - s; out.push(c); continue; }
    // overlaps the end of the range: trim the front
    const cut = end - s;
    c.start = end;
    c.in += cut * c.speed;
    c.duration = e - end;
    out.push(c);
  }
  p.clips = out;
}

export function placeClip(p, clip) {
  clearRange(p, clip.track, clip.start, clipEnd(clip), clip.id);
  if (!p.clips.includes(clip)) p.clips.push(clip);
}

export function splitClip(p, c, t) {
  if (t <= c.start + EPS || t >= clipEnd(c) - EPS) return null;
  const right = { ...structuredClone(c), id: uid('c') };
  const cut = t - c.start;
  right.start = t;
  right.in = c.in + cut * c.speed;
  right.duration = c.duration - cut;
  right.fadeIn = 0;
  right.audioFadeIn = 0;
  c.duration = cut;
  c.fadeOut = 0;
  c.audioFadeOut = 0;
  p.clips.push(right);
  return right;
}

export function rippleDelete(p, ids) {
  const gone = p.clips.filter((c) => ids.includes(c.id));
  p.clips = p.clips.filter((c) => !ids.includes(c.id));
  for (const g of gone.sort((a, b) => b.start - a.start)) {
    for (const c of p.clips) if (c.track === g.track && c.start >= clipEnd(g) - EPS) c.start -= g.duration;
  }
}

export function editPoints(p) {
  const s = new Set([0]);
  for (const c of p.clips) { s.add(+c.start.toFixed(4)); s.add(+clipEnd(c).toFixed(4)); }
  return [...s].sort((a, b) => a - b);
}

/** Visual clips at time t, bottom layer first. */
export function visualStackAt(p, t) {
  const order = p.tracks.filter((tr) => tr.kind === 'video' && !tr.hidden).reverse();
  const out = [];
  for (const tr of order) {
    const c = p.clips.find((x) => x.track === tr.id && t >= x.start - EPS && t < clipEnd(x) - EPS);
    if (c && isVisualKind(c.kind)) out.push(c);
  }
  return out;
}

/** Fade multiplier (0..1) for a clip at time t. */
export function fadeAt(c, t, inKey = 'fadeIn', outKey = 'fadeOut') {
  const local = t - c.start;
  let f = 1;
  if (c[inKey] > 0 && local < c[inKey]) f = Math.min(f, local / c[inKey]);
  if (c[outKey] > 0 && local > c.duration - c[outKey]) f = Math.min(f, (c.duration - local) / c[outKey]);
  return Math.max(0, Math.min(1, f));
}
