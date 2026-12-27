// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// SVG drawings on the lamp, and filling round a drawing with pieces.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, buildShape, cleanProfile, shapeArea, dist } from '../../tools/lamp-panels/shape.js';
import * as N from '../../tools/lamp-panels/net.js';
import { readSvg, sizeLines, paperAt, layLines, copyMaps, turned } from '../../tools/lamp-panels/place.js';
import { fillGaps, coverage, isBlank } from '../../tools/lamp-panels/panelize.js';
import { compute } from '../../tools/lamp-panels/compute.js';

const el = (localName, attrs = {}, children = [], m = null) => ({ localName, children, m, getAttribute: (k) => attrs[k] ?? null });
const read = (children, attrs = {}, byId) => readSvg(el('svg', attrs, children), { matrixOf: (e) => e.m, byId });
const profile = cleanProfile(PRESETS.dome), shape = buildShape(profile);
const GLASS = { thickness: 3, gap: 1, ref: 'inner', round: 4, fit: 1.5 };
function blank() {
  const n = 24, nodes = [], edges = [];
  for (const rim of [0, 1]) for (let i = 0; i < n; i++) { nodes.push({ th: (i * 2 * Math.PI) / n, t: rim, rim }); edges.push({ a: rim * n + i, b: rim * n + ((i + 1) % n) }); }
  return { nodes, edges, holes: [] };
}
const free = (fn) => { N.setFree(true); try { return fn(); } finally { N.setFree(false); } };
const put = (net, drawing, at, scale, o = {}) => free(() => N.addPaths(net, shape, layLines(shape, sizeLines(drawing, scale), at, o.turn, o.flip), {
  maps: copyMaps(o.copies || 'one', at, N.transforms({ n: 6, mirror: true })).maps, snap: 1, endSnap: 2,
}));
const area = (net) => N.faces(net, shape).reduce((a, f) => a + f.area, 0);
const CIRCLE = read([el('circle', { cx: 5, cy: 5, r: 5 })]);

test('reads lines from shapes, groups, transforms and use; leaves out hidden shapes, the page and copies', () => {
  const sq = el('rect', { x: 0, y: 0, width: 10, height: 10 });
  const d = read([
    el('rect', { width: 100, height: 100, fill: 'white' }),
    el('g', {}, [sq, el('rect', { x: 0, y: 0, width: 10, height: 10 })], [2, 0, 0, 2, 10, 10]),
    el('path', { d: 'M0 0L1 1', style: 'display: none' }),
    el('use', { href: '#a', x: 40 }),
  ], { viewBox: '0 0 100 100', width: '50mm' }, (id) => (id === 'a' ? sq : null));
  assert.equal(d.lines.length, 2);
  assert.equal(d.mm, 0.5);
  assert.deepEqual([d.w, d.h].map(Math.round), [40, 30]);
  assert.equal(read([el('text')]), null);
});

test('corners stay corners, curves are marked, long straights are stepped', () => {
  const [sq] = sizeLines(read([el('rect', { width: 20, height: 20 })]), 1);
  assert.equal(sq.filter((p) => !p[2]).length, 5);
  const [c] = sizeLines(CIRCLE, 4);
  assert.equal(c.filter((p) => !p[2]).length, 2);
  for (const [x, y] of c) assert.ok(Math.abs(Math.hypot(x, y) - 20) < 0.05);
});

test('paper on the shade keeps sizes, and comes back', () => {
  for (const name of ['drum', 'cone', 'dome'].filter((k) => PRESETS[k])) {
    const s = buildShape(cleanProfile(PRESETS[name])), at = { th: 1, t: 0.6 }, P = paperAt(s, at);
    for (const [x, y] of [[20, 0], [0, 20], [-15, 12]]) {
      const q = P.to(x, y), back = P.from(q);
      assert.ok(Math.hypot(back[0] - x, back[1] - y) < 1e-6);
      assert.ok(Math.abs(dist(s.point(q.th, q.t), s.point(at.th, at.t)) - Math.hypot(x, y)) < 1, name);
    }
    // Right on paper is right seen from outside: the frame's e1 runs left.
    assert.ok(N.wpi(P.to(10, 0).th - at.th) < 0);
  }
  const T = turned(30, true), [a, b] = T.from(...T.to(3, 7));
  assert.ok(Math.abs(a - 3) < 1e-9 && Math.abs(b - 7) < 1e-9);
});

test('a placed circle is one round piece, on its own, paired or all round', () => {
  const at = { th: 0.25, t: 0.6 };
  for (const [copies, n] of [['one', 1], ['pair', 2], ['all', 12]]) {
    const net = put(blank(), CIRCLE, at, 3, { copies });
    const F = N.faces(net, shape);
    assert.equal(F.length, n, copies);
    for (const f of F) assert.ok(Math.abs(f.area / (Math.PI * 15 * 15) - 1) < 0.05, `area ${f.area}`);
    assert.ok(N.hasCurves(net) && net.nodes.length < 48 + 5 * n, 'kept as curves');
  }
});

test('a drawing over the rim is cut off at it', () => {
  const lines = layLines(shape, sizeLines(CIRCLE, 6), { th: 0, t: 1 });
  assert.ok(lines.length >= 1);
  for (const L of lines) for (const q of L) assert.ok(q.t >= 0 && q.t <= 1);
  assert.ok(lines.flat().filter((q) => q.t === 1).length >= 2);
  const net = put(blank(), CIRCLE, { th: 0, t: 1 }, 6);
  assert.equal(N.looseEnds(net).length, 0);
  assert.equal(N.faces(net, shape).length, 1);
});

test('filling round a drawing covers the lamp and keeps what was drawn', () => {
  const at = { th: 0.25, t: 0.6 }, all = shapeArea(shape);
  assert.ok(isBlank(blank()));
  assert.equal(coverage(blank(), shape), 'blank');
  for (const copies of ['one', 'pair', 'all']) for (const kind of ['rows', 'columns', 'organic']) {
    const drawn = put(blank(), CIRCLE, at, copies === 'all' ? 3 : 6, { copies });
    assert.equal(coverage(drawn, shape), 'open');
    const want = N.faces(drawn, shape).map((f, i) => ({ q: N.insidePoint(drawn, shape, i), area: f.area }));
    const net = fillGaps(drawn, shape, profile, kind, { size: 45, sym: { n: 6, mirror: true } }), tag = `${copies} ${kind}`;
    assert.ok(Math.abs(area(net) / all - 1) < 0.02, `${tag}: covers ${area(net) / all}`);
    assert.ok(N.connected(net), tag);
    assert.equal(N.looseEnds(net).length, 0, tag);
    for (const w of want) {
      const f = N.faces(net, shape)[N.faceAt(net, shape, w.q)];
      assert.ok(Math.abs(f.area / w.area - 1) < 0.1, `${tag}: drawn piece ${f.area} was ${w.area}`);
    }
    const biggest = Math.max(...N.faces(net, shape).map((f) => f.area));
    assert.ok(biggest < 4.5 * 45 * 45, `${tag}: biggest ${biggest}`);
    assert.ok(compute({ shape: profile, net, tints: [] }, { glass: GLASS }).pattern.pieces.length > 20, tag);
    // Nothing left open: filling again changes nothing.
    assert.equal(coverage(net, shape), 'closed', tag);
  }
});

test('a detailed drawing goes on quickly', () => {
  const kids = Array.from({ length: 60 }, (_, i) => el('circle', { cx: (i % 10) * 12, cy: Math.floor(i / 10) * 12, r: 4 }));
  const D = read(kids), t0 = performance.now();
  const net = put(blank(), D, { th: 0.25, t: 0.6 }, 1.2, {});
  const ms = performance.now() - t0;
  assert.equal(N.faces(net, shape).length, 60);
  console.log(`placed ${net.nodes.length} nodes in ${Math.round(ms)} ms`);
  assert.ok(ms < 8000, `${ms} ms`);
});

test('drawing freely, taking a line away leaves the rest of an open sketch', () => {
  const line = [{ th: 0.2, t: 0.5 }, { th: 0.4, t: 0.5 }, { th: 0.6, t: 0.6 }, { th: 0.8, t: 0.6 }];
  const net = free(() => N.addLines(blank(), shape, line, { sym: {}, snap: 1 }));
  assert.equal(net.edges.length, 48 + 3);
  assert.equal(free(() => N.removeLines(net, shape, [48], {})).edges.length, 48 + 2);
  // In Panels too: lines drawn loose aren't swept up by another edit.
  const cut = N.addLines(net, shape, [{ th: 2, t: 0 }, { th: 2, t: 1 }], { sym: {}, snap: 1 });
  assert.equal(N.looseEnds(cut).length, 2);
  assert.equal(N.looseEnds(N.finishLines(cut, shape)).length, 0);
});

test('shapes drawn apart stay apart, and one inside another leaves its ring open', () => {
  const at = { th: 1, t: 0.6 }, one = put(blank(), CIRCLE, at, 12), two = put(one, CIRCLE, at, 4);
  assert.equal(N.faces(one, shape).length, 1);
  assert.equal(N.faces(two, shape).length, 1);
  assert.ok(area(two) < area(one) / 5);
  // A cut elsewhere doesn't join them to anything.
  const cut = N.addLines(two, shape, [{ th: 4, t: 0 }, { th: 4, t: 1 }], { sym: {}, snap: 1 });
  assert.equal(cut.edges.length, two.edges.length + 3);
});

test('one gap fills on its own, up to the lines round it', () => {
  // A ring round the lamp splits it in two bands; only the lower fills.
  const ring = Array.from({ length: 25 }, (_, k) => ({ th: ((k % 24) * Math.PI) / 12, t: 0.5 }));
  const net = free(() => N.addLines(blank(), shape, ring, { sym: {}, snap: 1 }));
  const out = fillGaps(net, shape, profile, 'rows', { size: 45, sym: {} }, [{ th: 1, t: 0.8 }]);
  assert.ok(N.faceAt(out, shape, { th: 1, t: 0.8 }) >= 0);
  assert.ok(N.faceAt(out, shape, { th: 1, t: 0.2 }) < 0);
  assert.equal(coverage(out, shape), 'open');
  assert.equal(coverage(fillGaps(out, shape, profile, 'rows', { size: 45, sym: {} }), shape), 'closed');
});

test('wide pieces meet along their lines, and the rims stay level', () => {
  for (const name of ['cone', 'drum', 'dome']) for (const n of [3, 4, 6]) {
    const prof = cleanProfile(PRESETS[name]), s = buildShape(prof);
    const net = N.addLines(blank(), s, [{ th: 0.1, t: 0 }, { th: 0.1, t: 1 }], { sym: { n }, snap: 0.5 });
    const { verts, faces: F, pattern } = compute({ shape: prof, net, tints: [] }, { glass: GLASS });
    assert.equal(F.length, n);
    const P = (v) => [...verts.slice(v * 3, v * 3 + 3)], used = F.flatMap((f) => f.v);
    F.forEach((f, i) => {
      const { n: m, c } = pattern.pieces[i].frame;
      for (const v of f.v) assert.ok(Math.abs(m.reduce((a, x, d) => a + x * (P(v)[d] - c[d]), 0)) < 0.2, `${name} ${n}: every corner and rim point is on its glass`);
    });
    for (const rim of [0, 1]) {
      const ys = used.filter((v) => net.nodes[v]?.rim === rim).map((v) => P(v)[1]);
      assert.ok(Math.max(...ys) - Math.min(...ys) < 0.5, `${name} ${n}: rim ${rim} level`);
    }
  }
});
