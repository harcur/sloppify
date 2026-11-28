// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Lays panels out on fixed-size sheets, such as a cutting mat. Pure, no DOM.
//
// Sheet 1 keeps the drawing's own layout: of every position of the drawing
// on the sheet (and, with rotation allowed, the drawing turned 90°), the one
// that keeps the most panel area wins. Panels that don't fit are moved, one
// at a time and largest first, into the first free space on a sheet already
// in use, or else onto a new sheet, packed towards its top so the rest of
// the sheet stays one piece. A later sheet keeps the original layout too when
// a large enough piece of the remaining drawing fits on it.
//
// Free space is tracked on a grid. Every panel is drawn into it grown by half
// the spacing, so moved panels stay at least the spacing apart from each
// other and from panels that kept their place. All sizes are millimetres.

import { panelColour, PLAIN_FILL, ringsToPath } from './geometry.js';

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

// Quarter turns: (x, y) -> (-y, x) per turn.
const turn = (k) => [(x, y) => [x, y], (x, y) => [-y, x], (x, y) => [-x, -y], (x, y) => [y, -x]][k];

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
    // Square dilation, rows then columns.
    const t = new Uint8Array(w * h);
    for (let j = 0; j < h; j++) {
      let last = -Infinity;
      for (let i = 0; i < w; i++) if (g[j * w + i]) last = i; else if (i - last <= d) t[j * w + i] = 1;
      last = Infinity;
      for (let i = w - 1; i >= 0; i--) if (g[j * w + i]) { last = i; t[j * w + i] = 1; } else if (last - i <= d) t[j * w + i] = 1;
    }
    g = new Uint8Array(w * h);
    for (let i = 0; i < w; i++) {
      let last = -Infinity;
      for (let j = 0; j < h; j++) if (t[j * w + i]) { last = j; g[j * w + i] = 1; } else if (j - last <= d) g[j * w + i] = 1;
      last = Infinity;
      for (let j = h - 1; j >= 0; j--) if (t[j * w + i]) last = j; else if (last - j <= d) g[j * w + i] = 1;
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
  return { x0, y0, w, h, spans };
}

function makeSheet(cols, rows) {
  return { cols, rows, grid: new Uint8Array(cols * rows), pre: new Int32Array((cols + 1) * rows), parts: [] };
}

function fits(sheet, r, X, Y) {
  const { cols, pre } = sheet, stride = cols + 1;
  for (let k = 0; k < r.h; k++) {
    const s = r.spans[k], base = (Y + k) * stride + X;
    for (let n = 0; n < s.length; n += 2) if (pre[base + s[n + 1] + 1] - pre[base + s[n]] > 0) return false;
  }
  return true;
}

// Marks a raster on a sheet at frame cell (X, Y), clipped to the sheet.
function stamp(sheet, r, X, Y) {
  const { cols, rows, grid, pre } = sheet;
  for (let k = 0; k < r.h; k++) {
    const y = Y + k;
    if (y < 0 || y >= rows) continue;
    const s = r.spans[k];
    for (let n = 0; n < s.length; n += 2) for (let x = Math.max(0, X + s[n]); x <= Math.min(cols - 1, X + s[n + 1]); x++) grid[y * cols + x] = 1;
    let sum = 0;
    for (let x = 0; x < cols; x++) { pre[y * (cols + 1) + x] = sum; sum += grid[y * cols + x]; }
    pre[y * (cols + 1) + cols] = sum;
  }
}

// The top-most (then left-most) place a raster fits, up to (maxX, maxY), or null.
function firstFit(sheet, r, maxX, maxY) {
  for (let Y = 0; Y <= maxY && Y + r.h <= sheet.rows; Y++) for (let X = 0; X <= maxX && X + r.w <= sheet.cols; X++) if (fits(sheet, r, X, Y)) return { X, Y };
  return null;
}

// The position of the drawing on a sheet that keeps the most panel area.
function bestWindow(parts, Wu, Hu, turns) {
  let best = null;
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
    const e = 1e-6;
    for (const x of xs) {
      // Only parts that fit across this window can count.
      const across = [];
      for (let i = 0; i < parts.length; i++) if (boxes[i].minX >= x - e && boxes[i].maxX <= x + Wu + e) across.push(i);
      if (!across.length) continue;
      for (const y of ys) {
        let area = 0;
        for (const i of across) if (boxes[i].minY >= y - e && boxes[i].maxY <= y + Hu + e) area += parts[i].area;
        if (!best || area > best.area + e) best = { area, k, x, y, boxes };
      }
    }
  }
  if (!best) return null;
  const e = 1e-6;
  const kept = parts.filter((_, i) => {
    const b = best.boxes[i];
    return b.minX >= best.x - e && b.maxX <= best.x + Wu + e && b.minY >= best.y - e && b.maxY <= best.y + Hu + e;
  });
  return { ...best, kept };
}

/**
 * panels: [{ rings, area }] in millimetres.
 * sheet: { width, height, margin, spacing, rotate }.
 * Returns { sheets: [{ parts: [{ index, rings, moved }], used: { width, height } }], tooLarge: [index] }.
 */
export function layoutSheets(panels, { width, height, margin = 5, spacing = 2, rotate = true } = {}) {
  const Wu = width - 2 * margin, Hu = height - 2 * margin;
  if (!(Wu > 0 && Hu > 0)) return { sheets: [], tooLarge: panels.map((_, i) => i), error: 'sheet' };
  const c = Math.max(Math.min(Wu, Hu) / 250, 0.1);
  const d = Math.ceil(spacing / 2 / c - 1e-9);
  // The grid reaches d cells into the margin, so spacing never counts against the sheet edge.
  const gx = margin - d * c;
  const cols = Math.ceil(Wu / c) + 2 * d + 2, rows = Math.ceil(Hu / c) + 2 * d + 2;
  const turns = rotate ? [0, 1, 2, 3] : [0];

  const parts = panels.map((p, index) => ({ index, rings: p.rings, area: Math.abs(p.area), box: boundsOf([p.rings[0]]), cache: [] }));
  // A panel's raster for quarter turn k, in its own frame (top-left at its box).
  const shapeAt = (p, k) => {
    if (!p.cache[k]) {
      const rings = mapRings(p.rings, turn(k));
      const b = boundsOf([rings[0]]);
      p.cache[k] = { rings, b, r: rasterize(rings, c, d, b.minX, b.minY) };
    }
    return p.cache[k];
  };
  const e = 1e-9;
  const fitsEmpty = (p) => turns.some((k) => { const { b } = shapeAt(p, k); return b.maxX - b.minX <= Wu + e && b.maxY - b.minY <= Hu + e; });
  const tooLarge = parts.filter((p) => !fitsEmpty(p)).map((p) => p.index);
  let remaining = parts.filter(fitsEmpty);

  const sheets = [];
  const place = (sheet, p, rings, moved) => sheet.parts.push({ index: p.index, rings, moved });

  while (remaining.length) {
    const sheet = makeSheet(cols, rows);
    sheet.failed = new Set();
    sheets.push(sheet);
    // Keep the drawing's own layout where a large enough piece of it fits.
    const win = bestWindow(remaining, Wu, Hu, rotate ? [0, 1] : [0]);
    if (win && win.kept.length && (sheets.length === 1 || win.area >= 0.4 * Wu * Hu)) {
      const chunk = boundsOf(win.kept.map((p) => {
        const b = p.box;
        return win.k ? [-b.maxY, b.minX, -b.minY, b.maxX] : [b.minX, b.minY, b.maxX, b.maxY];
      }));
      const f = turn(win.k);
      const dx = margin - chunk.minX, dy = margin - chunk.minY;
      for (const p of win.kept) {
        const rings = mapRings(p.rings, (x, y) => { const [u, v] = f(x, y); return [u + dx, v + dy]; });
        place(sheet, p, rings, false);
        const r = rasterize(rings, c, d, gx, gx);
        stamp(sheet, r, r.x0, r.y0);
      }
      const keptSet = new Set(win.kept);
      remaining = remaining.filter((p) => !keptSet.has(p));
    }
    // Move the rest into free space, largest first, on the first sheet that has room.
    remaining.sort((a, b) => b.area - a.area);
    const left = [];
    for (const p of remaining) {
      let done = false;
      for (const s of sheets) {
        if (s.failed.has(p.index)) continue;
        let best = null;
        for (const k of turns) {
          const shape = shapeAt(p, k);
          const pos = firstFit(s, shape.r, Math.floor((Wu - (shape.b.maxX - shape.b.minX)) / c + e), Math.floor((Hu - (shape.b.maxY - shape.b.minY)) / c + e));
          if (pos && (!best || pos.Y + shape.r.h < best.pos.Y + best.shape.r.h || (pos.Y + shape.r.h === best.pos.Y + best.shape.r.h && pos.X < best.pos.X))) best = { pos, shape };
        }
        if (!best) { s.failed.add(p.index); continue; }
        const { pos, shape } = best;
        // The raster's first cell is the shape's box corner, less d cells.
        const dx = margin + pos.X * c - shape.b.minX, dy = margin + pos.Y * c - shape.b.minY;
        stamp(s, shape.r, pos.X, pos.Y);
        place(s, p, mapRings(shape.rings, (x, y) => [x + dx, y + dy]), true);
        done = true;
        break;
      }
      if (!done) left.push(p);
    }
    if (left.length === remaining.length && !sheet.parts.length) break;
    remaining = left;
  }

  return {
    sheets: sheets.map((s) => {
      const b = boundsOf(s.parts.map((p) => p.rings[0]));
      return { parts: s.parts, used: { width: Math.max(0, b.maxX), height: Math.max(0, b.maxY) } };
    }),
    tooLarge,
  };
}

const fmt = (v) => String(Number(v.toFixed(3)));

/**
 * One SVG, sized in millimetres, with the sheets side by side, one group per
 * sheet. outlines: also draw each sheet's edge (for previews, not cutting).
 * tooLarge panels go in a group of their own to the right, at full size.
 */
export function buildSheetsSvg(layout, panels, { width, height, fill = 'varied', outlines = false } = {}) {
  const gap = Math.max(width, height) * 0.08;
  const n = layout.sheets.length;
  let x = 0;
  const groups = layout.sheets.map((s, i) => {
    const ox = x;
    x += width + gap;
    const paths = s.parts.map((p) => {
      const rings = ox ? mapRings(p.rings, (u, v) => [u + ox, v]) : p.rings;
      return `<path id="panel-${p.index + 1}" fill="${fill === 'plain' ? PLAIN_FILL : panelColour(p.index)}" d="${ringsToPath(rings, 2)}"/>`;
    }).join('\n');
    const edge = outlines ? `<rect class="sheet-edge" x="${fmt(ox)}" y="0" width="${fmt(width)}" height="${fmt(height)}" fill="#ffffff" stroke="#8a8a8a" stroke-width="${fmt(Math.max(width, height) / 400)}"/>\n` : '';
    return `${edge}<g id="sheet-${i + 1}">\n${paths}\n</g>`;
  });
  let total = n ? n * width + (n - 1) * gap : 0;
  let tall = height;
  if (layout.tooLarge.length) {
    const rings = layout.tooLarge.map((i) => panels[i].rings);
    const b = boundsOf(rings.map((r) => r[0]));
    const ox = (n ? total + gap : 0) - b.minX, oy = -b.minY;
    const paths = layout.tooLarge.map((i, k) => `<path id="panel-${i + 1}" fill="${fill === 'plain' ? PLAIN_FILL : panelColour(i)}" d="${ringsToPath(mapRings(rings[k], (u, v) => [u + ox, v + oy]), 2)}"/>`).join('\n');
    groups.push(`<g id="too-large">\n${paths}\n</g>`);
    total = (n ? total + gap : 0) + (b.maxX - b.minX);
    tall = Math.max(tall, b.maxY - b.minY);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fmt(total)} ${fmt(tall)}" width="${fmt(total)}mm" height="${fmt(tall)}mm">\n<g fill-rule="evenodd" stroke="none">\n${groups.join('\n')}\n</g>\n</svg>\n`;
}
