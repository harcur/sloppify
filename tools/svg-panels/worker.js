// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Runs the panel search off the main thread.
// In: { id, items: [{ d, m, stroke, fill }], frame, gap, fill }. Out: { id, svg, count } or { id, error }.
import { flattenPath, applyMatrix, scaleOf, panelize, diagonal, buildSvg } from './geometry.js';

const GAPS = { off: 0, small: 0.002, medium: 0.006, large: 0.015 };

// Shapes in the root's coordinate system, stroke widths scaled with them.
function shapes(items, tol) {
  return items.map(({ d, m, stroke, fill }) => ({
    lines: flattenPath(d, tol / scaleOf(m)).map((l) => ({ pts: applyMatrix(l.pts, m), closed: l.closed })),
    stroke: stroke && { ...stroke, width: stroke.width * (stroke.fixed ? 1 : scaleOf(m)) },
    fill,
  }));
}

self.onmessage = ({ data }) => {
  const { id, items, frame, gap, fill } = data;
  try {
    const size = diagonal(shapes(items, Infinity).flatMap((s) => s.lines.map((l) => l.pts)));
    const tol = (size || 1) / 4000;
    const { panels } = panelize(shapes(items, tol), { gap: (GAPS[gap] ?? GAPS.small) * size, tol });
    self.postMessage({ id, svg: buildSvg(panels, { frame, fill, size }), count: panels.length });
  } catch {
    self.postMessage({ id, error: true });
  }
};
