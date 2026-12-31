// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Draws the poster on a canvas. spread goes from 0 (joined up, as it hangs on
// the wall) to 1 (separate sheets, exactly as they print).

import { sheetKey, sheetLabel, sheetMarks, labelSpot } from './logic.js';

const PAD = 12;
const lerp = (a, b, k) => a + (b - a) * k;

// Where everything goes, in CSS pixels, for a stage of the given size.
export function place(lay, spread, width, height) {
  const { pw, ph, margin, overlap, w, h, sx, sy } = lay.sheet;
  const gap = Math.max(pw, ph) * 0.06;
  const totalW = lerp(lay.gridW, lay.cols * (pw + gap) - gap, spread);
  const totalH = lerp(lay.gridH, lay.rows * (ph + gap) - gap, spread);
  const k = Math.max(0.01, Math.min((width - 2 * PAD) / totalW, (height - 2 * PAD) / totalH));
  const left = (width - totalW * k) / 2;
  const top = (height - totalH * k) / 2;
  // The printable window of one sheet.
  const win = (row, col) => ({
    x: left + k * lerp(col * sx, col * (pw + gap) + margin, spread),
    y: top + k * lerp(row * sy, row * (ph + gap) + margin, spread),
    w: w * k,
    h: h * k,
  });
  // The area to click: its share of the poster, or the whole sheet of paper.
  const hit = (row, col) => {
    const a = win(row, col);
    if (spread >= 0.5) return { x: a.x - margin * k, y: a.y - margin * k, w: pw * k, h: ph * k };
    return {
      x: a.x, y: a.y,
      w: k * (sx + (col === lay.cols - 1 ? overlap : 0)),
      h: k * (sy + (row === lay.rows - 1 ? overlap : 0)),
    };
  };
  return { k, win, hit };
}

export function draw(ctx, { lay, art, spread, width, height, colours, marks, labels, skipped }) {
  const at = place(lay, spread, width, height);
  const { k } = at;
  const { pw, ph, margin, overlap, sx, sy } = lay.sheet;
  const each = (fn) => {
    for (let r = 0; r < lay.rows; r++) for (let c = 0; c < lay.cols; c++) fn(r, c, at.win(r, c));
  };
  ctx.clearRect(0, 0, width, height);
  ctx.imageSmoothingQuality = 'high';

  // Paper
  each((r, c, b) => {
    ctx.fillStyle = '#fff';
    ctx.globalAlpha = 1;
    ctx.fillRect(b.x, b.y, b.w, b.h);
    if (spread > 0) {
      ctx.globalAlpha = spread;
      const px = b.x - margin * k;
      const py = b.y - margin * k;
      ctx.fillRect(px, py, pw * k, ph * k);
      ctx.strokeStyle = colours.muted;
      ctx.lineWidth = 1;
      ctx.strokeRect(px, py, pw * k, ph * k);
    }
  });
  ctx.globalAlpha = 1;

  // The part of the poster that falls on each sheet
  const { canvas } = art;
  each((r, c, b) => {
    const x0 = Math.max(0, c * sx - lay.x);
    const y0 = Math.max(0, r * sy - lay.y);
    const x1 = Math.min(lay.w, c * sx - lay.x + lay.sheet.w);
    const y1 = Math.min(lay.h, r * sy - lay.y + lay.sheet.h);
    if (x1 <= x0 || y1 <= y0) return;
    const fx = canvas.width / lay.w;
    const fy = canvas.height / lay.h;
    ctx.drawImage(canvas, x0 * fx, y0 * fy, (x1 - x0) * fx, (y1 - y0) * fy,
      b.x + (x0 - (c * sx - lay.x)) * k, b.y + (y0 - (r * sy - lay.y)) * k, (x1 - x0) * k, (y1 - y0) * k);
  });

  // Joined up: overlaps shaded, cuts as lines that show on any picture
  if (spread < 1) {
    ctx.globalAlpha = 1 - spread;
    const o = at.win(0, 0);
    const right = o.x + lay.gridW * k;
    const bottom = o.y + lay.gridH * k;
    ctx.fillStyle = colours.tool;
    ctx.globalAlpha = 0.28 * (1 - spread);
    for (let c = 1; c < lay.cols; c++) ctx.fillRect(o.x + c * sx * k, o.y, overlap * k, bottom - o.y);
    for (let r = 1; r < lay.rows; r++) ctx.fillRect(o.x, o.y + r * sy * k, right - o.x, overlap * k);
    ctx.globalAlpha = 1 - spread;
    ctx.beginPath();
    for (let c = 1; c < lay.cols; c++) { ctx.moveTo(o.x + c * sx * k, o.y); ctx.lineTo(o.x + c * sx * k, bottom); }
    for (let r = 1; r < lay.rows; r++) { ctx.moveTo(o.x, o.y + r * sy * k); ctx.lineTo(right, o.y + r * sy * k); }
    ctx.rect(o.x, o.y, right - o.x, bottom - o.y);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.stroke();
    ctx.strokeStyle = '#161616'; ctx.lineWidth = 1; ctx.stroke();
  }

  // Separate sheets: the same marks and labels the PDF gets
  if (spread > 0) {
    ctx.globalAlpha = spread;
    ctx.strokeStyle = ctx.fillStyle = '#404040';
    ctx.lineWidth = Math.max(0.75, 0.18 * k);
    const spot = labels && labelSpot(lay.sheet);
    each((r, c, b) => {
      if (skipped.has(sheetKey(r, c))) return;
      const px = b.x - margin * k;
      const py = b.y - margin * k;
      if (marks) {
        for (const l of sheetMarks(lay, r, c, skipped)) {
          ctx.setLineDash(l.dash ? [4, 3] : []);
          ctx.beginPath();
          ctx.moveTo(px + l.x1 * k, py + l.y1 * k);
          ctx.lineTo(px + l.x2 * k, py + l.y2 * k);
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }
      if (spot) {
        ctx.font = `${spot.size * k}px Helvetica, Arial, sans-serif`;
        ctx.fillText(sheetLabel(r, c), px + spot.x * k, py + spot.y * k);
      }
    });
  }

  // Sheets left out: faded and crossed
  each((r, c) => {
    if (!skipped.has(sheetKey(r, c))) return;
    const b = at.hit(r, c);
    ctx.globalAlpha = 0.82;
    ctx.fillStyle = colours.bg;
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = colours.muted;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(b.x, b.y); ctx.lineTo(b.x + b.w, b.y + b.h);
    ctx.moveTo(b.x + b.w, b.y); ctx.lineTo(b.x, b.y + b.h);
    ctx.stroke();
  });
  ctx.globalAlpha = 1;
  return at;
}
