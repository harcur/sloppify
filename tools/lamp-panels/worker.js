// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Works out the glass pieces and cutting pattern off the page's thread, so
// dragging and drawing never wait on it. One job at a time: the page sends
// the latest design whenever the last answer is in.

import { buildShape } from './shape.js';
import { computeMesh, drift } from './compute.js';
import { buildPattern } from './pattern.js';
import { numbering } from './net.js';

self.onmessage = (e) => {
  const { id, design, glass, quick } = e.data;
  try {
    const shape = buildShape(design.shape);
    const mesh = computeMesh(design, {}, shape);
    const pattern = buildPattern(mesh, glass);
    // (Slow, and only for the totals: not while something's being dragged.)
    if (!quick) pattern.totals.drift = drift(shape, mesh);
    self.postMessage({ id, sum: numbering(design.net, shape), verts: mesh.verts, faces: mesh.faces, pattern });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
