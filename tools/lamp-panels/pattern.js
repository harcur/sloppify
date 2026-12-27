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

import { cross, dot, add, sub, mul, norm, len } from './shape.js';
import { faceNeighbours } from './mesh.js';
import { colourRank, hexOf } from './tint.js';

export const WARN = { corner: 'corner', small: 'small', flat: 'flat' };

// Each vertex's way down onto the pieces round it: the middle of the ways
// they face. The shade curves off the flat glass, so a vertex isn't in the
// planes of the pieces; dropped straight onto each, their edges came apart
// (or ran into each other). Going the same way, they stay together, and only
// a step in height is left.
export function dropDirections(mesh) {
  const out = [];
  for (const f of mesh.faces) for (const v of f.v) out[v] = add(out[v] || [0, 0, 0], f.n);
  return out.map((m) => norm(m));
}
export function dropTo(p, m, f) {
  const a = dot(m, f.n), d = Math.abs(a) > 0.3 ? m : f.n;
  return sub(p, mul(d, dot(sub(p, f.c), f.n) / dot(d, f.n)));
}

export function insetFor(angle, convex, glass) {
  const { thickness: t, gap: g, ref } = glass;
  const half = angle / 2;
  let extra = 0;
  if (ref === 'middle') extra = (t / 2) * Math.tan(half);
  else if ((ref === 'outer') === convex) extra = t * Math.tan(half);
  return g / 2 / Math.cos(half) + extra;
}

// Offsets every edge of a counter-clockwise polygon inwards by d[i].
// An edge too short to survive (its neighbours' offsets meet before it
// starts) shrinks to a point: both its ends become where those meet, so
// the result keeps one point per corner (some repeated; see dedupe).
// Returns null if the polygon turns inside out.
export function offsetPolygon(poly, d) {
  const n = poly.length;
  const lines = poly.map((p, i) => {
    const q = poly[(i + 1) % n];
    const dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy) || 1;
    const ux = dx / l, uy = dy / l;
    return { p: [p[0] - uy * d[i], p[1] + ux * d[i]], u: [ux, uy] };
  });
  // Where the offsets of line a and line b meet, b starting at corner k.
  const meet = (a, b, k) => {
    const A = lines[a], B = lines[b];
    const den = A.u[0] * B.u[1] - A.u[1] * B.u[0];
    const mid = [poly[k][0] - (B.u[1] * d[b] + A.u[1] * d[a]) / 2, poly[k][1] + (B.u[0] * d[b] + A.u[0] * d[a]) / 2];
    // Nearly straight on: the two offset lines would meet far away, so the
    // corner takes the middle of the two offsets instead.
    if (Math.abs(den) < 0.05) return mid;
    const s = ((B.p[0] - A.p[0]) * B.u[1] - (B.p[1] - A.p[1]) * B.u[0]) / den;
    const x = [A.p[0] + A.u[0] * s, A.p[1] + A.u[1] * s];
    // Within about 20° of straight, different offsets either side (a curve
    // of short lines, each against a slightly different neighbour) would
    // still meet many times the offset away: the middle there too.
    const far = Math.hypot(x[0] - poly[k][0], x[1] - poly[k][1]) > 3 * Math.max(d[a], d[b], 0.1);
    return Math.abs(den) < 0.35 && far && A.u[0] * B.u[0] + A.u[1] * B.u[1] > 0 ? mid : x;
  };
  const live = new Array(n).fill(true);
  for (let round = 0; round < n; round++) {
    const ids = live.flatMap((v, i) => (v ? [i] : []));
    if (ids.length < 3) return null;
    const start = new Array(n);
    ids.forEach((k, m) => { start[k] = meet(ids[(m + ids.length - 1) % ids.length], k, k); });
    // A gone line's corners sit where the next one starts.
    for (let i = n - 1, next = null; i >= -n; i--) {
      const k = ((i % n) + n) % n;
      if (live[k]) next = start[k]; else if (next) start[k] = next;
    }
    let worst = -1, wv = 1e-6;
    ids.forEach((k, m) => {
      const a = start[k], b = start[ids[(m + 1) % ids.length]];
      const v = (b[0] - a[0]) * lines[k].u[0] + (b[1] - a[1]) * lines[k].u[1];
      if (v <= wv) { wv = v; worst = k; }
    });
    if (worst < 0) {
      // Too much turned inside out, not just short lines lost: give up.
      return area2(start) > 0 ? start : null;
    }
    live[worst] = false;
  }
  return null;
}

// Repeated points (lines shrunk to nothing) taken out.
export function dedupe(poly) {
  if (!poly) return poly;
  const out = poly.filter((p, i) => { const q = poly[(i + 1) % poly.length]; return Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-6; });
  return out.length >= 3 ? out : null;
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

// The gap at each seam on the inside of the lamp, where it's soldered first:
// from one piece's cut edge to the other's, across the seam (below 0 they
// overlap). Over a fold the outside always opens wider, by the glass's
// thickness, which is no fault, so that isn't counted.
function innerGaps(mesh, pieces, nb, glass) {
  const back = glass.ref === 'outer' ? glass.thickness : glass.ref === 'middle' ? glass.thickness / 2 : 0;
  // The cut edge nearest q (in the piece's plane), on the inside face.
  const at = (p, q) => {
    const C = p.cut;
    let bd = Infinity, best = null;
    C.forEach((a, i) => {
      const b = C[(i + 1) % C.length], x = b[0] - a[0], y = b[1] - a[1], l = x * x + y * y;
      const s = l ? Math.max(0, Math.min(1, ((q[0] - a[0]) * x + (q[1] - a[1]) * y) / l)) : 0;
      const r = [a[0] + x * s, a[1] + y * s], d = Math.hypot(r[0] - q[0], r[1] - q[1]);
      if (d < bd) { bd = d; best = r; }
    });
    const { c, e1, e2, n } = p.frame;
    return add(c, add(add(mul(e1, best[0]), mul(e2, best[1])), mul(n, -back)));
  };
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  pieces.forEach((p, fi) => p.seams.forEach((s, i) => {
    if (!s || s.to < fi) return;
    const o = pieces[s.to], v = mesh.faces[fi].v, w = mesh.faces[s.to].v;
    const j = nb[s.to].findIndex((g, k) => g === fi && w[k] === v[(i + 1) % v.length] && w[(k + 1) % w.length] === v[i]);
    if (j < 0 || !p.cut || !o.cut) return;
    const A = p.ref[i], B = p.ref[(i + 1) % v.length];
    const u = norm(add(mul(p.frame.e1, B[0] - A[0]), mul(p.frame.e2, B[1] - A[1])));
    // Out of piece p and into the other, in between the two planes.
    const out = norm(cross(u, norm(add(p.frame.n, o.frame.n))));
    const gap = dot(sub(at(o, mid(o.ref[j], o.ref[(j + 1) % w.length])), at(p, mid(A, B))), out);
    s.gap = gap;
    o.seams[j].gap = gap;
  }));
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
  const to = dropDirections(mesh);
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
    // Down onto the glass's plane, the way the neighbours' edges go too.
    const flat = pts.map((p, i) => dropTo(p, to[f.v[i]], f));
    const ref = flat.map((p) => { const d = sub(p, c); return [dot(d, e1), dot(d, e2)]; });
    // How each edge meets its neighbour: the step where the two flat pieces
    // stand at different heights, and (once they're cut) the gap inside.
    const seams = [];
    const insets = f.v.map((a, i) => {
      const g = nb[fi][i];
      if (g < 0) { seams.push(null); return 0; }
      const o = mesh.faces[g];
      // The fold across this edge: what the pieces do along it (a curve
      // running over the fold) takes no glass away, it makes a step.
      const u = norm(sub(flat[(i + 1) % pts.length], flat[i]));
      const across = (m) => norm(sub(m, mul(u, dot(m, u))));
      const A = across(n), Z = across(o.n);
      const ang = Math.acos(Math.max(-1, Math.min(1, dot(A, Z))));
      const convex = dot(Z, cross(u, n)) > 0;
      const step = Math.max(...[i, (i + 1) % pts.length].map((k) => len(sub(flat[k], dropTo(pts[k], to[f.v[k]], o)))));
      seams.push({ to: g, gap: glass.gap, step });
      return insetFor(ang, convex, glass);
    });
    const cut = offsetPolygon(ref, insets);
    let lead = 0;
    pts.forEach((p, i) => { if (nb[fi][i] >= 0) lead += len(sub(pts[(i + 1) % pts.length], p)); });
    const cy = c[1], th = Math.atan2(c[2], c[0]);
    return { face: fi, ref, insets, seams, dev: f.dev, cut, warn: [], lead: lead / 2, drawn: f.kind >= 0, tint: f.tint ?? null, y: cy, th, frame: { c, e1, e2, n } };
  });
  const tight = roundInsideCorners(mesh, pieces, glass);
  innerGaps(mesh, pieces, nb, glass);
  pieces.forEach((p, fi) => {
    p.cut = dedupe(p.cut);
    const poly = p.cut || p.ref;
    if (tight.has(fi)) p.warn.push(WARN.corner);
    p.area = p.cut ? area2(p.cut) : 0;
    if (!p.cut || p.area < 100) p.warn.push(WARN.small);
    // Out of flat by more than the solder can take up.
    if (mesh.faces[fi].dev > (glass.fit ?? 1.5)) p.warn.push(WARN.flat);
    p.sig = signature(poly);
  });

  // Identical pieces (same edge lengths and angles in the same order, and
  // the same glass) are cut from one template.
  const groups = [];
  const ry = (i) => Math.round(pieces[i].y * 10);
  const order = pieces.map((p, i) => i).sort((a, b) => ry(b) - ry(a) || ((pieces[a].th + 7) % 7) - ((pieces[b].th + 7) % 7));
  for (const i of order) {
    const p = pieces[i];
    let g = groups.find((G) => G.tint === p.tint && same(G.sig, p.sig));
    if (!g) { g = { sig: p.sig, tint: p.tint, members: [] }; groups.push(g); }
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
      if (R < Math.min(R0, 1.5) || R <= glass.gap + 0.3 || half < Math.PI / 6) { flag(); continue; }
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

/**
 * How well the pieces meet: every seam between two pieces once, with its
 * edges as [vertex, vertex] pairs, its inside gap (the furthest from the one asked for) and biggest step (mm), and
 * how much of the two is more than the gap that was asked for.
 */
export function seamFit(mesh, pattern, glass) {
  const out = new Map();
  pattern.pieces.forEach((p, a) => (p.seams || []).forEach((s, i) => {
    if (!s || s.to <= a) return;
    const v = mesh.faces[p.face].v, key = `${a},${s.to}`;
    let S = out.get(key);
    if (!S) out.set(key, S = { a, b: s.to, edges: [], gap: 0, step: 0 });
    S.edges.push([v[i], v[(i + 1) % v.length]]);
    if (S.edges.length === 1 || Math.abs(s.gap - glass.gap) > Math.abs(S.gap - glass.gap)) S.gap = s.gap;
    S.step = Math.max(S.step, s.step);
  }));
  return [...out.values()].map((S) => ({ ...S, over: Math.abs(S.gap - glass.gap) + S.step }));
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
      const fill = g.tint ? `fill="${hexOf(g.tint)}" fill-opacity="0.45"` : 'fill="none"';
      if (p.cut) out.push(`<polygon points="${pts(p.cut, it)}" ${fill} stroke="#000" stroke-width="0.35"/>`);
      const poly = p.cut || p.ref;
      const cx = poly.reduce((a, q) => a + q[0], 0) / poly.length, cy = poly.reduce((a, q) => a + q[1], 0) / poly.length;
      const fs = Math.max(2, Math.min(6, Math.sqrt(Math.abs(p.area || 0)) / 5));
      const [lx, ly] = P([cx, cy], it);
      out.push(`<text x="${f2(lx)}" y="${f2(ly)}" font-size="${f2(fs)}" text-anchor="middle">${esc(g.label)}</text>`);
      const sub = [g.members.length > 1 ? text.count(g.members.length) : '', g.tint && text.tint ? text.tint(g.tint) : ''].filter(Boolean).join(' · ');
      if (sub) out.push(`<text x="${f2(lx)}" y="${f2(ly + fs * 0.9)}" font-size="${f2(fs * 0.6)}" text-anchor="middle" fill="#222">${esc(sub)}</text>`);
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

/**
 * Every piece (each copy, not one per shape) as a bare closed outline, with
 * no text, marks or fill: a line drawing for a cutting tool that finds the
 * areas lines enclose, such as svg panels. 1:1 in millimetres, seen from
 * outside, laid out in rows by colour. The outline is drawn just outside
 * the cut line, so the area inside the stroke is the piece's true size.
 */
export function piecesSVG(pattern, { width = 400, gap = 4, stroke = 0.2 } = {}) {
  const order = pattern.pieces.map((p, i) => i).filter((i) => pattern.pieces[i].cut?.length >= 3);
  const rank = (i) => { const t = pattern.pieces[i].tint; return t ? colourRank(t) : -1; };
  order.sort((a, b) => rank(a) - rank(b) || pattern.pieces[a].group - pattern.pieces[b].group || a - b);
  const items = order.map((i) => {
    const cut = pattern.pieces[i].cut, poly = offsetPolygon(cut, cut.map(() => -stroke / 2)) || cut;
    const xs = poly.map((q) => q[0]), ys = poly.map((q) => q[1]);
    const minX = Math.min(...xs), maxY = Math.max(...ys);
    return { i, poly, minX, maxY, w: Math.max(...xs) - minX, h: maxY - Math.min(...ys), tint: pattern.pieces[i].tint };
  });
  let x = 0, y = 0, rowH = 0, prev;
  for (const it of items) {
    // A new row for each colour, so each colour's pieces sit together.
    if (x > 0 && (x + it.w > width || it.tint !== prev)) { x = 0; y += rowH + gap; rowH = 0; }
    it.x = x - it.minX; it.y = y + it.maxY;
    x += it.w + gap; rowH = Math.max(rowH, it.h); prev = it.tint;
  }
  const m = gap, W = Math.max(0, ...items.map((it) => it.x + it.minX + it.w)) + 2 * m, H = y + rowH + 2 * m;
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${f2(W)}mm" height="${f2(H)}mm" viewBox="0 0 ${f2(W)} ${f2(H)}">`];
  for (const it of items) {
    const d = it.poly.map((q, k) => `${k ? 'L' : 'M'}${f2(m + it.x + q[0])} ${f2(m + it.y - q[1])}`).join('');
    // The glass colour, as a hint for svg panels (it colours the panel); a
    // data attribute, so nothing else draws it.
    const colour = it.tint ? ` data-colour="${hexOf(it.tint)}"` : '';
    out.push(`<path d="${d}Z" fill="none" stroke="#000" stroke-width="${stroke}"${colour}/>`);
  }
  out.push('</svg>');
  return out.join('\n');
}
