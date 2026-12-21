// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPacker, layoutSheets } from '../../tools/svg-panels/layout.js';
import { createSearch, createOptimiser, localRunner, portClient, better, POPULATION } from '../../tools/svg-panels/search.js';

const rect = (x, y, w, h) => ({ rings: [[x, y, x + w, y, x + w, y + h, x, y + h]], area: w * h });
const tri = (x, y, s) => ({ rings: [[x, y, x + s, y, x, y + s]], area: (s * s) / 2 });
const sheet = { width: 100, height: 100, margin: 5, spacing: 2 };
// A drawing larger than the sheet, of rectangles and triangles in a few sizes.
const panels = [];
for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) panels.push((i + j) % 3 ? rect(i * 34, j * 34, 30 - (i % 3) * 6, 30 - (j % 2) * 8) : tri(i * 34, j * 34, 30));
const isPermutation = (order, n) => order.length === n && new Set(order).size === n && order.every((k) => k >= 0 && k < n);

test('scores: fewer sheets first, then less of the last sheet', () => {
  assert.ok(better([2, 900], [3, 10]));
  assert.ok(better([2, 10], [2, 900]));
  assert.ok(!better([2, 10], [2, 10]));
  assert.ok(better([5, 5], null));
});

test('the packer lays out any attempt, and only uses the angle an attempt forces', () => {
  const packer = createPacker(panels, sheet);
  const { info } = packer;
  assert.equal(info.count, panels.length);
  assert.equal(info.orders.length, 3);
  for (const order of info.orders) assert.ok(isPermutation(order, info.count));
  const a = packer.run({ order: info.orders[0], later: false, win: 0, pull: 'top', turn: null });
  assert.equal(a.score[0], a.sheets.length);
  assert.equal(a.sheets.flatMap((s) => s.parts).length, panels.length);
  // Forced angles: still every panel placed, on valid sheets.
  const turn = info.angles.map((n, k) => (k % 2 ? n - 1 : -1));
  const b = packer.run({ order: info.orders[1], later: true, win: 0, pull: 'box', turn });
  assert.equal(b.sheets.flatMap((s) => s.parts).map((p) => p.index).sort((x, y) => x - y).join(), panels.map((_, i) => i).join());
});

test('the search starts with the fixed starts, then breeds new orders from the best', () => {
  const { info } = createPacker(panels, sheet);
  const search = createSearch(info, { seed: 7 });
  const seen = new Set();
  const starts = [];
  for (let a = search.next(); a && !a.turn && starts.length < 20; a = search.next()) {
    starts.push(a);
    search.report(a, [3, 1000 + starts.length]);
    if (starts.length === 6 + info.windows - 1) break;
  }
  assert.ok(starts.length >= 6, 'orders × later sheets keeping the layout or not');
  for (const a of starts) assert.equal(a.pull, 'top');
  // Children: whole orders, valid angles, never the same attempt twice.
  for (let n = 0; n < 200; n++) {
    const a = search.next();
    assert.ok(a, 'something new to try');
    assert.ok(isPermutation(a.order, info.count));
    if (a.turn) a.turn.forEach((v, k) => assert.ok(v >= -1 && v < info.angles[k]));
    assert.ok(['top', 'box', 'nestle'].includes(a.pull));
    const key = JSON.stringify(a);
    assert.ok(!seen.has(key));
    seen.add(key);
    search.report(a, [3, 500 + (n % 17)]);
  }
  assert.equal(search.attempts, starts.length + 200);
  assert.deepEqual(search.best.score, [3, 500]);
  // Compaction: the best attempt in the styles not yet tried with it, once.
  const more = search.compaction();
  assert.ok(more.length <= 2 && more.every((a) => a.order === search.best.attempt.order || a.order.join() === search.best.attempt.order.join()));
  assert.equal(search.compaction().length, 0);
});

test('the population keeps only the fittest, so children come from good parents', () => {
  const order = [0, 1, 2, 3, 4, 5, 6, 7];
  const info = { count: 8, windows: 1, angles: order.map(() => 1), orders: [order, order.slice().reverse(), [3, 5, 7, 1, 6, 4, 2, 0]] };
  const search = createSearch(info, { seed: 3 });
  // Attempts whose order starts with panel 0 are much better: by chance, 1 in 8 would.
  let good = 0, later = 0, n = 0;
  for (let a = search.next(); a && n < 400; a = search.next(), n++) {
    search.report(a, a.order[0] === 0 ? [1, a.order[1]] : [2, 0]);
    if (n >= 100) { later++; if (a.order[0] === 0) good++; }
  }
  assert.ok(later > 200 && good / later > 0.5, `${good} of ${later} later children start well`);
  assert.ok(POPULATION >= 10 && POPULATION <= 20);
});

test('a tiny drawing runs out of new attempts instead of repeating them', () => {
  const info = { count: 2, windows: 1, angles: [1, 1], orders: [[0, 1], [1, 0], [0, 1]] };
  const search = createSearch(info, { seed: 1 });
  let n = 0;
  for (let a = search.next(); a; a = search.next()) { search.report(a, [1, n]); if (++n > 100) break; }
  assert.ok(n < 100, `${n} attempts`);
});

test('the optimiser runs on several runners, finds a layout at once, and can carry on', async () => {
  const packer = createPacker(panels, sheet);
  const runners = [localRunner(packer), localRunner(packer), localRunner(packer)];
  const opt = createOptimiser(packer.info, runners, { seed: 2 });
  let found = 0;
  const made = await opt.round(0, { onBetter: () => found++ });
  assert.ok(made >= 1 && found >= 1 && opt.best);
  const first = opt.best.score;
  assert.equal(opt.best.sheets.flatMap((s) => s.parts).length, panels.length);
  await opt.round(300);
  assert.ok(!better(first, opt.best.score), 'carrying on never makes it worse');
  // Stopped at once: no new exploration, no compaction.
  const before = opt.attempts;
  assert.equal(await opt.round(5000, { stop: () => true }), 0);
  assert.equal(opt.attempts, before);
  // At least as good as the one-thread search with the same time.
  const sync = layoutSheets(panels, { ...sheet, budget: 300 });
  assert.ok(opt.best.score[0] <= sync.sheets.length);
});

test('workers answer through ports: panels once, then attempts; a failed worker gives errors, not a hang', async () => {
  // A worker in this thread, speaking pack-worker.js's messages.
  const packers = new Map();
  const client = portClient((m) => queueMicrotask(() => {
    if (m.panels) { const p = createPacker(m.panels, m.sheet); packers.set(m.key, p); client.receive({ n: m.n, info: p.info, tooLarge: p.tooLarge }); return; }
    const r = packers.get(m.key).run(m.attempt);
    client.receive({ n: m.n, score: r.score, sheets: better(r.score, m.best) ? r.sheets : null });
  }));
  const { info } = await client.init('a', panels, sheet);
  const opt = createOptimiser(info, [client.runner('a')], { seed: 1 });
  await opt.round(50);
  assert.ok(opt.best && opt.best.sheets.length);
  const dead = portClient(() => {});
  const pending = dead.runner('x').run({ order: [] }, null);
  dead.fail();
  assert.deepEqual(await pending, { error: true });
  assert.deepEqual(await dead.init('x', [], sheet), { error: true });
});

test('scores: with equal sheets, less panel area left for the last sheet beats a smaller last box', () => {
  assert.ok(better([3, 100, 9000], [3, 400, 10]));
  assert.ok(better([3, 100, 10], [3, 100, 9000]));
  assert.ok(!better([3, 100, 10], [3, 100, 10]));
  assert.ok(better([2, 900, 900], [3, 0, 0]));
});

test('the packer reports the panels on its last sheet, and the search tries them first', () => {
  const packer = createPacker(panels, sheet);
  const r = packer.run({ order: packer.info.orders[0], later: false, win: 0, pull: 'top', turn: null });
  assert.equal(r.score.length, 3);
  assert.ok(Array.isArray(r.last));
  const lastIndices = r.sheets.at(-1).parts.filter((p) => p.moved).length;
  assert.equal(r.last.length, lastIndices);
  // A search told that panels 5 and 3 ended up on the last of two sheets.
  const info = { count: 8, windows: 1, angles: new Array(8).fill(4), orders: [[0, 1, 2, 3, 4, 5, 6, 7]] };
  const search = createSearch(info, { seed: 3 });
  for (let a = search.next(); a && a.pull === 'top' && !a.turn && a.order.join() === '0,1,2,3,4,5,6,7'; a = search.next()) {
    search.report(a, [2, 50, 100], [5, 3]);
  }
  const orders = new Set();
  for (let n = 0; n < 200; n++) {
    const a = search.next();
    if (!a) break;
    assert.ok(isPermutation(a.order, 8));
    orders.add(a.order.join());
  }
  // The leftovers first, the rest in their order; or one of them first.
  assert.ok(orders.has('5,3,0,1,2,4,6,7'));
  assert.ok(orders.has('5,0,1,2,3,4,6,7') || orders.has('3,0,1,2,4,5,6,7'));
});
