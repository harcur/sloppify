// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

/**
 * From lead lines to flat glass: every node starts on the shade (or pushed
 * out by its d). Each piece gets one plane, by its whole outline, curves
 * included; neighbouring planes pull each other, so the edges they share end
 * up at nearly the same height. Nodes only move in or out along the shade's
 * normal, never sideways, so the pattern on the shade stays where it was
 * drawn. (Rim points between a piece's corners come in level to its glass.)
 * Same input, same result, a small change gives a small change, and
 * symmetric lines give symmetric pieces.
 *
 * The result is a mesh: verts (x, y, z per node), and faces { v, n, c, dev,
 * nf, kind } with v counter-clockwise seen from outside, n the piece's plane
 * normal, dev how far its corners are from that plane (mm), and nf the
 * piece's index in faces(net). Holes have no face.
 */

import { add, mul, dot, sub, cross, norm } from './shape.js';
import { faces, holeFaces, metric } from './net.js';

// How much a plane goes by its neighbours rather than by the shade (less so on
// a rim, which should stay level); how far each round goes past its answer, to
// get there sooner; and when it's done (mm), or gives up.
const PULL = 0.98, RIM_PULL = 0.8, OVER = 1.6, DONE = 0.002, ROUNDS = 200;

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
  // Every plane settles by its whole outline, curves and all, between the
  // shade and the planes beside it, so the steps between them even out. (It
  // starts from the shade and runs until nothing moves, so what comes out
  // doesn't hang on the order, and symmetric pieces come out alike.)
  // Heights are along each vertex's normal; a vertex counts by how much of
  // the outline is at it.
  function settle(list) {
    const P = new Map(), use = net.nodes.map(() => []);
    for (const i of list) {
      const v = F[i].v, q = v.map(X), k = v.length, w = q.map((p, j) => (Math.hypot(...sub(q[(j + 1) % k], p)) + Math.hypot(...sub(p, q[(j + k - 1) % k]))) / 2);
      const tot = w.reduce((a, x) => a + x, 0) || 1, c = q.reduce((a, p, j) => add(a, mul(p, w[j] / tot)), [0, 0, 0]);
      let n = newell(q);
      if (dot(n, shape.frame(net.nodes[v[0]].th, net.nodes[v[0]].t).n) < 0) n = mul(n, -1);
      const d1 = sub(q[1], q[0]), e1 = norm(sub(d1, mul(n, dot(d1, n)))), e2 = cross(n, e1);
      // z = a + b x + c y over this frame, for each vertex of the outline.
      const at = v.map((id, j) => { const d = sub([base[id * 3], base[id * 3 + 1], base[id * 3 + 2]], c), m = [nrm[id * 3], nrm[id * 3 + 1], nrm[id * 3 + 2]]; return { id, w: w[j], open: net.nodes[id].rim >= 0 ? 1e-4 : 0.3, pull: net.nodes[id].rim >= 0 ? RIM_PULL : PULL, x: dot(d, e1), y: dot(d, e2), z: dot(d, n), mx: dot(m, e1), my: dot(m, e2), mz: dot(m, n) }; });
      const p = { i, c, n, e1, e2, at, a: 0, b: 0, g: 0, size: Math.max(...at.map((q) => Math.hypot(q.x, q.y))) };
      P.set(i, p);
      at.forEach((s) => use[s.id].push([p, s]));
    }
    // The other pieces at each vertex.
    for (const p of P.values()) for (const s of p.at) s.by = use[s.id].filter(([q]) => q !== p);
    // How far along a vertex's normal the plane is from the shade there.
    const height = (p, s) => (p.a + p.b * s.x + p.g * s.y - s.z) / (s.mz - p.b * s.mx - p.g * s.my || 1);
    const all = [...P.values()];
    for (let round = 0, moved = 1; round < ROUNDS && moved > DONE; round++) {
      moved = 0;
      for (const p of all) {
        let A = 0, B = 0, C = 0, D = 0, E = 0, G = 0, u = 0, v = 0, t = 0;
        for (const s of p.at) {
          let h = 0, k = 0;
          for (const o of s.by) { h += height(o[0], o[1]); k++; }
          h = k ? (h / k) * s.pull : 0;
          // (An open edge has nothing to meet and counts for less; a rim not at
          // all, or its bow would tip the piece.)
          const x = s.x + s.mx * h, y = s.y + s.my * h, z = s.z + s.mz * h, w = k ? s.w : s.w * s.open;
          A += w; B += w * x; C += w * y; D += w * x * x; E += w * x * y; G += w * y * y;
          u += w * z; v += w * x * z; t += w * y * z;
        }
        const det = A * (D * G - E * E) - B * (B * G - E * C) + C * (B * E - D * C);
        if (Math.abs(det) < 1e-6 * A * D * G) continue;
        const da = (u * (D * G - E * E) - B * (v * G - E * t) + C * (v * E - D * t)) / det - p.a;
        const db = (A * (v * G - E * t) - u * (B * G - E * C) + C * (B * t - v * C)) / det - p.b;
        const dg = (A * (D * t - v * E) - B * (B * t - v * C) + u * (B * E - D * C)) / det - p.g;
        p.a += OVER * da; p.b += OVER * db; p.g += OVER * dg;
        moved = Math.max(moved, Math.abs(da), (Math.abs(db) + Math.abs(dg)) * p.size);
      }
    }
    const out = new Map();
    for (const p of P.values()) out.set(p.i, { n: norm(add(p.n, add(mul(p.e1, -p.b), mul(p.e2, -p.g)))), c: add(p.c, mul(p.n, p.a)) });
    // Each vertex goes to the middle of the planes that meet there. (Along an
    // open rim it comes in to the glass level, below.)
    for (let v = 0; v < N; v++) if (use[v].length === 1 && net.nodes[v].rim >= 0 && !corners[use[v][0][0].i].includes(v)) off[v] = 0; else if (use[v].length) off[v] = use[v].reduce((a, [p, s]) => a + height(p, s), 0) / use[v].length;
    return out;
  }
  const planes = settle(glass);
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
    const C = corners[i].length >= 3 ? corners[i].map(X) : P, cc = planes.get(i).c;
    n = planes.get(i).n;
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
