// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Glass colours, the finished-lamp render's geometry, the piece holder, the bare outlines for
// cutting programs, and handing a file to another tool in the link.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, buildShape, cleanProfile } from '../../tools/lamp-panels/shape.js';
import * as N from '../../tools/lamp-panels/net.js';
import { layoutNet } from '../../tools/lamp-panels/convert.js';
import { computeMesh, compute } from '../../tools/lamp-panels/compute.js';
import { buildPattern, piecesSVG, seamFit } from '../../tools/lamp-panels/pattern.js';
import { PALETTE, setTint, tintFaces, carryTints, cleanTints, compactTints, hexOf } from '../../tools/lamp-panels/tint.js';
import { triangulate, buildScene, leadSeams } from '../../tools/lamp-panels/render.js';
import { buildJig, segmentsOf, partsOf, stl } from '../../tools/lamp-panels/jig.js';
import { crossSection, cutSVG, nearestLine, pointOn } from '../../tools/lamp-panels/cut.js';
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

// Geometry helpers for the holder's checks.
const vsub = (a, b) => a.map((x, i) => x - b[i]);
const vdot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vcross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const insidePoly = (p, poly) => {
  let r = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) r = !r;
  }
  return r;
};
const edgeDist = (p, poly) => Math.min(...poly.map((a, i) => {
  const b = poly[(i + 1) % poly.length], ex = b[0] - a[0], ey = b[1] - a[1], l = ex * ex + ey * ey;
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / l)) : 0;
  return Math.hypot(p[0] - a[0] - t * ex, p[1] - a[1] - t * ey);
}));
// The distance from q to a piece's outside face (a flat polygon).
const faceDist = (q, n, P) => {
  const h = vdot(vsub(q, P[0]), n), p = q.map((x, k) => x - n[k] * h);
  let inside = true, best = Infinity;
  P.forEach((a, i) => {
    const b = P[(i + 1) % P.length], e = vsub(b, a), w = vsub(p, a);
    if (vdot(vcross(e, w), n) < 0) inside = false;
    const t = Math.max(0, Math.min(1, vdot(w, e) / vdot(e, e)));
    best = Math.min(best, Math.hypot(...vsub(q, a.map((x, k) => x + e[k] * t))));
  });
  return inside ? Math.abs(h) : best;
};

test('the piece holder is closed, prints without overhangs, lets the glass out and keeps clear of the nodes', () => {
  const mesh = computeMesh({ shape: profile, net }, {}, shape);
  const pattern = buildPattern(mesh, GLASS);
  const opts = { width: 6, wall: 2, depth: 6, clear: 9, gap: 4, ridge: true };
  const seg = segmentsOf(pattern.pieces, SYM.n);
  const hold = new Set(seg.flatMap((s, i) => (s >= 0 && s < 2 ? [i] : [])));
  const tris = buildJig(mesh, pattern.pieces, GLASS, opts, hold);
  assert.ok(tris.length > 100);
  assert.ok(tris.every((t) => t.every((p) => p.every(Number.isFinite))));
  assert.ok(tris.margin > 0.3, `draft ${tris.margin}`);
  // Closed and turned the same way: every edge is met once each way.
  const key = (a, b) => `${a.map((x) => x.toFixed(4))}|${b.map((x) => x.toFixed(4))}`;
  const edges = new Map();
  for (const t of tris) for (let k = 0; k < 3; k++) { const e = key(t[k], t[(k + 1) % 3]); edges.set(e, (edges.get(e) || 0) + 1); }
  let open = 0;
  for (const [e, n] of edges) { const [a, b] = e.split('|'); if ((edges.get(`${b}|${a}`) || 0) !== n) open++; }
  assert.equal(open, 0, 'no open edges');
  // Printed with up up, nothing faces down more steeply than 45° except
  // on the bed (its first layer).
  const up = tris.up;
  for (const t of tris) {
    const c = vcross(vsub(t[1], t[0]), vsub(t[2], t[0])), a = Math.hypot(...c);
    if (a < 1e-6 || t.every((p) => vdot(p, up) - tris.floor < 0.6)) continue;
    assert.ok(vdot(c, up) / a >= -0.7072, `an overhang at ${t[0].map((x) => x.toFixed(1))}`);
  }
  // The glass lifts straight out: no corner of the holder lies over a
  // piece's outline (bar its rough edge) above its outside face.
  const V = mesh.verts, X = (i) => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]];
  const ax = tris.across, ay = vcross(up, ax), flat = (q) => [vdot(q, ax), vdot(q, ay)];
  const glassAt = mesh.faces.map((f, fi) => {
    const P = pattern.pieces[fi], F = P.frame;
    const poly = (P.cut || P.ref).map(([x, y]) => flat([0, 1, 2].map((k) => F.c[k] + F.e1[k] * x + F.e2[k] * y + f.n[k] * GLASS.thickness)));
    return { n: f.n, k: vdot(f.n, f.c) + GLASS.thickness, poly };
  }).filter((g) => vdot(g.n, up) < -0.02);
  const corners = new Map();
  for (const t of tris) for (const p of t) corners.set(p.map((x) => x.toFixed(3)).join(), p);
  for (const p of corners.values()) for (const g of glassAt) {
    const f = flat(p);
    if (!insidePoly(f, g.poly) || edgeDist(f, g.poly) < 0.3) continue;
    const h = vdot(p, up) + (g.k - vdot(g.n, p)) / vdot(g.n, up);
    assert.ok(vdot(p, up) <= h + 0.05, `holder ${(vdot(p, up) - h).toFixed(2)} mm into the glass's way`);
  }
  // Near every node where three or more lines meet, nothing comes nearer
  // the glass than the air gap (a hair less).
  const lines = new Map();
  for (const f of mesh.faces) f.v.forEach((a, k) => {
    const b = f.v[(k + 1) % f.v.length];
    for (const [x, y] of [[a, b], [b, a]]) { if (!lines.has(x)) lines.set(x, new Set()); lines.get(x).add(y); }
  });
  // (Where every line at the node is long enough for the whole gap; shorter
  // ones give some of it up to hold their glass.)
  const long = (v) => [...lines.get(v)].every((w) => lines.get(w).size < 3 || Math.hypot(...vsub(X(v), X(w))) > 34);
  const nodes = [...lines].filter(([v, l]) => l.size >= 3 && long(v)).map(([v]) => X(v));
  const outs = mesh.faces.map((f) => ({ n: f.n, P: f.v.map((v) => X(v).map((x, k) => x + f.n[k] * GLASS.thickness)) }));
  let checked = 0;
  for (const p of corners.values()) {
    if (!nodes.some((c) => Math.hypot(...vsub(p, c)) < opts.clear - 1)) continue;
    checked++;
    const m = Math.min(...outs.map((F) => faceDist(p, F.n, F.P)));
    assert.ok(m >= opts.gap - 0.3, `material ${m.toFixed(2)} mm from the glass by a node`);
  }
  assert.ok(checked > 0);
  // Every segment held is the whole holder.
  const whole = buildJig(mesh, pattern.pieces, GLASS, opts);
  assert.equal(buildJig(mesh, pattern.pieces, GLASS, opts, new Set(pattern.pieces.map((p, i) => i))).length, whole.length);
  const bytes = stl(tris);
  assert.equal(bytes.length, 84 + 50 * tris.length);
  assert.equal(new DataView(bytes.buffer).getUint32(80, true), tris.length);
  // Laid with up up and the bed at 0.
  const dv = new DataView(bytes.buffer);
  let minZ = Infinity;
  for (let i = 0; i < tris.length; i++) for (let k = 0; k < 3; k++) minZ = Math.min(minZ, dv.getFloat32(84 + 50 * i + 12 + 12 * k + 8, true));
  assert.ok(Math.abs(minZ) < 1e-3);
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

test('the holder supports pieces nearly as small as a grain of rice, with no spikes', () => {
  const small = N.fillFace(net, shape, middle, 5, {}, 80);
  const mesh = computeMesh({ shape: profile, net: small }, {}, shape);
  const pattern = buildPattern(mesh, GLASS), pieces = pattern.pieces;
  const tiny = pieces.flatMap((p, i) => (p.cut && p.area < 40 ? [i] : []));
  assert.ok(tiny.length > 60 && Math.min(...tiny.map((i) => pieces[i].area)) < 12, 'some pieces are tiny');
  const tris = buildJig(mesh, pieces, GLASS, {}, new Set(tiny)), { up, across: ax } = tris, ay = vcross(up, ax);
  const flat = (q) => [vdot(q, ax), vdot(q, ay)];
  const at = (F, [x, y], n, o) => [0, 1, 2].map((k) => F.c[k] + F.e1[k] * x + F.e2[k] * y + n[k] * o);
  const T = tris.map((t) => t.map((p) => [...flat(p), vdot(p, up)]));
  // The holder's height under a point, or -Infinity.
  const heightAt = ([x, y]) => T.reduce((best, [a, b, c]) => {
    const d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (Math.abs(d) < 1e-9) return best;
    const u = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / d, v = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / d;
    return u < 0 || v < 0 || u + v > 1 ? best : Math.max(best, a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]));
  }, -Infinity);
  for (const i of tiny) {
    const F = pieces[i].frame, n = mesh.faces[i].n, cut = pieces[i].cut;
    const mid = [0, 1].map((k) => cut.reduce((s, q) => s + q[k], 0) / cut.length);
    let touch = 0;
    for (let k = 0; k < cut.length; k++) {
      const b = cut[(k + 1) % cut.length];
      // Points across the piece: under the glass, or touching it, never through it.
      for (const f of [0.35, 0.8]) {
        const q = at(F, [0, 1].map((j) => mid[j] + f * ((cut[k][j] + b[j]) / 2 - mid[j])), n, GLASS.thickness);
        const h = heightAt(flat(q)) - vdot(q, up);
        assert.ok(h < 0.1, `piece ${i}: holder ${h.toFixed(2)} mm into the glass`);
        if (h > -0.1) touch++;
      }
    }
    assert.ok(touch >= 3, `piece ${i} rests on the holder (${touch} points)`);
  }
});

test('the holder follows a wavy line, whichever side the middles of its pieces are on', () => {
  const p = N.insidePoint(net, shape, middle), R = shape.radius(p.th, p.t);
  const wave = Array.from({ length: 41 }, (_, k) => { const x = (k - 20) * 2; return { th: p.th + x / R, t: p.t + (9 * Math.sin(x / 9)) / shape.L, ...(k > 0 && k < 40 ? { cv: 1 } : {}) }; });
  const waved = N.addLines(net, shape, wave, { sym: {}, snap: 0.5, endSnap: 30 });
  const mesh = computeMesh({ shape: profile, net: waved }, {}, shape), pattern = buildPattern(mesh, GLASS);
  assert.ok(mesh.faces.length > N.faces(net, shape).length - N.holeFaces(net, shape).size, 'the wave splits a piece');
  const c = shape.point(p.th, p.t), hold = new Set(mesh.faces.flatMap((f, i) => (Math.hypot(...vsub(f.c, c)) < 45 ? [i] : [])));
  const tris = buildJig(mesh, pattern.pieces, GLASS, {}, hold);
  assert.ok(tris.length > 500 && tris.every((t) => t.every((q) => q.every(Number.isFinite))));
});

test('the ridges stand the tolerance off the edges of the pieces, all the way down', () => {
  const mesh = computeMesh({ shape: profile, net }, {}, shape);
  // (Gaps with room for all of it.)
  const glass = { ...GLASS, gap: 3 }, pattern = buildPattern(mesh, glass);
  const seg = segmentsOf(pattern.pieces, SYM.n), hold = new Set(seg.flatMap((q, i) => (q === 0 ? [i] : [])));
  // The nearest the holder comes to a cut edge's face, from any point on
  // its triangles above the glass's outside face.
  const nearest = (opts) => {
    const tris = buildJig(mesh, pattern.pieces, glass, opts, hold), up = tris.up;
    const edges = pattern.pieces.flatMap((p, i) => {
      if (!p.cut || !hold.has(i)) return [];
      const F = p.frame, n = mesh.faces[i].n;
      const Q = p.cut.map(([x, y]) => [0, 1, 2].map((k) => F.c[k] + F.e1[k] * x + F.e2[k] * y + n[k] * GLASS.thickness));
      return Q.map((a, k) => ({ a, b: Q[(k + 1) % Q.length], n }));
    });
    let best = Infinity;
    for (const t of tris) {
      const c = vcross(vsub(t[1], t[0]), vsub(t[2], t[0])), l = Math.hypot(...c);
      // The sides of the ridges: steep faces at the height of the glass.
      if (l < 1e-6 || Math.abs(vdot(c, up)) / l > 0.6) continue;
      for (const [u, v] of [[1 / 3, 1 / 3], [0.1, 0.1], [0.8, 0.1], [0.1, 0.8]]) {
        const p = t[0].map((x, k) => x + u * (t[1][k] - x) + v * (t[2][k] - x));
        for (const { a, b, n } of edges) {
          if (Math.abs(p[1] - a[1]) > 60) continue;
          const e = vsub(b, a), w = vsub(p, a), ll = vdot(e, e), f = vdot(w, e) / ll;
          const h = -vdot(w, n);
          if (f < 0.1 || f > 0.9 || h < 0.05 || h > GLASS.thickness) continue;
          const d = Math.abs(vdot(w, vcross(e, n))) / Math.sqrt(ll);
          best = Math.min(best, d);
        }
      }
    }
    return best;
  };
  const base = { width: 6, wall: 2, depth: 6, clear: 9, gap: 3, ridge: true };
  for (const tol of [0.1, 0.2, 0.3]) {
    const d = nearest({ ...base, tol });
    assert.ok(d > tol - 0.03 && d < tol + 0.25, `${d.toFixed(3)} mm from the glass with a tolerance of ${tol}`);
  }
  assert.ok(Math.abs(nearest(base) - nearest({ ...base, tol: 0.2 })) < 1e-9, '0.2 mm unless set');
});

test('narrow gaps still get a ridge, as wide as a 0.4 mm nozzle prints', () => {
  const mesh = computeMesh({ shape: profile, net }, {}, shape), seg = segmentsOf(buildPattern(mesh, GLASS).pieces, SYM.n);
  const hold = new Set(seg.flatMap((q, i) => (q >= 0 && q < 2 ? [i] : [])));
  const count = (gap) => { const glass = { ...GLASS, gap }; return buildJig(mesh, buildPattern(mesh, glass).pieces, glass, {}, hold).ridges; };
  const wide = count(1.5), usual = count(1), narrow = count(0.5);
  assert.ok(wide.lines > 50 && wide.none === 0, JSON.stringify(wide));
  assert.ok(usual.none <= 0.02 * usual.lines, JSON.stringify(usual));
  assert.ok(narrow.none < 0.4 * narrow.lines, JSON.stringify(narrow));
  // (Nothing in it goes wrong where ridge, step and none meet.)
  const glass = { ...GLASS, gap: 0.6 }, tris = buildJig(mesh, buildPattern(mesh, glass).pieces, glass, {}, hold);
  assert.ok(tris.every((t) => t.every((p) => p.every(Number.isFinite))));
});

test('pieces that share a node are held in one part, others apart', () => {
  const faces = [{ v: [0, 1, 2] }, { v: [2, 3, 4] }, { v: [5, 6, 7] }, { v: [4, 5, 8] }];
  assert.equal(partsOf(faces, new Set([0, 1])), 1);
  assert.equal(partsOf(faces, new Set([0, 2])), 2);
  assert.equal(partsOf(faces, new Set([0, 1, 2, 3])), 1);
  assert.equal(partsOf(faces, new Set()), 0);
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

// How far apart, across the seam, the two pieces' edges are at each vertex.
function apart(r) {
  const P = r.pattern.pieces, at = (i, v) => { const p = P[i], [x, y] = p.ref[r.faces[i].v.indexOf(v)], { c, e1, e2 } = p.frame; return [0, 1, 2].map((d) => c[d] + e1[d] * x + e2[d] * y); };
  let worst = 0;
  for (const s of seamFit(r, r.pattern, GLASS)) {
    const m = P[s.a].frame.n.map((x, d) => x + P[s.b].frame.n[d]), l = Math.hypot(...m);
    for (const [v] of s.edges) {
      const d = at(s.a, v).map((x, k) => x - at(s.b, v)[k]), h = d.reduce((a, x, k) => a + (x * m[k]) / l, 0);
      worst = Math.max(worst, Math.hypot(...d.map((x, k) => x - (h * m[k]) / l)));
    }
  }
  return worst;
}

test('a line with a node along it, or a curve, leaves no empty space between flat pieces', () => {
  const big = layoutNet(shape, profile, 'rows', { sym: SYM, size: 120 });
  const k = big.edges.findIndex((e) => { const a = big.nodes[e.a], b = big.nodes[e.b]; return a.rim < 0 && b.rim < 0 && Math.abs(a.t - b.t) < 0.02; });
  assert.ok(k >= 0);
  const plain = compute({ shape: profile, net: big, tints: [] }, { glass: GLASS });
  const split = compute({ shape: profile, net: N.splitLines(big, shape, [k], SYM).net || N.splitLines(big, shape, [k], SYM), tints: [] }, { glass: GLASS });
  const curved = compute({ shape: profile, net: N.curveLines(big, shape, [k], SYM), tints: [] }, { glass: GLASS });
  for (const [name, r] of [['straight', plain], ['with a node', split], ['curved', curved]]) assert.ok(apart(r) < 0.6, `${name}: ${apart(r).toFixed(2)} mm`);
  // The node changes next to nothing.
  const gap = (r) => Math.max(...seamFit(r, r.pattern, GLASS).map((s) => s.gap));
  assert.ok(Math.abs(gap(plain) - gap(split)) < 0.3);
});

test('lead lines join up: no edge left loose inside, and no spikes', () => {
  const mesh = computeMesh({ shape: profile, net, tints: [] }, {}), pattern = buildPattern(mesh, GLASS);
  const T = leadSeams(mesh, pattern.pieces, GLASS.gap, 1.6, 3), count = new Map();
  const key = (p) => p.map((x) => Math.round(x * 100)).join();
  for (const t of T) {
    assert.ok(t.flat().every(Number.isFinite));
    const K = [key(t[0]), key(t[1]), key(t[2])];
    if (new Set(K).size < 3) continue;
    K.forEach((a, i) => { const b = K[(i + 1) % 3], e = a < b ? `${a}|${b}` : `${b}|${a}`; count.set(e, (count.get(e) || 0) + 1); });
  }
  // Loose edges are only those along the glass and the two rims: from any
  // point of them, two go on.
  const ends = new Map();
  for (const [e, c] of count) if (c === 1) for (const p of e.split('|')) ends.set(p, (ends.get(p) || 0) + 1);
  const odd = [...ends.values()].filter((x) => x % 2).length;
  assert.equal(odd, 0);
});

test('a worker that numbers the points another way is noticed', () => {
  const sum = N.numbering(net, shape);
  assert.ok(N.sameNumbering(structuredClone(sum), N.numbering(structuredClone(net), shape)));
  assert.ok(!N.sameNumbering(undefined, sum));
  assert.ok(!N.sameNumbering(N.numbering(N.splitLines(net, shape, [60], {}).net || N.splitLines(net, shape, [60], {}), shape), sum));
});

test('the gap at a seam is the one on the inside, whichever way it folds', () => {
  // Two 60 mm squares that meet along a line at a fold of 40 degrees.
  const fold = (dir) => {
    const a = (40 * Math.PI) / 180, x = 60 * Math.cos(a), y = -dir * 60 * Math.sin(a);
    const verts = new Float64Array([-60, 0, 0, 0, 0, 0, 0, 0, 60, -60, 0, 60, x, y, 0, x, y, 60]);
    const face = (v, nf) => {
      const P = v.map((i) => [...verts.slice(i * 3, i * 3 + 3)]), d = (p, q) => p.map((k, i) => k - q[i]), u = d(P[1], P[0]), w = d(P[3], P[0]);
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n);
      return { v, n: n.map((k) => k / l), c: [0, 1, 2].map((k) => P.reduce((s, p) => s + p[k] / 4, 0)), dev: 0, nf, kind: 0 };
    };
    const mesh = { verts, faces: [face([0, 3, 2, 1], 0), face([1, 2, 5, 4], 1)] };
    assert.ok(mesh.faces.every((f) => f.n[1] > 0), 'outside is up');
    const [s, ...rest] = seamFit(mesh, buildPattern(mesh, GLASS), GLASS);
    assert.equal(rest.length, 0);
    return s;
  };
  // Outward: as asked inside, though the outside opens by 2.2 mm more.
  const out = fold(1);
  assert.ok(Math.abs(out.gap - GLASS.gap) < 0.01 && out.over < 0.01, `${out.gap}`);
  // Inward: cut back for the thickness, so the inside opens.
  const into = fold(-1), wide = GLASS.gap + 2 * GLASS.thickness * Math.tan((20 * Math.PI) / 180) * Math.cos((20 * Math.PI) / 180);
  assert.ok(Math.abs(into.gap - wide) < 0.01, `${into.gap} ${wide}`);
});

test('a cross-section measures the tolerance the holder was made with', () => {
  const profile = cleanProfile(PRESETS.dome), sh = buildShape(profile), glass = { ...GLASS, gap: 2, thickness: 3, ref: 'inner' };
  const r = compute({ shape: profile, net: layoutNet(sh, profile, 'organic', { sym: { n: 6, mirror: true }, size: 45 }), tints: [] }, { glass }), P = r.pattern.pieces;
  const two = new Set(segmentsOf(P, 6).flatMap((k, i) => (k < 2 ? [i] : [])));
  for (const tol of [0.1, 0.2, 0.4]) {
    const jig = buildJig(r, P, glass, { tol }, two), full = jig.lines.filter((l) => l.ridge === 'full');
    assert.ok(full.length > 50, `${full.length} lines`);
    let n = 0, near = 0;
    for (const line of full) {
      const c = crossSection(jig, line, line.mid, P, glass);
      assert.ok(Math.abs(c.between.d - 2) < 0.02, `${c.between.d} mm between the pieces`);
      if (!c.ridge || !c.left || !c.right) continue;
      n++;
      const d = Math.min(c.left.d, c.right.d);
      assert.ok(d > tol - 0.03, `${d.toFixed(3)} mm with a tolerance of ${tol}`);
      if (d < tol + 0.05) near++;
      assert.ok(c.ridge.width > 0.39, `a ridge ${c.ridge.width} mm wide`);
    }
    // (On a few steep lines the way out leaves more room.)
    assert.ok(n > 0.9 * full.length && near > 0.9 * n, `${near} of ${n} of ${full.length} at the tolerance ${tol}`);
  }
});

test('a cross-section is cut square across the line it is nearest to', () => {
  const lines = [{ pts: [[0, 0, 0], [10, 0, 0], [10, 10, 0]] }, { pts: [[0, 50, 0], [10, 50, 0]] }];
  const m = nearestLine(lines, [11, 5, 0]);
  assert.equal(m.line, 0);
  assert.ok(Math.abs(m.s - 0.75) < 1e-9 && Math.abs(m.d - 1) < 1e-9);
  assert.deepEqual(pointOn(lines[0], m.s), { p: [10, 5, 0], dir: [0, 1, 0], seg: 1 });
  assert.equal(nearestLine([], [0, 0, 0]), null);
  const svg = cutSVG({ holder: [[[0, 0], [1, 0], [0, -1]]], glass: [], left: { d: 0.2, a: [0, 0], b: [0.2, 0] }, right: null }, [], 12, { mm: (v) => `<${v}>` });
  assert.ok(svg.includes('&lt;0.2&gt;') && !svg.includes('NaN'));
});

test('along curves the holder keeps off the glass, and its ridges at the tolerance', () => {
  // How deep the holder goes into the glass, near the line.
  const into = (c) => {
    let most = 0;
    for (const h of c.holder) h.forEach((a, i) => {
      const b = h[(i + 1) % h.length], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.1));
      for (let k = 0; k < n; k++) {
        const q = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
        if (Math.hypot(...q) > 6) continue;
        for (const { loops: [G] } of c.glass) {
          let inside = false, d = Infinity;
          G.forEach((u, j) => {
            const v = G[(j + 1) % G.length], x = v[0] - u[0], y = v[1] - u[1];
            if ((u[1] > q[1]) !== (v[1] > q[1]) && q[0] < u[0] + ((q[1] - u[1]) * x) / y) inside = !inside;
            const t = Math.max(0, Math.min(1, ((q[0] - u[0]) * x + (q[1] - u[1]) * y) / (x * x + y * y || 1)));
            d = Math.min(d, Math.hypot(q[0] - u[0] - t * x, q[1] - u[1] - t * y));
          });
          if (inside) most = Math.max(most, d);
        }
      }
    });
    return most;
  };
  const prof = cleanProfile(PRESETS.dome), sh = buildShape(prof), sym = { n: 6, mirror: false }, glass = { ...GLASS, gap: 1, thickness: 3, ref: 'inner' };
  let bent = layoutNet(sh, prof, 'organic', { sym, size: 60 });
  for (let k = 0; k < bent.edges.length; k += 7) bent = N.curveLines(bent, sh, [k], sym, 0.2);
  const r = compute({ shape: prof, net: bent, tints: [] }, { glass }), P = r.pattern.pieces;
  const jig = buildJig(r, P, glass, { tol: 0.2 }, new Set(segmentsOf(P, 6).flatMap((k, i) => (k === 0 ? [i] : []))));
  let curves = 0;
  for (const line of jig.lines) {
    if (line.L == null || line.R == null) continue;
    if (line.pts.length > 2) curves++;
    for (const s of [line.mid - 0.1, line.mid, line.mid + 0.1]) {
      const c = crossSection(jig, line, s, P, glass);
      assert.ok(into(c) < 0.03, `${into(c).toFixed(2)} mm into the glass`);
      if (line.ridge !== 'full') continue;
      for (const m of [c.left, c.right]) if (m) assert.ok(m.d > 0.17, `${m.d.toFixed(3)} mm from the ridge`);
    }
  }
  assert.ok(curves > 20, `${curves} curves`);
});
