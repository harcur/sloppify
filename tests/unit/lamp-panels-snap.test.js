// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// The magnet: its switches, the symmetry's axes and where they cross lines.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SNAPS, cleanSnap, axesOf, axisCrossings, nearestOn } from '../../tools/lamp-panels/snap.js';

const near = (a, b) => Math.abs(a - b) < 1e-9;

test('axes are the mirror lines, or the lines between the repeats', () => {
  const a = axesOf({ n: 4, mirror: true });
  assert.equal(a.length, 8);
  assert.ok(a.every((th, k) => near(th, (k * Math.PI) / 4)));
  assert.deepEqual(axesOf({ n: 4, mirror: false }).length, 4);
  assert.deepEqual(axesOf({ n: 1, mirror: false }), []);
  assert.equal(axesOf({ n: 1, mirror: true }).length, 2);
});

test('an axis crosses a line where it should, across the back too, but not a rim', () => {
  const net = {
    nodes: [{ th: -0.1, t: 0.2 }, { th: 0.3, t: 0.6 }, { th: 3.0, t: 0.5 }, { th: -3.0, t: 0.5 }, { th: -0.2, t: 1 }, { th: 0.2, t: 1 }],
    edges: [{ a: 0, b: 1 }, { a: 2, b: 3 }, { a: 4, b: 5 }],
  };
  const X = axisCrossings(net, axesOf({ n: 1, mirror: true }));
  assert.equal(X.length, 2);
  assert.ok(near(X[0].th, 0) && near(X[0].t, 0.3) && near(X[0].f, 0.25));
  assert.ok(near(X[1].th, Math.PI) && near(X[1].f, 0.5));
});

test('the nearest point of a line on screen skips what is out of sight', () => {
  const q = nearestOn([[0, 0], [10, 0], null, [10, 20], [20, 20]], 14, 12);
  assert.equal(q.k, 3);
  assert.ok(near(q.f, 0.4) && near(q.d, 8));
  assert.equal(nearestOn([null, [1, 1]], 0, 0), null);
});

test('saved switches are checked, and new ones start on', () => {
  const s = cleanSnap({ nodes: false, axes: 'no', other: true });
  assert.deepEqual(Object.keys(s), SNAPS);
  assert.equal(s.nodes, false);
  assert.equal(s.axes, true);
  assert.ok(Object.values(cleanSnap(undefined)).every(Boolean));
});
