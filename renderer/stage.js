// 2D virtual stage: draws every patched fixture with the colour and intensity
// it is receiving in the live DMX frame, as a front view with beams falling to the floor.
import { fixtureChannels, channelRanges } from './engine.js';
import { readPanTilt, isMover, fixturePos, beamDir, beamHit, beamHalfAngle, stageSize, panTiltDegrees, mountOf } from './aim.js';
import { trussEnds, towerHeight } from './truss.js';

export const SHAPES = { par: 'Par / wash', spot: 'Spot (narrow)', bar: 'LED bar', mover: 'Moving head', blinder: 'Blinder / flood' };

// realistic: light the set (backdrop + floor reflect what the fixtures throw at them).
// wall / floorTone: what colour the set is under white light. backdrop: optional image (data URL).
export const DEFAULT_STAGE = { background: '#0e0e0b', floor: 0.86, showLabels: true, haze: 0.5, realistic: true, wall: '#8c877c', floorTone: '#6a655c', ambient: 0.05, backdrop: '' };

const backdropCache = new Map(); // data URL -> HTMLImageElement
function backdropImage(src) {
  if (!src) return null;
  let img = backdropCache.get(src);
  if (!img) { img = new Image(); img.src = src; backdropCache.set(src, img); if (backdropCache.size > 4) backdropCache.delete(backdropCache.keys().next().value); }
  return img.complete && img.naturalWidth ? img : null;
}
const mkCanvas = () => document.createElement('canvas');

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
  const si = chs.findIndex((n) => /^(strobe|shutter)$/i.test(n));
  const sr = si >= 0 ? channelRanges(fx, si) : null;
  const strobeFrom = sr ? (sr.find(([, , l]) => /strobe|flash/i.test(l) && !/no /i.test(l)) || [11])[0] : 11;
  if (strobe && strobe >= strobeFrom) {
    const hz = 1 + (strobe / 255) * 19;
    if (Math.floor(performance.now() / (500 / hz)) % 2) intensity = 0;
  }
  const { pan, tilt } = readPanTilt(fx, frame);
  return {
    rgb: [Math.min(255, r * norm), Math.min(255, g * norm), Math.min(255, b * norm)],
    intensity,
    pan,
    tilt,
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
  if (fx.profile === 'mover' || isMover(fx)) return 'mover';
  if (fx.profile === 'dimmer') return 'blinder';
  return 'par';
}

export const STAGE_GRID = 40;   // grid cells across / down when snapping
const GUIDE_PX = 6;

export class StageView {
  constructor(canvas, { editable = false, onSelect, onMove, onAim, onTruss, onTrussMove } = {}) {
    this.onTruss = onTruss;         // (trussId | null) when a truss is clicked
    this.onTrussMove = onTrussMove; // ({ truss, start, fixtures: [{ fx, start }] }) after dragging one
    this.trussSel = null;
    this.canvas = canvas;
    this.editable = editable;
    this.onSelect = onSelect;
    this.onMove = onMove;
    this.onAim = onAim;         // (fx, targetPointInMetres, 'start' | 'move' | 'end') — drag a mover to aim it
    this.aimDrag = null;
    this.markers = [];          // where each mover is pointing, in canvas px (for hit testing)
    this.readout = null;        // fixture id whose pan / tilt is shown in degrees
    this.selectedId = null;
    this.selected = new Set();
    this.snap = false;
    this.guides = true;
    this.guideLines = null; // { x: [...], y: [...] } in 0..1 while dragging
    this.drag = null;
    if (editable || onAim) {
      canvas.addEventListener('mousedown', (e) => this.down(e));
      window.addEventListener('mousemove', (e) => this.move(e));
      window.addEventListener('mouseup', () => this.up());
      canvas.addEventListener('mousemove', (e) => this.hover(e));
    }
  }

  // Mover (body or beam spot) under the pointer, for aiming.
  hitMover(p) {
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    let best = null, bd = 1e9;
    for (const m of this.markers) {
      for (const [x, y, r] of [[m.ex, m.ey, 16], [m.x, m.y, 14]]) {
        const d = Math.hypot(x - p.x * W, y - p.y * H);
        if (d < r && d < bd) { best = m.fx; bd = d; }
      }
    }
    return best;
  }

  // A truss in canvas px: { a, b } ends for straight pieces and towers, { cx, cy, rx, ry } for a circle.
  trussScreen(t) {
    const st = this.stage || DEFAULT_STAGE, S = stageSize(st);
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight, fl = (st.floor ?? 0.86) * H;
    const depthPx = (dz) => (dz / S.d) * (H - fl);
    if (t.type === 'tower') {
      const x = t.x * W, base = fl + t.z * (H - fl);
      return { a: [x, base], b: [x, base - (towerHeight(t, st) / S.h) * fl] };
    }
    const cx = t.x * W, cy = t.y * H;
    if (t.type === 'circle') { const rx = ((t.len || 4) / 2 / S.w) * W; return { cx, cy, rx, ry: Math.max(3, depthPx((t.len || 4) / 2)) }; }
    const [a, b] = trussEnds(t, st);
    const c = [(a[0] + b[0]) / 2, a[1], (a[2] + b[2]) / 2];
    const p = (q) => [cx + ((q[0] - c[0]) / S.w) * W, cy + depthPx(q[2] - c[2])];
    return { a: p(a), b: p(b) };
  }

  hitTruss(p) {
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    const x = p.x * W, y = p.y * H;
    let best = null, bd = 9;
    for (const t of (this.stage && this.stage.trusses) || []) {
      const g = this.trussScreen(t);
      let d;
      if (g.rx) { const e = Math.hypot((x - g.cx) / g.rx, (y - g.cy) / g.ry); d = Math.abs(e - 1) * Math.min(g.rx, g.ry * 3); }
      else d = segDist(x, y, g.a, g.b);
      if (d < bd) { bd = d; best = t; }
    }
    return best;
  }

  // Canvas point -> stage point in metres: the floor below the floor line, the back wall above it.
  toWorld(p) {
    const st = this.stage || DEFAULT_STAGE, S = stageSize(st);
    const fl = st.floor ?? 0.86;
    const X = (p.x - 0.5) * S.w;
    if (p.y > fl) return [X, 0, Math.max(0, (p.y - fl) / (1 - fl)) * S.d];
    return [X, Math.max(0, (1 - p.y / fl)) * S.h, 0];
  }

  hover(e) {
    if (this.drag || this.aimDrag || !this.onAim) return;
    this.canvas.style.cursor = this.hitMover(this.pos(e)) ? 'crosshair' : '';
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
    if (this.onAim && e.button === 0) {
      const m = this.hitMover(p);
      if (m) {
        e.preventDefault();
        this.aimDrag = { fx: m };
        this.readout = m.id;
        this.onAim(m, this.toWorld(p), 'start');
        return;
      }
    }
    if (!this.editable) return;
    const fx = this.hit(p);
    if (!fx) {
      const t = this.hitTruss(p);
      this.select([]);
      this.trussSel = t ? t.id : null;
      this.onTruss && this.onTruss(this.trussSel);
      if (t) {
        const hung = (this.fixtures || []).filter((f) => f.stage && f.stage.truss === t.id);
        const towers = (this.stage.trusses || []).filter((x) => x.under === t.id).map((x) => ({ t: x, start: { ...x } }));
        this.trussDrag = { t, px: p.x, py: p.y, start: { ...t }, towers, fixtures: hung.map((f) => ({ fx: f, start: { ...f.stage } })), moved: false };
      }
      return;
    }
    if (this.trussSel) { this.trussSel = null; this.onTruss && this.onTruss(null); }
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
    if (this.aimDrag) {
      const p = this.pos(e);
      this.onAim(this.aimDrag.fx, this.toWorld({ x: Math.max(0, Math.min(1, p.x)), y: Math.max(0, Math.min(1, p.y)) }), 'move');
      return;
    }
    if (this.trussDrag) {
      const p = this.pos(e), d = this.trussDrag;
      let dx = p.x - d.px, dy = d.t.type === 'tower' ? 0 : p.y - d.py;
      if (this.snap !== e.shiftKey) { dx = Math.round((d.start.x + dx) * STAGE_GRID) / STAGE_GRID - d.start.x; dy = Math.round((d.start.y + dy) * STAGE_GRID) / STAGE_GRID - d.start.y; }
      d.t.x = Math.max(0, Math.min(1, d.start.x + dx));
      d.t.y = Math.max(0.01, Math.min(0.98, d.start.y + dy));
      for (const tw of d.towers) tw.t.x = Math.max(0, Math.min(1, tw.start.x + dx));
      for (const { fx, start } of d.fixtures) { fx.stage.x = Math.max(0.01, Math.min(0.99, start.x + dx)); fx.stage.y = Math.max(0.02, Math.min(0.98, start.y + dy)); }
      d.moved = true;
      return;
    }
    if (!this.drag) return;
    const p = this.pos(e);
    const W = this.canvas.clientWidth || 1, H = this.canvas.clientHeight || 1;
    const d = this.drag;
    const lead = d.starts.find((s) => s.fx === d.fx).start;
    let nx = Math.max(0.01, Math.min(0.99, lead.x + p.x - d.px));
    let ny = Math.max(0.02, Math.min(0.98, lead.y + p.y - d.py));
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
      fx.stage.y = Math.max(0.02, Math.min(0.98, start.y + dy));
      // dropped below the floor line: it stands on the floor, and how far down sets how far downstage
      const fl = (this.stage && this.stage.floor) ?? 0.86;
      if (fx.stage.y > fl) { fx.stage.z = Math.min(1, (fx.stage.y - fl) / (1 - fl)); if (fx.stage.mount === 'hang') delete fx.stage.mount; }
    }
    this.snapToTrusses(d.starts.map((x) => x.fx));
    this.guideLines = lines.x.length || lines.y.length ? lines : null;
    d.moved = true;
  }

  // A light dragged onto a truss hangs on it (and moves with it); dragged away, it comes off.
  snapToTrusses(list) {
    const trusses = (this.stage && this.stage.trusses) || [];
    if (!trusses.length) return;
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    for (const fx of list) {
      const s = fx.stage, x = s.x * W, y = s.y * H;
      let hit = null, best = 12;
      for (const t of trusses) {
        const g = this.trussScreen(t);
        if (g.rx) { if (Math.abs(x - g.cx) <= g.rx) { const ty = g.cy + g.ry * Math.sqrt(Math.max(0, 1 - ((x - g.cx) / g.rx) ** 2)); if (Math.abs(y - ty) < best) { best = Math.abs(y - ty); hit = { t, y: ty }; } } continue; }
        if (t.type === 'tower') { if (Math.abs(x - g.a[0]) < 10 && y <= g.a[1] && y >= g.b[1]) hit = hit || { t, y, x: g.a[0] }; continue; }
        const [a, b] = g.a[0] <= g.b[0] ? [g.a, g.b] : [g.b, g.a];
        if (x < a[0] - 6 || x > b[0] + 6) continue;
        const ty = Math.abs(b[0] - a[0]) < 1 ? a[1] : a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
        if (Math.abs(y - (ty + 8)) < best) { best = Math.abs(y - (ty + 8)); hit = { t, y: ty + 8 }; }
      }
      if (hit) { s.truss = hit.t.id; s.y = hit.y / H; if (hit.x != null) s.x = hit.x / W; delete s.mount; }
      else if (s.truss) delete s.truss;
    }
  }

  up() {
    if (this.trussDrag) {
      const d = this.trussDrag; this.trussDrag = null;
      if (d.moved && this.onTrussMove) this.onTrussMove({ truss: d.t, start: d.start, fixtures: d.fixtures, towers: d.towers });
      return;
    }
    if (this.aimDrag) { const fx = this.aimDrag.fx; this.aimDrag = null; this.onAim(fx, null, 'end'); return; }
    if (this.drag && this.drag.moved) this.onMove && this.onMove(this.drag.starts);
    this.drag = null;
    this.guideLines = null;
  }

  draw(fixtures, frame, stage = DEFAULT_STAGE) {
    this.fixtures = fixtures;
    this.stage = stage;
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
    const realistic = stage.realistic !== false;
    const lights = [];
    this.markers = [];
    for (const fx of fixtures) {
      if (!fx.stage) continue;
      const L = fixtureLight(fx, frame);
      const mover = L.pan !== null || L.tilt !== null;
      if (L.intensity <= 0.01 && !mover) continue;
      const geo = { fx, L, ...beamGeometry(fx, L, W, H, floorY, stage) };
      if (mover) this.markers.push(geo);
      if (L.intensity > 0.01) lights.push(geo);
    }
    if (realistic) this.lightSet(g, lights, stage, W, H, floorY, unit);
    this.drawTrusses(g, stage);

    // beams (additive)
    g.globalCompositeOperation = 'lighter';
    for (const { L, x, y, ex, ey, half, nx, ny, surface } of lights) {
      const col = (a) => `rgba(${L.rgb[0] | 0},${L.rgb[1] | 0},${L.rgb[2] | 0},${a})`;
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
      if (surface !== 'air') {
        const rx = Math.max(10, half * 1.1), ry = surface === 'wall' ? rx * 0.9 : Math.max(4, rx * 0.22);
        g.save(); g.translate(ex, ey); g.scale(1, ry / rx);
        const pool = g.createRadialGradient(0, 0, 0, 0, 0, rx);
        pool.addColorStop(0, col((realistic ? 0.3 : 0.75) * L.intensity));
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
      const isSel = fx.id === this.selectedId || this.selected.has(fx.id);
      const edge = fx.id === this.selectedId ? '#ffffff' : isSel ? '#d4a800' : '#6a717e';
      const top = drawFixtureIcon(g, s.shape || 'par', x, y, lit, edge, isSel ? 2 : 1, mountOf(s, stage) === 'floor');
      g.lineWidth = 1;
      if (stage.showLabels !== false) {
        g.fillStyle = '#9aa3b2';
        g.fillText(fx.name, x, top - 4);
      }
    }
    this.drawAimMarkers(g);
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

// Where a fixture's beam goes, in canvas pixels. The 2D view is a front view: the back
// wall above the floor line, and the floor (upstage at the line, downstage at the bottom) below it.
function beamGeometry(fx, L, W, H, floorY, stage) {
  const s = fx.stage, S = stageSize(stage);
  const x = s.x * W, y = s.y * H;
  const pos = fixturePos(fx, stage);
  const mover = L.pan !== null || L.tilt !== null;
  const dir = beamDir(fx, stage, mover ? { pan: L.pan, tilt: L.tilt } : null);
  const hit = beamHit(pos, dir, stage);
  const E = hit.point;
  let ex = (E[0] / S.w + 0.5) * W, ey;
  if (hit.surface === 'floor' || hit.surface === 'audience') ey = floorY + Math.min(1.08, E[2] / S.d) * (H - floorY);
  else if (hit.surface === 'wall') ey = floorY * (1 - E[1] / S.h);
  else { ex = x + ((E[0] - pos[0]) / S.w) * W; ey = y - ((E[1] - pos[1]) / S.h) * floorY + ((E[2] - pos[2]) / S.d) * (H - floorY); }
  let dx = ex - x, dy = ey - y;
  let len = Math.hypot(dx, dy);
  if (len < 20) { // pointing (almost) straight at or away from the audience
    const ux = len > 0.5 ? dx / len : 0, uy = len > 0.5 ? dy / len : 1;
    len = 20; dx = ux * len; dy = uy * len;
    if (hit.surface === 'air') { ex = x + dx; ey = y + dy; }
  }
  const ux = dx / len, uy = dy / len;
  const spread = beamHalfAngle(fx);
  return { x, y, ex, ey, len, spread, half: len * Math.tan(spread), nx: uy, ny: -ux, shape: s.shape || 'par', surface: hit.surface, dir, hit };
}

// Moving heads: a target ring where each one is pointing (even when it's dark) and a
// short line showing which way the head faces. Drag either to aim it (in the previews).
StageView.prototype.drawAimMarkers = function drawAimMarkers(g) {
  g.save();
  for (const m of this.markers) {
    const { fx, L, x, y, ex, ey, surface } = m;
    const on = L.intensity > 0.01;
    const col = on ? `rgb(${L.rgb[0] | 0},${L.rgb[1] | 0},${L.rgb[2] | 0})` : 'rgba(210,215,225,0.75)';
    const active = this.readout === fx.id || fx.id === this.selectedId || this.selected.has(fx.id);
    if (!on) { // where it would land if it were on
      g.strokeStyle = 'rgba(210,215,225,0.28)'; g.setLineDash([3, 4]); g.lineWidth = 1;
      g.beginPath(); g.moveTo(x, y); g.lineTo(ex, ey); g.stroke(); g.setLineDash([]);
    }
    // head direction
    const ux = (ex - x) / (Math.hypot(ex - x, ey - y) || 1), uy = (ey - y) / (Math.hypot(ex - x, ey - y) || 1);
    g.strokeStyle = '#ffffff'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + ux * 15, y + uy * 15); g.stroke();
    // target ring + crosshair
    if (surface !== 'air') {
      const r = active ? 9 : 7;
      const sy = surface === 'wall' ? 1 : 0.45;
      g.strokeStyle = active ? '#d4a800' : col; g.lineWidth = active ? 2 : 1.5;
      g.beginPath(); g.ellipse(ex, ey, r, r * sy, 0, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.moveTo(ex - r - 4, ey); g.lineTo(ex + r + 4, ey); g.moveTo(ex, ey - r * sy - 4); g.lineTo(ex, ey + r * sy + 4); g.stroke();
    } else {
      g.fillStyle = active ? '#d4a800' : col;
      g.beginPath(); g.arc(ex, ey, 3, 0, Math.PI * 2); g.fill();
    }
    if (active || this.aimDrag) {
      const d = panTiltDegrees(fx, L);
      const txt = `${fx.name}: pan ${d.pan ?? '–'}°, tilt ${d.tilt ?? '–'}°`;
      g.font = '11px Figtree, system-ui, sans-serif'; g.textAlign = 'center';
      const tw = g.measureText(txt).width + 10;
      const W = this.canvas.clientWidth;
      const tx = Math.max(tw / 2 + 2, Math.min(W - tw / 2 - 2, ex)), ty = Math.max(14, ey - 16);
      g.fillStyle = 'rgba(0,0,0,0.7)'; g.fillRect(tx - tw / 2, ty - 11, tw, 15);
      g.fillStyle = '#f2f2ee'; g.fillText(txt, tx, ty);
    }
  }
  g.restore();
};

StageView.prototype.lightSet = function lightSet(g, lights, stage, W, H, floorY, unit) {
  // 1. Light map (quarter resolution: upscaling softens it like real spill).
  const q = 0.25;
  const lw = Math.max(8, Math.round(W * q)), lh = Math.max(8, Math.round(H * q));
  const lm = this._lm || (this._lm = mkCanvas());
  if (lm.width !== lw || lm.height !== lh) { lm.width = lw; lm.height = lh; }
  const m = lm.getContext('2d');
  m.setTransform(1, 0, 0, 1, 0, 0);
  m.globalCompositeOperation = 'source-over';
  const amb = Math.round(Math.max(0, Math.min(1, stage.ambient ?? 0.05)) * 255);
  m.fillStyle = `rgb(${amb},${amb},${amb})`; m.fillRect(0, 0, lw, lh);
  m.setTransform(q, 0, 0, q, 0, 0);
  m.globalCompositeOperation = 'lighter';
  m.filter = `blur(${Math.max(1, Math.round(unit * q * 0.012))}px)`; // spill has soft edges
  for (const { L, x, y, ex, ey, half, nx, ny, len, shape, surface } of lights) {
    const I = L.intensity;
    const col = (a) => `rgba(${L.rgb[0] | 0},${L.rgb[1] | 0},${L.rgb[2] | 0},${Math.max(0, Math.min(1, a))})`;
    const wide = shape === 'blinder' || shape === 'bar' || shape === 'par';
    // the beam's spill on the backdrop behind it
    const cone = m.createLinearGradient(x, y, ex, ey);
    cone.addColorStop(0, col(0.55 * I)); cone.addColorStop(1, col(0.25 * I));
    m.fillStyle = cone;
    m.beginPath();
    m.moveTo(x - nx * 6, y - ny * 6); m.lineTo(x + nx * 6, y + ny * 6);
    m.lineTo(ex + nx * half * 1.25, ey + ny * half * 1.25); m.lineTo(ex - nx * half * 1.25, ey - ny * half * 1.25);
    m.closePath(); m.fill();
    // soft wash around the beam (wider for washes and blinders)
    const mx = (x + ex) / 2, my = (y + ey) / 2;
    const wr = Math.max(half * 1.6, len * (wide ? 0.55 : 0.3));
    const wash = m.createRadialGradient(mx, my, 0, mx, my, wr);
    wash.addColorStop(0, col((wide ? 0.45 : 0.25) * I)); wash.addColorStop(1, col(0));
    m.fillStyle = wash; m.beginPath(); m.arc(mx, my, wr, 0, Math.PI * 2); m.fill();
    // glow on the set around the lens
    const gr = unit * (wide ? 0.16 : 0.1);
    const lg = m.createRadialGradient(x, y, 0, x, y, gr);
    lg.addColorStop(0, col(0.5 * I)); lg.addColorStop(1, col(0));
    m.fillStyle = lg; m.beginPath(); m.arc(x, y, gr, 0, Math.PI * 2); m.fill();
    if (surface === 'wall') {
      const rx = Math.max(14, half * 1.35);
      const spot = m.createRadialGradient(ex, ey, 0, ex, ey, rx);
      spot.addColorStop(0, col(1.1 * I)); spot.addColorStop(1, col(0));
      m.fillStyle = spot; m.beginPath(); m.arc(ex, ey, rx, 0, Math.PI * 2); m.fill();
    }
    if (surface === 'floor' || surface === 'audience') {
      // pool on the floor, and the bounce it throws up the backdrop
      const rx = Math.max(14, half * 1.35);
      m.save(); m.translate(ex, ey + 2); m.scale(1, Math.max(0.18, 0.3));
      const pool = m.createRadialGradient(0, 0, 0, 0, 0, rx);
      pool.addColorStop(0, col(1.2 * I)); pool.addColorStop(0.6, col(0.6 * I)); pool.addColorStop(1, col(0));
      m.fillStyle = pool; m.beginPath(); m.arc(0, 0, rx, 0, Math.PI * 2); m.fill(); m.restore();
      const br = rx * 1.7;
      const bounce = m.createRadialGradient(ex, floorY, 0, ex, floorY, br);
      bounce.addColorStop(0, col(0.4 * I)); bounce.addColorStop(1, col(0));
      m.fillStyle = bounce; m.beginPath(); m.arc(ex, floorY, br, 0, Math.PI * 2); m.fill();
    }
  }
  m.filter = 'none';
  // 2. The set as it looks under white light (cached until size / colours / image change).
  const img = backdropImage(stage.backdrop);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const key = `${W}x${H}@${dpr}|${floorY}|${stage.wall}|${stage.floorTone}|${img ? stage.backdrop.length : 0}`;
  const al = this._al || (this._al = mkCanvas());
  if (this._alKey !== key) {
    al.width = Math.round(W * dpr); al.height = Math.round(H * dpr);
    const a = al.getContext('2d');
    a.setTransform(dpr, 0, 0, dpr, 0, 0);
    const wallTone = stage.wall || '#8c877c', floorTone = stage.floorTone || '#6a655c';
    if (img) {
      // cover-fit the image over the backdrop area
      const sc = Math.max(W / img.naturalWidth, floorY / img.naturalHeight);
      const iw = img.naturalWidth * sc, ih = img.naturalHeight * sc;
      a.drawImage(img, (W - iw) / 2, (floorY - ih) / 2, iw, ih);
    } else {
      const wg = a.createLinearGradient(0, 0, 0, floorY);
      wg.addColorStop(0, shade(wallTone, -30)); wg.addColorStop(1, wallTone);
      a.fillStyle = wg; a.fillRect(0, 0, W, floorY);
    }
    const fg = a.createLinearGradient(0, floorY, 0, H);
    fg.addColorStop(0, floorTone); fg.addColorStop(1, shade(floorTone, -25));
    a.fillStyle = fg; a.fillRect(0, floorY, W, H - floorY);
    this._alKey = key;
  }
  // 3. lit set = set colour x light, added over the dark unlit stage
  const lit = this._lit || (this._lit = mkCanvas());
  if (lit.width !== al.width || lit.height !== al.height) { lit.width = al.width; lit.height = al.height; }
  const l = lit.getContext('2d');
  l.globalCompositeOperation = 'source-over';
  l.drawImage(al, 0, 0);
  l.globalCompositeOperation = 'multiply';
  l.imageSmoothingEnabled = true; l.imageSmoothingQuality = 'high';
  l.drawImage(lm, 0, 0, lit.width, lit.height);
  g.save();
  g.globalCompositeOperation = 'lighter';
  g.drawImage(lit, 0, 0, W, H);
  g.restore();
};

function shade(hex, amt) {
  const n = parseInt((hex || '#000000').slice(1), 16);
  const f = (v) => Math.max(0, Math.min(255, v + amt));
  return `rgb(${f((n >> 16) & 255)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

function segDist(x, y, a, b) {
  const vx = b[0] - a[0], vy = b[1] - a[1];
  const l2 = vx * vx + vy * vy || 1;
  const t = Math.max(0, Math.min(1, ((x - a[0]) * vx + (y - a[1]) * vy) / l2));
  return Math.hypot(x - (a[0] + t * vx), y - (a[1] + t * vy));
}

// A lattice between two points: two chords and zig-zag bracing (pipes are a single line).
function lattice(g, a, b, th, type, col) {
  const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len, nx = -uy * th / 2, ny = ux * th / 2;
  g.strokeStyle = col;
  if (type === 'pipe') { g.lineWidth = 2.5; g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); return; }
  g.lineWidth = 1.4;
  g.beginPath();
  g.moveTo(a[0] + nx, a[1] + ny); g.lineTo(b[0] + nx, b[1] + ny);
  g.moveTo(a[0] - nx, a[1] - ny); g.lineTo(b[0] - nx, b[1] - ny);
  if (type === 'tri') { g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); }
  g.stroke();
  g.lineWidth = 0.8;
  g.beginPath();
  const step = Math.max(5, th);
  for (let d = 0, k = 0; d < len; d += step, k++) {
    const s0 = k % 2 ? 1 : -1;
    const p0 = [a[0] + ux * d + nx * s0, a[1] + uy * d + ny * s0];
    const d1 = Math.min(len, d + step);
    const p1 = [a[0] + ux * d1 - nx * s0, a[1] + uy * d1 - ny * s0];
    g.moveTo(p0[0], p0[1]); g.lineTo(p1[0], p1[1]);
  }
  g.stroke();
}

StageView.prototype.drawTrusses = function drawTrusses(g, stage) {
  const list = stage.trusses || [];
  if (!list.length) return;
  g.save();
  g.globalCompositeOperation = 'source-over';
  for (const t of list) {
    const sel = this.editable && this.trussSel === t.id;
    const col = sel ? '#d4a800' : '#8f949c';
    const geo = this.trussScreen(t);
    const th = t.type === 'pipe' ? 2 : 7;
    if (geo.rx) {
      g.strokeStyle = col; g.lineWidth = 1.4;
      for (const k of [-th / 2, th / 2]) { g.beginPath(); g.ellipse(geo.cx, geo.cy + k, geo.rx, geo.ry, 0, 0, Math.PI * 2); g.stroke(); }
      g.lineWidth = 0.8; g.beginPath();
      for (let i = 0; i < 48; i++) {
        const a0 = (i / 48) * Math.PI * 2, a1 = ((i + 1) / 48) * Math.PI * 2, s0 = i % 2 ? 1 : -1;
        g.moveTo(geo.cx + Math.cos(a0) * geo.rx, geo.cy + Math.sin(a0) * geo.ry + (s0 * th) / 2);
        g.lineTo(geo.cx + Math.cos(a1) * geo.rx, geo.cy + Math.sin(a1) * geo.ry - (s0 * th) / 2);
      }
      g.stroke();
    } else {
      lattice(g, geo.a, geo.b, th, t.type === 'tower' ? 'box' : t.type, col);
      if (t.type === 'tower') { g.fillStyle = col; g.fillRect(geo.a[0] - 8, geo.a[1] - 2, 16, 3); }
    }
  }
  g.restore();
};

// Fixture icons in the 2D view, one look per type. Returns the top of the icon (for the label).
function drawFixtureIcon(g, shape, x, y, lit, edge, lw, floor) {
  const body = '#2b2f38';
  g.lineWidth = lw; g.strokeStyle = edge; g.fillStyle = body;
  const up = floor ? -1 : 1; // which way the lens faces (down when hung)
  const rr = (x0, y0, w, h, r) => { g.beginPath(); g.roundRect ? g.roundRect(x0, y0, w, h, r) : g.rect(x0, y0, w, h); };
  if (shape === 'bar') {
    rr(x - 24, y - 5, 48, 10, 2); g.fill(); g.stroke();
    g.fillStyle = lit;
    for (let i = 0; i < 6; i++) g.fillRect(x - 21 + i * 7.2, y - 2.5, 5.2, 5);
    return y - 6;
  }
  if (shape === 'blinder') {
    rr(x - 11, y - 11, 22, 22, 3); g.fill(); g.stroke();
    g.fillStyle = lit;
    for (const [dx, dy] of [[-5, -5], [5, -5], [-5, 5], [5, 5]]) { g.beginPath(); g.arc(x + dx, y + dy, 3.6, 0, Math.PI * 2); g.fill(); }
    return y - 12;
  }
  if (shape === 'mover') {
    // base, yoke and head
    const by = y - up * 11;
    rr(x - 10, by - 3, 20, 6, 2); g.fill(); g.stroke();
    g.beginPath(); g.moveTo(x - 8, by + up * 3); g.lineTo(x - 8, y + up * 2); g.moveTo(x + 8, by + up * 3); g.lineTo(x + 8, y + up * 2); g.stroke();
    g.fillStyle = body; g.beginPath(); g.arc(x, y + up * 2, 6.5, 0, Math.PI * 2); g.fill(); g.stroke();
    g.fillStyle = lit; g.beginPath(); g.arc(x, y + up * 2, 3.6, 0, Math.PI * 2); g.fill();
    return Math.min(by - 3, y - 5);
  }
  // par (a can) and spot (a longer, narrower can), lens facing the way it points
  const w = shape === 'spot' ? 9 : 14, h = shape === 'spot' ? 18 : 12;
  g.beginPath();
  g.moveTo(x - w / 2 + 1.5, y - up * h / 2); g.lineTo(x + w / 2 - 1.5, y - up * h / 2);
  g.lineTo(x + w / 2, y + up * h / 2); g.lineTo(x - w / 2, y + up * h / 2); g.closePath();
  g.fill(); g.stroke();
  g.strokeStyle = edge; g.beginPath(); g.moveTo(x, y - up * h / 2); g.lineTo(x, y - up * (h / 2 + 4)); g.stroke(); // clamp / stand
  g.fillStyle = lit; g.beginPath(); g.ellipse(x, y + up * h / 2, w / 2 - 1, 2.6, 0, 0, Math.PI * 2); g.fill();
  return y - h / 2 - 4;
}
