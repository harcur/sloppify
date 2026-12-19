// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Glass colours, the finished-lamp render's geometry, the piece holder, the bare outlines for
// cutting programs, and handing a file to another tool in the link.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, buildShape, cleanProfile } from '../../tools/lamp-panels/shape.js';
import * as N from '../../tools/lamp-panels/net.js';
import { layoutNet } from '../../tools/lamp-panels/convert.js';
import { computeMesh } from '../../tools/lamp-panels/compute.js';
import { buildPattern, piecesSVG } from '../../tools/lamp-panels/pattern.js';
import { PALETTE, setTint, tintFaces, carryTints, cleanTints, compactTints, hexOf } from '../../tools/lamp-panels/tint.js';
import { triangulate, buildScene } from '../../tools/lamp-panels/render.js';
import { buildJig, segmentsOf, stl } from '../../tools/lamp-panels/jig.js';
import { encodeHandoff, decodeHandoff } from '../../shared/handoff.js';

const SYM = { n: 6, mirror: true };
const GLASS = { thickness: 3, gap: 1, ref: 'inner', round: 4, fit: 1.5 };
const profile = cleanProfile(PRESETS.dome), shape = buildShape(profile);
const net = layoutNet(shape, profile, 'rows', { sym: SYM, size: 45 });
const middle = N.faceAt(net, shape, { th: 0.3, t: 0.5 });

test('painting a piece colours its copies too, and painting it again changes nothing', () => {
  const tints = setTint(net, shape, [], middle, 'amber', SYM);
  const map = tintFaces(net, shape, tints);
  assert.ok(map.size >= 6, `copies coloured (${map.size})`);
  assert.equal(map.get(middle), 'amber');
  assert.equal(setTint(net, shape, tints, middle, 'amber', SYM), tints);
  const cleared = setTint(net, shape, tints, middle, null, SYM);
  assert.equal(tintFaces(net, shape, cleared).size, 0);
});

test('a coloured piece keeps its colour when it is filled with smaller pieces', () => {
  const tints = setTint(net, shape, [], middle, 'cobalt', {});
  const filled = N.fillFace(net, shape, middle, 45, {}, 4);
  assert.notEqual(filled, net);
  const before = N.faces(filled, shape).length - N.faces(net, shape).length;
  assert.ok(before >= 2, 'the fill made new pieces');
  const map = tintFaces(filled, shape, carryTints(net, filled, shape, tints));
  // Every new piece inside the old one is cobalt; none outside it.
  assert.ok(map.size >= before + 1, `${map.size} coloured`);
  for (const c of map.values()) assert.equal(c, 'cobalt');
});

test('the same shape in two colours is two templates, and the sheet names the colour', () => {
  const plain = buildPattern(computeMesh({ shape: profile, net }, {}, shape), GLASS);
  const mesh = computeMesh({ shape: profile, net, tints: setTint(net, shape, [], middle, 'red', {}) }, {}, shape);
  const coloured = buildPattern(mesh, GLASS);
  assert.equal(coloured.pieces.length, plain.pieces.length);
  assert.equal(coloured.groups.length, plain.groups.length + 1);
  const red = coloured.groups.find((g) => g.tint === 'red');
  assert.ok(red && red.members.every((m) => coloured.pieces[m].tint === 'red'));
});

test('outlines only: one closed path per piece, at full size, with nothing else', () => {
  const pattern = buildPattern(computeMesh({ shape: profile, net, tints: setTint(net, shape, [], middle, 'gold', SYM) }, {}, shape), GLASS);
  const svg = piecesSVG(pattern);
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="[\d.]+mm" height="[\d.]+mm"/);
  assert.equal((svg.match(/<path /g) || []).length, pattern.pieces.filter((p) => p.cut).length);
  assert.doesNotMatch(svg, /<text|<polygon|<rect|stroke-dasharray/);
  assert.ok(/fill="none"/.test(svg) && !/fill="#/.test(svg), 'no fills: svg panels would read a fill as ink');
  // The gold pieces carry their colour as a hint; the rest carry none.
  const gold = pattern.pieces.filter((p) => p.cut && p.tint === 'gold').length;
  assert.ok(gold > 0);
  assert.equal((svg.match(new RegExp(`data-colour="${hexOf('gold')}"`, 'g')) || []).length, gold);
  assert.equal((svg.match(/data-colour=/g) || []).length, gold);
});

test('a colour picked freely is kept as its code; anything else that isn\'t a colour goes', () => {
  assert.deepEqual(cleanTints([[0.1, 0.5, '#c03090'], [0.2, 0.5, '#C03090'], [0.3, 0.5, '#fff'], [0.4, 0.5, 'c03090']]).map((q) => q.c), ['#c03090']);
  assert.equal(hexOf('#c03090'), '#c03090');
  assert.equal(hexOf('amber'), PALETTE.find(([id]) => id === 'amber')[1]);
});

test('cleanTints drops anything malformed, and keeps what compactTints wrote', () => {
  const tints = setTint(net, shape, [], middle, 'teal', SYM);
  assert.deepEqual(cleanTints(compactTints(tints)).map((q) => q.c), tints.map((q) => q.c));
  assert.deepEqual(cleanTints([[0, 0.5, 'nope'], ['x', 0.5, 'red'], [0, 0.5], null, [1, 2, 'red']]), [{ th: 1, t: 1, c: 'red' }]);
  assert.deepEqual(cleanTints('x'), []);
});

test('triangulate covers a concave polygon exactly', () => {
  const P = [[0, 0], [10, 0], [10, 10], [5, 4], [0, 10]];
  const T = triangulate(P);
  assert.equal(T.length, P.length - 2);
  const area = (a, b, c) => ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
  const sum = T.reduce((s, [a, b, c]) => s + area(P[a], P[b], P[c]), 0);
  assert.ok(Math.abs(sum - 70) < 1e-9, `area ${sum}`);
  assert.ok(T.every(([a, b, c]) => area(P[a], P[b], P[c]) > 0), 'all counter-clockwise');
});

test('the render scene has glass and lead lines, all finite, and the jig when asked', () => {
  const mesh = computeMesh({ shape: profile, net }, {}, shape);
  const pattern = buildPattern(mesh, GLASS);
  const kindsOf = (data) => {
    assert.equal(data.length % 30, 0, 'whole triangles of 10 numbers a vertex');
    assert.ok(data.every(Number.isFinite));
    const kinds = new Set();
    for (let i = 9; i < data.length; i += 10) kinds.add(data[i]);
    return [...kinds].sort();
  };
  assert.deepEqual(kindsOf(buildScene(mesh, pattern.pieces, GLASS)), [0, 1]);
  const jig = buildJig(mesh, pattern.pieces, GLASS, {});
  assert.deepEqual(kindsOf(buildScene(mesh, pattern.pieces, GLASS, jig)), [0, 3]);
});

test('the piece holder is closed, keeps clear of the nodes, and holding every segment holds the whole', () => {
  const mesh = computeMesh({ shape: profile, net }, {}, shape);
  const pattern = buildPattern(mesh, GLASS);
  const opts = { width: 6, depth: 14, clear: 9, gap: 4, ridge: true };
  const tris = buildJig(mesh, pattern.pieces, GLASS, opts);
  assert.ok(tris.length > 100);
  assert.ok(tris.every((t) => t.every((p) => p.every(Number.isFinite))));
  // Closed and turned the same way: every edge is met once each way.
  const key = (a, b) => `${a.map((x) => x.toFixed(4))}|${b.map((x) => x.toFixed(4))}`;
  const edges = new Map();
  for (const t of tris) for (let k = 0; k < 3; k++) { const e = key(t[k], t[(k + 1) % 3]); edges.set(e, (edges.get(e) || 0) + 1); }
  let open = 0;
  for (const [e, n] of edges) { const [a, b] = e.split('|'); if ((edges.get(`${b}|${a}`) || 0) !== n) open++; }
  assert.equal(open, 0, 'no open edges');
  // Round every node with three or more pieces, nothing comes nearer
  // the glass (its outside face, 3 mm out) than the air gap (less a little
  // for the shade curving away under the node's tangent plane).
  const V = mesh.verts, deg = new Map(), nrm = new Map();
  for (const f of mesh.faces) for (const a of f.v) {
    deg.set(a, (deg.get(a) || 0) + 1);
    nrm.set(a, (nrm.get(a) || [0, 0, 0]).map((x, i) => x + f.n[i]));
  }
  let checked = 0;
  for (const [i, d] of deg) {
    if (d < 3) continue;
    const c = [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]], m = nrm.get(i), l = Math.hypot(...m), n = m.map((x) => x / l);
    for (const t of tris) for (const p of t) {
      const r = p.map((x, k) => x - c[k]), up = r[0] * n[0] + r[1] * n[1] + r[2] * n[2];
      const across = Math.sqrt(Math.max(0, r[0] ** 2 + r[1] ** 2 + r[2] ** 2 - up * up));
      if (across < opts.clear - 1 && Math.abs(up) < 40) { checked++; assert.ok(up >= GLASS.thickness + opts.gap - 0.6, `material ${(up - GLASS.thickness).toFixed(2)} mm from the glass by a node`); }
    }
  }
  assert.ok(checked > 0);
  // Every segment held is the whole holder.
  const all = new Set(pattern.pieces.map((p, i) => i));
  assert.equal(buildJig(mesh, pattern.pieces, GLASS, opts, all).length, tris.length);
  const bytes = stl(tris);
  assert.equal(bytes.length, 84 + 50 * tris.length);
  assert.equal(new DataView(bytes.buffer).getUint32(80, true), tris.length);
});

test('a file handed over in the link comes back the same, and a bad link gives nothing', async () => {
  const text = `<svg xmlns="http://www.w3.org/2000/svg">${'<path d="M0 0h10v10z"/>'.repeat(200)}<!-- ÆØÅ ✓ --></svg>`;
  const hash = await encodeHandoff('svg', text);
  assert.match(hash, /^#svg=[dp]\.[A-Za-z0-9_-]+$/);
  assert.ok(hash.length < text.length / 4, 'compressed');
  assert.equal(await decodeHandoff(hash, 'svg'), text);
  assert.equal(await decodeHandoff(hash, 'other'), null);
  assert.equal(await decodeHandoff(hash, 'svg', 100), null, 'too large');
  assert.equal(await decodeHandoff('#svg=d.AAAA', 'svg'), null);
  assert.equal(await decodeHandoff('', 'svg'), null);
});

test('a holder for two segments, turned one segment, is the holder for the next two', () => {
  const mesh = computeMesh({ shape: profile, net }, {}, shape);
  const pattern = buildPattern(mesh, GLASS);
  const seg = segmentsOf(pattern.pieces, SYM.n);
  const counts = Array.from({ length: SYM.n }, (_, k) => seg.filter((s) => s === k).length);
  assert.ok(counts.every((c) => c === counts[0] && c > 0), `same pieces in every segment (${counts})`);
  const holder = (ks) => buildJig(mesh, pattern.pieces, GLASS, {}, new Set(seg.flatMap((s, i) => (ks.includes(s) ? [i] : []))));
  const a = holder([0, 1]), b = holder([1, 2]), whole = buildJig(mesh, pattern.pieces, GLASS, {});
  assert.ok(a.length > 0 && a.length < whole.length);
  assert.equal(a.length, b.length);
  const u = (2 * Math.PI) / SYM.n, cu = Math.cos(u), su = Math.sin(u);
  const turn = ([x, y, z]) => [x * cu - z * su, y, x * su + z * cu];
  // Every corner of the turned holder lies on a corner of the next one.
  const grid = new Map(), cell = (p) => p.map((x) => Math.floor(x));
  for (const t of b) for (const p of t) { const k = cell(p).join(); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(p); }
  let worst = 0;
  for (const t of a) for (const p of t) {
    const q = turn(p), [i, j, k] = cell(q);
    let best = Infinity;
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (let dk = -1; dk <= 1; dk++) {
      for (const r of grid.get([i + di, j + dj, k + dk].join()) || []) best = Math.min(best, Math.hypot(r[0] - q[0], r[1] - q[1], r[2] - q[2]));
    }
    worst = Math.max(worst, best);
  }
  assert.ok(worst < 0.1, `turned holder ${worst.toFixed(3)} mm off the next`);
});
