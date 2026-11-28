// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Runs the panel search and the sheet layout off the main thread.
// In: { id, sourceId, items: [{ d, m, stroke, fill }], frame, gap, fill, sheet }
//   sheet: null, or { width, height, margin, spacing, rotate, scale } in mm (scale: mm per drawing unit).
// Out: { id, svg, count, inkBox, panelBox, sheets } or { id, error }.
import { flattenPath, applyMatrix, scaleOf, panelize, diagonal, buildSvg } from './geometry.js';
import { layoutSheets, buildSheetsSvg, boundsOf, scaleRings } from './layout.js';

const GAPS = { off: 0, small: 0.002, medium: 0.006, large: 0.015 };

// Shapes in the root's coordinate system, stroke widths scaled with them.
function shapes(items, tol) {
  return items.map(({ d, m, stroke, fill }) => ({
    lines: flattenPath(d, tol / scaleOf(m)).map((l) => ({ pts: applyMatrix(l.pts, m), closed: l.closed })),
    stroke: stroke && { ...stroke, width: stroke.width * (stroke.fixed ? 1 : scaleOf(m)) },
    fill,
  }));
}

// Everything the drawing puts on the page, strokes at their full width.
function inkBounds(list) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of list) {
    const h = s.stroke ? s.stroke.width / 2 : 0;
    const b = boundsOf(s.lines.map((l) => l.pts));
    minX = Math.min(minX, b.minX - h); minY = Math.min(minY, b.minY - h);
    maxX = Math.max(maxX, b.maxX + h); maxY = Math.max(maxY, b.maxY + h);
  }
  return Number.isFinite(minX) ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY } : null;
}

let cache = null; // { key, panels, size, inkBox }

self.onmessage = ({ data }) => {
  const { id, sourceId, items, frame, gap, fill, sheet } = data;
  try {
    const key = `${sourceId}|${gap}`;
    if (!cache || cache.key !== key) {
      const size = diagonal(shapes(items, Infinity).flatMap((s) => s.lines.map((l) => l.pts)));
      const tol = (size || 1) / 4000;
      const list = shapes(items, tol);
      const { panels } = panelize(list, { gap: (GAPS[gap] ?? GAPS.small) * size, tol });
      cache = { key, panels, size, inkBox: inkBounds(list) };
    }
    const { panels, size, inkBox } = cache;
    const pb = boundsOf(panels.map((p) => p.rings[0]));
    const panelBox = Number.isFinite(pb.minX) ? { width: pb.maxX - pb.minX, height: pb.maxY - pb.minY } : null;
    const out = { id, svg: buildSvg(panels, { frame, fill, size }), count: panels.length, inkBox, panelBox, sheets: null };
    if (sheet && panels.length) {
      const mm = panels.map((p) => ({ rings: scaleRings(p.rings, sheet.scale), area: p.area * sheet.scale * sheet.scale }));
      const layout = layoutSheets(mm, sheet);
      out.sheets = {
        svg: buildSheetsSvg(layout, mm, { ...sheet, fill }),
        preview: buildSheetsSvg(layout, mm, { ...sheet, fill, outlines: true }),
        summary: layout.sheets.map((s) => ({ count: s.parts.length, moved: s.parts.filter((p) => p.moved).length, used: s.used })),
        tooLarge: layout.tooLarge.length,
      };
    }
    self.postMessage(out);
  } catch {
    self.postMessage({ id, error: true });
  }
};
