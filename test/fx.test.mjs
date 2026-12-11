import test from 'node:test';
import assert from 'node:assert/strict';
import { chaseLevels, applyEffect, applyTimelineLayers, tapTempo, newChase, newEffect } from '../renderer/fx.js';

const fixtures = [
  { id: 'a', name: 'A', profile: 'drgb', address: 1 },
  { id: 'b', name: 'B', profile: 'drgb', address: 5 },
  { id: 'c', name: 'C', profile: 'drgb', address: 9 },
];
const scenes = new Map([
  ['s1', { id: 's1', values: { a: { 0: 255 } } }],
  ['s2', { id: 's2', values: { b: { 0: 255 } } }],
  ['s3', { id: 's3', values: { c: { 0: 255 } } }],
]);
const lv = (arr) => Object.fromEntries(arr);

test('chase steps at bpm and owns all its channels', () => {
  const ch = { ...newChase('c', 'C'), steps: ['s1', 's2', 's3'], bpm: 120 }; // 0.5 s per step
  assert.deepEqual(lv(chaseLevels(ch, 0.1, scenes, fixtures)), { 0: 255, 4: 0, 8: 0 });
  assert.deepEqual(lv(chaseLevels(ch, 0.6, scenes, fixtures)), { 0: 0, 4: 255, 8: 0 });
  assert.deepEqual(lv(chaseLevels(ch, 1.6, scenes, fixtures)), { 0: 255, 4: 0, 8: 0 }); // wraps
});

test('chase crossfade and bounce', () => {
  const ch = { ...newChase('c', 'C'), steps: ['s1', 's2', 's3'], bpm: 120, fade: 1 };
  const mid = lv(chaseLevels(ch, 0.75, scenes, fixtures));
  assert.equal(mid[0], 127.5); assert.equal(mid[4], 127.5);
  const b = { ...ch, fade: 0, mode: 'bounce' };
  const seq = [0, 1, 2, 3, 4, 5].map((k) => { const l = lv(chaseLevels(b, k * 0.5 + 0.1, scenes, fixtures)); return [0, 4, 8].findIndex((a) => l[a] === 255); });
  assert.deepEqual(seq, [0, 1, 2, 1, 0, 1]);
});

test('tap tempo uses the global bpm when asked', () => {
  const ch = { ...newChase('c', 'C'), steps: ['s1', 's2'], bpm: 60, useTempo: true };
  assert.equal(lv(chaseLevels(ch, 0.6, scenes, fixtures, 120))[4], 255);
});

test('strobe and rainbow effects', () => {
  const look = new Float32Array(512); look[0] = 200;
  const st = { ...newEffect('e', 'S', 'strobe'), bpm: 60, beats: 1, duty: 0.5, fixtures: ['a'] };
  assert.equal(applyEffect(Float32Array.from(look), st, 0.25, 1, fixtures)[0], 200);
  assert.equal(applyEffect(Float32Array.from(look), st, 0.75, 1, fixtures)[0], 0);
  const rb = { ...newEffect('r', 'R', 'rainbow'), bpm: 60, beats: 1 };
  const out = applyEffect(new Float32Array(512), rb, 0, 1, fixtures);
  assert.equal(out[1], 255); assert.equal(out[0], 255); // red at hue 0, dimmer full
  assert.notEqual(out[5], 255); // fixture B offset in hue
});

test('timeline layers only run inside their block', () => {
  const ch = { ...newChase('c', 'C'), steps: ['s1', 's2'], bpm: 120 };
  const ctx = { chasesById: new Map([['c', ch]]), effectsById: new Map(), scenesById: scenes, fixtures };
  const ev = [{ kind: 'chase', refId: 'c', time: 10, length: 4, fade: 0 }];
  assert.equal(applyTimelineLayers(new Float32Array(512), ev, 9, ctx)[0], 0);
  assert.equal(applyTimelineLayers(new Float32Array(512), ev, 10.1, ctx)[0], 255);
  assert.equal(applyTimelineLayers(new Float32Array(512), ev, 14.1, ctx)[0], 0);
});

test('tap tempo', () => {
  let s = { taps: [] };
  for (const t of [0, 500, 1000, 1500]) s = tapTempo(s.taps, t);
  assert.equal(s.bpm, 120);
  assert.equal(tapTempo(s.taps, 6000).bpm, null); // reset after a gap
});
