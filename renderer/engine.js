// Pure lighting logic: fixtures, scenes, timelines -> 512-channel DMX frames.
// No DOM or Electron here so it can be unit-tested in Node.

export const PROFILES = {
  dimmer: { name: 'Dimmer', channels: ['Dimmer'] },
  rgb: { name: 'RGB', channels: ['Red', 'Green', 'Blue'] },
  rgbw: { name: 'RGBW', channels: ['Red', 'Green', 'Blue', 'White'] },
  drgb: { name: 'Dimmer + RGB', channels: ['Dimmer', 'Red', 'Green', 'Blue'] },
  drgbw: { name: 'Dimmer + RGBW', channels: ['Dimmer', 'Red', 'Green', 'Blue', 'White'] },
  drgbws: { name: 'Dimmer + RGBW + Strobe', channels: ['Dimmer', 'Red', 'Green', 'Blue', 'White', 'Strobe'] },
  rgbwauv: { name: 'RGBWA+UV', channels: ['Red', 'Green', 'Blue', 'White', 'Amber', 'UV'] },
  mover: { name: 'Moving head (basic 8ch)', channels: ['Pan', 'Tilt', 'Dimmer', 'Red', 'Green', 'Blue', 'White', 'Strobe'] },
  // From the manufacturer's DMX chart (7-channel mode).
  czgor7: {
    name: 'Czgor 36W RGB Par (7ch)',
    channels: ['Dimmer', 'Red', 'Green', 'Blue', 'Strobe', 'Mode', 'Speed'],
    ranges: {
      4: [[0, 7, 'No flash'], [8, 255, 'Strobe slow to fast']],
      5: [[0, 10, 'Manual (DMX colour)'], [11, 60, '7 fixed colours (pick with Speed)'], [61, 110, 'Gradient (speed: Speed)'],
        [111, 160, 'Pulse (speed: Speed)'], [161, 210, 'Jump (speed: Speed)'], [211, 255, 'Sound active']],
    },
  },
  custom: { name: 'Custom', channels: [] },
  library: { name: 'Fixture library', channels: [] },
};

// Display name for a fixture's type.
export function fixtureTypeName(fx) {
  if (fx.profile === 'library' && fx.model) return `${fx.model.manufacturer} ${fx.model.name}${fx.model.mode ? ` (${fx.model.mode})` : ''}`;
  return (PROFILES[fx.profile] || {}).name || fx.profile;
}

const INTENSITY = /^(dimmer|intensity|master)$/i;
const COLOR = /^(red|green|blue|white|amber|uv|lime|cyan|warm ?white|cool ?white)$/i;

export function fixtureChannels(fx) {
  if (fx.profile === 'custom' || fx.profile === 'library') return fx.channels && fx.channels.length ? fx.channels : ['Ch 1'];
  return (PROFILES[fx.profile] || PROFILES.dimmer).channels;
}

export function fixtureFootprint(fx) {
  return fixtureChannels(fx).length;
}

// Which channel indices (within the fixture) the grand master should scale.
export function masterChannels(fx) {
  const chs = fixtureChannels(fx);
  const dim = chs.map((n, i) => (INTENSITY.test(n) ? i : -1)).filter((i) => i >= 0);
  if (dim.length) return dim;
  return chs.map((n, i) => (COLOR.test(n) ? i : -1)).filter((i) => i >= 0);
}

// Returns [[dmxIndex0, value], ...] for every channel the scene sets.
export function sceneLevels(scene, fixtures) {
  const out = [];
  if (!scene) return out;
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  for (const [fxId, chans] of Object.entries(scene.values || {})) {
    const fx = byId.get(fxId);
    if (!fx) continue;
    const fp = fixtureFootprint(fx);
    for (const [ci, v] of Object.entries(chans)) {
      const idx = Number(ci);
      if (idx >= fp) continue;
      const addr = fx.address - 1 + idx;
      if (addr >= 0 && addr < 512) out.push([addr, v]);
    }
  }
  return out;
}

// Move `look` toward the scene by `amount` (0..1). Mutates and returns `look`.
// A blackout target (scene === null with blackout flag) pulls every channel to 0.
export function applyTarget(look, target, amount) {
  const a = Math.max(0, Math.min(1, amount));
  if (target.blackout) {
    for (let i = 0; i < 512; i++) look[i] += (0 - look[i]) * a;
  } else {
    for (const [addr, v] of target.levels) look[addr] += (v - look[addr]) * a;
  }
  return look;
}

export function targetFor(sceneId, scenesById, fixtures) {
  if (sceneId === '__blackout') return { blackout: true, levels: [] };
  return { blackout: false, levels: sceneLevels(scenesById.get(sceneId), fixtures) };
}

// Look at time t (seconds) on an audio cue's timeline, starting from `base`.
// Events are applied in time order; each fades from the look before it over `fade` seconds.
// If an event starts before the previous one's fade finishes, the earlier fade is
// frozen at the moment the later event starts (like an LTP console).
export function timelineLook(base, events, t, scenesById, fixtures, cache) {
  const look = Float32Array.from(base);
  const sorted = events.filter((e) => !e.kind || e.kind === 'look').sort((a, b) => a.time - b.time);
  for (let i = 0; i < sorted.length; i++) {
    const ev = sorted[i];
    if (ev.time > t) break;
    const next = sorted[i + 1];
    const until = next && next.time <= t ? next.time : t;
    const fade = Math.max(0, Number(ev.fade) || 0);
    const amount = fade <= 0 ? 1 : (until - ev.time) / fade;
    const key = ev.sceneId;
    let target = cache && cache.get(key);
    if (!target) {
      target = targetFor(key, scenesById, fixtures);
      if (cache) cache.set(key, target);
    }
    applyTarget(look, target, amount);
  }
  return look;
}

// Apply grand master and blackout, and round to bytes.
export function finalizeFrame(look, fixtures, master, blackout) {
  const out = new Uint8Array(512);
  for (let i = 0; i < 512; i++) out[i] = Math.max(0, Math.min(255, Math.round(look[i])));
  // Channels with a resting value (e.g. a shutter that's closed at 0) get it unless a look sets them.
  for (const fx of fixtures) {
    if (!fx.defaults) continue;
    for (const [ci, v] of Object.entries(fx.defaults)) {
      const a = fx.address - 1 + Number(ci);
      if (a >= 0 && a < 512 && out[a] === 0) out[a] = v;
    }
  }
  if (blackout) {
    // Blackout zeroes intensity/colour channels only, so movers don't swing home.
    for (const fx of fixtures) for (const ci of masterChannels(fx)) {
      const a = fx.address - 1 + ci; if (a >= 0 && a < 512) out[a] = 0;
    }
    return out;
  }
  if (master < 1) {
    for (const fx of fixtures) for (const ci of masterChannels(fx)) {
      const a = fx.address - 1 + ci; if (a >= 0 && a < 512) out[a] = Math.round(out[a] * master);
    }
  }
  return out;
}

// Linear "fade cue" from a starting look to a target over `duration` seconds.
export function fadeLook(from, target, elapsed, duration) {
  const look = Float32Array.from(from);
  const amount = duration <= 0 ? 1 : elapsed / duration;
  return applyTarget(look, target, amount);
}

// Patch overlap check: returns list of [fixtureA, fixtureB] names that overlap.
export function patchConflicts(fixtures) {
  const owner = new Array(512).fill(null);
  const conflicts = [];
  for (const fx of fixtures) {
    const fp = fixtureFootprint(fx);
    for (let i = 0; i < fp; i++) {
      const a = fx.address - 1 + i;
      if (a < 0 || a >= 512) { conflicts.push([fx.name, 'outside universe']); break; }
      if (owner[a] && owner[a] !== fx) { conflicts.push([owner[a].name, fx.name]); break; }
      owner[a] = fx;
    }
  }
  return conflicts;
}

export function nextFreeAddress(fixtures, footprint) {
  const used = new Array(512).fill(false);
  for (const fx of fixtures) for (let i = 0; i < fixtureFootprint(fx); i++) used[fx.address - 1 + i] = true;
  for (let s = 0; s + footprint <= 512; s++) {
    let ok = true;
    for (let i = 0; i < footprint; i++) if (used[s + i]) { ok = false; break; }
    if (ok) return s + 1;
  }
  return 1;
}

export function formatTime(sec, withMs = true) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  const ss = withMs ? s.toFixed(2).padStart(5, '0') : String(Math.floor(s)).padStart(2, '0');
  return `${m}:${ss}`;
}

export function parseTime(str) {
  const t = String(str).trim();
  if (!t) return NaN;
  if (t.includes(':')) {
    const parts = t.split(':').map(Number);
    return parts.reduce((acc, p) => acc * 60 + p, 0);
  }
  return Number(t);
}

export function uid(prefix = 'id') {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}${Date.now().toString(36).slice(-3)}`;
}

// ---------------------------------------------------------------- channel value ranges
// Some channels do different things across 0-255 (0-10 off, 11-255 strobe slow→fast...).
// A fixture keeps them as fx.ranges = { [channelIndex]: [[from, to, label], ...] }.

export function channelRanges(fx, i) {
  const own = fx && fx.ranges && fx.ranges[i];
  const r = own || (fx && fx.profile !== 'custom' && PROFILES[fx.profile] && PROFILES[fx.profile].ranges && PROFILES[fx.profile].ranges[i]);
  return Array.isArray(r) && r.length ? r : null;
}

export function rangeAt(ranges, v) {
  if (!ranges || v == null) return -1;
  return ranges.findIndex(([a, b]) => v >= a && v <= b);
}

// A good value to send for a range: its middle (so "strobe slow→fast" lands mid-speed).
export function rangeValue([a, b]) {
  return Math.round((a + b) / 2);
}

// "0-10 Off" / "11 - 255: Strobe slow→fast" / "200 Sound mode", one per line.
export function parseRanges(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.trim().match(/^(\d{1,3})\s*(?:[-–—~]|to)\s*(\d{1,3})\s*[:=.)\-–—]?\s*(.*)$/i) || line.trim().match(/^(\d{1,3})()\s*[:=.)\-–—]?\s*(.*)$/);
    if (!m) continue;
    let a = Math.min(255, Number(m[1])), b = m[2] === '' ? a : Math.min(255, Number(m[2]));
    if (b < a) [a, b] = [b, a];
    out.push([a, b, (m[3] || '').trim() || `${a}–${b}`]);
  }
  return out.sort((x, y) => x[0] - y[0]);
}

export function formatRanges(ranges) {
  return (ranges || []).map(([a, b, l]) => `${a}-${b} ${l}`).join('\n');
}
