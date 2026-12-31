// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PAPERS, MAX_SIDE, sheetSpec, fillScale, scaleRange, layout, sheetMarks, labelSpot, parseNumber,
  toSlider, fromSlider, snapScale, readSettings, MM_PER_PT,
} from '../../tools/poster-cutter/logic.js';
import { openSource, buildPoster, buildSample } from '../../tools/poster-cutter/export.js';

const A4 = { paper: 'a4', landscape: false, margin: 10, overlap: 10 };
const page = { w: 210, h: 297 };
const near = (a, b, e = 0.01) => assert.ok(Math.abs(a - b) <= e, `${a} is not ${b}`);

test('filling n sheets gives exactly n sheets, for every paper and overlap', () => {
  for (const paper of Object.keys(PAPERS)) {
    for (const landscape of [false, true]) {
      for (const margin of [0, 10, 30]) {
        for (const overlap of [0, 7, 50]) {
          const s = sheetSpec({ paper, landscape, margin, overlap });
          assert.ok(s.sx > 0 && s.sy > 0, `${paper} leaves no room`);
          for (let n = 1; n <= MAX_SIDE; n++) {
            assert.equal(layout(page, s, { scale: fillScale(page, s, 'cols', n) }).cols, n);
            assert.equal(layout(page, s, { scale: fillScale(page, s, 'rows', n) }).rows, n);
          }
        }
      }
    }
  }
});

test('sheets cover the whole poster wherever it sits, and none is empty', () => {
  const s = sheetSpec(A4);
  for (let scale = 0.3; scale < 6; scale += 0.137) {
    for (const align of [0, 0.5, 1]) {
      const l = layout(page, s, { scale, alignX: align, alignY: align });
      assert.ok(l.x >= 0 && l.x + l.w <= l.gridW + 0.02);
      assert.ok(l.y >= 0 && l.y + l.h <= l.gridH + 0.02);
      assert.ok(l.x < s.w && l.x + l.w > (l.cols - 1) * s.sx);
    }
  }
});

test('an A4 page two sheets wide', () => {
  const s = sheetSpec(A4);
  const l = layout(page, s, { scale: fillScale(page, s, 'cols', 2) });
  near(l.w, 370);
  assert.deepEqual([l.cols, l.rows], [2, 2]);
});

test('the size range never passes the sheet limit', () => {
  const s = sheetSpec(A4);
  for (const p of [page, { w: 841, h: 1189 }, { w: 50, h: 2000 }, { w: 20, h: 20 }]) {
    const r = scaleRange(p, s);
    assert.ok(r.min < r.max);
    const l = layout(p, s, { scale: r.max });
    assert.ok(l.cols <= MAX_SIDE && l.rows <= MAX_SIDE);
    near(fromSlider(toSlider(1.5, r), r), 1.5, 1e-9);
  }
});

test('dragging near a whole number of sheets snaps to it', () => {
  const s = sheetSpec(A4);
  const r = scaleRange(page, s);
  const full = fillScale(page, s, 'cols', 3);
  assert.deepEqual(snapScale(full * 1.01, page, s, r), { scale: full, fit: { axis: 'cols', n: 3 } });
  assert.equal(snapScale(1.003, page, s, r).scale, 1);
});

test('marks: trim ticks left and top, glue lines right and bottom', () => {
  const s = sheetSpec(A4);
  const l = layout(page, s, { scale: fillScale(page, s, 'cols', 2) });
  const kinds = (r, c, skip) => sheetMarks(l, r, c, skip).map((m) => (m.dash ? 'glue' : 'tick')).join(' ');
  assert.equal(kinds(0, 0), 'glue glue');
  assert.equal(kinds(1, 1), 'tick tick tick tick');
  assert.equal(kinds(0, 0, new Set(['0,1'])), 'glue');
  assert.equal(sheetMarks(layout(page, sheetSpec({ ...A4, margin: 0, overlap: 0 }), { scale: 2 }), 1, 1).length, 0);
  assert.equal(labelSpot(sheetSpec({ ...A4, margin: 0 })), null);
});

test('typed numbers', () => {
  assert.equal(parseNumber(' 12,5 '), 12.5);
  assert.equal(parseNumber('.5'), 0.5);
  for (const bad of ['', '-3', '1e9', 'abc', '1.2.3']) assert.ok(Number.isNaN(parseNumber(bad)));
});

test('saved settings are checked', () => {
  assert.equal(readSettings(null).paper, 'a4');
  assert.equal(readSettings(null, true).paper, 'letter');
  assert.deepEqual(readSettings({ paper: 'toString', unit: 'mile', margin: 900, overlap: 'x', marks: 1 }), {
    paper: 'a4', unit: 'cm', margin: 30, overlap: 10, marks: true, labels: true,
  });
});

test('the exported PDF has one page per selected sheet, and the page is stored once', async () => {
  const source = await openSource(await buildSample('sample'));
  const s = sheetSpec(A4);
  const scale = fillScale(page, s, 'cols', 3);
  const lay = layout(page, s, { scale });
  const total = lay.cols * lay.rows;
  const options = {
    pageIndex: 0, view: [0, 0, 595.28, 841.89], transform: [1, 0, 0, -1, 0, 841.89], scale, lay, marks: true, labels: true,
  };
  const all = await openSource(await buildPoster(source, { ...options, skipped: [] }));
  assert.equal(all.getPageCount(), total);
  near(all.getPage(0).getWidth() * MM_PER_PT, 210);
  const forms = all.context.enumerateIndirectObjects().filter(([, o]) => String(o.dict ?? '').includes('/Form'));
  assert.equal(forms.length, 1);
  const some = await openSource(await buildPoster(source, { ...options, skipped: ['0,0', '1,2'] }));
  assert.equal(some.getPageCount(), total - 2);
});
