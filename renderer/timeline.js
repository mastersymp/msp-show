// Canvas waveform + lighting-event timeline for one audio cue.
import { formatTime } from './engine.js';

const RULER = 22;

const ROW = 24;          // height of the chase/effect row inside the lane
const LANE = 54;         // top row: chase/effect blocks, bottom row: look flags
const SNAP_PX = 6;       // magnetic distance to other markers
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

  setCue({ peaks, duration, events, info, startAt, endAt, keepView }) {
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
        const hit = this.hitEvent(e);
        this.canvas.style.cursor = hit ? (hit.part === 'resize' ? 'ew-resize' : 'grab') : 'default';
      }
      return;
    }
    const { x } = this.evtX(e);
    const d = this.drag;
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
