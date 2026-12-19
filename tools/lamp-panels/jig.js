// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

/**
 * A piece holder (jig) to 3D print: the pieces lie in it, outside face
 * down, in their places while they're tacked together from the inside at
 * the nodes. Holding the outside face means the outside of the lamp comes
 * out even when the glass varies in thickness.
 *
 * It's built round the way the glass lifts out once tacked (up): towards
 * the middle of the lamp, tilted for the most draft on every piece it
 * holds and, among the ways with enough, the lowest holder. Printed with
 * up up, on a bed beside the lamp, nothing overhangs:
 *
 * - Along every line runs a rib, one piece from node to node where lines
 *   meet (a curve is one rib): a top the width asked for, on a thin wall
 *   down to the bed, the two joined by a 50° slope. The top follows the
 *   outside face of the glass on each side, and between the pieces a tab
 *   rises into the gap so they can't slide. The tab is what's left of the
 *   gap once the glass's path out is taken away: its sides follow each
 *   piece's cut edge, or lean in where that would hook under the glass. A
 *   line with glass on one side only has a lip there; where the piece on
 *   the other side isn't held, the rib stops at the gap.
 * - Under each rib, the wall rises at 70° from a foot towards each end
 *   (the walls meeting at a junction hold each other up there), with
 *   pointed arches between feet on long ribs and a pointed window above:
 *   a light truss, not a solid wall.
 * - Plastic melts far below what tacking takes, so round every node where
 *   three or more lines meet the rib keeps an air gap from the glass (and
 *   from every piece near by, as it lifts out); the walls meeting there
 *   cross under the node.
 *
 * Every rib is a closed solid; where they meet they overlap,
 * which slicers join. Coordinates are the lamp's (mm, y up). No DOM
 * access, so it runs under Node.
 */

import { sub, dot, cross, norm, add, mul } from './shape.js';
import { triangulate, glassFaces } from './render.js';

export const JIG_DEFAULTS = { width: 6, wall: 2, depth: 6, clear: 9, gap: 3, ridge: true };
// Room left round the glass's edges; plastic kept under the glass; how
// high an arch must rise to be worth it, the feet between arches and the
// arches' sides (tan 70°); the struts round a window, how tall it must be
// to be worth it and its top's sides (tan 55°); the slope from a rib's
// top down to its wall (tan 50°); and the steepest a held piece may be to
// the way out (cos, about 1°).
const FIT = 0.3, BAND = 3;
const RISE = 4, FOOT = 4, STEEP = Math.tan((70 * Math.PI) / 180);
const STRUT = 4, WINDOW = 6, PEAK = Math.tan((55 * Math.PI) / 180);
const CHAMFER = Math.tan((50 * Math.PI) / 180), FLAT = 0.02, NEAR = 0.05;

/**
 * The way the held faces lift out of their holder (up) and how much draft
 * the steepest one has (margin: the cosine past square, at least 0 for it
 * to lift out at all), with a direction across for laying it on the bed.
 * Towards the axis from the middle of the faces, or along the axis for
 * the whole lamp; tilted for the most draft, and among tilts with enough
 * (15°), for the lowest holder.
 */
export function releaseOf(faces, verts) {
  let sx = 0, sz = 0, k = 0;
  for (const f of faces) {
    const r = Math.hypot(f.c[0], f.c[2]);
    if (r < 1) continue;
    sx += f.c[0] / r; sz += f.c[2] / r; k++;
  }
  const axial = !k || Math.hypot(sx, sz) / k < 0.05;
  const phi = Math.atan2(sz, sx), rad = [Math.cos(phi), 0, Math.sin(phi)];
  const at = (a) => [-Math.sin(a) * rad[0], -Math.cos(a), -Math.sin(a) * rad[2]];
  const angles = axial ? [0, Math.PI] : Array.from({ length: 361 }, (_, i) => (i / 360) * Math.PI);
  const vs = [...new Set(faces.flatMap((f) => f.v))];
  const cand = angles.map((a) => {
    const d = at(a);
    let m = Infinity, lo = Infinity, hi = -Infinity;
    for (const f of faces) m = Math.min(m, -dot(f.n, d));
    for (const v of vs) { const h = verts[v * 3] * d[0] + verts[v * 3 + 1] * d[1] + verts[v * 3 + 2] * d[2]; lo = Math.min(lo, h); hi = Math.max(hi, h); }
    return { a, d, m: faces.length ? m : 1, tall: hi - lo };
  });
  const best = Math.max(...cand.map((c) => c.m)), enough = Math.min(best, 0.26) - 1e-9;
  const ok = cand.filter((c) => c.m >= enough), low = Math.min(...ok.map((c) => c.tall));
  // Of the lowest (to within a hair), the middle one: the same whichever
  // segments are held, so a turned holder matches.
  const pick = ok.filter((c) => c.tall <= low + 1e-6);
  const c = pick[Math.floor((pick.length - 1) / 2)];
  return { up: c.d, across: axial ? [1, 0, 0] : [-rad[2], 0, rad[0]], margin: c.m };
}

/**
 * mesh: { verts, faces }; pieces: the pattern's pieces (insets per edge);
 * glass: { thickness, gap, ref }; opts: { width, wall, depth, clear, gap,
 * ridge } (the rib's top and wall; how high the lowest glass stands off
 * the bed; how far from each node the rib keeps the air gap from the
 * glass; the tabs between the pieces); hold: the faces (indices) whose
 * pieces it holds, every edge of each, or null for the whole lamp. Returns triangles [[a, b, c], ...], each counter-clockwise seen
 * from outside its solid, with up, across and margin (see releaseOf) and
 * floor (the bed's height along up).
 */
export function buildJig(mesh, pieces, glass, opts = {}, hold = null) {
  const o = { ...JIG_DEFAULTS, ...opts };
  const V = mesh.verts, X = (i) => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]];
  const [, hi] = glassFaces(glass), t = glass.thickness || 0.5, hw = o.width / 2;
  const tris = [];
  const held = (fi) => !hold || hold.has(fi);
  const heldFaces = mesh.faces.filter((f, fi) => held(fi));
  const { up: d, across, margin } = releaseOf(heldFaces, V);
  Object.assign(tris, { up: d, across, margin, floor: 0 });
  // One closed solid, its triangles all turned the same way; turned
  // outwards if they came out inwards (its volume is then negative).
  const solid = (list) => {
    let v = 0;
    for (const [a, b, c] of list) v += dot(a, cross(b, c));
    for (const T of list) tris.push(v < 0 ? [T[0], T[2], T[1]] : T);
  };
  // The outside face of a piece as a plane; the height (along up) of a
  // plane over the point q; the same with the plane moved the air gap out.
  const plane = (f, inset) => ({ n: f.n, k: dot(f.n, f.c) + hi, inset, c: f.c });
  const H = (pl, q, out = 0) => dot(q, d) + (pl.k + out - dot(pl.n, q)) / dot(pl.n, d);
  const graph = (pl) => dot(pl.n, d) < -FLAT;

  // Lines: their ends and the pieces either side; and round each node, its
  // lines, pieces and normal.
  const seams = new Map(), lines = new Map(), around = new Map();
  // Each piece's outside face, flat on the bed (for whether a point is
  // under it, as the glass lifts out).
  const by = cross(d, across), flat = (q) => [dot(q, across), dot(q, by)];
  const outline = mesh.faces.map((f) => f.v.map((v) => flat(add(X(v), mul(f.n, hi)))));
  mesh.faces.forEach((f, fi) => f.v.forEach((a, k) => {
    const b = f.v[(k + 1) % f.v.length], key = a < b ? `${a},${b}` : `${b},${a}`;
    if (!seams.has(key)) {
      const s = { a, b, side: [] };
      seams.set(key, s);
      for (const v of [a, b]) { if (!lines.has(v)) lines.set(v, []); lines.get(v).push(s); }
    }
    seams.get(key).side.push({ f, fi, inset: pieces[fi]?.insets?.[k] ?? (glass.gap || 0) / 2 });
    if (!around.has(a)) around.set(a, []);
    const pl = plane(f, 0);
    if (graph(pl)) around.get(a).push(pl);
  }));
  const junction = (v) => (lines.get(v)?.length || 0) >= 3;
  const joints = [...lines.keys()].filter(junction).map((v) => [v, flat(X(v))]);

  // The bed: the lowest held glass, less the height asked for.
  let low = Infinity;
  mesh.faces.forEach((f, fi) => {
    const pl = plane(f, 0);
    if (held(fi) && graph(pl)) for (const v of f.v) low = Math.min(low, H(pl, X(v)));
  });
  if (!Number.isFinite(low)) return tris;
  const floor = low - o.depth;
  tris.floor = floor;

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

  const horiz = (v) => sub(v, mul(d, dot(v, d)));
  for (const ch of chains) {
    const P = ch.nodes.map(X);
    // Each line along the chain: its direction, the way across it (h,
    // level with the bed), and the glass either side: held (the rib holds
    // it), there but not held, or none.
    const seg = ch.segs.map((S, j) => {
      const A = P[j], B = P[j + 1], dv = sub(B, A), len = Math.hypot(...dv);
      const dir = len > 1e-9 ? mul(dv, 1 / len) : [1, 0, 0];
      let m = S.side.reduce((q, x) => add(q, x.f.n), [0, 0, 0]);
      m = norm(sub(m, mul(dir, dot(m, dir))));
      const side = norm(cross(dir, m));
      let h = horiz(side);
      h = Math.hypot(...h) > 0.05 ? norm(h) : norm(cross(d, dir));
      const pick = (g) => {
        const x = S.side.find((q) => g * dot(sub(q.f.c, A), side) > 0);
        if (!x) return null;
        const pl = plane(x.f, x.inset);
        return graph(pl) ? { pl, held: held(x.fi), fi: x.fi } : null;
      };
      return { j, A, dir, len, lenH: Math.hypot(...horiz(dv)), h, L: pick(-1), R: pick(1) };
    });
    const total = seg.reduce((q, g) => q + g.len, 0);
    const L = seg[0].L, R = seg[0].R;
    if (total < 1e-6 || !(L?.held || R?.held)) continue;
    const tabs = o.ridge && L && R && Math.min(...seg.map((g) => g.L.pl.inset + g.R.pl.inset)) > 0.5;
    const lip = o.ridge && (!L || !R);
    // The other pieces round the chain's nodes: nothing under them (as
    // they lift out) comes nearer than the air gap.
    // (Every piece whose outline on the bed comes near the chain's.)
    const fl = P.map(flat), pad = 2 * hw + o.gap + 1;
    const bx = [Math.min(...fl.map((q) => q[0])) - pad, Math.max(...fl.map((q) => q[0])) + pad];
    const bz = [Math.min(...fl.map((q) => q[1])) - pad, Math.max(...fl.map((q) => q[1])) + pad];
    const others = [];
    mesh.faces.forEach((f, fi) => {
      if (fi === L?.fi || fi === R?.fi || !graph(plane(f, 0))) return;
      const O = outline[fi];
      if (O.every((q) => q[0] < bx[0]) || O.every((q) => q[0] > bx[1]) || O.every((q) => q[1] < bz[0]) || O.every((q) => q[1] > bz[1])) return;
      others.push({ pl: plane(f, 0), poly: O });
    });
    const capOf = (q) => {
      let z = Infinity;
      const f = flat(q);
      for (const O of others) if (near(f, O.poly, o.gap)) z = Math.min(z, H(O.pl, q, o.gap));
      return z;
    };
    const rh = Math.min(0.6 * t, 2), lipW = 1.5;

    // Stations: every node along the chain (mitred between its lines),
    // where the strip starts and stops, clear of the junctions at its
    // ends, and the arches' feet and tops; each with its distance along the
    // chain (s) and along the bed (sh).
    const node = (j) => {
      const g0 = seg[Math.max(0, j - 1)], g1 = seg[Math.min(seg.length - 1, j)];
      const h = norm(add(g0.h, g1.h));
      return { p: P[j], dir: norm(add(g0.dir, g1.dir)), h, miter: 1 / Math.max(0.5, dot(h, g1.h)) };
    };
    // (Near a node, turned part way to its mitre, so stations close to a
    // bend can't cross.)
    const inside = (g, s) => {
      const turn = 2 * hw + 1, w0 = g.j > 0 ? Math.max(0, 1 - s / turn) : 0, w1 = g.j < seg.length - 1 ? Math.max(0, 1 - (g.len - s) / turn) : 0;
      let h = g.h;
      if (w0 > 0) h = norm(add(mul(h, 1 - w0), mul(node(g.j).h, w0)));
      if (w1 > 0) h = norm(add(mul(h, 1 - w1), mul(node(g.j + 1).h, w1)));
      return { p: add(g.A, mul(g.dir, s)), dir: g.dir, h, miter: 1 / Math.max(0.5, dot(h, g.h)) };
    };
    const j0 = junction(ch.nodes[0]), j1 = junction(ch.nodes[P.length - 1]);
    const st = [];
    const cum = [];
    let acc = 0, accH = 0;
    for (let j = 0; j < seg.length; j++) {
      cum.push({ acc, accH });
      st.push({ s: acc, sh: accH, ...node(j) });
      acc += seg[j].len; accH += seg[j].lenH;
    }
    st.push({ s: total, sh: accH, ...node(P.length - 1) });
    const totalH = accH;

    // Across the rib at a station (x across, z up): where each held or
    // present piece's edge meets its outside face (q), which way its cut
    // edge runs up from there (slope, leant in to the way out where it
    // would hook), and the glass's outside face (zf).
    const sideAt = (S, sd, g) => {
      const { pl } = sd, n = pl.n;
      let u = norm(cross(n, S.dir));
      if (dot(u, sub(pl.c, S.p)) < 0) u = mul(u, -1);
      const sn = norm(cross(S.h, d)), dt = dot(S.dir, sn);
      const proj = (v) => (Math.abs(dt) < 0.05 ? v : sub(v, mul(S.dir, dot(v, sn) / dt)));
      const Q = add(S.p, proj(add(mul(u, pl.inset), mul(n, hi))));
      const e = proj(mul(n, -1)), ex = dot(e, S.h) / S.miter, ez = dot(e, d);
      const sl = ez > 1e-6 ? ex / ez : 0;
      const at = (x) => add(S.p, mul(S.h, x * S.miter));
      const zf = (x) => H(pl, at(x));
      const xq = dot(sub(Q, S.p), S.h) / S.miter;
      const a = zf(xq + 1) - zf(xq), ext = Math.max(hw / Math.sqrt(1 + a * a), 0.6 * hw);
      return { held: sd.held, xq, zq: dot(Q, d), s: g < 0 ? Math.max(sl, 0) : Math.min(sl, 0), zf, at, end: g < 0 ? Math.min(-ext, xq - 0.5) : Math.max(ext, xq + 0.5), pl };
    };
    const lift = (z) => Math.max(z, floor + 1);
    const top = (S) => {
      const l = L && sideAt(S, L, -1), r = R && sideAt(S, R, 1), pts = [];
      if (l?.held) pts.push([l.end, l.zf(l.end)]);
      if (l) pts.push([l.xq, l.zq]);
      if (tabs) {
        // The tab: up the two edges (as leant) to rh over the lower one,
        // or where they'd meet (left 0.2 mm apart).
        let zt = Math.max(Math.min(l.zq, r.zq) + rh, Math.max(l.zq, r.zq) + 0.3);
        // (Each side 0.3 mm back from the glass's edge, which is rough.)
        const xl = (z) => l.xq + FIT + l.s * (z - l.zq), xr = (z) => r.xq - FIT + r.s * (z - r.zq);
        if (xr(zt) - xl(zt) < 0.2 && l.s - r.s > 1e-9) zt = ((r.xq - FIT - r.s * r.zq) - (l.xq + FIT - l.s * l.zq) - 0.2) / (l.s - r.s);
        if (zt > Math.max(l.zq, r.zq) + 0.05 && xr(zt) - xl(zt) > 0.1) pts.push([xl(zt), zt], [xr(zt), zt]);
        else pts.push([l.xq + 0.4 * (r.xq - l.xq), l.zq + 0.4 * (r.zq - l.zq)], [l.xq + 0.6 * (r.xq - l.xq), l.zq + 0.6 * (r.zq - l.zq)]);
      } else if (lip && l) {
        const x = l.xq + FIT + l.s * rh;
        pts.push([x, l.zq + rh], [x + lipW, l.zq + rh]);
      } else if (lip && r) {
        const x = r.xq - FIT + r.s * rh;
        pts.push([x - lipW, r.zq + rh], [x, r.zq + rh]);
      }
      if (r) pts.push([r.xq, r.zq]);
      if (r?.held) pts.push([r.end, r.zf(r.end)]);
      // Kept clear of the glass: the air gap out from each piece's face
      // over the rib, and from every piece round a junction near by.
      const near = [];
      if (j0 && S.s < o.clear + 1e-6) near.push(...around.get(ch.nodes[0]));
      if (j1 && S.s > total - o.clear - 1e-6) near.push(...around.get(ch.nodes[P.length - 1]));
      const x0 = pts[0][0], x1 = pts[pts.length - 1][0];
      let zc = Infinity;
      for (const sd of [l, r]) if (sd) for (const x of sd.held ? [sd.end, sd.xq] : [sd.xq]) zc = Math.min(zc, H(sd.pl, sd.at(x), o.gap));
      const at = (x) => add(S.p, mul(S.h, x * S.miter));
      for (const pl of near) for (const x of [x0, 0, x1]) zc = Math.min(zc, H(pl, at(x), o.gap));
      for (const x of [x0, 0, x1]) zc = Math.min(zc, capOf(at(x)));
      zc = lift(zc);
      // How high an arch may rise: below the band under the glass and the
      // slope down to the wall.
      const cap = zc - BAND - Math.max(0, (x1 - x0) / 2 - o.wall / 2) * CHAMFER - 0.5;
      return { pts: pts.map(([x, z]) => [x, lift(Math.min(z, capOf(at(x))))]), x0, x1, zc, cap };
    };

    // At a junction the rib runs on past the node, half its width, so the
    // ribs meeting there overlap.
    const past = (S, k, g) => {
      const away = norm(sub(S.p, st[k].p)), p = add(S.p, mul(away, hw));
      return { ...S, p, s: S.s + g * hw, sh: S.sh + g * Math.hypot(...horiz(mul(away, hw))), end: true };
    };
    const ends = [j0 ? [past(st[0], 1, -1)] : [], j1 ? [past(st[st.length - 1], st.length - 2, 1)] : []];
    const stationAt = (s) => {
      let j = seg.findIndex((g, i) => s <= cum[i].acc + g.len + 1e-9);
      if (j < 0) j = seg.length - 1;
      const g = seg[j], f = s - cum[j].acc;
      return { s, sh: cum[j].accH + (g.len > 1e-9 ? (g.lenH * f) / g.len : 0), ...inside(g, f) };
    };
    // Across the rib: its top (left to right) on a thin wall, the two
    // joined by a slope of 50° (or the wall widened, down to the bed, where
    // there isn't room), so nothing overhangs.
    const shaped = (topPts, zb) => {
      const tp = topPts.map(([x, z]) => [x, Math.max(z, zb + 1)]);
      const x0 = tp[0][0], x1 = tp[tp.length - 1][0];
      const zt = Math.min(...tp.map((q) => q[1]));
      const sh = Math.min(zt - 0.2, Math.max(zt - BAND, zb + 0.4));
      // The wall on the line (or as near as the top allows), and a slope
      // out to each side of the top.
      const side = (x) => {
        const run = Math.max(0.1, Math.min(Math.abs(x) - Math.min(o.wall / 2, Math.abs(x) - 0.1), (sh - zb - 0.2) / CHAMFER));
        return [x - Math.sign(x) * run, Math.max(zb + 0.2, sh - run * CHAMFER)];
      };
      const [al, zl] = side(Math.min(x0, -0.2)), [ar, zr] = side(Math.max(x1, 0.2));
      return [[al, zb], [ar, zb], [ar, zr], [x1, sh], ...tp.slice().reverse(), [x0, sh], [al, zl]];
    };
    // The strip starts and stops where all of it is clear of the junction.
    // (Every junction near by, not just its ends: two can be nearer than
    // that.)
    const nearJ = joints.filter(([v, q]) => q[0] > bx[0] - o.clear && q[0] < bx[1] + o.clear && q[1] > bz[0] - o.clear && q[1] < bz[1] + o.clear).map(([v]) => X(v));
    const clearOfNodes = (S) => {
      // (The rib's top, and its shoulders as near the glass as the gap.)
      const T = top(S), zt = Math.min(...T.pts.map((q) => q[1]));
      return shaped(T.pts, floor).filter(([, z]) => z > zt - o.gap - 0.5).every(([x, z]) => {
        const q = add(S.p, mul(S.h, x * S.miter)), p = add(q, mul(d, z - dot(q, d)));
        return nearJ.every((c) => Math.hypot(...sub(p, c)) >= o.clear);
      });
    };
    const K = Math.max(1, Math.ceil(total / 0.5)), runs = [];
    let from = -1;
    for (let k = 0; k <= K; k++) {
      const s = (total * k) / K, ok = clearOfNodes(stationAt(s));
      if (ok && from < 0) from = s;
      if ((!ok || k === K) && from >= 0) { const to = ok ? s : (total * (k - 1)) / K; if (to - from >= 2) runs.push([from, to]); from = -1; }
    }
    // (A strip's ends snap to a station near by: stations too close
    // together, either side of a bend, would cross.)
    const snap = (c) => st.find((S) => Math.abs(S.s - c) < NEAR)?.s ?? c;
    for (const run of runs) for (let i = 0; i < 2; i++) { run[i] = snap(run[i]); if (!st.some((S) => S.s === run[i])) st.push(stationAt(run[i])); }
    st.sort((a, b) => a.s - b.s);

    // Under the rib, the wall rises at 60° from a foot towards each end,
    // as high as there's room (the walls meeting at a junction hold each
    // other up there, an arch through the node); between the feet, pointed
    // arches. All under the clear height less a band, and laid from each
    // end and from the middle out, so they're the same whichever end the
    // chain starts from.
    const tops = new Map(st.map((S) => [S, top(S)]));
    for (const E of [...ends[0], ...ends[1]]) tops.set(E, top(E));
    const e0 = ends[0][0], e1 = ends[1][0];
    const capIn = (sh) => {
      let k = st.findIndex((S) => S.sh >= sh - 1e-9);
      if (k < 0) k = st.length - 1;
      if (k === 0) return tops.get(st[0]).cap;
      const A = st[k - 1], B = st[k], f = B.sh - A.sh > 1e-9 ? (sh - A.sh) / (B.sh - A.sh) : 0;
      return tops.get(A).cap + f * (tops.get(B).cap - tops.get(A).cap);
    };
    const capAt = (sh) => {
      if (sh < 0 && e0) return Math.min(tops.get(e0).cap, capIn(0));
      if (sh > totalH && e1) return Math.min(tops.get(e1).cap, capIn(totalH));
      return capIn(sh);
    };
    const minCap = (a, b) => {
      let m = Math.min(capAt(a), capAt(b));
      for (const S of st) if (S.sh > a && S.sh < b) m = Math.min(m, tops.get(S).cap);
      return m;
    };
    // The ramps: from where the wall leaves the bed (r0, r1) up to the end
    // (and on past a junction).
    const sa = e0 ? e0.sh : 0, sb = e1 ? e1.sh : totalH;
    const ramp = (toward) => {
      const far = toward < 0 ? sa : sb, most = toward < 0 ? totalH / 2 - FOOT / 2 : totalH / 2 + FOOT / 2;
      let r = most;
      for (let i = 0; i < 8; i++) {
        const lo = Math.min(far, r), hi = Math.max(far, r);
        const lim = toward < 0 ? far + (minCap(lo, hi) - floor) / STEEP : far - (minCap(lo, hi) - floor) / STEEP;
        r = toward < 0 ? Math.min(r, lim) : Math.max(r, lim);
      }
      return Math.abs(r - far) * STEEP >= RISE ? r : far;
    };
    const r0 = ramp(-1), r1 = ramp(1);
    const arches = [];
    const lay = (a, b, depth) => {
      if (depth > 12 || b - a < (2 * RISE) / STEEP) return;
      const mid = (a + b) / 2;
      let w = Math.min((b - a) / 2, 40);
      for (let i = 0; i < 6; i++) w = Math.min(w, (minCap(mid - w, mid + w) - floor) / STEEP);
      if (w * STEEP >= RISE) {
        arches.push([mid - w, mid, mid + w]);
        lay(a, mid - w - FOOT, depth + 1);
        lay(mid + w + FOOT, b, depth + 1);
      } else {
        lay(a, mid - FOOT / 2, depth + 1);
        lay(mid + FOOT / 2, b, depth + 1);
      }
    };
    lay(Math.max(r0, 0) + FOOT, Math.min(r1, totalH) - FOOT, 0);
    const bottom = (sh) => {
      let z = floor;
      if (r0 > sa && sh < r0) z = Math.max(z, floor + STEEP * (r0 - sh));
      if (r1 < sb && sh > r1) z = Math.max(z, floor + STEEP * (sh - r1));
      for (const [a, , b] of arches) if (sh > a && sh < b) z = Math.max(z, floor + STEEP * Math.min(sh - a, b - sh));
      return z;
    };
    // A window in the wall above that: from STRUT over the bottom up to a
    // peak under the band, sides at 55°, in the middle of the chain. The
    // wall is then two overlapping solids, the one below the window's foot
    // and the one above its top, which leave the window between them.
    const wLo = (sh) => {
      let z = -Infinity;
      for (let i = -6; i <= 6; i++) { const u = (i / 6) * STRUT; z = Math.max(z, bottom(sh + u) + Math.sqrt(STRUT * STRUT - u * u)); }
      return z;
    };
    const shA = totalH / 2;
    const peakOver = () => Math.min(...[...ends[0], ...st, ...ends[1]].map((S) => tops.get(S).cap + PEAK * Math.abs(S.sh - shA)));
    let apex = peakOver();
    const wHi = (sh) => apex - PEAK * Math.abs(sh - shA);
    const tallest = () => { let t = 0; for (let k = 0; k <= 40; k++) { const sh = (totalH * k) / 40; t = Math.max(t, wHi(sh) - wLo(sh)); } return t; };
    // (Not where the chain runs up steeply: the window's top would be flat
    // across the wall there.)
    let win = tallest() >= WINDOW && seg.every((g) => g.lenH >= 0.3 * g.len);
    const kinks = [...arches.flat(), r0, r1];
    // Stations at every arch's feet and top, and where the window turns.
    const more = win ? [shA, ...kinks.flatMap((k) => [k - STRUT, k + STRUT])] : [];
    for (const sh of [...kinks, ...more]) {
      let j = seg.findIndex((g, i) => sh >= cum[i].accH - 1e-9 && sh <= cum[i].accH + g.lenH + 1e-9);
      if (j < 0 || seg[j].lenH < 1e-9) continue;
      const g = seg[j], s = cum[j].acc + (g.len * (sh - cum[j].accH)) / g.lenH;
      if (st.some((S) => Math.abs(S.s - s) < NEAR)) continue;
      const S = { s, sh, ...inside(g, s - cum[j].acc) };
      tops.set(S, top(S));
      st.push(S);
    }
    st.sort((a, b) => a.s - b.s);
    // (Under the band at every station.)
    if (win) { apex = peakOver(); win = tallest() >= WINDOW; }
    // Stations where the window's top meets the bottom, so the solid above
    // follows both.
    if (win) {
      const f = (sh) => wHi(sh) - bottom(sh), K = Math.ceil(totalH / 0.25);
      for (let k = 0; k < K; k++) {
        let a = (totalH * k) / K, b = (totalH * (k + 1)) / K;
        if (f(a) * f(b) >= 0) continue;
        for (let i = 0; i < 30; i++) { const m = (a + b) / 2; if (f(a) * f(m) <= 0) b = m; else a = m; }
        const sh = (a + b) / 2;
        let j = seg.findIndex((g, i) => sh >= cum[i].accH - 1e-9 && sh <= cum[i].accH + g.lenH + 1e-9);
        if (j < 0 || seg[j].lenH < 1e-9) continue;
        const g = seg[j], s = cum[j].acc + (g.len * (sh - cum[j].accH)) / g.lenH;
        if (st.some((S) => Math.abs(S.s - s) < NEAR)) continue;
        const S = { s, sh, ...inside(g, s - cum[j].acc) };
        tops.set(S, top(S));
        st.push(S);
      }
      st.sort((a, b) => a.s - b.s);
    }

    // The rib: kept clear of the glass all along, down to the bed (bar the
    // arches); and the strip the glass rests on, with its tabs, between
    // the clear stretches.
    const under = (sh) => (win ? Math.max(bottom(sh), wHi(sh)) : bottom(sh));
    const clearOf = (S) => { const T = tops.get(S); return shaped([[T.x0, T.zc], [T.x1, T.zc]], under(S.sh)); };
    const stripOf = (S) => shaped(tops.get(S).pts, under(S.sh));
    const belowOf = (S) => {
      const T = tops.get(S), zb = bottom(S.sh), q = shaped(T.pts.length && runs.some(([a, b]) => S.s >= a - 1e-6 && S.s <= b + 1e-6) ? T.pts : [[T.x0, T.zc], [T.x1, T.zc]], zb);
      const zt = Math.max(zb + 0.2, Math.min(q[2][1], q[q.length - 1][1], wLo(S.sh)));
      return [[q[0][0], zb], [q[1][0], zb], [q[1][0], zt], [q[0][0], zt]];
    };
    // The clear stretches are what the strips leave, overlapping them a
    // little.
    const gaps = [];
    let at = 0;
    for (const [a, b] of runs) { if (a > at + 1e-6) gaps.push([at, Math.min(a + 1, total)]); at = Math.max(at, b - 1); }
    if (at < total - 1e-6) gaps.push([at, total]);
    for (const gp of gaps) for (let i = 0; i < 2; i++) { gp[i] = snap(gp[i]); if (!st.some((S) => S.s === gp[i])) { const S = stationAt(gp[i]); tops.set(S, top(S)); st.push(S); } }
    st.sort((a, b) => a.s - b.s);
    // (With a window, the wall below it alone runs on past the junctions.)
    const tail = (E) => (win ? [] : E);
    for (const [a, b] of gaps) extrude([...(a < 1e-6 ? tail(ends[0]) : []), ...st.filter((S) => S.s >= a - 1e-6 && S.s <= b + 1e-6), ...(b > total - 1e-6 ? tail(ends[1]) : [])], clearOf);
    for (const [a, b] of runs) extrude(st.filter((S) => S.s >= a - 1e-6 && S.s <= b + 1e-6), stripOf);
    if (win) extrude([...ends[0], ...st, ...ends[1]], belowOf);
  }

  // Lofts an outline (x across, z up) along stations into a closed solid.
  function extrude(st, outline) {
    if (st.length < 2) return;
    const O = st.map(outline), n = O[0].length;
    const R = st.map((S, k) => O[k].map(([x, z]) => { const q = add(S.p, mul(S.h, x * S.miter)); return add(q, mul(d, z - dot(q, d))); }));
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

// Whether the point p is inside the polygon, or within r of it.
function near(p, poly, r) {
  let inside = false, d2 = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    const ex = b[0] - a[0], ey = b[1] - a[1], l = ex * ex + ey * ey;
    const t = l > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / l)) : 0;
    d2 = Math.min(d2, (p[0] - a[0] - t * ex) ** 2 + (p[1] - a[1] - t * ey) ** 2);
  }
  return inside || d2 <= r * r;
}

/**
 * Binary STL of triangles, in millimetres, laid for printing: the way the
 * glass lifts out up (Z), the bed at Z = 0. Counter-clockwise triangles
 * seen from outside, as STL wants.
 */
export function stl(tris) {
  // A turn, so outsides stay outside.
  const z = tris.up || [0, -1, 0], x = tris.across || [1, 0, 0], y = cross(z, x);
  const T = (p) => [dot(p, x), dot(p, y), dot(p, z)];
  let minZ = Infinity;
  for (const t of tris) for (const p of t) minZ = Math.min(minZ, dot(p, z));
  const buf = new ArrayBuffer(84 + 50 * tris.length), dv = new DataView(buf);
  const head = 'sloppify lamp panels piece holder, mm';
  for (let i = 0; i < head.length; i++) dv.setUint8(i, head.charCodeAt(i));
  dv.setUint32(80, tris.length, true);
  let at = 84;
  const put = (v) => { for (const q of v) { dv.setFloat32(at, q, true); at += 4; } };
  for (const t of tris) {
    const [a, b, c] = t.map(T).map((p) => [p[0], p[1], p[2] - (Number.isFinite(minZ) ? minZ : 0)]);
    put(norm(cross(sub(b, a), sub(c, a))));
    put(a); put(b); put(c);
    at += 2;
  }
  return new Uint8Array(buf);
}
