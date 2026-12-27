// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// From a drawing to panels: which parts of the shade its lines leave open,
// and filling those with a layout that stops at the drawing.

import { wrap, shapeArea } from './shape.js';
import * as N from './net.js';
import { layoutNet } from './convert.js';

const onRim = (net, e) => net.nodes[e.a].rim >= 0 && net.nodes[e.a].rim === net.nodes[e.b].rim;
/** Whether there is nothing on the lamp but its rims. */
export const isBlank = (net) => net.edges.every((e) => onRim(net, e));
const inside = (f, q) => {
  const P = f.pts, x = P[0][0] + N.wpi(q.th - P[0][0]);
  // (A piece can reach more than half way round: tried a turn either way too.)
  return [x, x - 2 * Math.PI, x + 2 * Math.PI].some((X) => {
    let on = false;
    for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
      if ((P[i][1] > q.t) !== (P[j][1] > q.t) && X < ((P[j][0] - P[i][0]) * (q.t - P[i][1])) / (P[j][1] - P[i][1]) + P[i][0]) on = !on;
    }
    return on;
  });
};

/**
 * How much of the shade is in a piece: 'blank' (no lines), 'open' (some of
 * it has no glass) or 'closed' (all of it).
 */
export function coverage(net, shape) {
  if (isBlank(net)) return 'blank';
  const got = N.faces(net, shape).reduce((a, f) => a + f.area, 0);
  return got < shapeArea(shape) * 0.98 ? 'open' : 'closed';
}

// The gaps (parts of the shade in no piece) as cells about 3 mm across:
// has(q) says whether q is in one of those wanted. With `from`, only the
// gaps round those points, up to the lines that bound them.
function gaps(net, shape, from) {
  const W = Math.max(48, Math.min(600, Math.ceil((2 * Math.PI * shape.maxR) / 3))), H = Math.max(16, Math.min(300, Math.ceil(shape.L / 3)));
  const cell = (q) => { const x = Math.min(W - 1, Math.floor((wrap(q.th) / (2 * Math.PI)) * W)), y = Math.min(H - 1, Math.max(0, Math.floor(q.t * H))); return y * W + x; };
  // 0: open, 1: in a piece, 2: a line runs through it, 3: a gap wanted.
  const C = new Uint8Array(W * H);
  // Pieces, row by row, between where their outlines cross it.
  for (const f of N.faces(net, shape)) for (let y = 0; y < H; y++) {
    const t = (y + 0.5) / H, X = [];
    f.pts.forEach((p, i) => { const q = f.pts[(i + 1) % f.pts.length]; if ((p[1] > t) !== (q[1] > t)) X.push(p[0] + ((q[0] - p[0]) * (t - p[1])) / (q[1] - p[1])); });
    X.sort((a, b) => a - b);
    for (let i = 0; i + 1 < X.length; i += 2) {
      for (let x = Math.ceil((X[i] / (2 * Math.PI)) * W - 0.5); x + 0.5 <= (X[i + 1] / (2 * Math.PI)) * W; x++) C[y * W + (((x % W) + W) % W)] = 1;
    }
  }
  const F = N.flat(net, shape);
  for (const e of F.edges) {
    if (onRim(F, e)) continue;
    const A = F.nodes[e.a], B = F.nodes[e.b], d = N.wpi(B.th - A.th), n = Math.ceil(Math.max(Math.abs(d / (2 * Math.PI)) * W, Math.abs(B.t - A.t) * H) * 4) + 1;
    for (let k = 0; k <= n; k++) { const c = cell({ th: A.th + (d * k) / n, t: A.t + ((B.t - A.t) * k) / n }); if (!C[c]) C[c] = 2; }
  }
  const st = [];
  const add = (c) => { if (!C[c]) { C[c] = 3; st.push(c); } };
  if (from) from.forEach((q) => add(cell(q))); else for (let c = 0; c < C.length; c++) add(c);
  while (st.length) {
    const c = st.pop(), x = c % W, y = (c - x) / W;
    add(y * W + ((x + 1) % W)); add(y * W + ((x + W - 1) % W));
    if (y) add(c - W);
    if (y < H - 1) add(c + W);
  }
  // By a line, a point belongs to the gap beside it.
  const near = (q, r) => {
    const c = cell(q), x = c % W, y = (c - x) / W;
    for (let j = Math.max(0, y - r); j <= Math.min(H - 1, y + r); j++) for (let i = x - r; i <= x + r; i++) if (C[j * W + ((i + W) % W)] === 3) return true;
    return false;
  };
  return { any: C.includes(3), has: (q) => { const v = C[cell(q)]; return v === 3 || (v === 2 && near(q, 1)); }, near: (q) => near(q, 2) };
}

/**
 * Fills gaps with pieces of about `size`: the lines of a layout, kept only
 * where there is no piece yet, and ending where they meet the drawing. The
 * drawn lines and the pieces they close off stay as they are. All the gaps,
 * or with `from` (points) only those round them. Returns the same network
 * when there's nothing to fill.
 */
export function fillGaps(net, shape, profile, kind, opts, from = null) {
  if (isBlank(net)) return layoutNet(shape, profile, kind, opts);
  const G = gaps(net, shape, from);
  if (!G.any) return net;
  const F = N.faces(net, shape), open = (q) => G.has(q) && !F.some((f) => inside(f, q));
  const lay = layoutNet(shape, profile, kind, opts), flat = N.flat(lay, shape), paths = [];
  for (const e of flat.edges) {
    if (onRim(flat, e)) continue;
    const A = flat.nodes[e.a], B = flat.nodes[e.b], d = N.wpi(B.th - A.th);
    const n = Math.max(2, Math.ceil(Math.hypot(d * shape.radius(A.th, A.t), (B.t - A.t) * shape.L) / 2));
    const at = (s) => (s <= 0 ? A : s >= 1 ? B : { th: wrap(A.th + d * s), t: A.t + (B.t - A.t) * s });
    let from = -1;
    for (let k = 0; k <= n; k++) {
      const yes = k < n && open(at((k + 0.5) / n));
      if (yes && from < 0) from = k;
      if (!yes && from >= 0) {
        // A step past where it stops, so it crosses the drawn line there and
        // is cut back to it.
        paths.push([at((from - 1) / n), at((k + 1) / n)].map(({ th, t }) => ({ th, t })));
        from = -1;
      }
    }
  }
  // Shapes drawn apart, inside a new piece, are joined to what's round them:
  // a piece can't have a hole in it.
  const out = N.addPaths(net, shape, paths, { maps: [(q) => q], snap: 1.5, minArea: 0.12 * opts.size * opts.size, removeNew: true, join: G.near, over: false });
  return out.edges.length === net.edges.length ? net : out;
}
