// Canvas waveform + lighting-event timeline for one audio cue.
import { formatTime } from './engine.js';

const RULER = 22;
const LANE = 34;

export class Timeline {
  constructor(canvas, cb) {
    this.canvas = canvas;
    this.cb = cb;
    this.peaks = null;
    this.duration = 0;
    this.events = [];
    this.sceneInfo = () => ({ name: '?', color: '#888' });
    this.playhead = null;
    this.cursor = 0;
    this.selectedId = null;
    this.startAt = 0;
    this.endAt = 0;
    this.viewStart = 0;
    this.viewDur = 0;
    this.follow = true;
    this.drag = null;
    this.hover = null;
    canvas.addEventListener('mousedown', (e) => this.onDown(e));
    window.addEventListener('mousemove', (e) => this.onMove(e));
    window.addEventListener('mouseup', (e) => this.onUp(e));
    canvas.addEventListener('dblclick', (e) => this.onDbl(e));
    canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const hit = this.hitEvent(e);
      if (hit) this.cb.onDeleteEvent && this.cb.onDeleteEvent(hit.id);
    });
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  setCue({ peaks, duration, events, sceneInfo, startAt, endAt, keepView }) {
    const changed = duration !== this.duration;
    this.peaks = peaks;
    this.duration = duration || 0;
    this.events = events || [];
    if (sceneInfo) this.sceneInfo = sceneInfo;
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

  hitEvent(e) {
    const { x, y } = this.evtX(e);
    if (y < this.h - LANE - 4) {
      // allow grabbing the marker line anywhere (within 4px)
      for (const ev of this.events) if (Math.abs(this.tx(ev.time) - x) <= 4) return ev;
      return null;
    }
    // flags in lane: test last-drawn first
    for (let i = this.events.length - 1; i >= 0; i--) {
      const ev = this.events[i];
      const ex = this.tx(ev.time);
      const wLabel = ev.__w || 60;
      if (x >= ex - 3 && x <= ex + wLabel) return ev;
    }
    return null;
  }

  onDown(e) {
    if (e.button !== 0 || !this.duration) return;
    const hit = this.hitEvent(e);
    if (hit) {
      this.selectedId = hit.id;
      this.cb.onSelectEvent && this.cb.onSelectEvent(hit.id);
      this.drag = { type: 'event', ev: hit, startX: this.evtX(e).x, orig: hit.time, moved: false };
    } else {
      const t = Math.max(0, Math.min(this.duration, this.xt(this.evtX(e).x)));
      this.drag = { type: 'scrub' };
      this.cb.onScrub && this.cb.onScrub(t);
    }
    this.draw();
  }

  onMove(e) {
    if (!this.drag) return;
    const { x } = this.evtX(e);
    if (this.drag.type === 'event') {
      const dt = ((x - this.drag.startX) / this.w) * this.viewDur;
      if (Math.abs(x - this.drag.startX) > 2) this.drag.moved = true;
      if (this.drag.moved) {
        this.drag.ev.time = Math.max(0, Math.min(this.duration, Math.round((this.drag.orig + dt) * 100) / 100));
        this.draw();
        this.cb.onDragging && this.cb.onDragging(this.drag.ev);
      }
    } else if (this.drag.type === 'scrub') {
      const t = Math.max(0, Math.min(this.duration, this.xt(x)));
      this.cb.onScrub && this.cb.onScrub(t);
    }
  }

  onUp() {
    if (!this.drag) return;
    if (this.drag.type === 'event' && this.drag.moved) this.cb.onMoveEvent && this.cb.onMoveEvent(this.drag.ev.id, this.drag.ev.time);
    this.drag = null;
  }

  onDbl(e) {
    if (!this.duration) return;
    const hit = this.hitEvent(e);
    if (hit) { this.cb.onEditEvent && this.cb.onEditEvent(hit.id); return; }
    this.cb.onAddAt && this.cb.onAddAt(Math.max(0, this.xt(this.evtX(e).x)));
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

    // trimmed regions
    g.fillStyle = 'rgba(0,0,0,0.45)';
    if (this.startAt > 0) g.fillRect(0, waveTop, Math.max(0, this.tx(this.startAt)), waveBot - waveTop);
    if (this.endAt > 0 && this.endAt < this.duration) g.fillRect(this.tx(this.endAt), waveTop, W, waveBot - waveTop);

    // fade ramps behind waveform
    const sorted = [...this.events].sort((a, b) => a.time - b.time);
    for (let i = 0; i < sorted.length; i++) {
      const ev = sorted[i];
      const info = this.sceneInfo(ev.sceneId);
      const x0 = this.tx(ev.time);
      const nextT = sorted[i + 1] ? sorted[i + 1].time : this.duration;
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

    // event lane
    g.fillStyle = '#191914'; g.fillRect(0, H - LANE, W, LANE);
    g.font = '11px Figtree, system-ui, sans-serif';
    for (const ev of sorted) {
      const x = Math.round(this.tx(ev.time)) + 0.5;
      const info = this.sceneInfo(ev.sceneId);
      const sel = ev.id === this.selectedId;
      const label = `${info.name}${ev.fade ? `  ${ev.fade}s` : ''}`;
      const tw = g.measureText(label).width + 12;
      ev.__w = tw;
      if (x < -tw || x > W + 2) continue;
      g.strokeStyle = sel ? '#fff' : hexA(info.color, 0.9);
      g.lineWidth = sel ? 2 : 1;
      g.beginPath(); g.moveTo(x, RULER); g.lineTo(x, H - 4); g.stroke();
      g.fillStyle = sel ? '#ffffff' : info.color;
      roundRect(g, x, H - LANE + 6, tw, LANE - 12, 4); g.fill();
      g.fillStyle = sel ? '#000' : textOn(info.color);
      g.fillText(label, x + 6, H - LANE / 2 + 4);
    }
    g.lineWidth = 1;

    // cursor
    const cx = Math.round(this.tx(this.cursor)) + 0.5;
    g.strokeStyle = '#8ab8ff'; g.setLineDash([4, 3]);
    g.beginPath(); g.moveTo(cx, RULER); g.lineTo(cx, H - LANE); g.stroke();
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
