// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Editing a design. A design is { shape, panels, seeds }:
//   shape   the profile (see shape.js)
//   panels  stamped panels { th, t, poly }: a flat outline (mm) in the tangent
//           plane at (th, t), counter-clockwise seen from outside
//           and depth (mm, pushed out along the normal; negative is in)
//   seeds   orbs { th, t, fixed, depth }; the rest of the surface is shared
//           out between them, each taking the area closest to it. Fixed orbs
//           were placed or moved by hand; the others come from filling and may
//           be redone. depth pushes the orb's panel out (mm; negative is in).
// Every operation returns a new design and repeats itself for the symmetry
// settings { n, mirror }. No DOM access, so it runs under Node.

import {
  TAU, buildPanel, dot, sub, cross, norm, dist, add, mul, inPolygon, polyEdgeDistance, polyArea, clipPoly, shapeArea, wrap,
  SCULPT,
} from './shape.js';
import { edgeOrbs } from './mesh.js';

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
  const { sym = {}, size = 45, ring = false } = opts;
  const extra = { ...(panel.depth ? { depth: panel.depth } : {}), ...(panel.hole ? { hole: true } : {}), ...(panel.frozen ? { frozen: true } : {}) };
  const news = images(panel.th, sym).map((im) => ({ th: im.th, t: panel.t, ...extra, poly: im.mirror ? mirrorPoly(panel.poly) : panel.poly.map((q) => [...q]) }));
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

/**
 * Adds a panel by hand: a fixed seed (and its copies). Filled seeds close to
 * it make room, so it gets a panel of its own; hand-placed ones close to it
 * are replaced.
 */
export function addSeed(design, shape, th, t, opts) {
  const { sym = {}, size = 45 } = opts;
  const d = copy(design);
  const built = d.panels.map((P) => buildPanel(shape, P));
  const ims = images(th, sym).map((im) => ({ th: im.th, t, p: shape.point(im.th, t) })).filter((im) => !built.some((B) => inside(B, im.p)));
  d.seeds = d.seeds.filter((s) => {
    const p = shape.point(s.th, s.t);
    return ims.every((im) => dist(im.p, p) > size * (s.fixed ? 0.55 : 0.75));
  });
  d.seeds.push(...ims.map(({ th: a, t: b }) => ({ th: a, t: b, fixed: true })));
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

// Points spread evenly over the surface, about h mm apart, each standing for
// the area around it. Every row has a multiple of n points, offset by half a
// step, so the set repeats exactly under the symmetry.
function samples(shape, h, n) {
  const rows = Math.max(4, Math.ceil(shape.L / h)), out = [];
  for (let j = 0; j < rows; j++) {
    const t = (j + 0.5) / rows, r = shape.rAt(t);
    const m = Math.max(2, Math.ceil((TAU * r) / h / n)) * n;
    for (let i = 0; i < m; i++) {
      const th = ((i + 0.5) * TAU) / m;
      const f = shape.frame(th, t);
      out.push({ th, t, p: f.p, n: f.n, w: ((TAU * r) / m) * (shape.L / rows) });
    }
  }
  return out;
}

/**
 * Fills everything not stamped or placed by hand with panels of about `size`
 * mm, deterministically:
 *   1. pockets between stamped panels (and between them and the rim) each
 *      get a panel at their centre, biggest first;
 *   2. open areas get panels about `size` apart, farthest from everything first;
 *   3. a few rounds of moving each new point to the middle of its area
 *      (Lloyd's method) even the panels out, so they come out round-ish
 *      instead of long and pointed.
 * Without opts.around every filled seed is redone. With around (points that
 * changed), filled seeds stay where they are unless they're now in the way,
 * and only those near the change move: the rest of the lamp keeps its panels.
 */
export function fill(design, shape, opts, { around = null } = {}) {
  const { sym = {}, size = 45 } = opts;
  const n = Math.max(1, sym.n | 0);
  const d = copy(design);
  const built = d.panels.map((P) => buildPanel(shape, P));
  const h = Math.max(4, size / 5);
  const all = samples(shape, h, n);
  // Distance to stamped panels and to an open rim.
  const rimTop = shape.rAt(0) > size * 0.3, rimBottom = shape.rAt(1) > size * 0.3;
  const free = [];
  for (const s of all) {
    let dS = Infinity, covered = false;
    for (const B of built) {
      const v = sub(s.p, B.c);
      if (dot(s.n, B.n) < 0.3 || Math.hypot(...v) > B.r + size * 3) continue;
      const off = dot(v, B.n), x = dot(v, B.e1), y = dot(v, B.e2);
      if (Math.abs(off) < B.r && inPolygon(B.poly, x, y)) { covered = true; break; }
      dS = Math.min(dS, Math.hypot(polyEdgeDistance(B.poly, x, y), off));
    }
    if (covered) continue;
    s.dS = dS;
    s.dO = Math.min(dS, rimTop ? s.t * shape.L : Infinity, rimBottom ? (1 - s.t) * shape.L : Infinity);
    free.push(s);
  }
  const span = (sym.mirror ? Math.PI : TAU) / n;
  const sector = free.filter((s) => s.th <= span + 1e-9);

  const fixed = d.seeds.filter((s) => s.fixed);
  let kept = [];
  if (around) {
    kept = d.seeds.filter((s) => {
      if (s.fixed) return false;
      const p = shape.point(s.th, s.t);
      if (built.some((B) => inside(B, p, size * 0.3))) return false;
      return fixed.every((f) => dist(shape.point(f.th, f.t), p) > size * 0.55);
    });
  }
  // Every seed is one point; new ones come with all their copies, and since
  // the samples are symmetric too, moving them keeps the copies alike.
  const point = (th, t, move, pinned = false) => ({ th, t, move, pinned, p: shape.point(th, t), n: shape.frame(th, t).n });
  // Each stamped edge has an orb of its own just outside it (see mesh.js);
  // they stay put and the filling works around them.
  const edges = edgeOrbs(shape, built, size).map((e) => point(e.th, e.t, false, true));
  const gens = [...edges, ...fixed.map((s) => point(s.th, s.t, false, true)), ...kept.map((s) => point(s.th, s.t, false))];
  const near = around ? around.map((q) => (Array.isArray(q) ? q : shape.point(q.th, q.t))) : null;
  for (const g of gens) if (!g.pinned && (!near || near.some((c) => dist(c, g.p) < size * 2))) g.move = true;

  const dGen = (s) => {
    let m = Infinity;
    for (const g of gens) if (dot(g.n, s.n) > 0.2) m = Math.min(m, dist(g.p, s.p));
    return m;
  };
  for (const s of sector) s.dG = dGen(s);
  const place = (s) => {
    for (const im of images(s.th, sym)) {
      const g = point(im.th, s.t, true);
      gens.push(g);
      for (const o of sector) if (dot(g.n, o.n) > 0.2) o.dG = Math.min(o.dG, dist(g.p, o.p));
    }
  };
  const score = (s) => Math.min(2 * s.dO, s.dG);

  // 1. Pockets: points farther from the stamped panels than anything around them.
  const pc = h * 1.6, pgrid = new Map();
  const pk = (p) => [Math.floor(p[0] / pc), Math.floor(p[1] / pc), Math.floor(p[2] / pc)];
  for (const s of free) { const key = pk(s.p).join(); if (!pgrid.has(key)) pgrid.set(key, []); pgrid.get(key).push(s); }
  const isPeak = (s) => {
    const [x, y, z] = pk(s.p);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
      for (const o of pgrid.get(`${x + a},${y + b},${z + c}`) || []) if (o.dO > s.dO && dist(o.p, s.p) < pc) return false;
    }
    return true;
  };
  const pockets = sector.filter((s) => s.dS < size * 0.9 && 2 * s.dO <= size * 1.7 && isPeak(s));
  pockets.sort((a, b) => b.dO - a.dO || a.th - b.th || a.t - b.t);
  for (const s of pockets) if (score(s) >= size * 0.45) place(s);
  // 2. Open areas, farthest first.
  for (let guard = 0; guard < 4000; guard++) {
    let best = null, bs = size * 0.7;
    for (const s of sector) { const v = score(s); if (v > bs) { bs = v; best = s; } }
    if (!best) break;
    place(best);
  }
  // 3. Even them out. Seeds that are copies of each other move as one:
  // the first of each set leads and the others follow as its images.
  const movers = gens.filter((g) => g.move);
  const sets = [], taken = new Set();
  for (const g of movers) {
    if (taken.has(g)) continue;
    const ims = images(g.th, sym);
    const set = ims.map((im) => { const q = shape.point(im.th, g.t); return movers.find((o) => !taken.has(o) && dist(o.p, q) < 1e-3); });
    if (set.every(Boolean) && new Set(set).size === set.length) { set.forEach((o) => taken.add(o)); sets.push(set); } else taken.add(g);
  }
  for (let it = 0; it < 8 && movers.length; it++) {
    const acc = new Map(movers.map((g) => [g, { p: [0, 0, 0], w: 0 }]));
    // Points of every seed, bucketed so the nearest is found quickly.
    const cell = size, grid = new Map();
    const kk = (p) => [Math.floor(p[0] / cell), Math.floor(p[1] / cell), Math.floor(p[2] / cell)];
    for (const g of gens) {
      const key = kk(g.p).join();
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(g);
    }
    for (const s of free) {
      // Samples exactly between two seeds (on a mirror line) are shared, so
      // mirror images move alike.
      let ties = [], bd = Infinity;
      const [x, y, z] = kk(s.p);
      const look = (list) => {
        for (const g of list) {
          if (dot(g.n, s.n) < 0.2) continue;
          const dd = dist(g.p, s.p);
          if (dd < bd - 1e-7) { bd = dd; ties = [g]; } else if (dd < bd + 1e-7) ties.push(g);
        }
      };
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) look(grid.get(`${x + a},${y + b},${z + c}`) || []);
      if (bd > cell) { bd = Infinity; ties = []; for (const list of grid.values()) look(list); }
      for (const g of ties) {
        const a = acc.get(g);
        if (a) { a.p = add(a.p, mul(s.p, s.w / ties.length)); a.w += s.w / ties.length; }
      }
    }
    for (const g of movers) {
      const a = acc.get(g);
      if (!a.w) continue;
      const loc = shape.locate(mul(a.p, 1 / a.w), g.th, g.t);
      if (!loc) continue;
      const p = shape.point(loc.th, loc.t);
      if (built.some((B) => inside(B, p))) continue;
      Object.assign(g, point(loc.th, loc.t, true));
    }
    for (const set of sets) {
      let th = set[0].th;
      if (images(th, sym).length !== set.length) th = snapToMirror(th, sym, Math.PI);
      const ims = images(th, sym);
      if (ims.length !== set.length) continue;
      const t = set[0].t;
      set.forEach((g, k) => Object.assign(g, point(ims[k].th, t, true)));
    }
  }
  const out = [];
  for (const g of gens) if (!g.pinned) out.push({ th: g.th, t: g.t });
  d.seeds = [...fixed, ...out];
  return d;
}

/**
 * Replaces the seeds with a layout of panels about `size` mm across:
 *   rows     rings of panels, every other ring shifted by half a panel
 *   columns  the same number of panels in every ring, lined up
 *   organic  filled evenly (see fill)
 * Stamped panels and panels added by hand stay; seeds under them are left out.
 */
export function layout(design, shape, kind, opts) {
  const { sym = {}, size = 45 } = opts;
  const n = Math.max(1, sym.n | 0);
  const d = { shape: design.shape, panels: design.panels.slice(), seeds: design.seeds.filter((s) => s.fixed) };
  if (kind === 'organic') return fill(d, shape, opts);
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
      const p = shape.point(th, t);
      if (built.some((B) => inside(B, p, size * 0.25))) continue;
      if (d.seeds.some((s) => s.fixed && dist(shape.point(s.th, s.t), p) < size * 0.55)) continue;
      d.seeds.push({ th, t });
    }
  }
  return d;
}

// Editing a stamped panel -------------------------------------------------

// Indices of panel i and its symmetric copies: same t, at one of its images.
export function orbitOf(design, i, sym) {
  const P = design.panels[i];
  if (!P) return [];
  const ims = images(P.th, sym);
  return design.panels.map((Q, j) => j).filter((j) => {
    const Q = design.panels[j];
    return Math.abs(Q.t - P.t) < 1e-6 && Q.poly.length === P.poly.length && ims.some((im) => Math.abs(Math.sin((im.th - Q.th) / 2)) < 1e-6);
  });
}

/** The stamped panel under a surface point, or -1. */
export function panelAt(design, shape, th, t) {
  const p = shape.point(th, t);
  let best = -1, bd = Infinity;
  design.panels.forEach((P, i) => {
    const B = buildPanel(shape, P);
    if (!inside(B, p, 2)) return;
    const d = dist(B.c, p);
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}

/** The seed whose panel a surface point most likely belongs to (the nearest), or -1. */
export function seedAt(design, shape, th, t) {
  const p = shape.point(th, t), n = shape.frame(th, t).n;
  let best = -1, bd = Infinity;
  design.seeds.forEach((s, i) => {
    const f = shape.frame(s.th, s.t);
    if (dot(f.n, n) < 0.2) return;
    const d = dist(f.p, p);
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}

/**
 * Changes stamped panel i (and its copies): change is { th, t, poly, depth },
 * any of them, in the terms of panel i. It's taken out and stamped again, so
 * it cuts back whatever it now overlaps.
 */
export function editPanel(design, shape, i, change, opts) {
  const P = design.panels[i];
  if (!P) return design;
  const drop = new Set(orbitOf(design, i, opts.sym));
  const rest = { shape: design.shape, panels: design.panels.filter((_, j) => !drop.has(j)), seeds: design.seeds };
  // A frozen panel that is changed becomes an ordinary stamped one.
  const next = { th: P.th, t: P.t, poly: P.poly, depth: P.depth || 0, ...(P.hole ? { hole: true } : {}), ...change };
  next.t = Math.min(0.999, Math.max(0.001, next.t));
  next.th = wrap(next.th);
  if (!next.depth) delete next.depth;
  return stamp(rest, shape, next, { ...opts, ring: false });
}

// Moves the corners of a counter-clockwise polygon that sit on the rim
// outwards by m: along their other side where one side runs along the rim,
// straight out where both do.
function reachPastRim(poly, onRim, m) {
  const n = poly.length;
  if (!onRim.some(Boolean)) return poly;
  const rimSide = (i) => onRim[i] && onRim[(i + 1) % n];
  const out2 = (a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; return [dy / l, -dx / l]; };
  return poly.map((p, i) => {
    const before = rimSide((i + n - 1) % n), after = rimSide(i);
    if (!before && !after) return p;
    const prev = poly[(i + n - 1) % n], next = poly[(i + 1) % n];
    if (before && after) {
      const a = out2(prev, p), b = out2(p, next), l = Math.hypot(a[0] + b[0], a[1] + b[1]) || 1;
      return [p[0] + ((a[0] + b[0]) / l) * m, p[1] + ((a[1] + b[1]) / l) * m];
    }
    // Carry on along the side that isn't on the rim.
    const from = after ? prev : next, dx = p[0] - from[0], dy = p[1] - from[1], l = Math.hypot(dx, dy) || 1;
    return [p[0] + (dx / l) * m, p[1] + (dy / l) * m];
  });
}

/**
 * Freezes seed i: its panel as it is now (outline, 3D points, from the last
 * panelizing) becomes a stamped panel, with its symmetric copies, so filling
 * never moves it again. The seed and its copies go.
 */
export function freezeSeed(design, shape, i, outline, opts) {
  const q = design.seeds[i];
  if (!q || outline.length < 3) return design;
  // The panel keeps its plane: a stamped panel lies square to the shape at
  // its middle, so the middle goes where the shape faces the same way, and
  // its depth sets the plane's place.
  let nw = [0, 0, 0];
  outline.forEach((p, k) => { nw = add(nw, cross(p, outline[(k + 1) % outline.length])); });
  let n = norm(nw);
  if (dot(n, shape.frame(q.th, q.t).n) < 0) n = mul(n, -1);
  let th = q.th, t = q.t, best = 1 - dot(shape.frame(th, t).n, n);
  for (let step = 0.05; step > 1e-5; step /= 2) {
    let better = true;
    while (better) {
      better = false;
      for (const [a, b] of [[step, 0], [-step, 0], [0, step], [0, -step]]) {
        const t2 = Math.min(0.999, Math.max(0.001, t + b)), e = 1 - dot(shape.frame(th + a, t2).n, n);
        if (e < best - 1e-12) { best = e; th += a; t = t2; better = true; }
      }
    }
  }
  th = wrap(th);
  const f = shape.frame(th, t);
  let poly = outline.map((p) => { const v = sub(p, f.p); return [dot(v, f.e1), dot(v, f.e2)]; });
  const flip = polyArea(poly) < 0;
  if (flip) poly = poly.reverse();
  if (Math.abs(polyArea(poly)) < 20) return design;
  const reach = (opts.size || 45) * 0.3;
  const spots = images(q.th, opts.sym).map((im) => shape.point(im.th, q.t));
  const seeds = design.seeds.filter((s, j) => j !== i && !spots.some((p) => dist(shape.point(s.th, s.t), p) < reach));
  // Frozen: no edge orbs of its own (see mesh.js), so the orbs round it
  // keep their panels exactly as they were.
  // Sides along the top or bottom rim reach past it, so the rim still cuts
  // them where it did (a side is a chord; the rim between its ends curves).
  const onRim = outline.map((p) => Math.abs(p[1] - shape.yAt(0)) < 0.3 || Math.abs(p[1] - shape.yAt(1)) < 0.3);
  if (flip) onRim.reverse();
  poly = reachPastRim(poly, onRim, (opts.size || 45) * 0.4);
  const c = outline.reduce((acc, p) => add(acc, mul(p, 1 / outline.length)), [0, 0, 0]);
  const depth = Math.max(-50, Math.min(50, dot(f.n, sub(c, buildPanel(shape, { th, t, poly }).c))));
  const extra = { frozen: true, ...(Math.abs(depth) > 0.005 ? { depth } : {}) };
  // Added as they are: nothing else is cut back, tidied or taken away.
  const news = images(th, opts.sym).map((im) => ({ th: im.th, t, ...extra, poly: im.mirror ? mirrorPoly(poly) : poly.map((p) => [...p]) }));
  return { shape: design.shape, panels: [...design.panels, ...news], seeds };
}

/**
 * Removes seed i and its copies: the seed nearest each of its images (saved
 * designs round angles, so copies match by place, not exactly).
 */
export function removeSeed(design, shape, i, sym, size = 45) {
  const q = design.seeds[i];
  if (!q) return design;
  const drop = new Set([i]);
  for (const im of images(q.th, sym)) {
    const p = shape.point(im.th, q.t);
    let best = -1, bd = size * 0.2;
    design.seeds.forEach((s, j) => { const d = dist(shape.point(s.th, s.t), p); if (d < bd) { bd = d; best = j; } });
    if (best >= 0) drop.add(best);
  }
  return { shape: design.shape, panels: design.panels, seeds: design.seeds.filter((_, j) => !drop.has(j)) };
}

/** Removes stamped panel i and its copies. */
export function removePanel(design, i, sym) {
  const drop = new Set(orbitOf(design, i, sym));
  return { shape: design.shape, panels: design.panels.filter((_, j) => !drop.has(j)), seeds: design.seeds };
}

/** Moves seed i (and its copies) to (th, t); it becomes a panel placed by hand. */
export function moveSeed(design, shape, i, th, t, opts) {
  const s = design.seeds[i];
  if (!s) return design;
  const ims = images(s.th, opts.sym);
  const d = copy(design);
  d.seeds = d.seeds.filter((q) => !(Math.abs(q.t - s.t) < 1e-9 && ims.some((im) => Math.abs(Math.sin((im.th - q.th) / 2)) < 1e-7)));
  return addSeed(d, shape, wrap(th), Math.min(0.999, Math.max(0.001, t)), opts);
}

/**
 * Moves or pushes an orb and its symmetric copies: change { th, t } and/or
 * { depth } (mm, out along the normal; negative is in). Unlike addSeed it
 * leaves the other orbs alone, so dragging past them is harmless. The orb
 * becomes fixed: filling won't move it again.
 */
export function editSeed(design, i, change, opts) {
  const s = design.seeds[i];
  if (!s) return design;
  const { sym = {} } = opts;
  const old = images(s.th, sym);
  const same = (q, im) => Math.abs(q.t - s.t) < 1e-9 && Math.abs(Math.sin((im.th - q.th) / 2)) < 1e-7;
  const th = wrap(change.th ?? s.th), t = Math.min(0.999, Math.max(0.001, change.t ?? s.t));
  const depth = Math.max(-50, Math.min(50, change.depth ?? s.depth ?? 0));
  const next = images(th, sym);
  const extra = depth ? { depth } : {};
  const d = copy(design);
  if (next.length === old.length) {
    // Each copy moves to the matching copy of the new place.
    d.seeds = d.seeds.map((q) => {
      const k = old.findIndex((im) => same(q, im));
      return k < 0 ? q : { th: next[k].th, t, fixed: true, ...extra };
    });
  } else {
    d.seeds = d.seeds.filter((q) => !old.some((im) => same(q, im)));
    d.seeds.push(...next.map((im) => ({ th: im.th, t, fixed: true, ...extra })));
  }
  return d;
}

/**
 * One dab of the sculpting brush at (th, t) and its symmetric copies: returns
 * the profile with its sculpt grid changed. brush: { radius (mm), strength
 * (mm at the middle), mode: 'raise' | 'lower' | 'smooth' }. The brush fades
 * smoothly to nothing at its edge.
 */
export function sculptDab(profile, shape, th, t, brush, sym) {
  const { w, h } = SCULPT;
  const d = profile.sculpt ? profile.sculpt.d.slice() : new Array(w * h).fill(0);
  const before = d.slice();
  const R = brush.radius;
  const sign = brush.mode === 'lower' ? -1 : 1;
  for (const im of images(th, sym)) {
    const c = shape.point(im.th, t);
    for (let j = 0; j < h; j++) {
      const tj = j / (h - 1);
      // Rows the brush can't reach are skipped.
      if (Math.abs(shape.yAt(tj) - c[1]) > R * 1.5 && Math.abs(tj - t) * shape.L > R * 1.5) continue;
      for (let i = 0; i < w; i++) {
        const k = j * w + i, p = shape.point((i * TAU) / w, tj), r = dist(p, c);
        if (r >= R) continue;
        const f = (1 - (r / R) ** 2) ** 2;
        if (brush.mode === 'smooth') {
          const nb = [j * w + ((i + 1) % w), j * w + ((i + w - 1) % w), Math.max(0, j - 1) * w + i, Math.min(h - 1, j + 1) * w + i];
          const avg = nb.reduce((a, q) => a + before[q], 0) / nb.length;
          d[k] += (avg - before[k]) * Math.min(1, f);
        } else {
          d[k] += sign * brush.strength * f;
        }
        d[k] = Math.min(SCULPT.max, Math.max(-SCULPT.max, d[k]));
      }
    }
  }
  const out = { ...profile, sculpt: { w, h, d } };
  if (!d.some((v) => v !== 0)) delete out.sculpt;
  return out;
}

// Polygon helpers for reshaping.
export const rotatePoly = (poly, a) => poly.map(([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]);
export const scalePoly = (poly, f) => poly.map(([x, y]) => [x * f, y * f]);

/** The convex hull of points, counter-clockwise. */
export function hull(pts) {
  const p = pts.map((q) => [...q]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of p.slice().reverse()) { while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

// A smooth closed curve through the corners of a polygon (centripetal-free
// Catmull-Rom), as short straight pieces about `step` long.
export function smoothPoly(poly, step) {
  const n = poly.length, out = [];
  for (let i = 0; i < n; i++) {
    const p0 = poly[(i + n - 1) % n], p1 = poly[i], p2 = poly[(i + 1) % n], p3 = poly[(i + 2) % n];
    const k = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / step));
    for (let s = 0; s < k; s++) {
      const u = s / k, u2 = u * u, u3 = u2 * u;
      const f = (a, b, c, d) => 0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u2 + (3 * b - a - 3 * c + d) * u3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  return out;
}

/**
 * A panel drawn as corners on the surface ({th, t} points): the outline in
 * the tangent plane at their middle, counter-clockwise, or null if it's too
 * small or folds over itself. With smooth, a curve through the corners.
 */
export function drawnPanel(shape, pts, smooth = false, step = 7.2) {
  if (pts.length < 3) return null;
  const P = pts.map((q) => shape.point(q.th, q.t));
  const c = P.reduce((a, p) => add(a, mul(p, 1 / P.length)), [0, 0, 0]);
  const loc = shape.locate(c, pts[0].th, pts.reduce((a, q) => a + q.t, 0) / pts.length);
  if (!loc) return null;
  const f = shape.frame(loc.th, loc.t);
  let poly = P.map((p) => { const v = sub(p, f.p); return [dot(v, f.e1), dot(v, f.e2)]; });
  // An outline that crosses itself becomes its hull.
  const cross2 = (p1, p2, p3, p4) => {
    const d = (a1, b1, c1) => (b1[0] - a1[0]) * (c1[1] - a1[1]) - (b1[1] - a1[1]) * (c1[0] - a1[0]);
    return d(p1, p2, p3) * d(p1, p2, p4) < 0 && d(p3, p4, p1) * d(p3, p4, p2) < 0;
  };
  const m = poly.length;
  let crossed = false;
  for (let i = 0; i < m && !crossed; i++) for (let j = i + 2; j < m; j++) {
    if (i === 0 && j === m - 1) continue;
    if (cross2(poly[i], poly[(i + 1) % m], poly[j], poly[(j + 1) % m])) { crossed = true; break; }
  }
  if (crossed) poly = hull(poly);
  if (smooth && poly.length >= 3) poly = smoothPoly(poly, step);
  const a = polyArea(poly);
  if (poly.length < 3 || Math.abs(a) < 20) return null;
  if (a < 0) poly = poly.reverse();
  return { th: loc.th, t: loc.t, poly };
}

// Rounds a design for saving: angles to 1e-6, millimetres to 0.01.
export function compact(design) {
  const r6 = (v) => Math.round(v * 1e6) / 1e6, r2 = (v) => Math.round(v * 100) / 100;
  const sh = design.shape;
  return {
    shape: sh && sh.sculpt ? { ...sh, sculpt: { ...sh.sculpt, d: sh.sculpt.d.map((v) => Math.round(v * 10) / 10) } } : sh,
    panels: design.panels.map((p) => ({ th: r6(p.th), t: r6(p.t), ...(p.depth ? { depth: r2(p.depth) } : {}), ...(p.hole ? { hole: true } : {}), ...(p.frozen ? { frozen: true } : {}), poly: p.poly.map(([x, y]) => [r2(x), r2(y)]) })),
    seeds: design.seeds.map((s) => ({ th: r6(s.th), t: r6(s.t), ...(s.fixed ? { fixed: true } : {}), ...(s.depth ? { depth: r2(s.depth) } : {}) })),
  };
}

// Checks a saved design, dropping anything malformed.
export function cleanDesign(src, fallbackShape) {
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  const ok = src && typeof src === 'object';
  const panels = ok && Array.isArray(src.panels) ? src.panels.filter((p) => p && num(p.th) && num(p.t) && p.t >= 0 && p.t <= 1
    && Array.isArray(p.poly) && p.poly.length >= 3 && p.poly.length <= 64 && p.poly.every((q) => Array.isArray(q) && num(q[0]) && num(q[1])))
    .map((p) => ({ th: p.th, t: p.t, poly: p.poly, ...(num(p.depth) && p.depth ? { depth: Math.max(-50, Math.min(50, p.depth)) } : {}), ...(p.hole === true ? { hole: true } : {}), ...(p.frozen === true ? { frozen: true } : {}) })) : [];
  const seeds = ok && Array.isArray(src.seeds) ? src.seeds.filter((s) => s && num(s.th) && num(s.t) && s.t >= 0 && s.t <= 1)
    .map((s) => ({ th: s.th, t: s.t, ...(s.fixed === true ? { fixed: true } : {}), ...(num(s.depth) && s.depth ? { depth: Math.max(-50, Math.min(50, s.depth)) } : {}) })) : [];
  return { shape: ok && src.shape && typeof src.shape === 'object' ? src.shape : fallbackShape, panels, seeds };
}
