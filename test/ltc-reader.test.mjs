import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderLtc, parseTimecode, LtcReader, tcToSeconds, formatTc } from '../renderer/ltc.js';

for (const [rate, sr] of [['25', 48000], ['30', 44100], ['29.97df', 48000], ['24', 96000]]) {
  test(`LtcReader follows ${rate} fps at ${sr} Hz in small blocks`, () => {
    const start = parseTimecode(rate === '29.97df' ? '01:09:59;20' : '01:00:00:00', rate);
    const sig = renderLtc({ startFrames: start, durationSec: 2, sampleRate: sr, rate, amplitude: 0.3 });
    const got = [];
    const rd = new LtcReader((tc) => got.push(tc));
    for (let i = 0; i < sig.length; i += 512) rd.push(sig.subarray(i, i + 512));
    assert.ok(got.length > Number(rate.slice(0, 2)) * 1.5, `decoded ${got.length}`);
    const secs = got.map((t) => tcToSeconds(t, rate));
    for (let i = 1; i < secs.length; i++) assert.ok(secs[i] > secs[i - 1], `${formatTc(got[i - 1], rate)} -> ${formatTc(got[i], rate)}`);
    const first = secs[0], expect = start / (rate === '29.97df' ? 30000 / 1001 : Number(rate));
    assert.ok(first - expect >= 0 && first - expect < 0.5, `first frame ${first} vs ${expect}`);
  });
}

test('LtcReader survives an inverted, quieter signal', () => {
  const sig = renderLtc({ startFrames: parseTimecode('02:00:00:00', '25'), durationSec: 1.5, sampleRate: 48000, rate: '25', amplitude: 0.08 }).map((v) => -v);
  const got = [];
  const rd = new LtcReader((tc) => got.push(tc));
  rd.push(sig);
  assert.ok(got.length > 25 && got.every((t) => t.h === 2));
});
