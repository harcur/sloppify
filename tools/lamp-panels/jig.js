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
 *   piece's cut edge, or lean in where that would hook under the glass,
 *   and stand off it by the tolerance (tol) all the way down, since prints
 *   and cut glass are never exact. A tab is never thinner than a nozzle's
 *   line: in a narrow gap it gets lower, then takes some of the tolerance. A
 *   line with glass on one side only has a lip there; where the piece on
 *   the other side isn't held, the rib stops at the gap.
 * - Plastic melts far below what tacking takes, so round every node where
 *   three or more lines meet the rib drops to a bare wall, an air gap
 *   below the glass (every piece near by, as it lifts out); the walls
 *   meeting there cross under the node.
 * - A short line has no room for that, and the glass must rest on
 *   something: the cleared stretches shrink, only as far as they must, to
 *   leave each rib HOLD_PART of its length to hold with. On a small piece
 *   the ribs' tops stop at its middle, so they make a pad under it.
 *
 * Every rib is a closed solid; where they meet they overlap,
 * which slicers join. Coordinates are the lamp's (mm, y up). No DOM
 * access, so it runs under Node.
 */

import { sub, dot, cross, norm, add, mul } from './shape.js';
import { triangulate, glassFaces } from './render.js';

export const JIG_DEFAULTS = { width: 6, wall: 2, depth: 6, clear: 9, gap: 3, tol: 0.2, ridge: true };
// Plastic kept under the glass; the
// slope from a rib's top down to its wall (tan 50°); the steepest a held
// piece may be to the way out (cos, about 1°); and stations too close to
// tell apart.
const BAND = 3;
// The thinnest ridge a 0.4 mm nozzle prints, how low a ridge may get over
// the higher piece where the gap closes up, and the least room to the glass
// left where there isn't space for all of the tolerance (mm).
const NOZZLE = 0.4, LOWS = [0.4, 0.2], SNUG = 0.05;
// The part of every line the glass rests on, however short the line is.
const HOLD_PART = 0.4;
// How far a point is from a line.
const segDist = (p, a, b) => { const e = sub(b, a), l = dot(e, e), t = l ? Math.max(0, Math.min(1, dot(sub(p, a), e) / l)) : 0; return Math.hypot(...sub(p, add(a, mul(e, t)))); };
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
 * tol, ridge } (the rib's top and wall; how high the lowest glass stands off
 * the bed; how far from each node the rib keeps the air gap from the
 * glass; how far the tabs stand off the glass's edges; the tabs between
 * the pieces); hold: the faces (indices) whose
 * pieces it holds, every edge of each, or null for the whole lamp. Returns triangles [[a, b, c], ...], each counter-clockwise seen
 * from outside its solid, with up, across and margin (see releaseOf) and
 * floor (the bed's height along up), and ridges: how many lines between two
 * pieces it holds, and on how many the ridge had to give up some of the
 * tolerance (tight), only holds the lower piece (step) or has no room at all
 * (none); and lines: each line it has a rib along, for a cross-section
 * (cut.js): its points, the way across it at each stretch (h), the faces
 * left and right of it (L, R, or null), how its ridge came out, and how far
 * along (0 to 1) the middle of its longest strip under the glass is (mid).
 */
export function buildJig(mesh, pieces, glass, opts = {}, hold = null) {
  const o = { ...JIG_DEFAULTS, ...opts };
  const V = mesh.verts, X = (i) => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]];
  const [, hi] = glassFaces(glass), t = glass.thickness || 0.5, hw = o.width / 2;
  const tris = [];
  const held = (fi) => !hold || hold.has(fi);
  const heldFaces = mesh.faces.filter((f, fi) => held(fi));
  const { up: d, across, margin } = releaseOf(heldFaces, V);
  Object.assign(tris, { up: d, across, margin, floor: 0, ridges: { lines: 0, tight: 0, step: 0, none: 0 }, lines: [] });
  // One closed solid, its triangles all turned the same way; turned
  // outwards if they came out inwards (its volume is then negative).
  const solid = (list) => {
    let v = 0;
    for (const [a, b, c] of list) v += dot(a, cross(b, c));
    for (const T of list) tris.push(v < 0 ? [T[0], T[2], T[1]] : T);
  };
  // The outside face of a piece as a plane; the height (along up) of a
  // plane over the point q; the same with the plane moved the air gap out.
  const plane = (f, inset) => ({ n: f.n, k: dot(f.n, f.c) + hi, inset });
  const H = (pl, q, out = 0) => dot(q, d) + (pl.k + out - dot(pl.n, q)) / dot(pl.n, d);
  const graph = (pl) => dot(pl.n, d) < -FLAT;

  // Lines: their ends and the pieces either side; and round each node, its
  // lines.
  const seams = new Map(), lines = new Map();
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
    seams.get(key).side.push({ f, fi, from: a, inset: pieces[fi]?.insets?.[k] ?? (glass.gap || 0) / 2 });
  }));
  // The pieces as they're cut, on their outside face: they're flat, so the
  // points of a curve (and of most lines) are a little off them. ref: a
  // face's edge there, before the gap is taken off.
  const lay = (p) => ([x, y]) => add(add(p.frame.c, mul(p.frame.n, hi)), add(mul(p.frame.e1, x), mul(p.frame.e2, y)));
  const cuts = pieces.map((p) => (p.cut || p.ref || []).map(lay(p))), refs = pieces.map((p) => (p.ref || []).map(lay(p)));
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
      // (A piece's corners go round it counter-clockwise, so it's on the left
      // of a line it runs along forwards. Its middle can be on either side,
      // where the line is a curve.)
      const pick = (g) => {
        const x = S.side.find((q) => (q.from === ch.nodes[j]) === (g < 0));
        if (!x) return null;
        const pl = plane(x.f, x.inset);
        if (!graph(pl)) return null;
        const k = x.f.v.indexOf(x.from), a = refs[x.fi][k] || add(A, mul(x.f.n, hi)), b = refs[x.fi][(k + 1) % x.f.v.length] || add(B, mul(x.f.n, hi));
        return { pl, held: held(x.fi), fi: x.fi, a, e: norm(sub(b, a)) };
      };
      return { j, A, dir, len, lenH: Math.hypot(...horiz(dv)), h, L: pick(-1), R: pick(1) };
    });
    const total = seg.reduce((q, g) => q + g.len, 0);
    const L = seg[0].L, R = seg[0].R;
    if (total < 1e-6 || !(L?.held || R?.held)) continue;
    const tabs = o.ridge && L && R && Math.min(...seg.map((g) => g.L.pl.inset + g.R.pl.inset)) > 0.2;
    const lip = o.ridge && (!L || !R);
    // The pieces near the chain (whose outline on the bed comes near its):
    // nothing in their way as they lift out, and nothing within the air
    // gap of them where the rib keeps clear.
    const fl = P.map(flat), pad = 2 * hw + o.gap + 1;
    const bx = [Math.min(...fl.map((q) => q[0])) - pad, Math.max(...fl.map((q) => q[0])) + pad];
    const bz = [Math.min(...fl.map((q) => q[1])) - pad, Math.max(...fl.map((q) => q[1])) + pad];
    const close = [];
    mesh.faces.forEach((f, fi) => {
      const pl = plane(f, 0), O = outline[fi];
      if (!graph(pl)) return;
      if (O.every((q) => q[0] < bx[0]) || O.every((q) => q[0] > bx[1]) || O.every((q) => q[1] < bz[0]) || O.every((q) => q[1] > bz[1])) return;
      close.push({ pl, poly: O, low: Math.min(...f.v.map((v) => dot(X(v), d) + hi * dot(f.n, d))), own: fi === L?.fi || fi === R?.fi });
    });
    // The highest a point may be to keep the gap from every piece near by.
    // (Never lower than the gap under a piece's lowest corner: a steep
    // piece's plane runs on far below the piece.)
    const capOf = (q, gap) => {
      let z = Infinity;
      const f = flat(q);
      for (const O of close) if (near(f, O.poly, gap)) z = Math.min(z, Math.max(H(O.pl, q, gap), O.low - gap));
      return z;
    };
    // Whether a point is in the way of a piece the rib isn't for.
    const blocked = (q, z) => { const f = flat(q); return close.some((O) => !O.own && near(f, O.poly, 0) && z > H(O.pl, q) + 0.05); };
    const rh = Math.min(0.6 * t, 2), lipW = 1.5;

    // Stations: every node along the chain (mitred between its lines),
    // where the strip starts and stops, clear of the junctions at its
    // ends; each with its distance along the chain (s) and along the bed
    // (sh).
    const node = (j) => {
      const g0 = seg[Math.max(0, j - 1)], g1 = seg[Math.min(seg.length - 1, j)];
      const h = norm(add(g0.h, g1.h));
      return { j: Math.min(seg.length - 1, j), p: P[j], dir: norm(add(g0.dir, g1.dir)), h, miter: 1 / Math.max(0.5, dot(h, g1.h)) };
    };
    // (Near a node, turned part way to its mitre, so stations close to a
    // bend can't cross.)
    const inside = (g, s) => {
      const turn = 2 * hw + 1, w0 = g.j > 0 ? Math.max(0, 1 - s / turn) : 0, w1 = g.j < seg.length - 1 ? Math.max(0, 1 - (g.len - s) / turn) : 0;
      let h = g.h;
      if (w0 > 0) h = norm(add(mul(h, 1 - w0), mul(node(g.j).h, w0)));
      if (w1 > 0) h = norm(add(mul(h, 1 - w1), mul(node(g.j + 1).h, w1)));
      return { j: g.j, p: add(g.A, mul(g.dir, s)), dir: g.dir, h, miter: 1 / Math.max(0.5, dot(h, g.h)) };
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
    const sideAt = (S, first, g) => {
      const sd = seg[S.j][g < 0 ? 'L' : 'R'] || first, { pl } = sd, n = pl.n;
      let u = norm(cross(n, sd.e)), along = [sd.e];
      if (g * dot(u, S.h) < 0) u = mul(u, -1);
      const sn = norm(cross(S.h, d)), dt = dot(sd.e, sn);
      const proj = (v) => (Math.abs(dt) < 0.05 ? v : sub(v, mul(sd.e, dot(v, sn) / dt)));
      // Where the piece's edge crosses the rib's section here: of the cut
      // outline, the crossing nearest to where this edge would have it, or
      // that (past its ends).
      const Q0 = add(S.p, proj(sub(add(sd.a, mul(u, pl.inset)), S.p))), C = cuts[sd.fi];
      let Q = Q0, qd = 1;
      for (let i = 0; i < C.length; i++) {
        const a = C[i], b = C[(i + 1) % C.length], ha = dot(sub(a, S.p), sn), hb = dot(sub(b, S.p), sn);
        if ((ha > 0) === (hb > 0)) continue;
        const q = add(a, mul(sub(b, a), ha / (ha - hb))), m = Math.hypot(...sub(q, Q0));
        if (m >= qd) continue;
        // (At a corner of it, the edges either side.)
        const la = Math.hypot(...sub(q, a)), lb = Math.hypot(...sub(q, b)), E = (k) => norm(sub(C[(k + 1) % C.length], C[k % C.length]));
        qd = m; Q = q; along = [E(i), ...(la < NEAR ? [E(i + C.length - 1)] : []), ...(lb < NEAR ? [E(i + 1)] : [])];
      }
      if (g * dot(cross(n, along[0]), S.h) < 0) u = norm(mul(cross(n, along[0]), -1)); else u = norm(cross(n, along[0]));
      // (At a corner, the slope that leans the most away from the glass.)
      const slope = (w) => {
        const wt = dot(w, sn), e = Math.abs(wt) < 0.05 ? mul(n, -1) : sub(mul(n, -1), mul(w, -dot(n, sn) / wt)), ez = dot(e, d);
        return ez > 1e-6 ? dot(e, S.h) / S.miter / ez : 0;
      };
      const sl = g < 0 ? Math.max(...along.map(slope)) : Math.min(...along.map(slope));
      const at = (x) => add(S.p, mul(S.h, x * S.miter));
      const zf = (x) => H(pl, at(x));
      const xq = dot(sub(Q, S.p), S.h) / S.miter;
      const a = zf(xq + 1) - zf(xq), wide = Math.max(hw / Math.sqrt(1 + a * a), 0.6 * hw);
      // No further than just past the middle of the piece, where the rib
      // from its other side takes over.
      const mid = 0.55 * reach(outline[sd.fi], flat(S.p), flat(mul(S.h, g)));
      const ext = Math.min(wide, Math.max(mid, Math.abs(xq) + 0.4)), small = ext < wide;
      // How far along x the tolerance is, measured square to the edge the
      // tab faces: the cut edge's own face, or the way out where it leans.
      const v = norm(cross(d, S.dir)), across = Math.min(Math.abs(dot(u, S.h)), Math.abs(dot(v, S.h))) * S.miter;
      const fit = o.tol / Math.max(0.3, across), line = NOZZLE / Math.max(0.3, Math.abs(dot(v, S.h)) * S.miter);
      // The rib's top runs on from under the glass to the foot of the tab
      // (part: how much of the tolerance there's room for).
      const foot = (part = 1) => { const x = xq - g * fit * part; return [x, Math.min(dot(Q, d), zf(x))]; };
      return { fit, line, foot, held: sd.held, xq, zq: dot(Q, d), s: g < 0 ? Math.max(sl, 0) : Math.min(sl, 0), zf, at, end: g < 0 ? Math.min(-ext, xq - 0.4) : Math.max(ext, xq + 0.4), small, pl };
    };
    const lift = (z) => Math.max(z, floor + 1);
    const top = (S) => {
      const l = L && sideAt(S, L, -1), r = R && sideAt(S, R, 1), pts = [];
      let ridge = null;
      if (l?.held) pts.push([l.end, l.zf(l.end)]);
      if (l) pts.push([l.xq, l.zq]);
      if (tabs) {
        // The tab: up the two edges (as leant), each side the tolerance off
        // the glass, to rh over the lower one; lower where it would get
        // thinner than the nozzle's line, and where even a low one would,
        // nearer the glass.
        const over = Math.max(l.zq, r.zq), line = Math.max(l.line, r.line), both = l.fit + r.fit, least = both > 0 ? Math.min(1, SNUG / o.tol) : 0;
        const gapAt = (z) => r.xq + r.s * (z - r.zq) - l.xq - l.s * (z - l.zq);
        const partAt = (z) => (both > 0 ? Math.max(least, Math.min(1, (gapAt(z) - line) / both)) : 1);
        const fits = (z) => gapAt(z) - partAt(z) * both >= line - 1e-6;
        // (Steep glass leans over the gap, and there may be no room above
        // the higher piece: then a step up to it, which holds the lower one.)
        const low = LOWS.map((x) => over + x).find(fits) ?? (Math.abs(l.zq - r.zq) > 0.2 && fits(over) ? over : null);
        ridge = low == null ? 'none' : low === over ? 'step' : partAt(low) < 1 - 1e-6 ? 'tight' : 'full';
        if (low != null) {
          const part = partAt(low);
          let zt = low === over ? over : Math.max(Math.min(l.zq, r.zq) + rh, low);
          if (gapAt(zt) - part * both < line) zt = Math.max(low, low + (gapAt(low) - part * both - line) / (l.s - r.s));
          const a = l.foot(part), b = r.foot(part);
          pts.push(a, [a[0] + l.s * (zt - l.zq), zt], [b[0] + r.s * (zt - r.zq), zt], b);
        // (No room for one: the top runs straight across, with as many corners.)
        } else for (const f of [0.2, 0.4, 0.6, 0.8]) pts.push([l.xq + f * (r.xq - l.xq), l.zq + f * (r.zq - l.zq)]);
      } else if (lip && l) {
        const f = l.foot(), x = f[0] + l.s * rh;
        pts.push(f, [x, l.zq + rh], [x + lipW, l.zq + rh]);
      } else if (lip && r) {
        const f = r.foot(), x = f[0] + r.s * rh;
        pts.push([x - lipW, r.zq + rh], [x, r.zq + rh], f);
      }
      if (r) pts.push([r.xq, r.zq]);
      if (r?.held) pts.push([r.end, r.zf(r.end)]);
      return { ridge, pts: pts.map(([x, z]) => [x, lift(z)]), small: !!((l?.held && l.small) || (r?.held && r.small)) };
    };

    // At a junction the wall runs on past the node by half its thickness, so
    // the walls meeting there close the joint without sticking out past each
    // other's sides.
    const past = (S, k, g) => {
      const e = Math.max(0.3, o.wall / 2), away = mul(norm(sub(S.p, st[k].p)), e);
      return { ...S, p: add(S.p, away), s: S.s + g * e, sh: S.sh + g * Math.hypot(...horiz(away)) };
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
    // How far each stretch of the strip is from the junctions near by (not
    // just its ends: two can be nearer than that), as a part of the
    // distance asked for; 0 where it's in another piece's way.
    const nearJ = joints.filter(([, q]) => q[0] > bx[0] - o.clear && q[0] < bx[1] + o.clear && q[1] > bz[0] - o.clear && q[1] < bz[1] + o.clear).map(([v]) => X(v));
    const roomAt = (S) => {
      const end = Math.min(j0 ? S.s : Infinity, j1 ? total - S.s : Infinity);
      if (end < Math.min(0.12 * total, 1)) return 0;
      // (The rib's top, and its shoulders as near the glass as the gap.)
      const T = top(S), zt = Math.min(...T.pts.map((q) => q[1]));
      const at = (x, z) => { const q = add(S.p, mul(S.h, x * S.miter)); return add(q, mul(d, z - dot(q, d))); };
      if (T.pts.some(([x, z]) => blocked(at(x, z), z))) return 0;
      let far = Infinity;
      for (const [x, z] of shaped(T.pts, floor)) if (z > zt - o.gap - 0.5) for (const c of nearJ) far = Math.min(far, Math.hypot(...sub(at(x, z), c)));
      return o.clear > 0 ? far / o.clear : 1;
    };
    const K = Math.max(16, Math.ceil(total / 0.5)), least = Math.min(2, 0.2 * total);
    const room = Array.from({ length: K + 1 }, (_, k) => roomAt(stationAt((total * k) / K)));
    const runsFor = (part) => {
      const out = [];
      let from = -1;
      for (let k = 0; k <= K + 1; k++) {
        const ok = k <= K && room[k] > 0 && room[k] >= part - 1e-6;
        if (ok && from < 0) from = k;
        if (!ok && from >= 0) { if (((k - 1 - from) * total) / K >= least - 1e-9) out.push([(from * total) / K, ((k - 1) * total) / K]); from = -1; }
      }
      return out;
    };
    // The strip is where all of it is clear of the junctions; where that
    // leaves too little to hold the glass, the clear distance (and the air
    // gap with it) comes down until there's enough, or none is left.
    let part = 1, runs = runsFor(1);
    const long = (rs) => rs.reduce((q, [a, b]) => q + b - a, 0);
    while (long(runs) < HOLD_PART * total - 1e-6 && part > 0.02) {
      part = part > 0.1 ? part - 0.05 : part / 2;
      runs = runsFor(part);
    }
    const gap = Math.max(Math.min(o.gap, 0.5), o.gap * part);
    // (A strip's ends snap to a station near by: stations too close
    // together, either side of a bend, would cross.)
    const snap = (c) => st.find((S) => Math.abs(S.s - c) < NEAR)?.s ?? c;
    const put = (s) => { s = snap(s); if (!st.some((S) => S.s === s)) st.push(stationAt(s)); return s; };
    for (const run of runs) { run[0] = put(run[0]); run[1] = put(run[1]); }
    // A station at every corner of the cut pieces beside the strip: on a
    // curve they aren't opposite the curve's own points, and a straight
    // stretch past one would run into the glass, or away from it.
    for (const [a, b] of runs) for (const sd of [L, R]) for (const v of sd ? cuts[sd.fi] : []) {
      const off = (s) => { const S = stationAt(s); return dot(sub(v, S.p), norm(cross(S.h, d))) * Math.sign(dot(norm(cross(S.h, d)), S.dir) || 1); };
      if (!P.some((q, i) => i && segDist(v, P[i - 1], q) < hi + 4)) continue;
      const m = Math.max(1, Math.ceil(b - a));
      for (let k = 0, s0 = a, f0 = off(a); k < m; k++) {
        const s1 = a + ((b - a) * (k + 1)) / m, f1 = off(s1);
        if (f0 > 0 && f1 <= 0) {
          let lo = s0, up = s1;
          for (let i = 0; i < 20; i++) { const mid = (lo + up) / 2; if (off(mid) > 0) lo = mid; else up = mid; }
          if (Math.hypot(...sub(stationAt(lo).p, v)) < hi + 4) put(lo);
        }
        s0 = s1; f0 = f1;
      }
    }
    // Where a small piece narrows the strip, stations close enough to
    // follow it.
    for (const [a, b] of runs) {
      const m = Math.min(16, Math.ceil((b - a) / 1.2)), mid = Array.from({ length: m + 1 }, (_, k) => a + ((b - a) * k) / m);
      const small = mid.map((s) => top(stationAt(s)).small);
      mid.forEach((s, k) => { if (small[k] || small[k - 1] || small[k + 1]) put(s); });
    }
    // The clear stretches are what the strips leave, overlapping them a
    // little.
    const gaps = [];
    let at = 0;
    for (const [a, b] of runs) {
      const lap = Math.min(1, 0.25 * (b - a));
      if (a > at + 1e-6) gaps.push([at, a + lap]);
      at = b - lap;
      if (b >= total - 1e-6) at = total;
    }
    if (at < total - 1e-6) gaps.push([at, total]);
    for (const gp of gaps) { gp[0] = put(gp[0]); gp[1] = put(gp[1]); }
    st.sort((a, b) => a.s - b.s);

    const between = ([a, b]) => st.filter((S) => S.s >= a - 1e-6 && S.s <= b + 1e-6);
    for (const g of gaps) {
      // A bare wall, its top one straight slope the gap under all the glass
      // over it: following the glass piece by piece made steps and spikes.
      const w = o.wall / 2, line = [...(g[0] < 1e-6 ? ends[0] : []), ...between(g), ...(g[1] > total - 1e-6 ? ends[1] : [])];
      const m = Math.max(2, Math.ceil((g[1] - g[0]) / 0.4));
      const probe = [...line, ...Array.from({ length: m }, (_, k) => stationAt(g[0] + ((g[1] - g[0]) * (k + 0.5)) / m))].map((S) => {
        const z = Math.min(...[-w, 0, w].map((x) => capOf(add(S.p, mul(S.h, x * S.miter)), gap)));
        return [S.sh, z];
      }).filter(([, z]) => Number.isFinite(z)).sort((p, q) => p[0] - q[0]);
      if (!probe.length) continue;
      const slopeTo = (k) => probe.reduce((q, [sh, z]) => Math.min(q, z - k * sh), Infinity);
      // (The slope that keeps the wall highest at its middle.)
      const mid = (probe[0][0] + probe[probe.length - 1][0]) / 2;
      let best = [0, slopeTo(0)];
      for (const [i, p] of probe.entries()) for (const q of probe.slice(i + 1)) {
        if (q[0] - p[0] < 0.5) continue;
        const k = Math.max(-2, Math.min(2, (q[1] - p[1]) / (q[0] - p[0]))), c = slopeTo(k);
        if (c + k * mid > best[1] + best[0] * mid) best = [k, c];
      }
      extrude(line, (S) => { const z = lift(best[1] + best[0] * S.sh); return [[-w, floor], [w, floor], [w, z], [-w, z]]; });
    }
    const kinds = [];
    for (const run of runs) extrude(between(run), (S) => { const T = top(S); if (T.ridge) kinds.push(T.ridge); return shaped(T.pts, floor); });
    const most = (k) => kinds.filter((x) => x === k).length > kinds.length / 2;
    const ridge = !o.ridge || !L || !R ? null : most('none') ? 'none' : most('step') ? 'step' : kinds.some((k) => k === 'tight') ? 'tight' : 'full';
    if (ridge) { tris.ridges.lines++; if (ridge !== 'full') tris.ridges[ridge]++; }
    const main = runs.reduce((a, b) => (!a || b[1] - b[0] > a[1] - a[0] ? b : a), null);
    tris.lines.push({ pts: P, h: seg.map((g) => g.h), L: L?.fi ?? null, R: R?.fi ?? null, ridge, mid: main ? (main[0] + main[1]) / 2 / total : 0.5 });
  }

  // Lofts an outline (x across, z up) along stations into a closed solid.
  function extrude(st, outline) {
    if (st.length < 2) return;
    const O = st.map(outline), n = O[0].length;
    const R = st.map((S, k) => O[k].map(([x, z]) => {
      const q = add(S.p, mul(S.h, x * S.miter));
      return add(q, mul(d, z - dot(q, d)));
    }));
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

/**
 * How many separate parts a holder for these faces (indices) comes out as:
 * the ribs join at the nodes, so pieces that share one are in one part.
 */
export function partsOf(faces, hold) {
  const up = new Map();
  const root = (v) => { while (up.has(v) && up.get(v) !== v) v = up.get(v); return v; };
  for (const fi of hold) for (const v of faces[fi].v) {
    if (!up.has(v)) up.set(v, v);
    up.set(root(v), root(faces[fi].v[0]));
  }
  return [...up].filter(([v, r]) => v === r).length;
}

// How far a line from p (on or near a polygon's edge) towards dir runs to
// the polygon's far side, in lengths of dir.
function reach(poly, p, dir) {
  let far = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], ex = poly[i][0] - a[0], ey = poly[i][1] - a[1];
    const det = dir[0] * ey - dir[1] * ex;
    if (Math.abs(det) < 1e-9) continue;
    const wx = a[0] - p[0], wy = a[1] - p[1], t = (wx * ey - wy * ex) / det, u = (wx * dir[1] - wy * dir[0]) / det;
    if (u >= -1e-6 && u <= 1 + 1e-6) far = Math.max(far, t);
  }
  return far;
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
