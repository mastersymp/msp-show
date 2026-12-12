// Canvas waveform + lighting-event timeline for one audio cue.
import { formatTime } from './engine.js';

const RULER = 22;

const ROW = 24;          // height of the chase/effect row inside the lane
const LANE = 54;         // top row: chase/effect blocks, bottom row: look flags
const SNAP_PX = 6;       // magnetic distance to other markers
const DB_MAX = 12; // the volume handle's top (drag to the bottom for silence)
export const isLayer = (ev) => ev.kind === 'chase' || ev.kind === 'effect';

export class Timeline {
  constructor(canvas, cb) {
    this.canvas = canvas;
    this.cb = cb;
    this.peaks = null;
    this.duration = 0;
    this.events = [];
    this.info = () => ({ name: '?', color: '#888' });
    this.playhead = null;
    this.cursor = 0;
    this.selectedId = null;
    this.startAt = 0;
    this.endAt = 0;
    this.fadeIn = 0;
    this.fadeOut = 0;
    this.volumeDb = 0;
    this.viewStart = 0;
    this.viewDur = 0;
    this.follow = true;
    this.drag = null;
    this.snapStep = 0;     // seconds; 0 = snapping off
    this.gridOrigin = 0;
    this.guide = null;     // { t, kind: 'grid'|'marker'|null }
    canvas.addEventListener('mousedown', (e) => this.onDown(e));
    window.addEventListener('mousemove', (e) => this.onMove(e));
    window.addEventListener('mouseup', (e) => this.onUp(e));
    canvas.addEventListener('dblclick', (e) => this.onDbl(e));
    canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const hit = this.hitEvent(e);
      if (hit) this.cb.onDeleteEvent && this.cb.onDeleteEvent(hit.ev.id);
    });
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  setCue({ peaks, duration, events, info, startAt, endAt, fadeIn, fadeOut, volumeDb, keepView }) {
    if (this.drag && this.drag.type === 'trim') return; // don't fight the handle being dragged
    this.fadeIn = Number(fadeIn) || 0;
    this.fadeOut = Number(fadeOut) || 0;
    this.volumeDb = Number(volumeDb) || 0;
    const changed = duration !== this.duration;
    this.peaks = peaks;
    this.duration = duration || 0;
    this.events = events || [];
    if (info) this.info = info;
    this.startAt = startAt || 0;
    this.endAt = endAt || 0;
    if (changed || !keepView) { this.viewStart = 0; this.viewDur = this.duration || 10; }
    this.draw();
  }

  zoom(factor, centerT) {
    if (!this.duration) return;
    const c = centerT ?? this.viewStart + this.viewDur / 2;
    const nd = Math.max(2, Math.min(this.duration, this.viewDur * factor));
    const frac = (c - this.viewStart) / this.viewDur;
    this.viewDur = nd;
    this.viewStart = Math.max(0, Math.min(this.duration - nd, c - frac * nd));
    this.draw();
  }

  fit() { this.viewStart = 0; this.viewDur = this.duration || 10; this.draw(); }

  get w() { return this.canvas.clientWidth; }
  get h() { return this.canvas.clientHeight; }
  tx(t) { return ((t - this.viewStart) / this.viewDur) * this.w; }
  xt(x) { return this.viewStart + (x / this.w) * this.viewDur; }
  evtX(e) { const r = this.canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

  // Snap a time to the grid and (magnetically) to other markers / block ends.
  // Returns { t, kind } where kind says what it lined up with.
  snap(t, exceptId, free) {
    if (free) return { t, kind: null };
    const pxT = (SNAP_PX / Math.max(1, this.w)) * this.viewDur;
    let best = null;
    for (const ev of this.events) {
      if (ev.id === exceptId) continue;
      const pts = [ev.time];
      if (isLayer(ev)) pts.push(ev.time + (Number(ev.length) || 0));
      for (const p of pts) {
        const d = Math.abs(p - t);
        if (d <= pxT && (!best || d < best.d)) best = { t: p, d };
      }
    }
    if (best) return { t: best.t, kind: 'marker' };
    if (this.snapStep > 0) {
      const g = this.gridOrigin + Math.round((t - this.gridOrigin) / this.snapStep) * this.snapStep;
      return { t: Math.round(g * 1000) / 1000, kind: 'grid' };
    }
    return { t, kind: null };
  }

  // What a time already lines up with (for the guide colour).
  isAligned(t, exceptId) {
    const eps = 0.0015;
    for (const ev of this.events) {
      if (ev.id === exceptId) continue;
      if (Math.abs(ev.time - t) < eps) return 'marker';
      if (isLayer(ev) && Math.abs(ev.time + (Number(ev.length) || 0) - t) < eps) return 'marker';
    }
    if (this.snapStep > 0) {
      const k = (t - this.gridOrigin) / this.snapStep;
      if (Math.abs(k - Math.round(k)) * this.snapStep < eps) return 'grid';
    }
    return null;
  }

  // ---- trim / fade / volume handles on the waveform
  get endEff() { return this.endAt > 0 && this.endAt < this.duration ? this.endAt : this.duration; }
  get waveTop() { return RULER; }
  get waveBot() { return this.h - LANE; }
  // Fader-style taper: more room near 0 dB, silent at the bottom, +12 dB at the top.
  volY(db = this.volumeDb) {
    const gmax = Math.pow(10, DB_MAX / 20);
    const k = db <= -60 ? 0 : Math.pow(Math.min(gmax, Math.pow(10, db / 20)) / gmax, 0.25);
    return this.waveBot - 6 - k * (this.waveBot - this.waveTop - 22);
  }
  yDb(y) {
    const k = Math.max(0, Math.min(1, (this.waveBot - 6 - y) / (this.waveBot - this.waveTop - 22)));
    if (k < 0.06) return -60; // all the way down = silent
    return Math.max(-59.5, Math.min(DB_MAX, 20 * Math.log10(Math.pow(k, 4) * Math.pow(10, DB_MAX / 20))));
  }
  trimPoints() {
    const vy = this.volY();
    return {
      start: this.tx(this.startAt), end: this.tx(this.endEff),
      fi: [this.tx(this.startAt + this.fadeIn), vy], fo: [this.tx(this.endEff - this.fadeOut), vy], vy,
    };
  }
  hitTrim(e) {
    if (!this.duration || this.handles === false) return null;
    const { x, y } = this.evtX(e);
    if (y < this.waveTop || y > this.waveBot) return null;
    const p = this.trimPoints();
    if (Math.hypot(x - p.fo[0], y - p.fo[1]) <= 8) return 'fadeOut';
    if (Math.hypot(x - p.fi[0], y - p.fi[1]) <= 8) return 'fadeIn';
    if (Math.abs(x - p.start) <= 5) return 'start';
    if (Math.abs(x - p.end) <= 5) return 'end';
    if (Math.abs(y - p.vy) <= 5 && x > p.fi[0] && x < p.fo[0]) return 'vol';
    return null;
  }
  trimValues() { return { startAt: this.startAt, endAt: this.endAt, fadeIn: this.fadeIn, fadeOut: this.fadeOut, volumeDb: this.volumeDb }; }

  hitEvent(e) {
    const { x, y } = this.evtX(e);
    const laneTop = this.h - LANE;
    if (y >= laneTop && y < laneTop + ROW) {
      // chase/effect blocks: right edge resizes
      for (let i = this.events.length - 1; i >= 0; i--) {
        const ev = this.events[i];
        if (!isLayer(ev)) continue;
        const x0 = this.tx(ev.time), x1 = this.tx(ev.time + (Number(ev.length) || 0));
        if (x >= x1 - 6 && x <= x1 + 3) return { ev, part: 'resize' };
        if (x >= x0 - 2 && x <= x1) return { ev, part: 'move' };
      }
      return null;
    }
    if (y >= laneTop + ROW) {
      for (let i = this.events.length - 1; i >= 0; i--) {
        const ev = this.events[i];
        if (isLayer(ev)) continue;
        const ex = this.tx(ev.time);
        if (x >= ex - 3 && x <= ex + (ev.__w || 60)) return { ev, part: 'move' };
      }
      return null;
    }
    // over the waveform: grab a look marker line within 4 px
    for (const ev of this.events) if (!isLayer(ev) && Math.abs(this.tx(ev.time) - x) <= 4) return { ev, part: 'move' };
    return null;
  }

  onDown(e) {
    if (e.button !== 0 || !this.duration) return;
    const trim = this.hitTrim(e);
    if (trim) {
      this.drag = { type: 'trim', what: trim, before: this.trimValues(), startX: this.evtX(e).x, startY: this.evtX(e).y, moved: false };
      this.draw();
      return;
    }
    const hit = this.hitEvent(e);
    if (hit) {
      const ev = hit.ev;
      this.selectedId = ev.id;
      this.cb.onSelectEvent && this.cb.onSelectEvent(ev.id);
      this.drag = {
        type: hit.part, ev, startX: this.evtX(e).x, moved: false,
        before: { time: ev.time, length: ev.length },
      };
    } else {
      const t = Math.max(0, Math.min(this.duration, this.xt(this.evtX(e).x)));
      this.drag = { type: 'scrub' };
      this.cb.onScrub && this.cb.onScrub(t);
    }
    this.draw();
  }

  onMove(e) {
    if (!this.drag) {
      if (e.target === this.canvas && this.duration) {
        const trim = this.hitTrim(e);
        if (trim) { this.canvas.style.cursor = trim === 'vol' ? 'ns-resize' : trim === 'fadeIn' || trim === 'fadeOut' ? 'grab' : 'ew-resize'; this.hover = trim; this.draw(); return; }
        if (this.hover) { this.hover = null; this.draw(); }
        const hit = this.hitEvent(e);
        this.canvas.style.cursor = hit ? (hit.part === 'resize' ? 'ew-resize' : 'grab') : 'default';
      }
      return;
    }
    const { x } = this.evtX(e);
    const d = this.drag;
    if (d.type === 'trim') {
      if (Math.abs(x - d.startX) > 1 || Math.abs(this.evtX(e).y - d.startY) > 1) d.moved = true;
      if (!d.moved) return;
      const b = d.before, dur = this.duration;
      const t = Math.max(0, Math.min(dur, this.xt(x)));
      const snapT = (v) => (this.snapStep > 0 && !e.altKey ? this.snap(v, null, false).t : v);
      const r2 = (v) => Math.round(v * 100) / 100;
      const bEnd = b.endAt > 0 && b.endAt < dur ? b.endAt : dur;
      if (d.what === 'start') {
        this.startAt = r2(Math.max(0, Math.min(bEnd - 0.5 - b.fadeOut, snapT(t))));
        this.fadeIn = Math.min(b.fadeIn, Math.max(0, bEnd - this.startAt - b.fadeOut));
      } else if (d.what === 'end') {
        const v = r2(Math.max(b.startAt + 0.5 + b.fadeIn, Math.min(dur, snapT(t))));
        this.endAt = v >= dur - 0.02 ? 0 : v;
        this.fadeOut = Math.min(b.fadeOut, Math.max(0, this.endEff - b.startAt - b.fadeIn));
      } else if (d.what === 'fadeIn') {
        this.fadeIn = r2(Math.max(0, Math.min(bEnd - b.startAt - b.fadeOut, t - b.startAt)));
      } else if (d.what === 'fadeOut') {
        this.fadeOut = r2(Math.max(0, Math.min(bEnd - b.startAt - b.fadeIn, bEnd - t)));
      }
      if (d.what === 'vol' || ((d.what === 'fadeIn' || d.what === 'fadeOut') && e.shiftKey)) {
        let db = this.yDb(this.evtX(e).y);
        if (db > -60) { db = Math.round(db * 2) / 2; if (Math.abs(db) <= 0.75) db = 0; }
        this.volumeDb = db;
      }
      this.guide = d.what === 'start' ? { t: this.startAt, kind: null } : d.what === 'end' ? { t: this.endEff, kind: null } : null;
      this.draw();
      this.cb.onTrimming && this.cb.onTrimming(this.trimValues(), d.what);
      return;
    }
    if (d.type === 'move' || d.type === 'resize') {
      if (Math.abs(x - d.startX) > 2) d.moved = true;
      if (!d.moved) return;
      const dt = ((x - d.startX) / this.w) * this.viewDur;
      const free = e.altKey;
      if (d.type === 'move') {
        let t = Math.max(0, Math.min(this.duration, d.before.time + dt));
        let s = this.snap(t, d.ev.id, free);
        // a block may also line up by its end
        if (isLayer(d.ev) && !s.kind) {
          const len = Number(d.ev.length) || 0;
          const se = this.snap(t + len, d.ev.id, free);
          if (se.kind) s = { t: se.t - len, kind: se.kind };
        }
        d.ev.time = Math.max(0, Math.min(this.duration, Math.round(s.t * 1000) / 1000));
        this.guide = { t: d.ev.time, kind: s.kind || this.isAligned(d.ev.time, d.ev.id) };
      } else {
        const end = d.before.time + (Number(d.before.length) || 0) + dt;
        const s = this.snap(Math.min(this.duration, end), d.ev.id, free);
        const len = Math.max(0.1, Math.round((s.t - d.ev.time) * 1000) / 1000);
        d.ev.length = len;
        this.guide = { t: d.ev.time + len, kind: s.kind || this.isAligned(d.ev.time + len, d.ev.id) };
      }
      this.draw();
      this.cb.onDragging && this.cb.onDragging(d.ev);
    } else if (d.type === 'scrub') {
      const t = Math.max(0, Math.min(this.duration, this.xt(x)));
      this.cb.onScrub && this.cb.onScrub(t);
    }
  }

  onUp() {
    if (!this.drag) return;
    const d = this.drag;
    this.drag = null;
    this.guide = null;
    if (d.type === 'trim') { if (d.moved) this.cb.onTrimCommit && this.cb.onTrimCommit(this.trimValues(), d.before); this.draw(); return; }
    if ((d.type === 'move' || d.type === 'resize') && d.moved) this.cb.onCommit && this.cb.onCommit(d.ev, d.before);
    this.draw();
  }

  onDbl(e) {
    if (!this.duration) return;
    const hit = this.hitEvent(e);
    if (hit) { this.cb.onEditEvent && this.cb.onEditEvent(hit.ev.id); return; }
    const raw = Math.max(0, this.xt(this.evtX(e).x));
    const t = this.snapStep > 0 ? this.snap(raw, null, e.altKey).t : raw;
    this.cb.onAddAt && this.cb.onAddAt(Math.min(this.duration, t));
  }

  onWheel(e) {
    if (!this.duration) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey || e.altKey) {
      this.zoom(e.deltaY > 0 ? 1.15 : 1 / 1.15, this.xt(this.evtX(e).x));
    } else {
      const d = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / this.w * this.viewDur;
      this.viewStart = Math.max(0, Math.min(this.duration - this.viewDur, this.viewStart + d));
      this.follow = false;
      clearTimeout(this._followTimer);
      this._followTimer = setTimeout(() => { this.follow = this.followPref !== false; }, 3000);
      this.draw();
    }
  }

  setPlayhead(t) {
    this.playhead = t;
    if (t != null && this.follow && !this.drag && this.viewDur < this.duration) {
      if (t > this.viewStart + this.viewDur * 0.92 || t < this.viewStart) {
        this.viewStart = Math.max(0, Math.min(this.duration - this.viewDur, t - this.viewDur * 0.1));
      }
    }
    this.draw();
  }

  draw() {
    const c = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const W = this.w, H = this.h;
    if (!W || !H) return;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
      c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
    }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#12120e';
    g.fillRect(0, 0, W, H);
    if (!this.duration) {
      g.fillStyle = '#666'; g.font = '13px Figtree, system-ui, sans-serif';
      g.fillText('Select an audio cue to see its waveform and lighting timeline', 16, H / 2);
      return;
    }
    const waveTop = RULER, waveBot = H - LANE;
    const mid = (waveTop + waveBot) / 2, amp = (waveBot - waveTop) / 2 - 4;

    // grid
    if (this.snapStep > 0) {
      const stepPx = (this.snapStep / this.viewDur) * W;
      if (stepPx >= 4) {
        const k0 = Math.ceil((this.viewStart - this.gridOrigin) / this.snapStep);
        g.strokeStyle = 'rgba(255,255,255,0.06)';
        g.beginPath();
        for (let k = k0; ; k++) {
          const t = this.gridOrigin + k * this.snapStep;
          if (t > this.viewStart + this.viewDur) break;
          const x = Math.round(this.tx(t)) + 0.5;
          g.moveTo(x, waveTop); g.lineTo(x, H);
        }
        g.stroke();
      }
    }

    // trimmed regions
    g.fillStyle = 'rgba(0,0,0,0.45)';
    if (this.startAt > 0) g.fillRect(0, waveTop, Math.max(0, this.tx(this.startAt)), waveBot - waveTop);
    if (this.endAt > 0 && this.endAt < this.duration) g.fillRect(this.tx(this.endAt), waveTop, W, waveBot - waveTop);

    const looks = this.events.filter((e) => !isLayer(e)).sort((a, b) => a.time - b.time);
    const layers = this.events.filter(isLayer).sort((a, b) => a.time - b.time);

    // look fade ramps behind waveform
    for (let i = 0; i < looks.length; i++) {
      const ev = looks[i];
      const info = this.info(ev);
      const x0 = this.tx(ev.time);
      const nextT = looks[i + 1] ? looks[i + 1].time : this.duration;
      const x1 = this.tx(Math.min(ev.time + (ev.fade || 0), nextT));
      const xEnd = this.tx(nextT);
      if (xEnd < 0 || x0 > W) continue;
      g.fillStyle = hexA(info.color, 0.13);
      g.beginPath();
      g.moveTo(x0, waveBot); g.lineTo(x1, waveTop); g.lineTo(xEnd, waveTop); g.lineTo(xEnd, waveBot); g.closePath();
      g.fill();
    }

    // waveform
    if (this.peaks) {
      const p = this.peaks;
      const bucketsPerSec = p.sampleRate / p.bucket;
      g.fillStyle = '#b8a136';
      for (let x = 0; x < W; x++) {
        const t0 = this.xt(x), t1 = this.xt(x + 1);
        let b0 = Math.floor(t0 * bucketsPerSec), b1 = Math.max(b0 + 1, Math.floor(t1 * bucketsPerSec));
        if (b0 >= p.min.length || b1 <= 0) continue;
        b0 = Math.max(0, b0); b1 = Math.min(p.min.length, b1);
        let lo = 1, hi = -1;
        for (let b = b0; b < b1; b++) { if (p.min[b] < lo) lo = p.min[b]; if (p.max[b] > hi) hi = p.max[b]; }
        const y0 = mid - hi * amp, y1 = mid - lo * amp;
        g.fillRect(x, y0, 1, Math.max(1, y1 - y0));
      }
    }

    // start / end trim, fades and volume (drag them)
    if (this.handles !== false) this.drawTrim(g, W);

    // ruler
    g.fillStyle = '#1c1c16'; g.fillRect(0, 0, W, RULER);
    g.fillStyle = '#a3a394'; g.strokeStyle = '#3a3a30';
    g.font = '10px Figtree, system-ui, sans-serif';
    const step = niceStep(this.viewDur / (W / 90));
    for (let t = Math.ceil(this.viewStart / step) * step; t <= this.viewStart + this.viewDur; t += step) {
      const x = Math.round(this.tx(t)) + 0.5;
      g.beginPath(); g.moveTo(x, RULER - 6); g.lineTo(x, RULER); g.stroke();
      g.fillText(formatTime(t, step < 1), x + 3, 13);
    }

    // lane background: top row (chases/effects), bottom row (looks)
    const laneTop = H - LANE;
    g.fillStyle = '#16160f'; g.fillRect(0, laneTop, W, ROW);
    g.fillStyle = '#191914'; g.fillRect(0, laneTop + ROW, W, LANE - ROW);
    g.font = '11px Figtree, system-ui, sans-serif';

    // chase / effect blocks
    for (const ev of layers) {
      const info = this.info(ev);
      const sel = ev.id === this.selectedId;
      const x0 = this.tx(ev.time), x1 = this.tx(ev.time + (Number(ev.length) || 0));
      if (x1 < 0 || x0 > W) continue;
      const bw = Math.max(4, x1 - x0);
      g.fillStyle = hexA(info.color, sel ? 0.95 : 0.75);
      roundRect(g, x0, laneTop + 3, bw, ROW - 6, 4); g.fill();
      if (sel) { g.strokeStyle = '#fff'; g.lineWidth = 2; roundRect(g, x0, laneTop + 3, bw, ROW - 6, 4); g.stroke(); g.lineWidth = 1; }
      // fade ramps
      const fpx = ((Number(ev.fade) || 0) / this.viewDur) * W;
      if (fpx > 1) {
        g.fillStyle = 'rgba(0,0,0,0.3)';
        g.beginPath(); g.moveTo(x0, laneTop + 3); g.lineTo(x0 + Math.min(fpx, bw / 2), laneTop + 3); g.lineTo(x0, laneTop + ROW - 3); g.fill();
        g.beginPath(); g.moveTo(x1, laneTop + 3); g.lineTo(x1 - Math.min(fpx, bw / 2), laneTop + 3); g.lineTo(x1, laneTop + ROW - 3); g.fill();
      }
      // resize handle
      g.fillStyle = 'rgba(255,255,255,0.5)';
      g.fillRect(x1 - 3, laneTop + 7, 2, ROW - 14);
      g.save(); g.beginPath(); g.rect(x0, laneTop, bw - 6, ROW); g.clip();
      g.fillStyle = textOn(info.color);
      g.fillText(`${info.kind === 'chase' ? '↻ ' : '✦ '}${info.name}`, x0 + 6, laneTop + ROW / 2 + 4);
      g.restore();
    }

    // look flags
    for (const ev of looks) {
      const x = Math.round(this.tx(ev.time)) + 0.5;
      const info = this.info(ev);
      const sel = ev.id === this.selectedId;
      const label = `${info.name}${ev.fade ? `  ${ev.fade}s` : ''}`;
      const tw = g.measureText(label).width + 12;
      ev.__w = tw;
      if (x < -tw || x > W + 2) continue;
      g.strokeStyle = sel ? '#fff' : hexA(info.color, 0.9);
      g.lineWidth = sel ? 2 : 1;
      g.beginPath(); g.moveTo(x, RULER); g.lineTo(x, laneTop); g.moveTo(x, laneTop + ROW); g.lineTo(x, H - 4); g.stroke();
      g.fillStyle = sel ? '#ffffff' : info.color;
      roundRect(g, x, laneTop + ROW + 5, tw, LANE - ROW - 10, 4); g.fill();
      g.fillStyle = sel ? '#000' : textOn(info.color);
      g.fillText(label, x + 6, laneTop + ROW + (LANE - ROW) / 2 + 4);
    }
    g.lineWidth = 1;

    // lining-up guide while dragging
    if (this.guide) {
      const gx = Math.round(this.tx(this.guide.t)) + 0.5;
      const ok = !!this.guide.kind;
      g.strokeStyle = ok ? '#7fae1e' : '#d4a800';
      g.setLineDash([5, 4]); g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(gx, 0); g.lineTo(gx, H); g.stroke();
      g.setLineDash([]); g.lineWidth = 1;
      const txt = `${formatTime(this.guide.t, true)}${ok ? (this.guide.kind === 'grid' ? '  on grid' : '  lined up') : ''}`;
      const tw = g.measureText(txt).width + 10;
      const lx = Math.min(W - tw - 2, gx + 4);
      g.fillStyle = ok ? '#7fae1e' : '#d4a800';
      roundRect(g, lx, RULER + 3, tw, 17, 3); g.fill();
      g.fillStyle = '#111';
      g.fillText(txt, lx + 5, RULER + 15);
    }

    // cursor
    const cx = Math.round(this.tx(this.cursor)) + 0.5;
    g.strokeStyle = '#8ab8ff'; g.setLineDash([4, 3]);
    g.beginPath(); g.moveTo(cx, RULER); g.lineTo(cx, laneTop); g.stroke();
    g.setLineDash([]);

    // playhead
    if (this.playhead != null) {
      const px = Math.round(this.tx(this.playhead)) + 0.5;
      g.strokeStyle = '#ff4d4d'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(px, 0); g.lineTo(px, H); g.stroke();
      g.lineWidth = 1;
    }
  }
}

Timeline.prototype.drawTrim = function drawTrim(g, W) {
  const p = this.trimPoints(), top = this.waveTop, bot = this.waveBot;
  const act = (k) => (this.drag && this.drag.type === 'trim' && this.drag.what === k) || this.hover === k;
  // envelope: up from silence at the start, across at the volume, down to silence at the end
  g.strokeStyle = 'rgba(140, 210, 255, 0.9)'; g.lineWidth = act('vol') ? 2.5 : 1.5;
  g.beginPath(); g.moveTo(p.start, bot - 2); g.lineTo(p.fi[0], p.vy); g.lineTo(p.fo[0], p.vy); g.lineTo(p.end, bot - 2); g.stroke();
  g.fillStyle = 'rgba(140, 210, 255, 0.10)';
  g.beginPath(); g.moveTo(p.start, bot); g.lineTo(p.fi[0], p.vy); g.lineTo(p.fo[0], p.vy); g.lineTo(p.end, bot); g.closePath(); g.fill();
  // 0 dB reference while dragging the volume
  if (act('vol')) { g.setLineDash([3, 4]); g.strokeStyle = 'rgba(255,255,255,0.25)'; g.lineWidth = 1; const y0 = this.volY(0); g.beginPath(); g.moveTo(0, y0); g.lineTo(W, y0); g.stroke(); g.setLineDash([]); }
  // start and end lines with tabs
  const tab = (x, label, left, on) => {
    g.strokeStyle = on ? '#ffffff' : '#8cd2ff'; g.lineWidth = on ? 2 : 1.5;
    g.beginPath(); g.moveTo(Math.round(x) + 0.5, top); g.lineTo(Math.round(x) + 0.5, bot); g.stroke();
    g.fillStyle = on ? '#ffffff' : '#8cd2ff';
    const tw = 34;
    g.beginPath(); roundRectPath(g, left ? x - tw : x, top + 1, tw, 15, 3); g.fill();
    g.fillStyle = '#0d1b24'; g.font = '600 10px Figtree, system-ui, sans-serif';
    g.fillText(label, (left ? x - tw : x) + 6, top + 12);
  };
  tab(p.start, 'START', false, act('start'));
  tab(p.end, 'END', true, act('end'));
  // fade handles
  for (const [k, pt, val] of [['fadeIn', p.fi, this.fadeIn], ['fadeOut', p.fo, this.fadeOut]]) {
    const on = act(k);
    g.fillStyle = on ? '#ffffff' : '#8cd2ff'; g.strokeStyle = '#0d1b24'; g.lineWidth = 1.5;
    g.beginPath(); g.rect(pt[0] - 5, pt[1] - 5, 10, 10); g.fill(); g.stroke();
    if (on || val > 0) {
      g.font = '10px Figtree, system-ui, sans-serif'; g.fillStyle = '#8cd2ff';
      const s = `${k === 'fadeIn' ? 'fade in' : 'fade out'} ${val.toFixed(1)}s`;
      const tw = g.measureText(s).width;
      pill(g, s, k === 'fadeIn' ? pt[0] + 8 : pt[0] - tw - 18, pt[1] - 20, on);
    }
  }
  // volume label
  const vs = this.volumeDb <= -60 ? 'silent' : `${this.volumeDb > 0 ? '+' : ''}${this.volumeDb.toFixed(1)} dB`;
  g.font = '600 10px Figtree, system-ui, sans-serif';
  const vx = Math.max(p.fi[0] + 60, Math.min(p.fo[0] - 70, (p.fi[0] + p.fo[0]) / 2));
  if (p.fo[0] - p.fi[0] > 170) pill(g, `vol ${vs}`, vx - 30, p.vy - 20, act('vol'));
  g.lineWidth = 1;
};
function pill(g, text, x, y, on) {
  g.font = '600 10px Figtree, system-ui, sans-serif';
  const w = g.measureText(text).width + 10;
  g.fillStyle = on ? 'rgba(255,255,255,0.95)' : 'rgba(10,22,30,0.85)';
  g.beginPath(); roundRectPath(g, x, y, w, 15, 3); g.fill();
  g.fillStyle = on ? '#0d1b24' : '#8cd2ff';
  g.fillText(text, x + 5, y + 11);
}
function roundRectPath(g, x, y, w, h, r) {
  g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
  g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  g.lineTo(x + r, y + h); g.quadraticCurveTo(x, y + h, x, y + h - r);
  g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y); g.closePath();
}

function niceStep(raw) {
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
  return steps.find((s) => s >= raw) || 600;
}
function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
  g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  g.lineTo(x + r, y + h); g.quadraticCurveTo(x, y + h, x, y + h - r);
  g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y); g.closePath();
}
export function hexA(hex, a) {
  const h = (hex || '#888888').replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
export function textOn(hex) {
  const h = (hex || '#888888').replace('#', '');
  const n = parseInt(h, 16);
  const l = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return l > 150 ? '#111' : '#fff';
}
