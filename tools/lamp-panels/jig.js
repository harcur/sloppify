// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

/**
 * A piece holder (jig) to 3D print: the pieces sit on it in their places
 * while they're tacked together at the nodes.
 *
 * Under every seam runs a rib. Its top follows the inside face of the glass
 * on each side, so the edges of both pieces rest on it, and a low ridge
 * down its middle sits in the gap between them, so they can't slide. A seam
 * with glass on one side only (a rim, or beside a hole) has a lip on the
 * other side instead, as high as the glass, for the edge to sit against.
 *
 * Where three or more lines meet, the solder is tacked, and plastic melts
 * far below what glass takes: there the rib tops are cut away, in a radius
 * round the node, to a depth that leaves an air gap under the glass,
 * ramping back up at 45° (so nothing overhangs when it's printed). A post
 * under each such node, as high as the cut, ties its ribs together.
 *
 * Coordinates are the lamp's (mm, y up). No DOM access, so it runs under
 * Node.
 */

import { sub, dot, cross, norm, add, mul } from './shape.js';
import { triangulate, glassFaces } from './render.js';

export const JIG_DEFAULTS = { width: 6, depth: 14, clear: 9, gap: 4, ridge: true };

/**
 * mesh: { verts, faces }; pieces: the pattern's pieces (insets per edge);
 * glass: { thickness, gap, ref }; opts: { width, depth, clear, gap, ridge }
 * (rib width and depth below the glass, the radius cleared round each node
 * and how far below the glass, and the locating ridge); parts: how many
 * slices round the axis, part: which (0 based) to keep, or -1 for all.
 * Returns triangles [[a, b, c], ...], each counter-clockwise seen from
 * outside the solid.
 */
export function buildJig(mesh, pieces, glass, opts = {}, parts = 1, part = -1) {
  const o = { ...JIG_DEFAULTS, ...opts };
  const V = mesh.verts, X = (i) => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]];
  const [lo] = glassFaces(glass), t = glass.thickness || 0.5;
  const tris = [];
  // A triangle, turned to face the way given.
  const tri = (a, b, c, out) => {
    const n = cross(sub(b, a), sub(c, a));
    if (dot(n, n) < 1e-14) return;
    tris.push(dot(n, out) >= 0 ? [a, b, c] : [a, c, b]);
  };
  // Which slice round the axis a point is in.
  const slice = (p) => {
    const a = (((Math.atan2(p[2], p[0]) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / ((2 * Math.PI) / parts);
    return Math.floor(a + 1e-6) % parts;
  };
  const keep = (p) => part < 0 || parts <= 1 || slice(p) === part;

  // Seams: their ends, the pieces either side (and how far each is cut
  // back there), and each node's lines and normal.
  const seams = new Map(), deg = new Map(), vn = new Map();
  mesh.faces.forEach((f, fi) => f.v.forEach((a, k) => {
    const b = f.v[(k + 1) % f.v.length], key = a < b ? `${a},${b}` : `${b},${a}`;
    if (!seams.has(key)) { seams.set(key, { a: Math.min(a, b), b: Math.max(a, b), side: [] }); deg.set(a, (deg.get(a) || 0) + 1); deg.set(b, (deg.get(b) || 0) + 1); }
    seams.get(key).side.push({ f, inset: pieces[fi]?.insets?.[k] ?? (glass.gap || 0) / 2 });
    vn.set(a, add(vn.get(a) || [0, 0, 0], f.n));
  }));
  const junction = (i) => (deg.get(i) || 0) >= 3;
  // How far below the glass the rib top is cut, s mm from a node.
  const drop = (s) => (s < o.clear ? o.gap : s < o.clear + o.gap ? o.gap - (s - o.clear) : 0);

  for (const S of seams.values()) {
    const A = X(S.a), B = X(S.b), dv = sub(B, A), len = Math.hypot(...dv);
    if (len < 1e-6 || !keep(add(A, mul(dv, 0.5)))) continue;
    const d = mul(dv, 1 / len);
    let m = S.side.reduce((q, s) => add(q, s.f.n), [0, 0, 0]);
    m = norm(sub(m, mul(d, dot(m, d))));
    const sd = norm(cross(d, m));
    // The inside face of the glass each side: a plane (n, its offset).
    const planes = [-1, 1].map((g) => {
      const s = S.side.find((q) => g * dot(sub(q.f.c, A), sd) > 0);
      return s ? { n: s.f.n, k: dot(s.f.n, s.f.c) + lo, inset: s.inset } : null;
    });
    const only = planes[0] || planes[1];
    // Height of a plane over the point at x across, s along, measured up m.
    const z = (pl, s, x) => { const base = add(add(A, mul(d, s)), mul(sd, x)); return (pl.k - dot(pl.n, base)) / dot(pl.n, m); };
    const hw = o.width / 2;
    // The ridge: most of the gap between the two pieces at their inside faces.
    const gapHere = planes[0] && planes[1] ? planes[0].inset + planes[1].inset : 0;
    const rw = o.ridge && gapHere > 0.5 ? Math.min(0.8 * gapHere, hw) / 2 : 0;
    const ends = [junction(S.a), junction(S.b)];
    const cut = (s) => Math.min(o.depth - 3, Math.max(ends[0] ? drop(s) : 0, ends[1] ? drop(len - s) : 0));
    // Stations along the seam: its ends and where the cuts change.
    const st = new Set([0, len]);
    for (const r of [o.clear, o.clear + o.gap]) { st.add(r); st.add(len - r); }
    const S0 = [...st].filter((s) => s >= 0 && s <= len).sort((p, q) => p - q).filter((s, i, a) => i === 0 || s - a[i - 1] > 1e-3);
    // Each station's outline across the rib, in (x across, z up), going
    // round counter-clockwise: bottom, then up one side, over, and down.
    const profile = (s) => {
      const c = cut(s), ridgeOn = rw > 0 && c === 0;
      const glassAt = (g, x) => {
        const pl = planes[g < 0 ? 0 : 1];
        // No glass this side: a lip as high as the glass's outside face.
        return pl ? z(pl, s, x) : z(only, s, x) + t;
      };
      const side = (g, x) => glassAt(g, x) - c;
      const zl = side(-1, -hw), zr = side(1, hw), top0 = Math.max(side(-1, -rw), side(1, rw));
      // The bottom stays put where the top is cut.
      const bottom = Math.min(glassAt(-1, -hw), glassAt(1, hw), glassAt(-1, 0), glassAt(1, 0)) - o.depth;
      const ridgeTop = ridgeOn ? top0 + Math.min(t * 0.6, 2) : top0;
      // With no ridge, a plain roof; with one, the ridge (flat where the top
      // is cut, so every outline has the same points).
      if (!rw) return [[-hw, bottom], [hw, bottom], [hw, zr], [0, Math.max(side(-1, 0), side(1, 0))], [-hw, zl]];
      return [[-hw, bottom], [hw, bottom], [hw, zr], [rw, side(1, rw)], [rw, ridgeTop], [-rw, ridgeTop], [-rw, side(-1, -rw)], [-hw, zl]];
    };
    const ring = (s) => profile(s).map(([x, h]) => add(add(add(A, mul(d, s)), mul(sd, x)), mul(m, h)));
    const P = S0.map(profile), R = S0.map(ring), n = P[0].length;
    // The walls, station to station.
    for (let k = 0; k + 1 < R.length; k++) {
      for (let i = 0; i < n; i++) {
        // Outward: across the outline's edge here, taken from both ends
        // (one may be a point, where the ridge stops).
        const j = (i + 1) % n, e = [P[k][j][0] - P[k][i][0] + P[k + 1][j][0] - P[k + 1][i][0], P[k][j][1] - P[k][i][1] + P[k + 1][j][1] - P[k + 1][i][1]];
        const out = add(mul(sd, e[1]), mul(m, -e[0]));
        tri(R[k][i], R[k][j], R[k + 1][j], out);
        tri(R[k][i], R[k + 1][j], R[k + 1][i], out);
      }
    }
    // The two ends.
    for (const [k, out] of [[0, mul(d, -1)], [R.length - 1, d]]) {
      for (const [a, b, c] of triangulate(P[k])) tri(R[k][a], R[k][b], R[k][c], out);
    }
  }

  // A post under every node where lines meet, up to the cut.
  for (const [i, nsum] of vn) {
    if (!junction(i) || !keep(X(i))) continue;
    const m = norm(nsum), u = norm(cross(m, Math.abs(m[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), w = cross(m, u), K = 8, r = (o.width / 2) * 1.15;
    const c = X(i), top = add(c, mul(m, lo - o.gap)), bot = add(c, mul(m, lo - o.depth - 1));
    const pt = (base, k) => add(base, add(mul(u, r * Math.cos((k / K) * 2 * Math.PI)), mul(w, r * Math.sin((k / K) * 2 * Math.PI))));
    for (let k = 0; k < K; k++) {
      const a0 = pt(bot, k), a1 = pt(bot, k + 1), b0 = pt(top, k), b1 = pt(top, k + 1), out = sub(add(a0, a1), mul(bot, 2));
      tri(a0, a1, b1, out); tri(a0, b1, b0, out);
      tri(top, b0, b1, m); tri(bot, a1, a0, mul(m, -1));
    }
  }
  return tris;
}

/**
 * Binary STL of triangles, in millimetres, stood up for printing: the
 * lamp's up becomes Z, and it sits on Z = 0. Counter-clockwise triangles
 * seen from outside, as STL wants.
 */
export function stl(tris) {
  // (x, y, z) → (x, −z, y): a turn, so outsides stay outside.
  const T = (p) => [p[0], -p[2], p[1]];
  let minZ = Infinity;
  for (const t of tris) for (const p of t) minZ = Math.min(minZ, p[1]);
  const buf = new ArrayBuffer(84 + 50 * tris.length), dv = new DataView(buf);
  const head = 'sloppify lamp panels piece holder, mm';
  for (let i = 0; i < head.length; i++) dv.setUint8(i, head.charCodeAt(i));
  dv.setUint32(80, tris.length, true);
  let at = 84;
  const put = (v) => { for (const x of v) { dv.setFloat32(at, x, true); at += 4; } };
  for (const t of tris) {
    const [a, b, c] = t.map(T).map((p) => [p[0], p[1], p[2] - (Number.isFinite(minZ) ? minZ : 0)]);
    put(norm(cross(sub(b, a), sub(c, a))));
    put(a); put(b); put(c);
    at += 2;
  }
  return new Uint8Array(buf);
}
