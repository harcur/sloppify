// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Works out panels and pattern away from the page, so editing stays smooth.

import { compute } from './compute.js';

self.onmessage = (e) => {
  const { id, design, settings } = e.data;
  try {
    const out = compute(design, settings);
    self.postMessage({ id, ...out }, [out.verts.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
