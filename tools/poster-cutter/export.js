// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Writes the PDFs. The source page is embedded once and every sheet shows a
// different part of it, so text and lines stay sharp and the file stays small.

import {
  PDFDocument, StandardFonts, rgb, pushGraphicsState, popGraphicsState, rectangle, clip, endPath,
  concatTransformationMatrix, drawObject,
} from './vendor/pdf-lib/pdf-lib.esm.min.js';
import { MM_PER_PT, sheetLabel, sheetKey, sheetMarks, labelSpot } from './logic.js';

const pt = (mm) => mm / MM_PER_PT;

export const openSource = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });

/**
 * source: a document from openSource.
 * pageIndex, view, transform: the page, its visible box and its matrix from
 *   PDF units to points from the top left (as pdf.js reports them; it covers
 *   rotation, cropping and custom units).
 * lay: from layout() in logic.js.  skipped: list of sheet keys to leave out.
 */
export async function buildPoster(source, { pageIndex, view, transform, scale, lay, skipped, marks, labels }) {
  const skip = new Set(skipped);
  const out = await PDFDocument.create();
  const [left, bottom, right, top] = view;
  const art = await out.embedPage(source.getPage(pageIndex), { left, bottom, right, top }, [1, 0, 0, 1, 0, 0]);
  const font = labels ? await out.embedFont(StandardFonts.Helvetica) : null;
  const { pw, ph, margin: m, w, h, sx, sy } = lay.sheet;
  const [a, b, c, d, e, f] = transform;
  const ink = rgb(0.25, 0.25, 0.25);

  for (let row = 0; row < lay.rows; row++) {
    for (let col = 0; col < lay.cols; col++) {
      if (skip.has(sheetKey(row, col))) continue;
      const page = out.addPage([pt(pw), pt(ph)]);
      const name = page.node.newXObject('Poster', art.ref);
      const tx = pt(m + lay.x - col * sx);
      const ty = pt(ph - m - lay.y + row * sy);
      page.pushOperators(
        pushGraphicsState(),
        rectangle(pt(m), pt(m), pt(w), pt(h)), clip(), endPath(),
        concatTransformationMatrix(scale * a, -scale * b, scale * c, -scale * d, tx + scale * e, ty - scale * f),
        drawObject(name),
        popGraphicsState(),
      );
      if (marks) {
        for (const l of sheetMarks(lay, row, col, skip)) {
          page.drawLine({
            start: { x: pt(l.x1), y: pt(ph - l.y1) }, end: { x: pt(l.x2), y: pt(ph - l.y2) },
            thickness: 0.5, color: ink, dashArray: l.dash ? [4, 3] : undefined,
          });
        }
      }
      const spot = labels && labelSpot(lay.sheet);
      if (spot) page.drawText(sheetLabel(row, col), { x: pt(spot.x), y: pt(ph - spot.y), size: pt(spot.size), font, color: ink });
    }
  }
  return out.save();
}

// A drawing to try the tool with: an A4 page of hills under a sun.
export async function buildSample(caption) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  const fill = (r, g, b) => rgb(r / 255, g / 255, b / 255);
  page.drawRectangle({ x: 0, y: 0, width: 596, height: 842, color: fill(250, 226, 190) });
  [[250, 246, 208, 160], [205, 243, 186, 122], [160, 236, 152, 88], [115, 222, 110, 66]].forEach(([size, r, g, b]) => {
    page.drawCircle({ x: 370, y: 540, size, color: fill(r, g, b) });
  });
  page.drawSvgPath('M0 470 C120 380 200 420 300 470 S500 400 596 440 V842 H0 Z', { x: 0, y: 842, color: fill(142, 110, 130) });
  page.drawSvgPath('M0 560 C140 500 260 600 380 540 S540 520 596 550 V842 H0 Z', { x: 0, y: 842, color: fill(88, 84, 118) });
  page.drawSvgPath('M0 680 C100 600 240 660 340 680 S520 610 596 640 V842 H0 Z', { x: 0, y: 842, color: fill(44, 52, 82) });
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  page.drawText(caption, { x: 48, y: 48, size: 64, font, color: fill(250, 226, 190) });
  return doc.save();
}
