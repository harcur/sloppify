// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Poster geometry. No DOM access. All lengths are millimetres, measured from
// the top left. The "window" is the printable part of a sheet, inside its
// margins. Neighbouring windows share a strip as wide as the overlap, so the
// next window starts one "step" (window minus overlap) further on.

export const MM_PER_PT = 25.4 / 72;
export const MAX_SIDE = 12; // most sheets in one direction
export const MAX_MARGIN = 30;
export const MAX_OVERLAP = 50;
const EPS = 0.01;

export const PAPERS = {
  a5: { w: 148, h: 210 },
  a4: { w: 210, h: 297 },
  a3: { w: 297, h: 420 },
  letter: { w: 215.9, h: 279.4 },
  legal: { w: 215.9, h: 355.6 },
  tabloid: { w: 279.4, h: 431.8 },
};

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function sheetSpec({ paper, landscape, margin, overlap }) {
  const p = PAPERS[paper];
  const pw = landscape ? p.h : p.w;
  const ph = landscape ? p.w : p.h;
  const w = pw - 2 * margin;
  const h = ph - 2 * margin;
  return { pw, ph, margin, overlap, w, h, sx: w - overlap, sy: h - overlap };
}

// Scale at which the page exactly fills n sheets along one axis.
export function fillScale(page, sheet, axis, n) {
  return axis === 'cols'
    ? (n * sheet.sx + sheet.overlap) / page.w
    : (n * sheet.sy + sheet.overlap) / page.h;
}

export function scaleRange(page, sheet) {
  const max = Math.min(fillScale(page, sheet, 'cols', MAX_SIDE), fillScale(page, sheet, 'rows', MAX_SIDE));
  const one = Math.min(fillScale(page, sheet, 'cols', 1), fillScale(page, sheet, 'rows', 1));
  return { min: Math.min(1, one, max) / 2, max };
}

const count = (length, step, overlap) => Math.max(1, Math.ceil((length - overlap - EPS) / step));

// alignX and alignY (0 to 1) place the poster within the unused paper.
export function layout(page, sheet, { scale, alignX = 0.5, alignY = 0.5 }) {
  const w = page.w * scale;
  const h = page.h * scale;
  const cols = count(w, sheet.sx, sheet.overlap);
  const rows = count(h, sheet.sy, sheet.overlap);
  const gridW = cols * sheet.sx + sheet.overlap;
  const gridH = rows * sheet.sy + sheet.overlap;
  const slackX = Math.max(0, gridW - w);
  const slackY = Math.max(0, gridH - h);
  return { sheet, w, h, cols, rows, gridW, gridH, slackX, slackY, x: slackX * alignX, y: slackY * alignY };
}

export const sheetLabel = (row, col) => `${String.fromCharCode(65 + row)}${col + 1}`;
export const sheetKey = (row, col) => `${row},${col}`;

// What gets drawn on one sheet besides the poster, in sheet coordinates.
// Ticks in the margins show where to trim the left and top edges. Dashed
// lines show where the next sheet's trimmed edge goes; it then covers them.
export function sheetMarks(lay, row, col, skipped = new Set()) {
  const { pw, ph, margin: m, overlap, w, h, sx, sy } = lay.sheet;
  const lines = [];
  const len = Math.min(5, m - 1);
  if (len >= 1) {
    const near = m - 1 - len;
    if (col > 0) {
      lines.push({ x1: m, y1: near, x2: m, y2: near + len }, { x1: m, y1: ph - near - len, x2: m, y2: ph - near });
    }
    if (row > 0) {
      lines.push({ x1: near, y1: m, x2: near + len, y2: m }, { x1: pw - near - len, y1: m, x2: pw - near, y2: m });
    }
  }
  if (overlap > 0) {
    const shift = 0.2; // keeps the whole line under the next sheet
    if (col < lay.cols - 1 && !skipped.has(sheetKey(row, col + 1))) {
      lines.push({ x1: m + sx + shift, y1: m, x2: m + sx + shift, y2: m + h, dash: true });
    }
    if (row < lay.rows - 1 && !skipped.has(sheetKey(row + 1, col))) {
      lines.push({ x1: m, y1: m + sy + shift, x2: m + w, y2: m + sy + shift, dash: true });
    }
  }
  return lines;
}

// Label size and baseline in the bottom margin, or null when there's no room.
export function labelSpot({ margin, ph }) {
  if (margin < 4) return null;
  const size = Math.min(4, margin - 2);
  return { x: margin + 4, y: ph - margin + 1 + size * 0.75, size };
}

// Reads a typed number, with either a point or a comma. NaN when it isn't one.
export function parseNumber(text) {
  const s = String(text).trim().replace(',', '.');
  return /^(\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) : NaN;
}

// Slider positions are 0 to 1 on a logarithmic scale, so each step feels even.
export const toSlider = (scale, { min, max }) => Math.log(scale / min) / Math.log(max / min);
export const fromSlider = (pos, { min, max }) => min * (max / min) ** pos;

// Pulls a dragged scale to the nearest whole number of sheets, or to 100%.
export function snapScale(scale, page, sheet, range, pull = 0.012) {
  const stops = [{ scale: 1, fit: null }];
  for (const axis of ['cols', 'rows']) {
    for (let n = 1; n <= MAX_SIDE; n++) stops.push({ scale: fillScale(page, sheet, axis, n), fit: { axis, n } });
  }
  let best = { scale, fit: null };
  let bestGap = pull * Math.log(range.max / range.min);
  for (const s of stops) {
    if (s.scale < range.min || s.scale > range.max * 1.000001) continue;
    const gap = Math.abs(Math.log(s.scale / scale));
    if (gap < bestGap) { best = s; bestGap = gap; }
  }
  return best;
}

const flag = (v, d) => (typeof v === 'boolean' ? v : d);
const within = (v, max, d) => (Number.isFinite(v) ? clamp(v, 0, max) : d);

export function readSettings(saved, inches = false) {
  const s = saved && typeof saved === 'object' ? saved : {};
  return {
    paper: Object.hasOwn(PAPERS, s.paper) ? s.paper : inches ? 'letter' : 'a4',
    unit: ['cm', 'in'].includes(s.unit) ? s.unit : inches ? 'in' : 'cm',
    margin: within(s.margin, MAX_MARGIN, 10),
    overlap: within(s.overlap, MAX_OVERLAP, 10),
    marks: flag(s.marks, true),
    labels: flag(s.labels, true),
  };
}
