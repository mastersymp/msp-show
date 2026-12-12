// Where fixtures are and where they point, in stage metres. Shared by the 2D and 3D
// stage views and by the "drag to aim" controls for moving heads.
//
// World axes: x to the right (as the audience sees it), y up from the stage floor,
// z from the back wall (0) towards the audience (stage depth = front edge).
import { fixtureChannels } from './engine.js';
import { trussDepthAt } from './truss.js';

export const DEFAULT_SIZE = { w: 12, d: 8, h: 6 };
export const DEFAULT_PAN = 540;
export const DEFAULT_TILT = 270;
const D2R = Math.PI / 180;

export const stageSize = (stage) => ({ ...DEFAULT_SIZE, ...((stage && stage.size) || {}) });
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// Channel indices for pan / tilt (+ their fine channels for 16-bit movers).
export function panTiltChannels(fx) {
  const chs = fixtureChannels(fx);
  const find = (re) => chs.findIndex((n) => re.test(String(n).trim()));
  const pan = find(/^pan$/i), tilt = find(/^tilt$/i);
  return { pan, tilt, panFine: find(/^pan[ _-]?fine$/i), tiltFine: find(/^tilt[ _-]?fine$/i) };
}
export const isMover = (fx) => { const c = panTiltChannels(fx); return c.pan >= 0 || c.tilt >= 0; };

// Pan / tilt (0..1) a fixture is getting in a DMX frame, or null without those channels.
export function readPanTilt(fx, frame) {
  const c = panTiltChannels(fx);
  const at = (i) => (i < 0 ? null : frame[fx.address - 1 + i] ?? 0);
  const v = (coarse, fine) => {
    const a = at(coarse);
    if (a === null) return null;
    const f = at(fine);
    return f === null ? a / 255 : (a * 256 + f) / 65535;
  };
  return { pan: v(c.pan, c.panFine), tilt: v(c.tilt, c.tiltFine) };
}

// DMX values for a pan / tilt (0..1), including the fine channels: { channelIndex: value }.
export function panTiltValues(fx, pan, tilt) {
  const c = panTiltChannels(fx);
  const out = {};
  const put = (coarse, fine, x) => {
    if (coarse < 0 || x == null) return;
    const v16 = Math.round(clamp(x, 0, 1) * 65535);
    if (fine >= 0) { out[coarse] = v16 >> 8; out[fine] = v16 & 255; } else out[coarse] = Math.round(clamp(x, 0, 1) * 255);
  };
  put(c.pan, c.panFine, pan);
  put(c.tilt, c.tiltFine, tilt);
  return out;
}

export const panRange = (fx) => Number(fx.stage?.panRange) || (fx.pt && fx.pt[0]) || DEFAULT_PAN;
export const tiltRange = (fx) => Number(fx.stage?.tiltRange) || (fx.pt && fx.pt[1]) || DEFAULT_TILT;

// Height above the floor (0..1 of the stage height) from where the fixture sits in the 2D front view.
export function heightFrac(s, stage) {
  const floor = (stage && stage.floor) ?? 0.86;
  return clamp((floor - s.y) / floor, 0, 1);
}
const floorLine = (stage) => (stage && stage.floor) ?? 0.86;
// Below the floor line in the 2D view = standing on the floor (lower down = further downstage).
export const onFloor = (s, stage) => s.y > floorLine(stage) + 0.002;
export const mountOf = (s, stage) => (onFloor(s, stage) ? 'floor' : s.mount || (heightFrac(s, stage) > 0.3 ? 'hang' : 'floor'));
export const depthOf = (s, stage) => {
  if (onFloor(s, stage)) return Math.min(1, (s.y - floorLine(stage)) / (1 - floorLine(stage)));
  return s.z != null ? s.z : mountOf(s, stage) === 'hang' ? 0.45 : 0.2;
};

// Fixture position in metres.
export function fixturePos(fx, stage) {
  const s = fx.stage, S = stageSize(stage);
  const X = (s.x - 0.5) * S.w;
  // hung on a truss: under it, at the truss's depth where it hangs
  const t = s.truss && stage && Array.isArray(stage.trusses) ? stage.trusses.find((x) => x.id === s.truss) : null;
  if (t) {
    const z = trussDepthAt(t, X, stage);
    if (z != null) {
      if (t.type === 'tower') return [X, heightFrac(s, stage) * S.h, z + 0.25];
      return [X, Math.max(0.2, heightFrac({ y: t.y }, stage) * S.h - 0.32), z];
    }
  }
  return [X, heightFrac(s, stage) * S.h, depthOf(s, stage) * S.d];
}

// Unit vector the beam leaves in. pt = { pan, tilt } (0..1) for movers.
export function beamDir(fx, stage, pt) {
  const s = fx.stage || {};
  const up = mountOf(s, stage) === 'floor' ? 1 : -1; // hanging fixtures point down at rest
  const mover = pt && (pt.pan != null || pt.tilt != null);
  if (mover) {
    const T = ((pt.tilt ?? 0.5) - 0.5) * tiltRange(fx) * (s.invTilt ? -1 : 1) * D2R;
    const P = (((pt.pan ?? 0.5) - 0.5) * panRange(fx) * (s.invPan ? -1 : 1) + (Number(s.rot) || 0)) * D2R;
    return norm([Math.sin(T) * Math.sin(P), up * Math.cos(T), Math.sin(T) * Math.cos(P)]);
  }
  // Fixed fixtures: "aim" leans the beam left / right, "pitch" towards the audience.
  const a = (Number(s.angle) || 0) * D2R, p = (Number(s.pitch) || 0) * D2R;
  return norm([Math.sin(a) * Math.cos(p), up * Math.cos(a) * Math.cos(p), Math.sin(p)]);
}

// Pan / tilt (0..1) that points the fixture at a point, choosing the reachable
// solution closest to where it is now (so drags don't flip the head around).
export function aimAt(fx, target, stage, current) {
  const s = fx.stage || {};
  const pos = fixturePos(fx, stage);
  const v = norm([target[0] - pos[0], target[1] - pos[1], target[2] - pos[2]]);
  const up = mountOf(s, stage) === 'floor' ? 1 : -1;
  const theta = Math.acos(clamp(v[1] * up, -1, 1)) / D2R; // away from the rest direction
  const phi = Math.atan2(v[0], v[2]) / D2R;
  const pr = panRange(fx), tr = tiltRange(fx);
  const sp = s.invPan ? -1 : 1, st = s.invTilt ? -1 : 1;
  const rot = Number(s.rot) || 0;
  const cur = current || { pan: 0.5, tilt: 0.5 };
  let best = null;
  for (const [T, P0] of [[theta, phi], [-theta, phi + 180]]) {
    for (let k = -2; k <= 2; k++) {
      const P = P0 + k * 360;
      const pan = 0.5 + ((P - rot) / pr) * sp;
      const tilt = 0.5 + (T / tr) * st;
      const off = Math.max(0, -pan, pan - 1) + Math.max(0, -tilt, tilt - 1);
      const cost = off * 100 + Math.abs(pan - (cur.pan ?? 0.5)) + Math.abs(tilt - (cur.tilt ?? 0.5));
      if (!best || cost < best.cost) best = { pan: clamp(pan, 0, 1), tilt: clamp(tilt, 0, 1), cost, reachable: off < 1e-6 };
    }
  }
  return { pan: best.pan, tilt: best.tilt, reachable: best.reachable };
}

// Where a beam from `pos` along `dir` lands: the floor, the back wall, or (for beams
// thrown over the audience / out the sides) a point some way off.
export function beamHit(pos, dir, stage) {
  const S = stageSize(stage);
  let t = Infinity, surface = 'air';
  const tryPlane = (tt, name) => { if (tt > 1e-4 && tt < t) { t = tt; surface = name; } };
  if (dir[1] < -1e-6) tryPlane(-pos[1] / dir[1], 'floor');
  if (dir[2] < -1e-6) tryPlane(-pos[2] / dir[2], 'wall');
  if (dir[1] > 1e-6) tryPlane((S.h * 1.25 - pos[1]) / dir[1], 'air');
  if (Math.abs(dir[0]) > 1e-6) tryPlane(((dir[0] > 0 ? 1 : -1) * S.w * 0.75 - pos[0]) / dir[0], 'air');
  if (dir[2] > 1e-6) tryPlane((S.d + 8 - pos[2]) / dir[2], 'air');
  if (!Number.isFinite(t)) t = S.h;
  const point = [pos[0] + dir[0] * t, pos[1] + dir[1] * t, pos[2] + dir[2] * t];
  if (surface === 'floor' && point[2] > S.d) surface = 'audience';
  return { point, surface, length: t };
}

// Beam half-angle in radians.
export function beamHalfAngle(fx) {
  const s = fx.stage || {};
  const base = fx.beamDeg ? (fx.beamDeg / 2) * D2R : { spot: 0.06, mover: 0.08, par: 0.22, bar: 0.3, blinder: 0.5 }[s.shape || 'par'] || 0.22;
  return clamp(base * (s.beam || 1), 0.01, 1.2);
}

// Pan / tilt as degrees from centre, for readouts.
export function panTiltDegrees(fx, pt) {
  return {
    pan: pt.pan == null ? null : Math.round((pt.pan - 0.5) * panRange(fx)),
    tilt: pt.tilt == null ? null : Math.round((pt.tilt - 0.5) * tiltRange(fx)),
  };
}

function norm(v) { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }
