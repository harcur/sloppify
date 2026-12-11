// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESETS, MIN_RADIUS, cleanProfile, buildShape, buildPanel, regularPolygon, polyArea, dist, dot, sub, TAU,
} from '../../tools/lamp-panels/shape.js';
import { panelize, faceNeighbours } from '../../tools/lamp-panels/panelize.js';
import { insetFor, offsetPolygon, angles, groupLabel, buildPattern, sheetSVG } from '../../tools/lamp-panels/pattern.js';
import * as E from '../../tools/lamp-panels/edit.js';
import { compute } from '../../tools/lamp-panels/compute.js';

const SIZE = 45;
const GLASS = { thickness: 3, gap: 1, ref: 'inner' };
const sym = (n, mirror) => ({ n, mirror });

function mesh(preset, s, steps = (d) => d) {
  const shape = buildShape(PRESETS[preset]);
  const opts = { sym: s, size: SIZE, ring: true };
  let d = E.layout({ shape: PRESETS[preset], panels: [], seeds: [] }, shape, 'rows', opts);
  d = E.compact(steps(d, shape, opts));
  const m = panelize(shape, d.panels.map((p) => buildPanel(shape, p)), d.seeds, {
    res: SIZE / 8, sym: s.n, mirror: s.mirror, minArea: (SIZE * 0.35) ** 2,
  });
  return { shape, design: d, m };
}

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
  assert.equal(m.badEdges, 0);
  // An open band (top opening and bottom rim) has Euler characteristic 0.
  assert.equal(m.verts.length / 3 - count.size + m.faces.length, 0);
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
  assert.ok(m.settled);
  assert.ok(m.maxDev < 0.5, `out of flat by ${m.maxDev}`);
  for (const f of m.faces) assert.ok(f.v.length >= 3);
});

test('with symmetry, symmetric copies come out identical', () => {
  const { m } = mesh('dome', sym(6, true), stampOne);
  checkWatertight(m);
  assert.ok(m.symmetric);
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
      const near = Math.min(...f.v.map((v) => dist(c, [m.verts[v * 3], m.verts[v * 3 + 1], m.verts[v * 3 + 2]])));
      assert.ok(near < 0.05, `corner missing by ${near.toFixed(3)} mm`);
    }
  }
});

test('every preset panelizes cleanly, with and without stamps', () => {
  for (const preset of Object.keys(PRESETS)) {
    for (const steps of [undefined, stampOne]) {
      const { m } = mesh(preset, sym(6, true), steps);
      checkWatertight(m);
      assert.ok(m.settled, `${preset} settles`);
      assert.ok(m.symmetric, `${preset} stays symmetric`);
      assert.ok(m.maxDev < 3, `${preset} out of flat by ${m.maxDev.toFixed(2)} mm`);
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
  const filled = E.fill(d, shape, opts, E.rng(2));
  assert.ok(filled.seeds.length > d.seeds.length);
  const s = E.addSeed(d, shape, 1, 0.5, opts);
  for (const im of E.images(1, opts.sym)) {
    assert.ok(s.seeds.some((q) => Math.abs(q.th - im.th) < 1e-9 && q.t === 0.5), 'a seed in every copy');
  }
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
  const design = E.layout({ shape: PRESETS.drum, panels: [], seeds: [] }, shape, 'rows', settings);
  const out = compute(design, settings);
  assert.ok(out.verts instanceof Float64Array);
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
      const real = [m.verts[v * 3], m.verts[v * 3 + 1], m.verts[v * 3 + 2]];
      assert.ok(dist(back, real) < 0.6, `vertex off by ${dist(back, real).toFixed(2)} mm`);
    });
  }
});
