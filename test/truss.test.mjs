import test from 'node:test';
import assert from 'node:assert/strict';
import { newTruss, goalpost, trussEnds, trussDepthAt, towerHeight } from '../renderer/truss.js';
import { fixturePos } from '../renderer/aim.js';

const stage = { floor: 0.86, size: { w: 12, d: 8, h: 6 } };

test('a straight truss runs across the stage at its depth', () => {
  const t = newTruss('box', stage, { len: 8, z: 0.5 });
  const [a, b] = trussEnds(t, stage);
  assert.equal(Math.round(b[0] - a[0]), 8);
  assert.equal(a[2], 4); assert.equal(b[2], 4);
  assert.equal(trussDepthAt(t, 0, stage), 4);
  assert.equal(trussDepthAt(t, 6, stage), null); // off the end
});

test('a turned truss changes depth along its run', () => {
  const t = newTruss('box', stage, { len: 6, z: 0.5, rot: 30 });
  assert.ok(trussDepthAt(t, 2, stage) > trussDepthAt(t, -2, stage));
});

test('a light hung on a truss takes the truss depth', () => {
  const t = { ...newTruss('box', stage, { z: 0.25 }), id: 't1' };
  const st = { ...stage, trusses: [t] };
  const fx = { id: 'f', stage: { x: 0.5, y: t.y + 0.03, shape: 'par', truss: 't1' } };
  const p = fixturePos(fx, st);
  assert.ok(Math.abs(p[2] - 2) < 1e-9);
  assert.ok(p[1] < 6 && p[1] > 3);
});

test('a light on a circle truss hangs at the front of the ring', () => {
  const t = { ...newTruss('circle', stage, { len: 4, z: 0.5 }), id: 'c' };
  assert.equal(trussDepthAt(t, 0, stage), 6);
  assert.equal(trussDepthAt(t, 3, stage), null);
});

test('goalpost towers reach up to the truss on top as it moves', () => {
  const [l, r, top] = goalpost(stage);
  const st = { ...stage, trusses: [l, r, top] };
  const h0 = towerHeight(l, st);
  top.y += 0.2;
  assert.ok(towerHeight(l, st) < h0);
  assert.equal(towerHeight(l, st), towerHeight(r, st));
});
