// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// One full update: design and settings in, panel mesh and cutting pattern
// out. Runs in worker.js, or on the page if workers aren't available.

import { buildShape, buildPanel, dist } from './shape.js';
import { panelize } from './panelize.js';
import { buildPattern } from './pattern.js';

// Grid resolution: fine enough for the smallest panels, capped so the work stays quick.
export function resolution(shape, settings, panels) {
  let smallest = settings.size;
  for (const p of panels) smallest = Math.min(smallest, p.r * 1.6);
  let res = Math.max(2, Math.min(10, smallest / 8));
  const cells = (r) => ((2 * Math.PI * shape.maxR) / r) * (shape.L / r);
  while (cells(res) > 90000) res *= 1.15;
  return res;
}

export function compute(design, settings) {
  const shape = buildShape(design.shape);
  const panels = design.panels.map((p) => buildPanel(shape, p));
  const res = resolution(shape, settings, panels);
  // A lobed shape only repeats as often as its lobe count allows.
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const sym = shape.profile.lobes ? gcd(settings.sym.n, shape.profile.lobes) : settings.sym.n;
  const mesh = panelize(shape, panels, design.seeds, {
    res, sym, mirror: settings.sym.mirror, minArea: (settings.size * 0.35) ** 2,
  });
  const pattern = buildPattern(mesh, settings.glass);
  // How far the panels stray from the shape: largest vertex distance.
  let drift = 0;
  const V = mesh.verts;
  for (let i = 0; i < V.length; i += 3) {
    const p = [V[i], V[i + 1], V[i + 2]];
    const th = Math.atan2(p[2], p[0]);
    let t0 = 0, bd = Infinity;
    for (let k = 0; k <= 40; k++) { const d = dist(shape.point(th, k / 40), p); if (d < bd) { bd = d; t0 = k / 40; } }
    const loc = shape.locate(p, th, t0);
    drift = Math.max(drift, loc ? dist(shape.point(loc.th, loc.t), p) : bd);
  }
  pattern.totals.drift = drift;
  return {
    verts: mesh.verts,
    faces: mesh.faces.map((f) => ({ v: f.v, kind: f.kind, n: f.n, c: f.c, dev: f.dev })),
    pattern,
  };
}
