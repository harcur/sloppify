// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutSheets, buildSheetsSvg, buildRowsSvg, buildGridSvg, mmPerUnit, rasterize, boundsOf } from '../../tools/svg-panels/layout.js';

const rect = (x, y, w, h) => ({ rings: [[x, y, x + w, y, x + w, y + h, x, y + h]], area: w * h });
const boxOf = (p) => boundsOf([p.rings[0]]);
const sheet = { width: 100, height: 100, margin: 5, spacing: 2 };

// Every panel on a sheet lies inside its margins, and moved panels keep the spacing from all others.
function assertValid(layout, { width, height, margin, spacing }) {
  for (const s of layout.sheets) {
    const boxes = s.parts.map((p) => ({ ...boxOf(p), moved: p.moved }));
    for (const b of boxes) {
      assert.ok(b.minX >= margin - 1e-6 && b.minY >= margin - 1e-6, 'inside the top-left margin');
      assert.ok(b.maxX <= width - margin + 1e-6 && b.maxY <= height - margin + 1e-6, 'inside the bottom-right margin');
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        if (!boxes[i].moved && !boxes[j].moved) continue;
        const a = boxes[i], b = boxes[j];
        const gap = Math.max(b.minX - a.maxX, a.minX - b.maxX, b.minY - a.maxY, a.minY - b.maxY);
        assert.ok(gap >= spacing - 1e-6, `panels ${i} and ${j} are ${gap} apart`);
      }
    }
  }
}

test('a drawing that fits keeps its own layout on one sheet', () => {
  const panels = [rect(100, 200, 40, 40), rect(140, 200, 40, 40), rect(100, 240, 40, 40), rect(140, 240, 40, 40)];
  const layout = layoutSheets(panels, sheet);
  assert.equal(layout.sheets.length, 1);
  const parts = layout.sheets[0].parts;
  assert.equal(parts.length, 4);
  assert.ok(parts.every((p) => !p.moved));
  // Same relative positions, moved as one piece to the top-left margin.
  assert.deepEqual(parts.map((p) => [boxOf(p).minX, boxOf(p).minY]), [[5, 5], [45, 5], [5, 45], [45, 45]]);
});

test('panels that don’t fit move into free space on the same sheet first', () => {
  const panels = [0, 1, 2, 3].map((i) => rect(i * 40, 0, 40, 40));
  const layout = layoutSheets(panels, sheet);
  assert.equal(layout.sheets.length, 1);
  assert.equal(layout.sheets[0].parts.filter((p) => p.moved).length, 2);
  assertValid(layout, sheet);
});

test('extra sheets are used only when needed, with spacing and margins kept', () => {
  const panels = [...Array(9)].map((_, i) => rect((i % 3) * 45, Math.floor(i / 3) * 45, 45, 45));
  const layout = layoutSheets(panels, sheet);
  assert.equal(layout.sheets.reduce((n, s) => n + s.parts.length, 0), 9);
  assert.deepEqual(layout.tooLarge, []);
  assertValid(layout, sheet);
});

test('extra sheets are packed towards the top left', () => {
  const panels = [rect(0, 0, 90, 90), ...[...Array(4)].map((_, i) => rect(100 + i * 12, 0, 10, 10))];
  const layout = layoutSheets(panels, sheet);
  assert.equal(layout.sheets.length, 2);
  const second = layout.sheets[1];
  assert.equal(second.parts.length, 4);
  assert.ok(second.used.height < 20, `uses ${second.used.height} mm of height`);
  assertValid(layout, sheet);
});

test('a small panel can go inside a large panel’s hole', () => {
  const frame = { rings: [[0, 0, 90, 0, 90, 90, 0, 90], [20, 20, 70, 20, 70, 70, 20, 70]], area: 8100 - 2500 };
  const layout = layoutSheets([frame, rect(200, 0, 30, 30)], sheet);
  assert.equal(layout.sheets.length, 1);
  assertValid({ sheets: [{ parts: layout.sheets[0].parts.filter((p) => p.moved) }] }, sheet);
});

test('panels are turned to fit, unless turning is off', () => {
  const bar = [rect(0, 0, 80, 20)];
  const tall = { width: 50, height: 100, margin: 0, spacing: 0 };
  const turned = layoutSheets(bar, tall);
  assert.equal(turned.sheets.length, 1);
  const b = boxOf(turned.sheets[0].parts[0]);
  assert.ok(Math.abs(b.maxX - b.minX - 20) < 1e-6 && Math.abs(b.maxY - b.minY - 80) < 1e-6);
  assert.deepEqual(layoutSheets(bar, { ...tall, rotate: false }).tooLarge, [0]);
});

test('panels may turn to any angle: a bar too long for the sheet fits on the diagonal', () => {
  // 120 long on a 90 x 90 usable area: only a slant fits.
  const bar = [rect(0, 0, 120, 6)];
  const layout = layoutSheets(bar, { ...sheet, budget: 0 });
  assert.deepEqual(layout.tooLarge, []);
  assert.equal(layout.sheets[0].parts.length, 1);
  assertValid(layout, sheet);
});

test('a slanted panel is turned to lie flat, so more of them fit', () => {
  // Bars drawn at 30 degrees, each 70 x 12: at their own angle they take 66 x 45 boxes.
  const slanted = [...Array(6)].map((_, i) => {
    const a = Math.PI / 6, c = Math.cos(a), s = Math.sin(a), ox = i * 100;
    const pts = [[0, 0], [70, 0], [70, 12], [0, 12]].flatMap(([x, y]) => [ox + x * c - y * s, x * s + y * c]);
    return { rings: [pts], area: 840 };
  });
  const layout = layoutSheets(slanted, { ...sheet, budget: 0 });
  const moved = layout.sheets.flatMap((s) => s.parts.filter((p) => p.moved));
  assert.ok(moved.length >= 4);
  for (const p of moved) {
    const b = boxOf(p), w = b.maxX - b.minX, h = b.maxY - b.minY;
    assert.ok(Math.abs(Math.max(w, h) - 70) < 0.01 && Math.abs(Math.min(w, h) - 12) < 0.01, `moved bar is ${w} x ${h}`);
  }
});

test('a sheet smaller than its margins places nothing', () => {
  const layout = layoutSheets([rect(0, 0, 1, 1)], { width: 10, height: 10, margin: 5 });
  assert.equal(layout.sheets.length, 0);
  assert.equal(layout.error, 'sheet');
});

test('rasters cover the shape and its spacing', () => {
  const r = rasterize([[0, 0, 10, 0, 10, 10, 0, 10]], 1, 2);
  assert.equal(r.w, 15);
  assert.equal(r.h, 15);
  assert.deepEqual(r.spans[7], [0, 14]);
});

test('drawing scale comes from the root width and viewBox', () => {
  assert.equal(mmPerUnit({ width: '210mm', viewBox: '0 0 105 50' }), 2);
  assert.ok(Math.abs(mmPerUnit({ width: '8.5in', viewBox: '0 0 850 1100' }) - 0.254) < 1e-9);
  assert.equal(mmPerUnit({}), 25.4 / 96);
  assert.equal(mmPerUnit({ width: '100%', viewBox: '0 0 10 10' }), 25.4 / 96);
});

test('one SVG in millimetres, a group per sheet, too-large panels apart', () => {
  const panels = [rect(0, 0, 90, 90), rect(100, 0, 90, 90), rect(0, 100, 200, 10)];
  const layout = layoutSheets(panels, sheet);
  const svg = buildSheetsSvg(layout, panels, sheet);
  assert.match(svg, /width="\d+(\.\d+)?mm" height="\d+(\.\d+)?mm"/);
  assert.match(svg, /<g id="sheet-1">/);
  assert.match(svg, /<g id="sheet-2">/);
  assert.match(svg, /<g id="too-large">/);
  assert.equal((svg.match(/<path /g) || []).length, 3);
  assert.doesNotMatch(svg, /<rect/);
  assert.match(buildSheetsSvg(layout, panels, { ...sheet, outlines: true }), /<rect class="sheet-edge"/);
});

test('sheets for several colours: one row each, stacked, groups named by colour and sheet', () => {
  const panels = [rect(0, 0, 40, 40), rect(50, 0, 40, 40), rect(0, 50, 40, 40)];
  const rows = [{ id: 1, indices: [0, 2] }, { id: 2, indices: [1] }].map(({ id, indices }) => {
    const layout = layoutSheets(indices.map((i) => panels[i]), { ...sheet, budget: 0 });
    for (const s of layout.sheets) for (const p of s.parts) p.index = indices[p.index];
    return { id, layout };
  });
  const svg = buildRowsSvg(rows, panels, sheet);
  assert.match(svg, /<g id="colour-1">\n<g id="colour-1-sheet-1">/);
  assert.match(svg, /<g id="colour-2">\n<g id="colour-2-sheet-1">/);
  assert.match(svg, /id="colour-2-panel-2"/);
  // Two rows of one 100 mm sheet each, with a gap between them.
  assert.match(svg, /viewBox="0 0 100 216"/);
});

test('sheet previews can caption each sheet with its number', () => {
  const panels = [rect(0, 0, 90, 90), rect(100, 0, 90, 90)];
  const layout = layoutSheets(panels, { ...sheet, budget: 0 });
  const svg = buildSheetsSvg(layout, panels, { ...sheet, outlines: true, label: 'Sheet {n}' });
  assert.match(svg, />Sheet 1<\/text>/);
  assert.match(svg, />Sheet 2<\/text>/);
  assert.doesNotMatch(buildSheetsSvg(layout, panels, { ...sheet, label: 'Sheet {n}' }), /<text/);
});

test('all colours together: every sheet in one grid, numbered through, too-large panels below', () => {
  const panels = [rect(0, 0, 40, 40), rect(50, 0, 40, 40), rect(0, 50, 40, 40), rect(0, 100, 200, 10)];
  const rows = [{ id: 1, indices: [0] }, { id: 2, indices: [1] }, { id: 3, indices: [2, 3] }].map(({ id, indices }) => {
    const layout = layoutSheets(indices.map((i) => panels[i]), { ...sheet, budget: 0 });
    for (const s of layout.sheets) for (const p of s.parts) p.index = indices[p.index];
    layout.tooLarge = layout.tooLarge.map((i) => indices[i]);
    return { id, layout };
  });
  const svg = buildGridSvg(rows, panels, { ...sheet, outlines: true, label: 'Sheet {n}' });
  for (const n of [1, 2, 3]) assert.match(svg, new RegExp(`>Sheet ${n}</text>`));
  // Three 100 mm sheets side by side (wider than tall), not stacked in a column.
  const [, , w, h] = svg.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  assert.ok(w > 300 && h < w, `grid is ${w} x ${h}`);
  assert.match(svg, /id="all-too-large"/);
});

test('shared sheets: one colour in full, others faint, and colour groups within each sheet', () => {
  const panels = [rect(0, 0, 40, 40), rect(50, 0, 40, 40)];
  const layout = layoutSheets(panels, { ...sheet, budget: 0 });
  const fillOf = (i) => ['#ff0000', '#0000ff'][i];
  const grouped = buildSheetsSvg(layout, panels, { ...sheet, fillOf, groupOf: (i) => i + 1 });
  assert.match(grouped, /<g id="sheet-1-colour-1">\n<path id="panel-1" fill="#ff0000"/);
  assert.match(grouped, /<g id="sheet-1-colour-2">\n<path id="panel-2" fill="#0000ff"/);
  const faint = buildSheetsSvg(layout, panels, { ...sheet, fillOf, only: new Set([1]), ghost: true });
  assert.match(faint, /<path fill="#ff0000" fill-opacity="0.3"/);
  assert.match(faint, /<path id="panel-2" fill="#0000ff"/);
  const alone = buildSheetsSvg(layout, panels, { ...sheet, fillOf, only: new Set([1]) });
  assert.equal((alone.match(/<path /g) || []).length, 1);
});
