// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Pure geometry for svg panels, no DOM: path parsing, flattening, stroke
// outlines, and the areas of a drawing that no ink covers.
//
// Method: shapes are flattened to straight segments. Loose line ends within
// the gap of another line are extended to meet it. Every stroke becomes its
// outline, at its own width with its caps and joins; fills keep their edges.
// All of these are split where they cross, and the faces of the resulting
// planar graph are traced. A face beside a stroke's inside, within a stroke's
// reach, or inside a fill is ink; every other bounded face is a panel. A
// separate drawing inside a face cuts a hole in it.

const MAX_STEPS = 512;

// Transforms ------------------------------------------------------------

export const IDENTITY = [1, 0, 0, 1, 0, 0];

export function multiply(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

const NUM = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;
const numbers = (s) => (String(s).match(NUM) || []).map(Number);

export function parseTransform(str) {
  let m = IDENTITY;
  if (!str) return m;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  for (const [, op, args] of String(str).matchAll(re)) {
    const a = numbers(args);
    let t = IDENTITY;
    if (op === 'matrix' && a.length === 6) t = a;
    else if (op === 'translate') t = [1, 0, 0, 1, a[0] || 0, a[1] || 0];
    else if (op === 'scale') t = [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0];
    else if (op === 'rotate') {
      const r = ((a[0] || 0) * Math.PI) / 180;
      const cx = a[1] || 0, cy = a[2] || 0;
      const c = Math.cos(r), s = Math.sin(r);
      t = [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
    } else if (op === 'skewX') t = [1, 0, Math.tan(((a[0] || 0) * Math.PI) / 180), 1, 0, 0];
    else if (op === 'skewY') t = [1, Math.tan(((a[0] || 0) * Math.PI) / 180), 0, 1, 0, 0];
    m = multiply(m, t);
  }
  return m;
}

export const scaleOf = (m) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;

export function applyMatrix(pts, m) {
  if (m.every((v, i) => v === IDENTITY[i])) return pts;
  const out = new Array(pts.length);
  for (let i = 0; i < pts.length; i += 2) {
    const x = pts[i], y = pts[i + 1];
    out[i] = m[0] * x + m[2] * y + m[4];
    out[i + 1] = m[1] * x + m[3] * y + m[5];
  }
  return out;
}

// Basic shapes as path data ------------------------------------------------

export function shapeToPath(tag, attr) {
  const n = (k, d = 0) => { const v = parseFloat(attr(k)); return Number.isFinite(v) ? v : d; };
  switch (tag) {
    case 'line': return `M${n('x1')} ${n('y1')}L${n('x2')} ${n('y2')}`;
    case 'polyline':
    case 'polygon': {
      const p = numbers(attr('points') || '');
      if (p.length < 4) return '';
      return `M${p.slice(0, 2 * Math.floor(p.length / 2)).join(' ')}${tag === 'polygon' ? 'Z' : ''}`;
    }
    case 'rect': {
      const x = n('x'), y = n('y'), w = n('width'), h = n('height');
      if (w <= 0 || h <= 0) return '';
      let rx = parseFloat(attr('rx')), ry = parseFloat(attr('ry'));
      if (!Number.isFinite(rx)) rx = Number.isFinite(ry) ? ry : 0;
      if (!Number.isFinite(ry)) ry = rx;
      rx = Math.min(Math.max(rx, 0), w / 2); ry = Math.min(Math.max(ry, 0), h / 2);
      if (!rx || !ry) return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
      const a = (dx, dy) => `A${rx} ${ry} 0 0 1 ${dx} ${dy}`;
      return `M${x + rx} ${y}H${x + w - rx}${a(x + w, y + ry)}V${y + h - ry}${a(x + w - rx, y + h)}H${x + rx}${a(x, y + h - ry)}V${y + ry}${a(x + rx, y)}Z`;
    }
    case 'circle':
    case 'ellipse': {
      const cx = n('cx'), cy = n('cy');
      const rx = tag === 'circle' ? n('r') : n('rx'), ry = tag === 'circle' ? n('r') : n('ry');
      if (rx <= 0 || ry <= 0) return '';
      return `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z`;
    }
    default: return '';
  }
}

// Path data --------------------------------------------------------------

const ARGS = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };

/** Parses SVG path data into [command, ...args]. Stops at the first error, as browsers do. */
export function parsePathData(d) {
  const segs = [];
  const s = String(d || '');
  const n = s.length;
  const numRe = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
  let i = 0;
  const skip = () => { while (i < n && (s[i] === ',' || s[i] === ' ' || s[i] === '\t' || s[i] === '\n' || s[i] === '\r' || s[i] === '\f')) i++; };
  const num = () => { skip(); numRe.lastIndex = i; const m = numRe.exec(s); if (!m) return null; i = numRe.lastIndex; return Number(m[0]); };
  const flag = () => { skip(); const c = s[i]; if (c === '0' || c === '1') { i++; return Number(c); } return null; };
  let cmd = null;
  for (;;) {
    skip();
    if (i >= n) break;
    const c = s[i];
    if (/[a-zA-Z]/.test(c)) {
      if (!(c.toLowerCase() in ARGS)) break;
      cmd = c; i++;
      if (c === 'z' || c === 'Z') { segs.push([c]); continue; }
    } else if (cmd === null || cmd === 'z' || cmd === 'Z') break;
    const lc = cmd.toLowerCase();
    const args = [cmd];
    for (let j = 0; j < ARGS[lc]; j++) {
      const v = lc === 'a' && (j === 3 || j === 4) ? flag() : num();
      if (v === null) return segs;
      args.push(v);
    }
    segs.push(args);
    if (cmd === 'M') cmd = 'L'; else if (cmd === 'm') cmd = 'l';
  }
  return segs;
}

/**
 * Flattens path data into polylines within `tol` of the curve:
 * [{ pts: [x0, y0, x1, y1, ...], closed }], closed when the subpath ends in Z.
 */
export function flattenPath(d, tol) {
  const lines = [];
  let cur = null;
  let x = 0, y = 0, sx = 0, sy = 0, cx = 0, cy = 0, prev = '';
  const end = (closed = false) => { if (cur && cur.length >= 4) lines.push({ pts: cur, closed }); cur = null; };
  const to = (px, py) => { if (!cur) cur = [x, y]; cur.push(px, py); x = px; y = py; };

  const cubic = (x1, y1, x2, y2, x3, y3) => {
    const x0 = x, y0 = y;
    const dd = Math.max(Math.hypot(x0 - 2 * x1 + x2, y0 - 2 * y1 + y2), Math.hypot(x1 - 2 * x2 + x3, y1 - 2 * y2 + y3));
    const steps = Math.min(MAX_STEPS, Math.max(1, Math.ceil(Math.sqrt((0.75 * dd) / tol))));
    for (let k = 1; k < steps; k++) {
      const t = k / steps, u = 1 - t;
      const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, e = t * t * t;
      to(a * x0 + b * x1 + c * x2 + e * x3, a * y0 + b * y1 + c * y2 + e * y3);
    }
    to(x3, y3);
  };
  const quad = (x1, y1, x2, y2) => {
    const x0 = x, y0 = y;
    const dd = Math.hypot(x0 - 2 * x1 + x2, y0 - 2 * y1 + y2);
    const steps = Math.min(MAX_STEPS, Math.max(1, Math.ceil(Math.sqrt(dd / (4 * tol)))));
    for (let k = 1; k < steps; k++) {
      const t = k / steps, u = 1 - t;
      to(u * u * x0 + 2 * u * t * x1 + t * t * x2, u * u * y0 + 2 * u * t * y1 + t * t * y2);
    }
    to(x2, y2);
  };
  // Endpoint to centre conversion, SVG 1.1 appendix F.6.5.
  const arc = (rx, ry, rot, large, sweep, x2, y2) => {
    const x1 = x, y1 = y;
    if (x1 === x2 && y1 === y2) return;
    rx = Math.abs(rx); ry = Math.abs(ry);
    if (!rx || !ry) { to(x2, y2); return; }
    const phi = (rot * Math.PI) / 180, cs = Math.cos(phi), sn = Math.sin(phi);
    const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
    const xp = cs * dx + sn * dy, yp = -sn * dx + cs * dy;
    const lam = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
    if (lam > 1) { const r = Math.sqrt(lam); rx *= r; ry *= r; }
    const num = rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp;
    const den = rx * rx * yp * yp + ry * ry * xp * xp;
    let co = Math.sqrt(Math.max(0, num / den));
    if (large === sweep) co = -co;
    const cxp = (co * rx * yp) / ry, cyp = (-co * ry * xp) / rx;
    const ccx = cs * cxp - sn * cyp + (x1 + x2) / 2, ccy = sn * cxp + cs * cyp + (y1 + y2) / 2;
    const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const ux = (xp - cxp) / rx, uy = (yp - cyp) / ry;
    const t1 = ang(1, 0, ux, uy);
    let dt = ang(ux, uy, (-xp - cxp) / rx, (-yp - cyp) / ry);
    if (!sweep && dt > 0) dt -= 2 * Math.PI; else if (sweep && dt < 0) dt += 2 * Math.PI;
    const r = Math.max(rx, ry);
    const step = r > tol ? 2 * Math.acos(1 - tol / r) : Math.PI / 2;
    const steps = Math.min(MAX_STEPS, Math.max(2, Math.ceil(Math.abs(dt) / step)));
    for (let k = 1; k < steps; k++) {
      const t = t1 + (dt * k) / steps, ct = Math.cos(t), st = Math.sin(t);
      to(ccx + rx * ct * cs - ry * st * sn, ccy + rx * ct * sn + ry * st * cs);
    }
    to(x2, y2);
  };

  for (const seg of parsePathData(d)) {
    const c = seg[0], C = c.toUpperCase(), rel = c !== C;
    const ox = rel ? x : 0, oy = rel ? y : 0;
    const a = seg;
    switch (C) {
      case 'M': end(); x = sx = ox + a[1]; y = sy = oy + a[2]; cur = [x, y]; break;
      case 'L': to(ox + a[1], oy + a[2]); break;
      case 'H': to(ox + a[1], y); break;
      case 'V': to(x, oy + a[1]); break;
      case 'C': cubic(ox + a[1], oy + a[2], ox + a[3], oy + a[4], ox + a[5], oy + a[6]); cx = ox + a[3]; cy = oy + a[4]; break;
      case 'S': {
        const x1 = prev === 'C' || prev === 'S' ? 2 * x - cx : x, y1 = prev === 'C' || prev === 'S' ? 2 * y - cy : y;
        cubic(x1, y1, ox + a[1], oy + a[2], ox + a[3], oy + a[4]); cx = ox + a[1]; cy = oy + a[2]; break;
      }
      case 'Q': quad(ox + a[1], oy + a[2], ox + a[3], oy + a[4]); cx = ox + a[1]; cy = oy + a[2]; break;
      case 'T': {
        const x1 = prev === 'Q' || prev === 'T' ? 2 * x - cx : x, y1 = prev === 'Q' || prev === 'T' ? 2 * y - cy : y;
        quad(x1, y1, ox + a[1], oy + a[2]); cx = x1; cy = y1; break;
      }
      case 'A': arc(a[1], a[2], a[3], a[4], a[5], ox + a[6], oy + a[7]); break;
      case 'Z': if (cur && (x !== sx || y !== sy)) to(sx, sy); end(true); x = sx; y = sy; break;
      default: break;
    }
    prev = C;
  }
  end();
  return lines;
}

// Panels ------------------------------------------------------------------

export function signedArea(r) {
  let s = 0;
  for (let i = 0, n = r.length; i < n; i += 2) {
    const j = (i + 2) % n;
    s += r[i] * r[j + 1] - r[j] * r[i + 1];
  }
  return s / 2;
}

function bounds(lines) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of lines) {
    for (let i = 0; i < p.length; i += 2) {
      if (p[i] < minX) minX = p[i]; if (p[i] > maxX) maxX = p[i];
      if (p[i + 1] < minY) minY = p[i + 1]; if (p[i + 1] > maxY) maxY = p[i + 1];
    }
  }
  return { minX, minY, maxX, maxY };
}

/** Size of a drawing: the diagonal of the bounding box of its polylines. */
export function diagonal(lines) {
  const b = bounds(lines);
  return Number.isFinite(b.minX) ? Math.hypot(b.maxX - b.minX, b.maxY - b.minY) : 0;
}

// Stroke outlines -------------------------------------------------------

function cleanPoints(flat, closed) {
  const P = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const last = P[P.length - 1];
    if (!last || last[0] !== flat[i] || last[1] !== flat[i + 1]) P.push([flat[i], flat[i + 1]]);
  }
  if (closed && P.length > 1 && P[0][0] === P[P.length - 1][0] && P[0][1] === P[P.length - 1][1]) P.pop();
  return P;
}

const closeRing = (r) => (r[0] === r[r.length - 2] && r[1] === r[r.length - 1] ? r : [...r, r[0], r[1]]);
const reverseRing = (r) => { const out = []; for (let i = r.length - 2; i >= 0; i -= 2) out.push(r[i], r[i + 1]); return out; };

// Points along an arc around (cx, cy) from angle a0, turning by da.
function arcPoints(out, cx, cy, h, a0, da, tol) {
  const step = h > tol ? 2 * Math.acos(1 - tol / h) : Math.PI / 2;
  const n = Math.min(MAX_STEPS, Math.ceil(Math.abs(da) / step));
  for (let k = 1; k < n; k++) out.push(cx + h * Math.cos(a0 + (da * k) / n), cy + h * Math.sin(a0 + (da * k) / n));
}

// One side of a stroke, offset by s * h along the left normal (-dy, dx).
function sideOffset(P, closed, s, h, join, limit, tol) {
  const n = P.length, nSeg = closed ? n : n - 1;
  const D = [], L = [];
  for (let i = 0; i < nSeg; i++) {
    const a = P[i], b = P[(i + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
    D.push([dx / l, dy / l]); L.push(l);
  }
  const out = [];
  const off = (p, d) => [p[0] - s * h * d[1], p[1] + s * h * d[0]];
  const meet = (a, d1, b, d2, cross) => {
    const ex = b[0] - a[0], ey = b[1] - a[1];
    return { t: (ex * d2[1] - ey * d2[0]) / cross, u: (ex * d1[1] - ey * d1[0]) / cross };
  };
  const joinAt = (p, i1, i2) => {
    const d1 = D[i1], d2 = D[i2];
    const a = off(p, d1), b = off(p, d2);
    const cross = d1[0] * d2[1] - d1[1] * d2[0], dot = d1[0] * d2[0] + d1[1] * d2[1];
    if (Math.abs(cross) < 1e-12 && dot > 0) { out.push(a[0], a[1]); return; }
    if (s * cross > 0) {
      // Inside of the turn: where the two offset lines meet, if that lies on both.
      const { t, u } = meet(a, d1, b, d2, cross);
      if (t <= 0 && -t <= L[i1] && u >= 0 && u <= L[i2]) out.push(a[0] + t * d1[0], a[1] + t * d1[1]);
      else out.push(a[0], a[1], b[0], b[1]);
      return;
    }
    // Outside of the turn: the stroke's own join.
    if (join === 'round') {
      const a0 = Math.atan2(a[1] - p[1], a[0] - p[0]);
      let da = Math.atan2(b[1] - p[1], b[0] - p[0]) - a0;
      while (da > Math.PI) da -= 2 * Math.PI;
      while (da < -Math.PI) da += 2 * Math.PI;
      // A full reversal turns through the side ahead of the stroke.
      if (Math.abs(cross) < 1e-12 && Math.cos(a0 + da / 2) * d1[0] + Math.sin(a0 + da / 2) * d1[1] < 0) da = -da;
      out.push(a[0], a[1]); arcPoints(out, p[0], p[1], h, a0, da, tol); out.push(b[0], b[1]);
      return;
    }
    const ratio = 1 / Math.cos(Math.atan2(Math.abs(cross), dot) / 2);
    if (join !== 'bevel' && Math.abs(cross) > 1e-12 && ratio <= limit) {
      const { t } = meet(a, d1, b, d2, cross);
      out.push(a[0] + t * d1[0], a[1] + t * d1[1]);
    } else out.push(a[0], a[1], b[0], b[1]);
  };
  if (closed) for (let i = 0; i < n; i++) joinAt(P[i], (i - 1 + n) % n, i);
  else {
    out.push(...off(P[0], D[0]));
    for (let i = 1; i < n - 1; i++) joinAt(P[i], i - 1, i);
    out.push(...off(P[n - 1], D[n - 2]));
  }
  return { out, D };
}

/**
 * The outline of a stroke as closed rings, each oriented so the stroke's
 * inside lies on its left (positive area for a plain ring).
 * h: half the stroke width. cap: butt, round or square. join: miter, round or bevel.
 */
export function strokeOutline(flat, closed, h, { cap = 'butt', join = 'miter', miter = 4, tol = h / 20 } = {}) {
  let P = cleanPoints(flat, closed);
  if (closed && P.length < 3) closed = false;
  if (P.length < 2 || !(h > 0)) return [];
  if (closed) {
    if (signedArea(P.flat()) < 0) P = P.reverse();
    return [sideOffset(P, true, -1, h, join, miter, tol).out, reverseRing(sideOffset(P, true, 1, h, join, miter, tol).out)];
  }
  const { out: left, D } = sideOffset(P, false, 1, h, join, miter, tol);
  const right = sideOffset(P, false, -1, h, join, miter, tol).out;
  const ring = [...left];
  const end = P[P.length - 1], dE = D[D.length - 1], start = P[0], dS = D[0];
  // End cap, from the left side round to the right side, then the start cap back.
  if (cap === 'square') ring.push(left.at(-2) + h * dE[0], left.at(-1) + h * dE[1], right.at(-2) + h * dE[0], right.at(-1) + h * dE[1]);
  else if (cap === 'round') arcPoints(ring, end[0], end[1], h, Math.atan2(dE[0], -dE[1]), -Math.PI, tol);
  ring.push(...reverseRing(right));
  if (cap === 'square') ring.push(right[0] - h * dS[0], right[1] - h * dS[1], left[0] - h * dS[0], left[1] - h * dS[1]);
  else if (cap === 'round') arcPoints(ring, start[0], start[1], h, Math.atan2(-dS[0], dS[1]), -Math.PI, tol);
  return [signedArea(ring) < 0 ? reverseRing(ring) : ring];
}

// Gap closing ------------------------------------------------------------

/**
 * Extends loose line ends that stop within `gap` of another line, measured
 * between their visible edges, to the nearest point on that line, so the
 * two overlap. Works on centre lines, before outlines are built.
 * lines: [{ pts, closed, h }] (h: half the line width). Changes pts in place.
 */
export function closeGaps(lines, gap) {
  if (!(gap > 0)) return;
  const segs = [];
  let maxH = 0;
  lines.forEach((l, li) => {
    maxH = Math.max(maxH, l.h);
    const p = l.pts;
    let at = 0;
    for (let i = 2; i < p.length; i += 2) {
      const len = Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
      segs.push({ ax: p[i - 2], ay: p[i - 1], bx: p[i], by: p[i + 1], li, s0: at, s1: at + len, h: l.h });
      at += len;
    }
    l.length = at;
  });
  const reach = gap + 2 * maxH;
  const box = bounds(lines.map((l) => l.pts));
  const cell = Math.max(reach, Math.hypot(box.maxX - box.minX, box.maxY - box.minY) / 1024);
  const grid = new Map();
  const key = (gx, gy) => `${gx},${gy}`;
  for (const g of segs) {
    for (let gx = Math.floor(Math.min(g.ax, g.bx) / cell); gx <= Math.floor(Math.max(g.ax, g.bx) / cell); gx++) {
      for (let gy = Math.floor(Math.min(g.ay, g.by) / cell); gy <= Math.floor(Math.max(g.ay, g.by) / cell); gy++) {
        if (!grid.has(key(gx, gy))) grid.set(key(gx, gy), []);
        grid.get(key(gx, gy)).push(g);
      }
    }
  }
  const extensions = [];
  lines.forEach((l, li) => {
    const p = l.pts;
    if (l.closed || p.length < 4 || (p[0] === p[p.length - 2] && p[1] === p[p.length - 1])) return;
    for (const atEnd of [false, true]) {
      const x = atEnd ? p[p.length - 2] : p[0], y = atEnd ? p[p.length - 1] : p[1];
      const along = atEnd ? l.length : 0;
      let best = null;
      const seen = new Set();
      const gx = Math.floor(x / cell), gy = Math.floor(y / cell);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          for (const g of grid.get(key(gx + ox, gy + oy)) || []) {
            if (seen.has(g)) continue;
            seen.add(g);
            // Skip the line's own segments next to this end.
            if (g.li === li && Math.max(0, g.s0 - along, along - g.s1) < 2 * (reach + l.h)) continue;
            const dx = g.bx - g.ax, dy = g.by - g.ay, ll = dx * dx + dy * dy;
            const t = ll ? Math.max(0, Math.min(1, ((x - g.ax) * dx + (y - g.ay) * dy) / ll)) : 0;
            const qx = g.ax + t * dx, qy = g.ay + t * dy;
            const dist = Math.hypot(qx - x, qy - y);
            const visible = dist - l.h - g.h;
            if (visible > 0 && visible <= gap && (!best || visible < best.visible)) best = { visible, qx, qy };
            if (visible <= 0) { best = null; ox = oy = 2; break; }
          }
        }
      }
      if (best) extensions.push([l, atEnd, best.qx, best.qy]);
    }
  });
  for (const [l, atEnd, qx, qy] of extensions) {
    if (atEnd) l.pts.push(qx, qy); else l.pts.unshift(qx, qy);
  }
}

// Panels ------------------------------------------------------------------

// A point well inside a face (outer ring plus holes, even-odd).
function interiorPoint(rings) {
  const ys = [...new Set(rings[0].filter((_, i) => i % 2))].sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < ys.length; i++) gaps.push([ys[i] - ys[i - 1], (ys[i] + ys[i - 1]) / 2]);
  gaps.sort((a, b) => b[0] - a[0]);
  let best = null;
  for (const [, y] of gaps.slice(0, 4)) {
    const xs = [];
    for (const r of rings) {
      for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
        const yi = r[i + 1], yj = r[j + 1];
        if ((yi > y) !== (yj > y)) xs.push(r[i] + ((r[j] - r[i]) * (y - yi)) / (yj - yi));
      }
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (!best || xs[i + 1] - xs[i] > best.w) best = { w: xs[i + 1] - xs[i], x: (xs[i] + xs[i + 1]) / 2, y };
    }
  }
  return best;
}

function windingOf(rings, x, y, evenodd) {
  let w = 0;
  for (const r of rings) {
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      const xi = r[i], yi = r[i + 1], xj = r[j], yj = r[j + 1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) w += evenodd ? 1 : yj > yi ? 1 : -1;
    }
  }
  return evenodd ? w % 2 : w;
}

/**
 * Finds the areas of a drawing that no ink covers.
 * shapes: [{ lines: [{ pts, closed }], stroke: { width, cap, join, miter } | null, fill: { rule } | null }].
 *   A stroke's outline and a fill's inside are ink. A plain array of points
 *   is a zero-width line: it separates panels without taking up room.
 * gap: ink closer than this is joined (drawing units). tol: curve accuracy.
 * Returns { panels: [{ rings: [outer, ...holes], area }], stats }.
 */
export function panelize(shapes, { gap = 0, tol } = {}) {
  const ok = (p) => p && p.length >= 4 && p.every(Number.isFinite);
  shapes = shapes.map((s) => (Array.isArray(s) ? { lines: [{ pts: s, closed: false }] } : s))
    .map((s) => ({ ...s, lines: (s.lines || []).filter((l) => ok(l.pts)) }))
    .filter((s) => s.lines.length);
  const centre = bounds(shapes.flatMap((s) => s.lines.map((l) => l.pts)));
  const size = Number.isFinite(centre.minX) ? Math.hypot(centre.maxX - centre.minX, centre.maxY - centre.minY) : 0;
  const empty = { panels: [], stats: { shapes: shapes.length, segments: 0, panels: 0 } };
  if (!size) return empty;
  tol = tol || size / 4000;

  // Close gaps on copies of the centre lines. Fills take part as lines to reach.
  shapes = shapes.map((s) => {
    const h = s.stroke && s.stroke.width > 0 ? s.stroke.width / 2 : 0;
    return { ...s, lines: s.lines.map((l) => ({ ...l, pts: [...l.pts], h, closed: l.closed || !!s.fill })) };
  });
  closeGaps(shapes.flatMap((s) => s.lines), gap);

  // Everything that bounds a panel, as polylines; left: ink on the left.
  const polys = [];
  const strokeSegs = [];
  const fills = [];
  let maxH = 0;
  for (const s of shapes) {
    const h = s.stroke && s.stroke.width > 0 ? s.stroke.width / 2 : 0;
    if (h > 0) {
      maxH = Math.max(maxH, h);
      for (const l of s.lines) {
        for (const r of strokeOutline(l.pts, l.closed, h, { ...s.stroke, tol })) if (r.length >= 6) polys.push({ pts: closeRing(r), left: 1 });
        const p = l.pts;
        for (let i = 2; i < p.length; i += 2) strokeSegs.push([p[i - 2], p[i - 1], p[i], p[i + 1], h]);
        if (l.closed) strokeSegs.push([p.at(-2), p.at(-1), p[0], p[1], h]);
      }
    }
    if (s.fill) {
      const rings = s.lines.map((l) => l.pts);
      for (const r of rings) polys.push({ pts: closeRing(r), left: 0 });
      fills.push({ rings, evenodd: s.fill.rule === 'evenodd', box: bounds(rings) });
    }
    if (!s.fill && !(h > 0)) for (const l of s.lines) polys.push({ pts: l.closed ? closeRing(l.pts) : l.pts, left: 0 });
  }
  const lines = polys.map((p) => p.pts);
  const b = bounds(lines);
  const diag = Math.hypot(b.maxX - b.minX, b.maxY - b.minY);
  // Absorbs rounding only.
  const eps = diag * 1e-8;

  // Points and segments. Segment k runs from point sa[k] to sb[k]; sf: ink on its left.
  const px = [], py = [];
  const sa = [], sb = [], sf = [];
  for (const { pts: p, left } of polys) {
    let prevId = -1, firstId = -1;
    for (let i = 0; i < p.length; i += 2) {
      // A loop that ends where it started shares that point.
      const closes = i > 0 && i === p.length - 2 && p[i] === p[0] && p[i + 1] === p[1];
      let id = firstId;
      if (!closes) { id = px.push(p[i]) - 1; py.push(p[i + 1]); }
      if (firstId < 0) firstId = id;
      if (prevId >= 0) {
        if (px[id] === px[prevId] && py[id] === py[prevId]) { if (!closes) { px.pop(); py.pop(); } continue; }
        sa.push(prevId); sb.push(id); sf.push(left);
      }
      prevId = id;
    }
  }
  const nSeg = sa.length;
  const nPt = px.length;
  if (!nSeg) return empty;

  // Union-find over points that coincide.
  const parent = [];
  for (let i = 0; i < px.length; i++) parent[i] = i;
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const union = (i, j) => { i = find(i); j = find(j); if (i !== j) parent[Math.max(i, j)] = Math.min(i, j); };

  // Split points per segment: [t, pointId] pairs.
  const splits = Array.from({ length: nSeg }, () => []);

  // Grid: each segment goes in the cells it passes through.
  let total = 0;
  for (let k = 0; k < nSeg; k++) total += Math.hypot(px[sb[k]] - px[sa[k]], py[sb[k]] - py[sa[k]]);
  const cell = Math.max(total / nSeg, 4 * eps, diag / 4096);
  const cols = Math.ceil((b.maxX - b.minX + 2 * eps) / cell) + 1;
  const grid = new Map();
  const cellsOf = new Array(nSeg);
  for (let k = 0; k < nSeg; k++) {
    const ax = px[sa[k]] - b.minX + eps, ay = py[sa[k]] - b.minY + eps;
    const bx = px[sb[k]] - b.minX + eps, by = py[sb[k]] - b.minY + eps;
    const x0 = Math.min(ax, bx), x1 = Math.max(ax, bx);
    const mine = [];
    const g0 = Math.floor((x0 - eps) / cell), g1 = Math.floor((x1 + eps) / cell);
    for (let gx = g0; gx <= g1; gx++) {
      let ylo, yhi;
      if (x1 - x0 < 1e-12) { ylo = Math.min(ay, by); yhi = Math.max(ay, by); } else {
        const cx0 = Math.max(x0, gx * cell - eps), cx1 = Math.min(x1, (gx + 1) * cell + eps);
        const y0 = ay + ((by - ay) * (cx0 - ax)) / (bx - ax), y1 = ay + ((by - ay) * (cx1 - ax)) / (bx - ax);
        ylo = Math.min(y0, y1); yhi = Math.max(y0, y1);
      }
      for (let gy = Math.floor((ylo - eps) / cell), gy1 = Math.floor((yhi + eps) / cell); gy <= gy1; gy++) {
        const key = gy * cols + gx;
        let list = grid.get(key);
        if (!list) grid.set(key, (list = []));
        list.push(k);
        mine.push(key);
      }
    }
    cellsOf[k] = mine;
  }

  // Joins point p to segment k when it lies within eps of it.
  const near = (p, k) => {
    const ax = px[sa[k]], ay = py[sa[k]], dx = px[sb[k]] - ax, dy = py[sb[k]] - ay;
    let t = ((px[p] - ax) * dx + (py[p] - ay) * dy) / (dx * dx + dy * dy);
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    if (Math.hypot(ax + t * dx - px[p], ay + t * dy - py[p]) > eps) return;
    const len = Math.hypot(dx, dy);
    if (t * len <= eps) union(p, sa[k]);
    else if ((1 - t) * len <= eps) union(p, sb[k]);
    else splits[k].push([t, p]);
  };

  const seen = new Int32Array(nSeg).fill(-1);
  for (let i = 0; i < nSeg; i++) {
    for (const key of cellsOf[i]) {
      for (const j of grid.get(key)) {
        if (j <= i || seen[j] === i) continue;
        seen[j] = i;
        const a = sa[i], bb = sb[i], c = sa[j], d = sb[j];
        if (a === c || a === d || bb === c || bb === d) continue;
        const ax = px[a], ay = py[a], rx = px[bb] - ax, ry = py[bb] - ay;
        const cx = px[c], cy = py[c], qx = px[d] - cx, qy = py[d] - cy;
        const den = rx * qy - ry * qx;
        if (Math.abs(den) > 1e-12 * Math.hypot(rx, ry) * Math.hypot(qx, qy)) {
          const t = ((cx - ax) * qy - (cy - ay) * qx) / den;
          const u = ((cx - ax) * ry - (cy - ay) * rx) / den;
          if (t > 0 && t < 1 && u > 0 && u < 1) {
            const id = px.length;
            px.push(ax + t * rx); py.push(ay + t * ry);
            splits[i].push([t, id]); splits[j].push([u, id]);
          }
        }
        // Ends and corners lying on another segment, and overlapping edges.
        near(a, j); near(bb, j); near(c, i); near(d, i);
      }
    }
  }

  // Crossings on or next to a vertex or another crossing become one node.
  const pgrid = new Map();
  const pcell = Math.max(eps, diag * 1e-7);
  const pcols = Math.ceil((b.maxX - b.minX) / pcell) + 3;
  const pkey = (gx, gy) => gy * pcols + gx;
  for (let i = 0; i < px.length; i++) {
    const gx = Math.floor((px[i] - b.minX) / pcell) + 1, gy = Math.floor((py[i] - b.minY) / pcell) + 1;
    if (i >= nPt) {
      parent[i] = i;
      search: for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          for (const j of pgrid.get(pkey(gx + ox, gy + oy)) || []) {
            if (Math.hypot(px[j] - px[i], py[j] - py[i]) <= eps) { union(j, i); break search; }
          }
        }
      }
    }
    const k = pkey(gx, gy);
    let list = pgrid.get(k);
    if (!list) pgrid.set(k, (list = []));
    list.push(i);
  }

  // Average the position of every merged group.
  const sumX = new Float64Array(px.length), sumY = new Float64Array(px.length), cnt = new Int32Array(px.length);
  for (let i = 0; i < px.length; i++) { const r = find(i); sumX[r] += px[i]; sumY[r] += py[i]; cnt[r]++; }
  const nodeOf = new Int32Array(px.length).fill(-1);
  const nx = [], ny = [];
  for (let i = 0; i < px.length; i++) {
    const r = find(i);
    if (nodeOf[r] < 0) { nodeOf[r] = nx.length; nx.push(sumX[r] / cnt[r]); ny.push(sumY[r] / cnt[r]); }
    nodeOf[i] = nodeOf[r];
  }

  // Edges between merged nodes. inkLeft: directed edges u -> v with ink on their left.
  const adj = Array.from({ length: nx.length }, () => new Set());
  const inkLeft = new Set();
  for (let k = 0; k < nSeg; k++) {
    const pts = [[0, sa[k]], ...splits[k], [1, sb[k]]].sort((p, q) => p[0] - q[0]);
    for (let i = 1; i < pts.length; i++) {
      const u = nodeOf[pts[i - 1][1]], v = nodeOf[pts[i][1]];
      if (u === v) continue;
      adj[u].add(v); adj[v].add(u);
      if (sf[k]) inkLeft.add(u * nx.length + v);
    }
  }

  // Prune loose ends of plain lines.
  const queue = [];
  for (let v = 0; v < adj.length; v++) if (adj[v].size === 1) queue.push(v);
  while (queue.length) {
    const v = queue.pop();
    if (adj[v].size !== 1) continue;
    const [u] = adj[v];
    adj[v].clear(); adj[u].delete(v);
    if (adj[u].size === 1) queue.push(u);
  }

  // Neighbours sorted by angle; trace every face.
  const ring = adj.map((set, v) => {
    if (set.size < 2) return [...set];
    return [...set].map((u) => [Math.atan2(ny[u] - ny[v], nx[u] - nx[v]), u]).sort((p, q) => p[0] - q[0]).map((e) => e[1]);
  });
  const used = ring.map((list) => new Uint8Array(list.length));
  const comp = new Int32Array(nx.length).fill(-1);
  let nComp = 0;
  for (let v = 0; v < nx.length; v++) {
    if (comp[v] >= 0 || !ring[v].length) continue;
    const stack = [v]; comp[v] = nComp;
    while (stack.length) { const w = stack.pop(); for (const u of ring[w]) if (comp[u] < 0) { comp[u] = nComp; stack.push(u); } }
    nComp++;
  }

  const faces = [];
  for (let v0 = 0; v0 < nx.length; v0++) {
    for (let e0 = 0; e0 < ring[v0].length; e0++) {
      if (used[v0][e0]) continue;
      const r = [];
      let v = v0, e = e0, guard = 0, ink = false;
      while (!used[v][e] && guard++ < 4 * nx.length + 8) {
        used[v][e] = 1;
        r.push(nx[v], ny[v]);
        const u = ring[v][e];
        if (inkLeft.has(v * nx.length + u)) ink = true;
        const k = ring[u].indexOf(v);
        e = (k - 1 + ring[u].length) % ring[u].length;
        v = u;
      }
      faces.push({ r, area: signedArea(r), comp: comp[v0], ink });
    }
  }

  // Ink test for faces no ink edge borders.
  const scell = Math.max(2 * maxH, diag / 512);
  const sgrid = new Map();
  const skey = (gx, gy) => `${gx},${gy}`;
  for (const g of strokeSegs) {
    const [ax, ay, bx, by, h] = g;
    for (let gx = Math.floor((Math.min(ax, bx) - h) / scell); gx <= Math.floor((Math.max(ax, bx) + h) / scell); gx++) {
      for (let gy = Math.floor((Math.min(ay, by) - h) / scell); gy <= Math.floor((Math.max(ay, by) + h) / scell); gy++) {
        const key = skey(gx, gy);
        if (!sgrid.has(key)) sgrid.set(key, []);
        sgrid.get(key).push(g);
      }
    }
  }
  const inked = (x, y) => {
    for (const [ax, ay, bx, by, h] of sgrid.get(skey(Math.floor(x / scell), Math.floor(y / scell))) || []) {
      const dx = bx - ax, dy = by - ay, ll = dx * dx + dy * dy;
      const t = ll ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / ll)) : 0;
      if (Math.hypot(ax + t * dx - x, ay + t * dy - y) < h) return true;
    }
    for (const f of fills) {
      if (x < f.box.minX || x > f.box.maxX || y < f.box.minY || y > f.box.maxY) continue;
      if (windingOf(f.rings, x, y, f.evenodd) !== 0) return true;
    }
    return false;
  };

  const minArea = eps * eps;
  const bounded = faces.filter((f) => f.area > minArea).map((f) => ({ ...f, rings: [f.r], box: bounds([f.r]) }));
  const outers = faces.filter((f) => f.area < 0);

  // A separate drawing inside a face cuts a hole in it.
  for (const o of outers) {
    const x = o.r[0], y = o.r[1];
    let best = null;
    for (const p of bounded) {
      if (p.comp === o.comp || x < p.box.minX || x > p.box.maxX || y < p.box.minY || y > p.box.maxY) continue;
      if ((!best || p.area < best.area) && windingOf([p.rings[0]], x, y, true)) best = p;
    }
    if (best) { best.rings.push(o.r); best.net = (best.net ?? best.area) + o.area; }
  }

  const panels = bounded.filter((f) => {
    if (f.ink) return false;
    const pt = interiorPoint(f.rings);
    return pt && !inked(pt.x, pt.y);
  });
  panels.sort((p, q) => (p.box.minY - q.box.minY) || (p.box.minX - q.box.minX));
  return {
    panels: panels.map((p) => ({ rings: p.rings, area: p.net ?? p.area })),
    stats: { shapes: shapes.length, segments: nSeg, panels: panels.length },
  };
}

// Output ------------------------------------------------------------------

/** Distinct light fill colours, spread around the colour wheel. */
export function panelColour(i) {
  const hue = (i * 137.508) % 360;
  const s = 0.55, l = 0.78;
  const f = (n) => {
    const k = (n + hue / 30) % 12;
    const c = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

export const PLAIN_FILL = '#d9d9d9';
// Panels of other colours, in a one-colour preview, keep their colour at this opacity.
export const GHOST_OPACITY = 0.3;

export function ringsToPath(rings, decimals = 2) {
  const f = (v) => String(Number(v.toFixed(decimals)));
  return rings.map((r) => {
    let s = `M${f(r[0])} ${f(r[1])}L`;
    for (let i = 2; i < r.length; i += 2) s += `${i > 2 ? ' ' : ''}${f(r[i])} ${f(r[i + 1])}`;
    return `${s}Z`;
  }).join('');
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * Builds the output document. The viewBox covers every panel drawn, wherever
 * the source's drawing area was. A physical width and height in the source
 * (frame: { viewBox, width, height }) are scaled to match, so shapes keep
 * their real-world size. fill: 'varied' or 'plain'; fillOf(i), when given,
 * decides instead. groups: [{ id, indices }] wraps panels in a group each
 * (colour-<id>). only: the panels to include (a Set); with ghost, the others
 * are drawn faint, for previews. marks: [{ i, text }] writes a short label
 * inside panel i, for previews.
 */
export function buildSvg(panels, { frame = {}, fill = 'varied', size = 0, fillOf = null, groups = null, only = null, ghost = false, marks = null } = {}) {
  const decimals = Math.min(6, Math.max(0, 4 - Math.floor(Math.log10(size || 1000))));
  const q = 10 ** decimals;
  const attrs = ['xmlns="http://www.w3.org/2000/svg"'];
  const included = (i) => !only || only.has(i);
  const b = bounds(panels.filter((_, i) => ghost || included(i)).map((p) => p.rings[0]));
  if (Number.isFinite(b.minX)) {
    // Rounded outwards, so no edge is clipped.
    const x = Math.floor(b.minX * q) / q, y = Math.floor(b.minY * q) / q;
    const w = Math.ceil((b.maxX - x) * q) / q, hh = Math.ceil((b.maxY - y) * q) / q;
    attrs.push(`viewBox="${x} ${y} ${w} ${hh}"`);
    const len = (v) => { const m = /^\s*(\d*\.?\d+(?:e[+-]?\d+)?)\s*([a-z]*)\s*$/i.exec(v || ''); return m && +m[1] > 0 ? { n: +m[1], u: m[2] } : null; };
    const fw = len(frame.width), fh = len(frame.height), vb = numbers(frame.viewBox || '');
    if (fw && fh) {
      const per = (n, i) => n / (vb.length === 4 && vb[i] > 0 ? vb[i] : n);
      const out = (v) => String(Number(v.toPrecision(8)));
      attrs.push(`width="${out(w * per(fw.n, 2))}${fw.u}"`, `height="${out(hh * per(fh.n, 3))}${fh.u}"`);
    }
  }
  const colourOf = (i) => (fillOf ? fillOf(i) : fill === 'plain' ? PLAIN_FILL : panelColour(i));
  const path = (i) => `<path id="panel-${i + 1}" fill="${colourOf(i)}" d="${ringsToPath(panels[i].rings, decimals)}"/>`;
  const all = panels.map((_, i) => i);
  const faint = ghost && only ? all.filter((i) => !only.has(i)).map((i) => `<path fill="${colourOf(i)}" fill-opacity="${GHOST_OPACITY}" d="${ringsToPath(panels[i].rings, decimals)}"/>\n`).join('') : '';
  // Labels: dark text with a light halo, sized to the panel and the drawing.
  const diag = Number.isFinite(b.minX) ? Math.hypot(b.maxX - b.minX, b.maxY - b.minY) : 0;
  const labels = (marks || []).map(({ i, text }) => {
    const pt = interiorPoint(panels[i].rings);
    if (!pt) return '';
    const fs = Math.max(diag * 0.012, Math.min(diag * 0.03, pt.w * 0.5));
    const f = (v) => String(Number(v.toFixed(decimals)));
    return `<text x="${f(pt.x)}" y="${f(pt.y)}" font-size="${f(fs)}" font-family="system-ui, sans-serif" font-weight="600" text-anchor="middle" dominant-baseline="central" fill="#161616" stroke="#ffffff" stroke-width="${f(fs * 0.25)}" paint-order="stroke">${esc(text)}</text>`;
  }).join('\n');
  const body = groups
    ? groups.map((g) => `<g id="colour-${g.id}">\n${g.indices.filter(included).map(path).join('\n')}\n</g>`).join('\n')
    : all.filter(included).map(path).join('\n');
  return `<svg ${attrs.join(' ')}>\n<g id="panels" fill-rule="evenodd" stroke="none">\n${faint}${body}\n</g>\n${labels ? `${labels}\n` : ''}</svg>\n`;
}
