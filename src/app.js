// Frameline renderer
import ICONS from './icons.js';
import * as M from './model.js';
import { drawClip, overlayPng } from './render.js';
import { t, setLang, getLang } from './i18n.js';
import { runSelfTest } from './selftest.js';

const $ = (s, el = document) => el.querySelector(s);
const host = window.host;
const isMac = navigator.platform.toUpperCase().includes('MAC');
const icon = (n) => `<svg class="i" viewBox="0 0 24 24">${ICONS[n] || ''}</svg>`;
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// ------------------------------------------------------------------ state
let P = M.newProject(t('Untitled project'));
let projectPath = null;
let dirty = false;
const hist = new M.History();
let time = 0;
let playing = false;
let selected = new Set();
let pps = 60; // timeline pixels per second
let snapping = true;
let clipboardClips = null;
const mediaState = new Map(); // mediaId -> { thumb, peaks, previewUrl, failed, busy }

function markDirty() { dirty = true; updateTitle(); }
function commit(label, fn) { hist.push(P, label); fn(); markDirty(); afterChange(); }
function afterChange() { renderTimeline(); renderInspector(); renderBin(); seek(time, true); }

// ------------------------------------------------------------------ media
function mediaById(id) { return P.media.find((m) => m.id === id); }

async function importPaths(paths) {
  const added = [];
  for (const p of paths) {
    const existing = P.media.find((m) => m.path === p);
    if (existing) { added.push(existing); continue; }
    const info = await host.probe(p);
    if (!info.hasVideo && !info.hasAudio && !info.isImage) { toast(t('This file is not a video, sound or picture: ') + info.name); continue; }
    const m = { id: M.uid('m'), ...info, isImage: info.isImage };
    P.media.push(m);
    added.push(m);
    prepareMedia(m);
  }
  markDirty();
  renderBin();
  return added;
}

async function prepareMedia(m) {
  const st = mediaState.get(m.id) || {};
  mediaState.set(m.id, st);
  st.previewUrl = m.url;
  if (m.isImage) {
    st.thumb = m.url;
    renderBin();
    return;
  }
  if (m.hasVideo) {
    const ok = await canPlay(m.url);
    if (!ok) {
      st.busy = t('Preparing preview…');
      renderBin();
      const proxy = await host.proxy(m.path);
      st.busy = null;
      if (proxy) st.previewUrl = proxy; else st.failed = true;
    }
    st.thumb = await grabThumb(st.previewUrl, Math.min(1, m.duration * 0.1));
    st.strip = st.thumb;
    renderBin();
    renderTimeline();
  }
  if (m.hasAudio && m.duration < 3 * 3600) {
    st.peaks = await host.peaks(m.path, 50);
    renderTimeline();
  }
}

function canPlay(url) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'metadata';
    const done = (ok) => { v.removeAttribute('src'); v.load(); resolve(ok); };
    v.onloadedmetadata = () => done(v.videoWidth > 0);
    v.onerror = () => done(false);
    setTimeout(() => done(false), 8000);
    v.src = url;
  });
}

function grabThumb(url, at) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.onloadeddata = () => { v.currentTime = at; };
    v.onseeked = () => {
      const c = document.createElement('canvas');
      const s = 160 / Math.max(1, v.videoWidth);
      c.width = 160; c.height = Math.max(1, Math.round(v.videoHeight * s));
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', 0.7));
      v.removeAttribute('src'); v.load();
    };
    v.onerror = () => resolve(null);
    v.src = url;
  });
}

// ------------------------------------------------------------------ adding clips
function trackFor(kind, preferId) {
  const want = M.trackKindFor(kind);
  const pref = P.tracks.find((tr) => tr.id === preferId && tr.kind === want);
  if (pref) return pref;
  const list = P.tracks.filter((tr) => tr.kind === want);
  return want === 'video' ? list[list.length - 1] : list[0];
}

function clipFromMedia(m, trackId, start) {
  const kind = m.isImage ? 'image' : m.hasVideo ? 'video' : 'audio';
  const c = { ...M.clipDefaults(kind), mediaId: m.id, start, name: m.name };
  c.duration = m.isImage ? 5 : m.duration;
  c.track = trackFor(kind, trackId).id;
  c.srcWidth = m.width; c.srcHeight = m.height;
  return c;
}

function addMediaToTimeline(m, trackId, start) {
  const c = clipFromMedia(m, trackId, start ?? trackEnd(trackFor(m.isImage ? 'image' : m.hasVideo ? 'video' : 'audio', trackId).id));
  commit(t('Add Clip'), () => { M.placeClip(P, c); selected = new Set([c.id]); });
  return c;
}

function trackEnd(trackId) { return P.clips.filter((c) => c.track === trackId).reduce((m, c) => Math.max(m, M.clipEnd(c)), 0); }

function addTitle(style = 'title') {
  const tr = P.tracks.find((x) => x.kind === 'video');
  const c = { ...M.clipDefaults('text'), track: tr.id, start: time, duration: 4, text: M.textDefaults(style), fadeIn: 0.3, fadeOut: 0.3 };
  c.text.value = t(c.text.value);
  c.name = c.text.value.split('\n')[0];
  commit(t('Add Title'), () => { M.placeClip(P, c); selected = new Set([c.id]); });
}

function addColor() {
  const tr = P.tracks.filter((x) => x.kind === 'video').pop();
  const c = { ...M.clipDefaults('color'), track: tr.id, start: time, duration: 3, color: '#000000', name: t('Color') };
  commit(t('Add Color'), () => { M.placeClip(P, c); selected = new Set([c.id]); });
}

// ------------------------------------------------------------------ preview / playback
const pv = $('#preview');
const pctx = pv.getContext('2d');
const elements = new Map(); // clipId -> media element
let playStart = 0, playFrom = 0;
let pendingSeeks = 0;

function sizePreview() {
  const box = $('#screen');
  const bw = box.clientWidth - 20, bh = box.clientHeight - 20;
  const s = Math.min(bw / P.width, bh / P.height);
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.max(2, Math.round(P.width * s)), ch = Math.max(2, Math.round(P.height * s));
  pv.style.width = cw + 'px';
  pv.style.height = ch + 'px';
  pv.width = Math.round(cw * dpr);
  pv.height = Math.round(ch * dpr);
  drawFrame();
}
new ResizeObserver(sizePreview).observe($('#screen'));

function elementFor(c) {
  let el = elements.get(c.id);
  const m = mediaById(c.mediaId);
  if (!m) return null;
  const st = mediaState.get(m.id) || {};
  const url = st.previewUrl || m.url;
  if (el && el._url === url) return el;
  if (m.isImage) {
    el = new Image();
    el.src = url;
    el.onload = () => drawFrame();
  } else {
    el = document.createElement(m.hasVideo ? 'video' : 'audio');
    el.preload = 'auto';
    el.src = url;
    el.addEventListener('seeked', () => { if (!playing) drawFrame(); });
    el.addEventListener('loadeddata', () => { if (!playing) seekElement(el, c); });
  }
  el._url = url;
  elements.set(c.id, el);
  return el;
}

function targetTime(c, tt) { return c.in + (tt - c.start) * (c.speed || 1); }

function seekElement(el, c) {
  if (!el || el.tagName === 'IMG') return;
  const target = clamp(targetTime(c, time), 0, Math.max(0, (el.duration || 1e9) - 0.001));
  if (Math.abs(el.currentTime - target) > 0.001) el.currentTime = target;
}

function activeClipsAt(tt) {
  return P.clips.filter((c) => tt >= c.start - M.EPS && tt < M.clipEnd(c) - M.EPS);
}

function trackOf(c) { return P.tracks.find((tr) => tr.id === c.track); }

function syncMedia(tt, isPlaying) {
  const active = new Set(activeClipsAt(tt).map((c) => c.id));
  for (const [id, el] of elements) {
    if (!P.clips.find((c) => c.id === id)) { if (el.pause) el.pause(); elements.delete(id); continue; }
    if (!active.has(id) && el.pause && !el.paused) el.pause();
  }
  for (const c of P.clips) {
    if (!active.has(c.id) || !c.mediaId) continue;
    const el = elementFor(c);
    if (!el || el.tagName === 'IMG') continue;
    const tr = trackOf(c);
    const audible = c.kind === 'audio' || (c.kind === 'video' && mediaById(c.mediaId)?.hasAudio);
    el.muted = !audible || tr.muted || (c.kind === 'video' && tr.hidden);
    el.volume = clamp((c.volume ?? 1) * M.fadeAt(c, tt, 'audioFadeIn', 'audioFadeOut'), 0, 1);
    el.playbackRate = c.speed || 1;
    const target = targetTime(c, tt);
    if (isPlaying) {
      if (el.paused) { el.currentTime = target; el.play().catch(() => {}); }
      else if (Math.abs(el.currentTime - target) > 0.25) el.currentTime = target;
    } else {
      if (!el.paused) el.pause();
      seekElement(el, c);
    }
  }
}

function drawFrame() {
  const W = pv.width, H = pv.height;
  pctx.setTransform(1, 0, 0, 1, 0, 0);
  pctx.fillStyle = '#000';
  pctx.fillRect(0, 0, W, H);
  pctx.setTransform(W / P.width, 0, 0, H / P.height, 0, 0);
  for (const c of M.visualStackAt(P, time)) {
    const src = c.mediaId ? elementFor(c) : null;
    if (src && src.tagName === 'VIDEO' && src.readyState < 2) continue;
    if (src && src.tagName === 'IMG' && !src.complete) continue;
    drawClip(pctx, P, c, src, time);
  }
  $('#emptyHint').textContent = P.clips.length ? '' : t('Import videos, music or pictures on the left, then drag them onto the timeline below.');
}

function seek(tt, force) {
  time = Math.max(0, tt);
  if (playing) { playFrom = time; playStart = performance.now(); }
  syncMedia(time, playing);
  drawFrame();
  updatePlayhead();
}

function play() {
  if (playing) return pause();
  const end = M.projectDuration(P);
  if (end <= 0) return;
  if (time >= end - 0.05) time = 0;
  playing = true;
  playFrom = time;
  playStart = performance.now();
  syncMedia(time, true);
  renderTransport();
  requestAnimationFrame(tick);
}
function pause() {
  playing = false;
  for (const el of elements.values()) if (el.pause) el.pause();
  renderTransport();
  seek(time);
}
function tick() {
  if (!playing) return;
  time = playFrom + (performance.now() - playStart) / 1000;
  const end = M.projectDuration(P);
  if (time >= end) {
    time = end;
    if (loop) { time = 0; playFrom = 0; playStart = performance.now(); syncMedia(0, true); }
    else { pause(); return; }
  }
  syncMedia(time, true);
  drawFrame();
  updatePlayhead();
  requestAnimationFrame(tick);
}
let loop = false;

function fmtTime(s, withFrames = true) {
  s = Math.max(0, s);
  const f = Math.floor((s % 1) * P.fps);
  const sec = Math.floor(s) % 60, min = Math.floor(s / 60) % 60, hr = Math.floor(s / 3600);
  const base = `${hr ? hr + ':' : ''}${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return withFrames ? `${base}:${String(f).padStart(2, '0')}` : base;
}

function renderTransport() {
  const tp = $('#transport');
  tp.innerHTML = '';
  const end = M.projectDuration(P);
  tp.append(
    h('div', { class: 'time', id: 'tcode' }, fmtTime(time), h('small', {}, ' / ' + fmtTime(end))),
    h('button', { class: 'icon-btn', title: t('Go to start (Home)'), html: icon('chevron-first'), onclick: () => seek(0) }),
    h('button', { class: 'icon-btn', title: t('Previous edit (Up)'), html: icon('skip-back'), onclick: () => jumpEdit(-1) }),
    h('button', { class: 'icon-btn play', title: t('Play / Pause (Space)'), html: icon(playing ? 'pause' : 'play'), onclick: play }),
    h('button', { class: 'icon-btn', title: t('Next edit (Down)'), html: icon('skip-forward'), onclick: () => jumpEdit(1) }),
    h('button', { class: 'icon-btn', title: t('Go to end (End)'), html: icon('chevron-last'), onclick: () => seek(M.projectDuration(P)) }),
    h('div', { class: 'right' },
      h('button', { class: 'icon-btn' + (loop ? ' on' : ''), title: t('Loop'), html: icon('repeat'), onclick: () => { loop = !loop; renderTransport(); } }),
      `${P.width}×${P.height} · ${P.fps} fps`));
}

function jumpEdit(dir) {
  const pts = M.editPoints(P);
  const next = dir > 0 ? pts.find((x) => x > time + 1e-3) : [...pts].reverse().find((x) => x < time - 1e-3);
  if (next !== undefined) seek(next);
}

// ------------------------------------------------------------------ timeline
const tlScroll = $('#tlScroll');
const lanesEl = $('#lanes');
const ruler = $('#ruler');
const LANE_H = { video: 54, audio: 46 };

function timelineWidth() { return Math.max(tlScroll.clientWidth, (M.projectDuration(P) + 30) * pps); }

function renderTimeline() {
  const W = timelineWidth();
  $('#tlContent').style.width = W + 'px';
  // track headers
  const heads = $('#trackHeads');
  heads.innerHTML = '';
  for (const tr of P.tracks) {
    heads.append(h('div', { class: 'thead ' + tr.kind },
      h('span', { class: 'tn' }, tr.name),
      tr.kind === 'video'
        ? h('button', { class: 'icon-btn', title: t('Hide track'), html: icon(tr.hidden ? 'eye-off' : 'eye'), onclick: () => commit(t('Hide Track'), () => { tr.hidden = !tr.hidden; }) })
        : null,
      h('button', { class: 'icon-btn', title: t('Mute track'), html: icon(tr.muted ? 'volume-x' : 'volume-2'), onclick: () => commit(t('Mute Track'), () => { tr.muted = !tr.muted; }) })));
  }
  // lanes
  lanesEl.innerHTML = '';
  for (const tr of P.tracks) {
    const lane = h('div', { class: 'lane ' + tr.kind, 'data-track': tr.id });
    for (const c of P.clips.filter((x) => x.track === tr.id)) lane.append(clipEl(c));
    lane.addEventListener('dragover', (e) => { if (dragMedia) { e.preventDefault(); lane.classList.add('drop'); } });
    lane.addEventListener('dragleave', () => lane.classList.remove('drop'));
    lane.addEventListener('drop', (e) => {
      lane.classList.remove('drop');
      if (!dragMedia) return;
      e.preventDefault();
      const m = dragMedia;
      dragMedia = null;
      const x = e.clientX - lane.getBoundingClientRect().left;
      let st = Math.max(0, x / pps);
      st = snap(st, null).t;
      addMediaToTimeline(m, tr.id, st);
    });
    lane.addEventListener('pointerdown', (e) => { if (e.target === lane) startMarquee(e); });
    lanesEl.append(lane);
  }
  ruler.width = W;
  ruler.style.width = W + 'px';
  drawRuler();
  updatePlayhead();
  renderTransport();
}

function clipEl(c) {
  const m = c.mediaId ? mediaById(c.mediaId) : null;
  const st = m ? mediaState.get(m.id) || {} : {};
  const el = h('div', { class: `clip ${c.kind}${selected.has(c.id) ? ' sel' : ''}`, 'data-id': c.id });
  el.style.left = c.start * pps + 'px';
  el.style.width = Math.max(4, c.duration * pps) + 'px';
  const label = c.kind === 'text' ? (c.text.value.split('\n')[0] || t('Title')) : c.kind === 'color' ? t('Color') : (c.name || (m && m.name) || '');
  if (c.kind === 'video' || c.kind === 'image') {
    if (st.thumb) el.append(h('div', { class: 'strip', style: { backgroundImage: `url("${st.thumb}")` } }));
  }
  if ((c.kind === 'audio') && st.peaks && st.peaks.length) el.append(waveCanvas(c, st.peaks));
  if (c.kind === 'color') el.style.background = c.color;
  el.append(h('div', { class: 'cn' }, label));
  if ((c.speed || 1) !== 1) el.append(h('div', { class: 'spd' }, `${+(c.speed).toFixed(2)}×`));
  if (c.fadeIn > 0 || c.audioFadeIn > 0) el.append(h('div', { class: 'fx in', style: { width: Math.max(c.fadeIn, c.audioFadeIn) * pps + 'px' } }));
  if (c.fadeOut > 0 || c.audioFadeOut > 0) el.append(h('div', { class: 'fx out', style: { width: Math.max(c.fadeOut, c.audioFadeOut) * pps + 'px' } }));
  const hl = h('div', { class: 'h l' }), hr = h('div', { class: 'h r' });
  el.append(hl, hr);
  el.addEventListener('pointerdown', (e) => clipPointerDown(e, c, e.target === hl ? 'l' : e.target === hr ? 'r' : 'move'));
  el.addEventListener('dblclick', () => { selected = new Set([c.id]); renderInspector(); });
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!selected.has(c.id)) { selected = new Set([c.id]); renderTimeline(); renderInspector(); } clipMenu(e.clientX, e.clientY); });
  return el;
}

function waveCanvas(c, peaks) {
  const w = Math.max(4, Math.min(16000, Math.round(c.duration * pps)));
  const cv = h('canvas', { class: 'wave' });
  cv.width = w; cv.height = 30;
  cv.style.width = w + 'px';
  const x = cv.getContext('2d');
  x.fillStyle = 'rgba(255,255,255,.55)';
  const sp = c.speed || 1;
  for (let i = 0; i < w; i++) {
    const tt = c.in + (i / pps) * sp;
    const v = (peaks[Math.floor(tt * 50)] || 0) / 255;
    const hh = Math.max(1, v * 28 * (c.volume || 1));
    x.fillRect(i, 15 - hh / 2, 1, hh);
  }
  return cv;
}

function drawRuler() {
  const ctx = ruler.getContext('2d');
  const W = ruler.width;
  ruler.height = 26;
  ctx.fillStyle = '#1c1d21';
  ctx.fillRect(0, 0, W, 26);
  ctx.strokeStyle = '#4a4d55';
  ctx.fillStyle = '#8f939c';
  ctx.font = '10.5px system-ui, sans-serif';
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  const major = steps.find((s) => s * pps >= 80) || 600;
  const minor = major / (major >= 1 ? 5 : 4);
  ctx.beginPath();
  for (let i = 0; i * minor * pps < W; i++) {
    const tt = Math.round(i * minor * 1000) / 1000;
    const x = Math.round(tt * pps) + 0.5;
    const isMajor = Math.abs(tt / major - Math.round(tt / major)) < 1e-6;
    ctx.moveTo(x, isMajor ? 12 : 19); ctx.lineTo(x, 26);
    if (isMajor) ctx.fillText(fmtTime(tt + 1e-6, major < 1), x + 3, 11);
  }
  ctx.stroke();
  for (const m of P.markers || []) {
    const x = Math.round(m.t * pps) + 0.5;
    ctx.fillStyle = '#ffb547';
    ctx.beginPath(); ctx.moveTo(x - 5, 0); ctx.lineTo(x + 5, 0); ctx.lineTo(x + 5, 8); ctx.lineTo(x, 13); ctx.lineTo(x - 5, 8); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#1c1d21'; ctx.font = '700 8.5px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(String(m.label).slice(0, 2), x, 8);
    ctx.textAlign = 'start'; ctx.font = '10.5px system-ui, sans-serif';
  }
}

function updatePlayhead() {
  $('#playhead').style.left = time * pps + 'px';
  const tc = $('#tcode');
  if (tc) tc.firstChild.textContent = fmtTime(time);
  if (playing) {
    const x = time * pps;
    if (x > tlScroll.scrollLeft + tlScroll.clientWidth - 60) tlScroll.scrollLeft = x - 120;
  }
}

// ruler scrubbing
ruler.addEventListener('pointerdown', (e) => {
  ruler.setPointerCapture(e.pointerId);
  const go = (ev) => seek(Math.max(0, (ev.clientX - ruler.getBoundingClientRect().left) / pps));
  go(e);
  ruler.onpointermove = go;
  ruler.onpointerup = () => { ruler.onpointermove = null; };
});

// snapping
function snap(tt, ignoreIds) {
  if (!snapping) return { t: tt, at: null };
  const thr = 8 / pps;
  const pts = [0, time, ...(P.markers || []).map((m) => m.t)];
  for (const c of P.clips) { if (ignoreIds && ignoreIds.has(c.id)) continue; pts.push(c.start, M.clipEnd(c)); }
  let best = null;
  for (const p of pts) if (Math.abs(p - tt) < thr && (best === null || Math.abs(p - tt) < Math.abs(best - tt))) best = p;
  return best === null ? { t: tt, at: null } : { t: best, at: best };
}
function showSnap(at) {
  const s = $('#snapLine');
  if (at === null || at === undefined) { s.style.display = 'none'; return; }
  s.style.display = 'block';
  s.style.left = at * pps + 'px';
}

function laneAtY(clientY) {
  for (const l of lanesEl.children) { const r = l.getBoundingClientRect(); if (clientY >= r.top && clientY < r.bottom) return l.dataset.track; }
  return null;
}

function clipPointerDown(e, c, mode) {
  if (e.button !== 0) return;
  e.stopPropagation();
  if (e.shiftKey || e.ctrlKey || e.metaKey) { if (selected.has(c.id)) selected.delete(c.id); else selected.add(c.id); }
  else if (!selected.has(c.id)) selected = new Set([c.id]);
  renderInspector();
  for (const el of lanesEl.querySelectorAll('.clip')) el.classList.toggle('sel', selected.has(el.dataset.id));
  const startX = e.clientX;
  const moving = P.clips.filter((x) => selected.has(x.id));
  const orig = new Map(moving.map((x) => [x.id, { start: x.start, duration: x.duration, in: x.in, track: x.track }]));
  const max = M.maxSourceDuration(P, c);
  let pushed = false;
  const target = e.currentTarget;
  target.setPointerCapture(e.pointerId);
  const onMove = (ev) => {
    const dx = (ev.clientX - startX) / pps;
    if (!pushed && Math.abs(ev.clientX - startX) < 3) return;
    if (!pushed) { hist.push(P, mode === 'move' ? t('Move Clip') : t('Trim Clip')); pushed = true; }
    const o = orig.get(c.id);
    if (mode === 'move') {
      let ns = Math.max(0, o.start + dx);
      const s1 = snap(ns, selected), s2 = snap(ns + o.duration, selected);
      let at = null;
      if (s1.at !== null) { ns = s1.t; at = s1.at; } else if (s2.at !== null) { ns = s2.t - o.duration; at = s2.at; }
      const delta = ns - o.start;
      const trackId = laneAtY(ev.clientY);
      const tr = P.tracks.find((x) => x.id === trackId);
      for (const x of moving) {
        const ox = orig.get(x.id);
        x.start = Math.max(0, ox.start + delta);
        if (moving.length === 1 && tr && tr.kind === M.trackKindFor(x.kind)) x.track = tr.id;
      }
      showSnap(at);
    } else if (mode === 'l') {
      const sp = c.speed || 1;
      let ns = o.start + dx;
      const sn = snap(ns, new Set([c.id]));
      ns = sn.t;
      const minStart = max === Infinity ? 0 : o.start - o.in / sp;
      ns = clamp(ns, Math.max(0, minStart), o.start + o.duration - 1 / P.fps);
      c.start = ns;
      c.duration = o.duration - (ns - o.start);
      if (max !== Infinity) c.in = o.in + (ns - o.start) * sp;
      showSnap(sn.at);
    } else {
      const sp = c.speed || 1;
      let ne = o.start + o.duration + dx;
      const sn = snap(ne, new Set([c.id]));
      ne = sn.t;
      const maxEnd = max === Infinity ? Infinity : o.start + (max - o.in) / sp;
      ne = clamp(ne, o.start + 1 / P.fps, maxEnd);
      c.duration = ne - o.start;
      showSnap(sn.at);
    }
    renderTimelineFast();
    seek(time);
  };
  const onUp = () => {
    target.removeEventListener('pointermove', onMove);
    target.removeEventListener('pointerup', onUp);
    showSnap(null);
    if (pushed) {
      // overwrite whatever is underneath
      for (const x of moving) M.placeClip(P, x);
      markDirty();
      afterChange();
    }
  };
  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', onUp);
}

function renderTimelineFast() {
  for (const el of lanesEl.querySelectorAll('.clip')) {
    const c = P.clips.find((x) => x.id === el.dataset.id);
    if (!c) continue;
    if (el.parentElement.dataset.track !== c.track) { const lane = lanesEl.querySelector(`[data-track="${c.track}"]`); if (lane) lane.append(el); }
    el.style.left = c.start * pps + 'px';
    el.style.width = Math.max(4, c.duration * pps) + 'px';
  }
}

function startMarquee(e) {
  if (e.button !== 0) return;
  const box = $('#tlContent').getBoundingClientRect();
  const x0 = e.clientX - box.left, y0 = e.clientY - box.top;
  const mq = h('div', { class: 'marquee' });
  $('#tlContent').append(mq);
  if (!e.shiftKey) selected = new Set();
  const base = new Set(selected);
  seek(Math.max(0, x0 / pps));
  const move = (ev) => {
    const x1 = ev.clientX - box.left, y1 = ev.clientY - box.top;
    const l = Math.min(x0, x1), r = Math.max(x0, x1), tp = Math.min(y0, y1), b = Math.max(y0, y1);
    Object.assign(mq.style, { left: l + 'px', top: tp + 'px', width: r - l + 'px', height: b - tp + 'px' });
    selected = new Set(base);
    for (const el of lanesEl.querySelectorAll('.clip')) {
      const cr = el.getBoundingClientRect();
      const cl = cr.left - box.left, crr = cr.right - box.left, ct = cr.top - box.top, cb = cr.bottom - box.top;
      if (cl < r && crr > l && ct < b && cb > tp && Math.abs(x1 - x0) > 4) selected.add(el.dataset.id);
      el.classList.toggle('sel', selected.has(el.dataset.id));
    }
  };
  const up = () => { mq.remove(); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); renderInspector(); };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

tlScroll.addEventListener('wheel', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) {
    e.preventDefault();
    const r = tlScroll.getBoundingClientRect();
    const mx = e.clientX - r.left;
    const tAt = (tlScroll.scrollLeft + mx) / pps;
    setZoom(pps * Math.exp(-e.deltaY * 0.002));
    tlScroll.scrollLeft = tAt * pps - mx;
  }
}, { passive: false });
tlScroll.addEventListener('scroll', () => { $('#trackHeads').scrollTop = tlScroll.scrollTop; });

function setZoom(v) {
  pps = clamp(v, 2, 600);
  const z = $('#zoomRange');
  if (z) z.value = Math.log(pps);
  renderTimeline();
}
function zoomToFit() {
  const d = M.projectDuration(P);
  setZoom(d > 0 ? (tlScroll.clientWidth - 40) / d : 60);
  tlScroll.scrollLeft = 0;
}

function renderTlToolbar() {
  const tb = $('#tlToolbar');
  tb.innerHTML = '';
  tb.append(
    h('button', { class: 'icon-btn', title: t('Undo') + ` (${isMac ? '⌘' : 'Ctrl+'}Z)`, html: icon('undo-2'), onclick: undo }),
    h('button', { class: 'icon-btn', title: t('Redo'), html: icon('redo-2'), onclick: redo }),
    h('div', { class: 'sep' }),
    h('button', { class: 'icon-btn', title: t('Split at playhead (S)'), html: icon('scissors'), onclick: splitAtPlayhead }),
    h('button', { class: 'icon-btn', title: t('Delete (Del)'), html: icon('trash-2'), onclick: () => deleteSelected(false) }),
    h('button', { class: 'icon-btn', title: t('Detach audio'), html: icon('unlink'), onclick: detachAudio }),
    h('button', { class: 'icon-btn' + (snapping ? ' on' : ''), title: t('Snapping (N)'), html: icon('magnet'), onclick: () => { snapping = !snapping; renderTlToolbar(); } }),
    h('div', { class: 'sep' }),
    h('button', { class: 'btn', html: icon('type') + t('Title'), onclick: () => addTitle('title') }),
    h('button', { class: 'btn', html: icon('square') + t('Color'), onclick: addColor }),
    h('button', { class: 'btn', html: icon('plus') + t('Track'), onclick: addTrackMenu }),
    h('div', { class: 'zoom' }, h('button', { class: 'icon-btn', html: icon('maximize'), title: t('Fit timeline'), onclick: zoomToFit }),
      h('span', { html: icon('zoom-out') }),
      h('input', { type: 'range', id: 'zoomRange', min: Math.log(2), max: Math.log(600), step: 0.01, value: Math.log(pps), oninput: (e) => setZoom(Math.exp(+e.target.value)) }),
      h('span', { html: icon('zoom-in') })));
}

function addTrackMenu(e) {
  const r = e.currentTarget.getBoundingClientRect();
  showMenu([
    { label: t('Video track'), action: () => commit(t('Add Track'), () => { const n = P.tracks.filter((x) => x.kind === 'video').length + 1; P.tracks.unshift({ id: M.uid('t'), kind: 'video', name: 'V' + n, muted: false, hidden: false }); }) },
    { label: t('Audio track'), action: () => commit(t('Add Track'), () => { const n = P.tracks.filter((x) => x.kind === 'audio').length + 1; P.tracks.push({ id: M.uid('t'), kind: 'audio', name: 'A' + n, muted: false, hidden: false }); }) },
  ], r.left, r.bottom + 2);
}

// ------------------------------------------------------------------ editing commands
function selClips() { return P.clips.filter((c) => selected.has(c.id)); }

function splitAtPlayhead() {
  let targets = selClips().filter((c) => time > c.start && time < M.clipEnd(c));
  if (!targets.length) targets = activeClipsAt(time).filter((c) => time > c.start + M.EPS);
  if (!targets.length) return;
  commit(t('Split'), () => { const news = targets.map((c) => M.splitClip(P, c, time)).filter(Boolean); selected = new Set(news.map((c) => c.id)); });
}
function deleteSelected(ripple) {
  const ids = [...selected];
  if (!ids.length) return;
  commit(ripple ? t('Ripple Delete') : t('Delete'), () => {
    if (ripple) M.rippleDelete(P, ids); else P.clips = P.clips.filter((c) => !selected.has(c.id));
    selected = new Set();
  });
}
function detachAudio() {
  const vids = selClips().filter((c) => c.kind === 'video' && mediaById(c.mediaId)?.hasAudio && c.volume > 0);
  if (!vids.length) return toast(t('Select a video clip that has sound.'));
  commit(t('Detach Audio'), () => {
    for (const v of vids) {
      const a = { ...structuredClone(v), id: M.uid('c'), kind: 'audio', track: trackFor('audio').id, fadeIn: 0, fadeOut: 0 };
      v.volume = 0;
      M.placeClip(P, a);
    }
  });
}
function copySel() { const cs = selClips(); if (cs.length) { const min = Math.min(...cs.map((c) => c.start)); clipboardClips = cs.map((c) => ({ ...structuredClone(c), start: c.start - min })); toast(t('Copied')); } }
function pasteClips() {
  if (!clipboardClips) return;
  commit(t('Paste'), () => {
    const news = clipboardClips.map((c) => ({ ...structuredClone(c), id: M.uid('c'), start: c.start + time }));
    for (const c of news) M.placeClip(P, c);
    selected = new Set(news.map((c) => c.id));
  });
}
function duplicateSel() {
  const cs = selClips();
  if (!cs.length) return;
  const end = Math.max(...cs.map(M.clipEnd)), min = Math.min(...cs.map((c) => c.start));
  commit(t('Duplicate'), () => {
    const news = cs.map((c) => ({ ...structuredClone(c), id: M.uid('c'), start: c.start - min + end }));
    for (const c of news) M.placeClip(P, c);
    selected = new Set(news.map((c) => c.id));
  });
}
function undo() { const l = hist.undo(P); if (l) { toast(t('Undo') + ': ' + l); markDirty(); afterChange(); } }
function redo() { const l = hist.redo(P); if (l) { toast(t('Redo') + ': ' + l); markDirty(); afterChange(); } }

// ------------------------------------------------------------------ inspector
let inspPushed = null;
function editProp(c, label, fn) {
  // group continuous slider moves into one undo step
  if (inspPushed !== c.id + label) { hist.push(P, label); inspPushed = c.id + label; }
  fn();
  markDirty();
  drawFrame();
  syncMedia(time, playing);
}
function endEdit() { inspPushed = null; renderTimeline(); }

function propSlider(c, label, key, min, max, step, fmt = (v) => v, onSet) {
  const val = h('input', { type: 'number', min, max, step, value: +(+c[key]).toFixed(3) });
  const r = h('input', { type: 'range', min, max, step, value: c[key] });
  const set = (v) => editProp(c, label, () => { if (onSet) onSet(v); else c[key] = v; });
  r.addEventListener('input', () => { val.value = r.value; set(+r.value); });
  r.addEventListener('change', endEdit);
  val.addEventListener('change', () => { r.value = val.value; set(clamp(+val.value, min, max)); endEdit(); });
  val.addEventListener('keydown', (e) => e.stopPropagation());
  return h('div', { class: 'prop' }, h('label', {}, label), r, val);
}

function renderInspector() {
  const el = $('#inspector');
  el.innerHTML = '';
  el.append(h('h4', {}, t('Properties')));
  const cs = selClips();
  if (cs.length !== 1) {
    el.append(h('div', { class: 'insp-empty' }, cs.length ? `${cs.length} ${t('clips selected')}` : t('Select a clip on the timeline to change it.')));
    el.append(projectInfo());
    return;
  }
  const c = cs[0];
  const m = c.mediaId ? mediaById(c.mediaId) : null;
  const body = h('div', { class: 'insp-body' });
  const kindName = { video: t('Video'), audio: t('Audio'), image: t('Picture'), text: t('Title'), color: t('Color') }[c.kind];
  body.append(h('div', {}, h('b', {}, kindName), m ? h('div', { class: 'muted' }, m.name) : null,
    h('div', { class: 'muted' }, `${t('Start')} ${fmtTime(c.start)} · ${t('Length')} ${fmtTime(c.duration)}`)));

  if (c.kind === 'text') {
    const tx = c.text;
    const g = h('div', { class: 'group' }, h('b', { html: icon('type') + t('Text') }));
    const ta = h('textarea', { rows: 3 });
    ta.value = tx.value;
    ta.addEventListener('input', () => editProp(c, t('Edit Title'), () => { tx.value = ta.value; c.name = ta.value.split('\n')[0]; }));
    ta.addEventListener('change', endEdit);
    ta.addEventListener('keydown', (e) => e.stopPropagation());
    const font = h('select', { onchange: (e) => { editProp(c, t('Font'), () => { tx.font = e.target.value; }); endEdit(); } },
      ['Arial', 'Helvetica', 'Segoe UI', 'Roboto', 'Verdana', 'Georgia', 'Times New Roman', 'Impact', 'Trebuchet MS', 'Courier New', 'Comic Sans MS'].map((f) => h('option', { value: f, selected: tx.font === f }, f)));
    const color = h('input', { type: 'color', value: tx.color, oninput: (e) => editProp(c, t('Text Color'), () => { tx.color = e.target.value; }), onchange: endEdit });
    const style = h('div', { class: 'seg' },
      h('button', { class: tx.bold ? 'on' : '', onclick: () => { editProp(c, t('Bold'), () => { tx.bold = !tx.bold; }); endEdit(); renderInspector(); } }, 'B'),
      h('button', { class: tx.italic ? 'on' : '', style: { fontStyle: 'italic' }, onclick: () => { editProp(c, t('Italic'), () => { tx.italic = !tx.italic; }); endEdit(); renderInspector(); } }, 'I'),
      ...['left', 'center', 'right'].map((a) => h('button', { class: tx.align === a ? 'on' : '', onclick: () => { editProp(c, t('Align'), () => { tx.align = a; }); endEdit(); renderInspector(); } }, { left: '⟸', center: '≡', right: '⟹' }[a])));
    const boxChk = h('input', { type: 'checkbox', checked: tx.box, onchange: (e) => { editProp(c, t('Background box'), () => { tx.box = e.target.checked; }); endEdit(); } });
    const boxColor = h('input', { type: 'color', value: tx.boxColor, oninput: (e) => editProp(c, t('Box Color'), () => { tx.boxColor = e.target.value; }), onchange: endEdit });
    g.append(ta,
      h('div', { class: 'prop2' }, h('label', {}, t('Font')), font),
      h('div', { class: 'prop2' }, h('label', {}, t('Color')), h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, color, style)),
      propSlider(tx, t('Size'), 'size', 10, 400, 1, undefined, (v) => { tx.size = v; }),
      propSlider(tx, 'X', 'x', 0, 1, 0.005, undefined, (v) => { tx.x = v; }),
      propSlider(tx, 'Y', 'y', 0, 1, 0.005, undefined, (v) => { tx.y = v; }),
      h('div', { class: 'prop2' }, h('label', {}, t('Box')), h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, boxChk, boxColor)));
    // propSlider for text fields uses the text object; route undo labels through the clip
    for (const s of g.querySelectorAll('.prop input')) s.addEventListener('input', () => {});
    body.append(g);
  }
  if (c.kind === 'color') {
    body.append(h('div', { class: 'group' }, h('div', { class: 'prop2' }, h('label', {}, t('Color')),
      h('input', { type: 'color', value: c.color, oninput: (e) => editProp(c, t('Color'), () => { c.color = e.target.value; }), onchange: endEdit }))));
  }
  if (M.isVisualKind(c.kind)) {
    const g = h('div', { class: 'group' }, h('b', { html: icon('move') + t('Picture') }));
    if (c.kind === 'video' || c.kind === 'image') {
      g.append(propSlider(c, t('Scale'), 'scale', 0.1, 4, 0.01, undefined),
        propSlider(c, t('Position X'), 'x', -P.width, P.width, 1),
        propSlider(c, t('Position Y'), 'y', -P.height, P.height, 1),
        propSlider(c, t('Rotation'), 'rotation', -180, 180, 1));
    }
    g.append(propSlider(c, t('Opacity'), 'opacity', 0, 1, 0.01));
    g.append(propSlider(c, t('Fade in (s)'), 'fadeIn', 0, Math.min(10, c.duration), 0.05),
      propSlider(c, t('Fade out (s)'), 'fadeOut', 0, Math.min(10, c.duration), 0.05));
    if (c.kind === 'video' || c.kind === 'image') {
      g.append(propSlider(c, t('Brightness'), 'brightness', -100, 100, 1),
        propSlider(c, t('Contrast'), 'contrast', -100, 100, 1),
        propSlider(c, t('Saturation'), 'saturation', -100, 100, 1));
    }
    body.append(g);
    if (c.kind === 'video' || c.kind === 'image') {
      const lg = h('div', { class: 'group' }, h('b', { html: icon('palette') + t('Look') }));
      const looks = h('div', { class: 'looks' }, M.LOOKS.map((L) => h('button', { class: 'look' + ((c.look || 'none') === L.id ? ' on' : ''), title: t(L.name),
        onclick: () => { editProp(c, t('Look'), () => { c.look = L.id; }); endEdit(); renderInspector(); } },
        h('span', { class: 'sw', style: { filter: L.css || 'none' } }), h('small', {}, t(L.name)))));
      lg.append(looks);
      lg.append(h('b', { html: icon('zoom-in') + t('Ken Burns zoom') }),
        h('div', { class: 'seg' }, [['none', t('Off')], ['in', t('Zoom in')], ['out', t('Zoom out')]].map(([v, l]) => h('button', { class: (c.kenBurns || 'none') === v ? 'on' : '', onclick: () => { editProp(c, t('Ken Burns zoom'), () => { c.kenBurns = v; }); endEdit(); renderInspector(); } }, l))));
      if (c.kenBurns && c.kenBurns !== 'none') lg.append(propSlider(c, t('Zoom amount'), 'kbAmount', 0.05, 1, 0.01, (v) => Math.round(v * 100) + '%'));
      body.append(lg);
    }
  }
  const audible = c.kind === 'audio' || (c.kind === 'video' && m && m.hasAudio);
  if (audible) {
    body.append(h('div', { class: 'group' }, h('b', { html: icon('volume-2') + t('Sound') }),
      propSlider(c, t('Volume'), 'volume', 0, 2, 0.01),
      propSlider(c, t('Fade in (s)'), 'audioFadeIn', 0, Math.min(10, c.duration), 0.05),
      propSlider(c, t('Fade out (s)'), 'audioFadeOut', 0, Math.min(10, c.duration), 0.05)));
  }
  if (c.kind === 'video' || c.kind === 'audio') {
    const max = M.maxSourceDuration(P, c);
    body.append(h('div', { class: 'group' }, h('b', { html: icon('gauge') + t('Speed') }),
      propSlider(c, t('Speed'), 'speed', 0.25, 4, 0.05, undefined, (v) => {
        const src = c.duration * c.speed;
        c.speed = v;
        c.duration = Math.min(src, max - c.in) / v;
      }),
      h('div', { class: 'seg' }, [0.5, 1, 1.5, 2].map((s) => h('button', { class: c.speed === s ? 'on' : '', onclick: () => { editProp(c, t('Speed'), () => { const src = c.duration * c.speed; c.speed = s; c.duration = Math.min(src, max - c.in) / s; }); endEdit(); renderInspector(); } }, s + '×')))));
  }
  el.append(body);
}

function projectInfo() {
  return h('div', { class: 'insp-body' }, h('div', { class: 'group' },
    h('b', { html: icon('settings') + t('Project') }),
    h('div', { class: 'muted' }, `${P.width} × ${P.height} · ${P.fps} fps`),
    h('div', { class: 'muted' }, `${t('Length')}: ${fmtTime(M.projectDuration(P), false)}`),
    h('button', { class: 'btn', onclick: projectSettingsDialog }, t('Project settings…'))));
}

// ------------------------------------------------------------------ bin
let dragMedia = null;
function renderBin() {
  const bin = $('#bin');
  bin.innerHTML = '';
  bin.append(h('h4', {}, t('Media')),
    h('div', { class: 'bin-actions' },
      h('button', { class: 'btn primary', html: icon('upload') + t('Import'), onclick: importDialog }),
      h('button', { class: 'btn', html: icon('type') + t('Title'), onclick: () => titleMenu() })));
  const list = h('div', { class: 'media-list' });
  if (!P.media.length) list.append(h('div', { class: 'bin-empty' }, t('Drop videos, music and pictures here, or press Import.')));
  for (const m of P.media) {
    const st = mediaState.get(m.id) || {};
    const kindIcon = m.isImage ? 'image' : m.hasVideo ? 'film' : 'music';
    const thumb = h('div', { class: 'thumb', style: st.thumb ? { backgroundImage: `url("${st.thumb}")` } : {}, html: st.thumb ? '' : icon(kindIcon) },
      !m.isImage ? h('span', { class: 'dur' }, fmtTime(m.duration, false)) : null,
      st.busy ? h('span', { class: 'busy' }, st.busy) : null);
    const card = h('div', { class: 'media' + (m.offline ? ' offline' : ''), draggable: 'true', title: m.path },
      thumb, h('div', { class: 'nm' }, m.name),
      h('button', { class: 'add', title: t('Add to the timeline'), html: icon('plus'), onclick: (e) => { e.stopPropagation(); addMediaToTimeline(m, null); } }));
    card.addEventListener('dragstart', (e) => { dragMedia = m; e.dataTransfer.setData('text/plain', m.name); e.dataTransfer.effectAllowed = 'copy'; });
    card.addEventListener('dragend', () => { dragMedia = null; });
    card.addEventListener('dblclick', () => addMediaToTimeline(m, null));
    card.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showMenu([
        { label: t('Add to the timeline'), action: () => addMediaToTimeline(m, null) },
        { label: t('Add at playhead'), action: () => addMediaToTimeline(m, null, time) },
        { label: t('Show in folder'), action: () => host.showInFolder(m.path) },
        '-',
        { label: t('Remove from project'), action: () => commit(t('Remove Media'), () => { P.media = P.media.filter((x) => x !== m); P.clips = P.clips.filter((c) => c.mediaId !== m.id); }) },
      ], e.clientX, e.clientY);
    });
    list.append(card);
  }
  bin.append(list);
}

function titleMenu() {
  const r = $('#bin .bin-actions .btn:nth-child(2)').getBoundingClientRect();
  showMenu([
    { label: t('Big title'), action: () => addTitle('title') },
    { label: t('Lower third (name)'), action: () => addTitle('lower') },
    { label: t('Subtitle'), action: () => addTitle('subtitle') },
    '-',
    { label: t('Color background'), action: addColor },
  ], r.left, r.bottom + 2);
}

async function importDialog() { const paths = await host.pickMedia(); if (paths.length) await importPaths(paths); }

// drag files from the computer
document.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); document.body.classList.add('dropping'); } });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
document.addEventListener('drop', async (e) => {
  document.body.classList.remove('dropping');
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  const paths = [...e.dataTransfer.files].map((f) => host.pathOf(f)).filter(Boolean);
  const proj = paths.find((p) => /\.frameline$/i.test(p));
  if (proj) return openProjectPath(proj);
  const added = await importPaths(paths);
  // dropped straight onto the timeline: add them in order
  const lane = e.target.closest && e.target.closest('.lane');
  if (lane && added.length) {
    let st = Math.max(0, (e.clientX - lane.getBoundingClientRect().left) / pps);
    for (const m of added) { const c = addMediaToTimeline(m, lane.dataset.track, st); st = M.clipEnd(c); }
  }
});

// ------------------------------------------------------------------ project files
function serialize() {
  return JSON.stringify({ ...P, media: P.media.map(({ url, ...m }) => m) }, null, 1);
}
async function saveProject(as = false) {
  let p = projectPath;
  if (as || !p) { p = await host.saveProjectAs(P.name); if (!p) return false; }
  await host.writeProject(p, serialize());
  projectPath = p;
  P.name = p.split(/[\\/]/).pop().replace(/\.frameline$/i, '');
  dirty = false;
  updateTitle();
  toast(t('Saved'));
  return true;
}
async function openProjectPath(p) {
  try { loadProject((await host.readProject(p)).text, p); } catch (e) { toast(t('Could not open the project: ') + e.message); }
}
async function openProject() {
  if (!(await confirmDiscard())) return;
  const r = await host.openProject();
  if (r) loadProject(r.text, r.path);
}
async function loadProject(text, path) {
  const data = JSON.parse(text);
  if (data.format !== 'frameline') throw new Error('Not a Frameline project');
  pause();
  for (const el of elements.values()) if (el.pause) el.pause();
  elements.clear();
  mediaState.clear();
  P = data;
  if (!P.markers) P.markers = [];
  projectPath = path;
  hist.past = []; hist.future = [];
  selected = new Set();
  const missing = [];
  for (const m of P.media) {
    m.url = await host.fileUrl(m.path);
    m.offline = !(await host.exists(m.path));
    if (m.offline) missing.push(m.name); else prepareMedia(m);
  }
  dirty = false;
  time = 0;
  sizePreview();
  afterChange();
  zoomToFit();
  updateTitle();
  if (missing.length) toast(t('Some files were moved or deleted: ') + missing.join(', '));
}
async function confirmDiscard() {
  if (!dirty) return true;
  const r = await ask(t('Save changes?'), t('Do you want to save the changes to this project?'), [t('Don’t Save'), t('Cancel'), t('Save')]);
  if (r === 2) return saveProject();
  return r === 0;
}
async function newProject() {
  if (!(await confirmDiscard())) return;
  projectSettingsDialog(true);
}

function projectSettingsDialog(isNew = false) {
  const sizes = [[1920, 1080, t('Landscape 16:9'), 'YouTube'], [1080, 1920, t('Vertical 9:16'), 'TikTok, Reels, Shorts'], [1080, 1080, t('Square 1:1'), 'Instagram'], [3840, 2160, '4K 16:9', 'UHD'], [1280, 720, 'HD 720p', t('Smaller files')]];
  let pick = sizes.findIndex(([w, hh]) => w === P.width && hh === P.height);
  if (pick < 0 || isNew) pick = 0;
  let fps = isNew ? 30 : P.fps;
  const name = h('input', { type: 'text', value: isNew ? t('Untitled project') : P.name });
  const grid = h('div', { class: 'choices' });
  const draw = () => {
    grid.innerHTML = '';
    sizes.forEach(([w, hh, l, sub], i) => {
      const s = 34 / Math.max(w, hh);
      grid.append(h('div', { class: 'choice' + (i === pick ? ' on' : ''), onclick: () => { pick = i; draw(); } },
        h('div', { class: 'shape' }, h('div', { style: { width: w * s + 'px', height: hh * s + 'px' } })),
        h('div', {}, l, h('small', {}, `${w}×${hh} · ${sub}`))));
    });
  };
  draw();
  const fpsSel = h('select', { onchange: (e) => (fps = +e.target.value) }, [24, 25, 30, 50, 60].map((f) => h('option', { value: f, selected: f === fps }, f + ' fps')));
  modal(isNew ? t('New project') : t('Project settings'), [h('label', { class: 'field' }, h('span', {}, t('Name')), name), h('div', { class: 'field' }, h('span', {}, t('Picture size')), grid), h('label', { class: 'field' }, h('span', {}, t('Frame rate')), fpsSel)], () => {
    const [w, hh] = sizes[pick];
    if (isNew) {
      for (const el of elements.values()) if (el.pause) el.pause();
      elements.clear();
      P = M.newProject(name.value.trim() || t('Untitled project'), w, hh, fps);
      projectPath = null; dirty = false; hist.past = []; hist.future = []; selected = new Set(); time = 0;
    } else {
      commit(t('Project Settings'), () => { P.width = w; P.height = hh; P.fps = fps; P.name = name.value.trim() || P.name; });
    }
    sizePreview();
    afterChange();
    updateTitle();
  }, { ok: isNew ? t('Create') : t('OK') });
}

function updateTitle() {
  $('#projName').textContent = `${P.name}${dirty ? ' •' : ''}`;
  host.setTitle(`${P.name}${dirty ? ' •' : ''} · Frameline`);
}

// ------------------------------------------------------------------ export
async function buildPlan(out, quality, extra = {}) {
  const end = M.projectDuration(P);
  const clips = [];
  const overlays = [];
  // bottom video track first so upper tracks are drawn on top
  const vtracks = P.tracks.filter((tr) => tr.kind === 'video').reverse();
  const order = [...vtracks, ...P.tracks.filter((tr) => tr.kind === 'audio')];
  for (const tr of order) {
    for (const c of P.clips.filter((x) => x.track === tr.id).sort((a, b) => a.start - b.start)) {
      const m = c.mediaId ? mediaById(c.mediaId) : null;
      if (m && m.offline) continue;
      const visual = M.isVisualKind(c.kind) && !tr.hidden;
      const audio = !tr.muted && (c.kind === 'audio' || (c.kind === 'video' && m && m.hasAudio));
      if (!visual && !audio) continue;
      const item = { ...c, visual, audio, path: m ? m.path : null, srcWidth: m ? m.width : P.width, srcHeight: m ? m.height : P.height, lookFf: M.lookById(c.look).ff };
      if (c.kind === 'audio') item.visual = false;
      if (c.kind === 'text' || c.kind === 'color') {
        item.overlayId = c.id;
        overlays.push({ id: c.id, png: await overlayPng(P, c) });
      }
      clips.push(item);
    }
  }
  return { out, width: P.width, height: P.height, fps: P.fps, duration: end, quality, clips, overlays, ...extra };
}

const EXPORT_SIZES = () => [
  ['project', t('Project size'), null],
  ['vertical', t('Vertical 9:16 (TikTok, Shorts, Reels)'), [1080, 1920]],
  ['square', t('Square 1:1 (Instagram)'), [1080, 1080]],
  ['hd', '1280×720 (HD)', [1280, 720]],
  ['4k', '3840×2160 (4K)', [3840, 2160]],
];
async function exportDialog() {
  const end = M.projectDuration(P);
  if (end <= 0) return toast(t('The timeline is empty. Add some clips first.'));
  pause();
  let quality = 'medium', format = 'mp4', size = 'project', mode = 'fill', gifWidth = 480;
  const body = h('div', { class: 'export-body' });
  const bar = h('div', { class: 'progress' }, h('div'));
  const status = h('div', { class: 'muted' });
  const err = h('div', { class: 'err' });
  const seg = (items, get, set) => h('div', { class: 'seg' }, items.map(([k, l]) => h('button', { class: get() === k ? 'on' : '', onclick: () => { set(k); draw(); } }, l)));
  const draw = () => {
    body.innerHTML = '';
    body.append(h('div', { class: 'field' }, h('span', {}, t('Format')), seg([['mp4', 'MP4 ' + t('video')], ['gif', 'GIF'], ['mp3', 'MP3 ' + t('sound only')]], () => format, (v) => (format = v))));
    if (format === 'mp4') body.append(h('div', { class: 'field' }, h('span', {}, t('Quality')), seg([['high', t('Best')], ['medium', t('Good')], ['small', t('Small file')]], () => quality, (v) => (quality = v))));
    if (format !== 'mp3') {
      const sel = h('select', { onchange: (e) => { size = e.target.value; draw(); } }, EXPORT_SIZES().map(([k, l]) => h('option', { value: k, selected: size === k }, l)));
      body.append(h('div', { class: 'field' }, h('span', {}, t('Size')), sel));
      const tg = EXPORT_SIZES().find((x) => x[0] === size)[2];
      if (tg && Math.abs(tg[0] / tg[1] - P.width / P.height) > 0.01) body.append(h('div', { class: 'field' }, h('span', {}, t('Fit')), seg([['fill', t('Fill (crop the sides)')], ['fit', t('Fit (black bars)')]], () => mode, (v) => (mode = v))));
    }
    if (format === 'gif') body.append(h('div', { class: 'field' }, h('span', {}, t('GIF width')), seg([[320, '320'], [480, '480'], [720, '720']], () => gifWidth, (v) => (gifWidth = v))));
    const tg = EXPORT_SIZES().find((x) => x[0] === size)[2];
    const dims = format === 'mp3' ? '' : tg ? `${tg[0]}×${tg[1]}` : `${P.width}×${P.height}`;
    status.textContent = { mp4: 'MP4 (H.264 + AAC)', gif: 'GIF', mp3: 'MP3 192 kbps' }[format] + (dims ? ` · ${format === 'gif' ? gifWidth + ' px' : dims}` : '') + (format === 'mp4' ? ` · ${P.fps} fps` : '') + ` · ${fmtTime(end, false)}`;
  };
  draw();
  let running = false;
  const close = modal(t('Export'), [body, status, bar, err], async () => {
    if (running) return false;
    const out = await host.exportPick(P.name + '.' + format, format);
    if (!out) return false;
    running = true;
    err.textContent = '';
    status.textContent = t('Exporting…');
    const tg = EXPORT_SIZES().find((x) => x[0] === size)[2];
    const plan = await buildPlan(out, quality, { format, gifWidth, target: format !== 'mp3' && tg ? { w: tg[0], h: tg[1], mode } : null });
    const res = await host.exportRun(plan);
    running = false;
    if (res.ok) {
      bar.firstChild.style.width = '100%';
      close();
      modal(t('Export finished'), [h('div', {}, format === 'mp3' ? t('Your sound is ready:') : format === 'gif' ? t('Your GIF is ready:') : t('Your video is ready:')), h('div', { class: 'muted' }, out)], () => host.showInFolder(out), { ok: t('Show in folder'), cancel: t('Close') });
    } else {
      status.textContent = res.cancelled ? t('Export cancelled.') : t('Export failed.');
      err.textContent = res.cancelled ? '' : res.error;
    }
    return false;
  }, { ok: t('Export…'), onCancel: () => { if (running) host.exportCancel(); } });
  onProgress = (v) => { bar.firstChild.style.width = Math.round(v * 100) + '%'; status.textContent = `${t('Exporting…')} ${Math.round(v * 100)}%`; };
}

/** Draw the frame at the playhead at full project size (for "Save Frame as Picture"). */
async function renderFullFrame(at = time) {
  const cv = document.createElement('canvas');
  cv.width = P.width; cv.height = P.height;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, P.width, P.height);
  for (const c of M.visualStackAt(P, at)) {
    const src = c.mediaId ? elementFor(c) : null;
    if (src && src.tagName === 'VIDEO' && src.readyState < 2) await new Promise((r) => { src.addEventListener('loadeddata', r, { once: true }); setTimeout(r, 1500); });
    drawClip(ctx, P, c, src, at);
  }
  return cv;
}
async function saveFrame() {
  if (!P.clips.length) return toast(t('The timeline is empty. Add some clips first.'));
  pause();
  const out = await host.exportPick(`${P.name} ${fmtTime(time, false).replace(/:/g, '-')}.png`, 'png');
  if (!out) return;
  const cv = await renderFullFrame();
  const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
  await host.writeBytes(out, new Uint8Array(await blob.arrayBuffer()));
  toast(t('Frame saved'));
}

// ---- markers
function addMarker() {
  if (P.markers.some((m) => Math.abs(m.t - time) < 0.5 / P.fps)) return;
  commit(t('Add Marker'), () => { P.markers.push({ t: +time.toFixed(4), label: `${P.markers.length + 1}` }); P.markers.sort((a, b) => a.t - b.t); });
}
function removeMarker() {
  const near = P.markers.reduce((best, m) => (!best || Math.abs(m.t - time) < Math.abs(best.t - time) ? m : best), null);
  if (!near || Math.abs(near.t - time) > 1) return toast(t('No marker near the playhead.'));
  commit(t('Remove Marker'), () => { P.markers = P.markers.filter((m) => m !== near); });
}
function jumpMarker(dir) {
  const list = P.markers.map((m) => m.t);
  const next = dir > 0 ? list.find((x) => x > time + 1e-3) : [...list].reverse().find((x) => x < time - 1e-3);
  if (next != null) seek(next);
}

// ---- subtitles
async function importSubtitles() {
  const r = await host.openSrt();
  if (!r) return;
  const subs = M.parseSrt(r.text);
  if (!subs.length) return toast(t('No subtitles found in this file.'));
  addSubtitles(subs);
  toast(`${subs.length} ${t('subtitles added')}`);
}
function addSubtitles(subs) {
  const track = P.tracks.find((tr) => tr.kind === 'video');
  commit(t('Import Subtitles'), () => {
    for (const sub of subs) {
      const c = { ...M.clipDefaults('text'), track: track.id, start: sub.start, duration: sub.end - sub.start, text: { ...M.textDefaults('subtitle'), value: sub.text }, name: sub.text.split('\n')[0] };
      M.placeClip(P, c);
    }
  });
}
let onProgress = null;
host.onExportProgress((v) => onProgress && onProgress(v));

// ------------------------------------------------------------------ dialogs, menus, toast
function toast(msg) { const el = $('#toast'); el.textContent = msg; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), 2600); }
let modalOpen = false;
function modal(title, body, onOk, opts = {}) {
  const layer = $('#modalLayer');
  layer.innerHTML = '';
  modalOpen = true;
  const close = () => { layer.classList.remove('on'); layer.innerHTML = ''; modalOpen = false; document.removeEventListener('keydown', onKey, true); };
  const ok = async () => { if (onOk) { const r = await onOk(); if (r === false) return; } close(); };
  const cancel = () => { opts.onCancel && opts.onCancel(); close(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); cancel(); } if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA') { e.preventDefault(); ok(); } };
  document.addEventListener('keydown', onKey, true);
  layer.append(h('div', { class: 'dialog' }, h('header', {}, title), h('div', { class: 'body' }, body),
    h('footer', {}, h('button', { class: 'btn', onclick: cancel }, opts.cancel || t('Cancel')), onOk ? h('button', { class: 'btn primary', onclick: ok }, opts.ok || t('OK')) : null)));
  layer.classList.add('on');
  return close;
}
function ask(title, text, buttons) {
  return new Promise((resolve) => {
    const layer = $('#modalLayer');
    layer.innerHTML = '';
    modalOpen = true;
    const done = (i) => { layer.classList.remove('on'); layer.innerHTML = ''; modalOpen = false; resolve(i); };
    layer.append(h('div', { class: 'dialog' }, h('header', {}, title), h('div', { class: 'body' }, text),
      h('footer', {}, buttons.map((b, i) => h('button', { class: 'btn' + (i === buttons.length - 1 ? ' primary' : ''), onclick: () => done(i) }, b)))));
    layer.classList.add('on');
  });
}

function keyLabel(k) { return k ? k.split('+').map((p) => ({ ctrl: isMac ? '⌘' : 'Ctrl', shift: isMac ? '⇧' : 'Shift', alt: isMac ? '⌥' : 'Alt', delete: 'Del', space: 'Space' }[p] || p.toUpperCase())).join(isMac ? '' : '+') : ''; }
let langPref = 'auto';
const MENUS = () => [
  [t('File'), [
    { label: t('New Project…'), key: 'ctrl+n', action: newProject },
    { label: t('Open Project…'), key: 'ctrl+o', action: openProject },
    { label: t('Save Project'), key: 'ctrl+s', action: () => saveProject() },
    { label: t('Save Project As…'), key: 'ctrl+shift+s', action: () => saveProject(true) },
    '-',
    { label: t('Import Media…'), key: 'ctrl+i', action: importDialog },
    { label: t('Import Subtitles (.srt)…'), action: importSubtitles },
    { label: t('Export…'), key: 'ctrl+e', action: exportDialog },
    { label: t('Save Frame as Picture…'), key: 'ctrl+shift+e', action: saveFrame },
    '-',
    { label: t('Project Settings…'), action: () => projectSettingsDialog(false) },
  ]],
  [t('Edit'), [
    { label: t('Undo'), key: 'ctrl+z', action: undo },
    { label: t('Redo'), key: 'ctrl+shift+z', action: redo },
    '-',
    { label: t('Copy'), key: 'ctrl+c', action: copySel },
    { label: t('Paste'), key: 'ctrl+v', action: pasteClips },
    { label: t('Duplicate'), key: 'ctrl+d', action: duplicateSel },
    { label: t('Delete'), key: 'delete', action: () => deleteSelected(false) },
    { label: t('Ripple Delete'), key: 'shift+delete', action: () => deleteSelected(true) },
    { label: t('Select All'), key: 'ctrl+a', action: () => { selected = new Set(P.clips.map((c) => c.id)); renderTimeline(); renderInspector(); } },
    '-',
    { label: t('Language'), sub: [
      { label: 'Auto', check: () => langPref === 'auto', action: () => changeLang('auto') },
      { label: 'English', check: () => langPref === 'en', action: () => changeLang('en') },
      { label: 'Lietuvių', check: () => langPref === 'lt', action: () => changeLang('lt') },
    ] },
  ]],
  [t('Clip'), [
    { label: t('Split at Playhead'), key: 's', action: splitAtPlayhead },
    { label: t('Detach Audio'), action: detachAudio },
    '-',
    { label: t('Add Title'), key: 't', action: () => addTitle('title') },
    { label: t('Add Lower Third'), action: () => addTitle('lower') },
    { label: t('Add Subtitle'), action: () => addTitle('subtitle') },
    { label: t('Add Color Background'), action: addColor },
  ]],
  [t('View'), [
    { label: t('Play / Pause'), key: 'space', action: play },
    { label: t('Zoom In Timeline'), key: '=', action: () => setZoom(pps * 1.4) },
    { label: t('Zoom Out Timeline'), key: '-', action: () => setZoom(pps / 1.4) },
    { label: t('Fit Timeline'), key: '\\', action: zoomToFit },
    { label: t('Snapping'), key: 'n', check: () => snapping, action: () => { snapping = !snapping; renderTlToolbar(); } },
    '-',
    { label: t('Add Marker'), key: 'm', action: addMarker },
    { label: t('Remove Marker'), key: 'shift+m', action: removeMarker },
    { label: t('Next Marker'), key: 'ctrl+arrowright', action: () => jumpMarker(1) },
    { label: t('Previous Marker'), key: 'ctrl+arrowleft', action: () => jumpMarker(-1) },
  ]],
  [t('Help'), [
    { label: t('Keyboard Shortcuts'), action: shortcuts },
    { label: t('Frameline on GitHub'), action: () => host.openExternal('https://github.com/Vakajank-cy/frameline') },
    { label: t('Check for Updates…'), action: () => host.checkUpdates() },
    { label: t('About Frameline'), action: about },
  ]],
];
let openMenuIdx = -1;
function renderMenubar() {
  const nav = $('#menus');
  nav.innerHTML = '';
  MENUS().forEach(([name, items], i) => {
    const b = h('button', { class: openMenuIdx === i ? 'open' : '' }, name);
    b.addEventListener('mousedown', (e) => { e.preventDefault(); if (openMenuIdx === i) closeMenus(); else { openMenuIdx = i; const r = b.getBoundingClientRect(); showMenu(items, r.left, r.bottom + 2); renderMenubar(); } });
    b.addEventListener('mouseenter', () => { if (openMenuIdx >= 0 && openMenuIdx !== i) { openMenuIdx = i; const r = b.getBoundingClientRect(); showMenu(items, r.left, r.bottom + 2); renderMenubar(); } });
    nav.append(b);
  });
}
function closeMenus() { $('#menuLayer').innerHTML = ''; openMenuIdx = -1; renderMenubar(); }
function showMenu(items, x, y, level = 0) {
  const layer = $('#menuLayer');
  if (level === 0) layer.innerHTML = '';
  [...layer.querySelectorAll('.menu')].filter((m) => +m.dataset.level >= level).forEach((m) => m.remove());
  const m = h('div', { class: 'menu', 'data-level': level });
  for (const it of items) {
    if (it === '-') { m.append(h('div', { class: 'sep' })); continue; }
    const row = h('div', { class: 'item' + (it.sub ? ' sub' : '') }, it.check ? h('span', { class: 'chk' }, it.check() ? '✓' : '') : null, h('span', {}, it.label), it.key ? h('span', { class: 'key' }, keyLabel(it.key)) : null);
    row.addEventListener('mouseenter', () => { [...layer.querySelectorAll('.menu')].filter((mm) => +mm.dataset.level > level).forEach((mm) => mm.remove()); if (it.sub) { const r = row.getBoundingClientRect(); showMenu(it.sub, r.right - 2, r.top - 5, level + 1); } });
    row.addEventListener('click', () => { if (it.sub) return; closeMenus(); it.action && it.action(); });
    m.append(row);
  }
  layer.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 6) + 'px';
  m.style.top = Math.min(y, innerHeight - r.height - 6) + 'px';
}
document.addEventListener('mousedown', (e) => { if (!e.target.closest('.menu') && !e.target.closest('#menus') && $('#menuLayer').children.length) closeMenus(); });
function clipMenu(x, y) {
  showMenu([
    { label: t('Split at Playhead'), key: 's', action: splitAtPlayhead },
    { label: t('Copy'), key: 'ctrl+c', action: copySel },
    { label: t('Duplicate'), key: 'ctrl+d', action: duplicateSel },
    { label: t('Detach Audio'), action: detachAudio },
    '-',
    { label: t('Delete'), key: 'delete', action: () => deleteSelected(false) },
    { label: t('Ripple Delete'), key: 'shift+delete', action: () => deleteSelected(true) },
  ], x, y);
}
function shortcuts() {
  const rows = [['Space', t('Play / Pause')], ['J / K / L', t('Back / Pause / Forward')], ['← →', t('One frame back / forward')], ['↑ ↓', t('Previous / next edit')], ['Home / End', t('Start / end')],
    ['S', t('Split at playhead')], ['Del', t('Delete')], ['Shift+Del', t('Ripple delete')], ['T', t('Add title')], ['N', t('Snapping')], ['= / -', t('Zoom timeline')], [keyLabel('ctrl+z'), t('Undo')], [keyLabel('ctrl+e'), t('Export video')]];
  modal(t('Keyboard Shortcuts'), [h('div', { class: 'kbd-list' }, rows.flatMap(([k, l]) => [h('span', {}, l), h('kbd', {}, k)]))], null, { cancel: t('Close') });
}
async function about() {
  const s = await host.getSettings();
  modal(t('About Frameline'), [h('div', { style: { display: 'flex', gap: '14px', alignItems: 'center' } }, h('img', { src: '../assets/icon.png', style: { width: '56px', height: '56px', borderRadius: '12px' } }),
    h('div', {}, h('b', { style: { fontSize: '16px' } }, 'Frameline ' + s.version), h('div', { class: 'muted' }, t('A free, open-source video editor.')))), h('div', { class: 'muted' }, '© 2026 Vakaris Jonas Jankauskas · MIT License · ' + t('Uses FFmpeg (LGPL/GPL)'))], null, { cancel: t('Close') });
}

// ------------------------------------------------------------------ keyboard
function shortcutOf(e) {
  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push('ctrl');
  if (e.altKey) parts.push('alt');
  if (e.shiftKey) parts.push('shift');
  let k = e.key.toLowerCase();
  if (e.code.startsWith('Key')) k = e.code.slice(3).toLowerCase();
  if (k === ' ') k = 'space';
  if (k === 'backspace') k = 'delete';
  if (e.code === 'Equal') k = '=';
  if (e.code === 'Minus') k = '-';
  if (e.code === 'Backslash') k = '\\';
  parts.push(k);
  return parts.join('+');
}
const allItems = (items = MENUS().flatMap((m) => m[1])) => items.flatMap((it) => (it === '-' ? [] : it.sub ? allItems(it.sub) : [it]));
let shuttle = 0;
document.addEventListener('keydown', (e) => {
  if (modalOpen) return;
  const tag = e.target.tagName;
  if ((tag === 'INPUT' && !['range', 'checkbox'].includes(e.target.type)) || tag === 'TEXTAREA' || tag === 'SELECT') return;
  const sc = shortcutOf(e);
  const frame = 1 / P.fps;
  const nav = { arrowleft: () => seek(time - (e.shiftKey ? 1 : frame)), arrowright: () => seek(time + (e.shiftKey ? 1 : frame)), arrowup: () => jumpEdit(-1), arrowdown: () => jumpEdit(1), home: () => seek(0), end: () => seek(M.projectDuration(P)),
    k: () => pause(), l: () => { if (!playing) play(); }, j: () => { pause(); seek(time - 1); } };
  const bare = sc.replace('shift+', '');
  if (nav[bare] && !e.ctrlKey && !e.metaKey) { e.preventDefault(); nav[bare](); return; }
  if (sc === 'escape') { if ($('#menuLayer').children.length) closeMenus(); else { selected = new Set(); renderTimeline(); renderInspector(); } return; }
  const it = allItems().find((x) => x.key === sc);
  if (it) { e.preventDefault(); it.action(); }
});

// ------------------------------------------------------------------ language & start
async function changeLang(l) {
  langPref = l;
  await host.setSettings({ language: l });
  const s = await host.getSettings();
  setLang(l === 'auto' ? (s.locale.toLowerCase().startsWith('lt') ? 'lt' : 'en') : l);
  renderAll();
}
function renderAll() {
  renderMenubar();
  $('#exportBtn').innerHTML = icon('download') + t('Export');
  renderTlToolbar();
  renderBin();
  renderTimeline();
  renderInspector();
  renderTransport();
  updateTitle();
  drawFrame();
}
$('#exportBtn').addEventListener('click', exportDialog);
host.onOpenProject((p) => openProjectPath(p));
host.onCloseRequest(async () => { if (await confirmDiscard()) host.close(); });

(async function start() {
  const s = await host.getSettings();
  langPref = s.language || 'auto';
  setLang(langPref === 'auto' ? (s.locale.toLowerCase().startsWith('lt') ? 'lt' : 'en') : langPref);
  P.name = t('Untitled project');
  renderAll();
  sizePreview();
  if (await host.selftestFlag()) {
    runSelfTest({ get P() { return P; }, M, host, importPaths, addMarker, jumpMarker, addSubtitles, renderFullFrame, setTime: (v) => seek(v), addMediaToTimeline, addTitle, splitAtPlayhead, seek, buildPlan, serialize, loadProject, undo, redo,
      setSelected: (ids) => { selected = new Set(ids); }, get time() { return time; }, renderAll, drawFrame, pv });
  }
})();
