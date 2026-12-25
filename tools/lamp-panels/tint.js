// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

/**
 * Glass colours. A design keeps its colours as points, one well inside each
 * coloured piece with the colour's id, as holes are kept: { th, t, c }.
 * After an edit every piece takes the colour of the piece its middle was in
 * before, so a coloured piece that is cut, filled or moved keeps its colour.
 */

import { faces, faceAt, insidePoint, holeFaces, transforms } from './net.js';

// Glass as it's sold: the shade seen with light behind it (sRGB). Ids are
// stored in designs, so they never change; new colours go at the end.
export const PALETTE = [
  ['clear', '#e3ebe6'],
  ['white', '#f3efe4'],
  ['cream', '#ecdcb0'],
  ['gold', '#e6b23c'],
  ['amber', '#c97a26'],
  ['orange', '#de5f22'],
  ['red', '#b0242c'],
  ['pink', '#e28aa2'],
  ['violet', '#6b3f98'],
  ['cobalt', '#2a4ea6'],
  ['sky', '#6fa7d6'],
  ['teal', '#23877f'],
  ['green', '#3c8b45'],
  ['moss', '#7b8a38'],
  ['brown', '#6e4424'],
  ['smoke', '#77766f'],
];
const IDS = new Set(PALETTE.map(([id]) => id));
// A colour is a palette id, or any colour picked, as '#rrggbb'.
const HEX = /^#[0-9a-f]{6}$/;
export const isColour = (c) => IDS.has(c) || (typeof c === 'string' && HEX.test(c));
export const hexOf = (id) => (HEX.test(id) ? id : PALETTE.find((p) => p[0] === id)?.[1] ?? null);
// Order for listing: the palette's, then colours picked, by their code.
export const colourRank = (id) => { const i = PALETTE.findIndex(([p]) => p === id); return i >= 0 ? i : HEX.test(id) ? PALETTE.length + parseInt(id.slice(1), 16) / 2 ** 24 : -1; };

/** Face index (in faces(net)) → colour id. Holes have none. */
export function tintFaces(net, shape, tints) {
  const out = new Map();
  if (!tints?.length) return out;
  const holes = holeFaces(net, shape);
  for (const q of tints) {
    const f = faceAt(net, shape, q);
    if (f >= 0 && !holes.has(f) && !out.has(f)) out.set(f, q.c);
  }
  return out;
}

// One point per coloured face, well inside it.
function pointsFor(net, shape, map) {
  return [...map].map(([f, c]) => ({ ...insidePoint(net, shape, f), c }));
}

/** Gives face fi (and its copies) colour c, or takes its colour away (c null). */
export function setTint(net, shape, tints, fi, c, sym = {}) {
  if (!faces(net, shape)[fi]) return tints;
  const map = tintFaces(net, shape, tints);
  const p = insidePoint(net, shape, fi);
  let same = true;
  for (const g of transforms(sym)) {
    const f = faceAt(net, shape, g.f(p));
    if (f < 0) continue;
    if ((map.get(f) ?? null) !== c) same = false;
    if (c) map.set(f, c); else map.delete(f);
  }
  return same ? tints : pointsFor(net, shape, map);
}

/** After an edit from net a to net b: each piece of b takes the colour of the piece of a its middle is in. */
export function carryTints(a, b, shape, tints) {
  if (!tints?.length) return tints || [];
  const old = tintFaces(a, shape, tints);
  if (!old.size) return [];
  const holes = holeFaces(b, shape), map = new Map();
  faces(b, shape).forEach((_, f) => {
    if (holes.has(f)) return;
    const c = old.get(faceAt(a, shape, insidePoint(b, shape, f)));
    if (c) map.set(f, c);
  });
  return pointsFor(b, shape, map);
}

/** Checks saved colours, dropping anything malformed. */
export function cleanTints(src) {
  if (!Array.isArray(src)) return [];
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  return src.filter((q) => Array.isArray(q) && num(q[0]) && num(q[1]) && isColour(q[2])).map(([th, t, c]) => ({ th, t: Math.min(1, Math.max(0, t)), c }));
}
/**
 * The pieces painted for the holder are kept the same way: a point in each,
 * with HOLD in place of a colour, so they follow edits as colours do.
 */
export const HOLD = 'hold';
export const cleanHold = (src) => (Array.isArray(src) ? src : [])
  .filter((q) => Array.isArray(q) && Number.isFinite(q[0]) && Number.isFinite(q[1]))
  .map(([th, t]) => ({ th, t: Math.min(1, Math.max(0, t)), c: HOLD }));
export const compactTints = (tints) => (tints || []).map((q) => [Math.round(q.th * 1e6) / 1e6, Math.round(q.t * 1e6) / 1e6, q.c]);
