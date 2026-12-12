// Ready-made chases and effects. Effects work on any rig straight away; chases need
// scenes, so a chase preset makes the scenes it steps through from the patched fixtures
// (reusing them if they already exist).
import { fixtureChannels } from './engine.js';
import { newChase, newEffect } from './fx.js';

export const EFFECT_PRESETS = [
  { key: 'rainbow', name: 'Rainbow wash', type: 'rainbow', beats: 8, spread: 1 },
  { key: 'rainbow-all', name: 'Rainbow, all together', type: 'rainbow', beats: 16, spread: 0 },
  { key: 'breathe', name: 'Breathe (slow pulse)', type: 'pulse', beats: 4, depth: 0.7, spread: 0 },
  { key: 'wave', name: 'Intensity wave', type: 'pulse', beats: 2, depth: 0.9, spread: 1 },
  { key: 'strobe-fast', name: 'Fast strobe', type: 'strobe', beats: 0.25, duty: 0.2, depth: 1 },
  { key: 'strobe-beat', name: 'Strobe on the beat', type: 'strobe', beats: 1, duty: 0.15, depth: 1 },
  { key: 'sweep', name: 'Sweep across', type: 'sweep', beats: 2, depth: 1 },
  { key: 'police', name: 'Red / blue alternate', type: 'colorfade', beats: 1, spread: 0.5, colors: ['#ff0000', '#0000ff'] },
  { key: 'fire', name: 'Fire flicker', type: 'colorfade', beats: 0.5, spread: 0.7, colors: ['#ff2000', '#ff6a00', '#ffa000', '#ff3800'] },
  { key: 'ocean', name: 'Ocean', type: 'colorfade', beats: 16, spread: 0.6, colors: ['#0030ff', '#00a0ff', '#00ffc0', '#0060ff'] },
  { key: 'sunset', name: 'Sunset', type: 'colorfade', beats: 16, spread: 0.4, colors: ['#ff3000', '#ff0060', '#a000ff', '#ff8000'] },
  { key: 'warmcool', name: 'Warm / cool drift', type: 'colorfade', beats: 32, spread: 0.5, colors: ['#ffb060', '#a0c8ff'] },
];

export const CHASE_PRESETS = [
  { key: 'rgb', name: 'Red, green, blue', beatsPerStep: 1, fade: 0, steps: [['Red', '#ff0000'], ['Green', '#00ff00'], ['Blue', '#0000ff']] },
  { key: 'rainbow6', name: 'Rainbow (6 colours)', beatsPerStep: 1, fade: 0.5, steps: [['Red', '#ff0000'], ['Yellow', '#ffff00'], ['Green', '#00ff00'], ['Cyan', '#00ffff'], ['Blue', '#0000ff'], ['Magenta', '#ff00ff']] },
  { key: 'warm', name: 'Warm colours', beatsPerStep: 2, fade: 0.8, steps: [['Red', '#ff0000'], ['Amber', '#ff8000'], ['Magenta', '#ff00ff']] },
  { key: 'oddeven', name: 'Odd / even', beatsPerStep: 1, fade: 0, steps: [['Odd fixtures', null, 'odd'], ['Even fixtures', null, 'even']] },
  { key: 'step', name: 'One at a time, left to right', beatsPerStep: 0.5, fade: 0, steps: 'each' },
  { key: 'bounce', name: 'Knight rider (bounce)', beatsPerStep: 0.5, fade: 0.3, mode: 'bounce', steps: 'each' },
  { key: 'random', name: 'Random fixture', beatsPerStep: 0.5, fade: 0, mode: 'random', steps: 'each' },
];

const rgbOf = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };

// Channel values for one fixture showing a colour (or plain "on" for a fixture with no colour).
export function fixtureValues(fx, hex) {
  const v = {};
  const chs = fixtureChannels(fx);
  const [r, g, b] = hex ? rgbOf(hex) : [255, 255, 255];
  const hasRgb = chs.some((n) => /^red$/i.test(n));
  chs.forEach((n, i) => {
    if (/^(dimmer|intensity|master)$/i.test(n)) v[i] = 255;
    else if (/^red$/i.test(n)) v[i] = r;
    else if (/^green$/i.test(n)) v[i] = g;
    else if (/^blue$/i.test(n)) v[i] = b;
    else if (/^(white|warm ?white|cool ?white|amber|uv|lime)$/i.test(n)) v[i] = hex ? 0 : 255;
    else if (!hasRgb && chs.length === 1) v[i] = 255; // a plain dimmer
  });
  return v;
}

const lit = (fixtures) => fixtures.filter((f) => Object.keys(fixtureValues(f, '#ffffff')).length);
const leftToRight = (fixtures) => [...fixtures].sort((a, b) => (a.stage?.x ?? 0) - (b.stage?.x ?? 0));

// Build a preset chase. Returns { chase, scenes } where scenes are only the new ones to add.
export function buildChasePreset(key, { fixtures, scenes, uid, bpm = 120, colors = [] }) {
  const p = CHASE_PRESETS.find((x) => x.key === key);
  if (!p) return null;
  const rig = leftToRight(lit(fixtures));
  const made = [];
  const sceneFor = (name, values, color) => {
    const full = `Preset · ${name}`;
    const have = scenes.find((s) => s.name === full) || made.find((s) => s.name === full);
    if (have) { have.values = values; return have.id; }
    const sc = { id: uid('sc'), name: full, color: color || colors[made.length % Math.max(1, colors.length)] || '#888888', values };
    made.push(sc);
    return sc.id;
  };
  let steps;
  if (p.steps === 'each') {
    steps = rig.map((f) => sceneFor(`${f.name} only`, { [f.id]: fixtureValues(f, null) }));
  } else {
    steps = p.steps.map(([name, hex, which]) => {
      const values = {};
      rig.forEach((f, i) => { if (!which || (which === 'odd') === (i % 2 === 0)) values[f.id] = fixtureValues(f, hex); });
      return sceneFor(name, values, hex);
    });
  }
  const chase = { ...newChase(uid('ch'), p.name), steps, bpm, beatsPerStep: p.beatsPerStep, fade: p.fade, mode: p.mode || 'loop' };
  return { chase, scenes: made };
}

export function buildEffectPreset(key, { uid, bpm = 120 }) {
  const p = EFFECT_PRESETS.find((x) => x.key === key);
  if (!p) return null;
  const { key: _k, name, ...rest } = p;
  return { ...newEffect(uid('ef'), name, p.type), ...rest, bpm, colors: rest.colors ? [...rest.colors] : ['#ff0000', '#0000ff'] };
}
