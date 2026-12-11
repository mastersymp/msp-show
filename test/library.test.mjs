import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { finalizeFrame, fixtureChannels, masterChannels } from '../renderer/engine.js';

const lib = JSON.parse(fs.readFileSync(new URL('../renderer/fixtures/library.json', import.meta.url))).fixtures;

test('library has real fixtures with modes', () => {
  assert.ok(lib.length > 500);
  for (const f of lib) { assert.ok(f.m && f.n && f.modes.length); for (const m of f.modes) assert.ok(m.c.length > 0 && m.c.length <= 512); }
});

test('common roles are normalised so the engine understands them', () => {
  const all = lib.flatMap((f) => f.modes.flatMap((m) => m.c));
  for (const n of ['Dimmer', 'Red', 'Green', 'Blue', 'Pan', 'Tilt', 'Strobe', 'Shutter']) assert.ok(all.includes(n), n);
});

test('library fixture uses its own channels, and shutter defaults apply unless a look sets them', () => {
  const fx = { id: 'a', profile: 'library', address: 1, channels: ['Shutter', 'Dimmer', 'Red', 'Green', 'Blue'], defaults: { 0: 32 } };
  assert.deepEqual(fixtureChannels(fx), fx.channels);
  assert.deepEqual(masterChannels(fx), [1]);
  const look = new Float32Array(512); look[1] = 255;
  let out = finalizeFrame(look, [fx], 1, false);
  assert.equal(out[0], 32);
  look[0] = 200; out = finalizeFrame(look, [fx], 1, false);
  assert.equal(out[0], 200);
  out = finalizeFrame(look, [fx], 1, true);
  assert.equal(out[1], 0);
});
