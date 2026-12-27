// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Lead lines: the network of nodes and lines the pieces are cut from.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, buildShape, cleanProfile, regularPolygon, wrap } from '../../tools/lamp-panels/shape.js';
import * as N from '../../tools/lamp-panels/net.js';
import { solveNet } from '../../tools/lamp-panels/solve.js';
import { layoutNet, netFromDesign } from '../../tools/lamp-panels/convert.js';
import { compute } from '../../tools/lamp-panels/compute.js';
import { angles, buildPattern } from '../../tools/lamp-panels/pattern.js';
import * as E from '../../tools/lamp-panels/edit.js';

const SIZE = 45;
const SYM = { n: 6, mirror: true };
const opts = { sym: SYM, size: SIZE };
const GLASS = { thickness: 3, gap: 1, ref: 'inner', round: 4, fit: 1.5 };

const cache = new Map();
function start(preset = 'dome', kind = 'rows') {
  const k = `${preset}/${kind}`;
  if (!cache.has(k)) {
    const profile = cleanProfile(PRESETS[preset]), shape = cache.get(preset)?.shape || buildShape(profile);
    const net = layoutNet(shape, profile, kind, opts);
    if (!cache.has(preset)) {
      shape.band = N.faces(net, shape).reduce((x, f) => x + f.area, 0);
      cache.set(preset, { shape });
    }
    cache.set(k, { profile, shape, net });
  }
  return cache.get(k);
}

// Lines that cross each other (not at a shared node).
function crossings(net, shape) {
  const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  let n = 0;
  net.edges.forEach((e, k) => {
    const m = N.metric(shape, net.nodes[e.a]), [P, Q] = m.seg(net.nodes[e.a], net.nodes[e.b]);
    net.edges.forEach((f, j) => {
      if (j <= k || f.a === e.a || f.a === e.b || f.b === e.a || f.b === e.b) return;
      const [a, b] = m.seg(net.nodes[f.a], net.nodes[f.b]);
      if (o(P, Q, a) * o(P, Q, b) < -1e-9 && o(a, b, P) * o(a, b, Q) < -1e-9) n++;
    });
  });
  return n;
}
// A sound network: no crossings, no loose ends, no repeated lines, and the
// pieces cover the shade between the rims exactly once.
function checkSound(net, shape, label = '') {
  assert.equal(crossings(net, shape), 0, `${label}: lines cross`);
  const deg = net.nodes.map(() => 0), seen = new Set();
  for (const e of net.edges) {
    deg[e.a]++; deg[e.b]++;
    const k = e.a < e.b ? `${e.a},${e.b}` : `${e.b},${e.a}`;
    assert.ok(!seen.has(k), `${label}: a line twice`);
    seen.add(k);
  }
  net.nodes.forEach((q, i) => { if (q.rim < 0) assert.ok(deg[i] >= 2, `${label}: a loose end`); });
  const F = N.faces(net, shape), area = F.reduce((a, f) => a + f.area, 0);
  // The same area as the plain layout on this shade (holes included).
  const band = bandArea(shape);
  assert.ok(Math.abs(area - band) / band < 0.015, `${label}: pieces cover ${area.toFixed(0)} of ${band.toFixed(0)} mm²`);
  for (const f of F) assert.equal(new Set(f.v).size, f.v.length, `${label}: a piece runs through a node twice`);
}
// What a layout of the same shade covers.
const bandArea = (shape) => shape.band;
// Every node's copies are nodes too.
function checkSymmetric(net, label) {
  for (const q of net.nodes) for (const g of N.transforms(SYM)) assert.ok(N.nodeAt(net, g.f(q), 1e-6) >= 0, `${label}: copies differ`);
}
const pieces = (net, shape) => N.faces(net, shape).length;

test('every layout on every preset gives sound lines and nearly flat pieces', () => {
  for (const preset of Object.keys(PRESETS)) {
    for (const kind of ['rows', 'organic']) {
      const { shape, net } = start(preset, kind);
      checkSound(net, shape, `${preset} ${kind}`);
      assert.ok(pieces(net, shape) > 20);
      const m = solveNet(net, shape);
      assert.ok(m.maxDev < 3, `${preset} ${kind}: ${m.maxDev.toFixed(2)} mm out of flat`);
    }
  }
  assert.ok(solveNet(start().net, start().shape).maxDev < 0.5, 'a dome in rows is flat');
});

test('the 3D result is the same every time, and a small move gives a small change', () => {
  const { shape, net } = start();
  const a = solveNet(net, shape), b = solveNet(net, shape);
  assert.deepEqual([...a.verts], [...b.verts]);
  const i = net.nodes.findIndex((q) => q.rim < 0 && q.t > 0.4);
  const moved = N.moveNodes(net, shape, [[i, { th: net.nodes[i].th + 0.002, t: net.nodes[i].t }]]);
  assert.equal(moved.f, 1);
  const c = solveNet(moved.net, shape);
  let most = 0;
  for (let k = 0; k < a.verts.length; k++) most = Math.max(most, Math.abs(a.verts[k] - c.verts[k]));
  assert.ok(most < 2, `moved ${most.toFixed(2)} mm`);
});

// The drag benchmark: random drags, near and far, of nodes, lines and
// pieces with their copies, never change which pieces there are and never
// leave lines crossing or pieces with needle corners.
test('dragging never changes the pieces or makes bad ones', () => {
  for (const preset of ['dome', 'drum', 'bell']) {
    const { shape } = start(preset, 'organic');
    let net = start(preset, 'organic').net;
    const before = pieces(net, shape);
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let step = 0; step < 40; step++) {
      const i = Math.floor(rnd() * net.nodes.length), q = net.nodes[i];
      const far = step % 4 === 0 ? 0.3 : 0.05;
      const target = { th: wrap(q.th + (rnd() - 0.5) * far), t: q.t + (rnd() - 0.5) * far };
      const moves = new Map();
      for (const [j, p] of N.dragTargets(net, i, target, SYM)) moves.set(j, p);
      net = N.moveNodes(net, shape, [...moves]).net;
      assert.equal(pieces(net, shape), before, `${preset}: pieces changed at step ${step}`);
    }
    checkSound(net, shape, `${preset} after dragging`);
    const m = solveNet(net, shape);
    assert.equal(m.faces.length, before);
    // No needle points or tight inside corners where there were none.
    const bad = (n) => compute({ shape: PRESETS[preset], net: n }, { glass: GLASS }).pattern.pieces.filter((p) => p.warn.includes('corner') || angles(p.cut || p.ref).some((a) => a < 25)).length;
    // (One place and its copies may just cross the line, either way.)
    assert.ok(bad(net) <= bad(start(preset, 'organic').net) + 12, `${preset}: ${bad(net)} pieces with bad corners`);
  }
});

test('a drawn curve is one line, and its nodes move with it', () => {
  const { shape, net } = start();
  // A gentle arc drawn across a piece, from one line to another, as the pen
  // draws it: points along it marked cv.
  const fi = N.faceAt(net, shape, { th: 0.3, t: 0.5 }), p = N.insidePoint(net, shape, fi), R = shape.radius(p.th, p.t);
  const arc = Array.from({ length: 41 }, (_, k) => { const x = (k - 20) * 2; return { th: wrap(p.th + x / R), t: p.t + (0.002 * x * x - 0.8) / shape.L, ...(k > 0 && k < 40 ? { cv: 1 } : {}) }; });
  const curved = N.addLines(net, shape, arc, { sym: SYM, snap: 0.5, endSnap: 30 });
  assert.ok(pieces(curved, shape) > pieces(net, shape), 'the arc splits the piece');
  // No points along it are kept: it's lines with handles.
  assert.ok(curved.nodes.every((q) => !q.cv));
  assert.ok(curved.edges.filter((e) => e.c).length >= 12, 'the arc and its copies are curves');
  assert.ok(curved.nodes.length < net.nodes.length + 4 * 12, 'just their ends are nodes');
  checkSound(curved, shape, 'drawn curve');
  // An end of the curve moves, and the curve comes along.
  const A = N.adjacency(curved), k = curved.edges.findIndex((e) => e.c && A[e.b].length >= 3), e = curved.edges[k], q = curved.nodes[e.b];
  // (Some ways a corner gets too wide; straight lines stop there too.)
  const straight = { ...curved, edges: curved.edges.map(({ c, ...x }) => x) };
  let free = 0;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const to = (n) => N.moveNodes(n, shape, N.dragTargets(n, e.b, { th: wrap(q.th + dx / R), t: q.t + dy / shape.L }, SYM));
    const { f, net: moved } = to(curved), g = to(straight).f;
    assert.ok(f > g - 0.1, `moved ${f.toFixed(2)} of the way (${dx}, ${dy}), straight ${g.toFixed(2)}`);
    if (f < 0.9) continue;
    free++;
    assert.deepEqual(moved.edges[k].c, e.c, 'its handles stay as they were, so it keeps its shape');
    checkSound(moved, shape, 'curve end move');
  }
  assert.ok(free >= 2, 'it moves most ways');
});

test('a move stops short where lines would cross', () => {
  const { shape, net } = start();
  const i = net.nodes.findIndex((q) => q.rim < 0 && q.t > 0.4 && q.t < 0.6);
  // Far across the lamp: through many lines.
  const r = N.moveNodes(net, shape, [[i, { th: net.nodes[i].th + 1.2, t: net.nodes[i].t }]]);
  assert.ok(r.f < 0.5, `got ${r.f} of the way`);
  assert.equal(crossings(r.net, shape), 0);
  assert.equal(pieces(r.net, shape), pieces(net, shape));
});

test('a node held up can always go straight back to where the drag started', () => {
  const { shape, net } = start();
  const i = net.nodes.findIndex((q) => q.rim < 0 && q.t > 0.4 && q.t < 0.6);
  const s = net.nodes[i];
  // Pushed into a limit, then a step back towards the start: from where it
  // stopped that can be blocked, but from the start it never is.
  const far = N.moveNodes(net, shape, [[i, { th: s.th + 0.3, t: s.t + 0.12 }]]);
  assert.ok(far.f < 1 && far.f > 0);
  const home = N.moveNodes(net, shape, [[i, { th: s.th, t: s.t }]]);
  assert.equal(home.f, 1);
  const back = N.moveNodes(far.net, shape, [[i, { th: s.th, t: s.t }]]);
  assert.ok(back.f > 0, 'and from where it stopped, back home');
  assert.equal(crossings(far.net, shape), 0);
});

test('a shape that narrows fast (an egg) has every piece, and pieces add up to the shade', () => {
  for (const pts of [[[40, 260], [120, 230], [165, 150], [150, 70], [100, 20], [50, 0]], PRESETS.tulip.pts, PRESETS.dome.pts]) {
    const profile = cleanProfile({ pts }), shape = buildShape(profile);
    const net = layoutNet(shape, profile, 'rows', opts);
    // Every node off the rims is a corner of some piece.
    const F = N.faces(net, shape), used = new Set(F.flatMap((f) => f.v));
    const lost = net.nodes.filter((q, i) => q.rim < 0 && !used.has(i)).length;
    assert.equal(lost, 0, `${lost} nodes with no piece`);
    let surface = 0;
    for (let i = 0; i < 4000; i++) surface += shape.rAt((i + 0.5) / 4000) * 2 * Math.PI * (shape.L / 4000);
    const area = F.reduce((a, f) => a + f.area, 0);
    assert.ok(Math.abs(area - surface) / surface < 0.002, `pieces ${area.toFixed(0)} mm², shade ${surface.toFixed(0)}`);
    assert.ok(F.every((f) => f.area > 0));
  }
});

test('curving a line never adds or takes away pieces; a line on a mirror line stays straight', () => {
  const { shape, net } = start();
  const n0 = pieces(net, shape);
  let onMirror = 0, curved = 0;
  net.edges.forEach((e, k) => {
    if (net.nodes[e.a].rim >= 0 && net.nodes[e.b].rim >= 0) return;
    const next = N.curveLines(net, shape, [k], SYM);
    assert.equal(pieces(next, shape), n0, `line ${k}`);
    if (N.onMirrorLine(net, k, SYM, shape)) { onMirror++; assert.equal(next, net, `line ${k} on a mirror line`); } else if (next !== net) curved++;
  });
  assert.ok(onMirror > 0 && curved > 0, `${onMirror} on mirror lines, ${curved} curved`);
});

test('a line drawn across pieces splits them, copies and all; a loose one is dropped', () => {
  const { shape, net } = start();
  const n0 = pieces(net, shape);
  const across = N.addLines(net, shape, [{ th: 0.15, t: 0.05 }, { th: 0.2, t: 0.95 }], { sym: SYM });
  checkSound(across, shape, 'line');
  checkSymmetric(across, 'line');
  assert.ok(pieces(across, shape) >= n0 + 24, `${pieces(across, shape)} from ${n0}`);
  // Starts and ends inside one piece: nothing changes.
  const F = N.faces(net, shape), c = N.insidePoint(net, shape, 10);
  const loose = N.addLines(net, shape, [c, { th: c.th + 0.001, t: c.t + 0.001 }], { sym: SYM });
  assert.equal(pieces(loose, shape), n0);
  assert.equal(loose.edges.length, net.edges.length);
  assert.ok(F.length);
});

test('a stamp becomes a piece of its own in every copy, and can be a hole', () => {
  const { shape, net } = start();
  const at = { th: 0.3, t: 0.5 }, R = shape.radius(at.th, at.t);
  const outline = regularPolygon(6, 50).map(([x, y]) => ({ th: wrap(at.th + x / R), t: at.t + y / shape.L }));
  const st = N.stampOutline(net, shape, outline, { sym: SYM, minArea: 0.06 * SIZE * SIZE });
  checkSound(st, shape, 'stamp');
  checkSymmetric(st, 'stamp');
  const f = N.faceAt(st, shape, at);
  assert.ok(f >= 0);
  assert.equal(N.faces(st, shape)[f].v.length >= 6, true);
  const hole = N.stampOutline(net, shape, outline, { sym: SYM, hole: true });
  assert.equal(N.holeFaces(hole, shape).size, 12, 'six turns, mirrored');
  assert.equal(solveNet(hole, shape).faces.length, pieces(hole, shape) - 12, 'holes have no glass');
  // And back to glass.
  const glass = N.setHole(hole, shape, N.faceAt(hole, shape, at), false, SYM);
  assert.equal(N.holeFaces(glass, shape).size, 0);
});

test('a curved outline drawn across a mirror line is one piece, the same in every copy', () => {
  const { shape, net } = start();
  // A circle of short straight steps, just off the mirror line at 30°.
  const c = { th: Math.PI / 6 + 0.06, t: 0.5 }, R = shape.radius(c.th, c.t);
  const outline = Array.from({ length: 48 }, (_, k) => {
    const a = (k * 2 * Math.PI) / 48;
    return { th: wrap(c.th + (28 * Math.cos(a)) / R), t: c.t + (28 * Math.sin(a)) / shape.L };
  });
  const st = N.stampOutline(net, shape, outline, { sym: SYM, snap: 1.5, attract: 2.7, minArea: 0.06 * SIZE * SIZE });
  checkSound(st, shape, 'curve');
  checkSymmetric(st, 'curve');
  const F = N.faces(st, shape), here = N.faceAt(st, shape, c);
  // Both sides of the mirror line are the same piece: the circle and its
  // mirror image, merged, and no line down the middle.
  assert.equal(N.faceAt(st, shape, { th: Math.PI / 6 - 0.06, t: 0.5 }), here, 'one piece across the mirror line');
  const areas = N.transforms(SYM).map((g) => F[N.faceAt(st, shape, g.f(c))].area);
  assert.ok(Math.max(...areas) - Math.min(...areas) < 1, `copies alike: ${areas.map((a) => a.toFixed(0)).join(' ')}`);
  assert.ok(areas[0] > Math.PI * 28 * 28, 'at least the circle');
  // No line too short to cut: every piece has its cut outline.
  const pat = buildPattern(solveNet(st, shape), GLASS);
  assert.ok(pat.pieces.every((p) => p.cut), 'every piece can be cut');
});

test('an outline wider than a mirror wedge drops only the line down its middle', () => {
  const { shape, net } = start();
  // Centred just off the mirror line at 0, reaching past the ones at ±30°.
  const c = { th: 0.03, t: 0.5 }, R = shape.radius(c.th, c.t), r = R * (Math.PI / 6) * 1.15;
  const outline = Array.from({ length: 64 }, (_, k) => {
    const a = (k * 2 * Math.PI) / 64;
    return { th: wrap(c.th + (r * Math.cos(a)) / R), t: c.t + (r * 0.4 * Math.sin(a)) / shape.L };
  });
  const st = N.stampOutline(net, shape, outline, { sym: SYM, snap: 1.5, attract: 2.7, minArea: 0.06 * SIZE * SIZE });
  checkSound(st, shape, 'wide');
  checkSymmetric(st, 'wide');
  assert.equal(N.faceAt(st, shape, { th: -0.03, t: 0.5 }), N.faceAt(st, shape, c), 'no line down the middle');
  assert.notEqual(N.faceAt(st, shape, { th: Math.PI / 6 - 0.03, t: 0.5 }), N.faceAt(st, shape, { th: Math.PI / 6 + 0.03, t: 0.5 }), 'the next mirror line stays');
});

test('nodes merge into one, copies and all, unless lines would cross', () => {
  const { shape, net } = start();
  // Two nodes joined by a line, away from the rims.
  const k = net.edges.findIndex((e) => [e.a, e.b].every((i) => net.nodes[i].rim < 0 && net.nodes[i].t > 0.3 && net.nodes[i].t < 0.7));
  const { a, b } = net.edges[k];
  const merged = N.mergeNodes(net, shape, [a, b], SYM);
  assert.notEqual(merged, net);
  checkSound(merged, shape, 'merge nodes');
  checkSymmetric(merged, 'merge nodes');
  assert.equal(merged.nodes.length, net.nodes.length - N.transforms(SYM).length);
  // Onto one of them: that node stays where it is.
  const off = net.edges.find((e) => [e.a, e.b].every((i) => net.nodes[i].rim < 0 && net.nodes[i].t > 0.3 && !N.onMirror(net.nodes[i], SYM)));
  const onto = N.mergeNodes(net, shape, [off.a, off.b], SYM, off.a);
  checkSymmetric(onto, 'merge onto a node');
  assert.ok(N.nodeAt(onto, net.nodes[off.a], 1e-6) >= 0 && N.nodeAt(onto, net.nodes[off.b], 1e-6) < 0);
  // Nodes on different rims never merge.
  const top = net.nodes.findIndex((q) => q.rim === 0), bottom = net.nodes.findIndex((q) => q.rim === 1);
  assert.equal(N.mergeNodes(net, shape, [top, bottom], SYM), net);
});

test('deleting a node joins its neighbours and keeps the pieces around it', () => {
  const { shape, net } = start();
  const deg = net.nodes.map(() => 0);
  for (const e of net.edges) { deg[e.a]++; deg[e.b]++; }
  const area = (n) => N.faces(n, shape).reduce((x, f) => x + f.area, 0);
  // A corner where three lines meet: it merges into a neighbour.
  const three = net.nodes.findIndex((q, i) => q.rim < 0 && deg[i] === 3 && q.t > 0.3 && q.t < 0.7);
  const a = N.dissolveNodes(net, shape, [three], SYM);
  assert.notEqual(a, net);
  checkSound(a, shape, 'dissolve');
  checkSymmetric(a, 'dissolve');
  assert.ok(N.nodeAt(a, net.nodes[three], 1e-6) < 0, 'the node is gone');
  assert.ok(pieces(a, shape) >= pieces(net, shape) - N.transforms(SYM).length, 'the pieces stay');
  // A node in the middle of a line: the line runs straight.
  const split = N.splitLines(net, shape, [net.edges.findIndex((e) => net.nodes[e.a].rim < 0 && net.nodes[e.b].rim < 0)], SYM);
  const mid = split.nodes.findIndex((q) => N.nodeAt(net, q, 1e-6) < 0);
  const b = N.dissolveNodes(split, shape, [mid], SYM);
  assert.equal(b.nodes.length, net.nodes.length);
  assert.equal(pieces(b, shape), pieces(net, shape));
  assert.ok(Math.abs(area(b) - area(net)) < 1e-3 * area(net));
  // A rim node merges along its rim.
  const rim = net.nodes.findIndex((q) => q.rim === 1);
  const c = N.dissolveNodes(net, shape, [rim], SYM);
  checkSound(c, shape, 'dissolve on the rim');
  assert.ok(c.nodes.every((q) => q.rim !== 1 || q.t === net.nodes[rim].t));
});

test('pieces next to each other merge into one, copies and all; apart they stay', () => {
  const { shape, net } = start();
  const F = N.faces(net, shape), side = new Map();
  F.forEach((f, fi) => f.he.forEach((h) => side.set(h, fi)));
  // Two pieces with a line between them, away from the rims.
  const k = net.edges.findIndex((e, j) => {
    const a = side.get(j * 2), b = side.get(j * 2 + 1);
    return a !== undefined && b !== undefined && a !== b && net.nodes[e.a].rim < 0 && net.nodes[e.b].rim < 0 && net.nodes[e.a].t > 0.3 && net.nodes[e.a].t < 0.7;
  });
  const a = side.get(k * 2), b = side.get(k * 2 + 1);
  const pa = N.insidePoint(net, shape, a), pb = N.insidePoint(net, shape, b);
  const merged = N.mergeFaces(net, shape, [a, b], SYM);
  checkSound(merged, shape, 'merge');
  checkSymmetric(merged, 'merge');
  assert.equal(N.faceAt(merged, shape, pa), N.faceAt(merged, shape, pb), 'one piece');
  assert.ok(pieces(merged, shape) < pieces(net, shape));
  // Pieces that don't touch don't merge.
  const far = N.faceAt(net, shape, { th: wrap(pa.th + 1), t: 0.2 });
  assert.equal(N.mergeFaces(net, shape, [a, far], SYM), net);
});

test('an open line snaps at its ends only, onto the lines it starts and ends on', () => {
  const { shape, net } = start();
  // A line across a piece whose ends stop 2 mm short of its sides.
  const fi = N.faceAt(net, shape, { th: 0.3, t: 0.5 }), f = N.faces(net, shape)[fi];
  const p = N.insidePoint(net, shape, fi), m = N.metric(shape, p), R = shape.radius(p.th, p.t);
  // Its widest span along th through p.
  const xs = f.v.map((v) => m(net.nodes[v])[0]);
  const lo = Math.min(...xs), hi = Math.max(...xs);
  const line = [lo * 0.6, 0, hi * 0.6].map((x) => ({ th: wrap(p.th + x / R), t: p.t }));
  const short = N.addLines(net, shape, line, { sym: SYM, snap: 0.5 });
  assert.equal(pieces(short, shape), pieces(net, shape), 'ends in the middle: dropped');
  const reach = Math.max(-lo, hi) * 0.5;
  const snapped = N.addLines(net, shape, line, { sym: SYM, snap: 0.5, endSnap: reach });
  assert.ok(pieces(snapped, shape) > pieces(net, shape), 'ends reach the sides');
  checkSound(snapped, shape, 'end snap');
});

test('filling a piece cuts it into smaller ones, the same every time, in every copy', () => {
  const { shape, net } = start();
  const at = { th: 0.3, t: 0.5 }, R = shape.radius(at.th, at.t);
  const big = N.stampOutline(net, shape, regularPolygon(6, 120).map(([x, y]) => ({ th: wrap(at.th + x / R), t: at.t + y / shape.L })), { sym: SYM });
  const fi = N.faceAt(big, shape, at), n0 = pieces(big, shape);
  const a = N.fillFace(big, shape, fi, 30, SYM), b = N.fillFace(big, shape, fi, 30, SYM);
  assert.deepEqual(N.compactNet(a), N.compactNet(b));
  checkSound(a, shape, 'fill');
  checkSymmetric(a, 'fill');
  // A piece on a mirror line fills mirror-alike.
  const across = N.eraseAt(net, shape, { th: 0, t: 0.5 }, 35, SYM);
  const mid = N.fillFace(across, shape, N.faceAt(across, shape, { th: 0, t: 0.5 }), 20, SYM);
  checkSound(mid, shape, 'fill on the mirror line');
  checkSymmetric(mid, 'fill on the mirror line');
  const added = pieces(a, shape) - n0;
  assert.ok(added >= 24 && added % 6 === 0, `${added} pieces added`);
  assert.equal(N.fillFace(big, shape, fi, 400, SYM), big, 'too big a size changes nothing');
});

test('a ring of lines cut off from the rest is joined back, so no part of the lamp is left blank', () => {
  const { shape, net } = start();
  // Erase all round near the top: the top rim is cut off from the rest.
  let ring = net;
  for (let th = 0; th < Math.PI / 3; th += 0.1) ring = N.eraseAt(ring, shape, { th, t: 0.15 }, 25, SYM);
  const area = (n) => N.faces(n, shape).reduce((x, f) => x + f.area, 0);
  assert.ok(area(ring) < bandArea(shape) * 0.9, 'the band under the rim is blank');
  const mended = N.mend(ring, shape, SYM);
  checkSound(mended, shape, 'mend');
  checkSymmetric(mended, 'mend');
  assert.equal(N.mend(mended, shape, SYM), mended, 'nothing more to join');
  assert.equal(N.mend(net, shape, SYM), net);
});

test('a piece fills with the number of pieces asked for, in every copy', () => {
  const { shape, net } = start();
  const at = { th: 0.3, t: 0.5 }, R = shape.radius(at.th, at.t);
  const big = N.stampOutline(net, shape, regularPolygon(6, 120).map(([x, y]) => ({ th: wrap(at.th + x / R), t: at.t + y / shape.L })), { sym: SYM });
  const fi = N.faceAt(big, shape, at), n0 = pieces(big, shape);
  const copies = new Set(N.transforms(SYM).map((g) => N.faceAt(big, shape, g.f(at)))).size;
  for (const k of [2, 5, 9]) {
    const out = N.fillFace(big, shape, fi, SIZE, SYM, k);
    checkSound(out, shape, `fill ${k}`);
    assert.equal((pieces(out, shape) - n0) / copies + 1, k, `${k} pieces`);
  }
});

test('lines and nodes can be taken away; the rims stay', () => {
  const { shape, net } = start();
  const n0 = pieces(net, shape);
  const inner = net.edges.findIndex((e) => net.nodes[e.a].rim < 0 && net.nodes[e.b].rim < 0);
  const less = N.removeLines(net, shape, [inner], SYM);
  checkSound(less, shape, 'remove line');
  assert.ok(pieces(less, shape) < n0);
  const node = net.nodes.findIndex((q) => q.rim < 0 && q.t > 0.5);
  const fewer = N.removeNodes(net, shape, [node], SYM);
  checkSound(fewer, shape, 'remove node');
  const rim = net.edges.findIndex((e) => net.nodes[e.a].rim === 0 && net.nodes[e.b].rim === 0);
  assert.equal(N.removeLines(net, shape, [rim], SYM).edges.length, net.edges.length, 'a rim line stays');
  const erased = N.eraseAt(net, shape, { th: 0.3, t: 0.5 }, 20, SYM);
  checkSound(erased, shape, 'erase');
  checkSymmetric(erased, 'erase');
  assert.ok(pieces(erased, shape) < n0);
});

test('a line can be split and curved, copies and all, and evened out', () => {
  const { shape, net } = start();
  const k = net.edges.findIndex((e) => net.nodes[e.a].rim < 0 && net.nodes[e.b].rim < 0 && net.nodes[e.a].t > 0.4);
  const split = N.splitLines(net, shape, [k], SYM);
  assert.ok(split.nodes.length >= net.nodes.length + 6);
  checkSound(split, shape, 'split');
  const curved = N.curveLines(net, shape, [k], SYM, 0.08);
  assert.equal(curved.nodes.length, net.nodes.length, 'a curve adds no nodes');
  assert.equal(curved.edges.filter((e) => e.c).length, 12, 'the line and its copies are curves');
  assert.equal(pieces(curved, shape), pieces(net, shape), 'curving keeps the pieces');
  checkSound(curved, shape, 'curve');
  const relaxed = N.relax(curved, shape, null, SYM);
  checkSound(relaxed, shape, 'relax');
  assert.equal(pieces(relaxed, shape), pieces(curved, shape));
});

test('a smooth path passes through its points', () => {
  const { shape } = start();
  const pts = [{ th: 0.1, t: 0.2 }, { th: 0.3, t: 0.4 }, { th: 0.2, t: 0.7 }];
  const P = N.smoothPath(shape, pts, false, 4);
  assert.ok(P.length > 10);
  assert.deepEqual(P[0], pts[0]);
  assert.deepEqual(P[P.length - 1], pts[2]);
  assert.ok(P.some((q) => Math.abs(q.th - 0.3) < 0.01 && Math.abs(q.t - 0.4) < 0.01), 'through the middle point');
});

test('saved lines are rounded, checked, and come back the same', () => {
  const { shape, net } = start();
  const pushed = { ...net, nodes: net.nodes.map((q, i) => (i === 5 ? { ...q, d: 2.5 } : q)) };
  const back = N.cleanNet(JSON.parse(JSON.stringify(N.compactNet(pushed))));
  assert.equal(back.nodes.length, net.nodes.length);
  assert.equal(back.edges.length, net.edges.length);
  assert.equal(back.nodes[5].d, 2.5);
  assert.equal(pieces(back, shape), pieces(net, shape));
  assert.equal(N.cleanNet(null), null);
  assert.equal(N.cleanNet({ nodes: [[0, 2, -1]], edges: [] }), null, 'a node off the shade');
  assert.equal(N.cleanNet({ nodes: [[0, 0.5, -1], [1, 0.5, -1]], edges: [[0, 7]] }).edges.length, 0, 'a line to nowhere goes');
});

test('designs saved before lead lines turn into sound lines', () => {
  const { shape } = start();
  let d = { shape: PRESETS.dome, panels: [], seeds: [] };
  d = E.stamp(d, shape, { th: 0.18, t: 0.55, poly: regularPolygon(8, 50) }, opts);
  d = E.stamp(d, shape, { th: 0.25, t: 0.75, poly: regularPolygon(5, 40), hole: true }, opts);
  d = E.fill(d, shape, opts);
  const net = netFromDesign(E.compact(d), shape, opts);
  checkSound(net, shape, 'converted');
  assert.equal(N.holeFaces(net, shape).size, 12, 'the holes come along');
  const out = compute({ shape: PRESETS.dome, net }, { size: SIZE, sym: SYM, glass: GLASS });
  assert.ok(out.pattern.totals.flat < 2, `${out.pattern.totals.flat.toFixed(2)} mm out of flat`);
});

// No glass is cut in a hole or in the blank round panels drawn on a bare
// shade, so their corners don't stop a node moving: before, the blank's
// wide corner at a drawn panel's tip locked every node of the panel.
test('corners of blanks and holes do not stop a drag', () => {
  const { shape } = start();
  const tri = [{ th: 1.0, t: 0.35 }, { th: 1.3, t: 0.35 }, { th: 1.15, t: 0.6 }];
  const net = N.stampOutline(N.emptyNet(), shape, tri, { snap: 1.5 });
  assert.equal(N.faces(net, shape).length, 1);
  net.nodes.forEach((n, i) => {
    for (const [dth, dt] of [[0, 0.05], [0, -0.03], [0.05, 0], [-0.05, 0]]) {
      assert.ok(N.moveNodes(net, shape, [[i, { th: n.th + dth, t: n.t + dt }]]).f > 0.5, `node ${i} moves by ${dth}, ${dt}`);
    }
  });
  // A node pushed into a hole goes further than into glass.
  const { net: rows } = start('dome', 'rows');
  const F = N.faces(rows, shape);
  const fi = F.findIndex((f) => f.v.some((v) => rows.nodes[v].rim < 0 && rows.nodes[v].t > 0.3 && rows.nodes[v].t < 0.7));
  const i = F[fi].v.find((v) => rows.nodes[v].rim < 0 && rows.nodes[v].t > 0.3 && rows.nodes[v].t < 0.7);
  const c = N.insidePoint(rows, shape, fi), n = rows.nodes[i];
  const q = { th: n.th + (c.th - n.th) * 1.6, t: n.t + (c.t - n.t) * 1.6 };
  const glass = N.moveNodes(rows, shape, [[i, q]]).f, hole = N.moveNodes(N.setHole(rows, shape, fi, true, {}), shape, [[i, q]]).f;
  assert.ok(hole > glass, `into a hole ${hole} > into glass ${glass}`);
});

// Curves: lines with handles; their points are worked out, not kept.
test('a curve is worked out into points for pieces and checks, and comes back exactly', () => {
  const { shape, net } = start('dome', 'rows');
  const k = net.edges.findIndex((e) => net.nodes[e.a].rim < 0 && net.nodes[e.b].rim < 0);
  const c = N.curveLines(net, shape, [k], SYM, 0.08);
  const F = N.flat(c, shape);
  assert.equal(F.real, c.nodes.length);
  assert.ok(F.nodes.length > c.nodes.length, 'points along the curves');
  assert.ok(F.nodes.slice(F.real).every((q) => q.cv), 'marked as points, after the nodes');
  assert.equal(N.faces(c, shape).length, N.faces(net, shape).length);
  const pts = N.curvePoints(c, shape, k);
  assert.deepEqual(pts[0], { th: c.nodes[c.edges[k].a].th, t: c.nodes[c.edges[k].a].t });
  // Turned back into curves: the same lines and handles.
  const back = N.collapse(F, shape);
  assert.equal(back.edges.length, c.edges.length);
  // (Each by where its ends are, its handles from its first end.)
  const curves = (n) => n.edges.filter((e) => e.c).map((e) => {
    const a = n.nodes[e.a], b = n.nodes[e.b], fwd = a.th < b.th || (a.th === b.th && a.t < b.t);
    return JSON.stringify(fwd ? [a.th, a.t, b.th, b.t, e.c] : [b.th, b.t, a.th, a.t, [e.c[1], e.c[0]]]);
  }).sort();
  assert.deepEqual(curves(back), curves(c));
  // Bending where grabbed: the grabbed point follows exactly.
  const fr = N.curveFrame(c, shape, k), C = N.bendAt(fr.C, 0.5, [3, 0]), a = N.bezAt(fr.C, 0.5), b = N.bezAt(C, 0.5);
  assert.ok(Math.abs(b[0] - a[0] - 3) < 1e-9 && Math.abs(b[1] - a[1]) < 1e-9);
  const bent = N.setCurve(c, shape, k, fr.handles(C), SYM);
  assert.ok(bent.f > 0.5);
  assert.equal(bent.net.nodes.length, c.nodes.length, 'ends stay, nothing added');
  checkSymmetric(bent.net, 'bend');
  // Straight again.
  const st = N.setCurve(c, shape, k, null, SYM);
  assert.equal(st.f, 1);
  assert.equal(st.net.edges.filter((e) => e.c).length, 0);
});

test('a curve splits, keeps its shape when an end goes, and saves', () => {
  const { shape, net } = start('dome', 'rows');
  const k = net.edges.findIndex((e) => net.nodes[e.a].rim < 0 && net.nodes[e.b].rim < 0 && net.nodes[e.a].t > 0.4);
  const c = N.curveLines(net, shape, [k], SYM, 0.08), e = c.edges[k];
  // Split at its middle: two curves through the same points.
  const mid = N.curvePoints(c, shape, k, 2)[1];
  const s = N.splitLines(c, shape, [k], SYM);
  assert.equal(s.nodes.length, c.nodes.length + 12);
  assert.equal(s.edges.filter((x) => x.c).length, 24);
  assert.ok(N.nodeAt(s, mid, 1e-9) >= 0, 'the new node on the curve');
  checkSound(s, shape, 'split curve');
  // Deleting an end joins it to its nearest neighbour, and the curve goes
  // with it, whole: no point along it turns into a node.
  for (const end of [e.a, e.b]) {
    const d = N.dissolveNodes(c, shape, [end], SYM);
    assert.equal(d.nodes.length, c.nodes.length - 12, 'the node and its copies go');
    // (Merged into a neighbour, or with its mirror copy between the two.)
    const along = N.curvePoints(c, shape, k).slice(1, -1);
    assert.ok(d.nodes.every((q) => along.every((p) => Math.hypot(q.th - p.th, q.t - p.t) > 1e-4)), 'no point along the curve became a node');
    assert.ok([0, 12].includes(d.edges.filter((x) => x.c).length), 'the curves go whole or stay whole');
    checkSound(d, shape, 'end deleted');
  }
  // A node between two curves goes, and one curve runs through.
  const m = N.dissolveNodes(s, shape, [N.nodeAt(s, mid, 1e-9)], SYM);
  assert.equal(m.nodes.length, c.nodes.length);
  assert.equal(m.edges.filter((x) => x.c).length, 12);
  // Saved and read back.
  const back = N.cleanNet(JSON.parse(JSON.stringify(N.compactNet(c))));
  assert.equal(back.curves, 1);
  assert.equal(back.edges.filter((x) => x.c).length, 12);
});

test('nets saved before curves were lines get their curves back', () => {
  const { shape } = start();
  const pts = Array.from({ length: 9 }, (_, k) => ({ th: 1 + k * 0.04, t: 0.5 + 0.03 * Math.sin((k / 8) * Math.PI), ...(k > 0 && k < 8 ? { cv: 1 } : {}) }));
  const out = N.stampOutline(N.emptyNet(), shape, [...pts, { th: 1.16, t: 0.3 }], { snap: 0.5 });
  assert.ok(out.edges.some((e) => e.c), 'the drawn curve is a curve');
  // As an older version kept it: a run of nodes.
  const F = N.flat(out, shape), old = { ...F, nodes: F.nodes.map(({ cv, ...n }) => n) };
  assert.equal(old.edges.filter((e) => e.c).length, 0);
  const again = N.legacyCurves(old, shape);
  assert.ok(again.edges.some((e) => e.c), 'made a curve again');
  assert.equal(again.nodes.length, out.nodes.length);
});

// Filling a narrow gap between two panels with a closed outline, drawn as
// half a shape against a mirror line: the piece has a sharp tip, and was
// taken for a sliver and merged into a panel, so the shape was lost.
test('an outline filling a narrow gap stays, sharp tip and all', () => {
  const { shape } = start();
  const W = (th) => (th + 2 * Math.PI) % (2 * Math.PI);
  const edge = [[0, 0.3], [-0.03, 0.45], [-0.06, 0.55], [-0.08, 0.6], [-0.12, 0.7]];
  const panel = [...edge, [-0.3, 0.7], [-0.3, 0.3]].map(([th, t]) => ({ th: W(th), t }));
  const net = N.stampOutline(N.emptyNet(), shape, panel, { sym: SYM, snap: 1.5 });
  const fill = [...edge, [0, 0.7]].map(([th, t]) => ({ th: W(th), t }));
  const out = N.stampOutline(net, shape, fill, { sym: SYM, snap: 1.5, attract: 2.7, minArea: 20 });
  assert.equal(N.faces(out, shape).length, N.faces(net, shape).length + 6, 'a new piece in each gap, the panels as they were');
});

// A line along a mirror line, a little off it between its ends: it and its
// mirror copy made a sliver too thin to cut, a dark wedge along the joint.
test('a line along a mirror line makes no sliver, and old slivers close up', () => {
  const { shape } = start();
  const W = (th) => (th + 2 * Math.PI) % (2 * Math.PI);
  const net = N.stampOutline(N.emptyNet(), shape, [[-0.25, 0.2], [0.25, 0.2], [0.25, 0.8], [-0.25, 0.8]].map(([th, t]) => ({ th: W(th), t })), { sym: SYM, snap: 1.5 });
  const line = Array.from({ length: 9 }, (_, k) => ({ th: W(k === 0 || k === 8 ? 0 : 0.012 * Math.sin((k / 8) * Math.PI)), t: 0.2 + 0.6 * (k / 8), ...(k > 0 && k < 8 ? { cv: 1 } : {}) }));
  const n = N.faces(net, shape).length;
  const raw = N.addLines(net, shape, line, { sym: SYM, snap: 1.5 });
  assert.equal(N.faces(raw, shape).length, 3 * n, 'drawn as is: a sliver between each line and its copy');
  assert.equal(N.faces(N.mendMirrorSlivers(raw, shape, SYM), shape).length, 2 * n, 'closed up');
  assert.equal(N.faces(N.addLines(net, shape, N.alongMirrors(line, shape, SYM), { sym: SYM, snap: 1.5 }), shape).length, 2 * n, 'put on the mirror line');
  // A leaf across the mirror line, well wide of it, stays as drawn.
  const leaf = line.map((q, k) => (k === 0 || k === 8 ? q : { ...q, th: W(0.08 * Math.sin((k / 8) * Math.PI)) }));
  assert.deepEqual(N.alongMirrors(leaf, shape, SYM), leaf);
});

test('drawing freely keeps loose lines out of the pieces, and finishing takes them away', () => {
  const { shape, net } = start();
  const fi = N.faceAt(net, shape, { th: 0.3, t: 0.5 }), p = N.insidePoint(net, shape, fi), R = shape.radius(p.th, p.t);
  // From a line into the middle of a piece, and stopping there.
  const F0 = N.faces(net, shape), f = F0[fi], a = net.nodes[f.v[0]];
  const line = Array.from({ length: 6 }, (_, k) => ({ th: wrap(a.th + (wrap(p.th - a.th + Math.PI) - Math.PI) * (k / 5)), t: a.t + (p.t - a.t) * (k / 5) }));
  N.setFree(true);
  let drawn;
  try { drawn = N.addLines(net, shape, line, { sym: SYM, snap: 0.5 }); } finally { N.setFree(false); }
  const loose = N.looseEnds(drawn);
  assert.equal(loose.length, 12, 'one loose end per copy');
  assert.equal(pieces(drawn, shape), pieces(net, shape), 'the pieces stay as they were');
  // No piece outline runs out along a loose line and back.
  for (const g of N.faces(drawn, shape)) for (let k = 0; k < g.he.length; k++) assert.notEqual(g.he[k] >> 1, g.he[(k + 1) % g.he.length] >> 1);
  const done = N.finishLines(drawn, shape);
  assert.equal(N.looseEnds(done).length, 0);
  assert.equal(pieces(done, shape), pieces(net, shape));
});

test('a lamp with nothing but its rims is left as it is', () => {
  const { shape } = start();
  const n = 12, nodes = [], edges = [];
  for (const rim of [0, 1]) {
    for (let i = 0; i < n; i++) nodes.push({ th: (i * 2 * Math.PI) / n, t: rim, rim });
    for (let i = 0; i < n; i++) edges.push({ a: rim * n + i, b: rim * n + ((i + 1) % n) });
  }
  const blank = { nodes, edges, holes: [] };
  assert.equal(N.mend(blank, shape, SYM), blank);
  assert.equal(N.connected(blank), false);
  assert.equal(pieces(blank, shape), 0);
});

test('a node is made smooth or a corner, with its copies', () => {
  const { shape, net } = start();
  const k0 = net.edges.findIndex((e) => net.nodes[e.a].rim < 0 && net.nodes[e.b].rim < 0);
  const split = N.splitLines(net, shape, [k0], SYM), A = N.adjacency(split);
  const i = split.nodes.findIndex((q, j) => A[j].length === 2 && q.rim < 0 && !net.nodes.some((o) => o.th === q.th && o.t === q.t));
  const bent = N.curveLines(split, shape, [N.nodeHandles(split, i)[0].k], SYM, 0.1);
  const angle = (n) => {
    const q = n.nodes[i], Rn = shape.radius(q.th, q.t), [a, b] = N.nodeHandles(n, i).map((h) => [h.v[0] * Rn, h.v[1] * shape.L]);
    return Math.acos(Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1]) / (Math.hypot(...a) * Math.hypot(...b))))) * 180 / Math.PI;
  };
  assert.ok(angle(bent) < 175, `bent: ${angle(bent).toFixed(1)}°`);
  const sm = N.setNodeKind(bent, shape, i, false, SYM);
  assert.equal(sm.f, 1);
  assert.ok(angle(sm.net) > 179.5, `smooth: ${angle(sm.net).toFixed(1)}°`);
  assert.equal(sm.net.edges.filter((e) => e.c).length, 24, 'both lines at it are curves, and so at its copies');
  checkSound(sm.net, shape, 'smooth node');
  const co = N.setNodeKind(sm.net, shape, i, true, SYM);
  assert.equal(co.f, 1);
  assert.ok(angle(co.net) < 179.5, 'a corner again');
  checkSound(co.net, shape, 'corner node');
});
