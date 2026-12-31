// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Panels from planes. Every panel lies in a plane of its own and every
// corner is shared by all the panels around it, so panels meet edge to edge.
//
// 1. Which panels meet: the surface is sampled on a (th, t) grid, and each
//    sample goes to a stamped panel if it's inside one, else to the nearest
//    orb. Each stamped edge gets an orb of its own just outside it (edge
//    orbs), which owns the strip along that edge.
// 2. Planes: a stamped panel keeps its own; an edge orb's panel goes through
//    its stamped edge, so stamped outlines come out exactly; every other
//    panel starts from the tangent plane at its orb.
// 3. Corners: wherever three panels (or two and a rim) meet on the grid.
// 4. Shape: corners go where their panels' planes cross, free planes turn to
//    fit their corners, and round again. Where planes nearly coincide (on a
//    straight stretch, say) a corner stays where the panels meet on the shape.
//
// Every step depends only on positions, so symmetric input gives symmetric
// panels, the same input gives the same panels, and moving one orb only
// changes the panels next to it. No DOM access, so it runs anywhere.

import { TAU, dot, sub, add, mul, dist, norm, cross, inPolygon } from './shape.js';

// Distance from p to segment ab.
function segDist(p, a, b) {
  const ab = sub(b, a), l2 = dot(ab, ab) || 1;
  const s = Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2));
  return dist(p, add(a, mul(ab, s)));
}
const outlineDist = (B, p) => {
  let m = Infinity;
  B.corners.forEach((a, i) => { m = Math.min(m, segDist(p, a, B.corners[(i + 1) % B.corners.length])); });
  return m;
};
export const insideStamp = (B, p, n) => {
  const d = sub(p, B.c);
  if (Math.abs(dot(d, B.n)) > B.r * 0.6 || (n && dot(n, B.n) < 0.3)) return false;
  return inPolygon(B.poly, dot(d, B.e1), dot(d, B.e2));
};

/**
 * A curved stamped panel (mostly short sides: a curve drawn, or a stamp of
 * many sides, away from the rims) is cut exactly as it is and shares no
 * corners. Its neighbours only roughly follow it: each side along it becomes
 * a few straight ones within the fit tolerance (see pattern.js), leaving a
 * little more gap than usual for the solder to fill. Its plane places no
 * corners, and its short sides take
 * no edge orbs.
 */
export function isLoose(shape, B, size) {
  if (B.hole || B.frozen) return false;
  const m = B.corners.length;
  // Mostly short sides: a curve, not a polygon with one short side.
  if (m < 6 || B.corners.filter((a, i) => dist(a, B.corners[(i + 1) % m]) < size * 0.3).length < m / 2) return false;
  return B.corners.every((C) => { const loc = shape.locate(C, B.th, B.t); return loc && loc.t > 0.01 && loc.t < 0.99; });
}

/**
 * One orb just outside each stamped edge (built: from buildPanel). Edges
 * shared with another stamped panel get none; orbs of different stamped
 * panels that would crowd one gap become one orb serving both edges.
 */
export function edgeOrbs(shape, built, size) {
  const out = [];
  built.forEach((B, k) => {
    // A frozen panel (a filled panel made fixed) keeps the panels it had round it.
    if (B.frozen) return;
    const m = B.corners.length, loose = isLoose(shape, B, size);
    for (let i = 0; i < m; i++) {
      const a = B.corners[i], b = B.corners[(i + 1) % m];
      const l = dist(a, b);
      // A hole's short sides (a round hole, a scalloped edge) take no orb
      // of their own: the panels round it meet along them, at its corners.
      if (l < size * (B.hole || loose ? 0.6 : 0.2)) continue;
      const mid = mul(add(a, b), 0.5);
      if (built.some((O, j) => j !== k && outlineDist(O, mid) < Math.max(0.5, size * 0.03))) continue;
      const o = norm(cross(sub(b, a), B.n));
      const loc = shape.locate(add(mid, mul(o, Math.max(size * 0.45, l * 0.3))), B.th, B.t);
      if (!loc) continue;
      const f = shape.frame(loc.th, loc.t);
      if (built.some((O) => insideStamp(O, f.p, f.n))) continue;
      out.push({ th: loc.th, t: loc.t, p: f.p, n: f.n, edges: [[a, b]], stamps: [k] });
    }
  });
  // Orbs of different stamped panels in one narrow gap serve both edges.
  // Only pairs that are each other's nearest join, so the result doesn't
  // depend on order and keeps the design's symmetry.
  const near = out.map((A, i) => {
    let best = -1, bd = size * 0.8;
    out.forEach((C, j) => {
      if (j === i || A.stamps.some((s) => C.stamps.includes(s))) return;
      // Only edges that face each other across a strip; others would bend it.
      const u = norm(sub(A.edges[0][1], A.edges[0][0])), w = norm(sub(C.edges[0][1], C.edges[0][0]));
      if (Math.abs(dot(u, w)) < 0.94) return;
      const d = dist(A.p, C.p);
      if (d < bd - 1e-6) { bd = d; best = j; }
    });
    return best;
  });
  const merged = out.slice();
  near.forEach((j, i) => {
    if (j < i || near[j] !== i) return;
    const A = out[i], C = out[j];
    const loc = shape.locate(mul(add(A.p, C.p), 0.5), A.th, A.t);
    if (!loc) return;
    const f = shape.frame(loc.th, loc.t);
    merged[i] = { th: loc.th, t: loc.t, p: f.p, n: f.n, edges: [...A.edges, ...C.edges], stamps: [...A.stamps, ...C.stamps] };
    merged[j] = null;
  });
  return merged.filter(Boolean);
}

// Smallest-eigenvalue eigenvector of a symmetric 3x3 matrix (Jacobi).
function smallestEigen(M) {
  const a = M.map((r) => r.slice()), v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 12; sweep++) {
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) < 1e-14) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k][p], vkq = v[k][q];
        v[k][p] = c * vkp - s * vkq; v[k][q] = s * vkp + c * vkq;
      }
    }
  }
  let m = 0;
  for (let k = 1; k < 3; k++) if (a[k][k] < a[m][m]) m = k;
  return [v[0][m], v[1][m], v[2][m]];
}

// Eigenvalues and unit eigenvectors of a symmetric 3x3 matrix, largest first:
// [l0, l1, l2, v0, v1, v2].
function eig3(a00, a01, a02, a11, a12, a22) {
  const p1 = a01 * a01 + a02 * a02 + a12 * a12;
  const tr = a00 + a11 + a22, q = tr / 3;
  const scale = Math.abs(a00) + Math.abs(a11) + Math.abs(a22) + 1e-300;
  if (p1 < 1e-24 * scale * scale) {
    const L = [[a00, [1, 0, 0]], [a11, [0, 1, 0]], [a22, [0, 0, 1]]].sort((x, y) => y[0] - x[0]);
    return [L[0][0], L[1][0], L[2][0], L[0][1], L[1][1], L[2][1]];
  }
  const p2 = (a00 - q) ** 2 + (a11 - q) ** 2 + (a22 - q) ** 2 + 2 * p1, pp = Math.sqrt(p2 / 6);
  const b00 = (a00 - q) / pp, b11 = (a11 - q) / pp, b22 = (a22 - q) / pp, b01 = a01 / pp, b02 = a02 / pp, b12 = a12 / pp;
  const r = (b00 * (b11 * b22 - b12 * b12) - b01 * (b01 * b22 - b12 * b02) + b02 * (b01 * b12 - b11 * b02)) / 2;
  const phi = Math.acos(Math.max(-1, Math.min(1, r))) / 3;
  const l0 = q + 2 * pp * Math.cos(phi), l2 = q + 2 * pp * Math.cos(phi + (2 * Math.PI) / 3), l1 = tr - l0 - l2;
  // The eigenvector of the eigenvalue standing furthest from the others first.
  const vecOf = (l) => {
    const r0 = [a00 - l, a01, a02], r1 = [a01, a11 - l, a12], r2 = [a02, a12, a22 - l];
    const c = [cross(r0, r1), cross(r0, r2), cross(r1, r2)];
    let best = c[0];
    for (const v of c) if (dot(v, v) > dot(best, best)) best = v;
    return norm(best);
  };
  let v0, v1, v2;
  if (l0 - l1 >= l1 - l2) {
    v0 = vecOf(l0);
    // The other two lie in the plane across v0.
    const u = norm(Math.abs(v0[0]) < 0.9 ? cross(v0, [1, 0, 0]) : cross(v0, [0, 1, 0])), w = cross(v0, u);
    const Au = [a00 * u[0] + a01 * u[1] + a02 * u[2], a01 * u[0] + a11 * u[1] + a12 * u[2], a02 * u[0] + a12 * u[1] + a22 * u[2]];
    const Aw = [a00 * w[0] + a01 * w[1] + a02 * w[2], a01 * w[0] + a11 * w[1] + a12 * w[2], a02 * w[0] + a12 * w[1] + a22 * w[2]];
    const m00 = dot(u, Au), m01 = dot(u, Aw), m11 = dot(w, Aw);
    const ang = 0.5 * Math.atan2(2 * m01, m00 - m11), c = Math.cos(ang), s = Math.sin(ang);
    const x = add(mul(u, c), mul(w, s)), y = add(mul(u, -s), mul(w, c));
    [v1, v2] = dot(x, [a00 * x[0] + a01 * x[1] + a02 * x[2], a01 * x[0] + a11 * x[1] + a12 * x[2], a02 * x[0] + a12 * x[1] + a22 * x[2]]) >= dot(y, [a00 * y[0] + a01 * y[1] + a02 * y[2], a01 * y[0] + a11 * y[1] + a12 * y[2], a02 * y[0] + a12 * y[1] + a22 * y[2]]) ? [x, y] : [y, x];
  } else {
    v2 = vecOf(l2);
    const u = norm(Math.abs(v2[0]) < 0.9 ? cross(v2, [1, 0, 0]) : cross(v2, [0, 1, 0])), w = cross(v2, u);
    const Au = [a00 * u[0] + a01 * u[1] + a02 * u[2], a01 * u[0] + a11 * u[1] + a12 * u[2], a02 * u[0] + a12 * u[1] + a22 * u[2]];
    const Aw = [a00 * w[0] + a01 * w[1] + a02 * w[2], a01 * w[0] + a11 * w[1] + a12 * w[2], a02 * w[0] + a12 * w[1] + a22 * w[2]];
    const m00 = dot(u, Au), m01 = dot(u, Aw), m11 = dot(w, Aw);
    const ang = 0.5 * Math.atan2(2 * m01, m00 - m11), c = Math.cos(ang), s = Math.sin(ang);
    const x = add(mul(u, c), mul(w, s)), y = add(mul(u, -s), mul(w, c));
    const rx = m00 * c * c + 2 * m01 * c * s + m11 * s * s, ry = m00 * s * s - 2 * m01 * c * s + m11 * c * c;
    [v0, v1] = rx >= ry ? [x, y] : [y, x];
  }
  return [l0, l1, l2, v0, v1, v2];
}

// The sample grid over a shape (cached per shape and resolution).
const grids = new WeakMap();
export function sampleGrid(shape, res) {
  let byRes = grids.get(shape);
  if (!byRes) grids.set(shape, (byRes = new Map()));
  const key = res.toFixed(3);
  if (byRes.has(key)) return byRes.get(key);
  const W = Math.max(24, Math.ceil((TAU * shape.maxR) / res / 48) * 48);
  const H = Math.max(6, Math.ceil(shape.L / res));
  const P = new Float64Array(W * H * 3), N = new Float64Array(W * H * 3), A = new Float64Array(W * H);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const th = ((i + 0.5) * TAU) / W, t = (j + 0.5) / H, c = j * W + i;
      const f = shape.frame(th, t);
      const area = Math.hypot(...cross(shape.dth(th, t), shape.dt(th, t))) * (TAU / W) * (1 / H);
      P.set(f.p, c * 3); N.set(f.n, c * 3); A[c] = area;
    }
  }
  const g = { W, H, P, N, A };
  byRes.set(key, g);
  return g;
}

export function resolution(shape, size, built) {
  let small = size;
  for (const B of built) {
    // A frozen panel was traced on the grid already, and a curved one is cut
    // as drawn, so neither needs a finer grid.
    if (B.frozen || isLoose(shape, B, size)) continue;
    B.corners.forEach((a, i) => { small = Math.min(small, Math.max(size * 0.3, dist(a, B.corners[(i + 1) % B.corners.length]))); });
  }
  let res = Math.max(2, Math.min(8, small / 5));
  while (((TAU * shape.maxR) / res) * (shape.L / res) > 60000) res *= 1.1;
  return res;
}

/**
 * shape: from buildShape. built: stamped panels from buildPanel. orbs:
 * [{th, t, depth}]. opts: { size }.
 * Returns { verts (flat xyz), faces: [{ v, n, c, dev, kind, seed, edge }], edgeOrbs, labels }.
 * kind is the stamped panel's index (or -1), seed the orb's index (or -1),
 * edge the edge orb's index (or -1). A stamped panel with hole set is
 * worked out like any other (its edges are exact, and edge orbs keep to
 * them) but leaves no face: there is no glass there.
 */
export function buildMesh(shape, built, orbs, opts = {}) {
  const size = opts.size || 45;
  const res = opts.res || resolution(shape, size, built);
  const { W, H, P, N, A } = sampleGrid(shape, res);
  const nd = built.length, no = orbs.length;
  const loose = built.map((B) => isLoose(shape, B, size));
  const eo = opts.edgeOrbs || edgeOrbs(shape, built, size);
  const ne = eo.length, nl0 = nd + no + ne;
  let nl = nl0;
  // Patches split off a panel's area (see connect): { from, p, n }.
  const parts = [];
  // Edges an edge orb keeps after its patches share them out.
  const edgesOf = [];
  // Where a split orb's own patch is placed from: { p, n } by orb index.
  const ownAnchor = [];

  // Orb points, as flat arrays for the labelling loop.
  const op = orbs.map((o) => shape.frame(o.th, o.t));
  const OP = new Float64Array(no * 3), ON = new Float64Array(no * 3);
  op.forEach((f, i) => { OP.set(f.p, i * 3); ON.set(f.n, i * 3); });
  // Edge orbs: their segments, flat, and how far they reach.
  const segs = [], segOf = [];
  eo.forEach((E, e) => E.edges.forEach(([a, b]) => { segs.push(...a, ...b); segOf.push(e); }));
  const S = Float64Array.from(segs);
  const s0 = eo.map((_, e) => segOf.indexOf(e)), s1 = eo.map((_, e) => segOf.lastIndexOf(e) + 1);
  const reachE = eo.map((e) => (Math.max(...e.edges.map(([a, b]) => Math.max(dist(e.p, a), dist(e.p, b)))) + size * 2) ** 2);
  const stampR = built.map((B) => Math.max(...B.corners.map((q) => dist(q, B.c))) + 1);

  // 1. Labels. The grid is split into tiles; each tile first narrows the
  // candidates down to those that could win any of its cells.
  const lab = new Int32Array(W * H).fill(-1);
  const TS = 6;
  const cand = { k: [], o: [], e: [] };
  const metricE = (e, x, y, z) => {
    let m = Infinity;
    for (let s = s0[e]; s < s1[e]; s++) {
      const ax = S[s * 6], ay = S[s * 6 + 1], az = S[s * 6 + 2];
      const ux = S[s * 6 + 3] - ax, uy = S[s * 6 + 4] - ay, uz = S[s * 6 + 5] - az;
      const wx = x - ax, wy = y - ay, wz = z - az;
      const l2 = ux * ux + uy * uy + uz * uz || 1;
      const t = Math.max(0, Math.min(1, (wx * ux + wy * uy + wz * uz) / l2));
      const qx = wx - ux * t, qy = wy - uy * t, qz = wz - uz * t;
      m = Math.min(m, qx * qx + qy * qy + qz * qz);
    }
    const E = eo[e];
    return Math.sqrt(m) + 0.02 * Math.hypot(x - E.p[0], y - E.p[1], z - E.p[2]);
  };
  for (let tj = 0; tj < H; tj += TS) {
    for (let ti = 0; ti < W; ti += TS) {
      // Tile radius: the farthest cell from the tile's middle cell.
      const mi = Math.min(W - 1, ti + (TS >> 1)), mj = Math.min(H - 1, tj + (TS >> 1)), mc = mj * W + mi;
      const mx = P[mc * 3], my = P[mc * 3 + 1], mz = P[mc * 3 + 2];
      let r = 0;
      for (let j = tj; j < Math.min(H, tj + TS); j++) for (let i = ti; i < Math.min(W, ti + TS); i++) {
        const c = j * W + i;
        r = Math.max(r, Math.hypot(P[c * 3] - mx, P[c * 3 + 1] - my, P[c * 3 + 2] - mz));
      }
      cand.k.length = 0; cand.o.length = 0; cand.e.length = 0;
      for (let k = 0; k < nd; k++) if (Math.hypot(mx - built[k].c[0], my - built[k].c[1], mz - built[k].c[2]) <= stampR[k] + r) cand.k.push(k);
      let dmin = Infinity;
      const od = new Float64Array(no), ed = new Float64Array(ne);
      for (let i = 0; i < no; i++) { od[i] = Math.hypot(mx - OP[i * 3], my - OP[i * 3 + 1], mz - OP[i * 3 + 2]); }
      for (let e = 0; e < ne; e++) ed[e] = metricE(e, mx, my, mz);
      const mn = [N[mc * 3], N[mc * 3 + 1], N[mc * 3 + 2]];
      for (let i = 0; i < no; i++) if (ON[i * 3] * mn[0] + ON[i * 3 + 1] * mn[1] + ON[i * 3 + 2] * mn[2] > 0.5) dmin = Math.min(dmin, od[i]);
      for (let e = 0; e < ne; e++) if (dot(eo[e].n, mn) > 0.5) dmin = Math.min(dmin, ed[e]);
      const lim = dmin + 2.1 * r + 1e-9;
      for (let i = 0; i < no; i++) if (od[i] <= lim) cand.o.push(i);
      for (let e = 0; e < ne; e++) if (ed[e] <= lim) cand.e.push(e);
      const allE = cand.e.length ? new Set(cand.e) : null;

      for (let j = tj; j < Math.min(H, tj + TS); j++) for (let i = ti; i < Math.min(W, ti + TS); i++) {
        const c = j * W + i;
        const px = P[c * 3], py = P[c * 3 + 1], pz = P[c * 3 + 2];
        const nx = N[c * 3], ny = N[c * 3 + 1], nz = N[c * 3 + 2];
        let best = -1, bd = Infinity;
        for (const k of cand.k) {
          const B = built[k], dx = px - B.c[0], dy = py - B.c[1], dz = pz - B.c[2];
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (d > stampR[k] || d >= bd) continue;
          if (insideStamp(B, [px, py, pz], [nx, ny, nz])) { bd = d; best = k; }
        }
        if (best >= 0) { lab[c] = best; continue; }
        for (const o of cand.o) {
          if (ON[o * 3] * nx + ON[o * 3 + 1] * ny + ON[o * 3 + 2] * nz < 0.2) continue;
          const dx = px - OP[o * 3], dy = py - OP[o * 3 + 1], dz = pz - OP[o * 3 + 2];
          const d = dx * dx + dy * dy + dz * dz;
          if (d < bd) { bd = d; best = nd + o; }
        }
        if (allE) {
          let sb = Math.sqrt(bd);
          for (const e of cand.e) {
            const E = eo[e];
            if (E.n[0] * nx + E.n[1] * ny + E.n[2] * nz < 0.2) continue;
            const dx = px - E.p[0], dy = py - E.p[1], dz = pz - E.p[2], d2 = dx * dx + dy * dy + dz * dz;
            if (d2 > reachE[e]) continue;
            const d = metricE(e, px, py, pz);
            if (d < sb) { sb = d; bd = d * d; best = nd + no + e; }
          }
        }
        if (best < 0) {
          for (let o = 0; o < no; o++) {
            const dx = px - OP[o * 3], dy = py - OP[o * 3 + 1], dz = pz - OP[o * 3 + 2];
            const d = dx * dx + dy * dy + dz * dz;
            if (d < bd) { bd = d; best = nd + o; }
          }
        }
        lab[c] = best;
      }
    }
  }
  const nbrs = (c) => {
    const i = c % W, j = (c - i) / W;
    const o = [j * W + ((i + 1) % W), j * W + ((i + W - 1) % W)];
    if (j > 0) o.push(c - W);
    if (j < H - 1) o.push(c + W);
    return o;
  };
  const anchorOf = (l) => (l < nd ? built[l].c : l < nd + no ? op[l - nd].p : l < nl0 ? eo[l - nd - no].p : parts[l - nl0].p);
  const anchorDist = (l, c) => { const a = anchorOf(l); return Math.hypot(P[c * 3] - a[0], P[c * 3 + 1] - a[1], P[c * 3 + 2] - a[2]); };
  // Every label keeps only its biggest connected patch; stray patches go to
  // the neighbour they touch most (stamped panels never grow this way).
  function connect(split) {
    const comp = new Int32Array(W * H).fill(-1), sizes = [], labOf = [];
    for (let c = 0; c < W * H; c++) {
      if (comp[c] >= 0 || lab[c] < 0) continue;
      const id = sizes.length, l = lab[c], stack = [c];
      comp[c] = id;
      let n = 0;
      while (stack.length) { const x = stack.pop(); n++; for (const y of nbrs(x)) if (comp[y] < 0 && lab[y] === l) { comp[y] = id; stack.push(y); } }
      sizes.push(n); labOf.push(l);
    }
    const biggest = new Map();
    sizes.forEach((n, id) => { const l = labOf[id]; if (!biggest.has(l) || n > sizes[biggest.get(l)]) biggest.set(l, id); });
    // A sizeable second patch (an edge orb's area cut in two, say) becomes a
    // panel of its own rather than being given away, so mirrored halves stay
    // mirrored.
    if (split) {
      // An edge orb's patches share out its edges: each edge goes to the
      // patch nearest its middle.
      const share = (l, ids) => {
        if (l < nd + no || l >= nl0) return null;
        const cen = ids.map((id) => { let x = 0, y = 0, z = 0; for (let c = 0; c < W * H; c++) if (comp[c] === id) { x += P[c * 3]; y += P[c * 3 + 1]; z += P[c * 3 + 2]; } return [x / sizes[id], y / sizes[id], z / sizes[id]]; });
        const out = ids.map(() => []);
        for (const ed of eo[l - nd - no].edges) {
          const mid = mul(add(ed[0], ed[1]), 0.5);
          let bi = 0;
          cen.forEach((q, i) => { if (dist(q, mid) < dist(cen[bi], mid) - 1e-9) bi = i; });
          out[bi].push(ed);
        }
        return out;
      };
      const keep = new Map();
      sizes.forEach((n, id) => {
        const l = labOf[id];
        if (l < nd || biggest.get(l) === id || n < Math.max(8, sizes[biggest.get(l)] * 0.3)) return;
        if (!keep.has(l)) keep.set(l, [biggest.get(l)]);
        keep.get(l).push(id);
      });
      const shares = new Map();
      // A split orb's own patch is then placed like the others, from its own middle.
      const middle = (id) => {
        let sx = 0, sy = 0, sz = 0, mc = -1, md = Infinity;
        for (let c = 0; c < W * H; c++) if (comp[c] === id) { sx += P[c * 3]; sy += P[c * 3 + 1]; sz += P[c * 3 + 2]; }
        sx /= sizes[id]; sy /= sizes[id]; sz /= sizes[id];
        for (let c = 0; c < W * H; c++) if (comp[c] === id) { const d = Math.hypot(P[c * 3] - sx, P[c * 3 + 1] - sy, P[c * 3 + 2] - sz); if (d < md) { md = d; mc = c; } }
        return { p: [P[mc * 3], P[mc * 3 + 1], P[mc * 3 + 2]], n: [N[mc * 3], N[mc * 3 + 1], N[mc * 3 + 2]] };
      };
      for (const [l, ids] of keep) if (l < nl0) ownAnchor[l - nd] = middle(ids[0]);
      for (const [l, ids] of keep) { const sh = share(l, ids); if (sh) { shares.set(l, new Map(ids.map((id, i) => [id, sh[i]]))); edgesOf[l - nd - no] = sh[0]; } }
      sizes.forEach((n, id) => {
        const l = labOf[id];
        if (l < nd || biggest.get(l) === id || n < Math.max(8, sizes[biggest.get(l)] * 0.3)) return;
        const nlab = nl++;
        const mid = middle(id);
        for (let c = 0; c < W * H; c++) if (comp[c] === id) lab[c] = nlab;
        const ed = shares.get(l)?.get(id);
        parts.push({ from: l < nl0 ? l : parts[l - nl0].from, p: mid.p, n: mid.n, edges: ed && ed.length ? ed : null });
        labOf[id] = nlab;
        biggest.set(nlab, id);
      });
    }
    // All cells decide from the same state each round, and ties go to the
    // nearer panel, so the outcome doesn't depend on scan order.
    let changed = false;
    for (let round = 0; round < 50; round++) {
      const moves = [];
      for (let c = 0; c < W * H; c++) {
        const id = comp[c];
        if (id < 0 || biggest.get(labOf[id]) === id) continue;
        const votes = new Map();
        for (const y of nbrs(c)) { const l = lab[y]; if (l !== lab[c] && l >= nd && comp[y] >= 0 && biggest.get(labOf[comp[y]]) === comp[y]) votes.set(l, (votes.get(l) || 0) + 1); }
        let to = -1, bv = 0, bd = Infinity;
        for (const [k, v] of votes) {
          const d = v === bv || v > bv ? anchorDist(k, c) : Infinity;
          if (v > bv || (v === bv && d < bd)) { bv = v; to = k; bd = d; }
        }
        if (to >= 0) moves.push(c, to);
      }
      if (!moves.length) break;
      for (let m = 0; m < moves.length; m += 2) { lab[moves[m]] = moves[m + 1]; comp[moves[m]] = biggest.get(moves[m + 1]); }
      changed = true;
    }
    return changed;
  }
  connect(true);
  const opl = op.map((f, i) => ownAnchor[i] || f);
  // 2. Planes { n, d }: n·x = d.
  const planes = new Array(nl).fill(null);
  built.forEach((B, k) => { planes[k] = { n: B.n, d: dot(B.n, B.c) }; });
  // Panels touch the shape at their orb (tangent planes), set in by a share
  // of the typical sag so they sit across the shape rather than all outside
  // it. Tangent planes line up exactly where the shape is straight, so
  // panels stacked on a straight stretch come out flush.
  const sink = -0.3 * (size * 0.5) ** 2 / (2 * Math.max(20, shape.maxR));
  // A plane through stamped edges, as close to the shape (normal n) as it can.
  const edgePlane = (edges, n) => {
    if (edges.length === 1) {
      // Through the edge, turned about it to lie as close to the shape as it can.
      const u = norm(sub(edges[0][1], edges[0][0]));
      const m = norm(sub(n, mul(u, dot(n, u))));
      return { n: m, d: dot(m, mul(add(edges[0][0], edges[0][1]), 0.5)) };
    }
    // As close as possible to every edge it serves.
    const pts = edges.flat();
    const m = pts.reduce((s2, p) => add(s2, mul(p, 1 / pts.length)), [0, 0, 0]);
    const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const p of pts) { const d = sub(p, m); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] += d[i] * d[j]; }
    const ev = smallestEigen(C);
    const e = dot(ev, n) < 0 ? mul(ev, -1) : ev;
    return { n: e, d: dot(e, m) };
  };
  orbs.forEach((o, i) => {
    const f = opl[i];
    planes[nd + i] = { n: f.n, d: dot(f.n, add(f.p, mul(f.n, sink + (o.depth || 0)))) };
  });
  // An edge orb left with no edges of its own after a split is placed like a free orb.
  const lostEdges = (l) => l >= nd + no && l < nl0 && edgesOf[l - nd - no] && !edgesOf[l - nd - no].length;
  eo.forEach((E, e) => {
    const l = nd + no + e, a = ownAnchor[l - nd];
    planes[l] = lostEdges(l) ? { n: a.n, d: dot(a.n, add(a.p, mul(a.n, sink))) } : edgePlane(edgesOf[e] || E.edges, a ? a.n : E.n);
  });
  parts.forEach((q, i) => { planes[nl0 + i] = q.edges ? edgePlane(q.edges, q.n) : { n: q.n, d: dot(q.n, add(q.p, mul(q.n, sink))) }; });
  const rimTop = { n: [0, 1, 0], d: shape.yAt(0) }, rimBottom = { n: [0, 1, 0], d: shape.yAt(1) };
  const plane = (l) => (l === -2 ? rimTop : l === -3 ? rimBottom : planes[l]);

  // 3. Corners: grid points where three or more labels meet (the rims count
  // as labels). Lattice point (i, j) is the corner between cells (i-1, j-1),
  // (i, j-1), (i-1, j) and (i, j).
  const at = (i, j) => (j < 0 ? -2 : j >= H ? -3 : lab[j * W + (((i % W) + W) % W)]);
  const pid = (i, j) => j * W + (((i % W) + W) % W);
  const around = (i, j) => [...new Set([at(i - 1, j - 1), at(i, j - 1), at(i - 1, j), at(i, j)])];
  const corner = new Map(); // point id -> corner index
  const cls = [], cq = [], pinned = [], pinNs = [];
  // A hole's corners are corners of the panels round it, exactly where they
  // are, so the hole keeps its shape even where no three panels meet: each
  // goes to the nearest grid point on the hole's border. (Placed from the
  // planes instead, a panel nearly parallel to the hole would drag it off.)
  const pins = new Map(), pinNormal = new Map(); // point id -> position, shape normal there
  built.forEach((B, k) => {
    if (!B.hole) return;
    for (const C of B.corners) {
      const loc = shape.locate(C, B.th, B.t);
      if (!loc || loc.t <= 0.5 / H || loc.t >= 1 - 0.5 / H) continue;
      const i0 = Math.round((loc.th * W) / TAU), j0 = Math.round(loc.t * H);
      // Where three panels (or a rim) already meet nearby, that is its corner.
      let best = -1, bd = Infinity, met = false;
      for (let dj = -3; dj <= 3; dj++) for (let di = -3; di <= 3; di++) {
        const i = i0 + di, j = j0 + dj;
        if (j < 0 || j > H) continue;
        const ls = around(i, j);
        if (!ls.includes(k) || ls.length < 2 || ls.includes(-1)) continue;
        const d = dist(shape.point((i * TAU) / W, Math.min(1, Math.max(0, j / H))), C);
        if (ls.length >= 3 && d < res * 0.8) met = true;
        if (j < 1 || j > H - 1) continue;
        if (d < bd) { bd = d; best = pid(i, j); }
      }
      if (!met && best >= 0 && !pins.has(best)) { pins.set(best, C); pinNormal.set(best, shape.frame(loc.th, loc.t).n); }
    }
  });
  // Any other corner on a hole's border (away from the rims) goes onto the
  // hole's outline too, at its nearest point (or the hole's corner, if near).
  const onOutline = (B, p) => {
    let best = null, bd = Infinity;
    for (const C of B.corners) { const d = dist(C, p); if (d < res * 0.8 && d < bd) { bd = d; best = C; } }
    if (best) return best;
    B.corners.forEach((a, i) => {
      const b = B.corners[(i + 1) % B.corners.length], u = sub(b, a), l2 = dot(u, u) || 1;
      const q = add(a, mul(u, Math.max(0, Math.min(1, dot(sub(p, a), u) / l2))));
      const d = dist(q, p);
      if (d < bd) { bd = d; best = q; }
    });
    return best;
  };
  const cornerAt = (i, j) => {
    const k = pid(i, j);
    if (corner.has(k)) return corner.get(k);
    const ls = around(i, j);
    let idx = -1;
    if ((ls.length >= 3 || (ls.length === 2 && pins.has(k))) && !ls.includes(-1)) {
      idx = cls.length;
      cls.push(ls);
      const th = (i * TAU) / W, t = Math.min(1, Math.max(0, j / H)), at0 = shape.point(th, t);
      const h = ls.find((l) => l >= 0 && l < nd && built[l].hole);
      if (pins.has(k)) {
        cq.push(pins.get(k)); pinned.push(idx); pinNs.push(pinNormal.get(k));
      } else if (h !== undefined && !ls.includes(-2) && !ls.includes(-3)) {
        const q = onOutline(built[h], at0);
        cq.push(q); pinned.push(idx); pinNs.push(shape.frame(th, t).n);
      } else cq.push(at0);
    }
    corner.set(k, idx);
    return idx;
  };

  // 4. Faces: trace each label's outline along cell edges (the label on the
  // left) and keep the corners met on the way.
  const edges = new Map(); // label -> Map(from point -> to point)
  const addEdge = (l, f, t2) => { if (!edges.has(l)) edges.set(l, new Map()); edges.get(l).set(f, t2); };
  const coords = (k) => { const i = k % W; return [i, (k - i) / W]; };
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const l = lab[j * W + i];
      if (l < 0) continue;
      if (at(i, j - 1) !== l) addEdge(l, pid(i, j), pid(i + 1, j));
      if (at(i + 1, j) !== l) addEdge(l, pid(i + 1, j), pid(i + 1, j + 1));
      if (at(i, j + 1) !== l) addEdge(l, pid(i + 1, j + 1), pid(i, j + 1));
      if (at(i - 1, j) !== l) addEdge(l, pid(i, j + 1), pid(i, j));
    }
  }
  const loops = [];
  for (const [l, m] of edges) {
    // Every loop of this label; the longest is its outline.
    const seen = new Set();
    let best = null;
    for (const start of m.keys()) {
      if (seen.has(start)) continue;
      const loop = [];
      let p = start;
      for (let guard = 0; guard <= m.size && !seen.has(p); guard++) { seen.add(p); loop.push(p); p = m.get(p); if (p === undefined) break; }
      if (!best || loop.length > best.length) best = loop;
    }
    const v = [], touch = new Set();
    for (const k of best) {
      const [i, j] = coords(k), c = cornerAt(i, j);
      if (c >= 0) v.push(c);
      // The curved panels it borders, to be trimmed back from.
      for (const x of around(i, j)) if (x >= 0 && x < nd && x !== l && loose[x]) touch.add(x);
    }
    if (v.length >= 3 || (l < nd && loose[l])) loops.push({ l, v, touch: [...touch] });
  }

  // 5. Shape: corners go where their panels' planes meet; each free panel's
  // plane then turns to fit its corners, and round again. Stamped panels,
  // edge orbs and the rims keep their planes, so stamped outlines stay exact.
  // Where planes nearly coincide, a corner stays near where the panels meet
  // on the shape. Same input, same result, and small moves give small changes.
  const nc = cls.length;
  const X = new Float64Array(nc * 3);
  // Planes as flat arrays; the rims are the last two.
  const PN = new Float64Array((nl + 2) * 3), PD = new Float64Array(nl + 2), PW = new Float64Array(nl + 2);
  const pix = (l) => (l === -2 ? nl : l === -3 ? nl + 1 : l);
  for (let l = -3; l < nl; l++) {
    if (l === -1) continue;
    const pl = plane(l), k = pix(l);
    PN[k * 3] = pl.n[0]; PN[k * 3 + 1] = pl.n[1]; PN[k * 3 + 2] = pl.n[2]; PD[k] = pl.d;
    PW[k] = l < nd ? 100 : (l >= nd + no && l < nl0 && !lostEdges(l)) || (l >= nl0 && parts[l - nl0].edges) ? 30 : 1;
  }
  const CO = new Int32Array(nc + 1);
  cls.forEach((ls, k) => { CO[k + 1] = CO[k] + ls.length; });
  const CL = new Int32Array(CO[nc]);
  cls.forEach((ls, k) => ls.forEach((l, i) => { CL[CO[k] + i] = pix(l); }));
  const Q = new Float64Array(nc * 3);
  cq.forEach((q, k) => Q.set(q, k * 3));
  const lamC = 0.002, reach = size * 1.0, TAU_REL = 0.002, TB = 0.01;
  const isPinned = new Uint8Array(nc);
  for (const k of pinned) { isPinned[k] = 1; X[k * 3] = cq[k][0]; X[k * 3 + 1] = cq[k][1]; X[k * 3 + 2] = cq[k][2]; }
  // A hole has no glass, so its corners may move in or out (along the
  // shape's normal) to suit the panels round them; never across.
  const pinN = pinNs;
  const holeL = (l) => l < nd && built[l].hole;
  const placePinned = () => {
    pinned.forEach((k, pi) => {
      const m = pinN[pi];
      let sum = 0, cnt = 0;
      for (let q = CO[k]; q < CO[k + 1]; q++) {
        const l = CL[q];
        if (l >= nl || holeL(l)) continue;
        const den = PN[l * 3] * m[0] + PN[l * 3 + 1] * m[1] + PN[l * 3 + 2] * m[2];
        if (Math.abs(den) < 0.3) continue;
        sum += (PD[l] - (PN[l * 3] * cq[k][0] + PN[l * 3 + 1] * cq[k][1] + PN[l * 3 + 2] * cq[k][2])) / den; cnt++;
      }
      const f = cnt ? Math.max(-size * 0.2, Math.min(size * 0.2, sum / cnt)) : 0;
      for (let x = 0; x < 3; x++) X[k * 3 + x] = cq[k][x] + m[x] * f;
    });
  };
  const placeCorners = () => {
    let moved = 0;
    placePinned();
    for (let k = 0; k < nc; k++) {
      if (isPinned[k]) continue;
      const qx = Q[k * 3], qy = Q[k * 3 + 1], qz = Q[k * 3 + 2];
      let a00 = lamC, a01 = 0, a02 = 0, a11 = lamC, a12 = 0, a22 = lamC;
      let b0 = lamC * qx, b1 = lamC * qy, b2 = lamC * qz, wmin = Infinity;
      for (let m = CO[k]; m < CO[k + 1]; m++) {
        const l = CL[m], w = PW[l];
        // A curved panel shares no corners, so its plane places none.
        if (l < nd && loose[l]) continue;
        wmin = Math.min(wmin, w);
        const n0 = PN[l * 3], n1 = PN[l * 3 + 1], n2 = PN[l * 3 + 2], wd = w * PD[l];
        a00 += w * n0 * n0; a01 += w * n0 * n1; a02 += w * n0 * n2;
        a11 += w * n1 * n1; a12 += w * n1 * n2; a22 += w * n2 * n2;
        b0 += wd * n0; b1 += wd * n1; b2 += wd * n2;
      }
      // Least squares about q: directions the planes pin down follow the
      // planes; directions they barely do (planes nearly parallel along a
      // straight stretch) stay at q, on the shape.
      const [l0, l1, l2, v0, v1, v2] = eig3(a00, a01, a02, a11, a12, a22);
      const r0 = b0 - (a00 * qx + a01 * qy + a02 * qz), r1 = b1 - (a01 * qx + a11 * qy + a12 * qz), r2 = b2 - (a02 * qx + a12 * qy + a22 * qz);
      const tau = wmin * TAU_REL;
      let x = qx, y = qy, z = qz;
      for (const [l, v] of [[l0, v0], [l1, v1], [l2, v2]]) {
        if (l <= tau) continue;
        const f = (v[0] * r0 + v[1] * r1 + v[2] * r2) / l;
        x += v[0] * f; y += v[1] * f; z += v[2] * f;
      }
      // Never far from where the panels meet on the shape.
      const off = Math.hypot(x - qx, y - qy, z - qz);
      if (off > reach) { const f = reach / off; x = qx + (x - qx) * f; y = qy + (y - qy) * f; z = qz + (z - qz) * f; }
      moved = Math.max(moved, Math.abs(x - X[k * 3]) + Math.abs(y - X[k * 3 + 1]) + Math.abs(z - X[k * 3 + 2]));
      X[k * 3] = x; X[k * 3 + 1] = y; X[k * 3 + 2] = z;
    }
    return moved;
  };
  const isFree = (l) => (l >= nd && l < nd + no) || lostEdges(l) || (l >= nl0 && !parts[l - nl0].edges);
  const free = loops.filter(({ l }) => isFree(l)).map(({ l, v }) => ({ l, v: Int32Array.from(v) }));
  const tangent = free.map(({ l }) => planes[l].n);
  const anchor = free.map(({ l }) => {
    if (l >= nl0) return add(parts[l - nl0].p, mul(parts[l - nl0].n, sink));
    if (l >= nd + no) { const a = ownAnchor[l - nd]; return add(a.p, mul(a.n, sink)); }
    return add(opl[l - nd].p, mul(opl[l - nd].n, sink + (orbs[l - nd].depth || 0)));
  });
  const lim = size * 0.5;
  const pushed = free.map(({ l }) => l >= nd && l < nd + no && !!orbs[l - nd].depth);
  for (let it = 0; it < 40; it++) {
    if (placeCorners() < 1e-3 && it > 0) break;
    for (let f = 0; f < free.length; f++) {
      const { l, v } = free[f], m = v.length;
      let mx = 0, my = 0, mz = 0;
      for (let i = 0; i < m; i++) { mx += X[v[i] * 3]; my += X[v[i] * 3 + 1]; mz += X[v[i] * 3 + 2]; }
      mx /= m; my /= m; mz /= m;
      let c00 = 0, c01 = 0, c02 = 0, c11 = 0, c12 = 0, c22 = 0;
      for (let i = 0; i < m; i++) {
        const dx = X[v[i] * 3] - mx, dy = X[v[i] * 3 + 1] - my, dz = X[v[i] * 3 + 2] - mz;
        c00 += dx * dx; c01 += dx * dy; c02 += dx * dz; c11 += dy * dy; c12 += dy * dz; c22 += dz * dz;
      }
      // Smallest eigenvector by inverse iteration, from the current normal.
      const e = (c00 + c11 + c22) * 1e-6 + 1e-12;
      c00 += e; c11 += e; c22 += e;
      const k00 = c11 * c22 - c12 * c12, k01 = c02 * c12 - c01 * c22, k02 = c01 * c12 - c02 * c11;
      const k11 = c00 * c22 - c02 * c02, k12 = c01 * c02 - c00 * c12, k22 = c00 * c11 - c01 * c01;
      let n0 = PN[l * 3], n1 = PN[l * 3 + 1], n2 = PN[l * 3 + 2];
      for (let r = 0; r < 2; r++) {
        const x = k00 * n0 + k01 * n1 + k02 * n2, y = k01 * n0 + k11 * n1 + k12 * n2, z = k02 * n0 + k12 * n1 + k22 * n2;
        const h = Math.hypot(x, y, z) || 1;
        n0 = x / h; n1 = y / h; n2 = z / h;
      }
      const t = tangent[f];
      if (n0 * t[0] + n1 * t[1] + n2 * t[2] < 0) { n0 = -n0; n1 = -n1; n2 = -n2; }
      n0 += t[0] * TB; n1 += t[1] * TB; n2 += t[2] * TB;
      const h = Math.hypot(n0, n1, n2);
      n0 /= h; n1 /= h; n2 /= h;
      // Kept near its orb, so panels don't wander off the shape.
      const o = anchor[f], d0 = n0 * mx + n1 * my + n2 * mz, d1 = n0 * o[0] + n1 * o[1] + n2 * o[2];
      PN[l * 3] = n0; PN[l * 3 + 1] = n1; PN[l * 3 + 2] = n2;
      // A pushed orb's panel keeps its place out (or in) by its depth.
      PD[l] = pushed[f] ? d1 : Math.abs(d0 - d1) > lim ? d1 + Math.sign(d0 - d1) * lim : d0;
    }
  }
  placeCorners();
  for (const { l } of free) planes[l] = { n: [PN[l * 3], PN[l * 3 + 1], PN[l * 3 + 2]], d: PD[l] };

  // Corners closer than a fraction of a millimetre become one.
  const target = new Int32Array(nc).map((_, i) => i);
  const vb = new Map();
  for (let k = 0; k < nc; k++) {
    const x = [X[k * 3], X[k * 3 + 1], X[k * 3 + 2]], key = `${Math.round(x[0])},${Math.round(x[1])},${Math.round(x[2])}`;
    let to = k;
    for (const [dx, dy, dz] of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const kk = `${Math.round(x[0]) + dx},${Math.round(x[1]) + dy},${Math.round(x[2]) + dz}`;
      for (const o of vb.get(kk) || []) if (to === k && dist(x, [X[o * 3], X[o * 3 + 1], X[o * 3 + 2]]) < 0.4) to = o;
    }
    target[k] = to;
    if (to === k) { if (!vb.has(key)) vb.set(key, []); vb.get(key).push(k); }
  }
  // Every outline is traced the same way round, so one test orients them all.
  const out = [];
  let turn = 0;
  for (const { l, v: v0, touch } of loops) {
    let v = v0.map((k) => target[k]);
    v = v.filter((x, i) => x !== v[(i + 1) % v.length]);
    if ((v.length < 3 && !(l < nd && loose[l])) || (l < nd && built[l].hole)) continue;
    const pl = plane(l), src = l >= nl0 ? parts[l - nl0].from : l;
    const pts = v.map((k) => [X[k * 3], X[k * 3 + 1], X[k * 3 + 2]]);
    let nw = [0, 0, 0];
    pts.forEach((p2, i) => { nw = add(nw, cross(p2, pts[(i + 1) % pts.length])); });
    turn += dot(nw, pl.n);
    const c = pts.reduce((s2, p2) => add(s2, p2), [0, 0, 0]).map((x) => x / pts.length);
    let dev = 0;
    for (const p2 of pts) dev = Math.max(dev, Math.abs(dot(pl.n, p2) - pl.d));
    out.push({
      v, n: pl.n, c, dev, label: l,
      kind: l < nd ? l : -1, seed: src >= nd && src < nd + no ? src - nd : -1, edge: src >= nd + no ? src - nd - no : -1,
      touch,
    });
  }
  // Counter-clockwise seen from outside.
  if (turn < 0) for (const f of out) f.v.reverse();
  // Only corners in use, numbered in order; a curved panel's own corners,
  // exactly, which no other panel shares.
  const used = new Map(), XV = [], XL = [];
  for (const f of out) {
    if (f.kind >= 0 && loose[f.kind]) {
      const B = built[f.kind];
      // The traced outline its neighbours share, for them to grow out from.
      f.trace = f.v.map((k) => { if (!used.has(k)) { used.set(k, XV.length / 3); XV.push(X[k * 3], X[k * 3 + 1], X[k * 3 + 2]); XL.push(cls[k]); } return used.get(k); });
      let pts = B.corners;
      let nw = [0, 0, 0];
      pts.forEach((p2, i) => { nw = add(nw, cross(p2, pts[(i + 1) % pts.length])); });
      if (dot(nw, f.n) < 0) pts = pts.slice().reverse();
      f.v = pts.map((p2) => { XV.push(...p2); XL.push([f.label]); return XV.length / 3 - 1; });
      f.c = pts.reduce((s2, p2) => add(s2, p2), [0, 0, 0]).map((x) => x / pts.length);
      f.dev = 0;
      f.loose = true;
      continue;
    }
    f.v = f.v.map((k) => { if (!used.has(k)) { used.set(k, XV.length / 3); XV.push(X[k * 3], X[k * 3 + 1], X[k * 3 + 2]); XL.push(cls[k]); } return used.get(k); });
  }
  // Panels in a stable order: stamped first, then orbs, then edge orbs.
  out.sort((a, b) => a.label - b.label);
  // touch: the faces of the curved panels each face borders.
  const faceOf = new Map(out.map((f, i) => [f.label, i]));
  for (const f of out) f.touch = (f.touch || []).map((l) => faceOf.get(l)).filter((i) => i !== undefined);
  const maxDev = out.reduce((m, f) => Math.max(m, f.dev), 0);
  return { verts: Float64Array.from(XV), faces: out, edgeOrbs: eo, maxDev, res, W, H, labels: lab, vertLabels: XL };
}

// Which face each edge borders: returns, per face, the neighbouring face index
// across each edge (edge i runs from vertex i to i + 1), or -1 at the rim.
export function faceNeighbours(mesh) {
  const owner = new Map();
  mesh.faces.forEach((f, fi) => f.v.forEach((a, i) => owner.set(`${a},${f.v[(i + 1) % f.v.length]}`, fi)));
  return mesh.faces.map((f) => f.v.map((a, i) => owner.get(`${f.v[(i + 1) % f.v.length]},${a}`) ?? -1));
}
