'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cache = require('../src/peak-cache');

test('saves and loads waveform peaks, and drops them when the audio file changes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peaks-'));
  const audio = path.join(dir, 'song.wav');
  fs.writeFileSync(audio, Buffer.alloc(1000));
  const peaks = { min: new Float32Array([-0.5, -0.25, 0]), max: new Float32Array([0.5, 0.75, 1]), bucket: 512, sampleRate: 48000, duration: 0.032 };
  assert.equal(await cache.load(dir, audio), null);
  assert.equal(await cache.save(path.join(dir, 'c'), audio, peaks), true);
  const got = await cache.load(path.join(dir, 'c'), audio);
  assert.deepEqual([...got.min], [-0.5, -0.25, 0]);
  assert.deepEqual([...got.max], [0.5, 0.75, 1]);
  assert.equal(got.duration, 0.032);
  fs.writeFileSync(audio, Buffer.alloc(2000)); // file replaced
  assert.equal(await cache.load(path.join(dir, 'c'), audio), null);
});
