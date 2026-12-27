// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Starting points for lead lines: the layouts (and designs saved before lead
// lines) are worked out the old way, from orbs, once, and their outlines
// become lines to edit.

import { buildPanel, dist, TAU } from './shape.js';
import { buildMesh } from './mesh.js';
import * as E from './edit.js';
import { wpi, addPaths } from './net.js';

// The point on the shape nearest p, in shape coordinates.
function locate(shape, p) {
  const th = Math.atan2(p[2], p[0]);
  let t0 = 0, bd = Infinity;
  for (let k = 0; k <= 60; k++) { const d = dist(shape.point(th, k / 60), p); if (d < bd) { bd = d; t0 = k / 60; } }
  return shape.locate(p, th, t0) || { th: ((th % TAU) + TAU) % TAU, t: t0 };
}

/**
 * Lines along every edge of a panel mesh; holes where the panels list one.
 * Corners closer than `merge` mm become one node (old meshes have corners
 * a hair apart where stamped edges met).
 */
export function netFromMesh(mesh, shape, holes = [], { merge = 1.5, minArea = 0 } = {}) {
  const V = mesh.verts, n = V.length / 3;
  const P = (i) => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]];
  const rimOf = (i) => { const L = mesh.vertLabels?.[i] || []; return L.includes(-2) ? 0 : L.includes(-3) ? 1 : -1; };
  // Union-find over corners that are too close; a rim corner wins.
  const up = Array.from({ length: n }, (_, i) => i);
  const root = (i) => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (dist(P(i), P(j)) >= merge) continue;
    const a = root(i), b = root(j);
    if (a === b) continue;
    const ra = rimOf(a), rb = rimOf(b);
    if (ra >= 0 && rb >= 0 && ra !== rb) continue;
    if (rb >= 0) up[a] = b; else up[b] = a;
  }
  const id = new Map(), nodes = [];
  for (let i = 0; i < n; i++) {
    const r = root(i);
    if (id.has(r)) continue;
    id.set(r, nodes.length);
    const rim = rimOf(r), q = locate(shape, P(r));
    nodes.push({ th: q.th, t: rim >= 0 ? rim : Math.min(1 - 1e-4, Math.max(1e-4, q.t)), rim });
  }
  const at = (i) => id.get(root(i));
  const seen = new Set(), edges = [], inner = [];
  const key = (a, b) => (a < b ? `${a},${b}` : `${b},${a}`);
  const add = (a, b) => {
    if (a === b || seen.has(key(a, b))) return;
    seen.add(key(a, b));
    edges.push({ a, b });
  };
  // Each rim all the way round (a hole at a rim leaves a gap in it).
  for (const rim of [0, 1]) {
    const R = nodes.map((q, i) => i).filter((i) => nodes[i].rim === rim).sort((a, b) => nodes[a].th - nodes[b].th);
    R.forEach((a, k) => { const b = R[(k + 1) % R.length]; if (R.length > 2 && Math.abs(wpi(nodes[b].th - nodes[a].th)) < Math.PI) add(a, b); });
  }
  for (const f of mesh.faces) f.v.forEach((v, i) => {
    const a = at(v), b = at(f.v[(i + 1) % f.v.length]);
    if (a === b || seen.has(key(a, b))) return;
    seen.add(key(a, b));
    inner.push([nodes[a], nodes[b]]);
  });
  // The rest go in as lines, so any that cross (old meshes could overlap
  // where stamps met their mirror images) meet at a node instead, and
  // slivers left between them join a neighbour.
  return addPaths({ nodes, edges, holes }, shape, inner, { sym: { n: 1 }, snap: 0.05, minArea, removeNew: true, join: true, over: false });
}

/** One of the layouts (rows, columns, organic), as lines. */
export function layoutNet(shape, profile, kind, opts) {
  const d = E.layout({ shape: profile, panels: [], seeds: [] }, shape, kind, opts);
  return netFromMesh(buildMesh(shape, [], d.seeds, { size: opts.size }), shape);
}

/** A design saved before lead lines (stamped panels and orbs), as lines. */
export function netFromDesign(design, shape, opts) {
  const built = design.panels.map((p) => buildPanel(shape, p));
  const mesh = buildMesh(shape, built, design.seeds, { size: opts.size });
  const holes = design.panels.filter((p) => p.hole).map((p) => ({ th: p.th, t: p.t }));
  return netFromMesh(mesh, shape, holes, { minArea: 0.06 * opts.size * opts.size });
}
