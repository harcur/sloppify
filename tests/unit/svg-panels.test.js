// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePathData, flattenPath, parseTransform, multiply, applyMatrix, shapeToPath, panelize, buildSvg, signedArea, panelColour,
} from '../../tools/svg-panels/geometry.js';

const fl = (d, tol = 0.05) => flattenPath(d, tol);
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
  const [p] = fl('m10 10h10v10h-10z');
  assert.deepEqual(p, [10, 10, 20, 10, 20, 20, 10, 20, 10, 10]);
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
  const circle = (r) => `M${50 - r} 50A${r} ${r} 0 1 0 ${50 + r} 50A${r} ${r} 0 1 0 ${50 - r} 50Z`;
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

test('dense strokes running close together do not fold into one point', () => {
  const a = [], b = [];
  for (let x = 0; x <= 100; x += 0.2) { a.push(x, 50); b.push(x, 50.3); }
  const r = panelize([...fl('M0 0H100V100H0Z'), a, b], { gap: 0.5 });
  assert.equal(r.panels.length, 2);
  for (const p of r.panels) assert.ok(p.area > 4900);
});

test('a self-crossing stroke is split into its areas', () => {
  const r = panelize(fl('M50 0L80 100L0 35H100L20 100Z'), { gap: 0.01 });
  assert.equal(r.panels.length, 6);
});

test('nothing closed means no panels', () => {
  assert.equal(panelize(fl('M0 0L10 10M20 0L30 5')).panels.length, 0);
  assert.equal(panelize([]).panels.length, 0);
});

test('output: one filled path per panel, no strokes, frame kept', () => {
  const { panels } = panelize(fl('M0 0H10V10H0ZM5 0V10'));
  const svg = buildSvg(panels, { frame: { viewBox: '0 0 10 10', width: '10mm' }, size: 14 });
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 10 10" width="10mm">/);
  assert.equal((svg.match(/<path /g) || []).length, 2);
  assert.match(svg, /id="panel-1"/);
  assert.match(svg, /stroke="none"/);
  assert.doesNotMatch(svg, /stroke-width/);
  const plain = buildSvg(panels, { fill: 'plain' });
  assert.match(plain, /viewBox="0 0 10 10"/);
  assert.equal((plain.match(/fill="#d9d9d9"/g) || []).length, 2);
});

test('panel colours are distinct hex colours', () => {
  const c = Array.from({ length: 12 }, (_, i) => panelColour(i));
  for (const x of c) assert.match(x, /^#[0-9a-f]{6}$/);
  assert.equal(new Set(c).size, 12);
});
