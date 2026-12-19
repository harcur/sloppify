// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

/**
 * A piece holder (jig) to 3D print: the pieces lie in it, outside face
 * down, in their places while they're tacked together from the inside at
 * the nodes. Holding the outside face means the outside of the lamp comes
 * out even when the glass varies in thickness.
 *
 * Along every line runs a rib outside the glass, built as one piece from
 * node to node where lines meet, so a curve is one smooth rib. A rib is a
 * base, kept an air gap clear of the glass all along, and on it a strip
 * that the glass rests on: its top follows the outside face of the glass
 * on each side, with a low ridge in the gap between the pieces so they
 * can't slide. A line with glass on one side only (a rim, or beside a
 * hole) has a lip on the open side for the edge to sit against.
 *
 * Plastic melts far below what tacking takes, so the strip stops short of
 * every node where three or more lines meet: there only the base is left,
 * an air gap from the glass, and a round boss, as clear, joins the ribs.
 *
 * Every rib, strip and boss is a closed solid; where they meet they
 * overlap, which slicers join. Coordinates are the lamp's (mm, y up). No
 * DOM access, so it runs under Node.
 */

import { sub, dot, cross, norm, add, mul } from './shape.js';
import { triangulate, glassFaces } from './render.js';

export const JIG_DEFAULTS = { width: 6, depth: 10, clear: 9, gap: 3, ridge: true };

/**
 * mesh: { verts, faces }; pieces: the pattern's pieces (insets per edge);
 * glass: { thickness, gap, ref }; opts: { width, depth, clear, gap, ridge }
 * (rib width, and how far it stands out from the glass; the radius kept
 * clear round each node, and the air gap there; the locating ridge);
 * hold: the faces (indices) whose pieces the holder holds, every edge of
 * each, and the bosses round them; or null for the whole lamp. Returns
 * triangles [[a, b, c], ...], each counter-clockwise seen from outside its
 * solid.
 */
export function buildJig(mesh, pieces, glass, opts = {}, hold = null) {
  const o = { ...JIG_DEFAULTS, ...opts };
  const V = mesh.verts, X = (i) => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]];
  const [, hi] = glassFaces(glass), t = glass.thickness || 0.5, hw = o.width / 2;
  // How thick the ribs' base and the bosses are: the rib's height off the
  // glass, less the air gap.
  const thick = Math.max(2, o.depth - o.gap);
  const tris = [];
  // One closed solid, its triangles all turned the same way; turned
  // outwards if they came out inwards (its volume is then negative).
  const solid = (list) => {
    let v = 0;
    for (const [a, b, c] of list) v += dot(a, cross(b, c));
    for (const T of list) tris.push(v < 0 ? [T[0], T[2], T[1]] : T);
  };
  const held = (fi) => !hold || hold.has(fi);
  // The outside face of a piece as a plane, and a plane's height over the
  // point p, measured along m.
  const plane = (f, inset) => ({ n: f.n, k: dot(f.n, f.c) + hi, inset });
  const zOf = (pl, p, m) => (pl.k - dot(pl.n, p)) / dot(pl.n, m);

  // Lines: their ends and the pieces either side; and round each node, its
  // lines, pieces and normal.
  const seams = new Map(), lines = new Map(), around = new Map(), vn = new Map(), touch = new Map();
  mesh.faces.forEach((f, fi) => f.v.forEach((a, k) => {
    const b = f.v[(k + 1) % f.v.length], key = a < b ? `${a},${b}` : `${b},${a}`;
    if (!seams.has(key)) {
      const s = { a, b, side: [] };
      seams.set(key, s);
      for (const v of [a, b]) { if (!lines.has(v)) lines.set(v, []); lines.get(v).push(s); }
    }
    seams.get(key).side.push({ f, fi, inset: pieces[fi]?.insets?.[k] ?? (glass.gap || 0) / 2 });
    if (!around.has(a)) around.set(a, []);
    around.get(a).push(plane(f, 0));
    if (held(fi)) touch.set(a, true);
    vn.set(a, add(vn.get(a) || [0, 0, 0], f.n));
  }));
  const junction = (v) => (lines.get(v)?.length || 0) >= 3;

  // Chains: lines joined end to end through nodes on just two lines (a
  // curve, or a straight run), from a junction (or rim corner) to the next.
  const used = new Set(), chains = [];
  const walk = (v0, s0) => {
    const nodes = [v0], segs = [];
    let v = v0, s = s0;
    for (;;) {
      used.add(s);
      segs.push(s);
      v = s.a === v ? s.b : s.a;
      nodes.push(v);
      const L = lines.get(v);
      if (v === v0 || L.length !== 2) break;
      const next = L[0] === s ? L[1] : L[0];
      if (used.has(next)) break;
      s = next;
    }
    chains.push({ nodes, segs });
  };
  for (const [v, L] of lines) if (L.length !== 2) for (const s of L) if (!used.has(s)) walk(v, s);
  for (const s of seams.values()) if (!used.has(s)) walk(s.a, s);

  for (const ch of chains) {
    const P = ch.nodes.map(X);
    // Each line along the chain, in its direction: across it (side), its
    // normal (m), and the outside face of the glass either side.
    const seg = ch.segs.map((S, j) => {
      const A = P[j], B = P[j + 1], dv = sub(B, A), len = Math.hypot(...dv);
      const d = len > 1e-9 ? mul(dv, 1 / len) : [1, 0, 0];
      let m = S.side.reduce((q, x) => add(q, x.f.n), [0, 0, 0]);
      m = norm(sub(m, mul(d, dot(m, d))));
      const side = norm(cross(d, m));
      const pick = (g) => { const x = S.side.find((q) => g * dot(sub(q.f.c, A), side) > 0); return x ? plane(x.f, x.inset) : null; };
      return { A, d, len, m, side, L: pick(-1), R: pick(1) };
    });
    const total = seg.reduce((q, g) => q + g.len, 0);
    if (total < 1e-6 || !ch.segs.some((S) => S.side.some((x) => held(x.fi)))) continue;
    const two = seg.every((g) => g.L && g.R);
    const gapMin = two ? Math.min(...seg.map((g) => g.L.inset + g.R.inset)) : 0;
    const rw = o.ridge && gapMin > 0.5 ? Math.min(0.8 * gapMin, hw) / 2 : 0, rh = Math.min(0.6 * t, 2);

    // Stations: every node along the chain (mitred between its lines), and
    // where the strip starts and stops, clear of the junctions at its ends.
    const node = (j) => {
      const g0 = seg[Math.max(0, j - 1)], g1 = seg[Math.min(seg.length - 1, j)];
      const d = norm(add(g0.d, g1.d)), m = norm(sub(add(g0.m, g1.m), mul(d, dot(add(g0.m, g1.m), d))));
      const side = norm(cross(d, m)), miter = 1 / Math.max(0.5, dot(side, g1.side));
      return { p: P[j], m, side, miter, L: [g0.L, g1.L].filter(Boolean), R: [g0.R, g1.R].filter(Boolean) };
    };
    const inside = (g, s) => ({ p: add(g.A, mul(g.d, s)), m: g.m, side: g.side, miter: 1, L: g.L ? [g.L] : [], R: g.R ? [g.R] : [] });
    const st = [];
    let s0 = junction(ch.nodes[0]) ? o.clear : 0, s1 = junction(ch.nodes[P.length - 1]) ? total - o.clear : total;
    if (s1 - s0 < 2) s0 = s1 = -1;
    let acc = 0;
    for (let j = 0; j < seg.length; j++) {
      st.push({ s: acc, ...node(j) });
      for (const c of [s0, s1]) if (c > acc + 0.05 && c < acc + seg[j].len - 0.05) st.push({ s: c, ...inside(seg[j], c - acc) });
      acc += seg[j].len;
    }
    st.push({ s: total, ...node(P.length - 1) });

    // The glass's outside face either side, x mm across; with no glass on a
    // side, a lip the glass's thickness further in.
    const face = (S, list, other, x) => {
      const p = add(S.p, mul(S.side, x * S.miter));
      if (list.length) return Math.max(...list.map((pl) => zOf(pl, p, S.m)));
      return Math.max(...other.map((pl) => zOf(pl, p, S.m))) - t;
    };
    const gl = (S, x) => face(S, S.L, S.R, x), gr = (S, x) => face(S, S.R, S.L, x);
    // The base: an air gap clear of the glass across its width, and the
    // same thickness all along.
    const levels = (S) => {
      const bottom = Math.max(gl(S, -hw), gl(S, 0), gr(S, 0), gr(S, hw)) + o.gap;
      return { bottom, top: bottom + thick };
    };
    // Outlines across the rib (x across, z out from the glass), counter-
    // clockwise.
    const baseOf = (S) => { const { bottom, top } = levels(S); return [[-hw, bottom], [hw, bottom], [hw, top], [-hw, top]]; };
    const stripOf = (S) => {
      const zc = levels(S).bottom + 0.5;
      if (!rw) return [[-hw, gl(S, -hw)], [0, Math.max(gl(S, 0), gr(S, 0))], [hw, gr(S, hw)], [hw, zc], [-hw, zc]];
      const zr = Math.min(gl(S, -rw), gr(S, rw)) - rh;
      return [[-hw, gl(S, -hw)], [-rw, gl(S, -rw)], [-rw, zr], [rw, zr], [rw, gr(S, rw)], [hw, gr(S, hw)], [hw, zc], [-hw, zc]];
    };
    // At a junction the base runs on past the node, half its width, so the
    // ribs meeting there overlap.
    const past = (S, d) => ({ ...S, s: S.s + d, p: add(S.p, mul(norm(sub(S === st[0] ? st[1].p : st[st.length - 2].p, S.p)), -Math.abs(d))) });
    const ends = [junction(ch.nodes[0]) ? [past(st[0], -hw)] : [], junction(ch.nodes[P.length - 1]) ? [past(st[st.length - 1], hw)] : []];
    extrude([...ends[0], ...st, ...ends[1]], baseOf);
    if (s0 >= 0) extrude(st.filter((S) => S.s >= s0 - 1e-6 && S.s <= s1 + 1e-6), stripOf);
  }

  // Lofts an outline along stations into a closed solid.
  function extrude(st, outline) {
    if (st.length < 2) return;
    const O = st.map(outline), n = O[0].length;
    const R = st.map((S, k) => O[k].map(([x, z]) => add(add(S.p, mul(S.side, x * S.miter)), mul(S.m, z))));
    const list = [];
    for (let k = 0; k + 1 < R.length; k++) for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      list.push([R[k][j], R[k][i], R[k + 1][i]], [R[k][j], R[k + 1][i], R[k + 1][j]]);
    }
    const last = R.length - 1;
    for (const [a, b, c] of triangulate(O[0])) list.push([R[0][a], R[0][b], R[0][c]]);
    for (const [a, b, c] of triangulate(O[last])) list.push([R[last][a], R[last][c], R[last][b]]);
    solid(list);
  }

  // A boss at every junction, joining the ribs that meet there: a disc as
  // thick as the ribs' base, an air gap clear of the glass.
  for (const [v, nsum] of vn) {
    if (!junction(v) || !touch.has(v)) continue;
    // The ring is turned by the way round the axis, so it turns with the
    // lamp: a holder for some segments, turned one, fits the next ones.
    const c = X(v), m = norm(nsum), round = [-c[2], 0, c[0]], rl = Math.hypot(...round);
    const ref = Math.abs(m[1]) < 0.9 ? [0, 1, 0] : rl > 1e-6 ? mul(round, 1 / rl) : [1, 0, 0];
    const u = norm(cross(m, ref)), w = cross(m, u), K = 16, r = hw * 1.5;
    const ring = Array.from({ length: K }, (_, k) => add(c, add(mul(u, r * Math.cos((k / K) * 2 * Math.PI)), mul(w, r * Math.sin((k / K) * 2 * Math.PI)))));
    const planes = around.get(v) || [];
    // Clear of the glass at the node (each piece's plane there; a steep
    // one's plane further out says nothing about the glass).
    const zs = planes.filter((pl) => dot(pl.n, m) > 0.5).map((pl) => zOf(pl, c, m));
    const bottom = Math.max(...(zs.length ? zs : [hi])) + o.gap;
    const top = bottom + thick;
    const lo = ring.map((p) => add(p, mul(m, bottom))), up = ring.map((p) => add(p, mul(m, top)));
    const cb = add(c, mul(m, bottom)), ct = add(c, mul(m, top)), list = [];
    for (let k = 0; k < K; k++) {
      const j = (k + 1) % K;
      list.push([lo[k], lo[j], up[j]], [lo[k], up[j], up[k]], [ct, up[k], up[j]], [cb, lo[j], lo[k]]);
    }
    solid(list);
  }
  return tris;
}

/**
 * Which of the lamp's n repeats (segments) each piece lies in, by the angle
 * round the axis of its middle: 0 to n - 1, or -1 for a piece on the axis
 * (a cap), which is in none. The segments start where the pieces' middles
 * keep furthest from their bounds, so a piece on a mirror line falls
 * cleanly into one. A turn of one segment takes segment k to k + 1, so a
 * holder for segments 0..k-1 fits every k in a row round the lamp.
 */
export function segmentsOf(pieces, n) {
  const unit = (2 * Math.PI) / Math.max(1, n);
  const ths = pieces.map((p) => (Math.hypot(p.frame.c[0], p.frame.c[2]) < 1 ? null : p.th));
  const pos = (th, off) => ((((th - off) % unit) + unit) % unit) / unit;
  let best = 0, bestD = -1;
  for (let j = 0; j < 16; j++) {
    const off = (j / 16) * unit;
    let d = Infinity;
    for (const th of ths) if (th != null) { const x = pos(th, off); d = Math.min(d, x, 1 - x); }
    if (d > bestD + 1e-9) { bestD = d; best = off; }
  }
  return ths.map((th) => (th == null ? -1 : Math.floor(((((th - best) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / unit + 1e-9) % n));
}

/**
 * Binary STL of triangles, in millimetres, laid for printing as a bowl:
 * the lamp upside down (its top on the bed, Z = 0), so the pieces are laid
 * in from above. Counter-clockwise triangles seen from outside, as STL
 * wants.
 */
export function stl(tris) {
  // (x, y, z) → (x, z, −y): a turn, so outsides stay outside.
  const T = (p) => [p[0], p[2], -p[1]];
  let minZ = Infinity;
  for (const t of tris) for (const p of t) minZ = Math.min(minZ, -p[1]);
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
