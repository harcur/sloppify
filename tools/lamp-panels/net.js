// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

/**
 * The design as lead lines: a network of nodes and straight lines drawn on
 * the shade, in shape coordinates (th around, t from the top opening at 0 to
 * the bottom rim at 1). The pieces of glass are the areas between the lines.
 *
 *   nodes  { th, t, rim, d }  rim: 0 on the top opening, 1 on the bottom
 *          rim, -1 elsewhere; d: pushed out (mm, along the shape's normal)
 *   edges  { a, b }           a line between two nodes, straight in (th, t)
 *   holes  { th, t }          a point in each piece that has no glass
 *
 * Lines may cross without a node there: each stays one line, and moves
 * without the other. Where they cross is worked out when pieces are needed
 * (flat), as the points along curves are.
 *
 * While drawing (setFree) nodes go anywhere. Otherwise moving nodes never
 * changes which pieces there are: a move stops where a line would cross
 * another it didn't cross before, or a corner or line would get too small.
 *
 * Every function here returns a new network and leaves its input alone.
 */

import { TAU, wrap, MIN_RADIUS } from './shape.js';

export const MIN_ANGLE = 30; // degrees between two lines at a node
// Degrees, the widest inside corner a move may make: a little under the 200 the
// pattern flags, since a piece laid flat opens its corners by a degree or two.
export const MAX_CORNER = 195;
export const MAX_BEND = 235; // the same, at a node between just two lines
export const MIN_LEN = 3; // mm, shortest line
export const MIN_GAP = 1.5; // mm, closest a node may come to a line it isn't on
export const MIN_CURVE_LEN = 1; // mm, shortest line on a smooth run (a drawn curve)
const CURVE_TURN = 35; // degrees a smooth run may turn at a node
const EPS = 1e-9;

// Angle difference into (-π, π].
export const wpi = (a) => { a = (a + Math.PI) % TAU; if (a < 0) a += TAU; return a - Math.PI; };

// Local millimetre coordinates round a reference point: across (th scaled
// by the radius there) and down the profile (t scaled by its length).
export function metric(shape, ref) {
  const R = Math.max(MIN_RADIUS, shape.radius(ref.th, ref.t)), L = shape.L;
  const m = (q) => [wpi(q.th - ref.th) * R, (q.t - ref.t) * L];
  // A line from A to B: its far end measured from its near one, so a line
  // across the far side of the lamp doesn't wrap round.
  m.seg = (A, B) => { const a = m(A); return [a, [a[0] + wpi(B.th - A.th) * R, a[1] + (B.t - A.t) * L]]; };
  return m;
}

const copyNet = (net) => ({ nodes: net.nodes.map((n) => ({ ...n })), edges: net.edges.map((e) => ({ ...e })), holes: net.holes.map((h) => ({ ...h })) });
export const emptyNet = () => ({ nodes: [], edges: [], holes: [] });

// Segment helpers in a 2D frame.
const orient = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
function crossAt(p, q, a, b) {
  const r = [q[0] - p[0], q[1] - p[1]], s = [b[0] - a[0], b[1] - a[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-12) return null;
  const u = ((a[0] - p[0]) * s[1] - (a[1] - p[1]) * s[0]) / den, v = ((a[0] - p[0]) * r[1] - (a[1] - p[1]) * r[0]) / den;
  return u > 1e-9 && u < 1 - 1e-9 && v > 1e-9 && v < 1 - 1e-9 ? { u, v } : null;
}
function segDist(p, a, b) {
  const ux = b[0] - a[0], uy = b[1] - a[1], l2 = ux * ux + uy * uy;
  const s = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ux + (p[1] - a[1]) * uy) / l2)) : 0;
  return { d: Math.hypot(p[0] - a[0] - ux * s, p[1] - a[1] - uy * s), s };
}

// The same, on plain numbers: the distance from (px, py) to the segment
// (ax, ay)–(bx, by), and whether segments P–Q and A–B cross (as crossAt).
function segD(px, py, ax, ay, bx, by) {
  const ux = bx - ax, uy = by - ay, l2 = ux * ux + uy * uy;
  const s = l2 ? Math.max(0, Math.min(1, ((px - ax) * ux + (py - ay) * uy) / l2)) : 0;
  return Math.hypot(px - ax - ux * s, py - ay - uy * s);
}
function crosses(px, py, qx, qy, ax, ay, bx, by) {
  const rx = qx - px, ry = qy - py, sx = bx - ax, sy = by - ay, den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return false;
  const u = ((ax - px) * sy - (ay - py) * sx) / den, v = ((ax - px) * ry - (ay - py) * rx) / den;
  return u > 1e-9 && u < 1 - 1e-9 && v > 1e-9 && v < 1 - 1e-9;
}

// Incident edges of every node.
const ADJ = new WeakMap();
export function adjacency(net) {
  // Kept by the list of lines, not the net: moving nodes makes a new net
  // with the same lines, many times a drag.
  const c = ADJ.get(net.edges);
  if (c && c.e === net.edges.length && c.n === net.nodes.length) return c.A;
  const A = net.nodes.map(() => []);
  net.edges.forEach((e, k) => { A[e.a].push(k); A[e.b].push(k); });
  ADJ.set(net.edges, { A, e: net.edges.length, n: net.nodes.length });
  return A;
}
const other = (e, i) => (e.a === i ? e.b : e.a);

// Edges around a node, counter-clockwise (seen from outside), with angles.
function around(net, shape, i) {
  const A = adjacency(net)[i], n = net.nodes[i], m = metric(shape, n);
  return A.map((k) => { const [x, y] = m(net.nodes[other(net.edges[k], i)]); return { k, a: Math.atan2(y, x), len: Math.hypot(x, y) }; })
    .sort((p, q) => p.a - q.a);
}

/**
 * The pieces: each a loop of nodes, counter-clockwise seen from outside.
 * The two loops round the openings (and the outsides of lines that don't
 * reach anything) are left out.
 */
const FACES = new WeakMap();
// The area under the profile: L times the integral of the radius from the
// top down to t, at fine steps (kept per shape). A loop's area on the shade
// is the sum of its steps round (dth) times this at their middle (Green's
// theorem with dA = r dth ds), exact however fast the radius changes. An
// older shortcut weighted a flat shoelace sum by the radius, which isn't
// the same from one place to another: where a shape narrows fast (the
// bottom of an egg) real pieces came out with no area and weren't drawn.
const UNDER = new WeakMap();
function underProfile(shape) {
  let U = UNDER.get(shape);
  if (U) return U;
  const n = 512, F = new Float64Array(n + 1), L = shape.L;
  for (let k = 1; k <= n; k++) {
    const a = Math.max(MIN_RADIUS, shape.rAt((k - 1) / n)), b = Math.max(MIN_RADIUS, shape.rAt(k / n));
    F[k] = F[k - 1] + ((a + b) / 2) * (L / n);
  }
  U = (t) => { const x = Math.min(n, Math.max(0, t * n)), i = Math.min(n - 1, Math.floor(x)), f = x - i; return F[i] + (F[i + 1] - F[i]) * f; };
  UNDER.set(shape, U);
  return U;
}
// Free drawing (the Draw stage): lines may end loose, and moves stop only
// where lines would cross; pieces are left as drawn until they're finished
// for cutting (finishLines).
let FREE = false;
export function setFree(on) { FREE = !!on; }
export const isFree = () => FREE;

export function faces(net, shape) {
  let F = FACES.get(net);
  if (F) return F;
  // With curves, the pieces of the lines as worked out (their corners
  // include the points along the curves, numbered after the nodes).
  const flatNet = flat(net, shape);
  if (flatNet !== net) { F = faces(flatNet, shape); FACES.set(net, F); return F; }
  const rot = net.nodes.map((_, i) => around(net, shape, i));
  // Half-edge k*2 runs a→b, k*2+1 runs b→a.
  const from = (h) => (h & 1 ? net.edges[h >> 1].b : net.edges[h >> 1].a);
  const to = (h) => (h & 1 ? net.edges[h >> 1].a : net.edges[h >> 1].b);
  const seen = new Uint8Array(net.edges.length * 2);
  F = [];
  // A piece with another shape floating inside it would be glass with a hole
  // in it, which can't be cut: that area is left open instead.
  const holds = islands(net);
  // The loops that aren't pieces (round the openings, round blank areas,
  // round loose lines), kept aside: no glass is cut at their corners.
  const rest = [];
  for (let h0 = 0; h0 < seen.length; h0++) {
    if (seen[h0]) continue;
    const loop = [];
    let h = h0, guard = 0;
    while (!seen[h] && guard++ < seen.length) {
      seen[h] = 1;
      loop.push(h);
      const v = to(h), R = rot[v], back = h >> 1;
      const at = R.findIndex((r) => r.k === back);
      const nx = R[(at - 1 + R.length) % R.length].k;
      const e = net.edges[nx];
      h = e.a === v ? nx * 2 : nx * 2 + 1;
    }
    // A loose line inside a piece: its loop goes out along it and back.
    // Those out-and-backs aren't part of the piece's outline.
    for (let k = 0, guard2 = 0; loop.length > 2 && k < loop.length && guard2++ < 4 * seen.length;) {
      const nx = (k + 1) % loop.length;
      if (loop[k] >> 1 === loop[nx] >> 1) {
        if (nx > k) loop.splice(k, 2); else { loop.splice(k, 1); loop.splice(0, 1); }
        k = Math.max(0, k - 1);
      } else k++;
    }
    const v = loop.map(from);
    // Unwrapped round the loop: its winding (2π round an opening) and area.
    let th = net.nodes[v[0]].th, wind = 0, area = 0;
    const U = underProfile(shape);
    const pts = [[th, net.nodes[v[0]].t]];
    for (let k = 1; k <= v.length; k++) {
      const q = net.nodes[v[k % v.length]], d = wpi(q.th - net.nodes[v[k - 1]].th);
      wind += d;
      th += d;
      if (k < v.length) pts.push([th, q.t]);
    }
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k], q = pts[(k + 1) % pts.length];
      area -= (q[0] - p[0]) * (U(p[1]) + U(q[1])) / 2;
    }
    if (Math.abs(wind) > Math.PI || area <= 0 || v.length < 3) { rest.push(loop); continue; }
    F.push({ v, he: loop, pts, area });
  }
  F = F.filter((f) => { const on = !holds.some((o) => o.of[f.v[0]] !== o.id && inFace(f, o.q)); if (!on) rest.push(f.he); return on; });
  F.rest = rest;
  FACES.set(net, F);
  return F;
}

// Every closed shape that touches nothing else: a node of it, and which
// group each node is in.
function islands(net) {
  const A = adjacency(net), seen = new Int32Array(net.nodes.length), out = [];
  let groups = 0;
  for (let i = 0; i < A.length; i++) {
    if (seen[i] || !A[i].length) continue;
    const st = [i];
    let n = 0, e = 0, rim = false;
    seen[i] = ++groups;
    while (st.length) {
      const x = st.pop();
      n++; e += A[x].length; rim ||= net.nodes[x].rim >= 0;
      for (const k of A[x]) { const y = other(net.edges[k], x); if (!seen[y]) { seen[y] = groups; st.push(y); } }
    }
    if (!rim && e / 2 >= n) out.push({ q: net.nodes[i], id: groups, of: seen });
  }
  return groups > 1 ? out : [];
}

// Whether (th, t) is inside a face's loop.
function inFace(f, q) {
  const th0 = f.pts[0][0], x = th0 + wpi(q.th - th0), y = q.t;
  let inside = false;
  const P = f.pts;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    if ((P[i][1] > y) !== (P[j][1] > y) && x < ((P[j][0] - P[i][0]) * (y - P[i][1])) / (P[j][1] - P[i][1]) + P[i][0]) inside = !inside;
  }
  return inside;
}
export function faceAt(net, shape, q) {
  const F = faces(net, shape);
  for (let i = 0; i < F.length; i++) if (inFace(F[i], q)) return i;
  return -1;
}

// A point well inside a face: its middle if that's inside, else the grid
// point farthest from its outline.
export function insidePoint(net, shape, fi) {
  const f = faces(net, shape)[fi];
  const P = f.pts, n = P.length;
  let cx = 0, cy = 0, a = 0;
  for (let i = 0; i < n; i++) {
    const p = P[i], q = P[(i + 1) % n], w = p[0] * q[1] - q[0] * p[1];
    a += w; cx += (p[0] + q[0]) * w; cy += (p[1] + q[1]) * w;
  }
  const c = Math.abs(a) > 1e-12 ? { th: wrap(cx / (3 * a)), t: cy / (3 * a) } : { th: wrap(P[0][0]), t: P[0][1] };
  const m = metric(shape, c);
  const clear = (q) => {
    const xy = m(q);
    let d = Infinity;
    for (let i = 0; i < n; i++) d = Math.min(d, segDist(xy, m({ th: P[i][0], t: P[i][1] }), m({ th: P[(i + 1) % n][0], t: P[(i + 1) % n][1] })).d);
    return d;
  };
  if (inFace(f, c) && clear(c) > 2) return c;
  let best = c, bd = -1;
  const xs = P.map((p) => p[0]), ys = P.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  for (let i = 1; i < 12; i++) for (let j = 1; j < 12; j++) {
    const q = { th: wrap(x0 + ((x1 - x0) * i) / 12), t: y0 + ((y1 - y0) * j) / 12 };
    if (!inFace(f, q)) continue;
    const d = clear(q);
    if (d > bd) { bd = d; best = q; }
  }
  return best;
}

// Symmetry ------------------------------------------------------------------

// The maps a design repeats under: turns, and with mirror, reflections.
export function transforms(sym = {}) {
  const n = Math.max(1, sym.n | 0), out = [];
  for (let k = 0; k < n; k++) {
    const a = (TAU * k) / n;
    out.push({ k, mirror: false, f: (q) => ({ ...q, th: wrap(q.th + a) }) });
    if (sym.mirror) out.push({ k, mirror: true, f: (q) => ({ ...q, th: wrap(a - q.th) }) });
  }
  return out;
}
const near = (p, q, tol = 1e-5) => Math.abs(wpi(p.th - q.th)) < tol && Math.abs(p.t - q.t) < tol;
export function nodeAt(net, q, tol = 1e-5) { return net.nodes.findIndex((n) => near(n, q, tol)); }

// Whether a point lies on a mirror line (where its copies meet).
export function onMirror(q, sym) {
  if (!sym.mirror) return false;
  const step = Math.PI / Math.max(1, sym.n | 0);
  return Math.abs(wpi(q.th - Math.round(q.th / step) * step)) < 1e-6;
}
export function snapMirror(th, sym, tol) {
  if (!sym.mirror) return th;
  const step = Math.PI / Math.max(1, sym.n | 0), k = Math.round(th / step);
  return Math.abs(th - k * step) < tol ? wrap(k * step) : th;
}

// Node i and its copies: [index, map] pairs, one per copy.
export function orbit(net, i, sym) {
  const p = net.nodes[i], out = [];
  for (const g of transforms(sym)) {
    const j = nodeAt(net, g.f(p));
    if (j >= 0 && !out.some(([k]) => k === j)) out.push([j, g]);
  }
  return out;
}

// Building blocks (on a working copy) -------------------------------------------

function work(net) {
  const w = copyNet(net);
  w.dead = new Set();
  // Lines that already ended loose: they were drawn that way, so they stay.
  const deg = new Int32Array(net.nodes.length);
  for (const e of net.edges) { deg[e.a]++; deg[e.b]++; }
  w.loose = new Set();
  deg.forEach((d, i) => { if (d === 1) w.loose.add(i); });
  return w;
}
function finish(w) {
  delete w.loose;
  delete w.l;
  if (!w.dead.size && !w.edges.some((e) => e.dead)) { delete w.dead; return w; }
  const map = new Int32Array(w.nodes.length).fill(-1), nodes = [];
  w.nodes.forEach((n, i) => { if (!w.dead.has(i)) { map[i] = nodes.length; nodes.push(n); } });
  const seen = new Set(), edges = [];
  for (const e of w.edges) {
    if (e.dead || map[e.a] < 0 || map[e.b] < 0 || e.a === e.b) continue;
    const a = map[e.a], b = map[e.b], key = a < b ? `${a},${b}` : `${b},${a}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({ a, b, ...(e.c ? { c: e.c } : {}), ...(e.fresh ? { fresh: true } : {}), ...(e.path ? { path: true } : {}), ...(e.l !== undefined ? { l: e.l } : {}) });
  }
  return { nodes, edges, holes: w.holes };
}
const live = (w) => w.edges.filter((e) => !e.dead);
const hasEdge = (w, a, b) => w.edges.some((e) => !e.dead && ((e.a === a && e.b === b) || (e.a === b && e.b === a)));
function addEdge(w, a, b) {
  if (a === b || hasEdge(w, a, b)) return;
  w.edges.push({ a, b, fresh: true, ...(w.l !== undefined ? { l: w.l } : {}) });
}
function markPath(w, a, b) {
  for (const e of w.edges) if (!e.dead && ((e.a === a && e.b === b) || (e.a === b && e.b === a))) e.path = true;
}
function addNode(w, q) {
  w.nodes.push({ th: wrap(q.th), t: q.rim === 0 ? 0 : q.rim === 1 ? 1 : q.t, rim: q.rim ?? -1, ...(q.d ? { d: q.d } : {}), ...(q.cv && !(q.rim >= 0) ? { cv: 1 } : {}) });
  return w.nodes.length - 1;
}
const isRimEdge = (w, e) => w.nodes[e.a].rim >= 0 && w.nodes[e.a].rim === w.nodes[e.b].rim;
// A point along edge e (s from a to b), in shape coordinates.
function along(w, e, s) {
  const A = w.nodes[e.a], B = w.nodes[e.b];
  const rim = A.rim >= 0 && A.rim === B.rim ? A.rim : -1;
  return { th: wrap(A.th + wpi(B.th - A.th) * s), t: rim >= 0 ? rim : A.t + (B.t - A.t) * s, rim };
}
function splitEdge(w, k, s) {
  const e = w.edges[k], i = addNode(w, along(w, e, s));
  e.dead = true;
  const l = e.l !== undefined ? { l: e.l } : {};
  w.edges.push({ a: e.a, b: i, fresh: e.fresh, path: e.path, ...l }, { a: i, b: e.b, fresh: e.fresh, path: e.path, ...l });
  return i;
}
// A point lines pass through without meeting (see collapse), or one where
// they do meet: a node.
function passes(w, i) { const n = w.nodes[i]; if (n.cv && n.rim < 0) w.nodes[i] = { ...n, x: 1 }; }
function pin(w, i) { const { cv, x, ...n } = w.nodes[i]; if (cv || x) w.nodes[i] = n; return i; }
// Lines crossing there meet from now on.
function meet(w, i) { const { x, ...n } = w.nodes[i]; if (x) w.nodes[i] = n; return i; }
// Drawing freely, a point along a curve: nothing near it pulls it in.
function curvePoint(w, shape, q) {
  const m = metric(shape, q);
  const i = w.nodes.findIndex((n, j) => Math.abs(n.t - q.t) * shape.L < 0.02 && !w.dead.has(j) && Math.hypot(...m(n)) < 0.02);
  if (i < 0) return addNode(w, { th: q.th, t: Math.min(1 - 1e-4, Math.max(1e-4, q.t)), cv: 1 });
  passes(w, i);
  return i;
}

// The node at q: an existing one within snap mm, a new one on a line or the
// rim within snap mm, or a new free node.
function nodeFor(w, shape, q, snap) {
  const m = metric(shape, q);
  let best = -1, bd = snap;
  // (Only what's at about this height is measured: most of a big drawing isn't.)
  const L = shape.L;
  w.nodes.forEach((n, i) => {
    if (Math.abs(n.t - q.t) * L >= bd || w.dead.has(i)) return;
    // (A point along a curve is no node: only right by it, else on the curve.)
    const [x, y] = m(n), d = Math.hypot(x, y);
    if (d < bd && (!n.cv || d < 0.3)) { bd = d; best = i; }
  });
  if (best >= 0) return best;
  // Onto the rim.
  for (const rim of [0, 1]) {
    if (Math.abs(q.t - rim) * shape.L > snap) continue;
    const at = { th: q.th, t: rim };
    for (const [k, e] of w.edges.entries()) {
      if (e.dead || !isRimEdge(w, e) || w.nodes[e.a].rim !== rim) continue;
      const A = w.nodes[e.a], d = wpi(w.nodes[e.b].th - A.th), x = wpi(at.th - A.th);
      if (d * x >= 0 && Math.abs(x) <= Math.abs(d)) return splitEdge(w, k, x / d);
    }
    return addNode(w, { th: q.th, rim });
  }
  let ek = -1, es = 0;
  bd = snap;
  w.edges.forEach((e, k) => {
    if (e.dead) return;
    const ta = w.nodes[e.a].t, tb = w.nodes[e.b].t;
    if ((Math.min(ta, tb) - q.t) * L >= bd || (q.t - Math.max(ta, tb)) * L >= bd) return;
    const r = segDist([0, 0], ...m.seg(w.nodes[e.a], w.nodes[e.b]));
    if (r.d < bd && r.s > 1e-6 && r.s < 1 - 1e-6) { bd = r.d; ek = k; es = r.s; }
  });
  if (ek >= 0) return splitEdge(w, ek, es);
  return addNode(w, { th: q.th, t: Math.min(1, Math.max(0, q.t)), cv: q.cv });
}

/**
 * A straight line from node a to node b, split wherever it crosses a line
 * (or passes through a node). Returns the nodes along it, a to b.
 */
function lineBetween(w, shape, a, b, snap) {
  const path = [a];
  let cur = a;
  for (let guard = 0; guard < 400 && cur !== b; guard++) {
    const A = w.nodes[cur], m = metric(shape, A), P = [0, 0], Q = m(w.nodes[b]);
    const len = Math.hypot(Q[0], Q[1]);
    if (len < 1e-9) break;
    const tb = w.nodes[b].t, slack = 2 / shape.L, lo = Math.min(A.t, tb) - slack, hi = Math.max(A.t, tb) + slack;
    // The first thing on the way: a node it passes close to, or a crossing.
    let first = null;
    w.nodes.forEach((n, i) => {
      if (n.t < lo || n.t > hi || i === cur || i === b || w.dead.has(i)) return;
      const r = segDist(m(n), P, Q);
      if (r.d < Math.min(snap, 2) && r.s > 0 && r.s < 1 && (!first || r.s < first.s)) first = { s: r.s, node: i };
    });
    w.edges.forEach((e, k) => {
      if (e.dead || e.a === cur || e.b === cur || e.a === b || e.b === b) return;
      const t1 = w.nodes[e.a].t, t2 = w.nodes[e.b].t;
      if ((t1 < lo && t2 < lo) || (t1 > hi && t2 > hi)) return;
      const x = crossAt(P, Q, ...m.seg(w.nodes[e.a], w.nodes[e.b]));
      if (x && (!first || x.u < first.s - 1e-9)) first = { s: x.u, edge: k, v: x.v };
    });
    if (!first) { addEdge(w, cur, b); path.push(b); break; }
    let next = first.node;
    if (next === undefined) {
      const e = w.edges[first.edge], m2 = metric(shape, along(w, e, first.v));
      // Right by an end of the line it crosses: through that node instead.
      const da = Math.hypot(...m2(w.nodes[e.a])), db = Math.hypot(...m2(w.nodes[e.b]));
      next = da < Math.min(snap, 2) ? e.a : db < Math.min(snap, 2) ? e.b : splitEdge(w, first.edge, first.v);
    }
    meet(w, next);
    addEdge(w, cur, next);
    path.push(next);
    cur = next;
  }
  return path;
}

// Takes away lines an edit left ending in nothing, over and over, back to
// where they meet others. Lines drawn loose stay (with all, they go too),
// and while drawing freely so does everything: only nodes with no line go.
function prune(w, all = false) {
  const deg = () => {
    const d = new Int32Array(w.nodes.length);
    for (const e of w.edges) if (!e.dead) { d[e.a]++; d[e.b]++; }
    return d;
  };
  for (let guard = 0; guard < 1000; guard++) {
    const d = deg();
    let any = false;
    w.nodes.forEach((n, i) => {
      if (w.dead.has(i) || n.rim >= 0 || d[i] >= 2) return;
      if (!all && d[i] === 1 && (FREE || w.loose.has(i))) return;
      w.dead.add(i);
      for (const e of w.edges) if (!e.dead && (e.a === i || e.b === i)) e.dead = true;
      any = true;
    });
    if (!any) break;
  }
}

// Joins every group of lines that touches nothing else to the nearest node
// outside it (a piece can't have another piece floating inside it). With
// `near`, only groups with a node it says yes to.
function bridge(w, shape, near = null) {
  for (let guard = 0; guard < 300; guard++) {
    const n = w.nodes.length, comp = new Int32Array(n).fill(-1), A = Array.from({ length: n }, () => []);
    for (const e of w.edges) if (!e.dead) { A[e.a].push(e.b); A[e.b].push(e.a); }
    let c = 0;
    for (let i = 0; i < n; i++) {
      if (comp[i] >= 0 || w.dead.has(i)) continue;
      const st = [i];
      comp[i] = c;
      while (st.length) { const x = st.pop(); for (const y of A[x]) if (comp[y] < 0) { comp[y] = c; st.push(y); } }
      c++;
    }
    if (c <= 1) return;
    // The smallest group joins whatever is nearest, with a line that crosses nothing.
    const size = new Int32Array(c);
    for (let i = 0; i < n; i++) if (comp[i] >= 0) size[comp[i]]++;
    const may = new Uint8Array(c).fill(near ? 0 : 1);
    if (near) for (let i = 0; i < n; i++) if (comp[i] >= 0 && !may[comp[i]] && near(w.nodes[i])) may[comp[i]] = 1;
    if (may.reduce((a, b) => a + b, 0) < 2 && near) return;
    let small = -1;
    for (let k = 0; k < c; k++) if (may[k] && (small < 0 || size[k] < size[small])) small = k;
    const pairs = [];
    for (let i = 0; i < n; i++) {
      if (comp[i] !== small) continue;
      const m = metric(shape, w.nodes[i]);
      for (let j = 0; j < n; j++) if (comp[j] >= 0 && comp[j] !== small && may[comp[j]]) pairs.push([Math.hypot(...m(w.nodes[j])), i, j]);
    }
    pairs.sort((p, q) => p[0] - q[0]);
    let done = false;
    for (const [, i, j] of pairs.slice(0, 200)) {
      const m = metric(shape, w.nodes[i]), P = [0, 0], Q = m(w.nodes[j]);
      if (w.edges.some((e) => !e.dead && e.a !== i && e.b !== i && e.a !== j && e.b !== j && crossAt(P, Q, ...m.seg(w.nodes[e.a], w.nodes[e.b])))) continue;
      w.edges.push({ a: i, b: j });
      done = true;
      break;
    }
    if (!done) return;
  }
}

/**
 * Joins groups of lines that touch nothing else (a rim cut off by an
 * erase, an island of lines) to the rest with the shortest line that
 * crosses nothing, and its copies. A region between two such groups is a
 * ring, which can't be a piece, so it showed as a blank; joined, it is
 * pieces again. Returns the same network when nothing needed joining.
 */
function mend(net, shape, sym = {}) {
  if (FREE) return net;
  // Just the rims: a lamp with nothing drawn on it yet, left as it is.
  if (net.edges.every((e) => net.nodes[e.a].rim >= 0 && net.nodes[e.a].rim === net.nodes[e.b].rim)) return net;
  let out = net;
  const G = transforms(sym);
  for (let guard = 0; guard < 300; guard++) {
    const n = out.nodes.length, comp = new Int32Array(n).fill(-1), A = adjacency(out);
    let c = 0;
    for (let i = 0; i < n; i++) {
      if (comp[i] >= 0 || !A[i].length) continue;
      const st = [i];
      comp[i] = c;
      while (st.length) { const x = st.pop(); for (const k of A[x]) { const y = other(out.edges[k], x); if (comp[y] < 0) { comp[y] = c; st.push(y); } } }
      c++;
    }
    if (c <= 1) return out;
    const size = new Int32Array(c);
    for (let i = 0; i < n; i++) if (comp[i] >= 0) size[comp[i]]++;
    let small = 0;
    for (let k = 1; k < c; k++) if (size[k] < size[small]) small = k;
    const pairs = [];
    for (let i = 0; i < n; i++) {
      if (comp[i] !== small) continue;
      const m = metric(shape, out.nodes[i]);
      for (let j = 0; j < n; j++) if (comp[j] >= 0 && comp[j] !== small) pairs.push([Math.hypot(...m(out.nodes[j])), i, j]);
    }
    pairs.sort((p, q) => p[0] - q[0]);
    let next = null;
    for (const [, i, j] of pairs.slice(0, 300)) {
      // The line and its copies, none crossing a line or each other.
      const lines = [], keys = new Set();
      for (const g of G) {
        const a = nodeAt(out, g.f(out.nodes[i]), 1e-6), b = nodeAt(out, g.f(out.nodes[j]), 1e-6);
        if (a < 0 || b < 0) continue;
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        if (!keys.has(key)) { keys.add(key); lines.push([a, b]); }
      }
      const all = [...out.edges.map((e) => [e.a, e.b]), ...lines];
      const ok = lines.every(([a, b], li) => {
        const m = metric(shape, out.nodes[a]), P = [0, 0], Q = m(out.nodes[b]);
        return all.every(([x, y], k) => k === out.edges.length + li || x === a || x === b || y === a || y === b || !crossAt(P, Q, ...m.seg(out.nodes[x], out.nodes[y])));
      });
      if (!ok) continue;
      next = { nodes: out.nodes, edges: [...out.edges, ...lines.map(([a, b]) => ({ a, b }))], holes: out.holes };
      break;
    }
    if (!next) return out;
    out = next;
  }
  return out;
}

// Edits ---------------------------------------------------------------------------

/**
 * Lines through points (shape coordinates) and their symmetric copies.
 * Ends within snap mm of a node or line join it. With closed, the last
 * point joins the first. Returns the new network.
 */
function addLines(net, shape, pts, opts = {}) {
  return addPaths(net, shape, [pts], opts);
}

// Nodes within d mm of a new line move onto it (where that's a valid move),
// so the line runs through them instead of shaving a sliver off a piece.
function attractTo(net, shape, paths, closed, d, sym = {}) {
  let out = net;
  const SEG = paths.flatMap((P) => { const n = P.length; return Array.from({ length: closed ? n : n - 1 }, (_, k) => [P[k], P[(k + 1) % n]]); });
  const ids = [], done = new Set();
  out.nodes.forEach((q, i) => { if (q.rim < 0 && !q.cv) ids.push(i); });
  for (const i of ids) {
    if (done.has(i)) continue;
    const q = out.nodes[i], m = metric(shape, q);
    let best = null;
    for (const [A, B] of SEG) {
      const [a, b] = m.seg(A, B), r = segDist([0, 0], a, b);
      if (r.d < d && r.d > 0.05 && r.s > 0.02 && r.s < 0.98 && (!best || r.d < best.d)) best = { d: r.d, A, B, s: r.s };
    }
    if (!best) continue;
    const { A, B, s } = best;
    const target = { th: wrap(A.th + wpi(B.th - A.th) * s), t: A.t + (B.t - A.t) * s };
    // With its copies, so they stay alike.
    const moves = orbit(out, i, sym).map(([j, g]) => [j, g.f(target)]);
    moves.forEach(([j]) => done.add(j));
    if (onMirror(q, sym)) continue;
    const r = moveFlat(out, shape, moves);
    if (r.f === 1) out = r.net;
  }
  return out;
}

/**
 * Several lines (each a list of points) at once, as addLines. Lines apart
 * from the rest are joined to it if everything was joined before, or with
 * `join` (true, or a test for nodes of the groups to join). With `over`
 * (while drawing) a line goes over those it crosses and past the nodes by
 * it, whole; it only joins what its own nodes are put on.
 */
function addPaths(net, shape, paths, { sym = {}, snap = 4, closed = false, maps = null, attract = 0, attractSym = null, minArea = 0, removeNew = false, keep = false, endSnap = snap, join = connected(net), over = FREE } = {}) {
  const F = maps || transforms(sym).map((g) => g.f);
  // Nodes near any of the new lines (every copy) move onto them first.
  let w = work(attract > 0 ? attractTo(net, shape, F.flatMap((f) => paths.map((pts) => pts.map(f))), closed, attract, attractSym || (maps ? {} : sym)) : net);
  // Every copy goes where the first went: left to find its own node or place
  // on a line, a tie could fall the other way in one, and its pieces came
  // out different from the rest.
  const chosen = new Map(), first1 = near(F[0]({ th: 1, t: 0.5 }), { th: 1, t: 0.5 }, 1e-9);
  for (const f of F) {
    for (const pts of paths) {
      const P = pts.map(f);
      // An open line's ends may snap further, onto the lines they start and
      // end on.
      const sn = (k) => (!closed && (k === 0 || k === P.length - 1) ? Math.max(snap, endSnap) : snap);
      w.l = --newLine;
      // (A curve's points are just that; the rest are nodes, also where they
      // land on a line or a crossing.)
      const put = (k) => {
        if (over && P[k].cv) return curvePoint(w, shape, P[k]);
        const c = f !== F[0] && chosen.get(pts[k]), n = w.nodes.length, q = c ? { ...P[k], ...f(c), rim: c.rim } : P[k];
        const i = nodeFor(w, shape, q, c ? 0.3 : sn(k)), cv = w.nodes[i].cv;
        if (over) pin(w, i); else meet(w, i);
        if (c && w.nodes[i].rim < 0 && c.rim < 0 && (i >= n || cv)) w.nodes[i] = { ...w.nodes[i], th: wrap(q.th), t: q.t };
        if (first1 && f === F[0]) chosen.set(pts[k], { th: w.nodes[i].th, t: w.nodes[i].t, rim: w.nodes[i].rim });
        return i;
      };
      const reach = (a, b) => { if (!over) return lineBetween(w, shape, a, b, snap); addEdge(w, a, b); return [a, b]; };
      let prev = put(0);
      const first = prev;
      // With keep, the lines the path runs along are marked: they are it,
      // even where snapping moved them off the exact path.
      const along = (path) => { if (keep) for (let k = 1; k < path.length; k++) markPath(w, path[k - 1], path[k]); return path; };
      for (let k = 1; k < P.length; k++) {
        const next = put(k);
        if (next !== prev) prev = along(reach(prev, next)).pop();
      }
      if (closed && prev !== first) along(reach(prev, first));
    }
  }
  w.l = undefined;
  if (!FREE) { prune(w); if (join) bridge(w, shape, join === true ? null : join); }
  const out = finish(w);
  if (keep) return out;
  return strip(minArea > 0 && !FREE ? tidy(out, shape, { minArea, removeNew }) : out);
}

// Lines just drawn are told apart by numbers below 0 (see collapse).
let newLine = 0;

// Drops the marks on lines just added.
export function strip(net) {
  return net.edges.some((e) => e.fresh || e.path) ? { ...net, edges: net.edges.map(({ a, b, c, l }) => ({ a, b, ...(c ? { c } : {}), ...(l !== undefined ? { l } : {}) })) } : net;
}

// The inside angles of a face, degrees.
function cornerAngles(net, shape, f) {
  const n = f.v.length;
  return f.v.map((v, k) => {
    const m = metric(shape, net.nodes[v]);
    const a = m(net.nodes[f.v[(k + 1) % n]]), b = m(net.nodes[f.v[(k + n - 1) % n]]);
    const ang = Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]) * (180 / Math.PI);
    return ang < 0 ? ang + 360 : ang;
  });
}

/**
 * Pieces left tiny (under minArea mm²) or with a needle of a corner (under
 * MIN_ANGLE) next to lines just added join a neighbour: one of their lines
 * goes, an old one (or with removeNew, a new one), the one towards the
 * biggest neighbour. A node left in a straight line goes too.
 */
// How wide a piece is on average, mm: twice its area over its outline,
// both measured flat, unwrapped round from its first corner.
function meanWidth(net, shape, f) {
  const r = net.nodes[f.v[0]], R = Math.max(MIN_RADIUS, shape.radius(r.th, r.t));
  let p = [0, 0], area = 0, len = 0;
  for (let k = 1; k <= f.v.length; k++) {
    const a = net.nodes[f.v[k - 1]], b = net.nodes[f.v[k % f.v.length]];
    const q = [p[0] + wpi(b.th - a.th) * R, p[1] + (b.t - a.t) * shape.L];
    len += Math.hypot(q[0] - p[0], q[1] - p[1]);
    area += p[0] * q[1] - q[0] * p[1];
    p = q;
  }
  return len > 0 ? Math.abs(area) / len : 0;
}
function tidy(net, shape, { minArea, removeNew = false }) {
  let out = net;
  const skip = new Set();
  for (let guard = 0; guard < 200; guard++) {
    const F = faces(out, shape), owner = new Int32Array(out.edges.length * 2).fill(-1);
    F.forEach((f, fi) => f.he.forEach((h) => { owner[h] = fi; }));
    let job = null;
    for (let fi = 0; fi < F.length && !job; fi++) {
      const f = F[fi], key = f.v.slice().sort((a, b) => a - b).join(',');
      if (skip.has(key)) continue;
      const touchesNew = f.he.some((h) => out.edges[h >> 1].fresh);
      if (!touchesNew) continue;
      const ang = cornerAngles(out, shape, f), sharp = ang.findIndex((a) => a < MIN_ANGLE);
      if (f.area >= minArea && sharp < 0) continue;
      // A piece that is all outline, as drawn (a closed pen outline or a
      // stamp, filling a narrow gap, say), stays even with a sharp corner:
      // taken for a sliver, it was merged into its neighbour and the
      // shape drawn was lost.
      // Not a sliver, though: on average a few millimetres across or more.
      if (f.area >= minArea && f.he.every((h) => out.edges[h >> 1].path) && meanWidth(out, shape, f) > 3) continue;
      const removable = (h) => {
        const e = out.edges[h >> 1];
        if (!!e.fresh !== removeNew) return false;
        if (out.nodes[e.a].rim >= 0 && out.nodes[e.a].rim === out.nodes[e.b].rim) return false;
        const o = owner[h ^ 1];
        return o >= 0 && o !== fi;
      };
      // A needle: one of the two lines that make it. Else (too small) the
      // line towards the biggest neighbour.
      const n = f.he.length;
      const cands = sharp >= 0 ? [f.he[(sharp + n - 1) % n], f.he[sharp]] : f.he;
      let best = -1, area = -1;
      for (const h of cands) {
        if (!removable(h)) continue;
        const o = owner[h ^ 1];
        if (F[o].area > area) { area = F[o].area; best = h >> 1; }
      }
      if (best < 0) { skip.add(key); continue; }
      job = best;
    }
    if (job === null) break;
    const w = work(out), e = w.edges[job];
    e.dead = true;
    prune(w);
    // An end left between two lines in a straight line is smoothed out.
    for (const i of [e.a, e.b]) {
      if (w.dead.has(i) || w.nodes[i].rim >= 0) continue;
      const inc = w.edges.filter((x) => !x.dead && (x.a === i || x.b === i));
      if (inc.length !== 2) continue;
      const a = other(inc[0], i), b = other(inc[1], i), m = metric(shape, w.nodes[i]);
      const p = m(w.nodes[a]), q = m(w.nodes[b]);
      const cos = (p[0] * q[0] + p[1] * q[1]) / (Math.hypot(...p) * Math.hypot(...q) || 1);
      if (cos > -Math.cos((10 * Math.PI) / 180) || hasEdge(w, a, b)) continue;
      inc.forEach((x) => { x.dead = true; });
      w.edges.push({ a, b, ...(inc[0].fresh && inc[1].fresh ? { fresh: true } : {}) });
      w.dead.add(i);
    }
    out = finish(w);
  }
  return out;
}

/** Takes lines away (indices), with their copies; rims stay. */
export function removeLines(net, shape, list, sym = {}) {
  const w = work(net);
  const gone = new Set();
  for (const k of list) {
    const e = net.edges[k];
    if (!e) continue;
    for (const g of transforms(sym)) {
      const a = nodeAt(net, g.f(net.nodes[e.a])), b = nodeAt(net, g.f(net.nodes[e.b]));
      const j = net.edges.findIndex((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
      if (j >= 0) gone.add(j);
    }
  }
  // Outside Draw what's left loose goes, back to where it meets or crosses
  // another line.
  if (!FREE && flat(net, shape).cross?.size) {
    return viaFlat(net, shape, (f) => {
      const v = work(f);
      v.edges.forEach((e, k) => { if (gone.has(f.src[k]) && !isRimEdge(v, e)) e.dead = true; });
      prune(v);
      return finish(v);
    });
  }
  for (const k of gone) if (!isRimEdge(w, w.edges[k])) w.edges[k].dead = true;
  prune(w);
  return finish(w);
}

/**
 * As removeLines, and nodes that were only there for a line now gone go too:
 * where it met another line that runs straight on, that's one line again. A
 * node that shapes its line (a corner, or a bend one curve can't follow)
 * stays.
 */
export function deleteLines(net, shape, list, sym = {}) {
  const out = removeLines(net, shape, list, sym);
  if (out === net) return net;
  const was = adjacency(net), w = work(out);
  out.nodes.forEach((n, i) => {
    if (n.rim >= 0) return;
    const inc = [], j = nodeAt(net, n, 1e-9);
    w.edges.forEach((e, k) => { if (!e.dead && (e.a === i || e.b === i)) inc.push(k); });
    if (inc.length === 2 && j >= 0 && was[j].length > 2) runOn(w, shape, i, [inc], 20, 0.5);
  });
  return tidyRims(finish(w));
}

/**
 * Nodes on a rim that no line comes to go, if they're left over from a
 * deleted line and not one of the even steps a rim is made in: they put a
 * corner in the pieces there that their copies may not have.
 */
export function tidyRims(net) {
  const STEP = TAU / 24, w = work(net);
  let any = false;
  const at = w.nodes.map(() => []);
  w.edges.forEach((e, k) => { at[e.a].push(k); at[e.b].push(k); });
  net.nodes.forEach((n, i) => {
    const inc = at[i].filter((k) => !w.edges[k].dead);
    if (n.rim < 0 || inc.length !== 2 || !inc.every((k) => isRimEdge(w, w.edges[k])) || Math.abs(n.th - Math.round(n.th / STEP) * STEP) < 1e-5) return;
    const [a, b] = inc.map((k) => other(w.edges[k], i));
    if (a === b || hasEdge(w, a, b) || Math.abs(wpi(w.nodes[a].th - w.nodes[b].th)) > STEP + 1e-5) return;
    inc.forEach((k) => { w.edges[k].dead = true; });
    w.dead.add(i);
    w.edges.push({ a, b });
    at[a].push(w.edges.length - 1); at[b].push(w.edges.length - 1);
    any = true;
  });
  return any ? finish(w) : net;
}

/**
 * Puts right a copy that has strayed: where most copies of a node are
 * exactly alike and another is within `reach` mm of its place, it goes there,
 * and the curves at it bend as theirs do. The same net if none has.
 */
export function alignCopies(net, shape, sym = {}, reach = 2) {
  const G = transforms(sym);
  if (G.length < 3) return net;
  const A = adjacency(net), nodes = net.nodes.slice(), moved = new Set();
  const index = (q, tol) => { const m = metric(shape, q); let best = -1, bd = tol; net.nodes.forEach((n, i) => { if (Math.abs(n.t - q.t) * shape.L > bd) return; const d = Math.hypot(...m(n)); if (d <= bd) { bd = d; best = i; } }); return best; };
  net.nodes.forEach((n, i) => {
    if (n.rim >= 0 && !A[i].some((k) => !(net.nodes[net.edges[k].a].rim >= 0 && net.nodes[net.edges[k].a].rim === net.nodes[net.edges[k].b].rim))) return;
    const strays = [];
    let alike = 0;
    for (const g of G) {
      const q = g.f(n), j = index(q, reach);
      if (j < 0) return;
      if (Math.hypot(...metric(shape, q)(net.nodes[j])) < 0.02) alike++;
      else if (net.nodes[j].rim === n.rim && A[j].length === A[i].length) strays.push([j, q]);
    }
    if (alike <= G.length / 2) return;
    for (const [j, q] of strays) if (!moved.has(j)) { moved.add(j); nodes[j] = { ...net.nodes[j], th: wrap(q.th), t: n.rim >= 0 ? n.rim : q.t }; }
  });
  if (!moved.size) return net;
  let out = { ...net, nodes };
  const edges = net.edges.slice(), flip = (g, h) => (g.mirror ? [-h[0], h[1]] : h);
  net.edges.forEach((e, k) => {
    if (!moved.has(e.a) && !moved.has(e.b)) return;
    for (const g of G) {
      const a = nodeAt(out, g.f(nodes[e.a]), 1e-4), b = nodeAt(out, g.f(nodes[e.b]), 1e-4), j = edgeBetween(net, a, b);
      if (j < 0 || moved.has(a) || moved.has(b)) continue;
      const f = net.edges[j], { c, ...rest } = e, o = f.c && (f.a === a ? f.c : [f.c[1], f.c[0]]);
      edges[k] = o ? { ...rest, c: [flip(g, o[0]), flip(g, o[1])] } : rest;
      return;
    }
  });
  out = { ...out, edges };
  return out;
}
/**
 * A node between two lines whose copy is missing, though the copy's line runs
 * right through the place: added there, so the copies' curves are made of the
 * same parts and their pieces come out alike.
 */
export function matchNodes(net, shape, sym = {}, reach = 0.5) {
  const G = transforms(sym).filter((g) => !near(g.f({ th: 1, t: 0.5 }), { th: 1, t: 0.5 }, 1e-9)), A = adjacency(net);
  const want = [];
  if (G.length) net.nodes.forEach((n, i) => {
    if (n.rim >= 0 || A[i].length !== 2) return;
    for (const g of G) {
      const q = g.f(n), m = metric(shape, q);
      if (!net.nodes.some((o) => Math.hypot(...m(o)) < 2)) want.push([q, i, g]);
    }
  });
  const src = net;
  for (const [q, i, g] of want) {
    const m = metric(shape, q);
    if (net.nodes.some((o) => Math.hypot(...m(o)) < 1)) continue;
    let best = null, bd = reach;
    net.edges.forEach((e, k) => {
      if (net.nodes[e.a].rim >= 0 && net.nodes[e.a].rim === net.nodes[e.b].rim) return;
      const C = curvePoints(net, shape, k, 48), P = C.map(m);
      for (let j = 0; j + 1 < P.length; j++) {
        // (Not round the back, where the angle starts over.)
        if (Math.abs(wpi(C[j].th - q.th)) > 1.5) continue;
        const s = segDist([0, 0], P[j], P[j + 1]);
        if (s.d < bd) { bd = s.d; best = [k, (j + s.s) / (P.length - 1)]; }
      }
    });
    if (!best || best[1] < 0.02 || best[1] > 0.98 || !net.edges[best[0]].c) continue;
    // Right where the copy is, as far out, its curves bent as the copy's are.
    const cut = splitLines(net, shape, [best[0]], {}, best[1]), nodes = cut.nodes.slice(), edges = cut.edges.slice(), v = nodes.length - 1;
    nodes[v] = { ...src.nodes[i], th: wrap(q.th), t: q.t };
    for (const k of A[i]) {
      const e = src.edges[k], o = nodeAt({ nodes }, g.f(src.nodes[other(e, i)]), 1e-4), j = edges.findIndex((x) => (x.a === v && x.b === o) || (x.b === v && x.a === o));
      if (!e.c || j < 0) continue;
      const turn = (h) => (g.mirror ? [-h[0], h[1]] : h.slice()), c = (e.a === i ? e.c : [e.c[1], e.c[0]]).map(turn);
      edges[j] = { ...edges[j], c: edges[j].a === v ? c : [c[1], c[0]] };
    }
    net = { ...cut, nodes, edges };
  }
  return net;
}
// Which way line k leaves node i, in millimetres.
function leaving(net, shape, i, k) {
  const e = net.edges[k], C = controls(net, e), n = net.nodes[i], R = Math.max(MIN_RADIUS, shape.radius(n.th, n.t));
  const from = e.a === i ? [0, 1, 2, 3] : [3, 2, 1, 0];
  for (const j of from.slice(1)) {
    const v = [(C[j][0] - C[from[0]][0]) * R, (C[j][1] - C[from[0]][1]) * shape.L];
    if (Math.hypot(...v) > 1e-3) return v;
  }
  return [0, 0];
}
// How far from straight on two ways out of a point are, degrees.
const bendOf = (p, q) => 180 - Math.acos(Math.max(-1, Math.min(1, (p[0] * q[0] + p[1] * q[1]) / (Math.hypot(...p) * Math.hypot(...q) || 1)))) * (180 / Math.PI);
// Pairs up the lines at a point that run straight on through it, the
// straightest first; with `same`, two that belong together before any.
function straightPairs(ks, dir, same = () => false) {
  const all = [], used = new Set(), out = [];
  ks.forEach((p, a) => ks.slice(a + 1).forEach((q) => all.push({ p, q, same: same(p, q), bend: bendOf(dir(p), dir(q)) })));
  all.sort((a, b) => b.same - a.same || a.bend - b.bend);
  for (const c of all) if (!used.has(c.p) && !used.has(c.q)) { used.add(c.p).add(c.q); out.push(c); }
  return out;
}
// Node i goes, and each pair of lines at it becomes one line through where
// it was, if they bend no more than maxBend there and the one line stays
// within `off` mm of it. False (nothing done) if any can't.
function runOn(w, shape, i, pairs, maxBend, off) {
  const next = [];
  for (const [k1, k2] of pairs) {
    const a = other(w.edges[k1], i), b = other(w.edges[k2], i);
    if (a === b || hasEdge(w, a, b) || next.some((e) => (e.a === a && e.b === b) || (e.a === b && e.b === a))) return false;
    if (bendOf(leaving(w, shape, i, k1), leaving(w, shape, i, k2)) > maxBend) return false;
    const j = joinedFit(w, shape, i, k1, k2);
    if (j ? j.err > off : segDist([0, 0], metric(shape, w.nodes[i])(w.nodes[a]), metric(shape, w.nodes[i])(w.nodes[b])).d > off) return false;
    next.push(j ? { a, b, c: j.c } : { a, b });
  }
  for (const [k1, k2] of pairs) w.edges[k1].dead = w.edges[k2].dead = true;
  w.edges.push(...next);
  w.dead.add(i);
  return true;
}
/** Where lines cross with no node there: [{ th, t }]. */
export function crossings(net, shape) {
  const f = flat(net, shape);
  return f === net ? [] : f.nodes.filter((n) => n.x).map((n) => ({ th: n.th, t: n.t }));
}
/** Puts a node where lines cross at q (from crossings), with copies: they meet there. */
export function joinCrossing(net, shape, q, sym = {}) {
  return viaFlat(net, shape, (f) => {
    const w = work(f), m = (p) => { const at = metric(shape, p); let best = -1, bd = 0.5; w.nodes.forEach((n, i) => { const d = n.x ? Math.hypot(...at(n)) : 1; if (d < bd) { bd = d; best = i; } }); return best; };
    let any = false;
    for (const g of transforms(sym)) { const i = m(g.f(q)); if (i >= 0) { pin(w, i); any = true; } }
    return any ? finish(w) : f;
  });
}
/**
 * Joins loose ends (indices: one and its copies) to what's where they are:
 * a node, a crossing or a line within a millimetre, or each other. Returns
 * { net, at }, `at` where the first one is now; the same net when there's
 * nothing there.
 */
export function attach(net, shape, list) {
  // First a node there, if there's none: on the line, or where some cross.
  const spots = new Map();
  const base = viaFlat(net, shape, (f) => {
    const w = work(f);
    let any = false;
    for (const j of list) {
      const inc = w.edges.filter((e) => !e.dead && (e.a === j || e.b === j));
      if (w.nodes[j].rim >= 0) continue;
      // (Right on a line, it's worked out as joined to it already.)
      if (inc.length !== 1) { any ||= inc.length > 2; continue; }
      const [e] = inc, n = w.nodes[j];
      e.dead = true;
      list.forEach((o) => w.dead.add(o));
      const count = w.nodes.length, lines = w.edges.length, i = nodeFor(w, shape, { th: n.th, t: n.t }, 1);
      e.dead = false;
      list.forEach((o) => w.dead.delete(o));
      // Nothing here, or its own line.
      if (i === other(e, j) || w.nodes[i].cv && w.edges.some((o) => !o.dead && o.l === e.l && (o.a === i || o.b === i)) || (i === count && w.edges.length === lines && w.nodes[i].rim < 0)) { if (i === count) w.dead.add(i); continue; }
      if (w.nodes[i].cv || i >= f.nodes.length) any = true;
      // (Exactly where it was dropped, so copies come out alike.)
      const cut = w.nodes[i].cv || i >= count;
      pin(w, i);
      if (cut && w.nodes[i].rim < 0) w.nodes[i] = { ...w.nodes[i], th: n.th, t: n.t };
      spots.set(j, w.nodes[i]);
    }
    return any ? finish(w) : f;
  });
  // Then the ends go to those nodes, their lines as they are. (Nodes keep
  // their order, so the ends are still where they were in the list.)
  const w = work(base), to = new Map();
  list.forEach((j, k) => {
    const q = spots.get(j), first = list.slice(0, k).find((o) => !to.has(o) && near(w.nodes[o], w.nodes[j], 1e-9));
    const i = q ? w.nodes.findIndex((n, o) => !list.includes(o) && near(n, q, 1e-9)) : first ?? -1;
    if (i >= 0) to.set(j, i);
  });
  const at = to.has(list[0]) ? w.nodes[to.get(list[0])] : w.nodes[list[0]];
  if (!to.size && base === net) return { net, at: { th: at.th, t: at.t } };
  for (const e of w.edges) { e.a = to.get(e.a) ?? e.a; e.b = to.get(e.b) ?? e.b; if (e.a === e.b) e.dead = true; }
  for (const j of to.keys()) w.dead.add(j);
  return { net: finish(w), at: { th: at.th, t: at.t } };
}

// The curve through lines k1 and k2, which meet at node i, from k1's far
// end to k2's: its handles, or null if both are straight.
const joined = (net, shape, i, k1, k2) => joinedFit(net, shape, i, k1, k2)?.c || null;
function joinedFit(net, shape, i, k1, k2) {
  const e1 = net.edges[k1], e2 = net.edges[k2];
  if (!e1.c && !e2.c) return null;
  const P1 = curvePoints(net, shape, k1, e1.c ? 0 : 8), P2 = curvePoints(net, shape, k2, e2.c ? 0 : 8);
  const pts = [...(e1.b === i ? P1 : P1.reverse()), ...(e2.a === i ? P2 : P2.reverse()).slice(1)];
  const p = pts[0], R = Math.max(MIN_RADIUS, shape.radius(p.th, p.t)), L = shape.L, P = [[0, 0]];
  for (let k = 1; k < pts.length; k++) P.push([P[k - 1][0] + wpi(pts[k].th - pts[k - 1].th) * R, P[k - 1][1] + (pts[k].t - pts[k - 1].t) * L]);
  const { C, err } = fitPts(P);
  return { err, c: [[(C[1][0] - C[0][0]) / R, (C[1][1] - C[0][1]) / L], [(C[2][0] - C[3][0]) / R, (C[2][1] - C[3][1]) / L]] };
}

/**
 * Takes nodes away (indices), with their copies. A node between just two
 * lines is smoothed out (its two lines become one, if that crosses nothing);
 * any other node goes with its lines, joining the pieces round it.
 */
export function removeNodes(net, shape, list, sym = {}) {
  const w = work(net);
  const all = new Set();
  for (const i of list) for (const [j] of orbit(net, i, sym)) all.add(j);
  const A = adjacency(net);
  for (const i of all) {
    const n = net.nodes[i], inc = A[i].filter((k) => !w.edges[k].dead);
    if (n.rim >= 0) {
      // A node on the rim: its other lines go; the rim closes over it.
      const rimE = inc.filter((k) => isRimEdge(w, w.edges[k]));
      for (const k of inc) w.edges[k].dead = true;
      if (rimE.length === 2) addEdge(w, other(w.edges[rimE[0]], i), other(w.edges[rimE[1]], i));
      w.dead.add(i);
      continue;
    }
    if (inc.length === 2) {
      const a = other(w.edges[inc[0]], i), b = other(w.edges[inc[1]], i), m = metric(shape, w.nodes[a]);
      // Next to a curve, one curve through both, keeping their shape (it
      // crossing anything is for the caller to check).
      const c = joined(w, shape, i, inc[0], inc[1]);
      const P = [0, 0], Q = m(w.nodes[b]);
      // (Lines that crossed one of the two already may cross it still.)
      const over = (e, j) => { const [p, q] = m.seg(w.nodes[w.edges[j].a], w.nodes[w.edges[j].b]); return crossAt(p, q, ...m.seg(w.nodes[e.a], w.nodes[e.b])); };
      const crosses = !c && !FREE && w.edges.some((e, k) => !e.dead && !inc.includes(k) && e.a !== a && e.b !== a && e.a !== b && e.b !== b && crossAt(P, Q, ...m.seg(w.nodes[e.a], w.nodes[e.b])) && !inc.some((j) => over(e, j)));
      if (!crosses && !hasEdge(w, a, b)) {
        for (const k of inc) w.edges[k].dead = true;
        w.edges.push(c ? { a, b, c } : { a, b });
        w.dead.add(i);
        continue;
      }
    }
    for (const k of inc) w.edges[k].dead = true;
    w.dead.add(i);
  }
  prune(w);
  return finish(w);
}

// Whether an edit that moves lines made any cross that didn't (while
// drawing they may).
const crossesMore = (out, net, shape) => !FREE && (flat(out, shape).cross?.size || 0) > (flat(net, shape).cross?.size || 0);

/**
 * Merges nodes (indices) into one, with their copies: their lines meet at
 * it, a line between two of them goes, and a piece left with no room goes
 * with it. It sits where `to` is (an index among them), or on their rim if
 * one is on a rim, or in their middle. Refused (the same lines back) when
 * lines would cross, or nodes on two different rims would meet.
 */
export function mergeNodes(net, shape, ids, sym = {}, to = -1) {
  ids = [...new Set(ids)].filter((i) => net.nodes[i]);
  if (ids.length < 2) return net;
  const rims = new Set(ids.map((i) => net.nodes[i].rim).filter((r) => r >= 0));
  if (rims.size > 1) return net;
  let target;
  // A rim node stays on its rim.
  if (to >= 0 && rims.size && net.nodes[to].rim < 0) return net;
  if (to >= 0) target = { ...net.nodes[to] };
  else {
    const ref = net.nodes[ids[0]], m = metric(shape, ref), R = Math.max(MIN_RADIUS, shape.radius(ref.th, ref.t));
    const pick = rims.size ? ids.filter((i) => net.nodes[i].rim >= 0) : ids;
    const P = pick.map((i) => m(net.nodes[i])), x = P.reduce((a, p) => a + p[0], 0) / P.length, y = P.reduce((a, p) => a + p[1], 0) / P.length;
    const rim = rims.size ? [...rims][0] : -1;
    target = { th: wrap(ref.th + x / R), t: rim >= 0 ? rim : ref.t + y / shape.L, rim };
  }
  // Each copy merges its own copies of the nodes, at its copy of the spot.
  const parent = net.nodes.map((_, i) => i);
  const root = (i) => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  const spot = new Map();
  for (const g of transforms(sym)) {
    const js = ids.map((i) => nodeAt(net, g.f(net.nodes[i]), 1e-6));
    if (js.some((j) => j < 0)) continue;
    for (const j of js) parent[root(j)] = root(js[0]);
    spot.set(js[0], g.f(target));
  }
  // Nodes a copy maps onto each other (across a mirror line) meet in the
  // middle of their spots, so the copies stay alike.
  const spots = new Map();
  for (const [j, q] of spot) {
    const r = root(j);
    if (!spots.has(r)) spots.set(r, []);
    spots.get(r).push(q);
  }
  spot.clear();
  for (const [r, qs] of spots) {
    const th = qs.reduce((a, q) => a + wpi(q.th - qs[0].th), 0) / qs.length;
    spot.set(r, { th: wrap(qs[0].th + th), t: qs.reduce((a, q) => a + q.t, 0) / qs.length });
  }
  const w = work(net);
  const moved = [];
  w.nodes.forEach((_, i) => {
    const r = root(i);
    if (r !== i) w.dead.add(i);
  });
  for (const [r0] of spot) {
    const r = root(r0), q = spot.get(r0);
    const n = w.nodes[r];
    const rim = target.rim >= 0 ? target.rim : -1;
    w.nodes[r] = { th: wrap(q.th), t: rim >= 0 ? rim : q.t, rim, ...(n.d ? { d: n.d } : {}) };
    moved.push(w.nodes[r]);
  }
  for (const e of w.edges) { e.a = root(e.a); e.b = root(e.b); if (e.a === e.b) e.dead = true; }
  prune(w);
  const out = finish(w);
  if (FREE) return out;
  if (crossesMore(out, net, shape)) return net;
  // Pieces that could not be traced (lines folded over) mean it didn't work.
  const area = (n) => faces(n, shape).reduce((a, f) => a + f.area, 0);
  if (Math.abs(area(out) - area(net)) > 1e-3 * area(net) + 1) return net;
  return out;
}

/**
 * Takes nodes away (indices, with copies) and keeps the pieces round them:
 * a node between two lines is smoothed out (its lines become one), any
 * one where lines run straight through leaves them crossing, any other
 * joins its nearest neighbour (on a rim, its neighbour along the
 * rim), as deleting a node does in a vector drawing app.
 */
export function dissolveNodes(net, shape, ids, sym = {}) {
  let out = net;
  const spots = ids.map((i) => ({ th: net.nodes[i].th, t: net.nodes[i].t }));
  for (const q of spots) {
    const i = nodeAt(out, q, 1e-7);
    if (i < 0) continue;
    const n = out.nodes[i], A = adjacency(out)[i], nb = A.map((k) => other(out.edges[k], i));
    // Lines running straight through it cross there instead, each one line.
    if (n.rim < 0 && nb.length > 2 && nb.length % 2 === 0) {
      const w = work(out);
      const ok = orbit(out, i, sym).every(([j]) => {
        const ks = [];
        w.edges.forEach((e, k) => { if (!e.dead && (e.a === j || e.b === j)) ks.push(k); });
        return runOn(w, shape, j, straightPairs(ks, (k) => leaving(w, shape, j, k)).map((c) => [c.p, c.q]), 20, 1);
      });
      if (ok) { out = finish(w); continue; }
    }
    const rimNb = nb.filter((j) => n.rim >= 0 && out.nodes[j].rim === n.rim);
    if (nb.length === 2 && (n.rim < 0 || rimNb.length === 2)) {
      // Between two lines: they become one, if that crosses nothing.
      const next = removeNodes(out, shape, [i], sym);
      if (next.edges.length === out.edges.length - orbit(out, i, sym).length && !crossesMore(next, out, shape)) { out = next; continue; }
    }
    // Else into the nearest neighbour: the node at the other end of one of
    // its lines (of a curve, its other end). Its curves keep their shape,
    // their end moved to it with its handle.
    const m = metric(shape, n);
    const cands = (n.rim >= 0 ? rimNb : nb).map((j) => [j, Math.hypot(...m(out.nodes[j]))]).sort((a, b) => a[1] - b[1]);
    for (const [j] of cands) {
      const next = mergeNodes(out, shape, [j, i], sym, j);
      if (next !== out) { out = next; break; }
    }
  }
  return out;
}

/**
 * Joins pieces (face indices) into one, with their copies: the lines
 * between any two of them go, and a node left between two lines that
 * run nearly straight on goes too. Pieces that don't touch stay as they
 * are.
 */
function mergeFaces(net, shape, list, sym = {}) {
  const F = faces(net, shape), chosen = new Set(list.filter((fi) => F[fi]));
  // Which piece is on each side of every line.
  const side = new Map();
  F.forEach((f, fi) => f.he.forEach((h) => side.set(h, fi)));
  const gone = [];
  net.edges.forEach((e, k) => {
    const a = side.get(k * 2), b = side.get(k * 2 + 1);
    if (a !== undefined && b !== undefined && a !== b && chosen.has(a) && chosen.has(b)) gone.push(k);
  });
  if (!gone.length) return net;
  const deg = (n) => adjacency(n).map((x) => x.length);
  const was = deg(net);
  let out = removeLines(net, shape, gone, sym);
  // Nodes the merge left between two lines that run nearly straight on
  // join those lines into one.
  const A = adjacency(out), straight = [];
  out.nodes.forEach((n, i) => {
    if (n.rim >= 0 || A[i].length !== 2) return;
    const j = nodeAt(net, n, 1e-9);
    if (j < 0 || was[j] <= 2) return;
    const m = metric(shape, n), p = m(out.nodes[other(out.edges[A[i][0]], i)]), q = m(out.nodes[other(out.edges[A[i][1]], i)]);
    const cos = (p[0] * q[0] + p[1] * q[1]) / (Math.hypot(...p) * Math.hypot(...q) || 1);
    if (cos < -Math.cos((15 * Math.PI) / 180)) straight.push(i);
  });
  if (straight.length) out = removeNodes(out, shape, straight, {});
  return out;
}

export function onMirrorLine(net, k, sym, shape) {
  const e = net.edges[k], a = net.nodes[e.a], b = net.nodes[e.b];
  return nearMirror(a, sym, shape) && nearMirror(b, sym, shape) && mirrorIndex(a, sym) === mirrorIndex(b, sym);
}

// Mirror lines --------------------------------------------------------------------

const mirrorStep = (sym) => Math.PI / Math.max(1, sym.n | 0);
// Which mirror line a point on one is on (0 .. 2n-1).
// On a mirror line, to a tenth of a millimetre.
const nearMirror = (q, sym, shape) => sym.mirror && Math.abs(wpi(q.th - Math.round(q.th / mirrorStep(sym)) * mirrorStep(sym))) * Math.max(MIN_RADIUS, shape.radius(q.th, q.t)) < 0.1;
const mirrorIndex = (q, sym) => { const n2 = 2 * Math.max(1, sym.n | 0); return ((Math.round(q.th / mirrorStep(sym)) % n2) + n2) % n2; };

/**
 * A line drawn along a mirror line, from a point on it to another on the
 * same one, but a little off it in between: its mirror copy runs just the
 * other side, and the two make a sliver too thin to cut, a dark wedge along
 * the joint. Such a stretch, within 3 mm of the mirror line (or 6% of its
 * length, on a long one), is put on it. A wider one (a leaf drawn across
 * the mirror line, say) stays as drawn.
 */
export function alongMirrors(pts, shape, sym) {
  if (!sym.mirror || pts.length < 3) return pts;
  const step = mirrorStep(sym), out = pts.slice();
  const on = pts.map((q) => nearMirror(q, sym, shape));
  let i = on.indexOf(true);
  while (i >= 0) {
    const j = on.indexOf(true, i + 1);
    if (j < 0) break;
    if (j > i + 1 && mirrorIndex(pts[i], sym) === mirrorIndex(pts[j], sym)) {
      const th = wrap(mirrorIndex(pts[i], sym) * step);
      let len = 0, dev = 0;
      for (let k = i + 1; k <= j; k++) { const [, q] = metric(shape, pts[k - 1]).seg(pts[k - 1], pts[k]); len += Math.hypot(q[0], q[1]); }
      for (let k = i + 1; k < j; k++) dev = Math.max(dev, Math.abs(wpi(pts[k].th - th)) * Math.max(MIN_RADIUS, shape.radius(pts[k].th, pts[k].t)));
      if (dev <= Math.max(3, 0.06 * len)) for (let k = i + 1; k < j; k++) out[k] = { ...pts[k], th };
    }
    i = j;
  }
  return out;
}

/**
 * Slivers along mirror lines (as alongMirrors prevents, left by an older
 * version or a line drawn before): a thin piece between two points on the
 * same mirror line, its two sides plain runs of lines. One side goes and
 * the other is put on the mirror line, so the joint is one line.
 */
function mendMirrorSlivers(net, shape, sym) {
  if (!sym.mirror) return net;
  const step = mirrorStep(sym);
  const off = (q) => Math.abs(wpi(q.th - Math.round(q.th / step) * step)) * Math.max(MIN_RADIUS, shape.radius(q.th, q.t));
  let out = net;
  for (let guard = 0; guard < 50; guard++) {
    const A = adjacency(out), F = faces(out, shape);
    // Its corners: where its two sides meet (nodes with other lines, or on
    // a rim); every other node is just on a side.
    const corners = (f) => f.v.map((v, k) => (A[v].length !== 2 || out.nodes[v].rim >= 0 ? k : -1)).filter((k) => k >= 0);
    const job = F.find((f) => {
      if (meanWidth(out, shape, f) > 3) return false;
      const c = corners(f);
      if (c.length !== 2 || c[1] - c[0] < 2 || c[0] + f.v.length - c[1] < 2) return false;
      const a = out.nodes[f.v[c[0]]], b = out.nodes[f.v[c[1]]];
      return off(a) < 3 && off(b) < 3 && mirrorIndex(a, sym) === mirrorIndex(b, sym) && f.v.every((v) => off(out.nodes[v]) < 3);
    });
    if (!job) break;
    const v = job.v, c = corners(job);
    const sideA = v.slice(c[0] + 1, c[1]), sideB = [...v.slice(c[1] + 1), ...v.slice(0, c[0])];
    // Keep the side with more points (the smoother one), on the mirror line.
    const [keep, drop] = sideA.length >= sideB.length ? [sideA, sideB] : [sideB, sideA];
    const th = wrap(mirrorIndex(out.nodes[v[c[0]]], sym) * step);
    const w = work(out);
    for (const x of drop) w.dead.add(x);
    for (const x of [...keep, v[c[0]], v[c[1]]]) w.nodes[x] = { ...w.nodes[x], th };
    const next = finish(w);
    if (next.edges.length === out.edges.length) break;
    out = next;
  }
  return out;
}

// Curves ------------------------------------------------------------------------
//
// A curve is one line: an edge with handles, c = [[dth, dt], [dth, dt]],
// its control points measured from its a end and from its b end, in shape
// coordinates. It is a cubic Bézier in (th, t), th unwrapped from a: the
// same curve as in millimetres round any point of the shade, since a
// Bézier keeps its shape under a stretch. A node's handles move with it, so
// moving the end of a curve brings the curve along, as in a vector drawing
// app. Its points aren't kept: they're worked out from it when needed
// (flat), as short straight lines through points marked cv that aren't
// nodes, which the pieces, solving, cutting and every check use as they
// use any line. Edits that change lines (drawing, cutting, merging,
// filling) work on those, and their result is turned back into curves
// (collapse): a run of points left between two nodes becomes one curve
// again, as it was if nothing touched it, else fitted to the points.

export const CURVE_STEP = 3; // mm between the points worked out along a curve
const CURVE_MAX = 48;
const FIT_TOL = 0.15; // mm, how far a fitted curve may stray from its points

const bern = (u) => { const r = 1 - u; return [r * r * r, 3 * r * r * u, 3 * r * u * u, u * u * u]; };
/** A point of the cubic with control points C (2D) at u. */
export function bezAt(C, u) {
  const b = bern(u);
  return [b[0] * C[0][0] + b[1] * C[1][0] + b[2] * C[2][0] + b[3] * C[3][0], b[0] * C[0][1] + b[1] * C[1][1] + b[2] * C[2][1] + b[3] * C[3][1]];
}
const bezD = (C, u) => {
  const r = 1 - u;
  return [0, 1].map((j) => 3 * r * r * (C[1][j] - C[0][j]) + 6 * r * u * (C[2][j] - C[1][j]) + 3 * u * u * (C[3][j] - C[2][j]));
};

/**
 * The control points of edge e as [th, t] pairs, th unwrapped from its a
 * end; a straight line's at its thirds.
 */
export function controls(net, e) {
  const A = net.nodes[e.a], B = net.nodes[e.b], bth = A.th + wpi(B.th - A.th);
  const c = e.c || [[(bth - A.th) / 3, (B.t - A.t) / 3], [(A.th - bth) / 3, (A.t - B.t) / 3]];
  return [[A.th, A.t], [A.th + c[0][0], A.t + c[0][1]], [bth + c[1][0], B.t + c[1][1]], [bth, B.t]];
}
// How many straight steps a curve from A with control points C is worked
// out in: about CURVE_STEP mm each.
function stepsOf(shape, A, C) {
  const R = Math.max(MIN_RADIUS, shape.radius(A.th, A.t)), L = shape.L;
  let len = 0, p = C[0];
  for (let k = 1; k <= 16; k++) { const q = bezAt(C, k / 16); len += Math.hypot((q[0] - p[0]) * R, (q[1] - p[1]) * L); p = q; }
  return Math.max(2, Math.min(CURVE_MAX, Math.round(len / CURVE_STEP)));
}

/** Whether any line is a curve. */
export const hasCurves = (net) => net.edges.some((e) => e.c);

/**
 * Edge k's control points in millimetres from its a end (x across, y down
 * the profile), with `to`, which turns a point of that frame back into a
 * place on the shade, and `handles`, which turns control points back into
 * an edge's c.
 */
export function curveFrame(net, shape, k) {
  const e = net.edges[k], A = net.nodes[e.a], R = Math.max(MIN_RADIUS, shape.radius(A.th, A.t)), L = shape.L;
  const C = controls(net, e).map(([th, t]) => [(th - A.th) * R, (t - A.t) * L]);
  return {
    C, R, L,
    to: ([x, y]) => ({ th: wrap(A.th + x / R), t: A.t + y / L }),
    handles: (D) => [[(D[1][0] - D[0][0]) / R, (D[1][1] - D[0][1]) / L], [(D[2][0] - D[3][0]) / R, (D[2][1] - D[3][1]) / L]],
  };
}

/** Points along edge k from a to b (its ends exact), n steps or as many as it's worked out in. */
export function curvePoints(net, shape, k, n = 0) {
  const e = net.edges[k], A = net.nodes[e.a], B = net.nodes[e.b], C = controls(net, e);
  if (!n) n = e.c ? stepsOf(shape, A, C) : 1;
  const out = [{ th: A.th, t: A.t }];
  for (let s = 1; s < n; s++) { const [th, t] = bezAt(C, s / n); out.push({ th: wrap(th), t: Math.min(1, Math.max(0, t)) }); }
  out.push({ th: B.th, t: B.t });
  return out;
}

// Curves worked out and left untouched come back exactly: each, by its
// ends and the points next to them, to its handles.
const KEYS = new Map();
const keyOf = (P) => P.map((q) => `${q.th.toFixed(7)},${q.t.toFixed(7)}`).join('|');

/**
 * The lines with every curve worked out into points (nodes marked cv, after
 * the real ones, which keep their indices): { nodes, edges, holes, src,
 * real } with src[k] the line each flat line is part of (also its l) and
 * real the number of real nodes. Where lines cross there's a point too,
 * marked cv and x. The net itself if it has no curves and nothing crosses.
 */
const FLAT = new WeakMap();
export function flat(net, shape) {
  if (inFlat || PLANAR.has(net)) return net;
  const c = FLAT.get(net);
  if (c && c.shape === shape) return c.out;
  const curved = hasCurves(net), F = curved ? flatten(net, shape) : net, X = planar(F, shape);
  const out = X || F;
  if (out !== net) PLANAR.add(out);
  FLAT.set(net, { shape, out });
  return out;
}
/** How a net's points are numbered once worked out, summed up; and whether two are the same. */
export function numbering(net, shape) {
  const F = flat(net, shape);
  return [F.nodes.length, F.edges.length, F.nodes.reduce((a, n, i) => a + n.t * ((i % 97) + 1), 0), F.edges.reduce((a, e, i) => a + e.a * ((i % 89) + 1), 0)];
}
export const sameNumbering = (a, b) => Array.isArray(a) && a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) < 1e-3);
// Lines already worked out; and whether an edit on such lines is under way
// (what it makes on the way is taken as it is).
const PLANAR = new WeakSet();
let inFlat = 0;
const TOUCH = 0.05; // mm, how near a node is to a line to be on it

// Lines in cells round and up the shade, to find the ones by a line without
// looking at every one at its height: near(k, pad, f) calls f with each
// later line whose box (th and t, pad wider round) meets line k's.
function grid(net, shape) {
  const E = net.edges, N2 = net.nodes, L = shape.L, rows = Math.max(1, Math.ceil(L / CELL) + 1), cols = Math.max(8, Math.min(256, Math.ceil(Math.sqrt(E.length) * 2)));
  const cells = Array.from({ length: rows * cols }, () => []), row = (y) => Math.min(rows - 1, Math.max(0, Math.floor(y / CELL)));
  const across = (e, pad) => { const a = N2[e.a].th, d = wpi(N2[e.b].th - a), lo = Math.floor(((a + Math.min(0, d) - pad) / TAU) * cols); return [lo, Math.min(lo + cols - 1, Math.floor(((a + Math.max(0, d) + pad) / TAU) * cols))]; };
  E.forEach((e, k) => {
    const ta = N2[e.a].t * L, tb = N2[e.b].t * L, [x0, x1] = across(e, 0);
    for (let y = row(Math.min(ta, tb)); y <= row(Math.max(ta, tb)); y++) for (let x = x0; x <= x1; x++) cells[y * cols + (((x % cols) + cols) % cols)].push(k);
  });
  const seen = new Int32Array(E.length).fill(-1);
  return (k, pad, f) => {
    const e = E[k], ta = N2[e.a].t * L, tb = N2[e.b].t * L, [x0, x1] = across(e, pad);
    for (let y = row(Math.min(ta, tb) - TOUCH); y <= row(Math.max(ta, tb) + TOUCH); y++) {
      // (Row by row, in order: the points where lines cross are numbered as
      // they're found.)
      const found = [];
      for (let x = x0; x <= x1; x++) for (const j of cells[y * cols + (((x % cols) + cols) % cols)]) if (j > k && seen[j] !== k) { seen[j] = k; found.push(j); }
      if (found.length > 1) found.sort((a, b) => a - b);
      for (const j of found) f(j);
    }
  };
}
// Lines with a point (marked cv and x) wherever two cross, each line's parts
// in order; `cross` holds the pairs of lines that do. Null if none cross.
function planar(net, shape) {
  const L = shape.L, E = net.edges, near = grid(net, shape), src = net.src || E.map((_, k) => k);
  let nodes = net.nodes;
  const hits = new Map(), cross = new Set(), made = [];
  const hit = (k, u, i) => {
    if (E[k].a === i || E[k].b === i) return;
    let H = hits.get(k);
    if (!H) hits.set(k, H = []);
    if (!H.some((h) => h.i === i)) H.push({ u, i });
  };
  const through = (i) => { const n = nodes[i]; if (n.cv && !n.x) { if (nodes === net.nodes) nodes = nodes.slice(); nodes[i] = { ...n, x: 1 }; } };
  for (let k = 0; k < E.length; k++) {
    const e = E[k], A = net.nodes[e.a], Z = net.nodes[e.b], R = Math.max(MIN_RADIUS, shape.radius(A.th, A.t));
    const rimE = A.rim >= 0 && A.rim === Z.rim;
    const qx = wpi(Z.th - A.th) * R, qy = (Z.t - A.t) * L, len = Math.hypot(qx, qy);
    const x0 = Math.min(0, qx) - TOUCH, x1 = Math.max(0, qx) + TOUCH, y0 = Math.min(0, qy) - TOUCH, y1 = Math.max(0, qy) + TOUCH;
    near(k, TOUCH / R, (j) => {
      const f = E[j];
      if (f.a === e.a || f.a === e.b || f.b === e.a || f.b === e.b) return;
      const C = net.nodes[f.a], D = net.nodes[f.b], cy = (C.t - A.t) * L, dy = (D.t - A.t) * L;
      if ((cy > y1 && dy > y1) || (cy < y0 && dy < y0)) return;
      if (rimE && C.rim === A.rim && D.rim === A.rim) return;
      const cx = wpi(C.th - A.th) * R, dx = cx + wpi(D.th - C.th) * R;
      if (Math.max(cx, dx) < x0 || Math.min(cx, dx) > x1) return;
      // One all to one side of the other: they don't meet.
      const s1 = qx * cy - qy * cx, s2 = qx * dy - qy * dx, w1 = TOUCH * len;
      if ((s1 > w1 && s2 > w1) || (s1 < -w1 && s2 < -w1)) return;
      const ux = dx - cx, uy = dy - cy, s3 = uy * cx - ux * cy, s4 = ux * (qy - cy) - uy * (qx - cx), w2 = TOUCH * Math.hypot(ux, uy);
      if ((s3 > w2 && s4 > w2) || (s3 < -w2 && s4 < -w2)) return;
      const c = crossAt([0, 0], [qx, qy], [cx, cy], [dx, dy]);
      // An end of one right on the other: they meet there.
      const l2 = Math.hypot(dx - cx, dy - cy);
      const ends = [[e.a, 0, 0, j], [e.b, qx, qy, j], [f.a, cx, cy, k], [f.b, dx, dy, k]];
      let on = false;
      for (const [i, x, y, o] of ends) {
        const s = o === k ? segDist([x, y], [0, 0], [qx, qy]) : segDist([x, y], [cx, cy], [dx, dy]);
        if (s.d > (net.nodes[i].cv ? 1e-6 : TOUCH) && !(c && s.d <= TOUCH && (o === k ? Math.min(c.v, 1 - c.v) * l2 : Math.min(c.u, 1 - c.u) * len) <= TOUCH)) continue;
        if (s.s * (o === k ? len : l2) < 1e-6 || (1 - s.s) * (o === k ? len : l2) < 1e-6) continue;
        hit(o, s.s, i);
        through(i);
        on = true;
        break;
      }
      if (c) cross.add(pairOf(src[k], src[j]));
      if (on || !c) return;
      const q = along(net, e, c.u), m = metric(shape, q);
      // (Several lines through one place cross at one point.)
      let i = made.find((n) => Math.abs(nodes[n].t - q.t) * L < 0.1 && Math.hypot(...m(nodes[n])) < 0.1);
      if (i === undefined) {
        const d = (((A.d || 0) * (1 - c.u) + (Z.d || 0) * c.u) + ((C.d || 0) * (1 - c.v) + (D.d || 0) * c.v)) / 2;
        if (nodes === net.nodes) nodes = nodes.slice();
        i = nodes.length;
        nodes.push({ th: q.th, t: q.t, rim: q.rim, ...(q.rim < 0 ? { cv: 1, x: 1 } : {}), ...(d ? { d } : {}) });
        made.push(i);
      }
      hit(k, c.u, i);
      hit(j, c.v, i);
    });
  }
  if (!hits.size) return null;
  const edges = [], from = [];
  E.forEach((e, k) => {
    let prev = e.a;
    const to = (b) => { if (b !== prev) { edges.push({ a: prev, b, l: src[k] }); from.push(src[k]); prev = b; } };
    for (const h of (hits.get(k) || []).sort((a, b) => a.u - b.u)) to(h.i);
    to(e.b);
  });
  return { nodes, edges, holes: net.holes, src: from, ns: net.ns, real: net.real ?? net.nodes.length, cross };
}
const pairOf = (a, b) => (a < b ? `${a},${b}` : `${b},${a}`);
// With `by` (the same lines, nodes or handles moved), each curve in either
// is cut into as many steps as the finer of the two; with ns, as many as
// that says.
let TOPO = null;
function flatten(net, shape, by = null, ns = null) {
  const out = flattenNew(net, shape, by, ns);
  // The same lines as last time (as a drag makes, every step) keep the
  // same list, so what's worked out from it (the corners with no glass)
  // is kept too.
  const T = TOPO;
  if (T && T.n === out.nodes.length && T.edges.length === out.edges.length && out.edges.every((e, k) => e.a === T.edges[k].a && e.b === T.edges[k].b && e.l === T.edges[k].l)) return { ...out, edges: T.edges, src: T.src };
  TOPO = { n: out.nodes.length, edges: out.edges, src: out.src };
  return out;
}
function flattenNew(net, shape, by = null, ns = null) {
  const nodes = net.nodes.slice(), edges = [], src = [], count = new Int32Array(net.edges.length);
  if (KEYS.size > 50000) KEYS.clear();
  net.edges.forEach((e, k) => {
    const f = by ? by.edges[k] : e;
    if (!e.c && !f.c && !(ns && ns[k] > 1)) { edges.push({ a: e.a, b: e.b, l: k }); src.push(k); count[k] = 1; return; }
    const C = controls(net, e), A = net.nodes[e.a], B = net.nodes[e.b];
    const n = ns ? ns[k] : Math.max(e.c ? stepsOf(shape, A, C) : 1, by && f.c ? stepsOf(shape, by.nodes[f.a], controls(by, f)) : 1);
    count[k] = n;
    const da = A.d || 0, db = B.d || 0;
    let prev = e.a;
    for (let s = 1; s < n; s++) {
      const u = s / n, [th, t] = bezAt(C, u), d = da + (db - da) * u;
      nodes.push({ th: wrap(th), t: Math.min(1 - 1e-4, Math.max(1e-4, t)), rim: -1, cv: 1, ...(d ? { d } : {}) });
      edges.push({ a: prev, b: nodes.length - 1, l: k });
      src.push(k);
      prev = nodes.length - 1;
    }
    edges.push({ a: prev, b: e.b, l: k });
    src.push(k);
    if (!by && !ns && e.c && n >= 2) {
      const first = nodes[nodes.length - n + 1], last = nodes[nodes.length - 1];
      KEYS.set(`${keyOf([A, first, last, B])}#${n}`, e.c);
      KEYS.set(`${keyOf([B, last, first, A])}#${n}`, [e.c[1], e.c[0]]);
    }
  });
  return { nodes, edges, holes: net.holes, src, ns: count, real: net.nodes.length };
}

// The cubic through points P (millimetres, from P[0]), its ends held: its
// control points, how far the points stray from it, and the point that
// strays most.
function fitPts(P) {
  const n = P.length, C0 = P[0], C3 = P[n - 1];
  const d = [0];
  for (let k = 1; k < n; k++) d.push(d[k - 1] + Math.hypot(P[k][0] - P[k - 1][0], P[k][1] - P[k - 1][1]));
  let u = d.map((x) => (d[n - 1] > 0 ? x / d[n - 1] : 0));
  let C = [C0, [C0[0] + (C3[0] - C0[0]) / 3, C0[1] + (C3[1] - C0[1]) / 3], [C0[0] + (2 * (C3[0] - C0[0])) / 3, C0[1] + (2 * (C3[1] - C0[1])) / 3], C3];
  // (A few rounds do for most; one that isn't close yet gets more.)
  const far = () => P.some((p, k) => { const q = bezAt(C, u[k]); return Math.hypot(q[0] - p[0], q[1] - p[1]) > FIT_TOL / 2; });
  for (let round = 0; round < 60 && n > 2 && (round < 8 || (round % 8 === 0 ? far() : true)); round++) {
    // The middle control points by least squares, the ends fixed.
    let a11 = 0, a12 = 0, a22 = 0;
    const x1 = [0, 0], x2 = [0, 0];
    for (let k = 0; k < n; k++) {
      const b = bern(u[k]);
      a11 += b[1] * b[1]; a12 += b[1] * b[2]; a22 += b[2] * b[2];
      for (let j = 0; j < 2; j++) {
        const r = P[k][j] - b[0] * C0[j] - b[3] * C3[j];
        x1[j] += b[1] * r; x2[j] += b[2] * r;
      }
    }
    const det = a11 * a22 - a12 * a12;
    if (Math.abs(det) < 1e-12) break;
    C = [C0, [0, 1].map((j) => (a22 * x1[j] - a12 * x2[j]) / det), [0, 1].map((j) => (a11 * x2[j] - a12 * x1[j]) / det), C3];
    // Each point's parameter moved to the nearest point of the curve.
    u = u.map((v, k) => {
      if (k === 0 || k === n - 1) return v;
      const q = bezAt(C, v), dq = bezD(C, v), e = [q[0] - P[k][0], q[1] - P[k][1]];
      const g = dq[0] * dq[0] + dq[1] * dq[1];
      return g > 1e-12 ? Math.min(1, Math.max(0, v - (e[0] * dq[0] + e[1] * dq[1]) / g)) : v;
    });
  }
  let err = 0, worst = Math.floor(n / 2);
  for (let k = 1; k < n - 1; k++) {
    const q = bezAt(C, u[k]), dd = Math.hypot(q[0] - P[k][0], q[1] - P[k][1]);
    if (dd > err) { err = dd; worst = k; }
  }
  return { C, err, worst };
}
// The curve through a run of nodes (indices ns), as an edge's handles
// (null when it's straight), with how far it strays and where most.
function fitChain(net, shape, ns) {
  const p = net.nodes[ns[0]], q = net.nodes[ns[ns.length - 1]];
  const hit = KEYS.get(`${keyOf([p, net.nodes[ns[1]], net.nodes[ns[ns.length - 2]], q])}#${ns.length - 1}`);
  if (hit) return { c: hit, err: 0 };
  const R = Math.max(MIN_RADIUS, shape.radius(p.th, p.t)), L = shape.L, P = [[0, 0]];
  for (let k = 1; k < ns.length; k++) {
    const a = net.nodes[ns[k - 1]], b = net.nodes[ns[k]];
    P.push([P[k - 1][0] + wpi(b.th - a.th) * R, P[k - 1][1] + (b.t - a.t) * L]);
  }
  const Q = P[P.length - 1];
  if (P.every((x) => segDist(x, [0, 0], Q).d < 0.02)) return { c: null, err: 0 };
  const { C, err, worst } = fitPts(P);
  return { c: [[(C[1][0] - C[0][0]) / R, (C[1][1] - C[0][1]) / L], [(C[2][0] - C[3][0]) / R, (C[2][1] - C[3][1]) / L]], err, worst };
}

/**
 * Lines with points marked cv (from flat, or a drawn curve) turned back
 * into curves: each run of them between two nodes becomes one curve (or
 * a few, where one doesn't follow them closely, or where a curve and a
 * line would join the same two nodes). A loop of them with no node on it
 * gets three. Points with a third line are nodes, but where lines cross (x)
 * each goes on as itself, or straight on if that's not known.
 */
export function collapse(net, shape) {
  if (!net.nodes.some((n) => n.cv)) return net.edges.some((e) => e.l !== undefined) ? { nodes: net.nodes, edges: net.edges.map(({ l, ...e }) => e), holes: net.holes } : net;
  const nodes = net.nodes, A = adjacency(net), real = new Uint8Array(nodes.length), onward = new Map();
  nodes.forEach((n, i) => {
    real[i] = n.cv && n.rim < 0 && A[i].length === 2 ? 0 : 1;
    if (!n.x || n.rim >= 0 || !A[i].length || A[i].length % 2) return;
    const m = metric(shape, n), P = straightPairs(A[i], (k) => m(nodes[other(net.edges[k], i)]), (p, q) => net.edges[p].l !== undefined && net.edges[p].l === net.edges[q].l);
    if (P.some((c) => !c.same && c.bend > 35)) { real[i] = 1; return; }
    real[i] = 0;
    const to = new Map();
    for (const { p, q } of P) { to.set(p, q); to.set(q, p); }
    onward.set(i, to);
  });
  const next = (v, k) => onward.get(v)?.get(k) ?? (A[v][0] === k ? A[v][1] : A[v][0]);
  const used = new Uint8Array(net.edges.length), chains = [];
  const walk = (r, k) => {
    const ns = [r], k0 = k;
    let v = r;
    for (let guard = 0; guard <= net.edges.length; guard++) {
      used[k] = 1;
      v = other(net.edges[k], v);
      ns.push(v);
      if (real[v]) break;
      k = next(v, k);
    }
    return { ns, k: k0 };
  };
  const from = (r) => { for (const k of A[r]) if (!used[k]) chains.push(walk(r, k)); };
  nodes.forEach((_, i) => { if (real[i]) from(i); });
  for (let k = 0; k < net.edges.length; k++) {
    if (used[k]) continue;
    const cyc = [];
    let v = net.edges[k].a, kk = k;
    for (let guard = 0; guard <= net.edges.length; guard++) {
      cyc.push(v);
      v = other(net.edges[kk], v);
      kk = next(v, kk);
      if (v === cyc[0] && kk === k) break;
    }
    // (Not where it crosses something, if it can be helped.)
    const plain = cyc.filter((i) => !nodes[i].x), C = plain.length >= 3 ? plain : cyc;
    const picks = [0, Math.floor(C.length / 3), Math.floor((2 * C.length) / 3)].map((j) => C[j]);
    for (const i of picks) real[i] = 1;
    for (const i of picks) from(i);
  }
  const out = [], pairs = new Set();
  const pairKey = (a, b) => (a < b ? `${a},${b}` : `${b},${a}`);
  // Curves that join the same two nodes (the two halves of an eye) all split,
  // so they stay alike; halfway, counted from the lower end.
  const ends = new Map();
  for (const { ns } of chains) { const a = ns[0], b = ns[ns.length - 1], key = pairKey(a, b); if (ns.length > 2 && a !== b) ends.set(key, (ends.get(key) || 0) + 1); }
  const emit = (all, k = -1) => {
    // Where others cross it is no part of its shape.
    const ns = all.filter((i, j) => !j || j === all.length - 1 || !nodes[i].x || real[i]), p = ns[0], q = ns[ns.length - 1];
    if (ns.length === 2) {
      if (p === q || pairs.has(pairKey(p, q))) return;
      pairs.add(pairKey(p, q));
      const e = k >= 0 ? net.edges[k] : null;
      out.push(e?.c ? { a: e.a, b: e.b, c: e.c } : { a: p, b: q });
      return;
    }
    const cut = (...js) => {
      for (const j of js) real[ns[j]] = 1;
      let s = 0;
      for (const j of [...js, ns.length - 1]) { emit(ns.slice(s, j + 1)); s = j; }
    };
    if (p === q) { if (ns.length >= 4) cut(Math.floor((ns.length - 1) / 3), Math.floor((2 * (ns.length - 1)) / 3)); return; }
    if (pairs.has(pairKey(p, q)) || ends.get(pairKey(p, q)) > 1) { const h = (ns.length - 1) / 2; cut(nodes[p].t < nodes[q].t ? Math.ceil(h) : Math.floor(h)); return; }
    const fit = fitChain(net, shape, ns);
    if (fit.err > FIT_TOL && ns.length > 3) { cut(fit.worst); return; }
    pairs.add(pairKey(p, q));
    out.push(fit.c ? { a: p, b: q, c: fit.c } : { a: p, b: q });
  };
  // Lines first, so where a curve joins the same two nodes, the curve splits.
  chains.sort((x, y) => x.ns.length - y.ns.length);
  for (const { ns, k } of chains) emit(ns, k);
  const map = new Int32Array(nodes.length).fill(-1), kept = [];
  nodes.forEach((n, i) => {
    if (!real[i]) return;
    map[i] = kept.length;
    if (!n.cv) { kept.push(n); return; }
    const { cv, x, ...rest } = n;
    kept.push(rest);
  });
  const edges = out.map((e) => ({ a: map[e.a], b: map[e.b], ...(e.c ? { c: e.c } : {}) }));
  return { nodes: kept, edges, holes: net.holes };
}

// An edit that changes lines, on them as worked out, turned back into curves.
function viaFlat(net, shape, fn) {
  const f = flat(net, shape);
  let out;
  inFlat++;
  try { out = fn(f); } finally { inFlat--; }
  return out === f ? net : collapse(out, shape);
}

// Edge between nodes a and b, or -1.
function edgeBetween(net, a, b) {
  if (a < 0 || b < 0) return -1;
  for (const k of adjacency(net)[a]) { const e = net.edges[k]; if ((e.a === a && e.b === b) || (e.a === b && e.b === a)) return k; }
  return -1;
}
// Edge k with handles c, and each of its copies with its copy of them.
function withCurve(net, k, c, sym) {
  const e = net.edges[k], A = net.nodes[e.a], B = net.nodes[e.b], set = new Map();
  for (const g of transforms(sym)) {
    const a = nodeAt(net, g.f(A)), b = nodeAt(net, g.f(B)), j = edgeBetween(net, a, b);
    if (j < 0 || j === k) continue;
    const m = (h) => (g.mirror ? [-h[0], h[1]] : h);
    set.set(j, c && (net.edges[j].a === a ? [m(c[0]), m(c[1])] : [m(c[1]), m(c[0])]));
  }
  set.set(k, c);
  const edges = net.edges.slice();
  for (const [j, cc] of set) { const { c: was, ...rest } = edges[j]; edges[j] = cc ? { ...rest, c: cc } : rest; }
  return { ...net, edges };
}

// The share f of the way from net to next (the same lines, nodes or
// handles moved).
function between(net, next, f) {
  const nodes = net.nodes.map((n, i) => {
    const m = next.nodes[i];
    if (m === n) return n;
    return { ...m, th: wrap(n.th + wpi(m.th - n.th) * f), t: n.rim >= 0 ? n.rim : n.t + (m.t - n.t) * f };
  });
  const edges = net.edges.map((e, k) => {
    const g = next.edges[k];
    if (!e.c && !g.c) return e;
    const a = controls(net, e), b = controls(next, g);
    const h = (j, end) => [a[j][0] - a[end][0] + (b[j][0] - b[end][0] - a[j][0] + a[end][0]) * f, a[j][1] - a[end][1] + (b[j][1] - b[end][1] - a[j][1] + a[end][1]) * f];
    return { a: e.a, b: e.b, c: [h(1, 0), h(2, 3)] };
  });
  return { nodes, edges, holes: net.holes };
}

/**
 * Changes nodes and handles to theirs in next (the same lines), as far as
 * it can along the way without a line (straight or curved) crossing
 * another or a piece getting too thin (as moveNodes). Returns { net, f }.
 */
export function reshape(net, shape, next) {
  if (next === net) return { net, f: 1 };
  // Drawing, lines go where they're put, over others too.
  if (FREE) return { net: next, f: 1 };
  const F0 = flatten(net, shape, next), F1 = flatten(next, shape, null, F0.ns);
  const moves = [];
  F1.nodes.forEach((q, i) => {
    const p = F0.nodes[i];
    if (Math.abs(wpi(q.th - p.th)) > 1e-12 || Math.abs(q.t - p.t) > 1e-12) moves.push([i, q]);
  });
  if (!moves.length) return { net: next, f: 1 };
  const r = moveFlat(F0, shape, moves, flat(net, shape).cross);
  if (r.f >= 1) return { net: next, f: 1 };
  if (r.f <= 0) return { net, f: 0 };
  return { net: between(net, next, r.f), f: r.f };
}

/**
 * Moves nodes towards targets ([index, {th, t}] pairs, all copies listed),
 * as far as it can along the way without a line crossing another, and
 * without making a corner sharper than MIN_ANGLE, a line shorter than
 * MIN_LEN or a node closer than MIN_GAP to a line than they already are.
 * Nodes on a rim stay on it; curves come along with their ends. Returns
 * { net, f } with f the share of the way it got (0 to 1).
 */
export function moveNodes(net, shape, moves) {
  if (!moves.length) return { net, f: 1 };
  const nodes = net.nodes.slice();
  for (const [i, q] of moves) {
    const n = net.nodes[i];
    nodes[i] = { ...n, th: wrap(q.th), t: n.rim >= 0 ? n.rim : Math.min(1 - 1e-4, Math.max(1e-4, q.t)) };
  }
  return reshape(net, shape, { ...net, nodes });
}

/**
 * Sets the handles of line k (null makes it straight), with its copies,
 * as far as it can without crossing anything (as reshape).
 */
export function setCurve(net, shape, k, c, sym = {}) {
  if (!net.edges[k]) return { net, f: 0 };
  return reshape(net, shape, withCurve(net, k, c, sym));
}

/**
 * The handles at node i: one per line there, { k, end (0: its a end, 1:
 * its b end), v: [dth, dt] from the node } (a straight line's at its third).
 */
export function nodeHandles(net, i) {
  const out = [];
  net.edges.forEach((e, k) => {
    if (e.a !== i && e.b !== i) return;
    const end = e.a === i ? 0 : 1, C = controls(net, e);
    const v = end === 0 ? [C[1][0] - C[0][0], C[1][1] - C[0][1]] : [C[2][0] - C[3][0], C[2][1] - C[3][1]];
    out.push({ k, end, v });
  });
  return out;
}
// Edge k's handles with the one at `end` set to v.
const handleSet = (net, k, end, v) => {
  const e = net.edges[k], C = controls(net, e);
  const c = [[C[1][0] - C[0][0], C[1][1] - C[0][1]], [C[2][0] - C[3][0], C[2][1] - C[3][1]]];
  c[end] = v;
  return c;
};
/**
 * Node i (between two lines) made smooth: its two handles in a line
 * through it, each keeping its length, so the lines run through it without
 * a corner (straight lines become curves). Or, with corner, each handle
 * pointing at its line's other handle, so the lines meet at an angle. With
 * copies. Returns { net, f } as moveNodes does (f 0: refused).
 */
export function setNodeKind(net, shape, i, corner, sym = {}) {
  const H = nodeHandles(net, i);
  if (H.length !== 2 && !corner) return { net, f: 0 };
  const q = net.nodes[i], R = Math.max(MIN_RADIUS, shape.radius(q.th, q.t)), L = shape.L;
  const mm = ([a, b]) => [a * R, b * L], back = ([x, y]) => [x / R, y / L];
  let want;
  if (corner) {
    want = H.map((h) => {
      const C = controls(net, net.edges[h.k]), far = h.end === 0 ? C[2] : C[1], near = h.end === 0 ? C[0] : C[3];
      return [(far[0] - near[0]) / 3, (far[1] - near[1]) / 3];
    });
  } else {
    const [a, b] = H.map((h) => mm(h.v)), la = Math.hypot(...a) || 1, lb = Math.hypot(...b) || 1;
    // Along the line from b's handle to a's.
    const d = [a[0] / la - b[0] / lb, a[1] / la - b[1] / lb], l = Math.hypot(...d);
    if (l < 1e-6) return { net, f: 0 };
    want = [back([(d[0] / l) * la, (d[1] / l) * la]), back([(-d[0] / l) * lb, (-d[1] / l) * lb])];
  }
  let out = net;
  for (let j = 0; j < H.length; j++) {
    // (Reshaping keeps the lines as they are numbered.)
    const h = H[j], r = setCurve(out, shape, h.k, handleSet(out, h.k, h.end, want[j]), sym);
    if (r.f < 1) return { net, f: 0 };
    out = r.net;
  }
  return { net: out, f: 1 };
}

/**
 * Bows lines (indices) by `bulge` (a share of their length; negative bows
 * the other way), with copies: a line becomes a curve, a curve bends
 * further. A line along a mirror line stays straight: its mirror copy
 * would bow the other way, and the two would make a new piece. A curve
 * never crosses a line, so never adds or takes away pieces: it bows as
 * far as it can.
 */
export function curveLines(net, shape, list, sym = {}, bulge = 0.08) {
  let out = net;
  const done = new Set();
  for (const k0 of list) {
    const e0 = net.edges[k0];
    if (!e0 || done.has(k0) || (sym.mirror && onMirrorLine(net, k0, sym, shape))) continue;
    const k = edgeBetween(out, nodeAt(out, net.nodes[e0.a]), nodeAt(out, net.nodes[e0.b]));
    if (k < 0) continue;
    for (const g of transforms(sym)) done.add(edgeBetween(net, nodeAt(net, g.f(net.nodes[e0.a])), nodeAt(net, g.f(net.nodes[e0.b]))));
    const fr = curveFrame(out, shape, k), C = fr.C, ch = [C[3][0] - C[0][0], C[3][1] - C[0][1]], len = Math.hypot(...ch);
    if (len < 1e-6) continue;
    // Out to the right of a to b (seen from outside), both handles alike:
    // the middle moves 3/4 as far as they do.
    const h = (bulge * len) / 0.75, d = [(ch[1] / len) * h, (-ch[0] / len) * h];
    const D = [C[0], [C[1][0] + d[0], C[1][1] + d[1]], [C[2][0] + d[0], C[2][1] + d[1]], C[3]];
    const r = setCurve(out, shape, k, fr.handles(D), sym);
    if (r.f > 0) out = r.net;
  }
  return out;
}

/**
 * Adds a node along each line (indices), with copies, at a share u of the
 * way from its a end (halfway): a curve splits there into two curves that
 * keep its shape, a straight line into two lines.
 */
export function splitLines(net, shape, list, sym = {}, u = 0.5) {
  const curves = [], lines = [];
  for (const k of list) if (net.edges[k]) (net.edges[k].c ? curves : lines).push(k);
  let out = net;
  if (curves.length) {
    const nodes = net.nodes.slice(), edges = net.edges.slice(), done = new Set();
    for (const k0 of curves) {
      const e0 = net.edges[k0];
      for (const g of transforms(sym)) {
        const ka = nodeAt(net, g.f(net.nodes[e0.a])), k = edgeBetween(net, ka, nodeAt(net, g.f(net.nodes[e0.b])));
        if (k < 0 || done.has(k)) continue;
        done.add(k);
        const e = net.edges[k], C = controls(net, e), s = net.edges[k].a === ka ? u : 1 - u, mid = (p, q) => [p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s];
        // De Casteljau there: two cubics that make up the one.
        const p01 = mid(C[0], C[1]), p12 = mid(C[1], C[2]), p23 = mid(C[2], C[3]), a = mid(p01, p12), b = mid(p12, p23), M = mid(a, b);
        const d = ((net.nodes[e.a].d || 0) + (net.nodes[e.b].d || 0)) / 2;
        nodes.push({ th: wrap(M[0]), t: M[1], rim: -1, ...(d ? { d } : {}) });
        const m = nodes.length - 1, dv = (p, q) => [p[0] - q[0], p[1] - q[1]];
        edges[k] = { a: e.a, b: m, c: [dv(p01, C[0]), dv(a, M)] };
        edges.push({ a: m, b: e.b, c: [dv(b, M), dv(p23, C[3])] });
      }
    }
    out = { nodes, edges, holes: net.holes };
  }
  for (const k0 of lines) {
    const e = net.edges[k0];
    const pts = [0, u, 1].map((s) => along(net, e, s));
    out = addLinesC(out, shape, pts, { sym, snap: 0.01 });
  }
  return out;
}

/**
 * The control points after the point at u of the curve is dragged by d
 * (millimetres), its ends held: Inkscape's curve drag, which moves the
 * handle nearer the grabbed point the more.
 */
export function bendAt(C, u, d) {
  u = Math.min(0.9, Math.max(0.1, u));
  const w = u <= 1 / 6 ? 0 : u <= 0.5 ? ((6 * u - 1) / 2) ** 3 / 2 : u <= 5 / 6 ? (1 - ((6 * (1 - u) - 1) / 2) ** 3) / 2 + 0.5 : 1;
  const o1 = (1 - w) / (3 * u * (1 - u) ** 2), o2 = w / (3 * u * u * (1 - u));
  return [C[0], [C[1][0] + d[0] * o1, C[1][1] + d[1] * o1], [C[2][0] + d[0] * o2, C[2][1] + d[1] * o2], C[3]];
}

/** Whether any line at the listed nodes crosses another. */
export function linesCross(net, shape, ids) { return crossing(net, shape, ids); }

/**
 * Marks the curve points of a net made before curves were kept: a node
 * between two lines, nearly straight through, off the rims (how curves
 * were drawn). Nets that have any marked already are left alone.
 */
function markCurves(net, shape) {
  if (net.nodes.some((n) => 'cv' in n)) return net;
  const A = adjacency(net);
  let any = false;
  const nodes = net.nodes.map((n, i) => {
    if (n.rim >= 0 || A[i].length !== 2) return n;
    const m = metric(shape, n);
    const [p, q] = A[i].map((k) => m(net.nodes[other(net.edges[k], i)]));
    const cos = (p[0] * q[0] + p[1] * q[1]) / (Math.hypot(...p) * Math.hypot(...q) || 1);
    if (cos >= -Math.cos((25 * Math.PI) / 180)) return n;
    any = true;
    return { ...n, cv: 1 };
  });
  return any ? { ...net, nodes } : net;
}

// Moving nodes ------------------------------------------------------------------

// The worst corner, line length and clearance near some nodes: the
// smallest angle between lines at them and their neighbours, the shortest
// of their lines, and how close they come to lines they aren't on (and
// their lines to other nodes).
// The corners with no glass in them, as `node:line` (the line the corner
// starts from, going round the node as around() sorts them): in holes,
// and in blank areas (loops that aren't pieces, like the space round
// panels drawn on a bare shade). How sharp or wide they are doesn't matter;
// checked like a piece's, a blank area's wide corner at a drawn panel's
// tip stopped that tip moving out.
// Kept for the same lines and holes: a drag makes a new net every step.
const BARE = new WeakMap();
function bareCorners(net, shape) {
  const c = BARE.get(net.edges);
  if (c && c.holes === net.holes && c.e === net.edges.length && c.n === net.nodes.length && c.shape === shape) return c.out;
  const out = bareCornersOf(net, shape);
  BARE.set(net.edges, { out, holes: net.holes, e: net.edges.length, n: net.nodes.length, shape });
  return out;
}
function bareCornersOf(net, shape) {
  const F = faces(net, shape), out = new Set();
  // Where lines cross, pieces are worked out on their parts: the part of a
  // line at a node stands for the line.
  const W = flat(net, shape), A = adjacency(net);
  const to = (h) => (h & 1 ? W.edges[h >> 1].a : W.edges[h >> 1].b);
  const line = (i, k) => {
    if (W === net) return k;
    const l = W.edges[k].l, inc = (A[i] || []).filter((j) => (net.src ? net.src[j] : j) === l);
    if (inc.length < 2) return inc[0] ?? -1;
    const m = metric(shape, net.nodes[i]), d = m(W.nodes[other(W.edges[k], i)]);
    return inc.sort((p, q) => bendOf(m(net.nodes[other(net.edges[q], i)]), d) - bendOf(m(net.nodes[other(net.edges[p], i)]), d))[0];
  };
  const add = (he) => he.forEach((h, k) => out.add(`${to(h)}:${line(to(h), he[(k + 1) % he.length] >> 1)}`));
  if (net.holes?.length) for (const fi of holeFaces(net, shape)) add(F[fi].he);
  for (const he of F.rest || []) add(he);
  return out;
}

// Lines and nodes in bands up the lamp (by height, CELL mm each), so a check
// near one node looks only at what's at about its height, not at every
// line on the lamp. With also (the same lines, nodes moved), each line and
// node is listed wherever it is in either, so one set of bands serves every
// step of a move between the two.
const CELL = 6;
function bands(net, shape, also = null) {
  const L = shape.L, n = Math.max(1, Math.ceil(L / CELL) + 1), cell = (t) => Math.min(n - 1, Math.max(0, Math.floor((t * L) / CELL)));
  const edges = Array.from({ length: n }, () => []), nodes = Array.from({ length: n }, () => []);
  const N2 = also ? also.nodes : net.nodes;
  net.edges.forEach((e, k) => {
    const ts = [net.nodes[e.a].t, net.nodes[e.b].t, N2[e.a].t, N2[e.b].t];
    const c0 = cell(Math.min(...ts)), c1 = cell(Math.max(...ts));
    for (let c = c0; c <= c1; c++) edges[c].push(k);
  });
  net.nodes.forEach((q, i) => { const c0 = cell(Math.min(q.t, N2[i].t)), c1 = cell(Math.max(q.t, N2[i].t)); for (let c = c0; c <= c1; c++) nodes[c].push(i); });
  let stamp = 0;
  const seen = new Uint32Array(net.edges.length);
  return {
    // Each line (or node) with any part between heights y0 and y1 (mm), once.
    edges(y0, y1, f) {
      stamp++;
      for (let c = cell(y0 / L); c <= cell(y1 / L); c++) for (const k of edges[c]) if (seen[k] !== stamp) { seen[k] = stamp; f(k); }
    },
    nodes(y0, y1, f) { for (let c = cell(y0 / L); c <= cell(y1 / L); c++) for (const i of nodes[c]) f(i); },
  };
}

function quality(net, shape, moved, skip = null, B = bands(net, shape)) {
  const A = adjacency(net), set = new Set(moved);
  const touched = new Set(moved);
  for (const i of moved) for (const k of A[i]) touched.add(other(net.edges[k], i));
  let gap = Infinity;
  const corners = new Map(), lens = new Map();
  for (const i of touched) {
    let ang = 180, wide = 0;
    const R = around(net, shape, i), rim = net.nodes[i].rim;
    // Off the band: the gap between the rim lines that faces out isn't a corner.
    const out = rim === 0 ? -Math.PI / 2 : rim === 1 ? Math.PI / 2 : null;
    if (R.length >= 2) for (let k = 0; k < R.length; k++) {
      let d = R[(k + 1) % R.length].a - R[k].a;
      if (k === R.length - 1) d += TAU;
      if (out !== null && (((out - R[k].a) % TAU) + TAU) % TAU < d) continue;
      if (skip?.has(`${i}:${R[k].k}`)) continue;
      const deg = d * (180 / Math.PI);
      ang = Math.min(ang, deg);
      wide = Math.max(wide, deg);
    }
    corners.set(i, { ang, wide, deg: R.length });
    if (set.has(i)) for (const r of R) lens.set(r.k, r.len);
  }
  // Only gaps under MIN_GAP matter (anything wider passes), so lines and
  // nodes further than that up or down the lamp are passed over unmeasured:
  // a drag moves many nodes (a curve, with its copies) on a lamp of
  // thousands of lines, and this runs a dozen times a move.
  const L = shape.L, G = MIN_GAP;
  const nodes = net.nodes, edges = net.edges;
  for (const i of moved) {
    // As metric(shape, node i), on plain numbers.
    const ref = nodes[i], R = Math.max(MIN_RADIUS, shape.radius(ref.th, ref.t)), inc = A[i], ti = ref.t * L;
    B.edges(ti - G, ti + G, (k) => {
      const e = edges[k];
      if (e.a === i || e.b === i || inc.includes(k)) return;
      const na = nodes[e.a], nb = nodes[e.b];
      const ay = (na.t - ref.t) * L, by = (nb.t - ref.t) * L;
      if ((ay > G && by > G) || (ay < -G && by < -G)) return;
      const ax = wpi(na.th - ref.th) * R, bx = ax + wpi(nb.th - na.th) * R;
      if ((ax > G && bx > G) || (ax < -G && bx < -G)) return;
      gap = Math.min(gap, segD(0, 0, ax, ay, bx, by));
    });
    for (const k of inc) {
      const e = edges[k], o = other(e, i), qx = wpi(nodes[o].th - ref.th) * R, qy = (nodes[o].t - ref.t) * L;
      const lo = Math.min(0, qy) - G, hi = Math.max(0, qy) + G, xl = Math.min(0, qx) - G, xh = Math.max(0, qx) + G;
      B.nodes(ti + lo, ti + hi, (j) => {
        if (j === i || j === o) return;
        const py = (nodes[j].t - ref.t) * L;
        if (py < lo || py > hi) return;
        const px = wpi(nodes[j].th - ref.th) * R;
        if (px < xl || px > xh) return;
        gap = Math.min(gap, segD(px, py, 0, 0, qx, qy));
      });
    }
  }
  // A line next to a node on a smooth run (two lines, nearly straight on,
  // as along a drawn curve) isn't a corner to cut round: it may be short.
  const smooth = (i) => { const c = corners.get(i); return c && c.deg === 2 && c.wide <= 180 + CURVE_TURN; };
  for (const [k, l] of lens) { const e = net.edges[k]; lens.set(k, { l, min: smooth(e.a) || smooth(e.b) ? MIN_CURVE_LEN : MIN_LEN }); }
  return { corners, lens, gap };
}

// Whether any line at the moved nodes crosses another line.
// (`may`: pairs of lines that crossed already.)
function crossing(net, shape, moved, B = bands(net, shape), may = null) {
  const A = adjacency(net), ks = new Set(), L = shape.L;
  for (const i of moved) for (const k of A[i]) ks.add(k);
  const nodes = net.nodes, edges = net.edges;
  for (const k of ks) {
    // As metric(shape, its first node).seg, on plain numbers.
    const e = edges[k], ref = nodes[e.a], R = Math.max(MIN_RADIUS, shape.radius(ref.th, ref.t));
    const qx = wpi(nodes[e.b].th - ref.th) * R, qy = (nodes[e.b].t - ref.t) * L;
    const x0 = Math.min(0, qx) - 1, x1 = Math.max(0, qx) + 1, y0 = Math.min(0, qy), y1 = Math.max(0, qy);
    let hit = false;
    B.edges(ref.t * L + y0, ref.t * L + y1, (j) => {
      if (hit || j === k) return;
      const f = edges[j];
      if (f.a === e.a || f.a === e.b || f.b === e.a || f.b === e.b) return;
      const na = nodes[f.a], nb = nodes[f.b];
      const ay = (na.t - ref.t) * L, by = (nb.t - ref.t) * L;
      if ((ay > y1 && by > y1) || (ay < y0 && by < y0)) return;
      const ax = wpi(na.th - ref.th) * R, bx = ax + wpi(nb.th - na.th) * R;
      if (Math.max(ax, bx) < x0 || Math.min(ax, bx) > x1) return;
      if (crosses(0, 0, qx, qy, ax, ay, bx, by) && !may?.has(pairOf(net.src ? net.src[k] : k, net.src ? net.src[j] : j))) hit = true;
    });
    if (hit) return true;
  }
  return false;
}

// moveNodes on lines as worked out (curves as points): each node moved
// straight towards its target. Returns { net, f }.
function moveFlat(net, shape, moves, may = null) {
  if (!moves.length) return { net, f: 1 };
  const ids = moves.map(([i]) => i), skip = bareCorners(net, shape);
  const at = (f) => {
    const nodes = net.nodes.slice();
    for (const [i, q] of moves) {
      const n = net.nodes[i];
      nodes[i] = { ...n, th: wrap(n.th + wpi(q.th - n.th) * f), t: n.rim >= 0 ? n.rim : Math.min(1 - 1e-4, Math.max(1e-4, n.t + (q.t - n.t) * f)) };
    }
    return { nodes, edges: net.edges, holes: net.holes, src: net.src };
  };
  const end = at(1), B = bands(net, shape, end);
  const before = quality(net, shape, ids, skip, B);
  const ok = (cand) => {
    if (crossing(cand, shape, ids, B, may)) return false;
    const q = quality(cand, shape, ids, skip, B);
    const fine = (v, lim, was) => v >= lim || v >= was - 1e-6;
    // Each node's corners: within the limits, or no worse than they were.
    for (const [i, c] of q.corners) {
      const b = before.corners.get(i);
      if (!fine(c.ang, MIN_ANGLE, b.ang)) return false;
      // A node between just two lines (on a curve) may bend further.
      const max = c.deg === 2 ? MAX_BEND : MAX_CORNER;
      if (c.wide > max && c.wide > b.wide + 1e-6) return false;
    }
    // Each line: long enough, or no shorter than it was (a short line on a
    // drawn curve doesn't stop its nodes moving the way that lengthens it).
    for (const [k, { l, min }] of q.lens) if (!fine(l, min, before.lens.get(k)?.l ?? Infinity)) return false;
    return fine(q.gap, MIN_GAP, before.gap);
  };
  if (ok(end)) return { net: end, f: 1 };
  let lo = 0, hi = 1, best = null;
  for (let it = 0; it < 10; it++) {
    const mid = (lo + hi) / 2, c = at(mid);
    if (ok(c)) { lo = mid; best = c; } else hi = mid;
  }
  return best ? { net: best, f: lo } : { net, f: 0 };
}

/**
 * Where node i and its copies go when i is dragged to q: copies follow by
 * symmetry, a node on a mirror line stays on it, a rim node on its rim.
 */
export function dragTargets(net, i, q, sym) {
  const n = net.nodes[i];
  const p = { th: onMirror(n, sym) ? n.th : q.th, t: n.rim >= 0 ? n.rim : q.t };
  return orbit(net, i, sym).map(([j, g]) => [j, g.f(p)]);
}

/**
 * Evens out nodes: each free node moves part of the way to the middle of
 * its neighbours, a few times over (rim nodes along the rim, nodes on a
 * mirror line along it). Only the listed nodes (all if none), with copies.
 */
export function relax(net, shape, list = null, sym = {}, rounds = 4) {
  let out = net;
  const base = list ? new Set(list.flatMap((i) => orbit(net, i, sym).map(([j]) => j))) : null;
  for (let r = 0; r < rounds; r++) {
    const A = adjacency(out), moves = [];
    out.nodes.forEach((n, i) => {
      if (base && !base.has(i)) return;
      if (A[i].length < 2) return;
      const m = metric(shape, n);
      let x = 0, y = 0;
      for (const k of A[i]) { const p = m(out.nodes[other(out.edges[k], i)]); x += p[0]; y += p[1]; }
      x /= A[i].length; y /= A[i].length;
      const R = Math.max(MIN_RADIUS, shape.radius(n.th, n.t));
      const q = { th: onMirror(n, sym) ? n.th : wrap(n.th + (0.5 * x) / R), t: n.rim >= 0 ? n.rim : n.t + (0.5 * y) / shape.L };
      moves.push([i, q]);
    });
    // One node at a time, so each move is checked against the others.
    for (const [i, q] of moves) out = moveNodes(out, shape, [[i, q]]).net;
  }
  return out;
}

// Holes ------------------------------------------------------------------------------

/** The pieces with no glass: a set of face indices. */
export function holeFaces(net, shape) {
  const out = new Set();
  for (const h of net.holes) { const f = faceAt(net, shape, h); if (f >= 0) out.add(f); }
  return out;
}

/** Makes face fi (and its copies) a hole, or glass again. */
function setHole(net, shape, fi, on, sym = {}) {
  const F = faces(net, shape);
  if (!F[fi]) return net;
  const c = insidePoint(net, shape, fi);
  const targets = new Set(transforms(sym).map((g) => faceAt(net, shape, g.f(c))).filter((f) => f >= 0));
  let holes = net.holes.filter((h) => !targets.has(faceAt(net, shape, h)));
  if (on) holes = holes.concat([...targets].map((f) => insidePoint(net, shape, f)));
  return { ...net, holes };
}

// Stamping and filling --------------------------------------------------------------

// Clips a polygon in (th, t) (unwrapped) to the band between the rims.
function clipBand(P) {
  const clip = (poly, inside, cut) => {
    const out = [];
    poly.forEach((p, i) => {
      const q = poly[(i + 1) % poly.length], a = inside(p), b = inside(q);
      if (a) out.push(p);
      if (a !== b) out.push(cut(p, q));
    });
    return out;
  };
  const at = (y) => (p, q) => { const s = (y - p[1]) / (q[1] - p[1]); return [p[0] + (q[0] - p[0]) * s, y]; };
  return clip(clip(P, (p) => p[1] >= 0, at(0)), (p) => p[1] <= 1, at(1));
}

// Clips a polygon in (th, t) (unwrapped) to the wedge round its middle
// that no copy reaches: between the mirror lines either side of it (or the
// ones beyond, if it sits on one), or half way to the next turned copy.
function clipWedge(P, sym) {
  const n = Math.max(1, sym.n | 0);
  if (n === 1 && !sym.mirror) return P;
  const c = P.reduce((a, p) => a + p[0], 0) / P.length;
  let lo, hi;
  if (sym.mirror) {
    const step = Math.PI / n, k = Math.round(c / step);
    if (Math.abs(c - k * step) < 1e-6) { lo = (k - 1) * step; hi = (k + 1) * step; } else { lo = Math.floor(c / step) * step; hi = lo + step; }
  } else {
    lo = c - Math.PI / n; hi = c + Math.PI / n;
  }
  const clip = (poly, inside, x) => {
    const out = [];
    poly.forEach((p, i) => {
      const q = poly[(i + 1) % poly.length], a = inside(p), b = inside(q);
      if (a) out.push(p);
      if (a !== b) { const s = (x - p[0]) / (q[0] - p[0]); out.push([x, p[1] + (q[1] - p[1]) * s]); }
    });
    return out;
  };
  const out = clip(clip(P, (p) => p[0] >= lo - 1e-12, lo), (p) => p[0] <= hi + 1e-12, hi);
  // Which sides are cuts along the wedge's edges, not the outline's own.
  const at = (x, y) => Math.abs(x - lo) < 1e-9 ? lo : Math.abs(x - hi) < 1e-9 ? hi : null;
  out.cut = out.map((p, i) => { const q = out[(i + 1) % out.length], a = at(p[0]); return a !== null && a === at(q[0]); });
  // Cut on both sides, the copies join all the way round the lamp: the cuts
  // stay as lines then, or the pieces would be one ring. With mirrors, the
  // mirror line nearest the outline's middle (the one it was drawn across)
  // is the one whose cut goes.
  const sides = new Set(out.flatMap((p, i) => (out.cut[i] ? [at(p[0])] : [])));
  if (sides.size > 1) {
    if (sym.mirror) {
      const main = Math.abs(c - lo) <= Math.abs(c - hi) ? lo : hi;
      out.cut = out.map((p, i) => out.cut[i] && at(p[0]) === main);
    } else out.cut = out.map(() => false);
  }
  return out;
}

/**
 * Stamps an outline (points in shape coordinates, counter-clockwise) and its
 * copies: lines inside it go, its own lines go in. With hole, it has no
 * glass. Past a rim, it's cut off there.
 */
function stampOutline(net, shape, pts, { sym = {}, hole = false, snap = 3, attract = 6, minArea = 0 } = {}) {
  let out = net;
  const th0 = pts[0].th;
  let poly = clipBand(pts.map((q) => (q.cv ? [th0 + wpi(q.th - th0), q.t, 1] : [th0 + wpi(q.th - th0), q.t])));
  if (poly.length < 3) return net;
  // Cut back to its own share of the lamp, so copies that would overlap
  // meet edge to edge instead.
  poly = clipWedge(poly, sym);
  if (poly.length < 3) return net;
  const cut = poly.cut || poly.map(() => false);
  const base = poly.map(([th, t, cv]) => ({ th: wrap(th), t, rim: t <= 1e-9 ? 0 : t >= 1 - 1e-9 ? 1 : -1, ...(cv ? { cv: 1 } : {}) }));
  // Every copy goes in first, then lines inside any of them go, so copies
  // that touch or overlap come out alike whichever went in first.
  const copies = transforms(sym).map((g) => {
    const P = base.map((q) => g.f(q));
    const P0 = P[0].th, U = P.map((q) => [P0 + wpi(q.th - P0), q.t]);
    const m0 = metric(shape, P[0]);
    const S = P.map((q, i) => m0.seg(q, P[(i + 1) % P.length]));
    return {
      P,
      inside(q) {
        const x = P0 + wpi(q.th - P0);
        let ins = false;
        for (let i = 0, j = U.length - 1; i < U.length; j = i++) {
          if ((U[i][1] > q.t) !== (U[j][1] > q.t) && x < ((U[j][0] - U[i][0]) * (q.t - U[i][1])) / (U[j][1] - U[i][1]) + U[i][0]) ins = !ins;
        }
        return ins;
      },
      on(q) { const p = m0(q); return S.some(([a, b], i) => !cut[i] && segDist(p, a, b).d < 0.05); },
      onCut(q) { const p = m0(q); return S.some(([a, b], i) => cut[i] && segDist(p, a, b).d < 0.5); },
    };
  });
  const lines = addPaths(out, shape, copies.map((c) => c.P), { maps: [(q) => q], closed: true, snap, attract, attractSym: sym, keep: true, over: false });
  const w = work(lines);
  w.edges.forEach((e) => {
    if (isRimEdge(w, e)) return;
    const mid = along(w, e, 0.5);
    if (copies.some((c) => c.on(mid))) return;
    // Where the outline crossed into a neighbour's share, both copies were
    // cut along the same line: inside the two together, so it goes.
    if (copies.filter((c) => c.onCut(mid)).length >= 2) e.dead = true;
    else if (!e.path && copies.some((c) => c.inside(mid))) e.dead = true;
  });
  prune(w);
  out = finish(w);
  out = strip(minArea > 0 ? tidy(out, shape, { minArea }) : out);
  if (hole) {
    const c = { th: wrap(base.reduce((a, q) => a + wpi(q.th - base[0].th), 0) / base.length + base[0].th), t: base.reduce((a, q) => a + q.t, 0) / base.length };
    const f = faceAt(out, shape, c);
    if (f >= 0) out = setHole(out, shape, f, true, sym);
  }
  return out;
}

/** Erases lines within r mm of q (and copies); rims stay. */
function eraseAt(net, shape, q, r, sym = {}) {
  const gone = [];
  for (const g of transforms(sym)) {
    const p = g.f(q), m = metric(shape, p);
    net.edges.forEach((e, k) => {
      if (net.nodes[e.a].rim >= 0 && net.nodes[e.a].rim === net.nodes[e.b].rim) return;
      if (segDist([0, 0], ...m.seg(net.nodes[e.a], net.nodes[e.b])).d < r) gone.push(k);
    });
  }
  return gone.length ? removeLines(net, shape, gone, {}) : net;
}

// Half-plane clipping of a polygon (2D): keeps the side where f >= 0.
function clipHalf(poly, f) {
  const out = [];
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length], a = f(p), b = f(q);
    if (a >= 0) out.push(p);
    if ((a >= 0) !== (b >= 0)) { const s = a / (a - b); out.push([p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s]); }
  });
  return out;
}
const polyArea2 = (P) => P.reduce((a, p, i) => { const q = P[(i + 1) % P.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
function centroid2(P) {
  let a = 0, x = 0, y = 0;
  P.forEach((p, i) => { const q = P[(i + 1) % P.length], c = p[0] * q[1] - q[0] * p[1]; a += c; x += (p[0] + q[0]) * c; y += (p[1] + q[1]) * c; });
  return Math.abs(a) < 1e-12 ? P[0] : [x / (3 * a), y / (3 * a)];
}
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function inPoly2(P, x, y) {
  let ins = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) if ((P[i][1] > y) !== (P[j][1] > y) && x < ((P[j][0] - P[i][0]) * (y - P[i][1])) / (P[j][1] - P[i][1]) + P[i][0]) ins = !ins;
  return ins;
}

/**
 * Fills piece fi (and its copies) with cells about `size` mm across (or,
 * given `pieces`, that many cells), evened
 * out (Lloyd's method). A piece on a mirror line gets mirror-image cells.
 */
function fillFace(net, shape, fi, size, sym = {}, pieces = 0) {
  const F = faces(net, shape), f = F[fi];
  if (!f) return net;
  const c = insidePoint(net, shape, fi), m = metric(shape, c);
  const P = f.v.map((i) => m(net.nodes[i]));
  const area = polyArea2(P), count = pieces > 0 ? Math.round(pieces) : Math.round(area / (0.87 * size * size));
  // A number of pieces asked for: the size that gives it.
  if (pieces > 0) size = Math.sqrt(area / (0.87 * count));
  if (count < 2) return net;
  // A copy of the piece that lands on itself mirrored: cells mirror too.
  const self = transforms(sym).filter((g) => g.mirror && faceAt(net, shape, g.f(c)) === fi);
  const mirror = self.length ? (() => {
    const g = self[0], a = m(g.f(c));
    // The mirror line through the piece, in these coordinates.
    const q = { th: c.th, t: c.t + 0.01 }, b = m(g.f(q)), d = m(q);
    const ax = [d[0] + b[0] - a[0], d[1] + b[1] - a[1]], l = Math.hypot(...ax) || 1;
    const u = [ax[0] / l, ax[1] / l], o = [a[0] / 2, a[1] / 2];
    const f = (p) => { const v = [p[0] - o[0], p[1] - o[1]], s = v[0] * u[0] + v[1] * u[1]; return [o[0] + 2 * s * u[0] - v[0], o[1] + 2 * s * u[1] - v[1]]; };
    // Which side of the mirror line a point is on.
    f.side = (p) => (p[0] - o[0]) * u[1] - (p[1] - o[1]) * u[0];
    return f;
  })() : null;
  const R = rng(Math.round((c.th * 1000 + c.t * 7919) * 1000) | 0);
  const xs = P.map((p) => p[0]), ys = P.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  let seeds = [];
  // With a number asked for on a mirror piece: pairs of cells, and one on
  // the mirror line when the number is odd. Pairs then stay pairs.
  const exact = pieces > 0 && mirror;
  const onLine = (p) => { const q = mirror(p); return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; };
  for (let guard = 0; seeds.length < (mirror ? Math.ceil(count / 2) : count) && guard < 5000; guard++) {
    let p = [x0 + (x1 - x0) * R(), y0 + (y1 - y0) * R()];
    if (exact && count % 2 && !seeds.length) p = onLine(p);
    if (!inPoly2(P, p[0], p[1])) continue;
    if (mirror && !(exact && count % 2 && !seeds.length)) { const q = mirror(p); if ((q[0] - p[0]) * 1 + (q[1] - p[1]) * 0.001 < 0) continue; }
    seeds.push(p);
  }
  const lone = (i) => exact && count % 2 && i === 0;
  const full = () => {
    if (!mirror) return seeds;
    const out = seeds.slice();
    seeds.forEach((s, i) => { const q = mirror(s); if (!lone(i) && (exact || Math.hypot(q[0] - s[0], q[1] - s[1]) > size * 0.3)) out.push(q); });
    return out;
  };
  const cells = (S) => S.map((s, i) => {
    let poly = P.slice();
    S.forEach((o, j) => {
      if (j === i) return;
      const nx = o[0] - s[0], ny = o[1] - s[1], mx = (o[0] + s[0]) / 2, my = (o[1] + s[1]) / 2;
      poly = clipHalf(poly, (p) => -((p[0] - mx) * nx + (p[1] - my) * ny));
    });
    return poly;
  });
  for (let it = 0; it < 30; it++) {
    const S = full(), C = cells(S);
    seeds = seeds.map((s, i) => {
      if (C[i].length < 3) return s;
      let p = centroid2(C[i]);
      if (lone(i)) return onLine(p);
      if (mirror) {
        const q = mirror(p), d = Math.hypot(q[0] - p[0], q[1] - p[1]);
        // Close to the mirror line: onto it (a pair kept apart).
        if (exact) { if (d < size * 0.3) return s; } else if (d < size * 0.3) p = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      }
      return p;
    });
  }
  // The lines between cells, where they're inside the piece.
  const S = full(), C = cells(S);
  const segs = [];
  const key = (p) => `${Math.round(p[0] * 100)},${Math.round(p[1] * 100)}`;
  const seen = new Set();
  const onEdge = (p) => P.some((a, i) => segDist(p, a, P[(i + 1) % P.length]).d < 0.05);
  for (const poly of C) poly.forEach((a, i) => {
    const b = poly[(i + 1) % poly.length];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.05) return;
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (onEdge(mid) || !inPoly2(P, mid[0], mid[1])) return;
    const k1 = `${key(a)}|${key(b)}`, k2 = `${key(b)}|${key(a)}`;
    if (seen.has(k1) || seen.has(k2)) return;
    seen.add(k1);
    segs.push([a, b]);
  });
  // On a piece that is its own mirror image, one half's lines and their
  // mirror images, so both halves come out exactly alike.
  if (mirror) {
    const half = [];
    for (const [a, b] of segs) {
      const sa = mirror.side(a), sb = mirror.side(b), eps = 1e-6;
      if (Math.abs(sa) < eps && Math.abs(sb) < eps) { half.push([a, b, true]); continue; }
      if (sa >= -eps && sb >= -eps) continue;
      if (sa <= eps && sb <= eps) { half.push([a, b]); continue; }
      const t = sa / (sa - sb), m2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      half.push(sa < 0 ? [a, m2] : [m2, b]);
    }
    segs.length = 0;
    for (const [a, b, on] of half) {
      segs.push([a, b]);
      if (!on) segs.push([mirror(a), mirror(b)]);
    }
  }
  // Back to shape coordinates.
  const R0 = Math.max(MIN_RADIUS, shape.radius(c.th, c.t));
  const back = ([x, y]) => ({ th: wrap(c.th + x / R0), t: c.t + y / shape.L });
  // Copies onto every other piece the face maps to.
  const maps = [];
  const done = new Set([fi]);
  maps.push((q) => q);
  for (const g of transforms(sym)) {
    const t = faceAt(net, shape, g.f(c));
    if (t < 0 || done.has(t)) continue;
    done.add(t);
    maps.push(g.f);
  }
  return addPaths(net, shape, segs.map(([a, b]) => [back(a), back(b)]), { snap: 0.5, maps, minArea: 0.1 * size * size, removeNew: true, over: false });
}

/**
 * A smooth curve through points (Catmull-Rom, in local millimetres round
 * the first), as points about `step` mm apart; closed joins the last point
 * back to the first.
 */
export function smoothPath(shape, pts, closed = false, step = 6) {
  const n = pts.length;
  if (n < 3) return pts.slice();
  const ref = pts[0], m = metric(shape, ref), R = Math.max(MIN_RADIUS, shape.radius(ref.th, ref.t));
  const P = pts.map((q) => m(q));
  const get = (i) => (closed ? P[(i + n) % n] : P[Math.max(0, Math.min(n - 1, i))]);
  const out = [];
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
    const k = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / step));
    for (let s = 0; s < k; s++) {
      const u = s / k, u2 = u * u, u3 = u2 * u;
      const f = (a, b, c, d) => 0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u2 + (3 * b - a - 3 * c + d) * u3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  if (!closed) out.push(P[n - 1]);
  const back = ([x, y]) => ({ th: wrap(ref.th + x / R), t: ref.t + y / shape.L });
  const res = out.map(back);
  // The ends stay exactly where they were, so they still snap.
  res[0] = { th: pts[0].th, t: pts[0].t };
  if (!closed) res[res.length - 1] = { th: pts[n - 1].th, t: pts[n - 1].t };
  return res;
}

// Saving --------------------------------------------------------------------------------

export function compactNet(net) {
  const r6 = (v) => Math.round(v * 1e6) / 1e6, r2 = (v) => Math.round(v * 100) / 100;
  return {
    nodes: net.nodes.map((n) => [r6(n.th), r6(n.t), n.rim, ...(n.d ? [r2(n.d)] : [])]),
    edges: net.edges.map((e) => (e.c ? [e.a, e.b, ...e.c.flat().map(r6)] : [e.a, e.b])),
    holes: net.holes.map((h) => [r6(h.th), r6(h.t)]),
    // Curves are lines with handles (older nets had them as runs of nodes).
    curves: 1,
  };
}

// Checks a saved network, dropping anything malformed. Null if unusable.
export function cleanNet(src) {
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!src || !Array.isArray(src.nodes) || !Array.isArray(src.edges)) return null;
  const nodes = src.nodes.filter((n) => Array.isArray(n) && num(n[0]) && num(n[1]) && n[1] >= 0 && n[1] <= 1).map((n) => {
    const rim = n[2] === 0 || n[2] === 1 ? n[2] : -1;
    return { th: wrap(n[0]), t: rim >= 0 ? rim : n[1], rim, ...(num(n[3]) && n[3] ? { d: Math.max(-50, Math.min(50, n[3])) } : {}) };
  });
  if (nodes.length !== src.nodes.length) return null;
  const edges = src.edges.filter((e) => Array.isArray(e) && Number.isInteger(e[0]) && Number.isInteger(e[1]) && e[0] !== e[1] && e[0] >= 0 && e[1] >= 0 && e[0] < nodes.length && e[1] < nodes.length).map(([a, b, ...c]) => {
    // Handles: four numbers, each well within a turn round and the profile.
    const ok = c.length === 4 && c.every((v) => num(v) && Math.abs(v) < 4);
    return ok ? { a, b, c: [[c[0], c[1]], [c[2], c[3]]] } : { a, b };
  });
  const holes = Array.isArray(src.holes) ? src.holes.filter((h) => Array.isArray(h) && num(h[0]) && num(h[1])).map(([th, t]) => ({ th: wrap(th), t })) : [];
  const out = finish({ ...work({ nodes, edges, holes }) });
  if (src.curves === 1) out.curves = 1;
  return out;
}

// The edits above, on lines with curves: each on the lines as worked out,
// turned back into curves after.
const wrapped = (fn) => (net, shape, ...rest) => viaFlat(net, shape, (f) => fn(f, shape, ...rest));
const mendC = wrapped(mend), addLinesC = wrapped(addLines), addPathsC = wrapped(addPaths), tidyC = wrapped(tidy);
const mergeFacesC = wrapped(mergeFaces);
const setHoleC = wrapped(setHole), stampOutlineC = wrapped(stampOutline), eraseAtC = wrapped(eraseAt), fillFaceC = wrapped(fillFace);
const mendMirrorSliversC = wrapped(mendMirrorSlivers);
/**
 * A net saved before curves were kept as lines: its curves (runs of nodes
 * between two lines, nearly straight through, off the rims, as they were
 * drawn) made into curves.
 */
/** Nodes at the loose end of a line (not on a rim). */
export function looseEnds(net) {
  const A = adjacency(net);
  return net.nodes.map((q, i) => i).filter((i) => A[i].length === 1 && net.nodes[i].rim < 0);
}
/** Finished for cutting: loose lines are taken away, back to where they meet others. */
export function finishLines(net, shape) {
  return viaFlat(net, shape, (f) => { const w = work(f); prune(w, true); return finish(w); });
}
/** Whether every line is joined to every other (through other lines). */
export function connected(net) {
  const A = adjacency(net), seen = new Uint8Array(net.nodes.length);
  const start = A.findIndex((l) => l.length);
  if (start < 0) return true;
  const st = [start];
  seen[start] = 1;
  while (st.length) { const x = st.pop(); for (const k of A[x]) { const y = other(net.edges[k], x); if (!seen[y]) { seen[y] = 1; st.push(y); } } }
  return A.every((l, i) => !l.length || seen[i]);
}

export function legacyCurves(net, shape) { return collapse(markCurves(net, shape), shape); }
export {
  mendC as mend, addLinesC as addLines, addPathsC as addPaths, tidyC as tidy, mergeFacesC as mergeFaces,
  setHoleC as setHole, stampOutlineC as stampOutline, eraseAtC as eraseAt, fillFaceC as fillFace,
  mendMirrorSliversC as mendMirrorSlivers,
};
