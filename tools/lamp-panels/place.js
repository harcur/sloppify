// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// An SVG drawing as lines on the lamp: reading the lines out of the file,
// and laying them on the shade at a size, turned, flipped and copied.

import { TAU, wrap } from './shape.js';
import { wpi } from './net.js';
import { shapeToPath, flattenPath } from '../../shared/svgpath.js';

const SHAPES = new Set(['path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse']);
const GROUPS = new Set(['g', 'a', 'switch', 'svg']);
const MM = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6 };
const CORNER = Math.cos((35 * Math.PI) / 180); // a sharper turn than this is a corner
const STEP = 8; // mm, longest straight step (a straight line bends round the lamp)
export const MAX_POINTS = 8000; // points in every copy together

// An element's own transform, [a, b, c, d, e, f], as the browser reads it.
const domMatrix = (el) => {
  const m = el.transform?.baseVal?.consolidate?.()?.matrix;
  return m ? [m.a, m.b, m.c, m.d, m.e, m.f] : null;
};
const mul = (m, n) => (n ? [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]] : m);
const hidden = (el) => /(^|;)\s*(display\s*:\s*none|visibility\s*:\s*hidden)/i.test(el.getAttribute('style') || '')
  || el.getAttribute('display') === 'none' || el.getAttribute('visibility') === 'hidden';

/**
 * Every line of an SVG drawing: the middle of each stroke and the edge of
 * each filled shape, whatever its paint (hidden shapes are left out, and a
 * rectangle that is just the page). Text and pictures have no lines.
 * Returns { lines: [[[x, y], ...], ...], w, h, mm } round the middle of the
 * drawing, mm being its own millimetres per unit (0 if it doesn't say), or
 * null when there are no lines.
 */
export function readSvg(root, { byId = () => null, matrixOf = domMatrix } = {}) {
  const items = [];
  const walk = (el, m, depth, viaUse) => {
    if (depth > 64 || hidden(el)) return;
    const tag = el.localName, own = depth ? mul(m, matrixOf(el)) : m;
    if (SHAPES.has(tag)) {
      const d = tag === 'path' ? el.getAttribute('d') : shapeToPath(tag, (a) => el.getAttribute(a));
      if (d) items.push({ d, m: own, tag });
    } else if (tag === 'use') {
      const ref = (el.getAttribute('href') || el.getAttribute('xlink:href') || '').replace(/^#/, ''), to = ref && byId(ref);
      if (to) walk(to, mul(own, [1, 0, 0, 1, parseFloat(el.getAttribute('x')) || 0, parseFloat(el.getAttribute('y')) || 0]), depth + 1, true);
    } else if (GROUPS.has(tag) || (tag === 'symbol' && viaUse)) for (const c of el.children) walk(c, own, depth + 1, false);
  };
  walk(root, [1, 0, 0, 1, 0, 0], 0, false);

  const vb = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const page = vb.length === 4 && vb.every(Number.isFinite) ? vb : [0, 0, parseFloat(root.getAttribute('width')) || 0, parseFloat(root.getAttribute('height')) || 0];
  const flat = (tol) => items.map(({ d, m, tag }) => {
    const s = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
    return { tag, lines: flattenPath(d, tol / s).map(({ pts }) => {
      const P = [];
      for (let i = 0; i < pts.length; i += 2) {
        const x = m[0] * pts[i] + m[2] * pts[i + 1] + m[4], y = m[1] * pts[i] + m[3] * pts[i + 1] + m[5], p = P[P.length - 1];
        if (Number.isFinite(x + y) && (!p || Math.hypot(x - p[0], y - p[1]) > 1e-9)) P.push([x, y]);
      }
      return P;
    }).filter((P) => P.length > 1) };
  });
  const box = (list) => {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const o of list) for (const P of o.lines) for (const [x, y] of P) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); }
    return b;
  };
  // Coarse first, to know the drawing's size; then finely for that size.
  const b0 = box(flat(Math.max(1e-6, Math.hypot(page[2], page[3]) / 200 || 1)));
  const size = Math.hypot(b0[2] - b0[0], b0[3] - b0[1]);
  if (!(size > 0) || !Number.isFinite(size)) return null;
  let list = flat(size / 4000).filter((o) => o.lines.length);
  const isPage = (o) => { const b = box([o]); return o.tag === 'rect' && page[2] > 0 && b[2] - b[0] >= page[2] * 0.98 && b[3] - b[1] >= page[3] * 0.98; };
  if (list.some((o) => !isPage(o))) list = list.filter((o) => !isPage(o));
  // The same line twice (a fill and its stroke as two shapes) counts once.
  const seen = new Set(), lines = [];
  for (const P of list.flatMap((o) => o.lines)) {
    const key = P.map(([x, y]) => `${Math.round((x / size) * 1e4)},${Math.round((y / size) * 1e4)}`).join(' ');
    if (!seen.has(key)) { seen.add(key); lines.push(P); }
  }
  const b = box([{ lines }]), cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
  const unit = /^\s*([\d.]+)\s*(mm|cm|in|pt|pc)\s*$/.exec(root.getAttribute('width') || '');
  return {
    lines: lines.map((P) => P.map(([x, y]) => [x - cx, y - cy])), w: b[2] - b[0], h: b[3] - b[1],
    mm: unit && page[2] > 0 ? (parseFloat(unit[1]) * MM[unit[2]]) / page[2] : 0,
  };
}

// Points of a run that matter: any left out is within tol of the rest.
function simplify(P, tol) {
  const keep = new Uint8Array(P.length), st = [[0, P.length - 1]];
  keep[0] = keep[P.length - 1] = 1;
  while (st.length) {
    const [a, b] = st.pop();
    const [ax, ay] = P[a], ux = P[b][0] - ax, uy = P[b][1] - ay, l2 = ux * ux + uy * uy;
    let far = tol, at = -1;
    for (let i = a + 1; i < b; i++) {
      const s = l2 ? Math.max(0, Math.min(1, ((P[i][0] - ax) * ux + (P[i][1] - ay) * uy) / l2)) : 0;
      const d = Math.hypot(P[i][0] - ax - ux * s, P[i][1] - ay - uy * s);
      if (d > far) { far = d; at = i; }
    }
    if (at >= 0) { keep[at] = 1; st.push([a, at], [at, b]); }
  }
  return P.filter((_, i) => keep[i]);
}

/**
 * The drawing's lines at a scale (mm per unit): [[x, y, cv], ...] each, in
 * mm, with only the points it needs. Points on a smooth stretch are marked
 * cv, so they become curves with handles; corners and ends become nodes.
 */
export function sizeLines(drawing, scale, tol = 0.1) {
  return drawing.lines.map((L) => {
    const P = L.map(([x, y]) => [x * scale, y * scale]), n = P.length, cuts = [0];
    for (let i = 1; i < n - 1; i++) {
      const a = [P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]], b = [P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]];
      if (a[0] * b[0] + a[1] * b[1] < CORNER * Math.hypot(...a) * Math.hypot(...b)) cuts.push(i);
    }
    cuts.push(n - 1);
    const out = [[P[0][0], P[0][1], 0]];
    for (let c = 1; c < cuts.length; c++) {
      // (A closed run starts and ends at one point: split, so it keeps its shape.)
      const R = P.slice(cuts[c - 1], cuts[c] + 1), h = R.length >> 1;
      const shut = R.length > 3 && Math.hypot(R[0][0] - R[R.length - 1][0], R[0][1] - R[R.length - 1][1]) < 1e-6;
      const S = shut ? [...simplify(R.slice(0, h + 1), tol), ...simplify(R.slice(h), tol).slice(1)] : simplify(R, tol);
      for (let i = 1; i < S.length; i++) {
        const [ax, ay] = S[i - 1], [bx, by] = S[i], k = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / STEP));
        for (let j = 1; j <= k; j++) out.push([ax + ((bx - ax) * j) / k, ay + ((by - ay) * j) / k, i === S.length - 1 && j === k ? 0 : 1]);
      }
    }
    return out;
  });
}

/**
 * Flat paper laid on the shade at a point: to(x, y) is where the paper's
 * (x, y) mm lands (x to the right and y down, seen from outside), from() the
 * way back. The paper wraps the cone that touches the shade there, so on a
 * drum or a cone nothing stretches, and on a dome very little does.
 */
export function paperAt(shape, at) {
  const r = Math.max(1, shape.radius(at.th, at.t)), L = shape.L, e = 0.01;
  const a = Math.max(0, at.t - e), b = Math.min(1, at.t + e), slope = (shape.rAt(b) - shape.rAt(a)) / ((b - a) * L);
  if (Math.abs(slope) < 1e-3) {
    return { to: (x, y) => ({ th: at.th - x / r, t: at.t + y / L }), from: (q) => [-wpi(q.th - at.th) * r, (q.t - at.t) * L] };
  }
  const R = r / Math.abs(slope), s = Math.sign(slope); // R: from the cone's tip
  return {
    to(x, y) { const w = R + s * y; return { th: at.th - (Math.atan2(x, w) * R) / r, t: at.t + (s * (Math.hypot(x, w) - R)) / L }; },
    from(q) { const g = (-wpi(q.th - at.th) * r) / R, d = R + s * (q.t - at.t) * L; return [d * Math.sin(g), s * (d * Math.cos(g) - R)]; },
  };
}

// Turned (degrees, clockwise) and flipped left to right, on the paper.
export function turned(turn, flip) {
  const c = Math.cos((turn * Math.PI) / 180), s = Math.sin((turn * Math.PI) / 180), f = flip ? -1 : 1;
  return { to: (x, y) => [f * x * c - y * s, f * x * s + y * c], from: (x, y) => [f * (x * c + y * s), y * c - x * s] };
}

/** Lines (from sizeLines) on the shade, cut off at the two rims. */
export function layLines(shape, lines, at, turn = 0, flip = false) {
  const paper = paperAt(shape, at), T = turned(turn, flip), out = [];
  for (const L of lines) {
    let run = [], prev = null;
    const end = () => { if (run.length > 1) out.push(run); run = []; };
    for (const [x, y, cv] of L) {
      const q = paper.to(...T.to(x, y));
      if (cv) q.cv = 1;
      if (prev) {
        // Where this step crosses a rim, in order.
        const X = [0, 1].map((rim) => (rim - prev.t) / (q.t - prev.t || Infinity)).filter((u) => u > 0 && u < 1).sort((m, n) => m - n);
        for (const u of X) {
          const c = { th: prev.th + (q.th - prev.th) * u, t: Math.round(prev.t + (q.t - prev.t) * u) };
          if (run.length) { run.push(c); end(); } else run = [c];
        }
      }
      if (q.t >= 0 && q.t <= 1) run.push(q); else end();
      prev = q;
    }
    end();
  }
  return out.map((P) => P.map((q) => ({ ...q, th: wrap(q.th) })));
}

/**
 * Where copies go: 'one'; 'pair', with a mirror image across the nearest
 * quarter of the lamp (front, back or a side); or 'all', as Symmetry
 * repeats. The maps, the first being the drawing itself, and the mirror's th.
 */
export function copyMaps(copies, at, transforms) {
  const same = (q) => q;
  if (copies === 'all') return { maps: transforms.map((g) => g.f), axis: null };
  if (copies !== 'pair') return { maps: [same], axis: null };
  const axis = wrap(Math.round(at.th / (TAU / 4)) * (TAU / 4));
  return { maps: [same, (q) => ({ ...q, th: wrap(2 * axis - q.th) })], axis };
}
