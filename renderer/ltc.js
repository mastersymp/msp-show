// SMPTE LTC (linear timecode) encoder. Renders an LTC audio signal that is
// sample-locked to an audio cue, so it can be played on a spare interface output.

export const LTC_RATES = {
  '24': { nominal: 24, real: 24, drop: false, label: '24 fps' },
  '25': { nominal: 25, real: 25, drop: false, label: '25 fps' },
  '29.97df': { nominal: 30, real: 30000 / 1001, drop: true, label: '29.97 drop-frame' },
  '30': { nominal: 30, real: 30, drop: false, label: '30 fps' },
};

export function rateInfo(rate) {
  return LTC_RATES[rate] || LTC_RATES['30'];
}

// "HH:MM:SS:FF" (or with ; for drop frame) -> frame count.
export function parseTimecode(str, rate) {
  const r = rateInfo(rate);
  const m = String(str || '').trim().match(/^(\d{1,2})[:;.](\d{1,2})[:;.](\d{1,2})[:;.](\d{1,2})$/);
  if (!m) return null;
  const [h, mi, s, f] = m.slice(1).map(Number);
  if (mi > 59 || s > 59 || f >= r.nominal || h > 23) return null;
  let n = ((h * 60 + mi) * 60 + s) * r.nominal + f;
  if (r.drop) {
    const totalMinutes = h * 60 + mi;
    n -= 2 * (totalMinutes - Math.floor(totalMinutes / 10));
  }
  return n;
}

// Frame count -> {h, m, s, f}
export function framesToTc(n, rate) {
  const r = rateInfo(rate);
  let x = Math.max(0, Math.floor(n));
  if (r.drop) {
    const D = Math.floor(x / 17982);
    const M = x % 17982;
    x += 18 * D + (M < 2 ? 0 : 2 * Math.floor((M - 2) / 1798));
  }
  const fps = r.nominal;
  return {
    f: x % fps,
    s: Math.floor(x / fps) % 60,
    m: Math.floor(x / (fps * 60)) % 60,
    h: Math.floor(x / (fps * 3600)) % 24,
  };
}

export function formatTc(tc, rate) {
  const sep = rateInfo(rate).drop ? ';' : ':';
  const p = (v) => String(v).padStart(2, '0');
  return `${p(tc.h)}:${p(tc.m)}:${p(tc.s)}${sep}${p(tc.f)}`;
}

// Timecode shown at a given file position (seconds) for a cue starting at startFrames.
export function tcAtPosition(startFrames, pos, rate) {
  const r = rateInfo(rate);
  return framesToTc(startFrames + Math.floor(pos * r.real + 1e-6), rate);
}

// 80-bit LTC frame, bit 0 first.
export function ltcBits(tc, rate) {
  const r = rateInfo(rate);
  const bits = new Uint8Array(80);
  const put = (start, count, value) => {
    for (let i = 0; i < count; i++) bits[start + i] = (value >> i) & 1;
  };
  put(0, 4, tc.f % 10);
  put(8, 2, Math.floor(tc.f / 10));
  bits[10] = r.drop ? 1 : 0;
  put(16, 4, tc.s % 10);
  put(24, 3, Math.floor(tc.s / 10));
  put(32, 4, tc.m % 10);
  put(40, 3, Math.floor(tc.m / 10));
  put(48, 4, tc.h % 10);
  put(56, 2, Math.floor(tc.h / 10));
  // Sync word: 0011 1111 1111 1101 (bits 64..79)
  const sync = [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1];
  for (let i = 0; i < 16; i++) bits[64 + i] = sync[i];
  // Polarity correction bit keeps every frame starting on the same polarity
  // (even number of zeros). Bit 59 at 25 fps, bit 27 otherwise.
  const polBit = r.nominal === 25 ? 59 : 27;
  bits[polBit] = 0;
  let zeros = 0;
  for (let i = 0; i < 80; i++) if (bits[i] === 0) zeros++;
  if (zeros % 2 === 1) bits[polBit] = 1;
  return bits;
}

// Render LTC for [0, durationSec) of a cue whose file position 0 is `startFrames`.
// Returns Float32Array of mono samples at `sampleRate`.
export function renderLtc({ startFrames, durationSec, sampleRate, rate, amplitude = 0.5 }) {
  const r = rateInfo(rate);
  const total = Math.max(1, Math.ceil(durationSec * sampleRate));
  const out = new Float32Array(total);
  const framesPerSample = r.real / sampleRate;
  const alpha = 1 - Math.exp((-2 * Math.PI * 14000) / sampleRate); // ~25us rise time
  let level = -1;
  let y = -amplitude;
  let curFrame = -1;
  let bits = null;
  let lastBit = -1;
  let lastHalf = false;
  for (let i = 0; i < total; i++) {
    const ff = i * framesPerSample;
    const k = Math.floor(ff);
    if (k !== curFrame) {
      curFrame = k;
      bits = ltcBits(framesToTc(startFrames + k, rate), rate);
      lastBit = -1;
    }
    const bf = (ff - k) * 80;
    const b = Math.min(79, Math.floor(bf));
    const half = bf - b >= 0.5;
    if (b !== lastBit) {
      level = -level; // transition at every bit boundary
      lastBit = b;
      lastHalf = half;
      if (half && bits[b]) level = -level;
    } else if (half && !lastHalf) {
      if (bits[b]) level = -level; // mid-bit transition for a 1
      lastHalf = true;
    }
    y += (level * amplitude - y) * alpha;
    out[i] = y;
  }
  return out;
}

// Decoder used by the tests to prove the encoder round-trips.
export function decodeLtc(samples, sampleRate, rate) {
  const r = rateInfo(rate);
  const bitLen = sampleRate / (r.real * 80);
  // Find zero crossings
  const edges = [];
  for (let i = 1; i < samples.length; i++) {
    if ((samples[i - 1] < 0) !== (samples[i] < 0)) edges.push(i);
  }
  const bitsOut = [];
  for (let i = 1; i < edges.length; i++) {
    const d = edges[i] - edges[i - 1];
    if (d > bitLen * 0.75) bitsOut.push(0);
    else if (d < bitLen * 0.75 && i + 1 < edges.length) { bitsOut.push(1); i++; }
  }
  const frames = [];
  const sync = '0011111111111101';
  const s = bitsOut.join('');
  for (let idx = s.indexOf(sync); idx !== -1; idx = s.indexOf(sync, idx + 1)) {
    if (idx < 64) continue;
    const fb = s.slice(idx - 64, idx + 16).split('').map(Number);
    const val = (st, n) => fb.slice(st, st + n).reduce((a, b, j) => a + (b << j), 0);
    frames.push({
      h: val(48, 4) + val(56, 2) * 10,
      m: val(32, 4) + val(40, 3) * 10,
      s: val(16, 4) + val(24, 3) * 10,
      f: val(0, 4) + val(8, 2) * 10,
      drop: fb[10] === 1,
    });
  }
  return frames;
}

// Real-time LTC reader for incoming timecode (an audio input). Feed it blocks of
// samples; it calls onFrame({h, m, s, f, drop}) at the end of every frame it decodes.
// The bit length is learned from the signal, so it works at any frame rate and
// sample rate, and copes with level changes (it only looks at zero crossings).
const SYNC = 0b0011111111111101; // bits 64..79 as sent, first bit = MSB here
export class LtcReader {
  constructor(onFrame) {
    this.onFrame = onFrame;
    this.reset();
  }
  reset() {
    this.prev = 0; this.since = 0; this.period = 0; this.learn = [];
    this.halfPending = false; this.shift = 0; this.bits = new Uint8Array(80); this.n = 0;
    this.lastFrameAt = 0; this.samples = 0;
  }
  push(block) {
    for (let i = 0; i < block.length; i++) {
      const v = block[i];
      this.since++;
      this.samples++;
      // hysteresis around zero against noise
      const sign = v > 0.02 ? 1 : v < -0.02 ? -1 : this.prev;
      if (sign !== this.prev && this.prev !== 0) { this.edge(this.since); this.since = 0; }
      if (sign !== 0) this.prev = sign;
    }
  }
  edge(d) {
    if (!this.period) {
      this.learn.push(d);
      if (this.learn.length >= 40) {
        const sorted = [...this.learn].sort((a, b) => a - b);
        this.period = sorted[Math.floor(sorted.length * 0.9)]; // longest (full-bit) intervals
        this.learn = [];
      }
      return;
    }
    if (d > this.period * 1.6 || d < this.period * 0.25) { this.halfPending = false; this.period = 0; return; } // lost lock: relearn
    if (d > this.period * 0.75) { this.halfPending = false; this.bit(0); this.period += (d - this.period) * 0.05; }
    else if (this.halfPending) { this.halfPending = false; this.bit(1); }
    else this.halfPending = true;
  }
  bit(b) {
    this.bits.copyWithin(0, 1); this.bits[79] = b;
    this.shift = ((this.shift << 1) | b) & 0xffff;
    if (this.n < 80) this.n++;
    if (this.shift === SYNC && this.n >= 80) {
      const fb = this.bits;
      const val = (st, k) => { let x = 0; for (let j = 0; j < k; j++) x |= fb[st + j] << j; return x; };
      const tc = { h: val(48, 4) + val(56, 2) * 10, m: val(32, 4) + val(40, 3) * 10, s: val(16, 4) + val(24, 3) * 10, f: val(0, 4) + val(8, 2) * 10, drop: fb[10] === 1 };
      if (tc.h < 24 && tc.m < 60 && tc.s < 60 && tc.f < 30) { this.lastFrameAt = this.samples; this.onFrame && this.onFrame(tc); }
    }
  }
}

// {h,m,s,f} -> seconds, at a rate key ('25', '29.97df'...).
export function tcToSeconds(tc, rate) {
  const r = rateInfo(rate);
  const n = parseTimecode(`${tc.h}:${tc.m}:${tc.s}:${tc.f}`, rate);
  return n == null ? null : n / r.real;
}
