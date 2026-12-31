// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Opens PDFs and draws their pages (pdf.js), and talks to the export worker
// (pdf-lib). Both libraries are large, so they load when a file is opened.

import { MM_PER_PT } from './logic.js';

const VENDOR = new URL('vendor/pdfjs/', import.meta.url);
const PREVIEW_PX = 2400; // long side of the preview picture

let pdfjs = null;
async function loadPdfjs() {
  if (!pdfjs) {
    pdfjs = await import('./vendor/pdfjs/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', VENDOR).href;
  }
  return pdfjs;
}

let worker = null;
let nextId = 0;
const waiting = new Map();

export function runJob(job, args, transfer = []) {
  if (!worker) {
    const w = new Worker(new URL('export-worker.js', import.meta.url), { type: 'module' });
    worker = w;
    w.addEventListener('message', ({ data }) => {
      const p = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.error) p.reject(new Error(data.error));
      else p.resolve(data.result);
    });
    // The worker itself didn't load, for example when offline.
    w.addEventListener('error', () => {
      for (const p of waiting.values()) p.reject(new Error('failed'));
      waiting.clear();
      if (worker === w) worker = null;
    });
  }
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, job, args }, transfer);
  });
}

// Rejects with an Error whose message is 'load', 'protected' or 'failed'.
export async function openPdf(bytes) {
  const lib = await loadPdfjs().catch(() => { throw new Error('load'); });
  const task = lib.getDocument({
    data: bytes.slice(),
    useWasm: false, // blocked by the page's CSP; the JavaScript decoders are used
    wasmUrl: VENDOR.href,
    enableXfa: false,
  });
  try {
    // Opened here too, so a file that can't be exported is refused right away.
    const [doc] = await Promise.all([task.promise, runJob('open', { bytes })]);
    return { count: doc.numPages, page: (n) => renderPage(lib, doc, n), close: () => task.destroy() };
  } catch (err) {
    task.destroy();
    const locked = err?.name === 'PasswordException' || err?.message === 'protected';
    throw new Error(locked ? 'protected' : 'failed');
  }
}

async function renderPage(lib, doc, number) {
  const page = await doc.getPage(number);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: PREVIEW_PX / Math.max(base.width, base.height) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  // Comments and form fields aren't part of the exported page, so hide them here too.
  await page.render({ canvas, viewport, annotationMode: lib.AnnotationMode.DISABLE }).promise;
  page.cleanup();
  return {
    number, canvas,
    w: base.width * MM_PER_PT, h: base.height * MM_PER_PT,
    view: [...page.view], transform: [...base.transform],
  };
}
