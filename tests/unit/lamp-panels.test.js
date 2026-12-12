// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESETS, MIN_RADIUS, SCULPT, cleanProfile, buildShape, buildPanel, regularPolygon, polyArea, sculptAt, dist, dot, sub, TAU,
} from '../../tools/lamp-panels/shape.js';
import { buildMesh, edgeOrbs, faceNeighbours } from '../../tools/lamp-panels/mesh.js';
import { insetFor, offsetPolygon, angles, groupLabel, buildPattern, sheetSVG, looseOutline } from '../../tools/lamp-panels/pattern.js';
import * as E from '../../tools/lamp-panels/edit.js';
import { compute } from '../../tools/lamp-panels/compute.js';

const SIZE = 45;
const GLASS = { thickness: 3, gap: 1, ref: 'inner' };
const sym = (n, mirror) => ({ n, mirror });

function mesh(preset, s, steps = (d) => d) {
  const shape = buildShape(PRESETS[preset]);
  const opts = { sym: s, size: SIZE };
  let d = E.layout({ shape: PRESETS[preset], panels: [], seeds: [] }, shape, 'rows', opts);
  d = E.compact(steps(d, shape, opts));
  const m = buildMesh(shape, d.panels.map((p) => buildPanel(shape, p)), d.seeds, { size: SIZE });
  m.maxDev = Math.max(...m.faces.map((f) => f.dev));
  return { shape, design: d, m };
}
const vert = (m, k) => [m.verts[k * 3], m.verts[k * 3 + 1], m.verts[k * 3 + 2]];

// Every edge is shared by exactly two panels, except along the two rims.
function checkWatertight(m) {
  const count = new Map();
  for (const f of m.faces) {
    f.v.forEach((a, i) => {
      const b = f.v[(i + 1) % f.v.length], k = a < b ? `${a},${b}` : `${b},${a}`;
      count.set(k, (count.get(k) || 0) + 1);
    });
  }
  assert.ok([...count.values()].every((c) => c <= 2), 'no edge is shared by three panels');
  const onRim = (k, r) => m.vertLabels[k].includes(r);
  const nb = faceNeighbours(m);
  m.faces.forEach((f, fi) => nb[fi].forEach((g, i) => {
    if (g >= 0) return;
    const a = f.v[i], b = f.v[(i + 1) % f.v.length];
    assert.ok((onRim(a, -2) && onRim(b, -2)) || (onRim(a, -3) && onRim(b, -3)), 'only rim edges are open');
  }));
  // An open band (top opening and bottom rim) has Euler characteristic 0.
  assert.equal(m.verts.length / 3 - count.size + m.faces.length, 0);
}

// Turning the mesh by a symmetry step (and mirroring it) gives the same mesh.
function checkSymmetric(m, s) {
  const C = m.faces.map((f) => f.c);
  const has = (q) => C.some((c) => dist(c, q) < 0.05);
  const a = TAU / s.n, ca = Math.cos(a), sa = Math.sin(a);
  for (const c of C) {
    assert.ok(has([c[0] * ca - c[2] * sa, c[1], c[0] * sa + c[2] * ca]), 'turned copy');
    if (s.mirror) assert.ok(has([c[0], c[1], -c[2]]), 'mirrored copy');
  }
}

const stampOne = (d, shape, opts) => E.stamp(d, shape, { th: 0.2, t: 0.4, poly: regularPolygon(8, 60) }, opts);

test('profiles are cleaned: sorted top to bottom, minimum radius, sane lobes', () => {
  const p = cleanProfile({ pts: [[1, 0], [100, 200], ['x', 3], [50, 199.8], [80, 100]], lobes: 99, depth: 2 });
  assert.deepEqual(p.pts.map((q) => q[1]), [200, 100, 0]);
  assert.equal(p.pts[2][0], MIN_RADIUS);
  assert.equal(p.lobes, 24);
  assert.equal(p.depth, 0.3);
  assert.deepEqual(cleanProfile(null).pts, PRESETS.dome.pts);
  assert.deepEqual(cleanProfile({ pts: [[50, 10]] }).pts, PRESETS.dome.pts);
});

test('the shape runs from the top opening (t = 0) to the bottom rim (t = 1)', () => {
  const shape = buildShape(PRESETS.drum);
  assert.ok(Math.abs(shape.L - 200) < 0.5);
  const top = shape.point(0, 0), bottom = shape.point(Math.PI / 2, 1);
  assert.ok(Math.abs(top[1] - 200) < 1e-6 && Math.abs(Math.hypot(top[0], top[2]) - 150) < 1e-6);
  assert.ok(Math.abs(bottom[1]) < 1e-6);
  const f = shape.frame(1, 0.5);
  assert.ok(Math.abs(Math.hypot(...f.n) - 1) < 1e-9);
  assert.ok(dot(f.n, [Math.cos(1), 0, Math.sin(1)]) > 0.99, 'normals point outwards');
  const loc = shape.locate(shape.point(2, 0.3), 1.8, 0.4);
  assert.ok(Math.abs(loc.th - 2) < 1e-4 && Math.abs(loc.t - 0.3) < 1e-4);
});

test('regular polygons have the requested width and an edge facing the given direction', () => {
  const hex = regularPolygon(6, 60, 0);
  assert.equal(hex.length, 6);
  assert.ok(Math.abs(Math.max(...hex.map((p) => p[0])) - 30) < 1e-9, 'flat to flat 60 mm');
  assert.ok(polyArea(hex) > 0, 'counter-clockwise');
});

test('a flat edge (no fold) is inset by half the gap; folds add the glass thickness on one side', () => {
  assert.ok(Math.abs(insetFor(0, true, GLASS) - 0.5) < 1e-12);
  const a = (20 * Math.PI) / 180;
  const half = 0.5 / Math.cos(a / 2), t = 3 * Math.tan(a / 2);
  // Inner reference: on a convex fold the inner faces close up, no extra.
  assert.ok(Math.abs(insetFor(a, true, GLASS) - half) < 1e-12);
  assert.ok(Math.abs(insetFor(a, false, GLASS) - (half + t)) < 1e-12);
  assert.ok(Math.abs(insetFor(a, true, { ...GLASS, ref: 'outer' }) - (half + t)) < 1e-12);
  assert.ok(Math.abs(insetFor(a, true, { ...GLASS, ref: 'middle' }) - (half + t / 2)) < 1e-12);
});

test('offsetting a square inwards shrinks every side, and too much turns it inside out', () => {
  const sq = [[0, 0], [10, 0], [10, 10], [0, 10]];
  const out = offsetPolygon(sq, [1, 1, 1, 1]);
  assert.deepEqual(out.map((p) => p.map((x) => Math.round(x * 1e9) / 1e9)), [[1, 1], [9, 1], [9, 9], [1, 9]]);
  assert.equal(offsetPolygon(sq, [6, 6, 6, 6]), null);
  // A straight-through corner (180°) with different insets on either side stays sane.
  const flat = offsetPolygon([[0, 0], [5, 0], [10, 0], [10, 10], [0, 10]], [1, 2, 1, 1, 1]);
  assert.ok(flat.every(([x, y]) => x >= 0 && x <= 10 && y >= 0 && y <= 10));
  assert.deepEqual(angles(sq).map(Math.round), [90, 90, 90, 90]);
});

test('group labels count like spreadsheet columns', () => {
  assert.deepEqual([0, 1, 25, 26, 27, 701, 702].map(groupLabel), ['A', 'B', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
});

test('a plain layout gives a watertight mesh of flat panels', () => {
  const { m } = mesh('dome', sym(1, false));
  checkWatertight(m);
  assert.ok(m.maxDev < 0.5, `out of flat by ${m.maxDev}`);
  for (const f of m.faces) assert.ok(f.v.length >= 3);
});

test('with symmetry, symmetric copies come out identical', () => {
  const { m } = mesh('dome', sym(6, true), stampOne);
  checkWatertight(m);
  checkSymmetric(m, sym(6, true));
  const pattern = buildPattern(m, GLASS);
  // Six turns; mirror images are counted as separate shapes.
  for (const g of pattern.groups) assert.equal(g.members.length % 6, 0, `group ${g.label} has ${g.members.length}`);
  assert.equal(pattern.totals.pieces, m.faces.length);
});

test('stamped panels keep their shape and corners', () => {
  const { shape, design, m } = mesh('dome', sym(6, true), stampOne);
  const stamped = m.faces.filter((f) => f.kind >= 0);
  assert.equal(stamped.length, design.panels.length);
  for (const f of stamped) {
    const B = buildPanel(shape, design.panels[f.kind]);
    for (const c of B.corners) {
      const near = Math.min(...f.v.map((v) => dist(c, vert(m, v))));
      assert.ok(near < 0.5, `corner missing by ${near.toFixed(3)} mm`);
    }
    assert.ok(f.dev < 0.05, 'stamped panels are flat');
  }
});

test('every preset panelizes cleanly, with and without stamps', () => {
  for (const preset of Object.keys(PRESETS)) {
    for (const steps of [undefined, stampOne]) {
      const s = sym(preset === 'flower' ? 6 : 6, true);
      const { m } = mesh(preset, s, steps);
      checkWatertight(m);
      checkSymmetric(m, s);
      assert.ok(m.maxDev < 2, `${preset} out of flat by ${m.maxDev.toFixed(2)} mm`);
    }
  }
});

test('neighbours across each edge are found', () => {
  const { m } = mesh('drum', sym(1, false));
  const nb = faceNeighbours(m);
  let rim = 0;
  nb.forEach((list, fi) => list.forEach((g) => {
    if (g < 0) { rim++; return; }
    assert.ok(nb[g].includes(fi), 'neighbours are mutual');
  }));
  assert.ok(rim > 0, 'rim edges have no neighbour');
});

test('stamping applies every symmetric copy, and a big overlap replaces the old panel', () => {
  const shape = buildShape(PRESETS.dome);
  const opts = { sym: sym(4, true), size: SIZE, ring: true };
  let d = { shape: PRESETS.dome, panels: [], seeds: [] };
  d = E.stamp(d, shape, { th: 0.3, t: 0.5, poly: regularPolygon(6, 50) }, opts);
  assert.equal(d.panels.length, 8);
  assert.ok(d.seeds.length > 0, 'a ring of seeds goes round the new panels');
  const again = E.stamp(d, shape, { th: 0.32, t: 0.5, poly: regularPolygon(4, 50) }, opts);
  assert.equal(again.panels.length, 8, 'the old panels are replaced');
  assert.ok(again.panels.every((p) => p.poly.length === 4));
});

test('a stamp that overlaps its own mirror image is cut on the mirror line and shares an edge with it', () => {
  const shape = buildShape(PRESETS.dome);
  const opts = { sym: sym(6, true), size: SIZE, ring: false };
  const d = E.stamp({ shape: PRESETS.dome, panels: [], seeds: [] }, shape, { th: 0.2, t: 0.4, poly: regularPolygon(8, 60) }, opts);
  const [A, B] = [buildPanel(shape, d.panels[0]), buildPanel(shape, d.panels[1])];
  const onMirror = (B0) => B0.corners.filter((c) => Math.abs(Math.atan2(c[2], c[0]) - Math.round(Math.atan2(c[2], c[0]) / (Math.PI / 6)) * (Math.PI / 6)) < 1e-3);
  assert.equal(onMirror(A).length, 2);
  for (const c of onMirror(A)) assert.ok(onMirror(B).some((q) => dist(q, c) < 0.05), 'twins share the cut edge');
});

test('erase removes nearby panels and seeds in every copy; fill puts seeds back', () => {
  const shape = buildShape(PRESETS.dome);
  const opts = { sym: sym(3, false), size: SIZE, ring: true };
  let d = E.layout({ shape: PRESETS.dome, panels: [], seeds: [] }, shape, 'organic', opts);
  const before = d.seeds.length;
  d = E.erase(d, shape, 0.5, 0.5, 60, opts);
  assert.ok(d.seeds.length < before && (before - d.seeds.length) % 3 === 0);
  const filled = E.fill(d, shape, opts);
  assert.ok(filled.seeds.length > d.seeds.length);
  const s = E.addSeed(d, shape, 1, 0.5, opts);
  for (const im of E.images(1, opts.sym)) {
    assert.ok(s.seeds.some((q) => Math.abs(q.th - im.th) < 1e-9 && q.t === 0.5 && q.fixed), 'a fixed seed in every copy');
  }
  const near = (q) => dist(shape.point(q.th, q.t), shape.point(1, 0.5));
  assert.ok(s.seeds.filter((q) => !q.fixed).every((q) => near(q) > SIZE * 0.75), 'filled seeds close by make room');
});

test('snapping to a mirror line only happens within the tolerance', () => {
  const s = sym(6, true);
  assert.equal(E.snapToMirror(0.02, s, 0.05), 0);
  assert.ok(Math.abs(E.snapToMirror(Math.PI / 6 + 0.01, s, 0.05) - Math.PI / 6) < 1e-12);
  assert.equal(E.snapToMirror(0.2, s, 0.05), 0.2);
  assert.equal(E.snapToMirror(0.02, sym(6, false), 0.05), 0.02);
  assert.equal(E.images(1, s).length, 12);
});

test('saved designs are checked and rounded', () => {
  const clean = E.cleanDesign({
    shape: PRESETS.bell,
    panels: [{ th: 1, t: 0.5, poly: [[0, 0], [1, 0], [0, 1]] }, { th: 1, t: 2, poly: [[0, 0], [1, 0], [0, 1]] }, { th: 'x' }, null],
    seeds: [{ th: 0.1234567891, t: 0.3 }, { th: NaN, t: 0.2 }],
  }, PRESETS.dome);
  assert.equal(clean.panels.length, 1);
  assert.equal(clean.seeds.length, 1);
  assert.deepEqual(E.cleanDesign('junk', PRESETS.dome), { shape: PRESETS.dome, panels: [], seeds: [] });
  assert.equal(E.compact(clean).seeds[0].th, 0.123457);
});

test('compute runs the whole pipeline and the pattern prints at 1:1 in millimetres', () => {
  const shape = buildShape(PRESETS.drum);
  const settings = { size: SIZE, sym: sym(6, true), glass: GLASS };
  // Columns: on a straight drum, panels in line are exactly flat rectangles.
  const design = E.layout({ shape: PRESETS.drum, panels: [], seeds: [] }, shape, 'columns', settings);
  const out = compute(design, settings);
  assert.ok(out.verts instanceof Float64Array);
  assert.ok(out.pattern.totals.flat < 0.05);
  assert.equal(out.pattern.pieces.length, out.faces.length);
  assert.ok(out.pattern.totals.drift < 10);
  const pieces = out.pattern.pieces;
  // On the straight drum, a piece's cut is half the gap smaller than its reference outline on every side.
  const flat = pieces.find((p) => p.cut && p.warn.length === 0);
  assert.ok(flat && flat.area < Math.abs(polyArea(flat.ref)));
  const text = { title: 'T', note: 'N', count: (n) => `${n}x`, scale: '50 mm', page: (i, n) => `${i}/${n}` };
  const pages = sheetSVG(out.pattern, text, { width: 190, pageHeight: 277 });
  assert.ok(pages.length >= 1);
  // Sizes in mm match the drawing units, so it prints true to size.
  const [, w, h, vw, vh] = pages[0].match(/width="([\d.]+)mm" height="([\d.]+)mm" viewBox="0 0 ([\d.]+) ([\d.]+)"/);
  assert.equal(w, vw);
  assert.equal(h, vh);
});

test('a lobed shape only repeats as often as its lobes allow', () => {
  const shape = buildShape(PRESETS.flower);
  const settings = { size: SIZE, sym: sym(4, true), glass: GLASS };
  const design = E.layout({ shape: PRESETS.flower, panels: [], seeds: [] }, shape, 'rows', settings);
  const out = compute(design, settings);
  const sizes = out.pattern.groups.map((g) => g.members.length);
  assert.ok(sizes.every((n) => n % 2 === 0));
  assert.ok(Math.abs(dot(sub(shape.point(0, 0.5), shape.point(TAU / 6, 0.5)), [0, 1, 0])) < 1e-9);
});

test('stamped panels stay exactly flat when stamped next to each other', () => {
  const { m } = mesh('dome', sym(6, true), (d, shape, opts) => {
    let last = { th: 1.0, t: 0.6 };
    for (let k = 0; k < 4; k++) {
      const nx = { th: last.th + 0.25, t: 0.6 };
      const dir = sub(shape.point(nx.th, nx.t), shape.point(last.th, last.t)), f = shape.frame(last.th, last.t);
      d = E.stamp(d, shape, { th: last.th, t: last.t, poly: regularPolygon(6, 60, Math.atan2(dot(dir, f.e2), dot(dir, f.e1))) }, opts);
      last = nx;
    }
    return d;
  });
  checkWatertight(m);
  for (const f of m.faces) if (f.kind >= 0) assert.ok(f.dev < 0.05, `stamped panel out of flat by ${f.dev.toFixed(3)} mm`);
  assert.ok(m.maxDev < 0.5);
});

test('each piece carries the frame that puts its outline back on the lamp', () => {
  const { m } = mesh('bell', sym(6, true), stampOne);
  const pattern = buildPattern(m, GLASS);
  for (const p of pattern.pieces.slice(0, 40)) {
    const { c, e1, e2, n } = p.frame;
    assert.ok(Math.abs(dot(e1, n)) < 1e-9 && Math.abs(dot(e2, n)) < 1e-9);
    m.faces[p.face].v.forEach((v, i) => {
      const back = [0, 1, 2].map((k) => c[k] + e1[k] * p.ref[i][0] + e2[k] * p.ref[i][1]);
      const real = vert(m, v);
      assert.ok(dist(back, real) < 0.6, `vertex off by ${dist(back, real).toFixed(2)} mm`);
    });
  }
});

const P3 = (shape, q) => shape.point(q.th, q.t);
// Every seed's symmetric copies are seeds too.
const symmetricSeeds = (d, shape, s) => d.seeds.every((q) => E.images(q.th, s).every((im) => d.seeds.some((r) => dist(P3(shape, r), shape.point(im.th, q.t)) < 0.01)));

test('fill is repeatable, symmetric, keeps hand-placed panels and puts one panel in the gap between two stamps', () => {
  const shape = buildShape(PRESETS.dome);
  const s = sym(6, true), opts = { sym: s, size: SIZE };
  let d = { shape: PRESETS.dome, panels: [], seeds: [] };
  // Two octagons with a gap of about half a panel between them.
  d = E.stamp(d, shape, { th: 0.18, t: 0.55, poly: regularPolygon(8, 50) }, opts);
  const gap = { th: 0.18, t: 0.55 + 40 / shape.L };
  d = E.stamp(d, shape, { th: 0.18, t: 0.55 + 80 / shape.L, poly: regularPolygon(8, 50) }, opts);
  d = E.addSeed(d, shape, 0.5, 0.2, opts);
  const a = E.fill(d, shape, opts), b = E.fill(d, shape, opts);
  assert.deepEqual(a.seeds, b.seeds, 'the same every time');
  assert.ok(symmetricSeeds(a, shape, s));
  assert.equal(a.seeds.filter((q) => q.fixed).length, d.seeds.filter((q) => q.fixed).length, 'hand-placed seeds stay');
  for (const q of d.seeds.filter((x) => x.fixed)) assert.ok(a.seeds.some((r) => r.fixed && r.th === q.th && r.t === q.t));
  // The gap belongs to one orb that keeps to both stamped edges, so filling leaves it alone.
  const built = a.panels.map((P) => buildPanel(shape, P));
  const eo = edgeOrbs(shape, built, SIZE);
  const inGap = eo.filter((e) => dist(e.p, P3(shape, gap)) < SIZE * 0.45);
  assert.equal(inGap.length, 1, 'one panel fills the gap between the stamps');
  assert.equal(inGap[0].edges.length, 2);
  assert.equal(a.seeds.filter((q) => dist(P3(shape, q), P3(shape, gap)) < SIZE * 0.45).length, 0);
  // The result panelizes into a watertight mesh.
  const r = compute(E.compact(a), { size: SIZE, sym: s, glass: GLASS });
  assert.ok(r.pattern.totals.pieces > 20);
  assert.ok(r.pattern.totals.flat < 0.5, `out of flat by ${r.pattern.totals.flat}`);
});

test('filling after a change only moves panels near it', () => {
  const shape = buildShape(PRESETS.dome);
  const s = sym(6, true), opts = { sym: s, size: SIZE };
  let d = E.stamp({ shape: PRESETS.dome, panels: [], seeds: [] }, shape, { th: 0.25, t: 0.45, poly: regularPolygon(8, 70) }, opts);
  d = E.fill(d, shape, opts);
  const at = { th: 0.25, t: 0.8 };
  const around = E.images(at.th, s).map((im) => shape.point(im.th, at.t));
  const next = E.fill(E.addSeed(d, shape, at.th, at.t, opts), shape, opts, { around });
  assert.ok(symmetricSeeds(next, shape, s));
  const far = d.seeds.filter((q) => around.every((c) => dist(c, P3(shape, q)) > SIZE * 3));
  assert.ok(far.length > 10, `${far.length} far seeds`);
  for (const q of far) assert.ok(next.seeds.some((r) => dist(P3(shape, r), P3(shape, q)) < 1e-6), 'far panels stay put');
});

test('a stamped panel can be moved, turned, pushed out and reshaped, copies and all', () => {
  const shape = buildShape(PRESETS.dome);
  const s = sym(4, true), opts = { sym: s, size: SIZE };
  let d = E.stamp({ shape: PRESETS.dome, panels: [], seeds: [] }, shape, { th: 0.3, t: 0.5, poly: regularPolygon(6, 50) }, opts);
  assert.equal(E.orbitOf(d, 0, s).length, 8);
  const i = E.panelAt(d, shape, 0.3, 0.5);
  assert.ok(i >= 0);
  assert.equal(E.panelAt(d, shape, 0.3, 0.05), -1);
  // Move
  let m = E.editPanel(d, shape, i, { th: 0.35, t: 0.52 }, opts);
  assert.equal(m.panels.length, 8);
  assert.ok(m.panels.some((p) => Math.abs(p.th - 0.35) < 1e-9 && p.t === 0.52));
  // Push out: the panel's plane moves out along the normal.
  m = E.editPanel(d, shape, i, { depth: 4 }, opts);
  const j = m.panels.findIndex((p) => Math.abs(p.th - 0.3) < 1e-9);
  const before = buildPanel(shape, d.panels[i]), after = buildPanel(shape, m.panels[j]);
  assert.ok(Math.abs(dot(sub(after.c, before.c), before.n) - 4) < 1e-6);
  assert.ok(m.panels.every((p) => p.depth === 4), 'every copy is pushed out');
  // A corner more, then one less.
  const poly = d.panels[i].poly.slice();
  poly.splice(1, 0, [(poly[0][0] + poly[1][0]) / 2 + 3, (poly[0][1] + poly[1][1]) / 2 + 3]);
  m = E.editPanel(d, shape, i, { poly }, opts);
  assert.ok(m.panels.every((p) => p.poly.length === 7));
  // Turning keeps the size.
  const turned = E.rotatePoly(d.panels[i].poly, 0.3);
  assert.ok(Math.abs(polyArea(turned) - polyArea(d.panels[i].poly)) < 1e-6);
  // Removing takes every copy.
  assert.equal(E.removePanel(d, i, s).panels.length, 0);
  // Saved and loaded with its depth.
  const saved = E.cleanDesign(JSON.parse(JSON.stringify(E.compact(E.editPanel(d, shape, i, { depth: -2 }, opts)))), null);
  assert.ok(saved.panels.every((p) => p.depth === -2));
});

test('a hand-placed panel can be moved; it stays fixed', () => {
  const shape = buildShape(PRESETS.dome);
  const s = sym(3, false), opts = { sym: s, size: SIZE };
  let d = E.addSeed({ shape: PRESETS.dome, panels: [], seeds: [] }, shape, 1, 0.5, opts);
  const i = E.seedAt(d, shape, 1.02, 0.5);
  assert.ok(i >= 0);
  d = E.moveSeed(d, shape, i, 1.2, 0.55, opts);
  assert.equal(d.seeds.length, 3);
  assert.ok(d.seeds.every((q) => q.fixed && q.t === 0.55));
  assert.ok(E.cleanDesign(E.compact(d), null).seeds.every((q) => q.fixed));
});

test('a drawn outline becomes a counter-clockwise panel; one that crosses itself becomes its hull', () => {
  const shape = buildShape(PRESETS.drum);
  const pts = [[0.2, 0.4], [0.5, 0.4], [0.5, 0.6], [0.2, 0.6]].map(([th, t]) => ({ th, t }));
  const P = E.drawnPanel(shape, pts);
  assert.equal(P.poly.length, 4);
  assert.ok(polyArea(P.poly) > 0);
  const back = E.drawnPanel(shape, pts.slice().reverse());
  assert.ok(polyArea(back.poly) > 0, 'drawn either way round');
  const bow = E.drawnPanel(shape, [pts[0], pts[2], pts[1], pts[3]]);
  assert.equal(bow.poly.length, 4);
  assert.ok(polyArea(bow.poly) > 0);
  assert.equal(E.drawnPanel(shape, pts.slice(0, 2)), null);
  const r = compute(E.compact(E.fill(E.stamp({ shape: PRESETS.drum, panels: [], seeds: [] }, shape, P, { sym: sym(4, false), size: SIZE }), shape, { sym: sym(4, false), size: SIZE })), { size: SIZE, sym: sym(4, false), glass: GLASS });
  const drawn = r.faces.filter((f) => f.kind >= 0);
  assert.equal(drawn.length, 4, 'the drawn panel and its copies');
  assert.ok(drawn.every((f) => f.v.length >= 4 && f.dev < 0.05), 'flat');
});

test('sculpting pushes the surface smoothly, repeats around, and is checked when loaded', () => {
  const { w, h } = SCULPT;
  const d = new Array(w * h).fill(0);
  d[20 * w + 10] = 30;
  const prof = cleanProfile({ ...PRESETS.dome, sculpt: { w, h, d } });
  assert.ok(prof.sculpt);
  const a = buildShape(prof), b = buildShape(PRESETS.dome);
  const th = (10 * TAU) / w, t = 20 / (h - 1);
  assert.ok(Math.abs(a.radius(th, t) - b.radius(th, t) - 30) < 1e-9, 'the grid point moves by its push');
  assert.ok(Math.abs(sculptAt(prof.sculpt, th + TAU, t) - 30) < 1e-9, 'repeats around');
  const between = sculptAt(prof.sculpt, th + TAU / w / 2, t);
  assert.ok(between > 0 && between < 30, 'smooth in between');
  assert.equal(a.maxR, b.maxR + 30);
  // Junk and an all-zero grid are dropped; values are kept in range.
  assert.equal(cleanProfile({ ...PRESETS.dome, sculpt: { w, h, d: [1, 2] } }).sculpt, undefined);
  assert.equal(cleanProfile({ ...PRESETS.dome, sculpt: { w, h, d: new Array(w * h).fill(0) } }).sculpt, undefined);
  assert.equal(cleanProfile({ ...PRESETS.dome, sculpt: { w, h, d: d.map((v, i) => (i === 0 ? 1e9 : v)) } }).sculpt.d[0], SCULPT.max);
});

test('a sculpting dab is symmetric, lowers and smooths, and saves rounded', () => {
  const shape = buildShape(PRESETS.dome);
  const s = sym(6, true);
  const brush = { radius: 60, strength: 3, mode: 'raise' };
  const up = E.sculptDab(PRESETS.dome, shape, 0.3, 0.5, brush, s);
  const sh = buildShape(up);
  const at = (q) => sh.radius(q, 0.5) - shape.radius(q, 0.5);
  assert.ok(at(0.3) > 2.5);
  for (const im of E.images(0.3, s)) assert.ok(Math.abs(at(im.th) - at(0.3)) < 1e-6, 'every copy alike');
  assert.ok(Math.abs(at(0.3 + Math.PI / 6)) < 1e-6 || at(0.3 + Math.PI / 6) < at(0.3), 'fades away from the brush');
  const down = E.sculptDab(up, sh, 0.3, 0.5, { ...brush, mode: 'lower' }, s);
  assert.ok(Math.max(...down.sculpt.d.map(Math.abs)) < 0.5, 'lowering by as much flattens it again');
  const smooth = E.sculptDab(up, sh, 0.3, 0.5, { ...brush, mode: 'smooth' }, s);
  assert.ok(buildShape(smooth).radius(0.3, 0.5) < sh.radius(0.3, 0.5), 'smoothing takes the top off');
  const saved = E.compact({ shape: up, panels: [], seeds: [] }).shape.sculpt.d;
  assert.ok(saved.every((v) => Math.abs(v * 10 - Math.round(v * 10)) < 1e-9));
  // The panels follow the sculpted surface and stay flat and watertight.
  const d = E.layout({ shape: up, panels: [], seeds: [] }, sh, 'rows', { sym: s, size: SIZE });
  const m = buildMesh(sh, [], d.seeds, { size: SIZE });
  checkWatertight(m);
  checkSymmetric(m, s);
  assert.ok(m.maxDev < 0.5);
});

test('an orb can be dragged past others, and pushed out; it becomes fixed', () => {
  const shape = buildShape(PRESETS.dome);
  const s = sym(3, true), opts = { sym: s, size: SIZE };
  const d = E.fill({ shape: PRESETS.dome, panels: [], seeds: [] }, shape, opts);
  const i = d.seeds.findIndex((q) => !q.fixed);
  const q = d.seeds[i];
  const moved = E.editSeed(d, i, { th: q.th + 0.3, t: q.t + 0.05 }, opts);
  assert.equal(moved.seeds.length, d.seeds.length, 'no orb is lost on the way');
  const copies = moved.seeds.filter((r) => Math.abs(r.t - (q.t + 0.05)) < 1e-9);
  assert.equal(copies.length, E.images(q.th + 0.3, s).length);
  assert.ok(copies.every((r) => r.fixed));
  // Pushed out, its panel's plane moves out with it.
  const j = moved.seeds.indexOf(copies[0]);
  const pushed = E.editSeed(moved, j, { depth: 5 }, opts);
  assert.ok(pushed.seeds.filter((r) => r.depth === 5).length === copies.length);
  const m0 = buildMesh(shape, [], moved.seeds, { size: SIZE }), m1 = buildMesh(shape, [], pushed.seeds, { size: SIZE });
  const f0 = m0.faces.find((f) => f.seed === j), f1 = m1.faces.find((f) => f.seed === j);
  assert.ok(dot(sub(f1.c, f0.c), f0.n) > 2, 'the panel sits further out');
  // Depth is saved.
  assert.ok(E.cleanDesign(JSON.parse(JSON.stringify(E.compact(pushed))), null).seeds.some((r) => r.depth === 5));
});

test('the mesh is the same every time, and a small move makes a small change', () => {
  const { shape, design } = mesh('dome', sym(6, true), stampOne);
  const built = design.panels.map((p) => buildPanel(shape, p));
  const a = buildMesh(shape, built, design.seeds, { size: SIZE }), b = buildMesh(shape, built, design.seeds, { size: SIZE });
  assert.deepEqual(a.verts, b.verts);
  const moved = design.seeds.map((q, k) => (k === 3 ? { ...q, th: q.th + 1e-4 } : q));
  const c = buildMesh(shape, built, moved, { size: SIZE });
  assert.equal(c.verts.length, a.verts.length);
  let most = 0;
  for (let k = 0; k < a.verts.length; k++) most = Math.max(most, Math.abs(a.verts[k] - c.verts[k]));
  assert.ok(most < 0.5, `moved ${most.toFixed(3)} mm`);
});

test('inside corners are cut round and the piece in the notch gives way', () => {
  // An L-shaped piece with a square in its notch, flat on the table.
  const P = [[0, 0], [20, 0], [20, 10], [10, 10], [10, 20], [0, 20], [20, 20]];
  const verts = P.flatMap(([x, y]) => [x, y, 0]);
  const face = (v) => {
    const c = [0, 1, 2].map((k) => v.reduce((a, i) => a + verts[i * 3 + k], 0) / v.length);
    return { v, n: [0, 0, 1], c, dev: 0, kind: -1, seed: 0, edge: -1 };
  };
  const mesh = { verts, faces: [face([0, 1, 2, 3, 4, 5]), face([3, 2, 6, 4])] };
  const at = (piece, q) => {
    const { c, e1, e2 } = piece.frame;
    return [c[0] + e1[0] * q[0] + e2[0] * q[1], c[1] + e1[1] * q[0] + e2[1] * q[1]];
  };
  const segDist = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const s = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(p[0] - a[0] - dx * s, p[1] - a[1] - dy * s);
  };
  const glass = { thickness: 3, gap: 1, ref: 'inner', round: 4 };
  const { pieces } = buildPattern(mesh, glass);
  const [L, S] = pieces;
  assert.ok(L.cut.length > 6, 'the inside corner became a curve');
  assert.ok(S.cut.length > 4, 'the square point in the notch was rounded');
  assert.deepEqual(L.warn, []);
  assert.ok(Math.max(...angles(L.cut)) < 190, 'no sharp inside corner left');
  // The gap stays even: every point of the square is about one gap from the L.
  const Lw = L.cut.map((q) => at(L, q)), Sw = S.cut.map((q) => at(S, q));
  const gapAt = (p) => Math.min(...Lw.map((a, i) => segDist(p, a, Lw[(i + 1) % Lw.length])));
  const near = Sw.filter(([x, y]) => x < 14 && y < 14).map(gapAt);
  assert.ok(near.length > 2);
  for (const g of near) assert.ok(g > 0.9 && g < 1.3, `gap ${g.toFixed(2)} mm in the corner`);
  // Sharp on request, and then flagged.
  assert.ok(buildPattern(mesh, { ...glass, round: 0 }).pieces[0].warn.includes('corner'));
});

test('a hole leaves no glass, keeps its shape, and panels meet round it', () => {
  const shape = buildShape(PRESETS.drum);
  const settings = { size: SIZE, sym: sym(8, true), glass: GLASS };
  let d = { shape: PRESETS.drum, panels: [], seeds: [] };
  d = E.stamp(d, shape, { th: Math.PI / 8, t: 0.6, poly: regularPolygon(10, 40), hole: true }, settings);
  d = E.fill(d, shape, settings);
  const kept = E.cleanDesign(E.compact(d), PRESETS.drum);
  assert.equal(kept.panels.filter((p) => p.hole).length, 8, 'holes are saved');
  const out = compute(kept, settings);
  assert.ok(out.faces.every((f) => f.kind < 0 || !kept.panels[f.kind].hole), 'no face for a hole');
  // Each hole corner is a corner of the mesh, out or in along the shape at most.
  const B = buildPanel(shape, kept.panels.find((p) => p.hole));
  const V = out.verts;
  for (const C of B.corners) {
    let m = Infinity;
    for (let k = 0; k < V.length; k += 3) m = Math.min(m, Math.hypot(V[k] - C[0], V[k + 1] - C[1], V[k + 2] - C[2]));
    assert.ok(m < 3, `hole corner ${m.toFixed(1)} mm from the nearest panel corner`);
  }
  assert.equal(out.pattern.totals.warnings, 0);
  // Edges along a hole are open, like the rim: not cut back.
  assert.ok(out.pattern.pieces.some((p) => p.cut && p.cut.length));
});

test('freezing a filled panel leaves the panels round it as they were', () => {
  for (const name of ['dome', 'bell', 'drum']) {
    const shape = buildShape(PRESETS[name]);
    const settings = { size: SIZE, sym: sym(6, true), glass: GLASS };
    const d0 = E.fill({ shape: PRESETS[name], panels: [], seeds: [] }, shape, settings);
    const a = compute(d0, settings);
    const fi = a.faces.findIndex((f) => f.seed === 10);
    const V = a.verts, outline = a.faces[fi].v.map((k) => [V[k * 3], V[k * 3 + 1], V[k * 3 + 2]]);
    const d1 = E.freezeSeed(d0, shape, 10, outline, settings);
    assert.ok(d1.panels.length > 0 && d1.panels.every((p) => p.frozen));
    const b = compute(d1, settings);
    assert.equal(b.faces.length, a.faces.length, name);
    for (const f of a.faces) {
      const m = Math.min(...b.faces.map((g) => Math.hypot(g.c[0] - f.c[0], g.c[1] - f.c[1], g.c[2] - f.c[2])));
      assert.ok(m < 1, `${name}: a panel moved ${m.toFixed(1)} mm`);
    }
  }
});

test('deleting an orb takes its copies too, even after saving rounds them', () => {
  const shape = buildShape(PRESETS.dome);
  const settings = { size: SIZE, sym: sym(6, true), glass: GLASS };
  const d = E.cleanDesign(E.compact(E.fill({ shape: PRESETS.dome, panels: [], seeds: [] }, shape, settings)), PRESETS.dome);
  const i = 20, q = d.seeds[i];
  const n = E.images(q.th, settings.sym).length;
  const next = E.removeSeed(d, shape, i, settings.sym, SIZE);
  assert.equal(d.seeds.length - next.seeds.length, n);
});

test('a loose outline stays outside the curve, within the tolerance, with fewer sides', () => {
  const K = Array.from({ length: 48 }, (_, i) => [30 * Math.cos((i * TAU) / 48), 20 * Math.sin((i * TAU) / 48)]);
  const L = looseOutline(K, 1.5);
  assert.ok(L.length < K.length / 2, `${L.length} sides`);
  const segD = (p, a, b) => {
    const u = [b[0] - a[0], b[1] - a[1]], l2 = u[0] * u[0] + u[1] * u[1];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * u[0] + (p[1] - a[1]) * u[1]) / l2));
    return Math.hypot(p[0] - a[0] - u[0] * t, p[1] - a[1] - u[1] * t);
  };
  for (const p of K) {
    const d = Math.min(...L.map((a, i) => segD(p, a, L[(i + 1) % L.length])));
    assert.ok(d <= 1.5 + 1e-6, `${d.toFixed(2)} mm from the curve`);
  }
  assert.ok(polyArea(L) > polyArea(K));
});

test('a curved panel is cut exactly; its neighbours follow it with straight sides and a small gap', () => {
  const glass = { ...GLASS, fit: 1.5 };
  for (const name of ['drum', 'dome']) {
    const shape = buildShape(PRESETS[name]);
    const settings = { size: SIZE, sym: sym(6, true), glass };
    const f = shape.frame(0, 0.5);
    const pts = [[0, -45], [28, -10], [22, 30], [0, 42], [-22, 30], [-28, -10]]
      .map(([x, y]) => shape.locate([0, 1, 2].map((k) => f.p[k] + f.e1[k] * x + f.e2[k] * y), 0, 0.5));
    assert.equal(E.drawnPanel(shape, pts).poly.length, 6, 'corners as drawn');
    const P = E.drawnPanel(shape, pts, true, 7.2);
    assert.ok(P.poly.length > 20 && polyArea(P.poly) > 0, 'smoothed into a curve');
    let d = E.fill({ shape: PRESETS[name], panels: [], seeds: [] }, shape, settings);
    d = E.stamp(d, shape, P, { ...settings, ring: true });
    d = E.fill(d, shape, settings, { around: E.images(0, settings.sym).map((im) => shape.point(im.th, 0.5)) });
    const out = compute(E.compact(d), settings), pcs = out.pattern.pieces;
    const curved = out.faces.map((F, i) => i).filter((i) => out.faces[i].loose);
    assert.equal(curved.length, 6, `${name}: the curve and its copies`);
    for (const si of curved) {
      assert.ok(out.faces[si].v.length > 20, `${name}: the curve's own corners`);
      assert.equal(out.faces[si].dev, 0);
      const S = pcs[si];
      const toS = (Q, [x, y]) => {
        const q = Q.frame.c.map((c, k) => c + Q.frame.e1[k] * x + Q.frame.e2[k] * y), e = sub(q, S.frame.c);
        return [dot(e, S.frame.e1), dot(e, S.frame.e2)];
      };
      const nbs = out.faces.map((F, i) => i).filter((i) => out.faces[i].touch.includes(si));
      assert.ok(nbs.length >= 4, 'neighbours');
      for (const i of nbs) {
        assert.ok(pcs[i].cut, `${name}: neighbour ${i} has glass`);
        assert.ok(!pcs[i].warn.includes('fit'), `${name}: neighbour ${i} reaches into the curve`);
      }
      // Round the curve, the nearest glass is never more than the gap and
      // the fit tolerance away (and a little for the panels' angles).
      const N = nbs.map((i) => pcs[i].cut.map((q) => toS(pcs[i], q)));
      S.cut.forEach((p) => {
        let m = Infinity;
        for (const C of N) C.forEach((a, j) => {
          const b = C[(j + 1) % C.length], u = [b[0] - a[0], b[1] - a[1]], l2 = u[0] * u[0] + u[1] * u[1] || 1;
          const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * u[0] + (p[1] - a[1]) * u[1]) / l2));
          m = Math.min(m, Math.hypot(p[0] - a[0] - u[0] * t, p[1] - a[1] - u[1] * t));
        });
        assert.ok(m < glass.gap + glass.fit + 0.6, `${name}: ${m.toFixed(1)} mm gap`);
      });
    }
    if (name === 'drum') assert.equal(out.pattern.totals.warnings, 0, 'nothing to check');
  }
});
