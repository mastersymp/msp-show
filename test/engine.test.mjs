import test from 'node:test';
import assert from 'node:assert/strict';
import { timelineLook, finalizeFrame, sceneLevels, patchConflicts, nextFreeAddress, parseTime } from '../renderer/engine.js';

const fixtures = [
  { id: 'a', name: 'Par 1', profile: 'drgb', address: 1 },
  { id: 'b', name: 'Par 2', profile: 'rgb', address: 5 },
];
const scenes = new Map([
  ['red', { id: 'red', values: { a: { 0: 255, 1: 255 }, b: { 0: 200 } } }],
  ['blue', { id: 'blue', values: { a: { 1: 0, 3: 255 } } }],
]);

test('scene levels map to absolute DMX addresses', () => {
  assert.deepEqual(sceneLevels(scenes.get('red'), fixtures), [[0, 255], [1, 255], [4, 200]]);
});

test('timeline look follows the playhead with fades', () => {
  const base = new Float32Array(512);
  const events = [{ time: 10, sceneId: 'red', fade: 2 }, { time: 20, sceneId: 'blue', fade: 0 }];
  assert.equal(timelineLook(base, events, 5, scenes, fixtures)[0], 0);
  assert.equal(timelineLook(base, events, 11, scenes, fixtures)[0], 127.5);
  assert.equal(timelineLook(base, events, 15, scenes, fixtures)[1], 255);
  const at20 = timelineLook(base, events, 20, scenes, fixtures);
  assert.equal(at20[0], 255); // dimmer held (blue does not set it)
  assert.equal(at20[1], 0); assert.equal(at20[3], 255);
  // seeking backwards recomputes cleanly
  assert.equal(timelineLook(base, events, 9.9, scenes, fixtures)[1], 0);
  // blackout
  const bo = timelineLook(base, [...events, { time: 30, sceneId: '__blackout', fade: 0 }], 31, scenes, fixtures);
  assert.equal(bo[0], 0); assert.equal(bo[4], 0);
});

test('grand master scales dimmer (or colour when no dimmer) only', () => {
  const look = new Float32Array(512); look[0] = 200; look[1] = 200; look[4] = 100;
  const out = finalizeFrame(look, fixtures, 0.5, false);
  assert.equal(out[0], 100); assert.equal(out[1], 200); assert.equal(out[4], 50);
  assert.equal(finalizeFrame(look, fixtures, 1, true)[0], 0);
});

test('patch helpers', () => {
  assert.equal(nextFreeAddress(fixtures, 4), 8);
  assert.equal(patchConflicts([...fixtures, { id: 'c', name: 'X', profile: 'dimmer', address: 6 }]).length, 1);
  assert.equal(parseTime('1:02.5'), 62.5);
});
