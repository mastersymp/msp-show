// 2D virtual stage: draws every patched fixture with the colour and intensity
// it is receiving in the live DMX frame, as a front view with beams falling to the floor.
import { fixtureChannels } from './engine.js';

export const SHAPES = { par: 'Par / wash', spot: 'Spot (narrow)', bar: 'LED bar', mover: 'Moving head', blinder: 'Blinder / flood' };

export const DEFAULT_STAGE = { background: '#0b0d12', floor: 0.86, showLabels: true, haze: 0.5 };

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

export class StageView {
  constructor(canvas, { editable = false, onSelect, onMove } = {}) {
    this.canvas = canvas;
    this.editable = editable;
    this.onSelect = onSelect;
    this.onMove = onMove;
    this.selectedId = null;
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

  down(e) {
    const p = this.pos(e);
    const fx = this.hit(p);
    this.selectedId = fx ? fx.id : null;
    this.onSelect && this.onSelect(this.selectedId);
    if (fx) this.drag = { fx, ox: fx.stage.x - p.x, oy: fx.stage.y - p.y, moved: false, start: { ...fx.stage } };
  }

  move(e) {
    if (!this.drag) return;
    const p = this.pos(e);
    const s = this.drag.fx.stage;
    s.x = Math.max(0.01, Math.min(0.99, p.x + this.drag.ox));
    s.y = Math.max(0.02, Math.min(0.95, p.y + this.drag.oy));
    if (e.shiftKey) { s.x = Math.round(s.x * 40) / 40; s.y = Math.round(s.y * 40) / 40; }
    this.drag.moved = true;
  }

  up() {
    if (this.drag && this.drag.moved) this.onMove && this.onMove(this.drag.fx, this.drag.start);
    this.drag = null;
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
    g.font = '10px -apple-system, system-ui, sans-serif';
    g.textAlign = 'center';
    for (const fx of fixtures) {
      if (!fx.stage) continue;
      const L = fixtureLight(fx, frame);
      const s = fx.stage;
      const x = s.x * W, y = s.y * H;
      const lit = `rgb(${(L.rgb[0] * L.intensity + 25 * (1 - L.intensity)) | 0},${(L.rgb[1] * L.intensity + 25 * (1 - L.intensity)) | 0},${(L.rgb[2] * L.intensity + 28 * (1 - L.intensity)) | 0})`;
      g.fillStyle = '#2b2f38';
      g.strokeStyle = fx.id === this.selectedId ? '#ffffff' : '#555c69';
      g.lineWidth = fx.id === this.selectedId ? 2 : 1;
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
    if (!fixtures.length) {
      g.fillStyle = '#666'; g.font = '13px -apple-system, system-ui, sans-serif';
      g.fillText('Patch fixtures to see them on the stage', 16, 24);
    }
  }
}

function shade(hex, amt) {
  const n = parseInt((hex || '#000000').slice(1), 16);
  const f = (v) => Math.max(0, Math.min(255, v + amt));
  return `rgb(${f((n >> 16) & 255)},${f((n >> 8) & 255)},${f(n & 255)})`;
}
