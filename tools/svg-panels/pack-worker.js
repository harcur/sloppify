// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Lays out attempts for the sheet search, one of several running at once.
// In: { n, key, panels, sheet }: the panels to lay out (once per set), answered
//     with { n, info, tooLarge }.
//     { n, key, attempt, best }: one attempt, answered with { n, score, last, sheets },
//     sheets only when the score is better than best (last: see createPacker).
//     { clear }: forget every set of panels.
// Every answer can be { n, error } instead.
import { createPacker } from './layout.js';
import { better } from './search.js';

const packers = new Map();

self.onmessage = ({ data }) => {
  const { n, key } = data;
  if (data.clear) { packers.clear(); return; }
  try {
    if (data.panels) {
      const packer = createPacker(data.panels, data.sheet);
      packers.set(key, packer);
      self.postMessage({ n, info: packer.info, tooLarge: packer.tooLarge });
      return;
    }
    const packer = packers.get(key);
    if (!packer) { self.postMessage({ n, error: true }); return; }
    const r = packer.run(data.attempt);
    self.postMessage({ n, score: r.score, last: r.last, sheets: better(r.score, data.best) ? r.sheets : null });
  } catch {
    self.postMessage({ n, error: true });
  }
};
