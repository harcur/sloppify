// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Runs the panel search and the sheet layout off the main thread.
// In: { id, sourceId, items: [{ d, m, stroke, fill }], frame, gap, fill, sheet, colours }
//   sheet: null, or { width, height, margin, spacing, rotate, scale, mix } in mm (scale: mm per drawing unit;
//   mix: 'together' packs all colours onto shared sheets, 'separate' gives each colour its own).
//   colours: { of: [group id per panel, 0 for none], groups: [{ id, colour }] }.
//   labels: { sheet } caption under each previewed sheet, {n} its number.
//   Then, in sheet mode: { keep: id } searches on for better layouts until { stop: id }.
// Out: { id, count, inkBox, panelBox, shapes, svg, groups, progress } or { id, error }.
//   While searching on: { id, progress } now and then, the full result again with
//   improved: true for every better layout, and { id, done, exhausted, progress } at the end.
//   progress (sheet mode): { attempts, sheets, use } (use: share of the last sheet used, 0 to 1).
//   shapes: { viewBox, paths: [d per panel] } for painting, sent when the panels change.
//   groups: one per colour in use (or one for all panels): { id, count, svg, preview, overview, sheets, tooLarge };
//     with colours, led by { id: 'all', ... sheetCount } showing every colour together.
//   overview (sheet mode): the drawing with this colour's panels marked with their sheet numbers.
import { flattenPath, applyMatrix, scaleOf, panelize, diagonal, buildSvg, ringsToPath } from './geometry.js';
import { createPacker, buildSheetsSvg, buildRowsSvg, buildGridSvg, boundsOf, scaleRings } from './layout.js';
import { createOptimiser, portClient, localRunner, searchSync } from './search.js';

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

// Layout attempts run on several pack workers at once (2 to 8, one per core),
// or in this worker when it can't start workers of its own.
let pool = null;
function packPool() {
  if (pool) return pool;
  pool = [];
  const n = Math.min(8, Math.max(2, (self.navigator && self.navigator.hardwareConcurrency) || 2));
  try {
    if (typeof Worker === 'function') {
      for (let i = 0; i < n; i++) {
        const w = new Worker(new URL('./pack-worker.js', import.meta.url), { type: 'module' });
        const client = portClient((m) => w.postMessage(m));
        w.onmessage = ({ data }) => client.receive(data);
        w.onerror = () => client.fail();
        pool.push(client);
      }
    }
  } catch { pool = []; }
  return pool;
}

let keys = 0;
// A search for one set of panels (mm), sending back to drawing-wide panel numbers.
async function startSearch(panels, indices, sheet) {
  const key = ++keys;
  const clients = packPool();
  let info = null, tooLarge = [], runners = [], local = null;
  if (clients.length) {
    const answers = await Promise.all(clients.map((c) => c.init(key, panels, sheet)));
    const ok = answers.findIndex((a) => !a.error);
    if (ok >= 0) {
      ({ info, tooLarge } = answers[ok]);
      runners = clients.filter((_, i) => !answers[i].error).map((c) => c.runner(key));
    }
  }
  if (!info) {
    local = createPacker(panels, sheet);
    ({ info, tooLarge } = local);
    runners = [localRunner(local)];
  }
  const opt = createOptimiser(info, runners, { seed: key });
  return {
    opt, indices, area: sheet.width * sheet.height,
    // A pack worker failed on the first round: lay out here instead.
    async rescue(budget) {
      if (opt.best) return;
      local = local || createPacker(panels, sheet);
      const best = searchSync(local, budget, key);
      this.fallback = best;
    },
    get best() { return opt.best || this.fallback || null; },
    layout() {
      const best = this.best;
      return {
        sheets: (best ? best.sheets : []).map((s) => ({ ...s, parts: s.parts.map((p) => ({ ...p, index: indices[p.index] })) })),
        tooLarge: tooLarge.map((i) => indices[i]),
      };
    },
  };
}

// Searches done so far, for the progress line: total sheets, and the share of the last sheets used.
function progressOf(job) {
  let sheets = 0, use = 0, attempts = 0;
  for (const s of job.searches) {
    const best = s.best;
    attempts += s.opt.attempts;
    if (!best) continue;
    sheets += best.score[0];
    use += best.score[1] / s.area;
  }
  return { attempts, sheets, use: job.searches.length ? use / job.searches.length : 0 };
}

let job = null; // the latest sheet-mode job: { id, searches, render, stopped, running }

let cache = null; // { key, panels, size, inkBox }

self.onmessage = async ({ data }) => {
  if (data.keep != null) { keepOn(data.keep); return; }
  if (data.stop != null) { if (job && job.id === data.stop) job.stopped = true; return; }
  const { id, fill, sheet, labels = {} } = data;
  if (job) { job.stopped = true; job = null; }
  try {
    const out = panelsOut(data);
    const { panels } = cache;
    if (!panels.length || !sheet) { self.postMessage(out); return; }

    // Sheet mode: search for a layout, then draw it.
    const { groups, coloured, fillOf, opts, palette, of } = out.ctx;
    const mm = panels.map((p) => ({ rings: scaleRings(p.rings, sheet.scale), area: p.area * sheet.scale * sheet.scale }));
    const together = !coloured || sheet.mix !== 'separate';
    // Together: one layout of all panels. Own sheets: one per colour, the budget shared.
    const sets = together ? [panels.map((_, i) => i)] : groups.map((g) => g.indices);
    const budget = together ? 2000 : Math.max(300, 2000 / sets.length);
    const searches = [];
    for (const indices of sets) {
      const search = await startSearch(indices.map((i) => mm[i]), indices, sheet);
      await search.opt.round(budget * 0.6);
      await search.rescue(budget);
      searches.push(search);
    }
    const render = () => {
      const o = { ...out };
      delete o.ctx;
      drawSheets(o, { panels, mm, groups, coloured, fillOf, opts, palette, of, fill, sheet, labels, together, layouts: searches.map((x) => x.layout()) });
      return o;
    };
    job = { id, searches, render, stopped: false, running: false };
    self.postMessage({ ...render(), progress: progressOf(job) });
  } catch {
    self.postMessage({ id, error: true });
  }
};

// Searches on for better layouts, a round at a time (taking turns between
// colours with own sheets), until asked to stop or nothing new is left to try.
async function keepOn(id) {
  const current = job;
  if (!current || current.id !== id || current.running) return;
  current.running = true;
  current.stopped = false;
  let dirty = false, exhausted = false;
  const send = () => {
    if (current.stopped && job !== current) return;
    if (dirty) { dirty = false; self.postMessage({ ...current.render(), improved: true, progress: progressOf(current) }); }
    else self.postMessage({ id, progress: progressOf(current) });
  };
  const timer = setInterval(send, 500);
  try {
    let turn = 0, idle = 0;
    while (!current.stopped) {
      const search = current.searches[turn++ % current.searches.length];
      const made = await search.opt.round(1500, { stop: () => current.stopped, onBetter: () => { dirty = true; } });
      idle = made ? 0 : idle + 1;
      if (idle >= current.searches.length) { exhausted = true; break; }
    }
  } catch { /* a failed round ends the search; the best layout so far stands */ }
  clearInterval(timer);
  current.running = false;
  if (job !== current) return;
  send();
  self.postMessage({ id, done: true, exhausted, progress: progressOf(current) });
}

// Panels for a job (cached while the drawing and gap stay the same), and the
// result without sheets. ctx: what drawing sheets needs.
function panelsOut({ id, sourceId, items, frame, gap, fill, sheet, colours }) {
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
  if (!panels.length) return out;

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
    if (coloured) addAll(out, null);
    return out;
  }
  out.ctx = { groups, coloured, fillOf, opts, palette, of };
  return out;
}

// With colours, the first step shows them all together.
function addAll(out, sheet, all = null) {
  const shared = sheet && all.sheetCount != null;
  const sheetCount = !sheet ? 0 : shared ? all.sheetCount : out.groups.reduce((n, g) => n + g.sheets.length, 0);
  out.groups.unshift({
    id: 'all', count: out.count, svg: out.svg, preview: sheet ? all.preview : out.svg, overview: sheet ? all.overview : null,
    sheets: null, sheetCount, tooLarge: shared ? all.tooLarge : out.groups.reduce((n, g) => n + g.tooLarge, 0),
  });
}

// The sheets output of a job, from its layouts (one, or one per colour).
function drawSheets(out, { panels, mm, groups, coloured, fillOf, opts, palette, of, fill, sheet, labels, together, layouts }) {
  const sheetOpts = { ...sheet, fill, fillOf };
  let all = null;
  if (together && coloured) {
    // All colours together on shared sheets; each colour step shows its panels there, the rest faint.
    const layout = layouts[0];
    const sheetOf = new Map();
    layout.sheets.forEach((s, n) => { for (const p of s.parts) sheetOf.set(p.index, n); });
    const groupOf = (i) => (palette.has(of[i]) ? of[i] : 0);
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
    all = {
      preview: buildSheetsSvg(layout, mm, { ...sheetOpts, ...caption }),
      overview: buildSvg(panels, { ...opts, marks: marks(panels.map((_, i) => i)) }),
      sheetCount: layout.sheets.length,
      tooLarge: layout.tooLarge.length,
    };
  } else {
    // Each colour on sheets of its own: one glass or vinyl colour per sheet.
    // One layout per colour, or one of all panels without colours.
    const rows = layouts.map((layout, k) => ({ id: groups[k].id, layout }));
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
      all = {
        // All sheets together, in sheet-number order.
        preview: buildGridSvg(rows, mm, { ...sheetOpts, outlines: true, label: labels.sheet || '' }),
        // Every panel numbered with its sheet.
        overview: buildSvg(panels, { ...opts, marks: total > 1 ? rows.flatMap((_, k) => sheetMarks(k)) : null }),
      };
    }
  }
  if (coloured) addAll(out, sheet, all);
}
