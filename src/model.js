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
    markers: [],
  };
}

export function clipDefaults(kind) {
  return {
    id: uid('c'), kind, mediaId: null, track: null, start: 0, duration: 5, in: 0, speed: 1,
    volume: 1, opacity: 1, scale: 1, x: 0, y: 0, rotation: 0, fadeIn: 0, fadeOut: 0,
    audioFadeIn: 0, audioFadeOut: 0, brightness: 0, contrast: 0, saturation: 0,
    text: null, color: '#000000', name: '',
    look: 'none', kenBurns: 'none', kbAmount: 0.2,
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
  snapshot(p) { return JSON.stringify({ tracks: p.tracks, clips: p.clips, markers: p.markers || [], width: p.width, height: p.height, fps: p.fps, name: p.name }); }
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

/** Colour looks: `css` for the preview, `ff` for the ffmpeg export (they match closely). */
export const LOOKS = [
  { id: 'none', name: 'None', css: '', ff: '' },
  { id: 'cinematic', name: 'Cinematic', css: 'contrast(1.15) saturate(0.88) sepia(0.12) hue-rotate(-10deg)', ff: 'eq=contrast=1.15:saturation=0.88,colorbalance=rs=-0.06:bs=0.08:rh=0.08:bh=-0.06' },
  { id: 'vintage', name: 'Vintage', css: 'sepia(0.45) contrast(0.9) brightness(1.05) saturate(0.85)', ff: 'curves=preset=vintage,eq=saturation=0.85' },
  { id: 'bw', name: 'Black & White', css: 'grayscale(1) contrast(1.1)', ff: 'hue=s=0,eq=contrast=1.1' },
  { id: 'warm', name: 'Warm', css: 'sepia(0.22) saturate(1.15) brightness(1.03)', ff: 'colorbalance=rs=0.10:gs=0.02:bs=-0.10:rm=0.08:bm=-0.08,eq=saturation=1.1' },
  { id: 'cool', name: 'Cool', css: 'sepia(0.25) hue-rotate(175deg) saturate(1.1) brightness(1.02)', ff: 'colorbalance=rs=-0.08:bs=0.12:rm=-0.06:bm=0.10' },
  { id: 'vivid', name: 'Vivid', css: 'saturate(1.45) contrast(1.08)', ff: 'eq=saturation=1.45:contrast=1.08' },
  { id: 'matte', name: 'Matte', css: 'contrast(0.82) brightness(1.08) saturate(0.85)', ff: 'eq=contrast=0.82:brightness=0.05:saturation=0.85' },
];
export const lookById = (id) => LOOKS.find((l) => l.id === id) || LOOKS[0];

/** Ken Burns zoom (1 = no zoom) for a clip at time t. */
export function kenBurnsZoom(c, t) {
  if (!c.kenBurns || c.kenBurns === 'none') return 1;
  const a = c.kbAmount ?? 0.2;
  const k = Math.max(0, Math.min(1, (t - c.start) / Math.max(0.001, c.duration)));
  return c.kenBurns === 'in' ? 1 + a * k : 1 + a * (1 - k);
}

/** Read an .srt subtitle file into [{start, end, text}] (seconds). */
export function parseSrt(text) {
  const out = [];
  const time = (s) => { const m = s.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, '0').slice(0, 3) / 1000 : null; };
  for (const block of String(text).replace(/^﻿/, '').replace(/\r/g, '').split(/\n\s*\n/)) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = lines[i].split('-->');
    const start = time(a), end = time(b);
    const body = lines.slice(i + 1).join('\n').replace(/<[^>]+>/g, '').trim();
    if (start == null || end == null || end <= start || !body) continue;
    out.push({ start, end, text: body });
  }
  return out;
}
