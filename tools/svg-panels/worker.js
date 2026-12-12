// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Runs the panel search and the sheet layout off the main thread.
// In: { id, sourceId, items: [{ d, m, stroke, fill }], frame, gap, fill, sheet, colours }
//   sheet: null, or { width, height, margin, spacing, rotate, scale, mix } in mm (scale: mm per drawing unit;
//   mix: 'together' packs all colours onto shared sheets, 'separate' gives each colour its own).
//   colours: { of: [group id per panel, 0 for none], groups: [{ id, colour }] }.
//   labels: { sheet } caption under each previewed sheet, {n} its number.
// Out: { id, count, inkBox, panelBox, shapes, svg, groups } or { id, error }.
//   shapes: { viewBox, paths: [d per panel] } for painting, sent when the panels change.
//   groups: one per colour in use (or one for all panels): { id, count, svg, preview, overview, sheets, tooLarge };
//     with colours, led by { id: 'all', ... sheetCount } showing every colour together.
//   overview (sheet mode): the drawing with this colour's panels marked with their sheet numbers.
import { flattenPath, applyMatrix, scaleOf, panelize, diagonal, buildSvg, ringsToPath } from './geometry.js';
import { layoutSheets, buildSheetsSvg, buildRowsSvg, buildGridSvg, boundsOf, scaleRings } from './layout.js';

const GAPS = { off: 0, small: 0.002, medium: 0.006, large: 0.015 };
// Panels without a colour, when filling by colour.
const NO_COLOUR = '#d9d9d9';

// Shapes in the root's coordinate system, stroke widths scaled with them.
function shapes(items, tol) {
  return items.map(({ d, m, stroke, fill }) => ({
    lines: flattenPath(d, tol / scaleOf(m)).map((l) => ({ pts: applyMatrix(l.pts, m), closed: l.closed })),
    stroke: stroke && { ...stroke, width: stroke.width * (stroke.fixed ? 1 : scaleOf(m)) },
    fill,
  }));
}

// Everything the drawing puts on the page, strokes at their full width.
function inkBounds(list) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of list) {
    const h = s.stroke ? s.stroke.width / 2 : 0;
    const b = boundsOf(s.lines.map((l) => l.pts));
    minX = Math.min(minX, b.minX - h); minY = Math.min(minY, b.minY - h);
    maxX = Math.max(maxX, b.maxX + h); maxY = Math.max(maxY, b.maxY + h);
  }
  return Number.isFinite(minX) ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY } : null;
}

let cache = null; // { key, panels, size, inkBox }

self.onmessage = ({ data }) => {
  const { id, sourceId, items, frame, gap, fill, sheet, colours, labels = {} } = data;
  try {
    const key = `${sourceId}|${gap}`;
    let fresh = false;
    if (!cache || cache.key !== key) {
      const size = diagonal(shapes(items, Infinity).flatMap((s) => s.lines.map((l) => l.pts)));
      const tol = (size || 1) / 4000;
      const list = shapes(items, tol);
      const { panels } = panelize(list, { gap: (GAPS[gap] ?? GAPS.small) * size, tol });
      cache = { key, panels, size, inkBox: inkBounds(list) };
      fresh = true;
    }
    const { panels, size, inkBox } = cache;
    const pb = boundsOf(panels.map((p) => p.rings[0]));
    const has = Number.isFinite(pb.minX);
    const out = {
      id, count: panels.length, inkBox,
      panelBox: has ? { width: pb.maxX - pb.minX, height: pb.maxY - pb.minY } : null,
      shapes: fresh && has ? {
        viewBox: [pb.minX, pb.minY, pb.maxX - pb.minX, pb.maxY - pb.minY].join(' '),
        paths: panels.map((p) => ringsToPath(p.rings, Math.min(6, Math.max(0, 4 - Math.floor(Math.log10(size || 1000)))))),
      } : null,
      svg: null, groups: [],
    };
    if (!panels.length) { self.postMessage(out); return; }

    // Colour groups in use, in palette order; panels without a colour last.
    const of = colours && colours.of && colours.of.length === panels.length ? colours.of : panels.map(() => 0);
    const palette = new Map(((colours && colours.groups) || []).map((g) => [g.id, g.colour]));
    const used = [...palette.keys()].map((gid) => ({ id: gid, indices: panels.map((_, i) => i).filter((i) => of[i] === gid) })).filter((g) => g.indices.length);
    const none = panels.map((_, i) => i).filter((i) => !palette.has(of[i]));
    const coloured = used.length > 0;
    const groups = coloured ? [...used, ...(none.length ? [{ id: 0, indices: none }] : [])] : [{ id: 0, indices: none }];
    const fillOf = fill === 'groups' && coloured ? (i) => palette.get(of[i]) || NO_COLOUR : null;
    const opts = { frame, fill, size, fillOf };

    if (!sheet) {
      out.svg = buildSvg(panels, { ...opts, groups: coloured ? groups : null });
      out.groups = groups.map((g) => {
        const only = new Set(g.indices);
        return { id: g.id, count: g.indices.length, svg: buildSvg(panels, { ...opts, only }), preview: buildSvg(panels, { ...opts, only, ghost: coloured }), overview: null, sheets: null, tooLarge: 0 };
      });
    } else if (coloured && sheet.mix !== 'separate') {
      // All colours together on shared sheets; each colour step shows its panels there, the rest faint.
      const mm = panels.map((p) => ({ rings: scaleRings(p.rings, sheet.scale), area: p.area * sheet.scale * sheet.scale }));
      const layout = layoutSheets(mm, sheet);
      const sheetOf = new Map();
      layout.sheets.forEach((s, n) => { for (const p of s.parts) sheetOf.set(p.index, n); });
      const groupOf = (i) => (palette.has(of[i]) ? of[i] : 0);
      const sheetOpts = { ...sheet, fill, fillOf };
      const caption = { outlines: true, label: labels.sheet || '' };
      const many = layout.sheets.length > 1;
      const marks = (list) => (many ? list.filter((i) => sheetOf.has(i)).map((i) => ({ i, text: String(sheetOf.get(i) + 1) })) : null);
      out.svg = buildSheetsSvg(layout, mm, { ...sheetOpts, groupOf });
      out.groups = groups.map((g) => {
        const only = new Set(g.indices);
        const on = layout.sheets.map((s, n) => ({ n: n + 1, parts: s.parts.filter((p) => only.has(p.index)), used: s.used })).filter((s) => s.parts.length);
        return {
          id: g.id, count: g.indices.length,
          svg: buildSheetsSvg(layout, mm, { ...sheetOpts, only }),
          preview: buildSheetsSvg(layout, mm, { ...sheetOpts, ...caption, only, ghost: true }),
          overview: buildSvg(panels, { ...opts, only, ghost: true, marks: marks(g.indices) }),
          sheets: on.map((s) => ({ n: s.n, count: s.parts.length, moved: s.parts.filter((p) => p.moved).length, used: s.used, shared: true })),
          tooLarge: layout.tooLarge.filter((i) => only.has(i)).length,
        };
      });
      out.all = {
        preview: buildSheetsSvg(layout, mm, { ...sheetOpts, ...caption }),
        overview: buildSvg(panels, { ...opts, marks: marks(panels.map((_, i) => i)) }),
        sheetCount: layout.sheets.length,
        tooLarge: layout.tooLarge.length,
      };
    } else {
      // Each colour on sheets of its own: one glass or vinyl colour per sheet.
      const mm = panels.map((p) => ({ rings: scaleRings(p.rings, sheet.scale), area: p.area * sheet.scale * sheet.scale }));
      const budget = Math.max(300, 2000 / groups.length);
      const rows = groups.map((g) => {
        const layout = layoutSheets(g.indices.map((i) => mm[i]), { ...sheet, budget });
        // Back to panel numbers in the whole drawing.
        for (const s of layout.sheets) for (const p of s.parts) p.index = g.indices[p.index];
        layout.tooLarge = layout.tooLarge.map((i) => g.indices[i]);
        return { id: g.id, layout };
      });
      const sheetOpts = { ...sheet, fill, fillOf };
      // Sheets are numbered through the whole job: one colour's sheets, then the next.
      let next = 1;
      const firsts = rows.map(({ layout }) => { const f = next; next += layout.sheets.length; return f; });
      const total = next - 1;
      const sheetMarks = (k) => rows[k].layout.sheets.flatMap((s, n) => s.parts.map((p) => ({ i: p.index, text: String(firsts[k] + n) })));
      out.svg = coloured ? buildRowsSvg(rows, mm, sheetOpts) : buildSheetsSvg(rows[0].layout, mm, sheetOpts);
      out.groups = rows.map(({ id: gid, layout }, k) => ({
        id: gid, count: groups[k].indices.length,
        svg: buildSheetsSvg(layout, mm, sheetOpts),
        preview: buildSheetsSvg(layout, mm, { ...sheetOpts, outlines: true, label: labels.sheet || '', first: firsts[k] }),
        // Where this colour's panels sit in the drawing, numbered by sheet when there is more than one.
        overview: buildSvg(panels, { ...opts, only: new Set(groups[k].indices), ghost: true, marks: total > 1 ? sheetMarks(k) : null }),
        sheets: layout.sheets.map((s, n) => ({ n: firsts[k] + n, count: s.parts.length, moved: s.parts.filter((p) => p.moved).length, used: s.used })),
        tooLarge: layout.tooLarge.length,
      }));
      if (coloured) {
        out.all = {
          // All sheets together, in sheet-number order.
          preview: buildGridSvg(rows, mm, { ...sheetOpts, outlines: true, label: labels.sheet || '' }),
          // Every panel numbered with its sheet.
          overview: buildSvg(panels, { ...opts, marks: total > 1 ? rows.flatMap((_, k) => sheetMarks(k)) : null }),
        };
      }
    }
    // With colours, the first step shows them all together.
    if (coloured) {
      const shared = sheet && out.all.sheetCount != null;
      const sheetCount = !sheet ? 0 : shared ? out.all.sheetCount : out.groups.reduce((n, g) => n + g.sheets.length, 0);
      out.groups.unshift({
        id: 'all', count: panels.length, svg: out.svg, preview: sheet ? out.all.preview : out.svg, overview: sheet ? out.all.overview : null,
        sheets: null, sheetCount, tooLarge: shared ? out.all.tooLarge : out.groups.reduce((n, g) => n + g.tooLarge, 0),
      });
      delete out.all;
    }
    self.postMessage(out);
  } catch {
    self.postMessage({ id, error: true });
  }
};
