// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Side view of the shape's profile with points to drag, or to move with the
// arrow keys. Reports changes while dragging (final = false) and when done
// (final = true).

import { buildShape, MIN_RADIUS } from './shape.js';

const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
};

export function createProfileEditor({ label, pointLabel, hint, onChange }) {
  const svg = el('svg', { class: 'lp-profile', viewBox: '0 0 300 300', role: 'group', 'aria-label': label });
  const hintId = `lp-profile-hint-${Math.random().toString(36).slice(2)}`;
  const desc = el('desc', { id: hintId });
  desc.textContent = hint;
  const axis = el('line', { class: 'lp-profile-axis' });
  const ghost = el('path', { class: 'lp-profile-ghost' });
  const path = el('path', { class: 'lp-profile-line' });
  const dots = el('g');
  svg.append(desc, axis, ghost, path, dots);
  let pts = [], selected = 0, view = { s: 1, ox: 0, oy: 0 };

  // Fixed scale for the duration of a drag, so points don't run away.
  const fit = () => {
    const maxR = Math.max(...pts.map((p) => p[0])), minY = Math.min(...pts.map((p) => p[1])), maxY = Math.max(...pts.map((p) => p[1]));
    const span = Math.max(maxR * 2, maxY - minY) * 1.15;
    view = { s: 280 / span, ox: 150, oy: 150 + ((maxY + minY) / 2) * (280 / span) };
  };
  const toSvg = ([r, y]) => [view.ox + r * view.s, view.oy - y * view.s];
  const fromSvg = ([x, y]) => [(x - view.ox) / view.s, (view.oy - y) / view.s];

  function render() {
    const shape = buildShape({ pts, lobes: 0, depth: 0 });
    let d = '', g = '';
    for (let k = 0; k <= 80; k++) {
      const t = k / 80, r = shape.rAt(t), y = shape.yAt(t);
      const [x1, y1] = toSvg([r, y]), [x2] = toSvg([-r, y]);
      d += `${k ? 'L' : 'M'}${x1.toFixed(1)} ${y1.toFixed(1)}`;
      g += `${k ? 'L' : 'M'}${x2.toFixed(1)} ${y1.toFixed(1)}`;
    }
    path.setAttribute('d', d);
    ghost.setAttribute('d', g);
    axis.setAttribute('x1', view.ox); axis.setAttribute('x2', view.ox);
    axis.setAttribute('y1', 6); axis.setAttribute('y2', 294);
    while (dots.childNodes.length > pts.length) dots.lastChild.remove();
    while (dots.childNodes.length < pts.length) {
      const c = el('circle', { class: 'lp-profile-dot', r: 7, tabindex: '-1', role: 'button', 'aria-describedby': hintId });
      const i = dots.childNodes.length;
      c.addEventListener('pointerdown', (e) => startDrag(e, i));
      c.addEventListener('keydown', (e) => key(e, i));
      c.addEventListener('focus', () => { selected = i; render(); });
      dots.append(c);
    }
    pts.forEach((p, i) => {
      const c = dots.childNodes[i], [x, y] = toSvg(p);
      c.setAttribute('cx', x.toFixed(1)); c.setAttribute('cy', y.toFixed(1));
      c.setAttribute('tabindex', i === selected ? '0' : '-1');
      c.setAttribute('aria-label', pointLabel(i + 1, pts.length, Math.round(p[0] * 2), Math.round(p[1])));
      c.classList.toggle('is-selected', i === selected);
    });
  }

  // Keeps points in order from top to bottom, and off the axis.
  const clamp = (i, [r, y]) => {
    const hi = i > 0 ? pts[i - 1][1] - 1 : Infinity, lo = i < pts.length - 1 ? pts[i + 1][1] + 1 : -Infinity;
    return [Math.round(Math.max(MIN_RADIUS, Math.min(1000, r))), Math.round(Math.max(lo, Math.min(hi, y)))];
  };

  // A finger is wider than a point: a touch near one takes it.
  svg.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || e.target.closest('.lp-profile-dot')) return;
    let best = -1, bd = 30;
    [...dots.childNodes].forEach((c, i) => { const r = c.getBoundingClientRect(), d = Math.hypot(r.left + r.width / 2 - e.clientX, r.top + r.height / 2 - e.clientY); if (d < bd) { bd = d; best = i; } });
    if (best >= 0) startDrag(e, best);
  });
  function startDrag(e, i) {
    e.preventDefault();
    selected = i;
    const c = dots.childNodes[i];
    c.focus();
    c.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const m = svg.getScreenCTM().inverse();
      const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(m);
      pts[i] = clamp(i, fromSvg([p.x, p.y]));
      render();
      onChange(pts.map((q) => [...q]), false);
    };
    const up = () => {
      c.removeEventListener('pointermove', move);
      c.removeEventListener('pointerup', up);
      c.removeEventListener('pointercancel', up);
      fit(); render();
      onChange(pts.map((q) => [...q]), true);
    };
    c.addEventListener('pointermove', move);
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
  }

  function key(e, i) {
    const step = e.shiftKey ? 10 : 2;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (moves[e.key]) {
      e.preventDefault();
      const [dr, dy] = moves[e.key];
      pts[i] = clamp(i, [pts[i][0] + dr / 2, pts[i][1] + dy]);
      render();
      onChange(pts.map((q) => [...q]), true);
    } else if (e.key === 'Home' || e.key === 'End' || e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      selected = e.key === 'Home' ? 0 : e.key === 'End' ? pts.length - 1 : Math.max(0, Math.min(pts.length - 1, i + (e.key === 'PageUp' ? -1 : 1)));
      render();
      dots.childNodes[selected].focus();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      remove();
    }
  }

  function add() {
    const i = Math.min(selected, pts.length - 2);
    const a = pts[i], b = pts[i + 1];
    pts.splice(i + 1, 0, [Math.round((a[0] + b[0]) / 2), Math.round((a[1] + b[1]) / 2)]);
    selected = i + 1;
    fit(); render();
    onChange(pts.map((q) => [...q]), true);
    dots.childNodes[selected]?.focus();
  }

  function remove() {
    if (pts.length <= 2) return false;
    pts.splice(selected, 1);
    selected = Math.min(selected, pts.length - 1);
    fit(); render();
    onChange(pts.map((q) => [...q]), true);
    dots.childNodes[selected]?.focus();
    return true;
  }

  return {
    el: svg,
    set(next) { pts = next.map((q) => [...q]); selected = Math.min(selected, pts.length - 1); fit(); render(); },
    add,
    remove,
    count: () => pts.length,
  };
}
