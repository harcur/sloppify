// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

/**
 * Two fingers on the view: pinching zooms (and moves the lamp with the
 * fingers), sliding both the same way turns it. Which one is settled once,
 * from how the fingers first move, and kept until they lift: doing both at
 * once turned the lamp a little with every pinch. No DOM access.
 */

// How far (CSS pixels) the fingers go before it's settled.
const SETTLE = 12;

const middle = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) });

export function pinchStart(a, b) {
  const m = middle(a, b);
  return { ...m, from: m, mode: null };
}

/**
 * The fingers moved, to a and b: updates the pinch p, and returns what to do:
 * { mode: 'zoom' | 'turn', dx, dy, scale }, or null while it isn't settled.
 */
export function pinchMove(p, a, b) {
  const m = middle(a, b);
  if (!p.mode) {
    const apart = Math.abs(m.d - p.from.d), along = Math.hypot(m.x - p.from.x, m.y - p.from.y);
    if (Math.max(apart, along) < SETTLE) return null;
    p.mode = apart > along ? 'zoom' : 'turn';
    // From where it settled, so it doesn't jump by what that took.
    const f = SETTLE / Math.max(apart, along);
    for (const k of ['x', 'y', 'd']) p[k] = p.from[k] + (m[k] - p.from[k]) * f;
  }
  const out = { mode: p.mode, dx: m.x - p.x, dy: m.y - p.y, scale: p.mode === 'zoom' && p.d > 10 && m.d > 10 ? m.d / p.d : 1 };
  Object.assign(p, m);
  return out;
}

/** Where a magnifier of a size goes for a finger at x, y in a view w by h: above it, or beside it near the top. */
export function loupeAt(x, y, w, h, size, gap = 44) {
  const clamp = (v, hi) => Math.max(4, Math.min(hi - size - 4, v));
  if (y - gap - size >= 4) return { left: clamp(x - size / 2, w), top: y - gap - size };
  return { left: clamp(x > w / 2 ? x - gap - size : x + gap, w), top: clamp(y - size / 2, h) };
}
