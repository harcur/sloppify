// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

/**
 * The magnet: what the pen, the pencil and Cut can snap to, each with its
 * own switch, and where the symmetry's axes are. No DOM access, so it runs
 * under Node.
 */

import { wpi } from './net.js';

const TAU = 2 * Math.PI;

// The switches, in the order shown: points first, then lines, then
// directions.
export const SNAPS = ['nodes', 'crossings', 'mids', 'axisPoints', 'lines', 'axes', 'align', 'handles'];
export const SNAP_DEFAULTS = Object.fromEntries(SNAPS.map((k) => [k, true]));
export const cleanSnap = (o) => Object.fromEntries(SNAPS.map((k) => [k, typeof o?.[k] === 'boolean' ? o[k] : SNAP_DEFAULTS[k]]));

/**
 * The angles of the symmetry's axes, each a line straight up the lamp: with
 * mirror, the lines its copies mirror in (two to a repeat); without, the
 * lines between the repeats. None with no symmetry at all.
 */
export function axesOf(sym = {}) {
  const n = Math.max(1, sym.n | 0), count = sym.mirror ? 2 * n : n > 1 ? n : 0;
  return Array.from({ length: count }, (_, k) => (k * TAU) / count);
}

/**
 * Where the axes cross a net's lines (straight steps, see net.js flat),
 * between the lines' ends: [{ th, t, a, b, f }], f of the way from node a
 * to node b.
 */
export function axisCrossings(net, axes) {
  const out = [];
  for (const { a, b } of net.edges) {
    const A = net.nodes[a], B = net.nodes[b];
    if (A.t === B.t && (A.t === 0 || A.t === 1)) continue; // a rim: its axis ends are points already
    const d = wpi(B.th - A.th);
    if (Math.abs(d) < 1e-9) continue;
    for (const th of axes) {
      const f = wpi(th - A.th) / d;
      if (f > 1e-6 && f < 1 - 1e-6) out.push({ th, t: A.t + (B.t - A.t) * f, a, b, f });
    }
  }
  return out;
}

/**
 * The nearest point to (x, y) of a polyline on screen, its points [x, y] or
 * null where it's out of sight: { d, k, f } (f of the way along step k), or
 * null.
 */
export function nearestOn(line, x, y) {
  let best = null;
  for (let k = 0; k + 1 < line.length; k++) {
    const a = line[k], b = line[k + 1];
    if (!a || !b) continue;
    const ux = b[0] - a[0], uy = b[1] - a[1], l2 = ux * ux + uy * uy || 1;
    const f = Math.max(0, Math.min(1, ((x - a[0]) * ux + (y - a[1]) * uy) / l2));
    const d = Math.hypot(a[0] + ux * f - x, a[1] + uy * f - y);
    if (!best || d < best.d) best = { d, k, f };
  }
  return best;
}
