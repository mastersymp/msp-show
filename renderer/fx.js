// Chases and effects. Everything is computed from elapsed time, so the result is
// the same whether you play through, seek, or start mid-way (timeline-safe).
import { fixtureChannels, sceneLevels, masterChannels } from './engine.js';

export const EFFECT_TYPES = {
  strobe: { name: 'Strobe', desc: 'Flashes intensity on and off' },
  pulse: { name: 'Pulse', desc: 'Breathes intensity up and down' },
  colorfade: { name: 'Colour fade', desc: 'Crossfades through a list of colours' },
  rainbow: { name: 'Rainbow', desc: 'Cycles hue, offset across fixtures' },
  sweep: { name: 'Sweep', desc: 'A bright spot runs across the fixtures' },
};

export function newChase(id, name) {
  return { id, name, color: '#f39c12', steps: [], bpm: 120, beatsPerStep: 1, fade: 0, mode: 'loop', useTempo: false };
}

export function newEffect(id, name, type = 'rainbow') {
  return {
    id, name, type, color: '#9b59b6', fixtures: [], bpm: 120, beats: 4, useTempo: false,
    colors: ['#ff0000', '#0000ff'], spread: 1, depth: 1, duty: 0.5, dimmerFull: true,
  };
}

export const beatSeconds = (bpm) => 60 / Math.max(1, Number(bpm) || 120);

// Each chase and effect has its own speed knob (a multiplier, 1 = as set), separate from BPM and tap tempo.
export const SPEED_MIN = 0.25, SPEED_MAX = 4;
export const speedOf = (x) => Math.max(SPEED_MIN, Math.min(SPEED_MAX, Number(x && x.speed) || 1));

// Deterministic pseudo-random for "random" chases.
function hash(n) { let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b); x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16; return (x >>> 0) / 4294967296; }

function stepIndex(chase, raw) {
  const n = chase.steps.length;
  if (chase.mode === 'bounce' && n > 1) {
    const period = 2 * n - 2;
    const p = ((raw % period) + period) % period;
    return p < n ? p : period - p;
  }
  if (chase.mode === 'random' && n > 1) {
    // never repeat the same step twice in a row
    const a = Math.floor(hash(raw) * n);
    const prev = Math.floor(hash(raw - 1) * n);
    return a === prev ? (a + 1) % n : a;
  }
  return ((raw % n) + n) % n;
}

// Levels a chase outputs `t` seconds after it starts: [[addr, value], ...].
// Channels used by any step are owned by the chase (missing ones count as 0).
export function chaseLevels(chase, t, scenesById, fixtures, bpm) {
  const steps = (chase.steps || []).filter((id) => scenesById.has(id));
  if (!steps.length) return [];
  const c = { ...chase, steps };
  const stepDur = beatSeconds(chase.useTempo && bpm ? bpm : chase.bpm) * Math.max(0.0625, Number(chase.beatsPerStep) || 1);
  const pos = (Math.max(0, t) * speedOf(chase)) / stepDur;
  const raw = Math.floor(pos);
  const frac = pos - raw;
  const cur = stepIndex(c, raw);
  const prev = raw > 0 ? stepIndex(c, raw - 1) : cur;
  const fade = Math.max(0, Math.min(1, Number(chase.fade) || 0));
  const amount = fade <= 0 ? 1 : Math.min(1, frac / fade);
  const owned = new Map();
  for (const id of steps) for (const [a] of sceneLevels(scenesById.get(id), fixtures)) owned.set(a, 0);
  const curMap = new Map(sceneLevels(scenesById.get(steps[cur]), fixtures));
  const prevMap = new Map(sceneLevels(scenesById.get(steps[prev]), fixtures));
  const out = [];
  for (const a of owned.keys()) {
    const p = prevMap.get(a) ?? 0, q = curMap.get(a) ?? 0;
    out.push([a, p + (q - p) * amount]);
  }
  return out;
}

export function applyChase(look, chase, t, amount, scenesById, fixtures, bpm) {
  const a = Math.max(0, Math.min(1, amount));
  for (const [addr, v] of chaseLevels(chase, t, scenesById, fixtures, bpm)) look[addr] += (v - look[addr]) * a;
  return look;
}

function hexRgb(hex) {
  const n = parseInt(String(hex || '#ffffff').replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function hsv(h, s = 1, v = 1) {
  const i = Math.floor(h * 6), f = h * 6 - i;
  const p = v * (1 - s), q = v * (1 - f * s), u = v * (1 - (1 - f) * s);
  const [r, g, b] = [[v, u, p], [q, v, p], [p, v, u], [p, q, v], [u, p, v], [v, p, q]][((i % 6) + 6) % 6];
  return [r * 255, g * 255, b * 255];
}


// Modify `look` with an effect `t` seconds after it starts. `amount` (0..1) blends it in/out.
export function applyEffect(look, effect, t, amount, fixtures, bpm) {
  const a = Math.max(0, Math.min(1, amount));
  if (a <= 0) return look;
  const list = effect.fixtures && effect.fixtures.length ? fixtures.filter((f) => effect.fixtures.includes(f.id)) : fixtures;
  const n = list.length;
  if (!n) return look;
  const cycle = beatSeconds(effect.useTempo && bpm ? bpm : effect.bpm) * Math.max(0.0625, Number(effect.beats) || 1);
  const phase = ((Math.max(0, t) * speedOf(effect)) / cycle) % 1;
  const depth = Math.max(0, Math.min(1, effect.depth ?? 1));
  const spread = Number(effect.spread ?? 1);
  const set1 = (fx, ci, v) => { if (ci < 0) return; const addr = fx.address - 1 + ci; if (addr >= 0 && addr < 512) look[addr] += (v - look[addr]) * a; };
  const set = (fx, re, v) => fixtureChannels(fx).forEach((n, ci) => { if (re.test(n)) set1(fx, ci, v); });
  const scale = (fx, k) => {
    for (const ci of masterChannels(fx)) {
      const addr = fx.address - 1 + ci;
      if (addr >= 0 && addr < 512) look[addr] += (look[addr] * k - look[addr]) * a;
    }
  };
  const setColour = (fx, rgb) => {
    set(fx, /^red$/i, rgb[0]); set(fx, /^green$/i, rgb[1]); set(fx, /^blue$/i, rgb[2]);
    set(fx, /^(white|warm ?white|cool ?white|amber|uv|lime)$/i, 0);
    if (effect.dimmerFull !== false) set(fx, /^(dimmer|intensity)$/i, 255);
  };
  list.forEach((fx, i) => {
    const off = n > 1 ? (i / n) * spread : 0;
    const ph = (phase + off) % 1;
    switch (effect.type) {
      case 'strobe': {
        const on = (phase % 1) < Math.max(0.05, Math.min(0.95, effect.duty ?? 0.5));
        scale(fx, on ? 1 : 1 - depth);
        break;
      }
      case 'pulse': {
        const k = 0.5 + 0.5 * Math.cos(ph * 2 * Math.PI);
        scale(fx, 1 - depth * (1 - k));
        break;
      }
      case 'sweep': {
        const width = Math.max(0.05, 1 / Math.max(1, n) * 1.5);
        const pos = phase * (1 + width) - width / 2;
        const d = Math.abs(i / Math.max(1, n - 1 || 1) - pos);
        const k = Math.max(0, 1 - d / width);
        scale(fx, 1 - depth * (1 - k));
        break;
      }
      case 'rainbow':
        setColour(fx, hsv(ph));
        break;
      case 'colorfade': {
        const cols = (effect.colors && effect.colors.length ? effect.colors : ['#ff0000', '#0000ff']).map(hexRgb);
        const m = cols.length;
        const x = ph * m;
        const j = Math.floor(x) % m, f = x - Math.floor(x);
        const c0 = cols[j], c1 = cols[(j + 1) % m];
        setColour(fx, [0, 1, 2].map((k) => c0[k] + (c1[k] - c0[k]) * f));
        break;
      }
      default: break;
    }
  });
  return look;
}

// Chase/effect blocks on a song timeline: { time, length, fade, kind: 'chase'|'effect', refId }.
// Fades in over `fade` and out over the last `fade` seconds.
export function applyTimelineLayers(look, events, t, ctx) {
  for (const ev of events) {
    if (ev.kind !== 'chase' && ev.kind !== 'effect') continue;
    const len = Math.max(0, Number(ev.length) || 0);
    if (t < ev.time || t >= ev.time + len) continue;
    const fade = Math.max(0, Number(ev.fade) || 0);
    const local = t - ev.time;
    const amount = fade > 0 ? Math.min(1, local / fade, (len - local) / fade) : 1;
    if (ev.kind === 'chase') {
      const ch = ctx.chasesById.get(ev.refId);
      if (ch) applyChase(look, ch, local, amount, ctx.scenesById, ctx.fixtures, ctx.bpm);
    } else {
      const ef = ctx.effectsById.get(ev.refId);
      if (ef) applyEffect(look, ef, local, amount, ctx.fixtures, ctx.bpm);
    }
  }
  return look;
}

// Tap tempo: average of the last few intervals, reset after a 2 s gap.
export function tapTempo(taps, now) {
  const recent = taps.filter((x) => now - x < 2000);
  recent.push(now);
  const keep = recent.slice(-6);
  if (keep.length < 2) return { taps: keep, bpm: null };
  const intervals = keep.slice(1).map((x, i) => x - keep[i]);
  const avg = intervals.reduce((s, v) => s + v, 0) / intervals.length;
  return { taps: keep, bpm: Math.round((60000 / avg) * 10) / 10 };
}
