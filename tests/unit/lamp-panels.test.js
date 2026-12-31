// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESETS, MIN_RADIUS, SCULPT, cleanProfile, buildShape, buildPanel, regularPolygon, polyArea, sculptAt, dist, dot, sub, TAU,
} from '../../tools/lamp-panels/shape.js';
import { buildMesh, edgeOrbs, faceNeighbours } from '../../tools/lamp-panels/mesh.js';
import { insetFor, offsetPolygon, dedupe, angles, groupLabel, buildPattern } from '../../tools/lamp-panels/pattern.js';
import { sheetSVG, layoutSides, insideLabel, coverSVG, wrapText } from '../../tools/lamp-panels/sheet.js';
import * as E from '../../tools/lamp-panels/edit.js';
import { compute as computeNet } from '../../tools/lamp-panels/compute.js';
import { netFromDesign } from '../../tools/lamp-panels/convert.js';

// Designs from before lead lines go through the one-off conversion.
function compute(design, settings) {
  const shape = buildShape(cleanProfile(design.shape));
  return computeNet({ shape: cleanProfile(design.shape), net: netFromDesign(design, shape, settings) }, settings);
}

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

test('short sides on a curve with different insets fold away instead of losing the glass', () => {
  // Part of a drawn heart's edge, where the offset used to fail.
  const ref = [[-61.2, 36.14], [-60.6, 33.5], [-59.51, 30.65], [-57.93, 27.86], [-50.13, 20.83], [-36.36, 12.28], [-20.03, 6.41]];
  const out = dedupe(offsetPolygon(ref, [1.1, 1.1, 0.51, 0.51, 0.51, 0.57, 0.57]));
  assert.ok(out && out.length >= 3, 'the piece keeps its glass');
  const area = (r) => r.reduce((a, q, k) => a + (q[0] * r[(k + 1) % r.length][1] - r[(k + 1) % r.length][0] * q[1]) / 2, 0);
  assert.ok(area(out) > 0 && area(out) < area(ref));
  assert.equal(dedupe([[0, 0], [0, 0], [1, 0], [1, 1], [1, 1]]).length, 3);
  assert.equal(dedupe([[0, 0], [0, 0], [1, 0]]), null);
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
  const pages = sheetSVG(out.pattern, shape, text, { width: 188, height: 221 });
  assert.ok(pages.length >= 1);
  // Sizes in mm match the drawing units, so it prints true to size.
  const [, w, h, vw, vh] = pages[0].match(/width="([\d.]+)mm" height="([\d.]+)mm" viewBox="0 0 ([\d.]+) ([\d.]+)"/);
  assert.equal(w, vw);
  assert.equal(h, vh);
});

test('the pattern lies as on the lamp seen from the side, at true size, with gaps', () => {
  const text = { title: 'T', note: 'N', overview: 'O', count: (n) => `${n}x`, scale: '50 mm', page: (i, n) => `${i}/${n}` };
  const lens = (P) => P.map((q, i) => { const r = P[(i + 1) % P.length]; return Math.hypot(r[0] - q[0], r[1] - q[1]); });
  for (const [preset, layout, n] of [['dome', 'organic', 6], ['flower', 'rows', 6], ['cone', 'organic', 2]]) {
    const shape = buildShape(PRESETS[preset]);
    const settings = { size: SIZE, sym: sym(n, true), glass: GLASS };
    const { pattern } = compute(E.layout({ shape: PRESETS[preset], panels: [], seeds: [] }, shape, layout, settings), settings);
    const sides = layoutSides(pattern, shape, text), items = sides.flat();
    // Every piece is counted once.
    assert.equal(items.reduce((t, i) => t + i.count, 0), pattern.pieces.length);
    for (const i of items) {
      // Only turned: the same edges, and the same way round (not mirrored).
      const src = i.piece.cut || i.piece.ref;
      lens(src).forEach((l, k) => assert.ok(Math.abs(l - lens(i.poly)[k]) < 1e-6));
      assert.ok(Math.abs(polyArea(src) - polyArea(i.poly)) < 1e-4);
    }
    for (const side of sides) {
      const at = side.map((i) => i.poly.map(([x, y]) => [x + i.at[0], y + i.at[1]]));
      for (let a = 0; a < at.length; a++) for (let b = 0; b < at.length; b++) {
        if (a === b) continue;
        for (const p of at[a]) for (let k = 0; k < at[b].length; k++) {
          const q = at[b][k], r = at[b][(k + 1) % at[b].length], e = [r[0] - q[0], r[1] - q[1]], l = e[0] ** 2 + e[1] ** 2;
          const f = l ? Math.max(0, Math.min(1, ((p[0] - q[0]) * e[0] + (p[1] - q[1]) * e[1]) / l)) : 0;
          assert.ok(Math.hypot(p[0] - q[0] - f * e[0], p[1] - q[1] - f * e[1]) > 3.9, `${preset}: pieces apart on the sheet`);
        }
      }
      // Higher on the lamp is higher on the sheet, bar pieces side by side.
      for (const a of side) for (const b of side) if (a.piece.y - b.piece.y > 0.8 * SIZE) assert.ok(a.at[1] > b.at[1]);
    }
    const count = (svg) => (svg.match(/<polygon/g) || []).length;
    assert.equal(count(sheetSVG(pattern, shape, text)[0]), items.length);
    // Pages: an overview, then every piece once, none cut off.
    const pages = sheetSVG(pattern, shape, text, { width: 188, height: 221 });
    const full = pages.length > 1 ? pages.slice(1) : pages;
    assert.equal(full.reduce((t, s) => t + count(s), 0), items.length);
    for (const s of pages) for (const m of s.matchAll(/<polygon points="([^"]+)"/g)) for (const q of m[1].split(' ')) {
      const [x, y] = q.split(',').map(Number);
      assert.ok(x >= 9.9 && x <= 198.1 && y >= 29.9 && y <= 251.1, 'inside the page');
    }
  }
});

test('the cover page holds its text and picture, whatever their size', () => {
  const measure = (s, size) => s.length * size * 0.5, page = { width: 188, height: 221 };
  assert.deepEqual(wrapText('one two three\n\nfour', 7, (s) => s.length), ['one two', 'three', '', 'four']);
  assert.deepEqual(wrapText('abcdefgh ij', 3, (s) => s.length), ['abc', 'def', 'gh', 'ij']);
  const picture = { src: 'data:image/jpeg;base64,AAAA', w: 900, h: 1600 };
  for (const description of ['', 'Short.', 'A long story. '.repeat(400)]) for (const pic of [picture, { ...picture, w: 1600, h: 300 }, null]) {
    const svg = coverSVG({ title: 'A <lamp> & more '.repeat(9), author: 'Ann', time: 'today', description, picture: pic }, page, measure);
    const [, W, H] = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/).map(Number);
    let y = 0;
    for (const m of svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)" font-size="([\d.]+)"[^>]*>([^<]*)</g)) {
      assert.ok(+m[2] > y && +m[2] < H - 10, 'text in order, on the page');
      y = +m[2];
    }
    assert.ok(!svg.includes('<lamp>') && svg.includes('Ann · today'));
    const im = svg.match(/<image x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/);
    assert.equal(!!im, !!pic);
    if (im) {
      const [x, top, w, h] = im.slice(1).map(Number);
      assert.ok(x >= 13.9 && x + w <= W - 13.9 && top + h <= H - 13.9 && w > 20);
      assert.ok(Math.abs(w / h - pic.w / pic.h) < 0.02 * (pic.w / pic.h), 'not stretched');
    }
  }
});

test('labels and lengths stay inside concave pieces', () => {
  // An L and a V: the average of the V's corners is outside the glass.
  const L = [[0, 0], [60, 0], [60, 12], [12, 12], [12, 60], [0, 60]];
  const V = [[0, 0], [30, 50], [60, 0], [60, 14], [30, 64], [0, 14]];
  const inside = (P, x, y) => P.reduce((c, [ax, ay], i) => {
    const [bx, by] = P[(i + 1) % P.length];
    return (ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax ? !c : c;
  }, false);
  for (const poly of [L, V]) {
    const at = insideLabel(poly);
    assert.ok(at.r > 4 && inside(poly, at.x, at.y));
    const piece = { ref: poly, cut: poly, y: 0, th: 0, frame: { c: [1, 0, 0], n: [1, 0, 0], e1: [0, 0, -1], e2: [0, 1, 0] } };
    const pattern = { pieces: [piece], groups: [{ label: 'AB', members: [0], tint: null }] };
    const [svg] = sheetSVG(pattern, buildShape(PRESETS.drum), { title: '', note: '', count: String, scale: '', page: String });
    const drawn = svg.match(/<polygon points="([^"]+)"/)[1].split(' ').map((q) => q.split(',').map(Number));
    const texts = [...svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>(AB|[\d.]+)</g)];
    assert.ok(texts.length > 1);
    for (const [, x, y, s] of texts) assert.ok(inside(drawn, +x, +y), `${s} is outside its piece`);
  }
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
  assert.ok(r.pattern.totals.flat < 1.5, `out of flat by ${r.pattern.totals.flat}`);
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



test('a sharp point alone is nothing to check', () => {
  // A flat triangle with a 14° tip.
  const mesh = { verts: [0, 0, 100, 40, 0, 100, 20, 160, 100], faces: [{ v: [0, 1, 2], n: [0, 0, 1], c: [20, 53.3, 100], dev: 0, kind: -1, nf: 0 }] };
  const { pieces, totals } = buildPattern(mesh, { thickness: 3, gap: 1, ref: 'inner', round: 4, fit: 1.5 });
  assert.ok(Math.min(...angles(pieces[0].cut)) < 20);
  assert.deepEqual(pieces[0].warn, []);
  assert.equal(totals.warnings, 0);
});
