// Web Audio playback engine with multichannel routing (music pair + LTC channel).
import { renderLtc, parseTimecode } from './ltc.js';

export const dbToGain = (db) => (db <= -60 ? 0 : Math.pow(10, db / 20));

export class AudioEngine {
  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.musicBus = this.ctx.createGain();
    this.ltcBus = this.ctx.createGain();
    this.settings = { deviceId: '', musicCh: 1, ltcCh: 0, ltcLevelDb: -10, ltcRate: '30' };
    this.buffers = new Map(); // path -> {buffer, peaks}
    this.peaks = new Map(); // path -> peaks (kept even when the buffer is evicted)
    this.loading = new Map(); // path -> Promise
    this.ltcCache = new Map(); // key -> AudioBuffer (small LRU)
    this.splitter = null;
    this.merger = null;
    this.setupRouting();
  }

  get maxChannels() { return this.ctx.destination.maxChannelCount || 2; }

  setupRouting() {
    const ctx = this.ctx;
    try { this.musicBus.disconnect(); } catch { /* */ }
    try { this.ltcBus.disconnect(); } catch { /* */ }
    try { this.splitter && this.splitter.disconnect(); } catch { /* */ }
    try { this.merger && this.merger.disconnect(); } catch { /* */ }
    const max = Math.max(2, this.maxChannels);
    const dest = ctx.destination;
    dest.channelCount = max;
    dest.channelCountMode = 'explicit';
    dest.channelInterpretation = 'discrete';
    this.merger = ctx.createChannelMerger(max);
    this.splitter = ctx.createChannelSplitter(2);
    this.musicBus.channelCount = 2;
    this.musicBus.channelCountMode = 'explicit';
    this.musicBus.channelInterpretation = 'speakers'; // mono files go to both sides
    this.musicBus.connect(this.splitter);
    const l = Math.min(max - 1, Math.max(0, (this.settings.musicCh || 1) - 1));
    const r = Math.min(max - 1, l + 1);
    this.splitter.connect(this.merger, 0, l);
    this.splitter.connect(this.merger, 1, r);
    const ltc = Number(this.settings.ltcCh) || 0;
    if (ltc > 0 && ltc <= max) {
      this.ltcBus.connect(this.merger, 0, ltc - 1);
    }
    this.ltcBus.gain.value = dbToGain(Number(this.settings.ltcLevelDb) || -10);
    this.merger.connect(dest);
  }

  get ltcEnabled() {
    const ltc = Number(this.settings.ltcCh) || 0;
    return ltc > 0 && ltc <= Math.max(2, this.maxChannels);
  }

  async applySettings(s) {
    const deviceChanged = s.deviceId !== undefined && s.deviceId !== this.settings.deviceId;
    this.settings = { ...this.settings, ...s };
    if (deviceChanged && this.ctx.setSinkId) {
      try { await this.ctx.setSinkId(this.settings.deviceId || ''); } catch (e) { console.warn('setSinkId failed', e); }
    }
    this.setupRouting();
  }

  static async listOutputDevices() {
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      return devs.filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications')
        .map((d) => ({ id: d.deviceId, label: d.label || 'Output device' }));
    } catch { return []; }
  }

  async load(path) {
    if (this.buffers.has(path)) return this.buffers.get(path);
    if (this.loading.has(path)) return this.loading.get(path);
    const p = (async () => {
      const bytes = await window.msp.readFile(path);
      const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const buffer = await this.ctx.decodeAudioData(ab);
      let peaks = this.peaks.get(path);
      if (!peaks || Math.abs(peaks.duration - buffer.duration) > 0.05) {
        peaks = await computePeaksAsync(buffer);
        if (window.msp.savePeaks) window.msp.savePeaks(path, peaks).catch(() => {});
      }
      this.peaks.set(path, peaks);
      const entry = { buffer, peaks };
      this.buffers.set(path, entry);
      return entry;
    })();
    this.loading.set(path, p);
    try { return await p; } finally { this.loading.delete(path); }
  }

  // Drop decoded audio not in `keep` once more than `max` files are held.
  evict(keep, max = 6) {
    if (this.buffers.size <= max) return;
    for (const path of [...this.buffers.keys()]) {
      if (this.buffers.size <= max) break;
      if (!keep.has(path)) this.buffers.delete(path);
    }
  }

  ltcBufferFor(cue, duration) {
    const rate = this.settings.ltcRate || '30';
    const start = parseTimecode(cue.timecode && cue.timecode.start, rate);
    if (start == null) return null;
    const key = `${cue.id}|${start}|${rate}|${duration.toFixed(3)}|${this.ctx.sampleRate}`;
    if (this.ltcCache.has(key)) {
      const b = this.ltcCache.get(key);
      this.ltcCache.delete(key); this.ltcCache.set(key, b); // LRU bump
      return b;
    }
    const samples = renderLtc({ startFrames: start, durationSec: duration, sampleRate: this.ctx.sampleRate, rate });
    const buf = this.ctx.createBuffer(1, samples.length, this.ctx.sampleRate);
    buf.copyToChannel(samples, 0);
    this.ltcCache.set(key, buf);
    while (this.ltcCache.size > 3) this.ltcCache.delete(this.ltcCache.keys().next().value);
    return buf;
  }

  // Start playback of `cue` from file position `from`. Returns a run object.
  start(cue, entry, from, onEnded) {
    const ctx = this.ctx;
    if (ctx.state === 'suspended') ctx.resume();
    const buffer = entry.buffer;
    const end = cue.endAt && cue.endAt > 0 ? Math.min(cue.endAt, buffer.duration) : buffer.duration;
    const gain = ctx.createGain();
    gain.connect(this.musicBus);
    const vol = dbToGain(Number(cue.volumeDb) || 0);
    const run = {
      cueId: cue.id, entry, gain, end, vol, sources: [], paused: false, pausePos: 0,
      startCtx: 0, offset: from, stopping: false, onEnded, ltc: null,
    };
    if (cue.timecode && cue.timecode.enabled && this.ltcEnabled) {
      run.ltc = this.ltcBufferFor(cue, buffer.duration);
    }
    // Fade in only when it starts from the top (not when you play from the middle).
    run.env = { startAt: cue.startAt || 0, fadeIn: from <= (cue.startAt || 0) + 0.01 ? Math.max(0, Number(cue.fadeIn) || 0) : 0, fadeOut: Math.max(0, Number(cue.fadeOut) || 0) };
    this._startSources(run, from);
    return run;
  }

  _startSources(run, from) {
    const ctx = this.ctx;
    const when = ctx.currentTime + 0.02;
    const dur = Math.max(0, run.end - from);
    const src = ctx.createBufferSource();
    src.buffer = run.entry.buffer;
    src.connect(run.gain);
    src.start(when, from, dur);
    const sources = [src];
    if (run.ltc) {
      const l = ctx.createBufferSource();
      l.buffer = run.ltc;
      l.connect(this.ltcBus);
      l.start(when, from, dur);
      sources.push(l);
    }
    src.onended = () => {
      if (run.sources[0] !== src) return; // replaced by seek/pause
      if (!run.stopping && !run.paused) run.onEnded && run.onEnded(run, 'ended');
    };
    run.sources = sources;
    run.startCtx = when;
    run.offset = from;
    this._scheduleEnvelope(run, from, when);
  }

  // Level at file position `pos`: volume x fade in x fade out (linear ramps).
  envelopeAt(run, pos) {
    const e = run.env || {};
    let k = 1;
    if (e.fadeIn > 0) k *= Math.max(0, Math.min(1, (pos - e.startAt) / e.fadeIn));
    if (e.fadeOut > 0) k *= Math.max(0, Math.min(1, (run.end - pos) / e.fadeOut));
    return run.vol * k;
  }

  // Schedule the gain from file position `pos` (heard at context time `at`) to the end.
  _scheduleEnvelope(run, pos, at) {
    if (run.stopping) return;
    const g = run.gain.gain, e = run.env || {};
    g.cancelScheduledValues(this.ctx.currentTime);
    g.setValueAtTime(this.envelopeAt(run, pos), Math.max(this.ctx.currentTime, at));
    const pts = [e.startAt + (e.fadeIn || 0), run.end - (e.fadeOut || 0), run.end].filter((p) => p > pos + 0.001).sort((a, b) => a - b);
    for (const p of pts) g.linearRampToValueAtTime(this.envelopeAt(run, p), at + (p - pos));
  }

  // Change fades while it plays (dragging the handles on the waveform).
  setEnvelope(run, { fadeIn, fadeOut }) {
    if (!run.env) return;
    if (fadeIn != null && run.env.fadeIn !== 0) run.env.fadeIn = Math.max(0, fadeIn);
    if (fadeOut != null) run.env.fadeOut = Math.max(0, fadeOut);
    if (!run.paused) this._scheduleEnvelope(run, this.position(run), this.ctx.currentTime);
  }

  _stopSources(run) {
    const old = run.sources;
    run.sources = [];
    for (const s of old) { try { s.onended = null; s.stop(); } catch { /* */ } try { s.disconnect(); } catch { /* */ } }
  }

  position(run) {
    if (run.paused) return run.pausePos;
    return Math.min(run.end, run.offset + Math.max(0, this.ctx.currentTime - run.startCtx));
  }

  seek(run, pos) {
    pos = Math.max(0, Math.min(run.end - 0.01, pos));
    if (run.paused) { run.pausePos = pos; return; }
    this._stopSources(run);
    this._startSources(run, pos);
  }

  pause(run) {
    if (run.paused) return;
    run.pausePos = this.position(run);
    run.paused = true;
    this._stopSources(run);
  }

  resume(run) {
    if (!run.paused) return;
    run.paused = false;
    this._startSources(run, run.pausePos);
  }

  setVolume(run, db) {
    run.vol = dbToGain(db);
    if (!run.paused) this._scheduleEnvelope(run, this.position(run), this.ctx.currentTime);
  }

  stop(run, fade = 0) {
    if (run.stopping) return;
    run.stopping = true;
    const t = this.ctx.currentTime;
    const g = run.gain.gain;
    const finish = () => {
      this._stopSources(run);
      try { run.gain.disconnect(); } catch { /* */ }
      run.onEnded && run.onEnded(run, 'stopped');
    };
    if (fade > 0 && !run.paused) {
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      g.linearRampToValueAtTime(0, t + fade);
      setTimeout(finish, fade * 1000 + 30);
    } else {
      finish();
    }
  }
}

// Waveform from the on-disk cache (made the last time this file was decoded), so long files
// show their waveform at once without decoding.
AudioEngine.prototype.loadCachedPeaks = async function (path) {
  if (this.peaks.has(path) || !window.msp.loadPeaks) return this.peaks.get(path) || null;
  try {
    const p = await window.msp.loadPeaks(path);
    if (p && p.min && p.max) { const q = { ...p, min: new Float32Array(p.min), max: new Float32Array(p.max) }; this.peaks.set(path, q); return q; }
  } catch { /* no cache */ }
  return null;
};

// Same as computePeaks, but gives the screen a turn every ~25 ms so a long file (a 35-minute
// recording is ~100 million samples) doesn't freeze the app while its waveform is made.
export async function computePeaksAsync(buffer, bucket = 512) {
  const n = Math.ceil(buffer.length / bucket);
  const min = new Float32Array(n), max = new Float32Array(n);
  const a = buffer.getChannelData(0);
  const b = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
  const len = buffer.length;
  let t0 = performance.now();
  for (let k = 0; k < n; k++) {
    let lo = 1, hi = -1;
    const s0 = k * bucket, s1 = Math.min(len, s0 + bucket);
    if (b) for (let i = s0; i < s1; i++) { const v = (a[i] + b[i]) * 0.5; if (v < lo) lo = v; if (v > hi) hi = v; }
    else for (let i = s0; i < s1; i++) { const v = a[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
    min[k] = lo; max[k] = hi;
    if ((k & 1023) === 0 && performance.now() - t0 > 25) { await new Promise((r) => setTimeout(r, 0)); t0 = performance.now(); }
  }
  return { min, max, bucket, sampleRate: buffer.sampleRate, duration: buffer.duration };
}

// Min/max peaks per 512-sample bucket (mono mix) for waveform drawing.
export function computePeaks(buffer, bucket = 512) {
  const n = Math.ceil(buffer.length / bucket);
  const min = new Float32Array(n);
  const max = new Float32Array(n);
  const chans = [];
  for (let c = 0; c < Math.min(2, buffer.numberOfChannels); c++) chans.push(buffer.getChannelData(c));
  for (let b = 0; b < n; b++) {
    let lo = 1, hi = -1;
    const s0 = b * bucket, s1 = Math.min(buffer.length, s0 + bucket);
    for (let i = s0; i < s1; i++) {
      let v = 0;
      for (const ch of chans) v += ch[i];
      v /= chans.length;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    min[b] = lo; max[b] = hi;
  }
  return { min, max, bucket, sampleRate: buffer.sampleRate, duration: buffer.duration };
}
