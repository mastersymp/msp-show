// 2D virtual stage: draws every patched fixture with the colour and intensity
// it is receiving in the live DMX frame, as a front view with beams falling to the floor.
import { fixtureChannels } from './engine.js';

export const SHAPES = { par: 'Par / wash', spot: 'Spot (narrow)', bar: 'LED bar', mover: 'Moving head', blinder: 'Blinder / flood' };

export const DEFAULT_STAGE = { background: '#0e0e0b', floor: 0.86, showLabels: true, haze: 0.5 };

// Colour + intensity a fixture is outputting, from its DMX channels.
export function fixtureLight(fx, frame) {
  const chs = fixtureChannels(fx);
  const get = (re) => { const i = chs.findIndex((n) => re.test(n)); return i < 0 ? null : frame[fx.address - 1 + i] ?? 0; };
  let r = get(/^red$/i), g = get(/^green$/i), b = get(/^blue$/i);
  const w = get(/^(white|warm ?white|cool ?white)$/i), a = get(/^amber$/i), uv = get(/^uv$/i);
  const dim = get(/^(dimmer|intensity|master)$/i);
  const hasColour = r !== null || g !== null || b !== null || w !== null || a !== null;
  if (!hasColour) { r = g = b = 255; } // plain dimmer: warm white
  r = r || 0; g = g || 0; b = b || 0;
  if (w) { r += w; g += w; b += w * 0.92; }
  if (a) { r += a; g += a * 0.6; }
  if (uv) { r += uv * 0.35; b += uv * 0.8; }
  const max = Math.max(r, g, b, 1);
  let level = Math.min(1, max / 255);
  if (!hasColour) { level = 1; r = 255; g = 214; b = 170; }
  const norm = 255 / max;
  let intensity = level * (dim === null ? 1 : dim / 255);
  const strobe = get(/^(strobe|shutter)$/i);
  if (strobe && strobe > 10) {
    const hz = 1 + (strobe / 255) * 19;
    if (Math.floor(performance.now() / (500 / hz)) % 2) intensity = 0;
  }
  const pan = get(/^pan$/i), tilt = get(/^tilt$/i);
  return {
    rgb: [Math.min(255, r * norm), Math.min(255, g * norm), Math.min(255, b * norm)],
    intensity,
    pan: pan === null ? null : pan / 255,
    tilt: tilt === null ? null : tilt / 255,
  };
}

export function defaultPlacement(fixtures) {
  // Spread unplaced fixtures across an upstage truss line.
  const unplaced = fixtures.filter((f) => !f.stage);
  unplaced.forEach((f, i) => {
    f.stage = { x: (i + 1) / (unplaced.length + 1), y: 0.14, shape: guessShape(f), angle: 0, beam: 1 };
  });
}

function guessShape(fx) {
  if (fx.profile === 'mover') return 'mover';
  if (fx.profile === 'dimmer') return 'blinder';
  return 'par';
}

export const STAGE_GRID = 40;   // grid cells across / down when snapping
const GUIDE_PX = 6;

export class StageView {
  constructor(canvas, { editable = false, onSelect, onMove } = {}) {
    this.canvas = canvas;
    this.editable = editable;
    this.onSelect = onSelect;
    this.onMove = onMove;
    this.selectedId = null;
    this.selected = new Set();
    this.snap = false;
    this.guides = true;
    this.guideLines = null; // { x: [...], y: [...] } in 0..1 while dragging
    this.drag = null;
    if (editable) {
      canvas.addEventListener('mousedown', (e) => this.down(e));
      window.addEventListener('mousemove', (e) => this.move(e));
      window.addEventListener('mouseup', () => this.up());
    }
  }

  pos(e) { const r = this.canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; }

  hit(p) {
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    let best = null, bd = 1e9;
    for (const fx of this.fixtures || []) {
      if (!fx.stage) continue;
      const dx = (fx.stage.x - p.x) * W, dy = (fx.stage.y - p.y) * H;
      const d = Math.hypot(dx, dy);
      if (d < 18 && d < bd) { best = fx; bd = d; }
    }
    return best;
  }

  select(ids, primary) {
    this.selected = new Set(ids);
    this.selectedId = primary ?? (ids[ids.length - 1] || null);
    this.onSelect && this.onSelect(this.selectedId, [...this.selected]);
  }

  down(e) {
    const p = this.pos(e);
    const fx = this.hit(p);
    if (!fx) { this.select([]); return; }
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      const ids = new Set(this.selected);
      if (ids.has(fx.id)) ids.delete(fx.id); else ids.add(fx.id);
      this.select([...ids], ids.has(fx.id) ? fx.id : [...ids].pop());
      if (!ids.has(fx.id)) return;
    } else if (!this.selected.has(fx.id)) {
      this.select([fx.id], fx.id);
    } else {
      this.selectedId = fx.id;
      this.onSelect && this.onSelect(fx.id, [...this.selected]);
    }
    const group = (this.fixtures || []).filter((f) => this.selected.has(f.id) && f.stage);
    this.drag = { fx, px: p.x, py: p.y, moved: false, starts: group.map((f) => ({ fx: f, start: { ...f.stage } })) };
  }

  move(e) {
    if (!this.drag) return;
    const p = this.pos(e);
    const W = this.canvas.clientWidth || 1, H = this.canvas.clientHeight || 1;
    const d = this.drag;
    const lead = d.starts.find((s) => s.fx === d.fx).start;
    let nx = Math.max(0.01, Math.min(0.99, lead.x + p.x - d.px));
    let ny = Math.max(0.02, Math.min(0.95, lead.y + p.y - d.py));
    const snapGrid = this.snap !== e.shiftKey; // Shift flips snapping for this drag
    if (snapGrid) { nx = Math.round(nx * STAGE_GRID) / STAGE_GRID; ny = Math.round(ny * STAGE_GRID) / STAGE_GRID; }
    const lines = { x: [], y: [] };
    if (this.guides && !e.altKey) {
      const others = (this.fixtures || []).filter((f) => f.stage && !this.selected.has(f.id));
      let bx = null, by = null;
      for (const o of others) {
        const dx = Math.abs(o.stage.x - nx) * W, dy = Math.abs(o.stage.y - ny) * H;
        if (dx <= GUIDE_PX && (!bx || dx < bx.d)) bx = { v: o.stage.x, d: dx };
        if (dy <= GUIDE_PX && (!by || dy < by.d)) by = { v: o.stage.y, d: dy };
      }
      if (bx) { nx = bx.v; lines.x.push(bx.v); }
      if (by) { ny = by.v; lines.y.push(by.v); }
      // centre line of the stage
      if (!bx && Math.abs(nx - 0.5) * W <= GUIDE_PX) { nx = 0.5; lines.x.push(0.5); }
    }
    const dx = nx - lead.x, dy = ny - lead.y;
    for (const { fx, start } of d.starts) {
      fx.stage.x = Math.max(0.01, Math.min(0.99, start.x + dx));
      fx.stage.y = Math.max(0.02, Math.min(0.95, start.y + dy));
    }
    this.guideLines = lines.x.length || lines.y.length ? lines : null;
    d.moved = true;
  }

  up() {
    if (this.drag && this.drag.moved) this.onMove && this.onMove(this.drag.starts);
    this.drag = null;
    this.guideLines = null;
  }

  draw(fixtures, frame, stage = DEFAULT_STAGE) {
    this.fixtures = fixtures;
    const c = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth, H = c.clientHeight;
    if (!W || !H) return;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.globalCompositeOperation = 'source-over';
    const floorY = (stage.floor ?? 0.86) * H;
    // back wall + floor
    const wall = g.createLinearGradient(0, 0, 0, floorY);
    wall.addColorStop(0, stage.background || '#0b0d12');
    wall.addColorStop(1, shade(stage.background || '#0b0d12', 10));
    g.fillStyle = wall; g.fillRect(0, 0, W, floorY);
    g.fillStyle = shade(stage.background || '#0b0d12', 6); g.fillRect(0, floorY, W, H - floorY);
    g.strokeStyle = '#2a2f3a'; g.beginPath(); g.moveTo(0, floorY + 0.5); g.lineTo(W, floorY + 0.5); g.stroke();
    const haze = stage.haze ?? 0.5;
    const unit = Math.min(W, H);

    // beams (additive)
    g.globalCompositeOperation = 'lighter';
    for (const fx of fixtures) {
      if (!fx.stage) continue;
      const L = fixtureLight(fx, frame);
      if (L.intensity <= 0.01) continue;
      const s = fx.stage;
      const x = s.x * W, y = s.y * H;
      const col = (a) => `rgba(${L.rgb[0] | 0},${L.rgb[1] | 0},${L.rgb[2] | 0},${a})`;
      let angle = (s.angle || 0) * Math.PI / 180;
      if (L.pan !== null) angle += (L.pan - 0.5) * Math.PI * 0.9;
      const tiltScale = L.tilt !== null ? 0.4 + L.tilt * 0.6 : 1;
      const beam = (s.beam || 1);
      const spread = { spot: 0.06, mover: 0.08, par: 0.22, bar: 0.3, blinder: 0.5 }[s.shape || 'par'] * beam;
      const len = Math.max(20, (floorY - y)) / Math.max(0.2, Math.cos(angle)) * tiltScale;
      const ex = x + Math.sin(angle) * len, ey = y + Math.cos(angle) * len;
      const half = len * Math.tan(spread);
      const nx = Math.cos(angle), ny = -Math.sin(angle);
      if (haze > 0) {
        const grad = g.createLinearGradient(x, y, ex, ey);
        grad.addColorStop(0, col(0.55 * L.intensity * haze));
        grad.addColorStop(1, col(0.05 * L.intensity * haze));
        g.fillStyle = grad;
        g.beginPath();
        g.moveTo(x - nx * 4, y - ny * 4); g.lineTo(x + nx * 4, y + ny * 4);
        g.lineTo(ex + nx * half, ey + ny * half); g.lineTo(ex - nx * half, ey - ny * half);
        g.closePath(); g.fill();
      }
      // floor / wall pool
      if (ey >= floorY - 2) {
        const rx = Math.max(10, half * 1.1), ry = Math.max(4, rx * 0.22);
        g.save(); g.translate(ex, floorY); g.scale(1, ry / rx);
        const pool = g.createRadialGradient(0, 0, 0, 0, 0, rx);
        pool.addColorStop(0, col(0.75 * L.intensity));
        pool.addColorStop(1, col(0));
        g.fillStyle = pool;
        g.beginPath(); g.arc(0, 0, rx, 0, Math.PI * 2); g.fill(); g.restore();
      }
      // glow at the lens
      const glow = g.createRadialGradient(x, y, 0, x, y, unit * 0.06);
      glow.addColorStop(0, col(0.9 * L.intensity));
      glow.addColorStop(1, col(0));
      g.fillStyle = glow; g.beginPath(); g.arc(x, y, unit * 0.06, 0, Math.PI * 2); g.fill();
    }

    // fixture bodies + labels
    g.globalCompositeOperation = 'source-over';
    g.font = '10px Figtree, system-ui, sans-serif';
    g.textAlign = 'center';
    for (const fx of fixtures) {
      if (!fx.stage) continue;
      const L = fixtureLight(fx, frame);
      const s = fx.stage;
      const x = s.x * W, y = s.y * H;
      const lit = `rgb(${(L.rgb[0] * L.intensity + 25 * (1 - L.intensity)) | 0},${(L.rgb[1] * L.intensity + 25 * (1 - L.intensity)) | 0},${(L.rgb[2] * L.intensity + 28 * (1 - L.intensity)) | 0})`;
      g.fillStyle = '#2b2f38';
      const isSel = fx.id === this.selectedId || this.selected.has(fx.id);
      g.strokeStyle = fx.id === this.selectedId ? '#ffffff' : isSel ? '#d4a800' : '#555c69';
      g.lineWidth = isSel ? 2 : 1;
      if (s.shape === 'bar') {
        g.fillRect(x - 22, y - 5, 44, 10); g.strokeRect(x - 22, y - 5, 44, 10);
        g.fillStyle = lit; g.fillRect(x - 19, y - 2, 38, 4);
      } else {
        const r = s.shape === 'blinder' ? 10 : s.shape === 'mover' ? 9 : 7;
        g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); g.stroke();
        g.fillStyle = lit; g.beginPath(); g.arc(x, y, r - 3, 0, Math.PI * 2); g.fill();
      }
      g.lineWidth = 1;
      if (stage.showLabels !== false) {
        g.fillStyle = '#9aa3b2';
        g.fillText(fx.name, x, y - 13);
      }
    }
    g.textAlign = 'left';
    // snap grid + lining-up guides (editor only)
    if (this.editable && this.snap) {
      g.strokeStyle = 'rgba(255,255,255,0.05)';
      g.beginPath();
      for (let i = 1; i < STAGE_GRID; i++) {
        const x = Math.round((i / STAGE_GRID) * W) + 0.5, y = Math.round((i / STAGE_GRID) * H) + 0.5;
        g.moveTo(x, 0); g.lineTo(x, H); g.moveTo(0, y); g.lineTo(W, y);
      }
      g.stroke();
    }
    if (this.guideLines) {
      g.strokeStyle = '#7fae1e'; g.setLineDash([5, 4]); g.lineWidth = 1.5;
      g.beginPath();
      for (const v of this.guideLines.x) { const x = Math.round(v * W) + 0.5; g.moveTo(x, 0); g.lineTo(x, H); }
      for (const v of this.guideLines.y) { const y = Math.round(v * H) + 0.5; g.moveTo(0, y); g.lineTo(W, y); }
      g.stroke(); g.setLineDash([]); g.lineWidth = 1;
    }
    if (!fixtures.length) {
      g.fillStyle = '#666'; g.font = '13px Figtree, system-ui, sans-serif';
      g.fillText('Patch fixtures to see them on the stage', 16, 24);
    }
  }
}

function shade(hex, amt) {
  const n = parseInt((hex || '#000000').slice(1), 16);
  const f = (v) => Math.max(0, Math.min(255, v + amt));
  return `rgb(${f((n >> 16) & 255)},${f((n >> 8) & 255)},${f(n & 255)})`;
}
