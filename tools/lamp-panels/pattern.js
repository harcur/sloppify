// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Flat cutting pattern from the panel mesh.
//
// Each panel is laid flat in its own plane, seen from outside the lamp. The
// mesh is the reference surface (one face of the glass, or its middle). At
// every edge shared with another panel the glass is cut back so that:
//   - neighbours leave the chosen gap between them (for lead or foil), and
//   - thick glass doesn't collide where panels meet at an angle.
// For a fold of angle a between the two panels, measured between their
// normals, the cut moves in by
//   gap / 2 / cos(a / 2)                    always, plus
//   thickness * tan(a / 2)                  if the glass lies on the side the fold closes towards
//   thickness / 2 * tan(a / 2)              if the reference is the middle of the glass.
// Edges on the top opening or bottom rim are not cut back.
//
// Sharp inside corners crack when the lead or solder around them heats and
// expands, so each one is cut as a curve (glass.round, the radius in mm),
// filling a little into the notch, and every piece whose point sits in that
// notch is rounded to match, so the gap between them keeps its width.
//
// No DOM access, so it runs under Node.

import { cross, dot, sub, norm, len, inPolygon } from './shape.js';
import { faceNeighbours } from './mesh.js';

export const WARN = { corner: 'corner', sharp: 'sharp', small: 'small', flat: 'flat', fit: 'fit' };

export function insetFor(angle, convex, glass) {
  const { thickness: t, gap: g, ref } = glass;
  const half = angle / 2;
  let extra = 0;
  if (ref === 'middle') extra = (t / 2) * Math.tan(half);
  else if ((ref === 'outer') === convex) extra = t * Math.tan(half);
  return g / 2 / Math.cos(half) + extra;
}

// Offsets every edge of a counter-clockwise polygon inwards by d[i].
// Returns null if the polygon turns inside out.
export function offsetPolygon(poly, d) {
  const n = poly.length;
  const lines = poly.map((p, i) => {
    const q = poly[(i + 1) % n];
    const dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy) || 1;
    const ux = dx / l, uy = dy / l;
    return { p: [p[0] - uy * d[i], p[1] + ux * d[i]], u: [ux, uy] };
  });
  const out = [];
  for (let i = 0; i < n; i++) {
    const A = lines[(i + n - 1) % n], B = lines[i];
    const den = A.u[0] * B.u[1] - A.u[1] * B.u[0];
    // Nearly straight on: the two offset lines would meet far away, so the
    // corner takes the middle of the two offsets instead.
    if (Math.abs(den) < 0.05) {
      const j = (i + n - 1) % n;
      out.push([poly[i][0] - (B.u[1] * d[i] + A.u[1] * d[j]) / 2, poly[i][1] + (B.u[0] * d[i] + A.u[0] * d[j]) / 2]);
      continue;
    }
    const s = ((B.p[0] - A.p[0]) * B.u[1] - (B.p[1] - A.p[1]) * B.u[0]) / den;
    out.push([A.p[0] + A.u[0] * s, A.p[1] + A.u[1] * s]);
  }
  for (let i = 0; i < n; i++) {
    const p = out[i], q = out[(i + 1) % n];
    const dx = q[0] - p[0], dy = q[1] - p[1];
    if (dx * lines[i].u[0] + dy * lines[i].u[1] <= 1e-6) return null;
  }
  return out;
}

const area2 = (poly) => poly.reduce((a, p, i) => { const q = poly[(i + 1) % poly.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

// Interior angles (degrees) of a counter-clockwise polygon.
export function angles(poly) {
  const n = poly.length;
  return poly.map((p, i) => {
    const a = poly[(i + n - 1) % n], b = poly[(i + 1) % n];
    const ux = a[0] - p[0], uy = a[1] - p[1], vx = b[0] - p[0], vy = b[1] - p[1];
    const ang = Math.atan2(vx * uy - vy * ux, ux * vx + uy * vy);
    return (((ang * 180) / Math.PI) + 360) % 360;
  });
}

function signature(poly) {
  const a = angles(poly);
  return poly.map((p, i) => { const q = poly[(i + 1) % poly.length]; return [Math.hypot(q[0] - p[0], q[1] - p[1]), a[i]]; });
}

function same(s1, s2, tolLen = 0.3, tolAng = 0.6) {
  const n = s1.length;
  if (n !== s2.length) return false;
  for (let shift = 0; shift < n; shift++) {
    let ok = true;
    for (let i = 0; i < n && ok; i++) {
      const a = s1[i], b = s2[(i + shift) % n];
      ok = Math.abs(a[0] - b[0]) < tolLen && Math.abs(a[1] - b[1]) < tolAng;
    }
    if (ok) return true;
  }
  return false;
}

export function groupLabel(i) {
  let s = '';
  i += 1;
  while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
  return s;
}

/**
 * mesh: from buildMesh (mesh.js). glass: { thickness, gap, ref: 'inner' | 'outer' | 'middle', round }.
 * Returns pieces (one per panel, same order as mesh.faces), groups of identical
 * pieces, and totals.
 */
export function buildPattern(mesh, glass) {
  const V = mesh.verts;
  const vx = (i) => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]];
  const nb = faceNeighbours(mesh);
  const pieces = mesh.faces.map((f, fi) => {
    const n = f.n, c = f.c;
    const pts = f.v.map(vx);
    let best = 0, e1 = [1, 0, 0];
    pts.forEach((p, i) => {
      const d = sub(pts[(i + 1) % pts.length], p), l = len(d);
      if (l > best) { best = l; e1 = d; }
    });
    e1 = norm(sub(e1, n.map((x) => x * dot(e1, n))));
    const e2 = cross(n, e1);
    const ref = pts.map((p) => { const d = sub(p, c); return [dot(d, e1), dot(d, e2)]; });
    const insets = f.v.map((a, i) => {
      // A curved panel shares no corners: it is cut back by half the gap all
      // round, and its neighbours are trimmed back from it (trimToCurves).
      if (f.loose) return insetFor(0, false, glass);
      const g = nb[fi][i];
      if (g < 0) return 0;
      const o = mesh.faces[g];
      const ang = Math.acos(Math.max(-1, Math.min(1, dot(n, o.n))));
      const mid = pts[i].map((x, k) => (x + pts[(i + 1) % pts.length][k]) / 2);
      const convex = dot(n, sub(o.c, mid)) < 0;
      return insetFor(ang, convex, glass);
    });
    const cut = offsetPolygon(ref, insets);
    let lead = 0;
    pts.forEach((p, i) => { if (nb[fi][i] >= 0) lead += len(sub(pts[(i + 1) % pts.length], p)); });
    const cy = c[1], th = Math.atan2(c[2], c[0]);
    return { face: fi, ref, insets, cut, warn: [], lead: lead / 2, drawn: f.kind >= 0, y: cy, th, frame: { c, e1, e2, n } };
  });
  const misfit = trimToCurves(mesh, pieces, glass);
  const tight = roundInsideCorners(mesh, pieces, glass);
  pieces.forEach((p, fi) => {
    const poly = p.cut || p.ref;
    if (tight.has(fi)) p.warn.push(WARN.corner);
    if (misfit.has(fi)) p.warn.push(WARN.fit);
    if (angles(poly).some((a) => a < 25)) p.warn.push(WARN.sharp);
    p.area = p.cut ? area2(p.cut) : 0;
    if (!p.cut || p.area < 100) p.warn.push(WARN.small);
    if (mesh.faces[fi].dev > 0.5) p.warn.push(WARN.flat);
    p.sig = signature(poly);
  });

  // Identical pieces (same edge lengths and angles in the same order) are cut from one template.
  const groups = [];
  const ry = (i) => Math.round(pieces[i].y * 10);
  const order = pieces.map((p, i) => i).sort((a, b) => ry(b) - ry(a) || ((pieces[a].th + 7) % 7) - ((pieces[b].th + 7) % 7));
  for (const i of order) {
    const p = pieces[i];
    let g = groups.find((G) => same(G.sig, p.sig));
    if (!g) { g = { sig: p.sig, members: [] }; groups.push(g); }
    g.members.push(i);
  }
  groups.forEach((g, gi) => {
    g.label = groupLabel(gi);
    g.members.forEach((m, k) => { pieces[m].group = gi; pieces[m].label = `${g.label}${g.members.length > 1 ? k + 1 : ''}`; });
    delete g.sig;
  });
  for (const p of pieces) delete p.sig;

  const totals = {
    pieces: pieces.length,
    shapes: groups.length,
    area: pieces.reduce((a, p) => a + p.area, 0),
    lead: pieces.reduce((a, p) => a + p.lead, 0),
    flat: mesh.maxDev ?? Math.max(0, ...mesh.faces.map((f) => f.dev)),
    warnings: pieces.filter((p) => p.warn.length).length,
  };
  return { pieces, groups, totals };
}

// Douglas-Peucker on a closed polygon: the corners that keep every dropped
// corner within tol of the outline.
function simplifyClosed(poly, tol) {
  const n = poly.length;
  if (n <= 4) return poly;
  // Start from the two corners farthest apart.
  let a = 0, b = 0, bd = -1;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const d = Math.hypot(poly[i][0] - poly[j][0], poly[i][1] - poly[j][1]);
    if (d > bd) { bd = d; a = i; b = j; }
  }
  const keep = new Set([a, b]);
  const run = (i, j) => {
    // Corners strictly between i and j going forward.
    const ids = [];
    for (let k = (i + 1) % n; k !== j; k = (k + 1) % n) ids.push(k);
    if (!ids.length) return;
    const p = poly[i], q = poly[j], dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy) || 1;
    let far = -1, fd = tol;
    for (const k of ids) {
      const d = Math.abs((poly[k][0] - p[0]) * dy - (poly[k][1] - p[1]) * dx) / l;
      if (d > fd) { fd = d; far = k; }
    }
    if (far < 0) return;
    keep.add(far);
    run(i, far);
    run(far, j);
  };
  run(a, b);
  run(b, a);
  return poly.filter((_, i) => keep.has(i));
}

// The outline grown by tol / 2 and then simplified within tol / 2: a few
// straight sides that stay outside the outline and within tol of it.
export function looseOutline(K, tol) {
  if (tol <= 0) return K;
  const grown = offsetPolygon(K, K.map(() => -tol / 2));
  return grown ? simplifyClosed(grown, tol / 2) : K;
}

const segX = (p, q, a, b) => {
  const r = [q[0] - p[0], q[1] - p[1]], s = [b[0] - a[0], b[1] - a[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-12) return null;
  const t = ((a[0] - p[0]) * s[1] - (a[1] - p[1]) * s[0]) / den, u = ((a[0] - p[0]) * r[1] - (a[1] - p[1]) * r[0]) / den;
  return t > 1e-9 && t < 1 - 1e-9 && u > 1e-9 && u < 1 - 1e-9 ? { t, u, p: [p[0] + r[0] * t, p[1] + r[1] * t] } : null;
};

// N less T (both counter-clockwise): walks N's outline and, where it enters
// T, follows T's outline backwards until it comes out again. The largest
// piece left, or null if nothing is.
export function subtractPoly(N, T) {
  const xs = [];
  N.forEach((p, i) => T.forEach((a, j) => {
    const x = segX(p, N[(i + 1) % N.length], a, T[(j + 1) % T.length]);
    if (x) xs.push({ i, j, t: x.t, u: x.u, p: x.p });
  }));
  const inT = (q) => inPolygon(T, q[0], q[1]);
  if (!xs.length) return N.every(inT) ? null : N;
  // Both outlines with the crossings put in, cross-linked.
  const build = (poly, key, par) => {
    const out = [];
    poly.forEach((p, i) => {
      out.push({ p });
      xs.filter((x) => x[key] === i).sort((a, b) => a[par] - b[par]).forEach((x) => { const node = { p: x.p, x }; x[key === 'i' ? 'nN' : 'nT'] = node; out.push(node); });
    });
    out.forEach((v, k) => { v.k = k; });
    return out;
  };
  const LN = build(N, 'i', 't'), LT = build(T, 'j', 'u');
  const pieces = [];
  const used = new Set();
  for (let s0 = 0; s0 < LN.length; s0++) {
    if (LN[s0].x || used.has(s0) || inT(LN[s0].p)) continue;
    const poly = [];
    let k = s0, onN = true, guard = 0;
    while (guard++ < 4 * (LN.length + LT.length)) {
      const L = onN ? LN : LT, v = L[k];
      if (onN && k === s0 && poly.length) break;
      poly.push(v.p);
      if (onN) used.add(k);
      if (v.x && poly.length > 1) {
        // Switch outlines at a crossing: onto T going backwards, or back onto N.
        if (onN) { onN = false; k = (v.x.nT.k - 1 + LT.length) % LT.length; } else { onN = true; k = (v.x.nN.k + 1) % LN.length; }
        continue;
      }
      k = onN ? (k + 1) % LN.length : (k - 1 + LT.length) % LT.length;
    }
    if (poly.length >= 3) pieces.push(poly);
  }
  if (!pieces.length) return null;
  return pieces.reduce((a, b) => (Math.abs(area2(b)) > Math.abs(area2(a)) ? b : a));
}

// Where the line through o along d first meets the outline L: the crossing
// nearest o, with the edge it is on and how far along it.
function lineHit(o, d, L) {
  let best = null;
  L.forEach((a, j) => {
    const b = L[(j + 1) % L.length], s = [b[0] - a[0], b[1] - a[1]];
    const den = d[0] * s[1] - d[1] * s[0];
    if (Math.abs(den) < 1e-12) return;
    const t = ((a[0] - o[0]) * s[1] - (a[1] - o[1]) * s[0]) / den, u = ((a[0] - o[0]) * d[1] - (a[1] - o[1]) * d[0]) / den;
    if (u < 0 || u >= 1) return;
    if (!best || Math.abs(t) < Math.abs(best.t)) best = { t, j, u, p: [o[0] + d[0] * t, o[1] + d[1] * t] };
  });
  return best;
}

// Where a side running on from corner o meets the outline L; a side that
// misses it, or meets it far off, goes to its nearest point instead.
function meet(o, d, L) {
  const h = lineHit(o, d, L);
  let best = null, bd = Infinity;
  L.forEach((a, j) => {
    const b = L[(j + 1) % L.length], ux = b[0] - a[0], uy = b[1] - a[1], l2 = ux * ux + uy * uy || 1;
    const u = Math.max(0, Math.min(1 - 1e-9, ((o[0] - a[0]) * ux + (o[1] - a[1]) * uy) / l2));
    const p = [a[0] + ux * u, a[1] + uy * u], dd = Math.hypot(p[0] - o[0], p[1] - o[1]);
    if (dd < bd) { bd = dd; best = { t: -1, j, u, p }; }
  });
  return h && Math.abs(h.t) <= bd * 2 + 3 ? h : best;
}

// True if no two sides of the outline cross.
function simple(poly) {
  const n = poly.length;
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue;
    if (segX(poly[i], poly[(i + 1) % n], poly[j], poly[(j + 1) % n])) return false;
  }
  return true;
}

/**
 * Every piece next to a curved panel follows it with a few straight sides,
 * in place: the sides it shares with the panel's traced outline are swapped
 * for the panel's outline, grown by half the gap and simplified within the
 * fit tolerance (looseOutline). Between neighbours, the gap round the curve
 * is split along lines out from the panel's middle. Where that can't be
 * done, the piece is only trimmed back. Returns the pieces that still reach
 * into a curved panel.
 */
export function trimToCurves(mesh, pieces, glass) {
  const tol = glass.fit ?? 1.5, g = glass.gap;
  const misfit = new Set();
  mesh.faces.forEach((f, fi) => {
    const P = pieces[fi];
    if (!f.touch || !f.touch.length) return;
    const n = f.v.length, G = P.frame, R = P.ref;
    const toP = (F, [x, y]) => { const d = sub(F.c.map((c, k) => c + F.e1[k] * x + F.e2[k] * y), G.c); return [dot(d, G.e1), dot(d, G.e2)]; };
    const swaps = [], outs = [];
    let bad = false;
    for (const si of f.touch) {
      const S = pieces[si], T = mesh.faces[si].trace || [];
      const grown = offsetPolygon(S.ref, S.ref.map(() => -g / 2)) || S.ref;
      const K = grown.map((q) => toP(S.frame, q)), L = looseOutline(K, tol);
      outs.push({ K, L });
      // This piece's sides along the panel: b to a runs round its trace.
      const pairs = new Set(T.map((v, k) => `${T[(k + 1) % T.length]},${v}`));
      const along = f.v.map((v, i) => pairs.has(`${v},${f.v[(i + 1) % n]}`));
      if (!along.some(Boolean)) continue;
      if (along.every(Boolean)) { bad = true; break; }
      for (let i = 0; i < n && !bad; i++) {
        if (!along[i] || along[(i + n - 1) % n]) continue;
        let j = i;
        while (along[(j + 1) % n]) j = (j + 1) % n;
        const e = (j + 1) % n;
        // The sides either side run on (or stop short) to meet the curve, so
        // the gap to the next piece along stays as it was.
        const dir = (k, o) => { const a = R[o], b = R[k], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
        const ha = meet(R[i], dir(i, (i + n - 1) % n), L), hb = meet(R[e], dir(e, (e + 1) % n), L);
        if (!ha || !hb) { bad = true; break; }
        // Clockwise round L from a's crossing to b's.
        const path = [ha.p];
        if (!(ha.j === hb.j && hb.u < ha.u)) {
          const m = L.length, stop = (hb.j + 1) % m;
          let k = ha.j, guard = 0;
          for (;;) { path.push(L[k]); if (k === stop || guard++ > m) break; k = (k - 1 + m) % m; }
          if (guard > m) { bad = true; break; }
        }
        // Corners of the curve right by either end would leave a side too
        // short to cut back.
        const far = (q, r) => Math.hypot(q[0] - r[0], q[1] - r[1]) > 1;
        const mid = path.slice(1).filter((q) => far(q, ha.p) && far(q, hb.p));
        swaps.push({ i, e, path: [ha.p, ...mid, hb.p] });
      }
      if (bad) break;
    }
    let cut = null;
    if (!bad && swaps.length) {
      // The new outline, each corner with the inset of the side it starts:
      // none along the curve, as before on the sides that run on to it.
      const drop = new Set(), at = new Map();
      for (const { i, e, path } of swaps) {
        for (let k = i; k !== e; k = (k + 1) % n) drop.add(k);
        drop.add(e);
        at.set((i + n - 1) % n, { path, last: P.insets[e] });
      }
      const O = [], I = [];
      R.forEach((q, k) => {
        if (!drop.has(k)) { O.push(q); I.push(P.insets[k]); }
        const w = at.get(k);
        if (w) w.path.forEach((p2, m) => { O.push(p2); I.push(m === w.path.length - 1 ? w.last : 0); });
      });
      const keep = O.map((q, k) => Math.hypot(q[0] - O[(k + 1) % O.length][0], q[1] - O[(k + 1) % O.length][1]) > 1e-6);
      const O2 = O.filter((_, k) => keep[k]), I2 = I.filter((_, k) => keep[k]);
      if (O2.length >= 3 && area2(O2) > 0 && simple(O2)) cut = offsetPolygon(O2, I2);
      if (cut && !simple(cut)) cut = null;
    }
    if (cut) {
      // A side that runs on beside the curve before meeting it is trimmed
      // back too (from just inside the outline, which the new sides follow).
      for (const { L } of outs) {
        const L2 = offsetPolygon(L, L.map(() => 0.05));
        if (L2 && cut) cut = subtractPoly(cut, L2);
      }
      P.cut = cut;
    } else {
      // Otherwise only trimmed back from the curve.
      P.cut = offsetPolygon(R, P.insets);
      for (const { L } of outs) { if (P.cut) P.cut = subtractPoly(P.cut, L); }
    }
    P.trimmed = true;
    if (P.cut && outs.some(({ K }) => K.some(([x, y]) => inPolygon(P.cut, x, y)))) misfit.add(fi);
  });
  return misfit;
}

// Points along an arc round centre c from a to b, the way that passes
// nearer `side`, without a or b themselves.
function arcPoints(c, r, a, b, side) {
  const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
  let sweep = Math.atan2(b[1] - c[1], b[0] - c[0]) - a0;
  sweep = ((sweep + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
  const mid = (sw) => [c[0] + r * Math.cos(a0 + sw / 2), c[1] + r * Math.sin(a0 + sw / 2)];
  const d = (q) => Math.hypot(q[0] - side[0], q[1] - side[1]);
  const other = sweep > 0 ? sweep - 2 * Math.PI : sweep + 2 * Math.PI;
  if (d(mid(other)) < d(mid(sweep))) sweep = other;
  const k = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 24)));
  const out = [];
  for (let i = 1; i < k; i++) out.push([c[0] + r * Math.cos(a0 + (sweep * i) / k), c[1] + r * Math.sin(a0 + (sweep * i) / k)]);
  return out;
}

// Where the edge from p to q (q the corner) leaves the circle, nearest q; a
// line that only just misses (an edge running along the gap) touches at its
// nearest point.
function leaveCircle(p, q, c, r) {
  const dx = q[0] - p[0], dy = q[1] - p[1], fx = p[0] - c[0], fy = p[1] - c[1];
  const A = dx * dx + dy * dy, B = 2 * (fx * dx + fy * dy), C = fx * fx + fy * fy - r * r;
  const disc = B * B - 4 * A * C;
  if (A < 1e-9) return null;
  let s;
  if (disc >= 0) s = (-B + Math.sqrt(disc)) / (2 * A);
  else {
    s = -B / (2 * A);
    const x = p[0] + dx * s - c[0], y = p[1] + dy * s - c[1];
    if (Math.hypot(x, y) > r * 1.08 + 0.3) return null;
  }
  if (s < 0 || s > 1) return null;
  return [p[0] + dx * s, p[1] + dy * s];
}

/**
 * Rounds every inside corner of the cut outlines (see the top of this file),
 * in place. Returns the pieces whose inside corner is too tight to round.
 */
export function roundInsideCorners(mesh, pieces, glass) {
  const R0 = glass.round ?? 4;
  const tight = new Set();
  // The pieces at each mesh vertex, with the corner they have there.
  const at = new Map();
  mesh.faces.forEach((f, fi) => f.v.forEach((v, i) => { if (!at.has(v)) at.set(v, []); at.get(v).push([fi, i]); }));
  const repl = pieces.map(() => new Map());
  pieces.forEach((A, fi) => {
    const poly = A.cut;
    if (!poly) return;
    const n = poly.length, ang = angles(poly);
    // A curved panel's neighbours don't meet it at corners; a sharp inside
    // corner drawn into it is only flagged.
    if (mesh.faces[fi].loose) { if (ang.some((a) => a > 190)) tight.add(fi); return; }
    for (let i = 0; i < n; i++) {
      // A corner a few degrees past straight cuts as one gentle curve anyway.
      if (ang[i] <= 190) continue;
      const p = poly[i], a = poly[(i + n - 1) % n], b = poly[(i + 1) % n];
      const la = Math.hypot(a[0] - p[0], a[1] - p[1]), lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
      const u = [(a[0] - p[0]) / la, (a[1] - p[1]) / la], w = [(b[0] - p[0]) / lb, (b[1] - p[1]) / lb];
      const half = ((360 - ang[i]) * Math.PI) / 360;
      // As round as asked, but leaving most of each edge straight.
      const R = Math.min(R0, 0.4 * Math.min(la, lb) * Math.tan(half));
      // One that can't be rounded is flagged, unless it only just bends.
      const flag = () => { if (ang[i] > 200) tight.add(fi); };
      if (R0 <= 0) { flag(); continue; }
      if ((!A.trimmed && (R < Math.min(R0, 1.5) || R <= glass.gap + 0.3)) || half < Math.PI / 6) { flag(); continue; }
      // A trimmed piece's corners aren't the mesh's: rounded on its own, adding
      // no more glass into the notch than the gap can spare.
      if (A.trimmed) {
        const spare = Math.min(glass.fit ?? 1.5, glass.gap) / 2, grow = 1 / Math.sin(half) - 1;
        const r = Math.min(R, grow > 1e-6 ? spare / grow : R);
        if (r < 0.3) continue;
        const tt = r / Math.tan(half), mm = Math.hypot(u[0] + w[0], u[1] + w[1]);
        const cc = [p[0] + (((u[0] + w[0]) / mm) * r) / Math.sin(half), p[1] + (((u[1] + w[1]) / mm) * r) / Math.sin(half)];
        const T1 = [p[0] + u[0] * tt, p[1] + u[1] * tt], T2 = [p[0] + w[0] * tt, p[1] + w[1] * tt];
        repl[fi].set(i, [T1, ...arcPoints(cc, r, T1, T2, p), T2]);
        continue;
      }
      const t = R / Math.tan(half), m = Math.hypot(u[0] + w[0], u[1] + w[1]);
      const bis = [(u[0] + w[0]) / m, (u[1] + w[1]) / m];
      const c = [p[0] + (bis[0] * R) / Math.sin(half), p[1] + (bis[1] * R) / Math.sin(half)];
      const T1 = [p[0] + u[0] * t, p[1] + u[1] * t], T2 = [p[0] + w[0] * t, p[1] + w[1] * t];
      const own = [T1, ...arcPoints(c, R, T1, T2, p), T2];
      // The pieces with a point in this notch give way by as much.
      const F = A.frame, C3 = F.c.map((x, k) => x + F.e1[k] * c[0] + F.e2[k] * c[1]);
      const others = [];
      let ok = true;
      for (const [gi, j] of at.get(mesh.faces[fi].v[i]) || []) {
        if (gi === fi) continue;
        const B = pieces[gi];
        if (!B.cut) continue;
        const G = B.frame, d = sub(C3, G.c), cb = [dot(d, G.e1), dot(d, G.e2)], r = R - glass.gap;
        const m2 = B.cut.length, q = B.cut[j];
        if (Math.hypot(q[0] - cb[0], q[1] - cb[1]) <= r) continue;
        const P1 = leaveCircle(B.cut[(j + m2 - 1) % m2], q, cb, r), P2 = leaveCircle(B.cut[(j + 1) % m2], q, cb, r);
        if (!P1 || !P2) { ok = false; break; }
        others.push([gi, j, [P1, ...arcPoints(cb, r, P1, P2, q), P2]]);
      }
      if (!ok) { flag(); continue; }
      repl[fi].set(i, own);
      for (const [gi, j, pts] of others) repl[gi].set(j, pts);
    }
  });
  pieces.forEach((P, fi) => {
    if (!repl[fi].size) return;
    P.cut = P.cut.flatMap((q, i) => repl[fi].get(i) || [q]);
  });
  return tight;
}

// Packs one template per group into rows on sheets `width` mm wide and at
// most `pageHeight` mm tall (Infinity: one long sheet).
export function layoutSheet(pattern, width = 180, pageHeight = Infinity, gap = 8) {
  const items = pattern.groups.map((g, gi) => {
    const p = pattern.pieces[g.members[0]];
    const all = [...p.ref, ...(p.cut || [])];
    const minX = Math.min(...all.map((q) => q[0])), maxX = Math.max(...all.map((q) => q[0]));
    const minY = Math.min(...all.map((q) => q[1])), maxY = Math.max(...all.map((q) => q[1]));
    return { gi, piece: p, minX, maxY, w: maxX - minX, h: maxY - minY };
  });
  items.sort((a, b) => b.h - a.h || a.gi - b.gi);
  const pages = [[]];
  let x = 0, y = 0, rowH = 0;
  for (const it of items) {
    if (x > 0 && x + it.w > width) { x = 0; y += rowH + gap; rowH = 0; }
    if (y > 0 && y + it.h > pageHeight) { pages.push([]); x = 0; y = 0; rowH = 0; }
    it.x = x - it.minX; it.y = y + it.maxY;
    x += it.w + gap; rowH = Math.max(rowH, it.h);
    pages[pages.length - 1].push(it);
  }
  return pages.map((list) => ({
    items: list,
    width: Math.max(width, ...list.map((i) => i.w)),
    height: Math.max(0, ...list.map((i) => i.y - i.piece.ref.reduce((m, q) => Math.min(m, q[1]), Infinity))),
  }));
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const f2 = (v) => (Math.round(v * 100) / 100).toString();

/**
 * Standalone SVGs of the pattern at 1:1 in millimetres, one per page. Pieces
 * are shown from outside the lamp: dashed is the reference outline (middle
 * of the lead line), solid is the cut line, with cut edge lengths in mm.
 * text: { title, note, count(n), scale, page(i, n) } already translated.
 */
export function sheetSVG(pattern, text, { width = 180, pageHeight = Infinity } = {}) {
  const pages = layoutSheet(pattern, width, pageHeight);
  return pages.map((L, pi) => {
    const m = 10, head = 20, foot = 16;
    const W = L.width + 2 * m, H = L.height + head + foot + 2 * m;
    const out = [];
    out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${f2(W)}mm" height="${f2(H)}mm" viewBox="0 0 ${f2(W)} ${f2(H)}" font-family="sans-serif">`);
    out.push(`<rect width="${f2(W)}" height="${f2(H)}" fill="#fff"/>`);
    const title = pages.length > 1 ? `${text.title} · ${text.page(pi + 1, pages.length)}` : text.title;
    out.push(`<text x="${m}" y="${m + 5}" font-size="5">${esc(title)}</text>`);
    out.push(`<text x="${m}" y="${m + 11}" font-size="3" fill="#444">${esc(text.note)}</text>`);
    const P = (q, it) => [m + it.x + q[0], m + head + (it.y - q[1])];
    const pts = (poly, it) => poly.map((q) => P(q, it).map(f2).join(',')).join(' ');
    for (const it of L.items) {
      const p = it.piece, g = pattern.groups[it.gi];
      out.push(`<polygon points="${pts(p.ref, it)}" fill="none" stroke="#888" stroke-width="0.25" stroke-dasharray="1.2 0.8"/>`);
      if (p.cut) out.push(`<polygon points="${pts(p.cut, it)}" fill="none" stroke="#000" stroke-width="0.35"/>`);
      const poly = p.cut || p.ref;
      const cx = poly.reduce((a, q) => a + q[0], 0) / poly.length, cy = poly.reduce((a, q) => a + q[1], 0) / poly.length;
      const fs = Math.max(2, Math.min(6, Math.sqrt(Math.abs(p.area || 0)) / 5));
      const [lx, ly] = P([cx, cy], it);
      out.push(`<text x="${f2(lx)}" y="${f2(ly)}" font-size="${f2(fs)}" text-anchor="middle">${esc(g.label)}</text>`);
      if (g.members.length > 1) out.push(`<text x="${f2(lx)}" y="${f2(ly + fs * 0.9)}" font-size="${f2(fs * 0.6)}" text-anchor="middle" fill="#444">${esc(text.count(g.members.length))}</text>`);
      if (!p.cut) continue;
      p.cut.forEach((q, i) => {
        const r = p.cut[(i + 1) % p.cut.length];
        const l = Math.hypot(r[0] - q[0], r[1] - q[1]);
        if (l < 14) return;
        const nx = -(r[1] - q[1]) / l, ny = (r[0] - q[0]) / l;
        const [tx, ty] = P([(q[0] + r[0]) / 2 + nx * 2.4, (q[1] + r[1]) / 2 + ny * 2.4], it);
        let deg = (-Math.atan2(r[1] - q[1], r[0] - q[0]) * 180) / Math.PI;
        if (deg > 90) deg -= 180; else if (deg < -90) deg += 180;
        out.push(`<text x="${f2(tx)}" y="${f2(ty)}" font-size="2.2" text-anchor="middle" dominant-baseline="middle" fill="#444" transform="rotate(${f2(deg)} ${f2(tx)} ${f2(ty)})">${(Math.round(l * 10) / 10).toFixed(1)}</text>`);
      });
    }
    const sy = H - m - 4;
    out.push(`<path d="M${m} ${sy}h50M${m} ${sy - 2}v4M${m + 50} ${sy - 2}v4" stroke="#000" stroke-width="0.35" fill="none"/>`);
    out.push(`<text x="${m + 54}" y="${sy + 1}" font-size="3">${esc(text.scale)}</text>`);
    out.push('</svg>');
    return out.join('\n');
  });
}
