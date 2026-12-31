// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Runs export.js off the main thread. Keeps the opened file between exports.

import { openSource, buildPoster, buildSample } from './export.js';

let source = null;

const jobs = {
  async open({ bytes }) { source = null; source = await openSource(bytes); },
  export: (options) => buildPoster(source, options),
  sample: ({ caption }) => buildSample(caption),
};

self.addEventListener('message', async ({ data: { id, job, args } }) => {
  try {
    const result = await jobs[job](args);
    self.postMessage({ id, result }, result ? [result.buffer] : []);
  } catch (err) {
    self.postMessage({ id, error: /encrypted/i.test(err?.message) ? 'protected' : 'failed' });
  }
});
