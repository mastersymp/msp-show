import test from 'node:test';
import assert from 'node:assert/strict';
import { renderLtc, decodeLtc, parseTimecode, framesToTc, formatTc } from '../renderer/ltc.js';

for (const rate of ['24', '25', '30', '29.97df']) {
  test(`LTC round-trips at ${rate}`, () => {
    const start = parseTimecode('01:00:00:00', rate);
    const samples = renderLtc({ startFrames: start, durationSec: 2, sampleRate: 48000, rate });
    const frames = decodeLtc(samples, 48000, rate);
    assert.ok(frames.length > 40, `decoded ${frames.length} frames`);
    const first = frames[0];
    assert.equal(first.h, 1);
    assert.equal(first.m, 0);
    // consecutive frames increment
    for (let i = 1; i < frames.length; i++) {
      const a = frames[i - 1], b = frames[i];
      const fa = parseTimecode(formatTc(a, rate), rate), fb = parseTimecode(formatTc(b, rate), rate);
      assert.equal(fb - fa, 1, `${formatTc(a, rate)} -> ${formatTc(b, rate)}`);
    }
  });
}

test('drop-frame conversion skips frames 0,1 at non-tenth minutes', () => {
  const n = parseTimecode('00:00:59;29', '29.97df');
  assert.equal(formatTc(framesToTc(n + 1, '29.97df'), '29.97df'), '00:01:00;02');
  const m = parseTimecode('00:09:59;29', '29.97df');
  assert.equal(formatTc(framesToTc(m + 1, '29.97df'), '29.97df'), '00:10:00;00');
});
