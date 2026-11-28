// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Runs the panel search off the main thread.
// In: { id, items: [{ d, m }], frame, gap, fill }. Out: { id, svg, count } or { id, error }.
import { flattenPath, applyMatrix, scaleOf, panelize, diagonal, buildSvg } from './geometry.js';

export const GAPS = { off: 0, small: 0.002, medium: 0.006, large: 0.015 };

function flatten(items, tol) {
  return items.flatMap(({ d, m }) => flattenPath(d, tol / scaleOf(m)).map((p) => applyMatrix(p, m)));
}

self.onmessage = ({ data }) => {
  const { id, items, frame, gap, fill } = data;
  try {
    const size = diagonal(flatten(items, Infinity));
    const lines = flatten(items, (size || 1) / 4000);
    const { panels } = panelize(lines, { gap: (GAPS[gap] ?? GAPS.small) * size });
    self.postMessage({ id, svg: buildSvg(panels, { frame, fill, size }), count: panels.length });
  } catch {
    self.postMessage({ id, error: true });
  }
};
