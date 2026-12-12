import test from 'node:test';
import assert from 'node:assert/strict';
import { aimAt, beamDir, beamHit, fixturePos, panTiltValues, readPanTilt, panTiltChannels, stageSize, isMover } from '../renderer/aim.js';

const stage = { floor: 0.86, size: { w: 12, d: 8, h: 6 } };
const mover = (extra = {}) => ({ id: 'm', profile: 'library', address: 10, channels: ['Pan', 'Pan fine', 'Tilt', 'Tilt fine', 'Dimmer'], stage: { x: 0.5, y: 0.12, shape: 'mover', ...extra } });
const near = (a, b, eps = 0.05) => a.every((v, i) => Math.abs(v - b[i]) < eps);

test('a hung mover at centre pan / tilt points straight down', () => {
  const d = beamDir(mover(), stage, { pan: 0.5, tilt: 0.5 });
  assert.ok(near(d, [0, -1, 0], 1e-9));
  const hit = beamHit(fixturePos(mover(), stage), d, stage);
  assert.equal(hit.surface, 'floor');
});

test('aimAt points a mover at a spot on the floor (round trip)', () => {
  for (const target of [[-3, 0, 6], [4, 0, 1], [0, 0, 7.5], [2, 3, 0]]) {
    for (const extra of [{}, { invPan: true }, { invTilt: true, rot: 90 }, { mount: 'floor', y: 0.84 }]) {
      const fx = mover(extra);
      const pt = aimAt(fx, target, stage);
      assert.ok(pt.reachable, `reachable ${target} ${JSON.stringify(extra)}`);
      const hit = beamHit(fixturePos(fx, stage), beamDir(fx, stage, pt), stage);
      assert.ok(near(hit.point, target, 0.02), `${JSON.stringify(hit.point)} vs ${target} ${JSON.stringify(extra)}`);
    }
  }
});

test('aimAt keeps the solution closest to where the head is now', () => {
  const fx = mover();
  const a = aimAt(fx, [-2, 0, 5], stage, { pan: 0.5, tilt: 0.5 });
  const b = aimAt(fx, [-2.1, 0, 5], stage, a);
  assert.ok(Math.abs(a.pan - b.pan) < 0.02 && Math.abs(a.tilt - b.tilt) < 0.02);
});

test('16-bit pan / tilt values split into coarse + fine and read back', () => {
  const fx = mover();
  const v = panTiltValues(fx, 0.3, 0.8);
  assert.deepEqual(Object.keys(v).map(Number).sort(), [0, 1, 2, 3]);
  const frame = new Uint8Array(512);
  for (const [i, x] of Object.entries(v)) frame[fx.address - 1 + Number(i)] = x;
  const pt = readPanTilt(fx, frame);
  assert.ok(Math.abs(pt.pan - 0.3) < 1e-4 && Math.abs(pt.tilt - 0.8) < 1e-4);
  const basic = { profile: 'mover', address: 1 };
  assert.deepEqual(panTiltValues(basic, 0.5, 1), { 0: 128, 1: 255 });
  assert.ok(isMover(basic) && !isMover({ profile: 'drgb', address: 1 }));
  assert.equal(panTiltChannels(fx).tiltFine, 3);
});

test('library pan / tilt ranges are used', () => {
  const fx = { ...mover(), pt: [360, 180] };
  const d = beamDir(fx, stage, { pan: 0.5, tilt: 1 }); // +90 deg tilt
  assert.ok(near(d, [0, 0, 1], 1e-6));
  assert.deepEqual(stageSize({}), { w: 12, d: 8, h: 6 });
});

test('below the floor line in 2D = standing on the floor, lower = further downstage', async () => {
  const { mountOf, depthOf, onFloor } = await import('../renderer/aim.js');
  const s = { x: 0.5, y: 0.93, shape: 'par' };
  assert.ok(onFloor(s, stage));
  assert.equal(mountOf(s, stage), 'floor');
  assert.ok(Math.abs(depthOf(s, stage) - 0.5) < 1e-9);
  const p = fixturePos({ stage: s }, stage);
  assert.equal(p[1], 0);
  assert.ok(Math.abs(p[2] - 4) < 1e-9);
  // a floor light points up and hits the air above the stage, not the floor under it
  assert.ok(beamDir({ stage: s }, stage, null)[1] > 0.99);
});
