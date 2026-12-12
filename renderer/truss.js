// Truss pieces on the virtual stage, so the rig can look like the real venue.
// A truss sits at a height (its 2D y, like fixtures), a depth (z, 0 = back wall,
// 1 = front edge) and an x; it runs `len` metres, turned `rot` degrees from running
// across the stage. Towers stand on the floor and go up `h` metres.
import { stageSize, heightFrac } from './aim.js';

export const TRUSS_TYPES = {
  box: 'Box truss (30 cm)',
  tri: 'Triangle truss',
  pipe: 'Pipe / bar',
  tower: 'Tower (ground support)',
  circle: 'Circle truss',
};

let n = 0;
const tid = () => `tr${Date.now().toString(36)}${(n++).toString(36)}`;

export function newTruss(type, stage, at = {}) {
  const S = stageSize(stage);
  const base = { id: tid(), type, x: 0.5, y: 0.12, z: 0.45, len: Math.min(10, Math.round(S.w * 0.75)), rot: 0, size: type === 'pipe' ? 0.05 : 0.3, h: Math.round(S.h * 0.8 * 10) / 10 };
  if (type === 'tower') { base.len = 0; base.y = (stage.floor ?? 0.86); }
  if (type === 'circle') { base.len = 4; base.y = 0.2; base.z = 0.5; }
  return { ...base, ...at };
}

// "Goalpost": two towers with a box truss across the top.
export function goalpost(stage) {
  const S = stageSize(stage);
  const span = Math.min(S.w * 0.85, 10);
  const top = newTruss('box', stage, { len: span, z: 0.35 });
  const fl = stage.floor ?? 0.86;
  const h = (1 - top.y / fl) * S.h;
  const half = span / 2 / S.w;
  return [
    newTruss('tower', stage, { x: 0.5 - half, z: top.z, h, under: top.id }),
    newTruss('tower', stage, { x: 0.5 + half, z: top.z, h, under: top.id }),
    top,
  ];
}

// How tall a tower is: towers under a truss (a goalpost) reach up to it as it moves.
export function towerHeight(t, stage) {
  const u = t.under && Array.isArray(stage.trusses) ? stage.trusses.find((x) => x.id === t.under) : null;
  if (!u) return t.h;
  return heightFrac({ y: u.y }, stage) * stageSize(stage).h + (u.size || 0.3) / 2;
}

// Centre of a truss in metres.
export function trussCentre(t, stage) {
  const S = stageSize(stage);
  const y = t.type === 'tower' ? 0 : heightFrac({ y: t.y }, stage) * S.h;
  return [(t.x - 0.5) * S.w, y, t.z * S.d];
}

// Ends of a straight truss in metres (towers: bottom and top).
export function trussEnds(t, stage) {
  const c = trussCentre(t, stage);
  if (t.type === 'tower') return [c, [c[0], towerHeight(t, stage), c[2]]];
  const r = ((t.rot || 0) * Math.PI) / 180, half = (t.len || 0) / 2;
  return [[c[0] - Math.cos(r) * half, c[1], c[2] - Math.sin(r) * half], [c[0] + Math.cos(r) * half, c[1], c[2] + Math.sin(r) * half]];
}

// Where a fixture hung on this truss at stage x (metres) sits: its depth (metres), or null if off the end.
export function trussDepthAt(t, X, stage) {
  const c = trussCentre(t, stage);
  if (t.type === 'circle') {
    const r = (t.len || 4) / 2, dx = X - c[0];
    if (Math.abs(dx) > r) return null;
    return c[2] + Math.sqrt(r * r - dx * dx); // the front of the ring
  }
  if (t.type === 'tower') return Math.abs(X - c[0]) < 0.4 ? c[2] : null;
  const [a, b] = trussEnds(t, stage);
  const x0 = Math.min(a[0], b[0]) - 0.3, x1 = Math.max(a[0], b[0]) + 0.3;
  if (X < x0 || X > x1) return null;
  if (Math.abs(b[0] - a[0]) < 0.05) return c[2];
  return a[2] + ((X - a[0]) / (b[0] - a[0])) * (b[2] - a[2]);
}
