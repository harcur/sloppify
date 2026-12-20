// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// One full update: design and settings in, glass pieces and cutting pattern
// out. Quick enough to redo on every pointer move.

import { buildShape, dist } from './shape.js';
import { solveNet } from './solve.js';
import { buildPattern } from './pattern.js';
import { tintFaces } from './tint.js';
import { flat } from './net.js';

// Each piece carries its glass colour (an id from tint.js, or null).
export function computeMesh(design, settings, shape = buildShape(design.shape)) {
  // Curves as their points, numbered after the nodes.
  const mesh = solveNet(flat(design.net, shape), shape);
  const tint = tintFaces(design.net, shape, design.tints);
  for (const f of mesh.faces) f.tint = tint.get(f.nf) ?? null;
  return mesh;
}

// How far the panels stray from the shape: largest corner distance.
export function drift(shape, mesh) {
  let out = 0;
  const V = mesh.verts;
  for (let i = 0; i < V.length; i += 3) {
    const p = [V[i], V[i + 1], V[i + 2]];
    const th = Math.atan2(p[2], p[0]);
    let t0 = 0, bd = Infinity;
    for (let k = 0; k <= 40; k++) { const d = dist(shape.point(th, k / 40), p); if (d < bd) { bd = d; t0 = k / 40; } }
    const loc = shape.locate(p, th, t0);
    out = Math.max(out, loc ? dist(shape.point(loc.th, loc.t), p) : bd);
  }
  return out;
}

export function compute(design, settings) {
  const shape = buildShape(design.shape);
  const mesh = computeMesh(design, settings, shape);
  const pattern = buildPattern(mesh, settings.glass);
  pattern.totals.drift = drift(shape, mesh);
  return { verts: mesh.verts, faces: mesh.faces, pattern };
}
