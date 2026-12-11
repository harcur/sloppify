// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Editing a design. A design is { shape, panels, seeds }:
//   shape   the profile (see shape.js)
//   panels  stamped panels { th, t, poly }: a flat outline (mm) in the tangent
//           plane at (th, t), counter-clockwise seen from outside
//   seeds   points { th, t }; the rest of the surface is shared out between
//           them, each taking the area closest to it
// Every operation returns a new design and repeats itself for the symmetry
// settings { n, mirror }. No DOM access, so it runs under Node.

import {
  TAU, buildPanel, dot, sub, cross, norm, dist, add, mul, inPolygon, polyEdgeDistance, polyArea, clipPoly, shapeArea, wrap,
} from './shape.js';

export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const copy = (d) => ({ shape: d.shape, panels: d.panels.slice(), seeds: d.seeds.slice() });
const mirrorPoly = (poly) => poly.map(([x, y]) => [-x, y]).reverse();

// The angles a point at th repeats to, with whether that copy is mirrored.
export function images(th, sym = {}) {
  const n = Math.max(1, sym.n | 0), out = [];
  for (let k = 0; k < n; k++) {
    out.push({ th: wrap(th + (TAU * k) / n), mirror: false });
    if (sym.mirror) out.push({ th: wrap(-th + (TAU * k) / n), mirror: true });
  }
  return out.filter((a, i) => !out.slice(0, i).some((b) => Math.abs(Math.sin((a.th - b.th) / 2)) < 1e-7));
}

// Snaps th onto a mirror line when it's within tol (radians) of one.
export function snapToMirror(th, sym, tol) {
  if (!sym.mirror) return th;
  const step = Math.PI / Math.max(1, sym.n | 0);
  const k = Math.round(th / step);
  return Math.abs(th - k * step) < tol ? wrap(k * step) : th;
}

// Cutting a panel back can leave a stub of an edge; a corner that close to
// the next one joins it halfway (which keeps a corner on a mirror line on it).
export function tidyPoly(poly, minEdge) {
  let out = poly.map((q) => [...q]);
  for (let guard = 0; guard < poly.length && out.length > 3; guard++) {
    let k = -1, best = minEdge;
    out.forEach(([ax, ay], i) => {
      const [bx, by] = out[(i + 1) % out.length], l = Math.hypot(bx - ax, by - ay);
      if (l < best) { best = l; k = i; }
    });
    if (k < 0) break;
    const j = (k + 1) % out.length;
    out[k] = [(out[k][0] + out[j][0]) / 2, (out[k][1] + out[j][1]) / 2];
    out.splice(j, 1);
  }
  return out;
}

// Area where two convex panels overlap, measured in A's plane.
function overlap(A, B) {
  if (dot(A.n, B.n) < 0.3 || dist(A.c, B.c) > A.r + B.r) return 0;
  const q = B.corners.map((p) => { const d = sub(p, A.c); return [dot(d, A.e1), dot(d, A.e2)]; });
  let poly = A.poly;
  for (let i = 0; i < q.length && poly.length; i++) {
    const [ax, ay] = q[i], [bx, by] = q[(i + 1) % q.length];
    poly = clipPoly(poly, (x, y) => (bx - ax) * (y - ay) - (by - ay) * (x - ax));
  }
  return poly.length > 2 ? Math.abs(polyArea(poly)) : 0;
}

const inside = (B, p, margin = 0) => {
  const d = sub(p, B.c);
  if (Math.abs(dot(d, B.n)) > Math.max(B.r, margin)) return false;
  const x = dot(d, B.e1), y = dot(d, B.e2);
  return inPolygon(B.poly, x, y) || (margin > 0 && polyEdgeDistance(B.poly, x, y) < margin);
};

/**
 * Adds a stamped panel and its symmetric copies. Panels they mostly cover are
 * removed, panels they overlap a little are cut back to meet their edges, and
 * seeds underneath them go. With opts.ring, a seed goes just outside each
 * edge, so every edge gets its own neighbour. All copies are applied at once,
 * so the result stays symmetric.
 */
export function stamp(design, shape, panel, opts) {
  const { sym = {}, size = 45, ring = true } = opts;
  const news = images(panel.th, sym).map((im) => ({ th: im.th, t: panel.t, poly: im.mirror ? mirrorPoly(panel.poly) : panel.poly.map((q) => [...q]) }));
  let NB = news.map((p) => buildPanel(shape, p));
  // Copies that overlap each other meet halfway between their centres.
  const trimmed = news.map((p, i) => {
    let poly = p.poly;
    NB.forEach((O, j) => {
      if (j === i || overlap(NB[i], O) <= 0) return;
      const A = NB[i], dir = sub(O.c, A.c), mid = mul(add(A.c, O.c), 0.5);
      const g = (x, y) => -dot(dir, sub(add(A.c, add(mul(A.e1, x), mul(A.e2, y))), mid));
      poly = clipPoly(poly, g);
      // Corners just short of the cut move onto it, so the two copies share
      // a whole edge instead of leaving a sliver between them.
      const nx = -dot(dir, A.e1), ny = -dot(dir, A.e2), nn = Math.hypot(nx, ny) || 1;
      poly = poly.map(([x, y]) => {
        const d = g(x, y) / nn;
        return d > 0 && d < size * 0.15 ? [x - (d * nx) / nn, y - (d * ny) / nn] : [x, y];
      });
    });
    poly = tidyPoly(poly, size * 0.15);
    return poly.length > 2 ? { ...p, poly } : p;
  });
  news.splice(0, news.length, ...trimmed);
  NB = news.map((p) => buildPanel(shape, p));
  const panels = [], newCuts = NB.map(() => []);
  for (const P of design.panels) {
    const E = buildPanel(shape, P);
    const areaE = Math.abs(polyArea(E.poly));
    let poly = P.poly, gone = false;
    for (const B of NB) {
      const ov = overlap(B, E);
      const areaB = Math.abs(polyArea(B.poly));
      if (ov < 0.005 * Math.min(areaB, areaE)) continue;
      if (ov > 0.3 * Math.min(areaB, areaE)) { gone = true; break; }
      // Cut E back along the edge of B that faces it.
      const ce = E.corners.reduce((a, q) => add(a, mul(q, 1 / E.corners.length)), [0, 0, 0]);
      let best = null, score = -Infinity;
      B.corners.forEach((a, i) => {
        const b = B.corners[(i + 1) % B.corners.length];
        const m = norm(cross(sub(b, a), B.n));
        const s = dot(m, sub(ce, a));
        if (s > score) { score = s; best = { a, m }; }
      });
      // Two flat panels can only share an edge on the line where their planes
      // meet, so both are cut along a plane through that line, close to B's edge.
      const u = cross(E.n, B.n), ul = Math.hypot(...u);
      let cut = best;
      if (ul > 0.02) {
        const uh = mul(u, 1 / ul);
        let p0 = add(best.a, mul(sub(B.corners[(B.corners.indexOf(best.a) + 1) % B.corners.length], best.a), 0.5));
        for (let r = 0; r < 30; r++) for (const Q of [E, B]) p0 = sub(p0, mul(Q.n, dot(sub(p0, Q.c), Q.n)));
        cut = { a: p0, m: norm(sub(best.m, mul(uh, dot(best.m, uh)))) };
      }
      poly = clipPoly(poly, (x, y) => dot(cut.m, sub(add(E.c, add(mul(E.e1, x), mul(E.e2, y))), cut.a)));
      if (cut !== best) {
        const j = NB.indexOf(B);
        newCuts[j].push((x, y) => -dot(cut.m, sub(add(B.c, add(mul(B.e1, x), mul(B.e2, y))), cut.a)));
      }
    }
    if (poly !== P.poly) poly = tidyPoly(poly, size * 0.15);
    if (!gone && poly.length > 2 && Math.abs(polyArea(poly)) > 0.35 * areaE) panels.push(poly === P.poly ? P : { ...P, poly });
  }
  news.forEach((p, j) => {
    if (!newCuts[j].length) return;
    let poly = p.poly;
    for (const f of newCuts[j]) poly = clipPoly(poly, f);
    poly = tidyPoly(poly, size * 0.15);
    if (poly.length > 2) { news[j] = { ...p, poly }; NB[j] = buildPanel(shape, news[j]); }
  });
  panels.push(...news);
  let seeds = design.seeds.filter((s) => { const p = shape.point(s.th, s.t); return !NB.some((B) => inside(B, p, size * 0.25)); });
  if (ring) {
    const built = panels.map((P) => buildPanel(shape, P));
    let rings = [];
    NB.forEach((B, k) => B.poly.forEach(([ax, ay], i) => {
      const [bx, by] = B.poly[(i + 1) % B.poly.length];
      const l = Math.hypot(bx - ax, by - ay);
      if (l < size * 0.2) return;
      const depth = Math.max(size * 0.4, l * 0.3);
      const x = (ax + bx) / 2 + ((by - ay) / l) * depth, y = (ay + by) / 2 - ((bx - ax) / l) * depth;
      const loc = shape.locate(add(B.c, add(mul(B.e1, x), mul(B.e2, y))), news[k].th, news[k].t);
      if (!loc) return;
      const p = shape.point(loc.th, loc.t);
      if (!built.some((E) => inside(E, p, size * 0.2))) rings.push({ ...loc, p });
    }));
    // Ring seeds that nearly coincide (from neighbouring copies) become one.
    const merged = [];
    for (const r of rings) {
      const m = merged.find((g) => dist(g[0].p, r.p) < size * 0.35);
      if (m) m.push(r); else merged.push([r]);
    }
    rings = merged.map((g) => {
      const sx = g.reduce((a, r) => a + Math.cos(r.th), 0), sy = g.reduce((a, r) => a + Math.sin(r.th), 0);
      const th = wrap(Math.atan2(sy, sx)), t = g.reduce((a, r) => a + r.t, 0) / g.length;
      return { th, t, p: shape.point(th, t) };
    });
    seeds = seeds.filter((s) => { const p = shape.point(s.th, s.t); return rings.every((r) => dist(r.p, p) > size * 0.6); });
    seeds.push(...rings.map(({ th, t }) => ({ th, t })));
  }
  return { shape: design.shape, panels, seeds };
}

/** Adds a seed (and its copies), replacing seeds close to it. */
export function addSeed(design, shape, th, t, opts) {
  const { sym = {}, size = 45 } = opts;
  const d = copy(design);
  const built = d.panels.map((P) => buildPanel(shape, P));
  const ims = images(th, sym).map((im) => ({ th: im.th, t, p: shape.point(im.th, t) })).filter((im) => !built.some((B) => inside(B, im.p)));
  d.seeds = d.seeds.filter((s) => { const p = shape.point(s.th, s.t); return ims.every((im) => dist(im.p, p) > size * 0.55); });
  d.seeds.push(...ims.map(({ th: a, t: b }) => ({ th: a, t: b })));
  return d;
}

/** Removes stamped panels and seeds within radius of a point (and its copies). */
export function erase(design, shape, th, t, radius, opts) {
  const { sym = {} } = opts;
  const d = copy(design);
  for (const im of images(th, sym)) {
    const p = shape.point(im.th, t);
    d.panels = d.panels.filter((P) => { const B = buildPanel(shape, P); return !inside(B, p) && dist(B.c, p) > radius; });
    d.seeds = d.seeds.filter((s) => dist(shape.point(s.th, s.t), p) > radius);
  }
  return d;
}

/**
 * Adds seeds wherever there's room for a panel of about `size` mm, keeping
 * clear of stamped panels and existing seeds, symmetric by sym.
 */
export function fill(design, shape, opts, random = rng(1)) {
  const { sym = {}, size = 45 } = opts;
  const r = size * 0.85;
  const d = copy(design);
  const built = d.panels.map((P) => buildPanel(shape, P));
  const grid = new Map();
  const key = (p) => `${Math.floor(p[0] / r)},${Math.floor(p[1] / r)},${Math.floor(p[2] / r)}`;
  const put = (p) => { const k = key(p); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(p); };
  const near = (p) => {
    const [x, y, z] = key(p).split(',').map(Number);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
      for (const q of grid.get(`${x + a},${y + b},${z + c}`) || []) if (dist(p, q) < r) return true;
    }
    return false;
  };
  for (const s of d.seeds) put(shape.point(s.th, s.t));
  const n = Math.max(1, sym.n | 0), span = (sym.mirror ? Math.PI : TAU) / n;
  let rmax = 0;
  for (let i = 0; i <= 32; i++) rmax = Math.max(rmax, shape.rAt(i / 32));
  const tries = Math.ceil(((shapeArea(shape) * span) / TAU / (r * r)) * 30);
  for (let k = 0; k < tries; k++) {
    const t = random();
    if (random() * rmax > shape.rAt(t)) continue;
    let th = random() * span;
    if (sym.mirror && random() < 0.2) th = random() < 0.5 ? 0 : span;
    const ims = images(th, sym).map((im) => ({ ...im, p: shape.point(im.th, t) }));
    if (ims.some((im, i) => ims.slice(0, i).some((o) => dist(o.p, im.p) < r))) continue;
    if (ims.some((im) => near(im.p) || built.some((B) => inside(B, im.p, r * 0.5)))) continue;
    for (const im of ims) { put(im.p); d.seeds.push({ th: im.th, t }); }
  }
  return d;
}

/**
 * Replaces the seeds with a layout of panels about `size` mm across:
 *   rows     rings of panels, every other ring shifted by half a panel
 *   columns  the same number of panels in every ring, lined up
 *   organic  scattered at random
 * Stamped panels stay; seeds under them are left out.
 */
export function layout(design, shape, kind, opts, random = rng(1)) {
  const { sym = {}, size = 45 } = opts;
  const n = Math.max(1, sym.n | 0);
  const d = { shape: design.shape, panels: design.panels.slice(), seeds: [] };
  if (kind === 'organic') return fill(d, shape, opts, random);
  const rows = Math.max(1, Math.round(shape.L / size));
  let rAvg = 0;
  for (let i = 0; i < rows; i++) rAvg += shape.rAt((i + 0.5) / rows) / rows;
  const fixed = Math.max(n, Math.round((TAU * rAvg) / size / n) * n);
  const built = d.panels.map((P) => buildPanel(shape, P));
  for (let i = 0; i < rows; i++) {
    const t = (i + 0.5) / rows;
    const m = kind === 'columns' ? fixed : Math.max(n, Math.round((TAU * shape.rAt(t)) / size / n) * n);
    const shift = kind === 'columns' ? 0.5 : (i % 2) * 0.5;
    for (let k = 0; k < m; k++) {
      const th = ((k + shift) * TAU) / m;
      if (built.some((B) => inside(B, shape.point(th, t), size * 0.25))) continue;
      d.seeds.push({ th, t });
    }
  }
  return d;
}

// Rounds a design for saving: angles to 1e-6, millimetres to 0.01.
export function compact(design) {
  const r6 = (v) => Math.round(v * 1e6) / 1e6, r2 = (v) => Math.round(v * 100) / 100;
  return {
    shape: design.shape,
    panels: design.panels.map((p) => ({ th: r6(p.th), t: r6(p.t), poly: p.poly.map(([x, y]) => [r2(x), r2(y)]) })),
    seeds: design.seeds.map((s) => ({ th: r6(s.th), t: r6(s.t) })),
  };
}

// Checks a saved design, dropping anything malformed.
export function cleanDesign(src, fallbackShape) {
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  const ok = src && typeof src === 'object';
  const panels = ok && Array.isArray(src.panels) ? src.panels.filter((p) => p && num(p.th) && num(p.t) && p.t >= 0 && p.t <= 1
    && Array.isArray(p.poly) && p.poly.length >= 3 && p.poly.length <= 64 && p.poly.every((q) => Array.isArray(q) && num(q[0]) && num(q[1]))) : [];
  const seeds = ok && Array.isArray(src.seeds) ? src.seeds.filter((s) => s && num(s.th) && num(s.t) && s.t >= 0 && s.t <= 1) : [];
  return { shape: ok && src.shape && typeof src.shape === 'object' ? src.shape : fallbackShape, panels, seeds };
}
