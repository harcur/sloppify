// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

/**
 * A cross-section of the piece holder with the glass in it, straight across
 * a lead line, to inspect how they fit. It's cut from the holder's own
 * triangles (the ones in the STL) and the pieces as they're cut, not drawn
 * from the settings, so what it measures is what gets printed. No DOM
 * access, so it runs under Node.
 */

import { add, cross, dot, len, mul, norm, sub } from './shape.js';
import { triangulate, glassFaces } from './render.js';
import { hexOf } from './tint.js';

// How far above the rib's top the holder counts as its ridge (mm): less than
// the lowest ridge, more than the top's own triangles stray on a twisted rib.
const BESIDE = 0.12;

/** The point a part s (0 to 1) of the way along a line, and the way the line runs there. */
export function pointOn(line, s) {
  const P = line.pts, L = P.slice(1).map((p, i) => len(sub(p, P[i])));
  let d = Math.max(0, Math.min(1, s)) * L.reduce((a, b) => a + b, 0), i = 0;
  while (i < L.length - 1 && d > L[i]) { d -= L[i]; i++; }
  const dir = norm(sub(P[i + 1], P[i]));
  return { p: add(P[i], mul(dir, Math.min(d, L[i]))), dir, seg: i };
}

/** Of the holder's lines, the one nearest a point, and how far along it: { line (index), s, d }, or null. */
export function nearestLine(lines, q) {
  let best = null;
  lines.forEach((line, k) => {
    const P = line.pts, L = P.slice(1).map((p, i) => len(sub(p, P[i]))), total = L.reduce((a, b) => a + b, 0);
    let at = 0;
    for (let i = 0; i < L.length; at += L[i], i++) {
      if (!L[i]) continue;
      const e = sub(P[i + 1], P[i]), t = Math.max(0, Math.min(1, dot(sub(q, P[i]), e) / (L[i] * L[i]))), d = len(sub(q, add(P[i], mul(e, t))));
      if (!best || d < best.d) best = { line: k, s: (at + t * L[i]) / total, d };
    }
  });
  return best;
}

// A loop without the points along its straight stretches (where the
// triangles of one flat side meet).
function corners(loop) {
  const out = loop.slice();
  for (let i = 0; i < out.length && out.length > 2;) {
    const a = out[(i + out.length - 1) % out.length], b = out[i], c = out[(i + 1) % out.length], l = Math.hypot(c[0] - a[0], c[1] - a[1]);
    const off = l ? Math.abs((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / l : 0;
    if (off < 1e-5 && (c[0] - b[0]) * (b[0] - a[0]) + (c[1] - b[1]) * (b[1] - a[1]) >= 0) out.splice(i, 1); else i++;
  }
  return out;
}

// Closed solids (triangles) cut by the plane, as loops of [x, y] in it.
function slice(tris, F) {
  const segs = [], from = new Map(), key = (q) => `${q[0].toFixed(5)},${q[1].toFixed(5)}`;
  for (const t of tris) {
    const h = t.map((q) => dot(sub(q, F.p), F.dir)), up = h.map((v) => v >= 0);
    if (up[0] === up[1] && up[1] === up[2]) continue;
    // (Each crossing worked out from the end above, so two triangles that
    // share an edge get the very same point.)
    const at = (i, j) => { if (!up[i]) [i, j] = [j, i]; return F.flat(add(t[i], mul(sub(t[j], t[i]), h[i] / (h[i] - h[j])))); };
    let a = null, b = null;
    for (let i = 0; i < 3; i++) { const j = (i + 1) % 3; if (up[i] && !up[j]) a = at(i, j); if (!up[i] && up[j]) b = at(i, j); }
    if (key(a) === key(b)) continue;
    const s = { a, b, used: false };
    segs.push(s);
    const k = key(a);
    if (!from.has(k)) from.set(k, []);
    from.get(k).push(s);
  }
  const loops = [];
  for (const s0 of segs) {
    if (s0.used) continue;
    const loop = [];
    for (let s = s0; s; s = from.get(key(s.b))?.find((x) => !x.used)) { s.used = true; loop.push(s.a); }
    const c = corners(loop);
    if (c.length > 2) loops.push(c);
  }
  return loops;
}

// A piece of glass as a closed solid.
function solidOf(piece, [lo, hi]) {
  const { c, e1, e2, n } = piece.frame, Q = piece.cut || piece.ref;
  const at = (o) => Q.map(([x, y]) => add(c, add(add(mul(e1, x), mul(e2, y)), mul(n, o))));
  const A = at(lo), B = at(hi), out = [];
  for (const [i, j, k] of triangulate(Q)) out.push([B[i], B[j], B[k]], [A[i], A[k], A[j]]);
  Q.forEach((_, i) => { const j = (i + 1) % Q.length; out.push([A[i], A[j], B[j]], [A[i], B[j], B[i]]); });
  return out;
}

const edges = (loops) => loops.flatMap((l) => l.map((a, i) => [a, l[(i + 1) % l.length]]));
// The part of an edge where f (a height) is over lim, or null.
function above([a, b], f, lim) {
  const u = f(a) - lim, v = f(b) - lim;
  if (u <= 0 && v <= 0) return null;
  if (u > 0 && v > 0) return [a, b];
  const k = u / (u - v), m = [a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1])];
  return u > 0 ? [a, m] : [m, b];
}
// The nearest two edges, one from each list, come: { d, a, b }, or null.
function nearest(A, B) {
  let best = null;
  const to = (p, [a, b], swap) => {
    const ex = b[0] - a[0], ey = b[1] - a[1], l = ex * ex + ey * ey, t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / l)) : 0;
    const q = [a[0] + t * ex, a[1] + t * ey], d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (!best || d < best.d) best = swap ? { d, a: q, b: p } : { d, a: p, b: q };
  };
  const side = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  for (const e of A) for (const f of B) {
    if (side(e[0], e[1], f[0]) * side(e[0], e[1], f[1]) < 0 && side(f[0], f[1], e[0]) * side(f[0], f[1], e[1]) < 0) {
      const u = side(f[0], f[1], e[0]), v = side(f[0], f[1], e[1]), k = u / (u - v), q = [e[0][0] + k * (e[1][0] - e[0][0]), e[0][1] + k * (e[1][1] - e[0][1])];
      return { d: 0, a: q, b: q };
    }
    to(e[0], f); to(e[1], f); to(f[0], e, true); to(f[1], e, true);
  }
  return best;
}

/**
 * The section across line (one of the holder's lines) a part s of the way
 * along it: tris from buildJig, pieces from the pattern, glass { thickness,
 * ref }. In mm, x across the line and y up as the holder is printed, 0, 0
 * on the line. Returns
 * - holder: loops; glass: [{ piece (index), loops }];
 * - left, right: how near the ridge comes to the edge of the piece on that
 *   side, { d, a (on the holder), b (on the glass) }, or null where there's
 *   no ridge beside it (or no piece);
 * - between: the same from piece to piece; under: from the glass down to
 *   the holder, wherever it's nearest;
 * - ridge: { width (at its top), height (over the higher piece's outside
 *   corner), y }, or null.
 */
export function crossSection(tris, line, s, pieces, glass) {
  const { p, dir, seg } = pointOn(line, s);
  // Up as printed, square to the line (a line that runs nearly straight up:
  // away from the outside of the glass).
  let y = sub(tris.up, mul(dir, dot(tris.up, dir)));
  if (len(y) < 0.2) y = mul(pieces[line.L ?? line.R].frame.n, -1);
  y = norm(sub(y, mul(dir, dot(y, dir))));
  let x = norm(cross(y, dir));
  if (dot(x, line.h[seg]) < 0) x = mul(x, -1);
  const F = { p, dir, flat: (q) => { const d = sub(q, p); return [dot(d, x), dot(d, y)]; } };
  const faces = glassFaces(glass), holder = slice(tris, F), cuts = [];
  pieces.forEach((q, i) => {
    if (!q.ref || len(sub(q.frame.c, p)) > 60 + Math.max(...q.ref.map((v) => Math.hypot(...v)))) return;
    const loops = slice(solidOf(q, faces), F);
    if (loops.length) cuts.push({ piece: i, loops });
  });
  const H = edges(holder), own = (i) => { const c = i == null ? null : cuts.find((q) => q.piece === i); return c ? edges(c.loops) : null; };
  const L = own(line.L), R = own(line.R);
  // How far in from a piece's outside face a point is.
  const inOf = (i) => { const { c, n } = pieces[i].frame, k = dot(n, sub(c, p)) + faces[1], nx = dot(n, x), ny = dot(n, y); return ([a, b]) => k - nx * a - ny * b; };
  // The cut edge of a piece next to the line: its corner on the outside face,
  // and how far past the edge (away from the glass) a point is.
  const thick = faces[1] - faces[0];
  const wallOf = (i, G) => {
    if (!G) return null;
    const f = inOf(i);
    let best = null;
    for (const [a, b] of G) {
      const u = f(a), v = f(b);
      if (Math.abs(u - v) < 0.9 * thick) continue;
      const lo = u < v ? a : b, hi = u < v ? b : a, d = Math.hypot(...lo);
      if (!best || d < best.d) best = { d, lo, hi };
    }
    if (!best) return null;
    // (The glass is on the side its outside face runs to from the corner.)
    const { lo, hi } = best, l = Math.hypot(hi[0] - lo[0], hi[1] - lo[1]), side = (q) => ((hi[0] - lo[0]) * (q[1] - lo[1]) - (hi[1] - lo[1]) * (q[0] - lo[0])) / l;
    const ends = G.filter(([a, b]) => Math.abs(f(a) - f(b)) < 0.1 * thick).flatMap(([a, b]) => (a === lo ? [b] : b === lo ? [a] : []));
    if (!ends.length) return null;
    const g = Math.sign(side(ends[0]));
    return { f, corner: lo, past: (q) => -g * side(q) };
  };
  const wl = wallOf(line.L, L), wr = wallOf(line.R, R), local = H.filter((e) => e.some((q) => Math.hypot(...q) < 6));
  // The holder between the two cut edges.
  const inGap = local.map((e) => [wl, wr].reduce((q, w) => (q && w ? above(q, w.past, 0) : q), e)).filter(Boolean);
  // The ridge is what stands above the rib's top, which goes from corner to
  // corner (past a lone piece: level), with its sides all the way down.
  const between = L && R ? nearest(nearOf(L), nearOf(R)) : null, most = between ? between.d + 0.05 : 2;
  let over = null;
  if (wl && wr) {
    const [a, b] = [wl.corner, wr.corner], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, k = Math.sign(b[0] - a[0]) || 1;
    over = (q) => (k * ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]))) / l;
  } else if (wl || wr) over = (q) => q[1] - (wl || wr).corner[1];
  // (Not what a piece rests on, run on past its corner to the ridge's foot.)
  const rests = (e) => [wl, wr].some((w) => w && (e.every((q) => Math.abs(w.f(q)) < 0.03)
    || e.some((q, i) => Math.hypot(q[0] - w.corner[0], q[1] - w.corner[1]) < 0.03 && e[1 - i][1] < w.corner[1] + 0.03)));
  const stands = over ? inGap.filter((e) => e.some((q) => over(q) > BESIDE) && !rests(e)) : [];
  const beside = (w, G) => {
    const m = w && nearest(stands, G);
    return m && m.d < most ? m : null;
  };
  const left = beside(wl, L), right = beside(wr, R);
  let ridge = null;
  if (left || right) {
    const top = stands.flat().reduce((a, q) => (q[1] > a[1] ? q : a)), level = Math.max(...[wl, wr].filter(Boolean).map((w) => w.corner[1]));
    // How wide: along the level edges from the highest corner on.
    const flat = stands.filter((e) => Math.abs(e[0][1] - e[1][1]) < Math.abs(e[0][0] - e[1][0])), on = [top], is = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-3;
    for (let k = 0; k < on.length; k++) for (const [a, b] of flat) for (const [u, v] of [[a, b], [b, a]]) if (is(u, on[k]) && !on.some((q) => is(q, v))) on.push(v);
    const width = Math.max(...on.map((a) => Math.max(...on.map((b) => Math.hypot(a[0] - b[0], a[1] - b[1])))));
    ridge = { width, height: Math.max(0, top[1] - level) };
  }
  return { holder, glass: cuts, left, right, between, under: nearest(nearOf(H), [...(L ? nearOf(L) : []), ...(R ? nearOf(R) : [])]), ridge };
}
const nearOf = (E) => E.filter((e) => e.some((q) => Math.hypot(...q) < 12));

const f3 = (v) => (Math.round(v * 1000) / 1000).toString();
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * The section as SVG, width mm of it wide, on a grid of 1 mm squares, with
 * the gaps on both sides of the ridge measured. text: { mm(v) }; the
 * glass is in the pieces' colours.
 */
export function cutSVG(cut, pieces, width, text) {
  const H = width * 0.75, fs = width / 24, px = width / 330, out = [];
  // The glass a little above the middle.
  const at = ([x, y]) => [x + width / 2, H * 0.45 - y], path = (loops) => loops.map((l) => `${l.map((q, i) => `${i ? 'L' : 'M'}${at(q).map(f3).join(' ')}`).join('')}Z`).join('');
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${f3(width)} ${f3(H)}" font-family="sans-serif">`);
  out.push(`<rect width="${f3(width)}" height="${f3(H)}" fill="#fff"/>`);
  let grid = '';
  const [cx, cy] = at([0, 0]), step = width > 24 ? 5 : 1;
  for (let v = cx % step; v < width; v += step) grid += `M${f3(v)} 0V${f3(H)}`;
  for (let v = cy % step; v < H; v += step) grid += `M0 ${f3(v)}H${f3(width)}`;
  out.push(`<path d="${grid}" stroke="#e4e4e4" stroke-width="${f3(px)}" fill="none"/>`);
  out.push(`<path d="${path(cut.holder)}" fill="#8a8f94"/>`);
  for (const g of cut.glass) {
    const tint = pieces[g.piece].tint;
    out.push(`<path d="${path(g.loops)}" fill="${tint ? hexOf(tint) : '#bcdcf0'}" fill-opacity="0.75" stroke="#1d3c50" stroke-width="${f3(px)}"/>`);
  }
  [[cut.left, -1], [cut.right, 1]].forEach(([m, side]) => {
    if (!m) return;
    const a = at(m.a), b = at(m.b), mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], x = width / 2 + side * width * 0.2, y = fs * 1.6;
    out.push(`<path d="M${a.map(f3).join(' ')}L${b.map(f3).join(' ')}" stroke="#b00020" stroke-width="${f3(3 * px)}"/>`);
    out.push(`<path d="M${mid.map(f3).join(' ')}L${f3(x)} ${f3(y + fs * 0.5)}" stroke="#b00020" stroke-width="${f3(px)}"/>`);
    const t = text.mm(m.d), w = t.length * fs * 0.6;
    out.push(`<rect x="${f3(x - w / 2)}" y="${f3(y - fs)}" width="${f3(w)}" height="${f3(fs * 1.4)}" fill="#fff"/>`);
    out.push(`<text x="${f3(x)}" y="${f3(y)}" font-size="${f3(fs)}" text-anchor="middle" fill="#b00020">${esc(t)}</text>`);
  });
  out.push(`<path d="M${f3(fs)} ${f3(H - fs)}h${step}" stroke="#000" stroke-width="${f3(3 * px)}"/>`);
  out.push(`<rect x="${f3(fs * 1.3 + step)}" y="${f3(H - fs * 1.65)}" width="${f3(fs * 2.9)}" height="${f3(fs * 1.3)}" fill="#fff"/><text x="${f3(fs * 1.5 + step)}" y="${f3(H - fs * 0.7)}" font-size="${f3(fs * 0.9)}">${step} mm</text>`);
  out.push('</svg>');
  return out.join('\n');
}
