// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// The base shape: a surface of revolution from a profile curve, optionally
// with lobes around it. Points on it are addressed by (th, t): th is the
// angle around the vertical axis, t runs from 0 at the top opening to 1 at
// the bottom rim, proportional to length along the profile. Units are mm,
// y points up. Sculpting adds a smooth push in or out on top (see SCULPT).
// No DOM access, so it runs under Node.

export const MIN_RADIUS = 12;
// Sculpting: pushes out (mm, negative is in) on a grid, w around by h from
// the top opening to the bottom rim, smoothly in between.
export const SCULPT = { w: 96, h: 48, max: 200 };
const TABLE = 241;

// Profiles list [radius, height] points from the top opening to the bottom rim.
export const PRESETS = {
  dome: { pts: [[38, 230], [110, 214], [165, 174], [196, 110], [205, 40], [207, 0]], lobes: 0, depth: 0 },
  cone: { pts: [[40, 190], [120, 95], [200, 0]], lobes: 0, depth: 0 },
  bell: { pts: [[40, 250], [92, 232], [118, 172], [140, 96], [182, 34], [222, 0]], lobes: 0, depth: 0 },
  tulip: { pts: [[100, 200], [122, 160], [118, 92], [86, 32], [42, 0]], lobes: 0, depth: 0 },
  drum: { pts: [[150, 200], [150, 100], [150, 0]], lobes: 0, depth: 0 },
  flower: { pts: [[40, 200], [115, 180], [170, 120], [195, 50], [200, 0]], lobes: 6, depth: 0.07 },
};

export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a) => Math.hypot(a[0], a[1], a[2]);
export const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// Checks and repairs a saved or edited profile: at least two points, heights
// strictly falling from top to bottom, radii at least MIN_RADIUS.
export function cleanProfile(src) {
  const base = src && Array.isArray(src.pts) ? src : PRESETS.dome;
  let pts = base.pts
    .filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
    .map(([r, y]) => [Math.min(2000, Math.max(MIN_RADIUS, r)), Math.min(2000, Math.max(-2000, y))]);
  pts.sort((a, b) => b[1] - a[1]);
  pts = pts.filter((p, i) => i === 0 || pts[i - 1][1] - p[1] > 0.5);
  if (pts.length < 2) pts = PRESETS.dome.pts.map((p) => [...p]);
  const lobes = Math.round(Math.min(24, Math.max(0, Number(base.lobes) || 0)));
  const depth = Math.min(0.3, Math.max(0, Number(base.depth) || 0));
  const out = { pts, lobes, depth: lobes ? depth : 0 };
  const sc = base.sculpt;
  if (sc && sc.w === SCULPT.w && sc.h === SCULPT.h && Array.isArray(sc.d) && sc.d.length === SCULPT.w * SCULPT.h) {
    const d = sc.d.map((v) => (Number.isFinite(v) ? Math.min(SCULPT.max, Math.max(-SCULPT.max, v)) : 0));
    if (d.some((v) => v !== 0)) out.sculpt = { w: SCULPT.w, h: SCULPT.h, d };
  }
  return out;
}

// Catmull-Rom weights for a fraction f between the middle two of four points.
const cr = (f) => {
  const f2 = f * f, f3 = f2 * f;
  return [(-f3 + 2 * f2 - f) / 2, (3 * f3 - 5 * f2 + 2) / 2, (-3 * f3 + 4 * f2 + f) / 2, (f3 - f2) / 2];
};
/** The sculpted push at (th, t), smooth and repeating around. */
export function sculptAt(sc, th, t) {
  if (!sc) return 0;
  const { w, h, d } = sc;
  const x = ((((th / TAU) * w) % w) + w) % w, y = Math.min(1, Math.max(0, t)) * (h - 1);
  const i = Math.floor(x), j = Math.min(h - 2, Math.floor(y));
  const wx = cr(x - i), wy = cr(y - j);
  let v = 0;
  for (let b = 0; b < 4; b++) {
    const row = Math.min(h - 1, Math.max(0, j - 1 + b)) * w;
    let r = 0;
    for (let a = 0; a < 4; a++) r += wx[a] * d[row + ((i - 1 + a + w) % w)];
    v += wy[b] * r;
  }
  return v;
}

// Centripetal Catmull-Rom through the profile points.
function spline(pts, perSeg = 24) {
  const out = [];
  const n = pts.length;
  const P = (i) => pts[Math.max(0, Math.min(n - 1, i))];
  const ext = (i) => {
    if (i < 0) return [2 * pts[0][0] - pts[1][0], 2 * pts[0][1] - pts[1][1]];
    if (i > n - 1) return [2 * pts[n - 1][0] - pts[n - 2][0], 2 * pts[n - 1][1] - pts[n - 2][1]];
    return P(i);
  };
  for (let i = 0; i < n - 1; i++) {
    const p0 = ext(i - 1), p1 = P(i), p2 = P(i + 1), p3 = ext(i + 2);
    const tj = (a, b) => Math.max(1e-6, Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])));
    const t1 = tj(p0, p1), t2 = t1 + tj(p1, p2), t3 = t2 + tj(p2, p3);
    for (let k = 0; k < perSeg; k++) {
      const t = t1 + ((t2 - t1) * k) / perSeg;
      const lerp = (a, b, ta, tb) => [
        ((tb - t) * a[0] + (t - ta) * b[0]) / (tb - ta),
        ((tb - t) * a[1] + (t - ta) * b[1]) / (tb - ta),
      ];
      const a1 = lerp(p0, p1, 0, t1), a2 = lerp(p1, p2, t1, t2), a3 = lerp(p2, p3, t2, t3);
      const b1 = lerp(a1, a2, 0, t2), b2 = lerp(a2, a3, t1, t3);
      out.push(lerp(b1, b2, t1, t2));
    }
  }
  out.push([...pts[n - 1]]);
  return out;
}

export function buildShape(profile) {
  const prof = cleanProfile(profile);
  const raw = spline(prof.pts);
  const cum = [0];
  for (let i = 1; i < raw.length; i++) cum.push(cum[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]));
  const L = cum[cum.length - 1];
  const R = new Float64Array(TABLE), Y = new Float64Array(TABLE);
  let k = 0;
  for (let m = 0; m < TABLE; m++) {
    const s = (L * m) / (TABLE - 1);
    while (k < raw.length - 2 && cum[k + 1] < s) k++;
    const f = cum[k + 1] > cum[k] ? Math.min(1, Math.max(0, (s - cum[k]) / (cum[k + 1] - cum[k]))) : 0;
    R[m] = Math.max(MIN_RADIUS, raw[k][0] + (raw[k + 1][0] - raw[k][0]) * f);
    Y[m] = raw[k][1] + (raw[k + 1][1] - raw[k][1]) * f;
  }
  const { lobes, depth } = prof;
  const lobe = (th) => 1 + depth * Math.cos(lobes * th);
  const at = (arr, t) => {
    const x = Math.min(1, Math.max(0, t)) * (TABLE - 1);
    const i = Math.min(TABLE - 2, Math.floor(x));
    return arr[i] + (arr[i + 1] - arr[i]) * (x - i);
  };
  const sc = prof.sculpt;
  const radius = sc ? (th, t) => Math.max(MIN_RADIUS, at(R, t) * lobe(th) + sculptAt(sc, th, t)) : (th, t) => at(R, t) * lobe(th);
  const point = (th, t) => {
    const r = radius(th, t);
    return [r * Math.cos(th), at(Y, t), r * Math.sin(th)];
  };
  const dth = (th, t) => { const e = 1e-4; return mul(sub(point(th + e, t), point(th - e, t)), 0.5 / e); };
  const dt = (th, t) => {
    const e = 1e-4, a = Math.max(0, t - e), b = Math.min(1, t + e);
    return mul(sub(point(th, b), point(th, a)), 1 / (b - a));
  };
  // Outward normal and a tangent frame: e1 runs around (growing th), e2 down the profile.
  const frame = (th, t) => {
    const a = dth(th, t), b = dt(th, t);
    const n = norm(cross(a, b));
    const e1 = norm(a);
    return { p: point(th, t), n, e1, e2: cross(n, e1) };
  };
  let maxR = 0;
  for (let m = 0; m < TABLE; m++) maxR = Math.max(maxR, R[m]);
  maxR *= 1 + depth;
  if (sc) maxR += Math.max(0, ...sc.d);
  let minY = Infinity, maxY = -Infinity;
  for (let m = 0; m < TABLE; m++) { minY = Math.min(minY, Y[m]); maxY = Math.max(maxY, Y[m]); }

  // Finds (th, t) of the surface point nearest p, starting from a nearby guess.
  // Returns null when the nearest point is past the top or bottom edge.
  const locate = (p, th0, t0) => {
    let th = th0, t = t0;
    for (let it = 0; it < 8; it++) {
      const q = point(th, t), a = dth(th, t), b = dt(th, t), d = sub(p, q);
      const aa = dot(a, a), ab = dot(a, b), bb = dot(b, b), da = dot(d, a), db = dot(d, b);
      const det = aa * bb - ab * ab || 1;
      th += (da * bb - db * ab) / det;
      t += (db * aa - da * ab) / det;
      if (t < -0.2 || t > 1.2) break;
    }
    if (!(t >= 0 && t <= 1)) return null;
    return { th: wrap(th), t };
  };
  return { profile: prof, L, maxR, minY, maxY, radius, point, frame, dth, dt, locate, rAt: (t) => at(R, t), yAt: (t) => at(Y, t) };
}

export const TAU = Math.PI * 2;
export const wrap = (th) => ((th % TAU) + TAU) % TAU;

// Surface area in mm² (used for fill densities).
export function shapeArea(shape, n = 64) {
  let a = 0;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    a += shape.rAt(t) * TAU * (shape.L / n);
  }
  return a;
}

// A stamped panel lives in the tangent plane at (th, t) with a 2D polygon
// (mm, counter-clockwise seen from outside) in the frame (e1, e2). The plane
// is moved in along the normal by half the average gap between its corners
// and the surface, so the panel sits across the surface rather than on top.
export function buildPanel(shape, panel) {
  const f = shape.frame(panel.th, panel.t);
  const poly = panel.poly;
  const at = (x, y, c) => add(c, add(mul(f.e1, x), mul(f.e2, y)));
  let h = 0, r = 0;
  for (const [x, y] of poly) {
    const q = at(x, y, f.p);
    const loc = shape.locate(q, panel.th, panel.t);
    const s = loc ? shape.point(loc.th, loc.t) : null;
    h += s ? dot(f.n, sub(q, s)) : 0;
    r = Math.max(r, Math.hypot(x, y));
  }
  h /= poly.length || 1;
  // depth pushes the panel out (or in, below zero) along the surface normal.
  const c = add(sub(f.p, mul(f.n, h / 2)), mul(f.n, panel.depth || 0));
  return { c, n: f.n, e1: f.e1, e2: f.e2, poly, r, corners: poly.map(([x, y]) => at(x, y, c)), th: panel.th, t: panel.t, hole: !!panel.hole, frozen: !!panel.frozen };
}

// Regular polygon with flat-to-flat width w; one edge faces direction a (radians in the e1/e2 frame).
export function regularPolygon(sides, w, a = Math.PI / 2) {
  const n = Math.max(3, Math.min(12, Math.round(sides)));
  const R = w / 2 / Math.cos(Math.PI / n);
  const out = [];
  for (let k = 0; k < n; k++) {
    const phi = a - Math.PI / n + (TAU * k) / n;
    out.push([R * Math.cos(phi), R * Math.sin(phi)]);
  }
  return out;
}

export function polyArea(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

export function inPolygon(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Distance from (x, y) to the polygon's outline.
export function polyEdgeDistance(poly, x, y) {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i], [bx, by] = poly[(i + 1) % poly.length];
    const dx = bx - ax, dy = by - ay;
    const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(ax + dx * u - x, ay + dy * u - y));
  }
  return best;
}

// Keeps the part of a 2D polygon where f(x, y) >= 0 (f linear).
export function clipPoly(poly, f) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const fp = f(p[0], p[1]), fq = f(q[0], q[1]);
    if (fp >= 0) out.push(p);
    if ((fp >= 0) !== (fq >= 0)) {
      const s = fp / (fp - fq);
      out.push([p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s]);
    }
  }
  return out;
}
