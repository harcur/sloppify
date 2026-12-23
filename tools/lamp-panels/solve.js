// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

/**
 * From lead lines to flat glass: every node sits on the shade (or pushed out
 * by its d), then moves only in or out along the shade's normal so the
 * pieces round it come out as flat as they can. Nodes never move sideways,
 * so the pattern on the shade stays where it was drawn. (Rim points between
 * a piece's corners then come in level to its glass.) Same input, same result, and a small change gives a small change.
 *
 * The result is a mesh: verts (x, y, z per node), and faces { v, n, c, dev,
 * nf, kind } with v counter-clockwise seen from outside, n the piece's plane
 * normal, dev how far its corners are from that plane (mm), and nf the
 * piece's index in faces(net). Holes have no face.
 */

import { add, mul, dot, sub, cross, norm } from './shape.js';
import { faces, holeFaces, metric } from './net.js';

const ROUNDS = 60;

function newell(P) {
  let n = [0, 0, 0];
  P.forEach((p, i) => { n = add(n, cross(p, P[(i + 1) % P.length])); });
  return norm(n);
}

export function solveNet(net, shape) {
  const N = net.nodes.length;
  const base = new Float64Array(N * 3), nrm = new Float64Array(N * 3), off = new Float64Array(N);
  net.nodes.forEach((q, i) => {
    const f = shape.frame(q.th, q.t), p = add(f.p, mul(f.n, q.d || 0));
    base.set(p, i * 3);
    nrm.set(f.n, i * 3);
  });
  const F = faces(net, shape), holes = holeFaces(net, shape);
  const glass = F.map((f, i) => i).filter((i) => !holes.has(i));
  const X = (i) => [base[i * 3] + nrm[i * 3] * off[i], base[i * 3 + 1] + nrm[i * 3 + 1] * off[i], base[i * 3 + 2] + nrm[i * 3 + 2] * off[i]];
  // A piece's real corners: where its outline runs straight on through a
  // node (another piece's corner, a T), the glass edge just runs past it,
  // so that node needn't be in this piece's plane.
  const corners = F.map((f) => f.v.filter((v, k) => {
    const m = metric(shape, net.nodes[v]);
    const a = m(net.nodes[f.v[(k + f.v.length - 1) % f.v.length]]), b = m(net.nodes[f.v[(k + 1) % f.v.length]]);
    const cos = (a[0] * b[0] + a[1] * b[1]) / (Math.hypot(...a) * Math.hypot(...b) || 1);
    return cos > -Math.cos((8 * Math.PI) / 180);
  }));
  // Faces of four or more corners pull their corners onto one plane.
  const flat = glass.filter((i) => corners[i].length >= 4);
  const at = net.nodes.map(() => []);
  for (const i of flat) for (const v of corners[i]) at[v].push(i);
  const PN = new Float64Array(F.length * 3), PD = new Float64Array(F.length);
  const fit = (i) => {
    const P = corners[i].map(X), c = P.reduce((a, p) => add(a, mul(p, 1 / P.length)), [0, 0, 0]), n = newell(P);
    PN.set(n, i * 3);
    PD[i] = dot(n, c);
  };
  for (let r = 0; r < ROUNDS; r++) {
    for (const i of flat) fit(i);
    for (let v = 0; v < N; v++) {
      if (!at[v].length) continue;
      const x = X(v), m = [nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]];
      // Least squares for the step along the normal, held back towards the
      // shade (more so on a rim, which should stay round).
      const lam = net.nodes[v].rim >= 0 ? 0.5 : 0.4;
      let ab = -lam * off[v], aa = lam;
      for (const f of at[v]) {
        const n = [PN[f * 3], PN[f * 3 + 1], PN[f * 3 + 2]], a = dot(n, m);
        if (Math.abs(a) < 0.3) continue;
        ab += a * (PD[f] - dot(n, x));
        aa += a * a;
      }
      off[v] = Math.max(-15, Math.min(15, off[v] + ab / aa));
    }
  }
  const verts = new Float64Array(N * 3);
  for (let v = 0; v < N; v++) verts.set(X(v), v * 3);
  const uses = new Uint8Array(N);
  for (const i of glass) for (const v of F[i].v) uses[v]++;
  const out = glass.map((i) => {
    const P = F[i].v.map(X), mid = P.reduce((a, p) => add(a, mul(p, 1 / P.length)), [0, 0, 0]);
    let n = newell(P);
    const sf = shape.frame(net.nodes[F[i].v[0]].th, net.nodes[F[i].v[0]].t);
    if (dot(n, sf.n) < 0) n = mul(n, -1);
    let dev = 0;
    const C = corners[i].length >= 3 ? corners[i].map(X) : P, cc = C.reduce((a, p) => add(a, mul(p, 1 / C.length)), [0, 0, 0]);
    if (corners[i].length >= 3) n = (() => { let m = newell(C); if (dot(m, n) < 0) m = mul(m, -1); return m; })();
    for (const p of C) dev = Math.max(dev, Math.abs(dot(n, sub(p, cc))));
    // The glass lies through its corners, where it meets its neighbours. A
    // rim between them bows out from that (a lot, on a wide piece), so its
    // points come in to the glass, level, and the rim stays level too.
    const inPlane = new Set(corners[i]);
    F[i].v.forEach((v, k) => {
      if (net.nodes[v].rim < 0 || uses[v] > 1 || inPlane.has(v)) return;
      // (Level unless the glass itself is nearly level; then along the normal.)
      const up = [nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]], h = Math.hypot(up[0], up[2]);
      let m = h > 1e-3 ? [up[0] / h, 0, up[2] / h] : up;
      if (Math.abs(dot(n, m)) < 0.3) m = up;
      const a = dot(n, m);
      if (Math.abs(a) > 0.3) verts.set(add(P[k], mul(m, dot(n, sub(cc, P[k])) / a)), v * 3);
    });
    const c = add(mid, mul(n, dot(n, sub(cc, mid))));
    return { v: F[i].v.slice(), n, c, dev, nf: i, kind: -1, label: i };
  });
  const vertLabels = net.nodes.map((q) => (q.rim === 0 ? [-2] : q.rim === 1 ? [-3] : []));
  return { verts, faces: out, maxDev: out.reduce((a, f) => Math.max(a, f.dev), 0), vertLabels, offsets: off };
}
