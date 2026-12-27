// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Lines that cross without a node, loose ends that join, and nodes that go
// with the line they were for.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, buildShape, cleanProfile } from '../../tools/lamp-panels/shape.js';
import { solveNet } from '../../tools/lamp-panels/solve.js';
import { compute } from '../../tools/lamp-panels/compute.js';
import * as N from '../../tools/lamp-panels/net.js';

const shape = buildShape(cleanProfile(PRESETS.dome));
const blank = () => {
  const n = 24, nodes = [], edges = [];
  for (const rim of [0, 1]) for (let k = 0; k < n; k++) { nodes.push({ th: (k * 2 * Math.PI) / n, t: rim, rim }); edges.push({ a: rim * n + k, b: rim * n + ((k + 1) % n) }); }
  return { nodes, edges, holes: [] };
};
const free = (net) => net.nodes.filter((q) => q.rim < 0).length;
const lines = (net) => net.edges.filter((e) => !(net.nodes[e.a].rim >= 0 && net.nodes[e.a].rim === net.nodes[e.b].rim)).length;
const draw = (net, pts, opts = {}) => N.addLines(net, shape, pts, { snap: 1.5, endSnap: 3, sym: { n: 1 }, ...opts });
const bent = (a, b, bow, n = 24) => Array.from({ length: n + 1 }, (_, k) => { const u = k / n; return { th: a.th + (b.th - a.th) * u, t: a.t + (b.t - a.t) * u + bow * 4 * u * (1 - u), ...(k && k < n ? { cv: 1 } : {}) }; });
afterEach(() => N.setFree(false));

// A leaf: a spine, and veins right across it.
function leaf() {
  N.setFree(true);
  let net = draw(blank(), [{ th: 1, t: 0.2 }, { th: 1, t: 0.9 }]);
  for (const t of [0.4, 0.55, 0.7]) net = draw(net, bent({ th: 0.7, t }, { th: 1.35, t: t + 0.03 }, 0.05));
  return net;
}

test('lines drawn across others stay whole, with no nodes where they cross', () => {
  const net = leaf();
  assert.equal(free(net), 8);
  assert.equal(lines(net), 4);
  assert.equal(N.crossings(net, shape).length, 3);
  // The spine moves and the veins stay, and the other way round.
  const top = N.nodeAt(net, { th: 1, t: 0.2 }), end = N.nodeAt(net, { th: 1, t: 0.9 });
  const moved = N.moveNodes(net, shape, [[top, { th: 1.1, t: 0.2 }], [end, { th: 1.1, t: 0.9 }]]);
  assert.equal(moved.f, 1);
  net.nodes.forEach((q, i) => { if (i !== top && i !== end) assert.deepEqual(moved.net.nodes[i], q); });
  assert.equal(N.crossings(moved.net, shape).length, 3);
  // Clear of the veins, nothing crosses.
  assert.equal(N.crossings(N.moveNodes(net, shape, [[top, { th: 3, t: 0.2 }], [end, { th: 3, t: 0.9 }]]).net, shape).length, 0);
});

test('crossing lines still close off pieces, which solve, and save as they are', () => {
  N.setFree(true);
  let net = blank();
  // Three up, three round: four pieces between them.
  for (const th of [1, 1.3, 1.6]) net = draw(net, [{ th, t: 0.2 }, { th, t: 0.8 }]);
  for (const t of [0.3, 0.5, 0.7]) net = draw(net, bent({ th: 0.8, t }, { th: 1.8, t }, 0.04));
  assert.equal(lines(net), 6);
  assert.equal(N.faces(net, shape).length, 4);
  N.setFree(false);
  const mesh = solveNet(N.flat(net, shape), shape);
  assert.equal(mesh.faces.length, 4);
  assert.ok([...mesh.verts].every(Number.isFinite));
  const back = N.cleanNet(JSON.parse(JSON.stringify(N.compactNet(net))));
  assert.equal(lines(back), 6);
  assert.equal(N.faces(back, shape).length, 4);
  // An edit elsewhere leaves them alone.
  const hole = N.setHole(net, shape, 0, true);
  assert.equal(lines(hole), 6);
  assert.equal(N.holeFaces(hole, shape).size, 1);
  // Finishing trims what sticks out, back to the pieces.
  const done = N.finishLines(net, shape);
  assert.equal(N.faces(done, shape).length, 4);
  assert.equal(N.looseEnds(done).length, 0);
  assert.equal(N.crossings(done, shape).length, 1);
});

test('outside Draw a line slides over the one it crosses, but over no other', () => {
  N.setFree(true);
  let net = blank();
  for (const th of [1, 1.8]) net = draw(net, [{ th, t: 0 }, { th, t: 1 }]);
  net = draw(net, [{ th: 0.6, t: 0.5 }, { th: 1.4, t: 0.5 }]);
  N.setFree(false);
  const i = N.nodeAt(net, { th: 1.4, t: 0.5 });
  assert.equal(N.moveNodes(net, shape, [[i, { th: 1.4, t: 0.55 }]]).f, 1);
  assert.ok(N.moveNodes(net, shape, [[i, { th: 2.1, t: 0.5 }]]).f < 1);
});

test('lines and their mirror copies that all cross at one place stay whole', () => {
  N.setFree(true);
  const sym = { n: 4, mirror: true };
  let net = draw(blank(), [{ th: 0, t: 0.2 }, { th: 0, t: 0.8 }], { sym });
  assert.equal(lines(net), 4);
  net = draw(net, [{ th: 0.3, t: 0.4 }, { th: -0.3, t: 0.6 }], { sym });
  assert.equal(lines(net), 12);
  assert.equal(N.crossings(net, shape).length, 4);
  const joined = N.joinCrossing(net, shape, N.crossings(net, shape)[0], sym);
  assert.equal(free(joined), free(net) + 4);
  assert.equal(lines(joined), 24);
  assert.equal(N.crossings(joined, shape).length, 0);
});

test('a node put where lines cross joins them; taken away, they cross again', () => {
  const net = leaf(), q = N.crossings(net, shape)[1];
  const joined = N.joinCrossing(net, shape, q);
  assert.equal(free(joined), 9);
  assert.equal(lines(joined), 6);
  assert.equal(N.crossings(joined, shape).length, 2);
  const i = joined.nodes.findIndex((n) => Math.abs(n.th - q.th) < 1e-6 && Math.abs(n.t - q.t) < 1e-6);
  const back = N.dissolveNodes(joined, shape, [i]);
  assert.equal(free(back), 8);
  assert.equal(lines(back), 4);
  assert.equal(N.crossings(back, shape).length, 3);
});

test('a loose end joins a node, a line or a crossing, copies and all', () => {
  const net = leaf(), i = N.nodeAt(net, { th: 0.7, t: 0.4 });
  const drop = (base, q) => N.attach(N.moveNodes(base, shape, [[i, q]]).net, shape, [i]);
  // On the spine's end: one node fewer.
  const a = drop(net, { th: 1, t: 0.2 });
  assert.equal(free(a.net), 7);
  assert.equal(lines(a.net), 4);
  assert.ok(N.nodeAt(a.net, a.at) >= 0);
  // On the spine: it's in two parts now, which meet there.
  const b = drop(net, { th: 1.0005, t: 0.3 });
  assert.equal(free(b.net), 8);
  assert.equal(lines(b.net), 5);
  const at = N.nodeAt(b.net, b.at);
  assert.equal(N.adjacency(b.net)[at].length, 3);
  // On a crossing: all of them.
  const c = N.crossings(net, shape).at(-1), d = drop(net, c);
  assert.equal(N.adjacency(d.net)[N.nodeAt(d.net, d.at)].length, 5);
  // On nothing: as it was.
  const e = N.moveNodes(net, shape, [[i, { th: 3, t: 0.5 }]]).net;
  assert.equal(N.attach(e, shape, [i]).net, e);
  // With a mirror copy, both to the same spot on the line between them.
  N.setFree(true);
  const sym = { n: 1, mirror: true };
  let m = draw(blank(), [{ th: 0, t: 0.2 }, { th: 0, t: 0.8 }], { sym });
  m = draw(m, [{ th: 0.2, t: 0.5 }, { th: 0.6, t: 0.3 }], { sym });
  const j = N.nodeAt(m, { th: 0.2, t: 0.5 }), ids = N.orbit(m, j, sym).map(([k]) => k);
  assert.equal(ids.length, 2);
  const f = N.attach(N.moveNodes(m, shape, ids.map((k) => [k, { th: 0, t: 0.5 }])).net, shape, ids);
  assert.equal(N.adjacency(f.net)[N.nodeAt(f.net, f.at)].length, 4);
  assert.equal(lines(f.net), 4);
});

test('deleting a line takes the nodes it no longer needs, and only those', () => {
  N.setFree(true);
  const spine = draw(blank(), bent({ th: 1, t: 0.2 }, { th: 1.3, t: 0.9 }, 0.05));
  const at = N.curvePoints(spine, shape, spine.edges.length - 1, 3)[1];
  const net = draw(spine, [at, { th: 2, t: 0.5 }]);
  assert.equal(free(net), 4);
  const vein = net.edges.findIndex((e) => [net.nodes[e.a], net.nodes[e.b]].some((q) => Math.abs(q.th - 2) < 1e-6));
  const back = N.deleteLines(net, shape, [vein]);
  assert.equal(free(back), 2);
  assert.equal(lines(back), 1);
  // The spine is as it was, to a tenth of a millimetre.
  const P = N.curvePoints(back, shape, back.edges.length - 1, 40), Q = N.curvePoints(spine, shape, spine.edges.length - 1, 400);
  for (const p of P) { const m = N.metric(shape, p); assert.ok(Math.min(...Q.map((q) => Math.hypot(...m(q)))) < 0.6); }
  // A corner stays.
  let bend = draw(blank(), [{ th: 1, t: 0.2 }, { th: 1.2, t: 0.5 }, { th: 1, t: 0.8 }]);
  bend = draw(bend, [{ th: 1.2, t: 0.5 }, { th: 2, t: 0.5 }]);
  const k = bend.edges.findIndex((e) => [bend.nodes[e.a], bend.nodes[e.b]].some((q) => Math.abs(q.th - 2) < 1e-6));
  const kept = N.deleteLines(bend, shape, [k]);
  assert.equal(free(kept), 3);
  assert.equal(lines(kept), 2);
});

test('many lines drawn at random across each other stay whole and are quick to work out', () => {
  N.setFree(true);
  let s = 7;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  let net = blank();
  for (let k = 0; k < 60; k++) {
    const a = { th: rnd() * 6.28, t: 0.05 + rnd() * 0.9 };
    net = draw(net, bent(a, { th: a.th + 0.3 + rnd(), t: 0.05 + rnd() * 0.9 }, (rnd() - 0.5) * 0.1), { snap: 0, endSnap: 0 });
  }
  assert.equal(lines(net), 60);
  assert.equal(free(net), 120);
  const F = N.flat(net, shape), X = N.crossings(net, shape).length;
  assert.ok(X > 100);
  // Euler: pieces, counted from the points and parts of lines (loose ends
  // and separate groups make some of them no piece).
  assert.ok(N.faces(net, shape).length <= F.edges.length - F.nodes.length + 60);
  assert.ok(N.faces(net, shape).length > X / 2);
});

// Every node has its copies, exactly, joined to as many lines.
function alike(net, sym) {
  const A = N.adjacency(net);
  return net.nodes.every((q, i) => N.transforms(sym).every((g) => { const j = N.nodeAt(net, g.f(q), 1e-5); return j >= 0 && A[j].length === A[i].length; }));
}

test('every copy of a line snaps where the first one does', () => {
  N.setFree(true);
  const sym = { n: 8 };
  const base = draw(blank(), bent({ th: 0.1, t: 0.2 }, { th: 0.6, t: 0.8 }, 0.05), { sym });
  // As saved and opened again: copies are only alike to six decimals.
  const saved = N.cleanNet(JSON.parse(JSON.stringify(N.compactNet(base))));
  for (let k = 0; k < 60; k++) {
    const net = draw(saved, [{ th: 0.12 + k * 0.007, t: 0.3 + k * 0.006 }, { th: 0.75, t: 0.35 + k * 0.004 }], { sym, endSnap: 4 });
    assert.ok(alike(net, sym), `end ${k}`);
  }
});

test('a copy that strayed goes back to its place, with its curves', () => {
  N.setFree(true);
  const sym = { n: 8 };
  let net = draw(blank(), bent({ th: 0.1, t: 0.2 }, { th: 0.6, t: 0.8 }, 0.05), { sym });
  net = draw(net, [{ th: 0.6, t: 0.8 }, { th: 0.7, t: 1 }], { sym });
  assert.equal(N.alignCopies(net, shape, sym), net);
  const i = N.nodeAt(net, { th: 0.6, t: 0.8 });
  assert.ok(i >= 0);
  const stray = N.moveNodes(net, shape, [[i, { th: 0.608, t: 0.802 }]]).net;
  assert.ok(!alike(stray, sym));
  const back = N.alignCopies(stray, shape, sym);
  assert.ok(alike(back, sym));
  assert.ok(N.nodeAt(back, net.nodes[i], 1e-6) >= 0);
  // One moved well away was meant to be there.
  const far = N.moveNodes(net, shape, [[i, { th: 0.7, t: 0.7 }]]).net;
  assert.equal(N.alignCopies(far, shape, sym), far);
});

test('a line deleted from a rim leaves no node there, and the rim keeps its own', () => {
  N.setFree(true);
  const net = draw(blank(), [{ th: 0.4, t: 0 }, { th: 0.4, t: 1 }], { sym: { n: 4 } });
  const k = net.edges.findIndex((e) => net.nodes[e.a].rim !== net.nodes[e.b].rim);
  const back = N.deleteLines(net, shape, [k], { n: 4 });
  assert.equal(back.nodes.length, 48);
  assert.equal(back.edges.length, 48);
});

// The turn of each piece away from the shade, across and down.
const tilt = (net, r, th, t) => { const f = shape.frame(th, t), p = r.faces.find((x) => x.nf === N.faceAt(net, shape, { th, t })); return [f.e1, f.e2].map((e) => e.reduce((a, x, k) => a + x * p.n[k], 0)); };
const PROFILE = shape.profile;

test('mirrored pieces lean alike, and one across a mirror line not to either side, even with a node on one side only', () => {
  N.setFree(true);
  const sym = { n: 8, mirror: true }, mid = Math.PI / 8;
  // An eye across the mirror line: both halves come out as the same two curves.
  let net = draw(blank(), bent({ th: mid, t: 0.5 }, { th: mid, t: 0.7 }, 0).map((p, k) => ({ ...p, th: mid + 0.4 * (k / 24) * (1 - k / 24) })), { sym });
  const alike = (n) => n.nodes.every((q) => N.transforms(sym).every((g) => N.nodeAt(n, g.f(q), 1e-3) >= 0));
  assert.equal(net.nodes.length, 48 + 8 * 4);
  assert.ok(alike(net));
  net = draw(net, [{ th: mid, t: 0 }, { th: mid, t: 0.5 }], { sym });
  net = draw(net, [{ th: mid, t: 0.7 }, { th: mid, t: 1 }], { sym });
  // A node one copy alone has goes to the rest.
  const lone = N.splitLines(net, shape, [net.edges.findIndex((x) => x.c)], {}, 0.45);
  assert.ok(!alike(lone));
  const even = N.matchNodes(lone, shape, sym);
  assert.ok(alike(even));
  assert.equal(even.nodes.length, net.nodes.length + 16);
  for (const n of [net, even]) {
    const r = compute({ shape: PROFILE, net: n, tints: [] }, { glass: { thickness: 3, gap: 1, ref: 'inner', round: 4, fit: 1.5 } });
    for (let k = 0; k < 8; k++) assert.ok(Math.abs(tilt(n, r, mid + (k * Math.PI) / 4, 0.6)[0]) < 0.002, 'the pupil sits straight');
    const a = tilt(n, r, 0.1, 0.4), b = tilt(n, r, -0.1 + 2 * Math.PI, 0.4);
    assert.ok(Math.abs(a[0] + b[0]) < 0.002 && Math.abs(a[1] - b[1]) < 0.002);
  }
  assert.equal(N.matchNodes(even, shape, sym), even);
});
