// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// One full update: design and settings in, panel mesh and cutting pattern
// out. The mesh is quick enough to redo on every pointer move; the pattern
// can wait until editing pauses.

import { buildShape, buildPanel, dist } from './shape.js';
import { buildMesh } from './mesh.js';
import { buildPattern } from './pattern.js';

export function computeMesh(design, settings, shape = buildShape(design.shape)) {
  const built = design.panels.map((p) => buildPanel(shape, p));
  return buildMesh(shape, built, design.seeds, { size: settings.size });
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
  return { verts: mesh.verts, faces: mesh.faces, edgeOrbs: mesh.edgeOrbs, pattern };
}
