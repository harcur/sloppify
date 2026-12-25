// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import { pinchStart, pinchMove, loupeAt } from '../../tools/lamp-panels/touch.js';

const P = (x, y) => ({ x, y });

test('a pinch zooms only, however the fingers drift, once it is settled', () => {
  const p = pinchStart(P(100, 100), P(200, 100));
  assert.equal(pinchMove(p, P(98, 100), P(203, 100)), null);
  assert.ok(Math.abs(pinchMove(p, P(90, 100), P(210, 100)).scale - 120 / 112) < 1e-9);
  const m = pinchMove(p, P(80, 104), P(220, 104));
  assert.equal(m.mode, 'zoom');
  assert.ok(Math.abs(m.scale - 140 / 120) < 1e-9);
  assert.equal(m.dy, 4);
  assert.equal(pinchMove(p, P(80, 160), P(220, 160)).mode, 'zoom');
});

test('two fingers sliding together turn, and never zoom', () => {
  const p = pinchStart(P(100, 100), P(200, 100));
  pinchMove(p, P(120, 100), P(220, 100));
  const m = pinchMove(p, P(130, 100), P(236, 100));
  assert.equal(m.mode, 'turn');
  assert.equal(m.scale, 1);
  assert.equal(m.dx, 13);
});

test('the magnifier stays in the view and off the finger', () => {
  for (const [x, y] of [[5, 5], [200, 20], [395, 300], [200, 590], [390, 10]]) {
    const l = loupeAt(x, y, 400, 600, 136);
    assert.ok(l.left >= 0 && l.left + 136 <= 400 && l.top >= 0 && l.top + 136 <= 600, `${x},${y}`);
    assert.ok(!(x > l.left - 20 && x < l.left + 156 && y > l.top - 20 && y < l.top + 156), `${x},${y} covered`);
  }
});
