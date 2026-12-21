// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Benchmark for svg panels' sheet layout. Dev only, never deployed.
//
// Makes drawings of random cubic curves inside a frame (stroke width 1, 5 to 9
// curves each way, 180 to 300 mm wide), finds their panels and lays them out
// on sheets smaller than the drawing (120 to 300 mm, margin 5, spacing 2).
// Reports the total sheets and the average share of the last sheet used.
//
//   node scripts/bench-svg-panels.mjs                 this version, parallel workers, 2 s each
//   node scripts/bench-svg-panels.mjs --base <dir>    another version's layout.js and geometry.js, in one thread
//   options: --budget <ms> (2000), --keep <ms> (carry on searching, this version only),
//            --workers <n> (default: CPU count, 2 to 8), --drawings <n> (7), --only <n> (one drawing), --seed <n> (1)
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const tool = new URL('../tools/svg-panels/', import.meta.url);

if (!isMainThread) {
  // A pack worker, as the page runs it.
  globalThis.self = { postMessage: (m) => parentPort.postMessage(m) };
  await import(new URL('pack-worker.js', tool));
  parentPort.on('message', (data) => globalThis.self.onmessage({ data }));
} else {
  const arg = (name, d) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : d; };
  const budget = Number(arg('budget', 2000));
  const keep = Number(arg('keep', 0));
  const count = Number(arg('drawings', 7));
  const seed0 = Number(arg('seed', 1));
  const base = arg('base', null);
  const dir = base ? pathToFileURL(`${resolve(base)}/`) : tool;
  const { flattenPath, panelize } = await import(new URL('geometry.js', dir));
  const layout = await import(new URL('layout.js', dir));

  let s = seed0;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const between = (a, b) => a + rnd() * (b - a);

  function drawing() {
    const W = between(180, 300), H = W * between(0.6, 1);
    const paths = [`M0 0H${W}V${H}H0Z`];
    const curves = (n, across) => {
      for (let i = 0; i < n; i++) {
        const p = (t, len, other) => [t * len, between(0, other)];
        const pts = [p(-0.02, W, H), p(between(0.2, 0.4), W, H), p(between(0.6, 0.8), W, H), p(1.02, W, H)];
        const [a, b, c, d] = across ? pts.map(([x, y]) => [(y / H) * W, (x / W) * H]) : pts;
        paths.push(`M${a}C${b} ${c} ${d}`);
      }
    };
    curves(5 + Math.floor(rnd() * 5), false);
    curves(5 + Math.floor(rnd() * 5), true);
    const stroke = { width: 1, cap: 'butt', join: 'miter', miter: 4 };
    const shapes = paths.map((d) => ({ lines: flattenPath(d, 0.05), stroke }));
    const { panels } = panelize(shapes, { gap: 0.002 * Math.hypot(W, H), tol: 0.05 });
    // Sheets smaller than the drawing: two to five of them, mostly.
    const side = (n) => between(120, Math.max(120, Math.min(300, n * 0.75)));
    const sw = side(W), sh = side(H);
    return { panels, sheet: { width: sw, height: sh, margin: 5, spacing: 2, rotate: true } };
  }
  const jobs = Array.from({ length: count }, drawing);

  const workers = Number(arg('workers', Math.min(8, Math.max(2, availableParallelism()))));
  let pool = null;
  if (!base) {
    const { portClient } = await import(new URL('search.js', tool));
    pool = Array.from({ length: workers }, () => {
      const w = new Worker(new URL(import.meta.url));
      const client = portClient((m) => w.postMessage(m));
      w.on('message', (data) => client.receive(data));
      return { w, client };
    });
  }
  const { createOptimiser } = base ? {} : await import(new URL('search.js', tool));

  let sheets = 0, share = 0, kept = 0, keptShare = 0, attempts = 0;
  const only = Number(arg('only', 0));
  for (const [i, { panels, sheet }] of jobs.entries()) {
    if (only && i + 1 !== only) continue;
    const area = sheet.width * sheet.height;
    const t0 = Date.now();
    let line;
    if (base) {
      const out = layout.layoutSheets(panels, { ...sheet, budget });
      const last = out.sheets.at(-1);
      sheets += out.sheets.length;
      share += last ? (last.used.width * last.used.height) / area : 0;
      line = `${out.sheets.length} sheets, last ${Math.round((last.used.width * last.used.height) / area * 100)}%`;
    } else {
      const key = `bench-${i}`;
      const [first] = await Promise.all(pool.map(({ client }) => client.init(key, panels, sheet)));
      const opt = createOptimiser(first.info, pool.map(({ client }) => client.runner(key)), { seed: i + 1 });
      await opt.round(budget * 0.6);
      const sc = opt.best.score;
      sheets += sc[0]; share += sc[2] / area;
      line = `${sc[0]} sheets, last ${Math.round((sc[2] / area) * 100)}%, ${opt.attempts} attempts`;
      if (keep) {
        const end = Date.now() + keep;
        while (Date.now() < end) if (!(await opt.round(Math.min(1500, end - Date.now())))) break;
        const k = opt.best.score;
        kept += k[0]; keptShare += k[2] / area;
        line += `; kept on ${keep / 1000} s: ${k[0]} sheets, last ${Math.round((k[2] / area) * 100)}%, ${opt.attempts} attempts`;
      }
      attempts += opt.attempts;
    }
    // No layout can use fewer sheets than the panels' area needs.
    const usable = (sheet.width - 2 * sheet.margin) * (sheet.height - 2 * sheet.margin);
    const least = Math.ceil(panels.reduce((a, p) => a + Math.abs(p.area), 0) / usable);
    console.log(`drawing ${i + 1}: ${panels.length} panels, sheet ${Math.round(sheet.width)} × ${Math.round(sheet.height)}, at least ${least}: ${line} (${Date.now() - t0} ms)`);
  }
  console.log(`total: ${sheets} sheets, last sheets ${Math.round((share / (only ? 1 : count)) * 100)}% used on average${pool ? `, ${workers} workers, ${attempts} attempts` : ''}`);
  if (keep) console.log(`kept on: ${kept} sheets, last sheets ${Math.round((keptShare / (only ? 1 : count)) * 100)}% used on average`);
  if (pool) for (const { w } of pool) w.terminate();
}
