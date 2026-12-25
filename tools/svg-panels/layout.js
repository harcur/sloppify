// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Lays panels out on fixed-size sheets, such as a cutting mat. Pure, no DOM.
//
// Sheet 1 keeps the drawing's own layout: of every position of the drawing
// on the sheet (and, with rotation allowed, the drawing turned 90°), one that
// keeps the most panel area. Panels that don't fit are moved, one at a time,
// into the first free space on a sheet already in use, or else onto a new
// sheet, packed towards its top so the rest of the sheet stays one piece;
// with rotation allowed they may turn to any angle that helps. A later sheet
// can keep the original layout too when a large piece of the drawing fits.
// Several such layouts are tried and the one using the fewest sheets, then
// the least of its last sheet, wins.
//
// Free space is tracked on a grid. Every panel is drawn into it grown by half
// the spacing, so moved panels stay at least the spacing apart from each
// other and from panels that kept their place. All sizes are millimetres.

import { panelColour, PLAIN_FILL, GHOST_OPACITY, ringsToPath } from './geometry.js';
import { searchSync } from './search.js';

export const UNIT_MM = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: 25.4 / 96, '': 25.4 / 96 };

const NUM = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;

/** Millimetres per user unit of a drawing, from its root width and viewBox (CSS pixels when unknown). */
export function mmPerUnit(frame = {}) {
  const m = /^\s*(\d*\.?\d+(?:e[+-]?\d+)?)\s*([a-z]*)\s*$/i.exec(frame.width || '');
  const vb = (String(frame.viewBox || '').match(NUM) || []).map(Number);
  if (!m || !(m[2].toLowerCase() in UNIT_MM) || !(+m[1] > 0)) return UNIT_MM.px;
  const mm = +m[1] * UNIT_MM[m[2].toLowerCase()];
  return vb.length === 4 && vb[2] > 0 ? mm / vb[2] : UNIT_MM.px;
}

export function boundsOf(rings) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of rings) {
    for (let i = 0; i < r.length; i += 2) {
      if (r[i] < minX) minX = r[i]; if (r[i] > maxX) maxX = r[i];
      if (r[i + 1] < minY) minY = r[i + 1]; if (r[i + 1] > maxY) maxY = r[i + 1];
    }
  }
  return { minX, minY, maxX, maxY };
}

const mapRings = (rings, f) => rings.map((r) => {
  const out = new Array(r.length);
  for (let i = 0; i < r.length; i += 2) { const [x, y] = f(r[i], r[i + 1]); out[i] = x; out[i + 1] = y; }
  return out;
});

export function scaleRings(rings, s) { return mapRings(rings, (x, y) => [x * s, y * s]); }

// Cells a shape covers (fill by cell centre, plus every cell an edge passes
// through), grown by d cells. The frame's cell (0, 0) starts at (gx, gy).
// Returns { x0, y0, w, h, spans }: spans[row] = [a0, b0, a1, b1, ...] in
// raster columns, the raster's top-left cell being (x0, y0) in the frame.
export function rasterize(rings, c, d, gx = 0, gy = 0) {
  const b = boundsOf(rings);
  const x0 = Math.floor((b.minX - gx) / c) - d, y0 = Math.floor((b.minY - gy) / c) - d;
  const w = Math.floor((b.maxX - gx) / c) + d - x0 + 1, h = Math.floor((b.maxY - gy) / c) + d - y0 + 1;
  let g = new Uint8Array(w * h);
  const mark = (x, y) => {
    const i = Math.floor((x - gx) / c) - x0, j = Math.floor((y - gy) / c) - y0;
    if (i >= 0 && i < w && j >= 0 && j < h) g[j * w + i] = 1;
  };
  for (let j = 0; j < h; j++) {
    const y = gy + (y0 + j + 0.5) * c;
    const xs = [];
    for (const r of rings) {
      for (let i = 0, k = r.length - 2; i < r.length; k = i, i += 2) {
        const yi = r[i + 1], yk = r[k + 1];
        if ((yi > y) !== (yk > y)) xs.push(r[i] + ((r[k] - r[i]) * (y - yi)) / (yk - yi));
      }
    }
    xs.sort((p, q) => p - q);
    for (let n = 0; n + 1 < xs.length; n += 2) {
      const a = Math.max(0, Math.ceil((xs[n] - gx) / c - 0.5) - x0), z = Math.min(w - 1, Math.floor((xs[n + 1] - gx) / c - 0.5) - x0);
      for (let i = a; i <= z; i++) g[j * w + i] = 1;
    }
  }
  for (const r of rings) {
    for (let i = 0, k = r.length - 2; i < r.length; k = i, i += 2) {
      const steps = Math.ceil(Math.hypot(r[i] - r[k], r[i + 1] - r[k + 1]) / (c / 4)) + 1;
      for (let s = 0; s <= steps; s++) mark(r[k] + ((r[i] - r[k]) * s) / steps, r[k + 1] + ((r[i + 1] - r[k + 1]) * s) / steps);
    }
  }
  if (d > 0) {
    // Round dilation: every filled cell on an edge stamps a disk of radius d.
    const disk = [];
    for (let dy = -d; dy <= d; dy++) for (let dx = -d; dx <= d; dx++) if (dx * dx + dy * dy <= d * d + d) disk.push(dx, dy);
    const out = g.slice();
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        if (!g[j * w + i]) continue;
        if (i > 0 && i < w - 1 && j > 0 && j < h - 1 && g[j * w + i - 1] && g[j * w + i + 1] && g[(j - 1) * w + i] && g[(j + 1) * w + i]) continue;
        for (let n = 0; n < disk.length; n += 2) {
          const x = i + disk[n], y = j + disk[n + 1];
          if (x >= 0 && x < w && y >= 0 && y < h) out[y * w + x] = 1;
        }
      }
    }
    g = out;
  }
  // Edge cells and the side they face, for measuring contact: [i, j, di, dj, ...].
  const edge = [];
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      if (!g[j * w + i]) continue;
      if (i === 0 || !g[j * w + i - 1]) edge.push(i, j, -1, 0);
      if (i === w - 1 || !g[j * w + i + 1]) edge.push(i, j, 1, 0);
      if (j === 0 || !g[(j - 1) * w + i]) edge.push(i, j, 0, -1);
      if (j === h - 1 || !g[(j + 1) * w + i]) edge.push(i, j, 0, 1);
    }
  }
  const spans = [];
  for (let j = 0; j < h; j++) {
    const row = [];
    for (let i = 0; i < w; i++) {
      if (!g[j * w + i]) continue;
      let k = i;
      while (k + 1 < w && g[j * w + k + 1]) k++;
      row.push(i, k);
      i = k;
    }
    spans.push(row);
  }
  // For quick rejects: each row's longest span, the rows by it (longest
  // first, where a clash is most likely), and the cells covered.
  const longest = spans.map((row) => { let m = 0; for (let n = 0; n < row.length; n += 2) m = Math.max(m, row[n + 1] - row[n] + 1); return m; });
  const order = Int32Array.from(longest.map((_, j) => j).filter((j) => longest[j]).sort((a, b) => longest[b] - longest[a]));
  let cells = 0;
  for (let n = 0; n < g.length; n++) cells += g[n];
  // The widest single span, for finding where a raster may go along a row.
  let wide = 0, wideFrom = 0, wideTo = -1;
  spans.forEach((row, j) => { for (let n = 0; n < row.length; n += 2) if (row[n + 1] - row[n] > wideTo - wideFrom) { wide = j; wideFrom = row[n]; wideTo = row[n + 1]; } });
  return { x0, y0, w, h, spans, edge, longest, order, cells, wide, wideFrom, wideTo };
}

function makeSheet(cols, rows) {
  // box: the cells all placed panels span so far, [x0, y0, x1, y1), or null.
  // run: each row's longest free run of cells; runs: its free runs [first, last, ...];
  // taken: its cells in use; free: free cells in all.
  const run = new Int32Array(rows).fill(cols);
  const all = Int32Array.of(0, cols - 1);
  return { cols, rows, grid: new Uint8Array(cols * rows), pre: new Int32Array((cols + 1) * rows), run, runs: new Array(rows).fill(all), taken: new Int32Array(rows), free: cols * rows, parts: [], box: null };
}

function cloneSheet(s) {
  return { ...s, grid: s.grid.slice(), pre: s.pre.slice(), run: s.run.slice(), runs: s.runs.slice(), taken: s.taken.slice(), parts: s.parts.slice(), box: s.box && s.box.slice() };
}

// -1 when a raster fits at (X, Y); otherwise the next column worth trying on
// this row (past the occupied cell that blocked it).
function fits(sheet, r, X, Y) {
  const { cols, pre, grid } = sheet, stride = cols + 1, order = r.order;
  for (let o = 0; o < order.length; o++) {
    const k = order[o], s = r.spans[k], y = Y + k, base = y * stride + X;
    for (let n = 0; n < s.length; n += 2) {
      if (pre[base + s[n + 1] + 1] - pre[base + s[n]] > 0) {
        let x = X + s[n + 1];
        while (!grid[y * cols + x]) x--;
        return x - s[n] + 1;
      }
    }
  }
  return -1;
}

// Marks a raster on a sheet at frame cell (X, Y), clipped to the sheet.
function stamp(sheet, r, X, Y) {
  const { cols, rows, grid, pre } = sheet;
  const b = [Math.max(0, X), Math.max(0, Y), Math.min(cols, X + r.w), Math.min(rows, Y + r.h)];
  sheet.box = sheet.box ? [Math.min(sheet.box[0], b[0]), Math.min(sheet.box[1], b[1]), Math.max(sheet.box[2], b[2]), Math.max(sheet.box[3], b[3])] : b;
  for (let k = 0; k < r.h; k++) {
    const y = Y + k;
    if (y < 0 || y >= rows) continue;
    const s = r.spans[k];
    for (let n = 0; n < s.length; n += 2) for (let x = Math.max(0, X + s[n]); x <= Math.min(cols - 1, X + s[n + 1]); x++) grid[y * cols + x] = 1;
    let sum = 0, gap = 0, most = 0;
    const runs = [];
    for (let x = 0; x < cols; x++) {
      pre[y * (cols + 1) + x] = sum;
      const v = grid[y * cols + x];
      sum += v;
      if (v) { if (gap) runs.push(x - gap, x - 1); gap = 0; } else gap++;
      if (gap > most) most = gap;
    }
    if (gap) runs.push(cols - gap, cols - 1);
    sheet.runs[y] = Int32Array.from(runs);
    pre[y * (cols + 1) + cols] = sum;
    sheet.free -= sum - sheet.taken[y];
    sheet.taken[y] = sum;
    sheet.run[y] = most;
  }
}

// Whether a raster might fit somewhere on row Y: its widest rows each need a
// free run at least as long. A cheap test before the exact one.
function rowMayFit(sheet, r, Y) {
  const { run } = sheet, order = r.order, n = Math.min(4, order.length);
  for (let o = 0; o < n; o++) if (run[Y + order[o]] < r.longest[order[o]]) return false;
  return true;
}

// How much of a raster's edge touches something at (X, Y): placed panels, or
// the edge of the usable area (cells beyond [x0, x1] x [y0, y1]).
function contact(sheet, r, X, Y, x1, y1) {
  const { cols, grid } = sheet, e = r.edge;
  let n = 0;
  for (let k = 0; k < e.length; k += 4) {
    const x = X + e[k] + e[k + 2], y = Y + e[k + 1] + e[k + 3];
    if (x < 0 || y < 0 || x > x1 || y > y1 || grid[y * cols + x]) n++;
  }
  return n / (e.length / 4);
}

// The area all placed panels would span with this one added, as a share of
// the sheet: SVGnest's way of keeping parts together, so the free part of
// the sheet stays in one piece.
function boxGrowth(sheet, r, X, Y) {
  const b = sheet.box || [X, Y, X + r.w, Y + r.h];
  const w = Math.max(b[2], X + r.w) - Math.min(b[0], X), h = Math.max(b[3], Y + r.h) - Math.min(b[1], Y);
  return (w * h) / (sheet.cols * sheet.rows);
}

// The best placement among the left-most fit on every row, up to (maxX, maxY),
// or null. pull: [weight of touching other panels and the sheet edge, weight
// of staying near the top], or 'box' for the smallest span of all placed
// panels; ties go to the higher one. floor: the score to beat, from another
// angle of the same panel (with 'box', ties with it still count); rows that
// can't beat it aren't searched.
function bestFit(sheet, r, maxX, maxY, x1, y1, pull, floor = -Infinity) {
  let best = null;
  const box = pull === 'box', topOnly = !box && !pull[0];
  const area = sheet.cols * sheet.rows;
  if (sheet.free < r.cells) return null;
  for (let Y = 0; Y <= maxY && Y + r.h <= sheet.rows; Y++) {
    // Further down only makes the box taller, or the pull to the top weaker:
    // stop once nothing further down can beat the best.
    if (box) {
      if (sheet.box && Y >= sheet.box[1]) {
        const b = sheet.box;
        const low = (b[2] - b[0]) * (Math.max(b[3], Y + r.h) - b[1]) / area;
        if (best ? low >= -best.score - 1e-12 : low > -floor + 1e-9) break;
      }
    } else if (pull[0] - ((Y + r.h) / sheet.rows) * pull[1] <= (best ? best.score : floor) + 1e-9) break;
    if (!rowMayFit(sheet, r, Y)) continue;
    // Only where the raster's widest row lies in one free run of its row.
    const runs = sheet.runs[Y + r.wide], a = r.wideFrom, z = r.wideTo;
    for (let X = 0, n = 0; X <= maxX && X + r.w <= sheet.cols;) {
      while (n < runs.length && runs[n + 1] - z < X) n += 2;
      if (n >= runs.length) break;
      if (runs[n] - a > X) { X = runs[n] - a; continue; }
      const next = fits(sheet, r, X, Y);
      if (next < 0) {
        const score = box ? -boxGrowth(sheet, r, X, Y) : (pull[0] ? contact(sheet, r, X, Y, x1, y1) * pull[0] : 0) - ((Y + r.h) / sheet.rows) * pull[1];
        if (best ? score > best.score + 1e-9 : box ? score >= floor - 1e-9 : score > floor + 1e-9) best = { X, Y, score };
        break;
      }
      X = Math.max(X + 1, next);
    }
    // Top-most first: the first row that fits is the best there is.
    if (topOnly && best) break;
  }
  return best;
}

// Angles worth trying for a panel: quarter turns of the angles at which its
// convex hull is most compact (an edge lying flat), and of no turn at all.
function orientations(ring, rotate) {
  if (!rotate) return [0];
  const pts = [];
  for (let i = 0; i < ring.length; i += 2) pts.push([ring[i], ring[i + 1]]);
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of pts) { while (lower.length > 1 && cross(lower.at(-2), lower.at(-1), p) <= 0) lower.pop(); lower.push(p); }
  for (const p of pts.reverse()) { while (upper.length > 1 && cross(upper.at(-2), upper.at(-1), p) <= 0) upper.pop(); upper.push(p); }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  const boxArea = (a) => {
    const c = Math.cos(a), s = Math.sin(a);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [x, y] of hull) { const u = x * c - y * s, v = x * s + y * c; x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v); }
    return (x1 - x0) * (y1 - y0);
  };
  const quarter = Math.PI / 2;
  const cands = hull.map((p, i) => {
    const q = hull[(i + 1) % hull.length];
    let a = -Math.atan2(q[1] - p[1], q[0] - p[0]);
    a = ((a % quarter) + quarter) % quarter;
    return { a, area: boxArea(a) };
  }).sort((x, y) => x.area - y.area);
  const bases = [0];
  for (const { a } of cands) {
    if (bases.length >= 3) break;
    if (bases.every((b) => Math.min(Math.abs(a - b), quarter - Math.abs(a - b)) > 0.05)) bases.push(a);
  }
  return bases.flatMap((b) => [0, 1, 2, 3].map((k) => b + k * quarter));
}

// Positions of the drawing on a sheet that keep the most panel area, best
// first, at most n with different panels kept.
function bestWindows(parts, Wu, Hu, turns, n = 1) {
  const found = [];
  const e = 1e-6;
  for (const k of turns) {
    const boxes = parts.map((p) => {
      const b = p.box;
      return k ? { minX: -b.maxY, maxX: -b.minY, minY: b.minX, maxY: b.maxX } : b;
    });
    const pick = (vals) => {
      const u = [...new Set(vals.map((v) => Math.round(v * 1000) / 1000))].sort((a, b) => a - b);
      if (u.length <= 160) return u;
      return Array.from({ length: 160 }, (_, i) => u[Math.round((i * (u.length - 1)) / 159)]);
    };
    const xs = pick(boxes.flatMap((b) => [b.minX, b.maxX - Wu]));
    const ys = pick(boxes.flatMap((b) => [b.minY, b.maxY - Hu]));
    for (const x of xs) {
      // Only parts that fit across this window can count.
      const across = [];
      for (let i = 0; i < parts.length; i++) if (boxes[i].minX >= x - e && boxes[i].maxX <= x + Wu + e) across.push(i);
      if (!across.length) continue;
      for (const y of ys) {
        const kept = [];
        let area = 0;
        for (const i of across) if (boxes[i].minY >= y - e && boxes[i].maxY <= y + Hu + e) { area += parts[i].area; kept.push(i); }
        if (area > 0) found.push({ area, k, kept });
      }
    }
  }
  found.sort((a, b) => b.area - a.area);
  const out = [], seen = new Set();
  for (const w of found) {
    const key = `${w.k}:${w.kept.join(',')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...w, kept: w.kept.map((i) => parts[i]) });
    if (out.length >= n) break;
  }
  return out;
}

// Placement styles: nestle against neighbours with a pull towards the top,
// top-most first (the fastest), or keep everything placed in the smallest box
// (as SVGnest does).
const PULLS = { top: [0, 1], nestle: [1, 0.5], box: 'box' };

/**
 * Everything needed to lay out one set of panels on sheets, many times over.
 * panels: [{ rings, area }] in millimetres.
 * sheet: { width, height, margin, spacing, rotate }. With rotate, panels may
 * turn to any angle that helps.
 * Returns { tooLarge, info, run }. info describes the choices an attempt can
 * make: { count, windows, angles: [angles per panel], orders: [panel order] }.
 * run(attempt) lays out once and returns { sheets, score, last }. An attempt is
 * plain data, so it can be sent to another worker:
 *   order: placeable panels (0 .. count - 1) in the order to place them,
 *   later: whether later sheets may keep the original layout,
 *   win: which of the best positions for sheet 1 (0 .. windows - 1),
 *   pull: 'top', 'box' or 'nestle',
 *   turn: null, or per panel an index into its angles to use (-1: any).
 * score: [sheets, panel area on the last sheet, area of the last sheet used],
 * lower is better. last: the panels moved onto the last sheet (0 .. count - 1).
 */
export function createPacker(panels, { width, height, margin = 5, spacing = 2, rotate = true } = {}) {
  const Wu = width - 2 * margin, Hu = height - 2 * margin;
  if (!(Wu > 0 && Hu > 0)) {
    return { tooLarge: panels.map((_, i) => i), error: 'sheet', info: { count: 0, windows: 0, angles: [], orders: [] }, run: () => ({ sheets: [], score: [0, 0] }) };
  }
  const c = Math.max(Math.min(Wu, Hu) / 400, 0.1);
  const d = Math.ceil(spacing / 2 / c - 1e-9);
  // The grid reaches d cells into the margin, so spacing never counts against the sheet edge.
  const gx = margin - d * c;
  const cols = Math.ceil(Wu / c) + 2 * d + 2, rows = Math.ceil(Hu / c) + 2 * d + 2;
  const e = 1e-9;
  // The last cells of the usable area, padding included; beyond them counts as the sheet edge.
  const edgeX = Math.floor(Wu / c) + 2 * d, edgeY = Math.floor(Hu / c) + 2 * d;

  const parts = panels.map((p, index) => {
    const box = boundsOf([p.rings[0]]);
    return { index, rings: p.rings, area: Math.abs(p.area), box, angles: orientations(p.rings[0], rotate), cache: new Map() };
  });
  // A panel turned by angle a, with its raster in its own frame (top-left at its box).
  const shapeAt = (p, a, raster = true) => {
    if (!p.cache.has(a)) {
      const cs = Math.cos(a), sn = Math.sin(a);
      const rings = a ? mapRings(p.rings, (x, y) => [x * cs - y * sn, x * sn + y * cs]) : p.rings;
      const b = boundsOf([rings[0]]);
      const w = b.maxX - b.minX, h = b.maxY - b.minY;
      p.cache.set(a, { rings, b, fits: w <= Wu + e && h <= Hu + e, r: null });
    }
    const shape = p.cache.get(a);
    if (raster && shape.fits && !shape.r) shape.r = rasterize(shape.rings, c, d, shape.b.minX, shape.b.minY);
    return shape;
  };
  const fitsEmpty = (p) => {
    if (p.angles.some((a) => shapeAt(p, a).fits)) return true;
    if (!rotate) return false;
    // Too long for the compact angles: look for a slant that fits, such as the diagonal.
    for (let deg = 2.5; deg < 90; deg += 2.5) {
      const a = (deg * Math.PI) / 180;
      if (shapeAt(p, a).fits) { p.angles = [a, a + Math.PI / 2, a + Math.PI, a + 1.5 * Math.PI]; return true; }
      p.cache.delete(a);
    }
    return false;
  };
  const fitting = parts.map(fitsEmpty);
  // Angles in steps of 15° not among a panel's own, that fit a sheet.
  const STEP = Math.PI / 12;
  const fineAngles = (p) => {
    if (!p.fine) {
      p.fine = [];
      for (let i = 0; i < 24; i++) {
        const a = i * STEP;
        if (p.angles.some((b) => Math.abs(b - a) < 1e-3)) continue;
        if (shapeAt(p, a, false).fits) p.fine.push(a); else p.cache.delete(a);
      }
    }
    return p.fine;
  };
  const tooLarge = parts.filter((_, i) => !fitting[i]).map((p) => p.index);
  const placeable = parts.filter((_, i) => fitting[i]);
  placeable.forEach((p, k) => { p.k = k; });
  const kOf = new Map(placeable.map((p) => [p.index, p.k]));
  const areaOf = new Map(placeable.map((p) => [p.index, p.area]));
  const firstWindows = bestWindows(placeable, Wu, Hu, rotate ? [0, 1] : [0], 3);
  // Panels kept in their layout, moved and rastered, and sheet 1 with them on it.
  const keptCache = new Map(), firstSheets = new Map();

  // One layout, for one attempt.
  const run = ({ order, later = false, win = 0, pull = 'top', turn = null }) => {
    const rank = new Int32Array(placeable.length);
    order.forEach((k, i) => { rank[k] = i; });
    const byRank = (a, b) => rank[a.k] - rank[b.k];
    const style = PULLS[pull] || PULLS.top;
    const firstWindow = firstWindows[win] || firstWindows[0];
    const sheets = [];
    let remaining = placeable;
    const keep = (sheet, w) => {
      const chunk = boundsOf(w.kept.map((p) => {
        const b = p.box;
        return w.k ? [-b.maxY, b.minX, -b.minY, b.maxX] : [b.minX, b.minY, b.maxX, b.maxY];
      }));
      const dx = margin - chunk.minX, dy = margin - chunk.minY;
      for (const p of w.kept) {
        const key = `${p.k}|${w.k}|${dx}|${dy}`;
        if (!keptCache.has(key)) {
          const rings = mapRings(p.rings, w.k ? (x, y) => [-y + dx, x + dy] : (x, y) => [x + dx, y + dy]);
          keptCache.set(key, { rings, r: rasterize(rings, c, d, gx, gx) });
        }
        const { rings, r } = keptCache.get(key);
        sheet.parts.push({ index: p.index, rings, moved: false });
        stamp(sheet, r, r.x0, r.y0);
      }
      const kept = new Set(w.kept);
      remaining = remaining.filter((p) => !kept.has(p));
    };
    // The angles to try for a panel: the one this attempt asks for, if it fits, or all.
    const anglesOf = (p) => {
      const forced = turn && turn[p.k] >= 0 ? p.angles[turn[p.k]] : undefined;
      return forced !== undefined && shapeAt(p, forced).fits ? [forced] : p.angles;
    };
    // Places a panel on a sheet at the best of these angles; false if none fits.
    const place = (s, p, list) => {
      let best = null;
      for (const a of list) {
        const shape = shapeAt(p, a);
        if (!shape.fits) continue;
        const pos = bestFit(s, shape.r, Math.floor((Wu - (shape.b.maxX - shape.b.minX)) / c + e), Math.floor((Hu - (shape.b.maxY - shape.b.minY)) / c + e), edgeX, edgeY, style, best ? best.pos.score : -Infinity);
        if (pos && (!best || pos.score > best.pos.score + 1e-9 || (pos.score > best.pos.score - 1e-9 && pos.Y + shape.r.h < best.pos.Y + best.shape.r.h))) best = { pos, shape };
      }
      if (!best) return false;
      const { pos, shape } = best;
      const dx = margin + pos.X * c - shape.b.minX, dy = margin + pos.Y * c - shape.b.minY;
      stamp(s, shape.r, pos.X, pos.Y);
      s.parts.push({ index: p.index, rings: mapRings(shape.rings, (x, y) => [x + dx, y + dy]), moved: true });
      return true;
    };
    while (remaining.length) {
      const first = !sheets.length;
      const ready = first && firstSheets.get(win);
      const sheet = ready ? cloneSheet(ready.sheet) : makeSheet(cols, rows);
      sheet.failed = new Set();
      sheet.failedFine = new Set();
      sheets.push(sheet);
      if (ready) remaining = ready.remaining;
      else {
        // Keep the drawing's own layout where a large enough piece of it fits.
        const w = first ? firstWindow : later ? bestWindows(remaining, Wu, Hu, rotate ? [0, 1] : [0])[0] : null;
        if (w && w.kept.length && (first || w.area >= 0.4 * Wu * Hu)) keep(sheet, w);
        if (first) firstSheets.set(win, { sheet: cloneSheet(sheet), remaining });
      }
      // Move the rest into free space, on the first sheet that has room.
      remaining = [...remaining].sort(byRank);
      const left = [];
      for (const p of remaining) {
        let done = false;
        for (const s of sheets) {
          if (s.failed.has(p.index)) continue;
          if (place(s, p, anglesOf(p))) { done = true; break; }
          s.failed.add(p.index);
        }
        // Before it goes to a new sheet: any angle in steps of 15°, into the gaps left.
        if (!done && rotate) {
          const fine = fineAngles(p);
          for (const s of sheets) {
            if (s.failedFine.has(p.index)) continue;
            if (place(s, p, fine)) { done = true; break; }
            s.failedFine.add(p.index);
          }
        }
        if (!done) left.push(p);
      }
      if (left.length === remaining.length && !sheet.parts.length) break;
      remaining = left;
    }
    const out = sheets.map((s) => {
      const b = boundsOf(s.parts.map((p) => p.rings[0]));
      return { parts: s.parts.map((p) => ({ ...p })), used: { width: Math.max(0, b.maxX), height: Math.max(0, b.maxY) } };
    });
    const last = out.at(-1), lastSheet = sheets.at(-1);
    const moved = lastSheet ? lastSheet.parts.filter((q) => q.moved).map((q) => kOf.get(q.index)) : [];
    const spill = lastSheet ? lastSheet.parts.reduce((a, q) => a + areaOf.get(q.index), 0) : 0;
    return { sheets: out, score: [out.length, spill, last ? last.used.width * last.used.height : 0], last: moved };
  };

  // Three packing orders to start from: largest area, longest side, largest box.
  const side = (p) => Math.max(p.box.maxX - p.box.minX, p.box.maxY - p.box.minY);
  const boxArea = (p) => (p.box.maxX - p.box.minX) * (p.box.maxY - p.box.minY);
  const orders = [(p) => p.area, side, boxArea].map((f) => [...placeable].sort((a, b) => f(b) - f(a)).map((p) => p.k));
  const info = { count: placeable.length, windows: firstWindows.length, angles: placeable.map((p) => p.angles.length), orders };
  return { tooLarge, info, run };
}

/**
 * Lays panels out on sheets in this thread: the search in search.js, for
 * about budget milliseconds. See createPacker for panels and the sheet.
 * Returns { sheets: [{ parts: [{ index, rings, moved }], used: { width, height } }], tooLarge: [index] }.
 */
export function layoutSheets(panels, { budget = 2000, seed = 1, ...sheet } = {}) {
  const packer = createPacker(panels, sheet);
  if (packer.error) return { sheets: [], tooLarge: packer.tooLarge, error: packer.error };
  const best = searchSync(packer, budget, seed);
  return { sheets: best ? best.sheets : [], tooLarge: packer.tooLarge };
}

const fmt = (v) => String(Number(v.toFixed(3)));

/**
 * The sheets of one layout side by side, as SVG markup moved down by oy.
 * Group ids are `${prefix}sheet-N`; panels larger than a sheet go in
 * `${prefix}too-large` to the right, at full size. outlines: also draw each
 * sheet's edge (for previews, not cutting). fillOf(i) overrides fill.
 * label: with outlines, a caption under each sheet ({n} is its number,
 * counting from first).
 * Returns { markup, width, height }.
 */
export function sheetsMarkup(layout, panels, { width, height, fill = 'varied', fillOf = null, outlines = false, ox: x0 = 0, oy = 0, prefix = '', label = '', first = 1, only = null, ghost = false, groupOf = null } = {}) {
  const gap = Math.max(width, height) * 0.08;
  const colour = (i) => (fillOf ? fillOf(i) : fill === 'plain' ? PLAIN_FILL : panelColour(i));
  const n = layout.sheets.length;
  // Panels drawn in full, panels drawn faint (with ghost), and the rest left out.
  const kind = (i) => (!only || only.has(i) ? 'full' : ghost ? 'faint' : null);
  const draw = (items, groupId) => {
    const faint = items.filter((it) => kind(it.i) === 'faint').map((it) => `<path fill="${colour(it.i)}" fill-opacity="${GHOST_OPACITY}" d="${ringsToPath(it.rings, 2)}"/>`);
    const full = items.filter((it) => kind(it.i) === 'full');
    const path = (it) => `<path id="${prefix}panel-${it.i + 1}" fill="${colour(it.i)}" d="${ringsToPath(it.rings, 2)}"/>`;
    let body;
    if (groupOf) {
      const byGroup = new Map();
      for (const it of full) { const g = groupOf(it.i); if (!byGroup.has(g)) byGroup.set(g, []); byGroup.get(g).push(it); }
      body = [...byGroup].sort((a, b) => (a[0] || Infinity) - (b[0] || Infinity)).map(([g, list]) => `<g id="${groupId}-colour-${g}">\n${list.map(path).join('\n')}\n</g>`);
    } else body = full.map(path);
    return [...faint, ...body].join('\n');
  };
  const groups = layout.sheets.map((s, i) => {
    const ox = x0 + i * (width + gap);
    const items = s.parts.map((p) => ({ i: p.index, rings: ox || oy ? mapRings(p.rings, (u, v) => [u + ox, v + oy]) : p.rings }));
    const fs = Math.max(width, height) * 0.06;
    const caption = outlines && label ? `<text x="${fmt(ox + width / 2)}" y="${fmt(oy + height + fs * 1.1)}" font-size="${fmt(fs)}" font-family="system-ui, sans-serif" text-anchor="middle" fill="#5a5a5a">${String(label).replace('{n}', first + i).replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>\n` : '';
    const edge = outlines ? `${caption}<rect class="sheet-edge" x="${fmt(ox)}" y="${fmt(oy)}" width="${fmt(width)}" height="${fmt(height)}" fill="#ffffff" stroke="#8a8a8a" stroke-width="${fmt(Math.max(width, height) / 400)}"/>\n` : '';
    const id = `${prefix}sheet-${i + 1}`;
    return `${edge}<g id="${id}">\n${draw(items, id)}\n</g>`;
  });
  let total = n ? n * width + (n - 1) * gap : 0;
  let tall = n ? height + (outlines && label ? Math.max(width, height) * 0.06 * 1.5 : 0) : 0;
  const large = layout.tooLarge.filter((i) => kind(i));
  if (large.length) {
    const rings = large.map((i) => panels[i].rings);
    const b = boundsOf(rings.map((r) => r[0]));
    const dx = x0 + (n ? total + gap : 0) - b.minX, dy = oy - b.minY;
    const items = large.map((i, k) => ({ i, rings: mapRings(rings[k], (u, v) => [u + dx, v + dy]) }));
    groups.push(`<g id="${prefix}too-large">\n${draw(items, `${prefix}too-large`)}\n</g>`);
    total = (n ? total + gap : 0) + (b.maxX - b.minX);
    tall = Math.max(tall, b.maxY - b.minY);
  }
  return { markup: groups.join('\n'), width: total, height: tall };
}

const svgMm = (w, h, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fmt(w)} ${fmt(h)}" width="${fmt(w)}mm" height="${fmt(h)}mm">\n<g fill-rule="evenodd" stroke="none">\n${body}\n</g>\n</svg>\n`;

/** One SVG, sized in millimetres, with the sheets side by side, one group per sheet. */
export function buildSheetsSvg(layout, panels, opts = {}) {
  const { markup, width, height } = sheetsMarkup(layout, panels, opts);
  return svgMm(width, height, markup);
}

/**
 * Several layouts, one row of sheets each, stacked top to bottom: one group
 * per row (colour-<id>), holding its sheets (colour-<id>-sheet-N).
 * rows: [{ id, layout }].
 */
export function buildRowsSvg(rows, panels, opts = {}) {
  const gap = Math.max(opts.width, opts.height) * 0.16;
  let oy = 0, wide = 0, first = 1;
  const parts = rows.map(({ id, layout }) => {
    // Sheets are numbered through all rows.
    const m = sheetsMarkup(layout, panels, { ...opts, oy, prefix: `colour-${id}-`, first });
    first += layout.sheets.length;
    const out = `<g id="colour-${id}">\n${m.markup}\n</g>`;
    wide = Math.max(wide, m.width);
    oy += m.height + gap;
    return out;
  });
  return svgMm(wide, Math.max(0, oy - gap), parts.join('\n'));
}

/**
 * Every sheet of several layouts together in one grid, numbered through
 * them all, for previews: rows of sheets as close to 16:10 as they go, then
 * any panels too large for a sheet underneath. rows: [{ id, layout }].
 */
export function buildGridSvg(rows, panels, opts = {}) {
  const { width, height } = opts;
  const gap = Math.max(width, height) * 0.08;
  const labelH = opts.outlines && opts.label ? Math.max(width, height) * 0.06 * 1.5 : 0;
  const cells = [];
  let n = 1;
  for (const { id, layout } of rows) for (const s of layout.sheets) cells.push({ id, s, n: n++ });
  const count = cells.length;
  let cols = 1;
  for (let c = 1; c <= count; c++) {
    const aspect = (c * (width + gap)) / (Math.ceil(count / c) * (height + labelH + gap));
    if (Math.abs(Math.log(aspect / 1.6)) < Math.abs(Math.log(((cols * (width + gap)) / (Math.ceil(count / cols) * (height + labelH + gap))) / 1.6))) cols = c;
  }
  const parts = cells.map(({ id, s, n: num }, i) => {
    const ox = (i % cols) * (width + gap), oy = Math.floor(i / cols) * (height + labelH + gap);
    return sheetsMarkup({ sheets: [s], tooLarge: [] }, panels, { ...opts, ox, oy, first: num, prefix: `colour-${id}-` }).markup;
  });
  let wide = count ? cols * (width + gap) - gap : 0;
  let tall = count ? Math.ceil(count / cols) * (height + labelH + gap) - gap : 0;
  const tooLarge = rows.flatMap(({ layout }) => layout.tooLarge);
  if (tooLarge.length) {
    const oy = count ? tall + gap * 2 : 0;
    const m = sheetsMarkup({ sheets: [], tooLarge }, panels, { ...opts, oy, prefix: 'all-' });
    parts.push(m.markup);
    wide = Math.max(wide, m.width);
    tall = oy + m.height;
  }
  return svgMm(wide, tall, parts.join('\n'));
}
