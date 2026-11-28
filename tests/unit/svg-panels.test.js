// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePathData, flattenPath, parseTransform, multiply, applyMatrix, shapeToPath, panelize, buildSvg, signedArea, panelColour, strokeOutline,
} from '../../tools/svg-panels/geometry.js';
import { parseCss, computeStyle, inkOf, ROOT_STYLE } from '../../tools/svg-panels/paint.js';

// Zero-width lines (centre lines only), stroked shapes and filled shapes.
const fl = (d, tol = 0.05) => flattenPath(d, tol).map((l) => l.pts);
const S = (d, width, extra = {}) => ({ lines: flattenPath(d, 0.02), stroke: { width, ...extra } });
const F = (d, rule = 'nonzero') => ({ lines: flattenPath(d, 0.02), fill: { rule } });
const circle = (r, cx = 50, cy = 50) => `M${cx - r} ${cy}A${r} ${r} 0 1 0 ${cx + r} ${cy}A${r} ${r} 0 1 0 ${cx - r} ${cy}Z`;
const areas = (r) => r.panels.map((p) => Math.round(p.area)).sort((a, b) => a - b);
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);

test('path data: implicit commands, compact numbers and arc flags', () => {
  assert.deepEqual(parsePathData('M1 2 3 4l5-6'), [['M', 1, 2], ['L', 3, 4], ['l', 5, -6]]);
  assert.deepEqual(parsePathData('M.5.5L1e1,-2E0'), [['M', 0.5, 0.5], ['L', 10, -2]]);
  assert.deepEqual(parsePathData('M0 0a1 1 0 011 1z'), [['M', 0, 0], ['a', 1, 1, 0, 0, 1, 1, 1], ['z']]);
});

test('path data stops at the first error, as browsers do', () => {
  assert.deepEqual(parsePathData('M0 0L10 10L5'), [['M', 0, 0], ['L', 10, 10]]);
  assert.deepEqual(parsePathData('L1 1'), [['L', 1, 1]]);
  assert.deepEqual(parsePathData('M0 0 X 4 4'), [['M', 0, 0]]);
});

test('flattening follows relative lines and closes on Z', () => {
  const [p, q] = flattenPath('m10 10h10v10h-10zM0 0L5 5', 0.1);
  assert.deepEqual(p, { pts: [10, 10, 20, 10, 20, 20, 10, 20, 10, 10], closed: true });
  assert.deepEqual(q, { pts: [0, 0, 5, 5], closed: false });
});

test('flattened curves stay within tolerance', () => {
  const [p] = fl('M0 0A50 50 0 0 1 100 0', 0.1);
  for (let i = 0; i < p.length; i += 2) near(Math.hypot(p[i] - 50, p[i + 1]), 50, 1e-6);
  near(p.at(-2), 100, 1e-9); near(p.at(-1), 0, 1e-9);
  // Midpoints of each chord are within tolerance of the circle.
  for (let i = 2; i < p.length; i += 2) {
    const mx = (p[i] + p[i - 2]) / 2, my = (p[i + 1] + p[i - 1]) / 2;
    assert.ok(50 - Math.hypot(mx - 50, my) <= 0.1 + 1e-9);
  }
  const [c] = fl('M0 0C0 100 100 100 100 0S200 -100 200 0', 0.1);
  assert.deepEqual(c.slice(-2), [200, 0]);
  assert.ok(c.length > 20);
});

test('transforms compose in order', () => {
  const m = parseTransform('translate(10 20) scale(2) rotate(90)');
  const p = applyMatrix([1, 0], m);
  near(p[0], 10); near(p[1], 22);
  const r = parseTransform('rotate(180 5 5)');
  const q = applyMatrix([0, 0], r);
  near(q[0], 10); near(q[1], 10);
  assert.deepEqual(multiply([1, 0, 0, 1, 1, 1], [1, 0, 0, 1, 2, 3]), [1, 0, 0, 1, 3, 4]);
});

test('basic shapes become path data', () => {
  const attrs = (o) => (k) => (k in o ? String(o[k]) : null);
  assert.equal(shapeToPath('rect', attrs({ x: 1, y: 2, width: 3, height: 4 })), 'M1 2H4V6H1Z');
  assert.equal(shapeToPath('line', attrs({ x1: 0, y1: 0, x2: 5, y2: 5 })), 'M0 0L5 5');
  assert.equal(shapeToPath('polygon', attrs({ points: '0,0 10,0 10,10' })), 'M0 0 10 0 10 10Z');
  assert.equal(shapeToPath('circle', attrs({ cx: 0, cy: 0, r: 0 })), '');
  const [c] = fl(shapeToPath('circle', attrs({ cx: 50, cy: 50, r: 40 })));
  near(Math.abs(signedArea(c)), Math.PI * 1600, 20);
  const [rr] = fl(shapeToPath('rect', attrs({ x: 0, y: 0, width: 100, height: 50, rx: 10 })));
  near(Math.abs(signedArea(rr)), 5000 - (4 - Math.PI) * 100, 4);
});

test('crossing strokes with overshoots make a grid of panels', () => {
  const r = panelize([...fl('M0 0H90V90H0Z'), ...fl('M30 -5V95M60 -5V95M-5 30H95M-5 60H95')], { gap: 0.5 });
  assert.equal(r.panels.length, 9);
  assert.deepEqual(areas(r), Array(9).fill(900));
});

test('panels follow the stroke centre line and tile without gaps', () => {
  const r = panelize(fl('M0 0H100V100H0ZM50 0V100M0 50Q50 20 100 50'), { gap: 0.1 });
  assert.equal(r.panels.length, 4);
  near(r.panels.reduce((s, p) => s + p.area, 0), 10000, 1e-6);
});

test('a shape inside a panel cuts a hole in it', () => {
  const r = panelize(fl(circle(40) + circle(10) + circle(3)), { gap: 0.1 });
  assert.equal(r.panels.length, 3);
  const [outer, ring, dot] = [...r.panels].sort((a, b) => b.area - a.area);
  assert.equal(outer.rings.length, 2);
  assert.equal(ring.rings.length, 2);
  assert.equal(dot.rings.length, 1);
  near(outer.area, Math.PI * (1600 - 100), 15);
});

test('gap closing joins ends that stop short, and only within the gap', () => {
  const lines = fl('M0 0H100M100.4 0V100M100 100.3H0M0 99.6V0.4');
  assert.equal(panelize(lines, { gap: 1 }).panels.length, 1);
  assert.equal(panelize(lines, { gap: 0.01 }).panels.length, 0);
});

test('loose ends and stray strokes are ignored', () => {
  const r = panelize(fl('M0 0H10V10H0ZM5 5L8 2M20 20L30 30M10 5H15'), { gap: 0.01 });
  assert.equal(r.panels.length, 1);
  near(r.panels[0].area, 100);
});

test('dense lines running close together keep the thin strip between them', () => {
  const a = [], b = [];
  for (let x = 0; x <= 100; x += 0.2) { a.push(x, 50); b.push(x, 50.3); }
  const r = panelize([...fl('M0 0H100V100H0Z'), a, b], { gap: 0.5 });
  assert.deepEqual(r.panels.map((p) => Math.round(p.area)), [5000, 30, 4970]);
});

test('gap closing measures between the visible edges of lines', () => {
  // 3 apart centre to centre, lines 2 wide: 1 apart edge to edge.
  const square = 'M0 0H100V100H0Z', bar = 'M50 3V100';
  assert.equal(panelize([S(square, 2), S(bar, 2)], { gap: 0.5 }).panels.length, 1);
  assert.equal(panelize([S(square, 2), S(bar, 2)], { gap: 1.2 }).panels.length, 2);
});

test('a self-crossing stroke is split into its areas', () => {
  const r = panelize(fl('M50 0L80 100L0 35H100L20 100Z'), { gap: 0.01 });
  assert.equal(r.panels.length, 6);
});

test('nothing closed means no panels', () => {
  assert.equal(panelize(fl('M0 0L10 10M20 0L30 5')).panels.length, 0);
  assert.equal(panelize([]).panels.length, 0);
});

test('output: one filled path per panel, no strokes', () => {
  const { panels } = panelize(fl('M0 0H10V10H0ZM5 0V10'));
  const svg = buildSvg(panels, { frame: { viewBox: '0 0 10 10', width: '10mm', height: '10mm' }, size: 14 });
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 10 10" width="10mm" height="10mm">/);
  assert.equal((svg.match(/<path /g) || []).length, 2);
  assert.match(svg, /id="panel-1"/);
  assert.match(svg, /stroke="none"/);
  assert.doesNotMatch(svg, /stroke-width/);
  const plain = buildSvg(panels, { fill: 'plain' });
  assert.doesNotMatch(plain, /width=/);
  assert.match(plain, /viewBox="0 0 10 10"/);
  assert.equal((plain.match(/fill="#d9d9d9"/g) || []).length, 2);
});

test('stroke outlines: caps, joins and closed loops', () => {
  const area = (rings) => rings.reduce((sum, r) => sum + signedArea(r), 0);
  near(area(strokeOutline([0, 0, 10, 0], false, 1)), 20);
  near(area(strokeOutline([0, 0, 10, 0], false, 1, { cap: 'square' })), 24);
  near(area(strokeOutline([0, 0, 10, 0], false, 1, { cap: 'round', tol: 0.0001 })), 20 + Math.PI, 1e-3);
  // A right-angle corner: mitred fills the outer square, bevelled cuts it in half.
  near(area(strokeOutline([0, 0, 10, 0, 10, 10], false, 1)), 40);
  near(area(strokeOutline([0, 0, 10, 0, 10, 10], false, 1, { join: 'bevel' })), 39.5);
  // A sharp turn beyond the miter limit is bevelled.
  const sharp = strokeOutline([0, 0, 10, 0, 0, 1], false, 1, { miter: 4 })[0];
  assert.ok(Math.max(...sharp.filter((_, i) => i % 2 === 0)) < 12);
  // A closed square: band between an outer and an inner ring, either winding.
  for (const pts of [[0, 0, 10, 0, 10, 10, 0, 10, 0, 0], [0, 0, 0, 10, 10, 10, 10, 0, 0, 0]]) {
    const rings = strokeOutline(pts, true, 1);
    assert.equal(rings.length, 2);
    near(area(rings), 144 - 64);
  }
});

test('line thickness is left blank: panels stop at the edge of each line', () => {
  const r = panelize([S('M0 0H90V90H0Z', 2), S('M30 -5V95M60 -5V95M-5 30H95M-5 60H95', 2)]);
  assert.equal(r.panels.length, 9);
  for (const p of r.panels) near(p.area, 28 * 28, 1e-6);
});

test('thick nested loops: the ring panel has a hole the size of the inner line', () => {
  const r = panelize([S(circle(40) + circle(10), 2)]);
  const [outer, inner] = [...r.panels].sort((a, b) => b.area - a.area);
  assert.equal(outer.rings.length, 2);
  near(outer.area, Math.PI * (39 * 39 - 11 * 11), 5);
  near(inner.area, Math.PI * 81, 2);
});

test('stray lines, loose ends and overshoots are cut out of panels too', () => {
  const r = panelize([S('M0 0H100V100H0Z', 2), S('M30 50H70', 4, { cap: 'round' })]);
  assert.equal(r.panels.length, 1);
  near(r.panels[0].area, 98 * 98 - 40 * 4 - Math.PI * 4, 1);
});

test('lines thicker than a loop fill it in', () => {
  const r = panelize([S('M0 0H100V100H0Z', 2), S(circle(3), 10)]);
  assert.equal(r.panels.length, 1);
  assert.equal(r.panels[0].rings.length, 2);
});

test('lines thick enough to touch close a gap without gap closing', () => {
  const lines = 'M0 0H100M100.4 0V100M100 100.3H0M0 99.6V0.4';
  assert.equal(panelize([S(lines, 0.1)]).panels.length, 0);
  assert.equal(panelize([S(lines, 1.5)]).panels.length, 1);
  assert.equal(panelize([S(lines, 0.1)], { gap: 1 }).panels.length, 1);
});

test('filled shapes are ink, by their fill rule', () => {
  const frame = 'M0 0H100V100H0ZM10 10H90V90H10ZM10 48H90V52H10Z';
  const r = panelize([F(frame, 'evenodd')]);
  assert.deepEqual(r.panels.map((p) => Math.round(p.area)), [3040, 3040]);
  assert.equal(panelize([F(frame, 'nonzero')]).panels.length, 0);
});

test('styles: attributes, simple rules, style attribute, inheritance', () => {
  const el = (localName, attrs = {}) => ({ localName, getAttribute: (k) => (k in attrs ? attrs[k] : null) });
  const rules = parseCss('/* x */ .cls-1{fill:none;stroke:#000;stroke-width:2px} g.thick, #big { stroke-width: 8 } path .nested{stroke:red} @media print{ .p{stroke-linecap:round} }');
  const g = computeStyle(el('g', { class: 'thick', stroke: 'blue' }), ROOT_STYLE, rules);
  assert.equal(g['stroke-width'], '8');
  const path = computeStyle(el('path', { class: 'cls-1', 'stroke-width': '5' }), g, rules);
  assert.equal(path['stroke-width'], '2px');
  assert.equal(path.stroke, '#000');
  assert.deepEqual(inkOf(path), { stroke: { width: 2, cap: 'butt', join: 'miter', miter: 4, fixed: false }, fill: null });
  const styled = computeStyle(el('path', { class: 'cls-1 p', style: 'stroke-width: 3 !important; stroke-linejoin: round' }), ROOT_STYLE, rules);
  assert.equal(inkOf(styled).stroke.width, 3);
  assert.equal(inkOf(styled).stroke.join, 'round');
  assert.equal(inkOf(styled).stroke.cap, 'round');
  // Defaults: a plain shape is filled black, with no stroke.
  assert.deepEqual(inkOf(computeStyle(el('rect'))), { stroke: null, fill: { rule: 'nonzero' } });
  // White fills and invisible things are not ink.
  assert.deepEqual(inkOf(computeStyle(el('rect', { fill: '#FFF' }))), { stroke: null, fill: null });
  const faded = computeStyle(el('path', { stroke: 'black' }), computeStyle(el('g', { opacity: '0' })));
  assert.deepEqual(inkOf(faded), { stroke: null, fill: null });
  assert.equal(inkOf(computeStyle(el('path', { stroke: 'black', fill: 'none', 'stroke-width': '0' }))).stroke, null);
});

test('output covers geometry outside the source drawing area, at the same physical scale', () => {
  // Drawing area 0..10 at 2 mm per unit; the drawing reaches out to x = 30.
  const { panels } = panelize(fl('M0 0H30V10H0Z'));
  const svg = buildSvg(panels, { frame: { viewBox: '0 0 10 10', width: '20mm', height: '20mm' }, size: 32 });
  assert.match(svg, /viewBox="0 0 30 10"/);
  assert.match(svg, /width="60mm" height="20mm"/);
  // Without a viewBox, width and height are user units.
  assert.match(buildSvg(panels, { frame: { width: '10', height: '10' } }), /width="30" height="10"/);
  // Relative sizes can't be scaled, so they are left out.
  assert.doesNotMatch(buildSvg(panels, { frame: { width: '100%', height: '100%' } }), /width=/);
});

test('output by colour: a group per colour, one colour alone, others faint in previews', () => {
  const { panels } = panelize(fl('M0 0H30V10H0ZM10 0V10M20 0V10'));
  assert.equal(panels.length, 3);
  const fillOf = (i) => ['#ff0000', '#0000ff', '#d9d9d9'][i];
  const grouped = buildSvg(panels, { fillOf, groups: [{ id: 1, indices: [0] }, { id: 2, indices: [1] }, { id: 0, indices: [2] }] });
  assert.match(grouped, /<g id="colour-1">\n<path id="panel-1" fill="#ff0000"/);
  assert.match(grouped, /<g id="colour-2">\n<path id="panel-2" fill="#0000ff"/);
  const one = buildSvg(panels, { fillOf, only: new Set([1]) });
  assert.equal((one.match(/<path /g) || []).length, 1);
  assert.match(one, /viewBox="10 0 10 10"/);
  const preview = buildSvg(panels, { fillOf, only: new Set([1]), ghost: true, marks: [{ i: 1, text: '2' }] });
  assert.equal((preview.match(/<path /g) || []).length, 3);
  assert.match(preview, /viewBox="0 0 30 10"/);
  // Other colours keep their own colour, faint; the mark sits inside its panel.
  assert.match(preview, /<path fill="#ff0000" fill-opacity="0.3"/);
  const mark = preview.match(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>2<\/text>/);
  assert.ok(mark && +mark[1] > 10 && +mark[1] < 20 && +mark[2] > 0 && +mark[2] < 10);
});

test('panel colours are distinct hex colours', () => {
  const c = Array.from({ length: 12 }, (_, i) => panelColour(i));
  for (const x of c) assert.match(x, /^#[0-9a-f]{6}$/);
  assert.equal(new Set(c).size, 12);
});
