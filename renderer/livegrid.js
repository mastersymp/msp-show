// Live page button grid: every button has a cell (col, row) and a size (w, h) in cells.
// Buttons that touch (share an edge) take turns, like Lightkey: turning one on turns
// the others it touches (directly or through a chain) off.

export const cellsOf = (b) => {
  const out = [];
  for (let r = b.row; r < b.row + (b.h || 1); r++) for (let c = b.col; c < b.col + (b.w || 1); c++) out.push(`${c},${r}`);
  return out;
};

export function occupancy(buttons, exceptId) {
  const m = new Map();
  for (const b of buttons) if (b.id !== exceptId && b.col != null) for (const k of cellsOf(b)) m.set(k, b.id);
  return m;
}

// Can `b` sit at this place without overlapping another button or leaving the grid?
export function fits(buttons, id, col, row, w, h, cols) {
  if (col < 0 || row < 0 || w < 1 || h < 1 || col + w > cols) return false;
  const occ = occupancy(buttons, id);
  for (let r = row; r < row + h; r++) for (let c = col; c < col + w; c++) if (occ.has(`${c},${r}`)) return false;
  return true;
}

// First free place (reading order) for a w x h button.
export function firstFree(buttons, cols, w = 1, h = 1, exceptId) {
  w = Math.min(w, cols);
  for (let row = 0; row < 500; row++) for (let col = 0; col + w <= cols; col++) if (fits(buttons, exceptId, col, row, w, h, cols)) return { col, row };
  return { col: 0, row: 500 };
}

// Give every button a valid place (old shows have none; fewer columns can push some out).
export function layoutButtons(buttons, cols) {
  const placed = [];
  for (const b of buttons) {
    b.w = Math.max(1, Math.min(cols, Math.round(b.w || 1)));
    b.h = Math.max(1, Math.min(8, Math.round(b.h || 1)));
    if (b.col == null || b.row == null || !fits(placed, b.id, b.col, b.row, b.w, b.h, cols)) {
      const p = firstFree(placed, cols, b.w, b.h, b.id);
      b.col = p.col; b.row = p.row;
    }
    placed.push(b);
  }
  return buttons;
}

export const rowsUsed = (buttons) => buttons.reduce((m, b) => Math.max(m, (b.row ?? 0) + (b.h || 1)), 0);

// Do two buttons share an edge (not just a corner)?
export function touching(a, b) {
  const aw = a.w || 1, ah = a.h || 1, bw = b.w || 1, bh = b.h || 1;
  const rowsOverlap = a.row < b.row + bh && b.row < a.row + ah;
  const colsOverlap = a.col < b.col + bw && b.col < a.col + aw;
  return (rowsOverlap && (a.col + aw === b.col || b.col + bw === a.col)) || (colsOverlap && (a.row + ah === b.row || b.row + bh === a.row));
}

// Every button joined to `id` through touching buttons (not including itself). Flash buttons stay out of it.
export function clusterOf(buttons, id) {
  const start = buttons.find((b) => b.id === id);
  if (!start || start.mode === 'flash') return [];
  const seen = new Set([id]), queue = [start];
  while (queue.length) {
    const cur = queue.shift();
    for (const o of buttons) if (!seen.has(o.id) && o.mode !== 'flash' && o.col != null && touching(cur, o)) { seen.add(o.id); queue.push(o); }
  }
  seen.delete(id);
  return [...seen];
}
